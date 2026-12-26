import { promises as fs } from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import {
  createIpcClient,
  IpcRequestError,
  type IpcClient,
  type SkillListResponse,
  type SkillOpenResponse,
} from '@ax/ipc-protocol';
import { parseSkillManifest, splitSkillMd, titleOf } from '@ax/skills-parser';
import { materializeFetchedSkills } from '../fetched-skills.js';
import { materializeInstalledSkillsFromEnv } from '../installed-skills.js';
import { skillMdWithToldSteps } from '../told-steps.js';

type Listed = SkillListResponse['skills'][number];
type Files = SkillOpenResponse['files'];

const STUB_TEXT = "We couldn't load this skill just now. Tell the person, and carry on without it.";

let root: string;
let stderr: MockInstance<typeof process.stderr.write>;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'fetched-skills-'));
  stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await unlock(root);
  await fs.rm(root, { recursive: true, force: true });
});

async function unlock(dir: string): Promise<void> {
  await fs.chmod(dir, 0o755);
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) await unlock(path.join(dir, entry.name));
  }
}

const listed = (id: string, over: Partial<Listed> = {}): Listed => ({
  id,
  title: titleOf({ id }),
  description: `Does ${id}.`,
  connectors: [],
  revision: 'r1',
  ...over,
});
const skillMd = (id: string): string => `---\nname: ${id}\ndescription: Does ${id}.\n---\nBody of ${id}.\n`;
/** The same with our line above its steps (told-steps.ts), as the agent finds it. */
const toldMd = (id: string): string => skillMdWithToldSteps([], skillMd(id));
const textOnly = (id: string): Files => [{ path: 'SKILL.md', contents: skillMd(id) }];

/** The host, as this module sees it: a list, and what opening each id does. */
function host(
  skills: Listed[],
  open: (id: string) => Promise<unknown> | unknown = (id) => ({ id, files: textOnly(id) }),
): { client: IpcClient; opened: string[] } {
  const opened: string[] = [];
  const client = {
    call: async (action: string, payload: { id: string }) => {
      if (action === 'skill.list') return { skills };
      if (action !== 'skill.open') throw new Error(`unexpected call: ${action}`);
      opened.push(payload.id);
      return open(payload.id);
    },
  } as unknown as IpcClient;
  return { client, opened };
}

/** Every folder and file under `dir`: its mode, and a file's text. */
async function tree(dir: string, base = dir): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const mode = ((await fs.stat(full)).mode & 0o777).toString(8);
    const key = path.relative(base, full);
    if (entry.isDirectory()) {
      out[`${key}/`] = mode;
      Object.assign(out, await tree(full, base));
    } else {
      out[key] = `${mode} ${await fs.readFile(full, 'utf8')}`;
    }
  }
  return out;
}

const modeOf = async (p: string): Promise<number> => (await fs.stat(p)).mode & 0o777;
const skillText = (id: string): Promise<string> =>
  fs.readFile(path.join(root, 'skills', id, 'SKILL.md'), 'utf8');
const logs = (): Array<Record<string, unknown>> =>
  stderr.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);

async function expectStub(id: string): Promise<void> {
  expect(Object.keys(await tree(path.join(root, 'skills', id)))).toEqual(['SKILL.md']);
  expect(await skillText(id)).toContain(STUB_TEXT);
}

/** Puts a skill on disk the way connectors and built-ins arrive, which locks the folder. */
async function fromEnvironment(configDir: string, skills: Array<{ id: string; files: Files }>): Promise<void> {
  vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
  vi.stubEnv('AX_INSTALLED_SKILLS_JSON', JSON.stringify(skills));
  await materializeInstalledSkillsFromEnv();
}

