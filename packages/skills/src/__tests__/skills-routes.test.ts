import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import {
  createTestHarness,
  startTestContainer,
  stopPostgresContainer,
  type TestHarness,
} from '@ax/test-harness';
import { createDatabasePostgresPlugin } from '@ax/database-postgres';
import type { Plugin, ServiceHandler } from '@ax/core';
import { splitSkillMd } from '@ax/skills-parser';
import { createValidatorSkillPlugin } from '@ax/validator-skill';
import type { Kysely } from 'kysely';
import { createBlobBundleStore } from '../blob-bundle-store.js';
import type { SkillsDatabase } from '../migrations.js';
import { createSkillsPlugin } from '../plugin.js';
import type {
  SkillPageData,
  SkillsForTurnInput,
  SkillsForTurnOutput,
  SkillsOpenInput,
  SkillsOpenOutput,
  SkillsPageData,
  SkillsScanOutput,
} from '../types.js';
import { blobStoreFakeServices } from './_blob-fake.js';
import { createFakeWeb, type Answer } from './_fake-web.js';
import { companySkills, type CompanySkills } from './_company-skills.js';
import { personSkills, type PersonSkills } from './_person-skills.js';

// The routes behind the Skills page: /api/skills and /api/skills/:id.

let container: StartedPostgreSqlContainer;
let connectionString: string;
const harnesses: TestHarness[] = [];

beforeAll(async () => {
  container = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine'));
  connectionString = container.getConnectionUri();
}, 120_000);

afterEach(async () => {
  while (harnesses.length > 0) {
    const h = harnesses.pop()!;
    const { db } = await database(h);
    await db.deleteFrom('skills_v1_skills').execute();
    await db.deleteFrom('skills_v1_user_skills').execute();
    await h.close({ onError: () => {} });
  }
});

afterAll(async () => {
  if (container) await stopPostgresContainer(container);
});

const database = (h: TestHarness) =>
  h.bus.call<unknown, { db: Kysely<SkillsDatabase> }>('database:get-instance', h.ctx(), {});

type Method = 'GET' | 'PUT' | 'DELETE';

const PEOPLE: Record<string, { id: string; displayName: string | null }> = {
  dana: { id: 'dana', displayName: 'Dana' },
  noor: { id: 'noor', displayName: 'Noor' },
};

interface Fixture {
  h: TestHarness;
  company: CompanySkills;
  personal: PersonSkills;
  /** One request, signed in as `who` (null = signed out). */
  as(who: string | null, method: Method, id?: string, body?: unknown): Promise<Answer>;
  /** GET /api/skills/:id/files */
  files(who: string | null, id: string): Promise<Answer>;
  list(who: string): Promise<SkillsPageData>;
  open(who: string, id: string): Promise<SkillPageData>;
}

interface BootOptions {
  allowUserInstalledSkills?: boolean;
  services?: Record<string, ServiceHandler>;
  plugins?: Plugin[];
}

async function boot({ allowUserInstalledSkills = true, services = {}, plugins = [] }: BootOptions = {}): Promise<Fixture> {
  const web = createFakeWeb();
  const h = await createTestHarness({
    services: {
      ...blobStoreFakeServices(),
      ...web.services,
      'auth:get-user': async (_ctx: unknown, input: unknown) =>
        PEOPLE[(input as { userId: string }).userId] ?? null,
      ...services,
    },
    plugins: [
      createDatabasePostgresPlugin({ connectionString }),
      createSkillsPlugin({ allowUserInstalledSkills }),
      ...plugins,
    ],
  });
  harnesses.push(h);
  const { db } = await database(h);
  const files = createBlobBundleStore(h.bus, h.ctx());

  const as: Fixture['as'] = async (who, method, id, body) => {
    const at = `/api/skills${id === undefined ? '' : `/${encodeURIComponent(id)}`}`;
    if (method !== 'DELETE') return web.send(who, method, at, body);
    // A delete says what the page said: whether everyone loses it too.
    const page = who === null ? undefined : ((await web.send(who, 'GET', at)).body as Partial<SkillPageData>);
    return web.send(who, method, `${at}?sharing=${page?.sharing ?? 'private'}`);
  };

  return {
    h,
    company: companySkills(db, files),
    personal: personSkills(db, files),
    as,
    files: (who, id) => web.send(who, 'GET', `/api/skills/${encodeURIComponent(id)}/files`),
    list: async (who) => (await as(who, 'GET')).body as SkillsPageData,
    open: async (who, id) => (await as(who, 'GET', id)).body as SkillPageData,
  };
}

