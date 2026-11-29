# TASK-1235: Compose importer edge cases (implementation plan)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix four ways the compose importer misreads a pasted `docker-compose.yml`, with a test for each.

**Architecture:** Everything lives in `@ax/skills-parser`'s pure `translateComposeToServices`. It runs in the admin's browser, and its only caller is `packages/channel-web/src/lib/connector-form.ts:671`. Nothing changes in hooks, the wire or the UI. The dialog (`LegacyConnectorEditDialog.tsx:438-478`) already renders `drops` (`field on service (value)`), `invalid` (`name: reason`), `appServices` and `profiles` generically.

**Tech Stack:** TypeScript, js-yaml 4.3.2 (safe schema), zod 3, vitest.

**Spec:** `docs/plans/2026-11-12-sandbox-service-reach-design.md` §4.2. The card is TASK-1235, which came from the follow-up list in PR #1255. Decisions are in `.claude/memory/decisions/2026-11-29-TASK-1235.md`.

## Premises, checked against the built importer at 9ea1235fc

| Card case | Verdict | What the built importer does |
|---|---|---|
| `./pgdata` and `./.env` binds count as "your own app" | True | Both land in `appServices` (`mounts-source`), and so does `./data/redis:/data`. |
| `b: *x` makes dependents refuse as "undefined" | True, and worse | The error is `c depends_on "b", which is not defined in this profile`. With no dependent, `b` disappears and nothing reports it. |
| One unsafe writable path refuses the whole service | True, and worse | `tmpfs: /dev/shm` puts the whole service in `invalid`, and then a dependent refuses the whole import (A2). |
| `profiles: e2e` counts as having no profile | True | The service comes in under every profile, and `e2e` is missing from `profiles`. Docker compose itself refuses this shape: `services.emu.profiles must be a array`. |

**Case 2 needs a different fix than the card suggests.** Adding `b` to `selectedNames` and nothing else still leaves `b` unreported, and the refusal reason stays vague ("it could not be imported"). Importing `b` the way compose does means deleting the skip, and that brings alias amplification back. Measured: re-reading the mapping once per alias took 7.2 s on a 62 KB paste and 106 s on 208 KB, against 97 ms with the skip in place. The comment at `compose-translate.ts:504-508` says the skip stops a self-referencing service from "recursing forever". That's wrong, because nothing in the importer recurses. Its real job is to stop amplification. So the skip stays, and `b` gets reported (Task 4).

## Global Constraints

- No change to hooks, the wire or the UI, and no new dependency.
- Host bind mounts never cross into the sandbox and never become writable paths (I10). The existing test `never imports host bind mounts as writable paths` stays exactly as it is.
- Every untrusted value we echo into a drop or a reason goes through `echoValue`, which caps it at 200 characters.
- `isSafeWritablePath` keeps its name, because the hand-kept copies in `connectors/src/types.ts:270` and `sandbox-protocol/src/schemas.ts:229` refer to it by that name.
- `WritablePathSchema` stays inside the package. Don't export it from `src/index.ts`.
- To test, run `pnpm --filter @ax/skills-parser test compose-translate`. The `--filter` flag goes before the script name.
- All four tasks edit the same two files (`compose-translate.ts` and `__tests__/compose-translate.test.ts`). Run them in order, one at a time.

## Review Focus

1. `./data/:/app` is a folder named "data" mounted where the app's code lives, so it must stay the app. The existing A3 directory test already pins this, and Task 1 must not edit that test.
2. An unsafe path 300 characters long must be echoed cut short (at most 200 characters), not in full. Task 2's test covers this.
3. A relative tmpfs path (`scratch`) is silently ignored today, and the schema now refuses it. It must show up as a drop, not vanish. Task 2's test covers this.
4. `profiles: ""` and `profiles: [""]` must never put `''` into `profiles`. The picker's Radix `SelectItem` throws on an empty value (`@radix-ui/react-select` 2.2.6, `dist/index.mjs:823`). Task 3's test covers this.
5. An alias in a profile that wasn't chosen must not be reported, and 5000 aliases of one large service must not multiply the work. Task 4's tests cover this.

---