describe('materializeFetchedSkills', () => {
  it('writes what the startup variable would have written, with our line above the steps', async () => {
    const files: Files = [
      ...textOnly('meeting-notes'),
      { path: 'references/style.md', contents: 'Short.' },
      { path: 'scripts/deep/run.py', contents: 'print(1)' },
    ];
    const viaEnv = path.join(root, 'env');
    const viaAx = path.join(root, 'ax');
    const told = files.map((f) => (f.path === 'SKILL.md' ? { ...f, contents: toldMd('meeting-notes') } : f));
    await fromEnvironment(viaEnv, [{ id: 'meeting-notes', files: told }]);

    const { client } = host([listed('meeting-notes')], (id) => ({ id, files }));
    expect(await materializeFetchedSkills(client, viaAx)).toMatchObject({ loaded: 1, failed: [] });

    expect(await tree(viaAx)).toEqual(await tree(viaEnv));
    expect((await tree(viaAx))['skills/']).toBe('555');
  });

  // An agent followed the old steps, from earlier in the chat, after the skill had changed.
  // And without its connectors it did the job another way, and never asked for the one it lacks.
  it('says above the steps to open the skill again next time, and which connectors it works with', async () => {
    const { client } = host([listed('wind-check', { connectors: ['weather'] }), listed('meeting-notes')]);
    await materializeFetchedSkills(client, root);
    expect(await skillText('wind-check')).toMatch(
      /\n---\n.*open the skill again with the Skill tool.*\n\nConnectors this skill works with: `weather`\. .*`request_connector`.*\n\nBody of wind-check\.\n$/,
    );
    expect(await skillText('meeting-notes')).toMatch(/\n---\n.*open the skill again with the Skill tool.*\n\nBody of meeting-notes\.\n$/);
  });

  it('adds skills beside connectors and built-ins, and locks the folder again', async () => {
    await fromEnvironment(root, [{ id: 'mail', files: textOnly('mail') }]);

    const { client } = host([listed('meeting-notes')]);
    await materializeFetchedSkills(client, root);

    expect((await fs.readdir(path.join(root, 'skills'))).sort()).toEqual(['mail', 'meeting-notes']);
    expect(await modeOf(path.join(root, 'skills'))).toBe(0o555);
    expect(await modeOf(path.join(root, 'skills', 'mail'))).toBe(0o555);
  });

  it('never asks for, or overwrites, an id that is already on disk', async () => {
    await fromEnvironment(root, [{ id: 'mail', files: textOnly('mail') }]);

    const { client, opened } = host([listed('mail'), listed('meeting-notes')], (id) => ({
      id,
      files: [{ path: 'SKILL.md', contents: 'not the connector' }],
    }));
    expect(await materializeFetchedSkills(client, root)).toMatchObject({ loaded: 1, failed: [] });

    expect(opened).toEqual(['meeting-notes']);
    expect(await skillText('mail')).toBe(skillMd('mail'));
  });

  it('opens at most 8 skills at a time, and all of them', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `skill-${i}`);
    let open = 0;
    let most = 0;
    const { client } = host(ids.map((id) => listed(id)), async (id) => {
      most = Math.max(most, (open += 1));
      await new Promise((resolve) => setTimeout(resolve, 2));
      open -= 1;
      return { id, files: textOnly(id) };
    });
    expect(await materializeFetchedSkills(client, root)).toMatchObject({ loaded: 30, failed: [] });
    expect(most).toBe(8);
    expect(await fs.readdir(path.join(root, 'skills'))).toHaveLength(30);
  });

  it('leaves the folder alone when there is nothing to fetch', async () => {
    expect(await materializeFetchedSkills(host([]).client, root)).toMatchObject({ loaded: 0, failed: [] });
    expect(await fs.readdir(root)).toEqual([]);
  });
});

