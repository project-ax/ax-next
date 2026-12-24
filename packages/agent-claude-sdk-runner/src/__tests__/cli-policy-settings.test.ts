import { describe, expect, it } from 'vitest';
import { buildPolicySettings } from '../cli-policy-settings.js';

describe('buildPolicySettings', () => {
  it("turns off commands in a skill's text, and hooks that aren't ours", () => {
    expect(buildPolicySettings()).toEqual({
      disableSkillShellExecution: true,
      strictPluginOnlyCustomization: ['hooks'],
    });
  });
});
