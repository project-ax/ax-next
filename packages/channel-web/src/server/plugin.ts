import {
  makeAgentContext,
  type AgentContext,
  type HookBus,
  type Plugin,
} from '@ax/core';
import { createChunkBuffer, type ChunkBuffer } from './chunk-buffer.js';
import { createMemoryEventsHandler } from './memory-events.js';
import { makeAgentBootstrapHandler } from './routes-agent-bootstrap.js';
import { makeAgentIdentityHandlers } from './routes-agent-identity.js';
import { makeAllowHostHandler } from './routes-allow-host.js';
import { registerAttachmentsRoutes } from './routes-attachments.js';
import { registerChatRoutes } from './routes-chat.js';
import { makeConnectionsHandlers } from './routes-connections.js';
import { makeRememberedSitesHandlers } from './routes-remembered-sites.js';
import { registerWorkspaceRoutes } from './routes-workspace.js';
import { registerArtifactsRoutes } from './routes-artifacts.js';
import { registerSharedArtifactsRoutes } from './routes-shared-artifacts.js';
import {
  createBufferFillSubscriber,
  createPermissionCardFillSubscriber,
  createPhaseFillSubscriber,
  createSseHandler,
  createTurnEndEvictor,
  createTurnErrorFillSubscriber,
  type RouteRequest,
  type RouteResponse,
} from './sse.js';
import type { PermissionRequest, PhaseEvent, StreamChunk } from './types.js';

const PLUGIN_NAME = '@ax/channel-web';

// ---------------------------------------------------------------------------
// @ax/channel-web host-side plugin shell.
//
// Today: registers GET /api/chat/stream/:reqId for browser SSE consumers
// (Task 7 of Week 10–12). Tasks 9–13 extend this same plugin with the
// rest of the /api/chat/* surface (POST messages, GET conversations, etc.)
// — those slices land here so channel-web's wire surface stays in one
// place.
//
// Single-replica only (J8) — the chunk buffer is in-process. The k8s
// chart enforces this by failing `helm template` for replicas > 1
// (ax-next.validateHostReplicas, ARCH-1). Multi-replica fan-out is a
// tracked follow-up that swaps the in-process chunk buffer for a redis
// stream / pg-logical replication path; the SSE handler stays the same.
//
// Manifest:
//   - registers: nothing (the API surface is HTTP routes, not bus hooks).
//   - calls: http:register-route, auth:require-user, agents:resolve,
//     agents:list-for-user, conversations:get-by-req-id,
//     conversations:create / :get / :list / :delete,
//     agent:invoke. All hard — the chat-flow surface can't function without
//     any of them.
//     TASK-230 adds no hard call: the agent-workspace routes read through
//     conversations:list / conversations:get (already declared) plus the
//     optional agent-activity:get. (It used to reach for session:is-alive as
//     well; TASK-498 took that away — the roster's state word now comes off
//     the activity record, because sandbox liveness was answering a different
//     question. One fewer capability, and a smaller manifest for it.)
//     TASK-231 adds no hard call either: the
//     activity feed reads the optional routines:recent-fires-for-agent and
//     routines:list, and degrades to an empty feed without them.
//     TASK-909 adds no hard call either: the Tasks page (GET
//     /api/workspace/tasks) reads the optional routines:list and answers an
//     empty list without it.
//     TASK-910 adds no hard call either: the task page reads the optional
//     routines:get and routines:recent-fires and answers 404 without them,
//     and clears notes through the optional routines:clear-notes, answering
//     503 without it.
//     TASK-911 adds no call either: a check-in's page reads the same optional
//     routines:get and routines:recent-fires, then its conversation through
//     the hard conversations:get, and answers 404 without routines.
//     TASK-932 adds no hard call either: Today's queue, its single-row read
//     and the approve, dismiss and undo answers name the task an approval was
//     held in through the optional routines:tasks-for-conversations, and say
//     "Held during an unattended run" without it. Since TASK-933 only an open
//     row is labelled, so a resolved row's answers and the undo poll's reads
//     never call it.
//     TASK-931 adds no hard call either: a task's owner replies through the
//     optional routines:reply, answering 503 without it, and the task page
//     reads their replies through the optional routines:recent-replies,
//     showing none without it.
//     TASK-949 adds no hard call either: a task's owner changes its steps
//     through the optional routines:set-steps, answering 503 without it.
//     TASK-951 adds no hard call either: a task's owner sets or removes a
//     "get-done" task's finish date through the optional
//     routines:set-finish-by, answering 503 without it. The date itself
//     reaches the Tasks page and the task page on the routines:list and
//     routines:get views they already read.
//     TASK-950 adds no hard call either: Mark done goes through the optional
//     routines:complete, and Not yet and Reopen through the optional
//     routines:reopen, each answering 503 without its hook. Both read the
//     caller's own task first, the task page's read (the optional
//     routines:get and routines:recent-fires), and answer 404 without it.
//     TASK-953 adds no hard call either: a task's owner copies it through the
//     optional routines:duplicate, answering 503 without it.
//     TASK-234 (AW-13) added no hard call either: the Memory tab's reads were
//     optional hooks gated on bus.hasService (TASK-770). TASK-989 removed the
//     memory:rules:* pair (Instructions are @ax/agents rows now);
//     memory:learned:read went with @ax/memory-strata (TASK-608).
//     TASK-235 (AW-14) adds no hard call either: the rail's four blocks read
//     tool-policy:*, agent-activity:get, tool:list, the two grant records and
//     decisions:count, every one of them optional and every one of them with a
//     degradation that says "unknown", never "empty". It CLOSES two half-wired
//     windows in doing so — tool-policy:list-capabilities (opened by TASK-224)
//     and agent-activity:get (opened by TASK-229) now have production
//     consumers.
//   - subscribes: chat:stream-chunk (fills the buffer + per-connection
//     filter), chat:phase (single-slot phase memory + per-connection
//     filter), chat:turn-end (host-side eviction so the buffer doesn't
//     grow unbounded for streams nobody listens to), chat:turn-error
//     (durable terminal-error replay), chat:permission-request (the JIT
//     bundled approval card — surfaced per-connection only, matched by
//     ctx.conversationId; declared here for visibility, the subscription
//     itself lives in createSseHandler's cleanup() lifecycle).
//     memory:conversation-activity (TASK-626 — per-connection only, in
//     memory-events.ts; filtered by conversationId + userId, ids only).
//     Its memory:status read is an optionalCall, not a call, same reasoning
//     as the other optional reads above: the route gates on bus.hasService
//     and answers 503 without it.
// ---------------------------------------------------------------------------

