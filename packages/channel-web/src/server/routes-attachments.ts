import {
  answerRequireUserFailure,
  makeAgentContext,
  PluginError,
  sanitizeContentDispositionFilename,
  type AgentContext,
  type HookBus,
} from '@ax/core';
import { AttachmentIdSchema } from '@ax/ipc-protocol';
import { parseSingleFileMultipart } from './multipart.js';
import { makePageCopy, savesAsPage, sourceDownloadName } from './page-download-copy.js';

// ---------------------------------------------------------------------------
// @ax/channel-web — attachments REST surface (Phase 3, 2026-05-18).
//
// Routes:
//   - POST /api/attachments   — multipart upload, 25 MiB cap, MIME allowlist.
//                               Calls attachments:store-temp.
//   - GET  /api/files?conversationId=<c>&id=<attachmentId>[&as=source]
//                             — ACL'd byte download of an upload or a
//                               published file. Calls attachments:download,
//                               and attachments:download-copy for a web page
//                               (TASK-1300).
//
// Both endpoints require auth. POST is CSRF-gated by the http-server's
// subscriber (Origin + X-Requested-With check). GET is read-only and
// cookie-authed only — no CSRF gate needed (browsers gate state-changing
// methods; a GET that mutates would be a security bug, but GET /api/files
// never mutates).
//
// Boundary review (I1-I5):
//   - I1: payload field names — conversationId, attachmentId, sizeBytes,
//     mediaType, displayName, expiresAt — are attachment vocabulary. A file
//     is addressed by its opaque id, never by a sandbox or storage path.
//   - I2: this file imports only @ax/core and the @ax/ipc-protocol wire
//     schema (plus the local helpers). All other plugins reached via
//     bus.call.
//   - I3: full POST + GET surface lands in the same PR with canary
//     coverage (Phase 3 closes the half-wired window opened by Phase 1).
//   - I4: attachment metadata lives in @ax/attachments; no side-table here.
//     attachments:download is the ACL: it serves a row only when the caller
//     owns the conversation (conversations:get) and the row belongs to that
//     conversation and to them.
//   - I5: 25 MiB body cap per-route; MIME allowlist enforced by
//     attachments:store-temp; 200 MiB per-user pending quota inside the
//     hook; auth required for both; CSRF gated for POST; the download's id
//     is shape-checked here before the hook sees it. The download serves
//     agent-authored bytes on the app origin, so a row whose type a browser
//     would run as a document (html, xhtml, svg, xml) is sent as
//     application/octet-stream — see downloadContentType — on top of
//     `content-disposition: attachment` and `nosniff`. That keeps a page
//     from running HERE, and does nothing once the file is on disk, where a
//     file opens by its name. So a file saved under a web-page name (the
//     name decides, not the type: page-download-copy.ts `savesAsPage`) goes
//     out as its guard-page copy from attachments:download-copy, the one an
//     artifact download is (TASK-1300), and a page that cannot be copied is
//     refused (413 / 422 / 503 JSON, no download header), never sent as
//     stored. `?as=source` (absent or exactly `source`, else 400) is the
//     stored bytes as text/plain + nosniff, saved as `<name>.txt`: the same
//     row through the same door, so it grants nothing new.
// ---------------------------------------------------------------------------

const PLUGIN_NAME = '@ax/channel-web';

// Media types a browser renders as an active document (scripts, event
// handlers, foreign objects). Served as themselves from /api/files they would
// run on the app origin if anything ever navigated to the URL, so they are
// sent as application/octet-stream instead. That only governs this origin: a
// file saved under a web-page name goes out as its guard-page copy whatever
// its type (getFile). The chat's visual renderer reads a visual's stored HTML
// through `?as=source`, as text, not through this download.
const ACTIVE_CONTENT_TYPES: ReadonlySet<string> = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'text/xml',
  'application/xml',
]);

/**
 * The content-type GET /api/files sends for a stored media type: active
 * content becomes `application/octet-stream`; everything else passes through
 * unchanged. Matching is on the lowercased essence (before any `;` params).
 */
