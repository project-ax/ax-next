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

/** Both readers must see the same manifest and the whole body. */
function readBack(skillMd: string): { cli: unknown; ax: unknown } {
  const m = CLI_FRONTMATTER.exec(skillMd)!;
  expect(skillMd.slice(m[0].length)).toBe(BODY);
  const split = splitSkillMd(skillMd)!;
  expect(split.bodyMd).toBe(BODY);
  return { cli: yamlLoad(m[1]!), ax: yamlLoad(split.manifestYaml) };
}

describe('buildSkillMd', () => {
  it('keeps a manifest without --- exactly as it was written', () => {
    const manifest = '# my notes\nname:   notes\ndescription: >-\n  Two -- dashes\n  are fine.\n';
    expect(buildSkillMd(manifest, BODY)).toBe(`---\n${manifest}---\n${BODY}`);
    expect(buildSkillMd('name: notes\ndescription: d', BODY)).toBe(`---\nname: notes\ndescription: d\n---\n${BODY}`);
  });

  it.each<[string, string]>([
    ['a title', 'name: n\ntitle: Q3 --- plan\ndescription: d\n'],
    ['a description', 'name: n\ndescription: Writes it up --- short. !`echo RAN`\n'],
    ['a single-quoted value', "name: n\ndescription: 'it''s --- \"fine\"'\n"],
    ['a double-quoted value', 'name: n\ndescription: "a \\\\--- b \\" --- \\u002d--"\n'],
    ['a literal block', 'name: n\ndescription: |\n  one\n  ---\n  two\n'],
    ['a folded block', 'name: n\ndescription: >\n  one ---\n  two\n\n  three\n'],
    ['a comment', '# --- about ---\nname: n\ndescription: d\n'],
    ['a key', 'name: n\ndescription: d\na---b: 1\n"q\\"---r": 2\n'],
    ['a key beside one with two dashes', 'name: n\ndescription: d\na--b: x --- y\n'],
    ['a nested key and value', 'name: n\ndescription: d\nmeta:\n  deep---key:\n    - x --- y\n    - {z---: "---"}\n'],
    ['only dashes', 'name: n\ndescription: "---"\n'],
    ['4 dashes', 'name: n\ndescription: a ---- b\n'],
    ['5 dashes', 'name: n\ndescription: a ----- b\n'],
    ['10 dashes', 'name: n\ndescription: a ---------- b\n'],
    ['the name', 'name: a---b\ndescription: d\n'],
    ['a document marker', '---\nname: n\ndescription: d\n'],
    ['Windows line endings', 'name: n\r\ndescription: x --- y\r\n'],
    ['other kinds of value', 'name: n\ndescription: x --- y\nversion: 3\nwhen: 2024-01-02\nok: true\nnone: null\nminus: [-1, -.inf]\nblob: !!binary aGk=\n'],
    ['text that is not a string', 'name: n\ndescription: x --- y\nquoted: "3"\nyes: "true"\ndate: "2024-01-02"\n'],
  ])('%s with --- reads back the same, in the CLI and in ours', (_where, manifest) => {
    const skillMd = buildSkillMd(manifest, BODY);
    const { cli, ax } = readBack(skillMd);
    expect(cli).toEqual(yamlLoad(manifest));
    expect(ax).toEqual(yamlLoad(manifest));
    expect(parseSkillManifest(splitSkillMd(skillMd)!.manifestYaml)).toEqual(parseSkillManifest(manifest));
  });

  it('works on what buildSkillManifestYaml writes', () => {
    const description = 'Writes up a meeting --- short, with owners. '.padEnd(240, '---');
    const manifest = buildSkillManifestYaml({ id: 'n', title: '--- "Q3" --- plan', description, version: 1 });
    expect(readBack(buildSkillMd(manifest, BODY)).cli).toMatchObject({ title: '--- "Q3" --- plan', description });
  });

  // Each level lists the one before it nine times: 9^12 items if written out.
  it('does not write out nested YAML aliases, and copes with YAML that contains itself', () => {
    const levels = Array.from({ length: 12 }, (_, i) =>
      i === 0 ? 'l0: &l0 [x]' : `l${i}: &l${i} [${Array(9).fill(`*l${i - 1}`).join(', ')}]`,
    );
    const manifest = `name: n\ndescription: a --- b\n${levels.join('\n')}\nloop: &a {self: *a}\n`;
    const skillMd = buildSkillMd(manifest, BODY);
    expect(skillMd.length).toBeLessThan(5_000);
    expect(readBack(skillMd).cli).toMatchObject({ description: 'a --- b', l0: ['x'] });
  });

  // A SKILL.md may be 32 KiB when it is stored, and 256 KiB when it reaches the
  // sandbox. One line per item, indented by its depth, was 12 times the original.
  it('does not outgrow the sandbox when a manifest holds a long, deep list', () => {
    const manifest = `name: n\ndescription: a --- b\nmeta: ${'['.repeat(10)}${Array(16_000).fill('a').join(',')}${']'.repeat(10)}\n`;
    expect(manifest.length).toBeGreaterThan(32_000);
    const skillMd = buildSkillMd(manifest, BODY);
    expect(skillMd.length).toBeLessThan(100_000);
    expect(readBack(skillMd).cli).toEqual(yamlLoad(manifest));
  });

  // js-yaml reads at most 100 levels, and one item per line costs a level more.
  it('reads back a list as deep as we can read', () => {
    const manifest = `name: n\ndescription: a --- b\nmeta: ${'['.repeat(98)}a${']'.repeat(98)}\n`;
    expect(readBack(buildSkillMd(manifest, BODY)).cli).toEqual(yamlLoad(manifest));
  });

  // The host checks a manifest before it stores one, so this shouldn't happen.
  // If it does, the text must still not run into the body.
  it.each(['name: [unclosed --- \n', 'a: 1\na: ---- 2\n', 'just --- text\n', '- a --- b\n'])(
    'never leaves --- in a manifest it cannot read (%j)',
    (manifest) => {
      const m = CLI_FRONTMATTER.exec(buildSkillMd(manifest, BODY))!;
      expect(m.input.slice(m[0].length)).toBe(BODY);
    },
  );
});
