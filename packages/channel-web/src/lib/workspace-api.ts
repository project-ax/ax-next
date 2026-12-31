/**
 * Agent-workspace — HTTP client.
 *
 * This layer used to talk to a mock backend that lived in `mock/workspace.ts`.
 * That mock is gone and `/api/workspace/*` is now served by the real host, so
 * what is left here is exactly the set of calls something actually answers:
 * `board()`, `agent(id)`, `route()`, plus the two shipped chat calls.
 *
 * WHAT WAS DELETED, AND WHY IT IS NOT COMING BACK AS A STUB
 *
 * `approve` / `dismiss` / `undo` / `pause` / `restart` /
 * `stopAll` / `setScenario` / `createAgent` (and the `ApproveResponse` shape,
 * and `DemoScenario` with `BoardState.scenario` / `BoardState.stoppedAll`) all
 * pointed at mock routes that no longer exist. A client method calling a route
 * nobody serves is the half-wired trap the repo's Half-Wired Code Policy
 * forbids: it reads as a working feature and fails at runtime. They come back
 * with the substrate that serves them:
 *
 *   - AW-14 — the rail: `rail()` and `revokeGrant()` below are served by
 *     `GET /api/workspace/agents/:id/rail` and its sibling POST.
 *   - AW-11 — the decisions queue: BACK, and real. `decisions()`,
 *     `approveDecision`, `dismissDecision`, `undoDecision` below are served by
 *     `@ax/decisions` through the four `/api/workspace/decisions*` routes.
 *   - AW-12 — the halted/paused agent state and its files: `pause`, `restart`.
 *
 * `saveMemory` came back with AW-13, as `saveRules` — a narrower name, because
 * only ONE of the two things a person sees about an agent's memory and
 * instructions is writable by them. The agent's own working notes are not, and
 * a method that could write either would be the first step back toward the
 * editor that promised more than the storage keeps. (Since TASK-989 what
 * `saveRules` writes is the agent's Instructions, a row in `@ax/agents`.)
 *
 * `stopAll` / `setScenario` / `createAgent` were demo-strip and prototype
 * plumbing. They are not planned; the create flow already ships elsewhere.
 *
 * SENDING A MESSAGE IS NOT A WORKSPACE ROUTE. It goes to the shipped
 * `POST /api/chat/messages` + `GET /api/chat/stream/:reqId`, because a second
 * route in front of the chat POST would be a second source of truth for
 * starting a turn (invariant 4).
 */
import {
  CHECK_IN_MISSES,
  ROUTINE_READING_MAX_ABS,
  ROUTINE_REPLY_CHECK_INS,
  ROUTINE_REPORT_STATUSES,
  RoutineFinishBySchema,
  RoutineFireViewSchema,
  RoutineStatusSchema,
  type RoutineStepOp,
} from '@ax/routines-contract';
import {
  ArtifactDetailBodySchema,
  ArtifactListSchema,
  ArtifactShareCodeSchema,
  ArtifactSummaryBodySchema,
  ArtifactTextSchema,
  ArtifactTokenSchema,
  ROUTINE_DECISION_OPERATIONS,
  type ArtifactLinkAction,
  type ArtifactTokenPurpose,
} from './workspace-types';
import { toWorkspaceTaskKind as toTaskKind } from './task-kinds';
import { attachmentRefBlock } from './attachment-upload';
import { HttpError, httpErrorMessage, httpFetch, REQUEST_TIMEOUT_MS, withRequestTimeout } from './http';
import { readStorageFull } from './storage-full';
import { readConversationReadOnly } from './conversation-read-only';
/*
  The Fault A reason-code → authored-label table, read rather than re-declared.
  A second copy here would be invariant 4 violated in the one place the drift is
  invisible, because a missing code silently becomes a raw identifier on screen
  instead of a type error.

  It used to be read out of `./transport`, which owned it from Fault A until
  TASK-372. That was correct and did not survive: TASK-360 deleted
  `transport.ts` with the rest of chat, and this is now the surface that is
  left. The table lives in `@ax/core/turn-error-text` (shared with Slack since
  TASK-1250); `./turn-error-labels` re-exports it beside the web-only helpers.
*/
import {
  turnErrorMessageNotSaved,
  turnErrorOpensConnectors,
  turnErrorText,
} from './turn-error-labels';
import { readSseFrames, type FrameVerdict, type SeqCursor } from './sse-frames';
// The ONE producer of a step row's qualifier, shared with the reload path so
// the same call cannot read two ways (TASK-419).
import { STEP_INTENT_MAX_CHARS, stepDetail, stepSkill } from './workspace-steps';
import { fenceLine } from './fence-line';
import { isShowVisualToolName, visualFromToolResult } from './visual-result';
import { claimedArtifactId, isArtifactPublishToolName } from './published-artifact';
// The store owns "can this build draw it?", because `grantKey` is the function
// that breaks without it. Read, not re-declared: a second copy of the same
// three kinds is a drift waiting to happen.
import { isRenderableGrant } from './workspace-grant-store';
import type { PermissionRequest, PhaseKind, SseFrame } from '../server/types';
import type { PostMessageResponse } from '@/wire/chat';
import type {
  AgentAbilitiesRead,
  AgentAbility,
  AgentAbilityWrite,
  AgentConnectorAttached,
  AgentConnectorRemoved,
  AgentConnectorToolsRead,
  AgentToolVerdict,
  AgentToolVerdictSaved,
  AgentToolVerdictWrite,
  AgentConnectorsRead,
  AgentMemoryRead,
  AgentRailData,
  CorrectedMemory,
CounterRow,
  Decision,
  DecisionCheckIn,
  FactMemoryPage,
  FactMemoryStatement,
  GrantRef,
  GrantRow,
  MemoryDoc,
  MemoryPages,
  PageMemory,
  PastConversation,
  PermissionRow,
  RailActivity,
  ThreadAttachment,
  ThreadMessage,
  ThreadVisual,
  UserFileEntry,
  TaskCheckin,
  TaskCompleteResponse,
  TaskDetail,
  TaskDuplicateResponse,
  TaskFinishByResponse,
  TaskReplyResponse,
  TaskStepsResponse,
  TaskRow,
  TaskRowReport,
  TasksResponse,
  SelfChange,
  SelfChangesResponse,
  UserFilesAnswer,
  WorkspaceAgent,
  WorkspaceReadStatus,
} from '@/lib/workspace-types';
import { areCorrectedMemories } from '@/lib/workspace-types';

export type {
  AgentMemoryRead,
  AgentRailData,
  CounterRow,
  Decision,
  FactMemoryPage,
  FactMemoryStatement,
  GrantRef,
  GrantRow,
  MemoryDoc,
  MemoryPages,
  PageMemory,
  PastConversation,
  PermissionRow,
  RailActivity,
  SelfChange,
  SelfChangesResponse,
  ThreadAttachment,
  ThreadMessage,
  ThreadVisual,
  UserFileEntry,
  UserFilesAnswer,
  WorkspaceAgent,
  WorkspaceReadStatus,
};

/**
 * `GET /api/workspace/state` — the roster, and only the roster.
 *
 * There is no `decisions` here. The queue has exactly ONE producer,
 * `GET /api/workspace/decisions`, for the same reason the activity feed got its
 * own route in AW-10: two fields over one collection is invariant 4 violated in
 * the BFF, and they drift the moment one of them grows a filter.
 */
export interface BoardState {
  agents: WorkspaceAgent[];
}

/** `GET /api/workspace/decisions` — everything still waiting on this person. */
export interface DecisionsPage {
  decisions: Decision[];
}

/**
 * `POST /api/workspace/decisions/:id/approve`.
 *
 * `decision` is the row as the server now has it, and it is the ONLY thing the
 * client applies — the machine that produced it lives in `@ax/decisions` and has
 * no second copy here.
 */
export interface ApproveResult {
  decision: Decision | null;
  /**
   * Whether the HOST actually ran the call as part of this approval. `false`
   * whenever something else will run it, or nothing will: an attended agent
   * re-issuing its own call, a sandbox-only tool the host cannot reach, an
   * irreversible call deferred behind the undo window, or a click on a row that
   * was already resolved. Never `true` unless a host executor returned.
   */
  executed: boolean;
  /** Which side runs it, or `null` when nothing runs at all. */
  path: 'agent-executes' | 'host-replays' | null;
  /**
   * The host executor's failure detail, sanitised. AUDIT DATA, NOT A RECEIPT —
   * the row shows an authored failure line, never this string, because a host
   * tool's error message can quote model-authored input straight back at us.
   */
  error: string | null;
  /** When a deferred action will actually happen. Non-null only on that path. */
  pendingUntil: string | null;
  /**
   * TASK-278 — the continuation turn's reqId, bound as the conversation's
   * live turn when the approval woke a warm agent. The open thread attaches
   * its stream consumer to it; null means no turn runs to watch (or the bind
   * did not land) and the client must open nothing. Absent on responses from
   * a host predating TASK-278 — read as null, never as an id.
   */
  streamReqId?: string | null;
}

export interface DismissResult {
  decision: Decision | null;
}

export interface UndoResult {
  decision: Decision | null;
  /**
   * `false` with a row attached is a REFUSAL, not a failure: the call had
   * already been made and there is nothing left to take back. The surface says
   * so rather than leaving a button that looks broken.
   */
  undone: boolean;
}

/**
 * `GET /api/workspace/decisions/:decisionId` — one row, read back.
 *
 * The queue still has exactly ONE producer — `decisions()` above, the list —
 * and this is not a second one. It exists because that list answers with
 * still-OPEN rows only: a decision that just resolved (approved, dismissed)
 * drops out of it immediately. A resolved row can stay on screen for a few
 * seconds afterward — the undo affordance's countdown lives there — and while
 * it does, the only way to find out the SERVER's current answer for that one
 * row (has the call since been consumed or replayed, closing the undo window
 * early) is to ask for it by id. Same projection (`toWireDecision`) as every
 * other decision response; this is a re-read of one row already in the queue,
 * not a new view onto it.
 */
export interface DecisionRead {
  decision: Decision;
}

/**
 * One pending grant as `GET /api/workspace/grants` carries it (TASK-373).
 *
 * `request` is the same `PermissionRequest` the SSE `permissionRequest` frame
 * carries — the server sends the buffered card verbatim — and
 * `conversationId` is what makes it answerable: Today can hold grants from
 * several agents, so the row records the conversation the POST will target.
 */
export interface PendingGrant {
  conversationId: string;
  /**
   * The agent that asked. Read since TASK-351: presence routes a grant back
   * into that agent's thread, which needs to know whose grant it is. Compared
   * against the open route's agent id and nothing else — never interpolated
   * into a path, and never part of the answer POST.
   */
  agentId: string;
  request: PermissionRequest;
}

/** `GET /api/workspace/grants` — everything still waiting on this person. */
export interface GrantsPage {
  grants: PendingGrant[];
}

export interface AgentDetail {
  agent: WorkspaceAgent;
  /**
   * The conversation `thread` was read from — the agent's current one, or the
   * past one asked for by `agent(id, conversationId)`. `null` when the agent
   * has never had a conversation, or when the current one was deleted between
   * the list and the read.
   */
  conversationId: string | null;
  /**
   * The reply still being written in that conversation, if any: what a page
   * opened (or reloaded) mid-turn reattaches to, so the work it missed is
   * replayed and the rest streams in. `null` when nothing is in flight.
   * Optional: an older host omits it, which reads as nothing in flight.
   */
  liveReqId?: string | null;
  /**
   * TASK-1093 — where that conversation takes its messages: its stored origin
   * (`'web'`, `'routine'`, `'slack'`). A Slack DM thread is read-only here, so
   * the page shows where to reply instead of a composer. `null` with no
   * conversation. Optional: an older host omits it, which reads as a
   * conversation that started here.
   */
  origin?: string | null;
  /** Reconstructed from the real turns of that conversation. */
  thread: ThreadMessage[];
  /**
   * The connectors the agent asked to use in that conversation, and whether
   * the person has said anything since (`resumeParkedTurn`). Not a row in the
   * thread: the cards come from `workspaceApi.grants()`. Optional: an older
   * host omits it, which reads as "we can't tell".
   */
  connectorAsks?: { connectorId: string; followed: boolean }[];
  /**
   * How the server's approval read for this thread went.
   *
   * `failed` means the thread's approval cards are MISSING, not absent — the
   * panel must not let a shorter thread pass for "nothing is waiting on you".
   * `unavailable` means this deployment has no decisions producer, so nothing
   * could ever be waiting and the thread is complete as it stands.
   *
   * No rows here on purpose: `workspaceApi.decisions()` is the one producer,
   * and the cards in the thread render off that same array.
   */
  decisions: { status: WorkspaceReadStatus };
  /** Older conversations, newest first. Pointers only — see `PastConversation`. */
  past: PastConversation[];
  /**
   * The agent's most recently active conversation as a row (its title is
   * what the sidebar shows), whichever conversation `thread` was read from.
   * `null` before the agent has one; optional only for older servers.
   */
  latest?: PastConversation | null;
  /**
   * The Instructions section's rules tier, carrying how its read went.
   *
   * Not a bare `MemoryDoc[]` any more (TASK-417): that shape could not tell
   * "this deployment keeps no memory" from "the read broke" from "there is
   * genuinely nothing", and the tab wrote a confident sentence over all three.
   */
  memory: AgentMemoryRead;
  /**
   * TASK-744 — toolNamespace → connector name for this reader, so the LIVE
   * step panel names a connector tool ("Linear · Create issue") the way the
   * reloaded thread does. Optional on read: an older host omits it, and the
   * tools then read as the tool name alone. TASK-753: `tools` carries the
   * server's cached tool titles; parse with `connectorNamesFromRows`.
   */
  connectorTools?: Array<{ toolNamespace: string; name: string; tools?: Array<{ name: string; title: string }> }>;
}

/** CSRF: the host's guard accepts the literal `ax-admin` (see @ax/http-server). */
const writeHeaders = {
  'content-type': 'application/json',
  'x-requested-with': 'ax-admin',
};

/** Nothing was sent: the server let go of a file of this message, which it only keeps for some minutes. */
export class UploadExpiredError extends HttpError {}

