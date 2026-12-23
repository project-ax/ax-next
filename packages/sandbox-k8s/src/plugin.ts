import type { Plugin } from '@ax/core';
import { createSessionStatus, SessionStatusSchema } from './session-status.js';
import { OpenSessionResultSchema } from '@ax/sandbox-protocol';
import type {
  ReadUserFileRangeInput,
  ReadUserFileRangeOutput,
  ReadUserFilesInput,
  ReadUserFilesOutput,
  UserFilesUsageInput,
  UserFilesUsageOutput,
} from '@ax/sandbox-mount-protocol';
import type { ZodType } from 'zod';
import { computeOpenSessionTimeoutMs, resolveConfig, type SandboxK8sConfig } from './config.js';
import { createDefaultK8sApi, createDefaultSandboxApi, type K8sCoreApi } from './k8s-api.js';
import { createAgentSandboxSessionApi, SANDBOX_SELECTOR, type SandboxCustomApi } from './agent-sandbox.js';
import { createSharedPoolSessionApi, retireSharedClaims } from './shared-pool.js';
import { createStorageClient, type StorageClient } from './storage-client.js';
import {
  createOpenSession,
  makePidGenerator,
  type OpenSessionResult,
} from './open-session.js';
import { startOrphanSweeper, type OrphanSweeperHandle } from './sweep.js';
import {
  cleanupUserFiles,
  measureUserFiles,
  ownerFromAgentId,
  readUserFileRange,
  readUserFiles,
} from './user-files-ops.js';

const PLUGIN_NAME = '@ax/sandbox-k8s';

// Structural twin of @ax/agents' AgentsDeletedEvent (I2 — no cross-plugin
// import; the bus is the API). We read only `agentId` (the per-agent subtree
// key) + `ownerId` (forwarded as the resolver owner's userId, which the
// resolvers ignore).
interface AgentsDeletedEvent {
  agentId: string;
  ownerId: string;
  ownerType: 'user' | 'team';
}

// See @ax/sandbox-protocol OpenSessionResultSchema: a `.passthrough()` schema
// that asserts only `runnerEndpoint` and lets the live `handle` ride through
// untouched (a strict schema would strip it). Cast to the hook's output type
// because the passthrough infer-type can't be proven assignable to the typed
// `OpenSessionResult` (its `handle` is a live object the schema doesn't model).
const OPEN_SESSION_RETURNS =
  OpenSessionResultSchema as unknown as ZodType<OpenSessionResult>;

export interface CreateSandboxK8sPluginOptions extends SandboxK8sConfig {
  /**
   * Override the k8s client. Tests pass a mock; production omits this and
   * the plugin loads kubeconfig (in-cluster first, then ~/.kube/config).
   */
  api?: K8sCoreApi;
  sandboxApi?: SandboxCustomApi;
  storageClient?: StorageClient;
}

