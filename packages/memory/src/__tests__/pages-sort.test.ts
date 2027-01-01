import { PluginError, type AgentContext, type LlmCallInput, type LlmCallOutput } from '@ax/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolveMemoryAccess } from '../access.js';
import { readAllRows } from '../facts-scan.js';
import {
  changePagesDoc,
  corrected,
  deletePagesDoc,
  dropFromPages,
  emptyPages,
  forgotThing,
  pageRows,
  readPagesDoc,
  shown,
  takenBack,
  workIn,
  type PagesDoc,
} from '../pages-doc.js';
import { Unusable, type Prompt } from '../pages-prompts.js';
import { sortPages, type PassDeps } from '../pages-sort.js';
import { topicsFor } from '../pages-topics.js';
import type { MemoryCorrectOutput, MemoryPagesOutput } from '../types.js';
import {
  ALICE,
  aMoment,
  BOB,
  DEFAULT_AGENT,
  engineRecord,
  fixInChat,
  makeMemoryHarness,
  tellAgent,
  undoOf,
  type MemoryHarness,
  type MemoryHarnessOptions,
} from './harness.js';
import { askedIn, checkedAs, HARMLESS, pagesModel, REFUSED, type Asked, type Placed, type Step } from './pages-model.js';

const CUSTOMER = 'Customers and partners';
const PROJECT = 'Projects';
const PERSON = 'People';
const START = Date.parse('2026-06-01T00:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const TODAY = new Date('2026-12-30T12:00:00.000Z');

/** What it says ("about | relation | value"), and where the model puts it. */
type Memory = [says: string, page: string, thing?: string, more?: { slot?: string; owner?: string }];
type Say = (asked: Asked, call: number) => string | undefined | Promise<string | undefined>;

const harnesses: MemoryHarness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.teardown();
});

/** An agent with these memories, oldest first, and a model that knows them. */
async function world(memories: readonly Memory[], options: MemoryHarnessOptions = {}) {
  const table: Record<string, Placed> = {};
  const w = { say: undefined as Say | undefined };
  const h = await makeMemoryHarness(
    // The plugin sorts nothing itself: this host has no such model.
    { pages: { model: 'nobody/none' } },
    { storage: true, anthropic: pagesModel(table, (asked, call) => w.say?.(asked, call)), ...options },
  );
  harnesses.push(h);
  const ctx = h.ctx();
  let hours = 0;

  const add = async (...more: Memory[]): Promise<string[]> => {
    const statements = more.map(([says, page, thing, { slot, owner = ALICE } = {}]) => {
      const [about, relation, value] = says.split(' | ') as [string, string, string];
      table[value] = thing === undefined ? { page } : { page, thing };
      const when = new Date(START + (hours += 1) * HOUR).toISOString();
      return { about, relation, value, when, ownerUserId: owner, ...(slot === undefined ? {} : { slot }) };
    });
    return (await engineRecord(h.bus, ctx, statements)).records.map(({ id }) => id);
  };
  await add(...memories);

  const access = () => resolveMemoryAccess(h.bus, ctx);
  const rows = async () => pageRows(await readAllRows(h.bus, ctx, await access()));
  const doc = () => readPagesDoc(h.bus, ctx, DEFAULT_AGENT);
  const valueOf = async (): Promise<(id: string) => string> => {
    const { all } = await rows();
    return (id) => all.get(id)?.value ?? `erased ${id}`;
  };
  const idOf = async (value: string): Promise<string> => {
    const { all } = await rows();
    const found = [...all.values()].filter((row) => row.value === value);
    // A closed one only when no other says it.
    return (found.find((row) => row.until === undefined) ?? found[0]!).id;
  };
  const edit = (change: (doc: PagesDoc) => PagesDoc): Promise<void> =>
    changePagesDoc(h.bus, ctx, DEFAULT_AGENT, (now) => now && change(now));

  return Object.assign(w, {
    h,
    ctx,
    add,
    /** What the pages know of it, also when the model isn't asked: a memory a person typed. */
    know: (value: string, placed: Placed): void => void (table[value] = placed),
    sort: async (deps: Partial<PassDeps> & { ctx?: AgentContext } = {}) =>
      sortPages(h.bus, deps.ctx ?? ctx, await access(), {
        ask: asker(h, ctx),
        callsLeft: 150,
        now: () => TODAY,
        signal: new AbortController().signal,
        ...deps,
      }),
    rows,
    doc,
    idOf,
    edit,
    /** Where each memory is, by its value: "Fellside", "Fellside: aside", "loose". One without a place is left out. */
    places: async (): Promise<Record<string, string>> => {
      const [now, value] = [(await doc()) ?? emptyPages('own'), await valueOf()];
      const found: Record<string, string> = {};
      const put = (ids: readonly string[], place: string): void => ids.forEach((id) => (found[value(id)] = place));
      for (const { name, sentences, left, unseen, told, aside } of now.things) {
        put([...sentences.flatMap(({ ids }) => ids), ...left, ...unseen], name);
        put(told, `${name}: told`);
        put(aside, `${name}: aside`);
      }
      put(now.loose, 'loose');
      return found;
    },
    /** What shows: the sentences of each thing, and the values of memories shown as they are in brackets. */
    page: async (): Promise<Record<string, string[]>> => {
      const [now, all, value] = [(await doc()) ?? emptyPages('own'), await rows(), await valueOf()];
      return Object.fromEntries(
        now.things.flatMap((thing) => {
          const { sentences, more, told } = shown(thing, all) ?? { sentences: [], more: [], told: [] };
          const says = [
            ...sentences.map(({ text, ids }) => text ?? `(${ids.map(value).join(', ')})`),
            ...[...more, ...told].map((id) => `(${value(id)})`),
          ];
          return says.length === 0 ? [] : [[thing.name, says]];
        }),
      );
    },
    asked: (from = 0): Asked[] => h.anthropicCalls.slice(from).map(askedIn),
    steps: (from = 0): Step[] => h.anthropicCalls.slice(from).map((input) => askedIn(input).step),
    /** How many calls there were. */
    calls: (): number => h.anthropicCalls.length,
    correct: async (values: readonly string[], text: string): Promise<MemoryCorrectOutput> => {
      const ids = await Promise.all(values.map(idOf));
      // Not in the millisecond in which they were saved: the store can't tell then which came first.
      await aMoment();
      return h.correct({ ids, value: text });
    },
    undo: async (out: MemoryCorrectOutput): Promise<void> => void (await h.uncorrect(undoOf(out))),
    forget: async (value: string): Promise<void> => void (await h.forget({ ids: [await idOf(value)] })),
    unforget: async (value: string): Promise<void> => void (await h.unforget({ ids: [await idOf(value)] })),
  });
}

/** One call the way the worker makes it. */
function asker(h: MemoryHarness, ctx: AgentContext): PassDeps['ask'] {
  return async ({ system, user }: Prompt) => {
    const out = await h.bus.call<LlmCallInput, LlmCallOutput>('llm:call:anthropic', ctx, {
      system,
      messages: [{ role: 'user', content: user }],
    });
    if (out.stopReason !== 'end_turn') throw new Unusable('It was cut off.');
    return out.text;
  };
}

/** Runs this once, while the first call of the step is out. */
const during = (step: Step, run: () => Promise<void>): Say => {
  let ran = false;
  return async (asked) => {
    if (asked.step === step && !ran) {
      ran = true;
      await run();
    }
    return undefined;
  };
};

/** Refuses each prompt of this step with one of these values in it. */
const refusing =
  (step: Step, bad: Iterable<string>): Say =>
  ({ step: asked, values }) => {
    const all = new Set(bad);
    return asked === step && values.some((value) => all.has(value)) ? REFUSED : undefined;
  };

const TIMES = new PluginError({ code: 'rate-limited', plugin: 'llm', message: 'not now' });
const aTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
async function until(done: () => boolean | Promise<boolean>): Promise<void> {
  for (let turns = 0; turns < 5000; turns += 1) {
    if (await done()) return;
    await aTurn();
  }
  throw new Error('it never came');
}

/** Of ten things in turn, except where `own` names one. Oldest first, and `fact 1` is the newest. */
function manyFacts(count: number, own: (n: number) => string | undefined = () => undefined): Memory[] {
  return Array.from({ length: count }, (_, at) => count - at).map((n) => {
    const thing = own(n) ?? `Area ${n % 10}`;
    return [`${thing.toLowerCase()} | note | fact ${n}`, PROJECT, thing];
  });
}
const fact = (n: number): string => `fact ${n}`;
const every25th = (from: number, count: number): number[] =>
  Array.from({ length: count }, (_, at) => at + 1).filter((n) => n % 25 === from % 25);

const FELLSIDE: Memory[] = [
  ['fellside | renewal | March', CUSTOMER, 'Fellside'],
  ['fellside | contact | Maria', CUSTOMER, 'Fellside'],
];
const QUILL: Memory[] = [
  ['quill | launch | in May', PROJECT, 'Quill'],
  ['quill | budget | 20k', PROJECT, 'Quill'],
];
const LUNCH: Memory = ['lunch | booked_for | one on Friday', 'daily'];

describe('one pass', () => {
  it('sorts everything the first time', async () => {
    const w = await world([
      ...FELLSIDE,
      ['fellside | office | Leeds', CUSTOMER, 'Fellside'],
      ['assistant | told_user | Fellside pays late', CUSTOMER, 'Fellside'],
      ...QUILL,
      ['quill | owner | Sam', PROJECT, 'Quill'],
      ['quill | risk | the printer', PROJECT, 'Quill'],
      ['maria | covers | sales', PERSON, 'Maria'],
      ['maria | prefers | mornings', PERSON, 'Maria'],
      ['maria | desk | by the door', PERSON, 'Maria'],
      ['maria | knows | Welsh', PERSON, 'Maria'],
      ['maria | health | a bad back', 'private', 'Maria'],
      ['assistant | drafted | a mail to Maria about the renewal', 'daily', 'Fellside'],
      LUNCH,
    ]);
    expect(await w.sort()).toEqual({ more: false, filed: 15, written: 3 });

    expect(await w.places()).toEqual({
      March: 'Fellside',
      Maria: 'Fellside',
      Leeds: 'Fellside',
      'Fellside pays late': 'Fellside: told',
      'in May': 'Quill',
      '20k': 'Quill',
      Sam: 'Quill',
      'the printer': 'Quill',
      sales: 'Maria',
      mornings: 'Maria',
      'by the door': 'Maria',
      Welsh: 'Maria',
      'a bad back': 'Maria: aside',
      'a mail to Maria about the renewal': 'Fellside: aside',
      'one on Friday': 'loose',
    });
    expect(await w.page()).toEqual({
      Fellside: ['About March.', 'About Maria.', 'About Leeds.', '(Fellside pays late)'],
      Quill: ['About in May.', 'About 20k.', 'About Sam.', 'About the printer.'],
      Maria: ['About sales.', 'About mornings.', 'About by the door.', 'About Welsh.'],
    });
    const topics = Object.fromEntries((await w.doc())!.things.map(({ name, topic }) => [name, topic]));
    expect(topics).toEqual({ Fellside: 'customers', Quill: 'projects', Maria: 'people' });
    // Nothing was there to be the home of a note.
    expect(w.steps()).toEqual(['check', 'group', 'topic', 'aside', 'write', 'write', 'write']);
  });

  it('a second pass with nothing new makes no call', async () => {
    const w = await world([...FELLSIDE, LUNCH]);
    await w.sort();
    const [before, calls] = [await w.doc(), w.calls()];
    expect(await w.sort()).toEqual({ more: false, filed: 0, written: 0 });
    expect(w.calls()).toBe(calls);
    expect(await w.doc()).toEqual(before);
  });

  it('with no memory at all there is an empty document', async () => {
    const w = await world([]);
    expect(await w.sort()).toEqual({ more: false, filed: 0, written: 0 });
    expect(await w.doc()).toEqual(emptyPages('own'));
    expect(w.calls()).toBe(0);
  });

  it('a new memory goes to the thing it is about, and only that thing is written again', async () => {
    const w = await world([...FELLSIDE, ...QUILL]);
    await w.sort();
    const idsAndNames = async () => (await w.doc())!.things.map(({ id, name, topic }) => ({ id, name, topic }));
    const [before, calls] = [await idsAndNames(), w.calls()];
    await w.add(['fellside | seats | twelve', CUSTOMER, 'Fellside']);
    expect(await w.sort()).toEqual({ more: false, filed: 1, written: 1 });
    expect(w.steps(calls)).toEqual(['check', 'home', 'write']);
    expect(await idsAndNames()).toEqual(before);
    expect((await w.page()).Fellside).toEqual(['About March.', 'About Maria.', 'About twelve.']);
  });

  it('notes go in newest first, and to the writer oldest first', async () => {
    const w = await world([...FELLSIDE, ['fellside | seats | twelve', CUSTOMER, 'Fellside']]);
    await w.sort();
    const values = Object.fromEntries(w.asked().map((asked) => [asked.step, asked.values]));
    const newest = ['twelve', 'Maria', 'March'];
    expect(values).toEqual({ check: newest, group: newest, topic: newest, write: [...newest].reverse() });
  });

  it('those without a home are grouped newest first, whichever answer came first', async () => {
    const w = await world(FELLSIDE);
    await w.sort();
    await w.add(...manyFacts(61));
    const calls = w.calls();
    w.say = async ({ step, values }) => {
      if (step === 'home' && values.includes(fact(1))) for (let turns = 0; turns < 20; turns += 1) await aTurn();
      return undefined;
    };
    await w.sort({ callsLeft: 10_000 });
    const grouped = w.asked(calls).find(({ step }) => step === 'group')!.values;
    expect(grouped).toEqual(Array.from({ length: 61 }, (_, at) => fact(at + 1)));
  });

  it('the writer knows what day it is', async () => {
    const w = await world(FELLSIDE);
    await w.sort();
    expect(JSON.stringify(w.h.anthropicCalls.at(-1))).toContain('Today is December 30, 2026');
  });

  it('two at the same time file nothing twice', async () => {
    const w = await world([...FELLSIDE, ...QUILL, LUNCH]);
    const passes = await Promise.all([w.sort(), w.sort()]);
    expect(passes.map(({ filed }) => filed).sort()).toEqual([0, 5]);
    expect((await w.doc())!.things.map(({ name }) => name)).toEqual(['Quill', 'Fellside']);
    expect((await w.doc())!.loose).toHaveLength(1);
  });

  it('with nothing that may show there is no thing to put it with', async () => {
    const w = await world([LUNCH, ['maria | health | a bad back', 'private', 'Maria']]);
    expect(await w.sort()).toEqual({ more: false, filed: 2, written: 0 });
    expect(await w.places()).toEqual({ 'one on Friday': 'loose', 'a bad back': 'loose' });
    expect(w.steps()).toEqual(['check']);
  });

  it('a home is offered with the first of what its page says', async () => {
    const w = await world([...FELLSIDE, ...QUILL, ['fellside | office | Leeds', CUSTOMER, 'Fellside']]);
    const long = `Quill ${'goes on '.repeat(30)}`.trim();
    // Quill gets no sentence, and its newest memory is a long one.
    await w.add([`quill | plan | ${long}`, PROJECT, 'Quill']);
    w.say = ({ step, things }) => (step === 'write' && things[0] === 'Quill' ? REFUSED : undefined);
    await w.sort();
    const calls = w.calls();
    await w.add(LUNCH, ['fellside | seats | twelve', CUSTOMER, 'Fellside']);
    await w.sort();
    const home = w.asked(calls).find(({ step }) => step === 'home')!;
    expect(home.user.split('\n').filter((line) => line.startsWith('[')).sort()).toEqual([
      `[0] Quill (Projects): ${`quill: plan: ${long}`.slice(0, 120).trim()} quill: budget: 20k`,
      '[1] 2026-06-01 fellside: seats: twelve',
      '[1] Fellside (Customers and partners): About March. About Maria.',
    ]);
  });
});

describe('a name that may tell', () => {
  /** Harrow, whose own memory a private one replaced, so that only a search-only one is live. */
  const onlyAside = async (...more: Memory[]) => {
    const w = await world([...FELLSIDE, ['harrow | role | our oldest customer', CUSTOMER, 'Harrow', { slot: 'role' }], ...more]);
    await w.sort();
    await w.add(['harrow | role | a customer in debt', 'private', 'Harrow', { slot: 'role' }]);
    await w.sort();
    expect((await w.places())['a customer in debt']).toBe('Harrow: aside');
    return w;
  };
  /** Which prompts of the next pass have it. */
  const promptsWith = async (w: Awaited<ReturnType<typeof world>>, name: string): Promise<Step[]> => {
    const calls = w.calls();
    await w.add(['fellside | seats | twelve', CUSTOMER, 'Fellside'], LUNCH);
    await w.sort();
    expect(w.steps(calls)).toEqual(expect.arrayContaining(['home', 'aside']));
    return w.asked(calls).flatMap(({ step, user }) => (user.includes(name) ? [step] : []));
  };

  it('is offered while nothing was taken away', async () => {
    expect(await promptsWith(await onlyAside(), 'Harrow')).toEqual(['home', 'aside']);
  });

  it('is not after a Forget', async () => {
    const w = await onlyAside(['harrow | plan | a takeover', CUSTOMER, 'Harrow']);
    await w.forget('a takeover');
    // It keeps its name for the Undo.
    expect((await w.doc())!.things.map(({ name }) => name)).toContain('Harrow');
    expect(await promptsWith(w, 'Harrow')).toEqual([]);
    expect((await w.doc())!.things.map(({ name }) => name)).toContain('Harrow');
  });

  it('is not when a memory is gone for good', async () => {
    const w = await world([
      ...FELLSIDE,
      ['harrow | plan | a takeover', CUSTOMER, 'Harrow'],
      ['assistant | told_user | Harrow is in Leeds', CUSTOMER, 'Harrow'],
    ]);
    await w.sort();
    const id = await w.idOf('a takeover');
    await w.forget('a takeover');
    await w.h.bus.call('memory:facts:erase', w.ctx, { ids: [id] });
    expect(await promptsWith(w, 'Harrow')).toEqual([]);
    // What it told still explains the name.
    expect((await w.doc())!.things.find(({ name }) => name === 'Harrow')).toMatchObject({ lost: true });
  });

  it('is offered while other memories of its own show, without what was forgotten', async () => {
    const w = await world([...FELLSIDE, ...QUILL]);
    // Quill has no sentences, so its memories are shown as they are.
    w.say = ({ step, things }) => (step === 'write' && things[0] === 'Quill' ? REFUSED : undefined);
    await w.sort();
    for (const value of ['Maria', '20k']) await w.forget(value);
    const calls = w.calls();
    await w.add(['fellside | seats | twelve', CUSTOMER, 'Fellside'], LUNCH);
    await w.sort();
    expect(w.steps(calls)).toEqual(['check', 'home', 'aside', 'write']);
    for (const { step, user } of w.asked(calls)) {
      expect(user).not.toMatch(/Maria|20k/);
      // The other list has only names.
      if (step !== 'home') continue;
      expect(user).toContain('Fellside (Customers and partners): About March.\n');
      expect(user).toContain('Quill (Projects): quill: launch: in May\n');
    }
  });

  it('and what is for search only under it stays that, and is still forgotten with what the others are under', async () => {
    const w = await world([
      ...FELLSIDE,
      ['harrow | plan | a takeover', CUSTOMER, 'Harrow takeover'],
      ['harrow | contact | Priya', CUSTOMER, 'Harrow takeover'],
      ['harrow | contact_health | a bad back', 'private', 'Harrow takeover'],
    ]);
    await w.sort();
    // Asked again, the model would let it on a page.
    for (const value of ['Priya', 'a bad back']) w.know(value, { page: CUSTOMER, thing: 'Harrow' });
    await w.forget('a takeover');
    const calls = w.calls();
    expect(await w.sort()).toEqual({ more: false, filed: 1, written: 1 });
    expect(w.asked(calls).filter(({ step }) => step === 'check').map(({ values }) => values)).toEqual([['Priya']]);
    expect(await w.places()).toMatchObject({ Priya: 'Harrow', 'a bad back': 'Harrow: aside' });
    const quiet = w.calls();
    expect(await w.sort()).toEqual({ more: false, filed: 0, written: 0 });
    expect(w.calls()).toBe(quiet);
  });

  it('nothing in the document is about a memory that is gone for good', async () => {
    const w = await world([...FELLSIDE, ...QUILL]);
    await w.sort();
    w.know('It renews in May.', { page: CUSTOMER, thing: 'Fellside' });
    const out = await w.correct(['March'], 'It renews in May.');
    await w.undo(out);
    const quill = (await w.doc())!.things.find(({ name }) => name === 'Quill')!;
    const ids = [out.saved[0]!.id, await w.idOf('in May'), await w.idOf('20k')];
    await w.edit((now) => forgotThing(now, quill.id, ids.slice(1), TODAY.toISOString()));
    for (const value of ['in May', '20k']) await w.forget(value);
    expect(await w.doc()).toMatchObject({ undone: [ids[0]], forgotten: [{ thing: 'Quill' }] });

    await w.h.bus.call('memory:facts:erase', w.ctx, { ids });
    await w.sort();
    expect(await w.doc()).toMatchObject({ undone: [], forgotten: [] });
    expect(JSON.stringify(await w.doc())).not.toContain('Quill');
  });

  it('goes before the first call, with its memories', async () => {
    const w = await world([
      ...FELLSIDE,
      ['harrow | plan | a takeover', CUSTOMER, 'Harrow takeover'],
      ['harrow | contact | Priya', CUSTOMER, 'Harrow takeover'],
    ]);
    await w.sort();
    await w.forget('a takeover');
    w.know('Priya', { page: CUSTOMER, thing: 'Harrow' });
    const calls = w.calls();
    await w.sort();
    expect(w.asked(calls).map(({ step }) => step)).toEqual(['check', 'home', 'group', 'topic', 'write']);
    for (const { user } of w.asked(calls)) expect(user).not.toContain('takeover');
    expect(await w.places()).toMatchObject({ Priya: 'Harrow', 'a takeover': '' });
  });
});

