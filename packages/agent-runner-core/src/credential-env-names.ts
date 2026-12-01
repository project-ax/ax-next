// ---------------------------------------------------------------------------
// credential-env-names — runner-side copy of the env names a credential
// placeholder may never take (TASK-894).
//
// setupProxy (proxy-startup.ts) forwards an `ax-cred:<32-hex>` placeholder into
// the model SDK's env on its value shape, so the NAME is the only thing left
// to check, and the name comes from a connector slot someone else chose. Under
// a reserved name even an opaque placeholder does harm: it flips an agent-SDK
// switch (`CLAUDE_CODE_*`, `ANTHROPIC_BASE_URL`), becomes colon-split relative
// loader paths (`LD_LIBRARY_PATH`), or makes Node ignore the proxy bootstrap
// that follows it in `NODE_OPTIONS`.
//
// A name is reserved when it meets any of three rules:
//   1. The AX sandbox stamps it on the runner process, or the runner forwards
//      it to the model SDK by name or prefix.
//   2. The agent SDK / CLI reads it as one of its own switches.
//   3. A loader, interpreter or shell reads it to decide what code to load or
//      run.
// Matching is on `name.toUpperCase()`. The provider credential names are
// exempt, checked first and exact-case. What is deliberately NOT reserved, and
// why, is written up in the host copy.
//
// This is an INDEPENDENT copy of `@ax/sandbox-protocol`'s
// `credential-env-names.ts`. The runner may not import that package (ARCH-11;
// only standby.ts may, and `agent-claude-sdk-runner`'s
// `mcp-server-drift.test.ts` fails the build otherwise). Both copies run the
// shared golden vectors in
// `packages/sandbox-protocol/src/__tests__/fixtures/credential-env-name-golden-vectors.json`
// (this side: `__tests__/credential-env-name-drift.test.ts`), so changing one
// copy without the fixture turns a suite red. Change both together.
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
