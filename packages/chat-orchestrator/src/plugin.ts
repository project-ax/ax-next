import {
  CHAT_TURN_END_HOLD_HOOK,
  CHAT_TURN_SEGMENT_END_HOOK,
  SYSTEM_PROMPT_AUGMENT_CHANGED_HOOK,
  makeAgentContext,
  type AgentOutcome,
  type ChatTurnEndHoldPayload,
  type Plugin,
  type SystemPromptAugmentChangedPayload,
  type ToolCall,
} from '@ax/core';
import {
  RESTART_WITH_SERVICES,
  SERVICE_TOOL_DESCRIPTORS,
  STOP_SERVICES,
  type ServiceToolResult,
} from './service-tools.js';
import {
  AGENT_INVOKE_TIMEOUT_MS,
  createOrchestrator,
  PLUGIN_NAME,
  type ChatOrchestratorConfig,
  type AgentInvokeInput,
  type ApplyCapabilityGrantInput,
  type ApplyCapabilityGrantOutput,
  type AgentInterruptInput,
  type AgentInterruptOutput,
  type ApplyAuthoredCapabilityGrantInput,
  type ApplyAuthoredCapabilityGrantOutput,
} from './orchestrator.js';

// ---------------------------------------------------------------------------
// @ax/chat-orchestrator plugin
//
// Registers `agent:invoke` — the host-side entrypoint a CLI (or any other host)
// uses to drive a single user→agent turn-sequence. Subscribes to `chat:end`
// so the orchestrator can capture the outcome the runner emits via its
// /event.chat-end IPC POST.
//
// Everything spicy happens inside `createOrchestrator`; this file is just
// the manifest + hook registration.
// ---------------------------------------------------------------------------

