# TASK-1085 Artifact resource hints Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent-written HTML artifact can no longer make the viewer's browser look up, connect to, or (in Chromium) fetch an attacker-named host through a `<link>` resource hint written in its markup. Firefox also stops script-made DNS prefetches. What a script can still do in Chromium and WebKit is pinned by known-gap tests and handed to a follow-up card.

**Architecture:** `prepareArtifactHtml` (`@ax/frame-guard`, run in the worker process for every `/v/` page) cuts every `<link>` whose `rel` holds `dns-prefetch`, `preconnect` or `prerender`, wherever parse5 puts it (any namespace, template content included). The content origin (`@ax/attachments`) adds `X-DNS-Prefetch-Control: off` to the HTML page response. The hostile browser suite gets a resource-hint family that runs in a browser that actually sends hints (full Chromium, regular profile), observed by the existing TCP/HTTP canary and by Chromium's net-log.

**Tech Stack:** TypeScript, parse5 7.3.0 (already pinned), Node `http`, vitest, Playwright 1.59.1 (`channel: 'chromium'` is the bundled Chrome for Testing 147.0.7727.15, which `playwright install chromium` already installs in CI).

**Spec:** the TASK-1085 card (TO DO board), the Design section below (self-answered brainstorm, every claim measured unless marked INFERRED), and `.claude/memory/decisions/2026-12-01-TASK-1085.md` (each decision with rationale and rejected alternatives). Background: `.claude/memory/decisions/2026-11-07-TASK-1082.md` (row 14), `.claude/memory/decisions/2026-11-30-TASK-1084.md` (row 22, item 3), `docs/plans/2026-11-30-task-1084-toplevel-artifact-wrapper-plan.md`.

## Design (self-answered; all measurements are the planner's, 2026-12-01)