/**
 * A failed workspace call, carrying the status.
 *
 * The Files tab is why this exists. "We could not read this agent's
 * workspace" and "no workspace backend is running in this deployment" are
 * different sentences to a reader, and only the status tells them apart — a
 * surface that renders both as one generic blip is a surface that sends
 * someone hunting for a file that was never going to be there.
 *
 * It is now an `HttpError` (TASK-288), which changes one thing and keeps the
 * rest: `status` is still here and every `instanceof WorkspaceApiError` still
 * narrows, but `message` is authored copy instead of `workspace /board → 401`.
 * That string was not a description of anything — it was a request path and a
 * number — and six surfaces were printing it at readers in a mono span. The
 * raw form survives as `detail`, for `console` only.
 *
 * Still its own class rather than a bare `HttpError` so `user-files.ts`
 * can keep saying "a 503 from THIS api means no file area" without that claim
 * leaking to every other route in the app.
 */
export class WorkspaceApiError extends HttpError {
  /**
   * The route's own `error` code, when the caller read one (today only
   * `probeFileDownload`, whose 503 is two different things). For choosing a
   * sentence, never for rendering.
   */
  readonly errorCode: string | undefined;
  constructor(path: string, status: number, code?: string) {
    super(`workspace ${path}`, status);
    this.name = 'WorkspaceApiError';
    this.errorCode = code;
  }
}

/**
 * The route's `error` code from a refusal's body, or `undefined`. Defensive:
 * a body that is not JSON, or whose `error` is not a string, carries none,
 * and this never throws.
 */
async function refusalCode(res: Response): Promise<string | undefined> {
  try {
    const body: unknown = await res.json();
    const code = (body as { error?: unknown } | null)?.error;
    return typeof code === 'string' ? code : undefined;
  } catch {
    return undefined;
  }
}

/** Download all's probe said no. `serverMessage` is the route's own sentence (429, 413), already plain. */
export class ArtifactsDownloadRefused extends WorkspaceApiError {
  readonly serverMessage: string | null;
  constructor(path: string, status: number, serverMessage: string | null) {
    super(path, status);
    this.name = 'ArtifactsDownloadRefused';
    this.serverMessage = serverMessage;
  }
}

/**
 * A 200 whose BODY is not the shape we asked for.
 *
 * Separate from `WorkspaceApiError` because it means something different to
 * whoever is debugging it: the route answered, so this is a shape problem — a
 * proxy in front of it, a host at a different version, a body we cannot parse —
 * rather than an unreachable server. Callers treat it as a failed READ either
 * way, which is the point: what must never happen is a malformed body being
 * mistaken for an empty collection.
 */
export class WorkspaceShapeError extends Error {
  /** The request that answered badly. For LOGS — never for the message. */
  readonly path: string;
  constructor(path: string) {
    // NO PATH IN THE MESSAGE. The path for a single-row re-read is
    // `/decisions/dec_…`, i.e. an internal identifier — and `TodayView` used to
    // print this message on screen verbatim, which is how one would have got
    // there. TASK-276 replaced that with authored copy, so today this message
    // only reaches a `console.warn`; the rule stands because the decisions
    // surfaces have already demonstrated they will render a thrown message at a
    // reader, and TASK-260 spent a whole card taking `dec_` ids off the
    // surfaces people read.
    //
    // Not an injection concern — the id is server-issued, not user input. It is
    // hygiene: a person cannot act on a decision id, so it is noise at best.
    super('the server sent an answer we could not read');
    this.name = 'WorkspaceShapeError';
    this.path = path;
  }
}

/**
 * Guard the two decision READS at the boundary they share.
 *
 * Both of them feed `useDecisionQueue`, and both feed it code that dereferences
 * the result during React's RENDER phase — `watchedKey` calls `.filter` on the
 * list, `applyPolledRow` reads `row.id` inside a `setDecisions` updater. So a
 * malformed body did not degrade, it threw out of a hook — and before
 * TASK-273 there was no ErrorBoundary in this SPA, so the whole surface it
 * was on unmounted. That was survivable while only `/workspace` mounted
 * this. TASK-261 put it on the default `/` route too, and now `/` and
 * `/workspace` are the same route, for every user, on every page load. (The
 * per-surface boundaries are the backstop for what this guard misses; this
 * guard stays the primary defence.)
 *
 * Checked HERE rather than in each caller so the list read and the single-row
 * re-read cannot drift — the first version of this guard covered only the list,
 * and the poll went on crashing for anyone mid-undo-window.
 */
function checkedRead<T>(path: string, body: unknown, ok: (b: unknown) => boolean): T {
  if (!ok(body)) {
    // The path goes HERE and not into the message: this is the developer's
    // half of the split. Whoever is debugging a proxy or a version skew needs
    // to know which route answered badly; the person looking at the screen
    // does not, and their copy is an authored constant either way.
    console.warn(`[workspace] ${path} answered 200 with a body we could not read`);
    throw new WorkspaceShapeError(path);
  }
  return body as T;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}
/**
 * TASK-933 — a label is never worth failing the queue over: TASK-932's guard refused the whole read for one bad `checkIn`, which emptied Today. A malformed one reads as no task, which is also what the host sends when its lookup fails.
 *
 * Present and well-formed (two non-empty strings) → a fresh `{ routineId, taskName }`; absent, null or anything else → null.
 */
function readableCheckIn(v: unknown): DecisionCheckIn | null {
  if (
    isRecord(v) &&
    isString(v.routineId) &&
    v.routineId.length > 0 &&
    isString(v.taskName) &&
    v.taskName.length > 0
  ) {
    return { routineId: v.routineId, taskName: v.taskName };
  }
  return null;
}

/** A decision with its `checkIn` read (see `readableCheckIn`). Everything else about the row is untouched. */
function withReadableCheckIn(d: Decision): Decision {
  return { ...d, checkIn: readableCheckIn((d as { checkIn?: unknown }).checkIn) };
}

/** An approve, dismiss or undo answer with its row's label read. Untouched unless both the answer and its `decision` are records. */
function withReadableAnswer<T extends { decision: Decision | null }>(out: T): T {
  if (!isRecord(out) || !isRecord(out.decision)) return out;
  return { ...out, decision: withReadableCheckIn(out.decision) };
}

/** Older receipts may omit the marker; present markers use the closed domain. */
function isDecisionRecord(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value.routineOperation == null || ROUTINE_DECISION_OPERATIONS.some(name => name === value.routineOperation))
  );
}


function isString(v: unknown): v is string {
  return typeof v === 'string';
}

/**
 * The agent's reading (TASK-952): a label and a finite number within
 * ±ROUTINE_READING_MAX_ABS. Finite matters even off the wire: JSON can spell
 * a number too big for a double, and it parses as Infinity.
 */
function isTaskReading(v: unknown): boolean {
  return (
    isRecord(v) &&
    isString(v.label) &&
    typeof v.value === 'number' &&
    Number.isFinite(v.value) &&
    Math.abs(v.value) <= ROUTINE_READING_MAX_ABS
  );
}

/**
 * A get-done task's finish date as the host sends it (TASK-951): a date the
 * contract's own rule accepts and a whole count of days. A date no calendar
 * has would make `Intl` throw while the page renders, so it is refused here.
 */
function isTaskFinishBy(v: unknown): boolean {
  return (
    isRecord(v) &&
    isString(v.date) &&
    RoutineFinishBySchema.safeParse(v.date).success &&
    typeof v.daysLeft === 'number' &&
    Number.isInteger(v.daysLeft)
  );
}

/**
 * `task` is null until the first report; a report is drawn from every one of
 * its fields. The ask (TASK-933) is text or null when present. An ABSENT ask is a
 * host from before TASK-933 (an SPA synced onto an older host by `make
 * dev-fast`), and reads as null (`withRowDefaults`) rather than failing the
 * Tasks page. The reading (TASK-952) follows the same rule: null or a reading
 * when present, and an absent one, from a host before TASK-952, reads as null
 * (`withReading`). So does the claim (TASK-950): true or false when present,
 * and an absent one, from a host before TASK-950, reads as no claim
 * (`withRowDefaults`).
 */
function isTaskReport(v: unknown): boolean {
  return (
    isRecord(v) &&
    ROUTINE_REPORT_STATUSES.some((s) => s === v.status) &&
    (v.update === null || isString(v.update)) &&
    (!('ask' in v) || v.ask === null || isString(v.ask)) &&
    (!('reading' in v) || v.reading === null || isTaskReading(v.reading)) &&
    (!('doneClaimed' in v) || typeof v.doneClaimed === 'boolean') &&
    isString(v.reportedAt)
  );
}

/**
 * A checked row with what an older host leaves out filled in. A host from
 * before TASK-933 sends no ask, and one from before TASK-948 no kind and no
 * steps: a dev-fast SPA (`make dev-fast`) synced onto it must still load the
 * Tasks page, Today and the badge, which all read this. An absent ask reads
 * as null, an absent kind as `'stay-on-top'` (every task then was one) and
 * absent steps as null. A kind this page doesn't know reads as `'stay-on-top'`
 * too, as the server reads one (`toTaskKind`): a tab left open across a deploy
 * that adds a kind must still load them. Its steps stay as they came, as on any
 * stay-on-top row, and the Tasks row draws counts for get-done only. A host
 * from before TASK-950 sends no `doneAt` and no claim: an absent `doneAt`
 * reads as null (not Done) and an absent `doneClaimed` as false (no claim).
 * One from before TASK-951 sends no finish date, which reads as none. One from
 * before TASK-956 sends no `canMarkDone`, which reads as true: the host decides,
 * as it did, and refuses a press that isn't allowed (403).
 */
function withRowDefaults(row: TaskRow): TaskRow {
  return {
    ...row,
    kind: toTaskKind(row.kind),
    steps: 'steps' in row ? row.steps : null,
    // A host from before TASK-951 sends no finish date.
    finishBy: 'finishBy' in row ? row.finishBy : null,
    doneAt: 'doneAt' in row ? row.doneAt : null,
    canMarkDone: 'canMarkDone' in row ? row.canMarkDone : true,
    task: row.task === null ? null : withReportDefaults(row.task),
  };
}

/** A checked report with an older host's absent ask (TASK-933) and claim (TASK-950) filled in. */
function withReportDefaults(report: TaskRowReport): TaskRowReport {
  return {
    ...report,
    ask: 'ask' in report ? report.ask : null,
    doneClaimed: 'doneClaimed' in report ? report.doneClaimed : false,
  };
}

