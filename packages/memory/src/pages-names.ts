import type { PageRows, PageThing } from './pages-doc.js';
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

/** They give nothing away. */
const SMALL_WORDS: ReadonlySet<string> = new Set(
  (
    'a an and as at be by for from i in is it its me my new no not of on or our per she he the their they this to ' +
    'team us via vs was we with you your'
  ).split(' '),
);

/** "48,000", "48.000" and "48 000" are 48000. A date isn't one number: its parts aren't three digits long. */
const THOUSANDS = /(?<![\p{L}\p{N}]|\d[.,'’ ])\d{1,3}([.,'’ ])\d{3}(?:\1\d{3})*(?!\d)/gu;

/** The words of a text that can give something away, so that two forms of one are the same. */
function tellingWords(text: string): Set<string> {
  // One spelling of an accented letter: a name and a memory can come with different ones.
  const plain = text
    .normalize('NFKC')
    .replace(/(?<=[\p{L}\p{N}])['’]s(?![\p{L}\p{N}])/giu, '')
    .replace(THOUSANDS, (number) => number.replace(/\D/gu, ''));
  const words = new Set<string>();
  for (const word of plain.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) {
    const small = word.toLowerCase();
    if (SMALL_WORDS.has(small)) {
      // "US" isn't "us", and "IT" isn't "it".
      if (word.length > 1 && word === word.toUpperCase()) words.add(word);
    } else if (/\p{N}/u.test(word)) {
      // 20271 and 20272 are two numbers.
      words.add(small);
    } else {
      const letters = [...small];
      if (letters.length > 4 && letters.at(-1) === 's') letters.pop();
      words.add(letters.slice(0, 5).join(''));
    }
  }
  return words;
}

/** Forgotten or never right, or replaced by one that is. A successor that is gone was erased. */
function isTakenAway(id: string, rows: PageRows): boolean {
  const passed = new Set<string>();
  let row = rows.all.get(id);
  while (row !== undefined && !passed.has(row.id)) {
    if (isForgotten(row) || isRetracted(row)) return true;
    if (row.closedBy === undefined) return false;
    passed.add(row.id);
    row = rows.all.get(row.closedBy);
    if (row === undefined) return true;
  }
  return false;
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
 * Unless it is `lost`: its name may be all that is left of an erased memory. And
 * without a name it can't show, so what comes back in it needs a new home.
 */
export function nameStands(thing: PageThing, rows: PageRows): boolean {
  const isLive = (id: string): boolean => rows.live.has(id);
  if (thing.name === '') return !allIn(thing).some(isLive);
  const own = ownIn(thing).filter(isLive);
  if (own.length === 0) return !thing.lost;
  if (!thing.lost && !allIn(thing).some((id) => isTakenAway(id, rows))) return true;
  const said = new Set(
    [...own, ...thing.told.filter(isLive)].flatMap((id) => {
      const { about, relation, value } = rows.all.get(id)!;
      return [...tellingWords(`${about} ${relation} ${value}`)];
    }),
  );
  return [...tellingWords(thing.name)].every((word) => said.has(word));
}
