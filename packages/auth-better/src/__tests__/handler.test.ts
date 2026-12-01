import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import type { Kysely } from 'kysely';
import { createBetterAuthHandler, type HandlerHandle } from '../handler.js';
import type { AuthBetterDatabase } from '../migrations.js';

// We pass a stub Kysely; better-auth doesn't actually call the DB during
// handler construction (it lazily uses the adapter at request time), which
// is what makes this a unit test — no testcontainer required.
const stubDb = {} as Kysely<AuthBetterDatabase>;

describe('better-auth handler wrapper', () => {
  let handle: HandlerHandle;

  beforeEach(() => {
    handle = createBetterAuthHandler({ database: stubDb, providers: [] });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns a current handler that is a function', () => {
    expect(typeof handle.current()).toBe('function');
  });

  it('rebuild() produces a different instance reference', () => {
    const before = handle.current();
    handle.rebuild({
      database: stubDb,
      providers: [{ kind: 'google', clientId: 'x', clientSecret: 'y' }],
    });
    const after = handle.current();
    expect(after).not.toBe(before);
  });

  it('rebuild() does not throw on a syntactically-valid-but-bogus secret', () => {
    expect(() =>
      handle.rebuild({
        database: stubDb,
        providers: [
          {
            kind: 'google',
            clientId: 'x',
            clientSecret: 'definitely-not-a-real-google-secret',
          },
        ],
      }),
    ).not.toThrow();
  });

  // FU-2: trustedOrigins is configurable. Two smoke checks: the explicit
  // path (a concrete allow-list builds without throwing) and the default
  // path (omitting the field still works — backwards-compatible). The
  // structural assertion that better-auth received the expected value is
  // covered by `trusted-origins.test.ts`, which mocks the betterAuth import
  // module-globally; that mock would replace the real better-auth these
  // smoke tests build, so the assertions live in two files.
  it('builds with an explicit trustedOrigins list', () => {
    expect(() =>
      createBetterAuthHandler({
        database: stubDb,
        providers: [],
        trustedOrigins: ['https://ax.example.com'],
      }),
    ).not.toThrow();
  });

  it('builds without a trustedOrigins field (legacy default)', () => {
    expect(() =>
      createBetterAuthHandler({ database: stubDb, providers: [] }),
    ).not.toThrow();
  });
});
