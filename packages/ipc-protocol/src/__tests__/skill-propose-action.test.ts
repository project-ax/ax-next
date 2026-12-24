import { describe, expect, it } from 'vitest';
import { IPC_TIMEOUTS_MS, SKILL_PROPOSE_REASON_MAX, SkillProposeRequestSchema, SkillProposeResponseSchema } from '../index.js';

const draft = {
  manifestYaml: 'title: Commit style\ndescription: How we write commits.',
  bodyMd: '# Commit style\n\nUse imperative mood.',
  files: [],
  asked: false,
};
const takes = (body: unknown): boolean => SkillProposeRequestSchema.safeParse(body).success;
const files = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `scripts/f${i}.py`, contents: 'print(1)' }));

describe('skill.propose', () => {
  it('takes a draft, with files and the skill it changes', () => {
    expect(takes(draft)).toBe(true);
    expect(takes({ ...draft, files: files(16), asked: true, replaces: 'commit-style' })).toBe(true);
  });

  it.each([
    ['no frontmatter', { manifestYaml: '' }],
    ['frontmatter that is too long', { manifestYaml: 'x'.repeat(64 * 1024 + 1) }],
    ['steps that are too long', { bodyMd: 'x'.repeat(512 * 1024 + 1) }],
    ['too many files', { files: files(17) }],
    ['nothing about who asked', { asked: undefined }],
    ['something else about who asked', { asked: 'yes' }],
    ['an empty replaces', { replaces: '' }],
  ])('refuses %s', (_what, wrong) => {
    expect(takes({ ...draft, ...wrong })).toBe(false);
  });

  // The host knows all of these from the session. A runner that names them is refused, not ignored.
  it.each(['ownerUserId', 'agentId', 'conversationId', 'kind', 'origin', 'capabilityProposal'])(
    'refuses a %s',
    (key) => {
      expect(takes({ ...draft, [key]: 'x' })).toBe(false);
    },
  );

  it('answers whether it was offered and what to do next, or what to change', () => {
    // Not every host says what to do next.
    expect(SkillProposeResponseSchema.parse({ status: 'offered' })).toEqual({ status: 'offered' });
    const offered = { status: 'offered', next: 'Say in one sentence that the card is there, then carry on.' };
    expect(SkillProposeResponseSchema.parse(offered)).toEqual(offered);
    expect(SkillProposeResponseSchema.safeParse({ ...offered, next: 'x'.repeat(SKILL_PROPOSE_REASON_MAX + 1) }).success).toBe(false);
    const refused = { status: 'refused', reason: 'Give the skill another title, then offer it again.' };
    expect(SkillProposeResponseSchema.parse(refused)).toEqual(refused);
    expect(SkillProposeResponseSchema.safeParse({ status: 'active' }).success).toBe(false);
  });

  it('IPC_TIMEOUTS_MS registers skill.propose', () => {
    expect(IPC_TIMEOUTS_MS['skill.propose']).toBe(30_000);
  });
});
