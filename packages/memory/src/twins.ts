/**
 * Twins — an extracted statement that restates something the agent (or the
 * person) already saved in the same conversation (TASK-641).
 *
 * ## The problem
 *
 * When a person says "I'm relocating to Denver in November", the agent often
 * saves it with `memory_note` during the turn, and the observer then extracts
 * the same fact from the same message once the turn is over. Two rows, one
 * fact, under relations that differ only in their separators
 * (`relocating to` vs `relocating_to`, `product go-live date` vs
 * `product_go_live_date` — measured on the TASK-629 walk). A Fix or a Forget
 * on one left the other showing.
 *
 * ## The rule
 *
 * The observer drops an extracted statement when the same conversation
 * already holds an agent- or human-saved row (active OR closed) that has:
 *
 * 1. the same `about`;
 * 2. the same relation once case and `_` / `-` / whitespace are folded;
 * 3. shared VALUE words — at least two, or the only one when either value
 *    has just one — ignoring stopwords and the words the relation and
 *    subject already carry.
 *
 * The higher tier survives because it already outranks the extracted row
 * (design §3.4, `human > agent > extracted`). With one row there is nothing to
 * keep in sync: a Fix, an Undo-for-Fix and a Forget-Undo act on the only row
 * there is.
 *
 * Closed rows count because a person may Fix the agent's note inside the idle
 * window, BEFORE the extraction pass runs. The fixed row still carries the old
 * value, so the extractor's restatement of it is recognised and not stored —
 * otherwise the value just fixed away would come straight back.
 *
 * ## The reverse order (TASK-649)
 *
 * When the agent notes, in a later turn, a fact an earlier extraction pass
 * already stored, `memory_note` finds the ACTIVE extracted twin
 * ({@link findActiveExtractedTwin}) and writes nothing: the extracted row is
 * the one row. And one exception runs the other way — the observer keeps a
 * twin the person said in their own turn when its value is one they had
 * marked never right (see `observer.ts`'s `withoutTwins`), so TASK-648's
 * restatement is not dropped behind an agent note.
 *
 * ## Why the value check, and why so blunt
 *
 * The relation key alone would drop a second value of a multi-valued relation
 * (`likes_artist`: Radiohead noted, Bjork extracted). The shared-word check
 * keeps those apart without a model or an embedder — the same exact-or-nothing
 * posture `slots.ts` takes, for the same asymmetric reason: under-matching
 * leaves the pre-TASK-641 duplicate, over-matching loses a fact. One shared
 * word is not enough between multi-word values: a shared leading verb or
 * modifier ("Learn Spanish" / "Learn French", "Thai food" / "Italian food")
 * is common and names two facts. Known residual: a one-word value contained
 * in the other ("Spanish" / "Learn Spanish") is a twin, and two multi-word
 * values sharing two content words are too.
 *
 * Pure and synchronous. Every input is model output, so nothing here indexes
 * a plain object with it.
 */

import { isPersonSubject } from './audience.js';
import { isForgotten, isRetracted, sameValue } from './profile.js';
import { PENDING_SLOT } from './slots.js';

/** Provenance tiers that suppress an extracted twin. */
const HIGHER_TIERS: ReadonlySet<string> = new Set(['agent', 'human']);

/**
 * Words that carry no identity of their own. Deliberately short: a missing
 * stopword costs a spurious match only when two values share nothing else.
 */
const STOPWORDS: ReadonlySet<string> = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'have',
  'he', 'her', 'his', 'i', 'in', 'is', 'it', 'its', 'my', 'of', 'on', 'or', 'our',
  'she', 'that', 'the', 'their', 'they', 'this', 'to', 'was', 'we', 'were', 'will',
  'with', 'you', 'your', 'user', 'assistant',
]);

export interface TwinCandidate {
  about: string;
  relation: string;
  value: string;
  /** Read only by the Forget rules below; the twin rule above keys on the relation. */
  slot?: string;
}

/** A row already stored for the conversation, as the twin check reads it. */
export interface PriorRow extends TwinCandidate {
  /** Absent means unknown, and unknown is never trusted as a higher tier. */
  provenance?: string;
  /** Set when the row is closed (fixed, forgotten, replaced). Absent = active. */
  until?: string;
  /** The row that replaced this one. Absent on a closed row a person retracted. */
  closedBy?: string;
  /** Closed by a person's "it was never right" (TASK-624) — see {@link hasRetractedTwin}. */
  neverTrue?: boolean;
}

/**
 * `product_go_live_date` and `product go-live date` -> `product go live date`.
 */
