// ---------------------------------------------------------------------------
// credential-env-names — the env names a credential placeholder may never take
// (TASK-894).
//
// A credential reaches the sandbox as an opaque `ax-cred:<hex>` placeholder
// under an env name. The host mints the value; the NAME comes from a connector
// capability slot, which an admin, a user or a model-authored draft chose. So
// the name is untrusted. Under the wrong name, even a fixed opaque value does
// harm: it flips an agent-SDK switch (`CLAUDE_CODE_*`, `ANTHROPIC_BASE_URL`),
// becomes colon-split relative loader paths (`LD_LIBRARY_PATH`), makes Node
// silently ignore the proxy bootstrap that follows it in `NODE_OPTIONS`, or
// shadows a name the sandbox owns (`AX_AUTH_TOKEN`, `HOME`, `HTTPS_PROXY`).
//
// A name is reserved when it meets any of three rules:
//   1. The AX sandbox stamps it on the runner process, or the runner forwards
//      it to the model SDK by name or prefix.
//   2. The agent SDK / CLI reads it as one of its own switches.
//   3. A loader, interpreter or shell reads it to decide what code to load or
//      run.
// Prefixes outlive lists: those tools add variables every release.
//
// Matching is on `name.toUpperCase()`, so `https_proxy` and `path` are reserved
// too. The provider credential names are exempt. That check runs first and is
// exact-case, so `anthropic_api_key` stays reserved.
//
// Deliberately NOT reserved:
//   - `AWS_*` / `GOOGLE_*`: real credential names. The CLI reads them only
//     behind the reserved `CLAUDE_CODE_USE_*` switches.
//   - `OTEL_*`: inert without the reserved enable switch.
//   - Unprefixed numeric CLI knobs (`MAX_THINKING_TOKENS`, `MCP_TIMEOUT`): a
//     placeholder can't parse as a number, so the worst case is one broken
//     knob for that session, and a list of them would only go stale.
//   - `XDG_*`, `PIP_*`, `UV_*`: no code-loading switch a fixed value can use,
//     and the runner's own floors win.
//   - A bare `DENO_` / `RUBY` / `PERL` prefix: it would reserve real key names
//     like `DENO_DEPLOY_TOKEN` and `RUBYGEMS_API_KEY`.
// Accepted false positives: `GIT_TOKEN`, `NODE_AUTH_TOKEN`, `PYTHONANYWHERE_*`,
// `ANTHROPIC_ADMIN_KEY`. Callers that refuse one ask for a rename.
//
// The runner keeps an independent copy (`agent-runner-core`'s
// `credential-env-names.ts`): it may not import this package (ARCH-11; only
// `standby.ts` may). Both copies run the shared golden vectors in
// `__tests__/fixtures/credential-env-name-golden-vectors.json`, so changing
// one copy without the fixture turns a suite red. Change both together.
// ---------------------------------------------------------------------------

export const PROVIDER_CREDENTIAL_ENV_NAMES: readonly string[] = Object.freeze(['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY']);
export const RESERVED_CREDENTIAL_ENV_PREFIXES: readonly string[] = Object.freeze([
  'AX_', 'GIT_', 'LC_', 'NODE_', 'SSL_',                 // 1
  'CLAUDE', 'ANTHROPIC_', 'DISABLE_',                     // 2 (CLAUDE has no '_': covers CLAUDECODE)
  'LD_', 'DYLD_', 'NPM_CONFIG_', 'PYTHON', 'PERL5', 'PERL_', 'RUBY_', 'BASH_', // 3
  'BUN_',                                                 // 3 (the agent CLI's own runtime: BUN_OPTIONS)
]);
export const RESERVED_CREDENTIAL_ENV_NAMES: readonly string[] = Object.freeze([
  'PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'USER', 'USERNAME', 'LOGNAME', 'LANG', 'LANGUAGE', // 1
  'TZ', 'TERM', 'COLUMNS', 'LINES', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'DENO_CERT',
  'ENV', 'SHELL', 'SHELLOPTS', 'BASHOPTS', 'ZDOTDIR', 'GCONV_PATH',                          // 3
  'PERLLIB', 'RUBYOPT', 'RUBYLIB', 'RUBYPATH', 'RUBYSHELL',
  'OPENSSL_CONF', 'OPENSSL_MODULES', 'OPENSSL_ENGINES',
]);

/** True when a credential placeholder may NOT ride under env name `name`. */
export function isReservedCredentialEnvName(name: string): boolean {
  if (PROVIDER_CREDENTIAL_ENV_NAMES.includes(name)) return false;
  const upper = name.toUpperCase();
  return RESERVED_CREDENTIAL_ENV_NAMES.includes(upper) || RESERVED_CREDENTIAL_ENV_PREFIXES.some((p) => upper.startsWith(p));
}
