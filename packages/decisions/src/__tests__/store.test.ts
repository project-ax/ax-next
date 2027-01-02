import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  stopPostgresContainer,
  startTestContainer,
} from '@ax/test-harness';
import { Kysely, PostgresDialect, sql } from 'kysely';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { runDecisionsMigration, type DecisionsDatabase } from '../migrations.js';
import {
  createDecisionsStore,
  DuplicateAuthorisationError,
  IdenticalCallAlreadyTriedError,
  openHoldLockKey,
  type ApprovalTaker,
  type DecisionStore,
} from '../store.js';
import { receiptFor } from '../receipts.js';
import { ABANDONED_RECEIPT, TOOL_ERROR_RECEIPT } from '../templates.js';
import { createFakeStore } from './fake-store.js';
import {
  DecisionStatusSchema,
  TOOL_ERROR_REPLAY_CODE,
  type Decision,
  type DecisionStatus,
} from '../types.js';

let container: StartedPostgreSqlContainer;
let connectionString: string;
const opened: Kysely<DecisionsDatabase>[] = [];

function makeKysely(): Kysely<DecisionsDatabase> {
  const k = new Kysely<DecisionsDatabase>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString, max: 4 }) }),
  });
  opened.push(k);
  return k;
}

beforeAll(async () => {
  container = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine'));
  connectionString = container.getConnectionUri();
}, 120_000);

afterEach(async () => {
  while (opened.length > 0) {
    const k = opened.pop()!;
    try {
      await k.schema.dropTable('decisions_v1_decisions').ifExists().execute();
    } catch {
      /* */
    }
    await k.destroy().catch(() => {});
  }
});

afterAll(async () => {
  if (container) await stopPostgresContainer(container);
});

async function freshStore(): Promise<DecisionStore> {
  const db = makeKysely();
  await runDecisionsMigration(db);
  return createDecisionsStore(db);
}

it('refuses a call larger than the IPC frame without persisting a truncated approval', async () => {
  const store = await freshStore();
  const decision = base({ call: { id: 'large', name: 'write', input: { text: '\u{1f642}'.repeat(1_100_000) } } });
  await expect(store.create(decision)).rejects.toMatchObject({ code: 'invalid-payload' });
  expect(await store.get(decision.id, decision.ownerUserId)).toBeNull();
});

const T0 = '2026-08-20T09:00:00.000Z';
const T_SOON = '2026-08-20T09:00:05.000Z';
const T_LATE = '2026-08-20T13:00:00.000Z';
const EXPIRES = '2026-08-22T09:00:00.000Z';
/** The rows' owner taking their own yes, in their own turn (TASK-1095 `ApprovalTaker`). */
const OWNER = { userId: 'u1', outsider: false, conversationId: 'c1' } as const;

function base(over: Partial<Decision> = {}): Decision {
  return {
    id: 'dec_1',
    agentId: 'a1',
    ownerUserId: 'u1',
    conversationId: 'c1',
    kind: 'action',
    attendance: 'attended',
    status: 'pending',
    call: {
      id: 'call-1',
      name: 'request_connector',
      // Model-authored, stored verbatim. The round-trip test below is what
      // makes "the replay is byte-faithful" more than an intention.
      input: { reason: 'I need the Linear key', nested: { b: 2, a: [1, 2] } },
    },
    callFingerprint: 'fp-1',
    ruleId: 'connectors.request',
    // Captured at hold time. An irreversible call the host makes waits out the
    // undo window first.
    irreversible: false,
    freshness: null,
    summary: 'Wants to gain access to a new service or key',
    detail: 'It stopped before running request_connector.',
    preview: null,
    primaryLabel: 'Yes, go ahead',
    secondaryLabel: 'Show me the details',
    ghostLabel: "No — I'll handle it",
    approvedText: 'You said yes, so it may gain access to a new service or key.',
    dismissedText: 'You turned this down. Nothing ran.',
    createdAt: T0,
    expiresAt: EXPIRES,
    resolvedAt: null,
    staleReason: null,
    consumedAt: null,
    replayDueAt: null,
    replayClaimedAt: null,
    // Stamped when the HOST actually made the call — the other half of
    // `consumedAt`, which records the agent making it.
    replayedAt: null,
    replayAbandonedAt: null,
    replayError: null,
    deliveryDueAt: null,
    deliveredAt: null,
    approvalScope: 'once',
    consentExpectedRevision: null,
    consentDeliveryState: 'none',
    consentGranted: null,
    consentDeliveryClaimedAt: null,
    routineReleaseAt: null,
    routineAuthorizationId: null,
    routineExecutionFingerprint: null,
    routineOutcome: null,
    routineFailureCode: null,
    routineFailureField: null,

    ...over,
  };
}

describe('decisions store — round-trip', () => {
  it('round-trips a decision including the verbatim call', async () => {
    const s = await freshStore();
    const created = await s.create(base());
    const read = await s.get(created.id);
    expect(read).toEqual(base());
    // Byte-faithful, nested structure and array order intact.
    expect(read!.call.input).toEqual(base().call.input);
  });

  it('round-trips the nullable columns as null, not undefined', async () => {
    const s = await freshStore();
    await s.create(base());
    const read = await s.get('dec_1');
    expect(read!.freshness).toBeNull();
    expect(read!.preview).toBeNull();
    expect(read!.resolvedAt).toBeNull();
    expect(read!.staleReason).toBeNull();
    expect(read!.consumedAt).toBeNull();
  });

  it('round-trips a freshness predicate and a preview when they are set', async () => {
    const s = await freshStore();
    await s.create(
      base({
        freshness: { kind: 'thread-head', value: 'msg-8841', label: 'last message 8:41 AM' },
        preview: { meta: 'To: a@b.c', body: 'Friday works.' },
      }),
    );
    const read = await s.get('dec_1');
    expect(read!.freshness).toEqual({
      kind: 'thread-head',
      value: 'msg-8841',
      label: 'last message 8:41 AM',
    });
    expect(read!.preview).toEqual({ meta: 'To: a@b.c', body: 'Friday works.' });
  });

  it('hands back ISO strings, never Dates — a Date in a hook payload is a storage detail', async () => {
    const s = await freshStore();
    await s.create(base());
    const read = await s.get('dec_1');
    expect(typeof read!.createdAt).toBe('string');
    expect(typeof read!.expiresAt).toBe('string');
    expect(read!.createdAt).toBe(T0);
  });
});

describe('decisions store — scoping', () => {
  it('lists only open decisions for the owning user', async () => {
    const s = await freshStore();
    await s.create(base({ id: 'dec_open' }));
    await s.create(base({ id: 'dec_stale', status: 'stale' }));
    await s.create(base({ id: 'dec_done', status: 'dismissed' }));
    const open = await s.list({ ownerUserId: 'u1' });
    expect(open.map((d) => d.id).sort()).toEqual(['dec_open', 'dec_stale']);
  });

  it("never returns another user's decisions", async () => {
    const s = await freshStore();
    await s.create(base({ id: 'dec_mine', ownerUserId: 'u1' }));
    await s.create(base({ id: 'dec_theirs', ownerUserId: 'u2' }));

    expect((await s.list({ ownerUserId: 'u1' })).map((d) => d.id)).toEqual(['dec_mine']);
    // A direct get with the wrong owner is `null`, not the row.
    expect(await s.get('dec_theirs', 'u1')).toBeNull();
    expect((await s.get('dec_theirs', 'u2'))!.id).toBe('dec_theirs');
  });

  it('filters by agent and by exact status when asked', async () => {
    const s = await freshStore();
    await s.create(base({ id: 'dec_a1' }));
    await s.create(base({ id: 'dec_a2', agentId: 'a2' }));
    await s.create(base({ id: 'dec_a1_done', status: 'executed' }));

    expect((await s.list({ ownerUserId: 'u1', agentId: 'a1' })).map((d) => d.id)).toEqual([
      'dec_a1',
    ]);
    expect(
      (await s.list({ ownerUserId: 'u1', status: 'executed' })).map((d) => d.id),
    ).toEqual(['dec_a1_done']);
  });
});

/**
 * TASK-266. The rail's counter, as one question.
 *
 * The counter's sentence is "decisions this agent raised for you in the last 7
 * days, whatever you decided — including the ones that expired", and until this
 * existed there was no read that answered it: `list` takes ONE exact status, so
 * "any status" was seven reads, each of which swept the expiry table first.
 */
describe('decisions store — counting a window', () => {
  /**
   * BOTH IMPLEMENTATIONS, seeded identically and asked the same question.
   *
   * `fake-store.ts` carries a second copy of `count`'s predicates so the
   * pre-call, expiry and replay suites can run without Postgres — and two
   * copies of a rule drift. TASK-254 is the precedent: reverting only the REAL
   * store's predicate left all 33 pre-call tests green, because they run on the
   * fake. This card already produced a smaller instance of the same thing (the
   * fake first compared ISO instants as strings, where the query compares
   * them as instants), which is why the fake is driven here rather than trusted
   * to mirror.
   */
  async function bothStores(seed: (s: DecisionStore) => Promise<void>): Promise<DecisionStore[]> {
    const stores = [await freshStore(), createFakeStore()];
    for (const s of stores) await seed(s);
    return stores;
  }

  it('counts every status inside the window and nothing outside it', async () => {
    const stores = await bothStores(async (s) => {
      // One of each of the seven, all raised inside the window. If a status is
      // ever added to the union, this list stops being exhaustive — and the
      // count does NOT, which is the point: nothing here enumerates them.
      for (const status of DecisionStatusSchema.options) {
        await s.create(base({ id: `dec_${status}`, status, callFingerprint: `fp-${status}` }));
      }
      // Raised before the window opened. Same owner, same agent, still not the
      // answer to "in the last seven days".
      await s.create(
        base({ id: 'dec_old', createdAt: '2026-08-01T09:00:00.000Z', callFingerprint: 'fp-old' }),
      );
    });

    for (const s of stores) {
      expect(
        await s.count({ ownerUserId: 'u1', agentId: 'a1', since: '2026-08-19T09:00:00.000Z' }),
      ).toBe(DecisionStatusSchema.options.length);
    }
  });

  it('takes the window boundary as inclusive — a decision raised ON it is in', async () => {
    const stores = await bothStores(async (s) => {
      await s.create(base({ id: 'dec_edge', createdAt: T0 }));
    });

    for (const s of stores) {
      expect(await s.count({ ownerUserId: 'u1', agentId: 'a1', since: T0 })).toBe(1);
      expect(await s.count({ ownerUserId: 'u1', agentId: 'a1', since: T_SOON })).toBe(0);
    }
  });

  it('counts one owner and one agent — never somebody else\'s row', async () => {
    const stores = await bothStores(async (s) => {
      await s.create(base({ id: 'dec_mine' }));
      await s.create(base({ id: 'dec_theirs', ownerUserId: 'u2', callFingerprint: 'fp-2' }));
      await s.create(base({ id: 'dec_other_agent', agentId: 'a2', callFingerprint: 'fp-3' }));
    });

    for (const s of stores) {
      expect(await s.count({ ownerUserId: 'u1', agentId: 'a1', since: T0 })).toBe(1);
      // No agent named is a wider question, deliberately: everything this
      // person was asked, across the roster. Still only this person.
      expect(await s.count({ ownerUserId: 'u1', since: T0 })).toBe(2);
    }
  });

  it('gives the same answer either side of a sweep — expiry cannot move it', async () => {
    // WHY `decisions:count` DOES NOT SWEEP FIRST, pinned as arithmetic rather
    // than left as a claim in a comment. Expiry rewrites a `status` and stamps
    // a `resolved_at`; it never touches `created_at` and never deletes a row.
    // A count over a `created_at` window that names no status therefore cannot
    // observe the difference — so sweeping before it would buy nothing and
    // cost a table write on every render of the rail.
    const stores = await bothStores(async (s) => {
      await s.create(base({ id: 'dec_due', createdAt: T0, expiresAt: T0 }));
    });

    for (const s of stores) {
      const before = await s.count({ ownerUserId: 'u1', agentId: 'a1', since: T0 });
      expect(await s.expireDue(T_LATE)).toBe(1);
      expect((await s.get('dec_due'))!.status).toBe('expired');
      const after = await s.count({ ownerUserId: 'u1', agentId: 'a1', since: T0 });

      expect(before).toBe(1);
      expect(after).toBe(before);
    }
  });

  it('answers zero for a person who was never asked anything', async () => {
    // Zero is a real answer here and has to be distinguishable from a failure;
    // the rail renders the two differently and this is the read that has to be
    // able to say the first one.
    for (const s of await bothStores(async () => {})) {
      expect(await s.count({ ownerUserId: 'u-nobody', agentId: 'a1', since: T0 })).toBe(0);
    }
  });
});

describe('decisions store — the standing authorisation', () => {
  it('refuses a second unconsumed approval for the same (agent, owner, fingerprint)', async () => {
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });
    await s.create(base({ id: 'dec_2' }));
    // The partial unique index is the guarantee: two approvals of the same
    // call shape cannot both leave an authorisation standing.
    //
    // And it refuses with a TYPED error, not just any error. `decisions:approve`
    // reports this refusal to a person as a sentence and every other write
    // failure to an operator as a fault, so the two have to be distinguishable
    // at the seam rather than guessed at from a driver code the caller sniffs.
    await expect(
      s.claimForApproval('dec_2', { nowIso: T_SOON, status: 'executed' }),
    ).rejects.toThrow(DuplicateAuthorisationError);
  });

  it('lets a NON-unique write failure through as itself', async () => {
    // The other half, and the one that matters more. A deadlock, a lock
    // timeout or a statement timeout under load is a fault; translating it
    // into "already approved" is what stops a person retrying.
    //
    // Simulated against real Postgres with a trigger that raises a real
    // `40P01`, so the store sees exactly the driver error a deadlock produces —
    // no mocking of the layer under test.
    const db = makeKysely();
    await runDecisionsMigration(db);
    const s = createDecisionsStore(db);
    await s.create(base());
    await sql`
      CREATE OR REPLACE FUNCTION decisions_v1_test_boom() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'deadlock detected' USING ERRCODE = '40P01'; END;
      $$ LANGUAGE plpgsql
    `.execute(db);
    await sql`
      CREATE TRIGGER decisions_v1_test_boom_trg
        BEFORE UPDATE ON decisions_v1_decisions
        FOR EACH ROW WHEN (NEW.status = 'executed')
        EXECUTE FUNCTION decisions_v1_test_boom()
    `.execute(db);

    const err = await s
      .claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' })
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(DuplicateAuthorisationError);
    expect((err as Error).message).toContain('deadlock detected');
    // Nothing was written, so a retry is the right recovery.
    expect((await s.get('dec_1'))!.status).toBe('pending');
  });

  it('allows a new approval once the first is consumed', async () => {
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });
    expect((await s.takeApproval('a1', 'fp-1', OWNER, T_SOON))!.id).toBe('dec_1');

    // Raised AFTER the first was answered: a later ask. A hold raised before that answer is its co-open twin (TASK-286), refused below.
    await s.create(base({ id: 'dec_2', createdAt: T_LATE }));
    const second = await s.claimForApproval('dec_2', { nowIso: T_LATE, status: 'executed' });
    expect(second!.status).toBe('executed');
  });

  it('scopes the authorisation to the agent — another agent gets nothing', async () => {
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });
    expect(await s.takeApproval('a2', 'fp-1', OWNER, T_SOON)).toBeNull();
  });

  it('takeApproval is one-shot', async () => {
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });
    expect(await s.takeApproval('a1', 'fp-1', OWNER, T_SOON)).not.toBeNull();
    expect(await s.takeApproval('a1', 'fp-1', OWNER, T_SOON)).toBeNull();
  });

  it('never hands an authorisation to a decision that was not approved', async () => {
    const s = await freshStore();
    await s.create(base());
    expect(await s.takeApproval('a1', 'fp-1', OWNER, T_SOON)).toBeNull();
    await s.markDismissed('dec_1', T_SOON);
    expect(await s.takeApproval('a1', 'fp-1', OWNER, T_SOON)).toBeNull();
  });

  it('exactly one of two concurrent takeApproval calls wins', async () => {
    // Not theoretical: an attended agent retrying its tool call and (from
    // AW-5) a host replay race here.
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });

    const [a, b] = await Promise.all([
      s.takeApproval('a1', 'fp-1', OWNER, T_SOON),
      s.takeApproval('a1', 'fp-1', OWNER, T_SOON),
    ]);
    expect([a, b].filter((r) => r !== null)).toHaveLength(1);
  });

  it('exactly one of many concurrent takeApproval calls wins', async () => {
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });

    const results = await Promise.all(
      Array.from({ length: 8 }, () => s.takeApproval('a1', 'fp-1', OWNER, T_SOON)),
    );
    expect(results.filter((r) => r !== null)).toHaveLength(1);
  });
});

