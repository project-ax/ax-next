import { randomUUID } from 'node:crypto';
import {
  PluginError,
  isOutsiderTurn,
  type AgentContext,
  type AgentContextAudience,
  type AgentContextSource,
  type HookBus,
  type Logger,
} from '@ax/core';
// Shared `sandbox:open-session` contract — single source of truth for the
// payload schemas (formerly re-declared here as a structural twin of the
// subprocess backend, which had begun to drift). See @ax/sandbox-protocol.
// Re-exported below so existing importers of this module's
// `OpenSessionInputSchema` keep resolving.
import {
  OpenSessionInputSchema,
  type OpenSessionInput,
  type OpenSessionParsed,
} from '@ax/sandbox-protocol';
import type {
  ResolveMountsInput,
  ResolveMountsOutput,
  MountSpec,
} from '@ax/sandbox-mount-protocol';
import { computeReadinessBudgetMs, type ResolvedSandboxK8sConfig } from './config.js';
import type { K8sCoreApi } from './k8s-api.js';
import { killPod } from './kill.js';
import {
  diagnoseServiceSidecars,
  watchPodExit,
  waitForPodReady,
  type ExitInfo,
} from './lifecycle.js';
import { readServiceImageVolumes } from './image-volumes.js';
import { buildPodSpec } from './pod-spec.js';
import { prepareAgentSandboxMounts } from './prepare-mounts.js';
import { CLAIM_AGENT_LABEL } from './storage-node/protocol.js';

// ---------------------------------------------------------------------------
// sandbox:open-session — k8s impl.
//
// Mirrors the @ax/sandbox-subprocess shape:
//   1. Validate input.
//   2. Mint pod name + per-pod child logger (reqId, podName, synthetic pid).
//      With dev services, read the folders each image marks as volumes
//      (TASK-1275); refuse here, before anything exists, when that fails.
//   3. Call session:create to mint sessionId + token.
//   4. Build pod spec with sessionId/token/requestId/runnerBinary in env
//      plus AX_RUNNER_ENDPOINT = config.hostIpcUrl (the cluster Service
//      URL pointing at the host pod's @ax/ipc-http listener).
//   5. createNamespacedPod.
//   6. Wait for Ready (we still need the pod IP for liveness, just not
//      for runnerEndpoint construction).
//   7. Wire `exited` from a long-lived watchPodExit poll.
//   8. Cleanup-on-exit: terminate session + delete pod (idempotent).
//
// Failures roll back: any exception after step 3 calls session:terminate
// before re-throwing, so a partial init doesn't leave a token alive with
// no pod.
// ---------------------------------------------------------------------------

const PLUGIN_NAME = '@ax/sandbox-k8s';
const HOOK_NAME = 'sandbox:open-session';

// TASK-992 — the two `home-unavailable` refusals (step 2c). Fixed text on
// purpose: neither may carry the agentId or anything else a caller supplied.
const HOME_RESOLVER_MISSING =
  'no durable home for this session: nothing registers sandbox:resolve-mounts, so the agent would have no /files. ' +
  'Configure sandbox.filestore (the k8s preset then loads @ax/workspace-filestore).';
const HOME_NOT_RESOLVED =
  'no durable home for this session: the sandbox:resolve-mounts resolver returned no /files mount for this agent.';
// TASK-1122 — the refusal when a read-only home was asked for and the resolver
// answered with a writable mount anyway. Fixed text, like the two above.
const HOME_NOT_READ_ONLY =
  'sandbox:resolve-mounts must return only read-only mounts when asked for a read-only home';

/**
 * True iff the resolver's output carries a `role: 'user-files'` mount: the
 * agent's durable `/files` home. Takes `unknown` on purpose: the value crossed a
 * plugin boundary unchecked, so anything malformed counts as "no home" (a
 * refusal that still rolls the session back), never a TypeError that skips the
 * rollback.
 */
