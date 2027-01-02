/**
 * ONE ROW, THREE RENDERERS — the invariant, pinned.
 *
 * `DecisionRow` (the Today queue) and `ApprovalCard` (the in-thread card) draw
 * the same `Decision`. Slack will be the third. They are allowed to differ in
 * LAYOUT — one is a scannable line that expands, the other is a card inside a
 * conversation. They are not allowed to differ in what they SAY about an
 * outcome, because then a person who approves something in the thread and then
 * opens Today reads two different accounts of one event, and learns to trust
 * neither.
 *
 * So these tests render both from the same fixture and compare the strings.
 * `decision-copy.ts` is what makes them agree; this is what proves they still do.
 *
 * The row that matters most is `approved-pending-agent`. It is a REAL approval
 * for an action that HAS NOT HAPPENED — the host cannot make the call itself and
 * it goes ahead only if a later run makes the identical call. Both renderers say exactly that, and
 * neither of them says "Sent".
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import axPreset from '@project-ax/ui/tailwind-preset';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ApprovalCard } from '../ApprovalCard';
import { DecisionRow } from '../DecisionRow';
import {
  DECISION_EXPIRED,
  DECISION_FAILED,
  DECISION_GOING_OUT,
  DECISION_GOING_OUT_NOTE,
  DECISION_FAILED_NOTE,
  DECISION_NOTHING_YET,
  DECISION_OUTCOME_UNKNOWN,
  DECISION_OUTCOME_UNKNOWN_NOTE,
  DECISION_PENDING_AGENT,
  DECISION_PENDING_AGENT_NOTE,
  DECISION_UNDERWAY,
  DECISION_UNDERWAY_NOTE,
  DECISION_STALE_ADVICE,
  DECISION_STALE_LEAD,
  DECISION_STALE_SUMMARY,
  DECISION_TOOL_ERROR,
  DECISION_TOOL_ERROR_NOTE,
  DECISION_UNDO_TOO_LATE,
  decisionProvenance,
} from '../decision-copy';
import { decisionFixture, resolvedFixture } from './decision-fixture';
import { hidingParts } from '@/test-utils/hides-content';
import {
  DECISION_REQUEST_HEADING,
  DECISION_REQUEST_NO_INPUT,
  DECISION_REQUEST_PROVENANCE,
  DECISION_REQUEST_TRUNCATED,
} from '../DecisionRequestBlock';
import {
  DECISION_TASK_CHECKS_IN_LABEL,
  DECISION_TASK_GOOD_WHEN_LABEL,
  DECISION_TASK_HEADING_CHANGE,
  DECISION_TASK_HEADING_START,
  DECISION_TASK_KIND_LABEL,
  DECISION_TASK_NAME_LABEL,
  DECISION_TASK_LINE_COLUMNS,
  DECISION_TASK_SCROLL_NOTE,
  DECISION_TASK_TRUNCATED,
  DECISION_TASK_VISIBLE_LINES,
  decisionTaskInstructionsLabel,
} from '../DecisionTaskBlock';
import { toWireDecision } from '@/server/routes-workspace';
import { ROUTINE_NAME_MAX_CHARS } from '@ax/routines-contract';
import type { Decision, WorkspaceAgent } from '@/lib/workspace-api';
import { ROUTINE_FIRE_NOW_DETAIL, ROUTINE_KIND_CHANGE_SENTENCE, decisionText } from '../../../../../decisions/src/templates.js';

const agent: WorkspaceAgent = {
  id: 'scheduler',
  name: 'Scheduler',
  state: 'waiting',
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

/** What the queue row says about this decision. */
function queueText(d: Decision): string {
  const { container, unmount } = render(
    <DecisionRow
      decision={d}
      agent={agent}
      expanded
      onToggle={vi.fn()}
      onOpenAgent={vi.fn()}
      onApprove={vi.fn()}
      onDismiss={vi.fn()}
      onUndo={vi.fn()}
    />,
  );
  const text = container.textContent ?? '';
  unmount();
  return text;
}

/** What the in-thread card says about the same one. */
function cardText(d: Decision): string {
  const { container, unmount } = render(
    <ApprovalCard
      decision={d}
      onApprove={vi.fn()}
      onDismiss={vi.fn()}
      onUndo={vi.fn()}
    />,
  );
  const text = container.textContent ?? '';
  unmount();
  return text;
}

/** Both renderers of one row, to render one at a time and look inside. */
const both = (d: Decision) => [
  <DecisionRow
    key="q"
    decision={d}
    agent={agent}
    expanded
    onToggle={vi.fn()}
    onOpenAgent={vi.fn()}
    onApprove={vi.fn()}
    onDismiss={vi.fn()}
    onUndo={vi.fn()}
  />,
  <ApprovalCard key="c" decision={d} onApprove={vi.fn()} onDismiss={vi.fn()} onUndo={vi.fn()} />,
];

/**
 * Each part is in `text`, and each starts after the one before it.
 *
 * A part is found by its FIRST occurrence (`indexOf`), so a part that also appears earlier in `text` is measured at
 * the wrong place. Pick parts that appear only once before their own place.
 */
function expectInOrder(text: string, parts: readonly string[]) {
  const at = parts.map((part) => text.indexOf(part));
  expect(at.every((i) => i >= 0), `a part is missing: ${JSON.stringify(at)}`).toBe(true);
  expect(at.every((i, n) => n === 0 || i > at[n - 1]!), `out of order: ${JSON.stringify(at)}`).toBe(true);
}