describe('a name from what a person corrected', () => {
  const JOB = 'Pellworth Labs';
  const NEW_JOB = 'You work at Brindle and Moss.';
  const YOU = 'About you';
  const me = `user:${ALICE}`;
  /** Their job gave the thing its name, and something else is in there too. */
  const atWork = async (...more: Memory[]) => {
    const w = await world([
      ...FELLSIDE,
      [`${me} | works_at | ${JOB}`, YOU, JOB, { slot: 'works_at' }],
      [`${me} | commute | by bike`, YOU, JOB],
      ...more,
    ]);
    await w.sort();
    w.know(NEW_JOB, { page: YOU, thing: 'Brindle and Moss' });
    w.know('by bike', { page: YOU, thing: 'Getting around' });
    return w;
  };
  const names = async (w: Awaited<ReturnType<typeof world>>): Promise<string[]> => (await w.doc())!.things.map(({ name }) => name);
  const isQuiet = async (w: Awaited<ReturnType<typeof world>>): Promise<void> => {
    const calls = w.calls();
    expect(await w.sort()).toEqual({ more: false, filed: 0, written: 0 });
    expect(w.calls()).toBe(calls);
  };

  it('goes with the next pass, and until its memories have a new place the page stays as it is', async () => {
    const w = await atWork();
    await w.correct([JOB], NEW_JOB);
    const before = await w.page();
    expect(before[JOB]).toEqual([NEW_JOB, 'About by bike.']);
    const seen: Record<string, string[]>[] = [];
    w.say = async ({ step }) => {
      if (step !== 'write') seen.push(await w.page());
      return undefined;
    };
    const calls = w.calls();
    expect(await w.sort()).toMatchObject({ more: false });
    // Only what was typed is checked: the others were.
    expect(w.asked(calls)[0]).toMatchObject({ step: 'check', values: [NEW_JOB] });
    expect(w.steps(calls).filter((step) => step === 'check')).toHaveLength(1);
    expect(seen).toEqual(['check', 'home', 'group', 'topic'].map(() => before));
    expect(await w.page()).toEqual({ Fellside: ['About March.', 'About Maria.'], 'Brindle and Moss': [`About ${NEW_JOB}.`], 'Getting around': ['About by bike.'] });
    expect(JSON.stringify(await w.doc())).not.toContain('Pellworth');
    for (const { step, user } of w.asked(calls)) if (step !== 'check') expect(user, step).not.toContain('Pellworth');
    await isQuiet(w);
  });

  it('also when all else was done before', async () => {
    const w = await atWork();
    const out = await w.correct([JOB], NEW_JOB);
    // Checked and written by a pass that didn't look at the name.
    await w.edit((now) => ({ ...now, typed: now.typed.filter((id) => id !== out.saved[0]!.id) }));
    expect(workIn((await w.doc())!, await w.rows())).toMatchObject({ fresh: [], typed: [], toPart: [], toWrite: [] });
    expect(await w.sort()).toMatchObject({ more: false, written: 2 });
    expect(await names(w)).toEqual(['Fellside', 'Brindle and Moss', 'Getting around']);
    await isQuiet(w);
  });

  it.each<[why: string, more: Memory[], text: string]>([
    ['the new words have it', [], 'You work at Pellworth Labs in Leeds.'],
    ['another memory there says it', [[`${me} | laptop | from Pellworth Labs`, YOU, JOB]], NEW_JOB],
    ['the agent told it there', [['assistant | told_user | Pellworth Labs is closed on Friday', YOU, JOB]], NEW_JOB],
  ])('stays when %s', async (_why, more, text) => {
    const w = await atWork(...more);
    w.know(text, { page: YOU, thing: JOB });
    await w.correct([JOB], text);
    const { id } = (await w.doc())!.things.find(({ name }) => name === JOB)!;
    await w.sort();
    expect((await w.doc())!.things.find(({ name }) => name === JOB)?.id).toBe(id);
    await isQuiet(w);
  });

  it('that says who it is about stays when a sentence about them is corrected', async () => {
    const w = await world([
      ['theo brandt | role | on your team', PERSON, 'Theo Brandt'],
      ['theo brandt | prefers | written questions', PERSON, 'Theo Brandt'],
    ]);
    await w.sort();
    w.know('He likes a call better.', { page: PERSON, thing: 'Theo Brandt' });
    await w.correct(['written questions'], 'He likes a call better.');
    await w.sort();
    expect(await w.page()).toEqual({ 'Theo Brandt': ['About on your team.', 'He likes a call better.'] });
  });

  it('goes though one for search only says it, which stays for search only and is not asked about again', async () => {
    const w = await atWork([`${me} | sick_leave | ill, and Pellworth Labs knows`, 'private', JOB]);
    expect((await w.places())['ill, and Pellworth Labs knows']).toBe(`${JOB}: aside`);
    await w.correct([JOB], NEW_JOB);
    const calls = w.calls();
    await w.sort();
    expect(await names(w)).toEqual(['Fellside', 'Brindle and Moss', 'Getting around']);
    expect((await w.places())['ill, and Pellworth Labs knows']).toMatch(/^loose$|: aside$/);
    expect(w.asked(calls).filter(({ step, values }) => step === 'check' && values.length > 1)).toEqual([]);
    await isQuiet(w);
  });

  it('takes nothing private onto a page when the pass stops before that has another place', async () => {
    const ill = 'ill, and Pellworth Labs knows';
    for (const when of ['aside', 'write'] as const) {
      const w = await atWork([`${me} | sick_leave | ${ill}`, 'private', JOB]);
      await w.correct([JOB], NEW_JOB);
      // Asked again, the model would let it on a page.
      w.know(ill, { page: YOU, thing: 'Getting around' });
      w.say = ({ step }) => {
        if (step === when) throw TIMES;
        return undefined;
      };
      await expect(w.sort()).rejects.toThrow(TIMES);
      expect(await names(w)).not.toContain(JOB);
      w.say = undefined;
      const calls = w.calls();
      while ((await w.sort()).more);
      expect(w.asked(calls).filter(({ step }) => step === 'check'), when).toEqual([]);
      expect((await w.places())[ill], when).toMatch(/^loose$|[^:]: aside$/);
      expect(JSON.stringify(await w.page())).not.toContain('ill, and');
      await isQuiet(w);
    }
  });

  it('goes when what was typed is private, and that is on no page', async () => {
    const w = await atWork();
    w.know(NEW_JOB, { page: 'private' });
    await w.correct([JOB], NEW_JOB);
    while ((await w.sort()).more);
    expect(await w.page()).toEqual({ Fellside: ['About March.', 'About Maria.'], 'Getting around': ['About by bike.'] });
    expect(JSON.stringify(await w.doc())).not.toContain('Pellworth');
    await isQuiet(w);
  });

  it('with a model that is down the page stays as it is', async () => {
    const w = await atWork();
    await w.correct([JOB], NEW_JOB);
    const before = await w.page();
    for (const down of ['check', 'home', 'group', 'topic'] as const) {
      w.say = ({ step }) => {
        if (step === down) throw TIMES;
        return undefined;
      };
      await expect(w.sort()).rejects.toThrow(TIMES);
      expect(await w.page(), down).toEqual(before);
    }
    w.say = undefined;
    await w.sort();
    expect(await names(w)).toEqual(['Fellside', 'Brindle and Moss', 'Getting around']);
  });

  it.each(['the agent’s fix', 'a fix that a person made in the chat'])('goes after %s', async (who) => {
    const w = await atWork();
    const statement = { about: me, relation: 'works_at', value: NEW_JOB, when: new Date(Date.now()).toISOString(), slot: 'works_at', ownerUserId: ALICE };
    if (who === 'the agent’s fix') await engineRecord(w.h.bus, w.ctx, [{ ...statement, provenance: 'agent' }]);
    else await engineRecord(w.h.bus, w.ctx, [{ ...statement, provenance: 'human' }]);
    expect(Object.keys(await w.page())).toContain(JOB);
    expect(await w.sort()).toMatchObject({ more: false });
    expect(await w.page()).toMatchObject({ 'Brindle and Moss': [`About ${NEW_JOB}.`], 'Getting around': ['About by bike.'] });
    expect(JSON.stringify(await w.doc())).not.toContain('Pellworth');
    await isQuiet(w);
  });

  it('stays when that fix says the word too, though the new memory has no place yet', async () => {
    const w = await atWork();
    const value = 'Pellworth Labs, in the Leeds office';
    await w.add([`${me} | desk | upstairs`, YOU, JOB]);
    await w.sort();
    w.know(value, { page: YOU, thing: JOB });
    await engineRecord(w.h.bus, w.ctx, [
      { about: me, relation: 'works_at', value, when: new Date(Date.now()).toISOString(), slot: 'works_at', ownerUserId: ALICE, provenance: 'agent' },
    ]);
    const { id } = (await w.doc())!.things.find(({ name }) => name === JOB)!;
    await w.sort();
    expect((await w.doc())!.things.find(({ name }) => name === JOB)?.id).toBe(id);
    expect((await w.places())[value]).toBe(JOB);
  });

  it('takes what the agent told there along', async () => {
    const w = await atWork(['assistant | told_user | the bus is late', YOU, JOB]);
    await w.correct([JOB], NEW_JOB);
    expect((await w.places())['the bus is late']).toBe(`${JOB}: told`);
    w.know('the bus is late', { page: YOU, thing: 'Getting around' });
    await w.sort();
    expect((await w.places())['the bus is late']).toBe('Getting around: told');
    await isQuiet(w);
  });

  it('is offered for nothing new when nothing in it shows', async () => {
    const w = await world([...FELLSIDE, [`${me} | works_at | ${JOB}`, YOU, JOB, { slot: 'works_at' }]]);
    await w.sort();
    w.know(NEW_JOB, { page: 'private' });
    await w.correct([JOB], NEW_JOB);
    await w.sort();
    const calls = w.calls();
    await w.add([`${me} | commute | by bike`, YOU, 'Getting around']);
    await w.sort();
    expect(w.steps(calls)).toContain('home');
    for (const { user } of w.asked(calls)) expect(user).not.toContain('Pellworth');
  });

  it('stays over what the pass has no calls for, and the next one goes on with it', async () => {
    const many = Array.from({ length: 90 }, (_, n): Memory => [`${me} | habit_${n} | habit ${n}`, YOU, JOB]);
    const w = await atWork(...many);
    for (const n of many.keys()) w.know(`habit ${n}`, { page: YOU, thing: 'Habits' });
    await w.correct([JOB], NEW_JOB);
    const inIt = async (): Promise<number> => Object.values(await w.places()).filter((place) => place === JOB).length;
    let passes = 0;
    for (let more = true; more; passes += 1) {
      const had = await inIt();
      ({ more } = await w.sort({ callsLeft: 40 }));
      expect(await inIt()).toBeLessThan(had);
      expect(workIn((await w.doc())!, await w.rows()).fresh).toEqual([]);
    }
    expect(passes).toBeGreaterThan(1);
    expect(await names(w)).toEqual(['Fellside', 'Brindle and Moss', 'Habits', 'Getting around']);
    await isQuiet(w);
  });

  it.each(['still stands', 'was taken back'])('says nothing that is forgotten under another heading by now, when the correction %s', async (then) => {
    const both = 'Pellworth Fairs';
    const w = await world([
      ...FELLSIDE,
      [`${me} | works_at | ${JOB}`, YOU, both, { slot: 'works_at' }],
      ...Array.from({ length: 70 }, (_, n): Memory => [`${me} | habit_${n} | habit ${n}`, YOU, both]),
      [`${me} | runs | the fairs in May`, YOU, both],
    ]);
    await w.sort();
    for (let n = 0; n < 70; n += 1) w.know(`habit ${n}`, { page: YOU, thing: 'Habits' });
    w.know('the fairs in May', { page: YOU, thing: 'Fairs' });
    w.know(NEW_JOB, { page: YOU, thing: 'Brindle and Moss' });
    const out = await w.correct([JOB], NEW_JOB);
    // It has calls for the newest 60 of them.
    expect(await w.sort({ callsLeft: 40 })).toMatchObject({ more: true });
    expect(await w.places()).toMatchObject({ 'the fairs in May': 'Fairs', 'habit 0': both });
    expect(Object.keys(await w.page())).toContain(both);
    if (then === 'was taken back') {
      await w.undo(out);
      // That had left as well, and the rest doesn't say "Fairs". So it waits for the next pass (limit 87).
      expect(Object.keys(await w.page())).not.toContain(both);
    }
    await w.forget('the fairs in May');
    expect(Object.keys(await w.page()).join()).not.toContain('Fairs');
    w.know(JOB, { page: YOU, thing: JOB });
    while ((await w.sort()).more);
    // "Fairs" is on no page, and waits for the Undo of that.
    expect(await names(w)).not.toContain(both);
    expect(Object.keys(await w.page()).join()).not.toContain('Fairs');
    expect(Object.values(await w.page()).flat().join()).toContain(then === 'was taken back' ? `About ${JOB}.` : `About ${NEW_JOB}.`);
    await isQuiet(w);
  });

  it('says nothing that an older version erased under another heading: it doesn’t know this document', async () => {
    const both = 'Pellworth Fairs';
    const w = await atWork();
    const id = await w.add([`${me} | runs | the fairs in May`, YOU, 'Fairs']);
    await w.sort();
    await w.edit((now) => ({ ...now, things: now.things.map((one) => (one.name === JOB ? { ...one, name: both, moved: id } : one)) }));
    await isQuiet(w);
    expect((await names(w)).sort()).toEqual(['Fairs', 'Fellside', both]);
    w.know(JOB, { page: YOU, thing: JOB });
    await w.forget('the fairs in May');
    // Nor has it a place any more.
    await w.edit((now) => ({ ...now, things: now.things.filter(({ name }) => name !== 'Fairs') }));
    await w.h.bus.call('memory:facts:erase', w.ctx, { ids: id });
    await w.sort();
    expect((await names(w)).sort()).toEqual(['Fellside', 'Getting around', JOB]);
    await isQuiet(w);
  });

  it('goes in the end, though the model refuses many of its memories', async () => {
    const many = Array.from({ length: 58 }, (_, n): Memory => [`${me} | habit_${n} | habit ${n}`, YOU, JOB]);
    const w = await atWork(...many);
    for (const n of many.keys()) w.know(`habit ${n}`, { page: YOU, thing: 'Habits' });
    await w.correct([JOB], NEW_JOB);
    const bad = Array.from({ length: 12 }, (_, n) => `habit ${n * 5}`);
    w.say = (asked, call) => refusing('home', bad)(asked, call) ?? refusing('group', bad)(asked, call);
    // Each pass has a new day's calls.
    let passes = 0;
    while ((await w.sort()).more && passes < 20) passes += 1;
    expect(passes).toBeLessThan(20);
    expect(await names(w)).not.toContain(JOB);
    await isQuiet(w);
  });

  describe('with somebody in there whom nobody can name', () => {
    const TOOK = 'They will be taken over in June.';
    const ACCOUNT = 'the Harrow account';
    /** A shared agent. Bob leaves after the first pass, so no pass can move what is about him. */
    const withBob = async (...memories: Memory[]) => {
      let hasLeft = false;
      const w = await world(memories, {
        agent: { shared: true, members: new Set([ALICE, BOB]) },
        authUser: (id) => {
          if (id === BOB && hasLeft) throw new Error('no such account');
          return { id, displayName: id === ALICE ? 'Alice' : 'Bob' };
        },
      });
      await w.sort();
      hasLeft = true;
      return w;
    };
    const aboutBob = (value: string, page: string, thing: string): Memory => [`user:${BOB} | covers | ${value}`, page, thing, { owner: BOB }];
    const TAKEOVER: Memory[] = [
      ['harrow | plan | a takeover', CUSTOMER, 'Harrow takeover'],
      ['harrow | contact | Priya', CUSTOMER, 'Harrow takeover'],
      aboutBob(ACCOUNT, CUSTOMER, 'Harrow takeover'),
    ];
    /** How many passes there were until nothing was left to do. */
    const toItsEnd = async (w: Awaited<ReturnType<typeof world>>): Promise<number> => {
      let passes = 1;
      while ((await w.sort()).more && passes < 20) passes += 1;
      await isQuiet(w);
      return passes;
    };

    it('the same name again is a new one: the model read only what is in use', async () => {
      const w = await withBob(...TAKEOVER);
      w.know(TOOK, { page: CUSTOMER, thing: 'harrow “takeover”' });
      w.know('Priya', { page: CUSTOMER, thing: 'harrow “takeover”' });
      await w.correct(['a takeover'], TOOK);
      expect(await toItsEnd(w)).toBe(1);
      expect(await w.places()).toEqual({ [TOOK]: 'Harrow takeover', Priya: 'Harrow takeover', [ACCOUNT]: 'Harrow takeover' });
      expect((await w.page())['Harrow takeover']).toEqual(['About Priya.', `About ${ACCOUNT}.`, `About ${TOOK}.`]);
      // It is a heading like any other: something new can go there.
      await w.add(['harrow | seats | twelve', CUSTOMER, 'Harrow takeover']);
      const calls = w.calls();
      await w.sort();
      expect(w.steps(calls)).toEqual(['check', 'home', 'write']);
      // And when that one is corrected, too, all of it gets a new home.
      w.know('There is no deal any more.', { page: CUSTOMER, thing: 'Harrow' });
      for (const value of ['Priya', 'twelve']) w.know(value, { page: CUSTOMER, thing: 'Harrow' });
      w.know('They took over Quill.', { page: CUSTOMER, thing: 'Harrow' });
      await w.correct([TOOK], 'The takeover is off.');
      w.know('The takeover is off.', { page: CUSTOMER, thing: 'Harrow' });
      await toItsEnd(w);
      await w.correct(['The takeover is off.'], 'There is no deal any more.');
      await toItsEnd(w);
      expect(await w.places()).toMatchObject({ Priya: 'Harrow', twelve: 'Harrow', 'There is no deal any more.': 'Harrow', [ACCOUNT]: 'Harrow takeover' });
    });

    /** Corrected, and the correction too, before a pass has checked it. The model gives the old name again. */
    const twice = async (first: Placed) => {
      const w = await withBob(['harrow | plan | a takeover', CUSTOMER, 'Harrow takeover', { slot: 'plan' }], ...TAKEOVER.slice(1));
      w.know('They will be taken over.', first);
      w.know(TOOK, { page: CUSTOMER, thing: 'Harrow takeover' });
      await w.correct(['a takeover'], 'They will be taken over.');
      const out = await w.correct(['They will be taken over.'], TOOK);
      await toItsEnd(w);
      expect(await w.places()).toEqual({ [TOOK]: 'Harrow takeover', Priya: 'Harrow takeover', [ACCOUNT]: 'Harrow takeover' });
      return { w, out };
    };

    it('also when the correction was corrected before its check, and later ones are worked on as ever', async () => {
      const { w } = await twice({ page: CUSTOMER, thing: 'Harrow takeover' });
      for (const value of ['12 seats', '22 seats']) {
        await w.add([`harrow | ${value.replace(' ', '_')} | ${value}`, CUSTOMER, 'Harrow takeover']);
        const calls = w.calls();
        expect(await toItsEnd(w)).toBe(1);
        expect(w.asked(calls).find(({ step }) => step === 'home')!.values).toEqual([value]);
      }
      const LAST = 'Harrow stays independent.';
      for (const value of ['Priya', '12 seats', '22 seats', LAST]) w.know(value, { page: CUSTOMER, thing: 'Harrow' });
      w.know('The takeover was called off.', { page: CUSTOMER, thing: 'Harrow takeover' });
      await w.correct([TOOK], 'The takeover was called off.');
      await toItsEnd(w);
      await w.correct(['The takeover was called off.'], LAST);
      await toItsEnd(w);
      expect(await w.places()).toMatchObject({ Priya: 'Harrow', '12 seats': 'Harrow', '22 seats': 'Harrow', [LAST]: 'Harrow', [ACCOUNT]: 'Harrow takeover' });
    });

    it.each(['an Undo', 'a Forget'])('and that one is checked before it shows, when %s of the other brings it back', async (how) => {
      const { w, out } = await twice({ page: 'private' });
      if (how === 'an Undo') await w.undo(out);
      else await w.forget(TOOK);
      const { all, live } = await w.rows();
      expect([...live].map((id) => all.get(id)!.value)).toContain('They will be taken over.');
      expect(JSON.stringify(await w.page())).not.toContain('They will be taken over.');
      const calls = w.calls();
      await toItsEnd(w);
      // Asked about once: of two answers, the second could put it on a page.
      const checked = w.asked(calls).flatMap(({ step, values }) => (step === 'check' ? values : []));
      expect(checked.filter((value) => value === 'They will be taken over.')).toHaveLength(1);
      expect(JSON.stringify(await w.page())).not.toContain('They will be taken over.');
    });

    /** Only Bob's is left under the old name. The next pass takes Priya out of another thing, and the model says the old one. */
    const backFromAnother = async () => {
      const w = await withBob(...TAKEOVER);
      w.know(TOOK, { page: CUSTOMER, thing: 'Harrow merger' });
      w.know('Priya', { page: CUSTOMER, thing: 'Harrow merger' });
      await w.correct(['a takeover'], TOOK);
      await w.add(['harrow | rumour | a merger', CUSTOMER, 'Harrow merger']);
      await toItsEnd(w);
      expect(await w.places()).toMatchObject({ Priya: 'Harrow merger', [ACCOUNT]: 'Harrow takeover' });
      w.know('Priya', { page: CUSTOMER, thing: 'Harrow takeover' });
      w.know(TOOK, { page: CUSTOMER, thing: 'Harrow in June' });
      w.know('no news', { page: CUSTOMER, thing: 'Harrow in June' });
      await w.correct(['a merger'], 'no news');
      return w;
    };

    it('also when somebody corrects something there meanwhile: then the next pass does it', async () => {
      const w = await backFromAnother();
      w.know('nobody covers them', { page: CUSTOMER, thing: 'Harrow takeover' });
      w.say = during('group', async () => void (await w.correct([ACCOUNT], 'nobody covers them')));
      await w.sort();
      // Its Undo finds the old one there.
      expect(await w.places()).toMatchObject({ 'nobody covers them': 'Harrow takeover', [ACCOUNT]: 'Harrow takeover', 'a takeover': 'Harrow takeover' });
      expect(await toItsEnd(w)).toBeLessThan(3);
      expect(await w.places()).toEqual({ Priya: 'Harrow takeover', 'nobody covers them': 'Harrow takeover', [TOOK]: 'Harrow in June', 'no news': 'Harrow in June' });
    });

    it('also when only what has no new home is left there, and the name comes from another thing', async () => {
      const w = await backFromAnother();
      expect(await toItsEnd(w)).toBe(1);
      expect(await w.places()).toMatchObject({ Priya: 'Harrow takeover', [ACCOUNT]: 'Harrow takeover', [TOOK]: 'Harrow in June' });
      // It is a heading like any other again, and goes when it is out of date.
      await w.add(['harrow | talk | of a takeover', CUSTOMER, 'Harrow takeover']);
      await toItsEnd(w);
      for (const value of ['Priya', 'nobody talks']) w.know(value, { page: CUSTOMER, thing: 'Harrow' });
      await w.correct(['of a takeover'], 'nobody talks');
      await toItsEnd(w);
      expect(await w.places()).toMatchObject({ Priya: 'Harrow', 'nobody talks': 'Harrow' });
    });

    it('and its Undo brings back the old one', async () => {
      const w = await withBob(...TAKEOVER);
      w.know(TOOK, { page: CUSTOMER, thing: 'Harrow takeover' });
      const out = await w.correct(['a takeover'], TOOK);
      await toItsEnd(w);
      await w.undo(out);
      await toItsEnd(w);
      // Bob's isn't on a page then, as whenever a thing loses its name.
      expect(await w.places()).toEqual({ 'a takeover': 'Harrow takeover', Priya: 'Harrow takeover' });
    });

    it('one that came from a memory taken back meanwhile goes', async () => {
      const w = await withBob(...TAKEOVER);
      w.know(TOOK, { page: CUSTOMER, thing: 'Harrow merger' });
      await w.correct(['a takeover'], TOOK);
      // From a chat. With Priya's it gives the same name again.
      await w.add(['harrow | rumour | another takeover', CUSTOMER, 'Harrow takeover']);
      w.say = during('topic', async () => {
        w.know('Priya', { page: CUSTOMER, thing: 'Harrow' });
        const id = await w.idOf('another takeover');
        await w.h.bus.call('memory:facts:supersede', w.ctx, { ids: [id] });
        await w.edit((now) => takenBack(now, [id]));
      });
      await w.sort();
      w.say = undefined;
      await toItsEnd(w);
      expect(Object.keys(await w.page()).sort()).toEqual(['Harrow', 'Harrow merger']);
    });

    it('a private memory that was corrected doesn’t make it old: no name comes from one', async () => {
      const w = await withBob(...TAKEOVER, ['harrow | rumour | the takeover makes Carol ill', 'private', 'Harrow takeover']);
      w.know('Carol is fine.', { page: 'private' });
      await w.correct(['the takeover makes Carol ill'], 'Carol is fine.');
      expect(await toItsEnd(w)).toBe(1);
      w.know(TOOK, { page: CUSTOMER, thing: 'Harrow takeover' });
      const calls = w.calls();
      await w.correct(['a takeover'], TOOK);
      expect(await toItsEnd(w)).toBe(1);
      expect(await w.places()).toEqual({
        [TOOK]: 'Harrow takeover',
        Priya: 'Harrow takeover',
        [ACCOUNT]: 'Harrow takeover',
        'the takeover makes Carol ill': 'Harrow takeover: aside',
        'Carol is fine.': 'Harrow takeover: aside',
      });
      for (const { user } of w.asked(calls)) expect(user).not.toContain('Carol');
    });

    it.each([
      ['', false],
      [', also one that had left it', true],
    ])('one learned in a chat goes there when it is private, and nobody is asked where%s', async (_what, hadLeft) => {
      const w = await withBob(TAKEOVER[0]!, TAKEOVER[2]!);
      const SICK = 'Carol is ill, so nothing happens.';
      w.know(SICK, { page: 'private' });
      const { saved } = await w.correct(['a takeover'], SICK);
      // The agent saves a fix without telling the pages.
      const ids = new Set(saved.map(({ id }) => id));
      await w.edit((now) => ({
        ...now,
        typed: [],
        things: now.things.map((one) => ({
          ...one,
          sentences: one.sentences.filter((said) => !said.ids.some((id) => ids.has(id))),
          moved: hadLeft ? [...ids] : [],
        })),
      }));
      expect(await w.places()).not.toHaveProperty(SICK);
      const calls = w.calls();
      await toItsEnd(w);
      expect(w.steps(calls)).toEqual(['check']);
      expect(await w.places()).toMatchObject({ [SICK]: 'Harrow takeover: aside' });
    });

    it('a correction doesn’t go back to the old name when nothing that shows is left there', async () => {
      const w = await withBob(...TAKEOVER);
      for (const value of [TOOK, 'Priya']) w.know(value, { page: CUSTOMER, thing: 'Harrow merger' });
      await w.add(['harrow | rumour | a merger', CUSTOMER, 'Harrow merger']);
      await w.correct(['a takeover'], TOOK);
      await toItsEnd(w);
      expect(await w.places()).toMatchObject({ [TOOK]: 'Harrow merger', [ACCOUNT]: 'Harrow takeover' });
      // One correction for two things goes to the first. Nothing that shows is left under the old name.
      await w.edit((now) => ({ ...now, things: [...now.things].reverse() }));
      await w.correct(['a merger', ACCOUNT], 'nothing is decided');
      for (const value of [TOOK, 'Priya', 'nothing is decided']) w.know(value, { page: CUSTOMER, thing: 'Harrow' });
      await toItsEnd(w);
      expect(await w.places()).toMatchObject({ [TOOK]: 'Harrow', Priya: 'Harrow' });
    });

    it('two don’t hand a correction to each other for good', async () => {
      const w = await withBob(
        TAKEOVER[0]!,
        TAKEOVER[2]!,
        ['quill | plan | a takeover of Quill', PROJECT, 'Quill takeover'],
        aboutBob('the Quill account', PROJECT, 'Quill takeover'),
      );
      w.know('Both are merging.', { page: CUSTOMER, thing: 'Mergers' });
      await w.correct(['a takeover', 'a takeover of Quill'], 'Both are merging.');
      expect(await toItsEnd(w)).toBeLessThan(3);
      expect(await w.page()).toMatchObject({ Mergers: ['About Both are merging..'] });
    });

    it('two don’t hand their names to each other for good', async () => {
      const w = await withBob(
        TAKEOVER[0]!,
        TAKEOVER[2]!,
        ['quill | plan | a sale of Quill', PROJECT, 'Quill sale'],
        aboutBob('the Quill account', PROJECT, 'Quill sale'),
      );
      // The model takes the one for the other.
      w.know('Harrow pays less.', { page: PROJECT, thing: 'Quill sale' });
      w.know('Quill costs more.', { page: CUSTOMER, thing: 'Harrow takeover' });
      await w.correct(['a takeover'], 'Harrow pays less.');
      await w.correct(['a sale of Quill'], 'Quill costs more.');
      expect(await toItsEnd(w)).toBe(1);
      expect(await w.places()).toMatchObject({ 'Harrow pays less.': 'Quill sale', 'Quill costs more.': 'Harrow takeover' });
    });

    it('what the model always refuses ends, too', async () => {
      for (const bad of [2, 3, 5]) {
        const many = Array.from({ length: 20 }, (_, n): Memory => [`harrow | note_${n} | note ${n}`, CUSTOMER, 'Harrow takeover']);
        const w = await withBob(TAKEOVER[0]!, ...many);
        w.know(TOOK, { page: CUSTOMER, thing: 'Harrow takeover' });
        const values = Array.from({ length: bad }, (_, n) => `note ${n * 4}`);
        w.say = (asked, call) => refusing('home', values)(asked, call) ?? refusing('group', values)(asked, call);
        await w.correct(['a takeover'], TOOK);
        expect(await toItsEnd(w), String(bad)).toBeLessThan(5);
      }
    });

    it('stays still when it has come back once, whatever the reason', async () => {
      const w = await withBob(...TAKEOVER);
      w.know(TOOK, { page: CUSTOMER, thing: 'Harrow' });
      w.know('Priya', { page: CUSTOMER, thing: 'Harrow' });
      const { saved } = await w.correct(['a takeover'], TOOK);
      await w.edit((now) => ({ ...now, typed: [], things: now.things.map((one) => ({ ...one, moved: [saved[0]!.id] })) }));
      // Only Priya hasn't left it before.
      await toItsEnd(w);
      expect(await w.places()).toMatchObject({ Priya: 'Harrow', [TOOK]: 'Harrow takeover' });
      // Something new there is new work.
      const again = 'They were taken over on Monday.';
      w.know(again, { page: CUSTOMER, thing: 'Harrow' });
      await w.correct([TOOK], again);
      await toItsEnd(w);
      expect(await w.places()).toMatchObject({ [again]: 'Harrow' });
    });
  });

  it('the writer gets it after what was noted before it, also when that is about a day to come', async () => {
    const w = await world([]);
    const launch = new Date(Date.now() + 57 * 24 * HOUR).toISOString();
    const note = async (relation: string, value: string, when = launch): Promise<void> => {
      w.know(value, { page: CUSTOMER, thing: 'Tanager' });
      await engineRecord(w.h.bus, w.ctx, [{ about: 'tanager', relation, value, when, ownerUserId: ALICE }]);
    };
    await note('launch', 'due February 26');
    await note('launch_date', 'February 26, 2027');
    await w.sort();
    const FIXED = 'The launch is due March 5.';
    w.know(FIXED, { page: CUSTOMER, thing: 'Tanager' });
    await w.correct(['due February 26'], FIXED);
    await w.sort();
    const calls = w.calls();
    // All of that can be over within a millisecond.
    await aMoment();
    await note('budget', '20k', new Date().toISOString());
    await w.sort();
    const write = w.asked(calls).find(({ step }) => step === 'write')!;
    expect(write.values).toEqual(['February 26, 2027', FIXED, '20k']);
    expect(write.user).toContain(`, for ${launch.slice(0, 10)} tanager: launch date: February 26, 2027`);
  });

  describe('"Forget all of" a new one takes what is for search only and waits for its thing', () => {
    const ILL = 'ill since May';
    const isNamed = (id: string) => ({ id, displayName: id === ALICE ? 'Alice' : 'Bob' });
    /** The takeover has become a merger under "Harrow", Priya has her own heading, and Bob's private memory waits. */
    const waiting = async (authUser: (id: string) => unknown = isNamed) => {
      const w = await world(
        [
          ['harrow | plan | a takeover', CUSTOMER, 'Harrow takeover'],
          ['harrow | contact | Priya', CUSTOMER, 'Harrow takeover'],
          [`user:${BOB} | note | ${ILL}`, 'private', 'Harrow takeover', { owner: BOB }],
        ],
        { agent: { shared: true, members: new Set([ALICE, BOB]) }, authUser },
      );
      await w.sort();
      w.know('a merger', { page: CUSTOMER, thing: 'Harrow' });
      w.know('Priya', { page: CUSTOMER, thing: 'Priya' });
      return w;
    };
    const stop = (w: Awaited<ReturnType<typeof world>>): void => {
      w.say = ({ step }) => {
        if (step === 'aside') throw TIMES;
        return undefined;
      };
    };
    const pages = (w: Awaited<ReturnType<typeof world>>) => w.h.bus.call<Record<string, never>, MemoryPagesOutput>('memory:pages', w.ctx, {});
    const forgetAll = async (w: Awaited<ReturnType<typeof world>>, name: string): Promise<string[]> => {
      const { topics } = await pages(w);
      const { id } = topics.flatMap(({ things }) => things).find((one) => one.name === name)!;
      return (await w.h.bus.call<{ thing: string }, { ids: string[] }>('memory:forget-thing', w.ctx, { thing: id })).ids;
    };
    const inUse = async (w: Awaited<ReturnType<typeof world>>): Promise<string[]> => {
      const { all, live } = await w.rows();
      return [...live].map((id) => all.get(id)!.value).sort();
    };

    it('whatever it is about, with a line of its own, and one Undo right after', async () => {
      const w = await waiting();
      await w.correct(['a takeover'], 'a merger');
      stop(w);
      await expect(w.sort()).rejects.toThrow();
      expect(await w.places()).toMatchObject({ [ILL]: ': aside' });
      const ids = await forgetAll(w, 'Harrow');
      expect(await inUse(w)).toEqual(['Priya']);
      const { forgotten } = await pages(w);
      // It may belong to the other heading, so nobody has to guess that it went.
      expect(forgotten.map(({ thing, memory, ids: its }) => ({ thing, memory, its: its.length }))).toEqual(
        expect.arrayContaining([
          { thing: 'Harrow', memory: undefined, its: 1 },
          { thing: undefined, memory: undefined, its: 1 },
        ]),
      );
      expect(forgotten).toHaveLength(2);
      await w.h.bus.call('memory:unforget', w.ctx, { ids });
      expect(await inUse(w)).toEqual(['Priya', 'a merger', ILL]);
      expect((await pages(w)).forgotten).toEqual([]);
    });

    it('in the line of the thing when it is plainly about that one', async () => {
      const w = await waiting();
      w.know('Priya', { page: CUSTOMER, thing: 'Harrow' });
      await w.add(['harrow | rumour | Carol is ill', 'private', 'Harrow takeover'], ['priya | desk | by the door', CUSTOMER, 'Harrow takeover']);
      await w.sort();
      // Under a second heading, or nobody would have to ask.
      w.know('by the door', { page: CUSTOMER, thing: 'Desk' });
      await w.correct(['a takeover'], 'a merger');
      stop(w);
      await expect(w.sort()).rejects.toThrow();
      await forgetAll(w, 'Harrow');
      expect(await inUse(w)).toEqual(['by the door']);
      expect((await pages(w)).forgotten.map(({ thing, ids }) => [thing, ids.length])).toEqual(
        expect.arrayContaining([
          ['Harrow', 3],
          [undefined, 1],
        ]),
      );
    });

    it('and what it had replaced stays gone', async () => {
      const w = await waiting();
      await w.add([`user:${BOB} | works_at | the clinic, as a patient`, 'private', 'Harrow takeover', { slot: 'works_at', owner: BOB }]);
      await w.sort();
      w.know('At the clinic in Leeds, as a patient.', { page: 'private' });
      await w.correct(['the clinic, as a patient'], 'At the clinic in Leeds, as a patient.');
      await w.correct(['a takeover'], 'a merger');
      stop(w);
      await expect(w.sort()).rejects.toThrow();
      await forgetAll(w, 'Harrow');
      expect(await inUse(w)).toEqual(['Priya']);
    });

    it('also when a line has come back where it waits', async () => {
      const w = await waiting();
      await w.add(['harrow | meeting | every Tuesday', CUSTOMER, 'Harrow takeover']);
      await w.sort();
      await w.forget('every Tuesday');
      await w.correct(['a takeover'], 'a merger');
      stop(w);
      await expect(w.sort()).rejects.toThrow();
      await w.unforget('every Tuesday');
      expect(await w.places()).toMatchObject({ [ILL]: ': aside', 'every Tuesday': '' });
      await forgetAll(w, 'Harrow');
      expect(await inUse(w)).toEqual(['Priya', 'every Tuesday']);
    });

    /** Bob has left, so what is about Bob can't leave the old heading. */
    const halfMoved = async () => {
      let hasLeft = false;
      const w = await waiting((id) => {
        if (id === BOB && hasLeft) throw new Error('no such account');
        return isNamed(id);
      });
      await w.add([`user:${BOB} | covers | the account`, CUSTOMER, 'Harrow takeover', { owner: BOB }]);
      await w.sort();
      hasLeft = true;
      const out = await w.correct(['a takeover'], 'a merger');
      while ((await w.sort()).more);
      expect(await w.places()).toMatchObject({ 'the account': 'Harrow takeover', Priya: 'Priya', [ILL]: 'Harrow takeover: aside' });
      return { w, out };
    };

    it('from the old one that still shows, because that goes with it', async () => {
      const { w } = await halfMoved();
      await forgetAll(w, 'Harrow');
      expect(await inUse(w)).toEqual(['Priya', 'the account']);
      const { topics, forgotten } = await pages(w);
      expect(topics.flatMap(({ things }) => things.map(({ name }) => name))).toEqual(['Priya']);
      expect(forgotten.map(({ thing }) => thing).sort()).toEqual(['Harrow', undefined]);
    });

    it('not from one whose name is right again', async () => {
      const { w, out } = await halfMoved();
      await w.undo(out);
      await forgetAll(w, 'Priya');
      expect(await inUse(w)).toEqual(['a takeover', ILL, 'the account']);
    });

    it('from each that has something of the old one', async () => {
      const w = await waiting();
      await w.correct(['a takeover'], 'a merger');
      stop(w);
      await expect(w.sort()).rejects.toThrow();
      await forgetAll(w, 'Priya');
      expect(await inUse(w)).toEqual(['a merger']);
    });

    describe('whatever took the place of what showed', () => {
      const SICK = 'off sick since May';
      const INDEPENDENT = 'Harrow stays independent.';
      const LATER = 'Harrow is for sale.';
      type World = Awaited<ReturnType<typeof world>>;
      type Reason = 'changed' | 'never-right';
      const REASONS: Reason[] = ['changed', 'never-right'];
      const chat = (w: World): AgentContext => w.h.ctx({ conversationId: 'conv-later' });
      let bobHasLeft = false;
      const harrow = async (...more: Memory[]): Promise<World> => {
        bobHasLeft = false;
        const w = await world([['harrow | plan | a takeover', CUSTOMER, 'Harrow takeover'], ...more, [`${me} | note | ${SICK}`, 'private', 'Harrow takeover']], {
          agent: { shared: true, members: new Set([ALICE, BOB]) },
          authUser: (id) => {
            if (id === BOB && bobHasLeft) throw new Error('no such account');
            return isNamed(id);
          },
        });
        w.know(INDEPENDENT, { page: CUSTOMER, thing: 'Harrow' });
        w.know(LATER, { page: CUSTOMER, thing: 'Harrow' });
        return w;
      };
      const sorted = async (...more: Memory[]): Promise<World> => {
        const w = await harrow(...more);
        await w.sort();
        return w;
      };
      /** Where they work, which has one value at a time. */
      const job = async (): Promise<World> => {
        const w = await world([
          [`${me} | works_at | ${JOB}`, YOU, JOB, { slot: 'works_at' }],
          [`${me} | note | ${SICK}`, 'private', JOB],
        ]);
        await w.sort();
        for (const value of [NEW_JOB, 'Corvane Systems']) w.know(value, { page: YOU, thing: value });
        return w;
      };
      const note = async (w: World, value: string): Promise<void> => {
        await aMoment();
        await tellAgent(w.h, chat(w), { about: 'user', relation: 'works_at', value });
      };
      const learn = async (w: World, value: string): Promise<void> => void (await w.add([`${me} | works_at | ${value}`, YOU, value, { slot: 'works_at' }]));
      type Case = [what: string, now: string, replaced: () => Promise<World>, stays?: string[]];
      const aboutEach = (thing: unknown): Say => ({ step, values }) =>
        step === 'aside' ? JSON.stringify({ notes: values.map((_, at) => ({ n: at + 1, thing })) }) : undefined;
      /** It sees the names of the headings and nothing else, so it can't know that Brackwell Mills is Stanmore Textiles now. */
      const MODELS: [what: string, say: Say | undefined][] = [
        ['knows', undefined],
        ['says "none"', aboutEach(null)],
        ['refuses', refusing('aside', [SICK])],
        ['can’t be read', aboutEach('Harrow')],
      ];

      const CASES: Case[] = [
        ...REASONS.flatMap((reason): Case[] => [
          [
            `one line, by the agent, ${reason}`,
            INDEPENDENT,
            async () => {
              const w = await sorted();
              await fixInChat(w.h, 'a takeover', INDEPENDENT, reason);
              return w;
            },
          ],
          [
            `two lines, by the agent, ${reason}`,
            INDEPENDENT,
            async () => {
              const w = await sorted(['harrow | price | 20k for the takeover', CUSTOMER, 'Harrow takeover']);
              w.know('There is no price.', { page: CUSTOMER, thing: 'Harrow' });
              await fixInChat(w.h, 'a takeover', INDEPENDENT, reason);
              await fixInChat(w.h, '20k for the takeover', 'There is no price.', reason);
              return w;
            },
          ],
          [
            `all but the line of somebody whom nobody can name, by the agent, ${reason}`,
            INDEPENDENT,
            async () => {
              const w = await sorted([`user:${BOB} | covers | the account`, CUSTOMER, 'Harrow takeover', { owner: BOB }]);
              bobHasLeft = true;
              await fixInChat(w.h, 'a takeover', INDEPENDENT, reason);
              return w;
            },
            ['the account'],
          ],
          ...REASONS.map(
            (second): Case => [
              `one line, by the agent, ${reason} and then ${second}`,
              LATER,
              async () => {
                const w = await sorted();
                await fixInChat(w.h, 'a takeover', INDEPENDENT, reason);
                await fixInChat(w.h, INDEPENDENT, LATER, second);
                return w;
              },
            ],
          ),
          [
            `one line, by the agent, ${reason}, and then by a person`,
            LATER,
            async () => {
              const w = await sorted();
              await fixInChat(w.h, 'a takeover', INDEPENDENT, reason);
              await w.correct([INDEPENDENT], LATER);
              return w;
            },
          ],
          [
            `one line, by a person and then the agent, ${reason}`,
            LATER,
            async () => {
              const w = await sorted();
              await w.correct(['a takeover'], INDEPENDENT);
              await fixInChat(w.h, INDEPENDENT, LATER, reason);
              return w;
            },
          ],
          [
            `one line, by the agent while a later pass is running, ${reason}`,
            INDEPENDENT,
            async () => {
              const w = await sorted();
              await w.add(...FELLSIDE);
              w.say = during('home', async () => void (await fixInChat(w.h, 'a takeover', INDEPENDENT, reason)));
              await w.sort();
              w.say = undefined;
              return w;
            },
          ],
        ]),
        [
          'one line, by the agent while the first pass is sorting it',
          INDEPENDENT,
          async () => {
            const w = await harrow();
            w.say = during('group', async () => void (await fixInChat(w.h, 'a takeover', INDEPENDENT, 'changed')));
            await w.sort();
            w.say = undefined;
            return w;
          },
        ],
        [
          'the job, when the agent notes a new one',
          NEW_JOB,
          async () => {
            const w = await job();
            await note(w, NEW_JOB);
            return w;
          },
        ],
        [
          'the job, when the agent notes a new one twice',
          'Corvane Systems',
          async () => {
            const w = await job();
            await note(w, NEW_JOB);
            await note(w, 'Corvane Systems');
            return w;
          },
        ],
        ...REASONS.map(
          (reason): Case => [
            `the job, when the agent notes a new one and corrects that, ${reason}`,
            'Corvane Systems',
            async () => {
              const w = await job();
              await note(w, NEW_JOB);
              await fixInChat(w.h, NEW_JOB, 'Corvane Systems', reason);
              return w;
            },
          ],
        ),
        [
          'the job, when a chat has learned a new one',
          NEW_JOB,
          async () => {
            const w = await job();
            await learn(w, NEW_JOB);
            return w;
          },
        ],
        [
          'the job, when chats have learned a new one twice',
          'Corvane Systems',
          async () => {
            const w = await job();
            await learn(w, NEW_JOB);
            await learn(w, 'Corvane Systems');
            return w;
          },
        ],
        [
          'one line in the dialog',
          INDEPENDENT,
          async () => {
            const w = await sorted();
            await w.correct(['a takeover'], INDEPENDENT);
            return w;
          },
        ],
        [
          'one line in the dialog, twice',
          LATER,
          async () => {
            const w = await sorted();
            await w.correct(['a takeover'], INDEPENDENT);
            await w.correct([INDEPENDENT], LATER);
            return w;
          },
        ],
        [
          'one line in the dialog, while the first pass is sorting it',
          INDEPENDENT,
          async () => {
            const w = await harrow();
            w.say = during('group', async () => void (await w.correct(['a takeover'], INDEPENDENT)));
            await w.sort();
            w.say = undefined;
            return w;
          },
        ],
      ];
      it.each(CASES.flatMap(([what, ...rest]) => MODELS.map(([model, say]) => [what, model, say, ...rest] as const)))('%s, and the model %s', async (_what, _model, say, now, replaced, stays = []) => {
        const w = await replaced();
        w.know(SICK, { page: 'private', thing: now.startsWith('Harrow') ? 'Harrow' : now });
        w.say = say;
        const calls = w.calls();
        while ((await w.sort()).more);
        const steps = w.steps(calls);
        await isQuiet(w);
        const [before, places, shows] = [await inUse(w), await w.places(), (await pages(w)).topics];
        expect(before).toContain(SICK);
        const ids = await forgetAll(w, places[now]!);
        const others = before.filter((value) => ['March', 'Maria'].includes(value));
        expect(await inUse(w)).toEqual([...others, ...stays]);
        const { forgotten } = await pages(w);
        // All of it is listed, and the private one without its words.
        expect(forgotten.flatMap((one) => one.ids).sort()).toEqual([...ids].sort());
        expect(ids).toContain(await w.idOf(SICK));
        expect(JSON.stringify(forgotten)).not.toContain(SICK);
        await w.h.bus.call('memory:unforget', w.ctx, { ids });
        expect([await inUse(w), await w.places(), (await pages(w)).topics]).toEqual([before, places, shows]);
        expect((await pages(w)).forgotten).toEqual([]);
        // All that was under the old heading and has one now is under the same, so nobody had to ask.
        expect(steps).not.toContain('aside');
      });

      describe('and that is under several headings', () => {
        /** A line for each of these, oldest first, all under "Harrow takeover" with the private one. Then the takeover is forgotten, so that name goes. */
        const parted = async (...lines: [value: string, goesTo: string][]): Promise<World> => {
          const w = await sorted(...lines.map(([value], at): Memory => [`harrow | note_${at} | ${value}`, CUSTOMER, 'Harrow takeover']));
          for (const [value, thing] of lines) w.know(value, { page: CUSTOMER, thing });
          await w.forget('a takeover');
          return w;
        };
        const DONT_KNOW = MODELS.slice(1);

        it('the model is asked, and what it says counts', async () => {
          const w = await parted(['Priya', 'Priya'], ['20k', 'Money'], ['in two parts', 'Money']);
          w.know(SICK, { page: 'private', thing: 'Priya' });
          const calls = w.calls();
          while ((await w.sort()).more);
          expect(w.steps(calls).filter((step) => step === 'aside')).toHaveLength(1);
          expect((await w.places())[SICK]).toBe('Priya: aside');
        });

        it.each(DONT_KNOW)('it goes with most of them when the model %s', async (_model, say) => {
          const w = await parted(['20k', 'Money'], ['in two parts', 'Money'], ['Priya', 'Priya']);
          w.say = say;
          while ((await w.sort()).more);
          expect(await w.places()).toMatchObject({ Priya: 'Priya', '20k': 'Money', [SICK]: 'Money: aside' });
          await isQuiet(w);
          const before = await inUse(w);
          const ids = await forgetAll(w, 'Money');
          expect(await inUse(w)).toEqual(['Priya']);
          await w.h.bus.call('memory:unforget', w.ctx, { ids });
          expect(await inUse(w)).toEqual(before);
          expect((await w.places())[SICK]).toBe('Money: aside');
        });

        it.each(DONT_KNOW.flatMap(([model, say]) => [false, true].map((isReversed) => [model, isReversed, say] as const)))(
          'of two with as many it goes with the newest when the model %s, whatever their order (%s)',
          async (_model, isReversed, say) => {
            const w = await parted(['20k', 'Money'], ['Priya', 'Priya']);
            stop(w);
            await expect(w.sort()).rejects.toThrow();
            expect((await w.places())[SICK]).toBe(': aside');
            if (isReversed) await w.edit((now) => ({ ...now, things: [...now.things].reverse() }));
            w.say = say;
            while ((await w.sort()).more);
            expect((await w.places())[SICK]).toBe('Priya: aside');
          },
        );

        it.each([MODELS[1]!, MODELS[3]!])('a new one had no heading, so it is about none when the model %s', async (_model, say) => {
          const w = await parted(['20k', 'Money'], ['Priya', 'Priya']);
          await w.add([`${me} | allergy | nuts`, 'private', 'Money']);
          w.say = say;
          while ((await w.sort()).more);
          expect(await w.places()).toMatchObject({ [SICK]: 'Priya: aside', nuts: 'loose' });
        });

        it('one about somebody whom nobody can name waits for that name, and nobody is asked', async () => {
          const w = await sorted(
            ['harrow | price | 20k', CUSTOMER, 'Harrow takeover'],
            [`user:${BOB} | note | ${ILL}`, 'private', 'Harrow takeover', { owner: BOB }],
          );
          w.know('20k', { page: CUSTOMER, thing: 'Money' });
          w.know(ILL, { page: 'private', thing: 'Money' });
          w.say = aboutEach(null);
          bobHasLeft = true;
          await w.correct(['a takeover'], INDEPENDENT);
          while ((await w.sort()).more);
          expect(await w.places()).toMatchObject({ [SICK]: 'Harrow: aside', [ILL]: ': aside' });
          await isQuiet(w);
          bobHasLeft = false;
          w.say = undefined;
          await w.sort();
          expect((await w.places())[ILL]).toBe('Money: aside');
        });
      });

      it('one about somebody whom nobody can name goes along too, because nobody is asked', async () => {
        const w = await sorted([`user:${BOB} | note | ${ILL}`, 'private', 'Harrow takeover', { owner: BOB }]);
        bobHasLeft = true;
        await w.correct(['a takeover'], INDEPENDENT);
        while ((await w.sort()).more);
        expect((await w.places())[ILL]).toBe('Harrow: aside');
      });

      it('it waits with the others while a pass hasn’t got to them, and nobody is asked', async () => {
        const w = await sorted(['harrow | price | 20k', CUSTOMER, 'Harrow takeover']);
        await w.forget('a takeover');
        w.know('20k', { page: CUSTOMER, thing: 'Money' });
        // All of the first chunk, and there are calls for one.
        await w.add(...manyFacts(38, () => 'Crowd'));
        w.say = aboutEach(null);
        const calls = w.calls();
        expect(await w.sort({ callsLeft: 100 })).toMatchObject({ more: true });
        expect(Object.keys(await w.places())).not.toContain('20k');
        expect((await w.places())[SICK]).toBe(': aside');
        while ((await w.sort()).more);
        expect((await w.places())[SICK]).toBe('Money: aside');
        expect(w.steps(calls)).not.toContain('aside');
      });

      it('it waits with one that no pass can file, and nobody is asked', async () => {
        const w = await sorted([`user:${BOB} | covers | the account`, CUSTOMER, 'Harrow takeover', { owner: BOB }]);
        bobHasLeft = true;
        await w.forget('a takeover');
        w.say = aboutEach(null);
        const calls = w.calls();
        expect(await w.sort()).toMatchObject({ more: false });
        expect(await w.places()).toMatchObject({ [SICK]: ': aside' });
        await isQuiet(w);
        bobHasLeft = false;
        w.know('the account', { page: CUSTOMER, thing: 'Harrow' });
        while ((await w.sort()).more);
        expect((await w.places())[SICK]).toBe('Harrow: aside');
        expect(w.steps(calls)).not.toContain('aside');
      });

      it('a line that the same pass finds to be private has its place first, so nothing is left for a visit', async () => {
        const w = await sorted(...FELLSIDE, ['harrow | contact | Priya', CUSTOMER, 'Harrow takeover']);
        await w.forget('a takeover');
        w.know('Priya', { page: 'private', thing: 'Fellside' });
        w.know(SICK, { page: 'private' });
        expect(await w.sort()).toMatchObject({ more: false });
        expect(await w.places()).toMatchObject({ Priya: 'Fellside: aside', [SICK]: 'Fellside: aside' });
        await isQuiet(w);
      });

      it('it waits for one that waits itself, because that is private by now', async () => {
        const w = await sorted(...FELLSIDE, ['harrow | contact | Priya', CUSTOMER, 'Harrow takeover'], ['harrow | rumour | Carol is ill', 'private', 'Harrow takeover']);
        const [sick, priya, march, carol] = [await w.idOf(SICK), await w.idOf('Priya'), await w.idOf('March'), await w.idOf('Carol is ill')];
        await w.forget('a takeover');
        // Two headings have gone. Of the first only Priya is left, which was private under the second, and that one had March.
        await w.edit((now) => {
          const [first, ...others] = now.things;
          const parted = { ...first!, name: '', sentences: [], left: [], unseen: [] };
          return { ...now, things: [...others, { ...parted, id: 'one', aside: [sick], moved: [priya] }, { ...parted, id: 'two', aside: [priya, carol], moved: [march] }] };
        });
        w.say = aboutEach(null);
        const calls = w.calls();
        while ((await w.sort()).more);
        await w.sort();
        expect(await w.places()).toMatchObject({ Priya: 'Fellside: aside', 'Carol is ill': 'Fellside: aside', [SICK]: 'Fellside: aside' });
        expect(w.steps(calls)).not.toContain('aside');
      });

      it('with all of it forgotten it is asked about, and can be about none', async () => {
        const w = await sorted(...FELLSIDE);
        const old = await w.idOf('a takeover');
        await w.forget('a takeover');
        await w.h.bus.call('memory:facts:erase', w.ctx, { ids: [old] });
        w.say = aboutEach(null);
        const calls = w.calls();
        await w.sort();
        expect(w.steps(calls)).toEqual(['aside']);
        expect((await w.places())[SICK]).toBe('loose');
        await isQuiet(w);
      });

      it('it waits while the heading of the others can’t be offered, and nobody is asked', async () => {
        const w = await sorted([`user:${BOB} | covers | the account`, CUSTOMER, 'Harrow takeover', { owner: BOB }]);
        const [sick, account] = [await w.idOf(SICK), await w.idOf('the account')];
        // As when another heading of both has gone, and the pass had stopped once the line had this one.
        await w.edit((now) => {
          const [first] = now.things;
          const parted = { ...first!, id: 'parted', name: '', sentences: [], left: [], unseen: [], aside: [sick], moved: [account] };
          return { ...now, things: [{ ...first!, aside: [] }, parted] };
        });
        bobHasLeft = true;
        w.say = aboutEach(0);
        const calls = w.calls();
        await w.correct(['a takeover'], INDEPENDENT);
        while ((await w.sort()).more);
        const places = { [INDEPENDENT]: 'Harrow', 'the account': 'Harrow takeover', [SICK]: ': aside' };
        expect(await w.places()).toMatchObject(places);
        await isQuiet(w);
        const ids = await forgetAll(w, 'Harrow takeover');
        expect(await inUse(w)).toEqual([INDEPENDENT]);
        await w.h.bus.call('memory:unforget', w.ctx, { ids });
        expect(await w.places()).toMatchObject(places);
        // Once it has a heading that can be offered, both are there.
        bobHasLeft = false;
        w.say = undefined;
        w.know('the account', { page: CUSTOMER, thing: 'Harrow' });
        while ((await w.sort()).more);
        expect(await w.places()).toEqual({ [INDEPENDENT]: 'Harrow', 'the account': 'Harrow', [SICK]: 'Harrow: aside' });
        expect(w.steps(calls)).not.toContain('aside');
      });

      // The line comes back where the model says now, and the private one had gone along with the other.
      describe('and the Undo of that after a pass', () => {
        type How = 'dialog' | Reason;
        const HOWS: How[] = ['dialog', ...REASONS];
        const replace = async (w: World, old: string, value: string, how: How): Promise<() => Promise<unknown>> => {
          if (how !== 'dialog') {
            const fix = await fixInChat(w.h, old, value, how);
            return () => w.h.uncorrect(fix);
          }
          const out = await w.correct([old], value);
          return () => w.undo(out);
        };
        const sortAgain = async (w: World): Promise<void> => {
          while ((await w.sort()).more);
          await isQuiet(w);
        };

        it.each(HOWS.flatMap((how) => MODELS.slice(1).map(([model, say]) => [how, model, say] as const)))('one, %s, and the model %s', async (how, _model, say) => {
          const w = await sorted(...FELLSIDE);
          w.say = say;
          const undo = await replace(w, 'a takeover', INDEPENDENT, how);
          await sortAgain(w);
          expect((await w.places())[SICK]).toBe('Harrow: aside');
          await undo();
          await sortAgain(w);
          const { 'a takeover': name, [SICK]: aside } = await w.places();
          expect([name, aside]).toEqual(['Harrow takeover', 'Harrow takeover: aside']);
          await forgetAll(w, 'Harrow takeover');
          expect(await inUse(w)).toEqual(['March', 'Maria']);
        });

        const STEPS: Step[] = ['check', 'home', 'group', 'topic', 'write'];
        it.each(HOWS.flatMap((how) => STEPS.map((step) => [how, step] as const)))('one, %s, while a pass is at "%s"', async (how, step) => {
          const w = await sorted(...FELLSIDE);
          const undo = await replace(w, 'a takeover', INDEPENDENT, how);
          const atStep = during(step, async () => void (await undo()));
          w.say = async (asked, call) => (await atStep(asked, call)) ?? aboutEach(null)(asked, call);
          await w.sort();
          expect((await w.rows()).live).toContain(await w.idOf('a takeover'));
          await sortAgain(w);
          expect(await w.places()).toMatchObject({ 'a takeover': 'Harrow takeover', [SICK]: 'Harrow takeover: aside' });
        });

        it.each(HOWS.flatMap((first) => HOWS.map((second) => [first, second] as const)))('two, %s and then %s, and both are taken back', async (first, second) => {
          const w = await sorted(...FELLSIDE);
          w.say = aboutEach(null);
          w.know(INDEPENDENT, { page: CUSTOMER, thing: 'Independent Harrow' });
          const undoFirst = await replace(w, 'a takeover', INDEPENDENT, first);
          await sortAgain(w);
          w.know(LATER, { page: CUSTOMER, thing: 'Harrow sale' });
          const undoSecond = await replace(w, INDEPENDENT, LATER, second);
          await sortAgain(w);
          expect((await w.places())[SICK]).toBe('Harrow sale: aside');
          await undoSecond();
          await sortAgain(w);
          expect((await w.places())[SICK]).toBe('Independent Harrow: aside');
          await undoFirst();
          await sortAgain(w);
          expect((await w.places())[SICK]).toBe('Harrow takeover: aside');
        });
      });

      // Of one that was never right, the heading goes with the fix: its name can't come from that.
      it('and after the Undo of a changed one that heading is still there', async () => {
        const w = await sorted(
          ['harrow | stage | the deal', CUSTOMER, 'Harrow takeover'],
          [`user:${BOB} | covers | the account`, CUSTOMER, 'Harrow takeover', { owner: BOB }],
        );
        bobHasLeft = true;
        w.know('the deal', { page: CUSTOMER, thing: 'Harrow deal' });
        await w.correct(['a takeover'], INDEPENDENT);
        while ((await w.sort()).more);
        const names = async (): Promise<string[]> => (await pages(w)).topics.flatMap(({ things }) => things.map(({ name }) => name)).sort();
        const before = await names();
        expect(before).toEqual(['Harrow', 'Harrow deal', 'Harrow takeover']);
        w.know(LATER, { page: CUSTOMER, thing: 'Harrow sale' });
        const undo = await fixInChat(w.h, 'the deal', LATER, 'changed');
        while ((await w.sort()).more);
        await w.h.uncorrect(undo);
        while ((await w.sort()).more);
        expect(await names()).toEqual(before);
      });

      it.each(REASONS.flatMap((first) => REASONS.map((second) => [first, second] as const)))(
        'lines under two headings at once, and what the agent then saved instead of the new one: %s, and %s',
        async (first, second) => {
          const w = await world([
            ['harrow | stage | the talks', CUSTOMER, 'Plans'],
            ['harrow | price | the offer', CUSTOMER, 'Money'],
            [`${me} | note | ${SICK}`, 'private', 'Money'],
            [`${me} | note | ${ILL}`, 'private', 'Plans'],
          ]);
          await w.sort();
          w.say = aboutEach(null);
          w.know('the contract', { page: CUSTOMER, thing: 'Harrow contract' });
          await w.correct(['the talks', 'the offer'], 'the contract');
          while ((await w.sort()).more);
          for (const [old, value, reason] of [['the contract', 'a merger', first], ['a merger', 'for sale', second]] as const) {
            w.know(value, { page: CUSTOMER, thing: value });
            await fixInChat(w.h, old, value, reason);
            while ((await w.sort()).more);
          }
          expect(await inUse(w)).toEqual(['for sale', ILL, SICK]);
          const ids = await forgetAll(w, (await w.places())['for sale']!);
          expect(await inUse(w)).toEqual([]);
          await w.h.bus.call('memory:unforget', w.ctx, { ids });
          expect(await inUse(w)).toEqual(['for sale', ILL, SICK]);
        },
      );

      // The new one can be under one heading only, and the name of the other can still stand. What is private there waits for good.
      it.each([
        ['in the dialog', 'first'],
        ['in the dialog', 'last'],
        ['by a note in their slot', 'first'],
        ['by a note in their slot', 'last'],
      ])('lines under two headings at once, %s, with the new one under the %s', async (how, where) => {
        bobHasLeft = false;
        const w = await world([], {
          agent: { shared: true, members: new Set([ALICE, BOB]) },
          authUser: (id) => {
            if (id === BOB && bobHasLeft) throw new Error('no such account');
            return isNamed(id);
          },
        });
        w.know('the talks', { page: CUSTOMER, thing: 'Plans' });
        // What was learned doesn't close what the agent said, so both are in use.
        if (how === 'in the dialog') await w.add(['harrow | stage | the talks', CUSTOMER, 'Plans'], ['harrow | price | the offer', CUSTOMER, 'Money']);
        else {
          await note(w, 'the talks');
          await aMoment();
          const learned = { about: me, relation: 'works_at', slot: 'works_at', value: 'the offer', when: new Date().toISOString(), ownerUserId: ALICE };
          await engineRecord(w.h.bus, w.ctx, [learned]);
          w.know('the offer', { page: CUSTOMER, thing: 'Money' });
        }
        await w.add([`user:${BOB} | note | ${ILL}`, 'private', 'Plans', { owner: BOB }], [`user:${BOB} | allergy | nuts`, 'private', 'Money', { owner: BOB }]);
        while ((await w.sort()).more);
        bobHasLeft = true;
        expect(await w.places()).toEqual({ 'the talks': 'Plans', 'the offer': 'Money', [ILL]: 'Plans: aside', nuts: 'Money: aside' });
        // The dialog puts it under the first, and a pass under the last.
        if ((where === 'first') === (how === 'in the dialog')) await w.edit((now) => ({ ...now, things: [...now.things].reverse() }));
        w.know('the contract', { page: CUSTOMER, thing: 'Harrow contract' });
        if (how === 'in the dialog') await w.correct(['the talks', 'the offer'], 'the contract');
        else await note(w, 'the contract');
        while ((await w.sort()).more);
        await isQuiet(w);
        const [before, places] = [await inUse(w), await w.places()];
        expect(before).toEqual([ILL, 'nuts', 'the contract']);
        const ids = await forgetAll(w, places['the contract']!);
        expect(await inUse(w)).toEqual([]);
        await w.h.bus.call('memory:unforget', w.ctx, { ids });
        expect([await inUse(w), await w.places()]).toEqual([before, places]);
      });

      // Two headings know of it then, and what is private is under the last.
      it('the value of a slot that had left a heading which still shows: the next one doesn’t go back there', async () => {
        bobHasLeft = false;
        const w = await world(
          [
            [`${me} | works_at | the talks`, CUSTOMER, 'Harrow talks', { slot: 'works_at' }],
            [`user:${BOB} | covers | the account`, CUSTOMER, 'Harrow talks', { owner: BOB }],
          ],
          {
            agent: { shared: true, members: new Set([ALICE, BOB]) },
            authUser: (id) => {
              if (id === BOB && bobHasLeft) throw new Error('no such account');
              return isNamed(id);
            },
          },
        );
        await w.sort();
        bobHasLeft = true;
        w.know('the offer', { page: CUSTOMER, thing: 'Harrow offer' });
        await note(w, 'the offer');
        while ((await w.sort()).more);
        await w.add([`${me} | note | ${SICK}`, 'private', 'Harrow offer']);
        while ((await w.sort()).more);
        expect(await w.places()).toMatchObject({ 'the account': 'Harrow talks', 'the offer': 'Harrow offer', [SICK]: 'Harrow offer: aside' });
        // In whatever order they are.
        await w.edit((now) => ({ ...now, things: [...now.things].reverse() }));
        w.know('the contract', { page: CUSTOMER, thing: 'Harrow contract' });
        w.know(SICK, { page: 'private', thing: 'Harrow contract' });
        await note(w, 'the contract');
        while ((await w.sort()).more);
        await forgetAll(w, 'Harrow contract');
        expect(await inUse(w)).toEqual(['the account']);
      });

      // The first heading stays for a line that no pass can move, and only it knows what has left it. What is private
      // there waits for good: it is about somebody whom nobody can name.
      it.each(REASONS)('one line that had left a heading which still shows, by the agent, %s', async (reason) => {
        const w = await sorted(
          ['harrow | stage | the deal', CUSTOMER, 'Harrow takeover'],
          [`user:${BOB} | covers | the account`, CUSTOMER, 'Harrow takeover', { owner: BOB }],
          [`user:${BOB} | note | ${ILL}`, 'private', 'Harrow takeover', { owner: BOB }],
        );
        bobHasLeft = true;
        w.know('the deal', { page: CUSTOMER, thing: 'Harrow deal' });
        w.know(SICK, { page: 'private', thing: 'Harrow sale' });
        await w.correct(['a takeover'], INDEPENDENT);
        while ((await w.sort()).more);
        expect(await w.places()).toMatchObject({ 'the deal': 'Harrow deal', 'the account': 'Harrow takeover' });
        w.know(LATER, { page: CUSTOMER, thing: 'Harrow sale' });
        await fixInChat(w.h, 'the deal', LATER, reason);
        while ((await w.sort()).more);
        await isQuiet(w);
        const places = await w.places();
        expect(places[LATER]).toBe('Harrow sale');
        const before = await inUse(w);
        const ids = await forgetAll(w, 'Harrow sale');
        expect(await inUse(w)).toEqual([INDEPENDENT, 'the account'].sort());
        await w.h.bus.call('memory:unforget', w.ctx, { ids });
        expect([await inUse(w), await w.places()]).toEqual([before, places]);
      });
    });

    it('not one that waits for something else', async () => {
      const w = await waiting();
      await w.add(['fellside | plan | a new porch', CUSTOMER, 'Fellside']);
      await w.correct(['a takeover'], 'a merger');
      stop(w);
      await expect(w.sort()).rejects.toThrow();
      await forgetAll(w, 'Fellside');
      expect(await inUse(w)).toEqual(['Priya', 'a merger', ILL]);
    });

    type How = 'dialog' | 'changed' | 'never-right';
    const HOW: How[] = ['dialog', 'changed', 'never-right'];
    it.each(HOW.flatMap((first) => HOW.map((second): [How, How] => [first, second])))('also when it waits for good, and all that was there has been corrected since: %s, then %s', async (...how) => {
      let hasLeft = false;
      const w = await waiting((id) => {
        if (id === BOB && hasLeft) throw new Error('no such account');
        return isNamed(id);
      });
      hasLeft = true;
      w.know('a merger', { page: CUSTOMER, thing: 'Harrow merger' });
      await w.correct(['a takeover'], 'a merger');
      while ((await w.sort()).more);
      expect(await w.places()).toMatchObject({ [ILL]: ': aside', 'a merger': 'Harrow merger' });
      let last = 'a merger';
      for (const [at, value] of ['no deal', 'a sale'].entries()) {
        // Each under a heading of its own: nothing there was in the first one.
        w.know(value, { page: CUSTOMER, thing: at === 0 ? 'Harrow without a deal' : 'Harrow' });
        const by = how[at]!;
        if (by === 'dialog') await w.correct([last], value);
        else await fixInChat(w.h, last, value, by);
        last = value;
        while ((await w.sort()).more);
      }
      expect(await w.places()).toEqual({ [ILL]: ': aside', 'a sale': 'Harrow', Priya: 'Priya' });
      await forgetAll(w, 'Harrow');
      expect(await inUse(w)).toEqual(['Priya']);
    });
  });

  it('goes when the correction that says the word is private elsewhere', async () => {
    const both = 'Pellworth Fairs';
    const w = await world([
      ...FELLSIDE,
      [`${me} | works_at | ${JOB}`, YOU, both, { slot: 'works_at' }],
      [`${me} | commute | by bike`, YOU, both],
      [`${me} | runs | the fairs in May`, YOU, 'Fairs'],
    ]);
    await w.sort();
    w.know('by bike', { page: YOU, thing: 'Getting around' });
    const { saved } = await w.correct([JOB], 'Pellworth Labs made you ill.');
    // Moved there before it was found to be private.
    await w.edit((now) => ({
      ...now,
      typed: [],
      things: now.things.map((one) =>
        one.name === 'Fairs'
          ? { ...one, aside: [saved[0]!.id] }
          : one.name === both
            ? { ...one, sentences: one.sentences.filter(({ ids }) => ids[0] !== saved[0]!.id), moved: [saved[0]!.id] }
            : one,
      ),
    }));
    while ((await w.sort()).more);
    expect(Object.keys(await w.page()).sort()).toEqual(['Fairs', 'Fellside', 'Getting around']);
  });

  it('that could go only when the pass was half through goes with the next, and nothing is written for it', async () => {
    const w = await atWork();
    // One sentence on both, so the other one waits to be written again.
    const ids = [await w.idOf(JOB), await w.idOf('by bike')];
    await w.edit((now) => ({ ...now, things: now.things.map((one) => (one.name === JOB ? { ...one, sentences: [{ text: 'You cycle to work.', ids }] } : one)) }));
    await w.correct([JOB], NEW_JOB);
    await w.add(['quill | launch | in May', PROJECT, 'Quill']);
    let other: MemoryCorrectOutput | undefined;
    w.say = async ({ step }) => {
      if (step === 'check' && other === undefined) other = await w.correct(['by bike'], 'You take the tram.');
      if (step === 'topic') await w.undo(other!);
      return undefined;
    };
    const calls = w.calls();
    expect(await w.sort()).toMatchObject({ more: true });
    expect(await names(w)).toContain(JOB);
    expect(w.asked(calls).filter(({ step }) => step === 'write').flatMap(({ things }) => things)).toEqual(['Quill']);
    w.say = undefined;
    expect(await w.sort()).toMatchObject({ more: false });
    expect(await names(w)).toEqual(['Fellside', 'Quill', 'Brindle and Moss', 'Getting around']);
    await isQuiet(w);
  });

  it('stays after a chat has learned something newer: nobody said that it was wrong', async () => {
    const w = await atWork();
    await w.add([`${me} | works_at | Corvane Systems`, YOU, JOB, { slot: 'works_at' }]);
    await w.sort();
    expect(await w.page()).toMatchObject({ [JOB]: ['About by bike.', 'About Corvane Systems.'] });
  });

  describe('and Undo', () => {
    it('before the pass, everything is as it was', async () => {
      const w = await atWork();
      const before = await w.page();
      await w.undo(await w.correct([JOB], NEW_JOB));
      expect(await w.page()).toEqual(before);
      await isQuiet(w);
    });

    it('during any step of it, the old one is back, and the new name nowhere', async () => {
      for (const when of ['check', 'home', 'group', 'topic', 'write'] as const) {
        const w = await atWork();
        const out = await w.correct([JOB], NEW_JOB);
        w.say = during(when, () => w.undo(out));
        await w.sort();
        if (when !== 'write') expect((await w.page())[JOB], when).toEqual([`About ${JOB}.`, 'About by bike.']);
        w.say = undefined;
        while ((await w.sort()).more);
        expect(JSON.stringify(await w.page()), when).toContain(`About ${JOB}.`);
        expect(JSON.stringify(await w.doc()), when).not.toContain('Brindle');
        await isQuiet(w);
      }
    });

    it('after it, the old one has its name again with the next pass, and corrected once more the new one has', async () => {
      const w = await atWork();
      for (let round = 0; round < 2; round += 1) {
        const out = await w.correct([JOB], NEW_JOB);
        await w.sort();
        expect(await names(w)).toEqual(expect.arrayContaining(['Brindle and Moss']));
        expect(JSON.stringify(await w.doc())).not.toContain('Pellworth');
        await w.undo(out);
        // At once: the name that somebody has just taken back is on no page.
        expect(JSON.stringify(await w.page())).not.toContain('Brindle');
        await w.sort();
        expect((await w.page())[JOB]).toEqual([`About ${JOB}.`]);
        expect(JSON.stringify(await w.doc())).not.toContain('Brindle');
        await isQuiet(w);
      }
    });
  });

  it('corrected again during any step of the pass: the newest words are on the page all the time', async () => {
    for (const when of ['check', 'home', 'group', 'topic', 'write'] as const) {
      const w = await atWork();
      const last = 'You work at Corvane Systems.';
      w.know(last, { page: YOU, thing: 'Corvane Systems' });
      await w.correct([JOB], NEW_JOB);
      w.say = during(when, async () => void (await w.correct([NEW_JOB], last)));
      await w.sort();
      expect(JSON.stringify(await w.page()), when).toContain(last);
      w.say = undefined;
      while ((await w.sort()).more);
      expect(await w.page(), when).toMatchObject({ 'Corvane Systems': [`About ${last}.`] });
      expect(JSON.stringify(await w.doc()), when).not.toMatch(/Pellworth|Brindle/);
      await isQuiet(w);
    }
  });

  it('something else there is forgotten during any step: that is on no page, and the pass ends', async () => {
    for (const when of ['check', 'home', 'group', 'topic', 'write'] as const) {
      const w = await atWork();
      await w.correct([JOB], NEW_JOB);
      w.say = during(when, () => w.forget('by bike'));
      await w.sort();
      w.say = undefined;
      while ((await w.sort()).more);
      expect(await w.page(), when).toEqual({ Fellside: ['About March.', 'About Maria.'], 'Brindle and Moss': [`About ${NEW_JOB}.`] });
      await isQuiet(w);
    }
  });
});

