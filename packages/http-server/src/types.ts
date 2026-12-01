import { z, type ZodType } from 'zod';
import type { SignedCookieOptions } from './cookies.js';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * Request adapter. `headers` keys are lowercased. `body` is capped at
 * MAX_BODY_BYTES (1 MiB) — over that, the plugin returns 413 before the
 * handler runs.
 *
 * `cookies` are RAW values straight from the Cookie header. For
 * tamper-evident reads use `signedCookie(name)`, which returns the
 * verified plaintext or `null` if the cookie is missing / mangled / forged.
 */
export interface HttpRequest {
  readonly method: HttpMethod;
  readonly path: string;
  /** Original request-target path, before URL normalization or percent decoding.
   * Query text is excluded. Derived from the socket request, never forwarding headers.
   */
  readonly rawPath: string;
  /**
   * The scheme the client used, as http-server decided it. `https` when the
   * socket itself is TLS, or — only when proxy trust is on
   * (`AX_TRUST_PROXY` is a hop count; see `clientIp`) — when the first
   * `X-Forwarded-Proto` hop is `https` (case-insensitive). Everything else,
   * untrusted or malformed, is `http`, never an error. It is the same
   * decision that sets cookie `Secure`, so a handler building absolute URLs
   * from it always agrees with the cookies it sets. Read this; never re-read
   * `X-Forwarded-Proto`. It is for building URLs and cookie flags, not for
   * authorization: with proxy trust on, a proxy that appends to
   * `X-Forwarded-Proto` rather than overwriting it leaves the first hop
   * client-chosen.
   */
  readonly protocol: 'http' | 'https';
  /**
   * The client's IP address, as http-server decided it (`client-ip.ts`).
   * With proxy trust off (`AX_TRUST_PROXY` unset) it is the connection's
   * address. `AX_TRUST_PROXY=<n>` (a whole number, 1–99) says the client's
   * address is the n-th `X-Forwarded-For` entry from the right: `1` behind one
   * proxy that appends the address it saw, `2` behind a load balancer that
   * appends the client's address and then its own (Google's does). That entry
   * counts only if it is an IP address. A shorter header, or an entry that
   * isn't one, gives the connection's address, never an entry the client
   * wrote. n must match the proxies exactly: one too few counts everyone as
   * a proxy, one too many lets a client that sends its own header pick its
   * address. `undefined` only when the connection has no address (it was gone).
   *
   * Read this; never re-read `X-Forwarded-For`. It is for rate-limit keys
   * and records, not identity or authorization: many people can share one
   * address, and with proxy trust on it is only as good as the hop count
   * (anyone who reaches the host around the proxies picks their own).
   */
  readonly clientIp: string | undefined;
  /**
   * Parsed query parameters, lowercased keys, repeated keys collapsed to
   * the LAST value. Empty object when the URL has no `?...`. Provided so
   * route handlers (e.g. /auth/callback?code=...&state=...) don't have to
   * re-parse from the original URL — the http-server already did so to
   * route the request.
   */
  readonly query: Record<string, string>;
  /**
   * Path parameters captured by `:name` segments in the registered route
   * pattern. Always present; empty object for exact-match routes. Values
   * are URI-decoded before being handed to the handler.
   */
  readonly params: Record<string, string>;
  readonly headers: Record<string, string>;
  readonly body: Buffer;
  readonly cookies: Record<string, string>;
  /**
   * Returns the verified plaintext for an HMAC-signed cookie, or null
   * when the cookie is absent, malformed, or the HMAC check fails.
   * Comparison is constant-time. Never throws.
   */
  signedCookie(name: string): string | null;
}

export type ClearCookieOptions = Pick<
  SignedCookieOptions,
  'path' | 'domain' | 'sameSite' | 'secure'
>;

/**
 * Response adapter. Single-shot: any of `text`/`json`/`body`/`end`/
 * `redirect`/`stream`/`bodyStream` finishes the response; a second call
 * throws (`bodyStream` rejects). `status` defaults to 200, `header` names
 * are lowercased, `redirect` defaults to 302.
 *
 * `setSignedCookie` / `clearCookie` append a Set-Cookie header with the
 * locked defaults (HttpOnly, SameSite=Lax, Path=/). Secure is derived
 * from the request protocol unless explicitly overridden via opts.secure.
 */
