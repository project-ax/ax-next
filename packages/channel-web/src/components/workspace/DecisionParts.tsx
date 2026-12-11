/**
 * The parts of a decision that both of its renderers draw the same way (S7b-3; spec §6.3 rule 8, one pattern in Today
 * and in chat).
 *
 * A decision has two renderers: the in-thread `ApprovalCard` and the Today queue's `DecisionRow`. They used to draw
 * their consent controls in two hand-kept copies, and two copies drift: the card once shipped a "Pick another time"
 * button wired to dismiss (`ApprovalCard.test.tsx`'s header). So what both draw alike is drawn here, once: the stale
 * notice, the body from the preview down, the answers, Undo, and the danger box an answer lands on.
 *
 * Each renderer keeps its own head and its own text order, because the order is function, not look: the card reads
 * question, detail, stale notice; the row reads title, stale notice, detail. Everything here sits under that head.
 *
 * FOCUS (TASK-427). A part that can be an answer takes `landingRef`: the renderer's `answerRef` from
 * `useResolutionFocus`, handed down. The last holder in document order wins it, so a renderer hangs them from the
 * least pressing answer to the most, the reverse of its notice-first `answerKey`: its own head, then the stale
 * notice, then the notice.
 *
 * ONE VOICE (TASK-535). Nothing here speaks. The renderer's `ConsentAnnouncement` is a decision's one voice, so the
 * danger boxes have no live role of their own.
 *
 * EVERY STRING A DECISION CARRIES IS DATA: the summary, the detail, the stale reason, the preview and the notice come
 * from a model, a tool or the server. They are drawn as text in package parts, and no attribute is built from them.
 */