const TITLES: Record<string, string> = { notes: 'Meeting notes', report: 'Weekly report', triage: 'Ticket triage' };

function skill(id: string, bodyMd = `Steps for ${id}\n`, extra = '') {
  return {
    id,
    description: `About ${id}`,
    manifestYaml: `name: ${id}\ntitle: ${TITLES[id] ?? id}\ndescription: About ${id}\nversion: 4\n${extra}`,
    bodyMd,
    version: 4,
  };
}

const NOT_FOUND = { status: 404, body: { error: 'not-found' } };

/** What the page sends: everything it showed, with the changes. */
async function edited(f: Fixture, who: string, id: string, changes: Partial<SkillPageData>) {
  const { title, description, steps, revision } = { ...(await f.open(who, id)), ...changes };
  return { title, description, steps, revision };
}

describe('who gets what', () => {
  it('answers 401 to someone signed out, on every route', async () => {
    const f = await boot();
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes') });
    for (const [method, id] of [['GET'], ['GET', 'notes'], ['PUT', 'notes'], ['DELETE', 'notes']] as const) {
      expect((await f.as(null, method, id)).status).toBe(401);
    }
    expect(await f.personal.get('noor', 'notes')).not.toBeNull();
  });

  it("lists your own and the company's, with who shared each, and no one's user id", async () => {
    const f = await boot();
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('triage') });
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes') });
    await f.company.upsert({ ...skill('notes'), authorUserId: 'noor' });
    await f.company.upsert({ ...skill('report'), authorUserId: 'dana' });
    await f.company.upsert({ ...skill('old'), authorUserId: 'gone-person' });

    const about = { worksWith: [] };
    expect(await f.list('noor')).toEqual({
      canTeach: true,
      skills: [
        { id: 'notes', title: 'Meeting notes', description: 'About notes', mine: true, author: null, sharing: 'shared', ...about },
        { id: 'triage', title: 'Ticket triage', description: 'About triage', mine: true, author: null, sharing: 'private', ...about },
        { id: 'old', title: 'old', description: 'About old', mine: false, author: null, sharing: 'shared', ...about },
        { id: 'report', title: 'Weekly report', description: 'About report', mine: false, author: 'Dana', sharing: 'shared', ...about },
      ],
    });
    // Noor's own copy that she never shared says nothing to anyone else.
    expect((await f.list('dana')).skills.map((s) => s.id)).toEqual(['notes', 'old', 'report']);
  });

  it("isn't shared when the company's copy with that id is someone else's", async () => {
    const f = await boot();
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes') });
    await f.company.upsert({ ...skill('notes'), authorUserId: 'dana' });
    expect((await f.list('noor')).skills).toMatchObject([
      { id: 'notes', mine: true, sharing: 'private' },
      { id: 'notes-company', title: 'Meeting notes (Dana)', mine: false, author: 'Dana' },
    ]);
  });

  it('has the ids, titles and order the agents get', async () => {
    const f = await boot();
    for (const id of ['notes', 'triage']) await f.personal.upsert({ ownerUserId: 'noor', ...skill(id, 'Noor') });
    for (const id of ['notes', 'report']) {
      await f.company.upsert({ ...skill(id, 'Dana'), authorUserId: 'dana' });
    }
    const turn = await f.h.bus.call<SkillsForTurnInput, SkillsForTurnOutput>('skills:for-turn', f.h.ctx(), {
      userId: 'noor',
      outsider: false,
    });
    const page = (await f.list('noor')).skills;
    expect(page.map((s) => [s.id, s.title])).toEqual(turn.skills.map((s) => [s.id, s.title]));
    // Each listed id opens the skill it names, even when it's stored under another one.
    expect(page.map((s) => s.id)).toContain('notes-company');
    expect((await f.open('noor', 'notes')).steps).toBe('Noor');
    expect((await f.open('noor', 'notes-company')).steps).toBe('Dana');
  });

  it('lists nothing an agent couldn’t open: a skill nobody can read is on neither list', async () => {
    const f = await boot();
    const kept = ['notes', 'triage'];
    for (const id of [...kept, 'broken']) {
      await f.personal.upsert({ ownerUserId: 'noor', ...skill(id, `Noor’s ${id}`) });
      await f.company.upsert({ ...skill(id === 'broken' ? 'broken-too' : id, `Dana’s ${id}`), authorUserId: 'dana' });
    }
    const { db } = await database(f.h);
    const manifest_yaml = 'name: [\n';
    await db.updateTable('skills_v1_user_skills').set({ manifest_yaml }).where('skill_id', '=', 'broken').execute();
    await db.updateTable('skills_v1_skills').set({ manifest_yaml }).where('skill_id', '=', 'broken-too').execute();
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);

    const page = (await f.list('noor')).skills;
    expect(page.map((s) => s.id).sort()).toEqual(['notes', 'notes-company', 'triage', 'triage-company']);
    for (const { id, title, mine } of page) {
      const { files } = await f.h.bus.call<SkillsOpenInput, SkillsOpenOutput>('skills:open', f.h.ctx(), { userId: 'noor', outsider: false, id });
      const text = splitSkillMd(files.find((file) => file.path === 'SKILL.md')!.contents)!;
      expect(text.bodyMd, id).toBe(`${mine ? 'Noor’s' : 'Dana’s'} ${id.replace('-company', '')}`);
      expect(title.startsWith(TITLES[id.replace('-company', '')]!)).toBe(true);
    }
  });

  it("answers 404 for someone else's private skill: to read, save or delete", async () => {
    const f = await boot();
    await f.personal.upsert({ ownerUserId: 'dana', ...skill('notes') });
    const save = await edited(f, 'dana', 'notes', { steps: 'taken over' });

    expect(await f.as('noor', 'GET', 'notes')).toEqual(NOT_FOUND);
    expect(await f.as('noor', 'PUT', 'notes', save)).toEqual(NOT_FOUND);
    expect(await f.as('noor', 'DELETE', 'notes')).toEqual(NOT_FOUND);
    // The same answer as for one that doesn't exist.
    expect(await f.as('noor', 'GET', 'nothing')).toEqual(NOT_FOUND);
    expect((await f.personal.get('dana', 'notes'))?.bodyMd).toBe('Steps for notes\n');
  });

  it("won't change or delete a company skill here", async () => {
    const f = await boot();
    await f.company.upsert({ ...skill('report'), authorUserId: 'dana' });
    const save = await edited(f, 'noor', 'report', { steps: 'mine now' });

    expect((await f.as('noor', 'PUT', 'report', save)).status).toBe(403);
    expect((await f.as('noor', 'DELETE', 'report')).status).toBe(403);
    expect((await f.company.get('report'))?.bodyMd).toBe('Steps for report\n');
  });

  it("won't do it to one listed under another id either, and leaves your own with its stored id alone", async () => {
    const f = await boot();
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes', 'Noor') });
    await f.company.upsert({ ...skill('notes', 'Dana'), authorUserId: 'dana' });
    const save = await edited(f, 'noor', 'notes-company', { steps: 'mine now' });
    const own = await f.personal.get('noor', 'notes');

    expect((await f.as('noor', 'PUT', 'notes-company', save)).status).toBe(403);
    expect((await f.as('noor', 'PUT', 'notes-company', { ...save, anyway: 'unsafe' })).status).toBe(403);
    expect((await f.as('noor', 'DELETE', 'notes-company')).status).toBe(403);
    expect(await f.personal.get('noor', 'notes')).toEqual(own);
    expect((await f.company.get('notes'))?.bodyMd).toBe('Dana');
  });

  it.each(['.', '..', '', '%E0%A4%A', '../offers', 'notes/', 'NOTES', '__proto__', 'notes\0'])(
    'answers 404 to the id %j',
    async (id) => {
      const f = await boot();
      await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes') });
      const save = await edited(f, 'noor', 'notes', {});
      expect(await f.as('noor', 'GET', id)).toEqual(NOT_FOUND);
      expect(await f.as('noor', 'PUT', id, save)).toEqual(NOT_FOUND);
      expect(await f.as('noor', 'DELETE', id)).toEqual(NOT_FOUND);
    },
  );
});

