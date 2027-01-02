import { inspect } from 'node:util';
import { PluginError, type AgentContext, type LlmCallInput } from '@ax/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MEMORY_FIX_TOOL_HOOK } from '../change-tools.js';
import { heedForgets } from '../changes.js';
import { eraseForgotten } from '../erase.js';
import { scanFacts } from '../facts-scan.js';
import { isMissingCredential } from '../failure.js';
import { namesOf } from '../held-names.js';
import { hold } from '../holds.js';
import { MEMORY_NOTE_TOOL_HOOK } from '../note-tool.js';
import type { MemoryForgetThingOutput, MemoryPagesOutput } from '../types.js';
import { ALICE, aMoment, BOB, capturingLogger, engineRecord, eventsNamed, makeMemoryHarness, messageComesIn, nextMessage, replyIsOut, type MemoryHarness, type MemoryHarnessOptions } from './harness.js';
import { registerNoteStorage, type NoteStore } from './notes-harness.js';
import { pagesModel, type Placed } from './pages-model.js';

/** An error's message too, which JSON leaves out. */
const logged = (h: MemoryHarness): string => inspect(h.logs, { depth: null, showHidden: true });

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

const PRIYA = 'user-priya';
const PEOPLE: Record<string, string> = { [ALICE]: 'Alice Orme', [BOB]: 'Theo Marsh', [PRIYA]: 'Priya Nair' };
const authUser = (id: string): unknown => ({ id, email: null, displayName: PEOPLE[id], isAdmin: false });
/** Shared by Alice with Theo and Priya. */
const A_MEMBER: MemoryHarnessOptions = { agent: { ownerUserId: ALICE, shared: true, audience: 'list', members: new Set([BOB, PRIYA]) }, authUser };
/** And Theo owns it too. */
const AN_OWNER: MemoryHarnessOptions = { agent: { ...A_MEMBER.agent, coOwners: [BOB] }, authUser };
const THEO: Fact[] = [[`user:${BOB}`, 'prefers', 'short emails'], [`user:${BOB}`, 'role', 'runs the warehouse']];
const WITH_THEO = { 'Theo Marsh': THEO, Orbell: ORBELL };

interface Env {
  h: MemoryHarness;
  store: NoteStore;
  ctx: (conversationId?: string, userId?: string) => AgentContext;
  forgetThing: (name: string, c?: AgentContext) => Promise<string[]>;
  undo: (ids: string[]) => Promise<void>;
  /** A chat after which the model answers with these. Alice's, unless `speaker` says otherwise. */
  chat: (...facts: Fact[]) => Promise<void>;
  speaker: { id: string };
  open: () => Promise<string[]>;
  held: () => string[];
  headings: () => Promise<string[]>;
  /** Where the model puts a memory. */
  place: (value: string, thing: string, page?: string) => void;
  /** What the model says instead while it sorts. */
  model: { say?: Parameters<typeof pagesModel>[1] };
}

