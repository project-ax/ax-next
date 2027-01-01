import { PluginError, type AgentContext } from '@ax/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildFactsExport, type ExportFact } from '../export-render.js';
import { scanFacts } from '../facts-scan.js';
import { MEMORY_NOTE_TOOL_HOOK } from '../note-tool.js';
import { changePagesDoc, pageRows, readPagesDoc, without, type PagesDoc } from '../pages-doc.js';
import { sortPages } from '../pages-sort.js';
import type { PagesConfig } from '../pages-worker.js';
import { MEMORIES_IN_A_SENTENCE_MAX, type MemoryCorrectOutput, type MemoryForgetThingOutput, type MemoryPagesOutput, type MemoryUncorrectInput } from '../types.js';
import {
  ALICE,
  aMoment,
  BOB,
  DEFAULT_AGENT,
  engineRecord,
  eventsNamed,
  fixInChat,
  makeMemoryHarness,
  nextMessage,
  undoOf,
  type MemoryHarness,
  type MemoryHarnessOptions,
} from './harness.js';
import { pagesModel, type Asked, type Placed } from './pages-model.js';

/**
 * `memory:pages` and `memory:forget-thing` as a caller has them: over the real
 * facts store, the real document and the real pass, with a model from a table.
 * All data is made up.
 */

// The real pass. `hold` keeps it from starting.
vi.mock('../pages-sort.js', async (original) => {
  const real = await original<typeof import('../pages-sort.js')>();
  return { ...real, sortPages: vi.fn(real.sortPages) };
});
const { sortPages: realPass } = await vi.importActual<typeof import('../pages-sort.js')>('../pages-sort.js');

const CAROL = 'user-carol';
const CUSTOMER = 'Customers and partners';
const PROJECT = 'Projects';
const PERSON = 'People';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const START = Date.parse('2026-06-01T00:00:00.000Z');

/** What it says ("about | relation | value"), and where the model puts it. */
type Memory = [says: string, page: string, thing?: string, more?: { slot?: string; provenance?: 'extracted' | 'agent' | 'human' }];
type Thing = MemoryPagesOutput['topics'][number]['things'][number];

const FELLSIDE: Memory[] = [
  ['fellside | renewal | March', CUSTOMER, 'Fellside'],
  ['fellside | contact | Maria', CUSTOMER, 'Fellside'],
];
/** Only the first one says where the name comes from. */
const HARROW: Memory[] = [
  ['harrow | plan | a takeover', CUSTOMER, 'Harrow takeover'],
  ['harrow | contact | Priya', CUSTOMER, 'Harrow takeover'],
];
const LUNCH: Memory = ['lunch | booked_for | one on Friday', 'daily'];

const harnesses: MemoryHarness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.teardown();
  vi.mocked(sortPages).mockReset().mockImplementation(realPass);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const NAMES: Record<string, string> = { [ALICE]: 'Alice', [BOB]: 'Bob', [CAROL]: 'Carol' };
const SHARED: MemoryHarnessOptions = {
  agent: { shared: true, members: new Set([ALICE, BOB, CAROL]) },
  authUser: (id) => ({ id, displayName: NAMES[id] }),
};

/** The day of the clock that the store and the plugin stamp with. From then on it stands still. */
function today(n: number): void {
  if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START + 100 * DAY + n * DAY);
}

/** An agent with these memories, oldest first, and a model that knows them. A pass can follow another at once. */
async function agent(memories: readonly Memory[], options: MemoryHarnessOptions & { pages?: PagesConfig } = {}) {
  const { pages: settings, ...others } = options;
  const table: Record<string, Placed> = {};
  const w = { say: undefined as ((asked: Asked) => string | undefined | Promise<string | undefined>) | undefined };
  const h = await makeMemoryHarness(
    { pages: { restMs: 1, ...settings } },
    { storage: true, anthropic: pagesModel(table, (asked) => w.say?.(asked)), ...others },
  );
  harnesses.push(h);
  const alice = h.ctx();
  let hours = 0;

  const learn = async (...more: Memory[]): Promise<string[]> => {
    const statements = more.map(([says, page, thing, rest = {}]) => {
      const [about, relation, value] = says.split(' | ') as [string, string, string];
      table[value] = thing === undefined ? { page } : { page, thing };
      // Everyone says what is about them. Nobody is named who never took part.
      const ownerUserId = about.startsWith('user:') ? about.slice('user:'.length) : ALICE;
      return { about, relation, value, when: new Date(START + (hours += 1) * HOUR).toISOString(), ownerUserId, ...rest };
    });
    return (await engineRecord(h.bus, alice, statements)).records.map(({ id }) => id);
  };
  await learn(...memories);

  const rows = (): Promise<ExportFact[]> => scanFacts(h.bus, alice, {});
  const idOf = async (value: string): Promise<string> => {
    const found = (await rows()).filter((row) => row.value === value);
    return (found.find((row) => row.until === undefined) ?? found[0]!).id;
  };
  const pages = (ctx: AgentContext = alice): Promise<MemoryPagesOutput> =>
    h.bus.call<Record<string, never>, MemoryPagesOutput>('memory:pages', ctx, {});
  const doc = (): Promise<PagesDoc | undefined> => readPagesDoc(h.bus, alice, DEFAULT_AGENT);

  return Object.assign(w, {
    h,
    alice,
    bob: h.ctx({ userId: BOB }),
    learn,
    rows,
    idOf,
    pages,
    doc,
    know: (value: string, placed: Placed): void => void (table[value] = placed),
    /** Looks at the page until nothing is sorted any more. */
    sorted: async (ctx?: AgentContext): Promise<MemoryPagesOutput> => {
      for (;;) {
        const now = await pages(ctx);
        if (now.sorting !== 'working') return now;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    },
    correct: async (value: string, text: string, ctx?: AgentContext): Promise<MemoryCorrectOutput> => {
      const ids = [await idOf(value)];
      // Not in the millisecond in which it was saved: the store can't tell then which came first.
      await aMoment();
      return h.correct({ ids, value: text }, ctx);
    },
    forget: async (...values: string[]): Promise<string[]> => {
      const ids = await Promise.all(values.map(idOf));
      await h.forget({ ids });
      return ids;
    },
    forgetThing: async (name: string, ctx: AgentContext = alice): Promise<string[]> => {
      const thing = thingsIn(await pages(alice)).find((one) => one.name === name)!.id;
      const out = await h.bus.call<{ thing: string }, MemoryForgetThingOutput>('memory:forget-thing', ctx, { thing });
      return out.ids;
    },
    /** What the daily sweep does to these. */
    sweep: async (...ids: string[]): Promise<void> => {
      const staying = pageRows((await rows()).filter(({ id }) => !ids.includes(id)));
      await changePagesDoc(h.bus, alice, DEFAULT_AGENT, (now) => now && without(now, new Set(ids), staying));
      await h.bus.call('memory:facts:erase', alice, { ids });
    },
    /** How many passes there were. */
    passes: (): number => eventsNamed(h.logs, 'memory_pages_pass').length,
  });
}

/** No pass gets anywhere until the answer is called. */
function hold(): () => void {
  let release = (): void => undefined;
  const free = new Promise<void>((resolve) => (release = resolve));
  vi.mocked(sortPages).mockImplementation(async (bus, ctx, access, deps) => {
    const aborted = new Promise<void>((resolve) => deps.signal.addEventListener('abort', () => resolve()));
    await Promise.race([free, aborted]);
    return realPass(bus, ctx, access, deps);
  });
  return release;
}

const thingsIn = ({ topics }: MemoryPagesOutput): Thing[] => topics.flatMap(({ things }) => things);
/** What each thing says: its sentences, a memory shown as it is in brackets, and "more" behind a plus. */
const says = (page: MemoryPagesOutput): Record<string, string[]> =>
  Object.fromEntries(
    thingsIn(page).map(({ name, sentences, more }) => [
      name,
      [...sentences.map(({ text, memories }) => text ?? `(${memories.map(({ value }) => value).join(', ')})`), ...more.map(({ value }) => `+ ${value}`)],
    ]),
  );
const text = (what: unknown): string => JSON.stringify(what);
/** The values in use. */
const open = async (w: { rows: () => Promise<ExportFact[]> }): Promise<string[]> =>
  (await w.rows()).flatMap(({ until, value }) => (until === undefined ? [value] : [])).sort();
const ANY_TIME = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) as string;

