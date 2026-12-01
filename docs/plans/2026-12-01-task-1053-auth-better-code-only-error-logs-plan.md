# TASK-1053: auth-better and Better Auth log a failure's codes, never the whole error — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every line auth-better writes about a failure, and every line Better Auth writes through it, carries the failure's codes. Never its message, its stack or a field from the request.

**Architecture:** `handler.ts`'s two `console.error(…, err)` calls become TASK-1047-shaped stderr lines built from `faultLogFields(err)`. `handler.ts` also hands Better Auth two options. `logger.log` turns each Better Auth log call into `[ax/auth-better] better-auth <level> {codes}`, using the codes of the first Error among its message and arguments. `onAPIError.onError` always rethrows. better-call answers a rethrown APIError itself, exactly as today, and anything else leaves `auth.handler` for `forwardToBetterAuth`'s existing code-only catch, so better-call's `console.error('# SERVER_ERROR: ', error)` never runs. A 5xx APIError gets one code-only line first.

**Tech Stack:** TypeScript, vitest 5, better-auth 1.7.7 and better-call 1.4.0 (pinned), `@ax/core` (`faultLogFields`), kysely 0.28.17 (`DummyDriver`), `@ax/http-server` and `@ax/test-harness` (declared devDeps).

**Spec:** the card, condensed below, and `.claude/memory/decisions/2026-12-01-TASK-1053.md`, which holds each decision with its rationale and the alternatives turned down.

## Spec

The card asks for:

- `handler.ts`'s two `console.error` calls each become one code-only line (`faultLogFields`).
- Better Auth's `logger` (and `onAPIError` if needed) is configured so its internal errors reach our log as codes, never as whole objects or messages.
- Acceptance: a test for each path, where an error whose message carries a marker logs a line without it. Each test is red before its fix. Run the security-checklist skill.

Planning settled this (decisions rows in brackets):

1. The premise holds, checked at 84eef21ae. The calls are at `handler.ts:139-142` (rebuild failed) and `:407` (adapter init deferred failure). [row 1]
2. `logger` alone can't close the router leak. When an endpoint throws something that isn't an APIError, Better Auth's router `onError` returns, and better-call then writes `console.error('# SERVER_ERROR: ', error)` whatever the logger (`better-call/dist/router.mjs:84-97`). Only a rethrow from `onAPIError.onError` skips it. [rows 1, 3]
3. MEASURED with a probe on the real better-auth over a `DummyDriver` Kysely, default options:
   - `POST /auth/reset-password` whose query fails with an error quoting its parameters: Better Auth's logger writes the error whole, then better-call writes `# SERVER_ERROR:` and the error whole. Both carry the request's reset token, and the client gets a 500 with an empty body.
   - `GET /auth/callback/google?state=<STATE-MARKER>&code=x`: a 302 to `/auth/error?error=state_mismatch`, and the logger writes `Failed to parse state` with a `StateError` whose `details.state` is the request's state (`better-auth/dist/oauth2/state.mjs:50-54`, `dist/state.mjs:122-127`). Nothing has to fail: any unknown state does it, so anyone can put a string in our log today.
   - With the planned options, the first rejects out of `auth.handler` with the original error and nothing is written. The second writes one line: `{"code":"state_mismatch","name":"BetterAuthError"}`. [row 1]
