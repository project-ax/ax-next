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
  parseSkillManifest,
  skillIdFromTitle,
} from '@ax/skills-parser';
import type { SkillsScanInput, SkillsScanOutput, SkillText } from './types.js';

export const DESCRIPTION_MAX = 240;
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

export const titleTakenError = (title: string): string => `You already have a skill called “${title}”.`;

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
export const shareWarning = (found: Concern | 'unchecked'): string =>
  found === 'unchecked'
    ? 'We couldn’t check this one. Read it closely before you share it.'
    : `Check this before you share it. ${CONCERNS[found]}`;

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

/**
 * What the scanner found, or null. For a person's own skill or an agent's draft: a
 * scan that didn't happen doesn't keep anyone from writing.
 */
export async function scanSkill(bus: HookBus, ctx: AgentContext, input: SkillsScanInput): Promise<Concern | null> {
  const found = await tryScan(bus, ctx, input);
  return found === 'unchecked' ? null : found;
}

/**
 * What the scanner found, null for nothing, or `unchecked` when it found nothing
 * and didn't look at all of it: there is no scanner, it broke, or it says so. A
 * kind we don't know is `other`, because its name is text from another plugin.
 */
export async function tryScan(bus: HookBus, ctx: AgentContext, input: SkillsScanInput): Promise<Concern | 'unchecked' | null> {
  if (!bus.hasService('skills:scan')) return 'unchecked';
  try {
    const { verdict, category, incomplete } = await bus.call<SkillsScanInput, SkillsScanOutput>('skills:scan', ctx, input);
    if (verdict !== 'hit') return incomplete === true ? 'unchecked' : null;
    return category !== undefined && Object.hasOwn(CONCERNS, category) ? (category as Concern) : 'other';
  } catch (err) {
    ctx.logger.warn('skills_scan_failed', { scanId: input.skillId, ...faultLogFields(err) });
    return 'unchecked';
  }
}
