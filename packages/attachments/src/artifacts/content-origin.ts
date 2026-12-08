import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  faultLogFields,
  makeAgentContext,
  sanitizeContentDispositionFilename,
  type HookBus,
  type Logger,
} from '@ax/core';
import { createHtmlPreparer, faultSeverity, MAX_PREPARED_BYTES, type HtmlPreparer, type PoolRefusal, type PrepareRefusal } from '@ax/frame-guard';
import { describeMediaType, downloadFilename, type ArtifactPreview } from './media.js';
import type { ArtifactStore } from './store.js';
import { injectTheme } from './theme.js';
import { linkBindingFor, verifyViewToken, type ViewTokenClaims } from './view-token.js';

/**
 * The content origin (§6.5): a second HTTP listener, on a different site from
 * the app, that serves artifact bytes and nothing else. What it renders is
 * attacker-controlled HTML, so it must hold nothing worth stealing:
 *
 * - No cookie is read or set, there is no session and no API. The only
 *   credential is a view token in the path (view-token.ts): one version of one
 *   artifact, for minutes.
 * - Every response says nosniff, private no-store and no-referrer, so the token
 *   in the URL is not cached and not sent onward as a Referer.
 * - HTML gets the strict CSP: no CSP-governed network (`connect-src 'none'`),
 *   no forms, and only the app, and this origin's own wrapper page, may frame
 *   it. CSP governs neither WebRTC nor the resource hints a `<link>` asks for
 *   (dns-prefetch, preconnect and prerender: a lookup, a connection, in Chromium
 *   a whole GET), so the HTML is also rewritten (@ax/frame-guard
 *   `prepareArtifactHtml`, in a worker process of its own, not on this thread):
 *   child frames, declarative shadow roots and hint links are cut, and a guard
 *   script that locks WebRTC goes first in `<head>`. The page is also sent
 *   `X-DNS-Prefetch-Control: off`, which only Firefox was seen to honour. A page
 *   the rewrite cannot handle safely (or one over MAX_HTML_TRANSFORM_BYTES) is a
 *   422 with one fixed line of text; HTML is never served untransformed. Images
 *   get the sandboxing CSP, so an SVG opened on its own runs no script.
 *   Downloads are octet-stream attachments, and an HTML download is not the
 *   page as stored but its guard-page copy (TASK-1287, `downloadCopy`): one file
 *   whose outer document has the download policy in a CSP meta tag and no
 *   script, and holds the prepared page in a sandboxed srcdoc frame whose own
 *   head carries the guard, the same CSP and the prefetch meta. A page that
 *   can't be made into one is a bare 204, never its bytes.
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
 *   Two residuals, stated plainly. The guard is an enumeration of the routes we
 *   know about, so a browser API that makes a child frame or shadow root outside
 *   those entry points would get past it; the real fix for that is
 *   network-level (TASK-1065). And a resource hint a script makes at run time
 *   still reaches the network: measured in Chromium 147 for all three (a
 *   prerender is a whole GET) and in Playwright's WebKit 26.4 for preconnect.
 *   The cut reads only the markup, and no header stops it.
 *   TASK-1085's known-gap tests pin that until a follow-up card closes it.
 * - Nothing logs the request path or the token. A line names the route
 *   pattern, the status and the failure's codes (TASK-1044).
 * - Every refusal to look something up (bad, forged, expired token; missing
 *   artifact, version or bytes; wrong route for the token; a link that went
 *   off) is the same 404. A page the origin FOUND but will not serve (HTML the
 *   transform refuses, or too big for it) is a 422 with one fixed line and the
 *   download CSP: the requester holds a valid token for it, so that tells them
 *   nothing they could not already see, and without it a page that rendered
 *   before would read as "not found". There are three lines, one for a page that
 *   is too big or too heavy to preview (or to download: its copy meets the same
 *   caps), one for a page that was turned away unseen (busy, or the worker
 *   failed: try again) and one for the rest, each the same whatever the cause
 *   within its kind. A refused download is the bare 204 above, with no line: it
 *   saves nothing and says nothing at click time, and the preview may well have
 *   shown the page (a copy can be refused where the preview was not: a busy
 *   moment, or a page at a cap its copy's few more bytes cross). Telling the
 *   person is a follow-up (F4 in the TASK-1287 plan). The reason goes to the log
 *   (warn, as a code) and nowhere else.
 */

export interface ServedArtifact {
  bytes: Uint8Array;
  mediaType: string;
  preview: ArtifactPreview;
  filename: string;
  /**
   * Names these exact bytes, for the prepared-HTML cache: the blob's content
   * hash. Optional; a serve without one (a test stub) is never cached.
   */
  contentKey?: string;
}

export interface ContentOriginOptions {
  host: string;
  port: number;
  /**
   * What URLs are minted under, and the origin the wrapper page's `frame-src` names (never the request's Host).
   * Defaults to `http://127.0.0.1:<bound port>` (tests).
   */
  publicOrigin?: string;
  /** The app origins allowed to frame HTML (`frame-ancestors`). */
  frameAncestors: string[];
  key: Uint8Array;
  serve: (c: ViewTokenClaims) => Promise<ServedArtifact | null>;
  /** Where a failed lookup's route + codes go. Defaults to stderr. */
  logger?: Logger;
  /**
   * Bounds of the prepared-HTML cache, and of the refusals kept beside it. A knob
   * for tests: a byte bound is only visible with pages that add up to it (the real
   * one is 32 MiB), and the clock the minute `worker_timeout` is remembered for is
   * measured on is something a test has to be able to move. Not with `htmlPages`.
   */
  htmlCache?: { maxEntries?: number; maxBytes?: number; maxRefusals?: number; now?: () => number };
  /**
   * What prepares HTML pages. Default: a worker process of its own, closed with
   * the origin, so a page that costs the transform seconds, or all of its memory,
   * costs them there and not on the thread that serves every request, and a page
   * that needs more memory than the worker is given ends the worker and nothing
   * else. A test can pass its own (which it then closes itself). Not with `htmlPages`.
   */
  htmlPreparer?: HtmlPreparer;
  /**
   * The plugin's page memory (`createHtmlPages`), shared with `artifacts:read`; not closed by the origin. Exclusive
   * with `htmlPreparer` and `htmlCache`, which make the memory the origin makes for itself when this is not given.
   */
  htmlPages?: HtmlPages;
}

