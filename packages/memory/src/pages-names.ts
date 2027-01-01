import type { ExportFact } from './export-render.js';
import type { PageRows, PagesDoc, PageThing } from './pages-doc.js';
import { isForgotten, isRetracted } from './profile.js';

/**
 * Whether a thing on an agent's Memory pages can keep its name. A name is a
 * model's own words, and says nothing of where they came from.
 */

/** All its memories except the told ones and the search-only ones. */
export function ownIn(thing: PageThing): string[] {
  return [...thing.sentences.flatMap((sentence) => sentence.ids), ...thing.left, ...thing.unseen];
}

export function allIn(thing: PageThing): string[] {
  return [...ownIn(thing), ...thing.told, ...thing.aside];
}

/** All that its name can come from: also what has left for another thing since. */
export function namedAfter(thing: PageThing): string[] {
  return [...allIn(thing), ...thing.moved];
}

/** They say nothing by themselves. "New", "no", "team" or "she" can be all that a forgotten memory said. */
export const SMALL_WORDS: ReadonlySet<string> = new Set(
  'a an and as at be by for from i in is it its me my of on or our per the this to us via we with you your'.split(' '),
);

/** "48,000", "48.000" and "48 000" are 48000. A date isn't one number: its parts aren't three digits long. */
const THOUSANDS = /(?<![\p{L}\p{N}]|\d[.,'’ ])\d{1,3}([.,'’ ])\d{3}(?:\1\d{3})*(?!\d)/gu;