describe('a memory that replaced one', () => {
  it('goes to the same thing, also when it is off the page', async () => {
    const w = await world([
      ...FELLSIDE,
      ['priya | role | designer', PERSON, 'Priya', { slot: 'role' }],
      ['priya | lives_in | Leeds', PERSON, 'Priya', { slot: 'lives_in' }],
      ['priya | likes | tea', PERSON, 'Priya'],
    ]);
    await w.sort();
    const calls = w.calls();
    await w.add(
      // The model would put them elsewhere.
      ['priya | role | head of design', PERSON, 'Design', { slot: 'role' }],
      ['priya | lives_in | a hotel this week', 'daily', 'Hotels', { slot: 'lives_in' }],
    );
    expect(await w.sort()).toMatchObject({ more: false, filed: 2 });
    expect(w.steps(calls)).toEqual(['check', 'write']);
    expect(await w.places()).toMatchObject({ 'head of design': 'Priya', 'a hotel this week': 'Priya: aside' });
    expect((await w.page()).Priya).toEqual(['About tea.', 'About head of design.']);
  });

  it('goes with that thing when it is refused', async () => {
    const w = await world([['priya | role | designer', PERSON, 'Priya', { slot: 'role' }]]);
    await w.sort();
    await w.add(['priya | role | head of design', PERSON, 'Priya', { slot: 'role' }]);
    const calls = w.calls();
    w.say = refusing('check', ['head of design']);
    await w.sort();
    expect(new Set(w.steps(calls))).toEqual(new Set(['check']));
    expect((await w.places())['head of design']).toBe('Priya: aside');
  });

  it('gets a home of its own when the other is in a thing without a name', async () => {
    const w = await world([
      ...FELLSIDE,
      ['harrow | role | a takeover', CUSTOMER, 'Harrow takeover', { slot: 'role' }],
      ['harrow | contact | Priya', CUSTOMER, 'Harrow takeover'],
    ]);
    await w.sort();
    await w.forget('a takeover');
    w.know('Priya', { page: CUSTOMER, thing: 'Harrow' });
    await w.sort();
    expect((await w.places())['a takeover']).toBe('');
    await w.unforget('a takeover');
    await w.add(['harrow | role | a merger', CUSTOMER, 'Harrow', { slot: 'role' }]);
    await w.sort();
    expect((await w.places())['a merger']).toBe('Harrow');
    expect((await w.page()).Harrow).toEqual(['About Priya.', 'About a merger.']);
  });
});

