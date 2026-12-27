// ---------------------------------------------------------------------------
// pod-spec — build the V1Pod manifest for a sandbox session.
//
// All defaults here are locked down. The runner is treated as untrusted
// model output (I5): no service-account token, gVisor as the container
// runtime, root filesystem read-only, all linux capabilities dropped,
// runs as a non-root UID. Anything a session legitimately writes lives
// on the size-capped disk emptyDir at /tmp (the session's scratch root),
// the tmpfs at /home/runner, or the durable per-agent /files NFS mount (the
// agent's home) that the `sandbox:resolve-mounts` resolver contributes.
//
// The runner is purely an IPC client. The URL it reaches (the host pod's
// IPC listener — @ax/ipc-http) is fixed at preset-config time and stamped
// onto AX_RUNNER_ENDPOINT here.
// ---------------------------------------------------------------------------

import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import {
  buildGitCredentialEnv,
  ImageVolumesOutputSchema,
  parseServiceForwards,
  POD_SCRATCH_ROOT,
  type RunnerSizeParsed,
  type ServiceDescriptorParsed,
} from '@ax/sandbox-protocol';
import type { MountSpec } from '@ax/sandbox-mount-protocol';
import type { ResolvedSandboxK8sConfig } from './config.js';

/**
 * Size limit on the runner's disk `/tmp` emptyDir (the scratch root). It holds
 * the session's uploads, SDK transcripts, npm/uv caches, venvs and clones, so
 * it is the one runner volume that can grow without bound. Past the limit the
 * kubelet evicts this pod, before a runaway agent fills the node's disk and
 * DiskPressure evicts its neighbours. 10 GiB leaves room for a large venv plus
 * a clone, and matches the per-person `/files` default (TASK-993).
 */
export const TMP_SIZE_LIMIT = '10Gi';

const K8S_LABEL_MAX_BYTES = 63;
const K8S_LABEL_HASH_SUFFIX_BYTES = 8;

