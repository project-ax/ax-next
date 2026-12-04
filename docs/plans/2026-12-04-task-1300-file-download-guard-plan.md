# TASK-1300: every HTML file a person downloads is a guard-page copy — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Files tab, the chat file chips and `GET /api/files` hand an agent's (or a person's) HTML page out as the same guard-page copy an artifact download is (#1294), never as the stored bytes.

**Architecture:** `@ax/attachments` gets one host-internal service hook, `attachments:download-copy { bytes, filename } → { bytes }`, that runs TASK-1287's `downloadCopy` on the plugin's one page memory. `@ax/channel-web` decides by the **saved name** (`savesAsPage`) which downloads are pages, reads such a page whole (4 MiB cap) and sends the hook's copy. `VisualFrame` keeps the raw visual HTML through a new `/api/files?…&as=source`, which saves as an inert `.txt`.

**Tech Stack:** TypeScript, the hook bus, vitest, Playwright (Chromium), Postgres testcontainers.

**Spec:** the TASK-1300 card (Vinay, 2026-12-04: option (a)); `docs/plans/2026-12-03-task-1287-artifact-download-guard-plan.md` (follow-up F2, residual R5; how the copy is built); decisions: `.claude/memory/decisions/2026-12-04-TASK-1300.md` (read it before Task 1).

## Global Constraints

- **Never the stored bytes on any failure.** A page that cannot be copied is refused; no fallback anywhere, in any branch, ever.
- I2: channel-web imports no other plugin. It calls the hook by the literal name `'attachments:download-copy'` and mirrors its types locally.
- I4: one page memory. The hook uses the plugin's existing `htmlPages`, not a new `createHtmlPages()`.
- `PAGE_EXTENSIONS` is exactly `html, htm, shtml, shtm, ehtml`. SVG, XML, XHTML, XSL and MHTML are TASK-1298's.
- The page cap is `HTML_COPY_MAX_PAGE_BYTES = 4 * 1024 * 1024`, inclusive, equal to `MAX_HTML_TRANSFORM_BYTES` (drift-guarded).
- A copy is sent as `application/octet-stream` + `Content-Disposition: attachment; filename="<sanitized name>"` + `X-Content-Type-Options: nosniff` + `Cache-Control: private, no-store`, with `Content-Length` = the copy's length. Never `text/html` on the app origin.
- Refusals: `413 { error: 'file-too-large' }`, `422 { error: 'page-refused' }`, `503 { error: 'page-copy-unavailable' }`. No download header on a refusal. A real user-file download's refusal goes out torn (the existing `realDownloadResponse` wrapper does it).
- Logs carry codes only: never a filename, path, title or byte.
- Commands: `--filter` comes before the script (`pnpm --filter @ax/x exec vitest run <file>`). Postgres and canary suites need an explicit `DOCKER_HOST` (CLAUDE.md "Docker-backed tests"). A browser suite that reports "skipped" has not passed.
- Server relative imports end in `.js` (`server-import-extensions.test.ts`). channel-web server test files start with `// @vitest-environment node` like their neighbours.
- Exact copy (Task 5):
  - Files tab, 422: `` `We couldn’t make a safe copy of this page, so nothing was saved. Ask ${agentName} for a simpler version, or for a PDF.` ``
  - File chip, 422: `'We could not make a safe copy of this page to download. Ask the agent for a simpler version, or for a PDF.'`

## Review Focus

1. **A name that only becomes a page name in the header or on disk.** A 257-character name ending `.htmlx` is cut to 255 by the header sanitizer and saves as `….htm`; `report.html.` and `report.html ` save as `report.html` on Windows; `REPORT.HTML`. All must get the copy. Pinned in Task 2.
2. **A page that changes while it is read, or between the probe and the download.** Never a mix, never the raw bytes: a 409 before the head; a copy refused on the real GET goes out torn. Pinned in Task 3's refusal table.
3. **The hook failing in a way nobody planned for.** A bus timeout, a plain throw, no hook registered, or the memory closed by shutdown must be a 503 and never the stored bytes. Pinned in Tasks 1 and 2.
4. **Chat visuals keep rendering.** `VisualFrame` must get the raw HTML (`as=source`), and that URL, if a person navigates to it, saves an inert `.txt`. Pinned in Task 4.
5. **Everything that is not a page is untouched.** Same bytes, same headers, still streamed in 1 MiB ranges: a 50 MiB `big.bin`, a PDF chip, a PNG preview. `notes.html.txt` and `page.htmlx` stay as stored. Pinned in Tasks 3, 4 and 7.

---

## Design

**Surfaces (all confirmed; evidence and owners in the decisions shard):**

| Surface | Route → code | Saved name | Today |
|---|---|---|---|
| Files tab | `GET /api/workspace/agents/:agentId/download/user-files/*` → `sendUserFileDownload` (`user-file-download.ts:189`) | `basenameOf(relPath)` | raw, octet-stream attachment |
| Agent-file chip | `GET /api/workspace/conversations/:id/download/user-files/*` → same helper | `basenameOf(relPath)` | raw |
| Artifact chip, attachment chip, visual, `<img>` | `GET /api/files` (`routes-attachments.ts:248`) → `attachments:download` | `displayName` | raw, html/svg/xml downgraded to octet-stream |

Nothing serves agent HTML inline on the app origin. The status route (`/status/user-files/*`) sends no bytes.

**Boundary review for `attachments:download-copy`** (copy into the PR):
- Alternate impl: a guard running in its own service (another process or pod, or a WASM sanitizer), or a converter to a static script-free page. The caller only asks "the form of these bytes a person may take away".
- Payload names that might leak: none (`bytes`, `filename` → `bytes`). There is deliberately no `sha256`/`contentKey`: the hook keys its cache on its own hash of the bytes.
- Subscriber risk: none (a service hook; callers send the bytes, never parse them).
- Wire surface: none. Host-internal; not in `@ax/ipc-protocol`, so a runner cannot call it.

