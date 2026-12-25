/**
 * What was typed in a chat's composer and not sent yet, by agent and chat (TASK-393).
 *
 * WHY THIS EXISTS. `AgentView` is `key`ed by `agentId` (TASK-393, fixing a
 * stale-send-continuation bug), so switching agents remounts the whole chat
 * pane, the composer included. Without this module an unsent draft would vanish
 * the moment you looked at another agent.
 *
 * WHY BY CHAT. One composer is on screen for every chat of an agent, and the
 * page can change the chat under it. Words typed for one chat must not turn up,
 * ready to send, in another. `null` is the empty new chat: it has no id until
 * its first message is sent, and that empties its draft.
 *
 * WHY A SEPARATE MODULE AND NOT LIFTED INTO `WorkspaceShell`. The shell owns
 * the route and the agents that hang off it (invariant 4 — one source of
 * truth per concept); it has no business also owning what somebody typed and
 * has not sent.
 *
 * WHY PLAIN, NOT A `useSyncExternalStore` STORE LIKE ITS SIBLINGS. The composer
 * reads its draft as it draws and draws again for its own keystrokes. The one
 * other writer, "Teach a skill", opens the chat it wrote in, which draws it too.
 *
 * LIFETIME. A draft is written as the person types and cleared the moment it is
 * sent. It is NOT cleared because the composer goes away: that is the whole
 * point of keeping it here.
 */

const drafts = new Map<string, string>();

const keyOf = (agentId: string, conversationId: string | null) => JSON.stringify([agentId, conversationId]);

/** What was typed in this chat so far. `''` if nothing was, or ever was. */
export function getDraft(agentId: string, conversationId: string | null): string {
  return drafts.get(keyOf(agentId, conversationId)) ?? '';
}

/** Record the draft as the person types it. An empty one is forgotten. */
export function setDraft(agentId: string, conversationId: string | null, value: string): void {
  if (value === '') drafts.delete(keyOf(agentId, conversationId));
  else drafts.set(keyOf(agentId, conversationId), value);
}

/**
 * A chat that is gone leaves its draft to the one shown instead. Under what is there already, so neither is lost, and
 * whoever wrote it sees it before it goes anywhere.
 */
export function moveDraft(agentId: string, from: string | null, to: string | null): void {
  const moved = getDraft(agentId, from);
  if (from === to || moved === '') return;
  setDraft(agentId, from, '');
  addToDraft(agentId, to, moved);
}

/** Puts words back in a chat's composer, under what is typed there by now. */
export function addToDraft(agentId: string, conversationId: string | null, words: string): void {
  const there = getDraft(agentId, conversationId);
  setDraft(agentId, conversationId, there.trim() === '' ? words : `${there}\n\n${words}`);
}

/** Test seam — reset between tests. */
export function resetDraftsForTest(): void {
  drafts.clear();
}
