import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HookBus, makeAgentContext } from '@ax/core';
import BetterSqlite3 from 'better-sqlite3';
import type {
  ClearInput,
  EraseInput,
  EraseOutput,
  RecordInput,
  RecallInput,
  RecallOutput,
  RecordOutput,
  SupersedeInput,
} from '@ax/memory-facts-contract';
import { agentScopeKey } from '../agent-scope-key.js';
import { createMemoryFactsSqlitePlugin } from '../plugin.js';
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_META_TABLE,
  FTS_TABLE,
  TABLE,
  VEC_TABLE,
  deleteIndexedFactRows,
  indexFactRow,
  openDatabase,
  rewriteFile,
  vectorToBlob,
} from '../schema.js';
import { eraseFactsById } from '../purge.js';

// "Erased" means the bytes are gone, not that no query reaches them. Only the
// file itself can say that, so these read it.

// Row ids are random, and where SQLite puts a row follows from its id. A test
// that needs a particular page layout restarts this sequence.
const uuids = vi.hoisted(() => ({ next: 0 }));
vi.mock('node:crypto', async (original) => ({
  ...(await original<typeof import('node:crypto')>()),
  randomUUID: () => {
    uuids.next = (Math.imul(uuids.next, 1664525) + 1013904223) >>> 0;
    const hex = uuids.next.toString(16).padStart(8, '0');
    return `${hex}-0000-4000-8000-${hex}0000`;
  },
}));

// Stands in for a host with no `sqlite-vec` binary, when a test asks for one.
const vectors = vi.hoisted(() => ({ unavailable: false }));
vi.mock('sqlite-vec', async (original) => {
  const real = await original<typeof import('sqlite-vec')>();
  return {
    ...real,
    load: (db: Parameters<typeof real.load>[0]) => {
      if (vectors.unavailable) throw new Error('no prebuilt binary');
      real.load(db);
    },
  };
});

const ctx = makeAgentContext({
  sessionId: 's',
  agentId: 'a',
  userId: 'u',
  workspace: { rootPath: '/tmp' },
});

// One number no other vector holds, so its four bytes can be looked for.
const MARK = 1234.5678;

let dir: string;
let databasePath: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'memory-facts-erase-'));
  databasePath = join(dir, 'facts.db');
});

afterEach(async () => {
  vi.useRealTimers();
  vectors.unavailable = false;
  await rm(dir, { recursive: true, force: true });
});

async function files(): Promise<Buffer> {
  const read = (path: string) => readFile(path).catch(() => Buffer.alloc(0));
  return Buffer.concat([await read(databasePath), await read(`${databasePath}-wal`)]);
}

async function textIn(word: string): Promise<boolean> {
  return (await files()).toString('latin1').toLowerCase().includes(word);
}

/** 50 rows, one of them the secret; forget it, erase it. */
async function eraseOneOfFifty(withEmbedder: boolean, beforeErase = async () => {}) {
  const bus = new HookBus();
  if (withEmbedder) {
    bus.registerService<{ texts: string[] }, { vectors: number[][] }>(
      'embed:test',
      'test-embedder',
      async (_ctx, input) => ({
        vectors: input.texts.map((text) => {
          const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
          vector[0] = text.includes('Zanzibarquokka') ? MARK : 1;
          return vector;
        }),
      }),
    );
  }
  const plugin = createMemoryFactsSqlitePlugin({
    databasePath,
    ...(withEmbedder ? { embedder: { hook: 'embed:test' } } : {}),
  });
  await plugin.init({ bus, config: {} });
  const { records } = await bus.call<RecordInput, RecordOutput>('memory:facts:record', ctx, {
    statements: Array.from({ length: 50 }, (_, i) => ({
      about: 'user',
      relation: 'noted',
      value: i === 25 ? 'Zanzibarquokka' : `ordinary memory number ${i}`,
      when: '2023-01-01T00:00:00.000Z',
    })),
  });
  const secret = records[25]!.id;
  await beforeErase();
  await bus.call<SupersedeInput, unknown>('memory:facts:supersede', ctx, { ids: [secret] });
  const out = await bus.call<EraseInput, EraseOutput>('memory:facts:erase', ctx, {
    ids: [secret],
  });
  expect(out.erased).toEqual([secret]);
  return plugin;
}