export function createChatOrchestratorPlugin(
  config: ChatOrchestratorConfig,
): Plugin {
  return {
    manifest: {
      name: PLUGIN_NAME,
      version: '0.0.0',
      registers: [
        'agent:invoke',
        'agent:apply-capability-grant',
        // TASK-688 — Stop. Interrupts the conversation's in-flight turn
        // (`{type:'interrupt'}` into the live session's inbox). Its
        // conversations:get / session:is-alive peers are bus.hasService-gated
        // (same convention as the conversations:* peers above), so they stay
        // OUT of `calls`.
        'agent:interrupt',
        'agent:apply-authored-capability-grant',
        // Dev services on demand (spec §3.2) — the two host tools' executors.
        `tool:execute:${RESTART_WITH_SERVICES}`,
        `tool:execute:${STOP_SERVICES}`,
      ],
      // The orchestrator drives the per-chat lifecycle by calling these
      // peers. `session:create` is NOT listed — sandbox:open-session mints
      // the session itself; a double-create throws duplicate-session. The
      // orchestrator intentionally delegates session minting to the sandbox
      // plugin. `ipc:stop` is NOT listed either: sandbox-subprocess stops
      // its own per-session listener on child-close (no host-side caller
      // needed), and the k8s preset uses @ax/ipc-http which has a
      // process-scoped listener with no per-session start/stop hooks.
      //
      // `agents:resolve` is a HARD dep as of Week 9.5 — every chat goes
      // through the ACL gate before the sandbox is spawned. This forces
      // any preset that wires the orchestrator to also wire @ax/agents,
      // which is the intended coupling.
      calls: [
        'session:queue-work',
        'session:terminate',
        'sandbox:open-session',
        'agents:resolve',
      ],
      optionalCalls: [
        {
          // The agent's per-tool DENY verdicts, frozen onto
          // `agentConfig.disallowedTools` so the runner hides tools the host
          // will refuse. Catalog hygiene only — enforcement stays on
          // tool:pre-call.
          hook: 'tool-policy:list-agent-overrides',
          degradation:
            'denied tools stay in the model\'s catalog (no disallowedTools); calls to them are still refused host-side on tool:pre-call',
        },
        {
          // TASK-754 — a connector that reaches the agent without an attach
          // (legacy-owned) copies its per-tool defaults on the agent's first
          // session.
          hook: 'tool-policy:snapshot-connector-for-agent',
          degradation:
            "a connector that reaches the agent without an attach (legacy-owned) is not copied, so the agent follows the connector's live per-tool defaults — a later loosening by its editor applies to it too",
        },
        {
          // The skills of a turn. The runner lists them itself, when it starts;
          // here the list is read when a sandbox opens and again at every
          // message, so a change starts a fresh one. A failed read keeps the
          // sandbox (see readTurnSkillsKey in orchestrator.ts).
          // No cycle: @ax/skills calls nothing this plugin registers.
          hook: 'skills:for-turn',
          degradation:
            'a skill added, edited or removed during a conversation reaches the agent only when its sandbox is replaced for another reason; no preset without @ax/skills has skills to change',
        },
        {
          // TASK-806 — before proxy:open-session, a presence read over each
          // connector's refs skips a connector this caller never signed in to
          // (the turn runs without it). On a routed turn the skipped refs are
          // asked again, so a sign-in re-spawns the warm session.
          hook: 'credentials:has',
          degradation:
            'never-signed-in connectors are not skipped: the session open fails on the missing credential and the turn ends with the generic proxy-open-failed (the pre-TASK-806 blocking behaviour)',
        },
        {
          // Slice 6 — UNATTENDED turns only (a routine, or — TASK-1091 — an
          // external turn): a marker read (no resolve, no refresh) naming the
          // agent's connectors whose sign-in was rejected and not yet renewed,
          // so the run goes without them instead of failing. Bounded
          // (SIGN_IN_STATUS_TIMEOUT_MS); any fault keeps them.
          // No cycle: @ax/mcp-oauth calls nothing this plugin registers.
          hook: 'mcp-oauth:status-batch',
          degradation:
            'a routine or external turn whose connector sign-in expired is not run without it: the session open fails and the run ends connector-needs-reconnect, as it did before slice 6',
        },
        {
          // TASK-989 — every FRESH spawn reads the agent's identity, soul,
          // people's Instructions and first-run state from @ax/agents and
          // freezes them into `agentConfig.identity`; bootstrap mode and the
          // identity tools' visibility follow from it. A failed read ends the
          // turn (`system-prompt:identity-unavailable`) — only an ABSENT hook
          // degrades. No cycle: @ax/agents calls nothing this plugin registers.
          hook: 'agents:identity:get',
          degradation:
            'no identity, soul or Instructions reach the prompt: every session composes normal mode with the display-name identity line, and no identity tool is offered or hidden',
        },
        {
          // Dev services on demand — the tool catalog (@ax/mcp-client's
          // dispatcher, which calls nothing, so this edge closes no cycle).
          // Optional so the harnesses that boot the orchestrator without a
          // catalog still boot (the @ax/agents identity tools' convention).
          hook: 'tool:register',
          degradation:
            'restart_with_services and stop_services are not offered to agents; their tool:execute services still answer. (Also not offered when onDemandServices.enabled is not true.)',
        },
      ],
      // ----- fired events (the manifest has no `fires` list; recorded here) -----
      //
      // `chat:end`, `chat:turn-error`, `chat:permission-request`, (slice 6)
      // `chat:connectors-skipped` and (TASK-908) `chat:system-prompt-landed`.
      // Every one is fired through `fireChatEvent`, which bounds each
      // subscriber.
      //
      // `chat:connectors-skipped` is an observation fired once per turn assembly
      // that left at least one connector out: `{reqId, connectors:[{connectorId,
      // name, reason: 'not-signed-in' | 'needs-reconnect'}]}`. Ids, sanitized
      // labels and a reason word only (never vault refs). @ax/routines
      // subscribes to record a per-run warning.
      //
      // `chat:system-prompt-landed` is fired once per FRESH spawn (never on a
      // routed turn), right after the system-prompt contributions are built and
      // before any proxy or sandbox session opens: `{reqId, providers}`, the
      // full service names of the providers whose text reached the prompt
      // (contract and schema in @ax/core). Bounded like connectors-skipped
      // (`connectorsSkippedSubscriberTimeoutMs`, 2 s), and veto-capable: a
      // rejection ends the turn `terminated` with `system-prompt:<reason>`.
      // @ax/routines subscribes to refuse a task check-in whose brief didn't
      // land.
      // ----- conditionally-called peers (NOT in `calls`) -----
      //
      // Week 10–12 Task 16 (J6) introduces `conversations:get`,
      // `conversations:bind-session`, and `session:is-alive`. The
      // orchestrator dispatches these ONLY when `ctx.conversationId` is
      // set — i.e. on the channel-web path that ALSO loads
      // @ax/conversations + a session backend with the new hook. Plugins
      // outside that path (CLI canary, mcp-client e2e harness) drive the
      // orchestrator without a conversation context, so they don't need
      // the peers loaded.
      //
      // TASK-1150 — the keepalive idle reaper reads `conversations:get` too,
      // for a warm session opened for a conversation: it holds off while the
      // row binds a request to that session (a decision continuation), for
      // max(30 min, the agent's turn limit) at most. Without the hook it reaps
      // as before.
      //
      // The system-prompt contribution family (W1) —
      // `system-prompt:augment:required:<name>` / `…:optional:<name>` — is
      // discovered at spawn time with `bus.listServices()`, the same way
      // `credentials:login:*` is, so it stays out of `calls` AND
      // `optionalCalls`: its names are only known at runtime, and boot must
      // not require them. @ax/memory and @ax/routines register providers; the
      // CLI canary, the single-tenant preset and any deploy without them stay
      // functional with none registered (no augment).
      //
      // We gate each call with `bus.hasService(...)` at runtime to keep
      // the orchestrator usable in those non-channel-web presets. Failing
      // closed (no routing, no bind) is the correct degraded behavior —
      // a missing conversations plugin can't keep state about active
      // sessions anyway.
      //
      // Dev services on demand — `conversations:set-service-set` (@ax/conversations,
      // Task 3.1) is in this same category: the two tools and the routing
      // write the conversation's set only when it is registered.
      //
      // Same pattern as the existing `ipc:stop` non-declaration: when a
      // hook is conditionally consumed, we don't declare it.
      // We listen to `chat:end` to capture the outcome emitted by the
      // runner (via the IPC server's /event.chat-end handler). The
      // subscriber is a pass-through: resolves the waiting deferred,
      // returns undefined, doesn't veto and doesn't transform.
      //
      // We also listen to `chat:turn-end` so that in one-shot mode
      // (the default for 6.5a) we queue a `cancel` into the runner's
      // inbox after the first user message completes — the runner is
      // persistent by design, so without this signal it would block
      // forever on inbox.next() and the agent:invoke would time out.
      //
      // We listen to `session:terminate` (Fault A) so a sandbox that dies
      // mid-turn on the routed/warm path — which doesn't watch handle.exited
      // — surfaces a turn-error on the SSE promptly instead of hanging until
      // chatTimeoutMs. (session:terminate is ALSO in `calls` — the
      // orchestrator both requests teardown and observes the broadcast the
      // session store re-fires; the bus keeps the service + subscriber lanes
      // separate.)
      // We listen to `event.http-egress` (TASK-37, reactive egress wall) so an
      // allowlist-MISS 403 the credential proxy fires — now attributed to its
      // session by TASK-52's per-session token — becomes an in-chat host-grant
      // permission card. Observation-only: it resolves the block's session to
      // the in-flight turn and fires `chat:permission-request`; it never vetoes
      // the egress audit (the proxy already returned 403) and never affects the
      // allow/deny decision.
      //
      // We listen to `skills:proposed` (TASK-74, out-of-git Part D), which nothing
      // fires any more and which goes with the draft hooks, so a turn in
      // which the agent proposed a skill MARKS that session dirty; the next
      // turn's routing declines warm-reuse and re-spawns so the skill projection
      // re-derives (a skill is visible only at spawn, design §D6). Mark-only here
      // — the terminate happens at the next turn's routing, safely between turns.
      // In-memory + single-replica. REPLACES the old workspace:applied
      // draft-skills trigger (skill authoring left git long ago).
      //
      // TASK-97 (connectors-first-class) adds the connector read to the
      // conditionally-called category — `connectors:list-effective` (TASK-739),
      // the agent's effective set. The orchestrator folds each connector's
      // Capabilities into the sandbox. It is `bus.hasService(...)`-gated and
      // NON-FATAL (a throw/absent yields fewer connectors, never terminates the
      // session), so it stays OUT of `calls`: a preset without @ax/connectors
      // (the CLI canary, single-tenant) drives the orchestrator with zero
      // connectors.
      subscribes: [
        'chat:end',
        'chat:turn-end',
        'session:terminate',
        'event.http-egress',
        'skills:proposed',
        SYSTEM_PROMPT_AUGMENT_CHANGED_HOOK,
        'agents:deleted',
        // TASK-833 — fired by @ax/connectors after a delete purged the key.
        'connectors:deleted',
        // Dev services on demand (R27) — @ax/ipc-core asks before it
        // broadcasts a runner's turn-end; held, it fires the segment-end
        // instead. See @ax/core `turn-segment.ts`.
        CHAT_TURN_END_HOLD_HOOK,
        CHAT_TURN_SEGMENT_END_HOOK,
        // TASK-1257 — fired by @ax/decisions before a resolved decision wakes
        // the agent. Observation only (it never vetoes): the orchestrator
        // remembers which continuations the host itself resumed, per
        // conversation and agent, so a failed services restart names only those.
        'chat:resume',
        // TASK-1384 — refuses tool calls from a sandbox whose services restart was accepted, until that segment ends. See onToolPreCall.
        'tool:pre-call',
      ],
    },
    async init({ bus }) {
      const orch = createOrchestrator(bus, config);

      // `stallWarnMs: Infinity` (TASK-505) — opt OUT of the bus's stall watch,
      // on purpose.
      //
      // This handler spans an entire turn: sandbox spawn, generation, the whole
      // tool loop. There is no duration that separates "healthy long turn" from
      // "hung", so any threshold here would either fire on the common case or be
      // useless.
      //
      // The diagnosis lives one frame in. The subscribers and service calls
      // `runAgentInvoke` awaits keep the 15s default, so a turn that hangs
      // upstream of sandbox provisioning now names the plugin responsible
      // instead of producing the silence TASK-505 is about. What reports a turn
      // that dies is the orchestrator's own `chat:turn-error`, which every early
      // return fires (see `turn-error-discipline.test.ts`) — not this frame.
      bus.registerService<AgentInvokeInput, AgentOutcome>(
        'agent:invoke',
        PLUGIN_NAME,
        async (ctx, input) => orch.runAgentInvoke(ctx, input),
        {
          // NO SECOND CLOCK, AND A DEPENDENCY THAT IS NOW LOAD-BEARING:
          // because nothing outside the handler is watching the clock, every
          // exit that builds a `terminated` outcome MUST call fireTurnError
          // before it fires chat:end, or that turn is invisible to the
          // browser forever. `turn-error-discipline.test.ts` enforces that
          // over all of them, rather than leaving it to be noticed.
          //
          // See AGENT_INVOKE_TIMEOUT_MS — the orchestrator
          // bounds every phase of a turn itself and fires `chat:turn-error` on
          // the way out of each one. The HookBus default (120 s) was a shorter,
          // blinder bound that rejected calls whose turns were still streaming,
          // and no finite replacement is safe: the bus clock starts at handler
          // entry, the orchestrator's starts after a setup phase whose own
          // budget is minutes.
          timeoutMs: AGENT_INVOKE_TIMEOUT_MS,
          stallWarnMs: Number.POSITIVE_INFINITY,
        },
      );

      // JIT (design §7/§11.5) — apply a user-approved capability grant: attach
      // the catalog skill for the user (TASK-33) + end the conversation's
      // session when idle, or mark it to restart at its next turn while a turn
      // is in flight (TASK-1127), so the next turn re-spawns and resumes.
      // Host-side only (channel-web → orchestrator); NOT an IPC action (the
      // agent/runner can't reach it). Its `skills:attach-for-user` peer is
      // bus.hasService-gated (present only where @ax/skills is wired — the k8s
      // preset), same convention as the conversations:* peers above, so it stays
      // OUT of `calls`.
      bus.registerService<ApplyCapabilityGrantInput, ApplyCapabilityGrantOutput>(
        'agent:apply-capability-grant',
        PLUGIN_NAME,
        async (ctx, input) => orch.applyCapabilityGrant(ctx, input),
      );

      // TASK-688 — Stop cancels the in-flight turn. Channel-web's
      // `POST /api/chat/conversations/:id/interrupt` calls this after its own
      // ACL check; the hook re-checks with the same userId (conversations:get
      // throws not-found/forbidden, which propagate). Host-side only; NOT an IPC
      // action. It queues `interrupt` (NOT `cancel`): stop the turn, keep the
      // runner warm. A Stop during a cold spawn is deferred behind the user
      // message — see pendingMessageReqIds in orchestrator.ts.
      bus.registerService<AgentInterruptInput, AgentInterruptOutput>(
        'agent:interrupt',
        PLUGIN_NAME,
        async (ctx, input) => orch.interruptTurn(ctx, input),
      );

      // Phase 4 PR-B — authored-skill approval grant. The host re-derives
      // authored-ness (D-B7); a non-draft skillId returns not-authored so the
      // channel-web route falls back to the catalog grant. Host-side only;
      // NOT an IPC action. `agents:resolve-authored-skills` / `skills:approved-
      // caps-set` / `skills:authored-activate` (TASK-76, the pending→active
      // flip on approval) peers are bus.hasService-gated (same convention as
      // above).
      bus.registerService<ApplyAuthoredCapabilityGrantInput, ApplyAuthoredCapabilityGrantOutput>(
        'agent:apply-authored-capability-grant',
        PLUGIN_NAME,
        async (ctx, input) => orch.applyAuthoredCapabilityGrant(ctx, input),
      );

      bus.subscribe<{ outcome: AgentOutcome }>(
        'chat:end',
        PLUGIN_NAME,
        async (ctx, payload) => {
          await orch.onChatEnd(ctx, payload);
          return undefined; // pass-through; no transform, no veto.
        },
      );

      bus.subscribe<{ reason?: string; reqId?: string; foldedReqIds?: unknown; role?: unknown }>(
        'chat:turn-end',
        PLUGIN_NAME,
        async (ctx, payload) => {
          orch.onTurnEnd(ctx, payload);
          return undefined;
        },
      );

      bus.subscribe<{ sessionId?: string }>(
        'session:terminate',
        PLUGIN_NAME,
        async (ctx, payload) => {
          await orch.onSessionTerminate(ctx, payload);
          return undefined; // observation-only; never vetoes teardown.
        },
      );

      bus.subscribe<{
        sessionId: string;
        userId: string;
        host: string;
        blockedReason?: string;
      }>(
        'event.http-egress',
        PLUGIN_NAME,
        async (ctx, payload) => {
          await orch.onHttpEgress(ctx, payload as never);
          return undefined; // observation-only; never vetoes the egress audit.
        },
      );

      bus.subscribe<{
        ownerUserId: string;
        agentId: string;
        skillId: string;
        status: 'active' | 'pending' | 'quarantined';
      }>(
        'skills:proposed',
        PLUGIN_NAME,
        async (ctx, event) => {
          await orch.onSkillsProposed(ctx, event);
          return undefined; // mark-only; never vetoes/transforms.
        },
      );

      // TASK-612 — something this agent's system prompt carries changed.
      // @ax/agents fires it (TASK-989) on every saved identity, soul or
      // Instructions write and every completed first-run setup; any augment
      // provider may announce its own change the same way. The name and
      // payload are @ax/core's, shared with the producers (a misspelled event
      // fails silently both ways). Mark-only: the agent's live sessions are
      // retired at their NEXT turn and the fresh spawn re-reads the identity
      // and re-augments. Never terminates here — a mid-turn terminate hangs the
      // SSE (the Fault-A class bug). Observation-only; never vetoes.
      bus.subscribe<SystemPromptAugmentChangedPayload>(
        SYSTEM_PROMPT_AUGMENT_CHANGED_HOOK,
        PLUGIN_NAME,
        async (ctx, payload) => {
          orch.onSystemPromptAugmentChanged(ctx, payload);
          return undefined;
        },
      );

      // TASK-718 — `agents:deleted` (fired by @ax/agents after the row is gone).
      // Kills the deleted agent's warm keepalive sandboxes at once rather than
      // leaving them to the idle reaper. Observation-only: the delete already
      // committed, so this never vetoes, and it never throws (a failed kill is
      // logged inside).
      bus.subscribe<{ agentId: string }>(
        'agents:deleted',
        PLUGIN_NAME,
        async (ctx, payload) => {
          await orch.onAgentDeleted(ctx, payload);
          return undefined;
        },
      );

      // TASK-833 — `connectors:deleted` (fired by @ax/connectors after the row
      // is gone and its stored key purged). A warm session still holds that
      // key in its credential-proxy session, so the sessions that folded the
      // connector lose their proxy sessions directly (TASK-877, not only on
      // runner exit): at once when no routed turn runs there (TASK-1150: a
      // running decision continuation included), else when that turn ends.
      // They are reaped as soon as they are idle, and retired at routing if a
      // message arrives first.
      // Observation-only: never vetoes, never throws.
      bus.subscribe<unknown>(
        'connectors:deleted',
        PLUGIN_NAME,
        async (ctx, payload) => {
          orch.onConnectorDeleted(ctx, payload);
          return undefined;
        },
      );

      // Dev services on demand (R27). `chat:turn-end-hold` is a question: the
      // answer is the payload with `held: true`, given only for a pending
      // restart of exactly that sandbox and request (onTurnEndHold), so a
      // runner can't hold anything. `chat:turn-segment-end` replaces the held
      // turn-ends; the closing one settles the segment and the request goes on
      // in a new sandbox (continueAfterServiceRestart). On that request's
      // turn-ends from the new sandbox, the answer is not held but names the
      // requests folded into the held segment (TASK-1224), and @ax/ipc-core
      // adds them to the broadcast's `foldedReqIds`.
      bus.subscribe<ChatTurnEndHoldPayload>(
        CHAT_TURN_END_HOLD_HOOK,
        PLUGIN_NAME,
        async (ctx, payload) => orch.onTurnEndHold(ctx, payload),
      );
      bus.subscribe<unknown>(
        CHAT_TURN_SEGMENT_END_HOOK,
        PLUGIN_NAME,
        async (ctx, payload) => {
          orch.onTurnSegmentEnd(ctx, payload);
          return undefined;
        },
      );

      // TASK-1257 — `chat:resume`'s ctx is built by @ax/decisions from the
      // decision row and carries the continuation's own reqId. A failed
      // services restart tells a folded continuation it won't be answered only
      // when it was resumed here for that conversation and agent (the folded
      // ids are the runner's). Observation only: never vetoes, never rewrites.
      //
      // It runs late, after every gate (TASK-1263). usage-limits' gate runs at
      // the default priority, and a refusal ends the fire before this
      // subscriber runs, so a resume that never ran is never recorded. A gate
      // skipped at its bound lets the delivery go on, so this still records
      // that one. A failed restart tells only a streamed resume (the payload's
      // `streamed`): a dark one's reqId is a stand-in that no caller follows,
      // so telling it would only leave an error in the thread. A dark one is
      // recorded apart, and only so that a changed skill list doesn't close the
      // sandbox while the agent still writes that reply.
      const CHAT_RESUME_RECORD_PRIORITY = 100;
      bus.subscribe<unknown>(
        'chat:resume',
        PLUGIN_NAME,
        async (ctx, payload) => {
          orch.onChatResume(ctx, payload);
          return undefined;
        },
        { priority: CHAT_RESUME_RECORD_PRIORITY },
      );

      // TASK-1384 — once a services restart is accepted, its sandbox runs no
      // more tools until that segment ends (onToolPreCall). -200 runs it ahead
      // of every other `tool:pre-call` subscriber, and `fire` stops at the
      // first rejection, so none of them ever sees a refused call: not
      // @ax/routines' preflight (-100, which can call
      // `decisions:reject-unstarted-routine-call`), nor @ax/agent-activity and
      // @ax/decisions (0: the activity line, a standing approval consumed, a
      // hold raised).
      const SERVICE_RESTART_TOOL_GUARD_PRIORITY = -200;
      bus.subscribe<ToolCall>(
        'tool:pre-call',
        PLUGIN_NAME,
        async (ctx, call) => orch.onToolPreCall(ctx, call),
        { priority: SERVICE_RESTART_TOOL_GUARD_PRIORITY },
      );

      // Dev services on demand (spec §3.2) — the two host tools. The ctx is
      // the runner's IPC ctx (session, agent, person, conversation from the
      // session record). Refusals are `ok: false` results, never throws.
      const toolHandlers: Record<string, (ctx: Parameters<typeof orch.stopServices>[0], call: ToolCall) => Promise<ServiceToolResult>> = {
        [RESTART_WITH_SERVICES]: orch.restartWithServices,
        [STOP_SERVICES]: orch.stopServices,
      };
      for (const descriptor of SERVICE_TOOL_DESCRIPTORS) {
        const handler = toolHandlers[descriptor.name]!;
        bus.registerService<ToolCall, ServiceToolResult>(
          `tool:execute:${descriptor.name}`,
          PLUGIN_NAME,
          async (ctx, call) => handler(ctx, call),
        );
      }
      // C3 — offered to agents only where on-demand services are on; off, the
      // executors above still answer (with a refusal) but nothing offers them.
      if (config.onDemandServices?.enabled === true && bus.hasService('tool:register')) {
        const initCtx = makeAgentContext({ sessionId: 'init', agentId: PLUGIN_NAME, userId: 'system' });
        for (const descriptor of SERVICE_TOOL_DESCRIPTORS) {
          await bus.call('tool:register', initCtx, descriptor);
        }
      }
    },
  };
}
