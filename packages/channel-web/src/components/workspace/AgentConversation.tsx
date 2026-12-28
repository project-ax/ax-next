/**
 * The agent's current conversation.
 *
 * One continuous thread per agent, compacted rather than forked — the `fold`
 * message is the compaction summarize rung surfaced as a fact the user can see
 * rather than an invisible cost optimisation. Past conversations live in the
 * rail, and routine fires never appear in this thread, or 612 unattended runs
 * would bury the two conversations the human actually had. A task's check-in
 * is read on its own page instead (`TaskCheckinPage`, TASK-911), which draws
 * it with this component, read-only. That is why `agent` is only an id and a
 * name.
 */
import { ActivitySteps } from '@/composites/ActivitySteps';
import { ConsentRegion } from '@/composites/ConsentRegion';
import { NoteBox } from '@/composites/NoteBox';
import { StillWorking } from '@/composites/StillWorking';
import { ThreadGrants } from '@/composites/ThreadGrants';
import { TurnAnchor } from '@/composites/TurnAnchor';
import type { Offer } from '@ax/skills';
import { questionOf, SkillOfferCard } from '@/components/skills/SkillOfferCard';
import { groupReplies, type ReplyGroup, type ThreadItem } from '@/lib/reply-groups';
import { useNewSkillOffer, useSkillOffers } from '@/lib/skill-offers';
import { useStepSkills, type StepSkills } from '@/lib/step-skills';
import { useStrayPressGuard } from '@/lib/stray-press';
import { withUndone } from '@/lib/undone-changes';
import { MemoryFixesContext, useFixLedger } from '@/lib/use-conversation-memory';
import {
  Fragment,
  lazy,
  Suspense,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Layers, Plus, Square } from 'lucide-react';
import { Announcer, AsyncState, Button, Card, Composer, CustomSection, Divider, EmptyState, Image, Inline, List, Markdown, Message, Notice, Stack, Text, Thread } from '@project-ax/ui';
import { workspaceApi } from '@/lib/workspace-api';
import { signInWithGoogle } from '@/lib/auth';
import { readNoticeTone } from '@/lib/read-register';
import { askOwnerInstead, turnErrorText } from '@/lib/turn-error-labels';
import { canManageAgent } from '@/lib/agent-sharing';
import type { PickedSkill } from '@/lib/skill-picks';
import { chatPlace, clearSent, readDraft, setDraft as saveDraft, useDraft, type DraftFile } from '@/lib/workspace-draft-store';
import { LeftOutSkills, leftOutWords } from '../skills/LeftOutSkills';
import { AddToMessage, PickedSkills } from './AddToMessage';
import {
  composerSendBlock,
  useWorkspaceAttachments,
} from '@/lib/workspace-attachments';
import { isOpenDecision } from '@/lib/workspace-types';
import type { DecisionReadError } from '@/lib/workspace-decisions';
import type {
  Decision,
  ThreadMessage,
  WorkspaceAgent,
  WorkspaceReadStatus,
} from '@/lib/workspace-api';
import type { WorkspaceGrant } from '@/lib/workspace-grant-store';
import type { ResumeGrant } from '@/lib/workspace-resume';
import { returnFocusToConsentRegion } from '@/lib/consent-focus';
import { ApprovalCard } from './ApprovalCard';
import { GrantRow } from './GrantRow';
import { ReplyActions, useCopiedNews } from './ReplyActions';
import {
  COMPOSER_HOLD_COPY,
  COMPOSER_OTHER_CHAT_COPY,
  DECISION_SESSION_EXPIRED,
  DECISION_THREAD_READ_FAILED,
} from './decision-copy';
import { ArtifactCard } from './ArtifactCard';
import { isFileDownloadLink } from '@/lib/file-download-links';
import { WorkspaceAttachmentChip } from './WorkspaceAttachmentChip';
import { AxDesignMark } from '@/components/AxDesignMark';
import pearlOrb from '@/assets/design/pearl-orb.svg';
import { AttachmentChip } from '@/components/AttachmentChip';
import { GeneratedFileChip } from './GeneratedFileChip';
import { agentConversationId } from '@/lib/new-agent-return-focus';

/*
  LAZY on purpose. The frame carries ~355 KB of vendored strings (chart.js,
  html-to-image, base64 fonts) that only a thread with a visual in it needs;
  imported statically they would ride in the entry chunk every page loads.
  `visual-doc` above is the small, asset-free module — safe to import here.
*/
const VisualFrame = lazy(() => import('./visual/VisualFrame'));

/**
 * What this thread can honestly say about its approvals.
 *
 * The three WIRE answers, plus one that never crosses the wire. `expired` is a
 * 401 on the client's queue read — a fact about the reader's SESSION, not about
 * the read — and it is the only one of the four where "Try again" is the wrong
 * offer, because every retry returns the same 401 until they sign in. Same line
 * TASK-276 drew on Today and on the in-thread card; drawing it differently here
 * would leave one surface pointing at a button that cannot work.
 */
export type ApprovalRead = WorkspaceReadStatus | 'expired';

/**
 * How a thread's approval cards were read: the server's per-thread read folded
 * with the queue's (AgentView's rule, shared with a check-in's page, TASK-911).
 * An expired session outranks a failed read, because Try again can't fix it.
 */
export function approvalReadFrom(
  thread: WorkspaceReadStatus,
  queueError: DecisionReadError | null,
): ApprovalRead {
  if (queueError?.kind === 'expired') return 'expired';
  if (thread === 'failed' || queueError !== null) return 'failed';
  return thread;
}

/**
 * What the transcript amounts to right now, as one string — TASK-418's growth
 * signal for the stick-to-bottom rule.
 *
 * TEXT LENGTHS, NOT THE TEXT. This runs on every render of a thread that can be
 * hundreds of turns long, and the question it answers is only "did anything get
 * bigger or change shape". A length is enough for that and costs nothing;
 * joining the whole transcript would allocate the conversation twice a token
 * during streaming.
 *
 * The switch is exhaustive on purpose rather than falling back to `m.id`: the
 * variants that grow (a streaming `agent` text, a `steps` row gaining steps)
 * are exactly the ones a default clause would silently stop tracking, and
 * `ThreadMessage` is a list this file's own header says gains producers.
 */
function threadGrowthKey(thread: readonly ThreadMessage[]): string {
  return thread
    .map((m) => {
      switch (m.kind) {
        /*
          No text of its own: the card is drawn from the `decisions` prop, so
          its height changes without this key changing — a resolving approval
          swaps buttons for an undo row. That growth is the `ResizeObserver`'s
          to catch, not this key's, which is exactly why the hook has one.
        */
        case 'approval':
          return `approval:${m.id}`;
        case 'steps':
          return `steps:${m.id}:${m.text.length}:${m.steps.length}`;
        /*
          A user message grows when its files are drawn (TASK-424), and
          `text.length` cannot see that: a caption-less attachment has an empty
          text and a bubble taller than nothing.

          WHAT THIS TERM DOES NOT COVER, said plainly because the first draft of
          this comment got it wrong. It is NOT what catches the live name-only
          chip becoming a reloaded thumbnail — that count is 1 on both sides.
          What catches THAT is the `m.id` term: the transient turn is
          `pending-user` and the re-read turn is a real `turnId`, so the key
          changes anyway. And the image decoding after layout is caught by
          neither; that is the `ResizeObserver`'s job (TASK-418's own note says
          so, and it is why the hook has one).
        */
        case 'user':
          return `user:${m.id}:${m.text.length}:${(m.attachments ?? []).length}`;
        /*
          A visual is a block that appears without the text changing — on a
          tool-only turn there is no text at all — so its count is part of
          the key, the same way a user message's files are.
        */
        case 'agent':
          return `agent:${m.id}:${m.text.length}:${(m.visuals ?? []).length}`;
        case 'status':
        case 'fold':
        case 'stopped':
          return `${m.kind}:${m.id}:${m.text.length}`;
        /*
          A replayed failure (TASK-498). The id is NOT enough on its own: the
          display log folds turn-errors per originating turn, so a re-fire
          comes back under the SAME id carrying a different reason — and a
          detail line appearing under the label is a row that grew. Same rule
          as every sibling above, for the same reason.
        */
        case 'error':
          return `error:${m.id}:${m.reason}:${(m.detail ?? '').length}`;
        /*
          THE EXHAUSTIVENESS IS ENFORCED, not merely intended. `tsconfig.base`
          does not set `noImplicitReturns`, so without this a seventh
          `ThreadMessage` kind would quietly return `undefined` here and stop
          being tracked — silently, which is the failure this key exists to
          prevent. `workspace-types.ts` says the union is meant to gain
          producers, so make the next one a compile error.
        */
        default: {
          const unreached: never = m;
          return unreached;
        }
      }
    })
    .join('|');
}