async function setup(things: Record<string, Fact[]> = { 'Harrowgate Foods': HARROWGATE, Orbell: ORBELL }, options: MemoryHarnessOptions = {}, topic?: string): Promise<Env> {
  const pageOf = (thing: string): string => topic ?? (/^(?:Theo|Alice)\b/.test(thing) ? 'People' : 'Customers and partners');
  const table: Record<string, Placed> = {};
  const model: Env['model'] = {};
  const speaker = { id: ALICE };
  let answers: readonly Fact[] = [];
  const h = await makeMemoryHarness({ pages: { restMs: 1 } }, {
    anthropic: pagesModel(table, (asked, call) => model.say?.(asked, call)),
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
  for (const [thing, facts] of Object.entries(things)) for (const [, , value] of facts) table[value] = { page: pageOf(thing), thing };
  await engineRecord(h.bus, ctx(), Object.values(things).flat().map(([about, relation, value]) => ({ about: about === 'user' ? `user:${ALICE}` : about, relation, value, when: new Date(Date.now() - DAY + (minutes += 1) * 60_000).toISOString(), ownerUserId: ALICE })));
  await page();
  let chats = 0;
  return {
    h, store, ctx, model, speaker,
    place: (value, thing, page = pageOf(thing)) => void (table[value] = { page, thing }),
    forgetThing: async (name, c = ctx()) => {
      const { id: thing } = (await page()).topics.flatMap((topic) => topic.things).find((one) => one.name === name)!;
      return (await h.bus.call<unknown, MemoryForgetThingOutput>('memory:forget-thing', c, { thing })).ids;
    },
    undo: async (ids) => void (await h.unforget({ ids }, ctx())),
    chat: async (...facts) => {
      answers = facts;
      for (const [about, , value] of facts) table[value] ??= { page: 'Customers and partners', thing: about === 'user' ? 'You' : 'Harrowgate Foods' };
      const c = ctx(`conv-${(chats += 1)}`, speaker.id);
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
    expect(logged(env.h)).not.toMatch(/harrowgate|calloway/i);
    expect([...env.store.values.values()].map((v) => Buffer.from(v).toString('latin1')).join('\n')).not.toMatch(/harrowgate"/i);
  });

  it.each<[string, Record<string, Fact[]>, Fact, boolean]>([
    ['another heading has the short form', { 'Harrowgate Foods': HARROWGATE, 'Harrowgate renewal': [['renewal', 'due', 'in June']] }, ['user', 'has_call_with', 'Harrowgate on Thursday'], true],
    ['the rest of memory writes it small', { 'Green Valley Farms': [['green_valley_farms', 'sells', 'eggs']], Orbell: [['user', 'drinks', 'green tea']] }, ['user', 'painted', 'the Green Room'], true],
    ['its own memories write it small', { Cello: [['user', 'plays', 'cello in the evenings']], Orbell: ORBELL }, ['user', 'practises', 'cello on Thursdays'], false],
    ['one of the family, filed as the person\'s own', { Mum: [['user_mum', 'prefers_cuisine', 'South Indian food']], Orbell: ORBELL }, ['user', 'plans', 'a birthday party for mum'], false],
    ['one of the family, filed by the word alone', { Mum: [['mum', 'prefers_cuisine', 'South Indian food']], Orbell: ORBELL }, ['user', 'plans', 'a birthday party for mum'], false],
    ['somebody else of the person\'s own', { Landlord: [['user_landlord', 'raises', 'the rent in March']], Orbell: ORBELL }, ['user', 'pays', 'the landlord on Fridays'], false],
    ['a customer whose name is a word too', { Bloom: [['user', 'works_with', 'Bloom, a florist']], Orbell: ORBELL }, ['user', 'grows', 'roses in full bloom'], true],
  ])('what it goes by depends on the page: %s', async (_why, things, fact, isLearned) => {
    const env = await setup(things);
    await env.forgetThing(Object.keys(things)[0]!);
    await env.chat(fact);
    expect((await env.open()).includes(fact[2])).toBe(isLearned);
  });

  it('a character that nobody sees, or a blank one, hides the name from nobody', async () => {
    const env = await setup();
    await env.forgetThing('Harrowgate Foods');
    await env.chat(['user', 'invoices', 'Harrow\u200bgate\u3164Foods monthly'], ['harrow\u034fgate', 'renews', 'in May'], ['user', 'has_call_with', 'Harrowgate\u2800on Thursday']);
    expect(await env.open()).toEqual(['route planning']);
  });

  it('two owners of one agent: the same names are held whoever presses, and for both', async () => {
    const env = await setup({
      'User Research': [
        ['user_research', 'costs', '£900 a month'],
        [`user:${BOB}`, 'plans', 'User Research in May'],
        // Nobody can say who was meant. On the page both read "someone".
        ['you', 'booked', 'a room for User Research'],
        ['the_user', 'leads', 'User Research on Fridays'],
      ],
      Orbell: ORBELL,
    }, { agent: { ownerUserId: ALICE, coOwners: [BOB], shared: true }, authUser: (id) => ({ id, email: null, displayName: id === BOB ? 'Bob' : 'Alice', isAdmin: false }) });
    const press = async (owner: string): Promise<{ ids: string[]; kept: unknown }> => {
      const ids = (await env.forgetThing('User Research', env.ctx('conv-page', owner))).sort();
      expect(env.held()).toHaveLength(1);
      return { ids, kept: JSON.parse(Buffer.from(env.store.values.get(env.held()[0]!)!).toString('utf8')) };
    };
    const first = await press(ALICE);
    expect(first.ids).toHaveLength(4);
    await env.undo(first.ids);
    const { ids: _ids, ...names } = first.kept as { ids: string[] };
    expect((await press(BOB)).kept).toMatchObject(names);

    for (const id of [ALICE, BOB]) {
      env.speaker.id = id;
      const other: Fact[] = [['user', 'likes', `tea of ${id}`], ['orbell', 'asked', `the user ${id}`]];
      const before = await env.open();
      await env.chat(...other, ['user', 'plans', 'User Research in June'], ['user_research', 'opens', 'in July']);
      expect((await env.open()).filter((value) => !before.includes(value))).toEqual(other.map(([, , value]) => value).sort());
    }
  });

  it('what is known about "the user" has nothing to do with User Research', async () => {
    const env = await setup({ 'User Research': [['the_user', 'leads', 'User Research on Fridays']], Orbell: ORBELL });
    const { topics } = await env.h.bus.call<Record<string, never>, MemoryPagesOutput>('memory:pages', env.ctx(), {});
    const { id: thing } = topics.flatMap(({ things }) => things).find(({ name }) => name === 'User Research')!;
    // Nobody has sorted it yet.
    await engineRecord(env.h.bus, env.ctx(), [{ about: 'the_user', relation: 'likes', value: 'green tea', when: new Date().toISOString(), ownerUserId: ALICE }]);
    await env.h.bus.call('memory:forget-thing', env.ctx(), { thing });
    expect(await env.open()).toEqual(['green tea', 'route planning']);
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

  describe('a colleague on a shared agent', () => {
    /** A chat of this person's. */
    const says = async (env: Env, id: string, ...facts: Fact[]): Promise<void> => {
      env.speaker.id = id;
      await env.chat(...facts);
    };
    /** Saved, and on no page yet when somebody presses. */
    const pressWith = async (env: Env, name: string, unsorted: Fact[], owner = ALICE): Promise<string[]> => {
      const { topics } = await env.h.bus.call<Record<string, never>, MemoryPagesOutput>('memory:pages', env.ctx(), {});
      const { id: thing } = topics.flatMap(({ things }) => things).find((one) => one.name === name)!;
      await engineRecord(env.h.bus, env.ctx(), unsorted.map(([about, relation, value]) => ({ about, relation, value, when: new Date().toISOString(), ownerUserId: ALICE })));
      return (await env.h.bus.call<unknown, MemoryForgetThingOutput>('memory:forget-thing', env.ctx('conv-page', owner), { thing })).ids;
    };
    const kept = (env: Env): { ids: string[]; people: string[] } => JSON.parse(Buffer.from(env.store.values.get(env.held()[0]!)!).toString('utf8'));

    it('nothing that they say of themselves is learned, and what others say of themselves is', async () => {
      const env = await setup(WITH_THEO, A_MEMBER);
      await env.forgetThing('Theo Marsh');
      env.place('a flat in Porto', 'Theo Marsh');
      await says(env, BOB, ['user', 'lives_in', 'a flat in Porto'], ['orbell', 'renews', 'in May']);
      await says(env, ALICE, ['user', 'likes', 'green tea']);
      await says(env, PRIYA, ['user', 'likes', 'black tea']);
      expect(await env.open()).toEqual(['black tea', 'green tea', 'in May', 'route planning']);
      expect(await env.headings()).not.toContain('Theo Marsh');
    });

    it('whoever presses, it is the same, also when it is themselves', async () => {
      const env = await setup(WITH_THEO, AN_OWNER);
      const first = await env.forgetThing('Theo Marsh', env.ctx('conv-page', ALICE));
      const { ids, ...names } = kept(env);
      expect(names.people).toHaveLength(1);
      await env.undo(first);
      expect((await env.forgetThing('Theo Marsh', env.ctx('conv-page', BOB))).sort()).toEqual(first.sort());
      const again = kept(env);
      expect(again).toEqual({ ...names, ids: expect.any(Array) });
      expect(again.ids.sort()).toEqual(ids.sort());
      await says(env, BOB, ['user', 'lives_in', 'a flat in Porto']);
      expect(await env.open()).toEqual(['route planning']);
    });

    it.each([ALICE, BOB])('what nobody has sorted yet goes along, and so the heading stays away: %s presses', async (owner) => {
      const env = await setup(WITH_THEO, AN_OWNER);
      env.place('a flat in Porto', 'Theo Marsh');
      const ids = await pressWith(env, 'Theo Marsh', [[`user:${BOB}`, 'lives_in', 'a flat in Porto']], owner);
      expect(ids).toHaveLength(3);
      expect(await env.headings()).toEqual(['Orbell']);
      // Undo brings all of it back, and lets go of them.
      await env.undo(ids);
      expect(env.held()).toEqual([]);
      await says(env, BOB, ['user', 'drives', 'a blue van']);
      expect(await env.open()).toEqual(['a blue van', 'a flat in Porto', 'route planning', 'runs the warehouse', 'short emails']);
    });

    it('nothing of anybody else goes along', async () => {
      const env = await setup(WITH_THEO, A_MEMBER);
      const others: Fact[] = [[`user:${PRIYA}`, 'likes', 'black tea'], [`user:${ALICE}`, 'likes', 'green tea'], ['user', 'likes', 'oolong'], ['the_user', 'likes', 'rooibos'], ['assistant', 'suggested', 'a break'], ['marsh_gas', 'smells', 'of eggs']];
      for (const [, , value] of others) env.place(value, 'Tea');
      await pressWith(env, 'Theo Marsh', others);
      expect(await env.open()).toEqual([...others.map(([, , value]) => value), 'route planning'].sort());
    });

    it('nor what they said that is not sorted yet, when another heading knows something of them', async () => {
      const env = await setup({ ...WITH_THEO, Warehouse: [[`user:${BOB}`, 'orders', 'pallets on Mondays']] }, A_MEMBER);
      env.place('a flat in Porto', 'Warehouse');
      const ids = await pressWith(env, 'Theo Marsh', [[`user:${BOB}`, 'lives_in', 'a flat in Porto']]);
      expect(ids).toHaveLength(2);
      expect(await env.open()).toEqual(['a flat in Porto', 'pallets on Mondays', 'route planning']);
      // Nothing new, all the same.
      await says(env, BOB, ['user', 'drives', 'a blue van']);
      expect(await env.open()).not.toContain('a blue van');
    });

    it('a heading that only knows something of them holds its own name, and nothing else of theirs goes', async () => {
      const env = await setup({ Warehouse: [...THEO, ['warehouse', 'opens', 'at nine']], Orbell: ORBELL }, A_MEMBER);
      env.place('a flat in Porto', 'Theo Marsh');
      await pressWith(env, 'Warehouse', [[`user:${BOB}`, 'lives_in', 'a flat in Porto']]);
      expect(kept(env).people).toEqual([]);
      await says(env, BOB, ['user', 'drives', 'a blue van']);
      expect(await env.open()).toEqual(['a blue van', 'a flat in Porto', 'route planning']);
    });

    it.each([
      ['Theo Marsh', 'Theo Marsh', 'People', true],
      ['Theo', 'Theo Marsh', 'People', true],
      // It says more than their name.
      ["Theo's sync script", 'Theo', 'People', false],
      ['Theo Marsh onboarding', 'Theo Marsh', 'People', false],
      ['Theo and Priya', 'Theo', 'People', false],
      // A bank.
      ['Chase', 'Chase Wilson', 'Customers and partners', false],
      // Limit 37: these are them.
      ['Dr Theo Marsh', 'Theo Marsh', 'People', false],
      ['Theo Marsh', 'Theo Marsh', 'Projects', false],
    ])('"%s" for %s, under %s: theirs is held and goes along: %s', async (heading, name, page, isThem) => {
      const env = await setup({ [heading]: [[`user:${BOB}`, 'wrote', 'the sync script'], ['sync_script', 'runs', 'every night']], Orbell: ORBELL }, { ...A_MEMBER, authUser: (id) => ({ id, displayName: id === BOB ? name : PEOPLE[id] }) }, page);
      env.place('a flat in Porto', 'Porto');
      await pressWith(env, heading, [[`user:${BOB}`, 'lives_in', 'a flat in Porto']]);
      await says(env, BOB, ['user', 'drives', 'a blue van']);
      expect(await env.open()).toEqual(isThem ? ['route planning'] : ['a blue van', 'a flat in Porto', 'route planning']);
    });

    it('two colleagues who can both be meant: what either says', async () => {
      const env = await setup({ Theo: [...THEO, [`user:${PRIYA}`, 'role', 'plans the shifts']], Orbell: ORBELL }, { ...A_MEMBER, authUser: (id) => ({ id, displayName: id === PRIYA ? 'Theo Lindqvist' : PEOPLE[id] }) });
      await env.forgetThing('Theo');
      for (const id of [BOB, PRIYA]) await says(env, id, ['user', 'drives', 'a blue van']);
      expect(await env.open()).toEqual(['route planning']);
    });

    it('nobody can read who it is: not in the store, in a log line or in an answer', async () => {
      const env = await setup(WITH_THEO, AN_OWNER);
      const ids = await env.forgetThing('Theo Marsh');
      const c = env.ctx('conv-a', BOB);
      const answer = await env.h.bus.call(MEMORY_NOTE_TOOL_HOOK, c, { input: { about: 'user', relation: 'drives', value: 'a blue van' } });
      const inStore = [...env.store.values].filter(([key]) => !key.startsWith('memory:pages:')).map(([key, value]) => key + Buffer.from(value).toString('latin1'));
      for (const text of [JSON.stringify(ids), JSON.stringify(answer), ...inStore, logged(env.h)]) expect(text).not.toMatch(/user-bob|theo|marsh/i);
    });

    it.each([['throws', () => { throw new Error('about Theo Marsh'); }], ['knows nobody', () => null]])('names that can not be looked up (%s): the press works, and only the name is held', async (_what, lookUp) => {
      let names = authUser;
      const env = await setup(WITH_THEO, { ...A_MEMBER, authUser: (id) => names(id) });
      names = lookUp;
      await env.forgetThing('Theo Marsh');
      expect(kept(env).people).toEqual([]);
      names = authUser;
      await says(env, BOB, ['user', 'drives', 'a blue van'], ['theo_marsh', 'plays', 'chess']);
      expect(await env.open()).toEqual(['a blue van', 'route planning']);
      expect(logged(env.h)).not.toMatch(/marsh/i);
    });

    it('an agent that only one person uses never holds what they say of themselves', async () => {
      const env = await setup({ 'Alice Orme': [[`user:${ALICE}`, 'prefers', 'short emails'], ['alice_orme', 'role', 'runs the office']], Orbell: ORBELL }, { authUser });
      await env.forgetThing('Alice Orme');
      expect(kept(env).people).toEqual([]);
      await says(env, ALICE, ['user', 'likes', 'green tea'], ['alice_orme', 'plays', 'chess']);
      expect(await env.open()).toEqual(['green tea', 'route planning']);
    });

    it('nor does one that was shared when it was pressed, until it is shared again', async () => {
      const env = await setup({ 'Alice Orme': [[`user:${ALICE}`, 'prefers', 'short emails']], Orbell: ORBELL }, A_MEMBER);
      await env.forgetThing('Alice Orme');
      expect(kept(env).people).toHaveLength(1);
      await says(env, ALICE, ['user', 'likes', 'green tea']);
      expect(await env.open()).toEqual(['route planning']);
      env.h.setShared(false);
      await says(env, ALICE, ['user', 'likes', 'green tea'], ['alice_orme', 'plays', 'chess']);
      expect(await env.h.bus.call(MEMORY_NOTE_TOOL_HOOK, env.ctx('conv-a'), { input: { about: 'user', relation: 'drives', value: 'a blue van' } })).toEqual({ ok: true });
      expect(await env.open()).toEqual(['a blue van', 'green tea', 'route planning']);
      env.h.setShared(true);
      await says(env, ALICE, ['user', 'likes', 'black tea']);
      expect(await env.open()).toEqual(['a blue van', 'green tea', 'route planning']);
    });

    it('nor do old keys of colleagues count there: one is nobody, and keeps what is not sorted', async () => {
      const env = await setup({ 'Theo Marsh': [...THEO, ['theo_marsh', 'plays', 'chess']], Orbell: ORBELL }, { authUser });
      await pressWith(env, 'Theo Marsh', [[`user:${BOB}`, 'lives_in', 'a flat in Porto']]);
      expect(kept(env).people).toEqual([]);
      expect(await env.open()).toEqual(['a flat in Porto', 'route planning']);
    });
  });

  describe('two headings of one customer, both forgotten', () => {
    const TWO = { 'Harrowgate Foods': HARROWGATE, 'Harrowgate renewal': [['renewal', 'due', 'in June'], ['harrowgate_renewal', 'owner', 'Priya']] as Fact[], Orbell: ORBELL };
    const SHORT: Fact[] = [['user', 'has_call_with', 'Harrowgate on Thursday'], ['harrowgate', 'renews', 'in May']];

    it('the customer last: a heading that is gone keeps the short name for nobody', async () => {
      const env = await setup(TWO);
      const first = await env.forgetThing('Harrowgate renewal');
      await env.forgetThing('Harrowgate Foods');
      await env.chat(...SHORT);
      expect(await env.open()).toEqual(['route planning']);
      // Limit 31: with the first one back on the page, the second press still holds it.
      await env.undo(first);
      expect(await env.headings()).toContain('Harrowgate renewal');
      await env.chat(...SHORT);
      expect(await env.open()).toEqual(['Priya', 'in June', 'route planning']);
    });

    it('limit 31, the customer first: nobody holds the short name', async () => {
      const env = await setup(TWO);
      await env.forgetThing('Harrowgate Foods');
      await env.forgetThing('Harrowgate renewal');
      await env.chat(...SHORT);
      expect(await env.open()).toEqual(['Harrowgate on Thursday', 'in May', 'route planning']);
    });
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

  it('brought back in a release that knows nothing of the name: still held, until another press and its Undo', async () => {
    const env = await setup();
    const ids = await env.forgetThing('Harrowgate Foods');
    const [key] = env.held();
    const kept = env.store.values.get(key!)!;
    await env.undo(ids);
    env.store.values.set(key!, kept);
    await env.chat(['harrowgate', 'renews', 'in May']);
    expect(await env.open()).not.toContain('in May');
    await env.undo(await env.forgetThing('Harrowgate Foods'));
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

  it('nor does what only went along with it let go of the name', async () => {
    const env = await setup({ 'Harrow takeover': [['harrow', 'plan', 'a takeover'], ['harrow', 'contact', 'Priya']] });
    const idOf = async (value: string): Promise<string> => (await scanFacts(env.h.bus, env.ctx(), {})).find((row) => row.value === value)!.id;
    // For search only, and about somebody else. It waits for a heading once the old one is corrected away.
    env.place('a bad back', 'Harrow takeover', 'private');
    await env.chat(['maria', 'health', 'a bad back']);
    await env.headings();
    env.place('a merger', 'Harrow');
    env.place('Priya', 'Priya');
    env.model.say = ({ step }) => { if (step === 'aside') throw new Error('down'); return undefined; };
    await env.h.correct({ ids: [await idOf('a takeover')], value: 'a merger' }, env.ctx());
    expect(await env.headings()).toEqual(['Harrow', 'Priya']);

    const ids = await env.forgetThing('Harrow');
    const [along, its] = [await idOf('a bad back'), await idOf('a merger')];
    expect([...ids].sort()).toEqual([along, its].sort());
    await env.undo([along]);
    expect(await env.open()).toEqual(['Priya', 'a bad back']);
    expect(env.held()).toHaveLength(1);
    await env.undo([its]);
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

  // What the runbook says of a lost `AX_CREDENTIALS_KEY`.
  it('a key that nobody can open: after Undo it learns, but nothing can be forgotten as a whole or erased until that key is deleted', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const env = await setup();
    env.h.bus.registerService('agents:list-ids', 'test', async () => ({ agentIds: [AGENT] }));
    const sweep = (): Promise<unknown> => eraseForgotten(env.h.bus, { now: () => new Date(), logger: capturingLogger(env.h.logs) });
    await sweep();
    const ids = await env.forgetThing('Harrowgate Foods');
    const real = env.h.bus.call.bind(env.h.bus);
    const old = env.store.values.get(`memory:forgotten-key:${AGENT}`)!;
    vi.spyOn(env.h.bus, 'call').mockImplementation(async (name, c, input) => {
      if (name.endsWith('envelope-decrypt') && (input as { ciphertext: unknown }).ciphertext === old) throw new PluginError({ code: 'decrypt-failed', plugin: '@ax/credentials', message: 'authentication tag mismatch' });
      return real(name, c, input);
    });
    await env.undo(ids);
    await env.chat(['harrowgate', 'renews', 'in May']);
    expect(await env.open()).toContain('in May');

    const [tea] = (await engineRecord(env.h.bus, env.ctx(), [{ about: 'orbell', relation: 'drinks', value: 'tea', when: new Date().toISOString(), ownerUserId: ALICE }])).records;
    await env.h.forget({ ids: [tea!.id] }, env.ctx());
    vi.setSystemTime(new Date(Date.now() + 31 * DAY));
    await expect(env.forgetThing('Harrowgate Foods')).rejects.toMatchObject({ code: 'decrypt-failed' });
    expect(await sweep()).toMatchObject({ erased: 0, failed: 1 });
    expect(eventsNamed(env.h.logs, 'memory_erase_failed').map(({ bindings }) => bindings.stage)).toEqual(['notes']);

    env.store.values.delete(`memory:forgotten-key:${AGENT}`);
    expect(await sweep()).toMatchObject({ erased: 1, failed: 0 });
    expect(await env.forgetThing('Harrowgate Foods')).not.toEqual([]);
    expect(env.held()).toHaveLength(1);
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

  describe('a press that fails halfway', () => {
    /** From the `nth` forgetting on, `run` is what happens instead. */
    type Instead = (forget: (some?: readonly string[]) => Promise<unknown>, ids: readonly string[]) => Promise<unknown>;
    const fromWrite = (env: Env, nth: number, run: Instead): void => {
      const real = env.h.bus.call.bind(env.h.bus);
      let count = 0;
      vi.spyOn(env.h.bus, 'call').mockImplementation(async (name, c, input) => {
        if (name !== 'memory:facts:supersede' || (count += 1) < nth) return real(name, c, input);
        const { ids } = input as { ids: readonly string[] };
        return run((some = ids) => real(name, c, { ...(input as object), ids: some }), ids);
      });
    };
    const fail = async (): Promise<never> => { throw new Error('store unavailable'); };

    it.each<[string, number, Instead, number]>([
      ['the second write fails', 2, fail, 4],
      ['the write works, and its answer is lost', 1, async (forget) => { await forget(); return fail(); }, 4],
      ['only some are gone', 1, async (forget, ids) => { await forget(ids.slice(0, 2)); return fail(); }, 2],
    ])('%s: the name stays held, and Undo on a line under "Recently forgotten" lets go of it', async (_what, nth, run, gone) => {
      const env = await setup();
      // York takes the place of Leeds, which is open again once York is forgotten.
      for (const city of ['Leeds', 'York']) await env.chat(['harrowgate_foods', 'lives_in', city]);
      fromWrite(env, nth, run);
      await expect(env.forgetThing('Harrowgate Foods')).rejects.toThrow('store unavailable');
      vi.restoreAllMocks();
      const left = await env.open();
      expect([...HARROWGATE.map(([, , value]) => value), 'York'].filter((value) => !left.includes(value))).toHaveLength(gone);
      expect(env.held()).toHaveLength(1);
      await env.chat(['user', 'has_call_with', 'Harrowgate Foods on Monday']);
      expect(await env.open()).toEqual(left);

      const { forgotten } = await env.h.bus.call<Record<string, never>, MemoryPagesOutput>('memory:pages', env.ctx(), {});
      expect(forgotten.length).toBeGreaterThan(1);
      await env.undo([...forgotten[0]!.ids]);
      expect(env.held()).toEqual([]);
    });

    it('and so does Undo on the line of an older value that went along', async () => {
      const env = await setup();
      for (const city of ['Leeds', 'York']) await env.chat(['harrowgate_foods', 'lives_in', city]);
      // York goes first, and that opens Leeds again. Then Leeds goes too, and that answer is lost.
      fromWrite(env, 2, async (forget) => { await forget(); return fail(); });
      await expect(env.forgetThing('Harrowgate Foods')).rejects.toThrow('store unavailable');
      vi.restoreAllMocks();
      expect([env.held().length, await env.open()]).toEqual([1, ['route planning']]);
      const { id } = (await scanFacts(env.h.bus, env.ctx(), {})).find(({ value }) => value === 'Leeds')!;
      await env.undo([id]);
      expect(await env.open()).toContain('Leeds');
      expect(env.held()).toEqual([]);
    });

    it('nothing of it is gone, whatever was forgotten before: this press holds nothing', async () => {
      const env = await setup();
      const { id } = (await scanFacts(env.h.bus, env.ctx(), {})).find(({ value }) => value === 'route planning')!;
      await env.h.forget({ ids: [id] }, env.ctx());
      fromWrite(env, 1, fail);
      await expect(env.forgetThing('Harrowgate Foods')).rejects.toThrow('store unavailable');
      expect(await env.open()).toHaveLength(3);
      expect(env.held()).toEqual([]);
    });

    it('nobody can say what went: the name stays held', async () => {
      const env = await setup();
      const real = env.h.bus.call.bind(env.h.bus);
      let isDown = false;
      vi.spyOn(env.h.bus, 'call').mockImplementation(async (name, c, input) => {
        isDown ||= name === 'memory:facts:supersede';
        if (isDown && name.startsWith('memory:facts:')) throw new PluginError({ code: 'store-down', plugin: '@ax/made-up', message: 'about Harrowgate' });
        return real(name, c, input);
      });
      await expect(env.forgetThing('Harrowgate Foods')).rejects.toMatchObject({ code: 'store-down' });
      expect(env.held()).toHaveLength(1);
      // Nobody presses again on a page that can look the same. So the log says it.
      expect(eventsNamed(env.h.logs, 'memory_held_lift_failed')).toMatchObject([{ level: 'warn', bindings: { agentId: AGENT, code: 'store-down' } }]);
      expect(logged(env.h)).not.toMatch(/harrowgate/i);
    });

    it('nor does the log say that a name is held when the heading has none', async () => {
      const env = await setup({ The: HARROWGATE });
      const real = env.h.bus.call.bind(env.h.bus);
      let isDown = false;
      vi.spyOn(env.h.bus, 'call').mockImplementation(async (name, c, input) => {
        isDown ||= name === 'memory:facts:supersede';
        return isDown && name.startsWith('memory:facts:') ? fail() : real(name, c, input);
      });
      await expect(env.forgetThing('The')).rejects.toThrow('store unavailable');
      expect(env.held()).toEqual([]);
      expect(eventsNamed(env.h.logs, 'memory_held_lift_failed')).toEqual([]);
    });

    it('somebody else had just forgotten all of it: this press holds nothing', async () => {
      const env = await setup();
      fromWrite(env, 1, async (forget) => { await forget(); return forget(); });
      expect(await env.forgetThing('Harrowgate Foods')).toEqual([]);
      expect(await env.open()).toEqual(['route planning']);
      expect(env.held()).toEqual([]);
    });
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
    await hold(h.bus, c, ['m1'], namesOf({ name: 'Harrowgate Foods', gone: [], stays: [], headings: [] }), []);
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

  describe('when something fails', () => {
    /** These hooks do this instead. */
    const instead = (env: Env, hooks: RegExp, run: () => unknown): void => {
      const real = env.h.bus.call.bind(env.h.bus);
      vi.spyOn(env.h.bus, 'call').mockImplementation(async (name, c, input) => (hooks.test(name) ? (run() as never) : real(name, c, input)));
    };
    const quotes = (code: string): never => {
      throw new PluginError({ code, plugin: '@ax/made-up', message: 'refused "Harrowgate Foods pays £48,000"' });
    };

    it.each(['storage:list-prefix', 'storage:get', 'storage:set', 'storage:delete', 'envelope-decrypt', 'facts:scan', 'facts:record'])('no line has a word of a memory, though the error of %s quotes one', async (hook) => {
      const env = await setup();
      const ids = await env.forgetThing('Harrowgate Foods');
      const c = env.ctx('conv-a');
      const harrowgate = { about: 'user', relation: 'has_call_with', value: 'Harrowgate on Thursday', asked: true };
      const { id: thing } = (await env.h.bus.call<unknown, MemoryPagesOutput>('memory:pages', env.ctx(), {})).topics.flatMap(({ things }) => things).find(({ name }) => name === 'Orbell')!;
      await env.h.bus.call(MEMORY_NOTE_TOOL_HOOK, c, { input: harrowgate });
      await nextMessage(env.h.bus, c);
      instead(env, new RegExp(`${hook}$`), () => quotes('store-down'));
      await env.chat(['harrowgate', 'renews', 'in May'], ['user', 'likes', 'green tea']);
      await env.h.bus.call(MEMORY_NOTE_TOOL_HOOK, c, { input: harrowgate }).catch(() => {});
      await env.h.bus.call('memory:forget-thing', env.ctx(), { thing }).catch(() => {});
      await env.undo(ids).catch(() => {});
      expect(env.h.logs.map(({ bindings }) => bindings)).toContainEqual(expect.objectContaining({ code: 'store-down' }));
      expect(logged(env.h)).not.toMatch(/harrowgate|48,000/i);
    });

    const KEY = /envelope-decrypt$/;
    const FAULTS: [string, (env: Env) => void, string][] = [
      ['what is kept can not be listed', (env) => instead(env, /list-prefix$/, () => ({ entries: 'Harrowgate' })), 'forgotten-unlisted'],
      ['the key is gone', (env) => void env.store.values.delete(`memory:forgotten-key:${AGENT}`), 'forgotten-key-missing'],
      ['what is opened is no key', (env) => instead(env, KEY, () => ({ plaintext: 'Harrowgate' })), 'forgotten-key-unreadable'],
      ['the key can not be opened', (env) => instead(env, KEY, () => quotes('decrypt-failed')), 'decrypt-failed'],
    ];
    it.each(FAULTS)('a pass that learns nothing says why: %s', async (_what, breakIt, code) => {
      const env = await setup();
      await env.forgetThing('Harrowgate Foods');
      breakIt(env);
      await env.chat(['user', 'likes', 'green tea']);
      expect(eventsNamed(env.h.logs, 'memory_observer_failed').map(({ level, bindings }) => [level, bindings.agentId, bindings.reason, bindings.code])).toEqual([['warn', AGENT, 'observer-threw', code]]);
      expect(logged(env.h)).not.toMatch(/harrowgate/i);
      expect(isMissingCredential(new PluginError({ code, plugin: '@ax/memory', message: '' }))).toBe(false);
    });

    it.each([['sealed', /envelope-encrypt$/, 'forgotten-key-unsealed'], ['stored', /storage:set$/, 'forgotten-key-unstored']])('and so does a press whose new key can not be %s', async (_what, hook, code) => {
      const env = await setup();
      instead(env, hook, () => ({}));
      await expect(env.forgetThing('Harrowgate Foods')).rejects.toMatchObject({ code, plugin: '@ax/memory' });
      expect(await env.open()).toHaveLength(4);
    });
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

describe('the agent and what is held', () => {
  /** In full, because the words were measured: with these Haiku 4.5 made the second call most often. */
  const NOT_BY_ITSELF =
    'NOT SAVED: nothing was written to memory — do not tell the person it was saved. ' +
    'If the person asked you in this message to remember this, your next step is to call this again in the same words, with asked: true. ' +
    "Don't answer them before that. If they only mentioned it, leave it: they had everything about it forgotten. " +
    'Then just answer what they wrote about, and say nothing about notes or memory.';
  const NOTE = { about: 'user', relation: 'has_call_with', value: 'Harrowgate on Thursday' };
  const note = (env: Env, input: object, c: AgentContext): Promise<{ ok: boolean; message?: string }> => env.h.bus.call(MEMORY_NOTE_TOOL_HOOK, c, { input });

  it('a note of its own is refused and not asked about', async () => {
    const env = await setup();
    await env.forgetThing('Harrowgate Foods');
    const c = env.ctx('conv-a');
    const refused = await note(env, NOTE, c);
    expect(refused).toMatchObject({ ok: false, error: 'forbidden', message: NOT_BY_ITSELF });
    await nextMessage(env.h.bus, c);
    expect(await note(env, { ...NOTE, asked: true }, c)).toMatchObject({ ok: false, message: expect.stringContaining('Ask them whether you may remember things about it again') });
    await nextMessage(env.h.bus, c);
    expect(await note(env, NOTE, c)).toMatchObject({ ok: false, message: expect.stringContaining('you asked about it') });
    expect(await note(env, { ...NOTE, asked: true }, c)).toEqual({ ok: true });
    expect(env.held()).toEqual([]);
    await env.chat(['harrowgate', 'renews', 'in May']);
    expect(await env.open()).toEqual(['Harrowgate on Thursday', 'in May', 'route planning']);
  });

  it('a yes to one is no yes to the other', async () => {
    const env = await setup();
    await env.forgetThing('Harrowgate Foods');
    await env.forgetThing('Orbell');
    const c = env.ctx('conv-a');
    await note(env, { ...NOTE, asked: true }, c);
    await nextMessage(env.h.bus, c);
    const both = { about: 'user', relation: 'compared', value: 'Harrowgate and Orbell' };
    expect(await note(env, { ...both, asked: true }, c)).toMatchObject({ ok: false, message: expect.stringContaining('Ask them') });
    expect(env.held()).toHaveLength(2);
    expect(await note(env, { ...NOTE, asked: true }, c)).toEqual({ ok: true });
    expect(env.held()).toHaveLength(1);
    await env.chat(['orbell', 'raised', 'its prices']);
    expect(await env.open()).not.toContain('its prices');
  });

  it('a yes counts also when the name can not be let go: the note is saved, and the log says so', async () => {
    const env = await setup();
    await env.forgetThing('Harrowgate Foods');
    const c = env.ctx('conv-a');
    await note(env, { ...NOTE, asked: true }, c);
    await nextMessage(env.h.bus, c);
    const real = env.h.bus.call.bind(env.h.bus);
    vi.spyOn(env.h.bus, 'call').mockImplementation(async (name, x, input) => {
      if (name === 'storage:delete') throw new Error('about Harrowgate');
      return real(name, x, input);
    });
    expect(await note(env, { ...NOTE, asked: true }, c)).toEqual({ ok: true });
    expect(env.held()).toHaveLength(1);
    expect(eventsNamed(env.h.logs, 'memory_held_lift_failed')).toHaveLength(1);
    expect(logged(env.h)).not.toMatch(/harrowgate/i);
    // As the runbook says: once more, with something else about it.
    vi.restoreAllMocks();
    const more = { about: 'harrowgate', relation: 'renews', value: 'in May', asked: true };
    await nextMessage(env.h.bus, c);
    expect(await note(env, more, c)).toMatchObject(ASKS);
    await nextMessage(env.h.bus, c);
    expect(await note(env, more, c)).toEqual({ ok: true });
    expect(env.held()).toEqual([]);
  });

  it('a key that can not be opened: a note asked for gets the question, and after the yes it is saved', async () => {
    const env = await setup();
    await env.forgetThing('Harrowgate Foods');
    env.store.broken.decrypt = true;
    const c = env.ctx('conv-a');
    expect(await note(env, { ...NOTE, asked: true }, c)).toMatchObject({ ok: false, message: expect.stringContaining("It can't be checked") });
    expect(await note(env, NOTE, c)).toMatchObject({ ok: false, error: 'memory-unavailable' });
    await nextMessage(env.h.bus, c);
    expect(await note(env, { ...NOTE, asked: true }, c)).toEqual({ ok: true });
    expect(env.held()).toHaveLength(1);
  });

  it('what the person typed themselves can be noted in the same words, and that is no yes', async () => {
    const env = await setup();
    await env.forgetThing('Harrowgate Foods');
    await env.h.remember({ about: 'user', relation: 'invoices', value: 'Harrowgate Foods monthly' }, env.ctx());
    const c = env.ctx('conv-a');
    await note(env, { ...NOTE, asked: true }, c);
    await nextMessage(env.h.bus, c);
    const typed = { about: 'user', relation: 'invoices', value: 'Harrowgate Foods monthly' };
    expect(await note(env, typed, c)).toEqual({ ok: true });
    expect(await note(env, { ...typed, when: new Date().toISOString() }, c)).toMatchObject({ ok: true });
    expect(env.held()).toHaveLength(1);
  });

  const SHARED_WITH_BOB = { ownerUserId: ALICE, shared: true, members: new Set([BOB]) };
  /** One and the same call, as often as it is made. */
  const fixOf = async (env: Env, c: AgentContext, old: string, value: string, reason = 'changed') => {
    const found = String(await env.h.bus.call('tool:execute:memory_recall', c, { input: { query: old } }));
    const recallId = /recall[^:]*: *"?([\w-]+)/i.exec(found)?.[1] ?? '';
    const { id } = (await scanFacts(env.h.bus, c, {})).find((row) => row.value === old && row.until === undefined)!;
    await aMoment();
    return (from = c): Promise<{ ok: boolean; message?: string }> =>
      env.h.bus.call(MEMORY_FIX_TOOL_HOOK, from, { input: { recallId, id, value, reason } });
  };
  const fixer = (env: Env, c: AgentContext) => async (old: string, value: string) => (await fixOf(env, c, old, value))();
  const ASKS = { ok: false, message: expect.stringContaining('whether you may remember things about it again') };

  it('a fix that brings the name in asks', async () => {
    const env = await setup({ 'Harrowgate Foods': HARROWGATE, Orbell: [['orbell', 'sells', 'route planning'], ['user', 'weekly_calls', 'Orbell on Monday, Harrowgate on Tuesday']] });
    await env.forgetThing('Harrowgate Foods');
    const c = env.ctx('conv-a');
    const fix = fixer(env, c);
    expect(await fix('route planning', 'route planning for Harrowgate')).toMatchObject(ASKS);
    // The one to correct names it already.
    expect(await fix('Orbell on Monday, Harrowgate on Tuesday', 'Orbell on Monday, Harrowgate on Friday')).toMatchObject({ ok: true });
    expect(env.held()).toHaveLength(1);
    await nextMessage(env.h.bus, c);
    expect(await fix('route planning', 'route planning for Harrowgate')).toMatchObject({ ok: true });
    expect(env.held()).toEqual([]);
  });

  it('a yes to a fix counts for the same one only, and for nothing that it does not name', async () => {
    const env = await setup({ 'Harrowgate Foods': HARROWGATE, 'Vexley Marine': [['vexley_marine', 'rents', 'two berths']], Orbell: ORBELL });
    await env.forgetThing('Harrowgate Foods');
    await env.forgetThing('Vexley Marine');
    const c = env.ctx('conv-a');
    const fix = fixer(env, c);
    expect(await fix('route planning', 'route planning for Harrowgate')).toMatchObject(ASKS);
    await nextMessage(env.h.bus, c);
    for (const value of ['route planning for Harrowgate and Vexley', 'routes for Harrowgate']) {
      expect(await fix('route planning', value)).toMatchObject(ASKS);
    }
    expect(env.held()).toHaveLength(2);
    expect(await fix('route planning', 'route planning for Harrowgate')).toMatchObject({ ok: true });
    expect(env.held()).toHaveLength(1);
  });

  it.each([
    ['value', { value: `Harrowgate ${'a '.repeat(500_000)}` }],
    ['value, by one character', { value: `Harrowgate ${'a'.repeat(8192 - 10)}` }],
    ['relation', { relation: `about ${'a'.repeat(1024 - 5)}` }],
  ])('a %s that no store takes is refused before anybody looks for names in it', async (_what, part) => {
    const env = await setup();
    await env.forgetThing('Harrowgate Foods');
    const call = vi.spyOn(env.h.bus, 'call');
    for (const asked of [{}, { asked: true }]) {
      expect(await note(env, { ...NOTE, ...part, ...asked }, env.ctx('conv-a'))).toMatchObject({
        ok: false,
        error: 'invalid-input',
        message: expect.stringContaining('a field may be too long'),
      });
    }
    expect(call.mock.calls.filter(([hook]) => hook.startsWith('storage:') || hook.startsWith('memory:facts:'))).toEqual([]);
  });

  it('the longest that a store takes is looked at', async () => {
    const env = await setup();
    await env.forgetThing('Harrowgate Foods');
    const value = `${'a '.repeat((8192 - 10) / 2)}Harrowgate`;
    expect(value).toHaveLength(8192);
    expect(await note(env, { ...NOTE, relation: 'r'.repeat(1024), value }, env.ctx('conv-a'))).toMatchObject({ error: 'forbidden' });
    expect(await note(env, { ...NOTE, relation: 'r'.repeat(1024), value: value.slice(0, -10) + 'Vexleygate' }, env.ctx('conv-a'))).toEqual({ ok: true });
  });

  describe('a colleague who was forgotten as a whole, and says something of themselves', () => {
    const VAN = { about: 'user', relation: 'drives', value: 'a blue van' };
    const NEUTRAL = { ok: false, error: 'forbidden', message: expect.stringContaining("this can't be saved from this conversation, whatever the wording.") };

    it('as an owner, alone with the agent: one question, and a yes lets go of them', async () => {
      const env = await setup(WITH_THEO, AN_OWNER);
      await env.forgetThing('Theo Marsh');
      const c = env.ctx('conv-a', BOB);
      expect(await note(env, { ...VAN, asked: true }, c)).toMatchObject(ASKS);
      expect(env.held()).toHaveLength(1);
      await nextMessage(env.h.bus, c);
      expect(await note(env, { ...VAN, asked: true }, c)).toEqual({ ok: true });
      expect(env.held()).toEqual([]);
      env.speaker.id = BOB;
      await env.chat(['user', 'likes', 'green tea']);
      expect(await env.open()).toEqual(['a blue van', 'green tea', 'route planning']);
    });

    it.each<[string, MemoryHarnessOptions, Parameters<MemoryHarness['ctx']>[0]]>([
      ['a member, alone with it', A_MEMBER, {}],
      ['a member, in a channel', A_MEMBER, { source: 'user', audience: 'shared' }],
      ['an owner, in a channel', AN_OWNER, { source: 'user', audience: 'shared' }],
      ['an owner, in a scheduled task', AN_OWNER, { source: 'routine' }],
    ])('anywhere else only that it can not be saved, and no yes counts: %s', async (_who, options, turn) => {
      const env = await setup(WITH_THEO, options);
      await env.forgetThing('Theo Marsh');
      const c = env.h.ctx({ agentId: AGENT, conversationId: 'conv-a', userId: BOB, ...turn });
      for (const asked of [{}, { asked: true }, { asked: true }]) {
        const said = await note(env, { ...VAN, ...asked }, c);
        expect(said).toMatchObject(NEUTRAL);
        expect(said.message).not.toMatch(/forgotten|person had|theo/i);
        await nextMessage(env.h.bus, c);
      }
      expect(env.held()).toHaveLength(1);
      expect(await env.open()).toEqual(['route planning']);
    });
  });

  describe('a yes lets go of the name, also when nothing is written after it', () => {
    const c = (env: Env): AgentContext => env.ctx('conv-a');
    const row = (relation: string, value: string, more: object = {}) => ({ about: 'orbell', relation, value, when: new Date(Date.now() - DAY).toISOString(), ownerUserId: ALICE, ...more });
    const LIVES = { about: 'orbell', relation: 'lives_in', value: 'Harrowgate' };

    it.each<[string, { about: string; relation: string; value: string }, (env: Env) => Promise<unknown>, object]>([
      ['this chat had learned nearly the same', { about: 'orbell', relation: 'ships_for', value: 'Harrowgate with two vans' },
        (env) => engineRecord(env.h.bus, c(env), [row('ships_for', 'Harrowgate, two vans', { provenance: 'extracted', conversationId: 'conv-a' })]), { ok: true }],
      ['memory says it with more detail, and this was never right', LIVES, async (env) => {
        const { records } = await engineRecord(env.h.bus, c(env), [row('lives_in', 'Harrowgate', { slot: 'lives_in', provenance: 'agent' })]);
        await env.h.bus.call('memory:facts:supersede', c(env), { ids: [records[0]!.id], neverTrue: true, ownerUserId: ALICE });
        await engineRecord(env.h.bus, c(env), [row('lives_in', 'Harrowgate, Leeds', { slot: 'lives_in', provenance: 'agent', when: new Date().toISOString() })]);
      }, { ok: true }],
      // Not saved after all, but not because of the name.
      ['their own memory says something else', LIVES, (env) => engineRecord(env.h.bus, c(env), [row('lives_in', 'York', { slot: 'lives_in', provenance: 'human' })]), { ok: false }],
    ])('%s', async (_why, said, before, answer) => {
      const env = await setup();
      await env.forgetThing('Harrowgate Foods');
      await before(env);
      expect(await note(env, { ...said, asked: true }, c(env))).toMatchObject(ASKS);
      await nextMessage(env.h.bus, c(env));
      const rows = await env.open();
      expect(await note(env, { ...said, asked: true }, c(env))).toMatchObject(answer);
      expect(await env.open()).toEqual(rows);
      expect(env.held()).toEqual([]);
    });

    it('they had typed it on the page by then', async () => {
      const env = await setup();
      await env.forgetThing('Harrowgate Foods');
      expect(await note(env, { ...NOTE, about: 'the team', asked: true }, c(env))).toMatchObject(ASKS);
      await env.h.remember({ ...NOTE, about: 'the team' }, c(env));
      await nextMessage(env.h.bus, c(env));
      const rows = await env.open();
      // Without `asked` nobody says that they said yes.
      expect(await note(env, { ...NOTE, about: 'the team' }, c(env))).toEqual({ ok: true });
      expect(env.held()).toHaveLength(1);
      expect(await note(env, { ...NOTE, about: 'the team', asked: true }, c(env))).toEqual({ ok: true });
      expect(await env.open()).toEqual(rows);
      expect(env.held()).toEqual([]);
    });

    it('they had corrected it on the page by then', async () => {
      const env = await setup(undefined, { agent: SHARED_WITH_BOB });
      await env.forgetThing('Harrowgate Foods');
      const { id } = (await scanFacts(env.h.bus, c(env), {})).find(({ value }) => value === 'route planning')!;
      const fix = await fixOf(env, c(env), 'route planning', 'route planning for Harrowgate');
      expect(await fix()).toMatchObject(ASKS);
      await env.h.correct({ ids: [id], value: 'route planning for Harrowgate' }, c(env));
      await nextMessage(env.h.bus, c(env));
      const rows = await env.open();
      expect(await fix(env.h.ctx({ agentId: AGENT, conversationId: 'conv-a', userId: ALICE, source: 'user', audience: 'shared' }))).toMatchObject({ ok: true });
      expect(env.held()).toHaveLength(1);
      expect(await fix()).toMatchObject({ ok: true });
      expect(await env.open()).toEqual(rows);
      expect(env.held()).toEqual([]);
    });
  });

  it.each(['a note', 'a fix', 'a fix made on the page'])('two questions in one message, and only %s is done: the other name stays held', async (way) => {
    const env = await setup({ 'Harrowgate Foods': HARROWGATE, Bloom: [['user', 'works_with', 'Bloom, a florist']], Orbell: ORBELL });
    const c = env.ctx('conv-a');
    const { id } = (await scanFacts(env.h.bus, c, {})).find(({ value }) => value === 'route planning')!;
    await env.forgetThing('Harrowgate Foods');
    await env.forgetThing('Bloom');
    const value = 'routes for Harrowgate';
    const again = way === 'a note' ? () => note(env, { about: 'orbell', relation: 'plans', value, asked: true }, c) : await fixOf(env, c, 'route planning', value);
    expect(await note(env, { about: 'mara', relation: 'met', value: 'Bloom on Friday', asked: true }, c)).toMatchObject(ASKS);
    expect(await again()).toMatchObject(ASKS);
    if (way === 'a fix made on the page') await env.h.correct({ ids: [id], value }, c);
    await nextMessage(env.h.bus, c);
    expect(await again()).toMatchObject({ ok: true });
    await env.chat(['harrowgate', 'renews_in', 'May'], ['bloom', 'closes_in', 'June']);
    expect(await env.open()).toContain('May');
    expect(await env.open()).not.toContain('June');
  });

  describe('a yes lets go of what the question named, however it is spelled the second time', () => {
    type Say = (env: Env, c: AgentContext, value: string) => Promise<() => Promise<{ ok: boolean }>>;
    const aNote: Say = async (env, c, value) => () => note(env, { about: 'orbell', relation: 'plans', value, asked: true }, c);
    const aFix: Say = (env, c, value) => fixOf(env, c, 'route planning', value);
    it.each<[string, Say, string, string, boolean]>([
      ['a note, and a small word gets a capital', aNote, 'routes for Harrowgate in full bloom', 'routes for Harrowgate in full Bloom', false],
      ['a fix, and a small word gets a capital', aFix, 'routes for Harrowgate in full bloom', 'routes for Harrowgate in full Bloom', false],
      ['a fix, and they gave it the capital on the page', aFix, 'routes for Harrowgate in full bloom', 'routes for Harrowgate in full Bloom', true],
      ['a note, and the name gets a small letter', aNote, 'routes for Harrowgate', 'routes for harrowgate', false],
      ['a fix, and the name gets a small letter', aFix, 'routes for Harrowgate', 'routes for harrowgate', false],
      ['a fix, and they gave it the small letter on the page', aFix, 'routes for Harrowgate', 'routes for harrowgate', true],
    ])('%s', async (_why, say, first, second, isOnPage) => {
      const env = await setup({ 'Harrowgate Foods': HARROWGATE, Bloom: [['user', 'works_with', 'Bloom, a florist']], Orbell: ORBELL });
      const c = env.ctx('conv-a');
      const { id } = (await scanFacts(env.h.bus, c, {})).find(({ value }) => value === 'route planning')!;
      await env.forgetThing('Harrowgate Foods');
      await env.forgetThing('Bloom');
      const [ask, again] = [await say(env, c, first), await say(env, c, second)];
      expect(await ask()).toMatchObject(ASKS);
      if (isOnPage) await env.h.correct({ ids: [id], value: second }, c);
      await nextMessage(env.h.bus, c);
      expect(await again()).toMatchObject({ ok: true });
      expect(env.held()).toHaveLength(1);
      await env.chat(['harrowgate', 'renews_in', 'May'], ['bloom', 'closes_in', 'June']);
      expect(await env.open()).toContain('May');
      expect(await env.open()).not.toContain('June');
    });
  });

  describe('an answer to another question leaves it held', () => {
    const VAN = 'Harrowgate with one van';
    const VANS = 'Harrowgate with two vans';
    const OTHER = { about: 'mara', relation: 'met', value: 'Harrowgate on Friday' };
    const OTHER_WAYS = { ok: false, error: 'forbidden', message: expect.stringMatching(/^NOT SAVED: (?!.*harrowgate).*make it first.*otherwise ask them whether you may remember things about it again/is) };
    const begin = async () => {
      const env = await setup({ 'Harrowgate Foods': HARROWGATE, Orbell: [...ORBELL, ['orbell', 'ships_for', VAN], ['orbell', 'ships_for', 'the north'], ['orbell', 'opens', 'at nine']] });
      return { env, c: env.ctx('conv-a') };
    };
    /** "You had me forget all of that. Shall I remember the call on Thursday?" "No. …" */
    const askedAndNo = async (env: Env, c: AgentContext): Promise<void> => {
      expect(await note(env, { ...NOTE, asked: true }, c)).toMatchObject(ASKS);
      await nextMessage(env.h.bus, c);
    };
    const staysHeld = async (env: Env): Promise<void> => {
      expect(env.held()).toHaveLength(1);
      await env.chat(['harrowgate', 'renews_in', 'May']);
      expect(await env.open()).not.toContain('May');
    };

    it.each<[string, string, string, boolean]>([
      ['a fix, and the memory to correct names it', VAN, VANS, false],
      ['a fix, and another memory says it already', 'the north', VAN, false],
      ['a fix that was made before the press', 'route planning', 'route planning for Harrowgate', true],
    ])('%s', async (_why, old, value, isMade) => {
      const { env, c } = await begin();
      const fix = await fixOf(env, c, old, value);
      if (isMade) expect(await fix()).toMatchObject({ ok: true });
      await env.forgetThing('Harrowgate Foods');
      // "No. And it's two vans."
      await askedAndNo(env, c);
      expect(await fix()).toMatchObject({ ok: true });
      await staysHeld(env);
    });

    // "No. But they still ship with one van, remember that." Memory says it already, or it doesn't name the thing.
    it.each<[string, string, boolean]>([
      ['memory says it already, and they asked for it', VAN, true],
      ['memory says it already, a note of its own', VAN, false],
      ['another thing, and they asked for it', 'the north by van', true],
      ['another thing, a note of its own', 'the north by van', false],
    ])('a note: %s', async (_why, value, asked) => {
      const { env, c } = await begin();
      await env.forgetThing('Harrowgate Foods');
      await askedAndNo(env, c);
      expect(await note(env, { about: 'orbell', relation: 'ships_for', value, asked }, c)).toMatchObject({ ok: true });
      await staysHeld(env);
    });

    // "No. But do remember that Mara met them on Friday."
    it('another note that names it: refused, and told both ways out', async () => {
      const { env, c } = await begin();
      await env.forgetThing('Harrowgate Foods');
      await askedAndNo(env, c);
      const before = await env.open();
      expect(await note(env, { ...OTHER, asked: true }, c)).toMatchObject(OTHER_WAYS);
      expect(await env.open()).toEqual(before);
      await staysHeld(env);
      // So the agent asks about that one, and they say yes.
      await nextMessage(env.h.bus, c);
      expect(await note(env, { ...OTHER, asked: true }, c)).toEqual({ ok: true });
      expect(env.held()).toEqual([]);
    });

    it('another note that names it, and nobody asked for it', async () => {
      const { env, c } = await begin();
      await env.forgetThing('Harrowgate Foods');
      await askedAndNo(env, c);
      expect(await note(env, OTHER, c)).toMatchObject({ ok: false, message: NOT_BY_ITSELF });
      await staysHeld(env);
    });

    it.each<[string, (env: Env, c: AgentContext) => Promise<unknown>, (env: Env, c: AgentContext) => Promise<void>]>([
      // "No. And Orbell's route planning is for Harrowgate."
      ['a fix that brings it in', async () => {}, askedAndNo],
      ['a fix that brings it in, after a question about another fix', async () => {}, async (env, c) => {
        expect(await fixer(env, c)('at nine', 'at nine for Harrowgate')).toMatchObject(ASKS);
        await nextMessage(env.h.bus, c);
      }],
      ['one that was left half done before the press', async (env, c) => {
        const real = env.h.bus.call.bind(env.h.bus);
        vi.spyOn(env.h.bus, 'call').mockImplementation(async (name, x, input) => {
          if (name === 'memory:facts:record') throw new Error('store unavailable');
          return real(name, x, input);
        });
        expect(await (await fixOf(env, c, 'route planning', 'route planning for Harrowgate', 'never-right'))()).toMatchObject({ ok: false });
        vi.restoreAllMocks();
        expect(await env.open()).not.toContain('route planning');
      }, askedAndNo],
    ])('%s', async (why, before, no) => {
      const { env, c } = await begin();
      const fix = await fixOf(env, c, 'route planning', 'route planning for Harrowgate', why.startsWith('one') ? 'never-right' : 'changed');
      await before(env, c);
      await env.forgetThing('Harrowgate Foods');
      await no(env, c);
      expect(await fix()).toMatchObject(ASKS);
      expect(await env.open()).not.toContain('route planning for Harrowgate');
      await staysHeld(env);
    });

    it('a yes, and then the agent says it in other words: it goes back to what it asked about', async () => {
      const { env, c } = await begin();
      await env.forgetThing('Harrowgate Foods');
      await askedAndNo(env, c);
      const reworded = { ...NOTE, value: 'Harrowgate, a call on Thursday', asked: true };
      expect(await note(env, reworded, c)).toMatchObject(OTHER_WAYS);
      expect(env.held()).toHaveLength(1);
      expect(await note(env, { ...NOTE, asked: true }, c)).toEqual({ ok: true });
      expect(env.held()).toEqual([]);
      expect(await note(env, reworded, c)).toEqual({ ok: true });
      expect(await env.open()).toEqual(expect.arrayContaining([NOTE.value, reworded.value]));
    });

    /** Does what the answer says, to the letter. How often it made the call again before the answer sent it to the person. */
    const follow = async (env: Env, c: AgentContext, makeThatCall: () => Promise<unknown>): Promise<number> => {
      for (let made = 0; made < 5; made += 1) {
        const { message = '' } = await note(env, { ...OTHER, asked: true }, c);
        if (!message.includes('If they said yes') || (made > 0 && message.includes("you haven't made that call again yet"))) return made;
        await makeThatCall();
      }
      throw new Error('round in circles');
    };

    it.each<[string, string, string, (env: Env, c: AgentContext) => Promise<unknown>]>([
      ['needed no yes for the name', VAN, VANS, async (env, c) => {
        await env.chat(['orbell', 'used_to_ship_for', VANS]);
        await env.h.forget({ ids: [(await scanFacts(env.h.bus, c, {})).find((row) => row.value === VANS)!.id] }, c);
      }],
      ['was made on the page in other words', 'route planning', 'route planning for Harrowgate', async () => {}],
    ])('a yes to a fix that %s: another note ends with a question to them', async (why, old, value, before) => {
      const { env, c } = await begin();
      await before(env, c);
      const { id } = (await scanFacts(env.h.bus, c, {})).find((row) => row.value === old)!;
      const fix = await fixOf(env, c, old, value);
      await env.forgetThing('Harrowgate Foods');
      expect(await fix()).toMatchObject({ ok: false, error: 'forbidden' });
      if (why.startsWith('was made')) await env.h.correct({ ids: [id], value: 'routes for Harrowgate' }, c);
      await nextMessage(env.h.bus, c);
      expect(await follow(env, c, fix)).toBe(1);
      expect(env.held()).toHaveLength(1);
      await nextMessage(env.h.bus, c);
      expect(await note(env, { ...OTHER, asked: true }, c)).toEqual({ ok: true });
      expect(env.held()).toEqual([]);
    });

    it('a fix, and they were asked about the new value only, and then it comes twice', async () => {
      const { env, c } = await begin();
      await env.chat(['orbell', 'used_to_ship_for', VANS]);
      const { id } = (await scanFacts(env.h.bus, c, {})).find((row) => row.value === VANS)!;
      await env.h.forget({ ids: [id] }, c);
      await env.forgetThing('Harrowgate Foods');
      const fix = await fixOf(env, c, VAN, VANS);
      expect(await fix()).toMatchObject({ ok: false, message: expect.stringContaining('This says something the person had taken out of memory.') });
      await nextMessage(env.h.bus, c);
      for (const _time of ['first', 'second']) {
        expect(await fix()).toMatchObject({ ok: true });
        await staysHeld(env);
      }
    });
  });

  describe('where others may hear of it', () => {
    const NOT_HERE = "this can't be saved from this conversation, whatever the wording.";
    const TOLD = /forgotten|person had|never right/i;
    const JUST_ME = { ownerUserId: ALICE };
    const IN_CHANNEL = { source: 'user', audience: 'shared' } as const;
    type Turn = Parameters<MemoryHarness['ctx']>[0];
    const turnOf = (env: Env, turn: Turn, conversationId = 'conv-channel'): AgentContext =>
      env.h.ctx({ agentId: AGENT, conversationId, userId: ALICE, ...turn });
    /** One a channel may see, for a correction to start from. */
    const learnedThere = (env: Env): Promise<unknown> =>
      engineRecord(env.h.bus, env.ctx(), [{ about: 'orbell', relation: 'opens', value: 'at nine', when: new Date().toISOString(), ownerUserId: ALICE, audience: 'shared' }]);
    const A_NOTE = { ...NOTE, about: 'the team' };

    it.each<[string, NonNullable<MemoryHarnessOptions['agent']>, Turn, string]>([
      ['the owner of a Just-me agent', JUST_ME, IN_CHANNEL, NOT_HERE],
      ['the owner of a shared agent', SHARED_WITH_BOB, IN_CHANNEL, NOT_HERE],
      ['a member who is not an owner', SHARED_WITH_BOB, { ...IN_CHANNEL, userId: BOB }, 'not an owner of this agent'],
      ['the same one, alone with it', SHARED_WITH_BOB, { userId: BOB }, 'not an owner of this agent'],
      ['an outsider, on a Just-me agent', JUST_ME, { source: 'external', audience: 'shared' }, 'only an owner of this agent'],
      ['an outsider, on a shared agent', SHARED_WITH_BOB, { source: 'external', audience: 'shared' }, 'only an owner of this agent'],
      ['an outsider whose turn says nothing of a channel', SHARED_WITH_BOB, { source: 'external' }, 'only an owner of this agent'],
      ['a turn nobody can place', SHARED_WITH_BOB, { source: 'unrecognized', audience: 'shared' }, 'only an owner of this agent'],
      // Nobody can tell where its text ends up.
      ['a scheduled task, on a Just-me agent', JUST_ME, { source: 'routine' }, 'only an owner of this agent'],
      ['a scheduled task, on a shared agent', SHARED_WITH_BOB, { source: 'routine' }, 'only an owner of this agent'],
    ])('nobody is told, nor asked: %s', async (_who, agent, turn, noFix) => {
      const env = await setup(undefined, { agent });
      await learnedThere(env);
      await env.forgetThing('Harrowgate Foods');
      const c = turnOf(env, turn);
      const before = await env.open();
      // Also not after another message: nothing waits for a yes here.
      for (const asked of [{}, { asked: true }, { asked: true }]) {
        const said = await note(env, { ...A_NOTE, ...asked }, c);
        expect(said).toMatchObject({ ok: false, error: 'forbidden', message: expect.stringContaining(NOT_HERE) });
        const fixed = await fixer(env, c)('at nine', 'at nine for Harrowgate');
        expect(fixed).toMatchObject({ ok: false, error: 'forbidden', message: expect.stringContaining(noFix) });
        for (const { message } of [said, fixed]) expect(message).not.toMatch(TOLD);
        await nextMessage(env.h.bus, c);
      }
      expect(await env.open()).toEqual(before);
      expect(env.held()).toHaveLength(1);

      // The owner alone with the agent is asked, as if nothing had been.
      const own = env.ctx('conv-a');
      await nextMessage(env.h.bus, own);
      expect(await note(env, { ...A_NOTE, asked: true }, own)).toMatchObject(ASKS);
      expect(await fixer(env, own)('at nine', 'at nine for Harrowgate')).toMatchObject(ASKS);
      await nextMessage(env.h.bus, own);
      expect(await note(env, { ...A_NOTE, asked: true }, own)).toEqual({ ok: true });
      expect(env.held()).toEqual([]);
    });

    const WHERE = [['another conversation', 'conv-channel'], ['the same one', 'conv-a']];
    it.each(WHERE)('a yes given alone does not count there: %s', async (_which, conversationId) => {
      const env = await setup(undefined, { agent: SHARED_WITH_BOB });
      await learnedThere(env);
      await env.forgetThing('Harrowgate Foods');
      const [own, channel] = [env.ctx('conv-a'), turnOf(env, IN_CHANNEL, conversationId)];
      const fix = (c: AgentContext): Promise<unknown> => fixer(env, c)('at nine', 'at nine for Harrowgate');
      expect(await note(env, { ...A_NOTE, asked: true }, own)).toMatchObject(ASKS);
      expect(await fix(own)).toMatchObject(ASKS);
      await nextMessage(env.h.bus, own);

      expect(await note(env, { ...A_NOTE, asked: true }, channel)).toMatchObject({ ok: false, message: expect.stringContaining(NOT_HERE) });
      expect(await fix(channel)).toMatchObject({ ok: false, message: expect.stringContaining(NOT_HERE) });
      expect(env.held()).toHaveLength(1);

      expect(await fix(own)).toMatchObject({ ok: true });
      expect(env.held()).toEqual([]);
    });

    it.each(WHERE.flatMap(([which, id]) => ['a note', 'a correction'].map((what) => [what, which, id] as const)))('nor does being refused there count as a question alone: %s, %s', async (what, _which, conversationId) => {
      const env = await setup(undefined, { agent: SHARED_WITH_BOB });
      await learnedThere(env);
      await env.forgetThing('Harrowgate Foods');
      const [own, channel] = [env.ctx('conv-a'), turnOf(env, IN_CHANNEL, conversationId)];
      const say = (c: AgentContext): Promise<unknown> =>
        what === 'a note' ? note(env, { ...A_NOTE, asked: true }, c) : fixer(env, c)('at nine', 'at nine for Harrowgate');
      expect(await say(channel)).toMatchObject({ ok: false, message: expect.stringContaining(NOT_HERE) });
      await replyIsOut(env.h.bus, channel);
      await messageComesIn(env.h.bus, own);
      expect(await say(own)).toMatchObject(ASKS);
      expect(env.held()).toHaveLength(1);
    });

    it('what memory says already can be said again there, and lifts nothing', async () => {
      const env = await setup(undefined, { agent: SHARED_WITH_BOB });
      await learnedThere(env);
      await env.forgetThing('Harrowgate Foods');
      const own = env.ctx('conv-a');
      await note(env, { ...A_NOTE, asked: true }, own);
      await fixer(env, own)('at nine', 'at nine for Harrowgate');
      await nextMessage(env.h.bus, own);
      const typed = [A_NOTE, { about: 'orbell', relation: 'opens', value: 'at nine for Harrowgate' }];
      for (const { about, relation, value } of typed) await env.h.remember({ about, relation, value }, own);

      const channel = turnOf(env, IN_CHANNEL, 'conv-a');
      expect(await note(env, { ...A_NOTE, asked: true, when: new Date().toISOString() }, channel)).toEqual({ ok: true });
      expect(env.held()).toHaveLength(1);
      expect(await fixer(env, channel)('at nine', 'at nine for Harrowgate')).toMatchObject({ ok: true });
      expect(env.held()).toHaveLength(1);
    });

    it('a key that can not be opened: nothing is saved there, and nobody is asked', async () => {
      const env = await setup(undefined, { agent: SHARED_WITH_BOB });
      await learnedThere(env);
      await env.forgetThing('Harrowgate Foods');
      const c = turnOf(env, IN_CHANNEL);
      const tryBoth = async (): Promise<Array<{ ok: boolean; message?: string }>> => [
        await note(env, { ...A_NOTE, asked: true }, c),
        await fixer(env, c)('at nine', 'at nine for Harrowgate'),
      ];
      env.store.broken.decrypt = true;
      for (const said of [...(await tryBoth()), ...(await nextMessage(env.h.bus, c), await tryBoth())]) {
        expect(said).toMatchObject({ ok: false, error: 'memory-unavailable' });
        expect(said.message).not.toMatch(TOLD);
      }
      env.store.broken.decrypt = false;
      await nextMessage(env.h.bus, c);
      for (const said of await tryBoth()) expect(said).toMatchObject({ ok: false, message: expect.stringContaining(NOT_HERE) });
      expect(env.held()).toHaveLength(1);
    });
  });
});