import type { ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import { Button, InsetBlock, Inline, Notice, Stack, Text } from '@project-ax/ui';
import type { useResolutionFocus } from '@/lib/consent-focus';
import type { Decision } from '@/lib/workspace-api';
import { DecisionRequestBlock } from './DecisionRequestBlock';
import { DecisionTaskBlock } from './DecisionTaskBlock';
import {
  DECISION_STALE_ADVICE,
  DECISION_STALE_LEAD,
  alwaysAllowRoutinesLine,
  decisionProvenance,
} from './decision-copy';

/** Where focus can land: the renderer's `answerRef`. */
type Landing = ReturnType<typeof useResolutionFocus>['answerRef'];

/**
 * A danger box the person is moved to when an answer did not land (TASK-427): a resolve that failed, an undo the
 * server refused, an approve that came back stale. Both renderers, open and answered.
 *
 * It is a focus landing, `tabIndex={-1}`: code moves focus onto it and Tab never stops on it, and the `Notice` draws
 * the ring. It has no live role (`announce={false}`), because the renderer's region says the same sentence.
 */
export function AnswerNotice({ landingRef, children }: { landingRef: Landing; children: ReactNode }) {
  return (
    <Notice tone="danger" announce={false} tabIndex={-1} ref={landingRef}>
      {children}
    </Notice>
  );
}

/**
 * Why approving did not go ahead: the freshness guard found the world had moved, so nothing ran, and the decision
 * asks again (`status: 'stale'`). Both renderers, under their own head.
 *
 * It is the answer to that approve, so it is a landing too: there is no receipt to land on, and the person would
 * otherwise be left on `<body>` in front of a decision that looks unchanged. Its words join the way the renderer's
 * `openNote` says them aloud.
 */
export function DecisionStale({ reason, landingRef }: { reason: string; landingRef: Landing }) {
  return (
    <AnswerNotice landingRef={landingRef}>
      <strong>{DECISION_STALE_LEAD}</strong>{' '}
      {reason} {DECISION_STALE_ADVICE}
    </AnswerNotice>
  );
}

/**
 * What an open decision shows from its preview down, in this order on both renderers:
 *
 *   - the preview, the actual artifact (the email body, the invite);
 *   - the brief the held call writes, in its own fields (agent-authored, server-fenced, TASK-906);
 *   - the held call itself (agent-authored, server-fenced, TASK-699);
 *   - where it was held, and what it was checked against while that is still true (`decisionProvenance` says why a
 *     stale decision drops the second half). The row always says it; the card says it only for an unattended
 *     decision, where nobody is parked on the card (TASK-911). A check-in's task name can run to the routine name's
 *     cap with no break in it (TASK-932), so the line wraps.
 *   - when doing nothing runs out: the one choice whose consequence is invisible. `expiry` is null when the deadline
 *     isn't near (`expiresSoonNote`), and the card says it only for an unattended decision.
 *   - the notice, when a resolve did not land. The decision stayed open, and focus comes here for the same reason it
 *     goes to a receipt: the person pressed something, and this is the answer.
 *
 * A fragment: its parts join the renderer's own `Stack`.
 */
export function DecisionBody({
  decision: d,
  agentName,
  showProvenance,
  expiry,
  notice,
  landingRef,
}: {
  decision: Decision;
  agentName: string;
  showProvenance: boolean;
  expiry: string | null;
  notice: string | null;
  landingRef: Landing;
}) {
  return (
    <>
      {d.preview && (
        <InsetBlock>
          <Stack gap="xs">
            {d.preview.meta.length > 0 && <Text role="caption">{d.preview.meta}</Text>}
            <Text>{d.preview.body}</Text>
          </Stack>
        </InsetBlock>
      )}
      {d.task && <DecisionTaskBlock task={d.task} agentName={agentName} />}
      {d.request && <DecisionRequestBlock request={d.request} />}
      {showProvenance && (
        <Text role="caption" wrap="words">
          {decisionProvenance(d, agentName)}
        </Text>
      )}
      {expiry !== null && <Text role="caption">{expiry}</Text>}
      {notice !== null && <AnswerNotice landingRef={landingRef}>{notice}</AnswerNotice>}
    </>
  );
}

/**
 * The ways to answer an open decision, in this order on both renderers: the primary, Always Allow and its line, the
 * renderer's own `middle`, the ghost, and the renderer's own `after`.
 *
 *   - The primary is re-worded "… anyway" on a stale decision: approving now means something it didn't a moment ago.
 *   - Always Allow is offered only when the server offers that scope.
 *   - `middle` is the card's "Edit first" and the row's secondary; `after` is the row's status words.
 *
 * While a click is in flight every button is DISABLED, never removed: a control that vanishes under the cursor reads
 * as a crash. Each answer arms the focus landing before it calls back, so focus follows whatever the decision says.
 */
export function DecisionAnswers({
  decision: d,
  agentName,
  busy,
  onApprove,
  onDismiss,
  armForResolution,
  middle,
  after,
}: {
  decision: Decision;
  agentName: string;
  busy: boolean;
  onApprove: (scope?: 'once' | 'agent-routines') => void;
  onDismiss: () => void;
  armForResolution: () => void;
  middle?: ReactNode;
  after?: ReactNode;
}) {
  return (
    <Inline gap="sm" align="center" wrap>
      <Button
        intent="primary"
        size="sm"
        disabled={busy}
        onClick={() => {
          armForResolution();
          onApprove();
        }}
      >
        {d.status === 'stale' ? `${d.primaryLabel} anyway` : d.primaryLabel}
      </Button>
      {d.approvalScopes?.includes('agent-routines') && (
        <>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              armForResolution();
              onApprove('agent-routines');
            }}
          >
            Always Allow
          </Button>
          <Text role="meta">{alwaysAllowRoutinesLine(agentName)}</Text>
        </>
      )}
      {middle}
      <Button
        intent="quiet"
        size="sm"
        disabled={busy}
        onClick={() => {
          armForResolution();
          onDismiss();
        }}
      >
        {d.ghostLabel}
      </Button>
      {after}
    </Inline>
  );
}

/**
 * Takes an answer back, while the server says it still can be (`undoSecondsLeft` counts the window down in its
 * label). Both renderers' receipts.
 *
 * Pressing it is an answer too: Undo returns the decision to a question, the receipt the person was standing on
 * unmounts, and the armed landing moves focus to the question instead of dropping it on `<body>` (TASK-427).
 */
export function DecisionUndo({
  secondsLeft,
  busy,
  onUndo,
  armForResolution,
}: {
  secondsLeft: number;
  busy: boolean;
  onUndo: () => void;
  armForResolution: () => void;
}) {
  return (
    <Button
      intent="quiet"
      size="sm"
      icon={RotateCcw}
      disabled={busy}
      onClick={() => {
        armForResolution();
        onUndo();
      }}
    >
      Undo · {secondsLeft}s
    </Button>
  );
}