describe('what the page says', () => {
  it('topics in their order, what is finished last, and what the agent said itself apart', async () => {
    const w = await agent([
      ['quill | launch | in May', PROJECT, 'Quill'],
      ['birch | launch | in June', PROJECT, 'Birch'],
      ['alder | launch | in April', PROJECT, 'Alder'],
      ['fellside | office | Leeds', CUSTOMER, 'Fellside'],
      ['fellside | seats | twelve', CUSTOMER, 'Fellside'],
      ['fellside | since | spring', CUSTOMER, 'Fellside'],
      ...FELLSIDE,
      ['assistant | told_user | Fellside pays late', CUSTOMER, 'Fellside'],
      ['assistant | told_user | the printer is slow', PROJECT, 'Printer'],
      ['assistant | told_user | Alder is over', PROJECT, 'Alder'],
      ['maria | covers | sales', PERSON, 'Maria', { provenance: 'human' }],
      ['priya | covers | support', PERSON, 'Priya', { provenance: 'agent' }],
      LUNCH,
    ]);
    w.say = ({ step, things }) =>
      step === 'write' && things[0] === 'Alder' ? text({ sentences: [{ text: 'Alder is live.', notes: [1] }], left: [], over: true }) : undefined;
    const page = await w.sorted();

    expect(page).toMatchObject({ shared: false, canChange: true, sorting: 'idle', total: 14, unsorted: 0, forgotten: [] });
    expect(page.topics.map(({ id, name, things }) => [id, name, things.map((thing) => [thing.name, thing.over])])).toEqual([
      ['projects', PROJECT, [['Birch', false], ['Quill', false], ['Alder', true]]],
      ['customers', CUSTOMER, [['Fellside', false]]],
      ['people', PERSON, [['Maria', false], ['Priya', false]]],
    ]);
    expect(page.emptyTopics).toEqual([
      { id: 'goals', name: 'Strategy and goals' },
      { id: 'market', name: 'Market' },
      { id: 'products', name: 'Products' },
      { id: 'operations', name: 'Operations' },
      { id: 'you', name: 'About you' },
    ]);
    expect(says(page).Fellside).toEqual(['About twelve.', 'About spring.', 'About March.', 'About Maria.', '+ Leeds']);
    // Also of a thing that has nothing else to say, and so isn't listed.
    expect(page.topics.map(({ told }) => told.map(({ value }) => value))).toEqual([
      ['Alder is over', 'the printer is slow'],
      ['Fellside pays late'],
      [],
    ]);
    expect(text(page.topics)).not.toContain('"Printer"');
    expect(thingsIn(page).find(({ name }) => name === 'Maria')!.sentences).toEqual([
      {
        text: 'About sales.',
        memories: [
          { id: await w.idOf('sales'), aboutText: 'maria', relation: 'covers', value: 'sales', when: ANY_TIME, savedBy: 'person' },
        ],
      },
    ]);
    expect(thingsIn(page).find(({ name }) => name === 'Priya')!.sentences[0]!.memories[0]!.savedBy).toBe('agent');
    expect(Object.keys(thingsIn(page).find(({ name }) => name === 'Birch')!.sentences[0]!.memories[0]!)).not.toContain('savedBy');

    await w.learn(['assistant | told_user | the printer works', PROJECT, 'Printer']);
    await w.sorted();
    const ids = await w.forget('Alder is over');
    const after = await w.pages();
    expect(after.topics[0]!.told.map(({ value }) => value)).toEqual(['the printer works', 'the printer is slow']);
    expect(after.forgotten).toMatchObject([{ ids, memory: { value: 'Alder is over' } }]);
  });

  it('a topic whose last line went is named among the empty ones', async () => {
    const w = await agent(FELLSIDE);
    expect((await w.sorted()).emptyTopics.map(({ id }) => id)).not.toContain('customers');
    await w.forgetThing('Fellside');
    const page = await w.pages();
    expect(page.topics).toEqual([]);
    expect(page.emptyTopics).toContainEqual({ id: 'customers', name: CUSTOMER });
  });

  it('what a pass left over is sorted when somebody looks', async () => {
    const w = await agent(FELLSIDE);
    const first = await w.sorted();
    const march = await w.idOf('March');
    const leftOver: ((doc: PagesDoc) => PagesDoc)[] = [
      // Not checked yet, and not written yet.
      (doc) => ({ ...doc, typed: [march] }),
      (doc) => ({ ...doc, things: doc.things.map((thing) => ({ ...thing, sentences: [], unseen: thing.sentences.flatMap(({ ids }) => ids) })) }),
    ];
    for (const change of leftOver) {
      await aMoment();
      await changePagesDoc(w.h.bus, w.alice, DEFAULT_AGENT, (now) => now && change(now));
      expect(await w.pages()).toMatchObject({ sorting: 'working', unsorted: 0 });
      expect(await w.sorted()).toEqual(first);
    }
  });

  it('also a name that nothing says any more, with only memories of someone nobody can name', async () => {
    let isDown = false;
    const w = await agent(
      [
        [`user:${BOB} | plan | a takeover`, PROJECT, 'Harrow takeover'],
        [`user:${BOB} | desk | by the door`, PROJECT, 'Harrow takeover'],
      ],
      {
        ...SHARED,
        authUser: (id) => {
          if (isDown) throw new Error('down');
          return { id, displayName: NAMES[id] };
        },
      },
    );
    await w.sorted();
    isDown = true;
    await w.forget('a takeover');
    expect(await w.pages()).toMatchObject({ sorting: 'working', unsorted: 0, topics: [] });
    expect(await w.sorted()).toMatchObject({ sorting: 'idle', unsorted: 0, topics: [] });
    // Without a name, only what was forgotten is kept there. And that is no work.
    expect((await w.doc())!.things.map(({ name }) => name)).toEqual(['']);
    const passes = w.passes();
    await aMoment();
    expect((await w.pages()).sorting).toBe('idle');
    expect(w.passes()).toBe(passes);
  });

  it('also when only something for search only has lost its heading, which is nothing still to be sorted', async () => {
    const w = await agent([...FELLSIDE, ...HARROW, ['harrow | health | a bad back', 'private', 'Harrow takeover']]);
    await w.sorted();
    const ids = await w.forget('a takeover', 'Priya');
    await w.sweep(...ids);
    expect((await w.doc())!.things.find(({ name }) => name === '')).toMatchObject({ aside: [await w.idOf('a bad back')] });
    w.know('a bad back', { page: CUSTOMER, thing: 'Fellside' });
    const passes = w.passes();
    expect(await w.pages()).toMatchObject({ sorting: 'working', unsorted: 0 });
    expect(says(await w.sorted())).toEqual({ Fellside: ['About March.', 'About Maria.'] });
    expect((await w.doc())!.things).toMatchObject([{ name: 'Fellside', aside: [await w.idOf('a bad back')] }]);
    expect(w.passes()).toBe(passes + 1);
    await aMoment();
    expect((await w.pages()).sorting).toBe('idle');
    expect(w.passes()).toBe(passes + 1);
  });

  it('but not when nobody can name whom that is about', async () => {
    let isDown = false;
    const w = await agent([...FELLSIDE, ...HARROW, [`user:${BOB} | works_on | Harrow, and is ill`, 'private', 'Harrow takeover']], {
      ...SHARED,
      authUser: (id) => {
        if (isDown) throw new Error('down');
        return { id, displayName: NAMES[id] };
      },
    });
    await w.sorted();
    isDown = true;
    await w.sweep(...(await w.forget('a takeover', 'Priya')));
    expect((await w.doc())!.things.map(({ name }) => name).sort()).toEqual(['', 'Fellside']);
    const passes = w.passes();
    for (let look = 0; look < 3; look += 1) {
      expect(await w.pages()).toMatchObject({ sorting: 'idle', unsorted: 0 });
      await aMoment();
    }
    expect(w.passes()).toBe(passes);
    isDown = false;
    await w.sorted();
    expect((await w.doc())!.things.map(({ name }) => name)).toEqual(['Fellside']);
  });

  describe('an answer from before a pass ended says so, once', () => {
    const NEW: Memory[] = [...FELLSIDE, [`user:${BOB} | covers | support`, PERSON, 'Bob']];
    /** While the page is read, the pass gets to its end at the nth of these calls. Names: Bob's only. */
    const endsAt = (w: Awaited<ReturnType<typeof agent>>, hook: string, nth: number, release: () => void): (() => number) => {
      const real = w.h.bus.call.bind(w.h.bus);
      let calls = 0;
      vi.spyOn(w.h.bus, 'call').mockImplementation(async (name, ctx, input) => {
        const isIt = name === hook && (hook !== 'auth:get-user' || (input as { userId: string }).userId === BOB);
        // Not the pass's own.
        if (isIt && ctx.sessionId !== 'memory-pages' && (calls += 1) === nth) {
          const passes = vi.mocked(sortPages).mock.results;
          release();
          await vi.waitFor(() => expect(passes).toHaveLength(1));
          await Promise.allSettled(passes.map(({ value }) => value as Promise<unknown>));
          await aMoment();
        }
        return real(name, ctx, input);
      });
      return () => calls;
    };

    // Each read asks for his name once for what is unsorted, and once for the answer.
    for (const [when, nth] of [['before it looks for work', 1], ['after it', 2]] as const) {
      it(`that was under way, ${when}`, async () => {
        const w = await agent(NEW, { ...SHARED, pages: { restMs: 30 * 60_000 } });
        const release = hold();
        await w.pages();
        const calls = endsAt(w, 'auth:get-user', nth, release);
        expect(await w.pages()).toMatchObject({ sorting: 'working', unsorted: 3, topics: [] });
        expect(calls()).toBe(2);
        const truth = await w.pages();
        expect(truth).toMatchObject({ sorting: 'idle', unsorted: 0, topics: [{ id: 'customers' }, { id: 'people' }] });
        expect(await w.pages()).toEqual(truth);
        expect(w.passes()).toBe(1);
      });
    }

    it('that this read began', async () => {
      const w = await agent(NEW, { ...SHARED, pages: { restMs: 30 * 60_000 } });
      const release = hold();
      endsAt(w, 'auth:get-user', 2, release);
      expect(await w.pages()).toMatchObject({ sorting: 'working', unsorted: 3, topics: [] });
      expect(await w.pages()).toMatchObject({ sorting: 'idle', unsorted: 0 });
    });

    it('that failed', async () => {
      const w = await agent(NEW, {
        ...SHARED,
        anthropic: () => {
          throw new PluginError({ code: 'no-anthropic-credential', plugin: 'llm', message: 'no key' });
        },
      });
      const release = hold();
      await w.pages();
      endsAt(w, 'auth:get-user', 1, release);
      expect(await w.pages()).toMatchObject({ sorting: 'working', unsorted: 3 });
      for (let n = 0; n < 3; n += 1) expect(await w.pages()).toMatchObject({ sorting: 'stopped', unsorted: 3 });
    });

    it('but not when it has all of it', async () => {
      const w = await agent(NEW, { ...SHARED, pages: { restMs: 30 * 60_000 } });
      const release = hold();
      await w.pages();
      endsAt(w, 'memory:facts:scan', 1, release);
      expect(await w.pages()).toMatchObject({ sorting: 'idle', unsorted: 0, topics: [{ id: 'customers' }, { id: 'people' }] });
    });
  });

  it('looking again while the first pass runs asks for no other', async () => {
    const w = await agent(FELLSIDE);
    const release = hold();
    await w.pages();
    await vi.waitFor(() => expect(sortPages).toHaveBeenCalled());
    for (let n = 0; n < 3; n += 1) expect((await w.pages()).sorting).toBe('working');
    release();
    await w.sorted();
    expect(w.passes()).toBe(1);

    const other = await agent(FELLSIDE, SHARED);
    await Promise.all([other.pages(), other.pages(other.bob)]);
    await other.sorted();
    expect(other.passes()).toBe(1);
  });

  it('a name never stands alone', async () => {
    const w = await agent([
      ...FELLSIDE,
      ['harrow | contact | Priya', CUSTOMER, 'Harrow Lane'],
      ['harrow | booked | a table', 'daily', 'Harrow Lane'],
    ]);
    expect(says(await w.sorted())).toHaveProperty('Harrow Lane');
    await w.forget('Priya');
    const page = await w.pages();
    expect(says(page)).toEqual({ Fellside: ['About March.', 'About Maria.'] });
    expect(text(page)).not.toContain('Harrow Lane');
    // It is still a memory.
    expect(page.total).toBe(3);
  });

  it('no key', async () => {
    const w = await agent([...FELLSIDE, LUNCH], {
      anthropic: () => {
        throw new PluginError({ code: 'no-anthropic-credential', plugin: 'llm', message: 'no key' });
      },
    });
    expect(await w.pages()).toMatchObject({ total: 3, unsorted: 3, topics: [], forgotten: [] });
    expect(await w.sorted()).toMatchObject({ sorting: 'stopped', total: 3, unsorted: 3, topics: [] });
  });

  it('without a store for the pages it says so, and nothing else breaks', async () => {
    const h = await makeMemoryHarness();
    harnesses.push(h);
    const { id } = await h.remember({ about: 'fellside', relation: 'renewal', value: 'March' });
    await aMoment();
    const pages = (): Promise<unknown> => h.bus.call('memory:pages', h.ctx(), {});
    expect(await pages()).toMatchObject({ sorting: 'stopped', total: 1, unsorted: 1, topics: [] });
    const out = await h.correct({ ids: [id], value: 'in May' });
    await h.uncorrect(undoOf(out));
    await h.forget({ ids: [id] });
    await h.unforget({ ids: [id] });
    expect(await pages()).toMatchObject({ sorting: 'stopped', total: 1 });
    expect(eventsNamed(h.logs, 'memory_pages_write_failed')).toEqual([]);
  });
});

