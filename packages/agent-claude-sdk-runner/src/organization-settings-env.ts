// ---------------------------------------------------------------------------
// The CLI never asks Anthropic for its organization's settings.
//
// An organization can set settings for the CLI at Anthropic. The CLI asks for them
// as it starts, and keeps a copy in `$CLAUDE_CONFIG_DIR/remote-settings.json`. The
// agent's shell can write there, and that let it in twice:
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
// The CLI doesn't ask, and never opens the copy, when
// `CLAUDE_CODE_ENTRYPOINT=local-agent`. We found nothing else that does only that:
//   - an empty copy written before the CLI starts closes the first way in and
//     opens the second one wider;
//   - another provider or another `ANTHROPIC_BASE_URL` also stops the asking, but
//     changes what the CLI sends to the model (beta features, tool search);
//   - `forceRemoteSettingsRefresh` ends the session when the request fails (from
//     the SDK's own documentation; not measured).
//
// What else the variable changes, on CLI 2.1.119:
//   - It switches on the removal of credential names (`ANTHROPIC_API_KEY`,
//     `AWS_SECRET_ACCESS_KEY`, …) from the env of Bash. Ours are placeholders and a
//     script needs them, so `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=0` keeps that off. The
//     same for MCP servers the CLI starts itself; AX has none of those.
//   - The CLI's bundled skills (`update-config`, `simplify`, …) are gone. AX refuses
//     them anyway (projected-skills.ts).
//   - The CLI also registers its `claude-code-guide` agent. That does nothing here,
//     because the Agent tool isn't loaded.
//   - Anthropic sees `local-agent` in place of `sdk-ts`, in the user agent and in
//     the first line of the system prompt.
//   - Requests are otherwise the same: model, messages, betas, tools, prompt caching,
//     API key.
//
// An organization that did set settings at Anthropic no longer reaches AX's agents
// with them. AX's own policy decides.
//
// Ordering contract: session-options.ts spreads this in the same floor as
// buildBundledSkillsEnv(), after ...providerEnv, so nothing forwarded undoes it.
// The SDK sets `CLAUDE_CODE_ENTRYPOINT` only when it is missing.
//
// `organization-settings-real-sdk.e2e.test.ts` checks both ways in, and what else
// changes, on the real CLI; `bundled-skills-real-sdk.e2e.test.ts` checks the skills.
// ---------------------------------------------------------------------------

export function buildOrganizationSettingsEnv(): Record<string, string> {
  return {
    CLAUDE_CODE_ENTRYPOINT: 'local-agent',
    CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '0',
  };
}
