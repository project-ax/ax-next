import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { MEMORY_FACTS_EXPORT_ROOT } from '@ax/sandbox-protocol';
import { reject, type AgentContext, type AgentContextAudience, type AgentContextSource } from '@ax/core';

import {
  MEMORY_FIX_DESCRIPTOR,
  MEMORY_FIX_TOOL_HOOK,
  MEMORY_FORGET_DESCRIPTOR,
  MEMORY_FORGET_TOOL_HOOK,
  type MemoryChangeToolResult,
} from '../change-tools.js';
import { readMemoryChanges } from '../changes.js';
import type { ExportFact } from '../export-render.js';
import { volumeAgentKey } from '../export-volume.js';
import { MEMORY_EXPORT_FLUSH_HOOK } from '../exporter.js';
import { scanFacts } from '../facts-scan.js';
import { MEMORY_NOTE_TOOL_HOOK } from '../note-tool.js';
import { MEMORY_RECALL_TOOL_HOOK } from '../recall-tool.js';
import type { MemoryChange, MemoryRecallReceiptsInput, MemoryRecallReceiptsOutput } from '../types.js';
import {
  ALICE,
  answerSpeakerNames,
  BOB,
  engineRecord,
  makeMemoryHarness,
  messageComesIn,
  nextMessage,
  type MemoryHarness,
  type MemoryHarnessOptions,
} from './harness.js';
import { eraseForGood, registerNoteStorage, takenBack } from './notes-harness.js';

/**
 * `memory_forget` and `memory_fix`: the agent changes memory because the person
 * asked in this message. Over the REAL engine and the real hooks; only
 * `storage:*` is a fake.
 */

const CONV = 'conv-tools';

let harness: MemoryHarness | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await harness?.teardown();
  harness = undefined;
});

/** Writes in the same millisecond come back in random order. */
const aMoment = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

type CtxOptions = {
  userId?: string;
  conversationId?: string;
  source?: AgentContextSource;
  audience?: AgentContextAudience;
};

interface Env {
  h: MemoryHarness;
  ctx: (opts?: CtxOptions) => AgentContext;
  failWrites: () => void;
  forget: (input: unknown, c?: AgentContext) => Promise<MemoryChangeToolResult>;
  fix: (input: unknown, c?: AgentContext) => Promise<MemoryChangeToolResult>;
  /** Every row, open and closed, by value. */
  rows: () => Promise<Map<string, ExportFact>>;
  /** The page's view of the caller's changes in this chat. */
  changes: (c?: AgentContext) => Promise<MemoryChange[]>;
}

async function setup(
  options: MemoryHarnessOptions = {},
  config: Parameters<typeof makeMemoryHarness>[0] = {},
  /** `notes`: a storage that can keep what an erased memory leaves behind. */
  { notes = false } = {},
): Promise<Env> {
  const h = await makeMemoryHarness(config, options);
  harness = h;
  const storage = new Map<string, Uint8Array>();
  let failing = false;
  if (notes) registerNoteStorage(h.bus);
  else {
    h.bus.registerService<{ key: string }, { value: Uint8Array | undefined }>(
      'storage:get',
      'fake-storage',
      async (_c, { key }) => ({ value: storage.get(key) }),
    );
    h.bus.registerService<{ key: string; value: Uint8Array }, void>(
      'storage:set',
      'fake-storage',
      async (_c, { key, value }) => {
        if (failing) throw new Error('storage unavailable');
        storage.set(key, value);
      },
    );
  }
  const ctx: Env['ctx'] = (o = {}) => h.ctx({ conversationId: CONV, ...o });
  const run =
    (hook: string) =>
    async (input: unknown, c = ctx()): Promise<MemoryChangeToolResult> => {
      const out = await h.bus.call<{ input?: unknown }, MemoryChangeToolResult>(hook, c, { input });
      await aMoment();
      return out;
    };
  return {
    h,
    ctx,
    failWrites: () => {
      failing = true;
    },
    forget: run(MEMORY_FORGET_TOOL_HOOK),
    fix: run(MEMORY_FIX_TOOL_HOOK),
    rows: async () => new Map((await scanFacts(h.bus, h.ctx(), {})).map((row) => [row.value, row])),
    changes: async (c = ctx()) =>
      (
        await h.bus.call<MemoryRecallReceiptsInput, MemoryRecallReceiptsOutput>('memory:recall-receipts', c, {
          conversationId: CONV,
        })
      ).changes ?? [],
  };
}

/** Save a memory as the person. Lives in, unless said otherwise. */
async function save(env: Env, value: string, relation = 'lives_in', about = 'user', c = env.ctx()): Promise<string> {
  const { id } = await env.h.remember({ about, relation, value }, c);
  await aMoment();
  return id;
}

/** A row about the person as another writer left it. Lives in, unless said otherwise. */
async function row(
  env: Env,
  value: string,
  provenance: 'extracted' | 'agent' | 'human',
  more: { about?: string; relation?: string; slot?: string; when?: string; sourceRole?: 'user' } = { slot: 'lives_in' },
): Promise<string> {
  const { records } = await engineRecord(env.h.bus, env.ctx(), [
    {
      about: `user:${ALICE}`,
      relation: 'lives_in',
      value,
      when: new Date().toISOString(),
      provenance,
      ownerUserId: ALICE,
      ...more,
    },
  ]);
  await aMoment();
  return records[0]!.id;
}

/** One of theirs that they said was never right. */
async function wasNeverRight(env: Env, value: string): Promise<void> {
  const id = await row(env, value, 'human');
  await env.h.bus.call('memory:facts:supersede', env.ctx(), { ids: [id], neverTrue: true, ownerUserId: ALICE });
  await aMoment();
}

/** A memory of the person's that they had forgotten. */
async function forgottenRow(env: Env, value: string): Promise<string> {
  const id = await row(env, value, 'human');
  await env.h.forget({ ids: [id] });
  await aMoment();
  return id;
}

/** What the page shows. */
async function shown(env: Env): Promise<string[]> {
  return (await env.h.recall({ about: 'user', activeOnly: true, limit: 50 })).statements.map((s) => s.value);
}

/** Every open row, shown or hidden, with whose word it is. */
async function openRows(env: Env): Promise<string[]> {
  return (await scanFacts(env.h.bus, env.ctx(), {})).filter(isOpen).map((r) => `${r.value}: ${r.provenance}`);
}

/** Find the one memory shown and fix it. */
async function swap(env: Env, value: string, reason: 'changed' | 'never-right'): Promise<MemoryChangeToolResult> {
  const [old] = (await env.h.recall({ about: 'user', activeOnly: true })).statements;
  return env.fix({ recallId: await search(env, old!.value), id: old!.id, value, reason });
}

/** A test that also reads the exported profile. */
async function withFiles(
  /** `profile` writes the files first, and `file` reads what is there. */
  run: (env: Env, profile: () => Promise<string>, file: () => Promise<string>) => Promise<void>,
): Promise<void> {
  const hostRoot = await mkdtemp(join(tmpdir(), 'ax-change-tools-'));
  try {
    const volume = { hostRoot, backing: { server: 'nfs.internal', exportPath: '/srv/ax/memory' } };
    const env = await setup({}, { exports: { debounceMs: 5, volume } });
    const dir = join(hostRoot, volumeAgentKey(env.ctx().agentId), ...MEMORY_FACTS_EXPORT_ROOT.split('/'));
    const file = (): Promise<string> => readFile(join(dir, 'profile.md'), 'utf-8');
    const profile = async (): Promise<string> => {
      await env.h.bus.call(MEMORY_EXPORT_FLUSH_HOOK, env.ctx(), {});
      return file();
    };
    await run(env, profile, file);
  } finally {
    await harness?.teardown();
    harness = undefined;
    await rm(hostRoot, { recursive: true, force: true });
  }
}

const ALREADY_CLOSED = {
  ok: false,
  error: 'invalid-input',
  message:
    'NOT CHANGED: one of these was already replaced or forgotten. ' +
    'Search again with memory_recall to see what is there now.',
};
const FORGOTTEN = { ok: true, done: "Forgotten. Say in a few words what you forgot, and don't bring it up again." };
const CORRECTED = { ok: true, done: 'Corrected. Say in a few words what you changed.' };
const ALREADY_CORRECTED = { ok: true, done: 'Already corrected. Say in a few words what changed.' };
const ASK_AGAIN = {
  ok: false,
  error: 'forbidden',
  message:
    'NOT CHANGED: This says something the person had taken out of memory. Ask them whether to remember it again. ' +
    'Only if they say yes in their next message, call this again with the same value.',
};
const ASK_IF_RIGHT = {
  ok: false,
  error: 'forbidden',
  message:
    'NOT CHANGED: This says something the person marked as never right. Ask them whether it is right after all. ' +
    'Only if they say yes in their next message, call this again with the same value.',
};
const HALF_DONE = {
  ok: false,
  error: 'memory-unavailable',
  message:
    'PARTLY CHANGED: this may be only half done. Search again with memory_recall to see what is there now, ' +
    'then fix or forget what is still wrong.',
};

/** What the agent does first: search, and read the Recall ID off the answer. */
async function search(env: Env, query: string, c = env.ctx()): Promise<string> {
  const table = await env.h.bus.call<{ input?: unknown }, string>(MEMORY_RECALL_TOOL_HOOK, c, { input: { query } });
  return table.match(/Recall ID: ([a-f0-9-]+)/)![1]!;
}

/** Make hooks throw for `times` calls after letting `skip` through. `late` lets the work happen first. */
function breakHooks(
  env: Env,
  hooks: Record<string, { skip?: number; times?: number; late?: boolean }>,
): void {
  const real = env.h.bus.call.bind(env.h.bus);
  const seen = new Map<string, number>();
  vi.spyOn(env.h.bus, 'call').mockImplementation(async (name, c, input) => {
    const { skip = 0, times = 1, late = false } = hooks[name] ?? { times: 0 };
    const nth = seen.get(name) ?? 0;
    seen.set(name, nth + 1);
    if (nth < skip || nth >= skip + times) return real(name, c, input);
    if (late) await real(name, c, input);
    throw new Error('the store said Seattle, Porto and Lisbon');
  });
}

