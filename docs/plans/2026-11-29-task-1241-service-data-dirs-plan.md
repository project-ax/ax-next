# TASK-1241: Services whose image owns its data folder (implementation plan)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A pasted compose file with stock Postgres, Redis, MongoDB or Kafka (native) imports with the folders those images write to, plus a Postgres `PGDATA` they can own. The editor says what it added, so the admin doesn't find out from a crash-looping sidecar.

**Architecture:** A small table of four well-known images lives in `@ax/skills-parser` (new `known-service-images.ts`). The pure `translateComposeToServices` applies it to each service that runs that image's own server, and returns what it added as a new `added` list. channel-web passes `added` through `applyComposeToForm`, and `LegacyConnectorEditDialog` shows it as one more `Notice`. Nothing changes in hooks, the wire, the descriptor schemas or the sidecar posture.

**Tech Stack:** TypeScript, zod 3, js-yaml 4 (already used), vitest, React + `@project-ax/ui` `Notice` (already used by this dialog).

**Spec:** the card (TASK-1241, from the TASK-1223 walk, `deploy/kind/walks/2026-11-24-TASK-1223/REPORT.md` row 2), and the design `docs/plans/2026-11-12-sandbox-service-reach-design.md` §4.2 and §4.5. Decisions are in `.claude/memory/decisions/2026-11-29-TASK-1241.md`.

## Premises, checked at ec2b90837 and with a local probe

