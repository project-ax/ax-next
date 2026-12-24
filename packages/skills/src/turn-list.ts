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
import { SKILL_TITLE_MAX, suffixedSkillId } from '@ax/skills-parser';
import type { TurnSkill } from './types.js';

/** A stored skill, as far as the list needs it. */
export interface StoredSkill {
  id: string;
  title: string;
  description: string;
  connectors: string[];
  /** Changes when the skill's text or files do. */
  contentKey: string;
  /** Who shared it. Only a company skill has one, and not every one does. */
  authorUserId?: string;
}

/**
 * What we know about the authors: their name, or null when that person is gone.
 * An author who isn't here is one we couldn't ask about, or who has no name.
 */
export type AuthorNames = ReadonlyMap<string, string | null>;

export interface TurnListEntry {
  skill: TurnSkill;
  /** The id the skill is stored under. `skill.id` is the one it is listed under. */
  storedId: string;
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
  const theirs = company.filter((s) => !(s.authorUserId === viewer.userId && myIds.has(s.id)));

  const taken = new Set([...myIds, ...theirs.map((s) => s.id)]);
  // By id, so that a skill keeps the same number from one turn to the next.
  const fromCompany = [...theirs].sort((a, b) => compare(a.id, b.id)).map((s) => {
    const name = s.authorUserId === undefined ? undefined : names.get(s.authorUserId);
    const author = s.authorUserId !== undefined && name !== null ? { authorUserId: s.authorUserId } : {};
    if (!myIds.has(s.id)) return entry(s, 'company', s.id, s.title, author);
    const id = companyId(s.id, taken);
    taken.add(id);
    return entry(s, 'company', id, titleWithOwner(s.title, name ?? 'company'), author);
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
  let free = suffixedSkillId(id, '-company');
  for (let n = 2; taken.has(free); n++) free = suffixedSkillId(id, `-company-${n}`);
  return free;
}

/** However long the owner's name is, this much of the skill's own title stays. */
const TITLE_KEPT = 10;

/** `Meeting notes (Dana)`. The skill's part gives way first, then the name. */
function titleWithOwner(title: string, owner: string): string {
  const room = SKILL_TITLE_MAX - ' ()'.length;
  const name = shorten(owner, room - Math.min(title.length, TITLE_KEPT));
  return `${shorten(title, room - name.length)} (${name})`;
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
