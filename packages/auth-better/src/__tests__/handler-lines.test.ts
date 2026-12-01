import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Kysely } from 'kysely';
import type { AuthBetterDatabase } from '../migrations.js';
import { captureOutput } from './support/capture-output.js';

// ---------------------------------------------------------------------------
// TASK-1053: the lines handler.ts itself writes about a failure carry the
// failure's codes (`faultLogFields`), never the error whole, its message or
// its stack. A message can quote the input it failed on: the rebuild input
// holds client secrets, and a pg message can name a host or user.
//
// No Docker: better-auth is mocked, so nothing touches a database. This is its
// own file because the module mock would break the files that use the real
// better-auth (trusted-origins.test.ts says the same).
// ---------------------------------------------------------------------------

const { mock } = vi.hoisted(() => ({
  mock: {
    /** Every options object handed to betterAuth(), in call order. */
    configs: [] as Array<Record<string, unknown>>,
    /** Thrown by the next betterAuth() call, then cleared. */
    buildError: undefined as unknown,
    /** The next instance's $context, then cleared. Promise.resolve({}) when unset. */
    context: undefined as Promise<unknown> | undefined,
  },
}));

vi.mock('better-auth', () => ({
  betterAuth: (cfg: Record<string, unknown>) => {
    mock.configs.push(cfg);
    if (mock.buildError !== undefined) {
      const err = mock.buildError;
      mock.buildError = undefined;
      throw err;
    }
    const context = mock.context ?? Promise.resolve({});
    mock.context = undefined;
    return {
      handler: async () => new Response(null, { status: 200 }),
      $context: context,
    };
  },
}));

// Import AFTER vi.mock so handler.ts builds with the mock.
const { createBetterAuthHandler } = await import('../handler.js');
const stubDb = {} as Kysely<AuthBetterDatabase>;

beforeEach(() => {
  mock.configs.length = 0;
  mock.buildError = undefined;
  mock.context = undefined;
});

describe('@ax/auth-better: handler.ts writes codes, never the error (TASK-1053)', () => {
  it('a failed rebuild keeps the old instance and logs its codes, never its message', async () => {
    const handle = createBetterAuthHandler({ database: stubDb, providers: [] });
    const before = handle.current();
    mock.buildError = Object.assign(new Error('PRIVATE-MESSAGE alice@example.com'), {
      code: 'ECONNREFUSED',
    });
    const { output, authLines } = await captureOutput(async () => {
      handle.rebuild({ database: stubDb, providers: [] });
    });
    expect(handle.current()).toBe(before);
    expect(authLines).toEqual([
      {
        via: 'stderr',
        line: '[ax/auth-better] handler rebuild failed; keeping previous instance {"code":"ECONNREFUSED","name":"Error"}\n',
      },
    ]);
    for (const text of ['PRIVATE-MESSAGE', 'alice@example.com']) {
      expect(output.join(''), text).not.toContain(text);
    }
  });

  it('a deferred adapter-init failure logs its codes, never its message', async () => {
    const failure = Object.assign(new Error('PRIVATE-MESSAGE alice@example.com'), {
      code: '57P01',
    });
    const { output, authLines } = await captureOutput(async () => {
      // Rejected here, inside the run: build() attaches its .catch in this same tick.
      mock.context = Promise.reject(failure);
      const handle = createBetterAuthHandler({ database: stubDb, providers: [] });
      await expect(handle.ready()).rejects.toBe(failure);
    });
    expect(authLines).toEqual([
      {
        via: 'stderr',
        line: '[ax/auth-better] adapter init deferred failure {"code":"57P01","name":"Error"}\n',
      },
    ]);
    for (const text of ['PRIVATE-MESSAGE', 'alice@example.com']) {
      expect(output.join(''), text).not.toContain(text);
    }
  });
});
