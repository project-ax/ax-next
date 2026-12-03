import { isIP } from 'node:net';

// http-server decides the client's IP here, once per request, and hands it to
// every route handler as `HttpRequest.clientIp`. Everything else reads that
// field and never X-Forwarded-For, so two plugins can't count one person by
// two different addresses, and no client gets to pick the address it's counted
// by. The rule, and why the fallbacks go the way they do, is on
// `HttpRequest.clientIp` (types.ts).

/**
 * How many proxies `AX_TRUST_PROXY` says sit in front of us. A whole number
 * from 1 to 99, written plainly (`2`, not `02`, ` 2` or `2.0`), is that many.
 * Anything else, unset included, is 0: proxy trust is off. The same answer
 * decides whether X-Forwarded-Proto counts (any number above 0) and which
 * X-Forwarded-For entry is the client's (the number itself).
 */
export function trustedProxyHops(raw: string | undefined): number {
  return raw !== undefined && /^[1-9][0-9]?$/.test(raw) ? Number(raw) : 0;
}

/**
 * The one-line boot message saying what we understood `AX_TRUST_PROXY` to be.
 * It asks `trustedProxyHops`, the parser the request path uses, so the line
 * can't disagree with how requests are handled. It prints only the parsed
 * number, never the raw value: an operator used to Express's `trust proxy`
 * may have written an address or a CIDR there, and a log shouldn't carry it.
 * Returns the text without the `[ax/http-server] ` prefix.
 */
export function describeProxyTrust(raw: string | undefined): string {
  const hops = trustedProxyHops(raw);
  if (hops > 0) return `proxy trust: on, ${hops} ${hops === 1 ? 'hop' : 'hops'} (AX_TRUST_PROXY=${hops})`;
  if (raw === undefined || raw === '') return 'proxy trust: off (AX_TRUST_PROXY not set)';
  return 'WARNING: proxy trust: off (AX_TRUST_PROXY is set, but not to a whole number from 1 to 99, so it is ignored)';
}

export interface ClientIpInput {
  /** The connection's address; `undefined` when the socket has none (it was gone). */
  socketAddress: string | undefined;
  /** The request's X-Forwarded-For value, every header line joined, as Node hands it over. */
  forwardedFor: string | undefined;
  /** `trustedProxyHops(process.env.AX_TRUST_PROXY)`. */
  trustedHops: number;
}

/**
 * The client's IP. With `trustedHops` 0 it is the connection's address. With
 * n, it is the n-th X-Forwarded-For entry from the right: our proxies wrote
 * the last n entries, and the first of those is the address that reached the
 * outermost one. Anything further left is whatever the client sent. When
 * there's no n-th entry, or it isn't an IP address, it falls back to the
 * connection's address, never to an entry the client could have written.
 */
export function resolveClientIp({ socketAddress, forwardedFor, trustedHops }: ClientIpInput): string | undefined {
  if (trustedHops === 0 || forwardedFor === undefined) return socketAddress;
  const entries = forwardedFor.split(',').map((e) => e.trim()).filter((e) => e !== '');
  // Fewer entries than proxies: the request skipped one, so every entry may be the client's own.
  if (entries.length < trustedHops) return socketAddress;
  const candidate = entries[entries.length - trustedHops]!;
  // `isIP` also takes an IPv6 zone id (`fe80::1%eth0`). No proxy writes one into
  // X-Forwarded-For, and Better Auth refuses it (one shared bucket), so it's not an IP here.
  return isIP(candidate) !== 0 && !candidate.includes('%') ? candidate : socketAddress;
}
