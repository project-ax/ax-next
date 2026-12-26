// ---------------------------------------------------------------------------
// The agent hears what people call a skill.
//
// Both agent loops list a skill to the model by its id and its description. The id
// is only the title it began with: a renamed skill keeps it, and of two with one title
// one has a number or `-company` in its id. So a person who asks for the supplier
// check, by hand or from the message box, could name something the agent has never
// heard of. The listed title is the one on the Skills page, `Meeting notes (Dana)`
// included, so we put that in front of the description when the id doesn't say it.
//
// Part of a title can be the name somebody gave themselves. It becomes one line of
// visible text here, whatever the host sent, and `buildSkillMd` keeps it from ending
// the frontmatter. A description becomes one line too: the list has a line for each
// skill, so a second one could pass for another skill, or for a heading of the prompt.
// ---------------------------------------------------------------------------

import { clampCodeUnits } from '@ax/core';
import { withoutHiddenCharacters } from '@ax/core/surface-text';
import {
  buildSkillMd,
  editSkillManifest,
  isUsableTitle,
  loadAsWritten,
  SKILL_DESCRIPTION_MAX,
  SKILL_TITLE_MAX,
  splitSkillMd,
  titleOf,
} from '@ax/skills-parser';

const AFTER_TITLE = ': ';

/** The longest description in a sandbox: a stored one, with its title in front. */
export const TOLD_DESCRIPTION_MAX = SKILL_TITLE_MAX + AFTER_TITLE.length + SKILL_DESCRIPTION_MAX;

/** A skill as the host lists it: its id, the title people see, its own description, and the connectors it works with. */
export interface ToldSkill {
  id: string;
  title: string;
  description: string;
  connectors: readonly string[];
}

/** What goes in front of this skill's description: `Supplier check: `, or '' when the id says the title already. */
function frontOf({ id, title }: Pick<ToldSkill, 'id' | 'title'>): string {
  const told = isUsableTitle(title)
    ? title.trim()
    : clampCodeUnits(withoutHiddenCharacters(title).replace(/\s+/g, ' ').trim(), SKILL_TITLE_MAX);
  return told === '' || told.toLowerCase() === titleOf({ id }).toLowerCase() ? '' : `${told}${AFTER_TITLE}`;
}

const onOneLine = (text: string): string => text.replace(/[\s\p{Cc}]+/gu, ' ').trim();

/** `Supplier check: Compares…`, or just the description when the id says the title already. On one line. */
export function withToldTitle(skill: Pick<ToldSkill, 'id' | 'title'>, description: string): string {
  return `${frontOf(skill)}${onOneLine(description)}`;
}

/** A skill's SKILL.md with its listed title in front of its own description. As it is when there is none to change. */
export function skillMdWithToldTitle(skill: { id: string; title: string }, skillMd: string): string {
  const parts = splitSkillMd(skillMd);
  const description = parts === null ? undefined : textIn(parts.manifestYaml, 'description');
  if (parts === null || description === undefined) return skillMd;
  const told = withToldTitle(skill, description);
  return told === description ? skillMd : buildSkillMd(editSkillManifest(parts.manifestYaml, { description: told }), parts.bodyMd);
}

/**
 * The other way round, for a draft an agent wrote. The description in its list is the
 * only one it sees, so it copies our words with the person's: people would read the
 * title in it, and it could be too long to save.
 *
 * `told` is the list this agent was given. Only what we put on comes off: in front of
 * the skill the draft changes, or for a new one, of any on the list. The draft's own
 * title says nothing about that, since a draft can be what changes it.
 */
export function withoutToldTitle(manifestYaml: string, told: readonly Omit<ToldSkill, 'connectors'>[], replaces?: string): string {
  const description = textIn(manifestYaml, 'description');
  if (description === undefined) return manifestYaml;
  const front = told
    .filter((skill) => replaces === undefined || skill.id === replaces)
    .map((skill) => ({ skill, front: frontOf(skill) }))
    // Some begin their own words like that. Then only the first of two is ours.
    .filter(({ skill, front }) => description.startsWith(onOneLine(skill.description).startsWith(front) ? `${front}${front}` : front))
    .reduce((longest, { front }) => (front.length > longest.length ? front : longest), '');
  const own = description.slice(front.length);
  return front === '' || own.trim() === '' ? manifestYaml : editSkillManifest(manifestYaml, { description: own });
}

function textIn(manifestYaml: string, key: string): string | undefined {
  try {
    const value = (loadAsWritten(manifestYaml) as Record<string, unknown> | null | undefined)?.[key];
    return typeof value === 'string' ? value : undefined;
  } catch {
    // Broken YAML is for whoever reads it next to complain about.
    return undefined;
  }
}