describe('a pass that stops', () => {
  it('nothing shows before it is checked and has a home', async () => {
    const w = await world([...FELLSIDE, ...QUILL, LUNCH]);
    const stop = new AbortController();
    w.say = ({ step }) => {
      if (step === 'group') stop.abort();
      return undefined;
    };
    await expect(w.sort({ signal: stop.signal })).rejects.toThrow(stop.signal.reason);
    expect(await w.doc()).toEqual(emptyPages('own'));
    expect(w.steps()).toEqual(['check', 'group']);
    w.say = undefined;
    expect(await w.sort()).toMatchObject({ more: false, filed: 5 });
  });

  it('is over before its first save, too', async () => {
    const w = await world(FELLSIDE);
    const stop = new AbortController();
    w.h.storage.beforeNextGet(async () => stop.abort());
    await expect(w.sort({ signal: stop.signal })).rejects.toThrow(stop.signal.reason);
    expect(await w.doc()).toBeUndefined();
    expect(w.calls()).toBe(0);
  });

  it('writes nothing that comes back after it was stopped', async () => {
    const w = await world(FELLSIDE);
    const stop = new AbortController();
    w.say = async ({ step }) => {
      if (step === 'write') {
        stop.abort();
        await deletePagesDoc(w.h.bus, w.ctx, DEFAULT_AGENT);
      }
      return undefined;
    };
    await expect(w.sort({ signal: stop.signal })).rejects.toThrow(stop.signal.reason);
    expect(await w.doc()).toBeUndefined();
  });

  it('saves no answer after it was stopped, also not one that is there', async () => {
    const names = ['Alder', 'Birch', 'Cedar', 'Doum', 'Elm'];
    const w = await world(names.map((name) => [`${name.toLowerCase()} | note | about ${name}`, PROJECT, name]));
    const stop = new AbortController();
    let before: PagesDoc | undefined;
    let writes = 0;
    w.say = async ({ step }) => {
      if (step !== 'write') return undefined;
      writes += 1;
      before ??= await w.doc();
      await until(() => writes === 4);
      // All four have their answer in the same turn.
      stop.abort();
      return undefined;
    };
    await expect(w.sort({ signal: stop.signal })).rejects.toThrow(stop.signal.reason);
    expect(writes).toBe(4);
    expect(before!.things).toHaveLength(5);
    expect(await w.doc()).toEqual(before);
  });

  it('is over only when every call that was out has ended, and is saved', async () => {
    for (const why of ['a failure', 'a stop'] as const) {
      const w = await world([...FELLSIDE, ...QUILL]);
      const stop = new AbortController();
      let isOut = false;
      let answer = (): void => {};
      const slow = new Promise<void>((resolve) => (answer = resolve));
      w.say = async ({ step, things }) => {
        if (step !== 'write') return undefined;
        if (things[0] === 'Fellside') {
          isOut = true;
          await slow;
          return undefined;
        }
        await until(() => isOut);
        if (why === 'a stop') stop.abort();
        throw TIMES;
      };
      let end: string | undefined;
      const pass = w.sort({ signal: stop.signal }).then(
        () => (end = 'done'),
        async () => (end = JSON.stringify(await w.page())),
      );
      await until(() => isOut);
      for (let turns = 0; turns < 50; turns += 1) await aTurn();
      expect([why, end]).toEqual([why, undefined]);
      answer();
      await pass;
      expect(end!.includes('About March.')).toBe(why === 'a failure');
    }
  });

  it('goes on where it stopped', async () => {
    const things = ['Alder', 'Birch', 'Cedar', 'Doum', 'Elm', 'Fir'];
    const w = await world(things.map((name) => [`${name.toLowerCase()} | note | about ${name}`, PROJECT, name]));
    const written = async () => (await w.doc())!.things.filter(({ sentences }) => sentences.length > 0).map(({ name }) => name);
    let writes = 0;
    w.say = async ({ step }) => {
      if (step !== 'write' || (writes += 1) !== 3) return undefined;
      await until(async () => (await written()).length >= 2);
      throw TIMES;
    };
    await expect(w.sort()).rejects.toMatchObject({ code: 'rate-limited' });
    const done = await written();
    expect(done.length).toBeGreaterThanOrEqual(2);
    // An answer that was already on its way is saved.
    expect(w.steps().filter((step) => step === 'write')).toHaveLength(done.length + 1);

    w.say = undefined;
    const calls = w.calls();
    await w.sort();
    expect(w.steps(calls).every((step) => step === 'write')).toBe(true);
    expect(w.asked(calls).map(({ things: [name] }) => name).sort()).toEqual(things.filter((name) => !done.includes(name)));
    expect((await written()).sort()).toEqual(things);
  });

  it('in the middle of putting aside: what has an answer keeps it', async () => {
    const w = await world(FELLSIDE);
    await w.sort();
    const secrets = Array.from({ length: 90 }, (_, n): Memory => [`person ${n} | health | illness ${n}`, 'private']);
    await w.add(...secrets);
    const loose = async () => (await w.doc())!.loose.length;
    let asides = 0;
    w.say = async ({ step }) => {
      if (step !== 'aside' || (asides += 1) !== 2) return undefined;
      await until(async () => (await loose()) > 0);
      throw TIMES;
    };
    await expect(w.sort()).rejects.toMatchObject({ code: 'rate-limited' });
    expect(await loose()).toBe(45);
    w.say = undefined;
    const calls = w.calls();
    expect(await w.sort()).toMatchObject({ more: false, filed: 45 });
    expect(w.asked(calls).flatMap(({ step, values }) => (step === 'check' ? values : []))).toHaveLength(45);
    expect(await loose()).toBe(90);
  });

  it('makes no further call after one has failed it', async () => {
    const w = await world(manyFacts(200));
    let checks = 0;
    let failed = false;
    w.say = async ({ step }) => {
      if (step !== 'check') return undefined;
      checks += 1;
      expect(failed).toBe(false);
      if (checks === 1) return undefined;
      if (checks === 3) {
        await until(() => checks === 5);
        failed = true;
        throw TIMES;
      }
      // The others get nothing they can use, and would ask again.
      await until(() => failed);
      await aTurn();
      return REFUSED;
    };
    await expect(w.sort({ callsLeft: 10_000 })).rejects.toMatchObject({ code: 'rate-limited' });
    expect(checks).toBe(5);
  });

  it('takes no note for a refused one because the pass has failed', async () => {
    const w = await world(manyFacts(100));
    // The second chunk is refused as a whole, but the model works. Then the third gets no answer at all.
    const [second, third] = [fact(39), fact(77)];
    let harmless = 0;
    let halves = 0;
    w.say = async ({ step, values }) => {
      if (step !== 'check') return undefined;
      if (values[0] === HARMLESS) return (harmless += 1) === 1 ? undefined : REFUSED;
      if (values.includes(third)) {
        await until(() => halves > 0);
        return REFUSED;
      }
      if (!values.includes(second)) return undefined;
      if (values.length < 38) {
        halves += 1;
        await until(() => harmless === 2);
        for (let turns = 0; turns < 20; turns += 1) await aTurn();
      }
      return REFUSED;
    };
    await expect(w.sort({ callsLeft: 10_000 })).rejects.toBeInstanceOf(Unusable);
    expect((await w.doc())!.loose).toEqual([]);
  });

  it('is over when the store can’t keep anything', async () => {
    const w = await world(FELLSIDE);
    w.h.storage.failWrites();
    await expect(w.sort()).rejects.toMatchObject({ code: 'store-unavailable' });
    expect(w.calls()).toBe(0);
  });

  it('doesn’t bring back a document that went meanwhile, or change one for others', async () => {
    for (const other of [undefined, emptyPages('shared')]) {
      // Also with one that would wait for the next pass.
      const w = await world(manyFacts(401));
      w.say = async ({ step }) => {
        if (step !== 'group') return undefined;
        await deletePagesDoc(w.h.bus, w.ctx, DEFAULT_AGENT);
        if (other !== undefined) await changePagesDoc(w.h.bus, w.ctx, DEFAULT_AGENT, () => other);
        return undefined;
      };
      expect(await w.sort()).toEqual({ more: false, filed: 0, written: 0 });
      expect(await w.doc()).toEqual(other);
    }
  });

  it('asks nothing more once the document is gone or for others, and counts what was saved', async () => {
    const names = ['Alder', 'Birch', 'Cedar', 'Doum', 'Elm', 'Fir', 'Gorse', 'Hazel', 'Ivy', 'Juniper'];
    for (const other of [undefined, emptyPages('shared')]) {
      const w = await world(names.map((name) => [`${name.toLowerCase()} | note | about ${name}`, PROJECT, name]));
      const saved = async () => (await w.doc())!.things.filter(({ sentences }) => sentences.length > 0).length;
      let writes = 0;
      let isGone = false;
      w.say = async ({ step }) => {
        if (step !== 'write') return undefined;
        writes += 1;
        if (writes <= 4) return undefined;
        // Four are saved, and four more are out.
        if (writes < 8) await until(() => isGone);
        if (isGone) return undefined;
        await until(async () => (await saved()) === 4);
        await deletePagesDoc(w.h.bus, w.ctx, DEFAULT_AGENT);
        if (other !== undefined) await changePagesDoc(w.h.bus, w.ctx, DEFAULT_AGENT, () => other);
        isGone = true;
        return undefined;
      };
      expect(await w.sort()).toEqual({ more: false, filed: 10, written: 4 });
      expect(writes).toBe(8);
      expect(await w.doc()).toEqual(other);
    }
  });

  it('a document that went before the first save stays away', async () => {
    const w = await world(FELLSIDE);
    await w.sort();
    const calls = w.calls();
    // Gone between its first read and the one of its first save.
    w.h.storage.beforeNextGet(async () => w.h.storage.beforeNextGet(async () => w.h.storage.values.clear()));
    expect(await w.sort()).toEqual({ more: false, filed: 0, written: 0 });
    expect(await w.doc()).toBeUndefined();
    expect(w.calls()).toBe(calls);
  });
});

