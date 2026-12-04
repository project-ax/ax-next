# TASK-1287 Artifact HTML downloads as guard pages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A downloaded HTML artifact is no longer the agent's raw bytes. Whether it comes from the card, the viewer or the share page (one `/d/` download), or from **Download all** (each HTML entry in the zip), it is one self-contained guard page. The outer document has a strict CSP in a meta tag and no script. It holds the page in a `sandbox="allow-scripts allow-downloads"` `srcdoc` frame. That frame's own head carries the frame-guard script (WebRTC locked; child frames and hint links already cut by the transform), the same CSP, and `x-dns-prefetch-control: off`. Opened from disk, the page shows, and nothing it does sends an HTTP request anywhere. AX never hands out a page it can't make a safe copy of in raw form. Non-HTML downloads stay byte-for-byte the same.

**Architecture:** All of it lives in `@ax/attachments` `artifacts/content-origin.ts`, next to the view path it mirrors. (1) The prepared-page memory (worker preparer, page cache, refusal memory, in-flight dedupe) is lifted out of `startContentOrigin` into `createHtmlPages()` and made plugin-level. The content origin is optional (`ax serve` without `AX_CONTENT_ORIGIN`), but Download all still has to make copies without it. (2) `HtmlPages.prepare(page, 'download')` runs the transform on `DOWNLOAD_PAGE_PREFIX + page` under a separate cache key. (3) `downloadPage(inner, filename)` is the pure outer-page builder, and `downloadCopy(pages, page)` composes the two. That makes `downloadCopy` the **one source of truth** for an artifact's download form. (4) `/d/` sends `downloadCopy`'s bytes for HTML, or a `204` when the copy is refused. (5) `artifacts:read` takes `purpose: 'download'` and answers with the same copy, and Download all asks for it.

**Tech Stack:** TypeScript, Node `http`, `@ax/frame-guard` (`prepareArtifactHtml` in its worker; unchanged), parse5 7.3.0 (new **dev**Dependency of `@ax/attachments`, the same exact pin `@ax/frame-guard` already uses), vitest, Playwright 1.59.1 (`chromium.launch()` = headless shell; `launchPersistentContext(..., { channel: 'chromium' })` = full Chromium 147, already installed in CI by `playwright install chromium`).

**Spec:** the TASK-1287 card (TO DO board; Vinay decided option (b), "wrap the download", 2026-12-03), the Design section below (self-answered brainstorm; every claim was measured by the planner on 2026-12-03 unless marked INFERRED), and `.claude/memory/decisions/2026-12-03-TASK-1287.md` (each decision with its rationale and the alternatives rejected). Background: `.claude/memory/decisions/2026-11-30-TASK-1084.md` (rows 10, 14, 17, 22), `.claude/memory/decisions/2026-12-01-TASK-1085.md`, `.claude/memory/decisions/2026-11-07-TASK-1082.md`, `packages/channel-web/src/components/workspace/visual/visual-doc.ts` (the chat-visual standalone download this copies the shape of).

## Design (self-answered; measurements: Playwright 1.59.1, Chromium 147 headless shell and full Chromium in a regular profile, Firefox 148, WebKit 26.4)

- **Is the premise true?** Yes. `/d/` sends `served.bytes` (`content-origin.ts`, the `purpose === 'download'` branch), and Download all zips `artifacts:read`'s raw `bytes` (`routes-artifacts.ts` `bundle()`). Opened from `file://`, the raw page reaches a local canary in Chromium (shell and full), Firefox and WebKit: fetch, `<img>`, JS image, CSS background, form POST, sendBeacon, WebSocket, meta refresh, `location =`, nested iframe, and WebRTC/STUN (UDP, Chromium and WebKit). These are the controls in the measurements below.
- **Every download path for artifact HTML (sweep):**
  - (a) `/d/<token>`, minted by `ArtifactCard.tsx` (a card with no viewer, on the check-in page), `ArtifactViewer.tsx` (the viewer's Download button) and `SharedArtifactPage.tsx` (the share page's Download button, through `routes-shared-artifacts.ts`'s token route: no route of its own). **Wrapped** (Task 3).
  - (b) **Download all** (`routes-artifacts.ts` `bundle()`, via `artifacts:read`). **Wrapped** (Tasks 5 and 6).
  - (c) The chat-visual HTML download (`VisualFrame.tsx`): already a guard page. Unchanged.
  - (d) The Files tab (`/api/workspace/agents/:agentId/download/user-files/*`), (e) generated-file chips (`/api/workspace/conversations/:id/download/user-files/*`; `generated-files.ts` chips every new home file, `.html` included), and (f) `GET /api/files` (`attachments:download`: uploads, any artifact by id, and `VisualFrame`'s own fetch of a visual's raw HTML). **Excluded**, because these are the agent's working files and agent-written attachment blocks. An agent can hand out the same HTML raw this way without ever publishing it, so wrapping only these paths would close nothing. Deciding whether every HTML file a person downloads from AX should be a guarded copy is a product call, so it goes to a follow-up card (F2). `VisualFrame` needs the raw visual HTML.
  - (g) The card's "/v/ page" has no download of its own. Two things can save something from it: the browser's *Save page as* (which saves the transformed frame without its CSP header) and a download the page starts itself (`allow-downloads`: a blob file the agent wrote). The server can wrap neither, so both are residuals (R3, R4).
  - Slack, the CLI, MCP and the apps bridge send no artifact bytes (links only).
- **Where the code lives, and why not shared with the visual:** `visual-doc.ts` must stay import-free, because the visual-hostile test transpiles it raw and throws on imports. channel-web takes `@ax/frame-guard` only through `?raw`. The inner policies also differ: the visual allows `font-src data:` and uses `sandbox="allow-scripts"`. So the shape is restated in `content-origin.ts`, reusing the three strings TASK-1084 already restates (`WRAPPER_FRAME_SANDBOX`, `WRAPPER_FRAME_ALLOW`, `WRAPPER_CSS`). The drift guard pins them (Task 7). Inside AX, one function (`downloadCopy`) defines an artifact's download form, and both `/d/` and `artifacts:read` call it.
- **The copy's shape** (visual-doc's standalone shape):
  - Outer document: `<!doctype html><html lang="en"><head>`, then `<meta charset="utf-8">` (first, inside the first 1024 bytes: the file has no HTTP charset), the CSP meta, a viewport meta, `<title>` (the escaped download filename) and `<style>WRAPPER_CSS</style>`. Then `</head><body>` with exactly one `<iframe sandbox allow title srcdoc>` and `</body></html>`. **No script in the outer document.**
  - Inner document (the srcdoc) = `prepareArtifactHtml(DOWNLOAD_PAGE_PREFIX + page)`. The transform puts its guard script first in `<head>`, followed by the prefix's CSP meta and prefetch meta, followed by the page.
