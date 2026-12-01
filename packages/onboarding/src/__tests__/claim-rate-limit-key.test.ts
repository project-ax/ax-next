import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HookBus, makeAgentContext } from '@ax/core';
import { createRateLimiter } from '../rate-limit.js';
import { createOnboardingRouteHandlers, type RouteRequest, type RouteResponse } from '../routes.js';

// ---------------------------------------------------------------------------
// TASK-1083: /setup/claim's limiter counts each client by `req.clientIp`, the
// one address http-server decided, never by an X-Forwarded-For entry a client
// wrote. No database: the store has no token row, so every attempt the
// limiter lets through is a 401 and every one it stops is a 429.
// ---------------------------------------------------------------------------

/** A fresh handler set and limiter; `claim()` returns the status it answered. */
function makeClaim() {
  const handlers = createOnboardingRouteHandlers({
    store: { read: async () => null } as never,
    sessions: {} as never,
    rateLimit: createRateLimiter({
      tokensPerWindow: 5,
      windowMs: 60_000,
      matchPath: (p) => p === '/setup/claim',
    }),
    bus: new HookBus(),
    initCtx: makeAgentContext({ sessionId: 'init', agentId: '@ax/onboarding', userId: 'system' }),
  });
  return async (input: { clientIp: string | undefined; xff: string }): Promise<number> => {
    let status = 200;
    const res = {
      status(n: number) {
        status = n;
        return res;
      },
      json() {},
    } as unknown as RouteResponse;
    await handlers.claim(
      {
        method: 'POST',
        path: '/setup/claim',
        headers: { 'x-forwarded-for': input.xff },
        clientIp: input.clientIp,
        body: Buffer.from(JSON.stringify({ token: 'ax_bs_wrong-token' })),
        cookies: {},
        query: {},
        params: {},
        signedCookie: () => null,
      } as RouteRequest,
      res,
    );
    return status;
  };
}

describe('onboarding /setup/claim rate-limit key (TASK-1083)', () => {
  let prevTrustProxy: string | undefined;

  // Set only so the old limiter, which read AX_TRUST_PROXY itself and then
  // keyed on the FIRST X-Forwarded-For entry, is what these tests were proven
  // red against. The fixed limiter reads neither.
  beforeEach(() => {
    prevTrustProxy = process.env.AX_TRUST_PROXY;
    process.env.AX_TRUST_PROXY = '1';
  });
  afterEach(() => {
    if (prevTrustProxy === undefined) delete process.env.AX_TRUST_PROXY;
    else process.env.AX_TRUST_PROXY = prevTrustProxy;
  });

  it('a client behind a trusted proxy cannot rotate its own X-Forwarded-For entries to reset the limit', async () => {
    const claim = makeClaim();
    const statuses: number[] = [];
    for (let i = 1; i <= 6; i++) {
      statuses.push(await claim({ clientIp: '198.51.100.7', xff: `203.0.113.${i}, 198.51.100.7` }));
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it('two clients get separate buckets even when their X-Forwarded-For starts the same', async () => {
    const claim = makeClaim();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push(await claim({ clientIp: '198.51.100.7', xff: '203.0.113.9, 198.51.100.7' }));
    }
    statuses.push(await claim({ clientIp: '198.51.100.8', xff: '203.0.113.9, 198.51.100.8' }));
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429, 401]);
  });

  it('with no client address, requests still count, in one shared bucket, never keyed by the header', async () => {
    const claim = makeClaim();
    const statuses: number[] = [];
    for (let i = 1; i <= 6; i++) {
      statuses.push(await claim({ clientIp: undefined, xff: `203.0.113.${i}` }));
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
  });
});
