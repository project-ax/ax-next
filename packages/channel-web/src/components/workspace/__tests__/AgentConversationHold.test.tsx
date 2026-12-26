/**
 * TASK-275 — the `/workspace` composer holds while an approval is open.
 *
 * `AgentConversation` owns its own composer (it is not the `/` `Composer`),
 * so the hold is pinned here separately: while an approval pointed at BY THIS
 * THREAD is still open the field and Send go quiet, the reason copy names
 * why, and a send — click or Enter — goes nowhere with the draft left where
 * it was. Thread-scoped, deliberately: `decisions` is the global queue, so an
 * open row for another agent must not quiet this composer (false-hold test
 * below).
 *
 * The announcer pin matters for the same reason it mattered on `/`: a settled
 * receipt inside its undo window re-renders `Undo · Ns` twice a second off
 * `useDecisionClock`, so the live sentence must live on a node of its own with
 * no counter inside it.
 */
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AgentConversation } from '../AgentConversation';
import type { WorkspaceAgent } from '@/lib/workspace-api';
import { composerAnnouncer } from './composer-announcer';
import { decisionFixture, resolvedFixture } from './decision-fixture';

const quill: WorkspaceAgent = {
  id: 'a-quill',
  name: 'Quill',
  state: 'resting',
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

const HOLD_COPY =
  "We're waiting on your approval above — send is paused until you choose.";
const LIVE_SENTENCE = 'Your agent is waiting for your approval.';

const conversation = (over: Partial<ComponentProps<typeof AgentConversation>>) => (
  <AgentConversation
    agent={quill}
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
  />
);

function renderConversation(over: Partial<ComponentProps<typeof AgentConversation>> = {}) {
  return render(conversation(over));
}

function box() {
  return screen.getByPlaceholderText('Message Quill');
}

function sendButton() {
  return screen.getByRole('button', { name: 'Send' });
}

/**
 * The hold announcer — the one polite `status` node this surface owns.
 *
 * Not simply `getByRole('status')`: since TASK-540 every approval card also
 * mounts its own polite `status` region for what its open branch picks up.
 * That is the CARD's voice, asserted in `consent-announce.test.tsx`; this file
 * is about the composer hold's. The cards render inside the transcript (the
 * package `Thread`, marked `data-thread`), and the composer's announcer renders
 * in the Thread's footer, outside it.
 *
 * The package `Announcer` carries no test id, so the node is found by scoping
 * the statuses instead (`composerAnnouncer`, in `composer-announcer.ts`). This
 * keeps the statuses outside the transcript, insists there is exactly one, so
 * the hold is said once, and checks that it is the composer's announcer.
 */
function holdAnnouncer(): HTMLElement {
  const own = screen.getAllByRole('status').filter((el) => el.closest('[data-thread]') === null);
  expect(own).toHaveLength(1);
  expect(own[0]).toBe(composerAnnouncer());
  return own[0]!;
}

afterEach(() => {
  vi.useRealTimers();
});

/** This thread points at the fixture's open row (`d-marcus`). */
const threadFor = (decisionId: string) => [
  { kind: 'approval', id: `m-${decisionId}`, decisionId } as const,
];

describe('AgentConversation — composer hold while an approval is open', () => {
  it('disables the field and Send and names the reason when an open decision is present', () => {
    renderConversation({
      thread: [...threadFor('d-marcus')],
      decisions: [decisionFixture()],
    });

    expect(box()).toBeDisabled();
    expect(sendButton()).toBeDisabled();
    expect(screen.getByText(HOLD_COPY)).toBeTruthy();
    expect(holdAnnouncer().textContent).toBe(LIVE_SENTENCE);
  });

  it("stays live over another thread's open decision — the queue is global, the hold is not", () => {
    // The open row belongs to a thread this pane is not showing: no pointer
    // in `thread`, so no hold, no copy, no announcement. This is the false
    // hold the review caught — `decisions.some(isOpenDecision)` alone quiets
    // every composer's field over one agent's waiting approval.
    renderConversation({
      thread: [],
      decisions: [decisionFixture({ id: 'd-elsewhere' })],
    });

    expect(box()).not.toBeDisabled();
    expect(sendButton()).not.toBeDisabled();
    expect(screen.queryByText(HOLD_COPY)).toBeNull();
    expect(holdAnnouncer().textContent).toBe('');
  });

  it('stays live with no copy when only settled decisions remain', () => {
    renderConversation({
      decisions: [resolvedFixture('dismissed', { id: 'd-settled' })],
    });

    expect(box()).not.toBeDisabled();
    expect(sendButton()).not.toBeDisabled();
    expect(screen.queryByText(HOLD_COPY)).toBeNull();
    expect(holdAnnouncer().textContent).toBe('');
  });

  it('treats a stale row as still open — it is a question again, not a receipt', () => {
    renderConversation({
      thread: [...threadFor('d-stale')],
      decisions: [decisionFixture({ id: 'd-stale', status: 'stale' })],
    });

    expect(box()).toBeDisabled();
    expect(screen.getByText(HOLD_COPY)).toBeTruthy();
  });

  it('a streaming reply quiets the field without the hold copy', () => {
    const onSend = vi.fn();
    renderConversation({ decisions: [], busy: true, onSend });

    // Quiet, not disabled: read-only and busy keep a keyboard user's focus.
    expect(box()).toHaveAttribute('readonly');
    expect(sendButton()).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(sendButton());
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.queryByText(HOLD_COPY)).toBeNull();
    expect(holdAnnouncer().textContent).toBe('');
  });

  it('sends nothing while held — click or Enter — and keeps the draft', () => {
    const onSend = vi.fn();
    renderConversation({
      thread: [...threadFor('d-marcus')],
      decisions: [decisionFixture()],
      onSend,
    });

    fireEvent.change(box(), { target: { value: 'summarise the roof quote' } });
    fireEvent.click(sendButton());
    expect(onSend).not.toHaveBeenCalled();
    expect(box()).toHaveValue('summarise the roof quote');

    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    // Not cleared, not sent: the words are still there for after the choice.
    expect(box()).toHaveValue('summarise the roof quote');
  });

  it('sends normally once the hold clears', () => {
    const onSend = vi.fn();
    const { rerender } = renderConversation({
      thread: [...threadFor('d-marcus')],
      decisions: [decisionFixture()],
      onSend,
    });

    fireEvent.change(box(), { target: { value: 'summarise the roof quote' } });
    rerender(
      <AgentConversation
        agent={quill}
        thread={[...threadFor('d-marcus')]}
        conversationId="c1"
        decisions={[resolvedFixture('dismissed', { id: 'd-marcus' })]}
        readOnly={false}
        onSend={onSend}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={vi.fn()}
        approvalRead="ok"
        onRetryApprovals={vi.fn()}
        grants={[]}
        onGrantResolved={vi.fn()}
        onGranted={vi.fn(async () => true)}
      />,
    );

    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith('summarise the roof quote');
  });

  it('moves no focus when the hold arrives', () => {
    const { rerender } = renderConversation({ decisions: [] });

    box().focus();
    const before = document.activeElement;
    rerender(
      <AgentConversation
        agent={quill}
        thread={[...threadFor('d-marcus')]}
        conversationId="c1"
        decisions={[decisionFixture()]}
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
      />,
    );

    expect(document.activeElement).toBe(before);
  });
});

