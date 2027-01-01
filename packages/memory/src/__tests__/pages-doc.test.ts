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
  fixed,
  forgotThing,
  isTold,
  newestFirst,
  pageRows,
  partThings,
  readPagesDoc,
  shown,
  takenBack,
  toMoveFrom,
  toWriteFrom,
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
import { FELLSIDE, NOTHING, day, doc, docOf, open, row, rowsOf, show, thing, thingOf, type Now } from './pages-harness.js';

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

describe('what there is to do', () => {
  it('the newest is the one that was noted last, whatever day it is about', () => {
    const rows = pageRows([
      // About a day to come: it counts from when it was noted.
      row('ahead', 3, 'tanager | launch_date | February 26', { when: '2027-02-26T09:00:00.000Z' }),
      row('fix', 5, 'tanager | launch | March 5'),
      // Told later about a day that has passed: as before, that day counts.
      row('past', 9, 'tanager | outage | on December 3', { when: day(2) }),
      // Noted in one go: the day it is about decides, then the id.
      row('b', 7, 'tanager | demo | in May', { when: '2027-05-01T09:00:00.000Z' }),
      row('a', 7, 'tanager | review | in June', { when: '2027-06-01T09:00:00.000Z' }),
      row('c', 7, 'tanager | party | in May', { when: '2027-05-01T09:00:00.000Z' }),
    ]);
    const order = ['a', 'c', 'b', 'fix', 'ahead', 'past'];
    for (const ids of [order, [...order].reverse(), [...order].sort()]) expect(newestFirst(ids, rows)).toEqual(order);
  });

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

  it('nothing is written from a typed one before its check', () => {
    const more = [row('e', 5, 'fellside | seats | twelve'), row('f', 6, 'fellside | plan | gold')];
    const alone = { ...docOf({ ...thing, unseen: ['e'] }), typed: ['e'] };
    // A thing with nothing else to write would come up in every pass.
    expect(workIn(alone, open({}, more.slice(0, 1)))).toEqual({ ...NOTHING, typed: ['e'] });
    expect(workIn({ ...alone, typed: [] }, open({}, more.slice(0, 1)))).toEqual({ ...NOTHING, toWrite: ['fellside'] });

    const beside = { ...docOf({ ...thing, unseen: ['e', 'f'] }), typed: ['e'] };
    expect(workIn(beside, open({}, more))).toEqual({ ...NOTHING, typed: ['e'], toWrite: ['fellside'] });
    expect(toWriteFrom(beside, beside.things[0]!, open({}, more))).toEqual(['f', 'd', 'c', 'b', 'a']);
  });

  it('nor from the others in its sentence, which stays as it is', () => {
    const typed = { ...docOf({ ...thing, unseen: ['e'] }), typed: ['a'] };
    const more = [row('e', 5, 'fellside | seats | twelve')];
    const from = toWriteFrom(typed, thing, open({}, more));
    expect(from).toEqual(['d', 'c']);
    const next = written(typed, 'fellside', ['e', ...from], { sentences: [{ text: 'New.', ids: ['e', 'c'] }], left: ['d'], over: false }, open({}, more));
    expect(show(next, open({}, more))!.sentences.map(({ text }) => text)).toEqual(['Fellside renews in March.', 'New.']);

    // It doesn't show once one of them is forgotten. Then the other is written, but not a typed one.
    const without = (id: string) => open({ forgotten: [id] });
    const half = { ...doc, typed: ['a'] };
    expect(toWriteFrom(half, thing, without('a'))).toEqual(['d', 'c', 'b']);
    expect(workIn(half, without('a'))).toEqual({ ...NOTHING, toWrite: ['fellside'] });
    expect(toWriteFrom(half, thing, without('b'))).toEqual(['d', 'c']);
    expect(workIn(half, without('b'))).toEqual({ ...NOTHING, typed: ['a'] });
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

  it('a new thing gets a capital, and one there is keeps its name', () => {
    const homes = (id: string) => new Map<string, Home>([[id, { name: 'support line', topic: 'operations' }]]);
    const made = fileNew(emptyPages('own'), homes('n1'), open({}, NEW));
    expect(made.things).toMatchObject([{ name: 'Support line', unseen: ['n1'] }]);
    // The next pass gets the same small letters from the model.
    expect(fileNew(made, homes('n4'), open({}, NEW)).things).toEqual([{ ...made.things[0]!, unseen: ['n1', 'n4'] }]);
    const older = docOf(thingOf({ name: 'support line', topic: 'operations' }));
    expect(fileNew(older, homes('n1'), open({}, NEW)).things).toEqual([{ ...older.things[0]!, unseen: ['n1'] }]);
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
      expect(partThings(full, ['fellside'], some)).toEqual(docOf({ ...full.things[0]!, name: '', sentences: [thing.sentences[0]!], left: [], unseen: [], told: [], moved: ['c', 'd', 'e', 't'] }));
      // Whichever comes back, it needs a home. Nobody asks again about the one for search only.
      for (const id of ['a', 'd', 'e', 'p', 't']) {
        const rows = open({ forgotten: ['a', 'b', 'c', 'd', 'e', 'p', 't'].filter((one) => one !== id) }, more);
        const work = id === 'p' ? { aside: ['p'] } : { fresh: [id], toPart: ['fellside'] };
        expect(workIn(partThings(full, ['fellside'], all), rows), id).toEqual({ ...NOTHING, ...work });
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
      expect(partThings(doc, ['fellside'], rows)).toEqual(docOf({ ...thing, name: '', sentences: [thing.sentences[1]!], left: [], unseen: ['a'], moved: ['b', 'd'] }));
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
      expect(next.things).toEqual([{ ...thing, name: '', sentences: [thing.sentences[0]!], moved: ['c'] }, { ...thingOf({ name: 'Maria', topic: 'people', unseen: ['c'] }), id: next.things[1]!.id }]);
      expect(workIn(next, rows)).toEqual({ ...NOTHING, toWrite: [next.things[1]!.id] });
    });
  });

  describe('what is for search only stays that when its thing is parted', () => {
    const P = row('p', 6, 'fellside | contact_health | ill');
    const N = row('n', 8, 'fellside | terms | two years');
    const full = docOf({ ...thing, aside: ['p'] }, thingOf({ name: 'Leeds', left: ['n'] }));
    const [, leeds] = full.things;
    const waits = thingOf({ id: 'fellside', name: '', aside: ['p'] });

    it.each([
      ['in use', [P], {}, true],
      ['forgotten', [P], { forgotten: ['p'] }, false],
      ['never right', [P], { neverRight: ['p'] }, false],
      ['replaced', [P], { replaced: { p: 'n' } }, false],
      ['saved after the pass had read the memories', [], {}, false],
    ] as [string, ExportFact[], Now, boolean][])('%s', (_what, more, now, isWork) => {
      const rows = open(now, [...more, N]);
      const next = partThings(full, ['fellside'], rows);
      // With what it was parted from: it may belong to whatever gets that.
      expect(next).toEqual(docOf({ ...waits, moved: ['a', 'b', 'c', 'd'] }, leeds!));
      expect(show(next, rows)).toBeUndefined();
      expect(workIn(next, rows)).toEqual({ ...NOTHING, fresh: ['d', 'c', 'b', 'a'], aside: isWork ? ['p'] : [] });
    });

    it('and is not new before a pass has parted it', () => {
      const named = docOf({ ...full.things[0]!, name: 'Fellside takeover', lost: true });
      expect(workIn(named, open({}, [P]))).toEqual({ ...NOTHING, fresh: ['d', 'c', 'b', 'a'], toPart: ['fellside'] });
    });

    it.each<[string, Home, PagesDoc]>([
      ['with another thing', { thing: 'leeds', aside: true }, docOf({ ...leeds!, aside: ['p'] })],
      ['with none', 'search', { ...docOf(leeds!), loose: ['p'] }],
      ['with one that has gone', { thing: 'gone', aside: true }, docOf(waits, leeds!)],
      ['with one that was parted, too', { thing: 'fellside', aside: true }, docOf(waits, leeds!)],
      // A pass can have asked about it before another one called it private.
      ['on no page', { thing: 'leeds' }, docOf(waits, leeds!)],
    ])('until it has a place %s', (_what, home, after) => {
      expect(fileNew(docOf(waits, leeds!), new Map([['p', home]]), open({}, [P, N]))).toEqual(after);
    });

    it('nor under a new name, which can come from it', () => {
      const homes = new Map<string, Home>(['p', 'c'].map((id) => [id, { name: 'Sick leave', topic: 'people' }]));
      const next = fileNew(docOf(waits), homes, open({}, [P]));
      expect(next).toEqual(docOf(waits, { ...thingOf({ name: 'Sick leave', topic: 'people', unseen: ['c'], lost: true }), id: next.things[1]!.id }));
    });

    it('next to what was forgotten there, which keeps its place', () => {
      const both = docOf(thingOf({ id: 'fellside', name: '', left: ['a'], aside: ['p'] }));
      const rows = open({ forgotten: ['a'] }, [P]);
      expect(fileNew(both, new Map<string, Home>([['p', 'search']]), rows)).toEqual({ ...docOf(thingOf({ id: 'fellside', name: '', left: ['a'] })), loose: ['p'] });
    });
  });

  it.each(['', '“”', ' " \' '])('a name with nothing in it is none: <%s>', (name) => {
    const rows = open({ forgotten: ['a', 'b', 'c', 'd'] }, NEW);
    const hidden = docOf({ ...thing, name: '' });
    const next = fileNew(hidden, new Map<string, Home>([['n5', { name, topic: 'people' }]]), rows);
    expect(next).toEqual({ ...hidden, loose: ['n5'] });
  });
});

describe('what has left a thing because of its name', () => {
  // `a` was corrected to `n`, so "Fellside renewal" is out of date.
  const old = row('a', 1, 'fellside | plan | a renewal', { provenance: 'human' });
  const more = [old, row('n', 2, 'fellside | plan | no change', { provenance: 'human' }), row('b', 3, 'fellside | contact | Maria'), row('m', 4, 'fellside | seats | twelve')];
  const of = (name: string): PagesDoc => docOf(thingOf({ id: 'f', name, left: ['a', 'b'], moved: ['n'] }));
  const now = rowsOf(more, { replaced: { a: 'n' } });
  const back = (doc: PagesDoc): PagesDoc => fileNew(doc, new Map<string, Home>([['n', { thing: 'f' }]]), now);

  it('can’t leave it a second time, until the name is right again', () => {
    const tried = back(of('Fellside renewal'));
    expect(tried.things).toMatchObject([{ unseen: ['n'], moved: ['n'] }]);
    expect(toMoveFrom(tried.things[0]!, now)).toEqual(['b']);
    // Here it only comes back. When this name is out of date one day, it goes like the others.
    const fine = back(of('Fellside'));
    expect(fine.things).toMatchObject([{ unseen: ['n'], moved: [] }]);
    expect(toMoveFrom(fine.things[0]!, now)).toEqual(['b', 'n']);
  });

  describe('is forgotten when a model gives it the same name again', () => {
    const SAME = new Map<string, Home>([['m', { name: '“fellside RENEWAL”', topic: 'customers' }]]);
    const human = (id: string, n: number, says: string): ExportFact => row(id, n, says, { provenance: 'human' });
    /** `m` comes back to this one. */
    const from = (left: string[], typed: string[] = []): PagesDoc => ({ ...docOf(thingOf({ id: 'f', name: 'Fellside renewal', left, moved: ['m'] })), typed });
    const to = (left: string[], typed: string[] = []): PagesDoc => ({ ...docOf(thingOf({ id: 'f', name: 'Fellside renewal', left, unseen: ['m'] })), typed });

    it('and what was replaced leaves', () => {
      expect(fileNew(from(['a', 'b', 'n']), SAME, now)).toEqual(to(['b', 'n']));
    });

    it('but what was replaced stays while a correction there waits for its check: its Undo finds the old one there', () => {
      expect(fileNew(from(['a', 'b', 'n'], ['n']), SAME, now)).toEqual(to(['a', 'b', 'n'], ['n']));
      // `x` was typed after the rows were read.
      expect(fileNew(from(['a', 'b', 'n', 'x'], ['x']), SAME, now)).toEqual(to(['a', 'b', 'n', 'x'], ['x']));
    });

    it('and a correction that was corrected before its check waits for none, until it is back. Then it is new, and checked like that', () => {
      const all = [...more, human('o', 5, 'fellside | plan | none')];
      const next = fileNew(from(['a', 'b', 'n', 'o'], ['n']), SAME, rowsOf(all, { replaced: { a: 'n', n: 'o' } }));
      expect(next).toEqual(to(['b', 'o']));
      const back = rowsOf(all, { replaced: { a: 'n' }, forgotten: ['o'] });
      expect(workIn(next, back)).toMatchObject({ fresh: expect.arrayContaining(['n']), typed: [] });
    });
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

  it('taken back after its check: what is open again has left each thing that had it, if it isn’t there', () => {
    const other = thingOf({ id: 'other', name: 'Harrow', left: ['n'], aside: ['s'] });
    const parted = thingOf({ id: 'parted', name: '', aside: ['p'], moved: ['n', 'm'] });
    const two = { ...doc, things: [...doc.things, other, parted] };
    const next = takenBack(two, ['n'], new Map([['n', ['c']]]));
    expect(next.things.slice(1)).toEqual([
      { ...other, left: [], lost: true, moved: ['c'] },
      { ...parted, lost: true, moved: ['m', 'c'] },
    ]);
    // Nothing of it was in the first one.
    expect(next.things[0]).toEqual(two.things[0]);
    // One that is there hasn't left, or no pass would ever move it again.
    const both = { ...doc, things: [{ ...doc.things[0]!, left: [...doc.things[0]!.left, 'n'] }] };
    expect(takenBack(both, ['n'], new Map([['n', ['c']]])).things).toEqual([{ ...doc.things[0]!, lost: true }]);
    // And before its check it was never more than a guest.
    const guest = takenBack({ ...two, typed: ['n'] }, ['n'], new Map([['n', ['c']]]));
    expect(guest.things.slice(1)).toEqual([{ ...other, left: [] }, { ...parted, moved: ['m'] }]);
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

  it('on what the agent told is for search only when it is private, like any other', () => {
    const told = { ...at({ told: ['n'] }), typed: ['n'] };
    expect(placesIn(checkedTyped(told, ['n'], new Set(['n'])))).toMatchObject({ n: ['Fellside: aside'] });
  });

  it('that is fine stays where it is', () => {
    const next = corrected(before, ['c'], ['n'], 'Typed.');
    expect(next.typed).toEqual(['n']);
    expect(checkedTyped(next, ['n'], new Set())).toEqual({ ...next, typed: [] });
    expect(checkedTyped(next, ['x'], new Set(['x', 'n']))).toEqual(next);
  });

  it('that is private marks a thing only when it was on a page before, and its name can be from there', () => {
    const typed = corrected(doc, ['b'], ['n'], 'The renewal is in May.');
    const other = thingOf({ id: 'o', name: 'Leeds', left: ['x'], aside: ['p'], moved: ['c'] });
    const both = { ...typed, things: [...typed.things, other] };
    const lost = (ids: string[]): boolean[] => checkedTyped(both, ids, new Set(ids)).things.map((one) => one.lost);
    // Typed there, and never let on a page.
    expect(lost(['n'])).toEqual([false, false]);
    expect(lost(['n', 'a'])).toEqual([true, false]);
    // It had left the other one, which keeps its name.
    expect(lost(['c'])).toEqual([true, true]);
    // No name comes from what is for search only.
    expect(lost(['p'])).toEqual([false, false]);
    expect(both.things.map((one) => one.lost)).toEqual([false, false]);
  });

  it('that is private takes no other memory off the page', () => {
    const typed = corrected(before, ['c'], ['n'], 'Typed.');
    const rows = open({ replaced: { c: 'n' } }, MORE);
    const merged = written(typed, 'fellside', ['n', 'd'], { sentences: [{ text: 'Merged.', ids: ['n', 'd'] }], left: [], over: false }, rows);
    expect(placesIn(checkedTyped(merged, ['n'], new Set(['n'])))).toMatchObject({ n: ['Fellside: aside'], d: ['Fellside: unseen'] });
  });
});

describe('the agent’s fix of one memory', () => {
  const before: PagesDoc = { ...docOf({ ...thing, unseen: ['u'], told: ['t'], aside: ['p'] }), loose: ['l'] };

  it.each([
    ['a whole sentence', 'c', 'Fellside: unseen', true],
    ['half of one', 'b', 'Fellside: unseen', true],
    ['one in left', 'd', 'Fellside: unseen', true],
    ['one in unseen', 'u', 'Fellside: unseen', true],
    ['one in told', 't', 'Fellside: told', true],
    ['one in aside', 'p', 'Fellside: aside', false],
    ['one for search only', 'l', 'loose', false],
  ])('of %s: it goes where the old one is, and is never a sentence', (_what, old, place, isTyped) => {
    const next = fixed(before, [old], 'n', false);
    expect(placesIn(next)).toEqual({ ...placesIn(before), n: [place] });
    expect(next.things[0]!.sentences).toEqual(before.things[0]!.sentences);
    expect(next.typed).toEqual(isTyped ? ['n'] : []);
  });

  it('is written once it was checked, and not before', () => {
    const rows = open({ replaced: { c: 'n' } }, [row('n', 9, 'fellside | contact | Priya')]);
    const next = fixed(docOf(thing), ['c'], 'n', false);
    expect(workIn(next, rows)).toEqual({ ...NOTHING, typed: ['n'] });
    expect(workIn(checkedTyped(next, ['n'], new Set()), rows)).toEqual({ ...NOTHING, toWrite: ['fellside'] });
  });

  it('of one without a place: where what that had replaced is, the last one first, and never for search only unasked', () => {
    const other = thingOf({ name: 'Harrow', unseen: ['h'] });
    const two = { ...before, things: [...before.things, other] };
    expect(placesIn(fixed(two, ['x', 'h', 'c'], 'n', false))['n']).toEqual(['Harrow: unseen']);
    expect(placesIn(fixed(two, ['x', 'p'], 'n', false))['n']).toEqual(['Fellside: unseen']);
    // Then a pass sorts it, like any other new one.
    for (const olds of [['x'], ['x', 'l']]) expect(fixed(two, olds, 'n', false)).toEqual(two);
  });

  it.each(['', 'Fellside takeover'])('has left what the old one has left, or what that had replaced (“%s”)', (name) => {
    const other = thingOf({ id: 'other', name, aside: ['s'], moved: ['c'] });
    const two = { ...before, things: [...before.things, other] };
    for (const olds of [['c'], ['d', 'c'], ['x', 'c']]) {
      const next = fixed(two, olds, 'n', false);
      expect(next.things[1]).toEqual({ ...other, moved: ['c', 'n'] });
      expect(placesIn(next)['n']).toEqual(['Fellside: unseen']);
      // When the rows say so, nobody has to note it.
      expect(fixed(two, olds, 'n', true).things[1]).toEqual(other);
      // Its Undo leaves nothing of it.
      expect(takenBack(next, ['n'])).toEqual({ ...two, undone: ['n'] });
    }
  });

  it('is never filed twice, nor after its Undo', () => {
    const next = fixed(before, ['c'], 'n', false);
    expect(fixed(next, ['d'], 'n', false)).toEqual(next);
    const undone = takenBack(next, ['n']);
    expect(fixed(undone, ['c'], 'n', false)).toEqual(undone);
  });
});

describe('forgetting a whole thing', () => {
  it('that a pass has parted meanwhile makes no entry', () => {
    const parted = docOf({ ...thing, name: '' });
    expect(forgotThing(parted, 'fellside', ['a', 'b'], day(20))).toEqual(parted);
  });

  it('keeps its name for the Undo, which brings everything back', () => {
    const next = forgotThing(doc, 'fellside', ['a', 'b', 'c', 'd'], day(20));
    expect(next).toEqual({ ...doc, forgotten: [{ at: day(20), thing: 'Fellside', ids: ['a', 'b', 'c', 'd'] }] });
    expect(forgotThing(doc, 'gone', ['a'], day(20))).toEqual(doc);
    expect(unforgot(next, ['x'])).toEqual(next);
    expect(unforgot(next, ['c'])).toEqual(doc);
  });
});

describe('an erase', () => {
  it('takes a name out of "Forget all of" too, when its thing loses it', () => {
    // Only `a` said takeover, and that was replaced before all of it was forgotten.
    const rows = [row('a', 1, 'harrow | plan | takeover'), row('b', 2, 'harrow | renewal | March'), row('n', 3, 'harrow | plan | a merger')];
    const now = { replaced: { a: 'n' }, forgotten: ['b', 'n', 'c'] };
    const entries = (name: string): PagesDoc['forgotten'] => [
      { at: day(20), thing: name, ids: ['n', 'b'] },
      { at: day(21), thing: 'Priya', ids: ['c'] },
    ];
    const filed = (name: string): PagesDoc => ({ ...docOf(thingOf({ id: 'h', name, left: ['a', 'n', 'b'] })), forgotten: entries(name) });
    const next = without(filed('Harrow takeover'), new Set(['a']), rowsOf(rows.slice(1), now));
    // What is left of it keeps its words, one by one.
    expect(next).toEqual({ ...docOf(thingOf({ id: 'h', name: '', left: ['n', 'b'], lost: true })), forgotten: entries('').slice(1) });
    // While `a` is there, nothing has to go.
    expect(without(filed('Harrow takeover'), new Set(['x']), rowsOf(rows, now))).toEqual(filed('Harrow takeover'));
  });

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
    ...docOf({ ...thing, over: true, lost: true, unseen: ['e'], told: ['t'], aside: ['p'], moved: ['l', 'm'] }, thingOf({ id: 'was', name: '', left: ['f'] })),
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
      ...['id', 'name', 'topic', 'over', 'lost', 'sentences', 'left', 'unseen', 'told', 'aside', 'moved'].map((field) => ({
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
