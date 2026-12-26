import { faultLogFields, PluginError, toWellFormedText, type AgentContext, type HookBus } from '@ax/core';
import { replaceSurfaceRewriters } from '@ax/core/surface-text';
import type { AuthorNames } from './turn-list.js';

/** The longest a turn waits for all the names together. Memory gives them the same time. */
const DEADLINE_MS = 2_000;
/** How many people's names are kept. Far more than a company has authors, and still small. */
const KEPT_MAX = 1_000;

/**
 * Asks auth who these people are, each once. See {@link AuthorNames} for what an
 * answer of null, and no answer, mean. Never throws, and never waits past
 * {@link DEADLINE_MS}: a name only labels a skill.
 */
export type LookUpAuthors = (ctx: AgentContext, userIds: ReadonlySet<string>) => Promise<AuthorNames>;

/**
 * It keeps the last name of each person, for when auth fails or is late. A name is
 * part of the title an agent is told, and another title means another sandbox. So
 * without this, one failed look-up would cost everybody with that skill two: one for
 * `(company)`, and one for the name when it is back.
 *
 * That somebody is gone is never kept. Others decide things by that, so it has to be
 * what auth says now.
 */
export function createAuthorLookup(bus: HookBus): LookUpAuthors {
  /** Whoever we heard about longest ago is first. Somebody without a name, or gone, has '' here. */
  const known = new Map<string, { name: string; asked: number }>();
  let lookUps = 0;

  /** An answer can take so long that a newer look-up's was here first. `asked` is the look-up's number. */
  function heard(userId: string, name: string | null, asked: number): void {
    if ((known.get(userId)?.asked ?? 0) > asked) return;
    known.delete(userId);
    known.set(userId, { name: name ?? '', asked });
    if (known.size > KEPT_MAX) known.delete(known.keys().next().value!);
  }

  return async function lookUpAuthors(ctx, userIds) {
    const answers = new Map<string, string | null>();
    if (!bus.hasService('auth:get-user')) return answers;
    const asked = ++lookUps;
    let fault: unknown;
    const lookups = Promise.all(
      [...userIds].map(async (userId) => {
        try {
          const user = await bus.call<{ userId: string }, { id?: unknown; displayName?: unknown } | null>(
            'auth:get-user',
            ctx,
            { userId },
          );
          if (user !== null && user.id !== userId) return;
          const name = user === null ? null : cleanName(user.displayName);
          answers.set(userId, name);
          heard(userId, name, asked);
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

    // Its own map, because an answer may still arrive after the deadline.
    const names = new Map<string, string | null>();
    for (const userId of userIds) {
      const name = answers.has(userId) ? answers.get(userId) : known.get(userId)?.name;
      if (name !== undefined && name !== '') names.set(userId, name);
    }
    return names;
  };
}

/**
 * People choose their own names, and their agents', and nobody approves one before
 * other people's agents read it. So: one line, nothing hidden, no `<` or `>` that
 * could end the block of a prompt it stands in, and '' when nothing is left.
 */
export function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return toWellFormedText(replaceSurfaceRewriters(raw)).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
}