/** A whole count of zero or more. */
function isCount(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

/** A get-done task's step counts on its Tasks row (TASK-948): whole, and no more done than there are. */
function isTaskStepCounts(v: unknown): boolean {
  return isRecord(v) && isCount(v.done) && isCount(v.total) && v.done <= v.total;
}

/** A checked row with its report's absent reading read as null (a host from before TASK-952). */
function withReading(row: TaskRow): TaskRow {
  if (row.task === null || 'reading' in row.task) return row;
  return { ...row, task: { ...(row.task as Omit<TaskRowReport, 'reading'>), reading: null } };
}

/** A task's missed check-ins (TASK-930): a count of at least one, a closed reason, an instant, a flag. */
function isTaskNoRecentUpdate(v: unknown): boolean {
  return (
    isRecord(v) &&
    typeof v.inARow === 'number' &&
    Number.isInteger(v.inARow) &&
    v.inARow >= 1 &&
    CHECK_IN_MISSES.some((code) => code === v.reason) &&
    isString(v.at) &&
    typeof v.autoPaused === 'boolean'
  );
}

/**
 * One Tasks row. A kind or steps the row does carry is checked (TASK-948): a
 * kind must be text, and steps null or counts. A kind this page doesn't know
 * reads as stay-on-top (`withRowDefaults`) rather than failing the whole list.
 * Left out, they are an older host's (`withRowDefaults`). So is a left-out
 * `doneAt` (TASK-950); one the row carries is null or a time. A `canMarkDone`
 * (TASK-956) the row carries must be true or false; left out, it is an older
 * host's and reads as true (`withRowDefaults`).
 */
function isRepeatTaskState(v: unknown): boolean {
  return isRecord(v) && isStringOrNull(v.lastRunAt) &&
    (v.status === null || v.status === 'ok' || v.status === 'silenced' || v.status === 'error') &&
    isStringOrNull(v.error) && isStringOrNull(v.warning) &&
    [v.active, v.waiting].every(n => n === null || (typeof n === 'number' && Number.isInteger(n) && n >= 0)) &&
    typeof v.sharedThread === 'boolean' && typeof v.appUpdates === 'boolean';
}

function isTaskRow(v: unknown): boolean {
  return (
    isRecord(v) &&
    isString(v.agentId) &&
    isString(v.agentName) &&
    isString(v.routineId) &&
    isString(v.name) &&
    typeof v.enabled === 'boolean' &&
    (!('kind' in v) || isString(v.kind)) &&
    (v.kind !== 'repeat' || isRepeatTaskState(v.repeat)) &&
    (!('steps' in v) || v.steps === null || isTaskStepCounts(v.steps)) &&
    (!('finishBy' in v) || v.finishBy === null || isTaskFinishBy(v.finishBy)) &&
    (v.task === null || isTaskReport(v.task)) &&
    (v.noRecentUpdate === null || isTaskNoRecentUpdate(v.noRecentUpdate)) &&
    (!('doneAt' in v) || v.doneAt === null || isString(v.doneAt)) &&
    (!('canMarkDone' in v) || typeof v.canMarkDone === 'boolean')
  );
}

function isUnavailableAgent(v: unknown): boolean {
  return isRecord(v) && isString(v.agentId) && isString(v.agentName);
}

/** One row of `/self-changes`: the three fields Today draws from, and a section this build knows. */
function isSelfChange(v: unknown): boolean {
  return (
    isRecord(v) &&
    isString(v.agentId) &&
    v.agentId !== '' &&
    (v.section === 'identity' || v.section === 'soul') &&
    isString(v.changedAt)
  );
}

function isSelfChangesResponse(b: unknown): boolean {
  return isRecord(b) && Array.isArray(b.changes) && b.changes.every(isSelfChange);
}

function isTasksResponse(b: unknown): boolean {
  return (
    isRecord(b) &&
    Array.isArray(b.tasks) &&
    b.tasks.every(isTaskRow) &&
    Array.isArray(b.unavailableAgents) &&
    b.unavailableAgents.every(isUnavailableAgent)
  );
}

function isStringOrNull(v: unknown): v is string | null {
  return v === null || isString(v);
}

/**
 * A task's latest report on its own page: the Tasks row's fields, plus the
 * agent's notes. The ask must be PRESENT here (text or null): the list route's
 * absent-ask allowance is for an older host, and `task()` doesn't normalise,
 * so an absent ask would reach the page as `undefined` and draw as an ask.
 * The reading must be present too (TASK-952), for the same reason, and so
 * must the claim (TASK-950), true or false.
 */
function isTaskDetailReport(v: unknown): boolean {
  return (
    isRecord(v) &&
    isTaskReport(v) &&
    'ask' in v &&
    isStringOrNull(v.ask) &&
    isStringOrNull(v.agentNotes) &&
    'reading' in v &&
    (v.reading === null || isTaskReading(v.reading)) &&
    typeof v.doneClaimed === 'boolean'
  );
}

/**
 * What the agent reported at one check-in in Updates. Its reading must be
 * present, null or a reading (TASK-952): `task()` and `taskCheckin()` don't
 * normalise, as `isTaskDetailReport` says.
 */
function isTaskUpdateReport(v: unknown): boolean {
  return (
    isRecord(v) &&
    ROUTINE_REPORT_STATUSES.some((s) => s === v.status) &&
    isStringOrNull(v.update) &&
    'reading' in v &&
    (v.reading === null || isTaskReading(v.reading))
  );
}

/** One check-in. Its status is a fire's, from the routines contract, not a second copy of the words. */
function isTaskUpdate(v: unknown): boolean {
  return (
    isRecord(v) &&
    isString(v.firedAt) &&
    RoutineStatusSchema.options.some((s) => s === v.status) &&
    isStringOrNull(v.error) &&
    (v.report === null || isTaskUpdateReport(v.report)) &&
    isStringOrNull(v.conversationId)
  );
}

/** One reply: when it was sent, the person's fenced text (or null), and whether the caller wrote it. */
function isTaskReply(v: unknown): boolean {
  return isRecord(v) && isString(v.sentAt) && isStringOrNull(v.text) && typeof v.byYou === 'boolean';
}

/** A sent reply's answer, a reply's (TASK-931) or Not yet's and Reopen's (TASK-950): what it did about a check-in, one the contract names. */
function isTaskReplyResponse(v: unknown): boolean {
  return isRecord(v) && !Array.isArray(v) && ROUTINE_REPLY_CHECK_INS.some((c) => c === v.checkIn);
}

function isTaskPermissions(v: unknown): boolean {
  return (
    isRecord(v) &&
    typeof v.fire === 'boolean' &&
    typeof v.stop === 'boolean' &&
    typeof v.edit === 'boolean'
  );
}

function isTaskBrief(v: unknown): boolean {
  return isRecord(v) && isStringOrNull(v.promptBody) && isStringOrNull(v.goodWhen);
}

/** One step on a task's page (TASK-948): its id, its fenced text or null, and two flags. */
function isTaskStep(v: unknown): boolean {
  return (
    isRecord(v) &&
    isString(v.id) &&
    isStringOrNull(v.text) &&
    typeof v.done === 'boolean' &&
    typeof v.byAgent === 'boolean'
  );
}

/** A steps change's answer (TASK-949): the steps after it, and a whole count of the ops it skipped. */
function isTaskStepsResponse(v: unknown): boolean {
  return (
    isRecord(v) &&
    !Array.isArray(v) &&
    Array.isArray(v.steps) &&
    v.steps.every(isTaskStep) &&
    isCount(v.skipped)
  );
}

/**
 * A task page's body, every field `TaskDetail` declares. The page reads them
 * during render (`permissions.fire`, `brief.promptBody`, each update's report),
 * so one missing object would crash it instead of saying "couldn't load".
 * The kind (as text) and the steps (TASK-948) must be there too: `task()`
 * doesn't fill them in, as it doesn't fill in the ask (`isTaskDetailReport`).
 * A kind this page doesn't know is read, not refused (`task()`). So must
 * `doneAt` (TASK-950), null or a time, for the same reason.
 */
function isTaskDetail(b: unknown): boolean {
  return (
    isRecord(b) &&
    isString(b.agentName) &&
    isString(b.name) &&
    isString(b.kind) &&
    (b.kind !== 'repeat' || isRepeatTaskState(b.repeat)) &&
    typeof b.enabled === 'boolean' &&
    isString(b.revision) &&
    isTaskPermissions(b.permissions) &&
    isStringOrNull(b.schedule) &&
    isStringOrNull(b.nextCheckAt) &&
    isTaskBrief(b.brief) &&
    (b.task === null || isTaskDetailReport(b.task)) &&
    Array.isArray(b.steps) &&
    b.steps.every(isTaskStep) &&
    'finishBy' in b &&
    (b.finishBy === null || isTaskFinishBy(b.finishBy)) &&
    (b.noRecentUpdate === null || isTaskNoRecentUpdate(b.noRecentUpdate)) &&
    'doneAt' in b &&
    isStringOrNull(b.doneAt) &&
    Array.isArray(b.updates) &&
    b.updates.every(isTaskUpdate) &&
    Array.isArray(b.replies) &&
    b.replies.every(isTaskReply)
  );
}

/**
 * A check-in page's body (TASK-911). The page reads each of these during
 * render, so a missing one would crash it instead of saying "couldn't load".
 * The transcript gets no deeper check than a row's kind and id: the agent
 * panel's own read trusts its rows the same way.
 */
function isTaskCheckin(b: unknown): boolean {
  return (
    isRecord(b) &&
    isString(b.taskName) &&
    isString(b.agentName) &&
    isTaskUpdate(b.checkIn) &&
    RoutineFireViewSchema.shape.triggerSource.options.some((s) => s === b.triggerSource) &&
    Array.isArray(b.thread) &&
    b.thread.every((row) => isRecord(row) && isString(row.kind) && isString(row.id)) &&
    isRecord(b.decisions) &&
    (['ok', 'unavailable', 'failed'] as unknown[]).includes(b.decisions.status)
  );
}

/** A task's address under `/api/workspace`, each id encoded on its own. */
function taskPath(agentId: string, routineId: string): string {
  return `/tasks/${encodeURIComponent(agentId)}/${encodeURIComponent(routineId)}`;
}

/** A check-in's address: its task's, then `/checkins/` and its conversation's id, each encoded. */
function taskCheckinPath(agentId: string, routineId: string, conversationId: string): string {
  return `${taskPath(agentId, routineId)}/checkins/${encodeURIComponent(conversationId)}`;
}

/**
 * How long the read of an agent and its chat may take. Much longer than `REQUEST_TIMEOUT_MS`: this one brings the whole
 * transcript, and a chat that always takes long still has to open.
 */
export const AGENT_READ_TIMEOUT_MS = 60_000;
/**
 * The same read while the page holds Send for it: the next message goes to a chat that isn't on screen yet. A host that
 * stops answering then has to end as a failure much sooner.
 */
export const HELD_SEND_READ_TIMEOUT_MS = 15_000;

/**
 * `req` for a request to one task's own address (TASK-937): it gives up after
 * `REQUEST_TIMEOUT_MS`, so a host that stops answering ends as an ordinary
 * failure and the task page gets its buttons and its re-reads back. The Tasks
 * list and every other route keep `req`.
 */
function taskReq<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  return req<T>(path, { ...init, timeoutMs: REQUEST_TIMEOUT_MS });
}


export interface FactRecallQuery {
  query?: string;
  /**
   * Only the rows extracted from this conversation (TASK-626) — the feed
   * behind the rail's "What I learned in this chat". Stands alone: the
   * server refuses it combined with `query`.
   */
  conversationId?: string;
}

const OPTIONAL_STATEMENT_STRINGS = [
  'until',
  'kind',
  'slot',
  'closedBy',
  'whenText',
  'aboutText',
  'sourceTurnId',
] as const;

function isFactMemoryStatement(v: unknown): v is FactMemoryStatement {
  if (!isRecord(v) || Array.isArray(v)) return false;
  for (const field of ['id', 'about', 'relation', 'value', 'when'] as const) {
    if (typeof v[field] !== 'string') return false;
  }
  for (const field of OPTIONAL_STATEMENT_STRINGS) {
    if (v[field] !== undefined && typeof v[field] !== 'string') return false;
  }
  if (
    v.closure !== undefined &&
    v.closure !== 'replaced' &&
    v.closure !== 'forgotten' &&
    v.closure !== 'overridden' &&
    v.closure !== 'retracted'
  ) {
    return false;
  }
  if (v.savedBy !== undefined && v.savedBy !== 'person' && v.savedBy !== 'agent') {
    return false;
  }
  if (v.audience !== undefined && v.audience !== 'shared') return false;
  return true;
}

function isFactMemoryPage(b: unknown): b is FactMemoryPage {
  return (
    isRecord(b) &&
    !Array.isArray(b) &&
    Array.isArray(b.statements) &&
    b.statements.every(isFactMemoryStatement) &&
    Array.isArray(b.degraded) &&
    b.degraded.every((d) => typeof d === 'string') &&
    (b.visibility === undefined || b.visibility === 'personal' || b.visibility === 'team')
  );
}

function isListOf(v: unknown, isOne: (one: unknown) => boolean): v is unknown[] {
  return Array.isArray(v) && v.every(isOne);
}

function isPageMemory(v: unknown): v is PageMemory {
  return (
    isRecord(v) &&
    isListOf([v.id, v.aboutText, v.relation, v.value, v.when], isString) &&
    (v.savedBy === undefined || v.savedBy === 'person' || v.savedBy === 'agent')
  );
}

/**
 * Every field, before a page sees any of it: this is what a model wrote about
 * what people said. A sentence without a memory couldn't be corrected or
 * forgotten, and something forgotten without ids couldn't be brought back.
 */
function isMemoryPages(b: unknown): b is MemoryPages {
  const isTextOrNone = (v: unknown): boolean => v === undefined || isString(v);
  const isSentence = (v: unknown): boolean =>
    isRecord(v) && isTextOrNone(v.text) && isListOf(v.memories, isPageMemory) && v.memories.length > 0;
  const isThing = (v: unknown): boolean =>
    isRecord(v) &&
    isString(v.id) &&
    isString(v.name) &&
    typeof v.over === 'boolean' &&
    isListOf(v.sentences, isSentence) &&
    isListOf(v.more, isPageMemory);
  const isTopic = (v: unknown): boolean =>
    isRecord(v) && isString(v.id) && isString(v.name) && isListOf(v.things, isThing) && isListOf(v.told, isPageMemory);
  const isForgotten = (v: unknown): boolean =>
    isRecord(v) &&
    isString(v.at) &&
    isListOf(v.ids, isString) &&
    v.ids.length > 0 &&
    isTextOrNone(v.thing) &&
    isTextOrNone(v.text) &&
    (v.memory === undefined || isPageMemory(v.memory));
  return (
    isRecord(b) &&
    typeof b.shared === 'boolean' &&
    typeof b.canChange === 'boolean' &&
    (b.sorting === 'idle' || b.sorting === 'working' || b.sorting === 'stopped') &&
    isCount(b.total) &&
    isCount(b.unsorted) &&
    isListOf(b.topics, isTopic) &&
    isListOf(b.forgotten, isForgotten)
  );
}

/**
 * What a person is told when the safety check blocks part of their
 * Instructions (422 `content-refused`). One fixed sentence: the scanner's own
 * reason is not part of the wire, and the editor puts its "We could not save
 * that, so nothing changed." in front of it.
 */
export const INSTRUCTIONS_REFUSED =
  'Part of this looks like something we block — like telling the agent to ignore its rules, sending passwords or keys somewhere, or hidden characters. Reword that part and try again.';

/** The two Instructions refusals a person can act on; `null` for any other. */
async function instructionsRefusal(agentId: string, res: Response): Promise<Error | null> {
  const route = `/api/workspace/agents/${encodeURIComponent(agentId)}/memory/rules`;
  if (res.status === 422) return new HttpError(route, 422, INSTRUCTIONS_REFUSED);
  if (res.status === 400) {
    try {
      const b = (await res.json()) as { error?: unknown; detail?: unknown };
      if (b.error === 'invalid-body' && typeof b.detail === 'string' && b.detail !== '') {
        return new HttpError(route, 400, b.detail);
      }
    } catch {
      // not JSON — not a refusal we can word.
    }
  }
  return null;
}

async function req<T>(
  path: string,
  init?: {
    method?: string;
    body?: unknown;
    /**
     * Opt in to wording a refusal itself: called with a copy of a non-ok
     * response, it returns the error to throw, or `null` to leave the
     * `WorkspaceApiError` it always was. Only a route whose refusals a person
     * can act on passes it (the Instructions Save, TASK-989): for every other
     * call a non-ok status stays a bare `WorkspaceApiError`, and its body is
     * never read.
     */
    refusal?: (res: Response) => Promise<Error | null>;
    /**
     * Opt in to a deadline (TASK-937): the whole request (the fetch, the
     * `storageFull` read, the body) gives up after this many ms with a
     * `RequestTimeoutError`. Without it there is none, as before.
     */
    timeoutMs?: number;
    /** `no-store` for a read asked for again while it is out: browsers let the same cacheable reads go one by one. */
    cache?: RequestCache;
  },
): Promise<T> {
  const send = async (signal?: AbortSignal): Promise<T> => {
    const res = await httpFetch(`/api/workspace${path}`, {
      method: init?.method ?? 'GET',
      ...(init?.method !== undefined && init.method !== 'GET'
        ? { headers: writeHeaders }
        : {}),
      ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      ...(init?.cache === undefined ? {} : { cache: init.cache }),
      ...(signal === undefined ? {} : { signal }),
    });
    if (!res.ok) {
      if (init?.refusal !== undefined) {
        const refused = await init.refusal(res.clone());
        if (refused !== null) throw refused;
      }
      throw new WorkspaceApiError(path, res.status);
    }
    return (await res.json()) as T;
  };
  return init?.timeoutMs === undefined
    ? send()
    : withRequestTimeout(`/api/workspace${path}`, init.timeoutMs, send);
}

/** Slice 3 — one key an Add saves on the agent: the slot's name and the key itself. */
export interface AgentConnectorKey {
  slot: string;
  payload: string;
}

/**
 * Slice 3 — the attach refusals the Add subview words itself. Only these
 * codes are kept off a refusal's body; anything else reads as `undefined`.
 */
