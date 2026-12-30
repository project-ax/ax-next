// The three postgres-only traps, each of which a careless port passes.
//
// `runFactsContract` is the real gate for behaviour, and it catches a lot.
// These are the things it either cannot see (how many round trips a replay
// costs) or that it would only catch by accident (a `pending` that is the
// string `"0"` happens to fail a `toEqual`, but nothing there says the field's
// TYPE is load-bearing). Each case below was written by asking what it would
// do against the WRONG implementation, which is spelled out in each comment.
//
// It builds its own bus and its own Kysely rather than going through
// `@ax/database-postgres`, because two of the three questions — how many
// queries ran, and what exactly a destroyed instance throws — need a handle on
// the driver that the db plugin does not expose.

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import {
  stopPostgresContainer,
  startTestContainer,
} from '@ax/test-harness';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import { HookBus, makeAgentContext, PluginError } from '@ax/core';
import type {
  EraseInput,
  EraseOutput,
  FactStatementInput,
  RecordInput,
  RecordOutput,
  RecallInput,
  RecallOutput,
  ReindexInput,
  ReindexOutput,
  ReinstateInput,
  ReinstateOutput,
  RevertInput,
  RevertOutput,
  SupersedeInput,
  SupersedeOutput,
} from '@ax/memory-facts-contract';
import { createMemoryFactsPostgresPlugin } from '../plugin.js';
import { agentScopeKey } from '../agent-scope-key.js';
import { runFactsMigration } from '../schema.js';

const JAN = '2023-01-01T00:00:00.000Z';

let container: StartedPostgreSqlContainer;
let connectionString: string;

beforeAll(async () => {
  container = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine'));
  connectionString = container.getConnectionUri();
}, 120_000);

afterAll(async () => {
  await stopPostgresContainer(container);
});

/** Every `query`-level statement Kysely sent, newest last. */
let sqlLog: string[] = [];
let db: Kysely<unknown>;
let bus: HookBus;

const ctx = makeAgentContext({
  sessionId: 's',
  agentId: 'a',
  userId: 'u',
  workspace: { rootPath: '/tmp' },
});

beforeEach(() => openStore());

async function openStore(pool: pg.PoolConfig = {}): Promise<void> {
  sqlLog = [];
  db = new Kysely<unknown>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString, ...pool }) }),
    log: (event) => {
      if (event.level === 'query') sqlLog.push(event.query.sql);
    },
  });
  await runFactsMigration(db);
  await sql`TRUNCATE memory_facts_v1`.execute(db);

  bus = new HookBus();
  // Stand in for @ax/database-postgres: the facts plugin only knows the hook.
  bus.registerService<unknown, { db: Kysely<unknown> }>(
    'database:get-instance',
    '@ax/test-database',
    async () => ({ db }),
  );
  await createMemoryFactsPostgresPlugin().init({ bus, config: {} });
}

afterEach(async () => {
  await db.destroy().catch(() => {});
});

function record(input: RecordInput): Promise<RecordOutput> {
  return bus.call<RecordInput, RecordOutput>('memory:facts:record', ctx, input);
}
function recall(input: RecallInput): Promise<RecallOutput> {
  return bus.call<RecallInput, RecallOutput>('memory:facts:recall', ctx, input);
}
function reindex(input: ReindexInput = {}): Promise<ReindexOutput> {
  return bus.call<ReindexInput, ReindexOutput>('memory:facts:reindex', ctx, input);
}

