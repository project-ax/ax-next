/** The skills a person picked for a message that isn't sent yet. They are part of its draft (`workspace-draft-store.ts`). */
import type { SkillItem } from '@ax/skills';
import { logRequestFailure } from './http';
import { readSkills } from './skills-api';

/** `title` is what the list called it when it was picked. */
export type PickedSkill = Pick<SkillItem, 'id' | 'mine' | 'title'>;

/** The same id is another skill when it is a colleague's now and was yours, or the other way round. */
export const isSameSkill = (a: PickedSkill, b: PickedSkill): boolean => a.id === b.id && a.mine === b.mine;

/** With these too, after the ones that are there. A skill is only ever in it once. */
export function withSkills(picked: readonly PickedSkill[], more: readonly PickedSkill[]): readonly PickedSkill[] {
  return more.reduce((all, { id, mine, title }) => (all.some((s) => isSameSkill(s, { id, mine, title })) ? all : [...all, { id, mine, title }]), picked);
}

export function withoutSkills(picked: readonly PickedSkill[], gone: readonly PickedSkill[]): readonly PickedSkill[] {
  return picked.filter((s) => !gone.some((g) => isSameSkill(s, g)));
}

/** How long a message waits for {@link lookAgain}. */
const LOOK_MS = 4_000;

/**
 * Which of these the person still has, called what they are called now. A skill can be deleted, renamed or no longer
 * shared while a message with it is being written. When nobody can say, they are all taken to be there: the message
 * matters more, and the agent says so itself when it can't find one.
 */
export async function lookAgain(picked: readonly PickedSkill[]): Promise<{ there: PickedSkill[]; gone: PickedSkill[] }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('the list of skills took too long')), LOOK_MS)));
    const { skills } = await Promise.race([readSkills(), late]);
    const now = picked.map((p) => ({ picked: p, found: skills.find((s) => isSameSkill(s, p)) }));
    return {
      there: now.flatMap(({ found }) => (found === undefined ? [] : [{ id: found.id, mine: found.mine, title: found.title }])),
      gone: now.flatMap((n) => (n.found === undefined ? [n.picked] : [])),
    };
  } catch (e) {
    logRequestFailure(e, 'skills-before-send');
    return { there: [...picked], gone: [] };
  } finally {
    clearTimeout(timer);
  }
}

/** Why a message that was nothing but skills didn't go. They are still in the box, by name. */
export const nothingLeft = (gone: number): string =>
  gone === 1 ? 'That skill isn’t there any more, so nothing was sent.' : 'Those skills aren’t there any more, so nothing was sent.';