export const ATTACH_REFUSAL_CODES = [
  'connector-needs-sign-in',
  'connector-needs-key',
  'connector-needs-shared-key',
  'already-attached',
  'keys-not-accepted',
  // SIGNINS-7 — the vault's store question said no: not the one live
  // connector with this id (e.g. a duplicate id, which fails closed).
  'agent-store-refused',
] as const;
export type AttachRefusalCode = (typeof ATTACH_REFUSAL_CODES)[number];

/** A refused (or unreachable — status 0) `attachConnector`. */
export class AttachConnectorError extends WorkspaceApiError {
  readonly code: AttachRefusalCode | undefined;

  constructor(route: string, status: number, code?: unknown) {
    super(route, status);
    this.name = 'AttachConnectorError';
    this.code =
      typeof code === 'string' && (ATTACH_REFUSAL_CODES as readonly string[]).includes(code)
        ? (code as AttachRefusalCode)
        : undefined;
  }
}

/**
 * TASK-813 / slice 3 — the agent-key refusals a person can act on (the
 * rail's Add key). The server decides who may: a team agent's team admin, a
 * personal agent's owner.
 */
export const AGENT_KEY_FORBIDDEN = 'Only someone who manages this agent can add its key.';
/**
 * One 409 (`agent-key-unavailable`) answers the cases the server does not
 * tell apart: the connector spends the workspace's key, or the vault would
 * not let this agent hold a key for it (e.g. it is no longer on the agent,
 * or its id is a duplicate that fails closed). Every connector is shared
 * (slice 7), so there is no sharing setting to point a person at.
 */
export const AGENT_KEY_UNAVAILABLE =
  'This agent can’t have its own key for this connector. It may use your workspace’s key, or it may no longer be on this agent. Ask a workspace admin.';
export const AGENT_KEY_INVALID = 'That key didn’t look right. Check it and paste it again.';

/** UTF-8 → base64, same encoding the credentials routes take. */
function utf8Base64(s: string): string {
  let bin = '';
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
  return btoa(bin);
}

/**
 * The sentence for a refused agent-key save, or `undefined` for the generic
 * per-status copy. Only the `error` code is read — never rendered — so an
 * unexpected body can't put anything on screen.
 */
async function agentKeyRefusal(res: Response): Promise<string | undefined> {
  if (res.status === 403) return AGENT_KEY_FORBIDDEN;
  if (res.status === 409) return AGENT_KEY_UNAVAILABLE;
  if (res.status !== 400) return undefined;
  try {
    const body = (await res.json()) as { error?: unknown } | null;
    return body?.error === 'invalid-key' ? AGENT_KEY_INVALID : undefined;
  } catch {
    return undefined;
  }
}

export interface RouteProposal {
  agentId: string;
  agentName: string;
  why: string;
  confident: boolean;
}

export interface SendMessageInput {
  agentId: string;
  /** `null` starts a new conversation — the server mints the row and the id. */
  conversationId: string | null;
  text: string;
  /**
   * Server-minted attachment ids from `POST /api/attachments`, in the order the
   * user picked them. Each becomes one `attachment_ref` block alongside the
   * text block — the SAME block chat's transport produces from
   * `ax://attachment/<id>`, built through the one shared `attachmentRefBlock`
   * so the two surfaces cannot drift into two spellings of one wire shape.
   * Omitted / empty = a plain text-only send, byte-identical to before.
   */
  attachmentIds?: readonly string[];
}

export interface StreamHandlers {
  /**
   * Reattaching to a turn this page did not start (it was reloaded mid-turn,
   * see `AgentDetail.liveReqId`). The turn may have ended between the read
   * that named it and this open, so a 404 on the FIRST open is "it finished",
   * not a failure: `onDone`, and the re-read draws the stored answer.
   */
  resume?: boolean;
  /** One text delta. Called many times; concatenate in order. */
  onText: (chunk: string) => void;
  /** The turn ended normally. */
  onDone: () => void;
  /**
   * The agent called a tool (TASK-352). NON-TERMINAL — the turn carries on.
   *
   * Forwarded as the fields a step row is built from and NOT as the frame:
   * `input` is model-authored and the panel has no renderer for it, so handing
   * it on would be reach nothing on this surface needs (invariant 5).
   * `activityPhrase` is the host-authored label; the caller falls back to the
   * stripped tool name when it is absent, which `lib/workspace-steps.ts` does
   * for both paths at once.
   *
   * `detail` is the ONE bounded line derived from that input (TASK-419) —
   * `stepDetail` runs HERE, at the edge, so the raw arguments stop at this
   * function exactly as they always have. Without it two `Bash` calls in a
   * turn draw two rows reading `Bash`. `skill` is the id of the skill the
   * call opens, taken from the input the same way (`stepSkill`).
   */
  onToolUse?: (call: {
    toolCallId: string;
    toolName: string;
    activityPhrase?: string | undefined;
    detail?: string | undefined;
    skill?: string | undefined;
  }) => void;
  /**
   * A tool call came back (TASK-352). NON-TERMINAL.
   *
   * `output` is deliberately dropped here. A step row says WHAT ran and how it
   * ended; the output is untrusted tool content and putting it on a surface
   * that has no renderer for it is how a raw blob ends up on screen.
   */
  onToolResult?: (result: {
    toolCallId: string;
    isError?: boolean | undefined;
    held?: boolean | undefined;
  }) => void;
  /**
   * The agent showed a visual (`show_visual`). NON-TERMINAL.
   *
   * Only the parsed RESULT leaves the reader: the artifact id and two fenced
   * labels. The tool's `html` input (model-authored markup) and the raw output
   * never do — the frame fetches the stored artifact by id, the same as after
   * a reload. Errored and held calls draw nothing, matching the reload path.
   */
  onVisual?: (visual: ThreadVisual) => void;
  /**
   * A publish call came back claiming an artifact id. A CLAIM: the caller
   * reads the card from the store before drawing it (lib/published-artifact).
   */
  onArtifactClaim?: (artifactId: string) => void;
  /**
   * The host's one-line summary of what the agent set out to do with a call
   * (`step-summary` frame). Never the reasoning it was written from.
   */
  onStepSummary?: (summary: { toolCallId: string; text: string }) => void;
  /**
   * Sandbox provisioning changed phase (`sandbox-starting` / `sandbox-ready`).
   *
   * OUT-OF-BAND and non-terminal. The caller shows it as a status line BEFORE
   * any content arrives and never after, which is the rule chat gates with
   * `ctx.contentSeen`. It is a stable backend-agnostic kind, never a pod name.
   */
  onPhase?: (phase: PhaseKind) => void;
  /**
   * The turn ended badly, or the stream dropped without a terminator.
   *
   * `hints` says what else the reason means, derived from the reason code here
   * so the code itself still never leaves this module. Absent when neither
   * applies:
   * - `opensConnectors` (TASK-796): a connector needs a sign-in, so the person
   *   fixes it on this agent's Connectors tab.
   * - `messageNotSaved` (TASK-1063): the turn was refused before the person's
   *   message was saved, so Resend sends their files again.
   */
  onError: (
    message: string,
    hints?: { opensConnectors?: true; messageNotSaved?: true },
  ) => void;
  /**
   * The agent stopped mid-turn to ask for something. NON-TERMINAL — the stream
   * stays open and the turn carries on parking for an answer.
   *
   * Carries the decision's id and its one-line summary, and nothing else: the
   * recorded call is model-authored and never rides this wire. The caller reads
   * the row back through `decisions()` and renders it from there, so the card in
   * the thread and the row in the queue are the same row rather than two
   * descriptions of it.
   */
  onDecisionRaised?: (raised: { decisionId: string; summary: string }) => void;
  /**
   * The agent hit a capability it does not have and is asking for it (TASK-350).
   *
   * NON-TERMINAL FOR THIS READER: more frames follow, and one of them is the
   * `done` that ends the turn. That is the whole of the claim, and it used to
   * say more — that the turn "is parked" and the rest of it follows once the
   * person answers, like a decision. For a `connector` that is not what
   * happens: `request_connector` returns to the model, the model says it has
   * asked, the turn ENDS, and the connector is there for the NEXT turn. Somebody has to start that
   * turn — `lib/workspace-resume.ts` (TASK-374) is who; the deleted chat UI's
   * own `resumeActions` → `regenerate()` made the same admission over there.
   *
   * Before this existed the frame was parsed and then dropped on the floor: the
   * reader handled `done`, `error`, text and `decisionRaised`, and a
   * `permissionRequest` fell through to `continue`. The wall still held — this
   * failed CLOSED, not open — but the person was never asked, so the turn
   * dead-ended with no path forward.
   *
   * Carries the request verbatim. It is public data by construction — a
   * hostname, an id, a name, an opaque sessionId — and never a secret: a key the
   * person types posts straight to the host credential store and reaches
   * neither the model nor the transcript.
   */
  onPermissionRequest?: (request: PermissionRequest) => void;
  /**
   * The agent offered this person a skill. NON-TERMINAL. Only the offer's id: what it
   * says is read over HTTP (`refreshSkillOffers`), so none of its words ride this wire.
   */
  onSkillOffer?: (offerId: string) => void;
  signal?: AbortSignal;
  /**
   * How long to wait before each same-reqId reconnect (TASK-27), and so how
   * many there are. Defaults to `STREAM_RECONNECT_DELAYS_MS`. Tests pass
   * zeros for speed, or `[]` to pin the single-body behaviour.
   */
  reconnectDelaysMs?: readonly number[];
}

/**
 * Back-off before each automatic reconnect of a dropped reply stream
 * (TASK-27): five tries over roughly fifteen seconds of a VISIBLE page. Time
 * spent hidden doesn't count — see `waitToReconnect`. The counter resets
 * whenever a reconnect brings new content, so a flaky-but-working connection
 * is never given up on.
 */
export const STREAM_RECONNECT_DELAYS_MS: readonly number[] = [500, 1000, 2000, 4000, 8000];

/**
 * Shown when the stream ends with no `done` and no `error` — the host bounced
 * or the network dropped mid-turn. Saying nothing would leave a spinner up
 * forever, which is the one outcome worse than an error line.
 *
 * Phrased as a DETAIL, not as a sentence. The surface writes its own one-line
 * prose ("That reply didn't finish…") and renders this underneath it. It used
 * to be a full instruction — "Send it again to pick up where we left off" —
 * which the caller then concatenated into its own instruction, producing three
 * sentences about one event that told the reader twice to do a thing the UI
 * now does with a Resend button.
 */
export const WORKSPACE_STREAM_LOST =
  'the reply stream ended without finishing';

/**
 * `attachment; filename="notes.md"` → `notes.md`.
 *
 * Deliberately not a general RFC 6266 parser. Its one caller now is the chat
 * attachment chip (`/api/files`): a /files download is named by the browser
 * itself (TASK-1022). That route uses the same sanitizer, whose output is
 * `[A-Za-z0-9._ -]` and therefore cannot contain the quote that ends this
 * match. A parser that handled continuations and `filename*=` would be a
 * bigger surface reading a string whose shape we already control.
 *
 * Taking the name from the SERVER rather than from the row that was clicked is
 * the point: a filename is agent-authored, the route already sanitized it once
 * for a header a newline can end, and re-deriving it here would be a second
 * sanitizer with a second set of rules.
 *
 * `null` when the header is absent or shaped differently than we produce it —
 * the caller supplies its own fallback rather than this inventing one.
 */
export function filenameFromContentDisposition(header: string | null): string | null {
  if (header === null) return null;
  const m = /filename="([^"]*)"/.exec(header);
  const name = m?.[1] ?? '';
  return name.length === 0 ? null : name;
}

/** The name a download gets when the server did not give it one. */
export const FALLBACK_SAVED_FILENAME = 'download';

/** `POST` to a decision, with no body — the id in the path is the whole request. */
function decisionPost<T>(id: string, action: string): Promise<T> {
  return req<T>(`/decisions/${encodeURIComponent(id)}/${action}`, {
    method: 'POST',
  });
}

let warnedRetiredGrant = false;

/**
 * Two cards an older server may still answer `/grants` with: the one that asked
 * for a skill (every agent has its people's skills now), and the one that
 * PROPOSED a connector (slice 2c), which is `kind:'connector'` like today's
 * card but has no `needs`. Both shapes are KNOWN and retired, so the row is
 * dropped (with one warning) rather than failing the whole read; a kind this
 * build has never heard of still fails it, as before.
 */
function dropRetiredGrants(body: unknown): unknown {
  if (!isRecord(body) || !Array.isArray(body.grants)) return body;
  const retired = (request: unknown): boolean =>
    isRecord(request) &&
    (request.kind === 'skill' || (request.kind === 'connector' && !isRenderableGrant(request)));
  const kept = body.grants.filter((g) => !(isRecord(g) && retired((g as { request?: unknown }).request)));
  if (kept.length === body.grants.length) return body;
  if (!warnedRetiredGrant) {
    warnedRetiredGrant = true;
    console.warn('[workspace] dropping retired skill and connector cards');
  }
  return { ...body, grants: kept };
}

