/**
 * The in-thread approval — the attended half of the model.
 *
 * Same Decision row the Today queue renders; different disposition. Because the
 * conversation is attended, the agent is still parked on `session.next-message`
 * and will execute the call itself the moment this resolves. Nothing re-spawns,
 * nothing is replayed, and the world cannot have moved meaningfully in the
 * seconds involved — which is why this card carries no freshness guard while
 * the queue version does.
 *
 * If the human walks away instead, the reaper ends the turn and this exact
 * decision is waiting in Today. Same row, degraded path.
 *
 * IT RENDERED ON BOTH SURFACES (TASK-261) while chat existed: `/workspace`
 * drew it inside the thread, and the deleted chat UI drew it above the
 * composer via its own `<InThreadApprovals>`. One component, one queue, one
 * set of controls, so neither surface got a second, reduced renderer of the
 * same thing. Chat is gone now, but the shared-component shape stayed —
 * `decision-copy.ts` below still exists to keep this card and `DecisionRow`
 * saying the same thing about the same outcome.
 *
 * IT ALSO DRAWS UNATTENDED ROWS (TASK-911). A task check-in's read-only
 * transcript puts the queue's rows for that run here, and every one of them is
 * `attendance: 'unattended'`: the run ended its turn rather than wait, so
 * nothing is parked on this card and "I am holding here" would be false. For
 * those the card says what the Today row says instead — where it was held,
 * what it was checked against, when it expires, and "Nothing happens until you
 * choose" — from the same `decision-copy.ts` functions. An attended card is
 * unchanged. This is keyed on the row's attendance, not on `readOnly`: the
 * live agent view can draw unattended rows too (a chat's hold reusing an open
 * routine-raised row, or attendance that couldn't be told), and the same
 * words are the true ones there.
 *
 * THE THIRD RENDERER OF ONE ROW (the queue, this, and one day Slack). Every
 * sentence about an OUTCOME comes from `decision-copy.ts`, shared with
 * `DecisionRow`, and a test renders both from one fixture and compares what
 * they say. Two components deciding separately what "approved but not yet done"
 * means is how one of them ends up saying "Sent". What the two draw the same
 * way (the stale notice, the body from the preview down, the answers, Undo)
 * comes from `DecisionParts`; the card keeps its own head and its own receipt.
 *
 * IT MOVES FOCUS ONTO ITS OWN ANSWER (TASK-427). The controls are replaced by
 * the receipt, so without this the browser drops focus on `<body>` and the
 * ten-second Undo in that receipt is ten blind Tabs away. `lib/consent-focus.ts`
 * carries the argument for landing on the outcome line rather than on Undo
 * itself.
 */
import { useState } from 'react';
import {
  Button,
  Card,
  CustomSection,
  Form,
  FormActions,
  Inline,
  Notice,
  Stack,
  StatusBadge,
  Text,
  TextArea,
} from '@project-ax/ui';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DecisionScope } from '@/composites/DecisionScope';
import { useResolutionFocus } from '@/lib/consent-focus';
import type { Decision } from '@/lib/workspace-api';
import {
  DECISION_NOTHING_YET,
  DECISION_STALE_ADVICE,
  DECISION_STALE_LEAD,
  decisionOutcome,
  expiresSoonNote,
  undoSecondsLeft,
} from './decision-copy';
import { ConsentAnnouncement } from './ConsentAnnouncement';
import { AnswerNotice, DecisionAnswers, DecisionBody, DecisionStale, DecisionUndo } from './DecisionParts';
import { useDecisionClock } from './use-decision-clock';

interface Props {
  decision: Decision;
  agentName?: string;
  onApprove: (scope?: 'once' | 'agent-routines') => void;
  onDismiss: () => void;
  onUndo: () => void;
  onEdit?: ((body: string) => Promise<void>) | undefined;
  /** A POST is in flight for this row: controls go quiet, never absent. */
  busy?: boolean;
  /** What the last action came back with, when it was not what was asked for. */
  notice?: string | null;
}

