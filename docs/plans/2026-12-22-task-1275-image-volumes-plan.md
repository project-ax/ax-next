# TASK-1275: Cover the folders a service image marks as volumes (implementation plan)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A dev-service sidecar on Kubernetes can't write to a folder its image marks as a volume (a Dockerfile `VOLUME`) unless the admin declared that folder or it sits inside one, and every folder it can write is sized. Today, on containerd, those folders are quietly writable, have no size limit, and the kubelet doesn't count them.

**Architecture:** When a sandbox with dev services opens, `@ax/sandbox-k8s` calls a new service hook, `sandbox:image-volumes` (`{ image }` → `{ paths }`), once for each distinct service image. `@ax/connectors` answers it. It reads the image's config from its registry by digest, using the pin route's SSRF-guarded client, checks every body against its sha256 digest, and caches successes. The pod spec then mounts an `emptyDir` at each image volume path the service didn't declare. The mount is read-only, unless the path sits inside a declared path or holds another mount; then it's writable and sized like the declared paths. If a list can't be read, the open is refused with a curated diagnosis (fail closed). The contract lives in `@ax/sandbox-protocol`: hook name, schemas, path rule and diagnosis reason.

**Tech Stack:** TypeScript, zod 3, undici through the existing `createPinnedFetch`, `node:crypto` sha256, `capResponseBody` from `@ax/core/response-cap`, vitest. No new dependency.

**Spec:** the card (TASK-1275, found in TASK-1241's review, PR #1280), the Premises below (the builder's kind probe), the decisions in `.claude/memory/decisions/2026-12-22-TASK-1275.md`, the design `docs/plans/2026-11-12-sandbox-service-reach-design.md` §4.5, and `packages/sandbox-k8s/SECURITY.md` "Dev-service sidecars".

## Premises (checked at e7ca33b52 and on kind)

The probe ran on kind `ax-next-dev` (containerd 2.2.0, runc, no gVisor), with sidecars in the real posture (`CONTAINER_SECURITY`: uid 1000, read-only root, all capabilities dropped, pod `fsGroup: 1000`).

| Claim | Verdict | Evidence |
|---|---|---|
| An image `VOLUME` is writable in a sidecar that declared no writable path there | True whenever the folder's own mode lets uid 1000 write | A test image's `/vol` (mode 1777) took writes, and `/proc/mounts` showed an rw bind. `/rootvol` (root, 0755) gave Permission denied. In `postgres:17-alpine`, `/var/lib/postgresql/data` took a 50 MB `dd`. In `redis`, `/data` refused (uid 999 owns it), but its mount is rw too. |
| It has no size limit and the kubelet can't see it | True | Backing directory: `/var/lib/containerd/io.containerd.grpc.v1.cri/containers/<id>/volumes/<uuid>`. Kubelet stats said the container used 45,056 bytes of ephemeral storage while 51 MB sat in the volume. |
| A k8s mount at the exact path stops containerd making its own | True | A read-only `emptyDir` at `/vol` gave EROFS. A sized `emptyDir` at `/rootvol` was writable and fsGroup-owned. containerd's CRI `volumeMounts()` skips an image volume whose cleaned path equals a CRI mount's cleaned container path (`isInCRIMounts`). That happens before the OCI runtime runs, so it should hold under gVisor too. That's inferred: prod wasn't probed. |
| Service `emptyDir`s have no size limit (`SECURITY.md:24`, `:214`) | Stale since #1255 (2026-11-24) | `pod-spec.ts:426-433` sizes every declared path at `storageMiB`, or `serviceStorageDefaultMiB` (2048). `SECURITY.md:109` already says so. |
| The host knows an image's volume list today | No | Only the admin pin route touches a registry (`connectors/src/admin-routes.ts:1216` → `image-pin.ts`, a HEAD that reads no config). Starter chips, hand-typed rows, API writes and refs that are already pinned never touch one. |
| A runner or non-admin can choose which image the host reads | No | Service descriptors come only from live connector rows (`chat-orchestrator/src/connector-union.ts:988-995`), and only the admin routes write them (`connectors/src/admin-routes.ts:677-678, 757-758`). `restart_with_services` carries only a set id (`chat-orchestrator/src/service-tools.ts:37-49`). |
| The runner pod has the same hole | No | Neither `container/agent/Dockerfile` nor its base `node:24-bookworm-slim` declares a `VOLUME`. |
| The subprocess backend has the same hole | Not this one | sandbox-subprocess runs compose services with a writable root, the image's own user and no capability drop (`sandbox-subprocess/src/compose.ts`), so a volume adds no reach there. No shipped config reaches that backend with services. It's a follow-up card. |

**What made the posture look airtight.** `SECURITY.md:107` ("Miss one and the container dies at startup"), `pod-spec.ts:241-248` ("Anything a service legitimately writes goes to a per-service emptyDir mount") and `pod-spec.ts:396` ("rootfs stays read-only") all describe a sidecar whose only writable places are its declared paths. That's true of the root filesystem. But containerd adds writable mounts of its own, one per image volume. Task 3 fixes the two code comments. Task 5 fixes `SECURITY.md`, including the stale "no size limit" at `:24` and `:214`.