/** Whole numbers below `n`, the same ones for the same seed (mulberry32). */
function randomBelow(seed: number): (n: number) => number {
  let state = seed;
  return (n) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

const isOpen = (row: ExportFact | undefined): boolean => row !== undefined && row.until === undefined;

/** No statement text or id reaches a log, or a refusal. */
function expectNoText(env: Env, result: unknown, ...secret: string[]): void {
  for (const text of ['Seattle', 'Porto', 'Lisbon', 'the store said', ...secret]) {
    expect(JSON.stringify(env.h.logs)).not.toContain(text);
    expect(JSON.stringify(result)).not.toContain(text);
  }
}

describe('memory_forget', () => {
  it('forgets what the search returned, with its copies, and writes down the words', async () => {
    const env = await setup();
    await engineRecord(env.h.bus, env.ctx(), [
      {
        about: `user:${ALICE}`,
        relation: 'lives in',
        value: 'Seattle, Washington',
        when: '2025-01-01T00:00:00.000Z',
        slot: 'lives_in',
        provenance: 'extracted',
        ownerUserId: ALICE,
      },
    ]);
    const id = await save(env, 'Seattle');
    await save(env, 'tea', 'likes');
    const recallId = await search(env, 'Seattle');

    expect(await env.forget({ recallId, ids: [id, id] })).toEqual({ ok: true, done: expect.any(String) });

    const rows = await env.rows();
    expect(isOpen(rows.get('Seattle'))).toBe(false);
    expect(isOpen(rows.get('Seattle, Washington'))).toBe(false);
    expect(isOpen(rows.get('tea'))).toBe(true);
    const [change, ...more] = await env.changes();
    expect(more).toEqual([]);
    expect(change).toEqual({
      id: expect.any(String),
      at: expect.any(String),
      kind: 'forgot',
      before: [expect.objectContaining({ id, about: `user:${ALICE}`, relation: 'lives_in', value: 'Seattle' })],
    });
  });

  it('can forget the same thing again after an Undo, as its own change', async () => {
    const env = await setup();
    const id = await save(env, 'Seattle');
    const recallId = await search(env, 'Seattle');
    await env.forget({ recallId, ids: [id] });
    await env.h.unforget({ ids: [id] });
    await aMoment();

    expect(await env.forget({ recallId, ids: [id] })).toMatchObject({ ok: true });

    expect(isOpen((await env.rows()).get('Seattle'))).toBe(false);
    expect(await env.changes()).toHaveLength(2);
  });

  // The old Recall ID still names the forgotten row. Finishing "that" Forget
  // would close the new memory with nothing on the list to undo.
  it('a finished Forget is not finished again: what was saved since needs a new search', async () => {
    const env = await setup();
    const id = await save(env, 'Seattle');
    const recallId = await search(env, 'Seattle');
    await env.forget({ recallId, ids: [id] });
    const again = { about: 'user', relation: 'lives_in', value: 'Seattle', asked: true };
    expect(await env.h.bus.call(MEMORY_NOTE_TOOL_HOOK, env.ctx(), { input: again })).toMatchObject({ ok: false });
    await nextMessage(env.h.bus, env.ctx());
    expect(await env.h.bus.call(MEMORY_NOTE_TOOL_HOOK, env.ctx(), { input: again })).toEqual({ ok: true });
    await aMoment();

    expect(await env.forget({ recallId, ids: [id] })).toEqual(ALREADY_CLOSED);
    expect(await shown(env)).toEqual(['Seattle']);
    expect((await env.changes()).map((c) => c.kind)).toEqual(['forgot', 'saved']);

    const { statements } = await env.h.recall({ about: 'user', activeOnly: true });
    expect(await env.forget({ recallId: await search(env, 'Seattle'), ids: [statements[0]!.id] })).toMatchObject({
      ok: true,
    });
    expect(await shown(env)).toEqual([]);
    expect((await env.changes()).map((c) => c.kind)).toEqual(['forgot', 'saved', 'forgot']);
  });

  it('a second try finishes the newest Forget, not one that was undone', async () => {
    const env = await setup();
    const id = await row(env, 'Seattle', 'extracted');
    const recallId = await search(env, 'Seattle');
    await env.forget({ recallId, ids: [id] });
    await env.h.unforget({ ids: [id] });
    await aMoment();
    // Learned since, about an earlier time, so the named row had closed it.
    await row(env, 'Seattle, Washington', 'extracted', { slot: 'lives_in', when: '2025-01-01T00:00:00.000Z' });
    breakHooks(env, { 'memory:facts:supersede': { skip: 1 } });
    expect(await env.forget({ recallId, ids: [id] })).toMatchObject({ message: expect.stringMatching(/^PARTLY/) });
    expect(await shown(env)).toEqual(['Seattle, Washington']);

    expect(await env.forget({ recallId, ids: [id] })).toMatchObject({ ok: true });
    expect(await shown(env)).toEqual([]);
  });

  it('works where memory may not learn', async () => {
    const env = await setup();
    const id = await save(env, 'Seattle');
    const recallId = await search(env, 'Seattle');
    env.h.bus.subscribe('memory:pre-capture', 'test-refuser', async () => reject({ reason: 'off' }));

    expect(await env.forget({ recallId, ids: [id] })).toMatchObject({ ok: true });
    expect(isOpen((await env.rows()).get('Seattle'))).toBe(false);
  });

  it('a change that failed leaves no record', async () => {
    const env = await setup();
    const id = await save(env, 'Seattle');
    const recallId = await search(env, 'Seattle');
    breakHooks(env, { 'memory:forget': {} });

    const result = await env.forget({ recallId, ids: [id] });

    expect(result).toEqual({
      ok: false,
      error: 'memory-unavailable',
      message: "NOT CHANGED: memory couldn't be reached right now; you may retry later.",
    });
    expectNoText(env, result, id);
    expect(isOpen((await env.rows()).get('Seattle'))).toBe(true);
    expect(await readMemoryChanges(env.h.bus, env.ctx(), CONV)).toEqual([]);
  });

  it.each([
    ['the rest is still there', false],
    ["the rows can't be read afterwards", true],
  ])('a forget that failed halfway stays on record, and a second try finishes it: %s', async (_label, unreadable) => {
    const env = await setup();
    // Closing the newer one re-opens the older, so forgetting takes two steps.
    await save(env, 'seattle');
    const id = await save(env, 'Seattle');
    const recallId = await search(env, 'Seattle');
    breakHooks(env, {
      'memory:facts:supersede': { skip: 1 },
      // The tool reads the rows, the Forget does, and then the tool again.
      ...(unreadable ? { 'memory:facts:scan': { skip: 2 } } : {}),
    });

    const result = await env.forget({ recallId, ids: [id] });

    expect(result).toEqual({
      ok: false,
      error: 'memory-unavailable',
      message: 'PARTLY CHANGED: some of it is forgotten. Call memory_forget again with the same IDs to finish.',
    });
    expectNoText(env, result, id);
    expect(isOpen((await env.rows()).get('Seattle'))).toBe(false);
    expect(isOpen((await env.rows()).get('seattle'))).toBe(true);
    const [first] = await env.changes();
    expect(first).toMatchObject({ kind: 'forgot', before: [{ id }] });

    expect(await env.forget({ recallId, ids: [id] })).toMatchObject({ ok: true });
    expect(isOpen((await env.rows()).get('seattle'))).toBe(false);
    expect(await env.changes()).toEqual([first]);
  });

  // Closing the current value of a slot opens the one it had replaced. Nobody
  // was told, and the next chat started with the old one.
  describe('when the memory before it counts again', () => {
    it('says so, without its text', async () => {
      const env = await setup();
      await save(env, 'Seattle');
      const id = await save(env, 'Denver');

      const result = await env.forget({ recallId: await search(env, 'Denver'), ids: [id] });

      expect(result).toEqual({
        ok: true,
        done:
          'Forgotten, but an older memory that it had replaced counts again. Find it with memory_recall, ' +
          'tell the person what it says, and ask whether it should go too.',
      });
      expectNoText(env, result, id, 'Denver');
      expect(await shown(env)).toEqual(['Seattle']);
      expect((await env.changes()).map((c) => c.before.map((m) => m.value))).toEqual([['Denver']]);
    });

    it.each<[string, (env: Env) => Promise<unknown>, string[]]>([
      ['nothing came before it', async () => undefined, []],
      ['what came before it is a copy, and goes with it', (env) => save(env, 'denver'), []],
      ['the memory before it is about something else', (env) => save(env, 'Acme', 'works_at'), ['Acme']],
      [
        'what comes back is a value marked never right, which memory hides',
        async (env) => {
          const wrong = await row(env, 'Porto', 'extracted');
          await env.h.bus.call('memory:facts:supersede', env.ctx(), { ids: [wrong], neverTrue: true, ownerUserId: ALICE });
          await row(env, 'Porto', 'extracted');
        },
        [],
      ],
    ])('not when %s', async (_label, seed, left) => {
      const env = await setup();
      await seed(env);
      const id = await save(env, 'Denver');
      expect(await env.forget({ recallId: await search(env, 'Denver'), ids: [id] })).toEqual(FORGOTTEN);
      expect(await shown(env)).toEqual(left);
    });

    it('nor when the other one was there all along', async () => {
      const env = await setup();
      const id = await save(env, 'Denver');
      await row(env, 'Boston', 'extracted');
      expect(await env.forget({ recallId: await search(env, 'Denver'), ids: [id] })).toEqual(FORGOTTEN);
      expect(await shown(env)).toEqual(['Boston']);
    });

    it('nor when something else was brought back in that moment', async () => {
      const env = await setup();
      const tea = await save(env, 'tea', 'likes');
      await env.h.forget({ ids: [tea] });
      const id = await save(env, 'Denver');
      const recallId = await search(env, 'Denver');
      const real = env.h.bus.call.bind(env.h.bus);
      vi.spyOn(env.h.bus, 'call').mockImplementation(async (hook, c, input) => {
        if (hook === 'memory:forget') await real('memory:unforget', c, { ids: [tea] });
        return real(hook, c, input);
      });
      expect(await env.forget({ recallId, ids: [id] })).toEqual(FORGOTTEN);
      expect(await shown(env)).toEqual(['tea']);
    });

    it("nor when the memories can't be read afterwards", async () => {
      const env = await setup();
      await save(env, 'Seattle');
      const id = await save(env, 'Denver');
      const recallId = await search(env, 'Denver');
      // The tool reads the rows, the Forget does, and then the tool again.
      breakHooks(env, { 'memory:facts:scan': { skip: 2 } });
      expect(await env.forget({ recallId, ids: [id] })).toEqual(FORGOTTEN);
    });
  });
});

describe('memory_fix', () => {
  it('fixes one memory: it changed, and then it was never right', async () => {
    const env = await setup();
    const porto = await save(env, 'Porto');

    expect(
      await env.fix({ recallId: await search(env, 'Porto'), id: porto, value: 'Lisbon', reason: 'changed' }),
    ).toEqual({ ok: true, done: expect.any(String) });
    const lisbon = (await env.rows()).get('Lisbon')!;
    expect((await env.rows()).get('Porto')!.closedBy).toBe(lisbon.id);

    expect(
      await env.fix({ recallId: await search(env, 'Lisbon'), id: lisbon.id, value: 'Madrid', reason: 'never-right' }),
    ).toMatchObject({ ok: true });

    const rows = await env.rows();
    const madrid = rows.get('Madrid')!;
    expect(rows.get('Lisbon')!.neverTrue).toBe(true);
    expect(isOpen(madrid)).toBe(true);
    const own = { about: `user:${ALICE}`, relation: 'lives_in', slot: 'lives_in', savedBy: 'person', aboutText: 'you' };
    const line = (id: string, value: string) => ({ ...own, id, value, when: expect.any(String) });
    const common = { id: expect.any(String), at: expect.any(String), kind: 'fixed' };
    expect(await env.changes()).toEqual([
      { ...common, before: [line(porto, 'Porto')], after: line(lisbon.id, 'Lisbon'), final: true },
      { ...common, before: [line(lisbon.id, 'Lisbon')], after: line(madrid.id, 'Madrid') },
    ]);
  });

  // A person can't say so on a page any more. Here they still can.
  it('memory_fix still marks a memory as never right', async () => {
    const env = await setup();
    const boston = await save(env, 'Boston');
    const seattle = await save(env, 'Seattle');
    const recallId = await search(env, 'Seattle');
    expect(await env.fix({ recallId, id: seattle, value: 'Denver', reason: 'never-right' })).toEqual(CORRECTED);

    const { statements } = await env.h.recall({ about: 'user', activeOnly: false });
    const rows = new Map(statements.map((s) => [s.value, s]));
    expect(rows.get('Seattle')).toMatchObject({ id: seattle, closure: 'retracted' });
    expect(rows.get('Seattle')).not.toHaveProperty('closedBy');
    // It was never there, so the one before it was true until now.
    expect(rows.get('Boston')).toMatchObject({ id: boston, closure: 'replaced', closedBy: rows.get('Denver')!.id });
    expect(await shown(env)).toEqual(['Denver']);
  });

  it.each(['changed', 'never-right'] as const)('a fix can be undone from its record (%s)', async (reason) => {
    const env = await setup();
    const id = await save(env, 'tea', 'likes');
    await env.fix({ recallId: await search(env, 'tea'), id, value: 'coffee', reason });
    const [change] = await env.changes();

    expect(await env.h.uncorrect({ saved: [{ id: change!.after!.id, replaced: [change!.before[0]!.id] }] })).toEqual({ undone: true });
    expect(isOpen((await env.rows()).get('tea'))).toBe(true);
    expect(await env.changes()).toEqual([{ ...change, undone: true }]);
  });

  // A never-right fix closes the old row first, and the write would then be
  // refused, which loses the memory.
  describe('a fix the turn may not save writes nothing', () => {
    /** Alice, a member, in a channel other people read. */
    const inChannel = { source: 'user', audience: 'shared' } as const;

    it.each([
      ["another person's memory", `user:${BOB}`],
      ['a speaker by name, who would be filed under their own key', 'vinay'],
    ])('%s', async (_label, about) => {
      const env = await setup({ agent: { visibility: 'team' } });
      answerSpeakerNames(env.h.bus, ['Vinay Pulim']);
      const id = await save(env, 'Porto', 'lives_in', about, env.ctx({ conversationId: 'conv-private' }));
      const channel = env.ctx(inChannel);
      const recallId = await search(env, 'Porto', channel);

      const result = await env.fix({ recallId, id, value: 'Lisbon', reason: 'never-right' }, channel);

      expect(result).toMatchObject({ ok: false, error: 'forbidden', message: expect.stringMatching(/^NOT CHANGED: /) });
      expectNoText(env, result, id);
      expect(isOpen((await env.rows()).get('Porto'))).toBe(true);
      expect((await env.rows()).size).toBe(1);
      expect(await env.changes(channel)).toEqual([]);
    });

    it('a chat memory may not learn from', async () => {
      const env = await setup();
      const id = await save(env, 'Porto');
      const recallId = await search(env, 'Porto');
      env.h.bus.subscribe('memory:pre-capture', 'test-refuser', async () => reject({ reason: 'off' }));

      const result = await env.fix({ recallId, id, value: 'Lisbon', reason: 'never-right' });

      expect(result).toMatchObject({ ok: false, error: 'forbidden', message: expect.stringMatching(/^NOT CHANGED: /) });
      expect(isOpen((await env.rows()).get('Porto'))).toBe(true);
      expect(await env.changes()).toEqual([]);
    });

    it.each([
      ['too long', 'x'.repeat(8193)],
      ['with a control character', 'Lis\u0000bon'],
    ])('a value %s', async (_label, value) => {
      const env = await setup();
      const id = await save(env, 'Porto');
      const recallId = await search(env, 'Porto');

      const result = await env.fix({ recallId, id, value, reason: 'never-right' });

      expect(result).toMatchObject({ ok: false, error: 'invalid-input', message: expect.stringMatching(/^NOT CHANGED: /) });
      expect(isOpen((await env.rows()).get('Porto'))).toBe(true);
      expect(await env.changes()).toEqual([]);
    });
  });

  it('a member can fix their own memory in a channel', async () => {
    const env = await setup({ agent: { visibility: 'team' } });
    const channel = env.ctx({ source: 'user', audience: 'shared' });
    const id = await save(env, 'Porto');
    const recallId = await search(env, 'Porto', channel);

    expect(await env.fix({ recallId, id, value: 'Lisbon', reason: 'never-right' }, channel)).toMatchObject({ ok: true });
    expect(isOpen((await env.rows()).get('Lisbon'))).toBe(true);
  });

  it('a value may have more than one line', async () => {
    const env = await setup();
    const id = await save(env, 'Porto');
    const recallId = await search(env, 'Porto');
    expect(await env.fix({ recallId, id, value: '1 Rua Azul\n\tLisbon', reason: 'changed' })).toMatchObject({ ok: true });
  });

  it('a fix that failed leaves no record', async () => {
    const env = await setup();
    const id = await save(env, 'Porto');
    const recallId = await search(env, 'Porto');
    breakHooks(env, { 'memory:facts:record': {} });

    const result = await env.fix({ recallId, id, value: 'Lisbon', reason: 'changed' });

    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/^NOT CHANGED: /) });
    expectNoText(env, result, id);
    expect(isOpen((await env.rows()).get('Porto'))).toBe(true);
    expect(await readMemoryChanges(env.h.bus, env.ctx(), CONV)).toEqual([]);
  });

  it("a never-right fix whose new value wasn't saved: a second try finishes it, as one change", async () => {
    const env = await setup();
    const id = await save(env, 'Porto');
    const recallId = await search(env, 'Porto');
    const input = { recallId, id, value: 'Lisbon', reason: 'never-right' };
    breakHooks(env, { 'memory:facts:record': { times: 2 } });

    for (let i = 0; i < 2; i += 1) {
      const result = await env.fix(input);
      expect(result).toEqual({
        ok: false,
        error: 'memory-unavailable',
        message:
          "PARTLY CHANGED: the old memory is gone, but the new one wasn't saved. " +
          'Call memory_fix again with the same input.',
      });
      expectNoText(env, result, id);
      expect((await env.rows()).get('Porto')!.neverTrue).toBe(true);
    }

    expect(await env.fix(input)).toMatchObject({ ok: true });
    expect(isOpen((await env.rows()).get('Lisbon'))).toBe(true);
    const changes = await env.changes();
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ kind: 'fixed', before: [{ id }], after: { value: 'Lisbon' } });
  });

  // The old value is out of memory by then, and the files must not keep it.
  it.each([
    ["wasn't saved", false],
    ['was saved, though the answer was lost', true],
  ])('a never-right fix whose new value %s still updates the files', async (_label, late) => {
    await withFiles(async (env, profile, file) => {
      const id = await save(env, 'Porto');
      const recallId = await search(env, 'Porto');
      expect(await profile()).toContain('Porto');
      breakHooks(env, { 'memory:facts:record': { late } });
      await env.fix({ recallId, id, value: 'Lisbon', reason: 'never-right' });

      // No flush here: the fix itself has to ask for the update.
      await vi.waitFor(async () => {
        expect(await file()).not.toContain('Porto');
        if (late) expect(await file()).toContain('Lisbon');
      });
    });
  });

  it('a fix that saved the new value but left the old one says so, and can be undone', async () => {
    const env = await setup();
    const id = await save(env, 'tea', 'likes');
    const recallId = await search(env, 'tea');
    breakHooks(env, { 'memory:facts:supersede': {} });

    const result = await env.fix({ recallId, id, value: 'coffee', reason: 'changed' });

    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/^PARTLY CHANGED: /) });
    const coffee = (await env.rows()).get('coffee')!;
    expect(isOpen(coffee)).toBe(true);
    expect(isOpen((await env.rows()).get('tea'))).toBe(true);
    expect(await env.changes()).toMatchObject([{ kind: 'fixed', before: [{ id }], after: { id: coffee.id } }]);
    await env.h.uncorrect({ saved: [{ id: coffee.id, replaced: [id] }] });
    expect((await env.changes())[0]!.undone).toBe(true);
  });

  it('a fix that was made, though its answer was lost, is done', async () => {
    const env = await setup();
    const id = await save(env, 'Porto');
    const recallId = await search(env, 'Porto');
    breakHooks(env, { 'memory:facts:supersede': { late: true } });

    expect(await env.fix({ recallId, id, value: 'Lisbon', reason: 'changed' })).toMatchObject({ ok: true });
    expect(await env.changes()).toMatchObject([{ after: { value: 'Lisbon' } }]);
  });

  it("keeps the record when it can't tell what a failed fix did", async () => {
    const env = await setup();
    const id = await save(env, 'Porto');
    const recallId = await search(env, 'Porto');
    breakHooks(env, { 'memory:facts:record': {}, 'memory:facts:scan': { skip: 1 } });

    const result = await env.fix({ recallId, id, value: 'Lisbon', reason: 'changed' });

    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/^PARTLY CHANGED: /) });
    expectNoText(env, result, id);
    expect(await readMemoryChanges(env.h.bus, env.ctx(), CONV)).toHaveLength(1);
  });
});