describe('decisions store — transitions are conditional', () => {
  it('approving twice transitions once', async () => {
    const s = await freshStore();
    await s.create(base());
    expect((await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' }))!.status).toBe('executed');
    // Second call finds nothing open to change.
    expect(await s.claimForApproval('dec_1', { nowIso: T_LATE, status: 'executed' })).toBeNull();
    expect((await s.get('dec_1'))!.resolvedAt).toBe(T_SOON);
  });

  it('cannot dismiss something already approved', async () => {
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });
    expect(await s.markDismissed('dec_1', T_LATE)).toBeNull();
  });

  it('markStale re-opens without resolving — no undo window on a non-event', async () => {
    const s = await freshStore();
    await s.create(base({ freshness: { kind: 'thread-head', value: 'old', label: 'l' } }));
    const staled = await s.markStale('dec_1', {
      staleReason: 'Priya replied again',
      freshness: { kind: 'thread-head', value: 'new', label: 'l' },
    });
    expect(staled!.status).toBe('stale');
    expect(staled!.resolvedAt).toBeNull();
    expect(staled!.freshness!.value).toBe('new');
    // Still open, so it is still approvable.
    expect((await s.claimForApproval('dec_1', { nowIso: T_LATE, status: 'executed' }))!.status).toBe('executed');
  });

  it('claimForApproval clears a stale reason that is no longer true', async () => {
    const s = await freshStore();
    await s.create(base({ status: 'stale', staleReason: 'the world moved' }));
    expect((await s.claimForApproval('dec_1', { nowIso: T_LATE, status: 'executed' }))!.staleReason).toBeNull();
  });
});

describe('decisions store — undo', () => {
  it('restores an approved decision to pending, dropping the authorisation', async () => {
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });
    const restored = await s.restore('dec_1');
    expect(restored!.status).toBe('pending');
    expect(restored!.resolvedAt).toBeNull();
    // The standing authorisation is gone with it.
    expect(await s.takeApproval('a1', 'fp-1', OWNER, T_LATE)).toBeNull();
  });

  it('refuses to restore an authorisation that has already been consumed', async () => {
    // That bell cannot be un-rung: re-approving would authorise a SECOND
    // execution of a call that already ran.
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });
    await s.takeApproval('a1', 'fp-1', OWNER, T_SOON);
    expect(await s.restore('dec_1')).toBeNull();
  });

  it('refuses to restore something that was never resolved', async () => {
    const s = await freshStore();
    await s.create(base());
    expect(await s.restore('dec_1')).toBeNull();
  });
});

describe('decisions store — expiry', () => {
  it('expire() moves every open decision past its expiry and touches nothing else', async () => {
    const s = await freshStore();
    await s.create(base({ id: 'dec_due', expiresAt: T0 }));
    await s.create(base({ id: 'dec_due_stale', status: 'stale', expiresAt: T0 }));
    await s.create(base({ id: 'dec_fresh', expiresAt: '2027-01-01T00:00:00.000Z' }));
    await s.create(base({ id: 'dec_done', status: 'dismissed', expiresAt: T0 }));

    expect(await s.expireDue(T_LATE)).toBe(2);
    expect((await s.get('dec_due'))!.status).toBe('expired');
    expect((await s.get('dec_due_stale'))!.status).toBe('expired');
    expect((await s.get('dec_fresh'))!.status).toBe('pending');
    // A finished decision keeps its outcome; expiry is not a rewrite of history.
    expect((await s.get('dec_done'))!.status).toBe('dismissed');
  });

  it('is idempotent — a second sweep moves nothing', async () => {
    const s = await freshStore();
    await s.create(base({ expiresAt: T0 }));
    expect(await s.expireDue(T_LATE)).toBe(1);
    expect(await s.expireDue(T_LATE)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// AW-5. Claiming, deferred replays, failure — everything the approve path
// leans on to make "approving twice does it once" true across two tabs.
// ---------------------------------------------------------------------------

/** T_SOON + the undo window: when a deferred replay comes due. */
const T_REPLAY_DUE = '2026-08-20T09:00:15.000Z';
/** Inside the window — the replay is not due yet. */
const T_REPLAY_EARLY = '2026-08-20T09:00:10.000Z';

describe('decisions store — claimForApproval', () => {
  it('is one-shot: the second claim returns null because SOMEONE ELSE RESOLVED IT', async () => {
    const s = await freshStore();
    await s.create(base());

    const first = await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });
    expect(first!.status).toBe('executed');

    // Null here does NOT mean "no such row" — the row is right there, and a
    // caller that reports "decision not found" is lying about state we have.
    // It means the conditional UPDATE matched nothing because the row is no
    // longer open: another tab, a retried POST, a concurrent replica got it.
    expect(
      await s.claimForApproval('dec_1', { nowIso: T_LATE, status: 'executed' }),
    ).toBeNull();
    expect((await s.get('dec_1'))!.status).toBe('executed');
    expect((await s.get('dec_1'))!.resolvedAt).toBe(T_SOON);
  });

  it('refuses to leave two authorising rows standing for the same (agent, owner, call)', async () => {
    // The partial unique index covers BOTH authorising statuses since AW-5.
    // `executed` and `approved-pending-agent` are equally a standing "yes" at
    // the pre-call gate, so one person's cannot coexist unconsumed for one
    // call shape — otherwise one call would carry two authorisations and run
    // twice.
    const s = await freshStore();
    await s.create(base());
    await s.create(base({ id: 'dec_2' }));

    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });
    await expect(
      s.claimForApproval('dec_2', { nowIso: T_SOON, status: 'approved-pending-agent' }),
    ).rejects.toThrow();
  });

  it('round-trips a deferred replay and clears it on re-claim after an undo', async () => {
    const s = await freshStore();
    await s.create(base({ irreversible: true }));
    const claimed = await s.claimForApproval('dec_1', {
      nowIso: T_SOON,
      status: 'executed',
      replayDueAt: T_REPLAY_DUE,
    });
    expect(claimed!.replayDueAt).toBe(T_REPLAY_DUE);

    // Undo, then approve again without a deferral: the stale due-time must not
    // survive, or the sweep would replay a call the second approval already ran.
    await s.restore('dec_1');
    const again = await s.claimForApproval('dec_1', { nowIso: T_LATE, status: 'executed' });
    expect(again!.replayDueAt).toBeNull();
  });
});

describe('decisions store — the authorisation the agent takes up', () => {
  it("takeApproval honours 'approved-pending-agent' — that is the whole point of the status", async () => {
    // The host could not replay this one (sandbox-only tool). The approval is
    // real and waits at the gate for the agent's next run; refusing it here
    // would make the status a dead end and its receipt a lie.
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'approved-pending-agent' });

    const taken = await s.takeApproval('a1', 'fp-1', OWNER, T_LATE);
    expect(taken!.id).toBe('dec_1');
    expect(taken!.status).toBe('approved-pending-agent');
    // Still one-shot.
    expect(await s.takeApproval('a1', 'fp-1', OWNER, T_LATE)).toBeNull();
  });

  it('takeApproval REFUSES a row whose deferred replay has not run yet', async () => {
    // The host still intends to run this call. Letting the agent consume the
    // authorisation underneath it is exactly how one approval becomes two sends.
    const s = await freshStore();
    await s.create(base({ irreversible: true }));
    await s.claimForApproval('dec_1', {
      nowIso: T_SOON,
      status: 'executed',
      replayDueAt: T_REPLAY_DUE,
    });

    expect(await s.takeApproval('a1', 'fp-1', OWNER, T_REPLAY_EARLY)).toBeNull();

    // …and it stays refused once the sweep has TAKEN the replay. The claim
    // clears `replay_due_at`, so an earlier version of this predicate re-opened
    // the row to the agent for exactly as long as the call was in flight — one
    // approval, two sends. `replay_claimed_at` is what holds the door shut
    // across that window.
    const claimed = await s.claimDueReplays(T_LATE, 10);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]!.replayDueAt).toBeNull();
    expect(claimed[0]!.replayClaimedAt).toBe(T_LATE);
    expect(await s.takeApproval('a1', 'fp-1', OWNER, T_LATE)).toBeNull();

    // And it is still refused after the call has actually gone out.
    await s.markReplayed('dec_1', T_LATE);
    expect(await s.takeApproval('a1', 'fp-1', OWNER, T_LATE)).toBeNull();
  });

  it('takeApproval REFUSES a row whose IMMEDIATE replay is in flight', async () => {
    // The reversible path claims and replays in one breath, but "one breath"
    // is still milliseconds of network. A byte-identical agent call landing in
    // that window must not be able to spend the same yes.
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', {
      nowIso: T_SOON,
      status: 'executed',
      replayClaimedAt: T_SOON,
    });

    expect(await s.takeApproval('a1', 'fp-1', OWNER, T_SOON)).toBeNull();
    // Undo is refused in that window too: the call is already on its way out.
    expect(await s.restore('dec_1')).toBeNull();
  });

  it('takeApproval HONOURS an attended approval, which the host never replays', async () => {
    // The counter-control: without it the two tests above could pass simply
    // because `takeApproval` had stopped working.
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });
    expect((await s.takeApproval('a1', 'fp-1', OWNER, T_SOON))!.id).toBe('dec_1');
  });
});

/**
 * TASK-1095. A standing yes is one person's answer about one call, so only that
 * person's turn may spend it, and an outsider's turn (someone with no access to
 * the agent, run as whoever connected the Slack channel) only a yes given on
 * the unattended path, never one a person gave in their own chat
 * (`ApprovalTaker`). Both stores, so the fake the gate's unit tests run on
 * cannot drift from the SQL.
 */
