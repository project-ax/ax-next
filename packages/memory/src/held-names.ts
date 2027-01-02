import { isPersonSubject, nameWords, readsAsSpeaker } from './audience.js';
import { BLANKS, TEAMMATE_TEXT } from './member-names.js';
import { isCalledBy, SMALL_WORDS } from './pages-names.js';
import { asSeenOnOneLine } from './render.js';
import { isAgentSubject } from './self-report.js';
import { SPEAKER_SUBJECT } from './subject.js';
import type { Hide, TwinCandidate } from './twins.js';

/**
 * The names of a thing that was forgotten as a whole, and whether a memory says one of them.
 *
 * It looks for names, not for what a memory is about: nothing on a memory says that it belongs to "Harrowgate Foods"
 * when its subject is the person or a contact. What doesn't say the name isn't found ("Ines is ill").
 */

/** A thing on the page. `gone`: its memories. `stays`: every other one in use. `headings`: the names of the other things. */
export interface NamedThing {
  name: string;
  gone: readonly TwinCandidate[];
  stays: readonly TwinCandidate[];
  headings: readonly string[];
}

/** `needsCapital`: a single word, which could be one like any other. In a value it counts only as a name is written. */
export interface HeldName {
  words: string[];
  needsCapital: boolean;
}

/** The names as they are kept. `most`: how many words the longest one has. */
export interface HiddenNames {
  capital: string[];
  any: string[];
  most: number;
}

/** In one name. The prompt asks for 1 to 4, and every memory is cut into runs as long as the longest name. */
export const MOST_WORDS = 64;

/** They stand beside a name, and aren't one. */
const TITLES: ReadonlySet<string> = new Set('dr mr mrs ms prof project saint st'.split(' '));
/** They have a capital anyway, or begin many names. In full: "Mars" isn't "Mar". */
const SHARED: ReadonlySet<string> = new Set(
  (
    'monday tuesday wednesday thursday friday saturday sunday ' +
    'mondays tuesdays wednesdays thursdays fridays saturdays sundays ' +
    'january february march april may june july august september october november december ' +
    'mon tue tues wed weds thu thur thurs fri sat sun jan feb mar apr jun jul aug sep sept oct nov dec ' +
    'east el la las le los new north san santa south west'
  ).split(' '),
);
/** Called so by many, and written small by most: "mum turns 70". Less their final "s". */
const FAMILY: ReadonlySet<string> = new Set(
  (
    'mum mom mummy mommy mama mother dad daddy papa father parent husband wife spouse partner fiance fiancee boyfriend girlfriend ' +
    'sister brother sibling twin son daughter child children kid baby cousin niece nephew aunt auntie uncle ' +
    'gran granny nan nana grandma grandmother grandpa grandad granddad grandfather grandparent grandson granddaughter grandchild grandchildren ' +
    'stepmum stepmom stepmother stepdad stepfather stepsister stepbrother stepson stepdaughter'
  ).split(' '),
);

/** Nobody says them with a name in every sentence: "the Harrow Group" is "Harrow Group" too. */
const ARTICLES: ReadonlySet<string> = new Set(['the', 'a', 'an']);

interface Word {
  word: string;
  /** With its final "s": "Lucas" isn't "Luca". Never that of an owner. */
  full: string;
  /** Written as a name is. A script without capitals counts. */
  isBig: boolean;
  /** With a real capital. */
  hasCapital: boolean;
  /** "Theo's". */
  isOwner: boolean;
}

/** Without what nobody sees. What is drawn as a space is one. */
const asRead = (text: string): string => asSeenOnOneLine(text.replace(BLANKS, ' '));
/** And where a memory is shown it is left out ({@link asSeenOnOneLine}), so a text with one in it reads in two ways. */
const bothWays = (text: string): string[] => [...new Set([asRead(text), asSeenOnOneLine(text)])];

/** Less its accents, and less what only says how to draw it. Vowel signs stay: without them "राम" is "रोम". */
const folded = (written: string): string =>
  written
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f\u0591-\u05c7\u064b-\u065f\u0670\p{Variation_Selector}\p{Me}]/gu, '')
    .normalize('NFC');

/**
 * The words of a text in order, the small ones too: less a final "s", and accents don't matter. Numbers stay as they
 * are written, other than in `tellingWords`. "IT" and "US" keep their capitals: they aren't "it" and "us".
 *
 * Use this one where the order of the words or a capital counts: is this name in that text? `tellingWords` is for which
 * words a text has at all, `nameWords` for whether two whole names are the same, and the ones in `twins.ts` for whether
 * two memories say the same.
 */