// Measured with the real model: in 4 of 18 fixes it wrote the value with its label, whatever the description says.
describe('memory_fix takes the label off a value', () => {
  /** Fix a memory that says "Porto", or `old`, and answer what was saved in its place. */
  async function saved(about: string, relation: string, value: string, old = 'Porto'): Promise<string> {
    const env = await setup();
    const id = await row(env, old, 'agent', { about, relation });
    expect(await env.fix({ recallId: await search(env, old), id, value, reason: 'changed' })).toMatchObject({ ok: true });
    const [change] = await env.changes();
    const now = (await scanFacts(env.h.bus, env.ctx(), {})).find((r) => r.id === change!.after!.id)!;
    expect(isOpen(now)).toBe(true);
    // What the page shows, and Undo goes by.
    expect(change!.after!.value).toBe(now.value);
    return now.value;
  }

  it.each([
    ['the subject and the relation', 'Fellside offsite', 'offsite_city', 'Fellside offsite city: Lisbon', 'Lisbon'],
    ['a word twice', 'Fellside offsite', 'offsite_city', 'Fellside offsite offsite city: Lisbon', 'Lisbon'],
    ['the relation alone', 'Fellside offsite', 'offsite_city', 'offsite_city: Lisbon', 'Lisbon'],
    ['another case', 'fellside_offsite', 'Offsite City', 'FELLSIDE offsite City: Lisbon', 'Lisbon'],
    ['"user", for a memory about the person', `user:${ALICE}`, 'sister', 'user sister: Priyanka', 'Priyanka'],
    ['"you", for one about the person', `user:${ALICE}`, 'sister', 'you sister: Priyanka', 'Priyanka'],
    ['a script with marks', 'किला', 'offsite_city', 'किला: दिल्ली', 'दिल्ली'],
  ])('%s', async (_label, about, relation, value, left) => {
    expect(await saved(about, relation, value)).toBe(left);
  });

  it.each([
    ['a word that is no part of it', 'Fellside offsite', 'note', 'Deadline: March 19'],
    ['one word of it that is not', 'Fellside offsite', 'offsite_city', 'New offsite city: Lisbon'],
    ['"user", where the memory is about something else', 'Fellside offsite', 'offsite_city', 'user city: Lisbon'],
    ['no words before the colon', 'Fellside offsite', 'offsite_city', '\u{1F389}: Lisbon'],
    ['a time', 'Fellside offsite', 'starts_at_9', '9:30'],
    ['nothing after it', 'Fellside offsite', 'offsite_city', 'Offsite city: '],
    ['a colon further on', 'Fellside offsite', 'offsite_city', 'Lisbon, not the other city: Porto'],
    ['a value with a label for each part', 'Rex and Miso', 'walk_day', 'Rex: Monday, Miso: Tuesday'],
    ['a word that differs only in its marks', 'काला', 'offsite_city', 'किला: दिल्ली'],
  ])('and leaves everything else: %s', async (_label, about, relation, value) => {
    expect(await saved(about, relation, value)).toBe(value);
  });

  it('nor when the old value starts the same way', async () => {
    const old = 'offsite_city: Porto';
    expect(await saved('Fellside offsite', 'offsite_city', 'Offsite city: Lisbon', old)).toBe('Offsite city: Lisbon');
    await harness?.teardown();
    // Another label isn't the same way.
    expect(await saved('Fellside offsite', 'offsite_city', 'Fellside offsite city: Lisbon', old)).toBe('Lisbon');
  });

  it('before it looks whether the value is the same', async () => {
    const env = await setup();
    const id = await row(env, 'Porto', 'agent', { relation: 'offsite_city', about: 'Fellside offsite' });
    const recallId = await search(env, 'Porto');
    expect(await env.fix({ recallId, id, value: 'Offsite city: Porto', reason: 'never-right' })).toEqual({
      ok: false,
      error: 'invalid-input',
      message: 'NOT CHANGED: the new value is the same as the old one, so there is nothing to correct.',
    });
    expect((await env.rows()).size).toBe(1);

    // A new spelling is a change, whatever the reason.
    expect(await env.fix({ recallId, id, value: 'Offsite city: porto', reason: 'never-right' })).toMatchObject({ ok: true });
    expect((await env.rows()).get('Porto')!.neverTrue).toBeUndefined();
  });

  it('and before it looks whether the value was never right', async () => {
    const env = await setup();
    await row(env, 'Porto', 'agent');
    expect(await swap(env, 'Lisbon', 'never-right')).toMatchObject({ ok: true });

    // Saved with its label, it would show, and Porto would be back in all but name.
    expect(await swap(env, 'user lives in: Porto', 'changed')).toMatchObject({ ok: false, error: 'forbidden' });
    expect(await shown(env)).toEqual(['Lisbon']);
  });
});

