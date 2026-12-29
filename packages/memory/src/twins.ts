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
import { statesNegation } from './negation.js';
import { isClaim } from './outside-text.js';
import { isForgotten, isRetracted, sameValue } from './profile.js';
import { PENDING_SLOT, deriveSlot } from './slots.js';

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
  /** When it became true, as far as anyone knows. */
  when?: string;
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

/** The words a claim says where it was made with, and nothing else. */
const WHERE_WORDS =
  /(?<![\p{L}\p{N}])(?:in|on|from|via|an?|the|user|assistant|pasted|quoted|forwarded|shared|sent|read|e-?mail|letter|message|text|web ?page|web ?site|page|post|chat|log|file|document|note|article|thread|channel|dm|comment|ticket|newsletter)(?![\p{L}\p{N}])/giu;

/** An app it can come from, and one that only says what kind of message it was: "in a Slack thread", not "from Slack". */
const APP = /(?<![\p{L}\p{N}])(?:slack|teams|discord|whatsapp|telegram|linkedin|gmail|outlook|notion)(?![\p{L}\p{N}])/giu;
const APP_MESSAGE = new RegExp(`${APP.source}(?=\\s(?:thread|channel|dm|message|post|chat|comment|page))`, 'giu');

/**
 * A row's value, for comparing by words. A claim starts with where it was made
 * ("in an email the user pasted: …"), and two claims that share only that say
 * different things. Any other word there stays, so what was forgotten can't
 * come back by standing in front of the colon.
 */
function saidIn(row: TwinCandidate, app: RegExp = APP_MESSAGE): string {
  if (!isClaim(row.relation)) return row.value;
  return row.value.replace(/^\s*(?:in|on|from|via)\s[^:\n]{0,80}:\s/iu, (where) =>
    where.replace(app, ' ').replace(WHERE_WORDS, ' '),
  );
}