interface Props {
  agent: Pick<WorkspaceAgent, 'id' | 'name' | 'access'>;
  thread: ThreadMessage[];
  /**
   * The conversation `thread` was read from, or `null` when the agent has
   * never had one.
   *
   * Needed to draw a person's own attachments (TASK-424): `GET /api/files`
   * scopes every download to a conversation, so without this id a committed
   * file has an attachment id and still no URL. A null id is not an error
   * here — the chip falls back to naming the file, which is the whole point of
   * the card.
   */
  conversationId: string | null;
  decisions: Decision[];
  readOnly: boolean;
  /**
   * TASK-1093 — said where the composer would be, when `readOnly` because the
   * conversation takes its messages somewhere else (a Slack DM thread: "Reply
   * there"). A neutral note, not an alarm: nothing went wrong. Without it a
   * read-only thread simply has no composer.
   */
  readOnlyNote?: string;
  /**
   * TASK-1203 — a line under the composer, tied to the field with
   * `aria-describedby`. AgentView sets it for a team agent ("its memory is
   * shared with anyone who talks to it"). Never drawn when `readOnly`: there is no composer.
   */
  composerNote?: string;
  /**
   * TASK-1093 — a "New chat" button inside the read-only note, so the reader
   * who landed on a thread they can't write to has the way out right where
   * they went to type. The same action as the sidebar's New chat. Only drawn
   * with the note.
   */
  onNewChat?: () => void;
  /** The composer waits: a message is on its way to the agent, or its reply is being written. */
  busy?: boolean;
  /**
   * A reply is being written in this chat. Not what `busy` says: with only a message on its way, a reply that broke off
   * before it is still what it was.
   */
  streaming?: boolean;
  /**
   * The next message would go to another chat, which is on its way to the screen. Nothing is sent until it is there.
   * Typing goes on: it is this chat's draft.
   */
  sendHeld?: boolean;
  /**
   * Stop the reply that is streaming (TASK-688). While `busy`, a Stop button
   * takes the Send button's slot; without a handler there is no Stop at all,
   * and the composer is exactly what it was — Send, quiet, until the reply
   * ends. OPTIONAL, because a Stop that swallows the click is worse than none,
   * and most callers of this component (every test that renders it bare) have
   * no turn to stop.
   */
  onStop?: () => void;
  /**
   * A Stop has been sent and the turn has not wound down yet. The button goes
   * quiet rather than vanishing — the person just clicked it, and a control
   * that disappears under the cursor reads as having done nothing.
   */
  stopping?: boolean;
  /**
   * TASK-689 — a turn has just finished and the thread's re-read has not
   * landed, so what `thread` holds is not yet the durable truth. An empty one
   * doesn't get the "Nothing here yet" copy: a new agent's greeting would
   * vanish, the pane say it is empty, and the greeting reappear. And a reply
   * without a time still counts as being written (`isAtWork`): it hasn't broken
   * off, its time comes with the read. The composer is untouched — `busy` is
   * the composer's, and extending it would disable every send for the length of
   * a re-read.
   */
  settling?: boolean;
  /**
   * TASK-695 — a failure strip for the last turn is on screen above this pane.
   * When the thread is empty (a hidden kickoff failed: the person sent nothing
   * and the hello never came) that strip already says what to do and where to
   * do it, so the empty-thread copy stands down rather than saying the same
   * thing in a second voice. It touches ONLY that copy, and the copy
   * comes back the moment the strip is dismissed, so the pane is never left
   * with nothing on it.
   */
  failureStripShown?: boolean;
  /**
   * `files` are the uploaded files this message carries, in pick order, whole:
   * with the id the wire needs, the name and type the transcript needs
   * (TASK-424 — the caller has to draw the person's own file in their bubble,
   * and an id alone cannot be drawn), and the bytes a message that never went
   * takes back to the box with it. An EMPTY LIST AND AN OMITTED ONE MEAN THE
   * SAME THING: a plain text-only send, which is why the text-only path still
   * calls this with one argument. So for `skills`, the ones that were picked.
   *
   * `false` means nothing was sent, and the words are kept.
   */
  onSend: (text: string, files?: readonly DraftFile[], skills?: readonly PickedSkill[]) => boolean | void;
  /** What the last message went without: picked skills that were gone, by name. */
  leftOut?: readonly string[];
  /** The message box takes the keyboard each time this goes up while it is on screen. */
  typeHere?: number;
  /**
   * The three ways out of a decision. REQUIRED: the routes behind them ship
   * with the rows, so there is no longer a state where a card is on screen with
   * nothing able to resolve it. Not optional-with-a-default — a card whose
   * buttons swallow the click is worse than no card, and a default no-op is
   * exactly how one gets added later without anyone noticing.
   */
  onApprove: (id: string, scope?: 'once' | 'agent-routines') => void;
  onDismiss: (id: string) => void;
  onUndo: (id: string) => void;
  /** Rows with a POST in flight. Their controls go quiet, never absent. */
  busyIds?: ReadonlySet<string>;
  /** Per-row line from an action that failed or was refused. */
  notices?: ReadonlyMap<string, string>;
  /**
   * How the approval set behind this thread was read — see `AgentView`, which
   * folds the two reads that stand behind it into this one answer.
   *
   * REQUIRED, and deliberately not optional-with-an-`'ok'`-default. The default
   * would be the exact claim this prop exists to stop us making by accident:
   * "nothing is waiting on you". That claim once got made because a caller
   * passed the queue's rows and handlers and quietly left its error behind, and
   * an optional prop is how the next such omission would stay invisible.
   */
  approvalRead: ApprovalRead;
  /** Re-runs every read behind `approvalRead` — see `AgentView`, which owns the list. */
  onRetryApprovals: () => void;
  /**
   * Open capability grants PRESENCE ROUTED HERE (TASK-351) — the ones this
   * agent raised while the person is demonstrably reading this thread. The
   * shell decides, because the shell owns the route (see
   * `workspace-grant-presence.ts`); this draws what it is handed.
   *
   * These are the queue's own row objects, not copies, and the Today queue is
   * still showing every one of them. That is the invariant: one grant, one
   * identity, two render sites, never two live copies. `onGrantResolved` is the
   * store's `resolve`, so answering here drops the row for both sites.
   *
   * REQUIRED, like `decisions` and for the same reason: a thread that silently
   * drew no grants is indistinguishable from an agent that asked for nothing,
   * and a default of `[]` is how the next caller forgets to pass them.
   */
  grants: readonly WorkspaceGrant[];
  /** A grant here was answered or turned down. The store's `resolve`. */
  onGrantResolved: (key: string) => void;
  /**
   * A grant here was APPROVED — pick the stopped agent back up (TASK-374).
   * Forwarded to the same `GrantRow` Today uses, so a grant answered in the
   * thread and one answered in the queue do the same thing.
   */
  onGranted: ResumeGrant;
  /**
   * WHICH conversation the `thread` above is (TASK-418) — scroll position is
   * meaningless across a change of it.
   *
   * This component is mounted ONCE per agent and un-keyed: `AgentView` swaps
   * `thread` under it when the person opens another chat from the sidebar or
   * starts a new one (`switchTo`, `startNewChat`), and only an agent switch
   * remounts it (`AgentView` is keyed by agent). The `Thread` scroller is
   * therefore the same DOM element across a chat swap, and a raw `scrollTop`
   * from the previous conversation carried onto a different one lands wherever
   * it happens to land. Changing this lands the new conversation on its newest
   * line instead (it is `Thread`'s `conversationKey`).
   *
   * OPTIONAL, and the default is not a guess: absent means "the thread on
   * screen is one continuous conversation", which is true of every caller that
   * never swaps it — the surface behaves exactly as it did before TASK-418.
   * `AgentView` is the one caller that does swap, and it passes this. (Compare
   * `approvalRead`, which is required precisely because ITS default would make
   * a claim about data — "nothing is waiting on you" — rather than describe the
   * caller's own shape.)
   */
  conversationKey?: string;
  /**
   * TASK-1017 — what every agent-file chip rechecks its file on: it checks
   * again whenever this moves. `AgentView` passes a count of successful
   * DURABLE thread reads (never the live frames it appends while a turn runs),
   * plus one for each turn whose stream failed (a failure re-reads nothing):
   * a landed turn is usually two reads, a decision raised mid-turn adds one,
   * so a turn costs a couple of checks per chip rather than one per frame that
   * comes and goes. Not the read's length: that can stay put across a turn, as
   * answered approval cards drop out while the new turn's messages arrive.
   *
   * OPTIONAL: absent means `thread` has no live frames in it, so its own length
   * is that same signal.
   */
  fileRecheckKey?: number;
  /** Open an artifact in the viewer (owned by `AgentView`). Cards need it. */
  onOpenArtifact?: (artifactId: string) => void;
}