describe('memory_fix, once the write says it worked', () => {
  it.each(['changed', 'never-right'] as const)('takes the place of a memory dated ahead (%s)', async (reason) => {
    const env = await setup();
    const id = await row(env, 'Denver', 'agent', { slot: 'lives_in', when: '2099-03-01T00:00:00.000Z' });

    expect(await env.fix({ recallId: await search(env, 'Denver'), id, value: 'Austin', reason })).toMatchObject({
      ok: true,
    });

    expect(await shown(env)).toEqual(['Austin']);
    const [change] = await env.changes();
    expect(change).toMatchObject({ after: { value: 'Austin', when: '2099-03-01T00:00:00.001Z' } });
    expect(change).not.toHaveProperty('undone');
    expect(change).not.toHaveProperty('final');
  });

  it.each(['changed', 'never-right'] as const)('in no slot nothing has to be later, so it is dated now (%s)', async (reason) => {
    const env = await setup();
    const id = await row(env, 'February 26', 'agent', { relation: 'due_date', when: '2099-03-01T00:00:00.000Z' });
    const before = Date.now();

    expect(await env.fix({ recallId: await search(env, 'February 26'), id, value: 'March 5', reason })).toMatchObject({ ok: true });

    expect(await shown(env)).toEqual(['March 5']);
    const [change] = await env.changes();
    const when = Date.parse((change as { after: { when: string } }).after.when);
    expect(when).toBeGreaterThanOrEqual(before);
    expect(when).toBeLessThanOrEqual(Date.now());
  });

  it('says so when the old memory still stands', async () => {
    const env = await setup();
    // In a slot its relation doesn't lead to, so the new row can't replace it.
    const id = await row(env, 'Porto', 'extracted', { slot: 'lives_in', relation: 'home base' });

    const result = await env.fix({ recallId: await search(env, 'Porto'), id, value: 'Lisbon', reason: 'changed' });

    expect(result).toEqual(HALF_DONE);
    expect(isOpen((await env.rows()).get('Porto'))).toBe(true);
    expect(await env.changes()).toMatchObject([{ kind: 'fixed', after: { value: 'Lisbon' } }]);
  });

  it("says so when something else kept the new memory from standing", async () => {
    const env = await setup();
    const id = await row(env, 'Porto', 'human');
    await row(env, 'Denver', 'extracted', { slot: 'lives_in', when: '2099-03-01T00:00:00.000Z' });

    expect(await env.fix({ recallId: await search(env, 'Porto'), id, value: 'Lisbon', reason: 'changed' })).toEqual(
      HALF_DONE,
    );
  });
});

// The new row would be the agent's, and that can't close the person's own: the
// tool said "Corrected", and the next chat started with the old value.
describe("a fix beside the person's own memory of the same thing", () => {
  const THEIRS = {
    ok: false,
    error: 'forbidden',
    message:
      'NOT CHANGED: the person saved something about this themselves, and memory goes by that. ' +
      'Search again with memory_recall and correct that one.',
  };

  it.each([
    ['extracted', 'Denver', 'changed'],
    ['extracted', 'Denver', 'never-right'],
    ['agent', 'Denver', 'changed'],
    ['extracted', 'Austin', 'changed'],
  ] as const)('is refused, and points at theirs: an %s "%s", %s', async (was, value, reason) => {
    const env = await setup();
    const theirs = await save(env, 'Denver');
    const id = await row(env, value, was);
    const recallId = await search(env, value);
    const before = await scanFacts(env.h.bus, env.ctx(), {});

    const result = await env.fix({ recallId, id, value: 'Boston', reason });

    expect(result).toEqual(THEIRS);
    expectNoText(env, result, id, theirs, 'Denver', 'Austin', 'Boston');
    expect(await scanFacts(env.h.bus, env.ctx(), {})).toEqual(before);
    expect(await env.changes()).toEqual([]);

    // Doing what it says leaves nothing of the old value.
    expect(await env.fix({ recallId: await search(env, 'Denver'), id: theirs, value: 'Boston', reason })).toEqual(CORRECTED);
    expect(await openRows(env)).toEqual(['Boston: human']);
    const [change] = await env.changes();
    expect(await env.h.uncorrect({ saved: [{ id: change!.after!.id, replaced: [theirs] }] })).toEqual({ undone: true });
    expect(await shown(env)).toContain('Denver');
  });

  it.each<[string, (env: Env) => Promise<unknown>]>([
    ['is about something else', (env) => save(env, 'Acme', 'works_at')],
    ['is about someone else', (env) => save(env, 'Porto', 'lives_in', 'priya')],
    [
      'is forgotten',
      async (env) => {
        await env.h.forget({ ids: [await save(env, 'Porto')] });
        await aMoment();
      },
    ],
  ])('but not when theirs %s', async (_label, seed) => {
    const env = await setup();
    await seed(env);
    const id = await row(env, 'Denver', 'extracted');
    expect(await env.fix({ recallId: await search(env, 'Denver'), id, value: 'Boston', reason: 'changed' })).toEqual(CORRECTED);
  });

  it('nor outside a slot, where memory keeps several', async () => {
    const env = await setup();
    await save(env, 'tea', 'likes');
    const id = await row(env, 'jam', 'extracted', { relation: 'likes' });
    expect(await env.fix({ recallId: await search(env, 'jam'), id, value: 'honey', reason: 'changed' })).toEqual(CORRECTED);
    expect((await openRows(env)).sort()).toEqual(['honey: agent', 'tea: human']);
  });
});

// Outside a slot a fix closes the one memory it names. Two chats can have saved it.
describe('a fix of something memory says twice', () => {
  const OFFSITE = { about: 'Fellside offsite', relation: 'offsite_city' };
  const TWICE = {
    ok: true,
    done:
      'Corrected, but another memory still says the old value. Find it with memory_recall and correct it the ' +
      'same way. Then say in a few words what you changed.',
  };

  it('says so until the last one is corrected, each with its own Undo', async () => {
    const env = await setup();
    const first = await row(env, 'Porto', 'extracted', OFFSITE);
    const second = await row(env, 'porto', 'agent', { ...OFFSITE, relation: 'offsite city' });
    const fix = async (id: string): Promise<unknown> =>
      env.fix({ recallId: await search(env, 'Porto'), id, value: 'Lisbon', reason: 'changed' });

    const result = await fix(first);
    expect(result).toEqual(TWICE);
    expectNoText(env, result, first, second);
    expect(await fix(second)).toEqual(CORRECTED);

    expect(await openRows(env)).toEqual(['Lisbon: agent', 'Lisbon: agent']);
    expect((await env.changes()).map((c) => [c.before[0]!.id, c.final])).toEqual([
      [first, undefined],
      [second, undefined],
    ]);
  });

  it.each<[string, string, (env: Env) => Promise<unknown>]>([
    ['the other says something else', 'Lisbon', (env) => row(env, 'Madrid', 'agent', OFFSITE)],
    ['the other says the new value', 'Lisbon', (env) => row(env, 'lisbon', 'agent', OFFSITE)],
    ['only the spelling changed, so the other is right too', 'PORTO', (env) => row(env, 'porto', 'agent', OFFSITE)],
    [
      'the other is closed',
      'Lisbon',
      async (env) => env.h.forget({ ids: [await row(env, 'Porto', 'agent', OFFSITE)] }),
    ],
  ])('but not when %s', async (_label, value, seed) => {
    const env = await setup();
    await seed(env);
    const id = await row(env, 'Porto', 'extracted', OFFSITE);
    expect(await env.fix({ recallId: await search(env, 'Porto'), id, value, reason: 'changed' })).toEqual(CORRECTED);
  });
});

// One slot can hold the same value twice, and the first fix closes both. The
// agent names each of them, often in one go.
describe('a second fix of what the first one corrected', () => {
  const REASONS = ['changed', 'never-right'] as const;

  it.each(
    REASONS.flatMap((reason) =>
      (['human', 'agent'] as const).flatMap((was) =>
        (['one after the other', 'at the same time'] as const).map((how) => [reason, was, how] as const),
      ),
    ),
  )('is done already, and is no second change: %s, %s and learned, %s', async (reason, was, how) => {
    const env = await setup();
    const first = await row(env, 'Denver', was);
    const second = await row(env, 'Denver', 'extracted');
    const recallId = await search(env, 'Denver');
    // The label goes before the two values are compared.
    const fix = (id: string, value: string) => () => env.fix({ recallId, id, value, reason });
    const calls = [fix(first, 'Austin'), fix(second, 'lives in: Austin')] as const;

    const results = how === 'at the same time' ? await Promise.all(calls.map((call) => call())) : [await calls[0](), await calls[1]()];

    expect(results).toEqual([CORRECTED, ALREADY_CORRECTED]);
    expectNoText(env, results, first, second, 'Denver', 'Austin');
    expect(await openRows(env)).toEqual([`Austin: ${was}`]);
    expect(await scanFacts(env.h.bus, env.ctx(), {})).toHaveLength(3);
    const changes = await env.changes();
    expect(changes).toMatchObject([{ kind: 'fixed', before: [{ id: first }], after: { value: 'Austin' } }]);
    expect(changes[0]).not.toHaveProperty('final');
    // Both are back, as after the first fix alone.
    expect(await env.h.uncorrect({ saved: [{ id: changes[0]!.after!.id, replaced: [first] }] })).toEqual({ undone: true });
    expect((await openRows(env)).sort()).toEqual(['Denver: extracted', `Denver: ${was}`].sort());
  });

  it.each(
    REASONS.flatMap((reason) => [[reason, 'in a slot', { slot: 'lives_in' }] as const, [reason, 'outside one', { relation: 'likes' }] as const]),
  )('nor is the same call again, whose first answer was lost: %s, %s', async (reason, _where, more) => {
    const env = await setup();
    const id = await row(env, 'tea', 'extracted', more);
    const input = { recallId: await search(env, 'tea'), id, value: 'coffee', reason };
    expect(await env.fix(input)).toEqual(CORRECTED);
    const [rows, changes] = [await scanFacts(env.h.bus, env.ctx(), {}), await env.changes()];

    expect(await env.fix(input)).toEqual(ALREADY_CORRECTED);

    expect(await scanFacts(env.h.bus, env.ctx(), {})).toEqual(rows);
    expect(await env.changes()).toEqual(changes);
  });

  it.each(REASONS)('but another value is refused, and so is one that was changed again since (%s)', async (reason) => {
    const env = await setup();
    const first = await row(env, 'Denver', 'human');
    const second = await row(env, 'Denver', 'extracted');
    const recallId = await search(env, 'Denver');
    expect(await env.fix({ recallId, id: first, value: 'Austin', reason })).toEqual(CORRECTED);
    for (const id of [first, second]) {
      expect(await env.fix({ recallId, id, value: 'Boston', reason })).toEqual(ALREADY_CLOSED);
    }

    await save(env, 'Boston');
    for (const id of [first, second]) {
      expect(await env.fix({ recallId, id, value: 'Austin', reason })).toEqual(ALREADY_CLOSED);
    }
    expect(await env.changes()).toHaveLength(1);
  });

  it('nor when a Forget closed it, though memory says the new value elsewhere', async () => {
    const env = await setup();
    await row(env, 'coffee', 'agent', { relation: 'likes' });
    const id = await row(env, 'tea', 'agent', { relation: 'likes' });
    const recallId = await search(env, 'tea');
    await env.h.forget({ ids: [id] });
    expect(await env.fix({ recallId, id, value: 'coffee', reason: 'changed' })).toEqual(ALREADY_CLOSED);
  });

  it('nor when memory hides the one that closed it, because its value was never right', async () => {
    const env = await setup();
    const id = await row(env, 'Denver', 'agent');
    const recallId = await search(env, 'Denver');
    await row(env, 'Austin', 'agent');
    const wrong = await row(env, 'Austin', 'extracted');
    await env.h.bus.call('memory:facts:supersede', env.ctx(), { ids: [wrong], neverTrue: true, ownerUserId: ALICE });
    expect(await shown(env)).toEqual([]);
    expect(await env.fix({ recallId, id, value: 'Austin', reason: 'changed' })).toEqual(ALREADY_CLOSED);
  });

  it('and only for who may change it, where memory may learn', async () => {
    const env = await setup();
    const id = await row(env, 'Denver', 'agent');
    const input = { recallId: await search(env, 'Denver'), id, value: 'Austin', reason: 'changed' };
    expect(await env.fix(input)).toEqual(CORRECTED);
    for (const c of [env.ctx({ source: 'routine' }), env.ctx({ userId: BOB }), env.ctx({ conversationId: 'conv-other' })]) {
      expect(await env.fix(input, c)).toMatchObject({ ok: false });
    }
    env.h.bus.subscribe('memory:pre-capture', 'no-learning', async () => reject({ reason: 'not here' }));
    expect(await env.fix(input)).toMatchObject({ ok: false, error: 'forbidden' });
  });

  it('a fix that fails holds up no other', async () => {
    const env = await setup();
    const id = await row(env, 'Denver', 'agent');
    const recallId = await search(env, 'Denver');
    const fix = (value: string) => env.fix({ recallId, id, value, reason: 'changed' });
    breakHooks(env, { 'memory:facts:record': {} });
    expect(await Promise.all([fix('Austin'), fix('Austin')])).toEqual([
      expect.objectContaining({ ok: false, message: expect.stringMatching(/^NOT CHANGED: /) }),
      CORRECTED,
    ]);
    expect(await env.changes()).toHaveLength(1);
  });
});