describe('what the agent is told a skill is called', () => {
  const descriptionOf = async (id: string) => parseSkillManifest(splitSkillMd(await skillText(id))!.manifestYaml);

  it('is its title on the list, when the id says another one, with the rest of the skill as it was', async () => {
    const files: Files = [...textOnly('compare-quotes'), { path: 'references/style.md', contents: 'Short.' }];
    const { client } = host(
      [listed('compare-quotes', { title: 'Supplier check (Noor Haddad)' }), listed('meeting-notes')],
      (id) => ({ id, files: id === 'compare-quotes' ? files : textOnly(id) }),
    );
    await materializeFetchedSkills(client, root);

    expect(await descriptionOf('compare-quotes')).toMatchObject({
      ok: true,
      value: { description: 'Supplier check (Noor Haddad): Does compare-quotes.' },
    });
    expect(splitSkillMd(await skillText('compare-quotes'))!.bodyMd).toBe(splitSkillMd(toldMd('compare-quotes'))!.bodyMd);
    expect(await fs.readFile(path.join(root, 'skills/compare-quotes/references/style.md'), 'utf8')).toBe('Short.');
    // Not a byte of the others is touched.
    expect(await skillText('meeting-notes')).toBe(toldMd('meeting-notes'));
  });

  it('is on record as it was told: every skill of the list that is in the folder now, as a note too', async () => {
    await fromEnvironment(root, [{ id: 'mail', files: textOnly('mail') }]);
    const skills = [listed('compare-quotes', { title: 'Supplier check' }), listed('gone', { title: 'Odd one' }), listed('mail', { title: 'Post' })];
    const { client } = host(skills, (id) => (id === 'gone' ? null : { id, files: textOnly(id) }));
    const { told, failed } = await materializeFetchedSkills(client, root);
    expect(failed).toEqual(['gone']);
    expect(told).toEqual(skills.slice(0, 2));
  });
});

