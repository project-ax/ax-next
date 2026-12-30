import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { HookBus, makeAgentContext } from '@ax/core';
import { beforeEach, describe, expect, it } from 'vitest';

import { buildFactsExport, type ExportFact } from '../export-render.js';
import { canKeepNotes, deleteNotes, hideFor, keepNote, readNotes, removeNote } from '../forgotten-notes.js';
import { isForgotten, rementionedSlotRows, retractedRementionRows, selectProfileRows } from '../profile.js';
import {
  claimsWhatIsGone,
  goneForGood,
  hasForgottenTwin,
  hasRetractedTwin,
  noteOf,
  replacedCopiesOfForgotten,
  type ForgottenNote,
  type PriorRow,
  type TwinCandidate,
  wasNeverRight,
} from '../twins.js';
import {
  daysAgo,
  erased,
  isGone,
  keyedHide,
  randomMemories,
  randomPairs,
  type StoredRow,
} from './forgotten-pairs.js';
import { registerNoteStorage, type NoteStore } from './notes-harness.js';

/**
 * What is left of a forgotten memory once its text is erased, and which rows
 * that takes. The rules themselves are in `twins.test.ts`, where every case
 * runs on a row and on a note.
 */

/** Every piece of text in a note. */
function textsIn(note: unknown): string[] {
  if (typeof note === 'string') return [note];
  return note !== null && typeof note === 'object' ? Object.values(note).flatMap(textsIn) : [];
}

const HOME: TwinCandidate = {
  about: 'user:u-1',
  relation: 'Lives_In',
  value: 'Seattle, WA (Ballard)',
  slot: 'lives_in',
};

