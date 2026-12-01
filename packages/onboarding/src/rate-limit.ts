import { reject, type Rejection } from '@ax/core';

// ---------------------------------------------------------------------------
// In-memory token bucket for /setup/* endpoints.
//
// Onboarding tightens the budget to 5 wrong attempts per minute per client
// IP (http-server's `req.clientIp`; never `X-Forwarded-For` here) because
// /setup/claim is a single-use surface — brute force on a 32-byte token is
// the primary threat model.
// ---------------------------------------------------------------------------

export interface RateLimitConfig {
  /** Tokens per window. Task 2.5 fixes 5/min for /setup/claim. */
  tokensPerWindow: number;
  /** Window length in ms. Task 2.5 fixes 60_000 (= 1 minute). */
  windowMs: number;
  /**
   * Path predicate. Buckets only consume on matching paths so non-setup
   * traffic isn't rate-limited by this subscriber.
   */
  matchPath: (path: string) => boolean;
  /**
   * Cap on distinct buckets retained in memory. Older idle buckets are
   * evicted on insert when this is exceeded. Defaults to 10_000.
   */
  maxBuckets?: number;
  /**
   * Test seam — defaults to Date.now. Lets unit tests advance time without
   * sleeping.
   */
  now?: () => number;
}

interface Bucket {
  tokens: number;
  /** Wall-clock ms when the bucket was last refilled. */
  refilledAt: number;
}

export interface RateLimiter {
  /**
   * Counts one request on `path` against `clientIp`'s bucket: pass
   * http-server's `req.clientIp`. `undefined` (the connection had no address)
   * counts against one bucket shared by every such request. Returns null if
   * the request is allowed (and one token consumed); a Rejection otherwise.
   */
  check(clientIp: string | undefined, path: string): Rejection | null;
  /** Test seam — clear all buckets between cases. */
  reset(): void;
}

export function createRateLimiter(config: RateLimitConfig): RateLimiter {
  const buckets = new Map<string, Bucket>();
  const now = config.now ?? (() => Date.now());
  const maxBuckets = config.maxBuckets ?? 10_000;
  const staleAfterMs = config.windowMs * 2;

  const refill = (b: Bucket, t: number): void => {
    const elapsed = t - b.refilledAt;
    if (elapsed <= 0) return;
    if (elapsed >= config.windowMs) {
      b.tokens = config.tokensPerWindow;
      b.refilledAt = t;
    }
  };

  const evictOverflow = (): void => {
    while (buckets.size > maxBuckets) {
      const oldest = buckets.keys().next();
      if (oldest.done === true) return;
      buckets.delete(oldest.value);
    }
  };

  const sweepStale = (t: number): void => {
    let scanned = 0;
    for (const [key, b] of buckets) {
      if (scanned >= 16) break;
      scanned++;
      if (b.tokens >= config.tokensPerWindow && t - b.refilledAt > staleAfterMs) {
        buckets.delete(key);
      }
    }
  };

  return {
    check(clientIp, path) {
      if (!config.matchPath(path)) return null;

      const key = deriveKey(clientIp);
      const t = now();
      sweepStale(t);
      let b = buckets.get(key);
      if (b === undefined) {
        b = { tokens: config.tokensPerWindow, refilledAt: t };
        buckets.set(key, b);
        evictOverflow();
      } else {
        refill(b, t);
        buckets.delete(key);
        buckets.set(key, b);
      }

      if (b.tokens <= 0) {
        return reject({
          reason: 'rate-limited',
          source: '@ax/onboarding/rate-limit',
        });
      }
      b.tokens -= 1;
      return null;
    },
    reset() {
      buckets.clear();
    },
  };
}

/**
 * The bucket key: the client's IP (lowercased, so `2001:DB8::7` and
 * `2001:db8::7` are one bucket; other spellings of one IPv6 address are not
 * merged, but the socket or our proxy picks the spelling, never the client),
 * or one shared `'local'` bucket when there is none.
 */
function deriveKey(clientIp: string | undefined): string {
  return clientIp === undefined ? 'local' : `ip:${clientIp.toLowerCase()}`;
}