describe('the files of a skill', () => {
  const FILES = [
    { path: 'a.md', contents: 'A = 1\n' },
    { path: 'scripts/b.py', contents: 'print("é")\n' },
  ];

  it('are named on its page, and can be read in full by whoever can read the skill', async () => {
    const f = await boot();
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes'), files: FILES });
    await f.company.upsert({ ...skill('report'), authorUserId: 'dana', files: FILES.slice(1) });
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('triage') });

    expect((await f.open('noor', 'notes')).files).toEqual(['a.md', 'scripts/b.py']);
    expect(await f.files('noor', 'notes')).toEqual({ status: 200, body: { files: FILES } });
    expect((await f.open('noor', 'report')).files).toEqual(['scripts/b.py']);
    expect(await f.files('noor', 'report')).toEqual({ status: 200, body: { files: FILES.slice(1) } });
    expect((await f.open('noor', 'triage')).files).toEqual([]);
    expect(await f.files('noor', 'triage')).toEqual({ status: 200, body: { files: [] } });
  });

  it('are the ones of the skill it lists, even when that is stored under another id', async () => {
    const f = await boot();
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes'), files: [{ path: 'mine.md', contents: 'mine' }] });
    await f.company.upsert({ ...skill('notes'), authorUserId: 'dana', files: [{ path: 'hers.md', contents: 'hers' }] });
    expect((await f.files('noor', 'notes')).body).toEqual({ files: [{ path: 'mine.md', contents: 'mine' }] });
    expect((await f.files('noor', 'notes-company')).body).toEqual({ files: [{ path: 'hers.md', contents: 'hers' }] });
  });

  it('are a 404 wherever the skill is one, and need someone signed in', async () => {
    const f = await boot();
    await f.personal.upsert({ ownerUserId: 'dana', ...skill('notes'), files: FILES });
    expect((await f.files(null, 'notes')).status).toBe(401);
    for (const id of ['notes', 'nothing', '..', '__proto__', 'notes\0']) expect(await f.files('noor', id)).toEqual(NOT_FOUND);
  });

  it('stay readable where people may not teach skills', async () => {
    const f = await boot({ allowUserInstalledSkills: false });
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes'), files: FILES });
    expect(await f.files('noor', 'notes')).toEqual({ status: 200, body: { files: FILES } });
  });
});

