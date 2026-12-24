/**
 * ANSWERING A CONSENT SURFACE MUST NOT DROP FOCUS ON `<body>` (TASK-427).
 *
 * Found by a manual-acceptance walk. Resolving a grant or a decision replaced
 * the controls with a receipt, the focused button went with them, and the
 * browser's answer to that is `<body>` — the top of the document. The receipt
 * carries a TEN-SECOND Undo (`UNDO_WINDOW_MS`), so from `<body>` on a real page
 * the only control that can take back an irreversible action was roughly ten
 * blind Tabs away and the window shut before it could be reached. That is why
 * these tests assert REACHABILITY and not merely "focus moved": a landing that
 * still leaves Undo ten Tabs out fixes nothing.
 *
 * THE FOUR SITES THE WALK MEASURED, each with its own case below:
 *
 *   1. `ApprovalCard` — yes, in-thread.
 *   2. `ApprovalCard` — no, in-thread.
 *   3. `DecisionRow` — yes, in the Today queue.
 *   4. the host grant's "Not now" — on `GrantRow`, the workspace's renderer
 *      of it. (There used to be a second renderer, the chat tree's
 *      `PermissionCard`, pinned here too until TASK-360 deleted it.)
 *
 * AND UNDO HAS TWO ENDINGS. It can succeed — the row goes back to `pending` —
 * or the server can REFUSE it, because the window shut between the click and
 * the request landing. A refusal is the one case where a notice arrives on a
 * row that is already RESOLVED, so an outcome-first key would never notice it.
 * Both endings are driven below.
 *
 * AND TAKING IT BACK IS AN ANSWER TOO. Undo inside the window returns the row
 * to `pending` (`decisions/machine.ts`), so the receipt AND the Undo button
 * both unmount — the classic way to strand focus, on the one control this
 * whole change exists to make reachable. The full keyboard journey is driven
 * below: approve, land on the receipt, Tab to Undo, press it, land on the
 * question.
 *
 * AND THE ANSWER THAT IS NOT A RESOLUTION. Approving a row whose freshness
 * guard trips does NOT resolve it: `decisions/machine.ts` hands back a row that
 * is still open, `status: 'stale'`, and the card re-opens as a question with a
 * new sentence at the top. No receipt, no Undo, controls still on screen — and
 * it is the PRIMARY action of a consent surface. Covered here for
 * `ApprovalCard` and `DecisionRow`, including twice in a row.
 *
 * THE DECOYS ARE THE POINT. Every harness here puts a handful of tabbable
 * elements BEFORE the card, the way a real page has a nav above its content.
 * Without them `<body>` and the right answer are indistinguishable — the card
 * is the only thing in the document, so Undo is one Tab from anywhere — and the
 * test would pass against the bug.
 *
 * WHAT THESE TESTS CANNOT SEE, stated so the coverage is not overread. In a
 * real browser, disabling the element that currently has focus blurs it to
 * `<body>` — which is how a `disabled={busy}` button loses focus the instant it
 * is clicked, before any receipt renders. jsdom does not model that (measured:
 * focus stays on the button across a `busy` re-render), so these harnesses
 * resolve synchronously and cannot distinguish "focus was restored after a trip
 * through `<body>`" from "focus never left". The END STATE is what is asserted,
 * and it is the same either way — but a failure path that restores nothing is
 * invisible here, which is why every branch that leaves a card on screen gets
 * an explicit case below rather than being argued about.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState, type ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AgentConversation } from '../AgentConversation';
import { ApprovalCard } from '../ApprovalCard';
import { DecisionRow } from '../DecisionRow';
import { GrantRow } from '../GrantRow';
import { TodayView } from '../TodayView';
import { decisionOutcome } from '../decision-copy';
import { decisionFixture, resolvedFixture } from './decision-fixture';
import { cardLanding, rowLanding } from './decision-landing';
import { grantLanding } from './grant-landing';
// The region the surfaces draw, not a copy of its attributes: the harnesses below test the real one.
import { ConsentRegion } from '@/composites/ConsentRegion';
import { grantKey, type WorkspaceGrant } from '@/lib/workspace-grant-store';
import { resetGrantDraftsForTest } from '@/lib/workspace-grant-drafts';
import {
  GRANT_CONNECT_LABEL,
  GRANT_NOT_RESUMED,
  GRANT_NOT_RESUMED_BUSY,
  GRANT_NOT_RESUMED_DISMISS,
  GRANT_NOT_RESUMED_ELSEWHERE,
  GRANT_REJECT_LABEL,
  HOST_ALLOW_ALWAYS_LABEL,
  HOST_ALLOW_ONCE_LABEL,
} from '@/lib/grant-copy';
import { toast } from '@project-ax/ui';
import type { Decision, WorkspaceAgent } from '@/lib/workspace-api';
import type { TaskRow } from '@/lib/workspace-types';
import type { GrantResume } from '@/lib/workspace-resume';
import type { PermissionRequest } from '@/server/types';

/* ------------------------------------------------------------------ *
 * Reachability
 * ------------------------------------------------------------------ */

/**
 * Everything a Tab press can land on, in document order.
 *
 * Deliberately crude — it is not a full `tabbable` implementation and does not
 * need to be. jsdom computes no layout, so visibility cannot be consulted; what
 * it CAN do faithfully is document order and the two exclusions that decide
 * this question, `disabled` and `tabindex="-1"`.
 */
function tabbables(root: ParentNode = document.body): HTMLElement[] {
  const sel = 'a[href], button, input, select, textarea, [tabindex]';
  return Array.from(root.querySelectorAll<HTMLElement>(sel)).filter(
    (el) => !el.hasAttribute('disabled') && el.getAttribute('tabindex') !== '-1',
  );
}

/**
 * How many Tab presses separate the CURRENTLY FOCUSED element from `target`.
 *
 * This is the property the card is actually about. On `<body>` the count is
 * every tabbable on the page that precedes the control; from the receipt it is
 * 1. `Infinity` when the target is not ahead of focus at all.
 *
 * A DESCENDANT of the focused element reports `FOLLOWING` too, so checking that
 * one bit is enough to catch Undo INSIDE the outcome container. (The DOM sets
 * `CONTAINED_BY` alongside it; this filter does not need to ask for it, and
 * deliberately does not.) That is exactly the tab order being measured: moving
 * on from a `tabIndex={-1}` container goes into its own children first, which
 * is how Undo ends up one Tab from the outcome line.
 */