export const workspaceApi = {
  board: () => req<BoardState>('/state'),

  /**
   * Everything still waiting on this person, across every agent they can reach.
   *
   * Deliberately unscoped and unpaginated. The queue is a list of things a human
   * has to answer; if it is ever long enough to need a page break, the product
   * has a much bigger problem than a missing cursor.
   */
  conversationDecisions: async (agentId: string, conversationId: string) => {
    const path = `/agents/${encodeURIComponent(agentId)}/conversations/${encodeURIComponent(conversationId)}/decisions`;
    const page = checkedRead<DecisionsPage>(path, await req<unknown>(path), b => isRecord(b) && Array.isArray(b.decisions) && b.decisions.every(isDecisionRecord));
    return { ...page, decisions: page.decisions.map(withReadableCheckIn) };
  },

  decisions: async () => {
    const body = await req<unknown>('/decisions');
    // Every ELEMENT too, not just the array. `undoSecondsLeft(d)` and
    // `d.conversationId` are read during render, so one null row in an
    // otherwise valid page crashes the same way a missing array does.
    const page = checkedRead<DecisionsPage>(
      '/decisions',
      body,
      (b) => isRecord(b) && Array.isArray(b.decisions) && b.decisions.every(isDecisionRecord),
    );
    return { ...page, decisions: page.decisions.map(withReadableCheckIn) };
  },

  /**
   * Every task this person owns, across the agents they can see (TASK-909).
   *
   * One producer, one read: the Tasks page groups and orders the rows itself.
   * Every element is checked, not just the arrays, for the reason `decisions()`
   * spells out: the page reads `row.task.status` during render, so one null
   * row would crash it.
   */
  tasks: async () => {
    const body = await req<unknown>('/tasks');
    const page = checkedRead<TasksResponse>('/tasks', body, isTasksResponse);
    return { ...page, tasks: page.tasks.map((row) => withReading(withRowDefaults(row))) };
  },

  /**
   * One task's own page (TASK-910). The server answers 404 for a task that
   * isn't there and for one that isn't the caller's, alike, so a stranger
   * can't learn that an id exists. A kind this page doesn't know reads as
   * stay-on-top (TASK-948), as the server reads one (`toTaskKind`), so a tab
   * left open across a deploy that adds a kind still opens the task under a
   * kind it has words for. Its steps are drawn for get-done only.
   */
  taskAgents: async () => {
    const path = '/tasks/agents';
    return checkedRead<{ agents: Array<{ agentId: string; agentName: string }> }>(path, await taskReq<unknown>(path), body =>
      isRecord(body) && Array.isArray(body.agents) && body.agents.every(agent => isRecord(agent) && isString(agent.agentId) && isString(agent.agentName)));
  },

  task: async (agentId: string, routineId: string) => {
    const path = taskPath(agentId, routineId);
    const body = await taskReq<unknown>(path);
    const detail = checkedRead<TaskDetail>(path, body, isTaskDetail);
    return { ...detail, kind: toTaskKind(detail.kind) };
  },

  /**
   * One check-in's read-only transcript (TASK-911). A 404 answers for a
   * check-in that isn't there and for one that isn't the caller's, alike.
   */
  taskCheckin: async (agentId: string, routineId: string, conversationId: string) => {
    const path = taskCheckinPath(agentId, routineId, conversationId);
    const body = await taskReq<unknown>(path);
    return checkedRead<TaskCheckin>(path, body, isTaskCheckin);
  },

  /**
   * Clear a task's agent notes (TASK-910). Only the task's owner may, and the
   * server decides that; a refusal is a 404. The answer is checked like
   * `forgetMemory`'s: "Notes cleared." is a claim, so it rests on the server
   * saying so.
   */
  clearTaskNotes: async (agentId: string, routineId: string) => {
    const path = `${taskPath(agentId, routineId)}/notes`;
    const body = await taskReq<unknown>(path, { method: 'DELETE' });
    return checkedRead<{ cleared: true }>(
      path,
      body,
      (v) => isRecord(v) && !Array.isArray(v) && v.cleared === true,
    );
  },

  /**
   * Reply to the agent about a task (TASK-931). The answer says what the
   * reply did about a check-in, and the box words its "Sent." line from it, so
   * an answer that doesn't say is a `WorkspaceShapeError`, not a guess. A
   * refusal or failure is a `WorkspaceApiError` carrying only the status.
   */
  sendTaskReply: async (
    agentId: string,
    routineId: string,
    input: { text: string; requestId: string },
  ) => {
    const path = `${taskPath(agentId, routineId)}/replies`;
    const body = await taskReq<unknown>(path, {
      method: 'POST',
      body: { text: input.text, requestId: input.requestId },
    });
    return checkedRead<TaskReplyResponse>(path, body, isTaskReplyResponse);
  },

  /**
   * Mark a task done (TASK-950). Only its owner, while they manage the
   * agent's tasks, may: the server answers anyone else with the page's 404,
   * and an owner who may not with a 403. The press's `requestId` makes a retry safe: the
   * same one again answers done without finishing the task twice. "Done." is
   * a claim, so an answer that doesn't say so is a `WorkspaceShapeError`, not
   * a guess; a refusal or failure is a `WorkspaceApiError` carrying only the
   * status.
   */
  completeTask: async (
    agentId: string,
    routineId: string,
    input: { requestId: string },
  ) => {
    const path = `${taskPath(agentId, routineId)}/complete`;
    const body = await taskReq<unknown>(path, {
      method: 'POST',
      body: { requestId: input.requestId },
    });
    return checkedRead<TaskCompleteResponse>(
      path,
      body,
      (v) => isRecord(v) && !Array.isArray(v) && v.done === true,
    );
  },

  /**
   * Not yet, or Reopen a Done task, with a reply (TASK-950): a reply that also
   * takes back the agent's claim, or runs a Done task again. It answers what
   * the reply did about a check-in, as `sendTaskReply` does, and fails the
   * same ways; reopening a Done task without `edit` is a 403. Mint a fresh
   * `requestId` for each press: one an earlier reply used answers `replayed`
   * and reopens nothing.
   */
  reopenTask: async (
    agentId: string,
    routineId: string,
    input: { text: string; requestId: string },
  ) => {
    const path = `${taskPath(agentId, routineId)}/reopen`;
    const body = await taskReq<unknown>(path, {
      method: 'POST',
      body: { text: input.text, requestId: input.requestId },
    });
    return checkedRead<TaskReplyResponse>(path, body, isTaskReplyResponse);
  },

  /**
   * Change a get-done task's steps (TASK-949). The answer is the steps as they
   * are after the change, and the page swaps them in, so one that doesn't read
   * as steps is a `WorkspaceShapeError`, not a guess. A refusal or failure is
   * a `WorkspaceApiError` carrying only the status.
   */
  setTaskSteps: async (
    agentId: string,
    routineId: string,
    input: { requestId: string; ops: RoutineStepOp[] },
  ) => {
    const path = `${taskPath(agentId, routineId)}/steps`;
    const body = await taskReq<unknown>(path, {
      method: 'POST',
      body: { requestId: input.requestId, ops: input.ops },
    });
    return checkedRead<TaskStepsResponse>(path, body, isTaskStepsResponse);
  },

  /**
   * Set a get-done task's finish date, or remove it with null (TASK-951). The
   * answer carries the date as the host counts it (`daysLeft`), and the page
   * shows that, so an answer that doesn't say is a `WorkspaceShapeError`.
   * Setting the same date twice is the same write, so a retry is safe. A
   * refusal or failure is a `WorkspaceApiError` carrying only the status.
   *
   * `timeZone` is the browser's own zone (`browserTimeZone`), passed with a
   * date the person picked, and null on Remove date or when the browser can't
   * tell (TASK-955). It travels only when it is text, and the host keeps it
   * beside the date to count the days in when the task has no zone of its
   * own. It never comes back.
   */
  setTaskFinishBy: async (
    agentId: string,
    routineId: string,
    finishBy: string | null,
    timeZone: string | null,
  ) => {
    const path = `${taskPath(agentId, routineId)}/finish-by`;
    const body = await taskReq<unknown>(path, {
      method: 'PUT',
      body: timeZone === null ? { finishBy } : { finishBy, timeZone },
    });
    return checkedRead<TaskFinishByResponse>(
      path,
      body,
      (v) =>
        isRecord(v) && !Array.isArray(v) && 'finishBy' in v && (v.finishBy === null || isTaskFinishBy(v.finishBy)),
    );
  },

  /**
   * Copy a task into a paused one of the person's own (TASK-953). The request
   * id is the press's: asking again with the same id answers the same copy, so
   * a press whose answer never came is safe to retry. The answer is the copy's
   * id and the page opens it, so one that doesn't say is a
   * `WorkspaceShapeError`, not a guess. A refusal or failure is a
   * `WorkspaceApiError` carrying only the status.
   */
  duplicateTask: async (agentId: string, routineId: string, input: { requestId: string }) => {
    const path = `${taskPath(agentId, routineId)}/duplicate`;
    const body = await taskReq<unknown>(path, { method: 'POST', body: { requestId: input.requestId } });
    return checkedRead<TaskDuplicateResponse>(
      path,
      body,
      (v) => isRecord(v) && !Array.isArray(v) && typeof v.routineId === 'string' && v.routineId !== '',
    );
  },

  approveDecision: async (id: string, approvalScope?: 'once' | 'agent-routines') =>
    withReadableAnswer(
      await req<ApproveResult>(`/decisions/${encodeURIComponent(id)}/approve`, { method: 'POST', ...(approvalScope === undefined ? {} : { body: { approvalScope } }) }),
    ),
  dismissDecision: async (id: string) =>
    withReadableAnswer(await decisionPost<DismissResult>(id, 'dismiss')),
  undoDecision: async (id: string) =>
    withReadableAnswer(await decisionPost<UndoResult>(id, 'undo')),

  /**
   * Every pending capability grant waiting on this person (TASK-373) — the
   * read-back that lets a grant survive the stream it arrived on. The server
   * answers only the caller's own rows (scoping ran when the card was
   * buffered), so there are no parameters to pass and none to get wrong.
   *
   * Deliberately unpaginated, like `decisions()`: the set is bounded by the
   * per-conversation card cap and holds only PENDING grants.
   */
  grants: async () => {
    const body = dropRetiredGrants(await req<unknown>('/grants'));
    // Same shape guard as the queue read, at the boundary the two share: what
    // must never happen is a malformed body being mistaken for an empty list.
    // `request`, `conversationId` and `agentId` are checked because the merge
    // in WorkspaceShell dereferences exactly those three — one wrong row there
    // throws inside the mount effect, and a throw a person cannot see or fix
    // is worse than a read that fails loudly. `agentId` joined the list when
    // TASK-351 started READING it: an `undefined` there would be typed as a
    // `string`, match no route, and silently cost the grant its thread.
    //
    // `request` is checked for its DISCRIMINANT and not merely for being an
    // object: `{}`, or a kind this build has never heard of, gets no key out of
    // `grantKey` and no fields out of `GrantRow`, and the resulting throw lands
    // in the workspace's `ErrorBoundary` — which takes every legible grant and
    // decision down with the one unreadable row. `isRenderableGrant` is the
    // store's own answer to "can we draw this?" — the discriminant, the id that
    // becomes the key, and the two collections the row ITERATES — borrowed
    // rather than copied so the wire and the store cannot drift about it.
    //
    // (The store refuses an unknown kind as well, which is what covers the SSE
    // stream — that path has no shape guard at all. Here it is a WHOLE-page
    // failure on purpose — except for the one RETIRED card, which
    // `dropRetiredGrants` takes out first (slice 2c): a server answering `/grants` with a row we cannot
    // read is news about the server, and the mount path already knows how to
    // say "I could not check" without pretending the day is empty.)
    return checkedRead<GrantsPage>(
      '/grants',
      body,
      (b) =>
        isRecord(b) &&
        Array.isArray(b.grants) &&
        b.grants.every(
          (g) =>
            isRecord(g) &&
            typeof (g as { conversationId?: unknown }).conversationId === 'string' &&
            typeof (g as { agentId?: unknown }).agentId === 'string' &&
            isRenderableGrant((g as { request?: unknown }).request),
        ),
    );
  },

  /**
   * What this person's agents changed about themselves with `update_identity`
   * in the last week (TASK-990). No parameters: the server answers only for
   * the caller. Every row must carry the three fields Today draws from —
   * `agentId`, a known `section`, a string `changedAt` — or the read is a
   * `WorkspaceShapeError`, never a half-readable list.
   */
  selfChanges: async () =>
    checkedRead<SelfChangesResponse>(
      '/self-changes',
      await req<unknown>('/self-changes'),
      isSelfChangesResponse,
    ),

  /** One row, re-read by id. See `DecisionRead` for why this exists. */
  decision: async (id: string) => {
    const path = `/decisions/${encodeURIComponent(id)}`;
    const body = await req<unknown>(path);
    /*
      The ROW has to be there, not merely the key.

      An earlier version of this let `{decision: null}` through, on the theory
      that a null row means "it's gone, which is news". It is not: `resolvedOrGone`
      on the server 404s for a missing row and says so in its own comment —
      "404, never a 200 carrying `decision: null` … the client would apply it
      over the row the person is looking at". `DecisionRead.decision` is
      non-nullable to match, so TypeScript could not have caught the null either.

      The only consumer is the undo-window poll, which hands the result straight
      to `applyPolledRow` — typed `(row: Decision)`, reading `row.id` inside a
      `setDecisions` updater. A null there throws during render — before
      TASK-273's per-surface boundaries that unmounted the whole chat surface:
      exactly the failure this guard exists to stop, just moved one route over.
    */
    const read = checkedRead<DecisionRead>(
      path,
      body,
      (b) => isRecord(b) && isDecisionRecord(b.decision),
    );
    return { ...read, decision: withReadableCheckIn(read.decision) };
  },

  /**
   * One agent's panel. `conversationId` reads that conversation instead of
   * the agent's most recent one — a chat picked from the sidebar.
   * The server re-checks ownership of that id and 404s a conversation that is
   * not this agent's, so a stale id in the rail can never render someone
   * else's transcript.
   *
   * It gives up after `AGENT_READ_TIMEOUT_MS`, as an ordinary failed read, and sooner when `holdsSend`.
   */
  agent: (id: string, conversationId?: string, { holdsSend = false }: { holdsSend?: boolean } = {}) =>
    req<AgentDetail>(
      `/agents/${encodeURIComponent(id)}` +
        (conversationId === undefined
          ? ''
          : `?conversationId=${encodeURIComponent(conversationId)}`),
      { timeoutMs: holdsSend ? HELD_SEND_READ_TIMEOUT_MS : AGENT_READ_TIMEOUT_MS, cache: 'no-store' },
    ),

  /**
   * One path in the agent's files — its cwd and HOME.
   *
   * One call for both a directory listing and a file body, because the server
   * is the one that knows which a path is.
   *
   * `relPath` is encoded WHOLE — slashes included — so the server receives one
   * splat and decodes it exactly once. Encoding per-segment would leave real
   * slashes on the wire and let `a/../b` and `a%2F..%2Fb` reach the same read
   * down two different paths.
   */
  userFiles: (agentId: string, relPath: string) =>
    req<UserFilesAnswer>(
      `/agents/${encodeURIComponent(agentId)}/user-files` +
        (relPath === '' ? '' : `/${encodeURIComponent(relPath)}`),
    ),

  /**
   * Whether one file in the agent's files would download, and the address to
   * download it from (TASK-1022).
   *
   * The sibling of `userFiles` above, which answers with a file's TEXT and
   * says when it could not: `clipped: 'binary'` for a PDF, a clipped head for
   * a long one. This is the way to the file itself, but it does not fetch the
   * file. The caller hands the address it returns to the browser
   * (`saveFromUrl`), whose own download streams the file to disk.
   *
   * It only ASKS, with `?probe=1`: the route runs every check a download
   * makes before its first byte and answers 200 instead of the bytes. A
   * refusal becomes a `WorkspaceApiError` carrying its status, so the caller
   * can tell "too big to send" from "not there any more" and write a
   * different sentence for each, in the page, where the browser's download
   * bar could only have said that it failed.
   *
   * A yes's body is never read: nothing of the file comes into the tab. A
   * refusal's small JSON body is read for its `error` code alone, because a
   * 503 can be the storage or the safe-copy worker and only the code says
   * which; the body is never shown (`refusalCode`).
   *
   * `path` is encoded WHOLE — slashes included — for exactly the reason
   * `userFiles` gives: the server receives one splat segment and decodes it
   * exactly once. It is also why the address handed back is always this
   * route: an agent-authored key cannot give it a scheme, a host, a query or
   * a fragment, because every `/`, `?` and `#` in the key is encoded inside
   * its last segment.
   */
  probeFileDownload: async (agentId: string, path: string): Promise<string> => {
    const route =
      `/agents/${encodeURIComponent(agentId)}/download/user-files/` +
      encodeURIComponent(path);
    const res = await httpFetch(`/api/workspace${route}?probe=1`);
    if (!res.ok) throw new WorkspaceApiError(route, res.status, await refusalCode(res));
    // The yes is all we need. Cancel the rest: a host too old to know
    // `?probe` would be sending the whole file into a body nobody reads.
    void res.body?.cancel().catch(() => undefined);
    return `/api/workspace${route}`;
  },

  /**
   * The right-hand rail: what it is doing, what it may do alone, what you
   * granted it, and this week's numbers (AW-14).
   *
   * A read of its own rather than a field on `agent()`, for the reason the feed
   * and the queue got their own routes: one collection, one producer. It also
   * means the security claim can be refreshed on demand — after a revoke, say —
   * without re-reading a whole conversation transcript to do it.
   */
  rail: (agentId: string) =>
    req<AgentRailData>(`/agents/${encodeURIComponent(agentId)}/rail`),

  /** The agent's artifacts, as the server sends them. A body we cannot read is a failed read. */
  artifacts: async (agentId: string) => {
    const path = `/agents/${encodeURIComponent(agentId)}/artifacts`;
    const parsed = ArtifactListSchema.safeParse(await req<unknown>(path));
    if (!parsed.success) throw new WorkspaceShapeError(path);
    return parsed.data.artifacts;
  },

  artifact: async (artifactId: string) => {
    const path = `/artifacts/${encodeURIComponent(artifactId)}`;
    const parsed = ArtifactDetailBodySchema.safeParse(await req<unknown>(path));
    if (!parsed.success) throw new WorkspaceShapeError(path);
    return parsed.data.artifact;
  },

  /** A text preview of one version (markdown and plain text only). */
  artifactText: async (artifactId: string, version: number) => {
    const path = `/artifacts/${encodeURIComponent(artifactId)}/versions/${version}/text`;
    const parsed = ArtifactTextSchema.safeParse(await req<unknown>(path));
    if (!parsed.success) throw new WorkspaceShapeError(path);
    return parsed.data;
  },

  /** A short-lived address to view or download one version. */
  artifactToken: async (
    artifactId: string,
    version: number,
    purpose: ArtifactTokenPurpose,
    /** The look to match, for a view of an HTML page: its `--ax-*` colors follow the app. */
    theme?: 'light' | 'dark',
  ) => {
    const path = `/artifacts/${encodeURIComponent(artifactId)}/versions/${version}/token`;
    const parsed = ArtifactTokenSchema.safeParse(
      await req<unknown>(path, { method: 'POST', body: theme === undefined ? { purpose } : { purpose, theme } }),
    );
    if (!parsed.success) throw new WorkspaceShapeError(path);
    return parsed.data;
  },

  renameArtifact: async (artifactId: string, title: string) => {
    const path = `/artifacts/${encodeURIComponent(artifactId)}`;
    const parsed = ArtifactSummaryBodySchema.safeParse(
      await req<unknown>(path, { method: 'PATCH', body: { title } }),
    );
    if (!parsed.success) throw new WorkspaceShapeError(path);
    return parsed.data.artifact;
  },

  restoreArtifact: async (artifactId: string, version: number) => {
    const path = `/artifacts/${encodeURIComponent(artifactId)}/restore`;
    const parsed = ArtifactSummaryBodySchema.safeParse(
      await req<unknown>(path, { method: 'POST', body: { version } }),
    );
    if (!parsed.success) throw new WorkspaceShapeError(path);
    return parsed.data.artifact;
  },

  /** Share link: turn on, off, or rotate. `shareCode` is a capability; never log it. */
  setArtifactLink: async (artifactId: string, action: ArtifactLinkAction) => {
    const path = `/artifacts/${encodeURIComponent(artifactId)}/link`;
    const parsed = ArtifactShareCodeSchema.safeParse(
      await req<unknown>(path, { method: 'POST', body: { action } }),
    );
    if (!parsed.success) throw new WorkspaceShapeError(path);
    return parsed.data.shareCode;
  },

  deleteArtifact: async (artifactId: string): Promise<void> => {
    const path = `/artifacts/${encodeURIComponent(artifactId)}`;
    const res = await httpFetch(`/api/workspace${path}`, { method: 'DELETE', headers: writeHeaders });
    if (!res.ok) throw new WorkspaceApiError(path, res.status);
  },

  /** Where Download all lives: a root-relative route, for an `<a href>`. */
  artifactsDownloadAllUrl: (agentId: string): string =>
    `/api/workspace/agents/${encodeURIComponent(agentId)}/artifacts/download-all`,

  /**
   * Ask Download all whether it would start (`?probe=1`, the TASK-1022
   * pattern): the same refusals as the real download, answered before the
   * browser is handed anything. Resolves to the route to hand the browser;
   * a refusal throws `ArtifactsDownloadRefused`, carrying the server's own
   * sentence when it sent one.
   */
  probeArtifactsDownload: async (agentId: string): Promise<string> => {
    const route = `/agents/${encodeURIComponent(agentId)}/artifacts/download-all`;
    const res = await httpFetch(`/api/workspace${route}?probe=1`);
    if (!res.ok) {
      let serverMessage: string | null = null;
      try {
        const body: unknown = await res.json();
        if (typeof body === 'object' && body !== null && 'message' in body && typeof body.message === 'string') {
          serverMessage = body.message;
        }
      } catch {
        // not JSON: the status alone will pick the sentence
      }
      throw new ArtifactsDownloadRefused(route, res.status, serverMessage);
    }
    return `/api/workspace${route}`;
  },

  /**
   * Take back one grant.
   *
   * `ref` is the object the rail handed out, echoed back unchanged. The client
   * never builds one and never parses a row's display text to find its target.
   *
   * `revoked: false` means the grant was already gone — a refusal, not a
   * failure, and the caller reports it as one.
   */
  revokeGrant: (agentId: string, ref: GrantRef) =>
    req<{ revoked: boolean }>(
      `/agents/${encodeURIComponent(agentId)}/grants/revoke`,
      { method: 'POST', body: { ref } },
    ),

  /**
   * The Connectors tab's "Other abilities" switches (TASK-738).
   *
   * One switch per write, and the answer is the state the server re-read
   * after writing — the switch draws that, never what it asked for.
   */
  abilities: (agentId: string) =>
    req<AgentAbilitiesRead>(`/agents/${encodeURIComponent(agentId)}/abilities`),

  setAbility: (agentId: string, ability: AgentAbility, enabled: boolean) =>
    req<AgentAbilitiesRead>(`/agents/${encodeURIComponent(agentId)}/abilities`, {
      method: 'PUT',
      body: { ability, enabled } satisfies AgentAbilityWrite,
    }),

  /**
   * The Connectors tab's list (TASK-739): every connector this agent can use,
   * whatever brought it there.
   */
  connectors: (agentId: string) =>
    req<AgentConnectorsRead>(`/agents/${encodeURIComponent(agentId)}/connectors`),

  /**
   * Add one connector to this agent (TASK-740, the rail's Add subview).
   * Atomic server-side, and it copies the connector's tool defaults onto the
   * agent. Never for a sign-in connector (409 `connector-needs-sign-in`: its
   * sign-in callback adds it).
   *
   * Slice 3 — a per-agent key connector's keys ride in THIS request (`keys`,
   * every slot): the server saves them on the agent and attaches, or neither.
   * A shared-key or no-auth Add passes no `keys`, and then the body has no
   * `keys` field at all — an empty array counts as present and is refused.
   *
   * Not `req()`: a secret may ride in this body, so a transport exception is
   * replaced by a bare status-0 error (the original may carry request
   * details), and nothing here logs anything but the route and status. A
   * refusal carries its status and, if it is one the Add subview words
   * itself, its `code` — never the server's text.
   */
  attachConnector: async (
    agentId: string,
    connectorId: string,
    keys?: ReadonlyArray<AgentConnectorKey>,
  ): Promise<AgentConnectorAttached> => {
    const route = `/agents/${encodeURIComponent(agentId)}/connectors`;
    const body =
      keys === undefined
        ? { connectorId }
        : {
            connectorId,
            keys: keys.map((k) => ({ slot: k.slot, payloadB64: utf8Base64(k.payload) })),
          };
    let res: Response;
    try {
      res = await httpFetch(`/api/workspace${route}`, {
        method: 'POST',
        headers: writeHeaders,
        body: JSON.stringify(body),
      });
    } catch {
      throw new AttachConnectorError(route, 0);
    }
    if (!res.ok) {
      console.warn(`[workspace] POST ${route} → ${res.status}`);
      let code: unknown;
      try {
        code = ((await res.json()) as { error?: unknown } | null)?.error;
      } catch {
        code = undefined;
      }
      throw new AttachConnectorError(route, res.status, code);
    }
    return (await res.json()) as AgentConnectorAttached;
  },

  /**
   * "Remove from <agent>". The server decides what removing means for this
   * connector's source; the browser only names the connector.
   */
  removeConnector: (agentId: string, connectorId: string) =>
    req<AgentConnectorRemoved>(
      `/agents/${encodeURIComponent(agentId)}/connectors/${encodeURIComponent(connectorId)}`,
      { method: 'DELETE' },
    ),

  /**
   * TASK-813 / slice 3 — the rail's Add key: save this agent's own key for
   * one slot (`PUT …/connectors/:connectorId/key`). Only whoever may choose
   * the agent's account may — a team agent's team admin, a personal agent's
   * owner; the server decides. Saving over a saved key replaces it.
   *
   * Not `req()`: a secret rides in this body, so a transport exception is
   * replaced by a bare `HttpError` (the original may carry request details),
   * and nothing here logs anything but the route and status. A refusal wears
   * {@link agentKeyRefusal}'s sentence.
   */
  setAgentKey: async (
    agentId: string,
    connectorId: string,
    slot: string,
    payload: string,
  ): Promise<void> => {
    const url = `/api/workspace/agents/${encodeURIComponent(agentId)}/connectors/${encodeURIComponent(connectorId)}/key`;
    let res: Response;
    try {
      res = await httpFetch(url, {
        method: 'PUT',
        headers: writeHeaders,
        body: JSON.stringify({ slot, payloadB64: utf8Base64(payload) }),
      });
    } catch {
      throw new HttpError(url, 0);
    }
    if (res.ok) return;
    console.warn(`[workspace] PUT ${url.slice('/api/workspace'.length)} → ${res.status}`);
    throw new HttpError(url, res.status, await agentKeyRefusal(res));
  },

  /**
   * The connector details view (TASK-742): this agent's choice for each of
   * the connector's tools, and the loosest choice the admin allows.
   * `refresh` asks the server to check the connector again.
   */
  connectorTools: (agentId: string, connectorId: string, refresh = false) =>
    req<AgentConnectorToolsRead>(
      `/agents/${encodeURIComponent(agentId)}/connectors/${encodeURIComponent(connectorId)}/tools${refresh ? '?refresh=1' : ''}`,
    ),

  /** One tool at a time; the answer is the store's re-read state for it. */
  setToolVerdict: (
    agentId: string,
    connectorId: string,
    toolKey: string,
    verdict: AgentToolVerdict,
  ) =>
    req<AgentToolVerdictSaved>(
      `/agents/${encodeURIComponent(agentId)}/connectors/${encodeURIComponent(connectorId)}/tool-verdicts`,
      { method: 'PUT', body: { toolKey, verdict } satisfies AgentToolVerdictWrite },
    ),

  /**
   * Turn a pending grant down, durably (TASK-444).
   *
   * NOT the opposite of `revokeGrant` above: that takes back a grant that was
   * GIVEN, this records that one that was only ever ASKED FOR was refused. The
   * refusal has to be durable because the question is: `GET /grants` re-reads
   * the pending cards on every workspace mount, so a "Not now" the server never
   * heard about comes straight back on the next reload.
   *
   * It is a DEFERRAL, not a dismissal — the marker suppresses the replay, and a
   * grant the agent raises again afterwards outranks it and comes back. That is
   * why there is no `undeclineGrant` to pair with this: nothing needs undoing,
   * because a genuine new need already undoes it.
   *
   * `host` grants never come here. They are turn-scoped and the server does not
   * enumerate them, so a host refusal cannot be replayed and recording one would
   * wrongly answer a later session's question in advance — hence `kind` is
   * `connector` rather than the full `PermissionRequest['kind']`.
   *
   * No storage key and no timestamp on the wire (invariant 1): the three ids are
   * product vocabulary, and the server stamps the instant itself. The `agentId`
   * is checked against what is actually pending for the caller, so this cannot
   * be used to write markers for grants that are not theirs.
   *
   * Throws a `WorkspaceApiError` on anything non-2xx — 404 when that grant is
   * not pending (any more), 503 when this deployment has nowhere durable to
   * write it. Both are worth reporting: a refusal we failed to record is one
   * the person will be asked again.
   */
  declineGrant: (agentId: string, kind: 'connector', subjectId: string) =>
    req<{ declined: boolean }>('/grants/decline', {
      method: 'POST',
      body: { agentId, kind, subjectId },
    }),

  /**
   * Save the agent's Instructions (AW-13; an `@ax/agents` row since TASK-989).
   *
   * Named for what it can write: the one section of the agent's identity record
   * that people write and the agent cannot — which is what makes "your
   * instructions are kept word for word" something we are allowed to say.
   *
   * Two refusals are worded here because a person can act on them. A 422
   * (`content-refused`: the safety check blocked part of the text) rejects with
   * an `HttpError` whose message is `INSTRUCTIONS_REFUSED`. A 400 `invalid-body`
   * that carries the store's own sentence (over the length cap) rejects with
   * that sentence. Any other failure is the `WorkspaceApiError` it always was.
   */
  saveRules: (agentId: string, body: string) =>
    req<{ saved: true; body: string }>(
      `/agents/${encodeURIComponent(agentId)}/memory/rules`,
      { method: 'PUT', body: { body }, refusal: (res) => instructionsRefusal(agentId, res) },
    ),

  recallMemory: (agentId: string, input: FactRecallQuery) =>
    req<unknown>(`/agents/${encodeURIComponent(agentId)}/memory/recall`, {
      method: 'POST',
      body: input,
    }).then((body) =>
      checkedRead<FactMemoryPage>(
        `/agents/${encodeURIComponent(agentId)}/memory/recall`,
        body,
        isFactMemoryPage,
      ),
    ),

  rememberMemory: (
    agentId: string,
    input: { about: string; relation: string; value: string; when?: string },
  ) =>
    req<unknown>(`/agents/${encodeURIComponent(agentId)}/memory/remember`, {
      method: 'POST',
      body: input,
    }).then((body) =>
      checkedRead<{ id: string }>(
        `/agents/${encodeURIComponent(agentId)}/memory/remember`,
        body,
        (v): v is { id: string } =>
          isRecord(v) && !Array.isArray(v) && typeof v.id === 'string' && v.id.trim() !== '',
      ),
    ),

  /**
   * Says what is right instead of the memories in `ids`. `saved` is the new
   * memory in place of them, or one for each thing they are about, and all
   * that `uncorrectMemory` needs. A label typed before the value is left out,
   * so its `value` is what to show. A 409 means that one of them isn't in use
   * any more.
   */
  correctMemory: (agentId: string, input: { ids: string[]; value: string }) =>
    req<unknown>(`/agents/${encodeURIComponent(agentId)}/memory/correct`, {
      method: 'POST',
      body: input,
    }).then((body) =>
      checkedRead<{ saved: CorrectedMemory[] }>(
        `/agents/${encodeURIComponent(agentId)}/memory/correct`,
        body,
        (v) => isRecord(v) && !Array.isArray(v) && areCorrectedMemories(v.saved),
      ),
    ),

  /** A 409 means that nothing was forgotten: one of them was replaced since it was read. */
  forgetMemory: (agentId: string, ids: string[]) =>
    req<unknown>(`/agents/${encodeURIComponent(agentId)}/memory/forget`, {
      method: 'POST',
      body: { ids },
    }).then((body) =>
      checkedRead<{ forgotten: true }>(
        `/agents/${encodeURIComponent(agentId)}/memory/forget`,
        body,
        (v): v is { forgotten: true } =>
          isRecord(v) && !Array.isArray(v) && v.forgotten === true,
      ),
    ),

  /**
   * What this agent knows, by topic and by thing. Only for a page that is
   * open: reading can start a sort, which the person who asks pays for.
   * `sorting: 'working'` means more to come, so ask again.
   */
  readMemoryPages: (agentId: string) => {
    const path = `/agents/${encodeURIComponent(agentId)}/memory/pages`;
    return req<unknown>(path).then((body) => checkedRead<MemoryPages>(path, body, isMemoryPages));
  },

  /**
   * Forgets everything about one thing on the pages, by its id there. `ids` is
   * all it closed, for `unforgetMemory`. A 400 also means that the thing isn't
   * on the page any more.
   */
  forgetMemoryThing: (agentId: string, thing: string) => {
    const path = `/agents/${encodeURIComponent(agentId)}/memory/forget-thing`;
    return req<unknown>(path, { method: 'POST', body: { thing } }).then((body) =>
      checkedRead<{ ids: string[] }>(path, body, (v) => isRecord(v) && isListOf(v.ids, isString)),
    );
  },

  /**
   * The Forget receipt's Undo (TASK-630), and of `forgetMemoryThing`: up to
   * 1000 ids. Brings the forgotten memories back as they were — same row, same
   * "saved by" — instead of re-saving them as the person. `restored` names the
   * ids that are in effect again.
   */
  unforgetMemory: (agentId: string, ids: string[]) =>
    req<unknown>(`/agents/${encodeURIComponent(agentId)}/memory/unforget`, {
      method: 'POST',
      body: { ids },
    }).then((body) =>
      checkedRead<{ restored: string[] }>(
        `/agents/${encodeURIComponent(agentId)}/memory/unforget`,
        body,
        (v): v is { restored: string[] } =>
          isRecord(v) &&
          !Array.isArray(v) &&
          Array.isArray(v.restored) &&
          v.restored.every((id) => typeof id === 'string'),
      ),
    ),

  /**
   * The Undo of `correctMemory` (TASK-634), and of a fix the agent made. Every
   * memory that was replaced comes back as it was. `undone: false` means there
   * was nothing to undo: it was already undone (a retry after a lost
   * response), a newer value has replaced it since, or the memory is not one
   * this caller may touch — deliberately indistinguishable.
   */
  uncorrectMemory: (agentId: string, input: { saved: readonly Pick<CorrectedMemory, 'id' | 'replaced'>[] }) =>
    req<unknown>(`/agents/${encodeURIComponent(agentId)}/memory/uncorrect`, {
      method: 'POST',
      // Without the values, which the server would refuse.
      body: { saved: input.saved.map(({ id, replaced }) => ({ id, replaced })) },
    }).then((body) =>
      checkedRead<{ undone: boolean }>(
        `/agents/${encodeURIComponent(agentId)}/memory/uncorrect`,
        body,
        (v): v is { undone: boolean } =>
          isRecord(v) && !Array.isArray(v) && typeof v.undone === 'boolean',
      ),
    ),

  /**
   * Auto-routing: proposes an agent for a free-text request. Never dispatches.
   *
   * The pick is made from STRUCTURE — how many agents there are, which one was
   * used last — so this request carries no body at all: `req()` sends none for
   * `POST /route`, and `_text` is dropped on the floor. It stays in the
   * signature to keep the call site honest about what is being asked about;
   * putting the user's words on the wire for a route that would ignore them
   * buys nothing.
   */
  route: (_text: string) => req<RouteProposal>('/route', { method: 'POST' }),


  /**
   * Start a turn on the SHIPPED chat wire. Returns the conversation the turn
   * landed in (the server mints one when `conversationId` is null) and the
   * `reqId` to stream from.
   *
   * Throws a bare `HttpError` on a non-ok status, with TWO exceptions that
   * also carry the sentence to show: a 413 `storage-full` (committing an
   * attachment would put the person over their storage limit) throws a
   * `StorageFullError`, and a 409 `conversation-read-only` (a Slack DM thread
   * or a routine's conversation, TASK-1093) a `ConversationReadOnlyError`.
   * Both are `HttpError`s; surfaces branch on them with `instanceof`.
   */
  async sendMessage({
    agentId,
    conversationId,
    text,
    attachmentIds = [],
  }: SendMessageInput): Promise<PostMessageResponse> {
    const res = await httpFetch('/api/chat/messages', {
      method: 'POST',
      headers: writeHeaders,
      body: JSON.stringify({
        conversationId,
        agentId,
        contentBlocks: [
          { type: 'text', text },
          ...attachmentIds.map((id) => attachmentRefBlock(id)),
        ],
      }),
    });
    if (!res.ok) {
      // Two refusals whose CODE we read, because each has a kind sentence and
      // a bare status would read as a network problem: a 413 `storage-full`
      // (TASK-690), and a 409 `conversation-read-only` (TASK-1093: a Slack DM
      // thread or a routine's conversation; it used to be a 404 that read
      // "it may have been deleted"). Everything else stays status-only.
      const full = await readStorageFull('/api/chat/messages', res);
      if (full !== null) throw full;
      const readOnly = await readConversationReadOnly('/api/chat/messages', res);
      if (readOnly !== null) throw readOnly;
      // And a 400 for a file it no longer has: sending that again can only fail again.
      if (res.status === 400 && attachmentIds.length > 0) {
        const body: unknown = await res.json().catch(() => null);
        if (isRecord(body) && body.error === 'attachment-not-found') throw new UploadExpiredError('/api/chat/messages', 400);
      }
      // Was `send message → ${res.status}`, which `AgentView` rendered.
      throw new HttpError('/api/chat/messages', res.status);
    }
    const body = (await res.json()) as PostMessageResponse;
    if (!body.reqId || !body.conversationId) {
      throw new Error('send message returned a reply we could not read');
    }
    return body;
  },

  /**
   * Stop the turn running in a conversation (TASK-688).
   *
   * `interrupted: true` means the host queued the stop for a turn that was
   * running; it is NOT "the turn has ended" — the reply stream still delivers
   * its own `done` once the runner winds the turn down, and that frame is what
   * ends the turn on screen. `false` means there was nothing to stop (it
   * finished first, or never started), which is not a failure.
   *
   * Throws a bare `HttpError` on a non-ok status, like `sendMessage` (bar its storage-full refusal): a 404 is
   * an unknown OR foreign conversation (the host does not say which), a 401 is
   * an ended session. A 200 whose body is not `{ interrupted: boolean }` throws
   * too — reading it as "stopped" would tell the person we stopped something
   * that may still be running.
   */
  async interruptTurn(
    conversationId: string,
  ): Promise<{ interrupted: boolean }> {
    const path = `/api/chat/conversations/${encodeURIComponent(conversationId)}/interrupt`;
    const res = await httpFetch(path, {
      method: 'POST',
      headers: writeHeaders,
    });
    if (!res.ok) throw new HttpError(path, res.status);
    const body: unknown = await res.json();
    if (
      !isRecord(body) ||
      Array.isArray(body) ||
      typeof body.interrupted !== 'boolean'
    ) {
      throw new Error('interrupt returned a reply we could not read');
    }
    return { interrupted: body.interrupted };
  },

  streamReply,
  memoryEvents,
};