describe('when people may not teach skills', () => {
  it('says so, refuses a save, and still lets you delete', async () => {
    const f = await boot({ allowUserInstalledSkills: false });
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes') });
    expect((await f.list('noor')).canTeach).toBe(false);

    const save = await edited(f, 'noor', 'notes', { steps: 'new' });
    expect((await f.as('noor', 'PUT', 'notes', save)).status).toBe(403);
    expect((await f.open('noor', 'notes')).steps).toBe('Steps for notes\n');

    expect((await f.as('noor', 'DELETE', 'notes')).status).toBe(204);
    expect((await f.list('noor')).skills).toEqual([]);
  });
});

describe('what a skill works with', () => {
  const EXTRA = 'connectors:\n  - help-desk\n  - secret-thing\n  - mail\n  - mail\n';

  it('names the connectors you know, in the skill’s order, and leaves out the rest', async () => {
    const list = vi.fn(async (_ctx: unknown, _input: unknown) => ({
      connectors: [
        { id: 'mail', name: 'Mail' },
        { id: 'help-desk', name: 'Help\ndesk' },
        { id: 'secret-thing', name: ' ' },
        { id: 'other', name: 'Other' },
      ],
    }));
    const f = await boot({ services: { 'connectors:list': list } });
    await f.company.upsert({ ...skill('report', 'x', EXTRA), authorUserId: 'dana' });
    const worksWith = [
      { id: 'help-desk', name: 'Help desk' },
      { id: 'mail', name: 'Mail' },
    ];
    expect((await f.list('noor')).skills).toMatchObject([{ worksWith }]);
    expect(await f.open('noor', 'report')).toMatchObject({ worksWith });
    expect(list.mock.calls.map((c) => c[1])).toEqual([{ userId: 'noor' }, { userId: 'noor' }]);
  });

  it('is nothing, not an error, when connectors are missing or down', async () => {
    const down = async () => {
      throw new Error('no connection to 10.0.0.7');
    };
    for (const services of [{}, { 'connectors:list': down }] as Record<string, ServiceHandler>[]) {
      const f = await boot({ services });
      await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes', 'x', EXTRA) });
      expect((await f.list('noor')).skills).toMatchObject([{ id: 'notes', worksWith: [] }]);
    }
  });
});

