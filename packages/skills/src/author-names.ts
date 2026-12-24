import { faultLogFields, toWellFormedText, type AgentContext, type HookBus } from '@ax/core';
import { replaceSurfaceRewriters } from '@ax/core/surface-text';
import type { AuthorNames } from './turn-list.js';

/**
 * Ask auth who these people are, each once. See {@link AuthorNames} for what an
 * answer of null, and no answer, mean. Never throws: a name only labels a skill.
 */
export async function lookUpAuthors(
  bus: HookBus,
  ctx: AgentContext,
  userIds: ReadonlySet<string>,
): Promise<AuthorNames> {
  const names = new Map<string, string | null>();
  if (!bus.hasService('auth:get-user')) return names;
  let fault: unknown;
  await Promise.all(
    [...userIds].map(async (userId) => {
      try {
        const user = await bus.call<{ userId: string }, { displayName?: unknown } | null>(
          'auth:get-user',
          ctx,
          { userId },
        );
        const name = user === null ? null : cleanName(user.displayName);
        if (name !== '') names.set(userId, name);
      } catch (err) {
        fault ??= err;
      }
    }),
  );
  if (fault !== undefined) ctx.logger.warn('skills_author_lookup_failed', { ...faultLogFields(fault) });
  return names;
}

/** People choose their own names, so: one line, nothing hidden, and '' when nothing is left. */
function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return toWellFormedText(replaceSurfaceRewriters(raw)).replace(/\s+/g, ' ').trim();
}