describe('one row, three renderers — the outcome line', () => {
  const cases: Array<{ name: string; decision: Decision; line: string }> = [
    {
      name: 'executed',
      decision: resolvedFixture('executed'),
      line: decisionFixture().approvedText,
    },
    {
      name: 'approved-pending-agent',
      decision: resolvedFixture('approved-pending-agent'),
      line: DECISION_PENDING_AGENT,
    },
    {
      name: 'dismissed',
      decision: resolvedFixture('dismissed'),
      line: decisionFixture().dismissedText,
    },
    {
      name: 'failed',
      decision: resolvedFixture('failed', { undoable: false }),
      line: DECISION_FAILED,
    },
    {
      name: 'failed, outcome unknown',
      decision: resolvedFixture('failed', { undoable: false, outcomeUnknown: true }),
      line: DECISION_OUTCOME_UNKNOWN,
    },
    {
      // Review F3: the server sends both flags for this row.
      name: 'failed, the tool said it did not work',
      decision: resolvedFixture('failed', { undoable: false, outcomeUnknown: true, toolReportedError: true }),
      line: DECISION_TOOL_ERROR,
    },
    {
      name: 'expired',
      decision: resolvedFixture('expired', { undoable: false }),
      line: DECISION_EXPIRED,
    },
  ];

  for (const c of cases) {
    it(`says the same thing in both places — ${c.name}`, () => {
      const inQueue = queueText(c.decision);
      const inThread = cardText(c.decision);
      expect(inQueue).toContain(c.line);
      expect(inThread).toContain(c.line);
    });
  }

  it('the parked line and note say plainly what will happen (TASK-1046)', () => {
    // Pinned by literal: `@ax/decisions` pins the headline on its side
    // (templates.test.ts), so neither copy can drift without a red test.
    expect(DECISION_PENDING_AGENT).toBe('Approved — it can do this the next time it tries.');
    // Review F9: no "that run had already ended". A refused wake-up (TASK-692)
    // parks a call whose run may still be there, and the note has to be true
    // for that row too.
    expect(DECISION_PENDING_AGENT_NOTE).toBe(
      'Nothing has happened yet. It can only do this during one of its own runs. If a later run makes exactly this request, it goes ahead without asking you again.',
    );
    expect(DECISION_PENDING_AGENT_NOTE).not.toMatch(/already ended/);
    const parked = resolvedFixture('approved-pending-agent');
    for (const text of [queueText(parked), cardText(parked)]) {
      expect(text).toContain(DECISION_PENDING_AGENT_NOTE);
    }
  });

  it('a yes to a question whose tool is gone promises nothing', () => {
    const old = resolvedFixture('approved-pending-agent', { toolRetired: true });
    for (const text of [queueText(old), cardText(old)]) {
      expect(text).toContain('This kind of request is gone, so nothing changed.');
      expect(text).not.toContain(DECISION_PENDING_AGENT);
      expect(text).not.toContain(DECISION_PENDING_AGENT_NOTE);
    }
  });

  // Such a question holds only a folder's name. Its yes can't save anything, and often
  // nobody wakes the agent to offer the skill on a card.
  it('a yes to an old question about a skill says what to do for it now', () => {
    const old = resolvedFixture('approved-pending-agent', { oldSkillQuestion: true });
    for (const text of [queueText(old), cardText(old)]) {
      expect(text).toContain('Ask your agent for this skill again. You’ll get to read it first.');
      expect(text).not.toContain(DECISION_PENDING_AGENT);
      expect(text).not.toContain(DECISION_PENDING_AGENT_NOTE);
    }
    // Not when the answer was no.
    expect(queueText(resolvedFixture('dismissed', { oldSkillQuestion: true }))).not.toContain('Ask your agent');
  });

  it('an outcome-unknown failure never says nothing was completed (TASK-1046)', () => {
    const unknown = resolvedFixture('failed', { undoable: false, outcomeUnknown: true });
    for (const text of [queueText(unknown), cardText(unknown)]) {
      expect(text).toContain(DECISION_OUTCOME_UNKNOWN_NOTE);
      expect(text).not.toContain(DECISION_FAILED_NOTE);
      expect(text).not.toContain(DECISION_FAILED);
    }
    // And the definite failure keeps saying what it always said.
    const definite = resolvedFixture('failed', { undoable: false, outcomeUnknown: false });
    for (const text of [queueText(definite), cardText(definite)]) {
      expect(text).toContain(DECISION_FAILED_NOTE);
      expect(text).not.toContain(DECISION_OUTCOME_UNKNOWN);
    }
  });

  it('a tool that said it failed reads as "may have done part of it", pinned by literal (review F3)', () => {
    expect(DECISION_TOOL_ERROR).toBe("It tried to do this, and the service said it didn't work.");
    expect(DECISION_TOOL_ERROR_NOTE).toBe('It may have done part of it. Worth checking before you approve it again.');
    const toolError = resolvedFixture('failed', { undoable: false, outcomeUnknown: true, toolReportedError: true });
    for (const text of [queueText(toolError), cardText(toolError)]) {
      expect(text).toContain(DECISION_TOOL_ERROR);
      expect(text).toContain(DECISION_TOOL_ERROR_NOTE);
      // The tool may have run: neither "nothing was completed" nor "interrupted" is true.
      expect(text).not.toContain(DECISION_FAILED_NOTE);
      expect(text).not.toContain(DECISION_OUTCOME_UNKNOWN);
      expect(text).not.toMatch(/interrupted/i);
      expect(text).not.toMatch(/nothing was completed/i);
    }
  });

  it("the unknown pair matches the server's abandoned receipt word for word (TASK-1046)", () => {
    // `@ax/decisions` ABANDONED_RECEIPT, pinned by literal on both sides.
    expect(`${DECISION_OUTCOME_UNKNOWN} ${DECISION_OUTCOME_UNKNOWN_NOTE}`).toBe(
      'This was interrupted while it was running, so we cannot tell you whether it finished. Worth checking before you approve it again.',
    );
  });

  it('never claims an unattended-parked approval was sent', () => {
    // The one sentence this whole surface exists to get right. The host CANNOT
    // make this call; the approval stands and the agent performs it later.
    const parked = resolvedFixture('approved-pending-agent');
    for (const text of [queueText(parked), cardText(parked)]) {
      expect(text).toContain(DECISION_PENDING_AGENT);
      expect(text).not.toMatch(/\bSent\b/i);
      expect(text).not.toContain(parked.approvedText);
    }
  });

  it('does not say an irreversible action has happened while it is still deferred', () => {
    const deferred = resolvedFixture('executed', {
      irreversible: true,
      pendingUntil: new Date(Date.now() + 9_000).toISOString(),
    });
    for (const text of [queueText(deferred), cardText(deferred)]) {
      expect(text).toContain(DECISION_GOING_OUT);
      // `approvedText` is the "it went out" sentence. Not yet, it hasn't.
      expect(text).not.toContain(deferred.approvedText);
      // The button, not the note: the note says "Undo stops it before it runs" too.
      expect(text).toMatch(/Undo · \d+s/);
    }
  });

  it('shows the same three authored labels on an open row', () => {
    const open = decisionFixture();
    // The card drops `secondaryLabel` — there is nowhere for "open the agent"
    // to go from inside the agent's own thread — so the two agree on the two
    // labels that resolve the decision, which are the ones that matter.
    for (const text of [queueText(open), cardText(open)]) {
      expect(text).toContain(open.primaryLabel);
      expect(text).toContain(open.ghostLabel);
      expect(text).toContain(open.summary);
    }
    // And the drop is ASSERTED, not just described. A leftover secondary button
    // on the card has nowhere to go, so it gets wired to dismiss instead — a
    // control reading "Pick another time" that turns the request down. This
    // comment claimed the button was gone while it was still there; the line
    // below is what keeps the claim honest.
    expect(cardText(open)).not.toContain(open.secondaryLabel);
    expect(queueText(open)).toContain(open.secondaryLabel);
  });

  it('re-words the primary action on a stale row in both places', () => {
    const stale = decisionFixture({
      status: 'stale',
      staleReason: 'Thursday 9:30 was booked by someone else at 11:04.',
    });
    for (const text of [queueText(stale), cardText(stale)]) {
      expect(text).toContain('Move it anyway');
      expect(text).toContain(DECISION_STALE_LEAD);
      expect(text).toContain('booked by someone else at 11:04');
    }
  });
});