The probe ran each image the way a sidecar runs it: `docker run --read-only --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges`, with every writable path a `--mount type=tmpfs,destination=<p>,tmpfs-mode=1777`. That gives a root-owned, world-writable folder, which is what an `emptyDir` is under the pod's `fsGroup: 1000` (root:1000, mode 2777). Plain `--tmpfs` is **not** a faithful stand-in: it copies the image folder's mode (755 for redis's `/data`).

| Claim | Verdict | Evidence |
|---|---|---|
| Sidecars run as uid 1000 on a read-only root, and each writable path is an `emptyDir` owned by root | True | `CONTAINER_SECURITY` (`sandbox-k8s/src/pod-spec.ts:250-257`). One `emptyDir` per path (`:426-433`). The pod already has `fsGroup: 1000` (`:1001`), which sets the **group** only, so the owner stays root. |
| Postgres's initdb can't chmod its data folder, and a `PGDATA` subfolder fixes it | True, reproduced | With the data folder as the mount root: `initdb: error: could not change permissions of directory "/var/lib/postgresql/data": Operation not permitted`. With `PGDATA=/var/lib/postgresql/data/pgdata`, the server is ready on `postgres:16-alpine`, `17`, `17-alpine` and `18`, and `PGDATA` comes out `drwx------ 1000 1000`. |
| Postgres also needs its socket folder | True, reproduced | Without a writable `/var/run/postgresql`: `FATAL: could not create lock file "/var/run/postgresql/.s.PGSQL.5432.lock": Read-only file system`. A mount at `/var/run/postgresql` works through the image's `/var/run → /run` symlink, on Debian and Alpine alike. |
| Not in the card: Postgres 18 | New trap | `postgres:18` with a writable `/var/lib/postgresql/data` and `PGDATA` left at its default refuses: `Error: in 18+, these Docker images are configured to store database data in a…`. The 18 entrypoint runs that check only when `PGDATA` is exactly `/var/lib/postgresql/18/docker` (upstream `docker_setup_env`). So an explicit `PGDATA` works on every version. |
| Redis needs `/data` | True, and silent | Without it, Redis starts and answers `PONG`, but every save fails: `Failed opening the temp RDB file temp-1.rdb (in server root dir /data) for saving: Permission denied`. After the first failed background save it refuses writes (`stop-writes-on-bgsave-error` defaults to on). The container never crashes, so the TASK-160 diagnosis can't see this one. With a root-owned 1777 `/data`, `SAVE` is `OK`. |
| "The importer gives every service only /tmp" | Mostly | Named-volume and tmpfs targets do become writable (`compose-translate.ts:647`). Since TASK-1235, a data bind like `./pgdata:/var/lib/postgresql/data` is dropped, so that postgres gets only `/tmp`. The TASK-1235 test at `compose-translate.test.ts:794` hands that case to this card. |
| Option 3, "set fsGroup / ownership" | Already set, and it doesn't help | `fsGroup` can't make uid 1000 the owner. Only a uid-0 `CAP_CHOWN` init container can, the way `buildUserFilesChownInit` (`pod-spec.ts:533-560`) does for NFS. It would still leave the socket folder unsolved. See Approaches. |

**What made option 3 look plausible.** The comments at `pod-spec.ts:946-949` and `:996-1000` say `fsGroup` makes the service `emptyDir`s "owned by gid 1000 and writable". That's true, but they don't say the owner stays root. `packages/sandbox-k8s/SECURITY.md` and the design §4.5 teach one fix for every startup failure: add the path it names. That can't fix a failure on a folder that is already writable. Task 4 corrects those lines. Two more stale lines sit in the same SECURITY.md section: `:111` calls each path a "`tmpfs` mount", but it's a disk `emptyDir`. `:115` says TASK-160 "will" make failures self-diagnosing, but it shipped.

## Approaches

1. **The importer knows four images (chosen).** This needs no new privilege, and it fixes the path admins actually use: SECURITY.md says authors usually bring a compose file. The fix the card's walk proved (a `PGDATA` subfolder) is the one every version of the image accepts. The admin sees every addition and can edit it before Save, and the approval wall still decides which images run.
2. **A root `CAP_CHOWN` init container per services pod (rejected).** It would make every mount root owned by 1000, so any image could chmod it. But it adds a uid-0 container to every services pod (invariant 5). It still leaves Postgres's socket folder and Redis's `/data` to be discovered by crashing. The subprocess backend would need the same change. And chown on an `emptyDir` under gVisor is unproven (the NFS precedent only covers NFS). The design also says "We don't relax that per image" (§4.5).
3. **A Postgres "Start from an example" chip (cut).** It helps only the chip path, and the TASK-159 bar for a starter is a digest proven on a real cluster. Paste covers the same case: four lines of compose (`image: postgres:17` plus a password) import with everything, and the editor pins the digest.

## Global Constraints

- No change to hooks, the wire, `ServiceDescriptorSchema` or its two hand-kept copies (`connectors/src/types.ts`, `sandbox-protocol/src/schemas.ts`), `@ax/validator-service`, or the sidecar posture. No new dependency, and no init container.
- A writable path the importer adds comes only from the constant table. A host bind's source never becomes a writable path (the `never imports host bind mounts as writable paths` test stays exactly as it is).
- Known images only, matched on the normalized Docker Hub repository: `postgres`, `redis`, `mongo`, `apache/kafka-native`. No other registry, mirror or derivative.
- A known image never turns an importable service into a refused one. Its additions go in all or nothing: they must fit under 16 writable paths, `/tmp` included, and 32 env entries.
- Untrusted strings are bounded before any work: an image ref longer than 255 characters matches nothing, and a `PGDATA` longer than 2048 characters (`ENV_VAL_LEN_MAX`) leaves the service untouched. Use no regex on an unbounded string.
- `KNOWN_SERVICE_IMAGES`, `fitKnownImage`, `dockerHubRepo`, `WRITABLE_PATHS_MAX`, `ENV_MAX` and `ENV_VAL_LEN_MAX` stay inside `@ax/skills-parser`, the way `WritablePathSchema` does. Only the type `ComposeAddition` goes in `src/index.ts`.
- `/tmp` keeps coming last and is never listed as an addition: every service gets it.
- Test commands: `pnpm --filter @ax/skills-parser test known-service-images compose-translate` and `pnpm --filter @ax/channel-web test connector-form ConnectorEditDialog`. `--filter` goes before the script name. channel-web loads `@ax/skills-parser` from `dist`, so run `pnpm --filter @ax/skills-parser build` before the channel-web tests.
- Not ours: TASK-1270 (the digest regex, merge-key amplification) and TASK-1271 (importer polish). If either merges first, rebase onto it and keep its changes.

## Review Focus

1. **A `postgres:18` or bare `postgres` (latest) file that mounts the ≤17 folder (`pgdata:/var/lib/postgresql/data`).** It must get an explicit `PGDATA`, or 18's entrypoint refuses to start. Task 2's named-volume test uses `postgres:18`.
2. **A database image used as a client or router** (a `psql` job, `mongosh`, `redis-cli`, a `mongos` router, a `bash -c` entrypoint). Expected: nothing added. Task 1's server test covers this.
3. **A known name on another registry** (`ghcr.io/acme/postgres`, `mirror.gcr.io/library/postgres`, `localhost:5000/postgres`). Expected: nothing added, because we only know Docker Hub's official builds. Task 1's ref test covers this.
4. **A service already at a cap** (15 paths plus `/tmp`, or 32 env entries). Expected: it imports as before, with nothing added. Tasks 1 and 2 cover this.
5. **The design's sharded stack** (`__tests__/fixtures/sharded-stack.compose.yml`: a config server on `/data/configdb`, a shard on `/data/db`, a `mongos` router, client jobs, redis on `/data`). Expected: it imports exactly as before, with `added` empty. Task 2 covers this.

---

### Task 1: The table of known images and the fit [tier: sensitive] (needs security-checklist, with Task 2)

**Files:**
- Create `packages/skills-parser/src/known-service-images.ts`.
- Modify `packages/skills-parser/src/service-descriptor.ts:39-43`: export `ENV_MAX`, `ENV_VAL_LEN_MAX` and `WRITABLE_PATHS_MAX` within the package (not from `index.ts`), using the same doc-comment wording as `WritablePathSchema`.
- Test: create `packages/skills-parser/src/__tests__/known-service-images.test.ts`.

**Interfaces (Produces):**

```ts
export interface KnownServiceImage {
  /** Normalized Docker Hub repositories (see dockerHubRepo). */
  repos: readonly string[];
  /** argv[0] basenames that run the image's own server. [] means only its default command counts. */
  servers: readonly string[];
  /** Folders its server writes. `unlessAnyUnder`: skip this one when the file already declares a writable path at or under that folder. */
  paths: ReadonlyArray<{ path: string; unlessAnyUnder?: string }>;
  /** Postgres only: the data folder to add, and the PGDATA subfolder inside it. */
  pgdata?: { dataPath: string; value: string };
  /** One plain sentence for the admin. */
  why: string;
}
export const KNOWN_SERVICE_IMAGES: readonly KnownServiceImage[];

/** `postgres:17` → `postgres`, `docker.io/library/redis@sha256:…` → `redis`. Undefined for another registry, '' or a ref over 255 chars. */
export function dockerHubRepo(image: string): string | undefined;

export interface KnownImageInput {
  image: string;                         // as written in the file, before any pin
  isJob: boolean;
  command?: readonly string[];           // coerceArgv's argv
  entrypoint?: readonly string[];
  writablePaths: readonly string[];      // the file's own (readMounts' `writable`), without /tmp
  env: Readonly<Record<string, string>>;
}
export interface KnownImageFit {
  /** Paths to add after the file's own and before /tmp, in this order. [] when nothing applies. */
  add: string[];
  /** The env to use: the input object itself when nothing changed. */
  env: Record<string, string>;
  /** Present only when something was added or changed. */
  addition?: { writablePaths: string[]; env?: Record<string, string>; why: string };
}
export function fitKnownImage(input: KnownImageInput): KnownImageFit;
```

**The table (exact values):**

| repos | servers | paths | pgdata |
|---|---|---|---|
| `postgres` | `postgres` | `/var/run/postgresql` | `{ dataPath: '/var/lib/postgresql/data', value: '/var/lib/postgresql/data/pgdata' }` |
| `redis` | `redis-server` | `/data` | — |
| `mongo` | `mongod` | `{ path: '/data/db', unlessAnyUnder: '/data' }` | — |
| `apache/kafka-native` | (none) | `/var/lib/kafka/data`, `/opt/kafka/config`, `/opt/kafka/logs`, `/mnt/shared/config` | — |

Draft `why` copy (use the CLAUDE.md voice; the builder may polish it):
- postgres: "Postgres keeps its data and its socket here. It has to own its data folder, so the data goes in a subfolder it creates (PGDATA)."
- redis: "Redis saves its data to /data. Without it, saving fails and Redis stops taking writes."
- mongo: "MongoDB keeps its data in /data/db."
- kafka-native: "Kafka writes its data, settings and logs to these folders."

**The rules `fitKnownImage` follows.** These are decisions; the tests pin each one.
1. **Look up the image.** `dockerHubRepo` strips everything from the first `@`. If the ref still has more than one `/`-separated component, a first component containing `.` or `:`, or equal to `localhost`, is a registry host. So `postgres:17` is a repo with a tag, while `localhost:5000/postgres` names a host. Only `docker.io`, `index.docker.io` and `registry-1.docker.io` count, compared lowercase; any other host means no match. The tag comes off the last component, and a leading `library/` is dropped. Use plain string operations, no regex, so the cost stays linear.
2. **It applies only when the service runs the image's own server.** That means it's not a job, there's no `entrypoint`, and `command` is absent, starts with `-` (flags the entrypoint hands to the server), or its first word's basename is in `servers`.
3. **A path is "already there"** when the file's own list has it or a folder above it. Ignore trailing `/` when comparing. A path with `unlessAnyUnder` is skipped when any of the file's paths is at or under that folder.
4. **PGDATA.** Read it as unset when it's missing or empty. If its value is longer than 2048 characters, return no fit at all. If PGDATA sits strictly under one of the file's paths (equal doesn't count), keep it. Otherwise set it to `pgdata.value`, and put `pgdata.dataPath` first in `add` unless it's already there. Report `env` only when the value actually changed.
   *Amended after review:* the rule as built also counts the implicit `/tmp`, never leaves PGDATA on a writable folder or above one, and goes one `/pgdata` deeper while a writable folder is at or under it. A mount strictly *below* the usual PGDATA (a pg_wal volume) still yields a PGDATA postgres can't create; that case was already broken in stock Docker and is a follow-up. See the amended row in the decisions shard.
5. **All or nothing.** If `add` doesn't fit within `WRITABLE_PATHS_MAX` (counting the file's distinct paths plus `/tmp`), or setting PGDATA would push a 32-entry env past `ENV_MAX`, return no fit: `add: []`, the input `env`, and no `addition`.

- [ ] **Step 1: Write the failing tests** in `known-service-images.test.ts`. Use `const base = { isJob: false, writablePaths: [] as string[], env: {} as Record<string, string> }` and `const PG = { PGDATA: '/var/lib/postgresql/data/pgdata' }`.
  - `dockerHubRepo reads every Docker Hub spelling`, using `it.each`: `postgres`, `postgres:17-alpine`, `library/postgres:16`, `docker.io/library/postgres@sha256:${'a'.repeat(64)}`, `docker.io/postgres:17`, `index.docker.io/library/postgres`, `registry-1.docker.io/library/postgres:18` and `postgres:17@sha256:${'a'.repeat(64)}` all return `'postgres'`. `apache/kafka-native:3.9.0` returns `'apache/kafka-native'`.
  - `dockerHubRepo knows no other registry`: `ghcr.io/acme/postgres:17`, `mirror.gcr.io/library/postgres`, `localhost:5000/postgres`, `''` and `'postgres:' + '1'.repeat(250)` all return `undefined`.
  - `postgres with nothing declared gets its data folder, its socket folder and PGDATA`: `fitKnownImage({ ...base, image: 'postgres:17', env: { POSTGRES_PASSWORD: 'x' } })` returns `add` `['/var/lib/postgresql/data', '/var/run/postgresql']`, `env` `{ POSTGRES_PASSWORD: 'x', ...PG }`, and `addition` `{ writablePaths: ['/var/lib/postgresql/data', '/var/run/postgresql'], env: PG, why: expect.any(String) }`.
  - `postgres with its data folder declared gets only the socket folder and PGDATA`: with `writablePaths: ['/var/lib/postgresql/data']`, `add` is `['/var/run/postgresql']` and `env` is `PG`. The same holds for `['/var/lib/postgresql/data/']` (trailing slash) and for `['/var/lib/postgresql']` (the 18 layout, a folder above).
  - `keeps a PGDATA that already sits inside a writable folder`: `writablePaths: ['/var/lib/postgresql/data']` with `env: { PGDATA: '/var/lib/postgresql/data/pgdata' }` gives `add` `['/var/run/postgresql']`, the input `env` itself (`toBe`), and `addition` with no `env` key.
  - `moves a PGDATA that is the writable folder itself, or outside any`: `writablePaths: ['/data/postgres']` with `env: { PGDATA: '/data/postgres' }` gives `add` `['/var/lib/postgresql/data', '/var/run/postgresql']` and `env` `PG`. `env: { PGDATA: '/srv/pg' }` with no paths gives the same.
  - `applies only when the service runs the image's own server`:
    - For postgres, `command` of `undefined`, `['postgres', '-c', 'fsync=off']`, `['-c', 'fsync=off']` and `['/usr/lib/postgresql/17/bin/postgres']` each give a non-empty `add`.
    - `command: ['psql', '-h', 'db']`, `entrypoint: ['/bin/sh', '-c']` and `isJob: true` each give `addition` `undefined`.
    - `mongo:7` with `command: ['mongos', '--configdb', 'cfg/c:27019']` gives `undefined`.
  - `redis gets /data unless it has it`: `redis:7` gives `add` `['/data']`, and so does `command: ['redis-server', '--appendonly', 'yes']`. `writablePaths: ['/data']` gives `addition` `undefined`.
  - `mongo gets /data/db unless the file already keeps data under /data`: `mongo:7` gives `['/data/db']`. `mongo:4.4` with `command: ['mongod', '--configsvr']` and `writablePaths: ['/data/configdb']` gives `undefined`.
  - `kafka-native gets its four folders`: `apache/kafka-native:3.9.0` gives `add` `['/var/lib/kafka/data', '/opt/kafka/config', '/opt/kafka/logs', '/mnt/shared/config']`.
  - `images we don't know get nothing`: `pgvector/pgvector:pg17`, `bitnami/postgresql:17`, `apache/kafka:3.9.0`, `example/kafka:latest`, `node:20` and `ghcr.io/acme/postgres:17` each give `add` `[]`, `addition` `undefined`, and `env` `toBe` the input object.
  - `adds all or nothing, within 16 paths and 32 env entries`. Let `full` be `/s0`…`/s14` (15 paths, so 16 with `/tmp`).
    - postgres with `full` gives `undefined`, and so does postgres with `full.slice(0, 14)` (room for one path, but it needs two).
    - redis with `full.slice(0, 14)` gives `add` `['/data']`.
    - postgres with `['/var/lib/postgresql/data', '/var/run/postgresql']` and 32 env entries (`K0`…`K31`) gives `undefined`.
  - `leaves an over-long PGDATA alone`: `env: { PGDATA: '/' + 'x'.repeat(2048) }` gives `addition` `undefined`. Also, `env: { PGDATA: '/'.repeat(1_000_000) }` returns in under 2000 ms. A linear implementation takes about 1 ms; a backtracking trim would take minutes.
  - `every path in the table is one the descriptor accepts`: every `paths[].path` and every `pgdata.dataPath` passes `WritablePathSchema.safeParse`, and every `pgdata.value` sits strictly under its `dataPath`.
- [ ] **Step 2: Run them and expect them to fail.** `pnpm --filter @ax/skills-parser test known-service-images` fails because the module doesn't exist.
- [ ] **Step 3: Implement** the module and the three exports from the interfaces and rules above. The module imports only from `./service-descriptor.js`. Its header comment says what it is: what four well-known images write under the sandbox's locked posture. Say plainly that it is not an allowlist: the approval wall decides which images run, and the TASK-159 starters keep their own proven descriptors.
- [ ] **Step 4: Run them and expect them to pass**, and run `pnpm --filter @ax/skills-parser build` (tsc).
- [ ] **Step 5: Commit** with the message `feat(skills-parser): what four well-known service images write under a read-only root`

### Task 2: The importer adds them and says so [tier: sensitive] (needs security-checklist, with Task 1)

**Files:**
- Modify `packages/skills-parser/src/compose-translate.ts`:
  - the header's allow-list paragraph (`:15-48`)
  - `ComposeTranslateResult` (`:95-112`), plus the new `ComposeAddition` type
  - the per-service block (`:644-690`)
  - the `entries` type (`:531`)
  - the final assembly (`:761-774`)
- Modify `packages/skills-parser/src/index.ts:27-33`: add `ComposeAddition` to the type exports.
- Test `packages/skills-parser/src/__tests__/compose-translate.test.ts`.

**Interfaces:**
- Consumes `fitKnownImage` and `KnownImageFit` (Task 1).
- Produces, exported from `compose-translate.ts` and `index.ts`:

```ts
/** What the importer added to one service because its image is one it knows:
 *  folders the server writes, and env it needs under the sandbox's locked posture. */
export interface ComposeAddition {
  service: string;
  /** Writable paths added, in order. /tmp is never listed: every service gets it. */
  writablePaths: string[];
  /** Env values the importer set (today only PGDATA). Absent when none. */
  env?: Record<string, string>;
  /** One plain sentence for the admin. */
  why: string;
}
```

- The `ok: true` result gains `added: ComposeAddition[]`. It's always present (`[]` when there's nothing), in start order (the same order as `services`), and only for services that import: a saved service or a pin-only `invalid[].draft`. Never for an alias, an app service or a refused one.

