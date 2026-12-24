/**
 * What a person may write in a skill, and what they are told when it won't do.
 * The Skills page and the card for an agent's offer both go through here, so the
 * same text gets the same answer in both places.
 */
import { faultLogFields, type AgentContext, type HookBus } from '@ax/core';
import { isUsableTitle } from '@ax/skills-parser';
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

/** What is wrong with it, or null. */
export function checkText({ title, description, steps }: SkillText): TextProblem | null {
  if (!isUsableTitle(title)) {
    return { code: 'invalid-title', error: 'Give it a name of up to 60 characters, on one line.' };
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

/**
 * What the scanner found, or null. One that is missing or down finds nothing. A
 * kind we don't know is `other`, because its name is text from another plugin.
 */
export async function scanSkill(bus: HookBus, ctx: AgentContext, input: SkillsScanInput): Promise<Concern | null> {
  if (!bus.hasService('skills:scan')) return null;
  try {
    const { verdict, category } = await bus.call<SkillsScanInput, SkillsScanOutput>('skills:scan', ctx, input);
    if (verdict !== 'hit') return null;
    return category !== undefined && Object.hasOwn(CONCERNS, category) ? (category as Concern) : 'other';
  } catch (err) {
    ctx.logger.warn('skills_scan_failed', { skillId: input.skillId, ...faultLogFields(err) });
    return null;
  }
}
