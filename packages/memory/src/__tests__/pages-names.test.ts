import { describe, expect, it } from 'vitest';

import type { ExportFact } from '../export-render.js';
import {
  checkedTyped,
  corrected,
  emptyPages,
  fileNew,
  foldName,
  forgotThing,
  movedOut,
  partThings,
  shown,
  takenBack,
  unforgot,
  without,
  workIn,
  written,
  type Home,
  type PagesDoc,
  type PageThing,
} from '../pages-doc.js';
import { isCalledBy, nameStands, tellingWords, withCapital } from '../pages-names.js';
import { NOTHING, day, docOf, open, row, rowsOf, show, thing, thingOf, type Now } from './pages-harness.js';

describe('a new name gets a capital', () => {
  it.each([
    ['support line', 'Support line'],
    ['company away day', 'Company away day'],
    ['theo’s sync script', 'Theo’s sync script'],
    ['e-mail rollout', 'E-mail rollout'],
    ['élan rollout', 'Élan rollout'],
    ['e\u0301lan rollout', 'E\u0301lan rollout'],
    ['zendesk', 'Zendesk'],
  ])('%s', (name, withOne) => {
    expect(withCapital(name)).toBe(withOne);
  });

  it.each(['iPhone rollout', 'eBay', 'k8s move', 'acme.com', '#tier3 channel', '“support” line', '4 day week', 'Support line', 'ßeta', '해로우 인수', 'თბილისის ოფისი', ''])(
    'but not <%s>, which stays as it is',
    (name) => {
      expect(withCapital(name)).toBe(name);
    },
  );

  it('and nothing that compares names sees a difference', () => {
    const letters = Array.from({ length: 0x1_00_00 }, (_, code) => String.fromCharCode(code)).filter((one) => /\p{Ll}/u.test(one));
    expect(letters.length).toBeGreaterThan(1000);
    // Small words count in capitals only: "US" isn't "us", and "Series A" isn't "a series".
    const names = [...letters.map((one) => `${one}bc day`), ...letters, 'it support', 'us launch', 'a team', 'i want', 'it', 'as is'];
    const changed = names.filter((name) => withCapital(name) !== name);
    expect(changed.length).toBeGreaterThan(1000);
    for (const name of changed) {
      expect(foldName(withCapital(name))).toBe(foldName(name));
      expect(tellingWords(withCapital(name))).toEqual(tellingWords(name));
    }
  });

  it('so it still stands after a Forget, and is called by its subject', () => {
    const SUPPORT = [row('a', 1, 'support_line | closes | at 17:00'), row('b', 2, 'support_line | owner | Priya')];
    for (const name of ['support line', withCapital('support line')]) {
      const named = thingOf({ name, left: ['a', 'b'] });
      expect(nameStands(named, rowsOf(SUPPORT, { forgotten: ['a'] }))).toBe(true);
      expect(isCalledBy(name, 'support_line')).toBe(true);
    }
    const told = thingOf({ name: withCapital('takeover plan'), left: ['a', 'b'] });
    expect(nameStands(told, rowsOf(SUPPORT, { forgotten: ['a'] }))).toBe(false);
  });
});