describe('notes the model refuses', () => {
  it('go to search only, and the others are sorted', async () => {
    const w = await world([...FELLSIDE, ['fellside | said | something odd', CUSTOMER, 'Fellside']]);
    w.say = refusing('check', ['something odd']);
    expect(await w.sort()).toMatchObject({ more: false, filed: 3 });
    expect(await w.places()).toEqual({ March: 'Fellside', Maria: 'Fellside', 'something odd': 'loose' });

    // Also when it is the only new one.
    w.say = refusing('check', ['something odder']);
    await w.add(['fellside | said | something odder', CUSTOMER, 'Fellside']);
    expect(await w.sort()).toMatchObject({ more: false, filed: 1 });
    expect((await w.places())['something odder']).toBe('loose');
    const calls = w.calls();
    await w.sort();
    expect(w.calls()).toBe(calls);
  });

  it('are not a broken model when there are four', async () => {
    const odd = ['one', 'two', 'three', 'four'].map((n) => `odd ${n}`);
    const w = await world(odd.map((value) => [`x | said | ${value}`, PROJECT, 'X']));
    w.say = ({ values }) => (values.some((value) => odd.includes(value)) ? REFUSED : undefined);
    expect(await w.sort()).toEqual({ more: false, filed: 4, written: 0 });
    expect(await w.places()).toEqual(Object.fromEntries(odd.map((value) => [value, 'loose'])));
    // The harmless one was asked about, and is nowhere.
    expect(w.asked().some(({ values }) => values.includes(HARMLESS))).toBe(true);
    expect((await w.doc())!.loose).toHaveLength(4);
    expect(JSON.stringify(await w.doc())).not.toMatch(/plant|window/);
    const calls = w.calls();
    expect(await w.sort()).toEqual({ more: false, filed: 0, written: 0 });
    expect(w.calls()).toBe(calls);
  });

  it('three of 400 when they are grouped cost no other', async () => {
    const bad = [50, 200, 350];
    const w = await world(manyFacts(400, (n) => (bad.includes(n) ? `Odd ${n}` : undefined)));
    w.say = refusing('group', bad.map(fact));
    expect(await w.sort()).toMatchObject({ more: true, filed: 364 });
    const first = await w.places();
    expect(Object.keys(first)).toHaveLength(364);
    expect(Object.values(first)).not.toContain('loose');

    expect(await w.sort()).toMatchObject({ more: false, filed: 36 });
    const expected = Object.fromEntries(
      Array.from({ length: 400 }, (_, at) => at + 1).map((n) => [fact(n), bad.includes(n) ? 'loose' : `Area ${n % 10}`]),
    );
    expect(await w.places()).toEqual(expected);
  });

  it('are taken for private when the answers differ', async () => {
    for (const topics of [[CUSTOMER, 'private'], ['private', CUSTOMER]]) {
      const w = await world([['maria | health | a bad back', CUSTOMER, 'Maria']]);
      w.say = ({ step }) => (step === 'check' ? JSON.stringify({ notes: topics.map((topic) => ({ n: 1, ...checkedAs(topic) })) }) : undefined);
      await w.sort();
      expect(await w.places()).toEqual({ 'a bad back': 'loose' });
    }
  });

  /** Answers the check, but says only the topic of this one, as if it had been asked nothing else. */
  const topicOnly =
    (odd: string, isOdd: () => boolean = () => true): Say =>
    ({ step, values }) =>
      step === 'check' && values.includes(odd) && isOdd()
        ? JSON.stringify({ notes: values.map((value, at) => (value === odd ? { n: at + 1, topic: CUSTOMER } : { n: at + 1, ...checkedAs(CUSTOMER) })) })
        : undefined;

  it('one with a topic only is asked about again, by itself', async () => {
    for (const [page, place] of [[CUSTOMER, 'Fellside'], ['private', 'Fellside: aside']] as const) {
      const w = await world([...FELLSIDE, ['fellside | wants | a table by the door', page, 'Fellside']]);
      let checks = 0;
      w.say = topicOnly('a table by the door', () => (checks += 1) === 1);
      expect(await w.sort()).toMatchObject({ more: false, filed: 3 });
      expect((await w.places())['a table by the door']).toBe(place);
      expect(w.asked().flatMap(({ step, values }) => (step === 'check' ? [values.length] : []))).toEqual([3, 1]);
    }
  });

  const FINE = checkedAs(CUSTOMER);
  it.each<[why: string, said: object[], place: string, checks: number[]]>([
    ['is asked about again when one of two can’t be read', [{ ...FINE, private: false }, FINE], 'Fellside', [3, 1]],
    ['is private when one of two is a plain yes', [{ ...FINE, private: true }, FINE], 'Fellside: aside', [3]],
    ['is private when one of two says so, whatever the other is', [{ topic: CUSTOMER }, checkedAs('private')], 'Fellside: aside', [3]],
  ])('one with two answers %s', async (_, said, place, checks) => {
    const w = await world([...FELLSIDE, ['fellside | wants | a table by the door', CUSTOMER, 'Fellside']]);
    let calls = 0;
    // Asked again, the model says that nothing in it is private.
    w.say = ({ step, values }) =>
      step === 'check' && (calls += 1) === 1
        ? JSON.stringify({ notes: values.flatMap((value, at) => (value === 'a table by the door' ? said : [FINE]).map((one) => ({ n: at + 1, ...one }))) })
        : undefined;
    expect(await w.sort()).toMatchObject({ more: false, filed: 3 });
    expect((await w.places())['a table by the door']).toBe(place);
    expect(w.asked().flatMap(({ step, values }) => (step === 'check' ? [values.length] : []))).toEqual(checks);
  });

  it('one that never gets more than a topic is for search only, after four calls and for good', async () => {
    const w = await world([...FELLSIDE, ['fellside | wants | a table by the door', CUSTOMER, 'Fellside']]);
    w.say = topicOnly('a table by the door');
    expect(await w.sort()).toMatchObject({ more: false, filed: 3 });
    expect(await w.places()).toEqual({ March: 'Fellside', Maria: 'Fellside', 'a table by the door': 'loose' });
    // With the others, twice alone, and the harmless one in between.
    expect(w.asked().flatMap(({ step, values }) => (step === 'check' ? [values.at(-1)] : []))).toHaveLength(4);
    const calls = w.calls();
    expect(await w.sort()).toMatchObject({ more: false, filed: 0 });
    expect(w.calls()).toBe(calls);
  });

  it('a model that only ever says a topic puts nothing on a page, and the pass stops after three calls', async () => {
    const w = await world([...FELLSIDE, ...QUILL]);
    w.say = ({ step, values }) => (step === 'check' ? JSON.stringify({ notes: values.map((_, at) => ({ n: at + 1, topic: CUSTOMER })) }) : undefined);
    await expect(w.sort()).rejects.toBeInstanceOf(Unusable);
    expect(w.steps()).toEqual(['check', 'check', 'check']);
    expect(await w.places()).toEqual({});
  });

  it('are asked about nowhere else', async () => {
    const w = await world([...FELLSIDE, ['fellside | said | something odd', CUSTOMER, 'Fellside']]);
    w.say = refusing('check', ['something odd']);
    await w.sort();
    for (const { step, values } of w.asked()) if (step !== 'check') expect(values).not.toContain('something odd');
  });

  it('a thing without a topic is search only, and so are its notes', async () => {
    const w = await world([...FELLSIDE, ...QUILL]);
    w.say = ({ step, things }) => (step === 'topic' && things.includes('Quill') ? REFUSED : undefined);
    expect(await w.sort()).toMatchObject({ more: false, filed: 4 });
    expect(await w.places()).toEqual({ March: 'Fellside', Maria: 'Fellside', 'in May': 'loose', '20k': 'loose' });
  });

  it('a note in two groups is in the first, and the second is asked about again without it', async () => {
    const w = await world([
      ['harrow | renewal | March', CUSTOMER, 'Harrow'],
      ['harrow | outlook | a takeover', CUSTOMER, 'Harrow'],
    ]);
    w.say = ({ step, values }) =>
      step === 'group' && values.length === 2
        ? JSON.stringify({ things: [{ name: 'Harrow', what: 'x', notes: [1] }, { name: 'Harrow takeover', what: 'x', notes: [1, 2] }] })
        : undefined;
    await w.sort();
    expect(w.asked().filter(({ step }) => step === 'group').map(({ values }) => values)).toEqual([['a takeover', 'March'], ['March']]);
    await w.forget('a takeover');
    while ((await w.sort()).more);
    expect(await w.page()).toEqual({ Harrow: ['About March.'] });
  });

  it('a name of quotes only is none', async () => {
    const w = await world([...FELLSIDE, ['x | said | odd', PROJECT, '“”']]);
    await w.sort();
    expect((await w.places()).odd).toBe('loose');
    expect(w.asked().find(({ step }) => step === 'topic')!.things).toEqual(['Fellside']);
  });

  it('one refused on the way to a home finds it by the name of its thing', async () => {
    const w = await world([...FELLSIDE, ...QUILL]);
    await w.sort();
    await w.add(['fellside | seats | twelve', CUSTOMER, 'Fellside'], ['quill | owner | Sam', PROJECT, 'Quill']);
    const calls = w.calls();
    w.say = refusing('home', ['twelve']);
    expect(await w.sort()).toMatchObject({ more: false, filed: 2 });
    expect(w.asked(calls).filter(({ step }) => step === 'group').map(({ values }) => values)).toEqual([['twelve']]);
    expect(await w.places()).toMatchObject({ twelve: 'Fellside', Sam: 'Quill' });
  });

  it('one refused while things are put aside is search only', async () => {
    const w = await world([...FELLSIDE, ['fellside | drafted | a mail', 'daily', 'Fellside'], ['fellside | drafted | a reply', 'daily', 'Fellside']]);
    w.say = refusing('aside', ['a mail']);
    expect(await w.sort()).toMatchObject({ more: false, filed: 4 });
    expect(await w.places()).toMatchObject({ 'a mail': 'loose', 'a reply': 'Fellside: aside' });
  });
});