export interface ChannelWebServerConfig {
  /**
   * The configured chat run timeout (ms) — the max a single turn can stay live
   * before the orchestrator terminates it (AX_CHAT_TIMEOUT_MS; default 10 min).
   * Used ONLY to size the chunk buffer's orphaned-cursor-shell reap ceiling so
   * it always exceeds the max live turn duration (TASK-23 / Codex P2): a shell
   * reaped while its turn is still streaming would reset the seq cursor to 1 and
   * silently drop output for a connected client. Optional — the buffer falls
   * back to its own conservative default when unset. This is NOT a fresh source
   * of truth for the timeout (the orchestrator owns that); it's a sizing hint.
   */
  chatTimeoutMs?: number;
  /**
   * The longest any one turn may run (ms): the chart's turn cap. A per-agent
   * turn limit can reach it, so the cursor-shell reap ceiling sizes from it
   * rather than from the 10 min default timeout. The ceiling sizes from the
   * larger of this and `chatTimeoutMs`; sizing hint only.
   */
  maxTurnMs?: number;
}

// How far above the configured chat timeout the cursor-shell reap ceiling sits,
// so a turn that runs right up to the timeout still has its shell preserved
// until the orchestrator's terminal chat:turn-error fires (which evicts it).
const SHELL_AGE_SLACK_MS = 5 * 60_000;

/** Options for the chunk buffer's shell reap ceiling; `{}` keeps its default. */
export function chunkBufferOptsFor(config: {
  chatTimeoutMs?: number;
  maxTurnMs?: number;
}): { shellMaxAgeMs?: number } {
  // The longer of the two: a turn cap below the default timeout must not reap
  // a shell while a default-length turn still streams.
  const sizes = [config.maxTurnMs, config.chatTimeoutMs].filter(
    (n): n is number => n !== undefined && n > 0,
  );
  return sizes.length > 0 ? { shellMaxAgeMs: Math.max(...sizes) + SHELL_AGE_SLACK_MS } : {};
}