describe('a name that says what a person has corrected', () => {
  const JOB = [row('a', 1, 'you | works_at | Pellworth Labs'), row('b', 2, 'you | commute | by bike')];
  const NEW = row('n', 3, 'you | works_at | You work at Brindle and Moss.', { provenance: 'human' });
  const now: Now = { replaced: { a: 'n' } };
  const atWork = (part: Partial<PageThing> = {}, name = 'Pellworth Labs'): PagesDoc =>
    docOf(thingOf({ id: 'p', name, left: ['a', 'b', 'n'], ...part }));
  const toMove = (of: PagesDoc, more: readonly ExportFact[] = [NEW], then = now): string[] => workIn(of, rowsOf([...JOB, ...more], then)).toMove;

  it('is to go, and shows until then', () => {
    const rows = rowsOf([...JOB, NEW], now);
    expect(workIn(atWork(), rows)).toEqual({ ...NOTHING, toMove: ['p'] });
    expect(show(atWork(), rows)).toEqual({ sentences: [{ ids: ['n'] }, { ids: ['b'] }], more: [], told: [] });
    expect(movedOut(atWork(), ['p'], () => true, rows)).toEqual(emptyPages('own'));
    // Only those that a pass asked about.
    expect(movedOut(atWork(), [], () => true, rows)).toEqual(atWork());
  });

  it('stays over what has no new home yet, and is still to go', () => {
    const rows = rowsOf([...JOB, NEW], now);
    const of = atWork({ sentences: [{ text: 'You cycle to work at Brindle and Moss.', ids: ['b', 'n'] }], left: ['a'] });
    const next = movedOut(of, ['p'], (id) => id === 'n', rows);
    expect(next).toEqual(atWork({ left: ['a'], unseen: ['b'], moved: ['n'] }));
    expect(workIn(next, rows).toMove).toEqual(['p']);
    expect(movedOut(next, ['p'], (id) => id === 'b', rows)).toEqual(emptyPages('own'));
  });

  describe('and part of it is somewhere else by now', () => {
    const ALL = [...JOB, NEW, row('c', 4, 'you | runs | the fairs in May')];
    /** `c` gave it the second word, and has another heading since. */
    const parted = (): PagesDoc => movedOut(atWork({ left: ['a', 'b', 'n', 'c'] }, 'Pellworth Fairs'), ['p'], (id) => id === 'c', rowsOf(ALL, now));
    const there = rowsOf(ALL);

    it('keeps it while that is in use', () => {
      expect(parted()).toEqual(atWork({ left: ['a', 'b', 'n'], moved: ['c'] }, 'Pellworth Fairs'));
      expect(show(parted(), rowsOf(ALL, now))).toBeDefined();
      // Also when the correction was taken back.
      expect(show(parted(), there)).toBeDefined();
      expect(workIn(parted(), there).toPart).toEqual([]);
    });

    it.each([
      ['forgotten', { forgotten: ['c'] }],
      ['never right', { neverRight: ['c'] }],
      ['replaced by one that was forgotten', { replaced: { c: 'x' }, forgotten: ['x'] }],
    ] as [string, Now][])('goes when that is %s there', (_what, then) => {
      const X = row('x', 5, 'you | runs | nothing in May');
      for (const rows of [rowsOf([...ALL, X], then), rowsOf([...ALL, X], { ...then, replaced: { ...now.replaced, ...then.replaced } })]) {
        expect(show(parted(), rows)).toBeUndefined();
        expect(workIn(parted(), rows)).toMatchObject({ toPart: ['p'], toMove: [] });
      }
    });

    it('goes when that is erased, or taken back', () => {
      const left = rowsOf(ALL.slice(0, 3));
      expect(without(parted(), new Set(['c']), left)).toEqual(emptyPages('own'));
      // With a word less it stands, and has no more of what is gone.
      const other = docOf({ ...parted().things[0]!, name: 'Pellworth Labs' });
      expect(without(other, new Set(['c']), left)).toEqual(atWork({ left: ['a', 'b', 'n'], lost: true }));
      expect(takenBack(other, ['c'])).toEqual({ ...atWork({ left: ['a', 'b', 'n'], lost: true }), undone: ['c'] });
    });

    it('is out of date when that is corrected there', () => {
      const X = row('x', 5, 'you | runs | the expo in May', { provenance: 'human' });
      expect(workIn(parted(), rowsOf([...ALL, X], { replaced: { c: 'x' } }))).toMatchObject({ toPart: [], toMove: ['p'] });
    });

    it('remembers all that has left it when it goes, each once', () => {
      const next = partThings(parted(), ['p'], rowsOf(ALL, { forgotten: ['b'] }));
      expect(next).toEqual(docOf(thingOf({ id: 'p', name: '', left: ['b'], moved: ['c', 'a', 'n'] })));
      expect(partThings(next, ['p'], there)).toEqual(emptyPages('own'));
      const back = { ...parted().things[0]!, left: ['c', 'b'], aside: ['n'] };
      expect(partThings(docOf(back), ['p'], rowsOf(ALL, { forgotten: ['b'] })).things).toMatchObject([{ left: ['b'], moved: ['c'] }]);
    });
  });

  it.each([
    ['one word of it is enough', 'Work at Pellworth', true],
    ['with another ending it is another word', 'Pellworths', true],
    ['a word that no memory ever had is the model’s own', 'Employment', false],
    ['the new one says it too', 'Your work', false],
    ['another one there says it', 'Your commute', false],
  ])('%s: "%s"', (_why, name, goes) => {
    expect(toMove(atWork({}, name))).toEqual(goes ? ['p'] : []);
  });

  it.each([
    ['another one says the word', {}, [NEW, row('c', 4, 'you | badge | from Pellworth Labs')], ['c'], false],
    ['one that was replaced said it', {}, [NEW, row('c', 4, 'you | badge | from Pellworth Labs', { until: day(5), closedBy: 'b' })], ['c'], true],
    ['one for search only says it', { aside: ['c'] }, [NEW, row('c', 4, 'you | health | ill, and Pellworth Labs knows')], [], true],
    ['the agent told it', { told: ['c'] }, [NEW, row('c', 4, 'assistant | told_user | Pellworth Labs is closed')], [], false],
    ['the new one is for search only', { left: ['a', 'b'], aside: ['n'] }, [{ ...NEW, value: 'Pellworth Labs, on sick leave' }], [], true],
    ['the new one says it, and has no place yet', { left: ['a', 'b'] }, [{ ...NEW, value: 'Pellworth Labs in Leeds' }], [], false],
    ['the old one was for search only, so the name isn’t from there', { left: ['b', 'n'], aside: ['a'] }, [NEW], [], false],
  ] as [string, Partial<PageThing>, ExportFact[], string[], boolean][])('%s', (_why, part, more, left, goes) => {
    const of = atWork(part);
    expect(toMove(docOf({ ...of.things[0]!, left: [...of.things[0]!.left, ...left] }), more)).toEqual(goes ? ['p'] : []);
  });

  it('goes when the new one says it and is for search only, wherever that is', () => {
    const now = { ...NEW, value: 'Pellworth Labs, on sick leave' };
    const other = thingOf({ id: 'o', name: 'Your week', left: ['c'] });
    const more = [now, row('c', 4, 'you | runs | the fairs in May')];
    const of = atWork({ left: ['a', 'b'] });
    expect(toMove({ ...of, things: [...of.things, { ...other, left: ['c', 'n'] }] }, more)).toEqual([]);
    expect(toMove({ ...of, things: [...of.things, { ...other, aside: ['n'] }] }, more)).toEqual(['p']);
    expect(toMove({ ...of, loose: ['n'] }, more)).toEqual(['p']);
  });

  it('not when a chat has only learned something newer', () => {
    expect(toMove(atWork(), [{ ...NEW, provenance: 'extracted' }])).toEqual([]);
    expect(toMove(atWork(), [{ ...NEW, provenance: 'agent' }])).toEqual(['p']);
  });

  it.each([
    ['learned, and then corrected', 'extracted', 'human', true],
    ['corrected, and then learned', 'human', 'extracted', true],
    ['learned twice', 'extracted', 'extracted', false],
  ] as const)('replaced twice: %s', (_why, first, then, goes) => {
    const more = [{ ...NEW, provenance: first }, row('m', 4, 'you | works_at | Corvane Systems', { provenance: then })];
    expect(toMove(atWork({ left: ['a', 'b', 'n', 'm'] }), more, { replaced: { a: 'n', n: 'm' } })).toEqual(goes ? ['p'] : []);
  });

  it('nor while there is something in it that this pass can’t move', () => {
    // It waits for its check.
    expect(toMove({ ...atWork(), typed: ['n'] })).toEqual([]);
    // It was corrected once more after the rows were read, or the correction was taken back.
    expect(toMove(atWork({ left: ['a', 'b', 'n', 'later'] }))).toEqual([]);
    expect(toMove({ ...atWork({ left: ['a', 'b'] }), undone: ['n'] })).toEqual([]);
    // Nothing of its own is in use, so it is on no page.
    expect(toMove(atWork({ left: ['a'], told: ['t'] }), [NEW, row('t', 4, 'assistant | told_user | the bus is late')])).toEqual([]);
  });

  it('goes at once when something in it was forgotten too, as any name that says more than the page', () => {
    const rows = rowsOf([...JOB, NEW], { ...now, forgotten: ['b'] });
    expect(workIn(atWork(), rows)).toMatchObject({ toPart: ['p'], toMove: [] });
    expect(show(atWork(), rows)).toBeUndefined();
  });

  it('in a circle, which no store makes, it ends', () => {
    expect(toMove(atWork(), [NEW], { replaced: { a: 'n', n: 'a' } })).toEqual(['p']);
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
    ['Our renewal with Harrow', true, 'small words give nothing away'],
    ['The new Harrow renewal', false, 'but "new" can be all that was forgotten'],
    ['A Harrow renewal', true, 'also with a capital'],
    ['Harrow and a renewal', true, 'nor in the middle'],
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
    ['Case 007', 'case | number | 007', 'case | seats | 7'],
    ['Harrow £48,000', 'harrow | price | £48,000', 'harrow | seats | 48, at £12,000'],
    ['Harrow 48 000 kr', 'harrow | price | 48 000 kr', 'harrow | seats | 48, room 000, kr'],
    ['Harrow and Am\u00e9lie', 'harrow | contact | Ame\u0301lie', 'harrow | contact | Amir'],
    // Words that only begin alike. In a script without spaces that can be the whole name.
    ['プロジェクト中止', 'プロジェクト | 計画 | 中止', 'プロジェクト | 期限 | 三月'],
    ['โครงการซื้อกิจการ', 'โครงการ | แผน | ซื้อกิจการ', 'โครงการ | กำหนด | มีนาคม'],
    ['Harrow complaint', 'harrow | support | a complaint', 'harrow | setup | complete since May'],
    ['Priya interview', 'priya | plan | an interview at Quillbrook', 'priya | task | the internal audit'],
    ['Personalabbau', 'personal | plan | Personalabbau im Mai', 'personal | leitung | Priya'],
    ['Harrow acquisition', 'harrow | plan | an acquisition', 'harrow | note | Quillbrook acquires it'],
    // Only a final "s" comes off: with other endings two people are one, and a person is a small word.
    ['Sam’s sister', 'sam | family | a sister in Leeds', 'priya | sister | here the same week'],
    ['Simone', 'simone | role | designer', 'design | owner | Simon'],
    ['Ross', 'ross | role | designer', 'design | owner | Ros'],
    ['Harrow gas', 'harrow | bill | for gas', 'harrow | office | in GA'],
    // Short, and all that the forgotten one said.
    ['New CEO', 'ceo | plan | a new CEO from June', 'ceo | name | Ross'],
    ['New office', 'office | plan | a new office in June', 'office | address | 4 Mill Lane'],
    ['No bonus', 'bonus | plan | no bonus this year', 'bonus | date | paid in May'],
    ['Harrow not renewing', 'harrow | plan | not renewing', 'harrow | badge | Maria is renewing it'],
    ['Harrow vs Quillbrook', 'harrow | court | vs Quillbrook', 'harrow | partner | Quillbrook'],
    ['Priya’s team', 'priya | role | leads a team', 'priya | start | March'],
    ['Ross was CEO', 'ross | role | was CEO until May', 'ross | task | reports to the CEO'],
    ['How she works', 'sam | pronouns | she', 'sam | how | works best alone'],
    ['How he works', 'sam | pronouns | he', 'sam | how | works best alone'],
    ['How they work', 'sam | pronouns | they', 'sam | how | works best alone'],
    ['Their habits', 'sam | pronouns | their', 'sam | habits | up early'],
    // What only a final "s" costs.
    ['Harrow hiring', 'harrow | plan | hiring in June', 'harrow | note | they hire in June'],
    // One capital letter is a word too, but not the first one of a sentence.
    ['Series A', 'round | note | the Series A is in May', 'round | series | A long one. A second begins, in a series a year long'],
    ['Harrow Phase I', 'harrow | plan | Phase I ends in May', 'harrow | phase | I think it is over, as I said'],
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
    ['Harrow March 4', 'harrow | signed | March, on 2027-03-04'],
    ['Harrow 2027', 'harrow | signed | 05.2027'],
    ['Harrow complaints', 'harrow | note | a complaint'],
    ['Harrow moves', 'harrow | note | a move'],
    ['Harrow Series A', 'harrow | note | the series A round'],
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

    describe('or one that was learned again, and then forgotten', () => {
      // Corrected to a merger. A later chat learned the takeover again, and there somebody forgot it.
      const m = row('m', 3, 'harrow | plan | a merger with Quillbrook');
      const f = row('f', 4, 'harrow | plan | Takeover by Quillbrook.');
      const other = thingOf({ name: 'Quillbrook', left: ['f'] });

      it.each([
        ['and has no place yet', {}],
        ['search only, and about none of the things', { loose: ['f'] }],
        ['search only, and about this one', docOf(thingOf({ id: 'h', name: '', left: ['a', 'm'], aside: ['f'] }))],
        ['in another thing', docOf(thingOf({ id: 'h', name: '', left: ['a', 'm'] }), other)],
      ] as [string, Partial<PagesDoc>][])('%s', (_what, part) => {
        const filed = (name: string): PagesDoc => {
          const before = { ...named(name, { left: ['a', 'm'] }), ...part };
          return { ...before, things: before.things.map((one) => (one.id === 'h' ? { ...one, name } : one)) };
        };
        const learned = rowsOf([...HARROW, m, f], { replaced: { a: 'm' } });
        const forgotten = rowsOf([...HARROW, m, f], { replaced: { a: 'm' }, forgotten: ['f'] });
        expect(show(filed('Harrow takeover'), learned)).toBeDefined();
        expect(show(filed('Harrow takeover'), forgotten)).toBeUndefined();
        expect(workIn(filed('Harrow takeover'), forgotten).toPart).toEqual(['h']);
        expect(show(filed('Harrow merger'), forgotten)).toBeDefined();
      });

      it('also when the one it was corrected to was corrected too', () => {
        const rows = [...HARROW, m, f, row('l', 5, 'harrow | plan | nothing in the end')];
        // First to the merger, then to the takeover, and that is what was learned again.
        const now = { replaced: { m: 'a', a: 'l' }, forgotten: ['f'] };
        expect(show(named('Harrow merger', { left: ['m', 'b'] }), rowsOf(rows, now))).toBeUndefined();
      });

      it('and after the Undo of a correction back to it: the store keeps that like a Forget', () => {
        const back = corrected(named('Harrow takeover', { left: ['a', 'm'] }), ['m'], ['f'], 'Quillbrook takes over.');
        const rows = rowsOf([...HARROW, m, f], { replaced: { a: 'm' }, forgotten: ['f'] });
        expect(show(takenBack(back, ['f']), rows)).toBeUndefined();
        expect(show(takenBack(back, ['f']), rowsOf([...HARROW, m], { replaced: { a: 'm' } }))).toBeDefined();
      });

      it('but not one that somebody saved on purpose after that', () => {
        const rows = [HARROW[1]!, row('a', 6, 'harrow | plan | takeover by Quillbrook', { until: day(7), closedBy: 'l' }), row('l', 7, 'harrow | plan | a merger'), { ...f, until: day(5) }];
        expect(show(named('Harrow takeover', { left: ['a', 'b', 'l'] }), rowsOf(rows))).toBeDefined();
      });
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

    it('and all of it is forgotten: the name waits for the Undo while one of these says it', () => {
      const all = { forgotten: ['a', 'b'] };
      const hidden = forgotThing(named('Harrow takeover', { lost: true }), 'h', ['a', 'b'], day(20));
      expect(workIn(hidden, rowsOf(HARROW, all))).toEqual(NOTHING);
      expect(without(hidden, new Set(), rowsOf(HARROW, all))).toEqual(hidden);
      expect(show(unforgot(hidden, ['a', 'b']), rowsOf(HARROW))).toBeDefined();
      // Of these two only `a` does, and the other one is back alone.
      expect(workIn(hidden, rowsOf(HARROW, { forgotten: ['a'] })).toPart).toEqual(['h']);
      // Not one for search only.
      const aside = named('Harrow takeover', { lost: true, left: ['b'], aside: ['a'] });
      expect(workIn(aside, rowsOf(HARROW, all)).toPart).toEqual(['h']);
      // Nor one that was replaced, or never right.
      for (const now of [{ neverRight: ['a'] }, { replaced: { a: 'b' } }]) {
        expect(workIn(hidden, rowsOf(HARROW, { ...now, forgotten: ['b'] })).toPart).toEqual(['h']);
      }
    });

    it('and one of the forgotten ones is back: then only what is live vouches for it', () => {
      const more = [...HARROW, row('c', 3, 'harrow | office | Leeds')];
      const ids = ['a', 'b', 'c'];
      const whole = forgotThing(named('Harrow takeover', { left: ids }), 'h', ids, day(20));
      // `c` is erased. `a` still says it, and waits.
      const left = more.slice(0, 2);
      const hidden = without(whole, new Set(['c']), rowsOf(left, { forgotten: ['a', 'b'] }));
      expect(hidden).toEqual(named('Harrow takeover', { lost: true }));
      // `b` is back, and only the forgotten `a` says takeover.
      const rows = rowsOf(left, { forgotten: ['a'] });
      expect(show(hidden, rows)).toBeUndefined();
      expect(workIn(hidden, rows)).toEqual({ ...NOTHING, fresh: ['b'], toPart: ['h'] });
      expect(partThings(hidden, ['h'], rows)).toEqual(named('', { left: ['a'], lost: true, moved: ['b'] }));
      expect(show(hidden, rowsOf(left, { forgotten: ['b'] }))).toBeDefined();
    });

    it.each([
      ['for search only, though it says the word', { aside: ['p'] }, {}, { aside: ['p'] }],
      ['what the agent told', { told: ['t'] }, {}, undefined],
      ['never right', { left: ['b'] }, { neverRight: ['b'] }, undefined],
      ['replaced', { left: ['b'] }, { replaced: { b: 'n' } }, undefined],
      ['forgotten', { left: ['b'] }, { forgotten: ['b'] }, { left: ['b'] }],
      ['told, and forgotten', { told: ['t'] }, { forgotten: ['t'] }, { told: ['t'] }],
      // It never was on a page. It has no words in the list of what was forgotten, and gets none by this.
      ['forgotten, one of them for search only', { left: ['b'], aside: ['p'] }, { forgotten: ['b', 'p'] }, { left: ['b'], aside: ['p'] }],
    ] as [string, Partial<PageThing>, Now, Partial<PageThing> | undefined][])(
      'and has no name when what is left of it is %s: only what was forgotten or is for search only keeps its place',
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
        // What is live is sorted again, and that is all there is to do. What was for search only is so already.
        const aside = (part.aside ?? []).filter((id) => rows.live.has(id));
        const live = [...rows.live].filter((id) => !aside.includes(id)).sort();
        expect({ ...workIn(next, rows), fresh: [...workIn(next, rows).fresh].sort() }).toEqual({ ...NOTHING, fresh: live, aside });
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
      expect(without(filed, new Set(['a']), rowsOf(rows.slice(1)))).toEqual(named('', { left: [], aside: ['p'], lost: true, moved: ['b'] }));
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