describe('decisions store — whose yes it is (TASK-1095)', () => {
  const TEAM_MATE = { userId: 'u2', outsider: false, conversationId: 'c2' } as const;
  /**
   * An outsider's turn runs AS the person who connected the channel, in the
   * conversation its question was raised in (`base` raises `dec_1` in c1).
   */
  const OUTSIDER = { userId: 'u1', outsider: true, conversationId: 'c1' } as const;
  /** The same outsider-mode turn, but in another conversation than the yes's. */
  const OUTSIDER_ELSEWHERE = { userId: 'u1', outsider: true, conversationId: 'c-other' } as const;

  /** u1's `dec_1`, claimed into `status`, on real Postgres and on the fake. */
  async function approvedOnBoth(
    over: Partial<Decision>,
    status: 'executed' | 'approved-pending-agent' = 'executed',
  ): Promise<Array<[string, DecisionStore]>> {
    const legs: Array<[string, DecisionStore]> = [
      ['postgres', await freshStore()],
      ['fake', createFakeStore()],
    ];
    for (const [, s] of legs) {
      await s.create(base(over));
      await s.claimForApproval('dec_1', { nowIso: T_SOON, status });
    }
    return legs;
  }

  it("a team-mate's identical call on the same agent takes nothing, and the yes stands for its owner", async () => {
    for (const [leg, s] of await approvedOnBoth({ attendance: 'attended' })) {
      expect(await s.takeApproval('a1', 'fp-1', TEAM_MATE, T_SOON), leg).toBeNull();
      expect((await s.get('dec_1'))!.consumedAt, leg).toBeNull();
      // The counter-control: the refusal is about whose yes, not a take that
      // stopped working.
      expect((await s.takeApproval('a1', 'fp-1', OWNER, T_SOON))?.id, leg).toBe('dec_1');
    }
  });

  it("a parked yes waits for its owner's next identical call, not a team-mate's", async () => {
    for (const [leg, s] of await approvedOnBoth(
      { attendance: 'unattended' },
      'approved-pending-agent',
    )) {
      expect(await s.takeApproval('a1', 'fp-1', TEAM_MATE, T_LATE), leg).toBeNull();
      expect((await s.takeApproval('a1', 'fp-1', OWNER, T_LATE))?.id, leg).toBe('dec_1');
    }
  });

  it("an outsider's turn never takes an attended yes, though it runs as that yes's owner", async () => {
    for (const [leg, s] of await approvedOnBoth({ attendance: 'attended' })) {
      expect(await s.takeApproval('a1', 'fp-1', OUTSIDER, T_SOON), leg).toBeNull();
      expect((await s.get('dec_1'))!.consumedAt, leg).toBeNull();
      expect((await s.takeApproval('a1', 'fp-1', OWNER, T_SOON))?.id, leg).toBe('dec_1');
    }
  });

  it("an outsider's turn takes an unattended yes: its own question, answered from Today", async () => {
    // The counter-control for the test above: an outsider rule that took
    // nothing at all would pass it too.
    for (const [leg, s] of await approvedOnBoth(
      { attendance: 'unattended' },
      'approved-pending-agent',
    )) {
      expect((await s.takeApproval('a1', 'fp-1', OUTSIDER, T_LATE))?.id, leg).toBe('dec_1');
    }
  });

  it("an outsider's turn never takes an unattended yes raised in another conversation", async () => {
    // The connector's own unattended yes (a parked routine call, an outsider
    // question in another thread) is theirs, not every outsider's: an
    // outsider-mode turn runs AS the connector, so the owner match alone would
    // let it spend one raised anywhere. Only its own conversation's.
    for (const [leg, s] of await approvedOnBoth(
      { attendance: 'unattended' },
      'approved-pending-agent',
    )) {
      expect(await s.takeApproval('a1', 'fp-1', OUTSIDER_ELSEWHERE, T_LATE), leg).toBeNull();
      expect((await s.get('dec_1'))!.consumedAt, leg).toBeNull();
      expect(await s.takeApproval('a1', 'fp-1', { ...OUTSIDER, conversationId: null }, T_LATE), leg).toBeNull();
      expect(await s.takeApproval('a1', 'fp-1', { ...OUTSIDER, conversationId: '' }, T_LATE), leg).toBeNull();
      // The counter-control: in its own conversation, it is spent.
      expect((await s.takeApproval('a1', 'fp-1', OUTSIDER, T_LATE))?.id, leg).toBe('dec_1');
    }
  });

  it("an outsider's turn with no conversation never takes a yes raised with none: one empty conversation is not another's", async () => {
    for (const [leg, s] of await approvedOnBoth(
      { attendance: 'unattended', conversationId: '' },
      'approved-pending-agent',
    )) {
      expect(await s.takeApproval('a1', 'fp-1', { ...OUTSIDER, conversationId: '' }, T_LATE), leg).toBeNull();
      expect(await s.findRoutineApproval('a1', { ...OUTSIDER, conversationId: '' }, 'fp-1', T_LATE), leg).toBeNull();
      expect((await s.get('dec_1'))!.consumedAt, leg).toBeNull();
      // The counter-control: its owner's own turn still takes it.
      expect((await s.takeApproval('a1', 'fp-1', { ...OWNER, conversationId: '' }, T_LATE))?.id, leg).toBe('dec_1');
    }
  });

  it("a member's own turn takes their yes from any conversation: the conversation rule is the outsider's only", async () => {
    for (const [leg, s] of await approvedOnBoth(
      { attendance: 'unattended' },
      'approved-pending-agent',
    )) {
      const elsewhere = { ...OWNER, conversationId: 'c-other' };
      expect((await s.takeApproval('a1', 'fp-1', elsewhere, T_LATE))?.id, leg).toBe('dec_1');
    }
  });

  it("findRoutineApproval: an outsider's turn never goes ahead on an unattended yes from another conversation", async () => {
    for (const [leg, s] of await approvedOnBoth({ attendance: 'unattended' })) {
      expect(await s.findRoutineApproval('a1', OUTSIDER_ELSEWHERE, 'fp-1', T_SOON), leg).toBeNull();
      expect(await s.findRoutineApproval('a1', { ...OUTSIDER, conversationId: null }, 'fp-1', T_SOON), leg).toBeNull();
      expect((await s.findRoutineApproval('a1', OUTSIDER, 'fp-1', T_SOON))?.id, leg).toBe('dec_1');
      const elsewhere = { ...OWNER, conversationId: 'c-other' };
      expect((await s.findRoutineApproval('a1', elsewhere, 'fp-1', T_SOON))?.id, leg).toBe('dec_1');
    }
  });

  it('a taker that does not say `outsider: false` is taken for an outsider: it fails closed', async () => {
    for (const [leg, s] of await approvedOnBoth({ attendance: 'attended' })) {
      const unsaid = { userId: 'u1', conversationId: 'c1' } as unknown as ApprovalTaker;
      expect(await s.takeApproval('a1', 'fp-1', unsaid, T_SOON), leg).toBeNull();
      expect(await s.findRoutineApproval('a1', unsaid, 'fp-1', T_SOON), leg).toBeNull();
    }
  });

  it("findRoutineApproval, the same rule: no team-mate's and no outsider's turn goes ahead on an attended yes", async () => {
    for (const [leg, s] of await approvedOnBoth({ attendance: 'attended' })) {
      expect(await s.findRoutineApproval('a1', TEAM_MATE, 'fp-1', T_SOON), leg).toBeNull();
      expect(await s.findRoutineApproval('a1', OUTSIDER, 'fp-1', T_SOON), leg).toBeNull();
      expect((await s.findRoutineApproval('a1', OWNER, 'fp-1', T_SOON))?.id, leg).toBe('dec_1');
    }
  });

  it("findRoutineApproval: an outsider's turn goes ahead on an unattended yes", async () => {
    for (const [leg, s] of await approvedOnBoth({ attendance: 'unattended' })) {
      expect((await s.findRoutineApproval('a1', OUTSIDER, 'fp-1', T_SOON))?.id, leg).toBe('dec_1');
    }
  });

  /**
   * TASK-1095 review: the standing-authorisation slot is ONE PERSON'S, keyed
   * (agent, owner, call shape). Keyed on (agent, call shape) alone, u1's yes
   * refused u2's approval of u2's own identical call for as long as u1's
   * stood, and a parked yes can stand until its owner's next identical call,
   * which may never come.
   */
  for (const status of ['executed', 'approved-pending-agent'] as const) {
    it(`two team-mates' yeses for the identical call stand at once (${status}), and each turn spends only its own`, async () => {
      for (const [leg, s] of [
        ['postgres', await freshStore()],
        ['fake', createFakeStore()],
      ] as const) {
        await s.create(base());
        await s.create(base({ id: 'dec_u2', ownerUserId: 'u2', conversationId: 'c2' }));
        expect(await s.claimForApproval('dec_1', { nowIso: T_SOON, status }), leg).toMatchObject({ status });
        // Not refused: u1's yes holds u1's slot, not u2's.
        expect(await s.claimForApproval('dec_u2', { nowIso: T_SOON, status }), leg).toMatchObject({ status });

        expect((await s.takeApproval('a1', 'fp-1', TEAM_MATE, T_LATE))?.id, leg).toBe('dec_u2');
        expect((await s.get('dec_1'))!.consumedAt, leg).toBeNull();
        expect(await s.takeApproval('a1', 'fp-1', TEAM_MATE, T_LATE), leg).toBeNull();
        expect((await s.takeApproval('a1', 'fp-1', OWNER, T_LATE))?.id, leg).toBe('dec_1');
        expect(await s.takeApproval('a1', 'fp-1', OWNER, T_LATE), leg).toBeNull();
      }
    });
  }

  it("still refuses the same person's second standing yes for the identical call, beside a team-mate's", async () => {
    for (const [leg, s] of [
      ['postgres', await freshStore()],
      ['fake', createFakeStore()],
    ] as const) {
      await s.create(base());
      await s.create(base({ id: 'dec_u2', ownerUserId: 'u2', conversationId: 'c2' }));
      // u1 again, in another thread: the second open row an undo leaves behind.
      await s.create(base({ id: 'dec_1b', conversationId: 'c3' }));
      await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });
      await s.claimForApproval('dec_u2', { nowIso: T_SOON, status: 'executed' });

      const err = await s
        .claimForApproval('dec_1b', { nowIso: T_SOON, status: 'approved-pending-agent' })
        .then(() => null, (e: unknown) => e);
      expect(err, leg).toBeInstanceOf(DuplicateAuthorisationError);
      expect((await s.get('dec_1b'))!.status, leg).toBe('pending');
    }
  });

  it('an authorising row written directly meets the same per-person slot, on both stores', async () => {
    // The insert path of the slot, which the fake mirrors separately from the claim.
    const standing = { status: 'approved-pending-agent', resolvedAt: T_SOON } as const;
    for (const [leg, s] of [
      ['postgres', await freshStore()],
      ['fake', createFakeStore()],
    ] as const) {
      await s.create(base(standing));
      await s.create(base({ ...standing, id: 'dec_u2', ownerUserId: 'u2', conversationId: 'c2' }));
      await expect(
        s.create(base({ ...standing, id: 'dec_1b', conversationId: 'c3' })),
        leg,
      ).rejects.toThrow();
      expect(await s.get('dec_1b'), leg).toBeNull();
    }
  });
});

/**
 * The previous release's statements for the standing-authorisation index,
 * verbatim (`migrations.ts` before the TASK-1095 review fix). A boot of that
 * release runs them, as they are, against whatever this release left behind:
 * that is the deploy's rollback window.
 */
const PREVIOUS_RELEASE_INDEX = [
  sql`DROP INDEX IF EXISTS decisions_v1_approved_unconsumed`,
  sql`
    CREATE UNIQUE INDEX IF NOT EXISTS decisions_v1_authorised_unconsumed
      ON decisions_v1_decisions (agent_id, call_fingerprint)
      WHERE status IN ('executed', 'approved-pending-agent')
        AND consumed_at IS NULL
        AND replayed_at IS NULL
  `,
] as const;

describe('decisions migration — one standing yes per person, agent and call (TASK-1095)', () => {
  /**
   * Every UNIQUE index on the table but its primary key: where the guarantee
   * lives. With its oid, so "changes nothing" also means "rebuilt nothing": a
   * swap at every boot would hold the table's write lock on every boot.
   */
  async function uniqueIndexes(
    db: Kysely<DecisionsDatabase>,
  ): Promise<Array<{ indexname: string; indexdef: string; oid: string }>> {
    const { rows } = await sql<{ indexname: string; indexdef: string; oid: string }>`
      SELECT indexname, indexdef,
             to_regclass(format('%I.%I', schemaname, indexname))::oid::text AS oid
        FROM pg_indexes
       WHERE schemaname = current_schema()
         AND tablename = 'decisions_v1_decisions'
         AND indexdef LIKE 'CREATE UNIQUE INDEX %'
         AND indexname <> 'decisions_v1_decisions_pkey'
       ORDER BY indexname`.execute(db);
    return rows;
  }

  const predicate = (indexdef: string): string => indexdef.slice(indexdef.indexOf(' WHERE '));

  /**
   * A database the previous release migrated. This release's migration builds
   * the same table, column for column, so only the index needs putting back.
   */
  async function migratedByPreviousRelease(): Promise<Kysely<DecisionsDatabase>> {
    const db = makeKysely();
    await runDecisionsMigration(db);
    await sql`DROP INDEX decisions_v1_authorised_unconsumed`.execute(db);
    for (const statement of PREVIOUS_RELEASE_INDEX) await statement.execute(db);
    const [previous] = await uniqueIndexes(db);
    expect(previous!.indexdef).toContain('(agent_id, call_fingerprint)');
    return db;
  }

  /** u1's and u2's yeses for the identical call on the shared agent, both standing. */
  async function twoTeamMatesApproved(s: DecisionStore): Promise<void> {
    await s.create(base());
    await s.create(base({ id: 'dec_u2', ownerUserId: 'u2', conversationId: 'c2' }));
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'approved-pending-agent' });
    await s.claimForApproval('dec_u2', { nowIso: T_SOON, status: 'approved-pending-agent' });
  }

  it('gives a fresh database the one index, keyed (agent, owner, call), and a second run changes nothing', async () => {
    const db = makeKysely();
    await runDecisionsMigration(db);
    const first = await uniqueIndexes(db);
    expect(first).toHaveLength(1);
    expect(first[0]!.indexname).toBe('decisions_v1_authorised_unconsumed');
    expect(first[0]!.indexdef).toContain('(agent_id, owner_user_id, call_fingerprint)');

    await runDecisionsMigration(db);
    expect(await uniqueIndexes(db)).toEqual(first);
  });

  it('upgrades a database the previous release migrated: same name and predicate, keyed on the owner too', async () => {
    const db = await migratedByPreviousRelease();
    const [previous] = await uniqueIndexes(db);
    const s = createDecisionsStore(db);
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'approved-pending-agent' });
    await s.create(base({ id: 'dec_u2', ownerUserId: 'u2', conversationId: 'c2' }));
    // The bug, before the upgrade: u1's standing yes refuses u2's own.
    await expect(
      s.claimForApproval('dec_u2', { nowIso: T_SOON, status: 'approved-pending-agent' }),
    ).rejects.toThrow(DuplicateAuthorisationError);

    await runDecisionsMigration(db);
    const after = await uniqueIndexes(db);
    expect(after).toHaveLength(1);
    expect(after[0]!.indexname).toBe('decisions_v1_authorised_unconsumed');
    expect(after[0]!.indexdef).toContain('(agent_id, owner_user_id, call_fingerprint)');
    expect(predicate(after[0]!.indexdef)).toBe(predicate(previous!.indexdef));

    // u1's yes kept its slot through the upgrade; u2's now has its own.
    expect(
      await s.claimForApproval('dec_u2', { nowIso: T_SOON, status: 'approved-pending-agent' }),
    ).toMatchObject({ status: 'approved-pending-agent' });
    await s.create(base({ id: 'dec_1b', conversationId: 'c3' }));
    await expect(
      s.claimForApproval('dec_1b', { nowIso: T_SOON, status: 'approved-pending-agent' }),
    ).rejects.toThrow(DuplicateAuthorisationError);

    await runDecisionsMigration(db);
    expect(await uniqueIndexes(db)).toEqual(after);
  });

  it("a rollback to the previous release still boots while two team-mates' yeses stand", async () => {
    // That release's boot creates its (agent, call) index IF NOT EXISTS. Under
    // any other name this index would leave that name free, the create would
    // run over two standing yeses for one (agent, call), fail on them, and
    // fail that host's boot: init-failed, in the middle of a rollback.
    const db = makeKysely();
    await runDecisionsMigration(db);
    await twoTeamMatesApproved(createDecisionsStore(db));
    const upgraded = await uniqueIndexes(db);

    for (const statement of PREVIOUS_RELEASE_INDEX) await statement.execute(db);
    expect(await uniqueIndexes(db)).toEqual(upgraded);

    // And rolling forward again finds nothing to do.
    await runDecisionsMigration(db);
    expect(await uniqueIndexes(db)).toEqual(upgraded);
  });

  it('two hosts upgrading at once: both boots queue on the swap lock, and once it is released both finish with the one index in place', async () => {
    const db = await migratedByPreviousRelease();
    // Another session holds the swap's lock, so both boots stop at it.
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const holding = new Promise<void>((r) => (held = r));
    const holder = makeKysely();
    const holderDone = holder.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext('decisions_v1_authorised_unconsumed'))`.execute(trx);
      held();
      await released;
    });
    await holding;

    let boots: Array<Promise<unknown>> = [];
    try {
      boots = [makeKysely(), makeKysely()].map((other) =>
        runDecisionsMigration(other).then(() => null, (e: unknown) => e),
      );
      await vi.waitFor(
        async () => {
          const { rows } = await sql<{ n: number }>`
            SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`.execute(db);
          if ((rows[0]?.n ?? 0) < 2) throw new Error('both boots are not waiting on the lock yet');
        },
        { timeout: 10_000, interval: 10 },
      );
    } finally {
      // Whatever happened: a pool cannot close over a transaction left open.
      release();
      await holderDone;
    }

    expect(await Promise.all(boots)).toEqual([null, null]);
    const after = await uniqueIndexes(db);
    expect(after).toHaveLength(1);
    expect(after[0]!.indexname).toBe('decisions_v1_authorised_unconsumed');
    expect(after[0]!.indexdef).toContain('(agent_id, owner_user_id, call_fingerprint)');
  });
});

/**
 * TASK-277's fallback takes the flight AFTER the row was already claimed,
 * because the attended path claims expecting the warm agent to make the call
 * and only then finds out the delivery failed. That makes this the fourth guard
 * over the same three columns, and the one most likely to drift from the other
 * three — so its predicates get pinned here rather than only through the canary.
 */
describe('decisions store — claimReplayFlight', () => {
  /** The real store and the fake, asked the identical question. */
  async function bothStores(over: Partial<Decision> = {}): Promise<DecisionStore[]> {
    const real = await freshStore();
    const fake = createFakeStore();
    for (const s of [real, fake]) {
      await s.create(base());
      // The attended claim: `executed`, and deliberately NO flight — the host
      // did not know it would be the one calling.
      await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });
      if (Object.keys(over).length > 0) {
        // The one column each case is about, set the way the real path sets it.
        if (over.consumedAt !== undefined) await s.takeApproval('a1', 'fp-1', OWNER, T_SOON);
        if (over.replayedAt !== undefined) await s.markReplayed('dec_1', T_SOON);
      }
    }
    return [real, fake];
  }

  it('takes the flight on an attended-claimed row nothing has touched', async () => {
    // The counter-control. Without it every refusal below could pass simply
    // because the method had stopped working.
    for (const s of await bothStores()) {
      const taken = await s.claimReplayFlight('dec_1', T_SOON);
      expect(taken).not.toBeNull();
      expect(taken!.replayClaimedAt).toBe(T_SOON);
      // And the row is now closed to undo and to the agent, which is the whole
      // reason the flight is taken before the call rather than after it.
      expect(await s.restore('dec_1')).toBeNull();
      expect(await s.takeApproval('a1', 'fp-1', OWNER, T_SOON)).toBeNull();
    }
  });

  it('REFUSES a row the agent has already consumed', async () => {
    // The window between the claim and this write: the row is `executed` with
    // every marker null, and `takeApproval` needs only `replay_claimed_at IS
    // NULL` to spend it. A byte-identical agent call landing there consumes the
    // yes — and a flight taken on top would send the same call a SECOND time.
    for (const s of await bothStores({ consumedAt: T_SOON })) {
      expect((await s.get('dec_1'))!.consumedAt).not.toBeNull();
      expect(await s.claimReplayFlight('dec_1', T_LATE)).toBeNull();
      // Refusing left the row alone: no half-written flight on a consumed row.
      expect((await s.get('dec_1'))!.replayClaimedAt).toBeNull();
    }
  });

  it('REFUSES a row the host has already replayed', async () => {
    for (const s of await bothStores({ replayedAt: T_SOON })) {
      expect(await s.claimReplayFlight('dec_1', T_LATE)).toBeNull();
    }
  });

  it('REFUSES a row an undo re-opened, and a row already parked for the agent', async () => {
    // The two statuses the fallback can find underneath it. `pending` is undo
    // winning the race; `approved-pending-agent` is a row that is the AGENT's
    // to perform — a flight stamped there would never be cleared, and
    // `takeApproval` would refuse the agent forever.
    for (const s of [await freshStore(), createFakeStore()]) {
      await s.create(base());
      await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });
      await s.restore('dec_1');
      expect((await s.get('dec_1'))!.status).toBe('pending');
      expect(await s.claimReplayFlight('dec_1', T_LATE)).toBeNull();

      await s.claimForApproval('dec_1', { nowIso: T_LATE, status: 'approved-pending-agent' });
      expect(await s.claimReplayFlight('dec_1', T_LATE)).toBeNull();
    }
  });

  it('is one-shot — a second flight on the same row returns null', async () => {
    for (const s of await bothStores()) {
      expect(await s.claimReplayFlight('dec_1', T_SOON)).not.toBeNull();
      expect(await s.claimReplayFlight('dec_1', T_LATE)).toBeNull();
    }
  });
});

