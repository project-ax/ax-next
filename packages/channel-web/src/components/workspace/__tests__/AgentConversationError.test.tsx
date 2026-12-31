/**
 * The replayed turn-failure row (TASK-498).
 *
 * WHAT THIS IS THE OTHER HALF OF. Fault A (#137/#138) made a dying turn
 * visible while it was dying — an SSE error frame, and an alert over the
 * composer. Nothing made it visible AFTERWARDS. `chat:turn-error` has been
 * persisted as a display event since TASK-66 and projected onto
 * `conversations:get`'s `displayEvents` ever since, and on the day this card
 * was built a repo-wide grep found no reader for that field anywhere. So the
 * TASK-357 walk saw a refresh leave the person's message sitting alone: no
 * reply, no failure, nothing to say the turn had ever been tried.
 *
 * WHAT IS ASSERTABLE HERE AND WHAT IS NOT. jsdom has no CSS and no layout, so
 * every claim about width, colour or contrast is vacuous by construction and
 * none is made. What is real is the ACCESSIBILITY TREE and the rendered text:
 * the row carries `role="alert"`, and it says the authored sentence for its
 * reason code rather than the code.
 *
 * The fold row's words are pinned here too (S7b-4): it's the other transcript
 * row that moves onto package parts with this one.
 */
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { AgentConversation } from '../AgentConversation';
import type { ThreadMessage, WorkspaceAgent } from '@/lib/workspace-api';
import { DEFAULT_TURN_ERROR, ERROR_LABELS, askOwnerInstead, turnErrorText } from '@/lib/turn-error-labels';

