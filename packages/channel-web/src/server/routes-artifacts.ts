import {
  answerRequireUserFailure,
  makeAgentContext,
  PluginError,
  sanitizeContentDispositionFilename,
  type AgentContext,
  type HookBus,
} from '@ax/core';
import type { RouteRequest, RouteResponse } from './routes-attachments.js';
import { errorCodes, sendTornRefusal, type StreamingDownloadResponse } from './user-file-download.js';
import {
  createNameDeduper,
  StoreZipWriter,
  ZIP_END_OVERHEAD,
  ZIP_ENTRY_NAME_MAX_BYTES,
  zipEntryOverhead,
} from './zip-store.js';

// ---------------------------------------------------------------------------
// @ax/channel-web — artifact routes for the agent's members (owners).
//
//   GET    /api/workspace/agents/:agentId/artifacts                 — the list
//   GET    /api/workspace/agents/:agentId/artifacts/download-all    — one zip
//   GET    /api/workspace/artifacts/:artifactId                     — detail + versions
//   GET    /api/workspace/artifacts/:artifactId/versions/:version/text — text preview
//   POST   /api/workspace/artifacts/:artifactId/versions/:version/token — view/download URL
//   PATCH  /api/workspace/artifacts/:artifactId                     — rename
//   POST   /api/workspace/artifacts/:artifactId/restore             — restore a version
//   POST   /api/workspace/artifacts/:artifactId/link                — share link on/off/rotate
//   DELETE /api/workspace/artifacts/:artifactId                     — delete
//
// Every route signs the caller in first. Access is NOT decided here: every
// `artifacts:*` hook runs the one access rule itself and answers `not-found`
// for a stranger exactly as for a missing id, and this file folds both (and
// any `forbidden`) into the one 404 body, so a non-member learns nothing.
//
// These are the OWNER shapes. A link holder (routes-shared-artifacts.ts) gets a
// separate, narrower shape — no artifact id, no version numbers. Bodies here
// are built field by field rather than passed through, so a field a hook adds
// by mistake (a source path, a share code) is dropped here too (I5).
//
// I2: only @ax/core and local modules; @ax/attachments is reached by the bus.
// ---------------------------------------------------------------------------

const PLUGIN_NAME = '@ax/channel-web';

/** A text preview shows at most this much of the file. */
export const ARTIFACT_TEXT_PREVIEW_MAX_BYTES = 1024 * 1024;
/** Download all refuses a bundle bigger than this… */
export const ARTIFACTS_ZIP_MAX_BYTES = 100 * 1024 * 1024;
/** …or with more files than this. */
export const ARTIFACTS_ZIP_MAX_ENTRIES = 500;
/** Bundles being built at once on this host (each holds up to ARTIFACTS_ZIP_MAX_BYTES). One per person on top. */
export const ARTIFACTS_ZIP_MAX_CONCURRENT = 2;
/**
 * What the list's size check counts an HTML page as: HTML_COPY_SIZE_FACTOR times its stored size plus
 * HTML_COPY_PAGE_BYTES. The zip holds the page's guard-page copy (TASK-1287), which is bigger than the stored page in
 * two ways: about 15.7 KB of shell on every copy (the frame guard's script, ~13.2 KB, plus the prefix and the outer
 * page, escaped) and the page itself escaped into the srcdoc. So small pages grow far past 2×. Measured (TASK-1287
 * review): 9 B → 15,674 B, 1.1 KB → 15×, 5.3 KB → 4.16×, 10.5 KB → 2.71×, 31 KB → 1.72×, 104 KB → 1.38×,
 * 1 MiB → 1.24×. Counting the stored size let an agent near the cap pass the probe and then hit the torn mid-bundle
 * 413 on every try. Conservative, not a bound: text that is all `"` grows ~6× (each one escaped), so the real-bytes
 * check in the loop still stands behind it.
 */
export const HTML_COPY_SIZE_FACTOR = 2;
/** The shell part of that count, per HTML page: twice the ~15.7 KB measured, so the frame guard has room to grow. */
export const HTML_COPY_PAGE_BYTES = 32 * 1024;
/**
 * An HTML page stored bigger than this is never copied: it is refused (`html_too_large`), so Download all leaves it
 * out and the list counts it 0. Mirrors MAX_HTML_TRANSFORM_BYTES in @ax/attachments artifacts/content-origin.ts, not
 * imported (I2: no cross-plugin imports); scripts/__tests__/artifact-frame-strings-drift.test.js keeps the two equal.
 */