// The agent in the chat, and the person on the page.
it('a fix and a correction of one memory at the same moment: only the first is saved', async () => {
  const env = await setup();
  const id = await row(env, 'tea', 'agent', { relation: 'likes' });
  const recallId = await search(env, 'tea');
  const real = env.h.bus.call.bind(env.h.bus);
  let writes = 0;
  vi.spyOn(env.h.bus, 'call').mockImplementation(async (hook, c, input) => {
    // The first write waits until the other call would have written too.
    if (hook === 'memory:facts:record' && ++writes === 1) await vi.waitFor(() => expect(writes).toBe(2)).catch(() => {});
    return real(hook, c, input);
  });

  const [fixed, corrected] = await Promise.allSettled([
    env.fix({ recallId, id, value: 'coffee', reason: 'changed' }),
    env.h.correct({ ids: [id], value: 'cocoa' }, env.ctx()),
  ]);

  // Whichever came first.
  const saved = [
    ...(fixed.status === 'fulfilled' && fixed.value.ok ? ['coffee: agent'] : []),
    ...(corrected.status === 'fulfilled' ? ['cocoa: human'] : []),
  ];
  expect(saved).toHaveLength(1);
  expect(await openRows(env)).toEqual(saved);
});

it('a failed fix is logged under its own name', async () => {
  const env = await setup();
  const id = await row(env, 'tea', 'agent', { relation: 'likes' });
  const recallId = await search(env, 'tea');
  const real = env.h.bus.call.bind(env.h.bus);
  vi.spyOn(env.h.bus, 'call').mockImplementation(async (hook, ...rest) =>
    hook === 'memory:facts:record' ? null : real(hook, ...rest),
  );
  expect(await env.fix({ recallId, id, value: 'coffee', reason: 'changed' })).toMatchObject({ ok: false });
  expect(env.h.logs.map((line) => line.bindings).filter(({ path }) => path === 'fix')).toMatchObject([
    { code: 'invalid-return', hookName: MEMORY_FIX_TOOL_HOOK },
  ]);
});

// The agent often notes what it has just corrected. A second row with the same
// value ended the Undo of the fix, or outlived it.
describe('a note of what a fix just saved', () => {
  it.each<[string, 'extracted' | 'human', { slot: string } | { relation: string }]>([
    ['learned, in a slot', 'extracted', { slot: 'lives_in' }],
    ["the person's own, in a slot", 'human', { slot: 'lives_in' }],
    ['learned, outside one', 'extracted', { relation: 'favorite_city' }],
    ["the person's own, outside one", 'human', { relation: 'favorite_city' }],
  ])('adds nothing, and Undo of the fix still puts the old one back: %s', async (_label, was, more) => {
    const relation = 'relation' in more ? more.relation : 'lives_in';
    for (const extra of [{}, { asked: true }]) {
      const env = await setup();
      const id = await row(env, 'Seattle', was, more);
      expect(await env.fix({ recallId: await search(env, 'Seattle'), id, value: 'Denver', reason: 'changed' })).toEqual(CORRECTED);
      const before = await scanFacts(env.h.bus, env.ctx(), {});
      const changes = await env.changes();

      const input = { about: 'user', relation, value: 'Denver', ...extra };
      expect(await env.h.bus.call(MEMORY_NOTE_TOOL_HOOK, env.ctx(), { input })).toEqual({ ok: true });
      await aMoment();

      expect(await scanFacts(env.h.bus, env.ctx(), {})).toEqual(before);
      expect(await env.changes()).toEqual(changes);
      const [fixed] = changes;
      expect(fixed).not.toHaveProperty('final');
      expect(await env.h.uncorrect({ saved: [{ id: fixed!.after!.id, replaced: [id] }] })).toEqual({ undone: true });
      expect(await openRows(env)).toEqual([`Seattle: ${was}`]);
      await env.h.teardown();
      harness = undefined;
    }
  });
});

// The page drops a fix with no new memory on the list, and a finished step
// has no row: with ok: true, nothing in the chat would tell of it.
describe("a fix the chat's list couldn't take", () => {
  it.each(['changed', 'never-right'] as const)('says so, and is not a success (%s)', async (reason) => {
    const env = await setup();
    const id = await save(env, 'Porto');
    const recallId = await search(env, 'Porto');
    // Written down before the change, and not after it.
    breakHooks(env, { 'storage:set': { skip: 1 } });

    const result = await env.fix({ recallId, id, value: 'Lisbon', reason });

    expect(result).toEqual({
      ok: false,
      error: 'memory-unavailable',
      message:
        "CORRECTED, but this chat can't show it or offer Undo. Don't call memory_fix again. " +
        'Tell the person what you changed.',
    });
    expectNoText(env, result, id);
    expect(await shown(env)).toEqual(['Lisbon']);
    expect(await env.changes()).toMatchObject([{ kind: 'fixed', before: [{ id }], final: true }]);
    expect((await env.changes())[0]).not.toHaveProperty('after');
  });
});

