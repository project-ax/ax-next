// ---------------------------------------------------------------------------
// Config + defaults.
//
// Every field is optional in the user-facing shape EXCEPT `hostIpcUrl`,
// which is required — there's no useful default; the right value comes
// from the chart's host Service URL. Defaults for the rest live here in
// one place. Resolving early lets every other module take a fully-populated
// `ResolvedSandboxK8sConfig` and not deal with `??` everywhere.
// ---------------------------------------------------------------------------

import { PluginError } from '@ax/core';
import { MAX_OPEN_SESSION_SERVICES } from '@ax/sandbox-protocol';

export interface SharedPoolConfig {
  replicas: number; prefix: string; storageNamespace: string; tlsDirectory: string; serverName: string;
  runnerBinaries: Record<string, string>;
  userFiles: { server: string; exportPath: string };
  memory?: { server: string; exportPath: string };
}

export interface SandboxK8sConfig {
  sharedPool?: SharedPoolConfig;
  /** Session lifecycle owner. Auxiliary file-operation pods stay ordinary Pods. */
  backend?: 'pod' | 'agent-sandbox';
  /** Served Agent Sandbox CRD version. v0.4.6 uses v1alpha1. */
  agentSandboxApiVersion?: 'v1alpha1' | 'v1beta1';
  /**
   * Cluster-internal URL the runner pods use to reach the host's IPC
   * listener (e.g. `http://ax-next-host.ax-next.svc.cluster.local:80`).
   * Required — there is no useful default. The preset reads this from
   * the chart's `host.ipcUrl` (or `AX_K8S_HOST_IPC_URL` env) and threads
   * it through to every runner pod via `AX_RUNNER_ENDPOINT`.
   */
  hostIpcUrl?: string;
  /** Namespace to create pods in. Default: 'ax-next'. */
  namespace?: string;
  /** Container image bundling both runners. Default: 'ax-next/agent:latest'. */
  image?: string;
  /**
   * RuntimeClassName. Default: 'gvisor'. Setting this to '' (empty
   * string) opts out of the userspace kernel and runs on the host kernel
   * directly — we warn loudly at plugin init when this happens. Operators
   * who know exactly what they're doing (single-tenant, trusted models)
   * may want this; everyone else should leave the default.
   */
  runtimeClassName?: string;
  /** Image-pull secrets for private registries. */
  imagePullSecrets?: string[];
  /** CPU limit for the runner container. Default: '1'. */
  cpuLimit?: string;
  /** Memory limit. Default: '1Gi'. */
  memoryLimit?: string;
  /** CPU request. Default: '100m'. */
  cpuRequest?: string;
  /** Memory request. Default: '256Mi'. */
  memoryRequest?: string;
  /** Hard wall-clock pod lifetime cap (seconds). Default 6 h (21600). With
   *  idle-keepalive a warm pod can live across many turns; this is the
   *  ceiling that bounds a continuously-active conversation and the rare
   *  host-crash-plus-wedged-runner orphan. Idle pods are reaped far sooner
   *  by the host idle timer / runner idle floor. */
  activeDeadlineSeconds?: number;
  /**
   * Pod-readiness poll interval (ms). Default: 250 ms. Tests override
   * to 1ms for speed. Production at 250ms keeps the kube-apiserver
   * load light without making the user wait noticeably.
   */
  readinessPollMs?: number;
  /**
   * Pod-readiness timeout (ms). Default: 60_000 ms (1 min). After this
   * we give up, throw a PluginError, and roll back the session. Most
   * pods are Ready in ~5s; a value above a minute usually means image
   * pull is failing — surfacing fast helps the operator notice.
   */
  readinessTimeoutMs?: number;
  /**
   * TASK-151 — per-SERVICE-sidecar CPU limit. Each declared `services[]`
   * descriptor renders as a native sidecar (`initContainers` +
   * `restartPolicy: Always`); this caps its CPU. Default: '1'. Resourcing is a
   * config default, NOT a descriptor field — the descriptor stays
   * backend-agnostic (I1).
   */
  serviceCpuLimit?: string;
  /** Per-service-sidecar memory limit. Default: '1Gi'. */
  serviceMemoryLimit?: string;
  /** Per-service-sidecar CPU request. Default: '100m'. */
  serviceCpuRequest?: string;
  /**
   * Per-service-sidecar memory REQUEST. Default: '512Mi'. Higher than the
   * runner's 256Mi floor because the canonical dev services (a JVM Kafka
   * broker, Mongo) want headroom to start.
   */
  serviceMemoryRequest?: string;
  /** Ceiling for an agent's runner CPU request and limit (millicores). Default: 8000. */
  runnerCpuLimitMaxMillis?: number;
  /** Ceiling for an agent's runner memory request and limit (MiB). Default: 16384. */
  runnerMemoryLimitMaxMiB?: number;
  /** Ceiling for a descriptor's per-service CPU request and limit (millicores). Default: 4000. */
  serviceCpuLimitMaxMillis?: number;
  /** Ceiling for a descriptor's per-service memory request and limit (MiB). Default: 4096. */
  serviceMemoryLimitMaxMiB?: number;
  /** Size limit (MiB) of a service's writable-path emptyDir when the descriptor sets none. Default: 2048. */
  serviceStorageDefaultMiB?: number;
  /**
   * TASK-151 — per-service cold-start allowance (ms) added to the pod-readiness
   * budget for EACH declared service. Native sidecars start SEQUENTIALLY (each
   * gates the next via its startup probe), a JVM broker on a fresh gVisor node
   * pays a multi-hundred-MB image pull, and the JVM itself is slow to come up —
   * so the budget must scale with service count. Default: 120_000 (2 min/svc).
   * Applied by `computeReadinessBudgetMs`; service-less sessions keep the flat
   * `readinessTimeoutMs`.
   */
  perServiceColdStartMs?: number;
  /**
   * Node-filesystem path that backs `/var/run/ax` in BOTH the host pod
   * and every runner pod, so the credential-proxy's Unix socket and CA
   * certificate live in a directory readable from both sides.
   *
   * When set, every runner pod gets a `hostPath` volume at this node
   * path mounted at `/var/run/ax`, and the runner env carries the
   * proxy's socket path + the CA cert path so the SDK can reach the
   * credential-proxy and trust its MITM certs. When unset, runner pods
   * get NO proxy mount and crash at boot with "missing AX_PROXY_*" —
   * which is the intended posture for presets that don't load
   * `@ax/credential-proxy`.
   *
   * `hostPath` is a kind-only / single-node posture. Production deploys
   * should switch the credential-proxy to TCP listen mode and reach it
   * over a Service (set `proxyEndpoint` instead). Documented in SECURITY.md.
   *
   * Mutually exclusive with `proxyEndpoint` — `resolveConfig` rejects both.
   */
  proxySocketHostPath?: string;
  /**
   * Cluster-reachable URL of the credential-proxy's TCP listener, fronted
   * by a k8s Service (e.g.
   * `http://ax-next-proxy.ax-next.svc.cluster.local:8888`). This is the
   * production-gVisor posture (GKE Sandbox bans `hostPath`).
   *
   * When set, runner pods get NO `proxy-socket` hostPath mount; instead
   * pod-spec stamps the proxy endpoint (`AX_PROXY_ENDPOINT` / `HTTPS_PROXY`)
   * from the per-session `proxyConfig.endpoint` and delivers the MITM CA
   * cert as an `AX_PROXY_CA_PEM` env var (the runner writes it to a tmpfs
   * path at boot — the host can't write into the runner pod without a
   * shared dir). The CA cert is a public key, safe inside the sandbox (I1).
   *
   * Mutually exclusive with `proxySocketHostPath` — `resolveConfig` rejects
   * both. Empty = unset.
   */
  proxyEndpoint?: string;
  /**
   * Node/pod-filesystem path where the WHOLE user-files export is mounted
   * READ-ONLY into the HOST pod, so `sandbox:read-user-files` can read an
   * agent's durable subtree directly instead of running a pod per call.
   *
   * When set, the host-read realization is a plain filesystem read under
   * `<userFilesHostReadRoot>/<agentId>`. When unset (the default), it falls
   * back to the one-shot reader pod — correct, but a pod create + poll + log
   * read + delete for every directory click and every file open, which on a
   * cold-start-prone cluster is seconds per interaction. The chart sets this
   * whenever the Filestore export is also mounted into the host Deployment.
   *
   * `sandbox:user-files-usage` (TASK-993, the storage limit's count of an
   * agent's files) measures through this mount too, walking
   * `<userFilesHostReadRoot>/<agentId>` without following links. It has no pod
   * fallback (a pod per turn end is far too expensive for a meter): unset, it
   * throws `user-files-usage-unavailable` and agents' files go unmeasured.
   *
   * `sandbox:read-user-file-range` (TASK-1014, Files-tab downloads) reads
   * through this mount ONLY, the same way, one byte range per call. No pod
   * fallback either (a pod per 1 MiB range would be absurd): unset, it throws
   * `user-files-download-unavailable`, so previews still work and downloads
   * do not.
   *
   * WHAT THIS COSTS, stated plainly: without it the host has NO access to any
   * agent subtree and cross-tenant isolation is STRUCTURAL. With it the host
   * can read every agent's files and that isolation becomes CODE — the route's
   * `agents:resolve` ACL plus the per-component no-follow walk in
   * `@ax/user-files-read`. The mount must be `readOnly: true`; nothing on this
   * path ever opens a writable handle. See SECURITY.md and the host-read note
   * in user-files-ops.ts.
   *
   * Empty = unset.
   */
  userFilesHostReadRoot?: string;
  /**
   * TASK-170 — how often (ms) the orphan-sweep runs. The sweep reclaims
   * terminated runner pods (Succeeded/Failed) that a transient-failed delete
   * left behind — runner pods have no ownerReference, so nothing else GCs them.
   * Default 300_000 (5 min). Set <= 0 to DISABLE the sweeper entirely (tests, or
   * a deployment that reaps pods some other way).
   */
  orphanSweepIntervalMs?: number;
  /**
   * TASK-170 — minimum age (ms) a terminal runner pod must reach before the
   * orphan-sweep deletes it. Generously past a normal teardown (5 s grace +
   * a couple of killPod retries) so we never race the legitimate
   * cleanup-on-exit path. Default 600_000 (10 min).
   */
  orphanSweepTerminalAgeMs?: number;
}