function tabsToReach(target: HTMLElement): number {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return Number.POSITIVE_INFINITY;
  const ahead = tabbables().filter(
    (el) =>
      el !== active &&
      (active.compareDocumentPosition(el) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
        0,
  );
  const i = ahead.indexOf(target);
  return i < 0 ? Number.POSITIVE_INFINITY : i + 1;
}

/** Roughly the nav a real page puts above the card — see the file header. */
function Decoys(): ReactNode {
  return (
    <nav>
      {['Home', 'Agents', 'Today', 'Files', 'Memory', 'Settings'].map((n) => (
        <button key={n} type="button">
          {n}
        </button>
      ))}
    </nav>
  );
}

const DECOY_COUNT = 6;

/* ------------------------------------------------------------------ *
 * Fixtures
 * ------------------------------------------------------------------ */

const quill: WorkspaceAgent = {
  id: 'scheduler',
  name: 'Quill',
  state: 'resting',
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

const hostReq: PermissionRequest = {
  kind: 'host',
  host: 'api.linear.app',
  sessionId: 's-1',
};

const skillReq: PermissionRequest = {
  kind: 'skill',
  skillId: 'linear-issues',
  description: 'File and read Linear issues',
  hosts: ['api.linear.app'],
  slots: [{ slot: 'api_key', kind: 'api-key' }],
};

/**
 * The in-thread card, driven the way `useConversationDecisions` drives it.
 * `start` is the row it opens on (the plain fixture by default).
 */
function ThreadHarness({ resolved, start = decisionFixture() }: { resolved: Decision; start?: Decision }) {
  const [d, setD] = useState<Decision>(start);
  return (
    <div>
      <Decoys />
      <ApprovalCard
        decision={d}
        onApprove={() => setD(resolved)}
        onDismiss={() => setD(resolved)}
        onUndo={vi.fn()}
      />
    </div>
  );
}

/** The Today row, driven the way `useDecisionQueue` drives it. `start` as for `ThreadHarness`. */
function QueueHarness({ resolved, start = decisionFixture() }: { resolved: Decision; start?: Decision }) {
  const [d, setD] = useState<Decision>(start);
  return (
    <div>
      <Decoys />
      <DecisionRow
        decision={d}
        agent={quill}
        expanded
        onToggle={vi.fn()}
        onOpenAgent={vi.fn()}
        onApprove={() => setD(resolved)}
        onDismiss={() => setD(resolved)}
        onUndo={vi.fn()}
      />
    </div>
  );
}

const undoButton = () => screen.getByRole('button', { name: /Undo/ });

/**
 * The alert the PERSON sees on this row, by the sentence it carries.
 *
 * Since TASK-442 a decision card also mounts a permanently-present, empty
 * `sr-only` live region carrying `role="alert"` — that is what makes an answer
 * audible, and keeping it EMPTY until something changes is what makes it
 * audible safely (a live region inserted already holding its message is not
 * reliably announced). So "the alert on this card" stopped being a unique
 * query. The thing these cases are about is the `Notice` drawn for the notice and
 * the stale reason are drawn in — still there, still the focus landing, though
 * since TASK-535 without a role of its own (see below).
 *
 * It still pins uniqueness: two VISIBLE alerts on one row would mean focus had
 * a choice it could get wrong, which is the bug this file is for.
 */
function visibleAlert(text: string): HTMLElement {
  /*
    TASK-535: `DecisionRow`'s danger `Notice`s gave up their own `role="alert"` so the
    shared region is the one voice, so a role query no longer finds them. What
    these cases are about is the VISIBLE box focus can land on, so ask for the
    focus destinations (`tabIndex={-1}`) that carry the sentence.
  */
  const visible = Array.from(
    document.querySelectorAll<HTMLElement>('[tabindex="-1"]'),
  ).filter((el) => (el.textContent ?? '').includes(text));
  expect(visible).toHaveLength(1);
  // And only ONE danger box on the page, whatever it says — the uniqueness
  // the role query used to pin before the role went. The focus destination is,
  // or holds, the one danger box: the danger Notice (no live role of its own)
  // either takes the focus itself or sits in a focusable wrapper.
  const DANGER_BOX = '[class*="ax-bg-status-danger"]';
  expect(
    Array.from(document.querySelectorAll<HTMLElement>('[tabindex="-1"]')).filter(
      (el) => el.matches(DANGER_BOX) || el.querySelector(DANGER_BOX) !== null,
    ),
  ).toHaveLength(1);
  return visible[0]!;
}

afterEach(() => {
  vi.restoreAllMocks();
  // A key typed into one grant row must not be waiting in the next test's row (the drafts outlive the row on purpose,
  // TASK-389), and an answered host grant leaves a toast with a timer behind.
  resetGrantDraftsForTest();
  toast.dismissAll();
});

/* ------------------------------------------------------------------ *
 * 1 + 2 — ApprovalCard, in-thread
 * ------------------------------------------------------------------ */

describe('ApprovalCard — in-thread (sites 1 and 2)', () => {
  it('site 1: saying yes lands focus on the receipt, with Undo one Tab away', () => {
    const resolved = resolvedFixture('executed');
    render(<ThreadHarness resolved={resolved} />);

    const yes = screen.getByRole('button', { name: 'Move it' });
    yes.focus();
    fireEvent.click(yes);

    // The bug, stated plainly. On `main` this is the body element.
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(cardLanding('d-marcus'));
    // The landing is the receipt's own line: the words the person hears when focus arrives.
    expect(cardLanding('d-marcus').textContent).toContain(decisionOutcome(resolved, Date.now())!.line);
    // And the property that actually matters: the ten-second control is one
    // keystroke from where we were put. On `main` it was DECOY_COUNT + 1.
    expect(tabsToReach(undoButton())).toBe(1);
  });

  it('site 2: saying no lands focus on the receipt too', () => {
    const resolved = resolvedFixture('dismissed');
    render(<ThreadHarness resolved={resolved} />);

    const no = screen.getByRole('button', { name: 'Leave it' });
    no.focus();
    fireEvent.click(no);

    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(cardLanding('d-marcus'));
    expect(cardLanding('d-marcus').textContent).toContain(decisionOutcome(resolved, Date.now())!.line);
    expect(tabsToReach(undoButton())).toBe(1);
  });

  it('Always Allow lands on the receipt, like the primary answer', () => {
    // A second yes, on a button of its own, so it has to arm the landing too.
    const scopes: Decision['approvalScopes'] = ['once', 'agent-routines'];
    render(
      <ThreadHarness
        start={decisionFixture({ approvalScopes: scopes })}
        resolved={resolvedFixture('executed', { approvalScopes: scopes, approvalScope: 'agent-routines' })}
      />,
    );

    const always = screen.getByRole('button', { name: 'Always Allow' });
    always.focus();
    fireEvent.click(always);

    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(cardLanding('d-marcus'));
    expect(tabsToReach(undoButton())).toBe(1);
  });

  it('measures what the bug cost: from <body> the same Undo is many Tabs out', () => {
    // The counter-measurement, so the numbers above are not taken on faith.
    // This is precisely the state `main` left the page in.
    render(<ThreadHarness resolved={resolvedFixture('executed')} />);
    fireEvent.click(screen.getByRole('button', { name: 'Move it' }));
    (document.activeElement as HTMLElement | null)?.blur();

    expect(document.activeElement).toBe(document.body);
    expect(tabsToReach(undoButton())).toBe(DECOY_COUNT + 1);
  });

  it('an ATTENDED decision has no Undo to reach, and still gets the receipt', () => {
    // The deferral predicate is `!attended && hasExecutor && irreversible`, so
    // an attended row is handed straight back to the agent with no grace
    // period — `undoable` is false and there is no button. The landing is not
    // pointless there: it is the only place the outcome sentence is announced,
    // and the alternative is still `<body>`.
    const resolved = resolvedFixture('executed', {
      attendance: 'attended',
      undoable: false,
    });
    render(<ThreadHarness resolved={resolved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Move it' }));

    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();
    expect(document.activeElement).toBe(cardLanding('d-marcus'));
    expect(cardLanding('d-marcus').textContent).toContain(decisionOutcome(resolved, Date.now())!.line);
  });

  it('the whole keyboard journey: approve \u2192 receipt \u2192 Tab \u2192 Undo \u2192 question', () => {
    /*
      The end-to-end version of this card, and the one path that must not
      strand anybody: undoing returns the row to `pending`, which unmounts the
      receipt AND the Undo button the person was standing on. Without a landing
      they are on `<body>` in front of a re-opened question — having used the
      exact control this change exists to make reachable.
    */
    function UndoableHarness() {
      const open = decisionFixture();
      const [d, setD] = useState<Decision>(open);
      return (
        <div>
          <Decoys />
          <ApprovalCard
            decision={d}
            onApprove={() => setD(resolvedFixture('executed'))}
            onDismiss={vi.fn()}
            // What the server really answers an undo with: the original,
            // open, unresolved row (`machine.ts` \u2192 status 'pending').
            onUndo={() => setD(open)}
          />
        </div>
      );
    }
    render(<UndoableHarness />);

    const yes = screen.getByRole('button', { name: 'Move it' });
    yes.focus();
    fireEvent.click(yes);

    // One Tab from here reaches Undo \u2014 the property the card is about.
    expect(tabsToReach(undoButton())).toBe(1);

    fireEvent.click(undoButton());

    // The row is a question again \u2014 and we are standing on it, not on <body>.
    expect(screen.getByRole('button', { name: 'Move it' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(cardLanding('d-marcus'));
    // The question's own words and nothing else, so landing reads the question back.
    expect(cardLanding('d-marcus').textContent).toBe(decisionFixture().summary);
  });

  it('a REFUSED undo focuses the line saying it was too late', () => {
    /*
      The second ending of Undo, and the one an outcome-first key cannot see:
      the server refuses (`DECISION_UNDO_TOO_LATE` — the window shut between
      the click and the request landing), so the row stays exactly as resolved
      as it was and the ONLY thing that changes is a red line. The Undo button
      is gone by then, so there is nothing left where the person was standing.
    */
    function RefusedUndoHarness() {
      const [notice, setNotice] = useState<string | null>(null);
      return (
        <div>
          <Decoys />
          <ApprovalCard
            decision={resolvedFixture('executed')}
            onApprove={vi.fn()}
            onDismiss={vi.fn()}
            onUndo={() => setNotice('That had already happened.')}
            notice={notice}
          />
        </div>
      );
    }
    render(<RefusedUndoHarness />);

    const undo = undoButton();
    undo.focus();
    fireEvent.click(undo);

    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toBe(
      'That had already happened.',
    );
    // Still resolved — the refusal changed nothing but the sentence.
    expect(screen.getByTestId('approval-d-marcus').dataset.status).toBe(
      'executed',
    );
  });

  it('approving into a STALE re-open focuses the sentence that says so', () => {
    // The guard tripped: nothing was executed, the row is still open, the
    // buttons are still there, and the only thing that changed is a line at
    // the top. There is no receipt to land on — and without this the person is
    // on `<body>` in front of a card that looks unchanged.
    render(
      <ThreadHarness
        resolved={decisionFixture({
          status: 'stale',
          staleReason: 'Thursday 9:30 is no longer free.',
          freshness: {
            kind: 'slot-etag',
            value: 'etag-moved',
            label: null,
          },
        })}
      />,
    );

    const yes = screen.getByRole('button', { name: 'Move it' });
    yes.focus();
    fireEvent.click(yes);

    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toContain(
      'Thursday 9:30 is no longer free.',
    );
    // Still a question, not a receipt — the controls are the proof.
    expect(screen.getByRole('button', { name: 'Move it anyway' })).toBeTruthy();
  });

  it('lands AGAIN when a second approve comes back stale a second time', () => {
    /*
      The case a boolean "does it have an answer yet" flag cannot serve: it
      only fires on the false-to-true edge, so the second stale answer in a row
      gets no landing at all. `useResolutionFocus` keys on the answer's TEXT
      instead, and the machine re-captures `freshness.value` on every trip of
      the guard (it has to, or approving again would bounce forever), so two
      consecutive stale answers can never carry the same key.
    */
    function TwiceStaleHarness() {
      const [d, setD] = useState<Decision>(decisionFixture());
      const staleAs = (value: string, why: string) =>
        decisionFixture({
          status: 'stale',
          staleReason: why,
          freshness: { kind: 'slot-etag', value, label: null },
        });
      return (
        <div>
          <Decoys />
          <ApprovalCard
            decision={d}
            onApprove={() =>
              setD(
                d.status === 'stale'
                  ? staleAs('etag-3', 'It moved again while you were reading.')
                  : staleAs('etag-2', 'Thursday 9:30 is no longer free.'),
              )
            }
            onDismiss={vi.fn()}
            onUndo={vi.fn()}
          />
        </div>
      );
    }
    render(<TwiceStaleHarness />);

    fireEvent.click(screen.getByRole('button', { name: 'Move it' }));
    expect(document.activeElement?.textContent).toContain(
      'Thursday 9:30 is no longer free.',
    );

    // Second go. Blur first, so a landing that never happens reads as `<body>`
    // rather than as the previous one still being in place.
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(screen.getByRole('button', { name: 'Move it anyway' }));

    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toContain(
      'It moved again while you were reading.',
    );
  });

  it('a receipt drawn on page load does NOT steal focus', () => {
    // `InThreadApprovals` renders the last ten seconds of settled rows above
    // the composer on every load. Grabbing focus for one nobody just acted on
    // would be this fix pointed the wrong way.
    render(
      <div>
        <Decoys />
        <ApprovalCard
          decision={resolvedFixture('executed')}
          onApprove={vi.fn()}
          onDismiss={vi.fn()}
          onUndo={vi.fn()}
        />
      </div>,
    );
    expect(document.activeElement).toBe(document.body);
  });

  it('a resolve that did NOT land focuses the notice instead of nothing', () => {
    // The POST failed, the row stays open, and the person is left standing on
    // `<body>` with an unread error behind them — the same bug, minus the
    // receipt. The notice is the card's answer, so it takes the focus.
    function FailHarness() {
      const [notice, setNotice] = useState<string | null>(null);
      return (
        <div>
          <Decoys />
          <ApprovalCard
            decision={decisionFixture()}
            onApprove={() => setNotice('We could not reach the server.')}
            onDismiss={vi.fn()}
            onUndo={vi.fn()}
            notice={notice}
          />
        </div>
      );
    }
    render(<FailHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Move it' }));

    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toBe(
      'We could not reach the server.',
    );
  });
});

/* ------------------------------------------------------------------ *
 * 3 — DecisionRow, in the Today queue
 * ------------------------------------------------------------------ */

describe('DecisionRow — the Today queue (site 3)', () => {
  it('site 3: saying yes lands focus on the receipt, with Undo one Tab away', () => {
    render(<QueueHarness resolved={resolvedFixture('executed')} />);

    const yes = screen.getByRole('button', { name: 'Move it' });
    yes.focus();
    fireEvent.click(yes);

    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(rowLanding('d-marcus'));
    expect(tabsToReach(undoButton())).toBe(1);
  });

  it('the row’s receipt lands on its own words', () => {
    // The landing is the receipt line itself, so landing on it reads out what happened. It used to be the status icon,
    // named by an `aria-label` copied from the line: words in an attribute, and nothing to read on the page.
    const resolved = resolvedFixture('executed');
    render(<QueueHarness resolved={resolved} />);
    expect(screen.getByTestId('decision-d-marcus')).toHaveAttribute('data-status', 'pending');

    fireEvent.click(screen.getByRole('button', { name: 'Move it' }));

    expect(screen.getByTestId('decision-d-marcus')).toHaveAttribute('data-status', 'executed');
    expect(document.activeElement).toBe(rowLanding('d-marcus'));
    expect(rowLanding('d-marcus').textContent).toBe(decisionOutcome(resolved, Date.now())!.line);
  });

  it('Always Allow lands on the receipt, like the primary answer', () => {
    const scopes: Decision['approvalScopes'] = ['once', 'agent-routines'];
    render(
      <QueueHarness
        start={decisionFixture({ approvalScopes: scopes })}
        resolved={resolvedFixture('executed', { approvalScopes: scopes, approvalScope: 'agent-routines' })}
      />,
    );

    const always = screen.getByRole('button', { name: 'Always Allow' });
    always.focus();
    fireEvent.click(always);

    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(rowLanding('d-marcus'));
    expect(tabsToReach(undoButton())).toBe(1);
  });

  it('a resolve that did NOT land focuses the row\u2019s notice box', () => {
    // `DecisionRow` draws its notice only while the row is expanded, so the ref
    // lands on a node the card's test never mounts and needs its own case —
    // dropping it there would otherwise pass on the card's test.
    function FailQueueHarness() {
      const [notice, setNotice] = useState<string | null>(null);
      return (
        <div>
          <Decoys />
          <DecisionRow
            decision={decisionFixture()}
            agent={quill}
            expanded
            onToggle={vi.fn()}
            onOpenAgent={vi.fn()}
            onApprove={() => setNotice('We could not reach the server.')}
            onDismiss={vi.fn()}
            onUndo={vi.fn()}
            notice={notice}
          />
        </div>
      );
    }
    render(<FailQueueHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Move it' }));

    expect(document.activeElement).toBe(visibleAlert('We could not reach the server.'));
    expect(document.activeElement).not.toBe(document.body);
  });

  it('a REFUSED undo on the queue row focuses the same line', () => {
    // Same second ending, on the queue row's receipt-branch notice.
    function RefusedUndoQueueHarness() {
      const [notice, setNotice] = useState<string | null>(null);
      return (
        <div>
          <Decoys />
          <DecisionRow
            decision={resolvedFixture('executed')}
            agent={quill}
            expanded
            onToggle={vi.fn()}
            onOpenAgent={vi.fn()}
            onApprove={vi.fn()}
            onDismiss={vi.fn()}
            onUndo={() => setNotice('That had already happened.')}
            notice={notice}
          />
        </div>
      );
    }
    render(<RefusedUndoQueueHarness />);

    fireEvent.click(undoButton());

    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toBe(
      'That had already happened.',
    );
    expect(screen.getByTestId('decision-d-marcus').dataset.status).toBe(
      'executed',
    );
  });

  it('undo re-opens the queue row and lands on the row\u2019s own question', () => {
    // Same journey on the queue row. Its question is the row's title button,
    // named for whose question it is and that it waits on a person; the question
    // itself (the summary) is in the same row. It keeps its place in the Tab
    // order because it is a real control.
    function UndoableQueueHarness() {
      const open = decisionFixture();
      const [d, setD] = useState<Decision>(open);
      return (
        <div>
          <Decoys />
          <DecisionRow
            decision={d}
            agent={quill}
            expanded
            onToggle={vi.fn()}
            onOpenAgent={vi.fn()}
            onApprove={() => setD(resolvedFixture('executed'))}
            onDismiss={vi.fn()}
            onUndo={() => setD(open)}
          />
        </div>
      );
    }
    render(<UndoableQueueHarness />);

    fireEvent.click(screen.getByRole('button', { name: 'Move it' }));
    expect(tabsToReach(undoButton())).toBe(1);

    fireEvent.click(undoButton());

    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    // Landing reads the question back: the control's name IS the question (TASK-427).
    const question = screen.getByRole('button', { name: 'Move your 1:1 with Marcus to Thursday 9:30?' });
    expect(document.activeElement).toBe(question);
    expect(question).toHaveAccessibleDescription(/^Quill, waiting on you · /);
    // The disclosure must stay reachable by Tab — `tabIndex={-1}` here would
    // buy the landing at the cost of the control.
    expect(
      (document.activeElement as HTMLElement).getAttribute('tabindex'),
    ).toBeNull();
  });

  it('approving into a STALE re-open focuses the row\u2019s stale box', () => {
    // Same answer-that-is-not-a-resolution as the in-thread card, on the queue
    // row, where the stale box is drawn only while the row is expanded.
    render(
      <QueueHarness
        resolved={decisionFixture({
          status: 'stale',
          staleReason: 'Thursday 9:30 is no longer free.',
          freshness: { kind: 'slot-etag', value: 'etag-moved', label: null },
        })}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Move it' }));

    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(visibleAlert('Thursday 9:30 is no longer free.'));
    expect(document.activeElement?.textContent).toContain(
      'Thursday 9:30 is no longer free.',
    );
    expect(screen.getByRole('button', { name: 'Move it anyway' })).toBeTruthy();
  });

  it('lands AGAIN when the queue row comes back stale a second time', () => {
    /*
      The queue row's twin of the in-thread twice-stale case, and NOT a
      duplicate: `open:${d.status}` already changes on pending -> stale, so a
      build with no stale branch in `answerKey` at all still passes the
      single-stale test above (measured — that mutant survived until this case
      existed). It is the SECOND stale in a row, where the status does not
      change, that the stale branch is actually load-bearing for.
    */
    function TwiceStaleQueueHarness() {
      const [d, setD] = useState<Decision>(decisionFixture());
      const staleAs = (value: string, why: string) =>
        decisionFixture({
          status: 'stale',
          staleReason: why,
          freshness: { kind: 'slot-etag', value, label: null },
        });
      return (
        <div>
          <Decoys />
          <DecisionRow
            decision={d}
            agent={quill}
            expanded
            onToggle={vi.fn()}
            onOpenAgent={vi.fn()}
            onApprove={() =>
              setD(
                d.status === 'stale'
                  ? staleAs('etag-3', 'It moved again while you were reading.')
                  : staleAs('etag-2', 'Thursday 9:30 is no longer free.'),
              )
            }
            onDismiss={vi.fn()}
            onUndo={vi.fn()}
          />
        </div>
      );
    }
    render(<TwiceStaleQueueHarness />);

    fireEvent.click(screen.getByRole('button', { name: 'Move it' }));
    expect(document.activeElement?.textContent).toContain(
      'Thursday 9:30 is no longer free.',
    );

    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(screen.getByRole('button', { name: 'Move it anyway' }));

    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toContain(
      'It moved again while you were reading.',
    );
  });

  it('saying no lands focus on the receipt as well', () => {
    render(<QueueHarness resolved={resolvedFixture('dismissed')} />);
    const no = screen.getByRole('button', { name: 'Leave it' });
    no.focus();
    fireEvent.click(no);

    expect(document.activeElement).toBe(rowLanding('d-marcus'));
    expect(tabsToReach(undoButton())).toBe(1);
  });
});

/* ------------------------------------------------------------------ *
 * 4 — the host grant's "Not now", on both renderers
 * ------------------------------------------------------------------ */

describe('the host grant turned down (site 4)', () => {
  it('GrantRow hands focus to the consent region the surface declares', () => {
    // A grant that is turned down leaves NOTHING behind — no receipt, no Undo,
    // the row is gone. So the landing is the region above it, which has to
    // outlive the row; `TodayView` is what actually declares it, and this is
    // the row's half of that contract.
    const onResolved = vi.fn();
    render(
      <div>
        <Decoys />
        <ConsentRegion label="Your queue">
          <GrantRow
            agentName={null}
            grant={{
              key: grantKey(hostReq, 'scheduler'),
              request: hostReq,
              conversationId: 'c1',
              agentId: 'scheduler',
            }}
            onResolved={onResolved}
            onGranted={vi.fn(async () => true)}
          />
        </ConsentRegion>
      </div>,
    );

    const notNow = screen.getByRole('button', { name: GRANT_REJECT_LABEL });
    notNow.focus();
    fireEvent.click(notNow);

    expect(onResolved).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(document.body);
    expect(
      (document.activeElement as HTMLElement).getAttribute('aria-label'),
    ).toBe('Your queue');
  });

  it('TodayView declares a region that SURVIVES the last grant being answered', () => {
    /*
      THE HALF THAT IS EASY TO GET WRONG — and easy to write a test that misses.

      A region rendered inside the `grants.length > 0` gate unmounts with the
      row it was meant to catch, and focus goes straight back to `<body>`. But
      Today's list card is gated on `readable || working || (needs && grants)`,
      so on a HEALTHY queue the card survives the last grant anyway and a
      NESTED region would pass this test regardless. The first version of this
      case did exactly that; the mutation run is what caught it.

      So the queue is driven UNREADABLE here. That is the one state where the
      grant is the only thing holding the list card up ("GRANTS SURVIVE AN
      UNREADABLE QUEUE", over in `TodayView`), answering it takes the card down
      with it, and a region tucked inside the gate is the difference between
      landing somewhere and landing on `<body>`.
    */
    function TodayHarness() {
      const [grants, setGrants] = useState([
        {
          key: grantKey(hostReq, 'scheduler'),
          request: hostReq,
          conversationId: 'c1',
          agentId: 'scheduler',
        },
      ]);
      return (
        <div>
          <Decoys />
          <TodayView
            decisions={[]}
            grants={grants}
            onGrantResolved={() => setGrants([])}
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
            error={{ kind: 'failed', detail: 'queue read blew up' }}
            tasks={[]}
            tasksError={null}
            tasksRefreshing={false}
            tasksChecking={false}
            unavailableTaskAgents={[]}
            onRetryTasks={vi.fn()}
            onReplied={vi.fn()} onPollTasks={vi.fn()}
            date="Friday, August 21" filterControl={null} composer={null}
          />
        </div>
      );
    }
    const { container } = render(<TodayHarness />);
    // The grant is the one thing holding the list up.
    expect(screen.getByRole('list', { name: 'Waiting on you' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: GRANT_REJECT_LABEL }));

    // The list card really did come down — without this the case above is not
    // the case under test, just a healthy queue wearing its name. Asked of the
    // list and the region, not of the card's classes: a class query matches
    // nothing once the card is drawn differently, and passes for that reason.
    expect(container.querySelector('[data-testid^="grant-"]')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Waiting on you' })).toBeNull();
    const region = container.querySelector('[data-consent-region]');
    expect(region).not.toBeNull();
    expect(region).toBeEmptyDOMElement();
    expect(document.activeElement).toBe(region);
    expect(document.activeElement).not.toBe(document.body);
  });

  it('AgentConversation declares one that survives the last grant too', () => {
    // The agent thread is the SECOND place `GrantRow` is drawn (TASK-351), and
    // its grants box is gated on `grants.length > 0` exactly as Today's list
    // is. Same trap, same assertion, so a region tucked inside that gate here
    // cannot pass on Today's test alone.
    function ThreadGrantHarness() {
      const [grants, setGrants] = useState([
        {
          key: grantKey(hostReq, 'scheduler'),
          request: hostReq,
          conversationId: 'c1',
          agentId: 'scheduler',
        },
      ]);
      return (
        <div>
          <Decoys />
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
            grants={grants}
            onGrantResolved={() => setGrants([])}
            onGranted={vi.fn(async () => true)}
          />
        </div>
      );
    }
    const { container } = render(<ThreadGrantHarness />);

    fireEvent.click(screen.getByRole('button', { name: GRANT_REJECT_LABEL }));

    expect(screen.queryByTestId('thread-grants')).toBeNull();
    // The GRANTS region, by name: the transcript is a landing spot too (for its
    // approval cards, TASK-536), so "the first one" need not be this one. Since
    // S7-4 the transcript is found by the package Thread's `data-thread`, not
    // `data-consent-region`, and the name keeps this pinned either way.
    const region = container.querySelector(
      `[data-consent-region][aria-label="Permission requests for ${quill.name}"]`,
    );
    expect(region).not.toBeNull();
    expect(document.activeElement).toBe(region);
    expect(document.activeElement).not.toBe(document.body);
  });

  it('GrantRow focuses its failure Alert when the grant does NOT land', async () => {
    // The row stays, the button comes back, and in a real browser the focus the
    // `disabled` took is gone. `GrantRow` says something back here, so the
    // thing it says takes the focus.
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    render(
      <div>
        <Decoys />
        <ConsentRegion label="Your queue">
          <GrantRow
            agentName={null}
            grant={{
              key: grantKey(hostReq, 'scheduler'),
              request: hostReq,
              conversationId: 'c1',
              agentId: 'scheduler',
            }}
            onResolved={vi.fn()}
            onGranted={vi.fn(async () => true)}
          />
        </ConsentRegion>
      </div>,
    );

    fireEvent.click(screen.getByRole('button', { name: HOST_ALLOW_ONCE_LABEL }));

    /*
      WAIT FOR THE FOCUS, NOT FOR THE ALERT (TASK-388). Waiting on the alert's
      EXISTENCE and then asserting focus in the next statement is a race the
      product legitimately loses: `useResolutionFocus` moves focus from a
      `useEffect`, so there is a window where the alert is committed and the
      effect that focuses it has not run. Measured at 2 failures in 15 local
      runs before this change — and it is the assertion, not the product, that
      was early: the focus does land, one tick later.

      The invariant is unchanged and still pinned — focus ends up on the alert
      and not on `<body>`. Only the deadline moved.

      TASK-451 CLOSED THAT WINDOW rather than widening the deadline again:
      `useResolutionFocus` focuses from a LAYOUT effect now, so the focus lands
      inside the commit that draws the alert and this `waitFor` is satisfied on
      its first check. It stays as a `waitFor` because what it is waiting for —
      the POST failing and the alert appearing at all — is genuinely
      asynchronous, and because waiting on the focus rather than on the element
      is the shape that cannot go stale. The no-window property itself is
      pinned on its own, deterministically, two cases below.
    */
    await waitFor(() => {
      // The focusable frame around the failure Notice takes focus, not <body>.
      expect(document.activeElement).toBe(screen.getByRole('alert').closest('[tabindex="-1"]'));
    });
    expect(document.activeElement).not.toBe(document.body);
  });

  it('GrantRow focuses the line saying the agent did not start again', async () => {
    // The THIRD ending (TASK-374): the capability landed, the agent did not
    // pick up, and the row turns into one sentence about exactly that. It is
    // still an answer, so it still takes the focus.
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    render(
      <div>
        <Decoys />
        <ConsentRegion label="Your queue">
          <GrantRow
            agentName={null}
            grant={{
              key: grantKey(skillReq, 'scheduler'),
              request: skillReq,
              conversationId: 'c1',
              agentId: 'scheduler',
            }}
            onResolved={vi.fn()}
            onGranted={vi.fn(async () => false)}
          />
        </ConsentRegion>
      </div>,
    );

    fireEvent.change(screen.getByLabelText(/API key/i), {
      target: { value: 'sk-test' },
    });
    fireEvent.click(screen.getByRole('button', { name: GRANT_CONNECT_LABEL }));

    const line = await waitFor(() => grantLanding(grantKey(skillReq, 'scheduler')));
    expect(line.textContent).toBe(GRANT_NOT_RESUMED);
    expect(document.activeElement).toBe(line);
    expect(document.activeElement).not.toBe(document.body);
  });

  it('lands in the SAME commit as the sentence, not a task later (TASK-451)', async () => {
    /*
      THE RACE THAT REDDENED `main`, pinned so it cannot come back.

      `useResolutionFocus` used to move focus from a PASSIVE effect, which
      React runs in a task of its OWN, after the commit that put the sentence
      on screen. So there was a window — a whole task wide — in which the
      answer was in the document, focusable, and focus was still on `<body>`.

      Nothing already in this file could see that window reliably, which is
      what made it a once-a-fortnight red instead of a permanent one.
      `@testing-library/react`'s `asyncWrapper` turns the act environment OFF
      for the duration of every `findBy*` and `waitFor`, so React schedules
      through its own MessageChannel rather than act's queue — and then RTL
      drains with a SINGLE `setTimeout(0)`. Whether React's MessageChannel task
      beats that one timer is the host's business, not ours. It usually does.
      On a loaded CI runner on 2026-09-19 it did not (run 35484852089): the
      sentence below was mounted, `tabindex="-1"` and all, and
      `document.activeElement` was `<body>`.

      This case does not race it, on any scheduler. A `MutationObserver`
      callback runs at the microtask checkpoint of the very task that did the
      mutating, so it reads focus at the EARLIEST instant anything — this test,
      a screen reader, the browser about to paint — can see the sentence at
      all. A layout effect has already run by then. A passive effect has not.
      Red for the old shape, green for the new one, every time.
    */
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    render(
      <div>
        <Decoys />
        <ConsentRegion label="Your queue">
          <GrantRow
            agentName={null}
            grant={{
              key: grantKey(skillReq, 'scheduler'),
              request: skillReq,
              conversationId: 'c1',
              agentId: 'scheduler',
            }}
            onResolved={vi.fn()}
            onGranted={vi.fn(async () => false)}
          />
        </ConsentRegion>
      </div>,
    );

    /*
      The sentence, as soon as it is in the document: the node code can focus
      (`tabindex="-1"`) that says exactly it. Asked by what it is and what it
      says, not by a test id, so the same query holds however it is drawn.
    */
    const sentence = (): HTMLElement | null =>
      Array.from(document.querySelectorAll<HTMLElement>('[tabindex="-1"]')).find(
        (el) => el.textContent === GRANT_NOT_RESUMED,
      ) ?? null;

    // Where focus was standing the first time the sentence was observable.
    const focusWhenSaid: (Element | null)[] = [];
    const observer = new MutationObserver(() => {
      if (focusWhenSaid.length > 0) return;
      if (sentence() === null) {
        return;
      }
      focusWhenSaid.push(document.activeElement);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    try {
      fireEvent.change(screen.getByLabelText(/API key/i), {
        target: { value: 'sk-test' },
      });
      fireEvent.click(screen.getByRole('button', { name: GRANT_CONNECT_LABEL }));

      const line = await waitFor(() => {
        const said = sentence();
        if (said === null) throw new Error('the sentence is not on screen yet');
        return said;
      });
      expect(focusWhenSaid).toHaveLength(1);
      expect(focusWhenSaid[0]).toBe(line);
    } finally {
      observer.disconnect();
    }
  });
});

/* ------------------------------------------------------------------ *
 * Every way a grant is answered lands somewhere (S7b-4)
 * ------------------------------------------------------------------ */

/*
  Site 4 above pins the host "Not now", one failure and one stall. These pin the rest of `GrantRow`'s endings before
  S7b-4 moves it onto package parts, so the move can't lose one. Every answer either removes the row, and focus goes to
  the region that outlives it, or leaves a sentence behind (the failure or the stall), and focus goes to that.

  THE RETRIES ARE TASK-1321'S SHAPE. A retry clears the failure, so the row's answer key passes through "nothing" on
  its way to the next answer. A hook that disarmed on the way through would leave the next failure, or the stall, with
  nowhere to put focus but `<body>`. GrantRow passes these today: its key falls back to `null`, and
  `useResolutionFocus` stays armed across a `null` key. They are here so the move can't bring that bug in.

  The harness drops the row on `onResolved`, as both surfaces do, so landing on the region also means focus survives
  the row going.
*/
describe('S7b-4: every way a grant is answered lands somewhere', () => {
  type OnGranted = (grant: WorkspaceGrant) => Promise<GrantResume>;

  function GrantInRegion({ request, onGranted }: { request: PermissionRequest; onGranted: OnGranted }) {
    const [open, setOpen] = useState(true);
    return (
      <div>
        <Decoys />
        <ConsentRegion label="Your queue">
          {open ? (
            <GrantRow
              agentName={null}
              grant={{ key: grantKey(request, 'scheduler'), request, conversationId: 'c1', agentId: 'scheduler' }}
              onResolved={() => setOpen(false)}
              onGranted={onGranted}
            />
          ) : null}
        </ConsentRegion>
      </div>
    );
  }

  function renderGrant(request: PermissionRequest, onGranted: OnGranted = async () => true): void {
    render(<GrantInRegion request={request} onGranted={onGranted} />);
  }

  /** Focus the button, then press it: jsdom moves no focus on a click, and a landing is measured from where the person stood. */
  function press(name: string): void {
    const button = screen.getByRole('button', { name });
    button.focus();
    fireEvent.click(button);
  }

  /** The row went, and focus is on the region that outlived it. */
  async function expectLandsOnRegion(request: PermissionRequest): Promise<void> {
    await waitFor(() => expect(screen.queryByTestId(`grant-${grantKey(request, 'scheduler')}`)).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Your queue' }));
  }

  /** Focus is on the row's failure: the focusable node that is, or holds, its one alert. */
  async function expectLandsOnFailure(request: PermissionRequest): Promise<void> {
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('alert').closest('[tabindex="-1"]'));
    });
    expect(document.activeElement).toBe(grantLanding(grantKey(request, 'scheduler')));
  }

  /** Every request answers `status`, with a fresh JSON body per call (a body reads once). */
  function answerAll(status: number, body: unknown = { ok: true }) {
    return vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response(JSON.stringify(body), { status }));
  }

  /** The key write answers 200; the decision answers each of `statuses` in turn, then 200. */
  function decisionAnswers(...statuses: number[]) {
    const left = [...statuses];
    return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const status = String(input) === '/api/chat/permission-decision' ? (left.shift() ?? 200) : 200;
      return new Response(JSON.stringify({ ok: true }), { status });
    });
  }

  function typeKey(): void {
    fireEvent.change(screen.getByLabelText(/API key/i), { target: { value: 'sk-test' } });
  }

  describe('a host grant', () => {
    const key = grantKey(hostReq, 'scheduler');

    it('"Just this once" lands on the region', async () => {
      answerAll(200, { added: true });
      renderGrant(hostReq);
      press(HOST_ALLOW_ONCE_LABEL);
      await expectLandsOnRegion(hostReq);
    });

    it('"Always for this agent" lands on the region', async () => {
      answerAll(200, { added: true, kept: true });
      renderGrant(hostReq);
      press(HOST_ALLOW_ALWAYS_LABEL);
      await expectLandsOnRegion(hostReq);
    });

    it('"Always for this agent" that fails lands on the failure', async () => {
      answerAll(500);
      renderGrant(hostReq);
      press(HOST_ALLOW_ALWAYS_LABEL);
      await expectLandsOnFailure(hostReq);
    });

    it('a retry that fails the same way again lands on the new failure, never <body>', async () => {
      const fetchMock = answerAll(500);
      renderGrant(hostReq);
      press(HOST_ALLOW_ALWAYS_LABEL);
      await expectLandsOnFailure(hostReq);

      // Standing on the button now, as a person retrying would be.
      press(HOST_ALLOW_ONCE_LABEL);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(document.activeElement).toBe(grantLanding(key)));
      expect(document.activeElement).not.toBe(document.body);
      expect(screen.getAllByRole('alert')).toHaveLength(1);
    });

    it('a retry that works lands on the region', async () => {
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 500 }))
        .mockImplementation(async () => new Response(JSON.stringify({ added: true }), { status: 200 }));
      renderGrant(hostReq);
      press(HOST_ALLOW_ONCE_LABEL);
      await expectLandsOnFailure(hostReq);

      press(HOST_ALLOW_ONCE_LABEL);

      await expectLandsOnRegion(hostReq);
    });
  });

  describe('a skill grant', () => {
    const key = grantKey(skillReq, 'scheduler');

    it('Connect lands on the region when the agent starts again', async () => {
      answerAll(200);
      renderGrant(skillReq, async () => true);
      typeKey();
      press(GRANT_CONNECT_LABEL);
      await expectLandsOnRegion(skillReq);
    });

    it('a Connect whose decision fails lands on the failure', async () => {
      decisionAnswers(500);
      renderGrant(skillReq);
      typeKey();
      press(GRANT_CONNECT_LABEL);
      await expectLandsOnFailure(skillReq);
    });

    it.each([
      ['the agent may still be replying', 'reply-when-done', GRANT_NOT_RESUMED_BUSY],
      ['the conversation is in Slack', 'reply-elsewhere', GRANT_NOT_RESUMED_ELSEWHERE],
    ] as const)('Connect lands on the stalled line when %s', async (_why, resume, said) => {
      answerAll(200);
      renderGrant(skillReq, async () => resume);
      typeKey();
      press(GRANT_CONNECT_LABEL);

      await waitFor(() => expect(document.activeElement).toBe(grantLanding(key)));
      expect(grantLanding(key).textContent).toBe(said);
    });

    it('a failed Connect, then a retry that stalls, lands on the stalled line', async () => {
      decisionAnswers(500);
      renderGrant(skillReq, async () => false);
      typeKey();
      press(GRANT_CONNECT_LABEL);
      await expectLandsOnFailure(skillReq);

      press(GRANT_CONNECT_LABEL);

      await waitFor(() => expect(grantLanding(key).textContent).toBe(GRANT_NOT_RESUMED));
      expect(document.activeElement).toBe(grantLanding(key));
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('"Not now" lands on the region', async () => {
      answerAll(200, { declined: true });
      renderGrant(skillReq);
      press(GRANT_REJECT_LABEL);
      await expectLandsOnRegion(skillReq);
    });

    it('a "Not now" the server never heard lands on the failure', async () => {
      answerAll(503);
      renderGrant(skillReq);
      press(GRANT_REJECT_LABEL);
      await expectLandsOnFailure(skillReq);
    });

    it('"Got it" on the stalled line lands on the region', async () => {
      answerAll(200);
      renderGrant(skillReq, async () => false);
      typeKey();
      press(GRANT_CONNECT_LABEL);
      await waitFor(() => expect(document.activeElement).toBe(grantLanding(key)));

      press(GRANT_NOT_RESUMED_DISMISS);

      await expectLandsOnRegion(skillReq);
    });
  });
});

/* ------------------------------------------------------------------ *
 * Today keeps an answered approval where it was (TASK-933)
 * ------------------------------------------------------------------ */

/*
  Site 3 above pins `DecisionRow` alone. Through `TodayView` the row can also
  MOVE: it is drawn inside its task's block when it carries a check-in label,
  and an answer turns it from a question into a receipt. If that turn moves it
  into another array, React mounts a new row, the old one's armed focus is
  lost, and focus falls to `<body>`. These drive the whole of Today the way
  `useDecisionQueue` does: the answered row comes back with the same id.
*/
describe('Today keeps an answered approval where it was (TASK-933)', () => {
  const LABEL = { routineId: 't1', taskName: 'Zero open support tickets' };

  /** The task `LABEL` names, whose last report asked the person something. */
  const needsYouRow: TaskRow = {
    agentId: quill.id,
    agentName: quill.name,
    routineId: LABEL.routineId,
    name: LABEL.taskName,
    enabled: true,
    kind: 'stay-on-top',
    steps: null,
    finishBy: null,
    task: {
      status: 'needs-you',
      update: 'Two tickets are still open.',
      ask: 'Want me to draft a reply to #4410?',
      reading: null,
      doneClaimed: false,
      reportedAt: '2026-10-23T10:00:00.000Z',
    },
    noRecentUpdate: null,
    doneAt: null,
    canMarkDone: true,
  };

  function AnsweredOnToday({
    checkIn,
    tasksBefore = [],
    tasksAfter = [],
  }: {
    checkIn: Decision['checkIn'];
    tasksBefore?: TaskRow[];
    tasksAfter?: TaskRow[];
  }) {
    const [d, setD] = useState<Decision>(decisionFixture({ id: 'd1', checkIn }));
    const [tasks, setTasks] = useState<TaskRow[]>(tasksBefore);
    return (
      <div>
        <Decoys />
        <TodayView
          decisions={[d]}
          grants={[]}
          onGrantResolved={vi.fn()}
          onGranted={vi.fn(async () => true)}
          agents={[quill]}
          filter="needs"
          expandedId="d1"
          onExpand={vi.fn()}
          onOpenAgent={vi.fn()}
          onNavigate={vi.fn()}
          onApprove={() => {
            setD(resolvedFixture('executed', { id: 'd1', checkIn }));
            setTasks(tasksAfter);
          }}
          onDismiss={vi.fn()}
          onUndo={vi.fn()}
          tasks={tasks}
          tasksError={null}
          tasksRefreshing={false}
          tasksChecking={false}
          unavailableTaskAgents={[]}
          onRetryTasks={vi.fn()}
          onReplied={vi.fn()} onPollTasks={vi.fn()}
            date="Friday, August 21" filterControl={null} composer={null}
        />
      </div>
    );
  }

  it('an approval answered inside its task’s block keeps focus on its receipt, Undo one Tab away', () => {
    render(<AnsweredOnToday checkIn={LABEL} />);

    const yes = screen.getByRole('button', { name: 'Move it' });
    yes.focus();
    fireEvent.click(yes);

    expect(document.activeElement).toBe(rowLanding('d1'));
    expect(tabsToReach(undoButton())).toBe(1);
  });

  it('an approval under a task that needs you keeps focus when answering ends the task’s need and the block’s heading changes', () => {
    render(<AnsweredOnToday checkIn={LABEL} tasksBefore={[needsYouRow]} tasksAfter={[]} />);

    const heading = () =>
      screen.getByRole('heading', { name: /Zero open support tickets/ }).textContent;
    expect(heading()).toMatch(/needs you/i);
    expect(screen.getByText('Want me to draft a reply to #4410?')).toBeInTheDocument();

    const yes = screen.getByRole('button', { name: 'Move it' });
    yes.focus();
    fireEvent.click(yes);

    // The task stopped needing the person: its ask is gone and the heading lost its mark.
    expect(screen.queryByText('Want me to draft a reply to #4410?')).toBeNull();
    expect(heading()).not.toMatch(/needs you/i);
    expect(document.activeElement).toBe(rowLanding('d1'));
    expect(tabsToReach(undoButton())).toBe(1);
  });

  it('a plain approval answered on Today keeps focus on its receipt', () => {
    render(<AnsweredOnToday checkIn={null} />);

    const yes = screen.getByRole('button', { name: 'Move it' });
    yes.focus();
    fireEvent.click(yes);

    expect(document.activeElement).toBe(rowLanding('d1'));
    expect(tabsToReach(undoButton())).toBe(1);
  });
});