export interface ContentOriginHandle {
  url: string;
  close(): Promise<void>;
}

const PLUGIN_NAME = '@ax/attachments';

const IMAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
/**
 * Sent with HTML: the page, and the wrapper page a tab gets. The app's iframe,
 * and the wrapper's, already say the same in their `allow` attribute; the
 * header covers a document opened on its own (the wrapper, in a tab), where only
 * the header can. Chromium enforces it; other engines ignore it quietly.
 */
const HTML_PERMISSIONS_POLICY = 'camera=(), microphone=(), display-capture=(), geolocation=()';
const DOWNLOAD_CSP = "default-src 'none'; sandbox";

function htmlCsp(frameAncestors: readonly string[]): string {
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline' 'self'",
    "img-src data: blob: 'self'",
    "font-src 'self'",
    "connect-src 'none'",
    "form-action 'none'",
    // `'self'` is for this origin's wrapper page (TASK-1084). Nothing else here
    // is an HTML document with a real origin: pages are sandboxed, and the rest
    // is an image, a download or text.
    `frame-ancestors ${frameAncestors.join(' ')} 'self'`,
    // Ruling R8: the page runs in an opaque origin whoever frames it (the app,
    // the wrapper page, or an embedder that forgot the attribute), so two
    // artifacts never share storage on this origin.
    'sandbox allow-scripts allow-downloads',
  ].join('; ');
}

/**
 * The wrapper's frame gets the app's sandbox: `URL_SANDBOX` in the package Frame (packages/ui Frame.tsx), which
 * channel-web's ArtifactPreview renders, restated (no cross-plugin import). The root drift guard
 * (scripts/__tests__/artifact-frame-strings-drift.test.js) keeps the two equal.
 */
const WRAPPER_FRAME_SANDBOX = 'allow-scripts allow-downloads';
/** ...and the app's `allow`: `FRAME_ALLOW` in that same Frame.tsx, restated, and kept equal by the same guard. */
const WRAPPER_FRAME_ALLOW = "camera 'none'; microphone 'none'; display-capture 'none'; geolocation 'none'";
/**
 * Added to the page's URL by the wrapper's frame. The origin ignores it (and so does CSP path matching); it makes
 * the frame's URL differ from the wrapper's, so no browser rule against a frame of its parent's own URL can stop it.
 */
const WRAPPER_FRAME_QUERY = '?frame';
/** The wrapper's one style block: the frame fills the tab. */
const WRAPPER_CSS = 'html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}';
/** What a view token is made of (`verifyViewToken` admits nothing else). The wrapper puts one in a header and an attribute. */
const VIEW_TOKEN_CHARS = /^[A-Za-z0-9._-]+$/;

/**
 * What a request for an HTML view gets when the browser does not say it is for a frame, a tab above all
 * (TASK-1084): a page of the origin's own with no script and nothing of the artifact, that frames the page's own
 * URL with the app's sandbox, under a CSP whose `frame-src` allows that URL and nothing else. The page's own
 * navigation answers to that `frame-src`, so it can go nowhere but where it is. `contentOrigin` is the origin's
 * configured URL, never the request's Host.
 */