/*
  The queue is read once and then updated by the responses to a person's own
  clicks — there is no poll. So anything a row says that stops being true on a
  CLOCK has to change itself, or the screen quietly keeps making a claim nobody
  is checking any more (design H7).

  Two of those, and they close together: the undo window, and whether a deferred
  irreversible action has actually gone ahead.
*/
describe('a row that changes on its own', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stops saying an action is about to happen once it has happened', () => {
    vi.useFakeTimers();
    /*
      `pendingUntil` is deliberately LATER than the undo window closes. The two
      normally land together — the deferral IS the window — but the row reads
      the server's instant against the browser's clock, and those two machines
      do not agree to the second. With even a little skew the countdown finishes
      first, and a row that only re-rendered while the countdown was running
      would freeze on "it is about to go ahead" and stay there for as long as
      the tab was open.
    */
    const deferred = resolvedFixture('executed', {
      irreversible: true,
      resolvedAt: new Date().toISOString(),
      pendingUntil: new Date(Date.now() + 20_000).toISOString(),
    });
    const { container } = render(
      <DecisionRow
        decision={deferred}
        agent={agent}
        expanded={false}
        onToggle={vi.fn()}
        onOpenAgent={vi.fn()}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={vi.fn()}
      />,
    );
    expect(container.textContent).toContain(DECISION_GOING_OUT);

    act(() => {
      vi.advanceTimersByTime(11_000);
    });
    // The undo window has closed; the action still has not happened, and the
    // row still says so rather than reporting an outcome nobody has observed.
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();
    expect(container.textContent).toContain(DECISION_GOING_OUT);

    act(() => {
      vi.advanceTimersByTime(10_000);
    });

    // It went ahead. The row says the authored approved line now.
    expect(container.textContent).not.toContain(DECISION_GOING_OUT);
    expect(container.textContent).toContain(deferred.approvedText);
  });

  it('never says an app’s action is done until we know it is, in both places', () => {
    // A connector call approved from a background task. Its rule did not mark it
    // irreversible, and the host waits out the undo window all the same. When
    // the window closes the call has still not gone: the clock can end "about to
    // go ahead", and only the outcome can start "done".
    vi.useFakeTimers();
    const waiting = resolvedFixture('executed', {
      irreversible: false,
      resolvedAt: new Date().toISOString(),
      pendingUntil: new Date(Date.now() + 10_000).toISOString(),
      outcomePending: true,
    });
    const says = (d: Decision): string[] =>
      both(d).map((ui) => {
        const { container, unmount } = render(ui);
        const text = container.textContent ?? '';
        unmount();
        return text;
      });

    for (const text of says(waiting)) {
      expect(text).toContain(DECISION_GOING_OUT);
      expect(text).toMatch(/Undo · \d+s/);
      expect(text).not.toContain(waiting.approvedText);
    }

    vi.advanceTimersByTime(10_001);
    for (const text of says(waiting)) {
      expect(text).toContain(DECISION_UNDERWAY);
      expect(text).toContain(DECISION_UNDERWAY_NOTE);
      expect(text).not.toMatch(/Undo · /);
      expect(text).not.toContain(DECISION_GOING_OUT);
      expect(text).not.toContain(waiting.approvedText);
    }

    const landed = { ...waiting, pendingUntil: null, outcomePending: false, undoable: false };
    for (const text of says(landed)) expect(text).toContain(waiting.approvedText);
    for (const text of says({ ...landed, status: 'failed' })) {
      expect(text).toContain(DECISION_FAILED);
      expect(text).not.toContain(waiting.approvedText);
    }
  });
});