export function relationKey(relation: string): string {
  return relation.toLowerCase().replace(/[\s_-]+/g, ' ').trim();
}

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** The identity-bearing words of a value, minus the given ones. */
function valueWords(value: string, exclude: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  for (const w of words(value)) {
    if (STOPWORDS.has(w) || exclude.has(w)) continue;
    if (w.length < 2 && !/^\p{N}$/u.test(w)) continue;
    out.add(w);
  }
  return out;
}

/** An extracted statement restating an agent- or human-saved `prior` row. */
export function isTwin(statement: TwinCandidate, prior: PriorRow): boolean {
  if (typeof prior.provenance !== 'string' || !HIGHER_TIERS.has(prior.provenance)) return false;
  return sameFact(statement, prior);
}

/**
 * The REVERSE order (TASK-649): an ACTIVE extracted row that an agent note
 * about to be written would restate. Only an active row counts — the note
 * answers "saved" when it is dropped, which is true only while the extracted
 * row still holds the fact. A forgotten or fixed extracted row does not stop
 * the note.
 *
 * The extracted row survives rather than the note because it is the one
 * already stored, and it may carry `sourceRole: 'user'` — the person's own
 * word, which `profile.ts`'s `restatedByPerson` reads (TASK-648). Replacing
 * it with the note would need a closure ("Replaced" in its history) for what
 * is a restatement.
 */
export function findActiveExtractedTwin<T extends PriorRow>(
  note: TwinCandidate,
  prior: readonly T[],
): T | undefined {
  return prior.find((p) => p.provenance === 'extracted' && p.until === undefined && sameFact(note, p));
}

/** Same subject, same relation key, shared value words — the tier-blind core. */
function sameFact(statement: TwinCandidate, prior: TwinCandidate): boolean {
  if (statement.about !== prior.about) return false;
  const key = relationKey(statement.relation);
  if (key === '' || key !== relationKey(prior.relation)) return false;
  return sharesValue(statement, prior);
}

/** The words a row's relation and subject already carry. */
function contextWords(row: TwinCandidate): string[] {
  return [...words(relationKey(row.relation)), ...words(row.about)];
}

/** The shared-value-words half of the rule, for two rows about one subject. */
function sharesValue(statement: TwinCandidate, prior: TwinCandidate): boolean {
  const exclude = new Set([...contextWords(statement), ...contextWords(prior)]);
  const mine = valueWords(statement.value, exclude);
  const theirs = valueWords(prior.value, exclude);
  let shared = 0;
  for (const w of theirs) if (mine.has(w)) shared += 1;
  // Two shared words — or, when either value has only one, that one. A single
  // shared word between two multi-word values is usually a shared verb or
  // modifier ("Learn Spanish" / "Learn French"), not the same fact.
  return shared > 0 && shared >= Math.min(2, mine.size, theirs.size);
}

/**
 * Whether an extracted statement has a twin that is still ACTIVE — an agent
 * or human row saying the same thing right now, rather than only a closed one.
 * The observer's TASK-649 exception reads it: see `observer.ts`'s
 * `withoutTwins`.
 */
export function hasActiveTwin(statement: TwinCandidate, prior: readonly PriorRow[]): boolean {
  return prior.some((p) => p.until === undefined && isTwin(statement, p));
}

/**
 * Whether `statement` restates a row the person said was NEVER right
 * (TASK-654) — any provenance, any conversation the caller read.
 *
 * The read side hides a retracted value only inside a single-valued slot
 * (`profile.ts`, keyed on `(about, slot)` + exact value). A slot-less row is
 * in no chain, and its re-extraction is usually paraphrased ("Relocating to
 * Denver in November" for "Denver, in November 2026"), so nothing on read can
 * match it — TASK-646 measured fuzzy display-time matching and dropped it.
 * The observer asks this instead, before it writes (human ruling, Vinay
 * 2026-09-28: "observer checks at write"), with the same twin rule as
 * everything above and `profile.ts`'s `isRetracted` as the one retraction
 * rule. Tier-blind: an extracted row Fixed as never right is as retracted as
 * an agent note.
 */
export function hasRetractedTwin(statement: TwinCandidate, rows: readonly PriorRow[]): boolean {
  return rows.some((row) => isRetracted(row) && sameFact(statement, row));
}

/*
 * ## The Forget rules
 *
 * Shared words are too blunt to close a stored row with, or to judge a slot
 * that holds one value at a time: "98 Pine Street, Portland, Oregon" shares
 * two words with the address before it, and "Staff Software Engineer" with
 * the old job title. So those compare the values themselves. Only a
 * slot-less statement about to be LEARNED is matched on words, because its
 * next mention is usually a paraphrase.
 */

/** Slots whose value can't be a list, so what follows a comma is detail. */
const COMMA_ADDS_DETAIL: ReadonlySet<string> = new Set(['lives_in', 'birthday']);

