import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHarness } from '@ax/test-harness';
import { createHttpServerPlugin } from '../plugin.js';

// ---------------------------------------------------------------------------
// The boot line that says what the host understood AX_TRUST_PROXY to be
// (TASK-1279). It reads operator config, never request content, and never
// repeats the raw value: an operator used to Express's `trust proxy` may have
// written an address or a CIDR there. Addresses come from the documentation
// ranges; nothing here connects anywhere but loopback.
// ---------------------------------------------------------------------------

describe('http-server proxy trust boot line', () => {
  let prevTrustProxy: string | undefined;

  beforeEach(() => {
    prevTrustProxy = process.env.AX_TRUST_PROXY;
  });

  afterEach(() => {
    if (prevTrustProxy === undefined) delete process.env.AX_TRUST_PROXY;
    else process.env.AX_TRUST_PROXY = prevTrustProxy;
  });

  it.each([
    [undefined, '[ax/http-server] proxy trust: off (AX_TRUST_PROXY not set)\n'],
    ['2', '[ax/http-server] proxy trust: on, 2 hops (AX_TRUST_PROXY=2)\n'],
    [
      '198.51.100.7',
      '[ax/http-server] WARNING: proxy trust: off (AX_TRUST_PROXY is set, but not to a whole number from 1 to 99, so it is ignored)\n',
    ],
  ])('AX_TRUST_PROXY=%j: the boot writes exactly one proxy trust line, %j', async (raw, line) => {
    if (raw === undefined) delete process.env.AX_TRUST_PROXY;
    else process.env.AX_TRUST_PROXY = raw;
    const plugin = createHttpServerPlugin({
      host: '127.0.0.1',
      port: 0,
      cookieKey: randomBytes(32),
      allowedOrigins: ['http://localhost'],
    });
    // Spy BEFORE the harness boots: startAdmission() runs inside it.
    const spy = vi.spyOn(process.stderr, 'write');
    let lines: string[];
    try {
      const harness = await createTestHarness({ plugins: [plugin] });
      lines = spy.mock.calls.map((c) => String(c[0]));
      await harness.close({ onError: () => {} });
    } finally {
      spy.mockRestore();
    }
    expect(lines.filter((l) => l.includes('proxy trust'))).toEqual([line]);
    expect(lines.some((l) => l.includes('198.51.100.7'))).toBe(false);
  });
});
