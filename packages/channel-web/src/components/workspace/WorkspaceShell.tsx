/**
 * The agent workspace — the shell. The only UI; there is no chat surface to
 * fall back to.
 *
 * Mounted at `/workspace/*` — and at `/`, which the shell rewrites to
 * `/workspace` on mount — on the real host: `App.tsx` supplies the signed-in
 * user, `/api/workspace/*` supplies the board, and sending a message goes to
 * the shipped chat wire.
 *
 * Views are addressable: `/workspace`, `/workspace/tasks`,
 * `/workspace/tasks/<agentId>/<routineId>`,
 * `/workspace/tasks/<agentId>/<routineId>/checkins/<conversationId>`,
 * `/workspace/activity`, and
 * `/workspace/agents/<id>[/<tab>]`. The grammar lives in `@/lib/workspace-route`;
 * this file owns the history calls. No server route backs those paths and none
 * is needed — `@ax/static-files` serves the SPA on any unclaimed path.
 *
 * The demo strip that used to sit along the top — three canned scenarios and a
 * global stop — went with the mock backend it drove. So did the "New agent"
 * view. What is left renders what the host actually reports, and shows an
 * honest empty state everywhere the host has nothing yet. A surface with three
 * convincing fake panels is worse than one with three honest empty ones,
 * because only the second tells you what still has to be built.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppShell, RadioGroup } from '@project-ax/ui';
import { useIsCompact } from '@/lib/use-compact';
import { focusFirstWhenReady, NAV_TRIGGER_ATTR } from '@/lib/focus-when-ready';
import { currentPath, pushPath, replacePath, subscribePath } from '@/lib/app-history';
import { leaveThen } from '@/lib/leave-guard';
import { parseSettingsRoute } from '@/lib/settings-route';
import {
  workspaceApi,
  WorkspaceApiError,
} from '@/lib/workspace-api';
import { useDecisionQueue } from '@/lib/workspace-decisions';
import { tasksForToday, useTasks } from '@/lib/workspace-tasks';
import { useSelfChanges } from '@/lib/workspace-self-changes';
import { refreshSkillOffers, useSkillOfferReads, useSkillOffers } from '@/lib/skill-offers';
import { refreshShareRequests, useShareRefusals, useShareRequests, useSharingReads } from '@/lib/skill-sharing';
import { waitingOnYou } from '@/lib/today-queue';
import { useIsAdmin } from '@/lib/user-context';
import { continuationActions } from '@/lib/continuation-actions';
import { grantResumeFor, resumeParkedTurn, type GrantResume } from '@/lib/workspace-resume';
import { sendableFiles, type SendableAttachment } from '@/lib/workspace-attachments';
import type { PickedSkill } from '@/lib/skill-picks';
import { chatPlace, getDraft, pickSkill, setDraft, type Written } from '@/lib/workspace-draft-store';
import {
  useWorkspaceGrants,
  workspaceGrantActions,
  type WorkspaceGrant,
} from '@/lib/workspace-grant-store';
import {
  threadGrants,
  useDocumentVisible,
} from '@/lib/workspace-grant-presence';
import { WorkspaceProvider, useWorkspace } from '@/lib/workspace-context';
import { hydrateTheme } from '@/lib/theme';
import { KICKOFF_TEXT } from '@/lib/bootstrap-kickoff';
import { logRequestFailure } from '@/lib/http';
import { toast } from '@project-ax/ui';
import { grantResumedTitle } from '@/lib/grant-copy';
import { chatsFromDetail, type SidebarChatCommand, type SidebarChatList } from '@/lib/sidebar-chats';
import {
  DEFAULT_SETTINGS_SECTION,
  parseWorkspaceRoute,
  routeAgentId,
  workspaceRoutePath,
  type WorkspaceRoute,
} from '@/lib/workspace-route';
import { SkillOfferPage } from '../skills/SkillOfferPage';
import { SkillPage } from '../skills/SkillPage';
import { SkillsPage } from '../skills/SkillsPage';
import { TaskCheckinPage } from './TaskCheckinPage';
import { TaskEditorPage } from './TaskEditorPage';
import { TaskPage } from './TaskPage';
import { TasksPage } from './TasksPage';
import { AgentView } from './AgentView';
import { HomeComposer } from './HomeComposer';
import { TodayView } from './TodayView';
import { WorkspaceSidebar } from './WorkspaceSidebar';
import type { AdminTabId } from '../admin/AdminSidebar';
import { BootScreen } from '../BootScreen';
import { WorkspaceLoadError } from './WorkspaceLoadError';

/** "Friday, August 21" — the date the queue is describing. */
function today(): string {
  return new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
}

const TEACH_TEXT = 'I want to teach you a skill.';

/**
 * Give the address its one spelling. REPLACE, never push: a push here would
 * insert a phantom entry between the visitor and wherever they came from, so
 * their first Back would land on us again. Search and hash are carried over —
 * they are not ours to drop, and a link with a `?ref=` on it is the ordinary
 * case.
 */
function canonicalizeAddress(): void {
  const { pathname, search, hash } = window.location;
  const canonical = workspaceRoutePath(parseWorkspaceRoute(pathname));
  if (pathname !== canonical) window.history.replaceState(null, '', canonical + search + hash);
}

/** A filter option's label: "Needs you 2", never "Needs you 0". */
function countLabel(label: string, count: number): string {
  return count > 0 ? `${label} ${count}` : label;
}

export interface WorkspaceShellProps {
  /**
   * Opens Settings. Threaded down to the `UserMenu` in the sidebar, which is
   * where the entry lives — see the note in `App.tsx`. Optional so the shell
   * still renders in tests that do not care, but the app always passes it: a
   * `UserMenu` without it shows a Settings item that does nothing.
   *
   * `tab` opens it on one tab — the rail's paused-memory "Fix this" opens AI
   * model keys (TASK-627). The menu passes none and gets the default.
   */
  onOpenAdminSettings?: ((tab?: AdminTabId) => void) | undefined;
  /**
   * Opens the create-an-agent flow. Threaded to `WorkspaceSidebar`'s
   * "New agent…" row, same shape and same reason as `onOpenAdminSettings`:
   * optional so tests that don't care can omit it, but the app always passes
   * it, because a row that renders and does nothing is worse than no row.
   */
  onCreateAgent?: (() => void) | undefined;
  /**
   * The id of a just-bootstrapped agent still waiting for its kickoff — set
   * by `App.tsx` when `FirstRunAutoCreate`'s `onDone` fires on this surface.
   * See the effect below for how the workspace sends it.
   */
  kickoffAgentId?: string | null | undefined;
  /** Fired once the kickoff for `kickoffAgentId` has been sent (or failed). */
  onKickoffConsumed?: (() => void) | undefined;
  /**
   * Fired once the kickoff's send has SETTLED and the route has moved to the
   * agent — on success and on the failure path, which navigates too
   * (TASK-547). `App.tsx` re-arms a finished create's focus restore here: a
   * send slower than `RESTORE_WINDOW_MS` used to outlast the restore that
   * started at the dialog's close, before anything keyed by the new agent
   * could be on screen.
   */
  onKickoffRouted?: ((agentId: string) => void) | undefined;
}