/**
 * One frame off the conversation memory stream (TASK-626's
 * `GET /api/chat/conversations/:id/memory-events`), after the client has
 * checked its shape. Anything that does not match is dropped, not guessed at.
 */
export type MemoryEventFrame =
  | {
      kind: 'status';
      extraction: 'ok' | 'paused';
      conversation: 'idle' | 'extracting' | 'failed';
    }
  | { kind: 'status-unknown' }
  | {
      kind: 'activity';
      state: 'extracting' | 'recorded' | 'idle' | 'failed' | 'paused';
      statementIds: string[];
    };

/**
 * How one memory stream ended.
 *
 *   - `unavailable` — 503: this deployment does not run memory at all.
 *   - `failed` — it would not open (any other status, or a network throw).
 *   - `ended` — it opened and later closed or dropped. The caller reconnects.
 *   - `aborted` — the caller's signal fired.
 */
export type MemoryEventsEnd = 'unavailable' | 'failed' | 'ended' | 'aborted';

const MEMORY_ACTIVITY_STATES = new Set(['extracting', 'recorded', 'idle', 'failed', 'paused']);

/** Validate one raw frame field by field. Unknown shapes answer `null`. */
export function parseMemoryEventFrame(raw: unknown): MemoryEventFrame | null {
  if (!isRecord(raw) || Array.isArray(raw)) return null;
  const status = raw.memoryStatus;
  if (isRecord(status) && !Array.isArray(status)) {
    if (status.readFailed === true) return { kind: 'status-unknown' };
    const extraction = status.extraction;
    const conversation = status.conversation;
    if (
      (extraction === 'ok' || extraction === 'paused') &&
      (conversation === 'idle' || conversation === 'extracting' || conversation === 'failed')
    ) {
      return { kind: 'status', extraction, conversation };
    }
    return null;
  }
  const activity = raw.memoryActivity;
  if (isRecord(activity) && !Array.isArray(activity)) {
    const state = activity.state;
    if (typeof state !== 'string' || !MEMORY_ACTIVITY_STATES.has(state)) return null;
    const ids = Array.isArray(activity.statementIds)
      ? activity.statementIds.filter((id): id is string => typeof id === 'string' && id !== '')
      : [];
    return {
      kind: 'activity',
      state: state as 'extracting' | 'recorded' | 'idle' | 'failed' | 'paused',
      statementIds: ids,
    };
  }
  return null;
}

