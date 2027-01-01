/**
 * One agent: its current conversation, what it did, what it wrote, what it
 * remembers — plus the rail.
 *
 * The agent is the object you navigate to, and the conversation is one of its
 * properties. That inversion is the whole point of the refresh: chat stops
 * being the noun.
 *
 * There is no Pause/Resume control. Pausing an agent has no backend, and a
 * button wired to a route that answers 501 is half-wired code with a friendly
 * face on it. It arrives with the halted/paused state itself, which nothing
 * produces yet.
 *
 * Sending goes to the SHIPPED chat wire (`workspaceApi.sendMessage` →
 * `streamReply`), not to a workspace route of its own — starting a turn has one
 * source of truth. While the reply streams we show a transient bubble; when the
 * turn ends we re-read the detail so the server's durable thread replaces it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Announcer, Button, CustomSection, Heading, Inline, Notice, Stack, Text, WorkspacePage, type WorkspaceAside } from '@project-ax/ui';
import { usePanelPreference } from '@/lib/use-panel-preference';
import { CompactSurfaceContext, useIsCompact } from '@/lib/use-compact';
import {
  MemoryFixesContext,
  useConversationMemory,
  type MemoryFixes,
} from '@/lib/use-conversation-memory';
import { useMemoryPages } from '@/lib/use-memory-pages';
import { jumpToSource, turnSources } from '@/lib/thread-jump';
import { canManageAgent } from '@/lib/agent-sharing';
import { askOwnerInstead } from '@/lib/turn-error-labels';
import { useUser } from '@/lib/user-context';
import {
  focusFirstWhenReady,
  keyboardIsClaimed,
} from '@/lib/focus-when-ready';
import { isChatKept, untilChatMayGo } from '@/lib/kept-chat';
import { changeIn, changesIn, ReadChangeContext, type ReadChange } from '@/lib/read-change';
import { agentConversationTarget } from '@/lib/new-agent-return-focus';
import { HTTP_SESSION_ENDED, logRequestFailure } from '@/lib/http';
import { StorageFullError } from '@/lib/storage-full';
import {
  CONVERSATION_IN_SLACK,
  ConversationReadOnlyError,
} from '@/lib/conversation-read-only';
import {
  readNoticeTone,
  toReadOutcome,
  type ReadOutcome,
} from '@/lib/read-register';
import { UploadExpiredError, workspaceApi, type AgentDetail, type Decision } from '@/lib/workspace-api';
import {
  keepAnsweredApprovals,
  type DecisionReadError,
} from '@/lib/workspace-decisions';
/*
  The one shaping function, shared with the server's reload path
  (`server/routes-workspace.ts`). Both sides normalize their own frames/blocks
  into `WorkspaceToolCall` and then call `shapeSteps`, so a live step row and a
  reloaded step row are the same sentence by construction rather than by two
  people remembering the same wording.
*/
import {
  applyToolResult,
  applyToolUse,
  liveStreamHolds,
  settleHolds,
  witnessHolds,
  type WorkspaceToolCall,
} from '@/lib/workspace-steps';
import { isOpenDecision } from '@/lib/workspace-types';
import { connectorNamesFromRows } from '@/lib/connector-tool-label';
import { fenceLine } from '@/lib/fence-line';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import { appendLiveCall, appendLiveText, liveReplyMessages, type LiveSegment } from '@/lib/live-segments';
import { continuationActions } from '@/lib/continuation-actions';
import { asExpired, sendableFiles, type SendableAttachment } from '@/lib/workspace-attachments';
import { messageText, shownText } from '@/lib/skill-line';
import { lookAgain, nothingLeft, type PickedSkill } from '@/lib/skill-picks';
import { addToDraft, changeDraft, changeLost, chatPlace, clearSent, dropArrived, maybeArrived, moveDraft, nextMoment, readDraft, type Draft, type Lost, type Written } from '@/lib/workspace-draft-store';
import type { PhaseKind } from '@/server/types';
import { STOPPED_NOTICE, STOP_COPY, STOP_FALLBACK_MS } from './stop-copy';
import { AgentConversation, approvalReadFrom, type ApprovalRead } from './AgentConversation';
import { AgentFiles } from './AgentFiles';
import { AgentArtifacts } from './AgentArtifacts';
import { ArtifactViewer } from './ArtifactViewer';
import { SkippedConnectorsNotice, useSkippedConnectors } from './SkippedConnectorsNotice';
import { MemoryOverview, MemoryPage } from './MemoryPage';
import { MemoryTopicPage } from './MemoryTopicPage';
import { AgentInstructions } from './AgentInstructions';
import { AgentSettings } from './AgentSettings';
import { AgentLoadingPane } from '@/composites/AgentLoadingPane';
import { KeptMountedPage } from '@/composites/KeptMountedPage';
import { isRailPanel, RAIL_PANEL_IDS, RAIL_PANELS, type RailPanel } from './AgentRail';
import { AgentActivity } from './AgentActivity';
import { ChatPanelToggles } from './ChatPanelToggles';
import { LearnedAnnouncer, LearnedInChat } from './LearnedInChat';
import { learnedAnnouncement, learnedToggleLabel, memorySharedWith } from './memory-copy';
import { chatsFromDetail, type SidebarChatCommand, type SidebarChatList } from '@/lib/sidebar-chats';
import type {
  ThreadMessage,
  ThreadVisual,
} from '@/lib/workspace-api';
import type { ThreadArtifact, ThreadAttachment } from '@/lib/workspace-types';
import {
  workspaceGrantActions,
  type WorkspaceGrant,
} from '@/lib/workspace-grant-store';
import { refreshSkillOffers } from '@/lib/skill-offers';
import type { ResumeGrant } from '@/lib/workspace-resume';
import {
  DEFAULT_SETTINGS_SECTION,
  type AgentSettingsSection,
  type AgentTab,
} from '@/lib/workspace-route';

// The tab vocabulary lives with the URL grammar that has to name it — one
// list, so a tab cannot exist that no link can reach.
export type { AgentTab } from '@/lib/workspace-route';

/**
 * What each tab is CALLED — the trigger's word and the panel's heading, from
 * one map (TASK-446).
 *
 * The triggers used to carry these strings inline. Now that the open panel is
 * also headed by its name, two copies would be two places for the word to
 * drift, and the one that drifted would be the one nobody can see: a reader
 * navigating by heading would land on "Conversation" while the strip they
 * cannot see says something else. `Record<AgentTab, string>` also makes a new
 * tab a compile error here rather than a panel with no heading.
 */

interface Props {
  onConversationScope?: (scope: {agentId:string;conversationId:string} | null) => void;
  agentId: string;
  tab: AgentTab;
  /** `replace`: swap the history entry rather than add one (a redirect, not a choice). */
  onTab: (t: AgentTab, opts?: { replace?: boolean }) => void;
  /**
   * TASK-888 — the settings section on screen, or `null` for the chat. When
   * set, this view draws the agent's settings page in place of the
   * conversation and the rail, and STAYS MOUNTED doing it, so the
   * conversation (and any reply in flight) is untouched on the way back.
   */
  settingsSection?: AgentSettingsSection | null;
  /** Open a settings section. Absent, no entry point to the page is drawn. */
  onSettingsSection?: (section: AgentSettingsSection) => void;
  /** The topic of the Memory page on screen, in place of the settings. `null`: none, or the page itself. */
  memoryTopic?: string | null;
  onMemoryTopic?: (topic: string | null) => void;
  decisions: Decision[];
  /**
   * Open capability grants presence routed to THIS thread (TASK-351).
   *
   * Passed through rather than read from the store here, for the same reason
   * `decisions` is: the shell owns the route, and the route is half of the
   * presence rule. Deciding it here would mean a second reader of the URL,
   * disagreeing with the shell's own route state the moment the two drift.
   *
   * Forwarded as-is to `AgentConversation`. The rule (`threadGrants`) has
   * already checked the tab, so this is empty on every tab but `chat`.
   */
  threadGrants: readonly WorkspaceGrant[];
  /** A grant answered in the thread. The store's `resolve`. */
  onGrantResolved: (key: string) => void;
  /**
   * A grant approved in the thread — pick the stopped agent back up
   * (TASK-374). Owned by the shell for the same reason `threadGrants` is: the
   * resume re-issues a turn in the grant's OWN conversation, which may not be
   * the one this panel has open, and a grant answered on Today has no panel at
   * all. One implementation, both render sites.
   */
  onGranted: ResumeGrant;
  onBack: () => void;
  /**
   * Opens Settings on AI model keys — the Memory panel's paused-memory "Fix
   * this" (TASK-627). Offered only to an admin; the server gates the tab anyway.
   */
  onOpenModelKeys?: (() => void) | undefined;
  /**
   * The three ways out of a decision. REQUIRED — see `AgentConversation` for
   * why they are not optional-with-a-default.
   */
  onApprove: (id: string) => void;
  onDismiss: (id: string) => void;
  onUndo: (id: string) => void;
  /** Rows with a POST in flight, and any per-row notice from the last action. */
  busyIds?: ReadonlySet<string>;
  notices?: ReadonlyMap<string, string>;
  /**
   * Non-null means we do not have the QUEUE, so `decisions` above is empty for
   * a reason that has nothing to do with what is waiting on this person. Its
   * `kind` decides which sentence the reader gets — a blip we can retry, or a
   * session that ran out and needs them to sign in.
   *
   * REQUIRED. Every other piece of the queue — the rows, the three handlers,
   * `busyIds`, `notices` — was already threaded down here, and this one was
   * not: the tab rendered a thread with no approval cards over a queue it had
   * failed to read, and said nothing. An optional prop defaulting to `null`
   * would restore that silence for the next caller who forgets, so a caller has
   * to state the answer even when it is "the read was fine".
   */
  decisionsError: DecisionReadError | null;
  /**
   * The agent stopped mid-turn to ask for something. Fired from the live SSE
   * stream so the card appears in the thread as it happens rather than on the
   * reader's next refresh — the shell re-reads the queue and this panel.
   */
  onDecisionRaised?: (decisionId: string) => void;
  /** Bumped by the shell whenever the board changes, to re-pull detail. */
  version: number;
  onChanged: () => void;
  /**
   * A message the shell already sent on this agent's behalf (the home
   * composer). We stream its reply as soon as we mount.
   */
  pendingReply?: {
    reqId: string;
    text: string;
    conversationId: string;
    /** The files that message carried — see `WorkspaceShell`'s own field. */
    attachments: readonly SendableAttachment[];
    /**
     * TASK-689 — the person did not type this (the kickoff that wakes a new
     * agent). We stream the reply as usual but draw no bubble for it, and a
     * failure of it reads as the agent's hello not arriving rather than as a
     * message of theirs that was lost.
     */
    hidden?: boolean;
    /** What they wrote, with the files and skills they picked. It goes back to the box if the host never kept it. */
    written?: Written;
    /** Skills that were picked for it and were gone when it was sent, by name. */
    leftOut?: readonly string[];
  } | null;
  onPendingReplyConsumed?: () => void;
  /**
   * The sidebar lists this agent's chats (they used to live in this panel's
   * rail). While mounted, this view is their source: it publishes what it
   * holds, and `null` on unmount so the shell falls back to its own read.
   */
  onChats?: (chats: SidebarChatList | null) => void;
  /** A chat switch the sidebar asked for; consumed once the detail is in. */
  chatCommand?: SidebarChatCommand | null;
  onChatCommandConsumed?: (nonce: number) => void;
  /**
   * The settings page was opened generically (the sidebar's ⋮ → Agent
   * settings), so on a phone it starts on the section list rather than inside
   * the default section — what this view's own `openSettings()` does.
   */
  settingsStartOnList?: boolean;
}

/*
  THE WORDS FOR THIS PANEL'S THREE FAILED READS.

  Three surfaces × three outcomes, kept as `Record<ReadOutcome, string>` so the
  compiler is the thing that notices a missing branch. A `switch` with a
  `default` arm was the alternative and it is worse in exactly the way this card
  is about: `default` is how a 404 ends up wearing the sentence written for a
  500.

  NOT IN `decision-copy.ts`. That file is a decisions vocabulary by its own
  stated design (see its header), and none of these nine sentences is about a
  decision.

  WHY THE SENTENCES DIFFER PER SURFACE while `lib/read-register.ts` insists the
  REGISTER must not: an unopenable agent, an unfinished reply and an unopenable
  old conversation cost the reader three different things, and the whole reason
  the register is shared is to buy the words that freedom.

  WHY ALL THREE `expired` ARMS SHARE ONE STRING, against that grain: on a 401
  the three surfaces know the SAME thing. The session ended, the fix is to sign
  in, and which pane you were looking at when it happened is moot. So they use
  the app-wide `HTTP_SESSION_ENDED` rather than three near-duplicates —
  consistency here is what `read-register.ts` is protecting, not an exception to
  it.

  WHAT THE OLD COPY GOT WRONG, and what to not put back. Two of these alerts
  asserted a possible DELETION on every failure mode — "It may have been
  removed", "It may have been deleted since this list was drawn" — so a 500 sent
  the reader hunting for a deletion that never happened, and a 401 told them
  their agent might be gone when they were simply signed out. That sentence was
  right; it was right for ONE mode. It now appears only under `gone`.

  And the reassurance moved with the same logic: "nothing was lost, its work and
  its memory are safe" is TRUE of a blip and a LIE of a removal, so it lives on
  `failed` only.
*/
const LOAD_COPY: Record<ReadOutcome, string> = {
  expired: HTTP_SESSION_ENDED,
  gone: 'We could not open this agent. It may have been removed, or it may belong to someone else.',
  failed:
    'We could not load this agent just now. Nothing was lost — its work and its memory are safe.',
};

/** A re-read of the chat on screen that failed: what is there may be behind, and nothing else is wrong with it. */
const STALE_COPY = 'We couldn’t refresh this chat just now.';
/** The same, when Resend asked for it. The message can be in there, so it isn't sent blindly. */
const NOT_RESENT_COPY = 'We couldn’t refresh this chat just now, so we didn’t send anything again. Try again in a moment.';

const TURN_COPY: Record<ReadOutcome, string> = {
  expired: HTTP_SESSION_ENDED,
  gone: 'That reply didn’t finish, and this conversation is no longer available. It may have been removed, or is no longer yours.',
  // No "we may have lost the connection": `failed` covers a 500 as well as a
  // dropped socket, and naming the connection states a cause we do not know.
  failed: 'That reply didn’t finish. Nothing you sent was lost.',
};

/*
  TASK-689 — when the KICKOFF's reply fails. The person sent nothing, so "Nothing
  you sent was lost" would describe a message they never wrote; and there is no
  Resend, because a second kickoff can land visibly (see `SentTurn.hidden`). The
  way forward is the composer beneath the strip: the bootstrap script runs on
  whatever the first message is, so the agent still introduces itself. Blameless
  and short, per the house voice.
*/
const KICKOFF_FAILED_COPY =
  'Your agent’s hello didn’t come through. That’s on us, not you — say something below and it will pick up from there.';