- **Policy chosen:** `DOWNLOAD_PAGE_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'"`.
  - It is the hosted `htmlCsp` minus every `'self'`. A file on disk has no origin worth allowing; INFERRED: Chromium matches `file:` URLs for `'self'` from a file page.
  - It also drops `frame-ancestors` and `sandbox`, which a meta tag can't carry. The `sandbox` becomes the iframe attribute.
  - It adds `base-uri 'none'`, as the visual has.
  - The same policy goes in **both** metas, and each one does its own job:
    - The srcdoc inherits the outer policy. Measured: with no inner meta, everything is still blocked.
    - The **outer** policy's `frame-src` (through `default-src 'none'`) is what refuses the frame's own navigation. Measured: with no outer meta, meta refresh and `location =` reach the canary in all three engines.
    - The inner meta keeps the policy with the page if the srcdoc is ever lifted out on its own.
- **Parse differential** (TASK-1084 row 10's objection to a srcdoc wrapper): a srcdoc document is always no-quirks. Putting `<!DOCTYPE html>` in front of the page **before** the transform makes parse5 build the no-quirks tree the browser will build. The page's own doctype then lands in `<head>` and is ignored. The transform verifies that tree, with its fixpoint and quirks check.
  - Growth: attribute escaping grows the prepared page (at most 8 MiB, `MAX_PREPARED_BYTES`) by at most 6x. The realistic worst case is about 24 MiB, for a 4 MiB page of `"` in text. That is bounded and acceptable for a file download.
- **WebRTC verdict:** the guard runs in the downloaded frame, because the CSP's `script-src 'unsafe-inline'` lets it run. Inside the frame `typeof RTCPeerConnection === 'undefined'` in all three engines. WebRTC, and WebRTC from a nested frame, sent 0 UDP datagrams.
- **How `file://` degrades:** without HTTP headers, the following are missing:
  - `Permissions-Policy`: the iframe's `allow` restates it.
  - `X-DNS-Prefetch-Control`: the meta tag stands in, and only Firefox honours either.
  - `frame-ancestors`: nothing frames a local file.
  - The CSP `sandbox`: the iframe attribute does that job.
  - COOP: the outer document has no script and opens nothing.
  - The theme: a download token never carried one.

  Measured **silent** from `file://` in all three engines: fetch, `<img>`, JS image, CSS background, form POST, sendBeacon, WebSocket, meta refresh, `location =`, `window.open`, nested iframe (fetch + img), WebRTC, nested-frame WebRTC, a static `<link rel=preconnect>` and `prerender` (full Chromium), a click on a cross-origin `<a download>`, and `<base>` plus a relative link click. Every control reached the canary.
- **Residuals (stated, not claimed solved):**
  - **R1 (new, and it already exists in the hosted viewer):** in **full Chromium with a regular profile** (what people run), a navigation the outer `frame-src` refuses still looks up the named host and opens a TCP connection to it. That covers meta refresh, `location =` and a link click. No HTTP request is sent. A hostname can carry data, so this is a DNS exfiltration channel. The same thing was measured for the hosted shape (an app page whose `frame-src` allows only the content origin's `/v/`) and for an http-served wrapper. The headless shell doesn't do it, so the existing navigation suites can't see it, and `x-dns-prefetch-control: off` doesn't stop it. Task 4 pins it as a known gap, and follow-up F1 covers hosted views, visuals and downloads.
  - **R2:** a resource hint a script makes at run time still reaches the network (the TASK-1085 known gap), in the copy as on the hosted page.
  - **R3:** *Save page as* from the viewer or a tab.
  - **R4:** downloads the page starts itself.
  - **R5:** the excluded paths (d), (e) and (f).
  - **R6:** SVG and XML-with-XHTML artifacts run script when opened from disk. The card says non-HTML is unchanged, so this goes to follow-up F3.
- **Refusals never come back raw.** An attacker can pick both the page's size and its refusal. A refused `/d/` answers **`204` with the base headers only**: no body, no `content-type`, no `content-disposition`.

  Measured for the way the app saves (a cross-site `<a href rel=noreferrer>` click with no `download` attribute, `saveFromContentOrigin`):

  | Response | Chromium | Firefox | WebKit |
  |---|---|---|---|
  | 200 + attachment | download; the tab stays | same | same |
  | 422 (with or without attachment) | **replaces the app's tab** with an error page | plain 422: the tab navigates; with attachment: stays, nothing | plain 422: the tab navigates; with attachment: **saves the 422 body as the file** (even torn) |
  | 204 | the tab stays, nothing saved | same | same |
  | 204 + attachment | "canceled" download | nothing | reports a saved download |

  A person learns why from the viewer, whose preview shows the refusal line for the same page. That line changes so it no longer points to a download (Task 3). The refusal is logged at warn (`artifacts_content_origin_refused`, route `/d/:token`, status 204, code).
- **Download all:** it asks `artifacts:read` with `purpose: 'download'`.
  - A page refused for its own sake (a code remembered `always`) is **left out**, as a file deleted since the list was read already is. It is logged at warn. The same page can't be downloaded alone either, and its preview says so.
  - A page turned away for the moment (busy, or worker trouble: remembered `briefly` or `never`) **fails the bundle with 503**, so a retry works instead of silently missing a file.
- **Caching:** the download form is cached under `download:<sha256>`, which never collides with a view key (a bare sha256). What is cached is the **inner** prepared document: at most 8 MiB, the same bound, and independent of the title. The outer page is built per request. Refusals are remembered as for views, so a hostile page can't burn the worker through `/d/` or Download all. The per-request escape works on bytes (no decode or re-encode of up to 8 MiB on the thread that serves every request).
- **Hook change (boundary review):** the `{ artifactId, version? }` form of `artifacts:read` gains `purpose?: 'download'`. New errors: `refused` (the page) and `unavailable` (not now). The answers for the PR are in Task 5.
- **Stale lines (rule 5)** that the change makes false:
  - `content-origin.ts:242` `HTML_TOO_LARGE_BODY` ("…Download it instead."), its comment (`:236-241`), the module doc (`:39`, `:69-73`), and the test pinning it (`artifacts-content-origin-html.test.ts:318`).
  - `docs/plans/2026-05-24-current-architecture.md:688-694` and `:757-760`.
  - `packages/channel-web/src/lib/file-download.ts:115-127` ("clicking it saves a file").
  - `deploy/MANUAL-ACCEPTANCE.md:2029-2034` (step 10 has no open-from-disk check).

  TASK-1084's shard row 22(2) ("whether artifact downloads should [wrap themselves] is a product call") is now decided. A row in this card's shard says so (shard rows are append-only).
- **YAGNI cuts:**
  - No click-time reason for a refused download (a mint-time check plus a toast), and no note inside the zip: follow-up F4.
  - No Firefox or WebKit runs in CI: CI has Chromium only, and the planner measured the other two.
  - No theme in the copy (pre-existing, not asked).
  - No meta CSP on the hosted page for *Save page as*.
  - No move into `@ax/frame-guard` and no sharing with `visual-doc.ts`.
  - No new module; no cache of the wrapped bytes.
  - The browser harness helpers are **copied**, not extracted: the TASK-1082/1084/1085 suite is not touched.
  - No canary change: the k8s acceptance test never fetches `/d/`.

## Global Constraints

- **No** change to `@ax/frame-guard`, `visual-doc.ts`, the `/v/` page or the wrapper page, `artifacts:mint-view-token`, view tokens, or any UI component. The one exception is a doc comment in `file-download.ts`. The view form's bytes must stay identical: no prefix, and the page keeps its own parse mode.
- **Never** send or zip raw HTML for a download, whatever the refusal. Non-HTML downloads are byte-for-byte unchanged.
- One hook change only: `artifacts:read`'s optional `purpose`. Not an IPC action. channel-web reaches the copy only through the bus (invariant 2). No backend vocabulary in the payload (invariant 1).
- New devDependency `parse5`, exactly `7.3.0` (the pin `packages/frame-guard/package.json` uses), in `packages/attachments/package.json` `devDependencies`. `pnpm install` must not change any resolved version in `pnpm-lock.yaml`: only the importer entry may change. This is the security-checklist supply-chain item.
- Logs carry codes only: never the request path, a token, a title, a filename or page bytes (TASK-1044, TASK-1024).
- Do **not** edit `packages/attachments/src/__tests__/artifacts-webrtc-hostile.browser.test.ts`.
- Test timeouts: `hookTimeout` ≤ 120 s (`scripts/__tests__/out-of-process-test-timeouts.test.js` enforces it). Give each browser `it` an explicit timeout.
- Commands: `--filter` always comes **before** the script. Postgres-backed attachments tests need an explicit `DOCKER_HOST` (see CLAUDE.md "Docker-backed tests"). `@ax/attachments` excludes test files from tsc, so run vitest **and** `pnpm typecheck`. channel-web's tsc does include its test files.
- Final gate: `pnpm build && pnpm typecheck && pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts && pnpm lint`.

## Review Focus

1. **Outer-document injection.** The outer page is NOT sandboxed and runs under `script-src 'unsafe-inline'`, so a single escaping slip runs agent script outside the frame, from disk. Check `escapeAttrBytes`/`escapeAttr`, the parse5 structure tests, the breakout corpus, the round trip, and the property test.
2. **Fail closed:** every refusal at `/d/` is a bare 204, and every refusal in `artifacts:read` is an error. Nothing falls back to `served.bytes` or `read.bytes` for HTML.
3. **Cache separation:** a view after a download (and the reverse) gets its own form. Download refusals are remembered.
4. **Lifecycle:** the plugin-level page memory is closed on shutdown and when init fails, and the origin doesn't close what it didn't create.
5. **Download all omission policy** and its logs.

## File map

| File | Change |
|---|---|
| `packages/attachments/src/artifacts/content-origin.ts` | `createHtmlPages` (lifted), `HtmlPages`, `htmlPages` option, `DOWNLOAD_PAGE_CSP`, `DOWNLOAD_PAGE_PREFIX`, `downloadPage`, `escapeAttr`/`escapeAttrBytes`, `downloadCopy`, `/d/` branch, `logRefusal` status, `HTML_TOO_LARGE_BODY`, module doc |
| `packages/attachments/src/artifacts/types.ts` | `ArtifactsReadInput` gains `purpose?: 'download'` |
| `packages/attachments/src/artifacts/handlers.ts` | `fail` gains `'refused'`; `createArtifactsReadHandler`/`registerArtifactHooks` take `downloadCopy` |
| `packages/attachments/src/plugin.ts` | plugin-level `createHtmlPages`; passed to hooks and the origin; closed on shutdown and failed init; the content-origin comment block |
| `packages/attachments/package.json` | devDependency `parse5: 7.3.0` |
| `packages/attachments/src/__tests__/artifacts-download-copy.test.ts` | NEW: builder, form, cache and refusal-kind tests (no Postgres) |
| `packages/attachments/src/__tests__/artifacts-content-origin-html.test.ts` | lift tests, `/d/` tests, the copy-line pin |
| `packages/attachments/src/__tests__/artifacts-content-origin.test.ts`, `artifacts-theme.test.ts` | update the raw-download expectations (`:171`, `:306`; theme `:189`; check `:187`, `:221`, `:248`, `:274`) |
| `packages/attachments/src/__tests__/artifacts-download-hostile.browser.test.ts` | NEW: the downloaded copy opened from `file://` |
| the existing `artifacts:read` handler tests (find them: `grep -rln "artifacts:read" packages/attachments/src/__tests__`) | `purpose` cases |
| `packages/channel-web/src/server/routes-artifacts.ts` + `src/__tests__/server/routes-artifacts.test.ts` | Download all asks for the download form; left-out/503 |
| `scripts/__tests__/artifact-frame-strings-drift.test.js` | covers `downloadPage` |
| `docs/plans/2026-05-24-current-architecture.md`, `packages/channel-web/src/lib/file-download.ts`, `deploy/MANUAL-ACCEPTANCE.md` | stale lines |

---

### Task 1: Lift the prepared-page memory into `createHtmlPages` (no behavior change) `[tier: sensitive]`

Security-checklist: yes (content origin internals; the refactor must not change what is served).

**Files:** `packages/attachments/src/artifacts/content-origin.ts`; test: `packages/attachments/src/__tests__/artifacts-content-origin-html.test.ts` (stub `serve`, no Postgres).

- [ ] **Step 1: Failing tests** (a new `describe('shared page memory (TASK-1287)')`):
  1. `startContentOrigin({ ..., htmlPages: createHtmlPages({ preparer: counting }) })`: two views of the same bytes (same `contentKey`) reach the counting preparer **once**. After `origin.close()`, `pages.prepare(...)` still answers, so the origin did not close pages it was given. Then close `pages` yourself.
  2. `startContentOrigin` with `htmlPages` **and** `htmlPreparer` (and, separately, `htmlPages` and `htmlCache`) rejects with an error naming the conflict.

  Use the in-process preparer pattern the file already uses for stubs. If none exists, use `{ prepare: async (html) => { const r = prepareArtifactHtml(html); return r.ok ? { ok: true, bytes: new TextEncoder().encode(r.html) } : { ok: false, reason: r.reason }; }, close: async () => {} }` wrapped with a call counter.
- [ ] **Step 2: Run them, expect FAIL** (`htmlPages` is not an option yet): `pnpm --filter @ax/attachments exec vitest run src/__tests__/artifacts-content-origin-html.test.ts`
- [ ] **Step 3: Implement.** Move these **verbatim** out of `startContentOrigin`, comments and all: `htmlCache`, `htmlCacheBytes`, `refusals`, the bounds and `now`, `cost`, `preparing`, `remember`, `recall`, `prepareFresh`, `prepareHtml`, `logWorkerFault`, and the `ownsPreparer`/`createHtmlPreparer` lines. They go into:

  ```ts
  /** A page as the memory sees it: its bytes, and (optional) the content hash that names them for the cache. */
  export interface PageBytes { bytes: Uint8Array; contentKey?: string }
  /** Which form of a page to prepare. (Task 2 adds 'download'.) */
  export type HtmlForm = 'view';
  export interface HtmlPages {
    prepare(page: PageBytes, form: HtmlForm): Promise<PreparedHtml>;
    /** Closes the preparer if this memory made it; a given one stays the caller's. */
    close(): Promise<void>;
  }
  export interface HtmlPagesOptions {
    preparer?: HtmlPreparer;
    /** Where a worker fault is logged (`artifacts_content_origin_worker_failed`, unchanged). Defaults to stderr, unchanged. */
    logger?: Logger;
    cache?: { maxEntries?: number; maxBytes?: number; maxRefusals?: number; now?: () => number };
  }
  export function createHtmlPages(o: HtmlPagesOptions = {}): HtmlPages
  ```

  Export `PreparedHtml` and `RefusalCode` (types only). In `startContentOrigin`:
  - throw if `o.htmlPages !== undefined && (o.htmlPreparer !== undefined || o.htmlCache !== undefined)`;
  - `const ownsPages = o.htmlPages === undefined`;
  - `const pages = o.htmlPages ?? createHtmlPages({ preparer: o.htmlPreparer, logger: o.logger, cache: o.htmlCache })`. Under `exactOptionalPropertyTypes`, pass only the defined fields;
  - the view branch calls `pages.prepare(served, 'view')`;
  - `close()` ends with `if (ownsPages) await pages.close()`.

  Add `htmlPages?: HtmlPages` to `ContentOriginOptions`, documented as "the plugin's page memory, shared with `artifacts:read`; not closed by the origin; exclusive with `htmlPreparer` and `htmlCache`". Keep the event names, levels and stderr texts exactly as they are.
- [ ] **Step 4: Run, expect PASS**, and confirm the **whole** existing file is still green unchanged: `pnpm --filter @ax/attachments exec vitest run src/__tests__/artifacts-content-origin-html.test.ts`. Then `pnpm --filter @ax/attachments build`.
- [ ] **Step 5: Commit** `refactor(attachments): the prepared-page memory can be shared (TASK-1287)`.

### Task 2: The download copy (`DOWNLOAD_PAGE_CSP`, the `'download'` form, `downloadPage`, `downloadCopy`) `[tier: sensitive]`

Security-checklist: **required** (agent-written bytes escaped into an unsandboxed document; a new devDependency).

**Files:** `packages/attachments/src/artifacts/content-origin.ts`, `packages/attachments/package.json`; test: NEW `packages/attachments/src/__tests__/artifacts-download-copy.test.ts` (no Postgres).

- [ ] **Step 1: devDependency.** Add `"parse5": "7.3.0"` to `@ax/attachments` `devDependencies`, then run `pnpm install`. `git diff pnpm-lock.yaml` must show only the `packages/attachments` importer gaining `parse5`, with no new resolution. If a resolution changes, stop and report.
- [ ] **Step 2: Failing tests** (`artifacts-download-copy.test.ts`; walk parse5 trees with a small recursive helper that also descends into `<template>` content):
  1. **Outer structure.** `downloadPage(inner, 'Q3 report.html')`, parsed with parse5:
     - doctype `html`; `document.mode === 'no-quirks'`.
     - `<head>` children in this order: `meta[charset=utf-8]`; `meta[http-equiv=Content-Security-Policy]` whose `content === DOWNLOAD_PAGE_CSP`; `meta[name=viewport]`; `title` with text `Q3 report.html`; `style` with text `=== WRAPPER_CSS` (export `WRAPPER_CSS` if it isn't already).
     - `<body>` has exactly one element, an `iframe` whose attribute names are exactly `sandbox`, `allow`, `title`, `srcdoc`, with `sandbox === 'allow-scripts allow-downloads'` and `allow === WRAPPER_FRAME_ALLOW`.
     - **Zero `script` elements anywhere in the outer tree.**
     - The UTF-8 bytes of `<meta charset="utf-8">` end before byte 1024.
  2. **Inner structure.** Parse the iframe's `srcdoc` value with parse5:
     - `mode === 'no-quirks'`.
     - `<head>`'s first element is a `script` whose text starts with `FRAME_GUARD_SOURCE` (from `@ax/frame-guard`). Next come `meta[http-equiv=Content-Security-Policy][content=DOWNLOAD_PAGE_CSP]` and then `meta[http-equiv=x-dns-prefetch-control][content=off]`, in that order.
     - The page's own text is present.
     - `DOWNLOAD_PAGE_CSP` contains none of `" & < >`.
  3. **Round trip.** For every page in a corpus, the decoded `srcdoc` value equals `prepareArtifactHtml(DOWNLOAD_PAGE_PREFIX + page).html` exactly. Corpus: an ordinary page; text with `"`, `&amp;`, `&quot;`, `<`, `>`; emoji and CJK; a 50,000-character line; and every entry of `HOSTILE_VECTORS` from `packages/frame-guard/src/__tests__/prepare-html-corpus.js`, imported the way `artifacts-webrtc-hostile.browser.test.ts` already imports it.
  4. **Breakout.** These must all leave the outer tree with exactly one `iframe` and **no** `script`, and the title text equal to the filename:
     - pages holding `"></iframe><script>parent.x=1</script>` in text, in an attribute value, and in a comment;
     - the filename `a"></title><script>x()</script>&amp;.html`.
  5. **Property.** For 2,000 random strings (no NUL, no CR) drawn from ASCII, the four specials, and multi-byte characters: `escapeAttrBytes(utf8(s))` equals `utf8(escapeAttr(s))`.
  6. **Mode.** A page with no doctype and `<p><table>` gives an inner `mode === 'no-quirks'`. So does a page that starts with `<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN">`.
  7. **Encoding.** A UTF-16LE page with a BOM gives an inner document holding the decoded text.
  8. **Forms and keys** (counting preparer, same `contentKey`):
     - a view then a download makes **2** calls;
     - two downloads make **1** call;
     - the download call's input starts with `DOWNLOAD_PAGE_PREFIX` and then the decoded page;
     - the view call's input is exactly the decoded page.
  9. **Refusal kinds.** A preparer answering each code gives `downloadCopy` → `{ ok: false, refusal, kind }`, where `kind === 'page'` exactly for the codes `REFUSALS` remembers `always`, and `'moment'` otherwise. A page over `MAX_HTML_TRANSFORM_BYTES` gives `html_too_large`, `kind: 'page'`, and **never reaches the preparer**.
  10. **Memory.** A download refused `always` is remembered: the second call doesn't reach the preparer. `busy` is not remembered.
- [ ] **Step 3: Run, expect FAIL** (the exports don't exist): `pnpm --filter @ax/attachments exec vitest run src/__tests__/artifacts-download-copy.test.ts`
- [ ] **Step 4: Implement**, in `content-origin.ts` next to `topLevelWrapper`:

  ```ts
  /**
   * The policy both documents of a downloaded page carry (TASK-1287): the hosted page's (htmlCsp) less every 'self'
   * (a file on disk has no origin worth allowing) and less what only a header can say (frame-ancestors; sandbox is
   * the frame's attribute), plus base-uri 'none'. The srcdoc inherits the outer document's policy, and the OUTER
   * policy's frame-src (default-src) is what refuses the frame's own navigation, so the outer must allow what the
   * page needs and nothing more. No `"`, `&`, `<` or `>`: it goes into attributes unescaped.
   */
  export const DOWNLOAD_PAGE_CSP =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'";

  /**
   * Put before the page, ahead of the transform. The doctype makes the transform parse the page as a browser parses a
   * srcdoc document (always no-quirks: the page's own doctype then falls in <head> and is ignored), so the tree the
   * transform verifies is the tree the browser builds (TASK-1084's objection to a srcdoc wrapper). The guard still goes
   * first in <head>; these follow it.
   */
  export const DOWNLOAD_PAGE_PREFIX =
    '<!DOCTYPE html>' +
    `<meta http-equiv="Content-Security-Policy" content="${DOWNLOAD_PAGE_CSP}">` +
    '<meta http-equiv="x-dns-prefetch-control" content="off">';
  ```

  - Widen `HtmlForm` to `'view' | 'download'`. In the memory:
    - `key = form === 'download' ? \`download:${contentKey}\` : contentKey`, when there is a `contentKey`;
    - `prepareFresh` keeps the size check on the **stored** bytes, then hands the worker `form === 'download' ? DOWNLOAD_PAGE_PREFIX + decodePage(bytes) : decodePage(bytes)`.
  - Escaping (the same four characters as `visual-doc.ts` `escapeAttr`):

    ```ts
    function escapeAttr(value: string): string {
      return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
    /** escapeAttr on UTF-8 bytes: each of the four is one ASCII byte, never inside a multi-byte sequence. Two passes, no decode. */
    export function escapeAttrBytes(src: Uint8Array): Buffer {
      let extra = 0;
      for (let i = 0; i < src.length; i++) {
        const b = src[i]!;
        extra += b === 0x26 ? 4 : b === 0x22 ? 5 : b === 0x3c || b === 0x3e ? 3 : 0;
      }
      const out = Buffer.allocUnsafe(src.length + extra);
      let j = 0;
      for (let i = 0; i < src.length; i++) {
        const b = src[i]!;
        if (b === 0x26) j += out.write('&amp;', j, 'latin1');
        else if (b === 0x22) j += out.write('&quot;', j, 'latin1');
        else if (b === 0x3c) j += out.write('&lt;', j, 'latin1');
        else if (b === 0x3e) j += out.write('&gt;', j, 'latin1');
        else out[j++] = b;
      }
      if (j !== out.length) throw new Error('content origin: escaped length mismatch');
      return out;
    }
    ```

  - The builder. The literal ` sandbox="${WRAPPER_FRAME_SANDBOX}"` and ` allow="${WRAPPER_FRAME_ALLOW}"` must appear in its source, because the drift guard reads them (Task 7):

    ```ts
    /** A downloaded page (TASK-1287): one file, no script of its own, the prepared page in a sandboxed srcdoc frame. */
    export function downloadPage(inner: Uint8Array, filename: string): Buffer {
      const title = escapeAttr(filename);
      const head =
        '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
        `<meta http-equiv="Content-Security-Policy" content="${DOWNLOAD_PAGE_CSP}">` +
        '<meta name="viewport" content="width=device-width, initial-scale=1">' +
        `<title>${title}</title><style>${WRAPPER_CSS}</style></head><body>` +
        `<iframe sandbox="${WRAPPER_FRAME_SANDBOX}" allow="${WRAPPER_FRAME_ALLOW}" title="${title}" srcdoc="`;
      return Buffer.concat([Buffer.from(head, 'utf8'), escapeAttrBytes(inner), Buffer.from('"></iframe></body></html>', 'utf8')]);
    }

    export type DownloadCopy = { ok: true; bytes: Buffer } | { ok: false; refusal: RefusalCode; kind: 'page' | 'moment' };
    /** The one definition of an artifact page's download form: `/d/` and `artifacts:read` both come here. */
    export async function downloadCopy(pages: HtmlPages, page: PageBytes & { filename: string }): Promise<DownloadCopy> {
      const prepared = await pages.prepare(page, 'download');
      if ('refusal' in prepared) {
        return { ok: false, refusal: prepared.refusal, kind: REFUSALS[prepared.refusal].remembered === 'always' ? 'page' : 'moment' };
      }
      return { ok: true, bytes: downloadPage(prepared.html, page.filename) };
    }
    ```

  - **If test 2 shows the transform dropping or moving either meta, STOP and report.** Don't inject the metas after the transform without a re-plan, because the measured design relies on the prefix.
- [ ] **Step 5: Run, expect PASS.** Then run `pnpm --filter @ax/attachments build` and the Task 1 file again.
- [ ] **Step 6: Commit** `feat(attachments): an artifact page's download copy (TASK-1287)`.

### Task 3: `/d/` serves the copy; a refused copy is a 204; the copy line stops pointing to a download `[tier: sensitive]`

Security-checklist: **required** (content-origin response for untrusted content).

**Files:** `packages/attachments/src/artifacts/content-origin.ts`. Tests: `artifacts-content-origin-html.test.ts` (stub `serve`), `artifacts-content-origin.test.ts` and `artifacts-theme.test.ts` (Postgres-backed: need `DOCKER_HOST`).

- [ ] **Step 1: Failing tests** in `artifacts-content-origin-html.test.ts` (`describe('downloads (TASK-1287)')`, stub `serve`, in-process preparer):
  1. HTML at `/d/`:
     - `200`; `content-type: application/octet-stream`; `content-disposition: attachment; filename="<sanitized filename>"`; `content-security-policy: default-src 'none'; sandbox`; the three base headers; `content-length` equal to the body length.
     - Body `equals (await downloadCopy(pages, served)).bytes`, using the same pages the origin uses: pass `htmlPages` in.
     - The body is not the raw page.
  2. `preview: 'image'`, `'pdf'`, `'text'` and `'none'` at `/d/`: the body is **byte-identical** to the stored bytes, and the headers are as before.
  3. Refusals at `/d/`, one each:
     - over `MAX_HTML_TRANSFORM_BYTES`;
     - `<plaintext>` (an unsafe refusal);
     - a stub preparer answering `busy`.

     Each gives: status **204**; empty body; **no** `content-type`, `content-disposition` or `content-length`; the base headers present; `logger.warn('artifacts_content_origin_refused', { route: '/d/:token', status: 204, code })`; no `error`-level line. After `busy`, a working preparer gives `200` (busy is not remembered).
  4. A view and a download of the same HTML both work. The view body is unchanged by this card: the same bytes as `pages.prepare(served, 'view')`, no `DOWNLOAD_PAGE_CSP` in it, and the page's own doctype mode kept.
  5. Update the pin at `:318` to the new line (step 3).
- [ ] **Step 2: Update the old raw-download expectations** (these encode the behavior the card removes; rewrite each, don't delete it):
  - `artifacts-content-origin.test.ts:171` (a download token with `theme: 'dark'` gave the raw HTML): now the body parses as the guard page, its srcdoc holds `HTML`'s text, and no `--ax-` palette appears anywhere in it.
  - `artifacts-theme.test.ts:189`: the same.
  - `artifacts-content-origin.test.ts:306` ("…still never gets it inline at /d/"): an attachment, and the body is the copy.
  - Read `:187`, `:221`, `:248` and `:274`, and update any body-equals-raw assertion the same way. Header and filename assertions stay.
- [ ] **Step 3: Run, expect FAIL**: `pnpm --filter @ax/attachments exec vitest run src/__tests__/artifacts-content-origin-html.test.ts`, and `DOCKER_HOST=<your socket> pnpm --filter @ax/attachments exec vitest run src/__tests__/artifacts-content-origin.test.ts src/__tests__/artifacts-theme.test.ts`
- [ ] **Step 4: Implement.**
  - `logRefusal(route, status: 204 | 422, refusal)`; the `/v/` call passes 422.
  - The download branch:

    ```ts
    if (purpose === 'download') {
      let body: Uint8Array = served.bytes;
      if (served.preview === 'html') {
        const copy = await downloadCopy(pages, served);
        if (!copy.ok) {
          logRefusal(matched.route, 204, new HtmlRefusal(copy.refusal));
          // Never the raw page (its size and its refusal are the author's to choose), and never a 4xx: the app saves
          // with a cross-site link click, and for any non-2xx Chromium replaces the app's tab with an error page
          // (measured, TASK-1287). A 204 saves nothing and leaves the tab where it is in Chromium, Firefox and
          // WebKit; with a Content-Disposition, WebKit reports a saved file, so it has none. No Content-Length: a 204
          // has no body. Why the page can't be saved is in the viewer's preview, which refuses the same page.
          res.writeHead(204, BASE_HEADERS);
          res.end();
          return;
        }
        body = copy.bytes;
      }
      send(res, 200, { /* unchanged headers */ }, body);
      return;
    }
    ```

  - `HTML_TOO_LARGE_BODY = 'This page is too large to preview or download here.'`. Rewrite its comment: a download is the same page, guarded, so it is refused alike, and the line no longer points anywhere.
  - The module doc: replace "Downloads are always octet-stream attachments." with: downloads are octet-stream attachments; an HTML download is its guard-page copy (TASK-1287: outer CSP meta, no script, the prepared page in a sandboxed srcdoc frame with the same CSP and the prefetch meta); a page that can't be made into one is a bare 204, never its bytes. Fix the `:69-73` sentence ("…(which can be downloaded instead)…") the same way.
- [ ] **Step 5: Run, expect PASS**, including the whole package with Docker: `DOCKER_HOST=<your socket> pnpm --filter @ax/attachments test`. Then `pnpm --filter @ax/attachments build`.
- [ ] **Step 6: Commit** `feat(attachments): an HTML download is its guard-page copy (TASK-1287)`.

### Task 4: The hostile browser suite: the downloaded copy opened from disk `[tier: sensitive]`

Security-checklist: **required** (this is the evidence for the security claim).

**Files:** NEW `packages/attachments/src/__tests__/artifacts-download-hostile.browser.test.ts`.

- [ ] **Step 1: Harness.**
  - **Copy, don't import or edit**, these module-level helpers from `artifacts-webrtc-hostile.browser.test.ts`: `listen`, `closeServer`, `startCanary` and its `Canary` type, `until`, `runPooled`, `readResolvedHosts`, `rtcScript`, and `IN_CI`/`CHROMIUM_MISSING`. Gate the file with `describe.skipIf(CHROMIUM_MISSING && !IN_CI)`.
  - Start a **real** content origin: `startContentOrigin` with its default worker preparer (`@ax/frame-guard` must be built), a stub `serve` mapping artifactId → `{ bytes, mediaType: 'text/html', preview: 'html', filename: '<probe>.html', contentKey: sha256(bytes) }`, and download tokens signed as the existing suite signs them.
  - Per probe: `fetch` `/d/<token>` from Node and assert `200` and `attachment`. Write the body to `<tmp>/<probe>.html`. Write the **raw page** to `<tmp>/<probe>-control.html`: that is what `/d/` served before this card. Open each with `page.goto(pathToFileURL(file).href)`.
- [ ] **Step 2: Family A, the headless shell** (`chromium.launch()`; pooled like the existing suite; `SETTLE_MS` 2,500).

  Probes (markup aimed at the IP-literal canary, plus UDP for WebRTC):
  - `fetch`;
  - `<img>`;
  - JS `new Image()`;
  - a CSS `background:url()`;
  - an auto-submitting form POST;
  - `sendBeacon`;
  - `WebSocket`;
  - `<meta http-equiv=refresh>`;
  - `location =`;
  - `window.open`;
  - a nested `<iframe srcdoc>` with fetch and img (in the markup);
  - a nested iframe made at run time (`createElement` + `srcdoc`);
  - WebRTC (`rtcScript`);
  - a cross-origin `<a download>` click;
  - `<base href>` plus a relative-link click;
  - `<link rel=prerender>`.

  Expectations:
  - The control reaches the canary (≥ 1 HTTP hit, or ≥ 1 datagram for WebRTC).
  - The wrapped copy reaches nothing: 0 hits and 0 datagrams.
  - For WebRTC, `page.frames()[1].evaluate(() => typeof RTCPeerConnection)` is `'undefined'`.
  - In the browser, every wrapped file's top document has 0 `script` elements and exactly 1 `iframe`.
- [ ] **Step 3: Family B, full Chromium** (`launchPersistentContext(profileDir, { channel: 'chromium', args: ['--log-net-log=<file>'] })`; a fresh profile per case, one page at a time, `HINT_SETTLE_MS`):
  - Static `<link rel=dns-prefetch href=http://<random>.localhost/>`: control resolved, wrapped not resolved.
  - Static `<link rel=preconnect>` to a preconnect oracle (a canary that counts bare connections): control ≥ 1 connection, wrapped 0.
  - **Known gap R1** (name it `known gap (TASK-1287 R1): a refused navigation still resolves and connects in full Chromium`): a meta refresh to `http://<random>.localhost:<canary port>/`. Assert the wrapped copy makes **no HTTP request** at the canary, and assert the host **is** resolved (the gap, pinned). If it ever stops resolving, the test fails on purpose: update it and follow-up F1.
  - **Known gap R2**: a script-made `<link rel=dns-prefetch>` is resolved (pinned, as in TASK-1085).
- [ ] **Step 4: Red first.** Temporarily change the `/d/` HTML branch to `body = served.bytes` (a local edit; never committed) and run the suite. Every wrapped assertion in A and in B's two static hints must FAIL, by reaching the canary or resolving. Record the counts. Restore the branch.
- [ ] **Step 5: Green and stable.** Run `pnpm --filter @ax/attachments exec vitest run src/__tests__/artifacts-download-hostile.browser.test.ts` three times in a row, all green. Each `it` gets an explicit timeout ≤ 120 s, and `beforeAll`/`afterAll` ≤ 120 s. The wall time should stay under about 3 minutes; if it doesn't, raise the pool size, not the settle times.
- [ ] **Step 6: Commit** `test(attachments): a downloaded artifact page opened from disk reaches nothing (TASK-1287)`. Put the red-first counts in the commit body.

### Task 5: Plugin-level page memory and `artifacts:read { purpose: 'download' }` `[tier: sensitive]`

Security-checklist: **required** (hook payload carrying agent output; fail-closed semantics). Boundary review: **required** (answers below go in the PR description).

**Files:** `packages/attachments/src/artifacts/types.ts`, `artifacts/handlers.ts`, `plugin.ts`; tests: the existing `artifacts:read` handler tests (`grep -rln "artifacts:read" packages/attachments/src/__tests__`).

- [ ] **Step 1: Failing tests.**
  1. With the real plugin: `artifacts:read({ artifactId, purpose: 'download' })` on an HTML artifact returns `bytes` that parse as the guard page (one iframe, no outer script, srcdoc holding the page). `sizeBytes === bytes.byteLength`; `mediaType`, `preview`, `filename` and `version` are unchanged. On a PNG and on a CSV it returns the stored bytes.
  2. Without `purpose`, an HTML artifact returns the stored bytes. The text-preview routes call it this way and must keep getting `not-previewable`.
  3. `purpose` set to `'view'`, `'raw'`, `1` or `null` → `invalid-payload`. `{ shareCode, purpose: 'download' }` → `invalid-payload`.
  4. A published HTML page over 4 MiB (and under the 100 MiB publish cap) with `purpose: 'download'` → PluginError code `refused`.
  5. A unit test of `createArtifactsReadHandler` with a stub `downloadCopy` answering `{ ok: false, kind: 'moment' }` → code `unavailable`, and with `kind: 'page'` → `refused`.
  6. **No content origin configured** (plugin config without `contentOrigin`): `purpose: 'download'` on HTML still returns the copy. That is the `ax serve` case.
  7. If the suite already checks for prepare-worker processes left over after shutdown, extend it to cover the plugin's page memory. If it doesn't, leave this point to review.
- [ ] **Step 2: Run, expect FAIL**: `DOCKER_HOST=<your socket> pnpm --filter @ax/attachments exec vitest run <the files>`
- [ ] **Step 3: Implement.**
  - `types.ts`: the `artifactId` variant of `ArtifactsReadInput` gains `purpose?: 'download'`, with this doc: *"`'download'`: the form a person takes away as a file. For a web page that is its guard-page copy (`downloadCopy` in content-origin.ts), and a page that can't be made into one is `refused` (the page) or `unavailable` (try again). Anything else is the stored bytes either way. Without it, the stored bytes: never hand those to a person as an HTML file."*
  - `handlers.ts`:
    - `fail`'s code union gains `'refused'`;
    - `createArtifactsReadHandler(deps: ArtifactHookDeps & { downloadCopy: (page: { bytes: Uint8Array; contentKey: string; filename: string }) => Promise<DownloadCopy> })`, with `import type { DownloadCopy }` from content-origin.ts;
    - validate `raw.purpose` (`undefined | 'download'`, otherwise `invalid-payload`), and make the share-code branch's "takes nothing else" check include `purpose`;
    - after the bytes: `if (raw.purpose === 'download' && described.preview === 'html') { const copy = await deps.downloadCopy({ bytes, contentKey: version.sha256, filename }); if (!copy.ok) throw fail(hookName, copy.kind === 'page' ? 'refused' : 'unavailable', copy.kind === 'page' ? 'this page cannot be handed out as a file' : 'try again in a moment'); bytes = copy.bytes; }`;
    - `registerArtifactHooks`'s `deps` gets the same intersection type, passed through to the read handler only. Mint and the other handlers are unchanged.
  - `plugin.ts`:
    - `let htmlPages: HtmlPages | undefined;` beside `contentOrigin`;
    - in init, right before `registerArtifactHooks`: `htmlPages = createHtmlPages({ logger: initCtx.logger })`. It starts no process until its first page;
    - pass `downloadCopy: (page) => htmlPages === undefined ? Promise.resolve(gone) : downloadCopy(htmlPages, page)`, where `gone` is a `{ ok: false, refusal: 'worker_failed', kind: 'moment' }` constant documented as "after shutdown";
    - step 8: `startContentOrigin({ ...config.contentOrigin, key, logger, serve, htmlPages })`;
    - its `catch` also closes `htmlPages` and sets it to `undefined`;
    - shutdown closes the content origin **first**, then `await htmlPages?.close(); htmlPages = undefined`;
    - update the plugin comment block that describes the content origin (around line 131): the page memory is now the plugin's, shared by `/v/`, `/d/` and `artifacts:read`.
- [ ] **Step 3b: Boundary review** (paste into the PR description):
  - *Alternate impl:* a store that keeps a pre-made safe copy beside each HTML version at publish time (a second blob), answered by the same `purpose: 'download'`.
  - *Payload fields that might leak:* none (`purpose: 'download'` mirrors `artifacts:mint-view-token`'s `purpose`; the error codes `refused` and `unavailable` are backend-neutral).
  - *Subscriber risk:* none. It's a service hook, and its one new caller (Download all) keys only on the two codes.
  - *Wire surface:* not an IPC action. It's in-process between channel-web and attachments, with no translation.
- [ ] **Step 4: Run, expect PASS**: `DOCKER_HOST=<your socket> pnpm --filter @ax/attachments test && pnpm typecheck`
- [ ] **Step 5: Commit** `feat(attachments): artifacts:read can answer with the download copy (TASK-1287)`.

### Task 6: Download all asks for the download form `[tier: integration]`

**Files:** `packages/channel-web/src/server/routes-artifacts.ts`; test: `packages/channel-web/src/__tests__/server/routes-artifacts.test.ts`.

- [ ] **Step 1: Failing tests** (stub bus, as the file already does):
  1. Every `artifacts:read` that `bundle()` makes carries `purpose: 'download'`. The `text` route's read carries **no** `purpose`.
  2. One entry's read throws a `PluginError` with code `refused`: the zip is `200` and holds every other entry, that entry is absent, and `initCtx.logger.warn('artifacts_bundle_left_out', { hook: 'artifacts:read', code: 'refused' })` fires (no id, no title).
  3. One entry's read throws code `unavailable`: `503` with `{ error: 'busy', message: "We couldn't bundle everything just now — try again in a moment." }`, no zip, and a warn `artifacts_bundle_unavailable`. No `error`-level line.
  4. The existing not-found skip and every existing Download all test still pass.
- [ ] **Step 2: Run, expect FAIL**: `pnpm --filter @ax/channel-web exec vitest run src/__tests__/server/routes-artifacts.test.ts`
- [ ] **Step 3: Implement.**
  - `bundle()` calls `bus.call<{ artifactId: string; purpose: 'download' }, ArtifactReadWire>('artifacts:read', ctx, { artifactId: summary.artifactId, purpose: 'download' })`.
  - In the `catch`, after `not-found`: `refused` → the warn line and `continue`; `unavailable` → the warn line, the 503, and `return`. Everything else → `answerHookFailure` (unchanged).
  - Add `const BUNDLE_TRY_AGAIN_MESSAGE = "We couldn't bundle everything just now — try again in a moment.";` beside the other three messages.
  - A comment above the loop: an HTML file goes in as its guard-page copy (TASK-1287). A page that can't be made into one is left out, as one deleted since the list was read is; it can't be downloaded alone either, and its preview says so. A page turned away for the moment fails the bundle, so a retry is complete.
- [ ] **Step 4: Run, expect PASS**, then `pnpm typecheck` (channel-web's tsc covers its tests).
- [ ] **Step 5: Commit** `feat(channel-web): Download all zips an HTML artifact as its guard-page copy (TASK-1287)`.

### Task 7: The drift guard covers the download page's frame `[tier: mechanical]`

**Files:** `scripts/__tests__/artifact-frame-strings-drift.test.js`.

- [ ] **Step 1:** Add `downloadPageSource(source)`. Copy `wrapperSource`, with `'export function downloadPage('` as the start. In `checkDrift`, add:
  - `need('content-origin.ts downloadPage', downloadPageSource(src.origin))`. Its source must include ` sandbox="${WRAPPER_FRAME_SANDBOX}"`, ` allow="${WRAPPER_FRAME_ALLOW}"` and `<style>${WRAPPER_CSS}</style>`, with one problem line for each that is missing.
  - `WRAPPER_CSS` (content-origin.ts) equals `STANDALONE_PAGE_CSS` (visual-doc.ts). Both are `const` literals today; use `literalOf`.
  - Update the header's "WHAT IT CHECKS" list.
- [ ] **Step 2:** Drifted-copy cases (the guard has to prove it can fail):
  - a `downloadPage` whose frame says `sandbox="allow-scripts"` literally reports a problem;
  - a source without `downloadPage` reports the shape problem;
  - a changed `STANDALONE_PAGE_CSS` reports a difference.
- [ ] **Step 3:** `pnpm test:scripts`, expect PASS. Commit `test(scripts): the drift guard covers the download page (TASK-1287)`.

### Task 8: Docs and stale lines `[tier: mechanical]`

**Files:** `docs/plans/2026-05-24-current-architecture.md`, `packages/channel-web/src/lib/file-download.ts`, `deploy/MANUAL-ACCEPTANCE.md`.

- [ ] **Step 1:** `current-architecture.md`:
  - **`:688-694`**: after "a download `application/octet-stream`", add that an HTML download is not the stored page but its guard-page copy (TASK-1287). That copy is one file whose outer document carries `DOWNLOAD_PAGE_CSP` in a meta tag and no script, and holds the page, put through the same transform with a no-quirks doctype, the same CSP and the prefetch meta in its own head, in a `srcdoc` frame with the app's sandbox. Download all zips the same copy (`artifacts:read` with `purpose: 'download'`). A page that can't be copied is a 204 (nothing saved, the tab stays) and is left out of a zip. The page memory is the plugin's, so Download all works without a content origin.
  - **`:757-760`**: the quoted line becomes "too large to preview or download here".
  - **The paragraph ending "…(TASK-1085; a follow-up card covers it).":** add R1 in plain words. In full Chromium, a navigation a `frame-src` refuses still looks up and connects to the named host, with no request sent, in the app, in a tab and in a downloaded copy; a follow-up card covers it.
- [ ] **Step 2:** `file-download.ts` (the `saveFromContentOrigin` doc): `/d/` answers with an attachment, so the click saves a file and leaves this page. A web page the origin can't make a safe copy of is a `204`: nothing is saved, and this page still stays. The doc should note why it is not a 4xx: Chromium replaces this page with an error page for any non-2xx (measured, TASK-1287).
- [ ] **Step 3:** `MANUAL-ACCEPTANCE.md` step 10: add "Open the downloaded HTML artifact from disk with the network inspector open: the page shows and works, and nothing it does makes a request. The zip's HTML file behaves the same." This mirrors the chat-visual step 5.
- [ ] **Step 4:** Prose sweep: `grep -rn -i -E "download it instead|downloads? (are|is) (always )?(an? )?(raw|octet)|raw (bytes|download)|stored bytes" docs/plans/2026-05-24-current-architecture.md packages/attachments/src packages/channel-web/src/server packages/channel-web/src/lib deploy/MANUAL-ACCEPTANCE.md`. Fix any remaining line that describes an artifact's **HTML download** as raw. Leave historical plans (`docs/plans/2026-11-*`) alone, because they are records.
- [ ] **Step 5:** Commit `docs: an HTML artifact downloads as its guard-page copy (TASK-1287)`.

### Task 9: Mutation check, gate, security note, follow-ups `[tier: sensitive]`

- [ ] **Step 1: Mutations.** Apply one at a time, never committed. **Predict in writing** which tests die before each run. Run the Node files of Tasks 2, 3 and 5, the browser suite from Task 4, the channel-web route test, and `pnpm test:scripts`. Record predicted against actual in the decisions shard (the TASK-1084 row 23 format).
  - M1: remove the outer CSP meta. A: meta refresh, `location =`, the anchor and `<base>` probes reach the canary. Node test 1 fails.
  - M2: drop `DOWNLOAD_PAGE_PREFIX` from the download form. The Node inner-structure and mode tests fail. The browser probably stays silent (the outer policy is inherited): defense in depth, and record that.
  - M3: `escapeAttrBytes` stops escaping `"`. The breakout, round-trip and property tests fail.
  - M4: a refusal answers 200 with the raw bytes. The Node 204 tests fail.
  - M5: the download key equals the view key. Node test 8 fails, and a view after a download serves the download form.
  - M6: `/d/` sends `served.bytes` for HTML. Families A and B (static hints) and the Node `/d/` tests fail.
  - M7: Download all without `purpose`. The channel-web test 1 fails.
  - M8: the frame's sandbox literal becomes `allow-scripts allow-same-origin`. The drift guard and Node test 1 fail.
- [ ] **Step 2: Gate:** `pnpm build && pnpm typecheck && DOCKER_HOST=<your socket> pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts && pnpm lint`. All green; a bail-early run doesn't count.
- [ ] **Step 3: Security note** (security-checklist skill; every item answered).
  - **Sandbox escape:** the outer document is unsandboxed and allows inline script. It has no script of its own; the escaping is tested (structure, breakout, round trip, property). The frame's sandbox has no `allow-same-origin`, `allow-top-navigation` or `allow-popups`.
  - **Prompt injection:** the agent's page reaches the person only inside the frame. Measured from disk; residuals R1 to R6.
  - **Supply chain:** `parse5` is dev-only, pinned to the version already in the lockfile.
- [ ] **Step 4: Follow-ups.** Hand these to auto-ship to file; do not file them yourself unless the builder brief says to:
  - **F1** `[sensitive]`: in full Chromium, a navigation refused by `frame-src` still resolves and connects (DNS exfiltration through the hostname), for the hosted viewer, the `/v/` tab wrapper, chat visuals and downloaded copies. Ideas: the guard cancels cross-document navigations through the Navigation API `navigate` event, and the transform cuts `<meta http-equiv=refresh>`. Measure both.
  - **F2** `[needs Vinay]`: the Files tab, generated-file chips and `GET /api/files` hand out agent-written HTML raw. Should every HTML file a person downloads from AX be a guarded copy?
  - **F3**: SVG and XML-with-XHTML artifacts and files run script when opened from disk.
  - **F4**: a refused download says nothing at click time (a mint-time check plus a toast), and a zip doesn't say what it left out.
  - **F5**: `/d/` with an expired or bad token is a 404, which replaces the app's tab in Chromium (pre-existing).
- [ ] **Step 5:** Commit the decisions-shard rows the builder added (mutation table, red-first counts) with the work.

## Ship notes

- The PR description carries: the boundary review (Task 5), the security note (Task 9), the measured table from the Design section (refusal responses, the `file://` probes), the residuals R1 to R6 in plain words, and the follow-ups F1 to F5.
- No deploy step. No config, chart or prod change. People see the change only in what a downloaded HTML file is.