- [ ] **Step 1: Write the failing tests** in a new `describe('translateComposeToServices: known service images (TASK-1241)')`:
  - `a plain postgres gets its folders and PGDATA, and says so`. `db` uses `${PINNED}` with `environment: { POSTGRES_PASSWORD: secret }`:
    - `writablePaths` is `['/var/lib/postgresql/data', '/var/run/postgresql', '/tmp']`.
    - `env` is `{ POSTGRES_PASSWORD: 'secret', PGDATA: '/var/lib/postgresql/data/pgdata' }`.
    - `r.added` is `[{ service: 'db', writablePaths: ['/var/lib/postgresql/data', '/var/run/postgresql'], env: { PGDATA: '/var/lib/postgresql/data/pgdata' }, why: expect.any(String) }]`.
  - `a postgres 18 tag with the old named volume gets an explicit PGDATA` (Review Focus 1). `db` uses `image: postgres:18` and `volumes: ["pgdata:/var/lib/postgresql/data"]`:
    - `r.invalid[0].draft` has `writablePaths` `['/var/lib/postgresql/data', '/var/run/postgresql', '/tmp']` and `env.PGDATA` `'/var/lib/postgresql/data/pgdata'`.
    - `r.added[0].writablePaths` is `['/var/run/postgresql']`.
  - `additions are reported in start order, only for services that import`:
    - Declare `pg` (`${PINNED}`, `depends_on: [cache]`), then `cache` (`${PINNED_REDIS}`), then `Bad` (`${PINNED}`; the descriptor refuses the name).
    - `r.added.map((a) => a.service)` is `['cache', 'pg']`: start order, not declaration order, and no `Bad`.
    - `r.added[0]` is `{ service: 'cache', writablePaths: ['/data'], why: expect.any(String) }`.
  - `an alias adds nothing of its own`: with `a: &a { image: ${PINNED} }` and `b: *a`, `r.added.map((x) => x.service)` is `['a']`.
  - `a postgres at the path cap still imports, with nothing added` (Review Focus 4): 15 tmpfs paths `/s0`…`/s14` on `${PINNED}` → `r.services[0].writablePaths` has length 16, there's no `PGDATA` in `env`, and `r.added` is `[]`.
  - In the existing `sharded stack` describe, add `the design's stack imports exactly as before: nothing added` (Review Focus 5): `expect(e2e().added).toEqual([])`. Don't edit that describe's existing `writablePaths` assertions (`:325-328`). Their staying green is part of the proof.
