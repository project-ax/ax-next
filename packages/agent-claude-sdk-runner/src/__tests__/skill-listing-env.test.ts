import { describe, expect, it } from 'vitest';
import { buildSkillListingEnv } from '../skill-listing-env.js';

describe('buildSkillListingEnv', () => {
  it('gives the skill listing room for 100 skills with full descriptions', () => {
    expect(buildSkillListingEnv()).toEqual({ SLASH_COMMAND_TOOL_CHAR_BUDGET: '40000' });
  });
});