export interface ResolvedSandboxK8sConfig {
  sharedPool?: SharedPoolConfig;
  backend: 'pod' | 'agent-sandbox';
  agentSandboxApiVersion: 'v1alpha1' | 'v1beta1';
  hostIpcUrl: string;
  namespace: string;
  image: string;
  runtimeClassName: string;
  imagePullSecrets?: string[];
  cpuLimit: string;
  memoryLimit: string;
  cpuRequest: string;
  memoryRequest: string;
  activeDeadlineSeconds: number;
  readinessPollMs: number;
  readinessTimeoutMs: number;
  serviceCpuLimit: string;
  serviceMemoryLimit: string;
  serviceCpuRequest: string;
  serviceMemoryRequest: string;
  runnerCpuLimitMaxMillis: number;
  runnerMemoryLimitMaxMiB: number;
  serviceCpuLimitMaxMillis: number;
  serviceMemoryLimitMaxMiB: number;
  serviceStorageDefaultMiB: number;
  perServiceColdStartMs: number;
  /** See SandboxK8sConfig.proxySocketHostPath. Empty = unset. */
  proxySocketHostPath: string;
  /** See SandboxK8sConfig.proxyEndpoint. Empty = unset. */
  proxyEndpoint: string;
  /** See SandboxK8sConfig.userFilesHostReadRoot. Empty = unset (pod-per-call). */
  userFilesHostReadRoot: string;
  /** See SandboxK8sConfig.orphanSweepIntervalMs. <= 0 disables the sweeper. */
  orphanSweepIntervalMs: number;
  /** See SandboxK8sConfig.orphanSweepTerminalAgeMs. */
  orphanSweepTerminalAgeMs: number;
}