describe('a skill that cannot be loaded', () => {
  it('leaves a note in its place, with its real name and description, and the others load', async () => {
    const title = 'Pay: "review" #1';
    const description = "Who's paid what: 'yes', --- and {all}\nof it";
    const { client } = host([listed('salary-review', { title, description }), listed('meeting-notes')], (id) => {
      if (id === 'salary-review') throw new IpcRequestError('INTERNAL', 500, `SECRET ${title}`);
      return { id, files: textOnly(id) };
    });
    expect(await materializeFetchedSkills(client, root)).toMatchObject({ loaded: 1, failed: ['salary-review'] });

    const { manifestYaml, bodyMd } = splitSkillMd(await skillText('salary-review'))!;
    expect(parseSkillManifest(manifestYaml)).toMatchObject({
      ok: true,
      value: { id: 'salary-review', title, description: `${title}: ${description.replaceAll('\n', ' ')}` },
    });
    expect(bodyMd.trim()).toBe(STUB_TEXT);
    expect(await modeOf(path.join(root, 'skills', 'salary-review'))).toBe(0o555);
    expect(await modeOf(path.join(root, 'skills', 'salary-review', 'SKILL.md'))).toBe(0o444);
    expect(await skillText('meeting-notes')).toBe(toldMd('meeting-notes'));

    expect(logs()).toEqual([
      { event: 'skill_open_failed', skillId: 'salary-review', code: 'INTERNAL', name: 'IpcRequestError' },
    ]);
  });

  // The agent CLI ends the frontmatter at the first --- anywhere. The rest of a
  // description would become the start of the note: instructions, or a command.
  it('keeps a --- in the title or description out of the note', async () => {
    const title = 'Q3 --- plan';
    const description = 'Writes up a meeting --- short. !`echo RAN`';
    const { client } = host([listed('meeting-notes', { title, description })], () => null);
    await materializeFetchedSkills(client, root);

    const text = await skillText('meeting-notes');
    const cliFrontmatter = /^---\s*\n([\s\S]*?)---\s*\n?/.exec(text)!;
    expect(text.slice(cliFrontmatter[0].length).trim()).toBe(STUB_TEXT);
    expect(parseSkillManifest(cliFrontmatter[1]!)).toMatchObject({ ok: true, value: { title, description: `${title}: ${description}` } });
  });

  it.each<[string, unknown]>([
    ['an answer for another skill', { id: 'other', files: textOnly('other') }],
    ['no SKILL.md', { id: 'odd', files: [{ path: 'notes.md', contents: 'x' }] }],
    ['no files', { id: 'odd', files: [] }],
    ['files that are not a list', { id: 'odd', files: 'SKILL.md' }],
    ['a path out of the folder', { id: 'odd', files: [...textOnly('odd'), { path: '../../escaped.md', contents: 'x' }] }],
    ['an absolute path', { id: 'odd', files: [...textOnly('odd'), { path: '/tmp/escaped.md', contents: 'x' }] }],
    ['a connector file', { id: 'odd', files: [...textOnly('odd'), { path: '.mcp.json', contents: '{}' }] }],
    ['contents that are not text', { id: 'odd', files: [...textOnly('odd'), { path: 'a.md', contents: 1 }] }],
    // Both paths pass the checks; the second can't be written, because `a` is a file.
    ['a write that fails half-way', { id: 'odd', files: [...textOnly('odd'), { path: 'a', contents: 'x' }, { path: 'a/b', contents: 'x' }] }],
    ['no answer at all', null],
  ])('%s leaves the note, not half a skill', async (_what, answer) => {
    const { client } = host([listed('odd')], () => answer);
    expect(await materializeFetchedSkills(client, root)).toMatchObject({ loaded: 0, failed: ['odd'] });

    await expectStub('odd');
    expect((await fs.readdir(root))).toEqual(['skills']);
    expect(await modeOf(path.join(root, 'skills'))).toBe(0o555);
    expect(logs()).toEqual([expect.objectContaining({ event: 'skill_open_failed', skillId: 'odd' })]);
  });

  it('ignores a list entry whose id is not a skill id, and says how many, and ignores a repeated one', async () => {
    const { client, opened } = host([
      listed('../escaped'),
      listed('.mcp.json'),
      listed('Upper'),
      listed('meeting-notes'),
      listed('meeting-notes'),
    ]);
    expect(await materializeFetchedSkills(client, root)).toMatchObject({ loaded: 1, failed: [] });
    expect(opened).toEqual(['meeting-notes']);
    expect(await fs.readdir(root)).toEqual(['skills']);
    expect(await fs.readdir(path.join(root, 'skills'))).toEqual(['meeting-notes']);
    // Without the ids: one that isn't an id could be any text.
    expect(logs()).toEqual([{ event: 'skill_ids_refused', code: 'bad-skill-id', count: 3 }]);
  });

  describe('a skill whose folder cannot be locked is taken away again', () => {
    const skillDir = (): string => path.join(root, 'skills', 'meeting-notes');

    /** Refuses every chmod of the skill's folder, locking or unlocking, while `refuses` says so. */
    async function fetchRefusing(refuses: () => Promise<boolean>): Promise<void> {
      const files: Files = [...textOnly('meeting-notes'), { path: 'references/style.md', contents: 'Short.' }];
      const { client } = host([listed('meeting-notes')], (id) => ({ id, files }));
      const chmod = fs.chmod.bind(fs);
      vi.spyOn(fs, 'chmod').mockImplementation(async (target, mode) => {
        // The last step: the folder inside it is already locked by now.
        if (target === skillDir() && (await refuses())) throw Object.assign(new Error('no'), { code: 'EPERM' });
        return chmod(target, mode);
      });
      expect(await materializeFetchedSkills(client, root)).toMatchObject({ loaded: 0, failed: ['meeting-notes'] });
    }

    it('and leaves the note', async () => {
      await fetchRefusing(async () => (await fs.readdir(skillDir())).includes('references'));

      await expectStub('meeting-notes');
      expect(await fs.readdir(skillDir())).toEqual(['SKILL.md']);
      expect(await modeOf(skillDir())).toBe(0o555);
      expect(logs()).toEqual([expect.objectContaining({ event: 'skill_open_failed', code: 'EPERM' })]);
    });

    it('and so is the note, if that cannot be locked either', async () => {
      await fetchRefusing(async () => true);

      expect(await fs.readdir(path.join(root, 'skills'))).toEqual([]);
      expect(logs()).toEqual([
        expect.objectContaining({ event: 'skill_open_failed', code: 'EPERM' }),
        expect.objectContaining({ event: 'skill_note_failed', code: 'EPERM' }),
      ]);
    });
  });

  it('never replaces a folder that turned up while it was fetching, and still locks', async () => {
    const { client } = host([listed('meeting-notes')], async (id) => {
      await fs.mkdir(path.join(root, 'skills', id));
      await fs.writeFile(path.join(root, 'skills', id, 'SKILL.md'), 'already here');
      return { id, files: textOnly(id) };
    });
    expect(await materializeFetchedSkills(client, root)).toMatchObject({ loaded: 0, failed: ['meeting-notes'] });
    expect(await skillText('meeting-notes')).toBe('already here');
    expect(await modeOf(path.join(root, 'skills'))).toBe(0o555);
  });

  // 512 KiB of files is the most a skill can carry. Escaped as JSON that is
  // usually well under the client's 4 MiB cap, but nothing limits SKILL.md or
  // stops a file being all control characters, which JSON writes as six bytes.
  it('an answer over the size cap fails that one skill, on the real client', async () => {
    const huge = 'a\u0001'.repeat(700_000);
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const { id } = JSON.parse(Buffer.concat(chunks).toString()) as { id?: string };
        const answer =
          req.url === '/skill.list'
            ? { skills: [listed('huge'), listed('meeting-notes')] }
            : { id, files: id === 'huge' ? [{ path: 'SKILL.md', contents: huge }] : textOnly(id!) };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(answer));
      });
    });
    const socketPath = path.join(root, 'ipc.sock');
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    const client = createIpcClient({ runnerEndpoint: `unix://${socketPath}`, token: 'tok' });
    try {
      expect(await materializeFetchedSkills(client, root)).toMatchObject({ loaded: 1, failed: ['huge'] });
    } finally {
      await client.close();
      await new Promise((resolve) => server.close(resolve));
    }
    await expectStub('huge');
    expect(await skillText('meeting-notes')).toBe(toldMd('meeting-notes'));
    expect(logs()).toEqual([
      { event: 'skill_open_failed', skillId: 'huge', code: 'response-too-large', name: 'HostUnavailableError' },
    ]);
  });
});

