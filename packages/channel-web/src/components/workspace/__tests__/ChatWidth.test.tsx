import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AgentConversation } from '../AgentConversation';
import { HomeComposer } from '../HomeComposer';
import { CHAT_CONTENT_CLASS } from '@/lib/chat-layout';
import type { ThreadMessage, WorkspaceAgent } from '@/lib/workspace-api';

/**
 * One chat width. The transcript column, the chat's composer and Today's composer all take `CHAT_CONTENT_CLASS`, so a
 * message and the box under it line up and the width changes in one place. jsdom has no layout, so the pin is the class
 * list: the box must carry every class of the shared string, not a copy of its numbers.
 */
const quill: WorkspaceAgent = {
  id: 'a-quill',
  name: 'Quill',
  state: 'resting',
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

const turn: ThreadMessage = { kind: 'user', id: 'u1', text: 'hello' };

const chatClasses = CHAT_CONTENT_CLASS.split(/\s+/).filter(Boolean);

/** The nearest ancestor (or the element itself) that carries the whole shared width class, or null. */
function chatWidthBox(el: HTMLElement): HTMLElement | null {
  for (let node: HTMLElement | null = el; node !== null; node = node.parentElement) {
    if (chatClasses.every((c) => node!.classList.contains(c))) return node;
  }
  return null;
}

function conversation() {
  return (
    <AgentConversation
      agent={quill}
      thread={[turn]}
      conversationId="c1"
      decisions={[]}
      readOnly={false}
      onSend={vi.fn()}
      onApprove={vi.fn()}
      onDismiss={vi.fn()}
      onUndo={vi.fn()}
      approvalRead="ok"
      onRetryApprovals={vi.fn()}
      grants={[]}
      onGrantResolved={vi.fn()}
      onGranted={vi.fn(async () => true)}
    />
  );
}

describe('the shared chat width', () => {
  it('is on the chat composer wrapper and on the transcript column', () => {
    render(conversation());
    const composer = chatWidthBox(screen.getByRole('group', { name: 'Message Quill' }));
    expect(composer, 'the chat composer sits in a CHAT_CONTENT_CLASS box').not.toBeNull();
    const column = chatWidthBox(screen.getByTestId('workspace-user-message'));
    expect(column, 'the transcript column is a CHAT_CONTENT_CLASS box').not.toBeNull();
    // Two boxes, one string: not the same element (the composer is under the thread, not in it).
    expect(column).not.toBe(composer);
    expect(screen.getByRole('region', { name: 'Conversation with Quill' }).contains(column)).toBe(true);
    expect(screen.getByRole('region', { name: 'Conversation with Quill' }).contains(composer)).toBe(false);
  });

  it("is on Today's composer wrapper", () => {
    render(<HomeComposer agents={[quill]} onSend={vi.fn()} />);
    expect(chatWidthBox(screen.getByRole('group', { name: 'Message Quill' }))).not.toBeNull();
  });
});