/** The single-valued slot a row is in. One still waiting for a slot has none. */
function slotOf(row: TwinCandidate): string | undefined {
  return row.slot === PENDING_SLOT ? undefined : row.slot;
}

/** A row as the Forget rules compare it, worked out once per row. */
interface Folded {
  about: string;
  slot: string | undefined;
  relation: string;
  value: string;
}

function fold(row: TwinCandidate): Folded {
  return {
    about: row.about,
    slot: slotOf(row),
    relation: relationKey(row.relation),
    value: sameValue(row.value),
  };
}

/** The same slot, or the same relation: `lives in` and `resides_in` are both `lives_in`. */
function sameQuestion(a: Folded, b: Folded): boolean {
  if (a.about !== b.about) return false;
  if (a.slot !== undefined && a.slot === b.slot) return true;
  return a.relation !== '' && a.relation === b.relation;
}

/**
 * Whether `long` is `short` and then some detail: "Seattle" opens "Seattle,
 * Washington" and "Seattle (WA)". The punctuation is what makes it detail:
 * "Google" doesn't open "Google DeepMind", nor "$1" "$1,000".
 */
function opens(short: string, long: string, detail: RegExp): boolean {
  return short !== '' && long.startsWith(short) && detail.test(long.slice(short.length));
}

/**
 * The same value, give or take the detail after it. In a slot that can hold a
 * list a comma isn't detail: "English" is not "English, Spanish".
 */