export function topLevelWrapper(contentOrigin: string, token: string): { csp: string; html: string } {
  if (!VIEW_TOKEN_CHARS.test(token)) {
    throw new Error('content origin: a view token with unexpected characters reached the wrapper page');
  }
  const csp = [
    "default-src 'none'",
    // Its own fixed block. Nothing of the agent's is in this document, so a hash would protect nothing, and one
    // that stopped matching would fail quietly (an unstyled frame).
    "style-src 'unsafe-inline'",
    `frame-src ${contentOrigin}/v/${token}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
  const html =
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Artifact</title>' +
    `<style>${WRAPPER_CSS}</style></head><body>` +
    `<iframe src="/v/${token}${WRAPPER_FRAME_QUERY}" sandbox="${WRAPPER_FRAME_SANDBOX}" allow="${WRAPPER_FRAME_ALLOW}" ` +
    'referrerpolicy="no-referrer" title="Artifact"></iframe></body></html>';
  return { csp, html };
}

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
 * In-page links in a downloaded page (`<a href="#s2">`: a table of contents, a footnote, "back to the top"). A srcdoc
 * document resolves them against its parent's URL, the file's, so a click is a navigation to the file that the outer
 * policy refuses, and nothing happens (measured in Chromium, Firefox and WebKit). This does in place what following the
 * link would have done: it scrolls to the element the fragment names (by id, else an `<a name>`; the fragment as
 * written, then decoded), or to the top for `#` and `#top`. It never navigates and changes no URL (so `:target` and
 * `hashchange` don't follow), and it reaches nothing outside the frame. It answers last: on the window, bubbling, and
 * moved to the end of the window's listeners as each click starts (a capturing listener re-adds it; a listener added
 * during the capture phase runs in that event's bubble phase), so it runs after every listener the page has, even one
 * on the window added after this script, and a page that answers the click itself (`preventDefault`) is left to it.
 * A page that stops the click before it bubbles to the window gets no scroll, as it asked. A link is found from
 * `event.target`: no link is ever inside a shadow root here, because the guard refuses `attachShadow` and the
 * transform drops declarative ones. It has no `<`, so the HTML parser hands it over exactly as written, and no `"`,
 * `&` or `>` either.
 */
export const DOWNLOAD_PAGE_LINKS_SCRIPT = [
  '(function () {',
  '  function named(name) {',
  '    return document.getElementById(name) || Array.prototype.find.call(document.getElementsByName(name), function (el) {',
  "      return el.localName === 'a';",
  '    });',
  '  }',
  "  window.addEventListener('click', function () {",
  "    window.removeEventListener('click', answer);",
  "    window.addEventListener('click', answer);",
  '  }, true);',
  '  function answer(event) {',
  '    if (event.defaultPrevented) return;',
  "    var link = event.target instanceof Element ? event.target.closest('a[href], area[href]') : null;",
  "    var href = link === null ? '' : link.getAttribute('href').trim();",
  "    if (href.charAt(0) !== '#') return;",
  '    event.preventDefault();',
  '    var fragment = href.slice(1);',
  '    var decoded = fragment;',
  '    try {',
  '      decoded = decodeURIComponent(fragment);',
  '    } catch (error) {}',
  "    var spot = fragment === '' ? null : named(fragment) || named(decoded);",
  '    if (spot) spot.scrollIntoView();',
  "    else if (fragment === '' || decoded.toLowerCase() === 'top') window.scrollTo(0, 0);",
  '  }',
  '})();',
].join('\n');

/**
 * Put before the page, ahead of the transform. The doctype makes the transform parse the page as a browser parses a
 * srcdoc document (always no-quirks: the page's own doctype then falls in <head> and is ignored), so the tree the
 * transform verifies is the tree the browser builds (TASK-1084's objection to a srcdoc wrapper). The guard still goes
 * first in <head>; these follow it: the policy (first, so it governs everything after it), prefetch off, and the
 * in-page links script, which runs before the page's own scripts and so listens before any of them.
 */
export const DOWNLOAD_PAGE_PREFIX =
  '<!DOCTYPE html>' +
  `<meta http-equiv="Content-Security-Policy" content="${DOWNLOAD_PAGE_CSP}">` +
  '<meta http-equiv="x-dns-prefetch-control" content="off">' +
  `<script>${DOWNLOAD_PAGE_LINKS_SCRIPT}</script>`;

/** Text made safe for a double-quoted attribute value, or for a `<title>`: the same four characters as visual-doc.ts's `escapeAttr`. */
export function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** escapeAttr's four replacements, as their (ASCII) bytes. */
const AMP_BYTES = Buffer.from('&amp;', 'latin1');
const QUOT_BYTES = Buffer.from('&quot;', 'latin1');
const LT_BYTES = Buffer.from('&lt;', 'latin1');
const GT_BYTES = Buffer.from('&gt;', 'latin1');

/**
 * escapeAttr on UTF-8 bytes: each of the four is one ASCII byte, never inside a multi-byte sequence. Two passes, no
 * decode. It runs on the thread that serves every request, so it writes the replacements' bytes itself: a call per
 * character (`Buffer.write`) made a 4 MiB page of `"` cost about 110 ms there, this about 40 (measured, TASK-1287).
 */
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
    const entity = b === 0x26 ? AMP_BYTES : b === 0x22 ? QUOT_BYTES : b === 0x3c ? LT_BYTES : b === 0x3e ? GT_BYTES : undefined;
    if (entity === undefined) out[j++] = b;
    else for (let k = 0; k < entity.length; k++) out[j++] = entity[k]!;
  }
  // Every byte of `out` was written (it was allocated without being cleared), or this is a bug: nothing goes out.
  if (j !== out.length) throw new Error('content origin: escaped length mismatch');
  return out;
}

/**
 * A downloaded page (TASK-1287): one file, no script of its own, the prepared page in a sandboxed srcdoc frame. The
 * file has no HTTP headers, so the charset comes first (inside the first 1024 bytes) and the policy is a meta tag.
 * `inner` is the page prepared in its download form (DOWNLOAD_PAGE_PREFIX in front), as UTF-8.
 */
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

/**
 * The most HTML the transform is handed. An artifact can be up to 100 MiB
 * (`MAX_ARTIFACT_BYTES` in @ax/tool-artifact-publish, checked where the file is
 * read; the 25 MiB `DEFAULT_MAX_FILE_BYTES` is the attachments UPLOAD cap and
 * does not apply to artifacts). The transform runs in a process of its own and has
 * limits of its own (see prepareArtifactHtml), but an ordinary 4 MiB page still
 * costs it up to 0.35 s of CPU (measured on the heaviest real pages), and a page that
 * is one 4 MiB token, a script or a data URI, a heap of 144 to 160 MB; 4 MiB of text
 * inside a `<table>`, the most of the pages that are plausible, needs 352 to 368 MB
 * of the 384 the worker is given. So bigger HTML is refused, never served
 * untransformed.
 */
export const MAX_HTML_TRANSFORM_BYTES = 4 * 1024 * 1024;

/** Prepared pages kept so a reload of the same bytes skips the transform: at most this many... */
const HTML_CACHE_MAX_ENTRIES = 16;
/** ...and at most this many bytes of prepared output in all: room for four of the largest page there can be (8 MiB of UTF-8, counted in bytes where the worker makes them). */
const HTML_CACHE_MAX_BYTES = 4 * MAX_PREPARED_BYTES;
/**
 * Refusals are kept apart from the pages, in a much bigger place: each is a 64-character key and a code, a few
 * hundred bytes in all, so 4,096 of them are about a megabyte. They have to be bigger than the pages' because
 * what they are for is the page nobody wants served: someone who publishes a hundred hostile pages and views
 * them in turn must not be able to push everyone else's pages out of the cache (one place for both, sixteen
 * entries, was that), nor get a page prepared twice for the price of seventeen views.
 */
const REFUSALS_MAX_ENTRIES = 4096;
/** How long a refusal that may only have met a bad minute is remembered (see REFUSALS). */
const BRIEFLY_MS = 60_000;

