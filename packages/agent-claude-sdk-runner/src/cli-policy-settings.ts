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
// But only the CLI's highest policy counts, and one ranks above ours: the
// settings its organization has at Anthropic. It keeps a copy of them in
// `$CLAUDE_CONFIG_DIR/remote-settings.json`, and whenever it has none in memory (it
// couldn't fetch them) it takes that file as it finds it. A file the agent wrote
// there replaced our whole policy, and with `disableAllHooks` in it switched off
// AX's own hooks too. The CLI doesn't watch that file, so `ConfigChange` says
// nothing. An empty one, there before the CLI starts, is read once and kept in
// memory. It holds no policy, so ours counts, and nobody reads the file again.
//
// Not covered: an organization that really has settings at Anthropic. They
// replace ours, as the CLI means them to. It matters only if the Anthropic key an
// AX workspace uses belongs to such an organization and its settings leave these
// two out.
//
// Measured on CLI 2.1.119. `bundled-skills-real-sdk.e2e.test.ts` and
// `config-dir-mid-session-real-sdk.e2e.test.ts` check both on the real binary.
// ---------------------------------------------------------------------------

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { Settings } from '@anthropic-ai/claude-agent-sdk';

/** The CLI's policy for this session (`query()`'s `managedSettings`). */
export function buildPolicySettings(): Settings {
  return { disableSkillShellExecution: true, strictPluginOnlyCustomization: ['hooks'] };
}

/**
 * Keeps `buildPolicySettings` from being replaced by a file the agent writes.
 * Must finish before the CLI starts. A failure is the caller's to stop on: without
 * the file, the agent can write its own.
 */
export async function pinRemoteSettings(claudeConfigDir: string): Promise<void> {
  await fs.writeFile(path.join(claudeConfigDir, 'remote-settings.json'), '{}', { mode: 0o600 });
}