export const HTML_COPY_MAX_PAGE_BYTES = 4 * 1024 * 1024;

/**
 * An HTML page too big to be copied, by the list's word: Download all leaves it out WITHOUT reading it. Counting it
 * 0 is only true if it is never read too: `artifacts:read` loads the whole blob before the copy step refuses it on
 * size, so reading it anyway would let a list of huge pages make one bundle read gigabytes for nothing (TASK-1287
 * review). A page re-published under the cap since the list was read is left out this time; the next try has it.
 */
function neverCopied(a: { preview: string; sizeBytes: number }): boolean {
  return a.preview === 'html' && a.sizeBytes > HTML_COPY_MAX_PAGE_BYTES;
}

/**
 * What an entry is counted as toward the bundle's size: an HTML page as its guard-page copy (or 0 if it is too big
 * to be copied: it is left out unread, `neverCopied`), anything else as stored.
 */
function bundleBytes(a: { preview: string; sizeBytes: number }): number {
  if (a.preview !== 'html') return a.sizeBytes;
  if (neverCopied(a)) return 0;
  return a.sizeBytes * HTML_COPY_SIZE_FACTOR + HTML_COPY_PAGE_BYTES;
}

/** The bundle's size as the list counts it (`bundleBytes` per entry). */
function bundleEstimate(summaries: ReadonlyArray<{ preview: string; sizeBytes: number }>): number {
  return summaries.reduce((n, a) => n + bundleBytes(a), 0);
}

const ONE_AT_A_TIME_MESSAGE = 'One download at a time, please — try again in a moment.';
const HOST_BUSY_MESSAGE = "We're bundling a few downloads already — try again in a moment.";
const TOO_LARGE_MESSAGE = "That's too much to bundle at once — download them one at a time.";
const BUNDLE_TRY_AGAIN_MESSAGE = "We couldn't bundle everything just now — try again in a moment.";

// --- duck-typed hook payloads (I2; see @ax/attachments artifacts/types.ts) --

interface ArtifactSummaryWire {
  artifactId: string;
  agentId: string;
  title: string;
  mediaType: string;
  kind: string;
  preview: string;
  extension: string;
  currentVersion: number;
  sizeBytes: number;
  linkOn: boolean;
  createdAt: string;
  updatedAt: string;
}
interface ArtifactVersionWire {
  version: number;
  mediaType: string;
  sizeBytes: number;
  createdAt: string;
}
interface ArtifactDetailWire extends ArtifactSummaryWire {
  versions: ArtifactVersionWire[];
}
interface ArtifactReadWire {
  bytes: Uint8Array;
  mediaType: string;
  preview: string;
  sizeBytes: number;
  filename: string;
  version: number;
}

interface AuthRequireUserOutput {
  user: { id: string; isAdmin: boolean };
}

// --- projections: what a body may carry, named field by field --------------

