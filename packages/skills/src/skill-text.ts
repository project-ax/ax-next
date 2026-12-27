/**
 * What a person may write in a skill, and what they are told when it won't do.
 * The Skills page and the card for an agent's offer both go through here, so the
 * same text gets the same answer in both places.
 */
import { faultLogFields, type AgentContext, type HookBus } from '@ax/core';
import { firstHiddenCharacter } from '@ax/core/surface-text';
import {
  buildSkillManifestYaml,
  editSkillManifest,
  isUsableTitle,
  loadAsWritten,
  parseSkillManifest,
  SKILL_DESCRIPTION_MAX,
  skillIdFromTitle,
  splitSkillMd,
  titleInQuotes,
  titleOf,
} from '@ax/skills-parser';
import type { SkillsScanInput, SkillsScanOutput, SkillText } from './types.js';

export const DESCRIPTION_MAX = SKILL_DESCRIPTION_MAX;
/** As long as the steps an agent may write (`skill.propose`). */
export const STEPS_MAX = 512 * 1024;

export interface TextProblem {
  code: 'invalid-title' | 'invalid-description' | 'invalid-steps';
  /** What the person reads. */
  error: string;
}

/** Without the spaces around the title and description. Text that wasn't touched stays as it was, down to its spaces. */
export function tidyText(written: SkillText, shown: Pick<SkillText, 'title' | 'description'>): SkillText {
  return {
    title: written.title === shown.title ? shown.title : written.title.trim(),
    description: written.description === shown.description ? shown.description : written.description.trim(),
    steps: written.steps,
  };
}

const LONG_NAME = 'Give it a name of up to 60 characters, on one line.';
/** For a name that looks fine, so the sentence above would tell them nothing. */
const HIDDEN_IN_NAME =
  'This name has a character in it that nobody can see. Type the name again instead of pasting it, with the common form of any rare character.';

/** What is wrong with it, or null. */
export function checkText({ title, description, steps }: SkillText): TextProblem | null {
  if (!isUsableTitle(title)) {
    return { code: 'invalid-title', error: firstHiddenCharacter(title) === null ? LONG_NAME : HIDDEN_IN_NAME };
  }
  if (!isUsableText(description, DESCRIPTION_MAX)) {
    return { code: 'invalid-description', error: 'Say what it’s for, in up to 240 characters.' };
  }
  if (!isUsableText(steps, STEPS_MAX)) {
    return { code: 'invalid-steps', error: 'Write how it’s done, in up to 500,000 characters.' };
  }
  return null;
}

/** Some text, not too much of it, and no NUL, which Postgres can't store. */
function isUsableText(text: string, max: number): boolean {
  return text.trim() !== '' && text.length <= max && !text.includes('\0');
}

/** For a save that failed on something the person can't do anything about. */
export const COULDNT_SAVE = 'We couldn’t save this. Please try again.';

/**
 * A skill's own manifest with a person's title and description in it, or null if
 * it wouldn't be a skill's manifest any more. Only what differs from `was`, the
 * skill as they saw it, is written. A title that was worked out from the id isn't
 * in the manifest, and needn't be.
 */
export function rewordManifest(
  manifestYaml: string,
  was: Pick<SkillText, 'title' | 'description'>,
  now: Pick<SkillText, 'title' | 'description'>,
): string | null {
  const reworded = editSkillManifest(manifestYaml, {
    ...(now.title === was.title ? {} : { title: now.title }),
    ...(now.description === was.description ? {} : { description: now.description }),
  });
  return parseSkillManifest(reworded).ok ? reworded : null;
}

export const titleTakenError = (title: string): string => `You already have a skill called “${titleInQuotes(title)}”.`;
/** For a save on top of a version that isn't the one they opened. */
export const CHANGED_SINCE = 'This skill changed after you opened it. Copy what you wrote, then open it again.';

/** A SKILL.md's frontmatter, down to how its numbers are written. Null when it can't be read. */
export function readFrontmatter(manifestYaml: string): Record<string, unknown> | null {
  try {
    const doc = loadAsWritten(manifestYaml);
    return doc === null || typeof doc !== 'object' || Array.isArray(doc) ? null : (doc as Record<string, unknown>);
  } catch {
    return null;
  }
}

/** The three things people read, out of a draft. Without a title, what stands where the id goes is one. */
export function draftText({ title, name, description }: Record<string, unknown>, steps: string): SkillText {
  const fromName = title === undefined && typeof name === 'string' ? titleOf({ id: name }) : '';
  return {
    title: (typeof title === 'string' ? title : fromName).trim(),
    description: typeof description === 'string' ? description.trim() : '',
    steps,
  };
}

/** The longest frontmatter an admin may write. It is there for a few lines, and is read again on every turn. */
export const FRONTMATTER_MAX = 32 * 1024;

/** What an admin wrote for the company, ready to be checked and stored. */
export interface CompanyText {
  text: SkillText;
  manifestYaml: string;
}

/**
 * A SKILL.md from Admin › Skills, or what is wrong with it. `id` is the skill's,
 * which its raw text has to keep, or null for a new one: that one gets its id when
 * it is stored, from its title, and has the title written in it for that.
 */