describe('AgentConversation — the hold announcer carries no counter', () => {
  it('stays one stable sentence while a settled receipt ticks its undo countdown', () => {
    vi.useFakeTimers();
    const settled = resolvedFixture('dismissed', { id: 'd-settled' });
    renderConversation({
      // This thread points at BOTH rows: the open one holds the composer
      // (so the announcer speaks) while the settled one ticks its undo
      // countdown on screen (so the announcer must not echo it).
      thread: [
        { kind: 'approval', id: 'm-open', decisionId: 'd-open' },
        { kind: 'approval', id: 'm-settled', decisionId: 'd-settled' },
      ],
      decisions: [decisionFixture({ id: 'd-open' }), settled],
    });

    // The ticking counter really is on screen — otherwise this proves nothing.
    expect(screen.getByText(/Undo · \d+s/)).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(1500);
    });

    const announcer = holdAnnouncer();
    expect(announcer.textContent).toBe(LIVE_SENTENCE);
    expect(announcer.textContent).not.toMatch(/\d/);
  });
});

describe('AgentConversation — while the next message would go to another chat', () => {
  const WAITING = 'Opening another chat. Your draft stays here.';

  it('holds Send and says why, but not beside a reply that is on its way', () => {
    const { rerender } = renderConversation({ sendHeld: true });
    fireEvent.change(box(), { target: { value: 'hello' } });
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
    expect(sendButton()).toHaveAccessibleDescription(WAITING);
    expect(composerAnnouncer()).toHaveTextContent(WAITING);
    rerender(conversation({ sendHeld: true, busy: true }));
    expect(screen.queryByText(WAITING)).toBeNull();
    rerender(conversation({}));
    expect(screen.queryByText(WAITING)).toBeNull();
    expect(sendButton()).toBeEnabled();
    expect(box()).toHaveValue('hello');
  });

  it('keeps the words when they were not sent', () => {
    const onSend = vi.fn(() => false);
    renderConversation({ onSend });
    fireEvent.change(box(), { target: { value: 'hello' } });
    fireEvent.click(sendButton());
    expect(onSend).toHaveBeenCalledOnce();
    expect(box()).toHaveValue('hello');
  });
});