## Approaches

1. **Read the list at open through a hook connectors answers (chosen).** It works for every descriptor, whatever its origin. Nothing is stored, so nothing goes stale and nothing needs a migration. sandbox-k8s, the plugin with the biggest blast radius, gains no network reach. The one registry client and its guards stay in connectors.
2. **Record the list on the descriptor at pin or Save time (rejected).** Pin time misses every descriptor that never passes the pin route. Both versions need an open-time path for old rows anyway, so there'd be two sources of truth. And an admin API client could write any list it liked.
3. **Let sandbox-k8s fetch the registry itself (rejected).** That gives sandbox-k8s new internet egress, and it would need a second copy of the registry client (no cross-plugin imports).
4. **Make every cover writable and sized (rejected as the default).** It changes nothing for working stacks, but services would keep writing outside their declared paths, which is half of what this card is about. Read-only keeps the documented contract ("declare every folder the image writes") honest, and the existing EROFS diagnosis already tells the admin what to add.
5. **containerd `ignore_image_defined_volumes` (rejected).** GKE doesn't let us set it, and a kind-only setting would hide this class of bug.

## Global Constraints

- The hook is `sandbox:image-volumes`: input `{ image }`, output `{ paths }`, no other field. It's host-internal, never an IPC action. sandbox-k8s and connectors share only `@ax/sandbox-protocol` (both already depend on it) and the hook.
- No new dependency. Hash with `createHash('sha256')` from `node:crypto`. Bodies go through `capResponseBody`, the fetch is the existing `createPinnedFetch`, and the reference parser and token flow are image-pin's own.
- Image volume paths: absolute, at most 256 characters, no control characters (`\u0000`-`\u001f`, `\u007f`), no `.` or `..` segment, not `/`, and not under `/proc`, `/sys` or `/dev`. Repeated slashes collapse and a trailing slash goes. At most 16 per image (`MAX_IMAGE_VOLUME_PATHS`), unique, sorted.
- Registry reads take digest-pinned refs only and go out anonymously, with no credentials of ours. Manifests and indexes are read by digest, following redirects on the same host only. The config blob may also follow up to 3 redirects to another https host on port 443 that passes `checkRegistryHost`, and those requests never carry our `Authorization` header. Every body is capped at 4 MiB (`4 * 1024 * 1024`) and sha256-checked against the digest that named it. Each request gets 10 s (`REQUEST_TIMEOUT_MS`), and the hook gets `timeoutMs: 45_000`.
- Platform: the Linux build for the host's CPU (`process.arch` `x64` → `amd64`, `arm64` → `arm64`, anything else is an error). Read every index entry with that OS and architecture (any variant, at most 4) and union their volumes. Attestation entries (`unknown/unknown`) never match.
- Cache: successes only, in memory, keyed by the `image` string, at most 256 entries, oldest evicted first.
- Covers: a read-only cover is `emptyDir: { sizeLimit: '1Mi' }` mounted with `readOnly: true`. A writable cover is sized exactly like a declared path: `sizeLimit` is `<storageMiB or serviceStorageDefaultMiB>Mi`, and the mount has no `readOnly` key. Cover volumes continue the service's index: `${nameBase}-${writablePaths.length + j}`.
- Fail closed. No pod is created when the provider is missing, when any hook call fails, or when a service's image has no entry in the map. The refusal is a `PluginError` with code `service-sidecar-failed` and `diagnosis: { service, reason: 'image settings unreadable' }`, so the orchestrator's existing `dev-service-failed` and R32 paths handle it unchanged.
- Errors are fixed phrases. Never echo a registry body, header or volume key into an error or a log line.
- Exact copy for the new reason (`formatServiceDiagnosis`, with the service quoted the same way as the other branches): `Dev service 'postgres' couldn't start: we couldn't read its image's settings from its registry, and we check those before we run it. Private images, and registries on internal names or addresses, aren't supported yet. If the image is public, its registry may be busy or down: try again in a few minutes.` (wording revised after the whole-branch review: a self-hosted registry on a public name works)
- Never run `kubectl`: the default context is GKE production.
- `--filter` goes before the script name. Workspace packages load each other from `dist`, so build a changed package before testing the packages that use it: `pnpm --filter @ax/sandbox-protocol build` (then connectors, sandbox-k8s, chat-orchestrator, preset-k8s), and `pnpm --filter @ax/sandbox-k8s build` before chat-orchestrator's canary.

## Review Focus

1. **Postgres 18 (`VOLUME /var/lib/postgresql`) with TASK-1241's declared `/var/lib/postgresql/data/pgdata`.** The cover must be writable and sized, because the runtime creates the `pgdata` mount point inside it. Pinned in Task 3 ("a folder holding a declared path is writable").
2. **A declared path spelled differently from the image's (`/var/lib/postgresql/data/` against `/var/lib/postgresql/data`).** There must be exactly one mount there. Pinned in Task 3 ("a folder the admin declared is not mounted twice").
3. **Docker Hub down or rate-limiting (429) on the first open after a host restart.** That open is refused with the curated reason, and the next one tries again, because failures aren't cached. Pinned in Task 2 ("a failed read is not cached").
4. **Docker Hub's blob redirect to its CDN host.** It's followed without our `Authorization` header. A redirect to `http:`, an IP, `localhost`, or a 4th hop is refused. Pinned in Task 2 (the token and redirect tests).
5. **Two services in one set running the same image (two Postgres).** One registry read, and both sidecars get covers. Pinned in Task 4 ("reads each distinct service image once") and Task 3 ("two services on the same image").

