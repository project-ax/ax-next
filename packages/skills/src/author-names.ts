import { faultLogFields, PluginError, toWellFormedText, type AgentContext, type HookBus } from '@ax/core';
import { replaceSurfaceRewriters } from '@ax/core/surface-text';
import type { AuthorNames } from './turn-list.js';

/** The longest a turn waits for all the names together. Memory gives them the same time. */
const DEADLINE_MS = 2_000;

/**
 * Ask auth who these people are, each once. See {@link AuthorNames} for what an
 * answer of null, and no answer, mean. Never throws, and never waits past
 * {@link DEADLINE_MS}: a name only labels a skill.
 */
export async function lookUpAuthors(
  bus: HookBus,
  ctx: AgentContext,
  userIds: ReadonlySet<string>,
): Promise<AuthorNames> {
  const names = new Map<string, string | null>();
  if (!bus.hasService('auth:get-user')) return names;
  let fault: unknown;
  const lookups = Promise.all(
    [...userIds].map(async (userId) => {
      try {
        const user = await bus.call<{ userId: string }, { id?: unknown; displayName?: unknown } | null>(
          'auth:get-user',
          ctx,
          { userId },
        );
        if (user === null) names.set(userId, null);
        else if (user.id === userId) {
          const name = cleanName(user.displayName);
          if (name !== '') names.set(userId, name);
        }
      } catch (err) {
        fault ??= err;
      }
    }),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      fault = new PluginError({
        code: 'timeout',
        plugin: '@ax/skills',
        hookName: 'auth:get-user',
        message: 'author lookups passed their deadline',
      });
      resolve();
    }, DEADLINE_MS);
  });
  await Promise.race([lookups, deadline]);
  clearTimeout(timer);
  if (fault !== undefined) ctx.logger.warn('skills_author_lookup_failed', { ...faultLogFields(fault) });
  // A copy, because an answer may still arrive after the deadline.
  return new Map(names);
}

/** People choose their own names, and their agents', so: one line, nothing hidden, and '' when nothing is left. */
export function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return toWellFormedText(replaceSurfaceRewriters(raw)).replace(/\s+/g, ' ').trim();
}