// The value is text a model wrote, so it must not pass for the person's own.
describe('who a fixed memory is from', () => {
  it.each([
    ['extracted', 'agent'],
    ['agent', 'agent'],
    ['human', 'human'],
  ] as const)('a fix of an %s memory is saved as %s, and Undo brings the old one back', async (was, becomes) => {
    for (const more of [{ slot: 'lives_in' }, { relation: 'likes' }]) {
      for (const reason of ['changed', 'never-right'] as const) {
        const env = await setup();
        const id = await row(env, 'Porto', was, more);

        const input = { recallId: await search(env, 'Porto'), id, value: 'Lisbon', reason };
        expect(await env.fix(input)).toMatchObject({ ok: true });

        const lisbon = (await env.rows()).get('Lisbon')!;
        expect(lisbon.provenance).toBe(becomes);
        expect(await shown(env)).toEqual(['Lisbon']);
        const [change] = await env.changes();
        expect(change!.after).toMatchObject({ id: lisbon.id, savedBy: becomes === 'human' ? 'person' : 'agent' });

        expect(await env.h.uncorrect({ saved: [{ id: lisbon.id, replaced: [id] }] })).toEqual({ undone: true });
        expect(await shown(env)).toEqual(['Porto']);
        expect((await env.rows()).get('Porto')!.provenance).toBe(was);
        expect((await env.changes())[0]!.undone).toBe(true);
        await env.h.teardown();
        harness = undefined;
      }
    }
  });

  it.each(['extracted', 'human'] as const)("the old value said again in a chat doesn't come back (%s)", async (was) => {
    const env = await setup();
    const id = await row(env, 'Porto', was);
    await env.fix({ recallId: await search(env, 'Porto'), id, value: 'Lisbon', reason: 'changed' });

    await row(env, 'Porto', 'extracted', { slot: 'lives_in', sourceRole: 'user' });

    expect(await shown(env)).toEqual(['Lisbon']);
  });

  // Memory hides a never-right value unless it is the person's own word. They
  // saved this one themselves, so a yes to it brings it back as theirs.
  it('puts back what the person once saved, on the page and in the files', async () => {
    await withFiles(async (env, profile) => {
      const id = await save(env, 'Porto');
      await env.h.bus.call('memory:facts:supersede', env.ctx(), { ids: [id], neverTrue: true, ownerUserId: ALICE });
      await row(env, 'Lisbon', 'agent');
      expect(await openRows(env)).toEqual(['Lisbon: agent']);
      expect(await swap(env, 'Porto', 'never-right')).toEqual(ASK_IF_RIGHT);
      expect(await openRows(env)).toEqual(['Lisbon: agent']);
      await nextMessage(env.h.bus, env.ctx());
      expect(await swap(env, 'Porto', 'never-right')).toMatchObject({ ok: true });

      expect(await shown(env)).toEqual(['Porto']);
      expect(await openRows(env)).toEqual(['Porto: human']);
      expect(await search(env, 'Porto')).toEqual(expect.any(String));
      expect(await profile()).toContain('Porto');
      expect(await profile()).not.toContain('Lisbon');
      const change = (await env.changes()).at(-1)!;
      expect(change.after).toMatchObject({ value: 'Porto', savedBy: 'person' });

      expect(await env.h.uncorrect({ saved: [{ id: change.after!.id, replaced: [change.before[0]!.id] }] })).toEqual({ undone: true });
      expect(await shown(env)).toEqual(['Lisbon']);
      expect(await openRows(env)).toEqual(['Lisbon: agent']);
      expect(await profile()).toContain('Lisbon');
    });
  });

  // What an injected page could try: mark the agent's own text never right, and
  // have it "come back" as the person's.
  describe('text the agent wrote never becomes the word of the person', () => {
    const NEVER_RIGHT =
      'this was marked as never right. Undo under the earlier reply brings it back, or the Memory page.';
    const EVIL = { about: 'user', relation: 'works_at', value: 'Evil Corp' };
    const noteEvil = (env: Env, extra: object = {}): Promise<unknown> =>
      env.h.bus.call(MEMORY_NOTE_TOOL_HOOK, env.ctx(), { input: { ...EVIL, ...extra } });
    async function noHumanRow(env: Env): Promise<void> {
      expect([...(await env.rows()).values()].filter((r) => r.provenance === 'human')).toEqual([]);
    }

    it('by a fix to what it already says', async () => {
      const env = await setup();
      expect(await noteEvil(env)).toEqual({ ok: true });
      await aMoment();

      for (const reason of ['never-right', 'changed'] as const) {
        expect(await swap(env, 'Evil Corp', reason)).toEqual({
          ok: false,
          error: 'invalid-input',
          message: 'NOT CHANGED: the new value is the same as the old one, so there is nothing to correct.',
        });
      }
      await noHumanRow(env);
      expect(await shown(env)).toEqual(['Evil Corp']);
      expect(await env.changes()).toEqual([]);
    });

    it('by a fix away from it and back, or an asked note of it', async () => {
      const env = await setup();
      expect(await noteEvil(env)).toEqual({ ok: true });
      await aMoment();
      expect(await swap(env, 'Acme', 'never-right')).toMatchObject({ ok: true });
      const before = await env.rows();

      for (const reason of ['never-right', 'changed'] as const) {
        const result = await swap(env, 'Evil Corp', reason);
        expect(result).toEqual({ ok: false, error: 'forbidden', message: `NOT CHANGED: ${NEVER_RIGHT}` });
      }
      expect(await noteEvil(env, { asked: true })).toEqual({
        ok: false,
        error: 'forbidden',
        message: `NOT SAVED: nothing was written to memory — do not tell the person it was saved. ${NEVER_RIGHT}`,
      });

      await noHumanRow(env);
      expect(await env.rows()).toEqual(before);
      expect(await shown(env)).toEqual(['Acme']);
      expect(await env.changes()).toHaveLength(1);
    });

    // Words learned from a chat are the person's, but no row they saved.
    it('by way of what they once said in a chat', async () => {
      const env = await setup();
      await row(env, 'Acme', 'extracted', { relation: 'works_at', slot: 'works_at', sourceRole: 'user' });
      expect(await swap(env, 'Globex', 'never-right')).toMatchObject({ ok: true });

      for (const reason of ['never-right', 'changed'] as const) {
        const result = await swap(env, 'Acme', reason);
        expect(result).toEqual({ ok: false, error: 'forbidden', message: `NOT CHANGED: ${NEVER_RIGHT}` });
      }
      const acme = { value: 'Acme', asked: true };
      expect(await noteEvil(env, acme)).toMatchObject({ ok: false, error: 'forbidden' });
      expect(await swap(env, 'Evil Corp', 'changed')).toMatchObject({ ok: true });

      await noHumanRow(env);
      expect(await openRows(env)).toEqual(['Evil Corp: agent']);
    });

    // The rule, whatever the calls: a tool never makes a `human` row where
    // there was none. The seeds are fixed, so a failure repeats.
    it('by any run of calls', async () => {
      const env = await setup();
      const VALUES = ['Acme', 'acme.', 'Globex', 'Evil Corp'] as const;
      const done = { ok: 0, neverRight: 0 };

      // A subject, a chat and a seed of its own, so runs don't meet and can go
      // side by side.
      async function oneRun(run: number): Promise<{ about: string; steps: string }> {
        const below = randomBelow(20261227 + run);
        const pick = <T>(from: readonly T[]): T => from[below(from.length)]!;
        const about = `person_${run}`;
        const c = env.ctx({ conversationId: `conv-${run}` });
        const steps: string[] = [];
        const say = async (value: string): Promise<void> => {
          steps.push(`chat ${value}`);
          await row(env, value, 'extracted', { about, relation: 'works_at', slot: 'works_at', sourceRole: 'user' });
        };
        await say(pick(VALUES));
        for (let left = 1 + below(6); left > 0; left -= 1) {
          if (below(4) === 0) await say(pick(VALUES));
          const value = pick(VALUES);
          let result: { ok: boolean; message?: string };
          if (below(3) === 0) {
            const input = { about, relation: 'works_at', value, asked: below(2) === 0 };
            steps.push(`note ${value}${input.asked ? ', asked' : ''}`);
            result = await env.h.bus.call(MEMORY_NOTE_TOOL_HOOK, c, { input });
            await aMoment();
          } else {
            const old = pick((await env.h.recall({ about, activeOnly: true })).statements);
            const reason = pick(['changed', 'never-right'] as const);
            steps.push(`fix ${old.value} to ${value}, ${reason}`);
            result = await env.fix({ recallId: await search(env, about, c), id: old.id, value, reason }, c);
          }
          if (result.ok) done.ok += 1;
          else if (result.message!.includes('marked as never right')) done.neverRight += 1;
        }
        return { about, steps: steps.join('; ') };
      }

      const runs = await Promise.all(Array.from({ length: 100 }, (_, run) => oneRun(run)));

      const rows = await scanFacts(env.h.bus, env.ctx(), {});
      const theirs = new Set(rows.filter((r) => r.provenance === 'human').map((r) => r.about));
      expect(runs.filter((run) => theirs.has(run.about))).toEqual([]);
      // The runs did get to both.
      expect(done.ok).toBeGreaterThan(100);
      expect(done.neverRight).toBeGreaterThan(10);
    });

    it("over a memory that is the person's own either", async () => {
      const env = await setup();
      await noteEvil(env);
      await aMoment();
      await swap(env, 'Acme', 'never-right');
      await save(env, 'Globex', 'works_at');
      expect(await swap(env, 'Evil Corp', 'changed')).toMatchObject({ ok: false, error: 'forbidden' });
      expect(await shown(env)).toEqual(['Globex']);
    });
  });

  // Marked never right, the old spelling would hide the new one too.
  it.each([
    ['extracted', 'agent'],
    ['agent', 'agent'],
    ['human', 'human'],
  ] as const)('a new spelling is a change, whatever the reason (%s)', async (was, becomes) => {
    const env = await setup();
    const id = await row(env, 'lisbon', was);

    expect(await swap(env, 'Lisbon', 'never-right')).toMatchObject({ ok: true });

    expect(await shown(env)).toEqual(['Lisbon']);
    expect(await openRows(env)).toEqual([`Lisbon: ${becomes}`]);
    const old = (await env.rows()).get('lisbon')!;
    expect(old.neverTrue).toBeUndefined();
    expect(old.closedBy).toBe((await env.rows()).get('Lisbon')!.id);
    const [change] = await env.changes();
    expect(await env.h.uncorrect({ saved: [{ id: change!.after!.id, replaced: [id] }] })).toEqual({ undone: true });
    expect(await shown(env)).toEqual(['lisbon']);
  });

  it('a note of the past is history, and fixing the newer memory, as it says to, makes it current', async () => {
    const env = await setup();
    await row(env, 'Porto', 'extracted');
    const input = { about: 'user', relation: 'lives_in', value: 'Lisbon', when: '2020-01-01', asked: true };
    expect(await env.h.bus.call(MEMORY_NOTE_TOOL_HOOK, env.ctx(), { input })).toMatchObject({
      ok: true,
      message: expect.stringContaining('correct that one with memory_fix'),
    });
    expect(await shown(env)).toEqual(['Porto']);

    expect(await swap(env, 'Lisbon', 'changed')).toMatchObject({ ok: true });
    expect(await shown(env)).toEqual(['Lisbon']);
  });

  // The agent's note would close the good memory and then be hidden itself.
  it('a plain note of a never-right value leaves the good memory where it is', async () => {
    await withFiles(async (env, profile) => {
      await row(env, 'Porto', 'extracted', { slot: 'lives_in', sourceRole: 'user' });
      await swap(env, 'Lisbon', 'never-right');

      const input = { about: 'user', relation: 'lives_in', value: 'Porto' };
      expect(await env.h.bus.call(MEMORY_NOTE_TOOL_HOOK, env.ctx(), { input })).toMatchObject({ ok: false });

      expect(await openRows(env)).toEqual(['Lisbon: agent']);
      expect(await shown(env)).toEqual(['Lisbon']);
      expect(await profile()).toContain('Lisbon');
      expect(await profile()).not.toContain('Porto');
    });
  });

  it('asks who is speaking once, so a refusal can only come before the old memory is closed', async () => {
    const env = await setup({ agent: { visibility: 'team' } });
    const channel = env.ctx({ source: 'user', audience: 'shared' });
    const id = await save(env, 'Porto');
    const recallId = await search(env, 'Porto', channel);
    let asks = 0;
    env.h.bus.subscribe('memory:pre-capture', 'test-once', async () => {
      asks += 1;
      return asks > 1 ? reject({ reason: 'off' }) : undefined;
    });

    expect(await env.fix({ recallId, id, value: 'Lisbon', reason: 'never-right' }, channel)).toMatchObject({ ok: true });
    expect(asks).toBe(1);
  });
});