describe('memory:facts:erase on disk', () => {
  it('the text is not in the file any more', async () => {
    const plugin = await eraseOneOfFifty(false);
    // While the store is still open: the write-ahead log was emptied too.
    expect(await textIn('zanzibarquokka')).toBe(false);
    await plugin.shutdown?.();
    expect(await textIn('zanzibarquokka')).toBe(false);
    // The reader works: an ordinary row is still there to be found.
    expect(await textIn('ordinary memory number 7')).toBe(true);
  });

  it('the vector made from the text is not in the file any more', async () => {
    const mark = Buffer.from(new Float32Array([MARK]).buffer);
    const plugin = await eraseOneOfFifty(true, async () => {
      // It was in the file to begin with, or the checks below prove nothing.
      expect((await files()).includes(mark)).toBe(true);
    });
    expect((await files()).includes(mark)).toBe(false);
    await plugin.shutdown?.();
    expect((await files()).includes(mark)).toBe(false);
  });
});

// A file from before this release: written without `secure_delete`, and never
// cleaned. Built with the engine's own schema, then put back the way it was.
function openAsBefore() {
  const { driver } = openDatabase(databasePath);
  driver.pragma('secure_delete = OFF');
  driver.exec(`INSERT INTO ${FTS_TABLE}(${FTS_TABLE}, rank) VALUES('secure-delete', 0)`);
  driver.prepare(`DELETE FROM ${EMBEDDING_META_TABLE} WHERE key = 'cleaned'`).run();
  return driver;
}

type Driver = ReturnType<typeof openAsBefore>;

const vector = (first: number): number[] => {
  const out = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  out[0] = first;
  return out;
};

function write(driver: Driver, id: string, value: string, embedded?: number): void {
  driver
    .prepare(
      `INSERT INTO ${TABLE} (id, agent_key, about, relation, value, provenance, valid_start, transaction_time)
       VALUES (?, 'k', 'user', 'noted', ?, 'human', '2023-01-01T00:00:00.000Z', '2023-01-01T00:00:00.000Z')`,
    )
    .run(id, value);
  indexFactRow(
    driver,
    { id, about: 'user', relation: 'noted', value },
    { vectorExtensionLoaded: true, ...(embedded === undefined ? {} : { vector: vector(embedded) }) },
  );
}

function drop(driver: Driver, ids: string[]): void {
  deleteIndexedFactRows(driver, ids, true);
  for (const id of ids) driver.prepare(`DELETE FROM ${TABLE} WHERE id = ?`).run(id);
}

const isCleaned = (driver: Driver): boolean =>
  driver.prepare(`SELECT 1 FROM ${EMBEDDING_META_TABLE} WHERE key = 'cleaned'`).get() !== undefined;

const freePages = (driver: Driver): number =>
  driver.pragma('freelist_count', { simple: true }) as number;

/** 2000 rows, most of them deleted again: a file with plenty of free pages. */
function leaveFreePages(driver: Driver, prefix: string): void {
  const ids = Array.from({ length: 2000 }, (_, i) => `${prefix}-${i}`);
  driver.transaction(() => ids.forEach((id) => write(driver, id, `filler ${id}`)))();
  driver.transaction(() => drop(driver, ids.slice(0, 1900)))();
}

