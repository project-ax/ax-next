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
import {
  PROVENANCE_RANK,
  isForgotten,
  isRetracted,
  isRetractedValue,
  rementionedSlotRows,
  retractedRementionRows,
  saidInPersonsTurn,
  sameValue,
  selectProfileRows,
  type ProfileRow,
} from './profile.js';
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
  // What else decides whether memory shows a row. Read by `goneForGood` only.
  id?: string;
  sourceRole?: string;
  audience?: string;
  ownerUserId?: string;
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

/** The identity-bearing words of a value. */
function valueWords(value: string): Set<string> {
  const out = new Set<string>();
  for (const w of words(value)) {
    if (STOPWORDS.has(w)) continue;
    if (w.length < 2 && !/^\p{N}$/u.test(w)) continue;
    out.add(w);
  }
  return out;
}

/** An extracted statement restating an agent- or human-saved `prior` row. */
export function isTwin(statement: TwinCandidate, prior: PriorRow): boolean {
  if (typeof prior.provenance !== 'string' || !HIGHER_TIERS.has(prior.provenance)) return false;
  return sameFact(wordsOf(statement), wordsOf(prior));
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
  const said = wordsOf(note);
  return prior.find((p) => p.provenance === 'extracted' && p.until === undefined && sameFact(said, wordsOf(p)));
}

/** What the twin rule compares of a row. `valueWords` still has the words the label carries. */
type Words = Pick<ForgottenNote, 'about' | 'relation' | 'label'> & { valueWords: string[] };

function wordsOf(row: TwinCandidate, hide: Hide = plain): Words {
  return {
    about: hide('about', row.about),
    relation: relationOf(row, hide),
    label: hideAll(contextWords(row), hide),
    valueWords: hideAll(valueWords(saidIn(row)), hide),
  };
}