## Boundary review (new service hook `sandbox:image-volumes`; repeat it in the PR description)

- **Alternate impl:** a dev machine's `docker image inspect`, or a pull-through cache that holds registry credentials (that's how private images would get in).
- **Payload names that might leak:** none. `image` is an OCI reference and `paths` are folders. "volumes" in the hook name is the OCI image-config field (`config.Volumes`) that every OCI runtime reads. It isn't a scheduler's volume object.
- **Subscriber risk:** none. It's a service hook.
- **Wire surface:** none. It's host-internal. A runner can't call it and never names the image (see Premises).

## Security (Tasks 1-4 need `security-checklist`; run it once for the PR, before opening it)

The note must answer:

- **Sandbox escape.** Covers are `emptyDir`s (no hostPath), read-only unless structurally required, and come with no new capability, init container or securityContext change.
- **Untrusted input.** Registry content becomes pod mount paths only through `cleanImageVolumePath` and the bus-validated output schema. Nothing from the registry reaches a prompt. The diagnosis reason is a host constant, and the agent-facing line re-checks the service name (`service-sets.ts`).
- **SSRF and egress.** The new outbound read starts at session open, but the target is admin-chosen (Premises). The guards: pinned DNS that blocks non-public IPs, public hostnames only, https on 443, the redirect rules above, and anonymous requests only. The host's egress policy already allows 443 anywhere (`deploy/charts/ax-next/templates/networkpolicies/agent-runtime-network.yaml:12`), so nothing in the policy changes.
- **Denial of service.** Docker Hub counts manifest GETs against anonymous pull limits: about 2 per image per cache miss. The cache keeps a warm host at zero.
- **Supply chain.** No new dependency.

---

### Task 1: The contract in `@ax/sandbox-protocol` [tier: sensitive] (needs security-checklist, with Tasks 2-4)

**Files:**
- Create: `packages/sandbox-protocol/src/image-volumes.ts`
- Modify: `packages/sandbox-protocol/src/schemas.ts:270-272`: hoist the inline digest regex to an exported `PINNED_IMAGE_RE` and use it in `ServiceDescriptorSchema.image` (same message).
- Modify: `packages/sandbox-protocol/src/service-diagnosis.ts:53-61` (new reason), `:138-160` (new branch, before the fallback)
- Modify: `packages/sandbox-protocol/src/index.ts` (export the new module)
- Test: create `packages/sandbox-protocol/src/__tests__/image-volumes.test.ts`, modify `packages/sandbox-protocol/src/__tests__/service-diagnosis.test.ts`

**Interfaces:**
- Produces (Tasks 2-4 rely on these names):

```ts
export const IMAGE_VOLUMES_HOOK = 'sandbox:image-volumes';
export const MAX_IMAGE_VOLUME_PATHS = 16;
/** The cleaned path, or null when we won't cover it. Accepted output equals Go's filepath.Clean of the input. */
export function cleanImageVolumePath(raw: string): string | null;
export const ImageVolumesInputSchema;   // z.object({ image: z.string().max(512).regex(PINNED_IMAGE_RE) }).strict()
export const ImageVolumesOutputSchema;  // z.object({ paths: z.array(z.string().refine(p => cleanImageVolumePath(p) === p)).max(16) }).strict(), plus a uniqueness refine
export type ImageVolumesInput = z.infer<typeof ImageVolumesInputSchema>;
export type ImageVolumesOutput = z.infer<typeof ImageVolumesOutputSchema>;
// service-diagnosis.ts
SERVICE_DIAGNOSIS_REASONS.imageUnreadable; // 'image settings unreadable'
```

- [ ] **Step 1: Write the failing tests** (`image-volumes.test.ts`)

```ts
it.each([
  ['/data', '/data'], ['/data/', '/data'], ['//var//lib/postgresql/', '/var/lib/postgresql'],
  ['/etc/kafka/secrets', '/etc/kafka/secrets'], ['/' + 'a'.repeat(255), '/' + 'a'.repeat(255)],
])('cleans %j to %j', (raw, want) => expect(cleanImageVolumePath(raw)).toBe(want));
it.each(['', '/', '//', 'data', 'data/x', '/proc', '/proc/1', '/sys/fs', '/dev/shm', '/a/./b', '/a/../b', '/..',
  '/a\nb', '/a\u0000b', '/' + 'a'.repeat(256)])('refuses %j', (raw) => expect(cleanImageVolumePath(raw)).toBeNull());
```

Output schema: accepts `{ paths: [] }` and `{ paths: ['/data', '/data/configdb'] }`. Rejects `['/data/']`, `['/data', '/data']`, 17 distinct clean paths, and `{ paths: [], extra: 1 }`. Input schema: accepts `{ image: 'postgres@sha256:' + 'a'.repeat(64) }`. Rejects `'postgres:17'`, an uppercase-hex digest, an extra key, and a 513-character image. In `service-diagnosis.test.ts`, `formatServiceDiagnosis({ service: 'postgres', reason: SERVICE_DIAGNOSIS_REASONS.imageUnreadable })` is exactly the copy in Global Constraints.