describe('a file written before this release', () => {
  it('nor when it was written before this release', async () => {
    const old = openAsBefore();
    for (let i = 0; i < 50; i++) {
      write(old, `row-${i}`, i === 25 ? 'Zanzibarquokka' : `ordinary memory number ${i}`);
    }
    // Indexed twice, as a re-index does: the first copy stays in the index.
    indexFactRow(
      old,
      { id: 'row-25', about: 'user', relation: 'noted', value: 'Zanzibarquokka' },
      { vectorExtensionLoaded: true },
    );
    drop(old, ['row-1', 'row-2', 'row-3', 'row-40', 'row-41']);
    // Erasing needs a closed row, and only its own partition's.
    old.prepare(`UPDATE ${TABLE} SET agent_key = ? WHERE id = 'row-25'`).run(agentScopeKey(ctx));
    old
      .prepare(`UPDATE ${TABLE} SET valid_end = '2024-01-01T00:00:00.000Z' WHERE id = 'row-25'`)
      .run();
    old.close();
    expect(await textIn('zanzibarquokka')).toBe(true);

    const bus = new HookBus();
    const plugin = createMemoryFactsSqlitePlugin({ databasePath });
    await plugin.init({ bus, config: {} });
    const out = await bus.call<EraseInput, EraseOutput>('memory:facts:erase', ctx, {
      ids: ['row-25'],
    });
    expect(out.erased).toEqual(['row-25']);
    expect(await textIn('zanzibarquokka')).toBe(false);
    await plugin.shutdown?.();
    expect(await textIn('zanzibarquokka')).toBe(false);
    expect(await textIn('ordinary memory number 7')).toBe(true);
  });

  it.each([300, 1100])(
    'the clean-up changes no answer (first %i of 1500 vectors deleted)',
    { timeout: 60_000 },
    (deleted) => {
      const old = openAsBefore();
      const ids = Array.from({ length: 1500 }, (_, i) => `row-${String(i).padStart(4, '0')}`);
      old.transaction(() => ids.forEach((id, i) => write(old, id, `number ${i} word${i % 7}`, i)))();
      old.transaction(() => drop(old, ids.slice(0, deleted)))();

      const answers = (driver: Driver) => ({
        rows: driver.prepare(`SELECT * FROM ${TABLE} ORDER BY id`).all(),
        keyword: driver
          .prepare(
            `SELECT id, bm25(${FTS_TABLE}) AS score FROM ${FTS_TABLE}
              WHERE ${FTS_TABLE} MATCH 'word3' ORDER BY score, id`,
          )
          .all(),
        nearest: [deleted, 1030, 1499].map((n) =>
          driver
            .prepare(
              `SELECT id, distance FROM ${VEC_TABLE} WHERE embedding MATCH ? AND k = 5 ORDER BY distance`,
            )
            .all(vectorToBlob(vector(n))),
        ),
        // As text: comparing 1200 buffers byte by byte took longer than the test may on a slow machine.
        vectors: driver.prepare(`SELECT id, hex(embedding) AS embedding FROM ${VEC_TABLE} ORDER BY id`).all(),
      });
      const before = answers(old);
      expect(before.vectors).toHaveLength(1500 - deleted);
      old.close();

      const { driver, cleanupFailed } = openDatabase(databasePath);
      expect(cleanupFailed).toBeUndefined();
      expect(isCleaned(driver)).toBe(true);
      expect(answers(driver)).toEqual(before);
      driver.close();
    },
  );

  it('it runs once', { timeout: 60_000 }, () => {
    const old = openAsBefore();
    leaveFreePages(old, 'a');
    expect(freePages(old)).toBeGreaterThan(0);
    old.close();

    const first = openDatabase(databasePath).driver;
    expect(freePages(first)).toBe(0);
    first.pragma('secure_delete = OFF');
    leaveFreePages(first, 'b');
    const left = freePages(first);
    expect(left).toBeGreaterThan(0);
    first.close();

    const second = openDatabase(databasePath).driver;
    expect(freePages(second)).toBe(left);
    second.close();
  });

  it('a new file is marked without being rewritten', () => {
    const { driver, cleanupFailed } = openDatabase(databasePath);
    expect(cleanupFailed).toBeUndefined();
    expect(isCleaned(driver)).toBe(true);
    driver.close();
  });

  // Not covered: a locked older file that still needs a column, the search
  // index's setting or a new index. Those are migrations, and like any
  // migration they need the write lock, so that open fails.
  it.each([
    ['another writer holds the file', 'BEGIN IMMEDIATE', 'SQLITE_BUSY'],
    // The rewrite goes through, but the log holding the old pages can't be emptied.
    ['another reader holds the log', 'BEGIN', 'busy'],
  ])('a failed one is tried again on the next open: %s', { timeout: 60_000 }, (_, begin, reason) => {
    const old = openAsBefore();
    old.exec(`INSERT INTO ${FTS_TABLE}(${FTS_TABLE}, rank) VALUES('secure-delete', 1)`);
    leaveFreePages(old, 'a');
    old.close();
    const other = new BetterSqlite3(databasePath);
    other.exec(begin);
    other.prepare(`SELECT count(*) FROM ${TABLE}`).get();

    const busy = openDatabase(databasePath);
    expect(busy.cleanupFailed).toBe(reason);
    expect(isCleaned(busy.driver)).toBe(false);
    expect(busy.driver.prepare(`SELECT count(*) AS n FROM ${TABLE}`).get()).toEqual({ n: 100 });
    busy.driver.close();
    other.exec('COMMIT');
    other.close();

    const free = openDatabase(databasePath);
    expect(free.cleanupFailed).toBeUndefined();
    expect(isCleaned(free.driver)).toBe(true);
    expect(freePages(free.driver)).toBe(0);
    free.driver.close();
  });
});