describe('decisions store — deferred replays', () => {
  it('claims a due replay exactly once', async () => {
    const s = await freshStore();
    await s.create(base({ irreversible: true }));
    await s.claimForApproval('dec_1', {
      nowIso: T_SOON,
      status: 'executed',
      replayDueAt: T_REPLAY_DUE,
    });

    const first = await s.claimDueReplays(T_LATE, 10);
    expect(first.map((d) => d.id)).toEqual(['dec_1']);
    // The claim cleared `replay_due_at` in the same statement, so a second
    // sweep — in this process or another replica — gets nothing rather than
    // sending twice.
    expect(await s.claimDueReplays(T_LATE, 10)).toEqual([]);
    expect((await s.get('dec_1'))!.replayDueAt).toBeNull();
  });

  it('leaves a replay whose undo window has not closed alone', async () => {
    const s = await freshStore();
    await s.create(base({ irreversible: true }));
    await s.claimForApproval('dec_1', {
      nowIso: T_SOON,
      status: 'executed',
      replayDueAt: T_REPLAY_DUE,
    });
    expect(await s.claimDueReplays(T_REPLAY_EARLY, 10)).toEqual([]);
    expect((await s.get('dec_1'))!.replayDueAt).toBe(T_REPLAY_DUE);
  });

  it('honours the batch limit and leaves the rest for the next pass', async () => {
    const s = await freshStore();
    // Distinct fingerprints: three unconsumed authorisations for ONE call
    // shape is precisely what the unique index forbids.
    for (const n of [1, 2, 3]) {
      await s.create(base({ id: `dec_${n}`, callFingerprint: `fp-${n}`, irreversible: true }));
      await s.claimForApproval(`dec_${n}`, {
        nowIso: T_SOON,
        status: 'executed',
        replayDueAt: T_REPLAY_DUE,
      });
    }

    expect(await s.claimDueReplays(T_LATE, 2)).toHaveLength(2);
    expect(await s.claimDueReplays(T_LATE, 2)).toHaveLength(1);
    expect(await s.claimDueReplays(T_LATE, 2)).toEqual([]);
  });

  it('a yes given again while the pass is picking the row up keeps its own window', async () => {
    // The pass reads the row as due; then, before it claims it, the person
    // takes that yes back and says yes again. The row is `executed` with a
    // replay due once more, but due LATER. Claiming it would send the call
    // inside the new window, under an Undo the page is still offering.
    //
    // Made certain rather than likely: another connection holds the row with
    // the new due-time written and not committed, so the pass's read still sees
    // the old one and its claim waits on the lock.
    const db = makeKysely();
    await runDecisionsMigration(db);
    const s = createDecisionsStore(db);
    await s.create(base());
    await s.claimForApproval('dec_1', {
      nowIso: T_SOON,
      status: 'executed',
      replayDueAt: T_REPLAY_DUE,
    });

    const dueAgain = new Date(Date.parse(T_LATE) + 10_000).toISOString();
    const other = makeKysely();
    let pass!: Promise<Decision[]>;
    await other.transaction().execute(async (trx) => {
      await trx
        .updateTable('decisions_v1_decisions')
        .set({ replay_due_at: new Date(dueAgain) })
        .where('decision_id', '=', 'dec_1')
        .execute();
      pass = s.claimDueReplays(T_LATE, 10);
      await vi.waitFor(
        async () => {
          const { rows } = await sql<{ n: number }>`
            SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock'`.execute(db);
          expect(rows[0]!.n).toBeGreaterThan(0);
        },
        { timeout: 10_000, interval: 10 },
      );
    });

    expect(await pass).toEqual([]);
    expect(await s.get('dec_1')).toMatchObject({ replayDueAt: dueAgain, replayClaimedAt: null });
    // Not lost: it goes when its own window closes.
    expect((await s.claimDueReplays(dueAgain, 10)).map((d) => d.id)).toEqual(['dec_1']);
  });
});

describe('decisions store — deferred deliveries (TASK-574)', () => {
  /** An attended approval, the way `decisions:approve` writes one now. */
  async function approvedAttended(s: DecisionStore, id = 'dec_1', fp = 'fp-1'): Promise<void> {
    await s.create(base({ id, callFingerprint: fp }));
    await s.claimForApproval(id, {
      nowIso: T_SOON,
      status: 'executed',
      deliveryDueAt: T_REPLAY_DUE,
      continuationReqId: `req-${id}`,
    });
  }

  it('claims a due delivery exactly once, carrying its continuation id', async () => {
    const s = await freshStore();
    await approvedAttended(s);
    expect((await s.get('dec_1'))!.deliveryDueAt).toBe(T_REPLAY_DUE);

    const first = await s.claimDueDeliveries(T_LATE, 10);
    expect(first.map((d) => [d.decision.id, d.continuationReqId])).toEqual([
      ['dec_1', 'req-dec_1'],
    ]);
    expect(first[0]!.decision.deliveryDueAt).toBeNull();
    expect(first[0]!.decision.deliveredAt).toBe(new Date(T_LATE).toISOString());
    expect(await s.claimDueDeliveries(T_LATE, 10)).toEqual([]);
  });

  it('leaves a delivery whose undo window has not closed alone', async () => {
    const s = await freshStore();
    await approvedAttended(s);
    expect(await s.claimDueDeliveries(T_REPLAY_EARLY, 10)).toEqual([]);
    expect((await s.get('dec_1'))!.deliveredAt).toBeNull();
  });

  it('is never reachable from the REPLAY sweep — an attended call is not the host’s to run', async () => {
    const s = await freshStore();
    await approvedAttended(s);
    expect(await s.claimDueReplays(T_LATE, 10)).toEqual([]);
  });

  it('an undo inside the window cancels the delivery outright', async () => {
    const s = await freshStore();
    await approvedAttended(s);
    const restored = await s.restore('dec_1');
    expect(restored!.status).toBe('pending');
    expect(restored!.deliveryDueAt).toBeNull();
    expect(await s.claimDueDeliveries(T_LATE, 10)).toEqual([]);
  });

  it('an undo AFTER the claim is refused — the agent has been told', async () => {
    const s = await freshStore();
    await approvedAttended(s);
    expect(await s.claimDueDeliveries(T_LATE, 10)).toHaveLength(1);
    expect(await s.restore('dec_1')).toBeNull();
    expect((await s.get('dec_1'))!.status).toBe('executed');
  });

  it('an undo and a claim racing each other: exactly one wins', async () => {
    const s = await freshStore();
    await approvedAttended(s);
    const [claimed, restored] = await Promise.all([
      s.claimDueDeliveries(T_LATE, 10),
      s.restore('dec_1'),
    ]);
    // Told XOR undone.
    expect((claimed.length === 1) !== (restored !== null)).toBe(true);
  });

  it('a re-approval after an undo starts clean — the old continuation id is gone', async () => {
    const s = await freshStore();
    await approvedAttended(s);
    await s.restore('dec_1');
    await s.claimForApproval('dec_1', {
      nowIso: T_SOON,
      status: 'executed',
      deliveryDueAt: T_REPLAY_DUE,
      continuationReqId: 'req-again',
    });
    const [only] = await s.claimDueDeliveries(T_LATE, 10);
    expect(only!.continuationReqId).toBe('req-again');
  });

  it('an agent that took the approval up itself is not handed it again', async () => {
    const s = await freshStore();
    await approvedAttended(s);
    const taken = await s.takeApproval('a1', 'fp-1', OWNER, T_SOON);
    expect(taken!.deliveryDueAt).toBeNull();
    expect(await s.claimDueDeliveries(T_LATE, 10)).toEqual([]);
  });

  it('honours the batch limit and leaves the rest for the next pass', async () => {
    const s = await freshStore();
    for (const n of [1, 2, 3]) await approvedAttended(s, `dec_${n}`, `fp-${n}`);
    expect(await s.claimDueDeliveries(T_LATE, 2)).toHaveLength(2);
    expect(await s.claimDueDeliveries(T_LATE, 2)).toHaveLength(1);
    expect(await s.claimDueDeliveries(T_LATE, 2)).toEqual([]);
  });
});

describe('decisions store — a replay that failed', () => {
  it('markFailed records the error and DROPS the standing authorisation', async () => {
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });

    const failed = await s.markFailed('dec_1', { error: 'upstream 503' });
    expect(failed!.status).toBe('failed');
    expect(failed!.replayError).toBe('upstream 503');
    expect(failed!.replayDueAt).toBeNull();

    // An action that did not happen must not leave behind a yes the agent can
    // quietly cash in later: the partial index does not cover `failed`, and
    // neither does `takeApproval`.
    expect(await s.takeApproval('a1', 'fp-1', OWNER, T_LATE)).toBeNull();
  });

  it('parkForAgent moves an executed claim to the agent without touching the yes', async () => {
    // The executor went away between the approval and the deferred replay.
    const s = await freshStore();
    await s.create(base({ irreversible: true }));
    await s.claimForApproval('dec_1', {
      nowIso: T_SOON,
      status: 'executed',
      replayDueAt: T_REPLAY_DUE,
    });

    const parked = await s.parkForAgent('dec_1');
    expect(parked!.status).toBe('approved-pending-agent');
    expect(parked!.replayDueAt).toBeNull();
    expect((await s.takeApproval('a1', 'fp-1', OWNER, T_LATE))!.id).toBe('dec_1');
  });
});

describe('decisions store — undo, with a replay pending', () => {
  it('cancels a deferred replay outright', async () => {
    // This is the entire reason an irreversible call waits: an undo inside the
    // window has to STOP the outward action, not apologise for it afterwards.
    const s = await freshStore();
    await s.create(base({ irreversible: true }));
    await s.claimForApproval('dec_1', {
      nowIso: T_SOON,
      status: 'executed',
      replayDueAt: T_REPLAY_DUE,
    });

    const restored = await s.restore('dec_1');
    expect(restored!.status).toBe('pending');
    expect(restored!.replayDueAt).toBeNull();
    // And the sweep finds nothing to run.
    expect(await s.claimDueReplays(T_LATE, 10)).toEqual([]);
  });

  it("restores an 'approved-pending-agent' row too", async () => {
    // A host that physically cannot replay still parked a real "yes", and a
    // human who said yes by mistake needs the same undo as any other approval.
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'approved-pending-agent' });

    const restored = await s.restore('dec_1');
    expect(restored!.status).toBe('pending');
    expect(restored!.resolvedAt).toBeNull();
    expect(await s.takeApproval('a1', 'fp-1', OWNER, T_LATE)).toBeNull();
  });
});