### Task 1: A data folder or a hidden name isn't the person's app [tier: mechanical]

**Files:**
- Modify `packages/skills-parser/src/compose-translate.ts`: the header's A3 sentence (:33-35), the `{@link}` in the `ComposeAppService` doc (:69-72), `looksLikeDirectory` (:342-356), and its one caller (:408).
- Test `packages/skills-parser/src/__tests__/compose-translate.test.ts`: the `which service is the person's own app (A3)` describe (:560).

**Interfaces:**
- Produces `function looksLikeSource(source: string, target: string | undefined): boolean`. It's private to the module and replaces `looksLikeDirectory`.

- [ ] **Step 1: Write the failing test** (add it to the A3 describe)

```ts
it('a data folder or a hidden-name bind is not your app: dropped and reported, and the service imports', () => {
  const r = translateComposeToServices(`
services:
  db:
    image: ${PINNED}
    ports: ["5432"]
    volumes: ["./pgdata:/var/lib/postgresql/data"]
  cache:
    image: ${PINNED_REDIS}
    ports: ["6379"]
    volumes:
      - type: bind
        source: ./data/redis
        target: /data
  web:
    image: ${PINNED}
    ports: ["8080"]
    volumes: ["./.env:/app/.env", "./.config:/root/.config"]
`);
  if (!r.ok) throw new Error(r.error);
  expect(r.appServices).toEqual([]);
  expect(r.services.map((s) => s.name)).toEqual(['db', 'cache', 'web']);
  expect(r.drops.filter((d) => d.field === 'volumes').map((d) => d.service)).toEqual(['db', 'cache', 'web']);
  // Still a host bind, so never a writable path (known data paths are TASK-1241).
  expect(r.services.map((s) => s.writablePaths)).toEqual([['/tmp'], ['/tmp'], ['/tmp']]);
});
```

- [ ] **Step 2: Run it and expect it to fail.** Run `pnpm --filter @ax/skills-parser test compose-translate -t 'data folder or a hidden-name'`. `appServices` should still list all three services.

- [ ] **Step 3: Replace `looksLikeDirectory` with `looksLikeSource(source, target)`.** The order of the checks matters:

```ts
/** Where a service keeps its data: `/var/lib/…` (postgres, mysql, rabbitmq) or `/data…` (redis, mongo, minio). */
const DATA_TARGET_RE = /^\/(?:var\/lib|data)(?:\/|$)/;

function looksLikeSource(source: string, target: string | undefined): boolean {
  if (target !== undefined && DATA_TARGET_RE.test(target)) return false; // that service's data
  const last = source.split('/').filter((s) => s !== '').at(-1) ?? '.';
  if (last === '.' || last === '..') return true; // the project itself
  if (last.startsWith('.')) return false; // hidden: config or state (.env, .config)
  return source.endsWith('/') || !last.includes('.'); // a folder, not one file
}
```

Call it at :408 as `looksLikeSource(source, target)`. Then update the comments:
- Rewrite the function's A3 doc comment. These count as source: `.`, `..`, or a folder (`src`, `app`, or anything with a trailing `/`). These don't, so the bind is dropped and reported while the service still imports: a single file (`init.sql`, `nginx.conf`), a hidden name (`.env`, `.config`), or a bind into a data path (`./pgdata` on `/var/lib/postgresql/data`).
- Change the header's "(A3: a single config-file bind doesn't)" so it names all three.
- Point the `{@link}` in the `ComposeAppService` doc at `looksLikeSource`.

- [ ] **Step 4: Run the whole file and expect it to pass.** Run `pnpm --filter @ax/skills-parser test compose-translate`. The existing directory test (`./src`, `./data/`, `.` and `../shared`, all mounted on `/app`) should pass without any edits.

- [ ] **Step 5: Commit** with the message `fix(skills-parser): a data folder or a hidden-name bind no longer marks the service as your app`

### Task 2: Drop only the unsafe writable path, and report it [tier: sensitive] (needs security-checklist)

