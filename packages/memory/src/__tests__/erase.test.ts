import { mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AgentContext, LlmCallInput } from '@ax/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MEMORY_FORGET_TOOL_HOOK } from '../change-tools.js';
import { forgottenHere, readMemoryChanges, recordMemoryChange } from '../changes.js';
import { eraseForgotten, KEEP_FORGOTTEN_DAYS, type EraseReport } from '../erase.js';
import { buildFactsExport } from '../export-render.js';
import { createMemoryExporter, MEMORY_EXPORT_FLUSH_HOOK } from '../exporter.js';
import { volumeAgentKey } from '../export-volume.js';
import { scanFacts } from '../facts-scan.js';
import { readNotes } from '../forgotten-notes.js';
import { MEMORY_NOTE_TOOL_HOOK } from '../note-tool.js';
import { changePagesDoc, readPagesDoc, type PagesDoc } from '../pages-doc.js';
import { recordRecallReceipt } from '../recall-receipts.js';
import { MEMORY_RECALL_TOOL_HOOK } from '../recall-tool.js';
import type { MemoryForgetThingOutput, MemoryPagesOutput, MemoryStatement } from '../types.js';
import {
  ALICE,
  aMoment,
  capturingLogger,
  engineRecord,
  eventsNamed,
  fixWithReason,
  makeMemoryHarness,
  nextMessage,
  undoOf,
  type MemoryHarness,
  type MemoryHarnessOptions,
} from './harness.js';
import type { MemoryPluginConfig } from '../plugin.js';
import { eraseForGood, registerNoteStorage, type NoteStore } from './notes-harness.js';
import { pagesModel, type Asked, type Placed } from './pages-model.js';

/**
 * The daily sweep that erases forgotten memories for good. Over the REAL sqlite
 * engine; storage and the envelope hooks are in memory. All data is made up.
 */

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2026-06-01T12:00:00.000Z');
const day = (n: number): Date => new Date(T0 + n * DAY);
/** Move the clock the engine and the plugin stamp with. */
const today = (n: number): void => {
  vi.setSystemTime(day(n));
};

const AGENT = 'agent-1';
const OTHER = 'agent-2';
const CONV = 'conv-erase';
const ALL = { sharedOnly: false };

let harness: MemoryHarness | undefined;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  today(0);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await harness?.teardown();
  harness = undefined;
  vi.useRealTimers();
});

interface Env {
  h: MemoryHarness;
  store: NoteStore;
  agentIds: string[];
  ctx: (agentId?: string, conversationId?: string) => AgentContext;
  sweep: (atDay: number) => Promise<EraseReport>;
  /** Save a memory, as the person. */
  save: (value: string, agentId?: string, relation?: string) => Promise<string>;
  forget: (ids: string[], agentId?: string) => Promise<void>;
  unforget: (ids: string[], agentId?: string) => Promise<string[]>;
  /** Put these rows in a "memories used" receipt and in a "Forgot" line. */
  snapshot: (ids: string[], agentId?: string, conversationId?: string) => Promise<void>;
  rows: (agentId?: string) => Promise<Array<{ id: string; value: string; until?: string }>>;
  values: (agentId?: string) => Promise<string[]>;
  notes: (agentId?: string) => number;
  /** Every stored byte: the facts database's files and every key-value row. */
  everything: () => Promise<string>;
}

async function setup(
  opts: MemoryHarnessOptions & { firstSweep?: false; listIds?: false; config?: MemoryPluginConfig } = {},
): Promise<Env> {
  const h = await makeMemoryHarness(opts.config ?? {}, opts);
  harness = h;
  const store = registerNoteStorage(h.bus);
  const agentIds = [AGENT];
  if (opts.listIds !== false) {
    h.bus.registerService('agents:list-ids', 'test-agent-list', async () => ({ agentIds: [...agentIds] }));
  }
  const ctx: Env['ctx'] = (agentId = AGENT, conversationId = CONV) => h.ctx({ agentId, conversationId });
  // The sweep's way to the files, as the plugin hands it its own exporter.
  const exports = opts.config?.exports;
  const files = exports === undefined ? undefined : createMemoryExporter(h.bus, exports);
  const env: Env = {
    h,
    store,
    agentIds,
    ctx,
    sweep: (atDay) =>
      eraseForgotten(h.bus, {
        now: () => day(atDay),
        logger: capturingLogger(h.logs),
        ...(files === undefined ? {} : { files }),
      }),
    save: async (value, agentId, relation = 'favourite_bakery') =>
      (await h.remember({ about: 'user', relation, value }, ctx(agentId))).id,
    forget: async (ids, agentId) => {
      await h.forget({ ids }, ctx(agentId));
    },
    unforget: async (ids, agentId) => (await h.unforget({ ids }, ctx(agentId))).restored,
    snapshot: async (ids, agentId, conversationId) => {
      const at = new Date().toISOString();
      const c = ctx(agentId, conversationId);
      const statements = (await scanFacts(h.bus, c, {}))
        .filter((row) => ids.includes(row.id))
        .map((row) => ({ id: row.id, about: row.about, relation: row.relation, value: row.value, when: row.when }));
      await recordRecallReceipt(h.bus, c, statements as MemoryStatement[], at);
      for (const statement of statements) {
        await recordMemoryChange(h.bus, c, { id: `change-${statement.id}`, at, kind: 'forgot', before: [statement] });
      }
    },
    rows: async (agentId) => scanFacts(h.bus, ctx(agentId), {}),
    values: async (agentId) => (await env.rows(agentId)).map((row) => row.value).sort(),
    notes: (agentId = AGENT) =>
      [...store.values.keys()].filter((key) => key.startsWith(`memory:forgotten:${agentId}:`)).length,
    everything: async () => {
      const dir = dirname(h.databasePath);
      const files = await Promise.all((await readdir(dir)).map((name) => readFile(join(dir, name))));
      return [...files, ...[...store.values.values()].map((v) => Buffer.from(v))]
        .map((bytes) => bytes.toString('latin1'))
        .join('\n')
        .toLowerCase();
    },
  };
  if (opts.firstSweep !== false) await env.sweep(0);
  return env;
}

/** Throw on the `times` calls of `hook` that `when` matches; `after` throws once the call was made. */
function breakCall(
  h: MemoryHarness,
  hook: string,
  opts: { when?: (input: unknown, ctx: AgentContext) => boolean; after?: boolean; times?: number } = {},
): { hit: () => number } {
  const real = h.bus.call.bind(h.bus);
  let hits = 0;
  vi.spyOn(h.bus, 'call').mockImplementation(async (name, ctx, input) => {
    if (name === hook && (opts.when?.(input, ctx) ?? true) && hits < (opts.times ?? 1)) {
      hits += 1;
      if (opts.after) await real(name, ctx, input);
      throw new Error('broke with Quillfern in its message');
    }
    return real(name, ctx, input);
  });
  return { hit: () => hits };
}

/** Run `work` just before the first call of `hook`. */
function duringCall(h: MemoryHarness, hook: string, work: () => Promise<unknown>): { ran: () => boolean } {
  const real = h.bus.call.bind(h.bus);
  let ran = false;
  vi.spyOn(h.bus, 'call').mockImplementation(async (name, ctx, input) => {
    if (name === hook && !ran) {
      ran = true;
      await work();
    }
    return real(name, ctx, input);
  });
  return { ran: () => ran };
}

const keyStartsWith = (prefix: string) => (input: unknown): boolean =>
  String((input as { key?: string; prefix?: string }).key ?? (input as { prefix?: string }).prefix).startsWith(prefix);

/** All that the /memory files say. */
async function filesOf(env: Env): Promise<string> {
  const files = buildFactsExport(await scanFacts(env.h.bus, env.ctx(), {}), { userId: ALICE, visibility: 'personal' });
  return [...files.values()].join('\n');
}

/** Whether they have this value as one of the past, with the day it ended. */
async function isPastLine(env: Env, value: string): Promise<boolean> {
  return (await filesOf(env)).includes(`· ${value} (until`);
}

/** The pass after a chat, with a model that answers this memory again. */
function relearns(value: string, predicate = 'favourite_bakery'): MemoryHarnessOptions['llm'] {
  return () => ({
    text: JSON.stringify({
      facts: [
        {
          network: 'world',
          subject: 'user',
          predicate,
          object: value,
          validStart: new Date().toISOString(),
          invalidatesPrevious: false,
        },
      ],
    }),
    stopReason: 'end_turn' as const,
    usage: { inputTokens: 1, outputTokens: 1 },
  });
}

async function pass(env: Env, value: string): Promise<void> {
  await env.h.bus.fire('chat:end', env.h.ctx({ conversationId: 'conv-later' }), {
    outcome: { kind: 'complete', messages: [{ role: 'user', content: `My favourite bakery is ${value}.` }] },
  });
  await env.h.settleObserver();
}

/** What it says ("about | relation | value"), and the name that the model gives its thing. */
type Learned = [says: string, thing: string, page?: 'private'];

interface PagesEnv extends Env {
  learn: (...memories: Learned[]) => Promise<string[]>;
  /** The model's table, by value. */
  table: Record<string, Placed>;
  /** What the model says instead of the table's answer. */
  model: { say?: ((asked: Asked) => string | undefined | Promise<string | undefined>) | undefined };
  page: (agentId?: string) => Promise<MemoryPagesOutput>;
  /** Looks at the page until nothing is sorted any more. */
  sorted: (agentId?: string) => Promise<MemoryPagesOutput>;
  forgetValue: (value: string) => Promise<string>;
  forgetThing: (name: string) => Promise<string[]>;
  doc: (agentId?: string) => Promise<PagesDoc | undefined>;
}