export function downloadContentType(mediaType: string): string {
  const essence = (mediaType.split(';')[0] ?? '').trim().toLowerCase();
  return ACTIVE_CONTENT_TYPES.has(essence) ? 'application/octet-stream' : mediaType;
}

/** A page's guard-page copy is HTML, so it is never sent as text/html here. */
const PAGE_COPY_CONTENT_TYPE = 'application/octet-stream';

/** `?as=source`: the stored bytes as text, which no browser runs (with nosniff). */
const SOURCE_CONTENT_TYPE = 'text/plain; charset=utf-8';

// Per-route body cap for POST /api/attachments. Matches the per-file cap
// the @ax/attachments plugin defaults to (25 MiB). This is the framework-
// level enforcement; the hook re-enforces inside store-temp for
// defense-in-depth.
const ATTACHMENTS_MAX_BODY_BYTES = 25 * 1024 * 1024;

// --- duck-typed request/response (mirrors @ax/http-server's HttpRequest /
// HttpResponse minus the import — Invariant I2) ----------------------------

export interface RouteRequest {
  readonly headers: Record<string, string>;
  readonly body: Buffer;
  readonly cookies: Record<string, string>;
  readonly query: Record<string, string>;
  readonly params: Record<string, string>;
  signedCookie(name: string): string | null;
}

export interface RouteResponse {
  status(n: number): RouteResponse;
  header(name: string, value: string): RouteResponse;
  json(v: unknown): void;
  text(s: string): void;
  /**
   * Send raw bytes (file contents, binary blobs). Optional `contentType`
   * sets Content-Type only when no prior `header('content-type', …)` call
   * has set it. Single-shot like the rest.
   */
  body(buf: Buffer, contentType?: string): void;
  end(): void;
}

// --- duck-typed hook payloads (I2) ----------------------------------------

interface AuthRequireUserInput {
  req: RouteRequest;
}
interface AuthRequireUserOutput {
  user: { id: string; isAdmin: boolean };
}

interface StoreTempInput {
  bytes: Buffer;
  displayName: string;
  mediaType: string;
}
interface StoreTempOutput {
  attachmentId: string;
  sizeBytes: number;
  expiresAt: string;
}

interface DownloadInput {
  /** An upload's or a published file's id. */
  attachmentId: string;
  /** The conversation being read; the file must belong to it. */
  conversationId: string;
  userId: string;
}
interface DownloadOutput {
  bytes: Buffer;
  mediaType: string;
  sizeBytes: number;
  displayName: string;
}

// --- shared auth helper (mirrors routes-chat.ts) --------------------------

async function authOr401(
  bus: HookBus,
  initCtx: AgentContext,
  req: RouteRequest,
  res: RouteResponse,
): Promise<string | null> {
  try {
    const result = await bus.call<AuthRequireUserInput, AuthRequireUserOutput>(
      'auth:require-user',
      initCtx,
      { req },
    );
    return result.user.id;
  } catch (err) {
    // Only 'unauthenticated' is a 401; any other failure is a logged 500.
    answerRequireUserFailure(initCtx, res, err, 'attachments_require_user_failed');
    return null;
  }
}

// --- handler factory ------------------------------------------------------

export interface AttachmentsRouteDeps {
  bus: HookBus;
  initCtx: AgentContext;
}