async function startPlugin() {
  const bus = new HookBus();
  const plugin = createMemoryFactsSqlitePlugin({ databasePath });
  await plugin.init({ bus, config: {} });
  const record = async (values: string[]) =>
    (
      await bus.call<RecordInput, RecordOutput>('memory:facts:record', ctx, {
        statements: values.map((value) => ({
          about: 'user',
          relation: 'noted',
          value,
          when: '2023-01-01T00:00:00.000Z',
        })),
      })
    ).records;
  const forget = (ids: string[]) =>
    bus.call<SupersedeInput, unknown>('memory:facts:supersede', ctx, { ids });
  const erase = async (ids: string[]) =>
    (await bus.call<EraseInput, EraseOutput>('memory:facts:erase', ctx, { ids })).erased;
  return { bus, record, forget, erase, stop: async () => plugin.shutdown?.() };
}

/** A read transaction on a second connection: the log can't be emptied while it lasts. */
function holdReader() {
  const other = new BetterSqlite3(databasePath);
  other.exec('BEGIN');
  other.prepare(`SELECT count(*) FROM ${TABLE}`).get();
  return () => {
    other.exec('COMMIT');
    other.close();
  };
}

function marked(): boolean {
  const other = new BetterSqlite3(databasePath, { readonly: true });
  try {
    return (
      other.prepare(`SELECT 1 FROM ${EMBEDDING_META_TABLE} WHERE key = 'cleaned'`).get() !==
      undefined
    );
  } finally {
    other.close();
  }
}