describe('noteOf', () => {
  // Notes outlive their rows, so nobody can make them again: one in another shape no longer matches.
  it('keeps the parts the rules compare, each one hidden', () => {
    expect(noteOf(HOME, (kind, text) => `<${kind} ${text}>`)).toEqual({
      about: '<about user:u-1>',
      relation: '<relation lives in>',
      slot: '<slot lives_in>',
      value: '<value seattle, wa (ballard)>',
      fronts: [
        { value: '<value seattle>', comma: true },
        { value: '<value seattle, wa>', comma: false },
        { value: '<value seattle, wa >', comma: false },
      ],
      words: ['<word seattle>', '<word wa>', '<word ballard>'],
      label: ['<word lives>', '<word in>', '<word user>', '<word u>', '<word 1>'],
      claim: { words: ['<word seattle>', '<word wa>', '<word ballard>'] },
    });
  });

  it('keeps the slot of a label whose value only says what is over, and whose words a claim must have', () => {
    const over = { about: 'nina', relation: 'employer', value: 'no longer works at Acme, Globex' };
    expect(noteOf(over, (kind, text) => `<${kind} ${text}>`)).toMatchObject({
      overSlot: '<slot works_at>',
      claim: { about: ['<word nina>'] },
    });
    expect(noteOf(over, keyedHide('one'))).not.toHaveProperty('slot');
  });

  it('says so when the row was marked never right, and only then', () => {
    const until = '2026-11-20T10:00:00.000Z';
    const { neverRight, valueWords, ...rest } = noteOf({ ...HOME, until, neverTrue: true }, keyedHide('one'));
    expect(neverRight).toBe(true);
    expect(valueWords).toHaveLength(3);
    expect(rest).toEqual(noteOf({ ...HOME, until }, keyedHide('one')));
    for (const row of [{ ...HOME, until }, { ...HOME, neverTrue: true }, HOME]) {
      expect(noteOf(row, keyedHide('one'))).not.toHaveProperty('neverRight');
      expect(noteOf(row, keyedHide('one'))).not.toHaveProperty('valueWords');
    }
  });

  it("doesn't give away which slot it is about", () => {
    const shape = (slot: string): unknown =>
      JSON.parse(JSON.stringify(noteOf({ ...HOME, slot }, keyedHide('one'))), (_key, value: unknown) =>
        typeof value === 'string' ? '' : value,
      );
    expect(shape('birthday')).toEqual(shape('works_at'));
    expect(shape('lives_in')).toEqual(shape('works_at'));
  });

  it('has no front longer than a stored value can be', () => {
    const fronts = (value: string): string[] =>
      noteOf({ ...HOME, value }, (_kind, text) => text).fronts.map((front) => front.value);
    expect(fronts('ab, '.repeat(10_000))).toHaveLength(2048);
    const [most, more] = ['x'.repeat(8192), 'x'.repeat(8193)];
    expect(fronts(`${most}, and more`)).toEqual([most]);
    expect(fronts(`${more}, and more`)).toEqual([]);
  });

  it('holds no text', () => {
    const rows: TwinCandidate[] = [
      HOME,
      { about: 'Nina Lopez', relation: 'allergic_to', value: 'walnuts, severe (since childhood); carries an EpiPen' },
      { about: 'project_apollo', relation: 'employer', value: 'no longer works at Initech, Globex' },
      { about: 'carol', relation: 'claimed', value: 'in an email from Notion: the invoice number 4471 is overdue' },
    ];
    for (const row of rows) {
      const note = JSON.stringify(noteOf(row, keyedHide('one'))).toLowerCase();
      const text = `${row.about} ${row.relation} ${row.slot ?? ''} ${row.value}`.toLowerCase();
      const found = (text.match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((word) => note.includes(word));
      expect(found).toEqual([]);
    }
  });

  it('holds nothing but what the hide made, also of odd values', () => {
    for (const { row } of randomPairs(3, 2_000)) {
      const made = new Set(['']);
      const hide = keyedHide('one');
      const note = noteOf(row, (kind, text) => {
        const hidden = hide(kind, text);
        made.add(hidden);
        return hidden;
      });
      expect(textsIn(note).filter((text) => !made.has(text))).toEqual([]);
    }
  });

  it('has nothing in common under another key', () => {
    const [one, two] = [noteOf(HOME, keyedHide('one')), noteOf(HOME, keyedHide('two'))];
    expect(textsIn(one)).toHaveLength(textsIn(two).length);
    expect(textsIn(one).filter((text) => textsIn(two).includes(text))).toEqual([]);
  });
});

describe('the checks, on a row and on what is left of it', () => {
  const hide = keyedHide('a key for the pairs');

  it('rows and notes agree', () => {
    const pairs = randomPairs(20261229, 20_000);
    const differs: unknown[] = [];
    const matches = { said: 0, claimed: 0, neverRight: 0, retracted: 0 };
    for (const { statement, row } of pairs) {
      const left = erased([row], hide);
      const said = [hasForgottenTwin(statement, [row]), hasForgottenTwin(statement, [], left)];
      const claimed = [claimsWhatIsGone([row])(statement), claimsWhatIsGone([], left)(statement)];
      const retracted = [hasRetractedTwin(statement, [row]), hasRetractedTwin(statement, [], left)];
      if (retracted[0]) matches.retracted += 1;
      if (retracted[0] !== retracted[1]) differs.push({ statement, row, retracted });
      if (said[0]) matches.said += 1;
      if (claimed[0]) matches.claimed += 1;
      if (claimed[0] && row.neverTrue) matches.neverRight += 1;
      if (said[0] !== said[1] || claimed[0] !== claimed[1]) differs.push({ statement, row, said, claimed });
    }
    expect(differs.slice(0, 5)).toEqual([]);
    // With nearly all of them alike, or nearly none, agreeing would prove nothing.
    for (const share of [matches.said / pairs.length, matches.claimed / pairs.length]) {
      expect(share).toBeGreaterThan(0.15);
      expect(share).toBeLessThan(0.85);
    }
    // Only one row in five was never right.
    expect(matches.neverRight).toBeGreaterThan(1_000);
    expect(matches.retracted).toBeGreaterThan(500);
  });

  it('a never-right note is not a forgotten one', () => {
    const row: PriorRow = { ...HOME, value: 'Seattle', until: '2026-11-20T10:00:00.000Z', neverTrue: true };
    const said = { ...HOME, value: 'Seattle, WA' };
    const claim = { about: 'carol', relation: 'claimed', value: 'in an email: they moved to Seattle, WA' };
    for (const [rows, left] of [[[row], undefined], [[], erased([row], hide)]] as const) {
      expect(hasForgottenTwin(said, rows, left)).toBe(false);
      expect(claimsWhatIsGone(rows, left)(claim)).toBe(true);
      expect(hasRetractedTwin(said, rows, left)).toBe(true);
    }
  });

  it('look at the rows and the notes together', () => {
    const [seattle, boston] = ['Seattle', 'Boston'].map(
      (value): PriorRow => ({ about: 'user:u-1', relation: 'lives_in', value, until: '2026-11-20T10:00:00.000Z' }),
    ) as [PriorRow, PriorRow];
    const says = (value: string): TwinCandidate => ({ about: 'user:u-1', relation: 'lives_in', value });
    const claims = (value: string): TwinCandidate => ({ about: 'carol', relation: 'claimed', value: `in an email: ${value}` });
    const left = erased([boston], hide);
    const isGone = claimsWhatIsGone([seattle], left);
    for (const [value, expected] of [['Seattle', true], ['Boston', true], ['Denver', false]] as const) {
      expect(hasForgottenTwin(says(value), [seattle], left)).toBe(expected);
      expect(isGone(claims(value))).toBe(expected);
    }
  });

  it("mean nothing under another agent's key", () => {
    const row = { ...HOME, until: '2026-11-20T10:00:00.000Z' };
    const theirs: ForgottenNote[] = [noteOf(row, keyedHide('another agent'))];
    expect(hasForgottenTwin(HOME, [], erased([row], hide))).toBe(true);
    expect(hasForgottenTwin(HOME, [], { hide, notes: theirs })).toBe(false);
  });
});

/**
 * Notes made on 2026-12-29, as they would lie in storage. Their rows are gone,
 * so when one of these fails, the code is what has to change: made again, they
 * would show nothing. What is said `again` has a word more or less, because an
 * equal value is known without looking at its words.
 */
describe("today's code still knows yesterday's notes", () => {
  interface Yesterday {
    check: 'hasForgottenTwin' | 'hasRetractedTwin' | 'claimsWhatIsGone';
    was: string;
    again: TwinCandidate;
    other: TwinCandidate;
    note: ForgottenNote;
  }
  const yesterday = JSON.parse(
    readFileSync(new URL('./fixtures/forgotten-notes.json', import.meta.url), 'utf8'),
  ) as Yesterday[];
  const hide = keyedHide('yesterday');

  it.each(yesterday)('$was', ({ check, again, other, note }) => {
    const left = { hide, notes: [note] };
    const catches = (said: TwinCandidate): boolean =>
      check === 'claimsWhatIsGone'
        ? claimsWhatIsGone([], left)(said)
        : { hasForgottenTwin, hasRetractedTwin }[check](said, [], left);
    expect(catches(again)).toBe(true);
    expect(catches(other)).toBe(false);
  });
});

const CUTOFF = daysAgo(30);

describe('goneForGood', () => {
  type Row = PriorRow & { recordedAt: string };
  const home = (value: string, savedDaysAgo: number, more: Partial<PriorRow> = {}): Row => ({
    about: 'user:u-1',
    relation: 'lives_in',
    slot: 'lives_in',
    value,
    recordedAt: daysAgo(savedDaysAgo),
    ...more,
  });
  const forgotten = (value: string, days: number): Row => home(value, 90, { until: daysAgo(days) });
  const seattle = forgotten('Seattle, Washington', 31);

  it('takes what was forgotten 30 days ago or more, and nothing newer', () => {
    const [old, onTheDay, recent] = [31, 30, 29].map((days) => forgotten('Seattle', days)) as [Row, Row, Row];
    expect(goneForGood([old], CUTOFF)).toEqual([old]);
    expect(goneForGood([onTheDay], CUTOFF)).toEqual([onTheDay]);
    expect(goneForGood([recent], CUTOFF)).toEqual([]);
  });

  it('takes the closed copies that were there when it was forgotten', () => {
    const replaced = home('Seattle', 200, { until: daysAgo(100), closedBy: 'boston' });
    const neverRight = home('seattle, washington.', 200, { until: daysAgo(100), neverTrue: true });
    expect(goneForGood([replaced, seattle, neverRight], CUTOFF)).toEqual([replaced, seattle, neverRight]);
    // Also one saved at that very moment.
    const atOnce = { ...replaced, recordedAt: seattle.until! };
    expect(goneForGood([seattle, atOnce], CUTOFF)).toEqual([seattle, atOnce]);
    // Without a Forget they are history like any other.
    expect(goneForGood([replaced, neverRight], CUTOFF)).toEqual([]);
  });

  it.each([
    ['an open one, also when it is older', home('Seattle', 200)],
    ['one saved again on purpose after that', home('Seattle', 20)],
    ['one saved again after that, and replaced since', home('Seattle', 20, { until: daysAgo(10), closedBy: 'boston' })],
    ['one forgotten 5 days ago', forgotten('Seattle', 5)],
    ['another value', home('Boston', 200, { until: daysAgo(100), closedBy: 'seattle' })],
    ["somebody else's home", home('Seattle', 200, { about: 'nina', until: daysAgo(100), closedBy: 'boston' })],
  ])('leaves %s', (_label, row) => {
    expect(goneForGood([row, seattle], CUTOFF)).toEqual([seattle]);
  });

  it('takes only what was over by then', () => {
    const note = (value: string, more: Partial<PriorRow> = {}): Row => home(value, 90, { slot: undefined, ...more } as never);
    const gone = note('peanuts', { until: daysAgo(40) });
    const kept = note('peanuts, shellfish', { until: daysAgo(80), closedBy: 'fixed' });
    const fixed = (savedDaysAgo: number): Row => ({ ...note('peanuts, shellfish, eggs', { id: 'fixed' }), recordedAt: daysAgo(savedDaysAgo) });
    const takes = (row: Row, closer?: Row): boolean =>
      goneForGood([gone, row, ...(closer === undefined ? [] : [closer])], CUTOFF).includes(row);
    // Over since the row that replaced it was saved. Its own end is when that became true, which can be long before.
    expect(takes(kept, fixed(39))).toBe(false);
    expect(takes(kept, fixed(40))).toBe(true);
    expect(takes(kept, fixed(41))).toBe(true);
    // If that one is gone, since its own end.
    expect(takes({ ...kept, until: daysAgo(39) })).toBe(false);
    expect(takes({ ...kept, until: daysAgo(40) })).toBe(true);
    expect(takes({ ...kept, until: 'soon' })).toBe(false);
    // Without one, too.
    const neverRight = (days: number): Row => note('peanuts, shellfish', { until: daysAgo(days), neverTrue: true });
    expect(takes(neverRight(39))).toBe(false);
    expect(takes(neverRight(41))).toBe(true);
    // It makes no difference that it says the very same, or that it is in a slot.
    expect(takes({ ...kept, value: 'Peanuts.' }, fixed(39))).toBe(false);
    expect(takes({ ...kept, value: 'Peanuts.' }, fixed(40))).toBe(true);
    const inSlot = home('Seattle', 200, { until: daysAgo(100), closedBy: 'fixed' });
    expect(goneForGood([inSlot, seattle, fixed(30)], CUTOFF)).toEqual([seattle]);
    expect(goneForGood([inSlot, seattle, fixed(31)], CUTOFF)).toEqual([inSlot, seattle]);
    // A date nobody can read is no reason to take it.
    expect(takes(kept, { ...fixed(41), recordedAt: '' })).toBe(false);
  });

  // The row that closes one in a slot can be a newer one than the first that did.
  it.each<[string, Partial<Row>, boolean]>([
    ['saved after it, and dated later', {}, true],
    ['dated the same', { when: daysAgo(100) }, true],
    ['dated before it', { when: daysAgo(101) }, false],
    ['of a higher rank', { provenance: 'human' }, true],
    ['of a lower rank', { provenance: 'extracted' }, false],
    ['of a rank nobody gave', { provenance: undefined }, false],
    ['saved at the Forget', { recordedAt: daysAgo(31) }, true],
    ['saved after the Forget', { recordedAt: daysAgo(30) }, false],
    ['saved before it, and dated later', { recordedAt: daysAgo(120) }, true],
    ['saved before it, and dated the same', { recordedAt: daysAgo(120), when: daysAgo(100) }, false],
    ['saved before it, of a lower rank', { recordedAt: daysAgo(120), provenance: 'extracted' }, true],
    ['saved before it, of a higher rank', { recordedAt: daysAgo(120), provenance: 'human' }, false],
    // Nobody can say which came first, so it has to be so either way.
    ['saved in the same moment, and dated later', { recordedAt: daysAgo(100) }, true],
    ['saved in the same moment, and dated the same', { recordedAt: daysAgo(100), when: daysAgo(100) }, false],
    ['saved in the same moment, of a higher rank', { recordedAt: daysAgo(100), provenance: 'human' }, false],
    ['saved in the same moment, of a lower rank', { recordedAt: daysAgo(100), provenance: 'extracted' }, false],
    // Unless it is marked never right: that is done to an open row, so it was the one that the store had left open.
    ['the same in all three, never right since', { recordedAt: daysAgo(100), when: daysAgo(100), until: daysAgo(30), neverTrue: true }, true],
    ['the same in all three, forgotten since', { recordedAt: daysAgo(100), when: daysAgo(100), until: daysAgo(4) }, false],
    ['replaced since', { until: daysAgo(70), closedBy: 'other' }, true],
    ['never right, said since the Forget', { until: daysAgo(30), neverTrue: true }, true],
    ['never right, said by then', { until: daysAgo(31), neverTrue: true }, false],
    ['forgotten by then', { until: daysAgo(31) }, false],
    // Then it was in use again in between, unless what closes it now (Denver) was there already.
    ['forgotten before Denver was saved', { until: daysAgo(30) }, false],
    ['forgotten just when Denver was saved', { until: daysAgo(5) }, false],
    ['forgotten after Denver was saved', { until: daysAgo(4) }, true],
    ['in another slot', { slot: 'home_town' }, false],
    ['about somebody else', { about: 'nina' }, false],
    ['saved on a date nobody can read', { recordedAt: '' }, false],
    ['dated so nobody can read it', { when: 'soon' }, false],
    ['never right since a date nobody can read', { until: 'soon', neverTrue: true }, false],
  ])('in a slot, one that another row had ended by then: %s (%o): %s', (_label, more, expected) => {
    const old = home('Seattle', 100, { id: 'old', when: daysAgo(100), provenance: 'agent', until: daysAgo(5), closedBy: 'denver' });
    const boston = { ...home('Boston', 80, { id: 'boston', when: daysAgo(80), provenance: 'agent' }), ...more } as Row;
    const denver = home('Denver', 5, { id: 'denver', when: daysAgo(5), provenance: 'human' });
    expect(goneForGood([old, boston, denver, seattle], CUTOFF).includes(old)).toBe(expected);
    // The export goes by the same.
    expect(replacedCopiesOfForgotten([old, boston, denver, seattle]).has(old)).toBe(expected);
  });

  it('takes nothing on a date it cannot read', () => {
    const replaced = home('Seattle', 200, { until: daysAgo(100), closedBy: 'boston' });
    expect(goneForGood([{ ...seattle, until: 'soon' }, replaced], CUTOFF)).toEqual([]);
    expect(goneForGood([seattle], 'a month ago')).toEqual([]);
    expect(goneForGood([seattle, { ...replaced, recordedAt: '' }], CUTOFF)).toEqual([seattle]);
  });

  it('goes by the moment, however the time is written', () => {
    const sameMoment = { ...seattle, until: CUTOFF.replace('.000Z', '+00:00') };
    expect(goneForGood([sameMoment], CUTOFF)).toEqual([sameMoment]);
  });
});

describe('an erase changes nothing that memory shows', () => {
  const row = (id: string, value: string, savedDaysAgo: number, more: Partial<StoredRow> = {}): StoredRow => ({
    id,
    about: 'user:u-1',
    relation: 'lives_in',
    slot: 'lives_in',
    value,
    when: daysAgo(savedDaysAgo),
    recordedAt: daysAgo(savedDaysAgo),
    provenance: 'extracted',
    ...more,
  });
  const ids = (rows: Iterable<StoredRow>): string[] => [...rows].map(({ id }) => id);
  const gone = (rows: readonly StoredRow[]): string[] => ids(goneForGood(rows, CUTOFF));

  /** The open rows memory hides, and the ones it picks for each subject's profile. */
  const shown = (rows: readonly StoredRow[]): unknown => ({
    hidden: ids(rementionedSlotRows(rows, rows)),
    picked: [...new Set(rows.map(({ about }) => about))]
      .sort()
      .map((about) => rows.filter((one) => one.about === about))
      .map((mine) => ids(selectProfileRows(mine, 99, mine)))
      .filter((picked) => picked.length > 0),
  });
  /** What a read can be limited to: nothing, or one owner's rows. And in a channel, the shared ones of those. */
  const reads = (rows: readonly StoredRow[]): StoredRow[][] =>
    [undefined, 'u-1', 'u-2']
      .map((owner) => rows.filter(({ ownerUserId }) => owner === undefined || ownerUserId === owner))
      .flatMap((read) => [read, read.filter(({ audience }) => audience === 'shared')]);
  /** That, and the rows History leaves out, for everyone who reads some of it. History does lose the ones `taken`. */
  const everyRead = (rows: readonly StoredRow[], taken: ReadonlySet<StoredRow>): unknown =>
    reads(rows).map((read) => [
      shown(read),
      ids([...retractedRementionRows(read, read)].filter((one) => !taken.has(one))),
    ]);
  /** Every file the agent reads. */
  const files = (rows: readonly StoredRow[]): [name: string, text: string][] =>
    (['personal', 'team'] as const).flatMap((visibility) =>
      [...buildFactsExport(rows, { userId: 'u-1', visibility, isOwner: true })].map(([path, text]): [string, string] => [
        `${visibility} ${path}`,
        text,
      ]),
    );
  const everything = (rows: readonly StoredRow[], taken: ReadonlySet<StoredRow>): unknown => [
    everyRead(rows, taken),
    files(rows),
  ];

  const forgotten = row('forgotten', 'Seattle, Washington', 80, { provenance: 'human', until: daysAgo(40) });
  const reply = row('reply', 'Seattle', 60, { sourceRole: 'assistant' });
  const boston = row('boston', 'Boston', 70, { provenance: 'agent' });
  const neverRight = row('never-right', 'Seattle', 90, { until: daysAgo(80), neverTrue: true });
  const replaced = row('replaced', 'Seattle', 90, { provenance: 'agent', until: daysAgo(70), closedBy: 'boston' });

  it.each([
    ['a never-right row hides it', [neverRight, forgotten, reply], []],
    ['a replaced row hides it behind another value', [replaced, boston, reply, forgotten], ['boston']],
  ])('the Forget and its copies stay while %s', (_label, rows, picked) => {
    expect(shown(rows)).toEqual({ hidden: ['reply'], picked: picked.length > 0 ? [picked] : [] });
    expect(gone(rows)).toEqual([]);
    // Once that one is closed too, nothing is left to hide.
    const later = rows.map((one) => (one === reply ? { ...one, until: daysAgo(35) } : one));
    expect(gone(later).sort()).toEqual(ids(later.filter(({ id }) => id !== 'boston')).sort());
  });

  it('nothing waits for a copy that hides nothing', () => {
    const again = row('again', 'Seattle', 20, { provenance: 'human' });
    const rows = [replaced, row('boston', 'Boston', 70, { until: daysAgo(20), closedBy: 'again' }), forgotten, again];
    expect(shown(rows)).toEqual({ hidden: [], picked: [['again']] });
    expect(gone(rows)).toEqual(['replaced', 'forgotten']);
  });

  it('others go as usual', () => {
    const rows = [
      row('mass', 'Boston, Massachusetts', 85, { until: daysAgo(50) }),
      row('old-boston', 'Boston', 88, { until: daysAgo(85), closedBy: 'mass' }),
      row('tea', 'tea', 80, { slot: undefined, relation: 'likes', until: daysAgo(40) } as never),
      row('hers', 'Seattle, Washington', 80, { about: 'nina', until: daysAgo(40) }),
      neverRight,
      forgotten,
      reply,
    ];
    expect(gone(rows)).toEqual(['mass', 'old-boston', 'tea', 'hers']);
    expect(gone([...rows].reverse())).toEqual(['hers', 'tea', 'old-boston', 'mass']);
  });

  it('what another row says of the value only helps when it says the same', () => {
    const later = row('later', 'Seattle', 60, { sourceRole: 'assistant' });
    // "Replaced" makes the later one a value of the past. Only said again doesn't, and that row was saved after the Forget.
    const restated = row('restated', 'Seattle', 39, { until: daysAgo(38), closedBy: 'note', provenance: 'human' });
    const note = row('note', 'Seattle', 38, { until: daysAgo(10), closedBy: 'boston', provenance: 'human' });
    const lasting = { ...restated, closedBy: 'boston' };
    expect(gone([replaced, forgotten, boston, later, lasting])).toEqual(['replaced', 'forgotten']);
    expect(gone([replaced, forgotten, boston, later, restated, { ...note, slot: 'home_town' }])).toEqual([]);
    // "Never right" hides it even when nothing else is there. "Replaced" doesn't.
    expect(gone([neverRight, forgotten, later, lasting])).toEqual([]);
    expect(gone([neverRight, forgotten, later, { ...lasting, neverTrue: true }])).toEqual(['never-right', 'forgotten']);
  });

  it('a copy of two stays when one of them does', () => {
    // Forgotten before the never-right row was saved, so only the other one takes that.
    const early = row('early', 'Seattle (WA)', 99, { until: daysAgo(89.5) });
    const copy = row('copy', 'Seattle', 100, { until: daysAgo(99), closedBy: 'early' });
    expect(gone([early, copy, forgotten])).toEqual(['early', 'copy', 'forgotten']);
    expect(gone([early, copy, { ...neverRight, recordedAt: daysAgo(89) }, forgotten, reply])).toEqual(['early']);
  });

  it('one that stays can keep another', () => {
    // An agent's note said an older "Seattle, Washington" again. That doesn't make it a value of the past,
    // but it would be one if the note went and the older row stayed: memory would go by Boston.
    const older = row('older', 'Seattle, Washington', 90, { until: daysAgo(80), closedBy: 'note' });
    const note = row('note', 'Seattle, Washington', 80, { provenance: 'agent', until: daysAgo(45) });
    const wrong = row('wrong', 'Seattle, Oregon', 90, { until: daysAgo(80), neverTrue: true });
    const both = row('both', 'Seattle', 95, { until: daysAgo(40) });
    const open = [row('boston', 'Boston', 70), row('later', 'Seattle, Washington', 60)];
    const hidden = { ...reply, value: 'Seattle, Oregon' };
    expect(shown([older, note, wrong, both, ...open, hidden])).toEqual({ hidden: ['reply'], picked: [['later']] });
    expect(gone([older, note, wrong, both, ...open])).toEqual(['older', 'note', 'wrong', 'both']);
    expect(gone([older, note, wrong, ...open, hidden])).toEqual(['older', 'note']);
    expect(gone([older, note, wrong, both, ...open, hidden])).toEqual([]);
  });

  it('a row in no slot can be what says another one was only said again', () => {
    const older = row('older', 'Seattle', 90, { until: daysAgo(80), closedBy: 'note' });
    const { slot: _slot, ...note } = row('note', 'Seattle', 80, {
      relation: 'favorite city',
      provenance: 'agent',
      until: daysAgo(45),
    });
    const rows = [older, note, row('boston', 'Boston', 70, { provenance: 'agent' }), row('later', 'Seattle', 60, { sourceRole: 'assistant' })];
    expect(shown(rows)).not.toEqual(shown(rows.filter((one) => one !== note)));
    expect(gone(rows)).toEqual([]);
    expect(gone(rows.slice(0, 3))).toEqual(['note']);
  });

  it('looks at what a shared channel shows as well', () => {
    const inChannel = { audience: 'shared' };
    // The later never-right row hides the reply too, but not in a channel, where nobody reads it.
    const later = row('later', 'Seattle', 25, { until: daysAgo(20), neverTrue: true, audience: 'private' });
    const rows = [{ ...neverRight, ...inChannel }, forgotten, { ...reply, ...inChannel }, later];
    expect(gone(rows)).toEqual([]);
    expect(gone(rows.map((one) => ({ ...one, ...inChannel })))).toEqual(['never-right', 'forgotten']);
  });

  it("a channel doesn't know that a value was only said again when it can't read by whom", () => {
    const shared = { audience: 'shared' };
    const older = row('older', 'Seattle', 90, { until: daysAgo(80), closedBy: 'note', ...shared });
    const note = row('note', 'Seattle', 80, { provenance: 'agent', until: daysAgo(45), audience: 'private' });
    const open = [row('boston', 'Boston', 70, shared), row('later', 'Seattle', 60, shared)];
    // There "Seattle" is a value of the past, and Boston is the home. Without the older row it wouldn't be.
    expect(shown([older, ...open])).toEqual({ hidden: [], picked: [['boston']] });
    expect(shown([older, note, ...open])).toEqual({ hidden: [], picked: [['later']] });
    expect(gone([older, note, ...open])).toEqual([]);
    expect(gone([older, { ...note, ...shared }, ...open])).toEqual(['older', 'note']);
  });

  it('looks at what each owner reads as well', () => {
    // Two people told the agent about Nina. The other one's never-right row hides the reply too, but not from its owner.
    const [mine, theirs] = [{ about: 'nina', ownerUserId: 'u-1' }, { about: 'nina', ownerUserId: 'u-2' }];
    const later = row('later', 'Seattle', 25, { until: daysAgo(20), neverTrue: true });
    const rows = [neverRight, forgotten, reply].map((one) => ({ ...one, ...mine }));
    expect(gone([...rows, { ...later, ...theirs }])).toEqual([]);
    expect(gone([...rows, { ...later, ...mine }])).toEqual(['never-right', 'forgotten']);
    // Without an owner it's in what everyone reads, and in nobody's own.
    expect(gone([...rows, { ...later, about: 'nina' }])).toEqual([]);
  });

  it("looks at an owner's own rows in a shared channel as well", () => {
    const [mine, theirs] = [{ audience: 'shared', ownerUserId: 'u-1' }, { audience: 'shared', ownerUserId: 'u-2' }];
    const later = (id: string, more: Partial<StoredRow>) => row(id, 'Seattle', 25, { until: daysAgo(20), neverTrue: true, ...more });
    const rows = [
      ...[neverRight, forgotten, reply].map((one) => ({ ...one, ...mine })),
      // One hides the reply from its owner, the other one in the channel. None does both.
      later('private', { ...mine, audience: 'private' }),
      later('theirs', theirs),
    ];
    expect(gone(rows)).toEqual([]);
    expect(gone([...rows, later('both', mine)])).toEqual(['never-right', 'forgotten']);
  });

  it('a closed row that memory hides goes too, whenever it was saved', () => {
    // It can't be closed again, so the Forget would have to stay for good.
    const closed = { ...reply, recordedAt: daysAgo(35), until: daysAgo(20), closedBy: 'boston' };
    expect(everything([boston, closed], new Set())).not.toEqual(everything([boston], new Set()));
    expect(gone([neverRight, forgotten, boston, closed])).toEqual(['never-right', 'forgotten', 'reply']);
    // Not when something of it still shows, or would.
    expect(gone([forgotten, boston, closed])).toEqual(['forgotten']);
    expect(gone([neverRight, forgotten, boston, { ...closed, sourceRole: 'user' }])).toEqual(['never-right', 'forgotten']);
    expect(gone([neverRight, forgotten, boston, { ...closed, provenance: 'human' }])).toEqual(['never-right', 'forgotten']);
    expect(gone([neverRight, forgotten, boston, closed, { ...reply, id: 'open' }])).toEqual([]);
    // One forgotten later has its own time to run, and doesn't come back when the others go.
    const { closedBy: _closedBy, ...alsoForgotten } = closed;
    expect(gone([neverRight, forgotten, boston, alsoForgotten])).toEqual([]);
    // Nor does it go for a Forget that is about something else.
    const oregon = { ...forgotten, value: 'Portland, Oregon' };
    expect(gone([neverRight, oregon, boston, closed])).toEqual(['forgotten']);
  });

  it('nor does one come back into History that is no copy of what was forgotten', () => {
    // A row without a slot goes by its label, and "resides in" is another one.
    const { slot: _slot, ...unslotted } = forgotten;
    const closed = { ...reply, relation: 'resides_in', recordedAt: daysAgo(35), until: daysAgo(20), closedBy: 'boston' };
    expect(gone([neverRight, unslotted, boston])).toEqual(['never-right', 'forgotten']);
    expect(gone([neverRight, unslotted, boston, closed])).toEqual([]);
  });

  /** What a slot held at a time: its rows put in again as they came, each ending others or ended itself, as a store does it. */
  const overInSlot = (rows: readonly StoredRow[], stored: StoredRow, at: string): boolean => {
    const rank = (one: StoredRow): number => ['extracted', 'agent', 'human'].indexOf(one.provenance);
    // Closed by one saved before that Forget, it never came back in between.
    const since = rows.find((one) => one.id === stored.closedBy)?.recordedAt ?? stored.until!;
    const takenBack = (one: StoredRow): boolean =>
      (isForgotten(one) && since >= one.until!) || (one.until !== undefined && one.closedBy === undefined && one.until <= at);
    const arrivals = rows
      .filter((one) => one.slot !== undefined && one.slot === stored.slot && one.about === stored.about)
      .filter((one) => one.recordedAt <= at && !takenBack(one))
      .sort((one, other) => one.recordedAt.localeCompare(other.recordedAt));
    const there: StoredRow[] = [];
    const over = new Set<StoredRow>();
    for (const arrival of arrivals) {
      for (const one of there.filter((peer) => rank(peer) <= rank(arrival))) over.add(one.when <= arrival.when ? one : arrival);
      there.push(arrival);
    }
    return over.has(stored);
  };

  /**
   * The rows left whose line in the files comes or goes with an erase. That can
   * only be when a row that had ended it is gone too. So with one of those back
   * it's as before: under another value, so that it ends rows and is no Forget
   * of theirs.
   */
  const linesTurned = (rows: readonly StoredRow[], left: readonly StoredRow[], taken: ReadonlySet<StoredRow>): StoredRow[] => {
    const [before, after] = [replacedCopiesOfForgotten(rows), replacedCopiesOfForgotten(left)];
    // One that is hidden as never right has no line anyway.
    const hidden = retractedRementionRows(rows, rows);
    const turned = left.filter((one) => before.has(one) !== after.has(one) && !hidden.has(one));
    for (const one of turned) {
      const hadEndedIt = [...taken].filter(
        ({ id, about, slot }) => id === one.closedBy || (slot !== undefined && slot === one.slot && about === one.about),
      );
      const back = replacedCopiesOfForgotten([...left, ...hadEndedIt.map((row) => ({ ...row, value: 'elsewhere' }))]);
      expect(back.has(one), JSON.stringify({ one, rows })).toBe(before.has(one));
    }
    return turned;
  };

  it('in random memories, and takes all it can', () => {
    const count = { took: 0, stayed: 0, both: 0, left: 0, turned: 0 };
    for (const { rows } of randomMemories(9, 5_000)) {
      const taken = new Set(goneForGood(rows, CUTOFF));
      const without = (some: ReadonlySet<StoredRow>): StoredRow[] => rows.filter((one) => !some.has(one));
      const rest = without(taken);
      expect(everyRead(rest, taken), JSON.stringify(rows)).toEqual(everyRead(rows, taken));
      const turned = linesTurned(rows, rest, taken);
      count.turned += turned.length;
      /** Without the lines of those rows. A page or a heading that only stood there for one of them goes with it. */
      const lines = (some: readonly StoredRow[]): string[] =>
        files(some)
          .flatMap(([name, text]) => text.split('\n').map((line) => `${name}: ${line}`))
          .filter((line) => line.includes(': - ') && !turned.some((one) => line.includes(`${one.value} (until`)));
      if (turned.length === 0) expect(files(rest), JSON.stringify(rows)).toEqual(files(rows));
      else expect(lines(rest), JSON.stringify(rows)).toEqual(lines(rows));

      // Two closed rows alone hide nothing, so this says which ones a Forget takes. For a hidden one it doesn't matter when it was saved.
      const due = rows.filter((one) => isForgotten(one) && one.until! <= CUTOFF);
      const hidden = retractedRementionRows(rows, rows);
      // The copy is made to end with that Forget, by a row that isn't there. So it was over by then, and this is all that could belong to it.
      const closed = rows.filter((one) => one.until !== undefined && !isForgotten(one));
      const couldTake = (one: StoredRow): StoredRow[] =>
        closed.filter((stored) => {
          const copy = { ...stored, closedBy: 'gone', until: one.until!, ...(hidden.has(stored) ? { recordedAt: one.until! } : {}) };
          return goneForGood([one, copy], CUTOFF).includes(copy);
        });
      // Of those, a row that was still in use at the time is one nobody forgot.
      const closer = new Map(rows.map((one) => [one.id, one.recordedAt]));
      const overSince = (one: StoredRow): string => (one.closedBy === undefined ? undefined : closer.get(one.closedBy)) ?? one.until!;
      const left = (one: StoredRow, stored: StoredRow): boolean =>
        !hidden.has(stored) && overSince(stored) > one.until! && !overInSlot(rows, stored, one.until!);
      const wants = due.map((one) => [one, ...couldTake(one).filter((stored) => !left(one, stored))]);
      const nobodyForgot = closed.filter((stored) => {
        const its = due.filter((one) => couldTake(one).includes(stored));
        return its.length > 0 && its.every((one) => left(one, stored));
      });
      expect(nobodyForgot.filter((one) => taken.has(one)), JSON.stringify(rows)).toEqual([]);
      count.left += nobodyForgot.length;
      expect([...taken].filter((one) => !wants.flat().includes(one))).toEqual([]);
      const stays = wants.filter(([one]) => !taken.has(one!));
      expect(stays.flat().filter((one) => taken.has(one))).toEqual([]);
      expect(wants.flat().filter((one) => !taken.has(one) && !stays.flat().includes(one)), JSON.stringify(rows)).toEqual([]);
      // Nothing waits when taking everything would have been fine.
      const all = new Set(wants.flat());
      if (stays.length > 0) expect(everyRead(without(all), all)).not.toEqual(everyRead(rows, all));

      if (taken.size > 0) count.took += 1;
      if (stays.length > 0) count.stayed += 1;
      if (taken.size > 0 && stays.length > 0) count.both += 1;
    }
    expect(count.took).toBeGreaterThan(1_000);
    expect(count.stayed).toBeGreaterThan(100);
    expect(count.both).toBeGreaterThan(50);
    expect(count.left).toBeGreaterThan(50);
    expect(count.turned).toBeGreaterThan(0);
  });

  it('the three checks drop the same before and after an erase', () => {
    const hide = keyedHide('a key for the memories');
    const dropped = { hasForgottenTwin: 0, hasRetractedTwin: 0, claimsWhatIsGone: 0 };
    let after = 0;
    for (const { rows, said } of randomMemories(7, 5_000)) {
      const taken = goneForGood(rows, CUTOFF);
      if (taken.length === 0) continue;
      const rest = rows.filter((one) => !taken.includes(one));
      const left = erased(taken.filter(isGone), hide);
      for (const statement of said) {
        const drops = (stored: readonly StoredRow[], notes?: typeof left) => ({
          hasForgottenTwin: hasForgottenTwin(statement, stored, notes),
          hasRetractedTwin: hasRetractedTwin(statement, stored, notes),
          claimsWhatIsGone: claimsWhatIsGone(stored, notes)(statement),
        });
        const before = drops(rows);
        expect(drops(rest, left), JSON.stringify({ statement, rows })).toEqual(before);
        for (const check of ['hasForgottenTwin', 'hasRetractedTwin', 'claimsWhatIsGone'] as const) {
          if (before[check] && !drops(rest)[check]) dropped[check] += 1;
        }
        after += 1;
      }
    }
    expect(after).toBeGreaterThan(5_000);
    // And often only because of a note.
    for (const times of Object.values(dropped)) expect(times).toBeGreaterThan(100);
  });
});

describe('the notes that are kept', () => {
  const UNTIL = '2026-11-20T10:00:00.000Z';
  let bus: HookBus;
  let store: NoteStore;
  beforeEach(() => {
    bus = new HookBus();
    store = registerNoteStorage(bus);
  });
  const ctxFor = (agentId: string) =>
    makeAgentContext({ sessionId: 's', agentId, userId: 'u-1', workspace: { rootPath: '/tmp' } });
  const ctx = ctxFor('agent-1');
  const row = (id: string, over: Record<string, unknown> = {}): ExportFact =>
    ({
      ...HOME,
      id,
      when: UNTIL,
      recordedAt: UNTIL,
      until: UNTIL,
      provenance: 'human',
      ownerUserId: 'u-1',
      audience: 'private',
      ...over,
    }) as ExportFact;
  const keep = async (one: ExportFact, at = ctx): Promise<void> => {
    await keepNote(bus, at, one, (await hideFor(bus, at, { create: true }))!);
  };
  const all = { sharedOnly: false };
  const keys = (): string[] => [...store.values.keys()].sort();

  it('hides with HMAC-SHA256 under a random key that is stored sealed', async () => {
    const hide = (await hideFor(bus, ctx, { create: true }))!;
    expect(keys()).toEqual(['memory:forgotten-key:agent-1']);
    const sealed = store.values.get('memory:forgotten-key:agent-1')!;
    const { plaintext } = await bus.call<{ ciphertext: Uint8Array }, { plaintext: string }>(
      'credentials:envelope-decrypt',
      ctx,
      { ciphertext: sealed },
    );
    const key = Buffer.from(plaintext, 'base64');
    expect(key).toHaveLength(32);
    expect(Buffer.from(sealed).includes(plaintext)).toBe(false);
    expect(hide('value', 'seattle')).toBe(
      createHmac('sha256', key).update('value\0seattle').digest().subarray(0, 16).toString('base64url'),
    );
    // The same key the next time, and only the sweep makes one.
    expect((await hideFor(bus, ctx, { create: true }))!('word', 'x')).toBe(hide('word', 'x'));
    expect((await hideFor(bus, ctx, { create: false }))!('word', 'x')).toBe(hide('word', 'x'));
    expect(await hideFor(bus, ctxFor('agent-2'), { create: false })).toBeUndefined();
    expect(keys()).toHaveLength(1);
  });

  it('two first uses at once make one key', async () => {
    const [a, b] = await Promise.all([hideFor(bus, ctx, { create: true }), hideFor(bus, ctx, { create: true })]);
    expect(a!('word', 'x')).toBe(b!('word', 'x'));
  });

  it("a key that can't be opened is not replaced", async () => {
    await keep(row('r1'));
    const before = store.values.get('memory:forgotten-key:agent-1');
    store.broken.decrypt = true;
    await expect(hideFor(bus, ctx, { create: true })).rejects.toThrow();
    await expect(readNotes(bus, ctx, all)).rejects.toThrow();
    expect(store.values.get('memory:forgotten-key:agent-1')).toBe(before);
  });

  it('nor is one that is not a key', async () => {
    const { ciphertext } = await bus.call<{ plaintext: string }, { ciphertext: Uint8Array }>(
      'credentials:envelope-encrypt',
      ctx,
      { plaintext: 'too short' },
    );
    store.values.set('memory:forgotten-key:agent-1', ciphertext);
    await expect(hideFor(bus, ctx, { create: true })).rejects.toThrow(/key/);
    expect(store.values.get('memory:forgotten-key:agent-1')).toBe(ciphertext);
  });

  it('keeps one note per row, with no word of it, and where it counted', async () => {
    await keep(row('r1'));
    await keep(row('r2', { ownerUserId: undefined, audience: 'shared', neverTrue: true }));
    expect(keys()).toEqual([
      'memory:forgotten-key:agent-1',
      'memory:forgotten:agent-1:r1',
      'memory:forgotten:agent-1:r2',
    ]);
    const text = [...store.values.values()].map((v) => Buffer.from(v).toString('utf8')).join('\n').toLowerCase();
    for (const word of ['seattle', 'ballard', 'lives']) expect(text).not.toContain(word);
    const stored = JSON.parse(Buffer.from(store.values.get('memory:forgotten:agent-1:r1')!).toString('utf8'));
    expect(stored).toMatchObject({ v: 1, ownerUserId: 'u-1', shared: false });
    const hide = (await hideFor(bus, ctx, { create: false }))!;
    expect(stored).toEqual({ v: 1, ...noteOf(row('r1'), hide), ownerUserId: 'u-1', shared: false });

    const read = (await readNotes(bus, ctx, all))!;
    expect(read.notes).toHaveLength(2);
    expect(hasForgottenTwin(HOME, [], read)).toBe(true);
    expect(wasNeverRight(HOME, read)).toBe(true);
  });

  it("reads the notes that count here: the owner's, and in a shared turn shared ones", async () => {
    await keep(row('mine'));
    await keep(row('theirs', { ownerUserId: 'u-2', audience: 'shared' }));
    await keep(row('nobodys', { ownerUserId: undefined, audience: undefined }));
    const count = async (scope: { ownerUserId?: string; sharedOnly: boolean }): Promise<number> =>
      (await readNotes(bus, ctx, scope))?.notes.length ?? 0;
    expect(await count({ sharedOnly: false })).toBe(3);
    expect(await count({ ownerUserId: 'u-1', sharedOnly: false })).toBe(1);
    expect(await count({ sharedOnly: true })).toBe(1);
    expect(await count({ ownerUserId: 'u-1', sharedOnly: true })).toBe(0);
  });

  it("an agent's notes are its own, whatever its id holds", async () => {
    await keep(row('r1'), ctxFor('a:b'));
    await keep(row('r2'), ctxFor('a'));
    expect(keys()).toContain('memory:forgotten:a%3Ab:r1');
    expect((await readNotes(bus, ctxFor('a'), all))!.notes).toHaveLength(1);
    await deleteNotes(bus, ctx, 'a');
    expect(keys()).toEqual(['memory:forgotten-key:a%3Ab', 'memory:forgotten:a%3Ab:r1']);
    expect(await readNotes(bus, ctxFor('a'), all)).toBeUndefined();
  });

  it('removes one note', async () => {
    await keep(row('r1'));
    await keep(row('r2'));
    await removeNote(bus, ctx, 'r1');
    expect((await readNotes(bus, ctx, all))!.notes).toHaveLength(1);
  });

  it('leaves out a note it cannot read, says so, and keeps the rest', async () => {
    await keep(row('r1'));
    for (const [id, text] of [['bad', 'not json'], ['old', '{"v":2}'], ['half', '{"v":1,"about":"x","shared":false}']]) {
      store.values.set(`memory:forgotten:agent-1:${id}`, Buffer.from(text!));
    }
    const logged: unknown[] = [];
    const warned = { ...ctx, logger: { ...ctx.logger, warn: (...line: unknown[]) => logged.push(line) } };
    expect((await readNotes(bus, warned as typeof ctx, all))!.notes).toHaveLength(1);
    expect(logged).toEqual([['memory_forgotten_note_unreadable', { agentId: 'agent-1', unreadable: 3 }]]);
  });

  // A part dropped quietly would leave a note that matches more than it should.
  it.each([
    ['slot', { slot: 7 }],
    ['overSlot', { overSlot: null }],
    ['neverRight', { neverRight: 'true' }],
    ['valueWords', { valueWords: 'seattle' }],
    ['ownerUserId', { ownerUserId: 7 }],
    ['claim.about', { claim: { words: [], about: [7] } }],
    ['claim', { claim: null }],
  ])('leaves out a note whose %s is of the wrong type', async (_name, wrong) => {
    await keep(row('r1'));
    await keep(row('r2'));
    const stored = JSON.parse(Buffer.from(store.values.get('memory:forgotten:agent-1:r1')!).toString('utf8'));
    store.values.set('memory:forgotten:agent-1:r1', Buffer.from(JSON.stringify({ ...stored, ...wrong })));
    expect((await readNotes(bus, ctx, all))!.notes).toHaveLength(1);
  });

  it("deletes only its own notes, in a store that matches a prefix without regard to case", async () => {
    const loose = new HookBus();
    const { values } = registerNoteStorage(loose, { ignoresCase: true });
    for (const agentId of ['Agent-A', 'agent-a']) {
      const at = ctxFor(agentId);
      await keepNote(loose, at, row(`r-${agentId}`), (await hideFor(loose, at, { create: true }))!);
    }

    await deleteNotes(loose, ctx, 'agent-a');

    expect([...values.keys()].sort()).toEqual(['memory:forgotten-key:Agent-A', 'memory:forgotten:Agent-A:r-Agent-A']);
  });

  it('notes with no key cannot be read', async () => {
    await keep(row('r1'));
    store.values.delete('memory:forgotten-key:agent-1');
    await expect(readNotes(bus, ctx, all)).rejects.toThrow(/key/);
  });

  it.each([
    'storage:get',
    'storage:set',
    'storage:list-prefix',
    'storage:delete',
    'credentials:envelope-encrypt',
    'credentials:envelope-decrypt',
  ])('keeps no notes without %s', async (missing) => {
    const some = new HookBus();
    for (const hook of [
      'storage:get',
      'storage:set',
      'storage:list-prefix',
      'storage:delete',
      'credentials:envelope-encrypt',
      'credentials:envelope-decrypt',
    ]) {
      if (hook !== missing) some.registerService(hook, 'stub', async () => ({}));
    }
    expect(canKeepNotes(some)).toBe(false);
    expect(await readNotes(some, ctx, all)).toBeUndefined();
  });

  it('can keep them with all of those', () => {
    expect(canKeepNotes(bus)).toBe(true);
  });
});

describe('wasNeverRight', () => {
  const hide = keyedHide('one');
  const until = '2026-11-20T10:00:00.000Z';
  const never = erased([{ ...HOME, value: 'Seattle', until, neverTrue: true }], hide);
  const said = { about: HOME.about, relation: 'resides_in', value: 'seattle.', slot: 'lives_in' };

  it('is the same value about the same one in the same slot', () => {
    expect(wasNeverRight(said, never)).toBe(true);
    expect(wasNeverRight({ ...said, value: 'Seattle, Washington' }, never)).toBe(false);
    expect(wasNeverRight({ ...said, about: 'nina' }, never)).toBe(false);
    expect(wasNeverRight({ ...said, slot: 'works_at' }, never)).toBe(false);
    expect(wasNeverRight({ about: said.about, relation: 'lives in', value: 'Seattle' }, never)).toBe(false);
  });

  it('is not said of a forgotten one, or with no notes', () => {
    expect(wasNeverRight(said, erased([{ ...HOME, value: 'Seattle', until }], hide))).toBe(false);
    expect(wasNeverRight(said, undefined)).toBe(false);
  });
});
