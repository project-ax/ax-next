/**
 * Keeps the real CLI off the internet: what it sends anywhere but this machine goes
 * to a port nobody listens on. `ANTHROPIC_BASE_URL` is not enough. As the CLI ends it
 * asks `https://api.anthropic.com` whether to send metrics, whatever that says, with
 * the key it has.
 *
 * vitest.config.ts puts this in the test process's own env, so a CLI has it however a
 * test starts one, unless the test builds the CLI's env from nothing. Then it goes in
 * there. The lowercase names are empty because the CLI reads them first, and the
 * developer's shell may have them.
 */
export const OFFLINE_ENV = {
  HTTPS_PROXY: 'http://127.0.0.1:9',
  HTTP_PROXY: 'http://127.0.0.1:9',
  NO_PROXY: '127.0.0.1,localhost',
  https_proxy: '',
  http_proxy: '',
  no_proxy: '',
};

/**
 * The test process's env minus `CLAUDECODE` and every `CLAUDE_*` and
 * `ANTHROPIC_*` variable. Run from inside a Claude Code session (as builders
 * do), the parent's `CLAUDECODE` / `CLAUDE_CODE_*` flags reach the spawned CLI
 * and change its built-in set (measured: an agent-teams flag drops
 * Monitor/PushNotification/RemoteTrigger and lists ToolSearch at init), so
 * DRIFT would measure the caller, not the SDK. A parent
 * `CLAUDE_CODE_USE_BEDROCK`/`_VERTEX` or `CLAUDE_CODE_ENTRYPOINT` would also
 * reroute or re-identify the CLI.
 *
 * And minus `XDG_CONFIG_HOME`, which sends the CLI to another folder than the
 * test's home for a login. GitHub's machines set it. A sandbox has none.
 *
 * That is a denylist, not everything the CLI reads. Other
 * variables it honours pass through untouched: `ENABLE_TOOL_SEARCH`,
 * `MAX_THINKING_TOKENS`, `DISABLE_*`, `MCP_*` and the like. A test that
 * depends on one of those being unset has to delete it itself.
 *
 * Returns a NEW object and never mutates its input.
 */
export function stripClaudeCodeEnv(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    if (k === 'CLAUDECODE' || k === 'XDG_CONFIG_HOME' || k.startsWith('CLAUDE_') || k.startsWith('ANTHROPIC_')) continue;
    out[k] = v;
  }
  return out;
}