const quill: WorkspaceAgent = {
  id: 'a1',
  name: 'Quill',
  state: 'resting',
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

function renderThread(
  thread: ThreadMessage[],
  agent: ComponentProps<typeof AgentConversation>['agent'] = quill,
): ReturnType<typeof render> {
  const props: ComponentProps<typeof AgentConversation> = {
    agent,
    thread,
    conversationId: 'c1',
    decisions: [],
    readOnly: false,
    onSend: vi.fn(),
    onApprove: vi.fn(),
    onDismiss: vi.fn(),
    onUndo: vi.fn(),
    approvalRead: 'ok',
    onRetryApprovals: vi.fn(),
    grants: [],
    onGrantResolved: vi.fn(),
    onGranted: vi.fn(async () => true),
  };
  return render(<AgentConversation {...props} />);
}

const errorRow = (
  over: Partial<Extract<ThreadMessage, { kind: 'error' }>> = {},
): ThreadMessage =>
  ({
    kind: 'error',
    id: 'turn-error:req-dead',
    reason: 'chat-run-timeout',
    at: '2026-09-20T16:12:00.000Z',
    ...over,
  }) as ThreadMessage;

const ask: ThreadMessage = {
  kind: 'user',
  id: 't1',
  text: 'summarise my inbox',
};

describe('a replayed turn failure', () => {
  it('announces itself — the person is not left with their message alone', () => {
    /*
      THE REGRESSION, in one assertion. Before this card the thread had no
      `error` variant at all, so this row could not exist and a reloaded
      failure rendered as nothing whatsoever.
    */
    renderThread([ask, errorRow()]);
    expect(screen.getByRole('alert')).toHaveTextContent(
      ERROR_LABELS['chat-run-timeout']!,
    );
  });

  // A screen reader hears who speaks before each turn. This sentence is ours: "Quill said: Something went wrong" is untrue.
  it('is not said to be the agent speaking, and neither is a reply still on its way', () => {
    const { unmount } = renderThread([ask, errorRow()]);
    expect(screen.getByText('You said:')).toBeInTheDocument();
    const thread = () => screen.getByRole('region', { name: 'Conversation with Quill' });
    expect(within(thread()).getByRole('alert')).toBeInTheDocument();
    expect(thread().textContent).not.toContain('Quill said:');
    unmount();
    const waiting = renderThread([ask, { kind: 'status', id: 's1', text: 'Thinking…' }]);
    expect(within(thread()).getByText('Thinking…')).toBeInTheDocument();
    expect(thread().textContent).not.toContain('Quill said:');
    waiting.unmount();
    // A reply that is the agent's own says so, once, with a failure after it.
    renderThread([ask, { kind: 'agent', id: 't2', text: 'Nothing urgent today.', at: '2026-09-20T16:10:00.000Z' }, errorRow()]);
    expect(within(thread()).getByText('Nothing urgent today.')).toBeInTheDocument();
    expect(thread().textContent!.split('Quill said:')).toHaveLength(2);
  });

  it('says the sentence, never the reason code', () => {
    // `chat-run-timeout` is host vocabulary. A reader meeting it on screen is
    // the defect TASK-296 spent a card removing from this surface.
    renderThread([errorRow()]);
    const alert = screen.getByRole('alert');
    expect(alert.textContent ?? '').not.toContain('chat-run-timeout');
  });

  it('falls back to the generic sentence for a code it does not know', () => {
    // Forward-compat with a newer host. The wrong answer here is not a
    // different sentence — it is printing `chat-run-dispatch-failed` at
    // someone, which is what an unmapped code would do without the fallback.
    renderThread([errorRow({ reason: 'chat-run-dispatch-failed' })]);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(DEFAULT_TURN_ERROR);
    expect(alert.textContent ?? '').not.toContain('chat-run-dispatch-failed');
  });

  it('falls back for a code that names something on the PROTOTYPE, not the table', () => {
    /*
      The label table is an object literal, so `ERROR_LABELS['toString']` is
      not undefined — it is an inherited function, and a `?? DEFAULT` fallback
      never fires for it. Unguarded, the template that builds the sentence
      stringifies that function and shows a reader
      `function toString() { [native code] }` where their failure should be.

      NOT REACHABLE FROM OUTSIDE TODAY: reason codes are host vocabulary, and
      no producer emits these. It is pinned because TASK-498 made one function
      the single mapping for both the live frame and this replayed row, so the
      hole — previously hand-copied at every reader — is now fixable, and
      therefore testable, exactly once.
    */
    for (const inherited of ['toString', 'constructor', 'valueOf', '__proto__']) {
      const { unmount } = renderThread([errorRow({ reason: inherited })]);
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent(DEFAULT_TURN_ERROR);
      expect(alert.textContent ?? '').not.toContain('native code');
      unmount();
    }
  });

  it('renders the optional detail line under the label', () => {
    // TASK-160 — the only actionable specifics a reader gets ("this dev
    // service failed, at this path"). Dropping it costs them the line that
    // says what to do.
    renderThread([errorRow({ reason: 'dev-service-failed', detail: 'kafka: no /opt' })]);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(ERROR_LABELS['dev-service-failed']!);
    expect(alert).toHaveTextContent('kafka: no /opt');
  });

  it('keeps the line break between our words and the detail', () => {
    // `turnErrorText` joins the authored label and the untrusted detail with a newline, and a browser draws a newline
    // in a text node as a space unless the text keeps its line breaks. So the element whose own text carries that break
    // and the DETAIL after it has to keep line breaks, itself or from a box around it: the box around the alert before
    // S7b-4, the text inside the alert after. Asked of that element, not of anything under the alert: a wrap on our
    // words alone still draws the break before the detail as a space.
    renderThread([errorRow({ reason: 'dev-service-failed', detail: 'kafka: no /opt' })]);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(turnErrorText('dev-service-failed', 'kafka: no /opt'));
    // Its own text, raw: the default normalizer would turn the newline into a space.
    const breakAndDetail = within(alert).getByText((own) => own.includes('\nkafka: no /opt'), { normalizer: (s) => s });
    expect(breakAndDetail.closest('[class*="whitespace-pre"]')).not.toBeNull();
  });

  it('draws the detail as TEXT, never as markup', () => {
    // Untrusted host output. It is bounded and sanitized server-side and React
    // escapes it here regardless; this is the assertion that says so out loud.
    const { container } = renderThread([
      errorRow({ reason: 'dev-service-failed', detail: '<img src=x onerror=alert(1)>' }),
    ]);
    expect(container.querySelector('[role="region"] img')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('<img src=x onerror=alert(1)>');
  });

  it('sits in the thread in its own place, not hoisted to the end', () => {
    /*
      A failure is a thing that happened at a moment. The LIVE alert floats
      above the composer because it is about the message you are still
      holding; this one is history, and history that reorders itself is a
      failure from last Tuesday claiming to be the state of things now.
    */
    const later: ThreadMessage = {
      kind: 'agent',
      id: 't3',
      text: 'Four things need you.',
      at: '2026-09-20T16:20:00.000Z',
    };
    const { container } = renderThread([ask, errorRow(), later]);
    const text = container.textContent ?? '';
    expect(text.indexOf('summarise my inbox')).toBeLessThan(
      text.indexOf(ERROR_LABELS['chat-run-timeout']!),
    );
    expect(text.indexOf(ERROR_LABELS['chat-run-timeout']!)).toBeLessThan(
      text.indexOf('Four things need you.'),
    );
  });

  it('keeps its clock, like the agent bubble it stands in for', () => {
    // WHEN it failed is most of what makes this legible as history rather than
    // as the state of things now — the same reason the row is not hoisted.
    // "Now" is the failing instant itself, so the clock is the same-day one in any zone.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-20T16:12:00.000Z'));
    try {
      const { container } = renderThread([errorRow()]);
      expect(container.textContent ?? '').toContain(
        new Date('2026-09-20T16:12:00.000Z')
          .toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
          .replace(/[\u202f\u00a0]/g, ' '),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the time of day for a failure weeks old, not just its date', () => {
    // The S4 before/after walk: a message from Nov 9 read "Nov 9" with the 10:29 PM only in a hover title,
    // out of reach for touch and screen readers. A clock carries the date AND the time once it is a week out.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-20T16:12:00.000Z'));
    try {
      const { container } = renderThread([errorRow()]);
      const when = new Date('2026-09-20T16:12:00.000Z');
      const text = (container.textContent ?? '').replace(/[  ]/g, ' ');
      expect(text).toContain(
        when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }).replace(/[  ]/g, ' '),
      );
      expect(text).toContain(when.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('draws NOTHING for an instant it cannot read', () => {
    /*
      An empty `at` is "no committed instant", not midnight — and not a dash
      either. Asserted as "the row ends at the alert": a placeholder is the
      tempting wrong answer here and it would still satisfy a looser check.
    */
    renderThread([errorRow({ at: '' })]);
    const alertText = screen.getByRole('alert').textContent ?? '';
    expect(alertText).toContain(ERROR_LABELS['chat-run-timeout']!);
    // The thread, not the whole render: the composer below it carries its
    // own (visually hidden) label text.
    const thread = screen.getByRole('region', { name: 'Conversation with Quill' });
    expect((thread.textContent ?? '').endsWith(alertText)).toBe(true);
  });

  it('offers no control — the composer below is the way on', () => {
    /*
      A "Resend" here would have to re-send a message whose attachment ids
      were spent the moment the POST landed: a button that cannot work, which
      is the dead-button offer TASK-276 spent a card removing. The thread has
      a live composer under it and saying it again is the honest route.
    */
    renderThread([ask, errorRow()]);
    const alert = screen.getByRole('alert');
    expect(alert.querySelectorAll('button')).toHaveLength(0);
  });

  it('two failures in one thread are two rows', () => {
    // They fold per originating turn in the store, so two rows here mean two
    // turns died — and collapsing them would hide one of them.
    renderThread([
      errorRow({ id: 'turn-error:r1' }),
      errorRow({ id: 'turn-error:r2', reason: 'dev-service-failed' }),
    ]);
    expect(screen.getAllByRole('alert')).toHaveLength(2);
  });
});

describe('a fold row', () => {
  /*
    Compaction's marker. Nothing produces one yet (`workspace-types.ts`, the
    `fold` variant), but the renderer stays, and it's what S7b-4 moves onto
    package parts: so its words are pinned, in the transcript where it is.
  */
  it('shows a fold row’s words', () => {
    renderThread([{ kind: 'fold', id: 'f1', text: '12 earlier messages were summarised' }]);
    const thread = screen.getByRole('region', { name: 'Conversation with Quill' });
    expect(within(thread).getByText('12 earlier messages were summarised')).toBeInTheDocument();
  });
});

describe('a replayed connector failure, for someone the agent is only shared with (TASK-1247)', () => {
  it('asks them to ask the owner instead of pointing at Connectors they have no way into', () => {
    const row = errorRow({ reason: 'connector-needs-reconnect', detail: 'Connector: Gmail' });
    renderThread([row], { ...quill, access: 'audience' });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(askOwnerInstead(ERROR_LABELS['connector-needs-reconnect']!) + '\nConnector: Gmail');
    expect(alert.textContent ?? '').not.toContain('Open Connectors');
  });

  it('an owner still reads the Open Connectors sentence', () => {
    renderThread([errorRow({ reason: 'connector-needs-reconnect' })], { ...quill, access: 'co-owner' });
    expect(screen.getByRole('alert')).toHaveTextContent(ERROR_LABELS['connector-needs-reconnect']!);
  });
});
