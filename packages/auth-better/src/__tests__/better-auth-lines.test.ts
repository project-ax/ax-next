import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type QueryResult,
} from 'kysely';
import { createTestHarness, type TestHarness } from '@ax/test-harness';
import { createHttpServerPlugin } from '@ax/http-server';
import { captureOutput } from './support/capture-output.js';

// ---------------------------------------------------------------------------
// TASK-1053: what the REAL Better Auth writes about a failure reaches our log
// as codes only. Its router, its logger and better-call are all under test:
// handler.ts's `logger` and `onAPIError` options are the only things standing
// between a request's own text and the log.
//
// - An endpoint that throws something other than an APIError: without
//   `onAPIError`, Better Auth's logger writes the error whole and better-call
//   writes it again after `# SERVER_ERROR:`.
// - A failed OAuth callback: without `logger`, Better Auth writes the
//   StateError whole, and its `details.state` is the request's own state.
//   Anyone can do that: an unknown state is enough.
//
// No Docker. The one thing changed is `advanced.database.validateSchema`,
// turned off: with no Postgres, the runtime schema check fails every request
// on the inert DummyDriver first (malformed-host-rate-limit.test.ts gives the
// same reason). The driver can be armed to throw an error that quotes its
// query's parameters, which is how an endpoint's own failure is made here: the
// request's reset token is among them.
//
// Its own file because of the module mock. Soft assertions, so a red run shows
// every part that broke: the answer, each line, and which marker leaked.
// ---------------------------------------------------------------------------

const { db } = vi.hoisted(() => ({ db: { armed: false } }));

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

// Markers, not secrets: nothing here signs anyone in.
const TOKEN = '<TOKEN-MARKER>';
const STATE = '<STATE-MARKER>';
// Long enough for Better Auth's password-length checks, so the endpoint
// reaches the database. Password sign-in is off.
const NEW_PASSWORD = 'horsebatterystaple';

/** kysely's inert driver. Armed, every query fails quoting its own parameters. */
class ArmedDriver extends DummyDriver {
  override async acquireConnection(): Promise<DatabaseConnection> {
    const inner = await super.acquireConnection();
    return {
      executeQuery: async <R>(compiled: CompiledQuery): Promise<QueryResult<R>> => {
        if (db.armed) {
          throw Object.assign(new Error(`PRIVATE-MESSAGE ${JSON.stringify(compiled.parameters)}`), {
            code: '57P01',
          });
        }
        return inner.executeQuery<R>(compiled);
      },
      streamQuery: <R>(compiled: CompiledQuery, chunkSize?: number) =>
        inner.streamQuery<R>(compiled, chunkSize),
    };
  }
}

const ORIGINAL_ALLOW_NO_ORIGINS = process.env.AX_HTTP_ALLOW_NO_ORIGINS;
const ORIGINAL_TRUST_PROXY = process.env.AX_TRUST_PROXY;
let harness: TestHarness | undefined;
let baseUrl: string;

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeAll(async () => {
  process.env.AX_HTTP_ALLOW_NO_ORIGINS = '1';
  delete process.env.AX_TRUST_PROXY;
  const inertDb = new Kysely<unknown>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new ArmedDriver(),
      createIntrospector: (k) => new PostgresIntrospector(k),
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
  baseUrl = `http://127.0.0.1:${http.boundPort()}`;
});

afterAll(async () => {
  await harness?.close({ onError: () => {} });
  restoreEnv('AX_HTTP_ALLOW_NO_ORIGINS', ORIGINAL_ALLOW_NO_ORIGINS);
  restoreEnv('AX_TRUST_PROXY', ORIGINAL_TRUST_PROXY);
});

describe('@ax/auth-better: the real Better Auth writes codes only (TASK-1053)', () => {
  it("an endpoint's own failure is answered 500 by our catch with one code-only line, never the token or better-call's whole error", async () => {
    const { result, output, authLines, betterAuthLines } = await captureOutput(async () => {
      db.armed = true;
      try {
        const res = await fetch(`${baseUrl}/auth/reset-password`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-requested-with': 'ax-admin' },
          body: JSON.stringify({ newPassword: NEW_PASSWORD, token: TOKEN }),
        });
        return { status: res.status, body: await res.text() };
      } finally {
        db.armed = false;
      }
    });
    expect.soft(result).toEqual({ status: 500, body: '{"error":"auth-handler-failed"}' });
    expect.soft(authLines).toEqual([
      {
        via: 'stderr',
        line: '[ax/auth-better] handler error on POST /auth/* {"code":"57P01","name":"Error"}\n',
      },
    ]);
    expect.soft(betterAuthLines).toEqual([]);
    for (const text of ['TOKEN-MARKER', 'PRIVATE-MESSAGE', '# SERVER_ERROR']) {
      expect.soft(output.join(''), text).not.toContain(text);
    }
  });

  it("a failed OAuth callback's state never reaches the log: one code-only line, the same redirect", async () => {
    const { result, output, authLines, betterAuthLines } = await captureOutput(async () => {
      const res = await fetch(
        `${baseUrl}/auth/callback/google?state=${encodeURIComponent(STATE)}&code=marker-code`,
        { redirect: 'manual' },
      );
      await res.arrayBuffer();
      return { status: res.status, location: res.headers.get('location') };
    });
    expect.soft(result.status).toBe(302);
    expect.soft(result.location).toMatch(/\/auth\/error\?error=state_mismatch$/);
    expect.soft(authLines).toEqual([]);
    expect.soft(betterAuthLines).toEqual([
      {
        via: 'stderr',
        line: '[ax/auth-better] better-auth error {"code":"state_mismatch","name":"BetterAuthError"}\n',
      },
    ]);
    expect.soft(output.join(''), 'STATE-MARKER').not.toContain('STATE-MARKER');
  });
});
