import { COULD_NOT_CHECK, faultLogFields, reject, type AgentContext, type HookBus, type ToolCall } from '@ax/core';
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

/** How the routine id of an agent's copy of a workspace default starts. Any other routine's is an `opaqueId`. */
export const DEFAULT_COPY_PREFIX = 'default:';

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
 * runs never count. In doubt it says yes, because an extra pass is better than a
 * missed one: to anything we can't read, and to something the agent added to a
 * conversation of theirs by itself, since the list doesn't say who spoke last.
 *
 * It still misses two things, until they write again: what they said in a
 * conversation they have deleted since, and a turn that failed in an old one,
 * which doesn't move its last activity.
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

/**
 * The tools a look-back may use: what it reads from, and what it writes a draft
 * and suggests it with. Named as both runners report them; `ToolSearch` only
 * finds the others, and `memory_use`, which `memory_recall` asks for, only notes
 * which memories an answer rests on (in a routine's run it notes nothing). No shell, no connectors, and nothing that waits for a yes: the
 * person isn't there, and a question from a run they don't know of would be news
 * to them. The prompt says so as well, but a prompt is only words.
 */
const LOOK_BACK_TOOLS: ReadonlySet<string> = new Set(['memory_recall', 'memory_use', 'Skill', 'skill_propose', 'ToolSearch', 'Read', 'Glob', 'Grep']);
const WRITES: ReadonlySet<string> = new Set(['Write', 'Edit']);
const ONLY_LOOKING_BACK =
  'A look back can only search your memory, open your skills, write a draft in `.skill-draft` and suggest it. Go on without this.';
const CANT_TELL = 'We couldn’t check just now whether this run may use that. Try again.';

function usableInLookBack(call: ToolCall): boolean {
  if (!WRITES.has(call.name)) return LOOK_BACK_TOOLS.has(call.name);
  const file = (call.input as { file_path?: unknown } | null)?.file_path;
  if (typeof file !== 'string') return false;
  const folders = file.split('/').slice(0, -1);
  return folders.includes('.skill-draft') && !folders.includes('..');
}

const sessionsOf = (agentId: string): string => `routine-${agentId}-`;

/** The session a run opens. The host makes the id and keeps it, and a runner can't choose another. */
export function runSessionId(row: Pick<StoredRoutine, 'agentId' | 'routineId'>, reqId: string): string {
  return `${sessionsOf(row.agentId)}${row.routineId}-${reqId}`;
}

/**
 * Whether this turn is a run of a copy of some workspace default, the only thing a
 * look-back can be. Its context alone says so. A person's chat, Slack, a task and
 * a routine somebody wrote stop here, so nothing that goes wrong in the lookup
 * below can reach them. A restart of its services gives a session another id, but a
 * look-back can't ask for one.
 */
function maybeLookBack(ctx: AgentContext): boolean {
  return ctx.source === 'routine' && ctx.sessionId.startsWith(sessionsOf(ctx.agentId) + DEFAULT_COPY_PREFIX);
}

/**
 * Refuses a look-back's other tool calls, before anybody could be asked about one
 * (this comes before the plugin's own routine tools, and before `@ax/decisions`).
 * A run is one from when it was accepted until it ends (`DispatchesRow.look_back`).
 * When we can't tell, the answer is no as well, with words to try again on.
 */
export function limitLookBack({ bus, store, plugin }: {
  bus: Pick<HookBus, 'subscribe'>; store: Pick<RoutinesStore, 'isLookBackRun'>; plugin: string;
}): void {
  bus.subscribe<ToolCall>('tool:pre-call', plugin, async (ctx, call) => {
    if (!maybeLookBack(ctx) || usableInLookBack(call)) return undefined;
    let lookBack: boolean | null = null;
    try {
      if (ctx.conversationId !== undefined) lookBack = await store.isLookBackRun({ agentId: ctx.agentId, conversationId: ctx.conversationId });
    } catch (err) {
      try {
        ctx.logger.warn('routines_look_back_limit_failed', { agentId: ctx.agentId, ...faultLogFields(err) });
      } catch {
        // The bus lets a call through when a subscriber throws. Losing a log line must never cost us the no.
      }
    }
    if (lookBack === false) return undefined;
    return reject(lookBack === null
      ? { source: plugin, reason: CANT_TELL, code: COULD_NOT_CHECK }
      : { source: plugin, reason: ONLY_LOOKING_BACK });
  }, { priority: -200 });
}