describe('decisions store — the AW-5 columns', () => {
  it('round-trips irreversible, replayDueAt and replayError through create/get', async () => {
    const s = await freshStore();
    const written = base({
      irreversible: true,
      replayDueAt: T_REPLAY_DUE,
      replayError: 'upstream 503',
    });
    await s.create(written);

    const read = await s.get('dec_1');
    expect(read).toEqual(written);
    // Spelled out: a boolean that round-trips as a string, or as `undefined`
    // for a row written before the column existed, would defer nothing.
    expect(read!.irreversible).toBe(true);
    expect(read!.replayDueAt).toBe(T_REPLAY_DUE);
    expect(read!.replayError).toBe('upstream 503');
  });

  it('defaults an untouched decision to reversible with nothing pending', async () => {
    const s = await freshStore();
    await s.create(base());
    const read = await s.get('dec_1');
    expect(read!.irreversible).toBe(false);
    expect(read!.replayDueAt).toBeNull();
    expect(read!.replayError).toBeNull();
  });
});

describe('decisions store — expiry does not rewrite history', () => {
  it('leaves an already-resolved decision alone', async () => {
    const s = await freshStore();
    await s.create(base({ id: 'dec_approved', expiresAt: T0 }));
    await s.create(base({ id: 'dec_parked', callFingerprint: 'fp-2', expiresAt: T0 }));
    await s.claimForApproval('dec_approved', { nowIso: T_SOON, status: 'executed' });
    await s.claimForApproval('dec_parked', {
      nowIso: T_SOON,
      status: 'approved-pending-agent',
    });

    // Both are long past their expiry, and neither is open any more.
    expect(await s.expireDue(T_LATE)).toBe(0);
    expect((await s.get('dec_approved'))!.status).toBe('executed');
    expect((await s.get('dec_parked'))!.status).toBe('approved-pending-agent');
    // And the standing authorisation survived the sweep.
    expect((await s.takeApproval('a1', 'fp-2', OWNER, T_LATE))!.id).toBe('dec_parked');
  });
});

describe('decisions store — a replay that actually ran', () => {
  it('markReplayed stamps the column, keeps the status, and consumes nothing', async () => {
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });

    const replayed = await s.markReplayed('dec_1', T_SOON);
    // `executed` is still the true statement about this row — the host ran it.
    expect(replayed!.status).toBe('executed');
    expect(replayed!.replayedAt).toBe(T_SOON);
    expect(replayed!.replayDueAt).toBeNull();
    expect(replayed!.replayError).toBeNull();
    // The consume belongs to the AGENT's side of the authorisation. Replay is
    // the execution, so there was never an agent retry to consume.
    expect(replayed!.consumedAt).toBeNull();
  });

  it('leaves nothing for the agent to cash in', async () => {
    // Without `replayed_at`, an agent making the identical call on its next
    // run would sail through the gate on a yes the host already spent.
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });
    await s.markReplayed('dec_1', T_SOON);

    expect(await s.takeApproval('a1', 'fp-1', OWNER, T_LATE)).toBeNull();
  });

  it('refuses the undo — the host already made the call', async () => {
    // Undo cannot un-send an email. Putting the row back on the queue would
    // let a second approval do the whole thing AGAIN.
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });
    await s.markReplayed('dec_1', T_SOON);

    expect(await s.restore('dec_1')).toBeNull();
    expect((await s.get('dec_1'))!.status).toBe('executed');
  });

  it('frees the index slot so the same call can be held and approved again', async () => {
    // The regression this column exists to prevent: a replayed row is HISTORY,
    // not a standing authorisation. If it kept occupying the partial unique
    // index, the next hold of the same call could never be approved — the
    // second claim would die on a unique violation and the human would be
    // stuck looking at a button that always errors.
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });
    await s.markReplayed('dec_1', T_SOON);

    // Raised AFTER the first was answered: a later ask. A hold raised before that answer is its co-open twin (TASK-286), refused below.
    await s.create(base({ id: 'dec_2', createdAt: T_LATE }));
    const second = await s.claimForApproval('dec_2', { nowIso: T_LATE, status: 'executed' });
    expect(second!.status).toBe('executed');
    expect(second!.replayedAt).toBeNull();
  });

  it('round-trips replayedAt through create/get', async () => {
    const s = await freshStore();
    await s.create(base({ replayedAt: T_SOON }));
    expect((await s.get('dec_1'))!.replayedAt).toBe(T_SOON);
  });

  it('stamps even when an undo won the race, and keeps the ORIGINAL resolution instant', async () => {
    // `markReplayed` is the one write in this file that is NOT conditional on
    // status. An undo landing between the executor returning and this stamp
    // would otherwise silently no-op, leaving a `pending` row behind a receipt
    // that says the call went out. The send happened; the row agrees.
    //
    // `resolved_at` must stay the APPROVAL instant, not the replay instant —
    // overwriting it would restart the 10-second undo window after the outward
    // action, which is the one thing the deferral exists to prevent.
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' });
    const undone = await s.restore('dec_1');
    expect(undone!.status).toBe('pending');

    const replayed = await s.markReplayed('dec_1', T_LATE);
    expect(replayed!.status).toBe('executed');
    expect(replayed!.replayedAt).toBe(T_LATE);
    // `restore` cleared it, so this row's first resolution instant is the replay.
    expect(replayed!.resolvedAt).toBe(T_LATE);
    // And it is now beyond undo either way.
    expect(await s.restore('dec_1')).toBeNull();
  });

  it('does not move the resolution instant of a deferred replay', async () => {
    const s = await freshStore();
    await s.create(base());
    await s.claimForApproval('dec_1', {
      nowIso: T_SOON,
      status: 'executed',
      replayDueAt: T_LATE,
    });
    const replayed = await s.markReplayed('dec_1', T_LATE);
    // Approved at T_SOON, sent at T_LATE. The undo window ran from T_SOON.
    expect(replayed!.resolvedAt).toBe(T_SOON);
    expect(replayed!.replayedAt).toBe(T_LATE);
  });

  it('returns null only when the row is gone', async () => {
    const s = await freshStore();
    expect(await s.markReplayed('dec_nope', T_SOON)).toBeNull();
  });

  it('parking a claimed flight hands the authorisation back to the agent', async () => {
    // `parkForAgent` is only ever reached from INSIDE the replay, i.e. on a row
    // the host had already claimed — its executor went away between the
    // approval and the send. Earlier tests parked a row with no in-flight
    // marker, a precondition that never occurs in production, and so missed
    // this: leaving `replay_claimed_at` set parks a decision the agent is then
    // forbidden to pick up, and the call runs ZERO times. Silent inaction is
    // still the failure this package exists to prevent.
    const s = await freshStore();
    await s.create(base({ irreversible: true }));
    await s.claimForApproval('dec_1', {
      nowIso: T_SOON,
      status: 'executed',
      replayDueAt: T_REPLAY_DUE,
    });
    const claimed = await s.claimDueReplays(T_LATE, 10);
    expect(claimed[0]!.replayClaimedAt).toBe(T_LATE);

    const parked = await s.parkForAgent('dec_1');
    expect(parked!.status).toBe('approved-pending-agent');
    expect(parked!.replayClaimedAt).toBeNull();
    expect(parked!.replayedAt).toBeNull();

    // The whole point of the status: the agent performs it on its next run.
    expect((await s.takeApproval('a1', 'fp-1', OWNER, T_LATE))!.id).toBe('dec_1');
  });
});

describe('decisions store — the rows a receipt is derived from', () => {
  /**
   * ONE RULE, TWO LANGUAGES, and this is the seam where they meet.
   *
   * `receiptFor` decides in TypeScript whether a row says anything happened;
   * `listReceiptCandidates` asks the same question in SQL so that a page is
   * exactly a page. Neither can see the other, and the failure when they drift
   * is silent — a row that never reaches a reader is indistinguishable from a
   * row that never happened. So the fixture below walks every status and every
   * marker combination and pins the two against each other, against REAL
   * Postgres rather than the fake.
   *
   * KEYED BY STATUS, not a flat list, and the key set is the point. A flat
   * array — which this was — covers whatever somebody remembered to add, so a
   * new `DecisionStatus` wired into `receiptFor` and omitted here escapes the
   * very guard that claims to catch it. Two things stop that now:
   *
   *   * `satisfies Record<DecisionStatus, …>` — every union member must appear
   *     as a key or this stops compiling. Note what that is NOT worth on its
   *     own: `pnpm build` does not type-check `__tests__`, so it bites in an
   *     editor and in a `tsc` run that includes tests, and nowhere else. It is
   *     documentation with teeth, not the gate.
   *   * the coverage assertion below, against `DecisionStatusSchema.options` —
   *     the enum itself, which cannot fall behind the union. THAT is the gate,
   *     because it fails in `pnpm test` where anyone will actually see it.
   */
  const CASES = {
    pending: [{ name: 'pending', over: { status: 'pending', resolvedAt: null } }],
    stale: [{ name: 'stale', over: { status: 'stale', resolvedAt: null } }],
    dismissed: [{ name: 'dismissed', over: { status: 'dismissed', resolvedAt: T_SOON } }],
    expired: [{ name: 'expired', over: { status: 'expired', resolvedAt: T_SOON } }],
    executed: [
      // Approved, but the call has NOT gone out. Three shapes, and they do not
      // all answer the same (TASK-517): the host's deferred window and the
      // host's in-flight replay have nothing to report yet, while an approval
      // with NO host replay scheduled is standing at the gate for the agent and
      // owes the person the pending-agent line.
      {
        name: 'executed, waiting out the undo window',
        over: { status: 'executed', resolvedAt: T_SOON, irreversible: true, replayDueAt: T_LATE },
      },
      {
        name: 'executed, host replay in flight',
        over: { status: 'executed', resolvedAt: T_SOON, replayClaimedAt: T_SOON },
      },
      {
        name: 'executed, waiting for the warm agent',
        over: { status: 'executed', resolvedAt: T_SOON, attendance: 'attended' },
      },
      {
        name: 'executed, host replayed it',
        over: { status: 'executed', resolvedAt: T_SOON, replayedAt: T_LATE },
      },
      {
        name: 'executed, agent consumed it',
        over: { status: 'executed', resolvedAt: T_SOON, consumedAt: T_LATE },
      },
    ],
    'approved-pending-agent': [
      {
        name: 'parked for the agent',
        over: { status: 'approved-pending-agent', resolvedAt: T_SOON },
      },
      {
        name: 'parked and since performed',
        over: {
          status: 'approved-pending-agent',
          resolvedAt: T_SOON,
          consumedAt: T_LATE,
        },
      },
    ],
    failed: [
      {
        name: 'failed',
        over: { status: 'failed', resolvedAt: T_SOON, replayError: 'upstream 503' },
      },
      {
        // TASK-253's reclaim. Same status, same selection — only the SENTENCE
        // differs, because a crashed flight cannot honestly report that
        // nothing was completed. It is listed here so the SQL/receiptFor pair
        // is pinned across the shape, not only the status.
        name: 'failed after a stranded flight was reclaimed',
        over: {
          status: 'failed',
          resolvedAt: T_SOON,
          replayClaimedAt: T_SOON,
          replayAbandonedAt: T_LATE,
        },
      },
    ],
  } satisfies Record<DecisionStatus, ReadonlyArray<{ name: string; over: Partial<Decision> }>>;

  const FLAT = Object.values(CASES).flat();

  it('covers every status the union declares', () => {
    // The gate the `satisfies` above cannot be, because `pnpm build` does not
    // type-check this file. A status added to `DecisionStatus` — and therefore
    // to the enum, which the `returns` schema forces to stay complete — with
    // no fixture here fails HERE, before it can quietly escape the drift check
    // below.
    expect(Object.keys(CASES).sort()).toEqual([...DecisionStatusSchema.options].sort());
  });

  it('selects exactly the rows receiptFor answers for', async () => {
    const s = await freshStore();
    for (const [i, c] of FLAT.entries()) {
      await s.create(
        base({ id: `dec_${i}`, callFingerprint: `fp-${i}`, ...c.over }),
      );
    }

    const selected = await s.listReceiptCandidates({
      ownerUserId: 'u1',
      agentId: 'a1',
      limit: 100,
    });
    const selectedIds = new Set(selected.map((d) => d.id));

    for (const [i, c] of FLAT.entries()) {
      const row = base({ id: `dec_${i}`, callFingerprint: `fp-${i}`, ...c.over });
      expect(
        { case: c.name, selected: selectedIds.has(row.id) },
        `SQL and receiptFor disagree about "${c.name}"`,
      ).toEqual({ case: c.name, selected: receiptFor(row) !== null });
    }
  });

  it('scopes to one owner and one agent — a shared agent is not a shared queue', async () => {
    const s = await freshStore();
    const resolved: Partial<Decision> = { status: 'failed', resolvedAt: T_SOON };
    await s.create(base({ id: 'mine', callFingerprint: 'fp-a', ...resolved }));
    await s.create(
      base({
        id: 'theirs',
        callFingerprint: 'fp-b',
        ownerUserId: 'u2',
        ...resolved,
      }),
    );
    await s.create(
      base({ id: 'other-agent', callFingerprint: 'fp-c', agentId: 'a2', ...resolved }),
    );

    const rows = await s.listReceiptCandidates({
      ownerUserId: 'u1',
      agentId: 'a1',
      limit: 100,
    });
    expect(rows.map((d) => d.id)).toEqual(['mine']);
  });

  it('pages newest-first on an EXCLUSIVE instant cursor', async () => {
    const s = await freshStore();
    const at = ['09:00', '10:00', '11:00'].map((t) => `2026-08-20T${t}:00.000Z`);
    for (const [i, resolvedAt] of at.entries()) {
      await s.create(
        base({
          id: `dec_${i}`,
          callFingerprint: `fp-${i}`,
          status: 'failed',
          resolvedAt,
        }),
      );
    }

    const page1 = await s.listReceiptCandidates({
      ownerUserId: 'u1',
      agentId: 'a1',
      limit: 2,
    });
    expect(page1.map((d) => d.resolvedAt)).toEqual([at[2], at[1]]);

    const page2 = await s.listReceiptCandidates({
      ownerUserId: 'u1',
      agentId: 'a1',
      limit: 2,
      before: page1.at(-1)!.resolvedAt!,
    });
    // EXCLUSIVE: the cursor row is not served twice.
    expect(page2.map((d) => d.resolvedAt)).toEqual([at[0]]);
  });

  it('orders two decisions answered in the same millisecond stably', async () => {
    // Without the id tie-break the two could swap between the page that hands
    // out the cursor and the page that uses it, which loses one and repeats
    // the other.
    const s = await freshStore();
    for (const id of ['dec_a', 'dec_b', 'dec_c']) {
      await s.create(
        base({ id, callFingerprint: `fp-${id}`, status: 'failed', resolvedAt: T_SOON }),
      );
    }
    const first = await s.listReceiptCandidates({
      ownerUserId: 'u1',
      agentId: 'a1',
      limit: 3,
    });
    const again = await s.listReceiptCandidates({
      ownerUserId: 'u1',
      agentId: 'a1',
      limit: 3,
    });
    expect(again.map((d) => d.id)).toEqual(first.map((d) => d.id));
  });
});