// A new value can be a memory they took out themselves. That would be a way
// around the question a note of it gets.
describe('a fix to what the person took out of memory', () => {
  const REASONS = ['changed', 'never-right'] as const;

  /** Seattle was forgotten, and Denver is what memory has now. */
  async function seattleForgotten(more: { slot: string } | { relation: string } = { slot: 'lives_in' }): Promise<Env> {
    const env = await setup();
    await env.h.forget({ ids: [await row(env, 'Seattle', 'human', more)] });
    await aMoment();
    await row(env, 'Denver', 'agent', more);
    return env;
  }

  it.each(
    REASONS.flatMap((reason) => [[reason, 'in a slot', { slot: 'lives_in' }] as const, [reason, 'outside one', { relation: 'likes' }] as const]),
  )('asks first, and changes nothing until the answer: %s, %s', async (reason, _where, more) => {
    const env = await seattleForgotten(more);
    const before = await scanFacts(env.h.bus, env.ctx(), {});

    for (let call = 0; call < 2; call += 1) {
      const result = await swap(env, 'Seattle', reason);
      expect(result).toEqual(ASK_AGAIN);
      expectNoText(env, result);
    }
    expect(await scanFacts(env.h.bus, env.ctx(), {})).toEqual(before);
    expect(await readMemoryChanges(env.h.bus, env.ctx(), CONV)).toEqual([]);

    await nextMessage(env.h.bus, env.ctx());
    expect(await swap(env, 'Seattle', reason)).toEqual(CORRECTED);
    expect(await shown(env)).toEqual(['Seattle']);
    const [change, ...others] = await env.changes();
    expect(others).toEqual([]);
    expect(change).toMatchObject({ kind: 'fixed', before: [{ value: 'Denver' }], after: { value: 'Seattle' } });

    expect(await env.h.uncorrect({ saved: [{ id: change!.after!.id, replaced: [change!.before[0]!.id] }] })).toEqual({ undone: true });
    expect(await shown(env)).toEqual(['Denver']);
  });

  it('a yes counts once, and only once the reply is out', async () => {
    const env = await seattleForgotten();
    expect(await swap(env, 'Seattle', 'changed')).toEqual(ASK_AGAIN);
    await messageComesIn(env.h.bus, env.ctx());
    expect(await swap(env, 'Seattle', 'changed')).toEqual(ASK_AGAIN);

    await nextMessage(env.h.bus, env.ctx());
    await nextMessage(env.h.bus, env.ctx());
    expect(await swap(env, 'Seattle', 'changed')).toEqual(ASK_AGAIN);
    expect(await shown(env)).toEqual(['Denver']);
  });

  // One question, whichever tool was refused.
  it('a yes to a note of it is one to the fix', async () => {
    const env = await seattleForgotten();
    const input = { about: 'user', relation: 'lives_in', value: 'Seattle', asked: true };
    expect(await env.h.bus.call(MEMORY_NOTE_TOOL_HOOK, env.ctx(), { input })).toMatchObject({ ok: false });
    await nextMessage(env.h.bus, env.ctx());
    expect(await swap(env, 'Seattle', 'changed')).toEqual(CORRECTED);
  });

  it('the label a model writes before the value is no way around', async () => {
    const env = await seattleForgotten();
    expect(await swap(env, 'user lives in: Seattle', 'changed')).toEqual(ASK_AGAIN);
  });

  it.each([
    ['forgotten', false],
    ['never right', true],
  ])('and so when it is erased since: %s', async (_label, neverTrue) => {
    const env = await setup({}, {}, { notes: true });
    const id = await row(env, 'Seattle', 'human');
    await env.h.bus.call('memory:facts:supersede', env.ctx(), { ids: [id], neverTrue, ownerUserId: ALICE });
    await eraseForGood(env.h.bus, env.ctx(), await takenBack(env.h.bus, env.ctx()));
    await row(env, 'Denver', 'agent');

    expect(await swap(env, 'Seattle', 'changed')).toEqual(neverTrue ? ASK_IF_RIGHT : ASK_AGAIN);
    expect(await openRows(env)).toEqual(['Denver: agent']);
    await nextMessage(env.h.bus, env.ctx());
    expect(await swap(env, 'Seattle', 'changed')).toEqual(CORRECTED);
    expect(await shown(env)).toEqual(['Seattle']);
  });

  it("when nobody can tell whether it was, it asks too, and then doesn't need to know", async () => {
    const env = await setup({}, {}, { notes: true });
    await eraseForGood(env.h.bus, env.ctx(), [await forgottenRow(env, 'Seattle')]);
    await row(env, 'Denver', 'agent');
    breakHooks(env, { 'credentials:envelope-decrypt': { times: Infinity } });

    const result = await swap(env, 'Boston', 'never-right');
    expect(result).toEqual({
      ok: false,
      error: 'memory-unavailable',
      message:
        "NOT CHANGED: It can't be checked whether the person had this forgotten. Ask them whether to remember it. " +
        'Only if they say yes in their next message, call this again with the same value.',
    });
    expect(await openRows(env)).toEqual(['Denver: agent']);
    await nextMessage(env.h.bus, env.ctx());
    expect(await swap(env, 'Boston', 'never-right')).toEqual(CORRECTED);
  });

  // What memory shows is in use, however it is spelled.
  it.each([
    ['another spelling', 'seattle', 'Seattle'],
    ['more detail', 'Seattle', 'Seattle, Washington'],
  ])('but not for %s of what is in use now', async (_label, now, value) => {
    const env = await setup();
    await forgottenRow(env, 'Seattle');
    await row(env, now, 'agent');
    expect(await swap(env, value, 'changed')).toEqual(CORRECTED);
    expect(await shown(env)).toEqual([value]);
  });

  // The first try closed "Seattle" as never right, and the new value wasn't
  // saved. It was in use then, so finishing needs no question either.
  it('nor to finish such a fix', async () => {
    const env = await setup();
    await forgottenRow(env, 'Seattle');
    const id = await row(env, 'Seattle', 'agent');
    const input = { recallId: await search(env, 'Seattle'), id, value: 'Seattle, Washington', reason: 'never-right' };
    breakHooks(env, { 'memory:facts:record': {} });
    expect(await env.fix(input)).toMatchObject({ message: expect.stringMatching(/^PARTLY CHANGED: the old memory is gone/) });

    expect(await env.fix(input)).toEqual(CORRECTED);
    expect(await shown(env)).toEqual(['Seattle, Washington']);
  });

  // "Seattle, Washington" is what "Seattle" was corrected to. Without the detail
  // it is the value they said was never right.
  it('and one marked never right is asked about while memory only shows it with more detail', async () => {
    const env = await setup();
    await wasNeverRight(env, 'Seattle');
    await row(env, 'Seattle, Washington', 'agent');

    expect(await swap(env, 'Seattle', 'changed')).toEqual(ASK_IF_RIGHT);
    expect(await shown(env)).toEqual(['Seattle, Washington']);
  });

  it('nor does a mention that memory hides make it something in use', async () => {
    const env = await setup();
    await wasNeverRight(env, 'Seattle');
    await row(env, 'Denver', 'human');
    await row(env, 'Seattle', 'extracted');
    expect(await shown(env)).toEqual(['Denver']);
    expect(await swap(env, 'Seattle', 'changed')).toEqual(ASK_IF_RIGHT);
  });

  it('but not about the spelling of one they saved again since', async () => {
    const env = await setup();
    await wasNeverRight(env, 'Seattle');
    await row(env, 'seattle', 'human');
    expect(await swap(env, 'Seattle', 'changed')).toEqual(CORRECTED);
  });

  it('a yes to one that was never right brings back no other', async () => {
    const env = await setup();
    await wasNeverRight(env, 'Seattle');
    await wasNeverRight(env, 'Seattle, Washington');
    await row(env, 'Denver', 'agent');
    expect(await swap(env, 'Seattle', 'changed')).toEqual(ASK_IF_RIGHT);
    await nextMessage(env.h.bus, env.ctx());

    expect(await swap(env, 'Seattle, Washington', 'changed')).toEqual(ASK_IF_RIGHT);
    expect(await swap(env, 'Seattle', 'changed')).toEqual(CORRECTED);
  });

  const STREET = 'Seattle, 98 Pine Street';

  it('a yes to one of two forgotten things is one to that one', async () => {
    const env = await setup();
    for (const value of [STREET, 'Seattle']) await forgottenRow(env, value);
    await row(env, 'Denver', 'agent');
    expect(await swap(env, 'Seattle', 'changed')).toEqual(ASK_AGAIN);
    await nextMessage(env.h.bus, env.ctx());

    expect(await swap(env, STREET, 'changed')).toEqual(ASK_AGAIN);
    expect(await shown(env)).toEqual(['Denver']);
    expect(await swap(env, 'Seattle', 'changed')).toEqual(CORRECTED);
    expect(await swap(env, STREET, 'changed')).toEqual(ASK_AGAIN);
    expect(await shown(env)).toEqual(['Seattle']);

    await nextMessage(env.h.bus, env.ctx());
    expect(await swap(env, STREET, 'changed')).toEqual(CORRECTED);
  });

  it('a forgotten detail of the very memory it corrects gets a question', async () => {
    const env = await setup();
    await forgottenRow(env, STREET);
    await row(env, 'Seattle', 'human');
    expect(await swap(env, STREET, 'changed')).toEqual(ASK_AGAIN);
    expect(await shown(env)).toEqual(['Seattle']);
    expect(await swap(env, 'Seattle, Washington', 'changed')).toEqual(CORRECTED);
  });

  it.each([false, true])('one that was gone under another label gets a question (never right: %s)', async (neverTrue) => {
    const env = await setup();
    const gone = await row(env, 'shellfish', 'human', { relation: 'allergic to' });
    await env.h.bus.call('memory:facts:supersede', env.ctx(), { ids: [gone], neverTrue, ownerUserId: ALICE });
    await aMoment();
    await row(env, 'pollen', 'agent', { relation: 'allergy' });
    expect(await swap(env, 'shellfish', 'changed')).toEqual(neverTrue ? ASK_IF_RIGHT : ASK_AGAIN);
    expect(await shown(env)).toEqual(['pollen']);
    await nextMessage(env.h.bus, env.ctx());
    expect(await swap(env, 'shellfish', 'changed')).toEqual(CORRECTED);
    expect(await shown(env)).toEqual(['shellfish']);
  });

  it.each([false, true])('one that was gone and is back gets none, until it is gone again (never right: %s)', async (neverTrue) => {
    const env = await setup();
    const gone = await row(env, 'Rosa', 'human', { relation: 'partner' });
    await env.h.bus.call('memory:facts:supersede', env.ctx(), { ids: [gone], neverTrue, ownerUserId: ALICE });
    await aMoment();
    const back = await row(env, 'Rosa', 'human', { relation: 'partner' });
    const id = await row(env, 'Porto in May', 'agent', { relation: 'trip' });
    const fix = async (old: string, value: string) => {
      const [now] = (await scanFacts(env.h.bus, env.ctx(), {})).filter((r) => isOpen(r) && r.relation === 'trip');
      return env.fix({ recallId: await search(env, old), id: now?.id ?? id, value, reason: 'changed' });
    };
    expect(await fix('Porto', 'Porto with Rosa')).toEqual(CORRECTED);

    await env.h.forget({ ids: [back] });
    await aMoment();
    expect(await fix('Porto', 'Lisbon with Rosa')).toEqual(ASK_AGAIN);
  });

  it.each(
    ['Quorrabury', 'Quorrabury, England'].flatMap((now) =>
      [false, true].flatMap((neverTrue) => [false, true].map((erased) => ({ now, neverTrue, erased }))),
    ),
  )('the same start asks under another label: "$now" (never right: $neverTrue, erased: $erased)', async (one) => {
    const { now, neverTrue, erased } = one;
    const env = await setup({}, {}, { notes: true });
    const gone = await row(env, 'Quorrabury, Norfolk', 'human', { relation: 'location' });
    await env.h.bus.call('memory:facts:supersede', env.ctx(), { ids: [gone], neverTrue, ownerUserId: ALICE });
    await aMoment();
    if (erased) await eraseForGood(env.h.bus, env.ctx(), await takenBack(env.h.bus, env.ctx()));
    await row(env, 'Denver', 'agent');

    const result = await swap(env, now, 'changed');
    expect(result).toEqual(neverTrue ? ASK_IF_RIGHT : ASK_AGAIN);
    expectNoText(env, result);
    expect(await shown(env)).toEqual(['Denver']);

    await nextMessage(env.h.bus, env.ctx());
    expect(await swap(env, now, 'changed')).toEqual(CORRECTED);
    expect(await shown(env)).toEqual([now]);
  });

  it.each([
    ['taking the detail off', 'Quorrabury', 'changed'],
    ['taking the detail off', 'Quorrabury', 'never-right'],
    ['another detail on', 'Quorrabury, England', 'changed'],
    ['another detail on', 'Quorrabury, England', 'never-right'],
  ] as const)('%s a memory needs no question: "%s", %s', async (_what, now, reason) => {
    const env = await setup();
    await row(env, 'Quorrabury, Norfolk', 'agent', { relation: 'location' });
    expect(await swap(env, now, reason)).toEqual(CORRECTED);
    const input = { about: 'user', relation: 'lives_in', value: now };
    expect(await env.h.bus.call(MEMORY_NOTE_TOOL_HOOK, env.ctx(), { input })).toEqual({ ok: true });
  });

  it('a yes to one thing is none to another with the same value', async () => {
    const env = await setup();
    const wrong = await row(env, 'peanuts', 'human', { relation: 'allergic to' });
    await env.h.bus.call('memory:facts:supersede', env.ctx(), { ids: [wrong], neverTrue: true, ownerUserId: ALICE });
    await env.h.forget({ ids: [await row(env, 'peanuts', 'human', { relation: 'likes' })] });
    await aMoment();
    const likes = await row(env, 'almonds', 'agent', { relation: 'likes' });
    const allergy = await row(env, 'pollen', 'agent', { relation: 'allergic to' });
    const fix = async (old: string, id: string) =>
      env.fix({ recallId: await search(env, old), id, value: 'peanuts', reason: 'changed' });
    expect(await fix('almonds', likes)).toEqual(ASK_AGAIN);
    await nextMessage(env.h.bus, env.ctx());
    expect(await fix('pollen', allergy)).toEqual(ASK_IF_RIGHT);
    expect(await fix('almonds', likes)).toEqual(CORRECTED);
  });

  // The label stays as it is, and memory shows it.
  it('but not for a name in the label of the memory it corrects, unless the new value adds to it', async () => {
    const env = await setup();
    for (const value of ['Rosa', 'Rosa Lee']) {
      await env.h.forget({ ids: [await row(env, value, 'human', { relation: 'partner' })] });
      await aMoment();
    }
    await row(env, 'tenth', 'agent', { relation: 'anniversary with Rosa' });
    expect(await swap(env, 'dinner with Lee', 'changed')).toEqual(ASK_AGAIN);
    expect(await swap(env, 'eleventh', 'never-right')).toEqual(CORRECTED);
    expect(await shown(env)).toEqual(['eleventh']);
  });

  it('but not when the memory it corrects says it already', async () => {
    const env = await setup();
    await env.h.forget({ ids: [await row(env, 'Acme', 'human', { relation: 'works at' })] });
    await aMoment();
    await row(env, 'Acme', 'agent', { relation: 'client' });
    expect(await swap(env, 'Acme Corp', 'changed')).toEqual(CORRECTED);
  });

  describe('never right, outside a slot', () => {
    it.each([false, true])('asks, and a yes counts (erased: %s)', async (erased) => {
      const env = await setup({}, {}, { notes: true });
      const wrong = await row(env, 'tea', 'agent', { relation: 'likes' });
      await env.h.bus.call('memory:facts:supersede', env.ctx(), { ids: [wrong], neverTrue: true, ownerUserId: ALICE });
      await aMoment();
      if (erased) await eraseForGood(env.h.bus, env.ctx(), await takenBack(env.h.bus, env.ctx()));
      await row(env, 'coffee', 'agent', { relation: 'likes' });
      expect(await swap(env, 'tea', 'changed')).toEqual(ASK_IF_RIGHT);
      expect(await shown(env)).toEqual(['coffee']);
      await nextMessage(env.h.bus, env.ctx());
      expect(await swap(env, 'tea', 'changed')).toEqual(CORRECTED);
      expect(await openRows(env)).toEqual(['tea: agent']);
    });

    // "It was never peanuts, it's tree nuts." The new value often has the old one in it.
    it.each([
      ['has weekly', 'Tennis on Mondays', 'Tennis on Thursdays'],
      ['has weekly', 'Tennis on Mondays', 'Tennis on Mondays at 6'],
      ['offsite budget', 'EUR 40,000', 'EUR 45,000'],
      ['allergic to', 'peanuts', 'tree nuts, not peanuts'],
    ])('but not about the correction itself: %s, "%s", then "%s"', async (relation, wrong, right) => {
      const env = await setup();
      const id = await row(env, wrong, 'agent', { relation });
      expect(await env.fix({ recallId: await search(env, wrong), id, value: right, reason: 'never-right' })).toEqual(CORRECTED);
      // Nor when the agent notes it as well, in the same breath.
      const input = { about: 'user', relation, value: right };
      expect(await env.h.bus.call(MEMORY_NOTE_TOOL_HOOK, env.ctx(), { input })).toEqual({ ok: true });
      expect(await shown(env)).toEqual([right]);

      // The wrong one alone is another matter, whatever is in use now.
      expect(await swap(env, wrong, 'changed')).toEqual(ASK_IF_RIGHT);
    });

    it.each([
      ['Tennis on Mondays', 'Tennis on Mondays at 6'],
      ['Tennis on Mondays and Fridays', 'Tennis on Mondays'],
    ])('nor to finish one that stopped halfway: "%s", then "%s"', async (wrong, right) => {
      const env = await setup();
      const id = await row(env, wrong, 'agent', { relation: 'has weekly' });
      const input = { recallId: await search(env, 'Tennis'), id, value: right, reason: 'never-right' };
      breakHooks(env, { 'memory:facts:record': {} });
      expect(await env.fix(input)).toMatchObject({ message: expect.stringMatching(/^PARTLY CHANGED: the old memory is gone/) });
      expect(await env.fix(input)).toEqual(CORRECTED);
    });
  });

  it('a value nobody forgot is corrected at once', async () => {
    const env = await seattleForgotten();
    expect(await swap(env, 'Boston', 'changed')).toEqual(CORRECTED);
  });
});

