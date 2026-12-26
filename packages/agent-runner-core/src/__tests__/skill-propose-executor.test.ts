import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SkillProposeRequestSchema } from '@ax/ipc-protocol';
import { parseSkillManifest } from '@ax/skills-parser';
import { breakUpPlaceholders } from '../cli-placeholders.js';
import { skillMdWithToldSteps } from '../told-steps.js';
import { createSkillProposeExecutor } from '../skill-propose-executor.js';

// Drafts live under `<scratch>/.skill-draft/<id>/`. The scratch root is the session's own.

let scratch: string;
beforeEach(async () => {
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ax-skill-propose-'));
});
afterEach(async () => {
  await fs.rm(scratch, { recursive: true, force: true });
});

const FRONTMATTER = 'title: Commit style\ndescription: How we write commits.';
const STEPS = '# Commit style\n---\nUse imperative mood.\n';
const SKILL_MD = `---\n${FRONTMATTER}\n---\n${STEPS}`;

/** What this agent's list said when its sandbox opened. */
const TOLD = [
  { id: 'commit-style', title: 'Commit style', description: 'How we write commits.', connectors: ['weather'] },
  { id: 'compare-quotes', title: 'Supplier check', description: 'Compares quotes.', connectors: [] },
];

const dirOf = (id = 'commit-style') => path.join(scratch, '.skill-draft', id);

async function write(files: Record<string, string | Uint8Array>, id?: string): Promise<void> {
  for (const [name, contents] of Object.entries(files)) {
    const file = path.join(dirOf(id), name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, contents);
  }
}

/** Call the tool. `answer` is what the host says. */
function propose(input: Record<string, unknown> = {}, answer: unknown = { status: 'offered' }) {
  const call = vi.fn(async (_action: string, _payload: unknown) => answer);
  const execute = createSkillProposeExecutor({ scratchRoot: scratch, client: { call } as never, toldSkills: TOLD });
  return { call, out: execute({ id: 't1', name: 'skill_propose', input: { path: dirOf(), asked: true, ...input } }) };
}

const drafts = () => fs.readdir(path.join(scratch, '.skill-draft'));