- [ ] **Step 2: Run them and expect them to fail**: `added` is undefined, and the postgres paths are just `['/tmp']`.
- [ ] **Step 3: Implement.**
  - Call `fitKnownImage({ image, isJob, command: command.argv, entrypoint: entrypoint.argv, writablePaths: mounts.writable, env })`. Place the call after both `coerceArgv` calls and their early `continue`, and before `ServiceDescriptorSchema.safeParse(candidate)`. Use `image` as written, never the placeholder-digest one.
  - Then set `candidate.writablePaths = [...new Set([...mounts.writable, ...fit.add, '/tmp'])]` and `candidate.env = fit.env`.
  - Carry `{ service: name, ...fit.addition }` on the entry. Build `added` from `kept` after the sort, so it comes out in start order.
  - Don't run `WritablePathSchema` over the table's paths per service. They're constants, and Task 1's test checks them once. TASK-1235 measured per-entry zod parses at 6–13× slower with aliases. The file's own paths keep going through the existing per-translation `isSafePath` cache (`:549-556`), unchanged.
  - Add one sentence to the header's allow-list paragraph: for four well-known images the importer also adds the folders their server writes, and Postgres's `PGDATA` (`known-service-images.ts`), and reports them in `added`.
- [ ] **Step 4: Update the existing tests the change touches.** Run the file first to see them.
  - The rule: where a test uses `PINNED` or `PINNED_REDIS` only as "some image", switch that service to `x@sha256:${'a'.repeat(64)}`. Where the database is the point, assert what it now gets. Never loosen an assertion to `objectContaining` to make it pass.
  - `maps a clean digest-pinned service to a descriptor` (`:12-34`): keep `PINNED`, and expect `env` `{ POSTGRES_PASSWORD: 'secret', PGDATA: '/var/lib/postgresql/data/pgdata' }`.
  - `coerces an environment ARRAY (KEY=val) and a MAP to the same env record` (`:124-145`): switch both services to the neutral image. Its subject is env coercion.
  - `a data folder or a hidden-name bind is not your app` (`:771-796`):
    - Keep `db` (`PINNED`) and `cache` (`PINNED_REDIS`), and switch `web` to the neutral image.
    - Expect `[['/var/lib/postgresql/data', '/var/run/postgresql', '/tmp'], ['/data', '/tmp'], ['/tmp']]`.
    - Replace the comment "known data paths are TASK-1241" with: the binds themselves never cross; the database's own data folder comes from the known-image list, and it starts empty.
  - Any other failure: apply the rule and name the test in the PR.
