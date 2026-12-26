/**
 * The one rule for which skills a turn has: the skills of the person it runs
 * for plus the company's, or only the company's when an outsider asked.
 * `skills:for-turn` lists them and `skills:open` opens one. Both go through
 * `buildTurnList`, so they can't disagree.
 *
 * Pure: no database, no hook bus.
 */
import { createHash } from 'node:crypto';
import { clampCodeUnits } from '@ax/core';
import { withoutHiddenCharacters } from '@ax/core/surface-text';
import { RESERVED_SKILL_IDS, SKILL_TITLE_MAX, suffixedSkillId } from '@ax/skills-parser';
import type { TurnSkill } from './types.js';

/** A stored skill, as far as the list needs it. */
export interface StoredSkill {
  id: string;
  title: string;
  description: string;
  connectors: string[];
  /** Changes when the skill's text or files do. */
  contentKey: string;
  /** Where its extra files are, or null for none. */
  filesRef: string | null;
  /**
   * The same for two skills that read the same to people: title, description,
   * connectors, steps and files. The id and what nobody is shown don't count.
   */
  readsKey: string;
  /** Who shared it. Only a company skill has one, and not every one does. */
  authorUserId?: string;
  /** The id of that person's own copy, which may not be the id of this one. */
  authorSkillId?: string;
}

/**
 * What we know about the authors: their name, or null when that person is gone.
 * An author who isn't here is one we know nothing about, or who has no name.
 */
export type AuthorNames = ReadonlyMap<string, string | null>;

export interface TurnListEntry {
  skill: TurnSkill;
  /** The id the skill is stored under. `skill.id` is the one it is listed under. */
  storedId: string;
}

/** What `buildTurnList` made for one person, and what it made it from. */
export interface PersonSkills {
  entries: TurnListEntry[];
  personal: readonly StoredSkill[];
  company: readonly StoredSkill[];
  names: AuthorNames;
}

/** The company's copy of this person's skill, if they shared it. */
export function sharedCopy(
  company: readonly StoredSkill[],
  userId: string,
  skillId: string,
): StoredSkill | undefined {
  return company.find((s) => s.authorUserId === userId && (s.authorSkillId ?? s.id) === skillId);
}

export function buildTurnList(
  personal: readonly StoredSkill[],
  company: readonly StoredSkill[],
  viewer: { userId: string; outsider: boolean },
  names: AuthorNames,
): TurnListEntry[] {
  // Callers don't load these for an outsider either. Checked in both places on
  // purpose: a private skill must never reach someone else's turn.
  const mine = viewer.outsider ? [] : personal;
  const myIds = new Set(mine.map((s) => s.id));
  // The author of a shared skill keeps using their own copy, which may be newer.
  const theirs = company.filter((s) => !(s.authorUserId === viewer.userId && myIds.has(s.authorSkillId ?? s.id)));

  const myTitles = new Set(mine.map((s) => titleKey(s.title)));
  /** Two skills nobody could tell apart: one of yours, or another author's, has this title too. */
  const sharesTitle = (s: StoredSkill): boolean =>
    myTitles.has(titleKey(s.title)) ||
    theirs.some(
      (other) => titleKey(other.title) === titleKey(s.title) && other.authorUserId !== s.authorUserId,
    );

  const taken = new Set([...myIds, ...theirs.map((s) => s.id)]);
  // By id, so that a skill keeps the same number from one turn to the next.
  const fromCompany = [...theirs].sort((a, b) => compare(a.id, b.id)).map((s) => {
    const name = s.authorUserId === undefined ? undefined : names.get(s.authorUserId);
    const author = s.authorUserId !== undefined && name !== null ? { authorUserId: s.authorUserId } : {};
    const clash = myIds.has(s.id);
    const id = clash ? companyId(s.id, taken) : s.id;
    taken.add(id);
    // Names are for the person and their own agents. An outsider's has the ids to tell two apart.
    const title = !viewer.outsider && (clash || sharesTitle(s)) ? titleWithOwner(s.title, name ?? 'company') : s.title;
    // Nor can an outsider's agent ask for a connector, and which ones the company has isn't theirs to know.
    return entry(viewer.outsider ? { ...s, connectors: [] } : s, 'company', id, title, author);
  });

  return [
    ...mine.map((s) => entry(s, 'person', s.id, s.title)).sort(byTitle),
    ...fromCompany.sort(byTitle),
  ];
}