/**
 * What the viewer is told when a page is refused: one line, the same every time,
 * nothing of the page. 422, not 404: the requester's token is good, and the page
 * exists. There are three lines, by kind of refusal and no finer: this one for a
 * page that is not safe to show, `HTML_TOO_LARGE_BODY` for one that is too big or
 * too heavy, and `HTML_TRY_AGAIN_BODY` for a page that was not looked at.
 */
export const HTML_REFUSED_BODY = "AX can't show this page safely.";

/**
 * The second line, for a page too big or too heavy to preview: it does not say
 * which limit. A download of the same page is that page guarded (its copy goes
 * through the same transform, TASK-1287), so it meets the same caps and is
 * refused alike, or all but alike (the copy is a few bytes and nodes more), and
 * the line sends nobody anywhere: there is no other way to take the page away
 * as a page.
 * The line is the preview's: a refused download itself says nothing at click
 * time (follow-up F4 in the TASK-1287 plan).
 */
export const HTML_TOO_LARGE_BODY = 'This page is too large to preview or download here.';

/**
 * The third, for a page that was turned away without being looked at (the worker
 * was busy, or failed): not a verdict on the page, which may be perfectly good, so
 * it says nothing of it and asks for another go, which is what will work.
 */
export const HTML_TRY_AGAIN_BODY = "AX can't show this page right now. Try again in a moment.";

/** Why a page was not served as HTML. The origin's own cap, the transform's reasons, and the worker's. */
export type RefusalCode = 'html_too_large' | PrepareRefusal | PoolRefusal;

/**
 * For each reason: which line the viewer is told, and how long the refusal is
 * remembered with the page. A record, so a reason added to @ax/frame-guard does
 * not compile until it has an answer here.
 *
 * A reason about the page is remembered for good: the same bytes are refused the
 * same way, and the transform running on them again is all a hostile page asks
 * for. `too_slow` is measured on the worker's CPU time, so it is the page's. Two
 * are not, and are remembered for a minute. `worker_timeout` is a deadline on the
 * WALL clock, six seconds from the moment the page was handed over, so it includes
 * the worker's start-up and whatever CPU the machine took from the worker
 * meanwhile, and a good page can meet a starved minute (a worker that never said
 * it was ready in that time never had the page, and is `worker_failed`, not
 * remembered). `worker_oom` is the
 * worker's heap limit, which is a share of the container's memory (195 MB in a 1 GiB
 * container, the 384 asked for in a 2 GiB one), so a page that needs a few
 * hundred MB is refused or served by the deployment as much as by its bytes; and a
 * worker the kernel killed from outside is the machine's moment as much as the
 * page (where the container's own limit ends every process in it, the host goes
 * too, which is why the share is kept). `worker_crashed` is a worker
 * that ended with the page in hand, other than for memory or time: a page can
 * crash a parser, and the same bytes will again, but a worker can also be ended by
 * something else while it has one. A minute is long enough that a worker that
 * really is held, run out of memory or crashed is not given the page again by every
 * view, short enough that a page refused on a bad minute gets another go.
 * `busy` and `worker_failed` are about the moment, not the page, and are not
 * remembered.
 */
const REFUSALS: Record<RefusalCode, { line: 'unsafe' | 'too_large' | 'later'; remembered: 'always' | 'briefly' | 'never' }> = {
  html_too_large: { line: 'too_large', remembered: 'always' },
  too_many_nodes: { line: 'too_large', remembered: 'always' },
  too_much_work: { line: 'too_large', remembered: 'always' },
  too_slow: { line: 'too_large', remembered: 'always' },
  output_too_large: { line: 'too_large', remembered: 'always' },
  worker_timeout: { line: 'too_large', remembered: 'briefly' },
  worker_oom: { line: 'too_large', remembered: 'briefly' },
  worker_crashed: { line: 'unsafe', remembered: 'briefly' },
  nul: { line: 'unsafe', remembered: 'always' },
  cr_entity: { line: 'unsafe', remembered: 'always' },
  too_deep: { line: 'unsafe', remembered: 'always' },
  too_many_attrs: { line: 'unsafe', remembered: 'always' },
  plaintext: { line: 'unsafe', remembered: 'always' },
  quirks: { line: 'unsafe', remembered: 'always' },
  no_fixpoint: { line: 'unsafe', remembered: 'always' },
  parse_error: { line: 'unsafe', remembered: 'always' },
  busy: { line: 'later', remembered: 'never' },
  worker_failed: { line: 'later', remembered: 'never' },
};

const REFUSAL_BODIES = {
  unsafe: HTML_REFUSED_BODY,
  too_large: HTML_TOO_LARGE_BODY,
  later: HTML_TRY_AGAIN_BODY,
} as const;

/** Why a page was refused. The code is fixed; the message says nothing about the page. */
class HtmlRefusal extends Error {
  constructor(readonly code: RefusalCode) {
    super('html refused');
    this.name = 'HtmlRefusal';
  }
}

/** A page made safe to serve (UTF-8), or why it was not. */
export type PreparedHtml = { html: Buffer } | { refusal: RefusalCode };

/**
 * The text of an HTML page's bytes, as a browser reads it for `charset=utf-8`:
 * UTF-8, except that a UTF-16 byte order mark outranks the header, so a page
 * that starts with one is UTF-16 to a browser (Windows PowerShell's `Out-File`
 * writes them). Both decoders drop the mark. Nothing else is sniffed.
 */
function decodePage(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  return new TextDecoder().decode(bytes);
}

/** A page as the memory sees it: its bytes, and (optional) the content hash that names them for the cache. */
export interface PageBytes {
  bytes: Uint8Array;
  contentKey?: string;
}

/**
 * Which form of a page to prepare. `'view'`: the page as the content origin serves it to a frame. `'download'`: the
 * page behind DOWNLOAD_PAGE_PREFIX, the inner document of its download copy (`downloadCopy`). Each form is cached,
 * and its refusals remembered, under a key of its own.
 */