- [ ] **Step 5: Run the package's whole suite and the build, and expect them to pass**: `pnpm --filter @ax/skills-parser test && pnpm --filter @ax/skills-parser build`. The parse-count test (`checks each distinct writable path once…`, `:697`) and the alias timing tests must stay green unchanged.
- [ ] **Step 6: Commit** with the message `feat(skills-parser): the compose importer adds the folders known images write, and says so`

### Task 3: The editor says what it added [tier: integration]

**Files:**
- Modify `packages/channel-web/src/lib/connector-form.ts`:
  - the import of `@ax/skills-parser` types (`:33-40`)
  - `ApplyComposeResult` (`:649-657`) and `applyComposeToForm` (`:666-689`)
  - the stale comment under `STARTER_SERVICE_EXAMPLES` (`:637-641`)
- Modify `packages/channel-web/src/components/settings/LegacyConnectorEditDialog.tsx`:
  - the type import (`:39`) and the `ServicesSection` doc comment (`:195-202`)
  - the state next to `drops` (`:221`), and `translate`, which sets and clears it alongside `drops` (`:266`, `:286`)
  - a new `Notice` placed just before the drops notice (`:446`)
- Tests: `packages/channel-web/src/lib/__tests__/connector-form.test.ts` and `packages/channel-web/src/components/settings/__tests__/ConnectorEditDialog.test.tsx`.

