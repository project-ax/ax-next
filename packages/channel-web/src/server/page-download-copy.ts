/**
 * Which downloads are web pages, and the copy of a page a person takes away (TASK-1300).
 *
 * WHY. Every download route here already keeps a page from running on OUR origin: `application/octet-stream`,
 * `nosniff`, `Content-Disposition: attachment`. That does nothing once the file is on disk, because a saved file
 * opens by its NAME. An agent's `report.html`, opened from the Downloads folder, runs as the agent wrote it, and
 * nothing stands between it and the network. So a page goes out as the same guard-page copy an artifact download is
 * (TASK-1287): it looks and works the same when opened, and it reaches nothing.
 *
 * WHICH DOWNLOADS. Decided by the name the file is SAVED under, and that is the name the header carries: every way the
 * app saves a download takes its name from the route's `Content-Disposition` (a link with an empty `download`
 * attribute, a tab opened on the route, or a fetch that reads the name back out of the header). Not by media type (an
 * upload named `.html` can be `text/plain`, and an agent's file has no type at all), and not by content (that would
 * wrap a `.txt` that holds markup, and break it). The header's name, not the raw one: the header cuts a name to 255
 * characters, so a 257-character `…a.htmlx` is saved as `…a.htm`.
 *
 * THE COPY is made by @ax/attachments through `attachments:download-copy`, on its one page memory (I4). This module
 * only asks: it imports no other plugin, and the hook's types are mirrored below (I2). Whatever goes wrong, the
 * answer is a refusal, never the stored bytes. There is no fallback.
 *
 * LOGS carry codes only. Never a name, a path or a byte.
 */
import {
  faultLogFields,
  PluginError,
  sanitizeContentDispositionFilename,
  type AgentContext,
  type HookBus,
} from '@ax/core';
import { ATTACHMENT_FILENAME_MAX } from '@ax/ipc-protocol';

/**
 * An HTML page stored bigger than this is never copied: it is refused (`html_too_large`), so Download all leaves it
 * out and the list counts it 0. Mirrors MAX_HTML_TRANSFORM_BYTES in @ax/attachments artifacts/content-origin.ts, not
 * imported (I2: no cross-plugin imports); scripts/__tests__/artifact-frame-strings-drift.test.js keeps the two equal.
 * The Files tab, file chips and `/api/files` refuse such a page with a 413 (TASK-1300).
 */
export const HTML_COPY_MAX_PAGE_BYTES = 4 * 1024 * 1024;

/**
 * Saved names a computer opens as a web page. TASK-1298 decides svg, svgz, xml, xsl, xhtml, xht, xhtm, mht, mhtml.
 *
 * INFERRED from the browsers' own tables: Chromium opens html, htm, shtml and shtm as HTML, Firefox html, htm, shtml
 * and ehtml. A name wrapped that did not need it costs little. A page we miss is the bug.
 */
export const PAGE_EXTENSIONS: ReadonlySet<string> = new Set(['html', 'htm', 'shtml', 'shtm', 'ehtml']);

/** The dots and spaces Windows (and a browser saving a file) drops from the end of a name. */
const TRAILING_DOTS_AND_SPACES = /[.\s]+$/;
/** What follows a name's last dot, if it is not empty and holds no dot, slash or space. */
const EXTENSION = /\.([^./\s]+)$/;

/**
 * Whether a download saved under `downloadName` opens as a web page.
 *
 * The name is read as it will be saved: as the header carries it (`sanitizeContentDispositionFilename`, which cuts it
 * to 255 characters FIRST), then without the trailing dots and spaces Windows drops, in any case. So `report.html.`,
 * `REPORT.HTML` and a 257-character `…a.htmlx` all open as pages. The same reading as `downloadFilename` in
 * @ax/attachments (artifacts/media.ts).
 */
export function savesAsPage(downloadName: string): boolean {
  const saved = sanitizeContentDispositionFilename(downloadName).replace(TRAILING_DOTS_AND_SPACES, '');
  const extension = EXTENSION.exec(saved)?.[1];
  return extension !== undefined && PAGE_EXTENSIONS.has(extension.toLowerCase());
}

/** The header carries at most 255 characters of a name (@ax/core util/content-disposition.ts); `.txt` takes four. */
const SOURCE_STEM_MAX = 255 - '.txt'.length;

/**
 * The name a page's stored bytes are saved under when they go out as text: the header's name plus `.txt`. The name is
 * cut first, so the header's own cut can never take the `.txt` away, and the file opens as text, not as a page.
 */