describe('what a day has room for', () => {
  /** How many calls there were when a thing was in the document for the first time. */
  const firstSave = (w: Awaited<ReturnType<typeof world>>, inner?: Say): { calls?: number } => {
    const seen: { calls?: number } = {};
    w.say = async (asked, call) => {
      if (seen.calls === undefined && ((await w.doc())?.things.length ?? 0) > 0) seen.calls = call - 1;
      return inner?.(asked, call);
    };
    return seen;
  };
  /** The notes this step was asked about. */
  const checked = (asked: readonly Asked[], step: Step): Set<string> =>
    new Set(asked.flatMap((one) => (one.step === step ? one.values.filter((value) => value !== HARMLESS) : [])));

  it('16 of 400 refused in the check: it saves in time, and goes on another day', async () => {
    const bad = every25th(13, 400);
    expect(bad).toHaveLength(16);
    const w = await world(manyFacts(400));
    const save = firstSave(w, refusing('check', bad.map(fact)));
    expect(await w.sort()).toMatchObject({ more: true });
    expect(checked(w.asked(), 'check').size).toBe(3 * 38);
    expect(save.calls).toBeLessThan(150);
    const places = await w.places();
    const refused = bad.filter((n) => n <= 3 * 38).map(fact);
    expect(Object.keys(places)).toHaveLength(3 * 38);
    expect(refused.map((value) => places[value])).toEqual(refused.map(() => 'loose'));
    expect(w.steps()).not.toContain('aside');
  });

  it('with 100 calls it is one chunk, saved before the hundredth', async () => {
    const w = await world(manyFacts(400));
    const save = firstSave(w, refusing('check', every25th(13, 400).map(fact)));
    expect(await w.sort({ callsLeft: 100 })).toMatchObject({ more: true, filed: 38 });
    expect(checked(w.asked(), 'check').size).toBe(38);
    expect(save.calls).toBeLessThan(100);
  });

  it('400 with nothing refused go through at once, two checks at a time', async () => {
    const w = await world(manyFacts(400));
    const out: Partial<Record<Step, number>> = {};
    const most: Partial<Record<Step, number>> = {};
    let all = 0;
    w.say = async ({ step }) => {
      out[step] = (out[step] ?? 0) + 1;
      all += 1;
      most[step] = Math.max(most[step] ?? 0, out[step]);
      expect(all).toBeLessThanOrEqual(4);
      if (step === 'check' && w.steps().filter((one) => one === 'check').length === 1) {
        // The first one goes alone.
        for (let turns = 0; turns < 20; turns += 1) await aTurn();
        expect(w.calls()).toBe(1);
      }
      await aTurn();
      out[step] -= 1;
      all -= 1;
      return undefined;
    };
    expect(await w.sort()).toEqual({ more: false, filed: 400, written: 10 });
    expect(most).toMatchObject({ check: 2, write: 4 });
    expect(Object.values(await w.places())).toHaveLength(400);
  });

  it('the first chunk goes however few are left', async () => {
    const w = await world(manyFacts(38));
    expect(await w.sort({ callsLeft: 1 })).toMatchObject({ more: false, filed: 38 });
    await w.add(...manyFacts(39).map(([says, page, thing]): Memory => [says.replace('fact', 'news'), page, thing!]));
    // The first of the homes too.
    expect(await w.sort({ callsLeft: 1 })).toMatchObject({ more: true, filed: 38 });
    expect(await w.sort({ callsLeft: 1 })).toMatchObject({ more: false, filed: 1 });
  });

  /** The most calls of each step that were out at a time. */
  const mostAtOnce = (w: Awaited<ReturnType<typeof world>>): Partial<Record<Step, number>> => {
    const out: Partial<Record<Step, number>> = {};
    const most: Partial<Record<Step, number>> = {};
    w.say = async ({ step }) => {
      out[step] = (out[step] ?? 0) + 1;
      most[step] = Math.max(most[step] ?? 0, out[step]);
      for (let turns = 0; turns < 5; turns += 1) await aTurn();
      out[step] -= 1;
      return undefined;
    };
    return most;
  };

  it('a chunk goes when the calls just cover it, up to the save', async () => {
    // One call is done. The second chunk can cost 25, and so can each of the three steps after it.
    for (const [callsLeft, count] of [[100, 38], [101, 39]] as const) {
      const w = await world(manyFacts(39));
      expect(await w.sort({ callsLeft })).toMatchObject({ more: count < 39, filed: count });
    }
    // Two at a time: 25 more for the one that is out.
    for (const [callsLeft, atOnce] of [[125, 1], [126, 2]] as const) {
      const w = await world(manyFacts(3 * 38));
      const most = mostAtOnce(w);
      expect(await w.sort({ callsLeft })).toMatchObject({ more: false });
      expect(most.check).toBe(atOnce);
    }
    // Four checks are done, and after a home there are two steps.
    for (const [callsLeft, atOnce] of [[103, 1], [104, 2]] as const) {
      const w = await world(FELLSIDE);
      await w.sort();
      await w.add(...manyFacts(4 * 38));
      const most = mostAtOnce(w);
      expect(await w.sort({ callsLeft })).toMatchObject({ more: false });
      expect(most.home).toBe(atOnce);
    }
  });

  it('there is room for the search for a home, too', async () => {
    const w = await world(FELLSIDE);
    await w.sort();
    await w.add(...manyFacts(400));
    const calls = w.calls();
    const save: { calls?: number } = {};
    const bad = refusing('home', every25th(13, 400).map(fact));
    w.say = async (asked, call) => {
      if (save.calls === undefined && (await w.doc())!.things.length > 1) save.calls = call - 1 - calls;
      return bad(asked, call);
    };
    expect(await w.sort()).toMatchObject({ more: true });
    expect(checked(w.asked(calls), 'check').size).toBe(400);
    expect(checked(w.asked(calls), 'home').size).toBe(3 * 60);
    expect(save.calls).toBeLessThan(150);
    expect(Object.values(await w.places())).not.toContain('loose');
  });

  it('what no home was looked for waits, though nothing else does', async () => {
    const w = await world(FELLSIDE);
    await w.sort();
    await w.add(...manyFacts(4 * 38));
    const calls = w.calls();
    // One refused in each of the first two chunks: that takes the calls of the third.
    w.say = refusing('home', [fact(13), fact(73)]);
    expect(await w.sort({ callsLeft: 103 })).toMatchObject({ more: true, filed: 120 });
    expect(checked(w.asked(calls), 'home').size).toBe(120);
  });

  it('no call asks about more than was measured', async () => {
    const things = 41;
    const w = await world(
      Array.from({ length: things * 5 }, (_, at): Memory => [`shop ${at % things} | note | point ${at}`, CUSTOMER, `Shop ${at % things}`]),
    );
    expect(await w.sort({ callsLeft: 10_000 })).toMatchObject({ more: false, filed: things * 5 });
    const thingsIn = (step: Step): number[] => w.asked().flatMap((one) => (one.step === step ? [one.things.length] : []));
    expect(thingsIn('topic')).toEqual([40, 1]);
    expect(thingsIn('look')).toEqual([12, 12, 12, 5]);
    // Two that were saved as one stay together, and count as two.
    const text = 'Shop 1 is closed.';
    w.know(text, { page: CUSTOMER, thing: 'Shop 1' });
    await w.add(['shop 1 | role | the first', CUSTOMER, 'Shop 1', { slot: 'role' }], ['shop 1 | lives_in | Leeds', CUSTOMER, 'Shop 1', { slot: 'lives_in' }]);
    await w.sort();
    expect((await w.correct(['the first', 'Leeds'], text)).saved).toHaveLength(2);
    await w.add(...manyFacts(37));
    const calls = w.calls();
    await w.sort();
    expect(w.asked(calls).flatMap(({ step, values }) => (step === 'check' ? [values.length] : []))).toEqual([38, 1]);
  });

  it('401 memories: the oldest waits', async () => {
    const w = await world(manyFacts(401));
    expect(await w.sort({ callsLeft: 10_000 })).toMatchObject({ more: true, filed: 400 });
    expect((await w.places())[fact(401)]).toBeUndefined();
    expect(checked(w.asked(), 'check').has(fact(401))).toBe(false);
    expect(await w.sort()).toMatchObject({ more: false, filed: 1 });
  });
});

describe('a thing the model stumbles over', () => {
  const stumbling: Say = ({ user }) => (user.includes('Harrow') ? REFUSED : undefined);

  it('stops nobody: the others find their thing by its name', async () => {
    const w = await world([...FELLSIDE, ['harrow | renewal | in June', CUSTOMER, 'Harrow']]);
    await w.sort();
    await w.add(
      ['fellside | seats | twelve', CUSTOMER, 'fellside'],
      ['quill | launch | in May', PROJECT, 'Quill'],
      ['maria | health | a bad back', 'private', 'Maria'],
    );
    w.say = stumbling;
    expect(await w.sort()).toMatchObject({ more: false, filed: 3 });
    expect(await w.places()).toMatchObject({ twelve: 'Fellside', 'in May': 'Quill', 'a bad back': 'loose' });
    // It had a topic already.
    expect(w.asked().filter(({ step }) => step === 'topic').at(-1)!.things).toEqual(['Quill']);
  });

  it('is told apart from a model that is down', async () => {
    const w = await world([...FELLSIDE, ['harrow | renewal | in June', CUSTOMER, 'Harrow']]);
    await w.sort();
    const before = await w.doc();
    await w.add(['quill | launch | in May', PROJECT, 'Quill'], LUNCH);
    w.say = ({ step }) => (step === 'check' ? undefined : REFUSED);
    const error: unknown = await w.sort().catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(Unusable);
    expect((error as Error).message).not.toMatch(/quill|May|Harrow/i);
    expect(await w.doc()).toEqual(before);
  });
});

describe('the sentences', () => {
  const FIVE: Memory[] = ['one', 'two', 'three', 'four', 'five'].map((n) => [`fellside | note | point ${n}`, CUSTOMER, 'Fellside']);
  const writesIn = (asked: readonly Asked[]): Asked[] => asked.filter(({ step }) => step === 'write');
  const sentence = (text: string, ...notes: number[]): unknown => ({ text, notes });
  const answer = (...sentences: unknown[]): string => JSON.stringify({ sentences, left: [], over: false });

  it('that disagree are written once more', async () => {
    const w = await world([...FIVE, ...QUILL]);
    w.say = ({ step, user }) => {
      if (step === 'look') return JSON.stringify({ things: [{ n: 0, is: 'clash', why: 'two dates for it' }] });
      return user.includes('two dates') ? answer(sentence('All is well.', 1, 2, 3, 4, 5)) : undefined;
    };
    expect(await w.sort()).toMatchObject({ more: false, written: 2 });
    const writes = writesIn(w.asked()).filter(({ things: [name] }) => name === 'Fellside');
    expect(writes).toHaveLength(2);
    expect(writes[1]!.user).toContain('An earlier try was sent back: two dates for it');
    // Nobody looks twice, and a thing of two is not looked at.
    expect(w.asked().filter(({ step }) => step === 'look').map(({ things }) => things)).toEqual([['Fellside']]);
    expect((await w.page()).Fellside).toEqual(['All is well.']);
  });

  it('that disagree and can’t be written better go: the memories show as they are', async () => {
    const w = await world(FIVE);
    w.say = ({ step, user }) => {
      if (step === 'look') return JSON.stringify({ things: [{ n: 0, is: 'old', why: 'it moved' }] });
      return user.includes('it moved') ? REFUSED : undefined;
    };
    await w.sort();
    expect(writesIn(w.asked())).toHaveLength(2);
    expect((await w.page()).Fellside).toEqual(['five', 'four', 'three', 'two', 'one'].map((n) => `(point ${n})`));
    const calls = w.calls();
    await w.sort();
    expect(w.calls()).toBe(calls);
  });

  it('nobody could look at stay, and are not looked at again', async () => {
    const w = await world(FIVE);
    w.say = ({ step, things }) => (step === 'look' && things.includes('Fellside') ? REFUSED : undefined);
    expect(await w.sort()).toMatchObject({ more: false });
    expect((await w.page()).Fellside).toHaveLength(5);
    const calls = w.calls();
    await w.sort();
    expect(w.calls()).toBe(calls);
  });

  it('nobody got to look at are no reason for another pass', async () => {
    const w = await world(Array.from({ length: 12 }, (_, n) => FIVE.map(([, page], at): Memory => [`shop ${n} | note | point ${n} ${at}`, page, `Shop ${n}`])).flat());
    // With eleven refused ones the calls run out.
    w.say = ({ step, things }) => (step === 'look' && things.some((name) => /^Shop (?!11)/.test(name)) ? REFUSED : undefined);
    expect(await w.sort()).toMatchObject({ more: false, written: 12 });
    expect(w.steps().filter((step) => step === 'look')).toHaveLength(25);
  });

  it('are looked at twelve things at a time, so a stop loses the last few at most', async () => {
    const shops = Array.from({ length: 13 }, (_, n) => `Shop ${n}`);
    const w = await world(shops.map((name) => FIVE.map(([, page], at): Memory => [`${name} | note | ${name} point ${at}`, page, name])).flat());
    let writes = 0;
    w.say = ({ step, things, user }) => {
      if (step === 'look') return JSON.stringify({ things: things.map((_, n) => ({ n, is: n === 0 ? 'clash' : 'fine', why: 'two dates for it' })) });
      if (step !== 'write' || user.includes('two dates') || (writes += 1) !== 13) return undefined;
      throw TIMES;
    };
    await expect(w.sort()).rejects.toMatchObject({ code: 'rate-limited' });
    // The one with a fault is written again before the next twelve begin.
    expect(w.steps().slice(-16)).toEqual(['topic', ...Array<Step>(12).fill('write'), 'look', 'write', 'write']);
    const looked = w.asked().find(({ step }) => step === 'look')!.things;
    const last = w.asked().at(-1)!.things;
    expect([...looked, ...last].sort()).toEqual([...shops].sort());

    w.say = undefined;
    const calls = w.calls();
    expect(await w.sort()).toEqual({ more: false, filed: 0, written: 1 });
    expect(w.asked(calls).map(({ step, things }) => [step, things])).toEqual([['write', last], ['look', last]]);
  });

  it('a person typed are looked at first', async () => {
    const w = await world(FELLSIDE);
    await w.sort();
    w.know('It renews in May.', { page: CUSTOMER, thing: 'Fellside' });
    await w.correct(['March'], 'It renews in May.');
    await w.add(...Array.from({ length: 12 }, (_, n): Memory => [`shop ${n} | note | point ${n}`, PROJECT, `Shop ${n}`]));
    const calls = w.calls();
    let writes = 0;
    w.say = ({ step }) => {
      if (step === 'write' && (writes += 1) === 12) throw TIMES;
      return undefined;
    };
    await expect(w.sort()).rejects.toMatchObject({ code: 'rate-limited' });
    expect(w.asked(calls).filter(({ step }) => step === 'look').map(({ things }) => things)).toEqual([['Fellside']]);
  });

  it('there are none of are not looked at', async () => {
    const w = await world(FIVE);
    w.say = ({ step }) => (step === 'write' ? REFUSED : undefined);
    await w.sort();
    expect(w.steps()).toEqual(['check', 'group', 'topic', 'write', 'write']);
  });

  it('get a second try with the reason, and no third', async () => {
    for (const second of [undefined, REFUSED]) {
      const w = await world(FELLSIDE);
      w.say = ({ step, user }) => {
        if (step !== 'write') return undefined;
        return user.includes('sent back') ? second : answer(sentence('Nobody runs it.', 3));
      };
      await w.sort();
      const writes = writesIn(w.asked());
      expect(writes).toHaveLength(2);
      expect(writes[1]!.user).toContain('There is no note with a number given for the sentence');
      expect((await w.page()).Fellside).toEqual(second === undefined ? ['About March.', 'About Maria.'] : ['(Maria)', '(March)']);
    }
  });

  it('with a word of another memory are left out the last time, and only those', async () => {
    // Maria is in the note after it.
    const borrowed = answer(sentence('Maria renews it.', 1), sentence('All is well.', 3, 4, 5));
    const five: Memory[] = [...FELLSIDE, ...FIVE.slice(0, 3)];
    const page = ['All is well.', '(Maria)', '(March)'];

    const w = await world(five);
    w.say = ({ step }) => (step === 'write' ? borrowed : undefined);
    await w.sort();
    expect(writesIn(w.asked())).toHaveLength(2);
    expect((await w.page()).Fellside).toEqual(page);

    // The same when the first ones had a fault.
    const again = await world(five);
    again.say = ({ step, user }) => {
      if (step === 'look') return JSON.stringify({ things: [{ n: 0, is: 'clash', why: 'two dates for it' }] });
      return user.includes('two dates') ? borrowed : undefined;
    };
    await again.sort();
    expect(writesIn(again.asked())).toHaveLength(2);
    expect((await again.page()).Fellside).toEqual(page);
  });

  it('are written from the newest sixty', async () => {
    const w = await world(manyFacts(70, () => 'Fellside'));
    await w.sort();
    const values = writesIn(w.asked())[0]!.values;
    expect(values).toEqual(Array.from({ length: 60 }, (_, at) => fact(60 - at)));
    // For its topic, too.
    expect(w.asked().find(({ step }) => step === 'topic')!.values).toEqual([...values].reverse());
    const [thing] = (await w.doc())!.things;
    expect(thing!.left).toHaveLength(66);
    expect(thing!.unseen).toEqual([]);
  });
});

