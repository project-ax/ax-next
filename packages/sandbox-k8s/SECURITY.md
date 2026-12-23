# Security — `@ax/sandbox-k8s`

This package is the single biggest blast-radius surface in v2. It registers `sandbox:open-session` on the host-side bus and, on each call, asks the Kubernetes API to create a pod that will run untrusted runner code (and, transitively, untrusted model output and untrusted tool calls). Everything else in this codebase isolates ONE process from the rest of ONE host. This plugin isolates one tenant's untrusted code from your entire cluster. The defaults reflect that — gVisor on, no service-account token, all Linux capabilities dropped, read-only root, non-root UID, hard deadline. This note captures the `security-checklist` walk for the Week 7-9 landing.

## Security review (sandbox-k8s)

- **Sandbox:** Pods get gVisor (`runtimeClassName: 'gvisor'`) by default, run as UID 1000 with `runAsNonRoot: true`, `allowPrivilegeEscalation: false`, all Linux capabilities dropped, root filesystem read-only (writes only to the disk `emptyDir` at `/tmp` — the session scratch root, capped at 10 GiB — the tmpfs `/home/runner` (`Memory`, per I-P0-3), and the agent's durable `/files` share; `/memory` is read-only), `automountServiceAccountToken: false` so a compromised runner has zero k8s API reach, and `activeDeadlineSeconds: 3600` so the kubelet kills the pod even if the host crashes. Pod-spec inputs are Zod-validated absolute paths; we never read `process.env[userInput]` and never interpolate caller strings into shell or argv.
- **Injection:** LLM and tool output never reach `buildPodSpec` — pod env is built from validated config plus two caller-supplied fields (`sessionId`, `runnerBinary`), both schema-checked before they hit any k8s API. The caller's `workspaceRoot` (the host's own cwd) goes to the session store only and never reaches the pod. This plugin produces an opaque `runnerEndpoint`; it does not parse model output, does not interpret tool results, and does not interpolate them into k8s API calls.
- **Supply chain:** One new runtime dep, pinned exact: `@kubernetes/client-node@1.4.0` (Apache-2.0, official kubernetes-client/javascript repo, ~8 years of releases). The package's own `prepare` script runs only at maintainer publish time; consumer install (npm/pnpm) does NOT execute it. Unpacked size is ~46 MB — the official client is large because it bundles generated types for the entire Kubernetes API, and that's a trade-off we accept over hand-rolling against the REST API.

## Sandbox escape / capability leakage

This is the heart of the review. There are four distinct escape axes — pod → node, pod → other pods, pod → control plane, and host plugin → host filesystem. We address them in that order.

### Pod-to-node (kernel escape)

The container is not the security boundary; the kernel is. A bug in the host kernel or in a Linux capability we forgot to drop is how you go from "owning a container" to "owning the node." Defenses, in layers:

- **gVisor by default.** `pod-spec.ts:112` sets `runtimeClassName: config.runtimeClassName` (default `'gvisor'`). gVisor is a userspace kernel — sandbox syscalls hit Sentry, not the host kernel directly. Most kernel CVEs that work against `runc` simply aren't reachable. **Opt-out exists.** Setting `runtimeClassName: ''` (empty string) drops the field, and the pod runs on the host kernel. We warn loudly at plugin init when this happens (`plugin.ts:45-54` writes a multi-line WARN to stderr at boot). Operators who flip this off had better know exactly why — single-tenant trusted-model deploys are the only place this is reasonable.
- **Non-root UID.** `securityContext.runAsNonRoot: true`, `runAsUser: 1000`, `runAsGroup: 1000` (`pod-spec.ts:99-101`). UID 0 inside the container is never granted; even a complete in-container compromise lands as an unprivileged user.
- **No privilege escalation.** `allowPrivilegeEscalation: false` (`pod-spec.ts:102`). `setuid` binaries can't escalate. Combined with `runAsNonRoot`, there's no path from "I executed code in the container" to "I'm root in the container."
- **All Linux capabilities dropped.** `capabilities: { drop: ['ALL'] }` (`pod-spec.ts:104`). No `CAP_NET_RAW`, no `CAP_SYS_ADMIN`, none of it. The default capability set varies by container runtime; we don't trust the default — we drop everything.
- **Read-only root filesystem.** `readOnlyRootFilesystem: true` (`pod-spec.ts:103`). The container image's filesystem is mounted read-only. Writes go to two `emptyDir`-backed mounts — `/tmp` (on disk: the session scratch root, `AX_EPHEMERAL_ROOT`, holding uploads, SDK transcripts, tool caches, venvs and clones) and `/home/runner` (tmpfs `Memory`, per I-P0-3 — the runner's HOME and `CLAUDE_CONFIG_DIR`, without touching node disk) — plus the agent's own durable `/files` share. An attacker can't drop a binary into `/usr/local/bin` and persist. Everything writable except `/files` is per-pod and disappears when the pod terminates; `/files` is durable by design, and nothing in it loads as SDK configuration (`settingSources: ['user']`, with `CLAUDE_CONFIG_DIR` outside it).
- **Resource limits.** CPU and memory are bounded (`pod-spec.ts:134-143`, defaults `cpuLimit: '1'`, `memoryLimit: '1Gi'`, `cpuRequest: '100m'`, `memoryRequest: '256Mi'` per `config.ts:73-76`). Requests prevent the scheduler from oversubscribing the node; limits prevent a runaway runner from taking down its neighbors. The disk `/tmp` emptyDir has `sizeLimit: 10Gi` (`TMP_SIZE_LIMIT`, TASK-995): past it the kubelet evicts the pod, before one runaway runner fills the node's disk. We do NOT set container `ephemeral-storage` requests/limits. Every dev-service `emptyDir` is sized (see "Dev-service sidecars"); flagged in "Known limits."
- **Hard deadline.** `activeDeadlineSeconds: 3600` (default, `config.ts:77`). The kubelet kills the pod after one hour even if our host crashes and loses its in-memory cleanup timers. This is the safety net for "host crashes mid-session, pod runs forever" — the kubelet has independent clocks.