/** The shared-value-words half of the rule, for two rows about one subject. */
function sharesValue(statement: TwinCandidate, prior: TwinCandidate): boolean {
  const exclude = new Set([...contextWords(statement), ...contextWords(prior)]);
  const mine = valueWords(saidIn(statement), exclude);
  const theirs = valueWords(saidIn(prior), exclude);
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
 * an agent note. One that only says what is over also counts under another
 * label for its slot ({@link inItsSlot}).
 */
export function hasRetractedTwin(statement: TwinCandidate, rows: readonly PriorRow[]): boolean {
  const said = inItsSlot(noteOf(statement, plain));
  return rows.some(
    (row) => isRetracted(row) && (sameFact(statement, row) || sameWithDetail(said, inItsSlot(noteOf(row, plain)))),
  );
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
 *
 * A forgotten row is erased after a while, and what is left is a note: the
 * parts these rules compare, each one hidden. So the rules never look at text.
 * They compare two notes, and a row that is still there is one with nothing
 * hidden. Whatever takes text apart does it before that, in `noteOf`.
 */

/** Turns one piece of text into what a note holds. `kind` keeps a word's hash from matching a value's. */
export type Hide = (kind: 'about' | 'relation' | 'slot' | 'value' | 'word', text: string) => string;

/** For rows that are still there: they are compared as they are. */
const plain: Hide = (_kind, text) => text;

/** What a forgotten row leaves behind: enough to know it when it is said again, and no text. */
export interface ForgottenNote {
  about: string;
  /** Empty when the label has no words. */
  relation: string;
  /** The single-valued slot it is in. */
  slot?: string;
  /** The slot its label has, when it is in none and its value only says what is over ({@link overSlotOf}). */
  overSlot?: string;
  /** Whether what follows a comma is detail, in `slot`. */
  commaAddsDetail: boolean;
  /** The same, in `overSlot`. */
  overCommaAddsDetail: boolean;
  value: string;
  /** Every part of the value that stands before a detail. `comma`: only where a comma can open one. */
  fronts: { value: string; comma: boolean }[];
  /** The value's words and numbers, in order. */
  words: string[];
  /** The words its relation and subject already carry. */
  label: string[];
  /** What {@link claimsWhatIsGone} compares. No `about` when that is a person who uses the agent. */
  claim: { words: string[]; about?: string[] };
  /** Marked never right, not forgotten: only {@link claimsWhatIsGone} counts it, as it did the row. */
  neverRight?: true;
}

/** Forgotten things to compare with, and how their text was hidden. */
export interface Forgotten {
  hide: Hide;
  notes: readonly ForgottenNote[];
}

/** Slots whose value can't be a list, so what follows a comma is detail. */
const COMMA_ADDS_DETAIL: ReadonlySet<string> = new Set(['lives_in', 'birthday']);

/** The single-valued slot a row is in. One still waiting for a slot has none. */
function slotOf(row: TwinCandidate): string | undefined {
  return row.slot === PENDING_SLOT ? undefined : row.slot;
}

/**
 * The slot its label has, for a row without one whose value only says what is
 * over: the observer stores some of those that way (`closingWhatTheyName`), and
 * decides which only after it has compared them with what was forgotten.
 */
function overSlotOf(row: TwinCandidate): string | undefined {
  if (row.slot !== undefined || !statesNegation(row.value)) return undefined;
  return deriveSlot(row.relation) ?? undefined;
}

/** In a slot that can hold a list a comma isn't detail: "English" is not "English, Spanish". */
function commaAddsDetail(slot: string | undefined): boolean {
  return slot === undefined || COMMA_ADDS_DETAIL.has(slot);
}

/** Where a detail starts. The punctuation makes it one: "Google" doesn't open "Google DeepMind", nor "$1" "$1,000". */
const DETAIL = /(?=[,;]\s|\s?\()/g;

/** The part of a note that says whether two rows have the same value. */
type Folded = Pick<ForgottenNote, 'about' | 'relation' | 'slot' | 'commaAddsDetail' | 'value' | 'fronts'>;

function fold(row: TwinCandidate, hide: Hide = plain): Folded {
  const slot = slotOf(row);
  const relation = relationKey(row.relation);
  const value = sameValue(row.value);
  return {
    about: hide('about', row.about),
    relation: relation === '' ? '' : hide('relation', relation),
    ...(slot === undefined ? {} : { slot: hide('slot', slot) }),
    commaAddsDetail: commaAddsDetail(slot),
    value: hide('value', value),
    fronts: [...value.matchAll(DETAIL)]
      .filter(({ index }) => index > 0)
      .map(({ index }) => ({
        value: hide('value', value.slice(0, index)),
        comma: value[index] === ',' || value[index] === ';',
      })),
  };
}

/**
 * A row, as the Forget rules compare it. What is said now is made into one too.
 *
 * A note outlives its row, and can't be made again. So a change to how text is
 * taken apart here makes the notes already kept miss what they should know.
 */
export function noteOf(row: PriorRow, hide: Hide): ForgottenNote {
  const overSlot = overSlotOf(row);
  const hidden = (all: readonly string[]): string[] => all.map((word) => hide('word', word));
  return {
    ...fold(row, hide),
    ...(overSlot === undefined ? {} : { overSlot: hide('slot', overSlot) }),
    overCommaAddsDetail: commaAddsDetail(overSlot),
    words: hidden(parts(row.value)),
    label: hidden(contextWords(row)),
    claim: {
      words: hidden(parts(saidIn(row, APP))),
      ...(isPersonSubject(row.about) ? {} : { about: hidden(words(relationKey(row.about))) }),
    },
    ...(isRetracted(row) ? { neverRight: true } : {}),
  };
}

/** The same, in the slot its label has when the value only says what is over. */
function inItsSlot(note: ForgottenNote): Folded {
  if (note.overSlot === undefined) return note;
  return { ...note, slot: note.overSlot, commaAddsDetail: note.overCommaAddsDetail };
}

/** The same slot, or the same relation: `lives in` and `resides_in` are both `lives_in`. */
function sameQuestion(a: Folded, b: Folded): boolean {
  if (a.about !== b.about) return false;
  if (a.slot !== undefined && a.slot === b.slot) return true;
  return a.relation !== '' && a.relation === b.relation;
}

/**
 * The same value, give or take the detail after it: "Seattle" opens "Seattle,
 * Washington" and "Seattle (WA)".
 */
function sameWithDetail(a: Folded, b: Folded): boolean {
  if (!sameQuestion(a, b)) return false;
  const comma = a.slot === undefined ? b.commaAddsDetail : a.commaAddsDetail;
  const isFrontOf = (short: Folded, long: Folded): boolean =>
    long.fronts.some((front) => front.value === short.value && (comma || !front.comma));
  return a.value === b.value || isFrontOf(a, b) || isFrontOf(b, a);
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
 * Whether a row holds what one of these `forgotten` rows does, and was there
 * when that one was forgotten. A row saved after a Forget was saved on
 * purpose, and stays.
 */
function copyOfOneOf<T extends PriorRow & { recordedAt: string }>(forgotten: readonly T[]): (row: T) => boolean {
  const gone = forgotten.map((row) => ({ value: fold(row), at: Date.parse(row.until!) }));
  return (row) => {
    const mine = fold(row);
    const saved = Date.parse(row.recordedAt);
    return gone.some(({ value, at }) => saved <= at && sameWithDetail(mine, value));
  };
}

/**
 * The REPLACED rows that still hold a value the person forgot. The engine
 * can't close a replaced row again, so the export leaves these out
 * (`export-render.ts`), and a Forget that re-opens one closes it.
 */
export function replacedCopiesOfForgotten<T extends PriorRow & { recordedAt: string }>(
  rows: readonly T[],
): Set<T> {
  const forgotten = rows.filter(isForgotten);
  if (forgotten.length === 0) return new Set();
  const isCopy = copyOfOneOf(forgotten);
  return new Set(rows.filter((row) => row.closedBy !== undefined && isCopy(row)));
}

/**
 * The rows an erase takes: forgotten at or before `cutoff`, and the closed
 * copies saved before that Forget. Never an open row, nor one forgotten later,
 * which has its own time to run.
 *
 * Whose the copies are doesn't matter: on a shared agent they are other
 * people's, and on any other such a row is one nobody can see.
 */
export function goneForGood<T extends PriorRow & { recordedAt: string }>(rows: readonly T[], cutoff: string): T[] {
  const latest = Date.parse(cutoff);
  const due = new Set(rows.filter((row) => isForgotten(row) && Date.parse(row.until!) <= latest));
  if (due.size === 0) return [];
  const isCopy = copyOfOneOf([...due]);
  return rows.filter((row) => due.has(row) || (row.until !== undefined && !isForgotten(row) && isCopy(row)));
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
function parts(value: string): string[] {
  const plain = value.replace(/(?<=\p{N})(?:,(?=\p{N})|(?:st|nd|rd|th)\b)/giu, '');
  const all = plain.match(WORD) ?? [];
  return all
    .filter((w, i) => i === all.length - 1 || /^\p{Lu}+$/u.test(w) || !STOPWORDS.has(w.toLowerCase()))
    .map((w) => w.toLowerCase());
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
  const [x, y] = [new Set(parts(a)), new Set(parts(b))];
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
function oneHoldsTheOther(a: ForgottenNote, b: ForgottenNote): boolean {
  const context = new Set([...a.label, ...b.label]);
  const [x, y] = [a.words.filter((w) => !context.has(w)), b.words.filter((w) => !context.has(w))];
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
function sameSentence(a: ForgottenNote, b: ForgottenNote): boolean {
  if (a.about !== b.about) return false;
  const [short, long] = a.words.length <= b.words.length ? [a.words, b.words] : [b.words, a.words];
  if (short.length < SAME_SENTENCE_WORDS || short.length < 0.6 * long.length) return false;
  return holds(long, short);
}

/** Whether what is `said` now is this forgotten thing again. */
function saysAgain(said: ForgottenNote, forgotten: ForgottenNote): boolean {
  if (sameWithDetail(said, forgotten) || sameWithDetail(inItsSlot(said), inItsSlot(forgotten))) return true;
  if (said.slot !== undefined || forgotten.slot !== undefined) return false;
  if (sameSentence(said, forgotten)) return true;
  return sameQuestion(said, forgotten) && oneHoldsTheOther(said, forgotten);
}

/**
 * Whether `statement` restates something the person FORGOT, in any
 * conversation the caller read: a row that is still there, or one that is
 * `erased`. The observer drops such a statement whoever said it: see
 * `observer.ts`'s `withoutRetractedTwins`.
 */
export function hasForgottenTwin(statement: TwinCandidate, rows: readonly PriorRow[], erased?: Forgotten): boolean {
  const said = noteOf(statement, plain);
  if (rows.some((row) => isForgotten(row) && saysAgain(said, noteOf(row, plain)))) return true;
  if (erased === undefined) return false;
  const hidden = noteOf(statement, erased.hide);
  return erased.notes.some((note) => note.neverRight !== true && saysAgain(hidden, note));
}

/**
 * Whether a claim (`outside-text.ts`) says again what the person FORGOT, or
 * said was NEVER right. It is filed under whoever wrote the text, so the rules
 * above, which go by subject and label, can't see it: "nina | allergic_to |
 * walnuts" comes back as "carol | claimed | in an email: Nina is allergic to
 * walnuts".
 *
 * So it goes by words: every one of the value's, and one of the subject's,
 * unless that is a person who uses the agent, whom a text calls anything ("the
 * customer"). This drops too much sooner than too little: with a home in Leeds
 * forgotten, "the Leeds office opens in March" is dropped too. What is lost is
 * what somebody else said.
 *
 * The rows are read once, not once per claim: an agent can have thousands.
 * What app a forgotten claim came from is no part of what it said. Those that
 * are `erased` count like the ones still there.
 */
export function claimsWhatIsGone(rows: readonly PriorRow[], erased?: Forgotten): (claim: TwinCandidate) => boolean {
  const stored: Forgotten = {
    hide: plain,
    notes: rows.filter((row) => isForgotten(row) || isRetracted(row)).map((row) => noteOf(row, plain)),
  };
  const gone = erased === undefined ? [stored] : [stored, erased];
  return (claim) => {
    const all = [...parts(saidIn(claim)), ...words(claim.about)];
    return gone.some(({ hide, notes }) => {
      const said = new Set(all.map((word) => hide('word', word)));
      return notes.some(
        ({ claim: { words: value, about } }) =>
          value.length > 0 &&
          value.every((word) => said.has(word)) &&
          (about === undefined || about.some((word) => said.has(word))),
      );
    });
  };
}

/** Slots where the first words can stand for the whole: "Acme" for "Acme Corp", "Samantha" for "Samantha Lee". */
const FIRST_WORDS_NAME_IT: ReadonlySet<string> = new Set(['works_at', 'name']);

/** What can follow a name without making it another one: "Denver since May", "Denver but visits often". */
const GOES_ON = /^(?:[,;]\s|\s?\(|\s(?:since|as of|after|because|due|area|with|for|and|or|but)\b)/;

/** Whether `long` is `short` and then something that fits `after`. */
function opens(short: string, long: string, after: RegExp): boolean {
  return short !== '' && long.startsWith(short) && after.test(long.slice(short.length));
}

/**
 * Whether what a statement says is over (`negation.ts`'s `whatIsOver`) is this
 * stored value: the same, or one of the two with some detail after it. "Denver"
 * is "Denver, Colorado". "North London" isn't "London", and one of a list isn't
 * the list: who stops coaching can still teach.
 *
 * When in doubt it isn't. A value that is left can be corrected, and one closed
 * by mistake is a true fact gone.
 */
export function namesValue(named: string, value: string, slot: string): boolean {
  const stored = sameValue(value).replace(/^(?:an?|the) /, '');
  if (named === stored || opens(stored, named, GOES_ON)) return true;
  if (!COMMA_ADDS_DETAIL.has(slot) && /[,;/&]|\s(?:and|or)\s/.test(stored)) return false;
  return opens(named, stored, FIRST_WORDS_NAME_IT.has(slot) ? /^\s/ : /^(?:[,;]\s|\s?\()/);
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