/** An agent whose Memory pages are written from these. A pass can follow another at once. */
async function withPages(memories: readonly Learned[], agentIds: readonly string[] = [AGENT]): Promise<PagesEnv> {
  const table: Record<string, Placed> = {};
  const model: PagesEnv['model'] = {};
  const env = await setup({
    config: { pages: { restMs: 1 } },
    anthropic: pagesModel(table, (asked) => model.say?.(asked)),
  });
  let minutes = 0;
  const learnFor = async (agentId: string, learned: readonly Learned[]): Promise<string[]> => {
    const statements = learned.map(([says, thing, page = 'Customers and partners']) => {
      const [about, relation, value] = says.split(' | ') as [string, string, string];
      table[value] = { page, thing };
      const when = new Date(Date.now() - DAY + (minutes += 1) * 60_000).toISOString();
      return { about, relation, value, when, ownerUserId: ALICE };
    });
    return (await engineRecord(env.h.bus, env.ctx(agentId), statements)).records.map(({ id }) => id);
  };
  const page: PagesEnv['page'] = (agentId) =>
    env.h.bus.call<Record<string, never>, MemoryPagesOutput>('memory:pages', env.ctx(agentId), {});
  const sorted: PagesEnv['sorted'] = async (agentId) => {
    for (;;) {
      const now = await page(agentId);
      if (now.sorting !== 'working') return now;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  for (const agentId of agentIds) {
    await learnFor(agentId, memories);
    await sorted(agentId);
  }
  return Object.assign(env, {
    learn: (...learned: Learned[]) => learnFor(AGENT, learned),
    table,
    model,
    page,
    sorted,
    forgetValue: async (value: string) => {
      const { id } = (await env.rows()).find((row) => row.value === value && row.until === undefined)!;
      await env.forget([id]);
      return id;
    },
    forgetThing: async (name: string) => {
      const { id: thing } = (await page()).topics.flatMap(({ things }) => things).find((one) => one.name === name)!;
      return (await env.h.bus.call<unknown, MemoryForgetThingOutput>('memory:forget-thing', env.ctx(), { thing })).ids;
    },
    doc: (agentId = AGENT) => readPagesDoc(env.h.bus, env.ctx(agentId), agentId),
  });
}

/** What each thing says: its sentences, a memory shown as it is in brackets, and "more" behind a plus. */
const says = ({ topics }: MemoryPagesOutput): Record<string, string[]> =>
  Object.fromEntries(
    topics.flatMap(({ things }) =>
      things.map(({ name, sentences, more }) => [
        name,
        [...sentences.map(({ text, memories }) => text ?? `(${memories.map(({ value }) => value).join()})`), ...more.map(({ value }) => `+ ${value}`)],
      ]),
    ),
  );

/**
 * Run `work` at the nth call that a pass (`memory-pages`) or a sweep (`memory-erase`)
 * makes, to its end if it can: some of it may have to wait for the one it came
 * into. Answers whether there was such a call, once `work` is over.
 */
function atCall(h: MemoryHarness, session: string, nth: number, work: () => Promise<unknown>): () => Promise<boolean> {
  const real = h.bus.call.bind(h.bus);
  let calls = 0;
  let working: Promise<unknown> | undefined;
  vi.spyOn(h.bus, 'call').mockImplementation(async (name, ctx, input) => {
    if (ctx.sessionId === session && (calls += 1) === nth) {
      working = work();
      await Promise.race([working, new Promise((resolve) => setTimeout(resolve, 25))]);
    }
    return real(name, ctx, input);
  });
  return async () => {
    await working;
    return working !== undefined;
  };
}

describe('eraseForgotten', () => {
  it('keeps forgotten memories for 30 days', () => {
    expect(KEEP_FORGOTTEN_DAYS).toBe(30);
  });

  it('erases what was forgotten 31 days ago and leaves what was forgotten 29 days ago', async () => {
    const env = await setup();
    const old = await env.save('Quillfern');
    const recent = await env.save('Marrowgate', AGENT, 'favourite_cafe');
    await env.snapshot([old, recent]);
    await env.forget([old]);
    today(2);
    await env.forget([recent]);
    expect(await env.everything()).toContain('quillfern');

    expect(await env.sweep(31)).toEqual({ agents: 1, erased: 1, failed: 0 });

    expect(await env.values()).toEqual(['Marrowgate']);
    const receipts = await env.h.bus.call<unknown, { receipts: Array<{ statements: Array<{ id: string }> }> }>(
      'memory:recall-receipts',
      env.ctx(),
      { conversationId: CONV },
    );
    expect(receipts.receipts.flatMap((r) => r.statements.map((s) => s.id))).toEqual([recent]);
    const changes = await readMemoryChanges(env.h.bus, env.ctx(), CONV);
    expect(changes.map((change) => change.before.map((s) => s.id))).toEqual([[recent]]);
    const everything = await env.everything();
    expect(everything).not.toContain('quillfern');
    expect(everything).toContain('marrowgate');
    expect(env.notes()).toBe(1);
    expect(eventsNamed(env.h.logs, 'memory_forgotten_erased').map((e) => [e.level, e.bindings])).toEqual([
      ['info', { agentId: AGENT, erased: 1, notes: 1, waiting: 0 }],
    ]);
    expect(eventsNamed(env.h.logs, 'memory_erase_sweep').at(-1)?.bindings).toEqual({ agents: 1, erased: 1, failed: 0 });
    expect(JSON.stringify(env.h.logs).toLowerCase()).not.toContain('quillfern');
  });

  it('gives older ones 30 days from the first sweep', async () => {
    today(-365);
    const env = await setup({ firstSweep: false });
    const id = await env.save('Quillfern');
    await env.forget([id]);
    today(0);
    for (const at of [0, 29]) expect((await env.sweep(at)).erased).toBe(0);
    expect(await env.values()).toEqual(['Quillfern']);
    expect((await env.sweep(31)).erased).toBe(1);
    expect(await env.values()).toEqual([]);
  });

  it('Undo still works on day 29, and does nothing once it is erased', async () => {
    const env = await setup();
    const id = await env.save('Quillfern');
    await env.forget([id]);
    await env.sweep(29);
    expect(await env.unforget([id])).toEqual([id]);
    today(29);
    await env.forget([id]);
    expect((await env.sweep(60)).erased).toBe(1);
    expect(await env.unforget([id])).toEqual([]);
    expect(await env.values()).toEqual([]);
  });

  it('takes the older copies along', async () => {
    const env = await setup();
    const fact = { about: `user:${ALICE}`, relation: 'lives_in', slot: 'lives_in', ownerUserId: ALICE };
    for (const [value, when] of [
      ['Quillfern', '2026-01-01T00:00:00Z'],
      ['Marrowgate', '2026-02-01T00:00:00Z'],
      ['Quillfern, North End', '2026-03-01T00:00:00Z'],
    ]) {
      await engineRecord(env.h.bus, env.ctx(), [{ ...fact, value: value!, when: when! }]);
    }
    const open = (await env.rows()).find((row) => row.until === undefined)!;
    await env.forget([open.id]);

    expect((await env.sweep(31)).erased).toBe(2);

    expect(await env.values()).toEqual(['Marrowgate']);
    // A note for the forgotten one only, not for the copy that was replaced.
    expect(env.notes()).toBe(1);
  });

  it('keeps a note of a never-right copy that goes along', async () => {
    const env = await setup();
    const first = await env.save('Quillfern');
    await env.h.bus.call('memory:facts:supersede', env.ctx(), { ids: [first], neverTrue: true });
    const second = await env.save('Quillfern');
    await env.forget([second]);

    expect((await env.sweep(31)).erased).toBe(2);

    expect(env.notes()).toBe(2);
  });

  it.each([
    ['the key', 'credentials:envelope-encrypt', {}],
    ['a note', 'storage:set', { when: keyStartsWith('memory:forgotten:') }],
  ] as const)('touches no snapshot when %s cannot be written', async (_what, hook, opts) => {
    const env = await setup();
    const id = await env.save('Quillfern');
    await env.snapshot([id]);
    await env.forget([id]);
    const snapshots = (): unknown[] =>
      [...env.store.values].filter(([key]) => /^memory:(recall-receipts|changes):/.test(key));
    const before = snapshots();
    expect(before).toHaveLength(2);
    breakCall(env.h, hook, opts);

    await env.sweep(31);

    expect(snapshots()).toEqual(before);
    expect(await env.values()).toEqual(['Quillfern']);
  });

  it('leaves the one saved again on purpose', async () => {
    const env = await setup();
    const old = await env.save('Quillfern');
    await env.forget([old]);
    today(1);
    const again = await env.save('Quillfern');

    expect((await env.sweep(40)).erased).toBe(1);

    expect((await env.rows()).map((row) => [row.id, row.until])).toEqual([[again, undefined]]);
  });

  // The person was told that one is another memory, and never asked for it to go.
  describe.each(['changed', 'never-right'] as const)('leaves one that Forget had left, fixed on day 30 (%s)', (reason) => {
    it.each([
      ['peanuts', 'peanuts, shellfish', 'peanuts, shellfish, eggs'],
      ['Emma, Liam', 'Emma', 'Emma, Noah'],
    ])('"%s" is forgotten and "%s" is not', async (forgotten, kept, fixed) => {
      const env = await setup();
      const about = { about: 'user', relation: 'allergic_to' };
      const first = await env.save(forgotten, AGENT, about.relation);
      const left = await env.save(kept, AGENT, about.relation);
      await env.forget([first]);
      today(30);
      const { undo } = await fixWithReason(env.h, { id: left, ...about, value: fixed, reason }, env.ctx());
      // As after any other Fix: what changed is a line with its end, what was never right is no line.
      const line = () => isPastLine(env, kept);
      expect(await line()).toBe(reason === 'changed');

      today(31);
      expect((await env.sweep(31)).erased).toBe(1);

      const { statements } = await env.h.recall({ about: 'user', activeOnly: false }, env.ctx());
      expect(statements.map((s) => s.value).sort()).toEqual([kept, fixed].sort());
      expect(await line()).toBe(reason === 'changed');
      expect(await env.h.uncorrect(undo, env.ctx())).toEqual({ undone: true });
      const open = (await env.rows()).filter((row) => row.until === undefined);
      expect(open.map((row) => [row.id, row.value])).toEqual([[left, kept]]);

      // Forgotten itself, it goes when its own 30 days are over.
      today(35);
      await env.forget([left]);
      await env.sweep(64);
      expect(await env.values()).toEqual([kept]);
      await env.sweep(66);
      expect(await env.values()).toEqual([]);
    });
  });

  // Undoing a Fix takes the Fix's own row back, which looks like a Forget. Nobody forgot anything here.
  it.each([
    ['lives_in', 'Seattle, Washington', 'Seattle', 'Boston'],
    ['birthday', 'March 5, 1980', 'March 5', 'March 6, 1980'],
  ])('leaves what an undone Fix gave back, fixed again on day 31 (%s)', async (relation, value, tried, later) => {
    const env = await setup();
    const id = await env.save(value, AGENT, relation);
    const fix = (to: string) => env.h.correct({ ids: [id], value: to }, env.ctx());
    today(1);
    const undone = await fix(tried);
    today(1.1);
    await env.h.uncorrect(undoOf(undone), env.ctx());
    today(31);
    const fixed = await fix(later);
    expect(await isPastLine(env, value)).toBe(true);

    expect((await env.sweep(31.5)).erased).toBe(1);

    expect(await env.values()).toEqual([value, later].sort());
    expect(await isPastLine(env, value)).toBe(true);
    expect(await env.h.uncorrect(undoOf(fixed), env.ctx())).toEqual({ undone: true });
    expect((await env.rows()).filter((row) => row.until === undefined).map((row) => row.id)).toEqual([id]);
  });

  it('nor when that Fix was the second one, and both were undone', async () => {
    const env = await setup();
    const relation = 'lives_in';
    const fix = (id: string, value: string) => env.h.correct({ ids: [id], value }, env.ctx());
    const id = await env.save('Seattle, Washington', AGENT, relation);
    today(1);
    const first = await fix(id, 'Boston');
    today(1.1);
    const second = await fix(first.saved[0]!.id, 'Seattle');
    today(1.2);
    // Boston still ends the first one at this point, and a moment later it doesn't.
    await env.h.uncorrect(undoOf(second), env.ctx());
    today(1.3);
    await env.h.uncorrect(undoOf(first), env.ctx());
    today(31.5);
    const third = await fix(id, 'Denver');
    expect(await isPastLine(env, 'Seattle, Washington')).toBe(true);

    expect((await env.sweep(31.6)).erased).toBe(2);

    expect(await env.values()).toEqual(['Denver', 'Seattle, Washington']);
    expect(await env.h.uncorrect(undoOf(third), env.ctx())).toEqual({ undone: true });
    expect((await env.rows()).filter((row) => row.until === undefined).map((row) => row.id)).toEqual([id]);
  });

  it('a Fix whose old memory is erased can no longer be undone, and what it saved stays', async () => {
    const env = await setup();
    const relation = 'allergic_to';
    const fix = (id: string, value: string) => env.h.correct({ ids: [id], value }, env.ctx());
    const first = await fix(await env.save('peanuts', AGENT, relation), 'eggs');
    today(1);
    const milk = await env.save('milk', AGENT, relation);
    // Undone, it looks like a Forget of "peanuts".
    await env.h.uncorrect(undoOf(await fix(milk, 'peanuts')), env.ctx());
    expect((await env.sweep(32)).erased).toBe(2);

    // From a page that was opened before the sweep.
    expect(await env.h.uncorrect(undoOf(first), env.ctx())).toEqual({ undone: false });

    const inUse = (await env.rows()).filter((row) => row.until === undefined);
    expect(inUse.map((row) => row.value).sort()).toEqual(['eggs', 'milk']);
  });

  it('of two that one correction replaced, one is erased: Undo brings back the other', async () => {
    const env = await setup();
    const relation = 'allergic_to';
    const peanuts = await env.save('peanuts', AGENT, relation);
    const milk = await env.save('milk', AGENT, relation);
    today(1);
    const fixed = await env.h.correct({ ids: [peanuts, milk], value: 'eggs' }, env.ctx());
    today(2);
    // Said again and forgotten, "peanuts" takes the one that was replaced along.
    await env.forget([await env.save('peanuts', AGENT, relation)]);
    expect((await env.sweep(33)).erased).toBe(2);

    expect(await env.h.uncorrect(undoOf(fixed), env.ctx())).toEqual({ undone: true });

    const inUse = (await env.rows()).filter((row) => row.until === undefined);
    expect(inUse.map((row) => row.id)).toEqual([milk]);
  });

  // The new one is in the slot, and closed the one without a slot as well.
  it('a memory that replaced one in a slot and one without is forgotten: what is in use stays', async () => {
    const env = await setup();
    const home = await env.save('Quillfern', AGENT, 'lives_in');
    const loose = await env.save('Quillfern', AGENT, 'has_house_in');
    const other = await env.save('Quillfern, North End', AGENT, 'has_house_in');
    const role = await env.save('baker', AGENT, 'role');
    today(1);
    const { saved } = await env.h.correct({ ids: [home, loose, role], value: 'Marrowgate' }, env.ctx());
    expect(saved.map((one) => one.replaced)).toEqual([[home, loose], [role]]);
    today(2);
    // As after any Forget in a slot, the one before it is in use again.
    await env.forget([saved[0]!.id]);
    const inUse = async () => (await env.rows()).filter((row) => row.until === undefined).map((row) => row.id).sort();
    const left = [home, other, saved[1]!.id].sort();
    expect(await inUse()).toEqual(left);

    expect((await env.sweep(33)).erased).toBe(1);

    expect(await inUse()).toEqual(left);
    // Nobody forgot these: they were replaced.
    expect((await env.rows()).map((row) => row.id).sort()).toEqual([...left, loose, role].sort());
  });

  it('nor does an undone Fix take the same value from another memory', async () => {
    const env = await setup();
    const relation = 'allergic_to';
    const peanuts = await env.save('peanuts', AGENT, relation);
    const eggs = await env.save('eggs', AGENT, relation);
    today(1);
    const undone = await env.h.correct({ ids: [eggs], value: 'peanuts' }, env.ctx());
    today(1.1);
    await env.h.uncorrect(undoOf(undone), env.ctx());
    today(31);
    const fixed = await env.h.correct({ ids: [peanuts], value: 'cashews' }, env.ctx());
    expect(await isPastLine(env, 'peanuts')).toBe(true);

    expect((await env.sweep(31.5)).erased).toBe(1);

    expect(await env.values()).toEqual(['cashews', 'eggs', 'peanuts']);
    expect(await env.h.uncorrect(undoOf(fixed), env.ctx())).toEqual({ undone: true });
    const open = (await env.rows()).filter((row) => row.until === undefined);
    expect(open.map((row) => row.id).sort()).toEqual([peanuts, eggs].sort());
  });

  it.each(['changed', 'never-right'] as const)('a copy that went along takes no copy of its own (%s)', async (reason) => {
    const env = await setup();
    const relation = 'lives_in';
    const oregon = await env.save('Portland, Oregon', AGENT, relation);
    today(0.1);
    await env.save('Portland', AGENT, relation);
    today(0.2);
    const maine = await env.save('Portland, Maine', AGENT, relation);
    today(1);
    // "Portland" goes with it, and "Portland, Oregon" is in use again.
    await env.forget([maine]);
    expect((await env.rows()).filter((row) => row.until === undefined).map((row) => row.id)).toEqual([oregon]);
    today(30);
    const { undo } = await fixWithReason(env.h, { id: oregon, relation, value: 'Boston', reason }, env.ctx());
    expect(await isPastLine(env, 'Portland, Oregon')).toBe(reason === 'changed');

    expect((await env.sweep(31.5)).erased).toBe(2);

    expect(await env.values()).toEqual(['Boston', 'Portland, Oregon']);
    expect(await env.h.uncorrect(undo, env.ctx())).toEqual({ undone: true });
    expect((await env.rows()).filter((row) => row.until === undefined).map((row) => row.id)).toEqual([oregon]);
  });

  // What ended it was marked never right later, and then the store has a newer row end it.
  it.each(['Seattle', 'Seattle, Washington'])('takes "%s", over before the Forget of "Seattle", whatever ends it now', async (value) => {
    const env = await setup();
    const relation = 'lives_in';
    const first = await env.save(value, AGENT, relation);
    today(1);
    const boston = await env.save('Boston', AGENT, relation);
    today(2);
    const last = await env.save('Seattle', AGENT, relation);
    today(3);
    await env.forget([last]);
    today(4);
    const denver = await fixWithReason(env.h, { id: boston, relation, value: 'Denver', reason: 'never-right' }, env.ctx());
    expect((await env.rows()).find((row) => row.id === first)).toMatchObject({ closedBy: denver.id });
    expect(await isPastLine(env, value)).toBe(false);

    expect((await env.sweep(34)).erased).toBe(2);

    expect(await env.values()).toEqual(['Boston', 'Denver']);
    expect(await isPastLine(env, value)).toBe(false);
  });

  it('nor does one come back when what ended it is forgotten too, and a chat had learned a newer one', async () => {
    const env = await setup();
    const relation = 'lives_in';
    const learn = (value: string) =>
      engineRecord(env.h.bus, env.ctx(), [
        { about: `user:${ALICE}`, relation, slot: relation, value, ownerUserId: ALICE, when: new Date().toISOString(), provenance: 'extracted' },
      ]);
    await learn('Seattle');
    today(1);
    const boston = await env.save('Boston', AGENT, relation);
    today(2);
    const last = await env.save('Seattle', AGENT, relation);
    today(3);
    await env.forget([last]);
    today(4);
    await learn('Denver');
    today(5);
    await env.forget([boston]);
    expect(await isPastLine(env, 'Seattle')).toBe(false);

    expect((await env.sweep(34)).erased).toBe(2);
    expect(await env.values()).toEqual(['Boston', 'Denver']);
  });

  // As a chat pass saves them: the same moment, date and rank.
  it.each([false, true])('of two learned at once, one was never right, and had replaced a copy (its correction forgotten too: %s)', async (isForgottenToo) => {
    const env = await setup();
    const relation = 'lives_in';
    const learned = { about: `user:${ALICE}`, relation, slot: relation, ownerUserId: ALICE, when: day(0).toISOString() };
    const pass = ['Seattle', 'Boston'].map((value) => ({ ...learned, value, provenance: 'extracted' as const }));
    const [seattle, boston] = (await engineRecord(env.h.bus, env.ctx(), pass)).records.map((row) => row.id);
    today(2);
    const last = await env.save('Seattle', AGENT, relation);
    today(3);
    await env.forget([last]);
    today(4);
    const denver = await fixWithReason(env.h, { id: boston!, relation, value: 'Denver', reason: 'never-right' }, env.ctx());
    expect((await env.rows()).find((row) => row.id === seattle)).toMatchObject({ closedBy: denver.id });
    expect(await filesOf(env)).not.toContain('Seattle');
    today(5);
    if (isForgottenToo) await env.forget([denver.id]);
    const inUse = (await env.rows()).filter((row) => row.until === undefined);
    expect(inUse.map((row) => row.value)).toEqual(isForgottenToo ? [] : ['Denver']);

    await env.sweep(35);
    expect(await env.values()).toEqual(isForgottenToo ? ['Boston'] : ['Boston', 'Denver']);
    expect(await filesOf(env)).not.toContain('Seattle');
  });

  it('one that comes back by a later Forget is forgotten with it, and goes on its own time', async () => {
    const env = await setup();
    const relation = 'lives_in';
    const first = await env.save('Seattle', AGENT, relation);
    today(1);
    const boston = await env.save('Boston', AGENT, relation);
    today(2);
    const last = await env.save('Seattle', AGENT, relation);
    today(3);
    await env.forget([last]);
    today(10);
    await env.forget([boston]);
    const closed = (await env.rows()).find((row) => row.id === first);
    expect(closed).toMatchObject({ until: day(10).toISOString() });
    expect(closed).not.toHaveProperty('closedBy');

    expect((await env.sweep(34)).erased).toBe(1);
    expect((await env.rows()).map((row) => row.id).sort()).toEqual([first, boston].sort());
    expect((await env.sweep(41)).erased).toBe(2);
    expect(await env.values()).toEqual([]);
  });

  it.each([
    ['depression, since 2024', 'depression'],
    ['depression', 'depression, since 2024'],
  ])('takes the earlier wording of what was forgotten: "%s", then "%s"', async (before, now) => {
    const env = await setup();
    const relation = 'being_treated_for';
    const id = await env.save(before, AGENT, relation);
    const { saved } = await env.h.correct({ ids: [id], value: now }, env.ctx());
    today(1);
    await env.forget([saved[0]!.id]);

    expect((await env.sweep(32)).erased).toBe(2);

    expect(await env.values()).toEqual([]);
  });

  it('goes by the slot of the row, as the Forget does, not by that of the forgotten one', async () => {
    const env = await setup();
    const fact = { about: `user:${ALICE}`, relation: 'lives_in', ownerUserId: ALICE, when: '2026-01-01T00:00:00Z' };
    const { records } = await engineRecord(env.h.bus, env.ctx(), [
      { ...fact, value: 'Quillfern', slot: 'lives_in' },
      { ...fact, value: 'Quillfern, North End' },
    ]);
    const [forgotten, left] = records.map((record) => record.id) as [string, string];
    await env.forget([forgotten]);
    expect((await env.rows()).find((row) => row.id === left)?.until).toBeUndefined();
    today(30);
    await env.h.correct({ ids: [left], value: 'Marrowgate' }, env.ctx());

    expect((await env.sweep(31)).erased).toBe(1);

    expect(await env.values()).toEqual(['Marrowgate', 'Quillfern, North End']);
  });

  it('leaves one that Forget had left, when what replaced it since is erased first', async () => {
    const env = await setup();
    const fact = { about: `user:${ALICE}`, relation: 'lives_in', ownerUserId: ALICE, when: '2026-01-01T00:00:00Z' };
    const home = { ...fact, slot: 'lives_in' };
    const record = async (one: Parameters<typeof engineRecord>[2][number]): Promise<string> =>
      (await engineRecord(env.h.bus, env.ctx(), [one])).records[0]!.id;
    const wrong = await record({ ...home, value: 'Quillfern' });
    await env.h.bus.call('memory:facts:supersede', env.ctx(), { ids: [wrong], neverTrue: true });
    const forgotten = await record({ ...home, value: 'Quillfern', provenance: 'human' });
    const left = await record({ ...fact, value: 'Quillfern, North End' });
    await env.forget([forgotten]);
    expect((await env.rows()).find((row) => row.id === left)?.until).toBeUndefined();
    // Hidden as never right. The Forget waits as long as this one is open.
    await record({ ...home, value: 'Quillfern', sourceRole: 'assistant' });
    today(5);
    // Replaced by one outside the slot, as an older fix could leave it.
    const by = await env.save('Marrowgate', AGENT, 'moved_to');
    await env.h.bus.call('memory:facts:supersede', env.ctx(), { ids: [left], by });
    await env.forget([by]);
    const line = () => isPastLine(env, 'Quillfern, North End');
    expect(await line()).toBe(true);

    expect((await env.sweep(36)).erased).toBe(1);
    expect(eventsNamed(env.h.logs, 'memory_forgotten_erased').at(-1)?.bindings).toMatchObject({ waiting: 1 });
    expect(await env.values()).toEqual(['Quillfern', 'Quillfern', 'Quillfern', 'Quillfern, North End']);
    expect(await line()).toBe(true);

    today(37);
    await record({ ...home, value: 'Tinderbox', provenance: 'human', when: day(37).toISOString() });
    expect((await env.sweep(37)).erased).toBe(3);

    expect(await env.values()).toEqual(['Quillfern, North End', 'Tinderbox']);
    expect(await line()).toBe(true);
  });

  it.each([
    ['making the key', 'credentials:envelope-encrypt', {}],
    ['writing the note', 'storage:set', { when: keyStartsWith('memory:forgotten:') }],
    ['listing the receipts', 'storage:list-prefix', { when: keyStartsWith('memory:recall-receipts:') }],
    ['rewriting a receipt', 'storage:set', { when: keyStartsWith('memory:recall-receipts:') }],
    ['listing the changes', 'storage:list-prefix', { when: keyStartsWith('memory:changes:') }],
    ['rewriting the changes', 'storage:set', { when: keyStartsWith('memory:changes:') }],
    ['erasing, before it is done', 'memory:facts:erase', {}],
    ['erasing, after it is done', 'memory:facts:erase', { after: true }],
  ] as const)('a stop at %s is finished by the next sweep', async (_step, hook, opts) => {
    const env = await setup({ llm: relearns('Quillfern') });
    const id = await env.save('Quillfern');
    await env.snapshot([id]);
    await env.forget([id]);
    const broke = breakCall(env.h, hook, opts);

    expect((await env.sweep(31)).failed).toBe(1);

    expect(broke.hit()).toBe(1);
    // A row that is gone has its note.
    if ((await env.rows()).length === 0) expect(env.notes()).toBe(1);
    const failed = eventsNamed(env.h.logs, 'memory_erase_failed');
    expect(failed.map((e) => [e.level, e.bindings.agentId, e.bindings.errorName])).toEqual([['error', AGENT, 'Error']]);
    expect(Object.keys(failed[0]!.bindings).sort()).toEqual(['agentId', 'errorName', 'stage']);
    vi.restoreAllMocks();

    expect((await env.sweep(32)).failed).toBe(0);

    expect(await env.values()).toEqual([]);
    expect(await env.everything()).not.toContain('quillfern');
    expect(env.notes()).toBe(1);
    today(32);
    await pass(env, 'Quillfern');
    expect(env.h.llmCalls).toHaveLength(1);
    expect(await env.values()).toEqual([]);
    expect(JSON.stringify(env.h.logs).toLowerCase()).not.toContain('quillfern');
  });

  it('Undo during the sweep wins', async () => {
    const env = await setup({ llm: relearns('Quillfern') });
    const id = await env.save('Quillfern');
    await env.forget([id]);
    let restored: string[] = [];
    duringCall(env.h, 'memory:facts:erase', async () => {
      expect(env.notes()).toBe(1);
      restored = await env.unforget([id]);
    });

    expect((await env.sweep(31)).erased).toBe(0);

    expect(restored).toEqual([id]);
    expect((await env.rows()).map((row) => [row.id, row.until])).toEqual([[id, undefined]]);
    expect(env.notes()).toBe(0);
    expect(await readNotes(env.h.bus, env.ctx(), ALL)).toBeUndefined();
    today(31);
    await pass(env, 'Quillfern');
    expect(env.h.llmCalls).toHaveLength(1);
    expect((await env.values()).filter((value) => value === 'Quillfern')).toHaveLength(2);
  });

  describe('of a memory that was forgotten with what the person had corrected to it', () => {
    /** Quillfern, corrected to Marrowgate, and both gone with one Forget. */
    async function both(): Promise<{ env: Env; id: string }> {
      const env = await setup();
      const old = await env.save('Quillfern', AGENT, 'lives_in');
      await aMoment();
      const id = (await env.h.correct({ ids: [old], value: 'Marrowgate' }, env.ctx())).saved[0]!.id;
      await aMoment();
      await env.h.forget({ ids: [id], correctedToo: true }, env.ctx());
      return { env, id };
    }
    const asks = async (env: Env, value: string): Promise<boolean> => {
      const out = await env.h.bus.call<unknown, { ok: boolean }>(MEMORY_NOTE_TOOL_HOOK, env.ctx(), {
        input: { about: 'user', relation: 'lives in', value, asked: true },
      });
      return !out.ok;
    };

    it('both go, and the agent goes on asking about the one they forgot, not about the one that was replaced', async () => {
      const { env } = await both();
      expect(await env.sweep(29)).toMatchObject({ erased: 0 });
      expect(await env.sweep(31)).toEqual({ agents: 1, erased: 2, failed: 0 });
      expect(await env.values()).toEqual([]);
      expect(env.notes()).toBe(1);
      expect(eventsNamed(env.h.logs, 'memory_forgotten_erased').at(-1)?.bindings).toMatchObject({ erased: 2, notes: 1 });
      expect(await env.everything()).not.toMatch(/quillfern|marrowgate/);
      today(31);
      expect(await asks(env, 'Marrowgate')).toBe(true);
      expect(await asks(env, 'Quillfern')).toBe(false);
    });

    it.each([
      ['Quillfern', 'Quillfern, Norfolk'],
      ['Quillfern, Norfolk', 'Quillfern'],
    ])('but %s was corrected and %s is another memory: the agent forgets it in the same call, and asks about it too', async (old, later) => {
      const env = await setup();
      const first = await env.save(old, AGENT, 'lives_in');
      today(1);
      const theirs = (await env.h.correct({ ids: [first], value: 'Marrowgate' }, env.ctx())).saved[0]!.id;
      today(2);
      const { records } = await engineRecord(env.h.bus, env.ctx(), [
        { about: `user:${ALICE}`, relation: 'lives_in', slot: 'lives_in', value: later, when: day(2).toISOString(), ownerUserId: ALICE },
      ]);
      const ids = [theirs, records[0]!.id];
      today(3);
      const tool = <T>(hook: string, input: unknown): Promise<T> => env.h.bus.call(hook, env.ctx(), { input });
      const table = await tool<string>(MEMORY_RECALL_TOOL_HOOK, { query: 'Marrowgate Quillfern' });
      const recallId = table.match(/Recall ID: ([a-f0-9-]+)/)![1]!;
      expect(await tool(MEMORY_FORGET_TOOL_HOOK, { recallId, ids })).toMatchObject({ ok: true });

      const { forgotten } = await env.h.bus.call<unknown, MemoryPagesOutput>('memory:pages', env.ctx(), {});
      expect(forgotten.flatMap((line) => line.ids).sort()).toEqual([...ids].sort());
      expect(forgotten).toHaveLength(2);
      for (const value of ['Marrowgate', later]) expect(await asks(env, value)).toBe(true);
      // The one that was corrected says the same as the later one, and goes with it.
      expect(await env.sweep(34)).toMatchObject({ erased: 3 });
      expect(env.notes()).toBe(2);
      today(34);
      for (const value of ['Marrowgate', later]) expect(await asks(env, value)).toBe(true);
    });

    it('Undo during the sweep wins for both', async () => {
      const { env, id } = await both();
      let restored: string[] = [];
      // While the first note is written.
      duringCall(env.h, 'storage:set', async () => {
        restored = await env.unforget([id]);
      });
      expect(await env.sweep(31)).toMatchObject({ erased: 0 });
      expect(restored).toEqual([id]);
      expect(await env.values()).toEqual(['Marrowgate', 'Quillfern']);
      expect((await env.rows()).find((row) => row.value === 'Quillfern')).toMatchObject({ closedBy: id });
      expect(env.notes()).toBe(0);
    });
  });

  // The store refuses to erase an open row only. An Undo can also bring a row
  // back closed, and the person is told it is restored.
  it.each([
    ['as history, under the newer value in its slot', 'newer'],
    ['and then replaced', 'replaced'],
    ['and then forgotten again', 'again'],
  ] as const)('an Undo after the reading wins: restored %s', async (_how, how) => {
    const env = await setup({ llm: relearns('Quillfern', 'lives_in') });
    const fact = { about: `user:${ALICE}`, relation: 'lives_in', slot: 'lives_in', ownerUserId: ALICE };
    await engineRecord(env.h.bus, env.ctx(), [{ ...fact, value: 'Quillfern', when: '2026-01-01T00:00:00Z' }]);
    const id = (await env.rows())[0]!.id;
    await env.forget([id]);
    if (how === 'newer') {
      today(2);
      await engineRecord(env.h.bus, env.ctx(), [{ ...fact, value: 'Marrowgate', when: '2026-06-03T00:00:00Z' }]);
    }
    let restored: string[] = [];
    const real = env.h.bus.call.bind(env.h.bus);
    let ran = false;
    vi.spyOn(env.h.bus, 'call').mockImplementation(async (name, ctx, input) => {
      if (!ran && name === 'storage:set' && keyStartsWith('memory:forgotten:')(input)) {
        ran = true;
        today(31);
        restored = await env.unforget([id]);
        if (how === 'replaced') {
          const newer = await env.save('Marrowgate', AGENT, 'favourite_cafe');
          await real('memory:facts:supersede', env.ctx(), { ids: [id], by: newer });
        }
        if (how === 'again') await env.forget([id]);
      }
      return real(name, ctx, input);
    });

    expect(await env.sweep(31)).toEqual({ agents: 1, erased: 0, failed: 0 });

    vi.restoreAllMocks();
    expect(restored).toEqual([id]);
    expect((await env.rows()).map((row) => row.id)).toContain(id);
    expect(env.notes()).toBe(0);
    expect(eventsNamed(env.h.logs, 'memory_forgotten_erased').at(-1)?.bindings).toEqual({
      agentId: AGENT,
      erased: 0,
      notes: 0,
      waiting: 1,
    });
    if (how !== 'again') {
      today(31);
      await pass(env, 'Quillfern');
      expect((await env.rows()).filter((row) => row.value === 'Quillfern' && row.until === undefined)).toHaveLength(1);
    }
  });

  it('names the stage when a note cannot be taken back after the erase', async () => {
    const env = await setup();
    const id = await env.save('Quillfern');
    await env.forget([id]);
    const real = env.h.bus.call.bind(env.h.bus);
    vi.spyOn(env.h.bus, 'call').mockImplementation(async (name, ctx, input) => {
      if (name === 'memory:facts:erase') await env.unforget([id]);
      if (name === 'storage:delete') throw new Error('storage unavailable');
      return real(name, ctx, input);
    });
    await env.sweep(31);
    expect(eventsNamed(env.h.logs, 'memory_erase_failed').map((e) => e.bindings.stage)).toEqual(['take-notes-back']);
  });

  it.each([
    ['the erase failed', 'memory:facts:erase', {}],
    ['the note could not be taken back', 'storage:delete', { when: keyStartsWith('memory:forgotten:') }],
  ] as const)('a note left behind when %s goes once the memory is undone', async (_why, hook, opts) => {
    const env = await setup();
    const id = await env.save('Quillfern');
    await env.forget([id]);
    if (hook === 'storage:delete') {
      // Undo lands while the sweep is at it, and then taking the note back fails.
      const real = env.h.bus.call.bind(env.h.bus);
      vi.spyOn(env.h.bus, 'call').mockImplementation(async (name, ctx, input) => {
        if (name === 'memory:facts:erase') await env.unforget([id]);
        if (name === hook && opts.when!(input)) throw new Error('storage unavailable');
        return real(name, ctx, input);
      });
      await env.sweep(31);
    } else {
      breakCall(env.h, hook);
      await env.sweep(31);
      await env.unforget([id]);
    }
    vi.restoreAllMocks();
    expect(env.notes()).toBe(1);

    // Nothing is due now, and the note goes all the same.
    expect(await env.sweep(32)).toEqual({ agents: 1, erased: 0, failed: 0 });

    expect(env.notes()).toBe(0);
    expect(await env.values()).toEqual(['Quillfern']);
    expect(await readNotes(env.h.bus, env.ctx(), ALL)).toBeUndefined();
  });

  it('a note left behind goes once the memory is undone and then replaced, and the value can be learned again', async () => {
    const env = await setup({ llm: relearns('Quillfern') });
    const id = await env.save('Quillfern');
    await env.forget([id]);
    breakCall(env.h, 'memory:facts:erase');
    await env.sweep(31);
    vi.restoreAllMocks();
    await env.unforget([id]);
    const newer = await env.save('Marrowgate');
    await env.h.bus.call('memory:facts:supersede', env.ctx(), { ids: [id], by: newer });
    expect((await env.rows()).find((row) => row.id === id)?.until).toBeDefined();
    expect(env.notes()).toBe(1);

    await env.sweep(32);

    expect(env.notes()).toBe(0);
    today(32);
    await pass(env, 'Quillfern');
    expect((await env.rows()).filter((row) => row.until === undefined).map((row) => row.value).sort()).toEqual([
      'Marrowgate',
      'Quillfern',
    ]);
  });

  it('removes a damaged note of a row that is there, and keeps one of a row that is gone', async () => {
    const env = await setup();
    const id = await env.save('Quillfern');
    const there = `memory:forgotten:${AGENT}:${id}`;
    const gone = `memory:forgotten:${AGENT}:no-such-row`;
    for (const key of [there, gone]) env.store.values.set(key, Buffer.from('not json'));

    await env.sweep(31);

    expect(env.store.values.has(there)).toBe(false);
    expect(env.store.values.has(gone)).toBe(true);
  });

  it.each([
    ['the notes cannot be listed', 'storage:list-prefix', { when: keyStartsWith('memory:forgotten:') }],
    ['the memory cannot be read', 'memory:facts:scan', {}],
  ] as const)('removes no note and erases nothing when %s', async (_when, hook, opts) => {
    const env = await setup();
    const id = await env.save('Quillfern');
    await env.forget([id]);
    env.store.values.set(`memory:forgotten:${AGENT}:${id}`, Buffer.from('not json'));
    breakCall(env.h, hook, opts);

    expect(await env.sweep(31)).toEqual({ agents: 1, erased: 0, failed: 1 });

    expect(env.notes()).toBe(1);
    expect(await env.values()).toEqual(['Quillfern']);
  });

  it('keeps the notes of erased rows while taking back those of rows that are there', async () => {
    const env = await setup();
    const gone = await env.save('Quillfern');
    await env.forget([gone]);
    await env.sweep(31);
    today(31);
    const id = await env.save('Marrowgate', AGENT, 'favourite_cafe');
    await env.forget([id]);
    breakCall(env.h, 'memory:facts:erase');
    await env.sweep(62);
    vi.restoreAllMocks();
    expect(env.notes()).toBe(2);
    await env.unforget([id]);

    for (const at of [63, 64, 200]) expect((await env.sweep(at)).erased).toBe(0);

    expect([...env.store.values.keys()].filter((key) => key.startsWith('memory:forgotten:'))).toEqual([
      `memory:forgotten:${AGENT}:${gone}`,
    ]);
  });

  it('reads the whole memory only for an agent with something due or a note', async () => {
    const env = await setup();
    await env.save('Marrowgate');
    const spy = vi.spyOn(env.h.bus, 'call');
    await env.sweep(31);
    const hooks = spy.mock.calls.map(([hook, , input]) => [hook, (input as { retracted?: true }).retracted]);
    expect(hooks.filter(([hook]) => hook === 'memory:facts:scan')).toEqual([['memory:facts:scan', true]]);
    expect(spy.mock.calls.some(([, , input]) => keyStartsWith('memory:changes:')(input ?? {}))).toBe(false);
  });

  // Two readings at different moments could disagree about an Undo in between.
  it('takes the due rows from the one reading of the whole memory, when it made one', async () => {
    const env = await setup();
    await env.forget([await env.save('Marrowgate')]);
    await env.sweep(31);
    today(31);
    await env.forget([await env.save('Quillfern', AGENT, 'favourite_cafe')]);
    const spy = vi.spyOn(env.h.bus, 'call');

    expect((await env.sweep(62)).erased).toBe(1);

    const scans = spy.mock.calls.filter(([hook]) => hook === 'memory:facts:scan');
    // The whole memory, and the look again just before the erase. No third.
    expect(scans.map(([, , input]) => (input as { retracted?: true }).retracted)).toEqual([undefined, true]);
  });

  it('counts the due ones that stay for now', async () => {
    // A replaced copy is all that hides an open row with the value marked never right.
    const env = await setup();
    const fact = { about: `user:${ALICE}`, relation: 'lives_in', slot: 'lives_in', ownerUserId: ALICE };
    await engineRecord(env.h.bus, env.ctx(), [{ ...fact, value: 'Quillfern', when: '2026-01-01T00:00:00Z' }]);
    const [first] = await env.rows();
    await env.h.bus.call('memory:facts:supersede', env.ctx(), { ids: [first!.id], neverTrue: true });
    await engineRecord(env.h.bus, env.ctx(), [
      { ...fact, value: 'Quillfern', when: '2026-02-01T00:00:00Z', provenance: 'human' },
    ]);
    const open = (await env.rows()).find((row) => row.until === undefined)!;
    await env.forget([open.id]);
    await engineRecord(env.h.bus, env.ctx(), [
      { ...fact, value: 'Quillfern', when: '2026-04-01T00:00:00Z', sourceRole: 'assistant' },
    ]);

    expect((await env.sweep(31)).erased).toBe(0);

    expect(eventsNamed(env.h.logs, 'memory_forgotten_erased').map((e) => e.bindings)).toEqual([
      { agentId: AGENT, erased: 0, notes: 0, waiting: 1 },
    ]);
  });

  it('a chat goes on after its forgotten memory was erased', async () => {
    const env = await setup({
      llm: () => ({ text: '{"facts":[]}', stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 } }),
    });
    const turns: Array<Record<string, unknown>> = [];
    const say = (role: 'user' | 'assistant', text: string): void => {
      turns.push({
        turnId: `${turns.length}`,
        turnIndex: turns.length,
        role,
        contentBlocks: [{ type: 'text', text }],
        createdAt: new Date().toISOString(),
      });
      vi.setSystemTime(Date.now() + 1000);
    };
    env.h.bus.registerService('conversations:get', 'test-conversations', async () => ({ turns: [...turns] }));
    say('user', 'Quillfern is my bakery.');
    const id = await env.save('Quillfern');
    await env.snapshot([id]);
    await env.forget([id]);
    await env.sweep(31);
    today(31);
    say('user', 'What a morning.');
    say('assistant', 'Tell me more.');
    say('user', 'My new bike is red.');

    await env.h.bus.fire('chat:end', env.ctx(), { outcome: { kind: 'complete', messages: [] } });
    await env.h.settleObserver();

    const read = env.h.llmCalls.map((call: LlmCallInput) => String(call.messages[0]?.content)).join('\n');
    expect(read).toContain('My new bike is red.');
    expect(read).not.toContain('Quillfern is my bakery.');
    expect(await readMemoryChanges(env.h.bus, env.ctx(), CONV)).toEqual([]);
    expect(await forgottenHere(env.h.bus, env.ctx(), CONV)).toEqual([
      { id: `change-${id}`, at: expect.any(String), kind: 'forgot', before: [], erased: true },
    ]);
  });

  it("one agent's failure doesn't stop the others", async () => {
    const env = await setup();
    env.agentIds.push(OTHER);
    for (const agentId of [AGENT, OTHER]) await env.forget([await env.save('Quillfern', agentId)], agentId);
    breakCall(env.h, 'memory:facts:scan', { when: (_input, ctx) => ctx.agentId === AGENT });

    expect(await env.sweep(31)).toEqual({ agents: 2, erased: 1, failed: 1 });

    expect(await env.values(AGENT)).toEqual(['Quillfern']);
    expect(await env.values(OTHER)).toEqual([]);
    expect(eventsNamed(env.h.logs, 'memory_erase_failed').map((e) => e.bindings)).toEqual([
      { agentId: AGENT, stage: 'scan', errorName: 'Error' },
    ]);
    expect(JSON.stringify(env.h.logs)).not.toContain('Quillfern');
  });

  it('acts as no person, and asks nobody whether it may', async () => {
    const env = await setup();
    await env.forget([await env.save('Quillfern')]);
    const asked = env.h.resolveCalls.length;
    const spy = vi.spyOn(env.h.bus, 'call');
    await env.sweep(31);
    expect(env.h.resolveCalls).toHaveLength(asked);
    expect(new Set(spy.mock.calls.map(([, ctx]) => ctx.userId))).toEqual(new Set(['system']));
  });

  it.each([
    ['the key cannot be opened', (env: Env) => void (env.store.broken.decrypt = true)],
    ['there are notes and no key', (env: Env) => void env.store.values.delete(`memory:forgotten-key:${AGENT}`)],
    ['the notes cannot be listed', (env: Env) => void (env.store.broken.list = true)],
  ])('erases nothing for an agent when %s', async (_when, spoil) => {
    const env = await setup();
    await env.forget([await env.save('Marrowgate')]);
    await env.sweep(31);
    today(31);
    await env.forget([await env.save('Quillfern', AGENT, 'favourite_cafe')]);
    spoil(env);

    expect(await env.sweep(62)).toEqual({ agents: 1, erased: 0, failed: 1 });

    expect(await env.values()).toEqual(['Quillfern']);
  });

  it.each([['not a time'], ['1']])('erases nothing when the first sweep is recorded as %j', async (stored) => {
    const env = await setup();
    await env.forget([await env.save('Quillfern')]);
    env.store.values.set('memory:erase-since', Buffer.from(stored));

    expect(await env.sweep(31)).toEqual({ agents: 0, erased: 0, failed: 1 });

    expect(await env.values()).toEqual(['Quillfern']);
    expect(eventsNamed(env.h.logs, 'memory_erase_failed').map((e) => e.bindings)).toEqual([
      { stage: 'since', errorName: 'PluginError' },
    ]);
  });

  // Read as "nothing was erased", it would take back the notes of rows that are gone.
  it('keeps the notes when the erase answers nothing it can read', async () => {
    const env = await setup();
    await env.forget([await env.save('Quillfern')]);
    const real = env.h.bus.call.bind(env.h.bus);
    vi.spyOn(env.h.bus, 'call').mockImplementation(async (name, ctx, input) => {
      const out = await real(name, ctx, input);
      return (name === 'memory:facts:erase' ? {} : out) as never;
    });

    expect((await env.sweep(31)).failed).toBe(1);

    expect(await env.values()).toEqual([]);
    expect(env.notes()).toBe(1);
  });

  it('says so at every sweep on a host that cannot erase', async () => {
    const env = await setup({ listIds: false, firstSweep: false });
    await env.forget([await env.save('Quillfern')]);

    expect(await env.sweep(31)).toEqual({ agents: 0, erased: 0, failed: 0 });
    expect(await env.sweep(32)).toEqual({ agents: 0, erased: 0, failed: 0 });

    expect(await env.values()).toEqual(['Quillfern']);
    const line = ['warn', { missing: ['agents:list-ids'] }];
    expect(eventsNamed(env.h.logs, 'memory_erase_unavailable').map((e) => [e.level, e.bindings])).toEqual([line, line]);
  });

  it('erases nothing when the agents cannot be listed', async () => {
    const env = await setup();
    await env.forget([await env.save('Quillfern')]);
    breakCall(env.h, 'agents:list-ids');
    expect(await env.sweep(31)).toEqual({ agents: 0, erased: 0, failed: 1 });
    expect(await env.values()).toEqual(['Quillfern']);
  });

  it('leaves a snapshot it cannot read, counts it, and erases all the same', async () => {
    const env = await setup();
    env.agentIds.push(OTHER);
    const bad = Buffer.from('not json, Marrowgate');
    env.store.values.set('memory:recall-receipts:conv-bad', bad);
    env.store.values.set('memory:changes:conv-bad', bad);
    for (const agentId of [AGENT, OTHER]) await env.forget([await env.save('Quillfern', agentId)], agentId);

    expect(await env.sweep(31)).toEqual({ agents: 2, erased: 2, failed: 2 });

    expect(env.store.values.get('memory:recall-receipts:conv-bad')).toBe(bad);
    expect(env.store.values.get('memory:changes:conv-bad')).toBe(bad);
    expect(eventsNamed(env.h.logs, 'memory_erase_failed').map((e) => e.bindings)).toEqual([
      { stage: 'snapshot', errorName: 'UnreadableSnapshot' },
    ]);
  });

  it('parses a stored snapshot once for the listing, however many agents are due', async () => {
    const env = await setup();
    env.agentIds.push(OTHER, 'agent-3');
    for (const agentId of [AGENT, OTHER, 'agent-3']) {
      await env.forget([await env.save('Quillfern', agentId)], agentId);
    }
    // Nothing of this one is due.
    await env.snapshot([await env.save('Tinderbox', 'agent-4')], 'agent-4', 'conv-bystander');
    const parse = vi.spyOn(JSON, 'parse');

    expect((await env.sweep(31)).erased).toBe(3);

    const theirs = parse.mock.calls.filter(([text]) => text.includes('"agentId":"agent-4"'));
    // Its receipt and its list of changes.
    expect(theirs).toHaveLength(2);
  });

  it.each([
    'storage:list-prefix',
    'storage:delete',
    'credentials:envelope-encrypt',
    'memory:facts:erase',
    'memory:facts:scan',
    'agents:list-ids',
  ])('does nothing without %s', async (missing) => {
    const env = await setup({ firstSweep: false });
    await env.forget([await env.save('Quillfern')]);
    const has = env.h.bus.hasService.bind(env.h.bus);
    vi.spyOn(env.h.bus, 'hasService').mockImplementation((hook) => hook !== missing && has(hook));
    const spy = vi.spyOn(env.h.bus, 'call');

    expect(await env.sweep(62)).toEqual({ agents: 0, erased: 0, failed: 0 });

    expect(spy).not.toHaveBeenCalled();
    expect(env.store.values.size).toBe(0);
  });
});

describe('a deleted agent', () => {
  async function kept(env: Env, agentId: string): Promise<void> {
    const id = await env.save('Quillfern', agentId);
    await env.snapshot([id], agentId, `conv-${agentId}`);
    await env.forget([id], agentId);
  }
  const under = (env: Env, agentId: string): string[] =>
    [...env.store.values]
      .filter(([key, value]) => key.includes(agentId) || Buffer.from(value).includes(`"agentId":"${agentId}"`))
      .map(([key]) => key);
  const deleted = (env: Env, agentId: unknown): Promise<unknown> =>
    env.h.bus.fire('agents:deleted', env.h.ctx({ agentId: 'whoever-asked' }), { agentId });

  it('leaves no note, key or snapshot', async () => {
    const env = await setup();
    env.agentIds.push(OTHER);
    for (const agentId of [AGENT, OTHER]) await kept(env, agentId);
    await env.sweep(31);
    today(31);
    await kept(env, AGENT);
    const others = under(env, OTHER);
    expect(others).toHaveLength(4);
    expect(under(env, AGENT).length).toBeGreaterThanOrEqual(4);

    await deleted(env, AGENT);

    expect(under(env, AGENT)).toEqual([]);
    expect(under(env, OTHER)).toEqual(others);
  });

  it.each([[undefined], [''], [7]])('ignores a payload whose agentId is %j', async (agentId) => {
    const env = await setup();
    await kept(env, AGENT);
    const before = [...env.store.values.keys()];
    await deleted(env, agentId);
    expect([...env.store.values.keys()]).toEqual(before);
    expect(eventsNamed(env.h.logs, 'memory_erase_agent_deleted_ignored')).toHaveLength(1);
  });

  it('never throws, and goes on to the snapshots when the notes cannot be deleted', async () => {
    const env = await setup();
    await kept(env, AGENT);
    env.store.broken.list = false;
    breakCall(env.h, 'storage:list-prefix', { when: keyStartsWith('memory:forgotten:') });

    await deleted(env, AGENT);

    expect(under(env, AGENT)).toEqual([]);
    expect(eventsNamed(env.h.logs, 'memory_erase_failed').map((e) => e.bindings)).toEqual([
      { agentId: AGENT, stage: 'deleted-notes', errorName: 'Error' },
    ]);
  });

  it.each(['credentials:envelope-encrypt', 'memory:facts:erase'])(
    'leaves nothing either when it is deleted while the sweep is at it (%s)',
    async (hook) => {
      const env = await setup();
      await kept(env, AGENT);
      const during = duringCall(env.h, hook, () => deleted(env, AGENT));

      await env.sweep(31);

      expect(during.ran()).toBe(true);
      expect([...env.store.values.keys()]).toEqual(['memory:erase-since']);
    },
  );
});

describe('the sweep runs by itself', () => {
  const faked = ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] as const;
  const MINUTE = 60_000;

  async function running(
    erase?: { initialDelayMs?: number; intervalMs?: number },
    listIds: () => Promise<{ agentIds: string[] }> = async () => ({ agentIds: [] }),
  ): Promise<{ h: MemoryHarness; sweeps: () => number }> {
    vi.useFakeTimers({ toFake: [...faked] });
    const h = await makeMemoryHarness(erase === undefined ? {} : { erase });
    harness = h;
    registerNoteStorage(h.bus);
    let count = 0;
    h.bus.registerService('agents:list-ids', 'test-agent-list', async () => {
      count += 1;
      return listIds();
    });
    return { h, sweeps: () => count };
  }

  it('first after 10 minutes, then once a day', async () => {
    const { sweeps } = await running();
    await vi.advanceTimersByTimeAsync(10 * MINUTE - 1);
    expect(sweeps()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(sweeps()).toBe(1);
    await vi.advanceTimersByTimeAsync(DAY);
    expect(sweeps()).toBe(2);
  });

  it('not at all with an interval of 0', async () => {
    const { sweeps } = await running({ intervalMs: 0 });
    await vi.advanceTimersByTimeAsync(3 * DAY);
    expect(sweeps()).toBe(0);
  });

  it('not after shutdown', async () => {
    const { h, sweeps } = await running({ initialDelayMs: 5, intervalMs: 10 });
    await vi.advanceTimersByTimeAsync(5);
    await h.memoryPlugin.shutdown!();
    await vi.advanceTimersByTimeAsync(100);
    expect(sweeps()).toBe(1);
  });

  it('not when shutdown comes during the first delay', async () => {
    const { h, sweeps } = await running({ initialDelayMs: 10, intervalMs: 10 });
    await vi.advanceTimersByTimeAsync(5);
    await h.memoryPlugin.shutdown!();
    await vi.advanceTimersByTimeAsync(100);
    expect(sweeps()).toBe(0);
  });

  it('finishes the agent it is at when shutdown comes, and starts no other', async () => {
    vi.useFakeTimers({ toFake: [...faked] });
    today(0);
    const env = await setup({ config: { erase: { initialDelayMs: 1000 } } });
    env.agentIds.push(OTHER);
    for (const agentId of [AGENT, OTHER]) await env.forget([await env.save('Quillfern', agentId)], agentId);
    today(31);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let reached = false;
    const real = env.h.bus.call.bind(env.h.bus);
    vi.spyOn(env.h.bus, 'call').mockImplementation(async (name, ctx, input) => {
      if (name === 'memory:facts:erase') {
        reached = true;
        await held;
      }
      return real(name, ctx, input);
    });
    // The timer's sweep logs to the default logger: read what it reports off the bus calls instead.
    const written: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(reached).toBe(true));

    const stopping = env.h.memoryPlugin.shutdown!();
    release();
    await stopping;

    expect(await env.values(AGENT)).toEqual([]);
    expect(await env.values(OTHER)).toEqual(['Quillfern']);
    const report = written.find((line) => line.includes('memory_erase_sweep'))!;
    expect(JSON.parse(report)).toMatchObject({ agents: 1, erased: 1, failed: 0, stopped: true });

    vi.restoreAllMocks();
    expect((await env.sweep(32)).erased).toBe(1);
    expect(await env.values(OTHER)).toEqual([]);
    expect(eventsNamed(env.h.logs, 'memory_erase_sweep').at(-1)?.bindings).not.toHaveProperty('stopped');
  });

  it('a sweep that hangs does not keep the export from being flushed', async () => {
    const hostRoot = await mkdtemp(join(tmpdir(), 'ax-erase-export-'));
    const h = await makeMemoryHarness({
      erase: { initialDelayMs: 0 },
      // Far longer than the test: only a shutdown writes it.
      exports: { debounceMs: 600_000, volume: { hostRoot, backing: { server: 's', exportPath: '/e' } } },
    });
    harness = h;
    registerNoteStorage(h.bus);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let reached = false;
    h.bus.registerService('agents:list-ids', 'test-agent-list', async () => {
      reached = true;
      await held;
      return { agentIds: [] };
    });
    const exported = async (): Promise<boolean> => {
      for (const name of await readdir(hostRoot, { recursive: true })) {
        const text = await readFile(join(hostRoot, name), 'utf8').catch(() => '');
        if (text.includes('Quillfern')) return true;
      }
      return false;
    };
    await vi.waitFor(() => expect(reached).toBe(true));
    await h.remember({ about: 'user', relation: 'favourite_bakery', value: 'Quillfern' });
    expect(await exported()).toBe(false);

    const stopping = h.memoryPlugin.shutdown!();
    try {
      await vi.waitFor(async () => expect(await exported()).toBe(true));
    } finally {
      release();
      await stopping;
      await rm(hostRoot, { recursive: true, force: true });
    }
  });

  it('one at a time, and shutdown waits for it', async () => {
    let finish!: () => void;
    const held = new Promise<void>((resolve) => (finish = resolve));
    const { h, sweeps } = await running({ initialDelayMs: 5, intervalMs: 10 }, async () => {
      await held;
      return { agentIds: [] };
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(sweeps()).toBe(1);
    let stopped = false;
    const stopping = h.memoryPlugin.shutdown!().then(() => (stopped = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);
    finish();
    await stopping;
    expect(stopped).toBe(true);
  });

  it.each([
    [{ initialDelayMs: -1 }],
    [{ intervalMs: Number.NaN }],
    [{ intervalMs: -5 }],
  ])('refuses %j', async (erase) => {
    await expect(makeMemoryHarness({ erase })).rejects.toThrow(/erase/);
  });
});

describe('the /memory files', () => {
  const roots: string[] = [];
  afterEach(async () => {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  /** A sweep over a host that exports files. The debounce outlasts the test: only a flush writes them. */
  async function exporting(erase?: { initialDelayMs: number }): Promise<
    Env & {
      hostRoot: string;
      flush: (agentId?: string) => Promise<unknown>;
      files: (agentId?: string) => Promise<Map<string, string>>;
      folder: (agentId?: string) => string;
      /** A save with no conversation, so that it is in no "recent" file. */
      note: (about: string, value: string, agentId?: string) => Promise<string>;
    }
  > {
    const hostRoot = await mkdtemp(join(tmpdir(), 'ax-erase-files-'));
    roots.push(hostRoot);
    const exports = { debounceMs: 600_000, volume: { hostRoot, backing: { server: 's', exportPath: '/e' } } };
    const env = await setup({ config: { exports, ...(erase === undefined ? {} : { erase }) } });
    const folder = (agentId = AGENT): string => join(hostRoot, volumeAgentKey(agentId));
    return {
      ...env,
      hostRoot,
      folder,
      flush: (agentId) => env.h.bus.call(MEMORY_EXPORT_FLUSH_HOOK, env.h.ctx({ agentId: agentId ?? AGENT }), {}),
      note: async (about, value, agentId = AGENT) =>
        (await env.h.remember({ about, relation: 'favourite_bakery', value }, env.h.ctx({ agentId }))).id,
      files: async (agentId) => {
        const out = new Map<string, string>();
        const names = await readdir(folder(agentId), { recursive: true }).catch(() => []);
        for (const name of names) {
          const text = await readFile(join(folder(agentId), name), 'utf8').catch(() => undefined);
          if (text !== undefined) out.set(name, text);
        }
        return out;
      },
    };
  }
  const holding = (files: Map<string, string>, value: string): string[] =>
    [...files].filter(([, text]) => text.includes(value)).map(([name]) => name);

  it('are deleted where they still hold an erased memory, and written again by the next session', async () => {
    const env = await exporting();
    const id = await env.note('user', 'Quillfern');
    await env.note('user', 'Tinderbox');
    await env.note('nina', 'Marrowgate');
    await env.flush();
    // The export after the Forget never ran.
    await env.forget([id]);
    const before = await env.files();
    const held = holding(before, 'Quillfern');
    expect(held.length).toBeGreaterThan(0);

    expect((await env.sweep(31)).erased).toBe(1);

    const after = await env.files();
    expect(holding(after, 'Quillfern')).toEqual([]);
    expect([...after.keys()].sort()).toEqual([...before.keys()].filter((name) => !held.includes(name)).sort());
    expect(holding(after, 'Marrowgate')).not.toEqual([]);

    await env.flush();
    const rewritten = await env.files();
    expect(holding(rewritten, 'Quillfern')).toEqual([]);
    expect(holding(rewritten, 'Tinderbox')).not.toEqual([]);
  });

  it("are cleared by the plugin's own daily sweep too", async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    today(0);
    // Well before the waiting export would run by itself.
    const env = await exporting({ initialDelayMs: 1000 });
    const id = await env.note('user', 'Quillfern');
    await env.flush();
    await env.forget([id]);
    today(31);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(async () => expect(await env.values()).toEqual([]));
    expect(holding(await env.files(), 'Quillfern')).toEqual([]);
  });

  it('are cleared of the older copies too, whose words differ', async () => {
    const env = await exporting();
    const fact = { about: `user:${ALICE}`, relation: 'lives_in', slot: 'lives_in', ownerUserId: ALICE };
    // Each journal holds the month a row was saved in. The copy, in another
    // case, gets a file the forgotten words are not in.
    for (const [value, when, saved] of [
      ['quillfern', '2026-01-01T00:00:00Z', -60],
      ['Marrowgate', '2026-02-01T00:00:00Z', 0],
      ['Quillfern', '2026-03-01T00:00:00Z', 0],
    ] as const) {
      today(saved);
      await engineRecord(env.h.bus, env.ctx(), [{ ...fact, value, when }]);
    }
    await env.flush();
    const files = await env.files();
    const older = holding(files, 'quillfern');
    expect(older.filter((name) => !holding(files, 'Quillfern').includes(name))).not.toEqual([]);
    await env.forget([(await env.rows()).find((row) => row.until === undefined)!.id]);

    expect((await env.sweep(31)).erased).toBe(2);

    expect(holding(await env.files(), 'Quillfern')).toEqual([]);
    expect(holding(await env.files(), 'quillfern')).toEqual([]);
  });

  // Beside one another, a pass that read before the Forget would write the value back.
  it('are cleared after an export pass in progress, never beside it', async () => {
    const env = await exporting();
    const exporter = createMemoryExporter(env.h.bus, {
      volume: { hostRoot: env.hostRoot, backing: { server: 's', exportPath: '/e' } },
    });
    await env.note('user', 'Quillfern');
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let read = false;
    const real = env.h.bus.call.bind(env.h.bus);
    vi.spyOn(env.h.bus, 'call').mockImplementation(async (name, ctx, input) => {
      const out = await real(name, ctx, input);
      if (name === 'memory:facts:scan') {
        read = true;
        await held;
      }
      return out as never;
    });
    const writing = exporter.flush(env.h.ctx());
    await vi.waitFor(() => expect(read).toBe(true));
    let removed = false;
    const removing = exporter.clearing(AGENT, ['Quillfern'], async () => {}).then(() => (removed = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(removed).toBe(false);
    release();
    await Promise.all([writing, removing]);

    expect(holding(await env.files(), 'Quillfern')).toEqual([]);
  });

  // An export reads the memory in pages. One that straddled the erase could write an older copy back.
  it('are not written from the time they are cleared until the row is gone', async () => {
    const env = await exporting();
    const id = await env.note('user', 'Quillfern');
    await env.flush();
    await env.forget([id]);
    const real = env.h.bus.call.bind(env.h.bus);
    const order: string[] = [];
    let looks = 0;
    let asked: Promise<unknown> | undefined;
    vi.spyOn(env.h.bus, 'call').mockImplementation(async (name, ctx, input) => {
      const sweeping = ctx.sessionId === 'memory-erase';
      // The second reading of the sweep: the look again just before the erase.
      if (sweeping && name === 'memory:facts:scan' && (input as { retracted?: true }).retracted && ++looks === 2) {
        asked = env.flush();
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (!sweeping && name === 'memory:facts:scan') order.push('export reads');
      const out = await real(name, ctx, input);
      if (name === 'memory:facts:erase') order.push('erased');
      return out as never;
    });

    expect((await env.sweep(31)).erased).toBe(1);
    await asked;

    expect(order[0]).toBe('erased');
    expect(order).toContain('export reads');
  });

  it('keep a file that only holds a longer value', async () => {
    const env = await exporting();
    const id = await env.note('user', 'Seattle');
    await env.note('nina', 'Seattle Mariners');
    await env.flush();
    await env.forget([id]);
    const theirs = holding(await env.files(), 'Seattle Mariners');

    await env.sweep(31);

    expect(holding(await env.files(), 'Seattle')).toEqual(theirs);
  });

  it('stop the erase when they cannot be cleared, and the next sweep does both', async () => {
    const env = await exporting();
    const id = await env.note('user', 'Quillfern');
    await env.flush();
    await env.forget([id]);
    const link = join(env.folder(), 'permanent', 'memory', 'facts', 'link.md');
    await symlink('/nowhere', link);

    expect(await env.sweep(31)).toEqual({ agents: 1, erased: 0, failed: 1 });

    expect(await env.values()).toEqual(['Quillfern']);
    expect(eventsNamed(env.h.logs, 'memory_erase_failed').map((e) => e.bindings)).toEqual([
      { agentId: AGENT, stage: 'files', errorName: 'Error' },
    ]);
    await rm(link);
    expect((await env.sweep(32)).erased).toBe(1);
    expect(holding(await env.files(), 'Quillfern')).toEqual([]);
  });

  it.each(['recheck', 'erase'])('are written again when the sweep stopped at the %s, and the next one erases', async (stage) => {
    const env = await exporting();
    const id = await env.note('user', 'Quillfern');
    await env.note('user', 'Tinderbox');
    await env.flush();
    // The export after the Forget never ran.
    await env.forget([id]);
    let looks = 0;
    const broke =
      stage === 'erase'
        ? breakCall(env.h, 'memory:facts:erase')
        : breakCall(env.h, 'memory:facts:scan', {
            // The sweep's second look at what is forgotten.
            when: (input, ctx) =>
              ctx.sessionId === 'memory-erase' && (input as { retracted?: true }).retracted === true && ++looks === 2,
          });

    expect(await env.sweep(31)).toEqual({ agents: 1, erased: 0, failed: 1 });

    expect(broke.hit()).toBe(1);
    expect(eventsNamed(env.h.logs, 'memory_erase_failed').map((e) => e.bindings)).toEqual([
      { agentId: AGENT, stage, errorName: 'Error' },
    ]);
    expect(await env.values()).toEqual(['Quillfern', 'Tinderbox']);
    expect(env.notes()).toBe(1);
    expect(holding(await env.files(), 'Tinderbox')).toEqual([]);
    await env.flush();
    expect(holding(await env.files(), 'Tinderbox')).not.toEqual([]);
    expect(holding(await env.files(), 'Quillfern')).toEqual([]);

    expect(await env.sweep(32)).toEqual({ agents: 1, erased: 1, failed: 0 });
    expect(await env.values()).toEqual(['Tinderbox']);
    expect(env.notes()).toBe(1);
  });

  it("go with a deleted agent, its neighbour's stay, and a waiting export brings nothing back", async () => {
    const env = await exporting();
    for (const agentId of [AGENT, OTHER]) {
      await env.note('user', 'Quillfern', agentId);
      await env.flush(agentId);
    }
    await env.note('user', 'Tinderbox');
    const theirs = await env.files(OTHER);

    await env.h.bus.fire('agents:deleted', env.h.ctx(), { agentId: AGENT });
    // A shutdown runs every export that is still waiting.
    await env.h.memoryPlugin.shutdown!();

    expect(await readdir(env.hostRoot)).toEqual([volumeAgentKey(OTHER)]);
    expect(await env.files(OTHER)).toEqual(theirs);
  });

  it('of a deleted agent are removed by the next sweep when that failed', async () => {
    const env = await exporting();
    await env.note('user', 'Quillfern');
    await env.flush();
    const link = join(env.folder(), 'permanent', 'memory', 'facts', 'link.md');
    await symlink('/nowhere', link);
    env.agentIds.length = 0;

    await env.h.bus.fire('agents:deleted', env.h.ctx(), { agentId: AGENT });
    expect(eventsNamed(env.h.logs, 'memory_erase_failed').map((e) => e.bindings)).toEqual([
      { agentId: AGENT, stage: 'deleted-files', errorName: 'Error' },
    ]);
    expect(await env.sweep(1)).toEqual({ agents: 0, erased: 0, failed: 1 });
    await rm(link);
    expect(await env.sweep(2)).toEqual({ agents: 0, erased: 0, failed: 0 });

    expect(await readdir(env.hostRoot)).toEqual([]);
  });
});

describe('a clean-up after a deleted agent that failed', () => {
  async function deletedWhileStorageWasDown(): Promise<Env> {
    const env = await setup();
    const id = await env.save('Quillfern');
    await env.snapshot([id]);
    await env.forget([id]);
    env.agentIds.length = 0;
    env.store.broken.list = true;
    await env.h.bus.fire('agents:deleted', env.h.ctx(), { agentId: AGENT });
    env.store.broken.list = false;
    return env;
  }
  const holding = (env: Env): string[] =>
    [...env.store.values].filter(([, v]) => Buffer.from(v).toString().includes('Quillfern')).map(([k]) => k);

  it('is finished by the next sweep, and not tried after that', async () => {
    const env = await deletedWhileStorageWasDown();
    expect(holding(env)).toHaveLength(2);

    expect(await env.sweep(1)).toEqual({ agents: 0, erased: 0, failed: 0 });

    expect(holding(env)).toEqual([]);
    const spy = vi.spyOn(env.h.bus, 'call');
    await env.sweep(2);
    expect(spy.mock.calls.filter(([hook]) => hook === 'storage:list-prefix')).toEqual([]);
  });

  it('is tried until it succeeds', async () => {
    const env = await deletedWhileStorageWasDown();
    env.store.broken.list = true;
    expect((await env.sweep(1)).failed).toBe(1);
    env.store.broken.list = false;
    await env.sweep(2);
    expect(holding(env)).toEqual([]);
  });

  it('is never guessed from an agent that is not listed', async () => {
    const env = await setup();
    await env.forget([await env.save('Quillfern')]);
    await env.sweep(31);
    env.agentIds.length = 0;
    const before = [...env.store.values.keys()];
    await env.sweep(32);
    expect([...env.store.values.keys()]).toEqual(before);
  });

  it('counts the snapshots it cannot read', async () => {
    const env = await setup();
    env.store.values.set('memory:changes:conv-bad', Buffer.from('not json'));
    await env.h.bus.fire('agents:deleted', env.h.ctx(), { agentId: AGENT });
    expect(eventsNamed(env.h.logs, 'memory_erase_failed').map((e) => e.bindings)).toEqual([
      { stage: 'snapshot', errorName: 'UnreadableSnapshot' },
    ]);
  });
});

describe('the Memory pages', () => {
  const PAGES = `memory:pages:${AGENT}`;
  /** These words, wherever they are stored: in small letters. */
  const found = async (env: Env, words: RegExp): Promise<string[]> => [
    ...((await env.everything()).match(new RegExp(words.source, 'g')) ?? []),
  ];
  const FELLSIDE: Learned[] = [
    ['fellside | plan | moving to Marrowgate', 'Fellside'],
    ['fellside | contact | Priya', 'Fellside'],
    ['fellside | seats | twelve', 'Fellside'],
  ];
  /** A sentence on the first two, and one on the third. */
  const ON_TWO: PagesEnv['model']['say'] = ({ step }) =>
    step === 'write'
      ? JSON.stringify({
          sentences: [
            { text: 'Priya plans the move to Marrowgate.', notes: [1, 2] },
            { text: 'It has twelve seats.', notes: [3] },
          ],
          left: [],
          over: false,
        })
      : undefined;
  /** Fellside, written like that. */
  async function onTwo(): Promise<PagesEnv> {
    const env = await withPages([]);
    env.model.say = ON_TWO;
    await env.learn(...FELLSIDE);
    expect(says(await env.sorted())).toEqual({ Fellside: ['Priya plans the move to Marrowgate.', 'It has twelve seats.'] });
    env.model.say = undefined;
    return env;
  }

  it('after 30 days nothing is left of it', async () => {
    const env = await onTwo();
    await env.forgetValue('moving to Marrowgate');
    today(31);
    // On no page any more, and still in the document.
    expect(await found(env, /priya plans the move/)).not.toEqual([]);

    expect(await env.sweep(31)).toEqual({ agents: 1, erased: 1, failed: 0 });

    expect(await found(env, /marrowgate|priya plans/)).toEqual([]);
    expect(await found(env, /it has twelve seats/)).not.toEqual([]);
    expect(says(await env.page())).toEqual({ Fellside: ['It has twelve seats.', '+ Priya'] });
    expect(says(await env.sorted())).toEqual({ Fellside: ['About Priya.', 'About twelve.'] });
    expect(JSON.stringify(env.h.logs)).not.toMatch(/Marrowgate|Priya|Fellside/);
  });

  it('a thing forgotten whole', async () => {
    const env = await withPages([
      ['harrow | plan | a takeover', 'Harrow deal'],
      ['harrow | contact | Priya', 'Harrow deal'],
      ['harrow | mood | a bad back', 'Harrow deal', 'private'],
      ['quill | launch | in May', 'Quill'],
    ]);
    expect(await env.forgetThing('Harrow deal')).toHaveLength(3);
    today(31);
    expect(await found(env, /harrow deal/)).not.toEqual([]);

    expect((await env.sweep(31)).erased).toBe(3);

    expect(await found(env, /harrow|takeover|priya|bad back/)).toEqual([]);
    expect(await env.doc()).toMatchObject({ things: [{ name: 'Quill' }], loose: [], forgotten: [] });
    expect(says(await env.sorted())).toEqual({ Quill: ['About in May.'] });
  });

  // Right after the sweep: nobody has looked at the page, so no pass has seen it.
  describe('a name only the erased memory explains goes with it', () => {
    const TAKEOVER: Learned = ['harrow | plan | a takeover', 'Harrow takeover'];
    const PRIYA: Learned = ['harrow | contact | Priya', 'Harrow takeover'];
    const close = (env: PagesEnv, id: string, how: object): Promise<unknown> =>
      env.h.bus.call('memory:facts:supersede', env.ctx(), { ids: [id], ...how });
    const idOf = async (env: PagesEnv, value: string): Promise<string> => (await env.rows()).find((row) => row.value === value)!.id;

    it.each<[string, Learned, (env: PagesEnv) => Promise<unknown>]>([
      ['one in use is left', PRIYA, async () => undefined],
      ['one for search only is left', ['harrow | mood | a bad back', 'Harrow takeover', 'private'], async () => undefined],
      ['one for search only is left, and has the word', ['harrow | mood | glad of the takeover', 'Harrow takeover', 'private'], async () => undefined],
      ['one that was never right is left', PRIYA, async (env) => close(env, await idOf(env, 'Priya'), { neverTrue: true })],
      ['one that was replaced is left', PRIYA, async (env) => close(env, await idOf(env, 'Priya'), { by: await idOf(env, 'in May') })],
      ['one that was forgotten later is left', PRIYA, async (env) => env.forgetValue('Priya')],
    ])('%s', async (_what, other, then) => {
      const env = await withPages([TAKEOVER, other, ['quill | launch | in May', 'Quill']]);
      await env.forgetValue('a takeover');
      today(2);
      await then(env);
      today(31);
      expect(await found(env, /harrow takeover/)).not.toEqual([]);

      expect((await env.sweep(31)).erased).toBe(1);

      expect(await found(env, /harrow takeover/)).toEqual([]);
      expect(JSON.stringify(await env.doc())).not.toContain('takeover');
      expect((await env.doc())!.things.map(({ name }) => name)).toContain('Quill');
    });

    // Nobody can tell any more whether what ended it was right, so the page wouldn't show the name either.
    it('also when the memory it came from is there, and what replaced that is erased', async () => {
      const env = await withPages([]);
      const plan = { about: 'harrow', relation: 'plan', slot: 'plan', ownerUserId: ALICE };
      const record = async (value: string, more: { provenance: 'human' | 'extracted'; sourceRole?: 'assistant' }): Promise<string> =>
        (await engineRecord(env.h.bus, env.ctx(), [{ ...plan, value, when: new Date().toISOString(), ...more }])).records[0]!.id;
      env.table['a takeover'] = { page: 'Customers and partners', thing: 'Harrow takeover' };
      await close(env, await record('a merger', { provenance: 'extracted' }), { neverTrue: true });
      today(1);
      const from = await record('a takeover', { provenance: 'extracted' });
      await env.learn(PRIYA);
      await env.sorted();
      today(2);
      await env.forget([await record('a merger', { provenance: 'human' })]);
      today(3);
      // Never shown: it was never right.
      const by = await record('a merger', { provenance: 'extracted', sourceRole: 'assistant' });
      today(4);
      await record('on its own', { provenance: 'human' });
      expect((await env.rows()).find(({ id }) => id === from)).toMatchObject({ closedBy: by });
      today(33);

      expect((await env.sweep(33)).erased).toBe(3);

      expect(await env.values()).toEqual(['Priya', 'a takeover', 'on its own']);
      expect(await found(env, /harrow takeover/)).toEqual([]);
    });

    it('also from its entry when it was forgotten whole, and one of its memories has to stay longer', async () => {
      const env = await withPages([]);
      const role = { about: 'harrow', relation: 'role', slot: 'role', value: 'a client', ownerUserId: ALICE };
      const record = async (more: { when: string; provenance?: 'human'; sourceRole?: 'assistant' }): Promise<string> =>
        (await engineRecord(env.h.bus, env.ctx(), [{ ...role, ...more }])).records[0]!.id;
      env.table['a client'] = { page: 'Customers and partners', thing: 'Harrow takeover' };
      await close(env, await record({ when: '2026-01-01T00:00:00Z' }), { neverTrue: true });
      const client = await record({ when: '2026-02-01T00:00:00Z', provenance: 'human' });
      const [takeover] = await env.learn(TAKEOVER);
      await env.sorted();
      expect((await env.forgetThing('Harrow takeover')).sort()).toEqual([takeover!, client].sort());
      expect((await env.doc())!.forgotten).toMatchObject([{ thing: 'Harrow takeover' }]);
      // Only the never-right one hides this, and that would go with the Forget. So the Forget waits.
      await record({ when: '2026-04-01T00:00:00Z', sourceRole: 'assistant' });
      today(31);

      await env.sweep(31);

      expect((await env.rows()).map(({ id }) => id)).toContain(client);
      expect(await env.values()).not.toContain('a takeover');
      expect(await found(env, /takeover/)).toEqual([]);
      expect((await env.doc())!.forgotten).toEqual([]);
    });
  });

  // The writer reads all memories of a thing, and may put an ordinary word of one into a sentence on another.
  describe('a word of it in a sentence on another memory', () => {
    const TAKEOVER: Learned = ['fellside | plan | a takeover in spring', 'Fellside'];
    const PRIYA: Learned = ['fellside | contact | Priya', 'Fellside'];
    const SEATS: Learned = ['fellside | seats | twelve', 'Fellside'];
    const BORROWED = 'Priya handles the takeover.';
    /** What the writer says about each value; else "About <value>.". */
    const write = (env: PagesEnv, texts: Record<string, string>): void => {
      env.model.say = ({ step, values }) =>
        step === 'write'
          ? JSON.stringify({
              sentences: values.map((value, at) => ({ text: texts[value] ?? `About ${value}.`, notes: [at + 1] })),
              left: [],
              over: false,
            })
          : undefined;
    };
    /** Each memory with its own sentence, and the takeover also in Priya's. */
    async function borrowed(memories: Learned[], texts: Record<string, string> = {}): Promise<PagesEnv> {
      const env = await withPages([]);
      write(env, { Priya: BORROWED, ...texts });
      await env.learn(...memories);
      expect(Object.values(says(await env.sorted())).flat()).toContain(BORROWED);
      return env;
    }

    it('goes with it, and the next pass writes that one again', async () => {
      const env = await borrowed([TAKEOVER, PRIYA, SEATS]);
      await env.forgetValue('a takeover in spring');
      await env.sorted();
      today(31);
      expect(await found(env, /priya handles the takeover/)).not.toEqual([]);

      expect((await env.sweep(31)).erased).toBe(1);

      expect(await found(env, /takeover|spring/)).toEqual([]);
      expect(says(await env.page())).toEqual({ Fellside: ['About twelve.', '+ Priya'] });
      write(env, {});
      expect(says(await env.sorted())).toEqual({ Fellside: ['About Priya.', 'About twelve.'] });
      expect(JSON.stringify(env.h.logs)).not.toMatch(/takeover|Priya|Fellside/);
    });

    it('goes too when that memory has another heading by now', async () => {
      const env = await borrowed([TAKEOVER, PRIYA]);
      const takeover = (await env.rows()).find(({ value }) => value === 'a takeover in spring')!.id;
      // As after a correction there, when not all of it had a new home.
      await changePagesDoc(env.h.bus, env.ctx(), AGENT, (now) => {
        const [fellside] = now!.things;
        const sentences = fellside!.sentences.filter(({ ids }) => !ids.includes(takeover));
        const left = { ...fellside!, sentences, moved: [takeover] };
        return { ...now!, things: [left, { ...left, id: 'plans', name: 'Spring', sentences: [], left: [takeover], moved: [] }] };
      });
      await env.forgetValue('a takeover in spring');
      today(31);
      expect((await env.sweep(31)).erased).toBe(1);
      expect(await found(env, /takeover|spring/)).toEqual([]);
      expect((await env.doc())!.things).toMatchObject([{ name: 'Fellside', lost: true, moved: [] }]);
    });

    it.each<[string, Learned[]]>([
      ['a memory that stays there has it too', [TAKEOVER, PRIYA, ['fellside | mood | glad of the takeover', 'Fellside']]],
      [
        'it is in the name that stays',
        [
          ['fellside | plan | a takeover in spring', 'Fellside takeover'],
          ['fellside | contact | Priya', 'Fellside takeover'],
          ['fellside | mood | glad of the takeover', 'Fellside takeover'],
        ],
      ],
    ])('stays when %s', async (_what, memories) => {
      const env = await borrowed(memories);
      const name = memories[0]![1];
      await env.forgetValue('a takeover in spring');
      today(31);

      expect((await env.sweep(31)).erased).toBe(1);

      expect(says(await env.page())).toEqual({ [name]: [BORROWED, 'About glad of the takeover.'] });
      expect(await found(env, /spring/)).toEqual([]);
    });

    it('goes, though a memory of another thing has it', async () => {
      const env = await borrowed([TAKEOVER, PRIYA, ['quill | mood | wary of the takeover', 'Quill']]);
      await env.forgetValue('a takeover in spring');
      today(31);

      expect((await env.sweep(31)).erased).toBe(1);

      // Before anybody looks: that starts a pass, and this writer says it again.
      expect(await found(env, /priya handles/)).toEqual([]);
      expect(says(await env.page())).toEqual({ Fellside: ['(Priya)'], Quill: ['About wary of the takeover.'] });
    });

    // No page may repeat what is for search only, so that is no reason for a word to stay on one.
    it('goes, though one there that is for search only has it', async () => {
      const env = await borrowed([TAKEOVER, PRIYA, ['fellside | mood | sick of the takeover', 'Fellside', 'private']]);
      expect((await env.doc())!.things).toMatchObject([{ name: 'Fellside', aside: [expect.any(String)] }]);
      await env.forgetValue('a takeover in spring');
      today(31);

      expect((await env.sweep(31)).erased).toBe(1);

      expect(await found(env, /priya handles/)).toEqual([]);
      expect(await env.values()).toEqual(['Priya', 'sick of the takeover']);
      expect(says(await env.page())).toEqual({ Fellside: ['(Priya)'] });
    });

    it('goes with the last memory there that has it', async () => {
      const env = await borrowed([TAKEOVER, PRIYA, ['fellside | mood | glad of the takeover', 'Fellside']]);
      await env.forgetValue('a takeover in spring');
      today(10);
      await env.forgetValue('glad of the takeover');
      today(31);
      expect((await env.sweep(31)).erased).toBe(1);
      expect(says(await env.page())).toEqual({ Fellside: [BORROWED] });
      today(41);
      expect((await env.sweep(41)).erased).toBe(1);
      expect(await found(env, /takeover/)).toEqual([]);
    });

    it('goes too when only a name that goes has it', async () => {
      const env = await borrowed([
        ['harrow | plan | a takeover', 'Harrow takeover'],
        ['harrow | contact | Priya', 'Harrow takeover'],
      ]);
      await env.forgetValue('a takeover');
      today(10);
      // It keeps its place and its sentence, for the Undo.
      const priya = await env.forgetValue('Priya');
      today(31);

      expect((await env.sweep(31)).erased).toBe(1);

      expect(await found(env, /takeover/)).toEqual([]);
      expect(JSON.stringify(await env.doc())).toContain(priya);
    });

    // An older version, which doesn't know the document, has erased it while it ran.
    it('goes too when the document still has an id without a row', async () => {
      const env = await borrowed([TAKEOVER, PRIYA, SEATS]);
      const seats = await env.forgetValue('twelve');
      await env.forgetValue('a takeover in spring');
      await eraseForGood(env.h.bus, env.ctx(), [seats]);
      expect(JSON.stringify(await env.doc())).toContain(seats);
      today(31);

      expect(await env.sweep(31)).toEqual({ agents: 1, erased: 1, failed: 0 });

      expect(await found(env, /takeover|spring/)).toEqual([]);
      expect(says(await env.sorted())).toEqual({ Fellside: [BORROWED] });
    });

    it('stays in another thing', async () => {
      const env = await borrowed([TAKEOVER, PRIYA, ['quill | launch | in May', 'Quill']], { 'in May': 'It waits for the takeover.' });
      await env.forgetValue('a takeover in spring');
      today(31);

      await env.sweep(31);

      expect(says(await env.page())).toEqual({ Fellside: ['(Priya)'], Quill: ['It waits for the takeover.'] });
    });

    it.each([
      ['the erase worked', false],
      // The document has let go of it, and the memory is still there.
      ['the erase failed, and the next sweep does it', true],
    ])('once only, when %s: then the writer may use the word', async (_what, fails) => {
      const env = await borrowed([TAKEOVER, PRIYA, SEATS, ['quill | launch | in May', 'Quill']]);
      await env.forgetValue('a takeover in spring');
      today(5);
      await env.forgetValue('in May');
      today(6);
      await env.forgetValue('twelve');
      today(31);
      if (fails) breakCall(env.h, 'memory:facts:erase');
      expect((await env.sweep(31)).erased).toBe(fails ? 0 : 1);
      vi.restoreAllMocks();
      expect(await found(env, /priya handles the takeover/)).toEqual([]);

      // By itself: nothing it reads has the word.
      expect(says(await env.sorted())).toEqual({ Fellside: [BORROWED] });
      const calls = env.h.anthropicCalls.length;
      // Another thing loses a memory, and then this one does.
      for (const n of [32, 35, 36]) {
        today(n);
        await env.sweep(n);
        expect(says(await env.sorted()), `day ${n}`).toEqual({ Fellside: [BORROWED] });
      }
      expect(await env.values()).toEqual(['Priya']);
      expect(env.h.anthropicCalls).toHaveLength(calls);
    });
  });

  it('Undo on day 29 still brings back the sentence', async () => {
    const env = await onTwo();
    const id = await env.forgetValue('moving to Marrowgate');
    await env.sweep(29);
    today(29);
    expect(await env.unforget([id])).toEqual([id]);
    expect(says(await env.page())).toEqual({ Fellside: ['Priya plans the move to Marrowgate.', 'It has twelve seats.'] });
  });

  it('Undo during the sweep wins: the memory stays, and is sorted again', async () => {
    const env = await onTwo();
    const id = await env.forgetValue('moving to Marrowgate');
    today(31);
    let doc: PagesDoc | undefined;
    duringCall(env.h, 'memory:facts:erase', async () => {
      doc = await env.doc();
      await env.unforget([id]);
    });

    expect((await env.sweep(31)).erased).toBe(0);

    expect(doc!.things).toMatchObject([{ name: 'Fellside', sentences: [{ text: 'It has twelve seats.' }] }]);

    expect(says(await env.sorted())).toEqual({ Fellside: ['About moving to Marrowgate.', 'About Priya.', 'About twelve.'] });
    expect(await env.sorted()).toMatchObject({ sorting: 'idle', unsorted: 0 });
  });

  it.each<[string, string, (input: unknown) => boolean, number]>([
    ['the document cannot be written', 'storage:set', keyStartsWith(PAGES), 1],
    ['the document cannot be read', 'storage:get', keyStartsWith(PAGES), 1],
    // The sweep reads the whole memory once before.
    ['the memories cannot be read for it', 'memory:facts:scan', (input) => (input as { retracted?: true }).retracted === undefined, 2],
  ])('%s: nothing is erased this time, and the next sweep does both', async (_what, hook, isIt, nth) => {
    const env = await onTwo();
    await env.forgetValue('moving to Marrowgate');
    today(31);
    const stored = env.store.values.get(PAGES);
    let seen = 0;
    const broke = breakCall(env.h, hook, { when: (input, ctx) => ctx.sessionId === 'memory-erase' && isIt(input) && (seen += 1) === nth });

    expect(await env.sweep(31)).toEqual({ agents: 1, erased: 0, failed: 1 });

    expect(broke.hit()).toBe(1);
    expect(env.store.values.get(PAGES)).toBe(stored);
    expect(await env.values()).toEqual(['Priya', 'moving to Marrowgate', 'twelve']);
    expect(eventsNamed(env.h.logs, 'memory_erase_failed').map((e) => e.bindings)).toEqual([
      { agentId: AGENT, stage: 'snapshots', errorName: 'Error' },
    ]);
    vi.restoreAllMocks();

    expect(await env.sweep(32)).toEqual({ agents: 1, erased: 1, failed: 0 });
    expect(await found(env, /marrowgate/)).toEqual([]);
    expect(JSON.stringify(env.h.logs)).not.toMatch(/Marrowgate|Priya/);
  });

  // The agent was shared, or no longer is, and nobody has looked since.
  it('a document made for other readers is cleaned too', async () => {
    const env = await onTwo();
    await env.forgetValue('moving to Marrowgate');
    today(31);
    const json = new TextDecoder().decode(env.store.values.get(PAGES));
    env.store.values.set(PAGES, new TextEncoder().encode(JSON.stringify({ ...(JSON.parse(json) as object), audience: 'shared' })));

    expect((await env.sweep(31)).erased).toBe(1);

    expect(await found(env, /marrowgate|priya plans/)).toEqual([]);
    expect(await env.doc()).toMatchObject({ audience: 'shared', things: [{ name: 'Fellside', sentences: [{ text: 'It has twelve seats.' }] }] });
    expect(eventsNamed(env.h.logs, 'memory_pages_unreadable')).toEqual([]);
  });

  describe('a document that nobody can read', () => {
    /** What was stored, made unreadable, with the forgotten memory's sentence still in it. */
    async function unreadable(change: (json: string) => string): Promise<PagesEnv> {
      const env = await onTwo();
      await env.forgetValue('moving to Marrowgate');
      today(31);
      const json = new TextDecoder().decode(env.store.values.get(PAGES));
      env.store.values.set(PAGES, new TextEncoder().encode(change(json)));
      expect(await env.doc()).toBeUndefined();
      expect(await found(env, /priya plans the move/)).not.toEqual([]);
      return env;
    }
    const ofAnotherVersion = (json: string): string => JSON.stringify({ ...(JSON.parse(json) as object), v: 0 });

    it.each<[string, (json: string) => string]>([
      ['of another version', ofAnotherVersion],
      ['cut off', (json) => json.slice(0, -1)],
    ])('%s: it goes, and the next pass makes a new one', async (_what, change) => {
      const env = await unreadable(change);

      expect(await env.sweep(31)).toEqual({ agents: 1, erased: 1, failed: 0 });

      expect(env.store.values.has(PAGES)).toBe(false);
      expect(await found(env, /marrowgate|priya plans/)).toEqual([]);
      expect(eventsNamed(env.h.logs, 'memory_pages_unreadable')).toMatchObject([
        { level: 'warn', bindings: { agentId: AGENT, code: 'pages-unreadable' } },
      ]);
      expect(says(await env.sorted())).toEqual({ Fellside: ['About Priya.', 'About twelve.'] });
      expect(JSON.stringify(env.h.logs)).not.toMatch(/Marrowgate|Priya|Fellside/);
    });

    it.each([
      ['the store cannot read it', 'storage:get'],
      ['it cannot be deleted', 'storage:delete'],
    ])('%s: it stays, nothing is erased this time, and the next sweep does both', async (_what, hook) => {
      const env = await unreadable(ofAnotherVersion);
      const stored = env.store.values.get(PAGES);
      const broke = breakCall(env.h, hook, { when: (input, ctx) => ctx.sessionId === 'memory-erase' && keyStartsWith(PAGES)(input) });

      expect(await env.sweep(31)).toEqual({ agents: 1, erased: 0, failed: 1 });

      expect(broke.hit()).toBe(1);
      expect(env.store.values.get(PAGES)).toBe(stored);
      expect(await env.values()).toContain('moving to Marrowgate');
      expect(eventsNamed(env.h.logs, 'memory_pages_unreadable')).toEqual([]);
      vi.restoreAllMocks();

      expect(await env.sweep(32)).toEqual({ agents: 1, erased: 1, failed: 0 });
      expect(await found(env, /marrowgate|priya plans/)).toEqual([]);
    });
  });

  // Whoever comes second, at whatever moment, and also between two saves of the pass.
  it.each([
    ['a sweep at any call of a pass', 'memory-pages'],
    ['a pass at any call of a sweep', 'memory-erase'],
  ])('%s: nothing erased comes back', async (_what, first) => {
    let nth = 1;
    for (; ; nth += 1) {
      today(0);
      const env = await onTwo();
      const id = await env.forgetValue('moving to Marrowgate');
      today(31);
      await env.learn(['fellside | office | Leeds', 'Fellside'], ['quill | launch | in May', 'Quill']);
      const [sweep, look] = [() => env.sweep(31), () => env.sorted()];
      const second = atCall(env.h, first, nth, first === 'memory-pages' ? sweep : look);

      await (first === 'memory-pages' ? look : sweep)();
      const wasThere = await second();
      vi.restoreAllMocks();
      if (!wasThere) break;

      expect(await env.values(), `call ${nth}`).toEqual(['Leeds', 'Priya', 'in May', 'twelve']);
      expect(await found(env, /marrowgate|priya plans/), `call ${nth}`).toEqual([]);
      const page = await env.sorted();
      expect(says(page), `call ${nth}`).toEqual({
        Fellside: ['About Priya.', 'About twelve.', 'About Leeds.'],
        Quill: ['About in May.'],
      });
      expect(await found(env, /marrowgate|priya plans/), `call ${nth}`).toEqual([]);
      expect(JSON.stringify(await env.doc()), `call ${nth}`).not.toContain(id);
      expect(eventsNamed(env.h.logs, 'memory_erase_failed')).toEqual([]);
      await env.h.teardown();
    }
    expect(nth).toBeGreaterThan(8);
  });

  it("a sweep leaves an agent's document alone when nothing of it is due, and makes none", async () => {
    const env = await withPages(FELLSIDE, [AGENT, OTHER]);
    env.agentIds.push(OTHER, 'agent-3');
    const theirs = env.store.values.get(`memory:pages:${OTHER}`);
    await env.forgetValue('moving to Marrowgate');
    await env.forget([await env.save('Quillfern', 'agent-3')], 'agent-3');

    expect((await env.sweep(31)).erased).toBe(2);

    expect(env.store.values.get(`memory:pages:${OTHER}`)).toBe(theirs);
    expect(env.store.values.has('memory:pages:agent-3')).toBe(false);
  });

  // Two things are left to do for one erased memory: a note, so that the agent still asks, and its words off the page.
  describe('and the notes that make the agent ask', () => {
    const ASKS = { ok: false, error: 'forbidden', message: expect.stringContaining('Ask them whether to remember it again') };
    const note = (env: Env): Promise<unknown> =>
      env.h.bus.call(MEMORY_NOTE_TOOL_HOOK, env.ctx(), {
        input: { about: 'fellside', relation: 'plan', value: 'moving to Marrowgate', asked: true },
      });

    it('both are done, for a thing forgotten whole too, and the sort never sees the notes', async () => {
      const env = await withPages([...FELLSIDE, ['quill | launch | in May', 'Quill']]);
      await env.forgetThing('Fellside');
      today(31);
      expect(await env.sweep(31)).toEqual({ agents: 1, erased: 3, failed: 0 });
      expect(env.notes()).toBe(3);
      expect(await found(env, /marrowgate|priya|fellside/)).toEqual([]);

      // It names a thing that was forgotten as a whole, so the question is the wider one.
      expect(await note(env)).toMatchObject({ ...ASKS, message: expect.stringContaining('Ask them whether you may remember things about it again') });
      const before = env.h.anthropicCalls.length;
      await env.learn(['birch | launch | in June', 'Birch']);
      expect(says(await env.sorted())).toEqual({ Quill: ['About in May.'], Birch: ['About in June.'] });
      const sent = JSON.stringify(env.h.anthropicCalls.slice(before).map(({ messages }) => messages));
      expect(sent).toContain('in June');
      expect(sent).not.toMatch(/Marrowgate|Priya|[Ff]ellside|memory:forgotten/);
      expect(await found(env, /marrowgate|priya|fellside/)).toEqual([]);

      await nextMessage(env.h.bus, env.ctx());
      expect(await note(env)).toEqual({ ok: true });
      expect(await env.values()).toContain('moving to Marrowgate');
    });

    it.each<[string, string, (input: unknown) => boolean]>([
      ['the note', 'storage:set', keyStartsWith('memory:forgotten:')],
      ['the page', 'storage:set', keyStartsWith(PAGES)],
      ['the memory itself', 'memory:facts:erase', () => true],
    ])('when %s fails, the memory stays and still asks, and the next sweep does all of it', async (_what, hook, when) => {
      const env = await onTwo();
      await env.forgetValue('moving to Marrowgate');
      today(31);
      const broke = breakCall(env.h, hook, { when });
      expect(await env.sweep(31)).toEqual({ agents: 1, erased: 0, failed: 1 });
      expect(broke.hit()).toBe(1);
      vi.restoreAllMocks();
      expect(await env.values()).toContain('moving to Marrowgate');
      expect(await note(env)).toMatchObject(ASKS);

      expect(await env.sweep(32)).toEqual({ agents: 1, erased: 1, failed: 0 });
      expect(env.notes()).toBe(1);
      expect(await found(env, /marrowgate|priya plans/)).toEqual([]);
      expect(await note(env)).toMatchObject(ASKS);
    });

    it.each<[string, string | undefined, string]>([
      ['nothing fails', undefined, ''],
      ['the notes cannot be deleted', 'storage:list-prefix', 'memory:forgotten:'],
      ['the page cannot be deleted', 'storage:delete', 'memory:pages:'],
    ])('a deleted agent leaves neither, also after a failure of one of them: %s', async (_what, hook, prefix) => {
      const env = await onTwo();
      const id = await env.forgetValue('moving to Marrowgate');
      await env.snapshot([id]);
      today(31);
      await env.sweep(31);
      await env.forgetValue('Priya');
      expect(env.notes()).toBe(1);
      expect(env.store.values.has(PAGES)).toBe(true);
      expect(env.store.values.has(`memory:forgotten-key:${AGENT}`)).toBe(true);
      const broke = hook === undefined ? undefined : breakCall(env.h, hook, { when: keyStartsWith(prefix) });

      env.agentIds.length = 0;
      await env.h.bus.fire('agents:deleted', env.h.ctx({ agentId: 'whoever-asked' }), { agentId: AGENT });

      expect(broke?.hit() ?? 1).toBe(1);
      const left = [...env.store.values.keys()].filter((key) => key.includes(AGENT));
      // The one that failed is all that may be left (the notes with their key), and the next sweep takes it.
      expect(left.every((key) => hook !== undefined && key.startsWith(prefix.slice(0, -1))), left.join()).toBe(true);
      vi.restoreAllMocks();
      await env.sweep(32);
      expect([...env.store.values.keys()].filter((key) => key.includes(AGENT))).toEqual([]);
    });
  });

  describe('of a deleted agent', () => {
    const gone = (env: PagesEnv, agentId: unknown = AGENT): Promise<unknown> =>
      env.h.bus.fire('agents:deleted', env.h.ctx({ agentId: 'whoever-asked' }), { agentId });
    const turns = async (): Promise<void> => {
      for (let n = 0; n < 5; n += 1) await new Promise((resolve) => setImmediate(resolve));
    };
    /** A pass whose first call has no answer until `answer` is called. */
    async function during(): Promise<{ env: PagesEnv; calls: number; answer: () => void }> {
      const env = await onTwo();
      today(1);
      await env.learn(['fellside | office | Leeds', 'Fellside']);
      let answer = (): void => undefined;
      env.model.say = () => new Promise((resolve) => (answer = () => resolve(undefined)));
      const before = env.h.anthropicCalls.length;
      await env.page();
      await vi.waitFor(() => expect(env.h.anthropicCalls).toHaveLength(before + 1));
      return { env, calls: before + 1, answer: () => answer() };
    }

    it('an agent deleted during a pass leaves no document', async () => {
      const { env, calls, answer } = await during();
      expect(env.store.values.has(PAGES)).toBe(true);

      // It doesn't wait for the call that is out.
      await gone(env);
      expect(env.store.values.has(PAGES)).toBe(false);

      answer();
      await turns();
      expect((await env.page()).sorting).toBe('idle');
      expect(env.h.anthropicCalls).toHaveLength(calls);
      expect(env.store.values.has(PAGES)).toBe(false);
    });

    it('its pass ends before anything is cleaned up', async () => {
      const { env, calls, answer } = await during();
      let release = (): void => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      duringCall(env.h, 'storage:list-prefix', () => held);
      const cleaning = gone(env);
      answer();
      await turns();
      expect(env.h.anthropicCalls).toHaveLength(calls);
      release();
      await cleaning;
      expect(env.store.values.has(PAGES)).toBe(false);
    });

    it('only that one, and nobody when it does not say which', async () => {
      const env = await withPages(FELLSIDE, [AGENT, OTHER]);
      const theirs = env.store.values.get(`memory:pages:${OTHER}`);
      await gone(env, 7);
      expect(env.store.values.has(PAGES)).toBe(true);
      await gone(env);
      expect(env.store.values.has(PAGES)).toBe(false);
      expect(env.store.values.get(`memory:pages:${OTHER}`)).toBe(theirs);
    });

    // The Undo may still change memory when it begins, and says what it took back once the agent is gone.
    it('an Undo that was under way writes no document', async () => {
      const env = await withPages(FELLSIDE);
      const { id } = (await env.rows()).find((row) => row.value === 'Priya')!;
      const fix = undoOf(await env.h.correct({ ids: [id], value: 'Sam' }, env.ctx()));
      const real = env.h.bus.call.bind(env.h.bus);
      let left: boolean | undefined;
      vi.spyOn(env.h.bus, 'call').mockImplementation(async (name, ctx, input) => {
        const answer = await real(name, ctx, input);
        if (name === 'memory:facts:revert') {
          await gone(env);
          left = env.store.values.has(PAGES);
        }
        return answer;
      });

      await env.h.uncorrect(fix, env.ctx());

      expect(left).toBe(false);
      expect(env.store.values.has(PAGES)).toBe(false);
      expect(eventsNamed(env.h.logs, 'memory_pages_write_failed')).toEqual([]);
    });

    it("a document that can't be deleted goes with the next sweep", async () => {
      const env = await withPages(FELLSIDE);
      env.agentIds.length = 0;
      breakCall(env.h, 'storage:delete', { when: keyStartsWith(PAGES) });
      await gone(env);
      expect(env.store.values.has(PAGES)).toBe(true);
      expect(eventsNamed(env.h.logs, 'memory_erase_failed').map((e) => e.bindings)).toEqual([
        { agentId: AGENT, stage: 'deleted-pages', errorName: 'Error' },
      ]);
      vi.restoreAllMocks();

      expect(await env.sweep(1)).toEqual({ agents: 0, erased: 0, failed: 0 });

      expect(env.store.values.has(PAGES)).toBe(false);
      expect(JSON.stringify(env.h.logs)).not.toMatch(/Marrowgate|Priya|Fellside/);
    });

    it('deleted at any call of a sweep', async () => {
      let nth = 1;
      for (; ; nth += 1) {
        today(0);
        const env = await onTwo();
        await env.forgetValue('moving to Marrowgate');
        today(31);
        const second = atCall(env.h, 'memory-erase', nth, () => gone(env));
        await env.sweep(31);
        const wasThere = await second();
        vi.restoreAllMocks();
        if (!wasThere) break;
        expect(env.store.values.has(PAGES), `call ${nth}`).toBe(false);
        await env.h.teardown();
      }
      expect(nth).toBeGreaterThan(8);
    });
  });
});