// ---------------------------------------------------------------------------
// Trap 2 — `count(*)` is a bigint, and node-postgres renders a bigint as a
// STRING. `ReindexOutput.pending` is typed `number`.
//
// Against the wrong implementation (`count(*)` with no `::int`): `pending`
// comes back as `"0"`, which is a string, and `"0" > 0` is TRUE — so a clean
// tenant reports `degraded: ['pending']` forever. The VALUE assertions alone
// would not say why; the `typeof` is the assertion that names the bug.
// ---------------------------------------------------------------------------
describe('the pending count is a JS number, not a bigint-as-string', () => {
  it('reports pending: 0 (number) and degraded: [] on a clean tenant', async () => {
    const out = await reindex();
    expect(typeof out.pending).toBe('number');
    expect(out.pending).toBe(0);
    // The derived half: a string `"0"` is truthy AND `> 0`, so this flips.
    expect(out.degraded).toEqual([]);
  });

  it('counts real pending rows as a number, and clears back to a number', async () => {
    const pending = await record({
      statements: [
        { about: 'user', relation: 'lives_in', value: 'Boston', when: JAN, slot: 'pending' },
      ],
    });
    const during = await reindex();
    expect(typeof during.pending).toBe('number');
    expect(during.pending).toBe(1);
    expect(during.degraded).toEqual(['pending']);

    const drained = await reindex({
      slots: [{ id: pending.records[0]!.id, slot: 'lives_in' }],
    });
    // `resolved` is derived from what the resolving UPDATE actually matched —
    // see the RETURNING trap below — and is also a `number` on the contract.
    expect(typeof drained.resolved).toBe('number');
    expect(drained.resolved).toBe(1);
    expect(typeof drained.pending).toBe('number');
    expect(drained.pending).toBe(0);
    expect(drained.degraded).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Trap 1 — `.changes === 0` has no postgres equivalent that is a `number`.
// Kysely's `numUpdatedRows` is a **bigint**, so `numUpdatedRows === 0` is
// false even when nothing matched.
//
// Against the wrong implementation, every id handed to `supersede` looks
// closed and every entry handed to `reindex` looks resolved. The contract
// catches the `supersede` half (its foreign-tenant case asserts `closed: []`);
// the `reindex` half is pinned here, where a wrong impl would report
// `resolved: 3` for three ids that resolve nothing.
// ---------------------------------------------------------------------------
describe('RETURNING, not a row count, decides what a write touched', () => {
  it('reports resolved: 0 for ids that are missing, foreign or no longer pending', async () => {
    // One genuinely pending row, drained once so a SECOND drain of the same id
    // must resolve nothing.
    const pending = await record({
      statements: [
        { about: 'user', relation: 'lives_in', value: 'Boston', when: JAN, slot: 'pending' },
      ],
    });
    const id = pending.records[0]!.id;
    expect((await reindex({ slots: [{ id, slot: 'lives_in' }] })).resolved).toBe(1);

    const again = await reindex({
      slots: [
        { id, slot: 'lives_in' }, // already resolved
        { id: 'no-such-row', slot: 'lives_in' }, // missing
        { id, slot: 'works_at' }, // still already resolved, different slot
      ],
    });
    expect(again.resolved).toBe(0);
    // And nothing was re-settled on the strength of a write that never
    // happened — the second half of what the bigint bug would corrupt.
    expect(again.resettled).toEqual([]);

    // The row kept the slot the FIRST drain gave it.
    const rows = await recall({ about: 'user', limit: 10 });
    expect(rows.statements.map((s) => s.value)).toEqual(['Boston']);
    const slots = await sql<{
      slot: string | null;
    }>`SELECT slot FROM memory_facts_v1 WHERE id = ${id}`.execute(db);
    expect(slots.rows[0]!.slot).toBe('lives_in');
  });
});

// ---------------------------------------------------------------------------
// Trap 3 — the batch replay must not run a query per row.
//
// `rebuildBatch` re-derives each row's `closes` list, which is the inverse of
// `closed_by`. The sqlite twin executes a prepared statement once per row
// inside a `.map()`: free in-process, one NETWORK ROUND TRIP per row here,
// inside an open transaction against the shared production database.
//
// Against that wrong implementation this test sees 1 + 6 = 7 selects instead
// of 2. The assertion is on the count, not on a duration, so it fails the same
// way on a fast machine as on a slow one.
// ---------------------------------------------------------------------------
describe('a batch replay costs a fixed number of queries, not one per row', () => {
  it('rebuilds a 6-row batch with two SELECTs', async () => {
    const statements: FactStatementInput[] = Array.from({ length: 6 }, (_, i) => ({
      about: 'user',
      relation: `relation_${i}`,
      value: `value_${i}`,
      when: JAN,
    }));
    const first = await record({ batchKey: 'turn-1', statements });
    expect(first.records).toHaveLength(6);

    // Count only the replay.
    sqlLog = [];
    const replay = await record({ batchKey: 'turn-1', statements });

    // Same rows, rebuilt — nothing written.
    expect(replay.records.map((r) => r.id)).toEqual(first.records.map((r) => r.id));
    expect(sqlLog.some((s) => /insert into/i.test(s))).toBe(false);

    const selects = sqlLog.filter((s) => /^\s*select/i.test(s) && s.includes('memory_facts_v1'));
    expect(selects).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// What a destroyed Kysely actually throws, and why `inStore` can translate it.
//
// The plugin has no `shutdown()` — it borrows the pool. So the only way the
// store goes away under it is someone else destroying the shared instance,
// which is exactly what the contract's §4.4 cases do. `inStore` re-throws a
// `PluginError` UNTOUCHED, so if Kysely threw one of those (it does not, but
// nothing in the type system says so) every store outage would surface under
// whatever code that error carried instead of `store-unavailable`.
//
// Against a wrong implementation — say one that caught the error and returned
// an empty result — `recall` would RESOLVE to `{statements: []}`, which is the
// §4.4 lie this whole family of cases exists to prevent.
// ---------------------------------------------------------------------------
describe('a destroyed shared Kysely reads as store-unavailable', () => {
  it('throws a plain Error from Kysely, which inStore relabels rather than passes through', async () => {
    await record({
      statements: [{ about: 'user', relation: 'likes_artist', value: 'Khalid', when: JAN }],
    });
    await db.destroy();

    let caught: unknown;
    let resolvedTo: RecallOutput | undefined;
    try {
      resolvedTo = await recall({ about: 'user', limit: 10 });
    } catch (err) {
      caught = err;
    }

    expect(resolvedTo).toBeUndefined();
    expect(caught).toBeInstanceOf(PluginError);
    expect((caught as PluginError).code).toBe('store-unavailable');

    // The part that had to be VERIFIED rather than assumed: Kysely's
    // RuntimeDriver rejects with a bare `Error`, so `inStore`'s
    // pass-PluginError-through branch does not swallow the relabelling.
    const cause = (caught as PluginError).cause;
    expect(cause).toBeInstanceOf(Error);
    expect(cause).not.toBeInstanceOf(PluginError);
    expect((cause as Error).message).toBe('driver has already been destroyed');
  });
});

// ---------------------------------------------------------------------------
// An Undo, or an erase, beside another write. The conformance suite makes one
// call after another, so it can't see what either of them waits for.
//
// Each case holds the other write open, as its own transaction, until the call
// waits for it or gives up.
// ---------------------------------------------------------------------------
describe('while something else changes the same rows', () => {
  let other: pg.Client;
  beforeEach(async () => {
    // No index, so rows come as they lie in the table. An index can happen to
    // give them by id, and which of the two it is, the database decides.
    await db.destroy();
    await openStore({ options: '-c enable_indexscan=off -c enable_bitmapscan=off' });
    other = new pg.Client({ connectionString });
    await other.connect();
  });
  afterEach(async () => {
    await other.end();
  });

  /** "Boston", which a Fix replaced with "Denver". */
  async function fixed(): Promise<{ id: string; old: string }> {
    const home = { about: 'user', relation: 'lives_in', slot: 'lives_in' };
    const old = await record({ statements: [{ ...home, value: 'Boston', when: JAN }] });
    const now = await record({
      statements: [{ ...home, value: 'Denver', when: '2023-02-01T00:00:00.000Z', provenance: 'human' }],
    });
    expect(now.records[0]!.closes).toEqual([old.records[0]!.id]);
    return { id: now.records[0]!.id, old: old.records[0]!.id };
  }

  function revert(input: RevertInput): Promise<RevertOutput> {
    return bus.call<RevertInput, RevertOutput>('memory:facts:revert', ctx, input);
  }

  async function untilOneWaits(): Promise<void> {
    await vi.waitFor(
      async () => {
        const waiting = await sql`SELECT 1 FROM pg_locks WHERE NOT granted`.execute(db);
        expect(waiting.rows).toHaveLength(1);
      },
      { timeout: 10_000 },
    );
  }

  const nothing = { reverted: [], restored: [], resettled: [] };

  /** For `other`. NOWAIT makes it an error at once if the call under test holds the row. */
  const lock = 'SELECT 1 FROM memory_facts_v1 WHERE id = $1 FOR UPDATE NOWAIT';

  const [first, second] = ['row-1', 'row-2'];

  /** Two rows. In the table `second` comes before `first`, against their ids. */
  async function twoRows(): Promise<void> {
    const { records } = await record({
      statements: ['Khalid', 'Adele'].map((value) => ({ about: 'user', relation: 'likes_artist', value, when: JAN })),
    });
    for (const [i, id] of [second, first].entries()) {
      await sql`UPDATE memory_facts_v1 SET id = ${id} WHERE id = ${records[i]!.id}`.execute(db);
    }
  }

  /** Close both, one after the other, which moves them in the table: `second` first again. */
  async function closeBoth(by?: string): Promise<void> {
    for (const id of [second, first]) {
      const input = { ids: [id], ...(by !== undefined ? { by } : {}) };
      const out = await bus.call<SupersedeInput, SupersedeOutput>('memory:facts:supersede', ctx, input);
      expect(out.closed).toEqual([id]);
    }
  }

  // Against a plain read: the row is still there to see, "Denver" is taken
  // back, and then there is no "Boston" to put in its place.
  it('a revert changes nothing when an erase takes the old row first', async () => {
    const fix = await fixed();
    await other.query('BEGIN');
    await other.query('DELETE FROM memory_facts_v1 WHERE id = $1', [fix.old]);
    const undo = revert({ id: fix.id, restore: [fix.old] });
    await untilOneWaits();
    await other.query('COMMIT');

    expect(await undo).toEqual(nothing);
    expect((await recall({ about: 'user', limit: 10 })).statements.map((s) => s.value)).toEqual(['Denver']);
  });

  // Against an Undo that locks the old row first: each waits for the other's
  // row, and the database ends one of them with an error.
  it('a revert waits for a Forget of the new row, which changes the old one after it', async () => {
    const fix = await fixed();
    await other.query('BEGIN');
    await other.query('UPDATE memory_facts_v1 SET valid_end = $2 WHERE id = $1', [fix.id, '2023-03-01T00:00:00.000Z']);
    const undo = revert({ id: fix.id, restore: [fix.old] });
    await untilOneWaits();
    await other.query('UPDATE memory_facts_v1 SET valid_end = $2, closed_by = NULL WHERE id = $1', [
      fix.old,
      '9999-12-31T23:59:59.999Z',
    ]);
    await other.query('COMMIT');

    expect(await undo).toEqual(nothing);
    expect((await recall({ about: 'user', limit: 10 })).statements.map((s) => s.value)).toEqual(['Boston']);
  });

  // Against an Undo that locks the old rows as they come: two of them, each
  // holding one row and waiting for the other's.
  it('a revert locks several old rows in one order, whatever order they are asked in', async () => {
    await twoRows();
    const now = await record({
      statements: [
        { about: 'user', relation: 'likes_artist', value: 'Sade', when: '2023-02-01T00:00:00.000Z', provenance: 'human' },
      ],
    });
    const id = now.records[0]!.id;
    await closeBoth(id);

    // The other Undo has the first row and goes on to the second.
    await other.query('BEGIN');
    await other.query(lock, [first]);
    const undo = revert({ id, restore: [second, first] });
    await untilOneWaits();
    await other.query(lock, [second]);
    await other.query('COMMIT');

    expect(await undo).toEqual({ reverted: [id], restored: [second, first], resettled: [] });
  });

  it('a reinstate locks its rows in that order too', async () => {
    await twoRows();
    await closeBoth();
    await other.query('BEGIN');
    await other.query(lock, [first]);
    const undo = bus.call<ReinstateInput, ReinstateOutput>('memory:facts:reinstate', ctx, { ids: [second, first] });
    await untilOneWaits();
    await other.query(lock, [second]);
    await other.query('COMMIT');

    expect(await undo).toEqual({ reinstated: [second, first], resettled: [] });
  });

  // Against an erase that waits: it can hold a row the other one wants next,
  // whatever order it takes them in, because an Undo starts with the new row.
  it('an erase gives up at once, and whole, when one of its rows is taken', { timeout: 10_000 }, async () => {
    await twoRows();
    await closeBoth();
    const erase = () => bus.call<EraseInput, EraseOutput>('memory:facts:erase', ctx, { ids: [first, second] });
    await other.query('BEGIN');
    await other.query(lock, [second]);

    // `other` lets go only after this, so an erase that waits never gets here.
    await expect(erase()).rejects.toMatchObject({
      name: 'PluginError',
      code: 'store-unavailable',
      message: 'memory:facts:erase could not reach the fact store',
    });
    const left = await sql<{ id: string }>`SELECT id FROM memory_facts_v1 ORDER BY id`.execute(db);
    expect(left.rows.map((row) => row.id)).toEqual([first, second]);

    await other.query('COMMIT');
    expect(await erase()).toEqual({ erased: [first, second] });
  });
});

describe('the kind-column migration', () => {
  it('adds `kind` to a pre-TASK-492 table, and the row it already held keeps NULL', async () => {
    await sql`DROP TABLE memory_facts_v1`.execute(db);
    await sql`
      CREATE TABLE memory_facts_v1 (
        id               TEXT PRIMARY KEY,
        agent_key        TEXT NOT NULL,
        about            TEXT NOT NULL,
        relation         TEXT NOT NULL,
        value            TEXT NOT NULL,
        slot             TEXT,
        provenance       TEXT NOT NULL,
        owner_user_id    TEXT,
        conversation_id  TEXT,
        valid_start      TEXT NOT NULL,
        valid_end        TEXT NOT NULL,
        transaction_time TEXT NOT NULL,
        closed_by        TEXT,
        batch_key        TEXT,
        batch_seq        INTEGER
      )
    `.execute(db);
    await sql`
      INSERT INTO memory_facts_v1
        (id, agent_key, about, relation, value, provenance,
         valid_start, valid_end, transaction_time)
      VALUES
        ('legacy-1', ${agentScopeKey(ctx)}, 'user', 'likes_artist', 'Khalid', 'extracted',
         '2023-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z', '2023-01-01T00:00:00.000Z')
    `.execute(db);

    await runFactsMigration(db);

    const legacy = await sql<{ kind: string | null }>`
      SELECT kind FROM memory_facts_v1 WHERE id = 'legacy-1'
    `.execute(db);
    expect(legacy.rows[0]!.kind).toBeNull();

    const out = await record({
      statements: [
        {
          about: 'user',
          relation: 'opined',
          value: 'the food was overpriced',
          when: JAN,
          kind: 'opinion',
        },
      ],
    });
    expect(out.records[0]!.kind).toBe('opinion');

    const recalled = await recall({ about: 'user', limit: 10 });
    const legacyRow = recalled.statements.find((s) => s.value === 'Khalid')!;
    const freshRow = recalled.statements.find((s) => s.value === 'the food was overpriced')!;
    expect(legacyRow).not.toHaveProperty('kind');
    expect(freshRow.kind).toBe('opinion');
  });
});

describe('the never_true-column migration (TASK-624)', () => {
  // Without the ALTER, the first never-true supersede on a pre-624 table
  // would die on `column "never_true" does not exist` — in production only.
  it('adds `never_true` to an older table, and a never-true supersede then marks the legacy row', async () => {
    await sql`ALTER TABLE memory_facts_v1 DROP COLUMN never_true`.execute(db);
    await sql`
      INSERT INTO memory_facts_v1
        (id, agent_key, about, relation, value, provenance,
         valid_start, valid_end, transaction_time)
      VALUES
        ('legacy-1', ${agentScopeKey(ctx)}, 'user', 'likes_artist', 'Khalid', 'extracted',
         '2023-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z', '2023-01-01T00:00:00.000Z')
    `.execute(db);

    await runFactsMigration(db);

    const legacy = await sql<{ never_true: boolean | null }>`
      SELECT never_true FROM memory_facts_v1 WHERE id = 'legacy-1'
    `.execute(db);
    expect(legacy.rows[0]!.never_true).toBeNull();

    const out = await bus.call<SupersedeInput, SupersedeOutput>('memory:facts:supersede', ctx, {
      ids: ['legacy-1'],
      neverTrue: true,
    });
    expect(out.closed).toEqual(['legacy-1']);

    const history = await recall({ about: 'user', limit: 10, activeOnly: false });
    expect(history.statements[0]!.neverTrue).toBe(true);
  });
});

describe('the audience-column migration (TASK-1091)', () => {
  // `record` writes the column and every shared recall filters on it, so a
  // table that predates it would fail both with `column "audience" does not
  // exist` — in production only.
  it('re-running the migration after DROP COLUMN audience restores it', async () => {
    await sql`ALTER TABLE memory_facts_v1 DROP COLUMN audience`.execute(db);
    await sql`
      INSERT INTO memory_facts_v1
        (id, agent_key, about, relation, value, provenance,
         valid_start, valid_end, transaction_time)
      VALUES
        ('legacy-1', ${agentScopeKey(ctx)}, 'user', 'likes_artist', 'Khalid', 'extracted',
         '2023-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z', '2023-01-01T00:00:00.000Z')
    `.execute(db);

    await runFactsMigration(db);
    // A second run is a no-op, not a "column already exists" throw.
    await runFactsMigration(db);

    const legacy = await sql<{ audience: string | null }>`
      SELECT audience FROM memory_facts_v1 WHERE id = 'legacy-1'
    `.execute(db);
    expect(legacy.rows[0]!.audience).toBeNull();

    const out = await record({
      statements: [
        { about: 'user', relation: 'uses_tool', value: 'Jira', when: JAN, audience: 'shared' },
      ],
    });
    expect(out.records[0]!.audience).toBe('shared');

    // The legacy row's NULL never answers a shared read; unscoped, it is
    // still there and still unstamped.
    const shared = await recall({ about: 'user', limit: 10, audience: 'shared' });
    expect(shared.statements.map((s) => s.id)).toEqual([out.records[0]!.id]);
    const unscoped = await recall({ about: 'user', limit: 10 });
    const legacyRow = unscoped.statements.find((s) => s.id === 'legacy-1');
    expect(legacyRow).toBeDefined();
    expect(legacyRow).not.toHaveProperty('audience');
  });
});
