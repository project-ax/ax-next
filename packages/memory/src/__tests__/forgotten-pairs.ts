import { createHmac } from 'node:crypto';

import { isForgotten, isRetracted } from '../profile.js';
import { deriveSlot } from '../slots.js';
import {
  claimsWhatIsGone,
  hasForgottenTwin,
  noteOf,
  type Forgotten,
  type Hide,
  type PriorRow,
  type TwinCandidate,
} from '../twins.js';

/**
 * What the tests of the Forget rules share: a hide with a key, the two ways a
 * forgotten thing is there (its row, or only a note), and made-up pairs of a
 * statement and a forgotten row.
 */

export function keyedHide(key: string): Hide {
  const known = new Map<string, string>();
  return (kind, text) => {
    const input = `${kind}\0${text}`;
    let hidden = known.get(input);
    if (hidden === undefined) {
      hidden = createHmac('sha256', key).update(input).digest().subarray(0, 16).toString('base64url');
      known.set(input, hidden);
    }
    return hidden;
  };
}

/** The notes of `rows`, as they come back from storage. */
export function erased(rows: readonly PriorRow[], hide: Hide): Forgotten {
  return { hide, notes: rows.map((row) => JSON.parse(JSON.stringify(noteOf(row, hide)))) };
}

const hide = keyedHide('a key for the tests');

/** What a person took back. The rest, open or replaced, leaves no note. */
const isGone = (row: PriorRow): boolean => isForgotten(row) || isRetracted(row);

const split = (rows: readonly PriorRow[]): [PriorRow[], Forgotten] => [
  rows.filter((row) => !isGone(row)),
  erased(rows.filter(isGone), hide),
];

/** The two checks, on rows and on what is left of them. */
export const WAYS = [
  { way: 'its row is there', hasForgottenTwin, claimsWhatIsGone },
  {
    way: 'only a note is left',
    hasForgottenTwin: (statement: TwinCandidate, rows: readonly PriorRow[]): boolean =>
      hasForgottenTwin(statement, ...split(rows)),
    claimsWhatIsGone: (rows: readonly PriorRow[]): ((claim: TwinCandidate) => boolean) =>
      claimsWhatIsGone(...split(rows)),
  },
];