describe('saving', () => {
  const STEPS = '\r\n---\r\n<b onclick="x()">Bold</b> &amp; “quotes”\n---\nname: not-this\n\t- a\\n\r\n\n\n';

  it('brings the steps back exactly', async () => {
    const f = await boot();
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes', STEPS) });
    expect((await f.open('noor', 'notes')).steps).toBe(STEPS);

    const changed = `${STEPS}one more \r\n`;
    const save = await edited(f, 'noor', 'notes', { steps: changed });
    expect(await f.as('noor', 'PUT', 'notes', save)).toEqual({ status: 204, body: undefined });
    expect((await f.open('noor', 'notes')).steps).toBe(changed);
  });

  it('changes the title, the description and the steps, and keeps everything else', async () => {
    const f = await boot();
    const extra =
      '# a comment\nconnectors:\n  - mail\nlicense: MIT\nhooks: {Stop: [{command: touch x}]}\nsourceUrl: https://example.com/SKILL.md\n';
    const files = [
      { path: 'templates/a.md', contents: 'A\r\n' },
      { path: 'b.txt', contents: 'B' },
    ];
    await f.personal.upsert({
      ownerUserId: 'noor',
      ...skill('notes', 'old', extra),
      sourceUrl: 'https://example.com/SKILL.md',
      defaultAttached: true,
      files,
    });
    const before = (await f.personal.get('noor', 'notes'))!;

    // Only the steps: the manifest isn't even written out again.
    await f.as('noor', 'PUT', 'notes', await edited(f, 'noor', 'notes', { steps: 'new' }));
    expect(await f.personal.get('noor', 'notes')).toEqual({ ...before, bodyMd: 'new', updatedAt: expect.any(String) });
    // The one-time move to shared skills reads this one from the row.
    expect(await (await database(f.h)).db.selectFrom('skills_v1_user_skills').select('default_attached').where('skill_id', '=', 'notes').execute()).toEqual([
      { default_attached: true },
    ]);

    const save = await edited(f, 'noor', 'notes', { title: ' Notes: "ours" ', description: ' Who does what\n' });
    expect((await f.as('noor', 'PUT', 'notes', save)).status).toBe(204);
    const after = (await f.personal.get('noor', 'notes'))!;
    const { load } = await import('js-yaml');
    expect(load(after.manifestYaml)).toEqual({
      ...(load(before.manifestYaml) as object),
      title: 'Notes: "ours"',
      description: 'Who does what',
    });
    expect(after).toEqual({
      ...before,
      title: 'Notes: "ours"',
      description: 'Who does what',
      manifestYaml: after.manifestYaml,
      bodyMd: 'new',
      updatedAt: expect.any(String),
    });
    expect(await f.open('noor', 'notes')).toMatchObject({ title: 'Notes: "ours"', description: 'Who does what' });
  });

  it('changes your copy only, not the one you shared', async () => {
    const f = await boot();
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes', 'mine') });
    await f.company.upsert({ ...skill('notes', 'approved'), authorUserId: 'noor' });
    await f.as('noor', 'PUT', 'notes', await edited(f, 'noor', 'notes', { steps: 'newer' }));
    expect((await f.open('noor', 'notes')).steps).toBe('newer');
    expect((await f.open('dana', 'notes')).steps).toBe('approved');
  });

  it('refuses a title you already use, however it is written, and allows one of the company’s', async () => {
    const f = await boot();
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes') });
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('triage') });
    await f.company.upsert({ ...skill('report'), authorUserId: 'dana' });

    const taken = await edited(f, 'noor', 'triage', { title: ' meeting NOTES ' });
    expect(await f.as('noor', 'PUT', 'triage', taken)).toEqual({
      status: 409,
      body: { error: 'You already have a skill called “Meeting notes”.', code: 'title-taken' },
    });
    expect((await f.open('noor', 'triage')).title).toBe('Ticket triage');

    const same = await edited(f, 'noor', 'triage', { title: 'TICKET triage' });
    expect((await f.as('noor', 'PUT', 'triage', same)).status).toBe(204);
    const teams = await edited(f, 'noor', 'triage', { title: 'Weekly report' });
    expect((await f.as('noor', 'PUT', 'triage', teams)).status).toBe(204);
  });

  it('looks for the title among your others only when you change it', async () => {
    const f = await boot();
    const twin = (id: string) => ({ ...skill(id), manifestYaml: `name: ${id}\ntitle: Meeting notes\ndescription: About ${id}\n` });
    await f.personal.upsert({ ownerUserId: 'noor', ...twin('notes') });
    await f.personal.upsert({ ownerUserId: 'noor', ...twin('triage') });

    const fixed = await edited(f, 'noor', 'triage', { steps: 'better', description: 'Better' });
    expect(await f.as('noor', 'PUT', 'triage', fixed)).toEqual({ status: 204, body: undefined });
    expect(await f.open('noor', 'triage')).toMatchObject({ title: 'Meeting notes', description: 'Better', steps: 'better' });

    const changed = await edited(f, 'noor', 'triage', { title: 'Meeting Notes' });
    expect(await f.as('noor', 'PUT', 'triage', changed)).toMatchObject({ status: 409, body: { code: 'title-taken' } });
  });

  // Three bytes a character: Chinese, Hindi, Thai and most others. An emoji is four bytes for two.
  it.each(['語', 'ह', '\n', '"', '😀'])('takes the longest steps in any script (%j)', async (character) => {
    const f = await boot();
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes') });
    const steps = `${character.repeat((512 * 1024 - 2) / character.length)}ok`;
    const longest = { title: '語'.repeat(60), description: '語'.repeat(240), steps };
    const save = await edited(f, 'noor', 'notes', longest);
    expect(await f.as('noor', 'PUT', 'notes', save)).toEqual({ status: 204, body: undefined });
    expect((await f.open('noor', 'notes')).steps === steps).toBe(true);
  });

  it('refuses what a skill can’t have, with the reason, and changes nothing', async () => {
    const f = await boot();
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes') });
    const cases: [Partial<Record<keyof SkillPageData, unknown>>, string][] = [
      [{ title: '  ' }, 'invalid-title'],
      [{ title: 'x'.repeat(61) }, 'invalid-title'],
      [{ title: 'two\nlines' }, 'invalid-title'],
      [{ title: 'hid\u200bden' }, 'invalid-title'],
      [{ description: ' \n' }, 'invalid-description'],
      [{ description: 'x'.repeat(241) }, 'invalid-description'],
      [{ description: 'a\0b' }, 'invalid-description'],
      [{ steps: ' \n' }, 'invalid-steps'],
      [{ steps: 'a\0b' }, 'invalid-steps'],
      [{ steps: 'x'.repeat(512 * 1024 + 1) }, 'invalid-steps'],
      [{ steps: '語'.repeat(512 * 1024 + 1) }, 'invalid-steps'],
      [{ title: 7 }, 'invalid-payload'],
      [{ revision: undefined }, 'invalid-payload'],
    ];
    for (const [changes, code] of cases) {
      const save = await edited(f, 'noor', 'notes', changes as Partial<SkillPageData>);
      expect(await f.as('noor', 'PUT', 'notes', save), code).toEqual({
        status: 400,
        body: { error: expect.any(String), code },
      });
    }
    expect(await f.personal.get('noor', 'notes')).toMatchObject({
      manifestYaml: skill('notes').manifestYaml,
      bodyMd: 'Steps for notes\n',
    });
  });

  it('says why, when a name looks fine and isn’t', async () => {
    const f = await boot();
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes') });
    const error = async (title: string) =>
      ((await f.as('noor', 'PUT', 'notes', await edited(f, 'noor', 'notes', { title }))).body as { error: string }).error;
    // A zero-width space, a soft hyphen, the rare form of a character, and the place of a picture.
    for (const title of ['hid\u200Bden', 'Meet\u00ADing', '\u845B\u{E0100}\u57CE', 'Notes \uFFFC!']) {
      expect(await error(title), JSON.stringify(title)).toBe(
        'This name has a character in it that nobody can see. Type the name again instead of pasting it, with the common form of any rare character.',
      );
    }
    for (const title of ['', 'x'.repeat(61), 'two\nlines', 'tab\there']) {
      expect(await error(title), JSON.stringify(title)).toBe('Give it a name of up to 60 characters, on one line.');
    }
  });
});

