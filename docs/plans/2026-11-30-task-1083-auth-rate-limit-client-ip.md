# TASK-1083: Better Auth's rate limiter counts the client IP http-server decided — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No client can pick the rate-limit bucket its auth requests land in, and clients behind a trusted proxy each get their own bucket instead of one shared by everyone.

**Architecture:** `@ax/http-server` decides the client's IP once per request (new pure module `client-ip.ts`) and hands it to every route handler as `HttpRequest.clientIp`. Without proxy trust it is the connection's address. With `AX_TRUST_PROXY=<n>` it is the n-th `X-Forwarded-For` entry from the right. `AX_TRUST_PROXY` becomes that hop count (1–99; `1` keeps today's meaning), and the same parse decides `protocol` trust. `@ax/auth-better` hands Better Auth exactly one `x-forwarded-for`, `req.clientIp`, through a new helper `better-auth-headers.ts`, and pins Better Auth's IP header list. `@ax/onboarding`'s `/setup/claim` limiter switches to `req.clientIp` and stops reading the env var and the header.

**Tech Stack:** TypeScript, vitest 5, better-auth 1.7.7 (exact pin, unchanged), kysely 0.28.17 (`DummyDriver`), `node:http`, `node:net` (`isIP`). No new dependency.

**Spec:** the card (condensed below) and `.claude/memory/decisions/2026-11-30-TASK-1083.md`, which holds each decision with its rationale and the alternatives turned down. Predecessor: TASK-1052 (`docs/plans/2026-11-06-task-1052-forwarded-proto-trust.md`, `.claude/memory/decisions/2026-11-06-TASK-1052.md`). This plan reuses its Docker-free harness.

## Spec

The card asks for:

- Give Better Auth one client IP that http-server decided, using the same `AX_TRUST_PROXY` rule as the scheme (#1147 added `req.protocol` this way). Without trust, the socket's address. With trust, "the right hop" of `X-Forwarded-For`. auth-better forwards only that value, or configures Better Auth's IP headers to match.
- Reword the `plugin.ts` log-volume comment (review nit from #1147).
- Acceptance: (1) rotating `X-Forwarded-For` on a direct connection does not reset the auth rate limit; (2) two clients behind a trusted appending proxy get separate buckets. Prove each test fails before its fix. Answer boundary review if `HttpRequest` changes. Run the security-checklist skill.

Planning settled this (decisions rows in brackets). MEASURED = a probe on Node 24.22.3 against the real better-auth 1.7.7 with auth-better's `rateLimit` config. READ = source or vendor docs.

1. **Both bullets are real. Prod has the second one today.** [row 1] Better Auth accepts a header only if it holds ONE valid IP. A direct client rotating a single value got 401 ×4, never 429 (MEASURED). Google's load balancer (a GKE Ingress is a classic Application LB) appends `CLIENT_IP,LOAD_BALANCER_IP` after anything the client sent (READ, Google's docs). So on prod every request carries ≥2 values, and Better Auth puts every user in one `no-trusted-ip|<path>` bucket: `/auth/sign-in/social` allows 3 per 10 s and `/auth/callback/*` 30 per 60 s, for everyone together (MEASURED shape, plus a one-time warning "Rate limiting could not determine a client IP…"). Nothing in the chart sets `NODE_ENV` or `AX_TRUST_PROXY` (READ).
2. **"The right hop" becomes a hop count.** [rows 3–4] On Google's LB the rightmost entry is the LB's own IP, identical for every client. A rightmost-only rule would rebuild the shared bucket. The client is second from the right: `AX_TRUST_PROXY=2`. A short header, or a selected entry that isn't an IP, falls back to the connection's address, never to an entry the client wrote.
3. **One header into Better Auth.** [row 5] auth-better drops the client's `x-forwarded-for` and sends `req.clientIp` as the only one (none when it is `undefined`). It pins `advanced.ipAddress.ipAddressHeaders: ['x-forwarded-for']`. Better Auth 1.7.7 reads no other IP header by default (MEASURED: `x-real-ip`, `cf-connecting-ip`, `x-client-ip` ignored), and the pin keeps it that way across upgrades.
4. **Onboarding comes along.** [row 6] With a hop count, its `AX_TRUST_PROXY === '1'` check would read GKE's `2` as off while http-server reads it as on. Its first-hop key is also rotatable behind an appending proxy.
5. **Two Docker-backed auth-better suites depend on the bug.** [row 7] `sign-up-gate.test.ts` and `hot-reload.test.ts` (and `fake-idp.ts`'s `oauthSignIn`) send a fresh `X-Forwarded-For` to stay out of the 3-per-10-s `/sign-in*` bucket. After the fix, that header is ignored without trust, so they would get 429. They set `AX_TRUST_PROXY=1`: the test plays a one-hop proxy (Task 3).
6. **Rule 5.** [row 8] `auth-better/src/handler.ts:344-345` says the limiter keys on "source IP". It never did. It keyed on whatever single `X-Forwarded-For` a client sent, or one bucket for everyone. That line is what made this look fine. Task 2 rewrites it, along with the other stale lines listed in the tasks.
7. **No chart change; prod keeps trust off.** [row 9] After deploy, Better Auth keys on the Google front-end (GFE) address that connected. There's no single global bucket any more. A follow-up card sets `AX_TRUST_PROXY=2` on GKE (end of this plan).

## Global Constraints

- Edit only `packages/http-server/`, `packages/auth-better/`, `packages/onboarding/`, `docs/dev/2026-04-26-google-oauth-setup.md`, one `.changeset/` file, and this card's memory shards. No chart, deploy or preset change.
- `@ax/auth-better` imports `@ax/http-server` **type-only**, as today. `@ax/onboarding` never imports it: it re-declares the request shape structurally (`routes.ts` `RouteRequest`). Invariant 2.
- No new dependency. better-auth stays exactly 1.7.7. `isIP` comes from `node:net`.
- `AX_TRUST_PROXY` grammar, pinned: `/^[1-9][0-9]?$/` gives that number of hops. Anything else, `undefined` included, gives `0` (off).
- No log line anywhere carries a client address, an `X-Forwarded-For` value or `AX_TRUST_PROXY`'s value. This PR adds no log line.
- auth-better's tests and `tsc` read `@ax/http-server` from its **`dist/`**. After Task 1, run `pnpm --filter @ax/http-server build` before any auth-better test or build, or `req.clientIp` is `undefined` there.
- Run single test files with `pnpm --filter <pkg> exec vitest run <path>`. `--filter` goes before the script (CLAUDE.md). Every new test file here is Docker-free. Package-wide runs of auth-better and onboarding start Postgres: set `DOCKER_HOST` explicitly (CLAUDE.md "Docker-backed tests").
- Every bug-fix test runs red before its fix, or against the named mutant. Paste the red output in the PR body (Bug Fix Policy, card acceptance).
- Client addresses in tests come from documentation ranges: `203.0.113.0/24`, `198.51.100.0/24`, `192.0.2.0/24`, `2001:db8::/32`. Two infrastructure stand-ins appear only as strings, and nothing connects to them: `34.117.0.1` (the LB's own entry) and `35.191.0.10` (a GFE).
- No secret-shaped literals (TASK-1047 gitleaks lesson). Reuse the existing non-secret `PASSWORD` constants.
- Never run `kubectl` or `helm` against GKE. Memory rows go to `.claude/memory/<kind>/2026-11-30-TASK-1083.md` shards only.

## Review Focus

1. **A client behind the trusted proxies that sends its own `X-Forwarded-For`** (a corporate proxy, an extension, an attacker) is counted by the address our outermost proxy saw, never by what it wrote. Pinned by Task 1's `resolveClientIp` rows "client-written entries to the left are ignored" and the LB-with-client-value row, and by Task 2 test 2 (both clients send `203.0.113.9` first).
2. **A wrong hop count for the topology.** Too low (`1` behind Google's LB) counts everyone as the LB's own entry: shared, but not spoofable. A header shorter than the count gives the connection's address. Too high (`2` behind one proxy) is the one unsafe direction. A client that sends its own `X-Forwarded-For` then picks its address, because hop counting can't detect it (same as Express). So the field doc and the operator doc both say to set n exactly. Pinned by Task 1 rows "hop count too low" and "fewer entries than hops". The too-high case is documented, not "fixed".
3. **Odd `X-Forwarded-For` entries**: `unknown`, `1.2.3.4:5678`, empty, only commas, padded with spaces, IPv6. The first four fall back to the connection; trimming and IPv6 work. Pinned by Task 1's table.
4. **No connection address** (the socket was already gone). `clientIp` is `undefined`, auth-better sends Better Auth no `x-forwarded-for` at all (never the client's), and onboarding keys `'local'`. Pinned by Task 1's `undefined` rows and Task 2's `better-auth-headers` row "no client IP".
5. **Odd `AX_TRUST_PROXY` values** (`true`, ` 1`, `01`, `0`, `100`, `1.5`, `0x2`) mean off for both the scheme and the IP. Pinned by Task 1's `trustedProxyHops` table and the `'true'` rows in the protocol and listener tests.

## Boundary review (paste into the PR body)

- **Change:** the `HttpRequest` every `http:register-route` handler receives gains `readonly clientIp: string | undefined`. `http:request`'s subscriber payload is unchanged.
- **Alternate impl:** an `https.Server` or HTTP/2 listener, or a fetch-style edge adapter. All of them know the connecting address. A unix-socket listener has none, which is why the type allows `undefined`.
- **Leaky field names:** none. `clientIp` is HTTP/IP vocabulary on http-server's own adapter, like `method` and `protocol`. The mechanism (`X-Forwarded-For`, `AX_TRUST_PROXY`, the hop count) stays inside http-server. No `gfe`, `lb` or `pod` words.
- **Subscriber risk:** a handler could treat it as an identity or use it for authorization. Many people share an address, and with trust on it is only as good as the hop count. The field's doc comment says it is for rate-limit keys and records only. Today's readers are auth-better (Better Auth's limiter and the session's `ip_address`) and onboarding (the `/setup/claim` limiter).
- **Wire surface:** none. This is not an IPC action.

## File map

| File | Change | Task |
|---|---|---|
| `packages/http-server/src/client-ip.ts` | new: `trustedProxyHops`, `resolveClientIp` | 1 |
| `packages/http-server/src/types.ts:22-34` | `protocol` doc; new `clientIp` after it | 1 |
| `packages/http-server/src/plugin.ts:135,274,395,416-418,485-490,612-629` | hop parse; `clientIp` into `adapterReq`; `deriveSecure` takes a boolean | 1 |
| `packages/http-server/src/__tests__/client-ip.test.ts` | new, pure tables | 1 |
| `packages/http-server/src/__tests__/request-client-ip.test.ts` | new, real listener | 1 |
| `packages/http-server/src/__tests__/request-protocol.test.ts:9-16,52-70` | `trust` becomes the env value; two rows | 1 |
| `docs/dev/2026-04-26-google-oauth-setup.md:132-137` | the HTTPS bullet | 1 |
| `packages/auth-better/src/better-auth-headers.ts` | new: `betterAuthHeaders` (absorbs `webHeadersFrom`) | 2 |
| `packages/auth-better/src/plugin.ts:978-980,1005,1042-1047,1106-1119` | use the helper; comments; delete `webHeadersFrom` | 2 |
| `packages/auth-better/src/handler.ts:216-217,316,344-361` | `advanced.ipAddress` pin; comments | 2 |
| `packages/auth-better/src/better-auth-url.ts:30` | comment | 2 |
| `packages/auth-better/src/__tests__/better-auth-headers.test.ts` | new, unit | 2 |
| `packages/auth-better/src/__tests__/client-ip-rate-limit.test.ts` | new, Docker-free, real Better Auth | 2 |
| `packages/auth-better/src/__tests__/rate-limit.test.ts` | one config-pin test | 2 |
| `packages/auth-better/src/__tests__/malformed-host-rate-limit.test.ts:34-37` | comment | 2 |
| `packages/auth-better/src/__tests__/sign-up-gate.test.ts:51-81` | `AX_TRUST_PROXY=1` for the file | 3 |
| `packages/auth-better/src/__tests__/hot-reload.test.ts:52-80,153-159` | same, plus its comment | 3 |
| `packages/auth-better/src/__tests__/support/fake-idp.ts:146-153` | `freshClientIp` doc | 3 |
| `packages/onboarding/src/routes.ts:16-30,111-118` | `RouteRequest.clientIp`; call site | 4 |
| `packages/onboarding/src/rate-limit.ts` | key on `clientIp`; drop `trustProxy` and the env read | 4 |
| `packages/onboarding/src/__tests__/claim-rate-limit-key.test.ts` | new, Docker-free | 4 |
| `.changeset/auth-rate-limit-client-ip.md` | new | 5 |

Commit the plan and the decisions shard first (`docs: TASK-1083 plan and decisions shard`), as TASK-1052 did.

---

### Task 1: http-server decides the client IP once [tier: sensitive]

Needs the **security-checklist** skill (an untrusted header decides a value every handler reads) and the **boundary review** above.

**Files:**
- Create: `packages/http-server/src/client-ip.ts`
- Modify: `packages/http-server/src/types.ts` (`HttpRequest`)
- Modify: `packages/http-server/src/plugin.ts` (`:135` the trust closure, `:274` and `:395` its pass-through, `handle()` `:416-418` and the `adapterReq` literal `:485-500`, `deriveSecure` `:612-629`)
- Modify: `docs/dev/2026-04-26-google-oauth-setup.md:132-137`
- Test: `packages/http-server/src/__tests__/client-ip.test.ts`, `packages/http-server/src/__tests__/request-client-ip.test.ts`
- Modify test: `packages/http-server/src/__tests__/request-protocol.test.ts`

**Interfaces:**
- Produces (internal to http-server, not exported from `index.ts`):
  - `export function trustedProxyHops(raw: string | undefined): number`
  - `export interface ClientIpInput { socketAddress: string | undefined; forwardedFor: string | undefined; trustedHops: number }`
  - `export function resolveClientIp(input: ClientIpInput): string | undefined`
- Produces (public, on the hook surface): `readonly clientIp: string | undefined` on `HttpRequest`.

- [ ] **Step 1: Write the pure test** `client-ip.test.ts` (imports `../client-ip.js`).

```ts
it.each([
  [undefined, 0], ['', 0], ['0', 0], ['1', 1], ['2', 2], ['99', 99], ['100', 0], ['01', 0],
  [' 1', 0], ['1 ', 0], ['true', 0], ['-1', 0], ['1.5', 0], ['0x2', 0],
])('trustedProxyHops(%j) → %i', (raw, hops) => expect(trustedProxyHops(raw)).toBe(hops));

// [socketAddress, forwardedFor, trustedHops, expected, why]
it.each([
  ['127.0.0.1', undefined, 0, '127.0.0.1', 'trust off, no header'],
  ['127.0.0.1', '203.0.113.1', 0, '127.0.0.1', 'trust off ignores the header'],
  ['10.0.0.5', '198.51.100.7', 1, '198.51.100.7', 'one proxy'],
  ['10.0.0.5', '203.0.113.9, 198.51.100.7', 1, '198.51.100.7', 'client-written entries to the left are ignored'],
  ['35.191.0.10', '198.51.100.7, 34.117.0.1', 2, '198.51.100.7', "Google's LB: client, then the LB"],
  ['35.191.0.10', '203.0.113.9,198.51.100.7,34.117.0.1', 2, '198.51.100.7', "Google's LB after a client-sent value"],
  ['35.191.0.10', '198.51.100.7, 34.117.0.1', 1, '34.117.0.1', 'hop count too low: the LB itself, shared, not spoofable'],
  ['127.0.0.1', undefined, 1, '127.0.0.1', 'trust on, no header'],
  ['127.0.0.1', '203.0.113.9', 2, '127.0.0.1', 'fewer entries than hops: the connection, never the client entry'],
  ['10.0.0.5', 'unknown', 1, '10.0.0.5', 'not an IP'],
  ['10.0.0.5', '198.51.100.7:5678', 1, '10.0.0.5', 'a port makes it not an IP'],
  ['10.0.0.5', '', 1, '10.0.0.5', 'empty header'],
  ['10.0.0.5', ' , ', 1, '10.0.0.5', 'only empty entries'],
  ['10.0.0.5', '  198.51.100.7  ', 1, '198.51.100.7', 'trimmed'],
  ['10.0.0.5', '2001:db8::7', 1, '2001:db8::7', 'IPv6'],
  [undefined, undefined, 0, undefined, 'no connection address'],
  [undefined, '198.51.100.7', 1, '198.51.100.7', 'a trusted entry still counts'],
])('socket %j, X-Forwarded-For %j, hops %i → %j (%s)', (socketAddress, forwardedFor, trustedHops, expected) =>
  expect(resolveClientIp({ socketAddress, forwardedFor, trustedHops })).toBe(expected));
```

- [ ] **Step 2: Write the listener test** `request-client-ip.test.ts`. Copy `request-protocol.test.ts`'s harness: save and delete `AX_TRUST_PROXY` in `beforeEach`, restore it in `afterEach`, use a real listener on `127.0.0.1:0`. Register `GET /ip`, which answers `res.status(200).json({ clientIp: req.clientIp ?? null })`. Header comment: http-server decides the client IP once; `X-Forwarded-For` counts only under `AX_TRUST_PROXY=<n>`, as the n-th entry from the right.

```ts
it.each([
  { trust: undefined, xff: '203.0.113.1', clientIp: '127.0.0.1' },
  { trust: '1', xff: '203.0.113.9, 198.51.100.7', clientIp: '198.51.100.7' },
  { trust: '2', xff: '198.51.100.7, 34.117.0.1', clientIp: '198.51.100.7' },
  { trust: '2', xff: '203.0.113.9', clientIp: '127.0.0.1' },
  { trust: '1', xff: undefined, clientIp: '127.0.0.1' },
  { trust: 'true', xff: '203.0.113.1', clientIp: '127.0.0.1' },
])('AX_TRUST_PROXY=$trust, X-Forwarded-For=$xff → $clientIp', async ({ trust, xff, clientIp }) => {
  // trust === undefined ? delete the env var : set it; fetch /ip with the header when xff is set
  expect(await r.json()).toEqual({ clientIp });
});
```

- [ ] **Step 3: Extend `request-protocol.test.ts`.** The table's `trust` becomes the env value (`undefined | string`): `false` → `undefined`, `true` → `'1'`. Set the env when it is a string, delete it otherwise. Add `{ trust: '2', xfp: 'https', protocol: 'https' }` and `{ trust: 'true', xfp: 'https', protocol: 'http' }`. In the header comment (`:14`), `(AX_TRUST_PROXY=1)` becomes `(AX_TRUST_PROXY set to a hop count, 1–99)`.
- [ ] **Step 4: Run red.** `pnpm --filter @ax/http-server exec vitest run src/__tests__/client-ip.test.ts src/__tests__/request-client-ip.test.ts src/__tests__/request-protocol.test.ts`. Expected: `client-ip.test.ts` fails to load (missing module, expected for a new helper). All 6 `request-client-ip` rows FAIL with `{ clientIp: null }`. The `'2'` protocol row FAILS (`http`, no `Secure`). The other protocol rows pass. Save the output for the PR.
- [ ] **Step 5: Implement `client-ip.ts`.** File comment: http-server decides the client IP here, once per request; everything else reads `HttpRequest.clientIp`. The algorithm is pinned:

```ts
export function trustedProxyHops(raw: string | undefined): number {
  return raw !== undefined && /^[1-9][0-9]?$/.test(raw) ? Number(raw) : 0;
}

export function resolveClientIp({ socketAddress, forwardedFor, trustedHops }: ClientIpInput): string | undefined {
  if (trustedHops === 0 || forwardedFor === undefined) return socketAddress;
  const entries = forwardedFor.split(',').map((e) => e.trim()).filter((e) => e !== '');
  // Fewer entries than proxies: the request skipped one, so every entry may be the client's own.
  if (entries.length < trustedHops) return socketAddress;
  const candidate = entries[entries.length - trustedHops]!;
  return isIP(candidate) !== 0 ? candidate : socketAddress;
}
```

- [ ] **Step 6: Wire it in `plugin.ts`.**
  - `:135`: `const trustedHops = (): number => trustedProxyHops(process.env.AX_TRUST_PROXY);`. It is still read per request (tests flip the env between requests). Pass it where `trustProxy` went (`:274`, the `handle()` parameter `:395`).
  - `handle()`, next to `protocol` (synchronous, before the first `await`, while the socket is certainly alive): `const hops = trustedHops();`, then `deriveSecure(req, headers, hops > 0)`, then `const clientIp = resolveClientIp({ socketAddress: req.socket.remoteAddress, forwardedFor: headers['x-forwarded-for'], trustedHops: hops });`. Put `clientIp` into `adapterReq` after `protocol`.
  - `deriveSecure`: the third parameter becomes `proxyTrusted: boolean` (`if (!proxyTrusted) return false;`). The rest of the body is unchanged: X-Forwarded-Proto keeps its first-hop rule.
- [ ] **Step 7: The `HttpRequest` docs** (`types.ts`). In `protocol`'s comment (`:25`), the parenthetical that names `AX_TRUST_PROXY=1` changes to say proxy trust is on when `AX_TRUST_PROXY` is a hop count (see `clientIp`). Add `clientIp` after `protocol`, with this comment:

```ts
  /**
   * The client's IP address, as http-server decided it (`client-ip.ts`).
   * With proxy trust off (`AX_TRUST_PROXY` unset) it is the connection's
   * address. `AX_TRUST_PROXY=<n>` (a whole number, 1–99) says the client's
   * address is the n-th `X-Forwarded-For` entry from the right: `1` behind one
   * proxy that appends the address it saw, `2` behind a load balancer that
   * appends the client's address and then its own (Google's does). That entry
   * counts only if it is an IP address. A shorter header, or an entry that
   * isn't one, gives the connection's address, never an entry the client
   * wrote. n must match the proxies exactly: one too few counts everyone as
   * a proxy, one too many lets a client that sends its own header pick its
   * address. `undefined` only when the connection has no address (it was gone).
   *
   * Read this; never re-read `X-Forwarded-For`. It is for rate-limit keys
   * and records, not identity or authorization: many people can share one
   * address, and with proxy trust on it is only as good as the hop count
   * (anyone who reaches the host around the proxies picks their own).
   */
  readonly clientIp: string | undefined;
```

- [ ] **Step 8: The operator doc.** Replace the HTTPS bullet (`docs/dev/2026-04-26-google-oauth-setup.md:132-137`) with:

```markdown
- **HTTPS** — dev runs over plain HTTP. Cookies won't have `Secure`.
  Production must terminate TLS in front of `ax-next serve` and tell the
  host where the client's address is with `AX_TRUST_PROXY`: how many
  entries from the right of `X-Forwarded-For` to count. Use `1` behind one
  proxy that appends the address it saw (nginx's
  `$proxy_add_x_forwarded_for`). Use `2` behind Google's load balancer,
  which appends the client's address and then its own. Anything that isn't
  a whole number from 1 to 99 means off. With it set, the cookie picks up
  `Secure` from `X-Forwarded-Proto`, and the sign-in rate limiter counts
  each person by their own address. Without it, the limiter counts by
  whatever opened the connection, which behind a proxy is the proxy, so
  people share a limit. The same setting decides whether Better Auth sees
  `https`. If `AX_PUBLIC_BASE_URL` isn't set either, sign-in builds
  `http://` callback URLs behind your TLS proxy, and Google will refuse
  them. Get the number exactly right: one too high lets anyone who sends
  their own `X-Forwarded-For` pick the address they're counted as. And
  only set it when those proxies are the only way in, for the same reason.
```

- [ ] **Step 9: Run green.** The three files from Step 4 pass. Then `pnpm --filter @ax/http-server test` passes, then `pnpm --filter @ax/http-server build` exits 0 (auth-better reads this `dist/`).
- [ ] **Step 10: Commit** (`http-server: decide the client's IP once and hand it to route handlers (TASK-1083)`).

---

### Task 2: Better Auth sees only http-server's client IP [tier: sensitive]

Needs the **security-checklist** skill (an untrusted header into the auth rate limiter, and the limiter's config).

**Files:**
- Create: `packages/auth-better/src/better-auth-headers.ts`
- Modify: `packages/auth-better/src/plugin.ts` (`forwardToBetterAuth` `:1005`; comments `:978-980`, `:1042-1047`; delete `webHeadersFrom` `:1106-1119`)
- Modify: `packages/auth-better/src/handler.ts` (`advanced` `:316`; comments `:216-217`, `:344-361`)
- Modify: `packages/auth-better/src/better-auth-url.ts:30` (comment only)
- Test: `packages/auth-better/src/__tests__/better-auth-headers.test.ts`, `packages/auth-better/src/__tests__/client-ip-rate-limit.test.ts`
- Modify test: `packages/auth-better/src/__tests__/rate-limit.test.ts`; comment in `malformed-host-rate-limit.test.ts:34-37`

**Interfaces:**
- Consumes: `HttpRequest.clientIp` (Task 1), via `@ax/http-server`'s rebuilt `dist/`.
- Produces:
  - `export type BetterAuthHeadersRequest = Pick<HttpRequest, 'headers' | 'clientIp'>`
  - `export function betterAuthHeaders(req: BetterAuthHeadersRequest): Headers`. Every request header goes in as today (`webHeadersFrom` moves here unchanged, as a private helper: a header `Headers` refuses is skipped). Then the client's `x-forwarded-for` is always deleted, and `x-forwarded-for: <req.clientIp>` is set only when `clientIp` is defined. Type-only `import type { HttpRequest } from '@ax/http-server'`, with the same comment as `better-auth-url.ts:1-3`.

- [ ] **Step 1: Write the unit test** `better-auth-headers.test.ts`.
  - `'the client's x-forwarded-for never reaches Better Auth; http-server's client IP does'`: `{ headers: { host: 'ax.example.com', cookie: 'a=b', 'x-forwarded-for': '6.6.6.6, 198.51.100.7' }, clientIp: '198.51.100.7' }` gives `h.get('x-forwarded-for') === '198.51.100.7'`, `h.get('host') === 'ax.example.com'`, `h.get('cookie') === 'a=b'`.
  - `'no client IP: no x-forwarded-for at all, even when the client sent one'`: `{ headers: { 'x-forwarded-for': '6.6.6.6' }, clientIp: undefined }` gives `h.has('x-forwarded-for') === false`.
  - `'a request without the header still gets the client IP'`: `{ headers: {}, clientIp: '127.0.0.1' }` gives `'127.0.0.1'`.
  - `'a header value Headers refuses is skipped, as before'`: `{ headers: { 'x-ok': '1', 'x-bad': 'a\u0000b' }, clientIp: '127.0.0.1' }` gives `h.get('x-ok') === '1'` and `h.has('x-bad') === false`.
- [ ] **Step 2: Write the acceptance tests** `client-ip-rate-limit.test.ts`. Copy `malformed-host-rate-limit.test.ts`'s harness: the `vi.mock('better-auth', importOriginal)` wrapper (`:68-102`) with **only** the `validateSchema: false` wrap (no barrier), import the plugin after it, and the `beforeAll`/`afterAll` boot (`:128-176`) with a plain `new DummyDriver()` (no counting). Also copy `statusOf` (`:178-183`) and the non-secret `PASSWORD`/`NEW_PASSWORD`. Save `AX_TRUST_PROXY` at the top, delete it in `beforeEach`, restore it in `afterAll`. Header comment: the real Better Auth limiter under test; each test has its own path, because the limiter's memory store is module-level; the statuses are Better Auth's own answers, MEASURED in planning. Helper:

```ts
const post = (path: string, xff: string, body: unknown) =>
  statusOf(fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'ax-admin', 'x-forwarded-for': xff },
    body: JSON.stringify(body),
  }));
```

  1. `'trust off: rotating X-Forwarded-For on a direct connection does not reset the auth rate limit'`: for i = 1..4, one at a time, `post('/auth/change-password', '203.0.113.' + i, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })`. Expect `[401, 401, 401, 429]` (`/change-password` allows 3 per 10 s; with no session Better Auth answers 401; the client IP is the connection's, `127.0.0.1`).
  2. `"behind Google's load balancer (AX_TRUST_PROXY=2), two clients get separate buckets"`: set `AX_TRUST_PROXY = '2'`. Client A sends `'203.0.113.9, 198.51.100.7, 34.117.0.1'` four times, then client B sends `'203.0.113.9, 198.51.100.8, 34.117.0.1'` once, all as `post('/auth/sign-in/social', xff, { provider: 'google', callbackURL: '/' })`. Expect `[404, 404, 404, 429, 404]`. The inert database has no providers, so Better Auth answers 404 `PROVIDER_NOT_FOUND`. A used its 3; B has its own bucket. Comment the header shape: what the client wrote, then the client's address, then the LB's own.
- [ ] **Step 3: Add the config pin** to `rate-limit.test.ts`: `'Better Auth reads the client IP only from the x-forwarded-for auth-better sets (TASK-1083)'`. After `createBetterAuthHandler({ database: stubDb, providers: [] })`, `capturedConfigs[0]?.['advanced']`'s `ipAddress` `toEqual({ ipAddressHeaders: ['x-forwarded-for'] })` (exact: no `trustedProxies`, no `disableIpTracking`).
- [ ] **Step 4: Run red** (after Task 1's build). `pnpm --filter @ax/auth-better exec vitest run src/__tests__/better-auth-headers.test.ts src/__tests__/client-ip-rate-limit.test.ts src/__tests__/rate-limit.test.ts`. Expected: the headers test fails to load (missing module). Test 1 FAILS with `[401, 401, 401, 401]`, because each rotated value was its own bucket. Test 2 FAILS with `[404, 404, 404, 429, 429]`, because the multi-value header fell back to one shared bucket. The pin FAILS (`undefined`). Save the output.
- [ ] **Step 5: Implement.**
  - `better-auth-headers.ts` per Interfaces. Doc comment: Better Auth keys its rate limiter, and the session's `ip_address`, on this header. The client never chooses it: it is http-server's `req.clientIp`, and nothing at all when there is none.
  - `plugin.ts:1005`: `headers: betterAuthHeaders(req)`. Delete `webHeadersFrom` (`:1106-1119`; this was its only caller).
  - `handler.ts:316`: `advanced: { cookiePrefix: 'ax_better_auth', ipAddress: { ipAddressHeaders: ['x-forwarded-for'] } }`, with a comment above `ipAddress`: this is where Better Auth reads the client IP for its limiter and the session's `ip_address`; `better-auth-headers.ts` sends exactly one, http-server's `req.clientIp`. It's pinned rather than left to the default so that an upgrade that reads more headers by default can't pick up one a client wrote. Never add `trustedProxies` (http-server already applied proxy trust) or `disableIpTracking` (it switches the limiter off).
- [ ] **Step 6: Fix the stale prose (rule 5).**
  - `handler.ts:344-345`: "Rate-limit posture: token-bucket `/auth/*` at 30 requests / 60s / source IP, unconditionally." becomes "Rate-limit posture: Better Auth's limiter counts every `/auth/*` request per client IP and path, unconditionally. The client IP is http-server's `req.clientIp` (the connection's address, or the trusted proxy's entry under `AX_TRUST_PROXY`), sent as the only `x-forwarded-for` (`better-auth-headers.ts`, `advanced.ipAddress` below). Before TASK-1083 it was whatever single `X-Forwarded-For` the client sent, else one bucket for everyone." Keep the rest of that comment.
  - `handler.ts:216-217` and `better-auth-url.ts:30`: "counts only under `AX_TRUST_PROXY=1`" becomes "counts only when proxy trust is on (`AX_TRUST_PROXY`)".
  - `plugin.ts:978-980`: "headers as-is" becomes "headers = `betterAuthHeaders(req)`: the client's, except that `x-forwarded-for` is only http-server's `req.clientIp`".
  - `plugin.ts:1043-1047`: "That bounds this line per client per path only: the limiter keys on ip|path" becomes "That bounds this line per client IP and path only: the limiter keys on http-server's `req.clientIp` and the path". The rest stays. The card's suggested "per X-Forwarded-For and path" is superseded: after this fix, the client no longer chooses it.
  - `malformed-host-rate-limit.test.ts:36-37`: "No request sends x-forwarded-for, so the client IP is Better Auth's test fallback (127.0.0.1) for all of them." becomes "AX_TRUST_PROXY is unset, so every request's client IP is the connection's own, 127.0.0.1 (http-server's `req.clientIp`)."
- [ ] **Step 7: Run green, then kill one mutant.** The three files from Step 4 pass. So do the Docker-free neighbours: `pnpm --filter @ax/auth-better exec vitest run src/__tests__/better-auth-url.test.ts src/__tests__/better-auth-scheme.test.ts src/__tests__/malformed-host-rate-limit.test.ts src/__tests__/handler-error-log.test.ts src/__tests__/trusted-origins.test.ts`. Mutant: in `betterAuthHeaders`, delete the client's header only when `clientIp` is defined. The "no client IP" row FAILS, because `'6.6.6.6'` leaks. Undo the mutant by hand (the file isn't committed yet), re-run green, and save the red line. `pnpm --filter @ax/auth-better build` exits 0. The Docker-backed suites are Task 3's.
- [ ] **Step 8: Commit** (`auth-better: Better Auth counts http-server's client IP, never a client-sent X-Forwarded-For (TASK-1083)`).

---

### Task 3: The Docker-backed auth-better suites play a one-hop proxy [tier: mechanical]

**Files:**
- Modify: `packages/auth-better/src/__tests__/sign-up-gate.test.ts:51-81`
- Modify: `packages/auth-better/src/__tests__/hot-reload.test.ts:52-80` (file-level `beforeAll`/`afterAll`) and `:153-159` (comment)
- Modify: `packages/auth-better/src/__tests__/support/fake-idp.ts:146-153` (doc only)

**Interfaces:**
- Consumes: Task 2's behaviour (without trust, a client's `X-Forwarded-For` no longer reaches Better Auth).

- [ ] **Step 1: Show the breakage.** With Task 2 in, run `DOCKER_HOST=<your daemon, e.g. unix:///var/run/docker.sock> pnpm --filter @ax/auth-better exec vitest run src/__tests__/sign-up-gate.test.ts`. Expected: failures with `fake-idp: sign-in/social answered 429`. Every request now counts as `127.0.0.1`. Save one line for the PR.
- [ ] **Step 2: Set trust for both files.** Add `const ORIGINAL_TRUST_PROXY = process.env.AX_TRUST_PROXY;` beside the other saved env vars. Set `process.env.AX_TRUST_PROXY = '1'` in the file-level `beforeAll`, and restore it in `afterAll` in the same style as `AX_HTTP_ALLOW_NO_ORIGINS`. Comment: the test plays a one-hop proxy, so each request's `X-Forwarded-For` (`freshClientIp()`, or `SOCIAL_TEST_IP` in hot-reload) is its client IP and every request gets its own rate-limit bucket. Without trust, http-server ignores the header.
- [ ] **Step 3: Fix the stale prose.** In `fake-idp.ts:146-153`, `freshClientIp`'s doc "keys that on a single-IP `X-Forwarded-For`" becomes: "keys that on http-server's `req.clientIp`. A file that wants a fresh bucket per request sets `AX_TRUST_PROXY=1`, so this `X-Forwarded-For` counts as the client's address." In `hot-reload.test.ts:153-159`, "a unique source IP via x-forwarded-for" gains "(honored because this file sets AX_TRUST_PROXY=1)".
- [ ] **Step 4: Run green.** `DOCKER_HOST=<…> pnpm --filter @ax/auth-better test`: the whole package passes. auth-better's Docker *teardown* timeout with every assertion passing is known local noise (CLAUDE.md). Anything else is real.
- [ ] **Step 5: Commit** (`auth-better: the Docker suites play a one-hop proxy for their per-request IPs (TASK-1083)`).

---

### Task 4: Onboarding's `/setup/claim` limiter keys on `req.clientIp` [tier: sensitive]

Needs the **security-checklist** skill (it stops trusting an untrusted header in a brute-force limiter).

**Files:**
- Modify: `packages/onboarding/src/routes.ts` (`RouteRequest` `:21-30`; `:111-118`)
- Modify: `packages/onboarding/src/rate-limit.ts`
- Test: `packages/onboarding/src/__tests__/claim-rate-limit-key.test.ts`

**Interfaces:**
- Consumes: `HttpRequest.clientIp` (Task 1), structurally.
- Produces:
  - `RouteRequest` gains `readonly clientIp: string | undefined;` with the doc "http-server's `HttpRequest.clientIp`; the only client address this plugin reads".
  - `RateLimiter.check(clientIp: string | undefined, path: string): Rejection | null`.
  - `RateLimitConfig` loses `trustProxy`. The key is `'local'` when `clientIp` is `undefined`, else `'ip:' + clientIp.toLowerCase()`. `deriveKey` takes `clientIp` only. Keep it module-private or inline it: nothing outside the file uses it.

- [ ] **Step 1: Write the failing test** `claim-rate-limit-key.test.ts` (Docker-free, modeled on `require-user-gate.test.ts`). Build `createOnboardingRouteHandlers({ store: { read: async () => null } as never, sessions: {} as never, rateLimit: createRateLimiter({ tokensPerWindow: 5, windowMs: 60_000, matchPath: (p) => p === '/setup/claim' }), bus: new HookBus(), initCtx: makeAgentContext({ sessionId: 'init', agentId: '@ax/onboarding', userId: 'system' }) })` fresh in each test. `claim({ clientIp, xff })` calls `handlers.claim()` with `{ method: 'POST', path: '/setup/claim', headers: { 'x-forwarded-for': xff }, clientIp, body: Buffer.from(JSON.stringify({ token: 'ax_bs_wrong-token' })), cookies: {}, query: {}, params: {}, signedCookie: () => null } as RouteRequest` and returns the status a `res` stub recorded. The null row means no claim can succeed, so every allowed attempt is 401. Save `AX_TRUST_PROXY`, set it to `'1'` in `beforeEach`, and restore it in `afterEach`. Comment: it is set only so the old code keyed on `X-Forwarded-For`, which is what these tests were proven red against. The new code never reads it.
  1. `'a client behind a trusted proxy cannot rotate its own X-Forwarded-For entries to reset the limit'`: for i = 1..6, `claim({ clientIp: '198.51.100.7', xff: '203.0.113.' + i + ', 198.51.100.7' })`. Expect `[401, 401, 401, 401, 401, 429]`.
  2. `'two clients get separate buckets even when their X-Forwarded-For starts the same'`: six times `claim({ clientIp: '198.51.100.7', xff: '203.0.113.9, 198.51.100.7' })`, then once `claim({ clientIp: '198.51.100.8', xff: '203.0.113.9, 198.51.100.8' })`. Expect `[401, 401, 401, 401, 401, 429, 401]`.
- [ ] **Step 2: Run red.** `pnpm --filter @ax/onboarding exec vitest run src/__tests__/claim-rate-limit-key.test.ts`. Expected: test 1 FAILS with six 401s (the first hop rotates the key). Test 2 FAILS with a final 429 (`ip:203.0.113.9` is shared). Save the output.
- [ ] **Step 3: Implement.** `routes.ts:118`: `deps.rateLimit.check(req.clientIp, '/setup/claim')`. In `rate-limit.ts`, apply Interfaces: drop the `trustProxy` option, its default (`process.env.AX_TRUST_PROXY === '1'`) and the `x-forwarded-for` read.
- [ ] **Step 4: Fix the stale prose.** `rate-limit.ts:6` "5 wrong attempts per minute per IP" becomes "per client IP (http-server's `req.clientIp`; never `X-Forwarded-For` here)". Delete the `trustProxy` doc (`:30-34`). The `check` doc names its first argument. `routes.ts:111` "Per-IP rate-limit." becomes "Per-client-IP rate limit (http-server's `req.clientIp`)."
- [ ] **Step 5: Run green.** The new file passes. `pnpm --filter @ax/onboarding build` exits 0. Then `DOCKER_HOST=<…> pnpm --filter @ax/onboarding exec vitest run src/__tests__/claim-route.test.ts`: its "6th wrong attempt from same IP → 429" still passes (key `ip:127.0.0.1`).
- [ ] **Step 6: Commit** (`onboarding: /setup/claim's limiter keys on http-server's client IP (TASK-1083)`).

---

### Task 5: Gate [tier: mechanical]

- [ ] `pnpm build` exits 0. It runs tsc across the repo, so it catches any typed `HttpRequest` or `RouteRequest` literal missing `clientIp`. Today only http-server builds one; tests cast.
- [ ] `pnpm --filter @ax/http-server test`, `DOCKER_HOST=<…> pnpm --filter @ax/auth-better test` and `DOCKER_HOST=<…> pnpm --filter @ax/onboarding test` pass. `pnpm lint` exits 0.
- [ ] Repo gate per CLAUDE.md: `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`. auth-better's Docker teardown timeout with every assertion passing is known noise. Anything else is real.
- [ ] Add `.changeset/auth-rate-limit-client-ip.md`:

```markdown
---
'@ax/http-server': minor
'@ax/auth-better': patch
'@ax/onboarding': patch
---

Sign-in rate limits now count each person by an address we decided, not one their browser wrote. Before, anyone talking to the host directly could put a fresh `X-Forwarded-For` on every request and get a fresh allowance each time. Behind Google's load balancer it went the other way: everyone shared one allowance, so one busy client could lock everybody out of sign-in for a few seconds.

Route handlers get `req.clientIp`: the connection's address, or, with `AX_TRUST_PROXY=<n>`, the n-th `X-Forwarded-For` entry from the right (`1` behind one proxy that appends, `2` behind Google's load balancer). `AX_TRUST_PROXY` used to accept only `1`. Any whole number from 1 to 99 works now, and anything else still means off. The `/setup/claim` limiter uses the same address.
```

- [ ] Run the **security-checklist** skill over the branch, and put its note in the PR body. Also put in: the boundary review above, each red run (Tasks 1, 2, 4, Task 2's mutant, Task 3's 429 line), and the card deviations: "the right hop" became a hop count (Spec item 2), the log comment names the client IP rather than "X-Forwarded-For", and onboarding is included (Spec item 4).
- [ ] Add a **deploy note** to the PR body. "Prod runs with proxy trust off. After this deploys, Better Auth counts each request against the Google front-end address that connected (130.211.0.0/22, 35.191.0.0/16), not one bucket for every user. Optional, read-only, for Vinay before deploying: Better Auth's one-time warning `Rate limiting could not determine a client IP` in the host's logs confirms today's shared bucket. It should not reappear after the deploy. Per-person limits on prod need `AX_TRUST_PROXY=2` (follow-up (a))." Do not run `kubectl` or `helm` against prod yourself.
- [ ] Memory. Write `.claude/memory/patterns/2026-11-30-TASK-1083.md` with these rows:
  - To give each better-auth request in a test its own bucket, set `AX_TRUST_PROXY=1` for the file and send `x-forwarded-for: freshClientIp()`. Without trust, http-server ignores the header and every request counts as `127.0.0.1`. This supersedes `patterns/2026-11-13-TASK-1116.md` row 3.
  - Under vitest (`TEST=true`, `NODE_ENV=test`), better-auth 1.7.7 falls back to `127.0.0.1` for a missing or multi-value IP. The bucket is keyed `127.0.0.1|path`, not `no-trusted-ip|path`: the same shared shape under a different key.
  - Google's classic ALB (GKE Ingress) appends `CLIENT_IP,LOAD_BALANCER_IP` to `X-Forwarded-For`, and the pod's TCP peer is a GFE. The client is the second entry from the right: `AX_TRUST_PROXY=2`.

  Append gate and review rows to the decisions shard. Commit both.

## Follow-ups (return to the orchestrator; not fixed here)

- (a) **Turn on `AX_TRUST_PROXY=2` for GKE.** Add a chart value rendered into the host Deployment's env, and set it in `gke-values.yaml`. Before it ships: confirm the host's public port is reachable only through the load balancer. The repo's chart already points that way: `networkpolicies/agent-runtime-network.yaml` admits the public port only from the host's own namespace and from `lbHealthCheckCidrs` (the GFE ranges in `gke-values.yaml`), and runners reach only the IPC and proxy ports. Check that the live release has `networkPolicies.enabled` and no other Service exposing the port. Check which `X-Forwarded-Proto` the pod sees (Google's docs say the LB "sets" it, not whether it replaces a client's). Decide whether `auth_better_v1_sessions.ip_address` should hold real client addresses: today it is empty on prod because Better Auth finds no IP, after this PR it holds a GFE address, and with trust on it would hold the client's (IPv6 as its /64). Know that it also turns cookie `Secure` on and moves Better Auth's scheme to https. It's a deploy decision, so Vinay makes it.
- (a') **Boot line naming the proxy-trust setting** (review round 1, finding 2): one http-server line at init, `proxy trust: off` or `on, <n> hops`, no addresses. A mistyped `AX_TRUST_PROXY` (`true`, `02`, ` 2`) silently means off, and after this PR Better Auth's one-time "could not determine a client IP" warning never fires, so nothing else would show it. Ship it with (a).
- (c) Optional: onboarding's `/setup/claim` limiter keys IPv6 per full address, Better Auth per /64; an IPv6 client can rotate inside its /64 for fresh allowances (harmless against a 32-byte single-use token).
- (b) Nothing else new. Better Auth's per-pod memory store (multi-replica) is already known and deferred.
