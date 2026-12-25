/**
 * Today — the queue of things waiting on a human and, below it, the changes
 * agents made to themselves, which are never counted as waiting.
 *
 * Four deliberate properties:
 *
 *   1. The headline is TEMPLATED FROM COUNTS, never generated prose. "Nothing
 *      has gone wrong" being wrong once ends the relationship, so the only
 *      claims made here are ones derived directly from rows that were counted.
 *
 *   2. There is no "Done" filter. Done was a third renderer over the same event
 *      stream that Activity used to own (retired in TASK-972); the reassurance
 *      it carried lives in the sub-line instead.
 *
 *   3. Nothing here is a fixture. The rows are real `@ax/decisions` rows served
 *      by `GET /api/workspace/decisions`, and acting on one posts to the host.
 *      The tasks that need a person come from the shell's one tasks read
 *      (`GET /api/workspace/tasks`, TASK-933), each in its own block with the
 *      approvals raised during its check-ins under it.
 *
 *   4. AN EMPTY QUEUE IS A CLAIM — the most reassuring one this product makes.
 *      It may only be rendered when we actually READ the queue. A failed read
 *      shows the failure, not "nothing is waiting on you"; those two look
 *      identical from the outside and mean opposite things (design H7).
 *      Nor while the queue's read or the first tasks read is still in flight:
 *      until then the headline says it is still checking (TASK-939). The
 *      grants read is the exception: it is one buffer read at mount, and its
 *      failure already stops the empty sentence.
 *
 * The page is a `WorkspacePage` titled "Today" (its one h1). The headline is
 * the description under it, after the date; the filter is the header's action
 * and the home composer its footer, which never scrolls.
 */
import { useState, type ReactNode } from 'react';
import { CheckCircle2 } from 'lucide-react';
import type { ShareRefusal } from '@ax/skills';
import { Card, CustomSection, EmptyState, Icon, Inline, List, ListRow, Notice, Section, Stack, StatusMark, Text, WorkspacePage } from '@project-ax/ui';
import { ConsentRegion } from '@/composites/ConsentRegion';
import { SignInAgainButton } from '@/components/SignInAgainButton';
import type { Decision, WorkspaceAgent } from '@/lib/workspace-api';
import type { DecisionReadError } from '@/lib/workspace-decisions';
import { readNoticeTone } from '@/lib/read-register';
import {
  isJustResolved,
  isOpenDecision,
  type SelfChange,
  type TaskRow,
  type UnavailableAgent,
} from '@/lib/workspace-types';
import type { WorkspaceRoute } from '@/lib/workspace-route';
import type { SkillOffers } from '@/lib/skill-offers';
import type { ShareRequests } from '@/lib/skill-sharing';
import { useFocusInView } from '@/lib/focus-in-view';
import { useStrayPressGuard } from '@/lib/stray-press';
import { todayQueue, waitingOnYou } from '@/lib/today-queue';
import type { TasksReadError } from '@/lib/workspace-tasks';
import { useTaskReplyPoll } from '@/lib/use-task-poll';
import { ShareRefusalRow } from '../skills/ShareRefusalRow';
import { ShareRequestRow } from '../skills/ShareRequestRow';
import { SkillOfferRow } from '../skills/SkillOfferRow';
import { DecisionRow } from './DecisionRow';
import { GrantRow } from './GrantRow';
import { TodayTaskGroup } from './TodayTaskGroup';
import { AgentSelfChanges } from './AgentSelfChanges';
import { selfChangeRows } from '@/lib/workspace-self-changes';
import {
  DECISION_READ_FAILED,
  DECISION_SESSION_EXPIRED,
  GRANT_READ_FAILED,
} from './decision-copy';
import { Elapsed } from './bits';
import type { WorkspaceGrant } from '@/lib/workspace-grant-store';
import type { ResumeGrant } from '@/lib/workspace-resume';

