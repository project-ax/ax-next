# TASK-1277: Dev-service data folders, follow-ups (implementation plan)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a dev service can't start under the sandbox's locked posture, the importer either sets it up correctly when the file is pasted, or says plainly why it couldn't and what to change. The error shown at start time must give advice that actually fixes the problem.

**Architecture:** Three packages change. No hook, IPC action or schema changes.
- `@ax/sandbox-protocol` learns one more failure shape: a service wasn't allowed to change a writable folder's owner or permissions. It answers with subfolder advice.
- `@ax/skills-parser`'s known-image table learns three Postgres builds and the JVM Kafka image. Its fit, `fitKnownImage`, gains three behaviours:
  - It adds a user to a bare `pg_isready` health check.
  - It won't choose a PGDATA whose first folder the runtime would create.
  - It returns a plain note where today it silently adds nothing.

  The importer reports the additions in `added` and the notes in `notAdded`.
- `@ax/channel-web` shows the notes.
- The docs drop a false claim about JVM Kafka.

**Tech Stack:** TypeScript, zod 3 (no schema changes), vitest, React with `@project-ax/ui`. No new dependency.

**Spec:**
- The card: TASK-1277, items 1–6, from the PR #1280 review.
- TASK-1241's follow-ups: `docs/plans/2026-11-29-task-1241-service-data-dirs-plan.md:297-302`.
- The Premises below, from the planner's Docker probes.
- The decisions shard: `.claude/memory/decisions/2026-12-23-TASK-1277.md`.
- `packages/sandbox-k8s/SECURITY.md`, the section "Dev-service sidecars: declare every writable path".

## Premises (checked at aeb3d5987 and in Docker)

How the probes ran:
- Docker 29.8.2 (OrbStack, arm64, runc), with the sidecar posture: `--read-only --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges`.
- Each writable path was `--mount type=tmpfs,destination=<p>,tmpfs-mode=1777`. That is TASK-1241's faithful stand-in for a pod `emptyDir` under `fsGroup: 1000`.
- Kubernetes and gVisor were not probed. Rows marked INFERRED assume they behave the same way.

| Card item | Verdict | Evidence |
|---|---|---|
| 1. An EPERM ("Operation not permitted") crash gets the wrong advice | True. MEASURED, and confirmed in code | With the data folder as the mount root, `postgres:17` logs `initdb: error: could not change permissions of directory "/var/lib/postgresql/data": Operation not permitted` and exits 1. `extractWritablePathFromLog` matches only EROFS and EACCES (`service-diagnosis.ts:108-109`), so the fallback says "add that path to writablePaths", but the path is already writable. #1343 added only `imageUnreadable`. |
| 1a. A healthy Postgres logs a harmless EPERM line on every start | True. MEASURED | The entrypoint runs `chmod 03775 /var/run/postgresql \|\| :`. On Debian it logs `chmod: changing permissions of '/run/postgresql': Operation not permitted`; on Alpine, busybox logs `chmod: /var/lib/postgresql/data: Operation not permitted`. A run with the fit's folders but no `POSTGRES_PASSWORD` logs that line and then `Error: Database is uninitialized…`. |
| 2. The derivatives share Postgres's entrypoint and layout | True. MEASURED | Probed: `pgvector/pgvector:pg17` and `pg18`, `timescale/timescaledb:latest-pg17` (Alpine), and `postgis/postgis:17-3.5` (amd64, emulated). All use the same `docker-entrypoint.sh`, cmd `postgres`, default PGDATA and VOLUMEs. With the fit's output (data folder, socket folder, /tmp, `PGDATA=…/data/pgdata`), each became ready and created its extension. postgis publishes amd64 only. |
| 3. JVM `apache/kafka` can't run with a read-only root | **False. MEASURED** | 3.7.0, 3.9.0, 4.0.0 and 4.3.1 all start under the posture with kafka-native's four folders, /tmp, and a read-only `/etc/kafka/secrets`. 4.3.1 handled create-topic, produce and consume. Memory: about 308 MiB resident when idle (kafka-native: about 206 MiB), and 581 MiB after 1.5 GB was produced under `--memory 1g`, with no OOM. The `.jsa` archives are built into the image (owned by root, `r--r--r--`) and are only read. Kubernetes and gVisor: INFERRED to behave the same. |
| 4. A bare `pg_isready` fails as uid 1000 and "needs the user/host" | Only the user is needed. MEASURED | Same on all five images, as uid 1000. Return code 3 ("no attempt"): bare, `-h 127.0.0.1`, `-h localhost`, `-d postgres`. Return code 0: `-U postgres`, `-h 127.0.0.1 -U postgres`, `-U nosuchrole` (the server logs a FATAL line), and `PGUSER=postgres` in the env. No product surface suggests a health check. The only source is a pasted `["CMD", "pg_isready"]`. |
| 5. The importer says nothing at its caps | True (code) | `fitKnownImage` returns `none` silently at the 16-path cap (`known-service-images.ts:208`) and the 32-env cap (`:210`). TASK-1270's `Refused:` errors are a different thing, and they already show. |
| 6. A mount below PGDATA leaves a PGDATA that Postgres can't create | True. MEASURED | Mounts at `/var/lib/postgresql/data` and at `…/data/pgdata/pg_wal`, with today's PGDATA `…/data/pgdata/pgdata`, give `mkdir: cannot create directory '/var/lib/postgresql/data/pgdata/pgdata': Permission denied` and exit 1. The holder `…/data/pgdata` that the runtime made is `root:root 0755`. Kubernetes: INFERRED to behave the same. |

**What made item 3 look true.** Five places say it:
- `packages/sandbox-k8s/SECURITY.md:157` and `:184`
- `deploy/charts/ax-next/SECURITY.md:309-311`
- `packages/channel-web/src/lib/connector-form.ts:593-598` and `:620`, the second of which a person sees as the starter chip's description
- TASK-1241's plan, at `:299`
- TASK-1241's decisions-shard row

All of them come from the TASK-159 docs card (`docs/plans/2026-06-04-task159-locked-sidecar-docs.md:58-61`), which records no probe of the JVM image. Task 5 fixes the lines that are still live (yolo-ship rule 5). The TASK-159 plan is a dated record, so it stays.

## Approaches

**Item 1. Recognizing EPERM.**
- (a) **Chosen:** count a line only when it also has an error word and an absolute path.
- (b) Rejected: count any EPERM line. A healthy Postgres logs one on every start (1a), so an unrelated failure would get ownership advice.
- (c) Rejected: take the last EPERM line. stdout and stderr interleave, and in the measured log initdb's line comes before a stdout line.