export function resolveConfig(
  raw: SandboxK8sConfig = {},
): ResolvedSandboxK8sConfig {
  if (typeof raw.hostIpcUrl !== 'string' || raw.hostIpcUrl.length === 0) {
    throw new PluginError({
      code: 'invalid-config',
      plugin: '@ax/sandbox-k8s',
      message:
        'k8s preset requires hostIpcUrl — set host.ipcUrl in your Helm values, or pass it via env (AX_K8S_HOST_IPC_URL)',
    });
  }
  // I9 — the proxy transport is hostPath (Unix socket) XOR TCP (Service URL).
  // Both set is a wiring bug: pod-spec would key the mode off an ambiguous
  // signal. Fail loud at resolve time so the operator fixes the chart values
  // rather than booting a runner that can't reach the proxy.
  const hasHostPath =
    typeof raw.proxySocketHostPath === 'string' && raw.proxySocketHostPath.length > 0;
  const hasEndpoint =
    typeof raw.proxyEndpoint === 'string' && raw.proxyEndpoint.length > 0;
  if (hasHostPath && hasEndpoint) {
    throw new PluginError({
      code: 'invalid-config',
      plugin: '@ax/sandbox-k8s',
      message:
        'exactly one of proxySocketHostPath (hostPath/Unix socket) or proxyEndpoint (TCP Service) may be set — they are mutually exclusive proxy transports',
    });
  }
  // TASK-1240 — both feed the open-session bus timeout (and so the readiness
  // wait). NaN, a non-positive or an infinite value would make that clock
  // fire at once or never; over an hour is a typo, not a policy.
  for (const field of ['readinessTimeoutMs', 'perServiceColdStartMs'] as const) {
    const value = raw[field];
    if (value !== undefined && !(Number.isFinite(value) && value > 0 && value <= 3_600_000)) {
      throw new PluginError({
        code: 'invalid-config',
        plugin: '@ax/sandbox-k8s',
        message: `${field} must be a positive number of milliseconds, at most one hour (got ${value})`,
      });
    }
  }
  const resolved: ResolvedSandboxK8sConfig = {
    backend: raw.backend ?? 'pod',
    agentSandboxApiVersion: raw.agentSandboxApiVersion ?? 'v1beta1',
    hostIpcUrl: raw.hostIpcUrl,
    namespace: raw.namespace ?? 'ax-next',
    image: raw.image ?? 'ax-next/agent:latest',
    runtimeClassName: raw.runtimeClassName ?? 'gvisor',
    cpuLimit: raw.cpuLimit ?? '1',
    memoryLimit: raw.memoryLimit ?? '1Gi',
    cpuRequest: raw.cpuRequest ?? '100m',
    memoryRequest: raw.memoryRequest ?? '256Mi',
    activeDeadlineSeconds: raw.activeDeadlineSeconds ?? 21600,
    readinessPollMs: raw.readinessPollMs ?? 250,
    readinessTimeoutMs: raw.readinessTimeoutMs ?? 60_000,
    serviceCpuLimit: raw.serviceCpuLimit ?? '1',
    serviceMemoryLimit: raw.serviceMemoryLimit ?? '1Gi',
    serviceCpuRequest: raw.serviceCpuRequest ?? '100m',
    serviceMemoryRequest: raw.serviceMemoryRequest ?? '512Mi',
    runnerCpuLimitMaxMillis: raw.runnerCpuLimitMaxMillis ?? 8000,
    runnerMemoryLimitMaxMiB: raw.runnerMemoryLimitMaxMiB ?? 16_384,
    serviceCpuLimitMaxMillis: raw.serviceCpuLimitMaxMillis ?? 4000,
    serviceMemoryLimitMaxMiB: raw.serviceMemoryLimitMaxMiB ?? 4096,
    serviceStorageDefaultMiB: raw.serviceStorageDefaultMiB ?? 2048,
    perServiceColdStartMs: raw.perServiceColdStartMs ?? 120_000,
    proxySocketHostPath: raw.proxySocketHostPath ?? '',
    proxyEndpoint: raw.proxyEndpoint ?? '',
    userFilesHostReadRoot: raw.userFilesHostReadRoot ?? '',
    orphanSweepIntervalMs: raw.orphanSweepIntervalMs ?? 300_000,
    orphanSweepTerminalAgeMs: raw.orphanSweepTerminalAgeMs ?? 600_000,
  };
  if (!['pod', 'agent-sandbox'].includes(resolved.backend) ||
      !['v1alpha1', 'v1beta1'].includes(resolved.agentSandboxApiVersion)) {
    throw new PluginError({ code: 'invalid-config', plugin: '@ax/sandbox-k8s',
      message: 'sandbox backend must be pod or agent-sandbox; Agent Sandbox API version must be v1alpha1 or v1beta1' });
  }
  if (resolved.backend === 'agent-sandbox' &&
      (resolved.runtimeClassName !== 'gvisor' || resolved.proxySocketHostPath !== '' ||
       !Number.isSafeInteger(resolved.activeDeadlineSeconds) || resolved.activeDeadlineSeconds <= 0)) {
    throw new PluginError({ code: 'invalid-config', plugin: '@ax/sandbox-k8s',
      message: 'agent-sandbox requires gvisor, no proxy hostPath, and a positive activeDeadlineSeconds' });
  }
  if (raw.imagePullSecrets !== undefined) {
    resolved.imagePullSecrets = raw.imagePullSecrets;
  }
  if (raw.sharedPool) {
    const pool = raw.sharedPool;
    if (resolved.backend !== 'agent-sandbox' || resolved.agentSandboxApiVersion !== 'v1beta1' || !hasEndpoint ||
        !Number.isSafeInteger(pool.replicas) || pool.replicas < 1 || pool.replicas > 100 ||
        !/^[a-z][a-z0-9-]{0,29}$/.test(pool.prefix) || !pool.storageNamespace || !pool.tlsDirectory || !pool.serverName ||
        !pool.userFiles.server || !pool.userFiles.exportPath || Object.keys(pool.runnerBinaries).length === 0 ||
        Object.keys(pool.runnerBinaries).some(k => !['claude-sdk', 'aisdk'].includes(k))) {
      throw new PluginError({ code: 'invalid-config', plugin: '@ax/sandbox-k8s', message: 'shared pools require v1beta1 Agent Sandbox, TCP proxy, bounded replicas, known runners, storage and mutual TLS configuration' });
    }
    resolved.sharedPool = pool;
  }
  return resolved;
}

