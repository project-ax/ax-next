import { isAttendedTurn, type AgentContext } from '@ax/core';

import { conversationOf } from './conversation.js';
import { isRetractedValue } from './profile.js';
import { hasForgottenTwin, type PriorRow, type TwinCandidate } from './twins.js';

/**
 * Whether the agent asked before it brings back what the person took out of
 * memory. That they want it back is only the agent's own word, and a model that
 * wants to save says so on its first call. So the host goes by what it sees
 * itself. A refused note is
 *
 * - `refused` until the reply is out: the agent hasn't asked yet;
 * - `asked` until the same person's next message;
 * - `answered` while the agent works on that message, and gone with the one after.
 *
 * It can't see whether the reply really asked, nor whether the answer was yes.
 * That stays with the agent, and what comes back is shown with an Undo.
 *
 * Kept in memory only, and so in one process: after a restart the agent asks again.
 */
export interface AskFirst {
  /** A note that says something the person took back was refused. The agent has to ask. */
  refused(ctx: AgentContext, note: Refused): void;
  /** Whether this person was asked about it, and this turn is about the message they sent next. */
  mayComeBack(ctx: AgentContext, note: TwinCandidate): boolean;
  /** `chat:turn-end` of the assistant: the reply is out. */
  replied(ctx: AgentContext): void;
  /** `chat:start`: a person's new message. */
  message(ctx: AgentContext): void;
}

/** `neverTrue` when it was marked never right rather than forgotten. */
type Refused = TwinCandidate & Pick<PriorRow, 'neverTrue'>;

interface Waiting {
  note: Refused;
  state: 'refused' | 'asked' | 'answered';
}

const NOTES_PER_CHAT = 20;
const CHATS = 1000;
/** No store takes a longer one, so there is nothing to keep it for. */
const LONGEST_NOTE = 1024 + 1024 + 8192;

/** One person, in one chat with one agent. None where nobody is there to answer. */
function chatOf(ctx: AgentContext): string | undefined {
  const conversationId = isAttendedTurn(ctx) ? conversationOf(ctx) : undefined;
  return conversationId ? JSON.stringify([ctx.agentId, ctx.userId, conversationId]) : undefined;
}

/**
 * Whether a yes to the `refused` one is a yes to `note`: by the rule that
 * refused it, as if the refused one were the row it was refused for. So "Seattle"
 * and "Seattle, Washington" are one thing, and a value marked never right is
 * only itself.
 */
function isSame(refused: Refused, note: TwinCandidate): boolean {
  const row = { ...refused, until: 'closed' };
  return (
    hasForgottenTwin(note, [row]) ||
    (note.slot !== undefined && isRetractedValue([row], note.about, note.slot, note.value))
  );
}

export function createAskFirst(): AskFirst {
  // The chat where something was refused last is at the end.
  const chats = new Map<string, Waiting[]>();

  const update = (ctx: AgentContext, change: (waiting: Waiting[]) => Waiting[]): void => {
    const chat = chatOf(ctx);
    const waiting = chat === undefined ? undefined : chats.get(chat);
    if (chat === undefined || waiting === undefined) return;
    const left = change(waiting);
    if (left.length > 0) chats.set(chat, left);
    else chats.delete(chat);
  };

  return {
    refused(ctx, note) {
      const chat = chatOf(ctx);
      if (chat === undefined || note.about.length + note.relation.length + note.value.length > LONGEST_NOTE) return;
      const waiting = chats.get(chat) ?? [];
      const same = waiting.filter((one) => isSame(one.note, note));
      // Answered already: it was only called without saying so.
      if (same.some((one) => one.state === 'answered')) return;
      const others = waiting.filter((one) => !same.includes(one));
      chats.delete(chat);
      chats.set(chat, [...others, { note, state: 'refused' as const }].slice(-NOTES_PER_CHAT));
      if (chats.size > CHATS) chats.delete(chats.keys().next().value!);
    },
    mayComeBack(ctx, note) {
      const chat = chatOf(ctx);
      const waiting = chat === undefined ? undefined : chats.get(chat);
      return waiting?.some((one) => one.state === 'answered' && isSame(one.note, note)) === true;
    },
    replied(ctx) {
      update(ctx, (waiting) =>
        waiting.map((one) => (one.state === 'refused' ? { ...one, state: 'asked' as const } : one)),
      );
    },
    // One still `refused` came up while the agent was writing, so this message
    // can't be an answer to it.
    message(ctx) {
      update(ctx, (waiting) =>
        waiting
          .filter((one) => one.state !== 'answered')
          .map((one) => (one.state === 'asked' ? { ...one, state: 'answered' as const } : one)),
      );
    },
  };
}
