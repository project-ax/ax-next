import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HookBus, makeAgentContext } from '@ax/core';
import BetterSqlite3 from 'better-sqlite3';
import type {
  EraseInput,
  EraseOutput,
  RecordInput,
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
  vectorToBlob,
} from '../schema.js';

// "Erased" means the bytes are gone, not that no query reaches them. Only the
// file itself can say that, so these read it.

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
        vectors: driver.prepare(`SELECT id, embedding FROM ${VEC_TABLE} ORDER BY id`).all(),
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

  it('it runs once', () => {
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
