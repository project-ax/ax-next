import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestHarness, type TestHarness } from '@ax/test-harness';
import { createHttpServerPlugin, type HttpServerPlugin } from '../plugin.js';

const COOKIE_KEY = randomBytes(32);
const ALLOWED = ['http://localhost'];

// ---------------------------------------------------------------------------
// HttpRequest.clientIp: http-server decides the client's IP once per request
// and hands it to every route handler, so no handler re-reads X-Forwarded-For
// (TASK-1083). X-Forwarded-For counts only under AX_TRUST_PROXY=<n>, a hop
// count, and then only as the n-th entry from the right. With trust off, or
// with fewer entries than hops, it is the connection's own address: 127.0.0.1,
// since this listener and its client are both on loopback.
// ---------------------------------------------------------------------------

describe('http-server HttpRequest.clientIp', () => {
  let harness: TestHarness;
  let plugin: HttpServerPlugin;
  let port: number;
  let prevTrustProxy: string | undefined;

  beforeEach(async () => {
    prevTrustProxy = process.env.AX_TRUST_PROXY;
    delete process.env.AX_TRUST_PROXY;
    plugin = createHttpServerPlugin({
      host: '127.0.0.1',
      port: 0,
      cookieKey: COOKIE_KEY,
      allowedOrigins: ALLOWED,
    });
    harness = await createTestHarness({ plugins: [plugin] });
    port = plugin.boundPort();
    await harness.bus.call('http:register-route', harness.ctx(), {
      method: 'GET',
      path: '/ip',
      handler: async (req, res) => {
        res.status(200).json({ clientIp: req.clientIp ?? null });
      },
    });
  });

  afterEach(async () => {
    await harness.close({ onError: () => {} });
    if (prevTrustProxy === undefined) delete process.env.AX_TRUST_PROXY;
    else process.env.AX_TRUST_PROXY = prevTrustProxy;
  });

  it.each([
    { trust: undefined, xff: '203.0.113.1', clientIp: '127.0.0.1' },
    { trust: '1', xff: '203.0.113.9, 198.51.100.7', clientIp: '198.51.100.7' },
    { trust: '2', xff: '198.51.100.7, 34.117.0.1', clientIp: '198.51.100.7' },
    { trust: '2', xff: '203.0.113.9', clientIp: '127.0.0.1' },
    { trust: '1', xff: undefined, clientIp: '127.0.0.1' },
    { trust: 'true', xff: '203.0.113.1', clientIp: '127.0.0.1' },
  ])('AX_TRUST_PROXY=$trust, X-Forwarded-For=$xff → $clientIp', async ({ trust, xff, clientIp }) => {
    if (trust === undefined) delete process.env.AX_TRUST_PROXY;
    else process.env.AX_TRUST_PROXY = trust;
    const r = await fetch(`http://127.0.0.1:${port}/ip`, {
      headers: xff === undefined ? {} : { 'x-forwarded-for': xff },
    });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ clientIp });
  });
});