export function sourceDownloadName(downloadName: string): string {
  return `${sanitizeContentDispositionFilename(downloadName).slice(0, SOURCE_STEM_MAX)}.txt`;
}

/** Why a page is not handed out, as the status and `{ error }` a route answers. */
export type PageCopyRefusal =
  | { status: 413; error: 'file-too-large' }
  | { status: 422; error: 'page-refused' }
  | { status: 503; error: 'page-copy-unavailable' };

/** A page's guard-page copy, or why there is none. A refusal never holds a byte of the page. */
export type PageCopy = { ok: true; bytes: Buffer } | ({ ok: false } & PageCopyRefusal);

/**
 * A page too big to be copied, or undefined. Its size alone decides, so a caller can ask before it reads the page (the
 * Files tab asks with the stored size). The one place `page_download_refused` is logged. Written so that a size that
 * is not a number is refused too.
 */
export function pageSizeRefusal(ctx: AgentContext, size: number): PageCopyRefusal | undefined {
  if (size <= HTML_COPY_MAX_PAGE_BYTES) return undefined;
  ctx.logger.warn('page_download_refused', { code: 'html_too_large' });
  return { status: 413, error: 'file-too-large' };
}

// --- duck-typed hook payloads (I2; see @ax/attachments types.ts) -----------

interface DownloadCopyInput {
  bytes: Uint8Array;
  filename: string;
}

interface DownloadCopyOutput {
  bytes: Uint8Array;
}

/** The hook's answer, checked here: the hook is reached by name, so its shape is not ours to assume. */
function isCopy(answer: unknown): answer is DownloadCopyOutput {
  return typeof answer === 'object' && answer !== null && (answer as { bytes?: unknown }).bytes instanceof Uint8Array;
}

/**
 * The copy of a web page a person may take away, from `attachments:download-copy`, asked on the caller's ctx.
 *
 * Never throws, and no refusal holds a byte of the page:
 *
 *   - over HTML_COPY_MAX_PAGE_BYTES          → 413 file-too-large; the hook is not asked
 *   - the hook refuses the page              → 422 page-refused
 *   - the hook cannot copy it now            → 503 page-copy-unavailable (the hook logged it)
 *   - any other failure: a timeout, no hook,
 *     a throw, an answer without bytes, or
 *     bytes identical to the page's own      → 503 page-copy-unavailable, logged `page_download_copy_failed` by code
 *                                              (a real guard copy is never the page itself: that is the stored page
 *                                              handed back, so it is a malformed answer, `invalid-return`)
 *
 * `bytes` on success is a Buffer view of the hook's answer, not a second copy of it.
 */
export async function makePageCopy(
  bus: HookBus,
  ctx: AgentContext,
  page: { bytes: Uint8Array; filename: string },
): Promise<PageCopy> {
  try {
    const tooBig = pageSizeRefusal(ctx, page.bytes.byteLength);
    if (tooBig !== undefined) return { ok: false, ...tooBig };
    // The hook name stays a literal: manifest-declarations.test.ts reads it off this call.
    const answer = await bus.call<DownloadCopyInput, unknown>('attachments:download-copy', ctx, {
      bytes: page.bytes,
      // The longest name the hook takes. It names the copy's tab, so a cut name is still a name.
      filename: page.filename.slice(0, ATTACHMENT_FILENAME_MAX),
    });
    // A real guard copy is never byte-identical to its page. An answer that is, is the stored page handed back, so it
    // is treated as a malformed answer: the edge's own check, whatever the hook's does.
    if (!isCopy(answer)) return copyFailed(ctx, 'invalid-return');
    const copy = Buffer.from(answer.bytes.buffer, answer.bytes.byteOffset, answer.bytes.byteLength);
    if (copy.equals(page.bytes)) return copyFailed(ctx, 'invalid-return');
    return { ok: true, bytes: copy };
  } catch (err) {
    // The codes are matched as strings: @ax/attachments is reached by the bus only.
    const code = err instanceof PluginError ? err.code : undefined;
    if (code === 'refused') return { ok: false, status: 422, error: 'page-refused' };
    if (code === 'unavailable') return { ok: false, status: 503, error: 'page-copy-unavailable' };
    // A code only if it is shaped like one: a code is just a string, and this one could have been anything.
    return copyFailed(ctx, faultLogFields(err).code ?? 'unknown');
  }
}

function copyFailed(ctx: AgentContext, code: string): PageCopy {
  ctx.logger.warn('page_download_copy_failed', { code });
  return { ok: false, status: 503, error: 'page-copy-unavailable' };
}