function summaryBody(a: ArtifactSummaryWire): ArtifactSummaryWire {
  return {
    artifactId: a.artifactId,
    agentId: a.agentId,
    title: a.title,
    mediaType: a.mediaType,
    kind: a.kind,
    preview: a.preview,
    extension: a.extension,
    currentVersion: a.currentVersion,
    sizeBytes: a.sizeBytes,
    linkOn: a.linkOn,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
}

function detailBody(a: ArtifactDetailWire): ArtifactDetailWire {
  return {
    ...summaryBody(a),
    versions: a.versions.map((v) => ({
      version: v.version,
      mediaType: v.mediaType,
      sizeBytes: v.sizeBytes,
      createdAt: v.createdAt,
    })),
  };
}

// --- helpers ----------------------------------------------------------------

export async function authOr401(
  bus: HookBus,
  initCtx: AgentContext,
  req: RouteRequest,
  res: RouteResponse,
): Promise<string | null> {
  try {
    const result = await bus.call<{ req: RouteRequest }, AuthRequireUserOutput>('auth:require-user', initCtx, {
      req,
    });
    return result.user.id;
  } catch (err) {
    answerRequireUserFailure(initCtx, res, err, 'artifacts_require_user_failed');
    return null;
  }
}

export function requestCtx(userId: string): AgentContext {
  return makeAgentContext({ sessionId: 'artifacts', agentId: PLUGIN_NAME, userId });
}

export function noStore(res: RouteResponse): RouteResponse {
  return res.header('cache-control', 'private, no-store');
}

/**
 * A hook's refusal, as a status. `not-found` and `forbidden` are the same 404
 * (a 403 would say the artifact exists); anything unplanned is a 500 whose log
 * line carries codes only — never the message, which can hold input (TASK-1024).
 */
export function answerHookFailure(
  initCtx: AgentContext,
  res: RouteResponse,
  hook: string,
  err: unknown,
  notFoundError: 'artifact-not-found' | 'link-not-found' = 'artifact-not-found',
): void {
  const code = err instanceof PluginError ? err.code : undefined;
  if (code === 'not-found' || code === 'forbidden') {
    res.status(404).json({ error: notFoundError });
    return;
  }
  if (code === 'invalid-payload') {
    res.status(400).json({ error: 'invalid' });
    return;
  }
  if (code === 'conflict') {
    res.status(409).json({ error: 'conflict' });
    return;
  }
  initCtx.logger.error('artifacts_route_failed', { hook, ...errorCodes(err) });
  res.status(500).json({ error: 'internal' });
}

/** A JSON object body, or null for anything else (missing, malformed, an array). */
export function jsonBody(req: RouteRequest): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(req.body.toString('utf8'));
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const VERSION_PARAM = /^[1-9][0-9]{0,8}$/;

/** A `:version` path segment as a positive integer, or null. */
function versionParam(raw: string | undefined): number | null {
  return raw !== undefined && VERSION_PARAM.test(raw) ? Number(raw) : null;
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
}

const LINK_ACTIONS: ReadonlySet<unknown> = new Set(['ensure', 'off', 'rotate']);
export const TOKEN_PURPOSES: ReadonlySet<unknown> = new Set(['view', 'download']);
/** The look a viewer may ask the content origin to add to an HTML page; absent means none. */
export function isOptionalTheme(v: unknown): v is 'light' | 'dark' | undefined {
  return v === undefined || v === 'light' || v === 'dark';
}
const TEXT_PREVIEWS: ReadonlySet<string> = new Set(['markdown', 'text']);

/** The first `max` bytes, cut back to a UTF-8 character boundary. */
function utf8Prefix(bytes: Uint8Array, max: number): Uint8Array {
  if (bytes.byteLength <= max) return bytes;
  let end = max;
  // A continuation byte (10xxxxxx) at the cut means a character straddles it.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end);
}

/**
 * The text preview of a read: markdown and plain text only, the first
 * ARTIFACT_TEXT_PREVIEW_MAX_BYTES of it. Shared by the owner and link-holder routes.
 */
export function answerTextPreview(res: RouteResponse, read: { bytes: Uint8Array; preview: string }): void {
  if (!TEXT_PREVIEWS.has(read.preview)) {
    res.status(404).json({ error: 'not-previewable' });
    return;
  }
  const shown = utf8Prefix(read.bytes, ARTIFACT_TEXT_PREVIEW_MAX_BYTES);
  res.status(200).json({
    text: new TextDecoder('utf-8', { fatal: false }).decode(shown),
    truncated: shown.byteLength < read.bytes.byteLength,
  });
}

/** The response Download all answers on: `@ax/http-server`'s, which can also stream a body. */
export type BundleResponse = RouteResponse & Pick<StreamingDownloadResponse, 'bodyStream'>;

/** A torn refusal whose cut was not our own. */
const BUNDLE_REFUSAL_NOT_TORN = 'artifacts_bundle_refusal_not_torn';

/**
 * The response a real Download all answers on once it has started reading
 * files (TASK-1287 review). The probe can't see what those reads find (a page
 * busy for the moment, real bytes past the cap, a fault), so a refusal
 * from here lands in the browser's own download, where Safari would save its
 * JSON as a file. `json` therefore goes out torn (`sendTornRefusal`, as the
 * Files tab's real downloads do): its status, then a body cut short. A cut
 * that was not our own is logged by codes: info for a client that left or
 * stalled, warn for anything else. Everything else passes through.
 * `settled()` resolves once a torn refusal has been sent.
 */
function tornRefusals(
  raw: BundleResponse,
  logger: Pick<AgentContext['logger'], 'info' | 'warn'>,
): { res: RouteResponse; settled(): Promise<void> } {
  let status = 200;
  let torn: Promise<void> = Promise.resolve();
  const streaming: StreamingDownloadResponse = {
    status: (n) => {
      raw.status(n);
      return streaming;
    },
    header: (name, value) => {
      raw.header(name, value);
      return streaming;
    },
    json: (v) => raw.json(v),
    bodyStream: (source, opts) => raw.bodyStream(source, opts),
  };
  const res: RouteResponse = {
    status(n) {
      status = n;
      raw.status(n);
      return res;
    },
    header(name, value) {
      raw.header(name, value);
      return res;
    },
    json(body) {
      const error: unknown = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;
      const fields = { status, reason: typeof error === 'string' ? error : 'unknown' };
      torn = sendTornRefusal(streaming, status, body).then((odd) => {
        if (odd === null) return;
        if (odd.code === 'client-gone' || odd.code === 'client-stalled') logger.info(BUNDLE_REFUSAL_NOT_TORN, { ...fields, ...odd });
        else logger.warn(BUNDLE_REFUSAL_NOT_TORN, { ...fields, ...odd });
      });
    },
    text: (s) => raw.text(s),
    body: (buf, contentType) => raw.body(buf, contentType),
    end: () => raw.end(),
  };
  return { res, settled: () => torn };
}

// --- handlers ---------------------------------------------------------------

export interface ArtifactsRouteDeps {
  bus: HookBus;
  initCtx: AgentContext;
}

export function createArtifactsRouteHandlers(deps: ArtifactsRouteDeps) {
  const { bus, initCtx } = deps;
  /** Users with a Download all being built right now. Its size is the host-wide count. */
  const bundlesInFlight = new Set<string>();

  /** Call an `artifacts:*` hook; on a refusal, answer it and return undefined. */
  async function callOr<I, O>(res: RouteResponse, hook: string, ctx: AgentContext, input: I): Promise<O | undefined> {
    try {
      return await bus.call<I, O>(hook, ctx, input);
    } catch (err) {
      answerHookFailure(initCtx, res, hook, err);
      return undefined;
    }
  }

  /**
   * The list is the access check (members only) and the size check: both
   * happen before a single byte is read. Answers 413 itself (and returns
   * undefined) for a bundle over the caps. An HTML page counts as its bigger
   * copy, or 0 if it is too big to copy (`bundleBytes`) — and then the loop
   * never reads it (`neverCopied`), so the count bounds what is read too —
   * unless an entry is re-published as a bigger page after the list was read
   * (follow-up: refuse such a page in the read hook before loading it).
   */
  async function listWithinCaps(
    res: RouteResponse,
    ctx: AgentContext,
    agentId: string,
  ): Promise<ArtifactSummaryWire[] | undefined> {
    const listed = await callOr<{ agentId: string }, { artifacts: ArtifactSummaryWire[] }>(
      res,
      'artifacts:list',
      ctx,
      { agentId },
    );
    if (listed === undefined) return undefined;
    const summaries = listed.artifacts;
    const expected = bundleEstimate(summaries);
    if (summaries.length > ARTIFACTS_ZIP_MAX_ENTRIES || expected > ARTIFACTS_ZIP_MAX_BYTES) {
      res.status(413).json({ error: 'too-large', message: TOO_LARGE_MESSAGE });
      return undefined;
    }
    return summaries;
  }

  /** Download all, once the caller holds a bundle slot. */
  async function bundle(req: RouteRequest, res: BundleResponse, userId: string): Promise<void> {
    const ctx = requestCtx(userId);
    const agentId = req.params['agentId'] ?? '';

    const summaries = await listWithinCaps(res, ctx, agentId);
    if (summaries === undefined) return;

    // The agent's name, for the zip's file name. The person wrote it, so it
    // goes through the header sanitizer like any other download name.
    const resolved = await callOr<{ agentId: string; userId: string }, { agent: { displayName?: unknown } }>(
      res,
      'agents:resolve',
      ctx,
      { agentId, userId },
    );
    if (resolved === undefined) return;
    const agentName = typeof resolved.agent.displayName === 'string' ? resolved.agent.displayName : 'Agent';

    // One buffer for the whole archive, sized from what the list counted
    // (`bundleEstimate`: an HTML page as its bigger download copy), which the
    // 413 above already held to the cap; the `min` only restates that. Each
    // version's bytes are copied in as they arrive and then let go, so no file
    // is held twice. A copy can still grow past its count (quote-heavy text),
    // so the buffer may double past it. While one doubling copies, the old
    // buffer, the new one and the entry being added (`read.bytes`) are all
    // alive: up to about three times the archive in the worst case (as exact
    // growth was before), each buffer capped by what the 413 below allows.
    const perEntry = summaries.length * zipEntryOverhead(ZIP_ENTRY_NAME_MAX_BYTES) + ZIP_END_OVERHEAD;
    const counted = Math.min(bundleEstimate(summaries), ARTIFACTS_ZIP_MAX_BYTES);
    const writer = new StoreZipWriter(counted + perEntry, ARTIFACTS_ZIP_MAX_BYTES + perEntry);
    const nextName = createNameDeduper();
    let total = 0;
    // An HTML file goes in as its guard-page copy (TASK-1287). A page that
    // can't be made into one is left out, as one deleted since the list was
    // read is; it can't be downloaded alone either. Nothing tells the person
    // what was left out (follow-up F4 in the TASK-1287 plan): only the log
    // does, as a code. A page turned away for the moment (the host's page
    // copies are busy) fails the bundle at once, so a bundle that does get
    // through is complete. It is not waited for: a wait would hold one of the
    // host's two bundle slots. Residual, stated (TASK-1287 decisions): the
    // busy limit is host-wide (5 s of copying per 10 s; a heavy page costs up
    // to 0.35 s) and the prepared-page cache a retry would lean on is only 16
    // pages for the whole host, so for an agent with ~30 or more heavy pages
    // no preview has copied lately, asking again may fail every time, and each
    // try pushes other people's previews out of that cache. Follow-up: a
    // paced, low-priority lane for bundle copies, and/or a bundle-scoped cache.
    // The codes are matched as strings: @ax/attachments is reached by the bus only.
    // A refusal the loop answers (a page busy for the moment, the real bytes
    // past the cap, a read hook's failure) is one the probe could not have
    // given, so it goes out torn (`tornRefusals`) and is sent before the slot
    // is let go. Not every failure from here on: a throw that is not a hook's
    // (`writer.add`, `nextName`, `writer.finish`) leaves this handler and goes
    // out from @ax/http-server as a whole `500 {"error":"internal"}`.
    // The refusals above stay JSON, and not because the probe covers them:
    // it never runs `agents:resolve`, and the panel's link stays a real link
    // (AgentArtifacts.tsx), so a middle-click or "Save link as" skips the
    // probe altogether. On those paths Safari can save the JSON of a 401, a
    // 429, the list's 413 or a list/resolve failure as a file, as it could on
    // main before TASK-1287. Follow-up: tear every non-probe refusal, as
    // `realDownloadResponse` in routes-workspace.ts does.
    const refusing = tornRefusals(res, initCtx.logger);
    try {
      for (const summary of summaries) {
        // Too big to copy: left out unread (it counted 0).
        if (neverCopied(summary)) {
          // No hook ran, so none is named; the code says why (the read hook would have logged it, had it run).
          initCtx.logger.warn('artifacts_bundle_left_out', { code: 'html_too_large' });
          continue;
        }
        let read: ArtifactReadWire;
        try {
          read = await bus.call<{ artifactId: string; purpose: 'download' }, ArtifactReadWire>(
            'artifacts:read',
            ctx,
            { artifactId: summary.artifactId, purpose: 'download' },
          );
        } catch (err) {
          const code = err instanceof PluginError ? err.code : undefined;
          // Deleted since the list was read: leave it out rather than fail the bundle.
          if (code === 'not-found') continue;
          // Codes only in the logs: no id, no title (both are the agent's or the person's words).
          if (code === 'refused') {
            initCtx.logger.warn('artifacts_bundle_left_out', { hook: 'artifacts:read', code });
            continue;
          }
          if (code === 'unavailable') {
            initCtx.logger.warn('artifacts_bundle_unavailable', { hook: 'artifacts:read', code });
            refusing.res.status(503).json({ error: 'busy', message: BUNDLE_TRY_AGAIN_MESSAGE });
            return;
          }
          answerHookFailure(initCtx, refusing.res, 'artifacts:read', err);
          return;
        }
        total += read.bytes.byteLength;
        // The cap holds on the real bytes too, and they can pass it with no
        // race: an HTML copy can grow past what the list counts it as (~6× for
        // quote-heavy text), and an entry can be re-published bigger since
        // the list. The probe can't see either, so the log says it, by codes.
        if (total > ARTIFACTS_ZIP_MAX_BYTES) {
          initCtx.logger.warn('artifacts_bundle_too_large', { hook: 'artifacts:read', code: 'too-large' });
          refusing.res.status(413).json({ error: 'too-large', message: TOO_LARGE_MESSAGE });
          return;
        }
        writer.add({ name: nextName(read.filename), bytes: read.bytes, modified: new Date(summary.updatedAt) });
      }
    } finally {
      await refusing.settled();
    }
    const zip = writer.finish();

    const filename = sanitizeContentDispositionFilename(`${agentName} artifacts.zip`);
    res
      .status(200)
      .header('content-type', 'application/zip')
      .header('content-length', String(zip.length))
      .header('content-disposition', `attachment; filename="${filename}"`)
      .header('x-content-type-options', 'nosniff')
      .body(zip, 'application/zip');
  }

  return {
    async list(req: RouteRequest, res: RouteResponse): Promise<void> {
      noStore(res);
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const out = await callOr<{ agentId: string }, { artifacts: ArtifactSummaryWire[] }>(
        res,
        'artifacts:list',
        requestCtx(userId),
        { agentId: req.params['agentId'] ?? '' },
      );
      if (out === undefined) return;
      res.status(200).json({ artifacts: out.artifacts.map(summaryBody) });
    },

    async downloadAll(req: RouteRequest, res: BundleResponse): Promise<void> {
      noStore(res);
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      // A bundle holds up to ARTIFACTS_ZIP_MAX_BYTES in memory until it is
      // sent, so they are rationed: one at a time per person, and only a few
      // at once on the host. Released on every path, including a throw.
      if (bundlesInFlight.has(userId)) {
        res.status(429).json({ error: 'busy', message: ONE_AT_A_TIME_MESSAGE });
        return;
      }
      if (bundlesInFlight.size >= ARTIFACTS_ZIP_MAX_CONCURRENT) {
        res.status(429).json({ error: 'busy', message: HOST_BUSY_MESSAGE });
        return;
      }
      // `?probe=1` (the TASK-1022 pattern): every refusal the real download
      // makes before its first byte, then a 204. No zip, and no slot taken.
      if (req.query['probe'] === '1') {
        const ok = await listWithinCaps(res, requestCtx(userId), req.params['agentId'] ?? '');
        if (ok !== undefined) res.status(204).end();
        return;
      }
      bundlesInFlight.add(userId);
      try {
        await bundle(req, res, userId);
      } finally {
        bundlesInFlight.delete(userId);
      }
    },

    async get(req: RouteRequest, res: RouteResponse): Promise<void> {
      noStore(res);
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const out = await callOr<{ artifactId: string }, { artifact: ArtifactDetailWire }>(
        res,
        'artifacts:get',
        requestCtx(userId),
        { artifactId: req.params['artifactId'] ?? '' },
      );
      if (out === undefined) return;
      res.status(200).json({ artifact: detailBody(out.artifact) });
    },

    async text(req: RouteRequest, res: RouteResponse): Promise<void> {
      noStore(res);
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const version = versionParam(req.params['version']);
      if (version === null) {
        res.status(400).json({ error: 'invalid' });
        return;
      }
      const read = await callOr<{ artifactId: string; version: number }, ArtifactReadWire>(
        res,
        'artifacts:read',
        requestCtx(userId),
        { artifactId: req.params['artifactId'] ?? '', version },
      );
      if (read === undefined) return;
      answerTextPreview(res, read);
    },

    async token(req: RouteRequest, res: RouteResponse): Promise<void> {
      noStore(res);
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const version = versionParam(req.params['version']);
      const body = jsonBody(req);
      const purpose = body?.['purpose'];
      const theme = body?.['theme'];
      if (version === null || !TOKEN_PURPOSES.has(purpose) || !isOptionalTheme(theme)) {
        res.status(400).json({ error: 'invalid' });
        return;
      }
      const out = await callOr<
        { artifactId: string; version: number; purpose: 'view' | 'download'; theme?: 'light' | 'dark' },
        { url: string; expiresAt: string }
      >(res, 'artifacts:mint-view-token', requestCtx(userId), {
        artifactId: req.params['artifactId'] ?? '',
        version,
        purpose: purpose as 'view' | 'download',
        ...(theme === undefined ? {} : { theme }),
      });
      if (out === undefined) return;
      res.status(200).json({ url: out.url, expiresAt: out.expiresAt });
    },

    async rename(req: RouteRequest, res: RouteResponse): Promise<void> {
      noStore(res);
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const title = jsonBody(req)?.['title'];
      if (typeof title !== 'string') {
        res.status(400).json({ error: 'invalid' });
        return;
      }
      const out = await callOr<{ artifactId: string; title: string }, { artifact: ArtifactSummaryWire }>(
        res,
        'artifacts:rename',
        requestCtx(userId),
        { artifactId: req.params['artifactId'] ?? '', title },
      );
      if (out === undefined) return;
      res.status(200).json({ artifact: summaryBody(out.artifact) });
    },

    async restore(req: RouteRequest, res: RouteResponse): Promise<void> {
      noStore(res);
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const version = jsonBody(req)?.['version'];
      if (!isPositiveInt(version)) {
        res.status(400).json({ error: 'invalid' });
        return;
      }
      const out = await callOr<{ artifactId: string; version: number }, { artifact: ArtifactSummaryWire }>(
        res,
        'artifacts:restore',
        requestCtx(userId),
        { artifactId: req.params['artifactId'] ?? '', version },
      );
      if (out === undefined) return;
      res.status(200).json({ artifact: summaryBody(out.artifact) });
    },

    async link(req: RouteRequest, res: RouteResponse): Promise<void> {
      noStore(res);
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const action = jsonBody(req)?.['action'];
      if (!LINK_ACTIONS.has(action)) {
        res.status(400).json({ error: 'invalid' });
        return;
      }
      const out = await callOr<{ artifactId: string; action: string }, { shareCode: string | null }>(
        res,
        'artifacts:set-link',
        requestCtx(userId),
        { artifactId: req.params['artifactId'] ?? '', action: action as string },
      );
      if (out === undefined) return;
      // The one owner answer that carries a code: the owner copies the link from it.
      res.status(200).json({ shareCode: out.shareCode });
    },

    async remove(req: RouteRequest, res: RouteResponse): Promise<void> {
      noStore(res);
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const out = await callOr<{ artifactId: string }, { deleted: true }>(
        res,
        'artifacts:delete',
        requestCtx(userId),
        { artifactId: req.params['artifactId'] ?? '' },
      );
      if (out === undefined) return;
      res.status(204).end();
    },
  };
}

type RouteHandler = (req: RouteRequest, res: RouteResponse) => Promise<void>;

/** The routes, in registration order. */
export function artifactRoutes(
  handlers: ReturnType<typeof createArtifactsRouteHandlers>,
): Array<{ method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; path: string; handler: RouteHandler }> {
  return [
    { method: 'GET', path: '/api/workspace/agents/:agentId/artifacts', handler: handlers.list },
    // `@ax/http-server`'s response can also stream a body, which a torn refusal needs.
    {
      method: 'GET',
      path: '/api/workspace/agents/:agentId/artifacts/download-all',
      handler: handlers.downloadAll as unknown as RouteHandler,
    },
    { method: 'GET', path: '/api/workspace/artifacts/:artifactId', handler: handlers.get },
    { method: 'GET', path: '/api/workspace/artifacts/:artifactId/versions/:version/text', handler: handlers.text },
    { method: 'POST', path: '/api/workspace/artifacts/:artifactId/versions/:version/token', handler: handlers.token },
    { method: 'PATCH', path: '/api/workspace/artifacts/:artifactId', handler: handlers.rename },
    { method: 'POST', path: '/api/workspace/artifacts/:artifactId/restore', handler: handlers.restore },
    { method: 'POST', path: '/api/workspace/artifacts/:artifactId/link', handler: handlers.link },
    { method: 'DELETE', path: '/api/workspace/artifacts/:artifactId', handler: handlers.remove },
  ];
}

/** Register the artifact routes against @ax/http-server. */
export async function registerArtifactsRoutes(bus: HookBus, initCtx: AgentContext): Promise<Array<() => void>> {
  const unregisters: Array<() => void> = [];
  for (const route of artifactRoutes(createArtifactsRouteHandlers({ bus, initCtx }))) {
    const result = await bus.call<unknown, { unregister: () => void }>('http:register-route', initCtx, route);
    unregisters.push(result.unregister);
  }
  return unregisters;
}
