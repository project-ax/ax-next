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