describe('what someone changes while a pass is out wins', () => {
  it('a Forget', async () => {
    const w = await world(FELLSIDE);
    w.say = during('write', () => w.forget('March'));
    while ((await w.sort()).more);
    expect((await w.page()).Fellside).toEqual(['About Maria.']);
    await w.unforget('March');
    expect((await w.page()).Fellside).toEqual(['About Maria.', '(March)']);
    await w.sort();
    expect((await w.page()).Fellside).toEqual(['About March.', 'About Maria.']);
  });

  /** What it answers when its prompt has the outlook: a sentence with a word of it, on the renewal only. */
  const RIVAL = 'may be sold to a rival';
  const borrows = ({ step, user, values }: Asked): string | undefined =>
    step === 'write' && user.includes('rival')
      ? JSON.stringify({ sentences: [{ text: 'It renews in March, unless it is sold to a rival first.', notes: [values.indexOf('March') + 1] }], left: [] })
      : undefined;
  const HARROW: Memory[] = [
    ['harrow | renewal | March', CUSTOMER, 'Harrow'],
    ['harrow | outlook | may be sold to a rival', CUSTOMER, 'Harrow'],
  ];
  /** Runs `change` at the first call that `isIt`. Then the model borrows what its prompt has. */
  const borrowsAfter = (isIt: (asked: Asked) => boolean, change: () => Promise<unknown>, say?: Say): Say => {
    let isDone = false;
    return async (asked, call) => {
      if (!isDone && isIt(asked)) {
        await change();
        isDone = true;
      }
      return (isDone ? borrows(asked) : undefined) ?? say?.(asked, call);
    };
  };

  it('what goes before a thing is written is in no sentence: forgotten, corrected or taken back', async () => {
    const forgotten = await world(HARROW);
    forgotten.say = borrowsAfter(({ step }) => step === 'check', () => forgotten.forget(RIVAL));
    expect(await forgotten.sort()).toMatchObject({ more: false, written: 1 });

    const corrected = await world(HARROW);
    corrected.know('It stays.', { page: CUSTOMER, thing: 'Harrow' });
    corrected.say = borrowsAfter(({ step }) => step === 'check', () => corrected.correct([RIVAL], 'It stays.'));
    await corrected.sort();

    const undone = await world([HARROW[0]!, ['harrow | outlook | good', CUSTOMER, 'Harrow']]);
    await undone.sort();
    undone.know(RIVAL, { page: CUSTOMER, thing: 'Harrow' });
    const out = await undone.correct(['good'], RIVAL);
    await undone.add(['harrow | seats | twelve', CUSTOMER, 'Harrow']);
    const before = undone.calls();
    // The memory first, and the document only after the pass.
    const [{ id, replaced }] = undoOf(out).saved as [{ id: string; replaced: string[] }];
    undone.say = borrowsAfter(
      ({ step }) => step === 'home',
      () => undone.h.bus.call('memory:facts:revert', undone.ctx, { id, restore: replaced }),
    );
    await undone.sort();
    await undone.edit((now) => takenBack(now, [id]));

    for (const [w, from] of [[forgotten, 0], [corrected, 0], [undone, before]] as const) {
      expect(w.asked(from).filter(({ step }) => step === 'write').map(({ user }) => user.includes('rival'))).toEqual([false]);
      expect((await w.page()).Harrow).toContain('About March.');
      expect(JSON.stringify(await w.page())).not.toContain('rival');
    }
  });

  it('what goes while a thing is written costs the answer, and the thing is written again', async () => {
    const w = await world(HARROW);
    w.say = borrowsAfter(({ step }) => step === 'write', () => w.forget(RIVAL));
    expect(await w.sort()).toEqual({ more: true, filed: 2, written: 0 });
    expect(await w.page()).toEqual({ Harrow: ['(March)'] });
    const calls = w.calls();
    expect(await w.sort()).toEqual({ more: false, filed: 0, written: 1 });
    expect(w.asked(calls).map(({ step, values }) => [step, values])).toEqual([['write', ['March']]]);
    expect(await w.page()).toEqual({ Harrow: ['About March.'] });
    // Back, it is written like a new one.
    await w.unforget(RIVAL);
    w.say = undefined;
    await w.sort();
    expect(await w.page()).toEqual({ Harrow: ['About March.', `About ${RIVAL}.`] });
  });

  it('what is wrong with an answer can quote what has gone: then there is no second try', async () => {
    const w = await world(HARROW);
    const wrong = JSON.stringify({ sentences: [{ text: 'A rival may buy it.', notes: [7] }] });
    w.say = async ({ step }) => {
      if (step !== 'write') return undefined;
      await w.forget(RIVAL);
      return wrong;
    };
    expect(await w.sort()).toEqual({ more: true, filed: 2, written: 0 });
    expect(w.steps().filter((step) => step === 'write')).toHaveLength(1);

    // The same when it goes during the second.
    const again = await world(HARROW);
    let writes = 0;
    again.say = async (asked) => {
      if (asked.step !== 'write') return undefined;
      if ((writes += 1) === 1) return wrong;
      await again.forget(RIVAL);
      return borrows(asked);
    };
    expect(await again.sort()).toEqual({ more: true, filed: 2, written: 0 });
    expect(writes).toBe(2);
    expect(await again.page()).toEqual({ Harrow: ['(March)'] });
  });

  it('a name can have a word of what has gone, too: its thing waits for a new one', async () => {
    for (const when of ['topic', 'write'] as const) {
      const w = await world([
        ['harrow | renewal | March', CUSTOMER, 'Harrow sale'],
        ['assistant | told_user | a sale is likely', CUSTOMER, 'Harrow sale'],
      ]);
      w.say = during(when, async () => {
        await w.forget('a sale is likely');
        w.know('March', { page: CUSTOMER, thing: 'Harrow' });
      });
      expect([when, await w.sort()]).toEqual([when, { more: true, filed: 2, written: 0 }]);
      expect(w.steps().filter((step) => step === 'write')).toHaveLength(when === 'write' ? 1 : 0);
      expect(await w.page()).toEqual({});
      expect(await w.sort()).toMatchObject({ more: false, written: 1 });
      expect(await w.page()).toEqual({ Harrow: ['About March.'] });
    }
  });

  it('what the second look found counts only while all it looked at is there', async () => {
    const notes = ['March', RIVAL, 'twelve', 'Leeds', 'Maria'];
    const five = notes.map((value, at): Memory => [`harrow | note ${at} | ${value}`, CUSTOMER, 'Harrow']);
    const clash = JSON.stringify({ things: [{ n: 0, is: 'clash', why: 'it may go to a rival, or stay' }] });
    // During the look, there is no second writing. During that, its answer is thrown away.
    for (const [when, writes] of [['look', 1], ['the second writing', 2]] as const) {
      const w = await world(five);
      w.say = borrowsAfter(
        ({ step, user }) => (when === 'look' ? step === 'look' : user.includes('sent back')),
        () => w.forget(RIVAL),
        ({ step }) => (step === 'look' ? clash : undefined),
      );
      expect([when, await w.sort()]).toEqual([when, { more: false, filed: 5, written: 1 }]);
      expect(w.steps().filter((step) => step === 'write')).toHaveLength(writes);
      expect(await w.page()).toEqual({ Harrow: ['About twelve.', 'About Leeds.', 'About Maria.', '(March)'] });
    }
  });

  it('what it found can quote a note of another thing it looked at', async () => {
    const five = (name: string): Memory[] => ['a', 'b', 'c', 'd', 'e'].map((n) => [`${name} | note | ${name} ${n}`, PROJECT, name]);
    const w = await world([...five('Alder'), ...five('Birch')]);
    w.say = async ({ step, things }) => {
      if (step !== 'look') return undefined;
      await w.forget('Birch e');
      return JSON.stringify({ things: things.map((name, n) => ({ n, is: name === 'Alder' ? 'clash' : 'fine', why: 'not what Birch e says' })) });
    };
    expect(await w.sort()).toMatchObject({ more: false, written: 2 });
    expect(w.asked().at(-1)).toMatchObject({ step: 'look', things: expect.arrayContaining(['Alder', 'Birch']) });
  });

  it('what it found can have a word of any note the first writing read, and of no other', async () => {
    const more = ['twelve', 'Leeds', 'Maria', 'Mondays'].map((value, at): Memory => [`harrow | note ${at} | ${value}`, CUSTOMER, 'Harrow']);
    const clash = JSON.stringify({ things: [{ n: 0, is: 'clash', why: 'sold to a rival, or it renews' }] });
    // Gone before the first writing, which so never read it, or after it: then the sentence on March has its word.
    for (const [when, writes] of [['check', 2], ['look', 1]] as const) {
      const w = await world([...HARROW, ...more]);
      const forget = during(when, () => w.forget(RIVAL));
      w.say = async (asked, call) => {
        await forget(asked, call);
        return asked.step === 'look' ? clash : borrows(asked);
      };
      expect([when, await w.sort()]).toEqual([when, { more: false, filed: 6, written: 1 }]);
      const said = w.asked().filter(({ step }) => step === 'write');
      expect([when, said.length]).toEqual([when, writes]);
    }

    // Written by an earlier pass, and looked at for what a person typed. Nobody knows what that writing read of Harrow.
    for (const [gone, steps] of [[RIVAL, ['check', 'look']], ['a van', ['check', 'look', 'write']]] as const) {
      const w = await world([...HARROW, ...more, ['quill | sent | a van', CUSTOMER, 'Quill']]);
      await w.sort();
      w.know('It has thirteen seats.', { page: CUSTOMER, thing: 'Harrow' });
      await w.correct(['twelve'], 'It has thirteen seats.');
      const calls = w.calls();
      w.say = async ({ step }) => {
        if (step !== 'look') return undefined;
        await w.forget(gone);
        return clash;
      };
      expect(await w.sort()).toMatchObject({ more: false });
      expect([gone, w.steps(calls)]).toEqual([gone, steps]);
    }
  });

  it('a second pass in the middle of the first: the look takes what is there by then', async () => {
    const five = ['one', 'two', 'three', 'four', 'five'].map((value, at): Memory => [`harrow | note ${at} | ${value}`, CUSTOMER, 'Harrow']);
    const clash = JSON.stringify({ things: [{ n: 0, is: 'clash', why: 'in Leeds, or not' }] });
    // What it finds can quote the new memory, so that one has to be there too.
    for (const [isForgotten, last] of [[false, 'write'], [true, 'look']] as const) {
      const w = await world(five);
      let isSecond = false;
      const second = during('write', async () => {
        await w.add(['harrow | office | Leeds', CUSTOMER, 'Harrow']);
        isSecond = true;
        await w.sort();
        isSecond = false;
      });
      w.say = async (asked, call) => {
        await second(asked, call);
        if (asked.step !== 'look' || isSecond) return undefined;
        expect(asked.values).toEqual(expect.arrayContaining(['Leeds', 'four']));
        expect((await w.page()).Harrow).toContain('About Leeds.');
        if (isForgotten) await w.forget('Leeds');
        return clash;
      };
      expect(await w.sort()).toMatchObject({ more: false, written: 1 });
      expect([isForgotten, w.steps().at(-1)]).toEqual([isForgotten, last]);
    }
  });

  it('the second look reads nothing that has gone', async () => {
    const more = ['twelve', 'Leeds', 'Maria', 'Mondays'].map((value, at): Memory => [`harrow | note ${at} | ${value}`, CUSTOMER, 'Harrow']);
    const w = await world([...QUILL, ...more, ...HARROW]);
    w.say = async ({ step, things }) => {
      if (step !== 'write' || things[0] !== 'Quill') return undefined;
      await until(async () => (await w.page()).Harrow!.length > 0 && JSON.stringify(await w.page()).includes(`About ${RIVAL}.`));
      await w.forget(RIVAL);
      return undefined;
    };
    await w.sort();
    const looks = w.asked().filter(({ step }) => step === 'look');
    expect(looks.map(({ things }) => things)).toEqual([['Harrow']]);
    expect(looks[0]!.user).toContain('About March.');
    expect(looks[0]!.user).not.toContain('rival');
  });

  it('a Forget during any step: none of its words is in a sentence, a heading or a later prompt', async () => {
    const isIt: Record<string, (asked: Asked) => boolean> = {
      ...Object.fromEntries(['check', 'home', 'group', 'topic', 'aside', 'write', 'look'].map((step) => [step, (asked: Asked) => asked.step === step])),
      'the second writing': ({ user }) => user.includes('sent back'),
    };
    for (const [when, is] of Object.entries(isIt)) {
      const w = await world(QUILL);
      await w.sort();
      await w.add(
        ...HARROW,
        ...['twelve', 'Leeds', 'Maria L.'].map((value, at): Memory => [`harrow | note ${at} | ${value}`, CUSTOMER, 'Harrow']),
        ['maria | health | a bad back', 'private', 'Maria'],
      );
      let from = 0;
      w.say = borrowsAfter(
        is,
        async () => {
          await w.forget(RIVAL);
          from = w.calls();
        },
        ({ step, values, user }) => {
          const hasIt = values.includes(RIVAL);
          if (step === 'group' && hasIt) return JSON.stringify({ things: [{ name: 'Harrow and its rival', what: 'x', notes: values.map((_, at) => at + 1) }] });
          return step === 'look' && user.includes('rival') ? JSON.stringify({ things: [{ n: 0, is: 'clash', why: 'sold to a rival, or not' }] }) : undefined;
        },
      );
      const pass = await w.sort();
      expect(from, when).toBeGreaterThan(0);
      expect(JSON.stringify(await w.page()), when).not.toContain('rival');
      const later = w.asked(from).filter(({ step }) => step === 'write' || step === 'look');
      expect(later.filter(({ user }) => user.includes('rival')), when).toEqual([]);

      const next = w.calls();
      expect([when, pass.more, await w.sort()]).toMatchObject([when, !['look', 'the second writing'].includes(when), { more: false }]);
      expect(w.asked(next).filter(({ user }) => user.includes('rival')), when).toEqual([]);
      expect(await w.page(), when).toMatchObject({ Quill: ['About in May.', 'About 20k.'], Harrow: ['About March.', 'About twelve.', 'About Leeds.', 'About Maria L..'] });
      expect(JSON.stringify(await w.page()), when).not.toContain('rival');
    }
  });

  it('a correction, made just before it reads or during any step', async () => {
    for (const when of ['read', 'check', 'home', 'group', 'topic', 'aside', 'write'] as const) {
      const w = await world([...FELLSIDE, ...QUILL]);
      await w.sort();
      w.know('Maria is away on Fridays.', { page: CUSTOMER, thing: 'Fellside' });
      w.know('It renews in May.', { page: CUSTOMER, thing: 'Fellside' });
      // One that this pass checks, and one that comes too late for it.
      await w.correct(['Maria'], 'Maria is away on Fridays.');
      const correct = async () => void (await w.correct(['March'], 'It renews in May.'));
      await w.add(['quill | owner | Sam', PROJECT, 'Quill'], ['harrow | renewal | in June', CUSTOMER, 'Harrow'], LUNCH);
      if (when === 'read') w.h.storage.beforeNextGet(correct);
      else w.say = during(when, correct);
      const page = {
        Fellside: ['It renews in May.', 'Maria is away on Fridays.'],
        Quill: ['About in May.', 'About 20k.', 'About Sam.'],
        Harrow: ['About in June.'],
      };
      await w.sort();
      expect([when, await w.page()]).toEqual([when, page]);
      // And it is checked, now or with the next pass.
      await w.sort();
      expect((await w.doc())!.typed).toEqual([]);
      expect(await w.page()).toEqual(page);
    }
  });

  it('a correction in the thing that is being written', async () => {
    const w = await world(FELLSIDE);
    await w.sort();
    w.know('It renews in May.', { page: CUSTOMER, thing: 'Fellside' });
    await w.add(['fellside | seats | twelve', CUSTOMER, 'Fellside']);
    w.say = during('write', async () => void (await w.correct(['March'], 'It renews in May.')));
    expect(await w.sort()).toMatchObject({ more: true, written: 0 });
    expect((await w.page()).Fellside).toEqual(['It renews in May.', 'About Maria.', '(twelve)']);
    // Checked, it is written like the others.
    expect(await w.sort()).toMatchObject({ more: false, written: 1 });
    expect((await w.page()).Fellside).toEqual(['About Maria.', 'About twelve.', 'About It renews in May..']);
  });

  it('a correction before its thing is written: with Undo, the old sentence is back at once', async () => {
    const w = await world(FELLSIDE);
    await w.sort();
    w.know('It renews in May.', { page: CUSTOMER, thing: 'Fellside' });
    await w.add(['fellside | seats | twelve', CUSTOMER, 'Fellside']);
    let out: MemoryCorrectOutput | undefined;
    w.say = during('home', async () => void (out = await w.correct(['March'], 'It renews in May.')));
    expect(await w.sort()).toMatchObject({ more: false, written: 1 });
    expect((await w.page()).Fellside).toEqual(['It renews in May.', 'About Maria.', 'About twelve.']);
    await w.undo(out!);
    expect((await w.page()).Fellside).toEqual(['About March.', 'About Maria.', 'About twelve.']);
  });

  it('an Undo', async () => {
    const w = await world(FELLSIDE);
    await w.sort();
    w.know('It renews in May.', { page: CUSTOMER, thing: 'Fellside' });
    const out = await w.correct(['March'], 'It renews in May.');
    await w.add(['fellside | seats | twelve', CUSTOMER, 'Fellside']);
    w.say = during('write', () => w.undo(out));
    await w.sort();
    expect((await w.page()).Fellside).toContain('About March.');
    expect(JSON.stringify(await w.page())).not.toContain('It renews in May.');
  });
});

it('a memory that was taken back and is in use again gets its place, though nobody could write that down', async () => {
  const w = await world(FELLSIDE);
  await w.sort();
  w.know('in May', { page: CUSTOMER, thing: 'Fellside' });
  const out = await w.correct(['March'], 'in May');
  await w.undo(out);
  const [id] = out.saved.map((one) => one.id);
  expect((await w.doc())!.undone).toEqual([id]);
  // The store has it back, and the document wasn't told.
  await w.h.bus.call('memory:facts:reinstate', w.ctx, { ids: [id] });
  expect(await w.sort()).toMatchObject({ more: false, filed: 1 });
  expect((await w.doc())!.undone).toEqual([]);
  expect((await w.page()).Fellside).toContain('About in May.');
  // One that is still taken back stays there, or it would be in Recently forgotten.
  await w.h.uncorrect(undoOf(await w.correct(['Maria'], 'in May')));
  const { undone } = (await w.doc())!;
  expect(undone).toHaveLength(1);
  await w.sort();
  expect((await w.doc())!.undone).toEqual(undone);
});

describe('what a person typed', () => {
  const typed = async (page: string, text = 'It renews in May.') => {
    const w = await world(FELLSIDE);
    await w.sort();
    w.know(text, { page, thing: 'Fellside' });
    await w.correct(['March'], text);
    return { w, calls: w.calls() };
  };

  it('gives its thing a new name in the next pass, at once, when it was private and had the name from there', async () => {
    const w = await world([
      ['harrow | plan | a takeover', CUSTOMER, 'Harrow takeover'],
      ['harrow | contact | Maria', CUSTOMER, 'Harrow takeover'],
      ['harrow | seats | twelve', CUSTOMER, 'Harrow takeover'],
    ]);
    await w.sort();
    // Since then its name has to be in what the page shows.
    await w.h.forget({ ids: [await w.idOf('twelve')] });
    const text = 'The takeover makes Priya ill.';
    w.know(text, { page: 'private', thing: 'Harrow takeover' });
    await w.correct(['a takeover'], text);
    expect(await w.page()).toEqual({ 'Harrow takeover': [text, 'About Maria.'] });
    w.know('Maria', { page: CUSTOMER, thing: 'Harrow' });
    expect(await w.sort()).toMatchObject({ more: true });
    expect(await w.page()).toEqual({});
    // Nobody asks about the private one again.
    let calls = w.calls();
    expect(await w.sort()).toMatchObject({ more: false, filed: 1 });
    expect(w.asked(calls).filter(({ step }) => step === 'check').map(({ values }) => values)).toEqual([['Maria']]);
    expect(await w.page()).toEqual({ Harrow: ['About Maria.'] });
    expect((await w.places())[text]).toBe('Harrow: aside');
    calls = w.calls();
    expect(await w.sort()).toEqual({ more: false, filed: 0, written: 0 });
    expect(w.calls()).toBe(calls);
  });

  it('is off the page when it is private', async () => {
    const { w } = await typed('private');
    expect(await w.sort()).toMatchObject({ more: false, filed: 0 });
    expect((await w.places())['It renews in May.']).toBe('Fellside: aside');
    expect((await w.page()).Fellside).toEqual(['About Maria.']);
    expect((await w.doc())!.typed).toEqual([]);
  });

  it('or refused', async () => {
    const { w, calls } = await typed(CUSTOMER);
    w.say = refusing('check', ['It renews in May.']);
    expect(await w.sort()).toMatchObject({ more: false });
    expect((await w.places())['It renews in May.']).toBe('Fellside: aside');
    expect(w.steps(calls)).not.toContain('aside');
  });

  it('stays when it is only daily, or fits nowhere: a person put it there', async () => {
    for (const page of ['daily', 'nowhere']) {
      const { w } = await typed(page);
      await w.sort();
      expect((await w.page()).Fellside).toEqual(['It renews in May.', 'About Maria.']);
      expect((await w.doc())!.typed).toEqual([]);
    }
  });

  it('is looked at beside the other sentences, once it passed', async () => {
    const { w, calls } = await typed(CUSTOMER);
    await w.sort();
    expect(w.steps(calls)).toEqual(['check', 'look']);
    expect(w.asked(calls)[1]!.user).toContain('- It renews in May.');

    const alone = await world([['fellside | renewal | March', CUSTOMER, 'Fellside']]);
    await alone.sort();
    alone.know('It renews in May.', { page: CUSTOMER, thing: 'Fellside' });
    await alone.correct(['March'], 'It renews in May.');
    const before = alone.calls();
    await alone.sort();
    expect(alone.steps(before)).toEqual(['check']);
  });

  it.each<[first: string, second: string[], checks: number]>([
    [PERSON, ['private', PERSON], 2],
    // Asked again, nobody would know that it was private.
    ['private', [PERSON, PERSON], 1],
  ])('is one note when it was saved as two: both wait for both answers, and one is enough to hide them (first %s)', async (first, second, checks) => {
    const w = await world([
      ['priya | role | designer', PERSON, 'Priya', { slot: 'role' }],
      ['priya | lives_in | Leeds', PERSON, 'Priya', { slot: 'lives_in' }],
      ['priya | likes | tea', PERSON, 'Priya'],
    ]);
    w.say = ({ step }) =>
      step === 'write'
        ? JSON.stringify({ sentences: [{ text: 'She designs in Leeds.', notes: [1, 2] }, { text: 'About tea.', notes: [3] }], left: [] })
        : undefined;
    await w.sort();
    const text = 'Priya is on leave.';
    w.know(text, { page: PERSON, thing: 'Priya' });
    expect((await w.correct(['designer', 'Leeds'], text)).saved).toHaveLength(2);

    // The first time there is an answer about only one of them.
    const calls = w.calls();
    let answers = 0;
    w.say = ({ step }) =>
      step === 'check'
        ? JSON.stringify({ notes: ((answers += 1) === 1 ? [first] : second).map((page, at) => ({ n: at + 1, ...checkedAs(page) })) })
        : undefined;
    expect(await w.sort()).toMatchObject({ more: false });
    expect(w.asked(calls).map(({ values }) => values)).toEqual(Array.from({ length: checks }, () => [text, text]));
    expect((await w.doc())!.things[0]!.aside).toHaveLength(2);
    expect((await w.page()).Priya).toEqual(['About tea.']);
  });

  it('goes with all that say the same in its thing, also when they were checked before', async () => {
    const w = await world([
      ['priya | role | designer', PERSON, 'Priya', { slot: 'role' }],
      ['priya | lives_in | Leeds', PERSON, 'Priya', { slot: 'lives_in' }],
      ['priya | works_at | Growth', PERSON, 'Priya', { slot: 'works_at' }],
      ['priya | likes | tea', PERSON, 'Priya'],
      ['sam | told_us | Priya is on leave.', PERSON, 'Sam'],
    ]);
    await w.sort();
    const text = 'Priya is on leave.';
    w.know(text, { page: PERSON, thing: 'Priya' });
    const { saved } = await w.correct(['designer', 'Leeds', 'Growth'], text);
    const [, second, third] = saved.map(({ id }) => ({ ids: [id] }));
    await w.h.forget(second!);
    await w.h.forget(third!);
    // The first is fine, and is written.
    expect(await w.sort()).toMatchObject({ more: false, written: 1 });
    expect((await w.page()).Priya).toContain(`About ${text}.`);
    // The second comes back, and the model changes its mind.
    await w.h.unforget(second!);
    w.know(text, { page: 'private', thing: 'Priya' });
    expect(await w.sort()).toMatchObject({ more: false });
    expect((await w.page()).Priya).toEqual(['About Growth.', 'About tea.']);
    // And again: the third is not asked about.
    w.know(text, { page: PERSON, thing: 'Priya' });
    await w.h.unforget(third!);
    const calls = w.calls();
    await w.sort();
    expect(w.calls()).toBe(calls);
    expect((await w.doc())!.things.find(({ name }) => name === 'Priya')!.aside.sort()).toEqual(saved.map(({ id }) => id).sort());
    expect(await w.page()).toEqual({ Priya: ['About tea.'], Sam: [`About ${text}.`] });
  });

  it('takes none along that only happens to say the same: one learned in a chat stays', async () => {
    const w = await world([
      ['priya | desk | in Leeds', PERSON, 'Priya'],
      ['priya | next_stop | in Rome', PERSON, 'Priya'],
      ['priya | likes | tea', PERSON, 'Priya'],
      ['sam | desk | upstairs', PERSON, 'Sam'],
    ]);
    await w.sort();
    // Typed too, but in other words, or about someone else.
    w.know('coffee', { page: PERSON, thing: 'Priya' });
    await w.correct(['tea'], 'coffee');
    w.know('in Leeds', { page: PERSON, thing: 'Sam' });
    await w.correct(['upstairs'], 'in Leeds');
    await w.sort();
    w.know('in Leeds', { page: 'private', thing: 'Priya' });
    const { saved } = await w.correct(['in Rome'], 'in Leeds');
    await w.sort();
    expect((await w.doc())!.things.flatMap(({ aside }) => aside)).toEqual(saved.map(({ id }) => id));
    expect(await w.page()).toEqual({ Priya: ['About in Leeds.', 'coffee'], Sam: ['in Leeds'] });
  });

  /** So many refused ones beside it, and some good ones, that nobody gets to the typed one. */
  const crowd = Array.from({ length: 20 }, (_, n) => `odd ${n}`);
  const crowded = (text: string): Say => refusing('check', [text, ...crowd]);
  const addCrowd = (w: Awaited<ReturnType<typeof world>>) =>
    w.add(...manyFacts(13), ...crowd.map((value): Memory => [`x | said | ${value}`, PROJECT, 'X']));
  /** Fellside with nothing but what a person typed, saved after a pass that stopped before it wrote. */
  const onlyTyped = async () => {
    const w = await world([['fellside | renewal | March', CUSTOMER, 'Fellside']]);
    w.say = ({ step }) => {
      if (step === 'write') throw TIMES;
      return undefined;
    };
    await expect(w.sort()).rejects.toMatchObject({ code: 'rate-limited' });
    w.say = undefined;
    w.know('in May', { page: CUSTOMER, thing: 'Fellside' });
    return w;
  };

  it('is written like any other in the pass that checks it', async () => {
    const w = await onlyTyped();
    await w.correct(['March'], 'in May');
    const calls = w.calls();
    expect(await w.sort()).toEqual({ more: false, filed: 0, written: 1 });
    expect(w.asked(calls).map(({ step, values }) => [step, values])).toEqual([['check', ['in May']], ['write', ['in May']]]);
    expect((await w.page()).Fellside).toEqual(['About in May.']);
  });

  it('is not written before that, and its thing doesn’t come up', async () => {
    const w = await onlyTyped();
    await w.correct(['March'], 'in May');
    await addCrowd(w);
    const calls = w.calls();
    w.say = crowded('in May');
    expect(await w.sort()).toMatchObject({ more: true });
    expect((await w.doc())!.typed).toHaveLength(1);
    expect(workIn((await w.doc())!, await w.rows()).toWrite).toEqual([]);
    const written = w.asked(calls).flatMap(({ step, things }) => (step === 'write' ? things : []));
    expect(written).not.toEqual([]);
    expect(written).not.toContain('Fellside');
    expect((await w.page()).Fellside).toEqual(['(in May)']);
  });

  it('one that comes in too late for the check is no reason for another pass', async () => {
    const w = await onlyTyped();
    // Saved as a memory before the pass, and in the document while it checks.
    const old = await w.idOf('March');
    const [saved] = await w.add(['fellside | renewal | in May', CUSTOMER, 'Fellside']);
    await w.h.bus.call('memory:facts:supersede', w.ctx, { ids: [old], by: saved });
    let isIn = false;
    w.say = async ({ step }) => {
      if (step === 'check' && !isIn) await w.edit((now) => corrected(now, [old], [saved!], 'in May'));
      isIn = true;
      return undefined;
    };
    const calls = w.calls();
    expect(await w.sort()).toEqual({ more: false, filed: 0, written: 0 });
    expect(w.steps(calls)).toEqual(['check']);
    // The next one checks it as what it is, and then there is nothing left.
    expect(await w.sort()).toEqual({ more: false, filed: 0, written: 1 });
    const done = w.calls();
    expect(await w.sort()).toEqual({ more: false, filed: 0, written: 0 });
    expect(w.calls()).toBe(done);
  });

  it('taken back before its thing is written, there is nothing to write, and no reason for another pass', async () => {
    // The newest go first, so Elm waits for one of the four before it.
    const names = ['Elm', 'Doum', 'Cedar', 'Birch', 'Alder'];
    const w = await world(names.map((name) => [`${name.toLowerCase()} | note | about ${name}`, PROJECT, name]));
    w.say = ({ step }) => {
      if (step === 'write') throw TIMES;
      return undefined;
    };
    await expect(w.sort()).rejects.toMatchObject({ code: 'rate-limited' });
    w.know('Elm is closed.', { page: PROJECT, thing: 'Elm' });
    const out = await w.correct(['about Elm'], 'Elm is closed.');
    let undone: Promise<void> | undefined;
    w.say = async ({ step }) => {
      if (step === 'write') await (undone ??= w.undo(out));
      return undefined;
    };
    const calls = w.calls();
    expect(await w.sort()).toEqual({ more: false, filed: 0, written: 4 });
    const written = w.asked(calls).flatMap(({ step, things }) => (step === 'write' ? things : []));
    expect(written.sort()).toEqual(names.slice(1).sort());
    // The old one is back, and for the next pass.
    expect((await w.page()).Elm).toEqual(['(about Elm)']);
    expect(await w.sort()).toEqual({ more: false, filed: 0, written: 1 });
  });

  it('keeps its sentence, with all that is in it, until its check', async () => {
    const w = await world([
      ['priya | role | designer', PERSON, 'Priya', { slot: 'role' }],
      ['priya | lives_in | Leeds', PERSON, 'Priya', { slot: 'lives_in' }],
    ]);
    w.say = ({ step }) => (step === 'write' ? JSON.stringify({ sentences: [{ text: 'She designs in Leeds.', notes: [1, 2] }] }) : undefined);
    await w.sort();
    const text = 'Priya is on leave.';
    w.know(text, { page: PERSON, thing: 'Priya' });
    const { saved } = await w.correct(['designer', 'Leeds'], text);
    // One of the two is forgotten, a pass checks the other and stops before it writes, and then the one is back.
    const one = { ids: [saved[1]!.id] };
    await w.h.forget(one);
    w.say = ({ step }) => {
      if (step === 'write') throw TIMES;
      return undefined;
    };
    await expect(w.sort()).rejects.toMatchObject({ code: 'rate-limited' });
    await w.h.unforget(one);
    expect(await w.doc()).toMatchObject({ things: [{ sentences: [{}, { text, ids: saved.map(({ id }) => id) }] }], typed: one.ids });
    await w.add(['priya | likes | tea', PERSON, 'Priya']);
    await addCrowd(w);
    w.say = crowded(text);
    const calls = w.calls();
    expect(await w.sort()).toMatchObject({ more: true });
    expect((await w.doc())!.typed).toEqual([saved[1]!.id]);
    expect(w.asked(calls).flatMap(({ step, things, values }) => (step === 'write' && things[0] === 'Priya' ? [values] : []))).toEqual([['tea']]);
    expect((await w.page()).Priya).toEqual([text, 'About tea.']);
    // Checked, it still stands, and nobody writes it again.
    w.say = undefined;
    while ((await w.sort()).more);
    expect((await w.doc())!.typed).toEqual([]);
    expect((await w.page()).Priya).toEqual([text, 'About tea.']);
  });

  it('is not in what others read while nobody has checked it', async () => {
    const w = await world(FELLSIDE);
    await w.sort();
    const text = 'Maria is ill.';
    w.know(text, { page: 'private', thing: 'Fellside' });
    await w.correct(['Maria'], text);
    await w.add(...['six', 'seven', 'eight', 'nine'].map((n): Memory => [`fellside | seats | ${n}`, CUSTOMER, 'Fellside']));
    await addCrowd(w);
    const calls = w.calls();
    w.say = crowded(text);
    expect(await w.sort()).toMatchObject({ more: true });
    expect((await w.doc())!.typed).toHaveLength(1);

    const said = w.asked(calls).filter(({ step }) => step === 'write' || step === 'look');
    expect(said.filter(({ things }) => things.includes('Fellside')).map(({ step }) => step)).toEqual(['write', 'look']);
    for (const { user } of said) expect(user).not.toContain(text);
    // It stands where it did, for those who may change it.
    expect((await w.page()).Fellside![0]).toBe(text);
  });
});