// The folder is in the sandbox's memory, so enough big skills would use it all up.
describe('more skills than there is room for', () => {
  const ids = Array.from({ length: 30 }, (_, i) => `skill-${String(i).padStart(2, '0')}`);
  /** 1,000 bytes for every skill, whatever its id. Two bytes for each é. */
  const thousandBytes = (id: string): Files => {
    const md = skillMd(id);
    return [
      { path: 'SKILL.md', contents: md },
      { path: 'a.md', contents: 'é'.repeat(250) },
      { path: 'b.md', contents: 'x'.repeat(500 - toldMd(id).length) },
    ];
  };
  const loadedIds = async (): Promise<string[]> => {
    const texts = await Promise.all(ids.map(async (id) => [id, await skillText(id)] as const));
    return texts.filter(([id, text]) => text === toldMd(id)).map(([id]) => id);
  };

  it('loads them in list order until the room is used up, and leaves the note for the rest', async () => {
    // Later skills answer sooner, so the order they arrive in is not the list's.
    const { client, opened } = host(ids.map((id) => listed(id)), async (id) => {
      await new Promise((resolve) => setTimeout(resolve, 20 - (ids.indexOf(id) % 8) * 2));
      return { id, files: thousandBytes(id) };
    });
    expect(await materializeFetchedSkills(client, root, 5_000)).toMatchObject({ loaded: 5, failed: ids.slice(5) });

    expect(await loadedIds()).toEqual(ids.slice(0, 5));
    for (const id of ids.slice(5)) await expectStub(id);
    expect(logs()).toEqual(
      ids.slice(5).map((skillId) => ({ event: 'skill_open_failed', skillId, code: 'no-room', name: 'NoRoomError' })),
    );
    // Nothing is fetched just to be thrown away, but for what was on its way.
    expect(opened.length).toBeLessThanOrEqual(5 + 8);
  });

  it('stops at the first that does not fit, even if a later one would', async () => {
    const { client } = host(ids.slice(0, 3).map((id) => listed(id)), (id) => ({
      id,
      files: id === 'skill-01' ? thousandBytes(id) : textOnly(id),
    }));
    expect(await materializeFetchedSkills(client, root, 500)).toMatchObject({ loaded: 1, failed: ['skill-01', 'skill-02'] });
  });

  it('a skill that never answers does not hold up the others, or use any room', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let allButOne = (): void => undefined;
    const answered = new Promise<void>((resolve) => (allButOne = resolve));
    let answers = 0;
    const { client } = host(ids.map((id) => listed(id)), (id) => {
      if (id === 'skill-00') return new Promise(() => undefined);
      if ((answers += 1) === 29) allButOne();
      return { id, files: thousandBytes(id) };
    });
    const done = materializeFetchedSkills(client, root, 29_000);
    await answered;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await done).toMatchObject({ loaded: 29, failed: ['skill-00'] });
  });

  it('has room for 32 MiB', async () => {
    const quarter = 'x'.repeat(256 * 1024);
    const many = Array.from({ length: 70 }, (_, i) => `skill-${i}`);
    const { client } = host(many.map((id) => listed(id)), (id) => ({
      id,
      // 512 KiB each, SKILL.md included: 64 of them are 32 MiB.
      files: [
        { path: 'SKILL.md', contents: skillMd(id).padEnd(256 * 1024 - (toldMd(id).length - skillMd(id).length), ' ') },
        { path: 'a.md', contents: quarter },
      ],
    }));
    expect(await materializeFetchedSkills(client, root)).toMatchObject({ loaded: 64, failed: many.slice(64) });
  });
});