/*
  The heading's job is a COUNT, not a taxonomy — the rows below say what each
  thing is.

  These read "One decision"… until TASK-350, which put capability grants in the
  same queue. A grant is deliberately NOT a decision (2026-09-12: a grant is
  durable and agent-scoped with no recorded call; a decision is a one-shot
  outward action with a verbatim call and a freshness guard — two types, two
  rows, one list), so the old wording made the heading lie about a third of what
  it was counting. An over-specific heading that is sometimes false is worse
  than a general one that is always true, and the zero case already carried no
  noun, so the whole set is nounless now.
*/
const WORDS = [
  'Nothing',
  'One thing',
  'Two things',
  'Three things',
  'Four things',
  'Five things',
];

/** "Juniper and Quill", as the Tasks page names the agents it couldn't read. */
const AGENT_LIST = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });

const AWAY = 'While you were away';
const NONE = { waiting: [], shown: [], read: 'ready' } as const;

interface Props {
  /** The day, as the shell words it: "Friday, August 21". Before the headline in the header's description. */
  date: string;
  /** The shell's Needs you / Working filter, drawn in the header. */
  filterControl: ReactNode;
  /** The home composer, pinned in the page's footer under the body. */
  composer: ReactNode;
  decisions: Decision[];
  /**
   * Open capability grants (TASK-350). A separate array from `decisions`
   * because they are a separate type with a separate lifecycle — they arrive on
   * the turn stream rather than through the decisions fetch, and nothing
   * persists them. They render in the same list and count toward the same
   * heading, which is the whole point: one queue of things waiting on a person.
   */
  grants: readonly WorkspaceGrant[];
  /** A grant was answered or turned down. */
  onGrantResolved: (key: string) => void;
  /**
   * A grant was APPROVED — pick the stopped agent back up (TASK-374). Passed
   * straight to `GrantRow`, which owns the difference between approving and
   * turning down; see there for why the seam is on the row and not here.
   */
  onGranted: ResumeGrant;
  agents: WorkspaceAgent[];
  filter: 'needs' | 'working';
  expandedId: string | null;
  onExpand: (id: string | null) => void;
  onOpenAgent: (id: string) => void;
  /** Where an expanded row's links go: the shell's `navigate` (TASK-932's Open task, to the task page). */
  onNavigate: (route: WorkspaceRoute) => void;
  /**
   * The three ways out of a decision. REQUIRED — the routes behind them ship in
   * the same change as the rows themselves, so there is no longer a state where
   * a decision is on screen with nothing able to resolve it. Deliberately not
   * optional-with-a-no-op-default: a button that swallows a click is worse than
   * a button that is not there, and an optional handler is how the no-op default
   * gets added later without anyone noticing.
   */
  onApprove: (id: string, scope?: 'once' | 'agent-routines') => void;
  onDismiss: (id: string) => void;
  onUndo: (id: string) => void;
  /** Rows with a POST in flight. Their controls go quiet, not absent. */
  busyIds?: ReadonlySet<string>;
  /** Per-row line from an action that failed or was refused. */
  notices?: ReadonlyMap<string, string>;
  /**
   * Non-null means we do not have the QUEUE. Never rendered as an empty queue,
   * and `kind` picks which of two sentences — and which button — the reader
   * gets. Not a string: a raw thrown message used to be printed on this page
   * verbatim, which is how "workspace /decisions → 401" ended up being copy.
   */
  error?: DecisionReadError | null;
  /**
   * True while any read of the queue is in flight, not only the first. Most
   * reads on Today are the first one or Try again (which keeps its error, so
   * the headline says it couldn't check), but a read an agent's page started
   * can still be running when the person arrives here. While one runs and
   * nothing is waiting, the headline says it is still checking. It is not the
   * same as empty (TASK-939).
   */
  loading?: boolean;
  onRetry?: () => void;
  /**
   * How the pending-grants read-back went (TASK-373). `null` = read fine (or
   * not attempted); `'failed'` = blip, retryable; `'expired'` = 401, the
   * session ran out and no retry can work.
   *
   * TASK-350 could say grants "are never unreadable — they arrive on the turn
   * stream rather than through a fetch that can fail". The read-back broke
   * that premise, so the headline may no longer count an empty grants array
   * as an empty day: when this is non-null and nothing else is waiting, the
   * page says it could not check rather than saying nobody needs you (H7).
   */
  grantsError?: 'expired' | 'failed' | null;
  /** Re-read the grants. Only offered on the retryable branch. */
  onRetryGrants?: () => void;
  /** Every task the person owns, from the shell's one tasks read (TASK-933). Today shows the ones that need a person. */
  tasks: readonly TaskRow[];
  /** How that read went: null = fine or still loading; 'failed' (a failed refresh too); 'expired'. */
  tasksError: TasksReadError | null;
  /** A tasks read is in flight: Try again waits for it rather than restarting it. */
  tasksRefreshing: boolean;
  /** The tasks read's first answer hasn't landed (TASK-939): until it does, Today doesn't know whether any task needs the person. */
  tasksChecking: boolean;
  /** Agents whose tasks couldn't be read. */
  unavailableTaskAgents: readonly UnavailableAgent[];
  /** Read the tasks again. */
  onRetryTasks: () => void;
  /** A reply was sent from a task's block. */
  onReplied: () => void;
  /** A bounded reply poll tick: join an in-flight tasks read. */
  onPollTasks: () => void;
  /**
   * What the person's agents changed about themselves lately (TASK-990). An
   * FYI drawn below the queue: it is never an input to `waitingOnYou`, the
   * headline, the summary or the empty-queue claim.
   */
  selfChanges?: readonly SelfChange[] | undefined;
  /**
   * The skills agents offered this person. One they asked for is in the queue and
   * counts; one an agent thought of is a line under "While you were away", and is
   * no more an input to `waitingOnYou` than a self-change is.
   */
  skillOffers?: SkillOffers | undefined;
  /** The skills somebody asks to share with everyone. Admins only: nobody else is given any, or told that there are. */
  shareRequests?: ShareRequests | undefined;
  /** Reads the offers and the requests again. */
  onRetrySkillOffers?: (() => void) | undefined;
  /** What this person asked to share, and an admin said no to: news, which counts for nothing. */
  shareRefusals?: readonly ShareRefusal[] | undefined;
  /** Review a self-change: the shell opens Settings on the Agents tab. Absent → no Review button. */
  onReviewSelfChange?: (() => void) | undefined;
}