**Files:**
- Modify `packages/skills-parser/src/service-descriptor.ts:113-118` to pull out the element schema.
- Modify `packages/skills-parser/src/compose-translate.ts`: the import, `MountReading` (:333-340), `readMounts`'s `addWritable` and its three callers (:364-405), a new drop push right after the binds drop (:544-546), and the header sentence about tmpfs and named volumes (:31-32).
- Test `packages/skills-parser/src/__tests__/compose-translate.test.ts:438-450`: **replace** `refuses unsafe writable paths from untrusted mounts`. That test asserts the whole-service refusal this card removes.

**Interfaces:**
- Produces `export const WritablePathSchema = z.string().max(PATH_LEN_MAX).refine(isSafeWritablePath, <the existing message, word for word>)` in `service-descriptor.ts`. `ServiceDescriptorSchema.writablePaths` becomes `z.array(WritablePathSchema).max(WRITABLE_PATHS_MAX).default([])`. Don't add it to `index.ts`.
- Adds `MountReading.unsafe: Array<{ field: 'tmpfs' | 'volumes'; path: string }>`.

- [ ] **Step 1: Replace the test** (same describe, same spot)

```ts
it('drops and reports each unsafe writable path, and the service still imports', () => {
  const long = '/' + 'x'.repeat(300);
  const r = translateComposeToServices(`
services:
  a:
    image: x@sha256:${'a'.repeat(64)}
    volumes: ["v:/", "w:/../etc", "data:/data"]
    tmpfs: ["/proc", "/dev/shm:size=1g", "scratch", "${long}", "/run"]
  b:
    image: x@sha256:${'a'.repeat(64)}
    depends_on: [a]
`);
  if (!r.ok) throw new Error(r.error);
  expect(r.invalid).toEqual([]);
  expect(r.order).toEqual(['a', 'b']);
  expect(r.services[0]!.writablePaths).toEqual(['/run', '/data', '/tmp']);
  expect(r.drops.every((d) => d.service === 'a')).toBe(true);
  // readMounts reads tmpfs before volumes, so the drops come out in this order.
  expect(r.drops.map((d) => [d.field, d.value])).toEqual([
    ['tmpfs', '/proc'],
    ['tmpfs', '/dev/shm'],
    ['tmpfs', 'scratch'],
    ['tmpfs', expect.stringMatching(/^\/x+…$/)],
    ['volumes', '/'],
    ['volumes', '/../etc'],
  ]);
  expect(r.drops[3]!.value!.length).toBeLessThanOrEqual(200);
});
```