If gVisor is enabled and an attacker breaks all the above, they're sitting in a userspace-kernel container with no capabilities, no setuid path, no writable rootfs, no SA token, no host network — and a kubelet that will kill the pod in at most an hour. That's the bar.

### Pod-to-pod (lateral movement)

A compromised runner pod CAN reach other pods over the cluster network unless the cluster denies it. We address this at the cluster level, not at the pod level — the Helm chart (Task 19) ships NetworkPolicies that allow runner pods to reach only the host pod (and DNS) and deny everything else. The pod spec itself sets `hostNetwork: false` (`pod-spec.ts:120`) so the pod doesn't share the host's network namespace, but the cross-pod fence is a NetworkPolicy concern. **This is a hard dependency on the deploy manifests.** Running this plugin without the matching NetworkPolicy is a security regression — the warning belongs in the deploy doc (Task 19b's SECURITY.md) and on the chart's README.

### Pod-to-control-plane (k8s API)

`automountServiceAccountToken: false` (`pod-spec.ts:119`). Runner pods get NO service account token mounted. There is no `/var/run/secrets/kubernetes.io/serviceaccount/token` for them to read, no in-cluster config they can use, no path to call the k8s API at all. A complete in-pod compromise CAN'T enumerate other pods, CAN'T list secrets, CAN'T create resources, CAN'T do `kubectl exec` into anything. The pod's network reach is to the host pod (and whatever NetworkPolicies allow), not to the apiserver.

The HOST pod is a different story — it MUST be able to create/read/delete pods to do its job. That capability lives in a separate ServiceAccount with a tightly-scoped Role:

- `pods: create, delete, get, list, watch` in ONE namespace.
- No cluster-scoped verbs.
- No `pods/exec`, no `pods/attach`, no `pods/portforward`.
- No `secrets`, no `configmaps`, no `nodes`, no `events`, no `deployments` or other workload kinds.

The exact RoleBinding lives in the Helm chart, not in this plugin. `k8s-api.ts:71-86` is the line where the host process gets its k8s client (in-cluster service-account token first, kubeconfig as fallback) — whatever cluster-side RBAC is bound to that identity is the cap. Misconfigured RBAC (e.g., binding `cluster-admin` to the host SA "for now") nullifies the entire isolation story.

### Pod safety net

If the host crashes, hangs, or otherwise fails to call `killPod`, the pod doesn't run forever. Two backstops:

- `activeDeadlineSeconds` (above) — kubelet-enforced.
- `restartPolicy: 'Never'` (`pod-spec.ts:115`) — once the runner exits, the pod doesn't get restarted. A crash-looping runner doesn't quietly retry forever.

`watchPodExit` (`lifecycle.ts:162-221`) ALSO runs host-side and, on observing terminal phase, calls `session:terminate` and then `killPod` (`open-session.ts:249-272`). Both `kill` paths are idempotent — `killPod` swallows 404 (`kill.ts:62-65`) so the host-side cleanup can race the kubelet GC and either path wins.

### Image pull

`imagePullSecrets` flows through from config (`pod-spec.ts:122-126`). We don't grant implicit access to any registry secret — operators specify which secret names to mount, and those secrets are read by the kubelet, not by this plugin. We never see the credential bytes; we just name them.

### Filesystem reach (host plugin side)

The host plugin reads three things from its own filesystem, and writes nothing.

- **The k8s client's credentials.** `kc.loadFromCluster()` (`k8s-api.ts:119`) points the client at the pod's service-account token and CA certificate in `/var/run/secrets/kubernetes.io/serviceaccount/`, and reads the namespace file there. The client library reads the token and the CA itself when it makes a request, so those reads are not in our code. The kubeconfig fallback below it, `kc.loadFromDefault()` (`k8s-api.ts:125`), never runs with `@kubernetes/client-node` 1.4.0, because `loadFromCluster()` doesn't throw outside a cluster.
- **The user-files export, read-only, when `userFilesHostReadRoot` is set.** The host reads an agent's files through `@ax/user-files-read` (imported in `user-files-ops.ts`), which walks each path component without following symlinks and has no write entry point. Downloads read the same files one byte range at a time (`sandbox:read-user-file-range`, TASK-1014), through the same import and the same walk: each range resolves the agent's folder, walks to the file afresh and holds nothing once it returns. For the storage limit, the host also walks an agent's folder for sizes (`sandbox:user-files-usage`, through the same import): it opens each folder through the descriptor it already holds for the parent, sizes entries with `lstat`, and opens nothing else. Unset, the host reads nothing from the export and a one-shot pod does the browsing (previews and listings) instead (see "Known limits"). Two things have no pod fallback and stop working: downloads are refused (`user-files-download-unavailable`), and agents' files go unmeasured. A pod per 1 MiB range would be absurd, a pod per turn end too expensive for a meter, and neither handler is given the k8s API, so neither can create one.
- **The storage-helper mTLS files, with the shared pool.** `storage-client.ts` calls `readFileSync` on the `ca.crt`, `tls.crt` and `tls.key` in the mounted secret.

To check this, `grep -nE "node:fs|'fs|child_process|from '@ax/user-files-read'|loadFrom[A-Za-z]+[(]" packages/sandbox-k8s/src/*.ts` prints four lines: the two `loadFrom…` calls in `k8s-api.ts` (the first item), the library import in `user-files-ops.ts` (the second), and the only `fs` import, in `storage-client.ts`, which brings in `readFileSync` and nothing else (the third). So this plugin's own code has no `writeFile`, no `mkdir` and no `unlink`, and no child process to reach the disk another way. Everything else goes through the k8s API.

The glob stops at the top of `src/` on purpose. `src/storage-node/` is the storage-helper pod's own program, and it does write, on its node. The host imports only constants, types and pure helpers from it, and `grep -n "storage-node/" packages/sandbox-k8s/src/*.ts` lists every one of those imports. One of them loads more than it uses: `storage-client.ts` takes the constant `STORAGE_REQUEST_MAX_BYTES` from `storage-node/engine.js`, so loading the host plugin also loads that module and the ones it imports, including `node:fs`'s `writeFileSync` and `fchownSync` and `node:child_process`'s `execFileSync`. They are loaded, never called: nothing on the host side calls into `engine.js`, and loading those modules only defines functions and constants.

The legacy v1 provider had filesystem reach for socket paths (`/tmp/<session>.sock`); v2's HTTP-over-TCP shape eliminates that surface.

### Git binary

The sandbox image ships `git` for the agent's own work: cloning a repository into `/files` or the scratch `/tmp`, or committing in a repo of its own. The model drives it through its shell tool, so it's a spawn capability, and we'd be lying to ourselves if we didn't write it down. (The runner itself no longer runs git: the git-backed workspace tier, and the host-side checks on what it shipped, went away in TASK-995.)

The runner's git env is locked down at the pod-spec level (`pod-spec.ts`'s `gitParanoidEnv`):