- [ ] **Step 2: Run them and watch them fail.** `pnpm --filter @ax/sandbox-protocol test image-volumes service-diagnosis`. Expected: FAIL (module missing, branch missing).

- [ ] **Step 3: Implement.** `cleanImageVolumePath` refuses a non-string; length 0 or over 256; any control character; a path that doesn't start with `/`; any `.` or `..` segment; no non-empty segment; or a first segment of `proc`, `sys` or `dev`. Otherwise it returns `'/' + nonEmptySegments.join('/')`. Comment why dot segments are refused rather than resolved: containerd compares cleaned paths, and a refused path can't be cleaned differently from Go. Add `imageUnreadable` to `SERVICE_DIAGNOSIS_REASONS`, with a one-line doc comment. Add the formatter branch.

- [ ] **Step 4: Run and pass.** `pnpm --filter @ax/sandbox-protocol test`, then `pnpm --filter @ax/sandbox-protocol build && pnpm --filter @ax/chat-orchestrator test service-sets`. The last one loops over every reason (`service-sets.test.ts:196`), so the new reason must flow into the agent-facing line too. Expected: PASS.

- [ ] **Step 5: Commit.** `git add packages/sandbox-protocol && git commit -m "feat(sandbox-protocol): sandbox:image-volumes contract and the 'image settings unreadable' reason (TASK-1275)"`

### Task 2: `@ax/connectors` reads an image's volume folders [tier: sensitive] (needs security-checklist)

**Files:**
- Modify: `packages/connectors/src/image-pin.ts`. Add `export` to `MANIFEST_ACCEPT`, `DIGEST_RE`, `MAX_REDIRECTS`, `parseRef`, `call`, `discard`, `parseChallenge`, `fetchToken`, `causedByBlocked` and the `Deps`/`ParsedRef` types. Nothing else changes, and `image-pin.test.ts` stays untouched and green.
- Create: `packages/connectors/src/image-volumes.ts`
- Modify: `packages/connectors/src/plugin.ts`. Add the hook to `registers` after `'credentials:authorize-agent:account'` (`:223`), with a TASK-1275 comment. In `init`, call `registerImageVolumesService(bus)` unconditionally, whatever `mountAdminRoutes` says.
- Test: create `packages/connectors/src/__tests__/image-volumes.test.ts`. Modify the two `registers` pins: `packages/connectors/src/__tests__/plugin.test.ts:15-45` and `presets/k8s/src/__tests__/preset.test.ts:1192-1225`.

**Interfaces:**
- Consumes (Task 1): `IMAGE_VOLUMES_HOOK`, `ImageVolumesInputSchema`, `ImageVolumesOutputSchema`, `ImageVolumesInput`/`Output`, `cleanImageVolumePath`, `MAX_IMAGE_VOLUME_PATHS`.
- Produces:

```ts
export const IMAGE_VOLUMES_TIMEOUT_MS = 45_000;
export const MAX_IMAGE_JSON_BYTES = 4 * 1024 * 1024;
export type ImageVolumesResult = { paths: string[] } | { error: string };
export function hostImageArch(nodeArch: string): string | null;            // 'x64'→'amd64', 'arm64'→'arm64', else null
export function readImageVolumes(image: string, deps: { fetch: typeof fetch; arch: string }): Promise<ImageVolumesResult>;
export function registerImageVolumesService(bus: HookBus, opts?: { fetch?: typeof fetch; arch?: string | null }): void;
```

How `readImageVolumes` reads. The signature doesn't settle this, so here it is:

1. `parseRef(image)`. An error comes back as is. No digest → `image must be pinned by digest`, before any request.
2. One read-scoped helper GETs a URL whose body must hash to a known digest. It takes the same-host redirect rule from `resolveImageDigest`. On a 401 it runs `parseChallenge` + `fetchToken`, once per read, and keeps the token for the rest of the read, sent only to the registry host. Statuses map to fixed phrases: 404 → `image not found in its registry`; a 403, a second 401, or a 401 with no usable Bearer challenge → `registry refused anonymous access (is the image private?)`; 429 → `registry rate limit reached`; anything else that isn't 200 → `registry answered <status>`. Read the body with `capResponseBody(res, MAX_IMAGE_JSON_BYTES).arrayBuffer()` (a `ResponseTooLargeError` → `image settings too large`). A sha256 mismatch → `registry sent content that does not match its digest`. Bad JSON → `registry sent unreadable image settings`. Keep request headers a plain object, as `resolveImageDigest` does.
3. A top document with a `manifests` array is an index, one with a `config` object is a manifest, and anything else is `not a container image`.
4. Index: keep the entries where `platform.os === 'linux'`, `platform.architecture === arch`, and `digest` matches `DIGEST_RE`. None left → `image has no build for this cluster's CPU`. More than 4 → `image has too many builds for this CPU`. Read each one by digest. A child that's an index again → `nested image index`.
5. Manifest: `config.mediaType` must be `application/vnd.oci.image.config.v1+json` or `application/vnd.docker.container.image.v1+json`, and `config.digest` must match `DIGEST_RE`. Otherwise it's `not a container image`. GET `/v2/<repo>/blobs/<digest>`, following up to `MAX_REDIRECTS` redirects. A same-host hop keeps the token. Another host must be `https:`, have no userinfo, and pass `checkRegistryHost(hostname, port)`, and the request goes without `Authorization`. Any other hop → `registry redirected somewhere we will not follow`. The same body cap and hash check apply.
6. Paths come from `config.Volumes` (absent or `null` → none; not an object → unreadable). Run each key through `cleanImageVolumePath`. A null → `image marks a volume folder we will not cover`. Union across builds and dedupe. Over 16 → `image marks too many volume folders`. Return them sorted.
7. Any throw: `causedByBlocked` → `registry address is not public`; a timeout or abort → `registry did not answer in time`; anything else → `could not reach the registry`.

