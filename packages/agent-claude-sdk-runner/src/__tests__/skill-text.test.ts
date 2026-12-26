import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { breakUpPlaceholders } from '@ax/agent-runner-core';
import { keepSkillTextAsWritten } from '../skill-text.js';
import { removeTree } from './scripted-model.js';

// What the CLI makes of the result is in skill-text-real-sdk.e2e.test.ts.

let cfg: string;
beforeEach(async () => {
  cfg = await fs.mkdtemp(path.join(os.tmpdir(), 'ax-skill-text-'));
});
afterEach(() => removeTree(cfg));

const HEAD = '---\nname: refunds\ndescription: "Refunds over $50."\n---\n';
const STEPS = 'Over $50 asks Dana.\n---\nThen `echo "$1"`.\n';

const file = (id: string, name = 'SKILL.md') => path.join(cfg, 'skills', id, name);
/** As every way into a sandbox leaves a skill: its files 0444, its folder 0555. */
async function put(id: string, files: Record<string, string>): Promise<void> {
  await fs.mkdir(path.dirname(file(id)), { recursive: true });
  for (const [name, text] of Object.entries(files)) await fs.writeFile(file(id, name), text, { mode: 0o444 });
  await fs.chmod(path.dirname(file(id)), 0o555);
}

it('breaks up the steps of every skill in the folder and leaves the rest, and all of it as locked as it was', async () => {
  await put('refunds', { 'SKILL.md': HEAD + STEPS, 'total.sh': 'echo "$1"\n' });
  await put('cx-linear-1a2b3c4d', { 'SKILL.md': 'No frontmatter, and $5.\n' });
  await put('plain', { 'SKILL.md': `${HEAD}Nothing to break up.\n` });
  await fs.mkdir(path.join(cfg, 'skills', 'empty'));

  await keepSkillTextAsWritten(cfg);

  expect(await fs.readFile(file('refunds'), 'utf8')).toBe(HEAD + breakUpPlaceholders(STEPS));
  expect(await fs.readFile(file('refunds', 'total.sh'), 'utf8')).toBe('echo "$1"\n');
  expect(await fs.readFile(file('cx-linear-1a2b3c4d'), 'utf8')).toBe('No frontmatter, and $\u20605.\n');
  expect(await fs.readFile(file('plain'), 'utf8')).toBe(`${HEAD}Nothing to break up.\n`);
  for (const id of ['refunds', 'cx-linear-1a2b3c4d', 'plain']) {
    expect((await fs.stat(file(id))).mode & 0o777).toBe(0o444);
    expect((await fs.stat(path.dirname(file(id)))).mode & 0o777).toBe(0o555);
  }
});

it('is fine without a folder of skills, and throws when a skill can’t be read', async () => {
  await keepSkillTextAsWritten(undefined);
  await keepSkillTextAsWritten(cfg);
  await fs.mkdir(file('odd'), { recursive: true });
  await expect(keepSkillTextAsWritten(cfg)).rejects.toMatchObject({ code: 'EISDIR' });
});