export type HtmlForm = 'view' | 'download';

/**
 * The prepared-page memory: what prepares pages, the pages it prepared, the refusals kept beside them, and the pages
 * being prepared now. A page is prepared once per form and content key, wherever it is asked for.
 */
export interface HtmlPages {
  prepare(page: PageBytes, form: HtmlForm): Promise<PreparedHtml>;
  /** Closes the preparer if this memory made it; a given one stays the caller's. */
  close(): Promise<void>;
}

export interface HtmlPagesOptions {
  /**
   * What prepares HTML pages. Default: a worker process of its own, closed with the memory, so a page that costs the
   * transform seconds, or all of its memory, costs them there and not on the thread that serves every request, and a
   * page that needs more memory than the worker is given ends the worker and nothing else. A test can pass its own
   * (which it then closes itself).
   */
  preparer?: HtmlPreparer;
  /** Where a worker fault is logged (`artifacts_content_origin_worker_failed`). Defaults to stderr. */
  logger?: Logger;
  /**
   * Bounds of the prepared-HTML cache, and of the refusals kept beside it. A knob
   * for tests: a byte bound is only visible with pages that add up to it (the real
   * one is 32 MiB), and the clock the minute `worker_timeout` is remembered for is
   * measured on is something a test has to be able to move.
   */
  cache?: { maxEntries?: number; maxBytes?: number; maxRefusals?: number; now?: () => number };
}

export function createHtmlPages(o: HtmlPagesOptions = {}): HtmlPages {
  // A fault of the worker that prepares pages (it crashed, it could not start), not of a page: an error, with
  // the codes of the failure and nothing else. What the viewer gets for it is the page's refusal. The one that is
  // not an error is the pool's own design at work: a page that needs more heap than the worker has ends it at the
  // limit (V8 aborts it), the pool says so, and the refusal that goes with it is a warning like every other. Any
  // page can do that, so an error line for it would let a page make an alert page someone. The pool says which
  // (`faultSeverity`); a fault that says nothing is an error.
  const logWorkerFault = (err: unknown): void => {
    const fields = { ...faultLogFields(err) };
    const level = faultSeverity(err);
    if (o.logger !== undefined) o.logger[level]('artifacts_content_origin_worker_failed', fields);
    else process.stderr.write(`[ax/attachments] content origin html worker ${level === 'warn' ? 'aborted' : 'failed'} ${JSON.stringify(fields)}\n`);
  };
  const ownsPreparer = o.preparer === undefined;
  const preparer = o.preparer ?? createHtmlPreparer({ onFault: logWorkerFault });

  // Keyed by content hash: the same bytes always prepare the same way, so no
  // version or artifact id is needed (and none can be stale). Pages and refusals
  // are kept apart. A refusal is remembered (so a hostile page can't be retried
  // to burn the worker's time, whatever its size or the reason: out of time, out
  // of memory, too deep) but in a place of its own, much bigger, because a
  // refusal costs nothing against the byte bound and must never push a page
  // someone is reading out of the sixteen. Map order is recency: a hit is
  // re-inserted last, the oldest goes first.
  const htmlCache = new Map<string, PreparedHtml>();
  let htmlCacheBytes = 0;
  const refusals = new Map<string, { code: RefusalCode; until: number }>();
  const maxEntries = o.cache?.maxEntries ?? HTML_CACHE_MAX_ENTRIES;
  const maxBytes = o.cache?.maxBytes ?? HTML_CACHE_MAX_BYTES;
  const maxRefusals = o.cache?.maxRefusals ?? REFUSALS_MAX_ENTRIES;
  // A monotonic clock: the minute a refusal is remembered for is not moved by the system clock being set.
  const now = o.cache?.now ?? ((): number => performance.now());
  const cost = (p: PreparedHtml): number => ('html' in p ? p.html.byteLength : 0);
  /** Pages being prepared now, by key: a view of the same bytes while one is going waits for it, and does not start another. */
  const preparing = new Map<string, Promise<PreparedHtml>>();

  /** Only after a miss, and only by the one view preparing that key (`preparing`), so the key is not in either place already. */
  function remember(key: string, out: PreparedHtml): void {
    if ('refusal' in out) {
      const how = REFUSALS[out.refusal].remembered;
      if (how === 'never') return;
      refusals.set(key, { code: out.refusal, until: how === 'always' ? Infinity : now() + BRIEFLY_MS });
      for (const oldest of refusals.keys()) {
        if (refusals.size <= maxRefusals) break;
        refusals.delete(oldest);
      }
      return;
    }
    if (cost(out) > maxBytes) return;
    htmlCache.set(key, out);
    htmlCacheBytes += cost(out);
    for (const [k, v] of htmlCache) {
      if (htmlCache.size <= maxEntries && htmlCacheBytes <= maxBytes) break;
      htmlCache.delete(k);
      htmlCacheBytes -= cost(v);
    }
  }

  /** What is remembered of a key: its page, or its refusal if it has not run out. */
  function recall(key: string): PreparedHtml | undefined {
    const page = htmlCache.get(key);
    if (page !== undefined) {
      htmlCache.delete(key);
      htmlCache.set(key, page);
      return page;
    }
    const known = refusals.get(key);
    if (known === undefined) return undefined;
    refusals.delete(key);
    if (known.until <= now()) return undefined;
    refusals.set(key, known);
    return { refusal: known.code };
  }

  async function prepareFresh(page: PageBytes, form: HtmlForm): Promise<PreparedHtml> {
    // The cap is on the page as it is stored, whichever the form: the prefix of a download is a few hundred bytes of ours.
    if (page.bytes.byteLength > MAX_HTML_TRANSFORM_BYTES) return { refusal: 'html_too_large' };
    const text = decodePage(page.bytes);
    const prepared = await preparer.prepare(form === 'download' ? DOWNLOAD_PAGE_PREFIX + text : text);
    if (!prepared.ok) return { refusal: prepared.reason };
    // The worker handed its buffer over: this is a view of it, not a copy.
    return { html: Buffer.from(prepared.bytes.buffer, prepared.bytes.byteOffset, prepared.bytes.byteLength) };
  }

  async function prepareHtml(page: PageBytes, form: HtmlForm): Promise<PreparedHtml> {
    // Each form under its own key: a download never answers for a view, nor a view for a download (a content key is a
    // bare sha256, so it never starts `download:`).
    const key = page.contentKey === undefined ? undefined : form === 'download' ? `download:${page.contentKey}` : page.contentKey;
    if (key === undefined) return prepareFresh(page, form);
    const hit = recall(key);
    if (hit !== undefined) return hit;
    let pending = preparing.get(key);
    if (pending === undefined) {
      pending = prepareFresh(page, form)
        .then((out) => {
          remember(key, out);
          return out;
        })
        .finally(() => preparing.delete(key));
      preparing.set(key, pending);
    }
    return pending;
  }

  return {
    prepare: (page, form) => prepareHtml(page, form),
    close: async () => {
      if (ownsPreparer) await preparer.close();
    },
  };
}