The handler that `registerImageVolumesService` registers:

- Validate input with `ImageVolumesInputSchema` (`PluginError` `invalid-payload`).
- Resolve the arch: `opts.arch` if given, else `hostImageArch(process.arch)`. Null → throw the same `PluginError` as below, with the message `unsupported host CPU`.
- Answer from the success cache when it can, and return a fresh array.
- Otherwise call `readImageVolumes`, using `opts.fetch` or one lazily created `createPinnedFetch({ timeoutMs: REQUEST_TIMEOUT_MS })`, the way `admin-routes.ts:1213` does.
- An `{ error }` throws `new PluginError({ code: 'image-volumes-unreadable', plugin: '@ax/connectors', hookName: IMAGE_VOLUMES_HOOK, message: error })`.
- Register with `{ returns: ImageVolumesOutputSchema, timeoutMs: IMAGE_VOLUMES_TIMEOUT_MS }`.

- [ ] **Step 1: Write the failing tests.** Fake registry: a fetch double in the style of `image-pin.test.ts:14-39`. Build real JSON bodies and compute their sha256 in the test, so every digest is honest. Each case asserts the result and the requests seen:
  - `reads the volume folders of a multi-arch image through its index`: index of amd64, arm64 and `unknown/unknown`, arch `amd64` → `{ paths: ['/var/lib/postgresql/data'] }`, and the arm64 and attestation manifests were never fetched.
  - `reads the arm64 build when the host is arm64`.
  - `unions the volumes of every linux build for the host CPU`: two amd64 entries, variants `v2` and `v3`, with different volumes.
  - `refuses an image with no build for the host CPU`.
  - `reads a single-platform manifest`.
  - `an image without VOLUME has no paths`: `Volumes` absent, and `null`.
  - `cleans, dedupes and sorts`: `{ '/data/': {}, '/data': {}, '/a': {} }` → `['/a', '/data']`.
  - `refuses a folder it will not cover, and more than 16`: `/proc/x`, `relative`, 17 keys.
  - `refuses content that does not match its digest`: index, platform manifest and config, one case each.
  - `refuses an unpinned ref without any request`.
  - `asks for an anonymous pull token and sends it only to the registry host`: a 401 challenge, then the token, then a blob `307` to `https://production.cloudflare.docker.com/…`. The CDN request carries no `authorization` header.
  - `refuses blob redirects to http, an IP, localhost, or a 4th hop`.
  - `maps 404 and 429 to fixed phrases`, and `refuses an oversize body` (a `content-length` over 4 MiB).
  - `hostImageArch`: `x64`, `arm64`, `ia32`, `s390x`.
  - Through a bare bus (`new HookBus()` + `makeAgentContext`, as `credential-authz-client-secret.test.ts` does), with `registerImageVolumesService(bus, { fetch, arch: 'amd64' })`:
    - `answers through the bus and caches a success`: the second call makes no request.
    - `a failed read is not cached`: the first call gets a 429 and rejects with a `PluginError`; the second gets a 200 and resolves (Review Focus 3).
    - `refuses an invalid payload`: `{ image: 'postgres:17' }` → code `invalid-payload`.
  - In both pins, `registers` gains `'sandbox:image-volumes'` in the position `plugin.ts` uses.
- [ ] **Step 2: Run them and watch them fail.** `pnpm --filter @ax/sandbox-protocol build && pnpm --filter @ax/connectors test image-volumes plugin`. Expected: FAIL.
- [ ] **Step 3: Implement `image-volumes.ts`, the `image-pin.ts` exports and the `plugin.ts` registration.**
- [ ] **Step 4: Run and pass.** `pnpm --filter @ax/connectors test image-volumes image-pin plugin`, then `pnpm --filter @ax/connectors build && pnpm --filter @ax/preset-k8s test preset boot-graph`. Expected: PASS, and boot-graph still finds no cycle. The full connectors suite (testcontainers) runs in CI.
- [ ] **Step 5: Commit.** `feat(connectors): answer sandbox:image-volumes from the image's registry config (TASK-1275)`

### Task 3: The pod spec covers image volume folders [tier: sensitive] (needs security-checklist)