- `GIT_CONFIG_NOSYSTEM=1` and `GIT_CONFIG_GLOBAL=/dev/null` keep `git init` / `git clone` from reading the user-global or system-global git config. A compromised image with a malicious `/etc/gitconfig` (e.g., setting `core.editor` to a payload) can't reach those paths from within the runner's environment. These two are the canonical defense against git reading `$HOME`-keyed config — they neutralize the lookup at the source.
- `HOME` is a per-pod tmpfs `emptyDir` (volume `home`, `medium: Memory`, mounted at `/home/runner`), not a host-shared path. It holds `CLAUDE_CONFIG_DIR` (the Claude Agent SDK's `'user'` setting source: installed skills, settings, session state) — see invariant I-P0-3 in `docs/plans/2026-05-17-skill-install-phase-0-impl.md` for the design rationale. The per-pod tmpfs lifecycle means a compromised runner can't persist anything HOME-keyed across sessions (the volume is destroyed when the pod terminates and never touches node disk). The writable `$HOME` is acceptable specifically because `GIT_CONFIG_NOSYSTEM` + `GIT_CONFIG_GLOBAL=/dev/null` already neutralize git's `$HOME` lookups, and the rest of the root filesystem stays read-only — the only per-pod writable surfaces are the two `emptyDir` mounts (`/tmp`, `/home/runner`). (The runner gives the SDK subprocess `/files` as its HOME; this HOME stays the runner's own.)
- `GIT_TERMINAL_PROMPT=0` refuses interactive credential prompts. A `git clone` against a missing remote fails fast instead of hanging waiting for stdin (which the runner has no humans on).
- `GIT_AUTHOR_*` / `GIT_COMMITTER_*` pin to `ax-runner <ax-runner@example.com>`. With the global config at `/dev/null` git has no identity of its own, so this is what lets `git commit` work in the agent's repos at all. It's a fixed label, not a provenance claim: nothing on the host verifies it any more.
- `safe.directory=*` (`GIT_CONFIG_KEY_0`/`GIT_CONFIG_VALUE_0`) skips git's "dubious ownership" refusal for a repo whose directory isn't owned by uid 1000 (an `emptyDir` root or a share directory can be root-owned). git can only see the pod's own mounts anyway.

What the env vars do NOT block: the agent CAN init a repo, commit, and clone. That's the point. A remote is reachable only through the credential proxy, which checks this session's allowlist; the cluster NetworkPolicy lets the runner reach only the host's IPC port, the proxy and DNS. Layered defense; if the NetworkPolicy is wrong, the env doesn't save us.

`PATH` is intentionally NOT set in `gitParanoidEnv`. The container image's ENTRYPOINT controls binary lookup; if a future image trim removes `git` or replaces it with a different version, the runner's bootstrap fails loudly at `git --version` rather than silently picking up a different binary from a path we forced. Image is the trust root for binary lookup.

### Caller-controlled inputs to the pod spec

Two fields cross from caller into pod env (a third, `workspaceRoot`, stops at the session store):

- `input.sessionId` — schema: `z.string().min(1)` (`open-session.ts:38`). Used as the value of `AX_SESSION_ID` and (after sanitization) as the `ax.io/session-id` label on the pod. The env var carries the ORIGINAL sessionId verbatim — runner code keys off that. The label is run through `sanitizeLabel` in `pod-spec.ts`: one linear ASCII scan finds the first and last alphanumeric, and at most 63 characters are copied, replacing non-`[A-Za-z0-9._-]` characters with `-`. Values over 63 bytes use a head of at most 54 characters plus `-<sha256(original)[:8]>`; trailing punctuation on that head is trimmed with a bounded scan. All-invalid inputs use `sha256(original)[:16]`. These deterministic hash prefixes reduce collisions but do not guarantee uniqueness. Short sanitized values can also collide. The label is for operator debugging via `kubectl get pod -l ax.io/session-id=<sanitized>` only; no programmatic selector keys off it. Session identity and authorization continue to use the original session ID.
- `input.workspaceRoot` — schema: `z.string().regex(/^\\//)` (`open-session.ts:39`). Must be an absolute path. It is the host's own working directory, so it names nothing inside the pod: it goes into `session:create` and is never stamped on the pod (no workspace root is, and the shared-pool bootstrap allowlist refuses one). It never crosses into a host-side filesystem call either.
- `input.runnerBinary` — schema: `z.string().regex(/^\\//)` (`open-session.ts:40`). Must be an absolute path. Used as `AX_RUNNER_BINARY` AND as the second argument to `command: ['node', input.runnerBinary]` (`pod-spec.ts:131`). The container's read-only rootfs only contains the bundled runner binaries; even if `runnerBinary` were attacker-controlled (which it isn't — it's host-side config), there's nothing else executable to point it at. `node` will fail with `Error: Cannot find module '<path>'` and the pod will exit `Failed`.

Pod env is built from VALIDATED values plus a fixed set (`AX_SESSION_ID`, `AX_AUTH_TOKEN`, `AX_EPHEMERAL_ROOT` and `AX_TRANSCRIPTS_ROOT` pinned to the scratch `/tmp`, `AX_RUNNER_BINARY`, `AX_RUNNER_ENDPOINT`, optional `AX_REQUEST_ID`, the git, proxy, skills and mount env below, plus a caller-supplied `extraEnv` map — see `BuildPodSpecInput` in `pod-spec.ts`). There is no `process.env[userInput]` lookup anywhere in this plugin: `grep -n process.env packages/sandbox-k8s/src/*.ts` shows only `open-session.ts` reading the one fixed name `AX_COMMIT_TRACE`, a debug flag it forwards verbatim.