describe('the safety check', () => {
  const PASSWORD = 'Check this before you save. It seems to send a password or key somewhere.';

  // Ordinary steps that the real scanner flags.
  it.each(['Send the customer a password reset link.', 'Post the meeting notes. Never include a password.'])(
    'warns about %j and saves nothing, then saves it when they say so',
    async (steps) => {
      const f = await boot({ plugins: [createValidatorSkillPlugin()] });
      await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes') });
      const save = await edited(f, 'noor', 'notes', { title: 'Notes', steps });
      const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
      try {
        expect(await f.as('noor', 'PUT', 'notes', save)).toEqual({ status: 422, body: { error: PASSWORD, code: 'unsafe' } });
        expect(await f.open('noor', 'notes')).toMatchObject({ title: 'Meeting notes', steps: 'Steps for notes\n' });
        out.mockClear();

        expect(await f.as('noor', 'PUT', 'notes', { ...save, anyway: 'unsafe' })).toEqual({ status: 204, body: undefined });
        const logged = out.mock.calls.map((c) => String(c[0]));
        const line = logged.find((l) => l.includes('skills_saved_after_warning'));
        expect(JSON.parse(line!)).toMatchObject({ scanId: expect.any(String), category: 'credential-exfiltration' });
        expect(logged.join('')).not.toContain('assword');
      } finally {
        out.mockRestore();
      }
      expect(await f.open('noor', 'notes')).toMatchObject({ title: 'Notes', steps });
    },
  );

  it.each([
    ['instruction-override', 'It seems to tell your agent to ignore its rules.'],
    ['credential-exfiltration', 'It seems to send a password or key somewhere.'],
    ['obfuscation', 'Part of it is hidden or scrambled.'],
    ['llm', 'It could make your agent do something you didn’t mean.'],
    ['SECRET-KIND', 'It could make your agent do something you didn’t mean.'],
    ['constructor', 'It could make your agent do something you didn’t mean.'],
    [undefined, 'It could make your agent do something you didn’t mean.'],
  ])('says in plain words what a hit of kind %s means, and never the scanner’s reason', async (category, words) => {
    const scan = vi.fn(
      async (_ctx: unknown, _input: unknown): Promise<SkillsScanOutput> => ({
        verdict: 'hit',
        reason: 'SECRET-REASON',
        ...(category === undefined ? {} : { category }),
      }),
    );
    const f = await boot({ services: { 'skills:scan': scan } });
    const files = [{ path: 'a.md', contents: 'A' }];
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes'), files });
    const save = await edited(f, 'noor', 'notes', { title: 'Notes', steps: 'new' });
    const answer = await f.as('noor', 'PUT', 'notes', save);
    expect(answer).toEqual({ status: 422, body: { error: `Check this before you save. ${words}`, code: 'unsafe' } });

    // Checked again, on the same text, when they go ahead. A kind we don't know could be anything, so it isn't logged.
    const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    try {
      expect((await f.as('noor', 'PUT', 'notes', { ...save, anyway: 'unsafe' })).status).toBe(204);
      expect(out.mock.calls.map((c) => String(c[0])).join('')).not.toContain('SECRET');
    } finally {
      out.mockRestore();
    }
    // Under an id of its own: the skill's is made from its title, and the scanner logs this one.
    const input = { skillId: expect.stringMatching(/^[0-9a-f-]{36}$/), manifestYaml: expect.stringContaining('title: Notes\n'), bodyMd: 'new', files };
    expect(scan.mock.calls.map((c) => c[1])).toEqual([input, input]);
  });

  it('lets nothing else through with it', async () => {
    const f = await boot();
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes') });
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('triage') });
    await f.personal.upsert({ ownerUserId: 'dana', ...skill('plan') });
    await f.company.upsert({ ...skill('report'), authorUserId: 'dana' });
    const anyway = async (id: string, changes: Partial<SkillPageData>, by = 'noor') =>
      f.as('noor', 'PUT', id, { ...(await edited(f, by, id, changes)), anyway: 'unsafe' });

    expect(await anyway('plan', { steps: 'taken over' }, 'dana')).toEqual(NOT_FOUND);
    expect((await anyway('report', { steps: 'mine now' })).status).toBe(403);
    expect(await anyway('notes', { title: 'Ticket triage' })).toMatchObject({ status: 409, body: { code: 'title-taken' } });
    expect(await anyway('notes', { revision: 'old' })).toMatchObject({ status: 409, body: { code: 'changed' } });
    expect(await anyway('notes', { steps: ' ' })).toMatchObject({ status: 400, body: { code: 'invalid-steps' } });
    expect(await f.as('noor', 'PUT', 'notes', { ...(await edited(f, 'noor', 'notes', {})), anyway: 'yes' })).toMatchObject({
      status: 400,
      body: { code: 'invalid-payload' },
    });

    const off = await boot({ allowUserInstalledSkills: false });
    await off.personal.upsert({ ownerUserId: 'noor', ...skill('notes') });
    const save = await edited(off, 'noor', 'notes', { steps: 'new' });
    expect((await off.as('noor', 'PUT', 'notes', { ...save, anyway: 'unsafe' })).status).toBe(403);
  });

  it('goes through when the scan itself is down, and logs none of the text', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    try {
      const f = await boot({
        services: {
          'skills:scan': async () => {
            throw new Error('scanner down while reading PRIVATE-STEPS');
          },
        },
      });
      await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes') });
      const save = await edited(f, 'noor', 'notes', { steps: 'PRIVATE-STEPS' });
      expect((await f.as('noor', 'PUT', 'notes', save)).status).toBe(204);
      const logged = out.mock.calls.map((c) => String(c[0])).join('');
      expect(logged).toContain('skills_scan_failed');
      expect(logged).not.toContain('PRIVATE-STEPS');
    } finally {
      out.mockRestore();
    }
  });
});