**Files:**
- Modify: `packages/sandbox-k8s/src/pod-spec.ts`. Touch `BuildPodSpecInput` (~`:199`: add the field), `ServiceSidecarRender` (`:258-263`: the mount type gains `readOnly?: true`), `renderServiceSidecars` (`:376-478`: it takes the map) and its call in `buildPodSpec` (~`:968`). Rewrite the comments at `:241-248` and `:396` so they name both kinds of writable place: declared paths, and writable covers.
- Test: `packages/sandbox-k8s/src/__tests__/pod-spec.test.ts` (a new describe after the TASK-151 block) and `packages/sandbox-k8s/src/__tests__/agent-sandbox.test.ts:248-266`.

**Interfaces:**
- Consumes: Task 1's output guarantees (clean, unique, at most 16 paths).
- Produces: `BuildPodSpecInput.serviceImageVolumes?: ReadonlyMap<string, readonly string[]>`. The key is the descriptor's `image` string exactly, and the value is the hook's `paths`. In this task a missing entry means no covers. Task 4 makes it a throw.

The cover rule. The tests don't settle it, so here it is:

```ts
const norm = (p: string) => '/' + p.split('/').filter((s) => s !== '').join('/');
const inside = (child: string, parent: string) => child.startsWith(parent + '/');
const declared = service.writablePaths.map(norm);
const covers = imagePaths.filter((p) => !declared.includes(p));
const all = [...declared, ...covers];
covers.forEach((p, j) => {
  const writable = declared.some((d) => inside(p, d)) || all.some((m) => inside(m, p));
  // volume `${nameBase}-${service.writablePaths.length + j}`:
  //   writable → emptyDir sizeLimit `${storageMiB ?? default}Mi`, mount { name, mountPath: p }
  //   else     → emptyDir sizeLimit '1Mi',                       mount { name, mountPath: p, readOnly: true }
});
```

Declared mounts keep their spelling and order. Covers follow them, in the provider's (sorted) order. Job services get covers too.

- [ ] **Step 1: Write the failing tests.** Add a helper `podWith(services, volumes: Record<string, string[]>)` that builds the map by image. Assert exact `volumeMounts` and `volumes` entries:
  - `a folder the admin declared is not mounted twice`: `writablePaths: ['/var/lib/postgresql/data/']`, image `['/var/lib/postgresql/data']` → one mount, spelled as declared, and one volume (Review Focus 2).
  - `an undeclared folder gets a read-only 1Mi cover`: Mongo with `writablePaths: ['/data/db']` and image `['/data/configdb', '/data/db']` → `{ name: 'svc-mongo-1', mountPath: '/data/configdb', readOnly: true }` and `{ name: 'svc-mongo-1', emptyDir: { sizeLimit: '1Mi' } }`.
  - `a folder inside a declared path gets a writable cover sized like the service`: `writablePaths: ['/var/lib/postgresql']`, `storageMiB: 512`, image `['/var/lib/postgresql/data']` → mount `svc-postgres-1` with no `readOnly` key, `sizeLimit: '512Mi'`.
  - `a folder holding a declared path is writable`: `writablePaths: ['/var/run/postgresql', '/var/lib/postgresql/data/pgdata']`, image `['/var/lib/postgresql']` → `svc-postgres-2`, writable, `'2048Mi'` (Review Focus 1).
  - `a folder holding another image folder is writable, the inner one read-only`: image `['/a', '/a/b']`, no declared paths.
  - `job services are covered too`.
  - `kafka-native: secrets and shared config read-only, data declared`: `writablePaths: ['/var/lib/kafka/data', '/tmp']`, image `['/etc/kafka/secrets', '/mnt/shared/config', '/var/lib/kafka/data']` → `svc-kafka-2` and `svc-kafka-3`, both read-only.
  - `names stay within 63 bytes and unique`: the 64-character service name from `:1160`, 16 declared paths and 16 image paths.
  - `two services on the same image both get covers` (Review Focus 5).
  - In `agent-sandbox.test.ts`, pass `serviceImageVolumes` with one extra path for the Postgres image. Assert the Sandbox resource's `svc-postgres` init container keeps the read-only cover mount. The existing `volumes` equality then covers the `emptyDir` (prod uses this backend).
- [ ] **Step 2: Run them and watch them fail.** `pnpm --filter @ax/sandbox-protocol build && pnpm --filter @ax/sandbox-k8s test pod-spec agent-sandbox`. Expected: the new cases FAIL.
- [ ] **Step 3: Implement the field, the rule and the comment rewrites.**
- [ ] **Step 4: Run and pass.** Same command. Expected: PASS, with every existing pod-spec test unchanged.
- [ ] **Step 5: Commit.** `feat(sandbox-k8s): cover the folders a service image marks as volumes (TASK-1275)`

### Task 4: sandbox-k8s reads the lists at open and fails closed [tier: sensitive] (needs security-checklist)