describe('forgetting on the page', () => {
  it('forget it and it is gone everywhere', async () => {
    const w = await agent(FELLSIDE);
    const first = await w.sorted();
    hold();
    const ids = await w.forget('March');

    const page = await w.pages();
    expect(text(page.topics)).not.toContain('March');
    expect(says(page)).toEqual({ Fellside: ['About Maria.'] });
    expect((await w.h.recall({})).statements.map(({ value }) => value)).toEqual(['Maria']);
    expect((await w.h.recall({ query: 'renewal March' })).statements.map(({ value }) => value)).not.toContain('March');
    const files = [...buildFactsExport(await w.rows(), { userId: ALICE, visibility: 'personal', isOwner: true }).values()].join('\n');
    expect(files).toContain('Maria');
    expect(files).not.toContain('March');
    expect(page.forgotten).toEqual([{ at: ANY_TIME, ids, text: 'About March.' }]);

    await w.h.unforget({ ids });
    expect(await w.pages()).toEqual(first);
  });

  it('an Undo after a pass', async () => {
    const w = await agent(HARROW);
    const first = says(await w.sorted());
    expect(first).toEqual({ 'Harrow takeover': ['About a takeover.', 'About Priya.'] });
    const ids = await w.forget('a takeover');
    w.know('Priya', { page: CUSTOMER, thing: 'Harrow' });
    const gone = [{ at: ANY_TIME, ids, text: 'About a takeover.' }];
    const between = await w.pages();
    // The name says it, so the thing is nowhere until it has another.
    expect(between).toMatchObject({ topics: [], forgotten: gone });
    const after = await w.sorted();
    expect(says(after)).toEqual({ Harrow: ['About Priya.'] });
    expect(after.forgotten).toEqual(gone);

    await w.h.unforget({ ids });
    const back = await w.sorted();
    expect(says(back)).toEqual({ Harrow: ['About Priya.'], 'Harrow takeover': ['About a takeover.'] });
    expect(back.forgotten).toEqual([]);
  });

  it('a thing that the model names in small letters has a capital, and is still found by its name', async () => {
    const LINE: Memory[] = [
      ['support_line | closes | at five', PROJECT, 'support line'],
      ['support_line | owner | Priya', PROJECT, 'support line'],
    ];
    const w = await agent(LINE);
    expect(says(await w.sorted())).toEqual({ 'Support line': ['About at five.', 'About Priya.'] });
    // The model that says where it goes knows no "Support line", so this one gets there by its name.
    await w.learn(['support_line | number | on the wall', PROJECT, 'support line']);
    const all = { 'Support line': ['About at five.', 'About Priya.', 'About on the wall.'] };
    expect(says(await w.sorted())).toEqual(all);

    // A correction and a Forget leave it its name.
    const fixed = await w.h.correct({ ids: [await w.idOf('at five')], value: 'at six' });
    expect(says(await w.pages())).toHaveProperty('Support line');
    await w.h.uncorrect(undoOf(fixed));
    const one = await w.forget('on the wall');
    expect(says(await w.pages())).toEqual({ 'Support line': all['Support line'].slice(0, 2) });
    await w.h.unforget({ ids: one });
    hold();

    // What is new about it goes along, though nothing has sorted it.
    const more = await w.learn(['support_line | moves_to | Leeds', PROJECT, 'support line']);
    const ids = await w.forgetThing('Support line');
    expect(ids).toEqual(expect.arrayContaining(more));
    expect(await w.pages()).toMatchObject({ total: 0, topics: [], forgotten: [{ thing: 'Support line' }] });
    await w.h.unforget({ ids });
    expect(says(await w.pages())).toEqual(all);
  });

  /** All that a thing can have. */
  const ALL_OF_FELLSIDE: Memory[] = [
    ['fellside | role | a prospect', CUSTOMER, 'Fellside', { slot: 'role' }],
    ['fellside | office | Leeds', CUSTOMER, 'Fellside'],
    ['fellside | seats | twelve', CUSTOMER, 'Fellside'],
    ...FELLSIDE,
    ['assistant | told_user | Fellside pays late', CUSTOMER, 'Fellside'],
    ['assistant | drafted | a mail about the renewal', 'daily', 'Fellside'],
    ['maria | handles | the Fellside account', PERSON, 'Maria'],
  ];

  describe('forget all of Fellside', () => {
    it('all of it goes and nothing else, and Undo brings all of it back', async () => {
      const w = await agent(ALL_OF_FELLSIDE);
      await w.sorted();
      // Each closes the one from before.
      await w.learn(['fellside | role | a client', CUSTOMER, 'Fellside', { slot: 'role' }]);
      await w.learn(['fellside | role | a partner', CUSTOMER, 'Fellside', { slot: 'role' }]);
      const first = await w.sorted();
      expect(says(first)).toMatchObject({ Fellside: ['About twelve.', 'About March.', 'About Maria.', 'About a partner.', '+ Leeds'] });
      expect(first.topics[0]!.told).toHaveLength(1);
      hold();

      const ids = await w.forgetThing('Fellside');
      const open = (await w.rows()).filter((row) => row.until === undefined);
      expect(open.map(({ value }) => value)).toEqual(['the Fellside account']);
      const page = await w.pages();
      expect(page.topics.map(({ id }) => id)).toEqual(['people']);
      expect(page.forgotten).toEqual([{ at: ANY_TIME, ids: expect.any(Array) as string[], thing: 'Fellside' }]);
      expect(page.forgotten[0]!.ids.sort()).toEqual([...ids].sort());
      expect(ids).toHaveLength(9);

      await w.h.unforget({ ids });
      expect(await w.pages()).toEqual(first);
    });

    it('also what only another value hid', async () => {
      const w = await agent([
        ['fellside | role | a prospect', CUSTOMER, 'Fellside', { slot: 'role' }],
        ['fellside | role | a client', CUSTOMER, 'Fellside', { slot: 'role', provenance: 'human' }],
        ...FELLSIDE,
      ]);
      const first = await w.sorted();
      // Said again in a chat. It is open, and nobody sees it while a person's own word stands.
      await w.learn(['fellside | role | a prospect', CUSTOMER, 'Fellside', { slot: 'role' }]);
      expect(await w.pages()).toEqual(first);
      hold();
      const ids = await w.forgetThing('Fellside');
      expect(await w.pages()).toMatchObject({ total: 0, unsorted: 0, topics: [], forgotten: [{ thing: 'Fellside' }] });
      expect((await w.h.recall({})).statements).toEqual([]);
      await w.h.unforget({ ids });
      expect(await w.pages()).toEqual(first);
    });

    describe('what is about it and not sorted yet goes with it', () => {
      const BUDGET: Memory = ['fellside | budget | forty thousand', CUSTOMER, 'Fellside'];
      /** Everything is forgotten, as one thing. */
      const GONE = { total: 0, unsorted: 0, topics: [], forgotten: [{ thing: 'Fellside' }] };

      it('before a pass, and it stays gone after it', async () => {
        const w = await agent(FELLSIDE);
        await w.sorted();
        const [budget] = await w.learn(BUDGET);
        const release = hold();
        const first = await w.pages();
        expect(first).toMatchObject({ sorting: 'working', total: 3, unsorted: 1 });
        const ids = await w.forgetThing('Fellside');
        expect(ids).toHaveLength(3);
        expect(ids).toContain(budget);
        expect(await w.pages()).toMatchObject(GONE);
        release();
        expect(await w.sorted()).toMatchObject({ ...GONE, sorting: 'idle' });

        hold();
        await w.h.unforget({ ids });
        expect(await w.pages()).toEqual(first);
      });

      it('during a pass', async () => {
        const w = await agent(FELLSIDE);
        await w.sorted();
        await w.learn(BUDGET);
        let ids: string[] = [];
        w.say = async ({ step }) => {
          if (step === 'check' && ids.length === 0) ids = await w.forgetThing('Fellside');
          return undefined;
        };
        const after = await w.sorted();
        expect(ids).toHaveLength(3);
        expect(after).toMatchObject(GONE);
        await w.h.unforget({ ids });
        expect(says(await w.sorted())).toEqual({ Fellside: ['About March.', 'About Maria.', 'About forty thousand.'] });
      });

      it('when no pass can run', async () => {
        const w = await agent(FELLSIDE);
        await w.sorted();
        await w.learn(BUDGET);
        w.say = () => {
          throw new Error('down');
        };
        expect(await w.sorted()).toMatchObject({ sorting: 'stopped', unsorted: 1 });
        await w.forgetThing('Fellside');
        expect((await w.h.recall({ query: 'fellside budget forty thousand' })).statements).toEqual([]);
        expect(await w.pages()).toMatchObject(GONE);
      });

      it('with what it replaced', async () => {
        const w = await agent([...FELLSIDE, ['fellside | role | a prospect', CUSTOMER, 'Fellside', { slot: 'role' }]]);
        await w.sorted();
        hold();
        await w.learn(['fellside | role | a client', CUSTOMER, 'Fellside', { slot: 'role' }]);
        const ids = await w.forgetThing('Fellside');
        expect(ids).toHaveLength(4);
        expect(await w.pages()).toMatchObject(GONE);
      });

      it('also when one is for search only here, or a name that went left something behind', async () => {
        const w = await agent([...HARROW, ['harrow | health | a bad back', 'private', 'Harrow takeover'], ['harrow | seats | nine', CUSTOMER, 'Harrow takeover']]);
        await w.sorted();
        for (const [value, page] of [['Priya', CUSTOMER], ['nine', CUSTOMER], ['a bad back', 'private']] as const) w.know(value, { page, thing: 'Harrow' });
        const [takeover] = await w.forget('a takeover');
        await w.sorted();
        expect((await w.doc())!.things).toMatchObject([{ name: '' }, { name: 'Harrow', aside: [await w.idOf('a bad back')] }]);
        hold();
        const [budget] = await w.learn(['harrow | budget | forty thousand', CUSTOMER, 'Harrow']);
        const ids = await w.forgetThing('Harrow');
        expect(ids).toContain(budget);
        expect((await w.pages()).total).toBe(0);
        // What was left behind is to be sorted, too, once it is back.
        await w.h.unforget({ ids: [...ids, takeover!] });
        expect((await w.pages()).unsorted).toBe(2);
        expect(await w.forgetThing('Harrow')).toEqual(expect.arrayContaining([budget, takeover]));
        expect((await w.pages()).total).toBe(0);
      });

      it('with what is for search only and still waits for another heading', async () => {
        const w = await agent([
          ['harrow | plan | a takeover', CUSTOMER, 'Harrow takeover'],
          ['harrow | health | a bad back', 'private', 'Harrow takeover'],
          ['harrow | contact | Priya', CUSTOMER, 'Harrow'],
        ]);
        await w.sorted();
        await w.sweep(...(await w.forget('a takeover')));
        expect(Object.fromEntries((await w.doc())!.things.map(({ name, aside }) => [name, aside.length]))).toEqual({ '': 1, Harrow: 0 });
        hold();
        const more = await w.learn(['harrow | budget | forty thousand', CUSTOMER, 'Harrow']);
        expect(await w.forgetThing('Harrow')).toEqual(expect.arrayContaining([...more, await w.idOf('a bad back')]));
        expect((await w.pages()).total).toBe(0);
      });

      it('about any subject whose words are all in its name, also one that only a memory for search has', async () => {
        const w = await agent([
          ['harrow | plan | a takeover', CUSTOMER, 'Harrow deal'],
          ['harrow_deal | signed_by | Priya', CUSTOMER, 'Harrow deal'],
          ['deal | worries | the board', 'private', 'Harrow deal'],
        ]);
        await w.sorted();
        expect((await w.doc())!.things).toMatchObject([{ name: 'Harrow deal', aside: [await w.idOf('the board')] }]);
        hold();
        const more = await w.learn(
          ['harrow | budget | forty thousand', CUSTOMER, 'Harrow deal'],
          ['harrow_deal | due | in June', CUSTOMER, 'Harrow deal'],
          ['deal | closes | in July', CUSTOMER, 'Harrow deal'],
        );
        expect(await w.forgetThing('Harrow deal')).toEqual(expect.arrayContaining(more));
        expect(await w.pages()).toMatchObject({ total: 0, unsorted: 0 });
      });

      // Maria is a contact. One memory about them is Fellside's, and the others are not.
      const RUNS: Memory = ['maria | runs | the Fellside renewal', CUSTOMER, 'Fellside'];
      const MARIA: Memory[] = [
        ['maria | leads | the Quill launch', PROJECT, 'Quill'],
        ['maria | moved_to | the Leeds office', PERSON, 'Maria'],
      ];
      const NOT_FELLSIDE = { Quill: ['About the Quill launch.'], Maria: ['About the Leeds office.'] };

      it.each(['before', 'after'])('but not what else is known about a contact, %s the pass', async (when) => {
        const w = await agent([...FELLSIDE, RUNS]);
        await w.sorted();
        const its = (await w.rows()).map(({ id }) => id);
        const release = hold();
        await w.learn(...MARIA);
        if (when === 'after') {
          release();
          await w.sorted();
        }
        // What is filed here goes, whatever it is about.
        expect((await w.forgetThing('Fellside')).sort()).toEqual(its.sort());
        expect(await w.pages()).toMatchObject({ total: 2, unsorted: when === 'after' ? 0 : 2 });
        release();
        expect(says(await w.sorted())).toEqual(NOT_FELLSIDE);
      });

      it('nor what a first sort of many has not got to', async () => {
        const waiting = ['Alder', 'Birch', 'Quill'].map((name): Memory => [`canopy | builds | the ${name} site`, PROJECT, name]);
        const others = Array.from({ length: 397 }, (_, n): Memory => [`lunch ${n} | booked_for | day ${n}`, 'daily']);
        const w = await agent([...waiting, ...others, ...FELLSIDE, ['canopy | sells | seats to Fellside', CUSTOMER, 'Fellside']]);
        // The first pass is a real one, and the next doesn't start.
        const release = hold();
        vi.mocked(sortPages).mockImplementationOnce(realPass);
        while (w.passes() === 0) {
          await w.pages();
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        expect(await w.pages()).toMatchObject({ sorting: 'working', unsorted: 3 });
        expect(await w.forgetThing('Fellside')).toHaveLength(3);
        expect((await w.pages()).unsorted).toBe(3);
        release();
        expect(Object.keys(says(await w.sorted())).sort()).toEqual(['Alder', 'Birch', 'Quill']);
      });

      it('nor about a subject that only one for search here has, or one that was never right', async () => {
        const w = await agent([...FELLSIDE, ['maria | health | a bad back', 'private', 'Fellside'], ['quill | launch | in May', CUSTOMER, 'Fellside']]);
        await w.sorted();
        expect((await w.doc())!.things).toMatchObject([{ name: 'Fellside', aside: [await w.idOf('a bad back')] }]);
        await w.h.bus.call('memory:facts:supersede', w.alice, { ids: [await w.idOf('in May')], neverTrue: true });
        hold();
        const more = await w.learn(['maria | desk | by the door', PERSON, 'Maria'], ['quill | owner | Priya', PROJECT, 'Quill']);
        const ids = await w.forgetThing('Fellside');
        expect(ids).toHaveLength(3);
        for (const id of more) expect(ids).not.toContain(id);
        expect((await w.pages()).unsorted).toBe(2);
      });

      // What stays: "about | relation | value" that is new, what else there is, and the thing if it isn't Fellside.
      const STAYS: [why: string, others: Memory[], more: string, thing?: string][] = [
        ['its subject is under another thing too', [['fellside | hired | Birch', PROJECT, 'Birch']], 'fellside | budget | forty thousand'],
        ['or was, and can come back', [['fellside | hired | Birch', PROJECT, 'Birch']], 'fellside | budget | forty thousand'],
        ['its subject is for search only under another thing', [...HARROW, ['fellside | health | a bad back', 'private', 'Harrow takeover']], 'fellside | budget | forty thousand'],
        ['its subject is for search only under none', [['fellside | booked | a table', 'daily']], 'fellside | budget | forty thousand'],
        ['another subject', [], 'harrow | budget | forty thousand'],
        ['only one word of its subject is in the name', [['fellside party | planned_for | May', CUSTOMER, 'Fellside']], 'fellside party | costs | ninety'],
        ['its subject has small words only', [['it | needs | a signature', CUSTOMER, 'Fellside']], 'it | costs | ninety'],
        ['nothing in it is about that', [['fellside | rent | ninety', CUSTOMER, 'Fellside office']], 'office | heating | broken', 'Fellside office'],
        ['a person', [[`user:${ALICE} | runs | the renewal`, CUSTOMER, 'User Alice']], `user:${ALICE} | drinks | tea`, 'User Alice'],
        [
          'the agent',
          [
            ['trial | started | in May', PROJECT, 'Assistant trial'],
            ['assistant | told_user | the trial is short', PROJECT, 'Assistant trial'],
          ],
          'assistant | told_user | the printer is slow',
          'Assistant trial',
        ],
      ];
      for (const [why, others, more, thing = 'Fellside'] of STAYS) {
        it(`but not: ${why}`, async () => {
          const w = await agent([...FELLSIDE, ...others]);
          await w.sorted();
          hold();
          if (why.startsWith('or was')) await w.forget('Birch');
          const [id] = await w.learn([more, CUSTOMER, thing]);
          expect(await w.forgetThing(thing)).not.toContain(id);
          expect((await w.pages()).unsorted).toBe(1);
          expect((await w.rows()).find((row) => row.id === id)!.until).toBeUndefined();
        });
      }
    });

    it('a thing that lost a memory for good before, and a pass between', async () => {
      const w = await agent([...FELLSIDE, ['fellside | seats | twelve', CUSTOMER, 'Fellside']]);
      await w.sorted();
      await w.sweep(...(await w.forget('twelve')));
      const { topics } = await w.sorted();
      expect((await w.doc())!.things[0]).toMatchObject({ name: 'Fellside', lost: true });

      const ids = await w.forgetThing('Fellside');
      await w.learn(LUNCH);
      const passes = w.passes();
      const after = await w.sorted();
      expect(w.passes()).toBeGreaterThan(passes);
      expect(after).toMatchObject({ topics: [], forgotten: [{ thing: 'Fellside' }] });
      await w.h.unforget({ ids });
      expect((await w.pages()).topics).toEqual(topics);
    });

    it('one whose name only an erased memory said: its memories are listed one by one', async () => {
      const w = await agent([['harrow | plan | a takeover', CUSTOMER, 'Harrow takeover', { slot: 'plan' }], HARROW[1]!]);
      await w.sorted();
      // Only learned: a name that somebody corrected away goes with the next pass.
      const [merger] = await w.learn(['harrow | plan | a merger', CUSTOMER, 'Harrow takeover', { slot: 'plan' }]);
      await w.sorted();
      const [replaced, priya] = [await w.idOf('a takeover'), await w.idOf('Priya')];
      await w.forgetThing('Harrow takeover');
      hold();
      expect((await w.pages()).forgotten).toMatchObject([{ thing: 'Harrow takeover' }]);
      await w.sweep(replaced);
      const page = await w.pages();
      expect(page.forgotten).toHaveLength(2);
      expect(page.forgotten).toEqual(
        expect.arrayContaining([
          { at: ANY_TIME, ids: [merger], text: 'About a merger.' },
          { at: ANY_TIME, ids: [priya], text: 'About Priya.' },
        ]),
      );
      expect(text(page)).not.toContain('takeover');
    });

    it('is refused when there is no such thing on the page', async () => {
      const w = await agent(FELLSIDE);
      const [{ id }] = thingsIn(await w.sorted()) as [Thing];
      const ask = (thing: unknown): Promise<unknown> => w.h.bus.call('memory:forget-thing', w.alice, { thing });
      for (const bad of ['', ' ', undefined, 7]) {
        await expect(ask(bad)).rejects.toMatchObject({ code: 'invalid-payload', hookName: 'memory:forget-thing' });
      }
      await expect(w.h.bus.call('memory:forget-thing', w.alice, undefined)).rejects.toMatchObject({ code: 'invalid-payload' });
      // Like a memory that isn't in use any more: the page it was read from is old.
      const gone = { code: 'not-in-use', hookName: 'memory:forget-thing' };
      await expect(ask('no such thing')).rejects.toMatchObject(gone);
      expect((await w.pages()).total).toBe(2);
      await ask(id);
      await expect(ask(id)).rejects.toMatchObject(gone);
    });
  });
});

describe('recently forgotten', () => {
  it('never on the page, never in the list', async () => {
    const w = await agent([...FELLSIDE, ['fellside | health | a bad back', 'private', 'Fellside'], ['maria | health | a cold', 'private']]);
    await w.sorted();
    hold();
    const [aside] = await w.forget('a bad back');
    const [loose] = await w.forget('a cold');
    const { saved } = await w.correct('March', 'It renews in May.');
    await w.h.forget({ ids: [saved[0]!.id] });
    // Since the last pass.
    await w.learn(['fellside | seats | twelve', CUSTOMER, 'Fellside']);
    const [unsorted] = await w.forget('twelve');
    const { forgotten } = await w.pages();
    expect(forgotten).toHaveLength(4);
    expect(forgotten).toEqual(
      expect.arrayContaining([aside, loose, saved[0]!.id, unsorted].map((id) => ({ at: ANY_TIME, ids: [id] }))),
    );
  });

  it('nor what was forgotten before anything was sorted', async () => {
    const w = await agent(FELLSIDE);
    hold();
    const ids = await w.forget('March');
    expect((await w.pages()).forgotten).toEqual([{ at: ANY_TIME, ids }]);
  });

  /** One sentence on both. */
  const together = ({ step }: Asked): string | undefined =>
    step === 'write' ? text({ sentences: [{ text: 'Maria handles the renewal in spring.', notes: [1, 2] }], left: [], over: false }) : undefined;

  it('after 30 days it is out of the list, erased or not', async () => {
    today(0);
    const w = await agent([...FELLSIDE, ['quill | launch | soon', PROJECT, 'Quill']]);
    w.say = (asked) => (asked.things[0] === 'Fellside' ? together(asked) : undefined);
    expect(says(await w.sorted())).toMatchObject({ Fellside: ['Maria handles the renewal in spring.'] });
    hold();
    await w.forget('March');
    await w.forgetThing('Quill');
    // Its last day.
    today(29.9);
    expect((await w.pages()).forgotten).toHaveLength(2);
    // The sweep takes them from here on.
    today(30);
    expect((await w.pages()).forgotten).toEqual([]);

    today(31);
    const [b] = await w.forget('Maria');
    const { forgotten } = await w.pages();
    expect(await w.rows()).toHaveLength(3);
    expect(forgotten).toEqual([
      { at: new Date().toISOString(), ids: [b], memory: { id: b, aboutText: 'fellside', relation: 'contact', value: 'Maria', when: ANY_TIME } },
    ]);
  });

  it('a sentence on two that went on two days is there once, with the later day', async () => {
    today(0);
    const w = await agent(FELLSIDE);
    w.say = together;
    await w.sorted();
    hold();
    const [a] = await w.forget('March');
    // The other one still stands, so there is no sentence to list.
    expect((await w.pages()).forgotten).toMatchObject([{ ids: [a], memory: { value: 'March' } }]);
    today(2);
    const [b] = await w.forget('Maria');
    const { forgotten } = await w.pages();
    expect(forgotten).toEqual([{ at: new Date().toISOString(), ids: [a, b], text: 'Maria handles the renewal in spring.' }]);
  });

  it('nor a sentence with one that was never right', async () => {
    const w = await agent(FELLSIDE);
    w.say = together;
    await w.sorted();
    hold();
    await w.h.bus.call('memory:facts:supersede', w.alice, { ids: [await w.idOf('March')], neverTrue: true });
    const ids = await w.forget('Maria');
    expect((await w.pages()).forgotten).toMatchObject([{ ids, memory: { value: 'Maria' } }]);
    expect(text((await w.pages()).forgotten)).not.toMatch(/March|spring/);
  });

  it('nor a sentence with one that says what was forgotten longer ago', async () => {
    today(0);
    const w = await agent(FELLSIDE);
    w.say = together;
    await w.sorted();
    hold();
    await w.correct('Maria', 'Priya runs it.');
    today(1);
    // Somebody says it again, and that is forgotten: with it the replaced one goes for good.
    await w.learn(['fellside | contact | Maria', CUSTOMER, 'Fellside']);
    today(2);
    await w.forget('Maria');
    today(33);
    const ids = await w.forget('March');
    const { forgotten } = await w.pages();
    expect(forgotten).toMatchObject([{ ids, memory: { value: 'March' } }]);
    expect(text(forgotten)).not.toMatch(/Maria/);
  });

  it('newest first, and a hundred at most', async () => {
    today(0);
    const many = Array.from({ length: 103 }, (_, n): Memory => [`shop ${n} | note | point ${n}`, 'daily']);
    const w = await agent(many);
    hold();
    const ids: string[] = [];
    for (let n = 0; n < many.length; n += 1) {
      today(n / 10);
      ids.push(...(await w.forget(`point ${n}`)));
    }
    const { forgotten } = await w.pages();
    expect(forgotten.map((one) => one.ids)).toEqual(ids.reverse().slice(0, 100).map((id) => [id]));
  });

  it('newest first, whatever it is', async () => {
    today(0);
    const w = await agent([...FELLSIDE, ['quill | launch | soon', PROJECT, 'Quill']]);
    await w.sorted();
    hold();
    const [seats] = await w.learn(['fellside | seats | twelve', CUSTOMER, 'Fellside']);
    const thing = await w.forgetThing('Quill');
    today(1);
    const sentence = await w.forget('March');
    today(2);
    await w.h.forget({ ids: [seats!] });
    expect((await w.pages()).forgotten.map(({ ids }) => ids)).toEqual([[seats], sentence, thing]);
  });

  it('two that say the same are there once, and the Undo of that one brings back both', async () => {
    const w = await agent([
      ['fellside | role | a client', CUSTOMER, 'Fellside', { slot: 'role' }],
      ['fellside | role | a client (since May)', CUSTOMER, 'Fellside', { slot: 'role' }],
      ...FELLSIDE,
    ]);
    // Shown as they are: no sentence says which memories go together.
    w.say = ({ step }) => (step === 'write' ? 'no' : undefined);
    const first = await w.sorted();
    hold();
    await w.h.forget({ ids: [await w.idOf('a client (since May)')] });
    // The first one opened again, and went too.
    const { forgotten } = await w.pages();
    expect(forgotten).toHaveLength(1);
    expect(forgotten[0]!.memory).toMatchObject({ value: 'a client (since May)' });
    await w.h.unforget({ ids: forgotten[0]!.ids });
    expect(await w.pages()).toEqual(first);
  });

  it('of the same thing forgotten twice, only the last time', async () => {
    today(0);
    const w = await agent(FELLSIDE);
    w.say = ({ step }) => (step === 'write' ? 'no' : undefined);
    await w.sorted();
    await w.forget('March');
    today(3);
    await w.learn(['fellside | renewal | March', CUSTOMER, 'Fellside']);
    await w.sorted();
    hold();
    const ids = await w.forget('March');
    expect((await w.pages()).forgotten).toMatchObject([{ ids, at: new Date().toISOString(), memory: { value: 'March' } }]);
  });

  describe('one Forget of a corrected memory is one line, the old value none', () => {
    const HOME: Memory = [`user:${ALICE} | lives_in | Boston`, PERSON, 'Alice', { slot: 'lives_in' }];
    const JOB: Memory = [`user:${ALICE} | job | a nurse`, PERSON, 'Alice'];
    const DENVER = expect.objectContaining({ value: 'Denver' }) as unknown;

    it.each([
      ['as a sentence', { text: 'Denver' }, undefined],
      ['as a memory', { memory: DENVER }, 'no'],
    ])('%s, and Undo days later gives back what was there', async (_how, line, answer) => {
      today(0);
      const w = await agent([HOME, JOB]);
      // No sentence: then the page shows the memories as they are.
      w.say = ({ step }) => (step === 'write' ? answer : undefined);
      w.know('Denver', { page: PERSON, thing: 'Alice' });
      await w.sorted();
      today(1);
      const [denver] = (await w.correct('Boston', 'Denver')).saved;
      today(2);
      const first = await w.sorted();
      expect(text(first)).not.toContain('Boston');
      const rows = await w.rows();
      hold();

      today(3);
      await w.h.forget({ ids: [denver!.id], correctedToo: true });
      expect((await w.pages()).forgotten).toEqual([{ at: new Date().toISOString(), ids: [denver!.id], ...line }]);
      expect(await w.pages()).toMatchObject({ total: 1 });
      today(20);
      const { forgotten } = await w.pages();
      expect(forgotten).toHaveLength(1);
      expect(await w.h.unforget({ ids: forgotten[0]!.ids })).toEqual({ restored: [denver!.id] });
      expect(await w.pages()).toEqual(first);
      expect(await w.rows()).toEqual(rows);
    });

    it('also when nothing was checked or written yet, and during a pass', async () => {
      const w = await agent([HOME, JOB]);
      const release = hold();
      const [denver] = (await w.correct('Boston', 'Denver')).saved;
      await aMoment();
      await w.h.forget({ ids: [denver!.id], correctedToo: true });
      expect((await w.pages()).forgotten).toEqual([{ at: ANY_TIME, ids: [denver!.id] }]);
      release();
      w.know('Denver', { page: PERSON, thing: 'Alice' });
      const page = await w.sorted();
      expect(says(page)).toEqual({ Alice: ['About a nurse.'] });
      expect(page.forgotten).toEqual([{ at: ANY_TIME, ids: [denver!.id] }]);
      expect(text([page, await w.doc()])).not.toContain('Boston');
    });

    it('nor when the old value went with something that a chat had learned beside it', async () => {
      today(0);
      const w = await agent([HOME, JOB]);
      w.know('Denver', { page: PERSON, thing: 'Alice' });
      await w.sorted();
      hold();
      today(1);
      const [denver] = (await w.correct('Boston', 'Denver')).saved;
      today(2);
      await w.learn([`user:${ALICE} | lives_in | Miami`, PERSON, 'Alice', { slot: 'lives_in' }]);
      today(3);
      await w.h.forget({ ids: [denver!.id], correctedToo: true });
      today(4);
      const [miami] = await w.forget('Miami');

      const { forgotten } = await w.pages();
      expect(forgotten.map(({ ids }) => ids)).toEqual([[miami], [denver!.id]]);
      await w.h.unforget({ ids: [miami!] });
      expect(await open(w)).toEqual(['Miami', 'a nurse']);
      expect((await w.pages()).forgotten.map(({ ids }) => ids)).toEqual([[denver!.id]]);
    });

    it('corrected there and back again: the line is what was in use', async () => {
      const w = await agent([HOME, JOB]);
      hold();
      await w.correct('Boston', 'Denver');
      const [boston] = (await w.correct('Denver', 'Boston')).saved;
      await aMoment();
      await w.h.forget({ ids: [boston!.id], correctedToo: true });
      expect(await open(w)).toEqual(['a nurse']);
      const { forgotten } = await w.pages();
      expect(forgotten).toEqual([{ at: ANY_TIME, ids: expect.arrayContaining([boston!.id]) as unknown }]);
      await w.h.unforget({ ids: forgotten[0]!.ids });
      expect(await open(w)).toEqual(['Boston', 'a nurse']);
      expect((await w.pages()).forgotten).toEqual([]);
    });

    it('beside a value that was taken back a moment before', async () => {
      today(0);
      const w = await agent([HOME, JOB]);
      w.know('Denver', { page: PERSON, thing: 'Alice' });
      await w.sorted();
      hold();
      // The clock stands still: all of this is one moment.
      await w.h.uncorrect(undoOf(await w.correct('Boston', 'Denver')));
      const ids = await w.forget('Boston');
      expect((await w.pages()).forgotten).toEqual([{ at: ANY_TIME, ids, text: 'About Boston.' }]);
    });
  });

  describe('its words stay when its thing loses its name', () => {
    it('with a pass', async () => {
      const w = await agent(HARROW);
      await w.sorted();
      const ids = await w.forget('a takeover');
      w.know('Priya', { page: CUSTOMER, thing: 'Harrow' });
      const page = await w.sorted();
      expect(says(page)).toEqual({ Harrow: ['About Priya.'] });
      expect(page.forgotten).toEqual([{ at: ANY_TIME, ids, text: 'About a takeover.' }]);
    });

    it('with a sweep', async () => {
      today(0);
      const w = await agent([...HARROW, ['harrow | health | a bad back', 'private', 'Harrow takeover']]);
      await w.sorted();
      hold();
      const [a] = await w.forget('a takeover');
      today(30);
      const [b] = await w.forget('Priya');
      const [hidden] = await w.forget('a bad back');
      today(31);
      const rest = [
        { at: ANY_TIME, ids: [b], text: 'About Priya.' },
        { at: ANY_TIME, ids: [hidden] },
      ];
      const list = async (): Promise<unknown> => {
        const page = await w.pages();
        expect(text(page)).not.toMatch(/takeover|bad back/);
        return page.forgotten;
      };
      const inAnyOrder = expect.arrayContaining(rest) as unknown;
      expect(await list()).toEqual(inAnyOrder);
      await w.sweep(a!);
      expect(await list()).toEqual(inAnyOrder);
      expect(await list()).toHaveLength(2);
      expect(text(await w.doc())).not.toContain('takeover');
    });
  });
});

describe('correcting on the page', () => {
  it('a sentence on as many memories as it can stand on is corrected like any other, and Undo brings it back', async () => {
    const values = Array.from({ length: MEMORIES_IN_A_SENTENCE_MAX }, (_, n) => `clause ${n + 1}`);
    const w = await agent(values.map((value, n): Memory => [`fellside | clause_${n + 1} | ${value}`, CUSTOMER, 'Fellside']));
    // As many as the writer is ever shown of one thing.
    w.say = ({ step }) =>
      step === 'write' ? JSON.stringify({ sentences: [{ text: 'The contract is long.', notes: values.map((_, n) => n + 1) }], left: [] }) : undefined;
    const before = await w.sorted();
    expect(says(before)).toEqual({ Fellside: ['The contract is long.'] });
    const { memories } = thingsIn(before)[0]!.sentences[0]!;
    expect(memories).toHaveLength(values.length);

    const out = await w.h.correct({ ids: memories.map(({ id }) => id), value: 'It is short.' });
    expect(new Set(await open(w))).toEqual(new Set(['It is short.']));
    expect(await w.h.uncorrect(undoOf(out))).toEqual({ undone: true });
    expect(await open(w)).toEqual([...values].sort());
  });

  it('a correction shows at once, and its Undo leaves nothing', async () => {
    const w = await agent([...FELLSIDE, ['fellside | seats | twelve', CUSTOMER, 'Fellside']]);
    const first = await w.sorted();
    hold();
    const out = await w.correct('Maria', 'Priya runs it.');
    const page = await w.pages();
    expect(says(page)).toEqual({ Fellside: ['About March.', 'Priya runs it.', 'About twelve.'] });
    // Somebody waits for its check.
    expect(page).toMatchObject({ sorting: 'working', total: 3, unsorted: 0, forgotten: [] });
    await w.h.uncorrect(undoOf(out));
    expect(await w.pages()).toEqual({ ...first, sorting: 'working' });
  });

  it('also before anything was sorted', async () => {
    const w = await agent(FELLSIDE);
    hold();
    const first = await w.pages();
    expect(first).toMatchObject({ topics: [], total: 2, unsorted: 2, forgotten: [] });
    const out = await w.correct('Maria', 'Priya runs it.');
    expect(await w.pages()).toEqual(first);
    await w.h.uncorrect(undoOf(out));
    expect(await w.pages()).toEqual(first);
  });

  describe('a heading that says what was corrected away', () => {
    const JOB: Memory[] = [
      [`user:${ALICE} | works_at | Pellworth Labs`, 'About you', 'Pellworth Labs', { slot: 'works_at' }],
      [`user:${ALICE} | commute | by bike`, 'About you', 'Pellworth Labs'],
    ];
    const NEW_JOB = 'You work at Brindle and Moss.';
    const names = (page: MemoryPagesOutput): string[] => thingsIn(page).map(({ name }) => name);
    const atWork = async (): Promise<Awaited<ReturnType<typeof agent>>> => {
      const w = await agent(JOB);
      await w.sorted();
      w.know(NEW_JOB, { page: 'About you', thing: 'Brindle and Moss' });
      w.know('by bike', { page: 'About you', thing: 'Getting around' });
      return w;
    };

    it('is there until the pass after it ends, with the line in its place, and then a new one is', async () => {
      const w = await atWork();
      const release = hold();
      const out = await w.correct('Pellworth Labs', NEW_JOB);
      const meanwhile = await w.pages();
      expect(meanwhile).toMatchObject({ sorting: 'working', unsorted: 0 });
      expect(says(meanwhile)).toEqual({ 'Pellworth Labs': [NEW_JOB, 'About by bike.'] });
      release();
      const after = await w.sorted();
      expect(names(after)).toEqual(['Brindle and Moss', 'Getting around']);
      expect(text(after)).not.toContain('Pellworth');
      // And with Undo the old one is back, under its own name.
      await w.h.uncorrect(undoOf(out));
      expect(text(await w.pages())).not.toContain('Brindle');
      expect(names(await w.sorted())).toEqual(['Getting around', 'Pellworth Labs']);
    });

    it('goes when somebody looks, also one from before the update, and a look after that starts nothing', async () => {
      const w = await atWork();
      await w.correct('Pellworth Labs', NEW_JOB);
      await w.sorted();
      const ids = (await w.rows()).map(({ id }) => id);
      await changePagesDoc(w.h.bus, w.alice, DEFAULT_AGENT, (now) => now && { ...now, things: [{ ...now.things[0]!, name: 'Pellworth Labs', sentences: [], left: ids }] });
      const passes = w.passes();
      expect(await w.pages()).toMatchObject({ sorting: 'working', unsorted: 0, topics: [{ things: [{ name: 'Pellworth Labs' }] }] });
      expect(names(await w.sorted())).toEqual(['Brindle and Moss', 'Getting around']);
      expect(w.passes()).toBe(passes + 1);
      await aMoment();
      expect((await w.pages()).sorting).toBe('idle');
      expect(w.passes()).toBe(passes + 1);
    });

    it('stays while nobody can name whom it is about, and starts no pass', async () => {
      let isDown = false;
      const w = await agent([[`user:${BOB} | works_at | Pellworth Labs`, PERSON, 'Pellworth Labs', { slot: 'works_at' }]], {
        ...SHARED,
        authUser: (id) => {
          if (isDown) throw new Error('down');
          return { id, displayName: NAMES[id] };
        },
      });
      await w.sorted();
      const said = 'Brindle and Moss';
      w.know(said, { page: PERSON, thing: 'Bob' });
      isDown = true;
      await w.correct('Pellworth Labs', said);
      expect(says(await w.sorted())).toEqual({ 'Pellworth Labs': [said] });
      const passes = w.passes();
      await aMoment();
      expect(await w.pages()).toMatchObject({ sorting: 'idle' });
      expect(w.passes()).toBe(passes);
      isDown = false;
      expect(says(await w.sorted())).toEqual({ Bob: [`About ${said}.`] });
    });

    describe('and what is private there', () => {
      /** Bob's line and somebody's illness under one heading, and nobody can name Bob any more. */
      const withBob = async (whose: string, ...more: Memory[]) => {
        let hasLeft = false;
        const w = await agent(
          [...more, [`user:${BOB} | covers | the account`, CUSTOMER, 'Harrow takeover'], [`user:${whose} | health | ill`, 'private', 'Harrow takeover']],
          {
            ...SHARED,
            authUser: (id) => {
              if (id === BOB && hasLeft) throw new Error('no such account');
              return { id, displayName: NAMES[id] };
            },
          },
        );
        await w.sorted();
        hasLeft = true;
        const waits = async (): Promise<boolean> => {
          const ill = await w.idOf('ill');
          return (await w.doc())!.things.some(({ name, aside }) => name === '' && aside.includes(ill));
        };
        return { w, waits };
      };

      it('waits with a line that no pass can file, and a page that is open starts none', async () => {
        const { w, waits } = await withBob(ALICE, ['harrow | plan | a takeover', CUSTOMER, 'Harrow takeover']);
        await w.forget('a takeover');
        await w.sorted();
        expect(await waits()).toBe(true);
        const [passes, calls] = [w.passes(), w.h.anthropicCalls.length];
        await aMoment();
        expect(await w.pages()).toMatchObject({ sorting: 'idle' });
        expect([w.passes(), w.h.anthropicCalls.length]).toEqual([passes, calls]);
      });

      it('goes to the heading of that line when somebody looks, without a name and without a call', async () => {
        const { w, waits } = await withBob(BOB);
        const ill = await w.idOf('ill');
        // As when a pass has stopped right before that, or was one from before the update.
        await changePagesDoc(w.h.bus, w.alice, DEFAULT_AGENT, (now) => {
          const [thing] = now!.things;
          const line = thing!.sentences.flatMap(({ ids }) => ids);
          const parted = { ...thing!, id: 'parted', name: '', sentences: [], left: [], unseen: [], aside: [ill], moved: line };
          return { ...now!, things: [{ ...thing!, aside: [] }, parted] };
        });
        const [passes, calls] = [w.passes(), w.h.anthropicCalls.length];
        expect(await w.pages()).toMatchObject({ sorting: 'working' });
        await w.sorted();
        expect(await waits()).toBe(false);
        expect((await w.doc())!.things).toMatchObject([{ name: 'Harrow takeover', aside: [ill] }]);
        await aMoment();
        expect(await w.pages()).toMatchObject({ sorting: 'idle' });
        expect([w.passes(), w.h.anthropicCalls.length]).toEqual([passes + 1, calls]);
      });
    });

    it('is what the others see too, until then', async () => {
      const w = await agent(HARROW, SHARED);
      await w.sorted();
      w.know('It is a merger.', { page: CUSTOMER, thing: 'Harrow merger' });
      w.know('Priya', { page: CUSTOMER, thing: 'Harrow merger' });
      const release = hold();
      await w.correct('a takeover', 'It is a merger.');
      // Without the line that waits for its check.
      expect(says(await w.pages(w.bob))).toEqual({ 'Harrow takeover': ['About Priya.'] });
      release();
      expect(says(await w.sorted(w.bob))).toEqual({ 'Harrow merger': ['About Priya.', 'About It is a merger..'] });
      expect(text(await w.pages(w.bob))).not.toContain('takeover');
    });
  });

  it('and when the agent has just been shared', async () => {
    const w = await agent(FELLSIDE, { ...SHARED, agent: { members: new Set([ALICE, BOB]) } });
    await w.sorted();
    hold();
    w.h.setShared(true);
    const first = await w.pages();
    await w.h.uncorrect(undoOf(await w.correct('Maria', 'Priya runs it.')));
    expect(await w.pages()).toEqual(first);
  });

  for (const isShared of [false, true]) {
    it(`what was taken back stays that when the agent is ${isShared ? 'no longer shared' : 'shared'}`, async () => {
      const w = await agent(
        [...FELLSIDE, ['fellside | role | a client', CUSTOMER, 'Fellside', { slot: 'role' }]],
        { ...SHARED, agent: { shared: isShared, members: new Set([ALICE, BOB]) } },
      );
      const takeBack = async (value: string, said: string): Promise<void> => {
        w.know(said, { page: CUSTOMER, thing: 'Fellside' });
        await w.h.uncorrect(undoOf(await w.correct(value, said)));
      };
      await w.sorted();
      await takeBack('a client', 'a partner');
      await w.sorted();
      expect((await w.pages()).forgotten).toEqual([]);

      const release = hold();
      w.h.setShared(!isShared);
      expect(await w.pages()).toMatchObject({ shared: !isShared, topics: [], unsorted: 3, forgotten: [] });
      // Now there is a document for the new readers, and no pass has made it.
      await takeBack('March', 'in May');
      expect(await w.pages()).toMatchObject({ topics: [], unsorted: 3, forgotten: [] });
      release();
      expect(await w.sorted()).toMatchObject({ sorting: 'idle', total: 3, unsorted: 0, forgotten: [] });
    });

    it(`a pass keeps it too, when the agent is ${isShared ? 'no longer shared' : 'shared'}`, async () => {
      const w = await agent([...HARROW, ['quill | launch | soon', PROJECT, 'Quill']], {
        ...SHARED,
        agent: { shared: isShared, members: new Set([ALICE, BOB]) },
      });
      await w.sorted();
      const quill = await w.forgetThing('Quill');
      w.know('Sam', { page: CUSTOMER, thing: 'Harrow takeover' });
      const out = await w.correct('Priya', 'Sam');
      await w.h.uncorrect(undoOf(out));
      await w.sorted();
      const ids = await w.forget('a takeover');
      w.know('Priya', { page: CUSTOMER, thing: 'Harrow' });
      w.h.setShared(!isShared);
      // Nothing else of the old document: what was forgotten has no words for the new readers.
      expect((await w.sorted()).forgotten).toEqual([{ at: ANY_TIME, ids }, { at: ANY_TIME, ids: quill }]);
      expect(await w.doc()).toMatchObject({ undone: [out.saved[0]!.id], forgotten: [], things: [{ name: 'Harrow' }] });
      expect(text(await w.doc())).not.toMatch(/takeover|Quill/);
    });
  }

  it('a correction is sorted at once, and any other change when it has been quiet for a while', async () => {
    const w = await agent(FELLSIDE, { pages: { quietMs: 5 * 60_000 } });
    await w.sorted();
    const passes = w.passes();
    w.know('Priya runs it.', { page: CUSTOMER, thing: 'Fellside' });
    await w.correct('Maria', 'Priya runs it.');
    await vi.waitFor(() => expect(w.passes()).toBe(passes + 1), { timeout: 20_000 });
    expect((await w.doc())!.typed).toEqual([]);

    const quiet = await agent([], { pages: { quietMs: 5 } });
    quiet.know('March', { page: CUSTOMER, thing: 'Fellside' });
    await quiet.h.remember({ about: 'fellside', relation: 'renewal', value: 'March' });
    await vi.waitFor(() => expect(quiet.passes()).toBe(1), { timeout: 20_000 });
    expect(says(await quiet.pages())).toEqual({ Fellside: ['About March.'] });
  });

  it('typed, and not checked yet', async () => {
    const w = await agent(FELLSIDE, SHARED);
    await w.sorted();
    const release = hold();
    w.know('It renews in May.', { page: CUSTOMER, thing: 'Fellside' });
    await w.correct('March', 'It renews in May.');
    expect(says(await w.pages())).toEqual({ Fellside: ['It renews in May.', 'About Maria.'] });
    const bobs = await w.pages(w.bob);
    expect(says(bobs)).toEqual({ Fellside: ['About Maria.'] });
    expect(text(bobs)).not.toMatch(/May|March/);
    expect(bobs).toMatchObject({ sorting: 'working', total: 2, unsorted: 0 });
    release();
    await w.sorted(w.bob);
    expect(says(await w.pages(w.bob))).toEqual({ Fellside: ['It renews in May.', 'About Maria.'] });
  });

  it('nor does one that nobody has checked give a thing its name, for those who only read', async () => {
    const w = await agent([...HARROW, ['harrow | seats | twelve', CUSTOMER, 'Harrow takeover']], SHARED);
    await w.sorted();
    // Now every word of the name has to be in a memory that shows.
    await w.forget('twelve');
    hold();
    await w.correct('a takeover', 'The takeover is off.');
    expect(says(await w.pages())).toEqual({ 'Harrow takeover': ['The takeover is off.', 'About Priya.'] });
    expect(text(await w.pages(w.bob))).not.toContain('takeover');
  });

  it('only what was really taken back is remembered as such', async () => {
    const w = await agent([...FELLSIDE, ['fellside | seats | twelve', CUSTOMER, 'Fellside']]);
    await w.sorted();
    hold();
    const out = await w.correct('March', 'It renews in May.');
    const [maria, twelve] = [await w.idOf('Maria'), await w.idOf('twelve')];
    // In use, but no correction made it: the store leaves it alone.
    await w.h.forget({ ids: [maria] });
    await w.h.uncorrect({ saved: [...undoOf(out).saved, { id: maria, replaced: [twelve] }] });
    expect((await w.doc())!.undone).toEqual([out.saved[0]!.id]);
  });

  it('what was taken back is remembered, also when a later one fails', async () => {
    const w = await agent(FELLSIDE);
    await w.sorted();
    hold();
    const [one, two] = [await w.correct('March', 'It renews in May.'), await w.correct('Maria', 'Priya runs it.')];
    const real = w.h.bus.call.bind(w.h.bus);
    vi.spyOn(w.h.bus, 'call').mockImplementation(async (hook, ctx, input) => {
      if (hook === 'memory:facts:revert' && (input as { id: string }).id === two.saved[0]!.id) throw new Error('down');
      return real(hook, ctx, input);
    });
    await expect(w.h.uncorrect({ saved: [...undoOf(one).saved, ...undoOf(two).saved] })).rejects.toThrow('down');
    expect(await w.pages()).toMatchObject({ forgotten: [], topics: [{ things: [{ name: 'Fellside' }] }] });
    expect((await w.doc())!.undone).toEqual([one.saved[0]!.id]);
  });

  it('one that comes back after it was taken back gets a place again, a copy too', async () => {
    today(0);
    const w = await agent(FELLSIDE);
    await w.sorted();
    today(1);
    // Two that say the same.
    const out = await w.correct('Maria', 'Priya');
    const [copy] = await w.learn(['fellside | contact | Priya', CUSTOMER, 'Fellside']);
    await w.sorted();
    today(2);
    await w.h.uncorrect(undoOf(out));
    await w.h.forget({ ids: [copy!] });
    expect((await w.doc())!.undone).toEqual([out.saved[0]!.id]);
    await w.h.unforget({ ids: [copy!] });
    expect((await w.doc())!.undone).toEqual([]);
    expect(await w.sorted()).toMatchObject({ sorting: 'idle', unsorted: 0 });
  });
});

// It asks after a Forget in the chat. The page is another way to the same memory.
describe.each(['changed', 'never-right'] as const)('a memory that the agent corrected in a chat, %s', (reason) => {
  const SEATS: Memory = ['fellside | seats | twelve', CUSTOMER, 'Fellside'];

  it('is in the place of the old one at once, for those who may change it, and never as a sentence', async () => {
    const w = await agent([...FELLSIDE, SEATS], SHARED);
    await w.sorted();
    w.know('Priya', { page: CUSTOMER, thing: 'Fellside' });
    await fixInChat(w.h, 'Maria', 'Priya', reason);
    const release = hold();
    const page = await w.pages();
    expect(says(page)).toEqual({ Fellside: ['About March.', 'About twelve.', '+ Priya'] });
    expect(page).toMatchObject({ total: 3, unsorted: 0, forgotten: [] });
    const bobs = await w.pages(w.bob);
    expect(says(bobs)).toEqual({ Fellside: ['About March.', 'About twelve.'] });
    expect(text(bobs)).not.toMatch(/Priya|Maria/);
    release();
    await w.sorted();
    expect(says(await w.pages(w.bob)).Fellside).toContain('About Priya.');
  });

  it('is for search only when the old one was, and nobody asks about it', async () => {
    const w = await agent([...FELLSIDE, ['fellside | contact_health | ill', 'private', 'Fellside']]);
    await w.sorted();
    await fixInChat(w.h, 'ill', 'off sick', reason);
    const calls = w.h.anthropicCalls.length;
    expect(text((await w.sorted()).topics)).not.toContain('off sick');
    expect(w.h.anthropicCalls).toHaveLength(calls);
    expect((await w.doc())!.things[0]!.aside).toContain(await w.idOf('off sick'));
  });

  it('starts no pass: that comes when somebody looks', async () => {
    const w = await agent(FELLSIDE);
    await w.sorted();
    w.know('Priya', { page: CUSTOMER, thing: 'Fellside' });
    const [passes, calls] = [w.passes(), w.h.anthropicCalls.length];
    vi.mocked(sortPages).mockClear();
    await fixInChat(w.h, 'Maria', 'Priya', reason);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sortPages).not.toHaveBeenCalled();
    expect([w.passes(), w.h.anthropicCalls.length]).toEqual([passes, calls]);
    expect(await w.pages()).toMatchObject({ sorting: 'working' });
    expect(says(await w.sorted())).toEqual({ Fellside: ['About March.', 'About Priya.'] });
  });

  it('and its Undo: before a pass the page is as it was, with every memory in its place', async () => {
    const w = await agent([...HARROW, ['harrow | health | ill', 'private', 'Harrow takeover']]);
    const first = await w.sorted();
    const { undone, ...before } = (await w.doc())!;
    const out = await fixInChat(w.h, 'a takeover', 'a merger', reason);
    expect(await w.h.uncorrect(out)).toEqual({ undone: true });
    expect(await w.doc()).toEqual({ ...before, undone: [...undone, out.saved[0]!.id] });
    expect(await w.pages()).toEqual(first);
  });

  it('and its Undo after a pass: the page and every place are as after one in the dialog', async () => {
    const after = async (fix: (w: Awaited<ReturnType<typeof agent>>) => Promise<MemoryUncorrectInput>): Promise<unknown[]> => {
      const w = await agent([...HARROW, ['harrow | health | ill', 'private', 'Harrow takeover']]);
      await w.sorted();
      for (const value of ['a merger', 'Priya']) w.know(value, { page: CUSTOMER, thing: 'Harrow' });
      w.know('ill', { page: 'private', thing: 'Harrow' });
      const out = await fix(w);
      const fixed = says(await w.sorted());
      expect(await w.h.uncorrect(out)).toEqual({ undone: true });
      const page = await w.sorted();
      const values = new Map((await w.rows()).map(({ id, value }) => [id, value]));
      const places = (await w.doc())!.things.map(({ name, sentences, left, unseen, told, aside }) => [
        name,
        ...[sentences.flatMap(({ ids }) => ids), left, unseen, told, aside].map((ids) => ids.map((id) => values.get(id))),
      ]);
      return [fixed, says(page), page.forgotten, places, await open(w)];
    };
    const byAgent = await after((w) => fixInChat(w.h, 'a takeover', 'a merger', reason));
    expect(byAgent).toEqual(await after(async (w) => undoOf(await w.correct('a takeover', 'a merger'))));
    expect(byAgent.at(-1)).toEqual(['Priya', 'a takeover', 'ill']);
  });

  it('goes where the old one is also when a pass was just finding a place for that: "Forget all of" misses nothing private', async () => {
    const w = await agent([HARROW[0]!, ['harrow | health | ill', 'private', 'Harrow takeover']]);
    for (const value of ['a merger', 'no deal']) w.know(value, { page: CUSTOMER, thing: 'Harrow' });
    let isFixed = false;
    w.say = async ({ step, things }) => {
      if (step === 'group' && !isFixed) {
        isFixed = true;
        await fixInChat(w.h, 'a takeover', 'a merger', reason);
        await fixInChat(w.h, 'a merger', 'no deal', reason);
      }
      // It is about what there is: first the old one, and then the new one.
      return step === 'aside' ? JSON.stringify({ notes: [{ n: 1, thing: things.length - 1 }] }) : undefined;
    };
    expect(says(await w.sorted())).toEqual({ Harrow: ['About no deal.'] });
    const ids = await w.forgetThing('Harrow');
    expect(await open(w)).toEqual([]);
    expect(ids).toContain(await w.idOf('ill'));
  });

  it.each(['the document can’t be saved', 'the memories can’t be read then'])('stands when %s', async (what) => {
    const w = await agent(FELLSIDE);
    await w.sorted();
    const { bus } = w.h;
    const call = bus.call.bind(bus);
    let isSaved = false;
    const spy = vi.spyOn(bus, 'call').mockImplementation((async (hook: string, ctx: AgentContext, input: { key?: string }) => {
      if (what.startsWith('the document')) {
        // Only the pages: the list of the chat is in the same store.
        if (hook === 'storage:set' && input.key?.startsWith('memory:pages:') === true) throw new Error('no writes');
      } else if (isSaved && hook === 'memory:facts:scan') {
        isSaved = false;
        throw new Error('no reads');
      }
      const out = await call(hook, ctx, input);
      isSaved ||= hook === 'memory:facts:record';
      return out;
    }) as typeof bus.call);
    await fixInChat(w.h, 'Maria', 'Priya', reason);
    spy.mockRestore();
    expect(await open(w)).toEqual(['March', 'Priya']);
    expect(eventsNamed(w.h.logs, 'memory_pages_write_failed')).toHaveLength(1);
  });

  it('has no place on pages that were made for other readers', async () => {
    const w = await agent(FELLSIDE, { ...SHARED, agent: { members: new Set([ALICE, BOB]), coOwners: [BOB] } });
    await w.sorted();
    hold();
    w.h.setShared(true);
    // Theirs: once the agent is Just me again, no pass of Alice's reads it.
    const out = await fixInChat(w.h, 'Maria', 'Priya', reason, w.h.ctx({ userId: BOB, conversationId: 'conv-later' }));
    expect(text(await w.doc())).not.toContain(out.saved[0]!.id);
  });
});