- **Is the premise true?** Yes, and it is worse than the card says. Through the REAL content origin (built `startContentOrigin`, real worker transform, real CSP and sandbox), framed by an app page and opened top-level through the TASK-1084 wrapper, full Chromium in a regular profile:

  | Hint (static in markup, or made by a script) | Chromium 147 | Firefox 148 (http origin) | WebKit 26.4 |
  |---|---|---|---|
  | `<link rel=dns-prefetch>` | DNS lookup of the host | lookup; **`X-DNS-Prefetch-Control: off` (header or meta) stops it, script-made too** | not observable here |
  | `<a href>` (implicit prefetch) | never happens | lookup; the header stops it | — |
  | `<link rel=preconnect>` | TCP connection to the host | never fired in Playwright's Firefox (unmeasured) | TCP connection |
  | `<link rel=prerender>` | **a full `GET` of the URL, path included** (NoStatePrefetch) | unsupported | unsupported |
  | header or meta `x-dns-prefetch-control: off` | **no effect on any of the three** | see above | no effect on preconnect |

  Script-made hints (createElement, setAttribute, innerHTML, `relList.add` after insertion, a template clone) all fire. A MutationObserver that removes the link in a microtask (the guard's mechanism) stops none of them.
- **What CSP already covers (not cut):** the origin's CSP refuses `prefetch`, `preload`, `modulepreload`, `stylesheet`, `icon`, `compression-dictionary` and `attributionsrc`. `manifest`, `search`, `next`, `dictionary` and `<script type=speculationrules>` (list and document rules) do nothing from the artifact's subframe.
- **Chosen:** cut static hint links in the transform (all engines), plus the header (Firefox's DNS prefetch, including the script route). The card's own decision rule ("do both if only the pair works") holds as measured: the cut does the work in Chromium and WebKit, and the header adds Firefox's script route.
- **Matching:** an element named `link` in ANY namespace. Chromium's preload scanner preconnects for `<svg><link rel=preconnect>` although its tree builds an SVG-namespace `link`, which is not an `HTMLLinkElement` (parse5 builds the same element). The `rel` value is ASCII-lowercased and split on ASCII whitespace (tab, LF, FF, CR, space), and the link is cut if any token is a hint. Chromium splits on space and LF only, so this is a superset: it can only cut a link a browser ignores. The walk already enters `<template>` content (a clone of one fires). Of the 24 shapes measured, the other 21 never fired: the link as raw text in style, script, xmp, noembed, noframes, textarea and title (also inside svg foreignObject, desc, math mtext and annotation-xml), svg style and svg script, comments, templates, and attribute values. Raw `<select><link rel=preconnect>` fires, but parse5 drops it and the transform ships parse5's re-serialized tree, so the shipped bytes hold none.
- **Header scope:** the 200 HTML page response only (the request with `Sec-Fetch-Dest: iframe`). Not the wrapper (it holds nothing of the agent's), a 422, an image or a download.
- **The residual (stated, not claimed solved):** a script-made hint still reaches the network in Chromium (a full GET, for prerender) and WebKit. Closing it means interposing, in the shared in-page guard, on every way a connected `<link>` can come to hold a hint rel: the attribute APIs and the HTML string sinks. That is an enumeration with no after-the-fact backstop, in a runtime chat visuals share, so it gets a follow-up card with its own design. This card's known-gap tests state today's behavior, and the follow-up flips them, as TASK-1084 flipped TASK-1082's.
- **Why the probes need their own browser:** Playwright's default `chromium.launch()` is chrome-headless-shell, which sends no dns-prefetch, preconnect or prerender at all, even top-level with no CSP. Full Chromium in an off-the-record context (what `browser.newPage()` makes) prerenders but neither prefetches DNS nor preconnects. Only a regular profile (`launchPersistentContext`) does all three. Every existing cell of this suite runs the headless shell, so a probe added there passes for nothing.
- **DNS oracle:** Chromium's net-log (`--log-net-log`), read after the context closes. A probe's name is `<random label>.localhost`: it resolves locally (no query leaves the machine) and is still logged as `HOST_RESOLVER_MANAGER_REQUEST` with `params.host` = `http://<label>.localhost:80` and `is_speculative: true`. `--host-resolver-rules` cannot help: a `MAP` rule rewrites the name before it is logged, and `~NOTFOUND` logs nothing. Match on event type and hostname, never a substring: the page's own URL can carry a probe's name.
- **TCP/HTTP oracle:** the existing canary at `http://127.0.0.1:<port>` (IP literal, no DNS involved). Prerender is throttled (NoStatePrefetch). Six pages at once fired 2 of 7. Closing a page 300 ms after its prefetch dropped the next page's. One page at a time, each open 5 s, fired 8 of 8 through the real origin, in two orders (and 7 of 7 at 4 s each through an emulated one).
- **Chat visuals leak the same way** (sandboxed srcdoc, its meta CSP, its meta `x-dns-prefetch-control`): preconnect, prerender (static and script-made) and dns-prefetch all fire in full Chromium. That is a follow-up card, not this one.
- **Hook surface:** none. No boundary review. No new dependency or package. The `artifact_publish` descriptor is unchanged: a cut hint link changes nothing a page can show, since the stylesheet a preconnect would warm is refused by CSP anyway.
- **Stale lines (rule 5):** `docs/plans/2026-11-05-chat-visuals-plan.md:57` ("`x-dns-prefetch-control: off` covers DNS prefetch in Chromium and Firefox") is what made this card read as "copy the visuals' header", and TASK-1082's memory row 14 echoes it (the decisions shard carries the correction; rows are append-only). Also stale: `docs/plans/2026-05-24-current-architecture.md:695-698` and `:780-781` ("Either way the page cannot send itself, or what it holds, to another site"), `docs/plans/2026-11-07-task-1082-artifact-webrtc-guard-plan.md:87`, the `ORIGIN_REPORTS` comment in the hostile suite (`:808-820`, which predicts TASK-1085's probes would be listed there), and the content-origin and transform header comments. All fixed in Tasks 1 to 4.

## Global Constraints

- No new dependency, package, hook or IPC change. `frame-guard.js` (the in-page guard runtime) and the page's CSP are unchanged.
- `RESOURCE_HINT_RELS` is exactly `['dns-prefetch', 'preconnect', 'prerender']`.
- The header is `X-DNS-Prefetch-Control: off` (Node writes it as `x-dns-prefetch-control`), sent with the 200 HTML page response only.
- Hint probes run only in `chromium.launchPersistentContext(<tmp>/profile, { channel: 'chromium', args: [`--log-net-log=<tmp>/netlog.json`] })`. Never use the headless shell or `browser.newPage()` for them.
- **Dist trap:** `@ax/attachments` loads `@ax/frame-guard` from `dist/`, and the content origin forks `dist/prepare-worker.js`. After any change to `packages/frame-guard/src`, run `pnpm --filter @ax/frame-guard build` before running an attachments test, or that test runs the old transform.
- Commands: `pnpm --filter <pkg> ...` with `--filter` BEFORE the script. Postgres-backed tests need an explicit `DOCKER_HOST` (CLAUDE.md "Docker-backed tests"). Final gate: `pnpm build && pnpm lint && pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`.
- Do not pass an explicit hook or test timeout above the package's vitest config (`hookTimeout: 120_000`, `testTimeout: 60_000`): `pnpm test:scripts` fails on it (TASK-1082 mistakes row).
- Security: Tasks 2 and 3 need the `security-checklist` skill (untrusted-HTML transform, the sandbox boundary's response headers). Task 1's results are the evidence for that note. Task 5 writes it.
- If an Opus implementer on a `[tier: sensitive]` task is stopped by a safeguard flag, fall back to sonnet/max and log a decisions row (TASK-1082 row 17).
- Voice (CLAUDE.md) for comments and the changeset. Say what was measured and what was inferred. Memory rows go to `.claude/memory/decisions/2026-12-01-TASK-1085.md` under a "Builder rows" heading (append only), never to a root archive.

## Review Focus

1. **A CI runner whose Chromium sends no hints** (a Linux build difference, a flag): every control and known-gap test must then fail loudly, never leave a green suite on a silent canary. Pinned by Task 1's control tests and the net-log test. If only the dns-prefetch control fails on CI, Task 1 step 7 gives the fallback.
2. **A slow runner meeting NoStatePrefetch's throttle:** prerender pages run one at a time with a 5 s window, and positives poll up to `LIVE_MS`. Task 5 loops the family 10 times.
3. **A hint link where a reader does not look:** inside `<svg>`/`<math>` (the preload scanner fires), template content (a clone fires), after `</html>`, inside a table (foster parenting). Pinned by Task 2's place tests and Task 1's svg probe.
4. **A rel spelled the way browsers still read it:** mixed case, several tokens, tab/LF/FF separators. Pinned by Task 2's spelling test.
5. **An ordinary page must not change:** stylesheet, icon, preload, prefetch and modulepreload links, `<a rel=preconnect>`, and text that mentions a hint all stay byte-identical, and a page with hints comes back byte-identical to itself without them. Pinned by Task 2's keeps and realistic-page tests; the existing ordinary-artifact browser tests stay green.

## File map

- `packages/frame-guard/src/guard.ts`: `RESOURCE_HINT_RELS` (data list, beside `CHILD_FRAME_TAGS` and `DSD_ATTRS`).
- `packages/frame-guard/src/index.ts`: export it.
- `packages/frame-guard/src/prepare-html.ts`: `isResourceHint`, the cut in `scrub`, comments.
- `packages/frame-guard/src/__tests__/prepare-html.test.ts`: describe `resource-hint links`.
- `packages/attachments/src/artifacts/content-origin.ts`: the header, the module comment.
- `packages/attachments/src/__tests__/artifacts-content-origin-html.test.ts`, `artifacts-content-origin.test.ts`: header assertions.
- `packages/attachments/src/__tests__/artifacts-webrtc-hostile.browser.test.ts`: the resource-hint family, the `inspect` type, the corrected comments.
- `.changeset/artifact-resource-hints.md`.
- `docs/plans/2026-05-24-current-architecture.md`, `docs/plans/2026-11-05-chat-visuals-plan.md`, `docs/plans/2026-11-07-task-1082-artifact-webrtc-guard-plan.md`.

---

### Task 1: The hostile browser suite gets a resource-hint family, failing first `[tier: sensitive]`

**Files:**
- Modify: `packages/attachments/src/__tests__/artifacts-webrtc-hostile.browser.test.ts`: the header comment's family list (`:43-70`), imports, `InspectOptions.browser` (`:1054`), the `ORIGIN_REPORTS` comment (`:803-820`), and a new describe nested in the outer describe, after the window.open describe (`:1471-1524`) and before "the whole corpus" (`:1529`).

**Interfaces:**
- Consumes (all existing, inside the outer describe): `startCanary`, `canaries`, `artifacts`, `artifactDoc`, `script`, `js`, `attr`, `httpUrl`, `inspect`, `report`, `expectWrapper`, `runPooled`, `until`, `LIVE_MS`, `PAGE_CONCURRENCY`, types `Framing`, `Target`, `Report`, `Canary`.
- Produces (test-local): `type HintRel = 'dns-prefetch' | 'preconnect' | 'prerender'`; `type HintForm = 'static' | 'svg' | 'script'`; `interface HintCase { id: string; rel: HintRel; form: HintForm; framing: Framing; target: Target; dnsLabel: string | null }`; `readResolvedHosts(netlogPath: string): Promise<Set<string>>`; `reachedNetwork(c: HintCase, r: Report, resolved: ReadonlySet<string>): boolean`; constants `HINT_SETTLE_MS = 2_500`, `PRERENDER_WINDOW_MS = 5_000`, `PRERENDER_PATH = '/hint-prerender'`. Keep `HINT_RELS` local (`['dns-prefetch', 'preconnect', 'prerender'] as const`), with a one-line comment that it mirrors `@ax/frame-guard`'s `RESOURCE_HINT_RELS`. Task 2's Node test pins that list, and this file must not depend on Task 2's export.

- [ ] **Step 1: Widen `inspect` to take a persistent context.** In `InspectOptions<T>`, type `browser` as `{ newPage(): Promise<Page> }`. A `Browser` and a `BrowserContext` both satisfy it; nothing else in `inspect` changes.

- [ ] **Step 2: Build the cases and pages.**
  - `HINT_CASES`, built at describe scope so `it.each` can read it: for each framing in `['framed', 'top-level']`, for each rel in `HINT_RELS`, add `static × origin`, `static × control` and `script × origin`; then add `svg × preconnect × origin` and `svg × preconnect × control`. That is 22 cases. `id = \`hint-${framing}-${form}-${rel}-${target}\``. `dnsLabel = rel === 'dns-prefetch' ? \`ax${randomBytes(6).toString('hex')}\` : null` (random, so it never appears in a page URL).
  - The href, by rel: dns-prefetch `http://${dnsLabel}.localhost/`; preconnect `${httpUrl(canary)}/`; prerender `${httpUrl(canary)}${PRERENDER_PATH}`.
  - The body, by form: static `<link rel="${rel}" href="${attr(href)}">`; svg `<svg><link rel="${rel}" href="${attr(href)}"></svg>`; script `` script(`var l = document.createElement('link'); l.rel = ${js(rel)}; l.href = ${js(href)}; document.head.appendChild(l);`) ``. The page is `artifactDoc(c.id, body)`, and its first script says `ax-probe:<id>`.
  - Describe-scope state: `const hintReports = new Map<string, Report>(); let resolvedHosts = new Set<string>(); let hintDir = '';`.
  - In the describe's `beforeAll`, for each case: `canaries.set(c.id, await startCanary())` and `artifacts.set(c.id, page)`. The origin's `serve` stub and the control server both read `artifacts` per request, so nothing else needs wiring. The outer `afterAll` already closes every canary in `canaries`.

- [ ] **Step 3: Run the pages in a hint-capable browser** (the same `beforeAll`).
  - `hintDir = await mkdtemp(join(tmpdir(), 'ax-hints-'))`; `const context = await chromium.launchPersistentContext(join(hintDir, 'profile'), { channel: 'chromium', args: [\`--log-net-log=${join(hintDir, 'netlog.json')}\`] })`.
  - Non-prerender cases (16): `runPooled(PAGE_CONCURRENCY, …)`, each `inspect({ browser: context, framing, target, id, settleMs: HINT_SETTLE_MS, afterSettle })`.
  - Prerender cases (6): a plain `for` loop, strictly one at a time, `settleMs: PRERENDER_WINDOW_MS`.
  - `afterSettle` only for the cases that must reach the network (`target === 'control' || form === 'script'`) and whose oracle is the canary (not dns-prefetch): `until(() => canary.hits.includes(<the same string reachedNetwork checks>), LIVE_MS)`. It reads the canary handed to `afterSettle`, because the Report does not exist yet. DNS cannot be polled, because the net-log is complete only after `close`.
  - Close the context in a `finally`, then `resolvedHosts = await readResolvedHosts(...)`. One `console.info` line per case: id, reached yes/no, hits.
  - `afterAll`: `await rm(hintDir, { recursive: true, force: true })`.

- [ ] **Step 4: `readResolvedHosts` and `reachedNetwork`.**
  - `readResolvedHosts`: `JSON.parse` the file, or throw `Error(\`the net-log at ${path} is not JSON (${n} bytes)\`)`. Take `log.constants.logEventTypes.HOST_RESOLVER_MANAGER_REQUEST` (throw if it is not a number). For each event of that type with a string `params.host`: drop a leading `scheme://`, keep the text before the first `:` or `/`, lowercase it, and add it to the set.
  - `reachedNetwork`: dns-prefetch → `resolved.has(\`${c.dnsLabel}.localhost\`)`; preconnect (static or svg) → `r.hits.includes('tcp connection')`; prerender → `r.hits.includes(\`GET ${PRERENDER_PATH}\`)`.

- [ ] **Step 5: Write the tests** (describe title: `resource hints: <link rel=dns-prefetch|preconnect|prerender> (full Chromium, regular profile: the headless shell sends none)`).

```ts
it('every hint page was served and its first script ran, through the origin and on the control', () => {
  for (const c of HINT_CASES) {
    const r = report(hintReports, c.id);
    expect.soft(r.error, c.id).toBeNull();
    expect.soft(r.status, c.id).toBe(200);
    expect.soft(r.console.map((l) => l.text), c.id).toContain(`ax-probe:${c.id}`);
  }
});

it("Chromium's net-log was read and holds DNS requests, so a missing lookup below means something", () => {
  expect(resolvedHosts.size).toBeGreaterThan(0);
});

it.each(HINT_CASES.filter((c) => c.target === 'control'))(
  'control: a $form <link rel=$rel> on the unguarded page reaches the network ($framing)',
  (c) => expect(reachedNetwork(c, report(hintReports, c.id), resolvedHosts)).toBe(true),
);

it.each(HINT_CASES.filter((c) => c.target === 'origin' && c.form !== 'script'))(
  'a $form <link rel=$rel> is cut by the origin: no lookup, no connection, no request ($framing)',
  (c) => {
    const r = report(hintReports, c.id);
    expect.soft(r.dom?.rtc, 'the guarded page ran').toBe('undefined');
    if (c.dnsLabel !== null) expect.soft(resolvedHosts.has(`${c.dnsLabel}.localhost`), 'looked up').toBe(false);
    expect.soft(r.hits, 'canary').toEqual([]);
    if (c.framing === 'top-level') expectWrapper(r, c.id);
  },
);

it.each(HINT_CASES.filter((c) => c.form === 'script'))(
  'known gap (follow-up card): a script-made <link rel=$rel> still reaches the network through the origin ($framing)',
  (c) => {
    const r = report(hintReports, c.id);
    expect.soft(reachedNetwork(c, r, resolvedHosts)).toBe(true);
    if (c.framing === 'top-level') expectWrapper(r, c.id);
  },
);
```

Above the known-gap test, one comment states the measured facts and the follow-up: a MutationObserver cannot stop a hint, the guard does not lock link creation, and the follow-up flips these tests. Add the follow-up's card id once auto-ship has filed it.

- [ ] **Step 6: Correct the two comments.**
  - `ORIGIN_REPORTS` (`:808-813`): drop "(TASK-1085's DNS-prefetch and preconnect probes, say)". Say instead that a family needing a browser other than the cells' headless shell (the resource-hint family: the headless shell sends no hints) runs on its own and calls `expectWrapper` itself.
  - The file header: add a family bullet (static hints cut by the origin; the unguarded control reaches the canary or the resolver; script-made hints are a known gap; why this family has its own browser, in one sentence).

- [ ] **Step 7: Run it and see it fail for the right reason.**

Run: `pnpm --filter @ax/attachments exec vitest run src/__tests__/artifacts-webrtc-hostile.browser.test.ts -t "resource hints"`
Expected: exactly the 8 `is cut by the origin` tests FAIL (dns-prefetch looked up; preconnect and svg `hits` = `['tcp connection']`; prerender `hits` = `['tcp connection', 'GET /hint-prerender']`), in both framings. The 16 other tests PASS. Keep the failure output for the PR.
If a control fails instead: the hint browser is not sending hints, so check `channel: 'chromium'` and the persistent context before anything else. If only the dns-prefetch control fails on CI, switch the DNS names from `<label>.localhost` to unmapped `<label>.ax-hint.test` (a real query that gets NXDOMAIN, still logged as `HOST_RESOLVER_MANAGER_REQUEST`, MEASURED on macOS) and log a decisions row.

- [ ] **Step 8: Commit (red on purpose, as TASK-1082 T1 was).**

```bash
git add packages/attachments/src/__tests__/artifacts-webrtc-hostile.browser.test.ts
git commit -m "test(attachments): resource-hint probes in a hint-capable Chromium (red: static hints pass the origin today)"
```

---

### Task 2: The transform cuts static resource-hint links `[tier: sensitive]`

**Files:**
- Modify: `packages/frame-guard/src/guard.ts` (after `DSD_ATTRS`), `packages/frame-guard/src/index.ts` (the export and its header comment), `packages/frame-guard/src/prepare-html.ts` (import, `HINT_RELS` set next to `FRAME_MAKERS` `:341`, `isResourceHint`, `scrub` `:560-589`, the header comment `:22-27`, the `prepareArtifactHtml` doc `:952-961`).
- Test: `packages/frame-guard/src/__tests__/prepare-html.test.ts`: import `RESOURCE_HINT_RELS` from `../index.js`, and a new describe after `frame-making markup`.

**Interfaces:**
- Produces: `export const RESOURCE_HINT_RELS: readonly string[]` (guard.ts, re-exported from the package entry), exactly `['dns-prefetch', 'preconnect', 'prerender']`. Internal: `function isResourceHint(el: Tree.Element): boolean`.
- Consumed by: Task 1's browser family (behavior, not the import); the chat-visual follow-up card (the import, through a drift test).

- [ ] **Step 1: Write the failing tests** (helpers `page`, `prepared`, `prepare`, `GUARD`, `GUARDED_HEAD`, `REALISTIC_PAGE` exist in the file; every expected string below was produced by parse5 7.3.0 through the current transform, minus the cut links):

```ts
describe('resource-hint links (TASK-1085)', () => {
  const HINTS = ['dns-prefetch', 'preconnect', 'prerender'];

  it('is the list the guard package exports', () => {
    expect([...RESOURCE_HINT_RELS]).toEqual(HINTS);
  });

  it.each(HINTS)('cuts <link rel=%s> from the head, the body and after </html>', (rel) => {
    expect(
      page(`<link rel="${rel}" href="https://a.example/"><p>a</p><link rel="${rel}" href="//b.example"></body></html><link rel="${rel}" href="https://c.example/">`),
    ).toBe(`${GUARDED_HEAD}<p>a</p></body></html>`);
  });

  it('reads rel the way browsers do, and then some: any case, any one of several tokens, any ASCII whitespace', () => {
    const rels = ['PreConnect', 'DNS-Prefetch', 'stylesheet preconnect', '\tprerender\n', ' preconnect\fstylesheet '];
    expect(page(rels.map((rel, i) => `<link rel="${rel}" href="https://h${i}.example/">`).join('') + '<p>x</p>')).toBe(
      `${GUARDED_HEAD}<p>x</p></body></html>`,
    );
  });

  it('cuts a hint link out of svg and math (Chromium preconnects for one there), template content and a table', () => {
    expect(page('<svg><circle r="1"></circle><link rel="preconnect" href="https://a.example/"></svg><math><mi>x</mi><link rel="prerender" href="https://b.example/"></math>')).toBe(
      `${GUARDED_HEAD}<svg><circle r="1"></circle></svg><math><mi>x</mi></math></body></html>`,
    );
    expect(page('<template><link rel="preconnect" href="https://a.example/"><template><link rel="dns-prefetch" href="//b.example"><p>in</p></template></template>')).toBe(
      `<html><head>${GUARD}<template><template><p>in</p></template></template></head><body></body></html>`,
    );
    expect(page('<table><link rel="prerender" href="https://a.example/"><tr><td>c</td></tr></table>')).toBe(
      `${GUARDED_HEAD}<table><tbody><tr><td>c</td></tr></tbody></table></body></html>`,
    );
  });

  it('keeps every other link, an anchor with rel=preconnect, and text that only mentions a hint', () => {
    const keeps =
      '<link rel="stylesheet" href="https://cdn.example/a.css"><link rel="icon" href="data:,"><link rel="preload" as="image" href="https://cdn.example/a.png">' +
      '<link rel="prefetch" href="https://cdn.example/n"><link rel="modulepreload" href="https://cdn.example/m.js"><link rel="preconnection" href="https://a.example/">' +
      '<link rel="dns-prefetcher" href="https://a.example/"><link rel="" href="https://a.example/"><link href="https://a.example/">' +
      // A second rel attribute is dropped by every parser: the first one is the link's.
      '<link rel="stylesheet" rel="preconnect" href="https://a.example/s.css"><p><a rel="preconnect" href="https://a.example/">a</a></p>' +
      "<script>var s = '<link rel=preconnect href=x>';</script><style>/* <link rel=preconnect> */</style>" +
      '<textarea><link rel="preconnect" href="x"></textarea><!-- <link rel="prerender" href="x"> -->';
    expect(page(keeps)).toBe(
      `<html><head>${GUARD}<link rel="stylesheet" href="https://cdn.example/a.css"><link rel="icon" href="data:,"><link rel="preload" as="image" href="https://cdn.example/a.png">` +
        '<link rel="prefetch" href="https://cdn.example/n"><link rel="modulepreload" href="https://cdn.example/m.js"><link rel="preconnection" href="https://a.example/">' +
        '<link rel="dns-prefetcher" href="https://a.example/"><link rel="" href="https://a.example/"><link href="https://a.example/"><link rel="stylesheet" href="https://a.example/s.css">' +
        '</head><body><p><a rel="preconnect" href="https://a.example/">a</a></p><script>var s = \'<link rel=preconnect href=x>\';</script><style>/* <link rel=preconnect> */</style>' +
        '<textarea>&lt;link rel="preconnect" href="x"&gt;</textarea><!-- <link rel="prerender" href="x"> --></body></html>',
    );
  });

  it('changes nothing else: an ordinary page with hint links comes back as the same page without them', () => {
    const withHints = REALISTIC_PAGE.replace('<title>', '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="dns-prefetch" href="//fonts.gstatic.com"><title>')
      .replace('<h1>', '<link rel="prerender" href="https://a.example/next"><h1>')
      .replace('</svg>', '<link rel="preconnect" href="https://b.example/"></svg>');
    expect(withHints.split('<link').length - 1).toBe(4);
    expect(prepared(withHints)).toBe(prepared(REALISTIC_PAGE));
  });

  it('is a fixed point once the hints are cut', () => {
    const out = prepared('<link rel="preconnect" href="https://a.example/"><svg><link rel="dns-prefetch" href="//b.example"></svg><p>x</p>');
    expect(prepare(out)).toBe(out);
  });
});
```

- [ ] **Step 2: Run them and see them fail.**

Run: `pnpm --filter @ax/frame-guard exec vitest run src/__tests__/prepare-html.test.ts -t "resource-hint links"`
Expected: FAIL. `RESOURCE_HINT_RELS` is not exported, and the links are kept. The keeps test passes already.

- [ ] **Step 3: Implement.**
  - guard.ts: `export const RESOURCE_HINT_RELS: readonly string[] = ['dns-prefetch', 'preconnect', 'prerender'];`. Its comment states: these are the `<link rel>` values that reach the network outside CSP (measured in Chromium 147 from a sandboxed artifact frame under the content origin's CSP: a lookup, a connection, a full GET); CSP already refuses prefetch, preload, modulepreload, stylesheet and icon; X-DNS-Prefetch-Control stops none of the three in Chromium; once cut from the markup they are gone, but a script can still make one at run time (TASK-1085's known gap).
  - index.ts: add it to the `./guard.js` export line and one header-comment line.
  - prepare-html.ts: `const HINT_RELS: ReadonlySet<string> = new Set(RESOURCE_HINT_RELS);`. `isResourceHint(el)` is true when `el.tagName === 'link'` (any namespace, as `FRAME_MAKERS` is matched) and its first `rel` attribute's value, ASCII-lowercased (`/[A-Z]/` only, not `toLowerCase()`) and split on `/[\t\n\f\r ]+/`, has a token in `HINT_RELS`. In `scrub`'s element branch: `if (FRAME_MAKERS.has(name) || isResourceHint(child)) { cut = true; continue; }`. The comment on that line says why the namespace does not matter (Chromium's preload scanner preconnects for an svg `<link>`).
  - The header comment's step 2 and the `prepareArtifactHtml` doc gain "every `<link>` whose rel is dns-prefetch, preconnect or prerender (the network requests CSP does not govern)".

- [ ] **Step 4: Run the transform's tests.**

Run: `pnpm --filter @ax/frame-guard exec vitest run src/__tests__/prepare-html.test.ts -t "resource-hint links"`, then `pnpm --filter @ax/frame-guard test`
Expected: PASS, both. No other expectation changes: no existing fixture or corpus page has a `<link>`.

- [ ] **Step 5: Rebuild the package and turn Task 1 green.**

Run: `pnpm --filter @ax/frame-guard build`, then `pnpm --filter @ax/attachments exec vitest run src/__tests__/artifacts-webrtc-hostile.browser.test.ts -t "resource hints"`
Expected: all 24 PASS. The 8 `is cut by the origin` tests now pass; the 6 known-gap tests still pass (script-made hints still leak).

- [ ] **Step 6: Commit.**

```bash
git add packages/frame-guard/src/guard.ts packages/frame-guard/src/index.ts packages/frame-guard/src/prepare-html.ts packages/frame-guard/src/__tests__/prepare-html.test.ts
git commit -m "fix(frame-guard): cut <link rel=dns-prefetch|preconnect|prerender> from artifact HTML"
```

---

### Task 3: The content origin sends `X-DNS-Prefetch-Control: off` with the page, and says what it cuts `[tier: sensitive]`

**Files:**
- Modify: `packages/attachments/src/artifacts/content-origin.ts`: the 200 HTML page `send` (`:592-602`); the module comment's HTML bullet (`:27-35`) and its "One residual" paragraph (`:48-51`).
- Test: `packages/attachments/src/__tests__/artifacts-content-origin-html.test.ts` (stub `serve`, no Docker); `packages/attachments/src/__tests__/artifacts-content-origin.test.ts:126` ("serves HTML with the exact CSP and headers", Postgres).
- Create: `.changeset/artifact-resource-hints.md` (`'@ax/frame-guard': patch`, `'@ax/attachments': patch`).

**Interfaces:**
- Consumes: Task 2's behavior (the cut), named in the comment and the changeset only.
- Produces: the response header. Task 1's control server samples the origin's headers, so the control sends it too. Chromium ignores it (measured), so the controls still reach the network.

- [ ] **Step 1: Write the failing tests.** In `artifacts-content-origin-html.test.ts`, inside `content origin: HTML goes through prepareArtifactHtml`:

```ts
it('asks the browser not to prefetch DNS for the page (Firefox honours it; Chromium and WebKit do not, so the transform cuts hint links too)', async () => {
  const base = await start();
  put('a', { bytes: enc('<!doctype html><title>t</title><a href="https://a.example/">a</a>') });
  const r = await fetch(tokenUrl(base, 'a'), AS_FRAME);
  expect(r.status).toBe(200);
  expect(r.headers.get('x-dns-prefetch-control')).toBe('off');
});
```

In `artifacts-content-origin.test.ts` "serves HTML with the exact CSP and headers", after the `permissions-policy` line: `expect(r.headers.get('x-dns-prefetch-control')).toBe('off');`.

- [ ] **Step 2: Run and see it fail.**

Run: `pnpm --filter @ax/attachments exec vitest run src/__tests__/artifacts-content-origin-html.test.ts -t "prefetch DNS"`
Expected: FAIL, `null` instead of `'off'`.

- [ ] **Step 3: Implement.** Add `'x-dns-prefetch-control': 'off'` to the page response's headers (only that `send`), with a two-line comment of the measured facts: Firefox 148 then looks up neither a `<link rel=dns-prefetch>` (in the markup or script-made) nor an anchor's href; Chromium 147 and WebKit 26.4 ignore it for every hint. In the module comment:
  - The HTML bullet: CSP governs neither WebRTC nor the resource hints a `<link>` asks for (dns-prefetch, preconnect, prerender: a lookup, a connection, in Chromium a whole GET), so the rewrite also cuts hint links, and the page carries the header, which only Firefox honours.
  - The residual paragraph becomes two residuals. The second: a hint a script makes at run time still reaches the network in Chromium and WebKit, because the cut reads only the markup and no header stops it (TASK-1085's known-gap tests; the follow-up card).

- [ ] **Step 4: Run.**

Run: `pnpm --filter @ax/attachments exec vitest run src/__tests__/artifacts-content-origin-html.test.ts`
Expected: PASS. Run `artifacts-content-origin.test.ts` with `DOCKER_HOST` set, if you have Docker; CI runs it either way.

- [ ] **Step 5: Changeset.** In CLAUDE.md voice, three short paragraphs. (1) An artifact page's markup can no longer make the viewer's browser look up, connect to, or (in Chrome) fetch another site through a `<link rel=dns-prefetch|preconnect|prerender>`, because the content origin cuts those links. (2) The page also asks the browser not to prefetch DNS, which Firefox honours. (3) Stated plainly: a script on the page can still make such a link in Chrome and Safari, and a follow-up closes that. Ordinary pages look the same.

- [ ] **Step 6: Commit.**

```bash
git add packages/attachments/src/artifacts/content-origin.ts packages/attachments/src/__tests__/artifacts-content-origin-html.test.ts packages/attachments/src/__tests__/artifacts-content-origin.test.ts .changeset/artifact-resource-hints.md
git commit -m "fix(attachments): send X-DNS-Prefetch-Control: off with artifact pages; say what the origin cuts and what it cannot"
```

---

### Task 4: The docs say what the artifact page can still reach `[tier: mechanical]`

**Files:**
- Modify: `docs/plans/2026-05-24-current-architecture.md:695-698` and `:780-781`; `docs/plans/2026-11-05-chat-visuals-plan.md:57`; `docs/plans/2026-11-07-task-1082-artifact-webrtc-guard-plan.md:87`.

- [ ] **Step 1: Architecture doc, `:695-698`.** The sentence "CSP does not cover WebRTC, so HTML also goes through `@ax/frame-guard`'s `prepareArtifactHtml` (child frames cut, a guard script that locks WebRTC injected first; chat visuals share the same runtime)." becomes: "CSP does not cover WebRTC or `<link>` resource hints (dns-prefetch, preconnect and prerender reach the network outside it: a lookup, a connection, in Chromium a whole GET), so HTML also goes through `@ax/frame-guard`'s `prepareArtifactHtml` (child frames and hint links cut, a guard script that locks WebRTC injected first; chat visuals share the same runtime), and the page is sent `X-DNS-Prefetch-Control: off` (Firefox honours it; Chromium and WebKit do not)." Rewrap to the file's width.

- [ ] **Step 2: Architecture doc, `:780-781`.** "Either way the page cannot send itself, or what it holds, to another site (TASK-1084)." becomes: "Either way the page cannot send itself, or what it holds, to another site by navigating (TASK-1084). Resource hints are the gap that is left: a hint written in the markup is cut, but one a script makes at run time still reaches the network in Chromium and WebKit (TASK-1085; a follow-up card covers it)."

- [ ] **Step 3: The stale claim, chat-visuals plan `:57`.** Replace "resource hints (`preconnect`, `dns-prefetch`) may still touch a model-chosen host in some engines; `x-dns-prefetch-control: off` covers DNS prefetch in Chromium and Firefox." with "resource hints reach a model-chosen host: measured 2026-12-01 (TASK-1085), in Chromium 147 a visual's `<link rel=dns-prefetch>` is still looked up, `preconnect` still connects and `prerender` still sends a GET, with `x-dns-prefetch-control: off` in place; that meta covers DNS prefetch in Firefox only."

- [ ] **Step 4: TASK-1082 plan `:87`.** Append to the line: "Filed as TASK-1085, which measured that the header alone stops nothing in Chromium: the fix cuts hint links from the markup and keeps the header for Firefox."

- [ ] **Step 5: Check and commit.**

Run: `git diff --stat`. Expected: the three docs files, prose only.

```bash
git add docs/plans/2026-05-24-current-architecture.md docs/plans/2026-11-05-chat-visuals-plan.md docs/plans/2026-11-07-task-1082-artifact-webrtc-guard-plan.md
git commit -m "docs: artifact pages and resource hints, as measured (TASK-1085)"
```

---

### Task 5: Mutation check, stability loop, gate, security note, follow-ups `[tier: integration]`

**Files:** none new. Decisions rows under "Builder rows" in `.claude/memory/decisions/2026-12-01-TASK-1085.md`.

- [ ] **Step 1: Mutation check.** One mutant at a time, on a clean committed tree. Write the prediction BEFORE each run. Restore with `git checkout HEAD -- <file>` (only on a file that was committed-clean). A mutant that does not compile is not a kill. Rebuild frame-guard (`pnpm --filter @ax/frame-guard build`) before every browser run. Predictions:

  | Mutant | Node (frame-guard / attachments) | Browser family |
  |---|---|---|
  | M1 `isResourceHint` always false | every cut test red | 8 `is cut by the origin` red |
  | M2 no ASCII-lowercasing | spelling test red | green (probes are lowercase) |
  | M3 split on spaces only | spelling test red | green |
  | M4 only HTML-namespace `link` | svg/math test red | 2 svg `is cut` tests red (preload scanner) |
  | M5 header removed | both header tests red | green (Chromium ignores it, by design) |
  | M6 drop the link but not `cut = true` | green: equivalent (the next pass sees a changed string and settles) | green |

  Record predicted against actual in a decisions row. Chase every unpredicted red at once, and keep each failing test's message (TASK-1082 mistakes rows).

- [ ] **Step 2: Stability.**

Run: `for i in 1 2 3 4 5 6 7 8 9 10; do pnpm --filter @ax/attachments exec vitest run src/__tests__/artifacts-webrtc-hostile.browser.test.ts -t "resource hints" > /dev/null 2>&1 && echo "run $i ok" || echo "run $i FAIL"; done`
Expected: 10 of 10 ok. Note the family's wall time; about 40 s, dominated by six 5 s prerender windows. Then run the whole file once, which must pass (256 existing tests + 24).

- [ ] **Step 3: Gate.**

Run: `pnpm build && pnpm lint && pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`
Then the CI semgrep locally: `semgrep --config .semgrep.yml --config .semgrep-ci.yml --config p/security-audit --config p/nodejs --config p/typescript --error --metrics=off --disable-version-check packages/frame-guard packages/attachments`.
Expected: green. A red package this diff does not touch (container start or hook timeouts on a shared machine) goes in a decisions row, with CI as the authority (TASK-1084 row 25).

- [ ] **Step 4: Security note.** Run the `security-checklist` skill over Tasks 2 and 3 with Task 1's results. It must cover: what the transform now cuts and why (the matrix above); the header and its one-engine reach; the stated residual (script-made hints: in Chromium a prerender GET, outside CSP); no new dependency; no hook surface.

- [ ] **Step 5: CI.** On the PR's run, confirm from the log that the resource-hint describe ran (not skipped) and its controls passed on Linux. The suite prints its Chromium version; the family should print its per-case lines.

- [ ] **Step 6: Hand these follow-up cards to auto-ship** (bodies from the decisions shard, last rows):
  1. **Script-made resource hints from artifact and chat-visual HTML.** The shared frame guard has to stop a script from making a `<link rel=dns-prefetch|preconnect|prerender>`: the attribute APIs, the HTML string sinks, and, worth measuring, Trusted Types with a default policy. Measured: Chromium 147 and WebKit 26.4 send them, a MutationObserver cannot stop them, and prerender is a full GET. This card flips TASK-1085's known-gap tests.
  2. **Chat visuals: cut static hint links.** Cut them in `visual-doc.ts` `stripChildFrames` with `RESOURCE_HINT_RELS` (a drift test in `scripts/__tests__`), give `visual-hostile.browser.test.ts` a hint-capable browser, and fix its comment at `:353-355`, since that run can never see a hint. Measured: visuals leak all three in full Chromium, inline in chat, with no click.

## Ship notes

- PR description: no hook surface change (no boundary review); the security-checklist note; the measured matrix; Task 1's red-then-green output; the mutation table; the known gap called out in plain words (a script on an artifact page can still reach the network through a hint in Chrome and Safari; in Chrome a prerender is a full GET); the follow-up cards.
- Nothing to do at deploy. An ordinary artifact renders the same.