/**
 * TASK-253 — the rows a crashed host leaves behind, and the one write that
 * gets them out of the way.
 *
 * A stranded flight is a row that is `executed`, claimed, un-replayed and
 * unconsumed with nothing left running behind it. THREE paths can produce one,
 * and each is built here the way the plugin builds it rather than by writing
 * the columns out by hand — a fixture that sets `replay_claimed_at` directly
 * would keep passing after the path that sets it stopped existing.
 *
 * The reclaim FAILS the row. It does not retry it. That is the whole safety
 * argument: reclaiming early cannot re-run anything, because nothing here runs
 * anything — the worst it can do is drop an authorisation nobody could cash in
 * anyway, and even that is guarded by the age cutoff the caller passes.
 */
describe('decisions store — reclaiming a stranded flight', () => {
  /** The flight is taken at `T_SOON` (09:00:05) on every path below. */
  const T_INSIDE = '2026-08-20T09:00:04.000Z';
  const T_OUTSIDE = '2026-08-20T09:20:00.000Z';
  const T_RECLAIMED = '2026-08-20T09:20:01.000Z';

  /** The three ways a row ends up `executed` with a flight nobody is flying. */
  const PATHS = {
    /** Unattended, reversible, host executor present: claimed WITH the flight. */
    async immediate(s: DecisionStore): Promise<void> {
      await s.create(base());
      await s.claimForApproval('dec_1', {
        nowIso: T_SOON,
        status: 'executed',
        replayClaimedAt: T_SOON,
      });
    },
    /** Unattended, irreversible: the sweep claims it when the window closes. */
    async deferred(s: DecisionStore): Promise<void> {
      await s.create(base({ irreversible: true }));
      await s.claimForApproval('dec_1', {
        nowIso: T0,
        status: 'executed',
        replayDueAt: T0,
      });
      const claimed = await s.claimDueReplays(T_SOON, 10);
      expect(claimed).toHaveLength(1);
    },
    /** Attended, delivery failed: TASK-277 takes the flight after the claim. */
    async fallback(s: DecisionStore): Promise<void> {
      await s.create(base());
      await s.claimForApproval('dec_1', { nowIso: T0, status: 'executed' });
      expect(await s.claimReplayFlight('dec_1', T_SOON)).not.toBeNull();
    },
  };

  /** Both stores, driven into the stranded state by one of the three paths. */
  async function stranded(path: keyof typeof PATHS): Promise<DecisionStore[]> {
    const stores = [await freshStore(), createFakeStore()];
    for (const s of stores) {
      await PATHS[path](s);
      const row = (await s.get('dec_1'))!;
      expect(row).toMatchObject({
        status: 'executed',
        replayClaimedAt: T_SOON,
        replayedAt: null,
        consumedAt: null,
      });
    }
    return stores;
  }

  const reclaim = (s: DecisionStore, claimedBeforeIso: string): Promise<Decision[]> =>
    s.reclaimStrandedFlights({ nowIso: T_RECLAIMED, claimedBeforeIso, limit: 10 });

  for (const path of Object.keys(PATHS) as Array<keyof typeof PATHS>) {
    it(`recovers a flight stranded on the ${path} path, and frees its index slot`, async () => {
      for (const s of await stranded(path)) {
        const [row] = await reclaim(s, T_OUTSIDE);
        expect(row!.status).toBe('failed');
        expect(row!.replayAbandonedAt).toBe(T_RECLAIMED);
        // The call was never made and this write does not pretend otherwise.
        expect(row!.replayedAt).toBeNull();

        // The point of the whole exercise: the slot is free, so the same call
        // can be held and approved again.
        // Raised AFTER the first was answered: a later ask. A hold raised before that answer is its co-open twin (TASK-286), refused below.
        await s.create(base({ id: 'dec_2', createdAt: T_RECLAIMED }));
        expect(
          await s.claimForApproval('dec_2', { nowIso: T_RECLAIMED, status: 'executed' }),
        ).not.toBeNull();

        // And the abandoned row authorises NOTHING. A reclaim that left a
        // cashable yes behind would be the double-send it exists to avoid.
        expect((await s.get('dec_1'))!.status).toBe('failed');
      }
    });
  }

  it('leaves a flight younger than the cutoff alone — it may still be running', async () => {
    for (const s of await stranded('immediate')) {
      expect(await reclaim(s, T_INSIDE)).toEqual([]);
      expect((await s.get('dec_1'))!.status).toBe('executed');
    }
  });

  it('refuses an executed row with NO flight, however old it is', async () => {
    // An attended approval waiting for its warm agent. It is a live standing
    // authorisation with no clock on it, and failing it would cancel a yes
    // nobody withdrew.
    for (const s of [await freshStore(), createFakeStore()]) {
      await s.create(base());
      await s.claimForApproval('dec_1', { nowIso: T0, status: 'executed' });
      expect(await reclaim(s, T_OUTSIDE)).toEqual([]);
      expect((await s.get('dec_1'))!.status).toBe('executed');
    }
  });

  it('refuses a row parked for the agent, and one that is still open', async () => {
    for (const s of [await freshStore(), createFakeStore()]) {
      await s.create(base({ id: 'dec_parked' }));
      await s.claimForApproval('dec_parked', {
        nowIso: T0,
        status: 'approved-pending-agent',
      });
      await s.create(base({ id: 'dec_open', callFingerprint: 'fp-open' }));

      expect(await reclaim(s, T_OUTSIDE)).toEqual([]);
      expect((await s.get('dec_parked'))!.status).toBe('approved-pending-agent');
      expect((await s.get('dec_open'))!.status).toBe('pending');
    }
  });

  it('refuses a PARKED row that is somehow carrying an old flight', async () => {
    // The two above are refused because a parked or open row has no flight at
    // all, so the age comparison never reaches them — which means neither of
    // them exercises the STATUS predicate. This one does.
    //
    // The shape is written directly because nothing produces it: `parkForAgent`
    // clears `replay_claimed_at` precisely so a parked row cannot carry one.
    // If it ever did, reclaiming it would drop an authorisation the agent was
    // still going to perform — a call that runs zero times, which is the same
    // failure `claimReplayFlight` refuses `approved-pending-agent` to avoid.
    for (const s of [await freshStore(), createFakeStore()]) {
      await s.create(
        base({
          status: 'approved-pending-agent',
          resolvedAt: T0,
          replayClaimedAt: T_SOON,
        }),
      );
      expect(await reclaim(s, T_OUTSIDE)).toEqual([]);
      expect((await s.get('dec_1'))!.status).toBe('approved-pending-agent');
    }
  });

  it('refuses a row whose call ALREADY went out', async () => {
    // The row the host replayed and then crashed before anything else. There
    // is nothing to abandon, and rewriting it to `failed` would replace a true
    // receipt with a false one.
    for (const s of await stranded('immediate')) {
      await s.markReplayed('dec_1', T_SOON);
      expect(await reclaim(s, T_OUTSIDE)).toEqual([]);
      expect((await s.get('dec_1'))!.status).toBe('executed');
    }
  });

  it('refuses a row the AGENT consumed', async () => {
    // Unreachable through the store's own writes today — `claimReplayFlight`
    // and `takeApproval` each refuse what the other has taken — so the row is
    // written directly. The predicate is here so that if a fourth path ever
    // produces the shape, the reclaim cannot cancel an authorisation that has
    // already been spent.
    for (const s of [await freshStore(), createFakeStore()]) {
      await s.create(
        base({
          status: 'executed',
          resolvedAt: T0,
          replayClaimedAt: T_SOON,
          consumedAt: T_SOON,
        }),
      );
      expect(await reclaim(s, T_OUTSIDE)).toEqual([]);
      expect((await s.get('dec_1'))!.status).toBe('executed');
    }
  });

  it('a FROZEN host that thaws writes the truth back, stamp and all', async () => {
    // The sweep gave up; the host had not. `markReplayed` is unconditional on
    // status precisely so the world wins over the row, and this pins that what
    // it leaves behind is coherent: an `executed` row that went out, with no
    // "we gave up on this" marker still attached to it.
    for (const s of await stranded('immediate')) {
      expect(await reclaim(s, T_OUTSIDE)).toHaveLength(1);
      const back = await s.markReplayed('dec_1', T_LATE);
      expect(back!.status).toBe('executed');
      expect(back!.replayedAt).toBe(T_LATE);
      expect(back!.replayAbandonedAt).toBeNull();
      // And the receipt is the success one, with no trace of the abandonment.
      const receipt = receiptFor((await s.get('dec_1'))!)!;
      expect(receipt.outcome).toBe('executed');
      expect(receipt.receipt).toBe((await s.get('dec_1'))!.approvedText);
    }
  });

  it('is one-shot — a second pass over the same row finds nothing', async () => {
    for (const s of await stranded('immediate')) {
      expect(await reclaim(s, T_OUTSIDE)).toHaveLength(1);
      expect(await reclaim(s, T_OUTSIDE)).toEqual([]);
    }
  });

  it('honours the batch limit and leaves the rest for the next pass', async () => {
    for (const s of [await freshStore(), createFakeStore()]) {
      for (const i of [1, 2, 3]) {
        await s.create(base({ id: `dec_${i}`, callFingerprint: `fp-${i}` }));
        await s.claimForApproval(`dec_${i}`, {
          nowIso: T_SOON,
          status: 'executed',
          replayClaimedAt: T_SOON,
        });
      }
      expect(
        await s.reclaimStrandedFlights({
          nowIso: T_RECLAIMED,
          claimedBeforeIso: T_OUTSIDE,
          limit: 2,
        }),
      ).toHaveLength(2);
      expect(
        await s.reclaimStrandedFlights({
          nowIso: T_RECLAIMED,
          claimedBeforeIso: T_OUTSIDE,
          limit: 2,
        }),
      ).toHaveLength(1);
    }
  });
});

/**
 * TASK-1046. The host SENT a connector call and got no reliable answer — a
 * timeout, a dropped connection, a reply it could not read. The call may have
 * landed. `markOutcomeUnknown` writes the shape the stranded-flight reclaim
 * writes, because it means the same thing to a reader: no report, so the
 * receipt says we cannot tell, and never "Nothing was completed".
 */
describe('decisions store — an outcome nobody reported (TASK-1046)', () => {
  const T_ANSWERLESS = '2026-08-20T09:00:50.000Z';

  /** A host flight on its way out, claimed the way `decisions:approve` claims one. */
  async function inFlight(): Promise<DecisionStore[]> {
    const stores = [await freshStore(), createFakeStore()];
    for (const s of stores) {
      await s.create(base({ attendance: 'unattended' }));
      await s.claimForApproval('dec_1', {
        nowIso: T_SOON,
        status: 'executed',
        replayClaimedAt: T_SOON,
      });
    }
    return stores;
  }

  it('markOutcomeUnknown moves a claimed executed row to failed with replay_abandoned_at, keeps resolved_at, clears replay_error', async () => {
    for (const s of [await freshStore(), createFakeStore()]) {
      // Seeded rather than claimed: the claim already clears `replay_error`, so
      // this is the only way a test can see this write clear it too.
      await s.create(
        base({
          attendance: 'unattended',
          status: 'executed',
          resolvedAt: T_SOON,
          replayClaimedAt: T_SOON,
          replayError: 'words from an earlier attempt',
        }),
      );

      const row = await s.markOutcomeUnknown('dec_1', T_ANSWERLESS);

      expect(row).toMatchObject({
        status: 'failed',
        replayAbandonedAt: T_ANSWERLESS,
        resolvedAt: T_SOON,
        replayError: null,
        replayDueAt: null,
        replayedAt: null,
        consumedAt: null,
      });
      // Read back, not trusted from the write's own return.
      expect(await s.get('dec_1')).toEqual(row);
      expect(receiptFor(row!)).toMatchObject({
        outcome: 'failed',
        receipt: ABANDONED_RECEIPT,
        error: null,
      });
    }
  });

  it('with the tool-error code it stores that code, and the receipt says the service said no (review F3)', async () => {
    for (const s of await inFlight()) {
      const row = await s.markOutcomeUnknown('dec_1', T_ANSWERLESS, TOOL_ERROR_REPLAY_CODE);

      expect(row).toMatchObject({
        status: 'failed',
        replayAbandonedAt: T_ANSWERLESS,
        replayError: 'tool-error',
        replayedAt: null,
      });
      expect(await s.get('dec_1')).toEqual(row);
      expect(receiptFor(row!)).toMatchObject({
        outcome: 'failed',
        receipt: TOOL_ERROR_RECEIPT,
        error: null,
      });
      // Spent like any other abandoned row: an identical agent call holds again.
      expect(await s.takeApproval('a1', 'fp-1', OWNER, T_LATE)).toBeNull();
    }
  });

  it('it refuses a row that is not executed', async () => {
    for (const s of [await freshStore(), createFakeStore()]) {
      for (const status of ['pending', 'approved-pending-agent', 'failed', 'dismissed'] as const) {
        const seeded = base({
          id: `dec_${status}`,
          status,
          resolvedAt: status === 'pending' ? null : T_SOON,
        });
        await s.create(seeded);
        expect(await s.markOutcomeUnknown(seeded.id, T_ANSWERLESS)).toBeNull();
        expect(await s.get(seeded.id)).toEqual(seeded);
      }
      expect(await s.markOutcomeUnknown('dec_missing', T_ANSWERLESS)).toBeNull();
    }
  });

  it('the row leaves the standing-authorisation set', async () => {
    for (const s of await inFlight()) {
      expect(await s.markOutcomeUnknown('dec_1', T_ANSWERLESS)).not.toBeNull();

      // It authorises nothing: an identical agent call is held again…
      expect(await s.takeApproval('a1', 'fp-1', OWNER, T_LATE)).toBeNull();
      // …and the index slot is free, so the same call can be held and
      // approved again.
      // Raised AFTER the first was answered: a later ask. A hold raised before that answer is its co-open twin (TASK-286), refused below.
      await s.create(base({ id: 'dec_2', createdAt: T_LATE }));
      expect(
        await s.claimForApproval('dec_2', { nowIso: T_LATE, status: 'executed' }),
      ).not.toBeNull();
    }
  });
});