/** "04" in a date is 4. A code keeps its zeros ("007", "0412"), and so does a number: 1.05 isn't 1.5. */
const LEADING_ZERO = /(?<![\p{L}\p{N}]|\d[.,:'’])0(?=\d(?!\d))/gu;

/** One spelling of a number. */
export function withPlainNumbers(text: string): string {
  return text.replace(THOUSANDS, (number) => number.replace(/\D/gu, '')).replace(LEADING_ZERO, '');
}

/**
 * The words of a text that can give something away. Whole ones, less a final "s":
 * two that only begin alike say different things, and in a script without
 * spaces a word can be a whole name. Other endings stay, or "Sam" is "same".
 */
export function tellingWords(text: string): Set<string> {
  // One spelling of an accented letter: a name and a memory can come with different ones.
  const plain = withPlainNumbers(text.normalize('NFKC').replace(/(?<=[\p{L}\p{N}])['’]s(?![\p{L}\p{N}])/giu, ''));
  const words = new Set<string>();
  let before = '';
  for (const word of plain.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) {
    const small = word.toLowerCase();
    if (SMALL_WORDS.has(small)) {
      // "US" isn't "us", and "IT" isn't "it". One letter counts with the word before it: "Series A" isn't "A series".
      if (word === word.toUpperCase() && (word.length > 1 || before !== '')) words.add(word.length > 1 ? word : `${before} ${word}`);
    } else if (/\p{N}/u.test(word)) {
      // 20271 and 20272 are two numbers.
      words.add(small);
    } else {
      words.add(small.replace(/(?<=\p{L}{2}[^s])s$/u, ''));
    }
    before = small;
  }
  return words;
}

/** Those of a memory: of whom or what it is, and what it says. */
export function wordsOf({ about, relation, value }: ExportFact): string[] {
  return [about, relation, value].flatMap((text) => [...tellingWords(text)]);
}

/**
 * For the name of a new thing. A model copies it from a memory's subject at
 * times, in small letters. A first word with anything but small letters in it
 * stays as it is: "iPhone", "k8s", "acme.com". So does one in Georgian, which has
 * capitals only for whole words.
 *
 * Whatever compares names looks past this capital: `foldName`, and
 * `tellingWords`, where only a small word all in capitals is another one.
 */
export function withCapital(name: string): string {
  if (!/^(?!\p{Script=Georgian})\p{Ll}[\p{Ll}\p{M}'’-]*(?!\S)/u.test(name)) return name;
  const first = String.fromCodePoint(name.codePointAt(0)!);
  const capital = first.toUpperCase();
  // Only one that reads as the same letter. "ß" has none: "SS" would make it another name.
  return capital.normalize('NFKC').toLowerCase() === first ? capital + name.slice(first.length) : name;
}

/**
 * Whether a thing's name says this subject: "harrow" is in "Harrow deal", and
 * "maria" isn't in "Fellside", however much Fellside knows about Maria.
 */
export function isCalledBy(name: string, subject: string): boolean {
  const named = tellingWords(name);
  const words = [...tellingWords(subject)];
  // "It" or "our" would be in every name.
  return words.length > 0 && words.every((word) => named.has(word));
}

/**
 * Forgotten or never right, or replaced by one that is. A successor that is gone
 * was erased. A copy of a forgotten one counts too, as in the agent's files.
 */
function isTakenAway(id: string, rows: PageRows): boolean {
  const passed = new Set<string>();
  let row = rows.all.get(id);
  while (row !== undefined && !passed.has(row.id)) {
    if (isForgotten(row) || isRetracted(row) || rows.forgottenCopies.has(row.id)) return true;
    if (row.closedBy === undefined) return false;
    passed.add(row.id);
    row = rows.all.get(row.closedBy);
    if (row === undefined) return true;
  }
  return false;
}

/**
 * What stands for a memory now that a person has corrected, or the agent when it
 * was told to. The rows don't tell a fix of the agent's from a note of its own.
 * Undefined when a chat only learned something newer: nobody said that the old
 * one was wrong. `undone`: corrections that were taken back since the rows were read.
 */
function correctedTo(id: string, rows: PageRows, undone: ReadonlySet<string>): ExportFact | undefined {
  const passed = new Set<string>();
  let isCorrected = false;
  let row = rows.all.get(id);
  while (row?.closedBy !== undefined && !undone.has(row.closedBy) && !passed.has(row.id)) {
    passed.add(row.id);
    row = rows.all.get(row.closedBy);
    if (row !== undefined && row.provenance !== 'extracted') isCorrected = true;
  }
  return isCorrected ? row : undefined;
}

/**
 * Whether a thing's name still says what was corrected away: "Pellworth Labs"
 * over "You work at Brindle and Moss." One word of it is enough that a corrected
 * memory had, and that nothing the page shows says any more. What stands there
 * instead counts too, also before it has a place, unless it is for search only.
 * What a private memory said and was corrected to changes nothing: no name comes
 * from one, and a thing that had one of its own go off the page is `lost`.
 *
 * Nothing secret is in such a name, as in one that {@link nameStands} refuses.
 * So the thing stays on its page until a pass has a new place for what is in it:
 * somebody has just corrected a line there.
 */
export function isOutdated(doc: PagesDoc, thing: PageThing, rows: PageRows): boolean {
  const undone = new Set(doc.undone);
  const fixes = [...ownIn(thing), ...thing.told, ...thing.moved].flatMap((id) => {
    const now = correctedTo(id, rows, undone);
    return now === undefined ? [] : [{ old: rows.all.get(id)!, now }];
  });
  if (fixes.length === 0) return false;
  const shown = [...ownIn(thing), ...thing.told].map((id) => rows.all.get(id));
  const offPage = new Set([...doc.loose, ...doc.things.flatMap(({ aside }) => aside)]);
  const news = fixes.map(({ now }) => now).filter(({ id }) => !offPage.has(id));
  const said = new Set([...shown, ...news].flatMap((row) => (row !== undefined && rows.live.has(row.id) ? wordsOf(row) : [])));
  const past = new Set(fixes.flatMap(({ old }) => wordsOf(old)));
  return [...tellingWords(thing.name)].some((word) => past.has(word) && !said.has(word));
}

/** The thing is `lost`, or a memory that gave it its name was taken away. Then the name can tell what nobody may read any more. */
export function wasTakenFrom(thing: PageThing, rows: PageRows): boolean {
  return thing.lost || namedAfter(thing).some((id) => isTakenAway(id, rows));
}

/**
 * "Harrow takeover" gives the takeover away after it was forgotten. A model made
 * the name from the memories that were there, in its own words. So once one of
 * them was taken away, or left for good (`lost`), only what the page shows
 * vouches for the name: every word of it must be in a live memory, its own or a
 * told one. Not in a search-only one, which no page may repeat. A word that isn't
 * found, in whatever language, costs the thing a new name and nothing else.
 *
 * With nothing of its own live, a thing is on no page and waits for an Undo.
 * When it is `lost`, what was forgotten vouches for the name too, its own and the
 * told ones: they are in the store as long as the name is, words and all, and
 * without the name an Undo would find nothing. Once one of its own is live, only
 * live ones count again, because then the name is on a page.
 *
 * A name that doesn't stand goes from its "Forget all of" entry too (`partThings`),
 * or the entry would keep a word that was erased. Without a name a thing can't
 * show, so what comes back in it needs a new home. What is for search only shows
 * nowhere anyway.
 */
export function nameStands(thing: PageThing, rows: PageRows): boolean {
  const isLive = (id: string): boolean => rows.live.has(id);
  if (thing.name === '') return ![...ownIn(thing), ...thing.told].some(isLive);
  const isHidden = !ownIn(thing).some(isLive);
  if (!wasTakenFrom(thing, rows) || (isHidden && !thing.lost)) return true;
  const said = new Set(
    [...ownIn(thing), ...thing.told].flatMap((id) => {
      const row = rows.all.get(id);
      if (row === undefined || !(isLive(id) || (isHidden && isForgotten(row)))) return [];
      return wordsOf(row);
    }),
  );
  return [...tellingWords(thing.name)].every((word) => said.has(word));
}