describe('the undo affordance', () => {
  it('is offered while the server says the row can still be taken back', () => {
    render(
      <ApprovalCard
        decision={resolvedFixture('executed')}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: /Undo/ })).toBeTruthy();
  });

  it('is NOT offered once the call has actually been made', () => {
    // `undoable: false` is the server's answer, and it is the gate that matters:
    // the ten-second clock has not run out here, but the email has already gone.
    // Offering "Undo" would promise something we cannot do.
    render(
      <ApprovalCard
        decision={resolvedFixture('executed', { undoable: false })}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();
  });

  it('is NOT offered on either surface while the host replay flight is claimed', () => {
    // The flight: the host stamped `replayClaimedAt` and is performing the call
    // right now — `replayedAt` is still null, but the call is already going out
    // and the undo POST would refuse it. One stored fixture, projected through
    // the real `toWireDecision`, drawn by BOTH renderers: neither may offer a
    // control that cannot do what it names.
    const now = new Date().toISOString();
    const flight: Parameters<typeof toWireDecision>[0] = {
      id: 'd-flight',
      agentId: 'scheduler',
      ownerUserId: 'u1',
      conversationId: 'c1',
      kind: 'action',
      attendance: 'unattended',
      status: 'executed',
      call: { id: 'tu1', name: 'gmail_send', input: {} },
      callFingerprint: 'sha256:abcdef',
      ruleId: null,
      irreversible: true,
      freshness: null,
      summary: 'Send the reply to Priya',
      detail: 'It drafted a reply about the Thursday slot.',
      preview: null,
      primaryLabel: 'Send it',
      secondaryLabel: 'Pick another time',
      ghostLabel: "Don't send",
      approvedText: 'You approved this — the reply went out.',
      dismissedText: 'You turned this down. Nothing was sent.',
      createdAt: now,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      resolvedAt: now,
      staleReason: null,
      consumedAt: null,
      replayDueAt: null,
      replayClaimedAt: now,
      replayedAt: null,
      replayError: null,
    };
    const projected = toWireDecision(flight);
    expect(projected.undoable).toBe(false);

    const { unmount: unmountCard } = render(
      <ApprovalCard
        decision={projected}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();
    unmountCard();

    render(
      <DecisionRow
        decision={projected}
        agent={agent}
        expanded
        onToggle={vi.fn()}
        onOpenAgent={vi.fn()}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();
  });
});

describe('TASK-699 — both renderers show which tool and what it will send', () => {
  const HOSTILE = '{\n  "title": "<img src=x onerror=alert(1)>"\n}';
  const held = decisionFixture({
    summary: 'Wants to use mcp.github.create_issue',
    request: { tool: 'mcp.github.create_issue', input: HOSTILE, truncated: false },
  });

  it('the queue row and the in-thread card both name the tool and quote the input', () => {
    for (const text of [queueText(held), cardText(held)]) {
      expect(text).toContain(DECISION_REQUEST_HEADING);
      expect(text).toContain('mcp.github.create_issue');
      expect(text).toContain('<img src=x onerror=alert(1)>');
    }
  });

  it('draws the input as TEXT — markup in it never becomes an element', () => {
    for (const ui of [
      <DecisionRow
        key="q"
        decision={held}
        agent={agent}
        expanded
        onToggle={vi.fn()}
        onOpenAgent={vi.fn()}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={vi.fn()}
      />,
      <ApprovalCard key="c" decision={held} onApprove={vi.fn()} onDismiss={vi.fn()} onUndo={vi.fn()} />,
    ]) {
      const { container, unmount } = render(ui);
      expect(container.querySelector('img')).toBeNull();
      const pre = screen.getByTestId('decision-request').querySelector('pre');
      expect(pre?.tagName).toBe('PRE');
      expect(pre?.textContent).toBe(HOSTILE);
      unmount();
    }
  });

  // The request block is what a person reads before they say yes, and the host
  // replays a held connector call only when the card showed it whole (TASK-1046
  // `requestShownInFull`). So: every part, in this order, none of it cut. The
  // tool is the server's longest (120 characters) and the input sits at its
  // fence (40 lines, about 2,000 characters).
  const TOOL = 'mcp.' + 'x'.repeat(116);
  const INPUT = Array.from({ length: 40 }, (_, i) => `${String(i + 1).padStart(2, '0')} ${'y'.repeat(46)}`).join('\n');

  it('reads heading, tool, input, truncated note and provenance in that order, whole, in both renderers', () => {
    expect([TOOL.length, INPUT.length]).toEqual([120, 1999]);
    for (const ui of both(decisionFixture({ ...held, request: { tool: TOOL, input: INPUT, truncated: true } }))) {
      const { unmount } = render(ui);
      const block = screen.getByTestId('decision-request');
      expectInOrder(block.textContent ?? '', [
        DECISION_REQUEST_HEADING,
        TOOL,
        INPUT,
        DECISION_REQUEST_TRUNCATED,
        DECISION_REQUEST_PROVENANCE,
      ]);
      expect(block.querySelector('code')?.textContent).toBe(TOOL);
      const pre = block.querySelector('pre');
      expect(pre?.textContent).toBe(INPUT);
      // A long input scrolls inside its box…
      expect(pre?.classList.contains('ax-overflow-y-auto')).toBe(true);
      // …and nothing in the block cuts or hides any of it: not the tool, not the input, not a wrapper, the block's own
      // root included. No clip on either axis, no ellipsis or clamp, no visual hiding, no hidden or aria-hidden.
      expect(hidingParts(block)).toEqual([]);
      expect(block.querySelector('a, img, [href], [src], [style]')).toBeNull();
      unmount();
    }
  });

  it('with no input, reads heading, tool, "No details" and provenance, with no code box', () => {
    for (const ui of both(decisionFixture({ ...held, request: { tool: TOOL, input: null, truncated: false } }))) {
      const { unmount } = render(ui);
      const block = screen.getByTestId('decision-request');
      expectInOrder(block.textContent ?? '', [
        DECISION_REQUEST_HEADING,
        TOOL,
        DECISION_REQUEST_NO_INPUT,
        DECISION_REQUEST_PROVENANCE,
      ]);
      expect(block.querySelector('pre')).toBeNull();
      expect(hidingParts(block)).toEqual([]);
      unmount();
    }
  });

  it('"Edit first" is never offered off the agent-authored request — only off a host preview', () => {
    render(
      <ApprovalCard
        decision={held}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={vi.fn()}
        onEdit={vi.fn(async () => {})}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Edit first' })).toBeNull();
  });

  it('says when the input was cut, and when there was none', () => {
    const cut = decisionFixture({
      request: { tool: 'mcp.github.create_issue', input: '{', truncated: true },
    });
    const none = decisionFixture({
      request: { tool: 'mcp.github.list_issues', input: null, truncated: false },
    });
    expect(cardText(cut)).toContain(DECISION_REQUEST_TRUNCATED);
    expect(queueText(cut)).toContain(DECISION_REQUEST_TRUNCATED);
    expect(cardText(none)).toContain(DECISION_REQUEST_NO_INPUT);
    expect(queueText(none)).toContain(DECISION_REQUEST_NO_INPUT);
  });

  it('a row with no request draws no block', () => {
    const plain = decisionFixture();
    expect(cardText(plain)).not.toContain(DECISION_REQUEST_HEADING);
    expect(queueText(plain)).not.toContain(DECISION_REQUEST_HEADING);
  });
});

describe('TASK-906 — both renderers show a proposed task as text', () => {
  // Model-authored, so it carries markup, markdown and a line break: all three
  // must reach the screen as the characters they are.
  const HOSTILE = 'Keep the queue empty.\n<img src=x onerror=alert(1)>\n**Leave** enterprise customers to me.';
  const GOOD_WHEN = 'No ticket open **longer** than an hour.';
  const task: NonNullable<Decision['task']> = {
    action: 'start',
    kind: 'stay-on-top',
    name: 'Zero open tickets',
    instructions: { text: HOSTILE, truncated: false },
    goodWhen: { text: GOOD_WHEN, truncated: false },
    checksIn: 'Runs every hour',
  };
  const held = decisionFixture({
    summary: 'Wants to start a task',
    routineOperation: 'routine_create',
    task,
  });

  it('uses the decided words', () => {
    expect([
      DECISION_TASK_HEADING_START,
      DECISION_TASK_HEADING_CHANGE,
      DECISION_TASK_NAME_LABEL,
      decisionTaskInstructionsLabel('Scheduler'),
      DECISION_TASK_GOOD_WHEN_LABEL,
      DECISION_TASK_CHECKS_IN_LABEL,
      DECISION_TASK_TRUNCATED,
      DECISION_TASK_SCROLL_NOTE,
    ]).toEqual([
      'The task',
      'What changes',
      'Name',
      'What Scheduler will do',
      'Going well when',
      'Checks in',
      'This is only the beginning. The full text is longer.',
      'Scroll to read all of it.',
    ]);
  });

  it('the queue row and the in-thread card both show the name, instructions, going-well-when and schedule', () => {
    for (const text of [queueText(held), cardText(held)]) {
      expect(text).toContain('The task');
      for (const label of ['Name', 'Going well when', 'Checks in']) expect(text).toContain(label);
      for (const value of ['Zero open tickets', HOSTILE, GOOD_WHEN, 'Runs every hour']) {
        expect(text).toContain(value);
      }
    }
  });

  it("labels the instructions with each renderer's agent name", () => {
    expect(queueText(held)).toContain('What Scheduler will do');
    // ApprovalCard's default `agentName`; `cardText` passes none.
    expect(cardText(held)).toContain('What This agent will do');
  });

  it('draws every value as TEXT — markup and markdown never become elements', () => {
    for (const ui of both(held)) {
      const { container, unmount } = render(ui);
      expect(container.querySelector('[data-testid="decision-task"]')).not.toBeNull();
      expect(
        container.querySelector('[data-testid="decision-task"] img, [data-testid="decision-task"] strong'),
      ).toBeNull();
      // Nothing in the block turns model text into an attribute either.
      expect(
        container.querySelector('[data-testid="decision-task"] [title], [data-testid="decision-task"] [href]'),
      ).toBeNull();
      expect(screen.getByTestId('decision-task-instructions').textContent).toBe(HOSTILE);
      expect(screen.getByTestId('decision-task-good-when').textContent).toBe(GOOD_WHEN);
      unmount();
    }
  });

  it('sits above the request block, which still shows the whole call', () => {
    const withRequest = decisionFixture({
      ...held,
      request: { tool: 'routine_create', input: '{\n  "requestId": "r"\n}', truncated: false },
    });
    for (const ui of both(withRequest)) {
      const { unmount } = render(ui);
      const block = screen.getByTestId('decision-task');
      const request = screen.getByTestId('decision-request');
      expect(block.compareDocumentPosition(request) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      unmount();
    }
  });

  it('keeps the agent’s line breaks in a box that scrolls, and cuts or hides none of the brief', () => {
    for (const ui of both(held)) {
      const { unmount } = render(ui);
      for (const id of ['decision-task-instructions', 'decision-task-good-when']) {
        const box = screen.getByTestId(id);
        expect(box).toHaveClass('ax-max-h-composer', 'ax-overflow-y-auto');
        // The words are one paragraph that keeps the agent's line breaks and wraps a long run.
        expect(box.children).toHaveLength(1);
        expect(box.firstElementChild).toHaveClass('ax-whitespace-pre-wrap', 'ax-break-words');
        expect(box.firstElementChild?.textContent).toBe(box.textContent);
      }
      expect(hidingParts(screen.getByTestId('decision-task'))).toEqual([]);
      unmount();
    }
  });

  // The box shows up to sixteen lines and then scrolls, and on systems that hide
  // scrollbars nothing else says there is more. A field the box can't show
  // whole says so under it, in both renderers. Two signals, either enough: the
  // browser's own layout (the box's content taller than the box), and an
  // estimate from the text that errs toward "scroll", which is all there is
  // where nothing is laid out. jsdom has no layout, so these tests pin the
  // estimate at its edges, counted from the two constants, and mock the layout
  // to pin the other half.
  describe('says when a field is taller than its box', () => {
    /** The lines the box shows at most, and the columns a line is taken to hold. */
    const V = DECISION_TASK_VISIBLE_LINES;
    const C = DECISION_TASK_LINE_COLUMNS;
    const lines = (n: number, separator = '\n') => Array.from({ length: n }, (_, i) => `Step ${i + 1}.`).join(separator);
    const withFields = (instructions: string, goodWhen: string) =>
      decisionFixture({
        ...held,
        task: {
          ...task,
          instructions: { text: instructions, truncated: false },
          goodWhen: { text: goodWhen, truncated: false },
        },
      });
    const noteCount = (text: string) => text.split(DECISION_TASK_SCROLL_NOTE).length - 1;
    /** CJK ideographs, which take two columns each. Built from code points so the source holds none. */
    const ideographs = (n: number) => Array.from({ length: n }, (_, i) => String.fromCodePoint(0x4e00 + (i % 200))).join('');

    it('pins the box: sixteen lines of 34 columns', () => {
      expect([DECISION_TASK_VISIBLE_LINES, DECISION_TASK_LINE_COLUMNS]).toEqual([16, 34]);
    });

    it('counts its lines from the cap it borrows and the body line height, both read from the package', () => {
      // TaskProseBox borrows the composer's height cap and draws body text. Retune either and this count goes stale
      // silently, so read both: the cap's pixel bound over the body line height is the number of lines the box shows.
      const maxHeight = (axPreset.theme?.extend?.maxHeight ?? {}) as Record<string, string>;
      const px = /(\d+(?:\.\d+)?)px/.exec(maxHeight.composer ?? '')?.[1];
      expect(px, 'the composer cap has a pixel bound').toBeDefined();
      const themeCss = readFileSync(join(__dirname, '..', '..', '..', '..', '..', 'ui', 'theme.css'), 'utf8');
      const line = /--ax-text-body-line:\s*(\d+(?:\.\d+)?)px/.exec(themeCss)?.[1];
      expect(line, 'the body line height is set in px').toBeDefined();
      expect(Math.floor(Number(px) / Number(line))).toBe(DECISION_TASK_VISIBLE_LINES);
    });

    it('under each tall field, as muted text, for line breaks and for one long line', () => {
      // One short line more than the box shows, and one 2,000-character line with no line break at all.
      const tall = withFields(lines(V + 1), 'x'.repeat(2000));
      for (const ui of both(tall)) {
        const { unmount } = render(ui);
        const notes = screen.getAllByText(DECISION_TASK_SCROLL_NOTE);
        expect(notes).toHaveLength(2);
        // Each note follows its own field.
        expect(screen.getByTestId('decision-task-instructions').nextElementSibling).toBe(notes[0]);
        expect(screen.getByTestId('decision-task-good-when').nextElementSibling).toBe(notes[1]);
        for (const note of notes) expect(note).toHaveClass('ax-text-fg-muted');
        // However much it holds, the box sets no tabindex of its own: it adds no Tab stop.
        expect(screen.getByTestId('decision-task-instructions')).not.toHaveAttribute('tabindex');
        expect(screen.getByTestId('decision-task-good-when')).not.toHaveAttribute('tabindex');
        unmount();
      }
    });

    it('counts wrapped lines: a line of 35 columns takes two', () => {
      const wrapped = withFields(
        Array(Math.ceil((V + 1) / 2)).fill('y'.repeat(C + 1)).join('\n'),
        Array(Math.floor(V / 2)).fill('y'.repeat(C + 1)).join('\n'),
      );
      for (const text of [queueText(wrapped), cardText(wrapped)]) expect(noteCount(text)).toBe(1);
    });

    it('counts a wide character as two columns: CJK fills the box at half the characters', () => {
      // 273 ideographs are 546 columns, seventeen lines; 273 narrow characters are nine.
      const cjk = withFields(ideographs((V * C) / 2 + 1), 'z'.repeat((V * C) / 2 + 1));
      for (const text of [queueText(cjk), cardText(cjk)]) expect(noteCount(text)).toBe(1);
      // The review's case: one line of 700 ideographs.
      const long = withFields(ideographs(700), 'Inbox at zero.');
      for (const text of [queueText(long), cardText(long)]) expect(noteCount(text)).toBe(1);
      // An emoji is wide too.
      const emoji = withFields(
        Array.from({ length: (V * C) / 2 + 1 }, () => String.fromCodePoint(0x1f600)).join(''),
        'Inbox at zero.',
      );
      for (const text of [queueText(emoji), cardText(emoji)]) expect(noteCount(text)).toBe(1);
    });

    it('treats CR and CRLF as line breaks too', () => {
      const cr = withFields(lines(V + 1, '\r'), lines(V + 1, '\r\n'));
      for (const text of [queueText(cr), cardText(cr)]) expect(noteCount(text)).toBe(2);
    });

    it('not for a field that fits: V lines, or one line of V × C columns', () => {
      const fits = withFields(lines(V), 'z'.repeat(V * C));
      for (const text of [queueText(fits), cardText(fits)]) expect(noteCount(text)).toBe(0);
      const justOver = withFields(lines(V), 'z'.repeat(V * C + 1));
      for (const text of [queueText(justOver), cardText(justOver)]) expect(noteCount(text)).toBe(1);
      for (const text of [queueText(held), cardText(held)]) expect(noteCount(text)).toBe(0);
    });

    describe('where the browser lays the box out', () => {
      const layout = { scroll: 0, client: 0 };
      let resized: (() => void)[] = [];
      beforeEach(() => {
        layout.scroll = 0;
        layout.client = 0;
        resized = [];
        vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => layout.scroll);
        vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => layout.client);
        // A callback counts only while its observer watches something.
        vi.stubGlobal(
          'ResizeObserver',
          class {
            constructor(private readonly callback: () => void) {}
            observe() {
              resized.push(this.callback);
            }
            unobserve() {}
            disconnect() {
              resized = resized.filter((callback) => callback !== this.callback);
            }
          },
        );
      });
      afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
      });
      const short = withFields('Keep the queue empty.', 'Inbox at zero.');

      it('a short text whose box overflows says so: the layout is enough', () => {
        layout.scroll = 400;
        layout.client = 320;
        for (const text of [queueText(short), cardText(short)]) expect(noteCount(text)).toBe(2);
      });

      it('a short text whose box doesn’t overflow says nothing, and a pixel of rounding isn’t overflow', () => {
        layout.scroll = 42;
        layout.client = 42;
        for (const text of [queueText(short), cardText(short)]) expect(noteCount(text)).toBe(0);
        layout.scroll = 43;
        for (const text of [queueText(short), cardText(short)]) expect(noteCount(text)).toBe(0);
      });

      it('checks again when the box resizes, as a narrower window wraps the text', () => {
        layout.scroll = 42;
        layout.client = 42;
        const { container, unmount } = render(both(short)[1]!);
        expect(noteCount(container.textContent ?? '')).toBe(0);
        expect(resized.length).toBeGreaterThan(0);
        layout.scroll = 400;
        layout.client = 320;
        act(() => {
          for (const callback of resized) callback();
        });
        expect(noteCount(container.textContent ?? '')).toBe(2);
        // Unmounted, the box is watched no more.
        unmount();
        expect(resized).toEqual([]);
      });

      it('without ResizeObserver it still measures once, and the estimate still decides', () => {
        vi.stubGlobal('ResizeObserver', undefined);
        layout.scroll = 400;
        layout.client = 320;
        for (const text of [queueText(short), cardText(short)]) expect(noteCount(text)).toBe(2);
        layout.scroll = 0;
        layout.client = 0;
        const tall = withFields(lines(V + 1), 'Inbox at zero.');
        for (const text of [queueText(tall), cardText(tall)]) expect(noteCount(text)).toBe(1);
      });
    });
  });

  it('says when a field was cut, in both renderers', () => {
    const cut = decisionFixture({ ...held, task: { ...task, instructions: { text: 'Keep the queue', truncated: true } } });
    expect(queueText(cut)).toContain(DECISION_TASK_TRUNCATED);
    expect(cardText(cut)).toContain(DECISION_TASK_TRUNCATED);
    expect(queueText(held)).not.toContain(DECISION_TASK_TRUNCATED);
    expect(cardText(held)).not.toContain(DECISION_TASK_TRUNCATED);
  });

  it('a change shows only what it changes', () => {
    const change = decisionFixture({
      summary: 'Wants to change a task',
      routineOperation: 'routine_update',
      task: {
        action: 'change',
        kind: null,
        name: null,
        instructions: null,
        goodWhen: { text: 'Inbox at zero.', truncated: false },
        checksIn: null,
      },
    });
    for (const ui of both(change)) {
      const { unmount } = render(ui);
      const block = screen.getByTestId('decision-task');
      expect(block.textContent).toContain(DECISION_TASK_HEADING_CHANGE);
      expect(block.textContent).not.toContain(DECISION_TASK_HEADING_START);
      expect([...block.querySelectorAll('dt')].map((dt) => dt.textContent)).toEqual([DECISION_TASK_GOOD_WHEN_LABEL]);
      expect(screen.getByTestId('decision-task-good-when').textContent).toBe('Inbox at zero.');
      expect(screen.queryByTestId('decision-task-instructions')).toBeNull();
      unmount();
    }
  });

  it('a row with no task draws no block', () => {
    const plain = decisionFixture();
    for (const ui of both(plain)) {
      const { container, unmount } = render(ui);
      expect(container.querySelector('[data-testid="decision-task"]')).toBeNull();
      unmount();
    }
    expect(queueText(plain)).not.toContain(DECISION_TASK_GOOD_WHEN_LABEL);
    expect(cardText(plain)).not.toContain(DECISION_TASK_GOOD_WHEN_LABEL);
  });
});

