import type { AgentContext, LlmCallInput } from '@ax/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { heedForgets } from '../changes.js';
import { eraseForgotten } from '../erase.js';
import { scanFacts } from '../facts-scan.js';
import { namesOf } from '../held-names.js';
import { hold } from '../holds.js';
import type { MemoryForgetThingOutput, MemoryPagesOutput } from '../types.js';
import { ALICE, capturingLogger, engineRecord, eventsNamed, makeMemoryHarness, type MemoryHarness, type MemoryHarnessOptions } from './harness.js';
import { registerNoteStorage, type NoteStore } from './notes-harness.js';
import { pagesModel, type Placed } from './pages-model.js';

const AGENT = 'agent-1';
const DAY = 24 * 60 * 60 * 1000;

let harness: MemoryHarness | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await harness?.teardown();
  harness = undefined;
  vi.useRealTimers();
});

type Fact = readonly [about: string, relation: string, value: string];
const HARROWGATE: Fact[] = [
  ['user', 'works_with', 'Harrowgate Foods, a customer'],
  ['harrowgate_foods', 'pays', '£48,000 a year'],
  ['Ines Calloway', 'role', 'Contact at Harrowgate Foods'],
];
const ORBELL: Fact[] = [['orbell', 'sells', 'route planning']];

interface Env {
  h: MemoryHarness;
  store: NoteStore;
  ctx: (conversationId?: string, userId?: string) => AgentContext;
  forgetThing: (name: string, c?: AgentContext) => Promise<string[]>;
  undo: (ids: string[]) => Promise<void>;
  /** A chat after which the model answers with these. */
  chat: (...facts: Fact[]) => Promise<void>;
  open: () => Promise<string[]>;
  held: () => string[];
  headings: () => Promise<string[]>;
  /** Where the model puts a memory. */
  place: (value: string, thing: string) => void;
}

