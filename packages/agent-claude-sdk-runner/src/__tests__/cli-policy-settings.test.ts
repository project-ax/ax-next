import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { buildPolicySettings } from '../cli-policy-settings.js';

const PLACEHOLDER = `ax-cred:${'0a'.repeat(16)}`;

describe('buildPolicySettings', () => {
  it("turns off commands in a skill's text, and hooks that aren't ours", () => {
    expect(buildPolicySettings(PLACEHOLDER)).toMatchObject({
      disableSkillShellExecution: true,
      strictPluginOnlyCustomization: ['hooks'],
    });
  });

  it("has the CLI run a command that prints the key's placeholder and nothing else", () => {
    const { apiKeyHelper } = buildPolicySettings(PLACEHOLDER);
    expect(execFileSync('/bin/sh', ['-c', apiKeyHelper ?? ''], { env: {}, encoding: 'utf8' })).toBe(`${PLACEHOLDER}\n`);
  });

  it.each([
    ['nothing', undefined],
    ['a real key', 'sk-ant-real-looking-key'],
    ['a placeholder and a command', `${PLACEHOLDER}; id`],
    ['a placeholder and another line', `${PLACEHOLDER}\nid`],
  ])('refuses to make a command of %s, and does not say what it got', (_label, key) => {
    expect(() => buildPolicySettings(key)).toThrow(/^the API key is not an ax-cred:<32-hex> placeholder$/);
  });
});