/*
  TASK-689 — IS THE MESSAGE IN FLIGHT ALREADY IN THE DURABLE THREAD?

  The optimistic bubble is appended to `detail.thread`, so when a re-read lands
  mid-turn with the person's own turn already committed (a first message from
  Today, a re-read on a raised decision), the same words draw twice until the
  turn ends.

  The test is the TAIL of the transcript, on purpose. An in-flight message has
  no reply after it yet, so its durable copy — if it has landed — is the last
  `user`/`agent`/`steps` message. An OLDER identical message ("yes", already
  answered) sits behind an agent reply, so it cannot suppress the new one.
  Approval cards, errors and status rows are appended AFTER the transcript by
  the read, so they are skipped rather than mistaken for the tail.

  The failure direction is the cosmetic one: a miss leaves the doubling we had
  before; a false hit needs an unanswered identical message directly above the
  new one, and still shows that message once. Same words AND the same files,
  because a message that carried a file is not the one before it without it, or
  with another. The chat knows a file by the id it went out with.
*/
function hasDurableCopy(thread: readonly ThreadMessage[], sent: Lost): boolean {
  const last = thread.findLast((m) => m.kind === 'user' || m.kind === 'agent' || m.kind === 'steps');
  return last !== undefined && isLike(last, sent);
}

/** The same words with the same files, not only as many: another file is never taken for one that got lost. */
const isSame = (text: string, files: readonly Pick<ThreadAttachment, 'attachmentId'>[], sent: Lost): boolean =>
  text === sent.text.trim() && files.length === sent.attachments.length && files.every((f) => sent.attachments.some((s) => s.attachmentId === f.attachmentId));
const isLike = (m: ThreadMessage, sent: Lost): boolean => m.kind === 'user' && isSame(m.asSent ?? m.text, m.attachments ?? [], sent);
/** What is known of one that seemed lost, once `next` goes out after it. From then on that one can be `next`. */
const afterNext = (next: Lost) => (lost: Lost): Lost =>
  lost.written?.chat === next.written?.chat && isSame(next.text.trim(), next.attachments, lost) ? { ...lost, since: (lost.since ?? 0) + 1 } : lost;

/**
 * Where a message that went out is in a chat, whatever came after it: the one like it that wasn't there when it was
 * sent. In a chat it was to begin, that is the first one. -1 when it isn't there, or when nobody can say: one that this
 * page sent later is never taken for it.
 */
function placeIn({ conversationId, thread }: Pick<AgentDetail, 'conversationId' | 'thread'>, sent: Lost): number {
  const { notThis, notIn, written, since = 0 } = sent;
  if (conversationId === null || written === undefined) return -1;
  if (notIn !== undefined) {
    const first = thread.findIndex((m) => m.kind === 'user');
    return first !== -1 && since === 0 && !notIn.has(conversationId) && isLike(thread[first]!, sent) ? first : -1;
  }
  if (notThis === undefined || written.chat !== conversationId) return -1;
  const like = thread.flatMap((m, at) => (isLike(m, sent) && !notThis.has(m.id) ? [at] : []));
  return like.length > since ? like.at(-1)! : -1;
}

/**
 * Whether one that isn't found in a chat that was just read (`placeIn`) can have arrived all the same: there is one like
 * it there that can be it, or a chat has begun since that it can have begun. Whoever wrote it knows.
 */
const canHaveArrived = (read: AgentDetail, sent: Lost): boolean =>
  sent.notIn !== undefined
    ? chatsFromDetail(read).some((c) => sent.notIn?.has(c.id) === false)
    : read.thread.some((m) => isLike(m, sent) && sent.notThis?.has(m.id) !== true);

/** What came of the message at `at`. A reply that broke off leaves an error, whatever there is of it. */
function cameOf(thread: readonly ThreadMessage[], at: number): 'a reply' | 'half a reply' | 'nothing yet' {
  const after = thread.slice(at + 1);
  const next = after.findIndex((m) => m.kind === 'user');
  if (after.slice(0, next === -1 ? undefined : next).some((m) => m.kind === 'error')) return 'half a reply';
  return after.some((m) => m.kind === 'agent' || m.kind === 'steps') ? 'a reply' : 'nothing yet';
}

/** Takes a message that went back in a box out of it again when this chat, just read, has it. */
const dropSaved = (agentId: string, detail: AgentDetail): void => dropArrived(agentId, (lost) => placeIn(detail, lost) !== -1);

/** Whose message box takes words for this chat: its own, or a new chat's (`null`) when it has none. */
const boxOf = (chat: Pick<AgentDetail, 'conversationId' | 'origin'> | null): string | null =>
  chat === null || chat.origin === 'slack' ? null : chat.conversationId;

/** Whether words written under one chat would go to another. With no chat to go to, they start a new one. */
const goesElsewhere = (from: string | null, to: string | null): boolean => to !== null && to !== from;

/** The agent's detail with no conversation on screen: what "New chat" shows. */
function asEmptyChat(d: AgentDetail): AgentDetail {
  // `liveReqId` is a turn running in the chat this read named, not in this
  // empty one: carried over, the reattach effect would stream it in here.
  // `origin` likewise (TASK-1093): a new chat starts here, whatever the last
  // one was, so a Slack thread's "reply there" must not follow it.
  return {
    ...d,
    conversationId: null,
    thread: [],
    decisions: { status: 'ok' },
    liveReqId: null,
    origin: null,
  };
}

const SWITCH_COPY: Record<ReadOutcome, string> = {
  expired: HTTP_SESSION_ENDED,
  /*
    "or is no longer yours" carries the 403 half of `gone`: `toReadOutcome`
    maps 403 here too, so a deletion alone would state a cause that may not
    have happened.
  */
  gone: 'We could not open that conversation. It may have been deleted since this list was drawn, or is no longer yours.',
  failed: 'We could not open that conversation just now.',
};