export interface HttpResponse {
  status(n: number): HttpResponse;
  header(name: string, value: string): HttpResponse;
  text(s: string): void;
  json(v: unknown): void;
  /**
   * Send raw bytes (file contents, binary blobs). `contentType` is
   * applied to the Content-Type header ONLY when no prior
   * `header('content-type', …)` call has already set it — an explicit
   * earlier `header()` always wins. Single-shot like the rest.
   */
  body(buf: Buffer, contentType?: string): void;
  end(): void;
  redirect(url: string, status?: number): void;
  setSignedCookie(name: string, value: string, opts?: SignedCookieOptions): void;
  clearCookie(name: string, opts?: ClearCookieOptions): void;
  /**
   * Open a streaming response (SSE, NDJSON, long-poll keepalive). Flushes
   * the current status + headers immediately and returns a writer for
   * subsequent chunks. Like the other terminators, `stream()` finishes
   * the adapter (later `text`/`json`/`end` throws). Callers MUST call
   * `close()` on the returned writer when they're done so the connection
   * can drain cleanly; if the client disconnects first, `onClose` fires
   * and any subsequent `write()` becomes a no-op.
   *
   * Default Content-Type when none was set via `header()` is
   * `text/event-stream; charset=utf-8`.
   */
  stream(opts?: StreamingResponseOptions): StreamingResponse;
  /**
   * Send a body of KNOWN length, pulled from `source` (a file read in
   * ranges, say). Await it: it settles when the body is over, either way.
   *
   * It refuses with a TypeError, before doing anything else, unless
   * `contentLength` is a safe integer >= 0 and `source` is async-iterable.
   * A refusal leaves the response open, so the handler can still answer,
   * and leaves the source untouched.
   *
   * Headers: `content-length` is always `contentLength`, over any earlier
   * `header()`. `content-type` defaults to `application/octet-stream`, and an
   * earlier `header()` wins. Nothing else is added (none of `stream()`'s SSE
   * headers). The head goes out with the first byte, or at the end for an
   * empty body, so a source that fails before its first byte sends nothing.
   * Not even an error status: a failure before the head still tears the
   * connection down. So a caller that wants to answer in words checks before
   * calling, as channel-web's `sendUserFileDownload` does.
   *
   * The source is pulled only when the socket has room (backpressure), so a
   * slow client costs about one chunk of memory here, not the whole body.
   * Empty chunks are skipped. Do not change a chunk after yielding it.
   *
   * A client that stops reading is cut off. An idle window (the plugin's
   * `bodyStreamIdleTimeoutMs`, 60 s by default) runs only while this waits
   * on the client: for room after a write, for the final chunk's own write
   * to complete, and for `end()` to finish. Each wait gets a fresh window, and time spent waiting on the
   * source never counts. Progress is counted one write at a time, so at the
   * default a client must take each chunk (1 MiB for a /files download)
   * within 60 s, which works out to about 17 KiB/s.
   *
   * The chunk that completes `contentLength` is held until the source says
   * it is done. So the source can still fail the body on its last pull, for
   * example with a final "is the file unchanged?" check.
   *
   * A failure never ends the response cleanly. The connection is destroyed,
   * so the client holds fewer bytes than Content-Length and knows the
   * download broke. Then the source iterator's `return()` is awaited (its
   * errors are swallowed), and the promise rejects with an Error whose
   * `code` is a {@link BodyStreamFailureCode}:
   * - `'source-failed'`: the source threw (that error is the `cause`), or it
   *   yielded something that is not a Uint8Array.
   * - `'length-mismatch'`: the source ran past `contentLength` (none of the
   *   excess is written) or finished short of it.
   * - `'client-gone'`: the connection closed first.
   * - `'client-stalled'`: a wait on the client outlasted the idle window, so
   *   we cut it off.
   *
   * Anything else, such as a header value Node refuses when the head is
   * written, gets the same teardown and rejects with that error as-is.
   *
   * The final chunk is written on its own and its write is checked, so a
   * client that leaves while it is being flushed is `'client-gone'`, not
   * sent. What stays unseen is TCP's limit: bytes the OS has accepted for a
   * client that then never reads them count as sent. That changes nothing
   * for the client, which still holds fewer bytes than Content-Length.
   */
  bodyStream(source: AsyncIterable<Uint8Array>, opts: SizedBodyOptions): Promise<void>;
}

/**
 * Options for `HttpResponse.bodyStream()`. There is no `contentType`: set it
 * with `header()` beforehand.
 */
export interface SizedBodyOptions {
  /** The body's exact length in bytes, sent as Content-Length. A safe integer >= 0. */
  contentLength: number;
}

/** The `code` on a `bodyStream()` rejection. See `HttpResponse.bodyStream`. */
export type BodyStreamFailureCode =
  | 'client-gone'
  | 'client-stalled'
  | 'source-failed'
  | 'length-mismatch';

/**
 * Options for `HttpResponse.stream()`. `contentType` overrides the
 * default `text/event-stream; charset=utf-8` (an explicit prior
 * `header('content-type', …)` call still wins). `noBuffer` is hardcoded
 * to true so SSE chunks land on the wire immediately.
 */
export interface StreamingResponseOptions {
  contentType?: string;
}

/**
 * Writer surface for a streaming response. `write` accepts UTF-8 strings
 * (SSE frames, NDJSON lines) or raw `Buffer` chunks. `close` ends the
 * response cleanly; `onClose` fires once when the client disconnects OR
 * the server calls `close` — whichever happens first. The handler
 * registers cleanup (unsubscribe from buses, clear keepalive timers) in
 * `onClose`.
 *
 * After `close()` returns or `onClose` fires, `write()` and `close()`
 * are no-ops — the stream is single-shot terminal, mirroring the rest
 * of HttpResponse.
 */
