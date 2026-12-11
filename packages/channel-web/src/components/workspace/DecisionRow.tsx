/**
 * One decision in the Today queue.
 *
 * Collapsed it is a scannable line. Expanded it shows the paragraph, the actual
 * artifact (the email body, the invite), what the agent promises not to do
 * until told, and the three ways out.
 *
 * PRESENTATIONAL. It renders the row it is handed and calls back; it does not
 * know what approving will do, and it must not guess — `useDecisionQueue` posts
 * and swaps in whatever the server says, and `decision-copy.ts` turns a status
 * into words. This component's whole job is layout and which control to offer.
 * What it draws the way the in-thread `ApprovalCard` does (the stale notice,
 * the body from the preview down, the answers, Undo) comes from
 * `DecisionParts`, so the two can't drift apart; the row keeps its own head.
 *
 * The states worth studying are the ones a happy-path mockup never shows:
 *
 *   - `stale` — approving re-checked the world and found it had moved, so
 *     nothing was executed and the row re-opens saying what changed. The
 *     primary button changes its wording, because approving now means
 *     something different than it did a second ago.
 *   - `approved-pending-agent` — a real yes for an action that HAS NOT
 *     HAPPENED. It reads "it can do this the next time it tries", never "Sent".
 *   - approved-but-deferred — an irreversible action, authorised, still inside
 *     its grace period. Nothing has gone out; Undo genuinely stops it.
 *   - resolved-with-undo — for ten seconds after an action, taking it back is
 *     one click. The button appears ONLY while the server says the row can
 *     still be taken back; a dead Undo on something already sent would promise
 *     a person something we cannot do.
 *
 * IT MOVES FOCUS ONTO ITS OWN ANSWER (TASK-427), for the reason
 * `lib/consent-focus.ts` spells out: the receipt replaces the controls, so
 * without this the browser drops focus on `<body>` and the ten-second Undo is
 * a blind crawl away. The row also declares no consent region of its own —
 * `TodayView` owns that, because the node has to outlive the row.
 */
import { ArrowRight } from 'lucide-react';
import { Button as AxButton, CustomSection, Inline, ListRow, Stack, StatusMark, Text, Timestamp } from '@project-ax/ui';
import { Button } from '@/components/ui/button';
import { DecisionScope } from '@/composites/DecisionScope';
import { useResolutionFocus } from '@/lib/consent-focus';
import { routeLinkProps } from '@/lib/route-link';
import type { Decision, WorkspaceAgent } from '@/lib/workspace-api';
import type { WorkspaceRoute } from '@/lib/workspace-route';
import { STATE_TONE, stateWord } from './bits';
import { ConsentAnnouncement } from './ConsentAnnouncement';
import { AnswerNotice, DecisionAnswers, DecisionBody, DecisionStale, DecisionUndo } from './DecisionParts';
import {
  DECISION_NOTHING_YET,
  DECISION_STALE_ADVICE,
  DECISION_STALE_LEAD,
  DECISION_STALE_SUMMARY,
  decisionOutcome,
  expiresSoonNote,
  undoSecondsLeft,
  type DecisionOutcome,
} from './decision-copy';
import { useDecisionClock } from './use-decision-clock';

/** The dot's colour follows the outcome's tone, so the list scans at a glance. */
const TONE_DOT: Record<DecisionOutcome['tone'], 'working' | 'resting' | 'stopped'> = {
  done: 'working',
  quiet: 'resting',
  bad: 'stopped',
};

interface Props {
  decision: Decision;
  agent: WorkspaceAgent;
  expanded: boolean;
  onToggle: () => void;
  onOpenAgent: () => void;
  /**
   * Follows an in-app link (TASK-932's Open task). Without it the row draws no
   * link, rather than one that goes nowhere; `TodayView` always passes it.
   */
  onNavigate?: (route: WorkspaceRoute) => void;
  onApprove: (scope?: 'once' | 'agent-routines') => void;
  onDismiss: () => void;
  onUndo: () => void;
  /** A POST is in flight for this row: the controls go quiet, never absent. */
  busy?: boolean;
  /** What the last action came back with, when it was not what was asked for. */
  notice?: string | null;
}