/**
 * Read one conversation's memory stream until it ends, handing every valid
 * frame to `onFrame`. The stream is between-turns by design (the chat stream
 * closes at turn-end, and memory passes run after it), so it stays open for
 * as long as the caller keeps it — `signal` is how the caller hangs up.
 *
 * The frames carry statement IDS only; the text is read through
 * `recallMemory({ conversationId })`, the route that decides what this person
 * may see.
 */
async function memoryEvents(
  conversationId: string,
  onFrame: (frame: MemoryEventFrame) => void,
  signal?: AbortSignal,
): Promise<MemoryEventsEnd> {
  let res: Response;
  try {
    const init: RequestInit = { method: 'GET', headers: { accept: 'text/event-stream' } };
    if (signal) init.signal = signal;
    res = await httpFetch(
      `/api/chat/conversations/${encodeURIComponent(conversationId)}/memory-events`,
      init,
    );
  } catch (e) {
    if (signal?.aborted) return 'aborted';
    console.warn('[workspace] memory stream could not be opened', e);
    return 'failed';
  }
  if (res.status === 503) return 'unavailable';
  if (!res.ok || !res.body) {
    console.warn(`[workspace] memory stream would not open → ${res.status}`);
    return 'failed';
  }
  // The memory frames carry no `kind`/`seq`, so the shared reader passes each
  // one straight through; the cast is to its wider frame type, and the shape
  // is checked here, field by field, before anything reads it.
  const end = await readSseFrames(res.body, (frame) => {
    const parsed = parseMemoryEventFrame(frame as unknown);
    if (parsed !== null) onFrame(parsed);
    return 'continue';
  });
  if (signal?.aborted) return 'aborted';
  if (end.reason === 'body-error') {
    console.warn('[workspace] memory stream dropped', end.error);
  }
  return 'ended';
}