export function AgentConversation({
  onOpenArtifact,
  agent,
  thread,
  conversationId,
  decisions,
  readOnly,
  readOnlyNote,
  composerNote,
  onNewChat,
  busy = false,
  streaming = false,
  sendHeld = false,
  onStop,
  stopping = false,
  settling = false,
  failureStripShown = false,
  onSend,
  leftOut = [],
  typeHere = 0,
  onApprove,
  onDismiss,
  onUndo,
  busyIds,
  notices,
  approvalRead,
  onRetryApprovals,
  grants,
  onGrantResolved,
  onGranted,
  conversationKey = 'one-conversation',
  fileRecheckKey = thread.length,
}: Props) {
  const composerNoteId = useId();
  /*
    TASK-393 — the draft lives in `workspace-draft-store.ts`, by its chat, and
    nowhere else: it survives this component's remount (`AgentView` is `key`ed
    by `agentId`), and under another chat it is that chat's own that shows.
  */
  const place = chatPlace(agent.id, conversationId);
  const { text: draft, skills, problem } = useDraft(place);
  const setDraft = (value: string) => saveDraft(agent.id, conversationId, value);
  const { attachments, add, remove, retry, sendBlock } = useWorkspaceAttachments(place);
  // Read-only is how a Slack thread and a task's check-in are drawn, where somebody else may have asked. A routine's
  // conversation opened by its address isn't read-only, and names and links are right there: a routine runs as its
  // owner, and only the owner can read the conversation.
  const stepSkills = useStepSkills(thread, conversationId, !readOnly);
  // A reply with no time of its own is still being written, but only while something is at work: one that broke off gets
  // no time either. A reply that has just ended waits for the read that brings it back.
  const isAtWork = streaming || settling;

  /*
    TASK-275 — the composer holds while an approval is open IN THIS THREAD.
    `decisions` is the GLOBAL queue (every agent), so `decisions.some(...)`
    alone would quiet this composer over somebody else's waiting approval —
    the false hold the review caught. The thread's own approval pointers are
    the scope: this is the same linkage the `ThreadRow` renderer below uses to
    draw each card, so the hold and the card can never disagree about which
    thread a decision belongs to. No focus moves anywhere; the polite
    announcer below says the one stable sentence.
  */
  const held = thread.some(
    (m) =>
      m.kind === 'approval' &&
      decisions.some((d) => d.id === m.decisionId && isOpenDecision(d)),
  );

  /*
    THE ATTACHMENT HOLD, decided by the same shared rule the home composer
    uses (`lib/workspace-attachments`) rather than by a second copy of it here.
  */
  const attachBlock = composerSendBlock(
    sendBlock,
    draft.trim() !== '' || skills.length > 0,
    attachments.length,
  );

  /*
    BOTH HOLDS CAN BE TRUE AT ONCE, and they are not equals, so the approval
    one is shown first. It is a fact about the agent — the turn is parked
    server-side and nothing the person types moves it until they answer — where
    the attachment hold is a fact about this draft that they can clear in a
    second. The attachment hold is not lost, only queued behind it: it still
    stops the send, and its sentence takes the spot the moment the approval is
    answered.
  */
  // Not beside a reply on its way: `busy` has the field then, and the chat is mostly there before it ends.
  const otherChat = sendHeld && !busy ? COMPOSER_OTHER_CHAT_COPY : null;
  const holdReason = held ? COMPOSER_HOLD_COPY : (otherChat ?? attachBlock ?? problem);

  const send = () => {
    // From the draft itself: a second press can come before the first one is drawn.
    const { text, files, skills } = readDraft(place);
    const v = text.trim();
    if ((v === '' && skills.length === 0) || busy || held || sendHeld || attachBlock !== null) return;
    // One argument when nothing is attached — see the prop doc. An empty list
    // and no list are the same send, and the text-only call stays the call it
    // was before a file could ride along with it.
    const went = skills.length > 0 ? onSend(v, files, skills) : files.length > 0 ? onSend(v, files) : onSend(v);
    if (went === false) return;
    // The files only now. The chips stood for files that are already on the
    // server and have just been handed to the agent; leaving them would put the
    // same file on the next message too. So for the skills.
    clearSent(place, { text, files, skills });
  };

  /*
    TASK-688 — STOP TAKES SEND'S SLOT WHILE A REPLY RUNS.

    Not beside it: two icon buttons side by side would move the field on every
    turn, and the Send that would be left sitting there is busy for the whole
    reply (it sends nothing until the turn ends), so it has nothing to say. One
    slot, one 40px square, the one job that makes sense right now.

    Held or not, Stop is offered: an approval hold parks the turn server-side,
    that turn is still running, and taking the way out away because a question
    is open would strand someone with an agent they cannot stop.

    FOCUS. Both buttons are the same element (the package `Composer` swaps
    the name and icon, not the button), and Stop is never natively disabled
    (a Stop on its way is `aria-busy`), so a keyboard user who pressed Stop is
    still standing on it when the turn ends, now as Send. <body> stays on the
    list for a click that never focused the button (Safari does not focus a
    button on click). Either way the next thing they want is to type, so the
    field takes focus back — but ONLY from those two places and ONLY if Stop
    was clicked: someone who moved on while the reply finished is standing
    where they chose to.
  */
  const showStop = busy && onStop !== undefined;
  // Read off the thread it is drawn in, so the announcement and the note can
  // never disagree about whether a stop is on screen.
  const stoppedShown = thread.some((m) => m.kind === 'stopped');
  const aboutStop = stopping ? 'Stopping.' : stoppedShown ? 'Stopped.' : '';
  /*
    What the chat's announcer says. With nothing else to say, the question on a skill's card that has just come in, for
    someone who can't see it come: never the steps, and by the offer's id, so a newer version of it is said again.
    A thread that is only read here has no field to hold up, so it speaks of nothing but Stop.
  */
  const words = stopping || readOnly ? aboutStop : held ? 'Your agent is waiting for your approval.' : (otherChat ?? attachBlock ?? problem ?? aboutStop);
  const newOffer = useNewSkillOffer(conversationId, words === '');
  // Set after the announcer is there, as one that mounts with words in it isn't reliably heard, and said once.
  const [aboutLeftOut, setAboutLeftOut] = useState('');
  const wentWithout = !readOnly && leftOut.length > 0 ? leftOutWords(leftOut) : '';
  useEffect(() => setAboutLeftOut(wentWithout), [wentWithout]);
  const isSayingIt = aboutLeftOut !== '' && words === '' && newOffer === null;
  useEffect(() => (isSayingIt ? () => setAboutLeftOut('') : undefined), [isSayingIt]);
  const [announced, sayCopied] = useCopiedNews(
    newOffer === null ? { children: words || aboutLeftOut } : { children: questionOf(newOffer), sequence: newOffer.offerId },
  );
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  // Only when it goes up while this is on screen: coming back to a chat takes nobody's keyboard.
  const typedHere = useRef(typeHere);
  useEffect(() => {
    if (typeHere === typedHere.current) return;
    typedHere.current = typeHere;
    fieldRef.current?.focus();
  }, [typeHere]);
  const actionRef = useRef<HTMLButtonElement>(null);
  const stopClicked = useRef(false);
  /*
    TASK-1093 — a read-only (Slack) thread has no field: Stop rides in the
    "reply in Slack" note and is simply removed when the turn ends, dropping
    focus on <body>. There the next thing a person can do is start a New chat,
    so focus goes to that button, or to the note itself when there is none.
  */
  const noteRef = useRef<HTMLDivElement>(null);
  const noteNewChatRef = useRef<HTMLButtonElement>(null);
  // A layout effect, not a passive one (TASK-790): the field takes focus in
  // the same commit that turns Stop back into Send, so there is no tick where
  // focus sits on the button or <body> and a fast typist's key goes nowhere.
  useLayoutEffect(() => {
    if (busy || !stopClicked.current) return;
    stopClicked.current = false;
    const at = document.activeElement;
    if (at !== null && at !== document.body && at !== actionRef.current) return;
    if (fieldRef.current !== null) fieldRef.current.focus();
    else (noteNewChatRef.current ?? noteRef.current)?.focus();
  }, [busy]);

  /*
    TASK-418 — the transcript follows the newest line.

    It did not, and the walk measured the cost: after a send, `scrollTop` was 0
    with the reply 471px below the fold. The reply was there and correct; it was
    off-screen, which reads to a person as "the agent didn't respond".

    THE RULE: stick to the bottom only when the reader was already at (or within
    a line of) it — the package `Thread` owns it and explains why (its
    `internal/stick-to-bottom.ts`). Someone who has scrolled up to read earlier
    history is left exactly where they are, because dragging them back down on
    every streamed token is the worse bug.

    `contentKey` is the growth signal, and it is deliberately not `thread`
    itself: `AgentView` rebuilds `liveThread` (`[...detail.thread]` plus the
    in-flight turn) on EVERY render, so an identity dep would re-pin on
    keystrokes in the composer. It is also deliberately not `thread.length`: a
    streaming reply is one message whose text lengthens, so a length key would
    pin on the first token and let the rest run off the bottom.

    `approvalRead` is in it because the alert at the foot of the transcript
    appears and disappears with it, and that is content growing too.

    NOT WRAPPED IN `useMemo`, deliberately. The dep would have to be `thread`,
    which is a fresh array every render, so the memo would never hit — it would
    only look like it did. The join is over string lengths, so it is cheap.

    Everything that grows the transcript WITHOUT changing this string — an image
    decoding, a font swapping, an approval card resolving — is caught by
    `Thread`'s own `ResizeObserver` on its column, which is why this key does
    not chase `decisions`.
  */
  const { shown, waiting } = useSkillOffers();
  const offers = shown.filter((o) => o.conversationId !== null && o.conversationId === conversationId);
  useStrayPressGuard([
    ...thread.flatMap((m) => (m.kind === 'approval' ? decisions.filter((d) => d.id === m.decisionId) : [])).map((d) => [d.id, isOpenDecision(d)] as const),
    ...offers.map((o) => [o.offerId, waiting.includes(o)] as const),
    ...grants.map((g) => g.key),
  ]);
  const contentKey = `${approvalRead}#${threadGrowthKey(thread)}#${offers.map((o) => o.offerId).join()}`;

  const welcome = thread.length === 0 && offers.length === 0 && !readOnly && !settling && !failureStripShown && grants.length === 0;

  /*
    Under the transcript and in its column (`Thread`'s footer), so none of it
    scrolls away with what was said: the grants waiting on the reader, then the
    composer, or the read-only note in the composer's slot. A `Stack` spaces
    the footer's parts; the column's width and side padding, and the space
    under the composer, are `Thread`'s.
  */
  const footer = (
    <Stack gap="md">
      {/*
        THE SECOND RENDER SITE (TASK-351). Above the composer, where chat put
        it, and OUT OF BAND: not a `ThreadMessage` variant and not a transcript
        row, because a grant has no recorded call and is not part of what was
        said. (`kind: 'approval'` above is the `Decision` row and stays exactly
        that.)

        Same `GrantRow` as Today, in the frame Today gives its list
        (`ThreadGrants`, which also caps it at a composer's height), so it
        reads as the same kind of object in both places. A second, reduced
        renderer on the surface most people use is how the two would drift
        into asking the same question two different ways.

        NOT gated on `readOnly`. The composer is hidden while a Slack thread
        is open, but a grant is not about the transcript being read — it is a
        live question that stops this agent until it is answered, and hiding it
        because the thread on screen takes its messages elsewhere is exactly
        the orphaning this card exists to prevent.
      */}
      {/* The consent region (TASK-427) sits OUTSIDE the `grants.length > 0` gate, so it outlives the last grant: see `ConsentRegion`. */}
      <CustomSection reason="No package part marks the box a consent answer hands focus back to: a named group that code can focus, drawn outside the gate so it outlives its rows.">
        <ConsentRegion label={`Permission requests for ${agent.name}`}>
          {grants.length > 0 && (
            <CustomSection reason="No package part caps a flush card's body at a composer's height and scrolls the grants list inside it, so the composer stays on screen; the test id on it is incidental.">
              <ThreadGrants>
                <List label="Waiting on you in this chat">
                  {grants.map((g) => (
                    <GrantRow
                      key={g.key}
                      grant={g}
                      agentName={agent.name}
                      onResolved={onGrantResolved}
                      onGranted={onGranted}
                    />
                  ))}
                </List>
              </ThreadGrants>
            </CustomSection>
          )}
        </ConsentRegion>
      </CustomSection>

      {readOnly && readOnlyNote !== undefined && (
        /*
          In the composer's own slot, so the reader finds the answer where
          they went to type. `role="note"`, not the Alert's default `alert`:
          an assertive announcement on every open of a thread that is simply
          read-only here would be noise.

          Stop rides along while a reply runs. The composer is where Stop
          lived, and a turn that came in from Slack is still this person's to
          stop from here — the interrupt route asks whose conversation it is,
          not where it came from. Without this, replacing the composer quietly
          took away a control that worked.

          It behaves as the composer's Stop does. While a stop is on its way it
          goes busy: still named "Stop", `aria-busy`, a second press ignored.
          Not disabled, which would drop a keyboard user's focus to <body>.
          The button goes when the turn ends. If the reader pressed it and is
          still on it, focus moves to New chat, or to the note when there is
          none (TASK-1093, above).
        */
        <CustomSection reason="No package part is a note that code can focus: the read-only note sits in the composer's slot, and focus lands on it after Stop when there is no New chat.">
          <NoteBox focusable noteRef={noteRef}>
            {/*
              The composer announcer's twin, for the composer's Stop that lives
              here now: the package `Announcer`, in the DOM for as long as the
              note is, so "Stopping." and "Stopped." are changes to a live
              region rather than a region inserted with its words (the
              announcement screen readers drop). Scoped to the note, so it
              never doubles the composer's — the two are never on screen
              together.
            */}
            <Announcer {...announced} />
            {/* No live role of its own: the note is not news on every open, and the announcer above speaks Stop. */}
            <Notice tone="info" announce={false}>
              <Stack gap="sm" align="start">
                <Text role="meta">{readOnlyNote}</Text>
                <Inline gap="sm" wrap>
                  {showStop && onStop !== undefined && (
                    <Button
                      intent="secondary"
                      size="sm"
                      icon={Square}
                      busy={stopping}
                      onClick={() => {
                        stopClicked.current = true;
                        onStop();
                      }}
                    >
                      Stop
                    </Button>
                  )}
                  {onNewChat !== undefined && (
                    <Button ref={noteNewChatRef} intent="secondary" size="sm" icon={Plus} onClick={() => onNewChat()}>
                      New chat
                    </Button>
                  )}
                </Inline>
              </Stack>
            </Notice>
          </NoteBox>
        </CustomSection>
      )}
      {/* A check-in's page has neither the note nor the composer, and a copy is announced there too. */}
      {readOnly && readOnlyNote === undefined && <Announcer {...announced} />}
      {!readOnly && (
        <Stack gap="sm">
          {attachments.length > 0 && (
            <Inline gap="sm" wrap>
              {attachments.map((a) => (
                <WorkspaceAttachmentChip
                  key={a.id}
                  attachment={a}
                  onRemove={() => remove(a.id)}
                  onRetry={() => retry(a.id)}
                />
              ))}
            </Inline>
          )}
          {/*
            TASK-275 — the hold reason, as real DOM text above the field: the
            same sentence as `/`. Shown for `held` and for an attachment hold,
            never for `busy` (a reply on its way is not something the reader
            has to do anything about).
          */}
          {holdReason !== null && <Text role="meta" wrap="words">{holdReason}</Text>}
          {holdReason === null && leftOut.length > 0 && <LeftOutSkills titles={leftOut} />}
          <PickedSkills place={place} fieldRef={fieldRef} disabled={busy || held} />
          {/*
            The composer's voice: the package `Announcer`. Polite, in the DOM
            for as long as the composer is, and changing its words in place,
            because a region inserted WITH its words is the announcement screen
            readers drop most often.

            It is a SEPARATE node from the cards above (TASK-275): one stable
            sentence that changes only when the answer to "is something
            waiting" changes, and outside any ticking counter (a settled
            receipt's `Undo | Ns` re-renders once a second, which would bury
            the sentence that mattered).

            TASK-688 — the same node says "Stopping." while a Stop is on its way
            and "Stopped." once the note is in the thread, rather than the note
            carrying a live role of its own.

            No test id: this surface renders other `status` nodes (each approval
            card's, an attachment chip's line), so tests find this one with
            `composerAnnouncer()`.
          */}
          <Announcer {...announced} />
          <Composer
            spacious={welcome}
            label={`Message ${agent.name}`}
            hideLabel
            fieldRef={fieldRef}
            value={draft}
            onChange={setDraft}
            placeholder={`Message ${agent.name}`}
            // A reply on its way is `busy`, not `disabled`: the field goes read-only and Send goes busy, so
            // whoever pressed Enter keeps their focus in the field instead of being dropped on <body>.
            busy={busy}
            // Attachment holds must leave the field available to fix the message.
            disabled={held}
            aria-describedby={composerNote !== undefined ? composerNoteId : undefined}
            tools={<AddToMessage place={place} fieldRef={fieldRef} disabled={busy || held} onFiles={add} />}
            leading={<AxDesignMark small />}
            onSend={send}
            sendDisabled={held || sendHeld || attachBlock !== null}
            sendDisabledReason={otherChat ?? undefined}
            actionRef={actionRef}
            onStop={showStop ? () => {
              stopClicked.current = true;
              onStop();
            } : undefined}
            stopping={stopping}
          />
          {composerNote !== undefined && (
            <Text role="meta" wrap="words" id={composerNoteId}>
              {composerNote}
            </Text>
          )}
          {/*
            No suggestion chips. They were authored prose in the prototype and
            the wire never carried them — a chip that puts words in the user's
            mouth is only worth it when something real proposes them.
          */}
        </Stack>
      )}
    </Stack>
  );

  /*
    What was fixed or undone here is this chat's to know, not one reply's: `AgentView` keeps it, with the rail beside the
    chat. A chat drawn outside it (a check-in's page) keeps its own.
  */
  const shared = useContext(MemoryFixesContext);
  const own = useFixLedger(`${agent.id}\u0000${conversationId ?? ''}`);
  const ledger = shared ?? own;

  const transcript = (
    /*
      The transcript is the package `Thread`: a scroll region named for the
      agent. It is in the Tab order (`tabIndex={0}`, since S5b-2b), so a
      keyboard can scroll a transcript with nothing focusable in it, and code
      can still focus it: the standard landing spot when a control that had
      focus is about to unmount. It is outlined when focused, so a sighted
      keyboard user sees where they landed, and the reader's next Tab then
      continues from the conversation instead of from the top of the page. It
      follows the newest line (above).

      Two focus hand-offs land on it:
        - a finished create (TASK-533) finds it by its `id`
          (`agentConversationId`, see `lib/new-agent-return-focus.ts`);
        - it is the CONSENT REGION for the approval cards inside it (TASK-536):
          a receipt that retires with focus still on it hands focus here on the
          way out (`ThreadApproval`), found by the `data-thread` the package
          renders on it (`lib/consent-focus.ts`). The name stays true with no
          card in it.

      `centered` is the welcome: the column, composer included, centres in the
      pane, and starts at the top once it is taller than the pane.
    */
    <Thread
      label={`Conversation with ${agent.name}`}
      id={agentConversationId(agent.id)}
      conversationKey={conversationKey}
      contentKey={contentKey}
      centered={welcome}
      footer={footer}
    >
      {withOffers(withUndone(groupReplies(thread), ledger), offers).map((row) => {
        if ('offer' in row) {
          const { offer } = row;
          return (
            <Message key={`offer:${offer.offerId}`} from="agent" author={agent.name}>
              <Card flush>
                <List label="A skill for you">
                  <SkillOfferCard offer={offer} />
                </List>
              </Card>
            </Message>
          );
        }
        const { item, i } = row;
        /*
          A reply that ran tools arrives as several stored turns; it is
          drawn as one — steps above, answer, then what it made. See
          `lib/reply-groups.ts`.
        */
        if (item.kind === 'reply') {
          return (
            <AgentReply
              // Its first turn's id. A key that changes while the agent works closes an open line and takes the keyboard.
              key={`${i}:${item.turnIds[0]}`}
              reply={item}
              agent={agent}
              conversationId={conversationId}
              fileRecheckKey={fileRecheckKey}
              isAtWork={isAtWork}
              onCopied={sayCopied}
              stepSkills={stepSkills}
              {...(onOpenArtifact !== undefined ? { onOpenArtifact } : {})}
            />
          );
        }
        const m = item.message;
        /*
          Position AND id, not `m.id` alone: on a duplicate id React would
          drop or duplicate a `ThreadRow`. Cost of the position-bearing key:
          a remount whenever a
          message moves. Turns only grow at the end, but the server appends
          approval pointers AFTER every turn, so a new turn lands ABOVE an
          open card — a remount that drops a focused card's focus. That is
          why `AgentView.load` holds every pointer in its previous slot
          (`keepAnsweredApprovals`, TASK-543). A compaction rewrite of the
          head still remounts the tail.
        */
        return (
          <ThreadRow
            key={`${i}:${m.id}`}
            m={m}
            agent={agent}
            conversationId={conversationId}
            fileRecheckKey={fileRecheckKey}
            isAtWork={isAtWork}
            onCopied={sayCopied}
            {...(onOpenArtifact !== undefined ? { onOpenArtifact } : {})}
            decisions={decisions}
            onApprove={onApprove}
            onDismiss={onDismiss}
            onEdit={readOnly ? undefined : async (decisionId, body) => {
              await onDismiss(decisionId);
              const read = await workspaceApi.decision(decisionId);
              if (read.decision.status !== 'dismissed') throw new Error('Draft was not cancelled');
              const sent = onSend(`Please prepare a revised draft using this text. Ask me before sending it:\n\n${body}`);
              if (sent === false) throw new Error('Another chat is on its way');
            }}
            onUndo={onUndo}
            {...(busyIds !== undefined ? { busyIds } : {})}
            {...(notices !== undefined ? { notices } : {})}
          />
        );
      })}

      {/*
        TASK-250 — a thread with no turns says so, but only where it can
        say it honestly. This is where the messages would be, because that
        is where the reader is looking for them.

        `!readOnly` IS THE HONESTY GATE, not a style choice. `AgentView`
        passes `readOnly={inSlack}` (TASK-1093): a Slack DM thread, which
        takes its messages in Slack and has no composer here — the
        read-only note sits in the composer's slot instead. The welcome
        copy invites the reader to type below, so over a read-only thread
        it would point at a box that is not there and contradict the note
        that says to reply in Slack. A read-only thread with zero messages
        therefore keeps rendering nothing but that note.

        The live side has no matching hole: `AgentView` renders "Loading…"
        while `detail` is null, so `liveThread` reaches zero length only
        once the detail read has landed and come back with no turns. And a
        zero-turn transcript can carry no approval pointer either — an
        approval is raised during a turn — so this copy does not overlap
        with the read notice below even when that read failed.

        `grants.length === 0` IS THE SECOND HALF OF THAT SWEEP, and it is
        not symmetry. The grants block below is gated on neither `readOnly`
        nor the thread, and presence admits a row on agent id alone
        (`grantBelongsInThread`) — no conversation id, no emptiness test
        — while the store is seeded at mount from `GET /grants`, which is
        how one raised while the workspace was closed arrives. So a grant
        left open on a past conversation, or raised on a routine fire —
        which this file's header says never appears in the thread at all —
        lands here over an empty one. Without this condition the reader
        gets "send something below, {name} picks it up from there"
        directly above a card that is BLOCKING {name} until they answer
        it: an invitation to start, over the thing actually waiting. The
        grant card then speaks alone, which is what the read-only note
        does over an empty Slack thread for the same reason.

        No suggestions, no example prompts, nothing about what the agent
        can do. It names where the reader is and what the box below is
        for, and stops there.
      */}
      {welcome && (
        <Stack gap="md" align="center">
          <Image src={pearlOrb} alt="" size="lg" />
          <EmptyState
            title="Nothing here yet"
            description={`This is where you and ${agent.name} talk. Send something below — ${agent.name} picks it up from there.`}
          />
        </Stack>
      )}

      {/*
        The notice sits where the missing cards would have been — the foot
        of the thread — because that is the spot the reader is about to
        draw a conclusion from. A banner at the top would be answering a
        question they have not asked yet.

        The two states we cannot see through get one — `failed`, which is
        ours to retry, and `expired`, which is the reader's to sign back
        into. `ok` and `unavailable` get nothing, and `unavailable` is the
        one worth spelling out: it means this deployment has no decisions
        producer at all, so no decision can exist and a thread without
        approval cards is COMPLETE, not short. A notice there would raise
        doubt about a thread we can vouch for.
      */}
      {(approvalRead === 'failed' || approvalRead === 'expired') && (
        /*
          THE REGISTER FOLLOWS THE FACT, the same way it does on Today.
          `destructive` is the red one and it says something has gone wrong,
          which is true of a blip and untrue of a session that simply ran
          out. And the offer follows the fact too: a blip is ours to retry,
          an expired session is not retryable at all.

          `readNoticeTone` owns the branch since TASK-290; behaviour here
          is unchanged. No `retrying` is passed because there is no
          automatic retry behind this read — `useDecisionQueue` never got
          one — so the failure is terminal until the reader clicks.

          Either offer is the `Notice`'s own action, under its words.
        */
        <Notice
          tone={readNoticeTone(approvalRead)}
          action={
            approvalRead === 'failed'
              ? { label: 'Try again', onClick: onRetryApprovals }
              : {
                  label: 'Sign in',
                  onClick: () => {
                    // Fire-and-forget, exactly as Today and the in-thread
                    // card do it: on success it navigates away, and a
                    // misconfigured provider throws with nowhere here to say
                    // why. Caught so that is a console line, not an unhandled
                    // rejection.
                    void signInWithGoogle().catch((err: unknown) => {
                      console.warn('[decisions] could not start sign-in', err);
                    });
                  },
                }
          }
        >
          {approvalRead === 'expired' ? DECISION_SESSION_EXPIRED : DECISION_THREAD_READ_FAILED}
        </Notice>
      )}
    </Thread>
  );
  return <MemoryFixesContext.Provider value={ledger}>{transcript}</MemoryFixesContext.Provider>;
}