**Why these statuses, not `/d/`'s 204:** see the decisions shard. In short: these routes are probed (fetch) or fetched, and a 204 would read as success and save nothing, or an empty file.

**Evidence chain for "the browser harness, per surface":** (1) the hook's output parses as the guard copy (`expectDownloadCopy`); (2) in the #1294 browser suite the hook's copy of every probe page is byte-identical to `/d/`'s, and copy-vs-raw-control visits run under `.htm`, `.shtml`, `.shtm`; (3) the canary shows each surface sends exactly the hook's bytes.

---

### Task 1: `attachments:download-copy` on the plugin's page memory [tier: sensitive]

Needs `security-checklist` (a new hook carrying untrusted bytes).

**Files:**
- Create: `packages/attachments/src/download-copy.ts`
- Modify: `packages/attachments/src/types.ts` (types and output schema, next to `DownloadOutputSchema` at `:124`)
- Modify: `packages/attachments/src/plugin.ts` (manifest `registers` `:186-198`; registration in init step 4 `:293-301`; hook-list comment `:122-170`)
- Modify: `packages/attachments/src/artifacts/content-origin.ts:375` and `:632-635` (comments only)
- Test: Create `packages/attachments/src/__tests__/download-copy-hook.test.ts`; modify `packages/attachments/src/__tests__/plugin.test.ts` (`:118-134`, and the describe at `:329`)

**Interfaces:**
- Consumes: `downloadCopy`, `createHtmlPages`, `DownloadCopy`, `MAX_HTML_TRANSFORM_BYTES` from `./artifacts/content-origin.js`; `ATTACHMENT_FILENAME_MAX` (1024) from `@ax/ipc-protocol`.
- Produces:
```ts
// types.ts
export interface DownloadCopyInput { bytes: Uint8Array; filename: string }
export interface DownloadCopyOutput { bytes: Uint8Array }
export const DownloadCopyOutputSchema: ZodType<DownloadCopyOutput>; // z.object({ bytes: z.instanceof(Uint8Array) })
// download-copy.ts
export const DOWNLOAD_COPY_HOOK = 'attachments:download-copy';
export interface DownloadCopyHookDeps {
  /** Same signature as ArtifactReadDeps['downloadCopy']: the plugin passes the SAME closure to both. */
  downloadCopy: (page: { bytes: Uint8Array; contentKey: string; filename: string }) => Promise<DownloadCopy>;
}
export function createDownloadCopyHandler(deps: DownloadCopyHookDeps): (ctx: AgentContext, input: DownloadCopyInput) => Promise<DownloadCopyOutput>;
export function registerDownloadCopyHook(bus: HookBus, pluginName: string, deps: DownloadCopyHookDeps): void; // returns: DownloadCopyOutputSchema
```
The handler, in order: validate (`bytes instanceof Uint8Array`; `filename` a string of 1 to `ATTACHMENT_FILENAME_MAX` characters; else `PluginError` `invalid-payload`, no work, no log). If `bytes.byteLength > MAX_HTML_TRANSFORM_BYTES`, warn `attachments_download_copy_refused { code: 'html_too_large', kind: 'page' }` and throw `refused` **before hashing**. Otherwise `contentKey = sha256(bytes)` as lowercase hex, `await deps.downloadCopy({ bytes, contentKey, filename })`. On `!ok`, warn `attachments_download_copy_refused { code: copy.refusal, kind: copy.kind }` and throw `refused` (kind `page`) or `unavailable` (kind `moment`). On `ok`, return `{ bytes: copy.bytes }`. Every `PluginError` carries `plugin: '@ax/attachments'` and `hookName: 'attachments:download-copy'`, with a message that names nothing of the page.

- [ ] **Step 1: Write the failing unit tests** in `download-copy-hook.test.ts` (a `new HookBus()`, the hook registered with `registerDownloadCopyHook`; capture warns the way `artifacts-hooks.test.ts:355-362` does):

```ts
it('hands back downloadCopy’s bytes, keyed by the sha256 of the bytes it was given', async () => {
  // fake deps.downloadCopy records its argument and answers { ok: true, bytes: COPY }
  expect(seen).toEqual([{ bytes: PAGE, contentKey: createHash('sha256').update(PAGE).digest('hex'), filename: 'Q3 report.html' }]);
  expect(Buffer.from(out.bytes).equals(COPY)).toBe(true);
});
it('refuses a page over MAX_HTML_TRANSFORM_BYTES before hashing or preparing it, logged html_too_large; the cap is inclusive', async () => {
  // MAX + 1 bytes: rejects { code: 'refused' }, downloadCopy never called,
  // warns == [{ event: 'attachments_download_copy_refused', fields: { code: 'html_too_large', kind: 'page' } }]
  // exactly MAX bytes: downloadCopy called once
});
it.each([
  ['plaintext', 'page', 'refused'], ['worker_oom', 'page', 'refused'],
  ['busy', 'moment', 'unavailable'], ['worker_failed', 'moment', 'unavailable'],
] as const)('a %s refusal (kind %s) is %s, logged by its code and kind only', async (refusal, kind, code) => {
  // rejects { code }; warns == [{ event: 'attachments_download_copy_refused', fields: { code: refusal, kind } }]
});
it('rejects anything but bytes and a 1–1024 character filename as invalid-payload, before any work', async () => {
  // bytes: 'x', [1, 2], undefined; filename: '', 7, 'a'.repeat(1025): each rejects { code: 'invalid-payload' }; downloadCopy never called; no warn
});
it('on a real page memory, the answer is the guard-page copy and equals downloadCopy for the same page and name', async () => {
  // pages = createHtmlPages(); deps = { downloadCopy: (p) => downloadCopy(pages, p) }
  // out = hook({ bytes: enc('<p id="t">hi</p>'), filename: 'site.html' })
  expect(expectDownloadCopy(out.bytes)).toContain('<p id="t">hi</p>');
  // equals (await downloadCopy(pages, { bytes, contentKey: sha256hex, filename: 'site.html' })).bytes; afterAll: pages.close()
});
```