describe('skill_propose', () => {
  it('sends the draft as it was written, and tells the agent what the host says and nothing else', async () => {
    await write({ 'SKILL.md': SKILL_MD, 'scripts/helper.py': 'print("é")\n', 'a.md': '' });
    const answer = { status: 'offered', next: 'Other people read this chat. Don’t name the skill here.' };
    const { call, out } = propose({ replaces: 'commit-style' }, answer);
    expect(await out).toEqual(answer);
    expect(call.mock.calls).toEqual([
      [
        'skill.propose',
        {
          manifestYaml: FRONTMATTER,
          bodyMd: STEPS,
          files: [
            { path: 'a.md', contents: '' },
            { path: 'scripts/helper.py', contents: 'print("é")\n' },
          ],
          asked: true,
          replaces: 'commit-style',
        },
      ],
    ]);
    expect(SkillProposeRequestSchema.safeParse(call.mock.calls[0]![1]).success).toBe(true);
  });

  // More of it in told-title.test.ts.
  it.each([
    ['a change', { replaces: 'compare-quotes' }, 'Compares quotes.'],
    ['a change of another skill', { replaces: 'commit-style' }, 'Supplier check: Compares quotes.'],
    ['a new skill', {}, 'Compares quotes.'],
  ])('takes the title that the agent’s list put in front off %s', async (_what, input, description) => {
    await write({ 'SKILL.md': '---\ntitle: Vendor check\ndescription: "Supplier check: Compares quotes."\n---\nSteps.\n' });
    const { call, out } = propose(input);
    await out;
    const { manifestYaml } = call.mock.calls[0]![1] as { manifestYaml: string };
    expect(parseSkillManifest(`name: x\n${manifestYaml}`)).toMatchObject({ value: { title: 'Vendor check', description } });
  });

  // More of it in told-steps.test.ts.
  it('takes the lines we put above a skill’s steps out again', async () => {
    await write({ 'SKILL.md': skillMdWithToldSteps(['weather'], SKILL_MD) });
    const { call, out } = propose({ replaces: 'commit-style' });
    await out;
    expect(call.mock.calls[0]![1]).toMatchObject({ bodyMd: STEPS });
  });

  it('asks for them to be taken out when the agent changed one, and sends nothing', async () => {
    await write({ 'SKILL.md': skillMdWithToldSteps(['weather', 'calendar'], SKILL_MD) });
    const { call, out } = propose({ replaces: 'commit-style' });
    await expect(out).rejects.toThrow(/aren’t part of the skill.*write what the person asked for as a step/);
    expect(call).not.toHaveBeenCalled();
  });

  it('doesn’t count them when it measures the steps', async () => {
    const longest = 'x'.repeat(512 * 1024);
    await write({ 'SKILL.md': skillMdWithToldSteps(['weather'], `---\n${FRONTMATTER}\n---\n${longest}`) });
    const { call, out } = propose({ replaces: 'commit-style' });
    await out;
    expect((call.mock.calls[0]![1] as { bodyMd: string }).bodyMd).toHaveLength(longest.length);
    await write({ 'SKILL.md': `---\n${FRONTMATTER}\n---\n${longest}y` });
    await expect(propose({ replaces: 'commit-style' }).out).rejects.toThrow(/up to 500,000 characters/);
  });

  // An agent on the Claude runner reads its skills with a joiner in every `$50`, and copies it (cli-placeholders.ts).
  it('takes the joiners we put in a skill’s text out again, everywhere, and leaves any other hidden character for the host to find', async () => {
    const told = breakUpPlaceholders('Over $50 asks Dana. !`date` `awk "{print $1}"`');
    expect(told).toContain('\u2060');
    await write({
      'SKILL.md': `---\ntitle: ${breakUpPlaceholders('The $50 rule')}\ndescription: ${breakUpPlaceholders('For $50 and up.')}\n---\n${told} And \u2060 this.`,
      'total.sh': breakUpPlaceholders('echo "$1"\n'),
    });
    const { call, out } = propose();
    await out;
    expect(call.mock.calls[0]![1]).toMatchObject({
      manifestYaml: 'title: The $50 rule\ndescription: For $50 and up.',
      bodyMd: 'Over $50 asks Dana. !`date` `awk "{print $1}"` And \u2060 this.',
      files: [{ path: 'total.sh', contents: 'echo "$1"\n' }],
    });
  });

  it('takes Windows line ends and a byte order mark', async () => {
    await write({ 'SKILL.md': `\uFEFF---\r\n${FRONTMATTER}\r\n---\r\nSteps.\r\n` });
    const { call, out } = propose();
    await out;
    expect(call.mock.calls[0]![1]).toMatchObject({ manifestYaml: FRONTMATTER, bodyMd: 'Steps.\r\n' });
  });

  // The Claude runner tells the model what an argument is for, but not its type.
  it.each([['true', true], ['false', false]])('takes the word %s for `asked`', async (word, asked) => {
    await write({ 'SKILL.md': SKILL_MD });
    const { call, out } = propose({ asked: word });
    await out;
    expect(call.mock.calls[0]![1]).toMatchObject({ asked });
  });

  it('takes a missing `asked` for a no, and nothing but true or false otherwise', async () => {
    await write({ 'SKILL.md': SKILL_MD });
    await expect(propose({ asked: 'yes' }).out).rejects.toThrow(/`asked`/);
    await expect(propose({ asked: null }).out).rejects.toThrow(/`asked`/);
    const { call, out } = propose({ asked: undefined });
    await out;
    expect(call.mock.calls[0]![1]).toMatchObject({ asked: false });
    expect(call.mock.calls[0]![1]).not.toHaveProperty('replaces');
  });

  it.each([7, '', null])('refuses %j for `replaces`', async (replaces) => {
    await write({ 'SKILL.md': SKILL_MD });
    await expect(propose({ replaces }).out).rejects.toThrow(/`replaces`/);
  });

  describe('the draft on disk', () => {
    beforeEach(() => write({ 'SKILL.md': SKILL_MD }));

    it('goes once it is offered', async () => {
      await propose().out;
      expect(await drafts()).toEqual([]);
    });

    // Thrown, because only that shows the step as failed. The agent gets the whole answer, in the words its tool told it.
    it('stays when it was refused, which is a failure with the reason for the agent', async () => {
      const refused = { status: 'refused', reason: 'Give the skill another title, then offer it again.' };
      await expect(propose({}, refused).out).rejects.toThrow(JSON.stringify(refused));
      expect(await drafts()).toEqual(['commit-style']);
    });

    it('stays when the host could not be reached', async () => {
      const call = vi.fn(async () => {
        throw new Error('host is gone');
      });
      const execute = createSkillProposeExecutor({ scratchRoot: scratch, client: { call } as never, toldSkills: TOLD });
      await expect(execute({ id: 't1', name: 'skill_propose', input: { path: dirOf(), asked: true } })).rejects.toThrow('host is gone');
      expect(await drafts()).toEqual(['commit-style']);
    });

    it('may be gone already', async () => {
      const call = vi.fn(async () => {
        await fs.rm(dirOf(), { recursive: true });
        return { status: 'offered' };
      });
      const execute = createSkillProposeExecutor({ scratchRoot: scratch, client: { call } as never, toldSkills: TOLD });
      expect(await execute({ id: 't1', name: 'skill_propose', input: { path: dirOf(), asked: true } })).toMatchObject({ status: 'offered' });
    });
  });

  describe('sends nothing, and says why, for', () => {
    async function refuses(input: Record<string, unknown>, why: RegExp): Promise<void> {
      const { call, out } = propose(input);
      await expect(out).rejects.toThrow(why);
      expect(call).not.toHaveBeenCalled();
    }

    it.each([
      ['no path', undefined],
      ['a path that isn’t text', 7],
      ['another folder', '/etc'],
      ['a way out', '/files/.skill-draft/../../etc'],
      ['a folder in the draft', '/files/.skill-draft/x/y'],
    ])('%s', (_what, p) => refuses({ path: p }, /path/));

    it('a draft in another folder', async () => {
      const other = await fs.mkdtemp(path.join(os.tmpdir(), 'ax-skill-propose-other-'));
      try {
        await fs.mkdir(path.join(other, '.skill-draft', 'x'), { recursive: true });
        await fs.writeFile(path.join(other, '.skill-draft', 'x', 'SKILL.md'), SKILL_MD);
        await refuses({ path: path.join(other, '.skill-draft', 'x') }, /skill-draft-path-not-allowed/);
      } finally {
        await fs.rm(other, { recursive: true });
      }
    });

    it('no SKILL.md, or none with frontmatter', async () => {
      await refuses({}, /SKILL\.md/);
      await write({ 'SKILL.md': '# Just steps\n' });
      await refuses({}, /`title`.*`description`.*---/);
    });

    it.each<[string, Record<string, string | Uint8Array>, RegExp]>([
      ['frontmatter that is too long', { 'SKILL.md': `---\nx: ${'x'.repeat(64 * 1024)}\n---\n` }, /frontmatter/],
      ['steps that are too long', { 'SKILL.md': `${SKILL_MD}${'x'.repeat(512 * 1024)}` }, /500,000/],
      ['a SKILL.md nobody would read', { 'SKILL.md': 'x'.repeat(3 * 1024 * 1024) }, /SKILL\.md.*too big/],
      ['a file that is too big', { 'big.md': 'x'.repeat(256 * 1024 + 1) }, /big\.md.*256 KiB/],
      ['files that are too big together', { 'a.md': 'x'.repeat(200 * 1024), 'b.md': 'x'.repeat(200 * 1024), 'c.md': 'x'.repeat(200 * 1024) }, /512 KiB/],
      ['too many files', Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`f${i}.md`, 'x'])), /16/],
      ['a picture', { 'logo.png': Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe]) }, /logo\.png.*text/],
      ['a file with a NUL', { 'a.md': 'a\0b' }, /a\.md.*text/],
      ['a SKILL.md with a NUL', { 'SKILL.md': `${SKILL_MD}\0` }, /SKILL\.md.*text/],
      ['settings for the agent', { '.claude/settings.json': '{}' }, /\.claude/],
      ['a name with capitals', { 'Notes.md': 'x' }, /Notes\.md.*lowercase/],
    ])('%s', async (_what, files, why) => {
      await write({ 'SKILL.md': SKILL_MD, ...files });
      await refuses({}, why);
      expect(await drafts()).toEqual(['commit-style']);
    });

    it('folders without end', async () => {
      await write({ 'SKILL.md': SKILL_MD });
      for (let i = 0; i < 101; i++) await fs.mkdir(path.join(dirOf(), `d${i}`));
      await refuses({}, /too many/);
    });
  });

  // The agent's own commands can put a link anywhere in its folders. Following
  // one would send a file the sandbox can read, but the agent was not given.
  describe('never follows a link', () => {
    let secret: string;
    beforeEach(async () => {
      secret = path.join(scratch, 'secret');
      await fs.mkdir(secret);
      await fs.writeFile(path.join(secret, 'SKILL.md'), SKILL_MD);
    });

    it.each([
      ['SKILL.md', async () => {
        await fs.mkdir(dirOf(), { recursive: true });
        await fs.symlink(path.join(secret, 'SKILL.md'), path.join(dirOf(), 'SKILL.md'));
      }],
      ['a file', async () => {
        await write({ 'SKILL.md': SKILL_MD });
        await fs.symlink('/etc/hosts', path.join(dirOf(), 'hosts.md'));
      }],
      ['a folder in it', async () => {
        await write({ 'SKILL.md': SKILL_MD });
        await fs.symlink(secret, path.join(dirOf(), 'more'));
      }],
      ['the draft', async () => {
        await fs.mkdir(path.dirname(dirOf()));
        await fs.symlink(secret, dirOf());
      }],
      ['the folder of drafts', async () => {
        await fs.mkdir(path.join(secret, 'commit-style'));
        await fs.writeFile(path.join(secret, 'commit-style', 'SKILL.md'), SKILL_MD);
        await fs.symlink(secret, path.join(scratch, '.skill-draft'));
      }],
    ])('for %s', async (_what, link) => {
      await link();
      const { call, out } = propose();
      await expect(out).rejects.toThrow(/link/);
      expect(call).not.toHaveBeenCalled();
      expect(await fs.readFile(path.join(secret, 'SKILL.md'), 'utf8')).toBe(SKILL_MD);
    });
  });

  it('doesn’t wait on something that isn’t a file', async () => {
    await fs.mkdir(dirOf(), { recursive: true });
    execFileSync('mkfifo', [path.join(dirOf(), 'SKILL.md')]);
    await expect(propose().out).rejects.toThrow(/SKILL\.md/);
  });
});
