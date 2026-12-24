import {
  audienceOf,
  faultLogFields,
  isAttendedTurn,
  isOutsiderTurn,
  toWellFormedValue,
  makeReqId,
  PluginError,
  PROVIDER_ENDPOINTS,
  parseModelRef,
  providerEndpointFor,
  reject,
  SYSTEM_PROMPT_AUGMENT_MAX_BODY_CHARS,
  SYSTEM_PROMPT_AUGMENT_OPTIONAL_PREFIX,
  SYSTEM_PROMPT_AUGMENT_REQUIRED_PREFIX,
  SYSTEM_PROMPT_LANDED_HOOK,
  SystemPromptAugmentOutputSchema,
  type AgentContext,
  type AgentContextAudience,
  type AgentContextSource,
  type AgentMessage,
  type AgentOutcome,
  type ChatTurnEndHoldPayload,
  type FireResult,
  type HookBus,
  type Rejection,
  type SystemPromptAugmentInput,
  type SystemPromptAugmentOutput,
  type SystemPromptLandedPayload,
  type ToolCall,
} from '@ax/core';
// Shared `sandbox:open-session` contract. The orchestrator CONSTRUCTS the
// payload (it doesn't validate — trust comes from skills:resolve / agents:resolve
// having parsed upstream), so it imports the inferred TYPES only. Type-only
// imports across plugins are allowed (erased at compile time); this keeps the
// orchestrator's `AgentConfig` / `ProxyConfig` shapes pinned to the same
// definition the sandbox backends validate against. See @ax/sandbox-protocol.
import { formatServiceDiagnosis } from '@ax/sandbox-protocol';
import type { AgentConfig, ProxyConfig, ServiceDescriptorParsed } from '@ax/sandbox-protocol';
import {
  skillCredentialEnvName,
  projectEnvMapToBareNames,
} from './credential-namespace.js';
import {
  resolveEffectiveConnectors,
  resolveSkillReferencedConnectors,
  copyConnectorDefaultsForSession,
  partitionConnectorsBySignIn,
  skipConnectorsNeedingReconnect,
  connectorsSkippedPayload,
  SIGN_IN_STATUS_TIMEOUT_MS,
  skippedConnectorsPromptLine,
  foldConnectorCaps,
  stampConnectorHeaders,
  connectorCredentialEnvName,
  reconnectDetail,
  connectorSetFingerprint,
  type ResolvedConnectorForOrch,
  type ConnectorsSkippedPayload,
  ConnectorServiceCollisionError,
  type FoldConnectorResult,
} from './connector-union.js';
import {
  isNeedsReconnect,
  isCredentialNotFound,
  failedCredentialEnvName,
  credentialResolveFailures,
  errorLogFields,
} from './proxy-errors.js';
import {
  classifyRunnerExit,
  runnerExitLogFields,
  type RunnerExitInfo,
} from './runner-exit.js';
import {
  effectiveLimits,
  runnerEnv,
  warmSandboxTooOld,
  sandboxTimeLeftMs,
  DEFAULT_MAX_IDLE_MINUTES,
  DEFAULT_MAX_TURN_MINUTES,
  MID_TURN_ROTATION_MS,
  type AgentLimitSettings,
  type EffectiveLimits,
  type RunnerSize,
} from './agent-limits.js';
import {
  SAFE_NAME_RE,
  markServiceSetKept,
  ServiceRestartBook,
  ServiceSandboxCounter,
  buildServicesNote,
  listServiceSets,
  recordServiceSetFailure,
  selectServiceSet,
  serviceSetFailureFrom,
  serviceSetFailurePromptLine,
  isServiceSetDropReason,
  serviceSetRestartNote,
  serviceSetsPromptLine,
  type ServiceSet,
  type ServiceSetDropReason,
  type ServiceSetFailure,
} from './service-sets.js';
import {
  RESTART_REFUSALS,
  RESTART_WITH_SERVICES,
  SERVICE_RESTART_ALLOWED_TOOLS,
  SERVICE_RESTART_TOOL_REFUSAL,
  STOP_RESULTS,
  STOP_SERVICES,
  alreadyOnRefusal,
  atCapRefusal,
  parseRestartInput,
  restartAccepted,
  serviceToolScope,
  unknownSetRefusal,
  type ServiceToolResult,
} from './service-tools.js';

// ---------------------------------------------------------------------------
// @ax/chat-orchestrator — per-chat control plane
//
// Registers the host-side `agent:invoke` service hook. One agent:invoke call =
//
//   1. fire chat:start (veto-capable)
//   2. agents:resolve (Week 9.5 ACL gate)
//   3. Decide: route to existing live sandbox, or open fresh? (Task 16, J6)
//        - `ctx.conversationId` set AND its `active_session_id` is alive
//          → route into THAT session's inbox, skip sandbox:open-session.
//        - otherwise → open a fresh sandbox.
//   3.5 (fresh path) read the agent's identity (`agents:identity:get`,
//        TASK-989) — a failed read ends the turn here — then build the
//        system-prompt contributions (W1), then fire
//        `chat:system-prompt-landed` (veto-capable); a veto ends the turn
//        here, before any proxy or sandbox session exists (TASK-908).
//   4. (fresh path) sandbox:open-session — bind IPC listener, spawn runner.
//        The sandbox plugin internally calls `session:create` to mint the
//        session + bearer token (the token flows only into the runner's
//        env, never back to us — I9). We do NOT call session:create here;
//        `session:create` is not idempotent on sessionId and a double-create
//        would throw `duplicate-session`. The orchestrator's contract with
//        the sandbox plugin is: "you own session minting, I own the chat
//        lifecycle above it."
//   5. conversations:bind-session (when ctx.conversationId set) — write
//        active_session_id + active_req_id atomically. The SSE handler
//        (Task 7) keys off active_req_id to find the in-flight stream.
//   6. session:queue-work — enqueue the initial user message
//   7. await chat:end event (runner-driven, via IPC server)
//   8. cleanup — kill handle if still alive (only on the fresh path)
//
// The IPC server (Task 4) fires `chat:end` when the runner POSTs
// /event.chat-end. The orchestrator's own subscriber captures the outcome
// and resolves the awaiting deferred. Error-ish paths (chat:start rejection,
// a failed identity read, a `chat:system-prompt-landed` veto, sandbox-open
// failure, queue-work failure, chat timeout, sandbox early exit) synthesize a
// terminated outcome and fire chat:end themselves —
// audit-log style subscribers always see exactly one chat:end per agent:invoke.
// Happy-path chat:end is fired by the IPC server, NOT the orchestrator;
// double-firing would double-count in audit-log.
//
// Invariants:
//   I1 — Hook payloads are backend-agnostic. Input is `{ message, maxTurns? }`,
//        output is AgentOutcome — no transport / storage vocabulary (no
//        runnerEndpoint, sessionId leakage, etc.). sessionId exists on
//        AgentContext already, which is the kernel-level primitive.
//   I5 — Capabilities explicit. The orchestrator only calls the exact hooks
//        in its manifest (session:queue-work / session:terminate /
//        sandbox:open-session). It does NOT spawn, it does NOT
//        touch the filesystem, it does NOT open sockets. Those are
//        sandbox-subprocess / ipc-server's jobs.
// ---------------------------------------------------------------------------

/**
 * One row of the admin "Providers" panel: which model provider exists, what to
 * call it, and which credential slot holds its API key.
 *
 * NOTE — `packages/channel-web/src/components/admin/ProvidersPanel.tsx` keeps a
 * HAND-WRITTEN MIRROR of this list (invariant 2 forbids the cross-plugin
 * import, and @ax/core is server-side-only in channel-web today). Adding a
 * provider to `PROVIDER_ENDPOINTS` therefore means adding the matching row
 * there too — the field names below are the mirror's contract.
 */
export interface KnownProvider {
  /** Provider id — the first segment of a `provider/model-id` ref. */
  provider: string;
  /** Human label for admin surfaces. */
  name: string;
  /** Credential slot (env var) that carries this provider's API key. */
  slot: string;
  /** One line of help text under the row. */
  description: string;
}

/**
 * Derived from @ax/core's `PROVIDER_ENDPOINTS` — the single table both sides of
 * the sandbox boundary read (see `packages/core/src/providers.ts`). Deriving it
 * rather than restating it means a new provider can't be reachable-but-invisible
 * (or visible-but-unreachable) in the admin UI.
 */
export const KNOWN_PROVIDERS: readonly KnownProvider[] = Object.freeze(
  Object.values(PROVIDER_ENDPOINTS).map((ep) =>
    Object.freeze({
      provider: ep.id,
      name: ep.name,
      slot: ep.credentialEnvVar,
      description: ep.description,
    }),
  ),
);

export interface ChatOrchestratorConfig {
  /**
   * Runner id → absolute path to that runner's dist/main.js.
   *
   * PR 2 (design doc `2026-08-18-provider-agnostic-runner-design.md` §1): the
   * agent row carries a runner **id** (`'claude-sdk'`, …), never a path. The
   * id → path mapping is host config and lives here alone; only the resolved
   * absolute path crosses `sandbox:open-session`, exactly as before. That
   * boundary is the point of the change — see the PR's boundary review.
   *
   * Not validated here (the sandbox plugin does that). An agent whose runner
   * id has no entry fails the turn: silently falling back to some other
   * runner would run the agent on a runner the operator did not select.
   */
  runnerBinaries: Readonly<Record<string, string>>;
  // Bounded wait for chat:end. Defaults to 10 min. If the runner crashes or
  // hangs without emitting chat-end, we synthesize a terminated outcome
  // after this elapses. §6.2: the DEFAULT turn limit — an agent's own
  // `turnLimitMinutes` (clamped to `maxTurnMinutes`) replaces it.
  chatTimeoutMs?: number;
  /**
   * §6.2 — the chart's `chat.maxTurnMinutes`: an agent's `turnLimitMinutes`
   * is clamped to it on use (never refused). Default 120.
   */
  maxTurnMinutes?: number;
  /**
   * §6.2 — the chart's `chat.maxIdleMinutes`: an agent's `idleMinutes` is
   * clamped to it on use. Default 60.
   */
  maxIdleMinutes?: number;
  /**
   * §6.4(5) — the longest a sandbox lives from its open (the k8s pod ceiling,
   * `activeDeadlineSeconds`), in ms. A warm sandbox with less than the turn
   * limit plus 10 minutes left is retired instead of reused. Unset: sandboxes
   * have no ceiling, and nothing is retired for age.
   */
  sandboxMaxLifetimeMs?: number;
  /**
   * Bound on each `chat:start` subscriber, in ms. Defaults to
   * `CHAT_START_SUBSCRIBER_TIMEOUT_MS` (60 s); a subscriber past it is skipped
   * and the turn proceeds. Exposed so tests need not wait a minute.
   */
  chatStartSubscriberTimeoutMs?: number;
  /**
   * Bound on each subscriber of the `chat:end`, `chat:turn-error` and
   * `chat:permission-request` fires THIS plugin makes, in ms. Defaults to
   * `CHAT_EVENT_SUBSCRIBER_TIMEOUT_MS` (30 s). Exposed so tests need not wait.
   */
  chatEventSubscriberTimeoutMs?: number;
  /**
   * Slice 6 — bound on each subscriber of the two pre-turn events, in ms:
   * `chat:connectors-skipped` and (TASK-908) `chat:system-prompt-landed`. Both
   * fires are awaited before the turn starts (so a subscriber has seen them
   * before the turn can end, and the landed one can veto the spawn), so they
   * share a short bound of their own rather than the 30 s chat-event one.
   * Defaults to `CONNECTORS_SKIPPED_SUBSCRIBER_TIMEOUT_MS` (2 s). Exposed so
   * tests need not wait.
   */
  connectorsSkippedSubscriberTimeoutMs?: number;
  /**
   * Slice 6 — how long a ROUTINE turn waits on `mcp-oauth:status-batch`
   * before keeping every connector. Defaults to `SIGN_IN_STATUS_TIMEOUT_MS`
   * (2 s). Exposed so tests need not wait.
   */
  signInStatusTimeoutMs?: number;
  /**
   * TASK-878 — how long a caller waits on `proxy:close-session` before it
   * logs `proxy_close_session_timeout` and moves on (to `session:terminate`,
   * to the fresh spawn, to returning the turn's outcome). Defaults to
   * `PROXY_CLOSE_TIMEOUT_MS` (10 s). `Infinity` waits for the bus's own
   * service timeout. Exposed so tests need not wait.
   */
  proxyCloseTimeoutMs?: number;
  /**
   * W1 — how long a fresh spawn waits on EACH `system-prompt:augment:*`
   * provider (all run in parallel, so the whole step waits at most this
   * once). A provider past it counts as failed (`reason: 'deadline'`): an
   * optional one is dropped, a required one skips the whole augment. The
   * orchestrator owns this bound because a provider may register
   * `timeoutMs: Infinity`. Defaults to `AUGMENT_DEADLINE_MS` (15 s). Must be
   * a finite number > 0 — `Infinity` is refused at init.
   */
  augmentDeadlineMs?: number;
  // One-shot mode (default true for 6.5a): on the first `chat:turn-end` the
  // orchestrator queues a `cancel` entry into the runner's inbox, so the
  // runner exits cleanly after processing the single user message and emits
  // its final `event.chat-end`. Callers driving multi-message sessions set
  // this to false and queue additional user messages themselves.
  //
  // Why this lives here: the runner is persistent by design (design doc
  // §"Runner comparison") so it can service future multi-message flows.
  // Week 6.5a's only caller (the CLI) is one-shot. Rather than bifurcate the
  // runner's behavior, the orchestrator owns the "this chat is done" signal.
  oneShot?: boolean;
  /**
   * Keepalive mode (default false). When true, a turn completes on
   * `chat:turn-end` and the runner is LEFT WARM instead of cancelled; a
   * per-session idle timer reaps it later (graceful cancel → force kill).
   * The channel-web/k8s preset sets this; the CLI canary stays one-shot.
   * Mutually exclusive in spirit with `oneShot` — when keepAlive is true the
   * one-shot cancel path is not taken.
   */
  keepAlive?: boolean;
  /**
   * Idle window before the reaper queues a graceful cancel (ms). Default 5 min.
   * §6.2: the DEFAULT — an agent's own `idleMinutes` (clamped to
   * `maxIdleMinutes`) replaces it.
   */
  idleWindowMs?: number;
  /** Grace after the cancel before a force handle.kill() (ms). Default 10 s. */
  idleGraceMs?: number;
  /**
   * TASK-1150 — the longest the idle reaper holds a warm session, in total,
   * because the conversation's row binds a request to it (ms). The clock
   * starts at the first hold, and starts over when a turn starts or ends on
   * the session, or when the row binds it another request (a continuation a
   * person approved). Past it the session is reaped anyway
   * (`keepalive_reap_hold_expired`): the host can't tell a running decision
   * continuation from a stale binding (a refused turn, a wake-up that never
   * ran, a failed compare-clear). §6.5: unset (production), the hold is
   * max(30 min, the agent's turn limit), since a continuation may run as long
   * as a turn. Set, it is a test override: the hold for every agent. A finite
   * number ≥ 0 (0 never holds); anything else is refused at init.
   */
  reapHoldMaxMs?: number;
  /** System/built-in skills materialized into every session at LOWEST precedence
   *  (an explicit or default-attached skill of the same id wins). Empty by default. */
  builtinSkills?: ResolvedSkillForOrch[];
  /**
   * Dev services on demand (spec §3). `enabled` (default FALSE: a preset
   * turns them on only when its sandbox backend can run a set): on-demand
   * connectors' service sets can be started with `restart_with_services`.
   * Off folds none of them, offers no set and registers neither tool in the
   * catalog. On requires `keepAlive: true` (the restart swaps a warm sandbox
   * within one request; without it the turn's own sandbox is killed before
   * the swap), refused at init otherwise. `maxPerAgent` (default DEFAULT_MAX_SERVICE_SANDBOXES_PER_AGENT, 10):
   * the most live sandboxes with a set, plus pending restarts, one agent may
   * have (the chart's `chat.maxServiceSandboxesPerAgent`, §3.4). A positive
   * integer; anything else is refused at init.
   */
  onDemandServices?: { enabled?: boolean; maxPerAgent?: number };
}

/** §3.4 / decision 6 — the default per-agent cap on sandboxes running a service set. */
export const DEFAULT_MAX_SERVICE_SANDBOXES_PER_AGENT = 10;

// Slice 6 — the `chat:connectors-skipped` payload (built in connector-union).
export type { ConnectorsSkippedPayload };

export interface AgentInvokeInput {
  message: AgentMessage;
  // Forwarded to the runner's turn loop eventually. For 6.5a the runner has
  // its own default; the orchestrator currently ignores maxTurns for dispatch
  // but preserves the field name so the shape lines up with Week 4-6's
  // chat-loop.ts caller contract.
  maxTurns?: number;
}

// JIT (design §7/§11.5) — apply a user-approved capability grant. All fields
// are domain identifiers (a `skillId` is a catalog id); NO backend vocabulary
// (sha/pod/socket/bucket/generation/session-row) and NO secret. The grant
// widens only the user's OWN sandbox by exactly the vetted skill's declared
// hosts/slots (decision #3); the secret lives in the host credential store
// (TASK-35) and never enters this payload, the model, the transcript, or SSE.
export interface ApplyCapabilityGrantInput {
  conversationId: string;
  userId: string;
  agentId: string;
  skillId: string;
}
export interface ApplyCapabilityGrantOutput {
  attached: boolean;
}

// TASK-688 — Stop cancels the in-flight turn. Domain identifiers in, a boolean
// out: NO backend vocabulary (session ids, inbox cursors, pod names) crosses
// this hook. `interrupted:true` means "a stop is on its way to the turn" (queued
// now, or deferred behind a user message that is still being queued);
// `interrupted:false` means there was nothing to stop (no turn in flight, or its
// session is already gone).
export interface AgentInterruptInput {
  conversationId: string;
  userId: string;
}
export interface AgentInterruptOutput {
  interrupted: boolean;
}

// Phase 4 PR-B — authored-grant I/O. Structurally mirrors channel-web's local
// copy (no cross-plugin import, I2). `applied:false, reason:'not-authored'`
// signals the channel-web route to fall back to the catalog grant path.
//
// `shown?` is what the card displayed. Since TASK-100 a skill declares no
// capabilities, so this grant only flips the authored draft to active and
// never reads `shown`. The field stays on the input so the channel-web routes
// keep their wire shape.
export interface ApplyAuthoredCapabilityGrantInput {
  /**
   * The conversation whose session this grant ends (idle) or marks to restart
   * at its next turn (a turn in flight, TASK-1127), so the next turn
   * re-spawns with the now-approved caps. OPTIONAL (TASK-83): the in-chat card
   * always supplies it, but the My Skills "approve early" path has no
   * conversation — it approves a pending cap-skill BEFORE first use. When absent,
   * the grant still writes the approval rows + flips the skill active; it simply
   * skips the warm-session retire / live-widen (there's nothing live to widen),
   * and the user's next turn cold-spawns with the skill already approved.
   */
  conversationId?: string;
  userId: string;
  agentId: string;
  skillId: string;
  /** What the card displayed. Unread: see the note above. */
  shown?: { hosts: string[]; slots: string[]; npm: string[]; pypi: string[] };
}
export type ApplyAuthoredCapabilityGrantOutput =
  | {
      applied: true;
      /**
       * True when the conversation's session was ended now or will restart at
       * its next turn (marked now, also when ending it failed, or by a turn
       * in flight, on the session it runs on; TASK-1127); false when there
       * was no session and no turn in flight.
       */
      respawned: boolean;
    }
  | { applied: false; reason: 'not-authored' };

// Shapes of the peer hooks we bus.call. Duplicated structurally on purpose —
// I2 forbids cross-plugin imports. Drift would surface as a runtime shape
// error at call time.
interface SessionQueueWorkInput {
  sessionId: string;
  // `reqId` on user-message entries is REQUIRED (J9): the runner stamps
  // it onto every `event.stream-chunk` so the host-side stream router
  // (Task 5/7) can deliver chunks back to the originating request. We
  // forward `ctx.reqId` from the agent:invoke call (which is itself the
  // host-handled request).
  //
  // `cancel` and `interrupt` are DIFFERENT and must never be confused:
  //   - `cancel`    ends the SESSION (the runner drains and exits).
  //   - `interrupt` stops the RUNNING TURN and leaves the runner warm (Stop
  //     button, TASK-688). It carries no payload.
  entry:
    | { type: 'user-message'; payload: AgentMessage; reqId: string }
    // Dev services on demand — a restarted runner's opening note, host-written
    // (service-sets.ts `buildServicesNote`), never the person's words. `reqId`
    // is the request it continues, so it streams to the same caller.
    | { type: 'host-note'; note: string; reqId: string }
    | { type: 'cancel' }
    | { type: 'interrupt' };
}
interface SessionQueueWorkOutput {
  cursor: number;
}
interface SessionTerminateInput {
  sessionId: string;
}

// `tool-policy:list-agent-overrides` — the agent's stored per-tool verdicts.
// Shape duplicated here (no cross-plugin import); the response is validated
// defensively by `deniedToolKeys` because it is read as `unknown`.
interface ToolPolicyListAgentOverridesInput {
  agentId: string;
}

/**
 * Canonical tool keys the agent's policy DENIES — a row whose `verdict` OR
 * `ceiling` is `'deny'` (a ceiling of deny means the tool can never be
 * allowed, so offering it is pointless). Deduped + sorted for a stable
 * snapshot. Anything malformed (non-object response, non-array `overrides`,
 * a row without a string `toolKey`) contributes nothing — this feeds catalog
 * hygiene, never enforcement, so the safe failure is "no extra denies".
 */
export function deniedToolKeys(out: unknown): string[] {
  if (typeof out !== 'object' || out === null) return [];
  const overrides = (out as { overrides?: unknown }).overrides;
  if (!Array.isArray(overrides)) return [];
  const keys = new Set<string>();
  for (const row of overrides) {
    if (typeof row !== 'object' || row === null) continue;
    const r = row as { toolKey?: unknown; verdict?: unknown; ceiling?: unknown };
    if (typeof r.toolKey !== 'string' || r.toolKey.length === 0) continue;
    if (r.verdict === 'deny' || r.ceiling === 'deny') keys.add(r.toolKey);
  }
  return [...keys].sort();
}

// agents:resolve — registered by @ax/agents. The orchestrator hard-depends
// on this hook now; with the multi-tenant slice every chat goes through an
// agent, including dev/test paths (the test harness mocks the hook). I2:
// no @ax/agents import — the shape is duplicated here.
interface AgentsResolveInput {
  agentId: string;
  userId: string;
}
// §6.2 — `turnLimitMinutes`, `idleMinutes` and `runnerSize` come from
// AgentLimitSettings (null/absent = the default; clamped on use, see
// ./agent-limits.ts).
interface AgentRecord extends AgentLimitSettings {
  id: string;
  ownerId: string;
  ownerType: 'user' | 'team';
  visibility: 'personal' | 'team';
  /**
   * TASK-1246 — is the turn's person (the `userId` resolve was asked about)
   * one of this agent's owners? Always false on a team agent, which has none.
   * Absent from a resolve that predates the field. Read only to decide whether
   * the session offers the identity tools and first-run setup (TASK-1248,
   * `mayChangeIdentity` at spawn): UX, never a grant. @ax/agents' identity
   * hooks refuse a non-owner's write themselves.
   */
  isOwner?: boolean;
  displayName: string;
  allowedTools: string[];
  mcpConfigIds: string[];
  model: string;
  /**
   * PR 2 — runner selection. An **id** (`'claude-sdk'`, `'aisdk'`), never a
   * path or module specifier: the orchestrator maps it to a binary through
   * `ChatOrchestratorConfig.runnerBinaries`. @ax/agents owns the allow-list;
   * this side only looks the id up and fails loudly on a miss.
   */
  runner: string;
  /**
   * Phase 2 — egress allowlist. Hostnames the per-session proxy permits the
   * runner to reach (exact match). Empty/undefined means "no egress" (the
   * proxy denies every CONNECT/HTTP request that doesn't appear in the
   * list). The dev-agents-stub seeds `['api.anthropic.com']` so the SDK
   * runner can call Anthropic; production agents grow per-row allowlists
   * in Phase 9.5+.
   */
  allowedHosts?: string[];
  /**
   * Phase 2 — per-session credential refs. The orchestrator passes these
   * to `proxy:open-session`, which resolves each ref via `credentials:get`
   * and registers a `ax-cred:<hex>` placeholder in the listener's
   * substitution registry. The runner only ever sees the placeholder
   * inside its env map (I1: real credentials never enter the sandbox).
   */
  requiredCredentials?: Record<string, { ref: string; kind: string }>;
  /**
   * Phase 1 (skill-install) — admin-managed skills attached to this agent.
   * The orchestrator resolves each via `skills:resolve` before
   * `proxy:open-session` and unions their allowedHosts + merges
   * credentialBindings into the proxy call. Empty/absent means no
   * installed skills (back-compat for older agent rows that pre-date
   * the skill_attachments column).
   */
  skillAttachments?: Array<{
    skillId: string;
    credentialBindings: Record<string, string>;
  }>;
  /**
   * TASK-107 — the connector ids this agent is attached to (the agent row's
   * `connector_attachments` store, replacing TASK-98's `mcpConfigIds` stopgap).
   * Forwarded to `connectors:list-effective`, which resolves each; the
   * orchestrator folds its Capabilities into the session (one source of the
   * effective set, alongside the owner's legacy items). Opaque connector-id slugs — no
   * backing mechanism vocab. Empty/absent ⟹ no attached connectors (back-compat with a
   * resolve impl predating the field).
   */
  connectorAttachments?: string[];
  /**
   * TASK-739 — connector ids removed from this agent that would otherwise
   * arrive as a legacy-owned item (the agent row's `connector_exclusions`).
   * Forwarded to `connectors:list-effective`. Absent ⟹ no exclusions.
   */
  connectorExclusions?: string[];
}
interface AgentsResolveOutput {
  agent: AgentRecord;
}

// agents:identity:get — TASK-989, registered by @ax/agents (the only store of
// an agent's identity, soul, people's Instructions and first-run state). Read
// once per FRESH spawn and frozen into `agentConfig.identity`; a routed turn
// reads nothing. Optional peer (`optionalCalls`): absent, the spawn carries no
// identity and no identity tool is offered or hidden. I2: no @ax/agents
// import — the shape is duplicated here, and only the fields read here are
// declared (`revision` is the hook's write-CAS counter and never leaves it).
const AGENTS_IDENTITY_GET_HOOK = 'agents:identity:get';
interface AgentsIdentityGetInput {
  agentId: string;
}
const IDENTITY_BOOTSTRAP_STATES = ['none', 'pending', 'done'] as const;
interface AgentIdentityAtSpawn {
  identity: string;
  soul: string;
  instructions: string;
  bootstrap: (typeof IDENTITY_BOOTSTRAP_STATES)[number];
}

/**
 * The reply's three texts and its first-run state, or `null` when the reply
 * is not that shape. Strict on purpose: a malformed reply must end the turn
 * (fail closed) rather than spawn without the people's Instructions.
 */
function parseIdentityAtSpawn(raw: unknown): AgentIdentityAtSpawn | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const { identity, soul, instructions, bootstrap } = raw as Record<string, unknown>;
  if (typeof identity !== 'string' || typeof soul !== 'string' || typeof instructions !== 'string') {
    return null;
  }
  const state = IDENTITY_BOOTSTRAP_STATES.find((s) => s === bootstrap);
  if (state === undefined) return null;
  return { identity, soul, instructions, bootstrap: state };
}

// skills:resolve — registered by @ax/skills. Duplicated structurally per I2
// (no @ax/skills import). The orchestrator calls this when the agent has
// skillAttachments and the service is registered.
interface SkillsResolveInput {
  skillIds: string[];
  /** When provided, user-scoped skills for this user override same-id globals. */
  ownerUserId?: string;
}
// Structural mirror of @ax/skills McpServerSpec (I2 — no cross-plugin imports).
// The orchestrator does NOT re-validate; trust comes from skills:resolve having
// already parsed the manifest. The sandbox schemas (k8s + subprocess) do the
// boundary re-validation downstream.
interface McpServerSpecForOrch {
  name: string;
  transport: 'http';
  url?: string;
  allowedHosts: string[];
  credentials: Array<{ slot: string; kind: string; description?: string; account?: string }>;
  headers?: Record<string, string>;
}
export interface ResolvedSkillForOrch {
  id: string;
  bodyMd: string;
  manifestYaml: string;
  // JIT Phase 1a — extra (non-SKILL.md) bundle files from skills:resolve.
  // Optional + `?? []` at the construction site for back-compat with a
  // skills:resolve impl that predates the bundle field.
  files?: { path: string; contents: string }[];
  // TASK-92 / TASK-111 — the skill's top-level `connectors[]` soft-dependency
  // reference list (a flat list of opaque connector-id slugs). @ax/skills'
  // `skills:resolve` returns this (ResolvedSkill.connectors); the mirror surfaces
  // it so the orchestrator resolves each referenced connector into sandbox caps
  // via `connectors:resolve` (the skill→connector cap-resolution bridge — see
  // resolveSkillReferencedConnectors). TASK-100 — this is the ONLY reach a skill
  // declares now (the capability block was removed). Optional + `?? []` at the
  // read site for back-compat with a projection that predates the field. NEVER
  // carries backing-mechanism vocab (just connector-id slugs).
  connectors?: string[];
}
interface SkillsResolveOutput {
  skills: ResolvedSkillForOrch[];
}

// agents:resolve-authored-skills — registered by @ax/agents (Phase 3 A2).
// Returns the agent's own self-authored draft skills (quarantine-filtered).
// Duplicated structurally per I2 (no @ax/agents import). Conditionally called via
// bus.hasService — NOT declared in the manifest, same convention as
// skills:resolve / skills:list-defaults.
/** Authored-draft projection mirror (structurally mirrors @ax/agents'
 * AuthoredResolvedSkill — NOT an import, per invariant #2). Adds `description`
 * (used for context/logging).
 *
 * TASK-100 — a skill declares no capabilities, so there is no per-skill
 * `proposalDelta` and no per-skill capability approval card: a model-authored
 * skill is zero-reach instruction scaffolding, and its connectors' reach is
 * an admin defines when it creates the connector. The skill's connectors[] (inherited from
 * ResolvedSkillForOrch) feed the skill→connector bridge. */
export interface AuthoredResolvedSkillForOrch extends ResolvedSkillForOrch {
  description: string;
  /** Gate verdict (TASK-76, §D3). Only `active` skills materialize their bytes
   * into the spawn union; a `pending` skill projects NOTHING (no body, no
   * name/description in context). Optional for back-compat with an agents
   * projection that predates the field (defaults to `active`). */
  status?: 'active' | 'pending';
}
interface AgentsResolveAuthoredSkillsOutput {
  skills: AuthoredResolvedSkillForOrch[];
}

// skills:list-user-attachments — registered by @ax/skills (TASK-33).
// Duplicated structurally per I2 (no @ax/skills import). Conditionally called
// via bus.hasService — NOT declared in the manifest, same convention as
// skills:resolve / skills:list-defaults.
interface SkillsListUserAttachmentsInput {
  userId: string;
  agentId: string;
}
interface SkillsListUserAttachmentsOutput {
  attachments: Array<{ skillId: string; credentialBindings: Record<string, string> }>;
}

// host-grants:list — duplicated structurally per I2 (no @ax/host-grants
// import). TASK-1212: an agent's allowed sites belong to the agent, so the read
// is keyed by the agent alone. The answer has one entry per host, with the
// earliest `grantedAt` (ISO-8601) of whoever added it.
interface HostGrantsListInput {
  agentId: string;
}
interface HostGrantsListOutput {
  hosts: Array<{ host: string; grantedAt: string }>;
}

// proxy:* shapes — duplicated structurally per I2. The orchestrator does
// NOT import from @ax/credential-proxy; calls flow through bus.call.
interface ProxyOpenSessionInput {
  sessionId: string;
  userId: string;
  agentId: string;
  /** Hostnames this session may reach (exact match). */
  allowlist: string[];
  /**
   * envName → { ref to credentials store, kind hint for downstream policy,
   * allowedHosts: the hosts this credential's placeholder may be SUBSTITUTED
   * for }.
   *
   * `allowedHosts` is the credential BINDING (TASK-687): independent of
   * `allowlist` above. The allowlist answers "where may this session reach";
   * the binding answers "where may THIS credential's real value be sent".
   * The proxy substitutes a placeholder only on egress to a host in its own
   * credential's `allowedHosts`; absent/empty => never substituted (default
   * deny). The orchestrator fills it only from sources the model/user cannot
   * set for the session — never from the (user-widenable) allowlist.
   */
  credentials: Record<string, ProxyCredentialEntry>;
  /**
   * TASK-1212 — hosts the agent should be told are allowed now: kept sites
   * granted since the agent last spoke in this conversation that no other
   * source already allows. The proxy keeps each one that is on `allowlist` for
   * the session's first drain (the runner's "now allowed" line). It grants
   * nothing; omitted when there is nothing to tell.
   */
  newlyAllowedHosts?: string[];
}

/**
 * One credential in the `proxy:open-session` input.
 *
 * `metered` (TASK-715) marks the MODEL-PROVIDER key: the operator pays for what
 * it spends, and code in the sandbox can drive it just as the runner does. When
 * present, the proxy (a) splices this credential only into requests matching
 * `requests` (`"METHOD /path"`, from the provider table) and (b) counts what
 * those calls use and stops splicing once the user is over their limit. Only the
 * provider-default path sets it, from `PROVIDER_ENDPOINTS` (code, not a store
 * row); nothing the model or the user typed can add or widen it.
 */
interface ProxyCredentialEntry {
  ref: string;
  kind: string;
  allowedHosts?: string[];
  metered?: { requests: string[] };
}
interface ProxyOpenSessionOutput {
  /** `unix:///path/to/sock` OR `tcp://127.0.0.1:<port>` — translated below. */
  proxyEndpoint: string;
  /** Root CA cert PEM the sandbox must trust. */
  caCertPem: string;
  /** envName → opaque placeholder token (`ax-cred:<32-hex>`). */
  envMap: Record<string, string>;
  /**
   * Per-session proxy token (TASK-52; the proxy's caller-authentication
   * credential since TASK-158). Threaded onto `proxyConfig` so the sandbox
   * carries it as Proxy-Authorization; the proxy refuses a request without it.
   * Required (TASK-784): a missing or malformed token fails the turn at
   * session-open (`proxy-open-failed`) instead of spawning a runner that then
   * dies at boot. Stub proxies (test harness) mint a dummy 32-hex token.
   */
  proxyAuthToken: string;
}
interface ProxyCloseSessionInput {
  sessionId: string;
}

// Public subset of @ax/credential-proxy's `event.http-egress` payload the
// reactive egress wall (TASK-37) keys off. Re-declared locally (I2 — no
// cross-plugin import); only the storage-agnostic fields we read. The proxy's
// full HttpEgressEvent carries more, but a subscriber must never key off
// backend-specific fields — `host`/`sessionId`/`blockedReason` are all public.
interface HttpEgressEventLike {
  sessionId: string;
  userId: string;
  host: string;
  blockedReason?:
    | 'allowlist'
    | 'private-ip'
    | 'canary'
    | 'tls-error'
    | 'request-body-too-large'
    | 'proxy-auth';
}

// TASK-74 — the `skills:proposed` notify the host fires after a successful
// skills:propose write. Storage-agnostic ids; the orchestrator marks the
// PROPOSING session (read from ctx.sessionId, stamped by the IPC server from the
// runner's bearer token) for re-spawn next turn. Re-declared here per I2 (no
// @ax/skills import); the field shape mirrors @ax/skills' SkillsProposedEvent.
interface SkillsProposedLike {
  ownerUserId: string;
  agentId: string;
  skillId: string;
  status: 'active' | 'pending' | 'quarantined';
}

// AgentConfig (sent through sandbox:open-session and persisted on the session
// row) now comes from @ax/sandbox-protocol (type-only import above). The
// session-postgres / session-inmemory plugins declare the same shape; drift is
// caught at the bus call site.

// conversations:* shapes — Week 10–12 Tasks 14 + 16. Duplicated here per I2
// (no cross-plugin imports). The orchestrator reads `activeSessionId` to
// decide whether to route the message into an existing sandbox session or
// open a fresh one, and binds the conversation row on either path.
interface ConversationsGetInput {
  conversationId: string;
  userId: string;
}
interface ConversationsGetOutput {
  conversation: {
    conversationId: string;
    userId: string;
    agentId: string;
    activeSessionId: string | null;
    activeReqId: string | null;
    /**
     * ISO-8601. Bumped only when a turn ends with content, so it is when the
     * agent last spoke here. Null before the first such turn. TASK-1212 reads
     * it to tell which kept sites are news to the agent.
     */
    lastActivityAt?: string | null;
    /** Dev services on demand — the conversation's service set, or null (off). Absent on an older store: off. */
    serviceSet?: string | null;
  };
}
// Dev services on demand — @ax/conversations' owner-scoped setter (Task 3.1).
// `userId` must be the conversation owner's real id (the same one every
// conversations:get here passes), never a synthetic actor.
interface ConversationsSetServiceSetInput {
  conversationId: string;
  userId: string;
  serviceSet: string | null;
}
interface ConversationsBindSessionInput {
  conversationId: string;
  sessionId: string;
  reqId: string;
  /**
   * `agents.runner` — recorded onto the conversation so the row says whose
   * format the stored transcript is in. Optional on the wire: a caller that
   * does not know must leave the stored value alone rather than clear it.
   */
  runnerType?: string;
  /**
   * TASK-1226 — compare-and-set: bind only while the row still names this
   * session (`null`: no session bound), else `PluginError({ code: 'conflict' })`
   * and nothing written. Omitted: unconditional. See compareAndBind.
   */
  expectedSessionId?: string | null;
}
type ConversationsBindSessionOutput = void;
/**
 * What compareAndBind did: wrote the row, left a newer binding on it (every
 * compare-and-set conflicted, so nothing was written), or failed for another
 * reason, such as a database error (logged at warn). A failed call may still
 * have written the row: the bus can time the call out while its UPDATE
 * commits later, and a connection can reset after the commit.
 */
type CompareAndBindOutcome = 'bound' | 'kept-newer' | 'failed';

// session:is-alive — Task 16 (J6). Host-internal liveness probe registered
// by both session backends. True iff the row exists and `terminated = false`;
// nonexistent sessionIds return `{ alive: false }` (no throw).
interface SessionIsAliveInput {
  sessionId: string;
}
interface SessionIsAliveOutput {
  alive: boolean;
}

// system-prompt contributions (W1,
// `docs/plans/2026-10-12-w1-prompt-contributions-design.md`). Any plugin may
// add a block to an agent's system prompt by registering ONE service under
// one of two name prefixes (shared contract in @ax/core):
//
//   - `system-prompt:augment:required:<name>` — may return `rules`, `context`,
//     `recall`. If it fails, the WHOLE augment is skipped for that spawn
//     (every provider, normal and bootstrap): context or recall without the
//     Rules that govern them is the worst outcome. Register here only if you
//     carry `rules`. A required provider that returns no `rules`, or no
//     required provider at all, is NOT a failure.
//   - `system-prompt:augment:optional:<name>` — `brief`, `context` and
//     `recall`. A failure drops just this provider's blocks.
//
// A name under `system-prompt:augment:` with any other class segment is
// ignored (logged once per orchestrator instance). The family is discovered
// with `bus.listServices()` at spawn time, the same way `credentials:login:*`
// is, so it stays out of the manifest's calls/optionalCalls; none registered
// is a no-op.
//
// Every provider is called in parallel, each in its own isolated step:
// call → orchestrator deadline (`augmentDeadlineMs`, default
// `AUGMENT_DEADLINE_MS`) → `SystemPromptAugmentOutputSchema` → class rule (an
// optional provider returning `rules`, even empty, is invalid as a whole) →
// size (any body over `SYSTEM_PROMPT_AUGMENT_MAX_BODY_CHARS` is `too_large`).
// "Failed" = threw, missed the deadline, or invalid output.
//
// Sections set the order: non-empty bodies join with a blank line in section
// order `rules`, `brief`, `context`, `recall`, and within a section by full
// service name (plain code-unit compare, so the bytes never depend on locale
// or registration order and the prompt cache stays warm). Only `rules` and
// `brief` bodies reach `agentConfig.systemPromptBootstrapAugment` (TASK-524:
// bootstrap mode admits only person-written content no agent can change; a task
// check-in's brief is that, and without it a check-in run by an agent still in
// its first-run chat would not know what it is for).
//
// Known limit (spec §3.4): the deadline stops the WAIT, not the handler — bus
// deadlines never cancel an effect. Under a `callJoined` caller (a routine
// run) a hung provider still holds that run's lifecycle lock until it
// settles; the bus's stall diagnostics name it. The deadline unblocks session
// startup only.
//
// Note: augmentation applies ONLY on the fresh-spawn path. The routed-into-
// existing-sandbox path reuses the originally-frozen `agentConfig.systemPromptAugment`
// that was baked into the runner's session at first spawn; the prompt is never
// shifted under a running runner. When something the prompt carries changes —
// the agent's identity, soul, Instructions or first-run state (@ax/agents,
// TASK-989), or a provider's own content — its owner fires
// `system-prompt:augment-changed { agentId }` and the orchestrator retires that
// agent's live sessions at their NEXT turn boundary, so the fresh spawn
// re-reads the identity and re-augments (TASK-612).
// Providers read ctx (userId, agentId, sessionId, etc.) — the input is empty.
type AugmentClass = 'required' | 'optional';
type AugmentFailureReason = 'threw' | 'deadline' | 'invalid' | 'too_large';
type AugmentStep =
  | { ok: true; provider: string; cls: AugmentClass; out: SystemPromptAugmentOutput }
  | {
      ok: false;
      provider: string;
      cls: AugmentClass;
      reason: AugmentFailureReason;
      err?: unknown;
      /** What was wrong, for the log: field paths and codes, never body text. */
      detail?: AugmentFailureDetail;
    };
type AugmentFailureDetail =
  | { issues: Array<{ path: string; code: string }> }
  | { section: (typeof AUGMENT_SECTIONS)[number]; length: number };

/** Cap on zod issues copied into one log line. */
const AUGMENT_MAX_LOGGED_ISSUES = 5;

const AUGMENT_FAMILY_PREFIX = 'system-prompt:augment:';
const AUGMENT_SECTIONS = ['rules', 'brief', 'context', 'recall'] as const;
/** The sections bootstrap mode admits, in section order. */
const BOOTSTRAP_SECTIONS = ['rules', 'brief'] as const;
const AUGMENT_DEADLINE_MISSED: unique symbol = Symbol('augment-deadline-missed');

/** One provider's isolated step: call → deadline → schema → class rule → size. */
async function runAugmentProvider(
  bus: HookBus,
  ctx: AgentContext,
  provider: string,
  cls: AugmentClass,
  deadlineMs: number,
): Promise<AugmentStep> {
  const fail = (
    reason: AugmentFailureReason,
    err?: unknown,
    detail?: AugmentFailureDetail,
  ): AugmentStep => ({
    ok: false,
    provider,
    cls,
    reason,
    ...(err !== undefined ? { err } : {}),
    ...(detail !== undefined ? { detail } : {}),
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let raw: unknown;
  try {
    const call = bus.call<SystemPromptAugmentInput, unknown>(provider, ctx, {});
    // If the deadline wins, a later rejection of the losing call must never
    // surface as unhandled.
    call.catch(() => undefined);
    const deadline = new Promise<typeof AUGMENT_DEADLINE_MISSED>((resolve) => {
      timer = setTimeout(() => resolve(AUGMENT_DEADLINE_MISSED), deadlineMs);
      timer.unref?.();
    });
    raw = await Promise.race([call, deadline]);
  } catch (err) {
    return fail('threw', err);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  if (raw === AUGMENT_DEADLINE_MISSED) return fail('deadline');
  const parsed = SystemPromptAugmentOutputSchema.safeParse(raw);
  if (!parsed.success) {
    // Path and code only: a zod `message` can quote the provider's own keys.
    const issues = parsed.error.issues
      .slice(0, AUGMENT_MAX_LOGGED_ISSUES)
      .map((i) => ({ path: i.path.join('.'), code: i.code }));
    return fail('invalid', undefined, { issues });
  }
  const out = parsed.data;
  if (cls === 'optional' && out.rules !== undefined) {
    return fail('invalid', undefined, {
      issues: [{ path: 'rules', code: 'optional_provider_returned_rules' }],
    });
  }
  for (const section of AUGMENT_SECTIONS) {
    const body = out[section];
    if (body !== undefined && body.length > SYSTEM_PROMPT_AUGMENT_MAX_BODY_CHARS) {
      return fail('too_large', undefined, { section, length: body.length });
    }
  }
  return { ok: true, provider, cls, out };
}

/**
 * Discover, call and assemble the system-prompt contribution family. Returns
 * `null` when a required provider failed (no augment at all); otherwise the
 * normal and bootstrap strings (either may be empty) and `landed`: the full
 * service names of the providers whose step succeeded AND returned at least
 * one non-empty body, in the steps' plain code-unit order (TASK-908, the
 * `chat:system-prompt-landed` payload). A provider that answered `{}` or only
 * empty bodies put nothing in the prompt, so it is not listed — which is what
 * lets a subscriber refuse a spawn whose contribution didn't land.
 */
async function buildSystemPromptAugment(
  bus: HookBus,
  ctx: AgentContext,
  deadlineMs: number,
  unknownClassLogged: Set<string>,
): Promise<{ normal: string; bootstrap: string; landed: string[] } | null> {
  const providers: Array<{ name: string; cls: AugmentClass }> = [];
  for (const name of bus.listServices()) {
    if (name.startsWith(SYSTEM_PROMPT_AUGMENT_REQUIRED_PREFIX)) {
      providers.push({ name, cls: 'required' });
    } else if (name.startsWith(SYSTEM_PROMPT_AUGMENT_OPTIONAL_PREFIX)) {
      providers.push({ name, cls: 'optional' });
    } else if (name.startsWith(AUGMENT_FAMILY_PREFIX) && !unknownClassLogged.has(name)) {
      unknownClassLogged.add(name);
      ctx.logger.warn('system_prompt_augment_unknown_class', { provider: name });
    }
  }
  if (providers.length === 0) return { normal: '', bootstrap: '', landed: [] };

  const steps = await Promise.all(
    providers.map((p) => runAugmentProvider(bus, ctx, p.name, p.cls, deadlineMs)),
  );
  // Plain code-unit order, never localeCompare: same bytes on every host.
  steps.sort((a, b) => (a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0));

  let requiredFailed = false;
  for (const step of steps) {
    if (step.ok) continue;
    ctx.logger.warn('system_prompt_contribution_failed', {
      provider: step.provider,
      class: step.cls,
      reason: step.reason,
      ...step.detail,
      ...(step.reason === 'threw'
        ? { err: step.err instanceof Error ? step.err : new Error(String(step.err)) }
        : {}),
    });
    if (step.cls === 'required') requiredFailed = true;
  }
  if (requiredFailed) {
    for (const step of steps) {
      if (!step.ok && step.cls === 'required') {
        ctx.logger.warn('system_prompt_augment_suppressed', { provider: step.provider });
      }
    }
    return null;
  }

  const succeeded = steps.flatMap((s) => (s.ok ? [s] : []));
  // A section's body, if non-empty: the one test for "this reaches the prompt",
  // shared by the joins and `landed` so a listed provider's text is in `normal`
  // and an unlisted one's is not.
  const bodyOf = (
    out: SystemPromptAugmentOutput,
    section: (typeof AUGMENT_SECTIONS)[number],
  ): string[] => {
    const body = out[section];
    return body !== undefined && body.length > 0 ? [body] : [];
  };
  const bodies = (section: (typeof AUGMENT_SECTIONS)[number]): string[] =>
    succeeded.flatMap(({ out }) => bodyOf(out, section));
  return {
    normal: AUGMENT_SECTIONS.flatMap(bodies).join('\n\n'),
    bootstrap: BOOTSTRAP_SECTIONS.flatMap(bodies).join('\n\n'),
    landed: succeeded
      .filter(({ out }) => AUGMENT_SECTIONS.some((section) => bodyOf(out, section).length > 0))
      .map((s) => s.provider),
  };
}

/**
 * Proxy-session blob threaded from the orchestrator into the sandbox plugin.
 * The orchestrator opens a `proxy:open-session` BEFORE `sandbox:open-session`
 * (when @ax/credential-proxy is loaded) and packs the resolved endpoint, CA
 * cert PEM, and per-session credential placeholder envMap into this shape.
 *
 * The shape (`ProxyConfig`) is the shared `sandbox:open-session` contract from
 * @ax/sandbox-protocol (type-only import above). Field naming is deliberately
 * backend-agnostic (I3): `endpoint` (TCP loopback, subprocess) and
 * `unixSocketPath` (k8s) are mutually exclusive — `endpointToProxyConfig`
 * below sets exactly one, which is exactly what the shared schema's refine
 * enforces at the sandbox boundary. `caCertPem` is the PEM bytes; the sandbox
 * plugin owns "where on disk to write this." The orchestrator never knows.
 */
// (ProxyConfig type imported from @ax/sandbox-protocol — see import above.)

interface InstalledSkillForSandbox {
  id: string;
  /**
   * JIT Phase 1a — the skill bundle as a FILE TREE. The first file is the
   * reconstructed `SKILL.md` ('---\n' + manifestYaml + '---\n' + bodyMd);
   * any extra (non-SKILL.md) files resolved from the store ride after it.
   * Replaces the former single `skillMd` string so a skill can carry scripts /
   * data / templates, not just instructions.
   */
  files: { path: string; contents: string }[];
  /**
   * Phase B (capabilities.mcpServers) — bundled MCP servers declared by the
   * skill's manifest. Sandbox plugins materialize one `.mcp.json` per skill
   * alongside SKILL.md so the SDK auto-discovers bundled MCP servers via
   * its `'project'` setting source. Empty array when the manifest omits
   * `capabilities.mcpServers` — every entry stays grouped per-skill (no
   * cross-skill union; the `.mcp.json` shape is per-directory).
   */
  mcpServers: McpServerSpecForOrch[];
  /**
   * TASK-14 (CLI-1 part 2) — the skill's top-level `capabilities.allowedHosts`
   * + `capabilities.credentials` slots, forwarded so the runner can wire
   * skill-declared credentials into `git`'s HTTP Basic auth (a host-scoped
   * `url.<base>.insteadOf` rewrite carrying the `ax-cred:<hex>` placeholder for
   * each credentialed host). Without this, `git clone https://<host>/...` over
   * the proxy bails with "could not read Username" because git — unlike the
   * model's explicit `$SLOT` curl usage — never sends the placeholder. Only the
   * opaque placeholder is wired (real secrets stay host-side, I1); the rewrite
   * is scoped to the declared hosts only (I5). The orchestrator already has
   * both arrays from `skills:resolve`; threading them avoids re-parsing the
   * SKILL.md YAML at the runner's trust boundary.
   */
  allowedHosts: string[];
  /**
   * TASK-86 — `slot` is the BARE env-var name the skill reads (e.g.
   * `LINEAR_API_KEY`); `placeholder` is the skill's OWN resolved
   * `ax-cred:<hex>` token, threaded so git HTTP-Basic wiring uses the skill's
   * own credential even when another skill won the flat-env stamp for the same
   * bare name. Optional + back-compat: when absent, git wiring falls back to
   * `envMap[slot]` (the pre-TASK-86 path).
   */
  credentials: Array<{ slot: string; kind: 'api-key'; placeholder?: string | undefined }>;
}

interface OpenSessionInput {
  sessionId: string;
  workspaceRoot: string;
  runnerBinary: string;
  /**
   * Owner triple — userId / agentId / agentConfig. Resolved by the
   * orchestrator from agents:resolve and forwarded through the sandbox
   * plugin so the v2 session row can be written atomically with the
   * session itself. The runner reads this back via session:get-config
   * (Task 6d). `conversationId` is forwarded the same way when the
   * inbound request carried one (channel-web SSE flow); the runner uses
   * it to choose resume-vs-fresh-spawn without a separate lookup.
   */
  owner: {
    userId: string;
    agentId: string;
    agentConfig: AgentConfig;
    conversationId?: string;
    /**
     * TASK-181 — host-derived session origin: `'routine'` for a scheduled
     * @ax/routines fire, `'user'`/absent for an interactive turn. Taken from
     * `ctx.source` (set host-side: routines `fire.ts` stamps `'routine'`; user
     * turns leave it unset). Forwarded into session:create so the IPC server
     * can stamp it onto the happy-path runner-completed chat:end ctx.
     * @ax/memory reads it there (and on a routine turn's tool calls): it still
     * stores a routine turn's rows, but with no conversation, so a scheduled
     * run never counts toward the skill-reflection recurrence gate (TASK-616).
     * SECURITY: never sourced from a runner-supplied frame — only from
     * ctx.source on the host. TASK-1091 added `'external'` (a person with no
     * access to the agent is present).
     */
    source?: AgentContextSource;
    /**
     * TASK-1091 — who sees the session's replies, from `ctx.audience`,
     * normalized by `audienceOf` (an unknown value forwards as `'shared'`).
     * Rides the same host-only path as `source` into the session record, so
     * the runner's tool calls (memory_recall) see it on their rebuilt ctx.
     * Absent for a turn whose ctx has none (a private turn).
     */
    audience?: AgentContextAudience;
  };
  /**
   * Per-session proxy blob from `proxy:open-session`. REQUIRED (TASK-838):
   * the sandbox backends' OpenSessionInputSchema refuses an input without
   * one, because the runner cannot boot without the proxy env. The
   * orchestrator never reaches sandbox:open-session without it — a preset
   * missing @ax/credential-proxy ends the turn earlier with
   * `proxy-not-loaded`.
   */
  proxyConfig: ProxyConfig;
  /**
   * Phase 1 (skill-install) — installed-skill SKILL.md files to materialize
   * inside the sandbox at $CLAUDE_CONFIG_DIR/skills/<id>/SKILL.md. The
   * sandbox plugin writes them BEFORE spawning the runner; the SDK's
   * 'user' source discovers them at boot. Empty/absent means no skills
   * to materialize (Phase 0's empty skills/ dir is left as-is).
   */
  installedSkills?: InstalledSkillForSandbox[];
  /**
   * TASK-153 — dev SERVICES folded from the agent's admin-approved connectors'
   * `capabilities.services` (a database, a cache, …). Each is the canonical
   * `ServiceDescriptorParsed` wire shape; both sandbox backends re-validate it at
   * the boundary (digest-pin, caps, no smuggled backend vocab) and render it
   * (k8s native sidecars / subprocess docker-compose). Omitted when no connector
   * declares one. Capped at 8 by the wire schema. Half-wired window stays OPEN
   * until the S7 end-to-end canary closes it.
   */
  services?: ServiceDescriptorParsed[];
  /**
   * §3.5 — the agent's runner size (millicores / MiB), as stored. The sandbox
   * clamps it to the chart maximums. Omitted when the agent sets none.
   */
  runnerSize?: RunnerSize;
  /**
   * §6.2 — the runner's idle floor and turn limit, whole ms as digit strings
   * (`runnerEnv`). The only env this hook lets the orchestrator set.
   */
  env?: { AX_INBOX_IDLE_MS?: string; AX_TURN_LIMIT_MS?: string };
}
interface OpenSessionHandle {
  kill(): Promise<void>;
  exited: Promise<RunnerExitInfo>;
}
interface OpenSessionResult {
  // Opaque URI describing how the runner reaches the host. The orchestrator
  // never dereferences this — it's the runner's problem to parse the scheme
  // and dispatch transport. See @ax/sandbox-subprocess's open-session.ts
  // for the contract.
  runnerEndpoint: string;
  handle: OpenSessionHandle;
}

// ---------------------------------------------------------------------------
// TASK-713 / TASK-783 — a session that could not open because a connector's
// sign-in is dead is not a generic failure: the person can fix it by
// reconnecting that connector, and the turn error says WHICH one.
//
// Two shapes count (see ./proxy-errors.ts for how they are read):
//   - the resolver threw an error NAMED `NeedsReconnectError` (the OAuth
//     refresh token was rejected, or there is none) — wherever it failed;
//   - the vault had no row (`credential-not-found`) for a ref the proxy says
//     belongs to a CONNECTOR. Since TASK-806 a connector whose row is absent is
//     skipped before the open (`partitionConnectorsBySignIn`), so this is the
//     race (the row went between the presence read and the open) or a presence
//     read that faulted and kept the connector.
//
// `credential-not-found` on any OTHER ref — the model-provider key — stays
// `proxy-open-failed`: telling that person to reconnect a connector would send
// them the wrong way. Before TASK-783 the proxy's error did not say which ref
// failed, so a bare `credential-not-found` could not be attributed and was
// left unmapped; the proxy now names the failing credential by OUR env key
// (`diagnosis.envName`), which the connector fold maps back to its connector.
// A vault blip or a decrypt failure keeps `proxy-open-failed`.
// ---------------------------------------------------------------------------

/** Turn-error reason: a connector's sign-in expired; reconnect it, then retry. */
const CONNECTOR_NEEDS_RECONNECT = 'connector-needs-reconnect';
/**
 * Turn-error reason (TASK-828): SEVERAL connectors' sign-ins are dead. Its own
 * code so the label can say "some … reconnect them" instead of "one … it".
 */
const CONNECTORS_NEED_RECONNECT = 'connectors-need-reconnect';

/**
 * Classify a failed `proxy:open-session`. `connectorFor(envName)` answers the
 * connector that owns a credential env key, or undefined for the agent's own
 * keys. `detail` is the turn error's untrusted detail line naming the
 * connectors (each label control-stripped and clamped by `connectorLabel`),
 * present only when the failure is attributed to at least one connector.
 *
 * TASK-828 — the proxy reports EVERY credential that failed, so each failure
 * is classified on its own and every connector with a dead sign-in is named
 * (deduped — one connector can own several slots), in the order the proxy
 * reported them. The turn is a reconnect if ANY failure is: that is the part
 * the person can fix now, and anything else left over surfaces on the retry.
 */
function classifyProxyOpenFailure(
  err: unknown,
  connectorFor: (envName: string) => { id: string; name?: unknown } | undefined,
): { reason: string; detail?: string } {
  let reconnect = false;
  const dead = new Map<string, { id: string; name?: unknown }>();
  for (const failure of credentialResolveFailures(err)) {
    const envName = failedCredentialEnvName(failure);
    const connector = envName !== undefined ? connectorFor(envName) : undefined;
    const isReconnect =
      isNeedsReconnect(failure) || (connector !== undefined && isCredentialNotFound(failure));
    if (!isReconnect) continue;
    reconnect = true;
    if (connector !== undefined && !dead.has(connector.id)) dead.set(connector.id, connector);
  }
  if (!reconnect) return { reason: 'proxy-open-failed' };
  const named = [...dead.values()];
  const detail = reconnectDetail(named);
  return {
    reason: named.length > 1 ? CONNECTORS_NEED_RECONNECT : CONNECTOR_NEEDS_RECONNECT,
    ...(detail !== undefined ? { detail } : {}),
  };
}

/** Owner tag for the agent's own credential slots — the model-provider key. */
const AGENT_SLOT_OWNER = '<agent.requiredCredentials>';

// ---------------------------------------------------------------------------
// Deferred — a Promise we can resolve/reject externally, with an idempotent
// `settled` guard. Using this (vs. wiring promise executors by hand) keeps
// the orchestrator flow readable.
// ---------------------------------------------------------------------------

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(err: unknown): void;
  readonly settled: boolean;
}

/**
 * TASK-1091 — the `reason` an outsider's turn may show. When the runner
 * reports a failure itself, `reason` is the runner's own text
 * (`${err.name}: ${err.message}`, up to 4096 chars): untrusted, and able to
 * name the owner's setup. Every host code has the shape below; anything else
 * becomes `runner-error`. The raw reason stays in the host log and on
 * chat:end (the audit record).
 *
 * Copied from @ax/routines' `HOST_REASON_RE` (packages/routines/src/fire.ts,
 * `terminatedRunText`), which explains why one such token can't spell a
 * sentence, URL, path or dotted host. Change both together; no cross-plugin
 * import.
 */
const HOST_REASON_RE = /^[a-z0-9][a-z0-9:-]{0,63}$/;
function outsiderReason(reason: string): string {
  return HOST_REASON_RE.test(reason) ? reason : 'runner-error';
}

function newDeferred<T>(): Deferred<T> {
  let resolveFn: (v: T) => void = () => undefined;
  let rejectFn: (e: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolveFn = res;
    rejectFn = rej;
  });
  let settled = false;
  return {
    promise,
    resolve(value) {
      if (settled) return;
      settled = true;
      resolveFn(value);
    },
    reject(err) {
      if (settled) return;
      settled = true;
      rejectFn(err);
    },
    get settled() {
      return settled;
    },
  };
}

// ---------------------------------------------------------------------------
// Orchestrator instance. One Map-keyed-by-sessionId for in-flight waiters:
// chat:end subscriber looks up the session and resolves its deferred with
// the runner-emitted outcome. Keyed by sessionId (not reqId) because the
// IPC server's per-request ctx is built from the token → session lookup and
// carries the SAME sessionId that the orchestrator minted — that's the
// stable join key across the host ⇄ runner boundary.
// ---------------------------------------------------------------------------

export const PLUGIN_NAME = '@ax/chat-orchestrator';
export const DEFAULT_CHAT_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * `agent:invoke` runs with NO HookBus timeout at all (TASK-498).
 *
 * WHAT WAS BROKEN. The hook was registered with no `timeoutMs`, so it used the
 * HookBus default of 120 s — while `chatTimeoutMs` allows a turn ten minutes.
 * `withTimeout` races the handler and does NOT cancel it, so every turn longer
 * than two minutes had its `bus.call('agent:invoke')` rejected WHILE THE TURN
 * WAS ALIVE AND STREAMING. channel-web only logged that rejection
 * (`chat_run_dispatch_failed`), so nobody noticed — and it is why that log line
 * could not be trusted as a failure signal, which is exactly what TASK-498
 * needed it to be.
 *
 * WHY NOT SIMPLY A BIGGER NUMBER, which is where this landed first. The first
 * fix was `chatTimeoutMs + 60 s`, on the reasoning that the bus must never fire
 * before the orchestrator's own bound. A reviewer showed that does not hold:
 * the `chatTimeoutMs` timer is armed only AFTER setup — `chat:start`
 * subscribers, `agents:resolve`, `proxy:open-session` and `sandbox:open-session`
 * (each registered with its own timeout: a fixed 300 s on sandbox-subprocess;
 * on sandbox-k8s the readiness budget plus overhead, which runs to minutes
 * when a session has dev services) — while the bus clock starts at handler
 * entry. A three-minute cold pod spawn therefore still put the bus deadline
 * two minutes AHEAD of the orchestrator's, and now that channel-web surfaces
 * the rejection it would have killed a healthy streaming turn's SSE and
 * persisted a failure that never happened. Any finite slack has that shape:
 * setup is a chain of separately-bounded phases, and no single number
 * measured from handler entry dominates their sum.
 *
 * SO THE ORCHESTRATOR OWNS TURN DURATION, ALONE — which it is built to do, and
 * this is not a backstop being removed so much as a second, wrong clock. Every
 * phase it waits on is bounded by that phase's OWN hook timeout, and every
 * early return fires `chat:turn-error` on the way out (see the `fireTurnError`
 * call sites below); the streaming phase is bounded by `chatTimeoutMs`, which
 * fires `chat:turn-error(chat-run-timeout)`. A turn cannot now be reported dead
 * by a clock that was not watching the thing it timed.
 *
 * The one phase that used to have no bound of its own was `chat:start`:
 * `HookBus.fire` put no clock on subscribers, so a subscriber that hung
 * forever hung the turn with nothing to end it. TASK-514 closed that — see
 * `CHAT_START_SUBSCRIBER_TIMEOUT_MS`.
 *
 * WHAT THIS DOES COST, because "pre-existing" would otherwise read as "nothing
 * changed": the OPERATOR loses a signal. That 120 s rejection did run the
 * caller's `.catch` and wrote `chat_run_dispatch_failed`. With no timeout the
 * call never settles, so the `.catch` never runs — and `agent:invoke` also
 * opts out of TASK-505's stall watch (`stallWarnMs: Infinity`, on the same
 * argument: no threshold separates a healthy long turn from a hung one). So a
 * wedged `agent:invoke` now emits nothing of its own, ever. The diagnosis
 * lives one frame in and is deliberately better there: the subscribers and
 * service calls it awaits keep the default stall watch, so a hang names the
 * plugin responsible instead of reporting the outermost frame — which was
 * only ever the frame an operator already knew was stuck.
 */
export const AGENT_INVOKE_TIMEOUT_MS = Number.POSITIVE_INFINITY;

/**
 * The bound on EACH `chat:start` subscriber (TASK-514), passed to
 * `HookBus.fire` as `subscriberTimeoutMs`.
 *
 * WHY. `fire` puts no clock on subscribers by default, and `chat:start` runs
 * before the turn has any other clock armed — `chatTimeoutMs` starts only once
 * the runner is streaming, and `agent:invoke` itself has none (see above). So
 * one `chat:start` subscriber that never settled left the turn pending forever:
 * no throw, no settle, no timeout, and the person watching got "Thinking…"
 * with nothing ever coming to end it.
 *
 * WHAT HAPPENS AT THE BOUND: the turn PROCEEDS without that subscriber. The
 * bus logs `hook_subscriber_timed_out` (hook + plugin + bound), discards
 * whatever the subscriber eventually returns — including a late veto — and
 * runs the rest. We proceed rather than fail the turn because no `chat:start`
 * subscriber today is load-bearing for the turn's correctness: `@ax/agent-
 * activity` records a status line. (`@ax/memory-strata` used to seed the
 * agent's memory tree here, idempotently; it was deleted in TASK-608.) Losing
 * that for one turn is a degraded turn; failing it would turn a slow
 * observer into a user-facing error. A subscriber that NEEDS to stop a turn
 * vetoes, and a veto that arrives inside the bound still works.
 *
 * WHY 60 s. Four times the 15 s stall watch, so a slow subscriber has already
 * named itself (`hook_subscriber_stalled`) with 45 s of runway before it is
 * cut off. It is a hang backstop, not a latency budget — and it is not
 * measured against a real cold start. It was sized while memory-strata's k8s
 * bootstrap (deleted in TASK-608) was a subscriber — a workspace listing, N
 * file reads and two writes, each separately bounded at 120 s with nothing
 * bounding their sum, so a large or cold tier could be cut
 * off while HEALTHY, not hung. No current subscriber does that much. The
 * `hook_subscriber_timed_out` line makes a cut-off countable — if it shows up
 * on healthy first turns, raise this, do not remove it.
 *
 * WHAT IT DOES NOT DO: force the subscriber to stop. At the bound the bus
 * aborts that subscriber's `signal` (TASK-552), and a subscriber that checks
 * it stops; one that ignores it keeps running in the background — JavaScript
 * cannot cancel a promise — so a subscriber that hangs on every turn and
 * ignores its signal leaks one pending task per turn. Its SIDE EFFECTS are
 * therefore possible after the bound unless it honours the signal — only its
 * say over this turn is guaranteed gone.
 */
export const CHAT_START_SUBSCRIBER_TIMEOUT_MS = 60_000;

/**
 * The bound on EACH subscriber of the `chat:end`, `chat:turn-error` and
 * `chat:permission-request` fires this orchestrator makes (TASK-551), passed
 * to `HookBus.fire` as `subscriberTimeoutMs`. Same mechanism as
 * `CHAT_START_SUBSCRIBER_TIMEOUT_MS`: a subscriber past it is skipped and
 * logged `hook_subscriber_timed_out`, and the rest still run.
 *
 * WHO WAITS, AND WHAT A HANG COST before this bound:
 *
 *  - `chat:end` — every fire here is a SYNTHESIZED outcome (a veto, a failed
 *    resolve/spawn/queue, a sandbox that exited early, a wedged runner past
 *    `chatTimeoutMs`), and `agent:invoke` awaits it before it returns. That
 *    call has no deadline of its own (`AGENT_INVOKE_TIMEOUT_MS`), so one hung
 *    subscriber pinned the turn open forever — on the timeout path, AFTER the
 *    turn had already been given its full ten minutes.
 *  - `chat:turn-error` — awaited on the same abnormal-end paths, just before
 *    `chat:end`, so a hang there hung the turn the same way. It is also
 *    awaited inside this plugin's `session:terminate` and `chat:end`
 *    subscribers, where a hang stalled the fire that delivered them.
 *  - `chat:permission-request` — the reactive egress-wall card is awaited
 *    inside this plugin's `event.http-egress` subscriber.
 *
 * Nothing that subscribes to them is load-bearing for the turn's outcome: the
 * subscribers write an SSE frame, persist a display event (@ax/conversations),
 * forget an activity line (@ax/agent-activity), or kick off DETACHED memory
 * extraction that returns to the bus immediately (@ax/memory). So we proceed past a hung one, as chat:start does, and
 * the turn ends with the outcome it already had. The cost of a skip is that
 * one subscriber's view of that event may be missing (e.g. no persisted error
 * row), which the timed-out line makes visible.
 *
 * WHY 30 s. Twice the 15 s stall watch, so a slow subscriber names itself
 * (`hook_subscriber_stalled`) with 15 s of runway. Each subscriber's healthy
 * work is one frame write or one row write, far inside it. Shorter than
 * chat:start's 60 s because nothing here does chat:start's cold-tier fan-out.
 *
 * NOT FIRED HERE: the HAPPY-PATH `chat:end` that @ax/ipc-core fires when the
 * runner POSTs `event.chat-end`. It is bounded there, at the same 30 s
 * (`RUNNER_CHAT_END_SUBSCRIBER_TIMEOUT_MS`, TASK-555), because a hung
 * subscriber registered AHEAD of ours kept our subscriber — the one that
 * resolves the turn's waiter — from ever running, so a turn the runner had
 * finished was reported as `chat-run-timeout` at `chatTimeoutMs`. That fire
 * RACES `agent:invoke` (our subscriber resolves the caller from inside it), so
 * under a bound a later-registered subscriber can run after `agent:invoke` has
 * returned; preset-k8s acceptance's chat:end-once witness now waits for the
 * turn to settle instead of reading on return (the TASK-514 trap).
 *
 * WHAT IS NOT BOUNDED, on purpose, because something else already bounds it:
 * @ax/skill-broker's request_capability card (inside a tool with a 30 s
 * service timeout) and @ax/channel-web's dispatch-failed turn-error
 * (fire-and-forget; nobody awaits it).
 *
 * Like chat:start's bound, it ends the subscriber's say over this fire and
 * aborts its `signal` (TASK-552); stopping its work is up to the subscriber.
 */
export const CHAT_EVENT_SUBSCRIBER_TIMEOUT_MS = 30_000;

/**
 * Slice 6 — bound on each subscriber of the two pre-turn events,
 * `chat:connectors-skipped` and (TASK-908) `chat:system-prompt-landed`. Both
 * are awaited before the sandbox spawns, so a hung subscriber delays the turn
 * by at most this per subscriber (subscribers run one after another). The one
 * subscriber of each today is @ax/routines, which only reads in-memory state:
 * it stashes the skipped connectors, and checks the landed list against its
 * in-flight fire record (vetoing a task check-in whose brief didn't land).
 */
export const CONNECTORS_SKIPPED_SUBSCRIBER_TIMEOUT_MS = 2_000;

/**
 * TASK-878 — bound on how long any caller here WAITS for
 * `proxy:close-session`. Today the proxy is in-process and the close is a few
 * Map deletes, so it settles in microseconds; the bound only matters if the
 * proxy ever goes remote or wedges. Without it the wait is bounded only by
 * the HookBus service timeout (120 s), and on the routing-retire path
 * (TASK-871) that is 120 s of a user's next message going nowhere.
 *
 * What the bound does NOT do: cancel the close. The call keeps running and
 * still revokes the session when it lands (a late failure is still logged).
 * `session:terminate` follows regardless (a services restart runs it
 * alongside the close instead, TASK-1225), and the exit watcher's close on
 * `handle.exited` is a second attempt — close is idempotent.
 */
export const PROXY_CLOSE_TIMEOUT_MS = 10_000;

/**
 * W1 — default for `augmentDeadlineMs`: the orchestrator's own bound on each
 * system-prompt contribution provider. Far below the 120 s bus default that
 * could otherwise block startup; memory's normal latency is well under it.
 * Measure memory's p99 before tightening it.
 */
export const AUGMENT_DEADLINE_MS = 15_000;

/**
 * Unlike `validSubscriberBound`, `Infinity` and `0` are refused: the whole
 * point of the augment deadline is that it is finite (spec §3.4).
 */
function validAugmentDeadline(value: number): number {
  if (Number.isFinite(value) && value > 0) return value;
  throw new PluginError({
    code: 'invalid-payload',
    plugin: PLUGIN_NAME,
    message: `augmentDeadlineMs must be a finite number greater than 0 (got ${value})`,
  });
}

/**
 * TASK-1150 — the idle reaper's hold bound must be finite: `Infinity` (or
 * NaN) would hold a session for as long as a stale binding lasts, the very
 * fail-open the bound closes. Refused at boot.
 */
function validReapHoldMax(value: number): number {
  if (Number.isFinite(value) && value >= 0) return value;
  throw new PluginError({
    code: 'invalid-payload',
    plugin: PLUGIN_NAME,
    message: `reapHoldMaxMs must be a finite number of 0 or more (got ${value})`,
  });
}

/**
 * §6.2 — the turn/idle caps and the sandbox lifetime must be finite and
 * positive: a cap of 0 would end every turn at once, and `Infinity` is no cap.
 * Refused at boot.
 */
function validPositiveInteger(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: `${name} must be a positive integer (got ${value})`,
    });
  }
  return value;
}

function validPositiveLimit(name: string, value: number): number {
  if (Number.isFinite(value) && value > 0) return value;
  throw new PluginError({
    code: 'invalid-payload',
    plugin: PLUGIN_NAME,
    message: `${name} must be a finite number greater than 0 (got ${value})`,
  });
}

/**
 * TASK-1150 — the soonest a held reap reads the conversation's row again. A
 * hold re-reads after an idle window; with a window of 0 (or a few ms, as
 * tests use) that would be a read loop for as long as the hold lasts. Only
 * the hold's re-read is floored: the idle window itself, and the last re-arm
 * that lands the reap on the hold's bound, are not.
 */
const REAP_HOLD_RECHECK_MIN_MS = 1_000;

/**
 * Fail at boot, not on every turn: an invalid bound would make each bounded
 * fire reject (HookBus.fire validates it), so catch it here.
 */
function validSubscriberBound(name: string, value: number): number {
  if (value === Number.POSITIVE_INFINITY || (Number.isFinite(value) && value >= 0)) {
    return value;
  }
  throw new PluginError({
    code: 'invalid-payload',
    plugin: PLUGIN_NAME,
    message: `${name} must be a non-negative finite number or Infinity (got ${value})`,
  });
}

// ---------------------------------------------------------------------------
// PR 2 (provider-agnostic runner, design doc §1) — runner id → binary path.
//
// The agent row / AgentConfig / IPC wire all carry a runner **id**. The only
// place that id becomes a filesystem path is here, on the way into
// `sandbox:open-session`, which already carried an absolute path before this
// change. An unknown id is a hard error, NEVER a fallback to some default
// runner: a fallback would quietly run the agent on a runner the operator did
// not select, which is exactly what the id-based boundary exists to prevent.
// ---------------------------------------------------------------------------
function resolveRunnerBinary(
  runnerBinaries: Readonly<Record<string, string>>,
  runnerId: string,
): string {
  const binary = runnerBinaries[runnerId];
  if (binary === undefined) {
    const configured = Object.keys(runnerBinaries);
    throw new PluginError({
      code: 'unknown-runner',
      plugin: PLUGIN_NAME,
      message:
        `agent selects runner '${runnerId}', which has no configured binary; ` +
        `configured runners: ${configured.length > 0 ? configured.join(', ') : '(none)'}`,
    });
  }
  return binary;
}

// ---------------------------------------------------------------------------
// JIT smart-defaults (Part II §P4, TASK-51) — the always-on broker host-tools.
//
// `search_catalog` (read-only catalog search) + `request_capability`
// (shape-validated, human-in-the-loop capability request) ship in
// `@ax/skill-broker` (TASK-34/35) and are wired into presets/k8s. To make
// just-in-time capability acquisition a real DEFAULT, we lock them into every
// MULTI-TENANT agent's effective `allowedTools` at session-open below.
//
// I2 (no cross-plugin imports): the orchestrator deps are only `@ax/core` +
// `@ax/sandbox-protocol`, so these are a LOCAL mirror of the broker's
// `SEARCH_CATALOG_DESCRIPTOR.name` / `REQUEST_CAPABILITY_DESCRIPTOR.name` and
// @ax/tool-skill-propose's `SKILL_PROPOSE_TOOL_NAME` (the sources of truth) —
// duplicated structurally with this comment, the same posture TASK-34 used to
// mirror the candidate shape. `install_authored_skill` (the broker's open-mode
// 3rd tool, gated behind allow_user_installed_skills) is intentionally EXCLUDED.
//
// TASK-76: `skill_propose` is added here so a NON-WILDCARD tenant agent can
// author skills too. The descriptor is registered host-side via tool:register;
// a wildcard agent already sees the whole catalog (incl. skill_propose), but a
// non-wildcard agent sees only its explicit list + these always-on tools — so
// without this it could never invoke skill_propose. The host `skills:propose`
// gate (re-validate + scan + classify) is the real boundary; tool visibility
// isn't a grant.
//
// TASK-95: `connector_propose` joins for the SAME reason — a non-wildcard tenant
// agent must be able to author CONNECTORS (the access the connectors-first-class
// split lifts out of skills). The host `connectors:install-authored` hook
// (persists a PENDING draft for the admins' queue, zero reach) is the real
// boundary; tool visibility isn't a grant. Mirror of the skill_propose addition.
// Mirrored in packages/channel-web/src/lib/agent-tool-areas.ts AUTOMATIC_TOOLS (hidden from the agent form's picker because the orchestrator adds them).
const ALWAYS_ON_BROKER_TOOLS = [
  'search_catalog',
  'request_capability',
  // Mirror of the broker's REQUEST_CONNECTOR_DESCRIPTOR.name. Also in
  // PROPOSAL_TOOLS, below.
  'request_connector',
  'skill_propose',
  'connector_propose',
] as const;

// TASK-1091 — the broker tools that act for the agent's people: a clean
// authored skill goes live with no human, a connector request lands in the
// admins' queue in the owner's name, and `request_connector` puts a question in
// front of the owner (its call is held on an unattended turn, so an outsider
// could otherwise file one on the owner's Today). An EXTERNAL turn (a person
// with no access to the agent is present) is offered none of them:
// withBrokerDefaults leaves them out of a listed scope and outsiderToolScope
// hides them from the rest. For the two proposals this is catalog hygiene: the
// host refuses them from such a turn anyway (the `skill.propose` IPC handler and
// the `connector_propose` executor). For `request_connector` hiding is what keeps
// it off the owner's Today: a call on an unattended turn is held before its
// executor runs, so the executor's own refusal only covers a call that skips the
// hold. A routine keeps them: the skill-reflection routine's whole job is
// proposing skills.
const PROPOSAL_TOOLS: readonly string[] = ['skill_propose', 'connector_propose', 'request_connector'];

// TASK-1122 — everything an outsider's turn is offered no use for: the
// proposal tools plus the writes that persist for the agent's people, a routine
// create/update/delete/fire and a published artifact or visual. Each of those
// writes is refused host-side from an outsider's turn (the `@ax/routines`
// pre-call/execute gate, the `artifact.publish` handler); hiding them here is
// catalog hygiene, never the gate. A routine run and an attended turn (including
// a member's channel turn) keep all of them. The routine names are a local
// mirror (I2: no import from @ax/routines-contract), like ROUTINE_RUN_TOOLS.
const OUTSIDER_REFUSED_TOOLS: readonly string[] = [
  ...PROPOSAL_TOOLS,
  'routine_create',
  'routine_update',
  'routine_delete',
  'routine_fire_now',
  'artifact_publish',
  'show_visual',
];

// TASK-908/983: a ROUTINE run of a non-wildcard agent also sees
// `routine_report` and `routine_read_update`.
// "Routine run" means `ctx.source === 'routine'` on `agent:invoke`. Only
// @ax/routines' fire.ts sets that there, host-side. A chat request has no way
// to set it. (@ax/decisions' replay also says 'routine', but it calls
// `tool:execute:<name>` directly and never reaches agent:invoke.) An external
// turn (TASK-1091) is unattended too, but it is not a routine run: these
// tools stay routine-only.
//
// - A task check-in's brief tells the agent to finish with one routine_report
//   call, so the tool has to be in the catalog the check-in sees.
// - Its app-update previews can be truncated, and a repeat job's run that an
//   app update started is given only that update's eventId (TASK-1050), so
//   routine_read_update must also be visible: either run reads its update in
//   full with it.
// - An agent made through the admin API can't be a wildcard
//   (`rejectsWildcardScope` in packages/agents/src/admin-routes.ts refuses an
//   empty-empty scope), so a team agent always carries an explicit list.
// - `allowedTools` filters host tools at `tool:list` (@ax/mcp-client
//   `filterByAgentScope`) and again in the runner (@ax/agent-runner-core's
//   run-runner). Without this, a team agent's check-ins could never report.
// - Visibility isn't a grant. routine_report's host gate (TASK-907: @ax/routines
//   `prepareReport`, checked again under locks by `routines:report`) refuses
//   anywhere but a task's own check-in, so a repeat routine's run that calls
//   it is refused. routine_read_update reads only the open run's own update
//   (a check-in's assigned update, or the app update that started a repeat
//   run), for the routine's current owner, and is refused anything else.
//
// A wildcard agent already sees the whole catalog, these tools included, so
// it's left alone, as for the broker tools. An ordinary chat gets nothing new.
// That's why this isn't in ALWAYS_ON_BROKER_TOOLS: there it would sit in every
// chat's catalog and always refuse. Same I2 posture as above: a local mirror of
// @ax/routines-contract's tool name, not an import.
// Mirrored in packages/channel-web/src/lib/agent-tool-areas.ts AUTOMATIC_TOOLS (hidden from the agent form's picker because the orchestrator adds them).
const ROUTINE_RUN_TOOLS = ['routine_report', 'routine_read_update'] as const;

/**
 * "default+locked" broker tools, computed at session-open (TASK-51).
 *
 * Returns the agent's `allowedTools` with the always-on broker tools unioned
 * in (append-only, order-stable, deduped) — UNLESS the agent's scope is the
 * empty-empty WILDCARD (`allowedTools` AND `mcpConfigIds` both empty), which
 * the tool-dispatcher scope filter (`@ax/mcp-client` `filterByAgentScope`)
 * already reads as "expose the entire catalog" (incl. the broker tools). For
 * a wildcard agent we return `allowedTools` UNCHANGED — injecting the names
 * would flip "see everything" into "see only the two broker tools", shrinking
 * the dev/single-tenant loop's reachable catalog (a regression).
 *
 * So: inject iff the scope is already non-wildcard. That is exactly the gap —
 * a multi-tenant agent that carries any explicit tool or MCP config currently
 * can't see the broker; a wildcard agent already can.
 *
 * "locked" falls out of this being a session-open UNION (not a stored value):
 * a tenant editing the agent row (e.g. PATCH /admin/agents removing a broker
 * tool) is overridden here at the next open. It does NOT imply a UI list entry
 * (TASK-46 — surfacing org-defaults as skill-list rows — was closed).
 *
 * `opts.routineRun` (TASK-908) is true only for a routine run: the call site
 * passes `ctx.source === 'routine'` (never "unattended": an external turn is
 * not a routine run). It also unions in ROUTINE_RUN_TOOLS, after the broker
 * tools, under the same wildcard rule. Anything but `true` adds nothing.
 *
 * `opts.external` (TASK-1091) is true only for an outsider's turn: the call
 * site passes `isOutsiderTurn(ctx)` (external, or a source this build doesn't
 * know). It leaves PROPOSAL_TOOLS out of the union. A proposal tool the agent
 * lists itself stays listed (removing it could empty the list into the
 * wildcard); outsiderToolScope hides it.
 */
export function withBrokerDefaults(
  allowedTools: readonly string[],
  mcpConfigIds: readonly string[],
  opts: { routineRun?: boolean; external?: boolean } = {},
): string[] {
  // Wildcard sentinel — leave it alone (see above). Mirrors the empty-empty
  // check in `@ax/mcp-client` `filterByAgentScope`.
  if (allowedTools.length === 0 && mcpConfigIds.length === 0) {
    return [...allowedTools];
  }
  const out = [...allowedTools];
  const present = new Set(allowedTools);
  const broker: readonly string[] =
    opts.external === true
      ? ALWAYS_ON_BROKER_TOOLS.filter((tool) => !PROPOSAL_TOOLS.includes(tool))
      : ALWAYS_ON_BROKER_TOOLS;
  const defaults: readonly string[] =
    opts.routineRun === true ? [...broker, ...ROUTINE_RUN_TOOLS] : broker;
  for (const tool of defaults) {
    if (!present.has(tool)) {
      out.push(tool);
      present.add(tool);
    }
  }
  return out;
}

// TASK-989 — @ax/agents' two host-executed identity tools. Local mirror of its
// tool names (I2), like ALWAYS_ON_BROKER_TOOLS. `update_identity` lets the
// agent rewrite its own identity or soul (never the people's Instructions);
// `complete_bootstrap` ends its first-run setup.
// Mirrored in packages/channel-web/src/lib/agent-tool-areas.ts AUTOMATIC_TOOLS (hidden from the agent form's picker because the orchestrator adds them).
const UPDATE_IDENTITY_TOOL = 'update_identity';
const COMPLETE_BOOTSTRAP_TOOL = 'complete_bootstrap';

/**
 * The tools the orchestrator adds to a session by itself when they apply,
 * whatever the agent's own tool list says: the broker tools and, on a routine
 * run, the routine-run tools (withBrokerDefaults), the identity tools
 * (identityToolScope) and the dev-services tools (service-tools.ts
 * serviceToolScope). Ticking one in the agent form changes nothing, so
 * @ax/channel-web's picker hides them (AUTOMATIC_TOOLS), and its
 * orchestrator-scoped-tools contract test checks the two lists match. A new
 * session-open rule that adds a tool lists it here. Not outsiderToolScope's:
 * those are pickable and only hidden on an outsider's turn.
 */
export const ORCHESTRATOR_SCOPED_TOOLS: readonly string[] = Object.freeze([
  ...ALWAYS_ON_BROKER_TOOLS,
  ...ROUTINE_RUN_TOOLS,
  UPDATE_IDENTITY_TOOL,
  COMPLETE_BOOTSTRAP_TOOL,
  RESTART_WITH_SERVICES,
  STOP_SERVICES,
]);

/**
 * Which identity tools a session is offered, computed at session-open
 * (TASK-989) and applied only when `agents:identity:get` exists.
 *
 * - `update_identity` is offered iff a person with access is present
 *   (`attended`, `isAttendedTurn(ctx)`) who may change who the agent is
 *   (`mayChangeIdentity`, TASK-1248: any member of a team agent, or one of a
 *   personal agent's owners). An unattended run — a routine, a task check-in,
 *   or an external turn (TASK-1091) — never rewrites the agent's identity,
 *   and nor does the turn of someone a personal agent is only shared with.
 * - `complete_bootstrap` is offered iff, on top of that, `bootstrapMode`:
 *   there is nothing to finish outside a first-run chat.
 *
 * An offered tool is appended (deduped, order-stable) to a NON-WILDCARD
 * `allowedTools` — the withBrokerDefaults rule, and for the same reason: the
 * host's `tool:list` (`filterByAgentScope`) and the runner both filter by that
 * list, so without this an allowlisted agent could never save itself or finish
 * its first-run setup. A wildcard agent (`agent.allowedTools` AND
 * `agent.mcpConfigIds` both empty) already sees the whole catalog and is left
 * alone.
 *
 * A tool NOT offered is appended to `disallowedTools` (catalog hygiene — the
 * runner drops those) only where it would otherwise be visible: a wildcard
 * agent, or one whose `allowedTools` names it. Never by shrinking
 * `allowedTools`, which could empty it into the wildcard. The executors refuse
 * an unattended call anyway; visibility isn't a grant either way.
 *
 * `disallowedTools` keeps its existing entries first and is returned unchanged
 * (possibly `undefined`) when nothing is hidden, so a frozen snapshot that
 * needed nothing is byte-identical to before.
 */
export function identityToolScope(
  agent: { allowedTools: readonly string[]; mcpConfigIds: readonly string[] },
  allowedTools: readonly string[],
  disallowedTools: readonly string[] | undefined,
  opts: { attended: boolean; bootstrapMode: boolean; mayChangeIdentity: boolean },
): { allowedTools: string[]; disallowedTools: string[] | undefined } {
  // Mirrors the empty-empty check in withBrokerDefaults / `filterByAgentScope`.
  const wildcard = agent.allowedTools.length === 0 && agent.mcpConfigIds.length === 0;
  const mayChange = opts.attended && opts.mayChangeIdentity;
  const offers: ReadonlyArray<readonly [string, boolean]> = [
    [UPDATE_IDENTITY_TOOL, mayChange],
    [COMPLETE_BOOTSTRAP_TOOL, mayChange && opts.bootstrapMode],
  ];
  const allowed = [...allowedTools];
  const listed = new Set(allowedTools);
  const denied = new Set(disallowedTools ?? []);
  const hidden: string[] = [];
  for (const [tool, offered] of offers) {
    if (offered) {
      if (!wildcard && !listed.has(tool)) {
        allowed.push(tool);
        listed.add(tool);
      }
    } else if ((wildcard || listed.has(tool)) && !denied.has(tool)) {
      hidden.push(tool);
      denied.add(tool);
    }
  }
  return {
    allowedTools: allowed,
    disallowedTools:
      hidden.length > 0
        ? [...(disallowedTools ?? []), ...hidden]
        : disallowedTools === undefined
          ? undefined
          : [...disallowedTools],
  };
}

/**
 * The `disallowedTools` an outsider's turn's session needs so it is offered
 * none of OUTSIDER_REFUSED_TOOLS (TASK-1091 proposal tools, TASK-1122 routine
 * writes and publishing), computed at session-open after identityToolScope.
 *
 * withBrokerDefaults already left the proposal tools out of a listed scope.
 * Every refused tool is hidden here where it would otherwise still show — a
 * wildcard agent (it sees the whole catalog), or one whose `allowedTools`
 * names one itself — the
 * identityToolScope rule: never by shrinking `allowedTools`. Only
 * `opts.external` hides anything; the call site passes
 * `isOutsiderTurn(ctx)`, so a routine keeps both.
 *
 * Existing entries stay first with no duplicates, and the input comes back
 * unchanged (possibly `undefined`) when nothing is hidden, so a frozen
 * snapshot that needed nothing is byte-identical to before.
 */
export function outsiderToolScope(
  agent: { allowedTools: readonly string[]; mcpConfigIds: readonly string[] },
  allowedTools: readonly string[],
  disallowedTools: readonly string[] | undefined,
  opts: { external: boolean },
): string[] | undefined {
  // Mirrors the empty-empty check in withBrokerDefaults / `filterByAgentScope`.
  const wildcard = agent.allowedTools.length === 0 && agent.mcpConfigIds.length === 0;
  const listed = new Set(allowedTools);
  const denied = new Set(disallowedTools ?? []);
  const hidden = opts.external
    ? OUTSIDER_REFUSED_TOOLS.filter((tool) => (wildcard || listed.has(tool)) && !denied.has(tool))
    : [];
  if (hidden.length > 0) return [...(disallowedTools ?? []), ...hidden];
  return disallowedTools === undefined ? undefined : [...disallowedTools];
}

/**
 * I10 — does this session need per-turn credential rotation?
 *
 * A session is armed for rotation iff ANY credential in its FINAL merged set
 * has a non-`api-key` kind (the kinds whose backing token expires — `oauth`,
 * `mcp-oauth`, …). `api-key` creds never refresh, so an all-`api-key` (or
 * empty) session stays put.
 *
 * IMPORTANT — this must run over the MERGED session credential set
 * (`unionedCreds` after `foldConnectorCaps`), NOT `agent.requiredCredentials`.
 * A connector-sourced `mcp-oauth` credential lands in the merged set via the
 * connector fold, never on the agent row — so gating on
 * `agent.requiredCredentials` would silently never arm rotation for a
 * connector-only OAuth session, and the proxy would substitute a stale access
 * token after ~1h (warm sessions persist under `keepAlive:true`). Connector
 * OAuth creds are refreshable too; the gate must consider the merged set.
 */
export function sessionNeedsCredentialRotation(
  creds: Record<string, { kind: string }>,
): boolean {
  return Object.values(creds).some((c) => c.kind !== 'api-key');
}

/**
 * TASK-1091 — a turn's mode: who is present (`source`) and who sees the
 * replies (`audience`), defaults filled in. A session is spawned for exactly
 * one mode, because the session record carries both and every runner call's
 * ctx is rebuilt from it.
 */
interface SpawnMode {
  source: AgentContextSource;
  audience: AgentContextAudience;
}

/** Absent `source` is `'user'`; `audienceOf` fails closed (unknown → `'shared'`). */
function spawnModeOf(ctx: AgentContext): SpawnMode {
  return { source: ctx.source ?? 'user', audience: audienceOf(ctx) };
}

export function createOrchestrator(
  bus: HookBus,
  config: ChatOrchestratorConfig,
): {
  runAgentInvoke(ctx: AgentContext, input: AgentInvokeInput): Promise<AgentOutcome>;
  onChatEnd(ctx: AgentContext, payload: { outcome: AgentOutcome }): Promise<void>;
  onTurnEnd(ctx: AgentContext, payload?: { reqId?: string; foldedReqIds?: unknown }): void;
  onSessionTerminate(ctx: AgentContext, payload: { sessionId?: string }): Promise<void>;
  applyCapabilityGrant(
    ctx: AgentContext,
    input: ApplyCapabilityGrantInput,
  ): Promise<ApplyCapabilityGrantOutput>;
  interruptTurn(
    ctx: AgentContext,
    input: AgentInterruptInput,
  ): Promise<AgentInterruptOutput>;
  applyAuthoredCapabilityGrant(
    ctx: AgentContext,
    input: ApplyAuthoredCapabilityGrantInput,
  ): Promise<ApplyAuthoredCapabilityGrantOutput>;
  onHttpEgress(ctx: AgentContext, payload: HttpEgressEventLike): Promise<void>;
  onSkillsProposed(ctx: AgentContext, event: SkillsProposedLike): Promise<void>;
  onSystemPromptAugmentChanged(ctx: AgentContext, payload: unknown): void;
  onAgentDeleted(ctx: AgentContext, payload: unknown): Promise<void>;
  onConnectorDeleted(ctx: AgentContext, payload: unknown): void;
  onTurnEndHold(ctx: AgentContext, payload: ChatTurnEndHoldPayload): ChatTurnEndHoldPayload | undefined;
  onTurnSegmentEnd(ctx: AgentContext, payload: unknown): void;
  onToolPreCall(ctx: AgentContext, call: ToolCall): Promise<Rejection | undefined>;
  onChatResume(ctx: AgentContext, payload: unknown): void;
  restartWithServices(ctx: AgentContext, call: ToolCall): Promise<ServiceToolResult>;
  stopServices(ctx: AgentContext, call: ToolCall): Promise<ServiceToolResult>;
} {
  // Waiters are tracked by ctx.reqId (server-minted, J9, unique per
  // agent:invoke). On the J6 routed path, two concurrent agent:invokes for the
  // same conversation share a sessionId — keying by sessionId would let
  // the second agent:invoke overwrite the first's waiter (causing the first
  // to time out and the second to resolve with the wrong outcome).
  //
  // Resolution paths:
  //   - chat:end fired by the orchestrator itself (error paths) carries
  //     the agent:invoke ctx → ctx.reqId matches directly.
  //   - chat:end fired by the IPC server (runner POSTs /event.chat-end)
  //     stamps a fresh per-request ctx.reqId, so the reqId lookup
  //     misses. We fall back via `reqIdsBySession`: when only one
  //     waiter exists for a given sessionId, resolve THAT waiter; when
  //     multiple exist (the routed-collision case), the reqId-keyed
  //     entry from the orchestrator self-fire wins. The fresh-spawn
  //     path always has exactly one waiter per sessionId.
  const waitersByReqId = new Map<string, Deferred<AgentOutcome>>();
  const reqIdsBySession = new Map<string, Set<string>>();
  // R19 — routed turns waiting on a session, told when session:terminate
  // reports it gone (onSessionTerminate). Each entry ends one routed turn's
  // wait; the routed path removes it in the `finally` that clears its timer.
  const routedSessionEndListeners = new Map<string, Set<() => void>>();
  function onRoutedSessionEnd(sessionId: string, listener: () => void): () => void {
    let set = routedSessionEndListeners.get(sessionId);
    if (set === undefined) {
      set = new Set();
      routedSessionEndListeners.set(sessionId, set);
    }
    set.add(listener);
    return () => {
      const current = routedSessionEndListeners.get(sessionId);
      if (current === undefined) return;
      current.delete(listener);
      if (current.size === 0) routedSessionEndListeners.delete(sessionId);
    };
  }
  // TASK-688 — Stop during a COLD SPAWN. `active_req_id` is bound at POST time,
  // so a Stop can arrive for a reqId whose user message is not in any inbox yet
  // (a fresh pod takes 10+ s to spawn; there is no session to interrupt).
  // Dropping that Stop would leave the turn running; queueing `interrupt`
  // straight into a warm inbox would put it AHEAD of the message it is meant to
  // stop, where an idle runner drops it. So `agent:interrupt` records the
  // request here and `runAgentInvoke` queues it BEHIND the message the moment
  // that lands.
  //   - pendingMessageReqIds: reqIds of an agent:invoke in flight whose user
  //     message has NOT yet been successfully queued with session:queue-work.
  //   - stopRequestedReqIds: those of them a Stop has been requested for.
  // Both are bounded by the runAgentInvoke wrapper's finally (a reqId never
  // outlives its invoke). In-memory + single-replica — same posture as
  // waitersByReqId above; a second host replica would not see a Stop handled by
  // another replica (the k8s chart refuses replicas > 1 for the same reason).
  const pendingMessageReqIds = new Set<string>();
  const stopRequestedReqIds = new Set<string>();
  // TASK-1127 — the conversation of every agent:invoke in flight: reqId →
  // ctx.conversationId, from the runAgentInvoke wrapper's first instruction
  // to its finally. A skill grant asks `invokeInFlightFor` before it ends the
  // conversation's session (retireOrMarkForSkillGrant). It must see a turn
  // that the session-level signals can't see yet: one still being assembled
  // or cold-spawning (no waiter before registerWaiter), and one routed into
  // the session but not yet bound to the conversation (no active_req_id
  // before its bind). Bounded by the wrapper's finally, like the two sets
  // above, and in-memory + single-replica like them.
  const invokeConversationByReqId = new Map<string, string>();
  function invokeInFlightFor(conversationId: string): boolean {
    for (const inFlight of invokeConversationByReqId.values()) {
      if (inFlight === conversationId) return true;
    }
    return false;
  }
  // TASK-1127 — reqIds of the agent:invokes that were in flight when a skill
  // grant landed for their conversation (retireOrMarkForSkillGrant flags each
  // one). The grant may have had no session to mark: it can't find a turn's
  // session until that session is up (warm) and the row names it, and a
  // failed row lookup marks only the sessions already warm (TASK-1150,
  // markWarmSessionsOf). So a flagged turn marks the session it runs on
  // itself (markIfSkillGrantFlagged): a cold spawn as soon as its session is
  // up, any turn as it ends. Only ever holds reqIds of the registry above,
  // and cleared by the same finally, so it is bounded the same way.
  const skillGrantDuringReqIds = new Set<string>();
  // Reactive egress wall (TASK-37) — dedup raised host-grant cards per
  // (sessionId, host) so repeated 403s to the same blocked host don't spam the
  // stream with duplicate cards. Cleared per session in onSessionTerminate (the
  // session's egress is gone, so any future block under a reused id is new).
  const wallCardsByHost = new Map<string, Set<string>>(); // sessionId → hosts already carded
  function registerWaiter(
    sessionId: string,
    reqId: string,
    deferred: Deferred<AgentOutcome>,
  ): void {
    waitersByReqId.set(reqId, deferred);
    let set = reqIdsBySession.get(sessionId);
    if (set === undefined) {
      set = new Set();
      reqIdsBySession.set(sessionId, set);
    }
    set.add(reqId);
  }
  /**
   * Slice 6 — true while a turn on this session has not settled (a waiter
   * registered for it is still pending). A routine turn never retires such a
   * session; it queues into it.
   */
  function sessionBusy(sessionId: string): boolean {
    const reqIds = reqIdsBySession.get(sessionId);
    if (reqIds === undefined) return false;
    for (const reqId of reqIds) {
      const deferred = waitersByReqId.get(reqId);
      if (deferred !== undefined && !deferred.settled) return true;
    }
    return false;
  }
  function unregisterWaiter(sessionId: string, reqId: string): void {
    waitersByReqId.delete(reqId);
    const set = reqIdsBySession.get(sessionId);
    if (set !== undefined) {
      set.delete(reqId);
      if (set.size === 0) reqIdsBySession.delete(sessionId);
    }
  }
  // Resolve the waiting deferred for a turn/chat completion. Prefer the
  // originating reqId; fall back to the session index (the IPC server stamps
  // a fresh ctx.reqId on runner-driven events, so the reqId lookup misses and
  // we resolve the oldest waiter for the session — FIFO matches emit order).
  //
  // Returns the ORIGINAL waiter reqId iff this call resolved a previously-
  // UNSETTLED waiter — i.e. this chat:end was the one that ended a turn the
  // caller/SSE was still waiting on (undefined otherwise). onChatEnd (F2b)
  // surfaces a turn-error keyed on this:
  //   - the original reqId lets it fire chat:turn-error with the PRECISE
  //     per-turn key even when the IPC server restamped ctx.reqId — so the SSE
  //     matches the exact turn, not the whole conversation (two concurrent
  //     invokes can share a sessionId — see the waiter-map comment above).
  //   - undefined (no live waiter) means a late chat:end — the chokepoint
  //     already settled the deferred + fired its own turn-error, or a reaped
  //     warm runner POSTed after a completed turn — so no (spurious) re-fire.
  function resolveWaiterFor(
    reqId: string | undefined,
    sessionId: string,
    outcome: AgentOutcome,
  ): string | undefined {
    let resolvedReqId = reqId;
    let deferred = reqId !== undefined ? waitersByReqId.get(reqId) : undefined;
    if (deferred === undefined) {
      const reqIds = reqIdsBySession.get(sessionId);
      if (reqIds !== undefined && reqIds.size > 0) {
        resolvedReqId = reqIds.values().next().value as string;
        deferred = waitersByReqId.get(resolvedReqId);
      }
    }
    if (deferred !== undefined && !deferred.settled) {
      deferred.resolve(outcome);
      return resolvedReqId;
    }
    return undefined;
  }

  // TASK-785 — a message sent while a reply is still running can be FOLDED
  // into that running turn by the model's CLI: the turn answers both and ends
  // under the running message's reqId, so the folded message never gets a
  // turn-end of its own and its waiter would sit out the whole chat timeout
  // (then fire a chat-run-timeout turn-error at a reply that already arrived).
  // The runner lists folded reqIds on the turn-ends of the turn that answered
  // them; resolve those waiters too.
  //
  // Exact reqIds only, and only waiters registered to THIS session: the list is
  // runner-written and untrusted, and a runner must not be able to end another
  // session's turn by naming its reqId. No session-FIFO fallback either — an id
  // nobody waits on (already settled, or never ours) resolves nothing.
  function resolveFoldedWaiters(sessionId: string, foldedReqIds: unknown): void {
    if (!Array.isArray(foldedReqIds)) return;
    const ours = reqIdsBySession.get(sessionId);
    if (ours === undefined) return;
    for (const folded of foldedReqIds) {
      if (typeof folded !== 'string' || !ours.has(folded)) continue;
      const deferred = waitersByReqId.get(folded);
      if (deferred !== undefined && !deferred.settled) {
        deferred.resolve({ kind: 'complete', messages: [] });
      }
    }
  }

  // Fault A — signal the channel SSE that a turn ended abnormally (the
  // runner died mid-turn or wedged past the chat timeout) so the client
  // flips out of the "Thinking…" spinner into an error+retry state. Without
  // this the SSE only ever gets a terminal frame on a NORMAL chat:turn-end;
  // a terminated turn fires chat:end (audit) but no turn-end, so the stream
  // hangs forever (the 25 s SSE keepalive keeps it open). The subscriber is
  // @ax/channel-web's per-connection SSE handler, which matches by reqId — so
  // `reqId` is the request the error ends. At every fire site that is the
  // originating agent:invoke reqId: the chokepoints / session:terminate /
  // early-spawn returns hold the original ctx.reqId, and the F2b onChatEnd
  // path passes the original reqId that resolveWaiterFor recovered (ctx.reqId
  // there is IPC-restamped). The exceptions are three services restart
  // sites, which also name a decision continuation (its own reqId, with no
  // agent:invoke). The swap's finally (TASK-1257) and a restart called off
  // after its segment ended (TASK-1263) name each folded one, and those ids
  // are runner-written (the held segment's `foldedReqIds`). The swap, once
  // the old runner is cut off (its terminate succeeded, or its kill was
  // sent), names each one queued there and not folded, from the host's own record (resumedBetween,
  // TASK-1263). Every subscriber takes `reqId` as the host's, so each site
  // names only a continuation the host itself resumed (chat:resume) in the
  // restarting request's conversation, for its agent (resumedContinuations,
  // claimResumedContinuations).
  // Observation-only broadcast; a no-op when no SSE is attached.
  async function fireTurnError(
    ctx: AgentContext,
    reqId: string,
    reason: string,
    detail?: string,
  ): Promise<void> {
    // Log so operators can confirm the host detected the abnormal end and
    // signalled the client — the previously-silent path is what made Fault A
    // hard to diagnose. (The `reason` is orchestrator vocabulary, e.g.
    // `sandbox-terminated`; the matching `pod_exited`/`pod_killed` lines come
    // from the sandbox provider's own exit watcher.)
    //
    // TASK-160 — `detail` is an OPTIONAL author-facing free-text line that rides
    // alongside the stable `reason` code (the client maps the code to a label
    // and renders `detail` as untrusted text underneath). It carries the
    // self-diagnosis of a dev-service-sidecar startup failure ("service 'kafka'
    // couldn't write /opt/kafka …"). Already bounded + sanitized upstream
    // (formatServiceDiagnosis); we forward it verbatim and the renderer treats
    // it as untrusted text. Omitted for ordinary errors so the wire stays lean.
    //
    // TASK-1091 — every `detail` is written for the agent's owner: which of
    // their connectors needs signing in again (TASK-783/828), which of their
    // dev services failed and where (TASK-160). On an outsider's turn
    // (`isOutsiderTurn`: someone without access to the agent is present) the
    // frame carries the `reason` code only, because it leaves the host:
    // @ax/conversations saves it into the thread as-is, and a channel relays
    // it to whoever is there. None of it is theirs to act on. The log line
    // keeps the detail, for whoever runs the host.
    //
    // The `reason` too: a runner-reported failure (onChatEnd) carries the
    // runner's own text as its reason, so an outsider's frame gets a host code
    // only (`outsiderReason`). The log keeps the raw reason.
    const outsider = isOutsiderTurn(ctx);
    const shown = outsider ? undefined : detail;
    const shownReason = outsider ? outsiderReason(reason) : reason;
    // TASK-1264 — a logger that throws must not skip the fire below: the
    // turn-error is the client's only word that the turn ended, so without it
    // the spinner runs on with no error, and the caller's chat:end never fires.
    try {
      ctx.logger.info('chat_turn_error', {
        reqId,
        // `reqId` is a reserved log field, so the line carries the logger's own
        // id; a turn-error for another request names that request here.
        ...(reqId !== ctx.reqId ? { turnReqId: reqId } : {}),
        reason,
        ...(shownReason !== reason ? { shownReason } : {}),
        ...(detail !== undefined ? { detail } : {}),
        ...(detail !== undefined && shown === undefined ? { detailWithheld: true } : {}),
      });
    } catch {
      // The log sink is down: there is nowhere left to report it.
    }
    await fireChatEvent('chat:turn-error', ctx, {
      reqId,
      reason: shownReason,
      ...(shown !== undefined ? { detail: shown } : {}),
    });
  }

  // Fault A (routed/warm path) — a sandbox that dies mid-turn re-broadcasts
  // session:terminate (the session store fires it after the teardown service
  // work; see session-postgres/session-inmemory). The fresh-spawn path
  // catches death promptly via handle.exited, but the routed path does NOT
  // watch exited (the handle isn't ours) — it would otherwise hang until the
  // 10-min chatTimeoutMs. So surface the error promptly for any in-flight
  // (unsettled) turn on this session.
  //
  // We do NOT resolve/reject a FRESH turn's deferred here: that path watches
  // handle.exited itself and produces the single chat:end (audit invariant).
  // A ROUTED turn is ended first (R19, routedSessionEndListeners): with turn
  // limits up to 120 min, waiting out the turn timer would hold its
  // agent:invoke (a routine check-in's included) for hours. Its own path then
  // fires the one turn-error and chat:end, so the loop below skips it.
  // Completed turns whose waiter is already settled (or unregistered) are
  // skipped — no spurious error.
  async function onSessionTerminate(
    ctx: AgentContext,
    payload: { sessionId?: string },
  ): Promise<void> {
    const sessionId = payload?.sessionId;
    if (typeof sessionId !== 'string' || sessionId.length === 0) return;
    // If this session was marked to restart at its next turn (a skill proposed
    // there, or a skill granted while a turn was in flight: TASK-1127), prune
    // it now — the session is gone, so the entry would never be consumed and
    // would leak indefinitely. BEFORE the waiter check below: a marked session
    // usually goes idle, with no waiter left (the idle reaper; a grant ending
    // it once its turn is over), and that early return would skip this. Both
    // session stores refuse a second `session:create` for an id, so the mark
    // of a live session is never pruned by an old session's teardown.
    respawnSessions.delete(sessionId);
    // Dev services on demand — a terminated sandbox gives back its cap slot,
    // busy or idle (before the waiter check's early return, like the mark).
    forgetSessionServices(sessionId);
    for (const endRoutedTurn of [...(routedSessionEndListeners.get(sessionId) ?? [])]) {
      endRoutedTurn();
    }
    const reqIds = reqIdsBySession.get(sessionId);
    if (reqIds === undefined) return;
    // Snapshot — fireTurnError must not be confused by concurrent mutation
    // of the live Set during the await.
    for (const reqId of [...reqIds]) {
      const deferred = waitersByReqId.get(reqId);
      if (deferred === undefined || deferred.settled) continue;
      await fireTurnError(ctx, reqId, 'sandbox-terminated');
    }
    // The session's egress is gone — drop its host-grant dedup set so a reused
    // sessionId starts fresh (TASK-37).
    wallCardsByHost.delete(sessionId);
    augmentGenBySession.delete(sessionId);
    spawnModeBySession.delete(sessionId);
    skippedConnectorRefsBySession.delete(sessionId);
    skippedConnectorsBySession.delete(sessionId);
    rotationFailedSessions.delete(sessionId);
    forgetSessionConnectors(sessionId);
  }

  // Reactive egress wall (TASK-37) — turn an allowlist-MISS 403 into the
  // in-chat "Allow access to <host>?" card (design §6B, decision #4). The
  // credential proxy attributes blocked egress to its session via a per-session
  // proxy token (TASK-52), so `event.http-egress` carries a real sessionId. We
  // resolve it to the in-flight reqId(s) via reqIdsBySession — the SAME map
  // Fault A uses — and fire the TASK-35 `chat:permission-request` hook with the
  // host-grant variant, stamped with reqId so the SSE matches the precise turn
  // (the host variant matches by payload.reqId, like chat:turn-error; the skill
  // variant matches by ctx.conversationId). Observation-only: a no-op when
  // nothing is attributed (empty sessionId) or no turn is in flight. Dedups per
  // (session, host) so a tight retry loop on the same blocked host raises ONE
  // card. This never affects the egress allow/deny decision — the proxy already
  // returned 403; this only surfaces the option to grant.
  async function onHttpEgress(ctx: AgentContext, payload: HttpEgressEventLike): Promise<void> {
    if (payload?.blockedReason !== 'allowlist') return;
    const sessionId = payload.sessionId;
    const host = payload.host;
    if (typeof sessionId !== 'string' || sessionId.length === 0) return; // unattributed
    if (typeof host !== 'string' || host.length === 0) return;
    const reqIds = reqIdsBySession.get(sessionId);
    if (reqIds === undefined || reqIds.size === 0) return; // no in-flight turn to surface on
    // Only raise a card if at least one in-flight (unsettled) waiter exists —
    // a settled-but-not-yet-unregistered reqId shouldn't surface a card on a
    // turn that's already done.
    const liveReqIds = [...reqIds].filter((reqId) => {
      const deferred = waitersByReqId.get(reqId);
      return deferred !== undefined && !deferred.settled;
    });
    if (liveReqIds.length === 0) return;
    let carded = wallCardsByHost.get(sessionId);
    if (carded === undefined) {
      carded = new Set();
      wallCardsByHost.set(sessionId, carded);
    }
    if (carded.has(host)) return; // already surfaced this host for this session
    carded.add(host);
    for (const reqId of liveReqIds) {
      ctx.logger.info('reactive_wall_card', { sessionId, host, reqId });
      // The bus isolates subscriber throws (HookBus.fire), so a misbehaving
      // SSE handler can't break the egress audit path.
      await fireChatEvent('chat:permission-request', ctx, {
        kind: 'host',
        host,
        sessionId,
        reqId,
      });
    }
  }

  // TASK-74 — skills:proposed subscriber. The host fires this after a successful
  // skills:propose write (the agent authored a skill THIS turn). A skill becomes
  // visible only at the NEXT spawn (the runner freezes the projection at spawn,
  // design §D6), so we MARK the proposing session dirty and let the next turn's
  // routing retire it + fresh-spawn (safe between turns; a mid-turn terminate
  // would hang the SSE — the Fault-A class bug). This REPLACES the old
  // trigger on committed draft-skill files (TASK-74 moved skill authoring to
  // the skills store).
  //
  // The proposing session is `ctx.sessionId` — the IPC server stamped the
  // runner's bearer-resolved session onto ctx before the skill.propose handler
  // ran, and skills:propose fires this notify on that same ctx. We mark on ANY
  // status: an `active` free-path skill must re-spawn to load; a `pending` skill
  // re-spawns after the approval grant, which ALSO restarts the session
  // (belt-and-suspenders — the approval grant ends an idle session or marks a
  // busy one, and marking here covers the case where the human approves on the
  // SAME turn boundary). A `quarantined` skill won't project, but a harmless
  // re-spawn is cheaper than special-casing.
  async function onSkillsProposed(
    ctx: AgentContext,
    _event: SkillsProposedLike,
  ): Promise<void> {
    const sid = ctx.sessionId;
    // TASK-411: the third arm used to be `sid !== 'ipc-server'`. It never
    // matched anything — 'ipc-server' was one IPC listener's placeholder
    // AGENT id, never a sessionId (@ax/ipc-server's pre-auth ctx carries the
    // listener's real owning sessionId), and @ax/ipc-http's sibling literal
    // 'ipc-http' was not covered either way. Dropped rather than "fixed":
    // guarding a session id against an agent-id literal is the same
    // one-transport census that let the real pooling bug through. An
    // owner-less session is refused upstream, at the handlers that need an
    // owner; a harmless re-spawn mark is not one of them.
    if (sid !== undefined && sid.length > 0) {
      respawnSessions.add(sid);
    }
    // TASK-100 — a proposed skill no longer fires a per-skill capability card
    // (a skill declares no caps), so there is no proposing-conversation to
    // remember; the re-spawn mark above is the whole effect.
  }

  const chatTimeoutMs = config.chatTimeoutMs ?? DEFAULT_CHAT_TIMEOUT_MS;
  const chatStartSubscriberTimeoutMs = validSubscriberBound(
    'chatStartSubscriberTimeoutMs',
    config.chatStartSubscriberTimeoutMs ?? CHAT_START_SUBSCRIBER_TIMEOUT_MS,
  );
  const chatEventSubscriberTimeoutMs = validSubscriberBound(
    'chatEventSubscriberTimeoutMs',
    config.chatEventSubscriberTimeoutMs ?? CHAT_EVENT_SUBSCRIBER_TIMEOUT_MS,
  );
  const proxyCloseTimeoutMs = validSubscriberBound(
    'proxyCloseTimeoutMs',
    config.proxyCloseTimeoutMs ?? PROXY_CLOSE_TIMEOUT_MS,
  );
  const connectorsSkippedSubscriberTimeoutMs = validSubscriberBound(
    'connectorsSkippedSubscriberTimeoutMs',
    config.connectorsSkippedSubscriberTimeoutMs ?? CONNECTORS_SKIPPED_SUBSCRIBER_TIMEOUT_MS,
  );
  const signInStatusTimeoutMs = validSubscriberBound(
    'signInStatusTimeoutMs',
    config.signInStatusTimeoutMs ?? SIGN_IN_STATUS_TIMEOUT_MS,
  );
  const augmentDeadlineMs = validAugmentDeadline(
    config.augmentDeadlineMs ?? AUGMENT_DEADLINE_MS,
  );
  // Unknown-class `system-prompt:augment:<other>:*` names already logged by
  // THIS orchestrator instance, so a misnamed provider warns once, not per spawn.
  const augmentUnknownClassLogged = new Set<string>();
  // Dev services on demand (§3.1, §3.4).
  // C3 — off unless asked for: a preset whose sandbox can't run a set must
  // not offer one by forgetting the flag.
  const onDemandServicesEnabled = config.onDemandServices?.enabled === true;
  if (onDemandServicesEnabled && config.keepAlive !== true) {
    throw new Error(
      'chat-orchestrator: onDemandServices.enabled requires keepAlive: true (a service restart swaps a warm sandbox inside one request)',
    );
  }
  const maxServiceSandboxesPerAgent = validPositiveInteger(
    'onDemandServices.maxPerAgent',
    config.onDemandServices?.maxPerAgent ?? DEFAULT_MAX_SERVICE_SANDBOXES_PER_AGENT,
  );

  // TASK-551 — every `chat:end` / `chat:turn-error` / `chat:permission-request`
  // (and, slice 6, `chat:connectors-skipped`; TASK-908,
  // `chat:system-prompt-landed`) this plugin fires goes through here, so each
  // subscriber is bounded by `chatEventSubscriberTimeoutMs` — except the two
  // pre-turn events, `chat:connectors-skipped` and `chat:system-prompt-landed`,
  // which share their own short bound (`connectorsSkippedSubscriberTimeoutMs`)
  // because they are awaited before the turn starts. See
  // CHAT_EVENT_SUBSCRIBER_TIMEOUT_MS for who waits on these. The runner-reported
  // `chat:end` is fired by @ax/ipc-core, not here, and bounded there (TASK-555).
  function fireChatEvent<P>(
    hook:
      | 'chat:end'
      | 'chat:turn-error'
      | 'chat:permission-request'
      | 'chat:connectors-skipped'
      | typeof SYSTEM_PROMPT_LANDED_HOOK,
    ctx: AgentContext,
    payload: P,
  ): Promise<FireResult<P>> {
    const subscriberTimeoutMs =
      hook === 'chat:connectors-skipped' || hook === SYSTEM_PROMPT_LANDED_HOOK
        ? connectorsSkippedSubscriberTimeoutMs
        : chatEventSubscriberTimeoutMs;
    return bus.fire(hook, ctx, payload, { subscriberTimeoutMs });
  }
  const oneShot = config.oneShot ?? true;
  const keepAlive = config.keepAlive ?? false;
  const idleWindowMs = config.idleWindowMs ?? 5 * 60 * 1000;
  const idleGraceMs = config.idleGraceMs ?? 10 * 1000;
  // §6.2 — the per-agent clocks. `chatTimeoutMs` and `idleWindowMs` are what
  // an agent without its own turn limit or idle time gets. The reap hold is
  // max(30 min, the turn limit), unless `reapHoldMaxMs` is set (a test
  // override, for every agent) (effectiveLimits).
  const limitCaps = {
    maxTurnMinutes: validPositiveLimit('maxTurnMinutes', config.maxTurnMinutes ?? DEFAULT_MAX_TURN_MINUTES),
    maxIdleMinutes: validPositiveLimit('maxIdleMinutes', config.maxIdleMinutes ?? DEFAULT_MAX_IDLE_MINUTES),
    defaults: { turnMs: chatTimeoutMs, idleMs: idleWindowMs },
    ...(config.reapHoldMaxMs !== undefined
      ? { reapHoldOverrideMs: validReapHoldMax(config.reapHoldMaxMs) }
      : {}),
  };
  const sandboxMaxLifetimeMs =
    config.sandboxMaxLifetimeMs === undefined
      ? undefined
      : validPositiveLimit('sandboxMaxLifetimeMs', config.sandboxMaxLifetimeMs);
  // Sessions that have already been cancelled — prevents a second
  // chat:turn-end (from a misbehaving runner) from queueing a duplicate
  // cancel entry.
  const cancelledSessions = new Set<string>();

  // Keepalive: warm sandboxes whose runner is left alive between turns. The
  // entry outlives the agent:invoke that opened it; reaped by the idle timer
  // (Task 5), the runner floor, the force-kill, or the pod ceiling.
  //
  // TASK-1150 — the idle timer holds off while a turn runs there that no
  // agent:invoke started. A decision continuation is one: @ax/decisions wakes
  // it with session:queue-work, so nothing clears the timer its held turn
  // armed. Before it reaps, the timer reads the conversation's row, and while
  // the row binds a request to this session (`activeSessionId` is this
  // session and `activeReqId` is set) it re-arms instead. No conversation, no
  // conversations:get, or a read that fails: it reaps, as before. The hold is
  // bounded: `reapHoldMs` (max(30 min, turn limit)) in total, counted from the first hold
  // since a turn last started or ended there, or since the row bound another
  // request. The host can't tell a running continuation from a stale binding,
  // so past the bound it reaps anyway.
  interface WarmEntry {
    handle: OpenSessionHandle;
    // §6.4(5) — when this sandbox was opened: Date.now() taken BEFORE
    // sandbox:open-session, so it can only overstate the sandbox's age. Wall
    // clock, like the lifetime ceiling it is checked against.
    openedAt: number;
    // §6.2 — the agent's idle window and reap hold (effectiveLimits), as of
    // the latest turn that spawned or was routed here.
    idleMs: number;
    reapHoldMs: number;
    // The agent this runner serves (`ctx.agentId` at spawn). `agents:deleted`
    // (TASK-718) finds a deleted agent's warm runners by it.
    agentId: string;
    // TASK-1150 — the conversation and user this session was opened for (the
    // spawning ctx's, fixed for the session's life). The reaper reads the row
    // with these, never with the ctx that armed it: that one is a turn end's,
    // or a deleter's (`connectors:deleted`, `agents:deleted`).
    conversationId: string | undefined;
    userId: string;
    // True when this runner has a credential-proxy session (closed on exit).
    // TASK-860 re-resolves its credentials before each routed turn.
    proxyOpened: boolean;
    idleTimer: ReturnType<typeof setTimeout> | null;
    graceTimer: ReturnType<typeof setTimeout> | null;
    // TASK-1150 — bumped by clearReapTimers. A reap whose row read was
    // overtaken (the counter moved meanwhile) is dropped: a turn that started,
    // a re-arm or an agent delete owns the session now.
    reapGen: number;
    // TASK-1150 — the armed idle timer reaps without reading the row
    // (armReapTimer's `force`).
    reapForced: boolean;
    // TASK-1150 — true while the reap reads the row. Both timers are null
    // then, but no routed turn runs: `connectors:deleted` closes the proxy
    // session at once, as for an armed timer. clearReapTimers clears it with
    // the read it drops.
    reapReading: boolean;
    // TASK-1150 — when the row first held this session's reap since a turn
    // last started or ended there (`performance.now()`), or null. The hold
    // ends `reapHoldMs` after it. Only a turn resets it (resetReapHold),
    // or the row binding another request than `heldReqId`: the reaper's own
    // re-arm keeps it.
    heldSince: number | null;
    // TASK-1150 — the request the row bound when `heldSince` was set. The row
    // binds a new one only when a turn starts (a channel's POST or a person's
    // approve, this orchestrator's routing), never on a runner's say-so, so a
    // hold that finds another one bound starts over: a continuation approved
    // after a stale binding started the clock gets the whole bound too.
    heldReqId: string | null;
  }
  const warmSessions = new Map<string, WarmEntry>();
  function clearReapTimers(sessionId: string): void {
    const entry = warmSessions.get(sessionId);
    if (entry === undefined) return;
    // Also drops a reap still reading the row (both timers are null then).
    entry.reapGen += 1;
    entry.reapReading = false;
    if (entry.idleTimer !== null) { clearTimeout(entry.idleTimer); entry.idleTimer = null; }
    if (entry.graceTimer !== null) { clearTimeout(entry.graceTimer); entry.graceTimer = null; }
  }

  // TASK-1150 — a turn started or ended on the session: a hold after this one
  // counts from its own start. Called by the routed path and onTurnEnd only.
  function resetReapHold(sessionId: string): void {
    const entry = warmSessions.get(sessionId);
    if (entry === undefined) return;
    entry.heldSince = null;
    entry.heldReqId = null;
  }

  // Arms the idle reap `delayMs` (default: the agent's idle window) from now.
  // When it fires it reads the row and holds off while a turn is bound there,
  // for the entry's `reapHoldMs` at most (reapUnlessTurnRunning), unless
  // `force` is set: then it reaps without asking (the deleted-connector reap
  // at a turn end, see onTurnEnd).
  function armReapTimer(
    ctx: AgentContext,
    delayMs?: number,
    opts: { force?: boolean } = {},
  ): void {
    const sessionId = ctx.sessionId;
    const entry = warmSessions.get(sessionId);
    // No warm handle (e.g. routed into a session this host process didn't
    // open — after a restart). Nothing to reap from here; the runner floor /
    // pod ceiling cover it.
    if (entry === undefined) return;
    const force = opts.force === true;
    // A forced reap already armed stays armed: one that reads the row must not
    // replace it. Otherwise another connectors:deleted landing before it fires
    // would let a continuation bound during that turn hold it. Only
    // clearReapTimers (a turn routed in, an agent delete) cancels it.
    if (!force && entry.idleTimer !== null && entry.reapForced) return;
    clearReapTimers(sessionId);
    entry.reapForced = force;
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = null;
      if (force) {
        reapNow(ctx, sessionId, entry);
        return;
      }
      const gen = entry.reapGen;
      // reapUnlessTurnRunning handles a failed read itself. Should anything
      // else in it throw (a log sink that throws), fail the same way: reap,
      // unless the session moved on meanwhile (the read's own checks). Never
      // an unhandled rejection, and never a `reapReading` left set.
      void reapUnlessTurnRunning(ctx, sessionId, entry).catch(() => {
        if (entry.reapGen !== gen || warmSessions.get(sessionId) !== entry) return;
        entry.reapReading = false;
        reapNow(ctx, sessionId, entry);
      });
    }, delayMs ?? entry.idleMs);
    entry.idleTimer.unref?.();
  }

  // The reap: a graceful cancel, then a kill after `idleGraceMs`. A session
  // holding a since-deleted connector loses its proxy session first (TASK-833,
  // TASK-877): from the reap on, nothing it runs may use the deleted key.
  // Usually it is closed already (the close is idempotent): by the delete when
  // no routed turn ran there, or by the turn end of the one that did
  // (TASK-1150).
  function reapNow(ctx: AgentContext, sessionId: string, entry: WarmEntry): void {
    if (connectorDeletedSessions.has(sessionId)) closeProxyForDeletedConnector(ctx, sessionId);
    // Graceful first: queue a cancel so a HEALTHY runner drains and emits
    // its single chat:end (@ax/memory's extraction trigger). Dedup so
    // a re-arm race can't double-queue.
    if (!cancelledSessions.has(sessionId)) {
      cancelledSessions.add(sessionId);
      void bus
        .call<SessionQueueWorkInput, SessionQueueWorkOutput>(
          'session:queue-work', ctx, { sessionId, entry: { type: 'cancel' } },
        )
        .catch((err) => {
          ctx.logger.warn('keepalive_reap_cancel_failed', { sessionId, err });
        });
    }
    // Force after grace: a WEDGED runner can't process the cancel.
    // handle.kill() (→ killPod → kubelet SIGKILL) doesn't trust the runner.
    entry.graceTimer = setTimeout(() => {
      entry.graceTimer = null;
      void entry.handle.kill().catch(() => undefined);
    }, idleGraceMs);
    entry.graceTimer.unref?.();
  }

  // TASK-1150 — the request the conversation's row binds to this session, or
  // null. That binding is the host's durable "a turn may be running"
  // (agent:interrupt and the skill grant read it the same way), and the only
  // sign of a decision continuation, which has no agent:invoke. Host-written
  // only: a channel binds it when it posts a turn or approves a continuation,
  // this orchestrator when it routes or spawns one, and @ax/conversations
  // clears it when that turn ends. Read with the entry's spawn-time
  // conversation and user, never the arming ctx's. Null with no conversation
  // on the entry or no conversations:get. Throws what the read throws.
  async function turnBoundTo(
    ctx: AgentContext,
    sessionId: string,
    entry: WarmEntry,
  ): Promise<string | null> {
    if (entry.conversationId === undefined || !bus.hasService('conversations:get')) return null;
    const conv = await bus.call<ConversationsGetInput, ConversationsGetOutput>(
      'conversations:get', ctx, { conversationId: entry.conversationId, userId: entry.userId },
    );
    const row = conv.conversation;
    const bound = row.activeReqId;
    return row.activeSessionId === sessionId && typeof bound === 'string' && bound.length > 0
      ? bound
      : null;
  }

  // TASK-1150 — the idle reap, unless a turn is bound to the session. Then it
  // re-arms a full window (a second at least, REAP_HOLD_RECHECK_MIN_MS), or
  // only what is left of the hold when that is shorter: the session is checked
  // again then, or reaped from the bound turn's own turn end. The hold lasts
  // `reapHoldMs` from the first one (`heldSince`), or from the first read
  // that found another request bound than that one did (`heldReqId`: a
  // continuation approved since); past it the session is reaped anyway
  // (`keepalive_reap_hold_expired`), because a binding nothing will clear
  // looks just like a running continuation. Both timers are null while the
  // read runs (`reapReading` says so), so whatever cleared them meanwhile (a
  // turn routed in, a re-arm, an agent delete) or an exit owns the session
  // now, and this reap is dropped. A read that throws is logged and the
  // session reaped, as before the check existed. Not meant to throw; its one
  // caller reaps if it does anyway (armReapTimer).
  async function reapUnlessTurnRunning(
    ctx: AgentContext,
    sessionId: string,
    entry: WarmEntry,
  ): Promise<void> {
    const gen = entry.reapGen;
    entry.reapReading = true;
    let boundReqId: string | null = null;
    try {
      boundReqId = await turnBoundTo(ctx, sessionId, entry);
    } catch (err) {
      ctx.logger.warn('keepalive_reap_check_failed', {
        sessionId,
        err: err instanceof Error ? err : new Error(String(err)),
      });
    }
    if (entry.reapGen !== gen || warmSessions.get(sessionId) !== entry) return;
    entry.reapReading = false;
    if (boundReqId !== null) {
      const now = performance.now();
      if (entry.heldSince === null || entry.heldReqId !== boundReqId) {
        entry.heldSince = now;
        entry.heldReqId = boundReqId;
      }
      const holdLeftMs = entry.heldSince + entry.reapHoldMs - now;
      if (holdLeftMs > 0) {
        ctx.logger.info('keepalive_reap_deferred', { sessionId });
        armReapTimer(ctx, Math.min(Math.max(entry.idleMs, REAP_HOLD_RECHECK_MIN_MS), holdLeftMs));
        return;
      }
      ctx.logger.warn('keepalive_reap_hold_expired', { sessionId });
    }
    reapNow(ctx, sessionId, entry);
  }

  // Phase 3 / I10 — sessions whose agent has at least one non-`api-key`
  // credential get `proxy:rotate-session` fired at turn END. api-key-only
  // sessions skip that one (their values never expire); every WARM session,
  // whatever its kinds, is also re-resolved when a message is routed into it
  // (TASK-860, `refreshWarmSessionCredentials`) so a replaced key is picked up.
  // Membership is added after a successful proxy:open-session and removed in
  // the runAgentInvoke finally that fires proxy:close-session.
  const sessionsNeedingRotation = new Set<string>();

  // TASK-783 — the fourth reason a warm session is retired at its next turn:
  // its between-turns `proxy:rotate-session` failed (see onTurnEnd). Same
  // lifetime + single-replica posture as `respawnSessions`. The rotate is
  // fire-and-forget at turn end, so a message sent before it settles still
  // routes to the old session; the one after that re-spawns.
  const rotationFailedSessions = new Set<string>();

  // I10 — fire `proxy:rotate-session` for a session that needs it (see
  // sessionsNeedingRotation), fire-and-forget. Called at turn end (onTurnEnd)
  // and every 30 minutes while a turn runs (startMidTurnRotation).
  function rotateSessionCredentials(ctx: AgentContext, sessionId: string): void {
    if (!sessionsNeedingRotation.has(sessionId)) return;
    void bus
      .call<{ sessionId: string }, { envMap: Record<string, string> }>(
        'proxy:rotate-session',
        ctx,
        { sessionId },
      )
      .catch((err: unknown) => {
        // TASK-783 — name/code only (a refresh failure's message can carry
        // the OAuth server's own text), plus OUR env key for the credential
        // that failed, when the proxy named one.
        const envName = failedCredentialEnvName(err);
        ctx.logger.warn('proxy_rotate_session_failed', {
          sessionId,
          ...errorLogFields(err),
          ...(envName !== undefined ? { envName } : {}),
        });
        // A warm session whose credentials could not be refreshed would run
        // its next turn on a dead token and fail at the provider with nothing
        // naming the cause. Retire it instead: the next turn re-spawns, and
        // the fresh proxy:open-session resolves every ref again — so a dead
        // connector sign-in surfaces as `connector-needs-reconnect` naming
        // that connector (or the turn simply runs, if this was a blip).
        rotationFailedSessions.add(sessionId);
      });
  }

  // §6.4(2) — OAuth tokens last about an hour, and a turn may now run two.
  // While a turn runs, its session's sign-ins rotate every 30 minutes through
  // the same hook as the turn-end rotation. Returns the stop function; both
  // turn paths call it in the `finally` that clears the turn timer, so every
  // way a turn ends (turn end, error, timeout, runner exit, Stop) clears it.
  function startMidTurnRotation(ctx: AgentContext, sessionId: string): () => void {
    const interval = setInterval(() => rotateSessionCredentials(ctx, sessionId), MID_TURN_ROTATION_MS);
    interval.unref?.();
    return () => clearInterval(interval);
  }

  // Sessions whose skills changed must re-spawn next turn (the runner reads
  // skills only at spawn, "frozen at spawn", design §D6). Two producers, both
  // MARK-ONLY: the skills:proposed subscriber, for a session that proposed a
  // skill this turn (see onSkillsProposed; TASK-74 replaced the old trigger on
  // committed draft-skill files), and a skill grant that lands while a turn
  // is in flight (retireOrMarkForSkillGrant, TASK-1127; a grant ends an idle
  // session at once instead, and a turn it flagged marks the session it runs
  // on itself: markIfSkillGrantFlagged). Consumed (terminate + fresh spawn) at
  // the next turn's routing decision. In-memory + single-replica — same
  // posture as the warm-session map.
  const respawnSessions = new Set<string>();

  // TASK-1127 — a turn a skill grant flagged (skillGrantDuringReqIds) marks
  // the session it runs on, because the grant may not have been able to.
  // Asked when a cold spawn's session comes up, before any turn can be routed
  // into it, and when any turn ends. A session already marked is left alone,
  // so a flagged turn never re-marks it (the grant's own mark logs on its own
  // path, so one grant can still log twice). Only a warm session: its handle.exited
  // cleanup prunes the mark when it goes, so a mark can't outlive it.
  function markIfSkillGrantFlagged(ctx: AgentContext, sessionId: string): void {
    if (!skillGrantDuringReqIds.has(ctx.reqId)) return;
    if (!warmSessions.has(sessionId) || respawnSessions.has(sessionId)) return;
    respawnSessions.add(sessionId);
    ctx.logger.info('skill_grant_restart_deferred', { sessionId });
  }

  // TASK-1150 — a skill grant whose row read failed (retireOrMarkForSkillGrant)
  // can't tell which session serves the conversation, or whether it's busy.
  // So it marks every warm session this host opened for that conversation AND
  // that user, by the ids the entry recorded at spawn: a mark restarts a
  // session only at its next routed turn, and never cuts the turn running
  // there. The user filter keeps the grant from marking anyone else's session,
  // even for a caller that skipped its ownership check (its own ACL'd read is
  // the one that failed). A session already marked is left alone, so it logs
  // once. True when such a session is marked, now or already.
  function markWarmSessionsOf(
    ctx: AgentContext,
    conversationId: string,
    userId: string,
  ): boolean {
    let found = false;
    for (const [sessionId, entry] of warmSessions) {
      if (entry.conversationId !== conversationId || entry.userId !== userId) continue;
      found = true;
      if (respawnSessions.has(sessionId)) continue;
      respawnSessions.add(sessionId);
      ctx.logger.info('skill_grant_restart_deferred', { sessionId });
    }
    return found;
  }

  // TASK-612 — the second reason a warm session is retired at its next turn:
  // its system prompt is older than something it carries. @ax/agents fires
  // `system-prompt:augment-changed { agentId }` (TASK-989) on every saved
  // identity, soul or Instructions write — the agent's own or a person's —
  // and on a completed first-run setup; any augment provider may announce its
  // own change the same way. That bumps the agent's generation. Every fresh
  // spawn records the generation it was built at, snapshotted BEFORE the
  // identity read and the augment call so a save that lands mid-build still
  // counts as newer. A session this process did not spawn has no record and
  // counts as stale once the agent has any change — conservative, worst case
  // one extra re-spawn. Counters, not timestamps, so there is no clock to
  // skew. In-memory + single-replica, same
  // posture as `respawnSessions` and the warm-session map. A second host
  // replica would not see a save handled by another replica, which is one of
  // the reasons the k8s chart refuses to render replicas > 1
  // (`ax-next.validateHostReplicas`, TASK-617). Lifting that guard means
  // routing this event (and the warm-session map) across replicas first.
  // `augmentGenByAgent` is pruned only when the agent is deleted
  // (`onAgentDeleted`): one small entry per live agent that ever had a change,
  // bounded by the agent population.
  const augmentGenByAgent = new Map<string, number>();
  const augmentGenBySession = new Map<string, number>();

  // TASK-1091 — the mode each session was spawned for. The IPC listeners
  // rebuild every runner call's ctx with `source` and `audience` from the
  // session record, written once at spawn, so a turn routed into a warm
  // session runs in the SESSION's mode, not its own: an external turn queued
  // into the owner's session would get the owner's identity tools and attended
  // approvals, and a private turn queued into a shared session would have its
  // words captured as shared. The routing decision therefore never lets a
  // session serve a turn of another mode (`turnModeChanged`). Recorded when the
  // open starts, not after it: the session is alive from `session:create`
  // inside `sandbox:open-session`, and a retire has already bound the
  // conversation to it, so a turn routed while it opens must see its mode.
  // Dropped wherever `augmentGenBySession` is. Same single-replica posture.
  const spawnModeBySession = new Map<string, SpawnMode>();

  /**
   * TASK-1091 — true when `sessionId` must not serve this turn: it was spawned
   * for another mode. A session with no record (this process didn't open it:
   * opened before a restart, or its record is already dropped) serves only a
   * default turn (`'user'`, `'private'`), which keeps today's routing; any
   * other turn fails closed.
   */
  function turnModeChanged(sessionId: string, ctx: AgentContext): boolean {
    const turn = spawnModeOf(ctx);
    const known = spawnModeBySession.get(sessionId);
    if (known === undefined) return !(turn.source === 'user' && turn.audience === 'private');
    return known.source !== turn.source || known.audience !== turn.audience;
  }

  // TASK-806 — the third reason a warm session is retired at its next turn: it
  // spawned with a connector SKIPPED because this caller had never signed in to
  // it, and they have signed in since. The skip is frozen at spawn (the runner
  // never reloads its MCP servers), so without this the person signs in, sends
  // the next message, and the agent still says the connector is off until the
  // warm session idles out. Holds the skipped connector refs per session; only
  // sessions that skipped something have an entry. Same lifetime + single-
  // replica posture as `augmentGenBySession`.
  const skippedConnectorRefsBySession = new Map<string, string[]>();
  // Slice 6 — what each session went without at spawn (ids, labels, reasons;
  // never refs), for a ROUTINE turn queued into a busy session: its tools were
  // fixed at spawn, so these are exactly what the queued run goes without.
  // Only sessions that skipped something have an entry; same lifetime as
  // skippedConnectorRefsBySession (dropped at every one of its deletes).
  const skippedConnectorsBySession = new Map<string, ConnectorsSkippedPayload['connectors']>();

  /** True when a ref skipped at spawn now answers present. Any fault → false. */
  async function skippedConnectorSignedIn(ctx: AgentContext, sessionId: string): Promise<boolean> {
    const refs = skippedConnectorRefsBySession.get(sessionId);
    if (refs === undefined || refs.length === 0 || !bus.hasService('credentials:has')) return false;
    const answers = await Promise.all(
      refs.map(async (ref) => {
        try {
          const r = await bus.call<{ ref: string; userId: string }, { present?: unknown }>(
            'credentials:has',
            ctx,
            { ref, userId: ctx.userId },
          );
          return r?.present === true;
        } catch (err) {
          ctx.logger.warn('connector_sign_in_check_failed', {
            name: err instanceof Error ? err.name : 'unknown',
          });
          return false;
        }
      }),
    );
    return answers.some((present) => present);
  }

  /**
   * TASK-860 — re-resolve a warm session's credentials before a message is
   * routed into it. The credential proxy resolves every ref once at open, and
   * I10's turn-end rotation covers only refreshable kinds — so a NEW api-key
   * entered on an existing connector (same connector shape, same ref; nothing
   * TASK-833 can see) was never picked up, and the session went on injecting
   * the OLD key until it idled out. `proxy:rotate-session` re-reads every ref
   * from the vault in place (placeholders unchanged, I11), so the turn about
   * to run injects whatever is stored now.
   *
   * Returns false when the re-resolve FAILED: the caller retires the session
   * (fails toward re-spawning — a session whose credentials cannot be re-read
   * must not keep injecting the ones it already holds), and the fresh spawn's
   * own proxy:open-session reports a dead credential by name (TASK-783).
   * True when it succeeded or does not apply (no proxy session for this warm
   * runner, or no rotate hook loaded).
   */
  async function refreshWarmSessionCredentials(
    ctx: AgentContext,
    sessionId: string,
  ): Promise<boolean> {
    if (warmSessions.get(sessionId)?.proxyOpened !== true) return true;
    if (!bus.hasService('proxy:rotate-session')) return true;
    try {
      await bus.call<{ sessionId: string }, { envMap: Record<string, string> }>(
        'proxy:rotate-session',
        ctx,
        { sessionId },
      );
      return true;
    } catch (err) {
      // Name/code + our env key only — a refresh failure's message can carry
      // an OAuth server's own text (TASK-783).
      const envName = failedCredentialEnvName(err);
      ctx.logger.warn('proxy_rotate_session_failed', {
        sessionId,
        phase: 'routing',
        ...errorLogFields(err),
        ...(envName !== undefined ? { envName } : {}),
      });
      return false;
    }
  }

  // TASK-811 — the fifth reason a warm session is retired at its next turn: a
  // connector was attached to (or detached / excluded from) its agent since it
  // spawned. The runner loads its MCP servers once, at spawn, so without this a
  // connector attached mid-chat only shows up in a NEW conversation, and a
  // detached one stays callable in this one until the session idles out.
  // Compared against the agent row `agents:resolve` returns on EVERY invoke, so
  // every write to the row's attachments / exclusions is seen without a change
  // event, and nothing here depends on which replica took the write.
  //
  // TASK-833 — the row cannot see a connector DELETED, its capabilities EDITED,
  // or the owner's legacy-owned set changing. So the session also records a
  // fingerprint of the connectors it actually FOLDED at spawn, and a routed
  // turn re-resolves the same set (the row's attachments / exclusions plus the
  // skill-referenced ids it folded) and compares — one `connectors:list-
  // effective` read per warm turn, asked only when nothing cheaper already
  // retires the session. A failed skill `connectors:resolve` yields fewer
  // connectors, so it reads as "changed" and costs one extra re-spawn.
  // TASK-1266 — a `connectors:list-effective` read that throws is "unknown",
  // not "changed": a session whose spawn listed connectors keeps them for that
  // one turn, unverified, and is retired if the next routed read throws too.
  // One whose spawn listed none compares as before (see `foldedConnectorsChanged`).
  // Only sessions this process spawned have an entry; one it did not spawn is
  // already retired as `host-session-lost` in keepalive mode. Same lifetime as
  // `augmentGenBySession`.
  interface SessionConnectorState {
    /** TASK-811 — the agent row's connector selection at spawn. */
    selectionKey: string;
    /** TASK-833 — `connectorSetFingerprint` of every connector resolved at spawn. */
    fingerprint: string;
    /** Skill-referenced connector ids the spawn resolved (re-resolved per turn). */
    skillConnectorIds: string[];
    /** Connector id → its tool namespaces, for matching `connectors:deleted`. */
    connectors: Map<string, Set<string>>;
    /** TASK-1266 — the spawn's `connectors:list-effective` listed at least one connector (false: none, or the read threw). */
    listedAtSpawn: boolean;
    /** TASK-1266 — the last routed read threw and the session was kept, unverified. */
    keptOverFailedRead: boolean;
  }
  const connectorStateBySession = new Map<string, SessionConnectorState>();

  // TASK-833 — sessions that folded a connector which has since been DELETED
  // (`connectors:deleted`). The delete purged the connector's stored key, but a
  // live credential-proxy session keeps the value it resolved at open and goes
  // on substituting it until the session closes. So a marked session loses its
  // proxy session (TASK-877: directly, not only when the runner exits) at the
  // delete when no routed turn runs there (see onConnectorDeleted), or as soon
  // as the routed turn running there ends. It is reaped (the runner cancelled
  // / killed) once it is idle: at once, after that routed turn, or
  // (TASK-1150) once a continuation the row binds ends or the reaper's hold
  // runs out. If a message beats the reaper it is retired at routing instead.
  // Same lifetime + single-replica posture as `rotationFailedSessions`; the
  // fingerprint compare above is the replica-independent backstop.
  const connectorDeletedSessions = new Set<string>();

  /** Order-insensitive key for the agent row's connector selection. */
  function connectorSelectionKey(agent: AgentRecord): string {
    const norm = (ids: string[] | undefined): string[] => [...new Set(ids ?? [])].sort();
    return JSON.stringify([norm(agent.connectorAttachments), norm(agent.connectorExclusions)]);
  }

  function recordSessionConnectors(
    sessionId: string,
    agent: AgentRecord,
    connectors: readonly ResolvedConnectorForOrch[],
    skillConnectorIds: Iterable<string>,
    listedAtSpawn: boolean,
  ): void {
    const byId = new Map<string, Set<string>>();
    for (const c of connectors) {
      const ns = byId.get(c.id) ?? new Set<string>();
      for (const e of c.toolNamespaces ?? []) {
        if (typeof e?.toolNamespace === 'string') ns.add(e.toolNamespace);
      }
      byId.set(c.id, ns);
    }
    connectorStateBySession.set(sessionId, {
      selectionKey: connectorSelectionKey(agent),
      fingerprint: connectorSetFingerprint(connectors),
      skillConnectorIds: [...new Set(skillConnectorIds)],
      connectors: byId,
      listedAtSpawn,
      keptOverFailedRead: false,
    });
  }

  function forgetSessionConnectors(sessionId: string): void {
    connectorStateBySession.delete(sessionId);
    connectorDeletedSessions.delete(sessionId);
  }

  function connectorSelectionChanged(sessionId: string, agent: AgentRecord): boolean {
    const atSpawn = connectorStateBySession.get(sessionId);
    return atSpawn !== undefined && atSpawn.selectionKey !== connectorSelectionKey(agent);
  }

  /**
   * TASK-833 — true when the agent's connectors no longer resolve to what this session folded.
   *
   * TASK-1266 — a `connectors:list-effective` read that throws comes back as
   * [], and that [] is "unknown", not "every connector is gone". When the
   * spawn listed connectors, the first such read keeps the session for this
   * one turn, on its spawn-time connectors, unverified, and marks it. A second
   * failed read in a row retires it (fails closed: the fresh spawn folds only
   * what its own read returns, so nothing listed while the read still fails).
   * A read that works clears the mark and compares as usual, so a change made
   * while the read was failing is caught then.
   *
   * When the spawn listed nothing (its read threw, or the agent had none), a
   * failed read resolves exactly what the spawn resolved: the skill-referenced
   * connectors, deduped against nothing. So it is compared as before. That
   * still checks everything the sandbox holds, and costs no cold start.
   *
   * Only a thrown list read is "unknown": a failed skill `connectors:resolve`
   * still yields fewer connectors and reads as changed (TASK-1234). Whatever
   * the read does, a kept turn still gets the other checks: `connectors:deleted`,
   * the agent row's selection (`connectorSelectionChanged`) and the TASK-860
   * credential re-resolve.
   */
  async function foldedConnectorsChanged(
    ctx: AgentContext,
    sessionId: string,
    agent: AgentRecord,
  ): Promise<boolean> {
    const atSpawn = connectorStateBySession.get(sessionId);
    if (atSpawn === undefined) return false;
    // A holder object, not a `let`, so the closure's write isn't narrowed away (TASK-1234).
    const read = { failed: false };
    const effective = await resolveEffectiveConnectors(
      bus,
      ctx,
      agent.connectorAttachments ?? [],
      agent.connectorExclusions ?? [],
      () => { read.failed = true; },
    );
    if (read.failed && atSpawn.listedAtSpawn) {
      // Unknown. No skill-referenced resolve: against a spawn that deduped the
      // listed ids, its result can't be compared. Marked before the log line.
      const retired = atSpawn.keptOverFailedRead;
      atSpawn.keptOverFailedRead = true;
      ctx.logger.warn('connectors_routing_read_failed', { sessionId, retired });
      return retired;
    }
    if (!read.failed) atSpawn.keptOverFailedRead = false;
    const skillReferenced = await resolveSkillReferencedConnectors(
      bus,
      ctx,
      atSpawn.skillConnectorIds,
      new Set(effective.map((c) => c.id)),
    );
    return connectorSetFingerprint([...effective, ...skillReferenced]) !== atSpawn.fingerprint;
  }

  // TASK-877 — revoke a connector-deleted session's credentials the moment it
  // is reaped, not when its runner finally exits. The reap is a graceful cancel
  // and then a kill after `idleGraceMs`; the exit watcher's proxy close waits on
  // `handle.exited`, so the deleted connector's key stayed injectable for the
  // whole window — and indefinitely if the kill never landed. Called by
  // `connectors:deleted` for every session not running a routed turn: its
  // reap armed, under way or reading the row. That includes a running
  // decision continuation (TASK-1150): the host can't tell one from a stale
  // binding, so it gets no grace with the deleted key and its calls fail
  // upstream from then on. A runner that wakes anyway reaches upstream
  // without credentials. A routed turn still running keeps the key until it
  // ends (TASK-833): `onTurnEnd` closes it then, directly, not only through
  // the reap that follows, which a turn routed in right after can clear
  // (TASK-1150). And as a session is reaped (`reapNow`). Idempotent in
  // credential-proxy, so the exit watcher's later close (and a routing
  // retire's) is a no-op. Fire-and-forget; never throws. True when a close
  // was sent.
  function closeProxyForDeletedConnector(ctx: AgentContext, sessionId: string): boolean {
    if (!bus.hasService('proxy:close-session')) return false;
    void closeProxySession({ ...ctx, sessionId }, sessionId, 'connector-deleted');
    return true;
  }

  // TASK-878 — every `proxy:close-session` this plugin makes goes through
  // here. Waits at most `proxyCloseTimeoutMs`, then logs
  // `proxy_close_session_timeout` and resolves so the caller proceeds — the
  // close itself is NOT cancelled (see PROXY_CLOSE_TIMEOUT_MS). Never throws:
  // a failure (before or after the bound) is logged as
  // `proxy_close_session_failed`, name/code only (errorLogFields).
  async function closeProxySession(
    ctx: AgentContext,
    sessionId: string,
    phase: 'retire' | 'connector-deleted' | 'open-failed' | 'runner-exit' | 'invoke-end',
  ): Promise<void> {
    let timedOut = false;
    const close = bus
      .call<ProxyCloseSessionInput, Record<string, never>>(
        'proxy:close-session', ctx, { sessionId },
      )
      .then(
        () => undefined,
        (err: unknown) => {
          ctx.logger.warn('proxy_close_session_failed', {
            sessionId,
            phase,
            ...(timedOut ? { afterTimeout: true } : {}),
            ...errorLogFields(err),
          });
        },
      );
    if (proxyCloseTimeoutMs === Number.POSITIVE_INFINITY) {
      await close;
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), proxyCloseTimeoutMs);
    });
    try {
      if ((await Promise.race([close, bound])) === 'timeout') {
        timedOut = true;
        ctx.logger.warn('proxy_close_session_timeout', {
          sessionId,
          phase,
          timeoutMs: proxyCloseTimeoutMs,
        });
      }
    } finally {
      clearTimeout(timer);
    }
  }

  // TASK-833 — `connectors:deleted` (fired by @ax/connectors after the row is
  // gone and its stored key purged). Marks every session that folded that
  // connector. A session not running a routed turn (its reap armed, under way
  // or reading the row) has its proxy session closed now (TASK-877), and an
  // armed one is reaped now too. A routed turn is not interrupted and keeps
  // the key: `onTurnEnd` closes its proxy session and reaps it as soon as the
  // turn ends (TASK-833).
  //
  // TASK-1150 — a running decision continuation has the reaper armed, like an
  // idle session. The reap reads the conversation's row first and holds off
  // while the row binds a request to the session, so the continuation isn't
  // cancelled or killed until it ends (or the hold runs out). But the host
  // can't tell it from a stale binding, so it gets no grace with the deleted
  // key: its proxy session (every credential it had) is closed at once, and
  // its calls fail upstream from then on.
  //
  // Connector ids are not unique across owners, so the event's tool namespaces
  // (derived from the row OWNER) must match what the session was handed. A
  // connector with no MCP servers has no namespaces to compare, so the id
  // alone decides — at worst an idle session re-spawns once.
  //
  // Never throws: the delete has already committed.
  function onConnectorDeleted(ctx: AgentContext, payload: unknown): void {
    const p = payload as { connectorId?: unknown; toolNamespaces?: unknown } | null | undefined;
    const connectorId = p?.connectorId;
    if (typeof connectorId !== 'string' || connectorId.length === 0) return;
    const deletedNs = new Set<string>();
    if (Array.isArray(p?.toolNamespaces)) {
      for (const e of p.toolNamespaces as Array<{ toolNamespace?: unknown } | null>) {
        if (typeof e?.toolNamespace === 'string') deletedNs.add(e.toolNamespace);
      }
    }
    let marked = 0;
    let closed = 0;
    let reaped = 0;
    for (const [sessionId, state] of connectorStateBySession) {
      const sessionNs = state.connectors.get(connectorId);
      if (sessionNs === undefined) continue;
      const sameConnector =
        deletedNs.size === 0 ||
        sessionNs.size === 0 ||
        [...deletedNs].some((ns) => sessionNs.has(ns));
      if (!sameConnector) continue;
      connectorDeletedSessions.add(sessionId);
      marked += 1;
      const entry = warmSessions.get(sessionId);
      // Not running a routed turn: the reaper is armed (a turn ended and none
      // has started since, or a decision continuation runs, TASK-1150), a reap
      // is under way (grace timer), or the reaper is reading the row (neither
      // timer set). A routed turn clears all three until it ends. Closed now
      // (TASK-877); the reap's own close (reapNow) is then a no-op. `closed`
      // counts these.
      if (
        entry !== undefined &&
        (entry.idleTimer !== null || entry.graceTimer !== null || entry.reapReading) &&
        closeProxyForDeletedConnector(ctx, sessionId)
      ) {
        closed += 1;
      }
      // An armed reaper: the reap runs now, through the row check, so a
      // continuation the row binds is not cancelled yet. `reaped` counts the
      // sessions sent to a reap; one may still hold. A reap already reading
      // the row decides for itself.
      if (entry !== undefined && entry.idleTimer !== null) {
        armReapTimer({ ...ctx, sessionId }, 0);
        reaped += 1;
      }
    }
    if (marked > 0) {
      ctx.logger.info('connector_deleted_sessions_retired', { connectorId, marked, closed, reaped });
    }
  }

  function isAugmentStale(sessionId: string, agentId: string): boolean {
    const agentGen = augmentGenByAgent.get(agentId) ?? 0;
    if (agentGen === 0) return false;
    const sessionGen = augmentGenBySession.get(sessionId);
    return sessionGen === undefined || sessionGen < agentGen;
  }

  function onSystemPromptAugmentChanged(_ctx: AgentContext, payload: unknown): void {
    const agentId = (payload as { agentId?: unknown } | null | undefined)?.agentId;
    if (typeof agentId !== 'string' || agentId.length === 0) return;
    augmentGenByAgent.set(agentId, (augmentGenByAgent.get(agentId) ?? 0) + 1);
  }

  // TASK-718 — `agents:deleted`: take the deleted agent's WARM sandboxes down
  // now, instead of letting them idle out. In keepalive mode a runner outlives
  // its turn by the idle window (5 minutes by default), keeping the agent's
  // durable-files mount and its credential-proxy session; after a delete there
  // is nobody left to serve, and the durable-files reclaim wants the mount free.
  //
  // Kill only. Everything else follows from the `handle.exited` watcher armed
  // at spawn — it drops the registry entry, closes the proxy session and clears
  // the per-session bookkeeping — so this must not repeat any of it. Revoking
  // the runner's IPC token / session rows is the session store's own
  // `agents:deleted` subscriber; this one does not wait on it.
  //
  // Never throws: the delete has already committed, and a failure here must not
  // hide the remaining kills.
  async function onAgentDeleted(ctx: AgentContext, payload: unknown): Promise<void> {
    const agentId = (payload as { agentId?: unknown } | null | undefined)?.agentId;
    if (typeof agentId !== 'string' || agentId.length === 0) return;
    // A deleted agent's generation counter can never be read again.
    augmentGenByAgent.delete(agentId);

    // Snapshot first: an exit that lands during the awaits below mutates the map.
    const doomed: Array<[string, WarmEntry]> = [];
    for (const [sessionId, entry] of warmSessions) {
      if (entry.agentId === agentId) doomed.push([sessionId, entry]);
    }
    if (doomed.length === 0) return;

    let killed = 0;
    await Promise.all(
      doomed.map(async ([sessionId, entry]) => {
        // The idle reaper must not race the kill: its graceful cancel and forced
        // second kill would only add noise to a teardown already under way.
        clearReapTimers(sessionId);
        try {
          await entry.handle.kill();
          killed += 1;
        } catch (err) {
          ctx.logger.warn('agent_deleted_kill_failed', {
            agentId,
            sessionId,
            err: err instanceof Error ? err : new Error(String(err)),
          });
          // The kill did not take. With the timers cleared nothing else would
          // ever retire this runner short of the runner floor / pod ceiling, so
          // hand it back to the idle reaper as the retry. On the host's
          // configured idle window (B4), not the entry's: that is the deleted
          // agent's own idle time, up to an hour.
          if (warmSessions.get(sessionId) === entry) {
            armReapTimer({ ...ctx, sessionId }, idleWindowMs);
          }
        }
      }),
    );
    if (killed > 0) ctx.logger.info('agent_deleted_warm_sessions_killed', { agentId, count: killed });
  }

  // -------------------------------------------------------------------------
  // Dev services on demand (spec §3). An agent turns a SERVICE SET (an
  // on-demand connector's services) on for its conversation with
  // `restart_with_services`, and the sandbox is swapped INSIDE the same
  // agent:invoke: to the caller it is one turn (decision 5).
  //
  //   1. The tool (restartWithServices) claims the request's one restart and a
  //      cap slot, records the set on the conversation, and answers "your turn
  //      ends here". From that ok until the segment ends, the sandbox runs no
  //      more tools (onToolPreCall refuses them at `tool:pre-call`, TASK-1384),
  //      and the runner finishes its segment.
  //   2. That segment's turn-ends are HELD (R27): @ax/ipc-core asks
  //      `chat:turn-end-hold` before it broadcasts `chat:turn-end`, this
  //      plugin answers held for exactly that sandbox and request
  //      (onTurnEndHold), and ipc-core fires `chat:turn-segment-end` instead.
  //      No caller (web stream, Slack, routines, conversations, activity)
  //      sees a turn end. onTurnSegmentEnd settles the segment's waiter.
  //   3. continueAfterServiceRestart (the agent:invoke wrapper) rebinds the
  //      conversation to a new session id FIRST, then closes the old sandbox.
  //      Until the new sandbox's note is queued, that id is "opening"
  //      (openingSessions): a turn routed to the conversation waits for it
  //      and then routes in behind the note (C1).
  //      This request's waiter is already settled and unregistered there.
  //      Any OTHER request still waiting on the old sandbox (routed in while
  //      this one ran) is detached first (R30, MovableWait), so the close
  //      fires neither its R19 listener nor a `sandbox-terminated` error.
  //      A decision continuation queued there that the runner didn't fold
  //      has no wait to move: once the old runner is cut off (its terminate
  //      succeeded, or its kill was sent), its caller gets a
  //      `sandbox-terminated` turn-error (TASK-1263).
  //   4. runAgentInvokeTurn runs again in restart mode: no chat:start, no
  //      saved user message, no routing; a fresh spawn that folds the set and
  //      queues a host-note (built only from host constants, set ids, service
  //      names and ports) under the same reqId, with what is left of the turn
  //      limit (the swap itself isn't counted, TASK-1245: the request's turn
  //      clock stops at step 3 and runs again when this sandbox's timer is
  //      armed). Its turn-end is the one `chat:turn-end` callers see. The
  //      detached requests follow (R30): one folded into the held segment
  //      settles with this request, and that turn-end names it in
  //      `foldedReqIds` (the hold's answer, TASK-1224), so its caller ends
  //      too (if the continuation fails, it ends with that failure: below);
  //      any other is re-attached to the new sandbox and its message queued
  //      behind the note.
  //
  // A restart that doesn't reach step 3 (a Stop, stop_services, a turn that
  // failed, or a segment end that wasn't held) is called off: its slot is
  // released and the conversation's set cleared. A restart whose new sandbox
  // fails to open ends the turn with that failure (TASK-160's diagnosis on
  // chat:turn-error) and clears the set too, so the next turn isn't stuck.
  // So does any other failure before the new sandbox is open and has its
  // note (the rebind or the old sandbox's close throws, the spawn ends early,
  // the note can't be queued): the restart is undone, and the set goes back
  // off, as it was before. Once the note is queued the restart has happened:
  // a failure after that (its runner fails, the turn runs out of time) keeps
  // the set, as for any sandbox carrying it, and the conversation's next
  // sandbox starts the services again (TASK-1265).
  // If the continuation fails (its sandbox fails to open, its runner fails,
  // or it throws), the requests folded into the held segment end with the
  // same failure. A waiting one ends through its own path; one with no
  // agent:invoke (a decision continuation the host resumed for this
  // conversation) gets the turn-error from the swap's finally (TASK-1257).
  // A restart called off after its segment ended (the turn failed while that
  // segment was ending, and step 2 held it) has requests folded into that
  // segment too, and no turn-end will name them: they end with the turn's
  // failure. A waiting one ends through its own path, and a continuation the
  // host resumed gets a turn-error as the restart is called off, once the set
  // is back off (TASK-1263). Like the swap, it claims those continuations
  // before any await (claimResumedContinuations).
  //
  // In-memory, like the warm-session map: the host is single-replica.
  // -------------------------------------------------------------------------
  const serviceRestarts = new ServiceRestartBook(new ServiceSandboxCounter());
  // TASK-1240, TASK-1267 — per conversation, the newest reason its service set
  // isn't in its sandbox: a sandbox carrying the set failed to open (R32) or
  // to fold its services (C2), and the set was turned off; or a spawn dropped
  // the set (no connector offers it any more, the agent is at its cap, or the
  // connectors couldn't be read twice in a row: turned off) or kept it (they
  // couldn't be read once). A spawn's own drop or keep is told to that same
  // sandbox; a failure, to the conversation's next one. Delivered with the
  // spawn's system prompt (runAgentInvokeTurn); the entry goes once a sandbox
  // that was told it, or that folds that same set, opens. A spawn's keep also
  // goes on any later write of the set, and its drop on a later write that
  // turns a set on (setConversationServiceSet). Capped (recordServiceSetFailure).
  const serviceSetFailureByConversation = new Map<string, ServiceSetFailure>();
  // TASK-1234 — conversations whose set was kept over a failed connector read,
  // so a second failed read in a row clears it (markServiceSetKept caps it).
  const serviceSetKeptByConversation = new Set<string>();
  // The sets each sandbox this host opened was offered (its kept connectors'
  // on-demand sets, at spawn), and the set it folded (null: none).
  const serviceSetsBySession = new Map<string, ServiceSet[]>();
  const foldedServiceSetBySession = new Map<string, string | null>();
  // Each request's turn clock (performance.now()). The turn limit counts the
  // request's time in every sandbox it runs in, not a services restart's swap
  // between them (§3.2, TASK-1245). The clock starts with the request's first
  // turn timer, stops over the swap (pauseTurnClock), and runs again when the
  // next timer is armed (turnTimeLeftMs). The time already used stays used,
  // so a restarted sandbox gets only what is left. Dropped when the invoke
  // ends (runAgentInvoke).
  interface TurnClock {
    /** When the clock started, moved later by each time it stood still. */
    startedAt: number;
    /** When it stopped; null while it runs. */
    pausedAt: number | null;
  }
  const turnClockByReqId = new Map<string, TurnClock>();
  // R30 — every routed turn waiting on a sandbox, by reqId, so a service
  // restart of ANOTHER request in that sandbox can carry it across instead of
  // ending it `sandbox-terminated`: detach it before the old sandbox closes,
  // then either attach it to the new one (its message re-queued behind the
  // note) or settle it with the restarting request (it was folded into the
  // held segment). Registered once its message is queued; dropped in the
  // routed path's finally. In-memory, like the waiter maps.
  interface MovableWait {
    message: AgentMessage;
    /** Off the old sandbox: its waiter, session watchers, rotation and turn timer stop, and its turn clock stands still. */
    detach(): void;
    /**
     * Onto the new sandbox: all of that starts again there, the timer with
     * what is left of the limit. False (and a no-op) when the wait settled
     * meanwhile. Since TASK-1245 nothing but the swap itself settles a
     * detached wait (its timer is off too), so that is only a defensive
     * guard, and no test pins it.
     */
    attach(sessionId: string): boolean;
    settle(): void;
    end(reason: string): void;
  }
  const movableWaits = new Map<string, MovableWait>();
  // C1 — the sandbox a restart is opening, by its new session id, from the
  // moment the conversation is rebound to it until its note (and the moved
  // messages) are in its inbox, or the restart fails. A turn routed to the
  // conversation meanwhile finds that id on the row; it must neither retire
  // it (it isn't warm on this host yet) nor spawn a second sandbox beside it
  // (it isn't alive yet). It waits for this promise, which always resolves,
  // then reads the row again (routeCandidateAfterOpening).
  const openingSessions = new Map<string, Promise<void>>();
  // TASK-1224 — the requests the runner folded into a held segment, by the
  // sandbox the restart continues in. They were named only on the held
  // segment's turn-ends, which no caller saw, and the continuation's runner
  // never saw them, so onTurnEndHold names them on the continuation's own
  // turn-ends (ipc-core appends them to the broadcast's `foldedReqIds`). Set
  // just before the swap opens the new sandbox; gone when the invoke ends.
  const continuationFoldsBySession = new Map<string, { reqId: string; foldedReqIds: string[] }>();
  // TASK-1257 — the decision continuations the host itself resumed, by
  // reqId, with the conversation and agent each one continues. @ax/decisions
  // fires `chat:resume` before it queues a `decision-resolved` entry, under a
  // ctx it builds from the decision row (its agent, owner and conversation)
  // carrying the continuation's own reqId (onChatResume), so no runner can add
  // to it. A services restart's swap claims a folded request with no
  // agent:invoke only if it is here, for the restarting request's
  // conversation and agent, and if the continuation fails its finally tells
  // only what it claimed: the folded ids are the runner's, and a
  // turn-error's callers end a request by its reqId alone, in any
  // conversation. An entry goes once a turn-end of its conversation names it
  // (forgetEndedContinuations): that request has ended; or once a swap claims
  // it, so two restarts whose runners both name it never both tell it.
  //
  // What this records is a resume that a caller follows and that every gate
  // let through (TASK-1263). A resume whose payload isn't `streamed` runs
  // dark: its reqId is a stand-in that no caller follows and no turn-end
  // names, so a turn-error for it would only leave an error in the thread.
  // And onChatResume runs after every gate (a late subscriber priority,
  // plugin.ts): a gate's refusal ends the fire before it gets here, so a
  // resume that never ran is not recorded. A gate skipped at its bound
  // doesn't stop the delivery, so that resume is. What an entry proves is
  // that the host built a ctx for this reqId, for this conversation and
  // agent, and that no gate stopped its delivery.
  //
  // At most 256, the oldest dropped first. An entry matters only from its
  // resume until its continuation's turn ends, each one is a person's answer
  // to a decision (or the sweep delivering one), and the host is
  // single-replica: 256 is far more than are ever live at once. An entry
  // whose turn never ends here (a delivery whose queue failed after this
  // recorded it) waits to be pushed out. Pushing out a live one costs only
  // this frame: its caller waits, as it did before TASK-1257.
  //
  // Each entry also carries `seq`, the order it was recorded in (a repeat
  // resume gets the next one), so a swap can find the continuations resumed
  // while the restarting request ran and before its swap began, which the
  // runner didn't fold (resumedBetween, TASK-1263).
  const RESUMED_CONTINUATIONS_MAX = 256;
  const resumedContinuations = new Map<string, { conversationId: string; agentId: string; seq: number }>();
  let resumeSeq = 0;
  // The last `seq` recorded when each agent:invoke started (runAgentInvoke),
  // by reqId: where the resumes its swap tells once the old runner is cut
  // off begin. Dropped when the invoke ends.
  const resumeSeqAtInvokeStart = new Map<string, number>();
  // `chat:resume`: observation only (usage-limits is the gate), so it never vetoes.
  function onChatResume(ctx: AgentContext, payload: unknown): void {
    // Only a streamed resume (above). A producer that doesn't say is taken as dark.
    if (typeof payload !== 'object' || payload === null) return;
    if ((payload as { streamed?: unknown }).streamed !== true) return;
    const { reqId, conversationId, agentId } = ctx;
    if (typeof reqId !== 'string' || reqId.length === 0) return;
    if (typeof conversationId !== 'string' || conversationId.length === 0) return;
    resumedContinuations.delete(reqId);
    resumedContinuations.set(reqId, { conversationId, agentId, seq: ++resumeSeq });
    while (resumedContinuations.size > RESUMED_CONTINUATIONS_MAX) {
      const oldest = resumedContinuations.keys().next();
      if (oldest.done === true) break;
      resumedContinuations.delete(oldest.value);
    }
  }
  // A chat:turn-end ends its own request and every one it names as folded.
  // Both lists are the runner's, so only an entry of the turn's own
  // conversation (host-stamped on its ctx) goes.
  function forgetEndedContinuations(ctx: AgentContext, payload?: { reqId?: string; foldedReqIds?: unknown }): void {
    if (resumedContinuations.size === 0 || ctx.conversationId === undefined) return;
    const folded = payload?.foldedReqIds;
    const ended = [payload?.reqId, ...(Array.isArray(folded) ? folded : [])].filter(
      (id): id is string => typeof id === 'string',
    );
    for (const reqId of ended) {
      if (resumedContinuations.get(reqId)?.conversationId === ctx.conversationId) {
        resumedContinuations.delete(reqId);
      }
    }
  }
  // The decision continuations a services restart tells itself, of the
  // requests its runner named. The ids are the runner's, so one is kept only
  // if the host itself resumed it as a continuation of this conversation, for
  // this agent (above): a made-up id, or another conversation's or agent's,
  // gets nothing. One an agent:invoke of this host runs for is never kept:
  // that invoke ends through its own path, which tells its caller. Each one
  // kept is claimed: taken out of resumedContinuations, so it is this
  // restart's to tell, and another restart whose runner names it too gets
  // nothing. The swap claims the requests folded into its held segment
  // (TASK-1257), and so does a restart called off after that segment ended
  // (TASK-1263). Once the swap has cut the old runner off (its terminate
  // succeeded, or its kill was sent), it also claims the continuations queued there that the
  // runner didn't fold (resumedBetween, TASK-1263): those ids are the host's
  // own, and the same rule keeps only this conversation's and agent's.
  function claimResumedContinuations(
    reqIds: Iterable<string>,
    conversationId: string | undefined,
    agentId: string,
  ): string[] {
    const claimed: string[] = [];
    for (const reqId of reqIds) {
      if (invokeConversationByReqId.has(reqId)) continue;
      const resumed = resumedContinuations.get(reqId);
      if (resumed === undefined || resumed.conversationId !== conversationId || resumed.agentId !== agentId) {
        continue;
      }
      resumedContinuations.delete(reqId);
      claimed.push(reqId);
    }
    return claimed;
  }
  // The continuations recorded after `after` and up to `upTo` (their `seq`),
  // in any conversation, for any agent: the caller's claim keeps only its
  // own. Folded ones need no filter here: the swap claimed its folded
  // continuations when it took the restart, so none of them is left to
  // find, and a repeat resume after the take is recorded past `upTo`.
  function resumedBetween(after: number, upTo: number): string[] {
    const ids: string[] = [];
    for (const [reqId, { seq }] of resumedContinuations) {
      if (seq > after && seq <= upTo) ids.push(reqId);
    }
    return ids;
  }

  // TASK-1245 — stop a request's turn clock: what comes next (a services
  // restart's swap) isn't counted. A no-op with no clock, or one already
  // stopped.
  function pauseTurnClock(reqId: string): void {
    const clock = turnClockByReqId.get(reqId);
    if (clock === undefined || clock.pausedAt !== null) return;
    clock.pausedAt = performance.now();
  }

  // What is left of a request's turn limit, for the timer about to be armed.
  // The first call starts the clock and returns the whole limit. A stopped
  // clock starts again first, leaving out the time it stood still. Arming a
  // timer is the only thing that starts a stopped clock, so no timer is ever
  // armed on one.
  function turnTimeLeftMs(reqId: string, turnMs: number): number {
    const now = performance.now();
    const clock = turnClockByReqId.get(reqId);
    if (clock === undefined) {
      turnClockByReqId.set(reqId, { startedAt: now, pausedAt: null });
      return turnMs;
    }
    if (clock.pausedAt !== null) {
      clock.startedAt += now - clock.pausedAt;
      clock.pausedAt = null;
    }
    return Math.max(1, turnMs - (now - clock.startedAt));
  }

  /** A sandbox is gone: its cap slot and its service bookkeeping go with it. Idempotent. */
  function forgetSessionServices(sessionId: string): void {
    serviceRestarts.releaseSession(sessionId);
    serviceSetsBySession.delete(sessionId);
    foldedServiceSetBySession.delete(sessionId);
  }

  /**
   * Write the conversation's set (owner-scoped: `userId` is the owner's, as for
   * conversations:get). Never throws: a failed write is logged and returns
   * false, and a log line that throws too is dropped (TASK-1262). Callers run
   * cleanup after it (a restart's openingDone, a claim's unclaim, chat:end),
   * and Stop calls it with `void`, where a rejection would be unhandled.
   */
  async function setConversationServiceSet(
    ctx: AgentContext,
    conversationId: string,
    userId: string,
    serviceSet: string | null,
    reason: string,
  ): Promise<boolean> {
    if (!bus.hasService('conversations:set-service-set')) return false;
    try {
      await bus.call<ConversationsSetServiceSetInput, { ok: true }>(
        'conversations:set-service-set', ctx, { conversationId, userId, serviceSet },
      );
      // TASK-1267 — a drop or keep notice no sandbox heard yet described the
      // set before this write. A kept one ("still on") is false after any
      // write; a turned-off one only once a set is turned on again (a null
      // write to a set that's already off changes nothing). The drop block
      // records its own notice after its write. A failed open or fold stays
      // true.
      const pendingCause = serviceSetFailureByConversation.get(conversationId)?.cause;
      if (isServiceSetDropReason(pendingCause) && (pendingCause === 'connectors-read-failed' || serviceSet !== null)) {
        serviceSetFailureByConversation.delete(conversationId);
      }
      return true;
    } catch (err) {
      try {
        ctx.logger.warn('conversation_service_set_write_failed', { reason, ...errorLogFields(err) });
      } catch {
        // The log sink is down too: there is nowhere left to report it, and
        // the failed write is in the return value.
      }
      return false;
    }
  }

  /**
   * TASK-1226 — a late bind that must never take the row back from a newer
   * request: one compare-and-set per value in `expected` (null: no session
   * bound), in order and each once, until one writes. Anything else on the
   * row is a newer binding, which stays, logged at info. Any other failure
   * ends the tries and is logged at warn under `failLog`, as the
   * unconditional binds did. Never throws: a bind is best-effort for the
   * turn. Says which of the three happened, so a later bind can tell a row
   * this one left to a newer request from a call that failed (the swap's N2
   * reads R19's).
   */
  async function compareAndBind(
    ctx: AgentContext,
    input: { conversationId: string; sessionId: string; reqId: string; runnerType?: string },
    opts: {
      /** What the row may name for this bind to write over, in the order tried. */
      expected: readonly [string | null, ...Array<string | null>];
      site: 'restart-rebind' | 'restart-moved' | 'fresh';
      failLog: string;
      failFields?: Record<string, unknown>;
    },
  ): Promise<CompareAndBindOutcome> {
    for (const expectedSessionId of new Set(opts.expected)) {
      try {
        await bus.call<ConversationsBindSessionInput, ConversationsBindSessionOutput>(
          'conversations:bind-session', ctx, { ...input, expectedSessionId },
        );
        return 'bound';
      } catch (err) {
        if (err instanceof PluginError && err.code === 'conflict') continue;
        ctx.logger.warn(opts.failLog, { ...opts.failFields, ...errorLogFields(err) });
        return 'failed';
      }
    }
    ctx.logger.info('conversation_bind_kept_newer', { site: opts.site, sessionId: input.sessionId });
    return 'kept-newer';
  }

  /**
   * The agent:invoke a tool call in this sandbox belongs to: the oldest
   * unsettled waiter on it (the runner serves its inbox in order; the same
   * FIFO rule as resolveWaiterFor). A decision continuation has none.
   */
  function invokeRunningIn(sessionId: string): string | undefined {
    for (const reqId of reqIdsBySession.get(sessionId) ?? []) {
      const deferred = waitersByReqId.get(reqId);
      if (deferred !== undefined && !deferred.settled) return reqId;
    }
    return undefined;
  }

  // `tool:execute:restart_with_services`. The ctx is the runner's IPC ctx:
  // session, agent, person and conversation all come from the session record
  // the runner's token resolves to, never from the tool input.
  async function restartWithServices(ctx: AgentContext, call: ToolCall): Promise<ServiceToolResult> {
    const requested = parseRestartInput(call?.input);
    if (requested === null) return { ok: false, message: RESTART_REFUSALS.invalidInput };
    if (!onDemandServicesEnabled) return { ok: false, message: RESTART_REFUSALS.disabled };
    const conversationId = ctx.conversationId;
    if (
      conversationId === undefined ||
      !bus.hasService('conversations:get') ||
      !bus.hasService('conversations:set-service-set')
    ) {
      return { ok: false, message: RESTART_REFUSALS.noConversation };
    }
    const offered = serviceSetsBySession.get(ctx.sessionId) ?? [];
    const chosen = selectServiceSet(offered, requested);
    if (chosen === null) return { ok: false, message: unknownSetRefusal(offered.map((s) => s.set)) };
    const reqId = invokeRunningIn(ctx.sessionId);
    if (reqId === undefined) return { ok: false, message: RESTART_REFUSALS.noTurn };
    // The claim checks "one restart per request" and the cap and records both
    // in one synchronous step: two calls (two conversations at the cap, or
    // two calls in one turn) can't both win.
    const claim = serviceRestarts.claim({
      reqId, sessionId: ctx.sessionId, agentId: ctx.agentId, set: chosen.set,
      max: maxServiceSandboxesPerAgent,
    });
    if (claim === 'already-restarted') return { ok: false, message: RESTART_REFUSALS.alreadyRestarted };
    if (claim === 'at-cap') {
      ctx.logger.info('service_restart_refused', { reason: 'at-cap', max: maxServiceSandboxesPerAgent });
      return { ok: false, message: atCapRefusal(maxServiceSandboxesPerAgent) };
    }
    let current: string | null;
    try {
      const conv = await bus.call<ConversationsGetInput, ConversationsGetOutput>(
        'conversations:get', ctx, { conversationId, userId: ctx.userId },
      );
      current = conv.conversation.serviceSet ?? null;
    } catch (err) {
      serviceRestarts.unclaim(reqId);
      ctx.logger.warn('service_restart_refused', { reason: 'read-failed', ...errorLogFields(err) });
      return { ok: false, message: RESTART_REFUSALS.unavailable };
    }
    if (current !== null) {
      serviceRestarts.unclaim(reqId);
      return { ok: false, message: alreadyOnRefusal(current, SAFE_NAME_RE.test(current)) };
    }
    if (!(await setConversationServiceSet(ctx, conversationId, ctx.userId, chosen.set, 'restart'))) {
      serviceRestarts.unclaim(reqId);
      return { ok: false, message: RESTART_REFUSALS.unavailable };
    }
    // A Stop (or stop_services) that landed during the write called it off:
    // the set goes back off, and the turn ends as usual. Otherwise the restart
    // is accepted here, in the same step as the ok: from now until this
    // segment ends, the sandbox runs no more tools (onToolPreCall).
    if (!serviceRestarts.accept(reqId)) {
      await setConversationServiceSet(ctx, conversationId, ctx.userId, null, 'restart-called-off');
      return { ok: false, message: RESTART_REFUSALS.calledOff };
    }
    ctx.logger.info('service_restart_requested', { set: chosen.set, sessionId: ctx.sessionId });
    return { ok: true, message: restartAccepted(chosen.set) };
  }

  // TASK-1384 — `tool:pre-call`: once a services restart is accepted, the
  // sandbox it replaces runs no more tools. "Your turn ends here" is text the
  // model reads, and nothing else stopped it: a call after the ok ran in the
  // old sandbox, without the new services, and the model could report what it
  // saw as the new services.
  //
  // Keyed by `ctx.sessionId`, @ax/ipc-core's host-stamped session (from the
  // runner's token, never the call). Pre-call's `ctx.reqId` is minted fresh
  // per IPC request, not the turn's, so it can't name the restart.
  //
  // The window runs from the ok (`accept`, in restartWithServices) to the
  // segment's closing turn-end (`endSegment`, onTurnSegmentEnd); the tool
  // turn-end before it doesn't end it. Every pre-call of the turn comes before
  // that closing turn-end (the runner sends turn-ends last), and a call after
  // it must pass: the k8s canary's stub idles on a host call there. A restart
  // called off (Stop, stop_services) or swapped leaves the book, and the
  // refusal lifts with it.
  //
  // Two calls still run in the window (SERVICE_RESTART_ALLOWED_TOOLS):
  // `stop_services`, the designed way to call the restart off, after which the
  // old sandbox stays and runs tools again; and `artifact_publish`, which the
  // runner itself sends at the turn's close to attach files the turn saved.
  // The exemption matches by name, so the model's own `artifact_publish` gets
  // through too; it can only publish a file that already exists, and reads no
  // service.
  //
  // Total: a sync book lookup and an exact compare of the untrusted
  // `call.name` against two constants. It must not throw: `HookBus.fire`
  // takes a throwing subscriber as a pass, so a throw here would be a silent
  // allow. It writes no log line; the runner's transcript shows each refusal
  // as the call's result. `typeof` keeps it total for a malformed payload.
  //
  // Not covered (accepted, the TASK-1384 decisions shard): a sibling call the
  // model issued in the same step as the restart, whose pre-call answered
  // before the ok (aisdk runs a step's calls concurrently); a turn the old
  // runner read ahead after the segment, until terminate (TASK-1225); a
  // runner that skips pre-call altogether (the TASK-906 class): this is a
  // correctness guard, not containment, and grants nothing; a closing
  // turn-end that never reaches `endSegment` (its save failed, or the runner's
  // one POST was lost), which keeps the window open until the request's turn
  // limit, so a message routed to that sandbox meanwhile has its tools
  // refused too; and a model that keeps trying other tools after a refusal,
  // each refused, until it finishes its reply, hits the runner's step cap
  // (aisdk) or reaches the turn limit (no runner-side stop on this refusal).
  async function onToolPreCall(ctx: AgentContext, call: ToolCall): Promise<Rejection | undefined> {
    if (!serviceRestarts.refusesToolsIn(ctx.sessionId)) return undefined;
    const name = (call as { name?: unknown } | null | undefined)?.name;
    if (typeof name === 'string' && SERVICE_RESTART_ALLOWED_TOOLS.includes(name)) return undefined;
    return reject({ reason: SERVICE_RESTART_TOOL_REFUSAL, source: PLUGIN_NAME });
  }

  // `tool:execute:stop_services`. Clears the set; restarts nothing (§3.2).
  // The conversation's next routing retires a warm sandbox whose folded set no
  // longer matches. A restart this request asked for and hasn't done yet is
  // called off with it.
  async function stopServices(ctx: AgentContext, _call: ToolCall): Promise<ServiceToolResult> {
    const conversationId = ctx.conversationId;
    if (conversationId === undefined || !bus.hasService('conversations:set-service-set')) {
      return { ok: false, message: STOP_RESULTS.noConversation };
    }
    const reqId = invokeRunningIn(ctx.sessionId);
    const calledOff = reqId === undefined ? undefined : serviceRestarts.cancel(reqId);
    const foldedHere = foldedServiceSetBySession.get(ctx.sessionId) ?? null;
    if (!(await setConversationServiceSet(ctx, conversationId, ctx.userId, null, 'stop'))) {
      return { ok: false, message: STOP_RESULTS.unavailable };
    }
    ctx.logger.info('service_set_stopped', { calledOffRestart: calledOff !== undefined });
    return {
      ok: true,
      message: calledOff === undefined && foldedHere === null ? STOP_RESULTS.notOn : STOP_RESULTS.stopped,
    };
  }

  // `chat:turn-end-hold` (R27): held only for a pending restart of exactly
  // this request in exactly this sandbox. The sessionId is ipc-core's
  // host-stamped one; the reqId is the runner's echo, only ever matched
  // against a hold this plugin created, so a runner can't make one. The hold
  // lasts while the restart is pending and is consumed by the swap
  // (`serviceRestarts.take`): it covers that one segment's turn-ends (the
  // runner sends two, tool then assistant) and nothing after.
  // TASK-1224 — not held, but a turn-end of the request's continuation (its
  // new sandbox, its reqId) while that invoke runs: the answer names the
  // requests folded into the held segment, so callers end them with it. The
  // turn-end that ends the invoke always carries them (this is asked before
  // it is broadcast). One after it, such as the assistant's after the
  // tool's, may find them gone; in production the assistant turn-end may
  // also arrive before the invoke's finally runs and carry them too. Either
  // is harmless: each caller ends a request on the first turn-end naming it,
  // whatever its role, and ending one twice is idempotent. The ids are added
  // to any an earlier hold owner already named (the bus passes its answer
  // on), never in place of them, so more than one owner composes.
  function onTurnEndHold(
    _ctx: AgentContext,
    payload: ChatTurnEndHoldPayload,
  ): ChatTurnEndHoldPayload | undefined {
    if (payload === null || typeof payload !== 'object' || payload.held === true) return undefined;
    if (typeof payload.sessionId !== 'string' || typeof payload.reqId !== 'string') return undefined;
    if (serviceRestarts.isHeld(payload.sessionId, payload.reqId)) return { ...payload, held: true };
    const folds = continuationFoldsBySession.get(payload.sessionId);
    if (folds === undefined || folds.reqId !== payload.reqId) return undefined;
    const earlier = Array.isArray(payload.foldedReqIds) ? payload.foldedReqIds : [];
    return { ...payload, foldedReqIds: [...earlier, ...folds.foldedReqIds] };
  }

  // `chat:turn-segment-end` (R27): a held segment's turn-end. The CLOSING one
  // (the assistant's; the tool turn-end comes first) settles the segment's
  // waiter, so the request's path returns and the wrapper swaps the sandbox.
  // Nothing else a turn-end does here applies: the sandbox is about to close.
  // It records the requests the runner folded into the segment (R30: the
  // continuing turn answers them; continueAfterServiceRestart settles them).
  // R31: only the named request's own waiter, registered on this sandbox, is
  // settled, like resolveFoldedWaiters: no oldest-waiter fallback, so a
  // segment end can never settle another request in its place.
  function onTurnSegmentEnd(ctx: AgentContext, payload: unknown): void {
    const p = payload as { reqId?: unknown; role?: unknown; foldedReqIds?: unknown } | null | undefined;
    if (typeof p?.reqId !== 'string' || p.role === 'tool') return;
    const folded = Array.isArray(p.foldedReqIds)
      ? p.foldedReqIds.filter((id): id is string => typeof id === 'string')
      : [];
    if (!serviceRestarts.endSegment(ctx.sessionId, p.reqId, folded)) return;
    if (reqIdsBySession.get(ctx.sessionId)?.has(p.reqId) !== true) return;
    const deferred = waitersByReqId.get(p.reqId);
    if (deferred !== undefined && !deferred.settled) deferred.resolve({ kind: 'complete', messages: [] });
  }

  // Step 3 of the restart: close the old sandbox. The restarting request's
  // waiter is settled and unregistered by now, and every other movable wait
  // on it was detached just before (R30), so this ends none of those turns.
  // R19 has rebound the conversation already (to the new session, or left it
  // to a newer request), so the terminate unbinds nothing unless that bind
  // failed before writing (then the caller tries R19 again over the cleared
  // row, TASK-1258; if that fails too, N2 binds a moved request, or, with
  // none moved, R19 gets a second chance after the note, TASK-1272). Not
  // covered (a known gap, carded): a waiter registered there with no movable
  // wait yet, a routed message still being queued at that instant.
  // It can be ended by the close (`sandbox-terminated`) and then get a second
  // turn-error from its own failed queue, or, if its queue landed first, wait
  // on a dead session until its turn timer.
  //
  // TASK-1225 — unlike the routing retire, the proxy close and the terminate
  // start together. The terminate is what cuts the old runner off (its token
  // stops authenticating, its inbox hands out nothing more), so a slow close
  // (bounded at `proxyCloseTimeoutMs`, TASK-878) must not hold it up, and a
  // hung terminate still can't hold up the close (TASK-871's reason for
  // closing first). Both are awaited before the kill and before the caller
  // moves any message to the new sandbox, so a move always comes after the
  // revocation. Neither rejects, but for a log line that throws: a failed
  // terminate is logged, and the close, the kill and the swap go on.
  //
  // TASK-1263 — `cutOff.cut` is set once the old runner is cut off: as the
  // terminate succeeds, or as the kill is sent (a terminate that failed is
  // followed by the kill all the same, and every sandbox a restart closes is
  // warm on this host, so it has an entry). Only then does the swap tell the
  // decision continuations queued there that it can't carry. The swap reads
  // it in a finally, so a close that throws after the terminate (a failure
  // line whose log sink throws) still tells them. One that throws while the
  // terminate is still in flight, before the kill, leaves it unset, and them
  // untold (accepted: the TASK-1263 decisions shard).
  async function closeSandboxForServiceRestart(
    ctx: AgentContext,
    oldSessionId: string,
    cutOff: { cut: boolean },
  ): Promise<void> {
    clearReapTimers(oldSessionId);
    const entry = warmSessions.get(oldSessionId);
    respawnSessions.delete(oldSessionId);
    augmentGenBySession.delete(oldSessionId);
    skippedConnectorRefsBySession.delete(oldSessionId);
    skippedConnectorsBySession.delete(oldSessionId);
    rotationFailedSessions.delete(oldSessionId);
    forgetSessionConnectors(oldSessionId);
    forgetSessionServices(oldSessionId);
    const oldCtx: AgentContext = { ...ctx, sessionId: oldSessionId };
    const revoke = async (): Promise<void> => {
      try {
        await bus.call('session:terminate', oldCtx, { sessionId: oldSessionId });
        cutOff.cut = true;
        spawnModeBySession.delete(oldSessionId);
      } catch (err) {
        ctx.logger.warn('service_restart_terminate_failed', { sessionId: oldSessionId, ...errorLogFields(err) });
      }
    };
    await Promise.all([
      bus.hasService('proxy:close-session') ? closeProxySession(oldCtx, oldSessionId, 'retire') : undefined,
      revoke(),
    ]);
    // A sandbox this host opened is killed too, so nothing of it lingers
    // until its runner notices its token is gone.
    if (entry !== undefined) {
      cutOff.cut = true;
      void entry.handle.kill().catch(() => undefined);
    }
  }

  // Steps 3–4, from the agent:invoke wrapper, once the request's path has
  // returned. No pending restart: the outcome stands.
  async function continueAfterServiceRestart(
    ctx: AgentContext,
    input: AgentInvokeInput,
    outcome: AgentOutcome,
  ): Promise<AgentOutcome> {
    const pending = serviceRestarts.pendingFor(ctx.reqId);
    if (pending === undefined) return outcome;
    const conversationId = ctx.conversationId;
    if (!pending.segmentEnded || outcome.kind !== 'complete') {
      // Called off: the turn failed or was stopped, or its end wasn't held
      // (the callers already saw the turn end). Nothing started; the set goes
      // back off so the next turn doesn't start it unasked.
      serviceRestarts.cancel(ctx.reqId);
      ctx.logger.warn('service_restart_abandoned', {
        reason: pending.segmentEnded ? 'turn-ended' : 'segment-not-held',
        set: pending.set,
      });
      // TASK-1263 — the turn failed while its segment was ending, and that
      // segment was held all the same: no caller saw its turn-ends, and no
      // turn-end will name the requests the runner folded into it. They end
      // with the turn's failure, as they would if a continuation failed
      // (TASK-1257). The continuations among them are claimed here, before
      // the set clear's await, as the swap claims before its continuation
      // runs: a folded request whose own invoke ends during that await (its
      // turn limit, say) leaves invokeConversationByReqId, so a claim after
      // it would take that request too if its id was also resumed, and tell
      // it a second time.
      const foldedFailure = pending.segmentEnded && outcome.kind === 'terminated' ? outcome.reason : null;
      const foldedIds = new Set(pending.foldedReqIds);
      const claimed = foldedFailure === null ? [] : claimResumedContinuations(foldedIds, conversationId, ctx.agentId);
      if (conversationId !== undefined) {
        await setConversationServiceSet(ctx, conversationId, ctx.userId, null, 'restart-abandoned');
      }
      // After the set clear, so a caller who hears can't send a next message
      // while the row still says the set is on. A folded request waiting in
      // the old sandbox ends through its own path, which tells its caller. A
      // continuation the host resumed is told here, under this request's ctx
      // (its own turn-error's): one naming the old sandbox, which stays up,
      // could clear a turn still running there for a subscriber keyed by
      // session.
      if (foldedFailure !== null) {
        for (const reqId of [...(reqIdsBySession.get(pending.sessionId) ?? [])]) {
          if (reqId === ctx.reqId || !foldedIds.has(reqId) || waitersByReqId.get(reqId)?.settled !== false) continue;
          movableWaits.get(reqId)?.end(foldedFailure);
        }
        await Promise.all(claimed.map((reqId) => fireTurnError(ctx, reqId, foldedFailure)));
      }
      return outcome;
    }
    serviceRestarts.take(ctx.reqId);
    // TASK-1263 — the last resume recorded before the swap began: the upper
    // bound of the queued continuations told once the old runner is cut off.
    const resumedBeforeSwap = resumeSeq;
    // TASK-1245 — the swap isn't on this request's turn clock. It stops here
    // and runs again when the new sandbox's timer is armed (turnTimeLeftMs);
    // the waits detached below stop theirs in `detach`.
    pauseTurnClock(ctx.reqId);
    const restartCtx: AgentContext = { ...ctx, sessionId: makeReqId() };
    ctx.logger.info('service_restart_swap', {
      fromSessionId: pending.sessionId, toSessionId: restartCtx.sessionId, set: pending.set,
    });
    // R30 — the OTHER requests waiting on the old sandbox (routed in while
    // this one ran) are detached BEFORE it closes, so closing it ends none of
    // them. One the runner folded into the held segment was answered by it
    // and settles with this request; any other is moved to the new sandbox,
    // its message queued behind the note. Not folded doesn't mean unclaimed:
    // the runner keeps an inbox read open, so it has usually claimed such a
    // message already and would run it next. It is moved anyway, so the
    // person gets an answer from the sandbox that stays (TASK-1225). The old
    // runner is cut off one rebind after its segment ended (the terminate in
    // closeSandboxForServiceRestart, which the move waits for): from then on
    // its token is refused and its inbox hands it nothing. What it posts for a
    // message it read ahead can reach the host only before that (an accepted
    // residual: the TASK-1224 decisions shard, TASK-1225 rows). A waiter with
    // no movable wait yet (its message still being queued) is left as is. A
    // decision continuation queued there and not folded has no wait at all:
    // it is told once the old runner is cut off (its terminate succeeded, or
    // its kill was sent; below, TASK-1263).
    const folded = new Set(pending.foldedReqIds);
    // TASK-1257 — the folded requests no agent:invoke of this host runs for
    // (a decision continuation: a stream, no wait). An agent:invoke always
    // ends through its own path: a folded wait ends in the finally, and one
    // still being queued ends with the old session's terminate, or, if its
    // queue landed first, waits on a dead session until its turn timer (see
    // closeSandboxForServiceRestart). The ids are the runner's, so one is
    // kept only if the host itself resumed it as a continuation of this
    // conversation, for this agent: a made-up id, or another conversation's,
    // gets nothing. Each one kept is claimed (claimResumedContinuations), so
    // it is this restart's to tell if the continuation fails, and another
    // restart whose runner names it too gets nothing. Read here, before the
    // continuation runs: a folded invoke that ends during it (its own turn
    // limit, say) leaves invokeConversationByReqId, and must not be told
    // twice. And before the try: a swap that throws anywhere in it (R19
    // included) still tells the ones it claimed.
    const foldedWithoutInvoke = claimResumedContinuations(folded, conversationId, ctx.agentId);
    const foldedWaits: MovableWait[] = [];
    const movedWaits: Array<{ reqId: string; wait: MovableWait }> = [];
    for (const reqId of [...(reqIdsBySession.get(pending.sessionId) ?? [])]) {
      if (reqId === ctx.reqId || waitersByReqId.get(reqId)?.settled !== false) continue;
      const wait = movableWaits.get(reqId);
      if (wait === undefined) continue;
      wait.detach();
      if (folded.has(reqId)) foldedWaits.push(wait);
      else movedWaits.push({ reqId, wait });
    }
    // The moved waits re-attached to the new sandbox. The finally ends every
    // other one, however the swap exits.
    const attachedReqIds = new Set<string>();
    // What R19 (below) did, for N2 and R19's second chance (TASK-1272): its
    // retry's outcome when it failed (TASK-1258). Undefined when R19 didn't
    // run (no conversation, or no bind-session), and then neither runs.
    let rebound: CompareAndBindOutcome | undefined;
    const moveWaits = async (sessionId: string): Promise<void> => {
      let lastMoved: string | undefined;
      for (const { reqId, wait } of movedWaits) {
        // N1 — a wait that settled while detached is neither re-attached nor
        // re-queued. A guard since TASK-1245: its turn timer is off until here.
        if (!wait.attach(sessionId)) continue;
        attachedReqIds.add(reqId);
        try {
          await bus.call<SessionQueueWorkInput, SessionQueueWorkOutput>('session:queue-work', restartCtx, {
            sessionId,
            entry: { type: 'user-message', payload: wait.message, reqId },
          });
          lastMoved = reqId;
        } catch (err) {
          // Ended first: it is attached, so the finally leaves it alone, and
          // the log line below can throw.
          wait.end('queue-work-failed');
          ctx.logger.warn('service_restart_move_failed', { movedReqId: reqId, ...errorLogFields(err) });
        }
      }
      // N2 — the row binds the LAST request in the sandbox's queue, as a
      // routed message's own bind did before the swap. Otherwise the
      // restarting request's turn end compare-and-clears the row while a
      // moved request still runs, and Stop, the reaper's hold and a stream
      // reconnect all lose it. Only now, after the note and the moved
      // messages are queued: binding a moved request earlier would send a
      // Stop during the swap past the note.
      // TASK-1226 — and only over the new session, which R19 bound. Anything
      // else on the row is newer, an unbound row included: it means a stale
      // writer (a POST that read the old session) bound the old session after
      // R19, and the old session's terminate cleared it. That newer request is
      // opening its own sandbox and must own the row, so N2 leaves it.
      // Unless R19 failed (not a conflict: a database error, say) and so did
      // its retry after the old session's terminate (TASK-1258). Then N2
      // binds as R19 would have, over the old session or an unbound row: if
      // R19's write never landed, the row kept the old session until that
      // session's terminate cleared it. Its write may have landed all the
      // same (CompareAndBindOutcome), so N2 also accepts the new session.
      // That row may be R19's own write, or a newer request: a POST that read
      // the new session during the close binds its own request there
      // (channel-web binds at POST), and the compare-and-set can't tell the
      // two apart by session. N2 takes it either way. Harmless for the newer
      // request: it routes in behind the note (C1, after this bind) and its
      // routed bind takes the row back. The new session goes
      // last, so a write of R19's that commits late (while N2 runs) is still
      // caught by the final try. Left alone, the row names
      // the restarting request or nothing, so once that turn ends the moved
      // request runs off the row: the idle reaper (it reads only the row) can
      // reap it mid-turn, and Stop and a reconnect can't find it. After a
      // failed R19, a stale writer's bind of the old session looks the same,
      // whether the terminate has cleared it or not, and N2 takes the row from
      // it (accepted: the TASK-1224 decisions shard).
      if (conversationId === undefined || !bus.hasService('conversations:bind-session')) return;
      if (lastMoved !== undefined) {
        await compareAndBind(
          restartCtx,
          { conversationId, sessionId, reqId: lastMoved },
          {
            expected: rebound === 'failed' ? [pending.sessionId, null, sessionId] : [sessionId],
            site: 'restart-moved',
            failLog: 'conversation_bind_failed_restart',
            failFields: { movedReqId: lastMoved },
          },
        );
      } else if (rebound === 'failed') {
        // TASK-1272 — nothing moved (none waited, each one settled while
        // detached, or each one's queueing failed), so N2 doesn't run, and R19
        // and its retry both failed: a database outage that outlasted the old
        // sandbox's close. The row still names the old session (its terminate
        // failed, or the terminate's row clear needed the same database) or
        // nothing, and
        // this request's continuation would run in the new sandbox off it:
        // the idle reaper could reap it mid-turn, and Stop and a stream
        // reconnect couldn't find it. So R19 gets a second chance, now that
        // the open has given the outage time to pass, over the same rows as
        // its retry and for the same reasons: the old session or an unbound
        // row, never the new session (R19's own late write, or a newer POST
        // that read it). A newer request that bound its own sandbox keeps the
        // row; one that bound the old session after the terminate (a stale
        // writer) loses it, the residual the retry and N2's fallback accept.
        await compareAndBind(
          ctx,
          { conversationId, sessionId, reqId: ctx.reqId },
          {
            expected: [pending.sessionId, null],
            site: 'restart-rebind',
            failLog: 'conversation_bind_failed_restart',
            failFields: { retry: true, afterNote: true },
          },
        );
      }
    };
    // C1 — opening from here (before the rebind below names it on the row)
    // until the note and the moved messages are queued, or the restart ends.
    const opening = newDeferred<void>();
    openingSessions.set(restartCtx.sessionId, opening.promise);
    const openingDone = (): void => {
      if (openingSessions.get(restartCtx.sessionId) === opening.promise) {
        openingSessions.delete(restartCtx.sessionId);
      }
      opening.resolve();
    };
    // A Stop clicked during the swap waits behind the note (afterUserMessageQueued).
    pendingMessageReqIds.add(ctx.reqId);
    // The try starts before R19: since `detach` cleared their turn timers
    // (TASK-1245), only the finally ends the detached waits, so no exit may
    // skip it.
    let restarted: AgentOutcome | undefined;
    // TASK-1265 — set when afterNoteQueued runs: the new sandbox opened, and
    // its note (and any deferred Stop) was queued. The restart has happened. Before that, a failure undoes it (the finally
    // turns the set back off); after it, the set stays.
    let noteQueued = false;
    try {
      // R19 — rebind FIRST: closing the old sandbox makes @ax/conversations
      // clear a row still bound to it, which would end the caller's stream.
      // TASK-1226 — only over the old session, or over a row left unbound (the
      // old sandbox died and its terminate cleared it). A newer request that
      // bound its own sandbox meanwhile keeps the row; this request still
      // finishes in the new sandbox. If this bind fails outright (its write may
      // still land), it is tried once more after the old session's terminate
      // (TASK-1258, below), and if that fails too N2 binds in its place when a
      // request moves, or R19 gets a second chance after the note when none
      // does (moveWaits, TASK-1272).
      if (conversationId !== undefined && bus.hasService('conversations:bind-session')) {
        rebound = await compareAndBind(
          ctx,
          { conversationId, sessionId: restartCtx.sessionId, reqId: ctx.reqId },
          {
            expected: [pending.sessionId, null],
            site: 'restart-rebind',
            failLog: 'conversation_bind_failed_restart',
          },
        );
      }
      // TASK-1224 — every request folded into the held segment, a waiting one
      // or a decision continuation with only a stream, is named on this
      // request's turn-ends from the new sandbox (onTurnEndHold), so its caller
      // ends with this turn. That needs a turn-end, and a continuation that
      // fails sends none: the finally tells them itself then (TASK-1257). Set
      // here, next to the finally that drops it: the new sandbox opens only
      // below, so no turn-end of it can come earlier.
      if (pending.foldedReqIds.length > 0) {
        continuationFoldsBySession.set(restartCtx.sessionId, {
          reqId: ctx.reqId,
          foldedReqIds: [...pending.foldedReqIds],
        });
      }
      // TASK-1263 — set by the close once the old runner is cut off: its
      // session's terminate succeeded, or its sandbox's kill was sent
      // (closeSandboxForServiceRestart).
      const oldRunner = { cut: false };
      try {
        await closeSandboxForServiceRestart(ctx, pending.sessionId, oldRunner);
        // TASK-1258 — R19 failed (not a conflict: a database error, say). Its
        // write most likely never landed, so the row kept the old session and
        // the terminate above cleared it. With no request moved, N2 never runs,
        // and this request's continuation would run in the new sandbox off the
        // row: the idle reaper (it reads only the row) could reap it mid-turn,
        // and Stop and a stream reconnect couldn't find it. So R19 is tried
        // once more, over the old session (its terminate may have failed) or
        // an unbound row. Not over the new session, unlike N2's fallback: a
        // row naming it is R19's own write that landed after all, or a newer
        // request (a POST that read it bound itself there during the close),
        // and the compare-and-set can't tell them apart by session, so the row
        // stays (logged as kept-newer either way; a late R19 write lands the
        // same row this would). A newer request that bound its own sandbox
        // keeps the row too. Not one that bound the OLD session after the
        // terminate (a stale writer): the old-session try takes the row from
        // it, the residual N2's fallback accepts too. The outcome replaces
        // R19's for N2, so a retry that bound or kept a newer binding makes N2
        // strict again; one that failed too leaves N2's fallback, or, with
        // nothing moved, a second chance after the note (moveWaits, TASK-1272).
        if (rebound === 'failed' && conversationId !== undefined) {
          rebound = await compareAndBind(
            ctx,
            { conversationId, sessionId: restartCtx.sessionId, reqId: ctx.reqId },
            {
              expected: [pending.sessionId, null],
              site: 'restart-rebind',
              failLog: 'conversation_bind_failed_restart',
              failFields: { retry: true },
            },
          );
        }
      } finally {
        // TASK-1263 — a decision continuation @ax/decisions queued on the old
        // sandbox that the runner didn't fold has no wait to move (R30), and
        // its entry is gone with the old inbox: no reply will come. Its caller
        // gets `sandbox-terminated`, as the old sandbox's close would have
        // told a wait left on it. Only the continuations resumed while this
        // request ran and before its swap began (resumedBetween), claimed like
        // the folded ones (claimResumedContinuations):
        // - Not before this request started: such a one ran before this
        //   request's turn (the inbox is FIFO). An entry left from then is one
        //   whose turn or delivery failed, and its caller is long gone.
        // - Not after the take: `chat:resume` fires after the delivery reads
        //   the row, so each one recorded before the take read it before R19
        //   and was queued to the old sandbox, never to the new one.
        // - Only once the old runner is cut off (its terminate succeeded, or
        //   its kill was sent): until then it can still answer it, and that
        //   turn-end removes its entry (forgetEndedContinuations). A swap that
        //   throws before the close leaves them to the old runner.
        // In a finally, so a close or a retry that throws after the terminate
        // (a log line that throws) still tells them. After the retry: a failed
        // R19 leaves the row unbound from the terminate until the retry binds
        // it (TASK-1258), and the telling, which waits on its subscribers,
        // must not hold that open. Awaited: this request's turn clock is
        // stopped over the swap (TASK-1245), and each subscriber is bounded at
        // 30 s. The fires cannot reject (TASK-1264); each is caught all the
        // same, as in the swap's own finally, so a rejection could never
        // replace the error this finally runs under.
        if (oldRunner.cut) {
          const lost = claimResumedContinuations(
            resumedBetween(resumeSeqAtInvokeStart.get(ctx.reqId) ?? resumedBeforeSwap, resumedBeforeSwap),
            conversationId,
            ctx.agentId,
          );
          await Promise.all(
            lost.map((reqId) => fireTurnError(restartCtx, reqId, 'sandbox-terminated').catch(() => undefined)),
          );
        }
      }
      restarted = await runAgentInvokeTurn(restartCtx, input, {
        serviceSet: pending.set,
        afterNoteQueued: async (sessionId) => {
          noteQueued = true;
          try {
            await moveWaits(sessionId);
          } finally {
            openingDone();
          }
        },
      });
    } finally {
      // TASK-1224 — the invoke is over: a later turn-end of the new sandbox
      // names nothing folded here.
      if (continuationFoldsBySession.get(restartCtx.sessionId)?.reqId === ctx.reqId) {
        continuationFoldsBySession.delete(restartCtx.sessionId);
      }
      // Every detached wait ends or settles exactly once, even if anything
      // above threw, R19 included (end/settle are no-ops on a settled wait).
      // A moved wait that was re-attached lives on in the new sandbox like
      // any routed wait.
      const failed = restarted === undefined ? 'chat-run-error' : restarted.kind === 'complete' ? null : restarted.reason;
      // No new sandbox took them (it never opened, or the swap threw before
      // re-attaching them): they end as the old sandbox's close would have
      // ended them.
      for (const { reqId, wait } of movedWaits) if (!attachedReqIds.has(reqId)) wait.end('sandbox-terminated');
      // Folded into the held segment: the continuing turn answered them. On
      // success its turn-end names them (TASK-1224) and their waits settle.
      // On a failure no turn-end comes: a waiting one ends with the failure,
      // and its own path tells its caller. One with no agent:invoke is told
      // below (TASK-1257).
      for (const wait of foldedWaits) {
        if (failed === null) wait.settle();
        else wait.end(failed);
      }
      // TASK-1257 — on a failure no turn-end will name them, so each folded
      // request with no agent:invoke gets the restarting request's failure:
      // its reason, without its detail (the diagnosis is on that request's
      // own frame). These ids are runner-written (the held segment's
      // `foldedReqIds`), and the list the swap claimed names only the
      // continuations the host itself resumed (chat:resume) in this
      // conversation, for this agent. Claimed (taken out of
      // resumedContinuations at the swap), they are told by no later restart,
      // whether or not a fire here succeeds. `restartCtx` is that request's
      // own ctx, so an outsider's frame carries a host code only. The fires
      // run concurrently and cannot reject: the set clear and openingDone()
      // below must always run, or a turn waiting on the opening waits forever.
      try {
        if (failed !== null) {
          await Promise.all(
            foldedWithoutInvoke.map((reqId) => fireTurnError(restartCtx, reqId, failed).catch(() => undefined)),
          );
        }
        // TASK-1265 — only a restart that never reached its new sandbox is
        // undone: the set goes back off, as it was before it. That is a failure
        // before the sandbox opened and got its note: the rebind or the old
        // sandbox's close throws, the spawn ends early (a proxy open, an agent
        // resolve), the open fails (R32 cleared the set already when the
        // sandbox carried it), or the note's queue fails. That last
        // one kills the opened sandbox, and a message waiting on the opening
        // (C1) is released next: with the set cleared it retires that sandbox
        // instead of joining it while it dies (k8s `pod` kill() returns before
        // `exited`). Once the note is queued the restart has happened, and a
        // failure after that (its runner, the turn limit, a throw while moving
        // requests) keeps the set, as for any sandbox carrying it.
        if (failed !== null && !noteQueued && conversationId !== undefined) {
          await setConversationServiceSet(ctx, conversationId, ctx.userId, null, 'restart-failed');
        }
      } finally {
        // Last, so a turn waiting on the open reads the row as this left it
        // (the set cleared if the restart never reached its sandbox). In a
        // finally (TASK-1262): nothing above throws today, but a throw that
        // skipped this would leave the conversation opening forever.
        openingDone();
      }
    }
    return restarted;
  }

  // The agent:invoke entrypoint. Thin wrapper whose jobs are the TASK-688
  // pending-message bookkeeping and the TASK-1127 in-flight registry: the
  // reqId is "pending" from the very first instruction (before chat:start,
  // before any await) until its user message is queued
  // (`afterUserMessageQueued`), and "in flight" for its conversation over the
  // same span until the invoke ends. All of it, a skill grant's flag on the
  // reqId included, is cleared on every exit — early return, throw, or a
  // normal end — so it stays bounded.
  async function runAgentInvoke(
    ctx: AgentContext,
    input: AgentInvokeInput,
  ): Promise<AgentOutcome> {
    pendingMessageReqIds.add(ctx.reqId);
    if (ctx.conversationId !== undefined) {
      invokeConversationByReqId.set(ctx.reqId, ctx.conversationId);
    }
    // TASK-1263 — where the queued continuations a services restart's swap
    // tells begin: those resumed while this request runs.
    resumeSeqAtInvokeStart.set(ctx.reqId, resumeSeq);
    try {
      // TASK-1059: U+0000 and lone surrogates become U+FFFD before anything
      // stores the message. Postgres refuses both (the display log AND the
      // session inbox are jsonb), and a refused write fails on every retry, so
      // a message carrying one could never be sent. Done once, here, so every
      // writer and the runner see the same text. Same reference when clean.
      const message = toWellFormedValue(input.message);
      const turnInput = message === input.message ? input : { ...input, message };
      // Dev services on demand — a restart the turn asked for swaps the
      // sandbox here and the same request carries on (continueAfterServiceRestart).
      const outcome = await continueAfterServiceRestart(
        ctx,
        turnInput,
        await runAgentInvokeTurn(ctx, turnInput),
      );
      // TASK-1091 — a terminated outcome's raw `error` is the host's audit
      // record (it stays on chat:end); only the `reason` code is meant to
      // reach a client. An outsider's turn (`isOutsiderTurn`) is answered by a
      // channel that tells the room from THIS value, and the error can name
      // the owner's setup: a failed proxy open names each credential that
      // failed by our env key (`connector:<id>:<slot>`), a fold collision its
      // connectors, a sandbox failure the dev service and path. So that
      // caller gets the kind and the code only. The `reason` itself may be a
      // runner's own text when the runner reported the failure (onChatEnd), so
      // it passes only as a host code (`outsiderReason`).
      if (outcome.kind === 'terminated' && isOutsiderTurn(ctx)) {
        return { kind: 'terminated', reason: outsiderReason(outcome.reason) };
      }
      return outcome;
    } finally {
      pendingMessageReqIds.delete(ctx.reqId);
      stopRequestedReqIds.delete(ctx.reqId);
      invokeConversationByReqId.delete(ctx.reqId);
      resumeSeqAtInvokeStart.delete(ctx.reqId);
      skillGrantDuringReqIds.delete(ctx.reqId);
      // A cap slot no sandbox took (a refused or failed spawn, a restart
      // called off) goes back now, however the request ended.
      serviceRestarts.endInvoke(ctx.reqId);
      turnClockByReqId.delete(ctx.reqId);
    }
  }

  // Called IMMEDIATELY after a successful `session:queue-work` of this turn's
  // user message (both the routed/warm and the fresh-spawn call sites). The
  // pending-delete and the stop-check are one synchronous step — that is what
  // makes the hook's check-and-add race-free (JS is single-threaded): a Stop
  // either landed before this line (deferred, queued here, behind the message)
  // or lands after it (the hook sees the message queued and queues directly).
  async function afterUserMessageQueued(
    ctx: AgentContext,
    sessionId: string,
  ): Promise<void> {
    pendingMessageReqIds.delete(ctx.reqId);
    if (!stopRequestedReqIds.delete(ctx.reqId)) return;
    // Best-effort: a failure to queue the stop must never fail the turn it was
    // meant to stop. The user can click Stop again (now on the plain path).
    try {
      await bus.call<SessionQueueWorkInput, SessionQueueWorkOutput>(
        'session:queue-work',
        ctx,
        { sessionId, entry: { type: 'interrupt' } },
      );
    } catch (err) {
      ctx.logger.warn('deferred_interrupt_queue_failed', {
        sessionId,
        err: err instanceof Error ? err : new Error(String(err)),
      });
    }
  }

  // `restart` (dev services on demand): this run continues a request whose
  // sandbox was just closed for a service restart (continueAfterServiceRestart).
  // It is the SAME turn: no chat:start (it was admitted and counted once), no
  // saved user message, no routing (a fresh spawn on ctx.sessionId, a new id),
  // the set folded as asked, and a host-note queued instead of the message.
  async function runAgentInvokeTurn(
    ctx: AgentContext,
    input: AgentInvokeInput,
    restart?: { serviceSet: string; afterNoteQueued?: (sessionId: string) => Promise<void> },
  ): Promise<AgentOutcome> {
    // 1. chat:start — subscribers can veto.
    //    Bounded (TASK-514): a subscriber past the bound is skipped and named,
    //    and the turn proceeds — see CHAT_START_SUBSCRIBER_TIMEOUT_MS.
    const startResult =
      restart !== undefined
        ? { rejected: false as const }
        : await bus.fire(
            'chat:start',
            ctx,
            { message: input.message },
            { subscriberTimeoutMs: chatStartSubscriberTimeoutMs },
          );
    if (startResult.rejected) {
      // @ax/routines keys off the `chat:start:` prefix (a pre-assembly refusal).
      const outcome: AgentOutcome = {
        kind: 'terminated',
        reason: `chat:start:${startResult.reason}`,
      };
      // TASK-22 — pre-waiter early-return: surface on the SSE so the client
      // doesn't hang. channel-web dispatches agent:invoke fire-and-forget and
      // returns 202; the synchronous outcome here never reaches the client, so
      // the SSE is the only signal. Without fireTurnError a vetoed chat:start
      // would leave the client spinning on "Thinking…" forever.
      await fireTurnError(ctx, ctx.reqId, outcome.reason);
      await fireChatEvent('chat:end', ctx, { outcome });
      return outcome;
    }

    // 2. agents:resolve — Week 9.5 ACL gate. EVERY chat goes through here.
    //    The agents plugin throws PluginError('forbidden' | 'not-found')
    //    when the user can't reach the named agent; we map that to a
    //    `terminated` outcome with `reason: 'agent-resolve:<code>'` so
    //    audit-log subscribers see exactly one chat:end and the call
    //    site can branch on the prefix.
    //
    //    A non-PluginError throw (impl bug, transport blip) gets the
    //    same shape with `reason: 'agent-resolve:internal'` rather than
    //    leaking through — agent:invoke's contract is "always returns a
    //    AgentOutcome", and we'd rather degrade visibly than 500 the
    //    whole bus.call chain.
    let agent: AgentRecord;
    try {
      const resolved = await bus.call<AgentsResolveInput, AgentsResolveOutput>(
        'agents:resolve',
        ctx,
        { agentId: ctx.agentId, userId: ctx.userId },
      );
      agent = resolved.agent;
    } catch (err) {
      const code = err instanceof PluginError ? err.code : 'internal';
      // @ax/routines keys off the `agent-resolve:` prefix (a pre-assembly refusal).
      const outcome: AgentOutcome = {
        kind: 'terminated',
        reason: `agent-resolve:${code}`,
        error: err,
      };
      // TASK-22 — pre-waiter early-return: surface on the SSE so the client
      // doesn't hang (coarse `reason` only — the ACL code, not the raw err;
      // see the chat:start note above).
      await fireTurnError(ctx, ctx.reqId, outcome.reason);
      await fireChatEvent('chat:end', ctx, { outcome });
      return outcome;
    }

    // §6.2 — this agent's turn limit, idle window, reap hold and runner size,
    // clamped to the chart's caps (never refused).
    const limits: EffectiveLimits = effectiveLimits(agent, limitCaps);

    // 3. Build the agent config snapshot we'll freeze on the session.
    //    Per Invariant I10: this is captured ONCE at session creation;
    //    live edits to the agent row (via /admin/agents PATCH in Task 9)
    //    do not affect in-flight sessions.
    const agentConfig: AgentConfig = {
      // The runner's fallback identity line, used when the agent has no saved
      // identity (or the host has no identity store). The identity itself —
      // with the soul, the people's Instructions and bootstrap mode — is read
      // from @ax/agents on the fresh-spawn path below and frozen onto
      // `identity` (TASK-989).
      displayName: agent.displayName,
      // Seeded empty; the system-prompt contribution step below sets it on
      // the fresh-spawn path (the runner prepends it on top in normal mode).
      systemPromptAugment: '',
      // TASK-524: the `rules` and `brief` sections of the same augment alone,
      // set below alongside it. The runner prepends THIS (never the full augment) in
      // bootstrap mode.
      systemPromptBootstrapAugment: '',
      // TASK-51 (JIT §P4): lock the always-on broker tools into every
      // multi-tenant agent's effective allowedTools (default+locked). For a
      // wildcard agent (empty allowedTools+mcpConfigIds) this is a no-op — it
      // already sees the whole catalog. See withBrokerDefaults.
      // TASK-908: a routine run also gets routine_report. ctx.source is
      // host-set (only @ax/routines' fire.ts stamps 'routine'); see
      // ROUTINE_RUN_TOOLS. Routine-only feature: `=== 'routine'`, not
      // `!isAttendedTurn` (an external turn gets nothing extra).
      // TASK-1091: an outsider's turn (`isOutsiderTurn`: external, or a
      // source this build doesn't know) gets neither proposal tool (see
      // PROPOSAL_TOOLS); outsiderToolScope, below, hides them from the rest.
      allowedTools: withBrokerDefaults(agent.allowedTools, agent.mcpConfigIds, {
        routineRun: ctx.source === 'routine',
        external: isOutsiderTurn(ctx),
      }),
      mcpConfigIds: agent.mcpConfigIds,
      model: agent.model,
      // PR 2 — the runner ID rides the wire (the runner-visible contract stays
      // the id, never the host's binary path; see resolveRunnerBinary above).
      //
      // NOTE this copy is NOT what selects the binary — that lookup below uses
      // `agent.runner` off the freshly-resolved AgentRecord. This is the frozen
      // SNAPSHOT (Invariant I10: config captured once at session creation).
      //
      // PR 3 gave it a reader, but NOT the one predicted here. The prediction
      // was that it would drive the cross-runner resume demotion. It can't:
      // this is a snapshot of the agent's runner, not of whatever wrote the
      // stored transcript, and the two diverge exactly in the case the
      // demotion exists for — someone switching an agent's runner
      // mid-conversation. So the demotion reads the TRANSCRIPT's own header
      // line instead (`packages/agent-aisdk-runner/src/transcript-codec.ts`:
      // a foreign/absent header decodes to `ok:false`, the source answers
      // `'unusable'`, and runRunner takes its existing demote-to-fresh branch).
      //
      // What this field is actually read for is a boot self-check in the
      // runner (`packages/agent-aisdk-runner/src/main.ts`, search RUNNER_ID):
      // the runner asserts the session it was handed was configured for the
      // runner id it implements, so a mis-keyed `runnerBinaries` map fails
      // loudly at spawn instead of silently running the wrong harness under
      // the operator's chosen runner id.
      runner: agent.runner,
    };

    // TASK-66 (out-of-git Part B / B1): persist the USER turn into the display
    // event log (the redisplay SoT) host-side, ONCE per agent:invoke, before
    // the route/spawn decision. The runner's `event.turn-end` only ships
    // tool/assistant turns, and a runner-side user turn-end would trip the
    // host's turn-end side effects (the SSE done-frame closer keyed by
    // conversationId, one-shot keep-warm, clear-active-req-id) — closing the
    // live stream before the turn runs. Persisting here, off the turn-end
    // path, captures the user's own message for redisplay with no side
    // effects. Gated on `conversations:append-event` being registered (same
    // hasService posture as the conversations:* peers above). conversationId
    // is host-stamped on ctx.
    //
    // A message that still can't be saved ends THIS turn here (TASK-1059).
    // The hook already retried a checkout that never got a connection, so what
    // reaches this line is a real failure. Running the turn anyway would leave
    // a reply to a message missing from the transcript — the gap the person
    // finds on reload. It ends before routing, queueing, binding or spawning,
    // so a turn already running on this conversation is untouched (ctx.sessionId
    // here is a placeholder, and nothing below this refusal runs). This refusal
    // leaves `active_req_id` on its reqId, like every refusal after channel-web's
    // POST-time bind, and that is on purpose (TASK-1063): the stream GET
    // resolves the conversation by it, so a stream that opens after the refusal
    // still replays it (channel-web `sse.ts`, step 4a-bis). It holds up
    // nothing: the next POST rebinds it. (Ending a REAL bound session clears
    // it; a turn posted while no real session was bound is bound to a POST-time
    // placeholder, never a real session, so that clear never fires for it.
    // Do not call or fire `session:terminate(ctx.sessionId)` here: when the POST
    // found no session bound at all, ctx.sessionId IS the bound placeholder, so
    // terminating it would clear the binding — pinned in
    // `route-by-conversation.test.ts`.)
    // The reason is read by routines (`refusedBeforeAssembly`) and by the shared
    // sentences in `@ax/core/turn-error-text` (channel-web, channel-slack); it carries no detail and no `error`, since a
    // `chat:end` subscriber could log either raw.
    if (restart === undefined && !(await persistUserDisplayTurn(bus, ctx, input.message))) {
      const outcome: AgentOutcome = {
        kind: 'terminated',
        reason: 'conversation:message-not-saved',
      };
      await fireTurnError(ctx, ctx.reqId, outcome.reason);
      await fireChatEvent('chat:end', ctx, { outcome });
      return outcome;
    }

    // 4. Decide: route to existing sandbox session, or open a fresh one?
    //
    //    Task 16 (J6 — one sandbox per conversation at a time). When
    //    `ctx.conversationId` is set AND the row's `activeSessionId` points
    //    at a session that's still alive, we enqueue the new user message
    //    into THAT session's inbox. The runner is already attached and
    //    will pick it up via its long-poll `tool.inbox-pull` — no new
    //    sandbox spawn needed.
    //
    //    Why the orchestrator does this (not the channel layer): every
    //    agent:invoke already passes through the agents:resolve gate and the
    //    chat:start veto here. Gating routing decisions in the same place
    //    keeps the conversation-binding policy in ONE plugin (I4 — one
    //    source of truth: the conversation row's active_session_id IS
    //    "which sandbox is in flight").
    let routedSessionId: string | null = null;
    // TASK-1091 — set when the live session runs a turn of another mode and is
    // busy; the turn is refused right after this block (outside the lookup's
    // catch, so a fault in the refusal can never fall through to a spawn).
    let busyInOtherMode = false;
    // TASK-1212 — when the agent last spoke in this conversation, read from the
    // same row the routing reads. A fresh spawn tells the agent about the kept
    // sites granted after it (see the host-grants load). Null with no
    // conversation, no conversation hooks, a failed read or no turn yet.
    let priorActivityAt: string | null = null;
    // TASK-1226 — the session this turn last knew on the conversation row
    // (null: none bound): what routing read, or what its own retire bind
    // wrote. A fresh spawn's late bind (step 7) writes only over that, or an
    // unbound row, so it never takes the row back from a newer request.
    // Undefined when routing never read the row: step 7 binds as it always did.
    let rowSessionSeen: string | null | undefined;
    // Gate on the peer hooks being actually registered. CLI canary and
    // mcp-client e2e drive the orchestrator without @ax/conversations
    // loaded; in those presets we skip routing entirely. See
    // plugin.ts manifest comment for the full rationale.
    const conversationsLoaded =
      bus.hasService('conversations:get') &&
      bus.hasService('conversations:bind-session') &&
      bus.hasService('session:is-alive');
    // Dev services on demand (§3.3) — the conversation's service set, read
    // with the row below (a restart passes the one it just recorded). Null
    // when the row can't be read, or on-demand sets are off on this host.
    let conversationServiceSet: string | null = restart?.serviceSet ?? null;
    if (restart === undefined && ctx.conversationId !== undefined && conversationsLoaded) {
      // Look up the conversation row. If it's gone or foreign, fall through
      // to the fresh-sandbox path; the channel-web layer's get-or-create
      // already runs at request entry, so a not-found here is unusual but
      // not load-bearing for the orchestrator's logic.
      try {
        const readConversation = (): Promise<ConversationsGetOutput> =>
          bus.call<ConversationsGetInput, ConversationsGetOutput>('conversations:get', ctx, {
            conversationId: ctx.conversationId!,
            userId: ctx.userId,
          });
        let conv = await readConversation();
        // C1 — the row names a sandbox a service restart is still opening:
        // wait for it (its note goes in first), then read the row again, so
        // this turn routes in behind the note, or, if the restart failed,
        // opens fresh from the row as the failure left it. Bounded: a row
        // that keeps naming a newer opening sandbox is followed a few times.
        for (let hops = 0; hops < 4; hops++) {
          const opening = openingSessions.get(conv.conversation.activeSessionId ?? '');
          if (opening === undefined) break;
          ctx.logger.info('route_waits_for_opening_sandbox', {
            sessionId: conv.conversation.activeSessionId,
          });
          await opening;
          conv = await readConversation();
        }
        const lastActivityAt = conv.conversation.lastActivityAt;
        priorActivityAt = typeof lastActivityAt === 'string' ? lastActivityAt : null;
        conversationServiceSet = onDemandServicesEnabled ? (conv.conversation.serviceSet ?? null) : null;
        const candidate = conv.conversation.activeSessionId;
        rowSessionSeen = candidate !== null && candidate.length > 0 ? candidate : null;
        if (candidate !== null && candidate.length > 0) {
          const aliveResult = await bus.call<
            SessionIsAliveInput,
            SessionIsAliveOutput
          >('session:is-alive', ctx, { sessionId: candidate });
          // TASK-1091 — a session serves only turns of the mode it was spawned
          // for (see spawnModeBySession). Asked first: a BUSY session of
          // another mode can be neither retired (that would cut the turn it
          // is running) nor joined (this turn would run in that turn's mode),
          // so this turn is refused below. An IDLE one is retired like the
          // other reasons here, and the turn spawns fresh in its own mode.
          const modeChanged = aliveResult.alive && turnModeChanged(candidate, ctx);
          if (modeChanged && sessionBusy(candidate)) {
            busyInOtherMode = true;
          } else if (aliveResult.alive) {
            const skillsDirty = respawnSessions.has(candidate);
            const augmentStale = isAugmentStale(candidate, ctx.agentId);
            // A database row can outlive the host's runner handle and proxy
            // registration. Reopen the durable conversation after restart;
            // never send a turn through an unowned credential-proxy session.
            const hostSessionMissing = keepAlive && !warmSessions.has(candidate);
            // Slice 6 — a ROUTINE turn never reuses an IDLE warm session: it
            // retires it and spawns fresh, so its connectors are assembled
            // (and any it goes without are skipped and announced via
            // chat:connectors-skipped) for THIS run. A BUSY session — another
            // routine fire on this shared conversation still running (webhook
            // burst, a cron shorter than the run, fire-now mid-run) — is never
            // retired for this: that would cut the running fire and pull its
            // credentials. The turn queues into it instead, and the routed
            // path below announces the session's spawn-time skips.
            // Routine-only feature (`=== 'routine'`, not `!isAttendedTurn`): it
            // serves routines' run warnings, which an external turn has none of.
            const routineRetire = ctx.source === 'routine' && !sessionBusy(candidate);
            // §6.4(5) — an IDLE warm sandbox with less than this turn's limit
            // plus 10 minutes left before its lifetime ceiling would cut the
            // turn short: retire it and spawn fresh. A BUSY one is left alone
            // (retiring it would cut the turn it is running); this turn queues.
            // R18 — a deliberate departure from the spec: a second sandbox
            // for the conversation would be worse. Said in the log, so a turn
            // the ceiling cuts can be traced.
            const warmEntry = warmSessions.get(candidate);
            const lifetimeArgs = warmEntry === undefined ? undefined : {
              openedAt: warmEntry.openedAt,
              now: Date.now(),
              lifetimeMs: sandboxMaxLifetimeMs,
              turnMs: limits.turnMs,
            };
            const tooOld = lifetimeArgs !== undefined && warmSandboxTooOld(lifetimeArgs);
            const lifetimeShort = tooOld && !sessionBusy(candidate);
            // Dev services on demand (§3.2) — an IDLE warm sandbox whose
            // folded service set isn't the conversation's any more
            // (stop_services, or a set turned on outside a restart) is
            // retired; the fresh spawn folds the conversation's set. A BUSY
            // one keeps serving: retiring it would cut the turn it runs.
            const foldedSet = foldedServiceSetBySession.get(candidate);
            const serviceSetChanged =
              foldedSet !== undefined && foldedSet !== conversationServiceSet && !sessionBusy(candidate);
            if (tooOld && !lifetimeShort) {
              ctx.logger.warn('warm_sandbox_lifetime_short_busy', {
                sessionId: candidate,
                remainingMs: sandboxTimeLeftMs(lifetimeArgs),
                turnMs: limits.turnMs,
              });
            }
            // TASK-806 — asked only when nothing else already retires it, and
            // only for a session that skipped a connector at spawn.
            let rotationFailed = rotationFailedSessions.has(candidate);
            // TASK-811 — a connector attached / detached since this session
            // spawned. TASK-833 — or one it folded was deleted (marked by
            // `connectors:deleted`), or no longer resolves to what it folded
            // (edited, deleted unheard, legacy set changed): that last check
            // reads the connector store, so it is asked only when nothing
            // cheaper already retires the session.
            const connectorsChanged =
              connectorDeletedSessions.has(candidate) ||
              connectorSelectionChanged(candidate, agent) ||
              (!(
                modeChanged ||
                routineRetire ||
                lifetimeShort ||
                serviceSetChanged ||
                skillsDirty ||
                augmentStale ||
                hostSessionMissing ||
                rotationFailed
              ) &&
                (await foldedConnectorsChanged(ctx, candidate, agent)));
            const connectorSignedIn =
              !(
                modeChanged ||
                routineRetire ||
                lifetimeShort ||
                serviceSetChanged ||
                skillsDirty ||
                augmentStale ||
                hostSessionMissing ||
                rotationFailed ||
                connectorsChanged
              ) && (await skippedConnectorSignedIn(ctx, candidate));
            // TASK-860 — the session is staying: re-resolve its credentials so
            // a key replaced since the last turn is the one this turn injects.
            // Last, because a session retired for any reason above closes its
            // proxy session anyway. A failure retires it (secure direction).
            if (
              !(
                modeChanged ||
                routineRetire ||
                lifetimeShort ||
                serviceSetChanged ||
                skillsDirty ||
                augmentStale ||
                hostSessionMissing ||
                rotationFailed ||
                connectorsChanged ||
                connectorSignedIn
              ) &&
              !(await refreshWarmSessionCredentials(ctx, candidate))
            ) {
              rotationFailed = true;
            }
            if (
              modeChanged ||
              routineRetire ||
              lifetimeShort ||
              serviceSetChanged ||
              skillsDirty ||
              augmentStale ||
              hostSessionMissing ||
              rotationFailed ||
              connectorsChanged ||
              connectorSignedIn
            ) {
              // B3: this session's skills changed since it spawned (the runner
              // freezes the projection at spawn): a skill was proposed there,
              // or (TASK-1127) granted while a turn was in flight. Retire it
              // and fall through to a fresh spawn that re-derives the
              // projection.
              //
              // This usually runs between turns, but not always. A turn routed
              // here while the session still runs another one retires it under
              // that turn: a second tab, or a Slack message after the grace
              // period or the cap already ended its reply. The running turn
              // ends `sandbox-terminated`, and a continuation just stops.
              // channel-web's re-POST after a skill Connect waits for a running
              // reply to end first, and sends nothing if it outlasts the wait
              // (TASK-1150). (The routine-turn and mode-change reasons fire
              // only on an idle session, see above. A routine turn routed into
              // a busy session that's marked still retires it, for the mark.)
              //
              // TASK-612: same treatment when the session's system prompt
              // predates a change to something it carries (TASK-989: the
              // agent's identity, soul, Instructions or first-run state). The
              // fresh spawn re-reads the identity, re-runs the system-prompt
              // contributions and resumes the conversation.
              //
              // TASK-806: and when a connector skipped at spawn (never signed
              // in) has been signed in since. The fresh spawn folds it.
              //
              // TASK-783: and when its credential rotation failed. The fresh
              // open re-resolves every ref and names a dead connector.
              // TASK-860: likewise when the routing-time re-resolve failed.
              //
              // TASK-811: and when a connector was attached to or detached from
              // the agent mid-chat. The fresh spawn folds the new set.
              //
              // Slice 6: and on a ROUTINE turn, when the session is idle (see
              // routineRetire above).
              //
              // TASK-833: and when a connector it folded was deleted or edited.
              // Its proxy session is closed below (TASK-871: directly, not only
              // via terminate), so a deleted connector's key stops being
              // substituted no later than this turn.
              //
              // TASK-1266: and when its connectors couldn't be read at two
              // routed turns in a row. One failed read alone keeps it.
              //
              // §6.4(5): and when it is idle and too near its lifetime ceiling
              // for this turn's limit (see lifetimeShort above).
              //
              // Dev services on demand: and when it is idle and its folded
              // service set isn't the conversation's (see serviceSetChanged).
              //
              // TASK-1091: and when it is idle and was spawned for another turn
              // mode (see modeChanged above). The fresh spawn writes this
              // turn's source and audience onto its own session record.
              ctx.logger.info('stale_session_respawn', {
                sessionId: candidate,
                reason: modeChanged
                  ? 'turn-mode-changed'
                  : routineRetire
                    ? 'routine-turn'
                    : lifetimeShort
                      ? 'sandbox-lifetime-short'
                      : hostSessionMissing
                        ? 'host-session-lost'
                        : serviceSetChanged
                          ? 'service-set-changed'
                          : skillsDirty
                            ? 'skills-changed'
                            : augmentStale
                              ? 'system-prompt-augment-changed'
                              : rotationFailed
                                ? 'credential-rotation-failed'
                                : connectorsChanged
                                  ? 'connectors-changed'
                                  : 'connector-signed-in',
              });
              // The channel has already bound this request to the conversation.
              // Move that binding before terminating the old session: its
              // subscriber clears rows still bound to that session, which
              // would otherwise make the new SSE request 404 during startup.
              await bus.call<ConversationsBindSessionInput, ConversationsBindSessionOutput>(
                'conversations:bind-session', ctx, {
                  conversationId: ctx.conversationId,
                  sessionId: ctx.sessionId,
                  reqId: ctx.reqId,
                  runnerType: agent.runner,
                },
              );
              rowSessionSeen = ctx.sessionId;
              respawnSessions.delete(candidate);
              augmentGenBySession.delete(candidate);
              // NOT spawnModeBySession: the old session stays alive across the
              // awaits below, and a turn that read the conversation row before
              // the rebind above can still route into it. Its mode must stay
              // known (a record-less session serves default turns) until the
              // terminate resolves.
              skippedConnectorRefsBySession.delete(candidate);
              skippedConnectorsBySession.delete(candidate);
              rotationFailedSessions.delete(candidate);
              forgetSessionConnectors(candidate);
              forgetSessionServices(candidate);
              // TASK-871 — revoke the retired session's credentials HERE, not
              // via terminate. A warm session's proxy close is otherwise
              // deferred to `handle.exited`; if session:terminate throws (or
              // hangs) and the runner survives, that never fires and the proxy
              // keeps substituting the OLD key until the idle reaper. Closing
              // first means a hung terminate cannot delay it either. The close
              // is idempotent, so the later `handle.exited` close is a no-op.
              // Usually nothing of the old session is in flight here; a turn
              // it is still running (see the B3 note above) is retired with it.
              // TASK-878 — the wait is bounded: a close that hangs is logged
              // and we terminate + respawn anyway (the close keeps running).
              if (bus.hasService('proxy:close-session')) {
                await closeProxySession(ctx, candidate, 'retire');
              }
              try {
                await bus.call('session:terminate', ctx, { sessionId: candidate });
                // Gone: drop its mode now (the session:terminate subscriber
                // also does, but returns early for a session with no waiters).
                spawnModeBySession.delete(candidate);
              } catch (err) {
                // The runner may have survived, so keep the mode: a turn that
                // still reaches it is judged against what it really is. Its
                // handle.exited cleanup drops the entry when it does exit.
                ctx.logger.warn('respawn_terminate_failed', {
                  sessionId: candidate,
                  err: err instanceof Error ? err.message : String(err),
                });
              }
              // routedSessionId stays null → fresh-spawn path below.
            } else {
              routedSessionId = candidate;
            }
          }
          // else: stale pointer (sandbox torn down without clearing the
          // row, or session:terminate subscriber not yet observed). Fall
          // through to fresh-sandbox spawn.
        }
      } catch (err) {
        // not-found → fall through to fresh spawn. Anything else, log
        // and fall through too — J6 routing is best-effort; if the
        // lookup itself blows up we'd rather degrade by opening a fresh
        // sandbox than abort the chat.
        ctx.logger.warn('conversation_route_lookup_failed', {
          conversationId: ctx.conversationId,
          err: err instanceof Error ? err : new Error(String(err)),
        });
      }
    }

    // TASK-1091 — this conversation's live session is busy with a turn of
    // another mode (decided above). The turn ends here, before anything is
    // queued, spawned or terminated, and it is the one terminated exit that
    // fires NEITHER chat:turn-error NOR chat:end: it never ran, and those two
    // would end the turn that IS running. Their subscribers key off the
    // conversation, the agent or the session, not this request: @ax/memory's
    // incremental scheduler would run its final pass for the conversation
    // (dropping the running turn's idle timer), @ax/agent-activity would
    // clear the agent's "right now", @ax/conversations would save an error
    // card into the thread, @ax/usage-limits would bill the assumed cost of a
    // turn that never ran, and our own chat:end subscriber, finding no waiter
    // for this reqId, would end the session's oldest one (the running turn)
    // when this ctx carries the live session's id.
    //
    // So the returned outcome is the ONLY signal, and only a caller that reads
    // it may reach this. channel-web dispatches fire-and-forget and waits on
    // chat:turn-error, but its turns are always the default mode, so it never
    // meets a session of another mode.
    //
    // It is not free. By this line the refused turn has already cost three
    // things, all reachable only by a channel that mixes modes in one
    // conversation:
    //  1. A turn of usage. chat:start ran, and @ax/usage-limits' admission
    //     counted it in the user's hourly `turns` bucket, which the per-hour
    //     turn limit reads. (Its assumed cost is never billed: no chat:end.)
    //  2. An unanswered message. persistUserDisplayTurn (above) saved it to
    //     the thread's display log, and nothing will answer it. A retry saves
    //     it again.
    //  3. The running turn's activity line. @ax/agent-activity's chat:start
    //     replaced the agent's "right now" (start time, trigger, current
    //     tool) with this turn's, and this reqId never gets a turn-end, so the
    //     line reads Working until the session's chat:end, an idle window
    //     after the running turn finishes.
    // Deciding "busy" before chat:start would avoid all three, but it needs
    // the conversation's live session, so the lookup (conversations:get +
    // session:is-alive) would have to run ahead of the gates. A second,
    // earlier lookup can be overtaken (a turn of another mode starts between
    // it and this routing), so this refusal and its costs would stay for that
    // race. Moving the one lookup there instead makes every routed turn act on
    // an alive/busy answer that is older by chat:start, agents:resolve and the
    // save. Neither is worth it before a mixed-mode channel exists.
    //
    // TASK-1094, the first caller that can reach this, must serialize its
    // turns per conversation, and on conversation:busy tell the room the agent
    // is busy and back off. Never a hot retry: each one pays all three again.
    if (busyInOtherMode) {
      return { kind: 'terminated', reason: 'conversation:busy' };
    }

    if (routedSessionId !== null) {
      // ----- Route into existing live sandbox session -----
      //
      // J6: the runner is already running. We only need to:
      //   1. Bind reqId on the conversation row (active_session_id stays
      //      the same, active_req_id updates so the SSE handler at Task 7
      //      can locate the in-flight stream by reqId).
      //   2. Register a waiter on the live sessionId.
      //   3. Enqueue the user message into the existing inbox.
      //   4. Wait for the runner to emit chat:turn-end (and chat:end on
      //      one-shot teardown).
      //
      // We do NOT call sandbox:open-session, do NOT call session:create,
      // and do NOT register a NEW handle.exited watcher — the existing
      // sandbox's lifecycle is owned by whoever opened it originally.
      const sessionId = routedSessionId;

      // Turn starting on a warm session: cancel any pending idle reap,
      // including one still reading the conversation's row (TASK-1150: the
      // generation bump drops it when its read returns), and start the row
      // check's hold over. It is re-armed on this turn's chat:turn-end. That
      // includes a deleted-connector reap a turn end armed, when this turn's
      // routing read the session before the delete landed: that turn end
      // closed the proxy session itself, so this turn runs without the key.
      // (Narrow race: if the idle timer already fired and queued a cancel
      // during its grace window, that cancel is in the inbox FIFO ahead of
      // this message; the runner exits, this turn resolves terminated, and the
      // next turn re-spawns fresh. Accepted for the simplest single-user
      // slice.)
      if (keepAlive) {
        clearReapTimers(sessionId);
        resetReapHold(sessionId);
        // §6.2 — the reaper after this turn follows the agent's settings now.
        const entry = warmSessions.get(sessionId);
        if (entry !== undefined) {
          entry.idleMs = limits.idleMs;
          entry.reapHoldMs = limits.reapHoldMs;
        }
      }

      // (1) Bind reqId on the conversation row. ctx.conversationId is
      //     known non-undefined here because we entered this branch.
      try {
        await bus.call<
          ConversationsBindSessionInput,
          ConversationsBindSessionOutput
        >('conversations:bind-session', ctx, {
          conversationId: ctx.conversationId!,
          sessionId,
          reqId: ctx.reqId,
          // Record WHICH runner is about to serve this turn. The row's
          // `runner_type` is refreshed on every bind rather than frozen at
          // create, because an agent's runner can be switched at any time and
          // that switch demotes the next turn to a fresh session, REPLACING
          // the stored transcript with the new runner's format. A frozen
          // value would be wrong exactly when someone looked at it.
          runnerType: agent.runner,
        });
      } catch (err) {
        // bind-session failures shouldn't be fatal — the row may have
        // been deleted between the lookup and now (rare race). Log and
        // proceed: the chat still completes; just the SSE-by-reqId
        // lookup may miss. Audit-log subscribers see chat:end normally.
        ctx.logger.warn('conversation_bind_failed_routed', {
          conversationId: ctx.conversationId,
          sessionId,
          err: err instanceof Error ? err : new Error(String(err)),
        });
      }

      // (2) Register the waiter BEFORE enqueueing — the runner may emit
      //     chat:turn-end almost immediately on a fast model. Keyed by
      //     ctx.reqId (J9, unique per agent:invoke) — see waitersByReqId
      //     declaration for the rationale.
      const deferred = newDeferred<AgentOutcome>();
      registerWaiter(sessionId, ctx.reqId, deferred);

      // Slice 6 — a ROUTINE turn routed here queued into a BUSY session (an
      // idle one is retired above). It assembles nothing, but the session's
      // tools were fixed at spawn, so what that spawn went without is exactly
      // what this run goes without: announce it under THIS turn's reqId, the
      // same bounded, isolated, awaited fire as the spawn path. Nothing
      // skipped at spawn → nothing fired, as for a fresh spawn. AFTER
      // registerWaiter, so this turn already counts as busy while the fire is
      // awaited (a third fire can't see the session idle and retire it), and
      // BEFORE queue-work, so a subscriber has seen it before the turn ends.
      // Routine-only feature (`=== 'routine'`): only routines record skips.
      const spawnSkips = ctx.source === 'routine' ? skippedConnectorsBySession.get(sessionId) : undefined;
      if (spawnSkips !== undefined && spawnSkips.length > 0) {
        try {
          await fireChatEvent<ConnectorsSkippedPayload>('chat:connectors-skipped', ctx, {
            reqId: ctx.reqId,
            connectors: spawnSkips.map((c) => ({ ...c })),
          });
        } catch (err) {
          ctx.logger.warn('chat_connectors_skipped_fire_failed', {
            name: err instanceof Error ? err.name : 'unknown',
          });
        }
      }

      // (3) Enqueue the user message.
      try {
        await bus.call<SessionQueueWorkInput, SessionQueueWorkOutput>(
          'session:queue-work',
          ctx,
          {
            sessionId,
            entry: {
              type: 'user-message',
              payload: input.message,
              reqId: ctx.reqId,
            },
          },
        );
      } catch (err) {
        unregisterWaiter(sessionId, ctx.reqId);
        const outcome: AgentOutcome = {
          kind: 'terminated',
          reason: 'queue-work-failed',
          error: err,
        };
        // F2b — surface on the SSE (waiter already unregistered above, so
        // onChatEnd skips it; original ctx.reqId → SSE matches by reqId).
        await fireTurnError(ctx, ctx.reqId, outcome.reason);
        await fireChatEvent('chat:end', ctx, { outcome });
        return outcome;
      }
      // TASK-688 — the message is in the inbox; a Stop that arrived while it
      // was being queued goes in right behind it.
      await afterUserMessageQueued(ctx, sessionId);

      // (4) Wait for the runner. If the sandbox dies mid-turn (the pod
      //     ceiling, an eviction, a retire), the turn ends at once (R19), not
      //     at a turn limit that may be two hours off: on session:terminate
      //     (reason `sandbox-terminated`, as the UI has always been told), or
      //     on the warm handle's exit when this host opened the session (the
      //     fresh path's reason, classifyRunnerExit). Either way the
      //     terminated outcome goes out below as one turn-error and the one
      //     chat:end, and the `finally` clears the timer and the rotation.
      //     Also, session:terminate makes the conversations subscriber clear
      //     active_session_id, so the next agent:invoke routes to fresh.
      let resolvedByChatEndSubscriber = true;
      const endOnSessionGone = (reason: string): void => {
        if (deferred.settled) return;
        resolvedByChatEndSubscriber = false;
        deferred.resolve({ kind: 'terminated', reason });
      };
      // R30 — the sandbox this wait is on. Another request's service restart
      // in this sandbox may move it to the new one (MovableWait); '' while it
      // is between the two.
      let waitSessionId = sessionId;
      const watchSession = (sid: string): (() => void) => {
        warmSessions.get(sid)?.handle.exited
          .then((info) => {
            if (deferred.settled || waitSessionId !== sid) return;
            const reason = classifyRunnerExit(info);
            ctx.logger.warn('runner_exit_before_chat_end', { reason, ...runnerExitLogFields(info) });
            endOnSessionGone(reason);
          })
          .catch(() => undefined);
        return onRoutedSessionEnd(sid, () => endOnSessionGone('sandbox-terminated'));
      };
      let stopWatchingSessionEnd = watchSession(sessionId);
      // The turn limit counts the request's time in every sandbox it runs in
      // (turnTimeLeftMs). While a service restart moves this wait (`detach`,
      // then `attach`), its timer is off and its clock stands still
      // (TASK-1245); `attach` arms it again with what is left.
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      const armTurnTimer = (): void => {
        const handle = setTimeout(() => {
          deferred.reject(new ChatTimeoutError(limits.turnMs));
        }, turnTimeLeftMs(ctx.reqId, limits.turnMs));
        handle.unref?.();
        timeoutHandle = handle;
      };
      armTurnTimer();
      let stopMidTurnRotation = startMidTurnRotation(ctx, sessionId);
      movableWaits.set(ctx.reqId, {
        message: input.message,
        detach: () => {
          clearTimeout(timeoutHandle);
          pauseTurnClock(ctx.reqId);
          stopWatchingSessionEnd();
          stopMidTurnRotation();
          unregisterWaiter(waitSessionId, ctx.reqId);
          waitSessionId = '';
        },
        attach: (newSessionId) => {
          if (deferred.settled) return false;
          waitSessionId = newSessionId;
          registerWaiter(newSessionId, ctx.reqId, deferred);
          stopWatchingSessionEnd = watchSession(newSessionId);
          stopMidTurnRotation = startMidTurnRotation(ctx, newSessionId);
          armTurnTimer();
          return true;
        },
        settle: () => {
          if (!deferred.settled) deferred.resolve({ kind: 'complete', messages: [] });
        },
        end: endOnSessionGone,
      });

      let outcome: AgentOutcome;
      try {
        outcome = await deferred.promise;
      } catch (err) {
        resolvedByChatEndSubscriber = false;
        outcome = {
          kind: 'terminated',
          reason: err instanceof ChatTimeoutError ? 'chat-run-timeout' : 'chat-run-error',
          error: err,
        };
      } finally {
        movableWaits.delete(ctx.reqId);
        clearTimeout(timeoutHandle);
        stopMidTurnRotation();
        stopWatchingSessionEnd();
        if (waitSessionId !== '') unregisterWaiter(waitSessionId, ctx.reqId);
      }

      if (!resolvedByChatEndSubscriber) {
        // Fault A — surface the abnormal end on the SSE (e.g. the routed
        // turn timed out waiting for a runner that wedged). session:terminate
        // covers the prompt pod-death case; this covers the timeout/error
        // case where no session:terminate fires.
        if (outcome.kind === 'terminated') {
          await fireTurnError(ctx, ctx.reqId, outcome.reason);
        }
        await fireChatEvent('chat:end', ctx, { outcome });
      }
      // TASK-1127 — a skill grant flagged this turn but couldn't mark the
      // session it runs on (belt and braces: since TASK-1150 a grant whose
      // read fails marks the conversation's warm sessions itself). Mark it
      // now: its next turn restarts it.
      if (waitSessionId !== '') markIfSkillGrantFlagged(ctx, waitSessionId);
      // No handle.kill() — we did not open this sandbox.
      return outcome;
    }

    // The system prompt's inputs: the agent's identity (TASK-989), then the
    // system-prompt contributions (W1). Fresh-spawn path only: a routed
    // agent:invoke reuses an existing live sandbox whose prompt inputs were
    // baked into the runner at first spawn, and the runner never reloads them.
    // The prompt is never changed under a running runner. When something it
    // carries changes (`system-prompt:augment-changed`, TASK-612 — @ax/agents
    // fires it on every saved identity, soul or Instructions write and on a
    // completed first-run setup), the routing above retires the session at its
    // next turn and this path runs again, so the change reaches the agent's
    // next message.
    //
    // Snapshot the agent's generation BEFORE the identity read and the augment
    // calls: a change that lands while either is in flight is then newer than
    // this spawn, and the next turn re-spawns instead of keeping a prompt that
    // missed it. Recorded into `augmentGenBySession` only once the sandbox has
    // opened, so a spawn that fails early leaves no entry behind.
    const augmentGenAtSpawn = augmentGenByAgent.get(ctx.agentId) ?? 0;

    // TASK-989 — the agent's identity, soul, people's Instructions and
    // first-run state, read from @ax/agents and frozen into
    // `agentConfig.identity`; the runner composes the prompt from it. The host
    // decides bootstrap mode here, once: the first-run setup is pending AND a
    // person with access is present (`isAttendedTurn`) AND they may change who
    // the agent is (`mayChangeIdentity`, TASK-1248: any member of a team
    // agent, or one of a personal agent's owners). An unattended run —
    // `ctx.source` `'routine'` (routines and task check-ins) or `'external'`
    // (TASK-1091: the person present has no access to the agent), both stamped
    // host-side only — never bootstraps, and still gets the Instructions; nor
    // does the turn of someone a personal agent is only shared with. The
    // identity tools the session is offered follow from the same facts
    // (identityToolScope, applied after the tool-policy denies below).
    //
    // A failed read — a throw, or a reply that isn't three texts and a known
    // first-run state — ENDS THE TURN, unlike an augment provider's failure: a
    // turn that ran without the people's Instructions is the worst outcome
    // here, not a degradation. It ends before any proxy or sandbox session
    // opens, with a `system-prompt:` reason (a pre-assembly refusal, like the
    // landed veto below). Without the hook (a preset with no identity store)
    // there is no identity and no scope change: the runner composes normal
    // mode with the display-name line.
    const attended = isAttendedTurn(ctx);
    // TASK-1248 — UX only: @ax/agents' identity hooks refuse a non-owner's
    // write on a personal agent themselves. `isOwner` is resolve's answer for
    // this turn's person; `!== false` keeps today's behaviour for an answer
    // without the field. A team agent has no owners: any member may.
    const mayChangeIdentity = agent.visibility === 'team' || agent.isOwner !== false;
    if (bus.hasService(AGENTS_IDENTITY_GET_HOOK)) {
      let read: AgentIdentityAtSpawn | null = null;
      try {
        read = parseIdentityAtSpawn(
          await bus.call<AgentsIdentityGetInput, unknown>(AGENTS_IDENTITY_GET_HOOK, ctx, {
            agentId: ctx.agentId,
          }),
        );
        if (read === null) {
          ctx.logger.warn('agent_identity_read_failed', {
            agentId: ctx.agentId,
            name: 'invalid-reply',
          });
        }
      } catch (err) {
        // Name/code only — never the message, never any identity text.
        ctx.logger.warn('agent_identity_read_failed', {
          agentId: ctx.agentId,
          ...errorLogFields(err),
        });
      }
      if (read === null) {
        const outcome: AgentOutcome = {
          kind: 'terminated',
          reason: 'system-prompt:identity-unavailable',
        };
        // TASK-22 — pre-waiter early-return: surface on the SSE.
        await fireTurnError(ctx, ctx.reqId, outcome.reason);
        await fireChatEvent('chat:end', ctx, { outcome });
        return outcome;
      }
      agentConfig.identity = {
        identity: read.identity,
        soul: read.soul,
        instructions: read.instructions,
        bootstrapMode: attended && read.bootstrap === 'pending' && mayChangeIdentity,
      };
    }

    // Discovery, the per-provider steps, the required/optional failure rule
    // and section ordering live in `buildSystemPromptAugment` (see the comment
    // above it). The result lands on `agentConfig.systemPromptAugment` (its
    // own field since TASK-142; the runner prepends it on top of the prompt it
    // composes from `agentConfig.identity` in normal mode), and the `rules` and
    // `brief` bodies alone on `agentConfig.systemPromptBootstrapAugment`
    // (TASK-524), which is all the runner prepends in bootstrap mode. A failed
    // required provider leaves both at their seeded `''`.
    //
    // A provider's failure never aborts the chat: every failure is logged and
    // degrades to less (or no) augment. Surfacing it as `terminated` would
    // couple the chat's success to an auxiliary, which is the wrong shape. The
    // one way this step ends a turn is a subscriber's veto of
    // `chat:system-prompt-landed`, just below.
    const augment = await buildSystemPromptAugment(
      bus,
      ctx,
      augmentDeadlineMs,
      augmentUnknownClassLogged,
    );
    if (augment !== null) {
      // Mutate the struct's fields, not the binding: agentConfig is still a
      // const reference to the same object, frozen later on the new session.
      // Only set when non-empty so an un-augmented snapshot is unchanged.
      if (augment.normal.length > 0) {
        agentConfig.systemPromptAugment = augment.normal;
      }
      if (augment.bootstrap.length > 0) {
        agentConfig.systemPromptBootstrapAugment = augment.bootstrap;
      }
    }

    // TASK-908 — `chat:system-prompt-landed { reqId, providers }` says whose
    // contribution reached the prompt (`augment.landed`: a provider is listed
    // only if its step succeeded with a non-empty body; `[]` when a failed
    // required provider suppressed the augment), and a subscriber may veto the
    // spawn. @ax/routines refuses a task check-in whose brief isn't listed.
    //
    // Fired on every fresh spawn, HERE: before `proxy:open-session` and
    // `sandbox:open-session`, so a vetoed run never opened either and the veto
    // has nothing to close, and before connector assembly, so `system-prompt:`
    // is a pre-assembly refusal like `chat:start:` and `agent-resolve:`. Never
    // on the routed path above: a warm session's prompt was fixed at its spawn,
    // and a check-in always gets a fresh (per-fire) conversation, so it is
    // never routed.
    //
    // Bounded by `connectorsSkippedSubscriberTimeoutMs`: a subscriber past it,
    // or one that throws, is skipped by the bus and the turn goes on (for a
    // check-in, @ax/routines' turn-end belt records the missing confirmation).
    // A throw from the fire itself can't come from a subscriber (the bus
    // isolates those); it is logged and the turn goes on, as for
    // connectors-skipped, because an infrastructure fault here must not end
    // every chat.
    let landed: FireResult<SystemPromptLandedPayload> | undefined;
    try {
      landed = await fireChatEvent<SystemPromptLandedPayload>(SYSTEM_PROMPT_LANDED_HOOK, ctx, {
        reqId: ctx.reqId,
        providers: augment?.landed ?? [],
      });
    } catch (err) {
      ctx.logger.warn('chat_system_prompt_landed_fire_failed', {
        name: err instanceof Error ? err.name : 'unknown',
        // A PluginError's code is a fixed token, safe to log; never the message.
        ...(err instanceof PluginError ? { code: err.code } : {}),
      });
    }
    // TASK-22 — pre-waiter early-return: surface on the SSE so the client
    // doesn't hang (see the chat:start note above).
    if (landed?.rejected) {
      // @ax/routines keys off the `system-prompt:` prefix (a pre-assembly refusal).
      const outcome: AgentOutcome = {
        kind: 'terminated',
        reason: `system-prompt:${landed.reason}`,
      };
      await fireTurnError(ctx, ctx.reqId, outcome.reason);
      await fireChatEvent('chat:end', ctx, { outcome });
      return outcome;
    }

    // Per-tool DENY verdicts → `agentConfig.disallowedTools`. CATALOG HYGIENE
    // only: the runner hides these so the model isn't offered tools it will
    // be refused. Enforcement stays host-side on `tool:pre-call`, so every
    // failure here DEGRADES (log + no extra denies) — it must never abort the
    // session open. Same degrade-don't-abort posture as the system-prompt
    // contributions above, but a single named peer: hasService-gated, declared
    // in the manifest's `optionalCalls`.
    // Only set when non-empty so the frozen snapshot of an agent with no
    // denies is byte-identical to before.
    if (bus.hasService('tool-policy:list-agent-overrides')) {
      try {
        const out = await bus.call<
          ToolPolicyListAgentOverridesInput,
          unknown
        >('tool-policy:list-agent-overrides', ctx, { agentId: ctx.agentId });
        const denied = deniedToolKeys(out);
        if (denied.length > 0) {
          agentConfig.disallowedTools = denied;
        }
      } catch (err) {
        ctx.logger.warn('tool_policy_overrides_read_failed', {
          err: err instanceof Error ? err : new Error(String(err)),
        });
      }
    }

    // TASK-989 — the identity tools this session is offered: `update_identity`
    // when a person who may change the agent is present (TASK-1248),
    // `complete_bootstrap` only in bootstrap mode (see identityToolScope).
    // AFTER the tool-policy denies, so those stay first in `disallowedTools`
    // and a deny of an offered tool still hides it. Only when the identity
    // read above ran — `agentConfig.identity` is set exactly then — so a
    // preset with no identity store keeps today's scope.
    if (agentConfig.identity !== undefined) {
      const scoped = identityToolScope(agent, agentConfig.allowedTools, agentConfig.disallowedTools, {
        attended,
        bootstrapMode: agentConfig.identity.bootstrapMode,
        mayChangeIdentity,
      });
      agentConfig.allowedTools = scoped.allowedTools;
      if (scoped.disallowedTools !== undefined) {
        agentConfig.disallowedTools = scoped.disallowedTools;
      }
    }

    // TASK-1091/TASK-1122 — an outsider's turn (`isOutsiderTurn`) is offered
    // none of OUTSIDER_REFUSED_TOOLS (see outsiderToolScope). Last, so the tool-policy denies
    // and the identity tools keep their places in `disallowedTools`. Not
    // gated on the identity read: these tools exist whatever the identity
    // store.
    const outsiderDenies = outsiderToolScope(
      agent,
      agentConfig.allowedTools,
      agentConfig.disallowedTools,
      { external: isOutsiderTurn(ctx) },
    );
    if (outsiderDenies !== undefined) {
      agentConfig.disallowedTools = outsiderDenies;
    }

    // 4.5 — proxy:open-session. Fresh-spawn path only: a routed
    //       agent:invoke reuses an existing live sandbox whose proxy
    //       session was opened by the orchestrator that originally
    //       spawned it.
    //
    //       Phase 6 made @ax/credential-proxy mandatory. Without it there
    //       is no proxyConfig, and sandbox:open-session refuses the input
    //       (OpenSessionInputSchema requires it since TASK-838) — a generic
    //       sandbox failure is a worse error path than a structured outcome
    //       at agent:invoke time. Fail loud here.
    //
    //       I7 — `proxy:close-session` always fires once per `proxy:open-
    //       session`. We track that with `proxyOpened`; the finally below
    //       fires close exactly once when the flag is set, regardless of
    //       which exit path won. The `proxy-not-loaded` exit below runs
    //       BEFORE proxyOpened can be set — nothing to close. (Revocation
    //       paths may close a warm session's proxy session EARLY — a routing
    //       retire, TASK-871; a connector-deleted reap, TASK-877 — so the
    //       close can fire more than once; it is idempotent.)
    //
    //       Both hooks must be registered before we enable proxy mode. A
    //       skewed preset that wired only one would otherwise either open
    //       sessions it can never close (open-only) or never reach the
    //       proxy at all (close-only) — neither is recoverable at runtime.
    //       Fail loud at agent:invoke time with a structured outcome so
    //       audit-log surfaces the misconfiguration.
    const proxyOpenLoaded = bus.hasService('proxy:open-session');
    const proxyCloseLoaded = bus.hasService('proxy:close-session');
    if (proxyOpenLoaded !== proxyCloseLoaded) {
      const outcome: AgentOutcome = {
        kind: 'terminated',
        reason: 'proxy-hooks-misconfigured',
      };
      // TASK-22 — surface on the SSE BEFORE chat:end. These pre-waiter
      // early-returns run before registerWaiter below, so onChatEnd's F2b
      // fallback can't recover them (no live waiter) — without an explicit
      // fireTurnError the client would hang on "Thinking…" forever. ctx.reqId
      // is the originating agent:invoke reqId (never IPC-restamped on this
      // synchronous path), so the SSE matches the exact turn.
      await fireTurnError(ctx, ctx.reqId, outcome.reason);
      await fireChatEvent('chat:end', ctx, { outcome });
      return outcome;
    }
    if (!proxyOpenLoaded) {
      // I18 — distinct from skew-misconfigured. Phase 6 made the
      // credential-proxy mandatory; running without it would force real
      // credentials into the sandbox env, breaking I1 (the same defense
      // the open-session catch block carries). Terminate at agent:invoke
      // time with a clear outcome instead of letting the runner fail at
      // boot with MissingEnvError.
      const outcome: AgentOutcome = {
        kind: 'terminated',
        reason: 'proxy-not-loaded',
      };
      // TASK-22 — pre-waiter early-return: surface on the SSE so the client
      // doesn't hang (see the proxy-hooks-misconfigured note above).
      await fireTurnError(ctx, ctx.reqId, outcome.reason);
      await fireChatEvent('chat:end', ctx, { outcome });
      return outcome;
    }
    let proxyConfig: ProxyConfig;
    let proxyOpened = false;
    let proxyCloseDeferredToHandle = false;
    // Default the egress allowlist + credential slot from the agent's OWN
    // model ref when the agent record carries no explicit per-row entries.
    // The production agents plugin (`@ax/agents`) doesn't yet persist these
    // fields, so this branch is the live path for every real turn; without a
    // default the runner boots without an API key and crashes at
    // proxy-startup with `missing <PROVIDER>_API_KEY`.
    //
    // PR 4 changed only the CONTENT of that default — it used to be hardcoded
    // to the Anthropic pair, and is now derived from `PROVIDER_ENDPOINTS` via
    // `parseModelRef(agent.model).provider`. See the lookup a few lines below.
    //
    // Coupled defaults (all-or-nothing) — UNCHANGED by PR 4: a partially-
    // populated agent record (e.g. allowedHosts:['api.openai.com'] but no
    // requiredCredentials) used to mix and match — the OpenAI allowlist
    // would land alongside the Anthropic credential ref, either
    // over-permitting egress or breaking the agent's real provider.
    // We fall back to the derived pair only when BOTH fields are
    // missing; a partial config raises loud at agent:invoke time as
    // a structured outcome rather than at proxy-startup with a stale
    // credential map.
    const allowedHostsMissing = agent.allowedHosts === undefined;
    const requiredCredsMissing = agent.requiredCredentials === undefined;
    if (allowedHostsMissing !== requiredCredsMissing) {
      const outcome: AgentOutcome = {
        kind: 'terminated',
        reason: 'agent-proxy-config-incomplete',
      };
      // TASK-22 — pre-waiter early-return: surface on the SSE so the client
      // doesn't hang (see the proxy-hooks-misconfigured note above).
      await fireTurnError(ctx, ctx.reqId, outcome.reason);
      await fireChatEvent('chat:end', ctx, { outcome });
      return outcome;
    }
    const useProviderDefaults = allowedHostsMissing; // and therefore both

    // PR 4 — the model-derived default pair. `agent.model` is a
    // `provider/model-id` ref (@ax/agents validates the shape at write time);
    // its provider segment picks the row in @ax/core's PROVIDER_ENDPOINTS,
    // which is the SAME table the in-sandbox runner reads to choose a base
    // URL. Host and runner therefore can't drift about which host this turn
    // needs to reach.
    //
    // A miss — unregistered provider, or a `model` that predates the
    // `provider/` convention and won't parse — TERMINATES the turn. It must
    // never fall back to Anthropic: that would silently run the agent against
    // a provider the operator did not select AND hand the sandbox an
    // `api.anthropic.com` egress grant plus a real Anthropic key it was never
    // configured for. Fail loud, at the same point in the sequence as the
    // agent-proxy-config-incomplete return above — before any proxy or sandbox
    // session exists, so there is nothing to close.
    let providerDefaults:
      | {
          allowlist: string[];
          credentials: Record<string, ProxyCredentialEntry>;
        }
      | undefined;
    if (useProviderDefaults) {
      let endpoint;
      try {
        endpoint = providerEndpointFor(parseModelRef(agent.model).provider);
      } catch {
        // parseModelRef rejects empty / whitespace-bearing / slash-less refs.
        // Same outcome as an unknown provider — we have no endpoint either way.
        endpoint = undefined;
      }
      if (endpoint === undefined) {
        const outcome: AgentOutcome = {
          kind: 'terminated',
          reason: 'agent-model-provider-unknown',
        };
        // TASK-22 — pre-waiter early-return: surface on the SSE so the client
        // doesn't hang (see the proxy-hooks-misconfigured note above). Coarse
        // reason only; the offending model ref stays in host logs.
        ctx.logger.warn('agent_model_provider_unknown', { model: agent.model });
        await fireTurnError(ctx, ctx.reqId, outcome.reason);
        await fireChatEvent('chat:end', ctx, { outcome });
        return outcome;
      }
      providerDefaults = {
        allowlist: [endpoint.egressHost],
        credentials: {
          // TASK-687 — the provider key is bound to its provider's egress host
          // and nothing else. `endpoint` comes from the trusted PROVIDER_ENDPOINTS
          // table in @ax/core (code, not a store row), so this binding can't be
          // widened by a host grant / proxy:add-host / model output.
          [endpoint.credentialEnvVar]: {
            ref: endpoint.credentialRef,
            kind: 'api-key',
            allowedHosts: [endpoint.egressHost],
            // TASK-715 — and metered: this is the operator's model key, which
            // sandbox code can drive as freely as the runner can. The proxy
            // splices it only into these requests and counts what they use.
            metered: { requests: [...endpoint.inferenceRequests] },
          },
        },
      };
    }

    // Phase 1 (skill-install): resolve installed skills attached to this agent
    // and union their declared allowedHosts + credentialBindings into the
    // proxy open-session call. Skills are the v1 primary path by which an
    // agent gains access to a new credentialed host; see
    // docs/plans/2026-05-17-skill-install-workflow-design.md.
    let resolvedSkills: ResolvedSkillForOrch[] = [];

    // TASK-33 — per-user skill attachments: a self-serve layer above the
    // admin-managed agent-global attachments, fetched per (user, agent).
    // Union precedence is per-user > agent-global > default-attached. Gated by
    // hasService (same convention as skills:resolve / skills:list-defaults —
    // conditionally called, NOT declared in the manifest): stripped presets
    // without @ax/skills no-op.
    //
    // This read is CREDENTIAL-BEARING: it decides which credential refs reach
    // proxy:open-session and the per-user > agent-global precedence on slot
    // collision. So a throw FAILS CLOSED (terminate the turn), matching the
    // skills:resolve precedent below — NOT the skills:list-defaults fail-open
    // path (defaults are instruction-only and can't carry credentials). Failing
    // open here could silently spawn the session with the agent-global ref for a
    // slot the user activated a per-user override on — a credential the user
    // never chose for their session. (Codex P1.)
    let userAttachments: Array<{
      skillId: string;
      credentialBindings: Record<string, string>;
    }> = [];
    if (bus.hasService('skills:list-user-attachments')) {
      try {
        const r = await bus.call<
          SkillsListUserAttachmentsInput,
          SkillsListUserAttachmentsOutput
        >('skills:list-user-attachments', ctx, {
          userId: ctx.userId,
          agentId: agent.id,
        });
        userAttachments = r.attachments;
      } catch (err) {
        const outcome: AgentOutcome = {
          kind: 'terminated',
          reason: 'user-attachments-failed',
          error: err,
        };
        // TASK-22 — pre-waiter early-return: surface on the SSE so the client
        // doesn't hang (coarse `reason` only; the raw `err` stays on the audit
        // chat:end outcome — same pattern as skill-resolve-failed below).
        await fireTurnError(ctx, ctx.reqId, outcome.reason);
        await fireChatEvent('chat:end', ctx, { outcome });
        return outcome;
      }
    }

    // Per-user wins over agent-global on skill-id collision: drop any
    // agent-global attachment whose skillId a per-user attachment already
    // covers, then list per-user FIRST so the credential/host merge loop below
    // resolves it as the slot owner. The downstream resolve + credential loop +
    // defaults filter all key off this single `attachments` list unchanged, so
    // the three-source union and per-user-binding-wins precedence fall out here.
    const userAttachedSkillIds = new Set(userAttachments.map((a) => a.skillId));
    const attachments = [
      ...userAttachments,
      ...(agent.skillAttachments ?? []).filter(
        (a) => !userAttachedSkillIds.has(a.skillId),
      ),
    ];
    if (attachments.length > 0 && bus.hasService('skills:resolve')) {
      try {
        const r = await bus.call<SkillsResolveInput, SkillsResolveOutput>(
          'skills:resolve', ctx, { skillIds: attachments.map((a) => a.skillId), ownerUserId: ctx.userId },
        );
        resolvedSkills = r.skills;
      } catch (err) {
        const outcome: AgentOutcome = {
          kind: 'terminated',
          reason: 'skill-resolve-failed',
          error: err,
        };
        // TASK-22 — pre-waiter early-return: surface on the SSE so the client
        // doesn't hang (see the proxy-hooks-misconfigured note above). Only the
        // coarse `reason` crosses to the client; the raw `err` stays on the
        // audit chat:end outcome.
        await fireTurnError(ctx, ctx.reqId, outcome.reason);
        await fireChatEvent('chat:end', ctx, { outcome });
        return outcome;
      }
    }

    // Build the union allowlist + credentials, starting from agent defaults.
    // PR 4 — `providerDefaults` is set iff `useProviderDefaults` (both agent-row
    // fields absent); the unknown-provider return above guarantees it is
    // populated by the time we get here.
    const baseAllowSet = providerDefaults
      ? new Set<string>(providerDefaults.allowlist)
      : new Set<string>(agent.allowedHosts ?? []);
    //
    // TASK-687 — every entry carries its credential BINDING (`allowedHosts`).
    // Provider-default path: the provider's own egress host (set above from the
    // PROVIDER_ENDPOINTS table). Explicit agent-row path: the agent row's
    // `allowedHosts`, stamped here by the orchestrator (placed AFTER the entry
    // spread, so a stray `allowedHosts` on an `agent.requiredCredentials` entry
    // can never override it). Only the CLI dev-agents-stub produces this
    // explicit shape; production @ax/agents returns neither field, so it always
    // takes the provider-default path.
    const baseCreds: Record<string, ProxyCredentialEntry> =
      providerDefaults
        ? { ...providerDefaults.credentials }
        : Object.fromEntries(
            Object.entries(agent.requiredCredentials ?? {}).map(([envName, cred]) => [
              envName,
              { ...cred, allowedHosts: [...(agent.allowedHosts ?? [])] },
            ]),
          );

    // TASK-86 — the bare env-var names a TRUSTED source owns (agent defaults).
    // These ALWAYS win the sandbox flat-env stamp; a skill can never overwrite
    // them. Skill slots are namespaced (`skill:<id>:<slot>`) so they coexist in
    // the host-side credential map instead of fatally colliding.
    const trustedBareNames = new Set<string>(Object.keys(baseCreds));

    // Track slot ownership (now keyed by the NAMESPACED env name for skill slots,
    // the bare name for trusted base creds) — diagnostic / idempotence, and
    // (TASK-783) how a failed proxy:open-session is attributed to the
    // connector that owns the credential it failed on.
    const slotOwners = new Map<string, string>(
      [...trustedBareNames].map((slot) => [slot, AGENT_SLOT_OWNER]),
    );

    // TASK-86 — ordered (highest precedence first) skill-slot descriptors driving
    // the namespaced→bare env projection. Connector slots (folded below) append
    // after the agent defaults, so the FIRST writer of a shared bare name wins
    // the flat-env stamp.
    //
    // TASK-100 — a skill manifest declares NO capabilities (hosts / credentials /
    // mcp / packages), so an attachment no longer folds any reach here: a skill's
    // reach is the connectors it references, folded through foldConnectorCaps
    // below (the skill→connector bridge). The attachment still records WHICH skill
    // is materialized (the union below); it carries no credential bindings.
    const skillSlotEnvNames: Array<{ envName: string; bareSlot: string }> = [];

    const unionedCreds = baseCreds;

    // 2026-05-19 defaults — union admin-curated default skills into the
    // installedSkills set. Soft-coupled via hasService: stripped presets
    // without @ax/skills no-op (I-S6). Throws are non-fatal (I-S5) — log
    // + treat as empty; the session still opens. Explicit attachments win
    // on id collision (I-S4) — we filter defaults by ids already present
    // in resolvedSkills.
    //
    // Phase 3 — self-authored workspace drafts are the highest-precedence
    // discovery source (the agent's own current authoring wins over a stale
    // catalog/default of the same id). Instruction-only here (empty caps; lazy
    // approval is Phase 4), so a throw FAILS OPEN — fewer skills, never wider
    // reach (same posture as skills:list-defaults below).
    let authoredDraftSkills: AuthoredResolvedSkillForOrch[] = [];
    if (bus.hasService('agents:resolve-authored-skills')) {
      try {
        const r = await bus.call<
          { ownerUserId: string; agentId: string },
          AgentsResolveAuthoredSkillsOutput
        >('agents:resolve-authored-skills', ctx, { ownerUserId: ctx.userId, agentId: agent.id });
        authoredDraftSkills = r.skills;
      } catch (err) {
        ctx.logger.warn('resolve_authored_skills_failed', {
          error: err instanceof Error ? err.message : String(err),
        });
        authoredDraftSkills = [];
      }
    }

    // §D3 "no bytes project, no caps inject" (TASK-76). A `pending` authored
    // skill — one whose declared caps a human hasn't approved yet — must
    // contribute NOTHING to this spawn: not its SKILL.md body, not its
    // name/description in context. Only `active` skills materialize. A projection
    // that predates the `status` field (back-compat) defaults to active.
    //
    // TASK-100 — a skill declares no capabilities, so there is no per-skill cap
    // fold or per-skill slot append here: an authored skill's reach is the
    // connectors it references, folded through the SINGLE foldConnectorCaps path
    // below (the skill→connector bridge) like every other skill's connectors.
    const activeAuthoredDraftSkills = authoredDraftSkills.filter(
      (s) => (s.status ?? 'active') === 'active',
    );

    let defaultSkillsForUnion: ResolvedSkillForOrch[] = [];
    if (bus.hasService('skills:list-defaults')) {
      try {
        const r = await bus.call<
          { ownerUserId?: string },
          { skills: ResolvedSkillForOrch[] }
        >('skills:list-defaults', ctx, { ownerUserId: ctx.userId });
        defaultSkillsForUnion = r.skills;
      } catch (err) {
        // Matches the existing `ctx.logger.warn(event, fields)` convention in
        // this file (see e.g. proxy_close_session_failed).
        ctx.logger.warn('skills_list_defaults_failed', {
          error: err instanceof Error ? err.message : String(err),
        });
        defaultSkillsForUnion = [];
      }
    }
    // §D3 (TASK-76): only ACTIVE authored skills enter the union (and therefore
    // shadow same-id attachments). A `pending` draft must project nothing — and
    // it must NOT suppress an explicit/default skill of the same id either (else
    // an unapproved draft would blank out a real attachment), so the shadow set
    // is the ACTIVE ids, not the full authored list.
    const authoredIds = new Set(activeAuthoredDraftSkills.map((s) => s.id));
    // Union construction order: authored drafts (highest) → explicit
    // attachments → defaults → builtins (lowest). De-duped by id so the
    // higher-precedence entry wins.
    //
    // M2 — shadowed-id caps note: when an authored draft shares an id with
    // an explicit/global attachment, the DRAFT wins this union (the model
    // reads the draft's SKILL.md body) but creds/hosts are still wired from
    // the attachment's resolved capabilities (the credential loop above keys
    // off `resolvedSkills` / `attachments`, independent of `unionedSkills`).
    // So this union decides only which instruction BODY the model sees
    // (precedence). Egress hosts/creds are separate: an authored draft's
    // APPROVED caps were already folded into baseAllowSet/baseCreds by
    // foldAuthoredSkillCaps (PC-1, just above), so its egress is live
    // regardless of what shadows its body here.
    const withAuthored = [
      ...activeAuthoredDraftSkills,
      ...resolvedSkills.filter((s) => !authoredIds.has(s.id)),
    ];
    const explicitIds = new Set(withAuthored.map((s) => s.id));
    const withDefaults = [
      ...withAuthored,
      ...defaultSkillsForUnion.filter((s) => !explicitIds.has(s.id)),
    ];
    const presentIds = new Set(withDefaults.map((s) => s.id));
    const unionedSkills = [
      ...withDefaults,
      ...(config.builtinSkills ?? []).filter((s) => !presentIds.has(s.id)),
    ];

    // TASK-97/107/739 — CONNECTOR union. Resolve the agent's effective connector
    // set via connectors:list-effective (the agent's per-agent ATTACHMENTS ∪
    // the owner's legacy connectors, minus the agent's EXCLUSIONS) and fold each
    // connector's Capabilities through the SAME materialization path skills use: hosts → baseAllowSet, credential slots →
    // baseCreds (namespaced `connector:<id>:<slot>`), packages → the registry
    // auto-allow below, mcpServers → installed-skill entries (synthetic SKILL.md +
    // per-dir `.mcp.json`). Deduped against skill caps: hosts via the shared Set,
    // slots via the per-subject namespace. NON-FATAL throughout — a connector
    // resolve failure yields fewer connectors, never terminates (connectors are
    // additive reach). TASK-107 — the per-agent attachment ids (the agent row's
    // `connector_attachments` store, replacing TASK-98's `mcpConfigIds` stopgap)
    // and exclusions are forwarded; an agent row predating a column reads [].
    // TASK-1234 — a holder object, not a `let`, so the closure's write isn't narrowed away.
    const connectorRead = { failed: false };
    const effectiveConnectors = await resolveEffectiveConnectors(
      bus,
      ctx,
      agent.connectorAttachments ?? [],
      agent.connectorExclusions ?? [],
      () => { connectorRead.failed = true; },
    );

    // TASK-111 — the skill→connector cap-resolution bridge. A skill declares the
    // connectors it uses via its top-level `connectors[]` reference list (TASK-92);
    // until now that list was parsed + stored but never resolved into reach
    // ("dead-on-arrival"). Collect every materialized skill's references (the FULL
    // spawn union: attachments + defaults + builtins + ACTIVE authored drafts —
    // every skill the model can see), resolve the ones the agent effective set
    // didn't already fold, and append them so the SINGLE foldConnectorCaps call
    // below folds skill-referenced connectors through the EXACT SAME path. No
    // second materialization path (invariant #4). Deduped by id against the
    // effective set. NON-FATAL (a resolve failure skips that connector).
    //
    // The skill's OWN `capabilities` block stays authoritative + materializes in
    // parallel during the half-wired window (TASK-100 closes it) — both paths
    // work this card (invariant #3 — no half-wired).
    const skillConnectorIds = new Set<string>();
    for (const skill of unionedSkills) {
      for (const cid of skill.connectors ?? []) skillConnectorIds.add(cid);
    }
    const alreadyResolvedConnectorIds = new Set(effectiveConnectors.map((c) => c.id));
    const skillReferencedConnectors = await resolveSkillReferencedConnectors(
      bus,
      ctx,
      skillConnectorIds,
      alreadyResolvedConnectorIds,
    );
    const allConnectors = [...effectiveConnectors, ...skillReferencedConnectors];

    // TASK-754 — a connector that reached this agent without an attach (a
    // skill-referenced connector or a legacy-owned row) copies its per-tool
    // defaults now, on first sight; attached ones were copied at attach and
    // are a cached no-op here.
    // NON-FATAL (see the helper). Runs over EVERY connector, skipped ones
    // included: the copy is about the agent getting the connector, not about
    // this caller's sign-in.
    await copyConnectorDefaultsForSession(bus, ctx, allConnectors);

    // TASK-806 (owner decision A) — a connector this caller has never signed
    // in to / added a key for is SKIPPED for this session instead of failing
    // the whole turn at proxy:open-session. Skipped connectors never reach the
    // fold below, so they add no hosts, credential slots or MCP servers. Only
    // an explicit "no row" skips; a presence-read fault keeps the connector
    // (see partitionConnectorsBySignIn). A rejected refresh still has a row,
    // so it is kept and surfaces as connector-needs-reconnect below.
    //
    // Slice 6 — EXCEPT on an unattended turn (`!isAttendedTurn(ctx)`: a
    // routine, stamped host-side by routines' fire.ts, or — TASK-1091 — an
    // external turn): there nobody present can sign in again, and one expired
    // connector would fail the whole run. So such a turn also goes without a
    // connector whose sign-in needs doing again (status-batch's marker; any
    // fault keeps it, today's behaviour). On an external turn, failing would
    // also show the owner's connector state to someone without access.
    // An interactive chat keeps failing with connector-needs-reconnect: that
    // error is what tells the person to sign in again. (@ax/decisions' replay
    // also stamps source:'routine', but it calls `tool:execute:<name>` directly
    // and never reaches agent:invoke, so it never gets here.)
    let connectorSignIn = await partitionConnectorsBySignIn(bus, ctx, allConnectors);
    if (!isAttendedTurn(ctx)) {
      connectorSignIn = await skipConnectorsNeedingReconnect(
        bus,
        ctx,
        agent.id,
        connectorSignIn,
        signInStatusTimeoutMs,
      );
    }
    if (connectorSignIn.skipped.length > 0) {
      ctx.logger.info('connectors_skipped', {
        connectors: connectorSignIn.skipped.map((s) => ({ id: s.connector.id, reason: s.reason })),
      });
      // Slice 6 — say what this turn went without, keyed by its reqId, so a
      // routine can record "Gmail isn't signed in on Bob, so this run went
      // without it." Observation only. Each subscriber is bounded by
      // connectorsSkippedSubscriberTimeoutMs (2 s) and a throwing subscriber
      // is isolated by the bus, so no subscriber can fail or hang the turn.
      // Awaited (bounded) so a subscriber has seen it before the turn can
      // end. Payload: ids, labels, reasons — never refs.
      try {
        await fireChatEvent<ConnectorsSkippedPayload>(
          'chat:connectors-skipped',
          ctx,
          connectorsSkippedPayload(ctx.reqId, connectorSignIn.skipped),
        );
      } catch (err) {
        ctx.logger.warn('chat_connectors_skipped_fire_failed', {
          name: err instanceof Error ? err.name : 'unknown',
        });
      }
      // Tell the agent, so it can say "sign in to Gmail first" instead of
      // acting as if the tool never existed. Normal mode only: the bootstrap
      // augment admits person-authored content alone (TASK-524), and this line
      // carries connector names, which are not. TASK-1091: on an outsider's
      // turn (`isOutsiderTurn`) the line names nothing and gives no steps:
      // the owner's connectors and their sign-in state are not the outsider's
      // to hear about. The chat:connectors-skipped event above still names
      // them, for the owner's side.
      const line = skippedConnectorsPromptLine(connectorSignIn.skipped, {
        outsider: isOutsiderTurn(ctx),
      });
      agentConfig.systemPromptAugment =
        agentConfig.systemPromptAugment.length > 0
          ? `${agentConfig.systemPromptAugment}\n\n${line}`
          : line;
    }

    // TASK-153 — fold the connectors' Capabilities, including their dev SERVICES.
    // The fold THROWS `ConnectorServiceCollisionError` if two connectors declare
    // the same service name (a misconfiguration, refused loudly). We then run the
    // canonical `services:validate` (TASK-150) over the folded list when the
    // validator is loaded (hasService-gated — a stripped CLI preset without
    // @ax/validator-service folds unvalidated; the sandbox backends re-validate
    // at the wire regardless, defense-in-depth). Either failure maps to a clean
    // `terminated` outcome (NOT an uncaught throw — runAgentInvoke must always
    // return an AgentOutcome; an uncaught throw here would hang the SSE, the same
    // failure mode TASK-22 fixed for proxy-open). I8 — only ADMIN-APPROVED
    // connectors reach `allConnectors`: `connectors:resolve` reads only the LIVE
    // owner-scoped table, so a pending/unapproved connector resolves to nothing
    // and contributes zero services.
    // Dev services on demand (§3.1–§3.4) — which on-demand set this sandbox
    // folds: the conversation's, when one of the kept connectors still offers
    // it. One that doesn't any more (deleted, switched to always-on, skipped
    // this turn) is cleared on the conversation and the sandbox opens without
    // it (Review Focus 3). A set past the agent's cap is cleared the same way
    // (a restart already holds its slot). Not when the connectors couldn't be
    // read (`connectors:list-effective` threw, TASK-1234): then nobody knows
    // the set is gone, so it stays on and this sandbox opens without it. That
    // keep holds for ONE failed read in a row: a second one clears the set
    // ('connectors-read-failed-again'). A read that fails every time usually
    // comes from stored data (a corrupt connector row, say), and keeping the
    // set would retire the sandbox and cold-start another on every turn, with
    // no way out. A good read in between resets the count. After a single
    // failure, the next turn retires this sandbox for the mismatch. It would be
    // retired anyway once the read works at that routing, since it folded no
    // connectors; with a persistent failure that retire is the one extra cold
    // start the bound accepts. The fresh spawn folds the set once the read
    // works again.
    // The agent hears it (TASK-1267): this sandbox's prompt says why the set
    // is off, or that it's kept (the notice line below); a restart's note says
    // it instead (serviceSetRestartNote).
    // `offeredServiceSets` is what the tools offer from this sandbox.
    const offeredServiceSets = onDemandServicesEnabled ? listServiceSets(connectorSignIn.kept) : [];
    let serviceSet = selectServiceSet(offeredServiceSets, conversationServiceSet);
    const readFailedAgain =
      connectorRead.failed &&
      ctx.conversationId !== undefined &&
      serviceSetKeptByConversation.has(ctx.conversationId);
    const serviceSetDropped: ServiceSetDropReason | null =
      conversationServiceSet === null
        ? null
        : serviceSet === null
          ? connectorRead.failed
            ? readFailedAgain
              ? 'connectors-read-failed-again'
              : 'connectors-read-failed'
            : 'set-unavailable'
          : !serviceRestarts.reserveForSpawn(ctx.reqId, ctx.agentId, maxServiceSandboxesPerAgent)
            ? 'at-cap'
            : null;
    if (serviceSetDropped !== null) {
      ctx.logger.warn('service_set_dropped', { reason: serviceSetDropped, restart: restart !== undefined });
      serviceSet = null;
      serviceRestarts.releaseRequestSlot(ctx.reqId);
      if (ctx.conversationId !== undefined) {
        // TASK-1267 — what this sandbox is told, with the row's own value
        // (the notice line re-checks it). Not in a restart: its note says it.
        // The reqId marks this spawn as the one that found the cause: a later
        // sandbox (this one wasn't heard) gets the past-tense wording.
        const notice: ServiceSetFailure | null =
          restart === undefined && conversationServiceSet !== null
            ? { set: conversationServiceSet, cause: serviceSetDropped, reqId: ctx.reqId }
            : null;
        if (serviceSetDropped === 'connectors-read-failed') {
          markServiceSetKept(serviceSetKeptByConversation, ctx.conversationId);
          if (notice !== null) recordServiceSetFailure(serviceSetFailureByConversation, ctx.conversationId, notice);
        } else if (await setConversationServiceSet(ctx, ctx.conversationId, ctx.userId, null, serviceSetDropped)) {
          // Unmark only once the row is cleared: after a failed write the set
          // is still on it, so the next failed read retries the clear.
          serviceSetKeptByConversation.delete(ctx.conversationId);
          // Told only once the row says off: after a failed write "turned
          // off" would be false. The next message's routing retires this
          // sandbox for the mismatch, and the re-spawn's clear tells it.
          if (notice !== null) recordServiceSetFailure(serviceSetFailureByConversation, ctx.conversationId, notice);
        }
      }
    } else if (!connectorRead.failed && ctx.conversationId !== undefined) {
      // A good read resets the count.
      serviceSetKeptByConversation.delete(ctx.conversationId);
    }
    let connectorFold: FoldConnectorResult;
    let foldedServices: ServiceDescriptorParsed[];
    try {
      connectorFold = foldConnectorCaps(connectorSignIn.kept, baseAllowSet, baseCreds, slotOwners, {
        serviceSet: serviceSet?.set ?? null,
      });
      // TASK-734 — a server the fold refused to key (no/invalid/duplicate tool
      // namespace) is absent from the sandbox; say so instead of silently losing it.
      // This log is for operators; the PERSON sees it on the agent's connectors
      // rail as "Couldn't load it" (TASK-745, health `not-loaded`).
      for (const d of connectorFold.droppedMcpServers) {
        ctx.logger.warn('connector_mcp_server_unnamespaced', { connectorId: d.connectorId, server: d.server });
      }
      foldedServices = connectorFold.services;
      if (foldedServices.length > 0 && bus.hasService('services:validate')) {
        const verdict = await bus.call<
          { services: unknown[] },
          { verdict: 'clean' } | { verdict: 'invalid'; reason: string }
        >('services:validate', ctx, { services: foldedServices });
        if (verdict.verdict !== 'clean') {
          throw new ConnectorServicesInvalidError(verdict.reason);
        }
      }
    } catch (err) {
      const reason =
        err instanceof ConnectorServiceCollisionError ||
        err instanceof ConnectorServicesInvalidError
          ? 'connector-services-invalid'
          : 'connector-services-internal';
      ctx.logger.warn('connector_services_fold_failed', {
        reason,
        error: err instanceof Error ? err.message : String(err),
      });
      // C2 — a failure that reaches this catch is expected to come back on the
      // next spawn. A collision or an `invalid` verdict is configuration. An
      // unexpected throw is the same pure fold over the same connectors. A
      // thrown `services:validate` call is a bug in a pure, in-memory
      // validator, which answers `invalid` instead of throwing and settles
      // before the bus's timeout can fire. So the set goes off, like a failed
      // open (R32): otherwise every later turn fails the same way, with no
      // sandbox to call stop_services from. The next turn opens without it,
      // and its sandbox tells the agent why (TASK-1267), so it can tell the
      // person before asking again. The hiccup case, a failed connector read,
      // never clears the set here (`serviceSet` was nulled above): it keeps the
      // set ('connectors-read-failed', above; TASK-1234). Two narrow exceptions
      // are accepted, both of the same kind: a connector that isn't signed in
      // is kept for one spawn over a transient fault, so its services can
      // collide with the set's and this clears the set over that fault.
      // (1) `refAbsent` (connector-union.ts) treats a `credentials:has` fault
      // as "not absent". (2) On unattended turns,
      // `skipConnectorsNeedingReconnect` (connector-union.ts) keeps a
      // needs-reconnect connector when its status batch faults or hits its 2 s
      // timeout. It takes a hidden misconfiguration to get there. If a
      // `services:validate` that does I/O is ever registered, a thrown call
      // says nothing about the set, and this must stop clearing on it.
      if (serviceSet !== null && ctx.conversationId !== undefined) {
        await setConversationServiceSet(ctx, ctx.conversationId, ctx.userId, null, 'fold-failed');
        // TASK-1267 — told at the conversation's next sandbox (the notice
        // line below), whether or not the write landed, as R32's is: if the
        // set is still on, the next spawn folds it and fails here again, and
        // a sandbox that folds it fine is never told (the same-set rule).
        recordServiceSetFailure(serviceSetFailureByConversation, ctx.conversationId, {
          set: serviceSet.set,
          cause: 'fold-failed',
        });
      }
      const outcome: AgentOutcome = {
        kind: 'terminated',
        reason,
        error: err,
      };
      // Pre-waiter early-return: surface on the SSE so the client doesn't hang
      // (coarse `reason` only — never the raw err / descriptor detail). Same
      // shape as the chat:start / agent-resolve early-returns above.
      await fireTurnError(ctx, ctx.reqId, outcome.reason);
      await fireChatEvent('chat:end', ctx, { outcome });
      return outcome;
    }
    // Dev services on demand — offer the two tools when the agent has a set
    // (service-tools.ts `serviceToolScope`), and say which sets it has: the
    // tool description is the same for every agent. Normal mode only, like the
    // skipped-connectors line; an outsider's turn hears no connector names.
    const servicesScope = serviceToolScope(agent, agentConfig.allowedTools, agentConfig.disallowedTools, {
      offered: offeredServiceSets.length > 0,
    });
    agentConfig.allowedTools = servicesScope.allowedTools;
    if (servicesScope.disallowedTools !== undefined) {
      agentConfig.disallowedTools = servicesScope.disallowedTools;
    }
    const serviceSetsLine = serviceSetsPromptLine(offeredServiceSets, { outsider: isOutsiderTurn(ctx) });
    if (serviceSetsLine.length > 0) {
      agentConfig.systemPromptAugment =
        agentConfig.systemPromptAugment.length > 0
          ? `${agentConfig.systemPromptAugment}\n\n${serviceSetsLine}`
          : serviceSetsLine;
    }
    // TASK-1240, TASK-1267 — why this conversation's service set isn't in this
    // sandbox: the last sandbox opened with it didn't start (R32, recorded in
    // the open's catch, below), or couldn't fold its services (C2, the fold's
    // catch, above), or this spawn dropped or kept it (the drop block, above).
    // Tell the agent, so it can tell the person (which service failed and why,
    // for a failed open) instead of acting as if the services run, or
    // restarting into the same failure. The line holds only host constants,
    // the set id and, for a failed open, the service name and a curated
    // reason, each re-checked (serviceSetFailurePromptLine): never the
    // diagnosis' log-derived path. Normal mode only, like the lines above.
    // Never on an outsider's turn (TASK-1091): why the owners' services are
    // off is not the outsider's to hear, and the entry stays for the next
    // member's turn. Not to a sandbox that folds that same set again: "this
    // sandbox has none of its services" would be false there. Nor in first-run
    // setup (bootstrap mode): the runner shows that sandbox only the bootstrap
    // augment, so it can't hear the notice and must not spend it; the entry
    // stays for the first sandbox in normal mode.
    // The entry as this spawn found it is kept, for the open below: only this
    // entry is consumed there, when this sandbox was told it, or — on ANY turn,
    // outsider and first-run setup included — when it folds that same set and
    // opens: the set starts now, so the notice is no longer true.
    // A restart's spawn passes no reqId: it reuses its request's, and the
    // present-tense read-failed wording is only for the spawn that found it.
    const serviceSetFailureAtSpawn =
      ctx.conversationId !== undefined ? serviceSetFailureByConversation.get(ctx.conversationId) : undefined;
    const serviceSetFailureHeard =
      serviceSetFailureAtSpawn !== undefined &&
      !isOutsiderTurn(ctx) &&
      agentConfig.identity?.bootstrapMode !== true;
    const serviceSetFailureLine =
      serviceSetFailureHeard && serviceSetFailureAtSpawn.set !== serviceSet?.set
        ? serviceSetFailurePromptLine(serviceSetFailureAtSpawn, restart === undefined ? { reqId: ctx.reqId } : {})
        : '';
    if (serviceSetFailureLine.length > 0) {
      agentConfig.systemPromptAugment =
        agentConfig.systemPromptAugment.length > 0
          ? `${agentConfig.systemPromptAugment}\n\n${serviceSetFailureLine}`
          : serviceSetFailureLine;
    }

    // Append connector slots AFTER the skill slots so the bare-env projection's
    // first-writer-wins keeps SKILL precedence on a shared bare name (a connector
    // and a skill both reading `LINEAR_API_KEY` → the skill wins the flat-env
    // stamp; the connector's own credential still reaches the proxy under its
    // namespaced placeholder).
    for (const slot of connectorFold.connectorSlotEnvNames) {
      skillSlotEnvNames.push(slot);
    }

    // D: auto-allowlist public package registries when a CONNECTOR in the union
    // declares npm/pypi packages. Specific hosts only, gated on installation (I5 —
    // no blanket egress). TASK-100 — a SKILL declares no packages of its own (its
    // reach is the connectors it references), so only the connector fold drives
    // the registry auto-allow now.
    const needsNpmRegistry = connectorFold.needsNpmRegistry;
    const needsPypiRegistry = connectorFold.needsPypiRegistry;
    if (needsNpmRegistry) baseAllowSet.add('registry.npmjs.org');
    if (needsPypiRegistry) {
      baseAllowSet.add('pypi.org');
      baseAllowSet.add('files.pythonhosted.org');
    }
    // TASK-44 — the agent's allowed sites ("Always for this agent", design §6B /
    // §P7.3 / decision #12). The durable twin of the LIVE proxy:add-host grant
    // (TASK-37): hosts a person chose to keep for this agent are loaded into THIS
    // session's egress allowlist at open. TASK-1212: the read is keyed by the
    // agent alone, with no user in it. On a team agent, every member's session,
    // an outsider's turn (run as the bot's requester) and a routine run load the
    // same list. On a personal agent only its owners add to it, and on a
    // shared personal agent anyone who can use it does (TASK-1248). Gated by
    // hasService (conditionally called, NOT declared in the manifest — same
    // convention as skills:list-user-attachments above): stripped presets without
    // @ax/host-grants no-op. CREDENTIAL-FREE (hosts only), so a throw still FAILS
    // OPEN (log + empty) — an empty result yields FEWER hosts (the person re-hits
    // the wall), never more, so it can't widen egress.
    //
    // TASK-1212 — and the late Allow's "now allowed" line. A site kept while the
    // agent wasn't running (a day-old Slack prompt, a web "Always" after the
    // session ended) is reachable from this open, but the agent last saw it
    // blocked and nothing else tells it. So the kept sites granted strictly
    // after the agent last spoke in this conversation, that no source above
    // already allows, go to proxy:open-session as `newlyAllowedHosts`. That is
    // a note for the agent and grants nothing. Fresh spawns only: a turn routed
    // into a live session never gets here, and that session's own record
    // (proxy:add-host) covers it. With no conversation, no lastActivityAt, a
    // timestamp that won't parse (NaN compares false) or a failed read, nothing
    // is reported. Nor on an outsider's turn (`isOutsiderTurn`, TASK-1091):
    // the kept sites are the agent's owners' choices, not the outsider's to
    // hear about. They stay reachable; only the line naming them is withheld.
    const newlyAllowedHosts: string[] = [];
    if (bus.hasService('host-grants:list')) {
      try {
        const r = await bus.call<HostGrantsListInput, HostGrantsListOutput>(
          'host-grants:list',
          ctx,
          { agentId: agent.id },
        );
        const lastSpokeMs = priorActivityAt === null ? Number.NaN : Date.parse(priorActivityAt);
        for (const g of r.hosts) {
          if (!baseAllowSet.has(g.host) && Date.parse(g.grantedAt) > lastSpokeMs) {
            newlyAllowedHosts.push(g.host);
          }
          baseAllowSet.add(g.host);
        }
      } catch (err) {
        ctx.logger.warn('host_grants_list_failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    const unionedAllowlist = [...baseAllowSet];

    const installedSkillsForSandbox: InstalledSkillForSandbox[] = unionedSkills.map((s) => ({
      id: s.id,
      // JIT Phase 1a — the bundle as a file tree: SKILL.md (reconstructed from
      // the manifest columns) first, then any extra files resolved from the
      // store, verbatim. `?? []` is the back-compat defense for a skills:resolve
      // that predates the `files` field.
      files: [
        {
          path: 'SKILL.md',
          contents:
            '---\n' +
            s.manifestYaml +
            (s.manifestYaml.endsWith('\n') ? '' : '\n') +
            '---\n' +
            s.bodyMd,
        },
        ...(s.files ?? []).map((f) => ({ path: f.path, contents: f.contents })),
      ],
      // TASK-100 — a skill declares NO MCP servers / hosts / credentials of its
      // own: all of a skill's reach is the connectors it references, materialized
      // as CONNECTOR installed-entries below (synthetic SKILL.md + per-dir
      // `.mcp.json`, namespaced `connector:<id>:<slot>` credentials). A skill's
      // own sandbox entry is just its SKILL.md + bundle files (instruction
      // content), so these are empty.
      mcpServers: [],
      allowedHosts: [],
      credentials: [],
    }));

    // TASK-97 — connector installed-skill entries (synthetic SKILL.md +
    // mcpServers) from the connector fold. Kept SEPARATE from the skill entries
    // because a connector entry's credential placeholders key off
    // `connector:<connectorId>:<slot>` (not `skill:<id>:<slot>`), so they need
    // their own stamping loop below. The entry `id` is the sandbox-safe derived
    // dir id; `connectorId` is the original id used for the namespaced lookup.
    const connectorInstalledEntries: Array<
      InstalledSkillForSandbox & { connectorId: string; headerBindings?: Array<{ server: string; name: string; slot: string; bearer: boolean }> }
    > = connectorFold.installedEntries.map((e) => ({
      id: e.id,
      files: e.files,
      mcpServers: e.mcpServers,
      allowedHosts: e.allowedHosts,
      credentials: e.credentials,
      connectorId: e.connectorId,
      ...(e.headerBindings ? { headerBindings: e.headerBindings } : {}),
    }));

    // TASK-687 — `unionedAllowlist` (where the session MAY reach) and each
    // credential's `allowedHosts` (where THAT credential MAY be sent) are two
    // separate questions, deliberately answered from separate sources:
    //   - provider key      -> its provider's egress host (PROVIDER_ENDPOINTS, code)
    //   - explicit agent row -> that row's `allowedHosts` (dev-agents-stub only)
    //   - connector slots   -> that connector's OWN declared `allowedHosts`
    //                          (api-key and oauth/mcp-oauth alike)
    // Host grants (`host-grants:list`) and the live `proxy:add-host` are
    // user-driven and only ever widen the SESSION allowlist above. They never
    // extend a binding: a user who grants a host they control must not thereby
    // be sent a real key (e.g. the operator's global model key) by the proxy.
    // A credential with no binding is never substituted (default deny).
    try {
      const opened = await bus.call<ProxyOpenSessionInput, ProxyOpenSessionOutput>(
        'proxy:open-session',
        ctx,
        {
          sessionId: ctx.sessionId,
          userId: ctx.userId,
          agentId: agent.id,
          allowlist: unionedAllowlist,
          credentials: unionedCreds,
          ...(newlyAllowedHosts.length > 0 && !isOutsiderTurn(ctx) ? { newlyAllowedHosts } : {}),
        },
      );
      // Mark opened BEFORE endpointToProxyConfig — that helper throws on
      // unrecognized scheme, and we still owe the proxy a close in that
      // case (the session was minted before the throw).
      proxyOpened = true;
      // TASK-86 — stamp each skill's OWN placeholder onto its sandbox credential
      // entry (looked up by the skill's namespaced env name), so per-skill git
      // wiring resolves the right credential regardless of the flat-env winner.
      for (const skill of installedSkillsForSandbox) {
        for (const cred of skill.credentials) {
          const ph = opened.envMap[skillCredentialEnvName(skill.id, cred.slot)];
          if (typeof ph === 'string') cred.placeholder = ph;
        }
      }
      // TASK-97 — connector twin of the above: stamp each connector's OWN
      // placeholder (keyed `connector:<connectorId>:<slot>`) onto its sandbox
      // credential entry, so connector git HTTP-Basic wiring resolves the right
      // credential regardless of which subject won the flat-env stamp.
      for (const entry of connectorInstalledEntries) {
        stampConnectorHeaders(entry, opened.envMap);
        for (const cred of entry.credentials) {
          const ph = opened.envMap[connectorCredentialEnvName(entry.connectorId, cred.slot)];
          if (typeof ph === 'string') cred.placeholder = ph;
        }
      }
      // TASK-86 — project the proxy's NAMESPACED envMap back to BARE env-var
      // names for the flat sandbox env (the skill reads `$LINEAR_API_KEY`, not
      // `$skill:linear:LINEAR_API_KEY`). Trusted base names win; among skills
      // sharing a bare name the first writer wins (catalog > authored). The proxy
      // substitution is value-based, so the env-var NAME is only a placeholder
      // vehicle — the dropped duplicates' credentials still reach the proxy.
      //
      // TASK-894 — a slot under a reserved env name (PATH, NODE_OPTIONS,
      // CLAUDE_CODE_*, GIT_*, ...) loses only its flat-env stamp; its entry
      // keeps the placeholder stamped above. One warning, names only (never a
      // value). The projection already checked a slot's characters; a slot
      // name over 64 characters isn't echoed.
      const reservedSlots: string[] = [];
      const bareEnvMap = projectEnvMapToBareNames({
        namespacedEnvMap: opened.envMap,
        trustedBareNames,
        skillSlots: skillSlotEnvNames,
        onReservedSlot: ({ envName, bareSlot }) => {
          reservedSlots.push(
            bareSlot.length <= 64 ? envName : `${envName.slice(0, -bareSlot.length)}<name over 64 characters>`,
          );
        },
      });
      if (reservedSlots.length > 0) {
        ctx.logger.warn('credential_slot_env_name_reserved', { slots: reservedSlots });
      }
      proxyConfig = endpointToProxyConfig(
        opened.proxyEndpoint,
        opened.caCertPem,
        bareEnvMap,
        opened.proxyAuthToken,
      );
      // I10 — flag the session for per-turn rotation when ANY credential in
      // the MERGED session set has a non-`api-key` kind. The credentials
      // facade's resolve sub-service handles the actual refresh; rotate-session
      // re-resolves through the facade and updates the placeholder map.
      // I11 — the placeholder envMap stays stable across rotations; only
      // the registry's placeholder→real-value mapping updates. We don't
      // propagate the new envMap into the running runner.
      //
      // Gate over `unionedCreds` (the merged set handed to proxy:open-session),
      // NOT `agent.requiredCredentials`: connector-sourced `mcp-oauth` creds are
      // folded into `unionedCreds` by foldConnectorCaps and are refreshable too,
      // so the gate must consider the merged set or a connector-only OAuth
      // session never rotates (stale token after ~1h on a warm session).
      if (
        sessionNeedsCredentialRotation(unionedCreds) &&
        bus.hasService('proxy:rotate-session')
      ) {
        sessionsNeedingRotation.add(ctx.sessionId);
      }
    } catch (err) {
      // proxy:open-session failed (or endpointToProxyConfig threw). If
      // the open succeeded but translation failed, proxyOpened is true
      // and we need to close before returning. Otherwise nothing to
      // close — the open never settled. We do NOT proceed without the
      // proxy when it's loaded — that would force real credentials
      // into the sandbox env, breaking I1.
      if (proxyOpened) {
        await closeProxySession(ctx, ctx.sessionId, 'open-failed');
      }
      // TASK-783 — attribute the failure to the connector that owns the
      // credential the proxy failed on (`slotOwners` is the fold's own
      // envName → `connector:<id>` record; the kept list carries the name).
      const failure = classifyProxyOpenFailure(err, (envName) => {
        const owner = slotOwners.get(envName);
        if (owner === undefined || !owner.startsWith('connector:')) return undefined;
        const id = owner.slice('connector:'.length);
        return connectorSignIn.kept.find((c) => c.id === id);
      });
      const outcome: AgentOutcome = {
        kind: 'terminated',
        reason: failure.reason,
        error: err,
      };
      // TASK-22 — credential resolution failure at session-open. This is the
      // path the chat-qa-sweep fault battery hit: `proxy:open-session` throws
      // (the runtime provider key can't be resolved/decrypted), and without an
      // explicit fireTurnError the turn hung at "Thinking…" forever — the
      // waiter isn't registered until AFTER this block, so onChatEnd's F2b
      // fallback finds no live waiter and skips its turn-error fire too.
      // Surface on the SSE BEFORE chat:end so the client flips to error+retry.
      // Only the coarse `reason` crosses to the (untrusted) client; the raw
      // `err` stays on the audit chat:end outcome (no credential/decryption
      // detail leaks). TASK-783: plus, for a connector failure, the connector's
      // label as the detail line — host-sanitized text, never the error's.
      // TASK-1091: an outsider's turn reaches this too, when the slice-6 skip
      // couldn't ask about sign-ins (status-batch missing, failing or slow,
      // so the expired connector was kept). Its frame and its outcome carry
      // the code only (fireTurnError, runAgentInvoke); the names stay in the
      // host log.
      await fireTurnError(ctx, ctx.reqId, outcome.reason, failure.detail);
      await fireChatEvent('chat:end', ctx, { outcome });
      return outcome;
    }

    try {
    // 5. Register the waiter BEFORE opening the sandbox — the runner may
    //    emit chat:end before open-session resolves in pathological cases
    //    (extremely fast runner, racey test harness). Map it now so the
    //    subscriber can't miss the fire. The sessionId is `ctx.sessionId`
    //    — the kernel-level id that the sandbox plugin will forward into
    //    the runner's AX_SESSION_ID env; the runner then echoes it back
    //    in every IPC request via the token it holds, and the IPC server
    //    builds ctx.sessionId from that token lookup. Stable join key.
    const sessionId = ctx.sessionId;
    const deferred = newDeferred<AgentOutcome>();
    registerWaiter(sessionId, ctx.reqId, deferred);
    // TASK-1091 — the mode this session is opened for, recorded BEFORE the
    // open (see spawnModeBySession): it is alive from inside the open, so a
    // turn of another mode routed here meanwhile is refused, not queued in.
    // The finally below drops it if the open fails.
    spawnModeBySession.set(sessionId, spawnModeOf(ctx));

    // 6. Open the sandbox. sandbox:open-session internally calls
    //    session:create (minting the session + token AND writing the v2
    //    owner row from the `owner` field below), starts the IPC
    //    listener, and spawns the runner subprocess. The token never
    //    returns here — it flows only into the child env (I9).
    let handle: OpenSessionHandle;
    try {
      // TASK-97 — the sandbox materializes skill AND connector entries through
      // the same `installedSkills` field. Strip the connector entries' internal
      // `connectorId` (a stamping-loop join key, not part of the wire shape).
      const allInstalledSkills: InstalledSkillForSandbox[] = [
        ...installedSkillsForSandbox,
        ...connectorInstalledEntries.map(({ connectorId: _cid, headerBindings: _headers, ...e }) => e),
      ];
      const sandboxInput: OpenSessionInput = {
        sessionId,
        workspaceRoot: ctx.workspace.rootPath,
        // PR 2 — resolve the agent's runner ID to a binary path HERE, at the
        // wire boundary. The wire keeps carrying one resolved absolute path;
        // the map never leaves the host. A miss throws into the catch below →
        // the turn terminates with `sandbox-open-failed`.
        runnerBinary: resolveRunnerBinary(config.runnerBinaries, agent.runner),
        owner: {
          userId: ctx.userId,
          agentId: agent.id,
          agentConfig,
          // Forward ctx.conversationId so session:create writes the v2
          // row's conversation_id column atomically. Omitted (rather than
          // null) when the request had no conversation context — keeps
          // non-orchestrator/CLI callers and tests unaffected.
          ...(ctx.conversationId !== undefined
            ? { conversationId: ctx.conversationId }
            : {}),
          // TASK-181 — forward the HOST-DERIVED session origin so session:create
          // persists it on the session record and the IPC server stamps it onto
          // the happy-path runner-completed chat:end ctx (@ax/memory reads it to
          // store a routine turn's rows with no conversation — TASK-616).
          // ctx.source is set host-side ONLY: routines `fire.ts` stamps 'routine'; a user turn
          // leaves it unset. The runner can't reach this — it travels the
          // host-internal sandbox:open-session hook, never the IPC wire. Conditional
          // spread keeps the key ABSENT (not `undefined`) for user turns, matching
          // the exactOptionalPropertyTypes posture.
          ...(ctx.source !== undefined ? { source: ctx.source } : {}),
          // TASK-1091 — forward the HOST-DERIVED audience the same way, so the
          // IPC listeners stamp it onto every runner-rebuilt ctx and a shared
          // session's memory reads stay shared. `audienceOf` fails closed: a
          // value this build doesn't know forwards as 'shared'. Absent stays
          // absent, so a private turn's session record is unchanged.
          ...(ctx.audience !== undefined ? { audience: audienceOf(ctx) } : {}),
        },
        // Phase 6: credential-proxy is mandatory; proxyConfig is always set
        // by the time we reach this point (the !proxyOpenLoaded gate above
        // returns early with `proxy-not-loaded` otherwise).
        proxyConfig,
        ...(allInstalledSkills.length > 0 ? { installedSkills: allInstalledSkills } : {}),
        // TASK-153 — dev services folded from the agent's admin-approved
        // connectors (deduped by name + validated above). Omitted when none, so
        // non-connector / CLI paths leave the field unset. Both backends render
        // it; the wire schema re-validates (digest-pin, caps, no smuggled vocab).
        ...(foldedServices.length > 0 ? { services: foldedServices } : {}),
        // §3.5 / §6.2 — the agent's runner size (the sandbox clamps it) and
        // the runner's idle floor and turn limit.
        ...(limits.runnerSize !== undefined ? { runnerSize: limits.runnerSize } : {}),
        env: runnerEnv(limits),
      };
      const openedAt = Date.now();
      const opened = await bus.call<OpenSessionInput, OpenSessionResult>(
        'sandbox:open-session',
        ctx,
        sandboxInput,
      );
      handle = opened.handle;
      // TASK-1240 — this sandbox is up, so the failure notice it was given is
      // spent; and one it made moot, by starting the same set, goes whoever's
      // turn this is. Only that entry: a newer failure recorded while this one
      // opened is still to be told.
      if (
        serviceSetFailureAtSpawn !== undefined &&
        ctx.conversationId !== undefined &&
        serviceSetFailureByConversation.get(ctx.conversationId) === serviceSetFailureAtSpawn &&
        (serviceSetFailureHeard || serviceSetFailureAtSpawn.set === serviceSet?.set)
      ) {
        serviceSetFailureByConversation.delete(ctx.conversationId);
      }
      augmentGenBySession.set(sessionId, augmentGenAtSpawn);
      // Dev services on demand — what this sandbox offers and folded; a set's
      // cap slot is the sandbox's from now until it goes (forgetSessionServices).
      serviceSetsBySession.set(sessionId, offeredServiceSets);
      foldedServiceSetBySession.set(sessionId, serviceSet?.set ?? null);
      if (serviceSet !== null) serviceRestarts.transfer(ctx.reqId, sessionId);
      // TASK-811/833 — every connector resolved for this spawn, skipped ones
      // included (a skipped connector's edit or delete matters as much).
      recordSessionConnectors(sessionId, agent, allConnectors, skillConnectorIds, effectiveConnectors.length > 0);
      // Only not-signed-in skips carry refs: a needs-reconnect skip (unattended
      // turns, slice 6) has a row, so re-asking presence would answer yes and
      // retire the session on every turn. Harmless: only an unattended turn
      // makes a needs-reconnect skip. The next routine turn retires an idle
      // session anyway (see routineRetire); a queued one into a busy session
      // is told the spawn-time skips instead (skippedConnectorsBySession). An
      // external session (TASK-1091) goes on without the connector until it is
      // retired for another reason or idles out: less reach, the safe side.
      const skippedRefs = [...new Set(connectorSignIn.skipped.flatMap((s) => s.refs))];
      if (skippedRefs.length > 0) {
        skippedConnectorRefsBySession.set(sessionId, skippedRefs);
      }
      if (connectorSignIn.skipped.length > 0) {
        skippedConnectorsBySession.set(
          sessionId,
          connectorsSkippedPayload(ctx.reqId, connectorSignIn.skipped).connectors,
        );
      }
      if (keepAlive) {
        // Warm the session: the runner outlives this request. One handle.exited
        // cleanup covers every reap path (graceful cancel, force kill, runner
        // floor, ceiling): close the proxy session once and drop the registry
        // entry. This is also why the per-invoke finally must NOT close the
        // proxy in keepalive mode (see the finally below).
        warmSessions.set(sessionId, {
          handle, agentId: ctx.agentId, proxyOpened, idleTimer: null, graceTimer: null,
          openedAt, idleMs: limits.idleMs, reapHoldMs: limits.reapHoldMs,
          // TASK-1150 — what the reaper reads the row with (see WarmEntry).
          conversationId: ctx.conversationId, userId: ctx.userId, reapGen: 0, reapForced: false,
          reapReading: false, heldSince: null, heldReqId: null,
        });
        proxyCloseDeferredToHandle = proxyOpened;
        const warmCtx = ctx;
        void handle.exited
          .then(() => {
            const entry = warmSessions.get(sessionId);
            if (entry !== undefined) {
              if (entry.idleTimer !== null) clearTimeout(entry.idleTimer);
              if (entry.graceTimer !== null) clearTimeout(entry.graceTimer);
            }
            warmSessions.delete(sessionId);
            cancelledSessions.delete(sessionId);
            // Rotation tracking lives as long as the warm session. The
            // per-invoke finally defers its cleanup to here (mirroring the
            // proxy close below) so every turn on this warm session keeps
            // rotating credentials; we drop it only once the runner exits.
            sessionsNeedingRotation.delete(sessionId);
            augmentGenBySession.delete(sessionId);
            spawnModeBySession.delete(sessionId);
            skippedConnectorRefsBySession.delete(sessionId);
            skippedConnectorsBySession.delete(sessionId);
            rotationFailedSessions.delete(sessionId);
            forgetSessionConnectors(sessionId);
            forgetSessionServices(sessionId);
            // And its restart mark (TASK-1127). The session:terminate
            // subscriber prunes it too, but only when that event arrives: a
            // backend whose terminate on exit fails never sends it.
            respawnSessions.delete(sessionId);
            if (proxyOpened) {
              void closeProxySession(warmCtx, warmCtx.sessionId, 'runner-exit');
            }
          })
          .catch(() => undefined);
        // TASK-1127 — the session is up: a turn can be routed into it from
        // here whenever the row already names it (channel-web binds the row
        // at POST; a routing retire rebinds it before the open), ahead of this
        // turn's own bind below. A skill grant that flagged this turn while it
        // was cold-spawning found no session to mark, so mark it now, in the
        // same step that made it warm.
        markIfSkillGrantFlagged(ctx, sessionId);
      }
    } catch (err) {
      unregisterWaiter(sessionId, ctx.reqId);
      // Best-effort: terminate the session if sandbox-subprocess managed to
      // create it before the spawn failed. The sandbox plugin ALREADY tears
      // down in most failure modes, but belt-and-suspender for the case
      // where a partial init leaves a token alive with no listener.
      await bus
        .call<SessionTerminateInput, Record<string, never>>(
          'session:terminate',
          ctx,
          { sessionId },
        )
        .catch(() => undefined);
      // TASK-160 — when the sandbox backend self-diagnosed a dev-service-sidecar
      // startup failure (a missing writablePath → EROFS, etc.), it threw a
      // PluginError carrying a neutral `diagnosis` ({ service, path?, reason }).
      // Surface an author-facing, actionable message instead of the opaque
      // generic reason: a dedicated stable code + a formatted (bounded,
      // sanitized, untrusted-safe) `detail` line. The diagnosis is rendered as
      // text — never interpolated into a prompt/command.
      const diagnosis =
        err instanceof PluginError && err.diagnosis !== undefined
          ? err.diagnosis
          : undefined;
      const isServiceFailure =
        diagnosis !== undefined && typeof diagnosis.service === 'string';
      const reason = isServiceFailure ? 'dev-service-failed' : 'sandbox-open-failed';
      const detail = isServiceFailure
        ? formatServiceDiagnosis({
            service: String(diagnosis.service),
            ...(typeof diagnosis.path === 'string' ? { path: diagnosis.path } : {}),
            reason:
              typeof diagnosis.reason === 'string' ? diagnosis.reason : 'startup failed',
          })
        : undefined;
      const outcome: AgentOutcome = {
        kind: 'terminated',
        reason,
        error: err,
      };
      // R32 — a sandbox carrying the conversation's service set failed to
      // open (a restart's or a re-spawn's). The set goes off: otherwise every
      // later turn fails the same way, with no sandbox left to call
      // stop_services from.
      if (serviceSet !== null && ctx.conversationId !== undefined) {
        await setConversationServiceSet(ctx, ctx.conversationId, ctx.userId, null, 'open-failed');
        // TASK-1240 — and the agent hears why at the conversation's next
        // sandbox (the failure line, above). Only the set id, plus the
        // diagnosis' service and reason when both check out: never its path.
        recordServiceSetFailure(
          serviceSetFailureByConversation,
          ctx.conversationId,
          serviceSetFailureFrom(serviceSet.set, diagnosis),
        );
      }
      // F2b — surface on the SSE. This early return unregistered the waiter
      // above, so onChatEnd won't fire turn-error for the chat:end below; we
      // hold the original ctx.reqId here, so the SSE matches by reqId.
      await fireTurnError(ctx, ctx.reqId, outcome.reason, detail);
      await fireChatEvent('chat:end', ctx, { outcome });
      return outcome;
    }

    // No upfront approval card fires here. A model-authored skill declares no
    // capabilities (TASK-100), and an agent-proposed connector goes to the
    // workspace admins' queue, not to an in-chat card (slice 2c).

    // 7. Bind the conversation row to this fresh session (J6). Same
    //    reqId/sessionId pair the SSE handler (Task 7) keys off. We bind
    //    BEFORE enqueue so the SSE GET that races us has a chance of
    //    finding the row. Failures here are best-effort — agent:invoke still
    //    completes; only SSE-by-reqId lookup loses fidelity.
    //
    //    Only attempted when @ax/conversations is loaded (channel-web
    //    preset) — see the routing-decision comment above.
    //    Not for a restart: continueAfterServiceRestart bound the row to this
    //    session and request before the open, and a request that arrived
    //    since (channel-web binds it at POST) is newer; binding here would
    //    take the row back from it (C1).
    //
    //    TASK-1226 — this bind can land long after routing read the row (a
    //    cold open takes minutes), so it passes `expectedSessionId`: it writes
    //    only while the row still names the session routing saw (or its own
    //    retire bind wrote), or is unbound (that session's terminate cleared
    //    it, e.g. the idle reaper during the open). A newer request that
    //    bound its own sandbox meanwhile keeps the row. When routing never
    //    read the row (the read failed), the bind is unconditional as before.
    if (restart === undefined && ctx.conversationId !== undefined && conversationsLoaded) {
      const bindInput = {
        conversationId: ctx.conversationId,
        sessionId,
        reqId: ctx.reqId,
        // Record WHICH runner is about to serve this turn. The row's
        // `runner_type` is refreshed on every bind rather than frozen at
        // create, because an agent's runner can be switched at any time and
        // that switch demotes the next turn to a fresh session, REPLACING
        // the stored transcript with the new runner's format. A frozen
        // value would be wrong exactly when someone looked at it.
        runnerType: agent.runner,
      };
      if (rowSessionSeen !== undefined) {
        await compareAndBind(ctx, bindInput, {
          expected: [rowSessionSeen, null],
          site: 'fresh',
          failLog: 'conversation_bind_failed_fresh',
          failFields: { conversationId: ctx.conversationId, sessionId },
        });
      } else {
        try {
          await bus.call<
            ConversationsBindSessionInput,
            ConversationsBindSessionOutput
          >('conversations:bind-session', ctx, bindInput);
        } catch (err) {
          ctx.logger.warn('conversation_bind_failed_fresh', {
            conversationId: ctx.conversationId,
            sessionId,
            err: err instanceof Error ? err : new Error(String(err)),
          });
        }
      }
    }

    // 8. Enqueue the initial user message. If this fails, the sandbox is
    //    running but has nothing to work on — kill it and synthesize
    //    chat:end. session:terminate is fired by sandbox-subprocess's
    //    child-close handler, so we don't double-fire it here.
    //    A restart (dev services on demand) queues the host's note instead,
    //    built only from host constants, set ids, service names and ports
    //    (service-sets.ts), under the same reqId so it streams to the same
    //    caller. The person's message is already in the transcript. When the
    //    set didn't fold, the note says why (serviceSetRestartNote).
    try {
      await bus.call<SessionQueueWorkInput, SessionQueueWorkOutput>(
        'session:queue-work',
        ctx,
        {
          sessionId,
          entry:
            restart !== undefined
              ? {
                  type: 'host-note',
                  note:
                    serviceSet !== null
                      ? buildServicesNote(serviceSet)
                      : // Never null here: a restart always names a set, so
                        // a restart that folded none dropped it.
                        serviceSetRestartNote(serviceSetDropped ?? 'set-unavailable'),
                  reqId: ctx.reqId,
                }
              : {
                  type: 'user-message',
                  payload: input.message,
                  // J9: forward the host-minted reqId so the runner can stamp
                  // every `event.stream-chunk` it emits while processing this
                  // user message. ctx.reqId is created by the kernel at
                  // agent:invoke dispatch time.
                  reqId: ctx.reqId,
                },
        },
      );
    } catch (err) {
      unregisterWaiter(sessionId, ctx.reqId);
      try {
        await handle.kill();
      } catch {
        // best-effort — exited promise is what drives cleanup anyway.
      }
      const outcome: AgentOutcome = {
        kind: 'terminated',
        reason: 'queue-work-failed',
        error: err,
      };
      // F2b — surface on the SSE (waiter already unregistered above, so
      // onChatEnd skips it; original ctx.reqId → SSE matches by reqId).
      await fireTurnError(ctx, ctx.reqId, outcome.reason);
      await fireChatEvent('chat:end', ctx, { outcome });
      return outcome;
    }
    // TASK-688 — the message is in the inbox; a Stop clicked during the cold
    // spawn goes in right behind it.
    await afterUserMessageQueued(ctx, sessionId);
    // R30 — a restart moves the other requests that were waiting on the old
    // sandbox here, behind the note.
    if (restart?.afterNoteQueued !== undefined) await restart.afterNoteQueued(sessionId);

    // 5. Await chat:end with a bounded timeout, or sandbox early-exit.
    //    Both failure modes synthesize a terminated outcome so audit-log
    //    still sees chat:end fire exactly once.
    //
    //    We track three mutually-exclusive resolution paths:
    //      a. chat:end fired via the bus (runner emitted event.chat-end;
    //         IPC server's fire flowed into our subscriber which resolved
    //         the deferred). The IPC server ALREADY fired chat:end — do
    //         not re-fire or audit-log double-counts.
    //      b. sandbox process exited without emitting chat-end. chat:end
    //         was NEVER fired — we must fire it ourselves.
    //      c. timeout. chat:end was NEVER fired — we must fire it ourselves.
    let resolvedByChatEndSubscriber = true; // set to false in the non-(a) paths
    // The turn limit counts the request's time in every sandbox it runs in,
    // not a services restart's swap between them (TASK-1245). A restarted
    // sandbox gets what is left of it, and arming this timer starts the clock
    // the swap stopped (turnTimeLeftMs).
    const timeoutHandle = setTimeout(() => {
      deferred.reject(new ChatTimeoutError(limits.turnMs));
    }, turnTimeLeftMs(ctx.reqId, limits.turnMs));
    // Don't keep the host event loop alive on a hung chat.
    timeoutHandle.unref?.();
    const stopMidTurnRotation = startMidTurnRotation(ctx, sessionId);

    // Sandbox exit before chat:end is a terminated outcome. Do NOT reject
    // the deferred — resolve it with a structured outcome so the downstream
    // code path (which expects AgentOutcome, not an error) stays uniform.
    //
    // TASK-784 — the exit info says WHY. A runner that exits with the runner
    // shell's fatal code (2) before chat:end never booted far enough to talk
    // to us (a bad env, a refused IPC connect…), so the user gets
    // `runner-boot-failed` instead of the generic `sandbox-exit-before-chat-end`.
    // Only the fixed reason code crosses to the (untrusted) client; the exit
    // code/signal/backend reason go to the host log, clamped. The runner's own
    // stderr is logged by the sandbox (subprocess: `runner_exited_nonzero`;
    // k8s: pod logs) and never reaches the browser.
    handle.exited
      .then((info) => {
        if (!deferred.settled) {
          resolvedByChatEndSubscriber = false;
          const reason = classifyRunnerExit(info);
          ctx.logger.warn('runner_exit_before_chat_end', {
            reason,
            ...runnerExitLogFields(info),
          });
          deferred.resolve({ kind: 'terminated', reason });
        }
      })
      .catch(() => {
        // exited shouldn't reject in practice; swallow to keep the orchestrator
        // from crashing on a pathological sandbox provider.
      });

    let outcome: AgentOutcome;
    try {
      outcome = await deferred.promise;
    } catch (err) {
      // Timeout path (or a reject we triggered explicitly). Synthesize.
      resolvedByChatEndSubscriber = false;
      outcome = {
        kind: 'terminated',
        reason: err instanceof ChatTimeoutError ? 'chat-run-timeout' : 'chat-run-error',
        error: err,
      };
    } finally {
      clearTimeout(timeoutHandle);
      stopMidTurnRotation();
      unregisterWaiter(sessionId, ctx.reqId);
    }

    // 6. If the chat:end subscriber path didn't win, the runner never
    //    emitted event.chat-end and the IPC server never fired chat:end.
    //    Fire it ourselves so audit-log etc. always see exactly one
    //    chat:end per agent:invoke.
    if (!resolvedByChatEndSubscriber) {
      // Fault A — the turn ended abnormally (sandbox exited before chat:end,
      // or the runner wedged past chatTimeoutMs). Signal the SSE BEFORE
      // chat:end so the client flips out of the spinner. (session:terminate
      // also covers pod-death promptly; firing here is the harmless dup or
      // the only signal on the timeout/error path.)
      if (outcome.kind === 'terminated') {
        await fireTurnError(ctx, ctx.reqId, outcome.reason);
      }
      await fireChatEvent('chat:end', ctx, { outcome });
    }

    // 7. Kill the sandbox unless we're deliberately leaving it warm. We keep
    //    it warm ONLY on a keepalive turn that COMPLETED. A terminated outcome
    //    (chat-run-timeout, sandbox-exit, chat-run-error) means the runner is
    //    wedged or already gone — and crucially `armReapTimer` only ran if a
    //    chat:turn-end fired, which it didn't on these paths. Leaving such a
    //    session "warm" would strand it (no idle reaper armed) until the
    //    runner's own idle floor or the pod ceiling. So kill it now.
    //    session:terminate is fired by the sandbox provider's own exit
    //    handler, so we don't call it here — that would double-fire.
    const keepWarm = keepAlive && outcome.kind === 'complete';
    // TASK-1127 — a skill grant flagged this turn after its session came up
    // and still couldn't mark it: the row didn't name the session yet (the
    // grant landed before this turn's bind, on a channel that doesn't bind at
    // POST). (Since TASK-1150 a grant whose row read fails marks the
    // conversation's warm sessions itself.) Mark it now: its next turn
    // restarts it with the skill. Only a session kept warm: a killed one
    // restarts anyway.
    if (keepWarm) markIfSkillGrantFlagged(ctx, sessionId);
    if (!keepWarm) {
      try {
        await handle.kill();
      } catch {
        // best-effort
      }
    }

    return outcome;
    } finally {
      // I7 — proxy:close fires exactly once per opened proxy session. We only
      // reach this block AFTER a successful proxy:open-session (Phase 6 made
      // the proxy mandatory and the open-failure path returns earlier), so
      // `proxyOpened` is invariably true here — the close is gated solely on
      // whether it was deferred to handle.exited. In keepalive mode a
      // SUCCESSFUL spawn defers BOTH the proxy close AND the rotation-tracking
      // cleanup to handle.exited (Step 5), so this per-invoke finally only
      // runs them on the one-shot path and the keepalive-spawn-that-failed-
      // before-warming path. Best-effort: a failing close shouldn't mask the
      // chat outcome.
      if (!proxyCloseDeferredToHandle) {
        await closeProxySession(ctx, ctx.sessionId, 'invoke-end');
        // I10 — drop the rotation flag on the non-warm paths only. A warm
        // session must keep rotating across turns, so its cleanup is deferred
        // to handle.exited (Step 5); clearing it here would disable
        // proxy:rotate-session for every turn after the first.
        sessionsNeedingRotation.delete(ctx.sessionId);
        // Same lifetime rule for the augment generation (TASK-612): a warm
        // session drops it in handle.exited; a one-shot session is done now.
        // Likewise its spawn mode (TASK-1091), also on a failed open.
        augmentGenBySession.delete(ctx.sessionId);
        spawnModeBySession.delete(ctx.sessionId);
        skippedConnectorRefsBySession.delete(ctx.sessionId);
        skippedConnectorsBySession.delete(ctx.sessionId);
        rotationFailedSessions.delete(ctx.sessionId);
        forgetSessionConnectors(ctx.sessionId);
        forgetSessionServices(ctx.sessionId);
      }
    }
  }

  async function onChatEnd(
    ctx: AgentContext,
    payload: { outcome: AgentOutcome },
  ): Promise<void> {
    const resolvedReqId = resolveWaiterFor(ctx.reqId, ctx.sessionId, payload.outcome);
    // F2b — surface a turn-error when the runner itself reports a terminated
    // outcome (e.g. it POSTed event.chat-end{terminated} before crashing on a
    // resume of an interrupted transcript). That path resolves the deferred,
    // so resolvedByChatEndSubscriber stays true and the chokepoint fireTurnError
    // is skipped; no chat:turn-end fires either, so without this the SSE would
    // hang on "Thinking…" / "Starting sandbox…" forever.
    //
    // Gates:
    //   - resolvedReqId !== undefined: only when THIS chat:end ended a turn
    //     that was still in flight. The chokepoint paths settle the deferred
    //     before firing chat:end (→ undefined here, their own explicit
    //     fireTurnError is the one fire), and a reaped warm runner's late
    //     terminated chat:end after a completed turn has no live waiter (→
    //     undefined, no spurious fire).
    //   - kind !== 'complete': a normal completed turn must NEVER surface as
    //     an error.
    //
    // The IPC server RESTAMPS ctx.reqId per request, so ctx.reqId can't join
    // the SSE — but resolveWaiterFor recovered the ORIGINAL agent:invoke reqId
    // (the SSE's precise per-turn key), so we fire with that. Matching by reqId
    // (not conversationId) avoids closing a co-resident turn's stream when two
    // concurrent invokes share a conversation.
    if (resolvedReqId !== undefined && payload.outcome.kind !== 'complete') {
      await fireTurnError(ctx, resolvedReqId, payload.outcome.reason);
    }
    // Forget any cancel bookkeeping for this session (set stays bounded in a
    // long-lived host).
    cancelledSessions.delete(ctx.sessionId);
  }

  function onTurnEnd(
    ctx: AgentContext,
    payload?: { reqId?: string; foldedReqIds?: unknown },
  ): void {
    // I10 — rotate proxy credentials BEFORE the one-shot cancel, so that any
    // tool-call follow-ups inside the same turn (model→tool→model) pick up
    // the refreshed token. api-key-only sessions skip THIS rotation: their
    // kind never refreshes. (A key REPLACED by a person is picked up when the
    // next message is routed in — TASK-860, refreshWarmSessionCredentials.)
    //
    // The rotation is fire-and-forget: a failing rotate (network blip,
    // refresh-failed) shouldn't kill the chat. The credentials facade's
    // resolve sub-service is what decides whether to refresh. If the refresh
    // fails, the session is marked for retirement (TASK-783): the NEXT turn
    // re-spawns, and its fresh proxy:open-session reports a dead connector
    // sign-in as `connector-needs-reconnect` naming the connector, rather than
    // the turn failing later at the provider with a bare 401.
    rotateSessionCredentials(ctx, ctx.sessionId);
    // TASK-1257 — a continuation this turn-end ends needs no turn-error later.
    forgetEndedContinuations(ctx, payload);

    if (keepAlive) {
      // Keepalive: the turn is complete. The real reply already streamed via
      // SSE and persisted via chat:turn-end → conversations; channel-web
      // dispatched agent:invoke fire-and-forget, so this synthesized outcome
      // is unused by the caller. Resolve the per-request waiter, leave the
      // runner WARM (no cancel), and arm the idle reaper (Task 5).
      // Idempotent across the two turn-ends one user message emits.
      resolveWaiterFor(payload?.reqId, ctx.sessionId, { kind: 'complete', messages: [] });
      resolveFoldedWaiters(ctx.sessionId, payload?.foldedReqIds);
      // TASK-1150 — a turn ended here: a hold the reaper starts after this one
      // counts from its own start (the entry's `reapHoldMs`).
      resetReapHold(ctx.sessionId);
      // TASK-833 — a session holding a since-deleted connector loses its proxy
      // session now (TASK-877), rather than on runner exit, and is reaped now.
      // The close is here, not only in the reap: a turn whose routing was
      // already under way at the delete can join the session before the
      // zero-delay reap fires, and its clearReapTimers drops the reap
      // (TASK-1150). The reap is forced: it doesn't read the row, so a
      // continuation bound by now, approved while this turn ran, doesn't hold
      // it. Both keep TASK-833's bound: the deleted key never reaches a turn
      // that starts after the one running at the delete.
      if (connectorDeletedSessions.has(ctx.sessionId)) {
        closeProxyForDeletedConnector(ctx, ctx.sessionId);
        armReapTimer(ctx, 0, { force: true });
      } else {
        armReapTimer(ctx); // the agent's idle window (WarmEntry.idleMs)
      }
      return;
    }

    // One-shot mode: the runner just finished processing the single user
    // message and is now waiting on inbox.next() for another. We don't have
    // one, so queue a cancel — the runner's inbox loop will receive it,
    // break out of its outer loop, emit event.chat-end, and exit cleanly.
    //
    // Guards:
    //   - oneShot must be true (multi-message hosts opt out).
    //   - sessionId must be an in-flight agent:invoke (skip unrelated turn-ends).
    //     Waiter map is keyed by ctx.reqId, but the IPC server stamps a
    //     fresh ctx.reqId per request, so we check via the sessionId index.
    //     Cancel target is ctx.sessionId (the session we want to terminate).
    //   - don't double-queue per session (a runner that fires turn-end
    //     twice must not queue two cancels for the same session).
    if (!oneShot) return;
    const liveReqIds = reqIdsBySession.get(ctx.sessionId);
    if (liveReqIds === undefined || liveReqIds.size === 0) return;
    if (cancelledSessions.has(ctx.sessionId)) return;
    cancelledSessions.add(ctx.sessionId);
    // Fire-and-forget. If this fails (e.g. session already terminated), the
    // sandbox-exit path will resolve the deferred as terminated and the chat
    // still completes cleanly — logging is enough.
    void bus
      .call<SessionQueueWorkInput, SessionQueueWorkOutput>(
        'session:queue-work',
        ctx,
        { sessionId: ctx.sessionId, entry: { type: 'cancel' } },
      )
      .catch((err) => {
        ctx.logger.warn('one_shot_cancel_queue_failed', {
          sessionId: ctx.sessionId,
          err,
        });
      });
  }

  // JIT (design §7/§11.5): apply a user-approved capability grant, then make
  // the conversation's session restart so the NEXT turn re-spawns with the
  // skill and resumes (the runner reads skills only at session init — main.ts
  // "frozen at spawn"). The session is ended now when it's idle, and marked to
  // restart at its next turn when a turn is in flight there (TASK-1127,
  // retireOrMarkForSkillGrant). Host-side only; never an IPC action. This hook
  // is the control-plane prep, not the answer turn: after a successful
  // Connect, channel-web's workspace re-POSTs the person's last message
  // (`resumeAfterGrant`); Slack asks them to send it again.
  async function applyCapabilityGrant(
    ctx: AgentContext,
    input: ApplyCapabilityGrantInput,
  ): Promise<ApplyCapabilityGrantOutput> {
    // TASK-100 — a catalog skill declares NO credential slots (its reach is the
    // connectors it references), so the attachment carries no credential
    // bindings: "granting" a skill simply attaches it for the user (the skill's
    // body materializes next spawn). A referenced connector's credentials are
    // bound by the connector connect/approval flow, not here.
    const credentialBindings: Record<string, string> = {};

    // 3. Attach for the user (TASK-33). Errors propagate as PluginError — the
    //    caller (the decision endpoint) maps them to an HTTP error.
    let attached = false;
    if (bus.hasService('skills:attach-for-user')) {
      const r = await bus.call<
        {
          userId: string;
          agentId: string;
          skillId: string;
          credentialBindings: Record<string, string>;
        },
        { created: boolean }
      >('skills:attach-for-user', ctx, {
        userId: input.userId,
        agentId: input.agentId,
        skillId: input.skillId,
        credentialBindings,
      });
      attached = r.created;
    }

    // 4. End the conversation's live session if it's idle, or mark it to
    //    restart at its next turn if a turn is in flight, so the next turn
    //    takes the fresh path → fresh sandbox + options.resume (it reads the
    //    now-attached skill). session:terminate clears active_session_id (not
    //    runner_session_id), so resume survives.
    await retireOrMarkForSkillGrant(
      ctx,
      input.conversationId,
      input.userId,
      'apply_capability_grant_retire_failed',
    );

    return { attached };
  }

  // TASK-688 — Stop. Interrupt the conversation's in-flight turn: queue
  // `{ type: 'interrupt' }` into its live session's inbox. The runner stops the
  // running model call / tool and STAYS WARM for the next message — that is the
  // difference from `cancel` (ends the session) and `session:terminate` (kills
  // the sandbox and errors the turn). Host-side only; the agent/runner cannot
  // reach it, and the entry carries no payload, so nothing untrusted rides it.
  //
  // ACL: `conversations:get` filters by userId (then agents:resolve), so a
  // foreign or unknown conversation throws not-found/forbidden. Those
  // PluginErrors PROPAGATE on purpose (unlike activeAliveSession, which
  // swallows) — the route maps them to a 404 and must never see a bare `false`
  // for a conversation the caller doesn't own.
  async function interruptTurn(
    ctx: AgentContext,
    input: AgentInterruptInput,
  ): Promise<AgentInterruptOutput> {
    // Without a conversation store there is no "the conversation's turn" to name.
    if (!bus.hasService('conversations:get')) return { interrupted: false };
    const conv = await bus.call<ConversationsGetInput, ConversationsGetOutput>(
      'conversations:get', ctx,
      { conversationId: input.conversationId, userId: input.userId },
    );
    // `active_req_id` is bound at POST time and cleared on chat:turn-end, so
    // null/empty means no turn is in flight. Non-null doesn't prove one is
    // running: a turn refused before it ran keeps its reqId bound until the next
    // message (TASK-1063). The interrupt below then reaches whatever that
    // session is running, if anything; an idle runner drops it.
    const reqId = conv.conversation.activeReqId;
    if (reqId === null || reqId.length === 0) return { interrupted: false };

    const candidate = conv.conversation.activeSessionId;
    const sessionId =
      candidate !== null && candidate.length > 0 ? candidate : null;
    let alive = false;
    if (sessionId !== null && bus.hasService('session:is-alive')) {
      const r = await bus.call<SessionIsAliveInput, SessionIsAliveOutput>(
        'session:is-alive', ctx, { sessionId },
      );
      alive = r.alive;
    }

    // ---- NO await between here and the check-and-add below ----
    //
    // Cold spawn: this reqId's agent:invoke has not yet queued its user message
    // (there may be no session, or only the POST-time placeholder). Record the
    // Stop; afterUserMessageQueued() queues the interrupt behind the message.
    // The has() and add() run in one synchronous step relative to that
    // function's delete-then-check, so a Stop is never lost between them.
    if (pendingMessageReqIds.has(reqId)) {
      stopRequestedReqIds.add(reqId);
      return { interrupted: true };
    }

    // Dev services on demand — a Stop calls off a restart the turn asked for
    // and hasn't swapped yet, in this same synchronous step: the interrupted
    // segment's turn-end is then NOT held, so every caller sees the turn end.
    // (During the swap itself the reqId is pending above, so the Stop waits
    // behind the restarted runner's note instead.) The set goes back off.
    const restartCalledOff = serviceRestarts.pendingFor(reqId);
    if (restartCalledOff !== undefined && !restartCalledOff.segmentEnded) {
      serviceRestarts.cancel(reqId);
      ctx.logger.info('service_restart_abandoned', { reason: 'stopped', set: restartCalledOff.set });
      void setConversationServiceSet(ctx, input.conversationId, input.userId, null, 'restart-stopped');
    }

    // The plain path: the message is queued (or this is a continuation turn
    // started by an approval — it has an active_req_id but no agent:invoke in
    // flight). Interrupt the live session directly.
    if (sessionId === null || !alive) return { interrupted: false };
    try {
      await bus.call<SessionQueueWorkInput, SessionQueueWorkOutput>(
        'session:queue-work', ctx, { sessionId, entry: { type: 'interrupt' } },
      );
    } catch (err) {
      // Lost a race with teardown: the session ended between is-alive and the
      // queue. Nothing left to stop. Anything else is a real failure — it must
      // reach the caller, not read as "stopped".
      if (err instanceof PluginError && err.code === 'unknown-session') {
        return { interrupted: false };
      }
      throw err;
    }
    return { interrupted: true };
  }

  // TASK-1127 — what a skill grant does to the conversation's session. Both
  // grant hooks call this after the skill is attached (or activated).
  //
  // Why: a session reads its skills only at spawn, so it must restart to pick
  // the skill up — but ending it under a running turn loses that turn. The
  // runner's posts get 401 and it exits at its next inbox pull, an
  // agent:invoke waiter gets `sandbox-terminated` (which @ax/conversations
  // saves into the thread), and a decision continuation's follower just waits.
  //
  // So the session is ended now only when it's idle. While a turn is in
  // flight it is MARKED instead (`respawnSessions`, as skills:proposed does),
  // and the routing retires it at its next turn. In flight means either:
  //   - an agent:invoke for this conversation is still in runAgentInvoke
  //     (`invokeInFlightFor`): a routed turn that's running, one still being
  //     assembled or cold-spawning, or one routed but not yet bound;
  //   - the row's `activeReqId` is bound: the host's durable "a turn may be
  //     running", read the same way by agent:interrupt and the idle reaper.
  //     It is the only signal for a decision continuation, which has no
  //     agent:invoke: channel-web and (TASK-1150) channel-slack bind its
  //     reqId at approve time. A stale binding (a refused turn, TASK-1063)
  //     reads as busy too: that session restarts at its next turn instead of
  //     now, which loses nothing.
  //
  // The routing retires a marked session at its next routed turn even while
  // it is still busy (a second tab, or a Slack message after its reply's
  // grace period or cap). channel-web's re-POST after a skill Connect waits
  // for a running reply to end first (TASK-1150), so it normally meets an
  // idle session.
  //
  // An idle session whose terminate fails is marked too (the failure is
  // logged as `retireFailedLog`): it may have survived, still named by the
  // row, and its next turn must not be served with the old skills. So are the
  // conversation's warm sessions when the row can't be read at all
  // (TASK-1150): that read is the one that tells idle from busy.
  //
  // 'retired': ended now. 'marked': restarts at its next turn (marked now, or
  // by a flagged turn in flight, on the session it runs on), which covers a
  // failed read that found a warm session of the conversation. 'none': no
  // live session and no turn in flight.
  async function retireOrMarkForSkillGrant(
    ctx: AgentContext,
    conversationId: string,
    userId: string,
    retireFailedLog: 'apply_capability_grant_retire_failed' | 'authored_grant_retire_failed',
  ): Promise<'retired' | 'marked' | 'none'> {
    // First, synchronously, before the lookup's first await: flag every turn
    // of this conversation in flight now (`skillGrantDuringReqIds`). The
    // lookup can't find a cold-spawning turn's session until it is up (warm)
    // and the row names it, a failed lookup can't tell which session serves
    // the conversation (its warm sessions are marked instead), and the
    // skills a cold spawn read may predate the attach. So a flagged turn marks
    // the session it runs on itself (markIfSkillGrantFlagged): a cold spawn
    // as soon as its session is up, any turn as it ends. Flagged before the
    // await, a turn that ends while the lookup runs is still flagged. Both
    // callers attach first, so a turn that starts after this reads the skill.
    // A turn flagged before its own skill read already has the skill, and its
    // mark still restarts the session at the next routed turn. A turn routed in
    // while it is still running retires it under that turn, so a spare mark
    // can cost a running turn.
    // The ownership check comes after this (the lookup), so for the flag this
    // relies on the callers, which both read `conversations:get` as the user
    // first; a flag can only restart a session, never widen one.
    let flagged = false;
    for (const [reqId, inFlight] of invokeConversationByReqId) {
      if (inFlight !== conversationId) continue;
      skillGrantDuringReqIds.add(reqId);
      flagged = true;
    }
    const live = await activeAliveSession(ctx, conversationId, userId);
    // The read failed, so idle can't be told from busy: mark the
    // conversation's warm sessions (TASK-1150). Scanned even when a turn is
    // flagged: a flagged turn not routed yet, or any turn routed in before a
    // flagged one ends, must find the mark, or it runs without the skill.
    if (live === 'lookup-failed') {
      const marked = markWarmSessionsOf(ctx, conversationId, userId);
      return marked || flagged ? 'marked' : 'none';
    }
    // Nothing to end or mark now; each flagged turn marks the session it runs
    // on (markIfSkillGrantFlagged).
    if (live === null) return flagged ? 'marked' : 'none';
    // Asked AFTER the lookup's awaits, so a turn that started meanwhile counts.
    const bound = typeof live.activeReqId === 'string' && live.activeReqId.length > 0;
    if (invokeInFlightFor(conversationId) || bound) {
      respawnSessions.add(live.sessionId);
      ctx.logger.info('skill_grant_restart_deferred', { sessionId: live.sessionId });
      return 'marked';
    }
    try {
      await bus.call('session:terminate', ctx, { sessionId: live.sessionId });
      return 'retired';
    } catch (err) {
      ctx.logger.warn(retireFailedLog, {
        conversationId,
        err: err instanceof Error ? err : new Error(String(err)),
      });
      // The session may have survived, still named by the row, with the old
      // skills: the next turn would route into it. Mark it, so that turn
      // retires it instead (and spawns fresh even if that terminate fails too).
      respawnSessions.add(live.sessionId);
      ctx.logger.info('skill_grant_restart_deferred', { sessionId: live.sessionId });
      return 'marked';
    }
  }

  // Resolve the conversation's ACTIVE + ALIVE session id (or null), with the
  // row's bound request (`activeReqId`) from the same read. Shared by the
  // catalog + authored grant paths (end or mark). Null: the row names no live
  // session (with keepAlive, none this host keeps warm), or conversations:get
  // / session:is-alive isn't on the bus. A read that throws (the row's or
  // is-alive's) is logged and answers 'lookup-failed' (TASK-1150): the grant
  // then marks the conversation's warm sessions, those opened for that user
  // (markWarmSessionsOf), so the next turn restarts with the skill. It used
  // to answer null, and an idle session's next turn ran without the skill.
  async function activeAliveSession(
    ctx: AgentContext,
    conversationId: string,
    userId: string,
  ): Promise<{ sessionId: string; activeReqId: string | null } | null | 'lookup-failed'> {
    if (!bus.hasService('conversations:get') || !bus.hasService('session:is-alive')) return null;
    try {
      const conv = await bus.call<ConversationsGetInput, ConversationsGetOutput>(
        'conversations:get', ctx, { conversationId, userId },
      );
      const candidate = conv.conversation.activeSessionId;
      if (candidate === null || candidate.length === 0) return null;
      if (keepAlive && !warmSessions.has(candidate)) return null;
      const alive = await bus.call<SessionIsAliveInput, SessionIsAliveOutput>(
        'session:is-alive', ctx, { sessionId: candidate },
      );
      return alive.alive
        ? { sessionId: candidate, activeReqId: conv.conversation.activeReqId }
        : null;
    } catch (err) {
      ctx.logger.warn('active_session_lookup_failed', {
        conversationId,
        err: err instanceof Error ? err : new Error(String(err)),
      });
      return 'lookup-failed';
    }
  }

  // Phase 4 PR-B — apply a user-approved authored-skill capability grant. The
  // host re-derives authored-ness (D-B7: server-authoritative); a skillId not
  // found in the agent's drafted skills signals not-authored → the channel-web
  // route falls back to the catalog grant. When it IS a draft, approve its
  // proposalDelta (hosts/slots/packages; mcp deferred — D-B2), write approval
  // rows, then activate: credential delta → re-spawn; host/pkg-only → live widen.
  async function applyAuthoredCapabilityGrant(
    ctx: AgentContext,
    input: ApplyAuthoredCapabilityGrantInput,
  ): Promise<ApplyAuthoredCapabilityGrantOutput> {
    // 1. Re-resolve the agent's authored drafts — the HOST is the authority on
    //    which path runs (D-B7). A skillId that is not a draft is a catalog
    //    skill; signal not-authored so the route falls back to the catalog grant.
    //
    //    FIX 2 (catalog isolation): wrap the bus.call in try/catch. If
    //    agents:resolve-authored-skills throws (a skills-store read hiccup,
    //    quarantine-get error, etc.) we return not-authored so the route falls
    //    back to the independent catalog grant — catalog approvals must not be
    //    broken by store or DB outages that are unrelated to the catalog path.
    let drafts: AuthoredResolvedSkillForOrch[] = [];
    if (bus.hasService('agents:resolve-authored-skills')) {
      try {
        const r = await bus.call<
          { ownerUserId: string; agentId: string },
          AgentsResolveAuthoredSkillsOutput
        >('agents:resolve-authored-skills', ctx, {
          ownerUserId: input.userId,
          agentId: input.agentId,
        });
        drafts = r.skills;
      } catch (err) {
        // Resolve failure: treat as "not an authored skill" so the catalog grant
        // path stays available. A store/DB hiccup here must not block
        // catalog-skill approvals (they are independent).
        ctx.logger.warn('authored_grant_resolve_failed', {
          agentId: input.agentId,
          skillId: input.skillId,
          err: err instanceof Error ? err.message : String(err),
        });
        return { applied: false, reason: 'not-authored' };
      }
    }
    const draft = drafts.find((s) => s.id === input.skillId);
    if (draft === undefined) return { applied: false, reason: 'not-authored' };

    // TASK-100 — a skill declares NO capabilities, so there is nothing per-skill
    // to approve into the caps wall: "approving" an authored skill simply flips
    // its pending draft to active so its instruction body materializes next
    // spawn. (A skill's connector reach comes from the connectors it references,
    // which an admin defines — not from here.)
    //
    // Flip the authored row pending→active (TASK-76, §D3). Status-guarded in the
    // store (only a pending row flips; quarantined stays quarantined). Fail-loud:
    // a flip error propagates rather than silently leaving the skill stuck
    // pending. hasService-guarded — a preset without @ax/skills (CLI stub) no-ops.
    if (bus.hasService('skills:authored-activate')) {
      await bus.call('skills:authored-activate', ctx, {
        ownerUserId: input.userId,
        agentId: input.agentId,
        skillId: input.skillId,
      });
    }

    // The My Skills "approve early" path has no conversation, so the session
    // step below is skipped when absent.
    const convId = input.conversationId;

    // A freshly-active instruction-only skill has no credential/host reach of
    // its own, so there is nothing to live-widen here: the skill's body
    // materializes on the next turn's spawn. (Its referenced connectors' reach
    // is wired by the skill→connector bridge.) So the conversation's session
    // is ended now when it's idle, or marked to restart at its next turn when
    // a turn is in flight there (TASK-1127, retireOrMarkForSkillGrant). Either
    // way the next turn cold-spawns with the now-active skill's body in the
    // union, which is what `respawned` reports.
    let respawned = false;
    if (convId !== undefined) {
      respawned =
        (await retireOrMarkForSkillGrant(
          ctx,
          convId,
          input.userId,
          'authored_grant_retire_failed',
        )) !== 'none';
    }
    return { applied: true, respawned };
  }

  return {
    runAgentInvoke,
    onChatEnd,
    onTurnEnd,
    onSessionTerminate,
    applyCapabilityGrant,
    interruptTurn,
    applyAuthoredCapabilityGrant,
    onHttpEgress,
    onSkillsProposed,
    onSystemPromptAugmentChanged,
    onAgentDeleted,
    onConnectorDeleted,
    onTurnEndHold,
    onTurnSegmentEnd,
    onToolPreCall,
    onChatResume,
    restartWithServices,
    stopServices,
  };
}

// A distinct error type so the runAgentInvoke finally block can tell "we timed out"
// apart from "something else went wrong awaiting the deferred."
class ChatTimeoutError extends Error {
  constructor(ms: number) {
    super(`agent:invoke timed out after ${ms}ms`);
    this.name = 'ChatTimeoutError';
  }
}

// TASK-153 — `services:validate` returned a non-clean verdict on the folded
// connector dev services. Distinct from the cross-connector collision (thrown by
// the fold itself) so the catch can map BOTH to the same coarse terminated
// `reason` while keeping the named cause on the audit outcome. The reason string
// (which may name the offending descriptor field) stays host-side; only the
// coarse `connector-services-invalid` reason crosses to the client.
class ConnectorServicesInvalidError extends Error {
  constructor(public readonly verdictReason: string) {
    super(`connector dev services failed validation: ${verdictReason}`);
    this.name = 'ConnectorServicesInvalidError';
  }
}

/**
 * Translate `@ax/credential-proxy`'s `proxyEndpoint` (either `unix:///path/to/sock`
 * or `tcp://host:port`) into the boundary-agnostic `ProxyConfig` shape that
 * threads into `sandbox:open-session`. Subprocess sandbox uses the TCP
 * loopback URL as `endpoint`; k8s sandbox passes through the Unix socket
 * path so the runner-side bridge can convert it to a local TCP port inside
 * the sandbox (where the runner has no other network reach).
 */
/** Per-session proxy token: 32 lowercase hex (mirrors ProxyConfigSchema). */
const PROXY_AUTH_TOKEN_FORMAT = /^[0-9a-f]{32}$/;

function endpointToProxyConfig(
  rawEndpoint: string,
  caCertPem: string,
  envMap: Record<string, string>,
  proxyAuthToken: unknown,
): ProxyConfig {
  // TASK-784 — the token is the proxy's caller credential (TASK-158) and the
  // runner refuses to boot without one (TASK-704). Fail closed HERE, before a
  // sandbox is spawned, rather than letting the sandbox schema (or the runner)
  // refuse it later. The value is never echoed into the error. (This covers a
  // proxy config built here — the only one the orchestrator produces. Since
  // TASK-838 the sandbox input schema also requires `proxyConfig` itself, so a
  // session opened without one is refused at the sandbox boundary too.)
  if (typeof proxyAuthToken !== 'string' || !PROXY_AUTH_TOKEN_FORMAT.test(proxyAuthToken)) {
    throw new PluginError({
      code: 'invalid-proxy-auth-token',
      plugin: PLUGIN_NAME,
      message: 'proxy:open-session returned no well-formed proxyAuthToken',
    });
  }
  const token = { proxyAuthToken };
  if (rawEndpoint.startsWith('unix://')) {
    return {
      unixSocketPath: rawEndpoint.slice('unix://'.length),
      caCertPem,
      envMap,
      ...token,
    };
  }
  if (rawEndpoint.startsWith('tcp://')) {
    return {
      endpoint: 'http://' + rawEndpoint.slice('tcp://'.length),
      caCertPem,
      envMap,
      ...token,
    };
  }
  throw new PluginError({
    code: 'invalid-proxy-endpoint',
    plugin: PLUGIN_NAME,
    message: `unrecognized proxy endpoint scheme: ${rawEndpoint}`,
  });
}

// ---------------------------------------------------------------------------
// TASK-66 (out-of-git Part B / B1) — persist the user turn into the display
// event log host-side.
//
// The display event log (the redisplay SoT) needs the user's own message so a
// reloaded chat renders the user's bubble. The runner's `event.turn-end` only
// ships tool/assistant turns; firing a runner-side user turn-end would trip
// the host's turn-end side effects (the conversationId-keyed SSE done-frame
// closer, one-shot keep-warm, clear-active-req-id). So the host persists the
// user turn here instead, off the turn-end path.
//
// The display content = the typed text as a text block + any attachment
// contentBlocks (the chat UI renders an `attachment` block as a download
// chip). I2: we call `conversations:append-event` over the bus with a
// duck-typed payload (no @ax/conversations import). Gated on the hook being
// registered. A failed save is reported to the caller (TASK-1059): the hook
// already retried a checkout that never got a connection, and a message still
// not saved ends the turn before anything runs, because a reply to a message
// missing from the transcript is the gap the person would find on reload.
// conversationId is host-stamped on ctx.
// ---------------------------------------------------------------------------
interface AppendEventCall {
  conversationId: string;
  kind: 'turn';
  role: 'user';
  payload: { blocks: unknown[] };
}

async function persistUserDisplayTurn(
  bus: HookBus,
  ctx: AgentContext,
  message: AgentMessage,
): Promise<boolean> {
  const conversationId = ctx.conversationId;
  if (conversationId === undefined) return true;
  if (!bus.hasService('conversations:append-event')) return true;

  const text = typeof message.content === 'string' ? message.content : '';
  const attachmentBlocks = Array.isArray(message.contentBlocks)
    ? message.contentBlocks
    : [];
  const blocks: unknown[] = [
    ...(text.length > 0 ? [{ type: 'text', text }] : []),
    ...attachmentBlocks,
  ];
  // Nothing displayable (no text, no blocks) → nothing to persist.
  if (blocks.length === 0) return true;

  try {
    await bus.call<AppendEventCall, void>(
      'conversations:append-event',
      ctx,
      { conversationId, kind: 'turn', role: 'user', payload: { blocks } },
    );
    return true;
  } catch (err) {
    // Codes only: the database's own message can carry a host, a user or a
    // query value, and the bus copies it into its wrap.
    ctx.logger.error('orchestrator_persist_user_turn_failed', {
      conversationId,
      ...faultLogFields(err),
    });
    return false;
  }
}