describe('an erase leaves no older copy', () => {
  // SQLite copies a row when it moves it to another page, and `secure_delete`
  // only overwrites the copy being deleted. This seed and size leave two erased
  // values readable unless the file is rewritten.
  it('nor in a copy left behind when a row moved', { timeout: 60_000 }, async () => {
    const SEED = 1;
    uuids.next = SEED;
    let state = SEED;
    const random = (): number => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    vi.useFakeTimers({ toFake: ['Date'] });
    let clock = Date.parse('2024-01-01T00:00:00.000Z');
    const store = await startPlugin();
    const words = new Map<string, string>();
    const open: string[] = [];
    const gone: string[] = [];
    let due: string[] = [];
    for (let round = 0; round < 60; round++) {
      vi.setSystemTime((clock += 1000));
      const values = Array.from(
        { length: 8 },
        (_, i) => `secret${round}x${i}q ${'said '.repeat(Math.floor(random() * 120))}`,
      );
      for (const record of await store.record(values)) {
        words.set(record.id, record.value.split(' ')[0]!);
        open.push(record.id);
      }
      const forgotten = open.filter(() => random() < 0.15);
      for (const id of forgotten) open.splice(open.indexOf(id), 1);
      await store.forget(forgotten);
      gone.push(...(await store.erase(due)));
      due = forgotten;
    }
    await store.stop();

    expect(gone.length).toBeGreaterThan(300);
    const bytes = (await files()).toString('latin1');
    expect(gone.map((id) => words.get(id)!).filter((word) => bytes.includes(word))).toEqual([]);
  });

  it("an erase that couldn't rewrite the file still erases, and the next open finishes", async () => {
    const store = await startPlugin();
    const [secret] = await store.record(['Zanzibarquokka', 'kept']);
    await store.forget([secret!.id]);
    const release = holdReader();

    const started = Date.now();
    expect(await store.erase([secret!.id])).toEqual([secret!.id]);
    // Gave up quickly: the call is synchronous, so waiting freezes the host.
    expect(Date.now() - started).toBeLessThan(2000);
    expect(marked()).toBe(false);
    release();
    await store.stop();

    await (await startPlugin()).stop();
    expect(marked()).toBe(true);
    expect(await textIn('zanzibarquokka')).toBe(false);
  });

  it('an erase that removed nothing does not rewrite the file', async () => {
    const store = await startPlugin();
    const rows = await store.record(
      Array.from({ length: 200 }, (_, i) => `row ${i} ${'said '.repeat(50)}`),
    );
    // Free pages, which a rewrite would take away.
    const other = new BetterSqlite3(databasePath);
    other.prepare(`DELETE FROM ${TABLE} WHERE value LIKE 'row 1%'`).run();
    const free = other.pragma('freelist_count', { simple: true }) as number;
    expect(free).toBeGreaterThan(0);

    expect(await store.erase([rows[0]!.id, 'no-such-row'])).toEqual([]);

    expect(other.pragma('freelist_count', { simple: true })).toBe(free);
    other.close();
    expect(marked()).toBe(true);
    await store.stop();
  });

  it('what an erase deletes is overwritten, before any rewrite', async () => {
    const { driver } = openDatabase(databasePath);
    for (let i = 0; i < 50; i++) {
      write(driver, `row-${i}`, i === 25 ? 'Zanzibarquokka' : `ordinary memory number ${i}`);
    }
    driver.prepare(`UPDATE ${TABLE} SET valid_end = '2024-01-01' WHERE id = 'row-25'`).run();
    expect(eraseFactsById(driver, 'k', ['row-25'], true)).toEqual(['row-25']);
    expect(isCleaned(driver)).toBe(false);
    driver.close();
    expect(await textIn('zanzibarquokka')).toBe(false);
  });

  it('a rewrite gives the busy timeout back, and empties the log when it fails', async () => {
    const { driver } = openDatabase(databasePath);
    leaveFreePages(driver, 'a');
    const timeout = driver.pragma('busy_timeout', { simple: true });
    const exec = driver.exec.bind(driver);
    vi.spyOn(driver, 'exec').mockImplementation((sql) => {
      if (sql === 'VACUUM') throw Object.assign(new Error('full'), { code: 'SQLITE_FULL' });
      return exec(sql);
    });

    expect(rewriteFile(driver, 100)).toBe('SQLITE_FULL');

    expect(driver.pragma('busy_timeout', { simple: true })).toBe(timeout);
    expect((await readFile(`${databasePath}-wal`)).length).toBe(0);
    driver.close();
  });

  it("an erase doesn't mark an old file without rebuilding its search index", { timeout: 60_000 }, async () => {
    const old = openAsBefore();
    for (let i = 0; i < 50; i++) {
      write(old, `row-${i}`, i === 25 ? 'Zanzibarquokka' : `ordinary memory number ${i}`);
    }
    // Indexed twice, then deleted the old way: the first copy stays in the index.
    indexFactRow(
      old,
      { id: 'row-25', about: 'user', relation: 'noted', value: 'Zanzibarquokka' },
      { vectorExtensionLoaded: true },
    );
    drop(old, ['row-25']);
    old.prepare(`UPDATE ${TABLE} SET valid_end = '2024-01-01' WHERE id = 'row-7'`).run();
    old.close();

    // The one-time clean-up can't finish, and an erase comes along afterwards.
    const release = holdReader();
    const { driver, cleanupFailed } = openDatabase(databasePath);
    expect(cleanupFailed).toBe('busy');
    release();
    expect(eraseFactsById(driver, 'k', ['row-7'], true)).toEqual(['row-7']);
    expect(rewriteFile(driver, 100)).toBeUndefined();
    driver.close();
    expect(await textIn('zanzibarquokka')).toBe(false);
  });
});