export function createChannelWebServerPlugin(
  config: ChannelWebServerConfig = {},
): Plugin {
  let buffer: ChunkBuffer | undefined;
  const unregisterRoutes: Array<() => void> = [];
  let busRef: HookBus | undefined;

  return {
    manifest: {
      name: PLUGIN_NAME,
      version: '0.0.0',
      registers: [],
      calls: [
        'http:register-route',
        'auth:require-user',
        'agents:resolve',
        'agents:list-for-user',
        // First-run personal-agent bootstrap (POST /api/agents/bootstrap)
        // creates the user's own agent with the wildcard tool scope, exactly
        // like onboarding's Default Agent, in first-run setup
        // (`bootstrap: 'pending'`, TASK-989). Hard dep — the route is dead
        // without it.
        'agents:create',
        'conversations:get-by-req-id',
        'conversations:create',
        'conversations:get',
        'conversations:list',
        'conversations:delete',
        'conversations:set-title',
        'agent:invoke',
        // JIT (TASK-36) — the permission-decision endpoint applies a
        // user-approved capability grant via the orchestrator. Orchestrator +
        // channel-web always co-deploy in presets/k8s, so this is a hard dep.
        'agent:apply-capability-grant',
        // Phase 3 — attachments & artifacts.
        'attachments:store-temp',
        'attachments:commit',
        'attachments:download',
        // TASK-1300 — a web page a person downloads goes out as its guard-page copy (page-download-copy.ts).
        'attachments:download-copy',
        // Agent artifacts — the owner routes (routes-artifacts.ts). Hard deps:
        // channel-web co-deploys with @ax/attachments, which registers them.
        'artifacts:list',
        'artifacts:get',
        'artifacts:read',
        'artifacts:rename',
        'artifacts:restore',
        'artifacts:delete',
        'artifacts:set-link',
        'artifacts:mint-view-token',
        // …and the link-holder routes (routes-shared-artifacts.ts), which also
        // read and mint by share code through the two hooks above.
        'artifacts:resolve-share-code',
        // TASK-37 — the reactive egress wall's grant route calls the
        // host-internal proxy:add-host service hook. channel-web only loads in
        // the k8s preset, which always loads @ax/credential-proxy, so this is a
        // hard dep (the route and channel-slack's host-prompt Allow are the
        // only two callers — the untrusted runner can't reach this hook over
        // IPC).
        'proxy:add-host',
        // TASK-42 — the Settings "Connections" surface composes a per-(user,
        // agent) merged skills read here (the BFF — it can't live in @ax/skills
        // without forming a @ax/skills → agents:resolve boot cycle). channel-web
        // always co-deploys with @ax/skills in presets/k8s, so these are hard
        // deps. detach-for-user is host-internal: this CSRF-gated route is its
        // only caller (the untrusted runner can't reach it over IPC).
        'skills:list',
        'skills:list-user-attachments',
        'skills:detach-for-user',
        // TASK-126 — the same surface's self-install (POST
        // /api/chat/connections/:agentId/skills). Called ungated, like
        // its detach sibling, and host-internal for the same reason. Was
        // undeclared until TASK-770's guard found it.
        'skills:attach-for-user',
      ],
      optionalCalls: [
        { hook: 'agents:can-manage-routines', degradation: 'standing routine approval is unavailable; decisions remain once-only' },
        {
          hook: 'models:get-policy',
          degradation: 'personal-agent bootstrap uses the built-in Sonnet model',
        },
        {
          // The chat agent picker (GET /api/chat/agents) surfaces team agents
          // the user belongs to by resolving the user's teamIds here.
          // teams:list-for-user is k8s-preset-only; a preset without @ax/teams
          // degrades the picker to personal agents.
          hook: 'teams:list-for-user',
          degradation:
            'team agents are omitted from the chat agent picker (personal agents only)',
        },
        {
          // TASK-44 — when the user clicks "Always for this agent" on the
          // reactive-wall card, the allow-host route keeps the site on the
          // agent via host-grants:grant (beside the live proxy:add-host
          // widen, or on its own once the session has ended), only after
          // agents:resolve admits the person to that agent. An agent's sites
          // belong to the agent (TASK-1212), so on a team agent one Allow
          // covers every member. TASK-131 — the Settings
          // "Allowed sites" section's proactive "Add a site" also grants
          // through this hook (POST /api/chat/allowed-sites/:agentId, personal
          // agents only); without host-grants that add returns 503 (the grant
          // cannot persist — no silent success).
          hook: 'host-grants:grant',
          degradation:
            'the reactive-wall "Always for this agent" button persists nothing across sessions (the live proxy:add-host grant still applies for the current session); the Settings "Add a site" control returns 503',
        },
        {
          // TASK-54 — an agent's allowed sites, read by agent (TASK-1212: on a
          // team agent, every member's adds) for the agent settings'
          // "Granted by you" group and the Settings "Allowed sites" per-agent
          // read. host-grants is k8s-preset-only; a preset without it
          // degrades both to empty.
          hook: 'host-grants:list',
          degradation:
            'the Settings "Allowed sites" panel shows no persisted hosts (the live reactive wall still applies per session)',
        },
        {
          // The Settings "Allowed sites" one-list view reads every site the
          // user added across all their agents. Same k8s-preset-only
          // degradation as host-grants:list.
          hook: 'host-grants:list-for-user',
          degradation:
            'the Settings "Allowed sites" one-list panel shows no persisted hosts',
        },
        {
          // TASK-54 — Revoke takes a site off the agent so it is not re-loaded
          // into the next session's allowlist. Since TASK-1212 that is for
          // everyone who uses the agent, and host-grants checks no ACL, so the
          // routes ask first: a personal agent's owners (agents:resolve's
          // `isOwner`, TASK-1246), or a team agent's managers
          // (agents:can-manage-connectors, from its settings only; Settings ›
          // Sites refuses team agents). Degrades to an idempotent no-op
          // without host-grants.
          hook: 'host-grants:revoke',
          degradation:
            'the Settings "Allowed sites" Revoke control is a no-op (no persisted grants to remove)',
        },
        {
          // TASK-444 — "Not now" on a capability grant is recorded durably on
          // the (user, agent, grant) triple through the generic KV store, so
          // the question is not asked again by EITHER reader: the workspace
          // mount read-back or the pending-card replay on stream open. Both
          // consult the same marker, so a refusal we could not write comes
          // back on both.
          hook: 'storage:set',
          degradation:
            '"Not now" on a capability grant cannot be recorded; POST /api/workspace/grants/decline answers 503 and the grant is asked again on the next workspace mount AND on the next chat stream open',
        },
        {
          // TASK-444 — the read side of the same marker: one prefix scan per
          // GET /api/workspace/grants AND per SSE stream open (the TASK-82
          // pending-card replay reads through the same filter), dropping what
          // the person already turned down. Without it both paths answer
          // exactly as they did before the card.
          hook: 'storage:list-prefix',
          degradation:
            'neither GET /api/workspace/grants nor the chat stream can tell which grants were already declined, so every pending grant is offered again on each workspace mount and each stream open',
        },
        {
          // TASK-482 — housekeeping for the same markers. A "Not now" stops
          // meaning anything once the card it answered is gone or has been
          // re-raised, and GET /api/workspace/grants drops those rows on the
          // scan it was already doing. An EXACT-key delete, deliberately:
          // `storage:delete-prefix` on one of these keys would also take every
          // key that extends it (`…:abc` is a prefix of `…:abcd`), which is a
          // sibling grant's refusal.
          //
          // The reclaim passes `ifValueEquals`, and an implementation of this
          // hook MUST honour it: the decision to drop a marker is made from a
          // snapshot, and a "Not now" written into that key in the meantime is
          // destroyed by an unconditional delete. Ignoring the guard is not a
          // degradation, it is the bug — a backend that cannot compare values
          // should not register this hook at all and take the no-op below.
          hook: 'storage:delete',
          degradation:
            'declined-grant markers are never reclaimed, so the per-user prefix scan behind GET /api/workspace/grants grows with every "Not now" ever given (correct answers, slower reads)',
        },
        {
          // Same feed: this supplies the routine's AUTHORED name for each row.
          // Without it the rows say "Routine unavailable" — a worse label, but
          // never a wrong one, and never a dropped row. The Tasks page
          // (TASK-909, GET /api/workspace/tasks) reads this hook too, as its
          // only source: without it nobody can have a task, so it answers an
          // empty list.
          hook: 'routines:list',
          degradation:
            'the Tasks page lists no tasks',
        },
        {
          // TASK-910 — the task page reads the task itself, and only for the
          // caller's own task, then its check-ins. Both come from
          // @ax/routines, so the page answers 404 without either. TASK-911's
          // check-in page reads both too, and so do TASK-950's Mark done and
          // Not yet or Reopen, before they write.
          hook: 'routines:get',
          degradation:
            'the task page (GET /api/workspace/tasks/:agentId/:routineId) and its check-ins (GET /api/workspace/tasks/:agentId/:routineId/checkins/:conversationId), Mark done (POST .../complete) and Not yet or Reopen (POST .../reopen) answer 404, because without @ax/routines there are no tasks',
        },
        {
          hook: 'routines:recent-fires',
          degradation:
            'the task page, its check-ins, Mark done and Not yet or Reopen answer 404, as they do without routines:get (both come from @ax/routines)',
        },
        {
          // TASK-910 — Clear notes. The service decides who may (the task's
          // owner), under its own lock.
          hook: 'routines:clear-notes',
          degradation:
            'Clear notes on the task page (DELETE /api/workspace/tasks/:agentId/:routineId/notes) answers 503 and the notes stay',
        },
        {
          // TASK-932 — Today names the task a check-in's approval came from. A label
          // only: the service answers for the caller's own tasks, and nothing
          // authorizes on it.
          hook: 'routines:tasks-for-conversations',
          degradation:
            'an approval held during a task check-in reads "Held during an unattended run" instead of naming its task, and Today offers no Open task link',
        },
        {
          // TASK-931 — a task's owner replies to their agent about it. The
          // service decides who may (the task's owner), under the routine's
          // row lock, and whether a check-in starts.
          hook: 'routines:reply',
          degradation:
            'the reply box on the task page (POST /api/workspace/tasks/:agentId/:routineId/replies) answers 503 and nothing is sent',
        },
        {
          // TASK-931 — the task page's Updates show the owner's replies, read
          // after the caller's own task is decided (`ownTaskOr404`).
          hook: 'routines:recent-replies',
          degradation: 'the task page shows no replies in its Updates thread',
        },
        {
          // TASK-949 — a task's owner changes its steps on the task page. The
          // service decides who may (the task's owner), under the routine's
          // row lock.
          hook: 'routines:set-steps',
          degradation:
            'the task page shows a get-done task\'s steps but can\'t change them: adding, ticking, rewording or deleting one (POST /api/workspace/tasks/:agentId/:routineId/steps) answers 503',
        },
        {
          // TASK-951 — a person sets or removes a "get-done" task's finish
          // date. The service decides who may (the task's owner), under the
          // routine's row lock.
          hook: 'routines:set-finish-by',
          degradation:
            'Setting or removing a finish date on the task page (PUT /api/workspace/tasks/:agentId/:routineId/finish-by) answers 503 and the date stays as it was',
        },
        {
          // TASK-950 — Mark done. The route reads the caller's own task first
          // (so only its owner can be told no), and the service decides who
          // may (the owner, with `edit`) under the routine's row lock.
          hook: 'routines:complete',
          degradation:
            'Mark done on the task page and on Today (POST /api/workspace/tasks/:agentId/:routineId/complete) answers 503 and the task keeps checking in',
        },
        {
          // TASK-950 — Not yet, and Reopen on a Done task: a reply that also
          // takes back the agent's claim, or runs a Done task again.
          hook: 'routines:reopen',
          degradation:
            'Not yet and Reopen (POST /api/workspace/tasks/:agentId/:routineId/reopen) answer 503 and nothing is sent',
        },
        {
          // TASK-953 — a task's owner copies it, paused, from the task page.
          // The service decides who may (the task's owner), and its store
          // decides the owner again under the task's row lock.
          hook: 'routines:duplicate',
          degradation:
            'Duplicate on the task page (POST /api/workspace/tasks/:agentId/:routineId/duplicate) answers 503 and makes no copy',
        },
        {
          // TASK-739 — the Connectors tab lists this agent's effective
          // connector set (the same union a session opens with), and every
          // per-connector route (details, tool verdicts, remove) checks
          // the connector is in it first. Every one of those routes is
          // hasService-gated; TASK-757 declares it here so the manifest names
          // the dependency the routes already degrade without.
          hook: 'connectors:list-effective',
          degradation:
            'the Connectors tab list, a connector\'s details, its tool verdicts, Remove and adding a key-based connector all answer 503 (there is no list of what this agent may use to check against)',
        },
        {
          // TASK-741 — the Connectors tab's "Sign-in expired" icon. A stored
          // marker read, never a token refresh.
          hook: 'mcp-oauth:status-batch',
          degradation:
            'connector rows never show "Sign-in expired"; a connector whose sign-in was rejected looks healthy until it is used',
        },
        {
          // TASK-741 — the Connectors tab's "Can't reach it" icon, from the
          // inventory cache (no probe on render).
          hook: 'connectors:inventory-status-batch',
          degradation:
            'connector rows never show "Can\'t reach it"; an unreachable connector looks healthy until it is used',
        },
        {
          // Slice 4 — "Signed in as": the rail names the person who signed an
          // agent in to a connector (display name, else email). Looked up per
          // read, not stored — names change. TASK-1247 — the roster and the
          // agent view name who shared an agent with the reader (display name
          // only, never an email), looked up the same way.
          hook: 'auth:get-user',
          degradation:
            'a connector row says "Signed in by someone" instead of naming the person (and "you" is still said to the viewer who did); the "Shared by" line on a shared agent names nobody',
        },
        {
          // TASK-795 — the Connectors tab's "Not signed in yet" icon. A vault
          // presence read (the same lookup order and authz as
          // credentials:get), never a token refresh.
          hook: 'credentials:has',
          degradation:
            'connector rows never show "Not signed in yet"; a connector nobody signed in to looks healthy until it is used',
        },
        {
          // TASK-742 — a connector's details view lists the server's tools.
          hook: 'connectors:describe-tools',
          degradation:
            'a connector\'s details view (TASK-742) cannot list the server\'s tools: it shows only the choices this agent already holds and says the list is unknown',
        },
        {
          // TASK-744 — names the connector behind a connector tool's opaque
          // namespace in the agent's step panels ("Linear · Create issue").
          hook: 'connectors:tool-labels',
          degradation:
            'Connector tool steps are named by the tool name alone, without the connector they belong to',
        },
        {
          // TASK-235 (AW-14) — "What it may do alone" is generated from the
          // enforced policy table. Without @ax/tool-policy the block says it
          // cannot show the rules rather than showing none: an empty
          // permissions list reads as "this agent has no reach", which is the
          // dangerous direction to be wrong in (design H4).
          hook: 'tool-policy:list-capabilities',
          degradation:
            'the rail says it cannot show what the agent may do alone, rather than showing an empty list',
        },
        {
          // Same block: the verdict on a tool no rule describes comes from the
          // evaluator, never from a copy of the rule table here. Without it the
          // catalog rows are omitted and the list is flagged incomplete.
          hook: 'tool-policy:evaluate',
          degradation:
            'the rail omits the tools no rule describes and says the list is incomplete',
        },
        {
          // Same block: the tool catalog supplies the MCP and unmapped rows.
          hook: 'tool:list',
          degradation:
            'the rail cannot list third-party (MCP) tools or undescribed ones, and says the list is incomplete',
        },
        {
          // TASK-235 — the "Right now" line. TASK-498 widened it: the roster's
          // working/resting word is read off this same record, because a
          // running TURN is what "Working" means and sandbox liveness (the old
          // signal) stayed true through every warm idle gap.
          hook: 'agent-activity:get',
          degradation:
            'every agent reads as resting and the rail shows that state word alone — nothing is reporting turns, and a guess would be worse than a blank',
        },
        {
          // TASK-235 — "Granted by you" also covers what a person approved at a
          // skill's or connection's install gate. Without @ax/skills those rows
          // are absent and the group says the record is incomplete.
          hook: 'skills:approved-caps-list',
          degradation:
            'the rail\'s "Granted by you" group omits capabilities approved at a skill or connection install gate',
        },
        {
          // Same group's Revoke control. Without the writer the control is not
          // rendered at all — a button that revokes nothing is worse than none.
          hook: 'skills:approved-caps-revoke',
          degradation:
            'approved-capability grants render without a Revoke control (there is no writer to honour one)',
        },
        {
          // TASK-738 — the Connectors tab's "Other abilities" switches read
          // the agent's per-tool overrides. Without @ax/tool-policy there is
          // nothing a switch could change, so none are drawn.
          hook: 'tool-policy:list-agent-overrides',
          degradation:
            'the rail says the "Other abilities" switches are not available here instead of drawing them',
        },
        {
          // Same switches' writer: off = a `deny` override, on = cleared.
          hook: 'tool-policy:set-agent-override',
          degradation:
            'the "Other abilities" switches are not drawn (there is no writer to honour them)',
        },
        {
          // TASK-742 — a connector's details view shows each tool's
          // Allow / Ask first / Deny under the admin's per-tool ceiling. The
          // ceiling for a tool the agent has made no choice on lives here.
          hook: 'tool-policy:get-connector-defaults',
          degradation:
            'a connector\'s details view says per-tool permissions are not available here instead of drawing choices that change nothing',
        },
        { hook: 'decisions:recent-for-conversation', degradation: 'conversation approval history is unavailable; the thread reports the failed read' },
        {
          // TASK-235 — the open decisions behind the queue and the approval
          // cards in a thread. NOT the counter any more: TASK-266 moved that
          // to `decisions:count`, below.
          hook: 'decisions:list',
          degradation:
            'the chat surface renders no approval cards and the decisions queue is empty (nothing records decisions here)',
        },
        {
          // TASK-266 — the "This week" counter, in one read. A deployment
          // without @ax/decisions renders no counters panel at all rather than
          // a zero, because a zero is a claim about how much an agent bothered
          // you and a missing producer is not evidence for it.
          hook: 'decisions:count',
          degradation:
            'the rail renders no "This week" counters (nothing records decisions here)',
        },
        {
          // TASK-406 — the Settings "Remembered sites" panel mirrors
          // @ax/tool-policy's web_extract egress allowlist (deliberately NOT
          // the allowed-sites / host-grants surface above — approving a page
          // read must not also open raw sockets to that host). A preset
          // without @ax/tool-policy degrades the panel to an empty list.
          hook: 'egress-allowlist:list',
          degradation:
            'the Settings "Remembered sites" panel shows no remembered hosts (this deployment does not hold a web_extract allowlist)',
        },
        {
          // Same panel's Revoke control. Degrades to an idempotent
          // "already gone" answer without @ax/tool-policy.
          hook: 'egress-allowlist:revoke',
          degradation:
            'the Settings "Remembered sites" Revoke control answers "already gone" (no allowlist to remove from)',
        },
        {
          // TASK-278 — the approve route binds the delivered continuation
          // turn as the conversation's live reqId so the open thread can
          // attach a stream consumer to it. Without the metadata read there
          // is no live session to bind to; without the bind the id is
          // unstreamable. Either way the approve answers `streamReqId: null`
          // and the turn runs dark exactly as before.
          // TASK-1012 — a chat file chip's download reads it too: it is how
          // that route learns the conversation is the caller's own, and whose
          // agent's files to read. Without it the route answers 503.
          hook: 'conversations:get-metadata',
          degradation:
            'approvals never stream the continuation live (the turn still runs; it renders on the next read), and a chat file chip download (GET /api/workspace/conversations/:conversationId/download/user-files/*) answers 503 agent-unavailable',
        },
        {
          // Same approve path: the bind itself.
          hook: 'conversations:bind-session',
          degradation:
            'approvals never stream the continuation live (the turn still runs; it renders on the next read)',
        },
        {
          // TASK-688 — the Stop button. POST /api/chat/conversations/:id/
          // interrupt asks the orchestrator to stop the conversation's
          // in-flight turn (an `interrupt` inbox entry — the runner stays warm).
          // Optional so a preset that wires channel-web without the
          // orchestrator still boots; the route answers 503 instead of a 200
          // that stopped nothing.
          hook: 'agent:interrupt',
          degradation:
            'the Stop button cannot stop a running turn; POST /api/chat/conversations/:id/interrupt answers 503 and the turn runs to completion',
        },
        // ── TASK-770 ────────────────────────────────────────────────────────
        // Everything below was already reached behind a bus.hasService gate
        // (or, for decisions:approve/dismiss/undo and memory:forget/unforget,
        // behind a route-level gate on the same plugin's other hooks) but was
        // missing from this list. The manifest-declarations guard test now
        // keeps the list and the code in step.
        {
          // The permission-decision route: an approved card for an agent's
          // OWN authored skill draft is granted server-side through here.
          // Also the My Skills early approval (no conversation).
          hook: 'agent:apply-authored-capability-grant',
          degradation:
            'an approval card is only ever applied as a catalog grant (authored skill drafts cannot be approved from chat); the My Skills early-approval route answers 501 not-supported',
        },
        {
          // Connectors tab Add (TASK-739/761).
          hook: 'agents:attach-connector',
          degradation:
            'POST …/connectors (Add a connector) answers 503 connectors-unavailable',
        },
        {
          // Connectors tab Remove of an attached connector.
          hook: 'agents:detach-connector',
          degradation:
            'Remove on a connector answers 503 connectors-unavailable',
        },
        {
          // TASK-765 / TASK-798 — whether this person may change this
          // agent's connectors (add, remove). Slice 3 — asked with the admin
          // bit off, it is also the personal-agent owner check before a key
          // is put on the agent. TASK-1212 — also who may remove a team
          // agent's allowed site: without it nobody can (no Revoke, and the
          // revoke route answers 503 grants-unavailable).
          hook: 'agents:can-manage-connectors',
          degradation:
            'the Connectors tab offers no Add or Remove, Add on a team agent answers 503 connectors-unavailable to anyone but a workspace admin, and on a personal agent adding a key-based connector and PUT …/connectors/:connectorId/key answer 503 connectors-unavailable',
        },
        {
          // TASK-813 — may this person choose a team agent's account (sign in
          // on it, add its key)? Team admins only.
          hook: 'agents:can-set-shared-credential',
          degradation:
            'nobody is offered Sign in again or Add key on a team agent (members are told to ask the owner), and on a team agent adding a key-based connector and PUT …/connectors/:connectorId/key answer 503 connectors-unavailable',
        },
        {
          // TASK-858 / slice 3 — Remove deletes the agent's own OAuth sign-in
          // (its agent-scope token and needs-reconnect marker), owned by
          // @ax/mcp-oauth.
          hook: 'mcp-oauth:remove-shared-sign-in',
          degradation:
            'removing an OAuth connector leaves the agent\'s sign-in behind and answers cleanup: partial (the token is unreadable once the connector is off the agent)',
        },
        {
          // TASK-813 — before saving an agent key: would the vault let the
          // agent's users read it (TASK-788 read question)? Slice 3 — before a
          // key-based Add writes its keys: may they be stored on the agent
          // (the `purpose: 'store'` question)?
          hook: 'credentials:authorize-agent:account',
          degradation:
            'PUT …/connectors/:connectorId/key and adding a key-based connector answer 503 connectors-unavailable (whether the key may be stored on the agent cannot be checked)',
        },
        {
          // TASK-813 / slice 3 — an agent key's write, at scope agent.
          hook: 'credentials:set',
          degradation:
            'PUT …/connectors/:connectorId/key and adding a key-based connector answer 503 credentials-unavailable (a key cannot be saved)',
        },
        {
          // Slice 3 — undo a failed key-based Add, and delete the agent's keys
          // on Remove — at scope agent.
          hook: 'credentials:delete',
          degradation:
            'adding a key-based connector answers 503 credentials-unavailable (a failed Add cannot be undone), and removing a key-based connector leaves its keys behind with cleanup: partial',
        },
        {
          // TASK-761 / slice 3 — Add reads what the connector needs (a sign-in,
          // a per-agent key, a shared key or nothing) before attaching it; the
          // key routes read its api-key slots.
          hook: 'connectors:get',
          degradation:
            'Add a connector, and PUT …/connectors/:connectorId/key, answer 503 connectors-unavailable (what the connector needs cannot be read)',
        },
        {
          // The shared-key gate: does the admin's shared key exist, readable
          // by this person?
          hook: 'credentials:get',
          degradation:
            'Add a shared-key connector answers 503 connector-check-failed; connectors with no credential slots, or whose keys come with the Add, still attach',
        },
        {
          // The decision routes resolve the row (and check it is yours) here
          // first; approve/dismiss/undo are only reached after it.
          hook: 'decisions:get',
          degradation:
            'every /api/workspace/decisions/:decisionId route answers 404 decision-not-found (there are no decisions to resolve)',
        },
        {
          hook: 'decisions:approve',
          degradation:
            'never reached without decisions:get (the route 404s first); same producer',
        },
        {
          hook: 'decisions:dismiss',
          degradation:
            'never reached without decisions:get (the route 404s first); same producer',
        },
        {
          hook: 'decisions:undo',
          degradation:
            'never reached without decisions:get (the route 404s first); same producer',
        },
        {
          // The Memory tab's facts read and the thread's "used memory" receipts.
          hook: 'memory:recall',
          degradation:
            'the Memory tab shows facts as unavailable and POST …/memory/recall answers 503 memory-unavailable',
        },
        {
          hook: 'memory:recall-receipts',
          degradation:
            'thread messages carry no "used memory" receipts',
        },
        {
          // The Memory tab's "paused" flag and the memory activity stream.
          hook: 'memory:status',
          degradation:
            'the Memory tab never says extraction is paused; the memory activity stream answers 503 memory-unavailable',
        },
        {
          hook: 'memory:remember',
          degradation: 'POST …/memory/remember answers 503 memory-unavailable',
        },
        {
          hook: 'memory:forget',
          degradation: 'POST …/memory/forget answers 503 memory-unavailable',
        },
        {
          hook: 'memory:unforget',
          degradation: 'POST …/memory/unforget answers 503 memory-unavailable',
        },
        {
          hook: 'memory:correct',
          degradation: 'POST …/memory/correct answers 503 memory-unavailable',
        },
        {
          hook: 'memory:uncorrect',
          degradation: 'POST …/memory/uncorrect answers 503 memory-unavailable',
        },
        {
          // TASK-989 — an agent's identity, soul and Instructions are
          // @ax/agents rows. Read by the admin identity editor (GET
          // /admin/agents/:id/identity) and the settings page's Instructions
          // (the Memory tab's `rules` doc).
          hook: 'agents:identity:get',
          degradation:
            'the admin identity editor answers 503 and the Instructions section reads as unavailable',
        },
        {
          // Written by the same two editors (PUT /admin/agents/:id/identity,
          // PUT …/memory/rules) — scanned and compare-and-set by @ax/agents.
          hook: 'agents:identity:set',
          degradation: 'saving identity or Instructions answers 503 (never a false "saved")',
        },
        {
          // TASK-990 — what an agent changed about its own identity or soul,
          // for the Today screen.
          hook: 'agents:identity:self-changes-for-user',
          degradation:
            'Today shows no changes agents made to themselves (GET /api/workspace/self-changes answers an empty list)',
        },
        {
          // The Files tab's user-files listing and previews.
          hook: 'sandbox:read-user-files',
          degradation:
            'the user-files listing answers 503 user-files-unavailable (never an empty listing)',
        },
        {
          // TASK-1014 — the Files tab's downloads: the whole file, one range
          // at a time (`server/user-file-download.ts`). Separate from the
          // preview read above, so either can be missing without the other.
          // TASK-1012's chat file chips download through the same helper, and
          // TASK-1017's chip status check is a length-0 read of it.
          hook: 'sandbox:read-user-file-range',
          degradation:
            'Files tab downloads and chat file chip downloads answer 503 user-files-unavailable, and chips cannot say a file is gone before a click (previews still work)',
        },
      ],
      subscribes: [
        'chat:stream-chunk',
        'chat:phase',
        'chat:turn-end',
        'chat:turn-error',
        'chat:permission-request',
        'memory:conversation-activity',
      ],
    },

    async init({ bus }) {
      busRef = bus;
      const initCtx: AgentContext = makeAgentContext({
        sessionId: 'init',
        agentId: PLUGIN_NAME,
        userId: 'system',
      });

      // Size the cursor-shell reap ceiling above the max live turn duration
      // (the configured chat timeout + slack) so a long-but-still-live quiet
      // turn never has its seq cursor reset mid-stream (TASK-23 / Codex P2).
      // When chatTimeoutMs is unset, createChunkBuffer uses its own default.
      const localBuffer = createChunkBuffer(chunkBufferOptsFor(config));
      buffer = localBuffer;

      // Buffer-fill subscriber — host-side, captures every chunk
      // regardless of whether anyone's listening yet. Without this,
      // the SSE handler's `tail()` replay would always be empty.
      bus.subscribe<StreamChunk>(
        'chat:stream-chunk',
        `${PLUGIN_NAME}/buffer-fill`,
        createBufferFillSubscriber(localBuffer),
      );

      // Phase-fill subscriber — same role as buffer-fill but for the
      // single-slot phase memory. Without this, an SSE consumer that
      // attaches after sandbox-k8s fires `chat:phase` would never see
      // the "Starting sandbox…" label.
      bus.subscribe<PhaseEvent>(
        'chat:phase',
        `${PLUGIN_NAME}/phase-fill`,
        createPhaseFillSubscriber(localBuffer),
      );

      // Turn-end evictor — pre-cleans the buffer for terminated turns
      // so the per-connection turn-end subscriber doesn't have to be
      // present for the buffer to drain.
      bus.subscribe<{ reqId?: string }>(
        'chat:turn-end',
        `${PLUGIN_NAME}/turn-end-evictor`,
        createTurnEndEvictor(localBuffer),
      );

      // Turn-error fill — stores the terminal error reason per reqId so an
      // SSE handler that connects AFTER the orchestrator fired
      // `chat:turn-error` can replay the error frame on connect instead of
      // hanging. This is the pre-SSE-connect race, acute for fast session-open
      // failures (e.g. a credential-resolution error that rejects
      // `proxy:open-session` before the browser opens the stream). It replaces
      // the prior turn-error evictor: storing (not evicting) is what makes
      // replay possible, and the buffer's IDLE_TTL sweep reaps the entry once
      // the connect window passes.
      bus.subscribe<{ reqId?: string; reason?: string; detail?: string }>(
        'chat:turn-error',
        `${PLUGIN_NAME}/turn-error-fill`,
        createTurnErrorFillSubscriber(localBuffer),
      );

      // Permission-card fill — stores the pending JIT approval card per
      // conversation (skill, connector) / reqId (host) so an SSE handler that
      // connects AFTER the card fired replays it on connect (TASK-82). Without this, a
      // card raised during the cold-boot window (every gated turn cold-spawns a
      // runner pod, and the SSE GET races that boot) is delivered ONLY to an
      // already-attached live subscriber — and dropped otherwise. The
      // orchestrator's per-conversation dedup then suppresses re-emission, so the
      // pending cap-skill becomes permanently un-approvable. A skill card is
      // cleared on grant (permission-decision), a connector card once its agent
      // has the connector (`connector-cards.ts`), both on conversation delete;
      // host cards ride the turn boundary. The card carries only public manifest
      // data — no secret.
      bus.subscribe<PermissionRequest & { reqId?: string }>(
        'chat:permission-request',
        `${PLUGIN_NAME}/permission-card-fill`,
        createPermissionCardFillSubscriber(localBuffer),
      );

      const handler = createSseHandler({
        bus,
        initCtx,
        buffer: localBuffer,
      });

      const routeResult = await bus.call<
        unknown,
        { unregister: () => void }
      >('http:register-route', initCtx, {
        method: 'GET',
        path: '/api/chat/stream/:reqId',
        // The http-server's HttpRequest/HttpResponse are the canonical
        // shapes; our duck-typed RouteRequest/RouteResponse are a
        // structural subset (Invariant I2 — no @ax/http-server import in
        // sse.ts). Cast through `unknown` because exactOptionalProperty-
        // Types treats the structural intersection differently than the
        // `HttpRouteHandler` parameter declaration.
        handler: handler as unknown as (
          req: RouteRequest,
          res: RouteResponse,
        ) => Promise<void>,
      });
      unregisterRoutes.push(routeResult.unregister);

      // TASK-626 — the conversation-scoped memory stream. The chat stream above
      // is per TURN and closes at turn-end; memory passes run after turn-end,
      // so "noting something from this conversation" needs its own stream.
      // memory:status / memory:conversation-activity are @ax/memory's and
      // optional: the handler answers 503 when memory:status is absent.
      const memoryEvents = createMemoryEventsHandler({ bus, initCtx });
      const memoryEventsRoute = await bus.call<
        unknown,
        { unregister: () => void }
      >('http:register-route', initCtx, {
        method: 'GET',
        path: '/api/chat/conversations/:id/memory-events',
        handler: memoryEvents as unknown as (
          req: RouteRequest,
          res: RouteResponse,
        ) => Promise<void>,
      });
      unregisterRoutes.push(memoryEventsRoute.unregister);

      // Tasks 9-13 — chat-flow REST surface (POST messages, GET/DELETE
      // conversations, GET conversations/:id, GET agents). CSRF gated
      // automatically by @ax/http-server's subscriber on state-changing
      // methods. See routes-chat.ts for per-endpoint details.
      //
      // TASK-82 — pass card-eviction hooks so a resolved grant (or a deleted
      // conversation) drops the pending approval card from the replay buffer,
      // preventing a re-prompt on a later SSE (re)connect.
      const chatRouteUnregisters = await registerChatRoutes(bus, initCtx, {
        onCardResolved: (conversationId, skillId) =>
          localBuffer.evictPermissionCard(conversationId, skillId),
        onConversationDeleted: (conversationId) =>
          localBuffer.evictConversationCards(conversationId),
      });
      for (const u of chatRouteUnregisters) unregisterRoutes.push(u);

      // TASK-37 — the reactive egress wall's grant route. The <PermissionCard>
      // host variant POSTs { sessionId, host } here on grant; this calls the
      // host-internal proxy:add-host hook with the AUTHENTICATED user ctx (the
      // proxy re-validates session ownership). CSRF-gated automatically by
      // @ax/http-server's subscriber on state-changing methods. Ships with its
      // consumer (the card) in the same PR (I3 — no half-wired surface).
      const allowHost = makeAllowHostHandler({ bus, initCtx });
      const allowHostRoute = await bus.call<
        unknown,
        { unregister: () => void }
      >('http:register-route', initCtx, {
        method: 'POST',
        path: '/api/chat/allow-host',
        handler: allowHost as unknown as (
          req: RouteRequest,
          res: RouteResponse,
        ) => Promise<void>,
      });
      unregisterRoutes.push(allowHostRoute.unregister);

      // First-run personal-agent bootstrap (TASK-140). The SPA's first-run
      // auto-create POSTs { displayName } here; the handler creates a BARE
      // agent (no systemPrompt), fixing visibility + owner + wildcard tools
      // server-side, in first-run setup (`bootstrap: 'pending'`, recorded by
      // agents:create — TASK-989). CSRF-gated automatically by
      // @ax/http-server on state-changing methods. Ships with its consumer
      // (the SPA surface) in the same PR (I3 — no half-wired surface).
      const agentBootstrap = makeAgentBootstrapHandler({ bus, initCtx });
      const agentBootstrapRoute = await bus.call<unknown, { unregister: () => void }>(
        'http:register-route',
        initCtx,
        {
          method: 'POST',
          path: '/api/agents/bootstrap',
          handler: agentBootstrap.bootstrap as unknown as (
            req: RouteRequest,
            res: RouteResponse,
          ) => Promise<void>,
        },
      );
      unregisterRoutes.push(agentBootstrapRoute.unregister);

      // TASK-142 — the admin identity editor. GET reads the agent's identity
      // and soul (agents:identity:get); PUT saves them (agents:identity:set,
      // scanned and compare-and-set by @ax/agents — TASK-989). Gated by
      // agents:resolve, and a PUT by its `isOwner` too (TASK-1246: someone a
      // personal agent is shared with reads, never saves); CSRF-gated on PUT
      // by @ax/http-server. Ships with its consumer (AgentForm's identity
      // fields) in the same PR (I3).
      const agentIdentity = makeAgentIdentityHandlers({ bus, initCtx });
      for (const [method, handler] of [
        ['GET', agentIdentity.show],
        ['PUT', agentIdentity.save],
      ] as const) {
        const route = await bus.call<unknown, { unregister: () => void }>(
          'http:register-route',
          initCtx,
          {
            method,
            path: '/admin/agents/:id/identity',
            handler: handler as unknown as (
              req: RouteRequest,
              res: RouteResponse,
            ) => Promise<void>,
          },
        );
        unregisterRoutes.push(route.unregister);
      }

      // TASK-42 — the Settings "Connections" surface. GET returns the per-(user,
      // agent) merged skills list (default + agent-global + per-user); DELETE
      // detaches one user-added skill. Both derive identity from the auth cookie
      // (server-forced) and gate the agent via agents:resolve (ACL → 404, no
      // existence leak). Ships with its consumer (the ConnectionsTab) in the
      // same PR (I3 — no half-wired surface).
      // TASK-54 — the Settings "Allowed sites" panel (host-grants list/revoke,
      // the durable twin of the reactive wall — design P3/P6) rides on the
      // Connections-surface BFF handlers + ctx, shipping with its consumer (the
      // ConnectorsTab Allowed-sites section) in the same PR (I3 — no half-wired
      // surface).
      // TASK-406 — the Settings "Remembered sites" panel: the tool-policy
      // web_extract allowlist (deliberately NOT the allowed-sites /
      // host-grants surface above — approving a page read must not also
      // open raw sockets to that host). Ships with its consumer in the
      // same PR (I3 — no half-wired surface).
      const rememberedSites = makeRememberedSitesHandlers({ bus, initCtx });

      const connections = makeConnectionsHandlers({ bus, initCtx });
      for (const route of [
        { method: 'GET' as const, path: '/api/chat/connections/:agentId', handler: connections.get },
        // Exact route, registered before any pattern route that could
        // shadow it (same reasoning as /api/chat/allowed-sites below).
        {
          method: 'GET' as const,
          path: '/api/chat/remembered-sites',
          handler: rememberedSites.list,
        },
        {
          method: 'DELETE' as const,
          path: '/api/chat/remembered-sites/:host',
          handler: rememberedSites.revoke,
        },
        // TASK-126 — Skills app-store: the every-user global-catalog read (the
        // "Not installed" shelf) + the self-install attach route. Both ship with
        // their consumer (SkillsAppStore) in the same PR (I3 — no half-wired
        // surface).
        {
          method: 'GET' as const,
          path: '/api/chat/catalog-skills',
          handler: connections.listCatalog,
        },
        {
          method: 'POST' as const,
          path: '/api/chat/connections/:agentId/skills',
          handler: connections.attach,
        },
        {
          method: 'DELETE' as const,
          path: '/api/chat/connections/:agentId/skills/:skillId',
          handler: connections.detach,
        },
        // The flat, all-agents view (the Settings one-list panel): every grant the
        // user owns across all their agents. Registered as an EXACT route, so it
        // takes precedence over the `/:agentId` pattern below (router tries exact
        // before patterns).
        {
          method: 'GET' as const,
          path: '/api/chat/allowed-sites',
          handler: connections.listAllowedSitesForUser,
        },
        {
          method: 'GET' as const,
          path: '/api/chat/allowed-sites/:agentId',
          handler: connections.listAllowedSites,
        },
        // TASK-131 — proactive "Add a site" (host-grants:grant). Ships with its
        // consumer (the ConnectorsTab Allowed-sites section) in the same PR
        // (I3 — no half-wired surface).
        {
          method: 'POST' as const,
          path: '/api/chat/allowed-sites/:agentId',
          handler: connections.addAllowedSite,
        },
        {
          method: 'DELETE' as const,
          path: '/api/chat/allowed-sites/:agentId/:host',
          handler: connections.revokeAllowedSite,
        },
      ]) {
        const r = await bus.call<unknown, { unregister: () => void }>(
          'http:register-route',
          initCtx,
          {
            method: route.method,
            path: route.path,
            handler: route.handler as unknown as (
              req: RouteRequest,
              res: RouteResponse,
            ) => Promise<void>,
          },
        );
        unregisterRoutes.push(r.unregister);
      }

      // Phase 3 — attachments + downloads. Closes the half-wired window
      // opened in Phase 1 (routes-chat.ts already calls
      // `attachments:commit` for attachment_ref blocks); declaring the
      // three hooks in `manifest.calls` + registering the two routes here
      // makes the surface complete.
      const attachmentRouteUnregisters = await registerAttachmentsRoutes(
        bus,
        initCtx,
      );
      for (const u of attachmentRouteUnregisters) unregisterRoutes.push(u);

      // TASK-230 — the agent-centric workspace surface. Every /api/workspace/*
      // route always mounts: the workspace is the only web interface (TASK-360
      // retired the flag that once gated it).
      //
      // TASK-373 — the SAME buffer instance goes to the workspace routes, so
      // GET /api/workspace/grants reads the cards the SSE fill subscriber and
      // the chat routes' eviction callbacks write and drop. A second instance
      // would answer from a different world than the streams create.
      const workspaceRouteUnregisters = await registerWorkspaceRoutes(bus, initCtx, {
        buffer: localBuffer,
      });
      for (const u of workspaceRouteUnregisters) unregisterRoutes.push(u);

      // Agent artifacts — the members' list, detail, preview, share-link and
      // Download all routes. Access is the `artifacts:*` hooks' own check.
      const artifactRouteUnregisters = await registerArtifactsRoutes(bus, initCtx);
      for (const u of artifactRouteUnregisters) unregisterRoutes.push(u);

      // Shared artifact links — /api/shared/:code for a signed-in link holder,
      // limited per person. The /a/:code page stays the SPA's (static fallback).
      const sharedRouteUnregisters = await registerSharedArtifactsRoutes(bus, initCtx);
      for (const u of sharedRouteUnregisters) unregisterRoutes.push(u);
    },

    async shutdown() {
      // Drop the route first so a re-init doesn't hit duplicate-route.
      while (unregisterRoutes.length > 0) {
        const fn = unregisterRoutes.pop();
        try {
          fn?.();
        } catch {
          // best-effort
        }
      }
      // Drop our subscribers so a re-init in tests doesn't leave the
      // old buffer-fill closure ALONGSIDE the new one.
      busRef?.unsubscribe('chat:stream-chunk', `${PLUGIN_NAME}/buffer-fill`);
      busRef?.unsubscribe('chat:phase', `${PLUGIN_NAME}/phase-fill`);
      busRef?.unsubscribe(
        'chat:turn-end',
        `${PLUGIN_NAME}/turn-end-evictor`,
      );
      busRef?.unsubscribe(
        'chat:turn-error',
        `${PLUGIN_NAME}/turn-error-fill`,
      );
      busRef = undefined;
      // Stop the chunk buffer's sweep timer.
      buffer?.dispose();
      buffer = undefined;
    },
  };
}
