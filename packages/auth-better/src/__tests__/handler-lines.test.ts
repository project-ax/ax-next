import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Kysely } from 'kysely';
// The real class: only 'better-auth' itself is mocked, not its subpaths.
import { APIError } from 'better-auth/api';
import type { AuthBetterDatabase } from '../migrations.js';
import { captureOutput } from './support/capture-output.js';

// ---------------------------------------------------------------------------
// TASK-1053: the lines handler.ts itself writes about a failure carry the
// failure's codes (`faultLogFields`), never the error whole, its message or
// its stack. A message can quote the input it failed on: the rebuild input
// holds client secrets, and a pg message can name a host or user.
//
// The same goes for what Better Auth writes through the two options handler.ts
// hands it, `logger` and `onAPIError`, which are called here straight from the
// options the mock captured. better-auth-lines.test.ts drives them through the
// real Better Auth.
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

/** The value `run` throws, compared by identity. `undefined` when it returns. */
function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (err) {
    return err;
  }
  return undefined;
}

type BuiltOptions = {
  onAPIError?: { onError?: (err: unknown) => unknown };
  logger?: { log?: (level: string, message: unknown, ...args: unknown[]) => void };
};

/**
 * The options handed to betterAuth() by a freshly built handler. Each test
 * asserts its own option is there, so a missing one is an assertion failure in
 * that test alone, never a TypeError in both.
 */
function builtOptions(): BuiltOptions {
  createBetterAuthHandler({ database: stubDb, providers: [] });
  return mock.configs.at(-1) as BuiltOptions;
}

describe('@ax/auth-better: what Better Auth writes through handler.ts (TASK-1053)', () => {
  it('onAPIError.onError rethrows every error unchanged and writes one code-only line for a 5xx APIError', async () => {
    const onError = builtOptions().onAPIError?.onError;
    expect(onError, 'onAPIError.onError').toBeTypeOf('function');
    const cause = Object.assign(new Error('PRIVATE-MESSAGE alice@example.com'), { code: '57P01' });
    const serverError = new APIError('INTERNAL_SERVER_ERROR', {
      code: 'FAILED_TO_GET_SESSION',
      message: 'PRIVATE-MESSAGE alice@example.com',
      cause,
    });
    const clientError = new APIError('BAD_REQUEST', {
      code: 'INVALID_TOKEN',
      message: 'PRIVATE-MESSAGE alice@example.com',
    });
    const plain = Object.assign(new Error('PRIVATE-MESSAGE alice@example.com'), { code: '57P01' });
    const { result, output, betterAuthLines } = await captureOutput(async () =>
      [serverError, clientError, plain].map((err) => thrownBy(() => onError!(err)) === err),
    );
    expect(result).toEqual([true, true, true]);
    expect(betterAuthLines).toEqual([
      {
        via: 'stderr',
        line: '[ax/auth-better] better-auth error {"code":"FAILED_TO_GET_SESSION","causeCode":"57P01","name":"APIError","causeName":"Error"}\n',
      },
    ]);
    for (const text of ['PRIVATE-MESSAGE', 'alice@example.com']) {
      expect(output.join(''), text).not.toContain(text);
    }
  });

  it("onAPIError.onError never writes a prose body.code, and still rethrows an APIError whose body can't be read", async () => {
    const onError = builtOptions().onAPIError?.onError;
    expect(onError, 'onAPIError.onError').toBeTypeOf('function');
    // A body.code that isn't identifier-shaped is dropped, never written.
    const proseCode = new APIError('INTERNAL_SERVER_ERROR', {
      code: 'PRIVATE-MESSAGE alice@example.com',
      message: 'PRIVATE-MESSAGE alice@example.com',
    });
    // Reading its body throws. The line must not throw in its place: the value
    // onError throws decides the answer.
    const unreadable = Object.assign(new Error('PRIVATE-MESSAGE alice@example.com'), {
      name: 'APIError',
      statusCode: 500,
    });
    Object.defineProperty(unreadable, 'body', {
      get() {
        throw new Error('PRIVATE-MESSAGE alice@example.com');
      },
    });
    const { result, output, betterAuthLines } = await captureOutput(async () =>
      [proseCode, unreadable].map((err) => thrownBy(() => onError!(err)) === err),
    );
    expect(result).toEqual([true, true]);
    expect(betterAuthLines.map(({ line }) => line)).toEqual([
      '[ax/auth-better] better-auth error {"name":"APIError"}\n',
      '[ax/auth-better] better-auth error {"name":"APIError"}\n',
    ]);
    for (const text of ['PRIVATE-MESSAGE', 'alice@example.com']) {
      expect(output.join(''), text).not.toContain(text);
    }
  });

  it("logger.log writes the level and an Error's codes, never the message or another argument", async () => {
    const log = builtOptions().logger?.log;
    expect(log, 'logger.log').toBeTypeOf('function');
    const { output, betterAuthLines } = await captureOutput(async () => {
      log!('error', 'Invalid callbackURL: https://evil.example/?email=alice@example.com');
      log!('warn', 'OAuth provider not found', { providerId: 'PRIVATE-MESSAGE' });
      log!(
        'error',
        'Failed to parse state',
        Object.assign(new Error('PRIVATE-MESSAGE alice@example.com'), {
          code: 'state_mismatch',
          details: { state: '<STATE-MARKER>' },
        }),
      );
      // Better Auth sometimes passes the Error as the message itself.
      log!('error', Object.assign(new Error('PRIVATE-MESSAGE alice@example.com'), { code: 'ECONNRESET' }));
    });
    expect(betterAuthLines.map(({ line }) => line)).toEqual([
      '[ax/auth-better] better-auth error {}\n',
      '[ax/auth-better] better-auth warn {}\n',
      '[ax/auth-better] better-auth error {"code":"state_mismatch","name":"Error"}\n',
      '[ax/auth-better] better-auth error {"code":"ECONNRESET","name":"Error"}\n',
    ]);
    for (const text of ['PRIVATE-MESSAGE', 'alice@example.com', 'evil.example', 'STATE-MARKER']) {
      expect(output.join(''), text).not.toContain(text);
    }
  });
});
