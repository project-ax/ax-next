import { faultLogFields, type AgentContext, type HookBus } from '@ax/core';
import { SKILL_REFLECTION_ROUTINE_NAME } from './reflection-prompt.js';
import type { RoutinesStore } from './store.js';
import type { StoredRoutine } from './types.js';

// ---------------------------------------------------------------------------
// The weekly look-back's own rules. It is a default routine like the
// heartbeat, but what it finds goes to one person as a suggestion, so it runs
// only for an agent nobody but its owner can use: anybody else's words would
// be in that agent's memory too. We ask each time it is due, not when the
// routine is seeded, because sharing changes in between.
// ---------------------------------------------------------------------------

/** An agent as `agents:list-personal-owners` answers it. */
export interface PersonalAgent {
  agentId: string;
  ownerUserId: string;
  /** Missing means nobody could say, and counts as `true`. */
  usedByOthers?: boolean;
}

/** Every personal agent, with who may use it as it is right now. */
export async function personalAgents(bus: Pick<HookBus, 'callJoined'>, ctx: AgentContext): Promise<PersonalAgent[]> {
  return (await bus.callJoined<Record<string, never>, { agents: PersonalAgent[] }>('agents:list-personal-owners', ctx, {})).agents;
}

/** The seeded look-back, whatever an admin has made of its words. Never a routine of the same name somebody wrote. */
export function isLookBack(row: Pick<StoredRoutine, 'definitionId' | 'name'>): boolean {
  return row.definitionId !== null && row.name === SKILL_REFLECTION_ROUTINE_NAME;
}

/** What "Right now" says while one runs. The routine's own name is a word for us. */
export const LOOK_BACK_LABEL = 'Looking back at recent work';

/** The agents a look-back may start for. */
export function onlyTheirs(agents: readonly PersonalAgent[]): string[] {
  return agents.filter(agent => agent.usedByOthers === false).map(agent => agent.agentId);
}

/**
 * Whether this person has said anything to this agent since its last completed
 * look-back. `false` saves a whole run: no sandbox starts, and nothing is
 * recorded, so the next one still counts from the same date.
 *
 * A turn in a conversation of theirs counts, in a chat or in Slack, and so does
 * an answer they gave to a task. `conversations:list` leaves out hidden
 * conversations, and every routine's are hidden (`fire.ts`), so an agent's own
 * runs never count. It can't say who had the last word in a conversation, so
 * something the agent added there by itself counts as well: an extra pass, never
 * a missed one. For the same reason anything we can't read is a yes.
 *
 * What it can't see: a conversation the person has deleted since. If that was
 * all there was, the pass waits until they write again.
 */
export async function anythingNew(
  deps: { bus: Pick<HookBus, 'hasService' | 'callJoined'>; store: Pick<RoutinesStore, 'lastCompletedRun' | 'repliedSince'>; ctx: AgentContext },
  row: Pick<StoredRoutine, 'agentId' | 'routineId' | 'ownerUserId'>,
): Promise<boolean> {
  if (!deps.bus.hasService('conversations:list')) return true;
  try {
    const { agentId, routineId, ownerUserId: userId } = row;
    const since = await deps.store.lastCompletedRun({ agentId, routineId, actorUserId: userId });
    if (await deps.store.repliedSince({ agentId, authorUserId: userId, since })) return true;
    const conversations = await deps.bus.callJoined<
      { userId: string; agentId: string }, Array<{ createdAt: string; lastActivityAt: string | null }>
    >('conversations:list', deps.ctx, { userId, agentId });
    // Written so that a date that doesn't parse counts as new.
    const quiet = (when: string | null) => when === null || (since !== null && Date.parse(when) < since.getTime());
    return conversations.some(c => !quiet(c.createdAt) || !quiet(c.lastActivityAt));
  } catch (err) {
    deps.ctx.logger.warn('routines_look_back_check_failed', { agentId: row.agentId, ...faultLogFields(err) });
    return true;
  }
}