export function createAttachmentsRouteHandlers(deps: AttachmentsRouteDeps) {
  const { bus, initCtx } = deps;
  return {
    /** POST /api/attachments — multipart upload. */
    async postAttachment(req: RouteRequest, res: RouteResponse): Promise<void> {
      // 1) Auth.
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;

      // 2) Parse multipart. Errors collapse to 400 (no internal-detail leak).
      let parsed: { filename: string; mimeType: string; bytes: Buffer };
      const contentType = req.headers['content-type'] ?? '';
      try {
        parsed = await parseSingleFileMultipart(req.body, contentType);
      } catch {
        res.status(400).json({ error: 'invalid-payload' });
        return;
      }

      // 3) Delegate to attachments:store-temp. The hook enforces:
      //    - 25 MiB per-file cap (size check, parallel to the http-server's)
      //    - MIME allowlist (returns invalid-payload on miss → we map to 415)
      //    - per-user pending quota (200 MiB; too-many-pending → 429)
      // Per-request ctx — userId must come from the auth gate, not the
      // route-init ctx (which is the plugin's boot context).
      const ctx = makeAgentContext({
        sessionId: 'attachments-upload',
        agentId: PLUGIN_NAME,
        userId,
      });
      try {
        const out = await bus.call<StoreTempInput, StoreTempOutput>(
          'attachments:store-temp',
          ctx,
          {
            bytes: parsed.bytes,
            displayName: parsed.filename,
            mediaType: parsed.mimeType,
          },
        );
        res.status(200).json({
          attachmentId: out.attachmentId,
          sizeBytes: out.sizeBytes,
          mediaType: parsed.mimeType,
          displayName: parsed.filename,
          expiresAt: out.expiresAt,
        });
      } catch (err) {
        if (err instanceof PluginError) {
          // The hook returns 'invalid-payload' for both oversize AND
          // mediaType rejection. Disambiguate on message content so the
          // status code reflects what actually failed:
          //   - "mediaType '<x>' not in allowlist" → 415
          //   - "attachment exceeds max file size …"  → 413
          //   - anything else                          → 400
          if (err.code === 'invalid-payload') {
            if (err.message.includes('not in allowlist')) {
              res.status(415).json({ error: 'unsupported-media-type' });
              return;
            }
            if (err.message.includes('max file size')) {
              res.status(413).json({ error: 'payload-too-large' });
              return;
            }
            res.status(400).json({ error: 'invalid-payload' });
            return;
          }
          if (err.code === 'too-many-pending') {
            res.status(429).json({ error: 'too-many-pending' });
            return;
          }
        }
        throw err;
      }
    },

    /**
     * GET /api/files?conversationId=<c>&id=<attachmentId>[&as=source] — ACL'd download.
     *
     * A file saved under a web-page name is its guard-page copy (TASK-1300);
     * `as=source` is any file's stored bytes as text, saved as `<name>.txt`.
     */
    async getFile(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;

      // 2) Validate query params at the route layer. A request that does
      //    not name a conversation and a well-formed attachment id is
      //    malformed (400) — that includes the retired `?path=` form. The
      //    hook re-checks the id itself; this is the cheap first reject, and
      //    it means nothing path-shaped ever reaches it. `as` is absent or
      //    exactly `source`: anything else is malformed too, so a misspelt
      //    `as` is told so rather than quietly answered as something it did
      //    not ask for. http-server lowercases query-param keys (not values)
      //    before delivering them, and a repeated key arrives as its last value.
      const attachmentId = AttachmentIdSchema.safeParse(req.query['id']);
      const conversationId = req.query['conversationid'];
      const as = req.query['as'];
      if (
        !attachmentId.success ||
        typeof conversationId !== 'string' ||
        conversationId.length === 0 ||
        (as !== undefined && as !== 'source')
      ) {
        res.status(400).json({ error: 'invalid-payload' });
        return;
      }

      const ctx = makeAgentContext({
        sessionId: 'attachments-download',
        agentId: PLUGIN_NAME,
        userId,
        conversationId,
      });
      // attachments:download is the ACL, for every answer below: `as=source`
      // and a page's copy are only ever made from a row it handed over.
      let out: DownloadOutput;
      try {
        out = await bus.call<DownloadInput, DownloadOutput>(
          'attachments:download',
          ctx,
          { attachmentId: attachmentId.data, conversationId, userId },
        );
      } catch (err) {
        if (err instanceof PluginError) {
          // Uniform 404, with no bytes, for every forbidden / not-found
          // condition: the hook answers `not-found` for a foreign or missing
          // conversation, an id from another conversation, and a purged
          // blob alike, and a `forbidden` from any other implementation is
          // folded in too — a 403 would tell a stranger the file exists.
          if (err.code === 'not-found' || err.code === 'forbidden') {
            res.status(404).json({ error: 'not-found' });
            return;
          }
        }
        throw err;
      }

      if (as === 'source') {
        // The stored bytes, as text: what the chat's visual renderer reads
        // to build its own sandboxed frame. Opened in a tab, the URL saves a
        // `.txt` (cut so the header's own cut can never drop the `.txt`), and
        // text/plain + nosniff keeps a browser from running it as anything
        // else. No more than this person could take before: the same row,
        // through the same door.
        res
          .status(200)
          .header('content-type', SOURCE_CONTENT_TYPE)
          .header('content-length', String(out.bytes.byteLength))
          .header('content-disposition', `attachment; filename="${sourceDownloadName(out.displayName)}"`)
          .header('x-content-type-options', 'nosniff')
          .header('cache-control', 'private, no-store')
          .body(out.bytes, SOURCE_CONTENT_TYPE);
        return;
      }

      const filename = sanitizeContentDispositionFilename(out.displayName);
      if (savesAsPage(out.displayName)) {
        // Saved under a web-page name, the file opens from disk as a page,
        // with nothing between it and the network. So it goes out as its
        // guard-page copy, never as stored: a page that cannot be copied is
        // refused, in JSON, with none of the download's headers.
        const copy = await makePageCopy(bus, ctx, { bytes: out.bytes, filename: out.displayName });
        if (!copy.ok) {
          res.status(copy.status).header('cache-control', 'private, no-store').json({ error: copy.error });
          return;
        }
        res
          .status(200)
          .header('content-type', PAGE_COPY_CONTENT_TYPE)
          .header('content-length', String(copy.bytes.byteLength))
          .header('content-disposition', `attachment; filename="${filename}"`)
          .header('x-content-type-options', 'nosniff')
          .header('cache-control', 'private, no-store')
          .body(copy.bytes, PAGE_COPY_CONTENT_TYPE);
        return;
      }

      // Stream-equivalent body write. The framework's HttpResponse.body
      // is single-shot; bytes are flushed atomically. For 25 MiB this
      // is a one-shot write — memory and latency both fine.
      const contentType = downloadContentType(out.mediaType);
      res
        .status(200)
        .header('content-type', contentType)
        .header('content-length', String(out.sizeBytes))
        .header('content-disposition', `attachment; filename="${filename}"`)
        .header('x-content-type-options', 'nosniff')
        .body(out.bytes, contentType);
    },
  };
}