describe('what the agent does after a change on the page', () => {
  type W = Awaited<ReturnType<typeof agent>>;
  const LIVES: Memory = [`user:${ALICE} | lives_in | Denver`, PERSON, 'Alice', { slot: 'lives_in', provenance: 'human' }];
  const ASKS = { ok: false, error: 'forbidden', message: expect.stringContaining('Ask them whether to remember it again') };
  const chat = (w: W): AgentContext => w.h.ctx({ conversationId: 'conv-later' });
  /** The agent saves this, and says that the person asked for it. */
  const note = (w: W, says: string): Promise<unknown> => {
    const [about, relation, value] = says.split(' | ');
    return w.h.bus.call(MEMORY_NOTE_TOOL_HOOK, chat(w), { input: { about, relation, value, asked: true } });
  };
  /** A chat later on in which these come up, and the pass after it. */
  const comesUp = async (w: W): Promise<void> => {
    await w.h.bus.fire('chat:end', chat(w), {
      outcome: { kind: 'complete', messages: [{ role: 'user', content: 'Maria at Fellside called. I am in Denver.' }] },
    });
    await w.h.settleObserver();
  };
  const heard = (...facts: [subject: string, predicate: string, object: string][]): NonNullable<MemoryHarnessOptions['llm']> => () => ({
    text: text({
      facts: facts.map(([subject, predicate, object]) => ({
        network: 'world', subject, predicate, object, validStart: new Date().toISOString(), invalidatesPrevious: false,
      })),
    }),
    stopReason: 'end_turn' as const,
    usage: { inputTokens: 1, outputTokens: 1 },
  });

  describe.each<[string, (w: W) => Promise<string[]>]>([
    ['Forget all of Fellside', (w) => w.forgetThing('Fellside')],
    ['Forget this', (w) => w.forget('Maria', 'March')],
  ])('%s', (_what, forget) => {
    const known = { llm: heard(['fellside', 'contact', 'Maria'], ['quill', 'launch', 'in May']) };

    it('it asks, and saves it after the answer', async () => {
      const w = await agent(FELLSIDE);
      await w.sorted();
      await forget(w);
      for (const says of ['fellside | contact | Maria', 'fellside | person to call | Maria']) {
        expect(await note(w, says)).toMatchObject(ASKS);
      }
      expect(await open(w)).toEqual([]);

      await nextMessage(w.h.bus, chat(w));
      expect(await note(w, 'fellside | contact | Maria')).toEqual({ ok: true });
      expect(await open(w)).toEqual(['Maria']);
      // One yes is for one memory.
      expect(await note(w, 'fellside | renewal | March')).toMatchObject(ASKS);
    });

    it('the pass after a chat leaves it alone', async () => {
      const w = await agent(FELLSIDE, known);
      w.know('in May', { page: PROJECT, thing: 'Quill' });
      await w.sorted();
      await forget(w);
      await comesUp(w);
      expect(await open(w)).toEqual(['in May']);
    });

    it('after Undo there is nothing to ask', async () => {
      const w = await agent(FELLSIDE);
      await w.sorted();
      const ids = await forget(w);
      expect((await w.h.unforget({ ids })).restored.sort()).toEqual([...ids].sort());
      for (const says of ['fellside | contact | Maria', 'fellside | person to call | Maria']) {
        expect(await note(w, says)).toEqual({ ok: true });
      }
    });
  });

  it('nor after the Undo of a memory that was replaced, whose Forget took the one that says it again', async () => {
    const w = await agent(FELLSIDE);
    await w.sorted();
    const maria = await w.idOf('Maria');
    await w.h.correct({ ids: [maria], value: 'Sam' });
    await aMoment();
    await w.learn(['fellside | contact | Maria', CUSTOMER, 'Fellside']);
    const before = await open(w);
    await aMoment();

    await w.h.forget({ ids: [maria] });
    expect(await open(w)).toEqual(['March', 'Sam']);
    expect(await note(w, 'fellside | contact | Maria')).toMatchObject(ASKS);
    expect(await w.h.unforget({ ids: [maria] })).toEqual({ restored: [maria] });
    expect(await open(w)).toEqual(before);
    expect(await note(w, 'fellside | contact | Maria')).toEqual({ ok: true });
  });

  it('a value that only another one hid asks too, after Forget all of', async () => {
    const w = await agent([LIVES]);
    await w.learn([`user:${ALICE} | lives_in | Boston`, PERSON, 'Alice', { slot: 'lives_in', provenance: 'human' }]);
    await w.sorted();
    await w.forgetThing('Alice');
    expect(await open(w)).toEqual([]);
    expect(await note(w, 'user | lives in | Boston')).toMatchObject(ASKS);
  });

  describe('Forget this, on what a person had corrected', () => {
    const HOME: Memory = [`user:${ALICE} | lives_in | Boston`, PERSON, 'Alice', { slot: 'lives_in' }];
    async function forgotten(options?: MemoryHarnessOptions): Promise<{ w: W; denver: string }> {
      const w = await agent([HOME], options);
      const [saved] = (await w.correct('Boston', 'Denver')).saved;
      await aMoment();
      await w.h.forget({ ids: [saved!.id], correctedToo: true });
      expect(await open(w)).toEqual([]);
      return { w, denver: saved!.id };
    }

    it('it asks about what they forgot, not about the old value: that one was replaced', async () => {
      const { w } = await forgotten();
      expect(await note(w, 'user | lives in | Denver')).toMatchObject(ASKS);
      expect(await note(w, 'user | lives in | Boston')).toEqual({ ok: true });
      expect(await open(w)).toEqual(['Boston']);
    });

    it('it still asks about an old value that they also forgot for itself', async () => {
      const w = await agent([HOME]);
      await w.forget('Boston');
      await aMoment();
      await w.learn([`user:${ALICE} | lives_in | Boston, Massachusetts`, PERSON, 'Alice', { slot: 'lives_in' }]);
      const [saved] = (await w.correct('Boston, Massachusetts', 'Denver')).saved;
      await aMoment();
      await w.h.forget({ ids: [saved!.id], correctedToo: true });
      expect(await note(w, 'user | lives in | Boston')).toMatchObject(ASKS);
    });

    it('the pass after a chat leaves both alone, one that was under way too', async () => {
      const { w } = await forgotten({ llm: heard(['user', 'lives_in', 'Boston'], ['user', 'lives_in', 'Denver']) });
      await comesUp(w);
      expect(w.h.llmCalls.length).toBeGreaterThan(0);
      expect(await open(w)).toEqual([]);
    });

    it('after Undo there is nothing to ask', async () => {
      const { w, denver } = await forgotten();
      await w.h.unforget({ ids: [denver] });
      expect(await open(w)).toEqual(['Denver']);
      expect(await note(w, 'user | lives in | Denver')).toEqual({ ok: true });
      expect((await w.rows()).find((row) => row.value === 'Boston')).toMatchObject({ closedBy: denver });
    });
  });

  describe('a correction of several memories at once', () => {
    const OLD = ['fellside | contact | Maria', 'fellside | renewal | March', 'user | lives in | Denver'];
    async function corrected(): Promise<{ w: W; out: MemoryCorrectOutput }> {
      const w = await agent([...FELLSIDE, LIVES]);
      w.know('all of it is in Leeds now', { page: CUSTOMER, thing: 'Fellside' });
      await w.sorted();
      const ids = await Promise.all(['Maria', 'March', 'Denver'].map(w.idOf));
      await aMoment();
      const out = await w.h.correct({ ids, value: 'all of it is in Leeds now' });
      return { w, out };
    }

    it('what it replaced counts as replaced, not as forgotten: nothing to ask', async () => {
      for (const says of OLD) {
        const { w } = await corrected();
        const closed = (await w.rows()).filter(({ until }) => until !== undefined);
        expect(closed.map(({ value }) => value).sort()).toEqual(['Denver', 'March', 'Maria']);
        expect(closed.every(({ closedBy, neverTrue }) => closedBy !== undefined && neverTrue !== true)).toBe(true);
        expect(await note(w, says), says).not.toMatchObject(ASKS);
      }
    });

    it('a fix in the chat does the same, and so does its Undo', async () => {
      const w = await agent(FELLSIDE);
      const undo = await fixInChat(w.h, 'Maria', 'Sam', 'changed');
      expect(await note(w, OLD[0]!)).not.toMatchObject(ASKS);
      expect(await w.h.uncorrect(undo)).toEqual({ undone: true });
      expect(await note(w, 'fellside | contact | Sam')).toMatchObject(ASKS);
    });

    it('after its Undo the old ones are as before, and what they took back asks', async () => {
      const { w, out } = await corrected();
      expect(await w.h.uncorrect(undoOf(out))).toEqual({ undone: true });
      expect(await open(w)).toEqual(['Denver', 'March', 'Maria']);
      for (const says of OLD) expect(await note(w, says), says).toEqual({ ok: true });
      // It was one memory, in the place of the one that can have only one value.
      expect(await note(w, 'user | lives in | all of it is in Leeds now')).toMatchObject(ASKS);
    });

    it('a later chat treats the old one alike, wherever it was corrected', async () => {
      const llm = heard(['fellside', 'contact', 'Maria']);
      const [here, there] = [await agent(FELLSIDE, { llm }), await agent(FELLSIDE, { llm })];
      here.know('Sam', { page: CUSTOMER, thing: 'Fellside' });
      await here.correct('Maria', 'Sam');
      await fixInChat(there.h, 'Maria', 'Sam', 'changed');
      for (const w of [here, there]) {
        expect(await open(w)).toEqual(['March', 'Sam']);
        await comesUp(w);
        expect(w.h.llmCalls.length).toBeGreaterThan(0);
      }
      expect(await open(here)).toEqual(await open(there));
    });
  });

  it('what it was refused is in no prompt of the sort and not in the document', async () => {
    const w = await agent([...FELLSIDE, ['quill | launch | in May', PROJECT, 'Quill']]);
    await w.sorted();
    await w.forgetThing('Fellside');
    expect(await note(w, 'fellside | person to call | Maria Fell')).toMatchObject(ASKS);
    await w.learn(['birch | launch | in June', PROJECT, 'Birch']);
    const before = w.h.anthropicCalls.length;
    expect(says(await w.sorted())).toEqual({ Quill: ['About in May.'], Birch: ['About in June.'] });
    expect(w.h.anthropicCalls.length).toBeGreaterThan(before);
    // What it was sent. The instructions have a March of their own, in an example.
    expect(text(w.h.anthropicCalls.slice(before).map(({ messages }) => messages))).not.toMatch(/Maria|March/);
    expect(text(await w.doc())).not.toMatch(/person to call|Maria Fell/);
  });
});