`extraEnv` is for non-secret env layered on top (today only that `AX_COMMIT_TRACE` flag). It does NOT validate values — a host-side caller passing `extraEnv` is trusted to pass non-secret strings. We chose not to validate here because the host plugin assembling the call IS the trust boundary; if a caller wanted to put `KUBECONFIG=...` in `extraEnv`, that's their bug, and the runner pod has no way to reach the host's kubeconfig regardless.

## Dev-service sidecars: declare every writable path

An approved connector can declare a "dev service" — a database, a broker, a cache — that runs alongside the runner so a checked-out repo can reach it at `localhost`. On Kubernetes each one renders as a **native sidecar** (an init container carrying `restartPolicy: Always`), and here's the part that surprises people: **the sidecar inherits the runner pod's locked posture.** Same `readOnlyRootFilesystem: true`, same non-root UID, same `fsGroup: 1000`, same all-caps-dropped. That's by design — a service image is just more untrusted code we're running next to the runner, and we're not going to hand it a writable root filesystem and root just because it calls itself "the database."

The catch: most off-the-shelf service images assume they own a normal, writable filesystem. They write a data directory, a socket, a PID file, a lock file, a cache. Under a read-only root, every one of those writes fails. So the descriptor has a `writablePaths` field, and the rule is blunt:

**Declare a writable path for EVERY directory the image writes to. Miss one and the container dies at startup** — including a folder the image marks as a volume (see below) — usually with an opaque `EROFS` (read-only file system) or `Permission denied` error that names a path you didn't expect.

Each declared path becomes its own size-capped disk `emptyDir` on that sidecar (the service's `storageMiB`, or the chart default). It's per-pod and ephemeral: gone when the pod terminates, same as the runner's writable mounts. It is NOT a `tmpfs`, a host volume or a persistent claim; a dev service's data does not survive the session, and that's intentional (it's a dev dependency, not your production database).

### How to find the paths

There's no shortcut, but it's less manual than it used to be. TASK-160 and TASK-1240 shipped: a sidecar that crashes on startup now names the service and the path in the turn's error.

