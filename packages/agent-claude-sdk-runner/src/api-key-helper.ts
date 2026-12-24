// ---------------------------------------------------------------------------
// The CLI gets its API key from a command we give it, not from its env.
//
// The key is a placeholder: the credential proxy swaps it for the real one on the
// way out, and only for Anthropic's address. The CLI can read it from
// `ANTHROPIC_API_KEY` or have a command print it (`apiKeyHelper`). The difference
// is what the CLI does as it starts.
//
// An organization can set settings for the CLI at Anthropic. With a key in its env
// the CLI asks for them, and keeps a copy in `$CLAUDE_CONFIG_DIR/remote-settings.json`.
// The agent's shell can write there, and that let it in twice:
//   - The copy outranks every other policy, ours included (cli-policy-settings.ts).
//     While the CLI has none in memory, because it couldn't fetch any, it takes the
//     file as it finds it. One the agent wrote turned commands in a skill's text
//     back on and switched off all of AX's hooks.
//   - When the answer comes, even "there are none", the CLI reads all its settings
//     files again. So it does when it gives up, if it had a copy. The first turn
//     doesn't wait for this, so a slow answer finds what the agent has written by
//     then: a planted `settings.json` set the CLI's env and ran a command.
// `ConfigChange` (config-change.ts) hears of neither, and couldn't stop it.
//
// With a helper the CLI doesn't ask, as Anthropic documents
// (https://code.claude.com/docs/en/server-managed-settings, "Platform availability"),
// and it never opens the copy. An organization that did set settings there doesn't
// reach AX's agents with them. AX's own policy decides.
//
// Two things make it hold:
//   - The name is out of the CLI's env (session-options.ts). A key there wins over
//     the helper, and the CLI asks again.
//   - The helper is in the policy settings, so one the agent writes to a settings
//     file doesn't replace it.
//
// What else changes, on CLI 2.1.119:
//   - Requests carry the placeholder twice, as `X-Api-Key` and as `Authorization:
//     Bearer`. The proxy swaps both. Nothing else in them differs.
//   - The CLI doesn't ask Anthropic for its organization's limits on CLI features
//     either (`/api/claude_code/policy_limits`).
//   - The agent's commands no longer see `ANTHROPIC_API_KEY`, because Bash gets the
//     CLI's env. Nothing AX ships reads it there (SECURITY.md).
//
// The CLI runs the helper as it starts, and the first request waits for it. It keeps
// the answer for five minutes, then runs the helper again while it goes on with the
// old one. If that run is slow, fails or is killed by Stop, it keeps the old one.
//
// `api-key-helper-real-sdk.e2e.test.ts` checks both ways in, what the agent can
// plant, what goes out, Stop and resume, on the real CLI.
// ---------------------------------------------------------------------------

/**
 * The command that prints the key's placeholder. `/bin/sh` runs it. The placeholder
 * goes in as it is, so main.ts has checked its exact shape: `ax-cred:` and 32 hex digits.
 */
export function buildApiKeyHelper(apiKeyPlaceholder: string): string {
  return `echo ${apiKeyPlaceholder}`;
}
