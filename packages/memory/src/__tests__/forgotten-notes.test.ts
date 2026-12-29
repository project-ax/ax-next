import { describe, expect, it } from 'vitest';

import {
  claimsWhatIsGone,
  goneForGood,
  hasForgottenTwin,
  noteOf,
  type ForgottenNote,
  type PriorRow,
  type TwinCandidate,
} from '../twins.js';
import { erased, keyedHide, randomPairs } from './forgotten-pairs.js';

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
      commaAddsDetail: true,
      overCommaAddsDetail: true,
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
      commaAddsDetail: true,
      overSlot: '<slot works_at>',
      overCommaAddsDetail: false,
      claim: { about: ['<word nina>'] },
    });
    expect(noteOf(over, keyedHide('one'))).not.toHaveProperty('slot');
  });

  it('says so when the row was marked never right, and only then', () => {
    const until = '2026-11-20T10:00:00.000Z';
    const { neverRight, ...rest } = noteOf({ ...HOME, until, neverTrue: true }, keyedHide('one'));
    expect(neverRight).toBe(true);
    expect(rest).toEqual(noteOf({ ...HOME, until }, keyedHide('one')));
    for (const row of [{ ...HOME, until }, { ...HOME, neverTrue: true }, HOME]) {
      expect(noteOf(row, keyedHide('one'))).not.toHaveProperty('neverRight');
    }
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
    const matches = { said: 0, claimed: 0, neverRight: 0 };
    for (const { statement, row } of pairs) {
      const left = erased([row], hide);
      const said = [hasForgottenTwin(statement, [row]), hasForgottenTwin(statement, [], left)];
      const claimed = [claimsWhatIsGone([row])(statement), claimsWhatIsGone([], left)(statement)];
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
    expect(matches.neverRight).toBeGreaterThan(1_000);
  });

  it('a never-right note counts for claims only', () => {
    const row: PriorRow = { ...HOME, value: 'Seattle', until: '2026-11-20T10:00:00.000Z', neverTrue: true };
    const said = { ...HOME, value: 'Seattle, WA' };
    const claim = { about: 'carol', relation: 'claimed', value: 'in an email: they moved to Seattle, WA' };
    for (const [rows, left] of [[[row], undefined], [[], erased([row], hide)]] as const) {
      expect(hasForgottenTwin(said, rows, left)).toBe(false);
      expect(claimsWhatIsGone(rows, left)(claim)).toBe(true);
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

describe('goneForGood', () => {
  const NOW = Date.parse('2026-12-29T12:00:00.000Z');
  const daysAgo = (days: number): string => new Date(NOW - days * 86_400_000).toISOString();
  const CUTOFF = daysAgo(30);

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