1. Declare the obvious data directory and run a session that brings the service up.
2. If the sidecar crash-loops, read the error (or the sidecar's log). Look for `EROFS` / `Permission denied` / "read-only file system" and the path it was trying to write.
3. Add that path to `writablePaths`. Repeat until the service starts clean.

It's a little tedious the first time per image, but you do it once and the descriptor is reusable.

### Folders the image marks as volumes

An image can mark a folder as a volume (a Dockerfile `VOLUME`). A read-only root filesystem doesn't cover those folders. containerd gives each one a read-write bind mount of its own, from `/var/lib/containerd/io.containerd.grpc.v1.cri/containers/<id>/volumes/<uuid>` on the node.

We measured this on a kind cluster (containerd 2.2.0, runc), with a sidecar in the posture above. As uid 1000 under `readOnlyRootFilesystem`, `postgres:17-alpine` took a 50 MB write into `/var/lib/postgresql/data` (mode 1777), a path the service had not declared. The folder had no size limit, and while 51 MB sat in it the kubelet's stats reported 45,056 bytes of ephemeral storage for the pod. containerd does not create its mount when a Kubernetes mount already sits at exactly that path. We have not measured this under gVisor. We infer it behaves the same, because containerd makes that decision before the OCI runtime runs.

So when a session with dev services opens, the host reads each service image's settings from its registry, by digest, before any pod exists. It does this through the `sandbox:image-volumes` service hook, which `@ax/connectors` answers with the same guarded registry client the pin button uses. The read is anonymous and checked against the digest, and this plugin gains no network reach.

The pod then mounts an `emptyDir` over every volume folder the service did not declare in `writablePaths`. There are three kinds of cover:

- **Read-only (1 MiB).** The default. A write there fails with `EROFS`, and the fix is to add the path to `writablePaths`.
- **Writable, sized like a declared path.** Used when the folder sits inside a declared path, or a declared path sits inside it. Postgres 18 is the example: it marks `/var/lib/postgresql` as a volume, and a service that declares `/var/lib/postgresql/data/pgdata` needs a writable parent for that mount point.
- **Writable, 1 MiB.** Used when the only mounts inside the folder are other covers. The runtime needs to create their mount points, and that's all, so nesting volume folders doesn't earn an image storage. A service that writes more than 1 MiB there gets the whole session pod (the runner and every service) evicted mid-session, with no `EROFS` and no "add to `writablePaths`" hint; the fix is still to declare the folder.

Storage still follows the image's volume list in one way: every image folder inside or above a declared path gets its own `storageMiB`-sized `emptyDir`, on top of the declared path's. So the most disk one service can hold is (declared paths + image folders inside or above them) × `storageMiB`, plus 1 MiB for each other cover: at most 32 × `storageMiB`, since both lists are capped at 16. That's sized and counted by the kubelet, which is the point; before TASK-1275 those folders were neither.

**If we can't read an image's settings, the session does not start.** The refusal says `image settings unreadable` and names the service. That includes an image whose index doesn't tell us which build the node would run, and settings we can't read the way containerd would.

What follows from this:

- Service images must be public, on a public registry (a public DNS name, https on port 443). Private images and self-hosted registries on internal names or addresses are refused.
- The first open of an image after a host restart needs its registry to answer, even when the node already has the image (the kubelet wouldn't ask the registry; the host now must). The cache of answers lives in each host process, so every host replica and every restart starts cold. Opens that race on the same cold image share one read.
- Failures are not remembered, so the next open tries again. During a registry outage that means: a service that runs on every turn fails every turn of that agent, and an on-demand service set is turned off and has to be started again.
- Each read counts against the registry's anonymous pull limit for the host's address (about one Docker Hub pull per image per cold cache).
- A cover starts empty. Anything the image ships inside a volume folder is hidden from the service.
- We read the build for the host's CPU. This assumes the sandbox nodes run the same CPU as the host. Nothing enforces it: sandbox pods carry no CPU node selector. It holds today because the runner image is amd64-only and GKE keeps Arm nodes tainted by default.
- The runtime mounts its own files (`/etc/hosts`, `/etc/hostname`, `/etc/resolv.conf`) and the "holds another mount" rule doesn't know about them. An image that marks `/etc` as a volume gets a read-only cover and can't start. It fails closed, but it fails.

### The usual suspects (gotchas)

These are the writes people forget, in rough order of how often they bite:

- **`/tmp`** — almost everything wants it, often for a unix socket or a lock file. Add it pre-emptively; it's the single most common miss.
- **PID / lock files** — sometimes in `/var/run` or `/run`, sometimes next to the data dir.
- **Cache directories** — package caches, JIT caches, compiled-template caches. They love to live somewhere unexpected like `/opt/<thing>/cache` or a dotdir under `$HOME`.
- **A service that wants to own its data folder.** A writable folder's root belongs to root. The pod's `fsGroup: 1000` makes it group-owned and writable, but not owned by the service. The service can create anything inside it, but it can't `chmod` or `chown` the folder itself. Postgres's initdb is the classic case: `initdb: error: could not change permissions of directory "/var/lib/postgresql/data": Operation not permitted`. Adding the path again can't help, because it's already writable. Point the image at a subfolder it creates instead: `PGDATA=/var/lib/postgresql/data/pgdata`. Postgres also needs `/var/run/postgresql` for its socket. When a service fails this way, the error now tells you to use a subfolder, not to add the path again.
- **Install-dir writes** — the nastiest, because the image writes into the directory it was installed in (`/opt/<thing>`, `/usr/local/<thing>`). **The fix is usually a different image, or a setting that moves the write, not a longer `writablePaths` list**: a writable install dir hands the service most of its install tree back.

When in doubt, pick a build that keeps its writes out of its install dir. Chasing each write with a new writable path is how you end up granting the service most of its filesystem back, which defeats the point.

### What the Compose paste adds for you

The Compose paste knows a few images. They are Docker Hub's `postgres`, `redis` and `mongo`, three Postgres builds made from the official image with its entrypoint (`pgvector/pgvector`, `postgis/postgis`, `timescale/timescaledb`), and Kafka's `apache/kafka-native` and `apache/kafka`. For each one, the paste adds the folders that image writes and sets Postgres's `PGDATA` to a subfolder. It also adds `-U postgres` to a bare `pg_isready` health check, because uid 1000 has no user name for it to use. Then it lists what it added, so the admin can read it and edit it before saving.

It only steps in when it's sure:

- **Those Docker Hub repositories only.** `postgres:17` and `pgvector/pgvector:pg17` count. `ghcr.io/acme/postgres`, a mirror, or another Postgres build (`bitnami/postgresql`, `timescale/timescaledb-ha`) doesn't, and gets nothing added: those lay out their data differently.
- **Only when the service runs the image's own server.** That means no job, no `entrypoint` override, and a `command` that is absent, only flags, or the server binary itself (`postgres`, `redis-server`, `mongod`). For Kafka, `command` must be absent. A `psql` job or a `mongos` router gets nothing.
- **All or nothing, under the caps.** If the additions wouldn't fit in 16 writable paths (`/tmp` included), 32 env entries, or a 16-part health check, nothing is added and the service imports as written. The paste says what it couldn't add, and why.
- **A PGDATA Postgres can create.** Postgres has to create its data folder itself, so no other volume may sit in the folders it creates on the way. A `pg_wal` volume inside `/var/lib/postgresql/data/pgdata`, say, leaves a folder the runtime made to hold it, and that folder belongs to root. The paste picks a PGDATA clear of the file's volumes, and adds the data folder when that helps. When none of its choices is clear, it adds nothing and says where the volume in the way is.

If it adds nothing, the "declare every writable path" recipe above still applies. The table is `KNOWN_SERVICE_IMAGES` in `packages/skills-parser/src/known-service-images.ts`. It's a convenience, not an allowlist: other images still import, and the approval wall still decides which ones run.

### Proven starter examples (NOT an exhaustive list)

We deliberately do **not** ship a curated image registry. The `services` capability is image-agnostic — any digest-pinned image plus the writable paths it needs plus an admin's approval — and a blessed-image catalog is a version/CVE-churn treadmill that teaches nothing transferable. Authors usually bring their own services anyway (the connector UI's Compose paste translates an existing `docker-compose.yml`). So here are a couple we've actually proven on a real cluster, framed as a running start, not a list to pick from:

| Service | Image (digest-pinned) | `writablePaths` |
| --- | --- | --- |
| **MongoDB** | `docker.io/library/mongo@sha256:4b5bf3c2…ab9ff7c` | `/data/db`, `/tmp` |
| **Kafka (GraalVM native)** | `docker.io/apache/kafka-native@sha256:c20b97f0…ae0cdb` | `/var/lib/kafka/data`, `/tmp`, `/opt/kafka/config`, `/opt/kafka/logs`, `/mnt/shared/config` |

(The full 64-hex digests live in `STARTER_SERVICE_EXAMPLES` in `packages/channel-web/src/lib/connector-form.ts`, which is also what powers the one-click "Start from an example" chips in the connector's Services section.)

**Both Kafka images work.** We used to say the JVM `apache/kafka` image fails here because it writes a Class-Data-Sharing archive (`.jsa`) into `/opt/kafka`. It doesn't. The archives are built into the image and only read at startup. In the TASK-1277 probe, we ran 3.7.0, 3.9.0, 4.0.0 and 4.3.1 in Docker with the sidecar posture and kafka-native's folders. All four started, and 4.3.1 took a produce and a consume. `apache/kafka-native` stays the example because it's lighter: about 200 MiB resident when idle, against about 300 MiB for the JVM image.

### Where curation happens

We provide the **mechanism** (the `services` capability + native-sidecar rendering), the **technique** (this section), and a couple of **starters** — not a central registry. The per-org curation point is the **admin approval wall**: a service rides on a connector, an agent-authored connector lands as a `PENDING` draft, and an admin has to approve it before it grants any reach (the connector-approval gate, TASK-93/94). That's where each organization decides which images it trusts — the approval wall is the allowlist, scoped to one org's blessed set, not a thing we ship a global opinion about. The descriptor also requires the image to be **digest-pinned** (`…@sha256:<64 hex>`) at every hop, so an approved entry can't have its bytes swapped under the org after the fact.

## Prompt injection / untrusted content

This plugin doesn't process model output or tool output directly. Everything that crosses the pod boundary is opaque bytes from the runner's perspective and opaque pod-status JSON from this plugin's perspective.

### LLM output never reaches `buildPodSpec`

`buildPodSpec` (`pod-spec.ts`) takes `BuildPodSpecInput` — `sessionId`, `runnerBinary`, `authToken`, `runnerEndpoint`, `requestId`, `extraEnv` (plus the proxy config, installed skills, services and mounts). None of those come from a model. `sessionId` comes from the orchestrator (host-side); `runnerBinary` comes from plugin config (host-side); `authToken` comes from `session:create` (host-side, minted via `node:crypto.randomUUID`); `requestId` is `ctx.reqId` (host-side, request-scoped). LLM and tool output don't have a path here.

### Tool output round-trips through the runner

When a tool runs inside the pod, its output goes into the runner's IPC client and back to the host as opaque payload bytes. This plugin sees none of it — its only k8s API calls are `createNamespacedPod`, `readNamespacedPod`, `deleteNamespacedPod`, and `listNamespacedPod`, and the pod body is constructed BEFORE the pod ever runs. There is no point at which tool output is interpolated into a pod spec, a label, an annotation, or a kubectl-equivalent command.

### The container's `command`

`command: ['node', input.runnerBinary]` (`pod-spec.ts:131`). `runnerBinary` is host-validated to be absolute (regex `^\\//`). The container's read-only rootfs only contains the bundled runner binaries that ship in the image. Even in an alternate universe where `runnerBinary` were attacker-controlled, there is no shell — `command` is exec'd directly by the kubelet (no `/bin/sh -c`), so an attempt at argv injection (e.g., `runnerBinary: "/usr/bin/node; rm -rf /"`) would hand a literal string to `node` as `argv[1]`. Node would try to load it as a module path, fail, and exit. There's no shell metacharacter expansion at the kubelet boundary.

## Supply chain

One new runtime dependency. Pinned exactly. The transitive surface is the price of admission for talking to the k8s API at all.

### `@kubernetes/client-node@1.4.0`

- **License:** Apache-2.0.
- **Pin:** Exact (`"@kubernetes/client-node": "1.4.0"` in `package.json`). No caret, no tilde.
- **Maintainers:** `brendandburns` (Brendan Burns, Kubernetes co-founder, Microsoft) and `mbohlool` (Mehdi Bohlool, Google). Published from the official `kubernetes-client/javascript` GitHub repo, which is a Kubernetes SIG-API-Machinery sub-project. First version published 2017-12-16; 1.4.0 published 2025-10-03. Established maintainer set, ~8 years of releases.
- **Install hooks:** `npm view @kubernetes/client-node@1.4.0 scripts` shows a `prepare` script (`npm run build && husky`). `prepare` runs ONLY at publish time on the maintainer's machine and when installing from a git URL — it does NOT run when consumers `npm install` or `pnpm install` from the npm registry. The published tarball ships a pre-built `dist/`, and pnpm's default behavior (which we use) does not execute `prepare` for registry installs. There is no `preinstall`, `install`, or `postinstall` script. Confirmed by inspecting `node_modules/.pnpm/@kubernetes+client-node@1.4.0/.../package.json` — no `install`/`postinstall` keys.
- **Transitive surface (notable, from `npm view ... dependencies`):**
  - `node-fetch@^2.7.0` — HTTP client. The k8s API is REST-over-HTTPS; we need a client. node-fetch is established and audited.
  - `ws@^8.18.2` + `isomorphic-ws@^5.0.0` — WebSocket client. Used for `kubectl exec`-style streaming. We don't call those endpoints in this plugin (`createNamespacedPod`, `readNamespacedPod`, `deleteNamespacedPod`, `listNamespacedPod` are all REST), so the ws code path is unreachable from our usage even though the bytes are on disk.
  - `js-yaml@^4.1.0` — kubeconfig parsing. `loadFromDefault` reads `~/.kube/config` and parses YAML; `loadFromCluster` reads the in-cluster service account file and the in-cluster CA bundle (no YAML parse needed). YAML parsing is a known footgun for arbitrary-code-execution-via-tags (CVE-2013-0156-style); js-yaml's default `load` is the safe schema (no `!!js/function`, no class instantiation), and that's what kubeconfig uses.
  - `tar-fs@^3.0.9` — used by `cp` (in-pod file transfer). We don't call `cp`. CVEs in this dep land have a clean exploitability assessment because of that.
  - `openid-client@^6.1.3` — OIDC auth flow for kubeconfigs that use it. Reachable only from `loadFromDefault` when the user's kubeconfig has an OIDC user; not reachable from `loadFromCluster`.
  - `socks-proxy-agent@^8.0.4`, `hpagent@^1.2.0` — proxy support. Reachable when `HTTPS_PROXY` is set. We don't set it; if a host operator does, traffic flows through.
  - `form-data`, `stream-buffers`, `rfc4648`, `jsonpath-plus` — utility plumbing.

  Notably absent: `axios`. We were prepared to flag axios's transitive history, but the 1.x line of `@kubernetes/client-node` migrated off it. The HTTP client is `node-fetch`.

- **Bundle size.** ~46 MB unpacked from npm; ~53 MB on disk after pnpm extracts it. That's substantial. The reason: the package bundles generated TypeScript types and runtime models for the entire Kubernetes API surface (~600 types covering every resource kind in every API group). We use four methods. Most of the bundle is shape-of-k8s, not code we call. The trade-off: hand-rolling a four-method REST client against the k8s API is doable but means owning the auth flow (in-cluster SA token, kubeconfig OIDC, kubeconfig exec-credential plugin), the CA bundle, the proxy support, and the eventual schema drift when k8s adds fields. The official client ships security-relevant fixes (auth, TLS, proxy handling) through the dep chain, and we'd rather take the disk-space hit.

- **`pnpm why @kubernetes/client-node`** confirms: direct dependency of `@ax/sandbox-k8s` only. Nothing else in the monorepo pulls it in (yet — `@ax/preset-k8s` lands in Task 18 and will be the second consumer). Blast radius of a compromised version is contained to this one plugin until the preset wires it.

## Boundary review

- **Alternate impl this hook could have:** `@ax/sandbox-firecracker` — same `sandbox:open-session` service hook, same `OpenSessionResult` shape (an opaque `runnerEndpoint` URL plus `kill()`/`exited`), but backed by Firecracker microVMs instead of k8s pods. The `runnerEndpoint` would still be `http://<host>:<port>` from the orchestrator's perspective; the implementation behind it changes.
- **Payload field names that might leak:** none. `OpenSessionResult` exposes `runnerEndpoint` (opaque URL) and `handle` (`kill`, `exited`). No `pod`, `podName`, `namespace`, `runtimeClass`, `serviceAccount`, `nodeName`, `kubeconfig`, or other k8s-specific vocabulary appears on the hook surface. The `runnerEndpoint` happens to be `http://` today; we document it as opaque-from-caller's-perspective at the top of `pod-spec.ts`.
- **Subscriber risk:** no subscribers today on `sandbox:open-session` — it's a service hook, not a notification. If a future subscriber tried to parse `runnerEndpoint` as `http://<host>:<port>` and key off the host or port, they'd break the day a `unix://` or `vsock://` impl ships. Subscriber-hook docs (when they land) will spell this out.
- **Wire surface (IPC):** none. `sandbox:open-session` is host-side only; sandboxes don't open other sandboxes. The `runnerEndpoint` IS the wire surface, but its consumer is the orchestrator's IPC client, not a separate IPC handler.

## Known limits

- **Runner pods reach the host via a cluster Service URL.** `config.hostIpcUrl` is set by the preset (defaulted from the chart's `host.ipcUrl`); every runner pod gets it via `AX_RUNNER_ENDPOINT`. The runner's IPC client is the only thing that connects to the host's `@ax/ipc-http` listener; auth is `Authorization: Bearer ${AX_AUTH_TOKEN}` per request, validated server-side via `session:resolve-token`. Plain HTTP within the cluster — NetworkPolicy is the perimeter. mTLS is a documented future hardening; see `@ax/ipc-http/SECURITY.md` for the full security walk.
- **NetworkPolicies are a hard prerequisite.** The pod spec doesn't include NetworkPolicy fields (it can't — those are separate cluster resources). The Helm chart in Task 19 ships them. Running this plugin without the matching policies means runner pods can talk to anything in the cluster they can reach by IP. That's a regression vs. the documented threat model. Deploys MUST apply the chart's NetworkPolicies, or roll equivalents.
- **Disk limits are kubelet evictions.** The runner's disk `/tmp` emptyDir is capped at 10 GiB (`TMP_SIZE_LIMIT`), and each dev-service writable folder at the service's `storageMiB` (default 2048 MiB). A pod that goes past a cap is evicted. The tmpfs `/home/runner` counts against the pod's memory limit. No container sets `ephemeral-storage` requests/limits. The kubelet checks disk use periodically, so a fast writer can overshoot a cap before the eviction lands. Folders an image marks as volumes are now covered too (see [Folders the image marks as volumes](#folders-the-image-marks-as-volumes)). This is a noisy-neighbor knob, not an escape.
- **No PodSecurity admission claim.** We set the right pod-spec fields, but we don't independently verify the cluster has `pod-security.kubernetes.io/enforce: restricted` (or stricter) on our namespace. A misconfigured cluster could let some other workload run privileged in our namespace, which is outside our blast radius but worth noting in the chart docs.
- **gVisor opt-out is a foot-gun.** Setting `runtimeClassName: ''` is intentional (single-tenant trusted-model deploys exist), and we warn at boot, but a stderr write at init time is easy to miss in containerized log pipelines that bury startup output. A future hardening pass might require an explicit `iAcknowledgeNoGvisor: true` config flag rather than an empty string.
- **Host SA RBAC scope is the chart's job.** This plugin can't audit its own RBAC at runtime — the Kubernetes API doesn't expose "what verbs am I allowed to call?" cleanly. We rely on the chart binding the host pod's SA to a Role with the documented minimum verbs (`pods: create/delete/get/list/watch` in one namespace). If the chart binds `cluster-admin`, the entire isolation story collapses. Task 19b's SECURITY.md is where the RBAC claim is enforced.

- **The pod-per-call `/files` reader checks a path, then reads it (TASK-915).** With `sandbox.filestore.hostReadPath` unset, `buildReadCommand` (`user-files-ops.ts`) confines the target with `realpath` and then reads or lists it by name. The host-mounted reader no longer works that way. The pod mounts the whole export, so an agent that swaps a directory on the path for a link between the two steps could in principle have the pod read through it. We left it for now because the walk is in-process Node over `/proc/self/fd`, and this pod runs a shell script. Production sets `hostReadPath`, so the pod path only runs where the export isn't mounted into the host, and only for previews and listings: downloads (`sandbox:read-user-file-range`) never use the pod. Winning the race over two NFS clients is harder, because the reader tends to see its own cached lookups, but nobody has measured it for this pod. **Mitigation:** set `hostReadPath`. TASK-915 tracks the fix, either closing the gap in the script or retiring the pod path.

## What we don't know yet

- Whether gVisor is going to be available across the cluster runtimes operators care about. Most managed Kubernetes (GKE Sandbox, EKS) supports it via a node-pool flag; bare-metal kubeadm clusters need it installed explicitly. We default-on; deploys without gVisor available will fail pod creation with a clear `runtimeClassName not found` error rather than silently falling back. We haven't audited what each managed-k8s flavor reports in that error path.
- Whether the `extraEnv` map should validate against an allowlist of variable names. Today it's pass-through to the pod, on the theory that the caller is host-side and trusted. If we ever expose `sandbox:open-session` over IPC (we don't today; the `@ax/ipc-http` action allowlist doesn't list it), `extraEnv` becomes a vector for setting env vars the runner shouldn't see, and the allowlist becomes mandatory.
- How `activeDeadlineSeconds` interacts with long-running tasks. One hour is a guess that fits typical chat sessions; agentic builds that run for hours WILL get killed. The right answer might be a per-session deadline override — flagged for design when the first user complaint lands.
- Whether the pod-create / readiness path should use the k8s `Watch` API instead of polling. We chose polling because it's simpler to mock, resilient to apiserver disconnects, and the 250ms cadence is cheap. The legacy v1 provider used Watch and we hit edge cases on reconnect; we don't want those back. But Watch is the "k8s-native" answer and we may revisit if poll load shows up in apiserver metrics.

## Security contact

If we find a hole, we'd rather hear about it from you than read about it on Hacker News. Please email `vinay@canopyworks.com`.
## Agent Sandbox lifecycle backend

`backend: 'agent-sandbox'` changes the lifecycle owner, not the AX hook or IPC
surface. The host receives namespaced `sandboxes` create/get/list/delete access;
it receives no template, claim, patch, secret, exec or cluster-scoped permission.
Auxiliary file-operation pods retain the existing CoreV1 permissions.

Filesystem reach stays confined to the generated runner mounts. The writable
user-files ownership step runs as a separate fixed-command preparation pod with
only the agent's NFS subPath and CAP_CHOWN. Paths and owner values remain env
arguments to the existing quoted script; no model or tool output enters the
script. This pod receives no AX session token or proxy token. The Sandbox itself
has non-root containers and no added capabilities; GKE's hardening policy stays
enabled. Read-only memory projections and non-root service sidecars are preserved.
The scaffold init container has explicit CPU and memory requests and limits,
so every Sandbox container meets the managed controller's resource bounds.

Network destinations remain the chart's IPC/proxy/storage/DNS allowance. Direct
Sandbox resources do not use template-managed network defaults or a router.
Do not overlay an internet-allowing NetworkPolicy: allowances are additive.
The chart requires gVisor, enforced NetworkPolicies, and the TCP proxy in this mode.

Resource identity is pinned by Sandbox and Pod UIDs. An unexpected replacement
or disappearance terminates the session. Cancellation revokes the bearer token
before foreground deletion of the Sandbox with a UID precondition. The absolute
Sandbox shutdownTime bounds orphan lifetime after host death; snapshots and warm
pool adoption are not enabled. Existing host-restart limitations still require
the operational teardown order in deploy/README.md, with parent resources deleted first.

## Security review

- Sandbox: Namespaced Sandbox lifecycle permission added. Existing runner filesystem and network reach retained; fixed ownership preparation has only CAP_CHOWN and the agent subtree, with no session credential. Parent deletion uses UID preconditions and cancellation revokes first.
- Injection: Session inputs still pass the existing schema and pod builder. Ownership paths remain quoted env values in a fixed script; API status and metadata are interpreted as state, never executed. No new runner IPC action or model-driven shell command.
- Supply chain: N/A — no package.json or lockfile change; uses the existing exactly pinned Kubernetes client. The controller is an operator-managed prerequisite, with release/image pinning required for self-managed installs.

## Shared-pool recovery

The helper writes a secret-free recovery intent to the protected Pod before
adding finalizers or binding storage. The strict record contains storage UIDs,
roles, and agent identity. It contains no bootstrap environment or credentials.
A record written by a W2-era helper (#989, reverted) may also list the
shared-folder ids it bound under the late volume. The helper accepts that list
on records only, never on a new assignment, and uses it only to unmount those
binds on release (TASK-904). The helper can list Pods and UID-delete claims in
its runner namespace; both operations check the configured pool prefix and the
live owner chain. Cleanup retires the claim before freeing its Pod, preventing
controller recreation.

An empty local ledger is reconstructed from these records. Recovered assignments
are retired, never reactivated with old credentials. A terminal Pod phase or
`ContainerStatusUnknown` does not establish quiescence. The helper requires
finished container timestamps, or a prior kernel boot under the same trusted
GKE VM identity. It reads one read-only host file for that identity and the
native kernel boot ID. No runner can edit these values or the recovery record.

This fence relies on GKE/Compute Engine's VM identity: the
[VM UUID](https://docs.cloud.google.com/compute/docs/instances/get-uuid) derives
from project, zone, and name; an active name identifies one VM in that scope.
A new [kernel boot ID](https://www.kernel.org/doc/html/v6.12/admin-guide/sysctl/kernel.html#random)
under that identity means the previous kernel no longer runs. A different
machine, missing/corrupt metadata, or an API failure for protected Pods discovered
on this helper's configured node retains protection and prevents its readiness.
A helper on another node cannot retire the old node's claims; readiness on that
new node does not establish that the old VM is fenced. Permanently lost nodes
that cannot establish this fence require independent cloud fencing before operator
cleanup; node deletion or unreachability alone is insufficient.

The product currently allows one host replica. On boot it retires its configured
shared claims; conversation routing reopens sessions whose runner handle and
proxy registration belonged to the previous process. Durable conversation/SDK
history stays authoritative. This recovers later turns, rather than persisting
credential-proxy registrations or promising uninterrupted in-flight commands.

- Sandbox: Adds namespaced Pod discovery and UID-guarded claim deletion to the
  trusted privileged helper, and read-only `/sys/class/dmi/id/product_uuid`.
  Finalizer removal still follows quiescence, flush, and detach. Runners gain
  no filesystem, network, process, environment, or Kubernetes capability.
- Injection: Recovery uses strictly validated Kubernetes owner metadata and
  locally read VM/boot identities. Model/tool text never selects recovery paths,
  UIDs, shell argv, or a fence. Recovery records exclude credentials.
- Supply chain: N/A — no dependency manifest, lockfile, or transitive change.
