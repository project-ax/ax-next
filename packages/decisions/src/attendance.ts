/**
 * Attendance: is anyone actually going to answer this?
 *
 * It decides which side runs an approved call. `attended` means the agent is
 * still warm and re-issues its own call; `unattended` means the turn ended and
 * the host replays the recorded one (AW-5). Getting it wrong in one direction
 * is recoverable and in the other is not, which is what shapes this file.
 *
 * WHY THE CONVERSATION. AW-4 derived attendance from
 * `ctx.source === 'routine'`, which answers "was this a scheduled fire".
 * That is a different question. Whether anyone will answer is a property of
 * the CHANNEL that opened the conversation, and `origin` is that channel. So
 * a routine that fires into a web thread is attended: someone IS watching
 * that thread.
 *
 * WHICH CHANNELS ARE ATTENDED. The chats a person answers in: `web` (the card
 * in the thread) and `slack` (Allow and Deny buttons in the thread, which only
 * the turn's own person can answer, TASK-1095). A Slack thread is attended
 * for the same reason a web one is, and an approval there is handled the same
 * way. While the conversation's session is warm, the agent is told and
 * re-issues its own call. Once that session is gone, the host replays the call
 * where it can make it, but never a connector call: that parks for the
 * agent's next identical call (review F1, `hostExecutorFor` in
 * host-executor.ts). That park is a web chat's too, and it is intended: the
 * host making the call would leave the agent to ask again, and a yes to that
 * second card would send it twice.
 * `routine` is unattended, and so is any value this build doesn't know.
 *
 * WHY ONE KIND OF TURN OVERRIDES IT. A Slack channel plugin adds more than a
 * channel. It also adds a kind of turn: `ctx.source === 'external'`, a person
 * with no access to the agent (TASK-1091). They can't approve anything (Slack
 * shows them no buttons), so the hold waits in Today for the turn's user, and
 * the host replays the call once that user says yes. That is a fact about the
 * TURN. One thread can mix the owner's turns with external ones, and no
 * `origin` can say which is which. So an external turn is `unattended` in
 * every conversation, a Slack one included. The check is `isOutsiderTurn(ctx)`
 * (`'external'`, or a source this build doesn't know) and deliberately not
 * `!isAttendedTurn(ctx)`, which would quietly move routine attendance off the
 * channel. It runs before the channel is read, and it only ever moves a turn
 * toward `unattended`, the safe direction below.
 *
 * WHY IT FAILS TO `unattended`. The two mistakes are not symmetric:
 *
 *   - unattended misread as attended: the host never replays, and the decision
 *     waits for a warm agent that is already gone. Nothing runs, ever, and
 *     nothing says so.
 *   - attended misread as unattended: the host replays the recorded call
 *     itself. The call still happens, exactly as the person approved it — the
 *     agent just does not get to narrate it.
 *
 * So every unknown answer — no conversation, a conversation nobody can read, a
 * conversations store that is not even loaded — is `unattended`.
 */
import { isOutsiderTurn, type AgentContext, type HookBus } from '@ax/core';
import { PLUGIN_NAME } from './pre-call.js';
import type { Attendance } from './types.js';

/**
 * The hook this reads. Named once: it appears in the manifest's
 * `optionalCalls`, in the `hasService` guard, and in the call itself, and
 * three copies of a hook name is how they stop agreeing.
 */
export const CONVERSATION_METADATA_HOOK = 'conversations:get-metadata';

/**
 * The fields we need off the conversation. A structural mirror of
 * `@ax/conversations`' `GetMetadataOutput` rather than an import (invariant 2)
 * — and deliberately only the two fields, so this file cannot start depending
 * on the rest of that projection.
 */
interface ConversationChannel {
  origin?: unknown;
  activeSessionId?: unknown;
}

export interface ConversationLookup {
  origin: 'web' | 'routine' | 'slack';
  activeSessionId: string | null;
}

/**
 * Read the conversation's channel + live session in ONE indexed row read.
 *
 * `conversations:get-metadata` and not `conversations:get`: the latter projects
 * the whole display-event log and reconstructs attachment blocks on its way to
 * the same two fields, and this read rides the `tool:pre-call` 10-second
 * ceiling. A gate that gets slower as a conversation gets longer is a gate that
 * eventually denies.
 *
 * Returns `null` for every "we do not know" — an absent store, an unreadable
 * row, a thrown call. The caller turns that into `unattended`.
 */