/**
 * The thread's rows, each with its place, and the skills offered in this chat, each under the reply that raised it: the
 * first one that ended after the offer was made. A reply that is still coming in has no end yet, so it is the last one.
 */
function withOffers(items: ThreadItem[], offers: readonly Offer[]): Array<{ item: ThreadItem; i: number } | { offer: Offer }> {
  // The newest comes first in the list, and last in the chat.
  const left = [...offers].reverse();
  const rows: ReturnType<typeof withOffers> = [];
  items.forEach((item, i) => {
    rows.push({ item, i });
    const said = item.kind === 'reply' ? item : item.message;
    if (said.kind !== 'reply' && said.kind !== 'agent' && said.kind !== 'steps') return;
    const ended = Date.parse(said.at);
    while (left[0] !== undefined && Date.parse(left[0].createdAt) <= ended) rows.push({ offer: left.shift()! });
  });
  return [...rows, ...left.map((offer) => ({ offer }))];
}

/**
 * One approval card's row in the transcript, and where its focus goes when it
 * leaves (TASK-536).
 *
 * The row is an agent turn (`Message`): the agent is the one asking. Its root,
 * which holds the avatar and the card, is what `Message`'s `ref` reaches, and
 * its column lets the card narrow to the thread, so a long tool name in the
 * card wraps instead of widening the transcript.
 *
 * A receipt does retire: once its row is no longer just-resolved, the next
 * thread read stops carrying it (`keepAnsweredApprovals`), and a keyboard user
 * may still be standing on it. The browser's rule for a focused node that
 * disappears is `<body>`, the top of the document. So on the way out, and only
 * if focus is inside this row, focus goes to the transcript's consent region
 * instead: the reader stays in the conversation and their next Tab continues
 * from there.
 *
 * A LAYOUT effect's cleanup, because React runs it while the row is still in
 * the document — `closest` cannot walk up from a detached node.
 */