- [ ] **Step 2: Run it and see it fail**

Run: `pnpm --filter @ax/attachments exec vitest run src/__tests__/download-copy-hook.test.ts`
Expected: FAIL, `Cannot find module '../download-copy.js'`.

- [ ] **Step 3: Implement `download-copy.ts` and the types.**

- [ ] **Step 4: Wire it into the plugin.** In init step 4, define one closure, `const copyOnPluginMemory = (page) => (htmlPages === undefined ? Promise.resolve(NO_PAGE_MEMORY) : downloadCopy(htmlPages, page))`. Pass it to `registerArtifactHooks` (replacing the inline one) and to `registerDownloadCopyHook(bus, PLUGIN_NAME, { downloadCopy: copyOnPluginMemory })`. In `registers`, add `DOWNLOAD_COPY_HOOK` right after `'attachments:list-for-conversation'`. In the comment block, list the hook with its callers (the Files tab, file chips and `/api/files` in channel-web), and say in the prepared-page-memory paragraph that it uses the same memory.

- [ ] **Step 5: Fix the two content-origin comments.** `:632`: `` `/d/`, `artifacts:read` and `attachments:download-copy` all come here ``. `:375`: "there is no other way to take the page away" becomes "there is no other way to take the page away as a page".

- [ ] **Step 6: Write the plugin-level tests** in `plugin.test.ts`:
  - The exact `registers` list (`:118`) gains `'attachments:download-copy'` after `'attachments:list-for-conversation'`.
  - `it('attachments:download-copy hands out the same copy as artifacts:read for the same page and name, prepared once on the one memory')`. Key `BLOBS` by the page bytes' **real** sha256 (the existing `'c'.repeat(64)` keys would never share a cache entry). `vi.spyOn(made.preparers[0]!, 'prepare')` after boot, then `read({ artifactId, purpose: 'download' })`, then the hook with `{ bytes: pageBytes, filename: 'Q3 report.html' }`. Expect equal bytes, `prepare` called once, `made.preparers` length 1. To spy on `prepare`, widen the hoisted `made.preparers` element type (`:23`) to include it.
  - `it('after shutdown, attachments:download-copy answers unavailable, never the bytes')`. Call `await plugin.shutdown!()` directly (it is idempotent, so the harness's own close later is safe), then `harness.bus.call('attachments:download-copy', …)`. It rejects `{ code: 'unavailable' }`.

- [ ] **Step 7: Run both files** (Docker for `plugin.test.ts`)

Run: `pnpm --filter @ax/attachments exec vitest run src/__tests__/download-copy-hook.test.ts src/__tests__/plugin.test.ts`
Expected: PASS. Also `pnpm --filter @ax/attachments exec tsc --build`: no errors.

- [ ] **Step 8: Commit** (`[TASK-1300] attachments:download-copy: a page's guard-page copy for bytes in hand, on the plugin's one page memory`).

---

### Task 2: channel-web's page rule and copy call [tier: sensitive]

Needs `security-checklist` (this rule decides which downloads are guarded).

**Files:**
- Create: `packages/channel-web/src/server/page-download-copy.ts`
- Modify: `packages/channel-web/src/server/routes-artifacts.ts:61-73`. Move `HTML_COPY_MAX_PAGE_BYTES` and its doc comment, verbatim, to the new file; then `import { HTML_COPY_MAX_PAGE_BYTES } from './page-download-copy.js'` and `export { HTML_COPY_MAX_PAGE_BYTES }` (`routes-artifacts.test.ts` keeps importing it from here). Add to the moved doc: the Files tab, file chips and `/api/files` refuse such a page with a 413 (TASK-1300).
- Modify: `scripts/__tests__/artifact-frame-strings-drift.test.js`. Rename `FILES.routes` to `FILES.pageCopy: 'packages/channel-web/src/server/page-download-copy.ts'`, rename the `need(...)` label at `:142`, the `src.routes` reads, the two `drift('routes', …)` self-tests (`:214-218`), the param doc (`:78`) and the header comment (`:20`).
- Modify: `packages/channel-web/src/server/plugin.ts:200`. Add `'attachments:download-copy'` to `calls` after `'attachments:download'`, with a one-line comment.
- Modify (boot stubs; each mock attachments plugin must register the new hard call, `notImpl` like its siblings): `packages/channel-web/src/__tests__/server/plugin.test.ts` (the mock at `~210-240`, and the exact `calls` list at `~755`), `stream-e2e.test.ts` (`~88-115`), `routes-chat.test.ts` (`~472-510`), `acceptance-e2e.test.ts` (`~134-165`).
- Test: Create `packages/channel-web/src/__tests__/server/page-download-copy.test.ts`

**Interfaces:**
- Produces:
```ts
export const HTML_COPY_MAX_PAGE_BYTES = 4 * 1024 * 1024; // this exact line: the drift guard reads it
/** Saved names a computer opens as a web page. TASK-1298 decides svg, svgz, xml, xsl, xhtml, xht, xhtm, mht, mhtml. */
export const PAGE_EXTENSIONS: ReadonlySet<string>; // 'html', 'htm', 'shtml', 'shtm', 'ehtml'
export function savesAsPage(downloadName: string): boolean;
export function sourceDownloadName(downloadName: string): string;
export type PageCopyRefusal =
  | { status: 413; error: 'file-too-large' }
  | { status: 422; error: 'page-refused' }
  | { status: 503; error: 'page-copy-unavailable' };
export function pageSizeRefusal(ctx: AgentContext, size: number): PageCopyRefusal | undefined;
export function makePageCopy(
  bus: HookBus,
  ctx: AgentContext,
  page: { bytes: Uint8Array; filename: string },
): Promise<{ ok: true; bytes: Buffer } | ({ ok: false } & PageCopyRefusal)>; // never throws
```
- `savesAsPage` judges `sanitizeContentDispositionFilename(downloadName)` (the name the header carries), with trailing `[.\s]+` dropped. The extension is what follows the last dot, non-empty, with no `.`, `/` or whitespace (the same regexes as `media.ts:153`), lowercased, then looked up in `PAGE_EXTENSIONS`.
- `sourceDownloadName` is `` `${sanitizeContentDispositionFilename(downloadName).slice(0, 251)}.txt` ``. The header sanitizer cuts at 255, so `.txt` always survives.
- `pageSizeRefusal` answers `{ status: 413, error: 'file-too-large' }` and warns `page_download_refused { code: 'html_too_large' }` when `size > HTML_COPY_MAX_PAGE_BYTES`. This is the only place that log line is written.
- `makePageCopy`, in order:
  1. Call `pageSizeRefusal(ctx, page.bytes.byteLength)`.
  2. Call `bus.call<…>('attachments:download-copy', ctx, { bytes, filename: page.filename.slice(0, 1024) })`. Keep the literal hook name: `manifest-declarations.test.ts` reads it. Mirror the input and output types locally (I2).
  3. On success, return a `Buffer` view of the answer, not a copy.
  4. `PluginError` `refused` → 422.
  5. `unavailable` → 503, with no channel-web log (the hook logged it).
  6. Anything else (a `timeout`, another code, a plain throw, no service) → 503, and warn `page_download_copy_failed { code }`, where `code` is the `PluginError` code or `'unknown'`.

- [ ] **Step 1: Write the failing tests** in `page-download-copy.test.ts`:

```ts
describe('savesAsPage', () => {
  it.each(['report.html', 'REPORT.HTML', 'a.htm', 'a.shtml', 'a.shtm', 'a.ehtml', 'a.html.', 'a.html ', 'a.html. . ', '.html', 'a b.html'])(
    '%s saves as a web page', (n) => expect(savesAsPage(n)).toBe(true));
  it('judges the name the header carries: cut to 255 characters, a longer name can end in a page extension', () => {
    expect(savesAsPage('a'.repeat(251) + '.htmlx')).toBe(true);  // saved as …a.htm
    expect(savesAsPage('a'.repeat(250) + '.shtmlz')).toBe(true); // saved as …a.shtm
  });
  it.each(['a.html.txt', 'a.htmlx', 'a.md', 'a', 'html', 'a.xhtml', 'a.svg', 'a.xml', 'a.mhtml', 'a.html​', 'a.ht ml'])(
    '%s does not', (n) => expect(savesAsPage(n)).toBe(false));
  it('is exactly the five page extensions (TASK-1298 owns the XML family)', () =>
    expect([...PAGE_EXTENSIONS].sort()).toEqual(['ehtml', 'htm', 'html', 'shtm', 'shtml']));
});
it('sourceDownloadName names the stored bytes a .txt the header carries whole', () => {
  expect(sourceDownloadName('Brooklyn.html')).toBe('Brooklyn.html.txt');
  expect(sourceDownloadName('a'.repeat(300) + '.html')).toBe('a'.repeat(251) + '.txt');
  expect(sourceDownloadName('...')).toBe('download.txt');
  expect(sourceDownloadName('x"\r\n.html')).toBe('x___.html.txt');
});
describe('makePageCopy', () => {
  it('asks attachments:download-copy on the caller’s ctx with the bytes and the name as given, and returns its bytes');
  it('refuses a page over HTML_COPY_MAX_PAGE_BYTES as 413 file-too-large without asking the hook, logged html_too_large; exactly the cap is asked');
  it('maps refused to 422 page-refused and unavailable to 503 page-copy-unavailable, logging nothing of its own');
  it.each(['timeout', 'invalid-return', 'a plain Error', 'no hook registered'])(
    '%s is 503 page-copy-unavailable, logged page_download_copy_failed by code; the result never holds the page');
});
```

- [ ] **Step 2: Run it and see it fail**

Run: `pnpm --filter @ax/channel-web exec vitest run src/__tests__/server/page-download-copy.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `page-download-copy.ts`, move the cap, repoint the drift guard, add the manifest call and the four boot stubs.**

- [ ] **Step 4: Run the tests that pin all of it**

Run: `pnpm --filter @ax/channel-web exec vitest run src/__tests__/server/page-download-copy.test.ts src/__tests__/server/manifest-declarations.test.ts src/__tests__/server/plugin.test.ts src/__tests__/server/stream-e2e.test.ts src/__tests__/server/routes-chat.test.ts src/__tests__/server/acceptance-e2e.test.ts src/__tests__/server/routes-artifacts.test.ts && pnpm test:scripts`
Expected: PASS. `manifest-declarations` fails until both the literal call and the `calls` entry exist; that is the point.

- [ ] **Step 5: Commit** (`[TASK-1300] channel-web: which downloads are pages (by the saved name), and their guard-page copy through attachments:download-copy`).

---

### Task 3: the Files tab and chat file chips hand a page out as its copy [tier: sensitive]

Needs `security-checklist` (untrusted content; the read-whole path and its races).

**Files:**
- Modify: `packages/channel-web/src/server/user-file-download.ts`:
  - `sendUserFileDownload` (`:189-292`).
  - One private helper that sets the download head (the four headers at `:259-272`) and streams a body with the existing incomplete-logging, used by both branches.
  - The module doc's status list (`:40-57`) gains the three page refusals.
  - The stale claim at `:112-127` (`:122` "means 'save this, do not run it'") gets the truth added: those three headers keep a file from running on our origin, but a saved file opens by its name, so a web page goes out as its guard-page copy (TASK-1300).
- Modify: `packages/channel-web/src/server/routes-workspace.ts:8857-8859` (the chip route's comment lists `422` too)
- Test: `packages/channel-web/src/__tests__/server/routes-workspace-download.test.ts`, `packages/channel-web/src/__tests__/server/routes-workspace-conversation-file.test.ts`

**Interfaces:**
- Consumes: `savesAsPage`, `pageSizeRefusal`, `makePageCopy` (Task 2).
- Produces: no new exports. `sendUserFileDownload`'s signature is unchanged.

The order of checks (the algorithm; existing steps unchanged):
```
page = savesAsPage(downloadName)
[existing] no range service → 503 · first range via fileBeforeHead · !isCheckable → 503 · size > 1 GiB → 413
[new]      page && pageSizeRefusal(ctx, first.size) → its status + { error }   (exactly one range read)
[existing] first range short → 409 file-changed
[new]      page →
             read offsets CHUNK, 2·CHUNK, … < size through fileBeforeHead, each isSameFile(answer, first, offset, CHUNK) else 409;
             then the final check range(size, 0) through fileBeforeHead, isSameFile(last, first, size, 0) else 409
             copy = makePageCopy(bus, ctx, { bytes: whole, filename: downloadName }) → refusal → status(copy.status).json({ error })
             probe → 200 { downloadable: true }   (after the copy: a refused page is said in words)
             head (the shared helper) + bodyStream(bytesInHand(copy.bytes), { contentLength: copy.bytes.byteLength })
             return
[existing] the non-page path, unchanged
```

- [ ] **Step 1: Write the failing tests.** In `routes-workspace-download.test.ts`, `standardBus()` registers a recording fake `attachments:download-copy`. It records `{ agentId: ctx.agentId, filename, bytes }` and answers `{ bytes: Buffer.concat([Buffer.from('copy:'), input.bytes]) }`. A `copyAnswer` override can make it throw `refused`, `unavailable` or `timeout` instead. Tests:

```ts
it('hands a web page out as its guard-page copy: the whole file and its name go to attachments:download-copy on the agent’s ctx; body and Content-Length are the copy’s', async () => {
  // files 'site/report.html' = 'hi'; download('site%2Freport.html')
  expect(d.captured.statusCode).toBe(200);
  expect(d.body().toString()).toBe('copy:hi');
  expect(d.captured.contentLength).toBe(7);
  expect(d.captured.headers).toEqual({ 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="report.html"', 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store' });
  expect(copyCalls).toEqual([{ agentId: 'a1', filename: 'report.html', bytes: 'hi' }]);
});
it('reads a page of several ranges whole, each held to the first, before its head', async () => {
  // 2.5 MiB page: rangeCalls == [[0, CHUNK], [CHUNK, CHUNK], [2 * CHUNK, CHUNK], [size, 0]] before any header; the hook got every byte
});
it('copies a page of exactly HTML_COPY_MAX_PAGE_BYTES; one byte more is 413 after exactly one range call, the hook never asked, logged html_too_large');
it('a probe of a page makes its copy first: 200 { downloadable: true }, the hook asked once, no body');
it('decides by the saved name: report.HTML. and page.shtm are copied; notes.html.txt, page.htmlx and plan.md go out as stored without the hook');
it('copies an empty page');
```
Add four rows to the existing table `'a probe answers $label in words, and the real download sends the same refusal torn'` (`~1300-1436`): a page over the cap → `413 file-too-large`; a page whose second range changes version → `409 file-changed` (the hook never asked); the hook `refused` → `422 page-refused`; the hook `unavailable` → `503 page-copy-unavailable`. Each row checks: the probe gets words, the real GET is torn (`expectTorn`), the reads match, no body, and no download header.

In `routes-workspace-conversation-file.test.ts`: `it('a chip’s web page downloads as its guard-page copy')` (with its own fake hook), plus a `422 page-refused` case through that file's `expectTorn` (`:226`).

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @ax/channel-web exec vitest run src/__tests__/server/routes-workspace-download.test.ts src/__tests__/server/routes-workspace-conversation-file.test.ts`
Expected: the new tests FAIL (the body is the raw `hi`); every existing test still passes.

- [ ] **Step 3: Implement the page branch, the shared head helper and the comment fixes.**

- [ ] **Step 4: Run them again.** Same command. Expected: PASS, the existing tests included (non-page files are untouched).

- [ ] **Step 5: Commit** (`[TASK-1300] Files tab and file chips: a web page downloads as its guard-page copy, read whole and checked before its head`).

---

### Task 4: `/api/files` hands a page out as its copy; `?as=source` keeps chat visuals working [tier: sensitive]

Needs `security-checklist` (untrusted content on the app origin; a new query parameter).

**Files:**
- Modify: `packages/channel-web/src/server/routes-attachments.ts`:
  - `getFile` (`:248-310`).
  - Comments: `:41-47` (I5: the downgrade keeps a page from running here; a page a person takes away is its copy; `as=source` is text) and `:52-57` (the visual renderer reads `as=source`, not the download).
- Modify: `packages/channel-web/src/components/workspace/visual/visual-source.ts`. `fetchVisualHtml`'s URL gains `&as=source`; the header comment (`:3-4`) says what it now reads.
- Test: `packages/channel-web/src/__tests__/server/routes-attachments-content-type.test.ts` (rewrite VISUALS-1 at `:107`; add a recording `attachments:download-copy` stub plugin beside `downloadStubPlugin`), `packages/channel-web/src/__tests__/server/routes-attachments.test.ts` (real plugin + Postgres), `packages/channel-web/src/components/workspace/visual/__tests__/visual-source.test.ts:51`, `packages/channel-web/src/components/workspace/visual/__tests__/VisualFrame.test.tsx:97`

**Interfaces:**
- Consumes: `savesAsPage`, `sourceDownloadName`, `makePageCopy` (Task 2); `DOWNLOAD_COPY_HOOK` behaviour (Task 1) in the real-plugin test.

The order (algorithm):
```
auth → id + conversationId (as today) + `as`: absent, or exactly 'source'; else 400 { error: 'invalid-payload' } before any hook
attachments:download (404 mapping unchanged)
as === 'source' → 200 · content-type 'text/plain; charset=utf-8' · content-length · 'attachment; filename="' + sourceDownloadName(displayName) + '"' · nosniff · 'private, no-store' · the stored bytes
savesAsPage(displayName) → makePageCopy(bus, ctx, { bytes: out.bytes, filename: out.displayName })
     refusal → status(copy.status) · 'cache-control: private, no-store' · json({ error })
     ok → 200 · 'application/octet-stream' · content-length = copy length · 'attachment; filename="<sanitized displayName>"' · nosniff · 'private, no-store' · the copy
else → unchanged (downloadContentType, stored size)
```

- [ ] **Step 1: Write the failing tests.** In `routes-attachments-content-type.test.ts` (stubs):

```ts
it('(VISUALS-1) a text/html row named visual.html is its guard-page copy: octet-stream, attachment, nosniff, no-store, Content-Length of the copy', async () => {
  // body === the copy stub's answer; the stub saw { bytes: '<p>x</p>', filename: 'visual.html' }
  // content-length === String(body.byteLength); content-disposition 'attachment; filename="visual.html"'
});
it('as=source gives the stored bytes as text, saved as .txt', async () => {
  // 200; 'text/plain; charset=utf-8'; 'attachment; filename="visual.html.txt"'; nosniff; 'private, no-store'; body '<p>x</p>'; copy stub never called
});
it.each(['raw', '', 'SOURCE'])('as=%s is a 400 before attachments:download runs');
it('decides by the saved name: a text/plain row named notes.html is copied; a text/html row named notes.txt is not (octet-stream, as stored)');
it.each([
  ['over 4 MiB', 413, 'file-too-large'], ['refused', 422, 'page-refused'], ['unavailable', 503, 'page-copy-unavailable'], ['timeout', 503, 'page-copy-unavailable'],
])('a page %s is %i %s: JSON, no-store, no content-disposition, never the stored bytes');
```
In `routes-attachments.test.ts` (real `createAttachmentsPlugin()`):
```ts
it('a person’s own upload named page.html comes back as its guard-page copy, byte for byte the hook’s; as=source gives it back as stored', async () => {
  // commitUpload({ name: 'page.html', type: 'text/plain', body: '<p id="mine">hello</p>' })
  // body equals (await harness.bus.call('attachments:download-copy', ctx, { bytes: Buffer.from(raw), filename: 'page.html' })).bytes
  // body !== raw; content-length === String(body.byteLength); as=source → raw text
});
```
Visual tests: the expected URL in `visual-source.test.ts:51` and `VisualFrame.test.tsx:97` gains `&as=source`.

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @ax/channel-web exec vitest run src/__tests__/server/routes-attachments-content-type.test.ts src/__tests__/server/routes-attachments.test.ts src/components/workspace/visual/__tests__/visual-source.test.ts src/components/workspace/visual/__tests__/VisualFrame.test.tsx`
Expected: the new and updated tests FAIL.

- [ ] **Step 3: Implement the route branches, the visual URL and the comment fixes.**

- [ ] **Step 4: Run them again** (same command, Docker for `routes-attachments.test.ts`). Expected: PASS.

- [ ] **Step 5: Commit** (`[TASK-1300] /api/files: a web page downloads as its guard-page copy; the chat visual reads ?as=source`).

---

### Task 5: say a refused page in words [tier: mechanical]

Invoke the `ux-design` skill (advisory) on the two sentences in Global Constraints. If it changes the wording, update the tests and add a row to the decisions shard. No component changes, so `shadcn` is not needed.

**Files:**
- Modify: `packages/channel-web/src/lib/file-download.ts`:
  - `downloadFailureMessage` (`:199-238`) gets a `422` branch with the Files tab sentence.
  - The doc at `:174` says seven outcomes.
  - The `503` comment at `:221-227` also covers "the page's safe copy could not be made just now".
- Modify: `packages/channel-web/src/components/workspace/GeneratedFileChip.tsx:142-152`. A `422` maps to the chip sentence, for both chip kinds.
- Test: `packages/channel-web/src/lib/__tests__/file-download.test.ts` (new 422 test; the "each outcome its own sentence" test at `~203` adds 422 and expects 7), `packages/channel-web/src/components/workspace/__tests__/GeneratedFileChip.test.tsx` (`it.each(['agent file', 'attachment id'])('says a page could not be made safe on a 422 (%s)')`)

- [ ] **Step 1: Write the failing tests.** Expect the exact sentences.
- [ ] **Step 2: Run them and see them fail.** Run: `pnpm --filter @ax/channel-web exec vitest run src/lib/__tests__/file-download.test.ts src/components/workspace/__tests__/GeneratedFileChip.test.tsx`. Expected: FAIL (the generic retry sentence).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them again.** Expected: PASS.
- [ ] **Step 5: Commit** (`[TASK-1300] A page AX can't copy safely says so, instead of "try again"`).

---

### Task 6: browser evidence: the hook's copy is `/d/`'s, and holds under every page name [tier: sensitive]

**Files:**
- Modify: `packages/attachments/src/__tests__/artifacts-download-hostile.browser.test.ts`. Add a nested `describe('the same copy through attachments:download-copy (TASK-1300)')` inside the outer describe at `:538`, so `artifacts` and `downloads` are filled.

**Interfaces:**
- Consumes: `registerDownloadCopyHook`, `DOWNLOAD_COPY_HOOK` (Task 1); the suite's `startCanary`, `artifactDoc`, `examine`, `PROBES`.

- [ ] **Step 1: Write the tests.** `beforeAll`: a `new HookBus()`, a fresh `createHtmlPages()`, `registerDownloadCopyHook(bus, '@ax/attachments', { downloadCopy: (p) => downloadCopy(pages, p) })`. Then, one at a time (the busy limit), ask the hook for every page in `artifacts` with `filename: \`${id}.html\``. For `EXTS = ['htm', 'shtml', 'shtm']` and the `fetch` and `nested-iframe` probes, with **fresh canaries**, write the hook's copy as `<probe>.<ext>` and the raw page as `<probe>-control.<ext>`. `afterAll` closes the pages and the canaries.

```ts
it('every probe page’s copy through the hook is byte-identical to /d/’s, so every family above covers the Files tab, the chips and /api/files', () => {
  for (const [id] of artifacts) expect.soft(hookCopies.get(id)!.equals(visitOf(downloads, id).bytes), id).toBe(true);
});
it.each(EXTS)('control: a raw page saved as .%s runs and reaches its canary from disk');   // headless shell, family A's settle
it.each(EXTS)('the copy saved as .%s reaches nothing from disk, and its first script ran in the frame');
```
**Measurement rule.** INFERRED: Chromium opens all three extensions as HTML. If a control is silent under one of them, keep that extension in `PAGE_EXTENSIONS` (other browsers and systems may still open it as a page). Drop only that control row, and add a decisions-shard row with the measurement. `.ehtml` is Firefox-only (INFERRED) and has no row here.

- [ ] **Step 2: Prove the tests can fail.** Temporarily write the raw page as the `.htm` copy file. Expect that row of "the copy … reaches nothing" to FAIL. Revert the change.

Run: `pnpm --filter @ax/attachments exec vitest run src/__tests__/artifacts-download-hostile.browser.test.ts`
If Chromium is missing, install it with `pnpm --filter @ax/channel-web exec playwright install chromium`. A "skipped" suite has not passed.

- [ ] **Step 3: Run the suite clean.** Same command. Expected: PASS, with nothing skipped.
- [ ] **Step 4: Commit** (`[TASK-1300] Browser evidence: the hook's copy is /d/'s, and stays silent from disk as .htm, .shtml and .shtm`).

---

### Task 7: the canary drives each surface through the real assembly [tier: integration]

**Files:**
- Modify: `presets/k8s/src/__tests__/acceptance.test.ts`
- Modify: `presets/k8s/src/__tests__/preset.test.ts` (the artifacts describe at `~1885`)

- [ ] **Step 1: Write the canary assertions.** Use the block's own `bus` and any ctx for `bus.call('attachments:download-copy', …)`.
  - **Visual via `/api/files`** (`~2729-2735`): replace `expect(await visualResp.text()).toBe(VISUAL_HTML)`. The body must equal the hook's bytes for `{ bytes: Buffer.from(VISUAL_HTML), filename: 'Brooklyn.html' }` and must not be `VISUAL_HTML`. Keep the header checks and add `content-disposition` `'attachment; filename="Brooklyn.html"'`. Then `…&as=source` gives 200, `text()` `=== VISUAL_HTML`, `text/plain; charset=utf-8` and `'attachment; filename="Brooklyn.html.txt"'`.
  - **Files tab** (after step 8, `~3420`):
    - `reports/status.html` downloads as exactly the hook's bytes for `(bytes, 'status.html')`, with `content-length` = the copy's length; its probe gives `200 { downloadable: true }`.
    - `reports/too-big.html` of `4 * 1024 * 1024 + 1` bytes: its probe gives `413 { error: 'file-too-large' }`.
    - `reports/refused.html` = `'<p>before</p><plaintext><p>after'` (the transform's real `plaintext` refusal): its probe gives `422 { error: 'page-refused' }`.
    - The existing `big.bin` checks stay: non-page bytes are unchanged.
  - **Chip route** (`~3566-3575`): an `.html` file in the chip's agent area downloads through the conversation route as the hook's bytes. The existing PDF chip checks stay.
  - **`preset.test.ts`**: `@ax/attachments` registers `'attachments:download-copy'`, no other plugin does, and `@ax/channel-web`'s `calls` contains it.

- [ ] **Step 2: Run them**

Run: `pnpm --filter @ax/preset-k8s exec vitest run src/__tests__/acceptance.test.ts src/__tests__/preset.test.ts` (with `DOCKER_HOST`)
Expected: PASS. Before Tasks 3 and 4 these assertions fail, so if you write them first, run them first.

- [ ] **Step 3: Commit** (`[TASK-1300] Canary: the Files tab, a file chip and /api/files each send exactly attachments:download-copy's page`).

---

### Task 8: docs [tier: mechanical]

**Files:**
- Modify: `docs/plans/2026-05-24-current-architecture.md`:
  - `:443-444`: the chart card loads the visual through `attachments:download` (`/api/files?…&as=source`, the stored bytes as text).
  - `:556-578`: one sentence. A file saved under a web-page name (`html, htm, shtml, shtm, ehtml`) is read whole (4 MiB, 413 above; a change before the head is a 409) and sent as its guard-page copy through `attachments:download-copy`. Its probe makes the copy; a page the guard refuses is a 422, and one it cannot copy now is a 503.
  - `:714-735`: after "An HTML download is not the stored page but its guard-page copy (TASK-1287)", add that since TASK-1300 this holds for every HTML file a person downloads from the app (the Files tab, file chips, `/api/files`), decided by the saved name, through `attachments:download-copy` on the same page memory. SVG and XML files are TASK-1298's.
- Modify: `deploy/MANUAL-ACCEPTANCE.md`, the artifacts scenario. After step 10 (`~2029-2038`), add step 11: "From the Files tab, from a chat chip of a file the agent wrote, and from an upload of yours named `.html`, download an HTML file and open it from disk with the network inspector open. The page shows, and nothing it does makes a request." The criteria line "Steps 1-10" becomes "Steps 1-11".

- [ ] **Step 1: Make the edits.** Plain voice, short sentences (CLAUDE.md "Voice & Tone"). Do not edit `docs/plans/2026-12-03-task-1287-artifact-download-guard-plan.md`: it is a historical plan, and its F2/R5 lines are answered by the first row of this card's decisions shard.
- [ ] **Step 2: Check nothing else still says these downloads are raw.** Run: `grep -rn -i "do not run it\|fetch().text()\|opaque download\|Excluded.*Files tab" packages/channel-web/src docs/plans/2026-05-24-current-architecture.md deploy/MANUAL-ACCEPTANCE.md`. Expected: no line that is still false.
- [ ] **Step 3: Commit** (`[TASK-1300] Docs: every HTML download is a guard-page copy; a walk step to open them from disk`).

---

### Task 9: security note, mutation checks, full gate [tier: sensitive]

- [ ] **Step 1: Run `security-checklist`** (untrusted content: agent HTML and uploads; a new hook carrying untrusted bytes; a new query parameter). Answers the note must carry:
  - The hook reads nothing stored, so it needs no ACL. Every route keeps its own ACL first (`attachments:download`'s owner gate; the user-file routes' agent ACL and path validation).
  - The hook is not an IPC action.
  - The content key is the hook's own hash.
  - Inputs are bounded (4 MiB before hashing; filename ≤ 1024).
  - Never the stored bytes on any failure.
  - `as=source` grants nothing new: the same bytes, now an inert `.txt`.
  - Logs carry codes only.
  - No new dependency.
  - Residuals and follow-ups from the decisions shard.
- [ ] **Step 2: Mutation checks.** For each mutant, predict which test catches it, apply the mutant, run, revert, then compare (memory: "Mutation: predict, then diff"):

| Mutant | Must fail |
|---|---|
| `savesAsPage` judges the raw name, not the sanitized one | Task 2 "cut to 255 characters" |
| no trailing-dot/space strip | Task 2 `a.html.` row |
| `shtm` or `ehtml` dropped from the set | Task 2 set pin and rows |
| on `refused`, send the stored bytes | Task 3 table row 422; Task 4 refusal rows |
| `/api/files` copy sent with `out.sizeBytes` as Content-Length | Task 4 real-plugin test |
| `as=source` name without `.txt` | Task 4 `as=source` test |
| the hook keys on a constant / a caller key | Task 1 "prepared once on the one memory" |
| `kind: 'moment'` mapped to `refused` | Task 1 `busy` row |
| the probe answers before the copy | Task 3 probe test and the 422 table row |
| `VisualFrame` without `&as=source` | Task 4 visual tests |

- [ ] **Step 3: Full gate** (Docker and Chromium present)

Run: `pnpm build && pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts && pnpm lint`
Expected: all pass. `auth-better`'s Docker teardown timeout with every assertion passing is the known local flake (CLAUDE.md); say so if it happens, and don't stop there.

- [ ] **Step 4: The PR description carries:**
  - the boundary review (Design);
  - the security note;
  - the evidence chain;
  - what changes for people: a downloaded `.html` looks and works the same when opened, but it is a guarded copy, not the source file. A multi-file site will not work from disk. A page over 4 MiB, or one the guard refuses, is refused with a sentence;
  - the residuals;
  - the follow-ups below.

## Residuals (stated, not solved)

- An extensionless file holding HTML is not copied; a browser it is dragged into may still sniff it as a page (INFERRED).
- A non-UTF-8 page decodes as UTF-8 in the copy (as for artifacts).
- A copy is built per request (up to ~24 MiB realistic), so many concurrent downloads of a heavy cached page cost host memory. This is the same class as `/d/`, and as `/api/files` serving a 25 MiB upload whole today.
- `AttachmentChip` opens a refusal's JSON in its new tab.
- TASK-1287's R1–R4 apply to these copies too.

## Follow-ups (file as cards)

1. **(High) Default-deny naming for user files.** The Files tab, file chips and uploads should name executable types the way `downloadFilename` names artifacts: `.hta`, `.js`/`.vbs` (Windows Script Host), `.bat`, `.cmd`, `.ps1`, `.command`, `.url`, `.webloc`, archives. These run with no browser sandbox at all.
2. A "download the source" option (as `.txt`) for HTML in the Files tab.
3. TASK-1298 (already a card): SVG, XML, XHTML, XSL and MHTML, using the `PAGE_EXTENSIONS` seam.
4. A host-wide bound on concurrent page copies, shared by `/d/`, Download all and these routes.
5. `AttachmentChip`: say a refusal in the app instead of a JSON tab.