describe('who may read it, and who may change it', () => {
  it('someone the agent is shared with', async () => {
    const w = await agent(
      [...FELLSIDE, ['fellside | seats | twelve', CUSTOMER, 'Fellside'], ['maria | covers | sales', PERSON, 'Maria']],
      SHARED,
    );
    await w.sorted();
    await w.forget('twelve');
    const alices = await w.pages();
    const bobs = await w.pages(w.bob);
    expect(alices).toMatchObject({ shared: true, canChange: true, forgotten: [{ text: 'About twelve.' }] });
    expect(bobs).toMatchObject({ shared: true, canChange: false, forgotten: [] });
    expect(bobs.topics).toEqual(alices.topics);
    expect(bobs.emptyTopics.map(({ id }) => id)).toEqual(['goals', 'projects', 'market', 'products', 'operations']);
    expect(thingsIn(bobs)).not.toEqual([]);
    await expect(w.forgetThing('Fellside', w.bob)).rejects.toMatchObject({ code: 'forbidden' });
    expect((await w.pages()).total).toBe(alices.total);
  });

  it('Just me, then shared', async () => {
    // With the usual rest, so that only the change of readers can start the next pass.
    const w = await agent([...FELLSIDE, [`user:${ALICE} | drinks | tea`, 'About you', 'Drinks']], {
      ...SHARED,
      agent: { members: new Set([ALICE, BOB]) },
      pages: { restMs: 30 * 60_000 },
    });
    const own = await w.sorted();
    expect(own.topics.map(({ id }) => id)).toEqual(['customers', 'you']);
    expect(own.topics[1]!.things[0]!.sentences[0]!.memories[0]!.aboutText).toBe('you');

    w.h.setShared(true);
    w.know('tea', { page: PERSON, thing: 'Alice' });
    const [mine, bobs] = [await w.pages(), await w.pages(w.bob)];
    for (const page of [mine, bobs]) {
      expect(page).toMatchObject({ shared: true, sorting: 'working', topics: [], total: 3, unsorted: 3, forgotten: [] });
    }
    const shared = await w.sorted(w.bob);
    expect(shared.topics.map(({ id }) => id)).toEqual(['customers', 'people']);
    expect(text(shared)).not.toContain('About you');
    expect(thingsIn(shared).at(-1)!.sentences[0]!.memories[0]!.aboutText).toBe('Alice');

    w.h.setShared(false);
    w.know('tea', { page: 'About you', thing: 'Drinks' });
    expect(await w.pages()).toMatchObject({ shared: false, sorting: 'working', topics: [], total: 3, unsorted: 3 });
    expect((await w.sorted()).topics.map(({ id }) => id)).toEqual(['customers', 'you']);
  });

  it('only memories of someone nobody can name', async () => {
    const w = await agent(
      [
        [`user:${BOB} | covers | sales`, PERSON, 'Bob'],
        [`user:${CAROL} | covers | support`, PERSON, 'Carol'],
      ],
      {
        ...SHARED,
        authUser: () => {
          throw new Error('down');
        },
      },
    );
    expect(await w.pages()).toMatchObject({ sorting: 'idle', total: 2, unsorted: 0, topics: [] });
    expect([w.passes(), w.h.anthropicCalls.length]).toEqual([0, 0]);

    await w.learn(FELLSIDE[0]!);
    expect(await w.pages()).toMatchObject({ sorting: 'working', total: 3, unsorted: 1 });
    expect(await w.sorted()).toMatchObject({ sorting: 'idle', total: 3, unsorted: 0 });
    const passes = w.passes();
    for (let n = 0; n < 10; n += 1) expect(await w.pages()).toMatchObject({ sorting: 'idle', unsorted: 0 });
    expect(w.passes()).toBe(passes);
  });

  it('a shared channel gets no pages', async () => {
    const w = await agent(FELLSIDE);
    const thing = thingsIn(await w.sorted())[0]!.id;
    const channel = w.h.ctx({ audience: 'shared' });
    await w.learn(LUNCH);
    const passes = vi.mocked(sortPages).mock.calls.length;
    await expect(w.pages(channel)).rejects.toMatchObject({ code: 'forbidden', hookName: 'memory:pages' });
    await expect(w.h.bus.call('memory:forget-thing', channel, { thing })).rejects.toMatchObject({ code: 'forbidden' });
    expect(vi.mocked(sortPages).mock.calls).toHaveLength(passes);
    expect((await w.rows()).filter((row) => row.until !== undefined)).toEqual([]);
  });

  it("an answer never holds a person's id", async () => {
    const w = await agent(
      [
        ...FELLSIDE,
        [`user:${ALICE} | covers | sales`, PERSON, 'Alice'],
        [`user:${BOB} | covers | support`, PERSON, 'Bob'],
        [`user:${BOB} | desk | by the door`, PERSON, 'Bob'],
        [`user:${CAROL} | covers | hiring`, PERSON, 'Carol'],
      ],
      SHARED,
    );
    // Then each is listed as the memory it is.
    w.say = ({ step }) => (step === 'write' ? 'no' : undefined);
    await w.sorted();
    await w.forget('support', 'hiring');
    for (const ctx of [w.alice, w.bob]) {
      const page = await w.pages(ctx);
      expect(page.total).toBe(4);
      expect(text(page)).toContain(ctx === w.alice ? '"aboutText":"Bob"' : '"aboutText":"Alice"');
      // Carol is in no other memory.
      expect(page.forgotten.map(({ memory }) => memory!.aboutText).sort()).toEqual(ctx === w.alice ? ['Bob', 'Carol'] : []);
      for (const id of ['user:', 'ownerUserId', ALICE, BOB, CAROL]) expect(text(page)).not.toContain(id);
    }
  });
});