- [ ] **Step 2: Run it and expect it to fail.** Today `a` lands in `invalid` (`writablePaths.0: …`), so `b`'s dependency refuses the import. The test throws `Refused: b depends_on a, which can't be imported (writablePaths.0: …)`.

- [ ] **Step 3: Implement it.**
  1. In `service-descriptor.ts`, pull out `WritablePathSchema` as described under Interfaces. Its doc comment should say it describes one entry, length-bounded and checked with `isSafeWritablePath`, and that it's exported within the package so the importer can drop just the entries it refuses.
  2. In `readMounts`, change the helper to `addWritable(p: unknown, field: 'tmpfs' | 'volumes')`:
     - A non-string is ignored, as it is today.
     - A string that `WritablePathSchema` accepts goes into `writable`.
     - Any other string goes into `unsafe`. That means a relative tmpfs path, which is silently ignored today, now gets reported.
  3. The `tmpfs:` loop passes `'tmpfs'`. The long-form `type: tmpfs` branch and the named-volume branch both pass `'volumes'`.
  4. In `translateComposeToServices`, right after the binds drop (and before the app-service `continue`s), push one drop per unsafe path: `{ service: name, field: u.field, value: echoValue(u.path) as string }`.
  5. In the header, add that a tmpfs or named-volume path the descriptor would refuse is dropped and reported on its own.

- [ ] **Step 4: Run the package and expect it to pass.** Run `pnpm --filter @ax/skills-parser test` for the whole package, because the golden-vector drift test and `service-descriptor.test.ts` pin the schema's verdicts, which shouldn't change. Then run `pnpm --filter @ax/skills-parser build`.

- [ ] **Step 5: Commit** with the message `fix(skills-parser): one unsafe writable path is dropped and reported instead of refusing the service`

### Task 3: A string `profiles` value is a one-item list [tier: mechanical]

**Files:**
- Modify `packages/skills-parser/src/compose-translate.ts:520-522`.
- Test `packages/skills-parser/src/__tests__/compose-translate.test.ts`: the sharded-stack describe, right after `imports only the chosen profile and lists all profiles` (:257).

**Interfaces:** No new exports. Task 4 reads the `svcProfiles: string[]` this task produces.

- [ ] **Step 1: Write the failing test**

```ts
it('a string profiles value is a one-item list, and an empty name is ignored', () => {
  const yaml = `
services:
  emu:
    image: ${PINNED}
    profiles: e2e
  db:
    image: ${PINNED_REDIS}
  blank:
    image: ${PINNED}
    profiles: ""
  blank-list:
    image: ${PINNED}
    profiles: [""]
`;
  const none = translateComposeToServices(yaml);
  if (!none.ok) throw new Error(none.error);
  expect(none.profiles).toEqual(['e2e']);
  expect(none.services.map((s) => s.name)).toEqual(['db', 'blank', 'blank-list']);
  const e2e = translateComposeToServices(yaml, { profile: 'e2e' });
  if (!e2e.ok) throw new Error(e2e.error);
  expect(e2e.services.map((s) => s.name)).toEqual(['emu', 'db', 'blank', 'blank-list']);
});
```

- [ ] **Step 2: Run it and expect it to fail.** `none.profiles` comes back as `['']`, and `emu` gets imported even though no profile was chosen.

- [ ] **Step 3: Implement it.** If `svc.profiles` is a string, turn it into `[svc.profiles]`. An array stays as it is, and anything else becomes `[]`. Then keep only the non-empty strings. Add a one-line comment: compose wants a list (docker compose refuses a bare string), we read a bare string as the one-item list it was meant to be, and an empty name can't be chosen or shown in the picker.

- [ ] **Step 4: Run the file and expect it to pass.** Run `pnpm --filter @ax/skills-parser test compose-translate`.

- [ ] **Step 5: Commit** with the message `fix(skills-parser): read profiles: e2e as the e2e profile`

### Task 4: Report an aliased service instead of skipping it silently [tier: sensitive] (needs security-checklist)

**Files:**
- Modify `packages/skills-parser/src/compose-translate.ts`: the header (:36-39), the `seen` WeakSet and its comment (:504-517), and the profile gate (:523-528).
- Test `packages/skills-parser/src/__tests__/compose-translate.test.ts`: the `a dependency that could not be imported (A2)` describe (:517).

**Interfaces:**
- Consumes `svcProfiles` from Task 3.
- Produces alias entries in `invalid` shaped `{ name, reason }`, with no `image`. The reason is exactly `` `a YAML alias of "${echoValue(firstName)}"; give it its own entry to import it` ``, and the tests pin that wording.

- [ ] **Step 1: Write the failing tests**

```ts
it('a second name for one service (b: *x) is reported, and a dependent says why it can\'t be imported', () => {
  const file = (extra = '', profiles = '') => `
services:
  a: &x
    image: ${PINNED}${profiles}
  b: *x
${extra}`;
  const reason = 'a YAML alias of "a"; give it its own entry to import it';
  const alone = translateComposeToServices(file());
  if (!alone.ok) throw new Error(alone.error);
  expect(alone.services.map((s) => s.name)).toEqual(['a']);
  expect(alone.invalid).toEqual([{ name: 'b', reason }]);

  const dep = translateComposeToServices(file(`  c:\n    image: ${PINNED_REDIS}\n    depends_on: [b]\n`));
  expect(dep).toEqual({ ok: false, error: `Refused: c depends_on b, which can't be imported (${reason})` });

  // Outside the chosen profile, an alias is left out like its first name, not reported.
  const off = translateComposeToServices(file('', '\n    profiles: [dev]'));
  if (!off.ok) throw new Error(off.error);
  expect(off.services).toEqual([]);
  expect(off.invalid).toEqual([]);
});