function isAsciiAlphanumeric(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

/**
 * Coerce an arbitrary string into a valid k8s label VALUE that satisfies
 * `(([A-Za-z0-9][-A-Za-z0-9_.]*)?[A-Za-z0-9])?` and ≤ 63 bytes.
 *
 * Rules:
 * 1. Replace any char outside `[A-Za-z0-9._-]` with `-` (so e.g. `/`
 *    inside a routine path stops being a validation error).
 * 2. Trim leading/trailing non-alphanumerics — the regex pins the first
 *    AND last char to `[A-Za-z0-9]`.
 * 3. If the result still exceeds 63 bytes, truncate to 54 chars and
 *    append `-<sha256(original)[:8]>`. The suffix reduces collisions
 *    between distinct inputs sharing a prefix; labels are not identities.
 * 4. If sanitization leaves an empty string (caller passed all
 *    non-alphanumerics), fall back to the first 16 chars of sha256 — a
 *    valid, deterministic label.
 *
 * Used for `ax.io/session-id` which carries `input.sessionId`. The
 * underlying `AX_SESSION_ID` env keeps the ORIGINAL value — only the
 * k8s label surface is sanitized.
 */
function sanitizeLabel(value: string): string {
  // One forward scan finds the trimmed boundaries without regex backtracking
  // or allocating a slug proportional to untrusted input. Only ASCII survives,
  // so the output's character count also bounds its UTF-8 byte count.
  let first = -1;
  let last = -1;
  for (let index = 0; index < value.length; index++) {
    if (isAsciiAlphanumeric(value.charCodeAt(index))) {
      if (first === -1) first = index;
      last = index;
    }
  }
  if (first === -1) {
    return createHash('sha256').update(value).digest('hex').slice(0, 16);
  }
  // -1 reserves a byte for the `-` that joins head + hash.
  const headBudget = K8S_LABEL_MAX_BYTES - K8S_LABEL_HASH_SUFFIX_BYTES - 1;
  const truncated = last - first + 1 > K8S_LABEL_MAX_BYTES;
  const end = truncated ? first + headBudget : last + 1;
  const chars: string[] = [];
  for (let index = first; index < end; index++) {
    const code = value.charCodeAt(index);
    chars.push(isAsciiAlphanumeric(code) || code === 46 || code === 95 || code === 45 ? value[index]! : '-');
  }
  if (!truncated) return chars.join('');
  // At most 54 iterations; keep the truncated head's last character alphanumeric.
  while (!isAsciiAlphanumeric(chars[chars.length - 1]!.charCodeAt(0))) chars.pop();
  const hash = createHash('sha256').update(value).digest('hex').slice(0, K8S_LABEL_HASH_SUFFIX_BYTES);
  return `${chars.join('')}-${hash}`;
}

/**
 * Per-session credential-proxy blob (structurally — see
 * `chat-orchestrator/orchestrator.ts ProxyConfig` for the source). When
 * present, pod-spec injects the matching env vars and (if
 * `config.proxySocketHostPath` is set) mounts the proxy socket dir into
 * the runner at `/var/run/ax`.
 */
export interface PodProxyConfig {
  endpoint?: string;
  unixSocketPath?: string;
  caCertPem: string;
  envMap: Record<string, string>;
  /**
   * Per-session proxy token (TASK-52; the proxy's caller-authentication
   * credential since TASK-158). Stamped as AX_PROXY_TOKEN; the runner embeds it
   * as Proxy-Authorization Basic userinfo, and the credential-proxy gates every
   * request on the allowlist of the session this token belongs to. A bearer
   * secret for this session's egress reach — treat it like AX_AUTH_TOKEN.
   * Required (TASK-784): the runner refuses to boot without it (TASK-704).
   */
  proxyAuthToken: string;
}

export interface BuildPodSpecInput {
  sessionId: string;
  runnerBinary: string;
  authToken: string;
  /**
   * Cluster-internal URL the runner reaches the host's IPC listener at.
   * Threaded through from `ResolvedSandboxK8sConfig.hostIpcUrl`; stamped
   * onto the pod env as `AX_RUNNER_ENDPOINT`.
   */
  runnerEndpoint: string;
  requestId?: string;
  /**
   * Overrides for env vars the runner reads. The pod build always sets
   * AX_SESSION_ID, AX_AUTH_TOKEN, AX_EPHEMERAL_ROOT, AX_TRANSCRIPTS_ROOT,
   * AX_RUNNER_BINARY, AX_RUNNER_ENDPOINT and (when known) AX_REQUEST_ID;
   * callers can layer additional non-secret env on top (e.g. the opt-in
   * AX_COMMIT_TRACE debug flag).
   */
  extraEnv?: Record<string, string>;
  /**
   * Per-session proxy config from `proxy:open-session`. When set,
   * pod-spec stamps the proxy env (AX_PROXY_*, NODE_EXTRA_CA_CERTS,
   * SSL_CERT_FILE, plus the placeholder envMap) onto the runner. The
   * mount of the proxy socket directory is gated by
   * `config.proxySocketHostPath` — without that, env stamps still
   * happen but the socket isn't reachable and the runner crashes when
   * the bridge tries to dial it.
   */
  proxyConfig?: PodProxyConfig;
  /**
   * Phase 1 (skill-install): installed skills to pass to the runner via
   * AX_INSTALLED_SKILLS_JSON. The runner reads this env var in main()
   * BEFORE the SDK spawns, materializes each skill's FILE TREE under
   * $CLAUDE_CONFIG_DIR/skills/<id>/ (SKILL.md + extra files), then chmods the
   * tree read-only. Capped at 96 KiB total payload — it's a single env-var
   * string subject to the kernel's per-exec-string limit (MAX_ARG_STRLEN,
   * ~128 KiB); throws if exceeded. Large reference data belongs in the
   * agent's files, not the skill bundle.
   *
   * The env var is consumed BY THE RUNNER, not forwarded into the SDK
   * subprocess — it is NOT in ENV_ALLOWLIST.
   */
  installedSkills?: Array<{
    id: string;
    /**
     * JIT Phase 1a — the skill bundle as a FILE TREE (SKILL.md + extra files),
     * replacing the former single `skillMd` string. The runner materializes
     * each file under $CLAUDE_CONFIG_DIR/skills/<id>/ and re-validates every
     * path at its extract boundary (defense in depth).
     */
    files: Array<{ path: string; contents: string }>;
    /**
     * TASK-14 (CLI-1 part 2) — the skill's top-level allowedHosts + credential
     * slots, used to wire skill-declared credentials into `git`'s HTTP Basic
     * auth via host-scoped `url.<base>.insteadOf` rewrites (see
     * @ax/sandbox-protocol buildGitCredentialEnv). Optional + defaulted so
     * pre-TASK-14 callers (tests, ad-hoc) still build a valid spec.
     */
    allowedHosts?: string[];
    /**
     * TASK-86 — `slot` is the BARE env-var name; the optional `placeholder` is
     * the skill's OWN `ax-cred:<hex>` token, so per-skill git wiring uses the
     * skill's own credential even when another skill won the flat-env stamp for
     * the same bare slot name (see @ax/sandbox-protocol buildGitCredentialEnv).
     * The token is opaque (no real secret) and already rides the pod env via the
     * proxy envMap.
     */
    credentials?: Array<{ slot: string; kind: 'api-key'; placeholder?: string | undefined }>;
  }>;
  /**
   * TASK-151 — dev SERVICES the orchestrator folded from the agent's connector
   * capabilities. Each descriptor renders as a NATIVE k8s sidecar (an
   * `initContainers[]` entry with `restartPolicy: 'Always'`), NEVER a plain
   * `containers[]` entry — see `renderServiceSidecars` for why that distinction
   * is load-bearing (I1). The type is the wire-validated
   * `ServiceDescriptorParsed` from `@ax/sandbox-protocol`; the descriptor is
   * backend-agnostic (no k8s vocabulary, I1) and digest-pinned (I8) by the time
   * it reaches here.
   */
  services?: ServiceDescriptorParsed[];
  /**
   * TASK-1275 — the folders each service image marks as volumes (the keys of
   * its OCI config's `Volumes`, which a Dockerfile `VOLUME` sets), keyed by the
   * descriptor's `image` string exactly, as `sandbox:image-volumes` answered:
   * cleaned, unique, at most 16. containerd gives each such folder a writable
   * mount of its own, unsized and invisible to the kubelet, unless a mount
   * already sits at that exact cleaned path. So `renderServiceSidecars` covers
   * every one the service didn't declare. A service whose image has no entry
   * (or no map at all) is refused: fail closed, so a caller that forgets the
   * list gets a throw, never an uncovered sidecar.
   */
  serviceImageVolumes?: ReadonlyMap<string, readonly string[]>;
  /**
   * §3.5 — the agent's runner size, numbers only (millicores, MiB). Clamped to
   * the config maximums and rendered onto the runner container alone; unset
   * halves keep the config defaults.
   */
  runnerSize?: RunnerSizeParsed;
  /**
   * filestore-user-files (design §4/§6) — durable per-agent mounts resolved by
   * the optional `sandbox:resolve-mounts` hook (open-session.ts calls it when a
   * resolver plugin is loaded). The k8s provider realizes the `nfs` kind as an
   * inline `nfs:` pod volume + a `volumeMount{ mountPath, subPath, readOnly }`
   * on the runner container, and stamps the `role:'user-files'` mount's path as
   * AX_USERFILES_ROOT. An unknown/unrealizable kind is an EXPLICIT error
   * (design §10), never a silent skip. Absent / empty → the pod keeps its
   * existing emptyDir-only shape (graceful degradation).
   */
  mounts?: MountSpec[];
}

interface EnvVar {
  name: string;
  value: string;
}

/**
 * V1Pod-shaped object. We intentionally don't import the official k8s
 * types into the public surface — the structural shape is enough, and
 * keeping types loose here means the builder can run against multiple
 * @kubernetes/client-node versions without a type bump.
 */
export interface PodSpec {
  apiVersion: 'v1';
  kind: 'Pod';
  metadata: {
    name: string;
    namespace: string;
    labels: Record<string, string>;
  };
  spec: Record<string, unknown>;
}

/**
 * The locked-down container security context the runner, the sdk-scaffold init
 * container, AND every service sidecar all share (I5). A service image is
 * third-party and adjacent to the untrusted runner, so it gets the SAME locked
 * posture: non-root uid/gid 1000, no privilege escalation, read-only rootfs,
 * all linux capabilities dropped. A read-only rootfs is not the whole story:
 * containerd also gives every folder the image marks as a volume a writable
 * mount of its own (TASK-1275). So a service can write in two kinds of place,
 * both sized per-service `emptyDir`s: the paths it declared (`writablePaths`),
 * and the writable covers over image volume folders that sit inside a declared
 * path or hold another of its mounts. Every other image volume folder gets a
 * read-only cover (see `renderServiceSidecars`).
 */
const CONTAINER_SECURITY = {
  runAsNonRoot: true,
  runAsUser: 1000,
  runAsGroup: 1000,
  allowPrivilegeEscalation: false,
  readOnlyRootFilesystem: true,
  capabilities: { drop: ['ALL'] },
} as const;

interface ServiceSidecarRender {
  /** The `initContainers[]` entries — one native sidecar per service. */
  initContainers: Record<string, unknown>[];
  /**
   * The matching `emptyDir` volumes — one per declared writable path, then one
   * per image volume cover (TASK-1275).
   */
  volumes: Array<{ name: string; emptyDir: { sizeLimit: string } }>;
}

/** A sidecar mount. `readOnly` appears only on a read-only image volume cover. */
interface ServiceVolumeMount {
  name: string;
  mountPath: string;
  readOnly?: true;
}

/**
 * TASK-1275 — the size of a cover the admin's grant doesn't reach: a read-only
 * one (the service can't write it), or one that is writable only so the
 * runtime can create the mount points of the image folders inside it. Every
 * service `emptyDir` carries a limit.
 */
const SMALL_COVER_SIZE_LIMIT = '1Mi';

// k8s container + volume names are DNS-1123 LABELS — capped at 63 bytes (and
// must start/end alphanumeric). The longest suffix we append to a service's
// `svc-<name>` base is `-<i>` for a volume index; reserve room for a two-digit
// index (writablePaths is capped at 16 and image volume covers at 16, so
// i ≤ 31 → `-31`, but keep margin) plus the `svc-` prefix.
const K8S_NAME_MAX_BYTES = 63;
const SERVICE_NAME_HASH_SUFFIX_BYTES = 8;
// Reserve `-<i>` (up to `-99`) so the per-mount volume name stays ≤ 63.
const SERVICE_VOLUME_INDEX_RESERVE = 3;

/**
 * Build a deterministic, ≤63-byte k8s name BASE for a service sidecar.
 *
 * `ServiceDescriptorSchema`'s `ID_RE` permits a service name up to 64 chars,
 * but `svc-<name>` (and `svc-<name>-<i>` for each per-mount volume) must
 * fit the DNS-1123 63-byte label limit or the API server rejects the whole pod
 * with an opaque 422 → session roll-back. When `svc-<name>` plus the index
 * reserve would overflow, truncate and append a sha1 suffix so the base stays
 * unique (two distinct long names that share a prefix get different bases).
 * Short names (the common case — `postgres`, `kafka`, `mongo`) pass through
 * unchanged.
 */
function serviceNameBase(serviceName: string): string {
  const base = `svc-${serviceName}`;
  if (base.length + SERVICE_VOLUME_INDEX_RESERVE <= K8S_NAME_MAX_BYTES) return base;
  const hash = createHash('sha1')
    .update(serviceName)
    .digest('hex')
    .slice(0, SERVICE_NAME_HASH_SUFFIX_BYTES);
  // Budget: 63 − index-reserve − hash − 1 (the `-` joining head + hash).
  const headBudget =
    K8S_NAME_MAX_BYTES -
    SERVICE_VOLUME_INDEX_RESERVE -
    SERVICE_NAME_HASH_SUFFIX_BYTES -
    1;
  // Trim a trailing `-` so the head never ends non-alphanumeric before the join.
  const head = base.slice(0, headBudget).replace(/-+$/, '');
  return `${head}-${hash}`;
}

/** `command` → args when no `entrypoint`; else `entrypoint` → command, `command` → args. */
function renderServiceCommand(service: ServiceDescriptorParsed): Record<string, string[]> {
  if (service.entrypoint !== undefined) {
    return {
      command: service.entrypoint,
      ...(service.command !== undefined ? { args: service.command } : {}),
    };
  }
  return service.command !== undefined ? { args: service.command } : {};
}

/**
 * Sizes stay numeric (millicores, MiB) until here; the descriptor's request and
 * limit are clamped to the config maximums, and only this function writes the
 * `'<n>m'` / `'<n>Mi'` quantity strings. Unset → today's config defaults.
 */
function renderServiceResources(
  service: ServiceDescriptorParsed,
  config: ResolvedSandboxK8sConfig,
): { limits: Record<string, string>; requests: Record<string, string> } {
  const cpu = service.resources?.cpuMillis;
  const mem = service.resources?.memoryMiB;
  const clamp = (n: number, max: number): number => Math.min(n, max);
  return {
    limits: {
      cpu:
        cpu === undefined
          ? config.serviceCpuLimit
          : `${clamp(cpu.limit, config.serviceCpuLimitMaxMillis)}m`,
      memory:
        mem === undefined
          ? config.serviceMemoryLimit
          : `${clamp(mem.limit, config.serviceMemoryLimitMaxMiB)}Mi`,
    },
    requests: {
      cpu:
        cpu === undefined
          ? config.serviceCpuRequest
          : `${clamp(cpu.request, config.serviceCpuLimitMaxMillis)}m`,
      memory:
        mem === undefined
          ? config.serviceMemoryRequest
          : `${clamp(mem.request, config.serviceMemoryLimitMaxMiB)}Mi`,
    },
  };
}

/**
 * The runner container's resources. Same numeric-until-render rule as the
 * services: clamp request and limit to the config maximums (request ≤ limit
 * still holds, both only ever shrink toward the same ceiling), write the
 * quantity strings here, and fall back to the config defaults per half.
 */
function renderRunnerResources(
  size: RunnerSizeParsed | undefined,
  config: ResolvedSandboxK8sConfig,
): { limits: Record<string, string>; requests: Record<string, string> } {
  const cpu = size?.cpuMillis;
  const mem = size?.memoryMiB;
  return {
    limits: {
      cpu: cpu === undefined ? config.cpuLimit : `${Math.min(cpu.limit, config.runnerCpuLimitMaxMillis)}m`,
      memory: mem === undefined ? config.memoryLimit : `${Math.min(mem.limit, config.runnerMemoryLimitMaxMiB)}Mi`,
    },
    requests: {
      cpu: cpu === undefined ? config.cpuRequest : `${Math.min(cpu.request, config.runnerCpuLimitMaxMillis)}m`,
      memory: mem === undefined ? config.memoryRequest : `${Math.min(mem.request, config.runnerMemoryLimitMaxMiB)}Mi`,
    },
  };
}

/**
 * Slash cleanup: repeated slashes collapse, a trailing slash goes.
 * `writablePaths` already refuses `.` and `..` segments, so for a declared path
 * this equals Go's `filepath.Clean`, the comparison containerd makes.
 */
function cleanDeclaredPath(path: string): string {
  return '/' + path.split('/').filter((s) => s !== '').join('/');
}

/** True when `child` sits strictly below `parent` (both cleaned). */
function isInside(child: string, parent: string): boolean {
  return child.startsWith(`${parent}/`);
}

/**
 * TASK-1275 — the covers one service gets over the folders its image marks as
 * volumes. containerd gives each such folder a writable mount of its own (no
 * size limit, not counted by the kubelet), and skips one only when a mount
 * already sits at the exact cleaned path. So every folder the service didn't
 * declare (compared cleaned: a declared path keeps its own spelling and
 * mount) gets an `emptyDir` mounted at exactly that path, in the provider's
 * order. A cover is read-only unless it sits inside a declared path (the admin
 * already granted that folder) or another of the service's mounts sits inside
 * it (the runtime creates that mount point inside the cover, which a
 * read-only cover would refuse: postgres:18's `VOLUME /var/lib/postgresql`
 * holding a declared PGDATA). A writable cover is sized like a declared path
 * only when it sits inside or holds a declared path; one that holds only other
 * covers gets 1Mi. A write under a read-only cover fails with
 * EROFS naming the path, which TASK-160's diagnosis turns into "add <path> to
 * writablePaths".
 *
 * The list came from a registry. A cover at a path that isn't exactly cleaned
 * wouldn't stop containerd's own mount, so a list that breaks the
 * `sandbox:image-volumes` output contract is refused, never half-covered. The
 * message names the service (the admin's) and never a folder (the registry's).
 */
function imageVolumeCovers(
  service: ServiceDescriptorParsed,
  imagePaths: readonly string[],
): Array<{ path: string; writable: boolean; sized: boolean }> {
  if (!ImageVolumesOutputSchema.safeParse({ paths: imagePaths }).success) {
    throw new Error(
      `dev service '${service.name}' has an image volume list we can't cover; refusing to render it`,
    );
  }
  const declared = service.writablePaths.map(cleanDeclaredPath);
  const covers = imagePaths.filter((p) => !declared.includes(p));
  const mounts = [...declared, ...covers];
  return covers.map((path) => {
    // Sized like a declared path only when the admin's grant reaches it: it
    // sits inside a declared path, or holds one. A folder that only holds
    // other image folders needs to be writable for their mount points, not
    // to hold data, so the image can't earn storage by nesting VOLUMEs.
    const sized = declared.some((d) => isInside(path, d) || isInside(d, path));
    return { path, sized, writable: sized || mounts.some((m) => isInside(m, path)) };
  });
}

/**
 * TASK-151 — render each declared service descriptor as a NATIVE k8s sidecar.
 *
 * The load-bearing distinction (I1): a service is a long-running process (a DB,
 * a broker). Rendered as a plain `containers[]` entry under the pod's
 * `restartPolicy: Never`, the pod NEVER reaches `Succeeded`/`Failed` (those
 * phases require ALL containers to terminate), so `watchPodExit`
 * (lifecycle.ts:192) loops until the 6h `activeDeadlineSeconds` — a pod leak.
 * Native sidecars (`initContainers` with `restartPolicy: Always`) do NOT count
 * toward pod completion: the pod completes when the runner (`containers[0]`)
 * exits, and the kubelet tears the sidecars down. So services MUST render here,
 * NOT in `containers[]`.
 *
 * Each sidecar gets:
 *  - the same locked `CONTAINER_SECURITY` as the runner (I5) — third-party,
 *    untrusted-adjacent, so no looser posture;
 *  - ONLY the descriptor's own `env` (I5/I1) — no AX_* / proxy / git env leak
 *    onto a third-party image; the egress lock (I4) is enforced at the NetworkPolicy
 *    layer, not via env, and the descriptor never encodes a bind address;
 *  - `ports` → `containerPort`s;
 *  - an `emptyDir` mount per `writablePaths` entry, then a cover over each
 *    folder its image marks as a volume that it didn't declare (TASK-1275,
 *    `imageVolumeCovers`): read-only, or writable and sized like the declared
 *    paths when it sits inside a declared path or holds another mount. The
 *    declared paths and the writable covers are the only places the service
 *    can write; the rootfs stays read-only (I5), and without a cover
 *    containerd would give each image volume folder an unsized writable
 *    mount of its own;
 *  - an optional `startupProbe` from the descriptor's `healthcheck` (I6) — under
 *    native-sidecar semantics the kubelet starts the main container once the
 *    sidecars' startup probes pass.
 *  - `command` / `entrypoint` as the container's args / command
 *    (renderServiceCommand), and a `job` as a plain init container that runs
 *    to exit 0 instead of a sidecar;
 *  - resources from the descriptor's own `resources` (numbers: millicores,
 *    MiB) clamped to the config maximums, or the config defaults when unset
 *    (renderServiceResources: the only place quantity strings are written,
 *    keeping the descriptor backend-agnostic, I1); each writable path's
 *    `emptyDir`, and each writable cover's, is sized from `storageMiB` or the
 *    config default.
 */
function renderServiceSidecars(
  services: ServiceDescriptorParsed[],
  imageVolumes: ReadonlyMap<string, readonly string[]> | undefined,
  config: ResolvedSandboxK8sConfig,
): ServiceSidecarRender {
  const initContainers: Record<string, unknown>[] = [];
  const volumes: Array<{ name: string; emptyDir: { sizeLimit: string } }> = [];

  for (const service of services) {
    // The descriptor `name` is constrained to ID_RE (lowercase alnum + dashes)
    // at the wire. `serviceNameBase` bounds `svc-<name>` to the DNS-1123 63-byte
    // k8s name limit (ID_RE permits up to 64 chars, which would overflow); the
    // per-mount index keeps a service's multiple paths — and paths shared
    // across services — collision-free.
    const nameBase = serviceNameBase(service.name);
    const containerName = nameBase;
    const writableSize = `${service.storageMiB ?? config.serviceStorageDefaultMiB}Mi`;

    const volumeMounts: ServiceVolumeMount[] = [];
    service.writablePaths.forEach((mountPath, i) => {
      const volName = `${nameBase}-${i}`;
      volumeMounts.push({ name: volName, mountPath });
      volumes.push({ name: volName, emptyDir: { sizeLimit: writableSize } });
    });
    // TASK-1275 — covers continue the service's index, after its declared
    // paths. No list for this image means we can't know what to cover, so
    // refuse rather than render a sidecar containerd would leave writable.
    const imagePaths = imageVolumes?.get(service.image);
    if (imagePaths === undefined) {
      throw new Error(
        `dev service '${service.name}' has no image volume list; refusing to render it uncovered`,
      );
    }
    imageVolumeCovers(service, imagePaths).forEach((cover, j) => {
      const volName = `${nameBase}-${service.writablePaths.length + j}`;
      volumeMounts.push(
        cover.writable
          ? { name: volName, mountPath: cover.path }
          : { name: volName, mountPath: cover.path, readOnly: true },
      );
      volumes.push({
        name: volName,
        emptyDir: { sizeLimit: cover.sized ? writableSize : SMALL_COVER_SIZE_LIMIT },
      });
    });

    const sidecar: Record<string, unknown> = {
      name: containerName,
      image: service.image,
      // Native-sidecar marker: a `restartPolicy: Always` init container is
      // treated by the kubelet as a sidecar — it starts before the main
      // container, stays running alongside it, and does NOT gate pod
      // completion. This is the whole point (I1). A `job` is the opposite: a
      // plain init container, which the kubelet runs to exit 0 before it
      // starts the next entry.
      ...(service.job === true ? {} : { restartPolicy: 'Always' }),
      securityContext: CONTAINER_SECURITY,
      env: Object.entries(service.env).map(([name, value]) => ({ name, value })),
      ports: service.ports.map((containerPort) => ({ containerPort })),
      ...renderServiceCommand(service),
      resources: renderServiceResources(service, config),
      // TASK-160 — when this sidecar crashes on startup (commonly EROFS for a
      // dir not in writablePaths), `FallbackToLogsOnError` makes the kubelet
      // copy the (bounded) tail of the container's log into
      // `state.terminated.message`. The host then self-diagnoses the offending
      // path from that field WITHOUT needing the `pods/log` API capability (the
      // primary path in lifecycle.ts diagnoseServiceSidecars). The message is
      // capped by the kubelet's terminationMessage limit (~4 KiB).
      terminationMessagePolicy: 'FallbackToLogsOnError',
      volumeMounts,
    };

    if (service.healthcheck !== undefined && service.job !== true) {
      // A startupProbe (not a readinessProbe) — under native-sidecar semantics
      // the kubelet holds the main container until the sidecars' startup probes
      // pass. Generous failureThreshold × periodSeconds so the kubelet's own
      // per-probe budget also covers JVM cold-start + image pull (I6); the
      // pod-level readiness budget in config scales separately.
      const probeBudget = { periodSeconds: 5, failureThreshold: 60, timeoutSeconds: 3 };
      sidecar.startupProbe =
        service.healthcheck.kind === 'tcp'
          ? { tcpSocket: { port: service.healthcheck.port }, ...probeBudget }
          : { exec: { command: service.healthcheck.command }, ...probeBudget };
    }

    initContainers.push(sidecar);
  }

  return { initContainers, volumes };
}

interface RealizedMounts {
  /** Inline pod volumes (one per realized network mount). */
  volumes: Array<Record<string, unknown>>;
  /** Runner-container volumeMounts (mountPath + subPath + readOnly). */
  volumeMounts: Array<{
    name: string;
    mountPath: string;
    subPath: string;
    readOnly: boolean;
  }>;
  /** The realized in-pod path of the `role:'user-files'` mount, if any. */
  userFilesRoot?: string;
  /**
   * True when that `role:'user-files'` mount is read-only: the session opened
   * for an outsider's turn (TASK-1122). Stamped as AX_USERFILES_READONLY.
   */
  userFilesReadOnly?: boolean;
  memoryRoot?: string;
  /**
   * Root chown init containers — one per WRITABLE `role:'user-files'` mount —
   * that align the kubelet-created per-agent `subPath` dir to the runner
   * uid/gid so the non-root runner can write it. Empty when no writable
   * user-files mount was yielded. See `buildUserFilesChownInit`.
   */
  chownInits: Array<Record<string, unknown>>;
}

// The non-root uid/gid the runner (and every sandbox container) runs as — see
// CONTAINER_SECURITY. The durable user-files chown init aligns the per-agent
// NFS subPath dir to this owner so the runner can write its own `/files`.
const RUNNER_UID = 1000;
const RUNNER_GID = 1000;

/**
 * filestore-user-files (design §4 + §14) — root chown init container for ONE
 * writable durable user-files mount.
 *
 * Why it's needed: the kubelet auto-creates the per-agent NFS `subPath` subdir
 * the FIRST time the volume is mounted, owned by `root:root`. The runner is
 * non-root (uid 1000) and a pod `fsGroup` does NOT take on an NFS volume, so
 * without this the runner cannot write its own mount — this is the design's
 * §14 open risk ("confirm the kubelet creates the subPath with writable
 * ownership … else an init step is required") resolved: the init step.
 *
 * This init runs BEFORE the runner, mounts the SAME volume with the SAME
 * per-agent `subPath` — so it sees ONLY this agent's subtree (no cross-tenant
 * exposure) — and `chown`s the mount point to the runner uid/gid. It runs root
 * with CAP_CHOWN ONLY (every other capability dropped, rootfs read-only); the
 * managed-NFS export is `no_root_squash`, so the chown lands. `target` (the
 * mount path, host-controlled config) and `owner` are passed via env, NEVER
 * spliced into the shell word — same discipline as the user-files one-shot
 * pods (user-files-ops.ts).
 */
function buildUserFilesChownInit(
  volumeName: string,
  mountPath: string,
  subPath: string,
  image: string,
): Record<string, unknown> {
  return {
    name: `${volumeName}-chown`,
    image,
    command: ['/bin/sh', '-c'],
    args: ['set -eu; chown "$AX_CHOWN_OWNER" "$AX_CHOWN_TARGET"'],
    env: [
      { name: 'AX_CHOWN_OWNER', value: `${RUNNER_UID}:${RUNNER_GID}` },
      { name: 'AX_CHOWN_TARGET', value: mountPath },
    ],
    securityContext: {
      runAsNonRoot: false,
      runAsUser: 0,
      runAsGroup: 0,
      allowPrivilegeEscalation: false,
      readOnlyRootFilesystem: true,
      // chown(2) to a different owner needs CAP_CHOWN; the runner runs
      // non-root so it can't self-chown. Everything else dropped.
      capabilities: { drop: ['ALL'], add: ['CHOWN'] },
    },
    volumeMounts: [{ name: volumeName, mountPath, subPath, readOnly: false }],
  };
}

/**
 * filestore-user-files (design §4) — realize the durable per-agent mounts the
 * `sandbox:resolve-mounts` resolver yielded into k8s pod-spec fragments.
 *
 * The k8s provider supports the `nfs` kind: an inline `nfs:` pod volume
 * `{ nfs: { server, path: exportPath } }` plus a runner `volumeMount` that pins
 * the per-agent `subPath` subtree at `mountPath`. No PVC / StorageClass / CSI
 * driver — the kubelet auto-creates the `subPath` subdir on first use. Other
 * agents' subtrees are not mounted (cross-tenant isolation is the `subPath`
 * confinement, design §9). An unknown/unrealizable `kind` throws — never a
 * silent skip (design §10). The `never` exhaustiveness default forces a compile
 * error if a future MountSpec member is added without handling here.
 *
 * Volume names are derived `ax-mount-<i>` (DNS-1123-safe, ≤63 bytes) so they
 * never collide with the fixed volumes (`tmp`/`home`) or the `svc-*` service
 * volumes.
 */
function isPathOverlap(a: string, b: string): boolean {
  return a === '/' || b === '/' || a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function normalizeContainerPath(path: string): string {
  return posix.resolve('/', path);
}

function nfsSourcePath(exportPath: string, subPath: string): string {
  return posix.resolve('/', exportPath, subPath);
}

// A single safe path segment — the per-agent user-files subtree key. Mirrors
// `SAFE_SEGMENT_RE` in user-files-ops.ts and the resolvers' agentId gate. No
// `/`, `.`, `..`, whitespace or empty string, so a `role:'user-files'` mount is
// only ever one agent's own subtree: never the whole export, a parent, a nested
// path or a dot-named directory.
const USER_FILES_SUBPATH_RE = /^[A-Za-z0-9_-]+$/;

function validNfsSubPath(subPath: string): boolean {
  if (subPath.length === 0 || subPath.includes('\0')) return false;
  if (posix.isAbsolute(subPath)) return false;
  return !subPath.split('/').some((seg) => seg === '' || seg === '.' || seg === '..');
}

function realizeMounts(mounts: MountSpec[], image: string): RealizedMounts {
  const out: RealizedMounts = { volumes: [], volumeMounts: [], chownInits: [] };
  mounts.forEach((mount, i) => {
    switch (mount.kind) {
      case 'nfs': {
        const name = `ax-mount-${i}`;
        if (mount.role === 'user-files' && !USER_FILES_SUBPATH_RE.test(mount.subPath)) {
          throw new Error("a role:'user-files' mount subPath must be a single safe path segment");
        }
        out.volumes.push({
          name,
          nfs: { server: mount.server, path: mount.exportPath },
        });
        out.volumeMounts.push({
          name,
          mountPath: mount.mountPath,
          subPath: mount.subPath,
          readOnly: mount.readOnly,
        });
        if (mount.role === 'user-files') {
          out.userFilesRoot = mount.mountPath;
          out.userFilesReadOnly = mount.readOnly === true;
          // The kubelet creates the per-agent subPath dir root-owned; chown it
          // to the runner uid/gid in an init step so the non-root runner can
          // write it (§14 open risk). A read-only realization (an outsider's
          // session, TASK-1122) has nothing to write, so it needs no chown.
          // Only the volumeMount is read-only, never the `nfs:` volume source
          // above: an agent whose very first session is an outsider's has no
          // subPath dir yet, and the kubelet creates it through that source.
          if (!mount.readOnly) {
            out.chownInits.push(
              buildUserFilesChownInit(name, mount.mountPath, mount.subPath, image),
            );
          }
        }
        if (mount.role === 'memory') {
          if (mount.readOnly !== true) {
            throw new Error("a role:'memory' mount must be read-only");
          }
          if (mount.mountPath !== '/memory') {
            throw new Error("a role:'memory' mount must mount at /memory");
          }
          if (out.memoryRoot !== undefined) {
            throw new Error('only one role:\'memory\' mount may be realized');
          }
          if (!validNfsSubPath(mount.subPath)) {
            throw new Error("a role:'memory' mount subPath must be a clean relative path");
          }
          out.memoryRoot = mount.mountPath;
        }
        break;
      }
      case 'localDir': {
        throw new Error(
          `k8s sandbox cannot realize a 'localDir' mount (no host-FS share inside a pod). ` +
            `Load @ax/workspace-filestore for the k8s preset instead of @ax/workspace-localdir.`,
        );
      }
      default: {
        const _exhaustive: never = mount;
        throw new Error(
          `k8s sandbox cannot realize mount kind '${(_exhaustive as MountSpec).kind}'`,
        );
      }
    }
  });

  const memoryMounts = mounts.filter(
    (m): m is Extract<MountSpec, { kind: 'nfs' }> => m.kind === 'nfs' && m.role === 'memory',
  );
  const writableNfs = mounts.filter(
    (m): m is Extract<MountSpec, { kind: 'nfs' }> => m.kind === 'nfs' && !m.readOnly,
  );
  for (const memory of memoryMounts) {
    for (const other of mounts) {
      if (other === memory) continue;
      if (isPathOverlap(normalizeContainerPath(memory.mountPath), normalizeContainerPath(other.mountPath))) {
        throw new Error(
          `role:'memory' mount path ${memory.mountPath} overlaps another mount at ${other.mountPath}`,
        );
      }
    }
    const memorySource = nfsSourcePath(memory.exportPath, memory.subPath);
    for (const writable of writableNfs) {
      if (writable === memory) continue;
      if (memory.server !== writable.server) continue;
      if (isPathOverlap(memorySource, nfsSourcePath(writable.exportPath, writable.subPath))) {
        throw new Error(
          `role:'memory' mount aliases a writable NFS export (${writable.exportPath}/${writable.subPath})`,
        );
      }
    }
  }
  return out;
}

export function buildPodSpec(
  podName: string,
  input: BuildPodSpecInput,
  config: ResolvedSandboxK8sConfig,
): PodSpec {
  // Phase 1 (skill-install): encode installedSkills as JSON for the
  // AX_INSTALLED_SKILLS_JSON env var. The runner reads it before the SDK
  // spawns and materializes each skill's file tree under
  // $CLAUDE_CONFIG_DIR/skills/. Cap at 96 KiB. AX_INSTALLED_SKILLS_JSON is a
  // SINGLE env-var string, and the kernel bounds any single argv/env string fed
  // to execve at MAX_ARG_STRLEN (~128 KiB on Linux) — a larger value yields a
  // pod whose entrypoint can't exec (E2BIG), not a clean error. 96 KiB stays
  // safely under that with headroom for JSON overhead. (This is tighter than
  // the pre-bundle 256 KiB cap, which already exceeded the exec limit; bundles
  // legitimately need more files but each must stay small — large reference
  // data belongs in the agent's files, not an env var.) Throw before building the
  // spec so the caller sees a clear error rather than a silent runtime failure.
  let installedSkillsEnv: EnvVar | undefined;
  if (input.installedSkills !== undefined && input.installedSkills.length > 0) {
    const encoded = JSON.stringify(input.installedSkills);
    if (Buffer.byteLength(encoded, 'utf-8') > 96 * 1024) {
      throw new Error(
        'AX_INSTALLED_SKILLS_JSON payload over 96 KiB — too large for env var transport',
      );
    }
    installedSkillsEnv = { name: 'AX_INSTALLED_SKILLS_JSON', value: encoded };
  }
  // git ships in the runner image for the agent's own work: clones and local
  // repos under /files or the scratch /tmp. These env vars are its locked-down
  // rails — no system or user-global config, no interactive credential
  // prompt, and a fixed author/committer. With the global config pointed at
  // /dev/null git has no identity of its own, so the pinned one is also what
  // lets `git commit` work at all. See SECURITY.md for the threat-model walk.
  //
  // PATH is intentionally NOT pinned here: the sandbox image's ENTRYPOINT
  // composes PATH (Node + git on the locked-down image), and overriding it
  // from the pod-spec would force operators to know the image's bin layout.
  // The image is the trust root for binary lookup (I5).
  // I-P0-3 (skill-install Phase 0): HOME is a writable, per-session tmpfs
  // mount at /home/runner (volume `home`, emptyDir Memory), isolated to the
  // pod and discarded on exit. The previous /nonexistent value made the SDK
  // either ENOENT or worse, fall through to whatever HOME the image ships
  // with. (The runner gives the SDK subprocess the agent's /files as HOME;
  // this HOME stays the runner's own.) CLAUDE_CONFIG_DIR is where the SDK
  // reads its trusted configuration, the `'user'` setting source: installed
  // skills under skills/, settings, session state. It is also tmpfs, outside
  // the agent's home, and the runner refuses to start if the two overlap.
  const gitParanoidEnv: EnvVar[] = [
    { name: 'GIT_CONFIG_NOSYSTEM', value: '1' },
    { name: 'GIT_CONFIG_GLOBAL', value: '/dev/null' },
    { name: 'GIT_TERMINAL_PROMPT', value: '0' },
    { name: 'HOME', value: '/home/runner' },
    { name: 'CLAUDE_CONFIG_DIR', value: '/home/runner/.ax/session' },
    { name: 'GIT_AUTHOR_NAME', value: 'ax-runner' },
    { name: 'GIT_AUTHOR_EMAIL', value: 'ax-runner@example.com' },
    { name: 'GIT_COMMITTER_NAME', value: 'ax-runner' },
    { name: 'GIT_COMMITTER_EMAIL', value: 'ax-runner@example.com' },
    // Bypass git's "dubious ownership" guard for the agent's own repos.
    // The runner runs as UID 1000, but a mount point (an emptyDir root, a
    // share directory) may be owned by root, and modern git refuses to
    // operate on a repo whose dir owner != the running uid. We can't relax
    // the security context to fix ownership; safe.directory=* is the
    // documented escape hatch. Sandbox isolation already constrains what
    // git can reach inside the pod — it sees only the explicit volume mounts.
    { name: 'GIT_CONFIG_KEY_0', value: 'safe.directory' },
    { name: 'GIT_CONFIG_VALUE_0', value: '*' },
  ];

  // TASK-14 (CLI-1 part 2): wire skill-declared credentials into git's HTTP
  // Basic auth. For each credentialed allowedHost, stamp a host-scoped
  // `url.https://x-access-token:<placeholder>@<host>/.insteadOf` rewrite so
  // `git clone https://<host>/...` sends the proxy placeholder as a preemptive
  // Basic password (the proxy substitutes it). The entries append after the
  // safe.directory entry (index 0). The single GIT_CONFIG_COUNT is set once
  // below from the resulting total — `gitParanoidEnv` deliberately no longer
  // stamps its own count to avoid a duplicate env entry. Rides into the SDK
  // subprocess via proxy-startup.ts's GIT_ env-forwarding prefix, exactly like
  // GIT_SSL_CAINFO and the safe.directory config already do.
  const gitCredEnv: EnvVar[] = [];
  let gitConfigCount = 1; // index 0 is safe.directory
  if (input.proxyConfig !== undefined && input.installedSkills !== undefined) {
    const credEnvMap = buildGitCredentialEnv({
      installedSkills: input.installedSkills.map((s) => ({
        allowedHosts: s.allowedHosts ?? [],
        credentials: s.credentials ?? [],
      })),
      envMap: input.proxyConfig.envMap,
      baseCount: 1,
    });
    for (const [name, value] of Object.entries(credEnvMap)) {
      if (name === 'GIT_CONFIG_COUNT') {
        gitConfigCount = Number(value);
        continue;
      }
      gitCredEnv.push({ name, value });
    }
  }
  gitParanoidEnv.push({ name: 'GIT_CONFIG_COUNT', value: String(gitConfigCount) });

  // Per-session credential-proxy env (Phase 1a, k8s side). The runner-
  // side `setupProxy()` keys off AX_PROXY_UNIX_SOCKET (k8s) or
  // AX_PROXY_ENDPOINT (subprocess/TCP) — exactly one. NODE_EXTRA_CA_CERTS +
  // SSL_CERT_FILE point at the proxy's MITM root cert so the SDK trusts
  // it. The placeholder envMap (e.g. ANTHROPIC_API_KEY=ax-cred:<hex>)
  // merges last so per-session credentials win over anything else.
  //
  // Two CA-delivery postures (TASK-149):
  //
  //  - hostPath / Unix socket (kind, single-node): the CA cert is mounted
  //    at `/var/run/ax/proxy-ca/ca.crt` via the shared hostPath dir — the
  //    host's `@ax/credential-proxy` writes it there at boot when caDir is
  //    set inside the shared dir. Cert env vars point at that mounted path.
  //
  //  - TCP / Service (production gVisor — GKE Sandbox bans hostPath): there
  //    is NO shared dir, so the host can't write the cert into the runner
  //    pod. Instead the CA PEM rides as `AX_PROXY_CA_PEM` (a public key,
  //    safe inside the sandbox per I1) and the RUNNER writes it to a tmpfs
  //    path at boot (see @ax/agent-claude-sdk-runner proxy-ca-from-env).
  //    Cert env vars point at that tmpfs path.
  //
  // TCP mode is discriminated by the per-session `proxyConfig.endpoint` being
  // present (a `http://` direct/Service URL — the Unix-socket posture uses
  // `proxyConfig.unixSocketPath` instead) AND there being NO hostPath mount to
  // carry the CA. We deliberately key off `pc.endpoint` + the absence of a
  // hostPath rather than `config.proxyEndpoint`: the CA-delivery decision must
  // follow what the runner ACTUALLY gets (a TCP endpoint with no mounted cert),
  // not a second config knob a programmatic caller might forget to set in
  // lockstep — a mismatch there would stamp AX_PROXY_ENDPOINT while leaving the
  // CA vars pointing at the unmounted hostPath path (every TLS call would fail).
  const proxyEnv: EnvVar[] = [];
  if (input.proxyConfig !== undefined) {
    const pc = input.proxyConfig;
    // TCP-Service posture: no hostPath, the proxy is reached over a cluster
    // Service URL and the CA arrives by env. The runner writes the PEM here.
    const tcpMode =
      config.proxySocketHostPath.length === 0 && pc.endpoint !== undefined;
    // Where the runner finds the MITM CA. hostPath mode → the mounted shared
    // dir; TCP mode → a tmpfs path the runner writes from AX_PROXY_CA_PEM.
    // (HOME is /home/runner, a tmpfs emptyDir already mounted + writable.)
    const caCertPath = tcpMode
      ? '/home/runner/.ax/proxy-ca/ca.crt'
      : '/var/run/ax/proxy-ca/ca.crt';
    proxyEnv.push({ name: 'NODE_EXTRA_CA_CERTS', value: caCertPath });
    proxyEnv.push({ name: 'SSL_CERT_FILE', value: caCertPath });
    // TASK-12: NODE_EXTRA_CA_CERTS / SSL_CERT_FILE only steer Node's TLS
    // (the SDK's undici fetch). The `git` binary the Bash tool spawns is
    // libcurl/OpenSSL-backed and reads NEITHER — it verifies the proxy's
    // MITM cert against GIT_SSL_CAINFO. Without this, `git clone` over the
    // credential proxy dies with `SSL certificate problem: unable to get
    // local issuer certificate` (the CLI-1 walk-fail). Stamp the SAME CA
    // path the Node vars use; the runner forwards GIT_SSL_CAINFO into the
    // SDK subprocess via the GIT_ prefix allowlist (see proxy-startup.ts).
    proxyEnv.push({ name: 'GIT_SSL_CAINFO', value: caCertPath });
    // TASK-62: Deno-compiled CLIs the Bash tool spawns (e.g.
    // `npx @schpet/linear-cli`, which ships a Deno binary) use rustls with a
    // bundled Mozilla root store and read NEITHER NODE_EXTRA_CA_CERTS nor
    // SSL_CERT_FILE — Deno honors only DENO_CERT (a PEM path added to its trust
    // anchors, the analogue of NODE_EXTRA_CA_CERTS). Without this the CLI's
    // HTTPS call to its API through the MITM proxy dies with
    // `invalid peer certificate: UnknownIssuer` — the "TLS certificate issue"
    // surfaced by the linear-cli skill. Stamp the SAME CA path the Node/git
    // vars use; the runner forwards DENO_CERT into the SDK subprocess
    // explicitly (see proxy-startup.ts).
    proxyEnv.push({ name: 'DENO_CERT', value: caCertPath });
    // TASK-149: in TCP mode the runner has no mounted cert — deliver the PEM
    // as an env var it writes to `caCertPath` at boot. Omitted in hostPath
    // mode (the cert is already mounted; re-writing it is pointless and the
    // runner's writer no-ops when the file exists, so hostPath still wins).
    if (tcpMode) {
      proxyEnv.push({ name: 'AX_PROXY_CA_PEM', value: pc.caCertPem });
    }
    if (pc.endpoint !== undefined) {
      proxyEnv.push({ name: 'AX_PROXY_ENDPOINT', value: pc.endpoint });
      proxyEnv.push({ name: 'HTTPS_PROXY', value: pc.endpoint });
      proxyEnv.push({ name: 'HTTP_PROXY', value: pc.endpoint });
    }
    if (pc.unixSocketPath !== undefined) {
      // The host's socket lives at `pc.unixSocketPath` on the host
      // pod's filesystem (e.g. `/var/run/ax/proxy.sock`). The runner
      // pod sees the SAME path through the shared hostPath mount, so
      // we forward it verbatim — no path translation needed.
      proxyEnv.push({
        name: 'AX_PROXY_UNIX_SOCKET',
        value: pc.unixSocketPath,
      });
    }
    // TASK-52/158: per-session proxy token. The runner reads AX_PROXY_TOKEN
    // and embeds it as Proxy-Authorization Basic userinfo on the proxy URL;
    // the host listener AUTHENTICATES the caller with it and gates the
    // request on this session's own allowlist. Without it every request is
    // refused (407). Always stamped (TASK-784 — the token is required).
    proxyEnv.push({ name: 'AX_PROXY_TOKEN', value: pc.proxyAuthToken });
    // Proxy CONTROL env wins over credential slots (TASK-149, codex P2). The
    // placeholder envMap is appended last so per-session credentials win over
    // ordinary env — but a skill/connector could declare a credential slot
    // NAMED like one of our control vars (e.g. `AX_PROXY_CA_PEM`), whose
    // `ax-cred:<hex>` placeholder would then shadow the real value (the kubelet
    // takes the LAST entry for a duplicate env name). For AX_PROXY_CA_PEM that
    // means the runner writes an `ax-cred:` string as the CA file and every
    // proxied TLS call fails. Reserve the control names: drop any envMap key
    // that collides with a var we already stamped. (Mirrors the TASK-86
    // trusted-base-wins precedent — control env is trusted, slot env isn't.)
    const reservedProxyEnv = new Set(proxyEnv.map((e) => e.name));
    for (const [k, v] of Object.entries(pc.envMap)) {
      if (reservedProxyEnv.has(k)) continue;
      proxyEnv.push({ name: k, value: v });
    }
  }

  // The session's scratch root: the size-capped disk emptyDir mounted at /tmp
  // below. The runner requires AX_EPHEMERAL_ROOT (it refuses to start without
  // one) and keeps uploads, tool caches, venvs and artifacts under it.
  // POD_SCRATCH_ROOT is shared with the bootstrap allowlist and the warm
  // standby's venv template, so a pooled session gets the same path. Stamped
  // explicitly so the contract is observable in `kubectl describe pod`. No
  // workspace root is stamped: the host's own cwd (OpenSessionInput's
  // `workspaceRoot`) names nothing in this pod's filesystem namespace, and
  // the runner reads none.
  const RUNNER_SCRATCH_ROOT = POD_SCRATCH_ROOT;
  // SDK transcripts go on the disk scratch root, not the tmpfs HOME (which counts against pod memory).
  const RUNNER_TRANSCRIPTS_ROOT = `${POD_SCRATCH_ROOT}/transcripts`;
  const env: EnvVar[] = [
    { name: 'AX_SESSION_ID', value: input.sessionId },
    { name: 'AX_AUTH_TOKEN', value: input.authToken },
    { name: 'AX_EPHEMERAL_ROOT', value: RUNNER_SCRATCH_ROOT },
    { name: 'AX_TRANSCRIPTS_ROOT', value: RUNNER_TRANSCRIPTS_ROOT },
    { name: 'AX_RUNNER_BINARY', value: input.runnerBinary },
    { name: 'AX_RUNNER_ENDPOINT', value: input.runnerEndpoint },
    ...(input.requestId !== undefined
      ? [{ name: 'AX_REQUEST_ID', value: input.requestId }]
      : []),
    ...gitParanoidEnv,
    ...gitCredEnv,
    ...proxyEnv,
    // Phase 1: installed skills — only present when non-empty so the env
    // list has no `: undefined` entries and kubectl describe stays clean.
    ...(installedSkillsEnv !== undefined ? [installedSkillsEnv] : []),
    ...Object.entries(input.extraEnv ?? {}).map(([name, value]) => ({
      name,
      value,
    })),
  ];

  const containerSecurity = CONTAINER_SECURITY;

  // TASK-151 — native service sidecars. Rendered as `initContainers` with
  // `restartPolicy: 'Always'` (NEVER `containers[]`, I1 — see
  // `renderServiceSidecars`). When any service is present the pod also gains
  // `securityContext.fsGroup: 1000` so the per-service `emptyDir`s are
  // group-writable by the non-root sidecar (I5). `fsGroup` sets the GROUP
  // only: each mount's root stays owned by root, so a service can't
  // chmod/chown it. An image that insists on owning its data folder needs a
  // subfolder instead (Postgres's PGDATA, TASK-1241).
  const services = input.services ?? [];
  // Published ports (compose `"47017:27017"`): the runner forwards
  // 127.0.0.1:<published> -> 127.0.0.1:<target>. Set only when non-empty, so a
  // pod with none renders exactly as before. Pushed after extraEnv so nothing
  // can shadow it (the kubelet keeps the last entry for a name).
  const forwards = services.flatMap((s) => (s.publishedPorts ?? []).map((p) => ({ published: p.published, target: p.target })));
  if (forwards.length > 0) {
    const value = JSON.stringify(forwards);
    // Same parser the runner applies: never render an env it would reject
    // (a runner that refuses to boot is a worse failure than a clear host error).
    if (parseServiceForwards(value) === null) {
      throw new Error('published service ports are not forwardable (more than 64, or a target equal to a published port)');
    }
    env.push({ name: 'AX_SERVICE_FORWARDS', value });
  }
  // TASK-1275 — each service's image volume folders get covers (see
  // `imageVolumeCovers`).
  const sidecarRender = renderServiceSidecars(services, input.serviceImageVolumes, config);

  // filestore-user-files (design §4) — realize the durable per-agent mounts the
  // `sandbox:resolve-mounts` resolver contributed (inline nfs volume + subPath
  // volumeMount). Throws on an unrealizable kind. Empty/absent → no change.
  const realizedMounts = realizeMounts(input.mounts ?? [], config.image);
  // Stamp the user-files mount path as AX_USERFILES_ROOT: the runner makes it
  // the agent's home (HOME and cwd of the SDK subprocess) and refuses to start
  // without one. The mount alone is inert until the runner reads this.
  if (realizedMounts.userFilesRoot !== undefined) {
    env.push({ name: 'AX_USERFILES_ROOT', value: realizedMounts.userFilesRoot });
    // TASK-1122 — tell the runner its home is read-only (an outsider's session),
    // so it doesn't tell the agent to save there. Absent for a writable home.
    // It guards privacy too: the runner also reads it as "this turn is an
    // outsider's", and only then keeps the owner's skills in earlier turns from
    // the model. So it has to be here on every outsider's session.
    // Pushed after every placeholder, so a credential slot of the same name
    // can't override it (the kubelet keeps the last entry for a name).
    if (realizedMounts.userFilesReadOnly === true) {
      env.push({ name: 'AX_USERFILES_READONLY', value: '1' });
    }
  }
  if (realizedMounts.memoryRoot !== undefined) {
    env.push({ name: 'AX_MEMORY_ROOT', value: realizedMounts.memoryRoot });
  }

  const spec: Record<string, unknown> = {
    // Userspace kernel (gVisor) — adds a second isolation layer between
    // sandbox code and the host kernel. Operators can opt out by setting
    // runtimeClassName: '' in config, in which case we warn at boot
    // (see plugin.ts). Default is ON.
    ...(config.runtimeClassName.length > 0
      ? { runtimeClassName: config.runtimeClassName }
      : {}),
    // TASK-151 (I5): pod-level fsGroup so the per-service `emptyDir` mounts are
    // group-owned by gid 1000 and writable by the non-root sidecars (their rootfs
    // stays read-only). Set ONLY when services are present — a service-less
    // runner pod keeps its existing (fsGroup-free) shape so this change is a
    // strict superset and nothing about the no-services path moves.
    // Group only: the mount's root stays owned by root, so a service can't
    // chmod/chown it. An image that insists on owning its data folder needs a
    // subfolder (Postgres's PGDATA, TASK-1241).
    ...(services.length > 0 ? { securityContext: { fsGroup: 1000 } } : {}),
    // Services share the pod's network namespace; their names resolve to the
    // loopback so `kafka-e2e:9092` works unchanged. Only when services exist.
    ...(services.length > 0
      ? { hostAliases: [{ ip: '127.0.0.1', hostnames: services.map((s) => s.name) }] }
      : {}),
    restartPolicy: 'Never',
    // The runner doesn't talk to the k8s API. Mounting a service-account
    // token would let a compromised runner enumerate the namespace, query
    // secrets, etc. — exactly what we don't want.
    automountServiceAccountToken: false,
    hostNetwork: false,
    activeDeadlineSeconds: config.activeDeadlineSeconds,
    ...(config.imagePullSecrets !== undefined && config.imagePullSecrets.length > 0
      ? {
          imagePullSecrets: config.imagePullSecrets.map((name) => ({ name })),
        }
      : {}),
    containers: [
      {
        name: 'runner',
        image: config.image,
        // Surface the runner's last bytes of stderr in
        // `status.containerStatuses[0].state.terminated.message` when
        // the container exits non-zero. Without this, a fast-failing
        // runner leaves no diagnostic trace once the kubelet GCs the
        // pod (the cleanup-on-exit handler in open-session.ts deletes
        // the pod within seconds, racing `kubectl logs`). With it, the
        // host's `pod_exited` log line and any post-mortem `kubectl
        // describe pod` see the actual stderr message.
        terminationMessagePolicy: 'FallbackToLogsOnError',
        // `args` (not `command`) so the image's ENTRYPOINT (tini in
        // container/agent/Dockerfile) stays PID 1 and reaps any orphaned
        // grandchildren of the Claude SDK runner subprocess. K8s `command`
        // replaces ENTRYPOINT entirely; `args` only replaces CMD. The
        // image contract: ENTRYPOINT must be a process supervisor that
        // execs its argv (e.g. `tini --`) so `args` reaches node verbatim.
        args: ['node', input.runnerBinary],
        env,
        resources: renderRunnerResources(input.runnerSize, config),
        securityContext: containerSecurity,
        volumeMounts: [
          // The session's scratch root (AX_EPHEMERAL_ROOT): uploads, SDK
          // transcripts, caches, venvs, clones. A disk emptyDir with a size
          // limit (volumes below); gone with the pod.
          { name: 'tmp', mountPath: POD_SCRATCH_ROOT },
          // I-P0-3: per-session HOME on tmpfs. Mounted on both the main
          // container AND the sdk-scaffold init container (the init step
          // creates the .ax/session/skills/ directory before the SDK
          // walks for it). The volume is defined as `emptyDir: Memory`
          // below — tmpfs keeps it fast + ephemeral and never touches
          // the node's disk.
          { name: 'home', mountPath: '/home/runner' },
          // Shared credential-proxy directory (Phase 1a, k8s side).
          // Conditionally mounted only when the host advertised a
          // `proxySocketHostPath` — without that, the volume entry below
          // is also skipped and the runner can't reach the proxy.
          // RW mount: connect(2) to a Unix socket needs write access to
          // the socket file (the kernel updates connection-side state).
          // A `readOnly: true` mount silently blocks the runner-side
          // bridge from dialing the proxy, the bridge falls through,
          // and the SDK's fetch sends the placeholder credential
          // straight to api.anthropic.com — which then 401s with
          // "Invalid API key" because the substitution never ran.
          // The runner is already inside the sandbox; granting RW on
          // its own per-pod mount of the proxy dir doesn't widen the
          // blast radius.
          ...(config.proxySocketHostPath.length > 0
            ? [{ name: 'proxy-socket', mountPath: '/var/run/ax' }]
            : []),
          // filestore-user-files (design §4) — the durable per-agent mount(s).
          // Each pins its per-agent `subPath` subtree at the mount path: the
          // agent's home at `/files` (RW; read-only in an outsider's session,
          // TASK-1122) and the read-only `/memory` export,
          // a sibling, never nested (see realizeMounts). Empty when no
          // resolver contributed a mount.
          ...realizedMounts.volumeMounts,
        ],
      },
    ],
    // I-P0-3 (skill-install Phase 0): the sdk-scaffold init container
    // runs before the main runner container and prepares the $HOME
    // skill-discovery shape the Claude Agent SDK's `'user'` source walks
    // ($CLAUDE_CONFIG_DIR/skills). It mounts only /home/runner (the tmpfs
    // HOME) on purpose: the agent's /files and the scratch /tmp are the
    // agent's to write, not a setup step's.
    initContainers: [
      {
        name: 'sdk-scaffold',
        image: config.image,
        command: ['/bin/sh', '-c'],
        args: ['set -eu && mkdir -p /home/runner/.ax/session/skills'],
        // Invariant #5 (capabilities minimized): the init step only runs
        // a single mkdir, which does not read any GIT_* var or expand
        // $HOME (the snippet uses an absolute path). The 7
        // gitParanoidEnv vars stay on the MAIN container where git
        // actually runs. We still stamp HOME — it's not load-bearing
        // today, but (a) it documents the init's awareness of the new
        // tmpfs HOME location, and (b) if a future maintainer adds a
        // `$HOME/...` ref to the snippet, it expands to the right path
        // instead of an empty string + silent breakage.
        env: [{ name: 'HOME', value: '/home/runner' }],
        volumeMounts: [{ name: 'home', mountPath: '/home/runner' }],
        securityContext: containerSecurity,
        // GKE Agent Sandbox admission requires bounds on init containers too.
        resources: {
          requests: { cpu: config.cpuRequest, memory: config.memoryRequest },
          limits: { cpu: config.cpuLimit, memory: config.memoryLimit },
        },
      },
      // filestore-user-files (design §4 + §14) — align each WRITABLE durable
      // user-files mount's per-agent subPath dir to the runner uid/gid before
      // the runner starts (the kubelet creates it root-owned, and fsGroup does
      // not take on NFS). Placed AFTER sdk-scaffold so sdk-scaffold stays the
      // first init (the service-sidecar tests assert that). Empty when no
      // writable user-files mount was yielded — the no-mount path is unchanged.
      ...realizedMounts.chownInits,
      // TASK-151 — service sidecars go AFTER sdk-scaffold (ordering: scaffold →
      // service sidecars → runner). `restartPolicy: 'Always'` makes each a
      // native sidecar (I1).
      ...sidecarRender.initContainers,
    ],
    volumes: [
      // The scratch root, on the node's disk (no `medium`): tmpfs would count
      // against the pod's memory limit, and this holds the session's
      // transcripts and uploads. The kubelet evicts the pod past the size
      // limit rather than let one session fill the node (see TMP_SIZE_LIMIT).
      { name: 'tmp', emptyDir: { sizeLimit: TMP_SIZE_LIMIT } },
      // I-P0-3: tmpfs HOME for the runner. emptyDir w/ medium: Memory
      // means the kubelet allocates an in-RAM tmpfs (no disk hit, no
      // persistence past pod termination, no cross-pod visibility). It
      // holds CLAUDE_CONFIG_DIR (installed skills, SDK state) and the
      // proxy CA in TCP mode.
      { name: 'home', emptyDir: { medium: 'Memory' } },
      // TASK-151 — one emptyDir per service writablePaths entry (I5), then one
      // per image volume cover (TASK-1275). Named `svc-<service>-<i>` to match
      // the sidecar's volumeMounts.
      ...sidecarRender.volumes,
      // filestore-user-files (design §4) — inline `nfs:` volume(s) for the
      // durable per-agent mount(s). Named `ax-mount-<i>` to match the runner
      // volumeMounts above. Empty when no resolver contributed a mount.
      ...realizedMounts.volumes,
      // hostPath bridge between host pod's credential-proxy and the
      // runner pod. The host writes its Unix socket and CA cert PEM
      // into a directory backed by this same node-filesystem path; the
      // runner reads them through the mount. Only valid for kind /
      // single-node deployments — production should switch the proxy
      // to TCP listen mode + Service. See SECURITY.md.
      ...(config.proxySocketHostPath.length > 0
        ? [
            {
              name: 'proxy-socket',
              hostPath: {
                path: config.proxySocketHostPath,
                type: 'DirectoryOrCreate',
              },
            },
          ]
        : []),
    ],
  };

  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: {
      name: podName,
      namespace: config.namespace,
      labels: {
        'app.kubernetes.io/component': 'ax-next-runner',
        // `ax.io/plane: execution` is the selector both NetworkPolicies
        // key off — runner egress restrict + host ingress allow. Without
        // it, runner pods bypass the egress allowlist AND can't reach
        // the host under enforced policy. See
        // deploy/charts/ax-next/templates/networkpolicies/.
        'ax.io/plane': 'execution',
        // sessionId surfaces as a label so a future operator can run
        // `kubectl get pod -l ax.io/session-id=...` to find a pod by
        // session. Labels are constrained to `[A-Za-z0-9._-]`, must start
        // and end with `[A-Za-z0-9]`, and cap at 63 bytes. Callers may
        // supply paths or long session IDs. `sanitizeLabel`
        // slugifies + truncates with a SHA-256 suffix so the label remains a
        // deterministic debugging aid. It is not a session identity.
        // The original sessionId still rides in the `AX_SESSION_ID` env.
        'ax.io/session-id': sanitizeLabel(input.sessionId),
      },
    },
    spec,
  };
}