/**
 * A web page's download copy, or why there is none. `kind` says whose the refusal is: `'page'` for a reason
 * remembered at all, for good or for a minute (asking again while it is remembered gets the same answer, so waiting
 * on it is no use), `'moment'` only for one about the moment and never remembered (the host busy, a worker that can't
 * be started): asking again may work.
 */
export type DownloadCopy = { ok: true; bytes: Buffer } | { ok: false; refusal: RefusalCode; kind: 'page' | 'moment' };

/**
 * The one definition of a web page's download form (TASK-1287): `/d/`, `artifacts:read` and `attachments:download-copy`
 * (TASK-1300: the Files tab, chat file chips and `/api/files`) all come here. A page that can't be made into a copy is
 * refused, never handed out as it was: its size and its refusal are the author's to choose.
 */
export async function downloadCopy(pages: HtmlPages, page: PageBytes & { filename: string }): Promise<DownloadCopy> {
  const prepared = await pages.prepare(page, 'download');
  if ('refusal' in prepared) {
    return { ok: false, refusal: prepared.refusal, kind: REFUSALS[prepared.refusal].remembered === 'never' ? 'moment' : 'page' };
  }
  return { ok: true, bytes: downloadPage(prepared.html, page.filename) };
}

/** An origin, and nothing that could end the CSP directive or the header: no path, quote, `;`, `,` or space. */
const ORIGIN_RE = /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/;

const NOT_FOUND_BODY = 'not found';

// Slowloris bounds, as @ax/http-server.
const HEADERS_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 30_000;
const KEEP_ALIVE_TIMEOUT_MS = 5_000;

type Route = '/' | '/v/:token' | '/d/:token';

function routeOf(pathname: string): { route: Route; token: string } | null {
  if (pathname === '/') return { route: '/', token: '' };
  const m = /^\/([vd])\/([^/]+)$/.exec(pathname);
  if (m === null) return null;
  return { route: m[1] === 'v' ? '/v/:token' : '/d/:token', token: m[2] ?? '' };
}

/** Sent on every response, Node's own parse-error answers included. */
const BASE_HEADERS = {
  'x-content-type-options': 'nosniff',
  'cache-control': 'private, no-store',
  'referrer-policy': 'no-referrer',
} as const;

/**
 * What a connection gets when Node gives up on it (`clientError`): one fixed
 * answer with the base headers (Node's own answers skip them), then the socket
 * is closed. Usually there is no request yet to answer. The exception is a
 * request whose headers were answered but whose body then never finished in
 * REQUEST_TIMEOUT_MS (408) or broke the parser (400): the answer then lands
 * after the one already sent, on the sender's own connection only.
 *
 * - A request timeout (`ERR_HTTP_REQUEST_TIMEOUT`: a request not all in on time,
 *   its headers within HEADERS_TIMEOUT_MS or the whole of it within
 *   REQUEST_TIMEOUT_MS, a connection that never sent a byte included) is a 408,
 *   as Node's own answer is. A browser opens connections before it has
 *   anything to send. Measured (TASK-1085): Chromium 147 in a regular profile
 *   keeps a spare one to this origin that never carries a request, and Node's
 *   check (every 30 s) ends it. When that got a 400, Chromium sent the next page
 *   load down the same socket, read the 400 waiting there, and the viewer saw
 *   "bad request". After a 408 it sends the request again on a fresh connection
 *   (measured too).
 * - Anything else (a malformed request line, headers too large) is a 400.
 */
export function clientErrorResponse(code: string | undefined): string {
  const [status, body] =
    code === 'ERR_HTTP_REQUEST_TIMEOUT' ? ['408 Request Timeout', 'request timeout'] : ['400 Bad Request', 'bad request'];
  return [
    `HTTP/1.1 ${status}`,
    ...Object.entries(BASE_HEADERS).map(([k, v]) => `${k}: ${v}`),
    'content-type: text/plain; charset=utf-8',
    `content-length: ${Buffer.byteLength(body)}`,
    'connection: close',
    '',
    body,
  ].join('\r\n');
}

function send(res: ServerResponse, status: number, headers: Record<string, string>, body: Uint8Array | string): void {
  const buf = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  res.writeHead(status, {
    ...BASE_HEADERS,
    'content-length': String(buf.byteLength),
    ...headers,
  });
  res.end(buf);
}

function sendText(res: ServerResponse, status: number, body: string, extra: Record<string, string> = {}): void {
  send(res, status, { 'content-type': 'text/plain; charset=utf-8', ...extra }, body);
}

function notFound(res: ServerResponse): void {
  sendText(res, 404, NOT_FOUND_BODY);
}