it('reads a service mapping once, however many names alias it', () => {
  // Measured 2026-11-29 on this exact shape: 14-44 ms when the mapping is read
  // once, 8 s when every alias re-reads it (106 s at 208 KB).
  const n = 5000;
  let yaml = `services:\n  s0: &x\n    image: ${PINNED}\n    volumes: [${Array(n).fill('a:/b').join(', ')}]\n`;
  for (let i = 1; i <= n; i++) yaml += `  s${i}: *x\n`;
  const t0 = performance.now();
  const r = translateComposeToServices(yaml);
  expect(performance.now() - t0).toBeLessThan(3000);
  if (!r.ok) throw new Error(r.error);
  expect(r.services.map((s) => s.name)).toEqual(['s0']);
  expect(r.invalid).toHaveLength(n);
});
```

- [ ] **Step 2: Run them and expect them to fail.** `b` is missing from `invalid`, the refusal says "not defined in this profile", and the timing test's `invalid` comes back empty.

- [ ] **Step 3: Implement it.**
  1. Replace `const seen = new WeakSet<object>()` with `const firstRead = new WeakMap<object, { name: string; selected: boolean }>()`.
  2. Where `seen.has` sits today, before any field of the mapping is read, check whether `firstRead` already has the mapping:
     - If it does, and its `selected` is true, add `name` to `selectedNames` and push `{ name, reason }` to `invalid`.
     - If it does, `continue` either way.
  3. Otherwise, work out `selected`: the service has no profile, or it names `opts.profile`. That's today's gate turned around. Then call `firstRead.set(svcRaw, { name, selected })`, and `continue` when it isn't selected.
  4. Don't delete the map or move its check below the profile read. The timing test pins why.
  5. Rewrite the stale comments (rule 5):
     - :504-508 says the WeakSet stops a self-referencing service from "recursing forever". Nothing here recurses: fields are read one level deep and `echoValue` is budgeted. What the map really does is stop N aliases from multiplying the work, so say that and point to the measurement.
     - The header at :36-39 says "guard cyclic alias/anchor graphs with a WeakSet (same as `parseSkillManifest`)". Fix it the same way. `parseSkillManifest`'s WeakSet really is a recursion guard, and this one isn't.

- [ ] **Step 4: Run the file and expect it to pass.** Run `pnpm --filter @ax/skills-parser test compose-translate`. `terminates on a cyclic anchor graph` and the nested-alias-bomb test should stay green.

- [ ] **Step 5: Commit** with the message `fix(skills-parser): report a YAML alias of another service instead of skipping it silently`

## Finish (builder, after Task 4)

- Add a changeset at `.changeset/compose-importer-edge-cases.md` with `'@ax/skills-parser': patch` and a short, plain summary of the four fixes in the CLAUDE.md voice.
- Run `pnpm build` first, because channel-web loads `@ax/skills-parser` from its `dist`. Then run `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`, and `pnpm lint`.
- Run `security-checklist` once for the whole PR, since the importer parses untrusted pasted YAML.
  - Sandbox escape: Task 2. Every writable path that crosses passes the same `WritablePathSchema` the descriptor uses, and the connectors and sandbox-protocol copies check it again. Binds still never cross.
  - Denial of service: Task 4's guard.
  - Prompt injection and supply chain: N/A. Give the reasons: no model sees this text, and nothing new is installed.
- No boundary review is needed, because no hooks change.

## Follow-ups (file these as cards, not part of this PR)

- **The unanchored digest regex is quadratic.** `/.+@sha256:[0-9a-f]{64}$/` took 4.6 s on a 40 KB string that doesn't match (measured).
  - The host's copy at `connectors/src/types.ts:286` has no `.max()` on `image`, so an admin-route write with a long image name could block the host's event loop.
  - Other copies: `skills-parser/src/service-descriptor.ts:35`, `compose-translate.ts:131`, `sandbox-protocol/src/schemas.ts:273` and `sandbox-subprocess/src/compose.ts:39`.
  - Fix: anchor it (`^[^@]+@sha256:…$`) and cap the length.
- **Merge-key amplification in the importer.** This already ships and isn't touched by this card. N services written as `sI: {<<: *x}` over one large mapping took 16.8 s on a 63 KB paste. A hardening card should bound the work per service (for example, cap how many services are read, or how long their lists can be).