/**
 * TASK-151 — pod-readiness budget policy. Native service sidecars start
 * SEQUENTIALLY and each pays JVM cold-start + image pull, so the flat
 * `readinessTimeoutMs` (tuned for a service-less runner that's Ready in ~5s)
 * would time out a perfectly healthy multi-service pod. This scales the budget
 * by service count.
 *
 * Pure + side-effect-free so it's unit-testable and callable from
 * `open-session.ts` where the per-session service count is in scope (the
 * resolved config has the policy CONSTANTS; the COUNT is a request quantity).
 *
 * `serviceCount <= 0` (no services, or a defensively-passed negative) returns
 * the base budget unchanged — service-less sessions keep their 60s.
 */
export function computeReadinessBudgetMs(args: {
  baseTimeoutMs: number;
  serviceCount: number;
  perServiceColdStartMs: number;
}): number {
  if (args.serviceCount <= 0) return args.baseTimeoutMs;
  return args.baseTimeoutMs + args.serviceCount * args.perServiceColdStartMs;
}

/**
 * TASK-1240 — everything `sandbox:open-session` may spend beyond the readiness
 * wait itself: the failure path's pod delete (kill.ts retries a few times with
 * about 1.75 s of backoff in total), the log reads that name a failing
 * service, the read of each service image's settings (TASK-1275: the folders
 * it marks as volumes; one `sandbox:image-volumes` call per image, in
 * parallel, each at most 45 s), and the rest of the open. The
 * mount-preparation pod has its own deadline, which
 * `computeOpenSessionTimeoutMs` adds separately (it is `readinessTimeoutMs`).
 */