function entry(
  s: StoredSkill,
  from: TurnSkill['from'],
  id: string,
  title: string,
  author: { authorUserId?: string } = {},
): TurnListEntry {
  return {
    storedId: s.id,
    skill: {
      id,
      title,
      description: s.description,
      from,
      ...author,
      connectors: s.connectors,
      revision: createHash('sha256').update(JSON.stringify([id, s.contentKey])).digest('hex'),
    },
  };
}

/** `notes-company`, then `notes-company-2`, `notes-company-3`… */
function companyId(id: string, taken: ReadonlySet<string>): string {
  // `ax-` and `cx-` belong to AX's own skills and to connectors, so a skill
  // called just `ax` or `cx` can't have the suffix put on it.
  const base = /^[ac]x-*$/.test(id) ? 'skill' : id;
  let free = suffixedSkillId(base, '-company');
  for (let n = 2; taken.has(free); n++) free = suffixedSkillId(base, `-company-${n}`);
  return free;
}

/**
 * Titles that read the same are the same, whatever their capitals, spaces and
 * letter forms: a page shows `Meeting  notes` and `Meeting notes` alike. What
 * nobody sees doesn't make another one of it either, not even the joiners and
 * selectors a title may have. Braille's blank looks like a space.
 */
export function titleKey(title: string): string {
  return withoutHiddenCharacters(title.normalize('NFKC').replace(/\u2800/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Another of these skills that has this title, however it writes it. */
export function findByTitle<S extends { id: string; title: string }>(skills: readonly S[], title: string, exceptId?: string): S | undefined {
  return skills.find((s) => s.id !== exceptId && titleKey(s.title) === titleKey(title));
}

/**
 * Another skill of the company's that has this title, which `current` is about to
 * get (undefined: a new one). One that keeps its own title clashes with nobody new.
 */
export function takenBy<S extends { id: string; title: string }>(company: readonly S[], title: string, current: S | undefined): S | undefined {
  if (current !== undefined && titleKey(current.title) === titleKey(title)) return undefined;
  return findByTitle(company, title, current?.id);
}

/** Whether AX leaves this id to people: not one of the runtime's own commands, nor one of AX's. */
export const isUsableId = (id: string): boolean => !RESERVED_SKILL_IDS.has(id) && !/^[ac]x-/.test(id);

/** However long the owner's name is, this much of the skill's own title stays. */
const TITLE_KEPT = 10;

/** `Meeting notes (Dana)`. The skill's part gives way first, then the name. */
export function titleWithOwner(title: string, owner: string): string {
  const room = SKILL_TITLE_MAX - ' ()'.length;
  const name = shorten(owner, room - Math.min(title.length, TITLE_KEPT));
  return `${shorten(title, room - name.length)} (${name})`;
}

/** `Meeting notes (Dana)`, or a number when that is taken too, or there is no owner to name (''). */
export function freeTitle(title: string, owner: string, isTaken: (title: string) => boolean): string {
  const named = titleWithOwner(title, owner);
  if (owner !== '' && !isTaken(named)) return named;
  for (let n = 2; ; n++) {
    const numbered = titleWithOwner(title, String(n));
    if (!isTaken(numbered)) return numbered;
  }
}

function shorten(text: string, max: number): string {
  return text.length <= max ? text : `${clampCodeUnits(text, max - 1).trimEnd()}…`;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function byTitle(a: TurnListEntry, b: TurnListEntry): number {
  return a.skill.title.localeCompare(b.skill.title, 'en') || compare(a.skill.id, b.skill.id);
}
