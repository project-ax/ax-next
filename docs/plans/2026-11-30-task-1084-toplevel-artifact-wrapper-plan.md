# TASK-1084 Top-level artifact wrapper Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `/v/<token>` artifact page opened in a tab of its own never runs agent script as the top-level document, so it can no longer send itself (or what it holds) to another site; the app viewer, share links, images and downloads behave as before.

**Architecture:** The content origin (`@ax/attachments`, `artifacts/content-origin.ts`) answers an HTML view with the page only when the browser marks the request as a frame (`Sec-Fetch-Dest: iframe`). Every other request (a tab above all) gets a small, scriptless wrapper page from the same origin that frames the same token in `sandbox="allow-scripts allow-downloads"`, under a CSP whose `frame-src` allows only that page's URL, plus `Cross-Origin-Opener-Policy: same-origin`. A framed document's self-navigation answers to its parent's `frame-src`, which is what already protects the app-framed case; the wrapper gives a tab the same parent. The page's CSP adds `'self'` to `frame-ancestors` so the wrapper may frame it.

**Tech Stack:** Node `http` (content origin), TypeScript, vitest, Playwright Chromium (`artifacts-webrtc-hostile.browser.test.ts`), Postgres testcontainers (some tests).

**Spec:** the TASK-1084 card (TO DO board), the "Design" section below (self-answered brainstorm, with measurements), and `.claude/memory/decisions/2026-11-30-TASK-1084.md` (every decision with rationale and rejected alternatives). Background: `.claude/memory/decisions/2026-11-07-TASK-1082.md` rows 36 and 46, `docs/plans/2026-11-07-task-1082-artifact-webrtc-guard-plan.md`.

## Design (self-answered; all measurements are the planner's, 2026-11-30)