export const OPEN_SESSION_OVERHEAD_MS = 180_000;

/**
 * TASK-1240 — the bus timeout for ONE `sandbox:open-session` call. The handler
 * waits for the pod for `computeReadinessBudgetMs` (which grows with the
 * service count), and when that wait gives up it diagnoses the failing service
 * and deletes the pod before throwing. The bus clock must outlast all of that,
 * or the caller gets a bare `timeout` and the diagnosis is lost. So: the
 * budget this call will use, plus the mount-preparation pod's own deadline
 * (`readinessTimeoutMs`), plus `OPEN_SESSION_OVERHEAD_MS`. A service-less open
 * comes to 300 s with the defaults.
 *
 * Takes the raw (pre-validation) input, because the bus resolves the timeout
 * before the handler runs: a malformed input counts as service-less and never
 * throws (the handler's own schema parse refuses it). The count is clamped to
 * `MAX_OPEN_SESSION_SERVICES` so an oversized array cannot stretch the clock;
 * the handler refuses it anyway.
 */
export function computeOpenSessionTimeoutMs(
  config: Pick<ResolvedSandboxK8sConfig, 'readinessTimeoutMs' | 'perServiceColdStartMs'>,
  input: unknown,
): number {
  const services =
    typeof input === 'object' && input !== null
      ? (input as { services?: unknown }).services
      : undefined;
  const count = Array.isArray(services)
    ? Math.min(services.length, MAX_OPEN_SESSION_SERVICES)
    : 0;
  return (
    computeReadinessBudgetMs({
      baseTimeoutMs: config.readinessTimeoutMs,
      serviceCount: count,
      perServiceColdStartMs: config.perServiceColdStartMs,
    }) +
    config.readinessTimeoutMs +
    OPEN_SESSION_OVERHEAD_MS
  );
}