describe('a host that is failing or slow', () => {
  it('a failed list means no fetched skills, and says so', async () => {
    await fromEnvironment(root, [{ id: 'mail', files: textOnly('mail') }]);
    const client = {
      call: async () => {
        throw new IpcRequestError('INTERNAL', 0, 'SECRET description');
      },
    } as unknown as IpcClient;

    expect(await materializeFetchedSkills(client, root)).toEqual({ loaded: 0, failed: [], told: [], listFailed: true });
    expect(await fs.readdir(path.join(root, 'skills'))).toEqual(['mail']);
    expect(await modeOf(path.join(root, 'skills'))).toBe(0o555);
    expect(logs()).toEqual([{ event: 'skill_list_failed', code: 'INTERNAL', name: 'IpcRequestError' }]);
  });

  it('a list that never answers holds the chat for 10 seconds at most', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const client = { call: () => new Promise(() => undefined) } as unknown as IpcClient;
    const done = materializeFetchedSkills(client, root);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await done).toMatchObject({ loaded: 0, failed: [] });
    expect(logs()).toEqual([expect.objectContaining({ event: 'skill_list_failed', code: 'timeout' })]);
  });

  it('keeps what arrived in 10 seconds, leaves notes for the rest, and asks for nothing more', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ids = Array.from({ length: 20 }, (_, i) => `skill-${i}`);
    let allBusy = (): void => undefined;
    const busy = new Promise<void>((resolve) => (allBusy = resolve));
    const late: Array<() => void> = [];
    const { client, opened } = host(ids.map((id) => listed(id)), (id) => {
      if (id === 'skill-0') return { id, files: textOnly(id) };
      return new Promise((resolve) => {
        late.push(() => resolve({ id, files: textOnly(id) }));
        if (late.length === 8) allBusy();
      });
    });
    const done = materializeFetchedSkills(client, root);
    await busy;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await done).toMatchObject({ loaded: 1, failed: ids.slice(1) });

    expect(opened).toHaveLength(9);
    expect(await skillText('skill-0')).toBe(toldMd('skill-0'));
    // An answer that comes in afterwards changes nothing.
    for (const answer of late) answer();
    await new Promise((resolve) => setImmediate(resolve));
    for (const id of ids.slice(1)) await expectStub(id);
    expect(await modeOf(path.join(root, 'skills'))).toBe(0o555);
  });

  it('leaves no timer behind', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await materializeFetchedSkills(host([listed('meeting-notes')]).client, root);
    expect(vi.getTimerCount()).toBe(0);
  });
});