const otherAgent = makeAgentContext({
  sessionId: 's',
  agentId: 'b',
  userId: 'u',
  workspace: { rootPath: '/tmp' },
});

/**
 * Two agents writing into one file, turn about. Their rows share pages, so
 * moving rows around leaves copies of `a`'s beside `b`'s, where deleting every
 * `a` row does not reach them. This seed leaves three readable without a rewrite.
 */
async function twoAgents() {
  const SEED = 16;
  uuids.next = SEED;
  let state = SEED;
  const random = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  vi.useFakeTimers({ toFake: ['Date'] });
  let clock = Date.parse('2024-01-01T00:00:00.000Z');
  const bus = new HookBus();
  const plugin = createMemoryFactsSqlitePlugin({ databasePath });
  await plugin.init({ bus, config: {} });
  const open = new Map([
    [ctx, [] as string[]],
    [otherAgent, [] as string[]],
  ]);
  for (let round = 0; round < 30; round++) {
    vi.setSystemTime((clock += 1000));
    for (const [agent, ids] of open) {
      const name = agent === ctx ? 'asecret' : 'bkept';
      const { records } = await bus.call<RecordInput, RecordOutput>('memory:facts:record', agent, {
        statements: Array.from({ length: 5 }, (_, i) => ({
          about: 'user',
          relation: 'noted',
          value: `${name}${round}x${i}q ${'said '.repeat(Math.floor(random() * 300))}`,
          when: '2023-01-01T00:00:00.000Z',
        })),
      });
      ids.push(...records.map((record) => record.id));
      const forgotten = ids.filter(() => random() < 0.1);
      for (const id of forgotten) ids.splice(ids.indexOf(id), 1);
      await bus.call<SupersedeInput, unknown>('memory:facts:supersede', agent, { ids: forgotten });
    }
  }
  /** `b`'s rows, and what a search for one of its open rows finds. */
  const theirs = async () => {
    const recall = async (input: RecallInput) =>
      (await bus.call<RecallInput, RecallOutput>('memory:facts:recall', otherAgent, input))
        .statements;
    const rows = await recall({ limit: 200, activeOnly: false });
    // The oldest open row, which recency alone would not put first.
    const word = [...rows].reverse().find((row) => row.until === undefined)!.value.split(' ')[0]!;
    return { rows, word, found: await recall({ query: word, limit: 3 }) };
  };
  return { bus, theirs, stop: async () => plugin.shutdown?.() };
}