function ThreadApproval({ agentName, children }: { agentName: string; children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = row.current;
    return () => {
      if (node !== null && node.contains(document.activeElement)) {
        returnFocusToConsentRegion(node);
      }
    };
  }, []);
  return (
    <Message from="agent" author={agentName} ref={row}>
      {children}
    </Message>
  );
}

/**
 * One row of the transcript, by its kind: the person's message, a fold, a
 * stop, the status line, a replayed failure, an approval card, or a lone agent
 * message (drawn by `AgentReply`, like the replies `groupReplies` folds).
 * Named `ThreadRow` so it never reads as the package `Message`, which draws
 * the person's and the agent's turns inside it.
 */
function ThreadRow({
  m,
  onOpenArtifact,
  agent,
  conversationId,
  fileRecheckKey,
  isAtWork,
  onCopied,
  decisions,
  onApprove,
  onDismiss,
  onEdit,
  onUndo,
  busyIds,
  notices,
}: {
  m: ThreadMessage;
  onOpenArtifact?: (artifactId: string) => void;
  agent: Pick<WorkspaceAgent, 'id' | 'name' | 'access'>;
  /** See `Props.conversationId` — what turns an attachment id into a URL. */
  conversationId: string | null;
  /**
   * TASK-1017 — see `Props.fileRecheckKey`: handed to every agent-file chip,
   * which checks its file again when this moves, so a file the agent deleted
   * in a later turn reads "No longer available" once that turn has ended,
   * landed or failed.
   */
  fileRecheckKey: number;
  /** See `AgentReply`. */
  isAtWork: boolean;
  onCopied: () => void;
  decisions: Decision[];
  onApprove: (id: string, scope?: 'once' | 'agent-routines') => void;
  onDismiss: (id: string) => void;
  onEdit?: ((id: string, body: string) => Promise<void>) | undefined;
  onUndo: (id: string) => void;
  busyIds?: ReadonlySet<string>;
  notices?: ReadonlyMap<string, string>;
}) {
  if (m.kind === 'user') {
    const attachments = m.attachments ?? [];
    return (
      /*
        TASK-627 — the rail's source link points here by turn id and sets
        `data-highlight` while it does (hover, or a brief flash after a jump;
        see `lib/thread-jump.ts`). `TurnAnchor` carries the id and paints it.

        The turn itself is the package `Message` (`from="person"`):

        - The files the person sent go ABOVE their words, outside the bubble
          (TASK-424), which is where chat puts them too
          (`MessagePrimitive.Attachments` sits above `msg-body`): a chip
          dropped inside the bubble would be a card-coloured island on the
          bubble's own fill, two surfaces fighting. A turn can be
          attachment-only: `buildThread` no longer drops a user turn that has
          a file and no caption, and `Message` draws no bubble for empty text.
          An empty bubble is worse than no bubble — but the FILE is not
          nothing, which is the whole bug.
        - The words are one text node, never markup, in a box that carries the
          width cap AND the wrap escape (TASK-503): capped text with no escape
          paints a long run (an id, a token, a query string) outside the box,
          where nothing scrolls to it. MEASURED in Chrome at a 390px viewport,
          before → after the escape (bubble `scrollWidth - clientWidth`): a bare
          101-char path 77px → 0, a URL with a query string 178px → 0, a
          70-char unbroken token 238px → 0, a long snake_case run 252px → 0;
          two paths that already wrapped measured 0 both ways and gained no
          line. `whitespace-pre-wrap` draws the person's own line breaks (the
          composer takes Shift+Enter, S7-3), and `dir="auto"` lets a
          right-to-left message read right to left. `message.test.tsx` and
          `AgentConversationWrap.test.tsx` pin all of it.
        - NO `title=` on the bubble, deliberately, and the distinction is
          TASK-436's: a `title` is the remedy when CSS *clamps* a value. This
          bubble clamps nothing once it wraps — every character is on screen —
          so a tooltip would add a hover-only duplicate of text the reader is
          already looking at, and one that touch has no way to open at all.
      */
      <CustomSection reason="No pattern marks a conversation turn as a jump target that flashes when a memory points at it.">
        <TurnAnchor turnId={m.id} testId="workspace-user-message">
          <Message
            from="person"
            text={m.text}
            attachments={attachments.map((a, i) => {
              /*
                The name is CLAMPED, not merely truncated — but TASK-431 moved
                that clamp INTO `AttachmentChip`, so this call site no longer
                does it by hand. A filename comes off the person's own disk and
                can be any length at all, and the chip's CSS `truncate` hides
                the overflow visually while leaving the whole string in the
                accessibility tree and in the chip's `aria-label` / `alt` — a
                screen reader reading four hundred characters is its own kind
                of broken. Chat's two call sites had forgotten the clamp
                entirely, which is the argument for doing it at the sink: one
                place, and a fourth call site inherits it for free.

                This is still the honest place to say what CANNOT reach here.
                These chips come from user turns only, and user turns are
                persisted host-side by `@ax/chat-orchestrator` from the
                person's own content blocks — the runner never writes one (see
                its TASK-66 note), and the chat route refuses an `attachment`
                block in the request body, so every id here came out of
                `attachments:commit`. A model that emits an `attachment` block
                of its own gets no chip, no `<img>` and no `/api/files` URL out
                of this renderer: `buildThread` never asks an assistant turn
                for attachments at all (the files a runner publishes draw as
                download chips on the agent's message, not here). Nothing on
                this path is model- or tool-authored, which is the one reason a
                label here is safe to draw when a step label built from tool
                input would not be.
              */
              return (
                <AttachmentChip
                  /*
                    Position-bearing, like the step rows: one message can legally
                    carry the same file twice, and a key that was just the name
                    would be a duplicate React key across siblings.
                  */
                  key={`${i}-${a.attachmentId ?? a.displayName}`}
                  {...(a.attachmentId !== null && conversationId !== null
                    ? {
                        attachmentId: a.attachmentId,
                        conversationId,
                        displayName: a.displayName,
                        mediaType: a.mediaType,
                        ...(a.sizeBytes === undefined
                          ? {}
                          : { sizeBytes: a.sizeBytes }),
                      }
                    : {
                        /*
                          No id yet (the live frame, before the re-read brings
                          back the committed copy), or no conversation to scope a
                          download to. We still know WHAT they sent, so we say
                          so — the alternative is the bug this card is about, in
                          a smaller window.
                        */
                        variant: 'pending' as const,
                        displayName: a.displayName,
                        mediaType: a.mediaType,
                      })}
                />
              );
            })}
          />
        </TurnAnchor>
      </CustomSection>
    );
  }

  if (m.kind === 'fold') {
    // One rule above the words: the package `Divider` doesn't grow to fill a row, so the two rules either side of
    // them became one (S8-1). The package `Divider` is an `<hr>`, so screen readers announce a separator before the
    // words; the words are what say what happened (the shadcn `Separator` it replaced was decorative).
    return (
      <Stack gap="xs">
        <Divider />
        <Inline gap="xs">
          <Layers size={11} aria-hidden="true" />
          <Text role="caption" inline>
            {m.text}
          </Text>
        </Inline>
      </Stack>
    );
  }

  if (m.kind === 'stopped') {
    /*
      "You stopped this reply" (TASK-688) — a neutral note at the foot of the
      thread, where the reply it is about ends.

      NOT the `error` row's register: a stop the person asked for is not a
      failure, so no destructive tokens, and NOT `Alert`'s default
      `role="alert"` either — that is an assertive announcement, and this one
      is made politely through the composer's announcer (see there). `note`
      because it IS a note about the thread, and a tree that says so is worth
      more than a bare `div`.

      No control on it. The composer beneath is live again, and "send another
      message to carry on" is the whole instruction. Nor is it a focus target:
      it is history, and nothing hands focus to it.
    */
    return (
      <CustomSection reason="No package part is a note: the stopped line is a note about the thread, neither news that interrupts nor a status that speaks.">
        <NoteBox>
          <Notice tone="info" announce={false}>
            {m.text}
          </Notice>
        </NoteBox>
      </CustomSection>
    );
  }

  if (m.kind === 'status') {
    return (
      // The words sit in the agent's turn, where the activity title lands once
      // a step does; Message spaces them.
      <Message from="agent" author={agent.name}>
        <Text role="meta" working>
          {m.text}
        </Text>
      </Message>
    );
  }

  if (m.kind === 'error') {
    /*
      A turn that died, replayed from the durable record (TASK-498).

      IN THE THREAD, NOT OVER IT. The LIVE failure is a floating alert above
      the composer with a Resend button on it (`AgentView`), and that is right
      for a thing that just happened to the message you are still holding. This
      is the same failure AFTER a reload, and by then it is history: it belongs
      where it happened, between the message that asked and whatever came next.
      Floating it again would put a "Resend" on a turn from last Tuesday, and
      hoisting it out of order would make a two-day-old failure look like the
      state of the conversation right now.

      NO CONTROL ON IT AT ALL, deliberately. The composer below is live and the
      person can simply say it again; a Resend here would have to re-send a
      message whose attachment ids were spent when the POST landed, which is
      the dead-button offer TASK-276 spent a card removing.

      THE WORDING IS NOT OURS. `turnErrorText` maps the stable reason code
      through the same table the live SSE frame reads, so a reloaded failure
      says exactly what the live one said. An unknown code lands on the
      generic sentence rather than putting `chat-run-dispatch-failed` in front
      of a person.

      `wrap="lines"` on the words because that helper may join an authored
      label and the optional untrusted `detail` line with a newline, and that
      break is what puts the detail on a line of its own: `lines` keeps it
      (otherwise a browser draws the newline as a space), and it wraps a long
      unbroken token in the detail too. The sentence is one text node, never
      markup. The live failure (`AgentView`) draws the same sentence the same
      way.

      IT KEEPS ITS CLOCK, like the agent turn it stands in for (it is one: the
      package `Message`, `from="agent"`) — and for the same reason the row is
      not hoisted: WHEN a turn failed is most of what makes it legible as
      history rather than as now. `Message` draws no clock row for a missing
      or unparseable instant, which is the honest render of "we do not have a
      time to show".
    */
    return (
      <Message from="agent" author={agent.name} time={m.at}>
        <Notice tone="danger">
          <Text role="meta" wrap="lines">
            {canManageAgent(agent)
              ? turnErrorText(m.reason, m.detail)
              : askOwnerInstead(turnErrorText(m.reason, m.detail))}
          </Text>
        </Notice>
      </Message>
    );
  }

  if (m.kind === 'approval') {
    /*
      The card renders the row from the QUEUE, not a copy carried on the
      message: `decisions` and the Today list are the same array, so a decision
      resolved in one place is resolved in the other without a second fetch and
      without two versions of one row disagreeing on screen.

      A message whose decision is not in that array renders nothing. What is
      left after `approvalRead` is SKEW between two independent fetches — the
      row was resolved elsewhere and dropped from the open list, the receipt
      has outlived `JUST_RESOLVED_MS`, or the queue read has simply not landed
      yet (first mount, or a `decisionRaised` frame whose thread re-read beat
      its queue refresh). Every one of those settles on its own, and silence
      beats a card built from a stale copy, which would offer buttons for a
      decision that may already be closed.

      A row answered HERE is not one of them (TASK-509). The re-read that
      follows an in-thread answer lists open rows only, and taking it verbatim
      unmounted this card ~0.6s after the click — focus fell to `<body>` and
      the ten-second Undo went with it. `useDecisionQueue` keeps a just-resolved
      row across that read, so the receipt stays exactly as long as Today's.
      The thread's OWN re-read drops the pointer too — the server lists open
      decisions only — so `AgentView.load` keeps it by the same rule
      (`keepAnsweredApprovals`, TASK-536). Both halves are needed; either one
      alone still unmounts this card.

      What this silence no longer stands for is a FAILED read. That was an
      opposite fact wearing the same silence — one means the question is
      answered, the other means we cannot see the question — and it is now
      announced by the notice at the foot of the thread instead of arriving
      here as a card that quietly does not appear.
    */
    const d = decisions.find((x) => x.id === m.decisionId);
    if (!d) return null;
    return (
      <ThreadApproval agentName={agent.name}>
        <ApprovalCard
          agentName={agent.name}
          decision={d}
          onApprove={(scope) => onApprove(d.id, scope)}
          onDismiss={() => onDismiss(d.id)}
          onUndo={() => onUndo(d.id)}
          onEdit={onEdit ? body => onEdit(d.id, body) : undefined}
          busy={busyIds?.has(d.id) === true}
          notice={notices?.get(d.id) ?? null}
        />
      </ThreadApproval>
    );
  }

  return (
    <AgentReply
      reply={replyFromMessage(m)}
      agent={agent}
      conversationId={conversationId}
      fileRecheckKey={fileRecheckKey}
      isAtWork={isAtWork}
      onCopied={onCopied}
      {...(onOpenArtifact !== undefined ? { onOpenArtifact } : {})}
    />
  );
}