export function createSandboxK8sPlugin(
  opts: CreateSandboxK8sPluginOptions = {},
): Plugin {
  const { api: apiOverride, sandboxApi: sandboxApiOverride, storageClient, ...rawConfig } = opts;
  const config = resolveConfig(rawConfig);

  // TASK-170: held across init → shutdown so the periodic orphan-sweep timer is
  // cleared cleanly on kernel shutdown (the kernel calls shutdown() on SIGTERM).
  let sweeper: OrphanSweeperHandle | undefined;
  let sandboxSweeper: OrphanSweeperHandle | undefined;

  return {
    manifest: {
      name: PLUGIN_NAME,
      version: '0.0.0',
      // `sandbox:read-user-files` (filestore-user-files §11 host-read): the
      // host's READ-ONLY view of an agent's durable NFS user-files subtree, so
      // the web UI can serve those files without entering a live sandbox.
      // Realized either by a direct read of the export mounted read-only into
      // the host pod (`userFilesHostReadRoot`) or, when that is unset, by a
      // short-lived pod that mounts the export read-only. Single-homed
      // registration either way — see user-files-ops.ts.
      //
      // `sandbox:read-user-file-range` (TASK-1014): one byte range of one file
      // in that subtree, read-only, so a download can stream a file of any
      // size. Host mount ONLY — with `userFilesHostReadRoot` unset it throws
      // `user-files-download-unavailable` rather than run a pod per range.
      //
      // `sandbox:user-files-usage` (TASK-993): how much an agent's durable
      // subtree holds, for the storage limit. Host mount ONLY — with
      // `userFilesHostReadRoot` unset it throws `user-files-usage-unavailable`
      // rather than run a pod per turn end.
      registers: [
        'sandbox:open-session',
        'sandbox:read-user-file-range',
        'sandbox:read-user-files',
        'sandbox:session-status',
        'sandbox:user-files-usage',
      ],
      // Mirrors sandbox-subprocess. We DON'T list ipc:start / ipc:stop /
      // llm-proxy:start because the k8s pod runs its own listeners — those
      // host-side hooks are subprocess-impl-specific. Once the pod-side
      // HTTP server lands, the orchestration sketch may grow.
      calls: ['session:create', 'session:terminate'],
      // filestore-user-files (design §4): `sandbox:resolve-mounts` is the
      // durable per-agent mount resolver (@ax/workspace-filestore in the k8s
      // preset). open-session calls it for every owned session and realizes
      // each `nfs` mount as an inline pod volume + subPath mount. It stays an
      // OPTIONAL call because boot does not need it, but open-session REFUSES
      // an owned session that gets no `role:'user-files'` mount (TASK-992: the
      // durable /files home is required). The host-side ops below,
      // `sandbox:read-user-files`, `sandbox:read-user-file-range`,
      // `sandbox:user-files-usage` and the `agents:deleted` cleanup, call it
      // to learn an agent's server/exportPath/subPath and keep degrading
      // gracefully when no resolver is loaded (the meter by throwing, never by
      // answering 0).
      optionalCalls: [
        {
          hook: 'sandbox:resolve-mounts',
          degradation:
            'open-session REFUSES owned sessions (no durable /files home); ' +
            'host-read (previews and download ranges) answers unavailable, ' +
            'the usage meter throws home-unavailable, and agent-delete ' +
            'cleanup is a no-op',
        },
        {
          hook: 'sandbox:memory-mounts',
          degradation:
            'no read-only memory-export mount; AX_MEMORY_ROOT unset and the ' +
            'runner sees no /memory view',
        },
        // TASK-1275: the folders each dev-service image marks as volumes
        // (@ax/connectors reads them from the image's registry by digest).
        // open-session reads them before it opens a session with services,
        // and pod-spec covers each one, so containerd can't give it an
        // unsized writable mount of its own. Optional because boot doesn't
        // need it and sessions without services never ask; but a session
        // with services is refused without it (fail closed).
        {
          hook: 'sandbox:image-volumes',
          degradation:
            'open-session REFUSES sessions with dev services: the folders their ' +
            'images mark as volumes cannot be read, so they cannot be covered',
        },
      ],
      // filestore-user-files §11 cleanup: when an agent is deleted, reclaim its
      // durable user-files subtree via a short-lived mount-and-rm pod. Fired by
      // @ax/agents AFTER the row is gone; isolated by HookBus.fire so a cleanup
      // failure never affects the delete.
      subscribes: ['agents:deleted'],
    },
    async init({ bus }) {
      // Verified against the pinned `@kubernetes/client-node@1.4.0` (see
      // package.json — exact pin, no caret, no tilde). At this version the
      // library uses node-fetch and allocates a fresh http/https/proxy Agent
      // per request inside `applySecurityAuthentication` (see
      // node_modules/@kubernetes/client-node/dist/config.js: `createAgent`
      // and `applySecurityAuthentication`, called from each generated method
      // in dist/gen/apis/CoreV1Api.js). The Agent lives on the per-request
      // `requestContext`, not on the API client or KubeConfig — there is no
      // long-lived per-client Agent for us to `.destroy()`. So no `shutdown()`
      // slot is needed for this plugin.
      //
      // TODO: re-verify on any minor- or major-version bump of
      // `@kubernetes/client-node`. If the library starts caching an Agent on
      // the client for connection reuse, or moves back to axios with an
      // explicit instance, this plugin needs a `shutdown()` that destroys
      // whatever long-lived handle the new version retains.
      const api = apiOverride ?? (await createDefaultK8sApi());
      const custom = config.backend === 'agent-sandbox'
        ? sandboxApiOverride ?? await createDefaultSandboxApi() : undefined;
      if (custom) {
        // Fail at boot for missing CRD, unsupported served version, or RBAC.
        // Never silently fall back to ordinary Pods.
        await custom.listNamespacedCustomObject({ group: 'agents.x-k8s.io',
          version: config.agentSandboxApiVersion, plural: 'sandboxes',
          namespace: config.namespace, labelSelector: SANDBOX_SELECTOR, limit: 1 });
      }
      let sessionApi = config.backend === 'agent-sandbox'
        ? createAgentSandboxSessionApi(api, custom!, config)
        : api;
      if (config.sharedPool) {
        await retireSharedClaims(custom!, config);
        sessionApi = await createSharedPoolSessionApi(api, custom!, sessionApi,
          storageClient ?? createStorageClient(api, config.sharedPool), config);
      }

      // I5: warn loudly when an operator opts out of gVisor. The
      // userspace kernel is the second isolation layer and the cluster
      // RBAC the first; running without it is supportable but is the
      // single biggest knob in this provider's threat model.
      if (config.runtimeClassName.length === 0) {
        // We don't have a logger at init time — AgentContext is per-request
        // and `init` runs before any chat. Emit on stderr; this is
        // boot-time, single-shot, and users grepping their logs will see
        // a clear marker.
        process.stderr.write(
          '[ax/sandbox-k8s] WARN: runtimeClassName is empty — pods will run on the host kernel without gVisor. ' +
            'This is supported only for trusted single-tenant deployments. Set runtimeClassName: "gvisor" to re-enable.\n',
        );
      }

      const nextPid = makePidGenerator();
      const impl = createOpenSession({ api: sessionApi, preparationApi: api, config, bus, nextPid });
      bus.registerService('sandbox:session-status', PLUGIN_NAME, createSessionStatus(api, custom, config), { returns: SessionStatusSchema });

      // The bus timeout FOLLOWS the readiness budget (TASK-1240). The handler
      // waits for the pod with `computeReadinessBudgetMs` (60 s, plus 2 min per
      // dev service), and when that wait gives up it names the failing service
      // and deletes the pod before it throws. A fixed 300 s used to fire first
      // from 3 services up, so the caller got a bare timeout while the pod lived
      // on for minutes. `computeOpenSessionTimeoutMs` sizes the backstop per
      // call: the budget this call will use, plus the mount-preparation pod's
      // own deadline, plus 3 minutes for the rest. A service-less open keeps
      // 300 s.
      //
      // NO `stallWarnMs` override, deliberately (TASK-505). A warm service-less
      // spawn takes seconds, so one still running at 15 s is worth a line; a
      // spawn with services logs that line once, then its outcome.
      bus.registerService<unknown, OpenSessionResult>(
        'sandbox:open-session',
        PLUGIN_NAME,
        impl,
        {
          timeoutMs: (input) => computeOpenSessionTimeoutMs(config, input),
          returns: OPEN_SESSION_RETURNS,
        },
      );

      // §11 host-read. Read-only end to end (the one-shot reader pod mounts the
      // export `readOnly: true` and the resolver realization is read-only); a
      // caller-supplied path is confined to the agent's own subtree. No durable
      // resolver loaded → `{ kind: 'unavailable' }` (a fact about the deployment,
      // NOT the same answer as a path that is not there — TASK-403); a read that
      // FAILED throws, so the host can say 'we could not look'. The timeout is
      // sized for the
      // POD realization, which can take seconds (pull + mount + read); the
      // host-mounted realization returns in milliseconds and never approaches
      // it. No `stallWarnMs` override, for the same reason as open-session
      // above: the timeout is a worst-case backstop, not a typical duration, so
      // a read still running at 15s is a fact worth logging rather than noise.
      bus.registerService<ReadUserFilesInput, ReadUserFilesOutput>(
        'sandbox:read-user-files',
        PLUGIN_NAME,
        async (ctx, input) => readUserFiles(ctx, bus, api, config, ctx.logger, input),
        { timeoutMs: 180_000 },
      );

      // TASK-1014 download read. Read-only, host mount only, never a pod (the
      // handler is not given the k8s API, so with the root unset it throws
      // `user-files-download-unavailable` and creates nothing). Why 30 s and
      // not host-read's 180 s: that one is sized for a pod; this is ONE
      // host-side read of one range per call (the download route asks for
      // 1 MiB at a time; the hook allows at most 16 MiB) through the read-only
      // NFS mount, which takes milliseconds on a healthy export. 30 s turns a
      // wedged NFS read into a `timeout` that ends the download (a 503 before
      // the first byte, an aborted body after it) instead of holding it open
      // for minutes per range. The default 15 s stall warning stays: a range
      // still in flight at 15 s is worth a line.
      bus.registerService<ReadUserFileRangeInput, ReadUserFileRangeOutput>(
        'sandbox:read-user-file-range',
        PLUGIN_NAME,
        async (ctx, input) => readUserFileRange(ctx, bus, config, input),
        { timeoutMs: 30_000 },
      );

      // TASK-993 usage meter. Read-only, host mount only, never a pod (the
      // handler is not even given the k8s API). The walk bounds itself at
      // 120 s; the timeout is the bus-side backstop above that.
      bus.registerService<UserFilesUsageInput, UserFilesUsageOutput>(
        'sandbox:user-files-usage',
        PLUGIN_NAME,
        async (ctx, input) => measureUserFiles(ctx, bus, config, ctx.logger, input),
        { timeoutMs: 180_000 },
      );

      // §11 cleanup-on-agent-delete. A short-lived mount-and-rm pod removes
      // EXACTLY this agentId's subtree (validated single segment), never a
      // sibling's (cross-tenant safety, §9). Best-effort — a failure is logged,
      // never propagated (the delete already committed).
      bus.subscribe<AgentsDeletedEvent>(
        'agents:deleted',
        PLUGIN_NAME,
        async (ctx, event) => {
          await cleanupUserFiles(
            ctx,
            bus,
            api,
            config,
            ownerFromAgentId(event.agentId, event.ownerId),
            ctx.logger,
          );
          return undefined;
        },
      );

      // TASK-170: start the orphan-sweep. It reclaims terminated runner pods a
      // transient-failed delete left behind (runner pods have no
      // ownerReference, so nothing else GCs them). Disabled when the interval
      // is <= 0 (tests, or a deployment that reaps another way). Uses the
      // EXISTING pods list/delete grant; the list is label-scoped to runner
      // pods so it can never touch the host pod.
      if (config.orphanSweepIntervalMs > 0) {
        sweeper = startOrphanSweeper({
          api,
          namespace: config.namespace,
          intervalMs: config.orphanSweepIntervalMs,
          terminalAgeMs: config.orphanSweepTerminalAgeMs,
        });
        if (config.backend === 'agent-sandbox') {
          sandboxSweeper = startOrphanSweeper({ api: sessionApi, namespace: config.namespace,
            intervalMs: config.orphanSweepIntervalMs, terminalAgeMs: config.orphanSweepTerminalAgeMs });
        }
      }
    },

    async shutdown() {
      if (sandboxSweeper !== undefined) {
        await sandboxSweeper.stop();
        sandboxSweeper = undefined;
      }
      // Stop the periodic sweep so the kernel/test harness can drain. The
      // bus's service registration needs no explicit unregister — the bus is
      // single-use per process. Idempotent: handle.stop() no-ops on a second
      // call, and we drop the reference so a re-init starts fresh.
      if (sweeper !== undefined) {
        await sweeper.stop();
        sweeper = undefined;
      }
    },
  };
}
