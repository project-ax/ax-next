import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from 'kysely';
import { createTestHarness, type TestHarness } from '@ax/test-harness';
import { createHttpServerPlugin } from '@ax/http-server';

// ---------------------------------------------------------------------------
// TASK-1083: Better Auth's rate limiter counts the client IP http-server
// decided (`req.clientIp`), never an X-Forwarded-For the client wrote.
//
// This is the REAL Better Auth limiter, with auth-better's own config, behind
// the real @ax/http-server and real sockets. The one thing changed is
// `advanced.database.validateSchema`, turned off: with no Postgres, the
// runtime schema check fails every request on the inert DummyDriver BEFORE
// the limiter runs (MEASURED, TASK-1052). No Docker.
//
// Better Auth's limiter store is module-level, so every Better Auth instance
// in this file shares it: each test uses its own path, so buckets never mix.
// The statuses are Better Auth's own answers, MEASURED in planning.
// ---------------------------------------------------------------------------

vi.mock('better-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('better-auth')>();
  type Options = Parameters<typeof actual.betterAuth>[0];
  return {
    ...actual,
    betterAuth: (o: Options) =>
      actual.betterAuth({
        ...o,
        advanced: {
          ...o.advanced,
          database: { ...o.advanced?.database, validateSchema: false },
        },
      }),
  };
});

// Import the plugin AFTER vi.mock so its handler is built by the wrapper.
const { createAuthBetterPlugin } = await import('../plugin.js');

// Not secrets: nothing here signs anyone in (and password sign-in is off).
const PASSWORD = 'correcthorsebattery';
const NEW_PASSWORD = 'horsebatterystaple';

const ORIGINAL_ALLOW_NO_ORIGINS = process.env.AX_HTTP_ALLOW_NO_ORIGINS;
const ORIGINAL_TRUST_PROXY = process.env.AX_TRUST_PROXY;
let harness: TestHarness | undefined;
let port: number;

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeAll(async () => {
  process.env.AX_HTTP_ALLOW_NO_ORIGINS = '1';
  const inertDb = new Kysely<unknown>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (db) => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  const http = createHttpServerPlugin({
    host: '127.0.0.1',
    port: 0,
    cookieKey: randomBytes(32),
    allowedOrigins: [],
  });
  harness = await createTestHarness({
    services: {
      'database:get-instance': async () => ({ db: inertDb }),
      // The plugin declares both in `calls`. The inert database has no
      // provider rows, so neither is ever reached.
      'credentials:envelope-encrypt': async (_ctx, input) => ({
        ciphertext: Buffer.from((input as { plaintext: string }).plaintext, 'utf8'),
      }),
      'credentials:envelope-decrypt': async (_ctx, input) => ({
        plaintext: Buffer.from((input as { ciphertext: Uint8Array }).ciphertext).toString('utf8'),
      }),
    },
    plugins: [http, createAuthBetterPlugin()],
  });
  port = http.boundPort();
});

beforeEach(() => {
  delete process.env.AX_TRUST_PROXY;
});

afterAll(async () => {
  await harness?.close({ onError: () => {} });
  restoreEnv('AX_HTTP_ALLOW_NO_ORIGINS', ORIGINAL_ALLOW_NO_ORIGINS);
  restoreEnv('AX_TRUST_PROXY', ORIGINAL_TRUST_PROXY);
});

/** The status, after reading the body so nothing is left on the connection. */
async function statusOf(response: Promise<Response>): Promise<number> {
  const r = await response;
  await r.arrayBuffer();
  return r.status;
}

const post = (path: string, xff: string, body: unknown) =>
  statusOf(
    fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'ax-admin', 'x-forwarded-for': xff },
      body: JSON.stringify(body),
    }),
  );

describe("@ax/auth-better: Better Auth's rate limiter counts http-server's client IP (TASK-1083)", () => {
  it('trust off: rotating X-Forwarded-For on a direct connection does not reset the auth rate limit', async () => {
    const statuses: number[] = [];
    // One at a time: the limiter counts them in order.
    for (let i = 1; i <= 4; i++) {
      statuses.push(
        await post('/auth/change-password', `203.0.113.${i}`, {
          currentPassword: PASSWORD,
          newPassword: NEW_PASSWORD,
        }),
      );
    }
    // No session: Better Auth's own 401. /change-password allows 3 per 10 s,
    // and every request lands in one bucket whatever it wrote, so the 4th is
    // 429. Under vitest that bucket is 127.0.0.1 either way (the connection's
    // address, and Better Auth's own test fallback), so this test proves the
    // client's header is gone; the AX_TRUST_PROXY=2 test below proves
    // http-server's address arrives.
    expect(statuses).toEqual([401, 401, 401, 429]);
  });

  it('trust off: rotating other client-IP headers does not reset the auth rate limit either', async () => {
    // better-auth is pinned exactly; this goes red if an upgrade starts
    // reading one of these ahead of the x-forwarded-for auth-better sets,
    // despite the ipAddressHeaders pin.
    const statuses: number[] = [];
    for (let i = 1; i <= 4; i++) {
      statuses.push(
        await statusOf(
          fetch(`http://127.0.0.1:${port}/auth/change-email`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-requested-with': 'ax-admin',
              'x-real-ip': `203.0.113.${i}`,
              'cf-connecting-ip': `198.51.100.${i}`,
              'true-client-ip': `192.0.2.${i}`,
              'x-client-ip': `203.0.113.${i + 10}`,
              forwarded: `for=198.51.100.${i + 10}`,
            },
            body: JSON.stringify({ newEmail: 'someone@example.com' }),
          }),
        ),
      );
    }
    // /change-email allows 3 per 10 s; no session, so Better Auth's 401.
    expect(statuses).toEqual([401, 401, 401, 429]);
  });

  it("behind Google's load balancer (AX_TRUST_PROXY=2), two clients get separate buckets", async () => {
    process.env.AX_TRUST_PROXY = '2';
    // Each header is what the client wrote, then the client's address as the
    // load balancer saw it, then the load balancer's own: the client is the
    // 2nd entry from the right. Both clients wrote the same first entry.
    const clientA = '203.0.113.9, 198.51.100.7, 34.117.0.1';
    const clientB = '203.0.113.9, 198.51.100.8, 34.117.0.1';
    const signIn = (xff: string) => post('/auth/sign-in/social', xff, { provider: 'google', callbackURL: '/' });
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push(await signIn(clientA));
    statuses.push(await signIn(clientB));
    // The inert database has no providers, so Better Auth answers 404
    // (PROVIDER_NOT_FOUND). /sign-in* allows 3 per 10 s: A used its 3, and B
    // has its own bucket.
    expect(statuses).toEqual([404, 404, 404, 429, 404]);
  });
});