export function AgentView({
  onConversationScope,
  agentId,
  tab,
  onTab,
  settingsSection = null,
  onSettingsSection,
  memoryTopic = null,
  onMemoryTopic,
  decisions,
  threadGrants,
  onGrantResolved,
  onGranted,
  onBack,
  onOpenModelKeys,
  onApprove,
  onDismiss,
  onUndo,
  busyIds,
  notices,
  decisionsError,
  onDecisionRaised,
  version,
  onChanged,
  pendingReply = null,
  onPendingReplyConsumed,
  onChats,
  chatCommand = null,
  onChatCommandConsumed,
  settingsStartOnList = false,
}: Props) {
  const [detail, setDetail] = useState<AgentDetail | null>(null);
  /*
    THE OUTCOME, NOT THE SENTENCE. These three used to hold the string a
    surface would print. Holding the kind instead is what lets one state pick
    both its words and its CONTROLS — the bug was never only the copy, it was
    that a single string could not tell "Try again" whether it would work.

    Every gate on these is an explicit `!== null` / `=== null` check, never a
    truthiness test, so swapping `string` for `ReadOutcome` is
    behaviour-preserving at all of them.
  */
  const [loadError, setLoadError] = useState<ReadOutcome | null>(null);
  // One per failed agent read, so a retry that fails the same way still counts as news.
  const [loadFailures, setLoadFailures] = useState(0);
  const loadErrorTitleRef = useRef<HTMLHeadingElement>(null);
  /** The last re-read of the chat on screen failed, so there may be something newer. */
  const [stale, setStale] = useState(false);
  // The conversation's h1, and whether "Back to {agent}" from settings asked for it (R15 b).
  const chatTitleRef = useRef<HTMLHeadingElement>(null);
  const focusChatTitle = useRef(false);
  /**
   * Below `lg` the rail is an off-canvas panel rather than a column, and this
   * is whether it is open (TASK-404). It is not reset when the viewport widens
   * — above `lg` the sheet aside is not mounted at all, so the flag is inert, and a
   * rotation back to portrait reopening the panel the person last had open is
   * the behaviour they would expect rather than a bug.
   */
  const compact = useIsCompact();
  // The floating frame cannot fit both expanded rails plus a usable chat on tablets.
  const tablet = useIsCompact('lg');
  const compactRail = compact || tablet;
  /*
    THE SIDE PANEL — which view the chat header's icons have open, `null` for
    none. Two states because two shapes: beside the thread (desktop) it is
    remembered, the way a person leaves a panel open; over the thread (a
    sheet, below `lg`) it starts shut every time, because a sheet that
    reopens itself on each visit covers the thing they came to read.
  */
  const [desktopPanel, setDesktopPanel] = usePanelPreference(isRailPanel);
  const [sheetPanel, setSheetPanel] = useState<RailPanel | null>(null);
  const openPanel = compactRail ? sheetPanel : desktopPanel;
  const setOpenPanel = compactRail ? setSheetPanel : setDesktopPanel;
  const [settingsListRequested, setSettingsListRequested] = useState(false);
  const [fileCount, setFileCount] = useState<number | null>(null);
  // The artifact the Artifacts panel has open (ArtifactViewer); null is the list.
  const [openArtifactId, setOpenArtifactId] = useState<string | null>(null);
  /*
    Moves on every Open from a chat card. Open on the artifact ALREADY open
    sets the same id (a no-op for React), and that card may be announcing a
    version the viewer hasn't read yet, so it re-reads on this instead.
  */
  const [artifactOpens, setArtifactOpens] = useState(0);
  // Another agent's artifacts are another list: never keep this one's open.
  useEffect(() => setOpenArtifactId(null), [agentId]);
  const visibleConversationId = detail?.conversationId ?? null;
  useEffect(() => {
    onConversationScope?.(visibleConversationId === null ? null : {agentId,conversationId:visibleConversationId});
    return () => onConversationScope?.(null);
  }, [agentId, visibleConversationId, onConversationScope]);

  /*
    "What I learned in this chat" (TASK-627). The state lives HERE, not in the
    rail: below `lg` the rail is a sheet aside whose content is unmounted while it
    is shut, and the "N new" count on its toggle and the batch announcement
    both have to keep working exactly then. It follows the conversation ON
    SCREEN, because a row's source link points into the thread beside it. `undefined` while that id is not known
    yet, so the block says "checking" rather than "nothing new".
  */
  const learned = useConversationMemory({
    agentId,
    conversationId: detail === null ? undefined : detail.conversationId,
    enabled: detail?.memory.factsAvailable === true,
    announce: learnedAnnouncement,
  });
  // The chip's view of the same ledger (TASK-643): only the fixes, as a value
  // that changes when they do rather than with every stream frame.
  const { markSeen: markLearnedSeen, unseen: learnedUnseen } = learned;
  const { fixes: learnedFixMap, recordFix, undoFix, forgotten, recordForget, undoForget } = learned;
  const learnedFixes = useMemo<MemoryFixes>(
    () => ({ fixes: learnedFixMap, recordFix, undoFix, forgotten, recordForget, undoForget }),
    [learnedFixMap, recordFix, undoFix, forgotten, recordForget, undoForget],
  );
  // The Memory page and its topics read what they show together. Nothing is read while neither is on screen, which a
  // settings address alone doesn't say: on a phone the list of sections can be there instead. The settings say which, and
  // until they have (null) it isn't. Who can't manage the agent has no settings, only the page.
  const [settingsListShown, setSettingsListShown] = useState<boolean | null>(null);
  const memoryOpen =
    settingsSection === 'memory' &&
    detail?.memory.factsAvailable === true &&
    (settingsListShown === false || !canManageAgent(detail.agent));
  const memoryPages = useMemoryPages(agentId, memoryOpen ? `memory/${memoryTopic ?? ''}` : null, learnedFixes);
  // Below `lg`, opening the Memory sheet is what counts as having seen it.
  useEffect(() => {
    if (compactRail && openPanel === 'memory' && learnedUnseen > 0) markLearnedSeen();
  }, [compactRail, openPanel, learnedUnseen, markLearnedSeen]);
  const isAdmin = useUser()?.role === 'admin';

  /**
   * The turn in flight: what we sent, what has streamed back, how it ended.
   *
   * `attachments` is not decoration — it is what makes "Resend" honest, and
   * since TASK-424 it is also the only thing that can DRAW the person's file.
   * The composer clears its chips the moment it hands the message over, so
   * after a failed send the ONLY record that a file was part of this message
   * is right here. A resend that read the text alone would quietly deliver
   * less than the person wrote, which is the exact failure TASK-353 exists to
   * prevent, reintroduced on the error path.
   *
   * `resendable` FLIPS THE INSTANT THE POST LANDS, and that is the other half
   * of the rule. `attachments:commit` consumes each temp upload into that turn
   * (`server/routes-chat.ts` calls it once per `attachment_ref` block). Once
   * the POST has returned, the file is already in a saved message, so naming
   * it again would attach it twice, and the only thing left worth retrying is
   * the reply. The one exception is a refusal that came before any agent got
   * the message (`messageNotSaved`, see `turnErrorMessageNotSaved`): Resend
   * carries the files again (TASK-1063).
   *
   * The LIST itself no longer empties there, which is the TASK-424 half: the
   * turn is on screen for as long as it runs, and a bubble that forgets the
   * file the moment the POST succeeds is the bug this card fixed, in a
   * smaller window.
   *
   * WHAT THE REJECTED CASE DOES *NOT* GUARANTEE, so nobody reads more into
   * this than it says: a rejected POST does not mean nothing was committed.
   * The handler's commit loop is a PREFIX operation (`server/routes-chat.ts`
   * says so itself) — refs #1..#k land and then #k+1 refuses, so a 400 or a
   * 413 can leave earlier uploads already spent. In an EXISTING conversation,
   * re-naming ids already committed into it is accepted now (TASK-1063), so
   * only the ref that failed fails again. A brand-new chat still 400s on
   * Resend: the failed POST created the conversation (`routes-chat.ts`) and
   * committed the earlier refs into it, but a 400 carries no `conversationId`,
   * so `conversationRef` stays null. Resend then opens a second conversation,
   * where those refs are not found. The ids are still kept on this path
   * because the common rejection is a transport failure where nothing was
   * consumed and the file WOULD otherwise be dropped silently, and because a
   * repeated visible refusal beats a message that quietly arrives without its
   * attachment. Telling those two rejections apart needs the server's error
   * CODE, which `sendMessage` does not surface today (it throws a bare
   * `HttpError`); the honest answer for the partial-commit case is not a
   * Resend at all but a "re-attach your files", and that is a follow-up.
   */
  interface SentTurn {
    /** All the agent gets (`lib/skill-line.ts`). Its bubble shows what the person typed. */
    text: string;
    /**
     * The files, NAME AND TYPE INCLUDED, not just their ids (TASK-424). Ids
     * were enough while this only fed "Resend"; the transient bubble below now
     * draws them too, and a bubble cannot draw an id.
     *
     * THIS LIST SURVIVES THE POST. What used to happen on success — emptying
     * it — is now `resendable`, because the two facts it was standing for are
     * different: "these ids can be spent again" (no, the commit consumed them)
     * and "the person attached these files" (yes, permanently, and the
     * composer has already forgotten).
     */
    attachments: readonly SendableAttachment[];
    /**
     * Whether Resend should name those ids again. False once the POST lands:
     * the files are then in a saved message, and naming them again would
     * attach them twice, so the words alone go back. True once the POST has
     * failed, or when the turn is refused before the message was saved
     * (TASK-1063). Never while it is on its way: nobody knows yet.
     */
    resendable: boolean;
    /**
     * What it was written as, when, and whose box it goes back to. Only a
     * message from this page has it. While `resendable`, nothing of it is
     * saved, so it goes back there rather than get lost (`giveBack`).
     */
    written?: Written & Pick<Draft, 'begun'> & { chat: string | null };
    notThis?: Lost['notThis'];
    notIn?: Lost['notIn'];
    /**
     * TASK-689 — a turn the person did not type: the shell's kickoff for a
     * just-created agent. Only the BUBBLE is dropped; the record stays, because
     * this is also what the failure strip reads, and a kickoff that fails must
     * not leave a silent, empty pane. It is never offered a Resend (see the
     * strip): the first kickoff may already be turn 0 in the transcript, and a
     * second one would land at turn 2, where the builder draws it.
     */
    hidden?: boolean;
  }
  const [sent, setSent] = useState<SentTurn | null>(null);
  /** The same, as it is right now. Only `putSent` sets the two. */
  const sentRef = useRef<SentTurn | null>(null);
  const putSent = useCallback((next: SentTurn | null) => {
    sentRef.current = next;
    setSent(next);
  }, []);
  /** Takes a message that didn't go out off the page, where it is and nowhere else. Whoever does has to put it somewhere. */
  const takeUnsent = useCallback((): (NonNullable<SentTurn['written']> & Pick<Draft, 'lost'>) | undefined => {
    const unsent = sentRef.current;
    if (unsent?.resendable !== true || unsent.written === undefined) return undefined;
    putSent(null);
    return { ...unsent.written, lost: [unsent] };
  }, [putSent]);
  /**
   * Puts it back in the message box, if there is one. Everything that takes its place on the page, or takes the page
   * away, does this first.
   */
  const giveBack = useCallback((): boolean => {
    const unsent = takeUnsent();
    if (unsent === undefined) return false;
    addToDraft(agentId, unsent.chat, unsent);
    return true;
  }, [agentId, takeUnsent]);
  /** Counts the times the message box was given the keyboard. */
  const [typeHere, setTypeHere] = useState(0);
  /** What the last message went without: skills that were picked for it and were gone when it was sent, by name. */
  const [leftOut, setLeftOut] = useState<readonly string[]>([]);
  /**
   * TASK-689 — a finished turn's re-read is in flight. Between `onDone` (which
   * clears the streamed text and the bubble) and the re-read landing, the
   * durable thread can still be empty — always so for a hidden kickoff, whose
   * turn the builder skips — and an empty thread says "Nothing here yet — send
   * something below" a beat after the agent said hello.
   */
  const [rereading, setRereading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  /**
   * The tool calls this turn has made so far (TASK-352).
   *
   * Separate state from the text because it is not a string append: a
   * `tool-result` REVISES a row the `tool-use` already added, so a running step
   * becomes done, failed or waiting in place. It is shaped into the panel by
   * the same `shapeSteps` the server's reload path calls, which is the whole
   * point — the live row and the reloaded row cannot word themselves
   * differently if only one function words them.
   *
   * Transient, like the text: it clears on `done`, when the re-read brings
   * back the server's version of the same turn.
   */
  const [liveCalls, setLiveCalls] = useState<readonly WorkspaceToolCall[]>([]);
  /**
   * The streamed text, cut by `liveCalls` in the ORDER it happened: each
   * segment is some text, then the calls that followed it — the cut a reload
   * makes (see `lib/live-segments`). It is what lets the live reply put the
   * agent's in-between words in the panel title instead of the reply body.
   */
  const [liveSegments, setLiveSegments] = useState<readonly LiveSegment[]>([]);
  /** Call id → the host's summary of what the agent meant it to do. */
  const [liveIntents, setLiveIntents] = useState<ReadonlyMap<string, string>>(new Map());
  /*
    Visuals the in-flight (or just-ended) turn showed, with the conversation
    they were shown in. Unlike the rest of the live turn this OUTLIVES `done`:
    the durable copy only exists once the re-read lands, and clearing at `done`
    would blank the visual for that gap. It goes when the re-read lands (by
    then the thread carries it), when a new turn starts, or when the person
    moves to another agent or conversation. The conversation id is what a new
    chat draws with before its first re-read gives `detail` one.
  */
  const [liveVisuals, setLiveVisuals] = useState<{
    conversationId: string;
    visuals: readonly ThreadVisual[];
    /**
     * Artifact cards the turn published, read back from the store as the
     * viewer (see `onArtifactClaim`). Same lifetime as the visuals: a card
     * that vanished between `done` and the re-read would blink.
     */
    artifacts: readonly ThreadArtifact[];
  } | null>(null);
  /*
    Bumped at the start of every turn. A re-read that lands after the NEXT turn
    has begun must not clear that turn's visuals, so it only clears when the
    count it started under is still current.
  */
  const visualsTurnRef = useRef(0);
  /**
   * The conversation the in-flight turn belongs to, captured when it starts
   * (TASK-532). The live panel asks the queue what is still open HERE, and a
   * follow-up send moving `conversationRef` must not move the question.
   */
  const [streamConversation, setStreamConversation] = useState<string | null>(null);
  /**
   * Live held calls seen waiting while their conversation had a question open
   * — the race guard `liveStreamHolds` needs before it settles one. Cleared
   * with `liveCalls`.
   */
  const [witnessed, setWitnessed] = useState<ReadonlySet<string>>(() => new Set());
  /**
   * The agent's last reported phase, shown as the pre-content status line.
   *
   * Cleared at the start of every turn so a stale `sandbox-starting` cannot
   * outlive the sandbox it described.
   */
  const [phase, setPhase] = useState<PhaseKind | null>(null);
  /**
   * The turn's failure: the outcome (which controls to offer) plus the
   * producer's own sentence when it has one worth reading.
   *
   * `sentence` is NOT the thing this card set out to remove. What it removes is
   * a request path, a status, and a raw reason code. What survives is authored
   * copy: `streamReply` hands back `WORKSPACE_STREAM_LOST`,
   * `httpErrorMessage(status)`, or a Fault A label from `ERROR_LABELS` with the
   * optional TASK-160 `detail` line under it — and `server/types.ts` is
   * explicit that `detail` is bounded, sanitized and MEANT to be rendered. It
   * is the only actionable specifics a reader gets ("this dev service failed,
   * at this path"), so collapsing it into our generic sentence would cost them
   * the one line that says what to do.
   *
   * `null` on the send path: `toReadOutcome` already picked the sentence there,
   * and printing `HTTP_NOT_FOUND` under our own `gone` copy would say the same
   * thing twice.
   */
  const [turnError, setTurnError] = useState<{
    kind: ReadOutcome;
    sentence: string | null;
    /**
     * WHOSE failure it is (TASK-688). `turn` is the reply itself failing —
     * `TURN_COPY`, and a Resend where resending can work. `stop` is the STOP
     * request failing while the reply carries on: different sentence
     * (`STOP_COPY` — "may still be running", not "didn’t finish"), no Resend
     * (re-firing the message on top of a live turn), and it retires by itself
     * when the reply ends, since "may still be running" is then untrue.
     */
    source: 'turn' | 'stop';
    /**
     * The whole sentence, when the send was turned away because the person's
     * storage is full (TASK-690). It REPLACES the `TURN_COPY` headline: "That
     * reply didn’t finish" would be untrue (no reply ever started) and would
     * hide the one thing they can act on — ask an admin for more room. Resend
     * stays, because that is the way back once someone has: the words are still
     * in `sent`.
     */
    refusal?: string;
    /**
     * TASK-1093 — the send was refused because this conversation takes no new
     * messages here (`409 conversation-read-only`: a routine's conversation,
     * or a Slack thread on a page that still showed a composer). `refusal`
     * carries the sentence; this takes Resend away, because it would only be
     * refused again.
     */
    readOnly?: true;
    /**
     * The failure is one the agent's Connectors tab fixes (TASK-796: a
     * connector nobody signed in to yet, or whose sign-in expired). The strip
     * then offers "Open Connectors", so the sentence's instruction is one
     * click. Set only from the turn's own error frame.
     */
    opensConnectors?: true;
  } | null>(null);
  /**
   * How many turns have ended (done OR failed) in this view (TASK-806). Not
   * drawn — it is the "something may have changed" signal the connectors-off
   * notice re-reads on: the person may have signed in to a connector (here or
   * in another tab) while the turn ran, and that turn is what the notice
   * said was running without it.
   */
  const [turnsEnded, setTurnsEnded] = useState(0);
  /** Set by a send before the re-read lands, so a follow-up hits the same row. */
  const conversationRef = useRef<string | null>(null);
  /** Which agent `conversationRef` belongs to. */
  const conversationAgentRef = useRef(agentId);
  /*
    "New chat": an empty thread to type into, with no conversation behind it
    yet — the first send creates one (named after that message). While this
    holds and nothing has been sent, a re-read keeps the pane empty instead of
    filling it with the agent's latest chat; the agent, its memory and the
    chat list still refresh.
  */
  const draftRef = useRef(false);
  /*
    TASK-1093 — the chat whose last send was refused as read-only. While the
    composer is still aimed at THAT chat, the next message starts a fresh one
    instead. Kept as the refused chat's id rather than by clearing
    `conversationRef`: any re-read (`load`) re-aims that ref at the chat it
    read, which is the very chat that refused. The thread stays on screen (the
    refusal is about it); only where the next message goes changes.

    An id, not a flag, because the view can move to ANOTHER chat without an
    explicit switch — a grant answered here whose re-send streams in a
    different chat, a re-read falling back when the refused chat was deleted
    elsewhere. A follow-up there belongs in that chat. So it is cleared
    whenever the composer is re-aimed anywhere else (`aimAt`), once a send goes
    out, and by any chat switch.
  */
  const refusedReadOnlyIdRef = useRef<string | null>(null);
  /** `conversationRef`, for what is drawn. Only `aimAt` sets the two. */
  const [aimedChat, setAimedChat] = useState<string | null>(null);
  /** Re-aims the composer; a read-only refusal's "start fresh" stays with its chat. */
  const aimAt = useCallback((conversationId: string | null) => {
    conversationRef.current = conversationId;
    setAimedChat(conversationId);
    if (conversationId !== refusedReadOnlyIdRef.current) refusedReadOnlyIdRef.current = null;
  }, []);
  /*
    Moves on every chat switch ("New chat" or a sidebar pick). A send or a
    switch that started before it moved is about a chat that has been left,
    and its answer must not be applied (last click wins).
  */
  const viewEpochRef = useRef(0);
  /** Moves each time the page has left a chat, so that a message still on its way there knows. */
  const leftRef = useRef(0);
  /** Moves on every `load`; only the newest one's answer is applied. */
  const loadSeqRef = useRef(0);
  /** What the newest `load` will answer. */
  const newestReadRef = useRef<Promise<AgentDetail | 'old' | null>>(undefined);
  /** The chat the newest `load` is reading, for as long as it is (`null` is the agent's latest one). */
  const readingRef = useRef<string | null | undefined>(undefined);
  const abortRef = useRef<AbortController | null>(null);

  /*
    TASK-688 — STOP.

    THREE THINGS, because one boolean cannot say them:

      - `stopping` is what the PERSON sees: the Stop button busy, the
        polite "Stopping." Cleared the moment the turn is over, however it ended.
      - `stopRef` is the bookkeeping for the request in flight (see
        `PendingStop`). Its IDENTITY is the guard: every continuation of a Stop
        compares against the object it started with, so an answer that lands
        after the turn ended, the agent changed or the view unmounted finds a
        different object (or none) and does nothing. It is also the
        double-click guard: two clicks in one React batch both see a button that
        has not re-rendered as disabled yet, and only the ref is up to date.
      - `stopNotice` is the "you stopped this" note, holding the id of the
        conversation it was earned in so it is only drawn there.
  */
  const [stopping, setStopping] = useState(false);
  /** A message is posting (before its reply streams): no second send. */
  const [sending, setSending] = useState(false);
  /** Resend is asking the chat what became of its message. */
  const [asking, setAsking] = useState(false);
  const askingRef = useRef(false);
  const [stopNotice, setStopNotice] = useState<string | null>(null);
  interface PendingStop {
    conversationId: string;
    /** The host answered `interrupted: true` — a stop really was queued. */
    confirmed: boolean;
    /**
     * The reply stream ended (`done`) BEFORE the host's answer came back. That
     * race is real — the two travel separately — and it is why the note is
     * decided when the ANSWER lands in that case: `done` alone cannot tell "our
     * stop worked" from "it happened to finish".
     */
    turnEnded: boolean;
    /** The never-stuck fallback, once armed. */
    timer: ReturnType<typeof setTimeout> | null;
  }
  const stopRef = useRef<PendingStop | null>(null);

  /*
    The queue's rows as of the latest render, for `load` below (TASK-536). A
    ref rather than a dependency: `load` must not change identity every time a
    row does, or the effect keyed on it would re-read the thread on every
    queue update.
  */
  const decisionsRef = useRef(decisions);
  decisionsRef.current = decisions;

  /*
    TASK-1017 — how many durable thread reads have landed. File chips recheck
    their files on this: it moves once per successful read, never per live
    frame. A landed turn is usually two reads (`onDone` re-reads and
    `onChanged` bumps the shell's version), and a decision raised mid-turn
    adds one. Not the read's length, which can stay put across a turn
    (answered approval cards drop out as the new turn's messages arrive).
  */
  const [threadReads, setThreadReads] = useState(0);
  /*
    TASK-1019 — turns whose stream FAILED. `onError` does no durable
    re-read: it keeps the thread as it was, so Resend works. The agent may
    have deleted a file before the turn broke, so a failure moves the chip
    key too. (A lost stream also lands here while the host turn may still be
    running; a file it deletes after this check stays a stale chip until the
    next re-read.) A landed or stopped turn is not counted here, because its
    re-read already moves `threadReads`, and counting both would check twice
    per turn.
  */
  const [failedTurns, setFailedTurns] = useState(0);

  /** The chat the host no longer has, for as long as its words have to find another one. */
  const goneChatRef = useRef<string | null>(null);
  /** The chat a message from here began: whoever sent it knows why the page goes there. */
  const startedChatRef = useRef<string | null>(null);
  /** The chat the page went to by itself, in words, and how many times it has. */
  const [arrival, setArrival] = useState<{ says: string; count: number } | null>(null);

  // What is on screen, for `load` and the stream's callbacks. A ref for the reason `decisionsRef` is one.
  const detailRef = useRef(detail);
  detailRef.current = detail;
  const staleRef = useRef(stale);
  staleRef.current = stale;
  /*
    The in-flight turn, once it is over. `endLiveTurn` stops what is moving,
    for the stream's `done` AND for the Stop fallback, and leaves the words:
    the durable thread that has them takes a read, and a read can fail. The
    read that lands (`load`) puts it in their place and drops every transient
    piece in one go, and so does whatever starts the next turn first.
  */
  const turnOverRef = useRef(false);
  const endLiveTurn = useCallback(() => {
    turnOverRef.current = true;
    setStreaming(false);
    setPhase(null);
  }, []);
  const resetLiveTurn = useCallback(() => {
    turnOverRef.current = false;
    setLiveVisuals(null);
    setStreaming(false);
    giveBack();
    putSent(null);
    setLiveCalls([]);
    setLiveSegments([]);
    setLiveIntents(new Map());
    setWitnessed(new Set());
    setStreamConversation(null);
    setPhase(null);
  }, [giveBack, putSent]);

  /**
   * Its result is what it put on screen. `'old'`: something newer is being read. `null`: it couldn't be read.
   * `isForResend`: a message waits for this, one whose answer got lost.
   */
  const readChat = useCallback(async (isForResend: boolean): Promise<AgentDetail | 'old' | null> => {
    const seq = ++loadSeqRef.current;
    try {
      /*
        Re-read the chat ON SCREEN, not whichever is most recent: a chat
        opened from the sidebar is carried on in place, and a send into it
        must not snap the view to another one. With none chosen yet (first
        read) the server serves the most recent. A chosen chat deleted
        elsewhere falls back to the most recent rather than an error page.
      */
      // Another agent's chat id is not this agent's (a view reused across an
      // agent switch rather than remounted).
      if (conversationAgentRef.current !== agentId) {
        conversationAgentRef.current = agentId;
        aimAt(null);
        draftRef.current = false;
        refusedReadOnlyIdRef.current = null;
      }
      /*
        Read the chat on screen — and read AGAIN if that changed while the
        read was out (a first send created a chat, a pending reply named one,
        the sidebar switched). The first answer is about the chat that was
        left; applying it would put that one back, and the next message would
        start yet another chat.

        An answer that would take the chat on screen away waits for a dialog
        that is open in it, and by then it is old, so it is read again too.
      */
      let next: AgentDetail;
      let begun: SentTurn | null;
      for (;;) {
        const shown = conversationRef.current;
        readingRef.current = shown;
        if (shown !== null) draftRef.current = false;
        const onScreen = detailRef.current;
        let read: AgentDetail;
        const holdsSend = isForResend || (onScreen !== null && goesElsewhere(onScreen.conversationId, shown));
        if (shown === null) {
          read = await (holdsSend ? workspaceApi.agent(agentId, undefined, { holdsSend }) : workspaceApi.agent(agentId));
        } else {
          read = await (holdsSend ? workspaceApi.agent(agentId, shown, { holdsSend }) : workspaceApi.agent(agentId, shown)).catch(
            (e: unknown) => {
              if (toReadOutcome(e) !== 'gone') throw e;
              goneChatRef.current = shown;
              return workspaceApi.agent(agentId);
            },
          );
        }
        // A newer read is out (a turn ended, a chat was switched): its answer
        // is the one to show, and this older one must not land on top of it.
        if (seq !== loadSeqRef.current) return 'old';
        if (conversationRef.current !== shown) continue;
        /*
          Whether a message from here began a chat after all. The host can be at work on it and not have saved it yet:
          then it is the new chat with nothing in it. An empty new chat makes way for it only when Resend asks.
        */
        const lost = shown === null && (isForResend || !draftRef.current) ? sentRef.current : null;
        const isNew = lost?.notIn !== undefined && read.conversationId !== null && !lost.notIn.has(read.conversationId);
        begun = isNew && (placeIn(read, lost) !== -1 || (read.liveReqId != null && !read.thread.some((m) => m.kind === 'user'))) ? lost : null;
        next = draftRef.current && begun === null ? asEmptyChat(read) : read;
        if (!isChatKept() || detailRef.current?.conversationId === next.conversationId) break;
        await untilChatMayGo();
        if (seq !== loadSeqRef.current) return 'old';
      }
      if (begun?.written !== undefined) {
        draftRef.current = false;
        startedChatRef.current = next.conversationId;
        putSent({ ...begun, notIn: undefined, written: { ...begun.written, chat: next.conversationId } });
        moveDraft(agentId, null, next.conversationId);
      }
      const left = detailRef.current?.agent.id === next.agent.id ? detailRef.current : null;
      const turnIsOldNews = () => setTurnError((prev) => (prev?.source === 'turn' ? null : prev));
      if (goneChatRef.current !== null) {
        if (giveBack()) turnIsOldNews();
        moveDraft(agentId, goneChatRef.current, boxOf(next));
        goneChatRef.current = null;
      }
      moveDraft(agentId, next.conversationId, boxOf(next));
      dropSaved(agentId, next);
      if (sentRef.current?.written?.chat === next.conversationId && sentRef.current.notThis === undefined && !next.thread.some((m) => isLike(m, sentRef.current!))) {
        // It went out while the page was behind. Nothing here is like it, so what is from now on is it.
        putSent({ ...sentRef.current, notThis: new Set() });
      }
      const lost = sentRef.current;
      const at = lost?.resendable === true ? placeIn(next, lost) : -1;
      if (lost?.written !== undefined && at !== -1) {
        // It was only the answer to it that got lost. With a reply after it, nothing is left to say or to send again.
        const isOver = cameOf(next.thread, at) === 'a reply';
        putSent(isOver ? null : { ...lost, resendable: false, notIn: undefined, written: { ...lost.written, chat: next.conversationId } });
        if (isOver) turnIsOldNews();
      }
      if (left !== null && left.conversationId !== next.conversationId && next.conversationId !== startedChatRef.current) {
        const name = chatsFromDetail(next).find((c) => c.id === next.conversationId)?.title;
        const says = name === undefined ? 'Now showing a new chat.' : `Now showing another chat: ${name}`;
        setArrival((prev) => ({ says, count: (prev?.count ?? 0) + 1 }));
      }
      /*
        A receipt answered in this thread outlives the re-read that follows
        the answer — see `keepAnsweredApprovals`. Only within ONE
        conversation: a pointer is a fact about the thread it was raised in.
      */
      setDetail((prev) =>
        prev !== null &&
        prev.agent.id === next.agent.id &&
        prev.conversationId === next.conversationId
          ? {
              ...next,
              thread: keepAnsweredApprovals(
                prev.thread,
                next.thread,
                decisionsRef.current,
                Date.now(),
              ),
            }
          : next,
      );
      // Whoever waited for this goes on before it is drawn.
      detailRef.current = next;
      staleRef.current = false;
      aimAt(next.conversationId);
      setThreadReads((n) => n + 1);
      setLoadError(null);
      setStale(false);
      if (turnOverRef.current) resetLiveTurn();
      return next;
    } catch (e) {
      if (seq !== loadSeqRef.current) return 'old';
      // Nor does an error page take away what is open in the chat.
      if (isChatKept()) {
        await untilChatMayGo();
        if (seq === loadSeqRef.current) newestReadRef.current = readChat(false);
        return 'old';
      }
      // The operator's half goes to the console; the reader's half is chosen
      // from the kind, not carried out of the error as a string.
      logRequestFailure(e, 'workspace-agent');
      const outcome = toReadOutcome(e);
      /*
        A blip says nothing about the thread that is on screen, and there may
        be something half typed in it: an answer in Edit, a reply still coming
        in. So it stays, under a note, but only while the next message goes to
        it: under another chat's words nobody would know where they write. An
        agent that is gone, or a session that ran out, is an answer, and the
        page says it.
      */
      const onScreen = detailRef.current;
      if (outcome === 'failed' && onScreen?.agent.id === agentId && onScreen.conversationId === conversationRef.current) {
        setStale(true);
        return null;
      }
      setDetail(null);
      setLoadError(outcome);
      setLoadFailures((n) => n + 1);
      return null;
    } finally {
      if (seq === loadSeqRef.current) readingRef.current = undefined;
    }
  }, [agentId, aimAt, giveBack, putSent, resetLiveTurn]);
  const load = useCallback((isForResend = false) => (newestReadRef.current = readChat(isForResend)), [readChat]);
  /** Reads the chat the next message goes to, unless that is being done. */
  const readAimed = useCallback(() => {
    if (readingRef.current !== conversationRef.current) void load();
  }, [load]);

  useEffect(() => {
    void load();
  }, [load, version]);

  /*
    After an Undo under a reply. The read begins now: one that was out already can be from before it. When a newer one
    takes its place, that one's answer is as good. It isn't begun again, or two Undos would go on replacing each other's.
  */
  const { followChanges } = learned;
  const readChange = useCallback<ReadChange>(
    async ({ id }) => {
      const isHere = () => !goneFromPageRef.current && detailRef.current?.conversationId === visibleConversationId;
      if (!isHere()) return 'left';
      let read = await load();
      while (read === 'old' && isHere()) read = (await newestReadRef.current) ?? null;
      if (read === 'old' || (read !== null && !isHere())) return 'left';
      const change = read === null ? undefined : changeIn(read.thread, id);
      followChanges(change?.undone === true ? [change] : []);
      // A chat can come without what its replies changed. Their brains go with it, and whoever asked says the rest once
      // that is drawn.
      if (change === undefined) await new Promise((drawn) => setTimeout(drawn));
      return change;
    },
    [load, followChanges, visibleConversationId],
  );

  /*
    Before the next turn takes the last one's place. While the thread couldn't be read, the last turn is drawn from here
    alone, so it is read again now and not when the next reply ends.
  */
  const clearLastTurn = useCallback(() => {
    if (staleRef.current) readAimed();
    if (turnOverRef.current) resetLiveTurn();
  }, [readAimed, resetLiveTurn]);

  /*
    A freshly published artifact opens itself in the side panel, the way Claude
    does. "Fresh" means a card this conversation hasn't shown before: the first
    read of a conversation only seeds what is already there, so reopening an old
    chat never throws its artifacts at the reader. Not on a phone or tablet,
    where the panel is a sheet that would cover the answer they are reading;
    the card is still one tap. Nor while a dialog is open in the chat: the
    panel's own would go with its view, and the words with it. And not once it
    is closed either, because its receipt is in that view then, with Undo.
  */
  const seenArtifacts = useRef<{ conversationId: string; keys: Set<string> } | null>(null);
  const detailThread = detail?.thread;
  const detailConversationId = detail?.conversationId ?? null;
  useEffect(() => {
    if (detailThread === undefined || detailConversationId === null) return;
    const cards: { artifactId: string; key: string }[] = [];
    for (const m of detailThread) {
      if (m.kind !== 'agent') continue;
      for (const a of m.artifacts ?? []) cards.push({ artifactId: a.artifactId, key: `${a.artifactId}@${a.version}` });
    }
    const seen = seenArtifacts.current;
    if (seen === null || seen.conversationId !== detailConversationId) {
      seenArtifacts.current = { conversationId: detailConversationId, keys: new Set(cards.map((c) => c.key)) };
      return;
    }
    const fresh = cards.filter((c) => !seen.keys.has(c.key));
    if (fresh.length === 0) return;
    for (const c of fresh) seen.keys.add(c.key);
    if (compactRail || isChatKept()) return;
    const latest = fresh[fresh.length - 1];
    if (latest === undefined) return;
    setOpenArtifactId(latest.artifactId);
    setArtifactOpens((n) => n + 1);
    setDesktopPanel('artifacts');
  }, [detailThread, detailConversationId, compactRail, setDesktopPanel]);

  /*
    What a reply changed in memory, the panel beside it follows. As with the artifacts, the first read of a chat only
    says what is there already: the panel reads its own list then, and has it from that.
  */
  const seenChanges = useRef<{ conversationId: string; ids: Set<string> } | null>(null);
  useEffect(() => {
    if (detailThread === undefined || detailConversationId === null) {
      seenChanges.current = null;
      return;
    }
    const changes = changesIn(detailThread);
    const seen = seenChanges.current;
    if (seen === null || seen.conversationId !== detailConversationId) {
      seenChanges.current = { conversationId: detailConversationId, ids: new Set(changes.map((c) => c.id)) };
      return;
    }
    const fresh = changes.filter((c) => !seen.ids.has(c.id));
    if (fresh.length === 0) return;
    for (const c of fresh) seen.ids.add(c.id);
    followChanges(fresh);
  }, [detailThread, detailConversationId, followChanges]);

  /*
    TASK-539 — the "Loading…" pane below can hold focus: a finished create
    lands it there whenever the pane paints before the agent read returns,
    which is most creates and every slow one (see `AGENT_LOADING_ATTR`). The pane is REPLACED when the read lands, and a
    focused node that is removed drops the keyboard on `<body>` — so a pane
    that held focus hands it on to the conversation.

    Only when nobody has moved since: a person who tabbed away from the pane
    during the wait is standing somewhere on purpose, and outranks this. The
    same wait-and-yield as the first step (`focusFirstWhenReady`), since the
    conversation may paint a frame after `detail` does.

    If the read FAILS instead, the error pane replaces the loading one, and
    the load-error effect below moves focus to that page's title (its `h1`),
    once per failure.
  */
  const loadingPaneHeldFocus = useRef(false);
  const hasDetail = detail !== null;
  useEffect(() => {
    if (!hasDetail || !loadingPaneHeldFocus.current) return;
    loadingPaneHeldFocus.current = false;
    if (keyboardIsClaimed(document)) return;
    return focusFirstWhenReady([agentConversationTarget(agentId)]);
  }, [hasDetail, agentId]);

  /** The approval notice's "Try again": re-read the queue and this thread. */
  const retryApprovals = onChanged;

  /*
    A chat picked from the sidebar that would not open. The thread on screen
    stays as it was (it is still a working chat), and this says why nothing
    changed, with a retry when one can work.
  */
  const [switchError, setSwitchError] = useState<{
    outcome: ReadOutcome;
    conversationId: string | null;
  } | null>(null);

  /*
    THE SIDEBAR'S CHAT LIST, published from what this view already holds. The
    list moved out of this panel's rail and into the sidebar; publishing (not
    a second read in the shell) is what keeps a chat that was just started,
    renamed or opened in step with the thread on screen.
  */
  const chatsPast = detail?.past;
  const chatsLatest = detail?.latest;
  const chatsConversationId = detail?.conversationId;
  /*
    Held in a ref so a caller passing an inline arrow cannot turn every render
    into a publish, and every publish into a render.
  */
  const onChatsRef = useRef(onChats);
  onChatsRef.current = onChats;
  useEffect(() => {
    const publish = onChatsRef.current;
    if (!publish || chatsPast === undefined || chatsConversationId === undefined) return;
    publish({
      agentId,
      chats: chatsFromDetail({
        conversationId: chatsConversationId,
        past: chatsPast,
        ...(chatsLatest !== undefined ? { latest: chatsLatest } : {}),
      }),
      openId: chatsConversationId,
    });
  }, [agentId, chatsPast, chatsLatest, chatsConversationId]);
  useEffect(() => () => onChatsRef.current?.(null), []);

  const goneFromPageRef = useRef(false);
  useEffect(() => {
    goneFromPageRef.current = false;
    return () => {
      goneFromPageRef.current = true;
      leftRef.current += 1;
      giveBack();
    };
  }, [giveBack]);

  /*
    What the chat being left was in the middle of: the last send, its error,
    a reply that failed part-way (kept on screen for Resend, but only in its
    own chat) — and a reply still running.

    A running reply is NOT stopped. The turn carries on on the server; this
    view just stops listening, so it only ever streams the chat on screen.
    Opening that chat again reattaches to the turn the way a reload does
    (`liveReqId` below), so it is forgotten as attached here.
  */
  const leaveChat = () => {
    leftRef.current += 1;
    setSwitchError(null);
    setTurnError(null);
    setStale(false);
    const left = streamingReqRef.current;
    if (left !== null) {
      attachedReqIds.current.delete(left);
      streamingReqRef.current = null;
    }
    abortRef.current?.abort();
    abortRef.current = null;
    cancelStop();
    setLeftOut([]);
    resetLiveTurn();
  };

  const switchTo = async (conversationId: string | null) => {
    const epoch = ++viewEpochRef.current;
    setSwitchError(null);
    try {
      const next = await workspaceApi.agent(agentId, conversationId ?? undefined);
      // It can take a while, and by now a dialog can be open in the chat that is still here.
      await untilChatMayGo();
      // Another chat was picked while this one was opening: that one wins.
      if (epoch !== viewEpochRef.current) return;
      draftRef.current = false;
      refusedReadOnlyIdRef.current = null;
      aimAt(next.conversationId);
      leaveChat();
      moveDraft(agentId, next.conversationId, boxOf(next));
      dropSaved(agentId, next);
      setDetail(next);
    } catch (e) {
      if (epoch !== viewEpochRef.current) return;
      logRequestFailure(e, 'workspace-agent-switch-chat');
      const outcome = toReadOutcome(e);
      if (outcome === 'gone') moveDraft(agentId, conversationId, boxOf(detailRef.current));
      setSwitchError({ outcome, conversationId });
    }
    onChanged();
  };

  /*
    An empty chat to type into: the sidebar's New chat, and the one in a Slack
    thread's "reply there" note (TASK-1093). One body, so the two can't drift.
    Nothing is created until the first message is sent.
  */
  const startNewChat = () => {
    viewEpochRef.current += 1;
    draftRef.current = true;
    refusedReadOnlyIdRef.current = null;
    aimAt(null);
    leaveChat();
    setDetail((d) => (d === null ? d : asEmptyChat(d)));
  };

  /*
    A chat switch the sidebar asked for. Waits for the first detail: picking a
    chat from Today navigates here first, and the request is what this fresh
    view does once it can.
  */
  useEffect(() => {
    if (chatCommand === null || chatCommand.agentId !== agentId || !hasDetail) return;
    onChatCommandConsumed?.(chatCommand.nonce);
    /*
      Switch the thread on screen — to an empty new chat, or to one picked
      from the sidebar, which then carries on right here: the composer sends
      into whichever chat is shown. The last send and its error belong to the
      conversation being left.
    */
    if (chatCommand.kind === 'new') {
      startNewChat();
      if (chatCommand.focus === true) setTypeHere((n) => n + 1);
      return;
    }
    // The chat already on screen: nothing to switch, and a failed send's
    // Resend stays where it is.
    if (chatCommand.conversationId !== null && chatCommand.conversationId === detail?.conversationId) return;
    /*
      Not cancelled when the request clears: consuming it re-runs this effect,
      and a cleanup flag would drop the very read it started. An agent switch
      remounts this view (it is keyed), so a late answer lands in a discarded
      instance, never in another agent's thread.
    */
    void switchTo(chatCommand.conversationId);
  }, [chatCommand, agentId, hasDetail]);

  /*
    Forget a Stop: cancel its fallback timer, drop the bookkeeping, and let the
    button stand down. Touches refs and setters only, so it is stable.
  */
  const cancelStop = useCallback(() => {
    if (stopRef.current?.timer != null) clearTimeout(stopRef.current.timer);
    stopRef.current = null;
    setStopping(false);
  }, []);

  useEffect(() => {
    putSent(null);
    setLiveCalls([]);
    setLiveSegments([]);
    setLiveIntents(new Map());
    setLiveVisuals(null);
    setWitnessed(new Set());
    setStreamConversation(null);
    setPhase(null);
    setStreaming(false);
    setTurnError(null);
    // TASK-688 — a Stop, its note and its timer belong to the agent they were
    // pressed on.
    cancelStop();
    setStopNotice(null);
  }, [agentId, cancelStop, putSent]);

  /*
    How many questions in the in-flight turn's conversation are still open, or
    `null` when that is not known (TASK-532). The queue is the shell's read of
    the decision store — the same rows the in-thread cards draw from — so the
    live step and the card beside it cannot disagree about whether anything is
    left to answer. A failed queue read, or a turn with no conversation yet, is
    unknown, and unknown leaves every hold waiting.
  */
  const openInConversation =
    decisionsError !== null || streamConversation === null
      ? null
      : decisions.filter(
          (d) => d.conversationId === streamConversation && isOpenDecision(d),
        ).length;

  useEffect(() => {
    setWitnessed((prev) => witnessHolds(liveCalls, openInConversation, prev));
  }, [liveCalls, openInConversation]);

  // Abort any live stream when we unmount or switch agents — a reader left
  // running would keep writing into a component nobody is looking at.
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      // A pending fallback would abort and re-read into a view nobody has.
      cancelStop();
    };
  }, [agentId, cancelStop]);

  /** Every turn this view has streamed, so a reattach happens once per turn. */
  const attachedReqIds = useRef(new Set<string>());
  /** The turn this view is listening to right now, if any. */
  const streamingReqRef = useRef<string | null>(null);

  const streamFrom = useCallback(
    async (reqId: string, opts: { resume?: boolean } = {}) => {
      clearLastTurn();
      giveBack();
      attachedReqIds.current.add(reqId);
      streamingReqRef.current = reqId;
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      /*
        Nothing from this stream lands once the view stopped listening to it
        (the person left the chat, or a newer turn took over): a frame already
        read off the wire would otherwise draw one chat's reply in another.
      */
      const live = <T extends object>(handlers: T): T =>
        Object.fromEntries(
          Object.entries(handlers).map(([name, value]) => [
            name,
            typeof value === 'function'
              ? (...args: unknown[]): unknown =>
                  ac.signal.aborted ? undefined : (value as (...a: unknown[]) => unknown)(...args)
              : value,
          ]),
        ) as T;
      // A new turn supersedes any Stop still pending on the old one, and the
      // old turn's note.
      cancelStop();
      setStopNotice(null);
      setStreaming(true);
        setLiveCalls([]);
    setLiveSegments([]);
    setLiveIntents(new Map());
      visualsTurnRef.current += 1;
      setLiveVisuals(null);
      setWitnessed(new Set());
      // The conversation this turn belongs to, fixed now: a new chat opened
      // while it streams moves `conversationRef`, not this turn.
      const turnConversation = conversationRef.current;
      setStreamConversation(turnConversation);
      setPhase(null);
      setTurnError(null);
      await workspaceApi.streamReply(reqId, live({
        ...(opts.resume === true ? { resume: true } : {}),
        signal: ac.signal,
        onText: (chunk) => {
          setLiveSegments((prev) => appendLiveText(prev, chunk));
        },
        /*
          What the agent is doing, as it does it (TASK-352). `applyToolUse`
          adds the row; `applyToolResult` revises the one already there, which
          is why this is a list of calls rather than an append-only list of
          sentences — a step that failed has to stop claiming it ran.
        */
        onToolUse: (call) => {
          setLiveCalls((prev) => applyToolUse(prev, call));
          setLiveSegments((prev) => appendLiveCall(prev, call.toolCallId));
        },
        onToolResult: (result) =>
          setLiveCalls((prev) => applyToolResult(prev, result)),
        onVisual: (visual) => {
          const conversationId = turnConversation;
          // No conversation, no way to fetch the artifact: the re-read draws it.
          if (conversationId === null) return;
          setLiveVisuals((prev) => {
            const mine = prev !== null && prev.conversationId === conversationId ? prev : null;
            const kept = mine?.visuals ?? [];
            if (kept.some((v) => v.artifactId === visual.artifactId)) return prev;
            return { conversationId, visuals: [...kept, visual], artifacts: mine?.artifacts ?? [] };
          });
        },
        /*
          The card as soon as the file is made, the way Claude shows it. The
          result only CLAIMS an id (agent-controlled); the card is what the
          store says, read as the viewer, and only if the store says it is
          this agent's — the reload path's rule. A failed read draws nothing:
          the re-read brings the card if it is real.
        */
        onStepSummary: ({ toolCallId, text }) =>
          setLiveIntents((prev) => new Map(prev).set(toolCallId, text)),
        onArtifactClaim: (artifactId) => {
          const conversationId = turnConversation;
          if (conversationId === null) return;
          const turn = visualsTurnRef.current;
          void workspaceApi.artifact(artifactId).then(
            (a) => {
              if (visualsTurnRef.current !== turn || a.agentId !== agentId) return;
              const title = fenceLine(a.title, 200);
              if (title === null) return;
              const card: ThreadArtifact = {
                artifactId: a.artifactId,
                version: a.currentVersion,
                title,
                kind: a.kind,
                extension: fenceLine(a.extension, 16) ?? '',
              };
              setLiveVisuals((prev) => {
                const mine = prev !== null && prev.conversationId === conversationId ? prev : null;
                const others = (mine?.artifacts ?? []).filter((c) => c.artifactId !== card.artifactId);
                return { conversationId, visuals: mine?.visuals ?? [], artifacts: [...others, card] };
              });
            },
            () => undefined,
          );
        },
        /*
          Pre-content only, and the gate is structural: the status row below
          exists ONLY while the turn has produced no text and no steps, so a
          phase arriving after content has nowhere to render. Chat gets the
          same rule from `ctx.contentSeen`; here it falls out of the shape.
        */
        onPhase: (next) => setPhase(next),
        onDone: () => {
          /*
            TASK-688 — was this turn ended BY a Stop? Only if the host said it
            queued one (`confirmed`). A Stop whose answer has not landed yet is
            left standing with `turnEnded` set: `done` cannot tell "our stop
            worked" from "it happened to finish", and the answer can.
          */
          const stop = stopRef.current;
          const stoppedIn =
            stop !== null && stop.confirmed ? stop.conversationId : null;
          if (stop !== null && !stop.confirmed) {
            stop.turnEnded = true;
            setStopping(false);
          } else {
            cancelStop();
          }
          // "Couldn’t stop it — may still be running" is no longer true.
          setTurnError((prev) => (prev?.source === 'stop' ? null : prev));
          endLiveTurn();
          setTurnsEnded((n) => n + 1);
          if (stoppedIn !== null) setStopNotice(stoppedIn);
          // The durable thread is the source of truth — re-read it rather than
          // keeping our transient copy around to drift. `rereading` bridges the
          // gap until it lands (TASK-689): `load` settles after BOTH of its
          // outcomes have written state, so `finally` is the honest "landed".
          setRereading(true);
          void load().finally(() => setRereading(false));
          onChanged();
        },
        onError: (message, fix) => {
          // Never leave the spinner up. A stale answer is a state we can
          // render; an absence is not (design H7).
          cancelStop();
          setStreaming(false);
          setTurnsEnded((n) => n + 1);
          setFailedTurns((n) => n + 1);
          // TASK-1063 — the turn was refused before the host saved the
          // message, so its files reach the conversation only through
          // Resend, and the commit accepts them again in the same
          // conversation. (`conversation:message-not-saved` means the save
          // threw, not that it is proven unsaved: in the rare case a write
          // landed after hand-over, Resend can repeat the files too.)
          if (fix?.messageNotSaved === true && sentRef.current !== null) {
            putSent({ ...sentRef.current, resendable: true });
          }
          /*
            ALWAYS `failed`, and the stream's own sentence is KEPT.

            `onError` hands back a string, not a status, so there is nothing
            here to classify — and `failed` is the honest reading anyway: a
            stream that dropped mid-reply tells us nothing about whether the
            conversation still exists, so Resend is a control that genuinely
            might work.

            EVERY producer of this string is authored copy, which is why it is
            rendered rather than logged. `WORKSPACE_STREAM_LOST` and
            `httpErrorMessage(status)` are constants from `http.ts`, and the
            Fault A frame arrives as an `ERROR_LABELS` label plus the optional
            TASK-160 `detail` line — `workspace-api.ts` maps the reason code
            now, so the raw `dev-service-failed` that used to come through here
            cannot. A 503 on stream-open is the case that proves the point: it
            says "that part of the app is not running in this deployment",
            which our own `failed` sentence would have replaced with an
            invitation to Resend forever.
          */
          setTurnError({
            kind: 'failed',
            sentence: message,
            source: 'turn',
            ...(fix?.opensConnectors === true ? { opensConnectors: true as const } : {}),
          });
        },
        /*
          The agent stopped to ask for something. NON-TERMINAL: the stream
          stays open, the turn is parked waiting for an answer, and the
          spinner stays up because the agent genuinely is still going.

          The frame carries only an id and a one-line summary, so we do not
          render it — we re-read. `load()` brings back the thread with the
          approval message on the end of it, and `onChanged()` pulls the
          decision itself into the queue the card reads from. The card is then
          the same row Today shows rather than a second description of it.
        */
        onDecisionRaised: ({ decisionId }) => {
          void load();
          onDecisionRaised?.(decisionId);
          onChanged();
        },
        /*
          The agent is asking for a capability it does not have (TASK-350).

          Unlike a decision, there is nothing to re-read: a grant is not a row
          anybody else owns, and `GET /api/workspace/decisions` knows nothing
          about it. The frame IS the record, so it goes straight into the store
          the Today queue renders from.

          Writing the store from here rather than from `workspace-api` follows
          this surface's own idiom — `streamReply` hands the caller callbacks
          and the component decides what they mean. (Chat does the opposite and
          writes its store from the transport, which is why its reader cannot
          be reused by anything that renders differently.)
        */
        onPermissionRequest: (request) => {
          /*
            `agentId` is recorded alongside the conversation (TASK-351) so
            presence can route the row back into THIS thread. It comes from the
            prop — the view already knows whose turn it is streaming — rather
            than from a new field on the frame, which would put a client
            routing concern on the wire (invariant 1).
          */
          workspaceGrantActions.raise(request, {
            conversationId: turnConversation,
            agentId,
          });
        },
        /*
          The agent offered this person a skill. The frame is only a reason to
          read the list of offers again.
        */
        onSkillOffer: () => void refreshSkillOffers(),
      }));
    },
    [agentId, load, onChanged, onDecisionRaised, cancelStop, clearLastTurn, giveBack, putSent],
  );

  /*
    STOP (TASK-688). Ask the host to cancel the turn running in this
    conversation, then wait for the reply stream to say it is over.

    `interrupted: true` means QUEUED, not finished: the runner still has to
    notice, kill what it is running and wind the transcript up, and the stream's
    own `done` is the only frame that says it has. So Stop turns busy, the
    composer's and the read-only Slack note's alike (still named "Stop",
    `aria-busy`, a second press ignored; it keeps focus), and the polite note
    says "Stopping." while it waits for that frame.

    THE FALLBACK. A Stop button that never comes back is a worse failure than a
    reply that trails off, and there is no reload re-attach to rescue one. So a
    confirmed Stop that the stream has not answered in `STOP_FALLBACK_MS`
    aborts the reader itself — which fires no callback, by design — and does by
    hand exactly what `done` does: clear the live turn, re-read the thread, hand
    the composer back, show the note.
  */
  const stop = useCallback(async () => {
    const conversationId = conversationRef.current;
    if (!streaming || conversationId === null || stopRef.current !== null) return;
    const mine: PendingStop = {
      conversationId,
      confirmed: false,
      turnEnded: false,
      timer: null,
    };
    stopRef.current = mine;
    setStopping(true);
    // A complaint about the LAST attempt is stale the moment they try again.
    setTurnError((prev) => (prev?.source === 'stop' ? null : prev));
    try {
      const { interrupted } = await workspaceApi.interruptTurn(conversationId);
      // The turn ended, the agent changed or the view went away while we
      // waited: whatever cleaned up owns the story now.
      if (stopRef.current !== mine) return;
      if (!interrupted) {
        // Nothing was running (it finished first). Not a failure and nothing
        // to report — the stream delivers its own `done`.
        cancelStop();
        return;
      }
      if (mine.turnEnded) {
        // `done` beat this answer here. Now we know it was our stop.
        cancelStop();
        setStopNotice(conversationId);
        return;
      }
      mine.confirmed = true;
      mine.timer = setTimeout(() => {
        if (stopRef.current !== mine) return;
        stopRef.current = null;
        abortRef.current?.abort();
        endLiveTurn();
        setStopping(false);
        setStopNotice(conversationId);
        void load();
        onChanged();
      }, STOP_FALLBACK_MS);
    } catch (e) {
      logRequestFailure(e, 'workspace-agent-stop');
      if (stopRef.current !== mine) return;
      cancelStop();
      // It ended on its own while the request was failing: nothing to report.
      if (mine.turnEnded) return;
      const kind = toReadOutcome(e);
      if (kind === 'gone') {
        /*
          Same ruling as the send path: the conversation we aimed at is not
          there, so the next message must not re-aim at it. And the stream
          behind a conversation that no longer exists cannot be trusted to
          finish, so it is closed here rather than left holding the composer.
        */
        aimAt(null);
        abortRef.current?.abort();
        setStreaming(false);
      }
      setTurnError({ kind, sentence: null, source: 'stop' });
    }
  }, [streaming, cancelStop, resetLiveTurn, load, onChanged, aimAt]);

  /*
    THE POST-APPROVAL CONTINUATION (TASK-542). Approving a hold that a warm
    agent was waiting on starts a new turn server-side under the approve
    response's `streamReqId`; nothing else ever opens it, so without this the
    agent's answer sat unrendered until the next unrelated re-read.

    Registered on the shared seam chat uses (TASK-278) rather than a second
    copy of its rule: `continueApprovedTurn` decides WHETHER a continuation is
    ours — this thread's open conversation, read at settle time through
    `conversationRef` — and this only decides HOW to render it, which is the
    same `streamFrom` every other turn here goes through. No `sent` bubble: the
    person did not say anything, they answered a card, and the receipt already
    in the thread is the record of that.

    Once per mount, through a ref, so an unstable `onChanged` from the shell
    cannot churn the registration; the disposer only clears the slot if it
    still holds THIS registration.
  */
  const streamFromRef = useRef(streamFrom);
  streamFromRef.current = streamFrom;
  useEffect(
    () =>
      continuationActions.registerResume(
        () => {
          const reqId = continuationActions.takePendingContinuation();
          if (reqId !== null) void streamFromRef.current(reqId);
        },
        () => conversationRef.current,
      ),
    [],
  );

  /*
    Pick up a turn the home composer already started for this agent. Keyed on
    the reqId rather than on the prop's identity: the shell rebuilds that object
    on every render, and re-opening the same stream twice would double the
    reply.
  */
  const consumedReqId = useRef<string | null>(null);
  useEffect(() => {
    if (!pendingReply) return;
    if (consumedReqId.current === pendingReply.reqId) return;
    consumedReqId.current = pendingReply.reqId;
    /*
      Adopt the conversation the send created, BEFORE streaming it.

      `load()` sets this ref too, but it races: this effect streams as soon as
      the view mounts, and a `permissionRequest` frame arriving first would be
      stored with no conversation and could never be answered — the decision
      route requires one. The composer already knew the id; carrying it is
      cheaper and more certain than re-deriving it (TASK-350 review).
    */
    if (goesElsewhere(conversationRef.current, pendingReply.conversationId)) leftRef.current += 1;
    aimAt(pendingReply.conversationId);
    clearLastTurn();
    giveBack();
    /*
      The shell only mints a `pendingReply` AFTER its own POST resolved, so
      anything it attached is already committed into that turn and these ids
      can never be re-sent — but the NAMES still have to be drawn, which is why
      the list is carried across rather than emptied here. `post` below is what
      makes the ids unusable for a resend; see `sent`.
    */
    const { text, attachments, written, conversationId } = pendingReply;
    // What they wrote there has begun this chat. One like it from here, that seemed lost, hasn't.
    if (written !== undefined) changeLost(agentId, afterNext({ text, attachments, written: { ...written, chat: null } }));
    putSent({
      text,
      attachments,
      resendable: false,
      ...(pendingReply.hidden === true ? { hidden: true } : {}),
      ...(written !== undefined ? { notThis: new Set<string>(), written: { ...written, begun: nextMoment(), chat: conversationId } } : {}),
    });
    setLeftOut(pendingReply.leftOut ?? []);
    onPendingReplyConsumed?.();
    void streamFrom(pendingReply.reqId);
  }, [agentId, pendingReply, streamFrom, onPendingReplyConsumed, aimAt, clearLastTurn, giveBack, putSent]);

  /*
    A page opened or reloaded mid-turn. The runner stores a reply only when it
    ends, so the thread just read stops at the person's message, and nothing
    on this page was listening for the rest. The server names the turn still
    in flight (`liveReqId`); reattach to it once, and the host's buffer replays
    the turn so far before the rest streams in. Never while this view is
    already streaming (its own turn reads back as live too), and never twice
    for one turn: a re-read that still names a turn that just ended must not
    loop.
  */
  useEffect(() => {
    const liveReqId = detail?.liveReqId ?? null;
    if (liveReqId === null || streaming) return;
    if (attachedReqIds.current.has(liveReqId)) return;
    void streamFrom(liveReqId, { resume: true });
  }, [detail, streaming, streamFrom]);

  /** `again` is what went before, to the letter, instead of what is written now. If this fails, it stays what it was. */
  const post = useCallback(
    async (written: NonNullable<SentTurn['written']>, again?: SentTurn) => {
      /*
        One that didn't go out makes way for this one. It goes back in the box once this one is out of it, or it would
        be part of it, and then to the box on screen: this message can be what starts a chat.
      */
      let older = takeUnsent();
      // One that did, and whose reply broke off, is in the chat. The page may not have read it from there yet.
      if (again === undefined && sentRef.current?.resendable === false) readAimed();
      const giveOlder = (chat = older?.chat ?? null) => {
        if (older !== undefined) addToDraft(agentId, chat, older);
      };
      // Its chat has it already, with its files. Only the answer is asked for again.
      const isSaved = again?.resendable === false;
      const files = isSaved ? [] : (again?.attachments ?? sendableFiles(written.files));
      const withSkillsOf = (skills: readonly PickedSkill[]) => again?.text ?? messageText(written.text, skills.map((s) => s.title));
      // When the page is behind, its chat can have messages it hasn't seen, even with these words. Then we can't say.
      const isBehind = staleRef.current || readingRef.current !== undefined || sentRef.current !== null;
      clearLastTurn();
      const aimed = conversationRef.current;
      const target =
        aimed !== null && aimed === refusedReadOnlyIdRef.current ? null : aimed;
      const onScreen = detailRef.current;
      let turn: SentTurn = {
        text: withSkillsOf(written.skills),
        attachments: files,
        resendable: false,
        written,
        ...(target === null
          ? { notThis: new Set<string>(), notIn: new Set(onScreen === null ? [] : chatsFromDetail(onScreen).map((c) => c.id)) }
          : { notThis: isBehind ? undefined : new Set(onScreen?.thread.map((m) => m.id)) }),
      };
      putSent(turn);
      setTurnError(null);
      // The last turn's "you stopped this" is history the moment they say more.
      setStopNotice(null);
      setLeftOut([]);
      const left = leftRef.current;
      setSending(true);
      /** It as it is on the page, where a read can have settled more about it. Null once something else is there. */
      const shownNow = () => (sentRef.current?.written === written ? sentRef.current : null);
      let gone: readonly PickedSkill[] = [];
      if (again === undefined && written.skills.length > 0) {
        const now = await lookAgain(written.skills);
        gone = now.gone;
        const isShown = shownNow() !== null;
        if (written.text === '' && now.there.length === 0) {
          setSending(false);
          giveOlder();
          addToDraft(agentId, written.chat, written);
          changeDraft(chatPlace(agentId, written.chat), () => ({ problem: nothingLeft(gone.length) }));
          if (isShown) putSent(null);
          return;
        }
        turn = { ...(shownNow() ?? turn), text: withSkillsOf(now.there) };
        if (isShown) putSent(turn);
      }
      older = older && { ...older, lost: older.lost.map(afterNext(turn)) };
      changeLost(agentId, afterNext(turn));
      let reply: Awaited<ReturnType<typeof workspaceApi.sendMessage>>;
      try {
        reply = await workspaceApi.sendMessage({
          agentId,
          conversationId: target,
          text: turn.text,
          ...(files.length > 0
            ? { attachmentIds: files.map((a) => a.attachmentId) }
            : {}),
        });
      } catch (e) {
        setSending(false);
        turn = shownNow() ?? turn;
        const kind = toReadOutcome(e);
        const readOnly = e instanceof ConversationReadOnlyError;
        const back = { ...written, chat: readOnly ? null : written.chat, files: e instanceof UploadExpiredError ? asExpired(written.files) : written.files };
        // Nobody is there to see that it failed, so it waits for them in the chat it was written in. Is that chat gone,
        // then in the one on screen, or a new one.
        if (left !== leftRef.current) {
          const isGone = kind === 'gone';
          const instead = boxOf(goneFromPageRef.current ? null : detailRef.current);
          const inBox = (m: NonNullable<typeof older>) => addToDraft(agentId, isGone ? instead : readOnly ? null : m.chat, m);
          if (older !== undefined) inBox(older);
          // Sent again as it was, it is in its chat, or it is a permission's reply, and what that repeats is.
          if (isGone || again === undefined) inBox({ ...back, lost: [turn] });
          return;
        }
        giveOlder();
        const shown = boxOf(detailRef.current);
        putSent(again ?? { ...turn, written: back, resendable: true });
        logRequestFailure(e, 'workspace-agent-send');
        // The files say it themselves, each with a way to try again.
        if (e instanceof UploadExpiredError) {
          addToDraft(agentId, shown, back);
          putSent(null);
          return;
        }
        /*
          A 404 HERE MEANS THE CONVERSATION WE AIMED AT IS NOT THERE, and
          `conversationRef` is still pointing at it. Leaving it set makes the
          composer a control that cannot work: every following message re-targets
          the same vanished row and 404s again, so the reader is stuck for the
          rest of the session with no way to tell why. Clearing it means the next
          message starts a fresh conversation — `sendMessage` takes
          `conversationId: null` for exactly that, and the server mints the row.

          This is the same rule as the missing "Try again" one line down, applied
          to the control nobody thinks of as one.
        */
        /*
          A read-only refusal (TASK-1093) is the same trap by another road: the
          conversation is there but takes no messages from here, and every
          following send would be turned away just the same. The copy says to
          start a new chat, so the next message does — via `refusedReadOnlyIdRef`,
          not by clearing the ref, because the conversation still exists and any
          re-read would point the ref straight back at it. Only while the
          composer is still aimed at the chat that refused.
        */
        if (kind === 'gone') {
          aimAt(null);
          // So the words go back where they were written, and with that chat to the one that comes instead.
          if (target !== null) {
            addToDraft(agentId, shown, back);
            goneChatRef.current = target;
            putSent(null);
          }
        }
        if (readOnly) refusedReadOnlyIdRef.current = target;
        setTurnError({
          kind,
          sentence: null,
          source: 'turn',
          ...(e instanceof StorageFullError ? { refusal: e.sentence } : {}),
          ...(e instanceof ConversationReadOnlyError
            ? { refusal: e.sentence, readOnly: true }
            : {}),
        });
        return;
      }
      const { conversationId, reqId } = reply;
      setSending(false);
      /*
        The view moved to another chat, or went away, while this was posting.
        The turn runs on in the chat it was sent to (opening that chat
        reattaches to it); adopting its id here would point this view's next
        message at a chat that is not on screen. While another chat is only
        being read, this one is still here, and stays if that one won't open.
      */
      const isHere = left === leftRef.current;
      giveOlder(isHere ? conversationId : undefined);
      if (!isHere) {
        // Somebody can be back by now, and what they see was read before this was in it. And if this began the chat, the
        // sidebar doesn't have it yet.
        onChanged();
        return;
      }
      // A send went out, so a read-only refusal's "start a fresh chat" is spent.
      refusedReadOnlyIdRef.current = null;
      /*
        The POST landed, so every id it carried has been committed into that
        turn. The ids are not offered for a second send unless the turn is
        then refused before the message is saved (see `onError`) — but the
        FILES must stay on screen, because the composer has already cleared
        its chips and this bubble is now the only place the person can see
        what they sent (TASK-424).
      */
      putSent({ ...(shownNow() ?? turn), notIn: undefined, written: { ...written, chat: conversationId } });
      setLeftOut(gone.map((s) => s.title));
      const started = target === null;
      if (started) startedChatRef.current = conversationId;
      aimAt(conversationId);
      // An empty new chat on screen is this one from now on. In the ref too: `load` below looks at it.
      const named = (d: AgentDetail | null) => (d === null || d.conversationId !== null ? d : { ...d, conversationId });
      detailRef.current = named(detailRef.current);
      setDetail(named);
      /*
        This message just created the chat. Read it now rather than when the
        reply lands, so the sidebar lists it — already named after the
        message — while the reply is still running.
      */
      if (started) void load();
      await streamFrom(reqId);
    },
    [agentId, streamFrom, load, readAimed, onChanged, aimAt, clearLastTurn, giveBack, putSent, takeUnsent],
  );
  /**
   * Every message from this page goes out here, with the chat it was written under. False when the next message goes to
   * another one: then nothing is sent, and whoever asked keeps the words.
   *
   * Unless a dialog keeps this chat: then what is sent comes from there, and there is no other way on. So this chat
   * stays, and the other one's reply is there when somebody opens it.
   */
  const stayWith = (from: string | null): boolean => {
    if (!goesElsewhere(from, conversationRef.current)) return true;
    if (!isChatKept()) return false;
    leaveChat();
    aimAt(from);
    return true;
  };
  const send = (from: string | null, written: Written): boolean => {
    if (!stayWith(from)) return false;
    const box = readDraft(chatPlace(agentId, from));
    if (box.lost.length > 0 && box.text.trim() === written.text) {
      void sendOnceRead(from, box);
      return false;
    }
    void post({ ...written, begun: nextMoment(), chat: from });
    return true;
  };
  /**
   * With a message among them that came back, the words in the box are sent the way Resend sends one: their chat is read
   * first. A message that is there after all leaves the box, and what is left isn't what they pressed Send on, so it
   * waits for them. When nobody can tell, it says so, and the next press is their answer.
   */
  const sendOnceRead = async (from: string | null, box: Draft) => {
    if (askingRef.current) return;
    const place = chatPlace(agentId, from);
    const left = leftRef.current;
    const followed = new Set(attachedReqIds.current);
    askingRef.current = true;
    setSending(true);
    let read: Awaited<ReturnType<typeof load>>;
    do read = await load(true);
    while (read === 'old' && left === leftRef.current);
    askingRef.current = false;
    setSending(false);
    if (left !== leftRef.current || read === 'old') return;
    if (read === null) return changeDraft(place, () => ({ problem: NOT_RESENT_COPY }));
    const { agent, liveReqId } = read;
    const now = readDraft(place).lost;
    if (now.some((m) => canHaveArrived(read, m))) return changeDraft(place, () => ({ problem: maybeArrived(agent.name), lost: [] }));
    // A reply this page has never followed begins by itself now, and it can be the answer to this.
    if (now.length !== box.lost.length || (liveReqId != null && !followed.has(liveReqId))) return;
    clearSent(place, box);
    void post({ text: box.text.trim(), files: box.files, skills: box.skills, begun: nextMoment(), chat: from });
  };
  /**
   * Once more, what didn't go or wasn't answered. The chat is read first: often only word of the message got lost, or of
   * its reply, and then it isn't sent a second time.
   */
  const resend = async (from: string | null, again: SentTurn) => {
    // A second press, before the first is drawn, or when the next message goes to another chat.
    if (askingRef.current || again !== sentRef.current || goesElsewhere(from, conversationRef.current)) return;
    const followed = new Set(attachedReqIds.current);
    /** Reading its chat can have changed what we know of it. Null when it isn't what Resend is about any more. */
    const stillIt = (): SentTurn | null => {
      const now = sentRef.current;
      return now === again || (now?.written !== undefined && now.written.begun === again.written?.begun) ? now : null;
    };
    askingRef.current = true;
    setAsking(true);
    let read: Awaited<ReturnType<typeof load>>;
    do read = await load(true);
    while (read === 'old' && stillIt() !== null);
    askingRef.current = false;
    setAsking(false);
    const turn = stillIt();
    if (turn === null || read === 'old') return;
    if (read === null) {
      setTurnError((prev) => (prev?.source === 'turn' ? { ...prev, refusal: NOT_RESENT_COPY } : prev));
      return;
    }
    const live = read.liveReqId ?? null;
    // A reply this page has never followed. That begins by itself now, and a message the chat hasn't got yet waits in the box.
    if (live !== null && !followed.has(live)) return;
    if (!turn.resendable) {
      const at = read.thread.findLastIndex((m) => isLike(m, turn) && turn.notThis?.has(m.id) !== true);
      const came = at === -1 ? 'nothing yet' : cameOf(read.thread, at);
      // It was only this page that lost it.
      if (live !== null && came !== 'half a reply') return void streamFrom(live, { resume: true });
      if (came === 'a reply') {
        setTurnError(null);
        resetLiveTurn();
        return;
      }
    }
    if (!turn.resendable || turn.written === undefined) {
      // It is in the chat already, with its files, or it isn't theirs.
      void post({ ...(turn.written ?? { text: turn.text.trim(), skills: [], begun: nextMoment(), chat: from }), files: [] }, turn);
      return;
    }
    if (canHaveArrived(read, turn)) {
      giveBack();
      setTurnError(null);
      // The next Send is their answer.
      changeDraft(chatPlace(agentId, turn.written.chat), () => ({ problem: maybeArrived(read.agent.name), lost: [] }));
      return;
    }
    putSent(null);
    void post(turn.written);
  };

  /*
    Whether the next message would go to a chat that isn't the one on screen. So it is after a permission from another
    chat was answered here: its reply goes on in that chat. That chat is read at once, whatever aimed the composer at
    it, and until it is on screen nothing is sent.
  */
  const aimedElsewhere = detail !== null && goesElsewhere(detail.conversationId, aimedChat);
  useEffect(() => {
    if (aimedElsewhere) readAimed();
  }, [aimedElsewhere, aimedChat, readAimed]);

  /*
    TASK-1247 — someone an agent is only shared with chats, and reads what it
    remembers. Until the agent read lands there is nothing to decide, so it
    reads as "may manage" (and the pane is the loading one anyway). Any other
    settings address for an agent they can't manage — typed, bookmarked, or from
    before it was shared — lands in the chat instead.
  */
  const canManage = detail === null || canManageAgent(detail.agent);
  /*
    TASK-806 — "Gmail isn’t signed in yet, so it’s off for this chat." Read
    here, not inside the notice, so the page knows whether its notice band has
    anything in it. It is read once the agent has loaded, re-read when a turn
    ends and when the tab changes — signing in on Connectors clears it on the
    way back.
  */
  const skippedConnectors = useSkippedConnectors(
    agentId,
    `${turnsEnded}:${tab}:${settingsSection ?? 'chat'}`,
    detail !== null,
  );
  /*
    A failed load is announced by moving focus to the load-error page's title.
    That page has no live region: a Notice around the title would say the
    sentence twice. Once per failure, never on a plain re-render, so focus the
    reader moved (to Try again) stays put until the next failure.
  */
  useEffect(() => {
    if (loadError !== null) loadErrorTitleRef.current?.focus();
  }, [loadError, loadFailures]);
  /*
    The same move for the way back from settings: the back control leaves the
    document with the settings page, so focus would fall to `<body>`. Only the
    back control asks for it (not a browser Back, not a first load), and it
    runs after the commit that unhid the conversation, so the h1 is on screen.
  */
  useEffect(() => {
    if (settingsSection !== null || !focusChatTitle.current) return;
    focusChatTitle.current = false;
    chatTitleRef.current?.focus();
  }, [settingsSection]);
  /*
    The page went to another chat by itself. Whoever was typing would go on typing in that one, so the keyboard goes to
    the title, and the name of the chat is said. Not when it is somewhere else: in the sidebar, in a panel, or in a
    dialog over the page.
  */
  useEffect(() => {
    if (arrival === null) return;
    const at = document.activeElement;
    if (!keyboardIsClaimed(document) || (at !== null && at.closest('aside, [role="dialog"], [role="alertdialog"]') === null)) {
      chatTitleRef.current?.focus();
    }
  }, [arrival]);
  useEffect(() => {
    // REPLACE: a push would leave the settings address one Back away, and Back would bounce straight here again.
    if (!canManage && settingsSection !== null && !memoryOpen) onTab('chat', { replace: true });
  }, [canManage, settingsSection, memoryOpen, onTab]);

  if (loadError !== null) {
    /*
      The prose, then exactly one way out — and WHICH way out is the point.

      This page replaces the WHOLE pane, header and Back button included, so
      whatever control it offers is the only way out of the pane (below `md`
      the header's menu button is there too, but it opens the navigation; it
      does not leave this agent or retry the read). It used to offer
      "Try again" unconditionally over a sentence that said the agent "may have
      been removed": it knew a 404 was possible and still handed the reader a
      button that a 404 makes useless. So `gone` loses the retry (TASK-290's
      ruling) and gains a way off the dead pane instead, because a branch with
      no control at all would be the same trap wearing a different hat.

      `expired` takes the same exit for the same reason, and deliberately does
      NOT get a local "Sign in": the 401 latch in `lib/http.ts` fires on the
      response and `App.tsx` swaps the whole app for `<LoginPage />`, which
      already holds the real sign-in control. A second one here would be a
      duplicate of a button on the screen that is about to replace this one.

      The raw detail is not printed on any branch. It used to be — `workspace
      /agents/ag_x → 404`, in a mono span — and a status code in a mono span is
      how someone learns their session expired by reading a number.
      `logRequestFailure` puts it in the console for operators (TASK-288).
    */
    /*
      THIS PANE'S `h1` (TASK-446, review follow-up). This branch replaces the
      WHOLE pane — header, agent name and Back button included — so without it
      a reader whose agent will not load gets a surface with no page title at
      all: the exact gap this card closes for the happy path, left open on the
      state where someone is most likely to be hunting for their bearings. It
      is the same call `WorkspaceShell` already makes on its board-read
      failure, where the sentence IS the heading: the page's title.
    */
    return (
      <WorkspacePage title={LOAD_COPY[loadError]} titleRef={loadErrorTitleRef}>
        <Inline>
          <Button intent="primary" onClick={loadError === 'failed' ? () => void load() : () => onBack()}>
            {loadError === 'failed' ? 'Try again' : 'Back to agents'}
          </Button>
        </Inline>
      </WorkspacePage>
    );
  }

  if (!detail) {
    /*
      NO HEADING HERE, DELIBERATELY (TASK-446, review follow-up). The other two
      states both carry an `h1`; this one is a single word on an otherwise empty
      pane that resolves into one of them. Heading navigation exists to move
      around a structure, and there is nothing here to move around — an `h1`
      reading "Loading…" would be a landmark for a page that does not exist yet,
      and it would be replaced a moment later by a heading naming something
      else. What this state actually owes a screen reader is a live region
      announcing that the wait ended, which is a different piece of work from
      an outline.
    */
    /*
      FOCUSABLE, for one caller (TASK-539): a finished create's restore lands
      here when the agent read outlasts its window — see `AGENT_LOADING_ATTR`.
      `tabIndex={-1}` keeps it out of the Tab order. Like the conversation
      region it replaces, it needs a real role for its name to be announced
      at all, and a visible outline when focused; it stays heading-free for
      the reason above.

      Named "Loading agent", not "Loading conversation" (TASK-547): the pane
      is what EVERY tab shows until the agent read lands — Activity, Files and
      Memory included — so a conversation-specific name was wrong on three of
      the four.

      A blank pane, then a skeleton — not bubbles. An agent switch remounts
      this view, so the pane is on screen for a few milliseconds on every
      switch, and a placeholder that flashes past reads as a broken chat. The
      composite's timer holds the skeleton back 300ms, so a fast read shows
      nothing at all.
    */
    return (
      <CustomSection reason="The new-agent focus restore finds this pane by the agent's id (TASK-539), and no package part is a focusable region that carries a data attribute.">
        <AgentLoadingPane
          agentId={agentId}
          onFocus={() => {
            loadingPaneHeldFocus.current = true;
          }}
        />
      </CustomSection>
    );
  }

  const { agent } = detail;


  /*
    Who said each turn of the thread on screen (TASK-642): the Memory panel
    labels a memory's source "your message" or "my reply" by the TURN, and
    draws no link to a turn that is not here to jump to. The durable thread
    only — the in-flight turns' placeholder ids are never a stored source.
  */
  const sources = turnSources(detail.thread);

  /*
    The Memory panel. Below `lg` the source link closes the sheet first —
    it covers the very thread it is pointing into.
  */
  const learnedBlock = (
    <LearnedInChat
      panel
      memory={learned}
      agentId={agentId}
      agentName={agent.name}
      access={agent.access}
      onOpenModelKeys={isAdmin ? onOpenModelKeys : undefined}
      sourceOf={(turnId) => sources.get(turnId)}
      onJumpToSource={(turnId) => {
        if (compactRail) {
          setSheetPanel(null);
          setTimeout(() => jumpToSource(turnId), 0);
          return;
        }
        jumpToSource(turnId);
      }}
      onSeeAll={() => openSettings('memory')}
    />
  );

  /*
    The transient turn, appended to the durable thread while it is in flight.
    It disappears on `done`, when the re-read brings back the server's version
    of the same two messages.
  */
  const liveThread: ThreadMessage[] = [...detail.thread];
  /*
    TASK-1093 — a Slack DM thread is the person's own conversation, so it is
    listed and readable here, but its turns belong to Slack: the send route
    refuses it. So no composer over it, and the note in its place says where
    to reply. "New chat" starts one here (`asEmptyChat` clears the origin).
  */
  const inSlack = detail.origin === 'slack';
  // A hidden turn (TASK-689) is not the person's words, so it gets no bubble —
  // but `sent` stays set, because the failure strip below reads it. Nor does a
  // turn whose committed copy the read already returned: that would draw twice.
  if (
    sent !== null &&
    sent.hidden !== true &&
    placeIn(detail, sent) === -1 &&
    !hasDurableCopy(detail.thread, sent)
  ) {
    /*
      TASK-424 — the person's file goes into the bubble with their words.

      `attachmentId: null` is the honest shape here and not a placeholder: the
      file only becomes downloadable once `attachments:commit` has filed it
      under this conversation on the server, and only the re-read on `done`
      says that happened. The chip falls back to naming the file, and the
      picture arrives with the re-read. What must never happen — and is what
      this card is about — is the message rendering as if no file had been
      sent at all.
    */
    liveThread.push({
      kind: 'user',
      id: 'pending-user',
      text: shownText(sent.text),
      ...(sent.attachments.length > 0
        ? {
            attachments: sent.attachments.map((a) => ({
              attachmentId: null,
              displayName: a.displayName,
              mediaType: a.mediaType,
            })),
          }
        : {}),
    });
  }
  /*
    The in-flight reply. Its panels are built by the SAME `shapeSteps` the
    server calls on reload (TASK-352), so the step labels a reader sees while
    the turn runs are the ones still there after they refresh.

    The status line is the pre-content branch and nothing else: it renders only
    when the turn has produced neither text nor a step, which is what keeps a
    phase label from appearing after content has started.
  */
  /*
    A hold the person has since answered stops reading "waiting for you" here
    too, not only after a reload (TASK-532). The same `settleHolds` the reload
    path calls does the settling; `liveStreamHolds` only says which holds are
    still being asked about, from what the browser can see.
  */
  /*
    TASK-744 — the same namespace → connector-name map the server used to
    shape the reloaded thread, so a live connector step reads "Linear · Create
    issue" now rather than only after a reload.
  */
  const connectorNames = connectorNamesFromRows(detail.connectorTools);
  const liveReply = liveReplyMessages(
    liveSegments,
    settleHolds(liveCalls, liveStreamHolds(liveCalls, openInConversation, witnessed)).map((c) => {
      const intent = liveIntents.get(c.id);
      return intent === undefined ? c : { ...c, intent };
    }),
    connectorNames,
  );
  /*
    The live reply belongs to the chat its turn was sent in.
  */
  const turnHere = streamConversation === detail.conversationId;
  const hasLiveContent = turnHere && liveReply.length > 0;
  if ((streaming && turnHere) || hasLiveContent) {
    if (hasLiveContent) {
      liveThread.push(...liveReply);
    } else {
      liveThread.push({
        kind: 'status',
        id: 'pending-status',
        text: phase === 'sandbox-starting' ? 'Getting set up…' : 'Thinking…',
      });
    }
  }

  /*
    Visuals the live turn showed, after its reply — until the re-read brings
    the committed turn that carries them. Anything the durable thread already
    has is left out, so the hand-over never draws one twice. Only in the
    conversation they were shown in.
  */
  if (liveVisuals !== null && detail.conversationId === liveVisuals.conversationId) {
    const durable = new Set(
      detail.thread.flatMap((m) =>
        m.kind === 'agent' ? (m.visuals ?? []).map((v) => v.artifactId) : [],
      ),
    );
    const durableCards = new Set(
      detail.thread.flatMap((m) =>
        m.kind === 'agent' ? (m.artifacts ?? []).map((a) => `${a.artifactId}@${a.version}`) : [],
      ),
    );
    const pending = liveVisuals.visuals.filter((v) => !durable.has(v.artifactId));
    const cards = liveVisuals.artifacts.filter((a) => !durableCards.has(`${a.artifactId}@${a.version}`));
    if (pending.length > 0 || cards.length > 0) {
      liveThread.push({
        kind: 'agent',
        id: 'pending-visuals',
        text: '',
        at: '',
        ...(pending.length > 0 ? { visuals: pending } : {}),
        ...(cards.length > 0 ? { artifacts: cards } : {}),
      });
    }
  }

  /*
    "You stopped this reply" (TASK-688), at the very end: after the reply it is
    about, after any approval pointers the server appended. Only in the
    conversation it was earned in — a read that came back with a different one
    (a new chat, a compaction) leaves it behind — and never while a turn is
    running: the next `send`/`streamFrom` clears it anyway.
  */
  if (stopNotice !== null && stopNotice === detail.conversationId) {
    liveThread.push({ kind: 'stopped', id: 'stopped-notice', text: STOPPED_NOTICE });
  }

  /*
    How trustworthy the approval cards in the thread on screen are.

    TWO reads stand behind those cards and either one failing costs the reader
    the same thing, so they collapse into one answer:

      - the SERVER's per-thread read (`decisions.status`), which decides whether
        the thread carries approval pointers at all;
      - the SHELL's queue read, which carries the rows those pointers name. A
        pointer whose row is missing renders nothing (see `AgentConversation`),
        so a failed queue read empties the thread's cards just as thoroughly.

    `unavailable` is not a failure and is not folded in: no decisions producer
    means no decision can exist, so a thread with no approval cards is true.

    An EXPIRED session outranks a failed server read, and the order is the
    point rather than a tie-break: a 401 says this reader is signed out, so
    every read behind this thread will keep coming back empty until they sign
    in. Telling them a read failed and handing them "Try again" would be a
    button that cannot work — the exact offer TASK-276 took off the other two
    decision surfaces.
  */
  const approvalRead: ApprovalRead = approvalReadFrom(detail.decisions.status, decisionsError);

  function openSettings(section?: AgentSettingsSection) {
    // Someone the agent is only shared with has no settings (TASK-1247), but its Memory page.
    if (!canManage && section !== 'memory') return;
    // Generic Settings opens the phone index; named links drill in directly.
    setSettingsListRequested(section === undefined);
    setSheetPanel(null);
    onSettingsSection?.(section ?? DEFAULT_SETTINGS_SECTION);
  }

  /*
    Memory is offered only where facts memory exists: a brain icon that opens
    "this workspace doesn't remember things" is a control with nothing behind it.
  */
  const panelIds = RAIL_PANEL_IDS.filter(
    (id) => id !== 'memory' || detail.memory.factsAvailable === true,
  );
  const shownPanel = openPanel !== null && panelIds.includes(openPanel) ? openPanel : null;
  /*
    Goal 4 — the open viewer and the Artifacts list re-read on the SAME signal
    the file chips use: once per durable thread read and once per failed turn
    (TASK-1017/1019), so a version published mid-conversation shows up.
  */
  const artifactRecheckKey = threadReads + failedTurns;
  const panelBody =
    shownPanel === 'memory' ? learnedBlock
    : shownPanel === 'files' ? <AgentFiles agentId={agent.id} agentName={agent.name} onCount={setFileCount} />
    : shownPanel === 'activity' ? <AgentActivity agent={agent} busy={streaming || rereading} />
    : shownPanel === 'artifacts' ? (
      openArtifactId !== null
        ? <ArtifactViewer key={openArtifactId} artifactId={openArtifactId} agentName={agent.name} recheckKey={artifactRecheckKey + artifactOpens} onBack={() => setOpenArtifactId(null)} onClose={() => { setOpenArtifactId(null); setOpenPanel(null); }} />
        : <AgentArtifacts agentId={agent.id} agentName={agent.name} recheckKey={artifactRecheckKey} onOpen={setOpenArtifactId} />
    )
    : null;
  const panelMeta =
    shownPanel === 'files' && fileCount !== null
      ? `${fileCount} ${fileCount === 1 ? 'file' : 'files'}`
      : null;
  const wide = shownPanel === 'artifacts' && openArtifactId !== null;
  const memoryUnseen = learnedUnseen > 0 && shownPanel !== 'memory';
  const panelColumn: WorkspaceAside | undefined =
    shownPanel === null
      ? undefined
      : {
          label: RAIL_PANELS[shownPanel].label,
          size: wide ? 'wide' : 'default',
          // An open artifact draws its own title and close, as `bare` did.
          ...(wide ? {} : { title: RAIL_PANELS[shownPanel].label, ...(panelMeta !== null ? { meta: panelMeta } : {}) }),
          content: <CompactSurfaceContext.Provider value={true}>{panelBody}</CompactSurfaceContext.Provider>,
        };
  const panelAside: WorkspaceAside | undefined =
    panelColumn !== undefined && compactRail
      ? { ...panelColumn, presentation: 'sheet', onClose: () => setSheetPanel(null), ownClose: wide }
      : panelColumn;
  const panelToggles = (
    <ChatPanelToggles
      panels={panelIds}
      value={shownPanel}
      onValueChange={setOpenPanel}
      labels={memoryUnseen ? { memory: learnedToggleLabel(learnedUnseen) } : {}}
      dots={{ memory: memoryUnseen }}
    />
  );

  const backToChat = () => {
    focusChatTitle.current = true;
    onTab('chat');
  };
  const memoryView = { agent, memory: detail.memory, read: memoryPages, onTopic: (topic: string) => onMemoryTopic?.(topic) };
  const topicPage = memoryOpen && memoryTopic !== null ? (
    <MemoryTopicPage key={memoryTopic} agent={agent} read={memoryPages} topic={memoryTopic} onBack={() => onMemoryTopic?.(null)} />
  ) : null;
  const settingsPage = !canManage ? (
        topicPage ?? (memoryOpen ? <MemoryPage {...memoryView} onBack={backToChat} /> : null)
  ) : settingsSection !== null && onSettingsSection ? (
        <AgentSettings
          agent={agent}
          section={settingsSection}
          onSection={onSettingsSection}
          onBack={backToChat}
          inPlace={topicPage}
          onList={setSettingsListShown}
          stacked={compactRail}
          startOnList={settingsListRequested || settingsStartOnList}
          busy={streaming || rereading}
          instructions={
            <AgentInstructions
              memory={detail.memory}
              agentName={agent.name}
              onRetry={onChanged}
              onSaveRules={async (body: string) => {
                const saved = await workspaceApi.saveRules(agent.id, body);
                onChanged();
                return saved.body;
              }}
            />
          }
          memory={detail.memory.factsAvailable === true ? <MemoryOverview {...memoryView} /> : null}
        />
  ) : null;
  /*
    The band above the conversation: up to four notes, spaced by one Stack.
    Left out entirely when none of them shows, so no empty band sits under the
    header.

    TASK-806 — the skipped-connectors note never blocks the composer and reads
    the same list the Connectors settings section draws (see
    `skippedConnectors` above).
  */
  const top =
    skippedConnectors !== null || turnError !== null || switchError !== null || stale ? (
      <Stack gap="sm">
        <SkippedConnectorsNotice
          skipped={skippedConnectors}
          onOpenConnectors={canManage ? () => openSettings('connectors') : undefined}
        />
        {turnError !== null && (
          /*
            One sentence about one event, then the way out — and no
            second line under it.

            This used to concatenate our prose with whatever string the
            transport handed back — "That reply did not finish. We lost
            the connection before the reply finished. Send it again to
            pick up where we left off. Send it again when you are ready."
            — three sentences saying one thing twice, with a raw
            `(500)` landing mid-paragraph. Worse, "send it again" meant
            RETYPE: the composer clears its draft on send. We still hold
            the text in `sent`, so the honest control is a button that
            re-fires it.

            The transport's sentence stays, on its own line, because
            every producer of it is authored copy and one of them
            (`ERROR_LABELS` + the TASK-160 `detail`) carries the only
            actionable specifics the reader gets. What this card took off
            the screen is the raw REASON CODE that used to arrive with it
            — `workspace-api.ts` maps that to a label now — and the
            request path and status on the other two alerts.
          */
          <Notice tone={readNoticeTone(turnError.kind)} onDismiss={() => setTurnError(null)}>
            <Stack gap="sm" align="start">
              <Text wrap="words">
                {/*
                  WHICH SENTENCE, in order of how specific it is:
                  a refusal the server worded itself; then a failed
                  STOP (its copy is about stopping, and must outrank
                  the kickoff's, or a Stop pressed during the greeting
                  would say "your agent's hello didn't come through");
                  then the kickoff's own copy; then the turn's.
                */}
                {turnError.refusal ??
                  (turnError.source === 'stop'
                    ? STOP_COPY[turnError.kind]
                    : sent?.hidden === true && turnError.kind === 'failed'
                      ? KICKOFF_FAILED_COPY
                      : TURN_COPY[turnError.kind])}
              </Text>
              {/*
                UNTRUSTED PLAIN TEXT, deliberately rendered as a text
                node and never as markup — the contract in
                `server/types.ts` says the host bounds and sanitizes
                this, and React escapes it here regardless. It may
                carry a newline (`label\ndetail`), hence
                `wrap="lines"`.
              */}
              {turnError.sentence !== null && (
                <Text role="meta" wrap="lines">
                  {/* Someone who can't open Connectors is told who can. */}
                  {canManage ? turnError.sentence : askOwnerInstead(turnError.sentence)}
                </Text>
              )}
              <Inline gap="sm">
                {/*
                  RESEND ONLY WHEN RESENDING CAN WORK. On `gone` the
                  conversation we aimed at is not there and on `expired`
                  the session is not, so both would re-fire straight
                  into the same status — the dead-button offer TASK-276
                  spent a card removing. Dismiss survives on every
                  branch: the strip sits over a live conversation the
                  reader may want to carry on reading.
                */}
                {sent !== null &&
                  sent.hidden !== true &&
                  turnError.kind === 'failed' &&
                  turnError.source === 'turn' &&
                  turnError.readOnly !== true && (
                  <Button
                    intent="primary"
                    size="sm"
                    /*
                      THE FILE GOES BACK WITH THE WORDS when
                      `sent.resendable` (see its declaration): after a
                      failed POST, or a refusal before the message was
                      saved. After a failed stream the file already
                      reached a saved message, so only the text goes
                      back and the file is not attached twice.
                    */
                    onClick={() => void resend(detail.conversationId, sent)}
                    busy={asking}
                    disabled={streaming || aimedElsewhere}
                  >
                    Resend
                  </Button>
                )}
                {/*
                  TASK-796 — the sentence says "Open Connectors", so
                  the strip opens its settings section, where the
                  connector's row carries Sign in / Reconnect. The strip stays up, so
                  Resend is still here after they come back signed in.
                */}
                {canManage &&
                  turnError.opensConnectors === true &&
                  turnError.source === 'turn' && (
                  <Button
                    intent="secondary"
                    size="sm"
                    onClick={() => openSettings('connectors')}
                  >
                    Open Connectors
                  </Button>
                )}
              </Inline>
            </Stack>
          </Notice>
        )}
        {switchError !== null && (
          <Notice
            tone={readNoticeTone(switchError.outcome)}
            onDismiss={() => setSwitchError(null)}
            {...(switchError.outcome === 'failed'
              ? /* Nothing brings a deleted chat back, and a signed-out retry cannot work. */
                { action: { label: 'Try again', onClick: () => void switchTo(switchError.conversationId) } }
              : {})}
          >
            {SWITCH_COPY[switchError.outcome]}
          </Notice>
        )}
        {stale && turnError?.refusal !== NOT_RESENT_COPY && (
          // Quiet: everything on screen still works, and the next reply or change reads it again too. A retry that works
          // takes the button away, so the keyboard goes to the chat's title, where the refreshed chat starts.
          <Notice
            tone="info"
            action={{
              label: 'Try again',
              onClick: () => {
                focusAfterRemoval(() => chatTitleRef.current);
                void load();
              },
            }}
          >
            {STALE_COPY}
          </Notice>
        )}
      </Stack>
    ) : null;
  return (
    <MemoryFixesContext.Provider value={learnedFixes}>
      <ReadChangeContext.Provider value={readChange}>
        {settingsPage}
        {/*
          Keep the composer mounted: it owns draft files and pending uploads.
          `KeptMountedPage` is a bounded column, so a long code line or a wide
          table in the thread can't make it wider than main and push the
          header's toggles and the composer's right edge off a phone screen.
        */}
        <CustomSection reason="The conversation stays mounted, hidden, under the settings page so a half-typed message, an upload and a streaming reply survive, and no package part keeps a whole page mounted but hidden under another page.">
          <KeptMountedPage hidden={settingsPage !== null}>
            {/*
              The panel is the page's aside: on desktop a column beside the whole
              frame, below `lg` a sheet aside over it (named "<label> panel", no
              landmark). An open artifact draws its own close control, so the
              sheet's Close is left out then.
            */}
            <WorkspacePage
              title={agent.name}
              titleRef={chatTitleRef}
              density="compact"
              body="fill"
              actions={panelToggles}
              top={top}
              aside={panelAside}
            >
              <Heading visuallyHidden>Conversation</Heading>
              <AgentConversation
                onOpenArtifact={(id) => { setOpenArtifactId(id); setArtifactOpens((n) => n + 1); setOpenPanel('artifacts'); }}
                agent={agent}
                thread={liveThread}
                /*
                  TASK-1017 — chips recheck their files once per successful
                  DURABLE read (`threadReads`), and once per turn that failed
                  (`failedTurns`, TASK-1019), not as `liveThread`'s live
                  frames come and go while a turn streams.
                */
                fileRecheckKey={threadReads + failedTurns}
                /*
                  Whose conversation the thread on screen belongs to, so a
                  person's own attachments can be downloaded from it
                  (TASK-424). Read from the SAME detail the thread came from,
                  because a file path scoped to one conversation
                  answers 404 under another, and handing the wrong id here
                  would turn a working thumbnail into a broken image.
                */
                conversationId={detail.conversationId}
                decisions={decisions}
                readOnly={inSlack}
                {...(inSlack ? { readOnlyNote: CONVERSATION_IN_SLACK, onNewChat: startNewChat } : {})}
                {...(detail.memory?.factsVisibility === 'team'
                  ? { composerNote: memorySharedWith(agent.name) }
                  : {})}
                busy={streaming || sending}
                streaming={streaming && turnHere}
                sendHeld={aimedElsewhere}
                {...(streaming ? { onStop: () => void stop() } : {})}
                stopping={stopping}
                settling={rereading}
                /* The failure strip above renders on exactly this (TASK-695). */
                failureStripShown={turnError !== null}
                onSend={(text, files = [], skills = []) => send(detail.conversationId, { text, files, skills })}
                leftOut={leftOut}
                typeHere={typeHere}
                onApprove={onApprove}
                onDismiss={onDismiss}
                onUndo={onUndo}
                {...(busyIds !== undefined ? { busyIds } : {})}
                {...(notices !== undefined ? { notices } : {})}
                approvalRead={approvalRead}
                onRetryApprovals={retryApprovals}
                grants={threadGrants}
                onGrantResolved={onGrantResolved}
                onGranted={onGranted}
                /*
                  WHICH conversation that `thread` is (TASK-418). This panel
                  swaps it under a component that is mounted once and un-keyed,
                  so without this the scroller keeps the previous conversation's
                  pixel offset and a chat opens at an arbitrary point. An agent
                  switch remounts the panel anyway; the agent id in the key is
                  a second guard.
                */
                conversationKey={`${agent.id}:${detail.conversationId ?? ''}`}
              />
            </WorkspacePage>
            <LearnedAnnouncer announcement={learned.announcement} />
            <Announcer sequence={arrival?.count}>{arrival?.says ?? ''}</Announcer>
          </KeptMountedPage>
        </CustomSection>
      </ReadChangeContext.Provider>
    </MemoryFixesContext.Provider>
  );
}