describe('TASK-948 — both renderers say which kind of task is proposed', () => {
  const base: NonNullable<Decision['task']> = {
    action: 'start',
    kind: 'get-done',
    name: 'Move the help docs',
    instructions: { text: 'Move every article.', truncated: false },
    goodWhen: { text: 'Every article is moved.', truncated: false },
    checksIn: 'Runs every hour',
  };
  const held = (task: NonNullable<Decision['task']>) =>
    decisionFixture({ summary: 'Wants to start a task', routineOperation: 'routine_create', task });
  const terms = () => [...screen.getByTestId('decision-task').querySelectorAll('dt')].map((dt) => dt.textContent);

  it('names the kind first, in its own words', () => {
    for (const [kind, label] of [
      ['get-done', 'Get something done'],
      ['stay-on-top', 'Stay on top of something'],
    ] as const) {
      for (const ui of both(held({ ...base, kind }))) {
        const { unmount } = render(ui);
        const term = screen.getByText(DECISION_TASK_KIND_LABEL, { selector: 'dt' });
        expect(term.nextElementSibling?.textContent).toBe(label);
        expect(terms()[0]).toBe(DECISION_TASK_KIND_LABEL);
        expect(terms()[1]).toBe(DECISION_TASK_NAME_LABEL);
        unmount();
      }
    }
  });

  it('draws no Kind row when the host sent none', () => {
    for (const ui of both(held({ ...base, kind: null }))) {
      const { unmount } = render(ui);
      expect(terms()).not.toContain(DECISION_TASK_KIND_LABEL);
      unmount();
    }
  });

  it('draws no Kind row for a kind it has no words for', () => {
    const odd = { ...base, kind: 'brand-new' } as unknown as NonNullable<Decision['task']>;
    for (const ui of both(held(odd))) {
      const { unmount } = render(ui);
      expect(terms()).not.toContain(DECISION_TASK_KIND_LABEL);
      unmount();
    }
  });
});