**Item 3. JVM Kafka.**
- (a) **Chosen:** add `apache/kafka` to the Kafka entry and fix the docs.
- (b) Rejected: the card's import warning. It would be false.

**Item 4. The health check user.**
- (a) **Chosen:** insert the constant `-U postgres` right after `pg_isready`.
- (b) Rejected: use `POSTGRES_USER`. That puts a pasted string in argv, and a value over 256 characters would make the descriptor refuse the service.
- (c) Rejected: also add `-h 127.0.0.1`. It isn't needed to fix the failure, and it changes the check from the socket that Docker uses to TCP.
- (d) Rejected: set `PGUSER`. That changes the server's own env and costs one of the 32 env entries.

**Items 5–6. Reporting what couldn't be added.**
- (a) **Chosen:** a `notAdded` list. The service imports as written, with a note.
- (b) Rejected: reuse `drops`. Those are fields removed for safety, which is a different meaning and tone.
- (c) Rejected: move the service to `invalid`. It does import, and the fit never turns an importable service into a refused one.
- (d) Rejected for item 6: route around the problem with a sibling PGDATA. That silently makes the file's own volume pointless.

## Global Constraints

- **No hook, IPC, descriptor-schema or golden-vector change.** `ServiceDescriptorSchema` and `service-descriptor-golden-vectors.json` stay as they are. That includes its `["pg_isready"]` vector, which is a schema example.
- **Don't edit `packages/chat-orchestrator/src/orchestrator.ts`.** A sibling card (TASK-1265) is editing it, and nothing here needs it. Its call at `:6477` formats whatever reason arrives.
- **Untrusted paste.** Bound every string the fit reads before doing work on it. Build every note and every `why` only from:
  - table constants
  - the descriptor caps
  - the fit's own `add` list, which is table constants

  Never put a pasted string in a note or a `why`.
- **Untrusted log.** The new log regexes are flat alternations, so they run in linear time. An EPERM path goes through today's clamp, `ABSOLUTE_PATH_RE` and `sanitizeOneLine`. The agent's prompt line, `serviceSetFailurePromptLine`, carries the reason only, never the path.
- **UI.** Use `@project-ax/ui` parts only: `Notice`, `Stack`, `Text`. No `className`, `style` or raw elements. Use `’` in new copy written in JSX, as the file's other copy does. Load the `ax-ui` skill for Task 4.
- **Copy voice.** Plain words, short sentences, and a next step (CLAUDE.md, Voice & Tone).
- **Commands.**
  - `--filter` goes before the script name. Extra arguments go to vitest as file filters.
  - Workspace packages load each other from `dist`, so build a changed package before testing the packages that use it: build `@ax/sandbox-protocol` before testing `@ax/chat-orchestrator`, and `@ax/skills-parser` before testing `@ax/channel-web`.
  - No Docker is needed for this card's packages.
- **Memory.** Rows go to `.claude/memory/decisions/2026-12-23-TASK-1277.md` only. Never write to a root `.claude/memory/*.md` archive, and never edit TASK-1241's shard.

### Exact copy (tests pin these)