export function ApprovalCard({
  decision: d,
  agentName = 'This agent',
  onApprove,
  onDismiss,
  onUndo,
  onEdit,
  busy = false,
  notice = null,
}: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  // Same clock the queue row uses. The card sits in a transcript rather than a
  // live list, but the two claims it makes are the same two — how long undo has
  // left, and whether a deferred action has gone ahead — and a card that only
  // re-read them when the thread was refetched would sit there offering an undo
  // the server would refuse.
  const now = useDecisionClock(d);
  const outcome = decisionOutcome(d, now);
  const stale = d.status === 'stale';
  // Nobody is parked on an unattended card (TASK-911): see the header.
  const unattended = d.attendance === 'unattended';
  const expiry = unattended ? expiresSoonNote(d, now) : null;
  /*
    Focus follows whatever the card says back. THREE things can be that answer,
    and the third is the one that is easy to miss: approving a row whose
    freshness guard trips does not resolve it — the machine hands back a row
    that is still `pending`-shaped, `status: 'stale'`, and the card RE-OPENS as
    a question with a new sentence at the top of it. No receipt, no notice, and
    on the primary action of a consent surface. Without it in here the person
    is on `<body>` in front of a page that looks like nothing happened.

    Ordered to match document order below, because when two of these are on
    screen at once the last one mounted owns the ref.
  */
  const answerKey =
    /*
      NOTICE FIRST, and this order is load-bearing. A REFUSED undo
      (`DECISION_UNDO_TOO_LATE` — the window shut between the click and the
      server) is the one case where a notice lands on a row that is already
      RESOLVED: the outcome stays exactly as it was, so an outcome-first key
      never changes, nothing fires, and the person is on `<body>` while a red
      line they cannot see says the thing cannot be taken back after all. The
      freshest thing the card has to say always wins — and the nodes below are
      hung in the same order, because the last `answerRef` in document order
      is the one that gets it.
    */
    notice !== null
      ? `notice:${notice}`
      : outcome !== null
        ? `outcome:${d.status}:${d.resolvedAt ?? ''}`
        : stale && d.staleReason !== null
          ? `stale:${d.freshness?.value ?? ''}:${d.staleReason}`
          : // Back to being a QUESTION. Undo inside the window returns the row
            // to `pending` (`decisions/machine.ts`), so the receipt and its
            // Undo button both unmount and there is nothing left in the card
            // that was ever a resolution. Landing on the question is the
            // honest answer: we are asking again, and this says so.
            `open:${d.status}:${d.resolvedAt ?? ''}`;
  const { answerRef, armForResolution } = useResolutionFocus(answerKey);
  /*
    ANNOUNCED, not only focused (TASK-442). Hung ABOVE the branch split on
    purpose: resolving replaces the whole `Card` with the receipt, and a live
    region that went with it would arrive already holding its message, which
    assistive tech does not reliably announce. `ConsentAnnouncement` carries
    the rest of the argument, including why it stays quiet on mount for the
    settled receipts the deleted chat UI drew above its composer.

    THE OPEN BRANCH SPEAKS HERE TOO (TASK-473). Its stale reason and its
    notice are danger `Notice`s below with no live role of their own
    (`DecisionStale` and `AnswerNotice` in `DecisionParts`), so nothing else on
    this card says them when they appear without a click — a queue read
    bringing back `stale`, say. Built notice-first, the order `answerKey` uses;
    the stale sentence is the notice's own words, joined the way it draws them.
  */
  const openNote =
    notice !== null
      ? notice
      : stale && d.staleReason
        ? `${DECISION_STALE_LEAD} ${d.staleReason} ${DECISION_STALE_ADVICE}`
        : null;
  const announcement = (
    <ConsentAnnouncement outcome={outcome} notice={notice} openNote={openNote} />
  );

  if (outcome !== null) {
    const undoLeft = undoSecondsLeft(d, now);
    return (
      <>
        {announcement}
        <CustomSection reason="No package part carries data attributes: tests find this decision part, and read its status, by them.">
          <DecisionScope testId={`approval-${d.id}`} status={d.status}>
            <Stack gap="xs">
              {/*
                THE FOCUS TARGET is the receipt line itself (TASK-427): landing on
                it reads out what happened. It is a destination rather than a stop
                in everyone else's Tab order (`landing` makes it `tabIndex={-1}`),
                and Undo comes right after it with nothing tabbable between them,
                so the ten-second window is one Tab away.

                The line sits straight in the stack, with Undo under it, not beside
                it in a row: a flex row never lets its words narrow below their
                longest unbroken run, and a held tool's name can be one, 120
                characters long, which would push the card wider than a phone.
                Undo has an `Inline` of its own so it keeps its own width.
              */}
              <Text landing wrap="words" ref={answerRef}>
                {outcome.line}
              </Text>
              {undoLeft > 0 && (
                <Inline>
                  <DecisionUndo
                    secondsLeft={undoLeft}
                    busy={busy}
                    onUndo={onUndo}
                    armForResolution={armForResolution}
                  />
                </Inline>
              )}
              {outcome.note !== null && <Text role="caption">{outcome.note}</Text>}
              {/*
                A REFUSED UNDO lands here (TASK-427): the row is still resolved, the
                Undo button has gone, and this notice is the only thing that changed.
                Last among this branch's `answerRef` holders, so it wins the ref over
                the outcome line above — which is what the notice-first key asks for.
              */}
              {notice !== null && <AnswerNotice landingRef={answerRef}>{notice}</AnswerNotice>}
            </Stack>
          </DecisionScope>
        </CustomSection>
      </>
    );
  }

  return (
    <>
      {announcement}
      <CustomSection reason="No package part carries data attributes: tests find this decision part, and read its status, by them.">
        <DecisionScope testId={`approval-${d.id}`} status={d.status}>
          <Card>
            <Stack gap="sm">
              {/* An `Inline`, so the badge keeps its own width: the stack would stretch it across the card. */}
              <Inline>
                <StatusBadge tone="warning" dot>
                  Waiting on you
                </StatusBadge>
              </Inline>
              {/*
                THE QUESTION, and therefore a focus target (TASK-427). Undo re-opens
                this card, which unmounts the receipt the person was standing on — so
                this is where they land, hearing the question they are being asked
                again. It is FIRST in document order among the nodes that share
                `answerRef`, so a stale reason or a notice below it takes precedence,
                as `answerKey` ranks them.
              */}
              <Text role="body-strong" landing wrap="words" ref={answerRef}>
                {d.summary}
              </Text>
              {/*
                The paragraph is shown OUTRIGHT here, where the queue row hides it
                behind a disclosure. The queue is a list to triage; this is a
                conversation the reader is already inside, and there is nothing below
                it competing for the space.

                It is also what lets this card drop the secondary button. `secondaryLabel`
                is "Show me the details" — in the queue that opens the agent, and there
                is nowhere for it to go from inside the thread. The version this
                replaced wired it to DISMISS, so a person asking to see more would have
                turned the request down instead. A control that does something other
                than what it says is worse than no control, so the details are simply
                here and the button is gone.
              */}
              {d.detail.length > 0 && (
                <Text role="meta" wrap="words">
                  {d.detail}
                </Text>
              )}
              {/*
                A stale card in a live thread is rare — the agent is warm and the
                world has had seconds, not hours, to move — but "rare" is not "never",
                and a card that quietly acted on the new situation would be the worst
                version of this surface. Same notice the queue row leads its body
                with, and a focus target for the same reason: approving a row the
                guard trips re-opens it rather than resolving it, so there is no
                receipt to land on. It has no live role of its own: `openNote` above
                is what reads it out when it appears (TASK-473), click or no click.
              */}
              {stale && d.staleReason && <DecisionStale reason={d.staleReason} landingRef={answerRef} />}
              {/*
                The preview, the brief, the held call and, last, the notice: as the
                Today row draws them. Where it was held and when it expires only for
                an unattended decision, where nobody is parked on this card (TASK-911).
              */}
              <DecisionBody
                decision={d}
                agentName={agentName}
                showProvenance={unattended}
                expiry={expiry}
                notice={notice}
                landingRef={answerRef}
              />
              <DecisionAnswers
                decision={d}
                agentName={agentName}
                busy={busy}
                onApprove={onApprove}
                onDismiss={onDismiss}
                armForResolution={armForResolution}
                middle={
                  onEdit && d.preview && !stale ? (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        setDraft(d.preview?.body ?? '');
                        setEditError(null);
                        setEditing(true);
                      }}
                    >
                      Edit first
                    </Button>
                  ) : null
                }
              />
              <Text visuallyHidden>
                {busy
                  ? 'Working on it…'
                  : unattended
                    ? `${DECISION_NOTHING_YET}.`
                    : 'Nothing is sent until you choose. I am holding here, so we can carry straight on.'}
              </Text>
            </Stack>
          </Card>
        </DecisionScope>
      </CustomSection>
      <Dialog open={editing} onOpenChange={open => { if (!editBusy) setEditing(open); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Edit the draft</DialogTitle><DialogDescription>We’ll cancel the current draft and ask the agent to prepare this version. It will ask again before sending.</DialogDescription></DialogHeader>
          <Form onSubmit={() => {
            // FormActions' busy submit swallows a second press; this guards a second submit by other means.
            if (!onEdit || editBusy || !draft.trim()) return;
            setEditBusy(true); setEditError(null);
            void onEdit(draft.trim()).then(() => setEditing(false)).catch(() => setEditError('We couldn’t ask for that edit just now. Please try again.')).finally(() => setEditBusy(false));
          }}>
            <TextArea label="Draft" value={draft} maxLength={8000} onChange={setDraft} rows={5} />
            {editError && <Notice tone="danger">{editError}</Notice>}
            {/* FormActions' Cancel is disabled while the edit is being asked for. */}
            <DialogFooter><FormActions submitLabel="Ask for this version" busy={editBusy} disabled={!draft.trim()} onCancel={() => setEditing(false)} /></DialogFooter>
          </Form>
        </DialogContent>
      </Dialog>
    </>
  );
}