export function DecisionRow({
  decision: d,
  agent,
  expanded,
  onToggle,
  onOpenAgent,
  onNavigate,
  onApprove,
  onDismiss,
  onUndo,
  busy = false,
  notice = null,
}: Props) {
  // One clock for the whole row, so the countdown, the undo button and the
  // outcome sentence can never disagree about what time it is.
  const now = useDecisionClock(d);
  const outcome = decisionOutcome(d, now);
  const undoLeft = undoSecondsLeft(d, now);
  const expiry = expiresSoonNote(d, now);
  const stale = d.status === 'stale';
  // Absent reads as null, as in `decisionProvenance`.
  const checkIn = d.checkIn ?? null;
  /*
    Focus follows whatever the row says back, and there are THREE answers, not
    two. Approving a row whose freshness guard trips does not resolve it: the
    machine hands back `status: 'stale'`, the row re-opens as a question with a
    new sentence at the top, and there is no receipt to land on. Ordered to
    match document order below — the last of these to mount owns the ref.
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
          : // Back to being a QUESTION — Undo returns the row to `pending`
            // (`decisions/machine.ts`), so the receipt and its Undo button
            // both unmount and there is no resolution left to land on.
            `open:${d.status}:${d.resolvedAt ?? ''}`;
  const { answerRef, armForResolution } = useResolutionFocus(answerKey);
  /*
    ANNOUNCED, not only focused (TASK-442). Hung ABOVE the branch split on
    purpose: resolving swaps one subtree for another, and a live region that
    went with it would arrive already holding its message, which assistive tech
    does not reliably announce. It lives in the row's `below` slot, which is
    mounted for the collapsed row and the receipt alike.
    `ConsentAnnouncement` carries the rest of the argument.

    THE OPEN BRANCH SPEAKS HERE TOO (TASK-535). Collapsed is the Today
    default, and the stale reason and the notice are drawn only when the row
    is EXPANDED — so a collapsed row that went stale because another tab
    answered it, or picked up a notice with no press behind it, used to say
    nothing at all. The shared region is mounted either way, so it is the one
    place that can say it. Built notice-first, the order `answerKey` uses,
    and the same sentence `ApprovalCard` hands over.

    It does NOT depend on `expanded`. Opening or closing the row is the
    person's own disclosure, not news: a note that flipped between a sentence
    and `null` on toggle would announce the stale reason every time someone
    collapsed the row. The price of that is the next thing.

    ONE VOICE, so the two danger boxes below, the stale reason and the notice
    (`DecisionStale` and `AnswerNotice` in `DecisionParts`), have no live role
    of their own: each is a `Notice` with `announce={false}`. With one, they
    would be a second voice for the same sentence on an expanded row, and an
    expanded row that MOUNTS stale would read out on a page load — the shape
    `ConsentAnnouncement`'s mount rule exists to avoid. They are still the
    visible danger box and still the focus landing for a click (TASK-427).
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
    return (
      <ListRow
        /*
          THE FOCUS TARGET is the receipt line itself: the row's plain title, which `titleRef` makes a landing. Landing
          on it reads out what happened. It is a destination rather than an extra stop in everyone else's Tab order
          (`tabIndex={-1}`), and Undo is the very next tabbable thing after it, so one Tab reaches Undo, well inside the
          ten seconds the window lasts.
        */
        title={outcome.line}
        titleRef={answerRef}
        // The row is one receipt: its mark, the authored line, the way back (Undo, only while the server says it can
        // still be taken back) and, under it, the note and any refusal.
        leading={
          <CustomSection reason="No package part carries data attributes: tests find this decision part, and read its status, by them.">
            <DecisionScope testId={`decision-${d.id}`} status={d.status}>
              <StatusMark tone={STATE_TONE[TONE_DOT[outcome.tone]]} />
            </DecisionScope>
          </CustomSection>
        }
        {...(outcome.note !== null ? { description: outcome.note } : {})}
        {...(undoLeft > 0
          ? {
              trailing: (
                <DecisionUndo
                  secondsLeft={undoLeft}
                  busy={busy}
                  onUndo={onUndo}
                  armForResolution={armForResolution}
                />
              ),
            }
          : {})}
        below={
          <>
            {announcement}
            {/*
              A REFUSED UNDO lands here (TASK-427) — the row is still resolved, the
              Undo button has gone, and this line is the only thing that changed.
              Last among this branch's `answerRef` holders, so it wins the ref.
            */}
            {notice !== null && <AnswerNotice landingRef={answerRef}>{notice}</AnswerNotice>}
          </>
        }
      />
    );
  }

  return (
    <ListRow
      title={stale ? DECISION_STALE_SUMMARY : d.summary}
      meta={
        <>
          <Text role="meta" inline>
            {stale ? agent.name : `${agent.name}, ${stateWord('held').toLowerCase()}`}
          </Text>
          {' · '}
          <Timestamp value={d.createdAt} />
        </>
      }
      onOpen={onToggle}
      /*
        THE QUESTION, and therefore where Undo puts you (TASK-427): undoing re-opens the row, unmounting the receipt
        the person was standing on. The title button is a real control, so it is the landing. Its name IS the
        question (the summary); the row's meta (whose question it is, "waiting on you", and its age) describes it, so
        landing on it reads the question back, then whose it is, and two waiting questions from one agent differ by
        their names.
      */
      titleRef={answerRef}
      leading={
        <CustomSection reason="No package part carries data attributes: tests find this decision part, and read its status, by them.">
          <DecisionScope testId={`decision-${d.id}`} status={d.status}>
            <StatusMark tone={STATE_TONE[stale ? 'stopped' : 'held']} />
          </DecisionScope>
        </CustomSection>
      }
      below={
        <>
          {announcement}
          {expanded && (
            <Stack gap="md">
              {/*
                A FOCUS TARGET, because this is an ANSWER (TASK-427) — approving a
                row the guard trips re-opens it rather than resolving it, so there
                is no receipt to land on and the person would otherwise be left on
                `<body>` in front of a row that looks unchanged. It hangs after
                the title and before the notice: the last holder wins the ref,
                and `answerKey` ranks a notice above the stale reason.
              */}
              {stale && d.staleReason && <DecisionStale reason={d.staleReason} landingRef={answerRef} />}
              {d.detail.length > 0 && (
                <Text role="meta" wrap="words">
                  {d.detail}
                </Text>
              )}
              {/* The preview, the brief, the held call, where it was held, the deadline and the notice: as the card draws them. */}
              <DecisionBody
                decision={d}
                agentName={agent.name}
                showProvenance
                expiry={expiry}
                notice={notice}
                landingRef={answerRef}
              />
              <Inline justify="between" align="center" wrap gap="sm">
                <DecisionAnswers
                  decision={d}
                  agentName={agent.name}
                  busy={busy}
                  onApprove={onApprove}
                  onDismiss={onDismiss}
                  armForResolution={armForResolution}
                  middle={
                    <AxButton size="sm" disabled={busy} onClick={onOpenAgent}>
                      {d.secondaryLabel}
                    </AxButton>
                  }
                  after={
                    /*
                      While a click is in flight we say what we are doing instead of
                      repeating a promise that is no longer the current state. The
                      buttons are DISABLED, not removed — a control that vanishes
                      under the cursor reads as a crash.
                    */
                    <Text role="caption" inline>
                      {busy ? 'Working on it…' : DECISION_NOTHING_YET}
                    </Text>
                  }
                />
                <Inline gap="xs" align="center">
                  {/*
                    TASK-932: the task this check-in's approval came from. Ghost,
                    like its neighbour — Approve stays the one primary action —
                    and BEFORE Open {agent} so Tab runs from the narrow place
                    (this task) to the wide one (the whole agent). A real
                    `<a href>`: a modified or middle click is the browser's.
                  */}
                  {checkIn !== null && onNavigate !== undefined && (
                    <Button asChild size="sm" variant="ghost" className="gap-1.5 text-primary">
                      <a
                        {...routeLinkProps(
                          { kind: 'task', agentId: d.agentId, routineId: checkIn.routineId },
                          onNavigate,
                        )}
                      >
                        Open task
                        <ArrowRight size={11} />
                      </a>
                    </Button>
                  )}
                  <AxButton intent="quiet" size="sm" onClick={onOpenAgent}>
                    {`Open ${agent.name}`}
                  </AxButton>
                </Inline>
              </Inline>
            </Stack>
          )}
        </>
      }
    />
  );
}
