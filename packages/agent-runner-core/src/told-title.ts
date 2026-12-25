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
// the frontmatter.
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

/** `Supplier check: Compares…`, or just the description when the id says the title already. */
export function withToldTitle({ id, title }: { id: string; title: string }, description: string): string {
  const told = isUsableTitle(title)
    ? title.trim()
    : clampCodeUnits(withoutHiddenCharacters(title).replace(/\s+/g, ' ').trim(), SKILL_TITLE_MAX);
  if (told === '' || told.toLowerCase() === titleOf({ id }).toLowerCase()) return description;
  return `${told}${AFTER_TITLE}${description}`;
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
 * The other way round, for a draft that changes a skill: an agent that copies the
 * description from its list copies the title we put there. People would read it twice,
 * and it could make the description too long to save.
 */
export function withoutToldTitle(manifestYaml: string): string {
  const title = textIn(manifestYaml, 'title')?.trim();
  const description = textIn(manifestYaml, 'description');
  if (title === undefined || title === '' || description === undefined) return manifestYaml;
  const told = `${title}${AFTER_TITLE}`;
  const own = description.slice(told.length);
  return description.startsWith(told) && own.trim() !== '' ? editSkillManifest(manifestYaml, { description: own }) : manifestYaml;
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