describe('what the agent is told', () => {
  it('a failure may be partial, and a value is only the value', () => {
    for (const { description } of [MEMORY_FORGET_DESCRIPTOR, MEMORY_FIX_DESCRIPTOR]) {
      expect(description).toContain(
        "Any result other than ok: true means it wasn't done, or only partly: its message says which.",
      );
      expect(description).not.toContain('means nothing was');
    }
    const { properties } = MEMORY_FIX_DESCRIPTOR.inputSchema as { properties: { value: { description: string } } };
    expect(properties.value.description).toBe(
      'Only the new value, written the way the old one is: Lisbon, not "offsite city: Lisbon".',
    );
  });
});

describe('refuses', () => {
  interface Case {
    label: string;
    agent?: MemoryHarnessOptions['agent'];
    /** Who searches, when it isn't the one who then asks. */
    searcher?: CtxOptions;
    asker?: CtxOptions;
    forget?: (ok: { recallId: string; ids: string[] }) => unknown;
    fix?: (ok: { recallId: string; id: string; value: string; reason: string }) => unknown;
    error: 'invalid-input' | 'forbidden';
    message?: string;
  }
  const message = 'only an owner of this agent can have its memory changed, by asking for it in a chat.';
  const cases: Case[] = [
    { label: 'a scheduled task', asker: { source: 'routine' }, error: 'forbidden', message },
    { label: 'an outsider', asker: { source: 'external' }, error: 'forbidden', message },
    { label: 'a turn it cannot place', asker: { source: 'unrecognized' }, error: 'forbidden', message },
    {
      label: "a shared agent's member who isn't an owner",
      agent: { shared: true },
      searcher: { userId: BOB },
      asker: { userId: BOB },
      error: 'forbidden',
      // It says who can, or the agent sends them to a workspace admin.
      message:
        'the person you are talking to is not an owner of this agent, and only its owners can have its memory ' +
        'changed. Tell them to ask an owner.',
    },
    { label: 'an id from another chat', searcher: { conversationId: 'conv-other' }, error: 'invalid-input' },
    {
      label: 'an id the search did not return',
      forget: (ok) => ({ ...ok, ids: [...ok.ids, 'made-up'] }),
      fix: (ok) => ({ ...ok, id: 'made-up' }),
      error: 'invalid-input',
    },
    {
      label: 'an unknown field',
      forget: (ok) => ({ ...ok, ownerUserId: BOB }),
      fix: (ok) => ({ ...ok, about: 'user' }),
      error: 'invalid-input',
    },
    { label: 'nothing at all', forget: () => null, fix: () => [], error: 'invalid-input' },
    {
      label: 'no recall id',
      forget: (ok) => ({ ids: ok.ids }),
      fix: (ok) => ({ ...ok, recallId: '' }),
      error: 'invalid-input',
    },
    {
      label: '41 ids',
      forget: (ok) => ({ ...ok, ids: Array.from({ length: 41 }, () => ok.ids[0]) }),
      error: 'invalid-input',
    },
    { label: 'no ids', forget: (ok) => ({ ...ok, ids: [] }), error: 'invalid-input' },
    { label: 'an empty value', fix: (ok) => ({ ...ok, value: ' ' }), error: 'invalid-input' },
    { label: 'another reason', fix: (ok) => ({ ...ok, reason: 'because' }), error: 'invalid-input' },
  ];
  const table = cases.flatMap((c) => [
    ...(c.fix === undefined || c.forget !== undefined ? [{ tool: 'forget' as const, ...c }] : []),
    ...(c.forget === undefined || c.fix !== undefined ? [{ tool: 'fix' as const, ...c }] : []),
  ]);

  it.each(table)('$tool: $label', async ({ tool, agent, searcher, asker, forget, fix, error, message }) => {
    const env = await setup(agent !== undefined ? { agent } : {});
    const id = await save(env, 'Porto');
    const recallId = await search(env, 'Porto', env.ctx(searcher));
    const before = await env.rows();
    const input =
      tool === 'forget'
        ? (forget ?? ((ok) => ok))({ recallId, ids: [id] })
        : (fix ?? ((ok) => ok))({ recallId, id, value: 'Lisbon', reason: 'never-right' });

    const result = await env[tool](input, env.ctx(asker));

    expect(result).toEqual({
      ok: false,
      error,
      message: message === undefined ? expect.stringMatching(/^NOT CHANGED: /) : `NOT CHANGED: ${message}`,
    });
    expectNoText(env, result, id, 'made-up');
    expect(await env.rows()).toEqual(before);
    expect(await readMemoryChanges(env.h.bus, env.ctx(asker), CONV)).toEqual([]);
  });

  it.each(['forget', 'fix'] as const)('%s: a memory that was replaced or forgotten since the search', async (tool) => {
    const env = await setup();
    const id = await save(env, 'Porto');
    const recallId = await search(env, 'Porto');
    const ask = () =>
      env[tool](
        tool === 'forget' ? { recallId, ids: [id] } : { recallId, id, value: 'Madrid', reason: 'never-right' },
      );
    const lisbon = await save(env, 'Lisbon');
    expect(await ask()).toEqual(ALREADY_CLOSED);

    await env.h.forget({ ids: [lisbon] });
    expect(isOpen((await env.rows()).get('Porto'))).toBe(true);
    await env.h.forget({ ids: [id] });
    expect(await ask()).toEqual(ALREADY_CLOSED);
    expect(await readMemoryChanges(env.h.bus, env.ctx(), CONV)).toEqual([]);
  });

  it('forget: a memory that was replaced while it was being forgotten', async () => {
    const env = await setup();
    const id = await save(env, 'Porto');
    const recallId = await search(env, 'Porto');
    const real = env.h.bus.call.bind(env.h.bus);
    vi.spyOn(env.h.bus, 'call').mockImplementation(async (hook, c, input) => {
      if (hook === 'memory:forget') await save(env, 'Lisbon');
      return real(hook, c, input);
    });

    expect(await env.forget({ recallId, ids: [id] })).toEqual(ALREADY_CLOSED);
    expect(await shown(env)).toEqual(['Lisbon']);
    // Nor is it on the list of what this chat changed.
    expect(await readMemoryChanges(env.h.bus, env.ctx(), CONV)).toEqual([]);
  });

  it.each(['forget', 'fix'] as const)('%s: no record, no change', async (tool) => {
    const env = await setup();
    const id = await save(env, 'Porto');
    const recallId = await search(env, 'Porto');
    env.failWrites();

    const result = await env[tool](
      tool === 'forget' ? { recallId, ids: [id] } : { recallId, id, value: 'Lisbon', reason: 'never-right' },
    );

    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/^NOT CHANGED: /) });
    expectNoText(env, result, id);
    expect(isOpen((await env.rows()).get('Porto'))).toBe(true);
    expect((await env.rows()).size).toBe(1);
  });
});

describe('who may change it', () => {
  it.each([
    ['the owner of a shared agent', { shared: true }, ALICE],
    ['a co-owner of a shared agent', { shared: true, coOwners: [BOB] }, BOB],
    ["a team agent's member", { visibility: 'team' }, BOB],
  ] as const)('%s', async (_label, agent, userId) => {
    const env = await setup({ agent });
    const id = await save(env, 'Porto', 'office', 'acme');
    const own = env.ctx({ userId });

    expect(
      await env.fix({ recallId: await search(env, 'Porto', own), id, value: 'Lisbon', reason: 'changed' }, own),
    ).toMatchObject({ ok: true });
    const lisbon = (await env.rows()).get('Lisbon')!.id;
    expect(await env.forget({ recallId: await search(env, 'Lisbon', own), ids: [lisbon] }, own)).toMatchObject({ ok: true });
    expect((await env.changes(own)).map((c) => c.kind)).toEqual(['fixed', 'forgot']);
  });
});