describe('decisions store — one OPEN question per (agent, call shape)', () => {
  // TASK-254. The gate's collapse lives here because a read-then-create in the
  // caller is a TOCTOU, and two identical `tool:pre-call` events genuinely
  // race. Every case below runs against real Postgres AND the fake, because
  // the fake is what the gate's own unit tests are proved against — a fake
  // answering a different question would let those pass over a store that
  // does not do this.
  const both = async (): Promise<DecisionStore[]> => [await freshStore(), createFakeStore()];

  it('creates when nothing is open for this (agent, call shape)', async () => {
    for (const s of await both()) {
      const out = await s.createOrReuseOpen(base());
      expect(out.created).toBe(true);
      expect(out.decision.id).toBe('dec_1');
      expect((await s.get('dec_1'))!.status).toBe('pending');
    }
  });

  it('hands back the standing OPEN row instead of writing a second', async () => {
    for (const s of await both()) {
      await s.createOrReuseOpen(base());
      const out = await s.createOrReuseOpen(base({ id: 'dec_2' }));
      expect(out.created).toBe(false);
      expect(out.decision.id).toBe('dec_1');
      // The second row was never written — not written and then hidden.
      expect(await s.get('dec_2')).toBeNull();
    }
  });

  it('reuses a STALE row — the freshness guard re-opened it, it is still open', async () => {
    for (const s of await both()) {
      await s.createOrReuseOpen(base());
      await s.markStale('dec_1', { staleReason: 'the draft moved', freshness: null });
      const out = await s.createOrReuseOpen(base({ id: 'dec_2' }));
      expect(out.created).toBe(false);
      expect(out.decision.id).toBe('dec_1');
    }
  });

  for (const [name, close] of [
    ['dismissed', async (s: DecisionStore) => void (await s.markDismissed('dec_1', T_SOON))],
    ['expired', async (s: DecisionStore) => void (await s.markExpired('dec_1', T_SOON))],
    [
      'approved',
      async (s: DecisionStore) =>
        void (await s.claimForApproval('dec_1', { nowIso: T_SOON, status: 'executed' })),
    ],
  ] as const) {
    it(`does NOT reuse a ${name} row — that question has an answer`, async () => {
      for (const s of await both()) {
        await s.createOrReuseOpen(base());
        await close(s);
        const out = await s.createOrReuseOpen(base({ id: 'dec_2' }));
        expect(out.created).toBe(true);
        expect(out.decision.id).toBe('dec_2');
      }
    });
  }

  it('scopes to the AGENT — one agent’s question never stands in for another’s', async () => {
    for (const s of await both()) {
      await s.createOrReuseOpen(base());
      const out = await s.createOrReuseOpen(base({ id: 'dec_2', agentId: 'a2' }));
      expect(out.created).toBe(true);
      expect(out.decision.id).toBe('dec_2');
    }
  });

  it('scopes to the CALL SHAPE — a different call is a different question', async () => {
    for (const s of await both()) {
      await s.createOrReuseOpen(base());
      const out = await s.createOrReuseOpen(base({ id: 'dec_2', callFingerprint: 'fp-2' }));
      expect(out.created).toBe(true);
      expect(out.decision.id).toBe('dec_2');
    }
  });

  it('scopes to the OWNER — a shared agent is not a shared queue', async () => {
    // Reads are owner-scoped, so handing u2 the id of u1's row would give u2 a
    // question they cannot see or answer. Two owners' rows are two questions,
    // and since the TASK-1095 review they no longer collide at approval time
    // either: the standing-authorisation index is keyed on the owner too, so
    // each yes has its own slot and is spent by its own owner's turn. The
    // approve-time twin check (TASK-286) is owner-scoped the same way.
    for (const s of await both()) {
      await s.createOrReuseOpen(base());
      const out = await s.createOrReuseOpen(base({ id: 'dec_2', ownerUserId: 'u2' }));
      expect(out.created).toBe(true);
      expect(out.decision.id).toBe('dec_2');
    }
  });

  it('reuses across the same person’s CONVERSATIONS', async () => {
    // Deliberately wider than the thread: the authorisation this leads to is
    // keyed (agent, owner, fingerprint) with no conversation in it, so two
    // open rows in two threads are two cards for one authorisation.
    for (const s of await both()) {
      await s.createOrReuseOpen(base());
      const out = await s.createOrReuseOpen(base({ id: 'dec_2', conversationId: 'c2' }));
      expect(out.created).toBe(false);
      expect(out.decision.id).toBe('dec_1');
      expect(out.decision.conversationId).toBe('c1');
    }
  });

  it('lets an UNDO put a dismissal back even though the agent has since asked again', async () => {
    // The reachable state that rules out the other design — a second partial
    // unique index over the open statuses, letting the database refuse the
    // duplicate. Dismiss, the agent tries the identical call, undo: two open
    // rows for one (agent, call shape), which such an index would have turned
    // into a THROWN undo on an ordinary sequence, every time it happened.
    //
    // The pair is allowed to exist; it is not allowed to run the call twice.
    // `claimForApproval` refuses whichever twin is approved second once the
    // first has gone out (TASK-286) — see "an approval whose identical twin
    // already went out" below, and the canary's executor counts.
    for (const s of await both()) {
      await s.createOrReuseOpen(base());
      await s.markDismissed('dec_1', T_SOON);
      expect((await s.createOrReuseOpen(base({ id: 'dec_2' }))).created).toBe(true);

      const restored = await s.restore('dec_1');
      expect(restored).not.toBeNull();
      expect(restored!.status).toBe('pending');
      expect(await s.list({ ownerUserId: 'u1' })).toHaveLength(2);
    }
  });

  it('is ATOMIC — eight racing holds of the same call leave exactly one row', async () => {
    // The TOCTOU the caller cannot close on its own: two identical
    // `tool:pre-call` events, each reading "nothing open" before either writes.
    // Real Postgres only — the fake is single-threaded, so it cannot fail this
    // and must not be allowed to claim it passes it.
    const db = new Kysely<DecisionsDatabase>({
      dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString, max: 8 }) }),
    });
    opened.push(db);
    await runDecisionsMigration(db);
    const s = createDecisionsStore(db);
    // Warm every connection first. Postgres opens them lazily, and a pool that
    // is still connecting serialises the callers by accident — which would
    // make this test pass with no guard at all.
    await Promise.all(Array.from({ length: 8 }, () => sql`SELECT 1`.execute(db)));
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        s.createOrReuseOpen(base({ id: `dec_race_${i}` })),
      ),
    );
    expect(results.filter((r) => r.created)).toHaveLength(1);
    const ids = new Set(results.map((r) => r.decision.id));
    expect(ids.size).toBe(1);
    expect(await s.list({ ownerUserId: 'u1' })).toHaveLength(1);
  });
});

/**
 * TASK-286. An undo can leave TWO open rows for one (agent, owner, call
 * shape): dismiss → the agent asks the identical call again → undo. Undo is
 * never refused for that (the TASK-280 ruling), so the pair may exist. It may
 * not run the call twice — and a twin that has gone out has left the partial
 * unique index, so the index can no longer refuse the other one.
 * `claimForApproval` does, and these cases pin exactly when.
 *
 * A TWIN of row S has S's agent, owner and call fingerprint, another id, and an
 * answer given at or after S was raised. It RAN when it authorises and was
 * replayed or consumed; its outcome is UNKNOWN when it failed with
 * `replay_abandoned_at` set. No other twin refuses.
 *
 * Cases 1–10 run on real Postgres AND the fake, which shares the rule through
 * `firstTriedTwin`. Each names its leg, so a red run says which store answered
 * differently. The two races at the end are real Postgres only.
 */