export function TodayView({
  date,
  filterControl,
  composer,
  decisions,
  grants,
  onGrantResolved,
  onGranted,
  agents,
  filter,
  expandedId,
  onExpand,
  onOpenAgent,
  onNavigate,
  onApprove,
  onDismiss,
  onUndo,
  busyIds,
  notices,
  error = null,
  loading = false,
  onRetry,
  grantsError = null,
  onRetryGrants,
  tasks,
  tasksError,
  tasksRefreshing,
  tasksChecking,
  unavailableTaskAgents,
  onRetryTasks,
  onReplied,
  onPollTasks,
  selfChanges = [],
  onReviewSelfChange,
  skillOffers = NONE,
  shareRequests = NONE,
  onRetrySkillOffers,
  shareRefusals = [],
}: Props) {
  // This owner outlives task rows: an older run can remove a row before the
  // reply's check-in reports its next ask. Working/route exit stops the clock.
  const replyPoll = useTaskReplyPoll(filter === 'needs', onPollTasks);
  const readable = error === null;
  const grantsUnknown = grantsError !== null;
  // A tasks read that failed, ran out of session, or missed some agents: we
  // don't know every task that might need you (TASK-933).
  const tasksUnknown = tasksError !== null || unavailableTaskAgents.length > 0;
  const now = Date.now();
  const readDecisions = readable ? decisions : [];

  const open = readDecisions.filter(isOpenDecision);
  /*
    A row resolved a moment ago stays put and turns into its own receipt. It is
    also the only place the ten-second Undo lives, so it must not disappear the
    instant the status changes.
  */
  const justResolved = readDecisions.filter((d) => isJustResolved(d, now));
  /*
    TASK-933: a block per task that needs you, then per task that is here only
    for the approvals raised in its check-ins; everything else is `loose`, in
    queue order. Tasks come from their own read, so a task survives an
    unreadable queue the way a grant does.
  */
  const { groups, loose } = todayQueue({ tasks, decisions: readDecisions, agents, now });
  const working = agents.filter((a) => a.state === 'working');
  /*
    Grants are counted with the decisions, not beside them. They are in the same
    list and they ask the same thing of the person, so a heading that counted
    only one of them would be wrong in the ordinary case where both are open.

    TASK-373 — the second half of the old note here is gone: grants DO arrive
    through a fetch that can fail now, so an empty `grants` array is no longer
    evidence that no grant is waiting. What keeps the page honest is the
    headline gate below (never the empty sentence over an unchecked read) and
    the alert the shell renders when the read failed. When something IS
    readable and waiting, the count stands as a floor: true even if the grants
    read knows nothing.

    TASK-933: the sum lives in `waitingOnYou`, which the shell's badge and the
    Needs you tab read too, and it counts tasks that need you as well. Each
    approval counts once, under its task or not, and a task there only for its
    approvals adds nothing.
  */
  const waiting = waitingOnYou({ decisions: readDecisions, grants, tasks, offers: skillOffers.waiting, shareRequests: shareRequests.waiting });
  const askedFor = skillOffers.shown.filter((o) => o.kind === 'asked');
  const ideas = skillOffers.shown.filter((o) => o.kind !== 'asked');
  useFocusInView();
  useStrayPressGuard([
    ...(filter === 'needs'
      ? [
          ...grants.map((g) => g.key),
          ...groups.flatMap((g) => [g.key, ...g.decisions.map((d) => [d.id, isOpenDecision(d)] as const)]),
          ...loose.map((d) => [d.id, isOpenDecision(d)] as const),
          ...askedFor.map((o) => [o.offerId, skillOffers.waiting.includes(o)] as const),
          // Another version to compare with, or a name that is free again, moves its buttons too.
          ...shareRequests.shown.map(
            (r) => [`${r.requestId} ${r.replacesVersion} ${r.nameTaken === null}`, shareRequests.waiting.includes(r)] as const,
          ),
        ]
      : []),
    ...shareRefusals.map((r) => r.requestId),
    ...ideas.map((o) => [o.offerId, skillOffers.waiting.includes(o)] as const),
  ]);
  const news = ideas.length + shareRefusals.length;
  // Once there has been any, its place stays: that is where the keyboard goes when the last one does.
  const [hadNews, setHadNews] = useState(false);
  if (news > 0 && !hadNews) setHadNews(true);
  const skillReads = [skillOffers.read, shareRequests.read];
  const offersExpired = skillReads.includes('expired');
  const offersUnknown = offersExpired || skillReads.includes('failed');
  const signedOut = error?.kind === 'expired' || grantsError === 'expired' || tasksError === 'expired';

  /*
    The headline speaks only for what we could read. While the queue is
    unreadable it says nothing about it — "Nothing is waiting on you" over a
    failed fetch is the single most damaging sentence this page could print.
    The grants read-back is the second way to not know, the tasks read the
    third (TASK-933), and the empty sentence is exactly as false over either.

    A read still in flight is a fourth way not to know (TASK-939). A failure
    outranks it, and a count stands as a floor over it.
  */
  const checking = loading || tasksChecking || skillReads.includes('loading');
  const skillsAsk = askedFor.length > 0 || shareRequests.shown.length > 0;
  const nothingListed =
    open.length === 0 && justResolved.length === 0 && grants.length === 0 && groups.length === 0 && !skillsAsk;
  const headline =
    !readable || (waiting === 0 && (grantsUnknown || tasksUnknown || offersUnknown))
      ? 'We could not check what is waiting on you.'
      : waiting === 0 && checking
        ? 'Checking what is waiting on you…'
        : waiting === 0
          ? 'Nothing is waiting on you.'
          : `${WORDS[waiting] ?? `${waiting} things`} ${waiting === 1 ? 'is' : 'are'} waiting on you.`;

  /*
    A COUNT IS ONLY RENDERED WHEN IT IS POSITIVE.

    This line used to read "0 agents working · 0 waiting on you" beside a green
    tick whenever the workspace was quiet — a reassuring report on a system we
    had not measured. `working` is derived from the activity record
    (`agent-activity:get` — TASK-498 moved it off sandbox liveness, which
    stayed true through every warm idle gap), and when that service is not
    registered every agent reads `resting`, so the zero is not even "nothing
    is happening": it is "we did not look". A zero is a claim; an absent line
    is the truth.
  */
  const summary: string[] = [];
  if (working.length > 0) {
    summary.push(
      `${working.length} ${working.length === 1 ? 'agent' : 'agents'} working`,
    );
  }
  if (waiting > 0) summary.push(`${waiting} waiting on you`);


  /*
    The hint describes an action on a row that exists. Rendered over an empty
    list it was instructions for furniture that is not there. "Line" also read
    like a phone line — these are rows.
  */
  /*
    Keyed on decisions, not on `waiting`. The sentence is about opening a row to
    see its detail, and only a decision row expands — a grant is already open
    and has its buttons on show. Counting grants here printed "Open a row…" over
    a queue with no expandable row in it, and (before the gate above was fixed)
    over no visible rows at all.
  */
  const hint =
    filter === 'needs'
      ? open.length > 0
        ? 'Open a row to see the detail and act on it.'
        : null
      : working.length > 0
        ? 'Read-only — nothing here asks anything of you.'
        : null;

  const agentFor = (id: string) => agents.find((a) => a.id === id);

  /*
    `inBlock`: the row is drawn inside a task's block (TASK-933). It gets no
    `onNavigate`, so its expanded detail draws no Open task of its own: the
    block's heading already has one, always visible, and two identical links in
    one block are noise (decisions row 8). A loose row never carries a check-in
    label, so it draws no link either way.
  */
  const renderRow = (
    d: Decision,
    expandable: boolean,
    { inBlock = false }: { inBlock?: boolean } = {},
  ) => {
    const agent = agentFor(d.agentId);
    /*
      A decision whose agent is not in the roster has nowhere to be shown — the
      row is built around the agent's name and the link to it. It is dropped
      rather than rendered nameless, and it cannot silently be the only thing in
      the queue: the server ACLs the list against the same roster, so the two
      agree by construction.
    */
    if (!agent) return null;
    return (
      <DecisionRow
        key={d.id}
        decision={d}
        agent={agent}
        expanded={expandable && expandedId === d.id}
        onToggle={() => {
          if (expandable) onExpand(expandedId === d.id ? null : d.id);
        }}
        onOpenAgent={() => onOpenAgent(d.agentId)}
        {...(inBlock ? {} : { onNavigate })}
        onApprove={(scope) => onApprove(d.id, scope)}
        onDismiss={() => onDismiss(d.id)}
        onUndo={() => onUndo(d.id)}
        busy={busyIds?.has(d.id) === true}
        notice={notices?.get(d.id) ?? null}
      />
    );
  };

  return (
    <WorkspacePage
      title="Today"
      description={
        <>
          {date} · <Text inline>{headline}</Text>
        </>
      }
      actions={filterControl}
      footer={composer}
    >
      {readable && summary.length > 0 && (
        <Inline gap="sm">
          <Icon icon={CheckCircle2} tone="accent" />
          <Text role="meta">{summary.join(' · ')}</Text>
        </Inline>
      )}

      {error !== null && (
        /*
          THE REGISTER FOLLOWS THE FACT. `destructive` is the red one and it
          says "something has gone wrong" — true of a blip, and not true of a
          session that simply ran out. Sitting the signed-out sentence in red
          would contradict the sentence itself.

          The branch this comment used to spell out inline now lives in
          `readAlertVariant` (TASK-290), unchanged in behaviour: this page has
          no automatic retry, so it passes no `retrying` and a blip is terminal
          until the reader clicks — `destructive`. The clause about the
          in-thread card came off: that card draws a SPENT retry budget red now
          too, for the same reason this one does, and it stays neutral only
          while an attempt is genuinely still coming — a state this page is
          never in.

          NOTHING RAW IS RENDERED HERE ANY MORE.

          This box used to end with `{error}` — the thrown message, in mono,
          verbatim. On a 401 that read "workspace /decisions → 401" to a
          person, which is a request path and a status code standing in for
          a sentence, on the one screen whose own comment already forbade
          exactly that. The message now goes to a `console.warn` and the
          reader gets authored copy instead.

          Two branches, because the two need different people to act. A blip
          is ours to retry. An expired session is not retryable at all —
          every retry returns the same 401 — so the offer is to sign in.
        */
        <Notice
          tone={readNoticeTone(error.kind)}
          {...(error.kind !== 'expired' && onRetry ? { action: { label: 'Try again', onClick: onRetry } } : {})}
        >
          {error.kind === 'expired' ? (
            <Stack gap="sm" align="start">
              {DECISION_SESSION_EXPIRED}
              {/*
                A console line was all a failed sign-in used to produce, on the
                one screen where this is the only way forward (TASK-288). The
                shared button owns the failure now.

                Rendered directly rather than through an `onSignIn` prop: there
                is exactly one way into this app, the in-thread card uses the
                same component, and an optional prop would be how a no-op
                default gets added later and swallows the click.
              */}
              <SignInAgainButton />
            </Stack>
          ) : (
            DECISION_READ_FAILED
          )}
        </Notice>
      )}

      {grantsError !== null && (
        /*
          The pending-grants read-back failed (TASK-373). A SECOND alert, not a
          branch inside the one above, on purpose: the decisions list and the
          grants list are two fetches of two collections, either can fail alone,
          and one sentence covering both would have to say "we could not check"
          about a list that DID come back. Each alert names its own fact and its
          own retry — a Try again that re-runs the fetch that failed, never a
          decoration on a button that cannot work.

          Same two-branch shape as the queue alert, for the same reason: a 401
          is the session running out, and every retry returns the same 401, so
          the offer there is sign-in rather than a button that cannot move.
        */
        <Notice
          tone={readNoticeTone(grantsError)}
          {...(grantsError !== 'expired' && onRetryGrants
            ? { action: { label: 'Try again', onClick: onRetryGrants } }
            : {})}
        >
          {grantsError === 'expired' ? (
            <Stack gap="sm" align="start">
              {DECISION_SESSION_EXPIRED}
              <SignInAgainButton />
            </Stack>
          ) : (
            GRANT_READ_FAILED
          )}
        </Notice>
      )}

      {tasksUnknown && (
        /*
          The tasks read failed, or missed some agents (TASK-933). A THIRD
          alert, for the same reason the grants one is its own: a third fetch of
          a third collection, with its own Try again. A failed read nothing will
          retry is `destructive` (`lib/read-register.ts`), and the Tasks page
          draws the same failure the same way. Tasks we did read still show
          below; this says which part we couldn't check.
        */
        <Notice
          tone={readNoticeTone(tasksError ?? 'failed')}
          {...(tasksError !== 'expired'
            ? { action: { label: 'Try again', onClick: onRetryTasks, busy: tasksRefreshing } }
            : {})}
        >
          {tasksError === 'expired' ? (
            <Stack gap="sm" align="start">
              {DECISION_SESSION_EXPIRED}
              <SignInAgainButton />
            </Stack>
          ) : (
            <Stack gap="sm" align="start">
              {tasksError === 'failed' && <Text role="meta">We couldn’t check your tasks just now.</Text>}
              {unavailableTaskAgents.length > 0 && (
                <Text role="meta">
                  {`We couldn’t check tasks from ${AGENT_LIST.format(
                    unavailableTaskAgents.map((a) => a.agentName),
                  )}, so some may be missing.`}
                </Text>
              )}
            </Stack>
          )}
        </Notice>
      )}

      {offersUnknown && !(offersExpired && signedOut) && (
        /* The skills that ask, with their own alert like the others. One Sign in on the page is enough. */
        <Notice
          tone={readNoticeTone(offersExpired ? 'expired' : 'failed')}
          {...(!offersExpired && onRetrySkillOffers !== undefined
            ? { action: { label: 'Try again', onClick: onRetrySkillOffers } }
            : {})}
        >
          {offersExpired ? (
            <Stack gap="sm" align="start">
              {DECISION_SESSION_EXPIRED}
              <SignInAgainButton />
            </Stack>
          ) : (
            'We couldn’t check for skills that wait for your answer.'
          )}
        </Notice>
      )}

      <Stack gap="sm">
        {/*
          The card is the list. With no list to show — the read failed and the
          alert above has already said so — an empty bordered box adds a second
          place for the eye to land and nothing for it to read there. The
          "Working" filter is unaffected: it is built from the roster, which
          loaded.

          GRANTS SURVIVE AN UNREADABLE QUEUE. The decisions read and the grants
          read are separate — a failure of one says nothing about the other — so
          hiding a row we did read would re-create the exact dead-end this card
          removes: an agent stopped at the wall, a person who cannot answer, and
          a turn that goes nowhere, triggered by an unrelated failure on a
          different route. When the GRANTS read itself is the one that failed,
          the alert above says so; the headline refuses the empty sentence, and
          this list simply shows whatever rows we do have.
        */}
        {/*
          THE CONSENT REGION (TASK-427), OUTSIDE the gate below on purpose.
          Answering a grant removes its row, and answering the last one can take
          the whole list card with it — so a region drawn inside the gate would
          unmount along with the thing it exists to catch, and focus would land
          on `<body>` at the top of the document. `ConsentRegion` draws no box
          of its own around its rows, so an empty one is zero-height.

          The name stays true when it is empty: it is still your queue when
          there is nothing in it. `DecisionRow` needs none of this — its receipt
          replaces its controls in place, so it focuses its own outcome line and
          Undo is one Tab from there.
        */}
        <CustomSection reason="No package part marks the box a consent answer hands focus back to: a named group that code can focus, drawn outside the gate so it outlives its rows.">
          <ConsentRegion label="Your queue">
            {(filter === 'needs' && readable
              ? !(checking && nothingListed)
              : readable ||
                filter === 'working' ||
                (filter === 'needs' && (grants.length > 0 || groups.length > 0 || skillsAsk))) && (
              <Card flush>
                {filter === 'needs' ? (
                  <>
                    {/*
                      One list for the whole queue, so the list owns the dividers between its rows whatever kind they are.

                      Grants sit above the decisions. A held action is waiting; an
                      agent that hit the wall is STOPPED until this is answered, so it
                      is the more urgent of the two and goes where the eye lands
                      first. They are also the rows most likely to be unfamiliar, and
                      burying an unfamiliar row under familiar ones is how it goes
                      unread.
                    */}
                    {(grants.length > 0 || groups.length > 0 || loose.length > 0 || skillsAsk) && (
                      <List label="Waiting on you">
                        {grants.map((g) => (
                          <GrantRow
                            key={g.key}
                            grant={g}
                            agentName={agentFor(g.agentId)?.name ?? null}
                            onResolved={onGrantResolved}
                            onGranted={onGranted}
                          />
                        ))}
                        {/*
                          Tasks that need you, then tasks there for their approvals
                          (TASK-933). A task's approvals render as ONE array in queue
                          order, so an answer turns a question into its receipt in place,
                          under the same instance, and the receipt keeps focus.
                        */}
                        {groups.map((g) => (
                          <TodayTaskGroup
                            key={g.key}
                            group={g}
                            onNavigate={onNavigate}
                            onReplied={onReplied}
                            onCheckInStarted={() => replyPoll.start('reply')}
                          >
                            {g.decisions.map((d) => renderRow(d, isOpenDecision(d), { inBlock: true }))}
                          </TodayTaskGroup>
                        ))}
                        {/*
                          The other approvals, also as ONE array in queue order. They used
                          to be open rows then receipts, two sibling arrays: an answer
                          moved the row from one to the other, React mounted a new one,
                          and focus fell to `<body>` with Undo out of reach (TASK-933,
                          pinned in `consent-focus.test.tsx`).
                        */}
                        {loose.map((d) => renderRow(d, isOpenDecision(d)))}
                        {/* Last: nothing is held up by these. */}
                        {askedFor.map((o) => <SkillOfferRow key={o.offerId} offer={o} agentName={agentFor(o.agentId)?.name} />)}
                        {shareRequests.shown.map((r) => <ShareRequestRow key={r.requestId} request={r} />)}
                      </List>
                    )}
                    {readable && nothingListed && !checking && (
                      /*
                        The headline already said the queue is empty. Saying it again
                        two inches lower tells a first-timer nothing; what they do not
                        know is what this list is FOR, and this is the one moment they
                        have the attention to read it.

                        While a read is in flight, the headline says it is still
                        checking and nothing is drawn here: "nothing is waiting"
                        flashing up before the rows arrive is the same claim, just
                        briefer (TASK-939).
                      */
                      <EmptyState title="When an agent hits something it wants your OK on, it’ll wait for you here." />
                    )}
                  </>
                ) : working.length === 0 ? (
                  <EmptyState title="Nobody is mid-task right now." />
                ) : (
                  <List label="Working now">
                    {working.map((a) => (
                      <ListRow
                        key={a.id}
                        title={a.name}
                        leading={<StatusMark tone="info" />}
                        // `now` is null until something real produces the activity line
                        // (AW-8/AW-14). The name and the state dot already say "working";
                        // a placeholder phrase here would read as a report.
                        {...(a.now ? { description: a.now } : {})}
                        meta={
                          <>
                            {a.counter ? `${a.counter.done} of ${a.counter.total} ${a.counter.unit} · ` : ''}
                            <Elapsed since={a.startedAt} />
                          </>
                        }
                        onOpen={() => onOpenAgent(a.id)}
                      />
                    ))}
                  </List>
                )}
              </Card>
            )}
          </ConsentRegion>
        </CustomSection>
        {hint !== null && <Text role="meta">{hint}</Text>}
      </Stack>

      {/* Its own consent region, for the reason "Your queue" is. */}
      {(news > 0 || hadNews) && (
        <CustomSection reason="No package part marks the box a consent answer hands focus back to: a named group that code can focus, which outlives its rows.">
          <ConsentRegion label={AWAY}>
            {news > 0 && (
              <Section title={AWAY} description={shareRefusals.length === 0 ? 'Ideas from your agents. They can wait.' : 'It can all wait.'}>
                <Card flush>
                  <List label={AWAY}>
                    {shareRefusals.map((r) => <ShareRefusalRow key={r.requestId} refusal={r} />)}
                    {ideas.map((o) => <SkillOfferRow key={o.offerId} offer={o} agentName={agentFor(o.agentId)?.name} />)}
                  </List>
                </Card>
              </Section>
            )}
          </ConsentRegion>
        </CustomSection>
      )}

      {/*
        TASK-990 — an FYI, not a row in the queue. Last child, outside the
        consent region and whichever filter is on; the changes never reach
        `waitingOnYou`, the headline or the summary above.
      */}
      <AgentSelfChanges rows={selfChangeRows(selfChanges, agents)} onReview={onReviewSelfChange} />
    </WorkspacePage>
  );
}