4. Better Auth's message can't be written either. It interpolates request fields (`Invalid callbackURL: ${url}`, `Invalid origin: ${origin}`: `better-auth/dist/api/middlewares/origin-check.mjs:56,78,114`). So a line is the level plus the codes of the first Error, and a call with no Error writes `{}`. [row 2]
5. An APIError is recognized by `name === 'APIError'`, better-call's own fallback, so product code imports nothing from `better-auth/api`. [row 4]
6. Behavior change: an endpoint failure that isn't an APIError answers 500 `{"error":"auth-handler-failed"}` (today: 500, empty body) and issues no session cookie. [row 5]
7. Rule 5. `handler.ts:135-138` says no one calls `rebuild()` yet. `plugin.ts:146-157` says the provider CRUD routes that fire `auth:providers-changed` are deferred, leaving a half-wired window. Both are false: `plugin.ts:1195/1217/1230` fire it on every provider change. Those lines made the whole-error rebuild line look harmless, and Task 1 rewrites them. `plugin.ts:1026-1030` ("an endpoint's own error never lands here") becomes false by design, and Task 2 rewrites it, along with `handler.ts:219-222`'s quote of a Better Auth warning. [row 7]
8. `handler.test.ts:51-81` never tests what it claims. MEASURED: `betterAuth` doesn't throw synchronously on `database: 0` (its `$context` rejects instead), so the test always takes its permissive branch. It also spies a `console.error` that handler.ts will no longer call. Task 1 deletes it, and its new rebuild test replaces it. [row 8]
9. All new tests are Docker-free. [row 9]
10. Not here, returned as follow-ups: `@better-auth/core`'s adapter factory `console.error(error)` on a failed fallback-join query (no option reaches it, and the text is a database error, not request text); `rebuild()` keeping the old instance only on a synchronous throw; the kernel's line when `init()` fails on `ready()`; TASK-1047's open follow-ups. [row 10]

## Global Constraints

- Edit only `packages/auth-better/`.
- The exact lines, each one `process.stderr.write`:
  - `` `[ax/auth-better] handler rebuild failed; keeping previous instance ${JSON.stringify(faultLogFields(err))}\n` ``
  - `` `[ax/auth-better] adapter init deferred failure ${JSON.stringify(faultLogFields(err))}\n` ``
  - `` `[ax/auth-better] better-auth ${level} ${JSON.stringify(betterAuthFaultFields(values))}\n` `` (Task 2)
- No line carries `err`, `String(err)`, `err.message`, `err.stack`, Better Auth's `message` argument, any argument that isn't an Error, an error's `details`, or `body.message`.
- APIError answers don't change (status, body, headers). Redirects (`FOUND`) never reach `onError`: Better Auth returns before calling it.
- `onAPIError.onError` is synchronous and always ends in `throw err`, with the value it was given. Don't set `onAPIError.throw`, `onAPIError.errorURL`, `logger.level` or `logger.disabled`.
- No new dependency. Product code adds only `faultLogFields` and `type FaultLogFields` from `@ax/core`, and imports nothing from `better-auth/api`. Tests may import `APIError` from `better-auth/api` (a subpath of the declared `better-auth`).
- No hook change (no boundary review), no migration.
- `packages/auth-better` keeps `src/__tests__/**` out of tsc. Lint with `pnpm exec eslint packages/auth-better/src`.
- The two new test files need no Docker. The rest of the auth-better suite starts Postgres testcontainers, so set `DOCKER_HOST` explicitly (CLAUDE.md).
- Save each new test's red output for the PR body (card acceptance, Bug Fix Policy).
- gitleaks scans `docs/` and PR bodies, and only test files are allowlisted. Never write a token-, state- or password-shaped fixture value outside a test file. This plan writes `<TOKEN-MARKER>` and `<STATE-MARKER>`, which also work as literal markers in the tests (TASK-1047 mistakes shard).
- Memory rows go only to `.claude/memory/<kind>/2026-12-01-TASK-1053.md` shards.

## Review Focus