/**
 * Read one turn's SSE stream and hand the caller plain text.
 *
 * WHY THIS IS STILL A SEPARATE READER. It no longer parses anything. The wire
 * — `data: ` framing, the carry buffer, malformed JSON, `:` comments, and the
 * TASK-23 seq dedup + gap detection — belongs to `./sse-frames`. The deleted
 * chat UI's `lib/transport.ts` used to share that module too, turning frames
 * into AI-SDK `UIMessageChunk`s for the assistant-ui runtime; the workspace
 * mounts no such runtime, so this reader turns frames into plain callbacks
 * instead.
 *
 * TASK-352 grew the renderers: `tool-use`, `tool-result` and `phase` now reach
 * the caller as their own callbacks, so the live thread can say what the agent
 * DID. `thinking` is still dropped, and that is a decision rather than a gap —
 * see the frame switch below and invariant J4.
 *
 * WHAT IT GAINED WITH THE SHARED READER (TASK-349): seq dedup and gap
 * detection, which this surface never had. A replayed buffer used to render its
 * tail twice here, and a bounded-buffer gap used to render a truncated answer
 * as if it were the whole thing. Both now behave the way chat has since
 * TASK-23 — a duplicate is dropped, and a gap is a visible lost-stream line
 * rather than a silently short reply.
 *
 * Frame shapes: `src/server/types.ts` (`SseFrame`).
 */
async function streamReply(
  reqId: string,
  {
    onText,
    onDone,
    onError,
    onToolUse,
    onToolResult,
    onVisual,
    onArtifactClaim,
    onStepSummary,
    onPhase,
    onDecisionRaised,
    onPermissionRequest,
    onSkillOffer,
    signal,
    reconnectDelaysMs = STREAM_RECONNECT_DELAYS_MS,
    resume = false,
  }: StreamHandlers,
): Promise<void> {
  /**
   * Set by the two terminal branches. `stopped` tells us the caller-facing
   * callback has already fired, so the end-of-read handling below must not
   * fire a second one.
   */
  let terminated = false;
  /*
    The `show_visual` calls seen on THIS stream, by call id. A result is only a
    visual if its own call was one — an `artifact_publish` result has the same
    shape, and must stay a chip, not become a frame.
  */
  const visualCalls = new Set<string>();
  const publishCalls = new Set<string>();

  /*
    TASK-27 — set once a gap shows frames this reader never saw are gone from
    the host's buffer. Content can no longer be rendered as a whole answer, so
    the reader stops rendering it and only waits for the turn to END; the
    caller's `onDone` then re-reads the durable transcript, which has all of
    it. Before this, a gap was a "That reply didn't finish" banner over a reply
    that was, in fact, finishing fine on the server.
  */
  let following = false;

  const onFrame = (frame: SseFrame): FrameVerdict => {
    if ('done' in frame && frame.done === true) {
      terminated = true;
      onDone();
      return 'stop';
    }
    if ('error' in frame && typeof frame.error === 'string') {
      /*
        MAP THE REASON CODE, DO NOT PRINT IT. `frame.error` is a STABLE
        REASON CODE — `dev-service-failed`, `chat-run-timeout` — and this
        used to hand it to the caller verbatim, which put an internal
        identifier on screen in the same breath as the rest of this epic
        was taking them off. `lib/transport.ts` mapped these to authored
        labels since Fault A (that table now lives in `@ax/core/turn-error-text`,
        see the import note above); reading it rather than growing a second
        one is the difference between one source of truth and two that drift
        (invariant 4). An unknown code falls back to `DEFAULT_TURN_ERROR`,
        so a reason code can never reach a reader again.

        TASK-160 — `detail` is the OPTIONAL author-facing line beneath the
        label (a dev-service sidecar naming the service and path). Per
        `server/types.ts` it is bounded and sanitized server-side and is
        meant to be rendered; we clamp it once more and keep it as plain
        text. It is NOT plumbing and NOT the reason code — dropping it
        costs the reader the only actionable specifics they get.
      */
      terminated = true;
      const text = turnErrorText(
        frame.error,
        'detail' in frame && typeof frame.detail === 'string'
          ? frame.detail
          : null,
      );
      const opensConnectors = turnErrorOpensConnectors(frame.error);
      const messageNotSaved = turnErrorMessageNotSaved(frame.error);
      if (opensConnectors || messageNotSaved) {
        onError(text, {
          ...(opensConnectors ? { opensConnectors: true as const } : {}),
          ...(messageNotSaved ? { messageNotSaved: true as const } : {}),
        });
      } else {
        onError(text);
      }
      return 'stop';
    }
    // Following (see above): content frames are not rendered — the re-read is.
    if (following && 'kind' in frame) return 'continue';
    if ('kind' in frame && frame.kind === 'text' && typeof frame.text === 'string') {
      onText(frame.text);
      return 'continue';
    }
    /*
      A tool call, and its result (TASK-352). Non-terminal: the turn keeps
      going, and these are the frames that let the live thread say what the
      agent DID rather than only what it said.

      THERE IS NO `thinking` BRANCH HERE AND THERE MUST NOT BE. The frame
      exists on the wire — chat reads it behind `?includeThinking=true` — and
      the workspace has no such gate, so the model's scratchpad reaching this
      reader would put chain-of-thought on the one surface that never asked for
      it (invariant J4). Falling through to `continue` is the decision, not an
      omission.

      Only the fields a step row needs are forwarded. `input` and `output` are
      untrusted model/tool content with no renderer on this surface, and
      handing them to a caller that cannot draw them is reach for nothing
      (invariant 5). `input` is READ here — `stepDetail` reduces it to one
      fenced line so two calls to the same tool can be told apart — and is
      still not forwarded: what leaves this function is that line, not the
      arguments it came from.
    */
    if ('kind' in frame && frame.kind === 'tool-use') {
      // Recorded whether or not anyone wants step rows: a caller may want
      // visuals alone.
      if (typeof frame.toolCallId === 'string' && isShowVisualToolName(frame.toolName)) {
        visualCalls.add(frame.toolCallId);
      }
      if (typeof frame.toolCallId === 'string' && isArtifactPublishToolName(frame.toolName)) {
        publishCalls.add(frame.toolCallId);
      }
      if (onToolUse && typeof frame.toolCallId === 'string' && typeof frame.toolName === 'string') {
        onToolUse({
          toolCallId: frame.toolCallId,
          toolName: frame.toolName,
          activityPhrase: frame.activityPhrase,
          detail: stepDetail(frame.input),
          skill: stepSkill(frame.toolName, frame.input),
        });
      }
      return 'continue';
    }
    if ('kind' in frame && frame.kind === 'step-summary') {
      if (onStepSummary && typeof frame.toolCallId === 'string' && typeof frame.text === 'string') {
        const text = fenceLine(frame.text, STEP_INTENT_MAX_CHARS);
        if (text !== null && text.length > 0) onStepSummary({ toolCallId: frame.toolCallId, text });
      }
      return 'continue';
    }
    if ('kind' in frame && frame.kind === 'tool-result') {
      if (onToolResult && typeof frame.toolCallId === 'string') {
        onToolResult({
          toolCallId: frame.toolCallId,
          isError: frame.isError,
          held: frame.held,
        });
      }
      if (
        onVisual &&
        typeof frame.toolCallId === 'string' &&
        visualCalls.has(frame.toolCallId) &&
        frame.isError !== true &&
        frame.held !== true
      ) {
        const visual = visualFromToolResult(frame.output);
        if (visual !== null) onVisual(visual);
      }
      if (
        onArtifactClaim &&
        typeof frame.toolCallId === 'string' &&
        publishCalls.has(frame.toolCallId) &&
        frame.isError !== true &&
        frame.held !== true
      ) {
        const claimed = claimedArtifactId(frame.output);
        if (claimed !== null) onArtifactClaim(claimed);
      }
      return 'continue';
    }
    /*
      An out-of-band phase change for sandbox provisioning. Forwarded as
      the stable kind, never as prose: the label is the caller's to author, and
      a reason code on screen is what this epic is taking away.
    */
    if (onPhase && 'phase' in frame && typeof frame.phase === 'string') {
      onPhase(frame.phase);
      return 'continue';
    }
    /*
      The agent is asking for a capability. Non-terminal in the sense that
      matters HERE — keep reading, there are more frames — and NOT for the
      reason a decision is. A decision genuinely parks the turn and the rest of
      it follows once the person answers; a `connector` grant does not, and the very next frames are the agent saying it has asked and the
      `done` that ends the turn. Re-issuing it is `lib/workspace-resume.ts`
      (TASK-374). See `StreamHandlers.onPermissionRequest` above.

      Forwarded verbatim rather than reshaped — the row renders every kind
      (`connector`, `host`), and a reader that understood one of them would leave
      the other dead-ending, which is the bug.
    */
    if (onPermissionRequest && 'permissionRequest' in frame && frame.permissionRequest) {
      onPermissionRequest(frame.permissionRequest);
      return 'continue';
    }
    /*
      A decision was raised mid-turn. Non-terminal: we keep reading, because
      on an attended conversation the agent is still parked waiting for the
      answer and the rest of the turn follows once it gets one.

      We read only the two fields the frame is documented to carry and
      ignore anything else on it. A frame missing either one is dropped
      rather than forwarded — a card with no id is a card whose buttons
      cannot do anything, which is worse than no card.
    */
    if (onDecisionRaised && 'decisionRaised' in frame && frame.decisionRaised) {
      const { decisionId, summary } = frame.decisionRaised;
      if (typeof decisionId === 'string' && typeof summary === 'string') {
        onDecisionRaised({ decisionId, summary });
      }
      return 'continue';
    }
    if (onSkillOffer && 'skillOffer' in frame && typeof frame.skillOffer?.offerId === 'string') {
      onSkillOffer(frame.skillOffer.offerId);
    }
    return 'continue';
  };

  /*
    TASK-27 — SAME-reqId RECONNECT.

    A reply stream can die while its turn carries on: the classic is iOS
    Safari, which drops every open connection when the person switches apps,
    but a proxy idle-cull or a network change does the same. The host keeps
    running the turn either way, so a dead connection is not a dead reply.

    So a drop reopens `/api/chat/stream/:reqId`. The host replays its buffered
    tail on every open, and `cursor` — which outlives each body — drops what
    this reader already rendered, so the reply picks up where it left off with
    nothing doubled. Three ways a reopen can answer:

      - frames, with no hole → keep rendering, as if nothing happened;
      - a hole (the buffer no longer holds what we missed) → `following`;
      - 404 → the turn is no longer running (the host clears the
        conversation's active reqId when a turn ends), so it finished while we
        were away: `onDone`, and the caller re-reads the durable transcript.

    The banner is now the LAST resort: every retry in `reconnectDelaysMs`
    failed. A first open that fails is still reported at once — there is no
    turn on screen yet to rescue, and the existing copy says what went wrong.
  */
  const cursor: SeqCursor = { lastSeq: 0 };
  let opened = false;
  let failures = 0;

  for (;;) {
    let res: Response | null = null;
    try {
      const init: RequestInit = {
        method: 'GET',
        headers: { accept: 'text/event-stream' },
      };
      if (signal) init.signal = signal;
      res = await httpFetch(`/api/chat/stream/${encodeURIComponent(reqId)}`, init);
    } catch (e) {
      if (signal?.aborted) return;
      // A network-level throw carries a browser string (`Failed to fetch`), not
      // a sentence. It goes to the console; the reader gets the authored line.
      console.warn('[workspace] reply stream could not be opened', e);
      if (!opened) {
        onError(WORKSPACE_STREAM_LOST);
        return;
      }
    }

    if (res !== null) {
      if ((opened || resume) && res.status === 404) {
        // The turn ended while we were disconnected. Not a failure: the answer
        // is in the transcript, and `onDone` is what re-reads it.
        onDone();
        return;
      }
      if (!res.ok || !res.body) {
        // The status used to be glued into this sentence — an authored line
        // with a raw number inside it. It is a console line now, and the
        // reader gets a whole sentence.
        console.warn(`[workspace] reply stream would not open → ${res.status}`);
        // A first open, or a reconnect refused for a reason retrying cannot
        // fix (signed out, not allowed), is reported now. A 5xx mid-turn —
        // the host restarting under us — is worth another try.
        if (!opened || res.status < 500) {
          onError(httpErrorMessage(res.status));
          return;
        }
      } else {
        opened = true;
        const before = cursor.lastSeq;
        // Following reads with a cursor already past every seq, so each content
        // frame is a "duplicate" and no hole can open: only the out-of-band
        // frames and the terminators get through, which is all it wants.
        const end = await readSseFrames(
          res.body,
          onFrame,
          following ? { lastSeq: Number.POSITIVE_INFINITY } : cursor,
        );
        if (terminated) return;
        // An abort is the one end that is not a failure: the caller asked for
        // it, and firing an error line at someone who navigated away is noise.
        if (signal?.aborted) return;
        if (cursor.lastSeq > before) failures = 0;
        if (end.reason === 'body-error') {
          console.warn('[workspace] reply stream ended badly', end.error);
        } else if (end.reason === 'gap') {
          // TASK-23 territory: frames this client never saw are already gone
          // from the host's bounded buffer. Stop rendering and follow the turn
          // to its end instead (see `following`).
          console.warn(`[workspace] reply stream lost frames (${end.kind})`);
          following = true;
        }
      }
    }

    const delay = reconnectDelaysMs[failures];
    if (delay === undefined) break;
    failures += 1;
    if (!(await waitToReconnect(delay, signal))) return;
  }

  onError(WORKSPACE_STREAM_LOST);
}

/**
 * Wait out one reconnect back-off (TASK-27), then until the page is VISIBLE.
 * Resolves `false` if the caller aborted meanwhile.
 *
 * Visibility is the point: a phone suspends a backgrounded page's network, so
 * a retry fired while hidden fails for a reason that says nothing about the
 * host, and burns an attempt the person will want when they come back. Hidden
 * time therefore costs nothing — the next try goes out when they return.
 */
function waitToReconnect(delayMs: number, signal: AbortSignal | undefined): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (ok: boolean) => {
      if (timer !== null) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible);
      }
      resolve(ok);
    };
    const onAbort = () => finish(false);
    const onVisible = () => {
      if (document.visibilityState === 'visible') finish(true);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      timer = null;
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        finish(true);
        return;
      }
      document.addEventListener('visibilitychange', onVisible);
    }, delayMs);
  });
}
