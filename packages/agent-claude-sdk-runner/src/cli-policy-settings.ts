// ---------------------------------------------------------------------------
// Opening a skill doesn't run its commands or its hooks.
//
// The CLI runs a command written in a skill's text (`` !`command` `` or a block
// fenced with ```` ```! ````) as it opens the skill. That is not a Bash call, so
// `tool.pre-call` never sees it: no tool policy and no person's approval. And a
// shared skill is one person's text at work in another person's sandbox. With
// `disableSkillShellExecution` the model reads "[shell command execution disabled
// by policy]" in the command's place. It can still run the command with Bash,
// where the policy applies.
//
// `strictPluginOnlyCustomization: ['hooks']` does the same for `hooks:` in a skill's
// frontmatter: shell commands that run around later tool calls, unseen by the host.
// It is the second layer. `buildSkillMd` (@ax/skills-parser) doesn't deliver that
// key, but a skill the agent's shell edited can hold it. It keeps out hooks from
// settings files too. The hooks AX passes to the SDK still run.
//
// Why a setting and not a change to the text: the CLI fills in the skill's
// arguments before it looks for commands, so `` !$9`command` `` has nothing to
// find until it is too late.
//
// Why the policy tier (`managedSettings`): it is passed on the command line, so
// there is no file for the agent's shell to edit. Don't pass it as `settings` too:
// the CLI writes those to a file in /tmp, and a hook the agent added there ran.
//
// Only the CLI's highest policy counts, and the settings its organization has at
// Anthropic rank above ours. organization-settings-env.ts keeps those out.
//
// Measured on CLI 2.1.119. `bundled-skills-real-sdk.e2e.test.ts` checks both
// settings on the real binary, and `config-dir-mid-session-real-sdk.e2e.test.ts`
// that our own hooks still run.
// ---------------------------------------------------------------------------

import type { Settings } from '@anthropic-ai/claude-agent-sdk';

/** The CLI's policy for this session (`query()`'s `managedSettings`). */
export function buildPolicySettings(): Settings {
  return { disableSkillShellExecution: true, strictPluginOnlyCustomization: ['hooks'] };
}