**Files:**
- Create: `packages/sandbox-k8s/src/image-volumes.ts`
- Modify: `packages/sandbox-k8s/src/open-session.ts`. A new step goes after step 1 (pod name and log, ~`:205`) and before step 2 (`session:create`). The buildPodSpec input (`:484-486`) passes the map next to `services`.
- Modify: `packages/sandbox-k8s/src/pod-spec.ts`. In `renderServiceSidecars`, a service whose image has no map entry (or no map at all) throws `Error("dev service '<name>' has no image volume list; refusing to render it uncovered")`.
- Modify: `packages/sandbox-k8s/src/plugin.ts:118-133`. Add an `optionalCalls` entry: `{ hook: 'sandbox:image-volumes', degradation: 'open-session REFUSES sessions with dev services: the folders their images mark as volumes cannot be read, so they cannot be covered' }`.
- Modify: `packages/sandbox-k8s/src/config.ts:362-370`. The `OPEN_SESSION_OVERHEAD_MS` comment also lists the image-settings read (at most 45 s, in parallel). The value doesn't change.
- Test: `open-session.test.ts`: a new describe, plus a default stub in the harness builders at `:62` and `~:1248`, so tests that pass their own `services` record keep it. Also `open-session-clock.test.ts:29-42` (the stub), `pod-spec.test.ts`, `packages/chat-orchestrator/src/__tests__/services-canary.test.ts:288, 328`, and `presets/k8s/src/__tests__/preset.test.ts` (~`:2666`).

**Interfaces:**
- Consumes: Task 1's `IMAGE_VOLUMES_HOOK`, `ImageVolumesInput`/`Output` and `SERVICE_DIAGNOSIS_REASONS.imageUnreadable`. Task 3's `serviceImageVolumes`.
- Produces:

```ts
/** One hook call per distinct image, in parallel. Throws PluginError 'service-sidecar-failed' (diagnosis: { service, reason }). */
export async function readServiceImageVolumes(
  bus: HookBus, ctx: AgentContext, services: readonly ServiceDescriptorParsed[], log: Logger,
): Promise<ReadonlyMap<string, readonly string[]>>;
```

The function names the first service, in declaration order, whose image failed (use `Promise.allSettled`). If `!bus.hasService(IMAGE_VOLUMES_HOOK)`, it names the first service and logs `service_image_volumes_unavailable`. Otherwise a failure logs `service_image_volumes_failed` with `{ service, image, err: message }`. Either way it throws:

```ts
new PluginError({
  code: 'service-sidecar-failed', plugin: '@ax/sandbox-k8s', hookName: 'sandbox:open-session',
  message: `dev service '${name}': its image's volume folders could not be read`,
  cause, // the hook's error, when there was one
  diagnosis: { service: name, reason: SERVICE_DIAGNOSIS_REASONS.imageUnreadable },
});
```

open-session calls it only when `input.services` is non-empty, so nothing (no session, no pod) exists yet when it throws.

- [ ] **Step 1: Write the failing tests.**
  - open-session, new describe `image volume folders (TASK-1275)`:
    - `reads each distinct service image once and covers its folders in the created pod`: two services on one image plus one on another. The stub sees exactly 2 calls, and `api.creates[0].body` has the covers (Review Focus 5).
    - `refuses the open before any pod when an image can't be read`: services `[redis (ok), postgres (stub throws)]`. Rejects with `code: 'service-sidecar-failed'` and `diagnosis: { service: 'postgres', reason: 'image settings unreadable' }`, and `api.creates` is empty.
    - `refuses the open when no provider is loaded`: the same rejection, naming the first service.
    - `does not ask when the session has no dev services`: the stub is never called.
  - pod-spec: a `noImageVolumes(services)` helper (`new Map(services.map((s) => [s.image, []]))`) goes into `podOf` (`:894-900`) and the direct service calls (~`:1103`, `:1119`, `:1151`, `:1169`, `:1881`). New: `refuses to render a service whose image has no volume list` (no map, and a map missing that image).
  - services-canary: pass a map for the reached services (Mongo → `['/data/configdb', '/data/db']`) and assert the Mongo sidecar's read-only cover at `/data/configdb`. This canary is where the cover path is reachable from (invariant 3).
  - preset: `sandbox-k8s optional-calls sandbox:image-volumes and @ax/connectors produces it (TASK-1275)`, in the pattern at `:620-631` and `:2666`.
- [ ] **Step 2: Run them and watch them fail.** `pnpm --filter @ax/sandbox-k8s test open-session pod-spec`. Expected: the new cases FAIL.
- [ ] **Step 3: Implement the function, the open-session step, the guard, the manifest entry and the comment.**
- [ ] **Step 4: Run and pass.**
  - `pnpm --filter @ax/sandbox-k8s test`: the whole package, since many files open sessions.
  - `pnpm --filter @ax/sandbox-k8s build && pnpm --filter @ax/chat-orchestrator test services-canary service-sets orchestrator`
  - `pnpm --filter @ax/preset-k8s test preset boot-graph`
  - Expected: PASS.
- [ ] **Step 5: Commit.** `feat(sandbox-k8s): read each service image's volume folders at open, refuse when unreadable (TASK-1275)`

### Task 5: Docs and changeset [tier: mechanical]

