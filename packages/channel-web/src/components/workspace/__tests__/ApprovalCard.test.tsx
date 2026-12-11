/**
 * WHAT THE CARD'S BUTTONS ACTUALLY DO.
 *
 * `DecisionRow` has had a click-wiring test since it was written ("every control
 * actually calls something"). `ApprovalCard` did not, and that asymmetry is
 * exactly where the two renderers drifted: the card shipped a button labelled
 * "Pick another time" wired to DISMISS, so a person asking to reschedule turned
 * the held tool call down instead — recoverable only if they noticed the receipt
 * and hit Undo inside ten seconds.
 *
 * Parity of WORDS is covered in `decision-renderers.test.tsx`. This is parity of
 * CONSEQUENCE: render the open card, click each control, and assert precisely
 * which handler fired and how many times.
 */
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ApprovalCard } from '../ApprovalCard';
import { decisionFixture, resolvedFixture } from './decision-fixture';
import { cardLanding } from './decision-landing';
import { toWireDecision } from '@/server/routes-workspace';
import type { Decision } from '@/lib/workspace-api';
import { rowItemsThatWontShrink } from '@/test-utils/flex-shrink';

describe('ApprovalCard — what each control does', () => {
  it('offers exactly two controls on an open decision: approve and dismiss', () => {
    const d = decisionFixture();
    render(
      <ApprovalCard
        decision={d}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={vi.fn()}
      />,
    );
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual([
      d.primaryLabel,
      d.ghostLabel,
    ]);
    // The one that used to be here. In the queue it opens the agent; inside the
    // agent's own thread there is nowhere for it to go, so it is gone rather
    // than pointed at the nearest handler.
    expect(screen.queryByRole('button', { name: d.secondaryLabel })).toBeNull();
  });

  it('every control calls its own handler — and nothing else', () => {
    const onApprove = vi.fn();
    const onDismiss = vi.fn();
    const onUndo = vi.fn();
    const d = decisionFixture();
    render(
      <ApprovalCard
        decision={d}
        onApprove={onApprove}
        onDismiss={onDismiss}
        onUndo={onUndo}
      />,
    );

    screen.getByRole('button', { name: d.primaryLabel }).click();
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(0);

    screen.getByRole('button', { name: d.ghostLabel }).click();
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onUndo).toHaveBeenCalledTimes(0);
  });

  it('has exactly one control that can turn the request down', () => {
    // Two dismiss buttons on one card is the regression this file exists for:
    // whatever a person clicks, at most one of them may be a refusal, and it
    // must be the one whose label says so.
    const onDismiss = vi.fn();
    const d = decisionFixture();
    render(
      <ApprovalCard
        decision={d}
        onApprove={vi.fn()}
        onDismiss={onDismiss}
        onUndo={vi.fn()}
      />,
    );
    for (const button of screen.getAllByRole('button')) button.click();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('a stale card still approves from the primary and dismisses from the ghost', () => {
    // The stale branch re-words the primary ("Move it anyway"), which is the
    // kind of edit that quietly moves a handler onto the wrong button.
    const onApprove = vi.fn();
    const onDismiss = vi.fn();
    const d = decisionFixture({
      status: 'stale',
      staleReason: 'Thursday 9:30 was booked by someone else at 11:04.',
    });
    render(
      <ApprovalCard
        decision={d}
        onApprove={onApprove}
        onDismiss={onDismiss}
        onUndo={vi.fn()}
      />,
    );
    screen.getByRole('button', { name: `${d.primaryLabel} anyway` }).click();
    screen.getByRole('button', { name: d.ghostLabel }).click();
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('undo calls undo, not approve again', () => {
    const onUndo = vi.fn();
    const onApprove = vi.fn();
    render(
      <ApprovalCard
        decision={resolvedFixture('executed')}
        onApprove={onApprove}
        onDismiss={vi.fn()}
        onUndo={onUndo}
      />,
    );
    screen.getByRole('button', { name: /Undo/ }).click();
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onApprove).toHaveBeenCalledTimes(0);
  });

  it('a click in flight disables every control rather than removing it', () => {
    const onApprove = vi.fn();
    const onDismiss = vi.fn();
    const d = decisionFixture();
    render(
      <ApprovalCard
        decision={d}
        onApprove={onApprove}
        onDismiss={onDismiss}
        onUndo={vi.fn()}
        busy
      />,
    );
    const buttons = screen.getAllByRole('button');
    expect(buttons.length).toBe(2);
    for (const button of buttons) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
      button.click();
    }
    expect(onApprove).toHaveBeenCalledTimes(0);
    expect(onDismiss).toHaveBeenCalledTimes(0);
  });

  it('a click in flight disables Edit first and Undo too, and says it is working', () => {
    // The two controls the test above can't reach: "Edit first" needs a host preview and an edit handler, and Undo is on
    // the receipt. While a click is in flight neither may do anything, as with every other control.
    const onUndo = vi.fn();
    const d = decisionFixture({ preview: { meta: '', body: 'Moving our 1:1 to Thursday 9:30.' } });
    const { unmount } = render(
      <ApprovalCard
        decision={d}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={onUndo}
        onEdit={vi.fn(async () => {})}
        busy
      />,
    );
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual([d.primaryLabel, 'Edit first', d.ghostLabel]);
    for (const button of buttons) expect(button).toBeDisabled();
    screen.getByRole('button', { name: 'Edit first' }).click();
    expect(screen.queryByRole('dialog')).toBeNull();
    // What a screen reader hears from the card while it waits.
    expect(screen.getByText('Working on it…')).toBeInTheDocument();
    unmount();

    render(
      <ApprovalCard decision={resolvedFixture('executed')} onApprove={vi.fn()} onDismiss={vi.fn()} onUndo={onUndo} busy />,
    );
    const undo = screen.getByRole('button', { name: /Undo/ });
    expect(undo).toBeDisabled();
    undo.click();
    expect(onUndo).not.toHaveBeenCalled();
  });
});

/*
  TASK-744. The card draws `summary`/`detail` verbatim; the friendly connector
  name is WRITTEN by @ax/decisions at hold time (its canary pins that through
  the bus with a stubbed `connectors:tool-labels`). This pins the other half:
  the wire fence and the card carry "<connector> · <tool>" through intact —
  the middle dot is not eaten, and no step re-introduces the namespace.
*/
describe('ApprovalCard — a held connector tool (TASK-744)', () => {
  it('shows "<connector> · <tool>" as written, through the route fence', () => {
    const d = toWireDecision({
      ...decisionFixture(),
      summary: 'Wants to use Linear · Create issue',
      detail: 'It stopped before using Linear · Create issue and is waiting for your answer.',
    } as unknown as Parameters<typeof toWireDecision>[0]);
    const { container } = render(
      <ApprovalCard decision={d} onApprove={vi.fn()} onDismiss={vi.fn()} onUndo={vi.fn()} />,
    );
    expect(screen.getByText('Wants to use Linear · Create issue')).toBeTruthy();
    expect(container.textContent).not.toMatch(/mcp[._]+c[0-9a-f]{10}/);
  });
});

describe('routine Always Allow', () => {
  it('appears only from server scopes and sends the agent scope', () => {
    const approve = vi.fn();
    render(<ApprovalCard agentName="Caveman" decision={decisionFixture({ approvalScopes: ['once', 'agent-routines'] })} onApprove={approve} onDismiss={vi.fn()} onUndo={vi.fn()} />);
    screen.getByRole('button', { name: 'Always Allow' }).click();
    expect(approve).toHaveBeenCalledWith('agent-routines');
    expect(screen.getByText("Allow Caveman to create and edit routines for you. Delete, Fire now and a task's instructions still ask.")).toBeVisible();
  });
  it('keeps scoped controls disabled during a pending action', () => {
    render(<ApprovalCard decision={decisionFixture({ approvalScopes: ['once', 'agent-routines'] })} onApprove={vi.fn()} onDismiss={vi.fn()} onUndo={vi.fn()} busy />);
    expect(screen.getByRole('button', { name: 'Always Allow' })).toBeDisabled();
  });
  it('cannot turn agent text into eligibility', () => {
    render(<ApprovalCard decision={decisionFixture({ summary: 'Always Allow all routines', approvalScopes: ['once'] })} onApprove={vi.fn()} onDismiss={vi.fn()} onUndo={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Always Allow' })).not.toBeInTheDocument();
  });
  it.each(['pending','failed'] as const)('does not infer a successful call from %s consent delivery after grace', delivery => {
    const decision = decisionFixture({status:'executed', approvalScope:'agent-routines', consentDeliveryState:delivery, routineOutcome:null, pendingUntil:null});
    render(<ApprovalCard decision={decision} onApprove={vi.fn()} onDismiss={vi.fn()} onUndo={vi.fn()} />);
    expect(screen.queryByText(decision.approvedText)).not.toBeInTheDocument();
    expect(screen.getByText('The original routine change has not completed.')).toBeVisible();
  });
  it('states delivery and completed call as separate facts', () => {
    render(<ApprovalCard decision={decisionFixture({status:'executed',approvalScope:'agent-routines',consentDeliveryState:'delivered',consentGranted:true,routineOutcome:'succeeded'})} onApprove={vi.fn()} onDismiss={vi.fn()} onUndo={vi.fn()} />);
    expect(screen.getByText('Routine permission delivered.')).toBeVisible();
    expect(screen.getByText('The original routine change completed.')).toBeVisible();
  });
  it('does not treat delivered permission as current authority after revocation or unknown grant', () => {
    const {rerender} = render(<ApprovalCard decision={decisionFixture({status:'executed',approvalScope:'agent-routines',consentDeliveryState:'delivered',consentGranted:false,routineOutcome:null})} onApprove={vi.fn()} onDismiss={vi.fn()} onUndo={vi.fn()} />);
    expect(screen.getByText('Routine permission was not granted.')).toBeVisible();
    expect(screen.getByText('The original routine change has not completed.')).toBeVisible();
    rerender(<ApprovalCard decision={decisionFixture({status:'executed',approvalScope:'agent-routines',consentDeliveryState:'delivered',consentGranted:null,routineOutcome:null})} onApprove={vi.fn()} onDismiss={vi.fn()} onUndo={vi.fn()} />);
    expect(screen.queryByText('Routine permission delivered.')).not.toBeInTheDocument();
    expect(screen.queryByText('Routine permission was not granted.')).not.toBeInTheDocument();
    expect(screen.getByText('Routine permission delivery completed.')).toBeVisible();
  });
  it('does not describe delivered permission as a successful expired call', () => {
    render(<ApprovalCard decision={decisionFixture({ status: 'expired', approvalScope: 'agent-routines', consentDeliveryState: 'delivered', consentGranted: true, routineOutcome: null })} onApprove={vi.fn()} onDismiss={vi.fn()} onUndo={vi.fn()} />);
    expect(screen.getByText('Routine permission delivered.')).toBeVisible();
    expect(screen.getByText('The original request expired and was not run.')).toBeVisible();
  });
});

/*
  TASK-911. The card was built for attended chat, where the agent is parked
  waiting on the answer. A check-in's transcript draws UNATTENDED rows on it
  too, and for those the run has already ended its turn: the card says so in
  the queue row's own words (`decision-copy.ts`), never "I am holding here".
*/
describe('ApprovalCard — attended vs unattended (TASK-911)', () => {
  it('an attended card says it is holding here, and nothing about a run', () => {
    const { container } = render(
      <ApprovalCard agentName="Scheduler" decision={decisionFixture({ attendance: 'attended' })} onApprove={vi.fn()} onDismiss={vi.fn()} onUndo={vi.fn()} />,
    );
    expect(container).toHaveTextContent(
      'Nothing is sent until you choose. I am holding here, so we can carry straight on.',
    );
    expect(container).not.toHaveTextContent(/unattended run|checked against|expires in/);
  });
  it('an unattended card says where it was held, what it was checked against and when it expires', () => {
    const { container } = render(
      <ApprovalCard agentName="Scheduler" decision={decisionFixture({ attendance: 'unattended' })} onApprove={vi.fn()} onDismiss={vi.fn()} onUndo={vi.fn()} />,
    );
    expect(container).not.toHaveTextContent(/holding here|carry straight on/);
    expect(
      screen.getByText(
        'Held during an unattended run · Scheduler ended its turn rather than wait · checked against: Thursday 9:30 still free for both of you',
      ),
    ).toBeVisible();
    expect(
      screen.getByText('If nobody answers, it expires in about an hour and has to be asked again.'),
    ).toBeVisible();
    expect(container).toHaveTextContent('Nothing happens until you choose.');
  });
  it('a stale unattended card drops the checked-against clause, as the queue row does', () => {
    render(
      <ApprovalCard agentName="Scheduler" decision={decisionFixture({ status: 'stale', staleReason: 'Booked.', freshness: { kind: 'slot-etag', value: 'v', label: 'Thursday 9:30 still free for both of you' } })} onApprove={vi.fn()} onDismiss={vi.fn()} onUndo={vi.fn()} />,
    );
    expect(
      screen.getByText('Held during an unattended run · Scheduler ended its turn rather than wait'),
    ).toBeVisible();
    expect(screen.queryByText(/checked against/)).toBeNull();
  });
});

/*
  S7b-3. The card is drawn from package parts, inside a `DecisionScope` that carries what tests read off it: its test
  id, and the status an answer left the decision in.
*/
describe('ApprovalCard — on package parts (S7b-3)', () => {
  const card = (d: Decision) => (
    <ApprovalCard decision={d} onApprove={vi.fn()} onDismiss={vi.fn()} onUndo={vi.fn()} />
  );

  it("reads each decision's status off the card's scope, open and answered", () => {
    for (const d of [
      decisionFixture(),
      decisionFixture({ status: 'stale', staleReason: 'Booked.' }),
      resolvedFixture('executed'),
      resolvedFixture('dismissed'),
    ]) {
      const { unmount } = render(card(d));
      expect(screen.getByTestId(`approval-${d.id}`)).toHaveAttribute('data-status', d.status);
      unmount();
    }
  });

  it('the card wraps a long token in its question, detail and receipt line', () => {
    /*
      A held tool's name can be one unbroken run (an `mcp.` name carries a hash), and the summary, the detail and the
      approved line can each say it. On a 390px phone it has to wrap inside the card, not push the card and the page
      wider. jsdom lays nothing out, so this pins what the wrap depends on: the words' own box breaks a long token
      (`ax-break-words`), and no flex row between it and the card holds that box at the token's full width
      (`rowItemsThatWontShrink` says why, and what Chrome measured).
    */
    const TOKEN = `mcp.${'c'.repeat(116)}`;
    expect(TOKEN).toHaveLength(120);
    const words = {
      summary: `Wants to use ${TOKEN}`,
      detail: `It stopped before using ${TOKEN} and is waiting for your answer.`,
      approvedText: `${TOKEN} ran`,
    };

    const open = decisionFixture(words);
    const { unmount } = render(card(open));
    const question = cardLanding(open.id);
    expect(question.textContent).toBe(words.summary);
    for (const el of [question, screen.getByText(words.detail)]) {
      expect(el).toHaveClass('ax-break-words');
      expect(rowItemsThatWontShrink(el, screen.getByTestId(`approval-${open.id}`))).toEqual([]);
    }
    unmount();

    const answered = resolvedFixture('executed', words);
    render(card(answered));
    // Undo is on offer. It sits on its own row under the line: beside it, in a row, the line would be held wide.
    expect(screen.getByRole('button', { name: /Undo/ })).toBeInTheDocument();
    const line = cardLanding(answered.id);
    expect(line.textContent).toBe(words.approvedText);
    expect(line).toHaveClass('ax-break-words');
    expect(rowItemsThatWontShrink(line, screen.getByTestId(`approval-${answered.id}`))).toEqual([]);
  });

  it('the card wraps a long token in its stale reason and its notice, which a danger Notice draws', () => {
    // The Notice's words sit in a column that doesn't stretch them; they wrap only if they cap themselves at it.
    const TOKEN = `mcp.${'c'.repeat(116)}`;
    const stale = decisionFixture({ status: 'stale', staleReason: `${TOKEN} changed.` });
    render(
      <ApprovalCard decision={stale} notice={`${TOKEN} is slow.`} onApprove={vi.fn()} onDismiss={vi.fn()} onUndo={vi.fn()} />,
    );
    const scope = screen.getByTestId(`approval-${stale.id}`);
    for (const words of [`${TOKEN} changed.`, `${TOKEN} is slow.`]) {
      // The deepest element in the card holding the sentence: the Notice's own words box.
      const deepest = Array.from(scope.querySelectorAll('*')).filter(
        (n) => (n.textContent ?? '').includes(words) && !Array.from(n.children).some((c) => (c.textContent ?? '').includes(words)),
      );
      expect(deepest, words).toHaveLength(1);
      expect(rowItemsThatWontShrink(deepest[0]!, scope), words).toEqual([]);
    }
  });
});