**Interfaces:**
- Consumes `ComposeAddition` and the result's `added` (Task 2).
- Produces: the `ok: true` branch of `ApplyComposeResult` gains `added: ComposeAddition[]`, passed through as `r.added`.

**The notice.** Invoke the `shadcn` skill (CLAUDE.md, UI work) and the `ux-design` skill for the copy. Compose the existing `Notice` from `@project-ax/ui` (`tone="info"`), with the same list markup as the drops notice (`list-disc pl-5`, `font-mono` spans, `text-muted-foreground` for the `why`). No new primitives, no arbitrary Tailwind values, no `style` prop. Draft copy:
- Title: "We added folders these services need".
- Intro: "Services run on a read-only disk here, so every folder a service writes to has to be listed. We know what these images need, so we added it. Each folder starts empty and goes away with the sandbox."
- One item per addition: the service name, then its paths, then `KEY=value` for each env entry, then the `why` in muted text.

- [ ] **Step 1: Write and update the failing tests.**
  - In `connector-form.test.ts`, update `applyComposeToForm populates service rows from a clean pinned compose` (`:536-560`):
    - `env` becomes `{ POSTGRES_PASSWORD: 'secret', PGDATA: '/var/lib/postgresql/data/pgdata' }`.
    - Add `writablePaths: ['/var/lib/postgresql/data', '/var/run/postgresql', '/tmp']`.
    - Add `expect(result.added).toEqual([expect.objectContaining({ service: 'db', env: { PGDATA: '/var/lib/postgresql/data/pgdata' } })])`.
  - Also in `connector-form.test.ts`, add `every starter example already declares what the importer knows it needs`. For each `STARTER_SERVICE_EXAMPLES` entry, build `services:\n  s:\n    image: "${ex.service.image}"\n    tmpfs: ${JSON.stringify(ex.service.writablePaths)}\n`, run it through `applyComposeToForm(emptyConnectorForm(), yaml)`, and expect `ok` and `added` `[]`. This is the drift guard between the two places that know Mongo's and Kafka's folders (invariant 4).
  - In `ConnectorEditDialog.test.tsx`, update the save test (around `:680-697`, the one that pastes `image: ${PINNED}` with port 5432). The saved `capabilities.services[0]` now carries `env: { PGDATA: '/var/lib/postgresql/data/pgdata' }` and `writablePaths: ['/var/lib/postgresql/data', '/var/run/postgresql', '/tmp']`. This pins that what the importer adds reaches the saved connector.
  - Also in `ConnectorEditDialog.test.tsx`, add two tests, modeled on `pasting a compose with a host mount shows the "we removed these" drop notice` (`:445`):
    - `pasting a postgres compose shows what we added`: the title is present, and `/var/run/postgresql` and `PGDATA=/var/lib/postgresql/data/pgdata` appear inside the notice. Scope the query to the notice, because the inputs echo the same values.
    - `a compose with no known image shows no added notice`: `queryByText(/we added folders/i)` is null for an `x@sha256:…` image.