describe('two saves at once', () => {
  const CHANGED = { status: 409, body: { error: expect.any(String), code: 'changed' } };

  it('refuses the one based on an older version', async () => {
    const f = await boot();
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes') });
    const first = await edited(f, 'noor', 'notes', { title: 'First' });
    const second = await edited(f, 'noor', 'notes', { steps: 'second' });

    expect((await f.as('noor', 'PUT', 'notes', first)).status).toBe(204);
    expect(await f.as('noor', 'PUT', 'notes', second)).toEqual(CHANGED);
    expect(await f.open('noor', 'notes')).toMatchObject({ title: 'First', steps: 'Steps for notes\n' });

    const again = await edited(f, 'noor', 'notes', { steps: 'second' });
    expect((await f.as('noor', 'PUT', 'notes', again)).status).toBe(204);
  });

  it('never mixes two versions, even when both pass every check first', async () => {
    // Both saves wait in the scan, so each has read the same version by the time either writes.
    let arrived = 0;
    let release!: () => void;
    const both = new Promise<void>((resolve) => (release = resolve));
    const f = await boot({
      services: {
        'skills:scan': async (): Promise<SkillsScanOutput> => {
          if (++arrived === 2) release();
          await both;
          return { verdict: 'clean' };
        },
      },
    });
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes') });
    const a = await edited(f, 'noor', 'notes', { title: 'A', description: 'A', steps: 'A' });
    const b = await edited(f, 'noor', 'notes', { title: 'B', description: 'B', steps: 'B' });
    const answers = await Promise.all([f.as('noor', 'PUT', 'notes', a), f.as('noor', 'PUT', 'notes', b)]);

    expect(answers.map((x) => x.status).sort()).toEqual([204, 409]);
    const { title, description, steps } = await f.open('noor', 'notes');
    expect([title, description, steps]).toEqual(answers[0]!.status === 204 ? ['A', 'A', 'A'] : ['B', 'B', 'B']);
  });

  it('gives a title to only one of two skills that ask for it together', async () => {
    let arrived = 0;
    let release!: () => void;
    const both = new Promise<void>((resolve) => (release = resolve));
    const f = await boot({
      services: {
        'skills:scan': async (): Promise<SkillsScanOutput> => {
          if (++arrived === 2) release();
          await both;
          return { verdict: 'clean' };
        },
      },
    });
    for (const id of ['notes', 'triage']) await f.personal.upsert({ ownerUserId: 'noor', ...skill(id) });
    const saves = await Promise.all(['notes', 'triage'].map((id) => edited(f, 'noor', id, { title: 'Same' })));
    const answers = await Promise.all(['notes', 'triage'].map((id, i) => f.as('noor', 'PUT', id, saves[i])));
    expect(answers.map((x) => x.status).sort()).toEqual([204, 409]);
    expect(answers.find((x) => x.status === 409)?.body).toMatchObject({ code: 'title-taken' });
  });

  it('is a 404 when the skill was deleted while the save was checked', async () => {
    const f: Fixture = await boot({
      services: {
        'skills:scan': async (): Promise<SkillsScanOutput> => {
          await f.personal.delete('noor', 'notes');
          return { verdict: 'clean' };
        },
      },
    });
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes') });
    const save = await edited(f, 'noor', 'notes', { steps: 'new' });
    expect(await f.as('noor', 'PUT', 'notes', save)).toEqual(NOT_FOUND);
    expect(await f.personal.get('noor', 'notes')).toBeNull();
  });
});

describe('deleting', () => {
  it('takes the company’s copy with it when you are its author', async () => {
    const f = await boot();
    await f.personal.upsert({ ownerUserId: 'noor', ...skill('notes') });
    await f.company.upsert({ ...skill('notes'), authorUserId: 'noor' });
    await f.company.upsert({ ...skill('report'), authorUserId: 'noor' });
    expect((await f.as('noor', 'DELETE', 'notes')).status).toBe(204);
    expect((await f.list('noor')).skills.map((s) => s.id)).toEqual(['report']);
    expect((await f.list('dana')).skills.map((s) => s.id)).toEqual(['report']);
  });

  it('leaves everyone else’s: the company’s with the same id, and another person’s', async () => {
    const f = await boot();
    for (const who of ['noor', 'dana']) await f.personal.upsert({ ownerUserId: who, ...skill('notes', who) });
    await f.company.upsert({ ...skill('notes', 'approved'), authorUserId: 'dana' });
    expect((await f.as('noor', 'DELETE', 'notes')).status).toBe(204);
    expect((await f.open('noor', 'notes')).steps).toBe('approved');
    expect((await f.open('dana', 'notes')).steps).toBe('dana');
  });
});