async function setup(things: Record<string, Fact[]> = { 'Harrowgate Foods': HARROWGATE, Orbell: ORBELL }, options: MemoryHarnessOptions = {}): Promise<Env> {
  const table: Record<string, Placed> = {};
  let answers: readonly Fact[] = [];
  const h = await makeMemoryHarness({ pages: { restMs: 1 } }, {
    anthropic: pagesModel(table),
    llm: async (_input: LlmCallInput) => ({
      text: JSON.stringify({ facts: answers.map(([subject, predicate, object]) => ({ network: 'world', subject, predicate, object, validStart: new Date().toISOString(), invalidatesPrevious: false })) }),
      stopReason: 'end_turn',
      usage: { inputTokens: 1, outputTokens: 1 },
    }),
    ...options,
  });
  harness = h;
  const store = registerNoteStorage(h.bus);
  const ctx: Env['ctx'] = (conversationId = 'conv-page', userId = ALICE) => h.ctx({ agentId: AGENT, conversationId, userId });
  const page = async (): Promise<MemoryPagesOutput> => {
    for (;;) {
      const now = await h.bus.call<Record<string, never>, MemoryPagesOutput>('memory:pages', ctx(), {});
      if (now.sorting !== 'working') return now;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  let minutes = 0;
  for (const [thing, facts] of Object.entries(things)) for (const [, , value] of facts) table[value] = { page: 'Customers and partners', thing };
  await engineRecord(h.bus, ctx(), Object.values(things).flat().map(([about, relation, value]) => ({ about: about === 'user' ? `user:${ALICE}` : about, relation, value, when: new Date(Date.now() - DAY + (minutes += 1) * 60_000).toISOString(), ownerUserId: ALICE })));
  await page();
  let chats = 0;
  return {
    h, store, ctx,
    place: (value, thing) => void (table[value] = { page: 'Customers and partners', thing }),
    forgetThing: async (name, c = ctx()) => {
      const { id: thing } = (await page()).topics.flatMap((topic) => topic.things).find((one) => one.name === name)!;
      return (await h.bus.call<unknown, MemoryForgetThingOutput>('memory:forget-thing', c, { thing })).ids;
    },
    undo: async (ids) => void (await h.unforget({ ids }, ctx())),
    chat: async (...facts) => {
      answers = facts;
      for (const [about, , value] of facts) table[value] ??= { page: 'Customers and partners', thing: about === 'user' ? 'You' : 'Harrowgate Foods' };
      const c = ctx(`conv-${(chats += 1)}`);
      await h.bus.fire('chat:end', c, { outcome: { kind: 'complete', messages: [{ role: 'user', content: facts.map((f) => f.join(' ')).join('. ') }] } });
      await h.settleObserver();
    },
    open: async () => (await scanFacts(h.bus, ctx(), {})).filter((row) => row.until === undefined).map((row) => row.value).sort(),
    held: () => [...store.values.keys()].filter((key) => key.startsWith('memory:held:')),
    headings: async () => (await page()).topics.flatMap(({ things: some }) => some.map(({ name }) => name)).sort(),
  };
}

const SAID_AGAIN: Fact[] = [
  ['user', 'has_contract_worth', '£48,000 a year with Harrowgate Foods'],
  ['ines_calloway', 'works_at', 'Harrowgate Foods'],
  ['harrowgate', 'renews', 'in May'],
];

describe('"Forget all of" and the chats after it', () => {
  it('nothing new that names it is learned, and its heading stays away', async () => {
    const env = await setup();
    await env.forgetThing('Harrowgate Foods');
    await env.chat(...SAID_AGAIN, ['user', 'likes', 'green tea']);
    expect(await env.open()).toEqual(['green tea', 'route planning']);
    expect(await env.headings()).not.toContain('Harrowgate Foods');
    const [run] = eventsNamed(env.h.logs, 'memory_observer_run').slice(-1);
    expect(run!.bindings).toMatchObject({ retracted: 3, recorded: 1 });
    expect(JSON.stringify(env.h.logs)).not.toMatch(/harrowgate|calloway/i);
    expect([...env.store.values.values()].map((v) => Buffer.from(v).toString('latin1')).join('\n')).not.toMatch(/harrowgate"/i);
  });

  it.each<[string, Record<string, Fact[]>, Fact, boolean]>([
    ['another heading has the short form', { 'Harrowgate Foods': HARROWGATE, 'Harrowgate renewal': [['renewal', 'due', 'in June']] }, ['user', 'has_call_with', 'Harrowgate on Thursday'], true],
    ['the rest of memory writes it small', { 'Green Valley Farms': [['green_valley_farms', 'sells', 'eggs']], Orbell: [['user', 'drinks', 'green tea']] }, ['user', 'painted', 'the Green Room'], true],
    ['its own memories write it small', { Cello: [['user', 'plays', 'cello in the evenings']], Orbell: ORBELL }, ['user', 'practises', 'cello on Thursdays'], false],
  ])('what it goes by depends on the page: %s', async (_why, things, fact, isLearned) => {
    const env = await setup(things);
    await env.forgetThing(Object.keys(things)[0]!);
    await env.chat(fact);
    expect((await env.open()).includes(fact[2])).toBe(isLearned);
  });

  it('Undo: it is learned again', async () => {
    const env = await setup();
    const ids = await env.forgetThing('Harrowgate Foods');
    expect(env.held()).toHaveLength(1);
    await env.undo(ids);
    expect(env.held()).toEqual([]);
    await env.chat(['harrowgate', 'renews', 'in May']);
    expect(await env.open()).toContain('in May');
  });

  it('"Forget this" holds nothing', async () => {
    const env = await setup();
    const row = (await scanFacts(env.h.bus, env.ctx(), {})).find(({ value }) => value === '£48,000 a year')!;
    await env.h.forget({ ids: [row.id] }, env.ctx());
    expect(env.held()).toEqual([]);
    await env.chat(['harrowgate', 'renews', 'in May']);
    expect(await env.open()).toContain('in May');
  });

  it('erased after 30 days, it is still held, and no stored byte has the name', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const env = await setup();
    env.h.bus.registerService('agents:list-ids', 'test', async () => ({ agentIds: [AGENT] }));
    await eraseForgotten(env.h.bus, { now: () => new Date(), logger: capturingLogger(env.h.logs) });
    await env.forgetThing('Harrowgate Foods');
    vi.setSystemTime(new Date(Date.now() + 31 * DAY));
    expect(await eraseForgotten(env.h.bus, { now: () => new Date(), logger: capturingLogger(env.h.logs) })).toMatchObject({ erased: 3 });
    expect([...env.store.values].map(([k, v]) => k + Buffer.from(v).toString('latin1')).join('\n')).not.toMatch(/harrowgate/i);
    await env.chat(...SAID_AGAIN);
    expect(await env.open()).toEqual(['route planning']);
  });

  it('a second press has an Undo of its own, and what the person types is saved all the same', async () => {
    const env = await setup();
    const first = await env.forgetThing('Harrowgate Foods');
    env.place('Harrowgate Foods monthly', 'Harrowgate Foods');
    await env.h.remember({ about: 'user', relation: 'invoices', value: 'Harrowgate Foods monthly' }, env.ctx());
    expect(await env.open()).toContain('Harrowgate Foods monthly');
    expect(env.held()).toHaveLength(1);
    const second = await env.forgetThing('Harrowgate Foods');
    expect(env.held()).toHaveLength(2);
    await env.undo(second);
    expect(env.held()).toHaveLength(1);
    await env.chat(['harrowgate', 'renews', 'in May']);
    expect(await env.open()).toEqual(['Harrowgate Foods monthly', 'route planning']);
    await env.undo(first);
    expect(env.held()).toEqual([]);
    await env.chat(['harrowgate', 'renews', 'in May']);
    expect(await env.open()).toContain('in May');
  });

  it('Undo that can not take the name back brings nothing back, and works the second time', async () => {
    const env = await setup();
    const ids = await env.forgetThing('Harrowgate Foods');
    env.store.broken.list = true;
    await expect(env.undo(ids)).rejects.toThrow();
    env.store.broken.list = false;
    expect(await env.open()).toEqual(['route planning']);
    expect(env.held()).toHaveLength(1);
    await env.undo(ids);
    expect(await env.open()).toHaveLength(4);
    expect(env.held()).toEqual([]);
  });

  it('Undo of one that only went along, because it says the same', async () => {
    const env = await setup();
    const { topics } = await env.h.bus.call<Record<string, never>, MemoryPagesOutput>('memory:pages', env.ctx(), {});
    const { id: thing } = topics.flatMap(({ things }) => things).find(({ name }) => name === 'Harrowgate Foods')!;
    // Nobody has sorted it yet, so it isn't under the heading.
    const { records } = await engineRecord(env.h.bus, env.ctx(), [{ about: `user:${ALICE}`, relation: 'works_with', value: 'Harrowgate Foods, a customer', when: new Date().toISOString(), ownerUserId: ALICE }]);
    const { ids } = await env.h.bus.call<unknown, MemoryForgetThingOutput>('memory:forget-thing', env.ctx(), { thing });
    expect(ids).toContain(records[0]!.id);
    await env.undo([records[0]!.id]);
    expect(env.held()).toEqual([]);
  });

  it('a lost key: no second one is made, and nothing is forgotten', async () => {
    const env = await setup();
    await env.forgetThing('Orbell');
    env.store.values.delete(`memory:forgotten-key:${AGENT}`);
    await expect(env.forgetThing('Harrowgate Foods')).rejects.toThrow('no key for them');
    expect(env.store.values.has(`memory:forgotten-key:${AGENT}`)).toBe(false);
    expect(await env.open()).toHaveLength(3);
  });

  it('the names of a deleted agent go, and of no other', async () => {
    const env = await setup();
    await env.forgetThing('Harrowgate Foods');
    const theirs = `memory:held:${AGENT}0:1`;
    env.store.values.set(theirs, Buffer.from('{}'));
    await env.h.bus.fire('agents:deleted', env.ctx(), { agentId: AGENT, ownerId: ALICE, ownerType: 'user' });
    await vi.waitFor(() => expect(env.held()).toEqual([theirs]));
    expect([...env.store.values.keys()].filter((key) => key.includes(`forgotten-key:${AGENT}`))).toEqual([]);
  });

  it('one that can not be read is left out, and said', async () => {
    const env = await setup();
    await env.forgetThing('Harrowgate Foods');
    env.store.values.set(`memory:held:${AGENT}:bad`, Buffer.from('not json'));
    await env.chat(['harrowgate', 'renews', 'in May'], ['user', 'likes', 'green tea']);
    expect(await env.open()).toEqual(['green tea', 'route planning']);
    expect(eventsNamed(env.h.logs, 'memory_forgotten_note_unreadable')[0]!.bindings).toEqual({ agentId: AGENT, unreadable: 1 });
  });

  it.each([['the name can not be written', 'storage:set', 'memory:held:'], ['the key can not be opened', 'decrypt', '']])('%s: nothing is forgotten', async (_w, hook, prefix) => {
    const env = await setup();
    if (hook === 'decrypt') {
      await env.forgetThing('Orbell');
      env.store.broken.decrypt = true;
    } else {
      const real = env.h.bus.call.bind(env.h.bus);
      vi.spyOn(env.h.bus, 'call').mockImplementation(async (name, c, input) => {
        if (name === hook && String((input as { key: string }).key).startsWith(prefix)) throw new Error('storage unavailable');
        return real(name, c, input);
      });
    }
    const before = await env.open();
    await expect(env.forgetThing('Harrowgate Foods')).rejects.toThrow();
    expect(await env.open()).toEqual(before);
  });

  it('the memories can not be forgotten: nothing is held', async () => {
    const env = await setup();
    const real = env.h.bus.call.bind(env.h.bus);
    vi.spyOn(env.h.bus, 'call').mockImplementation(async (name, c, input) => {
      if (name === 'memory:facts:supersede') throw new Error('store unavailable');
      return real(name, c, input);
    });
    await expect(env.forgetThing('Harrowgate Foods')).rejects.toThrow();
    expect(env.held()).toEqual([]);
  });

  it('a key that can not be opened: no model call, nothing is learned, and once it can be the same turns are', async () => {
    const h = await makeMemoryHarness({ incremental: { everyUserTurns: 1 } }, {
      llm: async () => ({
        text: JSON.stringify({ facts: [['harrowgate', 'renews', 'in May'], ['user', 'likes', 'green tea']].map(([subject, predicate, object]) => ({ network: 'world', subject, predicate, object, validStart: new Date().toISOString(), invalidatesPrevious: false })) }),
        stopReason: 'end_turn',
        usage: { inputTokens: 1, outputTokens: 1 },
      }),
    });
    harness = h;
    const store = registerNoteStorage(h.bus);
    const said = ['Harrowgate renews in May, and I like green tea.', 'Noted.'];
    h.bus.registerService('conversations:get', 'test', async () => ({
      turns: said.map((text, n) => ({ turnId: `${n}`, turnIndex: n, role: n % 2 === 0 ? 'user' : 'assistant', contentBlocks: [{ type: 'text', text }], createdAt: new Date(0).toISOString() })),
    }));
    const c = h.ctx({ agentId: AGENT, conversationId: 'conv-long', userId: ALICE });
    await hold(h.bus, c, ['m1'], namesOf({ name: 'Harrowgate Foods', gone: [], stays: [], headings: [] }));
    const pass = async (): Promise<string[]> => {
      await h.bus.fire('chat:end', c, { outcome: { kind: 'complete', messages: [] } });
      await h.settleObserver();
      return (await scanFacts(h.bus, c, {})).map((row) => row.value);
    };
    store.broken.decrypt = true;
    expect(await pass()).toEqual([]);
    expect(h.llmCalls).toHaveLength(0);
    store.broken.decrypt = false;
    // Nobody has said anything since.
    expect(await pass()).toEqual(['green tea']);
    expect(h.llmCalls).toHaveLength(1);
  });

  it('a chat in which something else was forgotten: both count, and a new Forget in it comes first', async () => {
    const at = new Date(Date.now() - 1_000).toISOString();
    const tea = { id: 'm1', about: 'user:u', relation: 'drinks', value: 'green tea', when: at };
    const forgets = [{ id: 'c1', at, kind: 'forgot' as const, before: [tea] }];
    let holds = async () => ({ over: ({ value }: { value: string }) => (value.includes('Harrowgate') ? ['k'] : []) });
    const { readable, savable } = heedForgets(async () => [...forgets], async () => [{ ...tea, until: at, recordedAt: at, provenance: 'extracted' }], () => holds());
    await readable([]);
    const said = ['green tea', 'Harrowgate on Thursday', 'runs on Fridays'].map((value) => ({ about: 'user:u', relation: 'said', value }));
    expect(await savable(said)).toEqual([said[2]]);
    forgets.push({ id: 'c2', at, kind: 'forgot', before: [] });
    holds = async () => { throw new Error('no key'); };
    expect(await savable(said)).toBeUndefined();
  });

  it('pressed while the model reads the chat', async () => {
    const env: Env = await setup(undefined, {
      llm: async () => {
        await env.forgetThing('Harrowgate Foods');
        return { text: JSON.stringify({ facts: [{ network: 'world', subject: 'harrowgate', predicate: 'renews', object: 'in May', validStart: new Date().toISOString(), invalidatesPrevious: false }] }), stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 } };
      },
    });
    await env.chat(['harrowgate', 'renews', 'in May']);
    expect(await env.open()).toEqual(['route planning']);
  });
});