1. **A Better Auth log message that quotes the request** (`Invalid callbackURL: <a URL carrying an email>`). No part of the message reaches the line. Pinned by Task 2's `logger.log` test.
2. **A Better Auth error that carries the request in a property, not its message** (a failed OAuth callback's `StateError.details.state`, which anyone can trigger today). Pinned by Task 2's real callback test.
3. **An endpoint that throws something other than an APIError, quoting the request** (a database error echoing the reset token). The client gets 500 `{"error":"auth-handler-failed"}`, the log gets one code-only line, and `# SERVER_ERROR` never appears. Pinned by Task 2's real reset-password test.
4. **A 5xx APIError whose message, body or cause carries request text, next to a 4xx and a plain Error.** All three are rethrown unchanged. Only the 5xx writes a line, and that line holds its body code and codes. Pinned by Task 2's `onAPIError.onError` test.
5. **A construction failure whose message quotes its input.** The rebuild input carries client secrets, and a pg message can name a host and user. Pinned by Task 1's two tests.

Known and not handled here: decisions row 10.

## File map

| File | Change | Task |
|---|---|---|
| `packages/auth-better/src/handler.ts` | `faultLogFields` import; rebuild catch line and comment; `$context.catch` line | 1 |
| `packages/auth-better/src/plugin.ts:145-157` | stale header ("deferred to 1.5", "half-wired window") replaced | 1 |
| `packages/auth-better/src/__tests__/handler-lines.test.ts` | new, mocked better-auth: rebuild and deferred-init tests | 1 |
| `packages/auth-better/src/__tests__/handler.test.ts:51-89` | vacuous rebuild test deleted, comment fixed | 1 |
| `packages/auth-better/src/__tests__/trusted-origins.test.ts:13-16` | comment fixed | 1 |
| `packages/auth-better/src/handler.ts` | Better Auth `logger` and `onAPIError` options, module-private helpers, baseURL comment | 2 |
| `packages/auth-better/src/plugin.ts:1026-1037` | catch comment (rule 5) | 2 |
| `packages/auth-better/src/__tests__/support/capture-output.ts` | `betterAuthLines` split out of `authLines` | 2 |
| `packages/auth-better/src/__tests__/handler-lines.test.ts` | adds the `onAPIError.onError` and `logger.log` tests | 2 |
| `packages/auth-better/src/__tests__/better-auth-lines.test.ts` | new, real Better Auth: reset-password and callback tests | 2 |

---

### Task 1: handler.ts's own two lines carry codes only [tier: integration]

The branch's security-checklist note (Task 2 Step 9) covers these lines too.

**Files:**
- Create: `packages/auth-better/src/__tests__/handler-lines.test.ts`
- Modify: `packages/auth-better/src/handler.ts` (imports `:1-6`, rebuild catch `:132-143`, `$context.catch` `:406-408`)
- Modify: `packages/auth-better/src/plugin.ts:145-157`
- Modify: `packages/auth-better/src/__tests__/handler.test.ts:51-81`, `:83-89`
- Modify: `packages/auth-better/src/__tests__/trusted-origins.test.ts:13-16`

**Interfaces:**
- Consumes: `faultLogFields(err: unknown): FaultLogFields` from `@ax/core`. `captureOutput(run)` from `./support/capture-output.js`, which returns `{ result, output, authLines }` (Task 2 adds `betterAuthLines`).
- Produces: `handler-lines.test.ts` with this hoisted mock, which Task 2 extends:

```ts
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
  // Pushes cfg. If buildError is set: clears it and throws it. Otherwise returns
  // { handler: async () => new Response(null, { status: 200 }), $context } with
  // $context = mock.context ?? Promise.resolve({}), and clears mock.context.
  betterAuth: (cfg: Record<string, unknown>) => { /* as above */ },
}));

// Import AFTER vi.mock so handler.ts builds with the mock.
const { createBetterAuthHandler } = await import('../handler.js');
const stubDb = {} as Kysely<AuthBetterDatabase>;
// beforeEach: empty configs, clear buildError and context.
```

- [ ] **Step 1: Write the failing tests.** The header comment says: TASK-1053; what is pinned; Docker-free because better-auth is mocked; its own file because the module mock would break the files that use the real one.

```ts
describe('@ax/auth-better: handler.ts writes codes, never the error (TASK-1053)', () => {
  it('a failed rebuild keeps the old instance and logs its codes, never its message', async () => {
    const handle = createBetterAuthHandler({ database: stubDb, providers: [] });
    const before = handle.current();
    mock.buildError = Object.assign(new Error('PRIVATE-MESSAGE alice@example.com'), { code: 'ECONNREFUSED' });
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
    const failure = Object.assign(new Error('PRIVATE-MESSAGE alice@example.com'), { code: '57P01' });
    const { output, authLines } = await captureOutput(async () => {
      // Rejected here, inside the run: build() attaches its .catch in this same tick.
      mock.context = Promise.reject(failure);
      const handle = createBetterAuthHandler({ database: stubDb, providers: [] });
      await expect(handle.ready()).rejects.toBe(failure);
    });
    expect(authLines).toEqual([
      { via: 'stderr', line: '[ax/auth-better] adapter init deferred failure {"code":"57P01","name":"Error"}\n' },
    ]);
    for (const text of ['PRIVATE-MESSAGE', 'alice@example.com']) {
      expect(output.join(''), text).not.toContain(text);
    }
  });
});
```

- [ ] **Step 2: Run it red against the unfixed handler.ts.** The background `pnpm build` must have finished, because `@ax/core` resolves through `dist`.

Run: `pnpm --filter @ax/auth-better exec vitest run src/__tests__/handler-lines.test.ts`
Expected: both FAIL on assertions. `authLines` is `[]`, and the output holds `PRIVATE-MESSAGE` (today's `console.error` prints the error whole, and the capture's console spy records it). An import or boot error isn't red: fix the test first. Save the output for the PR body.

- [ ] **Step 3: Implement in `handler.ts`.**
  - Add `import { faultLogFields } from '@ax/core';`.
  - Rebuild catch: write the Global Constraints rebuild line. Replace the comment above it (the rule 5 fix). It must say: the admin provider CRUD routes fire `auth:providers-changed` on every change (plugin.ts section 7), so this runs in production; the CRUD call still answers success (`bus.fire` never propagates a subscriber's error), so this line is the only sign of the failure; it carries codes only, never the message or stack, because the input carries client secrets and a message can quote its input (TASK-1053). Drop "Phase 1.5 will surface this" and "no one is calling rebuild()".
  - `$context.catch`: write the Global Constraints adapter-init line. Keep the comment block above it, and add one clause: codes only, because a pg message can name a host or user (TASK-1053).

- [ ] **Step 4: Fix the stale prose and the vacuous test.**
  - `plugin.ts:145-157`: keep the bullet `auth:providers-changed subscriber rebuilds the handler in place` and extend it with `; the admin provider CRUD routes (section 7) fire it on every change`. Delete the "What's deferred to 1.5" list and the "Half-wired window" paragraph (`:146-157`), keeping the closing `// ---` rule.
  - `handler.test.ts`: delete the test at `:51-81` ('rebuild() preserves the prior instance if construction throws'). Rewrite the end of the comment at `:83-89`: the structural assertion lives in `trusted-origins.test.ts` because its module mock would replace the real better-auth these smoke tests build. Keep the `vi` import if `afterEach` still uses it.
  - `trusted-origins.test.ts:13-16`: the same reason, from the other side: the module mock would replace the real better-auth that `handler.test.ts` builds.

- [ ] **Step 5: Run green.** Step 2's command: 2 passed. Then `pnpm --filter @ax/auth-better exec vitest run src/__tests__/handler.test.ts src/__tests__/trusted-origins.test.ts`: all pass.

- [ ] **Step 6: Lint.** `pnpm exec eslint packages/auth-better/src`: exit 0.

- [ ] **Step 7: Commit.**

```bash
git add packages/auth-better/src/handler.ts packages/auth-better/src/plugin.ts \
  packages/auth-better/src/__tests__/handler-lines.test.ts \
  packages/auth-better/src/__tests__/handler.test.ts \
  packages/auth-better/src/__tests__/trusted-origins.test.ts
git commit -m "[TASK-1053] auth-better's rebuild and adapter-init lines carry the failure's codes, never the error"
```

---

### Task 2: Better Auth's logger and router write codes only [tier: sensitive]

Needs the **security-checklist** skill (Step 9): untrusted, request-derived text reaching a log through a dependency's error handling.

**Files:**
- Modify: `packages/auth-better/src/handler.ts` (module-private helpers after `refuseMalformedHost`; two options in `betterAuth({…})` after `plugins: [refuseMalformedHost]`; the baseURL comment at `:219-222` as of Task 1's start)
- Modify: `packages/auth-better/src/plugin.ts:1026-1037` (catch comment)
- Modify: `packages/auth-better/src/__tests__/support/capture-output.ts`
- Modify: `packages/auth-better/src/__tests__/handler-lines.test.ts`
- Create: `packages/auth-better/src/__tests__/better-auth-lines.test.ts`

**Interfaces:**
- Consumes: Task 1's `handler-lines.test.ts` mock (`mock.configs`, `stubDb`, `createBetterAuthHandler`). `faultLogFields` and `type FaultLogFields` from `@ax/core`.
- Produces, all module-private in `handler.ts` (tests reach them only through the options the mock captures):
  - `betterAuthFaultFields(values: readonly unknown[]): FaultLogFields`: the first `instanceof Error` value in `values`, or `{}` when there is none. When that error's `name` is `'APIError'` and its `body.code` matches `/^[A-Za-z][A-Za-z0-9_]{0,63}$/`, `code` comes first, then `...faultLogFields(err)`. Never throws: guard the `body.code` read the way `faultLogFields` guards its own.
  - `writeBetterAuthLine(level: string, values: readonly unknown[]): void`: writes the Global Constraints `better-auth` line.
  - The options: `logger: { log: (level, message, ...args) => writeBetterAuthLine(level, [message, ...args]) }`, and `onAPIError: { onError(err: unknown): never }`. `onError` first writes `writeBetterAuthLine('error', [err])` when `err` is an `Error` named `'APIError'` with a numeric `statusCode >= 500`. Then, always, `throw err`.
  - `capture-output.ts`: `Captured.betterAuthLines: Array<{ via: 'stderr' | 'stdout' | 'console'; line: string }>`, holding the lines that start `'[ax/auth-better] better-auth '`. Those lines are no longer in `authLines`; `output` still holds every write.

- [ ] **Step 1: Split the capture.** In `capture-output.ts`, add `betterAuthLines` as above. A write starting `'[ax/auth-better] better-auth '` goes to `betterAuthLines`; any other write starting `'[ax/auth-better]'` goes to `authLines`, as before. Update both doc comments: `authLines` is auth-better's own lines; `betterAuthLines` is what Better Auth wrote through handler.ts's logger. Why: a rebuild's Better Auth warning is written after `betterAuth()` returns, so it can land in `hot-reload.test.ts:430`'s exact `authLines` assertion, depending on timing (decisions row 9).

- [ ] **Step 2: Add the failing unit tests to `handler-lines.test.ts`.** If importing `better-auth/api` fails under the file's `vi.mock('better-auth')`, build the three errors by hand instead: `Object.assign(new Error(message, { cause }), { name: 'APIError', status, statusCode, body: { code, message } })`.

```ts
import { APIError } from 'better-auth/api'; // the real class: only 'better-auth' itself is mocked

/** The value `run` throws, compared by identity. */
function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (err) {
    return err;
  }
  return undefined;
}

/** The logger and onAPIError options of a freshly built handler. */
function builtOptions() {
  createBetterAuthHandler({ database: stubDb, providers: [] });
  const cfg = mock.configs.at(-1)!;
  return {
    onError: (cfg['onAPIError'] as { onError: (err: unknown) => unknown }).onError,
    log: (cfg['logger'] as { log: (level: string, message: unknown, ...args: unknown[]) => void }).log,
  };
}

describe('@ax/auth-better: what Better Auth writes through handler.ts (TASK-1053)', () => {
  it('onAPIError.onError rethrows every error unchanged and writes one code-only line for a 5xx APIError', async () => {
    const { onError } = builtOptions();
    const cause = Object.assign(new Error('PRIVATE-MESSAGE alice@example.com'), { code: '57P01' });
    const serverError = new APIError('INTERNAL_SERVER_ERROR', {
      code: 'FAILED_TO_GET_SESSION',
      message: 'PRIVATE-MESSAGE alice@example.com',
      cause,
    });
    const clientError = new APIError('BAD_REQUEST', { code: 'INVALID_TOKEN', message: 'PRIVATE-MESSAGE alice@example.com' });
    const plain = Object.assign(new Error('PRIVATE-MESSAGE alice@example.com'), { code: '57P01' });
    const { result, output, betterAuthLines } = await captureOutput(async () =>
      [serverError, clientError, plain].map((err) => thrownBy(() => onError(err)) === err),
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

  it("logger.log writes the level and an Error's codes, never the message or another argument", async () => {
    const { log } = builtOptions();
    const { output, betterAuthLines } = await captureOutput(async () => {
      log('error', 'Invalid callbackURL: https://evil.example/?email=alice@example.com');
      log('warn', 'OAuth provider not found', { providerId: 'PRIVATE-MESSAGE' });
      log(
        'error',
        'Failed to parse state',
        Object.assign(new Error('PRIVATE-MESSAGE alice@example.com'), {
          code: 'state_mismatch',
          details: { state: '<STATE-MARKER>' },
        }),
      );
      // Better Auth sometimes passes the Error as the message itself.
      log('error', Object.assign(new Error('PRIVATE-MESSAGE alice@example.com'), { code: 'ECONNRESET' }));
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
```

- [ ] **Step 3: Write the failing real-stack tests in `better-auth-lines.test.ts`.** Header comment: TASK-1053; this is the REAL Better Auth, so its router, its logger and better-call are under test; Docker-free, with `validateSchema` turned off because with no Postgres the runtime schema check fails every request first (the reason `malformed-host-rate-limit.test.ts` gives); the driver can be armed to throw an error that quotes its query's parameters, which is how an endpoint's own failure is made, the request's token among them; its own file because of the module mock.

Scaffolding, copied from `malformed-host-rate-limit.test.ts` (imports `:1-15`, the module wrapper `:68-102`, the driver `:112-126`, setup and teardown `:128-176`) without the barrier, the query log and `requestWithHost`:
- `const { db } = vi.hoisted(() => ({ db: { armed: false } }));`
- `vi.mock('better-auth', async (importOriginal) => …)`: spread `actual`, and wrap `betterAuth` so it passes `{ ...o, advanced: { ...o.advanced, database: { ...o.advanced?.database, validateSchema: false } } }`. Nothing else changes, so handler.ts's `logger` and `onAPIError` reach the real Better Auth.
- `class ArmedDriver extends DummyDriver`: its `acquireConnection()` wraps the inner connection. `executeQuery` throws `Object.assign(new Error(`PRIVATE-MESSAGE ${JSON.stringify(compiled.parameters)}`), { code: '57P01' })` while `db.armed`, and otherwise delegates. `streamQuery` delegates.
- `beforeAll` and `afterAll` as in that file (`AX_HTTP_ALLOW_NO_ORIGINS=1`, `AX_TRUST_PROXY` unset, the two `credentials:envelope-*` stubs, `createHttpServerPlugin` on port 0, `createAuthBetterPlugin()`), with `ArmedDriver` in the Kysely dialect. `baseUrl = http://127.0.0.1:${http.boundPort()}`.
- `TOKEN = '<TOKEN-MARKER>'`, `STATE = '<STATE-MARKER>'`. `NEW_PASSWORD`: any 8- to 128-character fixture (reuse the one in `malformed-host-rate-limit.test.ts`), so the password-length checks pass and the endpoint reaches the database.

```ts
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
    expect(result).toEqual({ status: 500, body: '{"error":"auth-handler-failed"}' });
    expect(authLines).toEqual([
      { via: 'stderr', line: '[ax/auth-better] handler error on POST /auth/* {"code":"57P01","name":"Error"}\n' },
    ]);
    expect(betterAuthLines).toEqual([]);
    for (const text of ['TOKEN-MARKER', 'PRIVATE-MESSAGE', '# SERVER_ERROR']) {
      expect(output.join(''), text).not.toContain(text);
    }
  });

  it("a failed OAuth callback's state never reaches the log: one code-only line, the same redirect", async () => {
    const { result, output, authLines, betterAuthLines } = await captureOutput(async () => {
      const res = await fetch(`${baseUrl}/auth/callback/google?state=${encodeURIComponent(STATE)}&code=marker-code`, {
        redirect: 'manual',
      });
      await res.arrayBuffer();
      return { status: res.status, location: res.headers.get('location') };
    });
    expect(result.status).toBe(302);
    expect(result.location).toMatch(/\/auth\/error\?error=state_mismatch$/);
    expect(authLines).toEqual([]);
    expect(betterAuthLines).toEqual([
      { via: 'stderr', line: '[ax/auth-better] better-auth error {"code":"state_mismatch","name":"BetterAuthError"}\n' },
    ]);
    expect(output.join('')).not.toContain('STATE-MARKER');
  });
});
```

- [ ] **Step 4: Run all four red against handler.ts as Task 1 left it.**

Run: `pnpm --filter @ax/auth-better exec vitest run src/__tests__/handler-lines.test.ts src/__tests__/better-auth-lines.test.ts`
Expected: Task 1's 2 pass, and the 4 new tests fail. The two unit tests fail with a TypeError, because `cfg.onAPIError` and `cfg.logger` don't exist yet (that absence is what they test). The reset-password test fails on `result` (500 with an empty body) and `authLines` (`[]`), and its output holds `TOKEN-MARKER` and `# SERVER_ERROR`. The callback test fails on `betterAuthLines` (`[]`), and its output holds `STATE-MARKER`. A harness or boot error isn't red: fix the test first. Save the output for the PR body.

- [ ] **Step 5: Implement in `handler.ts`.** Add the helpers and the two options from Interfaces. The comment above the options must say:
  - `logger`: Better Auth's messages can quote the request (`Invalid callbackURL: ${url}`), and its errors can carry request fields as properties (a failed callback's `StateError.details.state`). So a line is the level plus an Error's codes, and `{}` when there is no Error. No `level`: the default threshold, warn, is the one wanted.
  - `onAPIError`: it runs for every endpoint error except a redirect, in place of Better Auth's default logging (the router's `onError` in `better-auth/dist/api/index.mjs`). Better Auth calls it without awaiting, so it stays synchronous. It always rethrows: better-call answers an APIError itself, with its own status and body, and anything else leaves `auth.handler` for `forwardToBetterAuth`'s code-only catch (plugin.ts), so better-call never writes `# SERVER_ERROR:` with the whole error (`better-call/dist/router.mjs`). A 5xx APIError gets one line first: Better Auth's default logged those, and that line is how an operator learns sign-in is failing on the server side. Cite TASK-1053.
  - In the baseURL comment, replace the sentence about a construction-time "Base URL could not be determined" warning with: when unset, Better Auth warns at construction that the base URL isn't set. It's benign, because per-request resolution covers it, and it reaches the log as a code-only `better-auth warn {}` line (see `logger` below). Keep "setting baseURL silences it AND makes redirect_uri robust".

- [ ] **Step 6: Rewrite the catch comment in `plugin.ts:1026-1037` (rule 5).** The first paragraph must say what lands here now: Better Auth failing before it routes (adapter init, base-URL or origin resolution), or an endpoint throwing anything that isn't an APIError, which handler.ts's `onAPIError.onError` rethrows so better-call never writes it whole (TASK-1053). An APIError never lands here: better-call answers it with its own status. Keep the second paragraph (the route, not the path; codes, not the message) as it is.

- [ ] **Step 7: Run green, then prove each piece is load-bearing.** Step 4's command: 6 passed. Then run each mutant below, one at a time, and revert it. Write the prediction down before each run. An unpredicted survivor is a finding, not a pass.

| Mutant | Predicted red |
|---|---|
| drop the `logger` option | `logger.log` test; real callback test |
| drop the `onAPIError` option | `onAPIError.onError` test; real reset-password test (a `better-auth error` line, plus `# SERVER_ERROR` with `TOKEN-MARKER`) |
| `onError` returns instead of throwing for an error that isn't an APIError | `onAPIError.onError` test; real reset-password test (500 with an empty body, `# SERVER_ERROR`) |
| drop the 5xx line | `onAPIError.onError` test only |
| the `better-auth` line also writes `err.message` | `logger.log` test; `onAPIError.onError` test |

- [ ] **Step 8: Run the whole package suite, Docker included.** `DOCKER_HOST=unix:///var/run/docker.sock pnpm --filter @ax/auth-better test` (or the endpoint your daemon listens on). Expected: every file passes. If an existing exact `authLines` assertion fails on a line starting `[ax/auth-better] better-auth `, Step 1's split is wrong; fix the split. Never loosen an `output` no-secret assertion.

- [ ] **Step 9: Security checklist and lint.** Invoke the `security-checklist` skill and keep its note for the PR body. The threat: untrusted, request-derived text (OAuth state, reset token, callback URL, email) reaching server logs through Better Auth and better-call, including attacker-chosen text written into the log. Sandbox escape and supply chain are N/A, with reasons: no sandbox change, and no new dependency (`better-auth/api` is a subpath of the pinned better-auth, used only in a test). For prompt injection, say whether any model reads these logs. Name the residual: decisions row 10 (a). Then `pnpm exec eslint packages/auth-better/src`: exit 0.

- [ ] **Step 10: Commit.**

```bash
git add packages/auth-better/src/handler.ts packages/auth-better/src/plugin.ts \
  packages/auth-better/src/__tests__/support/capture-output.ts \
  packages/auth-better/src/__tests__/handler-lines.test.ts \
  packages/auth-better/src/__tests__/better-auth-lines.test.ts
git commit -m "[TASK-1053] Better Auth's logger and router write a failure's codes, never its message or the request"
```

---

### Task 3: Gate [tier: mechanical]

**Files:** none changed.

- [ ] **Step 1: Build.** `pnpm build`: exit 0. This type-checks handler.ts's two new options against better-auth's own types.
- [ ] **Step 2: Package suite.** Task 2 Step 8's command, if anything changed since. Expected: every file passes. If no Docker daemon is reachable, run the two new files alone (Task 2 Step 4's command), say in the PR body that the Docker-backed files ran only in CI, and don't call the package suite green.
- [ ] **Step 3: No whole error left in an auth-better log.**
  - `git grep -nE "console\.(error|warn|log|info|debug)" -- packages/auth-better/src ':!packages/auth-better/src/__tests__'`: comment lines only (Task 2's comment may name better-call's `console.error`). No call.
  - `git grep -nE "err\.message|String\(err\)|\.stack\b" -- packages/auth-better/src ':!packages/auth-better/src/__tests__'`: comment lines, plus `plugin.ts`'s `sendValidationError` (`message: err.message`), which is a 400 body sent to an admin, not a log.
- [ ] **Step 4: Repo-wide suite.** `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`, with `DOCKER_HOST` set (CLAUDE.md: all three parts, and `--no-bail`). Expected: exit 0. Packages whose tests boot auth-better (channel-web, connectors, agents, teams, channel-slack, cli, credentials-admin-routes) now print `[ax/auth-better] better-auth …` lines on stderr, and none asserts on them.
- [ ] **Step 5: PR body.** Include:
  - the red output from Task 1 Step 2 and Task 2 Step 4;
  - the mutation table from Task 2 Step 7, with actual results;
  - the security-checklist note;
  - the behavior changes: a non-APIError endpoint failure now answers 500 `{"error":"auth-handler-failed"}` with no session cookie (decisions row 5), and operators see Better Auth's codes, not its text, including the dev-only "Base URL is not set" warning, now `better-auth warn {}` (row 2);
  - "no hook change, no boundary review";
  - the follow-ups in decisions row 10.