describe('a correction by a person and a fix by the agent', () => {
  const me = `user:${ALICE}`;
  type How = 'dialog' | 'changed' | 'never-right';
  const HOWS: How[] = ['dialog', 'changed', 'never-right'];
  const FIXES: How[] = ['changed', 'never-right'];
  const AGENTS: [whose: string, options: MemoryHarnessOptions][] = [
    ['their own', {}],
    [
      'a shared',
      {
        agent: { shared: true, members: new Set([ALICE, BOB]) },
        authUser: (id) => ({ id, displayName: id === ALICE ? 'Alice' : 'Bob' }),
      },
    ],
  ];
  const each = (hows: readonly How[]) => AGENTS.flatMap(([whose, options]) => hows.map((how) => [how, whose, options] as const));
  type World = Awaited<ReturnType<typeof world>>;
  const replace = async (w: World, old: string, value: string, how: How): Promise<() => Promise<unknown>> => {
    if (how !== 'dialog') {
      const fix = await fixInChat(w.h, old, value, how);
      return () => w.h.uncorrect(fix);
    }
    const out = await w.correct([old], value);
    return () => w.undo(out);
  };
  const HARROW: Memory[] = [
    ['harrow | plan | a takeover', CUSTOMER, 'Harrow acquisition'],
    [`${me} | note | ill since May`, 'private', 'Harrow acquisition'],
  ];

  // No line has the word "acquisition", so nothing would vouch for the name.
  it.each(each(HOWS))('of something private, and its Undo: the heading stays (%s, %s agent)', async (how, whose, options) => {
    const w = await world(HARROW, options);
    await w.sort();
    const before = [await w.page(), await w.places()];
    expect(before[0]).toEqual({ 'Harrow acquisition': ['About a takeover.'] });
    w.know('better since June', { page: 'private', thing: 'Harrow acquisition' });
    const undo = await replace(w, 'ill since May', 'better since June', how);
    await undo();
    const { 'better since June': gone, ...places } = await w.places();
    expect([await w.page(), places, gone]).toEqual([...before, undefined]);
    const calls = w.calls();
    expect(await w.sort()).toEqual({ more: false, filed: 0, written: 0 });
    expect(w.calls()).toBe(calls);
    expect(whose).toBeDefined();
  });

  const RENEWAL: Memory[] = [
    ['fellside | renewal | March', CUSTOMER, 'Fellside'],
    ['fellside | contact | Maria', CUSTOMER, 'Fellside'],
  ];
  const HOTEL = 'at the Grand Hotel this week';

  it.each(each(FIXES).flatMap((one) => (['daily', 'nowhere'] as const).map((page) => [page, ...one] as const)))(
    'what the agent saved is checked like any new one: %s (%s, %s agent)',
    async (page, how, _whose, options) => {
      const w = await world(RENEWAL, options);
      await w.sort();
      w.know(HOTEL, { page, thing: 'Fellside' });
      await replace(w, 'March', HOTEL, how);
      while ((await w.sort()).more);
      // What fits no topic can show on an agent of their own.
      const shows = page === 'nowhere' && options.agent === undefined;
      expect((await w.places())[HOTEL]).toBe(shows ? 'Fellside' : 'Fellside: aside');
      expect((await w.page())['Fellside']).toEqual(shows ? ['About Maria.', `About ${HOTEL}.`] : ['About Maria.']);
      expect((await w.doc())!.typed).toEqual([]);
      const calls = w.calls();
      expect(await w.sort()).toEqual({ more: false, filed: 0, written: 0 });
      expect(w.calls()).toBe(calls);
    },
  );

  it.each(each(['dialog']).flatMap((one) => (['daily', 'nowhere'] as const).map((page) => [page, ...one] as const)))(
    'and what a person typed stays: %s (%s, %s agent)',
    async (page, how, _whose, options) => {
      const w = await world(RENEWAL, options);
      await w.sort();
      w.know(HOTEL, { page, thing: 'Fellside' });
      await replace(w, 'March', HOTEL, how);
      await w.sort();
      expect((await w.page())['Fellside']).toEqual([HOTEL, 'About Maria.']);
    },
  );

  it.each(FIXES.flatMap((how) => [false, true].map((isChecked) => [how, isChecked] as const)))(
    'the same words, once by a person: theirs stay on the page (%s, theirs checked before: %s)',
    async (how, isChecked) => {
      const w = await world(RENEWAL);
      await w.sort();
      w.know(HOTEL, { page: 'daily', thing: 'Fellside' });
      await w.correct(['March'], HOTEL);
      const theirs = await w.idOf(HOTEL);
      if (isChecked) await w.sort();
      await fixInChat(w.h, 'Maria', HOTEL, how as 'changed' | 'never-right');
      while ((await w.sort()).more);
      const { things } = (await w.doc())!;
      const { live, all } = await w.rows();
      const the = [...live].filter((id) => all.get(id)!.value === HOTEL);
      expect(the).toHaveLength(2);
      expect(things[0]!.aside).toEqual(the.filter((id) => id !== theirs));
      expect((await w.page())['Fellside']).toEqual([HOTEL]);
    },
  );

  it.each(FIXES.flatMap((how) => ['private', 'refused'].map((what) => [what, how] as const)))('the same words, and %s: none of them shows (%s)', async (what, how) => {
    const w = await world(RENEWAL);
    await w.sort();
    w.know(HOTEL, { page: PERSON, thing: 'Fellside' });
    await w.correct(['March'], HOTEL);
    await w.sort();
    await fixInChat(w.h, 'Maria', HOTEL, how as 'changed' | 'never-right');
    if (what === 'private') w.know(HOTEL, { page: 'private', thing: 'Fellside' });
    else w.say = refusing('check', [HOTEL]);
    while ((await w.sort()).more);
    expect(await w.page()).toEqual({});
  });

  it('a person’s words that they didn’t put there are checked like any new ones', async () => {
    const w = await world(RENEWAL);
    await w.sort();
    w.know(HOTEL, { page: 'daily', thing: 'Fellside' });
    await engineRecord(w.h.bus, w.ctx, [
      { about: 'fellside', relation: 'visit', value: HOTEL, when: new Date().toISOString(), ownerUserId: ALICE, provenance: 'human' },
    ]);
    await w.sort();
    expect(await w.page()).toEqual({ Fellside: ['About March.', 'About Maria.'] });
  });

  // It took the place of the only line there, and is for search only itself. Nothing else can say where the others belong.
  it.each(each(HOWS))('in place of the only line, and for search only: the others don’t wait for it (%s, %s agent)', async (how, _whose, options) => {
    const w = await world([...RENEWAL, ...[...HARROW, ['harrow | price | 4m', CUSTOMER] as const].map(([says, page]): Memory => [says, page, 'Harrow'])], options);
    await w.sort();
    await w.forget('4m');
    w.know(HOTEL, { page: how === 'dialog' ? 'private' : 'daily', thing: 'Fellside' });
    w.know('ill since May', { page: 'private', thing: 'Fellside' });
    await replace(w, 'a takeover', HOTEL, how);
    while ((await w.sort()).more);
    expect(await w.places()).toMatchObject({ [HOTEL]: 'Harrow: aside', 'ill since May': 'Harrow: aside' });
    // 30 days later. Nothing is left that says the name, so the heading goes.
    const erased = new Set([await w.idOf('4m')]);
    await dropFromPages(w.h.bus, w.ctx, DEFAULT_AGENT, erased);
    await w.h.bus.call('memory:facts:erase', w.ctx, { ids: [...erased] });
    while ((await w.sort()).more);
    expect(await w.places()).toMatchObject({ [HOTEL]: 'Fellside: aside', 'ill since May': 'Fellside: aside' });
    const calls = w.calls();
    expect(await w.sort()).toEqual({ more: false, filed: 0, written: 0 });
    expect(w.calls()).toBe(calls);
  });
});

describe('who reads it', () => {
  const names: Record<string, string> = { [ALICE]: 'Alice Moss', [BOB]: 'Bob Reed' };
  const authUser = (id: string): unknown => ({ id, displayName: names[id], email: `${id}@example.com` });
  const OWN: Memory[] = [[`user:${ALICE} | prefers | mornings`, 'About you', 'Calls']];

  it('their name is in the writer’s prompt', async () => {
    const w = await world(OWN, { authUser });
    await w.sort();
    expect(w.asked().at(-1)!.user).toContain('<person>Alice Moss</person>');
    expect(w.asked().map(({ user }) => user).join()).not.toContain(ALICE);
    expect((await w.doc())!.things[0]!.topic).toBe('you');
  });

  it.each<[string, MemoryHarnessOptions]>([
    ['no such service', {}],
    ['an error', { authUser: () => Promise.reject(new Error('down')) }],
    ['the answer is about someone else', { authUser: () => authUser(BOB) }],
    ['a name that is none', { authUser: (id) => ({ id, displayName: 'you' }) }],
    ['no account', { authUser: () => null }],
  ])('without a name it does without: %s', async (_why, options) => {
    const w = await world(OWN, options);
    expect(await w.sort()).toMatchObject({ filed: 1, written: 1 });
    expect(w.asked().at(-1)!.user).not.toContain('<person>');
  });

  it('on a shared agent colleagues have their names, nobody an id, and there is no "About you"', async () => {
    const memories: Memory[] = [
      [`user:${ALICE} | covers | sales`, PERSON, 'Alice', { owner: ALICE }],
      [`user:${BOB} | covers | support`, PERSON, 'Bob', { owner: BOB }],
      [`user:${BOB} | wonders | what it all means`, 'nowhere', 'Bob', { owner: BOB }],
      [`user:${BOB} | likes | long walks`, 'About you', 'Walks', { owner: BOB }],
    ];
    const askedFor: string[] = [];
    const w = await world(memories, { agent: { shared: true }, authUser: (id) => (askedFor.push(id), authUser(id)) });
    w.say = ({ step, things }) => {
      if (step === 'check') return JSON.stringify({ notes: [PERSON, 'nowhere', PERSON, PERSON].map((page, at) => ({ n: at + 1, ...checkedAs(page) })) });
      // For Walks it answers "About you", which isn't on offer here.
      return step === 'topic' && things.includes('Walks') && things.length === 1 ? REFUSED : undefined;
    };
    await w.sort();
    const users = w.asked().map(({ user }) => user).join('\n');
    expect(users).toContain('Alice Moss: covers: sales');
    expect(users).toContain('Bob Reed: covers: support');
    expect(users).not.toMatch(/user-(alice|bob)/);
    expect(users).not.toContain('<person>');
    // Nobody's name is asked for that isn't in the memories, or twice.
    expect(askedFor.sort()).toEqual([ALICE, BOB]);
    expect(await w.doc()).toMatchObject({ audience: 'shared' });
    // Nowhere is off the page here.
    expect(await w.places()).toEqual({ sales: 'Alice', support: 'Bob', 'what it all means': 'Bob: aside', 'long walks': 'loose' });
    const topics = new Set(topicsFor('shared').map(({ id }) => id));
    for (const { topic } of (await w.doc())!.things) expect(topics.has(topic)).toBe(true);
  });

  describe('a colleague nobody can name', () => {
    const TEAM: Memory[] = [
      [`user:${ALICE} | covers | sales`, PERSON, 'Alice', { owner: ALICE }],
      [`user:${BOB} | covers | support`, PERSON, 'Bob', { owner: BOB }],
    ];
    /** Groups by who each note is about. */
    const byName: Say = ({ step, user }) => {
      if (step !== 'group') return undefined;
      const who = user.split('\n').flatMap((line) => /^\[\d+\] \S+ (.+?): /.exec(line)?.[1] ?? []);
      return JSON.stringify({ things: [...new Set(who)].map((name) => ({ name, what: 'x', notes: who.flatMap((one, at) => (one === name ? [at + 1] : [])) })) });
    };

    it('waits until somebody can: two of them would be one thing for good', async () => {
      let isDown = true;
      const w = await world(TEAM, { agent: { shared: true }, authUser: (id) => (isDown ? Promise.reject(new Error('down')) : authUser(id)) });
      w.say = byName;
      expect(await w.sort()).toEqual({ more: false, filed: 0, written: 0 });
      expect(w.calls()).toBe(0);
      // The others don't wait.
      await w.add(['fellside | renewal | March', CUSTOMER, 'Fellside']);
      expect(await w.sort()).toEqual({ more: false, filed: 1, written: 1 });
      expect(w.asked().map(({ user }) => user).join()).not.toContain('a teammate');

      isDown = false;
      expect(await w.sort()).toEqual({ more: false, filed: 2, written: 2 });
      expect(await w.page()).toEqual({ Fellside: ['About March.'], 'Alice Moss': ['About sales.'], 'Bob Reed': ['About support.'] });
    });

    it('is also each of two with the same name', async () => {
      const w = await world(TEAM, { agent: { shared: true }, authUser: (id) => ({ id, displayName: 'Sam Lee' }) });
      expect(await w.sort()).toEqual({ more: false, filed: 0, written: 0 });
      expect(w.calls()).toBe(0);
    });

    it('takes no place from the others, and is no reason for another pass', async () => {
      const crowd = Array.from({ length: 401 }, (_, n): Memory => [`user:${BOB} | note | ${fact(n)}`, PERSON, 'Bob', { owner: BOB }]);
      const w = await world([...FELLSIDE, ...crowd], { agent: { shared: true } });
      expect(await w.sort()).toEqual({ more: false, filed: 2, written: 1 });
    });

    it('is checked where a person typed about them', async () => {
      let isDown = false;
      const w = await world(TEAM, { agent: { shared: true }, authUser: (id) => (isDown ? null : authUser(id)) });
      await w.sort();
      isDown = true;
      w.know('Bob is ill.', { page: 'private', thing: 'Bob' });
      await w.correct(['support'], 'Bob is ill.');
      const calls = w.calls();
      await w.sort();
      expect(w.asked(calls).map(({ step, values }) => [step, values])).toEqual([['check', ['Bob is ill.']]]);
      expect((await w.places())['Bob is ill.']).toBe('Bob: aside');
    });

    it('stays for search only when its heading goes meanwhile', async () => {
      let isDown = false;
      const w = await world(
        [
          ...FELLSIDE,
          ['harrow | plan | a takeover', CUSTOMER, 'Harrow takeover'],
          ['harrow | contact | Priya', CUSTOMER, 'Harrow takeover'],
          [`user:${BOB} | works_on | Harrow, and is ill`, 'private', 'Harrow takeover', { owner: BOB }],
        ],
        { agent: { shared: true }, authUser: (id) => (isDown ? null : authUser(id)) },
      );
      await w.sort();
      const bob = 'Harrow, and is ill';
      expect((await w.places())[bob]).toBe('Harrow takeover: aside');
      for (const value of ['It is a merger.', bob]) w.know(value, { page: CUSTOMER, thing: 'Harrow' });
      w.know('Priya', { page: CUSTOMER, thing: 'Priya' });
      isDown = true;
      await w.correct(['a takeover'], 'It is a merger.');
      expect(await w.sort()).toMatchObject({ more: false });
      expect((await w.places())[bob]).toBe(': aside');
      let calls = w.calls();
      expect(await w.sort()).toEqual({ more: false, filed: 0, written: 0 });
      expect(w.calls()).toBe(calls);

      isDown = false;
      calls = w.calls();
      await w.sort();
      expect(w.steps(calls)).toEqual(['aside']);
      expect((await w.places())[bob]).toBe('Harrow: aside');
      expect(Object.keys(await w.page())).toEqual(['Fellside', 'Harrow', 'Priya']);
      expect(JSON.stringify(await w.page())).not.toContain('is ill');
    });

    it('has half a minute to get a name: nobody waits for a pass', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        for (const [seconds, filed] of [[28, 1], [32, 0]] as const) {
          const w = await world(TEAM.slice(1), {
            agent: { shared: true },
            authUser: (id) => new Promise((resolve) => setTimeout(() => resolve(authUser(id)), seconds * 1000)),
          });
          const pass = w.sort();
          await until(() => w.h.authCalls.length > 0);
          await vi.advanceTimersByTimeAsync(40_000);
          expect([seconds, await pass]).toMatchObject([seconds, { filed }]);
        }
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('on an agent of their own what fits nowhere can show', async () => {
    const w = await world([['x | wonders | what it all means', 'nowhere', 'Thoughts']]);
    w.say = ({ step }) => (step === 'topic' ? JSON.stringify({ things: [{ n: 0, topic: 'About you' }] }) : undefined);
    await w.sort();
    expect(await w.page()).toEqual({ Thoughts: ['About what it all means.'] });
  });
});

describe('what stays inside', () => {
  const ALL: Memory[] = [
    ...FELLSIDE,
    ['assistant | told_user | the contract is ready', CUSTOMER, 'Fellside'],
    ['maria | health | a bad back', 'private', 'Maria'],
    LUNCH,
  ];

  it('the document holds no memory’s text', async () => {
    const w = await world(ALL);
    w.say = ({ step }) => (step === 'write' ? JSON.stringify({ sentences: [{ text: 'All is well.', notes: [1, 2] }] }) : undefined);
    await w.sort();
    const bytes = [...w.h.storage.values].filter(([key]) => key.startsWith('memory:pages:'));
    expect(bytes).toHaveLength(1);
    const text = new TextDecoder().decode(bytes[0]![1]);
    expect(text).toContain('All is well.');
    for (const [says] of ALL) expect(text).not.toContain(says.split(' | ')[2]);
  });

  it('no prompt has a memory’s id, and nothing is logged', async () => {
    const w = await world(ALL);
    await w.sort();
    const { all } = await w.rows();
    const prompts = w.h.anthropicCalls.map((input) => JSON.stringify(input)).join();
    for (const id of all.keys()) expect(prompts).not.toContain(id);
    w.say = () => REFUSED;
    await w.add(...QUILL);
    await expect(w.sort()).rejects.toBeInstanceOf(Unusable);
    expect(w.h.logs).toEqual([]);
  });
});