describe('decisions store — an approval whose identical twin already went out (TASK-286)', () => {
  const T_DISMISSED = '2026-08-20T09:00:01.000Z';
  const T_ASKED_AGAIN = '2026-08-20T09:00:02.000Z';
  const T_APPROVED = '2026-08-20T09:00:03.000Z';
  const T_AFTER = '2026-08-20T09:00:04.000Z';

  /** Both stores, named, so a red run says WHICH one answered differently. */
  const both = async (): Promise<Array<readonly [leg: string, s: DecisionStore]>> => [
    ['postgres', await freshStore()],
    ['fake', createFakeStore()],
  ];

  /** The undo route to two OPEN rows for one call: raise, dismiss, the agent asks again, undo. */
  async function openTwins(s: DecisionStore): Promise<void> {
    expect((await s.createOrReuseOpen(base({ attendance: 'unattended' }))).created).toBe(true);
    await s.markDismissed('dec_1', T_DISMISSED);
    expect(
      (
        await s.createOrReuseOpen(
          base({ id: 'dec_2', attendance: 'unattended', createdAt: T_ASKED_AGAIN }),
        )
      ).created,
    ).toBe(true);
    expect(await s.restore('dec_1')).not.toBeNull();
  }

  /** Reversible, unattended: claimed with the flight, then the host's replay returns. */
  async function hostRan(s: DecisionStore, id: string, at = T_APPROVED): Promise<void> {
    expect(
      await s.claimForApproval(id, { nowIso: at, status: 'executed', replayClaimedAt: at }),
    ).not.toBeNull();
    expect((await s.markReplayed(id, at))!.replayedAt).toBe(at);
  }

  /** The approval under test. */
  const claim = (s: DecisionStore, id: string): Promise<Decision | null> =>
    s.claimForApproval(id, { nowIso: T_AFTER, status: 'executed' });

  /** What a claim resolved to, or what it threw. A red run then shows the row it claimed. */
  const settled = (p: Promise<unknown>): Promise<unknown> =>
    p.then(
      (v) => v,
      (e: unknown) => e,
    );

  it('refuses the second approval once its twin was replayed by the host, and leaves it open', async () => {
    for (const [leg, s] of await both()) {
      await openTwins(s);
      await hostRan(s, 'dec_1');

      const err = await settled(claim(s, 'dec_2'));
      expect(err, leg).toBeInstanceOf(IdenticalCallAlreadyTriedError);
      expect(err, leg).toMatchObject({ twinId: 'dec_1', outcome: 'ran' });
      // Refused, not resolved: the card stays open, and still answerable.
      expect((await s.get('dec_2'))!.status, leg).toBe('pending');
    }
  });

  for (const status of ['executed', 'approved-pending-agent'] as const) {
    it(`refuses once the agent took its twin's yes at the gate — ${status}`, async () => {
      for (const [leg, s] of await both()) {
        await openTwins(s);
        expect(await s.claimForApproval('dec_1', { nowIso: T_APPROVED, status }), leg).not.toBeNull();
        expect((await s.takeApproval('a1', 'fp-1', OWNER, T_APPROVED))!.id, leg).toBe('dec_1');

        const err = await settled(claim(s, 'dec_2'));
        expect(err, leg).toBeInstanceOf(IdenticalCallAlreadyTriedError);
        expect(err, leg).toMatchObject({ twinId: 'dec_1', outcome: 'ran' });
        expect((await s.get('dec_2'))!.status, leg).toBe('pending');
      }
    });
  }

  for (const [name, wentOut] of [
    ['no answer came back', (s: DecisionStore) => s.markOutcomeUnknown('dec_1', T_AFTER)],
    [
      'the service answered tool-error',
      (s: DecisionStore) => s.markOutcomeUnknown('dec_1', T_AFTER, TOOL_ERROR_REPLAY_CODE),
    ],
    [
      'a stranded flight was reclaimed',
      (s: DecisionStore) =>
        s.reclaimStrandedFlights({ nowIso: T_AFTER, claimedBeforeIso: T_AFTER, limit: 10 }),
    ],
  ] as const) {
    it(`refuses once its twin went out with no answer — ${name}`, async () => {
      for (const [leg, s] of await both()) {
        await openTwins(s);
        expect(
          await s.claimForApproval('dec_1', {
            nowIso: T_APPROVED,
            status: 'executed',
            replayClaimedAt: T_APPROVED,
          }),
          leg,
        ).not.toBeNull();
        await wentOut(s);
        expect((await s.get('dec_1'))!.replayAbandonedAt, leg).not.toBeNull();

        // It may have landed. Running the twin too is the double send.
        const err = await settled(claim(s, 'dec_2'));
        expect(err, leg).toBeInstanceOf(IdenticalCallAlreadyTriedError);
        expect(err, leg).toMatchObject({ twinId: 'dec_1', outcome: 'outcome-unknown' });
        expect((await s.get('dec_2'))!.status, leg).toBe('pending');
      }
    });
  }

  it('refuses the restored card too, once its newer twin ran first', async () => {
    // The ruling's "the restored card is then unapprovable": the twin the agent
    // raised after the dismissal is approved and runs, and the person learns
    // about the restored card when they press Approve on it.
    for (const [leg, s] of await both()) {
      await openTwins(s);
      await hostRan(s, 'dec_2');

      const err = await settled(claim(s, 'dec_1'));
      expect(err, leg).toBeInstanceOf(IdenticalCallAlreadyTriedError);
      expect(err, leg).toMatchObject({ twinId: 'dec_2', outcome: 'ran' });
      expect((await s.get('dec_1'))!.status, leg).toBe('pending');
    }
  });

  it('leaves a twin that has not gone out to the index — DuplicateAuthorisationError, as before', async () => {
    // In flight: claimed with the host's flight, still holding its index slot.
    for (const [leg, s] of await both()) {
      await openTwins(s);
      expect(
        await s.claimForApproval('dec_1', {
          nowIso: T_APPROVED,
          status: 'executed',
          replayClaimedAt: T_APPROVED,
        }),
        leg,
      ).not.toBeNull();

      const err = await settled(claim(s, 'dec_2'));
      expect(err, leg).toBeInstanceOf(DuplicateAuthorisationError);
      expect(err, leg).not.toBeInstanceOf(IdenticalCallAlreadyTriedError);
      expect((await s.get('dec_2'))!.status, leg).toBe('pending');
    }
  });

  it('lets the twin through when the first one definitely did not run', async () => {
    // A definite failure ran nothing, and its receipt says "Nothing was
    // completed". Approving the other card is the honest retry, and refusing
    // it would say something false.
    for (const [leg, s] of await both()) {
      await openTwins(s);
      await s.claimForApproval('dec_1', {
        nowIso: T_APPROVED,
        status: 'executed',
        replayClaimedAt: T_APPROVED,
      });
      expect(await s.markFailed('dec_1', { error: 'it threw' }), leg).toMatchObject({
        status: 'failed',
        replayAbandonedAt: null,
      });

      expect(await claim(s, 'dec_2'), leg).toMatchObject({ id: 'dec_2', status: 'executed' });
    }
  });

  for (const [name, close] of [
    ['dismissed', (s: DecisionStore) => s.markDismissed('dec_1', T_APPROVED)],
    ['expired', (s: DecisionStore) => s.markExpired('dec_1', T_APPROVED)],
  ] as const) {
    it(`lets the twin through when the first was ${name} — nothing ran`, async () => {
      for (const [leg, s] of await both()) {
        await openTwins(s);
        expect(await close(s), leg).toMatchObject({ status: name });

        expect(await claim(s, 'dec_2'), leg).toMatchObject({ id: 'dec_2', status: 'executed' });
      }
    });
  }

  it('never refuses a LATER ask — a hold raised after the first was answered is a new question', async () => {
    for (const [leg, s] of await both()) {
      await s.create(base());
      await hostRan(s, 'dec_1');
      await s.create(base({ id: 'dec_2', createdAt: T_AFTER }));

      expect(await claim(s, 'dec_2'), leg).toMatchObject({ id: 'dec_2', status: 'executed' });
    }
  });

  it('gives a later identical hold its own card, not the one its twin made unapprovable', async () => {
    // The card an undo left behind is refused for good once its twin ran.
    // Folding the agent's NEXT identical call into it would make that call
    // unapprovable too; it is asked after the call ran, so it is a new question.
    for (const [leg, s] of await both()) {
      await openTwins(s);
      await hostRan(s, 'dec_1');

      const later = await s.createOrReuseOpen(
        base({ id: 'dec_3', attendance: 'unattended', createdAt: T_AFTER }),
      );
      expect(later.created, leg).toBe(true);
      expect(later.decision.id, leg).toBe('dec_3');
      expect(await claim(s, 'dec_3'), leg).toMatchObject({ id: 'dec_3', status: 'executed' });
      // The refused card is still there, and still refused.
      expect(await settled(claim(s, 'dec_2')), leg).toBeInstanceOf(IdenticalCallAlreadyTriedError);
    }
  });

  it('after the skip, the next identical hold folds into the NEW card — the collapse still holds', async () => {
    // The skip must not become "always raise a new card" while the refused
    // card stays open: every identical call would then add another, which is
    // TASK-254's duplicate back. The new card's own twin check is what keeps
    // it reusable — the ran twin was answered before it was raised.
    for (const [leg, s] of await both()) {
      await openTwins(s);
      await hostRan(s, 'dec_1');
      const third = await s.createOrReuseOpen(
        base({ id: 'dec_3', attendance: 'unattended', createdAt: T_AFTER }),
      );
      expect(third.created, leg).toBe(true);

      const fourth = await s.createOrReuseOpen(
        base({ id: 'dec_4', attendance: 'unattended', createdAt: '2026-08-20T09:00:05.000Z' }),
      );
      expect(fourth.created, leg).toBe(false);
      expect(fourth.decision.id, leg).toBe('dec_3');
    }
  });

  it('still folds a later identical hold into an open card whose twin has NOT gone out', async () => {
    // The skip is only for a twin that ran or went out with no answer. A twin
    // still in flight is the index's to refuse, and the open card stays the
    // one question for this call.
    for (const [leg, s] of await both()) {
      await openTwins(s);
      expect(
        await s.claimForApproval('dec_1', {
          nowIso: T_APPROVED,
          status: 'executed',
          replayClaimedAt: T_APPROVED,
        }),
        leg,
      ).not.toBeNull();

      const later = await s.createOrReuseOpen(
        base({ id: 'dec_3', attendance: 'unattended', createdAt: T_AFTER }),
      );
      expect(later.created, leg).toBe(false);
      expect(later.decision.id, leg).toBe('dec_2');
    }
  });

  it('counts a twin answered in the same instant this one was raised', async () => {
    // The canary's movable clocks stamp both in one instant, and the safe
    // direction is to refuse.
    for (const [leg, s] of await both()) {
      await openTwins(s);
      await hostRan(s, 'dec_1', T_ASKED_AGAIN);

      const err = await settled(claim(s, 'dec_2'));
      expect(err, leg).toBeInstanceOf(IdenticalCallAlreadyTriedError);
      expect(err, leg).toMatchObject({ outcome: 'ran' });
    }
  });

  it("is owner-scoped — another person's identical call that ran does not refuse this one", async () => {
    // TASK-254's two-owner residue: two people answering two cards on a shared
    // team agent. The twin check does not reach across owners, so this second
    // send stays possible, by the ruling's (agent, owner, fingerprint) key.
    for (const [leg, s] of await both()) {
      await s.create(base({ id: 'dec_u2', ownerUserId: 'u2' }));
      await hostRan(s, 'dec_u2');
      await s.create(base());

      expect(await claim(s, 'dec_1'), leg).toMatchObject({ id: 'dec_1', status: 'executed' });
    }
  });

  // ---------------------------------------------------------------------------
  // THE TWO RACES, real Postgres only. The fake is single-threaded, so it
  // cannot fail them and must not be allowed to claim it passes them.
  //
  // Each slows ONE claim with a BEFORE UPDATE trigger that sleeps. That fires
  // after `claimForApproval`'s twin check and before the row reaches the
  // partial unique index: the window each lock exists to close. The trigger
  // dies with the table in `afterEach`.
  // ---------------------------------------------------------------------------

  /** Its own pool, WARMED: a pool still opening connections serialises callers by accident (TASK-254). */
  async function raceStore(): Promise<{ db: Kysely<DecisionsDatabase>; s: DecisionStore }> {
    const db = makeKysely();
    await runDecisionsMigration(db);
    await Promise.all(Array.from({ length: 4 }, () => sql`SELECT 1`.execute(db)));
    return { db, s: createDecisionsStore(db) };
  }

  /**
   * Slow `decisionId`'s claim INSIDE its UPDATE — after the twin check, before
   * the unique check. DDL takes no bind parameters, so the id is a literal.
   *
   * One second, not less: the red run needs a whole competing claim, and on
   * R2 its replay, to land inside the window on a loaded machine.
   */
  async function slowClaimOf(db: Kysely<DecisionsDatabase>, decisionId: string): Promise<void> {
    await sql`CREATE OR REPLACE FUNCTION decisions_v1_test_slow_claim() RETURNS trigger AS $$
      BEGIN PERFORM pg_sleep(1); RETURN NEW; END; $$ LANGUAGE plpgsql`.execute(db);
    await sql`CREATE TRIGGER decisions_v1_test_slow_claim_trg BEFORE UPDATE ON decisions_v1_decisions
      FOR EACH ROW WHEN (NEW.decision_id = ${sql.lit(decisionId)} AND NEW.status = 'executed')
      EXECUTE FUNCTION decisions_v1_test_slow_claim()`.execute(db);
  }

  /** Until some backend is asleep in that trigger. Bounded by time, not by a count of tries. */
  async function untilSleeping(db: Kysely<DecisionsDatabase>): Promise<void> {
    await vi.waitFor(
      async () => {
        const { rows } = await sql<{ n: number }>`
          SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event = 'PgSleep'`.execute(db);
        if ((rows[0]?.n ?? 0) === 0) throw new Error('no claim is asleep in the trigger yet');
      },
      { timeout: 10_000, interval: 10 },
    );
  }

  const isRow = (v: unknown): v is Decision =>
    typeof v === 'object' && v !== null && !(v instanceof Error) && 'id' in v;

  it('holds a claimed twin in place until this claim lands — its replay cannot slip in between', async () => {
    // `FOR UPDATE`'s job. The twin check found dec_1 in flight (nothing to
    // refuse yet), so dec_2's claim is left to the index — but dec_1's replay
    // returning in the gap would take it OUT of the index, and the claim would
    // then find the slot free.
    const { db, s } = await raceStore();
    await openTwins(s);
    expect(
      await s.claimForApproval('dec_1', {
        nowIso: T_APPROVED,
        status: 'executed',
        replayClaimedAt: T_APPROVED,
      }),
    ).not.toBeNull();
    await slowClaimOf(db, 'dec_2');

    const second = settled(claim(s, 'dec_2'));
    await untilSleeping(db);
    // dec_2's claim has checked its twin and is asleep before the index. The
    // twin's replay returns now.
    await Promise.all([second, s.markReplayed('dec_1', T_AFTER)]);

    expect(await second).toBeInstanceOf(DuplicateAuthorisationError);
    expect((await s.get('dec_2'))!.status).toBe('pending');
    // The replay was not lost, only held: it landed after the claim let go.
    expect((await s.get('dec_1'))!.replayedAt).toBe(T_AFTER);

    // And now that dec_1 has gone out, it is the twin check that refuses.
    await sql`DROP TRIGGER decisions_v1_test_slow_claim_trg ON decisions_v1_decisions`.execute(db);
    const again = await settled(claim(s, 'dec_2'));
    expect(again).toBeInstanceOf(IdenticalCallAlreadyTriedError);
    expect(again).toMatchObject({ twinId: 'dec_1', outcome: 'ran' });
  });

  it('serialises two approvals of co-open twins — the later one sees the first', async () => {
    // The advisory lock's job, which `FOR UPDATE` cannot do: while dec_2 is
    // still PENDING the twin check does not match it, so there is nothing to
    // lock. Approval A (dec_1) checks, finds nothing and falls asleep before
    // the index. Without the lock, approval B (dec_2) is claimed, replayed and
    // out of the index before A wakes, and A then finds the slot free too.
    const { db, s } = await raceStore();
    await openTwins(s);
    await slowClaimOf(db, 'dec_1');
    const opts = { nowIso: T_APPROVED, status: 'executed', replayClaimedAt: T_APPROVED } as const;

    const first = settled(s.claimForApproval('dec_1', opts));
    await untilSleeping(db);
    // B: reversible and unattended, so the host replays it the moment it is
    // claimed.
    const second = settled(
      s.claimForApproval('dec_2', opts).then(async (row) => {
        if (row !== null) await s.markReplayed('dec_2', T_AFTER);
        return row;
      }),
    );
    const [a, b] = await Promise.all([first, second]);

    // Exactly ONE of the two approvals is entitled to run anything.
    expect([a, b].filter(isRow).map((d) => d.id)).toEqual(['dec_1']);
    expect(a).toMatchObject({ id: 'dec_1', status: 'executed' });
    expect(b).toBeInstanceOf(DuplicateAuthorisationError);
    const dec2 = (await s.get('dec_2'))!;
    expect(dec2.status).toBe('pending');
    expect(dec2.replayedAt).toBeNull();
  });

  it('answers a row closed while its approval waited for the lock as resolved by someone else, not as a twin refusal', async () => {
    // The row is read once BEFORE the lock (its agent and call shape are the
    // key) and once AFTER it. Between the two a dismiss in another tab, or the
    // expiry sweep, can close it — and then the honest answer is the usual
    // "someone else resolved it" null, never "an identical request already
    // ran" about a card the person has already answered another way.
    const { db, s } = await raceStore();
    await openTwins(s);
    await hostRan(s, 'dec_1');

    // A second connection holds the lock, so the claim stops AT it.
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const holding = new Promise<void>((r) => (held = r));
    const holder = makeKysely();
    const holderDone = holder.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(${openHoldLockKey('a1', 'fp-1')}::bigint)`.execute(trx);
      held();
      await released;
    });
    await holding;

    const approval = settled(claim(s, 'dec_2'));
    await vi.waitFor(
      async () => {
        const { rows } = await sql<{ n: number }>`
          SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`.execute(db);
        if ((rows[0]?.n ?? 0) === 0) throw new Error('the claim is not waiting on the lock yet');
      },
      { timeout: 10_000, interval: 10 },
    );
    expect((await s.markDismissed('dec_2', T_AFTER))!.status).toBe('dismissed');
    release();
    await holderDone;

    expect(await approval).toBeNull();
    expect((await s.get('dec_2'))!.status).toBe('dismissed');
  });
});

// TASK-718 — deleting an agent must take its decisions with it. `agent_id` here
// is an opaque key with no FK to the agents table, so nothing else ever removes
// the rows. The method keys on `agent_id` ALONE: a team agent raises holds for
// several people, and an owner-scoped delete would strand the rest.
describe('decisions store — deleteAllForAgent (TASK-718)', () => {
  /**
   * One row per status for `agentId`, spread over two owners and two
   * conversations. Fingerprints are unique per row so the standing-authorisation
   * index never gets in the way of seeding.
   */
  async function seedAgent(s: DecisionStore, agentId: string): Promise<string[]> {
    const ids: string[] = [];
    let i = 0;
    for (const status of DecisionStatusSchema.options) {
      const id = `dec_${agentId}_${status}`;
      ids.push(id);
      await s.create(
        base({
          id,
          agentId,
          status,
          ownerUserId: i % 2 === 0 ? 'u1' : 'u2',
          conversationId: i % 2 === 0 ? 'c1' : 'c2',
          callFingerprint: `fp-${agentId}-${status}`,
        }),
      );
      i += 1;
    }
    return ids;
  }

  it('deletes every decision for the agent — any status, any owner, any conversation — and nothing else', async () => {
    const s = await freshStore();
    const gone = await seedAgent(s, 'agt_gone');
    const kept = await seedAgent(s, 'agt_kept');
    // The roll-call really did cover every status, so "regardless of status" is
    // asserted rather than assumed.
    expect(gone.length).toBe(DecisionStatusSchema.options.length);
    expect(gone.length).toBeGreaterThanOrEqual(7);

    expect(await s.deleteAllForAgent('agt_gone')).toEqual({ deleted: gone.length });

    for (const id of gone) expect(await s.get(id)).toBeNull();
    for (const id of kept) expect(await s.get(id)).not.toBeNull();
  });

  it('is a no-op the second time', async () => {
    const s = await freshStore();
    await seedAgent(s, 'agt_gone');
    const kept = await seedAgent(s, 'agt_kept');
    await s.deleteAllForAgent('agt_gone');

    expect(await s.deleteAllForAgent('agt_gone')).toEqual({ deleted: 0 });
    for (const id of kept) expect(await s.get(id)).not.toBeNull();
  });

  it('refuses an empty agentId — never runs a delete with an empty key', async () => {
    const s = await freshStore();
    const kept = await seedAgent(s, 'agt_kept');
    for (const bad of ['', undefined as unknown as string, null as unknown as string]) {
      await expect(s.deleteAllForAgent(bad)).rejects.toThrow(/agentId is required/);
    }
    for (const id of kept) expect(await s.get(id)).not.toBeNull();
  });
});


describe('bounded conversation history', () => {
  it('returns closed failures only for the exact owner, agent and conversation, newest 100 first', async () => {
    const store = await freshStore();
    for (let i=0; i<103; i++) await store.create(base({ id: `history-${i}`, callFingerprint: `history-${i}`, status: 'failed', createdAt: new Date(Date.parse(T0)+i*1000).toISOString() }));
    await store.create(base({id:'other-owner',ownerUserId:'u2',callFingerprint:'other-owner',status:'failed',createdAt:T_LATE}));
    await store.create(base({id:'other-agent',agentId:'a2',callFingerprint:'other-agent',status:'failed',createdAt:T_LATE}));
    await store.create(base({id:'other-conversation',conversationId:'c2',callFingerprint:'other-conversation',status:'failed',createdAt:T_LATE}));
    const rows = await store.recentForConversation({ownerUserId:'u1',agentId:'a1',conversationId:'c1'});
    expect(rows).toHaveLength(100); expect(rows[0]!.id).toBe('history-102'); expect(rows[99]!.id).toBe('history-3');
    expect(rows.every(d => d.ownerUserId==='u1' && d.agentId==='a1' && d.conversationId==='c1' && d.status==='failed')).toBe(true);
  });
});