export function WorkspaceShell({
  onOpenAdminSettings,
  onCreateAgent,
  kickoffAgentId,
  onKickoffConsumed,
  onKickoffRouted,
}: WorkspaceShellProps = {}) {
  return (
    <WorkspaceProvider>
      <Inner
        onOpenAdminSettings={onOpenAdminSettings}
        onCreateAgent={onCreateAgent}
        kickoffAgentId={kickoffAgentId}
        onKickoffConsumed={onKickoffConsumed}
        onKickoffRouted={onKickoffRouted}
      />
    </WorkspaceProvider>
  );
}

function Inner({
  onOpenAdminSettings,
  onCreateAgent,
  kickoffAgentId,
  onKickoffConsumed,
  onKickoffRouted,
}: WorkspaceShellProps) {
  const { board, error, loading, refresh } = useWorkspace();
  /**
   * The open view, and the URL, kept as one thing.
   *
   * This used to be plain component state seeded at Today, which meant every
   * reload was a context loss, nothing in the workspace could be linked or
   * shared, and Back jumped straight out of the workspace instead of
   * unwinding it. Acceptable while this was a preview at a URL you had to
   * know; TASK-324 made it the landing surface.
   *
   * Hand-rolled rather than a router dependency: three views and one tab
   * axis, all inside one component, is not a routing table. `useState`'s
   * initializer reads the URL once — `parseWorkspaceRoute` never throws, so a
   * mangled link degrades to Today instead of blanking the shell.
   */
  const [route, setRouteState] = useState<WorkspaceRoute>(() =>
    parseWorkspaceRoute(window.location.pathname),
  );
  /**
   * Where the person is right now, for an answer that lands after they may
   * have moved on (Duplicate's, TASK-953). Written beside every route change,
   * not after the commit, so an answer can't read the route they just left.
   */
  const routeNow = useRef(route);
  const setRoute = useCallback((next: WorkspaceRoute) => {
    routeNow.current = next;
    setRouteState(next);
  }, []);

  /**
   * Move, and leave an address behind. Pushes only when the URL would
   * actually change, so re-selecting the view already on screen doesn't stack
   * a history entry the reader then has to press Back through twice.
   *
   * `replace` swaps the current entry instead of adding one, for a move that
   * is a redirect rather than a choice (TASK-1247: an address the reader may
   * not open), so Back doesn't return to the address that bounced them.
   *
   * Every move asks first while a page has unsaved edits (`leaveThen`, the
   * leave guard). `force` skips that, for the exit a page makes after its own
   * save landed.
   */
  const navigate = useCallback(
    (next: WorkspaceRoute, opts?: { replace?: boolean; force?: boolean }) => {
      const go = () => {
        setRoute(next);
        const path = workspaceRoutePath(next);
        if (path !== currentPath()) {
          if (opts?.replace === true) replacePath(path);
          else pushPath(path);
        }
      };
      if (opts?.force === true) go();
      else leaveThen(go);
    },
    [setRoute],
  );

  /**
   * The task Duplicate just made, by TaskPage's own key (TASK-953): its page
   * says once that it is a paused copy. Memory only, never the URL, so a
   * reload, a shared link and Back and Forward never repeat the line. Cleared
   * as soon as the route is anywhere but that task, so a later visit shows
   * nothing either.
   */
  const [freshCopy, setFreshCopy] = useState<string | null>(null);
  useEffect(() => {
    if (freshCopy === null) return;
    const here =
      route.kind === 'task' ? JSON.stringify([route.agentId, route.routineId]) : null;
    if (here !== freshCopy) setFreshCopy(null);
  }, [route, freshCopy]);

  /**
   * The task a Tasks row's Reply just opened, by the same key: its page puts
   * the cursor in its reply box once. Memory only and cleared the same way, so
   * a reload, Back and Forward or the row's own link never take focus.
   */
  const [replyTo, setReplyTo] = useState<string | null>(null);
  useEffect(() => {
    if (replyTo === null) return;
    const here =
      route.kind === 'task' ? JSON.stringify([route.agentId, route.routineId]) : null;
    if (here !== replyTo) setReplyTo(null);
  }, [route, replyTo]);

  /**
   * Back / forward. The URL is the source of truth on the way in, exactly as
   * it is at mount.
   *
   * Every entry this can see is one we pushed, so it is always a workspace
   * path: `popstate` fires only for SAME-DOCUMENT entries, and every other
   * surface in the app (`/chat`, `/admin`, `/setup`) is reached by a full
   * document load. Backing out of the workspace entirely is therefore a real
   * navigation and never arrives here.
   *
   * `app-history` tells this about every move — its own pushes included, and
   * a Back only once the leave guard let it through — so it changes the route
   * only when the address names a different one.
   *
   * A Settings path (S6b-3a) is not ours: `App.tsx` is about to swap this shell
   * out for Settings, or to replace an old skill address with the Skills page's.
   */
  useEffect(
    () =>
      subscribePath((path) => {
        if (parseSettingsRoute(path) !== null) return;
        const next = parseWorkspaceRoute(path);
        if (workspaceRoutePath(next) !== workspaceRoutePath(routeNow.current)) setRoute(next);
        // Back to an entry an older version of us wrote: an agent's Skills section is the Skills page now.
        canonicalizeAddress();
      }),
    [setRoute],
  );

  /**
   * Canonicalize whatever we were opened with.
   *
   * `/` is a real entry point — App renders the workspace there when the
   * flag is on — and so are the non-canonical spellings of a view
   * (`/workspace/agents/x/chat`, a trailing slash, an unknown tab). Left
   * alone, the same view would have several addresses and "copy the URL"
   * would be a coin flip.
   */
  useEffect(canonicalizeAddress, []);

  /*
    The tasks read (TASK-933), the one Today, the sidebar badge and the Tasks
    page share. It reads at mount (the badge is on screen on every route), again
    when the route CHANGES to Today or Tasks, so a returning person never meets
    a stale list, after a reply sent from Today, and when a Duplicate answer
    lands after the person left the source task (TASK-953), and when an approved
    routine change goes through, wherever it was approved (TASK-939: the
    queue's `onRoutineChangeSucceeded`; an unattended create, edit or delete
    goes through inside the approval, a run-now about ten seconds later). It
    doesn't poll, and the task page's other buttons don't re-read it (Back or
    Today does). Entering a
    route and Try again join a read already in flight (`retry`), except coming
    after a visit to a page that writes task rows (a task or check-in page, an
    agent's page, whose chat can approve or make routine changes, or an agent's
    settings, where routines are edited), including the page the app opened
    on: a reply, Pause, Resume or edit there may postdate the read in flight,
    so the next entry into Today or Tasks starts a fresh one (`reload`),
    however many other pages came between. A landed task-page Mark done,
    Not yet, Reopen or reply also announces a fresh read at once, as a reply
    from Today does. The fresh answer wins whichever lands last. This is still best-effort: other
    changes aren't announced to it, among them an agent's own routine change
    under Always Allow, the report a check-in writes later, a missed check-in
    or an auto-pause the scheduler records, and anything done in another tab,
    on another device or by another member. Entering Today or Tasks, and Try
    again, are the way to those.
  */
  const taskRead = useTasks();
  // What the person's agents changed about themselves, read on each Today entry
  // (TASK-990). An FYI under the queue: it feeds neither `pending` nor `waitingOnYou`.
  const selfChanges = useSelfChanges(route.kind === 'today');
  // What Today and the badge read from it (not `today`: that's the date helper above).
  const tasksOnToday = tasksForToday(taskRead.state);
  const retryTaskRead = taskRead.retry;
  const reloadTaskRead = taskRead.reload;
  const previousRouteKind = useRef<WorkspaceRoute['kind'] | null>(null);
  // A page that can write task rows has been on screen since the last Today/Tasks entry.
  const sawTaskWrites = useRef(false);
  const routeKind = route.kind;
  useEffect(() => {
    const before = previousRouteKind.current;
    previousRouteKind.current = routeKind;
    if (
      routeKind === 'task' ||
      routeKind === 'task-checkin' ||
      routeKind === 'task-new' ||
      routeKind === 'task-edit' ||
      routeKind === 'agent' ||
      routeKind === 'agent-settings'
    ) {
      sawTaskWrites.current = true;
    }
    // `before === null` is the mount, which `useTasks` has just read for.
    if (
      before !== null &&
      before !== routeKind &&
      (routeKind === 'today' || routeKind === 'tasks')
    ) {
      if (sawTaskWrites.current) {
        sawTaskWrites.current = false;
        reloadTaskRead();
      } else retryTaskRead();
    }
  }, [routeKind, retryTaskRead, reloadTaskRead]);
  /**
   * The queue, fetched once here and read by three places: Today's rows, the
   * sidebar's pending badge, and the in-thread approval card on an agent's
   * tab. One collection, one fetch, one array — the card in the thread and the
   * row in Today are literally the same object, so resolving one resolves both
   * without a second read and without two copies drifting apart on screen.
   *
   * An approval that woke a warm agent answers a `streamReqId` for the
   * continuation turn. `continueApprovedTurn` is the one rule chat and this
   * surface share for it (TASK-542): it attaches only when the decision
   * belongs to the conversation the mounted `AgentView` has open at settle
   * time, and is a quiet no-op on Today, where no thread is mounted.
   *
   * TASK-574 — the attach waits for the undo window to close (the host holds
   * the continuation until then), and an accepted Undo drops it through
   * `cancelApprovedTurn`: nothing will ever run on that id.
   *
   * When an approved routine change goes through, the queue says so
   * (`onRoutineChangeSucceeded`) and the tasks list is read again (TASK-939).
   */
  const [conversationScope, setConversationScope] = useState<{agentId:string;conversationId:string} | null>(null);
  /** The same, for an answer that lands later (`resumeAfterGrant`). */
  const chatOnScreen = useRef(conversationScope);
  chatOnScreen.current = conversationScope;
  const activeScope = route.kind === 'task-checkin' ? {agentId:route.agentId,conversationId:route.conversationId}
    : route.kind === 'agent' && route.tab === 'chat' && conversationScope?.agentId === route.id ? conversationScope : null;
  const queue = useDecisionQueue({
    conversationScope: activeScope,
    onDecisionApproved: continuationActions.continueApprovedTurn,
    onDecisionUndone: continuationActions.cancelApprovedTurn,
    onRoutineChangeSucceeded: taskRead.reload,
  });
  /*
    Open capability grants (TASK-350). A store with TWO producers that meet in
    one place — `raise()` — so a grant is one row however it arrives:

      - the turn stream (`AgentView` → `onPermissionRequest`), for a grant
        raised while a turn is live; and
      - the mount fetch below (`GET /api/workspace/grants`, TASK-373), for one
        raised while the workspace was closed — the buffer holds pending cards
        past the turn, and this read-back is what makes them answerable.

    `raise()` replaces in place on the subject key, so a grant that is BOTH
    fetched and streamed stays one row, last writer wins. (Today the two
    payloads are the same buffered card, so they cannot disagree; nothing here
    needs a deeper merge rule than that.) A second, hydrate-flavoured entry
    point is exactly how two rows for one grant would happen.
  */
  const grants = useWorkspaceGrants();
  /*
    PRESENCE ROUTES A GRANT (TASK-351). Every open grant stays in the Today
    queue; the ones raised by the agent whose chat tab is open, while this tab
    is visible, are ALSO handed to that thread, where chat used to put them.

    Decided here because this is the one component that holds the route — and
    the route is half the rule. A thread that read the URL for itself would be
    a second reader of it, free to disagree with this state the moment the two
    drift.

    Evaluated on every render, and `useDocumentVisible` re-renders on
    `visibilitychange`, so presence is continuous rather than sampled when the
    grant arrived: walking away takes the card out of the thread and coming
    back puts it there again. The queue never lets go of it either way, which
    is what stops a grant being orphaned in a thread nobody is reading.

    `threadGrants` FILTERS this array — the rows are the same objects Today
    renders, so there is one grant with one identity and `resolve` on either
    site drops it from both.
  */
  const visible = useDocumentVisible();
  // The skills agents offered this person: read here, drawn by the chat, Today and an offer's own page.
  const skillOffers = useSkillOffers();
  const skillReads = { place: activeScope?.conversationId ?? route.kind, inChat: activeScope !== null, visible };
  useSkillOfferReads(skillReads);
  // What people ask to share, for an admin to answer on Today. Nobody else's page asks for it, or knows of it.
  const isAdmin = useIsAdmin();
  const shareRequests = useShareRequests();
  const shareRefusals = useShareRefusals();
  useSharingReads({ ...skillReads, isAdmin, onToday: route.kind === 'today' });
  const refreshSkillQuestions = () => Promise.all([refreshSkillOffers(), isAdmin ? refreshShareRequests() : undefined]);
  const grantsInThread = threadGrants(grants.grants, { route, visible });
  /**
   * How the mount read-back went. `null` = read fine (or not attempted);
   * `'failed'` = a blip, retryable; `'expired'` = 401, the session ran out and
   * no retry can work — offered sign-in instead, the same split the queue
   * read makes. A failed read can NEVER be allowed to render as an empty
   * day: Today's headline takes `grantsError` and refuses the empty sentence.
   */
  const [grantsError, setGrantsError] = useState<
    'expired' | 'failed' | null
  >(null);

  /**
   * TASK-373 — read back what is waiting, once, at mount. Together with the
   * live stream this covers the gap between them: a grant raised by an agent
   * working unattended lands in the buffer, survives the turn ending and the
   * page reloading, and is here when Today opens.
   *
   * A failed read is SURFACED, not swallowed: it sets `grantsError`, which
   * Today renders as its own alert (with a real retry on the blip branch).
   * The stream remains the live path for anything raised on an open turn, so
   * the store keeps whatever rows it already has — the failure only means the
   * read-back contributed nothing, never that the day was empty.
   *
   * Unmount cancels the apply rather than racing the store (the store is
   * module-level and outlives this component).
   *
   * KNOWN RACE, accepted deliberately: a response that lands AFTER the person
   * answered the same subject locally would re-raise an answered grant — a
   * ghost row whose POST re-asks a settled question. The window is one fetch
   * round-trip at mount, which is orders of magnitude shorter than the time
   * it takes to see a row and act on it, and the same race already exists on
   * the stream path (a replayed frame in flight while a person answers —
   * TASK-350). If it is ever observed, the fix belongs in the store (resolve
   * remembers when, raise declines re-raising a key settled after a stated
   * instant), not here.
   */
  const fetchGrants = useCallback((): (() => void) => {
    let cancelled = false;
    workspaceApi
      .grants()
      .then((page) => {
        if (cancelled) return;
        setGrantsError(null);
        for (const g of page.grants) {
          // `agentId` rides on the wire already (TASK-373 recorded it with the
          // card); TASK-351 is the reader. It is what lets a grant that was
          // waiting while the workspace was closed land in the right thread
          // when the person opens that agent, not only in the queue.
          workspaceGrantActions.raise(g.request, {
            conversationId: g.conversationId,
            agentId: g.agentId,
          });
        }
      })
      .catch((e) => {
        if (cancelled) return;
        console.warn('[workspace] pending grants could not be read', e);
        setGrantsError(
          e instanceof WorkspaceApiError && e.status === 401
            ? 'expired'
            : 'failed',
        );
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => fetchGrants(), [fetchGrants]);

  const [filter, setFilter] = useState<'needs' | 'working'>('needs');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  /*
    BELOW `md` THE SHELL IS ONE COLUMN (TASK-404). The rail is 236px that does
    not shrink, which on a 390px phone is most of the viewport — and `main` is
    `overflow-hidden` under an `h-screen` root, so whatever it pushed off the
    right edge was not merely awkward, it was unreachable. Below the breakpoint
    the rail is not rendered at all and the same nav lives in `AppShell`'s modal
    drawer instead.

    A branch in JS rather than a `md:` class because these are two trees, not
    one tree with two stylesheets: rendering both would put a second copy of
    every nav button — and of the `UserMenu` — in the accessibility tree and in
    the tab order. `AppShell` takes the answer as `compact` and renders exactly
    one. See `lib/use-compact.ts`, which reads `false` wherever `matchMedia` is
    absent, so jsdom keeps rendering the desktop tree.
  */
  const compact = useIsCompact();
  const [navOpen, setNavOpen] = useState(false);
  /*
    A pick in the compact drawer closes it, and Radix hands focus back to the
    trigger that opened it — from a timeout. Picking a chat on Today unmounts
    that trigger (Today goes, the agent's view comes), and the agent's view
    draws its own trigger only once its read lands. Radix finds nothing, focus
    falls to <body>, and nothing moves it. So after a pick we wait for a
    trigger to exist and put focus there. Only a drawer pick arms this: on
    desktop `navOpen` never turns true, and Search keeps the drawer open.
  */
  const pickedFromDrawer = useRef(false);
  useEffect(() => {
    if (navOpen || !pickedFromDrawer.current) return;
    pickedFromDrawer.current = false;
    return focusFirstWhenReady([`[${NAV_TRIGGER_ATTR}]`]);
  }, [navOpen]);
  const [version, setVersion] = useState(0);
  /**
   * A turn the home composer started. `AgentView` picks it up on mount and
   * streams the reply, so the message the user typed on Today does not vanish
   * on the way to the agent's tab.
   */
  const [pendingReply, setPendingReply] = useState<{
    agentId: string;
    reqId: string;
    text: string;
    /**
     * The files that went with it (TASK-424). The home composer clears its own
     * chips the moment the POST resolves, so between here and the agent view's
     * first re-read this is the only record that the person attached anything
     * — and without it their message lands in their transcript looking like
     * text they never illustrated. Empty on the kickoff and grant-resume paths,
     * neither of which can carry a file.
     */
    attachments: readonly SendableAttachment[];
    /**
     * The conversation the send created. Carried rather than re-derived: the
     * agent view streams this turn BEFORE its own read resolves, so without
     * this it has no conversation to attribute the turn to — and a capability
     * grant raised on it would arrive unanswerable (TASK-350 review).
     */
    conversationId: string;
    /**
     * TASK-689 — the person did not type this: it is the kickoff that wakes a
     * just-created agent. `AgentView` streams its reply but draws no bubble for
     * it. Absent for every message a person actually wrote.
     */
    hidden?: boolean;
    /** What they wrote. Not there when they wrote nothing (`hidden`). */
    written?: Written;
    /** Skills that were picked for it and were gone when it was sent, by name. */
    leftOut?: readonly string[];
  } | null>(null);

  useEffect(() => {
    hydrateTheme();
  }, []);

  const bump = () => setVersion((v) => v + 1);

  /*
    THE SIDEBAR'S AGENT. The open one on an agent route; off it (Today, Tasks)
    the last one opened, so stepping out to Today does not reset what the
    switcher and its chat list are about. Falls back to the first agent, and
    forgets an agent that has since been deleted.
  */
  const routeAgent = routeAgentId(route);
  const [lastAgentId, setLastAgentId] = useState<string | null>(routeAgent);
  useEffect(() => {
    if (routeAgent !== null) setLastAgentId(routeAgent);
  }, [routeAgent]);
  const selectedAgentId =
    [routeAgent, lastAgentId].find(
      (id) => id !== null && (board?.agents ?? []).some((a) => a.id === id),
    ) ??
    board?.agents[0]?.id ??
    null;

  /*
    THE SIDEBAR'S CHATS — two producers, one shape (see `lib/sidebar-chats.ts`).
    `liveChats` is what a mounted `AgentView` publishes; with none mounted
    (or one for another agent, mid-switch) the shell reads the selected
    agent's list itself.
  */
  const [liveChats, setLiveChats] = useState<SidebarChatList | null>(null);
  const [readChats, setReadChats] = useState<SidebarChatList | null>(null);
  const [chatsError, setChatsError] = useState(false);
  const liveForSelected =
    liveChats !== null && liveChats.agentId === selectedAgentId ? liveChats : null;
  /*
    On the agent's own route the mounted view is about to publish from the
    read it is already making; a second read here would only race it.
  */
  const needsOwnRead =
    selectedAgentId !== null && routeAgent !== selectedAgentId && liveForSelected === null;
  useEffect(() => {
    if (!needsOwnRead || selectedAgentId === null) return;
    let cancelled = false;
    setChatsError(false);
    void (async () => {
      try {
        const d = await workspaceApi.agent(selectedAgentId);
        if (cancelled) return;
        setReadChats({
          agentId: selectedAgentId,
          chats: chatsFromDetail(d),
          openId: null,
        });
      } catch (e) {
        if (cancelled) return;
        logRequestFailure(e, 'workspace-sidebar-chats');
        setChatsError(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [needsOwnRead, selectedAgentId, version]);
  const sidebarChats =
    liveForSelected ??
    (readChats !== null && readChats.agentId === selectedAgentId ? readChats : null);

  /*
    Chat switches go to `AgentView` as a request, mounted or not: from Today
    the view does not exist yet, so the request waits for it the same way
    `pendingReply` does.
  */
  const [chatCommand, setChatCommand] = useState<SidebarChatCommand | null>(null);
  const commandNonce = useRef(0);
  const sendChatCommand = (
    command:
      | { kind: 'open'; agentId: string; conversationId: string | null }
      | { kind: 'new'; agentId: string; focus?: true },
  ) => {
    // The command is set only once leaving is settled: a Cancel on the
    // unsaved-changes question must not leave it waiting for the agent's next visit.
    leaveThen(() => {
      commandNonce.current += 1;
      setChatCommand({ ...command, nonce: commandNonce.current });
      // Off the agent's chat (Today, Tasks, its settings page) — go there.
      const now = routeNow.current;
      if (now.kind !== 'agent' || now.id !== command.agentId)
        navigate({ kind: 'agent', id: command.agentId, tab: 'chat' }, { force: true });
    });
  };
  const onOpenChat = (conversationId: string | null) => {
    if (selectedAgentId === null) return;
    sendChatCommand({ kind: 'open', agentId: selectedAgentId, conversationId });
  };
  /*
    An empty chat to type into. Nothing is created until the first message is
    sent (the message route creates the chat then, named after that message),
    so the list never fills with chats nobody wrote in.
  */
  const onNewChat = () => {
    if (selectedAgentId === null) return;
    sendChatCommand({ kind: 'new', agentId: selectedAgentId });
  };
  /*
    Teach a skill: a new chat with these words typed and not sent. A message
    already begun in a new chat stays, after them.
  */
  const teachSkill = (agentId: string) => {
    const begun = getDraft(agentId, null);
    if (!begun.startsWith(TEACH_TEXT)) setDraft(agentId, null, begun === '' ? TEACH_TEXT : `${TEACH_TEXT}\n\n${begun}`);
    sendChatCommand({ kind: 'new', agentId, focus: true });
  };
  /** Use a skill: a new chat with it picked. What is begun there stays, words, files and other skills. */
  const startWithSkill = (agentId: string, skill: PickedSkill) => {
    pickSkill(chatPlace(agentId, null), skill);
    sendChatCommand({ kind: 'new', agentId, focus: true });
  };
  /*
    Generic "Agent settings" from the sidebar opens the phone section list,
    like the old rail button did. Cleared once the settings page is left, so a
    later deep link (Connectors from a failure card) still drills straight in.
  */
  const [settingsFromMenu, setSettingsFromMenu] = useState(false);
  const onSettingsRoute = route.kind === 'agent-settings';
  useEffect(() => {
    if (!onSettingsRoute) setSettingsFromMenu(false);
  }, [onSettingsRoute]);
  const onChatCommandConsumed = useCallback((nonce: number) => {
    setChatCommand((c) => (c !== null && c.nonce === nonce ? null : c));
  }, []);

  /**
   * One turn-start on this surface, two callers: the home composer (a person
   * picking or being routed to an agent) and the kickoff effect below (a
   * freshly-bootstrapped agent nobody has greeted yet). Both need the exact
   * same three steps — POST the message, remember it as the reply
   * `AgentView` should stream, and move the reader to that agent's chat tab —
   * and two copies of that sequence would be two sources of truth for what
   * "starting a turn" means. The rejection is NOT caught here: `HomeComposer`
   * needs it to keep the user's draft on a failed send (its own comment on
   * `dispatch` documents the past bug where a swallowed rejection lost the
   * draft), and the kickoff effect needs it to decide whether to toast.
   *
   * `hidden` is the kickoff's alone (TASK-689): the words are not the person's,
   * so `AgentView` streams the reply and draws no bubble for them.
   */
  const startTurn = useCallback(
    // `opts` is optional so a plain text-only send keeps its short form.
    async (
      agentId: string,
      text: string,
      opts?: { hidden?: boolean; written?: Written; leftOut?: readonly string[] },
    ): Promise<void> => {
      const written = opts?.written ?? { text, files: [], skills: [] };
      const files = sendableFiles(written.files);
      const { reqId, conversationId } = await workspaceApi.sendMessage({
        agentId,
        conversationId: null,
        text,
        ...(files.length > 0
          ? { attachmentIds: files.map((a) => a.attachmentId) }
          : {}),
      });
      setPendingReply({
        agentId,
        reqId,
        text,
        conversationId,
        attachments: files,
        ...(opts?.hidden === true ? { hidden: true } : { written }),
        ...(opts?.leftOut !== undefined ? { leftOut: opts.leftOut } : {}),
      });
      navigate({ kind: 'agent', id: agentId, tab: 'chat' });
    },
    [navigate],
  );

  /**
   * A capability grant was APPROVED — start the agent it stopped (TASK-374).
   *
   * THE ROUTE THIS SURFACE ACTUALLY HAS: the workspace re-issues the turn
   * over its own wire — see `lib/workspace-resume.ts` for why a re-POST and
   * not an attach (and for why the deleted chat UI's register/call bridge
   * shape would not have worked here).
   *
   * OWNED HERE, not in `AgentView`, because a grant answered on Today belongs
   * to an agent that may have no panel on screen — and that is the common case,
   * since most grants are raised by an agent working unattended. This runs the
   * same way from either render site.
   *
   * WHAT WE DO NOT DO IS NAVIGATE. The person answering a row in a queue may
   * have more rows to answer, and yanking them into a thread would cost them
   * their place. The turn runs server-side whether or not anyone is watching
   * it, so there is nothing to follow them for.
   *
   * WHICH LEAVES TWO WAYS TO SAY IT HAPPENED, and the branch below picks one.
   * If the chat on screen is the grant's own, the reply is staged and streams in
   * front of the reader. If it is not, a toast names the agent — because the
   * row leaving is otherwise the only thing that changes on screen, and
   * `refresh()` moving the tile to "working" is a read whose timing we do not
   * control. Only one of the two ever fires: a notification about a reply
   * somebody is already watching arrive is noise.
   *
   * Staging `pendingReply` unconditionally would be worse than not staging it:
   * a finished turn's `reqId` left in state for a panel that mounts minutes
   * later, and `GET /api/chat/stream/:reqId` answers a long-dead turn with a
   * 404 — which `AgentView` would render as a failed reply over a conversation
   * that completed perfectly well.
   *
   * A reply still running when the grant is answered is followed to its end
   * first (`resumeParkedTurn`), so the answer can land after the person has
   * moved on. That is why this reads where they are NOW (`chatOnScreen`) and not
   * where they were when they said yes.
   */
  const resumeAfterGrant = useCallback(
    async (grant: WorkspaceGrant): Promise<GrantResume> => {
      /*
        A grant raised before its conversation was known has nothing to pick back
        up: the row says the agent had stopped, and what to do.
      */
      if (grant.conversationId === null || grant.request.kind !== 'connector') return false;
      const result = await resumeParkedTurn({
        agentId: grant.agentId,
        conversationId: grant.conversationId,
        connectorId: grant.request.connectorId,
      });
      if (!result.resumed) return grantResumeFor(result.reason);
      /*
        IS THAT CHAT ON SCREEN? The thread draws the open grants of all of an
        agent's chats, and staging the reply of another one would turn the page
        to it, away from what the person is reading and writing.

        A different question from `grantBelongsInThread`, which additionally
        wants the `chat` tab and a visible browser tab. Reusing it here would be
        a tidier-looking bug: `AgentView` stays mounted on the agent's other
        tabs and its settings and streams the reply into state the reader sees
        the moment they come back to `chat`; and a hidden browser tab is still a
        mounted panel. Both are cases where we WANT the stream and the presence
        rule says no.
      */
      const shown = chatOnScreen.current;
      if (shown?.agentId === grant.agentId && shown.conversationId === result.conversationId) {
        setPendingReply({
          agentId: grant.agentId,
          reqId: result.reqId,
          text: result.text,
          conversationId: result.conversationId,
          // A resumed turn re-POSTs the words only; see `lib/workspace-resume.ts`.
          attachments: [],
        });
      } else {
        /*
          Nobody is looking at that chat, so nothing on this screen is about to
          show the turn running — the row simply leaves. Say it happened.
          `refresh()` below eventually moves the agent's tile to "working", but
          that is a read whose timing we do not control, and a successful resume
          that looks like nothing happened is the same silence in a smaller
          size.
        */
        toast.show({
          title: grantResumedTitle(
            grant.request,
            board?.agents.find((a) => a.id === grant.agentId)?.name ?? null,
          ),
        });
      }
      void refresh();
      return true;
    },
    [refresh, board],
  );

  /**
   * TASK-249 — the kickoff for an agent just created from THIS surface.
   *
   * Sends `KICKOFF_TEXT` (see `lib/bootstrap-kickoff.ts`) through the same
   * `startTurn` a person's own first message uses — but HIDDEN (TASK-689): the
   * words are the agent's cue to open the conversation, not something the
   * person said, so `AgentView` streams the greeting and draws no bubble for
   * them, and the thread builder skips the stored turn on reload.
   *
   * Ref-guarded on the id, mirroring `AgentView`'s `consumedReqId` /
   * `onPendingReplyConsumed` pattern, so a re-render with the same
   * `kickoffAgentId` (or the id sticking around after `App.tsx` reacts to
   * `onKickoffConsumed`) does not resend it.
   *
   * ABOVE the `error` / `loading` / `!board` early returns — which the rules
   * of hooks require anyway, and which is also what we want: this effect only
   * calls `navigate` (route state + a URL push) and `startTurn` (a POST),
   * neither of which needs the board, and `AgentView` picks up `pendingReply`
   * once the board — and it — eventually mount.
   *
   * One rare consequence, accepted (review): if the board read FAILS while a
   * kickoff is pending, the kickoff is still POSTed and the route still moves,
   * under the error screen. The turn is real and server-side, so nothing is
   * lost; it just is not streamed, and a refresh shows it. Holding the kickoff
   * back until the board lands would trade that for the worse failure — a
   * brand-new agent left permanently un-greeted because one read blipped.
   */
  const kickedOffId = useRef<string | null>(null);
  useEffect(() => {
    if (!kickoffAgentId) return;
    if (kickedOffId.current === kickoffAgentId) return;
    kickedOffId.current = kickoffAgentId;
    const id = kickoffAgentId;
    onKickoffConsumed?.();
    startTurn(id, KICKOFF_TEXT, { hidden: true })
      .catch((e: unknown) => {
        // The operator's half (TASK-695): the toast below is for the person;
        // this is the console line `AgentView.send` leaves for the same kind
        // of failure, so "the agent never said hello" has somewhere to start.
        logRequestFailure(e, 'workspace-kickoff');
        // The agent exists, it just has not been greeted — never silently. The
        // words below are the way forward, not a claim we said anything for
        // them: the person types, and the bootstrap script runs on that.
        toast.show({
          title: 'Your agent is ready, but we could not say hello for you.',
          description: 'Send it a message to get started — it will introduce itself.',
          tone: 'danger',
        });
        navigate({ kind: 'agent', id, tab: 'chat' });
      })
      // Both branches above have navigated by now (TASK-547).
      .then(() => onKickoffRouted?.(id));
    // `startTurn` and `navigate` are useCallback-stable; the two callbacks
    // may not be, but the ref guard above is what actually prevents a
    // resend, so a changed identity re-running this effect is harmless.
  }, [kickoffAgentId, startTurn, navigate, onKickoffConsumed, onKickoffRouted]);

  if (error) return <WorkspaceLoadError reason="failed" onRetry={() => void refresh()} />;

  if (loading && !board) return <BootScreen message="Loading your workspace…" slowHintAfterMs={null} />;

  if (!board) {
    /*
      Near-unreachable: `refresh` sets either the board or the error. If we do
      land here, the reader needs something to DO, not a shrug — "nothing to
      show yet" reads as a verdict on their workspace when it is a verdict on
      our fetch.
    */
    return <WorkspaceLoadError reason="empty" onRetry={() => void refresh()} />;
  }

  /*
    The sidebar badge and the "Needs you" tab count the same queue Today's
    headline counts, with the same function, `waitingOnYou`: open decisions,
    open grants, tasks that need you (TASK-933), skills you asked for and, for an
    admin, skills others ask to share, each once. Grants used to be missing
    here, which put two "waiting on you" numbers on one screen that could
    disagree the moment a grant was open — the headline counted it, the badge
    did not. Same honesty rule as the headline: a failed read (queue,
    grants or tasks) contributes what it actually read, and the surface itself says
    where it could not check. A badge cannot carry that sentence, so it does
    not try to.

    EVERY GRANT, including the ones presence routes into the open thread
    (TASK-351). One in front of you is still waiting on you, so dropping it
    would make this number tick down at the exact moment the question appeared
    — and would put two disagreeing "waiting on you" numbers on one screen,
    which is the thing grants were added to this sum to stop.
  */
  const pending = waitingOnYou({
    decisions: queue.decisions,
    grants: grants.grants,
    tasks: tasksOnToday.tasks,
    offers: skillOffers.waiting,
    shareRequests: shareRequests.waiting,
  });
  const workingCount = board.agents.filter((a) => a.state === 'working').length;

  const openAgent = (id: string) =>
    navigate({ kind: 'agent', id, tab: 'chat' });

  /*
    One set of nav props for the one sidebar. `AppShell` places it: a column
    above `md`, the modal drawer below it — the SAME navigation either way.
  */
  const navProps = {
    agents: board.agents,
    route:
      route.kind === 'agent-settings'
        ? 'agent'
        : route.kind === 'task' ||
            route.kind === 'task-checkin' ||
            route.kind === 'task-new' ||
            route.kind === 'task-edit'
          ? 'tasks'
          : route.kind === 'skill'
            ? 'skills'
            : // One of the things that wait on Today, on its own. Its Back goes there.
              route.kind === 'skill-offer'
              ? 'today'
              : route.kind,
    selectedAgentId,
    pendingCount: pending,
    onToday: () => navigate({ kind: 'today' }),
    onTasks: () => navigate({ kind: 'tasks' }),
    onSkills: () => navigate({ kind: 'skills' }),
    onAgent: openAgent,
    onOpenAdminSettings,
    // The create-agent flow replaces the workspace, so an open editor with edits asks first.
    onCreateAgent: onCreateAgent === undefined ? undefined : () => leaveThen(onCreateAgent),
    // As with a chat pick: the flag is set only once leaving is settled.
    onOpenAgentSettings: (id: string) =>
      leaveThen(() => {
        setSettingsFromMenu(true);
        navigate({ kind: 'agent-settings', id, section: DEFAULT_SETTINGS_SECTION }, { force: true });
      }),
    onAgentDeleted: (id: string) => {
      if (routeAgentId(routeNow.current) === id) navigate({ kind: 'today' });
      void Promise.all([refresh(), queue.refresh()]);
    },
    chats: sidebarChats,
    chatsError: chatsError && sidebarChats === null,
    onOpenChat,
    onNewChat,
    onChatsChanged: () => {
      void Promise.all([refresh(), queue.refresh()]);
      bump();
    },
  };

  return (
    <AppShell
      compact={compact}
      navOpen={navOpen}
      onNavOpenChange={setNavOpen}
      navLabel="Navigation"
      sidebar={
        <WorkspaceSidebar
          {...navProps}
          onNavigate={() => {
            if (navOpen) pickedFromDrawer.current = true;
            setNavOpen(false);
          }}
        />
      }
    >
      {route.kind === 'today' && (
        <TodayView
          date={today()}
          filterControl={
            <RadioGroup
              label="Filter today"
              hideLabel
              appearance="segmented"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'needs', label: countLabel('Needs you', pending) },
                { value: 'working', label: countLabel('Working', workingCount) },
              ]}
            />
          }
          composer={<HomeComposer agents={board.agents} onSend={startTurn} />}
          decisions={queue.decisions}
          grants={grants.grants}
          onGrantResolved={workspaceGrantActions.resolve}
          onGranted={resumeAfterGrant}
          agents={board.agents}
          filter={filter}
          expandedId={expandedId}
          onExpand={setExpandedId}
          onOpenAgent={openAgent}
          onNavigate={navigate}
          onApprove={queue.approve}
          onDismiss={queue.dismiss}
          onUndo={queue.undo}
          busyIds={queue.busyIds}
          notices={queue.notices}
          error={queue.error}
          loading={queue.loading}
          onRetry={() => void queue.refresh()}
          grantsError={grantsError}
          onRetryGrants={fetchGrants}
          tasks={tasksOnToday.tasks}
          tasksError={tasksOnToday.error}
          tasksRefreshing={tasksOnToday.refreshing}
          tasksChecking={tasksOnToday.checking}
          unavailableTaskAgents={tasksOnToday.unavailableAgents}
          onRetryTasks={taskRead.retry}
          onReplied={taskRead.reload}
          onPollTasks={taskRead.retry}
          selfChanges={selfChanges}
          skillOffers={skillOffers}
          shareRequests={isAdmin ? shareRequests : undefined}
          onRetrySkillOffers={() => void refreshSkillQuestions()}
          shareRefusals={shareRefusals.shown}
          onReviewSelfChange={
            onOpenAdminSettings === undefined
              ? undefined
              : () => onOpenAdminSettings('agents')
          }
        />
      )}

      {route.kind === 'tasks' && (
        <TasksPage
          state={taskRead.state}
          retry={taskRead.retry}
          onNavigate={navigate}
          onReply={(to) =>
            // Both setters run in this one callback, so the effect above never sees the flag beside the list's route;
            // and only once leaving is settled, so a Cancel leaves no flag behind.
            leaveThen(() => {
              setReplyTo(JSON.stringify([to.agentId, to.routineId]));
              navigate(to, { force: true });
            })
          }
        />
      )}
      {route.kind === 'task' && (
        <TaskPage
          key={JSON.stringify([route.agentId, route.routineId])}
          agentId={route.agentId}
          routineId={route.routineId}
          onNavigate={navigate}
          onTaskWriteSucceeded={taskRead.reload}
          justCopied={freshCopy === JSON.stringify([route.agentId, route.routineId])}
          focusReply={replyTo === JSON.stringify([route.agentId, route.routineId])}
          onDuplicated={(copyId) => {
            // Someone who left while the copy was being made stays where
            // they went: the copy is in Tasks, and no line waits for it.
            const now = routeNow.current;
            if (
              now.kind !== 'task' ||
              now.agentId !== route.agentId ||
              now.routineId !== route.routineId
            ) {
              // Entering Tasks or Today read the list before the copy was saved, and nothing polls.
              reloadTaskRead();
              return;
            }
            // Both setters run in this one callback, so React batches them
            // and the effect above never sees the flag beside the source's route.
            // Only once leaving is settled, so a Cancel leaves no flag behind.
            leaveThen(() => {
              setFreshCopy(JSON.stringify([route.agentId, copyId]));
              navigate({ kind: 'task', agentId: route.agentId, routineId: copyId }, { force: true });
            });
          }}
        />
      )}
      {(route.kind === 'task-new' || route.kind === 'task-edit') && (
        <TaskEditorPage
          key={workspaceRoutePath(route)}
          route={route}
          onTaskWriteSucceeded={taskRead.reload}
        />
      )}
      {route.kind === 'task-checkin' && (
        <TaskCheckinPage
          key={JSON.stringify([route.agentId, route.routineId, route.conversationId])}
          agentId={route.agentId}
          routineId={route.routineId}
          conversationId={route.conversationId}
          onNavigate={navigate}
          decisions={queue.threadDecisions}
          onApprove={queue.approve}
          onDismiss={queue.dismiss}
          onUndo={queue.undo}
          busyIds={queue.busyIds}
          notices={queue.notices}
          decisionsError={queue.historyError ?? queue.error}
          onRetryDecisions={() => void queue.refresh()}
        />
      )}

      {route.kind === 'skills' && (
        <SkillsPage
          onNavigate={navigate}
          onTeach={selectedAgentId === null ? undefined : () => teachSkill(selectedAgentId)}
        />
      )}
      {route.kind === 'skill' && (
        <SkillPage
          key={route.id}
          id={route.id}
          onNavigate={navigate}
          onUse={selectedAgentId === null ? undefined : (skill) => startWithSkill(selectedAgentId, skill)}
        />
      )}
      {route.kind === 'skill-offer' && (
        <SkillOfferPage key={route.offerId} offerId={route.offerId} agents={board.agents} onNavigate={navigate} />
      )}

      {(route.kind === 'agent' || route.kind === 'agent-settings') && (
        <AgentView
          onConversationScope={setConversationScope}
          /*
            TASK-393 — a switch mid-send used to reuse this instance: the
            old agent's `send()` continuation (its POST has no abort
            signal) kept running against whatever `agentId` the pane now
            showed, overwriting `conversationRef` and streaming its reply
            into the new agent's view. Keying on the agent remounts on
            every switch, so a stale continuation writes into a discarded
            instance instead of the one on screen — see AgentView's own
            header comment and `workspace-draft-store.ts` for what a
            remount costs and how it is covered.
          */
          key={route.id}
          agentId={route.id}
          tab={route.kind === 'agent' ? route.tab : 'chat'}
          onTab={(t, opts) => navigate({ kind: 'agent', id: route.id, tab: t }, opts)}
          /*
            TASK-888 — the agent's settings page is drawn BY the same
            mounted AgentView, never a sibling of it. Same element, same
            position, same key: React keeps the instance across the switch,
            so the conversation on screen (and a reply still streaming into
            it) is exactly where "Back to {agent}" left it.
          */
          settingsSection={route.kind === 'agent-settings' ? route.section : null}
          onSettingsSection={(section) =>
            navigate({ kind: 'agent-settings', id: route.id, section })
          }
          memoryTopic={route.kind === 'agent-settings' ? (route.topic ?? null) : null}
          onMemoryTopic={(topic) =>
            navigate({ kind: 'agent-settings', id: route.id, section: 'memory', ...(topic !== null && { topic }) })
          }
          decisions={queue.threadDecisions}
          threadGrants={grantsInThread}
          onGrantResolved={workspaceGrantActions.resolve}
          onGranted={resumeAfterGrant}
          onApprove={queue.approve}
          onDismiss={queue.dismiss}
          onUndo={queue.undo}
          busyIds={queue.busyIds}
          notices={queue.notices}
          /*
            The queue's error travels with its rows. Today has always taken
            both; this tab took the rows and left the error behind, so a
            failed queue read reached it as an empty `decisions` array and
            the thread simply showed no approval cards — the same silence a
            conversation with nothing waiting in it shows.
          */
          decisionsError={queue.historyError ?? queue.error}
          onDecisionRaised={() => void queue.refresh()}
          onBack={() => navigate({ kind: 'today' })}
          onOpenModelKeys={
            onOpenAdminSettings === undefined
              ? undefined
              : () => onOpenAdminSettings('providers')
          }
          version={version}
          pendingReply={pendingReply?.agentId === route.id ? pendingReply : null}
          onPendingReplyConsumed={() => setPendingReply(null)}
          onChats={setLiveChats}
          chatCommand={chatCommand !== null && chatCommand.agentId === route.id ? chatCommand : null}
          onChatCommandConsumed={onChatCommandConsumed}
          settingsStartOnList={settingsFromMenu}
          onChanged={async () => {
            await Promise.all([refresh(), queue.refresh(), refreshSkillQuestions()]);
            bump();
          }}
        />
      )}
    </AppShell>
  );
}