function hasUserFilesMount(mounts: unknown): boolean {
  return (
    Array.isArray(mounts) &&
    mounts.some(
      (m: unknown) =>
        typeof m === 'object' && m !== null && (m as { role?: unknown }).role === 'user-files',
    )
  );
}

/** True iff every resolved mount is read-only. `unknown` for the same reason. */
function allReadOnly(mounts: unknown): boolean {
  return (
    Array.isArray(mounts) &&
    mounts.every(
      (m: unknown) =>
        typeof m === 'object' && m !== null && (m as { readOnly?: unknown }).readOnly === true,
    )
  );
}

// OpenSessionInputSchema + its OpenSessionInput / OpenSessionParsed types now
// live in @ax/sandbox-protocol (imported above) — re-exported here so existing
// importers of this module keep resolving. NOTE the behavior change from
// adopting the shared schema: the k8s ProxyConfig validation was previously
// lax (`endpoint`/`unixSocketPath` bare-optional, accepting neither/both); the
// shared schema enforces exactly-one + non-empty. The production caller
// (orchestrator's endpointToProxyConfig) always sends exactly one, so this is
// a tightening of a latent gap, not a behavior regression.
export {
  OpenSessionInputSchema,
  type OpenSessionInput,
  type OpenSessionParsed,
};

export interface OpenSessionHandle {
  kill(): Promise<void>;
  exited: Promise<ExitInfo>;
}

export interface OpenSessionResult {
  /** Opaque URI: the cluster Service URL of the host's IPC listener
   *  (`config.hostIpcUrl`). The runner pod connects out to this URL. */
  runnerEndpoint: string;
  handle: OpenSessionHandle;
}

interface SessionCreateInput {
  sessionId: string;
  workspaceRoot: string;
  owner?: {
    userId: string;
    agentId: string;
    agentConfig: {
      displayName: string;
      systemPromptAugment: string;
      systemPromptBootstrapAugment?: string | undefined;
      allowedTools: string[];
      disallowedTools?: string[] | undefined;
      mcpConfigIds: string[];
      model: string;
      runner: string;
      // TASK-989 — the agent's identity from @ax/agents, frozen at spawn.
      // Forwarded verbatim; the session store validates its shape.
      identity?:
        | { identity: string; soul: string; instructions: string; bootstrapMode: boolean }
        | undefined;
    };
    conversationId?: string;
    // TASK-181 — host-derived session origin ('routine' | 'user' | 'external'
    // since TASK-1091), forwarded verbatim into session:create. Host-only: it
    // arrives on the sandbox:open-session hook (orchestrator → here), never
    // from the runner.
    source?: AgentContextSource;
    // TASK-1091 — host-derived audience ('private' | 'shared'), forwarded
    // verbatim into session:create on the same host-only path as `source`.
    audience?: AgentContextAudience;
  };
}
interface SessionCreateOutput {
  sessionId: string;
  token: string;
}
interface SessionTerminateInput {
  sessionId: string;
}

// Synthetic PID counter — pods don't have host-visible PIDs but the rest
// of the system (audit-log, host logger) keys on `pid` for cross-cutting
// correlation. Per-instance so two SandboxK8s plugins in the same process
// don't collide.
function makePidGenerator(): () => number {
  let next = 100_000;
  return () => next++;
}

export interface OpenSessionDeps {
  api: K8sCoreApi;
  /** Core API for fixed ownership preparation; session API may target Sandbox CRs. */
  preparationApi?: K8sCoreApi;
  config: ResolvedSandboxK8sConfig;
  bus: HookBus;
  /** Set by createSandboxK8sPlugin from a per-instance counter. */
  nextPid: () => number;
}