export function readCompanyText(skillMd: string, id: string | null): CompanyText | { code: string; error: string } {
  const split = splitSkillMd(skillMd);
  if (split === null) {
    return {
      code: 'missing-fence',
      error: 'The raw text starts with a line of three dashes, then the name and what it’s for, then three dashes again. Put those back.',
    };
  }
  if (split.manifestYaml.length > FRONTMATTER_MAX) {
    return { code: 'invalid-manifest', error: 'The part of the raw text between the dashes is too long. Move some of it to the steps.' };
  }
  const doc = readFrontmatter(split.manifestYaml);
  if (doc === null) {
    return {
      code: 'invalid-yaml',
      error: 'We can’t read the part of the raw text between the dashes. Look for a missing quote, or a line that starts too far in.',
    };
  }
  if (id !== null && doc['name'] !== id) {
    return {
      code: 'invalid-name',
      error: `Keep the line “name: ${id}” in the raw text. Agents know the skill by it. To rename the skill, change the line that starts with “title:”.`,
    };
  }
  const text = draftText(doc, split.bodyMd);
  const problem = checkText(text);
  if (problem !== null) return problem;
  const manifestYaml = editSkillManifest(split.manifestYaml, {
    name: id ?? skillIdFromTitle(text.title, new Set()),
    // An old skill without one doesn't get one just because somebody saved it.
    ...(id === null || doc['title'] !== undefined ? { title: text.title } : {}),
    description: text.description,
  });
  const parsed = parseSkillManifest(manifestYaml);
  return parsed.ok ? { text, manifestYaml } : { code: parsed.code, error: parsed.message };
}

/** The kinds of hit we have words for. */
export type Concern = 'instruction-override' | 'credential-exfiltration' | 'obfuscation' | 'llm' | 'other';

const OTHER_CONCERN = 'It could make your agent do something you didn’t mean.';
/** What a hit means, in words for the person. The scanner's own reason is never shown. */
const CONCERNS: Record<Concern, string> = {
  'instruction-override': 'It seems to tell your agent to ignore its rules.',
  'credential-exfiltration': 'It seems to send a password or key somewhere.',
  obfuscation: 'Part of it is hidden or scrambled.',
  llm: OTHER_CONCERN,
  other: OTHER_CONCERN,
};

export const concernWarning = (concern: Concern): string => `Check this before you save. ${CONCERNS[concern]}`;
const couldntCheck = (before: 'save' | 'share'): string => `We couldn’t check this one. Read it closely before you ${before} it.`;
/** For a save that puts it before everyone. */
export const COULDNT_CHECK = couldntCheck('save');
export const shareWarning = (found: Concern | 'unchecked'): string =>
  found === 'unchecked' ? couldntCheck('share') : `Check this before you share it. ${CONCERNS[found]}`;

/** What the scanner reads. `id` goes in its log, so it is never a skill's own: that one is made from its title. */
export function asScanned(
  id: string,
  { title, description, steps }: SkillText,
  connectors: string[] = [],
): Omit<SkillsScanInput, 'files'> {
  return {
    skillId: id,
    manifestYaml: buildSkillManifestYaml({ id: skillIdFromTitle(title, new Set()), title, description, version: 1, connectors }),
    bodyMd: steps,
  };
}

/** What a safety check says. Null: it looked at all of it and found nothing. `unchecked`: it found nothing, and didn't. */
export type Found = Concern | 'unchecked' | null;

/** What the person said to go ahead in spite of: what they were told, and nothing worse. */
export type Anyway = 'unsafe' | 'unchecked';

/**
 * What the scanner found. It is `unchecked` when there is no scanner, it broke, or
 * it says so. That keeps nobody from writing: only whoever puts a text before
 * everyone has to be told. A kind we don't know is `other`, because its name is
 * text from another plugin.
 */
export async function scanSkill(bus: HookBus, ctx: AgentContext, input: SkillsScanInput): Promise<Found> {
  return (await scanForNow(bus, ctx, input)).found;
}

/** {@link scanSkill}, with whether a later scan of the same text may find more (`provisional`), for who keeps the answer. */
async function scanForNow(bus: HookBus, ctx: AgentContext, input: SkillsScanInput): Promise<{ found: Found; provisional: boolean }> {
  const unchecked = { found: 'unchecked', provisional: true } as const;
  if (!bus.hasService('skills:scan')) return unchecked;
  try {
    const said = await bus.call<SkillsScanInput, SkillsScanOutput>('skills:scan', ctx, input);
    if (said.verdict !== 'hit') return said.incomplete === true ? unchecked : { found: null, provisional: said.provisional === true };
    const { category } = said;
    const found = category !== undefined && Object.hasOwn(CONCERNS, category) ? (category as Concern) : 'other';
    return { found, provisional: false };
  } catch (err) {
    ctx.logger.warn('skills_scan_failed', { scanId: input.skillId, ...faultLogFields(err) });
    return unchecked;
  }
}

/** {@link scanForNow}, for what everyone's agents will follow. Text nobody can see counts as hidden, whatever the scanner makes of it. */
export async function scanForEveryone(
  bus: HookBus,
  ctx: AgentContext,
  input: SkillsScanInput,
  { title, description }: Pick<SkillText, 'title' | 'description'>,
): Promise<{ found: Found; provisional: boolean }> {
  const said = await scanForNow(bus, ctx, input);
  if (said.found !== null && said.found !== 'unchecked') return said;
  const read = [title, description, input.manifestYaml, input.bodyMd, ...input.files.map((f) => f.contents)];
  return read.some((part) => firstHiddenCharacter(part) !== null) ? { found: 'obfuscation', provisional: false } : said;
}