describe('a cleared or deleted agent leaves no copy', () => {
  it.each([
    [
      'memory:facts:clear',
      (bus: HookBus) => bus.call<ClearInput, void>('memory:facts:clear', ctx, {}),
    ],
    [
      'agents:deleted',
      (bus: HookBus) => bus.fire('agents:deleted', otherAgent, { agentId: 'a' }),
    ],
  ])('%s', { timeout: 60_000 }, async (_, remove) => {
    const store = await twoAgents();
    const before = await store.theirs();
    expect(before.rows).toHaveLength(150);
    expect(before.found.some((row) => row.value.startsWith(`${before.word} `))).toBe(true);
    expect(await textIn('asecret')).toBe(true);

    await remove(store.bus);

    // While the store is still open: the log was emptied too.
    expect((await files()).toString('latin1').match(/asecret\d+x\d+q/g)).toBeNull();
    expect(await store.theirs()).toEqual(before);
    expect(marked()).toBe(true);
    await store.stop();
    expect(await textIn('asecret')).toBe(false);
  });

  it.each([
    [
      'memory:facts:clear',
      (bus: HookBus) => bus.call<ClearInput, void>('memory:facts:clear', ctx, {}),
    ],
    [
      'agents:deleted',
      (bus: HookBus) => bus.fire('agents:deleted', otherAgent, { agentId: 'a' }),
    ],
  ])('%s with a busy file still deletes, and the next open finishes', async (_, remove) => {
    const store = await startPlugin();
    await store.record(['Zanzibarquokka']);
    const release = holdReader();
    const started = Date.now();

    await remove(store.bus);

    expect(Date.now() - started).toBeLessThan(2000);
    expect(marked()).toBe(false);
    release();
    await store.stop();
    await (await startPlugin()).stop();
    expect(marked()).toBe(true);
    expect(await textIn('zanzibarquokka')).toBe(false);
  });

  it('a clear with nothing to delete does not rewrite the file', async () => {
    const store = await twoAgentsEmpty();
    const other = new BetterSqlite3(databasePath);
    other.prepare(`DELETE FROM ${TABLE} WHERE value LIKE 'row 1%'`).run();
    const free = other.pragma('freelist_count', { simple: true }) as number;
    expect(free).toBeGreaterThan(0);

    await store.bus.call<ClearInput, void>('memory:facts:clear', otherAgent, {});

    expect(other.pragma('freelist_count', { simple: true })).toBe(free);
    other.close();
    await store.stop();
  });
});

async function twoAgentsEmpty() {
  const bus = new HookBus();
  const plugin = createMemoryFactsSqlitePlugin({ databasePath });
  await plugin.init({ bus, config: {} });
  await bus.call<RecordInput, RecordOutput>('memory:facts:record', ctx, {
    statements: Array.from({ length: 200 }, (_, i) => ({
      about: 'user',
      relation: 'noted',
      value: `row ${i} ${'said '.repeat(50)}`,
      when: '2023-01-01T00:00:00.000Z',
    })),
  });
  return { bus, stop: async () => plugin.shutdown?.() };
}

describe('an erase on a host without the vector extension', () => {
  it('says how many rows may have left a vector behind', async () => {
    await (await startPlugin()).stop();
    vectors.unavailable = true;
    const store = await startPlugin();
    const [one, two] = await store.record(['Zanzibarquokka', 'second', 'third']);
    await store.forget([one!.id, two!.id]);
    const warn = vi.spyOn(ctx.logger, 'warn');

    await store.erase([one!.id, two!.id]);

    expect(warn.mock.calls).toEqual([['memory_facts_erase_vectors_kept', { count: 2 }]]);
    await store.stop();
  });

  it('says nothing when the file never had vectors', async () => {
    vectors.unavailable = true;
    const store = await startPlugin();
    const [one] = await store.record(['Zanzibarquokka']);
    await store.forget([one!.id]);
    const warn = vi.spyOn(ctx.logger, 'warn');

    await store.erase([one!.id]);

    expect(warn).not.toHaveBeenCalled();
    await store.stop();
  });
});
