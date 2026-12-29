import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HookBus, makeAgentContext } from '@ax/core';
import type {
  EraseInput,
  EraseOutput,
  RecordInput,
  RecordOutput,
  SupersedeInput,
} from '@ax/memory-facts-contract';
import { createMemoryFactsSqlitePlugin } from '../plugin.js';
import { EMBEDDING_DIMENSIONS } from '../schema.js';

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