export async function startContentOrigin(o: ContentOriginOptions): Promise<ContentOriginHandle> {
  if (o.frameAncestors.length === 0 || !o.frameAncestors.every((a) => ORIGIN_RE.test(a))) {
    throw new Error('content origin: frameAncestors must be one or more bare origins (scheme://host[:port])');
  }
  if (o.publicOrigin !== undefined && !ORIGIN_RE.test(o.publicOrigin.replace(/\/$/, ''))) {
    throw new Error('content origin: publicOrigin must be a bare origin (scheme://host[:port])');
  }
  if (o.htmlPages !== undefined && (o.htmlPreparer !== undefined || o.htmlCache !== undefined)) {
    const other = o.htmlPreparer !== undefined ? 'htmlPreparer' : 'htmlCache';
    throw new Error(`content origin: htmlPages and ${other} are exclusive (a page memory brings its own; give ${other} to createHtmlPages)`);
  }
  const csp = htmlCsp(o.frameAncestors);

  const logFailure = (route: Route | '*', status: number, err: unknown): void => {
    const fields = { route, status, ...faultLogFields(err) };
    if (o.logger !== undefined) o.logger.error('artifacts_content_origin_failed', fields);
    else process.stderr.write(`[ax/attachments] content origin ${route} ${status} ${JSON.stringify(fields)}\n`);
  };

  // A refusal of a page is the origin's answer, not a fault: a warning with the
  // reason code, never the error level an alert would page on. Route, the status
  // it was answered with (a view's 422, a download's 204) and a fixed code only:
  // nothing of the path, the token or the page.
  const logRefusal = (route: Route, status: 204 | 422, refusal: HtmlRefusal): void => {
    const fields = { route, status, ...faultLogFields(refusal) };
    if (o.logger !== undefined) o.logger.warn('artifacts_content_origin_refused', fields);
    else process.stderr.write(`[ax/attachments] content origin ${route} ${status} ${JSON.stringify(fields)}\n`);
  };

  // The prepared-page memory. One the caller shares (the plugin's) is the caller's to close; otherwise the origin
  // makes its own, of the preparer and bounds it was given, and closes it with itself.
  const ownsPages = o.htmlPages === undefined;
  const pages =
    o.htmlPages ??
    createHtmlPages({
      ...(o.htmlPreparer !== undefined ? { preparer: o.htmlPreparer } : {}),
      ...(o.logger !== undefined ? { logger: o.logger } : {}),
      ...(o.htmlCache !== undefined ? { cache: o.htmlCache } : {}),
    });

  /**
   * This origin's URL, as minted URLs name it: what the wrapper page's `frame-src` allows. Set once the
   * listener is bound (a default needs the port), before any request can arrive.
   */
  let selfOrigin = '';

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Read nothing else from the request but Sec-Fetch-Dest (the HTML branch): not its cookies, not its query.
    if (req.method !== 'GET') {
      sendText(res, 405, 'method not allowed', { allow: 'GET' });
      return;
    }
    const pathname = (req.url ?? '').split('?')[0] ?? '';
    const matched = routeOf(pathname);
    if (matched === null) return notFound(res);
    if (matched.route === '/') return sendText(res, 200, 'ok');

    const claims = verifyViewToken(o.key, matched.token, Math.floor(Date.now() / 1000));
    const purpose = matched.route === '/v/:token' ? 'view' : 'download';
    if (claims === null || claims.purpose !== purpose) return notFound(res);

    let served: ServedArtifact | null;
    try {
      served = await o.serve(claims);
    } catch (err) {
      logFailure(matched.route, 500, err);
      sendText(res, 500, 'something went wrong');
      return;
    }
    if (served === null) return notFound(res);

    if (purpose === 'download') {
      let body: Uint8Array = served.bytes;
      if (served.preview === 'html') {
        // A web page downloads as its guard-page copy (TASK-1287), the one definition `artifacts:read` uses too.
        const copy = await downloadCopy(pages, served);
        if (!copy.ok) {
          logRefusal(matched.route, 204, new HtmlRefusal(copy.refusal));
          // Never the page's bytes (its size and its refusal are the author's to choose), and never a 4xx: the app
          // saves with a cross-site link click, and for any non-2xx Chromium replaces the app's tab with an error page
          // (measured, TASK-1287). A 204 saves nothing and leaves the tab where it is in Chromium, Firefox and WebKit;
          // with a Content-Disposition WebKit reports a saved file, so it has none, and no Content-Length either: a
          // 204 has no body. So it says nothing at click time: no file, no line, and the preview may well have shown
          // the page (a copy can be refused where the preview was not). Telling the person is follow-up F4 in the
          // TASK-1287 plan; until then the reason is in the log alone.
          res.writeHead(204, BASE_HEADERS);
          res.end();
          return;
        }
        body = copy.bytes;
      }
      const filename = sanitizeContentDispositionFilename(served.filename);
      send(
        res,
        200,
        {
          'content-type': 'application/octet-stream',
          'content-disposition': `attachment; filename="${filename}"`,
          'content-security-policy': DOWNLOAD_CSP,
        },
        body,
      );
      return;
    }
    if (served.preview === 'html') {
      // A document can always navigate itself, and no header on its own response stops that, but a framed
      // document's navigation answers to its parent's `frame-src`. So a page is only ever shown in a frame, the
      // app's or this wrapper's, and anything the browser does not mark as a frame (a missing header included)
      // gets the wrapper. Here, after the lookup, a bad token or a page that is gone is the same 404 for a tab;
      // before the transform, a tab never costs the worker anything (its frame's request does).
      const dest = req.headers['sec-fetch-dest'];
      if (dest !== 'iframe') {
        // Which kind of request got the wrapper, so a blank preview can be told from a tab: a fixed word, never the
        // header's own value (a page chooses nothing of it, but a log line is no place for a header) or the token.
        o.logger?.debug('artifacts_content_origin_wrapper', {
          dest: dest === undefined ? 'absent' : dest === 'document' ? 'document' : 'other',
        });
        const wrapper = topLevelWrapper(selfOrigin, matched.token);
        send(
          res,
          200,
          {
            'content-type': 'text/html; charset=utf-8',
            'content-security-policy': wrapper.csp,
            'permissions-policy': HTML_PERMISSIONS_POLICY,
            'cross-origin-opener-policy': 'same-origin',
            vary: 'Sec-Fetch-Dest',
          },
          wrapper.html,
        );
        return;
      }
      const prepared = await pages.prepare(served, 'view');
      if ('refusal' in prepared) {
        logRefusal(matched.route, 422, new HtmlRefusal(prepared.refusal));
        // The download CSP (no script, sandboxed) though the body is plain text: belt and braces.
        sendText(res, 422, REFUSAL_BODIES[REFUSALS[prepared.refusal].line], {
          'content-security-policy': DOWNLOAD_CSP,
          vary: 'Sec-Fetch-Dest',
        });
        return;
      }
      // The viewer's look, when it asked for one, is one fixed `<style>` block (theme.ts). It goes onto the
      // guarded page, after the rewrite: the page cache keys on the page's own bytes, so a theme must not
      // change what is cached, and the rewrite sees the page exactly as the author wrote it.
      const body = claims.theme === undefined || claims.theme === null ? prepared.html : injectTheme(prepared.html, claims.theme);
      send(
        res,
        200,
        {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': csp,
          'permissions-policy': HTML_PERMISSIONS_POLICY,
          // Measured (TASK-1085): with it, Firefox 148 looks up neither a `<link rel=dns-prefetch>` (in the markup or
          // made by a script) nor an anchor's href. Chromium 147 ignores it for every hint, WebKit 26.4 for preconnect.
          'x-dns-prefetch-control': 'off',
          vary: 'Sec-Fetch-Dest',
        },
        body,
      );
      return;
    }
    if (served.preview === 'image') {
      send(res, 200, { 'content-type': served.mediaType, 'content-security-policy': IMAGE_CSP }, served.bytes);
      return;
    }
    // Anything else never renders inline.
    notFound(res);
  }

  const srv = createServer((req, res) => {
    req.on('error', () => {
      /* client went away */
    });
    handle(req, res).catch((err: unknown) => {
      logFailure('*', 500, err);
      try {
        if (!res.headersSent) sendText(res, 500, 'something went wrong');
        else res.destroy();
      } catch {
        /* socket already gone */
      }
    });
  });
  srv.on('clientError', (err: NodeJS.ErrnoException, socket) => {
    // Nothing is logged: the error can quote the bytes the client sent.
    if (err.code === 'ECONNRESET' || !socket.writable) {
      socket.destroy();
      return;
    }
    socket.end(clientErrorResponse(err.code), () => socket.destroy());
  });
  srv.headersTimeout = HEADERS_TIMEOUT_MS;
  srv.requestTimeout = REQUEST_TIMEOUT_MS;
  srv.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;

  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(o.port, o.host, () => {
      srv.off('error', reject);
      resolve();
    });
  });
  srv.on('error', (err) => logFailure('*', 500, err));

  const bound = (srv.address() as AddressInfo).port;
  selfOrigin = (o.publicOrigin ?? `http://127.0.0.1:${bound}`).replace(/\/$/, '');
  // Browsers send Sec-Fetch-Dest only to secure origins (https, and loopback by the spec's "potentially
  // trustworthy" rule). Plain http anywhere else gets no header, so every HTML view falls to the wrapper and its
  // frame's request carries no `iframe` either: HTML previews there are blank. It fails closed (TASK-1084), but
  // an operator should be told why.
  const selfUrl = new URL(selfOrigin);
  if (
    selfUrl.protocol === 'http:' &&
    !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(selfUrl.hostname) &&
    !selfUrl.hostname.endsWith('.localhost')
  ) {
    o.logger?.warn('artifacts_content_origin_insecure_public_origin', { origin: selfOrigin });
  }

  return {
    url: selfOrigin,
    close: async () => {
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
        srv.closeAllConnections();
      });
      if (ownsPages) await pages.close();
    },
  };
}

