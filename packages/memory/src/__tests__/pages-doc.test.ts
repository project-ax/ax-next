import { HookBus, makeAgentContext, type AgentContext } from '@ax/core';
import { describe, expect, it } from 'vitest';

import type { ExportFact } from '../export-render.js';
import {
  changePagesDoc,
  checkedTyped,
  corrected,
  deletePagesDoc,
  emptyPages,
  fileNew,
  forgotThing,
  isTold,
  nameStands,
  pageRows,
  partThings,
  readPagesDoc,
  shown,
  takenBack,
  unforgot,
  without,
  workIn,
  written,
  type Home,
  type PageRows,
  type PagesDoc,
  type PageThing,
  type Written,
} from '../pages-doc.js';
import { topicsFor } from '../pages-topics.js';
import { rementionedSlotRows } from '../profile.js';
import { registerNoteStorage } from './notes-harness.js';

const T0 = Date.parse('2026-12-01T09:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const day = (n: number): string => new Date(T0 + n * DAY).toISOString();

/** `says` is "about | relation | value". */
function row(id: string, on: number, says: string, more: Partial<ExportFact> = {}): ExportFact {
  const [about, relation, value] = says.split(' | ') as [string, string, string];
  return { id, about, relation, value, when: day(on), recordedAt: day(on), provenance: 'extracted', ...more };
}

interface Now {
  forgotten?: readonly string[];
  neverRight?: readonly string[];
  /** What was replaced, by what. */
  replaced?: Readonly<Record<string, string>>;
}

/** These memories as they are now: the ones not named are in use. */
function rowsOf(rows: readonly ExportFact[], now: Now = {}): PageRows {
  const until = day(300);
  return pageRows(
    rows.map((one) => {
      if (now.forgotten?.includes(one.id)) return { ...one, until };
      if (now.neverRight?.includes(one.id)) return { ...one, until, neverTrue: true };
      const closedBy = now.replaced?.[one.id];
      return closedBy === undefined ? one : { ...one, until, closedBy };
    }),
  );
}

const thingOf = (part: Partial<PageThing> & { name: string }): PageThing => ({
  id: part.name.toLowerCase(),
  topic: 'customers',
  over: false,
  lost: false,
  sentences: [],
  left: [],
  unseen: [],
  told: [],
  aside: [],
  ...part,
});
const docOf = (...things: PageThing[]): PagesDoc => ({ ...emptyPages('own'), things });

/** Every place there is, by name, so that a test can say where an id went. */
function placesIn(doc: PagesDoc): Record<string, string[]> {
  const places: Record<string, string[]> = {};
  const put = (id: string, place: string): void => void (places[id] ??= []).push(place);
  for (const { name, sentences, left, unseen, told, aside } of doc.things) {
    for (const { text, ids } of sentences) for (const id of ids) put(id, `${name}: ${text}`);
    for (const [list, ids] of Object.entries({ left, unseen, told, aside })) for (const id of ids) put(id, `${name}: ${list}`);
  }
  for (const id of doc.loose) put(id, 'loose');
  return places;
}

const FELLSIDE = [
  row('a', 1, 'fellside | renewal | March'),
  row('b', 2, 'fellside | renewal_month | March 2027'),
  row('c', 3, 'fellside | account | Maria runs it'),
  row('d', 4, 'fellside | office | Leeds'),
];
/** Newest first it is d, c, b, a. */
const thing = thingOf({
  name: 'Fellside',
  sentences: [
    { text: 'Fellside renews in March.', ids: ['a', 'b'] },
    { text: 'Maria runs the account.', ids: ['c'] },
  ],
  left: ['d'],
});
const doc = docOf(thing);
const open = (now?: Now, more: readonly ExportFact[] = []): PageRows => rowsOf([...FELLSIDE, ...more], now);
const show = (of: PagesDoc, rows: PageRows, at = 0) => shown(of.things[at]!, rows);
const NOTHING = { fresh: [], typed: [], toPart: [], toWrite: [] };

describe('the topics', () => {
  it('are eight, in this order, and a shared agent has no "About you"', () => {
    expect(topicsFor('own').map(({ id, name }) => [id, name])).toEqual([
      ['goals', 'Strategy and goals'],
      ['projects', 'Projects'],
      ['customers', 'Customers and partners'],
      ['market', 'Market'],
      ['products', 'Products'],
      ['operations', 'Operations'],
      ['people', 'People'],
      ['you', 'About you'],
    ]);
    expect(topicsFor('shared')).toEqual(topicsFor('own').slice(0, 7));
  });
});

describe('what shows of a thing', () => {
  it('a sentence goes when one of its memories does, and comes back with it', () => {
    const before = shown(thing, open());
    expect(before).toEqual({
      sentences: [
        { text: 'Fellside renews in March.', ids: ['a', 'b'] },
        { text: 'Maria runs the account.', ids: ['c'] },
      ],
      more: ['d'],
      told: [],
    });
    expect(shown(thing, open({ forgotten: ['a'] }))).toEqual({
      sentences: [{ text: 'Maria runs the account.', ids: ['c'] }],
      more: ['d', 'b'],
      told: [],
    });
    expect(shown(thing, open())).toEqual(before);
  });

  it('nothing written yet', () => {
    const rows = rowsOf([1, 2, 3, 4, 5, 6].map((n) => row(`m${n}`, n, `fellside | note | number ${n}`)));
    const unwritten = thingOf({ name: 'Fellside', unseen: ['m2', 'm1', 'm6', 'm4', 'm3', 'm5'] });
    expect(shown(unwritten, rows)).toEqual({
      sentences: [{ ids: ['m6'] }, { ids: ['m5'] }, { ids: ['m4'] }, { ids: ['m3'] }],
      more: ['m2', 'm1'],
      told: [],
    });
    expect('text' in shown(unwritten, rows)!.sentences[0]!).toBe(false);
  });

  it('a fifth sentence waits, and its memories are under "more"', () => {
    const rows = rowsOf([1, 2, 3, 4, 5].map((n) => row(`m${n}`, n, `fellside | note | number ${n}`)));
    const five = thingOf({ name: 'Fellside', sentences: [1, 2, 3, 4, 5].map((n) => ({ text: `S${n}.`, ids: [`m${n}`] })) });
    expect(shown(five, rows)!.sentences.map((s) => s.text)).toEqual(['S1.', 'S2.', 'S3.', 'S4.']);
    expect(shown(five, rows)!.more).toEqual(['m5']);
  });

  it('nothing, when none of its memories is live', () => {
    expect(shown(thing, open({ forgotten: ['a', 'b'], neverRight: ['c'], replaced: { d: 'x' } }))).toBeUndefined();
    expect(workIn(doc, open({ forgotten: ['a', 'b', 'c', 'd'] }))).toEqual(NOTHING);
  });

  it("an old value said again isn't live", () => {
    const slot = { slot: 'lives_in' };
    const rows = [
      row('old', 1, 'priya | lives_in | Portland', { ...slot, until: day(2), closedBy: 'new' }),
      row('new', 2, 'priya | lives_in | Seattle', { ...slot, provenance: 'human' }),
      row('again', 3, 'priya | lives_in | Portland', slot),
    ];
    // It is open all the same: this is recall's own rule.
    expect(rementionedSlotRows([rows[1]!, rows[2]!], rows)).toEqual(new Set([rows[2]]));
    const priya = thingOf({
      name: 'Priya',
      sentences: [
        { text: 'Priya lives in Portland.', ids: ['again'] },
        { text: 'Priya lives in Seattle.', ids: ['new'] },
      ],
    });
    const filed = docOf(priya);
    expect(shown(priya, pageRows(rows))).toEqual({
      sentences: [{ text: 'Priya lives in Seattle.', ids: ['new'] }],
      more: [],
      told: [],
    });
    expect(workIn(filed, pageRows(rows))).toEqual(NOTHING);
    expect(workIn(emptyPages('own'), pageRows(rows)).fresh).toEqual(['new']);
  });

  it('what the agent told and what is for search only are not among the sentences', () => {
    const more = [
      row('t1', 5, 'assistant | told_user | Fellside is in Leeds'),
      row('t2', 6, 'the_assistant | drafted | a letter to Fellside'),
      row('p', 7, 'fellside | contact_health | Maria is ill'),
    ];
    const full = { ...thing, told: ['t1', 't2'], aside: ['p'] };
    expect(shown(full, open({}, more))).toEqual({ ...shown(thing, open())!, told: ['t2', 't1'] });
    // Told is what the agent said itself. What a person put there is theirs.
    expect(more.map(isTold)).toEqual([true, true, false]);
    expect(isTold({ ...more[0]!, provenance: 'human' })).toBe(false);
  });
});

describe('a thing with only search-only memories left', () => {
  it('is there, with nothing to show', () => {
    const more = [row('p', 7, 'fellside | contact_health | Maria is ill')];
    const rows = open({ forgotten: ['a', 'b', 'c', 'd'] }, more);
    // Not undefined: a new memory about it can still go there. The page lists only things with a sentence.
    expect(shown({ ...thing, aside: ['p'] }, rows)).toEqual({ sentences: [], more: [], told: [] });
  });
});

describe('the name of a thing', () => {
  const HARROW = [row('a', 1, 'harrow | plan | takeover by Quillbrook'), row('b', 2, 'harrow | renewal | March')];
  const named = (name: string, more: Partial<PageThing> = {}): PagesDoc => docOf(thingOf({ id: 'h', name, left: ['a', 'b'], ...more }));

  it('the name goes with what gave it away', () => {
    for (const now of [{ forgotten: ['a'] }, { neverRight: ['a'] }]) {
      const rows = rowsOf(HARROW, now);
      expect(show(named('Harrow takeover'), rows)).toBeUndefined();
      expect(workIn(named('Harrow takeover'), rows)).toEqual({ ...NOTHING, fresh: ['b'], toPart: ['h'] });
      expect(show(named('Harrow'), rows)).toEqual({ sentences: [{ ids: ['b'] }], more: [], told: [] });
      expect(workIn(named('Harrow'), rows)).toEqual(NOTHING);
    }
    expect(show(named('Harrow takeover'), rowsOf(HARROW))).toBeDefined();
    // What was only replaced is past: nobody asked for it to go.
    const rows = rowsOf([...HARROW, row('n', 3, 'harrow | plan | a merger')], { replaced: { a: 'n' } });
    expect(show(named('Harrow takeover'), rows)).toBeDefined();
  });

  it.each([
    ['HARROW renewals', true, 'any case, and one "s" more or less'],
    ['The new Harrow team', true, 'small words give nothing away'],
    ['A Harrow renewal', true, 'also with a capital'],
    ['Harrow’s renewal', true, 'nor does a possessive'],
    ['Harrow takeover', false, 'only the forgotten one says it'],
    ['Harrow acquisition', false, 'a word no memory has can be another word for it'],
    ['Harrow B', false, 'one letter is a word too'],
    ['Harrow 47', false, 'and so is a number'],
  ])('once something was taken away, "%s" stands: %s, %s', (name, stands) => {
    expect(nameStands(named(name).things[0]!, rowsOf(HARROW))).toBe(true);
    expect(nameStands(named(name).things[0]!, rowsOf(HARROW, { forgotten: ['a'] }))).toBe(stands);
    // A thing that lost one for good is asked as strictly.
    expect(nameStands(named(name, { left: ['b'], lost: true }).things[0]!, rowsOf(HARROW))).toBe(stands);
  });

  it.each([
    ['Harrow M&A', 'harrow | plan | M&A talks with Quillbrook', 'harrow | plan | a deal'],
    ['Series B', 'round | plan | a Series B in May', 'series | note | renewed for a year'],
    ['Harrow HR', 'harrow | contact | their HR', 'harrow | contact | Maria'],
    ['US launch', 'launch | place | the US first', 'launch | note | let us know by Friday'],
    ['IT move', 'move | plan | all of IT', 'move | note | it is in May'],
    ['해로우 인수', '해로우 | 계획 | 인수', '해로우 | 갱신 | 3월'],
    ['해로우 구조조정', '해로우 | 계획 | 구조조정을 한다', '해로우 | 갱신 | 3월'],
    ['הראו רכישה', 'הראו | תוכנית | רכישה', 'הראו | חידוש | מרץ'],
    ['मीना अधिग्रहण', 'मीना | योजना | अधिग्रहण', 'मीना | तारीख | मार्च'],
    ['収購計画', '収購 | plan | Quillbrook', '収購 | date | March'],
    ['Harrow deals', 'harrow | plan | a deal in June', 'harrow | renewal | March'],
    ['Harrow hiring', 'harrow | plan | we hire in June', 'harrow | renewal | March'],
    ['Office move', 'office | plan | moving to Leeds', 'office | rent | March'],
    ['Budget 2027', 'budget | note | the board agreed on 2027', 'budget | owner | Priya, since 20271'],
    ['Q3 launch', 'launch | plan | moved to Q3', 'launch | plan | not before Q4'],
    ['FY27 budget', 'budget | note | for 2027', 'budget | owner | Priya'],
    ['Invoice 4829117', 'invoice | number | 4829117', 'invoice | number | 4829118'],
    ['Harrow £48,000', 'harrow | price | £48,000', 'harrow | seats | 48, at £12,000'],
    ['Harrow 48 000 kr', 'harrow | price | 48 000 kr', 'harrow | seats | 48, room 000, kr'],
    ['Harrow and Am\u00e9lie', 'harrow | contact | Ame\u0301lie', 'harrow | contact | Amir'],
  ])('%s goes with the only memory that says so', (name, says, other) => {
    const rows = [row('a', 1, says), row('b', 2, other)];
    const filed = named(name);
    expect(show(filed, rowsOf(rows))).toBeDefined();
    const forgotten = rowsOf(rows, { forgotten: ['a'] });
    expect(show(filed, forgotten)).toBeUndefined();
    expect(workIn(filed, forgotten)).toEqual({ ...NOTHING, fresh: ['b'], toPart: ['h'] });
    // Filed again under the same name, it is the model's own word, and stays.
    const again = fileNew(partThings(filed, ['h'], forgotten), new Map<string, Home>([['b', { name, topic: 'projects' }]]), forgotten);
    expect(shown(again.things[1]!, forgotten)).toEqual({ sentences: [{ ids: ['b'] }], more: [], told: [] });
    expect(workIn(again, forgotten)).toMatchObject({ fresh: [], toPart: [] });
  });

  it.each([
    ['Harrow deals', 'harrow | note | no deal yet'],
    ['Harrow £48,000', 'harrow | price | 48.000 a year'],
    ['Harrow £48,000', 'harrow | price | 48000'],
    ['Harrow £48,000', 'harrow | price | 48\u202f000 a year'],
    ['Harrow £48,000', 'harrow | price | 48’000 a year'],
    ['Harrow 100', 'harrow | plan | from Q3 100 seats'],
    ['Harrow 1,250,000.50', 'harrow | price | 1.250.000,50'],
    ['Harrow 2027', 'harrow | signed | 12.05.2027'],
    ['Harrow 2027', 'harrow | signed | 05.2027'],
    ['Harrow acquisition', 'harrow | note | Quillbrook acquires it'],
    ['Harrow US', 'harrow | office | in the US'],
    ['収購計画', 'harrow | 収購計画 | March'],
    ['Harrow and Am\u00e9lie', 'harrow | contact | Ame\u0301lie'],
  ])('%s stands while a live memory says "%s"', (name, says) => {
    const rows = rowsOf([...HARROW, row('c', 3, says)], { forgotten: ['a'] });
    expect(nameStands(named(name).things[0]!, rows)).toBe(false);
    expect(nameStands(named(name, { left: ['a', 'b', 'c'] }).things[0]!, rows)).toBe(true);
  });

  it('only what the page shows vouches for a word', () => {
    const more = [
      ...HARROW,
      row('p', 3, 'harrow | contact_health | ill since the takeover'),
      row('t', 4, 'assistant | told_user | the takeover is off'),
      row('r', 5, 'harrow | plan | takeover in May'),
      row('m', 6, 'harrow | plan | a merger'),
    ];
    const stands = (part: Partial<PageThing>, now: Now): boolean => nameStands(named('Harrow takeover', part).things[0]!, rowsOf(more, now));
    expect(stands({ aside: ['p'] }, { forgotten: ['a'] })).toBe(false);
    expect(stands({ left: ['a', 'b', 'r', 'm'] }, { forgotten: ['a'], replaced: { r: 'm' } })).toBe(false);
    expect(stands({ told: ['t'] }, { forgotten: ['a'] })).toBe(true);
    // It counts wherever in the thing the forgotten one is.
    expect(stands({ left: ['b'], aside: ['p'] }, { forgotten: ['p'] })).toBe(false);
    expect(stands({ left: ['b'], told: ['t'] }, { forgotten: ['t'] })).toBe(false);
  });

  it('nobody asks about a name that is on no page', () => {
    const rows = rowsOf([...HARROW, row('p', 3, 'harrow | contact_health | ill')], { forgotten: ['a', 'b'] });
    const hidden = named('Harrow takeover', { aside: ['p'] });
    expect(show(hidden, rows)).toEqual({ sentences: [], more: [], told: [] });
    expect(workIn(hidden, rows)).toEqual(NOTHING);
    // So an Undo finds it where it was.
    expect(show(hidden, rowsOf([...HARROW, row('p', 3, 'harrow | contact_health | ill')]))).toBeDefined();
  });

  describe('counts a memory that was replaced by one that was taken away', () => {
    const N = row('n', 3, 'harrow | plan | Quillbrook buys it in June');
    const M = row('m', 4, 'harrow | plan | in July');

    it.each([
      ['corrected, then forgotten', { left: ['a', 'b', 'n'] }, [N], { replaced: { a: 'n' }, forgotten: ['n'] }],
      ['replaced twice, then never right', { left: ['a', 'b', 'm'] }, [N, M], { replaced: { a: 'n', n: 'm' }, neverRight: ['m'] }],
      ['by one that had no place yet', { left: ['a', 'b'] }, [N], { replaced: { a: 'n' }, forgotten: ['n'] }],
      ['by one that is erased by now', { left: ['a', 'b'] }, [], { replaced: { a: 'n' } }],
    ] as [string, Partial<PageThing>, ExportFact[], Now][])('%s', (_what, part, more, now) => {
      expect(show(named('Harrow takeover', part), rowsOf([...HARROW, ...more], now))).toBeUndefined();
      expect(show(named('Harrow', part), rowsOf([...HARROW, ...more], now))).toBeDefined();
    });

    it('after a write too', () => {
      const filed = corrected(named('Harrow takeover'), ['a'], ['n'], 'Quillbrook buys it in June.');
      const next = written(filed, 'h', ['b', 'n'], undefined, rowsOf([...HARROW, N], { replaced: { a: 'n' } }));
      expect(show(next, rowsOf([...HARROW, N], { replaced: { a: 'n' }, forgotten: ['n'] }))).toBeUndefined();
      // Undo, and then the old one is forgotten before the next pass.
      expect(show(takenBack(next, ['n']), rowsOf([...HARROW, N], { forgotten: ['a', 'n'] }))).toBeUndefined();
    });

    it('and one saved after the rows were read is not one that is gone', () => {
      // `n` was typed after this pass began.
      const filed = named('Harrow project', { left: ['a', 'b', 'n'] });
      expect(workIn(filed, rowsOf(HARROW))).toEqual(NOTHING);
    });

    it('in a circle, which no store makes, it ends', () => {
      expect(show(named('Harrow takeover'), rowsOf(HARROW, { replaced: { a: 'a' } }))).toBeDefined();
    });
  });

  describe('of a thing that lost a memory for good', () => {
    const lostIn = (of: PagesDoc): boolean[] => of.things.map((one) => one.lost);

    it('when it was erased', () => {
      const left = rowsOf(HARROW.slice(1));
      // Nobody vouches for the takeover any more, so it goes in the same go.
      const next = without(named('Harrow takeover'), new Set(['a']), left);
      expect(next).toEqual(emptyPages('own'));
      expect(workIn(next, left)).toEqual({ ...NOTHING, fresh: ['b'] });
      expect(without(named('Harrow'), new Set(['a']), left)).toEqual(named('Harrow', { left: ['b'], lost: true }));
      expect(without(named('Harrow takeover'), new Set(['x']), rowsOf(HARROW))).toEqual(named('Harrow takeover'));
    });

    it.each([
      ['for search only, though it says the word', { aside: ['p'] }, {}, undefined],
      ['what the agent told', { told: ['t'] }, {}, undefined],
      ['never right', { left: ['b'] }, { neverRight: ['b'] }, undefined],
      ['replaced', { left: ['b'] }, { replaced: { b: 'n' } }, undefined],
      ['forgotten', { left: ['b'] }, { forgotten: ['b'] }, { left: ['b'] }],
      ['told, and forgotten', { told: ['t'] }, { forgotten: ['t'] }, { told: ['t'] }],
      // It never was on a page. It has no words in the list of what was forgotten, and gets none by this.
      ['forgotten, one of them for search only', { left: ['b'], aside: ['p'] }, { forgotten: ['b', 'p'] }, { left: ['b'], aside: ['p'] }],
    ] as [string, Partial<PageThing>, Now, Partial<PageThing> | undefined][])(
      'and has no name when what is left of it is %s: only what was forgotten keeps its place',
      (_what, part, now, stays) => {
        const more = [
          row('p', 3, 'harrow | contact_health | ill since the takeover'),
          row('t', 4, 'assistant | told_user | the takeover is off'),
          row('n', 5, 'harrow | renewal | April'),
        ];
        const before = named('Harrow takeover', { left: [], ...part, unseen: ['a'] });
        const rows = rowsOf([HARROW[1]!, ...more], now);
        const next = without(before, new Set(['a']), rows);
        expect(next).toEqual(stays === undefined ? emptyPages('own') : named('', { left: [], ...stays, lost: true }));
        // What is live is sorted again, and that is all there is to do.
        const live = [...rows.live].sort();
        expect({ ...workIn(next, rows), fresh: [...workIn(next, rows).fresh].sort() }).toEqual({ ...NOTHING, fresh: live });
        // The same thing while `a` can still come back: it waits.
        const waits = rowsOf([...HARROW, ...more], { ...now, forgotten: ['a', ...(now.forgotten ?? [])] });
        expect(workIn(before, waits).toPart).toEqual([]);
      },
    );

    it('a replaced memory with the word does not bring it back', () => {
      const rows = [row('r', 1, 'harrow | plan | takeover by Quillbrook'), row('m', 2, 'harrow | plan | a merger'), row('a', 3, 'harrow | note | the takeover is secret')];
      const filed = named('Harrow takeover', { left: ['r', 'm', 'a'] });
      expect(show(filed, rowsOf(rows, { replaced: { r: 'm' }, forgotten: ['a'] }))).toBeUndefined();
      expect(without(filed, new Set(['a']), rowsOf(rows.slice(0, 2), { replaced: { r: 'm' } }))).toEqual(emptyPages('own'));
    });

    it('nor does a search-only one that is un-forgotten', () => {
      const rows = [row('a', 1, 'priya | leave | Tom covers her leave'), row('p', 2, 'priya | health | on leave, back in March'), row('b', 3, 'priya | notes | in the Leeds folder')];
      const filed = named('Priya leave', { left: ['a', 'b'], aside: ['p'] });
      expect(without(filed, new Set(['a']), rowsOf(rows.slice(1)))).toEqual(emptyPages('own'));
    });

    it('when a correction was taken back after its check: the name can come from it', () => {
      const filed = named('Harrow takeover', { left: ['n', 'b'] });
      expect(lostIn(takenBack(filed, ['n']))).toEqual([true]);
      expect(show(takenBack(filed, ['n']), rowsOf(HARROW))).toBeUndefined();
      expect(lostIn(takenBack(filed, ['x']))).toEqual([false]);
    });

    it('but not before: then the name is older', () => {
      const typed = corrected(named('Harrow project'), ['b'], ['n'], 'The renewal is in April.');
      expect(takenBack(typed, ['n'])).toEqual({ ...named('Harrow project'), undone: ['n'] });
      // Its thing was parted, and it was there when the new one got its name.
      const parted = partThings(typed, ['h'], rowsOf(HARROW));
      expect(parted.typed).toEqual([]);
      const homes = new Map<string, Home>(['b', 'n'].map((id) => [id, { name: 'Harrow April', topic: 'projects' }]));
      expect(lostIn(takenBack(fileNew(parted, homes, rowsOf(HARROW)), ['n']))).toEqual([true]);
    });

    it('when one that gave the name never came in', () => {
      const homes = new Map<string, Home>([
        ['n', { name: 'Harrow takeover', topic: 'projects' }],
        ['b', { name: '“harrow takeover”', topic: 'projects' }],
        ['c', { name: 'Priya', topic: 'people' }],
      ]);
      const rows = rowsOf([...HARROW, row('n', 3, 'harrow | plan | takeover'), row('c', 4, 'priya | role | designer')]);
      expect(lostIn(fileNew(emptyPages('own'), homes, rows))).toEqual([false, false]);
      // Taken back while the model was naming, or put somewhere else by the person who typed it.
      const there = thingOf({ name: 'Fellside', left: ['n'] });
      for (const before of [{ ...emptyPages('own'), undone: ['n'] }, docOf(there)]) {
        const next = fileNew(before, homes, rows);
        expect(next.things.slice(-2).map(({ name, lost }) => [name, lost])).toEqual([['“harrow takeover”', true], ['Priya', false]]);
        expect(workIn(next, rows).toPart).toEqual([next.things.at(-2)!.id]);
      }
    });

    it('stays one, whatever else happens to it', () => {
      const before = { ...docOf({ ...thing, lost: true }), typed: ['c'] };
      const rows = open({ forgotten: ['a'] });
      const after = [
        written(before, 'fellside', ['b', 'c', 'd'], { sentences: [], left: [], over: false }, rows),
        corrected(before, ['c'], ['n'], 'Typed.'),
        checkedTyped(before, ['c'], new Set(['c'])),
        fileNew(before, new Map<string, Home>([['n', { thing: 'fellside' }]]), rows),
        unforgot(forgotThing(before, 'fellside', ['a'], day(20)), ['a']),
        without(before, new Set(['x']), rows),
        takenBack(before, ['x']),
      ];
      for (const next of after) expect(lostIn(next)).toEqual([true]);
    });

    it('a new name that meets a hidden thing of that name costs one more pass, not one for good', () => {
      // Two things called the same thing: the one that is parted, and one that waits for its Undo.
      const rows = rowsOf([...HARROW, row('c', 3, 'harrow | plan | a takeover')], { forgotten: ['a', 'c'] });
      let now = docOf(thingOf({ id: 'h1', name: 'Harrow deal', left: ['a', 'b'] }), thingOf({ id: 'h2', name: 'Harrow project', left: ['c'] }));
      const parted: string[][] = [];
      for (let pass = 1; pass <= 4; pass += 1) {
        const { toPart } = workIn(now, rows);
        parted.push(toPart);
        now = partThings(now, toPart, rows);
        const homes = workIn(now, rows).fresh.map((id): [string, Home] => [id, { name: 'Harrow project', topic: 'projects' }]);
        now = fileNew(now, new Map(homes), rows);
      }
      expect(parted).toEqual([['h1'], ['h2'], [], []]);
      expect(show(now, rows, 2)).toEqual({ sentences: [{ ids: ['b'] }], more: [], told: [] });
      // What was forgotten is still where it was, without a name.
      expect(now.things.map(({ name, left }) => [name, left])).toEqual([['', ['a']], ['', ['c']], ['Harrow project', []]]);
    });
  });
});

describe('what there is to do', () => {
  it('new ones come newest first, and only what changed is written again', () => {
    const more = [row('e', 5, 'priya | role | designer'), row('f', 6, 'priya | likes | tea')];
    expect(workIn(doc, open({}, more))).toEqual({ ...NOTHING, fresh: ['f', 'e'] });
    expect(workIn(doc, open({ forgotten: ['a'] }))).toEqual({ ...NOTHING, toWrite: ['fellside'] });
    expect(workIn(doc, open({ forgotten: ['a', 'b'] }))).toEqual(NOTHING);
    const filed = docOf({ ...thing, unseen: ['e'] });
    expect(workIn(filed, open({}, [more[0]!]))).toEqual({ ...NOTHING, toWrite: ['fellside'] });
    expect(workIn(filed, open({ forgotten: ['e'] }, [more[0]!]))).toEqual(NOTHING);
    expect(workIn({ ...doc, loose: ['e', 'f'] }, open({}, more))).toEqual(NOTHING);
  });

  it('typed ones wait for their check only while they are live', () => {
    const typed = { ...doc, typed: ['c', 'd'] };
    expect(workIn(typed, open({ forgotten: ['c'] }))).toEqual({ ...NOTHING, typed: ['d'] });
  });
});

describe('filing', () => {
  const NEW = [
    row('n1', 5, 'fellside | contract | two years'),
    row('n2', 6, 'assistant | told_user | the contract is ready'),
    row('n3', 7, 'fellside | lunch | on Friday'),
    row('n4', 8, 'dentist | appointment | Monday'),
    row('n5', 9, 'priya | role | designer'),
    row('n6', 10, 'assistant | drafted | a note to Maria'),
  ];

  it('each one goes where it belongs, and one with a place stays there', () => {
    const next = fileNew(
      { ...doc, undone: ['n5'] },
      new Map<string, Home>([
        ['n1', { thing: 'fellside' }],
        ['n2', { thing: 'fellside' }],
        ['n3', { thing: 'fellside', aside: true }],
        ['n6', { thing: 'fellside', aside: true }],
        ['n4', 'search'],
        ['n5', { name: 'Priya', topic: 'people' }],
        ['c', { name: 'Maria', topic: 'people' }],
      ]),
      open({}, NEW),
    );
    expect(next).toEqual({
      ...doc,
      things: [{ ...thing, unseen: ['n1'], told: ['n2'], aside: ['n3', 'n6'] }],
      loose: ['n4'],
      undone: ['n5'],
    });
  });

  it('a new thing takes all that have its name', () => {
    const homes = new Map<string, Home>([
      ['n5', { name: 'Priya', topic: 'people' }],
      ['n4', { name: '"PRIYA"', topic: 'you' }],
      ['n1', { thing: 'gone' }],
    ]);
    const next = fileNew(emptyPages('own'), homes, open({}, NEW));
    expect(next.things).toEqual([thingOf({ id: expect.any(String), name: 'Priya', topic: 'people', unseen: ['n5', 'n4'] })]);
    expect(placesIn(next).n1).toBeUndefined();
    expect(fileNew(emptyPages('own'), homes, open({}, NEW)).things[0]!.id).not.toBe(next.things[0]!.id);
  });

  it('the same thing again', () => {
    const homes = new Map<string, Home>([['n1', { name: '“fellside”', topic: 'projects' }]]);
    for (const now of [{}, { forgotten: ['a', 'b', 'c', 'd'] }]) {
      expect(fileNew(doc, homes, open(now, NEW))).toEqual(docOf({ ...thing, unseen: ['n1'] }));
    }
  });

  it('a topic these pages do not have is search only', () => {
    const homes = new Map<string, Home>([
      ['n4', { name: 'Dentist', topic: 'you' }],
      ['n5', { name: 'Priya', topic: 'people' }],
      ['c', { name: 'Maria', topic: 'you' }],
    ]);
    const own = fileNew(doc, homes, open({}, NEW));
    expect(own.things.map((one) => one.name)).toEqual(['Fellside', 'Dentist', 'Priya']);
    // A thing under a topic nobody has would make the whole document unreadable.
    const shared = fileNew({ ...doc, audience: 'shared' }, homes, open({}, NEW));
    expect(shared.things.map((one) => one.name)).toEqual(['Fellside', 'Priya']);
    expect(shared.loose).toEqual(['n4']);
  });

  it('a thing that is taken apart gives up its memories, and what waits for a check', () => {
    const other = thingOf({ name: 'Priya', left: ['e'] });
    const before = { ...docOf(thing, other), typed: ['c', 'e'], loose: ['f'] };
    expect(partThings(before, ['fellside', 'gone'], open())).toEqual({ ...docOf(other), typed: ['e'], loose: ['f'] });
  });

  describe('what was forgotten keeps its place when its thing is parted', () => {
    const more = [row('t', 5, 'assistant | told_user | the contract is ready'), row('p', 6, 'fellside | contact_health | ill'), row('e', 7, 'fellside | phone | none')];
    const full = docOf({ ...thing, unseen: ['e'], told: ['t'], aside: ['p'] });

    it('in the list it is in, and under no name', () => {
      const all = open({ forgotten: ['a', 'b', 'c', 'd', 'e', 'p', 't'] }, more);
      expect(partThings(full, ['fellside'], all)).toEqual(docOf({ ...full.things[0]!, name: '' }));
      const some = open({ forgotten: ['a', 'b', 'p'] }, more);
      expect(partThings(full, ['fellside'], some)).toEqual(docOf({ ...full.things[0]!, name: '', sentences: [thing.sentences[0]!], left: [], unseen: [], told: [] }));
      // Whichever comes back, it needs a home.
      for (const id of ['a', 'd', 'e', 'p', 't']) {
        const rows = open({ forgotten: ['a', 'b', 'c', 'd', 'e', 'p', 't'].filter((one) => one !== id) }, more);
        expect(workIn(partThings(full, ['fellside'], all), rows)).toEqual({ ...NOTHING, fresh: [id], toPart: ['fellside'] });
      }
      // One that waits for its check goes on waiting.
      expect(partThings({ ...full, typed: ['a', 'c'] }, ['fellside'], some).typed).toEqual(['a']);
    });

    it.each([
      ['replaced', { replaced: { b: 'n' } }],
      ['never right', { neverRight: ['b'] }],
      ['live', {}],
    ] as [string, Now][])('but not in a sentence that stands on one that is %s too', (_what, now) => {
      const rows = open({ forgotten: ['a', 'c'], ...now }, [row('n', 8, 'fellside | terms | two years')]);
      expect(partThings(doc, ['fellside'], rows)).toEqual(docOf({ ...thing, name: '', sentences: [thing.sentences[1]!], left: [], unseen: ['a'] }));
    });

    it('and after the Undo of one the others still have theirs', () => {
      const all = { forgotten: ['a', 'b', 'c', 'd'] };
      const hidden = partThings(doc, ['fellside'], open(all));
      expect(workIn(hidden, open(all))).toEqual(NOTHING);
      expect(show(hidden, open(all))).toBeUndefined();
      const rows = open({ forgotten: ['a', 'b', 'd'] });
      // It shows nowhere until the next pass, which gives it a home.
      expect(show(hidden, rows)).toBeUndefined();
      expect(workIn(hidden, rows)).toEqual({ ...NOTHING, fresh: ['c'], toPart: ['fellside'] });
      const parted = partThings(hidden, ['fellside'], rows);
      const next = fileNew(parted, new Map<string, Home>([['c', { name: 'Maria', topic: 'people' }]]), rows);
      expect(next.things).toEqual([{ ...thing, name: '', sentences: [thing.sentences[0]!] }, { ...thingOf({ name: 'Maria', topic: 'people', unseen: ['c'] }), id: next.things[1]!.id }]);
      expect(workIn(next, rows)).toEqual({ ...NOTHING, toWrite: [next.things[1]!.id] });
    });
  });

  it.each(['', '“”', ' " \' '])('a name with nothing in it is none: <%s>', (name) => {
    const rows = open({ forgotten: ['a', 'b', 'c', 'd'] }, NEW);
    const hidden = docOf({ ...thing, name: '' });
    const next = fileNew(hidden, new Map<string, Home>([['n5', { name, topic: 'people' }]]), rows);
    expect(next).toEqual({ ...hidden, loose: ['n5'] });
  });
});

describe('a write', () => {
  const four: Written = {
    sentences: [
      { text: 'One.', ids: ['a'] },
      { text: 'Two.', ids: ['b'] },
      { text: 'Three.', ids: ['c'] },
      { text: 'Four.', ids: ['d'] },
    ],
    left: [],
    over: false,
  };
  const N = row('n', 9, 'fellside | account | Tom runs it', { provenance: 'human' });
  const texts = (of: PagesDoc, rows: PageRows) => show(of, rows)?.sentences.map((s) => s.text);

  it('takes the places the answer says', () => {
    const next = written(doc, 'fellside', ['a', 'b', 'c', 'd'], { sentences: [{ text: 'All of it.', ids: ['d', 'a'] }], left: ['b'], over: true }, open());
    // The answer forgot c. It is there all the same.
    expect(next).toEqual(docOf({ ...thing, over: true, sentences: [{ text: 'All of it.', ids: ['d', 'a'] }], left: ['b', 'c'] }));
    expect(written(doc, 'gone', ['a'], four, open())).toEqual(doc);
  });

  it('without a usable answer they are left as they are', () => {
    const next = written(doc, 'fellside', ['a', 'b', 'c', 'd'], undefined, open());
    expect(next.things[0]).toMatchObject({ sentences: [], unseen: [] });
    expect(show(next, open())).toEqual({ sentences: [{ ids: ['d'] }, { ids: ['c'] }, { ids: ['b'] }, { ids: ['a'] }], more: [], told: [] });
    expect(workIn(next, open())).toEqual(NOTHING);
  });

  it('an answer from before a Forget', () => {
    const answer = { sentences: [{ text: 'X', ids: ['a'] }, { text: 'Y', ids: ['c'] }], left: [], over: false };
    const next = written(doc, 'fellside', ['a', 'c'], answer, open());
    expect(texts(next, open({ forgotten: ['a'] }))).toEqual(['Y']);
    expect(texts(next, open())).toEqual(['X', 'Y']);
  });

  it('typed while the pass was writing', () => {
    const typed = corrected(doc, ['c'], ['n'], 'Tom runs the account.');
    const next = written(typed, 'fellside', ['a', 'b', 'c', 'd'], four, open());
    expect(texts(next, open({ replaced: { c: 'n' } }, [N]))).toEqual(['Tom runs the account.', 'One.', 'Two.', 'Four.']);
    expect(next.typed).toEqual(['n']);
  });

  it('Undo while it is being written', () => {
    const undone = takenBack(corrected(doc, ['c'], ['n'], 'Tom runs the account.'), ['n']);
    const answer = { sentences: [{ text: 'New.', ids: ['a', 'b', 'd'] }], left: [], over: false };
    // The pass read them before the Undo.
    const next = written(undone, 'fellside', ['a', 'b', 'd'], answer, open({ replaced: { c: 'n' } }, [N]));
    const today = open({ forgotten: ['n'] }, [N]);
    expect(texts(next, today)).toEqual(['Maria runs the account.', 'New.']);
    expect(workIn(next, today)).toEqual(NOTHING);
  });

  it('saved after the rows were read', () => {
    const typed = corrected(doc, ['d'], ['n'], 'unused');
    const mine = written(typed, 'fellside', ['n'], { sentences: [{ text: 'N.', ids: ['n'] }], left: [], over: false }, open({ replaced: { d: 'n' } }, [N]));
    const next = written(mine, 'fellside', ['a', 'b', 'c'], { ...four, sentences: four.sentences.slice(0, 3) }, open());
    expect(next.things[0]!.sentences.map((s) => s.text)).toEqual(['N.', 'One.', 'Two.', 'Three.']);
  });

  it('taken back after a write merged it with another', () => {
    const typed = corrected(doc, ['c'], ['n'], 'Tom runs the account.');
    const merged = written(typed, 'fellside', ['n', 'd'], { sentences: [{ text: 'Merged.', ids: ['n', 'd'] }], left: [], over: false }, open({ replaced: { c: 'n' } }, [N]));
    expect(placesIn(merged)).toMatchObject({ n: ['Fellside: Merged.'], d: ['Fellside: Merged.'] });
    const next = takenBack(merged, ['n']);
    expect(placesIn(next)).toMatchObject({ d: ['Fellside: unseen'] });
    expect(placesIn(next).n).toBeUndefined();
    expect(next.things[0]!.sentences.map((s) => s.text)).not.toContain('Merged.');
  });

  it('taken back, then un-forgotten', () => {
    const undone = takenBack(corrected(doc, ['c'], ['n'], 'Tom runs the account.'), ['n']);
    const homes = new Map<string, Home>([['n', { thing: 'fellside' }]]);
    const rows = open({}, [N]);
    expect(fileNew(undone, homes, rows)).toEqual(undone);
    const back = unforgot(undone, ['n']);
    expect(workIn(back, rows).fresh).toEqual(['n']);
    expect(placesIn(fileNew(back, homes, rows)).n).toEqual(['Fellside: unseen']);
  });

  it('erased while it was being written', () => {
    const next = written(without(doc, new Set(['a']), rowsOf(FELLSIDE.slice(1))), 'fellside', ['a', 'b'], { sentences: [{ text: 'X', ids: ['a', 'b'] }], left: [], over: false }, open());
    expect(placesIn(next)).toEqual({ b: ['Fellside: unseen'], c: ['Fellside: Maria runs the account.'], d: ['Fellside: left'] });
  });

  it('an answer that names a memory twice never gives it two places', () => {
    const answer = { sentences: [{ text: 'X', ids: ['a', 'a'] }, { text: 'Y', ids: ['b', 'c'] }, { text: 'Z', ids: ['c', 'd'] }], left: [], over: false };
    const next = written(doc, 'fellside', ['a', 'b', 'c', 'd'], answer, open());
    expect(placesIn(next)).toEqual({ a: ['Fellside: unseen'], b: ['Fellside: Y'], c: ['Fellside: Y'], d: ['Fellside: unseen'] });
  });

  it('for search only by the time it is written', () => {
    const aside = checkedTyped({ ...doc, typed: ['c'] }, ['c'], new Set(['c']));
    const next = written(aside, 'fellside', ['a', 'b', 'c', 'd'], four, open());
    expect(placesIn(next)).toMatchObject({ c: ['Fellside: aside'], a: ['Fellside: One.'] });
  });

  it('brought back', () => {
    const answer = { sentences: [{ text: 'B alone.', ids: ['b'] }], left: ['d'], over: false };
    const between = written(doc, 'fellside', ['b', 'c', 'd'], { ...answer, sentences: [...answer.sentences, { text: 'C.', ids: ['c'] }] }, open({ forgotten: ['a'] }));
    expect(show(between, open())!.more).toEqual(['d', 'a']);
    expect(workIn(between, open())).toEqual({ ...NOTHING, toWrite: ['fellside'] });
    // Nothing was written in between.
    expect(texts(doc, open())).toEqual(['Fellside renews in March.', 'Maria runs the account.']);
    expect(workIn(doc, open())).toEqual(NOTHING);

    // A sentence of its own waits for it, whatever is written meanwhile.
    const alone = written(doc, 'fellside', ['a', 'b', 'd'], { ...answer, sentences: [{ text: 'A and B.', ids: ['a', 'b'] }] }, open({ forgotten: ['c'] }));
    for (const next of [doc, alone]) {
      expect(texts(next, open())).toContain('Maria runs the account.');
      expect(workIn(next, open())).toEqual(NOTHING);
    }
  });

  it("hidden sentences don't pile up", () => {
    const more: ExportFact[] = [];
    const replaced: Record<string, string> = {};
    let next = docOf(thingOf({ name: 'Fellside', sentences: [{ text: 'Maria runs the account.', ids: ['c'] }] }));
    let before = 'c';
    const ids = Array.from({ length: 12 }, (_, i) => `n${i + 1}`);
    for (const id of ids) {
      more.push(row(id, 10 + more.length, `fellside | account | ${id} runs it`));
      replaced[before] = id;
      next = corrected(next, [before], [id], `${id} runs it.`);
      next = written(next, 'fellside', [id], { sentences: [{ text: `${id} runs the account.`, ids: [id] }], left: [], over: false }, open({ replaced }, more));
      before = id;
    }
    const text = 'n12 runs the account.';
    // The older ones keep a place, each only one: the name can come from them, and an Undo can bring them back.
    expect(next).toEqual({
      ...docOf(thingOf({ name: 'Fellside', sentences: [{ text, ids: ['n12'] }], unseen: ['c', ...ids.slice(0, -1)] })),
      typed: ids,
    });
    const rows = open({ replaced }, more);
    expect(show(next, rows)).toEqual({ sentences: [{ text, ids: ['n12'] }], more: [], told: [] });
    expect(workIn(next, rows)).toMatchObject({ toPart: [], toWrite: [], typed: ['n12'] });
  });

  it('what was replaced stays in the thing, out of sight, and an Undo finds it there', () => {
    const more = [row('t', 5, 'assistant | told_user | the contract is ready'), row('p', 6, 'fellside | contact_health | ill'), N, row('u', 8, 'fellside | phone | none')];
    const replaced = { c: 'n', d: 'n', u: 'n', t: 'n', p: 'n' };
    const typed = corrected(docOf({ ...thing, unseen: ['u'], told: ['t'], aside: ['p'] }), ['c'], ['n'], 'Tom runs the account.');
    const next = written(typed, 'fellside', ['a', 'b', 'n'], { sentences: [{ text: 'New.', ids: ['n'] }], left: ['a', 'b'], over: false }, open({ replaced }, more));
    expect(next.things).toEqual([{ ...thing, sentences: [{ text: 'New.', ids: ['n'] }], left: ['d', 'a', 'b'], unseen: ['u', 'c'], told: ['t'], aside: ['p'] }]);
    expect(show(next, open({ replaced }, more))).toEqual({ sentences: [{ text: 'New.', ids: ['n'] }], more: ['b', 'a'], told: [] });
    // Never a private one among the others, also once it is back.
    expect(show(takenBack(next, ['n']), open({ forgotten: ['n'] }, more))).toMatchObject({ sentences: [{ ids: ['u'] }, { ids: ['d'] }, { ids: ['c'] }, { ids: ['b'] }], more: ['a'], told: ['t'] });
  });

  it('after the Undo of a correction that was written already, the old one gets its sentence back', () => {
    const checked = checkedTyped(corrected(doc, ['c'], ['n'], 'Tom runs the account.'), ['n'], new Set());
    const answer = { sentences: [{ text: 'Fellside renews in March.', ids: ['a', 'b'] }, { text: 'Tom runs the account.', ids: ['n'] }], left: ['d'], over: false };
    const undone = takenBack(written(checked, 'fellside', ['a', 'b', 'd', 'n'], answer, open({ replaced: { c: 'n' } }, [N])), ['n']);
    const rows = open({ forgotten: ['n'] }, [N]);
    expect(show(undone, rows)).toEqual({ sentences: [{ text: 'Fellside renews in March.', ids: ['a', 'b'] }], more: ['d', 'c'], told: [] });
    expect(workIn(undone, rows)).toEqual({ ...NOTHING, toWrite: ['fellside'] });
  });
});

describe('a correction', () => {
  const at = (more: Partial<PageThing>): PagesDoc => ({ ...docOf({ ...thing, ...more }), loose: ['l'] });
  const MORE = [
    row('t', 5, 'assistant | told_user | Fellside is in Leeds'),
    row('p', 6, 'fellside | contact_health | Maria is ill'),
    row('l', 7, 'dentist | appointment | Monday'),
    row('u', 8, 'fellside | phone | none'),
    row('n', 9, 'fellside | note | typed by a person', { provenance: 'human' }),
    row('n2', 9, 'fellside | note | typed with it', { provenance: 'human' }),
  ];
  const before = at({ told: ['t'], aside: ['p'], unseen: ['u'] });

  it.each([
    ['a whole sentence', ['a', 'b'], 'Fellside: Typed.', true],
    ['half of one', ['b'], 'Fellside: unseen', true],
    ['one in left', ['d'], 'Fellside: left', true],
    ['one in unseen', ['u'], 'Fellside: unseen', true],
    ['one in told', ['t'], 'Fellside: left', true],
    ['one in aside', ['p'], 'Fellside: aside', false],
    ['one for search only', ['l'], 'loose', false],
  ])('%s', (_what, old, place, isTyped) => {
    const still = { forgotten: ['n', 'n2'] };
    const next = corrected(before, old, ['n', 'n2'], 'Typed.');
    expect(placesIn(next)).toEqual({ ...placesIn(before), n: [place], n2: [place] });
    expect(next.typed).toEqual(isTyped ? ['n', 'n2'] : []);
    // And its Undo leaves nothing.
    const undone = takenBack(next, ['n', 'n2']);
    const { things } = before;
    // One for search only isn't waiting for a check, so here the thing is asked for its name from now on.
    const lost = !isTyped && place !== 'loose';
    expect(undone).toEqual({ ...before, things: [{ ...things[0]!, lost }], undone: ['n', 'n2'] });
    expect(show(undone, open(still, MORE))).toEqual(show(before, open(still, MORE)));
  });

  it('the new sentence stands where the old one did', () => {
    const next = corrected(before, ['b', 'a'], ['n'], 'Typed.');
    // Right after it, so that it is there again after an Undo.
    expect(next.things[0]!.sentences.map((s) => s.text)).toEqual(['Fellside renews in March.', 'Typed.', 'Maria runs the account.']);
    const rows = open({ replaced: { a: 'n', b: 'n' }, forgotten: ['n2'] }, MORE);
    expect(show(next, rows)!.sentences).toEqual([{ text: 'Typed.', ids: ['n'] }, { text: 'Maria runs the account.', ids: ['c'] }]);
  });

  it('of something with no place, or in none that is left, changes nothing', () => {
    expect(corrected(before, ['x'], ['n'], 'Typed.')).toEqual(before);
    // The first one that has a place says where.
    expect(placesIn(corrected(before, ['x', 'p', 'd'], ['n'], 'Typed.')).n).toEqual(['Fellside: aside']);
  });

  it('never gives a memory a second place', () => {
    expect(corrected(before, ['c'], ['d'], 'Typed.')).toEqual(before);
    const undone = { ...before, undone: ['n'] };
    expect(corrected(undone, ['c'], ['n'], 'Typed.')).toEqual(undone);
    expect(corrected(before, ['c'], [], 'Typed.')).toEqual(before);
  });

  it('two saved together, and one of them private', () => {
    const next = corrected(before, ['c'], ['n', 'n2'], 'Typed.');
    const checked = checkedTyped(next, ['n', 'n2'], new Set(['n2']));
    expect(placesIn(checked)).toMatchObject({ n: ['Fellside: aside'], n2: ['Fellside: aside'], c: ['Fellside: Maria runs the account.'] });
    expect(checked.typed).toEqual([]);
    expect(checked.things[0]!.sentences).toEqual(thing.sentences);
  });

  it('that is fine stays where it is', () => {
    const next = corrected(before, ['c'], ['n'], 'Typed.');
    expect(next.typed).toEqual(['n']);
    expect(checkedTyped(next, ['n'], new Set())).toEqual({ ...next, typed: [] });
    expect(checkedTyped(next, ['x'], new Set(['x', 'n']))).toEqual(next);
  });

  it('that is private takes no other memory off the page', () => {
    const typed = corrected(before, ['c'], ['n'], 'Typed.');
    const rows = open({ replaced: { c: 'n' } }, MORE);
    const merged = written(typed, 'fellside', ['n', 'd'], { sentences: [{ text: 'Merged.', ids: ['n', 'd'] }], left: [], over: false }, rows);
    expect(placesIn(checkedTyped(merged, ['n'], new Set(['n'])))).toMatchObject({ n: ['Fellside: aside'], d: ['Fellside: unseen'] });
  });
});

describe('forgetting a whole thing', () => {
  it('keeps its name for the Undo, which brings everything back', () => {
    const next = forgotThing(doc, 'fellside', ['a', 'b', 'c', 'd'], day(20));
    expect(next).toEqual({ ...doc, forgotten: [{ at: day(20), thing: 'Fellside', ids: ['a', 'b', 'c', 'd'] }] });
    expect(forgotThing(doc, 'gone', ['a'], day(20))).toEqual(doc);
    expect(unforgot(next, ['x'])).toEqual(next);
    expect(unforgot(next, ['c'])).toEqual(doc);
  });
});

describe('an erase', () => {
  it('takes the ids out of every list, and what is empty then goes', () => {
    const before: PagesDoc = {
      ...docOf({ ...thing, unseen: ['e'], told: ['f'], aside: ['g'] }, thingOf({ name: 'Other', left: ['h'] }), thingOf({ name: 'Priya', left: ['i'] })),
      loose: ['l', 'm'],
      typed: ['e', 'c'],
      undone: ['o', 'q'],
      forgotten: [
        { at: day(20), thing: 'Other', ids: ['h'] },
        { at: day(21), thing: 'Fellside', ids: ['a', 'b'] },
        { at: day(22), thing: 'Priya', ids: ['i'] },
      ],
    };
    const ids = new Set(['a', 'd', 'e', 'f', 'g', 'h', 'm', 'o']);
    // "Forget all of" was one moment: when one of its memories is erased, the others are past their time too.
    expect(without(before, ids, rowsOf(FELLSIDE.filter(({ id }) => !ids.has(id))))).toEqual({
      ...docOf({ ...thing, lost: true, sentences: [thing.sentences[1]!], left: [], unseen: ['b'] }, thingOf({ name: 'Priya', left: ['i'] })),
      loose: ['l'],
      typed: ['c'],
      undone: ['q'],
      forgotten: [{ at: day(22), thing: 'Priya', ids: ['i'] }],
    });
    expect(without(before, new Set(['x']), open())).toEqual(before);
  });

  it('of the last one takes the name along', () => {
    expect(without(docOf(thingOf({ name: 'Harrow takeover', left: ['a', 'b'] })), new Set(['a', 'b']), rowsOf([]))).toEqual(emptyPages('own'));
  });
});

describe('the stored document', () => {
  const KEY = 'memory:pages:agent%2F1';
  const setup = (): { bus: HookBus; ctx: AgentContext; values: Map<string, Uint8Array>; put: (value: unknown) => void } => {
    const bus = new HookBus();
    const { values } = registerNoteStorage(bus);
    const ctx = makeAgentContext({ sessionId: 's', agentId: 'agent/1', userId: 'user-alice' });
    const put = (value: unknown): void =>
      void values.set(KEY, new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)));
    return { bus, ctx, values, put };
  };
  const full: PagesDoc = {
    ...docOf({ ...thing, over: true, lost: true, unseen: ['e'], told: ['t'], aside: ['p'] }, thingOf({ id: 'was', name: '', left: ['f'] })),
    loose: ['l'],
    typed: ['e'],
    undone: ['o'],
    forgotten: [{ at: day(20), thing: 'Harrow', ids: ['x', 'y'] }],
  };

  it('comes back as it was saved, under the key of its agent', async () => {
    const { bus, ctx, values } = setup();
    expect(await readPagesDoc(bus, ctx, 'agent/1')).toBeUndefined();
    await changePagesDoc(bus, ctx, 'agent/1', (now) => {
      expect(now).toBeUndefined();
      return full;
    });
    expect([...values.keys()]).toEqual([KEY]);
    expect(await readPagesDoc(bus, ctx, 'agent/1')).toEqual(full);
    expect(await readPagesDoc(bus, ctx, 'agent/1', 'own')).toEqual(full);
    expect(await readPagesDoc(bus, ctx, 'agent/2')).toBeUndefined();
    await deletePagesDoc(bus, ctx, 'agent/1');
    expect([...values]).toEqual([]);
    expect(await readPagesDoc(bus, ctx, 'agent/1')).toBeUndefined();
  });

  it('a document that is damaged, of another version or for another audience reads as none', async () => {
    const { bus, ctx, values, put } = setup();
    const { v: _v, ...noVersion } = full;
    const damaged: unknown[] = [
      '{"v":1,',
      'null',
      '[]',
      noVersion,
      { ...full, v: 2 },
      { ...full, audience: 'everyone' },
      { ...full, things: {} },
      { ...full, things: [null] },
      ...['id', 'name', 'topic', 'over', 'lost', 'sentences', 'left', 'unseen', 'told', 'aside'].map((field) => ({
        ...full,
        things: [{ ...full.things[0]!, [field]: 7 }],
      })),
      { ...full, things: [{ ...full.things[0]!, topic: 'finance' }] },
      { ...full, audience: 'shared', things: [{ ...full.things[0]!, topic: 'you' }] },
      { ...full, things: [{ ...full.things[0]!, sentences: [{ text: 'On nothing.', ids: [] }] }] },
      { ...full, things: [{ ...full.things[0]!, sentences: [{ text: 1, ids: ['a'] }] }] },
      { ...full, things: [{ ...full.things[0]!, left: ['d', 3] }] },
      // An id in two places.
      { ...full, loose: ['a'] },
      ...['loose', 'typed', 'undone', 'forgotten'].map((field) => ({ ...full, [field]: [7] })),
      ...['at', 'thing', 'ids'].map((field) => ({ ...full, forgotten: [{ ...full.forgotten[0]!, [field]: 7 }] })),
    ];
    for (const value of damaged) {
      put(value);
      expect(await readPagesDoc(bus, ctx, 'agent/1'), JSON.stringify(value)).toBeUndefined();
    }
    put(full);
    expect(await readPagesDoc(bus, ctx, 'agent/1', 'shared')).toBeUndefined();
    put({ ...full, audience: 'shared' });
    expect(await readPagesDoc(bus, ctx, 'agent/1', 'shared')).toEqual({ ...full, audience: 'shared' });
    // A field nobody knows doesn't come along.
    put({ ...full, value: 'x', things: full.things.map((one) => ({ ...one, value: 'x' })) });
    expect(await readPagesDoc(bus, ctx, 'agent/1')).toEqual(full);
    // Whatever was there, a change starts from nothing.
    put('{"v":1,');
    await changePagesDoc(bus, ctx, 'agent/1', (now) => (now === undefined ? emptyPages('shared') : undefined));
    expect(JSON.parse(new TextDecoder().decode(values.get(KEY)))).toEqual(emptyPages('shared'));
  });

  it('a store that fails is not an empty one', async () => {
    const bus = new HookBus();
    const ctx = makeAgentContext({ sessionId: 's', agentId: 'agent-1', userId: 'user-alice' });
    let writes = 0;
    bus.registerService('storage:get', 'test-store', async () => {
      throw new Error('storage unavailable');
    });
    bus.registerService('storage:set', 'test-store', async () => void (writes += 1));
    await expect(readPagesDoc(bus, ctx, 'agent-1')).rejects.toThrow('storage unavailable');
    await expect(changePagesDoc(bus, ctx, 'agent-1', () => emptyPages('own'))).rejects.toThrow('storage unavailable');
    expect(writes).toBe(0);
  });

  it('two changes at once both land', async () => {
    const { bus, ctx } = setup();
    const addLoose = (id: string) => (now: PagesDoc | undefined): PagesDoc => {
      const from = now ?? emptyPages('own');
      return { ...from, loose: [...from.loose, id] };
    };
    await Promise.all([
      changePagesDoc(bus, ctx, 'agent/1', addLoose('a')),
      changePagesDoc(bus, ctx, 'agent/1', addLoose('b')),
      changePagesDoc(bus, ctx, 'agent/1', addLoose('c')),
    ]);
    expect((await readPagesDoc(bus, ctx, 'agent/1'))!.loose).toEqual(['a', 'b', 'c']);
    // A delete waits its turn, so no change that has read the document writes it back.
    await Promise.all([changePagesDoc(bus, ctx, 'agent/1', addLoose('d')), deletePagesDoc(bus, ctx, 'agent/1')]);
    expect(await readPagesDoc(bus, ctx, 'agent/1')).toBeUndefined();
  });

  it('a change that answers nothing, or throws, writes nothing', async () => {
    const { bus, ctx, put } = setup();
    put(full);
    await changePagesDoc(bus, ctx, 'agent/1', () => undefined);
    await expect(
      changePagesDoc(bus, ctx, 'agent/1', () => {
        throw new Error('stopped');
      }),
    ).rejects.toThrow('stopped');
    expect(await readPagesDoc(bus, ctx, 'agent/1')).toEqual(full);
  });
});