export async function conversationChannel(
  bus: HookBus,
  ctx: AgentContext,
  conversationId: string,
): Promise<ConversationLookup | null> {
  if (conversationId.length === 0) return null;
  if (!bus.hasService(CONVERSATION_METADATA_HOOK)) return null;
  try {
    const md = await bus.call<
      { conversationId: string; userId: string },
      ConversationChannel
    >(CONVERSATION_METADATA_HOOK, ctx, { conversationId, userId: ctx.userId });
    return {
      // Narrowed, not cast. An older producer that predates the field sends
      // nothing, and `'web'` — attended — would be the WRONG default for a
      // value we were not told: see the asymmetry at the top of this file. A
      // channel this build doesn't know reads as `'routine'` for the same
      // reason.
      origin:
        md.origin === 'routine' || md.origin === 'web' || md.origin === 'slack'
          ? md.origin
          : 'routine',
      activeSessionId:
        typeof md.activeSessionId === 'string' && md.activeSessionId.length > 0
          ? md.activeSessionId
          : null,
    };
  } catch (err) {
    // `not-found` (a conversation that was deleted, or one belonging to
    // somebody else) lands here alongside a genuine failure, and both mean the
    // same thing: we cannot say anyone is watching.
    ctx.logger.warn('decision_conversation_lookup_failed', {
      plugin: PLUGIN_NAME,
      conversationId,
      err: err instanceof Error ? err : new Error(String(err)),
    });
    return null;
  }
}

/** Whether a session's agent is there to read its inbox. Named once, like {@link CONVERSATION_METADATA_HOOK}. */
export const IS_LISTENING_HOOK = 'agent:is-listening';

/**
 * The session that will read an answer to a call held in this conversation, or
 * null when nobody will.
 *
 * The conversation's row alone can't say. It names its session until that ends
 * in the open, and a host restart loses its sandboxes without a word: the row
 * then names one that is gone, an answer queued there is read by nobody, and
 * the page waits for the reply forever. So we ask the one that runs them. When
 * it can't say, the session counts as gone, the safe direction above. Without
 * one (`@ax/chat-orchestrator` isn't loaded) the row is all there is.
 *
 * Asked with `hasService` and not declared in the manifest: nothing here needs
 * it at boot, and a declared edge to the orchestrator closes a cycle as soon as
 * something it reaches calls us (TASK-759, `@ax/usage-limits`).
 */
export async function listeningSession(
  bus: HookBus,
  ctx: AgentContext,
  conversationId: string,
): Promise<string | null> {
  const sessionId = (await conversationChannel(bus, ctx, conversationId))?.activeSessionId ?? null;
  if (sessionId === null || !bus.hasService(IS_LISTENING_HOOK)) return sessionId;
  try {
    const { listening } = await bus.call<{ sessionId: string }, { listening: boolean }>(
      IS_LISTENING_HOOK,
      ctx,
      { sessionId },
    );
    return listening === true ? sessionId : null;
  } catch (err) {
    ctx.logger.warn('decision_listening_lookup_failed', {
      plugin: PLUGIN_NAME,
      conversationId,
      err: err instanceof Error ? err : new Error(String(err)),
    });
    return null;
  }
}

/**
 * An external turn (or one whose source this build doesn't know) →
 * unattended, whatever the channel, and checked first. Otherwise the channel
 * decides: `web` or `slack` → attended, `routine` → unattended, everything
 * else → unattended.
 */
export async function attendanceFor(
  bus: HookBus,
  ctx: AgentContext,
  conversationId: string,
): Promise<Attendance> {
  if (isOutsiderTurn(ctx)) return 'unattended';
  const channel = await conversationChannel(bus, ctx, conversationId);
  if (channel === null) return 'unattended';
  return channel.origin === 'web' || channel.origin === 'slack' ? 'attended' : 'unattended';
}

/** Bind the bus once so the pre-call subscriber keeps its one-argument seam. */
export function createAttendanceResolver(
  bus: HookBus,
): (ctx: AgentContext) => Promise<Attendance> {
  return async (ctx) => attendanceFor(bus, ctx, ctx.conversationId ?? '');
}
