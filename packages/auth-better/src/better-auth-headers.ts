// Type-only import from `@ax/http-server`, as everywhere in this package: no
// runtime value from a peer plugin (Invariant I2).
import type { HttpRequest } from '@ax/http-server';

/** Everything `betterAuthHeaders` reads. */
export type BetterAuthHeadersRequest = Pick<HttpRequest, 'headers' | 'clientIp'>;

/**
 * The headers we hand Better Auth for one `/auth/*` request. This file is the
 * only place they are built.
 *
 * Better Auth keys its rate limiter, and the session's `ip_address`, on
 * `x-forwarded-for` (handler.ts pins `advanced.ipAddress` to that one header).
 * The client never chooses it: it is http-server's `req.clientIp`, and nothing
 * at all when there is none. Whatever X-Forwarded-For the client sent is
 * always dropped. Every other header goes in as the client sent it.
 */
export function betterAuthHeaders(req: BetterAuthHeadersRequest): Headers {
  const h = webHeadersFrom(req.headers);
  h.delete('x-forwarded-for');
  if (req.clientIp !== undefined) h.set('x-forwarded-for', req.clientIp);
  return h;
}

function webHeadersFrom(in_: Record<string, string>): Headers {
  const h = new Headers();
  for (const [k, v] of Object.entries(in_)) {
    if (typeof v !== 'string') continue;
    try {
      h.set(k, v);
    } catch {
      // Skip headers Headers refuses (forbidden names, invalid bytes).
      // Forwarding `host` etc. into an outbound Request is fine; node's
      // fetch only rejects on truly invalid characters.
    }
  }
  return h;
}
