/**
 * TASK-1203 — a team agent's chat says, under the composer, that its memory is
 * shared with anyone who talks to it. The line belongs to the composer: it is tied to the
 * field with `aria-describedby`, and it goes where the composer goes (a
 * read-only Slack thread has neither).
 */
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AgentConversation } from '../AgentConversation';
import { memorySharedWith } from '../memory-copy';
import type { WorkspaceAgent } from '@/lib/workspace-api';
import { rowItemsThatWontShrink } from '@/test-utils/flex-shrink';

const fern: WorkspaceAgent = {
  id: 'a-fern',
  name: 'Fern',
  state: 'resting',
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

function renderConversation(over: Partial<ComponentProps<typeof AgentConversation>> = {}) {
  return render(
    <AgentConversation
      agent={fern}
      thread={[]}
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
      {...over}
    />,
  );
}

describe('memorySharedWith', () => {
  it('says anyone who talks to the agent can hear its memory back, and names no team (TASK-1209)', () => {
    expect(memorySharedWith('Fern')).toBe("Fern's memory is shared with anyone who talks to Fern.");
  });
});

describe('AgentConversation — the composer note (TASK-1203)', () => {
  it("a team agent's chat says its memory is shared with anyone who talks to it, under the composer, and the field is described by it", () => {
    renderConversation({ composerNote: memorySharedWith('Fern') });
    const line = screen.getByText("Fern's memory is shared with anyone who talks to Fern.");
    expect(line.id).not.toBe('');
    expect(screen.getByPlaceholderText('Message Fern').getAttribute('aria-describedby')).toBe(line.id);
    // It describes the field; it doesn't announce. A live role would read it out on every open of a team agent's chat.
    expect(line.getAttribute('role')).toBeNull();
    expect(line.hasAttribute('aria-live')).toBe(false);
  });

  it('wraps a long agent name instead of pushing the page sideways', () => {
    // An agent's name is its owner's to choose, up to 128 characters, and it can be one unbroken run. A note that can't
    // break it holds the footer at the run's full width, and on a phone the page scrolls sideways.
    const name = 'F'.repeat(120);
    renderConversation({ agent: { ...fern, name }, composerNote: memorySharedWith(name) });
    const line = screen.getByText(memorySharedWith(name));
    const conversation = document.querySelector('[data-thread]')?.parentElement;
    if (!conversation) throw new Error('no conversation around the transcript');
    // jsdom lays nothing out, so this pins what the wrap depends on. Something breaks a long token: the note, or a box
    // around it in the footer, since the break is inherited. And no flex row between the note and the conversation
    // holds it at the token's full width (`rowItemsThatWontShrink` says why).
    const breaker = line.closest('.ax-break-words, .ax-break-anywhere');
    expect(breaker, 'nothing around the note breaks a long token').not.toBeNull();
    expect(conversation.contains(breaker)).toBe(true);
    expect(rowItemsThatWontShrink(line, conversation)).toEqual([]);
  });

  it("a personal agent's chat has no such line", () => {
    renderConversation();
    expect(screen.queryByText(/memory is shared/)).toBeNull();
    expect(screen.getByPlaceholderText('Message Fern').getAttribute('aria-describedby')).toBeNull();
  });

  it('a read-only Slack conversation has no line', () => {
    renderConversation({
      readOnly: true,
      readOnlyNote: 'Reply in Slack.',
      composerNote: memorySharedWith('Fern'),
    });
    expect(screen.queryByText(/memory is shared/)).toBeNull();
  });
});