/**
 * A lone agent message in the shape `AgentReply` draws. The conversation
 * folds every reply that ran tools through `groupReplies` first, so a `steps`
 * message rarely reaches here — but one that does still draws its steps
 * above its words rather than losing them.
 */
function replyFromMessage(m: Extract<ThreadMessage, { kind: 'agent' } | { kind: 'steps' }>): ReplyGroup {
  return {
    kind: 'reply',
    id: m.id,
    turnIds: [m.id],
    parts: [
      ...(m.text.length > 0 ? [{ kind: 'text' as const, turnId: m.id, text: m.text }] : []),
      ...(m.kind === 'steps' && m.steps.length > 0
        ? [{ kind: 'activity' as const, entries: m.steps.map((step, n) => ({ kind: 'step' as const, step, n })) }]
        : []),
    ],
    activity: m.kind === 'steps' ? m.steps.map((step, n) => ({ kind: 'step' as const, step, n })) : [],
    text: m.text,
    at: m.at,
    visuals: m.kind === 'agent' ? [...(m.visuals ?? [])] : [],
    artifacts: m.kind === 'agent' ? [...(m.artifacts ?? [])] : [],
    attachments: [...(m.attachments ?? [])],
    ...(m.memoryUsed !== undefined ? { memoryUsed: m.memoryUsed } : {}),
    ...(m.memoryChanged !== undefined ? { memoryChanged: m.memoryChanged } : {}),
  };
}