describe('TASK-956 — both renderers say what changing a task’s kind clears', () => {
  it('a held kind change, worded by @ax/decisions, reaches both surfaces whole', () => {
    // The plugin's own words for a held `routine_update` whose patch sets `kind`.
    const text = decisionText({
      capability: null,
      toolName: 'routine_update',
      routineTask: 'change',
      routineSetsKind: true,
    });
    const now = new Date().toISOString();
    const held: Parameters<typeof toWireDecision>[0] = {
      id: 'd-kind',
      agentId: 'scheduler',
      ownerUserId: 'u1',
      conversationId: 'c1',
      kind: 'action',
      attendance: 'attended',
      status: 'pending',
      call: {
        id: 'tu1',
        name: 'routine_update',
        input: {
          requestId: 'r1',
          routineId: 'rtn_a',
          expectedRevision: 'rev_a',
          patch: {
            kind: 'get-done',
            name: 'Ship the docs',
            promptBody: 'Move every article.',
            goodWhen: 'Every article is live.',
          },
        },
      },
      callFingerprint: 'sha256:abcdef',
      ruleId: null,
      irreversible: false,
      freshness: null,
      summary: text.summary,
      detail: text.detail,
      preview: null,
      primaryLabel: text.primaryLabel,
      secondaryLabel: text.secondaryLabel,
      ghostLabel: text.ghostLabel,
      approvedText: text.approvedText,
      dismissedText: text.dismissedText,
      createdAt: now,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      resolvedAt: null,
      staleReason: null,
      consumedAt: null,
      replayDueAt: null,
      replayClaimedAt: null,
      replayedAt: null,
      replayError: null,
    };
    const projected = toWireDecision(held);
    expect(projected.detail).toBe(text.detail); // whole, through the 400-character fence
    for (const shown of [queueText(projected), cardText(projected)]) {
      expect(shown).toContain(ROUTINE_KIND_CHANGE_SENTENCE);
    }
  });
});

describe('TASK-932 — both renderers name the task a check-in raised it in', () => {
  const CHECK_IN = { routineId: 't1', taskName: 'Zero open support tickets' };
  const CHECKED = ' · checked against: Thursday 9:30 still free for both of you';

  it('the queue row and the in-thread card say the same line', () => {
    const d = decisionFixture({ checkIn: CHECK_IN });
    for (const text of [queueText(d), cardText(d)]) {
      expect(text).toContain(`Held during a check-in on “Zero open support tickets”${CHECKED}`);
      expect(text).not.toContain('unattended run');
    }
  });

  it('draws the task name as text', () => {
    const name = '<img src=x onerror=alert(1)> **Zero** _open_';
    const d = decisionFixture({ freshness: null, checkIn: { routineId: 't1', taskName: name } });
    const line = `Held during a check-in on “${name}”`;
    const ui = [
      <DecisionRow
        key="row"
        decision={d}
        agent={agent}
        expanded
        onToggle={vi.fn()}
        onOpenAgent={vi.fn()}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={vi.fn()}
      />,
      <ApprovalCard key="card" decision={d} onApprove={vi.fn()} onDismiss={vi.fn()} onUndo={vi.fn()} />,
    ];
    for (const el of ui) {
      const { container, unmount } = render(el);
      expect(screen.getByText(line)).toBeInTheDocument();
      expect(container.querySelector('img, strong, em')).toBeNull();
      unmount();
    }
  });

  it('wraps a long task name in the provenance line, in both renderers', () => {
    // The server fences a check-in's task name at the routine name's cap, and a name that long can be one unbroken
    // run. It has to wrap inside the row or the card, not push them wider than a phone. A check-in's line doesn't say
    // the agent's name, so the card's default name changes nothing.
    const name = 'n'.repeat(ROUTINE_NAME_MAX_CHARS);
    const d = decisionFixture({ checkIn: { routineId: 't1', taskName: name } });
    const line = decisionProvenance(d, agent.name);
    expect(line).toContain(name);
    for (const ui of both(d)) {
      const { unmount } = render(ui);
      expect(screen.getByText(line)).toHaveClass('ax-break-words');
      unmount();
    }
  });
});

