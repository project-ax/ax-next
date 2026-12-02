# TASK-1279: proxy trust on GKE (`AX_TRUST_PROXY=2`) and a boot line that names it — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Helm chart can tell the host how many proxies sit in front of it, the GKE overlay says `2` (Google's load balancer), and the host says at boot what it understood, so a wrong value shows up in the pod log.

**Architecture:** A new scalar chart value `http.trustedProxyHops` (default `""`) renders `AX_TRUST_PROXY` on the host container only when set; `gke-values.yaml` sets `2`. `@ax/http-server` gains a pure `describeProxyTrust(raw)` in `client-ip.ts` that reuses the request path's parser (`trustedProxyHops`), and `startAdmission()` writes its line once, right after `listening on`. Nothing about how requests are handled changes.

**Tech Stack:** TypeScript, vitest 5, Helm templates (`helm template` in the chart tests, `js-yaml`), `node:http`. No new dependency.

**Spec:** the card (condensed below) and `.claude/memory/decisions/2026-12-01-TASK-1279.md`, which holds each decision with its rationale and the alternatives turned down. Predecessor: TASK-1083 (#1282), `docs/plans/2026-11-30-task-1083-auth-rate-limit-client-ip.md` and `.claude/memory/decisions/2026-11-30-TASK-1083.md` (rows 9, 15, 16, 20).

## Spec

The card asks for:

- Set `AX_TRUST_PROXY=2` for GKE: a chart value that renders it on the host container, unset by default (kind and every other install keep trust off), `2` in the committed `gke-values.yaml`. The prod values file is gitignored, so adding it there is Vinay's deploy step. Document it in `deploy/GKE.md`.
- A boot line naming proxy trust as off, or on with n hops, parsed by the same `trustedProxyHops` the request path uses. Never an address. An unparseable non-empty value says so (it means off).
- Check `X-Forwarded-Proto` / cookie `Secure` under the hop count, and answer in the PR body what `=2` does to cookie `Secure`, Better Auth's scheme when `AX_PUBLIC_BASE_URL` is unset, and session `ip_address`.
- Acceptance: `helm template` with and without the GKE overlay shows the env var only with it; two clients behind a 2-hop appending proxy get separate sign-in buckets; the boot line prints the setting. A Docker-free test that drives the real listener is acceptable instead of kind.

Planning settled this (decisions rows in brackets; READ = source or vendor docs, MEASURED = run):

1. **The premise holds.** [row 1] Nothing under `deploy/` renders `AX_TRUST_PROXY`. The chart's generic `host.env` (rendered last) could carry it, so only a read-only look at the live values can say what prod has.
2. **Refined: "left at 1".** [row 1] Prod is most likely unset. Today's prod image predates #1282, so everyone shares one Better Auth bucket per path (TASK-1083 row 1, MEASURED). After #1282 with trust unset, people share per Google front end; at `1`, everyone shares the load balancer's own entry. `2` is right in every case.
3. **Already done:** `docs/dev/2026-04-26-google-oauth-setup.md:132-147` says `2` for Google's LB since #1282. No edit. The two-client acceptance is already a Docker-free test on the real listener and the real Better Auth limiter: `packages/auth-better/src/__tests__/client-ip-rate-limit.test.ts`, "behind Google's load balancer (AX_TRUST_PROXY=2), two clients get separate buckets". No new test; the builder re-runs it and cites it.
4. **The overlay doesn't reach every release.** [row 1] An upgrade that passes only a values file captured with `helm get values`, or uses `--reuse-values`, never reads `gke-values.yaml`. The deploy step adds `http.trustedProxyHops: 2` to that file. `deploy/GKE.md` says so (Task 3); the PR body says so to Vinay.
5. **X-Forwarded-Proto is right as it is.** [row 4] Any hop count above 0 turns it on, then only the first entry counts. Google's LB writes one `X-Forwarded-Proto` value but two `X-Forwarded-For` entries (READ), so a rule that counted n entries from the right would find no second entry, fall to `http`, and drop `Secure` from every prod cookie. No code change; a comment on the test row that pins it.
6. **The boot line** [row 2] is `describeProxyTrust` in http-server, printing only the parsed number, never the raw value (an operator used to Express's `trust proxy` may have written an address or a CIDR there).
7. **The chart value** [row 3] is a scalar, `http.trustedProxyHops`, because a `host.env` list is replaced wholesale by any later values file that sets `host.env`.

## Global Constraints

- Edit only: `packages/http-server/src/client-ip.ts`, `packages/http-server/src/plugin.ts`, three test files under `packages/http-server/src/__tests__/` (one new), one new `.changeset/` file, `deploy/charts/ax-next/templates/host/deployment.yaml`, `deploy/charts/ax-next/values.yaml`, `deploy/charts/ax-next/gke-values.yaml`, `deploy/charts/ax-next/__tests__/render.test.ts`, `deploy/charts/ax-next/__tests__/env-shape.test.ts`, `deploy/GKE.md`, and this card's memory shards.
- The `AX_TRUST_PROXY` grammar is unchanged and lives only in `trustedProxyHops` (`/^[1-9][0-9]?$/`). The boot line calls it; the chart does not re-check it.
- No log line carries an address or the raw `AX_TRUST_PROXY` value. The line prints only the parsed whole number.
- Chart default: nothing rendered for the default values, `kind-dev-values.yaml`, or a set value of `""` or `0`. Only `gke-values.yaml` sets `2`.
- No hook, payload or `HttpRequest` change, so no boundary review. `describeProxyTrust` is not exported from `packages/http-server/src/index.ts`.
- No deployment specifics in committed files: no real hostnames, project ids, cluster names or private addresses (`scripts/__tests__/no-deployment-specifics-committed.test.js`). In tests, client addresses come from `203.0.113.0/24`, `198.51.100.0/24`, `2001:db8::/32`; the chart tests reuse their existing `10.9.8.7` filestore fixture.
- Never run `kubectl` or `helm` against a cluster. `helm template` is local and fine. Never open the gitignored prod values file.
- `--filter` goes before the script (`pnpm --filter @ax/http-server test`). Every test in this plan is Docker-free. auth-better's tests read `@ax/http-server` from its `dist/`: run `pnpm --filter @ax/http-server build` before the auth-better acceptance run.
- Strings, verbatim (Task 1 owns them; Task 3 quotes them):
  - on: `proxy trust: on, 2 hops (AX_TRUST_PROXY=2)` (singular `1 hop` for 1)
  - unset or empty: `proxy trust: off (AX_TRUST_PROXY not set)`
  - anything else: `WARNING: proxy trust: off (AX_TRUST_PROXY is set, but not to a whole number from 1 to 99, so it is ignored)`
  - each written as `[ax/http-server] <text>\n`.

## Review Focus

1. **A value that isn't a hop count**: a typo, `true` from the old yes/no days, or an address or CIDR from the Express habit. Expect off, a `WARNING` line, and the value nowhere in the log. Pinned by Task 1's table rows and the boot test's address row.
2. **The overlay value never reaches the pod** (an upgrade from a captured values file, `--reuse-values`, a `host.env` entry that wins). Expect the boot line to say `off (AX_TRUST_PROXY not set)`, and `deploy/GKE.md` to say how to fix it. Pinned by Task 1's boot test row for unset; the fix is Task 3's text.
3. **Trust on while the public port is reachable around the load balancer.** Anyone who reaches port 9090 directly can write their own `X-Forwarded-For` and pick their key. Expect the GKE render's host NetworkPolicy to admit 9090 only from the host's namespace and Google's two front-end ranges. Pinned by Task 2's fenced-port test.
4. **An operator turning trust back off over the overlay with `0`.** Expect nothing rendered and so no warning. Pinned by Task 2's render row.
5. **A browser behind Google's LB** (no `X-Forwarded-Proto` of its own; the LB writes one `https`). Expect `https` and `Secure` under `2`. Pinned by the existing `request-protocol.test.ts` row `{ trust: '2', xfp: 'https' }`, annotated in Task 1.

## File map

| File | Change | Task |
|---|---|---|
| `packages/http-server/src/client-ip.ts` | new export `describeProxyTrust` | 1 |
| `packages/http-server/src/plugin.ts:136,340-342` | reword the per-request comment; write the line in `startAdmission()` | 1 |
| `packages/http-server/src/__tests__/client-ip.test.ts` | `describeProxyTrust` table | 1 |
| `packages/http-server/src/__tests__/proxy-trust-boot-line.test.ts` | new, real plugin through `createTestHarness` | 1 |
| `packages/http-server/src/__tests__/request-protocol.test.ts:58` | a comment on the `'2'` row | 1 |
| `.changeset/proxy-trust-boot-line.md` | new | 1 |
| `deploy/charts/ax-next/templates/host/deployment.yaml:195` | render `AX_TRUST_PROXY` | 2 |
| `deploy/charts/ax-next/values.yaml:572-587` | `http.trustedProxyHops: ""` and its comment | 2 |
| `deploy/charts/ax-next/gke-values.yaml:210-217` | `http.trustedProxyHops: 2` and its comment | 2 |
| `deploy/charts/ax-next/__tests__/render.test.ts:734` | new `describeIfHelm` block | 2 |
| `deploy/charts/ax-next/__tests__/env-shape.test.ts:158-192,293` | `EXTERNAL_READERS` entry; one test | 2 |
| `deploy/GKE.md:2191,2490` | new subsection in Step 6; one acceptance item | 3 |

Commit the plan and the decisions shard first (`docs: TASK-1279 plan and decisions shard`). Tasks 1 and 2 touch different packages and can run in parallel. Task 3 only quotes the fixed strings and key name above, so it can too.

---

### Task 1: http-server names its proxy trust at boot [tier: integration]

Security note input (no security-checklist task of its own): the line reads operator config, never request content, and must never print an address. The PR-level security note covers it.

**Files:**
- Modify: `packages/http-server/src/client-ip.ts`
- Modify: `packages/http-server/src/plugin.ts` (`:136` comment, `startAdmission()` after the `listening on` write at `:340-342`)
- Modify: `packages/http-server/src/__tests__/client-ip.test.ts`
- Create: `packages/http-server/src/__tests__/proxy-trust-boot-line.test.ts`
- Modify: `packages/http-server/src/__tests__/request-protocol.test.ts` (the `{ trust: '2', xfp: 'https' }` row)
- Create: `.changeset/proxy-trust-boot-line.md`

**Interfaces:**
- Consumes: `trustedProxyHops(raw: string | undefined): number` (client-ip.ts, unchanged).
- Produces: `export function describeProxyTrust(raw: string | undefined): string` in `client-ip.ts`, returning the text without the `[ax/http-server] ` prefix. Internal: not added to `index.ts`.

- [ ] **Step 1: Write the failing table test** in `client-ip.test.ts` (import `describeProxyTrust` beside the two existing imports):

```ts
describe('describeProxyTrust', () => {
  const OFF = 'proxy trust: off (AX_TRUST_PROXY not set)';
  const BAD =
    'WARNING: proxy trust: off (AX_TRUST_PROXY is set, but not to a whole number from 1 to 99, so it is ignored)';
  const ROWS: Array<[string | undefined, string]> = [
    [undefined, OFF], ['', OFF],
    ['1', 'proxy trust: on, 1 hop (AX_TRUST_PROXY=1)'],
    ['2', 'proxy trust: on, 2 hops (AX_TRUST_PROXY=2)'],
    ['99', 'proxy trust: on, 99 hops (AX_TRUST_PROXY=99)'],
    ['0', BAD], ['100', BAD], ['01', BAD], [' 2', BAD], ['2 ', BAD], ['true', BAD], ['1.5', BAD],
    // An operator used to Express's `trust proxy` may write an address or a CIDR here. Never echoed.
    ['198.51.100.7', BAD], ['203.0.113.0/24', BAD], ['2001:db8::7', BAD],
  ];
  it.each(ROWS)('describeProxyTrust(%j) → %j', (raw, text) => expect(describeProxyTrust(raw)).toBe(text));
  it.each(ROWS)('describeProxyTrust(%j) says on exactly when trustedProxyHops does', (raw) =>
    expect(describeProxyTrust(raw).startsWith('proxy trust: on')).toBe(trustedProxyHops(raw) > 0));
});
```

- [ ] **Step 2: Write the failing boot test** `proxy-trust-boot-line.test.ts`. Copy `request-client-ip.test.ts`'s setup (save `AX_TRUST_PROXY` before each test, restore after; `createHttpServerPlugin({ host: '127.0.0.1', port: 0, cookieKey: randomBytes(32), allowedOrigins: ['http://localhost'] })`). Install `vi.spyOn(process.stderr, 'write')` (pass-through is fine) BEFORE `await createTestHarness({ plugins: [plugin] })`, since `startAdmission()` runs inside it; collect `spy.mock.calls.map((c) => String(c[0]))` and `mockRestore()` in a `finally`, then `harness.close({ onError: () => {} })`.

```ts
it.each([
  [undefined, '[ax/http-server] proxy trust: off (AX_TRUST_PROXY not set)\n'],
  ['2', '[ax/http-server] proxy trust: on, 2 hops (AX_TRUST_PROXY=2)\n'],
  ['198.51.100.7', '[ax/http-server] WARNING: proxy trust: off (AX_TRUST_PROXY is set, but not to a whole number from 1 to 99, so it is ignored)\n'],
])('AX_TRUST_PROXY=%j: the boot writes exactly one proxy trust line, %j', async (raw, line) => {
  // …set or delete process.env.AX_TRUST_PROXY, boot, capture `lines`…
  expect(lines.filter((l) => l.includes('proxy trust'))).toEqual([line]);
  expect(lines.some((l) => l.includes('198.51.100.7'))).toBe(false);
});
```

- [ ] **Step 3: Run both and see them fail**

Run: `pnpm --filter @ax/http-server exec vitest run src/__tests__/client-ip.test.ts src/__tests__/proxy-trust-boot-line.test.ts`
Expected: FAIL. `describeProxyTrust` doesn't exist yet (its rows fail, or the file fails to load), and every boot row finds `[]` where it wants one line. Paste the red output into the PR body.

- [ ] **Step 4: Implement `describeProxyTrust(raw: string | undefined): string`** in `client-ip.ts`, after `trustedProxyHops`. It calls `trustedProxyHops(raw)`: above 0 → the on text with the parsed number; `raw` undefined or `''` → the off text; anything else → the `WARNING` text. Its doc comment says it shares the request path's parser so the line can't disagree with requests, and never repeats the raw value because it may be an address.

- [ ] **Step 5: Write the line.** In `plugin.ts` `startAdmission()`, right after the `listening on` write: `` process.stderr.write(`[ax/http-server] ${describeProxyTrust(process.env.AX_TRUST_PROXY)}\n`) ``, importing `describeProxyTrust` beside `resolveClientIp`. Reword `:136` to: `// Read per request: tests flip AX_TRUST_PROXY between requests. startAdmission() reads it once more, only for the boot line.`

- [ ] **Step 6: Annotate the X-Forwarded-Proto row.** In `request-protocol.test.ts`, on `{ trust: '2', xfp: 'https', protocol: 'https' }`, add: `// Google's LB writes one X-Forwarded-Proto value but two X-Forwarded-For entries: the hop count only turns the scheme on, it never picks an entry (TASK-1279).`

- [ ] **Step 7: Run the package and its types**

Run: `pnpm --filter @ax/http-server test && pnpm --filter @ax/http-server build`
Expected: all pass, tsc clean.

- [ ] **Step 8: Changeset** `.changeset/proxy-trust-boot-line.md`, `'@ax/http-server': patch`, in the project voice, about three sentences: at startup the host now says in one line whether it trusts a proxy in front of it (quote the on and off lines); a value it can't read gets a `WARNING` and still means off, and the line never repeats that value because it might be an address; the Helm chart sets it with `http.trustedProxyHops`, off by default, `2` in `gke-values.yaml` for Google's load balancer.

- [ ] **Step 9: Commit**

```bash
git add packages/http-server/src .changeset/proxy-trust-boot-line.md
git commit -m "[TASK-1279] http-server names its proxy trust at boot"
```

---

### Task 2: the chart can turn proxy trust on, and the GKE overlay does [tier: sensitive]

Needs the **security-checklist** skill: this is the config that makes the host trust client-influenced headers (`X-Forwarded-For`, `X-Forwarded-Proto`) in production, and it is only safe while the public port is fenced to the load balancer.

**Files:**
- Modify: `deploy/charts/ax-next/templates/host/deployment.yaml` (after the `allowedOrigins` if/else, which ends at `:195`)
- Modify: `deploy/charts/ax-next/values.yaml` (the `http:` block and its comment, `:572-587`)
- Modify: `deploy/charts/ax-next/gke-values.yaml` (the `http:` block and its comment, `:210-217`)
- Modify: `deploy/charts/ax-next/__tests__/render.test.ts` (new block after the `lbHealthCheckCidrs` block, which ends at `:734`)
- Modify: `deploy/charts/ax-next/__tests__/env-shape.test.ts` (`EXTERNAL_READERS` at `:158-192`; a test after the TASK-326 one, which ends at `:293`)

**Interfaces:**
- Produces: values key `http.trustedProxyHops` (default `""`); env `AX_TRUST_PROXY` on the host container, value the key quoted, rendered only when the key is truthy. Task 3 documents both.

- [ ] **Step 1: Write the failing render tests** in `render.test.ts`:

```ts
describeIfHelm('ax-next chart: proxy trust (TASK-1279)', () => {
  const GKE = ['-f', GKE_VALUES, '-f', CONTENT_ORIGIN_FIXTURE, '--set', 'sandbox.filestore.server=10.9.8.7'];
  it.each([
    ['defaults', [] as string[], [] as EnvVar[]],
    ['kind-dev-values.yaml', ['-f', KIND_VALUES], []],
    ['gke-values.yaml', GKE, [{ name: 'AX_TRUST_PROXY', value: '2' }]],
    ['gke-values.yaml turned back off with 0', [...GKE, '--set', 'http.trustedProxyHops=0'], []],
  ])('%s: AX_TRUST_PROXY renders as %j', (_label, args, expected) =>
    expect(findHostEnv(helmTemplate(args)).filter((e) => e.name === 'AX_TRUST_PROXY')).toEqual(expected));

  it('gke-values.yaml: the public port admits only the host namespace and the load balancer ranges', () => {
    // Trust is on in this overlay, so anyone who reached 9090 around the LB could pick their own key.
    // Find the 'ax-test-ax-next-host-network' NetworkPolicy and cast its ingress the way the
    // lbHealthCheckCidrs block above does; `publicRules` = the rules whose ports include 9090.
    expect(publicRules.length).toBeGreaterThan(0);
    expect(publicRules.every((r) => (r.from ?? []).length > 0)).toBe(true); // an empty `from` admits everyone
    const peers = publicRules.flatMap((r) => r.from ?? []);
    expect(peers).toHaveLength(3);
    expect(peers).toEqual(expect.arrayContaining([
      { namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'default' } } },
      { ipBlock: { cidr: '35.191.0.0/16' } },
      { ipBlock: { cidr: '130.211.0.0/22' } },
    ]));
  });
});
```

Unlike most packages, the chart's `tsconfig.json` includes `__tests__/`, so `pnpm build` type-checks these files. If `it.each` inference widens the rows, type the table the way `SHIPPED_RENDERS` is typed (`ReadonlyArray<readonly [label: string, args: readonly string[], expected: EnvVar[]]>`).

- [ ] **Step 2: Write the failing env-shape test.** Add `'AX_TRUST_PROXY'` to `EXTERNAL_READERS` with a comment: read by `@ax/http-server` on every request (`client-ip.ts`), not by the preset loader; stamped only when `http.trustedProxyHops` is set (TASK-1279). Add, after the TASK-326 test, `it('proxy trust, when set, is stamped and is not an orphan env var (TASK-1279)')`: `renderHostDeployment(['--set', 'http.trustedProxyHops=2'])`, expect the container's `AX_TRUST_PROXY` env value to be `'2'`, then the same orphan check as the TASK-326 test (`[...envKeysOf(dep)]` minus loader reads and `EXTERNAL_READERS` equals `[]`).

- [ ] **Step 3: Run them and see them fail**

Run: `AX_REQUIRE_HELM=1 pnpm --filter @ax/chart-tests exec vitest run __tests__/render.test.ts __tests__/env-shape.test.ts -t "TASK-1279"`
Expected: FAIL on the `gke-values.yaml` row (`[]` where it wants `[{ name: 'AX_TRUST_PROXY', value: '2' }]`) and on the env-shape test (no `AX_TRUST_PROXY`). The defaults, kind, `0` and fenced-port tests already pass; they guard what must not change. Paste the red output into the PR body.

- [ ] **Step 4: Render it.** In `deployment.yaml`, after the `{{- end }}` at `:195`, add a comment (how many proxies in front of the public listener append to `X-Forwarded-For`; read by `@ax/http-server` on every request, not the preset loader, see env-shape's external readers; empty or `0` renders nothing, which is off; `gke-values.yaml` sets 2), then:

```yaml
            {{- with .Values.http.trustedProxyHops }}
            - name: AX_TRUST_PROXY
              value: {{ . | quote }}
            {{- end }}
```

- [ ] **Step 5: The default.** In `values.yaml`, add `trustedProxyHops: ""` to `http:` and extend the comment above it, in plain words: it is stamped as `AX_TRUST_PROXY`; empty or `0` means trust is off (the client is whoever opened the connection, `X-Forwarded-For` and `X-Forwarded-Proto` ignored); set exactly the number of entries your proxies append (`1` behind one proxy that appends the address it saw, `2` behind Google's load balancer, which `gke-values.yaml` sets); on, it also takes the scheme from `X-Forwarded-Proto`, so cookies get `Secure` behind a TLS proxy; too low and everyone shares the proxy's sign-in limit, too high and a client picks its own address; only when those proxies are the only way to the public port; the host logs one `proxy trust:` line at boot.

- [ ] **Step 6: The GKE overlay.** In `gke-values.yaml`, add `trustedProxyHops: 2` to `http:` (after `allowedOrigins`, no `>>> EDIT` marker: it is a property of Google's load balancer, not of one deployment). Extend the comment above `http:`: Google's load balancer appends `<client>,<load balancer>` to `X-Forwarded-For`, so the client is the 2nd entry from the right; this also lets `X-Forwarded-Proto` count, so the session cookie gets `Secure`; it is safe only because the NetworkPolicies above admit the public port from the load balancer's ranges and the host's namespace alone; after a deploy the host log should say `proxy trust: on, 2 hops` (deploy/GKE.md, "Proxy trust").

- [ ] **Step 7: Run the chart suites and the repo guards**

Run: `AX_REQUIRE_HELM=1 pnpm --filter @ax/chart-tests test && pnpm --filter @ax/chart-tests build && pnpm test:scripts`
Expected: all pass (the `build` is `tsc` over the tests), including `no-deployment-specifics-committed.test.js` (the overlay keeps its placeholders).

- [ ] **Step 8: Commit**

```bash
git add deploy/charts/ax-next
git commit -m "[TASK-1279] chart: http.trustedProxyHops renders AX_TRUST_PROXY; GKE overlay sets 2"
```

---

### Task 3: deploy/GKE.md explains proxy trust [tier: mechanical]

**Files:**
- Modify: `deploy/GKE.md` (a new `###` subsection between "Lock down `/chat`" and "Apps connector bridge (optional)", i.e. before `:2192`; one checklist item in "Acceptance checks", after the `level >= warn` item at `:2490-2491`)

**Interfaces:**
- Consumes: the key `http.trustedProxyHops` and the env `AX_TRUST_PROXY` (Task 2); the three line texts in Global Constraints (Task 1).

- [ ] **Step 1: Write the subsection** `### Proxy trust: count people, not the load balancer`, in the doc's voice (we, short sentences). It covers, in this order:
  - Google's load balancer adds two addresses to `X-Forwarded-For`, the person's and then its own. `gke-values.yaml` tells the host so with `http.trustedProxyHops: 2` (the pod sees `AX_TRUST_PROXY=2`): the person is the 2nd entry from the right, and anything further left was written by their own browser or proxy, so the host never looks at it.
  - What it turns on: sign-in rate limits count each person (without it, people share a limit with everyone on the same Google front end); the sign-in cookie gets `Secure` (the scheme comes from the load balancer's `X-Forwarded-Proto`); sign-in sessions record the person's address (an IPv6 address as its /64) instead of the front end's; and if `onboarding.publicBaseUrl` isn't set, sign-in builds `https://` callback URLs instead of `http://` ones.
  - Rule 1, the load balancer must be the only way in: the chart's NetworkPolicy admits the public port only from `networkPolicies.lbHealthCheckCidrs` and the host's namespace, and the cluster must enforce NetworkPolicies (Autopilot always does; a Standard cluster with `--enable-dataplane-v2`, Step M1). Never turn it on for kind or a port-forward.
  - Rule 2, the number must be exact: lower and everyone counts as the load balancer; higher and anyone can pick their own address. Another proxy in front of Google's adds its own entries.
  - The check, as a fenced block: `kubectl logs -n ax-next deploy/ax-next-host | grep 'proxy trust'`, expecting `[ax/http-server] proxy trust: on, 2 hops (AX_TRUST_PROXY=2)`. Then: `proxy trust: off (AX_TRUST_PROXY not set)` means the setting didn't reach the pod; a `WARNING: proxy trust: off` line means it did but isn't a whole number from 1 to 99.
  - Upgrading an existing deployment: the install in this step passes `gke-values.yaml` first, so the next upgrade picks it up. Upgrades that pass only your own values file (for example one saved from `helm get values`) or use `--reuse-values` don't read `gke-values.yaml`: add `http:` / `trustedProxyHops: 2` to that file (a yaml block), or `--set http.trustedProxyHops=2`. If your values set `AX_TRUST_PROXY` under `host.env`, delete that entry: `host.env` renders last and would win. To turn it off again, `http.trustedProxyHops: 0`.

- [ ] **Step 2: Add the acceptance item** after the `level >= warn` item: ``- [ ] The host log says `proxy trust: on, 2 hops` ([Proxy trust](#proxy-trust-count-people-not-the-load-balancer)).``

- [ ] **Step 3: Run the guards that read the docs**

Run: `pnpm test:scripts`
Expected: pass (`no-deployment-specifics-committed`, `docs-zsh-tied-variables` and the GKE.md readers).

- [ ] **Step 4: Commit**

```bash
git add deploy/GKE.md
git commit -m "[TASK-1279] GKE.md: proxy trust behind Google's load balancer"
```

---

## Branch gate

- `pnpm build`, `pnpm lint`, and `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts` (CLAUDE.md; Docker-backed packages need `DOCKER_HOST` set as the run's standing constraints say). If the full run is too slow on the shared machine, at minimum: http-server, chart-tests (`AX_REQUIRE_HELM=1`), the auth-better acceptance file below, `test:scripts`, `test:eslint-rules`, and say so in the PR body.
- Acceptance, Docker-free, after `pnpm --filter @ax/http-server build`: `pnpm --filter @ax/auth-better exec vitest run src/__tests__/client-ip-rate-limit.test.ts`. Its third test is the card's two-clients-behind-2-hops check on the real listener and the real Better Auth limiter (`[404, 404, 404, 429, 404]`). Not a kind measurement; say so.
- Optional evidence for the PR body (local, no cluster): `helm template ax-test deploy/charts/ax-next` with and without `-f deploy/charts/ax-next/gke-values.yaml` (plus the same fixtures the chart tests pass), grepped for `AX_TRUST_PROXY`.

## PR body inputs

**What `AX_TRUST_PROXY=2` does behind Google's load balancer** (READ from the code):

1. **Cookie `Secure`:** http-server decides the scheme once per request, and the same decision sets `Secure`. With trust on, the load balancer's `X-Forwarded-Proto: https` makes it `https`, so every cookie http-server writes without an explicit `secure` gets `Secure`, `ax_auth_session` included. auth-better forces `secure: true` only under `NODE_ENV=production`, which neither the image nor the chart sets, so with trust off prod issues that cookie without `Secure` today (from the code; the live check is the orchestrator's). Better Auth's own cookies (the OAuth state cookie) don't change: its pinned https `baseURL` already decides theirs. Cookies issued before the deploy keep their old flags until the next sign-in.
2. **Better Auth's scheme with `AX_PUBLIC_BASE_URL` unset:** `https`. `betterAuthUrl` builds the request URL from `req.protocol`, and Better Auth takes its per-request base URL, trusted origin and OAuth `redirect_uri` from it. On GKE the overlay sets `onboarding.publicBaseUrl`, which pins `baseURL` and `trustedOrigins`, so nothing changes there (worth confirming in the live values).
3. **Session `ip_address`:** the person's address as the load balancer saw it (IPv4 as is, IPv6 as its /64, IPv4-mapped unwrapped, by Better Auth's `normalizeIP`). With trust off after #1282 it is a Google front end's address; on the image prod runs today it is empty. Nothing in AX reads the column. **Vinay's call before deploying:** this card keeps Better Auth's default. If real addresses shouldn't be stored, say so and a follow-up drops them at session create (`disableIpTracking` would switch the rate limiter off, so it isn't the switch).
4. **`X-Forwarded-Proto`:** it does not use the hop count. Any n above 0 turns it on, then only its first entry counts (`https`, any case), Express's rule. Google documents the load balancer writing one value (`X-Forwarded-Proto: [http | https]`) while appending two `X-Forwarded-For` entries; it doesn't say whether it overwrites a client's own. Browsers never send one, so people get the load balancer's value. If it appends, a client that sends its own picks only the scheme of its own response. Counting n entries from the right would break GKE (one value, no second entry, so `http` and no `Secure`); `request-protocol.test.ts`'s `'2'` row pins that.

**Deploy note (Vinay):** add `http.trustedProxyHops: 2` to the prod values file (an upgrade from that file alone doesn't read `gke-values.yaml`). If the live values carry `AX_TRUST_PROXY` in `host.env`, remove it. Before: confirm read-only that `onboarding.publicBaseUrl` is set, NetworkPolicies are on with the two front-end ranges, and the cluster runs Dataplane V2. This card's only line in the server dry run is the `AX_TRUST_PROXY` env entry (other chart changes since the last deploy show up too, as usual with `-f`). After: the host log shows `[ax/http-server] proxy trust: on, 2 hops (AX_TRUST_PROXY=2)`, and a fresh sign-in's `ax_auth_session` shows `Secure`.

**Card claims refined:** prod is most likely unset rather than `1` (planning item 2); the Google OAuth doc already says `2`; the two-client acceptance test already existed (#1282).

**Security note:** run `security-checklist` over Task 2 (and Task 1's log line). Inputs: trust widens only what the load balancer's own entries decide; the TASK-1083 fallbacks still fail closed; runner pods can't reach port 9090 (the host NetworkPolicy admits them on the IPC and proxy ports only); the boot line logs no address and no raw value; no new dependency; no IPC, sandbox or plugin-loading change.