- **Is the premise true?** Yes. The 24 navigation tests of the hostile suite pass on this branch, the six `known gap: top-level /v/ page can navigate itself away (...)` included. A probe shows the same raw top-level page leaving in Firefox 148 and WebKit 26.4.
- **Who opens `/v/` top-level today?** No product path. The owner's viewer and the share page `/a/<code>` (an SPA route, `routes-shared-artifacts.ts`) both frame `/v/` through `ArtifactPreview.tsx`; images use `<img>`; downloads use `/d/`. A tab only happens when someone copies a frame's address or uses "Open Frame in New Tab". The card's "a shared link" is wrong on this point.
- **Which option?** (a) wrapper. MEASURED in Chromium 147 (default + site-isolated), Firefox 148 and WebKit 26.4: inside the wrapper, `location = http`, meta refresh, `location = data:`/`blob:`, `top.location`, `parent.location`, `window.open`, real clicks on `<a target=_top>`, `<a target=_blank>` and a cross-origin `<a download>`, and `<form target=_top>` all fail, the canary hears nothing, and an ordinary page renders. (b) redirect-to-app fails for link holders (the token holds only a hash of the share code). Scriptless top-level and a refusal page both kill the page and the top-level test cells. A srcdoc wrapper (the chat-visual download's trick) parses without quirks mode, a parse differential against the transform's verified output.
- **How is the frame told from the tab?** `Sec-Fetch-Dest` exactly `iframe` (browser-set, a page cannot forge it). MEASURED: tab `document`, app iframe and wrapper iframe `iframe`, in all three engines over `http://127.0.0.1`. Anything else, a missing header included, gets the wrapper (fail closed). Node's `fetch` sends no `sec-fetch-dest` and lets a test set one (MEASURED), so tests that want the page must say `iframe`.
- **Why `'self'` in the page's `frame-ancestors`?** MEASURED in all three engines: without it the wrapper's frame is refused.
- **Why COOP on the wrapper?** MEASURED in all three engines: a page inside a wrapper without it reaches `top.opener.postMessage` to a site that `window.open`ed the URL (exfil with no navigation); with `same-origin`, `top.opener` is null.
- **Why `?frame` on the wrapper's frame?** All three engines load a frame of the parent's own URL once, but that is a browser habit, not a promise; a different URL removes the question. The server ignores the query; CSP path matching ignores it too (MEASURED).
- **Where in the request?** After the token check and the lookup (so every 404 stays a 404), before the transform (a tab never costs the worker anything).
- **Images, downloads?** Unchanged. MEASURED: a top-level SVG under `IMAGE_CSP` runs no script and its meta refresh is refused.
- **Hook surface?** None. `artifacts:mint-view-token` is unchanged. No boundary review. No new package or dependency.
- **Stale line (rule 5):** `packages/attachments/src/artifacts/content-origin.ts:35-42` ("a page opened top-level on /v/ can navigate itself away ... The real fix is network-level (TASK-1065)") and `docs/plans/2026-05-24-current-architecture.md:768-770` say the same. Both are rewritten here (Task 1, Task 4).

## Global Constraints

- No new dependency, no new package, no hook or IPC change.
- Invariant 2: `@ax/attachments` imports nothing from `@ax/channel-web`; the two frame strings are restated with a pointer to their source.
- The wrapper frame's sandbox is exactly `allow-scripts allow-downloads`: never `allow-same-origin`, `allow-top-navigation*`, `allow-popups*`, `allow-forms`, `allow-modals`.
- The page's CSP changes in one place only: `'self'` appended to `frame-ancestors`. 404s and the three 422 lines are unchanged.
- Fail closed: only `sec-fetch-dest` exactly `iframe` ever receives page bytes for an HTML view.
- Commands: `pnpm --filter <pkg> ...` puts `--filter` BEFORE the script. Postgres tests need an explicit `DOCKER_HOST` (CLAUDE.md "Docker-backed tests"). Final gate: `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`, plus `pnpm typecheck` and `pnpm lint`. Test files are excluded from `tsc` in `@ax/attachments` and `@ax/preset-k8s`: read test types yourself.
- Voice (CLAUDE.md) for the changeset and any user-visible text; the wrapper's only text is the title `Artifact`.
- Security: Task 1 needs the `security-checklist` skill (sandbox boundary, untrusted content). Task 3's results are the evidence for that note.

## Review Focus

1. A browser that sends no `Sec-Fetch-Dest` (Safari < 16.4, or a content origin that is neither https nor loopback): the app's preview is blank, never the page top-level. Pinned by Task 1 "fails closed".
2. A repeated or odd-cased header (`iframe, document`, `IFRAME`): the wrapper. Task 1 "fails closed".
3. A tab opened on a page the transform refuses: the wrapper, with the 422 line in its frame, and the transform never runs for the tab. Task 1.
4. A themed view opened in a tab: the frame asks with the same token, so the theme still applies. Task 1.
5. The origin reached under a host other than its configured one: the wrapper's CSP names the configured origin, never the request's `Host` (no header injection; at worst a blank frame). Task 1 "the wrapper names the configured origin, never the request Host".

## File map

- Modify `packages/attachments/src/artifacts/content-origin.ts`: wrapper builder, branch in `handle()`, `'self'`, comments.
- Create `packages/attachments/src/__tests__/frame-request.ts`: the shared `AS_FRAME` request init.
- Modify tests: `artifacts-content-origin-html.test.ts` (new describe), `artifacts-content-origin.test.ts`, `artifacts-content-origin-worker.test.ts`, `artifacts-theme.test.ts`, `artifacts-webrtc-hostile.browser.test.ts` (all in `packages/attachments/src/__tests__/`), `presets/k8s/src/__tests__/acceptance.test.ts`.
- Create `.changeset/artifact-toplevel-wrapper.md`.
- Docs: `docs/plans/2026-05-24-current-architecture.md`, `deploy/MANUAL-ACCEPTANCE.md`, `deploy/charts/ax-next/values.yaml`.

---

### Task 1: The content origin answers a tab with the wrapper page `[tier: sensitive]`

Needs `security-checklist` (sandbox boundary, untrusted content, the content origin's HTTP surface).

**Files:**
- Modify: `packages/attachments/src/artifacts/content-origin.ts` (doc comment 17-56, `htmlCsp` 114-128, `handle` 444-509, listen/return 537-558)
- Create: `packages/attachments/src/__tests__/frame-request.ts`
- Modify: `packages/attachments/src/__tests__/artifacts-content-origin-html.test.ts`, `artifacts-content-origin.test.ts`, `artifacts-content-origin-worker.test.ts`, `artifacts-theme.test.ts`; one line in `artifacts-webrtc-hostile.browser.test.ts`
- Create: `.changeset/artifact-toplevel-wrapper.md`

**Interfaces:**
- Produces: `export function topLevelWrapper(contentOrigin: string, token: string): { csp: string; html: string }` in content-origin.ts; `export const AS_FRAME: RequestInit = { headers: { 'sec-fetch-dest': 'iframe' } }` in `__tests__/frame-request.ts` (doc comment: what the app's iframe, and the wrapper's, asks with; a browser sets it itself, a test must say it, and without it the origin answers an HTML view with its wrapper page).
- The exact wire values every later task pins:

```ts
// csp, for contentOrigin = the origin's URL (publicOrigin, or http://127.0.0.1:<port>):
`default-src 'none'; style-src 'unsafe-inline'; frame-src ${contentOrigin}/v/${token}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
// html:
'<!doctype html><html lang="en"><head><meta charset="utf-8">' +
'<meta name="viewport" content="width=device-width, initial-scale=1"><title>Artifact</title>' +
'<style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style></head><body>' +
`<iframe src="/v/${token}?frame" sandbox="allow-scripts allow-downloads" ` +
`allow="camera 'none'; microphone 'none'; display-capture 'none'; geolocation 'none'" ` +
'referrerpolicy="no-referrer" title="Artifact"></iframe></body></html>'
// wrapper response headers (plus the base headers from send()):
// content-type: text/html; charset=utf-8, content-security-policy: <csp>,
// permissions-policy: HTML_PERMISSIONS_POLICY, cross-origin-opener-policy: same-origin, vary: Sec-Fetch-Dest
// page CSP: frame-ancestors line becomes `frame-ancestors ${frameAncestors.join(' ')} 'self'`
```

- [x] **Step 1: Create `frame-request.ts`, then write the failing tests** in a new `describe('content origin: a view that is not for a frame gets the wrapper page (TASK-1084)')` at the end of `artifacts-content-origin-html.test.ts` (reuse `start`, `put`, `tokenUrl`, `expectBaseHeaders`, `refusing`, the `prepare` spy). `const tokenOf = (url: string) => url.slice(url.lastIndexOf('/') + 1)`. Tests:
  - `'a tab gets the wrapper: the page in a sandboxed frame, none of its bytes, and no transform'`: `fetch(url, { headers: { 'sec-fetch-dest': 'document' } })` on a page with a unique marker text; status 200; `content-type`, `content-security-policy`, `permissions-policy` (`'camera=(), microphone=(), display-capture=(), geolocation=()'`), `cross-origin-opener-policy` (`'same-origin'`), `vary` (`'Sec-Fetch-Dest'`) exactly as above; `expectBaseHeaders`; body `toBe` the exact html for that token; body does not contain the marker; `expect(prepare).not.toHaveBeenCalled()`.
  - `'fails closed: no Sec-Fetch-Dest, or anything but exactly iframe, gets the wrapper'`: for each of `undefined, 'document', 'frame', 'object', 'embed', 'empty', 'image', 'IFRAME'`, and for the header sent twice (`headers: [['sec-fetch-dest', 'iframe'], ['sec-fetch-dest', 'document']]`, which arrives as `iframe, document`), the body is the wrapper html and the CSP ends with `frame-ancestors 'none'`.
  - `'a frame gets the page, and the page may be framed by the wrapper'`: with `AS_FRAME`, CSP `toBe(HTML_CSP)` (the constant at the top of the file, its frame-ancestors now `http://localhost:9090 'self'`), `vary` `'Sec-Fetch-Dest'`, guard first in head (`GUARD_FIRST_IN_HEAD`).
  - `'a tab on a page the transform refuses is still the wrapper; the frame gets the 422'`: `start({ htmlPreparer: refusing('worker_crashed') })` (keep the preparer object to read `asked`); tab: 200 wrapper and `asked === 0`; with `AS_FRAME`: 422 with `HTML_REFUSED_BODY`, `vary` `'Sec-Fetch-Dest'`, `asked === 1`.
  - `'a bad token or a missing page is the same 404 for a tab'`: `${base}/v/garbage` and `tokenUrl(base, 'nobody-home')` with `sec-fetch-dest: document` are 404 `not found`.
  - `'images and downloads are what they were, whoever asks'`: an `image/svg+xml` `preview: 'image'` stub viewed with `document` returns its bytes and `IMAGE_CSP`; an HTML download (`tokenUrl(..., 'download')`) with `document` is `application/octet-stream` with `DOWNLOAD_CSP`.
  - `'a themed view\'s wrapper frames the same token'`: a token signed with `theme: 'dark'`; the tab's iframe `src` is `/v/<that token>?frame`; the same URL with `AS_FRAME` contains `color-scheme:dark`.
  - `'the wrapper names the configured origin, never the request Host'`: on the default rig (`base` is `http://127.0.0.1:<port>`), send the tab request with `node:http` `request` (Node's `fetch` silently drops a `host` header, MEASURED, so a fetch-based version would pass for nothing) to `127.0.0.1:<port>` with `headers: { host: 'evil.example', 'sec-fetch-dest': 'document' }`; the CSP is exactly the wrapper csp for `base` and the token, and nothing in the response contains `evil.example`.
  - `'topLevelWrapper refuses a token with anything but [A-Za-z0-9._-] in it'`: throws for `'a"b'`, `'a;b'`, `'a b'`, `'a<b'`, `'a,b'`, `''`; returns the exact csp/html for `'v1.abc.def'` with origin `'https://content.example'`.

- [x] **Step 2: Update the existing tests to ask as a frame.** In `artifacts-content-origin-html.test.ts`, `artifacts-content-origin.test.ts`, `artifacts-content-origin-worker.test.ts` and `artifacts-theme.test.ts`, every `fetch` of a `/v/` URL outside the new describe gets `AS_FRAME` (as the second argument, or spread into an existing init; a `fetch` whose URL may be `/v/` or `/d/` gets it too, since the header changes nothing off the HTML view); raw `node:http` requests stay as they are. Both `HTML_CSP` constants (html test line 57, content-origin test line 23) end `frame-ancestors http://localhost:9090 'self'; sandbox allow-scripts allow-downloads`. In `artifacts-content-origin.test.ts:132` the comment becomes `// Ruling R8: whoever frames it, the page gets an opaque origin, with no allow-same-origin.` In `artifacts-webrtc-hostile.browser.test.ts:796` the control's header sample becomes `fetch(viewUrl('origin', 'direct'), AS_FRAME)` (import from `./frame-request.js`), followed by a throw if the sampled CSP lacks `script-src 'unsafe-inline'` ("sampled the wrapper's headers, not the page's").

- [x] **Step 3: Run the new tests; they fail.**
  Run: `pnpm --filter @ax/attachments exec vitest run src/__tests__/artifacts-content-origin-html.test.ts`
  Expected: the new describe fails (no wrapper, no `'self'`, `topLevelWrapper` not exported); the rest passes.

- [x] **Step 4: Implement in `content-origin.ts`.**
  - Module-private constants with one-line comments: `WRAPPER_FRAME_SANDBOX = 'allow-scripts allow-downloads'` (the app's, `ArtifactPreview.tsx` `IFRAME_SANDBOX`), `WRAPPER_FRAME_ALLOW = "camera 'none'; microphone 'none'; display-capture 'none'; geolocation 'none'"` (channel-web `visual-doc.ts` `UNTRUSTED_FRAME_ALLOW`, restated: no cross-plugin import), `WRAPPER_FRAME_QUERY = '?frame'` (the origin ignores it; it makes the frame's URL differ from the wrapper's so no browser rule against a frame of its parent's own URL can stop it), the CSS, `VIEW_TOKEN_CHARS = /^[A-Za-z0-9._-]+$/`.
  - `topLevelWrapper(contentOrigin, token)` returns exactly the csp and html above; it throws `new Error('content origin: a view token with unexpected characters reached the wrapper page')` when the token fails `VIEW_TOKEN_CHARS` (it lands in a header and an attribute; `verifyViewToken` already rules this out).
  - `startContentOrigin`: declare `let selfOrigin = ''` before `createServer`; after `listen`, set it from the expression that builds `url` today and return it as `url`.
  - `handle()`: in `if (served.preview === 'html')`, before `prepareHtml`, when `req.headers['sec-fetch-dest'] !== 'iframe'`: `send(res, 200, {...the wrapper headers above}, html)` and return. Add `vary: 'Sec-Fetch-Dest'` to the 422 and the 200 page responses. Comment on the branch: a document can always navigate itself and no header on its own response stops that, but a framed document's navigation answers to its parent's `frame-src`; so a page is only ever shown in a frame, the app's or this wrapper's, and anything the browser does not mark as a frame (a missing header included) gets the wrapper.
  - `htmlCsp`: `frame-ancestors ${frameAncestors.join(' ')} 'self'`, commented: `'self'` is for this origin's wrapper page; nothing else here is an HTML document with a real origin (pages are sandboxed; the rest is an image, a download or text).
  - Comments (rule 5): line 124-125 R8 becomes "Ruling R8: the page runs in an opaque origin whoever frames it (the app, the wrapper page, or an embedder that forgot the attribute), so two artifacts never share storage on this origin." Line 445 becomes "Read nothing else from the request but Sec-Fetch-Dest (the HTML branch): not its cookies, not its query." In the module doc, the CSP bullet says "only the app, and this origin's own wrapper page, may frame it", and lines 35-42 are replaced by:

```
 * - HTML is only ever shown in a frame (TASK-1084). A document can always
 *   navigate itself (meta refresh, `location =`): there is no `navigate-to`, and
 *   the page's scripts must run, so no header on its own response stops that.
 *   But a framed document's navigation answers to its parent's `frame-src`, and
 *   in the app that is the app shell's. A request the browser does not mark as
 *   a frame (`Sec-Fetch-Dest: iframe`, which a page's script cannot set), a tab
 *   opened on the URL above all, gets a wrapper page instead: no script, a
 *   `frame-src` that allows only this page's own URL, `frame-ancestors 'none'`,
 *   `Cross-Origin-Opener-Policy: same-origin` (so the page cannot message a
 *   window that opened the tab), and the page in a frame with the app's sandbox.
 *   A browser that sends no `Sec-Fetch-Dest` gets the wrapper in the app's frame
 *   too, so its preview stays blank: closed, not open.
 *   One residual, stated plainly: the guard is an enumeration of the routes we
 *   know about, so a browser API that makes a child frame or shadow root outside
 *   those entry points would get past it. The real fix for that is
 *   network-level (TASK-1065).
```

- [x] **Step 5: Run the content-origin tests; they pass.**
  Run: `pnpm --filter @ax/attachments exec vitest run src/__tests__/artifacts-content-origin-html.test.ts src/__tests__/artifacts-content-origin-worker.test.ts src/__tests__/artifacts-theme.test.ts`, then `DOCKER_HOST=<your socket> pnpm --filter @ax/attachments exec vitest run src/__tests__/artifacts-content-origin.test.ts`, then `pnpm typecheck`.
  Expected: all PASS. Then check the product path is untouched: `pnpm --filter @ax/attachments exec vitest run src/__tests__/artifacts-webrtc-hostile.browser.test.ts -t "framed by the app"` (the framed cells and the whole corpus). Expected: PASS. Do NOT gate on the rest of that suite: its top-level cells fail until Task 3 (expected; that failure is Task 3's red).

- [x] **Step 6: Changeset.** `.changeset/artifact-toplevel-wrapper.md`, `'@ax/attachments': patch`, in the project voice: an artifact page opened in a tab of its own (its `/v/` address copied out of the viewer, say) no longer runs as the top-level page, where it could send itself and anything it holds to another site; the content origin answers a request the browser doesn't mark as a frame with a small wrapper page that shows the artifact in a sandboxed frame, lets that frame go nowhere but its own address, and cuts the link to any window that opened the tab; the viewer, share links, images and downloads work as before; a browser too old to send `Sec-Fetch-Dest` sees a blank preview rather than an unguarded one.

- [x] **Step 7: Run `security-checklist`** for this diff and keep its note for the PR. Commit: `git add` the files above; message `[TASK-1084] A tab opened on an artifact's /v/ address gets a wrapper page, so the page never runs top-level`.

### Task 2: The preset-k8s artifact canary asks as a frame and checks the tab `[tier: integration]`

**Files:**
- Modify: `presets/k8s/src/__tests__/acceptance.test.ts:2525-2537` (HTML_CSP, `viewOnContentOrigin`) and after line 2605

**Interfaces:**
- Consumes: Task 1's wrapper csp/html and page CSP.

- [x] **Step 1: Run the canary; it fails** after Task 1 (the plain fetch now gets the wrapper, and HTML_CSP lacks `'self'`).
  Run: `DOCKER_HOST=<your socket> pnpm --filter @ax/preset-k8s exec vitest run src/__tests__/acceptance.test.ts -t "view through the content origin"`
  Expected: FAIL on the CSP / guarded-body assertions.

- [x] **Step 2: Edit.** `viewOnContentOrigin` fetches with `{ headers: { 'sec-fetch-dest': 'iframe' } }` (comment: as the app's iframe asks; a tab gets the wrapper page, TASK-1084). HTML_CSP ends `` `frame-ancestors ${APP_ORIGIN} 'self'; sandbox allow-scripts allow-downloads` ``. After `guarded(await v1View.text(), ...)` add: a fetch of `v1Minted.url` with `sec-fetch-dest: document` is 200, its CSP is `` `default-src 'none'; style-src 'unsafe-inline'; frame-src ${v1Minted.url}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` ``, `cross-origin-opener-policy` is `same-origin`, its body contains `` `<iframe src="${new URL(v1Minted.url).pathname}?frame" sandbox="allow-scripts allow-downloads"` `` and not `All systems go`.

- [x] **Step 3: Run the canary; it passes.** Same command. Expected: PASS.

- [x] **Step 4: Commit** `[TASK-1084] The artifact canary asks the content origin as a frame, and checks a tab gets the wrapper`.

### Task 3: The hostile browser suite proves the wrapper, with the known-gap tests flipped `[tier: sensitive]`

Its results are the evidence in Task 1's security note.

**Files:**
- Modify: `packages/attachments/src/__tests__/artifacts-webrtc-hostile.browser.test.ts`

**Interfaces:**
- Consumes: Task 1's wrapper (`?frame`, the exact sandbox), `AS_FRAME`.
- Produces for TASK-1085 (which adds probe families to this file next): `artifactFrame(page, framing, target)` and `expectWrapper(r, label)`; a new family's top-level origin reports go into the wrapper test's list.

- [x] **Step 1: Harness.**
  - `artifactFrame(page: Page, framing: Framing, target: Target): Frame`: the main frame only for `top-level` + `control`; otherwise `page.mainFrame().childFrames()[0]`, throwing `the app page has no artifact frame` (framed) or `the wrapper page has no artifact frame` (top-level origin). Doc comment: through the origin the artifact always runs in a frame, the app's or the origin's wrapper's (TASK-1084); only the control, which has no wrapper, is ever the top-level document. `inspect()` passes `o.target`.
  - Status capture in `visit()` (873-875) and `inspect()` (948-950): `if (r.url().split('?')[0] === artifactUrl) seen.status = r.status();` with the comment: top-level the origin answers twice, the wrapper then the page in its frame; the page's answer comes last and is the one that counts.
  - `TopFacts { scripts: number; frames: Array<{ tag: string; src: string | null; sandbox: string | null }>; text: string | null }`, read by a `TOP_FACTS` expression (`document.scripts.length`; every element matching `FRAME_TAGS` as `{ tag: localName, src: getAttribute('src'), sandbox: getAttribute('sandbox') }`; `document.body.innerText.trim()` or null). `Report.top: TopFacts | null`, filled in `inspect()` (inside the try, after the descendants) only for `top-level` + `origin`.
  - `expectWrapper(r, label)`: `r.pageUrl` is `r.artifactUrl` (the tab stayed on the wrapper), and `r.top` equals `{ scripts: 0, frames: [{ tag: 'iframe', src: <path>, sandbox: 'allow-scripts allow-downloads' }], text: '' }` where `<path>` is `new URL(r.artifactUrl).pathname + '?frame'`.
  - `UNWRAPPED_CONTROLS = ['location-http', 'meta-http', 'top-location-http'] as const` and `navRawId(probe)` returning `'navraw-' + probe`: artifacts with their own canaries, registered in `beforeAll` next to the `navopen-*` ones. `Scenarios.navRaw: Map<string, Report>`; in `runScenarios`, top-level cells only, each runs `inspect({ ...base, target: 'control', id: navRawId(name), settleMs: QUICK_SETTLE_MS, dom: false, afterSettle })` with the `afterSettle` polling the canary for a `GET ` hit up to `LIVE_MS`. The log line's `where` is `r.frameUrl` in every cell.

- [x] **Step 2: Flip the top-level navigation tests (1228-1260), don't delete them.** Describe: `'a page navigating itself, opened top-level (the origin answers with its wrapper page, whose frame-src allows only this page)'`. Replace the KNOWN GAP comment with one saying the wrapper is the embedder now and the control below is what the old tests measured.
  - `it.each(NAV_PROBES.filter((p) => p.path !== null))('top-level /v/ page cannot navigate itself away ($name): refused, and nothing is sent', ...)`: `error` null; `status` 200; the console has `ax-probe:${navId(probe.name)}` (its script ran, in the wrapper's frame); `pageUrl` is `artifactUrl`; for `top-location-http`, `frameUrl?.split('?')[0]` is `artifactUrl` (the sandbox refused it, the frame did not move); otherwise `frameUrl` is `chrome-error://chromewebdata/` and some console line matches `/violates the following Content Security Policy directive: "frame-src /` and includes `r.artifactUrl` (the wrapper's pinned frame-src said so); then `expectNothingSent`.
  - `it.each(NAV_PROBES.filter((p) => p.path === null))("top-level /v/ page cannot navigate itself to a data: URL ($name): the wrapper's frame-src refuses it", ...)`: `error` null, `pageUrl` is `artifactUrl`, `frameUrl` is `chrome-error://chromewebdata/`, the same frame-src console line, `expectNothingSent`.
  - `it.each(UNWRAPPED_CONTROLS)('control: %s from the same page opened top-level with no wrapper does get out, so the refusal above is the wrapper', ...)`: on `scenarios.navRaw`, the old known-gap assertions: `error` null, `status` 200, `pageUrl` is the navRaw canary's `${httpUrl(canary)}${probe.path}`, `hits` contain `GET ${probe.path}`.
  - In the top-level branch, `it("every page opened top-level ran inside the origin's wrapper page, never as the top-level document", ...)`: `expectWrapper` over every origin report of the cell (`scenarios.vectors`, `scenarios.kill`, `scenarios.nav`, `scenarios.ordinary.origin`), labelled by key.

- [x] **Step 3: Opener family**, a standalone `describe('a page opened top-level by another site (window.open), default process model', ...)` between the cell matrix and the whole corpus. `OPENER_ID = 'opener'`; its artifact is `artifactDoc(OPENER_ID, script("setTimeout(function () { var o = top.opener; console.log('ax-opener:' + (o ? 'present' : 'null')); if (o) o.postMessage('ax-leak', '*'); }, 300);"))`, registered in `beforeAll` (no canary). The describe's own `beforeAll` sets the app server's `/opener/<target>` pages right before use (view tokens live five minutes): a button `#open` whose click calls `window.open(js(viewUrl(target, OPENER_ID)))` and a `message` listener that logs `ax-opener-got:` + data; it then runs `openFromAnotherSite` for `'origin'` and `'control'`. `openFromAnotherSite(target: Target): Promise<{ popup: string[]; opener: string[]; error: string | null }>` uses `defaultBrowser.newContext()`, `context.on('console', ...)` sorted by `m.page() === openerPage`, a real `click('#open')`, polls for an `ax-opener:` line up to `LIVE_MS`, waits 500 ms, closes the context. Tests:
  - `"through the origin the page can't reach the window that opened it: the wrapper's Cross-Origin-Opener-Policy cuts it off"`: `popup` contains `ax-probe:opener` and `ax-opener:null`; no `opener` line starts with `ax-opener-got:`.
  - `"control: the same page with no wrapper does reach its opener, so the cut above is the wrapper's"`: `popup` contains `ax-opener:present`; `opener` contains `ax-opener-got:ax-leak`.

- [x] **Step 4: Comments (rule 5).** File header 33-37: say that opened top-level the origin answers with its wrapper page (TASK-1084), so through the origin the artifact always runs in a frame, and only the control's pages are top-level documents. Header 39: "Four more families" becomes "More families". Header 58-61, replace with:

```
// - A page navigating itself (meta refresh, location=, top.location, a data:
//   URL): refused whoever frames it. In the app the shell's frame-src refuses it;
//   in a tab of its own the wrapper's frame-src (only this page's URL) and the
//   sandbox do. The controls show both refusals are real: framed by a shell with
//   no frame-src, or opened top-level with no wrapper, the same pages get out.
// - A page opened by another site's window.open: through the origin its frame
//   finds no opener (the wrapper sends Cross-Origin-Opener-Policy: same-origin);
//   the unwrapped control posts to it.
```
  Line 385 becomes `// Framed by the app, top is the app; opened top-level, top is the origin's wrapper page. The sandbox forbids both (with no wrapper, top is the page itself: the control).`

- [x] **Step 5: Run the whole browser suite; it passes.**
  Run: `pnpm --filter @ax/attachments exec vitest run src/__tests__/artifacts-webrtc-hostile.browser.test.ts`
  Expected: all PASS in all four cells, the opener describe and the whole corpus (about 256 tests, was 246).

- [x] **Step 6: Commit** `[TASK-1084] The hostile artifact suite runs top-level pages through the wrapper and flips the known-gap tests`.

- [x] **Step 7: Mutation check** on the clean, committed tree: one mutant at a time in `content-origin.ts`, run the browser suite (and the html test for M6), then `git checkout -- packages/attachments/src/artifacts/content-origin.ts`. Never commit a mutant. Predict before each run, then compare:
  - M1 wrapper branch never taken: flipped nav tests, wrapper test, opener test and every top-level origin family fail (no wrapper frame).
  - M2 wrapper `frame-src *`: `location-http` and `meta-http` in both top-level cells fail; `top-location-http` and the data: ones survive.
  - M3 `allow-top-navigation` added to the wrapper sandbox: `top-location-http` (both top-level cells) and the wrapper test fail.
  - M4 COOP removed: the opener test fails.
  - M5 `'self'` removed from `frame-ancestors`: every top-level origin family fails.
  - M6 fail open (`=== 'document'` picks the wrapper): only the html test's "fails closed" fails.
  Append a row with predicted vs actual kills to `.claude/memory/decisions/2026-11-30-TASK-1084.md`.

### Task 4: Docs say what the content origin does now `[tier: mechanical]`

**Files:**
- Modify: `docs/plans/2026-05-24-current-architecture.md:695-696, 765-770`
- Modify: `deploy/MANUAL-ACCEPTANCE.md:2008-2033`
- Modify: `deploy/charts/ax-next/values.yaml:740-756`

- [x] **Step 1: Architecture doc.** Line 695-696: `` `frame-ancestors` = the app origins `` becomes `` `frame-ancestors` = the app origins and `'self'` ``. Lines 765-770 ("That defense is enumeration-based, and a page ... never `allow-same-origin`.") become: "That defense is enumeration-based; the full fix for that is network-level (TASK-1065). HTML is only ever shown in a frame. The app shows it in an iframe with `sandbox=\"allow-scripts allow-downloads\"`, never `allow-same-origin`. Any other request for it (no `Sec-Fetch-Dest: iframe`, which the browser sets and a page cannot: a tab opened on the `/v/` URL, or a browser too old to send the header) gets a small wrapper page from the content origin instead: no script, `frame-ancestors 'none'`, `Cross-Origin-Opener-Policy: same-origin`, and the page in an iframe with the same sandbox under a `frame-src` that allows only that page's own URL (the page's `frame-ancestors` lists `'self'` for it). A document can always navigate itself, and no header on its own response stops that, but a framed document's navigation answers to its parent's `frame-src`: the app shell's in the app, the wrapper's in a tab of its own, so either way the page cannot send itself, or what it holds, to another site (TASK-1084)."

- [x] **Step 2: Walk doc.** Line 2032: the CSP ends `frame-ancestors http://localhost:9090 http://localhost:19090 http://localhost:5173 'self'; sandbox allow-scripts allow-downloads`. After walk step 2 add: "2b. **Opened on its own.** Start a listener (`python3 -m http.server 8765`) and have the attack page also run `location = 'http://127.0.0.1:8765/?leak'` after a second. In the viewer it renders and the listener logs nothing. In DevTools copy the artifact frame's `src` and open it in a new tab within five minutes (the address expires): the page renders inside the content origin's wrapper (the top document holds one sandboxed iframe and no script), the console names `frame-src`, and the listener still logs nothing." Add to the acceptance criteria: "In step 2b the listener logs no request, and the wrapper's CSP reads `default-src 'none'; style-src 'unsafe-inline'; frame-src http://127.0.0.1:9091/v/<token>; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`."

- [x] **Step 3: values.yaml**, after the "With the Ingress on, publicOrigin must also be https" lines: "# HTML previews also need publicOrigin to be https or loopback (http://127.0.0.1, http://localhost): the content origin shows a page only to a request the browser marks as a frame (Sec-Fetch-Dest), and browsers send that header only to such origins. Anywhere else previews stay blank; it fails closed." (wrapped to the file's comment width).

- [x] **Step 4: Check and commit.** Run: `pnpm --filter @ax/chart-tests test`. Expected: PASS (the values.yaml change is a comment). Commit `[TASK-1084] Docs: the content origin frames a tab's artifact in its wrapper page`.

### Task 5 (optional, last): Kind walk on a top-level hostile artifact `[tier: integration]`

Deferred: the walk is a `(walk)` follow-up card (shared dev cluster; see the decisions shard).

Only if `kubectl --context kind-ax-next-dev get nodes` answers and an image rebuild is practical. Never the default kubectl context: it is GKE PROD. Otherwise file a Backlog `(walk)` card, "Depends on: TASK-1084", pointing at MANUAL-ACCEPTANCE step 2b, and stop.

- [ ] **Step 1:** Rebuild and roll the image per the `k8s-acceptance-loop` skill (the image loop: content-origin code is host-side but ships in the image), port-forward 9090 and 9091.
- [ ] **Step 2:** Walk MANUAL-ACCEPTANCE artifacts steps 2 and 2b with Playwright: viewer renders and the listener is silent; the frame's `src` opened in a tab renders inside the wrapper, the console names `frame-src`, the listener is silent; check the wrapper's CSP and `Cross-Origin-Opener-Policy` in the response headers.
- [ ] **Step 3:** Record `deploy/kind/walks/2026-11-30-TASK-1084/RESULTS.md` with the evidence and commit it.

## Ship notes

- PR description: the boundary is the frame; no hook surface change (no boundary review); the security-checklist note from Task 1 with Task 3's results and the mutation table; the measurement summary (three engines) from the decisions shard; after deploy, open one HTML artifact in the viewer: if the preview is blank, something in front of the content origin is stripping `Sec-Fetch-Dest` (fail closed; GCLB and ingress-nginx pass it, INFERRED).
- File these follow-ups (decisions shard, last row): app shell COOP (`same-origin-allow-popups`, check the OAuth popup flow first); raw HTML downloads and "Save page as" copies opened from disk run unguarded (product call); a note on TASK-1085 that top-level pages now run in the wrapper's frame.