export interface StreamingResponse {
  /** Write a chunk. UTF-8 strings are encoded; Buffers are written as-is. */
  write(chunk: string | Buffer): void;
  /** Finish the response and flush any remaining bytes. Idempotent. */
  close(): void;
  /**
   * Subscribe to the close event. Fires exactly once. Multiple subscribers
   * are supported; each receives the callback in registration order.
   * Subscribers added AFTER close has already fired run synchronously on
   * the next microtask.
   */
  onClose(handler: () => void): void;
}

export type HttpRouteHandler = (
  req: HttpRequest,
  res: HttpResponse,
) => Promise<void>;

export interface HttpRegisterRouteInput {
  method: HttpMethod;
  path: string;
  handler: HttpRouteHandler;
  /**
   * When true, the built-in CSRF subscriber skips this route. Use ONLY
   * for endpoints whose authentication is carried in the request path
   * itself (e.g. `/webhooks/<token>/...`) and where browser-origin
   * checks are inapplicable because the caller is an external service
   * that won't send an `Origin` header or `X-Requested-With: ax-admin`.
   *
   * The flag affects the matched (method, path) only; routes that omit
   * it stay CSRF-protected even when registered by the same plugin.
   * Defaults to `false`.
   */
  bypassCsrf?: boolean;
  /**
   * Per-route override for the request-body size cap. Defaults to
   * `MAX_BODY_BYTES` (1 MiB). Routes that handle multipart uploads opt
   * into a larger cap by declaring it explicitly; everything else
   * inherits the framework default.
   *
   * The cap is enforced BEFORE the handler runs (the framework drains
   * the body up to this limit and returns 413 above it). A route that
   * sets this MUST also declare any further per-field caps inside its
   * handler — this is the outermost defense-in-depth check only.
   */
  maxBodyBytes?: number;
}

export interface HttpRegisterRouteOutput {
  /** Idempotent; second call no-ops. */
  unregister(): void;
}

// ---------------------------------------------------------------------------
// Runtime `returns` contract for `http:register-route` (ARCH-13).
//
// This hook returns a LIVE capability handle — `{ unregister(): void }` is a
// function the caller invokes on shutdown to tear the route down. The HookBus's
// `returns` validation strips undeclared keys (hook-bus.ts:141-147), so a
// strict `z.object` would SILENTLY DELETE `unregister` and break route
// lifecycle. We therefore use `.passthrough()` on an EMPTY object: it asserts
// nothing structural and lets the live handle ride through by reference —
// exactly the posture ARCH-6 used for `sandbox:open-session`'s `handle`.
//
// We deliberately do NOT model `unregister` with `z.function()`: zod wraps a
// validated function in a NEW proxy, which breaks the caller's
// `handle === returned` identity (proven by the drift-guard test). A capability
// object is not a data contract — the right move is to not model it and let it
// pass through untouched.
// ---------------------------------------------------------------------------
export const HttpRegisterRouteOutputSchema = z
  .object({})
  .passthrough() as unknown as ZodType<HttpRegisterRouteOutput>;

/**
 * Subscriber payload for `http:request`, fired before handler dispatch.
 *
 * Veto-only contract: subscribers may call `reject({ reason })` to
 * short-circuit the request with a 4xx (`csrf*` reasons map to 403, all
 * others to 400). Payload mutation is NOT honored — the original request
 * fields drive routing. Use this hook for veto (CSRF, rate-limit, auth)
 * only, not for header/path rewrites.
 */
export interface HttpRequestEvent {
  method: HttpMethod;
  path: string;
  headers: Record<string, string>;
}

/**
 * Subscriber payload for `http:response-sent`, fired after the handler
 * completes (success OR error). Observation-only. For `stream()` and
 * `bodyStream()` responses, `durationMs` spans the whole body.
 */
export interface HttpResponseSentEvent {
  /** The status the response was given. A body cut off later keeps it: see `incomplete`. */
  status: number;
  durationMs: number;
  /**
   * True when `bodyStream()` cut the connection instead of finishing the
   * body: a failure after the head, a client that stalled or left (even
   * before the head), or any other teardown. The client then holds less than
   * Content-Length promised, maybe not even the head. So read success as
   * `!incomplete`, not as `status === 200`.
   *
   * False for `stream()` (it promises no length) and for the single-shot
   * terminators (Node is handed the whole body at once, and nothing tracks
   * it after that). For `bodyStream()`, false means every byte reached the
   * OS, not that the client read them all (see the end of
   * `HttpResponse.bodyStream`). For the others it means only that nothing
   * was cut off here.
   */
  incomplete: boolean;
}

/** Hard cap on request body size. Matches @ax/cli's `serve` body cap. */
export const MAX_BODY_BYTES = 1 * 1024 * 1024;