describe('a fire-now, before and while it waits (TASK-941)', () => {
  const words = decisionText({ capability: 'run a routine now', toolName: 'routine_fire_now' });
  const fireNow = (over: Partial<Decision> = {}): Decision =>
    decisionFixture({
      routineOperation: 'routine_fire_now', irreversible: true, freshness: null,
      summary: words.summary, detail: words.detail, primaryLabel: words.primaryLabel,
      secondaryLabel: words.secondaryLabel, ghostLabel: words.ghostLabel,
      approvedText: words.approvedText, dismissedText: words.dismissedText,
      ...over,
    });
  const answered = (over: Partial<Decision>): Decision =>
    fireNow({
      status: 'executed', resolvedAt: new Date().toISOString(), undoable: true,
      approvalScope: 'once', consentDeliveryState: 'none', routineOutcome: null, ...over,
    });

  it('asks in its own words, in both places', () => {
    for (const text of [queueText(fireNow()), cardText(fireNow())]) {
      expect(text).toContain('Wants to run a routine now');
      expect(text).toContain(ROUTINE_FIRE_NOW_DETAIL);
      expect(text).not.toContain('Review the proposed routine change');
    }
  });

  it('in its undo window, says it is about to go ahead and offers Undo, in both places', () => {
    const waiting = answered({ pendingUntil: new Date(Date.now() + 9_000).toISOString() });
    for (const text of [queueText(waiting), cardText(waiting)]) {
      expect(text).toContain(DECISION_GOING_OUT);
      expect(text).toContain(DECISION_GOING_OUT_NOTE);
      // The button, not the note: the note says "Undo stops it before it runs" too.
      expect(text).toMatch(/Undo · \d+s/);
      expect(text).not.toContain('has not completed');
      expect(text).not.toContain('checking its outcome');
      expect(text).not.toContain(words.approvedText);
    }
  });

  it('after the window and before its outcome, says it is going ahead, in both places', () => {
    const going = answered({
      resolvedAt: new Date(Date.now() - 11_000).toISOString(),
      pendingUntil: new Date(Date.now() - 1_000).toISOString(),
      undoable: false,
    });
    for (const text of [queueText(going), cardText(going)]) {
      expect(text).toContain(DECISION_UNDERWAY);
      expect(text).toContain(DECISION_UNDERWAY_NOTE);
      expect(text).not.toContain(DECISION_GOING_OUT);
      expect(text).not.toContain('has not completed');
    }
  });

  it('turns from about to go ahead into going ahead on its own clock', () => {
    vi.useFakeTimers();
    try {
      const waiting = answered({ pendingUntil: new Date(Date.now() + 10_000).toISOString() });
      const { container } = render(
        <DecisionRow
          decision={waiting}
          agent={agent}
          expanded={false}
          onToggle={vi.fn()}
          onOpenAgent={vi.fn()}
          onApprove={vi.fn()}
          onDismiss={vi.fn()}
          onUndo={vi.fn()}
        />,
      );
      expect(container.textContent).toContain(DECISION_GOING_OUT);
      act(() => {
        vi.advanceTimersByTime(11_000);
      });
      expect(container.textContent).toContain(DECISION_UNDERWAY);
      expect(container.textContent).not.toContain(DECISION_GOING_OUT);
    } finally {
      vi.useRealTimers();
    }
  });
});