describe('when something is down', () => {
  it('the store for the document is down', async () => {
    const w = await agent([...FELLSIDE, ['quill | launch | soon', PROJECT, 'Quill']]);
    await w.sorted();
    hold();
    w.h.storage.failWrites();
    const out = await w.correct('Maria', 'Priya runs it.');
    expect(out.saved).toHaveLength(1);
    const ids = await w.forgetThing('Quill');
    expect(ids).toEqual([await w.idOf('soon')]);
    expect(await w.h.uncorrect(undoOf(out))).toEqual({ undone: true });
    expect(await w.h.unforget({ ids })).toEqual({ restored: ids });
    const lines = eventsNamed(w.h.logs, 'memory_pages_write_failed');
    expect(lines).toHaveLength(4);
    for (const line of lines) {
      expect(line.level).toBe('warn');
      expect(line.bindings).toEqual({
        agentId: DEFAULT_AGENT,
        code: 'store-unavailable',
        name: 'PluginError',
        plugin: '@ax/test-storage',
      });
    }
  });

  it('a host that stops ends the pass', async () => {
    const w = await agent(FELLSIDE);
    hold();
    await w.pages();
    await vi.waitFor(() => expect(sortPages).toHaveBeenCalled());
    const { signal } = vi.mocked(sortPages).mock.calls[0]![3];
    expect(signal.aborted).toBe(false);
    await w.h.memoryPlugin.shutdown!();
    expect(signal.aborted).toBe(true);
  });
});