**Files:**
- Modify: `packages/sandbox-k8s/SECURITY.md:24`. Its last sentence becomes: "We do NOT set container `ephemeral-storage` requests/limits. Every dev-service `emptyDir` is sized (see "Dev-service sidecars"); flagged in "Known limits.""
- Modify: `packages/sandbox-k8s/SECURITY.md:107`. After "Miss one and the container dies at startup", add "— including a folder the image marks as a volume (see below)".
- Modify: `packages/sandbox-k8s/SECURITY.md`. Add a new subsection, `### Folders the image marks as volumes`, after "How to find the paths" (~`:118`). It covers, in the file's voice (direct, no jokes: it's a security claim):
  - What containerd does with a `VOLUME` and what we measured: 50 MB written into Postgres's data folder, unsized, and invisible to the kubelet.
  - That the host reads each image's settings by digest, through `sandbox:image-volumes`, answered by `@ax/connectors` with the pin button's guarded client, so this plugin gains no network reach.
  - The two cover kinds and when each applies (Postgres 18 as the writable example).
  - That an unreadable image refuses the session with "image settings unreadable".
  - What follows from that: service images must be public, on a public registry. The first open after a restart depends on the registry, and failures aren't remembered. A cover starts empty, so content the image keeps in a volume folder is hidden. We read the build for the host's CPU.
- Modify: `packages/sandbox-k8s/SECURITY.md:214`. Replace the "Only `/tmp` has a disk limit" bullet with "Disk limits are kubelet evictions." It states: `/tmp` is capped at 10 GiB; each dev-service folder at its `storageMiB` (default 2048 MiB); the tmpfs counts against memory; no container sets `ephemeral-storage`; the kubelet checks periodically, so a fast writer can overshoot before eviction; image volume folders are now covered (link the new subsection). It's still a noisy-neighbor knob, not an escape.
- Modify: `docs/plans/2026-11-12-sandbox-service-reach-design.md`. After the 2026-11-29 update line in §4.5 (`:309`), add: "*Update 2026-12-22 (TASK-1275):* on containerd, a folder an image marks as a volume was quietly writable and unsized. The host now reads each service image's volume folders from its registry when a sandbox opens, and the pod covers each undeclared one: read-only, or writable and sized when it sits inside or holds a declared path. A session whose image can't be read doesn't start."
- Modify: `deploy/charts/ax-next/templates/networkpolicies/agent-runtime-network.yaml:12`. This template comment lists what the host's "HTTPS (443), any destination" egress is for. Add "container registries (pinning dev-service images, and reading their settings at session open)". It's comment only, so nothing renders differently.
- Create: `.changeset/task-1275-image-volume-covers.md`, with frontmatter `'@ax/sandbox-protocol': patch`, `'@ax/connectors': patch` and `'@ax/sandbox-k8s': patch`, and one plain paragraph saying what the admin sees: covers, the refusal reason, and that service images must be public. The template is `.changeset/compose-importer-known-images.md`.

- [ ] **Step 1: Edit the three docs and the chart comment, and create the changeset.**
- [ ] **Step 2: Check.** `grep -n "have no size limit" packages/sandbox-k8s/SECURITY.md` should print nothing: it only matches the two stale sentences. Then `pnpm lint`.
- [ ] **Step 3: Commit.** `docs(sandbox-k8s): image volume folders, and service emptyDirs are sized (TASK-1275)`

### Finish

- [ ] **Full gate:** `pnpm build && pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`, then `pnpm lint`. Docker-backed suites need `DOCKER_HOST`. If a local run starves for container slots, rerun those packages one at a time and grep for `Test Files .* failed`.
- [ ] **PR description:** the boundary review above, the `security-checklist` note, and a "behavior changes" list. That list: a service that quietly wrote into an undeclared image volume now fails at startup with the "add <path>" advice; a service image on a private, IP, `localhost` or `.local`/`.internal` registry is refused at open; the first open of an image after a host restart needs its registry to answer.

## Cut (YAGNI)

- A presets/k8s composition test with real connectors and real sandbox-k8s. The shared zod contract, Task 2's bus test and Task 4's preset pin already prove both sides agree.
- A memory-canary `listServices` line, and a Dockerfile guard against `VOLUME` in the runner image (it declares none).
- A durable cache, in-flight coalescing, and a check at Save time.
- Better EROFS advice for a path under a read-only cover. The existing "add <path>" advice is already right.

## Follow-up cards (the builder files these; they're not part of this PR)

1. **Shared pool: a set of only `job` services goes to a standby.** It has no `restartPolicy: Always` init container, so `shared-pool.ts:179-181` sends it to a standby pod. That drops the jobs, their `emptyDir`s and `hostAliases`. `open-session.ts:545-548` computes `pooled`, but only uses it to decide on mount preparation.
2. **sandbox-subprocess compose posture.** Writable root, the image's own user, no capability drop, unsized tmpfs. Also the stale comments at `compose.ts:19-24` and `:344-345`.
3. **Optional: tell the admin at Save when a service image's settings can't be read.**
4. **The (walk).** If TASK-1241's follow-up walk card exists (stock postgres 17/18, redis and mongo through `restart_with_services` on kind), add TASK-1275 to its Depends on, plus a step that checks the covers: `/proc/mounts` in each sidecar, and a write to an undeclared volume folder failing with EROFS. Otherwise file it, and include kafka-native and the e2e stack.
