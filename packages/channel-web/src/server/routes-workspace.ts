/**
 * GET  /api/workspace/state            — the agent roster
 * GET  /api/workspace/agents/:agentId  — one agent's detail panel
 *        ?conversationId=<id> reads that conversation instead of the most
 *        recent one (a chat picked from the sidebar)
 *        ?agentId=<id> scopes it to one agent; ?before=<ISO>&limit=<n> page it
 * GET  /api/workspace/tasks            — every task the caller owns, across their agents (TASK-909)
 * GET  /api/workspace/tasks/:agentId/:routineId — one task's page: its latest update, brief, notes and updates (TASK-910)
 * DELETE /api/workspace/tasks/:agentId/:routineId/notes — clear the agent's notes on that task (TASK-910)
 * POST /api/workspace/tasks/:agentId/:routineId/replies — reply to the agent about that task (TASK-931)
 * POST /api/workspace/tasks/:agentId/:routineId/steps — add, tick, reword or delete a step on that task (TASK-949)
 * PUT  /api/workspace/tasks/:agentId/:routineId/finish-by — set or remove a "get-done" task's finish date (TASK-951)
 * POST /api/workspace/tasks/:agentId/:routineId/complete — mark that task done (TASK-950)
 * POST /api/workspace/tasks/:agentId/:routineId/reopen — "Not yet", or reopen a Done task, with a reply (TASK-950)
 * POST /api/workspace/tasks/:agentId/:routineId/duplicate — copy that task, paused, its steps unticked (TASK-953)
 * GET  /api/workspace/tasks/:agentId/:routineId/checkins/:conversationId — one check-in's transcript, read-only (TASK-911)
 * GET  /api/workspace/agents/:agentId/user-files
 * GET  /api/workspace/agents/:agentId/user-files/*
 *                                      — the agent's home: a directory, or one
 *                                        file as text
 * GET  /api/workspace/agents/:agentId/download/user-files/*
 *                                      — one of those files, as BYTES
 * GET  /api/workspace/conversations/:conversationId/download/user-files/*
 *                                      — the same BYTES for a chat file chip,
 *                                        from the conversation's own agent
 *                                        (TASK-1012)
 *        ?probe=1 on either download: the same answers up to the first byte,
 *        then 200 {downloadable:true} instead of the bytes (TASK-1022)
 *        Without it, a refusal goes out torn: its status, then a body cut
 *        short, which every engine walked fails rather than saves (TASK-1025)
 * GET  /api/workspace/conversations/:conversationId/status/user-files/*
 *                                      — whether that chip's file is still
 *                                        there, reading none of it (TASK-1017)
 * PUT  /api/workspace/agents/:agentId/memory/rules
 *                                      — save the agent's Instructions (an
 *                                        @ax/agents row; TASK-989)
 * GET  /api/workspace/agents/:agentId/memory/pages
 *                                      — what the agent knows, by topic and by
 *                                        thing. Can start a sort, which the
 *                                        person who asks pays for
 * POST /api/workspace/agents/:agentId/memory/forget-thing
 *                                      — forget everything about one of them
 * GET  /api/workspace/decisions        — THE Today queue (one collection)
 * POST /api/workspace/decisions/:decisionId/approve
 * POST /api/workspace/decisions/:decisionId/dismiss
 * POST /api/workspace/decisions/:decisionId/undo
 * GET  /api/workspace/grants           — pending capability grants for the
 *                                        caller (TASK-373)
 * GET  /api/workspace/self-changes     — what the caller's agents changed about
 *                                        themselves, last 7 days (TASK-990)
 * POST /api/workspace/route           — "which agent should hear this?"
 *
 * The agent-centric workspace surface (TASK-230 / plan task AW-9). This is the
 * BFF that turns the host's existing reads — the agent roster, the conversation
 * list, the stored turns — into the shapes `src/lib/workspace-types.ts`
 * declares.
 *
 * The governing rule here is: every byte we return is DERIVED from something
 * that already exists. Where a panel has no producer yet, the route returns an
 * honest empty array and the UI renders its own empty state. It does NOT return
 * a plausible-looking fixture, and it does not return a zero — a zero is a
 * claim, and we are not counting anything yet. Concretely:
 *
 *   - `permissions`            — empty until the policy rail is real (AW-14).
 *   - `now` / `counter` / `startedAt` — null; nothing reports them yet (AW-8).
 *   - there is no `stats` field at all.
 *
 * Agent `state` is likewise derived, never guessed: `working` iff the agent
 * has a live activity record (`agent-activity:get` — a turn started and has
 * not ended), otherwise `resting`. Without that producer everything reads
 * `resting`, because "we don't know" must never render as "it's busy". It
 * used to probe sandbox liveness instead, which answered a different question
 * and is why a warm idle agent read "Working" — see `deriveState`.
 *
 * Security posture (matches routes-connections.ts):
 *   - identity is ALWAYS the authenticated user (auth:require-user → 401).
 *     `userId` is never read from the body, query, or params.
 *   - every read of an agent's FILES or MEMORY is gated by
 *     `agents:resolve`, STRICTLY BEFORE the read; any PluginError → 404 (not
 *     403 — we don't tell a foreign caller whether an id exists). Concretely,
 *     that is every `/api/workspace/agents/:agentId…` route — the detail
 *     panel, `user-files`, `user-files/*`,
 *     `download/user-files/*`, `rail`, `grants/revoke`
 *     and `memory/rules` — plus the task page's nine routes, `/tasks/:agentId/:routineId`, its
 *     `/notes` (TASK-910), its `/checkins/:conversationId` (TASK-911), its
 *     `/replies` (TASK-931), its `/steps` (TASK-949), its `/finish-by`
 *     (TASK-951), its `/complete` and `/reopen` (TASK-950), and its
 *     `/duplicate` (TASK-953), which reach the agent's tasks rather than its
 *     files — plus the chat file chip's download,
 *     `/conversations/:conversationId/download/user-files/*` (TASK-1012),
 *     and its status, `/conversations/:conversationId/status/user-files/*`
 *     (TASK-1017), which name no agent: `conversations:get-metadata` must
 *     first find the caller's own conversation (404 otherwise), and the
 *     resolve runs on the agent that conversation names (one shared gate,
 *     `chipFileOr404`). The order on each is:
 *     `authOr401` (or `authActorOr401`, the same check plus the admin bit,
 *     as `rail` and `grants/revoke` use since TASK-1212) → empty-id 400 →
 *     `resolveAgentOr404` → (path validation) → read. Nothing reads before
 *     the resolve. The task page then shows
 *     only the caller's own task (`isOwnTask`), and reads no run history and
 *     no reply before deciding that. A check-in's transcript (TASK-911) must
 *     also be one of that task's newest 200 check-ins before its
 *     conversation is read, and `conversations:get` checks again that it is
 *     the caller's own. `/notes`, `/replies` and `/steps` are writes that
 *     read nothing at all: before the resolve they check only the request
 *     (`/replies` and `/steps` their body's shape too) and that their hook is
 *     there, and their services decide ownership under the routine's row
 *     lock. `/finish-by` is a write that does read first: after the resolve
 *     it reads the task (`ownTaskOr404`) for its time zone. Its service then
 *     decides the owner and the kind under the routine's row lock, and the
 *     contract's date and zone rules screen the date and the zone the
 *     browser sent with it (TASK-955) before anything is written; the route
 *     drops a zone this host can't count in rather than refuse the date. The
 *     date reaches a model only as fixed sentences in a get-done check-in's
 *     brief and as the routine tools' `finishBy`; the zone, which picks the
 *     brief's calendar day but is never written into it, only as their
 *     `finishByTimeZone`. `/complete` and `/reopen` are writes that check the
 *     request and their hook as the first three do, then read the caller's
 *     own task first (`ownTaskOr404`, the task page's read), because only an
 *     owner may learn they can't: an owner without `edit` gets 403, and
 *     everyone else the read's 404, never a 403. Their services decide again
 *     under the routine's row lock. A reply's text, Not yet's and Reopen's
 *     included, is the person's own, and the contract's reply rule screens it
 *     (blank, too long, invisible or broken characters) before anything is
 *     written; it reaches a model only quoted in a check-in's message. So is
 *     a step's text sent to `/steps`: the contract's step rule screens it the
 *     same way (one line too), and a step whose words it writes is quoted in
 *     a check-in's message labelled as the person's, from the host-set author
 *     no change can set. `/duplicate` reads first too, through
 *     `ownTaskOr404`, so a stranger, a teammate and a repeat routine get the
 *     page's 404 before the service is asked, and only the owner's
 *     `forbidden` is a 403.
 *
 *     ⚠ This gate is the ONLY barrier on those routes. An agent's files are
 *     shared by every user authorized to reach that agent (the partition is
 *     `agentId` alone), so a non-owner who slipped past the ACL would read the
 *     owner's files. Do not bypass this gate, do not make it best-effort, and
 *     do not move it after a read. `routes-workspace-team-agent.test.ts` pins
 *     it from the outside: a caller `agents:resolve` rejects gets a 404 AND
 *     the read hook records zero calls.
 *
 *     Everything NOT in that list is gated DIFFERENTLY on purpose, and none
 *     of it reads files or memory. `/state`, `/route` and `/tasks`
 *     fan out over `agents:list-for-user` —
 *     there the roster IS the ACL, and it is a different predicate
 *     (server-derived teamIds vs. a live `teams:is-member` call), one that is
 *     strictly narrower in practice. Only `/state` lists the personal agents
 *     merely shared with the caller (TASK-1247, `listRoster`), each row saying
 *     how the caller stands with it, and it never reads such an agent's
 *     activity line (`activityFor`); `/route`, `/tasks` and `/tasks/agents`
 *     list the agents the caller manages (`listAgents`). `/tasks` is checked
 *     again per agent:
 *     `routines:list` runs `agents:resolve` for the caller itself and shows a
 *     task's state only to its owner (TASK-907). `/grants` filters the
 *     in-memory card-owner map on the authenticated userId. `/self-changes`
 *     takes no parameters either: it asks `@ax/agents` about the authenticated
 *     userId only, which scopes to that person's personal agents (TASK-990).
 *     The `/decisions`
 *     LIST route reads the caller's OWN decisions first and then drops rows
 *     whose agent it cannot reach, so a resolve failure there is a filtered
 *     row rather than a 404 — note that is the list route only;
 *     `/decisions/:decisionId` and its approve/dismiss/undo siblings DO 404,
 *     through `loadOwnedDecision`. Both then ask
 *     `routines:tasks-for-conversations` (TASK-932), as the caller and only
 *     about rows already past those checks, which of their open, unattended
 *     rows were held in one of the caller's own task check-ins. The answer is
 *     a label (`checkIn`): nothing authorizes on it, and approve, dismiss and
 *     undo go through `@ax/decisions` exactly as before. A resolved row
 *     carries no label (TASK-933): the queue keeps the one it had.
 *
 *     Spelled out because the blanket claim this comment used to make —
 *     "every per-agent read is gated by `agents:resolve`" — was not true, and
 *     a security note nobody can check against the code is worse than none.
 *   - a settings WRITE on a personal agent — its Instructions
 *     (`memory/rules`), its `abilities`, a connector tool's `tool-verdicts`,
 *     a site taken back through `grants/revoke` — also needs that resolve's
 *     answer to say the caller is one of its owners (`isOwner`, TASK-1246;
 *     `agent-ownership.ts`). `agents:resolve` also admits the people a
 *     personal agent is shared with: they may use it, never change it (403
 *     `forbidden` before any write hook; a site revoke asks the manage check
 *     instead). The connector writes (`connectors`, `…/key`) already ask
 *     `@ax/agents`, whose hooks answer for its owners. Team agents keep
 *     their rules.
 *   - transcript text is UNTRUSTED model output. It rides as a plain string and
 *     React renders it as text; we never build markup from it here.
 *   - I2 — no cross-plugin imports. Every hook is a duck-typed `bus.call`, and
 *     the request/response shapes come from routes-chat.js.
 *
 * Each collection has ONE producer route, never a field on `/state`:
 * `/decisions`, `/tasks`, `/grants`, `/self-changes`. Two producers over one
 * collection is invariant 4 violated in the BFF, and a sub-array of a state
 * blob cannot be paginated. `/state`'s per-agent liveness probe is already an
 * N+1; each collection's fan-out lives on its own route rather than making
 * that worse. The Activity feed that first set this rule was retired in
 * TASK-972.
 *
 * The Today queue is the same story and the same rule: `GET
 * /api/workspace/decisions` is its one producer. The in-thread approval card
 * on `GET /api/workspace/agents/:agentId` is a POINTER — a `decisionId` and
 * nothing else — so the row a person reads in the thread is the row the queue
 * shows rather than a second copy of it that can disagree.
 *
 * Every route here always mounts. The workspace is the only web interface,
 * so there is no flag to hide it behind (TASK-360 retired `agentWorkspace`).
 * Each handler is authenticated and owner-scoped on its own.
 */
import {
  CHECK_IN_MISSES,
  ROUTINE_AGENT_NOTES_MAX_CHARS,
  ROUTINE_CHECKIN_LOOKUP_MAX_IDS,
  ROUTINE_DEFINITION_MAX_BYTES,
  ROUTINE_HISTORY_MAX_LIMIT,
  ROUTINE_NAME_MAX_CHARS,
  ROUTINE_READING_LABEL_MAX_CHARS,
  ROUTINE_READING_MAX_ABS,
  ROUTINE_REPLY_MAX_CHARS,
  ROUTINE_REPORT_ASK_MAX_CHARS,
  ROUTINE_REPORT_UPDATE_MAX_CHARS,
  ROUTINE_STEP_TEXT_MAX_CHARS,
  RoutineCreateToolInputSchema,
  RoutineFinishBySchema,
  RoutineOpaqueStringSchema,
  RoutineTimezoneSchema,
  RoutineUpdateToolInputSchema,
  calendarDaysUntil,
  routineBriefFields,
  taskTimeZone,
} from '@ax/routines-contract';
import type {
  RoutineCheckInView,
  RoutineCompleteOutput,
  RoutineFireView,
  RoutineReplyOutput,
  RoutineReplyView,
  RoutineSetFinishByOutput,
  RoutineTasksForConversationsInput,
  RoutineTasksForConversationsOutput,
  RoutineView,
} from '@ax/routines-contract';
import {
  AgentFileBlockSchema,
  AttachmentBlockSchema,
  AttachmentIdSchema,
  attachmentBlockFromArtifact,
  type AttachmentBlock,
} from '@ax/ipc-protocol';
import { z } from 'zod';
import {
  answerRequireUserFailure,
  PluginError,
  SafeToolError,
  isRejection,
  makeAgentContext,
  makeReqId,
  type AgentContext,
  type HookBus,
} from '@ax/core';
import { stripSurfaceRewritersFromDocument } from '@ax/core/surface-text';
import type {
  AgentAbilities,
  AgentAbilitiesRead,
  AgentAbility,
  AgentAccess,
  AgentConnectorHealth,
  AgentConnectorRemoved,
  AgentConnectorRow,
  AgentConnectorSetup,
  AgentConnectorSignedIn,
  AgentConnectorSource,
  AgentConnectorTool,
  AgentConnectorToolsRead,
  AgentConnectorsRead,
  AgentToolVerdict,
  AgentToolVerdictSaved,
  AgentMemoryRead,
  FactMemoryPage,
  AgentRailData,
  AgentRunState,
  CapabilityEffect,
  CapabilityProvenance,
  CapabilityVerdict,
  Decision,
  DecisionRequest,
  DecisionStatus,
  DecisionTask,
  ExecutionPath,
  GrantRef,
  GrantRow,
  PastConversation,
  PermissionRow,
  RailActivity,
  TaskCheckin,
  TaskCompleteResponse,
  SelfChange,
  SelfChangesResponse,
  TaskDetail,
  TaskDuplicateResponse,
  TaskFinishBy,
  TaskFinishByResponse,
  TaskNoRecentUpdate,
  TaskReading,
  TaskReply,
  TaskReplyResponse,
  TaskRow,
  TasksResponse,
  TaskStep,
  TaskStepCounts,
  TaskStepsResponse,
  TaskUpdate,
  ThreadAttachment,
  ThreadMessage,
  UnavailableAgent,
  WorkspaceAgent,
  WorkspaceReadStatus,
} from '../lib/workspace-types.js';
import type { ThreadArtifact } from '../lib/workspace-types.js';
import { AGENT_ABILITIES, areCorrectedMemories, isOpenDecision, ROUTINE_DECISION_OPERATIONS } from '../lib/workspace-types.js';
import { isMemoryPages } from '../lib/memory-pages.js';
import { byVerdict } from '../lib/permission-frames.js';
import { fenceBlock, fenceLine } from '../lib/fence-line.js';
import { shownText } from '../lib/skill-line.js';
import { isShowVisualToolName, visualFromToolResult } from '../lib/visual-result.js';
// A proposed task's schedule in words (TASK-906), and a task page's header
// phrase (TASK-910). Pure, no DOM, and it imports its own sibling relatively,
// so the built server can load it.
import { checkInSchedule, describeCheckIns } from '../lib/task-schedule.js';
// A task's kind as the wire carries it (TASK-948): one of the contract's task
// kinds, and a kind this page doesn't know as the never-finishing one.
import { toTaskKind, toWorkspaceTaskKind } from '../lib/task-kinds.js';
import { KICKOFF_TEXT } from '../lib/bootstrap-kickoff.js';
// TASK-989 — the agent's Instructions are an @ax/agents row; this is the one
// door channel-web reads and writes them through (shared with the admin
// identity editor).
import { readAgentIdentity, writeAgentIdentity } from './identity-write.js';
// TASK-1246 / TASK-1247 — the one reading of `agents:resolve`'s `isOwner` for
// a write (strict), of `agents:list-for-user`'s for the lists of agents the
// caller manages (lenient), and of either for how the caller stands with an
// agent on the roster and the agent view (lenient).
// TASK-1248 — and of its `shared`, for a shared personal agent (strict).
import {
  agentAccess,
  hideAgentsSharedWithMe,
  isSharedPersonalAgent,
  ownsPersonalAgent,
} from './agent-ownership.js';
// The renderer's own ceiling for the untrusted `detail` line. Imported rather
// than restated, from the shared, import-free table, so the host, the browser
// and Slack can't drift about where that line ends (invariant 4).
import { MAX_DETAIL_CHARS } from '@ax/core/turn-error-text';
// TASK-761 — the attach route's "signed in / keyed first" gate derives the
// vault refs a connector spends with the SAME function the browser's connect
// flow writes them with (pure, no DOM), so the two cannot disagree about
// which row "has a key" means.
import {
  deriveCredentialPlan,
  type Connector,
  type ConnectorCredentialSlot,
} from '../lib/connectors.js';
import { OAUTH_CLIENT_SECRET_SLOT } from '../lib/connector-credential-slots.js';
import {
  CONNECTOR_TOOL_NAMESPACE_RE,
  connectorNamesFromRows,
  connectorNamesToRows,
  type ConnectorNames,
  type ConnectorToolsRow,
} from '../lib/connector-tool-label.js';
import {
  settleHolds,
  shapeSteps,
  STEP_INTENT_MAX_CHARS,
  stepDetail,
  stepSkill,
  type LiveHolds,
  type WorkspaceStepStatus,
  type WorkspaceToolCall,
} from '../lib/workspace-steps.js';
// Type-only: the pending-card store is this plugin's own module (same package,
// not a cross-plugin import), and the route reads it rather than re-deriving
// what is pending from anything else.
import type { ChunkBuffer } from './chunk-buffer.js';
// The durable "Not now" marker (TASK-444). Same package, this plugin's own
// module: the route owns the wire shape and this owns the storage shape, so
// the key spelling never leaks onto the wire (invariant 1).
import {
  grantSubjectId,
  recordGrantDecline,
  withoutDeclinedGrants,
  type DeclinableGrantKind,
} from './grant-declines.js';
import { connectorAsksIn, dropAnsweredConnectorCards } from './connector-cards.js';
import { isConnectorId } from './connector-id.js';
import type { PermissionRequest } from './types.js';
import { listTeamIdsForUser, type RouteRequest, type RouteResponse } from './routes-chat.js';
// TASK-1014 — a download streams the whole file, a range at a time, through
// this plugin's own module (shared with TASK-1012's chat file chips, whose
// "is it still there?" check, TASK-1017, is its length-0 sibling).
import {
  errorCodes,
  sendTornRefusal,
  sendUserFileDownload,
  sendUserFileStatus,
  type StreamingDownloadResponse,
} from './user-file-download.js';
import { workspaceFilePath } from './safe-path.js';
import { attachMemoryUsed, parseRecallReceiptsReply } from './memory-used.js';
// Type-only: the `sandbox:read-user-files` hook-bus contract. The agent's
// files are read through this hook. Types only, so no runtime coupling
// (invariant I2) — the bus is still the API.
import type {
  ReadUserFilesInput,
  ReadUserFilesOutput,
} from '@ax/sandbox-mount-protocol';

// --- duck-typed hook payloads (I2 — no cross-plugin imports) --------------

interface AuthRequireUserInput {
  req: RouteRequest;
}
interface AuthRequireUserOutput {
  user: { id: string; isAdmin: boolean };
}

interface AgentsResolveInput {
  agentId: string;
  userId: string;
}
/**
 * The agent record as `agents:resolve` hands it back.
 *
 * Everything past `displayName` is OPTIONAL here on purpose. `@ax/agents`
 * always sets them, but this is a duck-typed read of somebody else's hook and
 * the rail must degrade rather than crash if an alternate impl carries less.
 * Where one is missing the rail says its reach is unknown — never that it is
 * empty.
 */
interface ResolvedAgent {
  id: string;
  displayName: string;
  /** The agent's tool allow-list. EMPTY (with `mcpConfigIds`) is the wildcard. */
  allowedTools?: string[];
  /** The MCP server ids this agent may reach. Empty + empty = unrestricted. */
  mcpConfigIds?: string[];
  skillAttachments?: Array<{ skillId?: string }>;
  connectorAttachments?: string[];
  /** TASK-739 — connectors removed from THIS agent (legacy-owned). */
  connectorExclusions?: string[];
  visibility?: 'personal' | 'team';
  /**
   * TASK-1246 — is the caller one of this agent's owners? `agents:resolve`
   * also admits the people a personal agent is shared with (`false`), so a
   * personal agent's settings writes read this, through `ownsPersonalAgent`,
   * where only an explicit `true` counts. Always `false` on a team agent.
   */
  isOwner?: boolean;
  /**
   * TASK-1247 — who created the agent: a person's id on a personal agent, the
   * team's on a team agent. Read only by `agentAccess` (creator or co-owner)
   * and the "Shared by" lookup, and never put on the wire itself.
   */
  ownerId?: string;
  /**
   * TASK-1248 — does anyone but its owners use this agent? `@ax/agents` says
   * true for a team agent and for a personal agent shared with other people.
   * Read only through {@link isSharedPersonalAgent} (`personal` and exactly
   * `true`), so a personal answer without it keeps the "Just me" rules; a team
   * agent keeps its own branch whatever this says. TASK-1247's "Shared by"
   * line reads it the same way.
   */
  shared?: boolean;
  /** Which runner the host spawns for this agent (an id, e.g. `claude-sdk`). */
  runner?: string;
}

interface AgentsResolveOutput {
  agent: ResolvedAgent;
}

// --- the rail's reads (design §4.2/§4.3/§4.4) ------------------------------

/** @ax/tool-policy's `CapabilityRow`, duck-typed (I2). */
interface PolicyCapabilityRow {
  verdict: CapabilityVerdict;
  capability: string;
  source: string;
  provenance: CapabilityProvenance;
  described: boolean;
  /** The rule applies to some calls and not others. Absent is read as `false`. */
  conditional?: boolean;
  theirDescription?: string;
  mechanicalLabel?: string;
  /**
   * The hook's unvalidated answer for the rule's declared effects — a SET of
   * them since TASK-330, because a call can be more than one true thing at
   * once.
   *
   * Typed `unknown`, NOT `CapabilityEffect[]` and not even `string[]`,
   * because that is exactly what it is at this point: an unvalidated answer
   * from a duck-typed hook (I2), crossing a trust boundary. An impl can
   * answer a bare string, a number, an object, or an array with junk in it,
   * and TypeScript here is describing the wire, not policing it. Declaring
   * it as the union's array would assert the guarantee that
   * `toWirePermission`'s allow-list exists to provide — anything that
   * survives to `PermissionRow.effect` has to earn that narrower type by
   * passing through the check, not by being cast into it. `unknown` is what
   * forces that check to exist: nothing can read this field without first
   * establishing what it is.
   */
  effect?: unknown;
}
interface ToolPolicyListCapabilitiesInput {
  agentId: string;
  /** Tool names we have ESTABLISHED this agent cannot reach. See `readPermissions`. */
  outOfReach?: string[];
}
interface ToolPolicyListCapabilitiesOutput {
  rows: PolicyCapabilityRow[];
  /**
   * Tools the rule table describes for EVERY call — @ax/tool-policy's
   * `fullyDescribedTools`, whose doc carries the reasoning.
   *
   * `unknown` rather than `string[]` because this is a duck-typed hook and this
   * is the trust boundary. The registrar's `returns` schema declares it
   * required, so a conforming impl cannot omit it and a non-conforming one
   * fails the call outright; an impl registered with no schema at all could
   * still answer without it, and `catalogPermissions` checks rather than
   * assuming. Reading a missing field as "nothing is described" would put a
   * second, mechanical row beside every rule the table does describe.
   */
  fullyDescribedTools?: unknown;
  /**
   * Tools the rule table names that a HOST PLUGIN registers — @ax/tool-policy's
   * `hostProvidedTools`, whose doc carries the reasoning.
   *
   * `unknown` for the same reason as the field above, and checked in the same
   * place. The direction of the mistake is the opposite one: reading a missing
   * field as "no host-provided tools" would leave every row for an uninstalled
   * plugin's tool standing as a live ALLOW, which is TASK-416.
   */
  hostProvidedTools?: unknown;
}

/**
 * `tool-policy:evaluate`, asked here about the call no rule's predicate catches.
 * TWO facts come back that this surface renders: the verdict such a call gets,
 * and what it DOES in the world. The rail's verdict is the enforced verdict or
 * it is decoration, and since TASK-383 the same is true of its disclosure — both
 * now come from the thing that enforces them rather than from a local guess. See
 * `catalogPermissions` for what this hook is NOT asked — coverage — and why that
 * mattered (TASK-267).
 */
interface ToolPolicyEvaluateInput {
  call: { name: string; input: unknown };
  agentId: string;
}
interface ToolPolicyEvaluateOutput {
  verdict: CapabilityVerdict;
  ruleId: string | null;
  capability: string | null;
  irreversible: boolean;
  /**
   * The hook's unvalidated answer for what this call does in the world —
   * `EvaluateResult.effect`, a SET since TASK-383: the matched rule's declared
   * effects, or, when no rule matched, the union over every rule naming this
   * tool. The base-row builder in `catalogPermissions` is the only reader, and
   * its comment carries why a fall-through union is the honest thing to render
   * there rather than silence.
   *
   * Typed `unknown`, NOT `CapabilityEffect[]` and emphatically not `string` —
   * same reasoning as `PolicyCapabilityRow.effect` above, and the same scar
   * behind it. #574's regression was a duck-typed mirror on this very surface
   * typed `string`: `tsc` stayed green end to end while every array-valued
   * answer failed the `=== 'spends'` test, fell into the null branch, and the
   * rail quietly stopped disclosing that `web_extract` spends money. A mirror
   * that names a shape it cannot enforce buys nothing and costs exactly that.
   * Invariant 2 forbids importing the union from `@ax/tool-policy` anyway, so
   * the real choice is between an unchecked assertion and an honest `unknown`,
   * and only the honest one makes `toWireEffects` mandatory rather than
   * decorative: nothing can read this field without first establishing what it
   * is.
   *
   * OPTIONAL, unlike the plugin-side field it mirrors, which is required and
   * pinned by the registrar's `returns` schema. The `?` is not a hedge about
   * the shipped impl — it is this surface admitting an impl registered with no
   * schema at all can answer without the key, and `undefined` is a shape
   * `toWireEffects` already maps to `[]`. Deliberately NOT the
   * `fullyDescribedTools` treatment two interfaces up, which throws on a
   * missing field: there, reading silence as an answer adds a second row
   * asserting reach, so failing loud is the cheaper mistake; here, throwing
   * costs the whole row (see the `catch` below it), and a row that discloses no
   * effect still discloses more than a row that is not there.
   */
  effect?: unknown;
}

/** @ax/agent-activity's `AgentActivity`, duck-typed (I2). */
interface AgentActivityGetInput {
  agentId: string;
}
interface AgentActivityGetOutput {
  activity: {
    phrase?: unknown;
    counter?: unknown;
    startedAt?: unknown;
    source?: unknown;
    stale?: unknown;
  } | null;
}

/** The tool catalog. Only the three fields the rail reads. */
interface ToolCatalogEntry {
  name: string;
  description?: string;
  executesIn?: string;
}
interface ToolListOutput {
  tools: ToolCatalogEntry[];
}

/**
 * What the catalog half of "What it may do alone" produced.
 *
 * `outOfReach` is the interesting one: everything we have PROVED this agent
 * cannot call. It is not rendered — it is subtracted from the GLOBAL rule table
 * so a rule cannot assert reach this particular agent does not have.
 *
 * Two proofs feed it, and they answer different questions:
 *   - the tool is in the catalog and this agent's SCOPE excludes it;
 *   - the tool is host-provided and the catalog does not hold it AT ALL, so the
 *     plugin that would provide it never loaded (TASK-416).
 * Both need a catalog read that SUCCEEDED; neither is guessed when it did not.
 */
interface CatalogPermissions {
  rows: PermissionRow[];
  /**
   * A producer of this half THREW. Set inside each catch, never from a success
   * path — a success flag has to be set somewhere, and every place it is set is
   * a chance to set it for the wrong producer (TASK-264's bug, one function
   * over). The caller turns this into `status: 'failed'`, which is a different
   * answer from `incomplete`: "we could not look" versus "we looked and one
   * named thing is missing".
   */
  failed: boolean;
  incomplete: boolean;
  outOfReach: string[];
}

/**
 * @ax/host-grants, keyed by agent (TASK-1212): an agent's allowed sites belong
 * to the agent, whoever added them. It checks no ACL, so the routes here do.
 */
interface HostGrantsListInput {
  agentId: string;
}
interface HostGrantsListOutput {
  hosts: Array<{ host: string; grantedAt: string }>;
}
interface HostGrantsRevokeInput {
  agentId: string;
  host: string;
}
interface HostGrantsRevokeOutput {
  revoked: boolean;
}

/**
 * @ax/skills' approved-capability wall, per (owner, agent, ONE subject). There
 * is deliberately no "everything this agent was granted" hook — the store is
 * keyed by subject — so the rail enumerates the agent's own skills and
 * connections and asks once per subject.
 */
type ApprovedCapKind = 'host' | 'slot' | 'npm' | 'pypi' | 'mcp';
interface ApprovedCapsListInput {
  ownerUserId: string;
  agentId: string;
  skillId?: string;
  connectorId?: string;
}
interface ApprovedCapsListOutput {
  capabilities: Array<{ kind: ApprovedCapKind; value: string }>;
}
interface ApprovedCapsRevokeInput {
  ownerUserId: string;
  agentId: string;
  kind: ApprovedCapKind;
  value: string;
  skillId?: string;
  connectorId?: string;
}
interface ApprovedCapsRevokeOutput {
  cleared: boolean;
}

interface AgentsListForUserInput {
  userId: string;
  teamIds?: string[];
}
interface AgentsListForUserOutput {
  agents: Array<{
    id: string;
    displayName: string;
    connectorAttachments?: string[];
    connectorExclusions?: string[];
    /**
     * TASK-1246 — read only by `hideAgentsSharedWithMe` (`listAgents`) and
     * `agentAccess` (`listRoster`, the roster's rows).
     */
    visibility?: 'personal' | 'team';
    /** TASK-1246 — `false` on a personal agent merely shared with the user. */
    isOwner?: boolean;
    /** TASK-1247 — who created it; see `ResolvedAgent.ownerId`. Never on the wire. */
    ownerId?: string;
    /** TASK-1247 — is it shared at all? See `ResolvedAgent.shared`. */
    shared?: boolean;
  }>;
}

/** The subset of @ax/conversations' `Conversation` this surface reads. */
interface ConversationRow {
  conversationId: string;
  userId: string;
  agentId: string;
  title: string | null;
  activeSessionId: string | null;
  /** The turn in flight in this conversation, if any (cleared at its turn-end). */
  activeReqId?: string | null;
  lastActivityAt?: string | null;
  createdAt: string;
  /**
   * Where the conversation's turns come from (`web`, `routine`, `slack`).
   * Read, never trusted for a shape: see `AgentDetail.origin`.
   */
  origin?: unknown;
}
interface ConversationsListInput {
  userId: string;
  agentId?: string;
}
type ConversationsListOutput = ConversationRow[];

/**
 * Content blocks, narrowed to the things this surface reads.
 *
 * `text` is the bubble. The `tool_use` / `tool_result` fields behind it are the
 * step panel (TASK-352) — the persisted twins of the live `tool-use` /
 * `tool-result` SSE frames. The spellings do NOT line up field for field: the
 * transcript says `id` / `tool_use_id` / `is_error` where the wire says
 * `toolCallId` / `isError`, while `activityPhrase` and `held` are the same word
 * in both. Normalizing that difference away is what `turnToolCalls` below is
 * for, and why the shared shaper takes neither shape directly.
 *
 * WHAT IS NOT LISTED, on purpose: `thinking`. It is not narrowed away by
 * accident — nothing on this surface reads it, and `renderableText` below is
 * the filter that keeps it off the wire entirely.
 */
type TurnBlock = {
  type: string;
  text?: string;
  /** `tool_use`: the call id, the tool's wire name, the host-authored phrase. */
  id?: string;
  name?: string;
  activityPhrase?: string;
  /**
   * `tool_use`: the model-authored arguments. READ, never forwarded —
   * `stepDetail` reduces it to one fenced line so two calls to the same tool
   * can be told apart (TASK-419), and the blob itself goes no further than
   * `turnToolCalls`. The live path applies the same function to the same
   * field on its own frame.
   */
  input?: unknown;
  /** `tool_result`: which call it answers, and how that call ended. */
  tool_use_id?: string;
  is_error?: boolean;
  held?: boolean;
  content?: unknown;
  /**
   * `attachment`: a file the person sent, as `routes-chat.ts` writes it after
   * `attachments:commit` (TASK-424), or a file the runner published.
   * `attachmentId` is opaque and is what `GET /api/files` takes;
   * `filename` is the person's own name for the file (or one the agent chose)
   * and is therefore untrusted text, rendered as a React child and never as
   * markup. `turnAttachments` re-checks the whole block against
   * `AttachmentBlockSchema` before any of it travels.
   */
  attachmentId?: string;
  filename?: string;
  mediaType?: string;
  sizeBytes?: number;
};
interface TurnRow {
  turnId: string;
  turnIndex: number;
  role: 'user' | 'assistant' | 'tool';
  contentBlocks: TurnBlock[];
  createdAt: string;
}
interface ConversationsGetInput {
  conversationId: string;
  userId: string;
}
/**
 * One host-only display event off `conversations:get` (TASK-66's redisplay
 * log, folded to its terminal state per key by the projection).
 *
 * Narrowed to what this surface draws: `turn-error` (TASK-498).
 * `permission-card` rides the same array and is deliberately
 * NOT drawn from here — the in-thread approval card is already built from the
 * decisions queue (`approvalMessages` below), and a second producer for one
 * row is exactly the drift invariant 4 forbids. A connector's card is read for
 * WHEN it was asked, and nothing else (`connectorAsksIn`).
 *
 * `payload` is opaque and UNTRUSTED (it is the host's own frame body, which
 * for a turn-error carries model/provider vocabulary). Every field is checked
 * before it leaves here, never spread.
 */
interface DisplayEventRow {
  kind: 'permission-card' | 'turn-error' | 'step-summary';
  key: string;
  payload: Record<string, unknown>;
  createdAt: string;
}
interface ConversationsGetOutput {
  conversation: ConversationRow;
  turns: TurnRow[];
  /**
   * Optional on THIS side on purpose: a `conversations:get` implementation
   * predating TASK-66 answers no such field at all, and absence must read as
   * "no host-only events to replay" rather than as a crash in the thread
   * build. (The shipped producer always sets it.)
   */
  displayEvents?: DisplayEventRow[];
}

/**
 * What the Tasks page (TASK-909) reads off one `routines:list` view. The bus
 * has already parsed the answer through `RoutineListOutputSchema` (the
 * service's `returns`), so these fields are read, not validated again. The
 * trigger, the active hours and the zone a finish date was set from are read
 * only for that date's time zone (TASK-951, TASK-955).
 */
type TaskListView = Pick<
  RoutineView,
  | 'routineId'
  | 'name'
  | 'kind'
  | 'enabled'
  | 'permissions'
  | 'ownedByCaller'
  | 'task'
  | 'noRecentUpdate'
  | 'steps'
  | 'finishBy'
  | 'finishByTimeZone'
  | 'done'
  | 'schedule'
  | 'activeHours'
  | 'origin' | 'delivery' | 'lastRunAt' | 'lastStatus' | 'lastError' | 'lastWarning' | 'conversation' | 'webhook'
>;
interface TaskListOutput {
  routines: TaskListView[];
}

/**
 * What the task page (TASK-910) reads off one `routines:get` view, and off
 * each of its `routines:recent-fires` rows. The bus has already parsed both
 * answers through the services' `returns` (`RoutineGetOutputSchema`,
 * `RoutineRecentFiresOutputSchema`), so these fields are read, not validated
 * again.
 */
type TaskDetailView = Pick<
  RoutineView,
  | 'kind'
  | 'name'
  | 'enabled'
  | 'revision'
  | 'permissions'
  | 'ownedByCaller'
  | 'schedule'
  | 'activeHours'
  | 'nextRunAt'
  | 'promptBody'
  | 'goodWhen'
  | 'task'
  | 'noRecentUpdate'
  | 'steps'
  | 'finishBy'
  | 'finishByTimeZone'
  | 'done'
  | 'origin' | 'delivery' | 'lastRunAt' | 'lastStatus' | 'lastError' | 'lastWarning' | 'conversation' | 'webhook'
>;
type TaskFireView = Pick<
  RoutineFireView,
  'firedAt' | 'status' | 'error' | 'report' | 'conversationId' | 'triggerSource'
>;
interface TaskKeyInput {
  agentId: string;
  routineId: string;
}
interface TaskFiresInput extends TaskKeyInput {
  limit: number;
}
interface TaskFiresOutput {
  fires: TaskFireView[];
}
interface TaskClearNotesOutput {
  cleared: true;
}

/**
 * `routines:recent-replies` and `routines:reply` (TASK-931), as the task page
 * uses them. The bus has already parsed both answers through the services'
 * `returns` (`RoutineRecentRepliesOutputSchema`, `RoutineReplyOutputSchema`).
 * Only the fields named here are read: a reply's id and who wrote it stay on
 * the host (`toTaskReply` turns the author into `byYou`), and of a sent reply
 * only what it did about a check-in is answered.
 */
interface TaskRepliesInput extends TaskKeyInput {
  limit: number;
}
type TaskReplyView = Pick<RoutineReplyView, 'authorUserId' | 'text' | 'sentAt'>;
interface TaskRepliesOutput {
  replies: TaskReplyView[];
}
interface TaskReplyInput extends TaskKeyInput {
  requestId: string;
  text: string;
}
type TaskReplyOutput = Pick<RoutineReplyOutput, 'checkIn'>;

/**
 * `routines:set-steps` (TASK-949), as the task page uses it. `ops` crosses as
 * the body sent it: the contract checks every change, its text included,
 * before anything is written. The bus has already parsed the answer through
 * the service's `returns` (`RoutineSetStepsOutputSchema`), so `skipped` is
 * read, not checked again. The steps are still read as leniently as a view's
 * (`readStepList`) and built field by field (`toTaskStep`), so the answer
 * draws every step exactly as the task page's own read does.
 */
interface TaskStepsInput extends TaskKeyInput {
  requestId: string;
  ops: unknown[];
}
interface TaskStepsOutput {
  steps: unknown;
  skipped: number;
}

/**
 * `routines:set-finish-by` (TASK-951), as the task page uses it. The bus has
 * already parsed the answer through the service's `returns`
 * (`RoutineSetFinishByOutputSchema`). TASK-955: the answer's zone is the one
 * the date was saved with, which the answer's days left are counted in.
 */
interface TaskSetFinishByInput extends TaskKeyInput {
  finishBy: string | null;
  /** TASK-955: sent only when the browser named a zone this host can count in. */
  finishByTimeZone?: string;
}
type TaskSetFinishByOutput = Pick<RoutineSetFinishByOutput, 'finishBy' | 'finishByTimeZone'>;

/**
 * `routines:complete` (TASK-950), Mark done, as the task page uses it. The bus
 * has already parsed its answer through `RoutineCompleteOutputSchema`.
 * `routines:reopen`, Not yet and Reopen, takes a reply's input and answers a
 * reply's (`TaskReplyInput`, `TaskReplyOutput`).
 */
interface TaskCompleteInput extends TaskKeyInput {
  requestId: string;
}
type TaskCompleteOutput = RoutineCompleteOutput;

/**
 * `routines:duplicate` (TASK-953), as the task page uses it: the task's key
 * and a request id, nothing about the copy, which the host names, owns and
 * keeps paused. The bus has already parsed the answer through the service's
 * `returns` (`RoutineDuplicateOutputSchema`), and only the copy's id is read.
 */
interface TaskDuplicateInput extends TaskKeyInput {
  requestId: string;
}
interface TaskDuplicateOutput {
  routineId: string;
}

/**
 * `connectors:tool-labels` (TASK-744), duck-typed (I2): which connector each
 * opaque tool namespace belongs to, for one user.
 */
interface ConnectorToolLabelsInput {
  userId: string;
}
interface ConnectorToolLabelsOutput {
  // TASK-753: `tools` carries the server's cached tool titles when known.
  connectors: Array<{ toolNamespace: string; name: string; tools?: Array<{ name: string; title: string }> }>;
}

/**
 * The memory engine's `memory:status` — ctx-only (it answers for the caller
 * ctx's user), so the input is empty. Its reply is declared here for the
 * reader but validated as `unknown` at the call site, because it crossed the
 * bus: `{ extraction: 'paused'; reason: 'missing-credential' } |
 * { extraction: 'ok' }`.
 */
type MemoryStatusInput = Record<string, never>;

/**
 * The decision row as @ax/decisions stores it — the FULL one, `call` and all.
 *
 * Named `StoredDecision` so it can never be confused with the wire `Decision`
 * imported above: they are different shapes on purpose, and the difference is
 * the whole job of `toWireDecision`. Duck-typed rather than imported, because
 * plugins talk through the hook bus and never through each other's modules
 * (invariant 2).
 *
 * `call.input` is MODEL-AUTHORED. Its text reaches the wire through exactly
 * two readers, both on open rows only: `wireRequest`, which fences and caps it
 * into the approval card's "what it will send" block (TASK-699), and
 * `wireTask`, which fences a proposed brief's own fields (TASK-906). The
 * structure itself never crosses the wire.
 */
interface StoredDecision {
  id: string;
  agentId: string;
  ownerUserId: string;
  conversationId: string;
  kind: 'action' | 'grant';
  attendance: 'attended' | 'unattended';
  status: DecisionStatus;
  call: { id: string; name: string; input: unknown };
  callFingerprint: string;
  ruleId: string | null;
  irreversible: boolean;
  // `label` is NULLABLE on the stored row, and this mirror has to say so or
  // it quietly stops being a mirror: `@ax/decisions` STRIPS the label as it
  // moves a row to `stale` (AW-7), because the "checked against…" clause
  // describes hold-time and is false the instant the guard trips.
  freshness: { kind: string; value: string; label: string | null } | null;
  summary: string;
  detail: string;
  preview: { meta: string; body: string } | null;
  primaryLabel: string;
  secondaryLabel: string;
  ghostLabel: string;
  approvedText: string;
  dismissedText: string;
  createdAt: string;
  expiresAt: string;
  resolvedAt: string | null;
  staleReason: string | null;
  consumedAt: string | null;
  replayDueAt: string | null;
  replayClaimedAt: string | null;
  replayedAt: string | null;
  // On an ABANDONED row, the closed code `tool-error` when the connector's
  // service said the call failed, so the tool may have run (TASK-1046 review
  // F3; `TOOL_ERROR_REPLAY_CODE`).
  // Never crosses the wire; `toolReportedError` is derived from it.
  replayError: string | null;
  // TASK-1046 — set when the host sent a call and got no reliable answer (a
  // failed row that is ABANDONED rather than refused). Optional: an older
  // producer omits it. It never crosses the wire; `outcomeUnknown` is derived.
  replayAbandonedAt?: string | null;
  // TASK-574 — the attended path's deferred delivery. `deliveryDueAt` is when
  // the resolution is due to reach the warm agent (the undo window closing;
  // the sweep clears it as it delivers), `deliveredAt` is when it did. Both
  // OPTIONAL: the plugin is duck-typed across the bus and an older producer
  // sends neither, so every read here is `?? null`.
  approvalScope?: 'once' | 'agent-routines';
  consentDeliveryState?: 'none' | 'pending' | 'delivered' | 'failed';
  consentGranted?: boolean | null;
  routineOutcome?: 'succeeded' | 'failed' | null;
  routineReleaseAt?: string | null;
  consentDeliveryClaimedAt?: string | null;
  deliveryDueAt?: string | null;
  deliveredAt?: string | null;
}

interface DecisionsListInput {
  userId: string;
  agentId?: string;
  status?: DecisionStatus;
}
interface DecisionsListOutput {
  decisions: StoredDecision[];
}

/**
 * `decisions:count` — how many decisions an agent raised for this person in a
 * window, duck-typed like every other hook on this surface (I2).
 *
 * NO STATUS FIELD, and its absence is the contract rather than an omission.
 * The counter's question spans every status ("whatever you decided"), and the
 * plugin answers it by naming none — which is also what lets that read skip
 * the expiry sweep. A `status` added here would be a different question with a
 * different cost.
 */
interface DecisionsCountInput {
  userId: string;
  agentId?: string;
  /** ISO instant, INCLUSIVE — decisions raised at or after it. */
  since: string;
}
interface DecisionsCountOutput {
  count: number;
}

interface DecisionsGetInput {
  decisionId: string;
  userId: string;
}
interface DecisionsGetOutput {
  decision: StoredDecision | null;
}

interface DecisionsResolveInput {
  decisionId: string;
  userId: string;
}
interface DecisionsApproveInput extends DecisionsResolveInput {
  approvalScope?: 'once' | 'agent-routines';
  /**
   * TASK-278 — the continuation turn's chat correlation, minted HERE (this
   * route owns chat-flow reqIds). Duck-typed like everything else in this
   * file (I2): `@ax/decisions` declares the contract, we just speak it.
   */
  continuationReqId: string;
  /**
   * TASK-1046, review F2 — did the card show the person this request WHOLE?
   * `@ax/decisions` makes a connector call on the host only on `true`, because
   * it sends the recorded input verbatim and the card caps what it shows.
   * Computed HERE from the stored row by `requestShownInFull`, with the same
   * function the card is drawn from, and never read from the request body
   * (which may carry only `approvalScope`).
   */
  requestShownInFull: boolean;
}
interface DecisionsApproveOutput {
  decision: StoredDecision | null;
  executed: boolean;
  path: ExecutionPath | null;
  error: string | null;
  pendingUntil: string | null;
  streamReqId: string | null;
}
interface DecisionsDismissOutput {
  decision: StoredDecision | null;
}
interface DecisionsUndoOutput {
  decision: StoredDecision | null;
  undone: boolean;
}

// --- wire shapes ----------------------------------------------------------

/**
 * `GET /api/workspace/state` — the roster, and only the roster.
 *
 * There is no `activity` here and no `decisions` here. Each of those is one
 * collection with exactly one producer of its own — `GET
 * /api/workspace/activity` and `GET /api/workspace/decisions` — because two
 * fields over one collection is invariant 4 violated in the BFF, and because a
 * sub-array of a state blob cannot be paginated or re-fetched on its own after
 * someone approves something.
 *
 * The queue's field lived here for one slice as an honest `[]` while
 * @ax/decisions was being built. It moves out for the same reason the activity
 * feed did, not because the empty was wrong.
 */
export interface WorkspaceStateResponse {
  agents: WorkspaceAgent[];
}

/** `GET /api/workspace/decisions` — the Today queue, still-open rows only. */
export interface DecisionsResponse {
  decisions: Decision[];
}

/**
 * `GET /api/workspace/grants` — capability grants still waiting on this person
 * (TASK-373).
 *
 * The rows come straight out of the pending-card buffer the SSE stream fills:
 * the same `PermissionRequest` the live stream would have carried, read back
 * with the conversation and agent it was raised on, so a grant raised while
 * the workspace was closed is waiting on an idle Today instead of lost.
 *
 * There is no scoping parameter, and there cannot be one: scoping is the owner
 * the PRODUCER recorded at append time (`ChunkBuffer.appendPermissionCard`),
 * and nothing the caller sent took any part in it. "No such conversation" and
 * "not yours" are therefore the same empty list — no existence leak is
 * possible by construction.
 *
 * Host cards are deliberately absent (they are turn-scoped; answering a stale
 * one offers a control that cannot do what it says — TASK-375), and so are
 * cards buffered with no owner: an unattributable card is never shown to
 * whoever happened to ask.
 */
export interface GrantsResponse {
  grants: Array<{
    /** The conversation the grant was raised on. The answer POST needs it. */
    conversationId: string;
    /** The agent that asked — recorded with the card by the producer. */
    agentId: string;
    /**
     * The card verbatim. Public manifest data by construction (hostnames, slot
     * names), and byte-identical to what the SSE `permissionRequest` frame
     * writes to the same browser — fencing one copy and not the other would
     * make the fetched grant and the streamed grant of one subject disagree.
     */
    request: PermissionRequest;
  }>;
}

/**
 * `POST /api/workspace/grants/decline` — "Not now", written down (TASK-444).
 *
 * Product vocabulary only, and that is the test that this payload is
 * storage-agnostic (invariant 1): no key, no prefix, no timestamp. The
 * alternate implementation — a `@ax/grant-declines` plugin behind a
 * `grant-declines:record|list` hook with its own table — consumes exactly this
 * body without one field changing.
 *
 * The client's `agentId` is a CLAIM, not an authority. The handler requires an
 * exact match in the caller's OWN pending grants before it writes anything, so
 * the only thing this body can ever decline is a question the deployment is
 * genuinely asking this person right now. A triple that matches nothing —
 * whether it never existed or belongs to somebody else — is one 404.
 */
export interface DeclineGrantRequest {
  /** The agent that asked. Validated against the pending card, never trusted. */
  agentId: string;
  /** `connector`. Host cards are turn-scoped and not declinable. */
  kind: DeclinableGrantKind;
  /** The connector id the card named. */
  subjectId: string;
}

/** `200` from the decline route. A refusal we could not record is a 503, not
 *  this with `declined: false` — see the handler. */
export interface DeclineGrantResponse {
  declined: true;
}

/**
 * Validate a decline body. Nothing here is trusted beyond its shape — the
 * handler still requires the triple to match a grant genuinely pending for the
 * caller before it writes. `kind` is checked against the literal rather
 * than cast, so any other value (`host`, or anything invented) is a 400 and
 * not a key in a namespace nobody meant to create.
 */
function readDeclineBody(parsed: unknown): DeclineGrantRequest | null {
  if (typeof parsed !== 'object' || parsed === null) return null;
  const { agentId, kind, subjectId } = parsed as Record<string, unknown>;
  if (typeof agentId !== 'string' || agentId.length === 0) return null;
  if (typeof subjectId !== 'string' || subjectId.length === 0) return null;
  if (kind !== 'connector') return null;
  return { agentId, kind, subjectId };
}

/**
 * `GET /api/workspace/decisions/:decisionId` — ONE row, read back.
 *
 * The list route above answers with the still-open rows only: once a
 * decision resolves it drops out of `decisions:list`'s default status set, so
 * a resolved row the client is still showing can never come back through a
 * re-fetch of the queue. And a resolved row is exactly the case that needs
 * re-reading — it is the one carrying the Undo affordance, and `undoable`
 * goes false the moment `decisions:approve` (or the replay it schedules)
 * marks the row `consumedAt`. The approve response itself cannot carry that:
 * it is captured a moment after `resolvedAt`, before anything has consumed
 * the authorisation, so it is always `undoable: true` and stays that way in
 * the client's hands until something re-reads the row. This route is that
 * re-read — the one way `undoable` reaching false ever reaches the browser.
 */
export interface DecisionResponse {
  decision: Decision;
}

/**
 * `POST /api/workspace/decisions/:decisionId/approve`.
 *
 * Everything past `decision` is the plugin's answer about what actually
 * happened, passed straight through: `executed` is only ever true when a host
 * executor returned, and `pendingUntil` is non-null when what was approved
 * waits for the undo window to close — a call's deferred host execution, or
 * (TASK-574) the attended path's deferred delivery to the warm agent. The one exception is `streamReqId` (TASK-278): the plugin reports
 * whether it scheduled delivery to a warm agent, but the BIND that makes the
 * id streamable is this route's — so the route answers null whenever the bind
 * did not land.
 */
export interface ApproveResponse {
  decision: Decision;
  executed: boolean;
  path: ExecutionPath | null;
  /**
   * The host executor's sanitised failure detail — AUDIT-TRAIL data, not a
   * receipt. The approval card never shows it: `toWireDecision` drops
   * `replayError` from the wire `Decision` outright, and the card renders the
   * AUTHORED failure line and this decision's id instead, because a host
   * tool's message can quote model-authored input back at us.
   *
   * ONE SURFACE DOES SHOW IT, and this comment used to deny that in general
   * terms. Since TASK-279 the Activity feed carries the same string as a
   * receipt row's SECOND line (`receiptToActivityEvent`), fenced, beside the
   * authored sentence and never as it — the same slot a failed routine fire's
   * own error already occupies. "Never the receipt" is the rule and it still
   * holds everywhere; "never rendered" was never the rule, and stating it that
   * broadly would have the next reader filing the feed as a bug.
   */
  error: string | null;
  pendingUntil: string | null;
  /**
   * TASK-278 — the continuation turn's reqId, bound as the conversation's
   * `active_req_id` when the approval is scheduled for delivery to a warm
   * agent. The open thread attaches its stream consumer to
   * `GET /api/chat/stream/<streamReqId>` for the live continuation — at
   * `pendingUntil` when one is set (TASK-574: the host tells the agent only
   * once the undo window closes). Null on
   * every path where no turn runs to watch (parked, host replay, deferred,
   * already resolved) and whenever the bind could not be established — in
   * which case the client opens nothing and the receipts stand as they did
   * before. A renderer must never promise a live continuation off anything
   * but a non-null value here.
   */
  streamReqId: string | null;
}

export interface DismissResponse {
  decision: Decision;
}

export interface UndoResponse {
  /**
   * The row as it stands. On a refusal (`undone: false`) it carries
   * `undoable: false` — see `undoDecision` below for why the projection alone
   * would not say so, and why saying so here is not a second copy of the rule.
   */
  decision: Decision;
  /** False when there was nothing left to take back. */
  undone: boolean;
}

/**
 * `GET /api/workspace/agents/:agentId` — everything the detail panel renders.
 *
 * Deliberately has NO `stats` field: the "This week" panel is not rendered in
 * this slice, because a counter with nothing behind it is a claim we can't
 * back. Same reasoning for the absent `suggestions`.
 *
 * And no `files` (AW-12). The Files tab is its own read for the same reason
 * the activity feed is: a sub-array of a detail blob cannot carry the
 * difference between "this agent has written nothing" and "we could not read
 * its workspace". Shipping `files: []` inside a 200 meant the tab rendered
 * "has not written anything yet" over a failed listing, and there was nowhere
 * on the wire to say otherwise. `GET .../files` is that somewhere.
 */
export interface AgentDetail {
  agent: WorkspaceAgent;
  /**
   * The conversation `thread` was read from: the agent's current one, or the
   * one named by `?conversationId=`. `null` when the agent has never had a
   * conversation, or when the current one vanished between the list and the
   * read (a benign race — see `agentDetail`).
   */
  conversationId: string | null;
  /**
   * The reply still being written in that conversation (`replyInFlight`),
   * or `null`. A page opened or reloaded mid-turn reattaches to it: the runner
   * stores a reply only when it ends, so without this the turn so far, and
   * everything after, was invisible until then. The stream route re-checks
   * ownership of the id itself (`conversations:get-by-req-id`).
   */
  liveReqId: string | null;
  /**
   * TASK-1093 — where that conversation takes its messages: its stored origin
   * as `conversations:get` answered it (`'web'`, `'routine'`, `'slack'`).
   * A Slack DM thread is read-only here (the send route answers
   * `409 conversation-read-only`), and the page has to know that BEFORE
   * anyone types into it, so it shows where to reply instead of a composer.
   * `null` with no conversation, or when the store answered no string.
   */
  origin: string | null;
  /** Reconstructed from that conversation's turns. */
  thread: ThreadMessage[];
  /**
   * The connectors the agent asked to use in that conversation, and whether
   * the person has said anything since (`connectorAsksIn`). A card answered
   * somewhere else reads it before it picks the turn back up. Ids only: the
   * cards themselves come from `GET /api/workspace/grants`.
   */
  connectorAsks: { connectorId: string; followed: boolean }[];
  /**
   * How the approval read behind `thread` went — the read that decides whether
   * the thread carries approval cards at all.
   *
   * There is a `status` here and NO rows, and both halves are deliberate. The
   * rows come from `GET /api/workspace/decisions`, the one producer, and a
   * second copy riding along here is the two-producers bug (see the splice in
   * `agentDetail`). But without the status a failed read left the thread simply
   * shorter, and a thread with no approval card is read as "nothing is waiting
   * on you" — which is the one thing this surface must never say when it does
   * not know.
   */
  decisions: { status: WorkspaceReadStatus };
  /** Older conversations, newest first, excluding the current one. */
  past: PastConversation[];
  /**
   * The current (most recently active) conversation as a list row, so the
   * sidebar can name it by its title instead of "Current conversation".
   * `null` when the agent has never had one. Present whichever conversation
   * `thread` was read from: the sidebar lists `latest` + `past` either way.
   */
  latest: PastConversation | null;
  /**
   * The Memory tab, split by WHO OWNS IT (AW-13), each half carrying how its
   * read went.
   *
   * The `rules` doc is present whenever we READ the tier, even when the user
   * has written nothing: it is the editor, and an editor that only appears
   * once you have already typed in it is not an editor. It is absent only when
   * we could not read, or when this deployment keeps no rules at all — and
   * `status` says which, because the two need different sentences (TASK-417).
   */
  memory: AgentMemoryRead;
  /**
   * TASK-744 — which connector each tool namespace belongs to, for THIS
   * reader, so the LIVE step panel can name a connector tool the way the
   * reloaded `thread` already does ("Linear · Create issue"). `toolNamespace`
   * is a lookup key, never rendered; `name` is fenced. Connectors the reader
   * cannot resolve are absent, and their tools read as the tool name alone.
   * TASK-753: `tools`, when present, is the MCP server's own cached title for
   * each tool that has one (fenced), preferred over the humanized name.
   */
  connectorTools: ConnectorToolsRow[];
}

/**
 * `GET /api/workspace/agents/:agentId/user-files[/*]` — the agent's files.
 *
 * This is the agent's cwd and HOME: it is where a deliverable lands when
 * nobody said otherwise.
 *
 * It is a TREE, not a list, because that is what the backing hook answers:
 * `sandbox:read-user-files` returns one directory's immediate children, not a
 * recursive walk. So one shape covers both answers and the client navigates.
 *
 * `path` is the raw key the client puts back on the wire and is never
 * rendered; `name` is the fenced label. Fencing a key can collapse two
 * distinct paths onto one, and a label that cannot be used to fetch anything
 * is not a key. Filenames are authored by the agent with no validation, which
 * is exactly the Trojan-source surface (CVE-2021-42574) a file listing is
 * famous for (`report.md` written with a U+202E in front of it renders as
 * something else entirely), so the fence is not optional.
 */
export interface UserFileEntry {
  /** RAW key, relative to the root. `docs/note.md`. Never rendered. */
  path: string;
  /** The fenced label — one path segment. */
  name: string;
  kind: 'file' | 'dir';
}

/**
 * Why a file body is `null` or short: `'binary'` (not text), `'too-large'`
 * (cut at `FILE_BODY_MAX_BYTES`), or `null` for "this is the whole file", a
 * promise we keep.
 */
export type FileBodyClipped = 'binary' | 'too-large' | null;

export type AgentUserFilesResponse =
  | {
      kind: 'dir';
      /** The raw key this answers for. `''` is the root. */
      path: string;
      /** The fenced label — the last segment, or `''` at the root. */
      name: string;
      entries: UserFileEntry[];
      /**
       * `true` when the directory holds more children than one response
       * carries. Said out loud for the same reason the other listing says it:
       * a list that silently stops is a list that claims the agent has that
       * many files and no more.
       */
      truncated: boolean;
    }
  | {
      kind: 'file';
      path: string;
      name: string;
      body: string | null;
      clipped: FileBodyClipped;
    };

/**
 * The one human-owned doc's display name. Lives here rather than in the
 * component because the server decides what a row IS; the component decides
 * how it looks.
 */
export const RULES_DOC_NAME = 'Your rules';

/** `PUT /api/workspace/agents/:agentId/memory/rules` — the Instructions saved. */
export interface SaveRulesResult {
  saved: true;
  /**
   * What is stored now. The editor adopts THIS rather than the text it sent,
   * because the store normalizes (it trims trailing whitespace) and an editor
   * comparing its own text against a normalized store shows "unsaved changes"
   * forever. Returning it keeps one source of truth for the stored form
   * instead of asking the client to reimplement the rule.
   */
  body: string;
}

/** `POST /api/workspace/route` — which agent should hear this. */
export interface RouteResult {
  agentId: string;
  agentName: string;
  /** One plain-language line the UI shows so the pick is never a black box. */
  why: string;
  /**
   * `false` means "this is a guess, offer the user a way to change it". We only
   * claim confidence when there is literally no other agent to choose.
   */
  confident: boolean;
}

// --- shared helpers -------------------------------------------------------

/** Resolve the authenticated caller, or write 401 and return null. */
async function authOr401(
  bus: HookBus,
  ctx: AgentContext,
  req: RouteRequest,
  res: RouteResponse,
): Promise<string | null> {
  try {
    const r = await bus.call<AuthRequireUserInput, AuthRequireUserOutput>(
      'auth:require-user',
      ctx,
      { req },
    );
    return r.user.id;
  } catch (err) {
    // Only 'unauthenticated' is a 401; any other failure is a logged 500.
    answerRequireUserFailure(ctx, res, err, 'workspace_require_user_failed');
    return null;
  }
}

// ---------------------------------------------------------------------------
// "Other abilities" (TASK-738). Structural mirrors of @ax/tool-policy's
// override hooks — no import (invariant 2); the hook bus is the API.
// ---------------------------------------------------------------------------

type AbilityVerdict = 'allow' | 'hold' | 'deny';

interface ToolPolicySetAgentOverrideInput {
  agentId: string;
  toolKey: string;
  verdict: AbilityVerdict | null;
}
type ToolPolicySetAgentOverrideOutput =
  | { ok: true }
  | { ok: false; reason: string; ceiling?: AbilityVerdict | undefined };
interface ToolPolicyListAgentOverridesOutput {
  /** `ceiling` is the loosest verdict the store would accept for that key
   *  right now (TASK-742 reads it; the abilities switches do not need it). */
  overrides: Array<{ toolKey: string; verdict: AbilityVerdict; ceiling?: AbilityVerdict }>;
  /** TASK-754 — namespaces whose defaults the agent copied. A tool under one
   *  with no override is held (Ask first) whatever its live default says. */
  copiedNamespaces?: string[];
}

/**
 * The ONLY tool keys this surface can write. A closed table, server-side: the
 * browser names a product word and never a tool key, so nothing on the wire
 * can reach a key outside these three (tool-policy refuses others too — this
 * is the second lock, not the only one).
 */
export const ABILITY_TOOL_KEYS: Readonly<Record<AgentAbility, string>> = Object.freeze({
  webSearch: 'web_search',
  readPages: 'web_extract',
  runCode: 'Bash',
});

function isAgentAbility(v: unknown): v is AgentAbility {
  return typeof v === 'string' && (AGENT_ABILITIES as readonly string[]).includes(v);
}

/**
 * Off = an override of `deny`. Anything else — no override, or a `hold` that
 * a person did not set here — reads as on, because the switch only ever
 * writes `deny` or clears.
 */
function abilitiesFrom(out: ToolPolicyListAgentOverridesOutput): AgentAbilities {
  const denied = new Set(
    (Array.isArray(out?.overrides) ? out.overrides : [])
      .filter((o) => o?.verdict === 'deny')
      .map((o) => o.toolKey),
  );
  return {
    webSearch: !denied.has(ABILITY_TOOL_KEYS.webSearch),
    readPages: !denied.has(ABILITY_TOOL_KEYS.readPages),
    runCode: !denied.has(ABILITY_TOOL_KEYS.runCode),
  };
}

// ---------------------------------------------------------------------------
// The agent's connector list (TASK-739, connectors-rail slice 6). Structural
// mirrors of @ax/connectors' `connectors:list-effective` and @ax/agents'
// attach / detach hooks — no import (invariant 2).
// ---------------------------------------------------------------------------

interface ConnectorsListEffectiveInput {
  userId: string;
  attachmentIds: string[];
  exclusions: string[];
}
interface ConnectorsListEffectiveOutput {
  connectors: Array<{
    summary: {
      id: string;
      name: string;
      canEdit?: boolean;
      /** Whose key the connector spends (TASK-742 shows it as "access"). */
      keyMode?: 'personal' | 'workspace';
    };
    source: AgentConnectorSource;
    toolNamespaces?: Array<{ server: string; toolNamespace: string }>;
    /**
     * Only the server names (TASK-745) and the credential slots (TASK-795,
     * for the presence read) are read here. A slot is the connector's own
     * {@link ConnectorCredentialSlot} — not a hand-copied `{slot, kind}`
     * subset — so a field it grows (`headerName`, an OAuth slot's `server`)
     * is visible to every reader of this list instead of silently absent.
     */
    capabilities?: {
      mcpServers?: Array<{ name: string }>;
      credentials?: ConnectorCredentialSlot[];
    };
  }>;
}
interface AgentsAttachConnectorInput {
  actor: { userId: string; isAdmin: boolean };
  agentId: string;
  connectorId: string;
}
interface AgentsDetachConnectorInput extends AgentsAttachConnectorInput {
  exclude: boolean;
}
interface AgentsConnectorChangeOutput {
  changed: boolean;
}
/**
 * Structural mirror of @ax/agents' `agents:can-manage-connectors` (TASK-765,
 * renamed TASK-803) — no import (invariant 2). Since TASK-798 it answers whether the actor may
 * change this agent's connectors at all — add or remove: the agent's owner
 * (a team admin, on a team agent) or a workspace admin. The same rule guards
 * `agents:attach-connector` / `detach-connector`. Signing in or adding a team
 * key ON a team agent is the stricter `agents:can-set-shared-credential`
 * (TASK-813: team admins only, no workspace-admin bypass).
 */
interface AgentsCanManageConnectorsInput {
  actor: { userId: string; isAdmin: boolean };
  agentId: string;
}
interface AgentsCanManageConnectorsOutput {
  allowed: boolean;
}
/**
 * Structural mirror of @ax/agents' `agents:can-set-shared-credential`
 * (TASK-813) — no import (invariant 2). May the actor store a credential ON
 * this agent (a sign-in or a team key everyone using the agent acts as)? Only
 * an admin of the team that owns a team agent; `isAdmin` is passed for the
 * record but grants nothing, and a personal agent is always `false`.
 */
interface AgentsCanSetSharedCredentialInput {
  actor: { userId: string; isAdmin: boolean };
  agentId: string;
}
interface AgentsCanSetSharedCredentialOutput {
  allowed: boolean;
}
/**
 * Structural mirror of @ax/connectors' `credentials:authorize-agent:account`
 * (TASK-711 / TASK-788) — no import (invariant 2). With no `purpose` it asks
 * the READ question: would the vault let `userId` read this `account:` ref
 * from agent `agentId`'s row? A key nobody could read is not saved. With
 * `purpose: 'store'` it asks the WRITE question an Add asks before the
 * connector is attached (slice 3): may this ref be stored on the agent at all?
 */
interface CredentialsAuthorizeAgentInput {
  userId: string;
  agentId: string;
  ref: string;
  purpose?: 'store';
}
interface CredentialsAuthorizeAgentOutput {
  allowed: boolean;
}
/** Structural mirror of @ax/credentials' `credentials:set` input — no import (I2). */
interface CredentialsSetInput {
  scope: 'agent';
  ownerId: string;
  ref: string;
  kind: 'api-key';
  payload: Uint8Array;
}
/**
 * Structural mirror of @ax/credentials' `credentials:delete` — no import
 * (I2). Slice 3's Add undoes a key it wrote and Remove deletes the agent's
 * keys with it — always at scope `agent`.
 */
interface CredentialsDeleteInput {
  scope: 'agent';
  ownerId: string;
  ref: string;
}
/**
 * Structural mirror of @ax/mcp-oauth's `mcp-oauth:remove-shared-sign-in`
 * (TASK-858) — no import (invariant 2). Removes an agent's OAuth sign-in for
 * one connector (the agent-scope token and the agent's needs-reconnect
 * marker); the vault ref is mcp-oauth's, never ours. Since slice 3 every
 * sign-in is the agent's, so Remove calls it for any agent.
 */
interface McpOauthRemoveSharedSignInInput {
  agentId: string;
  connectorId: string;
}
interface McpOauthRemoveSharedSignInOutput {
  removed: true;
}

const AGENT_CONNECTOR_SOURCES: readonly AgentConnectorSource[] = ['attached', 'legacy-owned'];

/**
 * TASK-761 — does this agent's runner give the model connector tools at all?
 * An allow-list on purpose: a runner nobody has wired for connectors yet says
 * "can't use connectors" rather than offering setup that silently does
 * nothing. Both shipped runners load the connectors' `.mcp.json` — claude-sdk
 * hands them to the SDK, aisdk connects its own MCP clients (TASK-826). An
 * agent row with no runner predates the field and runs on claude-sdk.
 */
function runnerLoadsConnectors(runner: string | undefined): boolean {
  return runner === undefined || runner === 'claude-sdk' || runner === 'aisdk';
}

/**
 * TASK-761 / slice 3 — the shared-key check before a shared-key connector is
 * attached.
 *
 * Product rule (owner, 2026-10-02): a connector is attached to an agent ONLY
 * once what it needs is in place. Since slice 3 the Add itself puts it in
 * place for everything the agent owns — an OAuth connector is attached by its
 * sign-in callback, a per-agent key arrives in the same POST — so the only
 * thing left to CHECK before attaching is a shared key (`keyMode:
 * 'workspace'`), which an admin adds and nobody adds here. This gate is only
 * ever asked about such a connector or one with no credential slots.
 *
 * It no longer reads an agent's own sign-in or key before the attach: that
 * pre-attach read asked "is there already a token?", which is the wrong
 * question once the account belongs to the agent (the slice-3 spec, §3).
 *
 * The shared key must RESOLVE through `credentials:get` under (caller,
 * agent) — the same lookup a chat turn makes, so the vault's read-time rule
 * (credentials:authorize-global:account, TASK-697) decides whether this
 * person may spend it, exactly as at run time. The value is read host-side
 * and DROPPED: it never leaves this function.
 *
 * Fails CLOSED: a missing service or an unexpected error refuses the attach.
 */
type AttachGate =
  | { ok: true }
  | { ok: false; status: number; error: string; message?: string };

/** One credential a connector needs: the vault ref, and whether it is a sign-in. */
interface ConnectorCredentialCheck {
  ref: string;
  /** The connector's slot name this ref was derived from (TASK-813). */
  slot: string;
  /** An OAuth slot (fix: Sign in), not a key (fix: Add key). */
  signIn: boolean;
}

/**
 * The connector's credential slots → the vault refs a run would resolve
 * (`deriveCredentialPlan` from `../lib/connectors.js` — this package's LOCAL
 * copy of @ax/connectors' connect-flow derivation, not the @ax/connectors
 * function itself, which invariant 2 keeps out of here) plus each slot's
 * kind. The ONE place that mapping lives on the server: the attach gate
 * (TASK-761, a resolving `credentials:get`) and the rail's presence read
 * (TASK-795, `credentials:has`) both ask about exactly these refs.
 *
 * TASK-807 — the host's connector skip (@ax/chat-orchestrator's
 * `connectorCredentialSlots`) derives the same refs a third time. Exported so
 * `connector-credential-refs-contract.test.ts` can pin all three to one
 * fixture table: if they drift, the rail says "signed in" while the turn
 * skips the connector (or the reverse).
 *
 * TASK-810 — the one row the plan names that is NOT asked about:
 * `account:<id>:OAUTH_CLIENT_SECRET`, the admin's OAuth client secret. Nobody
 * signs in with it, so a missing one must never make the rail say "Not signed
 * in yet" (or the attach gate refuse), and the host's skip drops the same ref
 * (TASK-797), so the contract test can now pin rail == host exactly. The test
 * is the REF's suffix, not the slot's name, exactly as the host does it: a
 * lone slot named `OAUTH_CLIENT_SECRET` collapses to `account:<id>`, which is
 * that slot's own key and is still checked.
 *
 * Takes the minimal shape both callers have — a full `connectors:get` record,
 * or a `connectors:list-effective` entry's id / keyMode / slots. The bus is
 * not type-checked, so a slot that is not a {@link ConnectorCredentialSlot}
 * (a `slot` string and an `oauth` / `api-key` kind) is not one anything here
 * wrote, and is skipped rather than guessed at.
 */
export function credentialChecks(connector: {
  id: string;
  keyMode?: 'personal' | 'workspace' | undefined;
  capabilities?: { credentials?: ReadonlyArray<ConnectorCredentialSlot> } | undefined;
}): ConnectorCredentialCheck[] {
  const raw = connector?.capabilities?.credentials;
  const slots = (Array.isArray(raw) ? raw : []).filter(
    (s): s is ConnectorCredentialSlot =>
      typeof s?.slot === 'string' && (s.kind === 'oauth' || s.kind === 'api-key'),
  );
  if (slots.length === 0) return [];
  // deriveCredentialPlan reads only id, keyMode and capabilities.credentials.
  const plan = deriveCredentialPlan({
    id: connector.id,
    keyMode: connector.keyMode === 'workspace' ? 'workspace' : 'personal',
    capabilities: { credentials: slots },
  } as Connector);
  return plan
    .filter((entry) => !entry.ref.endsWith(`:${OAUTH_CLIENT_SECRET_SLOT}`))
    .map((entry) => ({
      ref: entry.ref,
      slot: entry.slot,
      signIn: slots.find((s) => s.slot === entry.slot)?.kind === 'oauth',
    }));
}

/** TASK-813 — the largest team key `payloadB64` accepted (base64 chars). */
export const AGENT_KEY_PAYLOAD_B64_MAX_CHARS = 16 * 1024;
/** Strict base64: `Buffer.from` silently coerces malformed input. */
const STRICT_BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** One key a person typed for one of a connector's api-key slots. */
interface SlotKey {
  slot: string;
  payload: Uint8Array;
}

/**
 * TASK-813 — one `{ slot, payloadB64 }` and nothing else (a client-chosen
 * `ref` is refused, not ignored): strict base64, at most
 * {@link AGENT_KEY_PAYLOAD_B64_MAX_CHARS}, decoding to something. The error
 * strings never carry any part of the body. Shared by the key PUT and the
 * key-based Add (slice 3), so both take a key on exactly the same terms.
 */
function readSlotKey(value: unknown): KeyBodyResult<SlotKey> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'invalid-body' };
  }
  const fields = value as Record<string, unknown>;
  if (Object.keys(fields).some((k) => k !== 'slot' && k !== 'payloadB64')) {
    return { ok: false, error: 'invalid-body' };
  }
  const { slot, payloadB64 } = fields;
  if (typeof slot !== 'string' || slot.length === 0 || slot.length > 64) {
    return { ok: false, error: 'invalid-body' };
  }
  if (
    typeof payloadB64 !== 'string' ||
    payloadB64.length === 0 ||
    payloadB64.length > AGENT_KEY_PAYLOAD_B64_MAX_CHARS ||
    payloadB64.length % 4 !== 0 ||
    !STRICT_BASE64.test(payloadB64)
  ) {
    return { ok: false, error: 'invalid-key' };
  }
  const payload = new Uint8Array(Buffer.from(payloadB64, 'base64'));
  if (payload.length === 0) return { ok: false, error: 'invalid-key' };
  return { ok: true, value: { slot, payload } };
}

/** TASK-813 — the key PUT body: one {@link readSlotKey}. */
function readAgentKeyBody(raw: Buffer): KeyBodyResult<SlotKey> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf-8')) as unknown;
  } catch {
    return { ok: false, error: 'invalid-json' };
  }
  return readSlotKey(parsed);
}

/**
 * Slice 3 — the most keys one Add may carry. Far above any real connector's
 * slot count (the connector's own slots are the true bound, checked once its
 * definition is read); this only stops an oversized list being parsed.
 */
const ATTACH_KEYS_MAX = 16;

/**
 * Slice 3 — the Add body: `{ connectorId, keys? }` and nothing else.
 * `keys` (when present) is a list of {@link readSlotKey} entries with no slot
 * named twice; whether the slots are the connector's — and all of them — is
 * decided once its definition is read. `keys: undefined` = none were sent.
 */
function readAttachBody(
  raw: Buffer,
): KeyBodyResult<{ connectorId: string; keys: SlotKey[] | undefined }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf-8')) as unknown;
  } catch {
    return { ok: false, error: 'invalid-json' };
  }
  const fields = (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed
    : {}) as Record<string, unknown>;
  if (!isConnectorId(fields.connectorId)) return { ok: false, error: 'invalid-connector' };
  if (Object.keys(fields).some((k) => k !== 'connectorId' && k !== 'keys')) {
    return { ok: false, error: 'invalid-body' };
  }
  if (fields.keys === undefined) return { ok: true, value: { connectorId: fields.connectorId, keys: undefined } };
  if (!Array.isArray(fields.keys) || fields.keys.length > ATTACH_KEYS_MAX) {
    return { ok: false, error: 'invalid-body' };
  }
  const keys: SlotKey[] = [];
  for (const entry of fields.keys) {
    const key = readSlotKey(entry);
    if (!key.ok) return key;
    if (keys.some((k) => k.slot === key.value.slot)) return { ok: false, error: 'invalid-body' };
    keys.push(key.value);
  }
  return { ok: true, value: { connectorId: fields.connectorId, keys } };
}

/** A key body reader's answer: the value, or a 400 error string. */
type KeyBodyResult<B> = { ok: true; value: B } | { ok: false; error: string };

/** What the agent-key gate hands the route that passed it. */
interface AgentKeyGate<B> {
  actor: { id: string; isAdmin: boolean };
  agentId: string;
  connectorId: string;
  ctx: AgentContext;
  /** The connector's api-key plan entries: the slots an agent key can fill. */
  checks: ConnectorCredentialCheck[];
  body: B;
  /** Log a check fault by error name and answer 503 `agent-key-check-failed`. */
  failed: (step: string, err: unknown) => void;
}

async function sharedKeyGate(
  bus: HookBus,
  ctx: AgentContext,
  logger: AgentContext['logger'],
  actor: { id: string; isAdmin: boolean },
  connector: Connector,
): Promise<AttachGate> {
  // A refusal for a reason that is not "no shared key" leaves an operator a
  // trace of why (the error's NAME only — never its message, which could
  // carry vault detail).
  const failed = (step: string, err: unknown): AttachGate => {
    logger.warn('workspace_connector_attach_check_failed', {
      connectorId: connector.id,
      step,
      name: err instanceof Error ? err.name : 'unknown',
    });
    return { ok: false, status: 503, error: 'connector-check-failed' };
  };
  // Asked only for a shared-key or no-auth connector (see the caller). The
  // filter is belt and braces: a sign-in is never something checked here.
  const checks = connector?.keyMode === 'workspace' ? credentialChecks(connector).filter((c) => !c.signIn) : [];
  if (checks.length === 0) return { ok: true };
  if (!bus.hasService('credentials:get')) {
    return failed('vault-missing', undefined);
  }
  for (const entry of checks) {
    try {
      await bus.call<{ ref: string; userId: string }, unknown>('credentials:get', ctx, {
        ref: entry.ref,
        userId: actor.id,
      });
    } catch (err) {
      if (credentialMissing(err)) {
        // TASK-827 — a missing shared key is something only an admin can
        // add, so a non-admin is told to ask one.
        return {
          ok: false,
          status: 409,
          error: 'connector-needs-shared-key',
          message: actor.isAdmin
            ? 'This connector doesn’t have its shared key yet. Add it in the connector’s settings first.'
            : 'This connector doesn’t have its shared key yet. Ask a workspace admin to add it.',
        };
      }
      return failed('credential', err);
    }
  }
  return { ok: true };
}

/**
 * "There is no usable credential" — absent, or an OAuth sign-in whose refresh
 * was rejected. The reconnect error crosses the bus twice (resolver →
 * credentials:get → here) and is wrapped on the way, so it is recognised by
 * name on the error or its cause, never by importing @ax/mcp-oauth (I2).
 */
function credentialMissing(err: unknown): boolean {
  if ((err as { code?: unknown })?.code === 'credential-not-found') return true;
  const named = (e: unknown): boolean =>
    e instanceof Error && e.name === 'NeedsReconnectError';
  return named(err) || named((err as { cause?: unknown })?.cause);
}

/**
 * The wire rows. Names are author-chosen text, so they are fenced like every
 * other label on this surface; a row whose name fences to nothing is shown
 * by its id rather than dropped — dropping it would hide reach.
 */
/**
 * Rows start `ok` and not removable; the GET overlays stored health
 * (TASK-741) and the may-manage answer (TASK-765 / TASK-798) afterwards.
 */
function toConnectorRows(out: ConnectorsListEffectiveOutput): AgentConnectorRow[] {
  const rows: AgentConnectorRow[] = [];
  for (const entry of Array.isArray(out?.connectors) ? out.connectors : []) {
    const id = entry?.summary?.id;
    if (!isConnectorId(id)) continue;
    const source = AGENT_CONNECTOR_SOURCES.includes(entry.source) ? entry.source : 'attached';
    rows.push({
      id,
      name: fenceLine(entry.summary.name, RAIL_LABEL_MAX_CHARS) ?? id,
      source,
      editable: entry.summary.canEdit === true,
      health: 'ok',
      removable: false,
    });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Connector health (TASK-741, connectors-rail slice 8). Structural mirrors of
// @ax/mcp-oauth's `mcp-oauth:status-batch` and @ax/mcp-client's
// `connectors:inventory-status-batch` / `connectors:describe-tools` — no
// import (invariant 2). Both batch reads answer from STORED state: drawing the
// list never refreshes a token or reaches a server.
// ---------------------------------------------------------------------------

interface McpOAuthStatusBatchOutput {
  needsReconnect: string[];
  /**
   * TASK-756 — the subset whose rejected sign-in is the agent's. Since slice 5
   * every sign-in is the agent's, so this always equals `needsReconnect`.
   */
  shared?: string[];
  /**
   * Slice 4 — connector id → the agent's sign-in identity, for each requested
   * connector the agent holds a sign-in for. `account` is untrusted provider
   * text (sanitized there; display only). Absent from an older mcp-oauth.
   */
  signIns?: Record<string, unknown>;
}

/** Slice 4 — one `signIns` entry as read, every field checked. */
interface SignInIdentityRead {
  account: string | null;
  signedInBy: string | null;
  signedInAt: string | null;
}

/**
 * Slice 4 — a signer as `auth:get-user` describes them (trimmed; blank → null).
 * The email is shown only to a workspace admin or the signer themself.
 */
interface SignerName {
  displayName: string | null;
  email: string | null;
}

/**
 * Structural mirror of `auth:get-user` (registered by the auth plugin; no
 * import — invariant 2). Only the display fields are read.
 */
interface AuthUserLike {
  displayName?: string | null;
  email?: string | null;
}

/**
 * TASK-1247 — the "Shared by" line's read of `auth:get-user`: the display name
 * and nothing else. It has no email field on purpose, so the line can never
 * fall back to one (unlike a connector's signer, whose email an admin may see).
 */
interface AuthUserNameLike {
  displayName?: unknown;
}

/**
 * TASK-1247 — the most a "Shared by" name may be, in code points. A display
 * name is user-written, and this line is how someone tells whose agent they
 * are using, so it is fenced like every other label here.
 */
const SHARED_BY_NAME_MAX_CHARS = 80;

/**
 * TASK-1247 — does this row get a "Shared by" line? Only for someone who
 * didn't create the agent (a co-owner, or someone it is only shared with), and
 * only on an agent that is shared: a co-owned agent nobody else uses has no
 * sharer to name. Keyed on `shared`, @ax/agents' one "is it shared?" answer,
 * read through TASK-1248's {@link isSharedPersonalAgent} (`personal` and
 * exactly `true`); an answer that doesn't say so gets no line.
 */
function showsSharedBy(
  agent: { visibility?: unknown; shared?: unknown },
  access: AgentAccess,
): boolean {
  return (access === 'co-owner' || access === 'audience') && isSharedPersonalAgent(agent);
}

/** TASK-1247 — how the caller stands with one agent, as its wire row says it. */
interface AgentStanding {
  access: AgentAccess;
  /** Set only when {@link showsSharedBy}: the creator's name, or `null` when it couldn't be looked up. */
  sharedBy?: string | null;
}

/** TASK-1247 — what `standingOf` and the "Shared by" lookup read off an agent row. */
interface StandingFields {
  visibility?: unknown;
  isOwner?: unknown;
  ownerId?: unknown;
  shared?: unknown;
}

/**
 * TASK-1247 — the creators whose names these rows' "Shared by" lines need.
 * Never the caller (their own agents name nobody) and never a team.
 */
function sharedByOwnerIds(agents: readonly StandingFields[], userId: string): string[] {
  const ids: string[] = [];
  for (const agent of agents) {
    if (showsSharedBy(agent, agentAccess(agent, userId)) && typeof agent.ownerId === 'string') {
      ids.push(agent.ownerId);
    }
  }
  return ids;
}

/**
 * TASK-1247 — one agent's `access`, plus `sharedBy` when it shows one: the
 * name `names` holds for its creator, or `null` when there is none (a lookup
 * that missed, failed or found a blank name, or an answer with no `ownerId`).
 */
function standingOf(
  agent: StandingFields,
  userId: string,
  names: ReadonlyMap<string, string>,
): AgentStanding {
  const access = agentAccess(agent, userId);
  if (!showsSharedBy(agent, access)) return { access };
  const ownerId = agent.ownerId;
  return { access, sharedBy: typeof ownerId === 'string' ? (names.get(ownerId) ?? null) : null };
}

function nonEmptyStringOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/**
 * Slice 4 — the `signIns` entries for `connectorIds`, read defensively: a
 * non-object entry is dropped, a non-string field is `null`, and an id not
 * asked about is ignored.
 */
function readSignIns(
  raw: unknown,
  connectorIds: readonly string[],
): Map<string, SignInIdentityRead> {
  const out = new Map<string, SignInIdentityRead>();
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  const rec = raw as Record<string, unknown>;
  for (const id of connectorIds) {
    if (!Object.prototype.hasOwnProperty.call(rec, id)) continue;
    const e = rec[id];
    if (typeof e !== 'object' || e === null || Array.isArray(e)) continue;
    const f = e as Record<string, unknown>;
    out.set(id, {
      account: nonEmptyStringOrNull(f.account),
      signedInBy: nonEmptyStringOrNull(f.signedInBy),
      signedInAt: nonEmptyStringOrNull(f.signedInAt),
    });
  }
  return out;
}

/**
 * Structural mirror of @ax/credentials' `credentials:has` (TASK-795) — no
 * import (invariant 2). Walks the same user → agent (ctx.agentId) → global
 * lookup and authz as `credentials:get`, but only answers whether a value is
 * there: it never resolves or refreshes one.
 */
interface CredentialsHasInput {
  ref: string;
  userId: string;
}
interface CredentialsHasOutput {
  present: boolean;
}

type ConnectorInventoryStatus = 'ok' | 'unreachable' | 'needs-auth' | 'unknown';
interface InventoryStatusBatchOutput {
  statuses: Array<{ connectorId: string; status: ConnectorInventoryStatus; checkedAt: string }>;
}

/**
 * TASK-745 — the connectors a session on this agent would open WITHOUT one
 * or more of their servers.
 *
 * When a session opens, the orchestrator's `foldConnectorCaps` keys each
 * connector server by its tool namespace and DROPS (fail closed, log only) a
 * server whose namespace is missing, malformed, or already taken by an earlier
 * server in the session. Today the only realistic way to get there is a
 * connector that declares two servers under one name. The person never saw
 * it: the connector just quietly had fewer tools.
 *
 * This replays THAT rule over the SAME input — `connectors:list-effective`,
 * read under the caller, in the order the session folds it — so the rail can
 * say so before a session even starts. It is a mirror, not a second decision:
 * the orchestrator's fold stays the enforcement, and keeping this in step is
 * pinned on both sides (connector-union.ts names this function). This list is
 * every connector a session can have.
 */
function connectorsNotLoaded(out: ConnectorsListEffectiveOutput): Set<string> {
  const notLoaded = new Set<string>();
  const used = new Set<string>();
  for (const entry of Array.isArray(out?.connectors) ? out.connectors : []) {
    const id = entry?.summary?.id;
    const nsByServer = new Map<string, string>();
    for (const t of Array.isArray(entry?.toolNamespaces) ? entry.toolNamespaces : []) {
      if (!nsByServer.has(t?.server)) nsByServer.set(t?.server, t?.toolNamespace);
    }
    const servers = entry?.capabilities?.mcpServers;
    for (const s of Array.isArray(servers) ? servers : []) {
      const ns = nsByServer.get(s?.name);
      if (typeof ns !== 'string' || !CONNECTOR_TOOL_NAMESPACE_RE.test(ns) || used.has(ns)) {
        if (typeof id === 'string') notLoaded.add(id);
        continue;
      }
      used.add(ns);
    }
  }
  return notLoaded;
}

/**
 * One health word per connector. A connector that cannot load first: neither
 * Reconnect nor Retry can fix it (only editing it can), and it is certain,
 * where the other two come from cached checks. Then a rejected sign-in
 * outranks an unreachable
 * server: Reconnect is the fix a person can act on, and a server that refuses
 * a dead token often looks unreachable too. `needs-auth` from the inventory is
 * NOT read as "sign-in expired" — it is also what a connector nobody has signed
 * in to yet reports, and telling that person their sign-in expired would be
 * wrong; only the marker the token resolver writes on a rejected refresh says so.
 * (TASK-817: that includes the renewal a tool check asks for when the provider
 * answers 401 to a stored, unexpired token — so a provider-side revocation
 * lands here too, as needs-reconnect, never as a parallel state. Keyed like
 * every marker: on the token's owner, and for a workspace-wide sign-in on the
 * person whose check saw the 401; others see it when their own check does.)
 *
 * TASK-795 — `needs-sign-in` (no credential present along the vault's lookup
 * order) sits between the two: below a rejected sign-in, which is the more
 * specific story about the same connector (Reconnect, not first-time setup),
 * and above unreachable, because a server nobody has signed in to often
 * cannot be reached either and Sign in / Add key is the fix a person can act
 * on. Full order: not-loaded > needs-reconnect > needs-sign-in > unreachable > ok.
 */
function healthOf(
  notLoaded: ReadonlySet<string>,
  needsReconnect: ReadonlySet<string>,
  needsSignIn: ReadonlySet<string>,
  inventory: ReadonlyMap<string, ConnectorInventoryStatus>,
  connectorId: string,
): AgentConnectorHealth {
  if (notLoaded.has(connectorId)) return 'not-loaded';
  if (needsReconnect.has(connectorId)) return 'needs-reconnect';
  if (needsSignIn.has(connectorId)) return 'needs-sign-in';
  if (inventory.get(connectorId) === 'unreachable') return 'unreachable';
  return 'ok';
}

// ---------------------------------------------------------------------------
// One connector's tools, per agent (TASK-742, connectors-rail slice 9).
// Structural mirrors of @ax/mcp-client's `connectors:describe-tools` and
// @ax/tool-policy's `get-connector-defaults` — no import (invariant 2). The
// key parse and inventory filter are twins of @ax/connectors'
// `tool-permissions.ts`, for the same reason.
// ---------------------------------------------------------------------------

interface DescribeToolsInput {
  userId: string;
  agentId: string;
  connectorId: string;
  force?: boolean;
}
interface DescribeToolsInventoryOutput {
  status: AgentConnectorToolsRead['status'];
  tools: Array<{
    name: string;
    title: string;
    description: string;
    readOnly: boolean | null;
    outward: boolean | null;
    toolKey: string;
  }>;
  checkedAt: string;
}
interface GetConnectorDefaultsInput {
  connectorId: string;
  toolNamespaces: string[];
}
interface GetConnectorDefaultsOutput {
  defaults: Array<{ toolKey: string; verdict: AbilityVerdict }>;
  /**
   * TASK-809 — the asked namespaces whose tools carry NO connector ceiling
   * (OAuth servers: people choose per agent). Read defensively: a missing or
   * malformed field reads as none, i.e. today's capped behaviour.
   */
  agentSourcedNamespaces?: unknown;
}

/** Rows one details view carries — tool-policy's own per-write cap. */
export const CONNECTOR_TOOLS_MAX_ROWS = 500;
/** A tool key longer than this is not one anything here wrote. */
const CONNECTOR_TOOL_KEY_MAX_CHARS = 300;
/** A vendor's tool description: a few paragraphs, and no more. */
export const CONNECTOR_TOOL_DESCRIPTION_MAX_CHARS = 1000;

const INVENTORY_STATUSES: ReadonlySet<string> = new Set([
  'ok',
  'unreachable',
  'needs-auth',
  'unknown',
]);

function isToolVerdict(v: unknown): v is AgentToolVerdict {
  return v === 'allow' || v === 'hold' || v === 'deny';
}

const VERDICT_STRICTNESS: Readonly<Record<AgentToolVerdict, number>> = {
  allow: 0,
  hold: 1,
  deny: 2,
};

/**
 * What a call gets is the strictest of the agent's own choice and the admin's
 * ceiling — the rule @ax/tool-policy enforces (`strictest`). Showing anything
 * looser would be a control that says one thing while the gate does another.
 */
function strictestVerdict(
  a: AgentToolVerdict | undefined,
  b: AgentToolVerdict,
): AgentToolVerdict {
  if (a === undefined) return b;
  return VERDICT_STRICTNESS[a] >= VERDICT_STRICTNESS[b] ? a : b;
}

/** `mcp.<ns>.<tool>` → `<ns>`, else null. The tool part must be non-empty. */
function connectorToolNamespace(toolKey: string): string | null {
  if (!toolKey.startsWith(MCP_TOOL_PREFIX)) return null;
  const rest = toolKey.slice(MCP_TOOL_PREFIX.length);
  const dot = rest.indexOf('.');
  if (dot <= 0 || dot === rest.length - 1) return null;
  return rest.slice(0, dot);
}

/** The namespaces this connector's tools live under, from the effective list. */
function ownToolNamespaces(
  entry: ConnectorsListEffectiveOutput['connectors'][number],
): string[] {
  return (Array.isArray(entry.toolNamespaces) ? entry.toolNamespaces : [])
    .map((n) => n?.toolNamespace)
    .filter((ns): ns is string => typeof ns === 'string' && CONNECTOR_TOOL_NAMESPACE_RE.test(ns));
}

/**
 * A vendor's tool description is a document, not a label: its newlines
 * survive (`fenceBody`) while the characters that rewrite a surface do not.
 * It is clamped because nobody else bounds it — in code points, like
 * `fenceLine`, so a cut never strands half a surrogate pair.
 */
function fenceToolDescription(value: unknown): string {
  if (typeof value !== 'string') return '';
  const body = fenceBody(value).trim();
  const points = [...body];
  if (points.length <= CONNECTOR_TOOL_DESCRIPTION_MAX_CHARS) return body;
  return `${points.slice(0, CONNECTOR_TOOL_DESCRIPTION_MAX_CHARS - 1).join('').trimEnd()}…`;
}

/** A row's label: the server's title, else its name, else the key's own tool part. */
function connectorToolTitle(
  toolKey: string,
  ns: string,
  title?: unknown,
  name?: unknown,
): string {
  const part = toolKey.slice(`${MCP_TOOL_PREFIX}${ns}.`.length);
  return (
    fenceLine(typeof title === 'string' ? title : null, RAIL_LABEL_MAX_CHARS) ??
    fenceLine(typeof name === 'string' ? name : null, RAIL_LABEL_MAX_CHARS) ??
    fenceLine(part, RAIL_LABEL_MAX_CHARS) ??
    // A key always starts `mcp.`, so this never fences to nothing.
    fenceLine(toolKey, RAIL_LABEL_MAX_CHARS) ??
    toolKey
  );
}

/**
 * Resolve the authenticated caller WITH the admin bit, or write 401 and
 * return null. Only the routes that hand an `actor` to a write hook need it
 * (TASK-739): the hook, not the route, decides what an admin may do.
 */
async function authActorOr401(
  bus: HookBus,
  ctx: AgentContext,
  req: RouteRequest,
  res: RouteResponse,
): Promise<{ id: string; isAdmin: boolean } | null> {
  try {
    const r = await bus.call<AuthRequireUserInput, AuthRequireUserOutput>(
      'auth:require-user',
      ctx,
      { req },
    );
    return { id: r.user.id, isAdmin: r.user.isAdmin === true };
  } catch (err) {
    // Only 'unauthenticated' is a 401; any other failure is a logged 500.
    answerRequireUserFailure(ctx, res, err, 'workspace_actor_require_user_failed');
    return null;
  }
}

/**
 * Map an `@ax/agents` connector-write refusal onto a status. `forbidden`
 * (not the agent's owner or an admin — TASK-798 — or a non-admin attaching a
 * workspace connector) is a 403 — the caller already passed `agents:resolve`,
 * so the agent's existence is not a secret from them. Anything else is not
 * ours.
 */
function connectorWriteRefused(res: RouteResponse, err: unknown): boolean {
  if (!(err instanceof PluginError)) return false;
  if (err.code === 'forbidden') {
    res.status(403).json({ error: 'forbidden' });
    return true;
  }
  if (err.code === 'not-found') {
    res.status(404).json({ error: 'agent-not-found' });
    return true;
  }
  if (err.code === 'invalid-payload') {
    res.status(400).json({ error: 'invalid-connector' });
    return true;
  }
  return false;
}

/**
 * Answer a refusal from `@ax/memory`, and say whether it was one. `forbidden`
 * (someone who may use the agent but not change its memory, or a co-owner of a
 * Just-me agent) is a 403, not a 404: the caller already passed
 * `agents:resolve`. `not-in-use` (a memory to correct or to forget, or a thing
 * to forget, that is gone since the page was read, or never was the caller's:
 * it doesn't say which) is a 409. The hook's own words stay on the server.
 */
function memoryCallRefused(res: RouteResponse, err: unknown): boolean {
  if (!(err instanceof PluginError)) return false;
  if (err.code === 'forbidden') {
    res.status(403).json({ error: 'forbidden' });
    return true;
  }
  if (err.code === 'invalid-payload') {
    res.status(400).json({ error: 'invalid-memory-request' });
    return true;
  }
  if (err.code === 'not-in-use') {
    res.status(409).json({ error: 'memory-changed' });
    return true;
  }
  return false;
}

/** `value` as 1 to `max` ids, or nothing when it is anything else. Without `max`, how many is for the hook to say. */
function memoryIds(value: unknown, max = Infinity): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) return undefined;
  return value.every((id): id is string => typeof id === 'string' && id.trim() !== '') ? value : undefined;
}

/** `value` as an object with these fields and no other, or nothing. */
function onlyFields(value: unknown, fields: readonly string[]): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return Object.keys(value).every((key) => fields.includes(key)) ? (value as Record<string, unknown>) : undefined;
}

/** The body of Forget: 1 to 100 `ids`, and `correctedToo: true` or no such field. */
function readForget(body: unknown): { ids: string[]; correctedToo?: true } | undefined {
  const { ids: list, ...rest } = onlyFields(body, ['ids', 'correctedToo']) ?? {};
  const ids = memoryIds(list, 100);
  if (ids === undefined) return undefined;
  if (!('correctedToo' in rest)) return { ids };
  return rest.correctedToo === true ? { ids, correctedToo: true } : undefined;
}

/** "Forget everything about" closes many memories at once, and one Undo brings them back. */
const MAX_UNFORGOTTEN_MEMORIES = 1000;

/**
 * Resolve the agent for ACL. `not-found` / `forbidden` → 404 (do not leak
 * existence). Any other failure is a host fault: logged (with the error) and
 * answered 503 `agent-unavailable`. Either way the response is written and
 * `null` returned.
 */
async function resolveAgentOr404(
  bus: HookBus,
  ctx: AgentContext,
  agentId: string,
  userId: string,
  res: RouteResponse,
): Promise<AgentsResolveOutput['agent'] | null> {
  try {
    const r = await bus.call<AgentsResolveInput, AgentsResolveOutput>(
      'agents:resolve',
      ctx,
      { agentId, userId },
    );
    return r.agent;
  } catch (err) {
    const code = err instanceof SafeToolError ? err.toolCode
      : err instanceof PluginError || isRejection(err) ? err.code : undefined;
    if (code === 'not-found' || code === 'forbidden') {
      res.status(404).json({ error: 'agent-not-found' });
      return null;
    }
    ctx.logger.warn('workspace_agent_resolution_failed', { agentId, err });
    res.status(503).json({ error: 'agent-unavailable' });
    return null;
  }
}

/**
 * TASK-1246 — the settings writes any member of a team agent may make (its
 * Instructions, its abilities, a connector tool's verdict) are, on a personal
 * agent, its owners' only. Anyone else is answered 403 `forbidden` here, and
 * `true` returned, BEFORE any write hook runs (or any store is read for one).
 *
 * `agents:resolve` used to admit a personal agent's owner and nobody else, so
 * these routes took "resolved" as "may write". It now also admits the people a
 * personal agent is shared with, and they may use it, never change it. The
 * caller passed `agents:resolve`, so the agent's existence is no secret from
 * them: a 403, not a 404.
 *
 * Fails closed: an explicit `team` is the one answer that lets a non-owner
 * write, so an agent that says neither `team` nor (`personal` and
 * `isOwner: true`) is refused, never assumed to be either.
 */
function refusedUnlessOwnerOrTeam(agent: ResolvedAgent, res: RouteResponse): boolean {
  if (agent.visibility === 'team' || ownsPersonalAgent(agent)) return false;
  res.status(403).json({ error: 'forbidden' });
  return true;
}

/** The instant a conversation was last touched, as a sortable epoch ms. */
function activityStamp(c: ConversationRow): number {
  const raw = c.lastActivityAt ?? c.createdAt;
  const t = Date.parse(raw);
  return Number.isNaN(t) ? 0 : t;
}

/** Newest first. */
function byRecencyDesc(a: ConversationRow, b: ConversationRow): number {
  return activityStamp(b) - activityStamp(a);
}

/**
 * `?conversationId=` as it actually arrives. `http-server` lowercases every
 * query key on the way in, so this is the only spelling a handler ever sees.
 */
export const CONVERSATION_ID_QUERY_KEY = 'conversationid';

/**
 * How much of an authored line this feed will carry.
 *
 * On a ROUTINE row the subject line is a LABEL — a routine's name, one
 * truncating row in the DOM — so it gets the same 60 the rest of the workspace
 * gives a label. The second line is a recorded error, which is a sentence and
 * legitimately longer, so it gets more room; it is still bounded, because
 * "however long the agent felt like" is not a size.
 *
 * A DECISION row's subject is not a label at all — it is the authored receipt,
 * a whole sentence — so it is carried at `DECISION_RECEIPT_MAX_CHARS` below,
 * the same cap the queue and the in-thread card already use for the same
 * strings. Chopping it at 60 would truncate mid-clause on the one row whose
 * whole job is to say what happened. The DOM truncates either way; this is
 * about what goes on the wire.
 */
export const TASK_ERROR_MAX_CHARS = 200;

/*
  The fence itself lives in `lib/fence-line.ts`. It used to be a private copy
  here, until TASK-352 needed the SAME fence in the browser: the live thread is
  built from SSE frames that never pass through this route, so a fence only
  this file applied would leave a live row and a reloaded row saying different
  things about the same tool call. A fence one of two paths applies is not a
  fence.
*/

/**
 * How much of a decision's authored prose reaches the browser.
 *
 * These are host-authored strings, but they are BUILT from tool names and
 * capability sentences that arrive from MCP servers and agent-authored skills.
 * That makes this the trust boundary, and it is fenced here rather than in a
 * renderer: fencing bounds what goes on the WIRE, so a second renderer — the
 * in-thread card, and later Slack — cannot forget to do it.
 *
 * The sizes follow what each string is. A summary is a queue row, a detail is a
 * paragraph, a label is a button, a receipt is a sentence, and a preview body
 * is a quoted artifact — the actual email — so it gets real room while still
 * being bounded, because "however long the model felt like" is not a size.
 */
export const DECISION_SUMMARY_MAX_CHARS = 120;
export const DECISION_DETAIL_MAX_CHARS = 400;
export const DECISION_LABEL_MAX_CHARS = 40;
export const DECISION_RECEIPT_MAX_CHARS = 200;
export const DECISION_PREVIEW_META_MAX_CHARS = 120;
export const DECISION_PREVIEW_BODY_MAX_CHARS = 2000;
/**
 * The held call itself, shown on an OPEN decision (TASK-699). The tool name is
 * a label; the input is agent-authored JSON, so it gets the preview body's room
 * but a LINE cap too — a 2000-line input must not push the buttons a screen
 * away from the question they answer.
 */
export const DECISION_REQUEST_TOOL_MAX_CHARS = 120;
export const DECISION_REQUEST_INPUT_MAX_CHARS = 2000;
export const DECISION_REQUEST_INPUT_MAX_LINES = 40;
/**
 * A proposed brief's own fields, shown on an OPEN decision above the request
 * block (TASK-906): a task create's, or the name, instructions and
 * going-well-when a routine edit sets. A person approves a task's brief on
 * this card, so it shows every valid brief WHOLE: approving a cut-off
 * beginning would store text no one saw. Each cap is sized from the contract
 * so a valid field never reaches it:
 *
 *   - The name is a routine name, at most `ROUTINE_NAME_MAX_CHARS` UTF-16
 *     units and so at most that many code points, and `fenceLine` never
 *     lengthens a line.
 *   - The instructions and going-well-when: a valid task's text holds no
 *     control or format character but TAB, LF and CR (the contract refuses the
 *     rest), so `fenceBlock` grows it only by turning a TAB into two spaces, at
 *     most two code points out per code point in. A definition or a patch is
 *     at most `ROUTINE_DEFINITION_MAX_BYTES` of UTF-8 and every code point
 *     costs at least a byte, so twice that is never reached; goodWhen's 1024
 *     fit inside.
 *   - Every line after the first costs a newline out of the character budget,
 *     so a line cap one past the character cap never binds first.
 *
 * `truncated` stays on the wire and the block keeps its note, for safety only:
 * just text the contract refuses in a task's brief could still be cut, such as
 * a repeat routine's edit full of controls, which `fenceBlock` spells out at
 * six characters each (an edit like that to a task fails when it is applied).
 * Past a screenful the block scrolls, so the buttons stay near the question.
 * The schedule is one sentence.
 */
export const DECISION_TASK_NAME_MAX_CHARS = ROUTINE_NAME_MAX_CHARS;
export const DECISION_TASK_TEXT_MAX_CHARS = 2 * ROUTINE_DEFINITION_MAX_BYTES;
export const DECISION_TASK_TEXT_MAX_LINES = DECISION_TASK_TEXT_MAX_CHARS + 1;
export const DECISION_TASK_CHECKS_IN_MAX_CHARS = 200;

/**
 * TASK-932 — how long the Today list waits for one agent's check-in labels
 * before it answers without them. A label never holds the queue (design H7 is
 * about the queue, not its labels), and the bus's own bound is two minutes.
 * Half the Tasks page's `TASKS_AGENT_READ_DEADLINE_MS`: there the read IS the page.
 */
export const DECISION_CHECKINS_LIST_DEADLINE_MS = 5_000;
/**
 * TASK-932 — the same wait for one row. Since TASK-933 only an open row asks
 * (`carriesCheckIn`): a single read of one, and an answer that leaves its row
 * open (the undo answer, or an approve the freshness guard turned stale).
 * Someone just clicked for those answers, so a slow label may cost them at most
 * a second. A resolved row asks nothing, so the approve and dismiss answers that
 * resolve a row, and the undo poll's once-a-second re-reads of a receipt, never
 * wait on routines.
 */
export const DECISION_CHECKIN_ROW_DEADLINE_MS = 1_000;
/** TASK-932 — a check-in as `routines:tasks-for-conversations` names it, before `toWireDecision` fences it. */
type CheckInSource = Pick<RoutineCheckInView, 'routineId' | 'name'>;
/** By agent id, then conversation id. */
type CheckInLabels = Map<string, Map<string, CheckInSource>>;
function checkInOf(labels: CheckInLabels, d: StoredDecision): CheckInSource | null {
  return labels.get(d.agentId)?.get(d.conversationId) ?? null;
}
/**
 * TASK-933 — only an OPEN, unattended row can carry its check-in label. One rule
 * for `checkInsFor` (don't ask) and `toWireDecision` (don't carry). A check-in's
 * conversation has origin `routine`, so its holds are unattended; and a receipt
 * needs no label, the same way `request` and `task` are null on receipts (the
 * queue keeps the label the row had).
 */
function carriesCheckIn(stored: Pick<StoredDecision, 'attendance' | 'status'>): boolean {
  return stored.attendance === 'unattended' && isOpenDecision(stored);
}

/**
 * What a control says when its authored label fences down to nothing.
 *
 * A prose field may legitimately come back null — a paragraph nobody wrote
 * renders as no paragraph. A BUTTON may not: an unlabelled button on a surface
 * whose entire job is "do you want this to happen" is a control a person
 * cannot read before they press it. So the button always says something, and
 * what it says is the plainest true thing we have.
 */
export const DECISION_FALLBACK_PRIMARY = 'Approve';
export const DECISION_FALLBACK_SECONDARY = 'Open the conversation';
export const DECISION_FALLBACK_GHOST = 'Dismiss';

/** Same rule for the row's own headline — see the activity feed's twin. */
export const DECISION_FALLBACK_SUMMARY = 'A decision with no readable summary';

/**
 * And for the two receipts. A resolved row whose line fenced to nothing would
 * be a receipt that says nothing at all, which reads as "we are not sure what
 * you did" — so each outcome keeps its own plain sentence. They stay separate
 * strings for the reason the plugin keeps them separate: deriving one from the
 * other by string surgery once shipped "sent your reply" for a reply that was
 * never sent.
 */
export const DECISION_FALLBACK_APPROVED = 'You approved this.';
export const DECISION_FALLBACK_DISMISSED = 'You turned this down. Nothing ran.';

// --- the rail ------------------------------------------------------------

/**
 * How much of a rail string reaches the browser.
 *
 * A capability clause is CI-linted to 60 already; a tool name and an MCP server
 * id are ours; a vendor's description is not bounded by anybody, so it gets a
 * paragraph's worth and no more. All four go through `fenceLine` regardless —
 * fencing bounds what goes on the WIRE, which is the only place a second
 * renderer cannot forget to do it.
 */
export const RAIL_LABEL_MAX_CHARS = 60;
export const RAIL_DESCRIPTION_MAX_CHARS = 400;

/** How far back "This week" looks. */
export const COUNTER_WINDOW_DAYS = 7;

/**
 * The host-side namespace every MCP tool's name carries — `mcp.<serverId>.<tool>`.
 *
 * A local twin of @ax/mcp-client's `MCP_NAMESPACE_PREFIX` and the parse in its
 * `filterByAgentScope`, mirrored rather than imported for the reason `fenceLine`
 * is: plugins talk through the hook bus, never through each other's modules
 * (invariant 2). The parse rule is copied exactly, INCLUDING its safe default —
 * a name in the `mcp.` namespace that does not parse is treated as an MCP tool
 * with no readable server, not as a native tool.
 */
const MCP_TOOL_PREFIX = 'mcp.';

/** `mcp.<serverId>.<tool>` split in two, or `null` for a native tool name. */
export function parseMcpToolName(
  name: string,
): { serverId: string; tool: string } | null {
  if (!name.startsWith(MCP_TOOL_PREFIX)) return null;
  const after = name.slice(MCP_TOOL_PREFIX.length);
  const dot = after.indexOf('.');
  if (dot <= 0) return null;
  const tool = after.slice(dot + 1);
  if (tool.length === 0) return null;
  return { serverId: after.slice(0, dot), tool };
}

/**
 * The agent's tool scope, as `@ax/mcp-client` reads it.
 *
 * BOTH lists empty is the WILDCARD sentinel — it means "no per-agent
 * restriction", which is what a bootstrapped personal agent gets. It does not
 * mean "no tools", and a rail that read it that way would tell a user their
 * agent can do nothing at the exact moment it can do everything.
 */
interface AgentToolScope {
  allowedTools: string[];
  mcpConfigIds: string[];
  unrestricted: boolean;
}

export function toolScopeOf(agent: ResolvedAgent): AgentToolScope {
  const allowedTools = Array.isArray(agent.allowedTools) ? agent.allowedTools : [];
  const mcpConfigIds = Array.isArray(agent.mcpConfigIds) ? agent.mcpConfigIds : [];
  return {
    allowedTools,
    mcpConfigIds,
    unrestricted: allowedTools.length === 0 && mcpConfigIds.length === 0,
  };
}

/** Would this agent see this catalog tool? Same rule as `filterByAgentScope`. */
export function inAgentScope(name: string, scope: AgentToolScope): boolean {
  if (scope.unrestricted) return true;
  if (name.startsWith(MCP_TOOL_PREFIX)) {
    const parsed = parseMcpToolName(name);
    // Unparseable inside the namespace: invisible to every agent, exactly as
    // the dispatcher decides it. Never fall back to the native allow-list.
    return parsed !== null && scope.mcpConfigIds.includes(parsed.serverId);
  }
  return scope.allowedTools.includes(name);
}

/**
 * Our authored verb phrase for each kind of thing a person can grant.
 *
 * Authored, closed, and NEVER derived from the granted value: the value is a
 * hostname or a package name that arrived from a skill manifest, and folding it
 * into a sentence would put somebody else's string in our voice. It is carried
 * beside the phrase as `label` and rendered as data.
 */
const GRANT_ACTION: Record<ApprovedCapKind, string> = {
  host: 'reach',
  slot: 'use the saved key called',
  npm: 'install the npm package',
  pypi: 'install the Python package',
  mcp: 'connect to the tool server',
};

/** The grant kinds `skills:approved-caps-list` can return. */
const APPROVED_CAP_KINDS: readonly ApprovedCapKind[] = [
  'host',
  'slot',
  'npm',
  'pypi',
  'mcp',
];

/**
 * The stored row → the row a browser sees.
 *
 * Two jobs, and nothing else. It DROPS the fields a renderer has no use for —
 * `call` above all, whose raw structure is model-authored; what survives of it
 * is `request`, a fenced text rendering on open rows only (TASK-699), and
 * `task`, a proposed brief's own fields fenced the same way (TASK-906) — and it
 * FENCES every string that survives. See `Decision` in `../lib/workspace-types.ts` for the full account
 * of what goes and why.
 *
 * The one derived field is `undoable`, and it is derived HERE so there is only
 * one copy of the rule. A client re-deriving it from `consumedAt` /
 * `replayedAt` / `replayClaimedAt` would be a second copy of the decision
 * machine built by accident, and those three fields would have to cross the
 * wire to make it possible.
 */
/**
 * The held call, as the approval card shows it (TASK-699) — or `null`.
 *
 * TOTAL: a call whose input will not serialise (a cycle, a BigInt — neither
 * reachable through the JSON-backed store, guarded anyway) still shows its
 * tool with no input rather than throwing the whole list route.
 *
 * Open rows only. A receipt does not ask anything, so it has no reader for the
 * input, and minimising what crosses the wire is the default (invariant 5).
 */
/**
 * The closed code `@ax/decisions` writes to `replayError` on an abandoned row
 * when the connector's service answered that the call did not work, so the
 * tool may have run (TASK-1046, review F3). A local twin of its `TOOL_ERROR_REPLAY_CODE`, never an import
 * (invariant 2), pinned by the same literal on both sides.
 */
const TOOL_ERROR_REPLAY_CODE = 'tool-error';

function wireRequest(stored: StoredDecision): DecisionRequest | null {
  if (!isOpenDecision(stored)) return null;
  const tool = fenceLine(stored.call?.name, DECISION_REQUEST_TOOL_MAX_CHARS);
  if (tool === null) return null;
  const input = stored.call?.input;
  // "No input" is decided on the SERIALIZED text, not on the value's shape
  // (TASK-790): `[]`, `{a: undefined}` and a bare function would otherwise draw
  // as an empty-looking `[]` / `{}` block (or nothing) instead of the "No
  // details" line. `null` serializes to "null" and is caught by the same rule.
  let json: string | undefined;
  try {
    json = JSON.stringify(input, null, 2);
  } catch {
    json = undefined;
  }
  if (json === undefined || json === '{}' || json === '[]' || json === 'null') json = undefined;
  const block = fenceBlock(json, DECISION_REQUEST_INPUT_MAX_CHARS, DECISION_REQUEST_INPUT_MAX_LINES);
  return { tool, input: block?.text ?? null, truncated: block?.truncated ?? false };
}

/**
 * Did the card show this held call WHOLE? (TASK-1046, review F2.)
 *
 * The approve route tells `@ax/decisions`, which makes a connector call on the
 * host only when the answer is yes: the host sends the recorded input
 * verbatim, and a person who read "This is only the beginning…" never saw the
 * rest of what would go out.
 *
 * Read off `wireRequest` itself, the function the card's request block is
 * drawn from, so the two cannot disagree about what was on screen. Yes means
 * the block exists, its input was not cut (`truncated`), and its tool line is
 * the call's name exactly (`fenceLine` caps a long one too). An input with
 * nothing in it is shown whole: the card says so in words. Everything else is
 * no, including a row with no request block at all, so an unreadable or
 * missing rendering fails closed (the call parks for the agent).
 */
function requestShownInFull(stored: StoredDecision): boolean {
  const request = wireRequest(stored);
  return request !== null && !request.truncated && request.tool === stored.call?.name;
}

/**
 * The brief the held call writes, in its own fields (TASK-906) — or `null`.
 *
 * The same model-authored `call.input` that `wireRequest` renders, read a
 * second way: through the contract's `routineBriefFields`. That is a task
 * create, or ANY routine edit that sets a name, instructions or a
 * going-well-when. The projection can't look the routine up to learn whether
 * it is a task (a lookup is a write; TASK-906 decisions row 10), and an edit
 * of an existing task's instructions changes its brief, so it shows whole
 * here and not only in the request block, which cuts it short. The summary
 * stays `routineTaskProposal`'s (in `@ax/decisions`), so a repeat routine's
 * edit still reads "Wants to edit a routine" over the neutral "What changes".
 * Every task proposal is also one of these, so the block shows at least what
 * the headline calls a task.
 *
 * The helper's parsed copy is still agent-authored, so every string leaves
 * through `fenceLine` or `fenceBlock` and nothing else of it crosses. A field
 * the call doesn't carry is null, so a change shows only what it changes.
 *
 * TOTAL, like `wireRequest`: the helper never throws and answers null for
 * anything it can't read, and so does `wireTask` when none of the four fields
 * the block draws survives. Open rows only, for the same reason as the request.
 *
 * TASK-948: `kind` names the kind of task a create starts, or the task kind a
 * change's own `kind` turns the routine into, as one of two words
 * (`toTaskKind`). A change that sets no kind, or sets `repeat`, names none:
 * the card can't look up what the routine already is.
 */
function wireTask(stored: StoredDecision): DecisionTask | null {
  if (!isOpenDecision(stored)) return null;
  const proposal = routineBriefFields({ name: stored.call?.name ?? '', input: stored.call?.input });
  if (proposal === null) return null;
  const fields = proposal.action === 'start' ? proposal.definition : proposal.patch;
  const kind =
    proposal.action === 'start'
      ? toTaskKind(proposal.definition.kind)
      : Object.hasOwn(proposal.patch, 'kind') && proposal.patch.kind !== 'repeat'
        ? toTaskKind(proposal.patch.kind)
        : null;
  const name = fenceLine(fields.name, DECISION_TASK_NAME_MAX_CHARS);
  const instructions = fenceBlock(fields.promptBody, DECISION_TASK_TEXT_MAX_CHARS, DECISION_TASK_TEXT_MAX_LINES);
  const goodWhen = fenceBlock(fields.goodWhen, DECISION_TASK_TEXT_MAX_CHARS, DECISION_TASK_TEXT_MAX_LINES);
  const checksIn =
    fields.schedule === undefined
      ? null
      : fenceLine(describeCheckIns(fields.schedule, fields.activeHours ?? null), DECISION_TASK_CHECKS_IN_MAX_CHARS);
  // A change whose drawn fields all fence to nothing (a patch of only a blank
  // `goodWhen` or blank instructions) would be a heading over no rows. No
  // block; the raw request block still shows the change. A kind change always
  // carries the name, instructions and goodWhen (the contract refuses one that
  // doesn't), so it lands here only when all three are blank.
  if (name === null && instructions === null && goodWhen === null && checksIn === null) return null;
  return { action: proposal.action, kind, name, instructions, goodWhen, checksIn };
}

/** Tools we took out, which a question asked before then may still name. Nothing can run them, so a yes changes nothing. */
const RETIRED_TOOLS: ReadonlySet<string> = new Set(['request_capability', 'search_catalog']);

export function toWireDecision(stored: StoredDecision, eligible = false, checkIn: CheckInSource | null = null): Decision {
  const freshnessLabel = fenceLine(stored.freshness?.label, DECISION_LABEL_MAX_CHARS);
  const previewBody = fenceLine(stored.preview?.body, DECISION_PREVIEW_BODY_MAX_CHARS);
  return {
    // Identifiers, not prose: they are keys the client hands back to us, they
    // are never rendered, and fencing them could collapse two distinct ids
    // onto one.
    id: stored.id,
    agentId: stored.agentId,
    conversationId: stored.conversationId,
    kind: stored.kind,
    attendance: stored.attendance,
    status: stored.status,
    irreversible: stored.irreversible,
    approvalScopes: eligible ? ['once', 'agent-routines'] : ['once'],
    approvalScope: stored.approvalScope ?? 'once',
    consentDeliveryState: stored.consentDeliveryState ?? 'none',
    consentGranted: stored.consentGranted ?? null,
    routineOutcome: stored.routineOutcome ?? null,
    routineOperation: ROUTINE_DECISION_OPERATIONS.find(name => name === stored.call?.name) ?? null,
    toolRetired: RETIRED_TOOLS.has(stored.call?.name ?? ''),
    // The tool isn't held any more, so every question that names it is an old one.
    oldSkillQuestion: stored.call?.name === 'skill_propose',
    // A predicate with no readable label is not a claim we can put in front of
    // anyone, so the whole predicate goes rather than half of it. `kind` and
    // `value` are opaque tokens the UI never parses or prints — see
    // `FreshnessPredicate`.
    //
    // This is ALSO the stale row's path since AW-7: the plugin strips `label`
    // when the guard trips, so `fenceLine` answers null and the whole predicate
    // drops here rather than in the renderer. The client type still declares
    // `label` nullable — it mirrors the ROW's optionality, so the two
    // `FreshnessPredicate` declarations stay one shape — and `DecisionRow`
    // handles the null anyway. The narrowing is this route's decision to make,
    // not something the type should pretend cannot happen.
    freshness:
      stored.freshness !== null && freshnessLabel !== null
        ? {
            kind: stored.freshness.kind,
            value: stored.freshness.value,
            label: freshnessLabel,
          }
        : null,
    summary:
      fenceLine(stored.summary, DECISION_SUMMARY_MAX_CHARS) ?? DECISION_FALLBACK_SUMMARY,
    // A paragraph is not a control. One that fences to nothing is simply not
    // there, and the renderer draws no paragraph.
    detail: fenceLine(stored.detail, DECISION_DETAIL_MAX_CHARS) ?? '',
    // The quoted artifact. No readable body means there is nothing to quote,
    // so the block goes. A readable body with an unreadable header keeps the
    // body — the header is orientation, the body is the thing being approved.
    preview:
      previewBody !== null
        ? {
            meta: fenceLine(stored.preview?.meta, DECISION_PREVIEW_META_MAX_CHARS) ?? '',
            body: previewBody,
          }
        : null,
    // Agent-authored, fenced, open rows only — see `wireRequest`.
    request: wireRequest(stored),
    // The same rules, for a proposed brief's own fields — see `wireTask`.
    task: wireTask(stored),
    // TASK-932. The task check-in it was held in, or null: a label, never an authorization. Only an
    // open, unattended row carries one (`carriesCheckIn`, TASK-933), so an answer for any other row
    // is dropped here. `routineId` is an opaque host id; the name is the task's, fenced.
    checkIn:
      carriesCheckIn(stored) && checkIn !== null
        ? { routineId: checkIn.routineId, taskName: fenceLine(checkIn.name, ROUTINE_NAME_MAX_CHARS) ?? 'Untitled task' }
        : null,
    primaryLabel:
      fenceLine(stored.primaryLabel, DECISION_LABEL_MAX_CHARS) ??
      DECISION_FALLBACK_PRIMARY,
    secondaryLabel:
      fenceLine(stored.secondaryLabel, DECISION_LABEL_MAX_CHARS) ??
      DECISION_FALLBACK_SECONDARY,
    ghostLabel:
      fenceLine(stored.ghostLabel, DECISION_LABEL_MAX_CHARS) ?? DECISION_FALLBACK_GHOST,
    approvedText:
      fenceLine(stored.approvedText, DECISION_RECEIPT_MAX_CHARS) ??
      DECISION_FALLBACK_APPROVED,
    dismissedText:
      fenceLine(stored.dismissedText, DECISION_RECEIPT_MAX_CHARS) ??
      DECISION_FALLBACK_DISMISSED,
    createdAt: stored.createdAt,
    expiresAt: stored.expiresAt,
    resolvedAt: stored.resolvedAt,
    staleReason: fenceLine(stored.staleReason, DECISION_DETAIL_MAX_CHARS),
    // The plugin's queues are the plugin's business (invariant 1); what a
    // reader needs to know is when the thing they approved will actually
    // happen. On the unattended path that is the host's deferred replay
    // (`replayDueAt`). On the attended path (TASK-574) it is when the warm
    // agent is TOLD — the plugin holds the continuation until the undo window
    // closes (`deliveryDueAt`). The two never overlap on one row; replay wins
    // if a producer ever sent both, since that is the call itself going out.
    pendingUntil: stored.replayDueAt ?? stored.deliveryDueAt ?? (stored.consentDeliveryState === 'pending' ? stored.routineReleaseAt ?? null : null),
    // The yes is final and the host still holds the call: due, or being made
    // right now. Derived from what is stored, never from `irreversible`, which
    // is the rule's word and not the only reason a call waits.
    outcomePending:
      stored.status === 'executed' &&
      stored.replayedAt === null &&
      (stored.replayDueAt !== null || stored.replayClaimedAt !== null),
    // The host sent the call and got no reliable answer (TASK-1046): the row is
    // `failed` AND abandoned. Derived here so the abandoned instant, which is
    // host bookkeeping, never crosses the wire. A definite failure is the same
    // status without it, and the card must not say "nothing was completed" about
    // a call that may have landed.
    outcomeUnknown: stored.status === 'failed' && (stored.replayAbandonedAt ?? null) !== null,
    // Review F3: of those, the one where the connector's service said the call
    // did not work (the tool may have run). `outcomeUnknown` stays true for it (it may have done part
    // of it, so never "nothing was completed"); this second flag is what keeps
    // the card from saying "interrupted". Derived, so the code stays home.
    toolReportedError:
      stored.status === 'failed' &&
      (stored.replayAbandonedAt ?? null) !== null &&
      stored.replayError === TOOL_ERROR_REPLAY_CODE,
    /*
      Can this still be taken back?

      Only while the call has NOT been made. `consumedAt` records the agent
      taking the standing authorisation up at the pre-call gate; `replayedAt`
      records the host performing the call itself; `replayClaimedAt` records
      the host STARTING to perform it — the flight between claim and replay
      during which the call is already going out. Any of the three means
      something went out, and undo does not un-send an email — so the
      affordance is not offered at all rather than offered and refused.

      `deliveredAt` (TASK-574) is the attended path's version of the same
      line: the deferred resolution has reached the warm agent, which may
      already be re-issuing its call, and `store.restore` refuses the row.
      Offering Undo there would be the TASK-280 lie. Absent on an older
      producer, which reads as not-yet-delivered, exactly as before.

      A button that cannot do what it names is the worst control this surface
      could ship: it teaches people that the safety net is there when it is
      not, which is exactly the belief that makes an approval queue dangerous.

      The TIME window is not part of this. That is `UNDO_WINDOW_MS` measured
      from `resolvedAt`, counted down by the client so the button disappears on
      a clock rather than on the next poll.
    */
    undoable:
      (stored.status === 'executed' ||
        stored.status === 'approved-pending-agent' ||
        stored.status === 'dismissed') &&
      stored.resolvedAt !== null &&
      stored.consumedAt === null &&
      stored.replayedAt === null &&
      stored.replayClaimedAt === null &&
      (stored.deliveredAt ?? null) === null &&
      (stored.consentDeliveryClaimedAt ?? null) === null &&
      stored.consentDeliveryState !== 'delivered',
  };
}

/**
 * How much of a filename this surface will carry as a LABEL. Longer than a
 * feed row's 60 because a path is legitimately `notes/2026/q3-summary.md` and
 * chopping it at 60 turns two distinct files into the same row.
 */
export const FILE_LABEL_MAX_CHARS = 120;

/**
 * How much of a past conversation's title this surface will carry.
 *
 * TASK-436 review finding. The labels leaving this file mostly go through
 * `fenceLine` — summaries, details, button labels, file names, activity lines
 * — and this one did not, although a conversation title is GENERATED (the
 * title plugin asks a model for it) and is therefore exactly the kind of
 * string the fence exists for. It rendered in the read-only banner, and that
 * card was about to give it a `title` attribute as well, which is one more
 * sink for a value that had never been bounded or stripped of bidi overrides.
 *
 * NOT THE LAST ONE, and the honest version of that sentence matters. A second
 * review pass found the learned-memory doc `name` was the same shape of thing
 * — a one-line label that crossed a boundary unfenced — and TASK-480 fenced
 * it. (That read, `memory:learned:read`, was removed in TASK-608.) The
 * owner-authored `displayName` on the rail is not fenced here, on purpose:
 * `@ax/agents` owns it, and since TASK-558 its store refuses the same
 * character class at the write (`DISPLAY_NAME_FORBIDDEN`) and fences rows
 * written before that on every read (`fenceStoredDisplayName`). So it arrives
 * here already clean, from the one place that stores it, rather than being
 * fixed in one of its several readers. The first draft of this comment
 * claimed every other label was fenced; a grep said otherwise at the time.
 *
 * 120 is `FILE_LABEL_MAX_CHARS` — a banner and a rail row are the same size
 * of thing — and the fallback below is unchanged, so a title that fences to
 * nothing still reads as "Untitled conversation" rather than as a blank. That
 * is a small improvement on its own: a title of nothing but invisibles used to
 * draw an empty banner.
 */
export const CONVERSATION_TITLE_MAX_CHARS = 120;

/**
 * How much of one file we will send.
 *
 * A bound on somebody else's output. An agent can write a gigabyte into one
 * file; that is no reason for this process to build a gigabyte JSON string.
 * When the bound bites, the response SAYS SO (`clipped: 'too-large'`) rather
 * than quietly serving less than it claims.
 */
export const FILE_BODY_MAX_BYTES = 128 * 1024;

/** How far in we look for a NUL before calling a file "not text". */
const BINARY_PROBE_BYTES = 8000;

/** What a row says when the agent's filename fences down to nothing legible. */
export const UNREADABLE_FILE_NAME = 'A file with no readable name';

/**
 * A file's text, with the characters that rewrite a surface removed.
 *
 * The sibling of `fenceLine`, and different from it on purpose. `fenceLine`
 * flattens all whitespace because it is producing a LABEL — one row, one line.
 * A body is a document: newlines and tabs are its structure, and collapsing
 * them would turn a markdown file into one long paragraph. So this strips the
 * same bidi / zero-width / control family MINUS tab, newline and carriage
 * return.
 *
 * They are removed rather than replaced with a space, because in a document
 * the separators that do real work are the ones we are keeping anyway.
 */
export function fenceBody(text: string): string {
  return stripSurfaceRewritersFromDocument(text);
}

/** Shared so a clipped read and a whole read decode identically. */
const FILE_DECODER = new TextDecoder('utf-8');

/**
 * Bytes → what the Files tab can honestly show.
 *
 * An agent's home holds whatever the agent put in it, which includes PNGs, PDFs
 * and sqlite files. Decoding one of those as UTF-8 produces a page of
 * replacement characters that LOOKS like a corrupted document — so we say
 * "this is not a text file" instead, and let the tab render that.
 */
export function decodeFileBody(bytes: Uint8Array): {
  body: string | null;
  clipped: FileBodyClipped;
} {
  const probe = bytes.subarray(0, Math.min(bytes.length, BINARY_PROBE_BYTES));
  if (probe.includes(0)) return { body: null, clipped: 'binary' };
  if (bytes.length > FILE_BODY_MAX_BYTES) {
    return {
      body: fenceBody(FILE_DECODER.decode(bytes.subarray(0, FILE_BODY_MAX_BYTES))),
      clipped: 'too-large',
    };
  }
  return { body: fenceBody(FILE_DECODER.decode(bytes)), clipped: null };
}

/**
 * The response adapter a DOWNLOAD needs, on top of the one every other route
 * on this surface uses.
 *
 * `RouteResponse` (routes-chat.ts) is deliberately tiny — status, json, text,
 * end — because that is all a JSON surface needs, and every test in this
 * package builds one by hand. Widening it would make every one of those fakes
 * a compile error for the benefit of one route. So the download route declares
 * the extra shape it uses (`header` and the streamed `bodyStream`, from
 * `server/user-file-download.ts`), and it is still the same duck-typed mirror
 * of `@ax/http-server`'s `HttpResponse` (invariant I2 — no cross-plugin
 * import).
 */
export interface DownloadRouteResponse extends RouteResponse, StreamingDownloadResponse {
  status(n: number): DownloadRouteResponse;
  header(name: string, value: string): DownloadRouteResponse;
}

/** A real download's refusal whose cut was not our own (TASK-1025). */
const REFUSAL_NOT_TORN = 'workspace_user_file_download_refusal_not_torn';

/**
 * The response a REAL download's handler answers on (TASK-1025): the file, or
 * a torn refusal.
 *
 * A real GET (no `?probe`) is the browser's own download, so whatever it is
 * refused with lands in that download, never in our page, and Safari saves a
 * whole refusal as the file. Every refusal is therefore sent torn
 * (`sendTornRefusal`: its status, then a body cut short), whoever makes it:
 * the ACL's 401, 404, 400 and 503 as much as the download's own. A probe gets
 * the raw response and keeps its words.
 *
 *   - `status` and `header` pass through; `status` also notes the code.
 *   - `json` is a refusal. It logs one info line,
 *     `workspace_user_file_download_refused {status, reason}` (`reason` is its
 *     `error` code, `'unknown'` when that is not a string), and goes out torn,
 *     on the RAW response. If the cut was not our own, a second line says so,
 *     by codes only: info for a client that left (`client-gone`) or stopped
 *     reading and was cut off (`client-stalled`), ordinary life as on a
 *     download; warn for anything else (a write failure, or a refusal that
 *     was somehow not torn).
 *   - `bodyStream` passes through: that is the file.
 *   - `text` and `end` throw: a real download answers with the file or a
 *     refusal, and nothing else.
 *   - A second `json` or `bodyStream` is refused, as the raw response would.
 *
 * `settled()` resolves once a torn refusal's connection is cut (at once when
 * there was none), so the handler can await it, and `http:response-sent`
 * reports the refusal as `incomplete`.
 */
function realDownloadResponse(
  res: DownloadRouteResponse,
  logger: Pick<AgentContext['logger'], 'info' | 'warn'>,
): { res: DownloadRouteResponse; settled(): Promise<void> } {
  let status = 200;
  let finished = false;
  let torn: Promise<void> = Promise.resolve();
  const finish = (): void => {
    if (finished) throw new Error('response already finished');
    finished = true;
  };
  const real: DownloadRouteResponse = {
    status(n) {
      res.status(n);
      status = n;
      return real;
    },
    header(name, value) {
      res.header(name, value);
      return real;
    },
    json(body) {
      finish();
      const error: unknown =
        typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;
      const reason = typeof error === 'string' ? error : 'unknown';
      const refused = status;
      logger.info('workspace_user_file_download_refused', { status: refused, reason });
      torn = sendTornRefusal(res, refused, body).then((odd) => {
        if (odd === null) return;
        const fields = { status: refused, reason, ...odd };
        if (odd.code === 'client-gone' || odd.code === 'client-stalled') {
          logger.info(REFUSAL_NOT_TORN, fields);
        } else {
          logger.warn(REFUSAL_NOT_TORN, fields);
        }
      });
    },
    async bodyStream(source, opts) {
      finish();
      await res.bodyStream(source, opts);
    },
    text() {
      throw new Error('a real download answers with the file or a refusal, never text');
    },
    end() {
      throw new Error('a real download answers with the file or a refusal, never an empty body');
    },
  };
  return { res: real, settled: () => torn };
}

/**
 * How many children of one directory a response will carry.
 *
 * Smaller than the reader's own cap on purpose: the reader bounds what this
 * PROCESS reads off an NFS mount, this bounds what one HTTP response carries.
 * Two different resources, two different numbers, and the response says when
 * this one bites.
 */
export const USER_FILES_ENTRIES_MAX = 500;

/** The last segment of a raw key — the label the viewer heads a file with. */
export function basenameOf(rawPath: string): string {
  const cut = rawPath.lastIndexOf('/');
  return cut === -1 ? rawPath : rawPath.slice(cut + 1);
}

/** One directory child → one row. The key raw and joined, the label fenced. */
export function toUserFileEntry(
  parentPath: string,
  entry: { name: string; kind: 'file' | 'dir' },
): UserFileEntry {
  return {
    path: parentPath === '' ? entry.name : `${parentPath}/${entry.name}`,
    name: fenceLine(entry.name, FILE_LABEL_MAX_CHARS) ?? UNREADABLE_FILE_NAME,
    kind: entry.kind,
  };
}

/**
 * How long the Tasks page waits for one agent's `routines:list` before it
 * names that agent as unavailable and answers with the rest (TASK-909). The
 * bus's own bound is two minutes, and one stalled agent would otherwise hold
 * the whole page that long. The late read keeps running; its answer is dropped.
 */
export const TASKS_AGENT_READ_DEADLINE_MS = 10_000;

/**
 * Is this task the caller's own? (TASK-909 decisions row 2)
 *
 * The host projects caller-relative ownership independently of reports and
 * current write permissions. No raw execution-owner identifier reaches the SPA.
 * The task page and list use the same rule, including never-reported tasks whose
 * owner can still view the agent but can no longer manage its work.
 */
function isOwnTask(view: Pick<RoutineView, 'ownedByCaller'>): boolean {
  return view.ownedByCaller === true;
}

function repeatTaskState(view: Pick<RoutineView, 'delivery' | 'lastRunAt' | 'lastStatus' | 'lastError' | 'lastWarning' | 'conversation' | 'webhook'>) {
  return {
    lastRunAt: view.lastRunAt,
    status: view.lastStatus,
    error: view.lastStatus === 'error' ? fenceLine(view.lastError, TASK_ERROR_MAX_CHARS) : null,
    warning: fenceLine(view.lastWarning, TASK_ERROR_MAX_CHARS),
    active: view.delivery?.active ?? null,
    waiting: view.delivery?.waiting ?? null,
    sharedThread: view.conversation === 'shared',
    appUpdates: view.webhook !== null,
  };
}

/**
 * One agent's `routines:list` views → the Tasks page's rows (TASK-909).
 *
 * Keeps the caller's own tasks (`isOwnTask`), where a task is any kind but
 * `repeat`, so design PR 3's `get-done` appears without a change here. Each
 * row is built field by field, never spread from the view, so nothing rides
 * along that no surface draws: the agent's notes never leave the server. The
 * ask crosses for every one of the owner's own tasks, whatever its status,
 * because Today draws a Needs you report's ask (TASK-933). `routines:list`
 * shows a report (and so its ask and its reading) only to the task's owner.
 *
 * The name, the update, the ask and the reading's label are agent-written and
 * fenced HERE, at the boundary, to one line. The update, the ask and the label
 * are capped at the report writer's own limits, because stored text isn't
 * re-checked against the writer's rules (TASK-913) and the view schema has no
 * cap. The reading (TASK-952) is the agent's, never a measure the host
 * computed or checked, and `toTaskReading` decides what of it crosses.
 * `agentName` is the roster's string as-is, the same one `/state` sends.
 * `noRecentUpdate` is host-written (a count, a closed reason, an instant, a
 * flag; `toTaskNoRecentUpdate`) and holds no agent-written text.
 *
 * TASK-948: the kind crosses as one of two words (`toTaskKind`: one this page
 * doesn't know reads as stay-on-top). A get-done task's steps cross as counts
 * only (`toTaskStepCounts`), never their text or ids: the list feeds Today and
 * the badge, and a step's words belong on its task's own page.
 *
 * TASK-951: a get-done task's finish date crosses as the date and the days
 * left to it at `now`, counted in the task's own time zone, else the one its
 * date was set from (`toTaskFinishBy`, TASK-955), as its page counts them.
 *
 * TASK-950: when a person marked the task done crosses as a time
 * (`toTaskDoneAt`), host-written; who marked it never crosses. A report's
 * claim that the task is finished (`doneClaimed`) is the agent's word, one
 * flag: only a literal `true` crosses as a claim.
 *
 * TASK-956: `canMarkDone` is the services' `permissions.edit` for the caller on
 * this agent, as the task page reads it: whether the owner may mark the task
 * done. A task is listed for its report even after the owner stops managing the
 * agent's tasks (`isOwnTask`), and that row can't be marked done. Only a literal
 * `true` crosses, so a view the schema didn't parse (TASK-913) reads false, never
 * a thrown request. One boolean; nothing of the permissions object rides along.
 */
function toTaskRows(
  agent: { id: string; displayName: string },
  views: readonly TaskListView[],
  now: Date,
): TaskRow[] {
  return views
    .filter((view) => view.origin === 'authored' && isOwnTask(view))
    .map((view) => ({
      agentId: agent.id,
      agentName: agent.displayName,
      routineId: view.routineId,
      name: fenceLine(view.name, ROUTINE_NAME_MAX_CHARS) ?? 'Untitled task',
      enabled: view.enabled,
      kind: toWorkspaceTaskKind(view.kind),
      ...(view.kind === 'repeat' ? { repeat: repeatTaskState(view) } : {}),
      steps: toTaskStepCounts(view),
      finishBy: toTaskFinishBy(view, now),
      task:
        view.kind === 'repeat' || view.task === null
          ? null
          : {
              status: view.task.status,
              update: fenceLine(view.task.update, ROUTINE_REPORT_UPDATE_MAX_CHARS),
              ask: fenceLine(view.task.ask, ROUTINE_REPORT_ASK_MAX_CHARS),
              reading: toTaskReading(view.task.reading),
              doneClaimed: view.task.doneClaimed === true,
              reportedAt: view.task.reportedAt,
            },
      noRecentUpdate: toTaskNoRecentUpdate(view),
      doneAt: toTaskDoneAt(view),
      canMarkDone: view.kind !== 'repeat' && view.permissions.edit === true,
    }));
}

/**
 * When a person marked a task done → the wire's (TASK-950): `done.at`, an
 * instant the host wrote, or null while the task isn't Done. Only a get-done
 * task is ever Done, so any other kind reads null whatever its view says (as
 * `readSteps` reads its steps), and the rows, the page and the reopen route
 * agree. Lenient about a view the schema didn't parse (TASK-913), as
 * `toTaskNoRecentUpdate` is: a `done` that is missing, not an object, or
 * without a string `at` reads as not Done, never a thrown request. Only the
 * time is read: who marked it (always the task's owner) isn't on the view, and
 * nothing else of it crosses.
 */
function toTaskDoneAt(view: Pick<RoutineView, 'kind' | 'done'>): string | null {
  if (view.kind !== 'get-done') return null;
  const done: unknown = view.done;
  if (done === null || typeof done !== 'object') return null;
  const { at } = done as Record<string, unknown>;
  return typeof at === 'string' ? at : null;
}

/**
 * A view's missed check-ins → the wire's (TASK-930). Built field by field, and
 * lenient about a view the schema didn't parse (TASK-913): a missed-check-in
 * object that is missing, not an object, or without a whole count (1 or more)
 * and a time reads as no miss at all, never a thrown request or a nonsense
 * count. The reason is a host-minted code; a reason this page doesn't know (a
 * newer routines plugin) reads `'failed'`, which is true of any check-in that
 * didn't finish. Only a literal `true` means the host paused the task.
 */
function toTaskNoRecentUpdate(view: Pick<RoutineView, 'noRecentUpdate'>): TaskNoRecentUpdate | null {
  const miss: unknown = view.noRecentUpdate;
  if (miss === null || typeof miss !== 'object') return null;
  const { inARow, reason, at, autoPaused } = miss as Record<string, unknown>;
  if (typeof inARow !== 'number' || !Number.isInteger(inARow) || inARow < 1) return null;
  if (typeof at !== 'string') return null;
  return {
    inARow,
    reason: CHECK_IN_MISSES.find((code) => code === reason) ?? 'failed',
    at,
    autoPaused: autoPaused === true,
  };
}

/**
 * A view's reading → the wire's (TASK-952). Built field by field, and lenient
 * about a view the schema didn't parse (TASK-913), as `toTaskNoRecentUpdate`
 * is. The value crosses only as a finite number within
 * ±ROUTINE_READING_MAX_ABS: the view schema checks only that it is a number,
 * which an infinity is. The label crosses only fenced to
 * one line of at most ROUTINE_READING_LABEL_MAX_CHARS code points. A reading
 * missing either, or whose label has nothing legible left, crosses as none:
 * the label is what tells a person what was counted. Agent-written, so the
 * page draws it as plain text, as the agent's reading.
 */
function toTaskReading(reading: unknown): TaskReading | null {
  if (reading === null || typeof reading !== 'object') return null;
  const { value, label } = reading as Record<string, unknown>;
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > ROUTINE_READING_MAX_ABS) return null;
  const fenced = fenceLine(typeof label === 'string' ? label : null, ROUTINE_READING_LABEL_MAX_CHARS);
  return fenced === null ? null : { label: fenced, value };
}

/** A step as `readStepList` keeps it: every field there, and `addedBy` any string. */
interface ReadStep {
  id: string;
  text: string;
  done: boolean;
  addedBy: string;
}

/**
 * A view's checklist (TASK-948): none unless the task is `get-done`, then its
 * steps as `readStepList` reads them. The Tasks row's counts and the task
 * page's steps both read through here, so the two always agree.
 */
function readSteps(view: Pick<RoutineView, 'kind' | 'steps'>): ReadStep[] {
  return view.kind === 'get-done' ? readStepList(view.steps) : [];
}

/**
 * A list of steps, read leniently: none unless it is a list. Lenient about a
 * view or an answer the schema didn't parse (TASK-913), as
 * `toTaskNoRecentUpdate` is: an entry without a non-empty string id, a string
 * text, a boolean `done` and a string author is left out, never a thrown
 * request. A view's steps (`readSteps`) and a step change's answer (TASK-949)
 * both read through here, so a change draws its steps exactly as the page's
 * own read does.
 */
function readStepList(steps: unknown): ReadStep[] {
  if (!Array.isArray(steps)) return [];
  return steps.flatMap((entry: unknown): ReadStep[] => {
    if (entry === null || typeof entry !== 'object') return [];
    const { id, text, done, addedBy } = entry as Record<string, unknown>;
    if (typeof id !== 'string' || id.length === 0) return [];
    if (typeof text !== 'string' || typeof done !== 'boolean' || typeof addedBy !== 'string') return [];
    return [{ id, text, done, addedBy }];
  });
}

/**
 * A view's steps → the Tasks row's counts (TASK-948): null unless the task is
 * `get-done`, and nothing of any step but whether it is done.
 */
function toTaskStepCounts(view: Pick<RoutineView, 'kind' | 'steps'>): TaskStepCounts | null {
  if (view.kind !== 'get-done') return null;
  const steps = readSteps(view);
  return { done: steps.filter((step) => step.done).length, total: steps.length };
}

/**
 * A view's finish date → the wire's (TASK-951): none unless the task is
 * `get-done` and its date is one the contract's rule accepts, else the date
 * and the whole days left to it at `now`, counted in the zone saved with its
 * date, then the task's cron/active-hours zone, then UTC (`taskTimeZone`, TASK-961), never the
 * reader's or the host's, so the Tasks row, the page and the check-in's brief
 * agree. The zone itself never crosses.
 *
 * Lenient about a view the schema didn't parse (TASK-913), as
 * `toTaskNoRecentUpdate` is, and never a thrown request: a date the rule
 * refuses reads as none, a day no calendar has included, which would draw as
 * another day or make `Intl` throw. So does a task's own time zone this
 * runtime doesn't know when it is the selected fallback (a parsed view's zone
 * was checked on this runtime). An unusable saved personal zone is omitted;
 * the task's own zone, then UTC, supplies the calendar instead.
 */
function toTaskFinishBy(
  view: Pick<RoutineView, 'kind' | 'finishBy' | 'finishByTimeZone' | 'schedule' | 'activeHours'>,
  now: Date,
): TaskFinishBy | null {
  const date: unknown = view.finishBy;
  if (view.kind !== 'get-done' || typeof date !== 'string') return null;
  if (!RoutineFinishBySchema.safeParse(date).success) return null;
  const setFrom = RoutineTimezoneSchema.safeParse(view.finishByTimeZone);
  const tz = taskTimeZone({
    schedule: view.schedule,
    activeHours: view.activeHours,
    finishByTimeZone: setFrom.success ? setFrom.data : null,
  });
  if (!RoutineTimezoneSchema.safeParse(tz).success) return null;
  const daysLeft = calendarDaysUntil(date, now, tz);
  // A NaN would cross as null and make the client reject the whole Tasks list.
  if (!Number.isInteger(daysLeft)) return null;
  return { date, daysLeft };
}

/**
 * One step → the task page's (TASK-948), field by field. The text is agent- or
 * person-written, and stored text isn't re-checked against the writer's rules
 * (TASK-913), so it is fenced HERE to one line (`TASK_STEP_TEXT_MAX_CHARS`).
 * The id crosses as-is: an opaque host id, never drawn, which the page's step
 * changes name (TASK-949). `byAgent` comes from the host-set author, and
 * anything but a person reads as the agent's: the label is how a person spots
 * text that isn't theirs, so it fails toward "the agent wrote this". The task
 * page's read and a step change's answer (TASK-949) both build each step
 * here.
 */
function toTaskStep(step: ReadStep): TaskStep {
  return {
    id: step.id,
    text: fenceLine(step.text, TASK_STEP_TEXT_MAX_CHARS),
    done: step.done,
    byAgent: step.addedBy !== 'person',
  };
}

/** How many check-ins a task page's Updates thread shows, newest first (TASK-910). */
const TASK_UPDATES_LIMIT = 50;

/**
 * How much of a task's agent notes its page carries (TASK-910 decisions row
 * 10). Visible notes are the design's §7 mitigation for an instruction
 * injected through something the agent read, so the page always shows
 * everything the next check-in will: its message reads the notes' first
 * `ROUTINE_AGENT_NOTES_MAX_CHARS` UTF-16 units. `fenceBlock` writes at most
 * six code points for one of those (a hidden character spelled out as
 * `\uXXXX`), so six times that is never reached, and every line after the
 * first costs one of them as a newline, so one line past their count never
 * binds first. Stored notes aren't re-capped (TASK-913): a longer row shows
 * more than the check-in reads, never less.
 */
const TASK_NOTES_MAX_CHARS = 6 * ROUTINE_AGENT_NOTES_MAX_CHARS;
const TASK_NOTES_MAX_LINES = ROUTINE_AGENT_NOTES_MAX_CHARS + 1;

/**
 * How much of one step a task's page carries (TASK-948 decisions row 18), by
 * the notes' rule above: the page never shows less than the next check-in
 * reads. A check-in's message reads a step's first
 * `ROUTINE_STEP_TEXT_MAX_CHARS` UTF-16 units, at most that many code points;
 * `fenceLine` counts code points and spends one on "…" when it cuts, so one
 * more than the writer's cap keeps every one of them. A stored step longer
 * than the writer allows shows more than the check-in reads, never less.
 */
const TASK_STEP_TEXT_MAX_CHARS = ROUTINE_STEP_TEXT_MAX_CHARS + 1;

/** How many of a task's replies its page shows, newest first (TASK-931). */
const TASK_REPLIES_LIMIT = 50;

/**
 * How much of one reply a task's page carries (TASK-931 decisions row 13):
 * the notes' rule, above, for the same reason. A check-in's message reads a
 * reply's first `ROUTINE_REPLY_MAX_CHARS` UTF-16 units, and with these caps
 * the page never shows less of it: a hidden character spelled out costs six
 * code points, and every line after the first costs one of them.
 */
const TASK_REPLY_MAX_CHARS = 6 * ROUTINE_REPLY_MAX_CHARS;
const TASK_REPLY_MAX_LINES = ROUTINE_REPLY_MAX_CHARS + 1;

/**
 * Is this a routines service saying "not yours" or "not there", or a real
 * failure? (TASK-910 decisions row 11)
 *
 * A refusal is the task page's 404, the same one an id nobody has gets, so a
 * stranger can't learn that a task exists. `validation` is an id from the URL
 * that can't name a routine at all. Anything else (an outage, a timeout) fails
 * the request, because "we don't know" must never render as "there is no
 * such task" (design H7). `SafeToolError` is checked first: it is a
 * `PluginError` too, with code `invalid-payload`, and only its `toolCode`
 * says which refusal it is.
 */
function isTaskRefusal(err: unknown): boolean {
  if (err instanceof SafeToolError) {
    return (
      err.toolCode === 'not-found' ||
      err.toolCode === 'forbidden' ||
      err.toolCode === 'validation'
    );
  }
  return err instanceof PluginError && (err.code === 'not-found' || err.code === 'forbidden');
}

/** A task's two ids from the URL, trimmed; or a 400 written, and null. */
function taskKeyOr400(req: RouteRequest, res: RouteResponse): TaskKeyInput | null {
  const agentId = (req.params.agentId ?? '').trim();
  const routineId = (req.params.routineId ?? '').trim();
  if (agentId.length === 0 || routineId.length === 0) {
    res.status(400).json({ error: 'missing-task-id' });
    return null;
  }
  return { agentId, routineId };
}

/**
 * A reply's body (TASK-931): `text` a string and `requestId` a non-empty one,
 * or null. Only its shape is checked here. What the text may hold is the
 * contract's reply rule, which `routines:reply` applies before it writes
 * anything; anything else in the body is left behind.
 */
function readTaskReplyBody(parsed: unknown): { text: string; requestId: string } | null {
  if (typeof parsed !== 'object' || parsed === null) return null;
  const { text, requestId } = parsed as Record<string, unknown>;
  if (typeof text !== 'string') return null;
  if (typeof requestId !== 'string' || requestId.length === 0) return null;
  return { text, requestId };
}

/**
 * A step change's body (TASK-949): an object holding a non-empty string
 * `requestId` and a list `ops`, or null. Only its shape is checked here. What
 * each change may be, and what its text may hold, is the contract's
 * (`RoutineSetStepsInputSchema`), which `routines:set-steps` applies before it
 * writes anything; anything else in the body is left behind.
 */
function readTaskStepsBody(parsed: unknown): { requestId: string; ops: unknown[] } | null {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const { requestId, ops } = parsed as Record<string, unknown>;
  if (typeof requestId !== 'string' || requestId.length === 0) return null;
  if (!Array.isArray(ops)) return null;
  return { requestId, ops };
}

/**
 * A finish date's body (TASK-951): an object with its own `finishBy`, a
 * string or null (to remove the date), or null. Only its shape is checked
 * here. Whether the string is a date a task can have is the contract's rule,
 * which `routines:set-finish-by` applies before it writes anything; anything
 * else in the body is left behind.
 *
 * TASK-955: it may also hold its own `timeZone`, the zone the person's browser
 * reported with the date. Absent or null reads as none, and anything else that
 * isn't text makes the whole body unreadable. Whether the text is a zone this
 * host can count in is checked by the handler, with the contract's zone rule.
 */
function readTaskFinishByBody(
  parsed: unknown,
): { finishBy: string | null; timeZone: string | null } | null {
  if (typeof parsed !== 'object' || parsed === null || !Object.hasOwn(parsed, 'finishBy')) return null;
  const { finishBy } = parsed as Record<string, unknown>;
  if (finishBy !== null && typeof finishBy !== 'string') return null;
  const timeZone: unknown = Object.hasOwn(parsed, 'timeZone')
    ? (parsed as Record<string, unknown>).timeZone
    : null;
  if (timeZone !== null && typeof timeZone !== 'string') return null;
  return { finishBy, timeZone };
}

/**
 * Mark done's body (TASK-950): a non-empty string `requestId`, or null. Only
 * its shape is checked here; `routines:complete` checks the id itself, and
 * anything else in the body is left behind.
 */
function readTaskCompleteBody(parsed: unknown): { requestId: string } | null {
  if (typeof parsed !== 'object' || parsed === null) return null;
  const { requestId } = parsed as Record<string, unknown>;
  if (typeof requestId !== 'string' || requestId.length === 0) return null;
  return { requestId };
}

/**
 * A copy's body (TASK-953): an object holding a non-empty string `requestId`,
 * or null. Only its shape is checked here. What a request id may be is the
 * contract's (`RoutineDuplicateInputSchema`), which `routines:duplicate`
 * applies before it writes anything; anything else in the body is left
 * behind, so nothing about the copy (its name, its owner, its steps) can be
 * asked for.
 */
function readTaskDuplicateBody(parsed: unknown): { requestId: string } | null {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const { requestId } = parsed as Record<string, unknown>;
  if (typeof requestId !== 'string' || requestId.length === 0) return null;
  return { requestId };
}

/**
 * One task's `routines:get` view and its check-ins → its own page (TASK-910).
 *
 * Built field by field, never spread from the view, so nothing rides along
 * that the page doesn't draw (TASK-909 decisions row 5's rule): no
 * `manageSecret`, and of each check-in no `triggerSource`, `ask`,
 * `renderedPrompt` or `warning` (TASK-910 decisions row 10); its
 * `conversationId` crosses for See what it did (TASK-911), and its report's
 * reading (TASK-952).
 *
 * Everything the agent wrote is fenced HERE, at the boundary: the update, the
 * ask and each reading's label (TASK-952, `toTaskReading`, which also lets a
 * reading's value cross only as a finite number) to one line at the report
 * writer's own caps, because stored text isn't re-checked against the
 * writer's rules (TASK-913) and the view schema has no cap; the notes as a
 * block that keeps their lines and spells hidden characters out rather than
 * dropping them (`TASK_NOTES_MAX_CHARS`); a failed check-in's recorded reason
 * to one line, and no reason at all for a check-in that finished. The brief
 * is the person's own text, fenced with the approval card's caps (TASK-906):
 * the view schema refuses an invalid brief, and a valid one never reaches
 * them, so it shows whole. The schedule phrase carries the trigger's own time
 * zone, so it is fenced too. `agentName` is the roster's string as-is, the
 * same one `/state` sends. `noRecentUpdate` is host-written
 * (`toTaskNoRecentUpdate`) and holds no agent-written text.
 *
 * The person's replies (TASK-931) are their own text, but stored text isn't
 * re-checked against the rule it was written under (TASK-913), so each is
 * fenced as a block like the notes (`TASK_REPLY_MAX_CHARS`). A reply carries
 * no author: only `byYou`, said against the caller, and never its id.
 *
 * TASK-948: the kind crosses as one of two words (`toTaskKind`). A get-done
 * task's steps are agent- or person-written, fenced here to one line each
 * (`toTaskStep`), in their stored order, with `byAgent` from the host-set
 * author; any other kind has none.
 *
 * TASK-951: a get-done task's finish date crosses as the date and the days
 * left to it at `now`, in the task's own time zone, else the one its date was
 * set from (`toTaskFinishBy`, TASK-955), as its Tasks row counts them. The
 * person set it, and it holds no text.
 *
 * TASK-950: when a person marked the task done crosses as a time
 * (`toTaskDoneAt`), host-written; who marked it never crosses. The report's
 * claim that the task is finished (`doneClaimed`) is the agent's word, one
 * flag: only a literal `true` crosses as a claim, as on the Tasks row.
 */
function toTaskDetail(
  agent: { displayName: string },
  view: TaskDetailView,
  fires: readonly TaskFireView[],
  replies: readonly TaskReplyView[],
  userId: string,
  now: Date,
): TaskDetail {
  return {
    agentName: agent.displayName,
    name: fenceLine(view.name, ROUTINE_NAME_MAX_CHARS) ?? 'Untitled task',
    kind: toWorkspaceTaskKind(view.kind),
    ...(view.kind === 'repeat' ? { repeat: repeatTaskState(view) } : {}),
    enabled: view.enabled,
    revision: view.revision,
    permissions: {
      fire: view.permissions.fire,
      stop: view.permissions.stop,
      edit: view.permissions.edit,
    },
    schedule: fenceLine(
      [checkInSchedule(view.schedule, view.activeHours), view.webhook !== null ? 'when an app sends an update' : null].filter(Boolean).join('; also ') || null,
      DECISION_TASK_CHECKS_IN_MAX_CHARS,
    ),
    nextCheckAt: view.nextRunAt,
    ...(view.webhook !== null ? { appUpdates: { respondWithin: view.kind === 'repeat' ? null : view.webhook.respondWithin ?? '5m' } } : {}),
    brief: {
      promptBody:
        fenceBlock(view.promptBody, DECISION_TASK_TEXT_MAX_CHARS, DECISION_TASK_TEXT_MAX_LINES)
          ?.text ?? null,
      goodWhen:
        fenceBlock(view.goodWhen, DECISION_TASK_TEXT_MAX_CHARS, DECISION_TASK_TEXT_MAX_LINES)
          ?.text ?? null,
    },
    task:
      view.kind === 'repeat' || view.task === null
        ? null
        : {
            status: view.task.status,
            update: fenceLine(view.task.update, ROUTINE_REPORT_UPDATE_MAX_CHARS),
            ask: fenceLine(view.task.ask, ROUTINE_REPORT_ASK_MAX_CHARS),
            agentNotes:
              fenceBlock(view.task.agentNotes, TASK_NOTES_MAX_CHARS, TASK_NOTES_MAX_LINES)
                ?.text ?? null,
            reading: toTaskReading(view.task.reading),
            doneClaimed: view.task.doneClaimed === true,
            reportedAt: view.task.reportedAt,
          },
    steps: readSteps(view).map(toTaskStep),
    finishBy: toTaskFinishBy(view, now),
    noRecentUpdate: toTaskNoRecentUpdate(view),
    doneAt: toTaskDoneAt(view),
    updates: fires.map(toTaskUpdate),
    replies: replies.map((reply) => toTaskReply(reply, userId)),
  };
}

/**
 * One reply → one entry in a task's Updates thread (TASK-931). Field by
 * field: who wrote it becomes `byYou`, and its id stays here. routines reads
 * only the replies the task's current owner wrote, so `byYou` is true in
 * practice; it is still compared, never assumed.
 */
function toTaskReply(reply: TaskReplyView, userId: string): TaskReply {
  return {
    sentAt: reply.sentAt,
    text: fenceBlock(reply.text, TASK_REPLY_MAX_CHARS, TASK_REPLY_MAX_LINES)?.text ?? null,
    byYou: reply.authorUserId === userId,
  };
}

/**
 * One check-in → one entry in a task's Updates thread (TASK-910). Its report's
 * update is fenced as the task's is, and its reading crosses as
 * `toTaskReading` decides (TASK-952).
 */
function toTaskUpdate(fire: TaskFireView): TaskUpdate {
  return {
    firedAt: fire.firedAt,
    status: fire.status,
    error: fire.status === 'error' ? fenceLine(fire.error, TASK_ERROR_MAX_CHARS) : null,
    report:
      fire.report === null
        ? null
        : {
            status: fire.report.status,
            update: fenceLine(fire.report.update, ROUTINE_REPORT_UPDATE_MAX_CHARS),
            reading: toTaskReading(fire.report.reading),
          },
    // An opaque id the host minted, never text an agent wrote (TASK-911).
    conversationId: fire.conversationId,
  };
}

/**
 * One check-in → its own read-only page (TASK-911): the task's name, the
 * check-in, what started it, and its transcript.
 *
 * Built field by field, never spread. `checkIn` is `toTaskUpdate`'s, so its
 * fencing can't differ from the Updates entry that linked here.
 * `triggerSource` crosses here and nowhere else, because no Updates entry
 * draws it (TASK-911 decisions row 11). The name is fenced as the task page
 * fences it, and `agentName` is the roster's string as-is. `thread` arrives
 * already projected by `buildThread`, the agent view's builder.
 */
function toTaskCheckin(
  agent: { displayName: string },
  view: TaskDetailView,
  fire: TaskFireView,
  thread: ThreadMessage[],
  status: WorkspaceReadStatus,
): TaskCheckin {
  return {
    taskName: fenceLine(view.name, ROUTINE_NAME_MAX_CHARS) ?? 'Untitled task',
    agentName: agent.displayName,
    checkIn: toTaskUpdate(fire),
    ...(view.kind === 'repeat' ? { kind: 'repeat' as const, sharedThread: view.conversation === 'shared' } : {}),
    triggerSource: fire.triggerSource,
    thread,
    decisions: { status },
  };
}

/**
 * Is this a "the row isn't yours / isn't there" answer, or a real failure?
 *
 * Only the first kind may be degraded into an empty thread or a 404. A generic
 * throw means we don't know what happened, and "we don't know" must never
 * render as "there is nothing here" (design H7).
 */
function isBenignConversationRead(err: unknown): boolean {
  if (!(err instanceof PluginError)) return false;
  return err.code === 'not-found' || err.code === 'forbidden';
}

/**
 * The renderable text of a turn: its `text` blocks and nothing else.
 *
 * THIS FILTER IS LOAD-BEARING, not a formatting choice. The workspace calls
 * `conversations:get` UNFILTERED — chat gates reasoning behind
 * `?includeThinking=true` and this surface has no such gate — so keeping
 * `type === 'text'` and only that is the ONE thing keeping the model's
 * scratchpad off the workspace wire (invariant J4). Loosening it breaches J4
 * silently, with nothing failing.
 *
 * Tool blocks are not text either, and they do not become text here. TASK-352
 * renders them as their own thing — a step panel, built by `turnToolCalls` +
 * `shapeSteps` below and carried in separate fields — which is additive to
 * this filter rather than a relaxation of it.
 */
function renderableText(blocks: TurnBlock[]): string {
  return textAsSent(blocks).trim();
}

/** The same, to the last space: `shownText` reads the empty line a message can start with. */
function textAsSent(blocks: TurnBlock[]): string {
  const parts: string[] = [];
  for (const b of blocks) {
    if (b.type === 'text' && typeof b.text === 'string' && b.text.length > 0) {
      parts.push(b.text);
    }
  }
  return parts.join('\n\n');
}

/**
 * How each tool call ended, keyed by the call it answers.
 *
 * Built across ALL turns before any of them is shaped, because a `tool_result`
 * lives in a tool-role turn of its own — the turn AFTER the assistant turn
 * that called it. Pairing them one turn at a time would find nothing.
 */
function toolOutcomes(
  turns: TurnRow[],
): Map<string, { isError: boolean; held: boolean }> {
  const out = new Map<string, { isError: boolean; held: boolean }>();
  for (const turn of turns) {
    for (const block of turn.contentBlocks ?? []) {
      if (block.type !== 'tool_result') continue;
      if (typeof block.tool_use_id !== 'string') continue;
      out.set(block.tool_use_id, {
        isError: block.is_error === true,
        held: block.held === true,
      });
    }
  }
  return out;
}

/**
 * One turn's `tool_use` blocks, paired with their outcomes.
 *
 * A call with NO result row is `running`, not `done`: the transcript records
 * what happened, and "we called it and nothing came back" is a different fact
 * from "it finished". That is the same reading `lib/tool-step-status.ts` gives
 * chat, and the ordering below is its ordering — held above failed, because a
 * call waiting on a person has not failed, and the runners publish held
 * results with `is_error` omitted.
 */
/**
 * Call id → the host's one-line summary of what the agent set out to do with
 * it (`step-summary` display events, written by `@ax/step-summaries`). The
 * event's fold key is the call id; the text is model output, fenced here and
 * again by `shapeSteps`, and drawn as plain text.
 */
function stepIntents(events: readonly DisplayEventRow[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const ev of events) {
    if (ev.kind !== 'step-summary') continue;
    const text = typeof ev.payload.text === 'string' ? fenceLine(ev.payload.text, STEP_INTENT_MAX_CHARS) : null;
    if (ev.key.length > 0 && text !== null && text.length > 0) out.set(ev.key, text);
  }
  return out;
}

function turnToolCalls(
  blocks: TurnBlock[],
  outcomes: ReadonlyMap<string, { isError: boolean; held: boolean }>,
  live: LiveHolds | null,
  intents: ReadonlyMap<string, string> = new Map(),
): WorkspaceToolCall[] {
  const calls: WorkspaceToolCall[] = [];
  for (const block of blocks) {
    if (block.type !== 'tool_use') continue;
    if (typeof block.id !== 'string' || typeof block.name !== 'string') continue;
    const outcome = outcomes.get(block.id);
    const status: WorkspaceStepStatus =
      outcome === undefined
        ? 'running'
        : outcome.held
          ? 'waiting'
          : outcome.isError
            ? 'failed'
            : 'done';
    calls.push({
      id: block.id,
      name: block.name,
      phrase: block.activityPhrase,
      detail: stepDetail(block.input),
      skill: stepSkill(block.name, block.input),
      intent: intents.get(block.id),
      status,
    });
  }
  // `held` is what was true at turn end; whether the question is STILL open
  // is the decision store's to say (TASK-517). See `settleHolds`.
  return settleHolds(calls, live);
}

/**
 * Turns → thread messages. Turns with nothing to show are dropped, not blanked.
 *
 * "Nothing to show" now means no text AND no tool calls (TASK-352). An
 * assistant turn that only ran tools used to vanish here, which is how a turn
 * that did six things could render as if the agent had said nothing at all.
 */
/**
 * The files a turn carried, as the transcript stored them (TASK-424): the
 * person's uploads on a user turn, the runner's published files on a tool turn.
 *
 * The transcript is the person's own record of their conversation, and it was
 * silently omitting something they did: the model received the image and
 * described it while the thread showed no trace of it at all. This is the read
 * that puts it back.
 *
 * EVERY FIELD IS CHECKED rather than spread: each block is parsed against
 * `AttachmentBlockSchema`, the same strict shape stored turns are validated
 * against. These blocks are persisted turn content — the same wire that
 * carries model output — so a block with a malformed id, an empty name, or a
 * leftover `path` (the pre-id shape) is dropped here rather than reaching the
 * client as a half-shaped row that the renderer then has to guess about. Only
 * what the chip needs travels.
 */
function turnAttachments(blocks: readonly TurnBlock[]): ThreadAttachment[] {
  const out: ThreadAttachment[] = [];
  for (const block of blocks) {
    if (block.type !== 'attachment') continue;
    const parsed = AttachmentBlockSchema.safeParse(block);
    if (parsed.success) out.push(threadAttachment(parsed.data));
  }
  return out;
}

/**
 * The chips for the files the agent left in its files during a tool turn
 * (TASK-1012): one per `agent_file` block that parses against
 * `AgentFileBlockSchema`, the same strict shape the runner emitted and the host
 * validated on ingress. A block with a key the Files tab cannot address is
 * dropped here rather than drawn as a chip that always fails.
 *
 * `agentFilePath` is the RAW key and is never rendered; the label is its
 * basename, fenced like every other model-authored name. The agent is not
 * named anywhere: the download route derives it from the conversation.
 * Called for tool turns only, so a browser-forged block on a user turn draws
 * nothing.
 */
function turnAgentFiles(blocks: readonly TurnBlock[]): ThreadAttachment[] {
  const out: ThreadAttachment[] = [];
  for (const block of blocks) {
    if (block.type !== 'agent_file') continue;
    const parsed = AgentFileBlockSchema.safeParse(block);
    if (!parsed.success) continue;
    const b = parsed.data;
    out.push({
      attachmentId: null,
      agentFilePath: b.path,
      displayName: fenceLine(basenameOf(b.path), FILE_LABEL_MAX_CHARS) ?? UNREADABLE_FILE_NAME,
      mediaType: b.mediaType,
      sizeBytes: b.sizeBytes,
    });
  }
  return out;
}

/** The chip's copy of a validated `attachment` block: id, name, type, size. */
function threadAttachment(block: AttachmentBlock): ThreadAttachment {
  return {
    attachmentId: block.attachmentId,
    displayName: block.filename,
    mediaType: block.mediaType,
    sizeBytes: block.sizeBytes,
  };
}

/**
 * How long a replayed failure's `reason` code may be.
 *
 * There is no twin for this one — it is this route's own judgement that a
 * stable code is short, and anything longer is not one (the renderer falls
 * back to the generic label for it either way). The `detail` ceiling
 * deliberately has NO local constant: it is imported from the renderer's own
 * `MAX_DETAIL_CHARS`, because two numbers for one boundary is how the ends
 * come to disagree about where a sentence stops (invariant 4).
 */
const TURN_ERROR_REASON_MAX_CHARS = 120;

/**
 * The failures this conversation recorded, as thread rows (TASK-498).
 *
 * WHAT WAS BROKEN. `chat:turn-error` has been persisted since TASK-66 and
 * projected onto `conversations:get`'s `displayEvents` ever since — and a
 * repo-wide grep for that field found NO reader at all. The live surfaces
 * flip out of "Thinking…" off the SSE frame and then forget; the durable
 * record was write-only. So a turn that died left the person's message
 * sitting alone on the next read, as if they had never asked for a reply.
 *
 * WHAT TRAVELS: the stable `reason` code and the optional bounded `detail`
 * line, exactly the two fields the live SSE `error` frame carries. NOT a
 * sentence — the wording is `turnErrorText`'s job (`@ax/core/turn-error-text`) on both paths, so
 * a reloaded failure cannot word itself differently from the live one it
 * replaces, and a raw reason code can never reach a reader (TASK-296).
 *
 * `reqId` DOES NOT TRAVEL AS A FIELD, and that is the honest version of the
 * claim: the event's `key` IS the originating reqId (`@ax/conversations`'
 * `persistTurnError` folds on it), so it is inside the row id
 * `turn-error:<key>` and this row is not free of it. What it is free of is a
 * reqId the client could READ — there is no such field, the id is opaque, and
 * nothing on the other side parses it. That is the property worth having:
 * the id is stable across re-reads, so a re-fired turn-error replaces its
 * earlier row instead of stacking a second one, and the client gets that for
 * free without ever learning what host routing vocabulary is.
 */
function errorMessages(
  events: readonly DisplayEventRow[],
): Array<{ at: string; msg: ThreadMessage }> {
  const out: Array<{ at: string; msg: ThreadMessage }> = [];
  for (const ev of events) {
    if (ev.kind !== 'turn-error') continue;
    /*
      Every field checked, never spread: this payload is an opaque JSONB blob
      and a half-shaped row reaching the client is a renderer guessing.

      `createdAt` is checked for the same reason: it is what the merge below
      sorts on, so a missing one would silently park the failure at the end of
      the thread rather than beside the message it answers.

      AN EMPTY `key` IS KEPT, and that is a correction rather than laxity. The
      persist side folds a turn-error on its originating reqId and writes the
      EMPTY STRING when there isn't one (`@ax/conversations`' persistTurnError),
      so dropping empty keys here meant the store recorded a failure that this
      read then refused to show — the two halves disagreeing about the same
      row, which is the bug this card exists to end. The fold makes it safe:
      one empty-key turn-error per conversation, so `turn-error:` is as stable
      and as unique an id as any other.
    */
    if (typeof ev.key !== 'string') continue;
    if (typeof ev.createdAt !== 'string' || ev.createdAt.length === 0) continue;
    const reason = ev.payload.error;
    if (typeof reason !== 'string' || reason.length === 0) continue;
    /*
      BOUNDED HERE TOO, not only at the renderer. The live SSE `detail` is
      bounded where it is produced and clamped again in the client; this copy
      comes back out of a JSONB column that outlives both and can be reached by
      anything with database access. An unbounded string would ship whatever it
      found straight down the wire before the client's clamp ever saw it, which
      is a size problem, not a wording one. Same rule as every other string
      this file emits.
    */
    const raw = ev.payload.detail;
    const detail = typeof raw === 'string' ? raw.slice(0, MAX_DETAIL_CHARS) : '';
    out.push({
      at: ev.createdAt,
      msg: {
        kind: 'error',
        id: `turn-error:${ev.key}`,
        reason: reason.slice(0, TURN_ERROR_REASON_MAX_CHARS),
        ...(detail.length > 0 ? { detail } : {}),
        at: ev.createdAt,
      },
    });
  }
  return out;
}

/**
 * The reply still being written in this conversation, or `null`.
 *
 * `active_req_id` alone doesn't say. A turn that was refused (a usage limit,
 * say) stays bound until the next message, so that a stream opening late can
 * still replay why (TASK-1063). A failure ends its turn, so one on record for
 * the bound turn means nothing is left to stream: a page that reattached to it
 * would say "Thinking…" over a locked box for good.
 */
function replyInFlight({ conversation, displayEvents }: ConversationsGetOutput): string | null {
  const bound = conversation.activeReqId ?? null;
  const failed = displayEvents?.some((ev) => ev.kind === 'turn-error' && ev.key === bound);
  return failed === true ? null : bound;
}

const PublishedArtifactSchema = z.object({
  artifactId: AttachmentIdSchema,
  version: z.number().int().positive(),
}).passthrough();

const PUBLISH_TOOL_NAMES = new Set(['artifact_publish', 'mcp__ax-sandbox-tools__artifact_publish']);

/**
 * Claimed artifact ids the agent's `artifacts:list` didn't hold (it stops at
 * its newest 1000) are checked one `artifacts:get` each, up to this many per
 * thread read; the rest are dropped, never trusted.
 */
const CARD_GET_FALLBACK_MAX = 20;

/** The text parts of a tool_result block's content. */
function toolResultTexts(block: { content?: unknown }): string[] {
  return typeof block.content === 'string' ? [block.content]
    : Array.isArray(block.content) ? block.content.flatMap((c: unknown) =>
      c !== null && typeof c === 'object' && 'type' in c && c.type === 'text' &&
      'text' in c && typeof c.text === 'string' ? [c.text] : []) : [];
}

/** The artifact id a publish result names, if it is a versioned (new-style) one. */
function publishedArtifactId(raw: unknown): string | null {
  const r = PublishedArtifactSchema.safeParse(raw);
  return r.success ? r.data.artifactId : null;
}

/** Distinct artifact ids the turns' successful publish results CLAIM. Untrusted. */
function claimedArtifactIds(turns: TurnRow[]): string[] {
  const publishIds = new Set(turns.flatMap(turn => (turn.contentBlocks ?? []).flatMap(block =>
    block.type === 'tool_use' && typeof block.id === 'string' && PUBLISH_TOOL_NAMES.has(block.name ?? '')
      ? [block.id] : [])));
  const ids = new Set<string>();
  for (const turn of turns) {
    if (turn.role !== 'tool') continue;
    for (const block of turn.contentBlocks ?? []) {
      if (block.type !== 'tool_result' || block.is_error || block.held ||
        !publishIds.has(block.tool_use_id ?? '')) continue;
      for (const text of toolResultTexts(block)) {
        try {
          const id = publishedArtifactId(JSON.parse(text));
          if (id !== null) ids.add(id);
        } catch { /* not a publish result */ }
      }
    }
  }
  return [...ids];
}

/** What the store says about each claimed artifact, or `null` on an outage. */
type VerifiedArtifacts = ReadonlyMap<string, ThreadArtifact> | null;

/**
 * Interleave the turns with the host-only rows (turn failures), by instant.
 *
 * TURNS WIN A TIE. A turn-error is the thing that ENDED a turn, so when its
 * timestamp collides with a turn's it belongs after it, never before — an
 * error drawn above the message it answers reads as a failure that happened
 * first.
 */
function buildThread(
  turns: TurnRow[],
  displayEvents: readonly DisplayEventRow[] = [],
  // The holds still being asked about in this conversation, or `null` when
  // that is not known — which leaves every held step reading as waiting.
  live: LiveHolds | null = null,
  // TASK-744 — namespace → connector name for the reader, so a connector
  // tool's step names its connector instead of an opaque hash.
  connectors: ConnectorNames = new Map(),
  // Artifact cards come from the STORE, never from the runner's tool text
  // (which agent-controlled code produces). `null` = the store couldn't be
  // read: no cards, rather than trusting the claim.
  verified: VerifiedArtifacts = new Map(),
  // Whether people write in this conversation here, where skills are picked. In
  // Slack nobody picks any, so a line that looks like it was typed.
  writtenHere = true,
): ThreadMessage[] {
  const dated: Array<{ at: string; msg: ThreadMessage }> = [];
  const out: ThreadMessage[] = [];
  const outcomes = toolOutcomes(turns);
  const intents = stepIntents(displayEvents);
  const publishIds = new Set(turns.flatMap(turn => (turn.contentBlocks ?? []).flatMap(block =>
    block.type === 'tool_use' && typeof block.id === 'string' &&
    PUBLISH_TOOL_NAMES.has(block.name ?? '')
      ? [block.id] : [],
  )));
  const visualIds = new Set(turns.flatMap(turn => (turn.contentBlocks ?? []).flatMap(block =>
    block.type === 'tool_use' && typeof block.id === 'string' && isShowVisualToolName(block.name)
      ? [block.id] : [],
  )));
  for (const turn of turns) {
    // Tool outcomes hang off the assistant's step panel. Published files are
    // also drawn here, outside that collapsible panel, so a closed step list
    // cannot hide the deliverable.
    const blocks = turn.contentBlocks ?? [];
    if (turn.role === 'tool') {
      // Runner-authored output references and successful explicit publications.
      // Arbitrary assistant attachment blocks are still ignored. The download
      // endpoint independently checks conversation access and a durable row,
      // so a chip here only ever names an id; it grants nothing.
      const files = [...turnAttachments(blocks), ...turnAgentFiles(blocks)];
      // A publish result carrying a `version` is a published artifact: it is
      // drawn as a card (highest version per id), never as a download chip.
      const cards = new Map<string, ThreadArtifact>();
      const claimedIds = new Set<string>();
      for (const block of blocks) {
        if (block.type !== 'tool_result' || block.is_error || block.held ||
          !publishIds.has(block.tool_use_id ?? '')) continue;
        const texts = toolResultTexts(block);
        for (const text of texts) {
          try {
            const parsed: unknown = JSON.parse(text);
            const claimed = publishedArtifactId(parsed);
            if (claimed !== null) {
              claimedIds.add(claimed);
              // A versioned result is never a chip. It is a card only if the
              // store vouches for it; unknown, foreign or refused ids vanish.
              const card = verified?.get(claimed);
              if (card !== undefined) cards.set(card.artifactId, card);
              continue;
            }
            // The publish result object → a chip, every field re-validated;
            // its sandbox-relative `path` is dropped.
            const file = attachmentBlockFromArtifact(parsed);
            if (file !== null) files.push(threadAttachment(file));
          } catch { /* A failed/non-JSON publication has no download. */ }
        }
      }
      // The runner's block and the publish result name the same artifact id:
      // one chip per id. Two files that merely share a name keep two chips.
      // An agent file has no id (it is null), so it is keyed by its path: a null
      // id must not collapse every agent file into one chip.
      const attachments = [...new Map(files.filter(file =>
        file.attachmentId === null || file.attachmentId === undefined || !claimedIds.has(file.attachmentId),
      ).map(file => [
        file.agentFilePath !== undefined ? `file:${file.agentFilePath}` : `id:${file.attachmentId}`,
        file,
      ])).values()];
      // A visual is drawn from the show_visual RESULT (id + title + summary);
      // the tool's html input is never read here. Errored and held calls drew
      // nothing, same as a failed publish.
      const visuals = [...new Map(blocks.flatMap(block => {
        if (block.type !== 'tool_result' || block.is_error || block.held ||
          !visualIds.has(block.tool_use_id ?? '')) return [];
        const v = visualFromToolResult(block.content);
        return v === null ? [] : [[v.artifactId, v] as const];
      })).values()];
      const text = renderableText(blocks);
      const artifacts = [...cards.values()];
      if (attachments.length > 0 || artifacts.length > 0 || text.length > 0 || visuals.length > 0) dated.push({
        at: turn.createdAt,
        msg: {
          kind: 'agent', id: turn.turnId, text, at: turn.createdAt, attachments,
          ...(artifacts.length > 0 ? { artifacts } : {}),
          ...(visuals.length > 0 ? { visuals } : {}),
        },
      });
      continue;
    }
    const text = renderableText(blocks);
    if (turn.role === 'user') {
      const attachments = turnAttachments(blocks);
      /*
        An empty bubble is worse than no bubble — but a turn carrying a FILE is
        not empty, and dropping it was how a caption-less attachment vanished
        from the person's own transcript entirely (TASK-424). The rule now
        reads "nothing to show", the same way the assistant branch below
        already does since TASK-352.
      */
      if (text.length === 0 && attachments.length === 0) continue;
      /*
        TASK-689 — the kickoff is the agent's opening, not something the person
        said. A new agent is woken with `KICKOFF_TEXT` because the runner can
        only start a turn from a user message; drawn here it reads as a message
        they never typed, so the agent's own greeting opens the thread instead.

        TURN 0 ONLY, only the exact sentence, and only with no file: the same
        words later in a conversation are somebody pasting them, and a turn that
        also carries a file is theirs — the kickoff never has one, and skipping
        it would take their file chip down with the words. (Titles are
        unaffected either way — they read the raw transcript.)
      */
      if (
        turn.turnIndex === 0 &&
        attachments.length === 0 &&
        text === KICKOFF_TEXT
      ) {
        continue;
      }
      const shown = writtenHere ? shownText(textAsSent(blocks)) : text;
      dated.push({
        at: turn.createdAt,
        msg: {
          kind: 'user',
          id: turn.turnId,
          text: shown,
          ...(shown === text ? {} : { asSent: text }),
          ...(attachments.length > 0 ? { attachments } : {}),
        },
      });
      continue;
    }
    const panel = shapeSteps(turnToolCalls(blocks, outcomes, live, intents), connectors);
    if (text.length === 0 && panel === null) continue;
    if (panel === null) {
      dated.push({ at: turn.createdAt, msg: { kind: 'agent', id: turn.turnId, text, at: turn.createdAt } });
      continue;
    }
    /*
      The reply is drawn in order: what was said, then the step block, then
      what was said after it (`lib/reply-groups`). A `steps` message's words
      come BEFORE its calls, so words written AFTER the first call in the same
      turn are their own message right behind it, not hoisted above the work.
    */
    const firstCall = blocks.findIndex((b) => b.type === 'tool_use');
    const before = renderableText(blocks.slice(0, firstCall));
    const after = renderableText(blocks.slice(firstCall));
    dated.push({
      at: turn.createdAt,
      msg: {
        kind: 'steps',
        id: turn.turnId,
        text: before,
        at: turn.createdAt,
        stepsLabel: panel.label,
        steps: panel.steps,
      },
    });
    if (after.length > 0) {
      dated.push({ at: turn.createdAt, msg: { kind: 'agent', id: `${turn.turnId}:after`, text: after, at: turn.createdAt } });
    }
  }
  /*
    A STABLE merge, not a re-sort of everything. The turn order comes out of
    the event log and is authoritative — several turns legitimately share one
    instant, and a comparator over the whole list could reorder them. So the
    turns keep their order and the failures are slotted in around them.
  */
  const failures = errorMessages(displayEvents).sort((a, b) =>
    a.at < b.at ? -1 : a.at > b.at ? 1 : 0,
  );
  let f = 0;
  for (const row of dated) {
    while (f < failures.length && failures[f]!.at < row.at) {
      out.push(failures[f]!.msg);
      f++;
    }
    out.push(row.msg);
  }
  for (; f < failures.length; f++) out.push(failures[f]!.msg);
  return out;
}

export interface WorkspaceHandlerDeps {
  bus: HookBus;
  initCtx: AgentContext;
  /**
   * The per-reqId chunk buffer, which also owns the durable pending-card
   * stores (TASK-373). `plugin.ts` always passes the SAME instance the SSE
   * handler and the card-fill subscriber write into — a second instance would
   * answer from a different world than the streams create. Optional only so
   * handler tests that never touch grants can omit it; with no buffer there
   * are no cards in this process to answer with, so the route answers an empty
   * list rather than failing (a configuration of the caller, not a fault —
   * the same posture the queue route takes without a decisions producer).
   */
  buffer?: ChunkBuffer;
  /**
   * Time seam for the "This week" window, and for the `declinedAt` a "Not now"
   * is recorded with (TASK-444). Injected so the counter's boundary is
   * testable — a counter whose definition cannot be tested at its edge is a
   * counter whose definition will drift. A get-done task's days left to its
   * finish date are counted from it too (TASK-951, `toTaskFinishBy`).
   *
   * IT HAS A TWIN: `ChunkBufferOptions.now` in chunk-buffer.ts stamps the
   * `raisedAt` this `declinedAt` is compared against (`withoutDeclinedGrants`).
   * Production injects NEITHER — both are the system clock, which is the only
   * reason the comparison means anything. Nothing structurally forces that, so
   * a test of that comparison that stubs one and not the other is comparing
   * two unrelated clocks: stub both or stub neither. (The days-left count is
   * compared with nothing the buffer stamps, so its tests stub this one alone.)
   */
  now?: () => Date;
}

export function makeWorkspaceHandlers(deps: WorkspaceHandlerDeps) {
  const { bus, initCtx } = deps;
  const buffer = deps.buffer;
  const now = deps.now ?? ((): Date => new Date());

  /**
   * The shared shape of the routes that change memories a person was shown:
   * Forget, a correction, and the Undo of each. Auth, reachable agent, the
   * service present, and a body that `read` accepts (else it answers nothing,
   * a 400). `run` does the call and returns the 200 body; a refusal is
   * `memoryCallRefused`'s to answer.
   */
  async function changeFactsRoute<I>(
    req: RouteRequest,
    res: RouteResponse,
    hook: string,
    read: (body: unknown) => I | undefined,
    run: (ctx: AgentContext, input: I) => Promise<unknown>,
  ): Promise<void> {
    const userId = await authOr401(bus, initCtx, req, res);
    if (userId === null) return;
    const agentId = req.params.agentId ?? '';
    if (agentId.length === 0) {
      res.status(400).json({ error: 'missing-agent-id' });
      return;
    }
    const agent = await resolveAgentOr404(bus, initCtx, agentId, userId, res);
    if (agent === null) return;

    if (!bus.hasService(hook)) {
      res.status(503).json({ error: 'memory-unavailable' });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(req.body.toString('utf-8'));
    } catch {
      res.status(400).json({ error: 'invalid-json' });
      return;
    }
    const input = read(parsed);
    if (input === undefined) {
      res.status(400).json({ error: 'invalid-memory-request' });
      return;
    }

    try {
      // Awaited BEFORE `res.status` is touched: a failed call must not have
      // already stamped a 200 on the response.
      const out = await run(agentWorkspaceCtx(agentId, userId), input);
      res.status(200).json(out);
    } catch (err) {
      if (memoryCallRefused(res, err)) return;
      throw err;
    }
  }

  /**
   * Every conversation the caller owns under one agent, newest first.
   *
   * `strict` decides what a failure means. On the agent detail panel this list
   * IS the content — "no past conversations" is a claim — so a fault has to
   * surface. On the board it is one cell of a roster, and failing the whole
   * page because one agent's list hiccuped trades a small wrong for a big one;
   * there the agent simply reads `resting`, which is what "we don't know"
   * renders as everywhere else on this surface.
   */
  async function listConversations(
    userId: string,
    agentId: string,
    opts: { strict?: boolean; onUnreadable?: () => void } = {},
  ): Promise<ConversationRow[]> {
    if (!bus.hasService('conversations:list')) {
      opts.onUnreadable?.();
      return [];
    }
    try {
      const rows = await bus.call<ConversationsListInput, ConversationsListOutput>(
        'conversations:list',
        initCtx,
        { userId, agentId },
      );
      return [...rows].sort(byRecencyDesc);
    } catch (err) {
      if (opts.strict === true && !isBenignConversationRead(err)) throw err;
      // A non-strict caller degrades to "no conversations" — but it is TOLD,
      // so it can tell an empty list from an unreadable one before it builds a
      // sentence on top of the difference.
      opts.onUnreadable?.();
      initCtx.logger.warn('workspace_conversations_list_failed', {
        agentId,
        error: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  }

  /**
   * `working` iff a TURN IS RUNNING — which is what the word means to the
   * person reading it, and is not what this used to measure (TASK-498).
   *
   * IT USED TO PROBE `session:is-alive` over the agent's conversations, and
   * that answers a different question: whether a SANDBOX is up. Sandboxes are
   * deliberately kept warm between turns (TASK-124's idle keepalive) and
   * `chat:turn-end` explicitly clears `active_req_id` while KEEPING
   * `active_session_id`, so the probe stayed true long after the work stopped.
   * The walk on TASK-357 found the consequence: an agent whose turn had failed
   * read "Working" through a reload AND a host restart, with nothing running.
   * It was not a stuck turn — it was a warm sandbox being reported as busy,
   * and every agent that had ever answered anything read the same way until
   * the reaper got round to it.
   *
   * THE ACTIVITY LINE IS THE HONEST SIGNAL, and the route already reads it for
   * "Right now". `@ax/agent-activity` records on `chat:start` and forgets on
   * `chat:end` AND on `chat:turn-error` — so a turn that fails closes this out
   * on the same frame that puts the failure on screen, which is the coupling
   * this card needed and the probe could never have.
   *
   * AND ON THE TURN'S OWN `chat:turn-end` (TASK-686). Forgetting on `chat:end`
   * alone was the warm-sandbox bug over again, one layer down: under keepAlive
   * (the k8s preset) a turn completes on `chat:turn-end` and `chat:end` waits
   * for the idle reaper, so an agent that had already replied read "Working"
   * for up to the whole idle window. The record now tracks each turn by its
   * reqId and goes when the last one's turn-end arrives — before the SSE done
   * frame is written, since the per-connection subscriber is registered long
   * after the plugin's.
   *
   * ABSENCE STILL READS `resting`, on every branch: no activity producer
   * wired, a failed read, or a host that restarted and lost its in-memory
   * record. That is the route's standing rule — "we don't know" must never
   * render as "it's busy" — and a restart is the case that proves it, because
   * nothing survives one still running.
   *
   * THE LINE IS THE WHOLE TEST, and `status` is deliberately not re-checked
   * beside it: `readActivity` is the one producer of this value and carries a
   * null line on every branch that is not `ok` (its own tests pin that, and so
   * does "reports resting when the activity read FAILS"). `activityFor`'s one
   * branch of its own, for someone the agent is only shared with (TASK-1247),
   * is `ok` with a null line, so it reads `resting` too. A second condition
   * that no input can falsify reads as a guard and is really dead code — the
   * kind a mutant battery cannot kill, which is how it was found.
   *
   * WHAT THIS SIGNAL IS NOT, said here rather than left to be discovered.
   * `@ax/agent-activity` keys ONE record per agent and deletes it on the FIRST
   * `chat:end` it sees for that agent. Its per-turn ids (TASK-686) only govern
   * `chat:turn-end`, which ends just its own turn; they never hold the record
   * past an end, so this is still no refcount. So an agent
   * running two turns at once (a routine fire beside a chat, two open threads)
   * reads `resting` from the moment the first of them reaches `chat:end` (or
   * `chat:turn-error`) until the other's next tool call re-creates the record.
   * A `chat:turn-end` is not that moment: it removes only its own turn, and
   * the record survives it while the other turn's id is still in it.
   *
   * IT IS PINNED, BUT NOT HERE, and the reason is worth a line. This route
   * cannot tell the two-turns case apart from a single turn that simply
   * ended — both arrive as one absent activity record — so an assertion
   * written here would be indistinguishable from the `resting` tests beside
   * it and would pin nothing. The characterization lives with the PRODUCER
   * instead: "forgets the whole agent on the FIRST end, even with a second
   * turn still running" and "recovers the running turn on its next step",
   * both in `@ax/agent-activity`'s `plugin.test.ts`. A future refcount has to
   * change those, which is exactly where that decision belongs.
   *
   * IT IS LEFT THAT WAY ON PURPOSE, and the direction is the argument. This
   * route's standing rule is that "we don't know" renders as `resting`, and an
   * under-report obeys it: the reader sees a quiet chip above a conversation
   * that is visibly streaming, and the next step corrects it. A refcount would
   * be more precise and fails the OTHER way — one `chat:start` whose end never
   * arrives pins the agent on "Working" with nothing running, which is the bug
   * this card exists to end. Getting that right belongs in the activity
   * plugin, with its own card and its own leak story; it is not something to
   * bolt onto the reader of the signal.
   */
  function deriveState(activity: AgentRailData['activity']): AgentRunState {
    return activity.activity !== null ? 'working' : 'resting';
  }

  /**
   * The roster row.
   *
   * `now` / `counter` / `startedAt` come from the SAME read the rail uses, so
   * the Today strip and the rail cannot disagree about what an agent is doing.
   * All three stay null when there is no activity to report — a null renders as
   * the state word alone, and never as a placeholder phrase, because a
   * placeholder is indistinguishable from a claim.
   *
   * `stoppedReason` is still null: nothing stops an agent yet (AW-12).
   *
   * `who` (TASK-1247) is how the caller stands with the agent: `access` on
   * every row, and `sharedBy` only when {@link showsSharedBy} set it. It is
   * required, so no caller can forget to say it.
   */
  function toWorkspaceAgent(
    agent: { id: string; displayName: string },
    state: AgentRunState,
    activity: AgentRailData['activity'] | undefined,
    who: AgentStanding,
  ): WorkspaceAgent {
    const line = activity?.activity ?? null;
    return {
      id: agent.id,
      name: agent.displayName,
      state,
      now: line?.phrase ?? null,
      counter: line?.counter ?? null,
      startedAt: line?.startedAt ?? null,
      stoppedReason: null,
      access: who.access,
      ...(who.sharedBy !== undefined ? { sharedBy: who.sharedBy } : {}),
    };
  }

  /**
   * TASK-744 — toolNamespace → connector display name (and, since TASK-753,
   * the server's cached tool titles), for ONE reader.
   *
   * Scoped to `userId` by `connectors:tool-labels` itself: it answers only for
   * connectors that person can resolve, so a connector they can't
   * resolve is never named here. The name is author-written and the titles come from
   * a third-party server, so both are fenced HERE (`connectorNamesFromRows`)
   * — they ride the wire (`AgentDetail.connectorTools`) as well as the shaped
   * rows. A namespace that is not the documented shape is dropped: it is a
   * lookup key the client matches against tool names, and a key that cannot
   * match anything is noise. A cache read end to end: no server is reached.
   *
   * A failed or missing read degrades to an empty map: connector tools are
   * then named by their tool name alone — a worse label, not a wrong one.
   */
  /**
   * Ground the thread's artifact cards in the store. The publish result is
   * produced by the runner (agent-controlled code), so a card's id, title,
   * kind and version are read back as the viewer and must belong to this
   * agent. Unknown, foreign or refused ids are simply absent. A hook outage
   * returns `null` (no cards, ONE code-only log line for the thread) rather
   * than falling back to the tool text.
   *
   * Bounded: one `artifacts:list` for the agent (it checks membership and
   * scope itself) intersected with the claimed ids. The list stops at its
   * newest ARTIFACT_LIST_MAX, so a claimed id it doesn't hold gets an
   * `artifacts:get`, for at most CARD_GET_FALLBACK_MAX ids; the rest drop.
   */
  async function verifiedArtifacts(
    turns: TurnRow[],
    agentId: string,
    userId: string,
  ): Promise<VerifiedArtifacts> {
    const ids = claimedArtifactIds(turns);
    const out = new Map<string, ThreadArtifact>();
    if (ids.length === 0) return out;
    if (!bus.hasService('artifacts:list')) return null;
    const ctx = agentWorkspaceCtx(agentId, userId);
    type StoredArtifact = {
      artifactId: string; agentId: string; title: string; kind: ThreadArtifact['kind'];
      extension: string; currentVersion: number;
    };
    const keep = (a: StoredArtifact): void => {
      if (a.agentId !== agentId) return;
      const title = fenceLine(a.title, 200);
      if (title === null) return;
      out.set(a.artifactId, {
        artifactId: a.artifactId,
        version: a.currentVersion,
        title,
        kind: a.kind,
        extension: fenceLine(a.extension, 16) ?? '',
      });
    };
    // not-found / forbidden: not this viewer's — drop. Anything else is an outage.
    const refused = (err: unknown): string | null => {
      const code = err instanceof PluginError ? err.code : 'unknown';
      return code === 'not-found' || code === 'forbidden' ? null : code;
    };
    let outage: string | null = null;

    const claimed = new Set(ids);
    try {
      const listed = await bus.call<{ agentId: string }, { artifacts: StoredArtifact[] }>(
        'artifacts:list', ctx, { agentId },
      );
      for (const a of listed.artifacts) if (claimed.has(a.artifactId)) keep(a);
    } catch (err) {
      const code = refused(err);
      if (code === null) return out;
      initCtx.logger.warn('workspace_artifact_cards_unverified', { code });
      return null;
    }

    const missing = ids.filter((id) => !out.has(id)).slice(0, CARD_GET_FALLBACK_MAX);
    if (missing.length > 0 && bus.hasService('artifacts:get')) {
      await Promise.all(missing.map(async (artifactId) => {
        try {
          const got = await bus.call<{ artifactId: string }, { artifact: StoredArtifact }>(
            'artifacts:get', ctx, { artifactId },
          );
          keep(got.artifact);
        } catch (err) {
          outage ??= refused(err);
        }
      }));
    }
    if (outage !== null) {
      initCtx.logger.warn('workspace_artifact_cards_unverified', { code: outage });
      return null;
    }
    return out;
  }

  async function connectorNames(userId: string): Promise<ConnectorNames> {
    if (!bus.hasService('connectors:tool-labels')) return new Map();
    try {
      const out = await bus.call<ConnectorToolLabelsInput, ConnectorToolLabelsOutput>(
        'connectors:tool-labels',
        initCtx,
        { userId },
      );
      return connectorNamesFromRows(out.connectors);
    } catch (err) {
      initCtx.logger.warn('workspace_connector_tool_labels_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return new Map();
    }
  }

  /**
   * One agent's slice of the Tasks page (TASK-909): its `routines:list`, read
   * as the caller, projected to the caller's own task rows (`toTaskRows`).
   *
   * Read through `agentWorkspaceCtx`, so `routines:list` runs `agents:resolve`
   * for the caller itself: the roster picked the agent, and the service checks
   * it again. Any throw, a refusal included, is `{ ok: false }` and a warn
   * line, so the page can name the agent it couldn't read while the others
   * still come back (TASK-909 decisions row 7). A refusal here is a race with
   * the roster read (the agent was deleted or unshared since), and it costs
   * one "couldn't load" line until the next load.
   */
  async function tasksForAgent(
    agent: { id: string; displayName: string },
    userId: string,
  ): Promise<{ ok: true; tasks: TaskRow[] } | { ok: false }> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    try {
      const read = bus.call<{agentId:string}, TaskListOutput>(
        'routines:list',
        agentWorkspaceCtx(agent.id, userId),
        { agentId: agent.id },
      );
      // After the deadline nobody is waiting on this read, so its eventual
      // failure is logged here: the deadline line alone loses the cause.
      read.catch((err: unknown) => {
        if (!timedOut) return;
        initCtx.logger.warn('workspace_tasks_late_read_failed', {
          agentId: agent.id,
          error: err instanceof Error ? err.message : String(err),
        });
      });
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(
            new Error(`routines:list did not answer within ${TASKS_AGENT_READ_DEADLINE_MS}ms`),
          );
        }, TASKS_AGENT_READ_DEADLINE_MS);
      });
      const out = await Promise.race([read, deadline]);
      return { ok: true, tasks: toTaskRows(agent, out.routines, now()) };
    } catch (err) {
      initCtx.logger.warn('workspace_tasks_read_failed', {
        agentId: agent.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return { ok: false };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /**
   * The order one task's routes share (TASK-910 decisions row 11; TASK-911
   * row 2): without @ax/routines' reads, 404; `resolveAgentOr404`;
   * `routines:get` as the caller, where a refusal (`isTaskRefusal`) is a 404
   * and any other throw propagates; a repeat routine or someone else's task
   * (`!isOwnTask`) is a 404. Writes the 404 and answers null. Reads no run
   * history.
   *
   * Every 404 written here is `task-not-found`, the missing-service one
   * included, except `resolveAgentOr404`'s own `agent-not-found`. It is the
   * answer an id nobody has gets, so a stranger can't learn that a task
   * exists. The task page, a check-in's page, Mark done and Not yet or
   * Reopen (TASK-950, before they can answer 403), and Duplicate (TASK-953)
   * all go through it, so they can't drift about whose task is whose.
   */
  async function ownTaskOr404(
    userId: string,
    key: TaskKeyInput,
    res: RouteResponse,
  ): Promise<{ agent: AgentsResolveOutput['agent']; view: TaskDetailView; ctx: AgentContext } | null> {
    if (!bus.hasService('routines:get') || !bus.hasService('routines:recent-fires')) {
      res.status(404).json({ error: 'task-not-found' });
      return null;
    }
    const agent = await resolveAgentOr404(bus, initCtx, key.agentId, userId, res);
    if (agent === null) return null;

    const ctx = agentWorkspaceCtx(key.agentId, userId);
    let view: TaskDetailView;
    try {
      view = await bus.call<TaskKeyInput, TaskDetailView>('routines:get', ctx, key);
    } catch (err) {
      if (!isTaskRefusal(err)) throw err;
      res.status(404).json({ error: 'task-not-found' });
      return null;
    }
    if (view.origin === 'default' || !isOwnTask(view)) {
      res.status(404).json({ error: 'task-not-found' });
      return null;
    }
    return { agent, view, ctx };
  }

  /**
   * The owner-routed context for one agent.
   *
   * Used by the memory tier AND the Files tab, because they are two views of
   * the same agent: build them separately and the day someone changes how an
   * agent is addressed, one tab follows and the other quietly reads a
   * different agent.
   *
   * The memory and files hooks route on `agentId`, and the
   * `agents:identity:*` hooks behind the Instructions act on `ctx.agentId`
   * alone — hand any of them the wrong ctx and the read or write lands on
   * another agent. Constructing it HERE, from the authenticated caller and
   * the agent they just passed the ACL for, is what keeps that honest;
   * reusing `initCtx` (agentId `@ax/channel-web`, userId `system`) would not.
   *
   * The `userId` on this ctx stays the AUTHENTICATED caller and never a
   * lookup of some notional owner: the memory and identity hooks authorize on
   * it themselves. Since TASK-1246 that is not always the answer
   * `agents:resolve` gave: resolve also admits the people a personal agent is
   * shared with, the identity hooks let them read but only an owner write a
   * personal agent, and memory still admits a personal agent's creator only.
   *
   * The ctx's scratch root is inherited from `initCtx` so the CLI preset —
   * which writes memory to the host filesystem — lands in the same root
   * everything else in that preset uses.
   */
  function agentWorkspaceCtx(agentId: string, callerUserId: string): AgentContext {
    return makeAgentContext({
      sessionId: 'workspace-surface',
      agentId,
      userId: callerUserId,
      workspace: initCtx.workspace,
    });
  }

  /** TASK-739 — this agent's effective connector set, read under the caller. */
  async function listEffectiveConnectors(
    agent: ResolvedAgent,
    callerUserId: string,
  ): Promise<ConnectorsListEffectiveOutput> {
    return bus.call<ConnectorsListEffectiveInput, ConnectorsListEffectiveOutput>(
      'connectors:list-effective',
      agentWorkspaceCtx(agent.id, callerUserId),
      {
        userId: callerUserId,
        attachmentIds: (agent.connectorAttachments ?? []).filter(isConnectorId),
        exclusions: (agent.connectorExclusions ?? []).filter(isConnectorId),
      },
    );
  }

  /**
   * TASK-741 — each connector's health for this caller on this agent, from
   * stored state only. Either source failing (or absent) degrades to `ok` for
   * what it would have said, logged: a missing error icon is the cheaper way
   * to be wrong than a list that will not load. `notLoaded` (TASK-745) comes
   * from the list itself, not a stored read, so it never degrades.
   *
   * TASK-795 — `needs-sign-in` comes from a vault PRESENCE read
   * (`credentials:has`, never `credentials:get`: an OAuth get refreshes) for
   * every ref the connector's credential slots derive, under (caller, agent).
   * Its `setup` says what fixes it for THIS caller.
   */
  async function connectorHealth(
    agentId: string,
    caller: { id: string; isAdmin: boolean },
    connectorIds: string[],
    effective: ConnectorsListEffectiveOutput,
    notLoaded: ReadonlySet<string>,
  ): Promise<{
    health: Map<string, AgentConnectorHealth>;
    sharedSignIn: Set<string>;
    setup: Map<string, AgentConnectorSetup>;
    signedIn: Map<string, AgentConnectorSignedIn>;
  }> {
    const callerUserId = caller.id;
    const out = new Map<string, AgentConnectorHealth>();
    const sharedSignIn = new Set<string>();
    const setup = new Map<string, AgentConnectorSetup>();
    const signedIn = new Map<string, AgentConnectorSignedIn>();
    if (connectorIds.length === 0) return { health: out, sharedSignIn, setup, signedIn };
    const ctx = agentWorkspaceCtx(agentId, callerUserId);
    const [signIn, inventory, missing] = await Promise.all([
      (async (): Promise<{
        marked: Set<string>;
        shared: Set<string>;
        identities: Map<string, SignInIdentityRead>;
        names: Map<string, SignerName>;
      }> => {
        const none = {
          marked: new Set<string>(),
          shared: new Set<string>(),
          identities: new Map<string, SignInIdentityRead>(),
          names: new Map<string, SignerName>(),
        };
        if (!bus.hasService('mcp-oauth:status-batch')) return none;
        try {
          // Every sign-in lives on the agent (slice 3), so the agent is the
          // question: `agentId` is required (SIGNINS-7), and a marker counts
          // for every member of a team agent alike.
          const r = await bus.call<
            { userId: string; agentId: string; connectorIds: string[] },
            McpOAuthStatusBatchOutput
          >('mcp-oauth:status-batch', ctx, { userId: callerUserId, agentId, connectorIds });
          // Slice 4 — who the agent signed in as. A list read of stored
          // metadata (credentials:list in mcp-oauth), never a resolve.
          const identities = readSignIns(r?.signIns, connectorIds);
          return {
            marked: new Set(Array.isArray(r?.needsReconnect) ? r.needsReconnect : []),
            shared: new Set(Array.isArray(r?.shared) ? r.shared : []),
            identities,
            // Chained here, not after every read: the signer lookup overlaps
            // the inventory and presence reads. Never throws (fail-soft).
            names: await signerNames(agentId, ctx, identities),
          };
        } catch (err) {
          initCtx.logger.warn('workspace_connector_health_signin_read_failed', {
            agentId,
            name: err instanceof Error ? err.name : 'unknown',
          });
          return none;
        }
      })(),
      (async (): Promise<Map<string, ConnectorInventoryStatus>> => {
        if (!bus.hasService('connectors:inventory-status-batch')) return new Map();
        try {
          const r = await bus.call<
            { userId: string; agentId: string; connectorIds: string[] },
            InventoryStatusBatchOutput
          >('connectors:inventory-status-batch', ctx, { userId: callerUserId, agentId, connectorIds });
          return new Map(
            (Array.isArray(r?.statuses) ? r.statuses : []).map((x) => [x.connectorId, x.status]),
          );
        } catch (err) {
          initCtx.logger.warn('workspace_connector_health_inventory_read_failed', {
            agentId,
            name: err instanceof Error ? err.name : 'unknown',
          });
          return new Map();
        }
      })(),
      // TASK-795 — connector id → the setup it is missing. A connector is
      // absent here unless the vault said some ref is NOT present; a failed
      // read counts as present (no icon), logged once.
      (async (): Promise<Map<string, AgentConnectorSetup>> => {
        const missingSetup = new Map<string, AgentConnectorSetup>();
        if (!bus.hasService('credentials:has')) return missingSetup;
        const entries = new Map(
          (Array.isArray(effective?.connectors) ? effective.connectors : []).map(
            (e) => [e?.summary?.id, e] as const,
          ),
        );
        let failure: unknown;
        const isPresent = async (ref: string): Promise<boolean> => {
          try {
            const r = await bus.call<CredentialsHasInput, CredentialsHasOutput>(
              'credentials:has',
              ctx,
              { ref, userId: callerUserId },
            );
            return r?.present !== false;
          } catch (err) {
            failure ??= err;
            return true;
          }
        };
        await Promise.all(
          connectorIds.map(async (id) => {
            const entry = entries.get(id);
            if (entry === undefined) return;
            const keyMode = entry.summary?.keyMode;
            const checks = credentialChecks({ id, keyMode, capabilities: entry.capabilities });
            if (checks.length === 0) return;
            const present = await Promise.all(checks.map((c) => isPresent(c.ref)));
            const absent = checks.filter((_, i) => !present[i]);
            if (absent.length === 0) return;
            // Slice 3 — a company key is the admin's, added in Admin ›
            // Connectors; the rail's Add key writes the AGENT's key, which a
            // company-key connector refuses. So `ask-admin` for everyone.
            missingSetup.set(
              id,
              absent.some((c) => c.signIn)
                ? 'sign-in'
                : keyMode === 'workspace'
                  ? 'ask-admin'
                  : 'add-key',
            );
          }),
        );
        if (failure !== undefined) {
          initCtx.logger.warn('workspace_connector_health_presence_read_failed', {
            agentId,
            name: failure instanceof Error ? failure.name : 'unknown',
          });
        }
        return missingSetup;
      })(),
    ]);
    const needsSignIn = new Set(missing.keys());
    for (const id of connectorIds) {
      const h = healthOf(notLoaded, signIn.marked, needsSignIn, inventory, id);
      out.set(id, h);
      if (h === 'needs-reconnect' && signIn.shared.has(id)) sharedSignIn.add(id);
      const s = missing.get(id);
      if (h === 'needs-sign-in' && s !== undefined) setup.set(id, s);
    }
    // Slice 4 — "Signed in as". Every viewer of the agent gets it (a team
    // agent's members see who the agent acts as). The signer's name is looked
    // up, not stored: display names change. The signer's display name is
    // shown to everyone; their EMAIL only to a workspace admin or to the
    // signer themself — anyone else gets `null` (the client says "someone").
    for (const [id, who] of signIn.identities) {
      const signer = who.signedInBy === null ? undefined : signIn.names.get(who.signedInBy);
      const byYou = who.signedInBy !== null && who.signedInBy === callerUserId;
      const byName =
        signer === undefined
          ? null
          : (signer.displayName ?? (caller.isAdmin || byYou ? signer.email : null));
      signedIn.set(id, { account: who.account, byName, byYou, at: who.signedInAt });
    }
    return { health: out, sharedSignIn, setup, signedIn };
  }

  /**
   * Slice 4 — each distinct signer's display name and email (either may be
   * null), asked ONCE per person. Which of the two a viewer may see is the
   * caller's decision ({@link connectorHealth}). Fail-soft: no
   * `auth:get-user`, a miss or a throw leaves that person out (the row says
   * `byName: null`). A failure is logged once, by its stable error CODE only
   * — never an account, a name or an email.
   */
  async function signerNames(
    agentId: string,
    ctx: AgentContext,
    identities: ReadonlyMap<string, SignInIdentityRead>,
  ): Promise<Map<string, SignerName>> {
    const names = new Map<string, SignerName>();
    const userIds = new Set<string>();
    for (const who of identities.values()) {
      if (who.signedInBy !== null) userIds.add(who.signedInBy);
    }
    if (userIds.size === 0 || !bus.hasService('auth:get-user')) return names;
    let failure: unknown;
    await Promise.all(
      [...userIds].map(async (userId) => {
        try {
          const u = await bus.call<{ userId: string }, AuthUserLike | null>(
            'auth:get-user',
            ctx,
            { userId },
          );
          const name = typeof u?.displayName === 'string' ? u.displayName.trim() : '';
          const email = typeof u?.email === 'string' ? u.email.trim() : '';
          if (name.length > 0 || email.length > 0) {
            names.set(userId, {
              displayName: name.length > 0 ? name : null,
              email: email.length > 0 ? email : null,
            });
          }
        } catch (err) {
          failure ??= err;
        }
      }),
    );
    if (failure !== undefined) {
      const code = (failure as { code?: unknown } | null)?.code;
      initCtx.logger.warn('workspace_connector_signed_in_by_lookup_failed', {
        agentId,
        ...(typeof code === 'string' ? { code } : {}),
      });
    }
    return names;
  }

  /**
   * TASK-1247 — the "Shared by" line: each creator's display name, asked ONCE
   * per person however many of their agents the caller sees, and fenced to
   * one plain line of {@link SHARED_BY_NAME_MAX_CHARS} code points (a bidi
   * override or a zero-width run in a name must not let it pose as someone
   * else's).
   *
   * Only the display name is read ({@link AuthUserNameLike}), never the
   * email: everyone an agent is shared with sees this line, so there is no
   * viewer here who may see an address. Fail-soft: no `auth:get-user`, a miss,
   * a name that fences to nothing, or a throw leaves that person out, and the
   * row says `sharedBy: null`. A failure is logged once for the whole read, by
   * its stable error CODE only, since a message can quote what it looked up.
   *
   * `auth:get-user` is host-internal and checks nothing about the asker, so
   * this is only ever asked about the creator of an agent the caller already
   * reached through `agents:list-for-user` or `agents:resolve`.
   */
  async function sharedByNames(ownerIds: readonly string[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const distinct = [...new Set(ownerIds)];
    if (distinct.length === 0 || !bus.hasService('auth:get-user')) return names;
    let failure: unknown;
    await Promise.all(
      distinct.map(async (userId) => {
        try {
          const u = await bus.call<{ userId: string }, AuthUserNameLike | null>(
            'auth:get-user',
            initCtx,
            { userId },
          );
          const raw = u?.displayName;
          const name = fenceLine(typeof raw === 'string' ? raw : null, SHARED_BY_NAME_MAX_CHARS);
          if (name !== null) names.set(userId, name);
        } catch (err) {
          failure ??= err;
        }
      }),
    );
    if (failure !== undefined) {
      const code = (failure as { code?: unknown } | null)?.code;
      initCtx.logger.warn(
        'workspace_shared_by_lookup_failed',
        typeof code === 'string' ? { code } : {},
      );
    }
    return names;
  }

  /**
   * TASK-803 — ask @ax/agents whether this caller may change this agent's
   * connectors. Resolves `true` / `false` ONLY for an explicit
   * `{ allowed: true | false }`; a rejection, or a reply with no boolean
   * verdict, THROWS. The hook's one and only "no" is `allowed: false`, so a
   * caller that wants to refuse with a 403 must tell that apart from a fault
   * — the two are not the same thing to report to a person. Callers that
   * must stay quiet on a fault go through {@link connectorsManageable}.
   */
  async function askCanManageConnectors(
    agentId: string,
    actor: { id: string; isAdmin: boolean },
  ): Promise<boolean> {
    const r = await bus.call<AgentsCanManageConnectorsInput, AgentsCanManageConnectorsOutput>(
      'agents:can-manage-connectors',
      agentWorkspaceCtx(agentId, actor.id),
      { actor: { userId: actor.id, isAdmin: actor.isAdmin }, agentId },
    );
    if (r?.allowed === true) return true;
    if (r?.allowed === false) return false;
    throw new Error('agents:can-manage-connectors answered without an allowed verdict');
  }

  /**
   * TASK-765 / TASK-798 — may this caller change this agent's connectors (add,
   * remove)? Asked once per list. Signing in ON a team agent is no longer this
   * question (TASK-813 — {@link sharedCredentialsAllowed}). Absent or failing →
   * false, logged by error name only: an action hidden by mistake is the
   * cheaper way to be wrong, and every write asks @ax/agents (or
   * @ax/mcp-oauth) again regardless. Display only: a WRITE that wants to
   * refuse must use {@link askCanManageConnectors} so a fault is not reported
   * as a denial.
   */
  async function connectorsManageable(
    agentId: string,
    actor: { id: string; isAdmin: boolean },
  ): Promise<boolean> {
    if (!bus.hasService('agents:can-manage-connectors')) return false;
    try {
      return await askCanManageConnectors(agentId, actor);
    } catch (err) {
      initCtx.logger.warn('workspace_connector_can_manage_failed', {
        agentId,
        name: err instanceof Error ? err.name : 'unknown',
      });
      return false;
    }
  }

  /**
   * TASK-813 / slice 3 — the checks the agent-key route (`PUT
   * …/connectors/:connectorId/key`, the rail's Add key) runs, in order,
   * before it touches the vault. Each fails closed and answers the response itself;
   * `null` means it did, and the route stops.
   *
   *   1. signed in (401), an agent id (400 `missing-agent-id`), a connector id
   *      (400 `invalid-connector`), the agent resolves under the caller (404);
   *   2. the caller may choose this agent's account ({@link askMayStoreOnAgent}:
   *      a team agent's team admin, a personal agent's owner — never a
   *      workspace-admin bypass) (403 `forbidden`; agent gone → 404
   *      `agent-not-found`; hook absent → 503 `connectors-unavailable`,
   *      faulting → 503 `agent-key-check-failed`, logged by error name);
   *   3. the route's body, via `readBody` (400 with its error string);
   *   4. the connector exists for the caller (404 `connector-not-found`) and
   *      spends a per-agent key (`keyMode: workspace` → 409
   *      `agent-key-unavailable`).
   *
   * Hands back the connector's api-key plan entries (`checks`), each with its
   * server-side ref — the only slots an agent key can fill; an OAuth slot or
   * the admin's OAuth client secret is never one — plus a `failed` that logs
   * a check fault by error name and answers 503 `agent-key-check-failed`.
   */
  async function agentKeyGate<B>(
    req: RouteRequest,
    res: RouteResponse,
    readBody: (raw: Buffer) => KeyBodyResult<B>,
  ): Promise<AgentKeyGate<B> | null> {
    const actor = await authActorOr401(bus, initCtx, req, res);
    if (actor === null) return null;
    const agentId = req.params.agentId ?? '';
    if (agentId.length === 0) {
      res.status(400).json({ error: 'missing-agent-id' });
      return null;
    }
    const connectorId = req.params.connectorId ?? '';
    if (!isConnectorId(connectorId)) {
      res.status(400).json({ error: 'invalid-connector' });
      return null;
    }
    const agent = await resolveAgentOr404(bus, initCtx, agentId, actor.id, res);
    if (agent === null) return null;
    const failed = (step: string, err: unknown): void => {
      initCtx.logger.warn('workspace_agent_key_check_failed', {
        agentId,
        connectorId,
        step,
        name: err instanceof Error ? err.name : 'unknown',
      });
      res.status(503).json({ error: 'agent-key-check-failed' });
    };
    if (!mayStoreOnAgentAskable(agent.visibility === 'team')) {
      res.status(503).json({ error: 'connectors-unavailable' });
      return null;
    }
    let allowed: boolean;
    try {
      allowed = await askMayStoreOnAgent(agentId, agent.visibility === 'team', actor);
    } catch (err) {
      if (err instanceof PluginError && err.code === 'not-found') {
        res.status(404).json({ error: 'agent-not-found' });
        return null;
      }
      failed('permission', err);
      return null;
    }
    if (!allowed) {
      res.status(403).json({ error: 'forbidden' });
      return null;
    }

    const body = readBody(req.body);
    if (!body.ok) {
      res.status(400).json({ error: body.error });
      return null;
    }

    if (!bus.hasService('connectors:get')) {
      res.status(503).json({ error: 'connectors-unavailable' });
      return null;
    }
    const ctx = agentWorkspaceCtx(agentId, actor.id);
    let connector: Connector;
    try {
      const out = await bus.call<{ userId: string; connectorId: string }, { connector: Connector }>(
        'connectors:get',
        ctx,
        { userId: actor.id, connectorId },
      );
      connector = out.connector;
    } catch (err) {
      if (err instanceof PluginError && err.code === 'not-found') {
        res.status(404).json({ error: 'connector-not-found' });
        return null;
      }
      failed('connector', err);
      return null;
    }
    if (connector?.keyMode === 'workspace') {
      res.status(409).json({ error: 'agent-key-unavailable' });
      return null;
    }
    return {
      actor,
      agentId,
      connectorId,
      ctx,
      checks: credentialChecks(connector).filter((c) => !c.signIn),
      body: body.value,
      failed,
    };
  }

  /**
   * Slice 3 — may this caller choose the account THIS agent acts as (put a
   * sign-in or key ON it)? The account belongs to the agent, so:
   *
   *   - a team agent: a team admin only (`agents:can-set-shared-credential`,
   *     TASK-813) — a workspace admin who is not one is refused like a member;
   *   - a personal agent: its owner only — `agents:can-manage-connectors`
   *     asked with the admin bit OFF, so the hook's workspace-admin bypass
   *     cannot put a key on someone else's agent.
   *
   * Same contract as the two hooks it asks: `true` / `false` only for an
   * explicit verdict; a rejection or a reply without one THROWS, so a write
   * can tell a fault (5xx) from a refusal (403). Check
   * {@link mayStoreOnAgentAskable} first.
   */
  async function askMayStoreOnAgent(
    agentId: string,
    teamAgent: boolean,
    actor: { id: string; isAdmin: boolean },
  ): Promise<boolean> {
    return teamAgent
      ? askCanSetSharedCredential(agentId, actor)
      : askCanManageConnectors(agentId, { id: actor.id, isAdmin: false });
  }

  /**
   * `agents:attach-connector` under the caller's identity; resolves whether
   * it changed anything (false = it was already attached). A refusal THROWS
   * — the caller decides what else to undo before answering it.
   */
  async function attachToAgent(
    ctx: AgentContext,
    actor: { id: string; isAdmin: boolean },
    agentId: string,
    connectorId: string,
  ): Promise<boolean> {
    const out = await bus.call<AgentsAttachConnectorInput, AgentsConnectorChangeOutput>(
      'agents:attach-connector',
      ctx,
      { actor: { userId: actor.id, isAdmin: actor.isAdmin }, agentId, connectorId },
    );
    return out?.changed === true;
  }

  /** Is the hook {@link askMayStoreOnAgent} would ask registered? */
  function mayStoreOnAgentAskable(teamAgent: boolean): boolean {
    return teamAgent
      ? bus.hasService('agents:can-set-shared-credential')
      : bus.hasService('agents:can-manage-connectors');
  }

  /**
   * TASK-813 — ask @ax/agents whether this caller may store a credential ON
   * this agent (sign in on it, or save a team key). Same contract as
   * {@link askCanManageConnectors}: `true` / `false` only for an explicit
   * verdict; a rejection or a reply without one THROWS, so a write can tell
   * a fault (5xx) from a refusal (403). Display goes through
   * {@link sharedCredentialsAllowed}.
   */
  async function askCanSetSharedCredential(
    agentId: string,
    actor: { id: string; isAdmin: boolean },
  ): Promise<boolean> {
    const r = await bus.call<AgentsCanSetSharedCredentialInput, AgentsCanSetSharedCredentialOutput>(
      'agents:can-set-shared-credential',
      agentWorkspaceCtx(agentId, actor.id),
      { actor: { userId: actor.id, isAdmin: actor.isAdmin }, agentId },
    );
    if (r?.allowed === true) return true;
    if (r?.allowed === false) return false;
    throw new Error('agents:can-set-shared-credential answered without an allowed verdict');
  }

  /**
   * TASK-813 — may this caller sign in, or add a team key, ON this agent?
   * Display only. Never asked for a personal agent (always false there: its
   * sign-in or key is stored on the agent too, since slice 3, but choosing
   * it is its owners' question — {@link askMayStoreOnAgent} — not a team
   * admin's). Absent or failing → false, logged by error name only — the
   * write asks again and fails closed on its own.
   */
  async function sharedCredentialsAllowed(
    agentId: string,
    teamAgent: boolean,
    actor: { id: string; isAdmin: boolean },
  ): Promise<boolean> {
    if (!teamAgent || !bus.hasService('agents:can-set-shared-credential')) return false;
    try {
      return await askCanSetSharedCredential(agentId, actor);
    } catch (err) {
      initCtx.logger.warn('workspace_connector_can_set_shared_failed', {
        agentId,
        name: err instanceof Error ? err.name : 'unknown',
      });
      return false;
    }
  }

  /**
   * TASK-798 / slice 3 — the setup a `needs-sign-in` row offers THIS caller.
   * A sign-in or key is stored ON the agent (everyone who uses it acts as
   * it), so only someone who may choose the agent's account gets **Sign in
   * again** / **Add key**. Anyone else is told to ask the owner:
   *
   *   - a team agent: an admin of the owning team only (TASK-813,
   *     `sharedCredentials`, not `manageable`: a workspace admin may add a
   *     connector but not choose the team's account);
   *   - a personal agent: one of its owners (TASK-1246). `agents:resolve`
   *     also admits the people it is shared with, and they get `ask-owner`.
   *
   * Display only: the writes ask @ax/agents again ({@link askMayStoreOnAgent},
   * and @ax/mcp-oauth for a sign-in). An agent that says neither keeps the
   * setup the read gave it, as before.
   */
  function setupForCaller(
    setup: AgentConnectorSetup | undefined,
    agent: ResolvedAgent,
    sharedCredentials: boolean,
  ): AgentConnectorSetup | undefined {
    const mayChooseAccount =
      agent.visibility === 'team'
        ? sharedCredentials
        : agent.visibility !== 'personal' || ownsPersonalAgent(agent);
    return (setup === 'sign-in' || setup === 'add-key') && !mayChooseAccount ? 'ask-owner' : setup;
  }

  /**
   * Slice 3 — after a connector leaves an agent, delete the account it had ON
   * that agent: its OAuth sign-in (`mcp-oauth:remove-shared-sign-in` — the
   * agent-scope token AND the agent's reconnect marker, which only
   * @ax/mcp-oauth owns) and, for a per-agent key connector, each key slot at
   * scope `agent`. The refs come from the connector's credential plan, never
   * the client. A shared (company) key is the admin's and is never touched.
   *
   * Resolves `true` only when every delete answered. Never throws: the detach
   * already landed and a leftover row is unreadable without the attachment.
   * Failures are logged by error name only.
   */
  async function removeAgentCredentials(
    ctx: AgentContext,
    agentId: string,
    connectorId: string,
    entry: ConnectorsListEffectiveOutput['connectors'][number],
  ): Promise<boolean> {
    const checks = credentialChecks({
      id: connectorId,
      keyMode: entry.summary?.keyMode,
      capabilities: entry.capabilities,
    });
    const failed = (step: string, err: unknown): false => {
      initCtx.logger.warn('workspace_connector_credential_cleanup_failed', {
        agentId,
        connectorId,
        step,
        name: err instanceof Error ? err.name : 'unknown',
      });
      return false;
    };
    let complete = true;
    if (checks.some((c) => c.signIn)) {
      if (!bus.hasService('mcp-oauth:remove-shared-sign-in')) {
        complete = failed('sign-in-unavailable', undefined);
      } else {
        try {
          await bus.call<McpOauthRemoveSharedSignInInput, McpOauthRemoveSharedSignInOutput>(
            'mcp-oauth:remove-shared-sign-in',
            ctx,
            { agentId, connectorId },
          );
        } catch (err) {
          complete = failed('sign-in', err);
        }
      }
    }
    const keyRefs =
      entry.summary?.keyMode === 'workspace' ? [] : checks.filter((c) => !c.signIn).map((c) => c.ref);
    if (keyRefs.length > 0 && !bus.hasService('credentials:delete')) {
      return failed('key-unavailable', undefined);
    }
    for (const ref of keyRefs) {
      try {
        await bus.call<CredentialsDeleteInput, unknown>('credentials:delete', ctx, {
          scope: 'agent',
          ownerId: agentId,
          ref,
        });
      } catch (err) {
        complete = failed('key', err);
      }
    }
    return complete;
  }

  /**
   * TASK-739 — after a connector leaves an agent, clear what the agent held
   * for it: per-tool overrides under its tool namespaces, and the access the
   * caller approved for it. Resolves `true` only when every step answered.
   * Never throws: the detach already landed, and a leftover row is inert
   * (nothing reaches a connector that is not in the effective set).
   */
  async function clearConnectorLeftovers(
    ctx: AgentContext,
    ownerUserId: string,
    agentId: string,
    connectorId: string,
    toolNamespaces: ReadonlyArray<{ toolNamespace?: unknown }>,
  ): Promise<boolean> {
    let complete = true;
    const prefixes = toolNamespaces
      .map((n) => n?.toolNamespace)
      .filter((ns): ns is string => typeof ns === 'string' && CONNECTOR_TOOL_NAMESPACE_RE.test(ns))
      .map((ns) => `mcp.${ns}.`);
    if (
      prefixes.length > 0 &&
      bus.hasService('tool-policy:list-agent-overrides') &&
      bus.hasService('tool-policy:set-agent-override')
    ) {
      try {
        const out = await bus.call<{ agentId: string }, ToolPolicyListAgentOverridesOutput>(
          'tool-policy:list-agent-overrides',
          ctx,
          { agentId },
        );
        for (const o of Array.isArray(out?.overrides) ? out.overrides : []) {
          const key = o?.toolKey;
          if (typeof key !== 'string' || !prefixes.some((p) => key.startsWith(p))) continue;
          const wrote = await bus.call<
            ToolPolicySetAgentOverrideInput,
            ToolPolicySetAgentOverrideOutput
          >('tool-policy:set-agent-override', ctx, { agentId, toolKey: key, verdict: null });
          if (wrote?.ok !== true) complete = false;
        }
      } catch (err) {
        complete = false;
        initCtx.logger.warn('workspace_connector_remove_overrides_failed', {
          agentId,
          connectorId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (
      bus.hasService('skills:approved-caps-list') &&
      bus.hasService('skills:approved-caps-revoke')
    ) {
      try {
        const out = await bus.call<ApprovedCapsListInput, ApprovedCapsListOutput>(
          'skills:approved-caps-list',
          ctx,
          { ownerUserId, agentId, connectorId },
        );
        for (const cap of Array.isArray(out?.capabilities) ? out.capabilities : []) {
          if (typeof cap?.value !== 'string' || !APPROVED_CAP_KINDS.includes(cap.kind)) {
            complete = false;
            continue;
          }
          const revoked = await bus.call<ApprovedCapsRevokeInput, ApprovedCapsRevokeOutput>(
            'skills:approved-caps-revoke',
            ctx,
            { ownerUserId, agentId, kind: cap.kind, value: cap.value, connectorId },
          );
          // A grant listed a moment ago that did not clear is a miss, not
          // success — the same rule the override step above follows.
          if (revoked?.cleared !== true) complete = false;
        }
      } catch (err) {
        complete = false;
        initCtx.logger.warn('workspace_connector_remove_grants_failed', {
          agentId,
          connectorId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return complete;
  }

  /**
   * TASK-628 — mark each answer with the memories `memory_recall` handed the
   * model for it, and with what it changed in memory (see `memory-used.ts`).
   * Strictly additive: with no receipts
   * producer, a failed read, or a reply of the wrong shape, the thread comes
   * back exactly as built. A chip is a nicety; the transcript is the page.
   */
  async function withMemoryUsed(
    agentId: string,
    userId: string,
    conversationId: string,
    thread: ThreadMessage[],
    turns: readonly TurnRow[],
  ): Promise<ThreadMessage[]> {
    if (!bus.hasService('memory:recall-receipts')) return thread;
    try {
      const reply = parseRecallReceiptsReply(
        await bus.call<{ conversationId: string }, unknown>(
          'memory:recall-receipts',
          agentWorkspaceCtx(agentId, userId),
          { conversationId },
        ),
      );
      if (reply === null) {
        initCtx.logger.warn('workspace_memory_used_reply_malformed', { agentId });
        return thread;
      }
      return attachMemoryUsed(thread, turns, reply.receipts, reply.visibility, reply.changes);
    } catch (err) {
      initCtx.logger.warn('workspace_memory_used_read_failed', {
        agentId,
        error: err instanceof Error ? err.message : String(err),
      });
      return thread;
    }
  }

  /**
   * The `owner` triple `sandbox:read-user-files` keys the per-agent mount off.
   *
   * The mount resolvers read ONLY `agentId`; the rest of the triple is
   * required by the shared `OpenSessionInput['owner']` type and unused on this
   * path, so it is filled from the resolved agent where a field exists and left
   * empty where it does not. It is NOT a synthetic session: this is called
   * only AFTER `agents:resolve` said this user may see this agent, and the
   * agentId that goes in is the one that came back.
   */
  function userFilesOwner(
    agent: ResolvedAgent,
    userId: string,
  ): ReadUserFilesInput['owner'] {
    return {
      userId,
      agentId: agent.id,
      agentConfig: {
        displayName: agent.displayName,
        systemPromptAugment: '',
        allowedTools: agent.allowedTools ?? [],
        mcpConfigIds: agent.mcpConfigIds ?? [],
        model: '',
        runner: '',
      },
    };
  }

  /**
   * The body behind both files routes: authenticate, ACL, validate the
   * path, read, answer.
   *
   * ONE function for the root and the splat because they are one answer with
   * one security order, and the surest way to get a second copy of an ordering
   * wrong is to write it twice.
   *
   * `rawSplat` arrives from `@ax/http-server` VERBATIM — undecoded, slashes
   * intact — so `workspaceFilePath` owns the single decode. `''` means the
   * root and skips the decode entirely: there is nothing to decode, and running
   * a validator over the empty string to get `null` back would turn the root
   * listing into a 400.
   */
  async function readUserFilesPath(
    req: RouteRequest,
    res: RouteResponse,
    rawSplat: string,
  ): Promise<void> {
    const userId = await authOr401(bus, initCtx, req, res);
    if (userId === null) return;
    const agentId = req.params.agentId ?? '';
    if (agentId.length === 0) {
      res.status(400).json({ error: 'missing-agent-id' });
      return;
    }
    // ACL FIRST — see the note on `agentUserFile`. A 400-vs-404 split below
    // this line would be an oracle over an export that holds every tenant.
    const agent = await resolveAgentOr404(bus, initCtx, agentId, userId, res);
    if (agent === null) return;

    let relPath = '';
    if (rawSplat.length > 0) {
      const decoded = workspaceFilePath(rawSplat);
      if (decoded === null) {
        res.status(400).json({ error: 'invalid-path' });
        return;
      }
      relPath = decoded;
    }

    if (!bus.hasService('sandbox:read-user-files')) {
      // No sandbox provider that can read the files. An empty listing here
      // would say "this agent has written nothing", which is a claim about the
      // agent when the truth is a fact about the deployment (H7).
      res.status(503).json({ error: 'user-files-unavailable' });
      return;
    }

    const out = await bus.call<ReadUserFilesInput, ReadUserFilesOutput>(
      'sandbox:read-user-files',
      agentWorkspaceCtx(agentId, userId),
      { owner: userFilesOwner(agent, userId), ...(relPath === '' ? {} : { relPath }) },
    );

    if (out.kind === 'unavailable') {
      // There is no file area for this agent ANYWHERE in this deployment —
      // decided before any path was looked at, so it is the same answer for
      // every path and reports nothing about which ones exist. It used to
      // arrive as `absent` and leave the tab hedging "either your agent wrote
      // nothing or this server keeps nothing, we can't tell which" (TASK-403);
      // now it is the same 503 the missing-service check above returns, which
      // the tab already has an honest sentence for.
      res.status(503).json({ error: 'user-files-unavailable' });
      return;
    }

    if (out.kind === 'absent') {
      // The file area exists and this path is not in it. Still ONE answer for
      // "never written", "since deleted" and "resolved outside your subtree" —
      // that collapse is deliberate, and it is what stops the response code
      // from reporting on paths in someone else's subtree.
      res.status(404).json({ error: 'file-not-found' });
      return;
    }

    const name =
      relPath === ''
        ? ''
        : (fenceLine(basenameOf(relPath), FILE_LABEL_MAX_CHARS) ??
          UNREADABLE_FILE_NAME);

    if (out.kind === 'dir') {
      res.status(200).json({
        kind: 'dir',
        path: relPath,
        name,
        entries: out.entries
          .slice(0, USER_FILES_ENTRIES_MAX)
          .map((e) => toUserFileEntry(relPath, e)),
        truncated: out.entries.length > USER_FILES_ENTRIES_MAX,
      } satisfies AgentUserFilesResponse);
      return;
    }

    res.status(200).json({
      kind: 'file',
      path: relPath,
      name,
      ...decodeFileBody(out.contents),
    } satisfies AgentUserFilesResponse);
  }

  /**
   * THE CHIP ACL (TASK-1012): which file a chat file chip's request may
   * reach, or `null` once it has answered for itself. Its download and its
   * status (TASK-1017) both start here, so the two routes cannot drift apart
   * on who may learn what.
   *
   * Two checks, and both run before the path is looked at:
   *
   *   1. The conversation is the caller's own: `conversations:get-metadata`,
   *      which answers `not-found` for a missing, deleted or foreign row
   *      (and passes on `forbidden` when the conversation's agent is out of
   *      reach).
   *   2. The caller can still reach that conversation's agent:
   *      `resolveAgentOr404`, the Files tab's own gate.
   *
   * The agent ALWAYS comes from the conversation, never from the URL or the
   * block or anything else the browser sent. So the most a forged key can
   * reach is a file this person could already download from that agent's
   * Files tab, and the most a status can tell them is whether it is there.
   *
   * Both checks come before path validation, as in `agentUserFileDownload`:
   * a caller poking at somebody else's conversation gets the same 404 for a
   * malformed key as for a well-formed one. An outage is a 503, never a 404
   * ("we could not check" is not "it isn't yours") and never a 500.
   */
  async function chipFileOr404(
    req: RouteRequest,
    res: RouteResponse,
  ): Promise<{ userId: string; agent: ResolvedAgent; relPath: string } | null> {
    const userId = await authOr401(bus, initCtx, req, res);
    if (userId === null) return null;
    const conversationId = req.params.conversationId ?? '';
    if (conversationId.length === 0) {
      res.status(400).json({ error: 'missing-conversation-id' });
      return null;
    }
    // An optional call (see the manifest): without it there is no way to
    // know whose conversation this is, which is "unavailable", not "absent".
    if (!bus.hasService('conversations:get-metadata')) {
      res.status(503).json({ error: 'agent-unavailable' });
      return null;
    }

    // ACL, half 1: whose conversation, and so which agent's files. The hook
    // decides on the `userId` in its input (the session's), not on the ctx.
    let conversationAgentId: string;
    try {
      const md = await bus.call<
        { conversationId: string; userId: string },
        { agentId: string }
      >('conversations:get-metadata', initCtx, { conversationId, userId });
      conversationAgentId = md.agentId;
    } catch (err) {
      if (isBenignConversationRead(err)) {
        res.status(404).json({ error: 'file-not-found' });
        return null;
      }
      initCtx.logger.warn('workspace_conversation_file_acl_failed', { conversationId, ...errorCodes(err) });
      res.status(503).json({ error: 'agent-unavailable' });
      return null;
    }

    // ACL, half 2: the conversation's agent, never one the request names.
    const agent = await resolveAgentOr404(bus, initCtx, conversationAgentId, userId, res);
    if (agent === null) return null;

    // Only now the key. `workspaceFilePath` decodes the splat exactly once
    // (the chip encoded the whole key once) and refuses the empty root.
    const relPath = workspaceFilePath(req.params['*'] ?? '');
    if (relPath === null) {
      res.status(400).json({ error: 'invalid-path' });
      return null;
    }
    return { userId, agent, relPath };
  }

  /**
   * The Memory tab's two reads, each carrying HOW IT WENT.
   *
   * The human-owned doc (`rules` on the wire) is the agent's Instructions —
   * the standing instructions its people write, an @ax/agents row read with
   * `agents:identity:get` (TASK-989). Nothing else here reads that row.
   *
   * A FAILED read ships no rules doc rather than an empty one. This is the
   * difference between "you have written no Instructions" and "we could not
   * read them", and getting it wrong is destructive: an empty editor over
   * unreadable storage invites the user to type something, press Save, and
   * overwrite Instructions they still have. The UI renders the absent doc as
   * "we are not showing the editor right now", not as a blank box. Same
   * discipline the rest of this surface uses — a zero is a claim.
   *
   * IT USED TO RETURN A BARE `MemoryDoc[]`, and that shape could not say which
   * of three things had happened (TASK-417). `return []` covered both "no
   * memory plugin is loaded on this deployment" and "the read broke", and the
   * tab drew the same two sentences over either — "Nothing yet" about the
   * agent's half, which is a claim, and "try again in a moment" about the
   * human's, which on a deployment with no memory plugin is a promise nothing
   * can keep. `unavailable` and `failed` are now different answers on the wire,
   * so the UI can stop guessing.
   *
   * There used to be a second tier here — the agent's own consolidated docs,
   * read through `memory:learned:read`. Its only provider, @ax/memory-strata,
   * was deleted in TASK-608 and @ax/memory never registered it, so the read
   * went too rather than linger as a branch nothing can reach. The agent's
   * facts have their own surface (`factsAvailable` below).
   *
   * ⚠ Takes the RESOLVED agent, not a bare `agentId`, and that is the whole
   * point of the signature. Since TASK-257 an agent's memory is shared by
   * everyone authorized to reach it, so `agents:resolve` is the only thing
   * standing between a caller and these bytes. A `string` parameter would let
   * a future second caller pass an unvetted id from the URL and never notice;
   * a `ResolvedAgent` can only be obtained from `resolveAgentOr404`, so the
   * gate is enforced by the type rather than by this comment. (Contrast
   * `readActivity`, which still takes a string because `/state` legitimately
   * fans out over an already-ACL'd roster — see its own warning.)
   */
  async function readMemory(agent: ResolvedAgent, userId: string): Promise<AgentMemoryRead> {
    const agentId = agent.id;
    const ctx = agentWorkspaceCtx(agentId, userId);

    let rules: AgentMemoryRead['rules'];
    try {
      const view = await readAgentIdentity(bus, ctx, agentId);
      rules =
        view === 'unavailable'
          ? { status: 'unavailable', doc: null }
          : { status: 'ok', doc: { name: RULES_DOC_NAME, scope: 'rules', body: view.instructions } };
    } catch (err) {
      // By name and code only: an error's message may quote the text.
      initCtx.logger.warn('workspace_instructions_read_failed', {
        agentId,
        name: err instanceof Error ? err.name : typeof err,
        ...(err instanceof PluginError ? { code: err.code } : {}),
      });
      rules = { status: 'failed', doc: null };
    }

    const factsAvailable = bus.hasService('memory:recall');

    // Is the memory engine still learning for THIS user? `memory:status` is
    // optional (gated like every memory hook here), and its reply crossed the
    // bus, so only an exact `'paused'` sets the flag. A failed read omits it —
    // "not known to be paused" — rather than failing the whole workspace read.
    let factsExtractionPaused = false;
    if (factsAvailable && bus.hasService('memory:status')) {
      try {
        const out = await bus.call<MemoryStatusInput, unknown>('memory:status', ctx, {});
        factsExtractionPaused =
          typeof out === 'object' &&
          out !== null &&
          (out as { extraction?: unknown }).extraction === 'paused';
      } catch (err) {
        initCtx.logger.warn('workspace_memory_status_read_failed', {
          agentId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Whose memory it is, off the RESOLVED agent: `'team'` ("shared with
    // everyone who can use it") for a team agent and, since TASK-1248, for a
    // personal agent shared with other people, whose memory @ax/memory shares
    // the same way; `'personal'` for any other personal agent. Omitted when
    // the answer says neither.
    const factsVisibility =
      agent.visibility === 'team' || isSharedPersonalAgent(agent)
        ? ('team' as const)
        : agent.visibility === 'personal'
          ? ('personal' as const)
          : undefined;

    return {
      rules,
      ...(factsAvailable
        ? {
            factsAvailable: true,
            ...(factsVisibility !== undefined ? { factsVisibility } : {}),
            ...(factsExtractionPaused ? { factsExtraction: 'paused' as const } : {}),
          }
        : {}),
    };
  }

  /**
   * Every agent `userId` can use: their own (created or co-owned), their
   * teams', and (TASK-1246) the personal agents merely shared with them, in
   * the hook's order. Read only through {@link listAgents} and
   * {@link listRoster}, which decide what each list shows.
   */
  async function agentsForUser(userId: string): Promise<AgentsListForUserOutput['agents']> {
    // Team agents surface only when we pass the user's teamIds — same read the
    // chat agent picker does, so the workspace roster and the picker agree.
    const teamIds = await listTeamIdsForUser(bus, initCtx, userId);
    const out = await bus.call<AgentsListForUserInput, AgentsListForUserOutput>(
      'agents:list-for-user',
      initCtx,
      { userId, teamIds },
    );
    return out.agents;
  }

  /**
   * The agents `userId` MANAGES: their own (created or co-owned) and their
   * teams'. A personal agent that is only shared with them is left out
   * (`hideAgentsSharedWithMe`), and that is the permanent rule here, not a
   * stopgap (TASK-1247). Its readers: `/route`, whose structural pick must
   * never spend someone else's agent and its connections; `/tasks` and
   * `/tasks/agents`, because routines are their creator's, so an agent only
   * shared with the caller holds none of theirs. `GET /api/chat/agents` keeps
   * the same rule for its own readers. The workspace roster is the one list
   * that shows shared agents: {@link listRoster}.
   */
  async function listAgents(userId: string): Promise<AgentsListForUserOutput['agents']> {
    return hideAgentsSharedWithMe(await agentsForUser(userId));
  }

  /**
   * TASK-1247 — the workspace roster (`GET /api/workspace/state`, the
   * sidebar's agent list): every agent `userId` can use, unfiltered. The
   * agents only shared with them (`agentAccess` says `audience`) come after
   * the rest, and each group keeps the hook's order, so the shell's
   * first-agent fallback still lands on one of their own.
   */
  async function listRoster(userId: string): Promise<AgentsListForUserOutput['agents']> {
    const agents = await agentsForUser(userId);
    const managed: AgentsListForUserOutput['agents'] = [];
    const usedOnly: AgentsListForUserOutput['agents'] = [];
    for (const agent of agents) {
      (agentAccess(agent, userId) === 'audience' ? usedOnly : managed).push(agent);
    }
    return [...managed, ...usedOnly];
  }

  /**
   * Can this caller still reach this agent?
   *
   * `false` means the ACL said no — the agent was deleted, or unshared, or was
   * never theirs. Anything else RETHROWS: "we could not check" is not a no,
   * and rendering it as one would quietly empty someone's queue on the day the
   * agent store hiccups. A queue that says "nothing needs you" when four
   * things do is the failure this surface cannot afford (design H7).
   *
   * The discrimination is on the ERROR CODE, not on the error class, and that
   * detail is load-bearing here. `HookBus.call` wraps every throw a service
   * hook makes in a `PluginError` — code `unknown` — so `instanceof` alone
   * cannot tell a verdict from an outage. `agents:resolve` says `not-found`
   * for an agent that is gone and `forbidden` for one that was never theirs;
   * everything else is a fault. Same test `isBenignConversationRead` makes a
   * few lines up, for the same reason.
   *
   * A per-row read on the DETAIL panel can afford to be blunter — 404 either
   * way, one agent, no list to quietly shorten — which is why
   * `resolveAgentOr404` is not this function.
   */
  async function canReachAgent(agentId: string, userId: string): Promise<boolean> {
    try {
      await bus.call<AgentsResolveInput, AgentsResolveOutput>('agents:resolve', initCtx, {
        agentId,
        userId,
      });
      return true;
    } catch (err) {
      const denied =
        (err instanceof PluginError &&
          (err.code === 'not-found' || err.code === 'forbidden')) ||
        isRejection(err);
      if (!denied) throw err;
      initCtx.logger.warn('workspace_decision_agent_unreachable', {
        agentId,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  /**
   * The read every resolution route starts with: the caller's own decision,
   * with its agent checked, or `null` after the response has been written.
   *
   * `decisions:get` is owner-scoped and answers `null` for a decision that
   * belongs to someone else, which is the same answer it gives for one that
   * does not exist — and that is the point. A 404 rather than a 403 keeps us
   * from telling a foreign caller whether an id is real, which is the house
   * posture everywhere else on this surface.
   *
   * A THROW from the hook is deliberately not caught. It means the read
   * failed, not that the row is missing, and answering 404 would turn "we
   * don't know" into "it isn't there".
   */
  async function loadOwnedDecision(
    req: RouteRequest,
    res: RouteResponse,
    userId: string,
  ): Promise<StoredDecision | null> {
    const decisionId = (req.params.decisionId ?? '').trim();
    if (decisionId.length === 0) {
      res.status(400).json({ error: 'missing-decision-id' });
      return null;
    }
    if (!bus.hasService('decisions:get')) {
      // No decisions plugin means no decisions to resolve. Not an error on our
      // side, and not a 500 — there is simply no such row.
      res.status(404).json({ error: 'decision-not-found' });
      return null;
    }
    const got = await bus.call<DecisionsGetInput, DecisionsGetOutput>(
      'decisions:get',
      initCtx,
      { decisionId, userId },
    );
    if (got.decision === null) {
      res.status(404).json({ error: 'decision-not-found' });
      return null;
    }
    // Owning the decision is not the same as still being able to reach the
    // agent it belongs to, so both gates run.
    const agent = await resolveAgentOr404(
      bus,
      initCtx,
      got.decision.agentId,
      userId,
      res,
    );
    if (agent === null) return null;
    return got.decision;
  }

  /**
   * TASK-278 — bind the scheduled continuation turn as the conversation's
   * live reqId, so the open thread's `GET /api/chat/stream/<id>` resolves.
   *
   * Read-then-bind, both best-effort. The bind is a compare-and-set over the
   * session just read (TASK-1256): if the row no longer names it by then
   * (a newer request bound its own, or the session ended), it stays as it
   * is, logged at info, and this answers null. A
   * missing producer, a dead session
   * (`activeSessionId` null — the agent went away between delivery and this
   * read), or a failed bind answers null: the approval stands either way and
   * the turn runs dark exactly as before. Single attempt, no retry budget —
   * this runs inside the approve POST and the receipt must not wait on it.
   *
   * The ctx is owner-scoped like `agentWorkspaceCtx` below: `bind-session`
   * scopes on `(conversationId, ctx.userId)`, and `initCtx` is the `system`
   * user, which would bind nobody's row. `get-metadata` takes its userId in
   * the input for the same reason `decisions:approve` does.
   */
  async function bindContinuationTurn(
    stored: StoredDecision,
    userId: string,
    streamReqId: string,
  ): Promise<string | null> {
    if (
      !bus.hasService('conversations:get-metadata') ||
      !bus.hasService('conversations:bind-session')
    ) {
      return null;
    }
    try {
      const ownerCtx = makeAgentContext({
        sessionId: 'workspace-approve',
        agentId: stored.agentId,
        userId,
        conversationId: stored.conversationId,
        workspace: initCtx.workspace,
      });
      const md = await bus.call<
        { conversationId: string; userId: string },
        { activeSessionId: string | null }
      >('conversations:get-metadata', ownerCtx, {
        conversationId: stored.conversationId,
        userId,
      });
      if (md.activeSessionId === null) return null;
      try {
        await bus.call(
          'conversations:bind-session',
          ownerCtx,
          {
            conversationId: stored.conversationId,
            sessionId: md.activeSessionId,
            reqId: streamReqId,
            expectedSessionId: md.activeSessionId,
          },
        );
      } catch (err) {
        if (!(err instanceof PluginError && err.code === 'conflict')) throw err;
        // The row no longer names the session just read: a newer request
        // bound its own, or the session ended. The row stays as it is, and
        // this id has nothing to stream under.
        initCtx.logger.info('conversation_bind_kept_newer', {
          site: 'workspace-continuation',
          sessionId: md.activeSessionId,
          decisionId: stored.id,
          conversationId: stored.conversationId,
        });
        return null;
      }
      return streamReqId;
    } catch (err) {
      initCtx.logger.warn('workspace_continuation_bind_failed', {
        decisionId: stored.id,
        conversationId: stored.conversationId,
        err: err instanceof Error ? err : new Error(String(err)),
      });
      return null;
    }
  }

  /**
   * A resolution hook that came back with no row: the decision was there a
   * moment ago and is not now. 404, never a 200 carrying `decision: null` — a
   * 200 that says nothing still looks like an answer, and the client would
   * apply it over the row the person is looking at.
   */
  async function canManageStoredRoutine(stored: StoredDecision, userId: string): Promise<boolean> {
    const schema = stored.call.name === 'routine_create' ? RoutineCreateToolInputSchema : stored.call.name === 'routine_update' ? RoutineUpdateToolInputSchema : null;
    if (stored.ownerUserId !== userId || userId === 'system' || !schema?.safeParse(stored.call.input).success || !bus.hasService('agents:can-manage-routines')) return false;
    try {
      const access = await bus.call<unknown, { allowed: boolean }>('agents:can-manage-routines', agentWorkspaceCtx(stored.agentId, userId), { agentId: stored.agentId });
      return access.allowed === true;
    } catch { return false; }
  }

  /**
   * TASK-932 — which of these conversations are the caller's own task check-ins
   * on this agent, by conversation id. Today's label, never an authorization.
   *
   * Asked as the caller (`agentWorkspaceCtx`), so the hook runs `agents:resolve`
   * itself and answers only for the caller's own tasks. Only ids the contract can
   * take are asked about: a hold outside a conversation is stored with ''
   * (`@ax/decisions`' pre-call), and one such id would refuse the whole batch. At
   * most `ROUTINE_CHECKIN_LOOKUP_MAX_IDS` ids per call.
   *
   * It never holds or fails the queue. Without the hook it asks nothing. After a
   * throw, or past `deadlineMs`, this agent's rows carry no task and a warn line
   * says why: the shape of `tasksForAgent` on the Tasks page.
   */
  async function checkInsForAgent(
    agentId: string,
    userId: string,
    conversationIds: Iterable<string>,
    deadlineMs: number,
  ): Promise<Map<string, CheckInSource>> {
    const ids = [...new Set(conversationIds)].filter((id) => RoutineOpaqueStringSchema.safeParse(id).success);
    if (ids.length === 0 || !bus.hasService('routines:tasks-for-conversations')) return new Map();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    try {
      const batches: string[][] = [];
      for (let i = 0; i < ids.length; i += ROUTINE_CHECKIN_LOOKUP_MAX_IDS) {
        batches.push(ids.slice(i, i + ROUTINE_CHECKIN_LOOKUP_MAX_IDS));
      }
      const read = Promise.all(
        batches.map((batch) =>
          bus.call<RoutineTasksForConversationsInput, RoutineTasksForConversationsOutput>(
            'routines:tasks-for-conversations',
            agentWorkspaceCtx(agentId, userId),
            { agentId, conversationIds: batch },
          ),
        ),
      );
      // After the deadline nobody waits on this read, so its eventual failure is logged here.
      read.catch((err: unknown) => {
        if (!timedOut) return;
        initCtx.logger.warn('workspace_decision_tasks_late_failed', {
          agentId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new Error(`routines:tasks-for-conversations did not answer within ${deadlineMs}ms`));
        }, deadlineMs);
      });
      const answers = await Promise.race([read, deadline]);
      return new Map(
        answers
          .flatMap((out) => out.checkIns)
          .map((c) => [c.conversationId, { routineId: c.routineId, name: c.name }] as const),
      );
    } catch (err) {
      initCtx.logger.warn('workspace_decision_tasks_failed', {
        agentId,
        error: err instanceof Error ? err.message : String(err),
      });
      return new Map();
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /**
   * TASK-932 — the check-in behind each open, unattended row, for rows already past their ACL. One call per
   * agent, in parallel. Every row `carriesCheckIn` refuses is skipped (TASK-933): an attended row is never a
   * check-in, and a resolved row's label would be dropped anyway, so it is never asked about.
   */
  async function checkInsFor(
    rows: readonly StoredDecision[],
    userId: string,
    deadlineMs: number,
  ): Promise<CheckInLabels> {
    const byAgent = new Map<string, Set<string>>();
    for (const d of rows) {
      if (!carriesCheckIn(d)) continue;
      const ids = byAgent.get(d.agentId) ?? new Set<string>();
      ids.add(d.conversationId);
      byAgent.set(d.agentId, ids);
    }
    return new Map(
      await Promise.all(
        [...byAgent].map(
          async ([agentId, ids]) => [agentId, await checkInsForAgent(agentId, userId, ids, deadlineMs)] as const,
        ),
      ),
    );
  }

  /**
   * One row, labelled by the list's own rule but with the one-row deadline: the
   * single read and the three answers. A resolved row's answer asks nothing
   * (`carriesCheckIn`, TASK-933), so an approve or dismiss answer that resolves
   * its row, a refused undo and the undo poll's reads of a receipt never wait on
   * routines; `useDecisionQueue` keeps the label the row already had. An answer
   * that leaves its row open is labelled: the undo answer reopens it, and an
   * approve that tripped the freshness guard comes back `stale`.
   */
  async function projectOwnedDecision(stored: StoredDecision, userId: string): Promise<Decision> {
    return projectDecision(
      stored,
      userId,
      checkInOf(await checkInsFor([stored], userId, DECISION_CHECKIN_ROW_DEADLINE_MS), stored),
    );
  }

  async function projectDecision(stored: StoredDecision, userId: string, checkIn: CheckInSource | null): Promise<Decision> {
    const open = (stored.status === 'pending' || stored.status === 'stale') && Date.parse(stored.expiresAt) > Date.now();
    return toWireDecision(stored, open && await canManageStoredRoutine(stored, userId), checkIn);
  }

  async function resolvedOrGone(
    decision: StoredDecision | null,
    res: RouteResponse,
    userId: string,
  ): Promise<Decision | null> {
    if (decision === null) {
      res.status(404).json({ error: 'decision-not-found' });
      return null;
    }
    return projectOwnedDecision(decision, userId);
  }

  /**
   * The in-thread approval cards for one conversation, oldest first.
   *
   * Each card is a POINTER — a `decisionId` and nothing else. The row itself
   * comes from `GET /api/workspace/decisions`, which the client has already
   * read, so there is exactly one copy of every decision on the page and the
   * thread cannot disagree with the queue about what is still open.
   *
   * A failed read costs the CARDS, not the panel. The decision is still in the
   * queue on its own route, so the person still sees it and can still act;
   * taking the whole detail panel down over this would cost them the
   * transcript as well, to save a card they have another way to reach.
   *
   * But it costs the cards OUT LOUD. The `status` rides back with the messages
   * because a thread that is merely shorter is indistinguishable from a thread
   * with nothing waiting in it, and on this surface those are opposite facts.
   * The two non-`ok` answers are different facts too, so they stay apart:
   *
   *   - `failed` — there is a producer and we could not read it. The panel does
   *     not know whether anything is waiting, and says so.
   *   - `unavailable` — this deployment has no decisions producer, so a
   *     decision cannot exist and an approval-free thread is TRUE. Same
   *     reasoning the queue route already applies when it answers `[]` for a
   *     deployment without the plugin; the panel renders nothing extra.
   */
  async function approvalMessages(
    userId: string,
    agentId: string,
    conversationId: string,
  ): Promise<{
    status: WorkspaceReadStatus;
    messages: ThreadMessage[];
    /** Open holds in this conversation; `null` unless the read was `ok`. */
    live: LiveHolds | null;
  }> {
    if (!bus.hasService('decisions:list')) {
      return { status: 'unavailable', messages: [], live: null };
    }
    try {
      const out = await bus.call<DecisionsListInput, DecisionsListOutput>(
        'decisions:list',
        initCtx,
        { userId, agentId },
      );
      const stamp = (iso: string): number => {
        const t = Date.parse(iso);
        return Number.isNaN(t) ? 0 : t;
      };
      const open = (out.decisions ?? []).filter(
        (d) => d.conversationId === conversationId && isOpenDecision(d),
      );
      // Open holds remain unbounded; the bounded history adds durable outcomes.
      const history = bus.hasService('decisions:recent-for-conversation')
        ? await bus.call<{ userId: string; agentId: string; conversationId: string }, DecisionsListOutput>(
          'decisions:recent-for-conversation', agentWorkspaceCtx(agentId, userId), { userId, agentId, conversationId })
        : { decisions: [] };
      const rows = new Map([...history.decisions, ...open].filter(d => d.ownerUserId === userId && d.agentId === agentId && d.conversationId === conversationId).map(d => [d.id,d]));
      return {
        status: 'ok',
        messages: [...rows.values()]
          .sort((a, b) => stamp(a.createdAt) - stamp(b.createdAt))
          .map((d) => ({ kind: 'approval', id: `decision-${d.id}`, decisionId: d.id })),
        live: {
          callIds: new Set(open.map((d) => d.call.id)),
          toolNames: new Set(open.map((d) => d.call.name)),
        },
      };
    } catch (err) {
      initCtx.logger.warn('workspace_thread_decisions_failed', {
        agentId,
        error: err instanceof Error ? err.message : String(err),
      });
      return { status: 'failed', messages: [], live: null };
    }
  }

  // --- the rail (design §4, AW-14) ---------------------------------------

  /**
   * "Right now" — one short phrase, a real counter, and a start time.
   *
   * `agent-activity:get` HAS NO ACL: it answers for whatever `agentId` it is
   * handed, and says so on its own registration. It is read only through
   * {@link activityFor}, whose every caller has already been through
   * `agents:resolve` or `agents:list-for-user`, which is the check — see the
   * three call sites (`/state`, the agent view, the rail).
   *
   * The phrase is fenced again here even though @ax/agent-activity already
   * fences it. It is a duck-typed hook: an alternate impl (a runner-step
   * stream, a headless deployment answering null) is not bound by the current
   * one's care, and this is the trust boundary.
   */
  async function readActivity(agentId: string): Promise<AgentRailData['activity']> {
    if (!bus.hasService('agent-activity:get')) {
      return { status: 'unavailable', activity: null };
    }
    try {
      const out = await bus.call<AgentActivityGetInput, AgentActivityGetOutput>(
        'agent-activity:get',
        initCtx,
        { agentId },
      );
      return { status: 'ok', activity: toRailActivity(out.activity) };
    } catch (err) {
      initCtx.logger.warn('workspace_rail_activity_failed', {
        agentId,
        error: err instanceof Error ? err.message : String(err),
      });
      return { status: 'failed', activity: null };
    }
  }

  /**
   * TASK-1247 — "Right now" for THIS caller. Someone a personal agent is only
   * shared with (`agentAccess` says `audience`) gets `{ status: 'ok',
   * activity: null }`, which reads as resting, and `agent-activity:get` is
   * never asked. Everyone else gets {@link readActivity}.
   *
   * The activity record is the AGENT's, not a person's: it describes whatever
   * the agent is doing for anyone, its owners' own conversations included,
   * which the people it is shared with can't otherwise see. On an agent shared
   * with Everyone it would put the owner's work in every colleague's Today
   * strip. A team agent's members still see it, as before: the team owns it.
   *
   * `agent` must be an answer from `agents:resolve` or `agents:list-for-user`
   * asked about `userId`: those are the ACL, and its `isOwner` is the only
   * thing that says who the caller is to it.
   */
  async function activityFor(
    agent: { id: string } & StandingFields,
    userId: string,
  ): Promise<AgentRailData['activity']> {
    if (agentAccess(agent, userId) === 'audience') return { status: 'ok', activity: null };
    return readActivity(agent.id);
  }

  /**
   * "What it may do alone" — the security claim, from three producers.
   *
   *   1. `tool-policy:list-capabilities` — the described rows. Each one's
   *      sentence is authored ON the rule that enforces it, so the two cannot
   *      drift.
   *   2. the tool catalog, for everything a rule does NOT describe: an MCP
   *      tool becomes a mechanical row, anything else an unmapped one. Omitting
   *      them would be the H4 failure — a row that is not there reads as "it
   *      cannot do that".
   *   3. the agent's own tool scope, which decides which catalog entries the
   *      agent can actually see, and whether it is restricted at all.
   */
  async function readPermissions(
    agent: ResolvedAgent,
  ): Promise<AgentRailData['permissions']> {
    const scope = toolScopeOf(agent);
    if (!bus.hasService('tool-policy:list-capabilities')) {
      return {
        status: 'unavailable',
        rows: [],
        incomplete: true,
        unrestrictedTools: scope.unrestricted,
      };
    }

    // THE CATALOG IS READ FIRST, and the order is load-bearing. The rule table
    // is GLOBAL — it describes what the product enforces, not what this agent
    // is wired to reach — so an agent scoped to `['Read']` would otherwise be
    // told "Can search the web — on its own", a false ALLOW claim on the
    // blast-radius surface. Only the catalog can say which tools exist, and
    // only the agent's scope can say which of them it sees; subtracting the two
    // here is what lets the policy plugin drop the reach claims that are not
    // this agent's. See `outOfReach`.
    const catalog = await catalogPermissions(agent, scope);

    // THE SECOND ASK of `tool-policy:list-capabilities` in one render, and it
    // is deliberate rather than an oversight, so here is the trade.
    //
    // The two asks are different questions: this one wants the display ROWS,
    // filtered by `outOfReach`; the catalog half's wants COVERAGE — which tools
    // some rule speaks for on EVERY call — which it needs before it can decide
    // which catalog entries still want a row of their own. The catalog half computes
    // `outOfReach` before it asks, so it COULD have passed it, taken these rows
    // too, and saved a call. It does not, because that would move the
    // described-rows read inside the catalog half and merge two failure states
    // this pair keeps separable — "the tool catalog half broke" and "the rule
    // table would not answer" become one catch, on the surface where telling
    // one unreadable thing from another is the entire job. The hook is a pure
    // read over an immutable in-memory table, so the second ask costs a map
    // over a few dozen rules.
    let described: PermissionRow[];
    try {
      const out = await bus.call<
        ToolPolicyListCapabilitiesInput,
        ToolPolicyListCapabilitiesOutput
      >('tool-policy:list-capabilities', initCtx, {
        agentId: agent.id,
        outOfReach: catalog.outOfReach,
      });
      described = (out.rows ?? []).map(toWirePermission);
    } catch (err) {
      initCtx.logger.warn('workspace_rail_policy_failed', {
        agentId: agent.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return {
        status: 'failed',
        rows: [],
        incomplete: true,
        unrestrictedTools: scope.unrestricted,
      };
    }

    return {
      // A producer of the catalog half that THREW makes this `failed`, not an
      // `ok` list with a footnote — TASK-284, the same shape TASK-264 fixed in
      // `readGrants`. `incomplete` renders under the headline and the headline
      // is the claim. It matters less here than it did there, because this
      // section's empty state already refuses to make one ("we can't tell you —
      // not that there isn't any"), but the status was still wrong and a copy
      // change would re-arm it.
      //
      // The described rows go with it even though each is individually true,
      // for the same reason `readGrants` drops its partial rows: the rail gates
      // on `status`, so this costs nothing today, and a next consumer that read
      // `rows` without reading `status` would render a short list under a
      // failure and turn it back into a claim.
      status: catalog.failed ? 'failed' : 'ok',
      rows: catalog.failed ? [] : byVerdict([...described, ...catalog.rows]),
      incomplete: catalog.incomplete,
      unrestrictedTools: scope.unrestricted,
    };
  }

  /**
   * The catalog half: every tool this agent can see that no rule describes.
   *
   * Three producers, and each one's failure is tracked separately (`failed` on
   * `CatalogPermissions`) rather than folded into one flag between them.
   *
   *   1. `tool:list` — which tools exist. Also the only thing that can prove a
   *      tool is out of this agent's reach.
   *   2. `tool-policy:list-capabilities` — which of them the rule table already
   *      describes COMPLETELY, so this half never has to invent a call to find
   *      out.
   *   3. `tool-policy:evaluate` — the base verdict for the ones it does not,
   *      which is the policy plugin's to state and not ours to assume.
   *
   * WHY COVERAGE IS ASKED FOR RATHER THAN DERIVED, because this is the security
   * bug this function had (TASK-267). It used to call `evaluate` with
   * `{ name, input: {} }` and read `ruleId !== null` to mean "a rule already
   * describes this tool". An empty input is not a neutral default — it is a
   * fabricated argument set, and reading a rule's IDENTITY off an answer about
   * a call nobody is making is reading the wrong thing. A rule whose predicate
   * reads the call's arguments could never match it, so its tool came back
   * "unruled" and got a second, mechanical row asserting the unconditional
   * verdict — "Can use `delete_file` — on its own" standing beside the
   * described row that says it sometimes asks first. Two rows, one tool, and
   * the louder of the two was the invented one.
   *
   * THE MIRROR-IMAGE MISTAKE, which the first cut of this fix made and review
   * caught. Skipping every tool the table merely NAMES silences a tool named
   * only by conditional rules: the rail then says "asks you first, in some
   * cases" and never states what the other calls do, which is run on their own.
   * A reader completes an unstated complement with the safer guess, so silence
   * there understates reach — the direction design H4 says never to be wrong
   * in. Hence `fullyDescribedTools`, which counts a tool as accounted for only
   * when some rule speaks for EVERY call; a `when`-only tool gets both truths,
   * its conditional described row and a base row of its own.
   *
   * `evaluate`'s empty input is honest for exactly the tools that reach it, and
   * the reason is structural rather than a convention: a `PredicateSpec`
   * matches only an own property holding a primitive, so an input with no own
   * properties matches no predicate that exists or could be written. The answer
   * is the table's fall-through verdict — what happens to every call the
   * predicates miss — which is the claim the base row makes.
   */
  async function catalogPermissions(
    agent: ResolvedAgent,
    scope: AgentToolScope,
  ): Promise<CatalogPermissions> {
    // Without the evaluator we can neither name a verdict nor tell which tools
    // a rule already covers. Guessing either would put a made-up security claim
    // on the surface, so we say the list is incomplete instead.
    //
    // NOT `failed`: no producer here was asked and none broke. This deployment
    // does not load one, which is a different fact and the caller's `status`
    // has one slot — spending it here would hide the described rows, which were
    // read and are true. `incomplete` is what says the rest is unknown.
    //
    // `outOfReach` is EMPTY on every early return here, which is the
    // overstating direction on purpose: with no catalog we have proved nothing
    // about what this agent cannot reach, so we drop no reach claim and the
    // caller says the list may be incomplete.
    if (!bus.hasService('tool:list') || !bus.hasService('tool-policy:evaluate')) {
      return { rows: [], failed: false, incomplete: true, outOfReach: [] };
    }

    let tools: ToolCatalogEntry[];
    try {
      const out = await bus.call<Record<string, never>, ToolListOutput>(
        'tool:list',
        initCtx,
        {},
      );
      tools = out.tools ?? [];
    } catch (err) {
      initCtx.logger.warn('workspace_rail_catalog_failed', {
        agentId: agent.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return { rows: [], failed: true, incomplete: true, outOfReach: [] };
    }

    /*
      PASS 1 — the scope subtraction, and nothing else. Pure: no bus, no policy.
      Which tools exist and which of them this agent can see are both catalog
      facts, and keeping them in their own pass means the policy reads below
      face a settled list, rather than one loop deciding scope, coverage and
      verdicts at once.
    */
    const inScope: Array<{ tool: ToolCatalogEntry; name: string }> = [];
    const outOfReach: string[] = [];
    /*
      Every name the catalog holds, in or out of this agent's scope. The
      not-installed subtraction below needs "does this deployment have that tool
      AT ALL", which is a different question from `inScope` and has a different
      answer for a host tool the agent is not allowed to call.
    */
    const registered = new Set<string>();
    for (const tool of tools) {
      const name = typeof tool?.name === 'string' ? tool.name : '';
      if (name.length === 0) continue;
      registered.add(name);
      if (!inAgentScope(name, scope)) {
        /*
          PROVED unreachable: the host registers this tool and this agent's
          scope excludes it, by the same rule the dispatcher applies. A rule
          describing it must not claim this agent can do it.

          Only a HOST-CATALOG tool lands here, and that limit is deliberate. A
          sandbox built-in (`Bash`, `Read`, …) is registered by the RUNNER, not
          by this catalog — the aisdk runner ships its six regardless of
          `allowedTools` — so its absence from the catalog proves nothing and it
          is never subtracted. Overstating is the survivable direction; guessing
          a sandbox tool away is not.
        */
        outOfReach.push(name);
        continue;
      }
      inScope.push({ tool, name });
    }

    // The coverage read. `tool-policy:list-capabilities` is registered — the
    // caller's own guard above returned `unavailable` otherwise — so a throw
    // here is a real failure of a producer that answers for the whole half, not
    // an absent one. We cannot bound what we would be missing, so the section
    // fails rather than shipping a list that re-describes every ruled tool as
    // an undescribed one.
    //
    // `outOfReach` still rides out: the catalog read succeeded, so those tools
    // ARE proved unreachable, and it is the caller's business what it does with
    // a proof from a half that failed elsewhere.
    let fullyDescribed: Set<string>;
    let hostProvided: string[];
    try {
      const out = await bus.call<
        ToolPolicyListCapabilitiesInput,
        ToolPolicyListCapabilitiesOutput
      >('tool-policy:list-capabilities', initCtx, { agentId: agent.id });
      // Re-checked rather than trusted, like every other duck-typed answer on
      // this surface. An impl registered without a `returns` schema can answer
      // without the field, and reading that as "nothing is described" is the
      // exact overstatement this read exists to prevent — so it is a failed
      // read instead.
      if (!Array.isArray(out.fullyDescribedTools)) {
        throw new Error(
          'tool-policy:list-capabilities answered without fullyDescribedTools',
        );
      }
      // Same posture, pointing the other way. A missing `hostProvidedTools`
      // reads as "no rule in this table names a tool a plugin provides", which
      // makes the subtraction below a no-op and puts the TASK-416 false ALLOW
      // back on the surface — quietly, and under a green test suite. Fail the
      // read instead.
      if (!Array.isArray(out.hostProvidedTools)) {
        throw new Error(
          'tool-policy:list-capabilities answered without hostProvidedTools',
        );
      }
      fullyDescribed = new Set(
        out.fullyDescribedTools.filter((name): name is string => typeof name === 'string'),
      );
      hostProvided = out.hostProvidedTools.filter(
        (name): name is string => typeof name === 'string',
      );
    } catch (err) {
      initCtx.logger.warn('workspace_rail_coverage_failed', {
        agentId: agent.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return { rows: [], failed: true, incomplete: true, outOfReach };
    }

    /*
      THE NOT-INSTALLED SUBTRACTION — the second half of `outOfReach`, and it
      sits between the two passes because it needs both halves: the catalog
      (which tools exist here) and the table (which of the tools it names come
      from a host plugin).

      THE BUG THIS CLOSES (TASK-416, off the TASK-357 walk). PASS 1 can only
      ever name tools it WALKED, and it walks the catalog — so a rule naming a
      tool whose plugin never loaded had nothing to be subtracted from. Its row
      sailed through and rendered as a live ALLOW under a heading that promises
      to describe what is installed today. The walk found the rail advertising
      `memory_search`, `memory_note`, `web_search` and `web_extract` on a
      deployment that loads neither a memory plugin nor @ax/web-tools, with
      the agent contradicting its own rail in conversation.

      WHY THE TABLE HAS TO SAY WHICH TOOLS ARE HOST-PROVIDED, rather than this
      pass simply subtracting every ruled tool the catalog lacks. That would
      silence the SANDBOX SIX — `Bash`, `Read`, `Write`, `Edit`, `Glob`, `Grep`
      are registered by the RUNNER and never appear in this catalog, so their
      absence proves nothing. A row that is not there reads as "it cannot do
      that", and saying that about `Bash` understates reach on the blast-radius
      surface, which is the one direction design H4 forbids. `hostProvidedTools`
      names only the tools whose absence is decisive, so the mistake is not
      expressible here.

      OMIT, NOT "SHOW AS UNAVAILABLE" — the presentation decision, recorded
      where it is enforced. Both are honest; they say different things. This
      list's own rule is that a missing row reads as "it cannot do that", which
      for an uninstalled tool is exactly TRUE — so omission cannot mislead in
      the forbidden direction, and it is what the identical scope subtraction
      above already does with a proof of the same strength. A greyed
      "not installed here" row would instead seat a NON-capability inside the
      capability list, where a skim-reader collects it as reach, and it would
      cut across the verdict grouping the list is read by. The section still
      cannot render as a bare empty list: `status` separates "no producer" from
      "the read failed", and a zero-row `ok` says "we can't tell you — not that
      there isn't any" rather than "there is nothing".

      A DENY ROW SURVIVES THIS, because the drop happens in @ax/tool-policy's
      `applyReach`, which subtracts only `allow` and `hold`. "Cannot start a
      hidden helper agent" stays true for a tool nobody installed, and it is
      reassurance rather than reach.

      THIS SUBTRACTION NEEDS THE UNFILTERED CATALOG, and that is a real
      dependency rather than a stylistic note — it is the one place on this
      surface where a SHORT `tool:list` would cost the reader a true row.
      Everything else here treats a short catalog as "we proved less", the
      overstating direction; this reads a missing name as "not installed" and
      DROPS the row, so a narrowed list would understate reach.

      It holds because of who is asking. `tool:list` narrows per session (see
      @ax/mcp-client's dispatcher), and the caller here is `initCtx` — a system
      context whose `sessionId` is `'init'` and belongs to no session, so
      `session:get-config` rejects `unknown-session` and the dispatcher passes
      the whole catalog through. That pass-through is pinned by
      `@ax/mcp-client`'s `list-with-agent-scope.test.ts` ("passes everything
      through on unknown-session reject"), not by this file. If the rail ever
      asks `tool:list` from a real session's context, this loop has to be
      re-examined before that change lands.
    */
    for (const name of hostProvided) {
      if (!registered.has(name)) outOfReach.push(name);
    }

    /*
      PASS 2 — a row for every in-scope tool no described row fully accounts
      for. A tool with an unconditional rule is skipped: that rule's row is
      authored on the thing that enforces it, it speaks for every call, and a
      mechanical row beside it would be two claims about one tool.

      A tool named ONLY by conditional rules is NOT skipped, and that is the
      point of `fullyDescribedTools`. Its described rows cover the calls their
      predicates catch; this row covers the rest, which is the reach a reader
      would otherwise have to infer from silence.
    */
    const rows: PermissionRow[] = [];
    let incomplete = false;
    for (const { tool, name } of inScope) {
      if (fullyDescribed.has(name)) continue;

      let verdict: CapabilityVerdict;
      // Hoisted out of the `try` for the same reason `verdict` is: `ev` dies
      // with the block, and the `catch` below abandons the row rather than
      // falling through, so there is no path that reads either one unassigned.
      // Held RAW — it earns its type at the row, where the allow-list runs.
      let rawEffect: unknown;
      try {
        const ev = await bus.call<ToolPolicyEvaluateInput, ToolPolicyEvaluateOutput>(
          'tool-policy:evaluate',
          initCtx,
          // The empty input is not a stand-in for a real call's arguments —
          // it is the one input that no predicate can match, because a
          // `PredicateSpec` needs an own property holding a primitive and this
          // has none. So the answer is precisely the table's fall-through
          // verdict: what this tool does on every call the predicates miss,
          // which is the claim this row is about to make.
          { call: { name, input: {} }, agentId: agent.id },
        );
        verdict = ev.verdict;
        rawEffect = ev.effect;
      } catch (err) {
        // One unreadable tool costs us that row, and the list says so. It never
        // costs us the other rows, and it is never quietly dropped.
        //
        // Deliberately not `failed`, unlike the two producers above, and the
        // difference is what the reader can do with it. A wholesale producer
        // failure leaves us unable to bound what is missing; this is one named
        // tool out of a list we otherwise read completely, and `incomplete`
        // already tells the reader in so many words that the list may be short.
        // Failing the section over it would replace a mostly-true list with
        // nothing, which costs them more than it protects them.
        incomplete = true;
        initCtx.logger.warn('workspace_rail_evaluate_failed', {
          agentId: agent.id,
          error: err instanceof Error ? err.message : String(err),
        });
        continue;
      }

      const mcp = parseMcpToolName(name);
      const label = fenceLine(name, RAIL_LABEL_MAX_CHARS);
      if (label === null) {
        incomplete = true;
        continue;
      }
      rows.push({
        verdict,
        // Never our words for a row we cannot describe. The empty string is
        // the contract, not an oversight. It holds for a `when`-only tool too:
        // its authored clause describes the CONDITIONAL case and would be a
        // false label on the base row beside it.

        capability: '',
        source: mcp === null ? `tool:${name}` : `mcp:${name}`,
        provenance: mcp === null ? 'unmapped' : 'mcp',
        described: false,
        // Always false, including for a `when`-only tool. This row is the
        // UNCONDITIONAL half — the fall-through verdict that applies whenever
        // the predicates miss — and marking it "in some cases" would qualify
        // the one claim here that has no condition on it.
        conditional: false,
        // WHAT THE TABLE SAYS THIS CALL DOES IN THE WORLD — the evaluator's
        // answer for the fall-through call, filtered per member. Read off the
        // hook since TASK-383; it was hardcoded `[]` before, and that hardcode
        // was a claim this site had no standing to make.
        //
        // The row covers two kinds of tool and the field means a different
        // thing for each, which is why it cannot be a constant:
        //
        //   - A TOOL NO RULE NAMES (unmapped, MCP, a third party's). Nobody has
        //     classified its effects, so there is nothing to union and this
        //     stays `[]` — the unclassified spelling, and the honest one: the
        //     row's mechanical shape already says we cannot tell the reader
        //     what this tool does. We never invent a member from the tool's
        //     name. `send_email` is a string, not evidence.
        //   - A TOOL NAMED ONLY BY `when`-PREDICATED RULES. This is its base
        //     row — the unconditional half, covering every call the predicates
        //     miss — and it is where the hardcode lied. `evaluate` is asked
        //     with `{}`, which by construction no `PredicateSpec` matches, so
        //     no rule answers and the fall-through hands back the UNION, in
        //     table order, of the effects every rule naming this tool declared.
        //
        // The union is the right thing to render because a predicate gates the
        // VERDICT, not what the call does in the world: a call that slips past
        // `when: { field: 'url', equals: … }` still spends the money and still
        // hands the URL to somebody else. Rendering silence beside it would
        // UNDERSTATE reach, the one direction design H4 forbids — which is
        // precisely the failure the old comment here described as a live gap.
        //
        // It cannot over-claim either, because the union branch only fires
        // where a rule exists and none spoke. A tool with a broad rule is
        // matched by it, is therefore fully described, and never reaches this
        // loop at all — so `Bash` cannot be marked outward on the strength of a
        // `curl`-predicated sibling.
        //
        // `described: false` beside a NON-EMPTY set is not a contradiction. We
        // cannot say what this tool does in OUR words; the table can still say
        // it costs money. `PermissionLine` draws the badges outside both of its
        // `described` branches for exactly that reason.
        //
        // Still filtered, because this is still the trust boundary: the answer
        // arrives as a duck-typed `unknown`, and `toWireEffects` is what turns
        // it into claims this surface can render — a non-array lands as `[]`
        // rather than being coerced (a bare `'spends'` is iterable, and
        // spreading it would put six invented members on the wire), an unknown
        // member falls on the floor while its true siblings survive, and the
        // rule's declared order is preserved.
        effect: toWireEffects(rawEffect),
        mechanicalLabel: label,
        // The vendor's own prose, for MCP tools only, and only as attributed
        // evidence. A native tool's `description` is written to steer an LLM
        // and is not a description of reach, so it is dropped rather than
        // promoted into a claim.
        theirDescription:
          mcp === null ? null : fenceLine(tool.description, RAIL_DESCRIPTION_MAX_CHARS),
        theirName: mcp === null ? null : fenceLine(mcp.serverId, RAIL_LABEL_MAX_CHARS),
      });
    }
    return { rows, failed: false, incomplete, outOfReach };
  }

  /**
   * TASK-1212 — may this reader take this agent's allowed sites back? Display
   * only, like the helper it leans on.
   *
   * A site is the AGENT's: on a team agent one Remove takes it away from every
   * member, and `host-grants:revoke` checks no ACL. One of a personal agent's
   * owners may, without asking anything more ({@link ownsPersonalAgent}:
   * TASK-1246 — agents:resolve also admits the people it is shared with, so
   * "personal" alone no longer says "owner"). Anyone else — someone a personal
   * agent is shared with, a team agent's member, or a reader of an agent whose
   * visibility we were not told — takes the rule its connectors' Remove
   * already uses, `agents:can-manage-connectors` asked as the person: one rule
   * for one settings page. Fails closed through {@link connectorsManageable}.
   * The revoke route asks again, and there a fault is not reported as a "no".
   */
  async function sitesRemovable(
    agent: ResolvedAgent,
    actor: { id: string; isAdmin: boolean },
  ): Promise<boolean> {
    if (!bus.hasService('host-grants:revoke')) return false;
    if (ownsPersonalAgent(agent)) return true;
    return connectorsManageable(agent.id, actor);
  }

  /**
   * "Granted by you" — design §4.3.4.
   *
   * Two records, one group. `@ax/host-grants` holds the sites this agent may
   * always reach; `@ax/skills`' approved-capability wall holds everything a
   * person approved at a skill's or a connection's install gate. Both are
   * things somebody did on purpose and has probably forgotten, which is the
   * whole reason they are separated from the built-in rules.
   *
   * The sites are the AGENT's (TASK-1212). On a team agent that is every
   * site anybody on the team allowed, because every member's runs reach each
   * one, so every member is shown them all (H4: never understate reach) and
   * `shared` says whose group it is. A personal agent shared with other
   * people follows the same rule (TASK-1248): anyone it is shared with may
   * keep a site for it, so its group is `shared` too. Only the agent's
   * managers get a Revoke ({@link sitesRemovable}): a team agent's admins, a
   * personal agent's owners. The wall's rows stay the reader's own.
   *
   * The wall's store is keyed by SUBJECT and has no "list them all" read, so we
   * ask once per skill and once per connection this agent carries.
   */
  async function readGrants(
    actor: { id: string; isAdmin: boolean },
    agent: ResolvedAgent,
  ): Promise<AgentRailData['grants']> {
    const shared = agent.visibility === 'team' || isSharedPersonalAgent(agent);
    const hasSites = bus.hasService('host-grants:list');
    const hasWall = bus.hasService('skills:approved-caps-list');
    if (!hasSites && !hasWall) {
      return { status: 'unavailable', rows: [], incomplete: false, shared };
    }

    const rows: GrantRow[] = [];
    let incomplete = false;
    // Set by any producer that THREW. It is deliberately not "did anything
    // read": a section with two producers had one flag between them, so a
    // vacuous success on one half could speak for a failure on the other.
    let failed = false;

    if (hasSites) {
      try {
        // The agent alone is the key: no reader's id, so no reader is shown a
        // list narrower than what the agent actually reaches.
        const out = await bus.call<HostGrantsListInput, HostGrantsListOutput>(
          'host-grants:list',
          initCtx,
          { agentId: agent.id },
        );
        const sites: Array<{ host: string; label: string; grantedAt: string | null }> = [];
        for (const row of out.hosts ?? []) {
          const label = fenceLine(row?.host, RAIL_LABEL_MAX_CHARS);
          if (label === null) {
            incomplete = true;
            continue;
          }
          sites.push({ host: row.host, label, grantedAt: isoOrNull(row?.grantedAt) });
        }
        // Asked only when there is a site to offer the control on. It never
        // throws: an answer it can't get hides the control, and the sites
        // above were still read fine.
        const revocable = sites.length > 0 && (await sitesRemovable(agent, actor));
        for (const site of sites) {
          rows.push({
            ref: { grant: 'site', host: site.host },
            verdict: 'allow',
            action: GRANT_ACTION.host,
            label: site.label,
            source: `grant:${site.label}`,
            provenance: 'grant',
            grantedAt: site.grantedAt,
            grantedFor: null,
            revocable,
          });
        }
      } catch (err) {
        failed = true;
        incomplete = true;
        initCtx.logger.warn('workspace_rail_site_grants_failed', {
          agentId: agent.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (hasWall) {
      const revocable = bus.hasService('skills:approved-caps-revoke');
      const subjects: Array<{ kind: 'skill' | 'connection'; id: string }> = [
        ...(agent.skillAttachments ?? [])
          .map((a) => a?.skillId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0)
          .map((id) => ({ kind: 'skill' as const, id })),
        ...(agent.connectorAttachments ?? [])
          .filter((id): id is string => typeof id === 'string' && id.length > 0)
          .map((id) => ({ kind: 'connection' as const, id })),
      ];
      // Zero subjects means the loop below never runs, and that is the end of
      // it: nothing asked, nothing thrown, nothing claimed. It used to mark the
      // whole SECTION successfully read, which is the defect TASK-264 fixes —
      // the wall's vacuous success spoke for the site read above it.
      for (const subject of subjects) {
        try {
          const out = await bus.call<ApprovedCapsListInput, ApprovedCapsListOutput>(
            'skills:approved-caps-list',
            initCtx,
            {
              ownerUserId: actor.id,
              agentId: agent.id,
              ...(subject.kind === 'skill'
                ? { skillId: subject.id }
                : { connectorId: subject.id }),
            },
          );
          for (const cap of out.capabilities ?? []) {
            if (!APPROVED_CAP_KINDS.includes(cap?.kind)) {
              // A kind we have no authored phrase for. Counting it as a gap is
              // the honest move: we know reach was granted and cannot name it.
              incomplete = true;
              continue;
            }
            const label = fenceLine(cap.value, RAIL_LABEL_MAX_CHARS);
            const forId = fenceLine(subject.id, RAIL_LABEL_MAX_CHARS);
            if (label === null) {
              incomplete = true;
              continue;
            }
            rows.push({
              ref: {
                grant: 'approved-capability',
                capKind: cap.kind,
                value: cap.value,
                skillId: subject.kind === 'skill' ? subject.id : null,
                connectorId: subject.kind === 'connection' ? subject.id : null,
              },
              verdict: 'allow',
              action: GRANT_ACTION[cap.kind],
              label,
              source: `grant:${cap.kind}:${label}`,
              provenance: 'grant',
              grantedAt: null,
              grantedFor: forId === null ? null : { kind: subject.kind, id: forId },
              revocable,
            });
          }
        } catch (err) {
          failed = true;
          incomplete = true;
          initCtx.logger.warn('workspace_rail_wall_grants_failed', {
            agentId: agent.id,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    return {
      // ANY producer that threw makes this `failed`, not an empty-or-short
      // list: "you have granted this agent nothing" (or "…only these") is a
      // claim we cannot make from a read that broke. H7 — "we don't know" must
      // never render as "there is nothing here".
      //
      // The partial rows go with it, even though each one is individually
      // true. The rail already gates on `status`, so this costs nothing today;
      // it is here so that the NEXT consumer — a second surface, a snapshot,
      // anything reading `rows` without reading `status` — cannot render a
      // short list under a failure and turn it back into a claim. Same
      // discipline as `readPermissions`, which drops its catalog rows when the
      // policy read fails.
      status: failed ? 'failed' : 'ok',
      rows: failed ? [] : dedupeGrants(rows),
      incomplete,
      shared,
    };
  }

  /**
   * "This week" — design §4.4.
   *
   * ONE row ships. The other two in the design's table have no source, and the
   * plan is explicit that a missing row is honest while a fabricated number is
   * not:
   *
   *   - *Handled on its own* — "tool calls with verdict `allow`, in window".
   *     Nothing in the system counts tool calls. There is no event store behind
   *     `tool:pre-call`, and inventing one is not this card.
   *   - *You overruled it* — "Decisions dismissed + executions undone". The
   *     dismissals are countable. The UNDOs are not: `decisions:undo` restores
   *     the row to `pending` and clears `resolved_at`, so an undone decision is
   *     indistinguishable from one that was never resolved. Shipping the
   *     dismissal half under a label whose written definition includes undos is
   *     precisely the drift §4.4's table exists to prevent, so the row waits
   *     for a real source.
   *
   * Building either producer was considered and declined — TASK-265. Both
   * rows stay hidden until something real counts them; the undo trace the
   * second would have needed was rejected outright.
   *
   * `windowDays` rides the wire beside the rows and NOTHING RENDERS IT — the
   * period is baked into the surviving row's `definition` sentence, which is
   * where §4.4 wants it. It is kept anyway, and since TASK-266 it is no longer
   * decorative: it is the parameter this function turns into the `since` it
   * asks `decisions:count` for, so the field and the number now provably
   * describe the same window. A second reader of this payload gets the period
   * in a form it does not have to parse out of English.
   */
  async function readCounters(
    userId: string,
    agentId: string,
  ): Promise<AgentRailData['counters']> {
    if (!bus.hasService('decisions:count')) {
      return {
        status: 'unavailable',
        rows: [],
        windowDays: COUNTER_WINDOW_DAYS,
      };
    }
    const since = new Date(
      now().getTime() - COUNTER_WINDOW_DAYS * 24 * 60 * 60 * 1000,
    ).toISOString();
    let value: number;
    try {
      // ONE question (TASK-266). This used to be a walk of all seven decision
      // statuses, because `decisions:list` takes one exact status at a time —
      // seven round trips per render of one agent's rail, each of which ran an
      // expiry sweep before answering. `decisions:count` names no status, so
      // "whatever you decided" is asked once and swept zero times; the plugin's
      // own registration explains why skipping the sweep costs this number
      // nothing.
      //
      // It also closes a small hole the walk had: a decision raised WHILE the
      // seven reads were in flight, into a status already walked, was missed.
      // One statement cannot miss it — there is no "already walked" any more.
      const out = await bus.call<DecisionsCountInput, DecisionsCountOutput>(
        'decisions:count',
        initCtx,
        { userId, agentId, since },
      );
      if (typeof out?.count !== 'number' || !Number.isFinite(out.count)) {
        // A producer that answered with something that is not a number has
        // told us nothing, and `Number(undefined) || 0` would turn that into a
        // confident zero — "this agent has not bothered you all week" is a
        // claim, and we are not entitled to make it from a broken answer.
        // Design H7, and the same shape as the coverage read above, which
        // refuses an answer that arrived "without fullyDescribedTools" rather
        // than reading the missing field as an empty one.
        throw new Error('decisions:count answered without a numeric count');
      }
      value = out.count;
    } catch (err) {
      initCtx.logger.warn('workspace_rail_counters_failed', {
        agentId,
        error: err instanceof Error ? err.message : String(err),
      });
      return { status: 'failed', rows: [], windowDays: COUNTER_WINDOW_DAYS };
    }

    return {
      status: 'ok',
      rows: [
        {
          id: 'brought-to-you',
          label: 'Brought to you',
          value,
          // THE written definition, shipped with the number. §4.4's whole point
          // is that this sentence and that integer travel together.
          definition:
            'Decisions this agent raised for you in the last 7 days, whatever you decided — including the ones that expired.',
        },
      ],
      windowDays: COUNTER_WINDOW_DAYS,
    };
  }

  return {
    /** GET /api/workspace/state */
    async state(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;

      // TASK-1247 — the one list that also shows the agents merely shared
      // with the caller (after their own), each row saying how they stand
      // with it and, on a shared agent they didn't create, who created it.
      const agents = await listRoster(userId);
      const [names, rows] = await Promise.all([
        sharedByNames(sharedByOwnerIds(agents, userId)),
        Promise.all(
          agents.map(async (a) => {
            // The roster is already inside `agents:list-for-user`, which is the
            // ACL — the activity read is safe here for the same reason it is
            // safe on the rail, and for no other. `activityFor` never reads it
            // for an agent only shared with the caller (TASK-1247).
            //
            // ONE READ ANSWERS BOTH HALVES since TASK-498: the state word and the
            // "Right now" line come off the same activity record, so the roster
            // can no longer say "Working" over a blank phrase. The N conversation
            // listings this used to pay for — one per agent, to probe sandbox
            // liveness — are gone with the probe.
            return { agent: a, line: await activityFor(a, userId) };
          }),
        ),
      ]);
      const roster = rows.map(({ agent, line }) =>
        toWorkspaceAgent(agent, deriveState(line), line, standingOf(agent, userId, names)),
      );

      // The roster and nothing else. Both of the collections that used to sit
      // beside it as empty arrays now have a producer of their own — the feed
      // at GET /api/workspace/activity, the queue at GET
      // /api/workspace/decisions — and one collection gets one producer.
      res.status(200).json({ agents: roster } satisfies WorkspaceStateResponse);
    },

    /**
     * GET /api/workspace/decisions — the Today queue.
     *
     * Thin on purpose. The machine that decides what is still open, what has
     * expired, and what the freshness guard has to say about it lives in
     * @ax/decisions and there is exactly one copy of it (invariant 4). This
     * route reads, checks the ACL, and projects. It also names the task a
     * check-in's approval came from (TASK-932, `checkInsFor`): a label it asks
     * routines for, which never holds or fails the queue.
     */
    async decisions(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;

      if (!bus.hasService('decisions:list')) {
        // In a deployment without the plugin a decision cannot exist, so `[]`
        // is TRUE rather than a claim laid over a failed read — the same
        // distinction the activity route draws when @ax/routines is absent.
        res.status(200).json({ decisions: [] } satisfies DecisionsResponse);
        return;
      }

      // No status filter: the hook's own default is "everything still
      // actionable by a human", and re-stating that here would be a second
      // copy of the open-status list waiting to disagree with the first.
      const out = await bus.call<DecisionsListInput, DecisionsListOutput>(
        'decisions:list',
        initCtx,
        { userId },
      );
      const rows = out.decisions ?? [];

      // One ACL check per DISTINCT agent. A queue is one row per outward
      // action, so several rows routinely share an agent and resolving each
      // one separately would multiply the check by the queue's length for no
      // extra safety.
      const agentIds = [...new Set(rows.map((d) => d.agentId))];
      const verdicts = await Promise.all(
        agentIds.map(async (id) => [id, await canReachAgent(id, userId)] as const),
      );
      const reachable = new Map(verdicts);
      const visible = rows.filter((d) => reachable.get(d.agentId) === true);
      // TASK-932: the task each check-in's approval came from. After the ACL, never before it.
      const labels = await checkInsFor(visible, userId, DECISION_CHECKINS_LIST_DEADLINE_MS);

      res.status(200).json({
        decisions: await Promise.all(visible.map((d) => projectDecision(d, userId, checkInOf(labels, d)))),
      } satisfies DecisionsResponse);
    },

    async conversationDecisions(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const agentId = (req.params.agentId ?? '').trim();
      const conversationId = (req.params.conversationId ?? '').trim();
      if (!agentId || !conversationId) { res.status(400).json({ error: 'invalid-conversation' }); return; }
      if (await resolveAgentOr404(bus, initCtx, agentId, userId, res) === null) return;
      let got: ConversationsGetOutput;
      try { got = await bus.call<ConversationsGetInput, ConversationsGetOutput>('conversations:get', initCtx, {conversationId, userId}); }
      catch (error) { if (!isBenignConversationRead(error)) throw error; res.status(404).json({error:'conversation-not-found'}); return; }
      if (got.conversation.agentId !== agentId || got.conversation.userId !== userId) { res.status(404).json({error:'conversation-not-found'}); return; }
      if (!bus.hasService('decisions:recent-for-conversation')) {
        if (bus.hasService('decisions:list')) { res.status(503).json({error:'decision-history-unavailable'}); return; }
        res.status(200).json({decisions:[]}); return;
      }
      const history = await bus.call<{userId:string;agentId:string;conversationId:string}, DecisionsListOutput>(
        'decisions:recent-for-conversation', agentWorkspaceCtx(agentId,userId), {userId,agentId,conversationId});
      const open = await bus.call<DecisionsListInput, DecisionsListOutput>('decisions:list', initCtx, {userId,agentId});
      const rows = [...new Map([...history.decisions, ...open.decisions].filter(d => d.ownerUserId===userId && d.agentId===agentId && d.conversationId===conversationId).map(d => [d.id,d])).values()];
      const labels = await checkInsFor(rows, userId, DECISION_CHECKINS_LIST_DEADLINE_MS);
      res.status(200).json({decisions:await Promise.all(rows.map(d => projectDecision(d,userId,checkInOf(labels,d))))} satisfies DecisionsResponse);
    },

    /**
     * GET /api/workspace/grants — pending capability grants waiting on this
     * person (TASK-373).
     *
     * Thin on purpose, like the queue route above: the buffer owns the rules —
     * dedupe, the per-conversation bound, eviction on resolve — and its tests
     * hold them (invariant 4, one store per concept). This route
     * authenticates, reads, and puts the caller's own rows on the wire.
     *
     * NO PARAMETERS, and that is the whole security posture. The filter inside
     * `pendingGrantsForUser` compares the authenticated caller against the
     * owner the producer recorded when the card was buffered — two values
     * neither of which the request supplied, so there is nothing to forge and
     * nothing to guess. A cross-tenant read and a genuinely empty store are
     * the same 200 with `[]`: never a 403-vs-404 oracle over other people's
     * pending grants, whose skill ids, connector names and hostnames all
     * belong to somebody.
     */
    async grants(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;

      if (buffer !== undefined) {
        // A connector card is answered once its agent has the connector,
        // wherever that was done, so those go before anything is read out.
        await dropAnsweredConnectorCards(
          { bus, initCtx, buffer },
          userId,
          buffer.pendingGrantsForUser(userId),
        );
      }
      const rows = buffer?.pendingGrantsForUser(userId) ?? [];
      res.status(200).json({
        // The filter is SHARED with the SSE replay (grant-declines.ts) — two
        // copies of the comparison is how the two paths drift apart.
        grants: (
          await withoutDeclinedGrants(bus, initCtx, userId, rows, {
            // AND THIS READ IS THE ONE THAT PRUNES (TASK-482).
            // `pendingGrantsForUser` is every pending grant this person has
            // across every conversation — the only set against which "this
            // marker is not suppressing anything" means "this marker is
            // dead". The SSE replay sees ONE conversation and so must never
            // do this.
            //
            // Handed over as a FUNCTION so the sample is taken after the
            // marker read rather than at the top of this handler: the two
            // have to be judged against each other, and `rows` above is a
            // storage round trip older than the markers will be. It is
            // omitted entirely when there is no buffer — sampling would then
            // yield `[]`, a statement about this handler's wiring and not
            // about what is pending, and reclaiming against it would take
            // every marker the person owns.
            reclaimAgainstCompleteSet:
              buffer === undefined
                ? undefined
                : () => buffer.pendingGrantsForUser(userId),
          })
        ).map((g) => ({
          conversationId: g.conversationId,
          agentId: g.agentId,
          request: g.card,
        })),
      } satisfies GrantsResponse);
    },

    /**
     * GET /api/workspace/self-changes — what this person's agents changed
     * about themselves with `update_identity` lately (TASK-990).
     *
     * Posture copied from `/grants`: NO PARAMETERS. The one person it can ask
     * about is the authenticated caller, passed to `@ax/agents` as `{ userId }`
     * and nothing else, so a `?userId=` or a path param has nothing to land on.
     *
     * Three fields per row, rebuilt one by one: `agentId`, `section`,
     * `changedAt`. The reply is never spread, so a stray field on the hook's
     * answer (text the agent wrote, say) cannot reach the browser; the words
     * Today shows are the host's, picked client-side by `section`. A row that
     * does not parse is dropped. A failed read is a 503, not an empty list —
     * `[]` would read as "nothing changed". With no @ax/agents (a deployment
     * without the hook) it is a plain 200 `[]`.
     */
    async selfChanges(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;

      if (!bus.hasService('agents:identity:self-changes-for-user')) {
        res.status(200).json({ changes: [] } satisfies SelfChangesResponse);
        return;
      }
      let raw: unknown;
      try {
        raw = await bus.call<{ userId: string }, unknown>(
          'agents:identity:self-changes-for-user',
          initCtx,
          { userId },
        );
      } catch (err) {
        initCtx.logger.warn('workspace_self_changes_read_failed', {
          name: err instanceof Error ? err.name : 'unknown',
          code: err instanceof PluginError ? err.code : undefined,
        });
        res.status(503).json({ error: 'self-changes-unavailable' });
        return;
      }
      const rows = (raw as { changes?: unknown } | null)?.changes;
      if (!Array.isArray(rows)) {
        initCtx.logger.warn('workspace_self_changes_read_failed', {
          name: 'MalformedReply',
          code: undefined,
        });
        res.status(503).json({ error: 'self-changes-unavailable' });
        return;
      }
      const changes: SelfChange[] = [];
      for (const row of rows as unknown[]) {
        if (typeof row !== 'object' || row === null) continue;
        const r = row as Record<string, unknown>;
        if (typeof r.agentId !== 'string' || r.agentId === '') continue;
        if (r.section !== 'identity' && r.section !== 'soul') continue;
        if (typeof r.changedAt !== 'string' || Number.isNaN(Date.parse(r.changedAt))) continue;
        changes.push({ agentId: r.agentId, section: r.section, changedAt: r.changedAt });
      }
      res.status(200).json({ changes } satisfies SelfChangesResponse);
    },

    /**
     * POST /api/workspace/grants/decline — "Not now", written down (TASK-444).
     *
     * A deferral, and a need-triggered one. The marker says WHEN the person
     * refused; the pending card says when it was last asked; the read above
     * drops the row only while the refusal is the newer of the two. So there
     * is no timer here and no expiry to get wrong — the question returns when
     * the agent genuinely asks again, and never merely because time passed.
     *
     * The body is a claim about what to decline, and it is checked against the
     * caller's own pending grants before anything is written. "Not yours" and
     * "not pending" are therefore the same 404: a 403 would confirm that a
     * grant exists and belongs to someone, which is the oracle the GET above
     * goes out of its way not to be either.
     */
    async declineGrant(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;

      let parsed: unknown;
      try {
        parsed = JSON.parse(req.body.toString('utf-8')) as unknown;
      } catch {
        res.status(400).json({ error: 'invalid-json' });
        return;
      }
      const body = readDeclineBody(parsed);
      if (body === null) {
        res.status(400).json({ error: 'invalid-grant' });
        return;
      }

      // AUTHORITATIVE STATE, not the request. A pending card the caller owns
      // is the only thing that can be declined, and the card — not the body —
      // is where `kind` and `subjectId` are read back from.
      const pending = (buffer?.pendingGrantsForUser(userId) ?? []).find(
        (g) =>
          g.agentId === body.agentId &&
          g.card.kind === body.kind &&
          grantSubjectId(g.card) === body.subjectId,
      );
      if (pending === undefined) {
        res.status(404).json({ error: 'grant-not-pending' });
        return;
      }

      if (!bus.hasService('storage:set')) {
        // Never a silent success. A refusal we failed to record is a refusal
        // that comes back on the next mount, and saying so now is the honest
        // ending — the row stays on screen with the error.
        res.status(503).json({ error: 'declines-unavailable' });
        return;
      }

      // Every segment of the marker is authoritative by now: `userId` is the
      // authenticated caller, `agentId` comes off the matched card, and the
      // match above required `kind` and `subjectId` to EQUAL that card's own
      // (`grantSubjectId`) — so the body's copies are the card's values,
      // checked rather than taken on trust.
      await recordGrantDecline(bus, initCtx, {
        userId,
        agentId: pending.agentId,
        kind: body.kind,
        subjectId: body.subjectId,
        declinedAt: now().getTime(),
      });
      res.status(200).json({ declined: true } satisfies DeclineGrantResponse);
    },

    /**
     * GET /api/workspace/decisions/:decisionId — ONE row, read back.
     *
     * The list route above answers with the still-open rows only, so a
     * resolved decision cannot be found there again. This is the re-read a
     * client makes to learn that a row it is still showing has since been
     * consumed — see `DecisionResponse`. Thin on purpose, same as the list
     * route: `loadOwnedDecision` is the one ACL check every resolution route
     * already shares, so this reuses it rather than writing a second one.
     */
    async decision(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const stored = await loadOwnedDecision(req, res, userId);
      if (stored === null) return;
      res.status(200).json({ decision: await projectOwnedDecision(stored, userId) } satisfies DecisionResponse);
    },

    /**
     * POST /api/workspace/decisions/:decisionId/approve
     *
     * A pass-through, and it has to stay one. @ax/decisions owns the single
     * claim that makes an approval happen exactly once — the route never
     * dedupes, never re-checks freshness, and never decides on its own that a
     * second click is a no-op. Two tabs both posting is a case the plugin
     * already handles; a route that tried to help would be a second, divergent
     * copy of the rule.
     */
    async approveDecision(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const stored = await loadOwnedDecision(req, res, userId);
      if (stored === null) return;

      let approvalScope: 'once' | 'agent-routines' | undefined;
      try {
        const body = req.body.length === 0 ? {} : JSON.parse(req.body.toString('utf8'));
        if (body === null || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'approvalScope') || (body.approvalScope !== undefined && body.approvalScope !== 'once' && body.approvalScope !== 'agent-routines')) throw new Error('invalid');
        approvalScope = body.approvalScope;
      } catch { res.status(400).json({ error: 'invalid-approval-scope' }); return; }
      // Display eligibility and transport retry differ: only the identical persisted
      // choice may be retried after resolution. The decisions service owns the effect.
      const standingRetry = approvalScope === 'agent-routines' && stored.approvalScope === 'agent-routines' && stored.status !== 'pending' && stored.status !== 'stale' && await canManageStoredRoutine(stored, userId);
      // Reads approvalScopes only, so it asks routines nothing.
      if (approvalScope === 'agent-routines' && !standingRetry && !(await projectDecision(stored, userId, null)).approvalScopes.includes('agent-routines')) {
        res.status(403).json({ error: 'approval-scope-unavailable' }); return;
      }

      // TASK-278 — mint the continuation turn's correlation BEFORE the
      // approve runs, so the woken runner emits under an id this response
      // can hand the open thread. `makeReqId` mints chat-flow ids; this
      // route owns that flow the same way POST /api/chat/messages does.
      const continuationReqId = makeReqId();
      const out = await bus.call<DecisionsApproveInput, DecisionsApproveOutput>(
        'decisions:approve',
        agentWorkspaceCtx(stored.agentId, userId),
        {
          decisionId: stored.id,
          userId,
          continuationReqId,
          // Review F2: from the STORED row and the card's own rendering of it,
          // never from the body. A connector call reaches the host only on true.
          requestShownInFull: requestShownInFull(stored),
          ...(approvalScope === undefined ? {} : { approvalScope }),
        },
      );
      const decision = await resolvedOrGone(out.decision, res, userId);
      if (decision === null) return;
      // The plugin echoes the id only when the resolution is SCHEDULED for
      // delivery to a warm agent: since TASK-574 the attended path holds the
      // delivery until the undo window closes (`pendingUntil`), so an Undo
      // inside the window cancels a continuation nothing has seen yet. The
      // bind still happens HERE, at approve time — the client attaches later
      // (at `pendingUntil`), and `GET /api/chat/stream/<id>` must resolve
      // when it does (the handler ACLs on `active_req_id`); without the bind
      // it 404s and the client attaches to nothing. Best-effort: any failure
      // answers null, and the approval itself still stands — the turn runs
      // dark exactly as before.
      //
      // `?? null`: a producer predating TASK-278 answers no `streamReqId`
      // at all. That is absence, not a stream — and it must read as null,
      // never as an id to attach to.
      const deliveredId = out.streamReqId ?? null;
      const streamReqId =
        out.path === 'agent-executes' && deliveredId !== null
          ? await bindContinuationTurn(stored, userId, deliveredId)
          : null;
      res.status(200).json({
        decision,
        executed: out.executed,
        path: out.path,
        // Bounded and flattened like every other string that leaves here, and
        // still not a receipt: the renderer shows an AUTHORED failure line,
        // never this. It rides along because an operator looking at a failed
        // approval needs the detail, and null is a fine answer.
        error: fenceLine(out.error, DECISION_RECEIPT_MAX_CHARS),
        pendingUntil: out.pendingUntil,
        streamReqId,
      } satisfies ApproveResponse);
    },

    /** POST /api/workspace/decisions/:decisionId/dismiss */
    async dismissDecision(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const stored = await loadOwnedDecision(req, res, userId);
      if (stored === null) return;

      const out = await bus.call<DecisionsResolveInput, DecisionsDismissOutput>(
        'decisions:dismiss',
        initCtx,
        { decisionId: stored.id, userId },
      );
      const decision = await resolvedOrGone(out.decision, res, userId);
      if (decision === null) return;
      res.status(200).json({ decision } satisfies DismissResponse);
    },

    /**
     * POST /api/workspace/decisions/:decisionId/undo
     *
     * `undone` is the plugin's answer, not ours. A late undo — one the window
     * has closed on, or one whose call has already been made — comes back with
     * the row and `undone: false`, and that is a 200: the click was absorbed
     * and the honest thing to show is what the row actually says now.
     *
     * AND A REFUSAL RETIRES THE AFFORDANCE (TASK-441). `undone: false` with a
     * row attached is the server saying this can no longer be taken back, so
     * the row it answers with must not go on claiming it can. It would: the
     * plugin refuses a late undo by returning the stored row UNCHANGED — which
     * is right, a refusal must not write anything — and `toWireDecision`
     * derives `undoable` from `consumedAt` / `replayedAt` / `replayClaimedAt`
     * alone, all three of which are still null when the refusal is the TIME
     * window closing. So the projection would answer `undoable: true` about a
     * row the very same response has just refused, and every control that keys
     * off it — `undoSecondsLeft`, and therefore the Undo button in both
     * renderers — would keep offering a button that cannot work. Measured on
     * the TASK-358 walk: the button came back pressable after the refusal and
     * could be pressed again, and again.
     *
     * The override is NOT a second copy of the undo rule. It re-derives
     * nothing; it records the verdict this very response is carrying, which is
     * the only place that verdict exists. `toWireDecision` stays the one
     * derivation, and it stays clock-free.
     *
     * Which direction it fails in: CLOSED. The narrowing only ever turns
     * `undoable` from true to false, only on a response that already says
     * `undone: false`, and nothing here can turn it back on.
     */
    async undoDecision(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const stored = await loadOwnedDecision(req, res, userId);
      if (stored === null) return;

      const out = await bus.call<DecisionsResolveInput, DecisionsUndoOutput>(
        'decisions:undo',
        initCtx,
        { decisionId: stored.id, userId },
      );
      const decision = await resolvedOrGone(out.decision, res, userId);
      if (decision === null) return;
      res.status(200).json({
        decision: out.undone ? decision : { ...decision, undoable: false },
        undone: out.undone,
      } satisfies UndoResponse);
    },

    /**
     * GET /api/workspace/tasks — the Tasks page (TASK-909): every task the
     * caller owns, on every agent in their roster, in roster order.
     *
     * The roster is the ACL, as on `/state` and the unscoped `/activity`, and
     * each agent's `routines:list` checks it again for the caller. The list is
     * owner-only (`isOwnTask`, TASK-909 decisions row 2). Nothing but the
     * session is read from the request: no agent or routine id comes from the
     * params, the query or the body.
     *
     * One agent that can't be read, or doesn't answer within
     * `TASKS_AGENT_READ_DEADLINE_MS`, doesn't take the page down: its tasks are
     * missing and it is named in `unavailableAgents`, so the page can say so
     * instead of looking complete (decisions row 7). When NO agent could be
     * read the answer is 503, so the page says it couldn't load rather than
     * "some may be missing". A roster failure fails the route, because the
     * roster IS the page: an empty 200 would read as "No tasks yet". Without
     * `routines:list` (no @ax/routines in this deployment) nobody can have a
     * task, so the answer is an honest empty list, without reading the roster.
     */
    async taskAgents(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      if (!bus.hasService('agents:can-manage-routines')) { res.status(503).json({ error: 'task-agents-unavailable' }); return; }
      const roster = await listAgents(userId);
      const agents = await Promise.all(roster.map(async agent => {
        const authority = await bus.call<{ agentId: string }, { allowed: boolean }>(
          'agents:can-manage-routines', agentWorkspaceCtx(agent.id, userId), { agentId: agent.id });
        return authority.allowed === true ? { agentId: agent.id, agentName: agent.displayName } : null;
      }));
      res.status(200).json({ agents: agents.filter(agent => agent !== null) });
    },

    async tasks(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;

      if (!bus.hasService('routines:list')) {
        res.status(200).json({ tasks: [], unavailableAgents: [] } satisfies TasksResponse);
        return;
      }
      const agents = await listAgents(userId);

      const reads = await Promise.all(
        agents.map(async (agent) => ({ agent, read: await tasksForAgent(agent, userId) })),
      );
      const tasks: TaskRow[] = [];
      const unavailableAgents: UnavailableAgent[] = [];
      for (const { agent, read } of reads) {
        if (read.ok) tasks.push(...read.tasks);
        else unavailableAgents.push({ agentId: agent.id, agentName: agent.displayName });
      }
      if (agents.length > 0 && unavailableAgents.length === agents.length) {
        res.status(503).json({ error: 'tasks-read-failed' });
        return;
      }
      res.status(200).json({ tasks, unavailableAgents } satisfies TasksResponse);
    },

    /**
     * GET /api/workspace/tasks/:agentId/:routineId — one task's own page
     * (TASK-910): its latest update, brief, agent notes and Updates thread.
     *
     * The house order for a per-agent read, then the page's own rule
     * (decisions row 11): `authOr401` → ids (400) → `resolveAgentOr404` →
     * `routines:get` as the caller → the caller's own task (`isOwnTask`, the
     * Tasks page's rule, reused) → only then `routines:recent-fires`, and
     * after it the person's replies, `routines:recent-replies` (TASK-931). The
     * steps up to the ownership decision are `ownTaskOr404`, which a
     * check-in's page shares (TASK-911). No run history and no reply is read
     * before the ownership decision: the replies service answers a routine's
     * owner whatever its kind (replies outlive a kind change), so this gate
     * is what keeps a repeat routine's replies off any page. A repeat
     * routine, someone else's task, a routine that isn't there and an agent
     * the caller can't reach all answer 404, never 403, so a stranger can't
     * learn that an id exists. Without @ax/routines nobody has a task, so
     * that is a 404 too. A deployment without the replies hook shows no
     * replies.
     *
     * Any other failure fails the request, a failed history or replies read
     * included: "we don't know" must not render as "no updates yet" or "no
     * replies" (design H7), so the page says it couldn't load and offers Try
     * again.
     */
    async taskDetail(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const key = taskKeyOr400(req, res);
      if (key === null) return;
      const own = await ownTaskOr404(userId, key, res);
      if (own === null) return;
      const { fires } = await bus.call<TaskFiresInput, TaskFiresOutput>(
        'routines:recent-fires',
        own.ctx,
        { ...key, limit: TASK_UPDATES_LIMIT },
      );
      const replies = own.view.kind !== 'repeat' && bus.hasService('routines:recent-replies')
        ? (
            await bus.call<TaskRepliesInput, TaskRepliesOutput>(
              'routines:recent-replies',
              own.ctx,
              { ...key, limit: TASK_REPLIES_LIMIT },
            )
          ).replies
        : [];
      res.status(200).json(toTaskDetail(own.agent, own.view, fires, replies, userId, now()));
    },

    /**
     * DELETE /api/workspace/tasks/:agentId/:routineId/notes — clear the
     * agent's notes on one task (TASK-910, decisions row 12).
     *
     * `authOr401` → ids (400) → without `routines:clear-notes`, 503 (an
     * `*-unavailable` answer means the hook isn't there) →
     * `resolveAgentOr404` → `routines:clear-notes` as the caller. It doesn't
     * read the task first: the service decides ownership under the routine's
     * row lock, and a check here could only race it. A refusal is the page's
     * own 404. CSRF is @ax/http-server's global guard for state-changing
     * methods, which the browser meets with `x-requested-with: ax-admin`.
     */
    async clearTaskNotes(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const key = taskKeyOr400(req, res);
      if (key === null) return;
      if (!bus.hasService('routines:clear-notes')) {
        res.status(503).json({ error: 'task-notes-unavailable' });
        return;
      }
      const agent = await resolveAgentOr404(bus, initCtx, key.agentId, userId, res);
      if (agent === null) return;
      try {
        await bus.call<TaskKeyInput, TaskClearNotesOutput>(
          'routines:clear-notes',
          agentWorkspaceCtx(key.agentId, userId),
          key,
        );
      } catch (err) {
        if (!isTaskRefusal(err)) throw err;
        res.status(404).json({ error: 'task-not-found' });
        return;
      }
      res.status(200).json({ cleared: true } satisfies TaskClearNotesOutput);
    },

    /**
     * POST /api/workspace/tasks/:agentId/:routineId/replies — a task's owner
     * writes to their agent about it (TASK-931, decisions row 12). The reply is
     * stored, and may start a check-in now; `checkIn` says which.
     *
     * `authOr401` → ids (400) → the body: JSON (400 `invalid-json`) holding a
     * string `text` and a non-empty string `requestId` (400 `invalid-body`) →
     * without `routines:reply`, 503 → `resolveAgentOr404` → `routines:reply`
     * as the caller, its input built field by field, so nothing else in the
     * body rides along and the address, not the body, names the task. Like
     * Clear notes it reads nothing first: the service decides ownership
     * under the routine's row lock, and the contract's reply rule screens the
     * text before anything is written.
     *
     * A `validation` refusal is the input as sent, nearly always a text the
     * reply rule refuses (an id no routine can have is the other case), and
     * answers 400 `reply-invalid`. It is checked before `isTaskRefusal`,
     * which counts `validation` as a read's 404. `not-found` and `forbidden`
     * are the page's own 404. Anything else fails the request, `unavailable`
     * included, so the box says it couldn't confirm the reply was sent rather
     * than "Sent". The answer is `checkIn` only: the reply's id has no reader
     * in the browser. CSRF is @ax/http-server's global guard, as for Clear
     * notes.
     */
    async taskReply(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const key = taskKeyOr400(req, res);
      if (key === null) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(req.body.toString('utf-8')) as unknown;
      } catch {
        res.status(400).json({ error: 'invalid-json' });
        return;
      }
      const body = readTaskReplyBody(parsed);
      if (body === null) {
        res.status(400).json({ error: 'invalid-body' });
        return;
      }
      if (!bus.hasService('routines:reply')) {
        res.status(503).json({ error: 'task-replies-unavailable' });
        return;
      }
      const agent = await resolveAgentOr404(bus, initCtx, key.agentId, userId, res);
      if (agent === null) return;
      let out: TaskReplyOutput;
      try {
        out = await bus.call<TaskReplyInput, TaskReplyOutput>(
          'routines:reply',
          agentWorkspaceCtx(key.agentId, userId),
          {
            agentId: key.agentId,
            routineId: key.routineId,
            requestId: body.requestId,
            text: body.text,
          },
        );
      } catch (err) {
        if (err instanceof SafeToolError && err.toolCode === 'validation') {
          res.status(400).json({ error: 'reply-invalid' });
          return;
        }
        if (!isTaskRefusal(err)) throw err;
        res.status(404).json({ error: 'task-not-found' });
        return;
      }
      res.status(200).json({ checkIn: out.checkIn } satisfies TaskReplyResponse);
    },

    /**
     * POST /api/workspace/tasks/:agentId/:routineId/steps — a task's owner
     * changes its steps (TASK-949): adds one, ticks or unticks one, rewords or
     * deletes one, the agent's included. No approval, and no new revision.
     *
     * The reply route's order: `authOr401` → ids (400) → the body: JSON (400
     * `invalid-json`) holding a non-empty string `requestId` and an `ops`
     * list (400 `invalid-body`) → without `routines:set-steps`, 503 →
     * `resolveAgentOr404` → `routines:set-steps` as the caller, its input
     * built field by field, so nothing else in the body rides along and the
     * address, not the body, names the task. It reads nothing first: the
     * service decides who may (the task's owner) under the routine's row
     * lock, and the contract screens every change, its text included (blank,
     * too long, more than one line, invisible or broken characters), before
     * anything is written.
     *
     * A `validation` refusal is the change as sent, nearly always one the
     * contract refuses (an id no routine can have is the other case), and
     * answers 400 `steps-invalid`. It is checked before `isTaskRefusal`,
     * which counts `validation` as a read's 404. `not-found` (no such task,
     * or one that isn't "get-done") and `forbidden` (someone else's task,
     * or a Done task's steps, TASK-950) are the page's own 404. Anything else
     * fails the request, `request-conflict` included: only a request id
     * reused for a different change raises it, and the page never sends one.
     * The answer is the steps as they are now, each built as the task page's
     * read builds it (`readStepList`, `toTaskStep`), and how many changes were
     * skipped. CSRF is @ax/http-server's global guard, met by
     * `workspace-api`'s write headers, as for Clear notes.
     */
    async taskSteps(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const key = taskKeyOr400(req, res);
      if (key === null) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(req.body.toString('utf-8')) as unknown;
      } catch {
        res.status(400).json({ error: 'invalid-json' });
        return;
      }
      const body = readTaskStepsBody(parsed);
      if (body === null) {
        res.status(400).json({ error: 'invalid-body' });
        return;
      }
      if (!bus.hasService('routines:set-steps')) {
        res.status(503).json({ error: 'task-steps-unavailable' });
        return;
      }
      const agent = await resolveAgentOr404(bus, initCtx, key.agentId, userId, res);
      if (agent === null) return;
      let out: TaskStepsOutput;
      try {
        out = await bus.call<TaskStepsInput, TaskStepsOutput>(
          'routines:set-steps',
          agentWorkspaceCtx(key.agentId, userId),
          {
            agentId: key.agentId,
            routineId: key.routineId,
            requestId: body.requestId,
            ops: body.ops,
          },
        );
      } catch (err) {
        if (err instanceof SafeToolError && err.toolCode === 'validation') {
          res.status(400).json({ error: 'steps-invalid' });
          return;
        }
        if (!isTaskRefusal(err)) throw err;
        res.status(404).json({ error: 'task-not-found' });
        return;
      }
      res.status(200).json({
        steps: readStepList(out.steps).map(toTaskStep),
        skipped: out.skipped,
      } satisfies TaskStepsResponse);
    },

    /**
     * PUT /api/workspace/tasks/:agentId/:routineId/finish-by — a task's owner
     * sets or removes a "get-done" task's finish date (TASK-951, decisions
     * row 14). The body is `{ finishBy, timeZone }`: a date, `YYYY-MM-DD`, or
     * null to remove it, and the time zone the person's browser reported, or
     * null or nothing for none (TASK-955). The host keeps the zone beside the
     * date and counts in it when the task has no zone of its own.
     *
     * `authOr401` → ids (400) → the body: JSON holding its own `finishBy`, a
     * string or null, and a `timeZone` that is a string or null when it is
     * there (400 `finish-by-body-invalid`, unparseable JSON included) →
     * without `routines:set-finish-by`, 503 → `ownTaskOr404`, the task page's
     * own order → the zone (one this host can't count in is dropped, TASK-955
     * decisions row 9) → `routines:set-finish-by` as the caller, its input
     * built field by field, so nothing else in the body rides along and the
     * address, not the body, names the task.
     *
     * The zone is what the browser says about its own calendar, not something
     * the person typed. One the contract's zone rule refuses on this host (the
     * browser's time-zone data can be newer than the host's) is not sent, so
     * the date still saves and counts on UTC's calendar, and the route logs
     * `workspace_finish_by_zone_unusable` with the ids only, never the zone or
     * the date. Refusing it would leave the person unable to save a date over
     * a detail they never saw.
     *
     * The read supplies the task's own time zone, and the service's answer
     * the zone the date was saved with (TASK-955): the answer's days left are
     * counted in them (`taskTimeZone`). The read also makes this route's 404s
     * the page's own, but it is not the authority. The service decides who
     * may (the task's owner) and that the task is still get-done, under the
     * routine's row lock, and its input check, the contract's rules, refuses
     * a date no calendar has before anything is written. The zone it is sent
     * has already passed the same zone rule here, so a `validation` refusal
     * is that date and answers 400 `finish-by-invalid`, checked before
     * `isTaskRefusal`, which counts `validation` as a read's 404. `not-found`
     * (no such task, or one that is no longer get-done) and `forbidden` (not
     * its owner) are the page's own 404. Anything else fails the request: "we
     * don't know" must not read as "not found".
     *
     * The answer is the date and the days left to it, as the page and the
     * Tasks row carry them (`toTaskFinishBy`), or null once removed. No
     * request id: the same date set twice is the same write. CSRF is
     * @ax/http-server's global guard, as for Clear notes.
     */
    async setTaskFinishBy(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const key = taskKeyOr400(req, res);
      if (key === null) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(req.body.toString('utf-8')) as unknown;
      } catch {
        res.status(400).json({ error: 'finish-by-body-invalid' });
        return;
      }
      const body = readTaskFinishByBody(parsed);
      if (body === null) {
        res.status(400).json({ error: 'finish-by-body-invalid' });
        return;
      }
      if (!bus.hasService('routines:set-finish-by')) {
        res.status(503).json({ error: 'task-finish-by-unavailable' });
        return;
      }
      const own = await ownTaskOr404(userId, key, res);
      if (own === null) return;
      if (own.view.kind === 'repeat') { res.status(404).json({ error: 'task-not-found' }); return; }
      const zone =
        body.timeZone !== null && RoutineTimezoneSchema.safeParse(body.timeZone).success
          ? body.timeZone
          : null;
      if (body.timeZone !== null && zone === null) {
        initCtx.logger.warn('workspace_finish_by_zone_unusable', {
          agentId: key.agentId,
          routineId: key.routineId,
        });
      }
      let out: TaskSetFinishByOutput;
      try {
        out = await bus.call<TaskSetFinishByInput, TaskSetFinishByOutput>(
          'routines:set-finish-by',
          own.ctx,
          {
            agentId: key.agentId,
            routineId: key.routineId,
            finishBy: body.finishBy,
            ...(zone === null ? {} : { finishByTimeZone: zone }),
          },
        );
      } catch (err) {
        if (err instanceof SafeToolError && err.toolCode === 'validation') {
          res.status(400).json({ error: 'finish-by-invalid' });
          return;
        }
        if (!isTaskRefusal(err)) throw err;
        res.status(404).json({ error: 'task-not-found' });
        return;
      }
      // The service saves only on a get-done task, under its row lock, so a success proves the kind;
      // the view read above may be older than that lock, so its kind is not asked again. The date and
      // the zone it was saved with are the service's answer, never the view's (TASK-955).
      res.status(200).json({
        finishBy: toTaskFinishBy(
          {
            ...own.view,
            kind: 'get-done',
            finishBy: out.finishBy,
            finishByTimeZone: out.finishByTimeZone,
          },
          now(),
        ),
      } satisfies TaskFinishByResponse);
    },

    /**
     * POST /api/workspace/tasks/:agentId/:routineId/complete — Mark done: a
     * task's owner finishes a "get-done" task (TASK-950, decisions row 11). It
     * stops checking in, and keeps its steps, its report and its notes.
     *
     * `authOr401` → ids (400) → the body: JSON (400 `invalid-json`) holding a
     * non-empty string `requestId` (400 `invalid-body`) → without
     * `routines:complete`, 503 → `ownTaskOr404`, the task page's own read →
     * any kind but get-done, 404 `task-not-found` (the service's own answer
     * for it, given first so `edit` never decides whether a task that can't
     * be finished answers 403 or 404) → without `edit`, 403
     * `task-done-not-allowed` → `routines:complete` as the
     * caller, its input built field by field, so nothing else in the body
     * rides along and the address, not the body, names the task.
     *
     * Unlike a reply it reads the task first, because it can answer 403, and
     * only an owner may learn they can't mark their task done (they no longer
     * manage the agent's tasks). Everyone else, a stranger, a teammate on
     * someone else's task and an id nobody has alike, gets the read's 404 and
     * never a 403, so nobody learns that a task exists. The service decides
     * again under the routine's row lock: its `forbidden` (`edit` taken away
     * since the read, say) is the same 403. Its `validation` is the body as
     * sent (a request id the contract refuses, too long, say: the body read
     * above takes any non-empty text), so it answers 400 `invalid-body`, as
     * the other task routes answer theirs, checked before `isTaskRefusal`,
     * which counts `validation` as a read's 404. Any other refusal is the
     * page's 404. Anything else fails the request, `unavailable` included, so
     * the page never says a task is done on a press nothing confirmed. The
     * same `requestId` again answers done without finishing the task twice
     * (the service keeps a receipt). CSRF is @ax/http-server's global guard,
     * as for Clear notes.
     */
    async completeTask(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const key = taskKeyOr400(req, res);
      if (key === null) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(req.body.toString('utf-8')) as unknown;
      } catch {
        res.status(400).json({ error: 'invalid-json' });
        return;
      }
      const body = readTaskCompleteBody(parsed);
      if (body === null) {
        res.status(400).json({ error: 'invalid-body' });
        return;
      }
      if (!bus.hasService('routines:complete')) {
        res.status(503).json({ error: 'task-complete-unavailable' });
        return;
      }
      const own = await ownTaskOr404(userId, key, res);
      if (own === null) return;
      if (own.view.kind !== 'get-done') {
        res.status(404).json({ error: 'task-not-found' });
        return;
      }
      if (!own.view.permissions.edit) {
        res.status(403).json({ error: 'task-done-not-allowed' });
        return;
      }
      try {
        await bus.call<TaskCompleteInput, TaskCompleteOutput>('routines:complete', own.ctx, {
          agentId: key.agentId,
          routineId: key.routineId,
          requestId: body.requestId,
        });
      } catch (err) {
        if (err instanceof SafeToolError && err.toolCode === 'validation') {
          res.status(400).json({ error: 'invalid-body' });
          return;
        }
        if (err instanceof SafeToolError && err.toolCode === 'forbidden') {
          res.status(403).json({ error: 'task-done-not-allowed' });
          return;
        }
        if (!isTaskRefusal(err)) throw err;
        res.status(404).json({ error: 'task-not-found' });
        return;
      }
      res.status(200).json({ done: true } satisfies TaskCompleteResponse);
    },

    /**
     * POST /api/workspace/tasks/:agentId/:routineId/reopen — Not yet, and
     * Reopen on a Done task (TASK-950, decisions row 11): the task's owner
     * tells their agent what's left. It is a reply, so the text is stored and
     * a check-in may start (`checkIn` says which, with the reply route's
     * meanings); it also takes back the agent's claim that the task is
     * finished, and a Done task runs again.
     *
     * `authOr401` → ids (400) → the body, as a reply's (400 `invalid-json`,
     * 400 `invalid-body`) → without `routines:reopen`, 503 → `ownTaskOr404` →
     * any kind but get-done, 404 `task-not-found`, as for Mark done → on a
     * Done task, without `edit`, 403 `task-done-not-allowed` →
     * `routines:reopen` as the caller, its input built field by field, as the
     * reply route builds it.
     *
     * It reads the task first for Mark done's reason: reopening a Done task
     * needs `edit`, and only its owner may learn they lack it, so everyone
     * else gets the read's 404 and never a 403. "Done" is read as the page
     * reads it (`toTaskDoneAt`), so the route and the page can't disagree
     * about whether the task is Done. Not yet on a task that still runs
     * needs only ownership, like a reply, so nothing is refused before the
     * call for it. A `validation` refusal is the reply rule refusing the text
     * and answers 400 `reply-invalid`, checked before `isTaskRefusal` as the
     * reply route does. `forbidden` is the service's own check under the row
     * lock (the task became Done, for an owner without `edit`, since the
     * read, say) and the same 403; any other refusal is the page's 404.
     * Anything else fails the request, so the box never says "Sent." for a
     * reply nothing confirmed. CSRF is @ax/http-server's global guard.
     */
    async reopenTask(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const key = taskKeyOr400(req, res);
      if (key === null) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(req.body.toString('utf-8')) as unknown;
      } catch {
        res.status(400).json({ error: 'invalid-json' });
        return;
      }
      const body = readTaskReplyBody(parsed);
      if (body === null) {
        res.status(400).json({ error: 'invalid-body' });
        return;
      }
      if (!bus.hasService('routines:reopen')) {
        res.status(503).json({ error: 'task-reopen-unavailable' });
        return;
      }
      const own = await ownTaskOr404(userId, key, res);
      if (own === null) return;
      if (own.view.kind !== 'get-done') {
        res.status(404).json({ error: 'task-not-found' });
        return;
      }
      if (toTaskDoneAt(own.view) !== null && !own.view.permissions.edit) {
        res.status(403).json({ error: 'task-done-not-allowed' });
        return;
      }
      let out: TaskReplyOutput;
      try {
        out = await bus.call<TaskReplyInput, TaskReplyOutput>('routines:reopen', own.ctx, {
          agentId: key.agentId,
          routineId: key.routineId,
          requestId: body.requestId,
          text: body.text,
        });
      } catch (err) {
        if (err instanceof SafeToolError && err.toolCode === 'validation') {
          res.status(400).json({ error: 'reply-invalid' });
          return;
        }
        if (err instanceof SafeToolError && err.toolCode === 'forbidden') {
          res.status(403).json({ error: 'task-done-not-allowed' });
          return;
        }
        if (!isTaskRefusal(err)) throw err;
        res.status(404).json({ error: 'task-not-found' });
        return;
      }
      res.status(200).json({ checkIn: out.checkIn } satisfies TaskReplyResponse);
    },

    /**
     * POST /api/workspace/tasks/:agentId/:routineId/duplicate — a task's
     * owner copies it (TASK-953, decisions row 6). The copy is a new task of
     * the same kind, paused, named "Copy of {name}", with the same brief,
     * schedule and active hours, and a get-done task's steps unticked: the
     * service decides all of that, and none of it is the body's to say. The
     * body is `{ requestId }`, and the same id again answers the same copy.
     *
     * `authOr401` → ids (400) → the body: JSON (400 `invalid-json`) holding a
     * non-empty string `requestId` (400 `invalid-body`) → without
     * `routines:duplicate`, 503 → `ownTaskOr404`, the task page's own order →
     * `routines:duplicate` as the caller, its input built field by field, so
     * nothing in the body but the request id is forwarded and the address,
     * not the body, names the task.
     *
     * It reads the task first, as its page does, so a stranger, a teammate
     * (whether or not they manage the agent's tasks) and a repeat routine get
     * the page's 404 before the service is asked, and only the owner's
     * `forbidden` is a 403 (`task-duplicate-not-allowed`): their own task,
     * but they no longer manage this agent's tasks. The read is not the
     * authority. The service decides who may (someone who manages the
     * agent's tasks, with `edit` on the task, so only its owner), and its
     * store decides the owner again under the task's row lock. A
     * `validation` refusal is a copy today's rules refuse (of a task so near
     * the definition's size cap that "Copy of " and pausing push the copy
     * past it) or a request id the contract refuses, and answers 400
     * `duplicate-invalid`. It and `forbidden` are checked before
     * `isTaskRefusal`, which counts both as a read's 404. `not-found` (the
     * task or its agent went meanwhile) is the page's own 404. Anything else
     * fails the request, `request-conflict` included: only a request id
     * reused on another task raises it, and the page never sends one.
     *
     * The answer is the copy's id alone, which the page opens. CSRF is
     * @ax/http-server's global guard, met by `workspace-api`'s write headers,
     * as for Clear notes.
     */
    async taskDuplicate(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const key = taskKeyOr400(req, res);
      if (key === null) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(req.body.toString('utf-8')) as unknown;
      } catch {
        res.status(400).json({ error: 'invalid-json' });
        return;
      }
      const body = readTaskDuplicateBody(parsed);
      if (body === null) {
        res.status(400).json({ error: 'invalid-body' });
        return;
      }
      if (!bus.hasService('routines:duplicate')) {
        res.status(503).json({ error: 'task-duplicate-unavailable' });
        return;
      }
      const own = await ownTaskOr404(userId, key, res);
      if (own === null) return;
      if (own.view.kind === 'repeat') { res.status(404).json({ error: 'task-not-found' }); return; }
      let out: TaskDuplicateOutput;
      try {
        out = await bus.call<TaskDuplicateInput, TaskDuplicateOutput>(
          'routines:duplicate',
          own.ctx,
          { agentId: key.agentId, routineId: key.routineId, requestId: body.requestId },
        );
      } catch (err) {
        if (err instanceof SafeToolError && err.toolCode === 'validation') {
          res.status(400).json({ error: 'duplicate-invalid' });
          return;
        }
        if (err instanceof SafeToolError && err.toolCode === 'forbidden') {
          res.status(403).json({ error: 'task-duplicate-not-allowed' });
          return;
        }
        if (!isTaskRefusal(err)) throw err;
        res.status(404).json({ error: 'task-not-found' });
        return;
      }
      res.status(200).json({ routineId: out.routineId } satisfies TaskDuplicateResponse);
    },

    /**
     * GET /api/workspace/tasks/:agentId/:routineId/checkins/:conversationId —
     * one check-in's transcript, read-only, for its task's owner only
     * (TASK-911, decisions rows 2, 3, 5, 6 and 9).
     *
     * `authOr401` → ids (400) → `ownTaskOr404`, the task page's own order →
     * the task's newest 200 check-ins (`routines:recent-fires` as the caller)
     * → the conversation must be one of them, or 404 and it is never read →
     * `conversations:get` as the caller, the agent panel's read, where a
     * refusal is a 404 → its agent and owner checked again → 200. So an
     * address naming the caller's own chat with this agent, or another task's
     * check-in, reads nothing. Every check-in-level miss answers the same
     * `checkin-not-found`, whether or not the conversation exists.
     *
     * The transcript is built the way the agent panel builds a past
     * conversation (`buildThread`, then the in-thread approval pointers), not
     * through the chat route, which answers raw turns without the failure
     * rows (decisions row 3). Any other failure fails the request: "we don't
     * know" must not render as "there's nothing here" (design H7).
     */
    async taskCheckin(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const key = taskKeyOr400(req, res);
      if (key === null) return;
      const conversationId = (req.params.conversationId ?? '').trim();
      if (conversationId.length === 0) {
        res.status(400).json({ error: 'missing-checkin-id' });
        return;
      }
      const own = await ownTaskOr404(userId, key, res);
      if (own === null) return;

      const { fires } = await bus.call<TaskFiresInput, TaskFiresOutput>(
        'routines:recent-fires',
        own.ctx,
        { ...key, limit: ROUTINE_HISTORY_MAX_LIMIT },
      );
      // Exactly one of these check-ins must own the conversation. Runs from
      // before the routine became a task may share one (a `conversation:
      // 'shared'` repeat), and no single run's report describes that
      // transcript.
      const matches = fires.filter((f) => f.conversationId === conversationId);
      const sharedRepeat = own.view.kind === 'repeat' && own.view.conversation === 'shared';
      const fire = matches.length === 1 || sharedRepeat && matches.length > 0 ? matches[0] : undefined;
      if (fire === undefined) {
        res.status(404).json({ error: 'checkin-not-found' });
        return;
      }

      let got: ConversationsGetOutput;
      try {
        got = await bus.call<ConversationsGetInput, ConversationsGetOutput>(
          'conversations:get',
          initCtx,
          { conversationId, userId },
        );
      } catch (err) {
        // Only the two ACL verdicts are a 404 (`isBenignConversationRead`), as
        // on the agent panel's read. An outage fails the request.
        if (!isBenignConversationRead(err)) throw err;
        res.status(404).json({ error: 'checkin-not-found' });
        return;
      }
      // conversations:get is the authority on ownership. If its answer
      // disagrees with the task's, refuse rather than show one agent's or one
      // person's transcript under another's.
      if (got.conversation.agentId !== key.agentId || got.conversation.userId !== userId) {
        res.status(404).json({ error: 'checkin-not-found' });
        return;
      }

      const connectors = await connectorNames(userId);
      // Read before the thread is shaped, as the agent panel does (TASK-517):
      // the same open decisions say which held steps are still waiting.
      const approvals = await approvalMessages(userId, key.agentId, conversationId);
      /*
        No user-role rows (decisions row 5). Every user turn in a check-in's
        conversation is host-written: the check-in message (TASK-908), or the
        prompt of a run from before the routine became a task. The agent view
        draws a user turn as the person's own bubble, and the check-in message
        quotes the agent's own notes and reports, so an instruction injected
        there would read as if the person had said it.

        And no `withMemoryUsed` (decisions row 6): routine runs record no
        recall receipts, so it would add nothing, and the list it adds
        edits memory, which a read-only page has no business offering.
      */
      const thread = [
        ...buildThread(got.turns ?? [], got.displayEvents ?? [], approvals.live, connectors,
          await verifiedArtifacts(got.turns ?? [], key.agentId, userId)),
        ...approvals.messages,
      ].filter((m) => m.kind !== 'user');
      res.status(200).json(toTaskCheckin(own.agent, own.view, fire, thread, approvals.status));
    },

    /** GET /api/workspace/agents/:agentId */
    async agentDetail(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const agentId = req.params.agentId ?? '';
      if (agentId.length === 0) {
        res.status(400).json({ error: 'missing-agent-id' });
        return;
      }
      // ACL first: a not-accessible agent → 404, no existence leak.
      const agent = await resolveAgentOr404(bus, initCtx, agentId, userId, res);
      if (agent === null) return;

      const convs = await listConversations(userId, agentId, { strict: true });
      const current = convs[0] ?? null;
      // A pointer per row, nothing more: the transcript arrives from a second
      // read through `?conversationId=`, and there is no fold count to ship.
      // See `PastConversation` for why both fields are gone.
      const toRow = (c: ConversationRow): PastConversation => ({
        id: c.conversationId,
        // Fenced like every other label out of this file — see
        // CONVERSATION_TITLE_MAX_CHARS. A model wrote this string.
        title:
          fenceLine(c.title, CONVERSATION_TITLE_MAX_CHARS) ??
          'Untitled conversation',
        lastActivityAt: c.lastActivityAt ?? c.createdAt,
      });
      const past: PastConversation[] = convs.slice(1).map(toRow);
      const latest = current === null ? null : toRow(current);

      /*
        Which conversation the caller is asking to READ. `?conversationId=`
        opens that chat (any of the agent's, to carry on); without it we serve
        the most recent one. `latest` and `past` describe the whole list either
        way. Either way the ownership check below is the same, and it
        is `conversations:get` — not the list we just read — that decides.

        Read the key LOWERCASED. `http-server` projects the query string with
        `query[k.toLowerCase()] = v` (plugin.ts), so a camelCase key never
        arrives camelCase — a handler that reads `req.query.conversationId`
        gets `undefined` forever and silently serves the CURRENT conversation
        under a past row's title. The sibling `GetConversationQuery`
        (`wire/chat.ts`) reads `includethinking` for exactly this reason.
      */
      const requestedId = (req.query[CONVERSATION_ID_QUERY_KEY] ?? '').trim();
      const targetId =
        requestedId.length > 0 ? requestedId : (current?.conversationId ?? null);

      let thread: ThreadMessage[] = [];
      let threadConversationId: string | null = null;
      let liveReqId: string | null = null;
      let threadOrigin: string | null = null;
      let connectorAsks: AgentDetail['connectorAsks'] = [];
      let decisionsRead: WorkspaceReadStatus = 'ok';
      // Read whether or not there is a thread yet: the live panel needs it for
      // the first turn too (TASK-744).
      const connectors = await connectorNames(userId);
      if (targetId !== null) {
        let got: ConversationsGetOutput | null = null;
        try {
          got = await bus.call<ConversationsGetInput, ConversationsGetOutput>(
            'conversations:get',
            initCtx,
            { conversationId: targetId, userId },
          );
        } catch (err) {
          // Only the two ACL verdicts are benign here. Anything else — a DB
          // outage, a throw inside the projection — is a real fault, and
          // rendering it as "this agent has no history" would be a claim we
          // cannot back on top of a failure nobody was told about. Same
          // discrimination `routes-chat.ts` does on this hook.
          if (!isBenignConversationRead(err)) throw err;
          if (requestedId.length > 0) {
            // The caller named a conversation we cannot read. Answering 200
            // with an empty thread would render "this conversation is empty"
            // over a conversation that exists and is simply not theirs.
            res.status(404).json({ error: 'conversation-not-found' });
            return;
          }
          // The current conversation was deleted between the list and this
          // read. That is a benign race, not a server fault: degrade to "no
          // current conversation" rather than throwing a 500 at a user whose
          // only crime was refreshing at the wrong moment.
          initCtx.logger.warn('workspace_current_conversation_unreadable', {
            agentId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        if (got !== null) {
          // conversations:get is the authority on ownership. If it disagrees
          // with the list we just read, something drifted — refuse rather than
          // render one agent's transcript under another agent's name.
          if (
            got.conversation.agentId !== agentId ||
            got.conversation.userId !== userId
          ) {
            res.status(404).json({
              error: requestedId.length > 0 ? 'conversation-not-found' : 'agent-not-found',
            });
            return;
          }
          threadConversationId = got.conversation.conversationId;
          liveReqId = replyInFlight(got);
          const origin = got.conversation.origin;
          threadOrigin = typeof origin === 'string' ? origin : null;
          connectorAsks = connectorAsksIn(got.turns ?? [], got.displayEvents ?? []);
          /*
            The still-open decisions raised in THIS conversation, as cards at
            the end of the thread. They go last because that is where they
            happened: the agent got as far as an outward action and stopped to
            ask.

            There is deliberately no decision payload on this response. The
            client already has every row from GET /api/workspace/decisions, and
            a second copy travelling on a second route is precisely the
            two-producers bug this task exists to avoid.

            What DOES travel is how that read went. `decisionsRead` starts at
            `ok` for the no-conversation case and that is not a shrug: with no
            conversation there is no conversationId for a decision to belong
            to, so "nothing is waiting in this conversation" is true rather
            than unread.

            Read BEFORE the thread is shaped (TASK-517): the same open rows say
            which held steps are still being asked about, so a hold the person
            has since answered stops reading "waiting for you". Only an `ok`
            read may settle one — a failed read is unknown, and `unavailable`
            leaves them as the transcript recorded them.
          */
          const approvals = await approvalMessages(userId, agentId, threadConversationId);
          decisionsRead = approvals.status;
          thread = [
            ...buildThread(got.turns ?? [], got.displayEvents ?? [], approvals.live, connectors,
              await verifiedArtifacts(got.turns ?? [], agentId, userId), threadOrigin === 'web'),
            ...approvals.messages,
          ];
          thread = await withMemoryUsed(
            agentId,
            userId,
            threadConversationId,
            thread,
            got.turns ?? [],
          );
        }
      }

      // One read, both halves (TASK-498) — see `deriveState`. The state word
      // and the "Right now" line are two readings of the same record, and
      // taking them from two different sources is how the header came to say
      // "Working" over a phrase that was not there. Never read for someone the
      // agent is only shared with (TASK-1247, `activityFor`), who is also told
      // who shared it.
      const [activityLine, names] = await Promise.all([
        activityFor(agent, userId),
        sharedByNames(sharedByOwnerIds([agent], userId)),
      ]);

      res.status(200).json({
        agent: toWorkspaceAgent(
          agent,
          deriveState(activityLine),
          activityLine,
          standingOf(agent, userId, names),
        ),
        // There is no `permissions` here any more. The rail's three blocks have
        // their own producer — `GET /api/workspace/agents/:agentId/rail` — for
        // the reason the feed and the queue got theirs: one collection, one
        // producer, and a security claim that cannot be paginated or refreshed
        // separately from the panel it hangs off is a claim nobody can reload
        // when it looks wrong.
        conversationId: threadConversationId,
        liveReqId,
        origin: threadOrigin,
        thread,
        connectorAsks,
        decisions: { status: decisionsRead },
        past,
        latest,
        memory: await readMemory(agent, userId),
        connectorTools: connectorNamesToRows(connectors),
      } satisfies AgentDetail);
    },

    /**
     * GET /api/workspace/agents/:agentId/user-files — the root of the agent's
     * home.
     *
     * The Files tab, and the place that holds the agent's actual deliverables:
     * the agent's home is its cwd and HOME, so a file it writes without saying
     * where lands here.
     *
     * A thin wrapper over the splat handler with an empty path — the root is
     * just the directory whose key is `''`, and giving it its own body would
     * be two code paths for one answer.
     */
    async agentUserFiles(req: RouteRequest, res: RouteResponse): Promise<void> {
      await readUserFilesPath(req, res, '');
    },

    /**
     * GET /api/workspace/agents/:agentId/user-files/* — one path in the home.
     *
     * Answers a DIRECTORY listing or a FILE body depending on what the path
     * turns out to be, because the caller navigating a tree does not know
     * which it clicked until we tell it.
     *
     * The step order is the security property, not a style choice:
     *
     *   1. authenticate    — identity is the session's, never the request's.
     *   2. ACL             — `agents:resolve`, and a failure is 404.
     *   3. validate path   — `workspaceFilePath`, which decodes exactly once.
     *   4. only now, read.
     *
     * 2 before 3 matters more here than anywhere else on this surface. The
     * backing mount is ONE export holding EVERY agent's subtree, so a caller
     * poking at another tenant's agent must not be able to tell a malformed
     * path (400) from a well-formed one (404) — that difference is a free
     * oracle for mapping someone else's files, and this is the route where
     * there is something on the other side of it worth mapping.
     *
     * Below the ACL, the confinement is the sandbox provider's: it joins the
     * validated agentId itself and walks every component under it without following a symlink
     * (@ax/user-files-read), so an agent-planted link, even one swapped in
     * mid-read, cannot walk out of its own subtree. This route does not get to decide which subtree it reads —
     * it hands over an `owner` and the provider resolves the mount. That is
     * deliberate: one place decides, and it is the place that already owns the
     * per-agent mount for the live session.
     *
     * Note what is NOT filtered here: nothing is hidden by name. A directory
     * the user themselves named `memory/` or `.claude/` is their own file, and
     * hiding it would be a lie about their files.
     */
    async agentUserFile(req: RouteRequest, res: RouteResponse): Promise<void> {
      await readUserFilesPath(req, res, req.params['*'] ?? '');
    },

    /**
     * GET /api/workspace/agents/:agentId/download/user-files/* — the BYTES of
     * one file in the agent's home.
     *
     * A sibling of the read, not a mode of it: bytes and a JSON envelope are
     * different answers. It differs from the read in three ways:
     *
     *   - It refuses a DIRECTORY. The read route answers a listing there,
     *     because a caller walking a tree does not know which it clicked. A
     *     download does know — it is only ever offered on a file — so a folder
     *     arriving here is a malformed request, not a listing request.
     *   - It reads the WHOLE file (TASK-1014), never the preview's capped
     *     prefix. A truncated PDF is a corrupt PDF that looks exactly like a
     *     whole one, and the person would find out when they opened it, not
     *     when they clicked. So the bytes come through
     *     `sandbox:read-user-file-range`, a megabyte at a time, streamed with
     *     backpressure, and every range is checked to be the same, unchanged
     *     file. A file found changing before the first byte is a 409
     *     `file-changed`; one that changes after it is torn down mid-body
     *     rather than handed over as complete (`server/user-file-download.ts`).
     *   - It has a ceiling. A file over `USER_FILE_DOWNLOAD_MAX_BYTES` is a
     *     413 before any byte, said out loud, rather than a download that
     *     keeps a range reader busy for as long as a file that size takes.
     *
     * A read that fails is a 503, whatever it threw: a file the host could
     * not read is not a file that is missing (404), and not a crash (500).
     *
     * `?probe=1` (any value) asks without downloading (TASK-1022). Every
     * check above runs as it would for a download, and every refusal is the
     * download's own, up to the first byte. Then it answers
     * `200 {downloadable: true}` in place of the head and the bytes. Every
     * probe answer is `private, no-store`. The client asks first because it
     * hands the download itself to the browser, whose download bar cannot
     * say a 404, a 409 or a 413 in words.
     *
     * Without `?probe`, every refusal (the ACL's too) goes out torn: its
     * status, then a body cut short, which every engine walked fails rather
     * than saves (`realDownloadResponse`, TASK-1025).
     */
    async agentUserFileDownload(
      req: RouteRequest,
      raw: DownloadRouteResponse,
    ): Promise<void> {
      const probe = req.query['probe'] !== undefined;
      // Before the ACL, so EVERY probe answer (401 / 404 / 400 included) is
      // no-store, as on the chip's status route: an answer about this moment
      // must never come back from a cache later.
      if (probe) raw.header('cache-control', 'private, no-store');
      const real = probe
        ? undefined
        : realDownloadResponse(raw, initCtx.logger);
      const res = real?.res ?? raw;
      try {
        const userId = await authOr401(bus, initCtx, req, res);
        if (userId === null) return;
        const agentId = req.params.agentId ?? '';
        if (agentId.length === 0) {
          res.status(400).json({ error: 'missing-agent-id' });
          return;
        }
        // ACL FIRST — see `agentUserFile`. The home is ONE export holding every
        // tenant's subtree, so a 400-vs-404 split below this line would be an
        // oracle over somebody else's files.
        const agent = await resolveAgentOr404(bus, initCtx, agentId, userId, res);
        if (agent === null) return;

        // No root download: the root is a directory, and `workspaceFilePath`
        // rejects the empty string, so this is the same 400 a malformed path gets.
        const relPath = workspaceFilePath(req.params['*'] ?? '');
        if (relPath === null) {
          res.status(400).json({ error: 'invalid-path' });
          return;
        }

        // Read on the AGENT's ctx and owner: the provider joins `owner.agentId`
        // onto the export root, so the plugin's own initCtx would land in the
        // wrong subtree. Only the path's last segment names the saved file.
        await sendUserFileDownload({
          bus,
          ctx: agentWorkspaceCtx(agentId, userId),
          owner: userFilesOwner(agent, userId),
          relPath,
          downloadName: basenameOf(relPath),
          probe,
          res,
        });
      } finally {
        // A torn refusal's connection is cut before the handler returns, so
        // `http:response-sent` reports it as incomplete.
        await real?.settled();
      }
    },

    /**
     * GET /api/workspace/conversations/:conversationId/download/user-files/*
     * — a chat file chip's download (TASK-1012).
     *
     * A file the agent makes in its home during a turn gets a chip that names
     * it by its key there (an `agent_file` block), and the chip downloads it
     * here, live, from the file itself. There is no copy, so a file deleted
     * since is a 404 and a file changed since downloads as it is now. The
     * bytes half is the Files tab's own (`sendUserFileDownload`), so the
     * answers and the confinement are the ones the Files tab already has.
     *
     * Who may reach which file is THE CHIP ACL, `chipFileOr404`, shared with
     * the chip's status route below: the conversation must be the caller's
     * own, its agent must still be in their reach, and the agent comes from
     * the conversation, never from the request. Both checks run before the
     * key is validated, and nothing is read until all three have passed.
     *
     * `?probe=1` asks here the way it does on the Files tab's route
     * (TASK-1022): behind the same ACL, the same answers up to the first
     * byte, then `200 {downloadable: true}` instead of the bytes, all of them
     * no-store.
     *
     * Without `?probe`, every refusal (the chip ACL's too) goes out torn, as
     * on the Files tab's route (`realDownloadResponse`, TASK-1025).
     */
    async conversationAgentFileDownload(
      req: RouteRequest,
      raw: DownloadRouteResponse,
    ): Promise<void> {
      const probe = req.query['probe'] !== undefined;
      // Before the ACL, as on the Files tab's route: every probe answer is
      // no-store, the ACL's own included.
      if (probe) raw.header('cache-control', 'private, no-store');
      const real = probe
        ? undefined
        : realDownloadResponse(raw, initCtx.logger);
      const res = real?.res ?? raw;
      try {
        const chip = await chipFileOr404(req, res);
        if (chip === null) return;
        const { userId, agent, relPath } = chip;

        // The Files tab's download, on the agent's own ctx and owner. It owns
        // every answer from here on (404 / 400 not-a-file / 409 file-changed /
        // 413 / 422 page-refused / 503, and a probe's 200), and hands a web
        // page out as its guard-page copy (TASK-1300).
        await sendUserFileDownload({
          bus,
          ctx: agentWorkspaceCtx(agent.id, userId),
          owner: userFilesOwner(agent, userId),
          relPath,
          downloadName: basenameOf(relPath),
          probe,
          res,
        });
      } finally {
        // As on the Files tab's route: the cut comes before the handler returns.
        await real?.settled();
      }
    },

    /**
     * GET /api/workspace/conversations/:conversationId/status/user-files/*
     * — is a chat file chip's file still there? (TASK-1017)
     *
     * A chip names its file by its key and downloads it live, so a file the
     * agent deletes in a later turn used to keep reading "70.0 MB · Download"
     * until somebody clicked it and was told it was gone. The chip asks here
     * instead, when it mounts and after each turn, and says "No longer
     * available" up front.
     *
     * The download's own ACL (`chipFileOr404`), in the same order, and then
     * ONE range read of length 0 (`sendUserFileStatus`): the provider walks
     * and confines the path exactly as for a download and reads none of the
     * file, and on k8s that read is the host mount's, so no pod is started.
     * All it can tell anyone is whether a file they could already download
     * from that agent's Files tab is there right now.
     */
    async conversationAgentFileStatus(
      req: RouteRequest,
      res: DownloadRouteResponse,
    ): Promise<void> {
      // Before the ACL, so EVERY status answer (401 / 404 / 400 included) is
      // no-store: the chip re-asks after each turn and must never get a
      // cached one.
      res.header('cache-control', 'private, no-store');
      const chip = await chipFileOr404(req, res);
      if (chip === null) return;
      const { userId, agent, relPath } = chip;

      // On the agent's own ctx and owner, as the download reads. It owns every
      // answer from here on (200 / 404 / 400 not-a-file / 503).
      await sendUserFileStatus({
        bus,
        ctx: agentWorkspaceCtx(agent.id, userId),
        owner: userFilesOwner(agent, userId),
        relPath,
        res,
      });
    },

    /**
     * GET /api/workspace/agents/:agentId/rail — the right-hand rail.
     *
     * THE ACL FOR `agent-activity:get` LIVES HERE. That hook has none of its
     * own — it answers for whatever agentId it is handed, and documents that
     * whoever mounts it owes the route a check. `resolveAgentOr404` is that
     * check: without it, any signed-in user could read any other user's agent's
     * activity line by guessing an id. And since TASK-1247 resolving is not
     * enough on its own: someone a personal agent is only shared with resolves
     * it, and `activityFor` still never reads its line for them.
     *
     * Four independent reads, four independent statuses. A section that has no
     * producer in this deployment and a section whose producer we could not
     * read are DIFFERENT answers, and neither of them is an empty array — on
     * this surface an empty array is a claim about the agent's reach.
     */
    async rail(req: RouteRequest, res: RouteResponse): Promise<void> {
      // With the admin bit (TASK-1212): whether this reader may take a team
      // agent's site back is the agent's manage check, asked as them.
      const actor = await authActorOr401(bus, initCtx, req, res);
      if (actor === null) return;
      const userId = actor.id;
      const agentId = req.params.agentId ?? '';
      if (agentId.length === 0) {
        res.status(400).json({ error: 'missing-agent-id' });
        return;
      }
      const agent = await resolveAgentOr404(bus, initCtx, agentId, userId, res);
      if (agent === null) return;

      const [activity, permissions, grants, counters] = await Promise.all([
        // Never read for someone the agent is only shared with (TASK-1247).
        activityFor(agent, userId),
        readPermissions(agent),
        readGrants(actor, agent),
        readCounters(userId, agentId),
      ]);
      res
        .status(200)
        .json({ activity, permissions, grants, counters } satisfies AgentRailData);
    },

    /**
     * POST /api/workspace/agents/:agentId/grants/revoke — take one back.
     *
     * The body carries the `ref` the rail handed out, verbatim. Nothing here
     * parses a display string to find its target: a revoke that re-derived what
     * to remove from what a row happened to say is a revoke that can remove the
     * wrong thing.
     *
     * `revoked: false` is a real answer — the grant was already gone — and it
     * is reported as one rather than dressed up as success.
     *
     * A site goes for everyone who uses the agent (TASK-1212), so taking one
     * back is for a personal agent's owners or a team agent's managers. A
     * plain member, or someone a personal agent is only shared with
     * (TASK-1246), is 403 `forbidden` and nothing is removed.
     */
    async revokeGrant(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await authActorOr401(bus, initCtx, req, res);
      if (actor === null) return;
      const userId = actor.id;
      const agentId = req.params.agentId ?? '';
      if (agentId.length === 0) {
        res.status(400).json({ error: 'missing-agent-id' });
        return;
      }
      const agent = await resolveAgentOr404(bus, initCtx, agentId, userId, res);
      if (agent === null) return;

      let parsed: unknown;
      try {
        parsed = JSON.parse(req.body.toString('utf-8')) as unknown;
      } catch {
        res.status(400).json({ error: 'invalid-json' });
        return;
      }
      const ref = readGrantRef((parsed as { ref?: unknown } | null)?.ref);
      if (ref === null) {
        res.status(400).json({ error: 'invalid-grant' });
        return;
      }

      // A site is the AGENT's (TASK-1212). `host-grants:revoke({ agentId,
      // host })` takes it off for everyone who uses the agent, whoever added
      // it, and checks no ACL of its own. So the check below is all that
      // stands between a team's plain member and every teammate's site, and
      // nothing past it runs without an explicit yes.
      //
      // One of a personal agent's owners needs no further question: the
      // resolve above said so (`isOwner`). It is no longer enough that the
      // agent is personal: since TASK-1246 agents:resolve also admits the
      // people it is shared with. Anyone else — one of those, a team agent's
      // member, or anyone on an agent whose visibility we were not told —
      // takes the agent's manage check, asked as the person, the rule the
      // rail's Revoke was drawn from. Its one "no" is `allowed: false`, a 403.
      // A missing check is 503 and a fault rethrows to the router's 5xx,
      // because a fault is not a denial (TASK-803, and the hook's own
      // contract). Neither removes anything.
      if (ref.grant === 'site') {
        if (!bus.hasService('host-grants:revoke')) {
          res.status(503).json({ error: 'grants-unavailable' });
          return;
        }
        if (!ownsPersonalAgent(agent)) {
          if (!bus.hasService('agents:can-manage-connectors')) {
            res.status(503).json({ error: 'grants-unavailable' });
            return;
          }
          let mayManage: boolean;
          try {
            mayManage = await askCanManageConnectors(agentId, actor);
          } catch (err) {
            if (err instanceof PluginError && err.code === 'not-found') {
              res.status(404).json({ error: 'agent-not-found' });
              return;
            }
            throw err;
          }
          if (!mayManage) {
            res.status(403).json({ error: 'forbidden' });
            return;
          }
        }
        const out = await bus.call<HostGrantsRevokeInput, HostGrantsRevokeOutput>(
          'host-grants:revoke',
          initCtx,
          { agentId, host: ref.host },
        );
        res.status(200).json({ revoked: out.revoked === true });
        return;
      }

      // An approved capability stays the reader's own: the (userId, agentId)
      // pair is the key on the write below. A ref naming somebody else's
      // skill simply matches no row, so there is nothing to widen.
      if (!bus.hasService('skills:approved-caps-revoke')) {
        res.status(503).json({ error: 'grants-unavailable' });
        return;
      }
      const out = await bus.call<ApprovedCapsRevokeInput, ApprovedCapsRevokeOutput>(
        'skills:approved-caps-revoke',
        initCtx,
        {
          ownerUserId: userId,
          agentId,
          kind: ref.capKind,
          value: ref.value,
          ...(ref.skillId !== null
            ? { skillId: ref.skillId }
            : { connectorId: ref.connectorId ?? '' }),
        },
      );
      res.status(200).json({ revoked: out.cleared === true });
    },

    /**
     * GET /api/workspace/agents/:agentId/abilities — the three "Other
     * abilities" switches (TASK-738).
     *
     * ACL is `agents:resolve`, and a refusal is a 404 like every per-agent
     * route here. Anyone it lets in reads the switches: a personal agent's
     * owners and the people it is shared with, a team agent's members. The
     * write is narrower (TASK-1246): on a personal agent only its owners flip
     * one, so someone it is only shared with gets a 403 there.
     */
    async abilities(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const agentId = req.params.agentId ?? '';
      if (agentId.length === 0) {
        res.status(400).json({ error: 'missing-agent-id' });
        return;
      }
      const agent = await resolveAgentOr404(bus, initCtx, agentId, userId, res);
      if (agent === null) return;
      if (!bus.hasService('tool-policy:list-agent-overrides')) {
        // No verdict store: there is nothing a switch could change, and three
        // "on" switches would claim a control that does not exist.
        res.status(503).json({ error: 'abilities-unavailable' });
        return;
      }
      const out = await bus.call<{ agentId: string }, ToolPolicyListAgentOverridesOutput>(
        'tool-policy:list-agent-overrides',
        agentWorkspaceCtx(agentId, userId),
        { agentId },
      );
      res.status(200).json({ abilities: abilitiesFrom(out) } satisfies AgentAbilitiesRead);
    },

    /**
     * PUT /api/workspace/agents/:agentId/abilities — flip ONE switch.
     *
     * Off writes a `deny` override; on CLEARS the override (never writes
     * `allow`), so turning a switch back on returns the tool to whatever the
     * deployment's own rules say — it can never loosen past them. The answer
     * is the re-read state, so the browser shows what the store holds rather
     * than what it asked for.
     *
     * A switch governs every run of the agent, so on a personal agent only
     * its owners flip one (TASK-1246, {@link refusedUnlessOwnerOrTeam}: 403
     * before the store is touched); any member of a team agent still may.
     */
    async setAbility(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const agentId = req.params.agentId ?? '';
      if (agentId.length === 0) {
        res.status(400).json({ error: 'missing-agent-id' });
        return;
      }
      const agent = await resolveAgentOr404(bus, initCtx, agentId, userId, res);
      if (agent === null) return;
      if (refusedUnlessOwnerOrTeam(agent, res)) return;
      if (
        !bus.hasService('tool-policy:set-agent-override') ||
        !bus.hasService('tool-policy:list-agent-overrides')
      ) {
        res.status(503).json({ error: 'abilities-unavailable' });
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(req.body.toString('utf-8')) as unknown;
      } catch {
        res.status(400).json({ error: 'invalid-json' });
        return;
      }
      const body = parsed as { ability?: unknown; enabled?: unknown } | null;
      if (!isAgentAbility(body?.ability) || typeof body?.enabled !== 'boolean') {
        res.status(400).json({ error: 'invalid-ability' });
        return;
      }

      const ctx = agentWorkspaceCtx(agentId, userId);
      const wrote = await bus.call<
        ToolPolicySetAgentOverrideInput,
        ToolPolicySetAgentOverrideOutput
      >('tool-policy:set-agent-override', ctx, {
        agentId,
        toolKey: ABILITY_TOOL_KEYS[body.ability],
        verdict: body.enabled ? null : 'deny',
      });
      if (wrote.ok !== true) {
        // Neither `deny` nor a clear can be looser than a ceiling, so this is
        // the store refusing for a reason of its own. Say so; never "saved".
        res.status(409).json({ error: 'ability-not-saved', reason: wrote.reason });
        return;
      }
      const out = await bus.call<{ agentId: string }, ToolPolicyListAgentOverridesOutput>(
        'tool-policy:list-agent-overrides',
        ctx,
        { agentId },
      );
      res.status(200).json({ abilities: abilitiesFrom(out) } satisfies AgentAbilitiesRead);
    },

    /**
     * GET /api/workspace/agents/:agentId/connectors — the Connectors tab's
     * list (TASK-739, connectors-rail slice 6).
     *
     * The list is `connectors:list-effective` — the SAME union a session opens
     * with (this agent's attachments ∪ the caller's own legacy connectors,
     * minus this agent's exclusions) — so the rail cannot show a different
     * set than the agent actually gets. Read under the caller, as a session
     * opened by the caller would be.
     */
    async connectors(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await authActorOr401(bus, initCtx, req, res);
      if (actor === null) return;
      const userId = actor.id;
      const agentId = req.params.agentId ?? '';
      if (agentId.length === 0) {
        res.status(400).json({ error: 'missing-agent-id' });
        return;
      }
      const agent = await resolveAgentOr404(bus, initCtx, agentId, userId, res);
      if (agent === null) return;
      if (!bus.hasService('connectors:list-effective')) {
        res.status(503).json({ error: 'connectors-unavailable' });
        return;
      }
      const out = await listEffectiveConnectors(agent, userId);
      const rows = toConnectorRows(out);
      const teamAgent = agent.visibility === 'team';
      // TASK-798 — asked even for an empty list: it also decides whether the
      // tab offers Add at all.
      // TASK-813 — sign-in / team key ON a team agent is its own question.
      const [health, manageable, sharedCredentials] = await Promise.all([
        connectorHealth(agentId, actor, rows.map((r) => r.id), out, connectorsNotLoaded(out)),
        connectorsManageable(agentId, actor),
        sharedCredentialsAllowed(agentId, teamAgent, actor),
      ]);
      res.status(200).json({
        connectors: rows.map((r) => {
          const setup = setupForCaller(health.setup.get(r.id), agent, sharedCredentials);
          const signedIn = health.signedIn.get(r.id);
          return {
            ...r,
            health: health.health.get(r.id) ?? 'ok',
            // Only a TEAM agent's expired sign-in is "shared": a personal
            // agent's agent-scope sign-in has no team, so it reads as the
            // plain needs-reconnect state ("Sign in again").
            ...(teamAgent && health.sharedSignIn.has(r.id) ? { sharedSignIn: true as const } : {}),
            ...(setup !== undefined ? { setup } : {}),
            // Slice 4 — for every viewer, a team agent's members included.
            ...(signedIn !== undefined ? { signedIn } : {}),
            removable: manageable,
          };
        }),
        shared: teamAgent,
        manageable,
        sharedCredentials,
        connectorsSupported: runnerLoadsConnectors(agent.runner),
      } satisfies AgentConnectorsRead);
    },

    /**
     * PUT /api/workspace/agents/:agentId/connectors/:connectorId/key
     * `{ slot, payloadB64 }` — save this agent's own key for one slot
     * (TASK-813; renamed from `…/team-key` and opened to personal agents in
     * slice 3): an agent-scope api-key the agent's runs use. Saving over a
     * saved key replaces it (TASK-854). The rail's "Add key" on a row whose
     * per-agent key is missing.
     *
     * Only whoever may choose the agent's account may — a team agent's team
     * admin, a personal agent's owner ({@link askMayStoreOnAgent}); a
     * workspace admin who is neither is refused. Every check runs, in order,
     * before the vault is written, and each fails closed:
     *
     *   1–4. the agent-key gate ({@link agentKeyGate}), with a
     *      well-formed body — `slot` + strict base64 `payloadB64` ≤ 16 KiB
     *      that decodes to something (400 `invalid-json` / `invalid-body` /
     *      `invalid-key`) — checked after the permission and before the
     *      connector, and `slot` one of the connector's api-key slots (400
     *      `unknown-slot`);
     *   5. the vault would let the agent's users READ that ref from the agent
     *      (`credentials:authorize-agent:account`, TASK-788): a key nobody can
     *      use is not saved (409 `agent-key-unavailable`; absent or faulting →
     *      503).
     *
     * Then `credentials:set` at scope `agent`. A failure there is a 502
     * `agent-key-not-saved`. The key and `payloadB64` are never logged or
     * echoed; errors are logged by name only.
     */
    async setAgentKey(req: RouteRequest, res: RouteResponse): Promise<void> {
      const gate = await agentKeyGate(req, res, readAgentKeyBody);
      if (gate === null) return;
      const { actor, agentId, connectorId, ctx, failed } = gate;
      const check = gate.checks.find((c) => c.slot === gate.body.slot);
      if (check === undefined) {
        res.status(400).json({ error: 'unknown-slot' });
        return;
      }
      const ref = check.ref;

      if (!bus.hasService('credentials:authorize-agent:account')) {
        res.status(503).json({ error: 'connectors-unavailable' });
        return;
      }
      let readable: boolean;
      try {
        const r = await bus.call<CredentialsAuthorizeAgentInput, CredentialsAuthorizeAgentOutput>(
          'credentials:authorize-agent:account',
          ctx,
          { userId: actor.id, agentId, ref },
        );
        readable = r?.allowed === true;
      } catch (err) {
        failed('authorize', err);
        return;
      }
      if (!readable) {
        res.status(409).json({ error: 'agent-key-unavailable' });
        return;
      }

      if (!bus.hasService('credentials:set')) {
        res.status(503).json({ error: 'credentials-unavailable' });
        return;
      }
      try {
        await bus.call<CredentialsSetInput, unknown>('credentials:set', ctx, {
          scope: 'agent',
          ownerId: agentId,
          ref,
          kind: 'api-key',
          payload: gate.body.payload,
        });
      } catch (err) {
        initCtx.logger.warn('workspace_agent_key_save_failed', {
          agentId,
          connectorId,
          name: err instanceof Error ? err.name : 'unknown',
        });
        res.status(502).json({ error: 'agent-key-not-saved' });
        return;
      }
      initCtx.logger.info('workspace_agent_key_saved', { agentId, connectorId });
      res.status(200).json({ saved: true });
    },

    /**
     * POST /api/workspace/agents/:agentId/connectors `{ connectorId, keys? }`
     * — add one connector to this agent, all or nothing (slice 3).
     *
     * What the connector needs decides how (from its definition,
     * `connectors:get`):
     *
     *   - an OAuth sign-in: 409 `connector-needs-sign-in`. An OAuth connector
     *     is added by its sign-in — @ax/mcp-oauth's callback attaches it once
     *     the token is written — so it is never attached here.
     *   - a per-agent key (`keyMode: 'personal'`): `keys` must name every
     *     api-key slot (400 `connector-needs-key` otherwise; a slot it does
     *     not have is 400 `unknown-slot`). Each key is written ON the agent
     *     (`credentials:set`, scope `agent`), then the connector is attached.
     *     If a write or the attach fails, every key this request wrote is
     *     deleted again and the answer is that first failure's — so nothing
     *     is half-added.
     *     A connector already on the agent is 409 `already-attached` before
     *     anything is written: replacing a key is PUT …/key.
     *   - a shared key (`keyMode: 'workspace'`) or nothing: `keys` is refused
     *     (400 `keys-not-accepted`), and a shared key must already exist
     *     ({@link sharedKeyGate}).
     *
     * Who may: `agents:attach-connector` is atomic (two people attaching at
     * once never lose either write) and owns the rule (TASK-798) that on a
     * team agent only its owner (a team admin) or a workspace admin may
     * attach at all; its refusal is a 403 here. This route ASKS @ax/agents
     * the TASK-798 question up front on a team agent, and (TASK-1246) on a
     * personal agent the caller doesn't own (someone it is only shared
     * with), so neither's request ever makes the host read or write a
     * credential on their behalf. That ask (TASK-803) is a 403 only for the
     * hook's explicit `allowed: false`; a fault propagates (5xx) and a
     * missing hook is a 503, so a person is never told "forbidden" about a
     * question that was never answered.
     *
     * A key write is further gated, before anything is written, on whoever
     * may choose the agent's account ({@link askMayStoreOnAgent}: a team
     * agent's team admin, a personal agent's owner) and on the vault's
     * agent-store question per ref (`credentials:authorize-agent:account`
     * with `purpose: 'store'`, 403 `agent-store-refused`). Keys are never
     * logged or echoed; failures are logged by error name only.
     */
    async attachConnector(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await authActorOr401(bus, initCtx, req, res);
      if (actor === null) return;
      const agentId = req.params.agentId ?? '';
      if (agentId.length === 0) {
        res.status(400).json({ error: 'missing-agent-id' });
        return;
      }
      const agent = await resolveAgentOr404(bus, initCtx, agentId, actor.id, res);
      if (agent === null) return;
      const body = readAttachBody(req.body);
      if (!body.ok) {
        res.status(400).json({ error: body.error });
        return;
      }
      const { connectorId, keys } = body.value;
      if (!bus.hasService('agents:attach-connector')) {
        res.status(503).json({ error: 'connectors-unavailable' });
        return;
      }
      const teamAgent = agent.visibility === 'team';
      // TASK-798 — refuse a team agent's plain member before anything below
      // reads or writes a credential for them. The hook decides again.
      // TASK-1246 — the same for someone a personal agent is only shared
      // with: agents:resolve admits them too, but only its owners add to it
      // (a workspace admin too: the hook's own bypass, asked with the admin
      // bit). Its owners skip the ask, as before.
      // TASK-803 — 403 ONLY on the hook's explicit `allowed: false`. A fault
      // (a rejection, a reply with no verdict) rethrows so the router answers
      // 5xx and logs it, and a missing hook is 503 — never "forbidden". All
      // three still stop here: nothing below runs without a yes.
      const askFirst = teamAgent
        ? !actor.isAdmin
        : agent.visibility === 'personal' && !ownsPersonalAgent(agent);
      if (askFirst) {
        if (!bus.hasService('agents:can-manage-connectors')) {
          res.status(503).json({ error: 'connectors-unavailable' });
          return;
        }
        let mayManage: boolean;
        try {
          mayManage = await askCanManageConnectors(agentId, actor);
        } catch (err) {
          if (err instanceof PluginError && err.code === 'not-found') {
            res.status(404).json({ error: 'agent-not-found' });
            return;
          }
          throw err;
        }
        if (!mayManage) {
          res.status(403).json({ error: 'forbidden' });
          return;
        }
      }

      const ctx = agentWorkspaceCtx(agentId, actor.id);
      if (!bus.hasService('connectors:get')) {
        res.status(503).json({ error: 'connectors-unavailable' });
        return;
      }
      let connector: Connector;
      try {
        const out = await bus.call<{ userId: string; connectorId: string }, { connector: Connector }>(
          'connectors:get',
          ctx,
          { userId: actor.id, connectorId },
        );
        connector = out.connector;
      } catch (err) {
        if (err instanceof PluginError && err.code === 'not-found') {
          res.status(404).json({ error: 'connector-not-found' });
          return;
        }
        initCtx.logger.warn('workspace_connector_attach_check_failed', {
          connectorId,
          step: 'connector',
          name: err instanceof Error ? err.name : 'unknown',
        });
        res.status(503).json({ error: 'connector-check-failed' });
        return;
      }
      const checks = credentialChecks(connector);

      // An OAuth connector is added by its sign-in callback, never here.
      if (checks.some((c) => c.signIn)) {
        res.status(409).json({
          error: 'connector-needs-sign-in',
          message: 'This connector is added by signing in to it.',
        });
        return;
      }

      const keySlots = connector?.keyMode === 'workspace' ? [] : checks;
      if (keySlots.length === 0) {
        // A shared-key or no-auth connector: nothing of the agent's to write.
        if (keys !== undefined) {
          res.status(400).json({ error: 'keys-not-accepted' });
          return;
        }
        const gate = await sharedKeyGate(bus, ctx, initCtx.logger, actor, connector);
        if (!gate.ok) {
          res
            .status(gate.status)
            .json(gate.message === undefined ? { error: gate.error } : { error: gate.error, message: gate.message });
          return;
        }
        let changed: boolean;
        try {
          changed = await attachToAgent(ctx, actor, agentId, connectorId);
        } catch (err) {
          if (connectorWriteRefused(res, err)) return;
          throw err;
        }
        res.status(200).json({ attached: true, changed });
        return;
      }

      // A per-agent key connector: every slot's key, in this request.
      const given = keys ?? [];
      if (given.some((k) => !keySlots.some((c) => c.slot === k.slot))) {
        res.status(400).json({ error: 'unknown-slot' });
        return;
      }
      const planned = keySlots.map((c) => ({ ref: c.ref, key: given.find((k) => k.slot === c.slot) }));
      if (planned.some((p) => p.key === undefined)) {
        res.status(400).json({
          error: 'connector-needs-key',
          message: 'Add the key this connector needs, then add it.',
        });
        return;
      }

      // Who may choose this agent's account, then the vault's agent-store
      // question per ref — both before anything is written.
      if (!mayStoreOnAgentAskable(teamAgent)) {
        res.status(503).json({ error: 'connectors-unavailable' });
        return;
      }
      let mayStore: boolean;
      try {
        mayStore = await askMayStoreOnAgent(agentId, teamAgent, actor);
      } catch (err) {
        if (err instanceof PluginError && err.code === 'not-found') {
          res.status(404).json({ error: 'agent-not-found' });
          return;
        }
        throw err;
      }
      if (!mayStore) {
        res.status(403).json({ error: 'forbidden' });
        return;
      }
      if (!bus.hasService('credentials:authorize-agent:account')) {
        res.status(503).json({ error: 'connectors-unavailable' });
        return;
      }
      for (const { ref } of planned) {
        let storable: boolean;
        try {
          const r = await bus.call<CredentialsAuthorizeAgentInput, CredentialsAuthorizeAgentOutput>(
            'credentials:authorize-agent:account',
            ctx,
            { userId: actor.id, agentId, ref, purpose: 'store' },
          );
          storable = r?.allowed === true;
        } catch (err) {
          initCtx.logger.warn('workspace_connector_attach_check_failed', {
            connectorId,
            step: 'authorize',
            name: err instanceof Error ? err.name : 'unknown',
          });
          res.status(503).json({ error: 'connector-check-failed' });
          return;
        }
        if (!storable) {
          res.status(403).json({ error: 'agent-store-refused' });
          return;
        }
      }
      // Already on the agent: this is not an Add. Writing would overwrite the
      // agent's working key, and a refused attach would then delete it.
      // Replacing a key is PUT …/connectors/:connectorId/key.
      if (!bus.hasService('connectors:list-effective')) {
        res.status(503).json({ error: 'connectors-unavailable' });
        return;
      }
      let onAgent: boolean;
      try {
        const effective = await listEffectiveConnectors(agent, actor.id);
        onAgent = (Array.isArray(effective?.connectors) ? effective.connectors : []).some(
          (c) => c?.summary?.id === connectorId,
        );
      } catch (err) {
        initCtx.logger.warn('workspace_connector_attach_check_failed', {
          connectorId,
          step: 'effective',
          name: err instanceof Error ? err.name : 'unknown',
        });
        res.status(503).json({ error: 'connector-check-failed' });
        return;
      }
      if (onAgent) {
        res.status(409).json({ error: 'already-attached' });
        return;
      }
      // A write that cannot be undone is not made: no delete, no Add.
      if (!bus.hasService('credentials:set') || !bus.hasService('credentials:delete')) {
        res.status(503).json({ error: 'credentials-unavailable' });
        return;
      }

      // Every ref a write was ATTEMPTED for — a write that threw may still
      // have landed, and deleting an absent row is a quiet success.
      const attempted: string[] = [];
      const undo = async (): Promise<void> => {
        // `complete`: every delete landed. A `false` means an agent-scope key
        // row may survive (unreadable without the attachment, but still there).
        let complete = true;
        for (const ref of attempted) {
          try {
            await bus.call<CredentialsDeleteInput, unknown>('credentials:delete', ctx, {
              scope: 'agent',
              ownerId: agentId,
              ref,
            });
          } catch (err) {
            complete = false;
            initCtx.logger.warn('workspace_connector_key_rollback_failed', {
              agentId,
              connectorId,
              name: err instanceof Error ? err.name : 'unknown',
            });
          }
        }
        initCtx.logger.info('workspace_connector_key_rolled_back', {
          agentId,
          connectorId,
          complete,
        });
      };
      for (const { ref, key } of planned) {
        attempted.push(ref);
        try {
          await bus.call<CredentialsSetInput, unknown>('credentials:set', ctx, {
            scope: 'agent',
            ownerId: agentId,
            ref,
            kind: 'api-key',
            payload: key!.payload,
          });
        } catch (err) {
          initCtx.logger.warn('workspace_connector_key_save_failed', {
            agentId,
            connectorId,
            name: err instanceof Error ? err.name : 'unknown',
          });
          await undo();
          res.status(502).json({ error: 'connector-key-not-saved' });
          return;
        }
      }
      // REVIEW FOCUS — the attach is refused (or throws) after the keys were
      // written: undo them, then answer exactly as a refused attach does.
      let changed: boolean;
      try {
        changed = await attachToAgent(ctx, actor, agentId, connectorId);
      } catch (err) {
        await undo();
        if (connectorWriteRefused(res, err)) return;
        throw err;
      }
      initCtx.logger.info('workspace_connector_key_saved', { agentId, connectorId });
      res.status(200).json({ attached: true, changed });
    },

    /**
     * DELETE /api/workspace/agents/:agentId/connectors/:connectorId —
     * "Remove from <agent>".
     *
     * What removing means depends on where the connector came from, and the
     * server works that out from the same effective list the tab drew:
     * an `attached` one is detached; the caller's own `legacy-owned` one is
     * EXCLUDED from this agent (the connector, and every other agent using
     * it, are untouched — product decision 4). A connector
     * that is not in this agent's list is a 404, never a silent exclusion.
     *
     * Removing anything from a TEAM agent takes it away from every member, so
     * it is the agent's owner (a team admin) or a workspace admin only
     * (every connector, TASK-798). @ax/agents
     * enforces that inside `agents:detach-connector`; its `forbidden` is a
     * 403 here, and nothing is cleaned up. The GET's `removable` is only the
     * same answer shown ahead of time.
     *
     * After the detach lands, what this agent held for the connector goes
     * too: its per-tool choices (tool-policy overrides under the connector's
     * tool namespaces) and the access the caller approved for it. Those are
     * best-effort — the agent can no longer reach the connector, so a leftover
     * row is inert — and a miss is reported as `cleanup: 'partial'` rather
     * than dressed up as complete.
     *
     * Last (slice 3), what the connector's account was on THIS agent goes
     * too ({@link removeAgentCredentials}): its OAuth sign-in
     * (`mcp-oauth:remove-shared-sign-in`, which also clears the agent's
     * reconnect marker) and its per-agent keys (`credentials:delete` at scope
     * `agent`). Never a shared (company) key, never a person's own row, never
     * another agent's. Best-effort like the rest of the cleanup — a leftover
     * row is unreadable once the connector is off the agent — and a miss is
     * `cleanup: 'partial'`.
     */
    async removeConnector(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await authActorOr401(bus, initCtx, req, res);
      if (actor === null) return;
      const agentId = req.params.agentId ?? '';
      if (agentId.length === 0) {
        res.status(400).json({ error: 'missing-agent-id' });
        return;
      }
      const connectorId = req.params.connectorId ?? '';
      if (!isConnectorId(connectorId)) {
        res.status(400).json({ error: 'invalid-connector' });
        return;
      }
      const agent = await resolveAgentOr404(bus, initCtx, agentId, actor.id, res);
      if (agent === null) return;
      if (
        !bus.hasService('connectors:list-effective') ||
        !bus.hasService('agents:detach-connector')
      ) {
        res.status(503).json({ error: 'connectors-unavailable' });
        return;
      }
      const out = await listEffectiveConnectors(agent, actor.id);
      const entry = (Array.isArray(out?.connectors) ? out.connectors : []).find(
        (c) => c?.summary?.id === connectorId,
      );
      if (entry === undefined) {
        res.status(404).json({ error: 'connector-not-found' });
        return;
      }
      const ctx = agentWorkspaceCtx(agentId, actor.id);
      try {
        await bus.call<AgentsDetachConnectorInput, AgentsConnectorChangeOutput>(
          'agents:detach-connector',
          ctx,
          {
            actor: { userId: actor.id, isAdmin: actor.isAdmin },
            agentId,
            connectorId,
            exclude: entry.source !== 'attached',
          },
        );
      } catch (err) {
        if (connectorWriteRefused(res, err)) return;
        throw err;
      }
      const complete = await clearConnectorLeftovers(
        ctx,
        actor.id,
        agentId,
        connectorId,
        Array.isArray(entry.toolNamespaces) ? entry.toolNamespaces : [],
      );
      const credentialsGone = await removeAgentCredentials(ctx, agentId, connectorId, entry);
      res.status(200).json({
        removed: true,
        cleanup: complete && credentialsGone ? 'complete' : 'partial',
      } satisfies AgentConnectorRemoved);
    },

    /**
     * GET /api/workspace/agents/:agentId/connectors/:connectorId/tools
     * [?refresh=1] — one connector's tools, with what THIS agent gets for
     * each (TASK-742, connectors-rail slice 9).
     *
     * The connector must be in the agent's effective list — the set a session
     * actually opens with — or it is a 404: a details view for a connector the
     * agent does not have would offer choices that govern nothing.
     *
     * The tool list is best-effort (an unreachable server, or a preset without
     * `connectors:describe-tools`, answers `status` and no inventory rows), but
     * a choice the agent already HOLDS is always shown, as a row of its own,
     * even when the server cannot be asked right now — a deny that vanished
     * from the screen whenever the vendor was down would be a control that
     * hides its own state.
     *
     * Each row's `ceiling` is the loosest choice THIS caller may pick (the
     * admin's limit, lowered to Ask first for a plain member of a team agent on
     * an OAuth tool — TASK-809) and `verdict` is the strictest of the admin's
     * limit (none for an OAuth tool) and the agent's own choice: what the gate
     * does, not what was asked for. So a `verdict` looser than `ceiling` means
     * a connector manager chose it; the rail names them in its tooltip
     * (TASK-819). A ceiling the store does not report reads as `hold`, the
     * gate's own default for a connector tool nobody has decided on.
     *
     * Titles and descriptions are the connector server's words — untrusted,
     * fenced and clamped here, at the boundary, so no renderer has to remember.
     */
    async connectorTools(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await authActorOr401(bus, initCtx, req, res);
      if (actor === null) return;
      const userId = actor.id;
      const agentId = req.params.agentId ?? '';
      if (agentId.length === 0) {
        res.status(400).json({ error: 'missing-agent-id' });
        return;
      }
      const connectorId = req.params.connectorId ?? '';
      if (!isConnectorId(connectorId)) {
        res.status(400).json({ error: 'invalid-connector' });
        return;
      }
      const agent = await resolveAgentOr404(bus, initCtx, agentId, userId, res);
      if (agent === null) return;
      if (!bus.hasService('connectors:list-effective')) {
        res.status(503).json({ error: 'connectors-unavailable' });
        return;
      }
      if (
        !bus.hasService('tool-policy:list-agent-overrides') ||
        !bus.hasService('tool-policy:get-connector-defaults')
      ) {
        // No verdict store: every choice on this screen would be a control
        // that changes nothing.
        res.status(503).json({ error: 'tool-permissions-unavailable' });
        return;
      }
      const effective = await listEffectiveConnectors(agent, userId);
      const entry = (Array.isArray(effective?.connectors) ? effective.connectors : []).find(
        (c) => c?.summary?.id === connectorId,
      );
      if (entry === undefined) {
        res.status(404).json({ error: 'connector-not-found' });
        return;
      }
      const namespaces = ownToolNamespaces(entry);
      const own = new Set(namespaces);
      const ctx = agentWorkspaceCtx(agentId, userId);

      let status: AgentConnectorToolsRead['status'] = 'unknown';
      let checkedAt: string | null = null;
      let inventory: DescribeToolsInventoryOutput['tools'] = [];
      if (namespaces.length > 0 && bus.hasService('connectors:describe-tools')) {
        try {
          const out = await bus.call<DescribeToolsInput, DescribeToolsInventoryOutput>(
            'connectors:describe-tools',
            ctx,
            {
              userId,
              agentId,
              connectorId,
              ...(req.query.refresh === '1' && { force: true }),
            },
          );
          status = INVENTORY_STATUSES.has(out?.status) ? out.status : 'unknown';
          checkedAt = typeof out?.checkedAt === 'string' ? out.checkedAt : null;
          inventory = Array.isArray(out?.tools) ? out.tools : [];
        } catch (err) {
          // The list is a convenience, never a gate: a failed lookup reads as
          // "we can't list them right now", and held choices still show.
          initCtx.logger.warn('workspace_connector_tools_inventory_failed', {
            agentId,
            connectorId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      const defaults = new Map<string, AgentToolVerdict>();
      const agentSourced = new Set<string>();
      if (namespaces.length > 0) {
        const out = await bus.call<GetConnectorDefaultsInput, GetConnectorDefaultsOutput>(
          'tool-policy:get-connector-defaults',
          ctx,
          { connectorId, toolNamespaces: namespaces },
        );
        for (const d of Array.isArray(out?.defaults) ? out.defaults : []) {
          if (typeof d?.toolKey !== 'string') continue;
          // An unreadable verdict fails closed: Ask first, never Allow.
          defaults.set(d.toolKey, isToolVerdict(d.verdict) ? d.verdict : 'hold');
        }
        // Only this connector's own namespaces can be agent-sourced here; a
        // stray or malformed entry is ignored (fails closed to the capped read).
        const sourced: unknown = out?.agentSourcedNamespaces;
        if (Array.isArray(sourced)) {
          for (const ns of sourced as unknown[]) {
            if (typeof ns === 'string' && own.has(ns)) agentSourced.add(ns);
          }
        }
      }
      const overrides = new Map<string, { verdict: AgentToolVerdict; ceiling?: AgentToolVerdict }>();
      const listed = await bus.call<{ agentId: string }, ToolPolicyListAgentOverridesOutput>(
        'tool-policy:list-agent-overrides',
        ctx,
        { agentId },
      );
      for (const o of Array.isArray(listed?.overrides) ? listed.overrides : []) {
        const key = o?.toolKey;
        if (typeof key !== 'string') continue;
        const ns = connectorToolNamespace(key);
        if (ns === null || !own.has(ns)) continue;
        overrides.set(key, {
          verdict: isToolVerdict(o.verdict) ? o.verdict : 'hold',
          ...(o.ceiling !== undefined && { ceiling: isToolVerdict(o.ceiling) ? o.ceiling : 'hold' }),
        });
      }
      // TASK-754 — the agent copied these namespaces' defaults, so a tool with
      // no row of its own is Ask first for it, even if the default is looser
      // now. Show what the gate enforces, not the live default.
      const copied = new Set(
        (Array.isArray(listed?.copiedNamespaces) ? listed.copiedNamespaces : []).filter(
          (ns): ns is string => typeof ns === 'string' && own.has(ns),
        ),
      );

      // TASK-809 — on a TEAM agent, only whoever may manage its connectors
      // (TASK-798: a workspace admin or the team's admins) may lift an
      // agent-sourced tool above Ask first. Everyone else keeps the cap they
      // had before these namespaces lost their admin ceiling. Display only:
      // a failing check reads as "may not" here, and the PUT asks again.
      const memberCapped =
        agentSourced.size > 0 &&
        agent.visibility === 'team' &&
        !actor.isAdmin &&
        !(await connectorsManageable(agentId, actor));

      const row = (
        toolKey: string,
        ns: string,
        fields: Partial<DescribeToolsInventoryOutput['tools'][number]>,
      ): AgentConnectorTool => {
        const override = overrides.get(toolKey);
        // TASK-809 — an agent-sourced namespace (OAuth connector) has no admin
        // ceiling: with no row of its own a tool is Ask first, but the person
        // may pick anything (ceiling `allow`; only static rules cap it, and a
        // row that exists reports its own ceiling). Connector-sourced
        // namespaces keep the admin default as the ceiling.
        const open =
          override?.ceiling ??
          (agentSourced.has(ns) ? 'allow' : (defaults.get(toolKey) ?? 'hold'));
        // The cap limits what a member may CHOOSE, never what is reported as
        // happening: `verdict` below uses the real ceiling, so a tool a manager
        // set to Allow reads Allow for a member too (it does run unasked).
        const ceiling = memberCapped && agentSourced.has(ns) ? strictestVerdict(open, 'hold') : open;
        const held: AgentToolVerdict | undefined =
          override === undefined && (copied.has(ns) || agentSourced.has(ns)) ? 'hold' : undefined;
        return {
          toolKey,
          title: connectorToolTitle(toolKey, ns, fields.title, fields.name),
          description: fenceToolDescription(fields.description),
          readOnly: typeof fields.readOnly === 'boolean' ? fields.readOnly : null,
          outward: typeof fields.outward === 'boolean' ? fields.outward : null,
          verdict: strictestVerdict(override?.verdict ?? held, open),
          ceiling,
        };
      };

      const tools: AgentConnectorTool[] = [];
      const seen = new Set<string>();
      const listedNamespaces = new Set<string>();
      for (const t of inventory) {
        if (tools.length >= CONNECTOR_TOOLS_MAX_ROWS) break;
        const key = t?.toolKey;
        if (typeof key !== 'string' || key.length > CONNECTOR_TOOL_KEY_MAX_CHARS) continue;
        if (seen.has(key)) continue;
        const ns = connectorToolNamespace(key);
        // Only this connector's own tools: a server that answers with
        // another namespace's keys must not get a row it could be set from.
        if (ns === null || !own.has(ns)) continue;
        seen.add(key);
        listedNamespaces.add(ns);
        tools.push(row(key, ns, t));
      }
      for (const key of overrides.keys()) {
        if (tools.length >= CONNECTOR_TOOLS_MAX_ROWS) break;
        if (seen.has(key) || key.length > CONNECTOR_TOOL_KEY_MAX_CHARS) continue;
        const ns = connectorToolNamespace(key);
        if (ns === null) continue;
        seen.add(key);
        tools.push(row(key, ns, {}));
      }

      res.status(200).json({
        connector: {
          id: connectorId,
          name: fenceLine(entry.summary.name, RAIL_LABEL_MAX_CHARS) ?? connectorId,
          access: entry.summary.keyMode === 'workspace' ? 'workspace' : 'personal',
        },
        status,
        checkedAt,
        // Every connector server is http, so the host can list each one. A
        // server can still come back with none of its tools (an empty list, or
        // one the name checks and size limits cut down to nothing), and saying
        // "this is all of them" would be a lie.
        possiblyIncomplete: status === 'ok' && namespaces.some((ns) => !listedNamespaces.has(ns)),
        tools,
      } satisfies AgentConnectorToolsRead);
    },

    /**
     * PUT /api/workspace/agents/:agentId/connectors/:connectorId/tool-verdicts
     * — set ONE tool's Allow / Ask first / Deny for this agent (TASK-742).
     *
     * The key must be a tool of THIS connector, in THIS agent's effective
     * list. That binding is the security-relevant check: `set-agent-override`
     * trusts its caller about which keys a person may touch, so without it a
     * person could write a verdict for a connector the agent does not have,
     * or for a non-connector key like `Bash` — and loosening `Bash` is
     * exactly what "Other abilities" never offers.
     *
     * `null` (clear) is not accepted: every choice on this screen is a real
     * verdict, and a clear would silently fall back to whatever the admin
     * says. The store refuses anything looser than the admin's ceiling, and
     * that refusal is a 409 carrying the ceiling — never "saved". The answer
     * is the store's re-read state, not an echo of the request.
     *
     * A verdict governs every run of the agent, so on a personal agent only
     * its owners set one, a tighter one too (TASK-1246,
     * {@link refusedUnlessOwnerOrTeam}: 403 before anything is read for the
     * write); a team agent keeps its member rule and TASK-809's Allow check.
     */
    async setConnectorToolVerdict(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await authActorOr401(bus, initCtx, req, res);
      if (actor === null) return;
      const userId = actor.id;
      const agentId = req.params.agentId ?? '';
      if (agentId.length === 0) {
        res.status(400).json({ error: 'missing-agent-id' });
        return;
      }
      const connectorId = req.params.connectorId ?? '';
      if (!isConnectorId(connectorId)) {
        res.status(400).json({ error: 'invalid-connector' });
        return;
      }
      const agent = await resolveAgentOr404(bus, initCtx, agentId, userId, res);
      if (agent === null) return;
      if (refusedUnlessOwnerOrTeam(agent, res)) return;
      if (!bus.hasService('connectors:list-effective')) {
        res.status(503).json({ error: 'connectors-unavailable' });
        return;
      }
      // TASK-820 — get-connector-defaults is what tells this route whether a
      // tool is agent-sourced, i.e. whether the team Allow below owes the
      // manage check. Without it the route cannot know, and not knowing must
      // be a refusal, not a write: fail closed up front, as the GET does.
      if (
        !bus.hasService('tool-policy:set-agent-override') ||
        !bus.hasService('tool-policy:list-agent-overrides') ||
        !bus.hasService('tool-policy:get-connector-defaults')
      ) {
        res.status(503).json({ error: 'tool-permissions-unavailable' });
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(req.body.toString('utf-8')) as unknown;
      } catch {
        res.status(400).json({ error: 'invalid-json' });
        return;
      }
      const body = parsed as { toolKey?: unknown; verdict?: unknown } | null;
      if (!isToolVerdict(body?.verdict)) {
        res.status(400).json({ error: 'invalid-verdict' });
        return;
      }
      const verdict = body.verdict;
      const toolKey = body.toolKey;
      const keyNamespace =
        typeof toolKey === 'string' && toolKey.length <= CONNECTOR_TOOL_KEY_MAX_CHARS
          ? connectorToolNamespace(toolKey)
          : null;
      if (typeof toolKey !== 'string' || keyNamespace === null) {
        res.status(400).json({ error: 'not-this-connectors-tool' });
        return;
      }

      const effective = await listEffectiveConnectors(agent, userId);
      const entry = (Array.isArray(effective?.connectors) ? effective.connectors : []).find(
        (c) => c?.summary?.id === connectorId,
      );
      if (entry === undefined) {
        res.status(404).json({ error: 'connector-not-found' });
        return;
      }
      if (!ownToolNamespaces(entry).includes(keyNamespace)) {
        res.status(400).json({ error: 'not-this-connectors-tool' });
        return;
      }

      const ctx = agentWorkspaceCtx(agentId, userId);
      // TASK-809 — an agent-sourced namespace (an OAuth connector) has no
      // admin ceiling, so tool-policy would accept Allow from anyone who can
      // see the agent. On a TEAM agent that choice applies to every member's
      // runs, so lifting a tool above Ask first there takes the TASK-798
      // authority (workspace admin, or the team's admins). Ask first and Deny
      // stay open to members, as before. A fault in the check is a 5xx, never
      // a quiet yes; a missing manage check is a no, and a missing
      // get-connector-defaults was already a 503 above (TASK-820).
      if (verdict === 'allow' && agent.visibility === 'team' && !actor.isAdmin) {
        const out = await bus.call<GetConnectorDefaultsInput, GetConnectorDefaultsOutput>(
          'tool-policy:get-connector-defaults',
          ctx,
          { connectorId, toolNamespaces: [keyNamespace] },
        );
        // An answer we can't read counts as agent-sourced: the manage check
        // then runs, which is the closed direction (the GET caps the same way).
        const list: unknown = out?.agentSourcedNamespaces;
        const sourced = !Array.isArray(list) || (list as unknown[]).includes(keyNamespace);
        if (sourced) {
          const mayManage =
            bus.hasService('agents:can-manage-connectors') &&
            (await askCanManageConnectors(agentId, actor));
          if (!mayManage) {
            res.status(409).json({ error: 'ceiling-violation', ceiling: 'hold' });
            return;
          }
        }
      }
      const wrote = await bus.call<
        ToolPolicySetAgentOverrideInput,
        ToolPolicySetAgentOverrideOutput
      >('tool-policy:set-agent-override', ctx, { agentId, toolKey, verdict });
      if (wrote?.ok !== true) {
        const refusal = wrote as { reason?: unknown; ceiling?: unknown } | undefined;
        if (refusal?.reason === 'ceiling-violation') {
          res.status(409).json({
            error: 'ceiling-violation',
            ceiling: isToolVerdict(refusal.ceiling) ? refusal.ceiling : 'hold',
          });
          return;
        }
        res.status(409).json({
          error: 'verdict-not-saved',
          reason: typeof refusal?.reason === 'string' ? refusal.reason : 'unknown',
        });
        return;
      }
      let out: ToolPolicyListAgentOverridesOutput;
      try {
        out = await bus.call<{ agentId: string }, ToolPolicyListAgentOverridesOutput>(
          'tool-policy:list-agent-overrides',
          ctx,
          { agentId },
        );
      } catch (err) {
        // TASK-757 — the store already said yes (and it refuses anything
        // looser than the ceiling), so the write landed; only the read-back
        // failed. Answering 500 here made the screen say "Nothing changed"
        // about a change that HAD been made. Say what was written and that
        // we could not confirm it, rather than either lie.
        initCtx.logger.warn('workspace_tool_verdict_reread_failed', {
          agentId,
          connectorId,
          error: err instanceof Error ? err.message : String(err),
        });
        res.status(200).json({
          tool: { toolKey, verdict },
          unconfirmed: true,
        } satisfies AgentToolVerdictSaved);
        return;
      }
      const stored = (Array.isArray(out?.overrides) ? out.overrides : []).find(
        (o) => o?.toolKey === toolKey,
      );
      if (stored === undefined) {
        // The write said yes and the read says nothing is there. Say so
        // rather than report a choice the gate is not holding.
        res.status(409).json({ error: 'verdict-not-saved', reason: 'not-found-on-reread' });
        return;
      }
      const ceiling = isToolVerdict(stored.ceiling) ? stored.ceiling : 'hold';
      res.status(200).json({
        tool: {
          toolKey,
          verdict: strictestVerdict(isToolVerdict(stored.verdict) ? stored.verdict : 'hold', ceiling),
          ceiling,
        },
      } satisfies AgentToolVerdictSaved);
    },

    /**
     * PUT /api/workspace/agents/:agentId/memory/rules — save the agent's
     * Instructions (the route keeps its old name; TASK-989).
     *
     * The Instructions are an @ax/agents row that people write, here:
     * `agents:identity:set` with exactly `{ instructions }`, by way of
     * `identity-write.ts` (read the revision, write with it, retry a lost
     * compare-and-set — the agent may be rewriting its own soul at the same
     * moment, and both changes land). The agent cannot write them — its
     * `update_identity` tool refuses the section — and the admin identity
     * editor sends only identity and soul. The store caps them at 16,384
     * characters and runs them through `identity:scan` (fail closed) before
     * saving, and its own access check is the same rule as the one here: a
     * personal agent's owners or a team agent's members.
     *
     * TASK-1246 — `agents:resolve` also admits the people a personal agent is
     * shared with. The Instructions steer every run of the agent, its owners'
     * included, so they read them but never save them: 403 here
     * ({@link refusedUnlessOwnerOrTeam}), before the identity hooks are asked
     * anything.
     *
     * `body` is the user's own text. It is stored as text and rendered as
     * text; nothing here parses it, builds markup from it, or logs it.
     */
    async saveRules(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const agentId = req.params.agentId ?? '';
      if (agentId.length === 0) {
        res.status(400).json({ error: 'missing-agent-id' });
        return;
      }
      // ACL first: a not-accessible agent → 404, no existence leak. Same
      // posture as the read, and it runs BEFORE we touch any storage. Then
      // the write's own rule: an owner of a personal agent, or a team member.
      const agent = await resolveAgentOr404(bus, initCtx, agentId, userId, res);
      if (agent === null) return;
      if (refusedUnlessOwnerOrTeam(agent, res)) return;

      let parsed: unknown;
      try {
        parsed = JSON.parse(req.body.toString('utf-8'));
      } catch {
        res.status(400).json({ error: 'invalid-json' });
        return;
      }
      const body = (parsed as { body?: unknown } | null)?.body;
      if (typeof body !== 'string') {
        res.status(400).json({ error: 'invalid-body' });
        return;
      }

      // A store fault is rethrown (http-server answers a generic 500): the
      // person is TOLD the Save failed — a Save that silently failed is how a
      // hand-written instruction goes missing.
      const result = await writeAgentIdentity(bus, agentWorkspaceCtx(agentId, userId), agentId, {
        instructions: body,
      });
      switch (result.kind) {
        case 'saved':
          res
            .status(200)
            .json({ saved: true, body: result.record.instructions } satisfies SaveRulesResult);
          return;
        case 'conflict':
          // Lost the compare-and-set three times running: nothing was saved.
          res.status(409).json({ error: 'conflict' });
          return;
        case 'unavailable':
          // No identity store on this deployment. Saying "saved" would be
          // the exact lie this route exists not to tell.
          res.status(503).json({ error: 'instructions-unavailable' });
          return;
        case 'refused':
          if (result.code === 'too-long') {
            // The store's own sentence, which says what to fix.
            res.status(400).json({ error: 'invalid-body', detail: result.reason });
            return;
          }
          if (result.code === 'content') {
            // The editor shows one fixed sentence about what the check looks
            // for; the scanner's reason is not part of this wire.
            res.status(422).json({ error: 'content-refused' });
            return;
          }
          // The safety check could not run, so nothing was saved (fail
          // closed). Not the person's text to fix.
          res.status(503).json({ error: 'instructions-unavailable' });
          return;
      }
    },

    /**
     * GET /api/workspace/agents/:agentId/memory/pages — what the agent knows,
     * by topic and by thing. Reading can start a sort by a paid model, in the
     * name of the person who asks. So nothing else on the server may read it:
     * not for someone else, and not ahead of time.
     */
    async memoryPages(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const agentId = req.params.agentId ?? '';
      if (agentId.length === 0) {
        res.status(400).json({ error: 'missing-agent-id' });
        return;
      }
      const agent = await resolveAgentOr404(bus, initCtx, agentId, userId, res);
      if (agent === null) return;

      if (!bus.hasService('memory:pages')) {
        res.status(503).json({ error: 'memory-unavailable' });
        return;
      }

      try {
        const pages = await bus.call<unknown, unknown>('memory:pages', agentWorkspaceCtx(agentId, userId), {});
        // The page would refuse them too, but only there.
        if (!isMemoryPages(pages)) throw new Error('memory:pages did not answer what the page can draw');
        res.status(200).json(pages);
      } catch (err) {
        if (memoryCallRefused(res, err)) return;
        throw err;
      }
    },

    async recallFacts(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const agentId = req.params.agentId ?? '';
      if (agentId.length === 0) {
        res.status(400).json({ error: 'missing-agent-id' });
        return;
      }
      const agent = await resolveAgentOr404(bus, initCtx, agentId, userId, res);
      if (agent === null) return;

      if (!bus.hasService('memory:recall')) {
        res.status(503).json({ error: 'memory-unavailable' });
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(req.body.toString('utf-8'));
      } catch {
        res.status(400).json({ error: 'invalid-json' });
        return;
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        res.status(400).json({ error: 'invalid-memory-request' });
        return;
      }
      const body = parsed as Record<string, unknown>;
      if (Object.keys(body).some((k) => k !== 'query' && k !== 'conversationId')) {
        res.status(400).json({ error: 'invalid-memory-request' });
        return;
      }
      // TASK-626 — "what did this conversation teach it". A conversation id is
      // a lookup key, not a search, so it stands alone: combined with a query
      // the question stops meaning one thing.
      if (body.conversationId !== undefined) {
        if (
          typeof body.conversationId !== 'string' ||
          body.conversationId.length === 0 ||
          body.conversationId.length > 256 ||
          body.query !== undefined
        ) {
          res.status(400).json({ error: 'invalid-memory-request' });
          return;
        }
      } else if (typeof body.query !== 'string' || body.query.trim() === '') {
        // Not everything at once: nothing has checked what may be shown of it. The pages have.
        res.status(400).json({ error: 'invalid-memory-request' });
        return;
      }

      try {
        const out = await bus.call<unknown, FactMemoryPage>(
          'memory:recall',
          agentWorkspaceCtx(agentId, userId),
          typeof body.conversationId === 'string'
            ? { conversationId: body.conversationId, activeOnly: true, limit: 100 }
            : { query: body.query, activeOnly: true, limit: 40 },
        );
        res.status(200).json(out);
      } catch (err) {
        if (memoryCallRefused(res, err)) return;
        throw err;
      }
    },

    async rememberFact(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const agentId = req.params.agentId ?? '';
      if (agentId.length === 0) {
        res.status(400).json({ error: 'missing-agent-id' });
        return;
      }
      const agent = await resolveAgentOr404(bus, initCtx, agentId, userId, res);
      if (agent === null) return;

      if (!bus.hasService('memory:remember')) {
        res.status(503).json({ error: 'memory-unavailable' });
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(req.body.toString('utf-8'));
      } catch {
        res.status(400).json({ error: 'invalid-json' });
        return;
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        res.status(400).json({ error: 'invalid-memory-request' });
        return;
      }
      const body = parsed as Record<string, unknown>;
      if (
        Object.keys(body).some((k) => k !== 'about' && k !== 'relation' && k !== 'value' && k !== 'when') ||
        typeof body.about !== 'string' ||
        body.about.trim() === '' ||
        typeof body.relation !== 'string' ||
        body.relation.trim() === '' ||
        typeof body.value !== 'string' ||
        body.value.trim() === '' ||
        (body.when !== undefined && typeof body.when !== 'string')
      ) {
        res.status(400).json({ error: 'invalid-memory-request' });
        return;
      }

      try {
        const out = await bus.call<unknown, { id: string }>(
          'memory:remember',
          agentWorkspaceCtx(agentId, userId),
          {
            about: body.about,
            relation: body.relation,
            value: body.value,
            ...(body.when !== undefined ? { when: body.when } : {}),
          },
        );
        res.status(200).json({ id: out.id });
      } catch (err) {
        if (memoryCallRefused(res, err)) return;
        throw err;
      }
    },

    /**
     * POST /api/workspace/agents/:agentId/memory/correct — what a person says
     * instead of the memories they were shown (`ids`, and one `value`).
     * `@ax/memory` finds what they are about and closes them. The answer names
     * each new memory with the ones it took the place of: that is what
     * `uncorrect` takes.
     */
    async correctFact(req: RouteRequest, res: RouteResponse): Promise<void> {
      const read = (body: unknown) => {
        const { ids: list, value } = onlyFields(body, ['ids', 'value']) ?? {};
        const ids = memoryIds(list);
        return ids !== undefined && typeof value === 'string' && value.trim() !== '' ? { ids, value } : undefined;
      };
      await changeFactsRoute(req, res, 'memory:correct', read, async (ctx, input) => {
        const out = await bus.call<unknown, { saved?: unknown } | null>('memory:correct', ctx, input);
        const saved = out?.saved;
        if (!areCorrectedMemories(saved)) throw new Error('memory:correct did not say what it saved');
        return { saved: saved.map(({ id, value, replaced }) => ({ id, value, replaced })) };
      });
    },

    async forgetFacts(req: RouteRequest, res: RouteResponse): Promise<void> {
      await changeFactsRoute(req, res, 'memory:forget', readForget, async (ctx, input) => {
        await bus.call<unknown, unknown>('memory:forget', ctx, input);
        return { forgotten: true };
      });
    },

    /**
     * POST /api/workspace/agents/:agentId/memory/forget-thing — "Forget
     * everything about" a thing on the pages, by its id there. The answer
     * names all it closed: that is what `unforget` takes. A 409 means that the
     * thing isn't on the page any more.
     */
    async forgetThing(req: RouteRequest, res: RouteResponse): Promise<void> {
      const read = (body: unknown) => {
        const thing = onlyFields(body, ['thing'])?.thing;
        return typeof thing === 'string' && thing.trim() !== '' && thing.length <= 100 ? { thing } : undefined;
      };
      await changeFactsRoute(req, res, 'memory:forget-thing', read, async (ctx, input) => {
        const out = await bus.call<unknown, { ids?: unknown } | null>('memory:forget-thing', ctx, input);
        const ids = out?.ids;
        if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
          throw new Error('memory:forget-thing did not say what it forgot');
        }
        return { ids: ids as string[] };
      });
    },

    /**
     * POST /api/workspace/agents/:agentId/memory/unforget — the Forget
     * receipt's Undo (TASK-630). Puts the forgotten rows back as they were,
     * with the provenance they had: `memory:unforget` re-opens the SAME row
     * rather than re-saving it as the person who pressed Undo. The body is
     * exactly `{ ids }`, and the scope is `forget`'s, so whoever could forget a
     * memory here can bring it back and nobody else. It takes more ids: it is
     * also the Undo of `forget-thing`.
     */
    async unforgetFacts(req: RouteRequest, res: RouteResponse): Promise<void> {
      const read = (body: unknown) => memoryIds(onlyFields(body, ['ids'])?.ids, MAX_UNFORGOTTEN_MEMORIES);
      await changeFactsRoute(req, res, 'memory:unforget', read, async (ctx, ids) => {
        const out = await bus.call<unknown, { restored?: unknown } | null>(
          'memory:unforget',
          ctx,
          { ids },
        );
        const restored = out?.restored;
        if (!Array.isArray(restored) || restored.some((id) => typeof id !== 'string')) {
          throw new Error('memory:unforget returned no restored list');
        }
        return { restored: restored as string[] };
      });
    },

    /**
     * POST /api/workspace/agents/:agentId/memory/uncorrect — the Undo of a
     * correction (TASK-634), and of a fix the agent made. `saved` is what
     * `correct` answered, without the values. `memory:uncorrect` takes each
     * new memory back and re-opens the ones it replaced as they were.
     * `undone: false` means nothing was taken back (a retry after a lost
     * response, or the memories have changed since). Scope and auth are
     * `unforget`'s: whoever could fix a memory here can take the fix back, and
     * nobody else.
     */
    async uncorrectFact(req: RouteRequest, res: RouteResponse): Promise<void> {
      const read = (body: unknown) => {
        const list = onlyFields(body, ['saved'])?.saved;
        if (!Array.isArray(list) || list.length === 0) return undefined;
        const saved = list.flatMap((one: unknown) => {
          const { id, replaced: old } = onlyFields(one, ['id', 'replaced']) ?? {};
          const replaced = memoryIds(old);
          return typeof id === 'string' && id.trim() !== '' && replaced !== undefined ? [{ id, replaced }] : [];
        });
        return saved.length === list.length ? { saved } : undefined;
      };
      await changeFactsRoute(req, res, 'memory:uncorrect', read, async (ctx, input) => {
        const out = await bus.call<unknown, { undone?: unknown } | null>('memory:uncorrect', ctx, input);
        const undone = out?.undone;
        if (typeof undone !== 'boolean') throw new Error('memory:uncorrect returned no undone flag');
        return { undone };
      });
    },

    /**
     * POST /api/workspace/route — "I typed something; who should hear it?"
     *
     * The body is accepted and discarded. The pick is derived from STRUCTURE
     * (how many agents there are, which one was used last), never from reading
     * the message: keyword matching would be a fixture wearing a trench coat,
     * and asking a model would make an unpredictable, slow, billable thing out
     * of a click.
     */
    async route(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;

      const agents = await listAgents(userId);
      if (agents.length === 0) {
        res.status(404).json({ error: 'no-agents' });
        return;
      }
      if (agents.length === 1) {
        const only = agents[0]!;
        res.status(200).json({
          agentId: only.id,
          agentName: only.displayName,
          why: "it's your only agent",
          confident: true,
        } satisfies RouteResult);
        return;
      }

      /*
        Most recently active wins. An agent with no conversations sorts last
        (stamp 0), and ties break on displayName so the same input always
        produces the same answer.

        `ranked` is what makes the REASON honest. The list read here is
        non-strict — one agent's hiccup must not 404 the whole picker — but a
        swallowed read makes that agent look brand new, and if every read fails
        the pick collapses to alphabetical order. Saying "you used it most
        recently" then would be a claim built on a failure nobody was told
        about. So the sentence follows what we actually managed to read.
      */
      const scored = await Promise.all(
        agents.map(async (a) => {
          let readable = true;
          const convs = await listConversations(userId, a.id, {
            onUnreadable: () => {
              readable = false;
            },
          });
          const latest = convs.reduce(
            (max, c) => Math.max(max, activityStamp(c)),
            0,
          );
          return { agent: a, latest, readable };
        }),
      );
      scored.sort(
        (x, y) =>
          y.latest - x.latest || x.agent.displayName.localeCompare(y.agent.displayName),
      );
      const top = scored[0]!;
      const ranked = top.readable && top.latest > 0;
      res.status(200).json({
        agentId: top.agent.id,
        agentName: top.agent.displayName,
        why: ranked
          ? 'it is the agent you used most recently'
          : "we couldn't tell which you used last, so this is just the first one",
        confident: false,
      } satisfies RouteResult);
    },
  };
}

/**
 * Register the workspace routes against @ax/http-server.
 *
 * Every route mounts, always. There used to be an `agentWorkspace` flag that
 * kept most of them unmounted (and a `GET /api/features` echo so the SPA could
 * ask); TASK-360 retired both, because the workspace is now the only web
 * interface and a deployment without it has no UI at all. Reachability is not
 * authority: `authOr401` and the owner-scoped checks inside each handler
 * (`decisions:get`, `resolveAgentOr404`, …) still decide who sees what.
 */
export async function registerWorkspaceRoutes(
  bus: HookBus,
  initCtx: AgentContext,
  opts: { buffer?: ChunkBuffer } = {},
): Promise<Array<() => void>> {
  // TWO CLOCKS THAT HAVE TO BE ONE. `makeWorkspaceHandlers`'s `now` stamps the
  // `declinedAt` of a "Not now"; `createChunkBuffer`'s `now` (plugin.ts, the
  // same `opts.buffer` passed in here) stamps each pending card's `raisedAt`.
  // `withoutDeclinedGrants` compares those two instants, which is only sound
  // while they come from the same clock. Neither seam is injected on this
  // path — both fall through to the system clock — and that is exactly why
  // this call passes no `now`. If one ever gains an injected clock, the other
  // has to gain the same one.
  const handlers = makeWorkspaceHandlers({
    bus,
    initCtx,
    // Spread, not a plain property: with exactOptionalPropertyTypes an
    // explicit `buffer: undefined` is not assignable to `buffer?: ChunkBuffer`
    // (the same shape the rest of this file uses for optional inputs).
    ...(opts.buffer !== undefined ? { buffer: opts.buffer } : {}),
  });
  // Same duck-typed cast as routes-attachments.ts — http-server's HttpRequest /
  // HttpResponse are a structural superset of our adapter.
  type RouteHandler = (req: RouteRequest, res: RouteResponse) => Promise<void>;
  const routes: Array<{
    method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    path: string;
    handler: RouteHandler;
  }> = [
    {
      /*
        The decisions collection. The single-decision re-read below is the
        one way `undoable: false` ever reaches a browser (TASK-259): if IT
        404s, every Undo lingers the full ten seconds on a call that has
        already gone out, and a failed poll says nothing by design.
      */
      method: 'GET',
      path: '/api/workspace/decisions',
      handler: handlers.decisions as unknown as RouteHandler,
    },
    {
      method: 'GET',
      path: '/api/workspace/decisions/:decisionId',
      handler: handlers.decision as unknown as RouteHandler,
    },
    {
      method: 'POST',
      path: '/api/workspace/decisions/:decisionId/approve',
      handler: handlers.approveDecision as unknown as RouteHandler,
    },
    {
      method: 'POST',
      path: '/api/workspace/decisions/:decisionId/dismiss',
      handler: handlers.dismissDecision as unknown as RouteHandler,
    },
    {
      method: 'POST',
      path: '/api/workspace/decisions/:decisionId/undo',
      handler: handlers.undoDecision as unknown as RouteHandler,
    },
    {
      method: 'GET',
      path: '/api/workspace/state',
      handler: handlers.state as unknown as RouteHandler,
    },
    {
      // TASK-373 — the read-back for grants raised while the workspace was
      // closed. Its only consumer is the workspace surface itself (the
      // Today queue's mount fetch).
      method: 'GET',
      path: '/api/workspace/grants',
      handler: handlers.grants as unknown as RouteHandler,
    },
    {
      // TASK-990 — what the caller's agents changed about themselves. Its only
      // consumer is the Today screen, below the queue; it never feeds the
      // waiting count.
      method: 'GET',
      path: '/api/workspace/self-changes',
      handler: handlers.selfChanges as unknown as RouteHandler,
    },
    {
      // TASK-444 — "Not now", recorded. It can only ever decline something
      // the read above is offering.
      method: 'POST',
      path: '/api/workspace/grants/decline',
      handler: handlers.declineGrant as unknown as RouteHandler,
    },
    {
      method: 'GET',
      path: '/api/workspace/agents/:agentId',
      handler: handlers.agentDetail as unknown as RouteHandler,
    },
    { method: 'GET', path: '/api/workspace/agents/:agentId/conversations/:conversationId/decisions', handler: handlers.conversationDecisions as unknown as RouteHandler },
    {
      // TASK-909 — the Tasks page: the caller's own tasks, across their roster.
      method: 'GET',
      path: '/api/workspace/tasks',
      handler: handlers.tasks as unknown as RouteHandler,
    },
    {
      method: 'GET',
      path: '/api/workspace/tasks/agents',
      handler: handlers.taskAgents as unknown as RouteHandler,
    },
    {
      // TASK-910 — one task's own page, and Clear notes on it.
      method: 'GET',
      path: '/api/workspace/tasks/:agentId/:routineId',
      handler: handlers.taskDetail as unknown as RouteHandler,
    },
    {
      method: 'DELETE',
      path: '/api/workspace/tasks/:agentId/:routineId/notes',
      handler: handlers.clearTaskNotes as unknown as RouteHandler,
    },
    {
      // TASK-931 — the task's owner replies to their agent about it. The
      // service decides who may, under the routine's row lock.
      method: 'POST',
      path: '/api/workspace/tasks/:agentId/:routineId/replies',
      handler: handlers.taskReply as unknown as RouteHandler,
    },
    {
      // TASK-949 — the task's owner changes its steps. The service decides
      // who may, under the routine's row lock.
      method: 'POST',
      path: '/api/workspace/tasks/:agentId/:routineId/steps',
      handler: handlers.taskSteps as unknown as RouteHandler,
    },
    {
      // TASK-951 — the task's owner sets or removes a "get-done" task's finish
      // date. The service decides who may, under the routine's row lock.
      method: 'PUT',
      path: '/api/workspace/tasks/:agentId/:routineId/finish-by',
      handler: handlers.setTaskFinishBy as unknown as RouteHandler,
    },
    {
      // TASK-950 — Mark done, and Not yet or Reopen with a reply. Both read
      // the caller's own task first, so only its owner can be told no (403);
      // the services decide again under the routine's row lock.
      method: 'POST',
      path: '/api/workspace/tasks/:agentId/:routineId/complete',
      handler: handlers.completeTask as unknown as RouteHandler,
    },
    {
      method: 'POST',
      path: '/api/workspace/tasks/:agentId/:routineId/reopen',
      handler: handlers.reopenTask as unknown as RouteHandler,
    },
    {
      // TASK-953 — the task's owner copies it, paused. The service decides
      // who may; the route reads the task first.
      method: 'POST',
      path: '/api/workspace/tasks/:agentId/:routineId/duplicate',
      handler: handlers.taskDuplicate as unknown as RouteHandler,
    },
    {
      // TASK-911 — one check-in's transcript, for the task's owner. The only
      // route under /checkins, and it only reads: nothing here can send into,
      // stop or continue a check-in.
      method: 'GET',
      path: '/api/workspace/tasks/:agentId/:routineId/checkins/:conversationId',
      handler: handlers.taskCheckin as unknown as RouteHandler,
    },
    {
      /*
        The agent's files: the root of its home (cwd and HOME). Read through
        `sandbox:read-user-files`.
      */
      method: 'GET',
      path: '/api/workspace/agents/:agentId/user-files',
      handler: handlers.agentUserFiles as unknown as RouteHandler,
    },
    {
      /*
        The splat is a bare `*`, and it MUST be the final segment —
        `@ax/http-server`'s router only recognises that spelling (a
        `/*path` segment compiles to a LITERAL and the route then matches
        nothing but the URL `/user-files/*path`). The captured remainder
        lands under `req.params['*']`, undecoded. The router tries every
        non-splat pattern before any splat, so the exact `/user-files`
        route above can never be swallowed by this one.
      */
      method: 'GET',
      path: '/api/workspace/agents/:agentId/user-files/*',
      handler: handlers.agentUserFile as unknown as RouteHandler,
    },
    {
      /*
        THE BYTES of one file in the agent's home.

        `download` sits where `user-files` sits, not after it, and that
        placement is load-bearing: `/user-files/download/*` would be
        ambiguous with a file the agent actually named `download/…`, and the
        splat would hand both to the same handler. Here the segment is part
        of the ROUTE, so no path an agent can write can collide with it.

        Same splat rules as every other route on this surface: a bare `*` as
        the FINAL segment is the only spelling `@ax/http-server`'s router
        recognises, and the remainder arrives under `req.params['*']`
        undecoded.
      */
      method: 'GET',
      path: '/api/workspace/agents/:agentId/download/user-files/*',
      handler: handlers.agentUserFileDownload as unknown as RouteHandler,
    },
    {
      /*
        TASK-1012 — a chat file chip's download: the same bytes as the route
        above, but reached by CONVERSATION. The agent is the conversation's
        own, so nothing in this URL names one. Same splat rules: a bare `*` as
        the final segment, its remainder under `req.params['*']`, undecoded.
      */
      method: 'GET',
      path: '/api/workspace/conversations/:conversationId/download/user-files/*',
      handler: handlers.conversationAgentFileDownload as unknown as RouteHandler,
    },
    {
      /*
        TASK-1017 — is that chip's file still there? The download's ACL, then
        a length-0 range read: no byte of the file, and no pod. `status` sits
        where `download` sits, so no key an agent can write collides with it.
        Same splat rules: a bare `*` as the final segment, undecoded.
      */
      method: 'GET',
      path: '/api/workspace/conversations/:conversationId/status/user-files/*',
      handler: handlers.conversationAgentFileStatus as unknown as RouteHandler,
    },
    {
      method: 'GET',
      path: '/api/workspace/agents/:agentId/rail',
      handler: handlers.rail as unknown as RouteHandler,
    },
    {
      method: 'POST',
      path: '/api/workspace/agents/:agentId/grants/revoke',
      handler: handlers.revokeGrant as unknown as RouteHandler,
    },
    {
      // TASK-738 — the Connectors tab's "Other abilities" switches.
      method: 'GET',
      path: '/api/workspace/agents/:agentId/abilities',
      handler: handlers.abilities as unknown as RouteHandler,
    },
    {
      method: 'PUT',
      path: '/api/workspace/agents/:agentId/abilities',
      handler: handlers.setAbility as unknown as RouteHandler,
    },
    {
      // TASK-739 — the Connectors tab's list, attach, and "Remove from <agent>".
      method: 'GET',
      path: '/api/workspace/agents/:agentId/connectors',
      handler: handlers.connectors as unknown as RouteHandler,
    },
    {
      method: 'POST',
      path: '/api/workspace/agents/:agentId/connectors',
      handler: handlers.attachConnector as unknown as RouteHandler,
    },
    {
      method: 'DELETE',
      path: '/api/workspace/agents/:agentId/connectors/:connectorId',
      handler: handlers.removeConnector as unknown as RouteHandler,
    },
    {
      // TASK-813 / slice 3 — this agent's own key: a team agent's team admin,
      // or a personal agent's owner.
      method: 'PUT',
      path: '/api/workspace/agents/:agentId/connectors/:connectorId/key',
      handler: handlers.setAgentKey as unknown as RouteHandler,
    },
    {
      // TASK-742 — one connector's details: its tools and this agent's
      // Allow / Ask first / Deny for each.
      method: 'GET',
      path: '/api/workspace/agents/:agentId/connectors/:connectorId/tools',
      handler: handlers.connectorTools as unknown as RouteHandler,
    },
    {
      method: 'PUT',
      path: '/api/workspace/agents/:agentId/connectors/:connectorId/tool-verdicts',
      handler: handlers.setConnectorToolVerdict as unknown as RouteHandler,
    },
    {
      method: 'PUT',
      path: '/api/workspace/agents/:agentId/memory/rules',
      handler: handlers.saveRules as unknown as RouteHandler,
    },
    {
      method: 'GET',
      path: '/api/workspace/agents/:agentId/memory/pages',
      handler: handlers.memoryPages as unknown as RouteHandler,
    },
    {
      method: 'POST',
      path: '/api/workspace/agents/:agentId/memory/recall',
      handler: handlers.recallFacts as unknown as RouteHandler,
    },
    {
      method: 'POST',
      path: '/api/workspace/agents/:agentId/memory/remember',
      handler: handlers.rememberFact as unknown as RouteHandler,
    },
    {
      method: 'POST',
      path: '/api/workspace/agents/:agentId/memory/forget',
      handler: handlers.forgetFacts as unknown as RouteHandler,
    },
    {
      method: 'POST',
      path: '/api/workspace/agents/:agentId/memory/forget-thing',
      handler: handlers.forgetThing as unknown as RouteHandler,
    },
    {
      method: 'POST',
      path: '/api/workspace/agents/:agentId/memory/unforget',
      handler: handlers.unforgetFacts as unknown as RouteHandler,
    },
    {
      method: 'POST',
      path: '/api/workspace/agents/:agentId/memory/correct',
      handler: handlers.correctFact as unknown as RouteHandler,
    },
    {
      method: 'POST',
      path: '/api/workspace/agents/:agentId/memory/uncorrect',
      handler: handlers.uncorrectFact as unknown as RouteHandler,
    },
    {
      method: 'POST',
      path: '/api/workspace/route',
      handler: handlers.route as unknown as RouteHandler,
    },
  ];

  const unregisters: Array<() => void> = [];
  for (const route of routes) {
    const result = await bus.call<unknown, { unregister: () => void }>(
      'http:register-route',
      initCtx,
      route,
    );
    unregisters.push(result.unregister);
  }
  return unregisters;
}

// --- rail projections (module-level: pure, and unit-testable on their own) ---

/**
 * The two members this surface has authored copy for. A `Set`, so the check
 * below is a membership test against a list that exists in one place rather
 * than a chain of `===` somebody has to remember to extend.
 *
 * ONE PLACE ON THIS SIDE, FOUR ACROSS THE MIRROR (TASK-408), and this is the
 * copy that does the DROPPING: a member `@ax/tool-policy` can declare but that
 * is missing here is filtered out by `toWireEffects` without a word, and the
 * rail then claims less reach than the tool has — the understating direction
 * design H4 forbids. Nothing in the type system notices, because the hop is
 * duck-typed (invariant 2). `__tests__/server/effect-mirror-drift.test.ts`
 * does: it reads `ToolEffect` and `ToolEffectSchema` out of
 * `packages/tool-policy/src/types.ts` as text and runs every member they allow
 * through `toWirePermission`.
 */
const KNOWN_EFFECTS: ReadonlySet<string> = new Set<CapabilityEffect>([
  'outward',
  'spends',
]);

/**
 * A duck-typed hook's `effect` answer → the wire row's declared effects.
 *
 * The allow-list half of `toWirePermission`, pulled out because it is the one
 * piece of that function that has to be reasoned about on its own: it is where
 * an unvalidated `unknown` earns the type `CapabilityEffect[]`.
 *
 * Three refusals, all deliberate:
 *
 *   - NOT AN ARRAY → `[]`. A bare `'spends'`, a number, `null`, `undefined`,
 *     an object: none of them is a set of claims we can read, and guessing at
 *     one (wrapping a lone string, say) would invent a claim the impl did not
 *     make in the shape we asked for.
 *   - AN UNKNOWN MEMBER → dropped, and only that member. `['spends',
 *     'harmless']` becomes `['spends']`: the true half survives, because
 *     dropping the whole set over one invented member would understate a real
 *     effect (design H4), and copying the invented member through would put a
 *     claim on the wire that no authored copy can render.
 *   - A DUPLICATE → collapsed to its first appearance. The field is a set of
 *     claims, not a tally; nothing downstream counts them, and two identical
 *     badges on one row read as a rendering bug rather than as emphasis.
 *
 * Order is the RULE'S order, preserved. It is the only ordering information we
 * have, and re-sorting it here would be this module deciding which of a rule's
 * disclosures a reader sees first.
 */
function toWireEffects(raw: unknown): CapabilityEffect[] {
  if (!Array.isArray(raw)) return [];
  const out: CapabilityEffect[] = [];
  for (const member of raw) {
    if (typeof member !== 'string' || !KNOWN_EFFECTS.has(member)) continue;
    const known = member as CapabilityEffect;
    if (!out.includes(known)) out.push(known);
  }
  return out;
}

/**
 * `@ax/tool-policy`'s row → the wire row.
 *
 * Two jobs. It FENCES every string that survives — a capability clause is
 * in-repo and CI-linted, but `theirDescription` is a third party's prose and
 * this is the trust boundary. And it NORMALISES the optionals to `null`, so a
 * renderer never has to tell `undefined` from "not applicable".
 *
 * A described row whose clause fences to nothing DEMOTES to a mechanical one
 * rather than rendering an empty sentence: "Can  — on its own" is a security
 * claim with a hole in it.
 */
export function toWirePermission(row: PolicyCapabilityRow): PermissionRow {
  const capability = row.described
    ? fenceLine(row.capability, RAIL_LABEL_MAX_CHARS)
    : null;
  const mechanicalLabel = fenceLine(row.mechanicalLabel, RAIL_LABEL_MAX_CHARS);
  const described = row.described && capability !== null;
  return {
    verdict: row.verdict,
    capability: described ? (capability ?? '') : '',
    source: fenceLine(row.source, RAIL_LABEL_MAX_CHARS) ?? 'unknown',
    provenance: described ? row.provenance : row.provenance === 'mcp' ? 'mcp' : 'unmapped',
    described,
    // Survives the demotion above. Losing the clause loses OUR SENTENCE, not
    // the rule behind it — a row that dropped its conditionality on the way
    // down would render "Can use `x` — on its own" for a tool the table only
    // sometimes allows. `=== true` because the field is optional on a
    // duck-typed row and `undefined` must not render as a claim either way.
    conditional: row.conditional === true,
    // An ALLOW-LIST FILTER, not a cast, and the filter is per MEMBER. The
    // renderer picks authored copy KEYED on each value, so an impl answering
    // `effect: ['spends', 'harmless']` must land as `['spends']` — the true
    // half kept, the invented half dropped — rather than as a value that is
    // present on the wire and silently unrendered because the renderer's
    // `Record` doesn't have an entry for it. Known members in, known members
    // out, in the order the rule declared them; everything else falls on the
    // floor. An answer that is not an array at all (a bare `'spends'`, a
    // number, `null`) is not a set of claims we can read, so it lands as `[]`
    // — unclassified — rather than being coerced into one.
    //
    // WHY A FILTER AND NOT A CAST, spelled out because a cast would compile
    // and look tidier: `row.effect as CapabilityEffect[]` would put whatever
    // an alternate policy impl invented straight onto a security surface,
    // where the renderer would skip it silently and the row would understate
    // its own reach. The type has to be EARNED here, once, at the boundary.
    //
    // Survives the clause-fence demotion above for the same reason
    // `conditional` does: losing OUR SENTENCE when `capability` fences to
    // nothing does not unspend the money or un-happen the outward action —
    // the row still describes a real call with real declared effects, it has
    // just lost the words we had for it. Not gated on `described`.
    effect: toWireEffects(row.effect),
    mechanicalLabel: described ? null : mechanicalLabel,
    theirDescription: described
      ? null
      : fenceLine(row.theirDescription, RAIL_DESCRIPTION_MAX_CHARS),
    theirName: null,
  };
}

/**
 * The activity hook's answer → the wire line, or `null`.
 *
 * Everything is re-checked. `phrase` is fenced; a counter is kept only when it
 * describes a real position in a real set (two integers, a positive total, and
 * `done` inside it), because a counter is the one thing on this surface a
 * reader will take as arithmetic; and `startedAt` must parse, since the UI
 * renders elapsed time from it and `Invalid Date` renders as "NaN min ago".
 */
export function toRailActivity(raw: AgentActivityGetOutput['activity']): RailActivity | null {
  if (raw === null || typeof raw !== 'object') return null;
  const phrase = fenceLine(
    typeof raw.phrase === 'string' ? raw.phrase : null,
    RAIL_LABEL_MAX_CHARS,
  );
  const startedAt = isoOrNull(raw.startedAt);
  if (phrase === null || startedAt === null) return null;
  const stale = raw.stale === true;
  return {
    phrase,
    // Staleness drops the counter. @ax/agent-activity already does this; we do
    // it again because "the phrase is no longer a claim about the present" and
    // "29 of 41 is still true" cannot both hold, and this is the last chance.
    counter: stale ? null : toRailCounter(raw.counter),
    startedAt,
    stale,
    source:
      raw.source === 'declared' || raw.source === 'tool' || raw.source === 'trigger'
        ? raw.source
        : 'trigger',
  };
}

function toRailCounter(raw: unknown): RailActivity['counter'] {
  if (raw === null || typeof raw !== 'object') return null;
  const { done, total, unit } = raw as Record<string, unknown>;
  if (!Number.isInteger(done) || !Number.isInteger(total)) return null;
  const d = done as number;
  const t = total as number;
  if (t <= 0 || d < 0 || d > t) return null;
  const fenced = fenceLine(typeof unit === 'string' ? unit : null, RAIL_LABEL_MAX_CHARS);
  if (fenced === null) return null;
  return { done: d, total: t, unit: fenced };
}

/** A parseable instant as ISO, or `null`. Never `Invalid Date` on the wire. */
function isoOrNull(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

/**
 * One row per thing granted.
 *
 * A host can legitimately appear twice — once as a site grant, once as a
 * skill's approved `host` capability — and two identical-looking rows with two
 * different Revoke buttons is a surface that cannot be acted on. On a
 * collision the row the reader can revoke wins: on a team agent a plain
 * member can't remove the team's site, but a host they approved for their own
 * skill or connection is theirs to take back, and hiding it behind the site
 * row would leave them no way to (TASK-1212). Otherwise first wins, and site
 * grants are collected first because the site grant is the record people
 * manage as an allowed site: in Settings › Sites for a personal agent, and
 * here, by its owners and team admins, for a team agent.
 */
function dedupeGrants(rows: readonly GrantRow[]): GrantRow[] {
  const at = new Map<string, number>();
  const out: GrantRow[] = [];
  for (const row of rows) {
    const key = `${row.action}\u0000${row.label}`;
    const i = at.get(key);
    if (i === undefined) {
      at.set(key, out.length);
      out.push(row);
    } else if (row.revocable && !out[i]!.revocable) {
      // Same place in the list, the row the reader can act on.
      out[i] = row;
    }
  }
  return out;
}

/**
 * A `GrantRef` off the wire, or `null`.
 *
 * Strict on purpose: this object decides what gets deleted. Every field is
 * checked, the kind is checked against the closed list, and "exactly one
 * subject" is enforced rather than assumed — a ref carrying both a skill and a
 * connection would revoke against whichever branch happened to be read first.
 */
export function readGrantRef(raw: unknown): GrantRef | null {
  if (raw === null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.grant === 'site') {
    return typeof r.host === 'string' && r.host.length > 0
      ? { grant: 'site', host: r.host }
      : null;
  }
  if (r.grant !== 'approved-capability') return null;
  const kind = r.capKind;
  if (typeof kind !== 'string' || !APPROVED_CAP_KINDS.includes(kind as ApprovedCapKind)) {
    return null;
  }
  if (typeof r.value !== 'string' || r.value.length === 0) return null;
  const skillId = typeof r.skillId === 'string' && r.skillId.length > 0 ? r.skillId : null;
  const connectorId =
    typeof r.connectorId === 'string' && r.connectorId.length > 0 ? r.connectorId : null;
  if ((skillId === null) === (connectorId === null)) return null;
  return {
    grant: 'approved-capability',
    capKind: kind as ApprovedCapKind,
    value: r.value,
    skillId,
    connectorId,
  };
}
