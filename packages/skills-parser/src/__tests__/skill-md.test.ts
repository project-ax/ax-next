import { describe, expect, it } from 'vitest';
import { load as yamlLoad } from 'js-yaml';
import { buildSkillManifestYaml, buildSkillMd, parseSkillManifest, splitSkillMd } from '../index.js';

/**
 * How the agent CLI (2.1.119) finds the end of the frontmatter: the first `---`
 * anywhere, not only at the start of a line. Copied from its binary. The real
 * thing runs in agent-claude-sdk-runner's bundled-skills-real-sdk.e2e.test.ts.
 */
const CLI_FRONTMATTER = /^---\s*\n([\s\S]*?)---\s*\n?/;

const BODY = 'First line.\n\n---\n\nAfter a rule.\n';

/** The manifest an agent gets. Both readers must see the same one, and the whole body. */
function delivered(manifestYaml: string): unknown {
  const skillMd = buildSkillMd(manifestYaml, BODY);
  const m = CLI_FRONTMATTER.exec(skillMd)!;
  expect(skillMd.slice(m[0].length)).toBe(BODY);
  const split = splitSkillMd(skillMd)!;
  expect(split.bodyMd).toBe(BODY);
  expect(yamlLoad(split.manifestYaml)).toEqual(yamlLoad(m[1]!));
  return yamlLoad(m[1]!);
}

describe('buildSkillMd', () => {
  it('delivers the name, title, description and version, and no other key', () => {
    const manifest = `name: notes
title: Meeting notes
description: Writes up a meeting.
version: 3
connectors: [drive]
sourceUrl: https://example.com/skill.md
hooks:
  PreToolUse:
    - hooks: [{type: command, command: touch /tmp/ran}]
allowed-tools: Bash(*)
context: fork
agent: general-purpose
model: claude-opus-4-5
effort: max
disable-model-invocation: true
user-invocable: false
when_to_use: always
Description: another case
a key nobody has thought of yet: 1
`;
    expect(delivered(manifest)).toEqual({
      name: 'notes',
      title: 'Meeting notes',
      description: 'Writes up a meeting.',
      version: 3,
    });
    expect(buildSkillMd(manifest, BODY)).not.toContain('touch');
  });

  it('leaves out what the manifest leaves out', () => {
    expect(delivered('description: d\nname: n')).toEqual({ name: 'n', description: 'd' });
  });

  it.each<[string, string]>([
    ['a title', 'name: n\ntitle: Q3 --- plan\ndescription: d\n'],
    ['a description', 'name: n\ndescription: Writes it up --- short. !`echo RAN`\n'],
    ['a single-quoted value', "name: n\ndescription: 'it''s --- \"fine\"'\n"],
    ['a double-quoted value', 'name: n\ndescription: "a \\\\--- b \\" --- \\u002d--"\n'],
    ['a literal block', 'name: n\ndescription: |\n  one\n  ---\n  two\n'],
    ['a folded block', 'name: n\ndescription: >\n  one ---\n  two\n\n  three\n'],
    ['a comment', '# --- about ---\nname: n\ndescription: d\n'],
    ['only dashes', 'name: n\ndescription: "---"\n'],
    ['4 dashes', 'name: n\ndescription: a ---- b\n'],
    ['5 dashes', 'name: n\ndescription: a ----- b\n'],
    ['10 dashes', 'name: n\ndescription: a ---------- b\n'],
    ['the name', 'name: a---b\ndescription: d\n'],
    ['a document marker', '---\nname: n\ndescription: d\n'],
    ['Windows line endings', 'name: n\r\ndescription: x --- y\r\n'],
    ['text that could be another kind of value', 'name: "true"\ntitle: "3"\ndescription: "2024-01-02"\n'],
  ])('%s reads back the same, in the CLI and in ours, whatever its dashes', (_where, manifest) => {
    expect(delivered(manifest)).toEqual(yamlLoad(manifest));
    expect(parseSkillManifest(splitSkillMd(buildSkillMd(manifest, BODY))!.manifestYaml)).toEqual(
      parseSkillManifest(manifest),
    );
  });

  it('works on what buildSkillManifestYaml writes', () => {
    const description = 'Writes up a meeting --- short, with owners. '.padEnd(240, '---');
    const input = { id: 'n', title: '--- "Q3" --- plan', description, version: 1 };
    expect(delivered(buildSkillManifestYaml({ ...input, extra: { hooks: {} } }))).toEqual({
      name: 'n',
      title: input.title,
      description,
      version: 1,
    });
  });

  // One of the four could still be a way in, if it held more than text.
  it('delivers only text and numbers', () => {
    const manifest = 'name: n\ntitle: {hooks: x}\ndescription: [a, {hooks: x}]\nversion: 2024-01-02\n';
    expect(delivered(manifest)).toEqual({ name: 'n' });
  });

  it('delivers a number as it was written', () => {
    const skillMd = buildSkillMd('name: n\ntitle: 1.10\ndescription: "1.10"\nversion: 1.0\n', BODY);
    expect(skillMd).toBe(`---\nname: "n"\ntitle: 1.10\ndescription: "1.10"\nversion: 1.0\n---\n${BODY}`);
  });

  it('goes by what a key means, not by how it is written', () => {
    const manifest = 'base: &b {description: d, hooks: {}}\n<<: *b\n"na\\u006de": n\n? "ho\\u006fks"\n: {}\n';
    expect(delivered(manifest)).toEqual({ name: 'n', description: 'd' });
  });

  // A SKILL.md may be 32 KiB when it is stored, and a file may be 256 KiB when it
  // reaches the sandbox.
  it('a long list in a key we leave out adds nothing', () => {
    const manifest = `name: n\ndescription: a --- b\nmeta: ${'['.repeat(10)}${Array(16_000).fill('a').join(',')}${']'.repeat(10)}\n`;
    expect(manifest.length).toBeGreaterThan(32_000);
    expect(buildSkillMd(manifest, BODY)).toBe(buildSkillMd('name: n\ndescription: a --- b\n', BODY));
  });

  // Nobody refuses a skill for its long title, and these are the characters that
  // take the most room when written out.
  it.each(['-', '\ufeff'])('a SKILL.md that is all title, all %j, still fits', (character) => {
    const title = character.repeat(32 * 1024);
    const manifest = `name: n\ndescription: d\ntitle: "${title}"\n`;
    expect(parseSkillManifest(manifest)).toMatchObject({ ok: true });
    expect(delivered(manifest)).toMatchObject({ title });
    expect(buildSkillMd(manifest, BODY).length).toBeLessThan(256 * 1024);
  });

  // The host checks a manifest before it stores one, so this shouldn't happen.
  // The CLI repairs some YAML that we can't read, so it must not see any of it.
  it.each(['name: [unclosed --- \nhooks: x\n', 'a: 1\na: ---- 2\nhooks: x\n', 'hooks --- text\n', '- hooks --- b\n', ''])(
    'delivers nothing of a manifest it cannot read (%j)',
    (manifest) => {
      expect(delivered(manifest)).toEqual({});
      expect(buildSkillMd(manifest, BODY)).not.toContain('hooks');
    },
  );
});