function wordsIn(text: string): Word[] {
  const plain = asRead(text).normalize('NFKC').replace(/\p{Cf}/gu, '');
  const inFull = (word: string, written: string): string =>
    SMALL_WORDS.has(word) && written.length > 1 && written === written.toUpperCase() ? written : word;
  const inOneForm = (word: string): string =>
    SMALL_WORDS.has(word) || /\p{N}/u.test(word) ? word : word.replace(/(?<=\p{L}{2}[^s])s$/u, '');
  return [...plain.matchAll(/([\p{L}\p{M}\p{N}]+)(['’]s(?![\p{L}\p{N}]))?/giu)].flatMap(([, written = '', owner]) => {
    const full = inFull(folded(written), written);
    // A mark alone is no word.
    if (!/[\p{L}\p{N}]/u.test(full)) return [];
    return {
      word: inOneForm(full),
      full,
      isBig: !/^(?!\p{Script=Georgian})\p{Ll}/u.test(written),
      hasCapital: /^[\p{Lu}\p{Lt}]/u.test(written),
      isOwner: owner !== undefined,
    };
  });
}

const withoutS = (words: readonly Word[]): string[] => words.map(({ word }) => word);
const plainWords = (text: string): string[] => withoutS(wordsIn(text));
/** "Orbells" for "Orbell's": many write it so, and an address has to. */
const withoutApostrophe = ({ full, isOwner }: Word): string => (isOwner ? `${full}s` : full);

/** The person, whatever they are called there ("the_user"), or the agent: by how the subject is shown, like the rest of memory. */
export const isSomeone = (about: string): boolean =>
  isPersonSubject(about) || readsAsSpeaker(about) || isAgentSubject(nameWords(about).join('_'));

/** Run together: "Harrow Gate Foods" and "harrowgatefoods" are the same name. */
const joined = (words: readonly string[]): string => (words.length === 1 ? words[0]! : words.join('').toLowerCase());

/** Whether these words stand in `text` one after the other. */
const standsIn = (words: readonly string[], text: readonly string[]): boolean =>
  text.some((_, i) => words.every((word, k) => text[i + k] === word));

/** The words that are written small somewhere. Only ones that stand alone: nobody gives a file name or an address capitals. */
const writtenSmall = (memories: readonly TwinCandidate[]): Set<string> =>
  new Set(
    memories
      .flatMap(({ value }) => asRead(value).split(' ').map(wordsIn))
      .flatMap(([first, ...more]) => (first !== undefined && more.length === 0 && !first.isBig ? [first.word] : [])),
  );

/**
 * Filed as somebody of the person's own: `user_landlord`, "user's dentist". That is a word like any other, in any
 * language. `user_theo` can be a user called Theo, so not when a text has it with a capital after its first word.
 */
const isTheirOwn = (word: string, labels: readonly string[], memories: readonly TwinCandidate[]): boolean =>
  labels.some((about) => plainWords(about).join(' ') === `${SPEAKER_SUBJECT} ${word}`) &&
  !memories.some(({ value }) => wordsIn(value).slice(1).some((one) => one.word === word && one.hasCapital));

/**
 * What a subject is called. A colleague's key (`user:<id>`) goes by their name (`labels`, from `liveLabels`), whoever
 * looks. Nothing for the agent, for whoever speaks, and for somebody whose name nobody knows now.
 */
export function calledAs(about: string, labels: ReadonlyMap<string, string>): string | undefined {
  if (!isSomeone(about)) return about;
  const name = labels.get(about);
  return name === TEAMMATE_TEXT ? undefined : name;
}

/** The words of the other headings. Not of one that has all of this name in it: beside "Harrowgate renewal", "Harrowgate" still counts. */
const otherNames = (whole: readonly Word[], headings: readonly string[]): string[][] =>
  headings.map(plainWords).filter((other) => !standsIn(withoutS(whole), other));

/**
 * The keys of the people that the thing is called by. What they say about themselves is filed there and has no name in
 * it, though the page shows one.
 */
export function peopleOf({ name, gone, headings }: NamedThing, labels: ReadonlyMap<string, string>): string[] {
  const others = otherNames(wordsIn(name), headings);
  return [...new Set(gone.map(({ about }) => about).filter(isSomeone))].filter((about) => {
    const called = calledAs(about, labels);
    return called !== undefined && isCalledBy(asRead(name), called) && !others.some((other) => standsIn(plainWords(called), other));
  });
}

/** All that the thing is called: its name, the labels of its memories that say it, and its first word or so. */
export function namesOf({ name: written, gone, stays, headings }: NamedThing): HeldName[] {
  const name = asRead(written);
  const whole = wordsIn(name);
  if (whole.length > MOST_WORDS || whole.every(({ word }) => SMALL_WORDS.has(word))) return [];
  const labels = gone.flatMap(({ about }) => (isSomeone(about) ? [] : bothWays(about)));
  const others = otherNames(whole, headings);
  const small = writtenSmall([...gone, ...stays]);
  const isAName = ({ word, full }: Word): boolean =>
    /^(?:\p{L}\p{M}*){2,}$/u.test(word) && !SHARED.has(full) && ![SMALL_WORDS, TITLES, small].some((words) => words.has(word));
  const short = shortName(name, labels.map(plainWords));
  // An emoji has no word in it. And a label that says the name again and again would make every check slow.
  const hasFairLength = ({ length }: Word[]): boolean => length > 0 && length <= Math.min(2 * whole.length + 2, MOST_WORDS);
  const called = labels.filter((about) => isCalledBy(name, about)).map(wordsIn).filter(hasFairLength);
  // Not one that another heading has too, nor a single word that isn't a name.
  const more = [...called, ...(short === undefined ? [] : [short])]
    .filter((words) => !others.some((other) => standsIn(withoutS(words), other)))
    .filter((words) => words.length > 1 || isAName(words[0]!));
  // "Cello" is a word like any other when its own memories write it small. "Bloom" isn't.
  const ordinary = writtenSmall(gone);
  // So are "mum" and "landlord". "iPhone" and "k8s" never have a capital. Any other word at the start of a heading gets
  // one (`withCapital`).
  const only = whole[0]!;
  if (whole.length === 1 && (!only.isBig || FAMILY.has(only.word) || isTheirOwn(only.word, labels, [...gone, ...stays]))) ordinary.add(only.word);
  const withoutArticle = whole.length > 2 && ARTICLES.has(only.full) ? [whole.slice(1)] : [];
  const names = [whole, ...withoutArticle, ...more].flatMap((words) => {
    const last = words[words.length - 1]!;
    const needsCapital = words.length === 1 && !ordinary.has(last.word);
    // The second of several words is for a text that runs them together: there only the last one can lose its "s".
    const forms = needsCapital
      ? [[last.full], [withoutApostrophe(last)]]
      : [withoutS(words), [...words.slice(0, -1).map(withoutApostrophe), last.word]];
    return forms.map((form) => ({ words: form, needsCapital }));
  });
  return [...new Map(names.map((one) => [one.words.join(' '), one])).values()];
}

/**
 * "Harrowgate" for "Harrowgate Foods", "Lantern" for "Project Lantern": only when the whole name is written like one,
 * or when one of its memories is filed under the short form without the word after it.
 */
function shortName(name: string, labels: readonly string[][]): Word[] | undefined {
  const written = name.split(/\s+/).map(wordsIn).filter((some) => some.length > 0);
  const words = written.flat();
  const at = TITLES.has(words[0]!.full) ? 1 : 0;
  const first = written[at];
  // "ORB-1184" and "Q3 plan" are codes.
  if (first === undefined || words.some(({ word }) => /\p{N}/u.test(word))) return undefined;
  // "Theo's script" isn't Theo.
  if (at < written.length - 1 && first.some(({ isOwner }) => isOwner)) return undefined;
  const next = written[at + 1]?.[0]?.word;
  // In a script without capitals the first word is often "company" or "project", and nothing would tell.
  const isProper = words.every(({ word, hasCapital }) => hasCapital || SMALL_WORDS.has(word) || TITLES.has(word));
  const isALabel = labels.some((label) => standsIn(withoutS(first), label) && !(next !== undefined && label.includes(next)));
  return isProper || isALabel ? first : undefined;
}

export function hideNames(names: readonly HeldName[], hide: Hide): HiddenNames {
  const hidden = (some: readonly HeldName[]): string[] => some.map(({ words }) => hide('name', joined(words)));
  return {
    capital: hidden(names.filter(({ needsCapital }) => needsCapital)),
    any: hidden(names.filter(({ needsCapital }) => !needsCapital)),
    most: Math.max(1, ...names.map(({ words }) => words.length)),
  };
}

/** All that a memory could say a name with, hidden. `runs`: words that stand together, and the fewest words each takes. */
export interface Pieces {
  words: ReadonlySet<string>;
  runs: ReadonlyMap<string, number>;
}

/** Of its subject, its relation and its value. Once for all names: `most` is that of the longest one. */
export function piecesOf({ about, relation, value }: TwinCandidate, most: number, hide: Hide): Pieces {
  // Subjects and relations are written small, so a capital says nothing there. And nobody's own subject is a name.
  const labels = [...(isSomeone(about) ? [] : bothWays(about)), ...bothWays(relation)].map(wordsIn);
  const said = bothWays(value).map(wordsIn);
  const fewest = new Map<string, number>();
  for (const text of [...labels, ...said].map(withoutS)) {
    for (let i = 0; i < text.length; i += 1) {
      // One word more than the name has: "Harrow Gate Foods".
      for (let n = 1; n <= most + 1 && i + n <= text.length; n += 1) {
        const run = joined(text.slice(i, i + n));
        if (n < (fewest.get(run) ?? Infinity)) fewest.set(run, n);
      }
    }
  }
  // A label has no apostrophe: "noors_team" is Noor's. So there a word counts with its "s" and without.
  const single = [
    ...labels.flat().flatMap(({ word, full }) => [word, full]),
    ...said.flat().flatMap(({ full, isBig }) => (isBig ? [full] : [])),
  ];
  return {
    words: new Set(single.map((word) => hide('name', word))),
    runs: new Map([...fewest].map(([run, n]) => [hide('name', run), n])),
  };
}

/** Whether the memory says one of the names of a thing. */
export function saysAName({ words, runs }: Pieces, { capital, any, most }: HiddenNames): boolean {
  return capital.some((name) => words.has(name)) || any.some((name) => (runs.get(name) ?? Infinity) <= most + 1);
}
