import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AgentConversation } from '../AgentConversation';
import { HomeComposer } from '../HomeComposer';
import { TodayView } from '../TodayView';
import type { ThreadMessage, WorkspaceAgent } from '@/lib/workspace-api';

/**
 * One chat width. A message and the box under it line up, and the width changes in one place. jsdom has no layout, so
 * the pin is the class list: a box must carry every class of the shared column, not a copy of its numbers.
 *
 * S7-4: the chat's transcript and its composer sit in the package `Thread`'s column (the composer is its footer), so the
 * shared column is the package's, pinned below as the classes its own `thread.test.tsx` pins on both boxes ("scrolls, in
 * a column as wide as the chat", "renders the footer after the region, inside the column"). Today's composer sits in its
 * `WorkspacePage`'s footer, which is the same `wide` column.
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

/** The package Thread's column: the transcript's box and its footer's both carry these. */
const THREAD_COLUMN = ['ax-mx-auto', 'ax-w-full', 'ax-max-w-wide', 'ax-px-xl'];

/** The nearest ancestor (or the element itself) that carries every one of `classes`, or null. */
function widthBox(el: HTMLElement, classes: readonly string[]): HTMLElement | null {
  for (let node: HTMLElement | null = el; node !== null; node = node.parentElement) {
    if (classes.every((c) => node!.classList.contains(c))) return node;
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
    const composer = widthBox(screen.getByRole('group', { name: 'Message Quill' }), THREAD_COLUMN);
    expect(composer, 'the chat composer sits in the Thread column').not.toBeNull();
    const column = widthBox(screen.getByTestId('workspace-user-message'), THREAD_COLUMN);
    expect(column, 'the transcript column is the Thread column').not.toBeNull();
    // Two boxes, one string: not the same element (the composer is under the thread, not in it).
    expect(column).not.toBe(composer);
    expect(screen.getByRole('region', { name: 'Conversation with Quill' }).contains(column)).toBe(true);
    expect(screen.getByRole('region', { name: 'Conversation with Quill' }).contains(composer)).toBe(false);
  });

  it('pads the composer once: no box between it and the column brings side padding or a width of its own', () => {
    // The composer's slot used to carry the shared width string itself; inside the Thread column that would pad it twice.
    render(conversation());
    const group = screen.getByRole('group', { name: 'Message Quill' });
    const column = widthBox(group, THREAD_COLUMN)!;
    for (let node = group.parentElement; node !== null && node !== column; node = node.parentElement) {
      for (const c of THREAD_COLUMN) expect(node.classList.contains(c), `${c} on ${node.outerHTML.slice(0, 80)}`).toBe(false);
    }
  });

  it("sits in Today's page footer column, the same width token as the Thread column", () => {
    render(
      <TodayView
        decisions={[]}
        grants={[]}
        onGrantResolved={vi.fn()}
        onGranted={vi.fn(async () => true)}
        agents={[quill]}
        filter="needs"
        expandedId={null}
        onExpand={vi.fn()}
        onOpenAgent={vi.fn()}
        onNavigate={vi.fn()}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={vi.fn()}
        tasks={[]}
        tasksError={null}
        tasksRefreshing={false}
        tasksChecking={false}
        unavailableTaskAgents={[]}
        onRetryTasks={vi.fn()}
        onReplied={vi.fn()}
        onPollTasks={vi.fn()}
        date="Friday, August 21"
        filterControl={null}
        composer={<HomeComposer agents={[quill]} onSend={vi.fn()} />}
      />,
    );
    const group = screen.getByRole('group', { name: 'Message Quill' });
    const column = widthBox(group, ['ax-max-w-wide']);
    expect(column, "Today's composer sits in the page's wide column").not.toBeNull();
    // The footer column, not the body's: the composer is pinned below the queue.
    expect(column!.contains(screen.getByRole('group', { name: 'Your queue' }))).toBe(false);
    // Padded once: nothing between the composer and that column brings a width or side padding of its own.
    for (let node = group.parentElement; node !== null && node !== column; node = node.parentElement) {
      expect(node.className, node.outerHTML.slice(0, 80)).not.toMatch(/(^|\s)(ax-)?(max-w-|px-)/);
    }
  });
});