/** Register routes against @ax/http-server. */
export async function registerAttachmentsRoutes(
  bus: HookBus,
  initCtx: AgentContext,
): Promise<Array<() => void>> {
  const handlers = createAttachmentsRouteHandlers({ bus, initCtx });
  // Same duck-typed cast as routes-chat.ts — http-server's HttpRequest /
  // HttpResponse are a structural superset of our adapter; the
  // exactOptionalPropertyTypes lint forces us through `unknown` to line
  // up the narrower-optional-fields surface.
  type RouteHandler = (req: RouteRequest, res: RouteResponse) => Promise<void>;
  const routes: Array<{
    method: 'POST' | 'GET';
    path: string;
    handler: RouteHandler;
    maxBodyBytes?: number;
  }> = [
    {
      method: 'POST',
      path: '/api/attachments',
      handler: handlers.postAttachment as unknown as RouteHandler,
      maxBodyBytes: ATTACHMENTS_MAX_BODY_BYTES,
    },
    {
      method: 'GET',
      path: '/api/files',
      handler: handlers.getFile as unknown as RouteHandler,
    },
  ];
  const unregisters: Array<() => void> = [];
  for (const route of routes) {
    const result = await bus.call<unknown, { unregister: () => void }>(
      'http:register-route',
      initCtx,
      route,
    );
    unregisters.push(result.unregister);
  }
  return unregisters;
}