export interface ArtifactServeDeps {
  artifacts: ArtifactStore;
  bus: HookBus;
}

function sameBinding(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * The lookup behind a verified token. Re-reads the head on every request, so
 * a deleted artifact, a pruned version, or (for a link holder's token) a link
 * turned off, rotated, or moved to another version stops serving at once.
 * A chat visual never serves here (U1): no hook mints a token for one, and
 * this re-check holds even if one were signed.
 */
export function createArtifactServe(deps: ArtifactServeDeps): (c: ViewTokenClaims) => Promise<ServedArtifact | null> {
  const ctx = makeAgentContext({ sessionId: 'content-origin', agentId: PLUGIN_NAME, userId: 'system' });
  return async (c) => {
    const head = await deps.artifacts.getHead(c.artifactId);
    if (head === null || head.visual) return null;
    if (c.linkBinding !== null) {
      if (head.shareCode === null) return null;
      if (!sameBinding(linkBindingFor(head.shareCode), c.linkBinding)) return null;
      if (c.version !== head.currentVersion) return null;
    }
    const version =
      c.version === head.currentVersion ? head.current : await deps.artifacts.getVersion(head.artifactId, c.version);
    if (version === null) return null;
    const got = await deps.bus.call<{ sha256: string }, { bytes: Uint8Array } | { found: false }>('blob:get', ctx, {
      sha256: version.sha256,
    });
    if (!('bytes' in got)) return null;
    const described = describeMediaType(version.mediaType);
    return {
      bytes: got.bytes,
      mediaType: version.mediaType,
      preview: described.preview,
      filename: downloadFilename(head.title, described.extension),
      contentKey: version.sha256,
    };
  };
}