/*
  S7b-3 moves both renderers onto package parts and onto shared decision parts. What each one says, in what order,
  and the order of its controls are function, not look: these are pinned on today's DOM first, and the move has to
  keep them green.

  Each renderer keeps its own head. The card reads question, detail, stale lead; the Today row reads title, stale lead,
  detail. From the preview down, both read the same.
*/
describe('S7b-3 — each renderer keeps its order', () => {
  // `expectInOrder` measures each part at its FIRST occurrence, so every part below appears only once before its own
  // place. These strings are chosen for that: don't swap them for the file's other fixtures.
  const STALE = 'Thursday 9:30 was booked.';
  const NOTICE = 'We could not reach the server.';
  // The TASK-906 fixture's shape.
  const TASK = {
    action: 'start',
    kind: 'stay-on-top',
    name: 'Zero open tickets',
    instructions: { text: 'Check the queue.', truncated: false },
    goodWhen: { text: 'Inbox empty.', truncated: false },
    checksIn: 'Runs every hour',
  } as const;
  const REQUEST = { tool: 'calendar.move', input: '{"to":"Thu 9:30"}', truncated: false };
  const CHECK_IN = { routineId: 'rtn_walk', taskName: 'Walk brief' };
  const d = decisionFixture({
    status: 'stale',
    staleReason: STALE,
    approvalScopes: ['once', 'agent-routines'],
    preview: { meta: 'To: Marcus', body: 'Moving our 1:1 to Thursday 9:30.' },
    task: TASK,
    request: REQUEST,
    checkIn: CHECK_IN,
  });
  /** A fresh question that offers Always Allow, with a preview, so the card can offer "Edit first". */
  const asked = (over: Partial<Decision> = {}) =>
    decisionFixture({ approvalScopes: ['once', 'agent-routines'], preview: { meta: '', body: 'b' }, ...over });
  /** The `li` the Today row draws: the row box and its `below`. */
  const rowOf = (id: string) => {
    const li = screen.getByTestId(`decision-${id}`).closest('li');
    if (li === null) throw new Error(`decision-${id} is not inside a list row`);
    return li;
  };

  it('the card reads question, detail, stale lead, preview, task, request, provenance, expiry and notice, then its answers and the hint', () => {
    render(
      <ApprovalCard
        decision={d}
        agentName="Scheduler"
        notice={NOTICE}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={vi.fn()}
      />,
    );
    // The card's own scope, so its live regions can't interfere (they are empty at mount anyway).
    expectInOrder(screen.getByTestId('approval-d-marcus').textContent ?? '', [
      d.summary,
      d.detail,
      DECISION_STALE_LEAD,
      STALE,
      DECISION_STALE_ADVICE,
      'To: Marcus',
      'Moving our 1:1 to Thursday 9:30.',
      DECISION_TASK_HEADING_START,
      DECISION_REQUEST_HEADING,
      decisionProvenance(d, 'Scheduler'),
      'If nobody answers',
      NOTICE,
      'Move it anyway',
      'Always Allow',
      'Leave it',
      `${DECISION_NOTHING_YET}.`,
    ]);
  });

  it('the Today row reads its title, stale lead, detail, preview, task, request, provenance, expiry and notice, then its controls', () => {
    render(
      <DecisionRow
        decision={d}
        agent={agent}
        expanded
        onToggle={vi.fn()}
        onOpenAgent={vi.fn()}
        onNavigate={vi.fn()}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={vi.fn()}
        notice={NOTICE}
      />,
    );
    expectInOrder(rowOf('d-marcus').textContent ?? '', [
      DECISION_STALE_SUMMARY,
      'Scheduler',
      DECISION_STALE_LEAD,
      STALE,
      d.detail,
      'To: Marcus',
      'Moving our 1:1 to Thursday 9:30.',
      DECISION_TASK_HEADING_START,
      DECISION_REQUEST_HEADING,
      decisionProvenance(d, 'Scheduler'),
      'If nobody answers',
      NOTICE,
      'Move it anyway',
      'Always Allow',
      'Pick another time',
      'Leave it',
      DECISION_NOTHING_YET,
      'Open task',
      'Open Scheduler',
    ]);
  });

  it('each receipt keeps its order: the card reads line, Undo, note, notice; the row reads line, note, Undo, notice', () => {
    // A deferred action inside its undo window, so the receipt has a note and Undo, and a refused undo's notice. The
    // note says "Undo" too, so the button is found by its own "Undo · ".
    const answered = resolvedFixture('executed', {
      irreversible: true,
      pendingUntil: new Date(Date.now() + 10_000).toISOString(),
    });
    const { unmount } = render(
      <ApprovalCard
        decision={answered}
        notice={DECISION_UNDO_TOO_LATE}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={vi.fn()}
      />,
    );
    expectInOrder(screen.getByTestId('approval-d-marcus').textContent ?? '', [
      DECISION_GOING_OUT,
      'Undo · ',
      DECISION_GOING_OUT_NOTE,
      DECISION_UNDO_TOO_LATE,
    ]);
    unmount();

    render(
      <DecisionRow
        decision={answered}
        agent={agent}
        expanded
        onToggle={vi.fn()}
        onOpenAgent={vi.fn()}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={vi.fn()}
        notice={DECISION_UNDO_TOO_LATE}
      />,
    );
    expectInOrder(rowOf('d-marcus').textContent ?? '', [
      DECISION_GOING_OUT,
      DECISION_GOING_OUT_NOTE,
      'Undo · ',
      DECISION_UNDO_TOO_LATE,
    ]);
  });

  it('the stale box a click lands on reads the sentence the region says, in both renderers', () => {
    // `openNote` speaks the lead, the reason and the advice joined by single spaces. The box shows the same words.
    for (const ui of both(decisionFixture({ status: 'stale', staleReason: STALE }))) {
      const { unmount } = render(ui);
      const boxes = Array.from(document.querySelectorAll<HTMLElement>('[tabindex="-1"]')).filter((el) =>
        (el.textContent ?? '').includes(STALE),
      );
      expect(boxes).toHaveLength(1);
      expect(boxes[0]!.textContent).toBe(`${DECISION_STALE_LEAD} ${STALE} ${DECISION_STALE_ADVICE}`);
      unmount();
    }
  });

  it('the card’s controls, in order: the primary (or "… anyway"), Always Allow, Edit first, the ghost', () => {
    const card = (decision: Decision) => (
      <ApprovalCard
        decision={decision}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={vi.fn()}
        onEdit={vi.fn(async () => {})}
      />
    );
    const buttons = () => screen.getAllByRole('button').map((b) => b.textContent);

    const { unmount } = render(card(asked({ attendance: 'attended' })));
    expect(buttons()).toEqual(['Move it', 'Always Allow', 'Edit first', 'Leave it']);
    unmount();

    // Stale: the primary says "anyway", and the card offers no "Edit first".
    render(card(asked({ attendance: 'attended', status: 'stale', staleReason: STALE })));
    expect(buttons()).toEqual(['Move it anyway', 'Always Allow', 'Leave it']);
  });

  it('the row’s controls, in order: title, primary, Always Allow, secondary, ghost, Open task, Open agent', () => {
    // Unattended, the default: a check-in row is never anything else. The row's controls don't depend on it.
    const row = asked({ checkIn: CHECK_IN });
    render(
      <DecisionRow
        decision={row}
        agent={agent}
        expanded
        onToggle={vi.fn()}
        onOpenAgent={vi.fn()}
        onNavigate={vi.fn()}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={vi.fn()}
      />,
    );
    expect(Array.from(rowOf('d-marcus').querySelectorAll('button, a[href]'), (e) => e.textContent)).toEqual([
      row.summary,
      'Move it',
      'Always Allow',
      'Pick another time',
      'Leave it',
      'Open task',
      'Open Scheduler',
    ]);
  });
});

/*
  Every string on a decision comes from a person, a model or a third-party tool, by way of the server, and S7b-3 moves
  both renderers onto package parts. None of it may become an element or an attribute on the way: not markup, not a
  markdown link or bold, and not an `aria-label`. Each copy is tagged with its field, so a missing one says which.
*/
describe('S7b-3 — every field it was handed stays text', () => {
  const HOSTILE = '<img src=x onerror=alert(1)> [x](javascript:alert(1)) **b**';
  const as = (field: string) => `${field}: ${HOSTILE}`;
  const fields = {
    summary: as('summary'),
    detail: as('detail'),
    staleReason: as('stale reason'),
    preview: { meta: as('preview meta'), body: as('preview body') },
    approvedText: as('approved'),
    dismissedText: as('dismissed'),
  } satisfies Partial<Decision>;
  const NOTICE = as('notice');
  const BODY = ['detail', 'preview meta', 'preview body', 'notice'];
  /** What each renderer draws in each state. The stale row's title is our own sentence, so it shows no summary. */
  const cases: { state: string; d: Decision; row: string[]; card: string[] }[] = [
    { state: 'open', d: decisionFixture(fields), row: ['summary', ...BODY], card: ['summary', ...BODY] },
    {
      state: 'stale',
      d: decisionFixture({ ...fields, status: 'stale' }),
      row: ['stale reason', ...BODY],
      card: ['summary', 'stale reason', ...BODY],
    },
    { state: 'approved', d: resolvedFixture('executed', fields), row: ['approved', 'notice'], card: ['approved', 'notice'] },
    { state: 'dismissed', d: resolvedFixture('dismissed', fields), row: ['dismissed', 'notice'], card: ['dismissed', 'notice'] },
  ];

  it('draws every field it was handed as text, in both renderers, open and answered', () => {
    for (const c of cases) {
      const renderers = [
        {
          name: 'row',
          shown: c.row,
          ui: (
            <DecisionRow
              decision={c.d}
              agent={agent}
              expanded
              onToggle={vi.fn()}
              onOpenAgent={vi.fn()}
              onApprove={vi.fn()}
              onDismiss={vi.fn()}
              onUndo={vi.fn()}
              notice={NOTICE}
            />
          ),
        },
        {
          name: 'card',
          shown: c.card,
          ui: (
            <ApprovalCard decision={c.d} notice={NOTICE} onApprove={vi.fn()} onDismiss={vi.fn()} onUndo={vi.fn()} />
          ),
        },
      ];
      for (const r of renderers) {
        const at = `${r.name}, ${c.state}`;
        const { container, unmount } = render(r.ui);
        expect(container.querySelector('img, [src], [style], a[href^="javascript"]'), at).toBeNull();
        for (const field of r.shown) expect(container.textContent, `${at}: ${field}`).toContain(as(field));
        const carrying = (attribute: string) =>
          Array.from(container.querySelectorAll(`[${attribute}]`)).filter((el) =>
            (el.getAttribute(attribute) ?? '').includes('onerror'),
          );
        expect(carrying('aria-label'), at).toEqual([]);
        // The one `title` is ListRow's own contract for an actionable title: one line on screen, the whole of it in
        // `title` (since S5a). Only the open row's title is the summary.
        expect(carrying('title'), at).toEqual(
          r.name === 'row' && c.state === 'open' ? [screen.getByRole('button', { name: fields.summary })] : [],
        );
        unmount();
      }
    }
  });
});