| Id | Where | Text |
|---|---|---|
| C1 | diagnosis, with a path (`svc` and the reason are rendered as in today's branches; `sub` = the path without its trailing `/`, plus `/pgdata`) | `Dev service 'db' wasn't allowed to change the owner or permissions of /var/lib/postgresql/data (operation not permitted). It can write inside that folder, but it can't change the folder itself. Point the service at a subfolder instead: for Postgres, set PGDATA to /var/lib/postgresql/data/pgdata.` |
| C2 | diagnosis, no path | `Dev service 'db' wasn't allowed to change the owner or permissions of a folder (operation not permitted). It can write inside its writable paths, but it can't change the folders themselves. Point the service at a subfolder of one instead: for Postgres, set PGDATA to a folder inside its data folder.` |
| C3 | fit `why`, health check changed (`postgres` is the table's `pgIsReadyUser`) | `We added "-U postgres" to its health check: services here run as a user with no name, and pg_isready needs one to check with.` |
| C4 | note, path cap (the list is the fit's `add`, joined with `, `; 16 is `WRITABLE_PATHS_MAX`) | `We couldn't add the folders it needs (/var/lib/postgresql/data, /var/run/postgresql): a service can have at most 16 writable paths, counting the /tmp every service gets. Take out ones it doesn't need, then paste the file again.` |
| C5 | note, env cap (32 is `ENV_MAX`) | `We couldn't set PGDATA, which Postgres needs here: a service can have at most 32 environment settings, and this one has 32 already. Take out one it doesn't need, then paste the file again.` |
| C6 | note, health check cap (16 is `HEALTHCHECK_CMD_MAX`) | `We couldn't add "-U postgres" to its health check, which pg_isready needs here: a health check can have at most 16 parts. Shorten it, then paste the file again.` |
| C7 | note, item 6 (the path is the table's `pgdata.value`) | `Postgres can't set up its data folder: this file puts a volume inside /var/lib/postgresql/data/pgdata, where Postgres needs to create its data folder for itself. Take that volume out, then paste the file again.` |
| C8 | form, title of the info notice | `We added what these services need` |
| C9 | form, intro of the info notice | Unchanged from main: `Services run on a read-only disk here, so every folder a service writes to has to be listed. We know what these images need, so we added it. Each folder starts empty and goes away with the sandbox.` (Review nit: a new "as a user the image doesn’t know" clause made the nameless user the reason for listing folders; C3 already explains the user.) |
| C10 | form, title of the new warning notice | `A few services may not start` |
| C11 | starter chip, Kafka (native) description | `Event broker, native build: it uses less memory than the JVM apache/kafka image.` |

## Review Focus

These are the five inputs most likely to bite someone that the item-by-item tests would otherwise miss. Each one is pinned in the task named after it.

1. **The most common Postgres health check, `["CMD-SHELL", "pg_isready -U postgres"]`.** It is still dropped, and today's tcp default still applies. The importer adds no `-U` and no health-check sentence. Pinned in Task 3.
2. **A healthy Postgres's harmless chmod line followed by an unrelated failure,** such as a missing `POSTGRES_PASSWORD`. This must stay "startup failed" and never get the subfolder advice. Pinned in Task 1, with the probe transcript.
3. **Pasting again after a paste that produced notes.** A failed paste must clear the warning notice, and so must a clean paste. Pinned in Task 4.
4. **A file whose only problem is a bare `pg_isready`,** with the folders and PGDATA already declared. The info notice shows the health-check sentence and no folder lines. Pinned in Task 2 (fit) and Task 4 (form).
5. **Lookalike image refs:** `ghcr.io/pgvector/pgvector`, `library/pgvector/pgvector`, `timescale/timescaledb-ha`. They get nothing. Pinned in Task 2.

## Boundary review

None is needed. Put this in the PR description:
- No service-hook signature, subscriber payload, IPC action or descriptor schema changes.
- The one value that crosses a plugin boundary and changes is the set of strings that the existing `diagnosis.reason` field can carry. That field is on the `PluginError` thrown out of `sandbox:open-session`.
  - It gains `'operation not permitted'`. That is POSIX wording, with no backend vocabulary.
  - It is defined once, in `@ax/sandbox-protocol`.
  - Both readers derive from that constant: `formatServiceDiagnosis`, and chat-orchestrator's `KNOWN_FAILURE_REASONS` (`service-sets.ts:152`).
- `ComposeNotAdded` and the new fit fields are function results inside skills-parser and its one UI caller, like `ComposeAddition` in TASK-1241.

## Security (Tasks 1–3 need `security-checklist`; run it once for the PR, before opening it)

- **Sandbox escape.**
  - The fit grants only folders from its own table, which now also covers three Postgres builds and the JVM Kafka image.
  - It always stays within the descriptor's caps.
  - The new item-6 rule can only hold a PGDATA back, or add the table's own data folder.
  - The health-check change adds two constant argv entries to a probe that already runs inside the service container, as uid 1000, under the same posture. It adds no new process, mount or capability.
- **Prompt injection.**
  - The new reason is a constant, and only the reason reaches the agent's prompt line.
  - The detail line that carries the path goes to the person. It is sanitized and length-bounded, as it is today.
  - The notes are built from constants only. Tests in Tasks 2 and 3 check that a marker string from the paste never reaches them.
- **Untrusted input handling.**
  - The new regexes are linear.
  - The fit still bounds what it reads: path count ≤ 16, PGDATA ≤ 2048 characters, health check ≤ 16 parts.
  - The PGDATA candidate loop is bounded by `PATH_LEN_MAX`: at most 34 candidates, against at most 18 folders.
- **Supply chain.**
  - No new dependency.
  - Naming third-party images in the table isn't an allowlist. The approval wall and digest pinning are unchanged.

**The invariants.**
1. **No backend vocabulary** in the diagnosis.
2. **No new cross-package imports.**
3. **Fully wired:** the healthcheck and notes go from the fit to the importer, then to the form and the descriptor. The new reason goes from the extractor to the formatter and the prompt line.
4. **One source of truth:** one table row per image family, and the starter-chip drift test still holds.
5. **Capabilities:** see Security above.
6. **UI parts only.**

---

### Task 1: Subfolder advice for "Operation not permitted" [tier: sensitive] (needs security-checklist)

**Files:**
- Modify: `packages/sandbox-protocol/src/service-diagnosis.ts`. The edit sites are:
  - the `reason` doc comment, `:44-48`
  - `SERVICE_DIAGNOSIS_REASONS`, `:53-63`
  - the extractor's doc comment, `:91-100`
  - `extractWritablePathFromLog`, `:101-132`
  - `formatServiceDiagnosis`, `:140-166`
- Test: `packages/sandbox-protocol/src/__tests__/service-diagnosis.test.ts`

**Interfaces:**
- Produces:
  - `SERVICE_DIAGNOSIS_REASONS.notPermitted === 'operation not permitted'`.
  - `extractWritablePathFromLog` returns `{ path, reason: 'operation not permitted' }` for initdb's line.
  - `formatServiceDiagnosis` returns C1 when there is a path, and C2 when there isn't.
- Callers need no change:
  - sandbox-k8s (`lifecycle.ts:296-330`) and sandbox-subprocess (`compose.ts:420-425`) already pass on any `{ path, reason }`.
  - The orchestrator formats whatever reason it receives.
  - `KNOWN_FAILURE_REASONS` picks up the new reason, and so does the loop in `service-sets.test.ts:196`.

- [ ] **Step 1: Write the failing tests.** Use these probe transcripts verbatim:

```ts
// postgres:17 with the data folder as the mount root (Debian coreutils).
const INITDB = 'initdb: error: could not change permissions of directory "/var/lib/postgresql/data": Operation not permitted';
const DATA_FOLDER_IS_MOUNT_ROOT = [
  "chmod: changing permissions of '/var/lib/postgresql/data': Operation not permitted",
  "chmod: changing permissions of '/run/postgresql': Operation not permitted",
  'The files belonging to this database system will be owned by user "postgres".',
  INITDB,
  'fixing permissions on existing directory /var/lib/postgresql/data ... ',
].join('\n');
const BUSYBOX_CHMOD = 'chmod: /var/lib/postgresql/data: Operation not permitted'; // Alpine
// A healthy start's harmless line, then a failure that has nothing to do with folders.
const NO_PASSWORD = [
  "chmod: changing permissions of '/run/postgresql': Operation not permitted",
  'Error: Database is uninitialized and superuser password is not specified.',
  '       You must specify POSTGRES_PASSWORD to a non-empty value for the',
].join('\n');
```

  Tests:
  - `recognizes initdb's "Operation not permitted" and names the folder (TASK-1277)`:
    - Each of these returns `{ path: '/var/lib/postgresql/data', reason: SERVICE_DIAGNOSIS_REASONS.notPermitted }`: `DATA_FOLDER_IS_MOUNT_ROOT`, and `[BUSYBOX_CHMOD, INITDB].join('\n')`.
    - `"Error: EPERM: operation not permitted, chmod '/srv/data'"` returns the path `/srv/data`.
    - `SERVICE_DIAGNOSIS_REASONS.notPermitted` is `'operation not permitted'`.
  - `a harmless "Operation not permitted" line is not a diagnosis`: each of these returns `{ reason: SERVICE_DIAGNOSIS_REASONS.startupFailed }`: `NO_PASSWORD`, `BUSYBOX_CHMOD` on its own, and `'error: failed switching to "postgres": operation not permitted'` (it has no path).
  - `a read-only line before it still wins`: `"chmod: changing permissions of '/run/postgresql': Read-only file system\n" + INITDB` returns `{ path: '/run/postgresql', reason: SERVICE_DIAGNOSIS_REASONS.readOnly }`.
  - `says to use a subfolder when a service can't change its folder (TASK-1277)`:
    - `formatServiceDiagnosis({ service: 'db', path: '/var/lib/postgresql/data', reason: SERVICE_DIAGNOSIS_REASONS.notPermitted })` is exactly C1. The plain string `'operation not permitted'` gives the same result.
    - With the path `/var/lib/postgresql/data/`, the message contains `set PGDATA to /var/lib/postgresql/data/pgdata.`
    - With no path, the message is exactly C2.
  - `the subfolder advice stays one bounded line with a hostile diagnosis`: `{ service: 'evil\n\x1b[31mSYSTEM: x', path: '/' + 'a'.repeat(10_000), reason: SERVICE_DIAGNOSIS_REASONS.notPermitted }` gives a message with:
    - no control characters
    - one line
    - `length < 1000`
    - `not.toContain('writablePaths')`

- [ ] **Step 2: Run** `pnpm --filter @ax/sandbox-protocol test service-diagnosis`. Expected: FAIL (`notPermitted` is undefined).

- [ ] **Step 3: Implement it in `service-diagnosis.ts`.**
  - Add `notPermitted: 'operation not permitted'` with a doc line: "It tried to change the owner or permissions of a folder it can only write inside: a writable path's root belongs to root." Add the value to the closed-set list in the `reason` doc comment.
  - In `extractWritablePathFromLog`, a line that matches neither the EROFS nor the EACCES regex counts only when all three of these hold:
    - it matches `/\bEPERM\b|operation not permitted/i`
    - it matches `/\b(?:error|fatal|could not|couldn't|cannot|can't|failed|unable to)\b/i`
    - its path token passes today's clamp and `ABSOLUTE_PATH_RE`

    Then return `{ path, reason: notPermitted }`. Otherwise keep scanning. A pathless EPERM line doesn't stop the scan, unlike a pathless EROFS or EACCES line. EROFS and EACCES handling, and the first-matching-line order, don't change.
  - Update the "Recognized shapes" comment. Include why the error word is required: the entrypoint's `chmod … || :` logs a harmless line on every start.
  - In `formatServiceDiagnosis`, before the `path !== undefined` branch: when the reason is `notPermitted`, return C1 if there is a path and C2 if there isn't. A path of `/` alone gives `/pgdata`.

- [ ] **Step 4: Run** `pnpm --filter @ax/sandbox-protocol test`, then `pnpm --filter @ax/sandbox-protocol build && pnpm --filter @ax/chat-orchestrator test service-sets`. Expected: PASS, with no edit to chat-orchestrator.

- [ ] **Step 5: Commit** both files: `[TASK-1277] Say "use a subfolder" when a service can't change its writable folder`.

### Task 2: The known-image fit: new images, a health-check user, notes instead of silence [tier: sensitive] (needs security-checklist)

**Files:**
- Modify: `packages/skills-parser/src/known-service-images.ts`. The edit sites are:
  - the header, `:3-25`
  - `KnownServiceImage`, `:27-38`
  - the table, `:40-71`
  - `KnownImageInput`, `:102-112`
  - `KnownImageFit`, `:114-121`
  - `fitKnownImage`, `:150-216`
- Modify: `packages/skills-parser/src/service-descriptor.ts:68-72`. Export `HEALTHCHECK_CMD_MAX` and `PATH_LEN_MAX`, with the same "Exported within the package (not from `index.ts`) so the known-image fit …" comment that the other caps carry. Don't export them from `index.ts`.
- Test: `packages/skills-parser/src/__tests__/known-service-images.test.ts`

**Interfaces:**
- Produces (Task 3 uses these):

```ts
interface KnownServiceImage { /* … */ pgIsReadyUser?: string }      // the postgres row: 'postgres'
interface KnownImageInput { /* … */ healthcheck?: Healthcheck | undefined } // the file's own, from coerceHealthcheck
interface KnownImageFit {
  add: string[];
  env: Record<string, string>;
  /** Only when the fit changed the file's health check: use this instead. */
  healthcheck?: Healthcheck;
  /** Only when something was added or changed. writablePaths may be [] (only the health check changed). */
  addition?: { writablePaths: string[]; env?: Record<string, string>; why: string };
  /** The image needs something the fit couldn't add. Then add is [], env is the input object, and there is
   *  no addition and no healthcheck. Built from constants only. */
  notAdded?: string;
}
```

- **Table.**
  - The postgres row: `repos: ['postgres', 'pgvector/pgvector', 'postgis/postgis', 'timescale/timescaledb']` and `pgIsReadyUser: 'postgres'`. Nothing else changes.
  - The Kafka row: `repos: ['apache/kafka-native', 'apache/kafka']`. Nothing else changes.
- **Header comment.**
  - Change "four well-known service images" to "a few well-known service images". Change "Only Docker Hub's official builds match" to say that only these Docker Hub repositories match: the official ones, plus three Postgres builds made from the official image with its entrypoint.
  - Mention the health-check user and the notes.
- **Fit algorithm.** This replaces `:179-215`. The image gate, the path count, the silent over-cap return, `own`, `declared` and the paths loop all stay.

```ts
// p cut just below the deepest root strictly above it: the first folder the service must create
// on the way to p. Undefined when no root holds p. (A root at "/" only comes from a direct call.)
function firstFolderToCreate(p: string, roots: readonly string[]): string | undefined
// The service can create p and own it: some root holds p, and no root is at or under that first
// folder. A root there is owned by root, and so is the folder the runtime makes to hold one.
function canOwn(p: string, roots: readonly string[]): boolean

// PGDATA, only when known.pgdata is set (roots = [...own, '/tmp']):
//   cur longer than ENV_VAL_LEN_MAX → none, silently (as today)
//   keep cur when normalizePath(cur) is defined and canOwn(it, roots)
//   otherwise, for c = value, value + '/pgdata', value + '/pgdata/pgdata', …:
//     canOwn(c, roots)                     → PGDATA = c
//     else canOwn(c, [...roots, dataPath]) → PGDATA = c, and add dataPath
//     stop after testing the first c longer than PATH_LEN_MAX (no root can sit at or under a longer one)
//   if no candidate works → { add: [], env: input.env, notAdded: C7 }
// Health check, only when known.pgIsReadyUser is set and input.healthcheck is exec with at most
// HEALTHCHECK_CMD_MAX parts (a longer one is refused by the descriptor anyway, so leave it alone):
//   argv0 is 'pg_isready' or ends with '/pg_isready', no later argument starts with '-U' or '--u',
//   and env has no non-empty PGUSER → [argv0, '-U', user, ...the rest]
// Then, in this order:
//   nothing added, PGDATA unchanged, health check unchanged → none
//   pathCount + add.length > WRITABLE_PATHS_MAX            → notAdded C4 (the folder list is `add`)
//   PGDATA set, the file has no PGDATA, and the env has exactly ENV_MAX entries → notAdded C5
//     (more than ENV_MAX: none, silently, because the descriptor refuses it anyway)
//   the new health check has more than HEALTHCHECK_CMD_MAX parts → notAdded C6
//   otherwise return the fit; why = [known.why if paths or PGDATA changed, C3 if the health check changed].join(' ')
```

  `-U` matches `-U` and `-Uapp`. `--u` matches `--username`, `--username=app`, and getopt's unambiguous abbreviations such as `--user=app`. A clustered `-qU` is missed, which is harmless: our `-U` comes first, so the file's own flag wins.

- [ ] **Step 1: Write the failing tests.** Add the helper `expectNote(input, note)`, which asserts `toStrictEqual({ add: [], env: input.env, notAdded: note })` and that `fit.env` is `input.env`. Keep `expectNoFit` for the silent cases. Tests:
  - `postgres builds made from the official image get what postgres gets`: for each of `pgvector/pgvector:pg17`, `docker.io/pgvector/pgvector:pg18`, `postgis/postgis:17-3.5` and `timescale/timescaledb:latest-pg17`:
    - `fitKnownImage({ ...base, image, env: { POSTGRES_PASSWORD: 'x' } })` is `toStrictEqual` to the result for `postgres:17`.
    - With `healthcheck: { kind: 'exec', command: ['pg_isready'] }`, `fit.healthcheck.command` is `['pg_isready', '-U', 'postgres']`.
  - `the JVM kafka image gets what kafka-native gets`:
    - `apache/kafka:3.9.0` and `docker.io/apache/kafka:4.3.1` give an `add` of the four Kafka folders.
    - With `command: ['--help']`, the addition is undefined.
  - `images we don't know get nothing` (`:171`): remove `pgvector/pgvector:pg17` and `apache/kafka:3.9.0` from the list. Add `timescale/timescaledb-ha:pg17`, `ghcr.io/pgvector/pgvector:pg17` and `library/pgvector/pgvector:pg17`. This pins Review Focus 5.
  - `a bare pg_isready health check gets a user, and says so`. This pins Review Focus 4.
    - Input: `{ ...base, image: 'postgres:17', writablePaths: PG_FOLDERS, env: PG, healthcheck: { kind: 'exec', command: ['pg_isready'] } }`.
    - Expect `toStrictEqual({ add: [], env: input.env, healthcheck: { kind: 'exec', command: ['pg_isready', '-U', 'postgres'] }, addition: { writablePaths: [], why: C3 } })`.
    - The input's command array is unchanged.
  - `the user goes right after pg_isready`: `['/usr/bin/pg_isready', '-d', 'app', '-h', 'localhost']` becomes `['/usr/bin/pg_isready', '-U', 'postgres', '-d', 'app', '-h', 'localhost']`.
  - `a health check that names its user is left alone`. In each case, `fit.healthcheck` and `fit.addition` are undefined (folders and PG declared).
    - The commands `['pg_isready', '-U', 'app']`, `['pg_isready', '-Uapp']`, `['pg_isready', '--username', 'app']`, `['pg_isready', '--username=app']` and `['pg_isready', '--user=app']`.
    - The env `{ ...PG, PGUSER: 'app' }`.

    An env with `PGUSER: ''` still gets the user.
  - `only pg_isready, only exec, only Postgres's own server`. In each case there is no `healthcheck` key:
    - `['psql', '-c', 'select 1']`
    - `{ kind: 'tcp', port: 5432 }`
    - `redis:7` with `['pg_isready']`
    - `postgres:17` with `isJob: true`
  - `folders and a health check together make one report`: Postgres with nothing declared, plus a bare `pg_isready`, gives:
    - `add: PG_FOLDERS`
    - `env: PG`
    - the changed health check
    - `addition.why === KNOWN_SERVICE_IMAGES[0]!.why + ' ' + C3`
  - Rewrite `adds all or nothing, within 16 paths and 32 env entries` (`:188-210`) as `… and says why when it can't`:
    - `:191` and `:192` use `expectNote(…, C4)`.
    - Kafka-native with `full.slice(0, 12)` uses `expectNote(…, C4)`, with the list `/var/lib/kafka/data, /opt/kafka/config, /opt/kafka/logs, /mnt/shared/config`.
    - `:200` uses `expectNote(…, C5)`.
    - New: `env(33)` with `PG_FOLDERS` uses `expectNoFit`.
    - New: 16 paths of the file's own (17 with /tmp) use `expectNoFit`.
    - The redis and `env(31)` assertions stay as they are.
    - New: with the file's paths named `/MARK0` … `/MARK14`, `fit.notAdded` doesn't contain `MARK`.
  - `a health check with no room for a user says so`, with `PG_FOLDERS` and `PG` declared:
    - 15 parts (`['pg_isready', ...Array(14).fill('-q')]`) and 16 parts use `expectNote(…, C6)`.
    - 17 parts leave `healthcheck` undefined, and the folders are still added when missing.
  - `a volume inside the usual PGDATA is reported, not worked around (item 6)`: `expectNote(…, C7)` for:
    - `['/var/lib/postgresql/data/pgdata/pg_wal']`, with the env `{}` and with `PG`
    - `['/var/lib/postgresql/data', '/var/lib/postgresql/data/pgdata/pg_wal']`
  - `moves a PGDATA whose first folder holds another volume`: `writablePaths: ['/srv', '/srv/a/wal'], env: { PGDATA: '/srv/a/pg' }` gives `add: PG_FOLDERS` and `env: PG`. Today's code keeps `/srv/a/pg`, which fails.
  - `adds the data folder when that frees the folder Postgres creates`: `writablePaths: ['/var/lib/postgresql', '/var/lib/postgresql/data/x']` gives `add: PG_FOLDERS` and `env: PG`.
  - Rename the property test at `:246` to `… is one Postgres can create and own, or it says why not`:
    - Add these four shapes to `cases`, each with the env shown:
      - `['/var/lib/postgresql/data/pgdata/pg_wal']`, env `{}`
      - `['/var/lib/postgresql/data', '/var/lib/postgresql/data/pgdata/pg_wal']`, env `{}`
      - `['/srv', '/srv/a/wal']`, with `PGDATA: '/srv/a/pg'`
      - `['/var/lib/postgresql', '/var/lib/postgresql/data/x']`, env `{}`
    - A case with `notAdded` asserts `add` is `[]` and `env` is the input object.
    - Otherwise keep both assertions and add a third. Let `holder` be the longest folder that PGDATA is strictly inside, and `top` be PGDATA cut just below `holder`. Then no folder is `top`, and no folder is under it.
    - Assert that exactly the two `pg_wal` shapes come back with a note.

- [ ] **Step 2: Run** `pnpm --filter @ax/skills-parser test known-service-images`. Expected: FAIL.
- [ ] **Step 3: Implement it as specified above.** Import `HEALTHCHECK_CMD_MAX`, `PATH_LEN_MAX` and `type Healthcheck` from `./service-descriptor.js`.
- [ ] **Step 4: Run** `pnpm --filter @ax/skills-parser test`. Expected: PASS, including the 15 existing property cases unchanged and `compose-translate`, which ignores the new fields until Task 3.
- [ ] **Step 5: Commit** the three files: `[TASK-1277] Known-image fit: Postgres builds, JVM Kafka, a pg_isready user, and notes instead of silence`.

### Task 3: The importer passes the health check through and reports what it couldn't add [tier: sensitive] (needs security-checklist)

**Files:**
- Modify: `packages/skills-parser/src/compose-translate.ts`. The edit sites are:
  - the header, `:51-54`
  - `ComposeAddition`, `:107-117`
  - the result type, `:124-150`
  - the entries type, `:576-581`
  - the service loop, `:710-746`
  - the return, `:835-838`
- Modify: `packages/skills-parser/src/index.ts:28-35`. Export `type ComposeNotAdded`.
- Test: `packages/skills-parser/src/__tests__/compose-translate.test.ts`

**Interfaces:**
- Consumes: Task 2's `KnownImageInput.healthcheck`, `KnownImageFit.healthcheck` and `KnownImageFit.notAdded`.
- Produces (Task 4 uses these):

```ts
/** A service whose image we know, which needed something we couldn't add. It imports as written;
 *  `why` says what to change, and is built from constants only. */
export interface ComposeNotAdded { service: string; why: string }
// ComposeTranslateResult, ok: true. A new field, documented like `added`:
/** Services whose image we know but couldn't set up, in start order, and only for services that
 *  import (`services` and `invalid[].draft`s). */
notAdded: ComposeNotAdded[];
```

  Also update the `ComposeAddition` docs. `writablePaths` is "may be [] when only the health check changed". `why` is "One or two plain sentences for the admin".

- [ ] **Step 1: Write the failing tests** in `describe('translateComposeToServices: known service images (TASK-1241)')`:
  - `a bare pg_isready health check gets -U postgres, and says so`: `db` with `${PINNED}`, `ports: ["5432:5432"]` and `healthcheck: { test: ["CMD", "pg_isready"] }`.
    - `services[0].healthcheck` is `{ kind: 'exec', command: ['pg_isready', '-U', 'postgres'] }`.
    - `added[0].why` contains `"-U postgres"`.
  - `a pg_isready that names its user, or a CMD-SHELL one, stays as the file has it`. This pins Review Focus 1.
    - `["CMD", "pg_isready", "-U", "app"]` stays the same.
    - `["CMD-SHELL", "pg_isready -U postgres"]` becomes `{ kind: 'tcp', port: 5432 }`, and `added[0].why` doesn't contain `health check`.
  - `the Postgres builds and the JVM Kafka image import with their folders`:
    - `docker.io/pgvector/pgvector@sha256:${'c'.repeat(64)}` gives `['/var/lib/postgresql/data', '/var/run/postgresql', '/tmp']` and `PGDATA`.
    - `docker.io/apache/kafka@sha256:${'d'.repeat(64)}` gives `['/var/lib/kafka/data', '/opt/kafka/config', '/opt/kafka/logs', '/mnt/shared/config', '/tmp']`.
  - `a postgres at the path cap still imports, with nothing added` (`:961`):
    - Rename the paths to `/s-MARK${i}`.
    - Add `expect(r.notAdded).toStrictEqual([{ service: 'db', why: <C4 with the two postgres folders> }])` and `expect(JSON.stringify(r.notAdded)).not.toContain('MARK')`.
  - `a volume inside the usual PGDATA is reported, not worked around`: `volumes: ["wal:/var/lib/postgresql/data/pgdata/pg_wal"]` gives:
    - writablePaths `['/var/lib/postgresql/data/pgdata/pg_wal', '/tmp']`
    - env `{}`
    - `added` of `[]`
    - `notAdded` of `[{ service: 'db', why: C7 }]`
  - `notes are in start order, only for services that import`. The file has three services:
    - `pg`, which has the wal volume and `depends_on: [cache]`
    - `cache`, which is redis with 15 tmpfs paths
    - `Bad`, which has the wal volume and a refused name

    Then `r.notAdded.map((n) => n.service)` is `['cache', 'pg']`.
  - The sharded-stack test (`:335`): add `expect(e2e().notAdded).toEqual([])`.
- [ ] **Step 2: Run** `pnpm --filter @ax/skills-parser test compose-translate`. Expected: FAIL.
- [ ] **Step 3: Implement it.**
  - Move `const hc = coerceHealthcheck(svc.healthcheck)` above the fit, and pass `healthcheck: hc`.
  - The candidate's health check is `fit.healthcheck ?? hc`. When both are undefined, use today's tcp default.
  - Each entry gets `notAdded: ComposeNotAdded | undefined`, set from `fit.notAdded` with `service: name`.
  - Build `notAdded` from the sorted `kept` list, exactly as `added` is built, and return it.
  - Update the header (`:51-54`) to say the importer also adds a user for a bare `pg_isready` health check. When it can't add what an image needs, it reports why in `notAdded`, and the service imports as written. Every path and note comes from the table, never from a bind's source.
- [ ] **Step 4: Run** `pnpm --filter @ax/skills-parser test && pnpm --filter @ax/skills-parser build`. Expected: PASS, and the build succeeds.
- [ ] **Step 5: Commit**: `[TASK-1277] Importer: pass the health check through the fit and report what it couldn't add`.

### Task 4: The connector form shows what couldn't be added [tier: integration]

Load the `ax-ui` skill first.

**Files:**
- Modify: `packages/channel-web/src/lib/connector-form.ts`. The edit sites are:
  - the import, `:33-41`
  - the comment on `STARTER_SERVICE_EXAMPLES`, `:593-598`
  - the Kafka (native) description, `:620`
  - `ApplyComposeResult` and its doc, `:644-660`
  - the return of `applyComposeToForm`, `:683-690`
- Modify: `packages/channel-web/src/components/settings/GeneralConnectorForm.tsx`. The edit sites are:
  - the state, `:207-209`
  - `translate`, `:253-279`
  - the info notice, `:412-438`
  - a new notice right after the info notice
- Test: `packages/channel-web/src/lib/__tests__/connector-form.test.ts` and `packages/channel-web/src/components/settings/__tests__/GeneralConnectorForm.test.tsx`

**Interfaces:**
- Consumes: `ComposeNotAdded` and `ComposeTranslateResult.notAdded` from Task 3. channel-web loads skills-parser from `dist`, so build it first.
- Produces: the `ApplyComposeResult` ok branch gains `notAdded: ComposeNotAdded[]`.

- [ ] **Step 1: Write the failing tests.**
  - In connector-form:
    - In the postgres test (`:546-563`), add `expect(result.notAdded).toEqual([])`.
    - New test, `a postgres at the path cap comes back with a note`: `result.notAdded` equals `[{ service: 'db', why: expect.stringContaining('at most 16 writable paths') }]`.
    - In the starter drift test (`:569-585`), add `expect(result.notAdded, ex.label).toEqual([])` for the declared paste, and the same for the bare one.
  - In GeneralConnectorForm:
    - Change the regex at `:400` to `/we added what these services need/i`, and the one at `:419` to `/we added what these/i`.
    - New test, `a postgres whose only fix is a bare pg_isready still shows what we added`. The file uses the existing `PINNED` image, declares the volumes `pgdata:/var/lib/postgresql/data` and `run:/var/run/postgresql`, sets `PGDATA: /var/lib/postgresql/data/pgdata`, and has `healthcheck: { test: ["CMD", "pg_isready"] }`. Inside the info notice, a text matches `/-U postgres/`.
    - New test, `a volume inside the data folder shows why the service may not start`. The paste uses `PINNED` and has `volumes: ["wal:/var/lib/postgresql/data/pgdata/pg_wal"]`.
      - `findByText(/a few services may not start/i)` finds the notice.
      - Inside it, a text matches `/can't set up its data folder/i`.
      - There is no `/we added what/i` notice.
    - New test, `a paste that fails clears the may-not-start notice` (Review Focus 3):
      1. Paste the wal file, and wait for the notice.
      2. Change the paste box to `'- not a mapping'` and click "Add services from this file". That is the same input as the test at `:671`.
      3. `queryByText(/a few services may not start/i)` is null.
- [ ] **Step 2: Run** `pnpm --filter @ax/skills-parser build && pnpm --filter @ax/channel-web test connector-form GeneralConnectorForm`. Expected: FAIL.
- [ ] **Step 3: Implement it.**
  - **connector-form.ts.**
    - Pass `r.notAdded` through, and add `notAdded` to the doc comment.
    - Replace `:593-598` with this comment: "The Mongo and Kafka-native refs and writable paths below were proven on a real kind cluster (the TASK-156 acceptance walk). The JVM `apache/kafka` image works here too: its class-data archive is built into the image and only read (TASK-1277 probe). But the native build uses less memory, so it's the example."
    - Set the description at `:620` to C11.
  - **GeneralConnectorForm.tsx.**
    - Add `const [notAdded, setNotAdded] = useState<ComposeNotAdded[]>([])`.
    - Clear it beside `setAdded([])` on a failed translate, and set it from `result.notAdded` beside `setAdded`.
    - Change the info notice's title to C8 (its intro stays as C9).
    - Add the new notice right after the info notice, built the same way as the invalid notice:

```tsx
{notAdded.length > 0 && (
  <Notice tone="warning" title="A few services may not start">
    <Stack gap="xs">
      {notAdded.map((n) => (
        <Text key={n.service} role="meta" wrap="words">
          <Text role="code" inline>{n.service}</Text>: {n.why}
        </Text>
      ))}
    </Stack>
  </Notice>
)}
```

- [ ] **Step 4: Run** these, in order:
  1. `pnpm --filter @ax/channel-web test connector-form GeneralConnectorForm ConnectorsTab`. Expected: PASS.
  2. `pnpm --filter @ax/channel-web build`. Its `tsc --build` also type-checks channel-web's tests. Expected: PASS.
  3. `pnpm lint`. Expected: no new findings. Don't add any `eslint-suppressions.json` entries.
- [ ] **Step 5: Commit**: `[TASK-1277] Connector form: show what the importer couldn't add`.

### Task 5: Docs, the stale Kafka claim, and the changeset [tier: mechanical]

**Files and edits.** The copy is fixed, so use it as written.

- [ ] **Step 1: `packages/sandbox-k8s/SECURITY.md`.**
  - `:156`, the bullet about a service that wants to own its data folder. Append: "When a service fails this way, the error now tells you to use a subfolder, not to add the path again."
  - `:157`. Replace it with: "- **Install-dir writes** — the nastiest, because the image writes into the directory it was installed in (`/opt/<thing>`, `/usr/local/<thing>`). **The fix is usually a different image, or a setting that moves the write, not a longer `writablePaths` list**: a writable install dir hands the service most of its install tree back."
  - `:159`. Replace it with: "When in doubt, pick a build that keeps its writes out of its install dir. Chasing each write with a new writable path is how you end up granting the service most of its filesystem back, which defeats the point."
  - `:163`. Replace it with: "The Compose paste knows a few images. They are Docker Hub's `postgres`, `redis` and `mongo`, three Postgres builds made from the official image with its entrypoint (`pgvector/pgvector`, `postgis/postgis`, `timescale/timescaledb`), and Kafka's `apache/kafka-native` and `apache/kafka`. For each one, the paste adds the folders that image writes and sets Postgres's `PGDATA` to a subfolder. It also adds `-U postgres` to a bare `pg_isready` health check, because uid 1000 has no user name for it to use. Then it lists what it added, so the admin can read it and edit it before saving."
  - `:167`. Replace it with: "- **Those Docker Hub repositories only.** `postgres:17` and `pgvector/pgvector:pg17` count. `ghcr.io/acme/postgres`, a mirror, or another Postgres build (`bitnami/postgresql`, `timescale/timescaledb-ha`) doesn't, and gets nothing added: those lay out their data differently."
  - `:168`. Change "For `apache/kafka-native`, `command` must be absent." to "For Kafka, `command` must be absent."
  - `:169`. Replace it with two bullets:
    - "- **All or nothing, under the caps.** If the additions wouldn't fit in 16 writable paths (`/tmp` included), 32 env entries, or a 16-part health check, nothing is added and the service imports as written. The paste says what it couldn't add, and why."
    - "- **A PGDATA Postgres can create.** Postgres has to create its data folder itself, so no other volume may sit in the folders it creates on the way. A `pg_wal` volume inside `/var/lib/postgresql/data/pgdata`, say, leaves a folder the runtime made to hold it, and that folder belongs to root. The paste picks a PGDATA clear of the file's volumes, and adds the data folder when that helps. When none of its choices is clear, it adds nothing and says where the volume in the way is."
  - `:184`. Replace the cautionary tale with: "**Both Kafka images work.** We used to say the JVM `apache/kafka` image fails here because it writes a Class-Data-Sharing archive (`.jsa`) into `/opt/kafka`. It doesn't. The archives are built into the image and only read at startup. In the TASK-1277 probe, we ran 3.7.0, 3.9.0, 4.0.0 and 4.3.1 in Docker with the sidecar posture and kafka-native's folders. All four started, and 4.3.1 took a produce and a consume. `apache/kafka-native` stays the example because it's lighter: about 200 MiB resident when idle, against about 300 MiB for the JVM image."
- [ ] **Step 2: `deploy/charts/ax-next/SECURITY.md:309-311`.** Change "(`/tmp`, PID/lock files, cache dirs, and the JVM Class-Data-Sharing write that makes the plain `apache/kafka` image fail where `apache/kafka-native` succeeds)" to "(`/tmp`, PID/lock files, cache dirs, install-dir writes)". Reflow the paragraph.
- [ ] **Step 3: `docs/plans/2026-11-12-sandbox-service-reach-design.md`.** After the TASK-1275 update line (`:311`), add: "*Update 2026-12-23 (TASK-1277):* the importer also knows three Postgres builds (pgvector, PostGIS, TimescaleDB), and the JVM `apache/kafka` image, which does start on a read-only root. It adds `-U postgres` to a bare `pg_isready` health check. When it can't add what an image needs, it now says so instead of quietly adding nothing. That includes a volume inside the folder Postgres must create for its data. A service that fails because it can't change a writable folder's owner or permissions is now told to use a subfolder."
- [ ] **Step 4: `docs/plans/2026-11-29-task-1241-service-data-dirs-plan.md:299`.** Keep the original sentence, and append: " *Correction 2026-12-23 (TASK-1277): wrong. The JVM image's class-data archives are built into the image and only read, and 3.7.0 through 4.3.1 start under the posture with kafka-native's folders. The importer now treats `apache/kafka` like `apache/kafka-native`.*"
- [ ] **Step 5: Create `.changeset/task-1277-service-data-dirs-polish.md`.** Mark `'@ax/sandbox-protocol'`, `'@ax/skills-parser'` and `'@ax/channel-web'` as `patch`. The body:

  "A dev service that fails because it can't change who owns its writable folder (Postgres's initdb: "Operation not permitted") is now told to use a subfolder. It used to be told to add a folder it already had. The compose importer also knows the pgvector, PostGIS and TimescaleDB builds of Postgres, and the JVM `apache/kafka` image. It adds `-U postgres` to a bare `pg_isready` health check, which can't name a user on its own here. And when it can't add what an image needs, it says what and why, instead of quietly adding nothing. That covers a service at the 16-folder or 32-setting limit, and a volume inside the folder Postgres has to create for its data."
- [ ] **Step 6: Leave two things alone.**
  - Don't edit `docs/plans/2026-06-04-task159-locked-sidecar-docs.md`. It is a dated record.
  - Don't edit TASK-1241's decisions shard. Memory lines are never deleted (R1). The planner already wrote the correction as a row in TASK-1277's shard.
- [ ] **Step 7: Check for stale claims.** Run `grep -n "FAILS\|fails on a read-only\|worst offender\|knows four images" packages/sandbox-k8s/SECURITY.md deploy/charts/ax-next/SECURITY.md packages/channel-web/src/lib/connector-form.ts packages/skills-parser/src/known-service-images.ts packages/skills-parser/src/compose-translate.ts`. Expected: no output.
- [ ] **Step 8: Commit**, with the TASK-1277 decisions shard included: `[TASK-1277] Docs: JVM Kafka works; what the paste adds and reports`.

### Finish

1. `pnpm build`
2. `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`. All three suites must run. None of this card's packages needs Docker, so a Docker package's failure here is old: rerun that package on its own before calling it.
3. `pnpm lint`
4. Run `security-checklist` once over Tasks 1–3, and put its note in the PR.
5. The PR description needs:
   - each card item mapped to its task
   - the Premises table, with MEASURED and INFERRED marked
   - the Boundary review paragraph above
   - the rule-5 fixes
   - the follow-up cards you filed

## Cut (YAGNI)

- **No display `name` field in the table.** The notes say "it" or "Postgres", and the form shows the service name.
- **No `healthcheck` field on `ComposeAddition`.** The `why` sentence names the change.
- **No `POSTGRES_USER` lookup, no `-h`, no `PGUSER` env, and no rewrite of `CMD-SHELL` health checks.** See Approaches.
- **No sibling PGDATA search, no new diagnosis field, no `chown` heuristic, and no health-check field in the row editor.**
- **Every task is load-bearing.**
  - T1 is item 1.
  - T2 is the core of items 2–6.
  - Without T3, nothing reaches the descriptor or the form.
  - Without T4, `notAdded` is half-wired.
  - T5 is the rule-5 fixes.

## Follow-up cards (the builder files these; they're not part of this PR)

1. **(walk) On kind, run these through `restart_with_services`:**
   - `pgvector/pgvector:pg17`, `timescale/timescaledb:latest-pg17` and JVM `apache/kafka`
   - a compose file with `["CMD", "pg_isready"]`
   - a hand-typed Postgres whose writable path is the data folder itself, to see the new error

   Check the board for TASK-1241's walk card (follow-up 6) first, and extend it rather than filing a duplicate. postgis has no arm64 image, so leave it out on kind.
2. **Postgres readiness.**
   - A Postgres service with no health check and no ports has no startup gate.
   - A socket `pg_isready` can pass while init's temporary server is running. It was seen flapping on postgis under emulation.

   Consider a default `pg_isready -h 127.0.0.1 -U postgres` gate for known Postgres images.
