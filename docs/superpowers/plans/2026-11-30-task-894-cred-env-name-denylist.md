# TASK-894: credential placeholders ride only under names nobody else owns — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A connector credential slot can no longer put its `ax-cred:<hex>` placeholder under an env var name that the sandbox, the runner, the agent SDK or a loader/shell owns (e.g. `CLAUDE_CODE_*`, `ANTHROPIC_BASE_URL`, `NODE_OPTIONS`, `LD_LIBRARY_PATH`, `AX_AUTH_TOKEN`, `PATH`). This holds for the runner **process** env and for the model SDK/Bash env.

**Architecture:** There is one host-side predicate, `isReservedCredentialEnvName`, in `@ax/sandbox-protocol`. It generalizes the inline denylist that `allowedBootstrapEnv` already has for the warm pool. The rule is enforced at four layers:
1. Refuse at the connector write funnel (`@ax/connectors`).
2. Drop at the namespaced→bare env projection (`@ax/chat-orchestrator`). This covers stored rows, both sandbox backends and the runner process env.
3. Refuse at the warm-pool bootstrap gate (`@ax/sandbox-protocol`).
4. Drop at the runner's SDK-env forward (`@ax/agent-runner-core` `proxy-startup.ts`). The runner keeps an independent copy of the predicate, and a shared golden-vectors fixture keeps the copy in lockstep (the ARCH-11 pattern: the runner may not import `@ax/sandbox-protocol` outside `standby.ts`).

**Tech Stack:** TypeScript (ESM, `.js` import suffixes), vitest, zod, pnpm workspaces + tsconfig references.

**Spec:** Card [TASK-894] (body quoted in the dispatch) plus the planner's decisions shard `.claude/memory/decisions/2026-11-30-TASK-894.md`. The Design section below carries the design. No separate spec doc.

---

## Premise check (read first)