/**
 * One agent reply: what it did (collapsed, ABOVE), what it said, then what it
 * made. Steps sit above the words and the deliverables below both, so the
 * tool calls that built an artifact read as the work before the result rather
 * than trailing after its card.
 */
function AgentReply({
  reply: r,
  agent,
  conversationId,
  fileRecheckKey,
  isAtWork,
  onCopied,
  stepSkills,
  onOpenArtifact,
}: {
  reply: ReplyGroup;
  agent: Pick<WorkspaceAgent, 'id' | 'name' | 'access'>;
  conversationId: string | null;
  fileRecheckKey: number;
  /** The agent is writing in this chat, or has just stopped and the chat is being read again. */
  isAtWork: boolean;
  /** See `ReplyActions`. */
  onCopied: () => void;
  /** What the skills in its steps are called. */
  stepSkills?: StepSkills;
  onOpenArtifact?: (artifactId: string) => void;
}) {
  const isWriting = isAtWork && r.at === '';
  const lastActivity = r.parts.map((p) => p.kind).lastIndexOf('activity');
  const cards =
    r.artifacts.length > 0 ? (
      <Stack gap="sm">
        {r.artifacts.map((a) => (
          <ArtifactCard key={a.artifactId} artifact={a} onOpen={onOpenArtifact} />
        ))}
      </Stack>
    ) : null;

  return (
    /*
      TASK-642 — the agent's reply is a source too: a fact the reply said
      back ("Got it — Oct 14") is attributed to THIS turn, and without the
      id here the rail's link to it found nothing and did nothing. Same
      anchor and highlight as the person's bubble above.

      The turn is the package `Message` (`from="agent"`): the agent's avatar,
      then what is below, each part on the turn's own rhythm. It isn't given the
      turn's `time`, which `Message` would draw on a line of its own: the time
      ends the row of icons under the reply (`ReplyActions`).
    */
    <CustomSection reason="No pattern marks a conversation turn as a jump target that flashes when a memory points at it.">
      <TurnAnchor turnId={r.id} turnIds={r.turnIds.join(' ')}>
        <Message from="agent" author={agent.name}>
          {/*
            A turn that only ran tools has no prose, and the step panel IS the
            reply. No text part is drawn for it, so the reader is not left with
            a blank line they cannot account for.
          */}
          {/*
            MARKDOWN, not a raw string (TASK-405). What the model writes IS
            markdown — tables, lists, `**bold**`, blank-line paragraphs — and this
            bubble used to draw it verbatim, so a reply whose meaning lived in its
            structure arrived as one run-on line of pipes and asterisks. The
            deleted chat UI always parsed it, through `MarkdownText`, which ran
            on assistant-ui's `MarkdownTextPrimitive` — no use here, since this
            surface mounts no assistant-ui thread. This renders through the
            package `Markdown` (`@project-ax/ui`) instead, the same underlying
            pipeline.

            Two differences from that, both deliberate: an `![](…)` renders as
            its ALT TEXT rather than fetching a remote image (the package's
            policy: model output must not make the reader's browser call out),
            and file download links are omitted from prose (`hideLink`, with
            `lib/file-download-links`). Persisted attachments supply the
            download chips below.
          */}
          {/*
            The reply in the order it happened (see `lib/reply-groups`): each
            stretch of tool calls under its own collapsed title, and what the
            agent said between them as a normal message. Only the block it is
            still working in is live: once it writes after a block, that block
            is finished and reads as its summary.
          */}
          {r.parts.map((part, i) => {
            const isLastActivity = i === lastActivity;
            if (part.kind === 'activity') {
              return (
                <Fragment key={`${i}-activity`}>
                  <CustomSection reason="No package pattern draws a turn's tool steps: one live title over a rail of nested step disclosures.">
                    <ActivitySteps
                      entries={part.entries}
                      live={isWriting && i === r.parts.length - 1}
                      published={isLastActivity ? r.artifacts : []}
                      {...(stepSkills !== undefined ? { skills: stepSkills } : {})}
                    />
                  </CustomSection>
                  {/*
                    The file it made, right under the work that made it and
                    ABOVE what it says about it, as Claude draws it.
                  */}
                  {isLastActivity && cards}
                </Fragment>
              );
            }
            return <Markdown key={`${i}-text`} text={part.text} hideLink={isFileDownloadLink} />;
          })}
          {lastActivity === -1 && cards}
          {/*
            The turn is not over, but nothing on screen says so: the agent has
            finished a message and not started its next call (or ended the
            turn) yet. A live step block has its own shimmer; this covers the
            gap after words.
          */}
          {isWriting && r.parts[r.parts.length - 1]?.kind === 'text' && (
            <CustomSection reason="No package pattern says that a live reply has paused between its words and its next step.">
              <StillWorking text={(r.parts[r.parts.length - 1] as { text: string }).text} />
            </CustomSection>
          )}

          {/*
            Keyed by artifact id: the frame holds per-visual state (height,
            ready, the loaded document), and a positional key would hand one
            visual's state to the next.
          */}
          {conversationId !== null && r.visuals.length > 0 && (
            <Stack gap="md">
              {r.visuals.map((v) => (
                <Suspense
                  key={v.artifactId}
                  fallback={<AsyncState status="loading" skeleton="block" loadingLabel="Loading visual" />}
                >
                  <VisualFrame conversationId={conversationId} visual={v} />
                </Suspense>
              ))}
            </Stack>
          )}
          {conversationId !== null && r.attachments.length > 0 && (
            <Inline gap="sm" wrap>
              {r.attachments.map((file, i) => (
                <GeneratedFileChip key={`${i}-${file.attachmentId ?? file.agentFilePath ?? file.displayName}`} file={file} conversationId={conversationId} recheckKey={fileRecheckKey} />
              ))}
            </Inline>
          )}
          <ReplyActions reply={r} agent={agent} isFinished={!isWriting} onCopied={onCopied} />
        </Message>
      </TurnAnchor>
    </CustomSection>
  );
}