- [ ] **Step 2: Build the parser, then run the tests and expect them to fail**: `pnpm --filter @ax/skills-parser build && pnpm --filter @ax/channel-web test connector-form ConnectorEditDialog`.
- [ ] **Step 3: Implement** the pass-through, the state and the notice. Rewrite the stale comment at `connector-form.ts:637-641`: Postgres and Redis now come in through the Compose paste, where the importer adds their folders (TASK-1241). A starter chip still needs a digest proven on a real cluster.
- [ ] **Step 4: Run the tests, the typecheck and the lint, and expect them to pass**:
  - `pnpm --filter @ax/channel-web test connector-form ConnectorEditDialog ConnectorsTab`. `ConnectorsTab.new-connector.test.tsx` also pastes compose files; fix any of its failures by Task 2's rule.
  - channel-web's typecheck. It includes test files, unlike the other packages; see the memory note "tsc excludes test files — EXCEPT channel-web".
  - `pnpm lint`. The UI suppressions ratchet must not rise.
- [ ] **Step 5: Commit** with the message `feat(channel-web): the connector editor lists the folders it added for known service images`

### Task 4: The ownership trap, the stale lines, and the changeset [tier: mechanical]

**Files:**
- Modify `packages/sandbox-k8s/SECURITY.md`, section "Dev-service sidecars: declare every writable path" (`:101-140`).
- Modify `deploy/charts/ax-next/SECURITY.md:298-314`.
- Modify `docs/plans/2026-11-12-sandbox-service-reach-design.md` §4.5 (`:300-307`).
- Modify `packages/sandbox-k8s/src/pod-spec.ts:946-949` and `:996-1000`. Comments only; no code changes.
- Create `.changeset/compose-importer-known-images.md`.

- [ ] **Step 1: `packages/sandbox-k8s/SECURITY.md`.** Four edits, all in the CLAUDE.md voice:
  1. `:111`: each path is its own size-capped disk `emptyDir` (the service's `storageMiB`, or the chart default), not a `tmpfs` mount. It's still per-pod and ephemeral.
  2. `:115`: TASK-160 shipped. A sidecar that crashes on startup now names the service and the path in the turn's error (TASK-160, TASK-1240), so step 2 becomes "read the error (or the sidecar's log)".
  3. Add a gotcha to "The usual suspects":
     - **A service that wants to own its data folder.** A writable folder's root belongs to root. The pod's `fsGroup: 1000` makes it group-owned and writable, but not owned.
     - A service can create anything inside it, but it can't `chmod` or `chown` the folder itself.
     - Postgres's initdb is the classic case: quote the `Operation not permitted` line from the Premises table.
     - Adding the path again can't help, because it's already writable. Point the image at a subfolder it creates: `PGDATA=/var/lib/postgresql/data/pgdata`. Postgres also needs `/var/run/postgresql` for its socket.
  4. Before "Proven starter examples", add one paragraph: the Compose paste knows four images (`postgres`, `redis`, `mongo`, `apache/kafka-native`). It adds the folders they write, sets Postgres's `PGDATA`, and lists what it added. Point to `KNOWN_SERVICE_IMAGES` in `packages/skills-parser/src/known-service-images.ts`, and say it's a convenience, not an allowlist.