- **True:** `packages/agent-runner-core/src/proxy-startup.ts:286` forwards ANY env key whose value is `ax-cred:<32hex>`, whatever its name. Nothing strips `CLAUDE_CODE_*` today: W2's `withoutSharedFolderLoaders` was reverted in #1004, and no hit is left in the tree. The SDK env literal in `agent-claude-sdk-runner/src/main.ts` spreads `providerEnv` after only the tty hints. So a placeholder under any un-floored `CLAUDE_CODE_*` or `ANTHROPIC_*` name reaches the CLI.
- **Stale (refuted):** the card says "skill credential-slot path" and "skill manifest validation". **Skills declare no credentials since TASK-100.** `@ax/skills-parser` rejects a `credentials` key, and `orchestrator.ts:6030` hard-codes skill entries to `credentials: []`. The only untrusted source of slot names is **connector capability slots**:
  - `connectors:upsert` (admin API and the legacy "general" editor's free-text "Machine name") accepts ANY string (`connectors/src/types.ts:146,196` `slot: z.string()`).
  - Only `connectors:install-authored` (a model proposal via `connector_propose`) applies `SLOT_RE`.
  - The line that made the card and its brief look settled is `packages/chat-orchestrator/src/credential-namespace.ts:47-52`: "The manifest parser already constrains skill slots to SCREAMING_SNAKE". That is false, and Task 3 corrects it. The AXWM-3 decisions row that filed this card also says "skill credential-slot". It's frozen (R1), and this card's shard supersedes it.
- **Worse than the card says:**
  - `sandbox-subprocess/src/open-session.ts:681` runs `Object.assign`(envMap) LAST. A slot there overrides `AX_AUTH_TOKEN`, `AX_PROXY_TOKEN`, `HOME`, `CLAUDE_CONFIG_DIR`, `HTTPS_PROXY`, `NODE_EXTRA_CA_CERTS` and the `NODE_OPTIONS: ''` pin.
  - `sandbox-k8s/src/pod-spec.ts:902-906` reserves only the proxy-control names. Under the kubelet's last-entry-wins rule, a slot shadows `AX_AUTH_TOKEN`, `AX_SESSION_ID`, `AX_RUNNER_ENDPOINT`, `HOME`, `CLAUDE_CONFIG_DIR` and `GIT_CONFIG_*`.
  - On the warm pool (on in prod), a slot named `GIT_*`, `NODE_*`, `LD_*`, `DYLD_*`, `AX_*` or `PATH` fails `allowedBootstrapEnv`. That turns into `pod-create-failed` with **no cold fallback** (`sandbox-k8s/src/open-session.ts:557-575`). So **today a connector slot named `GIT_TOKEN` fails every pooled session open** for that agent. Layer 2 fixes it.
  - **Measured on Node v24.22.3:** in `NODE_OPTIONS`, every option after a bare token is silently ignored. `NODE_OPTIONS="ax-cred:<hex> --require=/x.cjs"` starts fine and never loads `/x.cjs`. So a slot named `NODE_OPTIONS` makes `proxy-startup.ts:366-370` build `ax-cred:<hex> --require=<bootstrap>`, and the SDK subprocess silently loses the proxy bootstrap.

## Design

**Approaches considered:**
1. **Chosen:** one host predicate in `@ax/sandbox-protocol`, enforced at write, projection, pool gate and runner. The runner copy is pinned by golden vectors.
2. Only proxy-startup (the card's minimum). Rejected: it leaves the runner **process** env shadowable on all three sandbox paths, and leaves the pool's whole-assignment failure.
3. Make the sandbox-owned vars win in both sandbox providers, generalizing TASK-149's `reservedProxyEnv`. Rejected as the primary fix:
   - It is not a name rule: loader and SDK switches the sandbox never sets would still pass.
   - It would need care around the test-harness `AX_TEST_STUB_SCRIPT` passthrough and the pinned "envMap wins" HOME test.
   - Layer 2 plus Task 5's cross-reference tests cover untrusted names instead.

**Where the predicate lives:**
- `@ax/sandbox-protocol` has zero deps and plugins may import it at runtime (eslint allowlist). `chat-orchestrator`, `sandbox-k8s` and `sandbox-subprocess` already depend on it.
- `@ax/connectors` gains one workspace edge to it.
- The runner can't import it: `agent-claude-sdk-runner/src/__tests__/mcp-server-drift.test.ts` fails any `@ax/sandbox-protocol` import in runner-core except `standby.ts`'s six names. So the runner keeps a copy, verified against `packages/sandbox-protocol/src/__tests__/fixtures/credential-env-name-golden-vectors.json`. This mirrors `service-forwards-golden-vectors.json`.

**The reserved set (exact copy — both implementations use these literals):**

Inclusion rules (put them in the module comment):
1. Names the AX sandbox stamps on the runner process, or the runner forwards to the SDK by name or prefix.
2. The agent SDK's / CLI's own switches.
3. Names a loader, interpreter or shell reads to decide what code to load or run.

Matching is on `name.toUpperCase()`, so `https_proxy` and `path` are reserved too. The provider credential names are exempt, checked **first and exact-case**, so `anthropic_api_key` stays reserved.

```ts
export const PROVIDER_CREDENTIAL_ENV_NAMES: readonly string[] = ['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY'];
export const RESERVED_CREDENTIAL_ENV_PREFIXES: readonly string[] = [
  'AX_', 'GIT_', 'LC_', 'NODE_', 'SSL_',                 // 1
  'CLAUDE', 'ANTHROPIC_', 'DISABLE_',                     // 2 (CLAUDE has no '_': covers CLAUDECODE)
  'LD_', 'DYLD_', 'NPM_CONFIG_', 'PYTHON', 'PERL5', 'PERL_', 'RUBY_', 'BASH_', // 3
];
export const RESERVED_CREDENTIAL_ENV_NAMES: readonly string[] = [
  'PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'USER', 'USERNAME', 'LOGNAME', 'LANG', 'LANGUAGE', // 1
  'TZ', 'TERM', 'COLUMNS', 'LINES', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'DENO_CERT',
  'ENV', 'SHELL', 'SHELLOPTS', 'BASHOPTS', 'ZDOTDIR', 'GCONV_PATH',                          // 3
  'PERLLIB', 'RUBYOPT', 'RUBYLIB', 'RUBYPATH', 'RUBYSHELL',
];
export function isReservedCredentialEnvName(name: string): boolean {
  if (PROVIDER_CREDENTIAL_ENV_NAMES.includes(name)) return false;
  const upper = name.toUpperCase();
  return RESERVED_CREDENTIAL_ENV_NAMES.includes(upper) || RESERVED_CREDENTIAL_ENV_PREFIXES.some((p) => upper.startsWith(p));
}
```

**Deliberately NOT reserved (say so in the comment):**
- `AWS_*` / `GOOGLE_*`: real credential names. The CLI reads them only behind the reserved `CLAUDE_CODE_USE_*`.
- `OTEL_*`: inert without the reserved enable switch.
- Unprefixed numeric CLI knobs (`MAX_THINKING_TOKENS`, `MCP_TIMEOUT`): a placeholder can't parse as a number, so the worst case is a broken knob for that session, and enumerating them would only age.
- `XDG_*`, `PIP_*`, `UV_*`: no code-loading switch a fixed value can use, and the runner's floors win.
- A bare `DENO_` / `RUBY` / `PERL` prefix: that would reserve `DENO_DEPLOY_TOKEN` and `RUBYGEMS_API_KEY`.

**Accepted false positives:** `GIT_TOKEN`, `NODE_AUTH_TOKEN`, `PYTHONANYWHERE_*`, `ANTHROPIC_ADMIN_KEY`. The refusal message asks for a rename.

**Behavior for stored connectors with a now-reserved slot:**
- The read path is unchanged: the row still opens and lists (no `corrupt-row`, no vanishing).
- At spawn the bare env stamp is dropped, with a host warning. MCP header bindings and git wiring keep working, because they use the per-connector namespaced placeholder, not the env name.
- Saving the connector is refused until the slot is renamed.

**`CLAUDE_CODE_OAUTH_TOKEN` is NOT exempt.** Provider credentials are API-key-only, and the claude-sdk runner already requires `ANTHROPIC_API_KEY`. Exempting it would let a connector slot switch the CLI's auth. The CLI dev-stub doc example is corrected in Task 6.

## Global Constraints

- No third-party dependency changes. Exactly one new internal edge: `@ax/connectors` → `@ax/sandbox-protocol` (`"workspace:*"` in `dependencies`, plus `{ "path": "../sandbox-protocol" }` in `packages/connectors/tsconfig.json` `references`). Run `pnpm install --offline` after editing, and commit the `pnpm-lock.yaml` link.
- `@ax/agent-runner-core` and `@ax/agent-claude-sdk-runner` must NOT import `@ax/sandbox-protocol` (only `standby.ts`'s existing six names). The runner copy reads the fixture by repo-root-relative path.
- Tests resolve workspace deps from `dist/`. Run `pnpm --filter @ax/sandbox-protocol build` before running chat-orchestrator, connectors or sandbox-* tests, and `pnpm --filter @ax/agent-runner-core build` before `@ax/agent-claude-sdk-runner` tests. Put `--filter` BEFORE the script name.
- Run `pnpm --filter <pkg> exec tsc --noEmit -p .` (or the package `build`) alongside vitest. vitest tolerates undeclared deps; tsc doesn't.
- A 400, tool error or log line echoes a caller-chosen slot name only if it matches `^[A-Za-z_][A-Za-z0-9_]{0,63}$`. The runner stderr line `JSON.stringify`s names.
- No hook, IPC or wire payload changes, so no boundary review is needed. The PR needs the `## Security review` note (draft at the end).
- Memory rows go to `.claude/memory/<kind>/2026-11-30-TASK-894.md` shards only, never a root archive.

## Review Focus

1. **Mixed-case names through `connectors:upsert`** (`https_proxy`, `path`, `Node_Options`; upsert has no SCREAMING_SNAKE check). Each layer must treat them as reserved. Tests: Task 1 vectors; Task 3 projection (`https_proxy`); Task 4 write funnel (`https_proxy`).
2. **Provider key under a reserved prefix.** `ANTHROPIC_API_KEY` must still pass the bootstrap gate, the projection and the runner, or every Anthropic session dies at boot. Tests: Task 1 vectors + bootstrap acceptance; Task 2 cross-ref + the existing direct-mode tests; Task 3 cross-ref.
3. **Stored `GIT_TOKEN` connector on the warm pool.** After the change the slot is dropped before the bootstrap gate, so the pooled session opens, while the connector's git wiring placeholder still reaches its entry. Test: Task 3 (projection drops `GIT_TOKEN`, keeps `GITHUB_TOKEN`); Task 1 (bootstrap still refuses `GIT_TOKEN` if one ever arrives).
4. **Hostile slot text in the refusal.** `NODE_OPTIONS\n<b>x</b>` (allowed by upsert's `z.string()`) must not be echoed. Test: Task 4.
5. **Placeholder-shaped `NODE_OPTIONS` reaching the runner.** It must not swallow the proxy-bootstrap `--require` (measured Node behavior above). Test: Task 2.

---

## Task 1: Reserved-name predicate, golden vectors, and the pool bootstrap gate `[tier: sensitive]` — security-checklist

**Files:**
- Create: `packages/sandbox-protocol/src/credential-env-names.ts`
- Modify: `packages/sandbox-protocol/src/index.ts` (add `export * from './credential-env-names.js';`)
- Modify: `packages/sandbox-protocol/src/bootstrap.ts:80-92` (`allowedBootstrapEnv`)
- Modify: `packages/sandbox-protocol/src/git-credentials.ts:5-12` (stale example; see Step 7)
- Create: `packages/sandbox-protocol/src/__tests__/fixtures/credential-env-name-golden-vectors.json`
- Create: `packages/sandbox-protocol/src/__tests__/credential-env-name-drift.test.ts`
- Modify: `packages/sandbox-protocol/src/__tests__/bootstrap.test.ts`

**Interfaces — Produces (used by Tasks 2–5):**
- `isReservedCredentialEnvName(name: string): boolean`
- `PROVIDER_CREDENTIAL_ENV_NAMES`, `RESERVED_CREDENTIAL_ENV_PREFIXES`, `RESERVED_CREDENTIAL_ENV_NAMES` (all `readonly string[]`), exported from `@ax/sandbox-protocol`.
- Fixture shape: `{ "note": string, "vectors": Array<{ "desc": string, "name": string, "expect": "reserved" | "allowed" }> }`.

- [ ] **Step 1: Write the fixture.** It must include at least these vectors. Each `desc` is a few words saying why.
  - `reserved` — one per prefix: `AX_AUTH_TOKEN`, `GIT_TOKEN`, `LC_ALL`, `NODE_OPTIONS`, `SSL_CERT_FILE`, `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD`, `ANTHROPIC_BASE_URL`, `DISABLE_PROMPT_CACHING`, `LD_PRELOAD`, `DYLD_INSERT_LIBRARIES`, `NPM_CONFIG_REGISTRY`, `PYTHONPATH`, `PERL5OPT`, `PERL_MM_OPT`, `RUBY_YJIT_ENABLE`, `BASH_ENV`.
  - `reserved` — every exact name in `RESERVED_CREDENTIAL_ENV_NAMES`.
  - `reserved` — extras: `CLAUDECODE`, `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_USE_BEDROCK`, `ANTHROPIC_AUTH_TOKEN`, `anthropic_api_key`, `https_proxy`, `path`, `Node_Options`, `LD_LIBRARY_PATH`, `NODE_AUTH_TOKEN`, `PYTHONANYWHERE_API_TOKEN`, `AX_MEMORY_ROOT`.
  - `allowed`: `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `LINEAR_API_KEY`, `GITHUB_TOKEN`, `GH_TOKEN`, `GITLAB_TOKEN`, `NPM_TOKEN`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `OPENAI_API_KEY`, `SLACK_BOT_TOKEN`, `OAUTH_CLIENT_SECRET`, `HEADER_0123456789ABCDEF0123456789ABCDEF`, `PGPASSWORD`, `DATABASE_URL`, `RUBYGEMS_API_KEY`, `DENO_DEPLOY_TOKEN`, `LDAP_PASSWORD`, `AXIOM_TOKEN`, `NODEJS_ORG_TOKEN`, `PATHWAY_API_KEY`, `HOMEBREW_GITHUB_API_TOKEN`, `USER_API_KEY`, `ENVOY_TOKEN`, `PERLIN_KEY`.

- [ ] **Step 2: Write the failing schema-side drift test** `credential-env-name-drift.test.ts`. Copy the shape of `service-forwards-drift.test.ts`, with an ARCH-11 header naming the runner side `agent-runner-core/src/__tests__/credential-env-name-drift.test.ts`.
  - `it.each(vectors)` → `expect(isReservedCredentialEnvName(v.name)).toBe(v.expect === 'reserved')`.
  - `'every reserved prefix and name has a vector'`: for each `p` of `RESERVED_CREDENTIAL_ENV_PREFIXES`, some `reserved` vector's upper-cased name starts with `p`. For each exact name, a `reserved` vector equals it.
  - `'every provider credential name has an allowed vector'`: each `PROVIDER_CREDENTIAL_ENV_NAMES` entry appears with `expect: 'allowed'`.

- [ ] **Step 3: Run it:** `pnpm --filter @ax/sandbox-protocol test -- credential-env-name-drift`. Expected: FAIL (module missing).

- [ ] **Step 4: Implement `credential-env-names.ts`** exactly as in the Design block. Add a module comment with the three inclusion rules, the not-reserved list and its reasons, and the "runner keeps an independent copy pinned by the golden vectors" cross-reference. Export from `index.ts`. Run Step 3 again. Expected: PASS.

- [ ] **Step 5: Write failing bootstrap tests** in `bootstrap.test.ts`:
  - Extend the existing `it.each([...])('rejects %s')` list with `'CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD'`, `'ANTHROPIC_BASE_URL'`, `'GIT_TOKEN'`, `'SHELL'` (value `'ax-cred:test'`).
  - `it('a credential placeholder never rides under a control name (TASK-894)')`: `assignment({ AX_AUTH_TOKEN: 'ax-cred:test' })` and `assignment({ HTTPS_PROXY: 'ax-cred:test' })` → `.success` is `false`. Both are `true` today: control names accept any value.
  - `it('provider and ordinary credential placeholders still ride (TASK-894)')`: `assignment({ ANTHROPIC_API_KEY: 'ax-cred:test', OPENROUTER_API_KEY: 'ax-cred:test', LINEAR_API_KEY: 'ax-cred:test' })` → `true`.
  - Run: expect the control-name test to FAIL.

- [ ] **Step 6: Rewrite `allowedBootstrapEnv`** to check placeholder-shaped values first. This is a security gate, so here is the body:

```ts
export function allowedBootstrapEnv(name: string, value: string): boolean {
  if (value.includes('\0') || value.length > 256 * 1024) return false;
  // TASK-894: a credential placeholder rides only under a name nobody else owns —
  // never a control name, a pinned path, a timing name, or a reserved name.
  if (value.startsWith('ax-cred:')) {
    return !controlNames.has(name) && fixedPaths[name] === undefined && !timingNames.has(name) &&
      /^[A-Z][A-Z0-9_]{0,63}$/.test(name) && !isReservedCredentialEnvName(name) &&
      /^ax-cred:[a-zA-Z0-9_-]{1,128}$/.test(value);
  }
  if (fixedPaths[name] !== undefined && value !== fixedPaths[name]) return false;
  if (timingNames.has(name)) return /^[1-9][0-9]{0,14}$/.test(value);
  if (controlNames.has(name)) return true;
  return /^GIT_CONFIG_(?:KEY|VALUE)_(?:[0-9]|[1-5][0-9]|6[0-3])$/.test(name);
}
```

  The old inline list (`AX_|NODE_|LD_|GIT_|DYLD_`, `PATH`, `BASH_ENV`, `ENV`, `SHELLOPTS`, `PYTHONPATH`, `PYTHONHOME`) is a strict subset of the new set; delete it. Run `pnpm --filter @ax/sandbox-protocol test`. Expected: all PASS, including the untouched GIT_CONFIG and fixed-path tests.

- [ ] **Step 7: Stale example.** In `git-credentials.ts`'s header, keep the TASK-14 history as written. After line 12 (`$GIT_TOKEN"`), add one parenthetical line: credentials live on connectors since TASK-100, and since TASK-894 a slot can't take a `GIT_*` name (git owns that namespace), so today's example would read `GITHUB_TOKEN`. Leave the `GIT_TOKEN` test fixtures alone: they exercise git wiring, which never reads the env name.

- [ ] **Step 8: Build and commit.** `pnpm --filter @ax/sandbox-protocol build`. Commit: `[TASK-894] One reserved-name rule for credential placeholders, and the warm-pool gate uses it`.

---

## Task 2: Runner — never forward a placeholder under a reserved name `[tier: sensitive]` — security-checklist

**Files:**
- Create: `packages/agent-runner-core/src/credential-env-names.ts` (independent copy; NOT re-exported from `index.ts`)
- Modify: `packages/agent-runner-core/src/proxy-startup.ts:88-162` (export the allowlists), `:275-309` (loop + comment), `:341-371` (CA copies + NODE_OPTIONS)
- Create: `packages/agent-runner-core/src/__tests__/credential-env-name-drift.test.ts`
- Modify: `packages/agent-runner-core/src/__tests__/proxy-startup.test.ts`
- Modify: `packages/agent-claude-sdk-runner/src/__tests__/main.test.ts:~5366-5372`

**Interfaces:**
- Consumes: Task 1's fixture file (by path only).
- Produces: runner-local `isReservedCredentialEnvName(name: string): boolean`, plus `ENV_ALLOWLIST: ReadonlySet<string>` and `ENV_ALLOWLIST_PREFIXES: readonly string[]` exported from `proxy-startup.ts`, marked as exported for the cross-reference test. `ProxyStartup`'s shape is unchanged.

- [ ] **Step 1: Write the failing runner-side drift test.** Copy `service-forwards-drift.test.ts` (runner side); the fixture is `credential-env-name-golden-vectors.json`. Same `it.each` assertion as Task 1 Step 2, against `../credential-env-names.js`. Two extra cases:
  - `'every name and prefix the runner forwards by name is reserved'`: each `ENV_ALLOWLIST` entry → `true`; each `ENV_ALLOWLIST_PREFIXES` entry `p` → `isReservedCredentialEnvName(p + 'X')` is `true`.
  - `'provider credential names are never reserved'`: `Object.values(PROVIDER_ENDPOINTS)` from `@ax/core` → each `credentialEnvVar` is `false`.

- [ ] **Step 2: Write failing setupProxy tests** in `proxy-startup.test.ts` (direct mode). Add every key they set to `ENV_KEYS_TO_SAVE`.
  - `it('does not forward a credential placeholder under a reserved name (TASK-894)')`:
    - Set `ax-cred:<32hex>` on `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD`, `CLAUDE_CODE_USE_BEDROCK`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `NODE_PATH`, `LD_LIBRARY_PATH`, `BASH_ENV`, `AX_AUTH_TOKEN`, `GIT_TOKEN` (allowlisted prefix) and `LANGUAGE` (allowlisted name). Also set `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY` and `GITHUB_TOKEN` placeholders, and `TERM='xterm'`.
    - Expect none of the reserved keys in `providerEnv`. Expect the three credentials forwarded verbatim. Expect `providerEnv.TERM === 'xterm'`. Expect `setupProxy` to resolve (never throw).
  - `it('a placeholder-shaped NODE_OPTIONS never swallows the proxy bootstrap --require (TASK-894)')`: `process.env.NODE_OPTIONS = 'ax-cred:' + 'a'.repeat(32)` → `providerEnv.NODE_OPTIONS === \`--require=${JSON.stringify(proxyBootstrapPath())}\``.
  - `it('does not copy a placeholder-shaped CA path into the SDK env (TASK-894)')`: `NODE_EXTRA_CA_CERTS` set to a placeholder → key absent from `providerEnv`.
  - **End-to-end pin, the card's exact scenario.** In `main.test.ts`, change the TASK-995 test's runner env from `'1'` to `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: 'ax-cred:' + 'c'.repeat(32)`. Extend its comment: a placeholder is the shape a connector slot carries, and before TASK-894 that value reached the SDK. Keep the `not in options.env` assertion. `setupProxy` is not mocked in that suite, and `@ax/agent-runner-core` resolves from `dist/`.
  - Run `pnpm --filter @ax/agent-runner-core test -- proxy-startup credential-env-name-drift`, then `pnpm --filter @ax/agent-runner-core build && pnpm --filter @ax/agent-claude-sdk-runner test -- main.test`. Expected: FAIL in both packages. The main.test case fails because today's runner forwards the placeholder.

- [ ] **Step 3: Implement the copy.** In `credential-env-names.ts`, put the same literals and body as Task 1. The header must say: runner-side copy, may not import `@ax/sandbox-protocol` (ARCH-11 / `mcp-server-drift.test.ts`), pinned to the host copy by the golden vectors, and changing one without the fixture turns a suite red.

- [ ] **Step 4: Change `setupProxy`:**
  - Export the two allowlists (no content change).
  - Reorder the loop so the value shape is checked first:
    - a `PLACEHOLDER_RE` value is forwarded only if `!isReservedCredentialEnvName(k)`, otherwise its name is collected;
    - otherwise `isEnvAllowed(k)` forwards as today.
  - If any names were collected, write one line: `process.stderr.write(\`runner: credential placeholder under a reserved env name not forwarded to the model SDK: ${JSON.stringify(names.sort())}\n\`)`.
  - Add a helper `inheritedNonPlaceholder(name: string): string | undefined` (returns `undefined` for an unset or `PLACEHOLDER_RE`-shaped value). Use it for the `NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE` / `DENO_CERT` copies and for `existing` in the `NODE_OPTIONS` composition.
  - Rewrite the comment at `:279-286`. Placeholders are the provider key and connector slots; skills declare none since TASK-100. They ride only under a non-reserved name. Also note the Node bare-token behavior that makes the `NODE_OPTIONS` guard necessary.
  - Run Step 2's command. Expected: PASS.

- [ ] **Step 5: End-to-end pin goes green.** `pnpm --filter @ax/agent-runner-core build && pnpm --filter @ax/agent-claude-sdk-runner test -- main.test`. Expected: PASS.

  Note: the TASK-1207 and TASK-1217 floor tests (`main.test.ts` ~3994–4112) set `CLAUDE_CODE_DISABLE_*` placeholders and still pass. They now pass for two reasons: proxy-startup drops those names first, and the floors spread after `providerEnv`. Keep them, since they pin the end state, and say so in the PR.

- [ ] **Step 6: Verify and commit.** Run `pnpm --filter @ax/agent-runner-core test`, `pnpm --filter @ax/agent-aisdk-runner test` (it consumes `providerEnv`) and `pnpm --filter @ax/agent-claude-sdk-runner test -- mcp-server-drift` (the import guard must stay green). Commit: `[TASK-894] The runner forwards a credential placeholder only under a name nobody else owns`.

---

## Task 3: Host projection drops reserved slot names `[tier: sensitive]` — security-checklist

**Files:**
- Modify: `packages/chat-orchestrator/src/credential-namespace.ts:47-53` (stale comment), `:59-75` (input type), `:115-129` (step 2 loop)
- Modify: `packages/chat-orchestrator/src/orchestrator.ts:~6100-6116` (projection call + warn)
- Test: `packages/chat-orchestrator/src/__tests__/credential-namespace.test.ts`, `packages/chat-orchestrator/src/__tests__/orchestrator.test.ts`

**Interfaces:**
- Consumes: `isReservedCredentialEnvName` and `PROVIDER_CREDENTIAL_ENV_NAMES` from `@ax/sandbox-protocol` (Task 1).
- Produces: `ProjectEnvMapInput.onReservedSlot?: (slot: { envName: string; bareSlot: string }) => void`, plus the host log event `credential_slot_env_name_reserved` with field `slots: string[]` (namespaced env names such as `connector:<id>:<slot>`).

- [ ] **Step 1: Write failing unit tests** in `credential-namespace.test.ts`:
  - `it('drops a slot whose bare name is reserved and reports it (TASK-894)')`:
    - `skillSlots`: `connector:npm:NODE_OPTIONS`, `connector:x:CLAUDE_CODE_USE_BEDROCK`, `connector:p:https_proxy`, `connector:gh:GIT_TOKEN` and `connector:gh2:GITHUB_TOKEN`, each with a placeholder in `namespacedEnvMap`.
    - Expect the output to equal `{ GITHUB_TOKEN: <ph> }` and `onReservedSlot` to have been called with the four reserved slots, in order.
  - `it('a connector slot named ANTHROPIC_API_KEY still projects when no trusted name holds it (provider key names are not reserved)')`: `trustedBareNames = {OPENROUTER_API_KEY}` → `ANTHROPIC_API_KEY` stamped.
  - `it('PROVIDER_CREDENTIAL_ENV_NAMES matches PROVIDER_ENDPOINTS and none is reserved')`: `new Set(PROVIDER_CREDENTIAL_ENV_NAMES)` equals the set of `Object.values(PROVIDER_ENDPOINTS).map((p) => p.credentialEnvVar)` (from `@ax/core`); each is `false` under `isReservedCredentialEnvName`.
  - The existing `AX_TEST_STUB_SCRIPT` passthrough test must stay green: step 1, the trusted/passthrough step, is NOT filtered.
  - Run `pnpm --filter @ax/chat-orchestrator test -- credential-namespace`. Expected: FAIL.

- [ ] **Step 2: Implement.**
  - In step 2 of `projectEnvMapToBareNames`, after the smuggled-name guard and before the trusted-wins check: `if (isReservedCredentialEnvName(bareSlot)) { input.onReservedSlot?.({ envName, bareSlot }); continue; }`.
  - Replace the false sentence at `:47-52`. Slot names come from connector capabilities (skills declare none since TASK-100). `connectors:upsert` checks no grammar, so this regex is the only shape check. Reserved names are dropped here and refused at connector write (TASK-894).
  - Run Step 1's command. Expected: PASS.

- [ ] **Step 3: Orchestrator wiring plus integration test.**
  - Test, modelled on `it('TASK-97: unions attached + owned connector hosts/creds/packages into proxy:open-session and mcpServers into sandbox installedSkills')` (~6016): `it('TASK-894: a connector slot with a reserved name never reaches the sandbox env')`.
    - Connector credentials `LINEAR_API_KEY` and `NODE_OPTIONS`; the proxy mock returns placeholders for both namespaced keys.
    - Expect `mocks.calls.lastSandboxInput.proxyConfig.envMap` to have `LINEAR_API_KEY` and lack `NODE_OPTIONS`.
    - If the suite's ctx logger is a spy, also expect `warn('credential_slot_env_name_reserved', { slots: ['connector:<id>:NODE_OPTIONS'] })`.
  - Implementation: pass `onReservedSlot: (s) => reservedSlots.push(s.envName)` and warn once when non-empty.
  - Run `pnpm --filter @ax/chat-orchestrator test`. Expected: PASS.

- [ ] **Step 4: Commit:** `[TASK-894] A connector slot can't put its placeholder under a reserved env name in the sandbox`.

---

## Task 4: Refuse reserved slot names at the connector write funnel `[tier: sensitive]` — security-checklist

**Files:**
- Modify: `packages/connectors/package.json` (dep), `packages/connectors/tsconfig.json` (reference), `pnpm-lock.yaml`
- Modify: `packages/connectors/src/store.ts:34-39` (stale comment), `:155-165` (`validateCapabilitiesForWrite`)
- Test: `packages/connectors/src/__tests__/capability-limits.test.ts` (or a new `reserved-credential-names.test.ts` beside it), `packages/connectors/src/__tests__/authored-hooks.test.ts`

**Interfaces:**
- Consumes: `isReservedCredentialEnvName` (Task 1).
- Produces: `reservedCredentialNameMessage(name: string): string`, exported from `store.ts`.

- [ ] **Step 1: Add the edge:** `"@ax/sandbox-protocol": "workspace:*"` in `dependencies`, `{ "path": "../sandbox-protocol" }` in `references`, then `pnpm install --offline`.

- [ ] **Step 2: Write failing tests.**
  - `it('validateCapabilitiesForWrite refuses a reserved credential name, and validateCapabilities (read) still returns the stored row (TASK-894)')`:
    - Refused for `NODE_OPTIONS`, `CLAUDE_CODE_USE_BEDROCK`, `GIT_TOKEN` and `https_proxy` (api-key slots): `PluginError`, code `invalid-payload`, message equal to `reservedCredentialNameMessage(name)`.
    - Not refused: `LINEAR_API_KEY`, `ANTHROPIC_API_KEY`, `HEADER_0123456789ABCDEF0123456789ABCDEF`, `OAUTH_CLIENT_SECRET`.
    - The read check still parses the `NODE_OPTIONS` spec.
  - `it('never echoes a slot name that is not a plain env-var name')`: `reservedCredentialNameMessage('NODE_OPTIONS\n<b>x</b>')` starts with `A credential name is reserved` and doesn't contain `<b>`.
  - In `authored-hooks.test.ts`: `connectors:install-authored` with slot `NODE_OPTIONS` (passes `SLOT_RE`) is rejected with `invalid-payload`. That proves the untrusted, model-authored funnel.
  - Run `pnpm --filter @ax/connectors test -- capability-limits authored-hooks`. Expected: FAIL.

- [ ] **Step 3: Implement.**
  - In `validateCapabilitiesForWrite` (write only; NOT `checkCapabilities`, which the read path shares), after `checkCapabilities`: for each `caps.credentials` slot, if `isReservedCredentialEnvName(slot.slot)` then `throw invalid(reservedCredentialNameMessage(slot.slot))`.
  - Message copy (voice guide). Echo the name only if it matches `^[A-Za-z_][A-Za-z0-9_]{0,63}$`; otherwise start with `A credential name`:
    > `"${name}" is reserved: the sandbox and the agent's own tools use names like PATH, NODE_OPTIONS and CLAUDE_CODE_*, and a key saved under one could change how the agent runs. Pick a name that says what the key is for, like LINEAR_API_KEY.`
  - Fix the stale comment at `:34-39`. `@ax/skills-parser` has no `SLOT_RE` since TASK-100 and is a runtime dep here. `SLOT_RE` runs on the authored path only. Reserved names are refused on both write funnels.
  - Run Step 2's command, then `pnpm --filter @ax/connectors test` and `pnpm --filter @ax/connectors build`. Expected: PASS.

- [ ] **Step 4: Commit:** `[TASK-894] Connectors refuse a credential name the sandbox or the agent's tools already use`.

---

## Task 5: Prove the reserved set covers every name the sandboxes stamp `[tier: integration]`

**Files:**
- Test: `packages/sandbox-k8s/src/__tests__/pod-spec.test.ts` (next to `'proxy CONTROL env wins over a colliding credential slot in envMap (codex P2)'`, ~624)
- Test: `packages/sandbox-subprocess/src/__tests__/open-session.test.ts` (reuse the env-capturing setup of `'proxyConfig.envMap wins over a same-named allowlisted parent env (defense-in-depth)'`, ~792)

**Interfaces — Consumes:** `isReservedCredentialEnvName` (Task 1).

- [ ] **Step 1: k8s.** `it('TASK-894: every env name the pod spec stamps itself is a reserved credential name')`.
  - Build `buildPodSpec` with the richest input the suite already has: TCP proxy, git credentials on an installed entry, `extraEnv`, and service forwards if a fixture exists. Use `envMap: { LINEAR_API_KEY: 'ax-cred:' + '1'.repeat(32) }`.
  - Expect `env.map((e) => e.name).filter((n) => !isReservedCredentialEnvName(n))` to equal `['LINEAR_API_KEY']`.
  - Repeat with the unix-socket proxy input if the suite has one.

- [ ] **Step 2: subprocess.** Same assertion over the spawned env's keys: only `LINEAR_API_KEY` is unreserved. This covers the parent allowlist `PATH`/`HOME`/`LANG`/`LC_ALL`/`TZ`/`NODE_OPTIONS`.

- [ ] **Step 3: Run** `pnpm --filter @ax/sandbox-k8s test -- pod-spec` and `pnpm --filter @ax/sandbox-subprocess test -- open-session`. Expected: PASS.
  - If a stamped name is unreserved, add it to `RESERVED_CREDENTIAL_ENV_NAMES` in BOTH copies (Tasks 1 and 2) plus a `reserved` vector. Never weaken the test.

- [ ] **Step 4: Commit:** `[TASK-894] Pin that no sandbox-owned env name can be claimed by a credential slot`.

---

## Task 6: Correct the remaining stale prose `[tier: mechanical]`

**Files:**
- Modify: `packages/channel-web/src/lib/connector-credential-slots.ts:4-6` (comment only; no UI change)
- Modify: `packages/cli/src/dev-agents-stub.ts:76-89` (doc comment only)
- Modify: `docs/plans/2026-05-24-current-architecture.md:129` (append one clause)

- [ ] **Step 1: `connector-credential-slots.ts`.** "the same `SLOT_RE` as @ax/connectors and @ax/skills-parser" → "the same SCREAMING_SNAKE grammar `@ax/connectors` applies to authored slots". Skills-parser has none since TASK-100. Add that the connector write funnel also refuses reserved names (TASK-894). `HEADER_<hex>` and `OAUTH_CLIENT_SECRET` aren't reserved.

- [ ] **Step 2: `dev-agents-stub.ts`.** Replace the "Phase 3 — to drive the OAuth rotation path" example. Provider credentials are API keys only. The claude-sdk runner requires `ANTHROPIC_API_KEY`. Since TASK-894 the runner never forwards a credential placeholder under a `CLAUDE_*` name, so a `CLAUDE_CODE_OAUTH_TOKEN` entry never reaches the model SDK.

- [ ] **Step 3: Architecture doc, line 129.** After the TASK-687 clause, add: "and only under an env name that isn't reserved for the sandbox, the runner, the agent SDK or a loader (`isReservedCredentialEnvName`, `@ax/sandbox-protocol`: refused at connector write and at the warm-pool gate, dropped at the env projection and by the runner — TASK-894)".

- [ ] **Step 4: Verify** `pnpm --filter @ax/cli build` and `pnpm --filter @ax/channel-web exec tsc --noEmit -p .` (comment-only, so they should be no-ops). Commit: `[TASK-894] Say where credential slot names come from and which ones are reserved`.

---

## Final verification (builder, before review)

`pnpm build && pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`, then `pnpm lint`.

The Docker-backed suites need an explicit `DOCKER_HOST` (see CLAUDE.md). Report any `@ax/auth-better` teardown timeout separately, not as a pass.

## Security review (draft for the PR)

```
## Security review
- Sandbox: Narrows reach. A credential placeholder (ax-cred:<hex>, host-minted value; only the NAME is author-chosen) can no longer sit under a name the sandbox/runner own (AX_*, PATH, HOME, CLAUDE_CONFIG_DIR, proxy/CA vars, GIT_*), an agent-SDK switch (CLAUDE*, ANTHROPIC_* except the provider key names, DISABLE_*), or a loader/shell switch (LD_*, DYLD_*, NODE_*, PYTHON*, BASH_*, NPM_CONFIG_*, ENV, SHELL…). Enforced at connector write, the host env projection, the warm-pool gate and the runner's SDK-env forward. Closes: SDK switches reaching the CLI; colon-split relative loader paths (LD_LIBRARY_PATH="ax-cred:<hex>" → cwd-relative dirs); NODE_OPTIONS=<placeholder> silently dropping the proxy-bootstrap --require (measured, Node 24); slot names shadowing AX_AUTH_TOKEN/HOME/CLAUDE_CONFIG_DIR in the runner process (subprocess Object.assign-last, k8s last-entry-wins). No capability is widened; placeholder host-binding (TASK-687) is unchanged. Residual: a namespace denylist can't name every program's variables. Unprefixed numeric CLI knobs are left out on purpose (DoS-only). Trusted names (provider key, CLI requiredCredentials) bypass the projection check by design.
- Injection: Slot names are untrusted (model-authored connector_propose drafts; admin/user connectors:upsert accepts any string). They are refused on both write funnels, dropped for stored rows at projection, and echoed in the 400 only when they match ^[A-Za-z_][A-Za-z0-9_]{0,63}$. The model-facing connector_propose error stays the fixed redacted message (I9). The runner's stderr line JSON-encodes names.
- Supply chain: N/A for third-party code. No external package added or bumped. One internal workspace edge @ax/connectors → @ax/sandbox-protocol (workspace:*, zero-dep, already on the eslint runtime allowlist); the lockfile diff is that link only.
```

## Out of scope (follow-up cards, not this PR)

1. The legacy "general" connector editor shows "We couldn't save this connector. Please try again." for EVERY server 400, this refusal included (`LegacyConnectorEditDialog.tsx:~939`). It should show the server's reason.
2. `connector_propose` maps every structural reject to one fixed message, so the model can't tell that a slot name was the problem.
3. Pre-deploy: query prod for live connectors whose `capabilities.credentials[].slot` is now reserved. Their `$NAME` disappears from Bash, and renaming a slot of a multi-slot connector changes its vault ref, so the key must be re-entered.
4. Rollout skew: a new runner image's standby refuses pooled assignments carrying newly reserved names that an OLD host didn't drop. Ship host and runner from the same release.