function sameWithDetail(a: Folded, b: Folded): boolean {
  if (!sameQuestion(a, b)) return false;
  const slot = a.slot ?? b.slot;
  const detail =
    slot === undefined || COMMA_ADDS_DETAIL.has(slot) ? /^(?:[,;]\s|\s?\()/ : /^\s?\(/;
  return a.value === b.value || opens(a.value, b.value, detail) || opens(b.value, a.value, detail);
}

/**
 * Whether the stored `row` goes when a person forgets `named`: it says the
 * same thing. Forgetting "Seattle" must not leave "Seattle, Washington"
 * behind, and must leave "Boston" alone.
 *
 * Outside a slot only an equal value goes. A relation there can hold a list,
 * and forgetting a wrong "Emma, Liam" must not take "Emma" with it. The
 * person sees the row that stays, and can forget it too.
 */
export function isCopyOf(row: TwinCandidate, named: TwinCandidate): boolean {
  const [a, b] = [fold(row), fold(named)];
  return a.slot !== undefined ? sameWithDetail(a, b) : sameQuestion(a, b) && a.value === b.value;
}

/**
 * The REPLACED rows that still hold a value the person forgot. The engine
 * can't close a replaced row again, so the export leaves these out
 * (`export-render.ts`), and a Forget that re-opens one closes it. A row saved
 * after the Forget was saved on purpose, and stays.
 */
export function replacedCopiesOfForgotten<T extends PriorRow & { recordedAt: string }>(
  rows: readonly T[],
): Set<T> {
  const forgotten = rows
    .filter(isForgotten)
    .map((row) => ({ ...fold(row), at: Date.parse(row.until!) }));
  if (forgotten.length === 0) return new Set();
  return new Set(
    rows.filter((row) => {
      if (row.closedBy === undefined) return false;
      const mine = fold(row);
      const saved = Date.parse(row.recordedAt);
      return forgotten.some((f) => saved <= f.at && sameWithDetail(mine, f));
    }),
  );
}

/** A number, or a word with the sign it ends in. A dash after a longer word is punctuation. */
const WORD =
  /\p{N}+(?:[.:]\p{N}+)*|[\p{L}\p{M}]+(?:[+#]+|(?<!\p{L}{3})[-\u2212\u2013](?![\p{L}\p{N}]))?/gu;

/**
 * A value's words and numbers, in order: "$85,000" is "85000", "14th" is "14",
 * "50mg" is "50" and "mg", "1.5" stays one number. A sign at the end belongs to
 * a word: "O+" is not "O-", nor "C++" "C#". Small words go, except where they
 * can be the point: a last word ("alerts on", "Hepatitis A") and one in
 * capitals ("Series A round", "IT department").
 */
function parts(value: string, exclude: ReadonlySet<string>): string[] {
  const plain = value.replace(/(?<=\p{N})(?:,(?=\p{N})|(?:st|nd|rd|th)\b)/giu, '');
  const all = plain.match(WORD) ?? [];
  return all
    .filter((w, i) => i === all.length - 1 || /^\p{Lu}+$/u.test(w) || !STOPWORDS.has(w.toLowerCase()))
    .map((w) => w.toLowerCase())
    .filter((w) => !exclude.has(w));
}

/** Whether `long` has every one of `short`'s words, in the same order. */
function holds(long: readonly string[], short: readonly string[]): boolean {
  let found = 0;
  for (const word of long) if (word === short[found]) found += 1;
  return short.length > 0 && found === short.length;
}

/**
 * Whether one of two values has every word of the other, in any order and
 * whatever their labels: "Porto offsite: EUR 40,000" and "EUR 40,000 for the
 * Porto offsite", "Miso" and "a cat named Miso". Only for the chat that forgot
 * one of them. Anywhere else another order can be news, so `holds` goes by it.
 */
export function oneWithinTheOther(a: string, b: string): boolean {
  const [x, y] = [new Set(parts(a, new Set())), new Set(parts(b, new Set()))];
  const [few, many] = x.size <= y.size ? [x, y] : [y, x];
  return few.size > 0 && [...few].every((word) => many.has(word));
}

/**
 * Whether one of two slot-less values holds everything the other says:
 * "Relocating to Denver in November" for "Denver, in November 2026". Each
 * having something the other lacks makes two facts: the summary on Friday is
 * not the one on Monday. So does another order: Boston to Denver is not
 * Denver to Boston.
 *
 * Stricter than the twin rule above, because nothing said in chat overrules
 * it. What it misses is a rewording, and the person can forget that too.
 */
function oneHoldsTheOther(a: TwinCandidate, b: TwinCandidate): boolean {
  const context = new Set([...contextWords(a), ...contextWords(b)]);
  const [x, y] = [parts(a.value, context), parts(b.value, context)];
  return holds(x, y) || holds(y, x);
}

/** Below this many words, the label is too much of what a memory says to ignore. */
const SAME_SENTENCE_WORDS = 4;

/**
 * Whether two slot-less values are the same sentence, whatever their labels.
 * The label is the extracting model's own choice, and it often picks another
 * one the next time: "loves" today, "prefers" tomorrow. Read twice, the
 * benchmark's chats brought 49 in 100 forgotten memories back, and this makes
 * it 21. So one must hold the other, and the shorter be most of the longer.
 */
function sameSentence(a: TwinCandidate, b: TwinCandidate): boolean {
  if (a.about !== b.about) return false;
  const [x, y] = [parts(a.value, new Set()), parts(b.value, new Set())];
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length < SAME_SENTENCE_WORDS || short.length < 0.6 * long.length) return false;
  return holds(long, short);
}

/**
 * Whether `statement` restates a row the person FORGOT, in any conversation
 * the caller read. The observer drops such a statement whoever said it: see
 * `observer.ts`'s `withoutRetractedTwins`.
 */
export function hasForgottenTwin(statement: TwinCandidate, rows: readonly PriorRow[]): boolean {
  const said = fold(statement);
  return rows.some((row) => {
    if (!isForgotten(row)) return false;
    const forgotten = fold(row);
    if (sameWithDetail(said, forgotten)) return true;
    if (said.slot !== undefined || forgotten.slot !== undefined) return false;
    if (sameSentence(statement, row)) return true;
    return sameQuestion(said, forgotten) && oneHoldsTheOther(statement, row);
  });
}

/**
 * Whether a claim (`outside-text.ts`) says again what the person FORGOT, or
 * said was NEVER right. It is filed under whoever wrote the text, so the rules
 * above, which go by subject and label, can't see it: "nina | allergic_to |
 * walnuts" comes back as "carol | claimed | in an email: Nina is allergic to
 * walnuts".
 *
 * So it goes by words: every one of the value's, and one of the subject's,
 * unless that is the person, whom a text calls anything ("the customer"). This
 * drops too much sooner than too little. What is lost is what somebody else
 * said.
 */
export function claimsWhatIsGone(claim: TwinCandidate, rows: readonly PriorRow[]): boolean {
  const said = new Set([...parts(claim.value, new Set()), ...words(claim.about)]);
  return rows.some((row) => {
    if (!isForgotten(row) && !isRetracted(row)) return false;
    const value = parts(row.value, new Set());
    if (value.length === 0 || !value.every((word) => said.has(word))) return false;
    return isPersonSubject(row.about) || words(relationKey(row.about)).some((word) => said.has(word));
  });
}

/**
 * Split `statements` into the ones to store and a count of dropped twins.
 * `spare` keeps a statement that has a twin anyway (TASK-649: the person
 * restating a value they had marked never right).
 */
export function dropTwins<T extends TwinCandidate>(
  statements: readonly T[],
  prior: readonly PriorRow[],
  spare: (statement: T) => boolean = () => false,
): { kept: T[]; twins: number } {
  const kept: T[] = [];
  let twins = 0;
  for (const s of statements) {
    if (prior.some((p) => isTwin(s, p)) && !spare(s)) twins += 1;
    else kept.push(s);
  }
  return { kept, twins };
}