- [ ] **Step 2: The chart note** (`deploy/charts/ax-next/SECURITY.md:305-307`). After "Miss one and the sidecar dies at startup…", add one sentence: an image that wants to own its data folder (Postgres) needs a subfolder instead, and the Compose paste sets that up for the few images it knows.
- [ ] **Step 3: The design §4.5.** Add a dated line after `:307` ("The walk (§10) finds the rest…"): *Update 2026-11-29 (TASK-1241):* the importer also adds the folders four well-known images write and sets Postgres's `PGDATA` to a subfolder. A writable path's root is owned by root, so an image that chmods its data folder can't use the root itself. Leave the original sentence as it is.
- [ ] **Step 4: The two `fsGroup` comments in `pod-spec.ts`.** Add the missing half to each: `fsGroup` sets the group only. The mount's root stays owned by root, so a service can't `chmod`/`chown` it, and an image that insists on owning its data folder needs a subfolder (Postgres's `PGDATA`, TASK-1241). Don't change any code. `pnpm --filter @ax/sandbox-k8s build` must still pass.
- [ ] **Step 5: The changeset** `.changeset/compose-importer-known-images.md` bumps `'@ax/skills-parser': patch` and `'@ax/channel-web': patch`. The summary says three things in the CLAUDE.md voice:
  - Pasting a compose file with Postgres, Redis, MongoDB or Kafka (native) brings in the folders they write, and the editor says what it added.
  - Postgres gets `PGDATA` in a subfolder, because it has to own its data folder.
  - A service saved before this change keeps its old settings: paste the file again to pick this up.
- [ ] **Step 6: Commit** with the message `docs: a writable folder's root belongs to root; the importer handles four known images (TASK-1241)`

## Finish (builder, after Task 4)

- Run `pnpm build`, then `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`, then `pnpm lint`.
- Run `security-checklist` once for Tasks 1 and 2. The importer turns untrusted pasted text into sandbox writable mounts and env.
  - **Sandbox escape:** every added path is a constant from the table, checked again by the descriptor schema and its two copies. Each one is the service's own empty, size-capped folder. No bind source crosses, no privilege is added, and `PGDATA` reaches only that sidecar (I5).
  - **Denial of service:** the image is bounded at 255 characters and `PGDATA` at 2048 before any work. The fit runs once per first-read mapping, so aliases never reach it, and it's linear in the service's own paths.
  - **Prompt injection:** N/A, because no model reads any of this. `why` is a constant, and `added` echoes nothing from the paste except the service name, which the drops already show.
  - **Supply chain:** N/A, because nothing new is installed.
- No boundary review: no hook, IPC action or subscriber payload changes. `ComposeAddition` is a function result inside the importer's own package and its one UI caller.

## Follow-ups (file these as cards, not part of this PR)

1. **The diagnosis gives advice that can't help for an ownership failure.** `extractWritablePathFromLog` (`sandbox-protocol/src/service-diagnosis.ts:106-107`) matches only `EROFS`/read-only and `EACCES`/permission denied. Postgres's `could not change permissions … Operation not permitted` falls through to "If it needs to write to a directory, add that path to the service's writablePaths", but the path is already writable. Recognize `EPERM` / "Operation not permitted" and say "point it at a subfolder". This matters most for images outside the table.
2. **Postgres derivatives.** `pgvector/pgvector`, `postgis/postgis` and `timescale/timescaledb` are built `FROM postgres` with the same entrypoint. Add them to the table after the same probe.
3. **JVM `apache/kafka` can't start on a read-only root.** It writes its class-data archive into `/opt/kafka`. The importer could say "use `apache/kafka-native`" at import. *Correction 2026-12-23 (TASK-1277): wrong. The JVM image's class-data archives are built into the image and only read, and 3.7.0 through 4.3.1 start under the posture with kafka-native's folders. The importer now treats `apache/kafka` like `apache/kafka-native`.*
4. **A bare `pg_isready` healthcheck fails as uid 1000.** There's no passwd entry, so it prints "no attempt" and exits 3, and a service whose compose says `test: ["CMD", "pg_isready"]` never becomes ready. `pg_isready -U postgres` works (probed).
5. **Image-declared `VOLUME`s may be writable, unsized folders on a read-only root (security).** In Docker, `postgres:17` with no data mount still initialized into its anonymous `/var/lib/postgresql/data` volume. If containerd does the same on kind/GKE (CRI image volumes; `ignore_image_defined_volumes` defaults to false), a sidecar can write to folders that are neither declared nor size-capped (I5). Check on kind first.
6. **(walk)** On kind, import a compose with stock `postgres:17`, `postgres:18`, `redis:7` and `mongo:7`, all with no volumes. Run `restart_with_services` and confirm each answers. Postgres should accept a connection, and Redis should take a `SET` and a `SAVE`.
