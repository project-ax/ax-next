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
import { topicsFor, type TopicId } from '../pages-topics.js';
import { isForgotten, isRetracted, rementionedSlotRows } from '../profile.js';
import { randomBelow } from './forgotten-pairs.js';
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
  const named = (name: string): PagesDoc => docOf(thingOf({ id: 'h', name, left: ['a', 'b'] }));

  it('the name goes with what gave it away', () => {
    for (const now of [{ forgotten: ['a'] }, { neverRight: ['a'] }]) {
      const rows = rowsOf(HARROW, now);
      expect(show(named('Harrow takeover'), rows)).toBeUndefined();
      expect(workIn(named('Harrow takeover'), rows)).toEqual({ ...NOTHING, fresh: ['b'], toPart: ['h'] });
      expect(show(named('Harrow'), rows)).toEqual({ sentences: [{ ids: ['b'] }], more: [], told: [] });
      expect(workIn(named('Harrow'), rows)).toEqual(NOTHING);
    }
    expect(show(named('Harrow takeover'), rowsOf(HARROW))).toBeDefined();
    // What was replaced is only past: nobody asked for it to go.
    expect(show(named('Harrow takeover'), rowsOf(HARROW, { replaced: { a: 'x' } }))).toBeDefined();
  });

  it.each([
    ['Harrow TAKEOVERS', false, 'any case, by the first five letters'],
    ['Harrow plan', false, 'the relation counts too'],
    ['Quillbrook’s Harrow', false, 'and any word of the value'],
    ['Harrow by', true, 'two letters are no word'],
    ['The new Harrow team', true, 'these small words give nothing away'],
    ['Harrow merger', true, 'a word that no memory has'],
  ])('%s stands: %s, %s', (name, stands) => {
    const rows = rowsOf([...HARROW, row('c', 3, 'harrow | note | the new team by the river')], { forgotten: ['a', 'c'] });
    expect(nameStands(thingOf({ name, left: ['a', 'b', 'c'] }), rows)).toBe(stands);
  });

  it('counts what the agent told, and what is for search only', () => {
    const rows = rowsOf(HARROW, { forgotten: ['a'] });
    expect(nameStands(thingOf({ name: 'Harrow takeover', left: ['b'], aside: ['a'] }), rows)).toBe(false);
    expect(nameStands(thingOf({ name: 'Harrow takeover', left: ['b'], told: ['a'] }), rows)).toBe(false);
    const both = rowsOf([...HARROW, row('c', 3, 'assistant | told_user | the takeover is off')], { forgotten: ['a'] });
    expect(nameStands(thingOf({ name: 'Harrow takeover', left: ['a', 'b'], told: ['c'] }), both)).toBe(true);
  });

  it('a name in a script without spaces', () => {
    const rows = rowsOf(
      [row('a', 1, '収購 | plan | Quillbrook'), row('b', 2, '収購 | date | March')],
      { forgotten: ['a'] },
    );
    const before = docOf(thingOf({ id: 'h', name: '収購計画', left: ['a', 'b'] }));
    expect(show(before, rows)).toBeUndefined();
    const work = workIn(before, rows);
    expect(work).toEqual({ ...NOTHING, fresh: ['b'], toPart: ['h'] });
    const parted = partThings(before, work.toPart);
    const filed = fileNew(parted, new Map<string, Home>([['b', { name: '収購計画', topic: 'projects' }]]), rows);
    const after = written(filed, filed.things[0]!.id, ['b'], undefined, rows);
    expect(show(after, rows)).toEqual({ sentences: [{ ids: ['b'] }], more: [], told: [] });
    expect(workIn(after, rows)).toEqual(NOTHING);
  });

  it.each(['แผนการ', 'แผน Harrow', 'ແຜນ', 'ផែនការ', 'အစီအစဉ်', 'かいしゃ', 'カイシャ'])('%s has no words to compare', (name) => {
    expect(nameStands(thingOf({ name, left: ['a', 'b'] }), rowsOf(HARROW))).toBe(true);
    expect(nameStands(thingOf({ name, left: ['a', 'b'] }), rowsOf(HARROW, { forgotten: ['a'] }))).toBe(false);
    expect(nameStands(thingOf({ name, left: ['a', 'b'] }), rowsOf(HARROW, { neverRight: ['a'] }))).toBe(false);
  });

  it.each([
    ['Budget 2027', 'the board agreed on 2027', 'budget | note | for 2027 only'],
    ['Q3 launch', 'moved to Q3', 'launch | note | not before q3'],
    ['Team of 47', '47 people by May', 'team | size | 47'],
  ])('%s: a number in a name can give something away too', (name, says, again) => {
    const about = name.replace(/ ?(?:2027|Q3|of 47) ?/, '');
    const rows = [row('a', 1, `${about} | plan | ${says}`), row('b', 2, `${about} | owner | Priya`)];
    const filed = docOf(thingOf({ id: 'h', name, left: ['a', 'b'] }));
    const forgotten = rowsOf(rows, { forgotten: ['a'] });
    expect(show(filed, rowsOf(rows))).toBeDefined();
    expect(show(filed, forgotten)).toBeUndefined();
    expect(workIn(filed, forgotten)).toEqual({ ...NOTHING, fresh: ['b'], toPart: ['h'] });
    expect(without(filed, new Set(['a']), forgotten)).toEqual(emptyPages('own'));
    // It stands while a live memory says the number too.
    const more = docOf(thingOf({ id: 'h', name, left: ['a', 'b', 'c'] }));
    const said = rowsOf([...rows, row('c', 3, again)], { forgotten: ['a'] });
    expect(show(more, said)!.sentences.map((s) => s.ids)).toEqual([['c'], ['b']]);
    expect(workIn(more, said)).toEqual(NOTHING);
    expect(without(more, new Set(['a']), said).things.map((t) => t.name)).toEqual([name]);
  });

  it('two numbers that begin alike are two numbers', () => {
    const rows = rowsOf([row('a', 1, 'invoice | number | 4829117'), row('b', 2, 'invoice | number | 4829118')], { forgotten: ['a'] });
    const named = (name: string): PageThing => thingOf({ name, left: ['a', 'b'] });
    expect(nameStands(named('Invoice 4829117'), rows)).toBe(false);
    expect(nameStands(named('Invoice 4829118'), rows)).toBe(true);
  });

  it('is the same word however its accents are written', () => {
    // One letter, and a letter with an accent after it, as some computers paste it.
    const rows = rowsOf([row('a', 1, 'harrow | supplier | Ame\u0301lie'), row('b', 2, 'harrow | renewal | March')], { forgotten: ['a'] });
    expect(nameStands(thingOf({ name: 'Harrow and Am\u00e9lie', left: ['a', 'b'] }), rows)).toBe(false);
  });

  it('is compared word by word where the script has spaces', () => {
    const rows = rowsOf([row('a', 1, 'मीना | योजना | अधिग्रहण'), row('b', 2, 'मीना | तारीख | मार्च')], { forgotten: ['a'] });
    expect(nameStands(thingOf({ name: 'मीना', left: ['a', 'b'] }), rows)).toBe(true);
    expect(nameStands(thingOf({ name: 'मीना अधिग्रहण', left: ['a', 'b'] }), rows)).toBe(false);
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

  it('a thing that is taken apart gives up its memories, and what waits for a check', () => {
    const other = thingOf({ name: 'Priya', left: ['e'] });
    const before = { ...docOf(thing, other), typed: ['c', 'e'], loose: ['f'] };
    expect(partThings(before, ['fellside', 'gone'])).toEqual({ ...docOf(other), typed: ['e'], loose: ['f'] });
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
    const rows = open({ forgotten: ['a'] });
    const next = written(without(doc, new Set(['a']), rows), 'fellside', ['a', 'b'], { sentences: [{ text: 'X', ids: ['a', 'b'] }], left: [], over: false }, open());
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
    for (const id of ['n1', 'n2', 'n3']) {
      more.push(row(id, 10 + more.length, `fellside | account | ${id} runs it`));
      replaced[before] = id;
      next = corrected(next, [before], [id], `${id} runs it.`);
      next = written(next, 'fellside', [id], { sentences: [{ text: `${id} runs the account.`, ids: [id] }], left: [], over: false }, open({ replaced }, more));
      before = id;
    }
    expect(next.things).toEqual([thingOf({ name: 'Fellside', sentences: [{ text: 'n3 runs the account.', ids: ['n3'] }] })]);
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
    expect(undone).toEqual({ ...before, undone: ['n', 'n2'] });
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
  const HARROW = [row('a', 1, 'harrow | plan | takeover by Quillbrook'), row('b', 2, 'harrow | renewal | March')];

  it('takes the ids out of every list, and what is empty then goes', () => {
    const rows = open({ forgotten: ['a', 'd', 'e', 'f', 'g', 'h'] }, ['e', 'f', 'g', 'h'].map((id) => row(id, 5, 'fellside | note | x')));
    const before: PagesDoc = {
      ...docOf({ ...thing, unseen: ['e'], told: ['f'], aside: ['g'] }, thingOf({ name: 'Other', left: ['h'] }), thingOf({ name: 'Empty' })),
      loose: ['l', 'm'],
      typed: ['e', 'c'],
      undone: ['o', 'q'],
      forgotten: [
        { at: day(20), thing: 'Other', ids: ['h'] },
        { at: day(21), thing: 'Fellside', ids: ['a', 'b'] },
      ],
    };
    expect(without(before, new Set(['a', 'd', 'e', 'f', 'g', 'h', 'm', 'o']), rows)).toEqual({
      ...docOf({ ...thing, sentences: [thing.sentences[1]!], left: [], unseen: ['b'] }),
      loose: ['l'],
      typed: ['c'],
      undone: ['q'],
      forgotten: [{ at: day(21), thing: 'Fellside', ids: ['b'] }],
    });
  });

  it('takes a name apart that only the erased memory explains', () => {
    const named = (name: string): PagesDoc => docOf(thingOf({ name, left: ['a', 'b'] }));
    for (const now of [{ forgotten: ['a'] }, { forgotten: ['a', 'b'] }]) {
      const rows = rowsOf(HARROW, now);
      expect(without(named('Harrow takeover'), new Set(['a']), rows)).toEqual(emptyPages('own'));
      expect(without(named('Harrow'), new Set(['a']), rows)).toEqual(docOf(thingOf({ name: 'Harrow', left: ['b'] })));
      expect(without(named('収購計画'), new Set(['a']), rows)).toEqual(emptyPages('own'));
      // It lost nothing.
      expect(without(named('収購計画'), new Set(['x']), rows)).toEqual(named('収購計画'));
      expect(without(named('Harrow takeover'), new Set(['x']), rows)).toEqual(named('Harrow takeover'));
    }
  });
});

/**
 * Random histories. A person and a chat change memories while filings, writes
 * and checks are out, which use the rows from when they began. What has to hold
 * is written down here from the rules, without asking the code: only what a
 * step does to the document is the code's.
 */

/** The last two begin alike, and are two numbers. */
const NUMBERS = ['2027', 'q3', '4829117', '4829118'];
const SAID = ['harrow', 'fellside', 'takeover', 'renewal', 'audit', 'merger', 'pilot', 'layoffs', 'quillbrook', ...NUMBERS];
/** Every word a name here can have. None is in another, and no two without a digit share their first five letters. */
const TELLING = [...SAID, 'priya', 'assistant', 'nothing', 'much'];
const NO_SPACES = '収購計画';

/** Something a pass has out. `asked` is what it asked about, once it did. */
interface Out {
  kind: 'file' | 'write' | 'check';
  since: number;
  rows: PageRows;
  asked?: { ids: string[]; thing?: string };
}

/** How often each hard case came up. A simulation in which nothing happens holds every rule. */
const tally = {
  changes: 0,
  /** Sentences in the document, added up over all changes. */
  sentences: 0,
  /** While a write was out, about its own thing. */
  forgottenMeanwhile: 0,
  correctedMeanwhile: 0,
  undoneMeanwhile: 0,
  erased: 0,
  parted: 0,
  joinedHidden: 0,
};

function live(seed: number, changes: number): void {
  const below = randomBelow(seed);
  const pick = <T>(from: readonly T[]): T => from[below(from.length)]!;
  const some = <T>(from: readonly T[], oneIn = 2): T[] => from.filter(() => below(oneIn) === 0);
  const maybe = (oneIn: number): boolean => below(oneIn) === 0;

  let now = 0;
  let made = 0;
  let pages = emptyPages('own');
  const store = new Map<string, ExportFact>();
  const erased = new Set<string>();
  /** What each sentence was written from. No two have the same text. */
  const writtenFrom = new Map<string, string>();
  const fixes: { saved: string[] }[] = [];
  const out: Out[] = [];
  const steps: string[] = [];
  const hold = (holds: boolean, what: () => string): void => {
    if (!holds) throw new Error(what());
  };

  const stored = (): ExportFact[] => [...store.values()];
  const liveNow = (): Set<string> => {
    const all = stored();
    const inUse = all.filter((one) => one.until === undefined);
    const hidden = rementionedSlotRows(inUse, all);
    return new Set(inUse.filter((one) => !hidden.has(one)).map((one) => one.id));
  };
  const own = (t: PageThing): string[] => [...t.sentences.flatMap((s) => s.ids), ...t.left, ...t.unseen];
  const all = (t: PageThing): string[] => [...own(t), ...t.told, ...t.aside];
  const placed = (of: PagesDoc): string[] => [...of.things.flatMap(all), ...of.loose];
  const names = (word: string, ids: readonly string[]): boolean =>
    ids.some((id) => {
      const { about, relation, value } = store.get(id)!;
      return `${about} ${relation} ${value}`.includes(word);
    });
  const takenAway = (id: string): boolean => isForgotten(store.get(id)!) || isRetracted(store.get(id)!);
  /** Whether the heading says something that only a memory someone took away does. */
  const tells = (t: PageThing, isLive: ReadonlySet<string>): boolean => {
    const gone = all(t).filter(takenAway);
    if (t.name === NO_SPACES) return gone.length > 0;
    const left = all(t).filter((id) => isLive.has(id));
    return TELLING.some((word) => t.name.toLowerCase().includes(word) && names(word, gone) && !names(word, left));
  };

  const add = (more: Partial<ExportFact> = {}): string => {
    const id = `m${(made += 1)}`;
    const inSlot = maybe(4);
    const about = inSlot ? 'priya' : pick(['harrow', 'fellside', 'priya', 'assistant']);
    const value = inSlot ? pick(['audit', 'pilot', 'merger']) : some(SAID, 4).join(' ') || 'nothing much';
    store.set(id, {
      id,
      about,
      relation: inSlot ? 'lives_in' : 'note',
      value,
      ...(inSlot ? { slot: 'lives_in' } : {}),
      when: new Date(T0 + now * 60_000).toISOString(),
      recordedAt: new Date(T0 + now * 60_000).toISOString(),
      provenance: pick(['extracted', 'agent', 'human']),
      ...more,
    });
    return id;
  };
  const close = (id: string, how: Partial<ExportFact> = {}): void =>
    void store.set(id, { ...store.get(id)!, until: new Date(T0 + now * 60_000).toISOString(), ...how });
  const reopen = (id: string): void => {
    const { until: _until, closedBy: _closedBy, neverTrue: _neverTrue, ...rest } = store.get(id)!;
    store.set(id, rest);
  };
  const sentence = (ids: string[]): { text: string; ids: string[] } => {
    const text = `Sentence ${writtenFrom.size + 1}.`;
    writtenFrom.set(text, [...ids].sort().join());
    return { text, ids };
  };
  const answerOn = (ids: readonly string[]): Written | undefined => {
    if (maybe(6)) return undefined;
    const mixed = ids.map((id) => ({ id, at: below(1000) })).sort((a, b) => a.at - b.at).map(({ id }) => id);
    const sentences: Written['sentences'] = [];
    while (mixed.length > 0 && sentences.length < 4 && !(sentences.length > 0 && maybe(4))) {
      sentences.push(sentence(mixed.splice(0, 1 + below(3))));
    }
    // Now and then it forgets to say which ones are left.
    return { sentences, left: maybe(5) ? [] : mixed, over: maybe(5) };
  };
  /** In a quiet pass a name comes from the memory itself, as the model's do. */
  const homeOf = (id: string, quiet: boolean): Home => {
    const isLive = liveNow();
    const showing = pages.things.filter((t) => all(t).some((one) => isLive.has(one)) && !tells(t, isLive));
    const at = quiet ? showing : pages.things;
    if (at.length > 0 && maybe(2)) return maybe(4) ? { thing: pick(at).id, aside: true } : { thing: pick(at).id };
    if (maybe(6)) return 'search';
    if (maybe(6)) return { name: NO_SPACES, topic: 'projects' };
    const { about, value } = store.get(id)!;
    const words = quiet || maybe(2) ? [about, ...value.split(' ')] : SAID;
    const name = [...new Set([pick(words), pick(words)])].join(' ');
    return { name: pick([name, name.toUpperCase(), `“${name}”`]), topic: pick<TopicId>(['projects', 'customers', 'you']) };
  };

  /** What must be true after any step. `mayGo`: the ids it takes out of the document on purpose. */
  const check = (before: PagesDoc, mayGo: ReadonlySet<string>): void => {
    const places = placed(pages);
    const has = new Set(places);
    const isLive = liveNow();
    hold(has.size === places.length, () => `an id has two places: ${places.filter((id, i) => places.indexOf(id) !== i).join()}`);
    for (const id of pages.typed) hold(has.has(id), () => `${id} is typed, and has no place`);
    for (const id of pages.undone) hold(!has.has(id), () => `${id} was taken back, and has a place`);
    for (const id of [...places, ...pages.typed, ...pages.undone, ...pages.forgotten.flatMap((one) => one.ids)]) {
      hold(!erased.has(id), () => `${id} was erased, and is back`);
    }
    for (const id of placed(before)) {
      // Only what was replaced goes by itself: a forgotten one waits for its Undo, and a wrong one keeps the name honest.
      hold(has.has(id) || mayGo.has(id) || store.get(id)?.closedBy !== undefined, () => `${id} has lost its place`);
    }
    for (const t of pages.things) {
      for (const { text, ids } of t.sentences) {
        hold(writtenFrom.get(text) === [...ids].sort().join(), () => `"${text}" stands on ${ids.join()}, and was written from ${writtenFrom.get(text)}`);
      }
      const agentSaidIt = (id: string): boolean => store.get(id)!.about === 'assistant' && store.get(id)!.provenance !== 'human';
      hold(t.told.every(agentSaidIt) && !own(t).some(agentSaidIt), () => `"${t.name}" mixes up what the agent told: ${t.told.join()}`);
      looks(t, isLive);
    }
    work(isLive);
  };

  /** What shows of a thing, by the rules. */
  const looks = (t: PageThing, isLive: ReadonlySet<string>): void => {
    const page = shown(t, pageRows(stored()));
    const theirs = all(t).filter((id) => isLive.has(id));
    const hides = theirs.length === 0 || tells(t, isLive);
    hold((page === undefined) === hides, () => `"${t.name}" ${hides ? 'shows' : 'does not show'}`);
    if (page === undefined) return;
    const onPage = [...page.sentences.flatMap((s) => s.ids), ...page.more];
    const expected = own(t).filter((id) => isLive.has(id));
    hold([...onPage].sort().join() === [...expected].sort().join(), () => `"${t.name}" shows ${onPage.join()}, and has ${expected.join()}`);
    hold([...page.told].sort().join() === t.told.filter((id) => isLive.has(id)).sort().join(), () => `"${t.name}" told ${page.told.join()}`);
    const whole = t.sentences.filter((s) => s.ids.every((id) => isLive.has(id)));
    hold(
      page.sentences.map((s) => s.text).join() ===
        (whole.length > 0 ? whole.slice(0, 4).map((s) => s.text) : page.sentences.map(() => undefined)).join() &&
        page.sentences.length === Math.min(4, whole.length || expected.length),
      () => `"${t.name}" says ${JSON.stringify(page.sentences)}`,
    );
    const ages = (whole.length > 0 ? page.more : onPage).map((id) => Date.parse(store.get(id)!.when));
    hold(ages.every((age, i) => i === 0 || age <= ages[i - 1]!), () => `"${t.name}" isn't newest first`);
  };

  /** What there is to do, by the rules. */
  const work = (isLive: ReadonlySet<string>): void => {
    const found = workIn(pages, pageRows(stored()));
    const anyLive = (ids: readonly string[]): boolean => ids.some((id) => isLive.has(id));
    const toPart = pages.things.filter((t) => anyLive(all(t)) && tells(t, isLive));
    const others = pages.things.filter((t) => !toPart.includes(t));
    const filed = new Set([...others.flatMap(all), ...pages.loose]);
    const expected = {
      fresh: [...isLive].filter((id) => !filed.has(id)).sort(),
      typed: pages.typed.filter((id) => isLive.has(id)).sort(),
      toPart: toPart.map((t) => t.id).sort(),
      toWrite: others
        .filter((t) => anyLive(t.unseen) || t.sentences.some((s) => anyLive(s.ids) && !s.ids.every((id) => isLive.has(id))))
        .map((t) => t.id)
        .sort(),
    };
    const got = Object.fromEntries(Object.entries(found).map(([what, ids]) => [what, [...ids].sort()]));
    hold(JSON.stringify(got) === JSON.stringify(expected), () => `to do: ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
  };

  /** One step of the document, checked. */
  const step = (what: string, next: PagesDoc, mayGo: Iterable<string> = []): void => {
    steps.push(what);
    const before = pages;
    const copy = JSON.stringify(before);
    pages = next;
    hold(JSON.stringify(before) === copy, () => 'the old document was changed');
    check(before, new Set(mayGo));
  };

  const begin = (kind: Out['kind']): void => {
    const rows = pageRows(stored());
    out.push({ kind, since: now, rows });
    steps.push(`a ${kind} begins`);
  };
  const partWhatTells = (rows: PageRows): void => {
    const { toPart } = workIn(pages, rows);
    if (toPart.length === 0) return;
    tally.parted += toPart.length;
    const theirs = pages.things.filter((t) => toPart.includes(t.id)).flatMap(all);
    step(`part ${toPart.length} things: ${theirs.join()}`, partThings(pages, toPart), theirs);
  };
  const ask = (job: Out): void => {
    if (job.kind === 'file') {
      partWhatTells(job.rows);
      job.asked = { ids: workIn(pages, job.rows).fresh };
    } else if (job.kind === 'check') {
      job.asked = { ids: workIn(pages, job.rows).typed };
    } else {
      const can = pages.things.filter((t) => own(t).some((id) => job.rows.live.has(id)));
      const { toWrite } = workIn(pages, job.rows);
      const due = can.filter((t) => toWrite.includes(t.id));
      const t = due.length > 0 && !maybe(4) ? pick(due) : can.length > 0 ? pick(can) : undefined;
      job.asked = t === undefined ? { ids: [] } : { ids: own(t).filter((id) => job.rows.live.has(id)), thing: t.id };
    }
    steps.push(`the ${job.kind} asks about ${job.asked.ids.join() || 'nothing'}`);
  };
  const file = (ids: readonly string[], rows: PageRows, quiet: boolean): void => {
    const homes = new Map(ids.map((id) => [id, homeOf(id, quiet)] as const));
    const isLive = liveNow();
    for (const home of homes.values()) {
      if (typeof home === 'object' && 'name' in home) {
        const same = pages.things.find((t) => t.name.replace(/[“”]/g, '').toLowerCase() === home.name.replace(/[“”]/g, '').toLowerCase());
        if (same !== undefined && !all(same).some((id) => isLive.has(id))) tally.joinedHidden += 1;
      }
    }
    step(`file ${JSON.stringify([...homes])}`, fileNew(pages, homes, rows));
  };
  const end = ({ kind, rows, asked }: Out): void => {
    const ids = asked!.ids;
    if (kind === 'file') {
      file(ids, rows, false);
    } else if (kind === 'check') {
      const offPage = some(ids, 3);
      const together = pages.things
        .flatMap((t) => t.sentences)
        .filter((s) => s.ids.some((id) => offPage.includes(id)))
        .flatMap((s) => s.ids.filter((id) => pages.typed.includes(id)));
      step(`check ${ids.join()}, off the page ${offPage.join()}`, checkedTyped(pages, ids, new Set(offPage)));
      const aside = pages.things.flatMap((t) => t.aside);
      hold(together.every((id) => aside.includes(id)), () => `${together.join()} were saved with the same words, and not all are aside`);
    } else if (asked!.thing !== undefined) {
      write(asked!.thing, ids, rows);
    }
  };
  const write = (thingId: string, ids: readonly string[], rows: PageRows): void => {
    const answer = answerOn(ids);
    const old = pages.things.find((t) => t.id === thingId);
    step(`write ${ids.join()}: ${JSON.stringify(answer)}`, written(pages, thingId, ids, answer, rows));
    if (old === undefined) return;
    const now = pages.things.find((t) => t.id === thingId)!;
    // Typed meanwhile, or waiting for its Undo: it is still there, and in front.
    const waits = old.sentences.filter((s) => !s.ids.some((id) => ids.includes(id) || store.get(id)!.closedBy !== undefined));
    const older = now.sentences.filter((s) => old.sentences.some((one) => one.text === s.text)).map((s) => s.text);
    hold(waits.every((s) => older.includes(s.text)), () => `one of ${waits.map((s) => s.text).join()} is gone`);
    hold(older.join() === now.sentences.slice(0, older.length).map((s) => s.text).join(), () => 'an older sentence is behind a new one');
    // And what the pass knows was replaced doesn't pile up.
    const over = all(now).filter((id) => !ids.includes(id) && rows.all.get(id)?.closedBy !== undefined && !pages.undone.includes(rows.all.get(id)!.closedBy!));
    hold(over.length === 0, () => `${over.join()} was replaced, and is still there`);
  };

  /** A person says it better, or a chat learns something newer, which tells the document nothing. */
  const replace = (olds: readonly string[], byPerson: boolean): void => {
    const saved = Array.from({ length: byPerson ? 1 + below(2) : 1 }, () => add(byPerson ? { provenance: 'human' } : {}));
    for (const id of olds) close(id, { closedBy: pick(saved) });
    fixes.push({ saved });
    if (!byPerson) return step(`learn ${saved.join()} instead of ${olds.join()}`, pages);
    const { text } = sentence(saved);
    step(`correct ${olds.join()} to ${saved.join()}`, corrected(pages, olds, saved, text));
  };
  const undoFix = (saved: readonly string[]): void => {
    // One that was replaced or forgotten since isn't taken back.
    const back = saved.filter((id) => store.has(id) && store.get(id)!.until === undefined);
    const olds = stored().filter((one) => one.closedBy !== undefined && back.includes(one.closedBy)).map((one) => one.id);
    if (back.length === 0) return;
    for (const id of olds) reopen(id);
    for (const id of back) close(id);
    const busy = beingWritten();
    if (back.some((id) => busy.has(id))) tally.undoneMeanwhile += 1;
    step(`undo ${back.join()}: ${olds.join()} back`, takenBack(pages, back), back);
  };
  const unforget = (ids: readonly string[]): void => {
    // The app never offers to bring back what a person took back themselves. If somebody does, no pass is out.
    if (ids.length === 0 || (out.length > 0 && ids.some((id) => pages.undone.includes(id)))) return;
    for (const id of ids) reopen(id);
    step(`un-forget ${ids.join()}`, unforgot(pages, ids));
  };

  /** The memories of the things that are being written just now. */
  const beingWritten = (): Set<string> =>
    new Set(out.flatMap(({ kind, asked }) => (kind === 'write' ? pages.things.filter((t) => t.id === asked?.thing).flatMap(all) : [])));
  /** One of these, and often one that a write is about. */
  const aim = (ids: readonly string[]): string => {
    const busy = beingWritten();
    const near = ids.filter((id) => busy.has(id));
    return near.length > 0 && !maybe(3) ? pick(near) : pick(ids);
  };

  const change = (): void => {
    now += 1;
    const isLive = liveNow();
    const inUse = stored().filter((one) => one.until === undefined).map((one) => one.id);
    const forgotten = stored().filter(isForgotten).map((one) => one.id);
    const what = pick([
      'add', 'add', 'add', 'learn', 'forget', 'forget', 'un-forget', 'un-forget', 'never right', 'correct', 'correct', 'correct',
      'undo', 'undo', 'forget a thing', 'un-forget a thing', 'un-forget a thing', 'erase',
      'begin', 'begin', 'begin', 'begin', 'go on', 'go on', 'go on', 'go on', 'go on', 'go on',
    ] as const);
    if (what === 'add') {
      const id = add();
      step(`add ${id}, ${store.get(id)!.about}: ${store.get(id)!.value}`, pages);
    } else if (what === 'learn' && inUse.length > 0) {
      replace([aim(inUse)], false);
    } else if (what === 'forget' && inUse.length > 0) {
      const id = aim(inUse);
      if (beingWritten().has(id)) tally.forgottenMeanwhile += 1;
      close(id);
      step(`forget ${id}`, pages);
    } else if (what === 'un-forget' && forgotten.length > 0) {
      const offered = forgotten.filter((id) => !pages.undone.includes(id));
      unforget([offered.length > 0 && !maybe(5) ? aim(offered) : pick(forgotten)]);
    } else if (what === 'never right' && inUse.length > 0) {
      const id = aim(inUse);
      close(id, { neverTrue: true });
      step(`${id} was never right`, pages);
    } else if (what === 'correct' && isLive.size > 0) {
      const busy = beingWritten();
      const one = aim([...isLive]);
      const its = pages.things.flatMap((t) => t.sentences).find((s) => s.ids.includes(one))?.ids;
      const olds = its?.every((id) => isLive.has(id)) === true && !maybe(3) ? its : [one, ...some([...isLive], 15)];
      if (olds.some((id) => busy.has(id))) tally.correctedMeanwhile += 1;
      const rows = pageRows(stored());
      const before = pages.things.map((t) => shown(t, rows));
      replace([...new Set(olds)], true);
      if (!maybe(3)) return;
      undoFix(fixes.pop()!.saved);
      const after = pages.things.map((t) => shown(t, pageRows(stored())));
      hold(JSON.stringify(after) === JSON.stringify(before), () => `an Undo right after moved something: ${JSON.stringify(before)}, now ${JSON.stringify(after)}`);
    } else if (what === 'undo' && fixes.length > 0) {
      undoFix(fixes.splice(maybe(2) ? -1 : below(fixes.length), 1)[0]!.saved);
    } else if (what === 'forget a thing') {
      const showing = pages.things.filter((t) => all(t).some((id) => isLive.has(id)));
      if (showing.length === 0) return;
      const t = pick(showing);
      const ids = all(t).filter((id) => isLive.has(id));
      for (const id of ids) close(id);
      step(`forget all of "${t.name}": ${ids.join()}`, forgotThing(pages, t.id, ids, day(now)));
    } else if (what === 'un-forget a thing' && pages.forgotten.length > 0) {
      unforget(pick(pages.forgotten).ids.filter((id) => forgotten.includes(id)));
    } else if (what === 'erase') {
      const since = Math.min(now, ...out.map((job) => job.since));
      const old = stored().filter((one) => one.until !== undefined && Date.parse(one.until) < T0 + since * 60_000);
      const ids = some(old, 4).map((one) => one.id);
      if (ids.length === 0) return;
      tally.erased += ids.length;
      const rows = pageRows(stored());
      const next = without(pages, new Set(ids), rows);
      // A thing whose name only they explain goes as well, and its others with it.
      const kept = new Set(next.things.map((t) => t.id));
      const parted = pages.things.filter((t) => !kept.has(t.id));
      for (const t of pages.things) {
        const [gone, stay] = [all(t).filter((id) => ids.includes(id)), all(t).filter((id) => !ids.includes(id))];
        const onlyTheyExplain =
          t.name === NO_SPACES
            ? gone.length > 0
            : TELLING.some((word) => t.name.toLowerCase().includes(word) && names(word, gone) && !names(word, stay));
        hold(kept.has(t.id) !== (stay.length === 0 || onlyTheyExplain), () => `"${t.name}" ${kept.has(t.id) ? 'stays' : 'goes'} at the erase of ${ids.join()}`);
      }
      for (const id of ids) {
        erased.add(id);
        store.delete(id);
      }
      step(`erase ${ids.join()}`, next, [...ids, ...parted.flatMap(all)]);
    } else if (what === 'begin' && out.length < 3) {
      const { fresh, typed } = workIn(pages, pageRows(stored()));
      begin(fresh.length > 0 && maybe(2) ? 'file' : typed.length > 0 && maybe(3) ? 'check' : 'write');
    } else if (what === 'go on' && out.length > 0) {
      const job = pick(out);
      if (job.asked === undefined) return ask(job);
      out.splice(out.indexOf(job), 1);
      end(job);
    }
  };

  const quietPass = (): void => {
    const rows = pageRows(stored());
    partWhatTells(rows);
    const typed = workIn(pages, rows).typed;
    if (typed.length > 0) step(`check ${typed.join()}`, checkedTyped(pages, typed, new Set(some(typed, 3))));
    const { fresh } = workIn(pages, rows);
    if (fresh.length > 0) file(fresh, rows, true);
    for (const id of workIn(pages, rows).toWrite) {
      write(id, own(pages.things.find((t) => t.id === id)!).filter((one) => rows.live.has(one)), rows);
    }
  };

  try {
    for (let i = 0; i < 12; i += 1) add();
    quietPass();
    for (let i = 0; i < changes; i += 1) {
      change();
      tally.sentences += pages.things.flatMap((t) => t.sentences).length;
    }
    for (const job of out.splice(0)) {
      if (job.asked === undefined) ask(job);
      end(job);
    }
    for (let i = 0; i < 3; i += 1) {
      steps.push('a pass that nobody disturbs');
      quietPass();
    }
    hold(JSON.stringify(workIn(pages, pageRows(stored()))) === JSON.stringify(NOTHING), () => 'there is still work to do');
    const has = new Set(placed(pages));
    for (const id of liveNow()) hold(has.has(id), () => `${id} has no place`);
  } catch (err) {
    const history = steps.map((one, i) => `${i + 1}. ${one}`).join('\n');
    throw new Error(`${err instanceof Error ? err.message : String(err)}\nseed ${seed}, after\n${history}\n`, { cause: err });
  }
  tally.changes += changes;
}

const HISTORIES = 200;
const CHANGES = 100;

describe('whatever happens in between', () => {
  it('nothing is lost, doubled or left undone', () => {
    for (let seed = 1; seed <= HISTORIES; seed += 1) live(seed, CHANGES);
    expect(tally.sentences / tally.changes).toBeGreaterThan(4);
    expect(tally.forgottenMeanwhile).toBeGreaterThan(100);
    expect(tally.correctedMeanwhile).toBeGreaterThan(100);
    expect(tally.undoneMeanwhile).toBeGreaterThan(70);
    expect(tally.erased).toBeGreaterThan(500);
    expect(tally.parted).toBeGreaterThan(100);
    expect(tally.joinedHidden).toBeGreaterThan(30);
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
    ...docOf({ ...thing, over: true, unseen: ['e'], told: ['t'], aside: ['p'] }),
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
      ...['id', 'name', 'topic', 'over', 'sentences', 'left', 'unseen', 'told', 'aside'].map((field) => ({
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
    put({ ...full, value: 'x', things: [{ ...full.things[0]!, value: 'x' }] });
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