/** Same subject, same relation key, shared value words — the tier-blind core. */
function sameFact(statement: Words, prior: Words): boolean {
  if (statement.about !== prior.about) return false;
  if (statement.relation === '' || statement.relation !== prior.relation) return false;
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
function sharesValue(statement: Words, prior: Words): boolean {
  const label = new Set([...statement.label, ...prior.label]);
  const mine = new Set(statement.valueWords.filter((w) => !label.has(w)));
  const theirs = new Set(prior.valueWords.filter((w) => !label.has(w)));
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
 * label for its slot ({@link inItsSlot}). And one that is `erased` counts like
 * one that is there.
 */
export function hasRetractedTwin(statement: TwinCandidate, rows: readonly PriorRow[], erased?: Forgotten): boolean {
  return matchesAny(statement, rows.filter(isRetracted), erased, (said, gone) => {
    const { valueWords } = gone;
    if (valueWords === undefined) return false; // Forgotten, not never right.
    if (sameFact(said, { ...gone, valueWords })) return true;
    return sameWithDetail(inItsSlot(said), inItsSlot(gone), said.commaAddsDetail);
  });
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

/** Turns one piece of text into what a note holds. `kind` keeps a word's hash from matching a value's, and a name's from matching a person's key. */
export type Hide = (kind: 'about' | 'relation' | 'slot' | 'value' | 'word' | 'name' | 'person', text: string) => string;

/** For rows that are still there: they are compared as they are. */
const plain: Hide = (_kind, text) => text;

/** What a forgotten row leaves behind: enough to know it when it is said again, and no text. */
export interface ForgottenNote {
  about: string;
  /** Empty when the label is nothing but spaces, `_` and `-`. */
  relation: string;
  /** The single-valued slot it is in. */
  slot?: string;
  /** The slot its label has, when it is in none and its value only says what is over ({@link overSlotOf}). */
  overSlot?: string;
  value: string;
  /** Every part of the value that stands before a detail. `comma`: only where a comma can open one. */
  fronts: { value: string; comma: boolean }[];
  /** The value's words and numbers, in order. */
  words: string[];
  /** The words its relation and subject already carry. */
  label: string[];
  /** What {@link claimsWhatIsGone} compares. No `about` when that is a person who uses the agent. */
  claim: { words: string[]; about?: string[] };
  /** Marked never right, not forgotten: {@link hasForgottenTwin} skips it, as it did the row. */
  neverRight?: true;
  /** On a never-right one only: the words {@link hasRetractedTwin} compares, those of the label still in. */
  valueWords?: string[];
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

/** Where a detail starts. The punctuation makes it one: "Google" doesn't open "Google DeepMind", nor "$1" "$1,000". */
const DETAIL = /[,;]\s|\s?\(/;
const BEFORE_DETAIL = new RegExp(`(?=${DETAIL.source})`, 'g');
const STARTS_WITH_DETAIL = new RegExp(`^(?:${DETAIL.source})`);
const STARTS_WITH_BRACKET = /^\s?\(/;

/** The longest value a store takes. A longer front opens nothing, and each one costs a hash of all of it. */
const LONGEST_VALUE = 8192;

function relationOf(row: TwinCandidate, hide: Hide): string {
  const key = relationKey(row.relation);
  return key === '' ? '' : hide('relation', key);
}

function hideAll(all: Iterable<string>, hide: Hide): string[] {
  return [...all].map((word) => hide('word', word));
}

/** Where the details in a value start. */
function detailsIn(value: string): number[] {
  return [...value.matchAll(BEFORE_DETAIL)].map(({ index }) => index).filter((at) => at > 0 && at <= LONGEST_VALUE);
}

/**
 * What a value says before each of its details, and then all of it. A comma
 * counts in any slot here, also where it can part a list: the first of a list
 * is one of the things in it.
 */
function startsIn(value: string, hide: Hide): string[] {
  // A bracket is found twice, with the space before it and without.
  const before = detailsIn(value).map((at) => value.slice(0, at).trimEnd());
  return [...before, value].map((start) => hide('value', start));
}

/**
 * The part of a note that says whether two rows have the same value. Of a row
 * that is still there, `fronts` is empty: {@link isFrontOf} reads its value.
 */
type Folded = Pick<ForgottenNote, 'about' | 'relation' | 'slot' | 'value' | 'fronts'>;

function fold(row: TwinCandidate, hide: Hide = plain): Folded {
  const slot = slotOf(row);
  const value = sameValue(row.value);
  return {
    about: hide('about', row.about),
    relation: relationOf(row, hide),
    ...(slot === undefined ? {} : { slot: hide('slot', slot) }),
    value: hide('value', value),
    fronts:
      hide === plain
        ? []
        : detailsIn(value).map((at) => ({
            value: hide('value', value.slice(0, at)),
            comma: value[at] === ',' || value[at] === ';',
          })),
  };
}

/**
 * A row, as the Forget rules compare it. What is said now is made into one too,
 * and what is in use.
 *
 * Only for a row that was forgotten or marked never right, and the whole row:
 * of any other one, or without its `until` and `neverTrue`, the note would
 * count as forgotten.
 *
 * A note outlives its row, and can't be made again. So a change to how text is
 * taken apart here makes the notes already kept miss what they should know.
 */
export function noteOf(row: PriorRow, hide: Hide): ForgottenNote {
  const overSlot = overSlotOf(row);
  return {
    ...fold(row, hide),
    ...(overSlot === undefined ? {} : { overSlot: hide('slot', overSlot) }),
    words: hideAll(parts(row.value), hide),
    label: hideAll(contextWords(row), hide),
    claim: {
      words: hideAll(parts(saidIn(row, APP)), hide),
      ...(isPersonSubject(row.about) ? {} : { about: hideAll(words(relationKey(row.about)), hide) }),
    },
    ...(isRetracted(row) ? { neverRight: true, valueWords: wordsOf(row, hide).valueWords } : {}),
  };
}

/** The same, in the slot its label has when the value only says what is over. */
function inItsSlot(note: ForgottenNote): Folded {
  return note.overSlot === undefined ? note : { ...note, slot: note.overSlot };
}

/** A statement, as it compares with notes whose text was hidden the same way. */
interface Said extends ForgottenNote {
  valueWords: string[];
  /** Its label's words, in order ({@link labelWords}). */
  ownLabel: string[];
  /** {@link startsIn} its value. */
  starts: string[];
  /** {@link COMMA_ADDS_DETAIL}, hidden. A note doesn't say this about its slot: it would give away which one it is. */
  commaAddsDetail: ReadonlySet<string>;
}

/** The words of a label, in order. A stored note has none: only what is said now, or in use, is read with them. */
function labelWords(row: TwinCandidate, hide: Hide): string[] {
  return hideAll(parts(row.relation), hide);
}

/** Whether a statement `matches` one of these rows, or one of the notes left of others. */
function matchesAny(
  statement: TwinCandidate,
  rows: readonly PriorRow[],
  erased: Forgotten | undefined,
  matches: (said: Said, gone: ForgottenNote, hide: Hide) => boolean,
): boolean {
  const saidWith = (hide: Hide): Said => ({
    ...noteOf(statement, hide),
    valueWords: wordsOf(statement, hide).valueWords,
    ownLabel: labelWords(statement, hide),
    starts: startsIn(sameValue(statement.value), hide),
    commaAddsDetail: new Set([...COMMA_ADDS_DETAIL].map((slot) => hide('slot', slot))),
  });
  const said = saidWith(plain);
  if (rows.some((row) => matches(said, noteOf(row, plain), plain))) return true;
  if (erased === undefined) return false;
  const hidden = saidWith(erased.hide);
  return erased.notes.some((note) => matches(hidden, note, erased.hide));
}

/** The same slot, or the same relation: `lives in` and `resides_in` are both `lives_in`. */
function sameQuestion(a: Folded, b: Folded): boolean {
  if (a.about !== b.about) return false;
  if (a.slot !== undefined && a.slot === b.slot) return true;
  return a.relation !== '' && a.relation === b.relation;
}

/**
 * Whether `short` is one of `long`'s fronts. In a row there is one place to
 * look, right behind `short`. Going through all of them takes thousands of
 * steps for some values, and each forgotten row is compared with each closed one.
 */
function isFrontOf(short: Folded, long: Folded, comma: boolean): boolean {
  const detail = comma ? STARTS_WITH_DETAIL : STARTS_WITH_BRACKET;
  if (short.value.length <= LONGEST_VALUE && opens(short.value, long.value, detail)) return true;
  return long.fronts.some((front) => front.value === short.value && (comma || !front.comma));
}

/**
 * The same value, give or take the detail after it: "Seattle" opens "Seattle,
 * Washington" and "Seattle (WA)". In a slot that can hold a list a comma isn't
 * detail: "English" is not "English, Spanish".
 */
function sameWithDetail(a: Folded, b: Folded, commaAddsDetail = COMMA_ADDS_DETAIL): boolean {
  return isSameOrMore(a, b, commaAddsDetail) || isSameOrMore(b, a, commaAddsDetail);
}

/** The same value, or it is `one` that has the detail. */
function isSameOrMore(one: Folded, other: Folded, commaAddsDetail: ReadonlySet<string>): boolean {
  if (!sameQuestion(one, other)) return false;
  const slot = one.slot ?? other.slot;
  return one.value === other.value || isFrontOf(other, one, slot === undefined || commaAddsDetail.has(slot));
}

function isTheSame(one: Folded, other: Folded): boolean {
  return sameQuestion(one, other) && one.value === other.value;
}

/** Whether two say the very same about one thing, however it is spelled. */
export function saysTheSame(a: TwinCandidate, b: TwinCandidate): boolean {
  return isTheSame(fold(a), fold(b));
}

/**
 * Whether the stored `row` goes when a person forgets `named`: it says the
 * same thing. Forgetting "Seattle" must not leave "Seattle, Washington"
 * behind, and must leave "Boston" alone.
 *
 * Outside a slot only an equal value goes. A relation there can hold a list,
 * and forgetting a wrong "Emma, Liam" must not take "Emma" with it. The
 * person sees the row that stays, and can forget it too.
 *
 * The subject first: taking values apart costs far more, and callers compare
 * each row with each other one.
 */
export function isCopyOf(row: TwinCandidate, named: TwinCandidate): boolean {
  if (row.about !== named.about) return false;
  const [a, b] = [fold(row), fold(named)];
  return a.slot !== undefined ? sameWithDetail(a, b) : sameQuestion(a, b) && a.value === b.value;
}

function addTo<T>(groups: Map<string, T[]>, key: string, one: T): void {
  const group = groups.get(key);
  if (group === undefined) groups.set(key, [one]);
  else group.push(one);
}

function groupBy<T>(all: readonly T[], keysOf: (one: T) => readonly string[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const one of all) for (const key of keysOf(one)) addTo(groups, key, one);
  return groups;
}

/** Two rows are about the {@link sameQuestion} when they have one of these in common. */
function questionsOf({ about, slot, relation }: Folded): string[] {
  return [
    ...(slot === undefined ? [] : [JSON.stringify([about, 'slot', slot])]),
    ...(relation === '' ? [] : [JSON.stringify([about, 'relation', relation])]),
  ];
}

/** What says whether one row of a slot ends another there. One marked never right, or forgotten, ends nothing from `upTo` on. */
interface InSlot {
  saved: number;
  when: number;
  rank: number;
  upTo: number;
  forgotten: boolean;
}

function inSlot(row: PriorRow & { recordedAt: string }): InSlot {
  return {
    saved: Date.parse(row.recordedAt),
    when: Date.parse(row.when ?? ''),
    rank: PROVENANCE_RANK.get(row.provenance ?? 'extracted') ?? NaN,
    upTo: row.until === undefined || row.closedBy !== undefined ? Infinity : Date.parse(row.until),
    forgotten: isForgotten(row),
  };
}

/**
 * Whether `one` ends `row`, by the rules the facts stores settle a slot with
 * (`settleArrival`): the one saved later is dated the same or later and ranks
 * the same or higher, or it is the one that ends, at a row dated later that
 * ranks the same or lower. Nobody can say which of two saved in the same moment
 * came first, so then both have to hold. A date nobody can read ends nothing.
 *
 * Two that one chat pass learned often share their date and rank too. The store
 * leaves one of them open, and a row is open when it is marked never right. So
 * that one had ended the other, if the other was replaced.
 */
function ends(one: InSlot, row: InSlot): boolean {
  if (one.saved === row.saved && one.when === row.when && one.rank === row.rank) {
    const isNeverRight = one.upTo !== Infinity && !one.forgotten;
    return isNeverRight && row.upTo === Infinity;
  }
  return (
    (one.saved < row.saved || (one.when >= row.when && one.rank >= row.rank)) &&
    (one.saved > row.saved || (one.when > row.when && one.rank <= row.rank))
  );
}

/** From one time up to another. */
type Span = [from: number, to: number];

/** The same time in all, in order and in as few pieces as it takes. */
function joined(spans: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (const [from, to] of spans.filter(([from, to]) => from < to).sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last === undefined || last[1] < from) out.push([from, to]);
    else last[1] = Math.max(last[1], to);
  }
  return out;
}

/** Whether one of these holds `at`. They are {@link joined}, so it is the last one that starts by then or none. */
function holdsTime(spans: readonly Span[], at: number): boolean {
  let [low, high] = [0, spans.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (spans[middle]![0] <= at) low = middle + 1;
    else high = middle;
  }
  return low > 0 && at < spans[low - 1]![1];
}

/** For {@link groupBy}: its slot, or none. */
const slotKeys = (row: PriorRow): string[] => (slotOf(row) === undefined ? [] : [JSON.stringify([row.about, row.slot])]);

/**
 * Says of a closed row whether it was already over at some time: from when what
 * closed it was saved, or from its own `until` if that one is gone. In a slot
 * the store can link it to a newer row later, so there any other row that ends
 * it counts as well. One in force has ended it ever since it was saved. One
 * marked never right did so until then. Its correction then closes the row, but
 * not if it ranks lower: the row is in use again, and this doesn't see that. One
 * forgotten did so until then, and counts only if what closes the row now was
 * saved before that. If not, the row was in use again in between.
 */
function overIn<T extends PriorRow & { recordedAt: string }>(whole: readonly T[]): (row: T, at: number) => boolean {
  const savedAt = new Map(whole.map((row) => [row.id, Date.parse(row.recordedAt)]));
  const slots = new Map([...groupBy(whole, slotKeys)].map(([key, rows]) => [key, rows.map(inSlot)]));
  const spansOf = (row: T): Span[] => {
    const since = (row.closedBy === undefined ? undefined : savedAt.get(row.closedBy)) ?? Date.parse(row.until!);
    const itself = inSlot(row);
    const enders = slotKeys(row)
      .flatMap((key) => slots.get(key) ?? [])
      .filter((one) => ends(one, itself) && (!one.forgotten || since < one.upTo));
    return joined([[since, Infinity], ...enders.map(({ saved, upTo }): Span => [saved, upTo])]);
  };
  // Once per row: a slot can hold many, and each closed one is compared with each forgotten one.
  const known = new Map<T, Span[]>();
  return (row, at) => {
    const spans = known.get(row) ?? spansOf(row);
    known.set(row, spans);
    return holdsTime(spans, at);
  };
}

/**
 * What goes along when the person forgets `theirs`, their own word, and what it
 * had replaced with it: all it had ended in its slot, by the stores' rules, which
 * would be in use again, and what says one of those again, which only their word
 * hides. In no slot nothing ends by itself.
 *
 * One of these can have been in use for a while, when `theirs` was forgotten and
 * then brought back. So what is {@link stillUnder} them goes too.
 *
 * None when `theirs` isn't a person's. What a chat had learned over an older
 * value can be what was wrong, and then the older one is right.
 */
export function goesWith<T extends PriorRow & { recordedAt: string }>(theirs: T, rows: readonly T[]): T[] {
  if (theirs.provenance !== 'human') return [];
  const mates = slotMates(theirs, rows);
  const gone = replacedBy([theirs], mates);
  const covers = gone.filter((row) => !isRetracted(row) && !wasForgottenBefore(row, theirs));
  return [...new Set([...gone, ...covers.flatMap((row) => stillUnder(row, mates))])];
}

/**
 * What is hidden under `row` since the person forgot the word of theirs that had
 * replaced it. A chat had learned `row` beside that word, so the older one was
 * never in use again, and has no end of its own. It would be in use once `row`
 * is forgotten too. Not another word of theirs: what a chat learned hides none.
 */
export function stillUnder<T extends PriorRow & { recordedAt: string }>(row: T, rows: readonly T[]): T[] {
  const mates = slotMates(row, rows);
  const itself = inSlot(row);
  const { saved } = itself;
  const wasThere = (one: T): boolean => Date.parse(one.recordedAt) < saved && saved < Date.parse(one.until!);
  const words = mates.filter((one) => one.provenance === 'human' && isForgotten(one) && wasThere(one));
  return words.length === 0 ? [] : replacedBy(words, mates).filter((one) => ends(itself, inSlot(one)));
}

function slotMates<T extends PriorRow>(row: T, rows: readonly T[]): T[] {
  return slotOf(row) === undefined ? [] : rows.filter((one) => one.about === row.about && one.slot === row.slot);
}

/** What these words of a person ended in their slot, and what only they hide since: a chat has said one of those again. */
function replacedBy<T extends PriorRow & { recordedAt: string }>(words: readonly T[], mates: readonly T[]): T[] {
  const older = new Set(
    words.flatMap((word) => {
      const itself = inSlot(word);
      return mates.filter((row) => ends(itself, inSlot(row)) && !wasForgottenBefore(row, word));
    }),
  );
  const values = new Set([...older].map((row) => sameValue(row.value)));
  // By the rules of `rementionedSlotRows`: only the very same value is hidden, so anything else is a memory in use, and so is
  // what the person said themselves. Closed ones too, because one of these can have closed another.
  const isHidden = (row: T): boolean =>
    row.provenance !== 'human' &&
    values.has(sameValue(row.value)) &&
    !(saidInPersonsTurn(row) && isRetractedValue(mates, row.about, row.slot!, row.value));
  return mates.filter((row) => older.has(row) || isHidden(row));
}

/** Whether `row` was forgotten for itself while `word` was in use. So `word` replaced nothing there, and saved again since, it is in use. */
function wasForgottenBefore(row: PriorRow, word: PriorRow): boolean {
  return isForgotten(row) && (word.until === undefined || Date.parse(row.until!) < Date.parse(word.until));
}

/**
 * How far apart the ends of what one Forget took can be. A second is enough:
 * its calls follow each other directly. What a person does takes longer, also
 * after the Undo of a correction, which ends the new value like a forgotten
 * one: its answer has to arrive before anyone can press Forget.
 */
export const ONE_FORGET_MS = 1_000;

/**
 * What went along with `gone` ({@link goesWith}, {@link stillUnder}). The rows
 * don't say so, but nothing else looks like it: a word of theirs had replaced
 * it, and it ended with `gone` or right after. By itself it can only go once
 * somebody has seen that it is in use again.
 */
export function goneWith<T extends PriorRow & { recordedAt: string }>(gone: T, rows: readonly T[]): T[] {
  if (!isForgotten(gone)) return [];
  return [...goesWith(gone, rows), ...stillUnder(gone, rows)].filter((row) => {
    const after = isForgotten(row) ? Date.parse(row.until!) - Date.parse(gone.until!) : -1;
    return after >= 0 && after < ONE_FORGET_MS;
  });
}

/** All that is {@link goneWith} another one. It was replaced, and nobody forgot it for itself. */
export function goneAlong<T extends PriorRow & { recordedAt: string }>(rows: readonly T[]): Set<T> {
  // Slot by slot: with thousands of memories, looking through all of them for each forgotten one takes long.
  return new Set([...groupBy(rows, slotKeys).values()].flatMap((mates) => mates.flatMap((row) => goneWith(row, mates))));
}

/**
 * For each of these `forgotten` rows, the `closed` ones that hold what it does
 * and were there, and already over, when it was forgotten. One saved after that
 * was saved on purpose. One that was still in use is another memory, and nobody
 * forgot it, also when it says the very same. The `hidden` go along whenever
 * they were saved.
 *
 * Only the `whole` memory says when a row was over ({@link overIn}).
 */
function copiesOf<T extends PriorRow & { recordedAt: string }>(
  forgotten: readonly T[],
  closed: readonly T[],
  whole: readonly T[],
  hidden: ReadonlySet<T> = new Set(),
): Map<T, T[]> {
  const wasOver = overIn(whole);
  const all = groupBy(
    closed.map((row) => ({ row, value: fold(row), saved: Date.parse(row.recordedAt) })),
    ({ value }) => questionsOf(value),
  );
  return new Map(
    forgotten.map((gone) => {
      const [value, at] = [fold(gone), Date.parse(gone.until!)];
      const copies = new Set<T>();
      for (const { row, saved, value: other } of questionsOf(value).flatMap((question) => all.get(question) ?? [])) {
        if (!sameWithDetail(other, value)) continue;
        if (hidden.has(row) || (saved <= at && wasOver(row, at))) copies.add(row);
      }
      return [gone, [...copies]];
    }),
  );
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
  const replaced = rows.filter((row) => row.closedBy !== undefined);
  return new Set([...copiesOf(forgotten, replaced, rows).values()].flat());
}

/**
 * The rows an erase takes: forgotten at or before `cutoff`, and their closed
 * copies ({@link copiesOf}). Those saved before that Forget, and of the later
 * ones those memory hides as never right: what a person saves on purpose is
 * never hidden that way. Never an open row, nor one forgotten later, which has
 * its own time to run.
 *
 * Whose the copies are doesn't matter: on a shared agent they are other
 * people's, and on any other such a row is one nobody can see.
 *
 * An erase never changes what memory shows. A copy can be all that hides an
 * open row with its value, and no read looks at notes. Then that Forget and its
 * copies stay for now, and it's for a later erase to look again. So it wants
 * whole rows: `id`, `sourceRole`, `audience` and `ownerUserId` decide what is
 * shown, and to whom.
 */
export function goneForGood<T extends PriorRow & { recordedAt: string }>(rows: readonly T[], cutoff: string): T[] {
  const latest = Date.parse(cutoff);
  const due = rows.filter((row) => isForgotten(row) && Date.parse(row.until!) <= latest);
  const closed = rows.filter((row) => row.until !== undefined && !isForgotten(row));
  const copies = copiesOf(due, closed, rows, retractedRementionRows(rows, rows));
  // A Forget, its copies and what they hide are all about one subject.
  const subjects = groupBy(rows, (row) => [row.about]);
  const gone = new Set<T>();
  for (const [about, forgotten] of groupBy(due, (row) => [row.about])) {
    for (const row of goneTogether(forgotten, copies, readsOf(subjects.get(about)!))) gone.add(row);
  }
  return rows.filter((row) => gone.has(row));
}

/** The `due` Forgets of one subject that can go, with their copies: all of them, or else as many as change nothing. */
function goneTogether<T extends PriorRow>(
  due: readonly T[],
  copies: ReadonlyMap<T, readonly T[]>,
  reads: ReadonlyMap<T, ReadonlySet<Read<T>>>,
): Set<T> {
  const staying = new Set<T>();
  for (;;) {
    // A copy of one that stays does too, also when another one could take it.
    const kept = new Set([...staying].flatMap((row) => copies.get(row)!));
    const going = due
      .filter((row) => !staying.has(row))
      .map((row) => ({ row, takes: [row, ...copies.get(row)!.filter((copy) => !kept.has(copy))] }));
    const all = new Set(going.flatMap(({ takes }) => takes));
    if (showsTheSame(reads, all, all)) return all;
    // One at a time then, each on top of those before it. One that stays keeps
    // copies the others counted on, so after that they are all looked at again.
    const taken = new Set<T>();
    const before = staying.size;
    for (const { row, takes } of going) {
      const more = new Set(takes.filter((one) => !taken.has(one)));
      for (const one of more) taken.add(one);
      if (showsTheSame(reads, taken, more)) continue;
      for (const one of more) taken.delete(one);
      staying.add(row);
    }
    if (staying.size === before) return taken;
  }
}

/** One slot, as one reader gets it: what `profile.ts` shows is decided slot by slot, from the rows that were read. */
interface Read<T> {
  rows: T[];
  byValue: Map<string, T[]>;
  /** By the row it closed: the one that said the same again. That doesn't make it a value of the past. */
  saidAgain: Map<T, T>;
  /** What it shows while all of them are there, once that was asked. */
  shows?: ReadonlySet<PriorRow>[];
}

/** Who gets to read a row: whoever reads all of them, or its owner's only. In a shared channel either gets the shared ones. */
function readersOf(row: PriorRow): string[] {
  const readers = row.ownerUserId === undefined ? ['all'] : ['all', `owner ${row.ownerUserId}`];
  return row.audience === 'shared' ? readers.flatMap((reader) => [reader, `shared, ${reader}`]) : readers;
}

/** For each of a subject's `rows`, the reads where it decides what is shown. In no slot, that is only by having closed another. */
function readsOf<T extends PriorRow>(rows: readonly T[]): Map<T, Set<Read<T>>> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const reads = new Map<string, Read<T>>();
  const decidesIn = new Map(rows.map((row) => [row, new Set<Read<T>>()]));
  for (const row of rows) {
    if (row.slot === undefined) continue;
    const value = sameValue(row.value);
    const closer = row.closedBy === undefined ? undefined : byId.get(row.closedBy);
    const again = closer !== undefined && sameValue(closer.value) === value ? closer : undefined;
    for (const reader of readersOf(row)) {
      const key: string = JSON.stringify([row.slot, reader]);
      const read: Read<T> = reads.get(key) ?? { rows: [], byValue: new Map(), saidAgain: new Map() };
      reads.set(key, read);
      read.rows.push(row);
      addTo(read.byValue, value, row);
      decidesIn.get(row)!.add(read);
      if (again === undefined || !readersOf(again).includes(reader)) continue;
      read.saidAgain.set(row, again);
      decidesIn.get(again)!.add(read);
    }
  }
  return decidesIn;
}

/**
 * Whether memory shows the same without the rows that are `gone`, given that
 * it does with the last ones, `more`, still there.
 *
 * Working out what a slot shows takes all of its rows, and there can be
 * thousands of Forgets to try. So that is only for when something is no longer
 * said of a value: as long as another row says it too, nothing changes.
 */
function showsTheSame<T extends PriorRow>(
  reads: ReadonlyMap<T, ReadonlySet<Read<T>>>,
  gone: ReadonlySet<T>,
  more: ReadonlySet<T>,
): boolean {
  const changed = new Map<Read<T>, Set<string>>();
  for (const row of more) {
    for (const read of reads.get(row) ?? []) {
      changed.set(read, (changed.get(read) ?? new Set()).add(sameValue(row.value)));
    }
  }
  return [...changed].every(
    ([read, values]) =>
      [...values].every(
        (value) => saidOf(value, read, (row) => gone.has(row)) === saidOf(value, read, (row) => gone.has(row) && !more.has(row)),
      ) || readsTheSame(read, gone),
  );
}

/**
 * All that closed rows say of a value, as far as `profile.ts` goes by it: never
 * right, replaced, or only said again. A rule there that goes by anything else
 * of a closed row needs it here too.
 */
function saidOf<T extends PriorRow>(value: string, read: Read<T>, isGone: (row: T) => boolean): string {
  const said = new Set<string>();
  for (const row of read.byValue.get(value) ?? []) {
    if (row.until === undefined || isForgotten(row) || isGone(row)) continue;
    const again = read.saidAgain.get(row);
    const closed = row.closedBy === undefined ? '' : again !== undefined && !isGone(again) ? 'said again' : 'replaced';
    said.add(isRetracted(row) ? `never right ${closed}` : closed);
  }
  return [...said].sort().join();
}

/** Whether this read hides the same rows without the ones that are `gone`, open and closed, and picks the same one. */
function readsTheSame<T extends PriorRow>(read: Read<T>, gone: ReadonlySet<T>): boolean {
  const showing = (isLeft: (row: T) => boolean): ReadonlySet<PriorRow>[] => {
    const rows = read.rows.filter(isLeft);
    const history = [...rows, ...[...read.saidAgain.values()].filter(isLeft)];
    return [
      rementionedSlotRows(rows, history),
      retractedRementionRows(rows, history),
      new Set(selectProfileRows(rows as readonly (T & ProfileRow)[], 1, history)),
    ];
  };
  read.shows ??= showing(() => true);
  const after = showing((row) => !gone.has(row));
  return read.rows.every((row) => gone.has(row) || read.shows!.every((some, i) => some.has(row) === after[i]!.has(row)));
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
 * Whether one slot-less value holds everything another one says:
 * "Relocating to Denver in November" for "Denver, in November 2026". Each
 * having something the other lacks makes two facts: the summary on Friday is
 * not the one on Monday. So does another order: Boston to Denver is not
 * Denver to Boston.
 *
 * Stricter than the twin rule above, because nothing said in chat overrules
 * it. What it misses is a rewording, and the person can forget that too.
 */
function holdsTheOther(one: ForgottenNote, other: ForgottenNote): boolean {
  const context = new Set([...one.label, ...other.label]);
  const own = (note: ForgottenNote): string[] => note.words.filter((w) => !context.has(w));
  return holds(own(one), own(other));
}

/** Below this many words, the label is too much of what a memory says to ignore. */
const SAME_SENTENCE_WORDS = 4;

/**
 * Whether two slot-less values are the same sentence, whatever their labels.
 * The label is the extracting model's own choice, and it often picks another
 * one the next time: "loves" today, "prefers" tomorrow. Read twice, the
 * benchmark's chats brought 49 in 100 forgotten memories back, and this makes
 * it 21. So the `long` one must hold the other, and that be most of it.
 */
function sameSentence(long: ForgottenNote, short: ForgottenNote): boolean {
  if (long.about !== short.about) return false;
  if (short.words.length < SAME_SENTENCE_WORDS || short.words.length < 0.6 * long.words.length) return false;
  return holds(long.words, short.words);
}

/** Whether `one` says all that `other` does: the same, or that and more. */
function saysAllOf(one: ForgottenNote, other: ForgottenNote, commaAddsDetail: ReadonlySet<string>): boolean {
  if (isSameOrMore(one, other, commaAddsDetail)) return true;
  if (isSameOrMore(inItsSlot(one), inItsSlot(other), commaAddsDetail)) return true;
  if (one.slot !== undefined || other.slot !== undefined) return false;
  if (sameSentence(one, other)) return true;
  return sameQuestion(one, other) && holdsTheOther(one, other);
}

/** Whether what is `said` now is this forgotten thing again: one of the two says all of the other. */
function saysAgain(said: Said, gone: ForgottenNote): boolean {
  return saysAllOf(said, gone, said.commaAddsDetail) || saysAllOf(gone, said, said.commaAddsDetail);
}

/**
 * Whether `statement` restates something the person FORGOT, in any
 * conversation the caller read: a row that is still there, or one that is
 * `erased`. The observer drops such a statement whoever said it: see
 * `observer.ts`'s `withoutRetractedTwins`.
 */
export function hasForgottenTwin(statement: TwinCandidate, rows: readonly PriorRow[], erased?: Forgotten): boolean {
  const isAgain = (said: Said, gone: ForgottenNote): boolean => gone.neverRight !== true && saysAgain(said, gone);
  return matchesAny(statement, rows.filter(isForgotten), erased, isAgain);
}

/** What answers for a thing that is gone ({@link saysGoneAgain}). */
export interface InUse {
  /** The rows memory shows. */
  shown: readonly TwinCandidate[];
  /** What this person was asked about, and wrote back to. */
  answered: readonly TwinCandidate[];
}

/** Whether `one` has every word of the value of `other`, in the words of its `label` and then its own value. */
function hasAllWordsOf(one: ForgottenNote, label: readonly string[], other: ForgottenNote): boolean {
  return one.about === other.about && holds([...label, ...one.words], other.words);
}

/** {@link startsIn}, of a row or a note. Hidden text has no punctuation left, only its `fronts`. */
function startsOf({ value, fronts }: Folded): string[] {
  return [...fronts.map((front) => front.value), ...startsIn(value, plain)];
}

/** Whether two say the same before any detail: "Seattle, WA", "Seattle (Washington)" and "Seattle". */
function haveSameStart(said: Said, gone: ForgottenNote): boolean {
  return said.about === gone.about && said.starts[0] === startsOf(gone)[0];
}

/**
 * For the tools, which can ask the person: whether `note` says again something
 * they forgot, or marked never right, and nothing that is in use answers for it.
 *
 * Whatever the two labels, when it has every word of what is gone. A model
 * picks another label easily: "allergy" after "allergic to". Its own label's
 * words count with its value: "anniversary with Rosa: tenth" says "partner:
 * Rosa" again, unless something in use has that label already. So does a note
 * that is the same up to a detail ({@link haveSameStart}): a home is said with
 * its state, its country or neither. A note that is any other part goes by the
 * label too, or "day off: Thursdays" would be "tennis on Thursdays". The
 * observer goes by the label both ways: it can't ask, so there a wrong match
 * loses something for good.
 *
 * Each gone thing goes by itself, so with "Seattle" in use "Seattle, 98 Pine
 * Street" doesn't come back along with it. One that memory shows again, under
 * its own label and with its own value, isn't gone any more: with "partner:
 * Rosa" back, "gift idea: earrings for Rosa" needs no question. Nor does one
 * that only went along with the correction of it ({@link goneAlong}): it counts
 * as replaced, and nobody is asked about those.
 *
 * Something else in use answers for a thing when it says all of it, and for
 * everything in the note's value when it says all of that. What memory shows
 * does so only under the note's own label: "brother: Sam" is no reason to let
 * "wife: Sam" back. What they said yes to does so under any, except for a note
 * with the gone thing's own label: a yes to "likes: peanuts" is none to
 * "allergic to: peanuts".
 *
 * A note that is only the same up to a detail needs less. Nothing comes back
 * with it when memory shows as much of the gone thing under the note's own
 * label, or under that thing's: with "lives in: Seattle" shown, only the street
 * of "Seattle, 98 Pine Street" is gone, and "home_city: Seattle, WA" is no news.
 *
 * By its value alone, or outside a slot, it counts only when the note says all
 * of that too. Words around a value can turn it round: "tree nuts, not peanuts"
 * is no reason to let "peanuts" back.
 */
export function saysGoneAgain(
  why: 'forgotten' | 'neverRight',
  note: TwinCandidate,
  rows: readonly (PriorRow & { recordedAt: string })[],
  erased: Forgotten | undefined,
  { shown, answered }: InUse,
): boolean {
  const along = why === 'forgotten' ? goneAlong(rows) : new Set();
  const gone = rows.filter(why === 'forgotten' ? (row) => isForgotten(row) && !along.has(row) : isRetracted);
  const isAll = (said: Said, one: ForgottenNote, label = said.ownLabel): boolean =>
    saysAgain(said, one) || hasAllWordsOf(said, label, one);
  const isAgain = (said: Said, one: ForgottenNote): boolean => {
    if ((one.neverRight === true) !== (why === 'neverRight')) return false;
    // In its own slot never right is only the very value: `wasNeverRight`.
    if (one.neverRight === true && one.slot !== undefined && one.slot === said.slot) return false;
    return isAll(said, one) || haveSameStart(said, one);
  };
  if (!matchesAny(note, gone, erased, isAgain)) return false;

  // Only now, since most notes never get here, and labels first: an agent can
  // have thousands in use.
  const now = noteOf(note, plain);
  const nowLabel = labelWords(note, plain);
  let isLabelInUse = false;
  const near = [...shown, ...answered].flatMap((one, at) => {
    const isSameQuestion = sameQuestion(now, fold(one));
    if (!isSameQuestion && at < shown.length) return [];
    isLabelInUse ||= isSameQuestion;
    const used = noteOf(one, plain);
    const isAllSaid = saysAllOf(now, used, COMMA_ADDS_DETAIL) || hasAllWordsOf(now, nowLabel, used);
    return isAllSaid || (isSameQuestion && now.slot !== undefined) ? [{ one, isAllSaid, isSameQuestion }] : [];
  });
  const answers = (by: typeof near, other: ForgottenNote, hide: Hide, commaAddsDetail: ReadonlySet<string>): boolean =>
    by.some(({ one, isAllSaid }) => {
      const used = noteOf(one, hide);
      return saysAllOf(used, other, commaAddsDetail) || (isAllSaid && hasAllWordsOf(used, labelWords(one, hide), other));
    });
  const answering = (by: typeof near) => ({ by, isValueInUse: answers(by, now, plain, COMMA_ADDS_DETAIL) });
  const underAny = answering(near);
  const underItsOwn = answering(near.filter(({ isSameQuestion }) => isSameQuestion));
  // Read once, not once for each gone thing: a long note can say many again.
  const shownAs = new Map<Hide, Folded[]>();
  const foldShown = (hide: Hide): Folded[] => {
    const all = shownAs.get(hide) ?? shown.map((row) => fold(row, hide));
    shownAs.set(hide, all);
    return all;
  };
  const isStartInUse = (by: typeof near, said: Said, one: ForgottenNote, hide: Hide): boolean => {
    const ofGone = startsOf(one);
    const shared = said.starts.filter((start) => ofGone.includes(start));
    return [
      ...foldShown(hide).filter((row) => sameQuestion(row, said) || sameQuestion(row, one)),
      ...by.map((used) => fold(used.one, hide)),
    ].some((row) => {
      const starts = startsOf(row);
      return shared.every((start) => starts.includes(start));
    });
  };
  return matchesAny(note, gone, erased, (said, one, hide) => {
    if (!isAgain(said, one)) return false;
    const isOnlyStart = !isAll(said, one);
    const { by, isValueInUse } = sameQuestion(said, one) ? underItsOwn : underAny;
    if (isValueInUse && (isOnlyStart || isAll(said, one, []))) return false;
    if (isLabelInUse && holds(said.ownLabel, one.words)) return false;
    if (isOnlyStart && isStartInUse(by, said, one, hide)) return false;
    return !answers(by, one, hide, said.commaAddsDetail) && !foldShown(hide).some((row) => isTheSame(row, one));
  });
}

/**
 * Whether `statement` is a value in a slot that was marked NEVER right and is
 * erased since. Its row hid what repeated it, on every read. No read looks at
 * notes, so whoever writes has to ask.
 */
export function wasNeverRight(statement: TwinCandidate, erased: Forgotten | undefined): boolean {
  if (erased === undefined) return false;
  const said = fold(statement, erased.hide);
  return (
    said.slot !== undefined &&
    erased.notes.some(
      (note) =>
        note.neverRight === true && note.about === said.about && note.slot === said.slot && note.value === said.value,
    )
  );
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
const GOES_ON = new RegExp(`^(?:${DETAIL.source}|\\s(?:since|as of|after|because|due|area|with|for|and|or|but)\\b)`);

/**
 * Whether `long` is `short` and then something that fits `after`. The cheap part
 * first, and `===` rather than `startsWith`, which is slow on two long values
 * with thousands of characters in common.
 */
function opens(short: string, long: string, after: RegExp): boolean {
  return short !== '' && after.test(long.slice(short.length)) && long.slice(0, short.length) === short;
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
  return opens(named, stored, FIRST_WORDS_NAME_IT.has(slot) ? /^\s/ : STARTS_WITH_DETAIL);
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