export function createOpenSession(deps: OpenSessionDeps) {
  return async function openSessionImpl(
    ctx: AgentContext,
    rawInput: unknown,
  ): Promise<OpenSessionResult> {
    const parsed = OpenSessionInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        hookName: HOOK_NAME,
        message: `invalid input: ${parsed.error.message}`,
        cause: parsed.error,
      });
    }
    const input: OpenSessionParsed = parsed.data;

    // 1. Pod name + per-pod child logger BEFORE we make any k8s call so
    //    pod_create_failed log lines carry the same bindings as the rest
    //    of the lifecycle. We bind reqId from ctx (already present) and
    //    a synthetic pid from the per-instance counter.
    const podName = `ax-sandbox-${randomUUID().slice(0, 8)}`;
    const pid = deps.nextPid();
    const podLog: Logger = ctx.logger.child({ podName, pid });

    // 1b. TASK-1275 — the folders each dev-service image marks as volumes.
    //     containerd would give each one a writable mount of its own, unsized
    //     and invisible to the kubelet, so the pod covers them (pod-spec), and
    //     it can only cover what it knows. Read them before anything exists:
    //     a refusal here (no provider, an image that can't be read) leaves no
    //     session and no pod behind, and carries the curated `image settings
    //     unreadable` diagnosis. Sessions without services never ask.
    const serviceImageVolumes =
      input.services !== undefined && input.services.length > 0
        ? await readServiceImageVolumes(deps.bus, ctx, input.services, podLog)
        : undefined;

    // 2. Mint session + token. Failures here don't leave anything to clean
    //    up — there's no pod yet. The owner triple (Week 9.5) is forwarded
    //    so the v2 row is written atomically with v1.
    let created: SessionCreateOutput;
    try {
      const sessionCreateInput: SessionCreateInput = {
        sessionId: input.sessionId,
        workspaceRoot: input.workspaceRoot,
      };
      if (input.owner !== undefined) {
        sessionCreateInput.owner = {
          userId: input.owner.userId,
          agentId: input.owner.agentId,
          agentConfig: input.owner.agentConfig,
          ...(input.owner.conversationId !== undefined
            ? { conversationId: input.owner.conversationId }
            : {}),
          // TASK-181 — forward the host-derived session origin so session:create
          // persists it. Conditional-spread keeps the key absent for user turns.
          ...(input.owner.source !== undefined
            ? { source: input.owner.source }
            : {}),
          // TASK-1091 — forward the host-derived audience the same way; the key
          // stays absent when the orchestrator stamped none (a private turn).
          ...(input.owner.audience !== undefined
            ? { audience: input.owner.audience }
            : {}),
        };
      }
      created = await deps.bus.call<SessionCreateInput, SessionCreateOutput>(
        'session:create',
        ctx,
        sessionCreateInput,
      );
    } catch (err) {
      podLog.warn('session_create_failed', {
        err: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }

    // 2b. filestore-user-files (design §4/§6) — resolve the durable per-agent
    //     mounts via `sandbox:resolve-mounts` (@ax/workspace-filestore in the
    //     k8s preset) when the session has an owner, and pass them to
    //     buildPodSpec, which realizes the `nfs` kind as an inline pod volume +
    //     subPath mount and stamps AX_USERFILES_ROOT. Step 2c below refuses an
    //     owned session that ends up without its `/files` home. The session was
    //     minted at step 2; on a resolve failure roll it back so we don't orphan
    //     a live token, mirroring the buildPodSpec failure handler below.
    //
    //     TASK-1122 — an outsider's session (someone with no access to the agent
    //     is present: `source: 'external'`) can read the agent's files but not
    //     change them. /files is the HOME and cwd of every later session and
    //     `/files/bin` is on its PATH, so a write here would outlive the turn as
    //     the agent's own and run in members' private sessions. This provider
    //     grants the session's capabilities (invariant 5), so it asks the
    //     resolver for a read-only realization of the same home; step 2d checks
    //     it got one, and the shared pool never serves it from a standby (its
    //     storage helper would bind /files writable). Keyed on `source`, never
    //     `audience`: a member's channel turn keeps a writable home. Either the
    //     owner the session record is written from or the turn's own ctx (the
    //     orchestrator copies one from the other) naming an outsider is enough;
    //     `isOutsiderTurn` also refuses a source this build doesn't know.
    const readOnlyHome =
      input.owner !== undefined &&
      (isOutsiderTurn(
        input.owner.source !== undefined ? { source: input.owner.source } : {},
      ) ||
        isOutsiderTurn(ctx));
    const resolverLoaded = deps.bus.hasService('sandbox:resolve-mounts');
    let mounts: MountSpec[] = [];
    if (input.owner !== undefined && resolverLoaded) {
      try {
        const resolved = await deps.bus.call<ResolveMountsInput, ResolveMountsOutput>(
          'sandbox:resolve-mounts',
          ctx,
          // Everyone else's input stays `{ owner }`, byte for byte.
          { owner: input.owner, ...(readOnlyHome ? { readOnly: true } : {}) },
        );
        mounts = resolved.mounts;
      } catch (err) {
        podLog.error('resolve_mounts_failed', {
          err: err instanceof Error ? err.message : String(err),
        });
        await deps.bus
          .call<SessionTerminateInput, Record<string, never>>(
            'session:terminate',
            ctx,
            { sessionId: created.sessionId },
          )
          .catch(() => undefined);
        throw err;
      }
    }

    // 2c. TASK-992 — the durable home is REQUIRED. An owned session (every
    //     production session: chat-orchestrator always sets `owner`) must get a
    //     `role: 'user-files'` mount; without one the agent would run with no
    //     /files and lose whatever it saved there. So refuse it, whether nothing
    //     registers the resolver or the resolver gave this agent no home (it
    //     answers `[]` for an agentId that fails its subtree-key check). Check
    //     the ROLE, not the length: the memory view below joins this same array.
    //     Roll the minted session back like every failure path here. The agentId
    //     goes to the structured log only; the message is fixed text, so nothing
    //     a caller or a model supplied can reach it. Ownerless sessions are
    //     unchanged (no production caller opens one).
    if (input.owner !== undefined && !hasUserFilesMount(mounts)) {
      podLog.error('home_unavailable', {
        agentId: input.owner.agentId,
        resolverLoaded,
      });
      await deps.bus
        .call<SessionTerminateInput, Record<string, never>>(
          'session:terminate',
          ctx,
          { sessionId: created.sessionId },
        )
        .catch(() => undefined);
      throw new PluginError({
        code: 'home-unavailable',
        plugin: PLUGIN_NAME,
        hookName: HOOK_NAME,
        message: resolverLoaded ? HOME_NOT_RESOLVED : HOME_RESOLVER_MISSING,
      });
    }

    // 2d. TASK-1122 — asked for a read-only home, the session gets one or none.
    //     The resolver contract says it carries `readOnly` onto every mount it
    //     emits, but this provider grants the capability, so it doesn't take
    //     that on trust: a resolver that answers with a writable mount anyway
    //     would hand an outsider's turn write access to the agent's files.
    //     Refused like every other bad resolver answer here: roll the session
    //     back, fixed text only.
    if (input.owner !== undefined && readOnlyHome && !allReadOnly(mounts)) {
      podLog.error('home_not_read_only', { agentId: input.owner.agentId });
      await deps.bus
        .call<SessionTerminateInput, Record<string, never>>(
          'session:terminate',
          ctx,
          { sessionId: created.sessionId },
        )
        .catch(() => undefined);
      throw new PluginError({
        code: 'invalid-return',
        plugin: PLUGIN_NAME,
        hookName: HOOK_NAME,
        message: HOME_NOT_READ_ONLY,
      });
    }

    if (input.owner !== undefined && deps.bus.hasService('sandbox:memory-mounts')) {
      try {
        const resolved: unknown = await deps.bus.call<ResolveMountsInput, ResolveMountsOutput>(
          'sandbox:memory-mounts',
          ctx,
          { owner: input.owner },
        );
        const memoryMounts = (resolved as { mounts?: unknown } | null)?.mounts;
        // TASK-1091 — an empty list is the resolver withholding the view (memory
        // does that for a shared session), so the pod gets no memory volume and
        // the runner no AX_MEMORY_ROOT. Only an empty list: any other answer must
        // be exactly one well-formed mount. This provider never reads the
        // session's audience itself; whether to show memory is memory's call.
        const withheld = Array.isArray(memoryMounts) && memoryMounts.length === 0;
        if (!withheld) {
          const m =
            Array.isArray(memoryMounts) && memoryMounts.length === 1
              ? (memoryMounts[0] as Record<string, unknown> | null)
              : null;
          if (
            m === null ||
            typeof m !== 'object' ||
            m.kind !== 'nfs' ||
            m.role !== 'memory' ||
            m.readOnly !== true ||
            m.mountPath !== '/memory' ||
            typeof m.server !== 'string' ||
            m.server === '' ||
            typeof m.exportPath !== 'string' ||
            m.exportPath === '' ||
            typeof m.subPath !== 'string' ||
            m.subPath === ''
          ) {
            throw new PluginError({
              code: 'invalid-return',
              plugin: PLUGIN_NAME,
              hookName: HOOK_NAME,
              message:
                'sandbox:memory-mounts must return no mount, or exactly one read-only nfs mount at /memory',
            });
          }
          mounts.push({
            kind: 'nfs',
            role: 'memory',
            mountPath: '/memory',
            server: m.server,
            exportPath: m.exportPath,
            subPath: m.subPath,
            readOnly: true,
          });
        }
      } catch (err) {
        podLog.error('memory_mounts_failed', {
          err: err instanceof Error ? err.message : String(err),
        });
        await deps.bus
          .call<SessionTerminateInput, Record<string, never>>(
            'session:terminate',
            ctx,
            { sessionId: created.sessionId },
          )
          .catch(() => undefined);
        throw err;
      }
    }

    // 3. Build pod spec. runnerEndpoint is fixed at preset-config time
    //    (config.hostIpcUrl) and stamped onto AX_RUNNER_ENDPOINT — the
    //    runner reads it at startup and connects out to the host's
    //    @ax/ipc-http listener.
    //
    //    buildPodSpec can throw (e.g., AX_INSTALLED_SKILLS_JSON over the
    //    256 KiB env-var cap). The session was minted at step 2, so on
    //    throw roll back the session to avoid orphaning a live token
    //    with no pod. Mirror the createNamespacedPod failure handler
    //    below — best-effort terminate, then re-throw.
    let podSpec;
    const extraEnv: Record<string, string> | undefined = (() => {
      const e: Record<string, string> = {
        ...(process.env.AX_COMMIT_TRACE !== undefined ? { AX_COMMIT_TRACE: process.env.AX_COMMIT_TRACE } : {}),
        ...(input.env?.AX_INBOX_IDLE_MS !== undefined ? { AX_INBOX_IDLE_MS: input.env.AX_INBOX_IDLE_MS } : {}),
        ...(input.env?.AX_TURN_LIMIT_MS !== undefined ? { AX_TURN_LIMIT_MS: input.env.AX_TURN_LIMIT_MS } : {}),
      };
      return Object.keys(e).length > 0 ? e : undefined;
    })();
    try {
      // `input.workspaceRoot` (the host's cwd) went to session:create above
      // and stops there: it names nothing inside the runner pod.
      podSpec = buildPodSpec(podName, {
        sessionId: created.sessionId,
        runnerBinary: input.runnerBinary,
        authToken: created.token,
        runnerEndpoint: deps.config.hostIpcUrl,
        // ctx.requestId may be undefined in synthetic tests; pass through.
        requestId: ctx.reqId,
        // proxyConfig is REQUIRED by OpenSessionInputSchema (TASK-838), so
        // every pod gets the per-session proxy env.
        proxyConfig: {
          caCertPem: input.proxyConfig.caCertPem,
          envMap: input.proxyConfig.envMap,
          ...(input.proxyConfig.endpoint !== undefined
            ? { endpoint: input.proxyConfig.endpoint }
            : {}),
          ...(input.proxyConfig.unixSocketPath !== undefined
            ? { unixSocketPath: input.proxyConfig.unixSocketPath }
            : {}),
          // TASK-52: thread the per-session egress-attribution token
          // through to pod-spec (stamped as AX_PROXY_TOKEN). A dropped
          // field here silently disables k8s-side attribution. Required
          // since TASK-784 (the schema rejects a config without it).
          proxyAuthToken: input.proxyConfig.proxyAuthToken,
        },
        // Phase 1 (skill-install): pass installed skills through to pod-spec
        // so the runner pod receives AX_INSTALLED_SKILLS_JSON in its env.
        ...(input.installedSkills !== undefined && input.installedSkills.length > 0
          ? { installedSkills: input.installedSkills }
          : {}),
        // TASK-151: pass dev services through to pod-spec so each renders as a
        // native sidecar (initContainers + restartPolicy:Always). Spread-when-
        // present mirrors installedSkills — a dropped field here silently
        // disables sidecar rendering for the session.
        ...(input.services !== undefined && input.services.length > 0
          ? { services: input.services }
          : {}),
        // TASK-1275: next to the services, the folders their images mark as
        // volumes (step 1b), so pod-spec covers them. pod-spec refuses a
        // service with no list, so a dropped field here fails the open closed.
        ...(serviceImageVolumes !== undefined ? { serviceImageVolumes } : {}),
        // filestore-user-files: pass the resolved durable per-agent mounts so
        // pod-spec realizes the inline nfs volume + subPath mount + stamps
        // AX_USERFILES_ROOT. Spread-when-present mirrors services/installedSkills
        // — a dropped field here silently disables the durable mount.
        ...(mounts.length > 0 ? { mounts } : {}),
        // §3.5 — the agent's runner size; pod-spec clamps it to the chart max.
        ...(input.runnerSize !== undefined ? { runnerSize: input.runnerSize } : {}),
        // Debug: forward the opt-in per-turn transcript-persistence trace flag
        // from the host env (set AX_COMMIT_TRACE=1 on the host deployment) into
        // the runner pod, so commit-trace.ts's decision trace is reachable in
        // k8s — the path was otherwise observable only on failure (the TASK-11
        // diagnosis blocker). From the host env it forwards ONLY this one debug
        // boolean (off when absent), plus the two schema-checked timing values
        // the orchestrator set on the session (§6.2) — nothing else.
        ...(extraEnv !== undefined ? { extraEnv } : {}),
      }, deps.config);
    } catch (err) {
      podLog.error('pod_spec_build_failed', {
        err: err instanceof Error ? err.message : String(err),
      });
      await deps.bus
        .call<SessionTerminateInput, Record<string, never>>(
          'session:terminate',
          ctx,
          { sessionId: created.sessionId },
        )
        .catch(() => undefined);
      throw err;
    }

    // Bind storage authority to the host-authorized owner, independently of
    // potentially untrusted mount-resolver output. Generic templates have no owner.
    if (deps.config.sharedPool && input.owner) podSpec.metadata.labels[CLAIM_AGENT_LABEL] = input.owner.agentId;

    podLog.info('creating_pod', {
      namespace: deps.config.namespace,
      image: deps.config.image,
    });

    // Tell the UI we're about to provision the pod. `chat:phase` is a
    // backend-agnostic notification (the value `'sandbox-starting'` is
    // shared with future docker / firecracker providers — subscribers
    // must not key off it for k8s-specific behavior). Awaited so the
    // SSE buffer-fill + per-connection subscribers see the phase
    // BEFORE pod create races ahead; the call is microseconds because
    // those subscribers are sync. Subscriber-thrown errors are caught
    // by the bus (logged as `hook_subscriber_failed`); a rejection-
    // returning subscriber is intentionally NOT veto-capable here —
    // we ignore the FireResult so a misbehaving subscriber can't block
    // sandbox startup.
    await deps.bus.fire('chat:phase', ctx, {
      reqId: ctx.reqId,
      phase: 'sandbox-starting' as const,
    });

    try {
      // TASK-1122 — a read-only home never takes a standby (the shared pool
      // routes it to the direct path, see shared-pool.ts), so it isn't pooled.
      const pooled = deps.config.sharedPool &&
        Object.values(deps.config.sharedPool.runnerBinaries).includes(input.runnerBinary) &&
        (input.services?.length ?? 0) === 0 &&
        input.runnerSize === undefined &&
        !readOnlyHome;
      if (deps.config.backend === 'agent-sandbox' && !pooled) {
        podSpec = await prepareAgentSandboxMounts(deps.preparationApi ?? deps.api, podSpec, deps.config, podLog);
      }
      await deps.api.createNamespacedPod({
        namespace: deps.config.namespace,
        body: podSpec,
      });
    } catch (err) {
      podLog.error('pod_create_failed', {
        err: err instanceof Error ? err.message : String(err),
      });
      // Roll back the session so we don't leave a live token with no pod.
      await deps.bus
        .call<SessionTerminateInput, Record<string, never>>(
          'session:terminate',
          ctx,
          { sessionId: created.sessionId },
        )
        .catch(() => undefined);
      throw new PluginError({
        code: 'pod-create-failed',
        plugin: PLUGIN_NAME,
        hookName: HOOK_NAME,
        message: `failed to create pod ${podName}: ${err instanceof Error ? err.message : String(err)}`,
        cause: err,
      });
    }

    // 4. Wait for Ready. A failure here means the pod never reached a
    //    state where IPC could connect; roll back. We still resolve the
    //    pod IP here for the readiness signal (the API mock returns it),
    //    but it does NOT determine runnerEndpoint anymore — that's the
    //    host's @ax/ipc-http URL, fixed at preset-config time.
    // TASK-151 (I6): native service sidecars start SEQUENTIALLY and each pays
    // JVM cold-start + image pull, so the flat readinessTimeoutMs (tuned for a
    // service-less runner Ready in ~5s) would time out a healthy multi-service
    // pod. Scale the budget by service count. Service-less sessions keep 60s.
    const readinessBudgetMs = computeReadinessBudgetMs({
      baseTimeoutMs: deps.config.readinessTimeoutMs,
      serviceCount: input.services?.length ?? 0,
      perServiceColdStartMs: deps.config.perServiceColdStartMs,
    });
    try {
      await waitForPodReady({
        api: deps.api,
        podName,
        namespace: deps.config.namespace,
        pollIntervalMs: deps.config.readinessPollMs,
        timeoutMs: readinessBudgetMs,
        podLog,
      });
    } catch (err) {
      // TASK-160 — SELF-DIAGNOSE a service-sidecar startup failure BEFORE the
      // cleanup deletes the pod. A declared dev service that can't start (most
      // often EROFS because a dir it writes isn't in writablePaths) keeps the
      // pod from ever reaching Ready, so the readiness wait fails with a
      // generic timeout. When this session declared services, read the pod's
      // current status + the offending sidecar's bounded log tail and, if we
      // can name the service + path, throw an enriched error carrying a neutral
      // `serviceDiagnosis` the orchestrator surfaces to the author. Best-effort
      // — any failure here falls through to the original error.
      let enriched: PluginError | undefined;
      if ((input.services?.length ?? 0) > 0) {
        try {
          const pod = (await deps.api.readNamespacedPod({
            name: podName,
            namespace: deps.config.namespace,
          })) as Parameters<typeof diagnoseServiceSidecars>[0]['pod'];
          const diagnosis = await diagnoseServiceSidecars({
            api: deps.api,
            pod,
            podName,
            namespace: deps.config.namespace,
            podLog,
          });
          if (diagnosis !== undefined) {
            enriched = new PluginError({
              code: 'service-sidecar-failed',
              plugin: PLUGIN_NAME,
              hookName: HOOK_NAME,
              message: `dev service '${diagnosis.service}' failed to start in pod ${podName}`,
              cause: err,
              diagnosis: { ...diagnosis },
            });
          }
        } catch {
          // Diagnosis is best-effort — keep the original error.
        }
      }
      // Cleanup: kill the pod (idempotent — it may already be Failed)
      // and tear down the session.
      await killPod({
        api: deps.api,
        podName,
        namespace: deps.config.namespace,
        podLog,
      }).catch(() => undefined);
      await deps.bus
        .call<SessionTerminateInput, Record<string, never>>(
          'session:terminate',
          ctx,
          { sessionId: created.sessionId },
        )
        .catch(() => undefined);
      throw enriched ?? err;
    }

    const runnerEndpoint = deps.config.hostIpcUrl;

    // 5. exited promise — long-lived poll until the pod reaches a
    //    terminal phase. We do NOT await; the caller listens.
    const exited = watchPodExit({
      api: deps.api,
      podName,
      namespace: deps.config.namespace,
      pollIntervalMs: deps.config.readinessPollMs,
      podLog,
    });

    // 6. Cleanup-on-exit. Mirrors sandbox-subprocess's child-close handler.
    //    session:terminate is best-effort + deduped: handle.kill() also
    //    attempts cleanup, and either path is idempotent.
    void exited
      .then(async () => {
        await deps.bus
          .call<SessionTerminateInput, Record<string, never>>(
            'session:terminate',
            ctx,
            { sessionId: created.sessionId },
          )
          .catch((err) => {
            podLog.warn('session_terminate_failed', {
              sessionId: created.sessionId,
              err: err instanceof Error ? err.message : String(err),
            });
          });
        // Delete the pod after exit — keeps Failed/Succeeded pods from
        // accumulating in the namespace. 404 here means GC already ran.
        await killPod({
          api: deps.api,
          podName,
          namespace: deps.config.namespace,
          podLog,
        }).catch(() => undefined);
      })
      .catch(() => undefined);

    const kill = async (): Promise<void> => {
      if (deps.config.backend === 'agent-sandbox') {
        // Revoke before asking a controller to delete: a failed deletion must
        // never leave a replacement Pod with a usable AX capability token.
        await deps.bus.call<SessionTerminateInput, Record<string, never>>(
          'session:terminate', ctx, { sessionId: created.sessionId },
        );
      }
      // Idempotent. The cleanup-on-exit handler will also try to delete;
      // either is fine because killPod swallows 404.
      await killPod({
        api: deps.api,
        podName,
        namespace: deps.config.namespace,
        podLog,
      }).catch(() => undefined);
      // We DON'T await `exited` here — that's the caller's job. The
      // sandbox-subprocess sibling does await; for k8s the pod takes
      // grace_period_seconds (5s) to actually go away which is too long
      // for the orchestrator's tight teardown. Returning fast and letting
      // the orchestrator decide whether to await `exited` is cleaner.
    };

    podLog.info('pod_created', { runnerEndpoint });
    // Provisioning has finished. Model/SDK initialization and response latency
    // are separate from sandbox readiness; don't leave the UI in setup until
    // the first content chunk. The phase has the same meaning for any provider.
    await deps.bus.fire('chat:phase', ctx, {
      reqId: ctx.reqId,
      phase: 'sandbox-ready' as const,
    });
    return { runnerEndpoint, handle: { kill, exited } };
  };
}

export { makePidGenerator };
