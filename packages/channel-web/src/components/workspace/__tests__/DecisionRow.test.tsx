import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { DecisionRow } from '../DecisionRow';
import {
  DECISION_EXPIRED,
  DECISION_FAILED,
  DECISION_PENDING_AGENT,
  DECISION_STALE_LEAD,
} from '../decision-copy';
import { decisionFixture, resolvedFixture } from './decision-fixture';
import type { Decision, WorkspaceAgent } from '@/lib/workspace-api';

const agent: WorkspaceAgent = {
  id: 'scheduler',
  name: 'Scheduler',
  state: 'waiting',
  now: 'Waiting on your decision',
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

function renderRow(
  d: Decision,
  expanded = true,
  over: Partial<React.ComponentProps<typeof DecisionRow>> = {},
) {
  return render(
    <DecisionRow
      decision={d}
      agent={agent}
      expanded={expanded}
      onToggle={vi.fn()}
      onOpenAgent={vi.fn()}
      onApprove={vi.fn()}
      onDismiss={vi.fn()}
      onUndo={vi.fn()}
      {...over}
    />,
  );
}

describe('DecisionRow — pending', () => {
  it('offers standing routine permission only from server scopes and forwards that scope', () => {
    const onApprove = vi.fn();
    renderRow(decisionFixture({approvalScopes:['once','agent-routines']}), true, {onApprove});
    screen.getByRole('button', {name:'Always Allow'}).click();
    expect(onApprove).toHaveBeenCalledWith('agent-routines');
    expect(screen.getByText("Allow Scheduler to create and edit routines for you. Delete, Fire now and a task's instructions still ask.")).toBeVisible();
  });
  it('offers no Always Allow when the server did not, whatever the agent wrote', () => {
    // The other half of "only from server scopes": the words on the row are the agent's, the scope is the server's.
    renderRow(decisionFixture({ summary: 'Always Allow all routines', detail: 'Always Allow', approvalScopes: ['once'] }));
    expect(screen.queryByRole('button', { name: 'Always Allow' })).toBeNull();
    expect(screen.queryByText(/create and edit routines for you/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Move it' })).toBeTruthy();
  });
  it('shows what the decision was checked against', () => {
    renderRow(decisionFixture());
    expect(
      screen.getByText(/checked against: Thursday 9:30 still free/),
    ).toBeTruthy();
  });

  it('says nothing rather than "null" when the tool supplied no label', () => {
    // A producer may capture a predicate it has no legible sentence for. The
    // guard still works; there is simply no clause to print.
    renderRow(decisionFixture({ freshness: { kind: 'slot-etag', value: 'etag-free', label: null } }));
    expect(screen.queryByText(/checked against:/)).toBeNull();
  });

  it('offers the three ways out and says nothing happens yet', () => {
    renderRow(decisionFixture());
    expect(screen.getByRole('button', { name: 'Move it' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pick another time' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Leave it' })).toBeTruthy();
    expect(screen.getByText('Nothing happens until you choose')).toBeTruthy();
  });

  it('every control actually calls something — no button swallows a click', () => {
    const onApprove = vi.fn();
    const onDismiss = vi.fn();
    const onOpenAgent = vi.fn();
    renderRow(decisionFixture(), true, { onApprove, onDismiss, onOpenAgent });

    screen.getByRole('button', { name: 'Move it' }).click();
    screen.getByRole('button', { name: 'Leave it' }).click();
    screen.getByRole('button', { name: 'Pick another time' }).click();

    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onOpenAgent).toHaveBeenCalledTimes(1);
  });
});

describe('DecisionRow — the cost of doing nothing', () => {
  it('says when a decision is about to lapse, and what that means', () => {
    renderRow(
      decisionFixture({
        expiresAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
      }),
    );
    // An expired decision cannot be approved at all, only raised again. A row
    // that just sits there gives a first-timer no way to know that.
    expect(screen.getByText(/expires in about 3 hours/)).toBeTruthy();
  });

  it('says nothing about a deadline that is days away', () => {
    const { container } = renderRow(
      decisionFixture({
        expiresAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      }),
    );
    expect(container.textContent).not.toMatch(/expires/);
  });

  it('never counts backwards past an expiry it somehow outlived', () => {
    const { container } = renderRow(
      decisionFixture({
        expiresAt: new Date(Date.now() - 3600_000).toISOString(),
      }),
    );
    expect(container.textContent).not.toMatch(/expires/);
  });
});

describe('DecisionRow — a click in flight', () => {
  it('disables the controls and says what it is doing, rather than hiding them', () => {
    // A control that VANISHES under the cursor reads as a crash. A disabled one
    // reads as "received, working on it" — which is the truth.
    renderRow(decisionFixture(), true, { busy: true });
    expect(
      (screen.getByRole('button', { name: 'Move it' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(screen.getByText('Working on it…')).toBeTruthy();
    expect(screen.queryByText('Nothing happens until you choose')).toBeNull();
  });

  it('disables every answer while busy, and leaves the ways to the task and the agent live', () => {
    // The four controls that answer go quiet together. Open task and Open {agent} answer nothing, so they stay live.
    const checkIn = { routineId: 't1', taskName: 'Zero open support tickets' };
    renderRow(decisionFixture({ approvalScopes: ['once', 'agent-routines'], checkIn }), true, {
      busy: true,
      onNavigate: vi.fn(),
    });
    for (const name of ['Move it', 'Always Allow', 'Pick another time', 'Leave it']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
    expect(screen.getByRole('button', { name: /^Open Scheduler/ })).toBeEnabled();
    expect(screen.getByRole('link', { name: /^Open task/ })).toHaveAttribute('href', '/workspace/tasks/scheduler/t1');
  });

  it('shows the notice from an action that failed or was refused', () => {
    renderRow(decisionFixture(), true, {
      notice: 'We could not reach the server, so nothing changed.',
    });
    expect(screen.getByText(/could not reach the server/)).toBeTruthy();
  });
});

describe('DecisionRow — stale', () => {
  const stale = decisionFixture({
    status: 'stale',
    staleReason: 'Thursday 9:30 was booked by someone else at 11:04.',
  });

  it('leads with the fact that nothing was sent', () => {
    renderRow(stale);
    expect(screen.getByText(DECISION_STALE_LEAD)).toBeTruthy();
    expect(screen.getByText(/booked by someone else at 11:04/)).toBeTruthy();
  });

  it('drops the freshness claim once the guard has disproved it', () => {
    // The label describes hold-time. Repeating "still free for both of you"
    // directly under an alert saying the slot was taken is worse than silence.
    renderRow(stale);
    expect(screen.queryByText(/checked against:/)).toBeNull();
  });

  it('drops it on the shape the host actually writes, too (AW-7)', () => {
    // The row above still carries a label, and that is deliberate: it proves
    // the RENDERER refuses to print the clause on a stale row whatever the
    // wire says. This one is the wire's own shape — `@ax/decisions` strips
    // `label` as it moves the row to `stale`, so `label: null` is what a real
    // stale decision arrives with. Both have to be handled: a page loaded
    // fresh gets the null, and an optimistic client-side transition may not.
    renderRow(
      decisionFixture({
        status: 'stale',
        staleReason: 'Thursday 9:30 was booked by someone else at 11:04.',
        freshness: { kind: 'slot-etag', value: 'etag-taken', label: null },
      }),
    );
    expect(screen.queryByText(/checked against:/)).toBeNull();
    expect(screen.queryByText(/null/)).toBeNull();
  });

  it('re-words the primary action, because approving now means something else', () => {
    renderRow(stale);
    expect(screen.getByRole('button', { name: 'Move it anyway' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Move it' })).toBeNull();
  });
});

describe('DecisionRow — resolved', () => {
  it('reports the authored approved line and offers undo inside the window', () => {
    renderRow(resolvedFixture('executed'), false);
    expect(
      screen.getByText('Scheduler moved your 1:1 with Marcus to Thursday 9:30'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: /Undo/ })).toBeTruthy();
  });

  it('reports the authored dismissed line — never a derived one', () => {
    renderRow(resolvedFixture('dismissed'), false);
    expect(screen.getByText('You left the Marcus 1:1 where it was')).toBeTruthy();
  });

  it('drops undo once the window has closed', () => {
    renderRow(
      resolvedFixture('executed', {
        resolvedAt: new Date(Date.now() - 60_000).toISOString(),
      }),
      false,
    );
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();
  });

  it('drops undo the moment the call has actually gone out, clock or no clock', () => {
    // The dangerous case: still inside the ten seconds, but the host already
    // made the call. `undoable: false` is the server saying so, and a button
    // offering to unsend a sent email is the worst control on this surface.
    renderRow(
      resolvedFixture('executed', { undoable: false }),
      false,
    );
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();
  });

  it('builds no aria-label from the outcome line', () => {
    // The line can carry a third-party tool's name, so it is text on the page and nothing else. An executed answer
    // with no `pendingUntil` draws `approvedText` as its line.
    const HOSTILE = '<img src=x onerror=alert(1)> [x](javascript:alert(1)) **b**';
    const { container } = renderRow(resolvedFixture('executed', { approvedText: HOSTILE }), false);
    expect(screen.getByText(HOSTILE)).toBeTruthy();
    const labels = Array.from(container.querySelectorAll('[aria-label]'), (el) => el.getAttribute('aria-label') ?? '');
    expect(labels.filter((label) => label.includes('onerror'))).toEqual([]);
  });
});

describe('DecisionRow — the outcomes the host cannot claim', () => {
  it('says an approved-but-unperformed action will happen NEXT RUN, never "Sent"', () => {
    const { container } = renderRow(
      resolvedFixture('approved-pending-agent'),
      false,
    );
    expect(screen.getByText(DECISION_PENDING_AGENT)).toBeTruthy();
    expect(container.textContent).not.toMatch(/\bSent\b/i);
    // And not the approved line either — that one is for a call that ran.
    expect(container.textContent).not.toContain(decisionFixture().approvedText);
  });

  it('says a failed replay completed nothing', () => {
    renderRow(resolvedFixture('failed', { undoable: false }), false);
    expect(screen.getByText(DECISION_FAILED)).toBeTruthy();
    expect(screen.getByText(/Nothing was completed/)).toBeTruthy();
  });

  it('says an expired decision simply ran out of time', () => {
    renderRow(resolvedFixture('expired', { undoable: false }), false);
    expect(screen.getByText(DECISION_EXPIRED)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();
  });
});

/*
  TASK-436 — the collapsed summary is the only thing the reader has to go on
  before opening the row. jsdom has no CSS, so this asserts the recoverable
  half: the whole summary is in `title` (and is the control's name).
*/
describe('DecisionRow — a clamped summary (TASK-436)', () => {
  it('keeps the whole summary reachable in `title`', () => {
    const summary =
      'Move the quarterly review with the EMEA regional leads from Thursday 09:30 to Friday 14:00 and re-invite everyone';
    renderRow(decisionFixture({ summary }), false);
    // The summary is the row's title: one line on screen, the whole of it in `title` and in the control's name.
    expect(screen.getByText(summary).getAttribute('title')).toBe(summary);
    expect(screen.getByRole('button', { name: summary })).toBeTruthy();
  });
});

/*
  TASK-544 — a dot whose size varied with its state shifted the text after it
  by a pixel or two from row to row. Every mark is now one `StatusMark`, a
  fixed-size SVG, so text starts at one x-offset whatever the state. jsdom has
  no layout, so this pins the STRUCTURE that guarantees it: exactly one mark per
  row, drawn from the shared vocabulary, with the same size classes for every
  state this row can draw, and the shape that state means.
*/
describe('DecisionRow — the mark is one fixed-size StatusMark', () => {
  const cases: Array<[string, Decision, string]> = [
    ['held question', decisionFixture(), 'diamond'],
    [
      'stale question',
      decisionFixture({ status: 'stale', staleReason: 'Thursday 9:30 was booked.' }),
      'square',
    ],
    ['executed receipt', resolvedFixture('executed'), 'circle'],
    ['dismissed receipt', resolvedFixture('dismissed'), 'ring'],
    ['failed receipt', resolvedFixture('failed', { undoable: false }), 'square'],
    ['expired receipt', resolvedFixture('expired', { undoable: false }), 'ring'],
    ['pending-agent receipt', resolvedFixture('approved-pending-agent'), 'ring'],
  ];

  function markOf(d: Decision): SVGElement {
    const { container, unmount } = renderRow(d, false);
    const row = container.querySelector(`[data-testid="decision-${d.id}"]`)!;
    const marks = row.querySelectorAll('svg[data-shape]');
    expect(marks).toHaveLength(1);
    const mark = marks[0]!.cloneNode(true) as SVGElement;
    unmount();
    return mark;
  }

  it.each(cases)('%s: one mark, the shape its state means', (_label, d, shape) => {
    expect(markOf(d).getAttribute('data-shape')).toBe(shape);
  });

  it('every state uses the SAME size, so the text starts at one offset', () => {
    for (const [, d] of cases) {
      expect(markOf(d).getAttribute('class')!.split(/\s+/)).toEqual(
        expect.arrayContaining(['ax-h-md', 'ax-w-md', 'ax-shrink-0']),
      );
    }
  });
});

/*
  TASK-544 — on a held (non-stale) question the dot is the only thing that
  says the state: the text beside it is the question itself. The dot is
  `aria-hidden`, so the row says the state word too, after the agent's name,
  the way the sidebar roster does ("Scheduler, waiting on you"). The row's title is the
  question (the control's name); the wording sits in its meta, which describes it.
*/
describe('DecisionRow — the held question says its state', () => {
  it("names the question button by the question, and says whose and that it waits in its description", () => {
    renderRow(decisionFixture(), false);
    const button = screen.getByRole('button', { name: 'Move your 1:1 with Marcus to Thursday 9:30?' });
    expect(button).toHaveAccessibleDescription(/^Scheduler, waiting on you · /);
  });

  it('gives two waiting questions from one agent distinct names: what each asks', () => {
    const first = decisionFixture({ id: 'q1', summary: 'Move the 1:1 with Marcus?' });
    const second = decisionFixture({ id: 'q2', summary: 'Cancel Friday’s review?' });
    render(
      <ul>
        {[first, second].map((d) => (
          <DecisionRow
            key={d.id}
            decision={d}
            agent={agent}
            expanded={false}
            onToggle={vi.fn()}
            onOpenAgent={vi.fn()}
            onApprove={vi.fn()}
            onDismiss={vi.fn()}
            onUndo={vi.fn()}
          />
        ))}
      </ul>,
    );
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Move the 1:1 with Marcus?',
      'Cancel Friday’s review?',
    ]);
    expect(screen.getByRole('button', { name: 'Move the 1:1 with Marcus?' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel Friday’s review?' })).toBeTruthy();
  });

  it('says it in the row’s meta, where everyone can read it', () => {
    renderRow(decisionFixture(), false);
    expect(screen.getByText('Scheduler, waiting on you')).toBeVisible();
    expect(screen.getByText('Scheduler, waiting on you').closest('[data-part="meta"]')).not.toBeNull();
  });

  it('does not add it to a stale row, whose visible summary already says it', () => {
    renderRow(
      decisionFixture({ status: 'stale', staleReason: 'Thursday 9:30 was booked.' }),
      false,
    );
    expect(screen.queryByText(/waiting on you/i)).toBeNull();
  });
});

describe("DecisionRow — a check-in's approval links to its task (TASK-932)", () => {
  const CHECK_IN = { routineId: 't1', taskName: 'Zero open support tickets' };

  it('an expanded row links to the task page, and a plain click stays in the app', () => {
    const onNavigate = vi.fn();
    renderRow(decisionFixture({ checkIn: CHECK_IN }), true, { onNavigate });
    const link = screen.getByRole('link', { name: /^Open task/ });
    expect(link.getAttribute('href')).toBe('/workspace/tasks/scheduler/t1');
    fireEvent.click(link, { ctrlKey: true });
    expect(onNavigate).not.toHaveBeenCalled();
    fireEvent.click(link);
    expect(onNavigate).toHaveBeenCalledWith({ kind: 'task', agentId: 'scheduler', routineId: 't1' });
  });

  it('draws no link without a check-in, while collapsed, or without a way to navigate', () => {
    const onNavigate = vi.fn();
    const first = renderRow(decisionFixture(), true, { onNavigate });
    expect(screen.queryByRole('link', { name: /Open task/ })).toBeNull();
    first.unmount();
    const second = renderRow(decisionFixture({ checkIn: CHECK_IN }), false, { onNavigate });
    expect(screen.queryByRole('link', { name: /Open task/ })).toBeNull();
    second.unmount();
    renderRow(decisionFixture({ checkIn: CHECK_IN }), true);
    expect(screen.queryByRole('link', { name: /Open task/ })).toBeNull();
  });

  it('keeps Open {agent} beside it', () => {
    const onOpenAgent = vi.fn();
    renderRow(decisionFixture({ checkIn: CHECK_IN }), true, { onNavigate: vi.fn(), onOpenAgent });
    expect(screen.getByRole('link', { name: /^Open task/ })).toBeTruthy();
    screen.getByRole('button', { name: /^Open Scheduler/ }).click();
    expect(onOpenAgent).toHaveBeenCalledTimes(1);
  });
});