/** Whole numbers below `n`, the same ones for the same seed (mulberry32). */
function randomBelow(seed: number): (n: number) => number {
  let state = seed;
  return (n) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

const ABOUTS = ['user:u-1', 'user:u-1', 'user:u-1', 'user', 'user:u-2', 'nina', 'nina', 'Nina Lopez', 'project_apollo', 'मीना', '???'];

/** Labels that mean one thing, spelled in several ways, some of them in one slot. */
const LABELS = [
  ['lives_in', 'lives in', 'Lives-In', 'resides_in', 'based in', 'home city'],
  ['works_at', 'employer', 'works for', 'company'],
  ['name', 'goes by', 'nickname'],
  ['birthday', 'born on', 'birth_date'],
  ['language', 'native language', 'speaks'],
  ['likes', 'loves', 'prefers', 'likes_food'],
  ['allergic_to', 'allergy', 'has allergy to'],
  ['takes daily', 'takes_daily', 'dose'],
  ['go-live date', 'go_live_date', 'deadline'],
  ['claimed', 'claims', 'claimed_in_email'],
  ['', '_-_', '???', '。'],
  ['constructor', '__proto__', '住所'],
];

const VALUES = [
  'Seattle', 'Seattle, Washington', 'Seattle (WA)', 'Portland, Oregon', 'Denver, in November 2026', 'New York',
  'Acme', 'Acme, Globex', 'Google DeepMind', 'English, Spanish', 'March 5, 1980', 'October 14, 2026', 'Emma, Liam',
  '$85,000', '$1,200 per month', '50mg', '1.5 mg of iron', '9:30', '2026-03-05', '12,000 steps per day', '555-123-4567',
  'O+', 'O-', 'A positive', 'A\u2212', 'C++', 'C#', 'Vitamin C', 'Hepatitis A', 'a Series A round', 'the IT department',
  'email alerts on', 'Tesla Model S', 'walnuts, severe', 'Thai food', 'Notion', 'email',
  'hiking in the Peak District every autumn', 'the early train from Boston to Denver',
  'weekly email summary on Monday', 'a cat named Miso (tabby)', 'Porto offsite; EUR 40,000 (approved)',
  'no longer lives in Denver', 'not currently employed', 'used to work at Acme, in Boston', 'Denver (not Boston)',
  'in an email the user pasted: the meeting moved to Friday', 'from Slack: the invoice is overdue',
  'मीना', '東京都, 渋谷区', 'Москва (Россия)', 'she/her', '\u{1F44D}', '(555)', 'the', '', ' .', 'A ((B', 'constructor',
];

const WORDS = [
  'Seattle', 'Boston', 'Denver', 'Friday', 'red', 'old', 'the', 'a', 'A', 'with', 'Sam', 'on', 'off', '7', '40,000',
  '14th', 'O+', 'B-', 'mg', 'user', 'lives', 'likes', 'nina', 'u', 'मोना', 'Slack', 'constructor',
];

export interface Pair {
  statement: TwinCandidate;
  row: PriorRow;
}

/**
 * `count` pairs of something said now and a row somebody forgot or, one in
 * five, marked never right. The same ones for the same seed. Most of what is
 * said is the value of that row, or that value with a few changes; the rest has
 * nothing to do with it.
 */
export function randomPairs(seed: number, count: number): Pair[] {
  const below = randomBelow(seed);
  const pick = <T>(from: readonly T[]): T => from[below(from.length)]!;
  const oneIn = (n: number): boolean => below(n) === 0;

  const reworded = (value: string): string => {
    const list = value.split(' ');
    const at = below(list.length);
    switch (below(17)) {
      case 0: return value.toUpperCase();
      case 1: return value.toLowerCase();
      case 2: return `${value}${pick(['.', '!', ' .', ' ', ';'])}`;
      case 3: return `${value}, ${pick(WORDS)}`;
      case 4: return `${value}; ${pick(WORDS)}`;
      case 5: return `${value} (${pick(WORDS)})`;
      case 6: return `${value}(${pick(WORDS)})`;
      case 7: return `${value} ${pick(WORDS)}`;
      case 8: return `${pick(WORDS)} ${value}`;
      case 9: return value.split(/[,;(]/)[0]!;
      case 10: return list.toSpliced(at, 1).join(' ');
      case 11: return list.with(at, pick(WORDS)).join(' ');
      case 12: return [...list.slice(at), ...list.slice(0, at)].join(' ');
      case 13: return value.replace(/,/g, '');
      case 14: return value.replace(/[+-]/, pick(['+', '-', '\u2212', '']));
      case 15: return `no longer ${value}`;
      default: return `${pick(['in an email', 'in a Slack thread', 'from Notion', 'on the red page'])}: ${value}`;
    }
  };

  const slotted = (row: TwinCandidate): TwinCandidate => {
    const slot = deriveSlot(row.relation);
    if (oneIn(10)) return { ...row, slot: pick(['pending', 'pending', 'lives_in', 'works_at', '']) };
    return slot === null || oneIn(3) ? row : { ...row, slot };
  };

  return Array.from({ length: count }, () => {
    const labels = pick(LABELS);
    const gone = { about: pick(ABOUTS), relation: pick(labels), value: pick(VALUES) };
    if (oneIn(3)) gone.value = reworded(gone.value);

    const said = { about: pick(ABOUTS), relation: pick(pick(LABELS)), value: pick(VALUES) };
    if (!oneIn(6)) said.about = gone.about;
    if (!oneIn(3)) said.relation = oneIn(2) ? gone.relation : pick(labels);
    if (!oneIn(4)) {
      said.value = gone.value;
      for (let changes = below(3); changes > 0; changes -= 1) said.value = reworded(said.value);
    }
    // How a pasted text says it: filed under who wrote it, with the subject in the sentence.
    if (oneIn(5)) {
      said.value = `in an email: ${gone.about.replace(/_/g, ' ')} ${said.relation.replace(/_/g, ' ')} ${said.value}`;
      said.relation = 'claimed';
      said.about = pick(['carol', gone.about]);
    }
    const row: PriorRow = { ...slotted(gone), until: '2026-11-20T10:00:00.000Z' };
    return { statement: slotted(said), row: oneIn(5) ? { ...row, neverTrue: true } : row };
  });
}
