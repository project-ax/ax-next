import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  createTestHarness,
  startTestContainer,
  stopPostgresContainer,
  type TestHarness,
} from '@ax/test-harness';
import { createDatabasePostgresPlugin } from '@ax/database-postgres';
import { createLogger, type AgentContext, type Logger } from '@ax/core';
import { isUsableTitle, parseSkillManifest, splitSkillMd } from '@ax/skills-parser';
import { sql, type Kysely } from 'kysely';
import { createSkillsPlugin } from '../plugin.js';
import { collectBundleRefs } from '../blob-refs-store.js';
import { createBlobBundleStore, type BlobBundleStore } from '../blob-bundle-store.js';
import type { SkillsDatabase } from '../migrations.js';
import { applyMove, planMove } from '../move-to-shared.js';
import type {
  BundleFile,
  SkillsForTurnInput,
  SkillsForTurnOutput,
  SkillsMoveToSharedInput,
  SkillsMoveToSharedOutput,
  SkillsOpenInput,
  SkillsOpenOutput,
} from '../types.js';
import { blobStoreFakeServices } from './_blob-fake.js';

/**
 * `skills:move-to-shared`, from the tables as an older release left them. Every
 * row is written with plain inserts, because the stores have moved on.
 */

type Agent = SkillsMoveToSharedInput['agents'][number];

const TABLES = [
  'skills_v1_skills',
  'skills_v1_user_skills',
  'skills_v1_user_attachments',
  'skills_v1_authored',
  'skills_v1_catalog_requests',
  'skills_v1_share_requests',
] as const;

let container: StartedPostgreSqlContainer;
let h: TestHarness;
let db: Kysely<SkillsDatabase>;
let files: BlobBundleStore;
let logged: string;
let logger: Logger;

beforeAll(async () => {
  container = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine'));
  h = await createTestHarness({
    services: {
      ...blobStoreFakeServices(),
      'http:register-route': async () => ({ unregister: () => {} }),
      'auth:require-user': async () => ({ user: { id: 'admin', isAdmin: true } }),
    },
    plugins: [
      createDatabasePostgresPlugin({ connectionString: container.getConnectionUri() }),
      createSkillsPlugin(),
    ],
  });
  db = (
    await h.bus.call<unknown, { db: Kysely<SkillsDatabase> }>('database:get-instance', h.ctx(), {})
  ).db;
  files = createBlobBundleStore(h.bus, h.ctx());
}, 120_000);

beforeEach(() => {
  logged = '';
  logger = createLogger({ reqId: 'move', writer: (line) => (logged += line) });
});

afterEach(async () => {
  await sql`DROP TRIGGER IF EXISTS broken ON skills_v1_user_skills`.execute(db);
  await sql`DROP TRIGGER IF EXISTS broken ON skills_v1_authored`.execute(db);
  for (const t of TABLES) await db.deleteFrom(t).execute();
});

afterAll(async () => {
  await h?.close({ onError: () => {} });
  if (container) await stopPostgresContainer(container);
});

// --- the old tables ---------------------------------------------------------

interface SkillText {
  title?: string;
  connectors?: string[];
  body?: string;
  /** Lines added to the manifest as they are. */
  extra?: string;
  /** The whole manifest, instead of one built from the above. */
  manifest?: string;
  files?: BundleFile[];
}

function manifest(id: string, { title, connectors = [], extra = '' }: SkillText): string {
  return [
    `name: ${id}`,
    ...(title === undefined ? [] : [`title: ${title}`]),
    `description: about ${id}`,
    'version: 3',
    ...(connectors.length === 0 ? [] : ['connectors:', ...connectors.map((c) => `  - ${c}`)]),
    ...(extra === '' ? [] : [extra]),
    '',
  ].join('\n');
}

const content = async (id: string, text: SkillText, owner?: string) => ({
  skill_id: id,
  description: `about ${id}`,
  manifest_yaml: text.manifest ?? manifest(id, text),
  body_md: text.body ?? `# ${id}\n`,
  bundle_tree_sha: await files.writeTree(text.files ?? [], owner),
});

async function company(id: string, text: SkillText & { onByDefault?: boolean } = {}): Promise<void> {
  await db
    .insertInto('skills_v1_skills')
    .values({
      ...(await content(id, text)),
      version: 3,
      default_attached: text.onByDefault ?? false,
      source_url: null,
      author_user_id: null,
      created_at: new Date(),
      updated_at: new Date(),
    })
    .execute();
}

async function personal(
  owner: string,
  id: string,
  text: SkillText & { onByDefault?: boolean } = {},
): Promise<void> {
  await db
    .insertInto('skills_v1_user_skills')
    .values({
      ...(await content(id, text, owner)),
      owner_user_id: owner,
      version: 3,
      default_attached: text.onByDefault ?? false,
      source_url: null,
      created_at: new Date(),
      updated_at: new Date(),
    })
    .execute();
}

let clock = Date.parse('2026-01-01T00:00:00Z');

/** An agent's draft. Each one is a minute younger than the one before it. */
async function draft(
  owner: string,
  agentId: string,
  id: string,
  text: SkillText & { status?: string } = {},
): Promise<void> {
  const at = new Date((clock += 60_000));
  await db
    .insertInto('skills_v1_authored')
    .values({
      ...(await content(id, text, owner)),
      owner_user_id: owner,
      agent_id: agentId,
      origin: 'authored',
      status: text.status ?? 'active',
      scan_verdict: null,
      created_at: at,
      updated_at: at,
    })
    .execute();
}

async function attachForPerson(owner: string, agentId: string, skillId: string): Promise<void> {
  await db
    .insertInto('skills_v1_user_attachments')
    .values({
      owner_user_id: owner,
      agent_id: agentId,
      skill_id: skillId,
      credential_bindings: '{}',
      created_at: new Date(),
      updated_at: new Date(),
    })
    .execute();
}

// --- running it and looking at the result -----------------------------------

/** Dana's own agent, which nobody else uses. */
function agent(agentId: string, over: Partial<Agent> = {}): Agent {
  return {
    agentId,
    ownerUserId: 'dana',
    usedByOthers: false,
    displayName: agentId[0]!.toUpperCase() + agentId.slice(1),
    skillIds: [],
    ...over,
  };
}

const ctx = (): AgentContext => ({ ...h.ctx(), logger });

const call = (input: SkillsMoveToSharedInput) =>
  h.bus.call<SkillsMoveToSharedInput, SkillsMoveToSharedOutput>('skills:move-to-shared', ctx(), input);

const move = (agents: Agent[]) => call({ agents });
const plan = (agents: Agent[]) => call({ agents, planOnly: true });

/** The connectors one agent gets. */
async function connectorsFor(one: Agent): Promise<string[]> {
  return (await plan([one])).connectors.map((c) => {
    expect(c.agentId).toBe(one.agentId);
    return c.connectorId;
  });
}

/** The ones it doesn't get, as `connector: reason`. */
const leftOut = async (one: Agent) =>
  (await plan([one])).leftOut.map((c) => `${c.connectorId}: ${c.reason}`);

const personalRows = (owner: string) =>
  db
    .selectFrom('skills_v1_user_skills')
    .selectAll()
    .where('owner_user_id', '=', owner)
    .orderBy('skill_id')
    .execute();

/** `[id, title, first line of the text]` of each skill a person has. */
async function skillsOf(owner: string): Promise<Array<[string, string | undefined, string]>> {
  return (await personalRows(owner)).map((r) => {
    const parsed = parseSkillManifest(r.manifest_yaml);
    if (!parsed.ok) throw new Error(parsed.code);
    expect(parsed.value.id).toBe(r.skill_id);
    return [r.skill_id, parsed.value.title, r.body_md.split('\n')[0]!];
  });
}

async function statuses(): Promise<Record<string, string>> {
  const rows = await db
    .selectFrom('skills_v1_authored')
    .select(['agent_id', 'skill_id', 'status'])
    .execute();
  return Object.fromEntries(rows.map((r) => [`${r.agent_id}/${r.skill_id}`, r.status]));
}

/** Every row of every table, to compare before and after. */
async function everything(): Promise<unknown> {
  const out: Record<string, unknown> = {};
  for (const t of TABLES) {
    out[t] = (await sql<{ row: string }>`SELECT t::text AS row FROM ${sql.table(t)} t ORDER BY 1`.execute(db)).rows;
  }
  return out;
}

/** Make one table refuse writes to one skill. */
async function breakWrites(table: 'skills_v1_user_skills' | 'skills_v1_authored', skillId: string) {
  await sql`
    CREATE OR REPLACE FUNCTION broken() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'disk on fire'; END $$ LANGUAGE plpgsql
  `.execute(db);
  await sql`
    CREATE TRIGGER broken BEFORE INSERT OR UPDATE ON ${sql.table(table)}
    FOR EACH ROW WHEN (NEW.skill_id = ${sql.lit(skillId)}) EXECUTE FUNCTION broken()
  `.execute(db);
}

const repair = (table: 'skills_v1_user_skills' | 'skills_v1_authored') =>
  sql`DROP TRIGGER broken ON ${sql.table(table)}`.execute(db);

describe('connectors that came with a skill', () => {
  it("come from the agent's own skills and from the ones on by default", async () => {
    await company('triage', { connectors: ['help-desk', 'mail'] });
    await company('updates', { connectors: ['mail', 'calendar'], onByDefault: true });
    await company('elsewhere', { connectors: ['crm'] });
    const out = await plan([
      agent('fern', { skillIds: ['triage', 'long-gone'] }),
      agent('team', { ownerUserId: null, usedByOthers: true }),
    ]);
    expect(out.connectors.map((c) => [c.agentId, c.connectorId])).toEqual([
      ['fern', 'calendar'],
      ['fern', 'help-desk'],
      ['fern', 'mail'],
      ['team', 'calendar'],
      ['team', 'mail'],
    ]);
    expect(out.leftOut).toEqual([]);
  });

  it("say when only a draft names them, so nobody but the agent asked for them", async () => {
    await company('triage', { connectors: ['mail'], onByDefault: true });
    await draft('dana', 'fern', 'notes', { connectors: ['mail', 'crm'] });
    await draft('dana', 'fern', 'other', { connectors: ['crm'] });
    expect((await plan([agent('fern')])).connectors).toEqual([
      { agentId: 'fern', connectorId: 'crm', onlyFromDraft: true, onlyForUserId: 'dana' },
      { agentId: 'fern', connectorId: 'mail', onlyFromDraft: false, onlyForUserId: null },
    ]);
  });

  it("say whose they are when none of the company's skills there name them too", async () => {
    await company('triage', { connectors: ['mail'], onByDefault: true });
    await company('notes', { connectors: ['wiki'], onByDefault: true });
    await company('extra', { connectors: ['help-desk'] });
    await personal('dana', 'mine', { connectors: ['mail', 'crm'], onByDefault: true });
    // Hers hides the company's one from her, and from nobody else.
    await personal('dana', 'notes', { connectors: ['wiki'], onByDefault: true });
    await attachForPerson('dana', 'fern', 'extra');
    await draft('dana', 'fern', 'draft', { connectors: ['bank'] });
    const whose = async (one: Agent) =>
      (await plan([one])).connectors.map((c) => [c.connectorId, c.onlyForUserId]);
    expect(await whose(agent('fern'))).toEqual([
      ['bank', 'dana'],
      ['crm', 'dana'],
      ['help-desk', 'dana'],
      ['mail', null],
      ['wiki', null],
    ]);
    expect(await whose(agent('fern', { usedByOthers: true }))).toEqual([
      ['mail', null],
      ['wiki', null],
    ]);
  });

  describe("on an agent only its owner uses, also from the owner's", () => {
    it('own skill that is on by default', async () => {
      await personal('dana', 'mine', { connectors: ['mail'], onByDefault: true });
      await personal('noor', 'hers', { connectors: ['crm'], onByDefault: true });
      expect(await connectorsFor(agent('fern'))).toEqual(['mail']);
    });

    it('skill they attached to this agent for themselves', async () => {
      await company('triage', { connectors: ['help-desk'] });
      await attachForPerson('dana', 'fern', 'triage');
      await attachForPerson('noor', 'fern', 'triage');
      expect(await connectorsFor(agent('fern'))).toEqual(['help-desk']);
      expect(await connectorsFor(agent('juniper'))).toEqual([]);
    });

    it('live draft on this agent, and no other kind of draft', async () => {
      await draft('dana', 'fern', 'live', { connectors: ['mail'] });
      await draft('dana', 'fern', 'waiting', { connectors: ['crm'], status: 'pending' });
      await draft('dana', 'fern', 'stopped', { connectors: ['bank'], status: 'quarantined' });
      await draft('dana', 'fern', 'taken', { connectors: ['wiki'], status: 'adopted' });
      await draft('noor', 'fern', 'hers', { connectors: ['calendar'] });
      expect(await connectorsFor(agent('fern'))).toEqual(['mail']);
    });
  });

  it("never come from one person's skills on an agent other people use, which is said", async () => {
    await company('triage', { connectors: ['wiki'], onByDefault: true });
    await personal('dana', 'mine', { connectors: ['mail', 'wiki'], onByDefault: true });
    await personal('dana', 'attached', { connectors: ['crm'] });
    await draft('dana', 'fern', 'live', { connectors: ['bank'] });
    await attachForPerson('dana', 'fern', 'attached');
    const shared = agent('fern', { usedByOthers: true, skillIds: ['attached'] });
    expect(await connectorsFor(shared)).toEqual(['wiki']);
    expect(await leftOut(shared)).toEqual([
      'bank: others-use-agent',
      'crm: others-use-agent',
      'mail: others-use-agent',
    ]);
    // Anything but a clear "nobody else" counts as other people.
    const unclear = { ...shared, usedByOthers: undefined } as never;
    expect(await connectorsFor(unclear)).toEqual(['wiki']);
  });

  it("never come from the draft or attachment of someone who isn't the owner, which is said", async () => {
    await company('triage', { connectors: ['help-desk'] });
    await draft('noor', 'fern', 'live', { connectors: ['calendar', 'mail'] });
    await draft('dana', 'fern', 'live', { connectors: ['mail'] });
    await attachForPerson('noor', 'fern', 'triage');
    expect(await connectorsFor(agent('fern'))).toEqual(['mail']);
    expect(await leftOut(agent('fern'))).toEqual(['calendar: another-person', 'help-desk: another-person']);
    const team = agent('fern', { ownerUserId: null, usedByOthers: true });
    expect(await leftOut(team)).toEqual([
      'calendar: another-person',
      'help-desk: another-person',
      'mail: another-person',
    ]);
  });

  describe('when several skills have the same id, come from the one a turn used', () => {
    it("the owner's before the company's, unless other people use the agent", async () => {
      await personal('dana', 'notes', { connectors: ['mail'] });
      await company('notes', { connectors: ['wiki'] });
      expect(await connectorsFor(agent('fern', { skillIds: ['notes'] }))).toEqual(['mail']);
      expect(await connectorsFor(agent('fern', { skillIds: ['notes'], usedByOthers: true }))).toEqual(['wiki']);
    });

    it('the draft before either', async () => {
      await company('notes', { connectors: ['wiki'], onByDefault: true });
      await draft('dana', 'fern', 'notes', { connectors: ['mail'] });
      expect(await connectorsFor(agent('fern', { skillIds: ['notes'] }))).toEqual(['mail']);
      expect(await connectorsFor(agent('juniper'))).toEqual(['wiki']);
    });

    it("the company's one on by default, when the owner's isn't", async () => {
      await company('notes', { connectors: ['wiki'], onByDefault: true });
      await personal('dana', 'notes', { connectors: ['mail'] });
      expect(await connectorsFor(agent('fern'))).toEqual(['wiki']);
    });
  });

  it('are none from a skill whose manifest nobody can read', async () => {
    await company('broken', { manifest: 'name: [', onByDefault: true });
    expect(await connectorsFor(agent('fern'))).toEqual([]);
  });
});

describe('a live draft', () => {
  const FILES = [{ path: 'scripts/run.sh', contents: 'echo hi\n' }];

  it("becomes its person's skill as it is, with its files", async () => {
    const text = manifest('notes', { title: 'Meeting notes', connectors: ['mail'], extra: 'license: MIT # kept' });
    await draft('dana', 'fern', 'notes', { manifest: text, body: 'Write them up.\n', files: FILES });
    expect(await move([agent('fern')])).toMatchObject({ skillsMoved: 1, skipped: 0, failed: 0 });

    const [row] = await personalRows('dana');
    expect(row).toMatchObject({
      skill_id: 'notes',
      manifest_yaml: text,
      body_md: 'Write them up.\n',
      description: 'about notes',
      version: 3,
      default_attached: false,
    });
    expect(await statuses()).toEqual({ 'fern/notes': 'adopted' });

    // On any agent of Dana's now, and only in her turns.
    const forTurn = async (userId: string) =>
      (
        await h.bus.call<SkillsForTurnInput, SkillsForTurnOutput>('skills:for-turn', ctx(), {
          userId,
          outsider: false,
        })
      ).skills.map((s) => s.title);
    expect(await forTurn('dana')).toEqual(['Meeting notes']);
    expect(await forTurn('noor')).toEqual([]);
    const opened = await h.bus.call<SkillsOpenInput, SkillsOpenOutput>('skills:open', ctx(), {
      userId: 'dana',
      outsider: false,
      id: 'notes',
    });
    expect(opened.files.slice(1)).toEqual(FILES);
    expect(splitSkillMd(opened.files[0]!.contents)?.bodyMd.trim()).toBe('Write them up.');
  });

  it("moves for everyone who has one, also on someone else's agent or on one nobody listed", async () => {
    await draft('noor', 'fern', 'hers');
    await draft('dana', 'forgotten', 'mine');
    await move([agent('fern', { usedByOthers: true })]);
    expect((await skillsOf('noor')).map(([id]) => id)).toEqual(['hers']);
    expect((await skillsOf('dana')).map(([id]) => id)).toEqual(['mine']);
  });

  it.each([
    ['version', '202612240530', { version: 2_147_483_647, source_url: null }],
    ['sourceUrl', '"https://example.com/skill.md\\0"', { version: 0, source_url: 'https://example.com/skill.md' }],
  ])("moves when the database can't hold its %s as it is", async (key, value, columns) => {
    const text = `name: notes\ndescription: about notes\n${key}: ${value}\n`;
    await draft('dana', 'fern', 'notes', { manifest: text });
    expect(await move([agent('fern')])).toMatchObject({ skillsMoved: 1, skipped: 0, failed: 0 });
    const [moved] = await db.selectFrom('skills_v1_user_skills').selectAll().execute();
    expect(moved).toMatchObject({ manifest_yaml: text, ...columns });
  });

  it('stays where it is when it is waiting, was stopped by the scan, or was copied already', async () => {
    await draft('dana', 'fern', 'waiting', { status: 'pending' });
    await draft('dana', 'fern', 'stopped', { status: 'quarantined' });
    await draft('dana', 'fern', 'copied', { status: 'adopted' });
    expect(await move([agent('fern')])).toMatchObject({ skillsMoved: 0, skipped: 0 });
    expect(await skillsOf('dana')).toEqual([]);
    expect(await statuses()).toEqual({
      'fern/waiting': 'pending',
      'fern/stopped': 'quarantined',
      'fern/copied': 'adopted',
    });
  });

  it('that nobody can read is counted, left alone, and holds nothing up', async () => {
    await draft('dana', 'fern', 'broken', { manifest: 'name: broken\ncapabilities: {}\n' });
    await draft('dana', 'fern', 'fine');
    expect(await move([agent('fern')])).toMatchObject({ skillsMoved: 1, skipped: 1, failed: 0 });
    expect(await statuses()).toEqual({ 'fern/broken': 'active', 'fern/fine': 'adopted' });
  });

  describe('with a name its person already uses', () => {
    it('is told apart by title too, when the ids differ', async () => {
      await personal('dana', 'notes', { title: 'Meeting notes', body: 'zero' });
      await draft('dana', 'fern', 'call-notes', { title: 'meeting notes', body: 'one' });
      await draft('dana', 'juniper', 'more-notes', { title: 'Meeting notes', body: 'two' });
      await draft('dana', 'willow', 'copied-notes', { title: 'Meeting notes', body: 'zero' });
      await move([agent('fern'), agent('juniper'), agent('willow')]);
      expect(await skillsOf('dana')).toEqual([
        ['call-notes', 'meeting notes (Fern)', 'one'],
        ['copied-notes', 'Meeting notes (Willow)', 'zero'],
        ['more-notes', 'Meeting notes (Juniper)', 'two'],
        ['notes', 'Meeting notes', 'zero'],
      ]);
    });

    it('is kept once when the title and the text are the same, whatever the id', async () => {
      const text = (id: string) =>
        ({ manifest: `name: ${id}\ntitle: Meeting notes\ndescription: Write up a call.\n`, body: 'one' });
      await personal('dana', 'notes', text('notes'));
      await draft('dana', 'fern', 'call-notes', text('call-notes'));
      expect(await move([agent('fern')])).toMatchObject({ skillsMoved: 1 });
      expect(await skillsOf('dana')).toEqual([['notes', 'Meeting notes', 'one']]);
      expect(await statuses()).toEqual({ 'fern/call-notes': 'adopted' });
    });

    it('is kept once when the text is the same, whatever it is called', async () => {
      await personal('dana', 'notes', { title: 'Notes', connectors: ['mail'], extra: 'license: MIT', files: FILES });
      await draft('dana', 'fern', 'notes', {
        manifest: 'license: MIT\nconnectors: [mail]\nversion: 3\ndescription: about notes\ntitle: Mine\nname: notes\n',
        files: FILES,
      });
      expect((await move([agent('fern')])).skillsMoved).toBe(1);
      expect(await skillsOf('dana')).toEqual([['notes', 'Notes', '# notes']]);
      expect(await statuses()).toEqual({ 'fern/notes': 'adopted' });
    });

    it('is kept beside it when only a long number differs, however close', async () => {
      await personal('dana', 'notes', { title: 'Notes', extra: 'sheetId: 12345678901234567890' });
      await draft('dana', 'fern', 'notes', { title: 'Notes', extra: 'sheetId: 12345678901234567891' });
      await move([agent('fern')]);
      expect((await skillsOf('dana')).map(([id]) => id)).toEqual(['notes', 'notes-fern']);
      expect((await personalRows('dana')).map((r) => /sheetId: (\d+)/.exec(r.manifest_yaml)?.[1])).toEqual([
        '12345678901234567890',
        '12345678901234567891',
      ]);
    });

    // One pass plans the move for everyone, so a draft it can't write out would stop it for the whole company.
    it('is kept beside it when its YAML merges in bytes, and nobody else is held up', async () => {
      await personal('dana', 'notes', { title: 'Notes' });
      await draft('dana', 'fern', 'notes', { title: 'Notes', extra: '<<: !!binary aGk=' });
      await draft('noor', 'sage', 'other', { title: 'Other' });
      await move([agent('fern'), agent('sage', { ownerUserId: 'noor' })]);
      expect((await skillsOf('dana')).map(([id]) => id)).toEqual(['notes', 'notes-fern']);
      expect((await skillsOf('noor')).map(([id]) => id)).toEqual(['other']);
    });

    it.each<[string, SkillText]>([
      ['the body', { body: 'other' }],
      ['the manifest', { extra: 'license: MIT' }],
      ['the files', { files: FILES }],
    ])('is kept beside it, named after its agent, when %s differs', async (_what, other) => {
      await personal('dana', 'meeting-notes', { title: 'Meeting notes', connectors: ['mail'] });
      await draft('dana', 'fern', 'meeting-notes', { title: 'Meeting notes', connectors: ['mail'], ...other });
      await move([agent('fern')]);
      expect((await skillsOf('dana')).map(([id, title]) => [id, title])).toEqual([
        ['meeting-notes', 'Meeting notes'],
        ['meeting-notes-fern', 'Meeting notes (Fern)'],
      ]);
      const [, moved] = await personalRows('dana');
      expect(moved!.manifest_yaml).toContain('mail');
      if (other.extra !== undefined) expect(moved!.manifest_yaml).toContain('license: MIT');
      if (other.files !== undefined) expect(await files.readTree(moved!.bundle_tree_sha!)).toEqual(FILES);
    });

    it('leaves the plain name to the oldest, and matches a third one to the one it equals', async () => {
      await draft('dana', 'fern', 'notes', { body: 'one' });
      await draft('dana', 'juniper', 'notes', { body: 'two' });
      await draft('dana', 'willow', 'notes', { body: 'two' });
      await draft('noor', 'fern', 'notes', { body: 'three' });
      expect((await move([agent('fern'), agent('juniper'), agent('willow')])).skillsMoved).toBe(4);
      expect(await skillsOf('dana')).toEqual([
        ['notes', undefined, 'one'],
        ['notes-juniper', 'Notes (Juniper)', 'two'],
      ]);
      expect(await skillsOf('noor')).toEqual([['notes', undefined, 'three']]);
    });

    it('gets a number when its agent has no name to give, or that name is used too', async () => {
      await personal('dana', 'notes', { body: 'zero' });
      await draft('dana', 'gone', 'notes', { body: 'one' });
      await draft('dana', 'fern', 'notes', { body: 'two' });
      await draft('dana', 'fern-2', 'notes', { body: 'three' });
      await draft('dana', 'nameless', 'notes', { body: 'four' });
      await move([
        agent('fern'),
        agent('fern-2', { displayName: 'fern' }),
        agent('nameless', { displayName: ' \u200b\u202e ' }),
      ]);
      expect((await skillsOf('dana')).map(([, title, body]) => [title, body])).toEqual([
        [undefined, 'zero'],
        ['Notes (2)', 'one'],
        ['Notes (3)', 'three'],
        ['Notes (4)', 'four'],
        ['Notes (Fern)', 'two'],
      ]);
    });

    it("gets a usable title however long or odd the agent's name is", async () => {
      await personal('dana', 'notes', { title: 'M'.repeat(60) });
      await draft('dana', 'fern', 'notes', { title: 'M'.repeat(60), body: 'two' });
      await move([agent('fern', { displayName: `Fern\u202e\n${'x'.repeat(200)}` })]);
      const title = (await skillsOf('dana')).find(([id]) => id !== 'notes')![1];
      expect(isUsableTitle(title)).toBe(true);
      expect(title).toMatch(/^M+… \(Fern x+…\)$/);
    });

    // Each level lists the one before it nine times: 9^12 items if written out.
    it('is compared without writing out nested YAML aliases', async () => {
      const bomb = Array.from({ length: 12 }, (_, i) =>
        i === 0 ? 'l0: &l0 [x]' : `l${i}: &l${i} [${Array(9).fill(`*l${i - 1}`).join(', ')}]`,
      ).join('\n');
      await draft('dana', 'fern', 'notes', { extra: bomb });
      await draft('dana', 'juniper', 'notes', { extra: bomb });
      await move([agent('fern'), agent('juniper')]);
      expect(await skillsOf('dana')).toHaveLength(1);
    });
  });
});

describe('a moved draft', () => {
  // Its row stays, marked, and still points at them.
  it('still counts its files for its person, until its agent is deleted', async () => {
    await draft('dana', 'fern', 'notes', { files: [{ path: 'a.md', contents: 'a' }] });
    const sha = (await db.selectFrom('skills_v1_authored').select('bundle_tree_sha').executeTakeFirstOrThrow())
      .bundle_tree_sha!;
    await move([agent('fern')]);
    const held = { sha256: sha, userIds: ['dana'] };
    expect(await collectBundleRefs(db, [sha])).toEqual([held, held]);
    await db.deleteFrom('skills_v1_user_skills').where('owner_user_id', '=', 'dana').where('skill_id', '=', 'notes').execute();
    expect(await collectBundleRefs(db, [sha])).toEqual([held]);
    await h.bus.fire('agents:deleted', ctx(), { agentId: 'fern' });
    expect(await collectBundleRefs(db, [sha])).toEqual([]);
  });

  it('goes with its agent, and the skill stays', async () => {
    await draft('dana', 'fern', 'notes');
    await move([agent('fern')]);
    await h.bus.fire('agents:deleted', ctx(), { agentId: 'fern' });
    expect(await statuses()).toEqual({});
    expect(await skillsOf('dana')).toHaveLength(1);
  });
});

describe('a stored skill whose id AX keeps for itself', () => {
  it('gets a free one, and people still see the same name', async () => {
    await company('review', { connectors: ['mail'], extra: 'license: MIT', files: [{ path: 'a.md', contents: 'a' }] });
    await company('review-2');
    await company('ax-weekly', { title: 'Weekly report' });
    await company('axle');
    await personal('dana', 'cx-mail', { body: 'Hers' });
    await personal('noor', 'mail', { body: 'Untouched' });
    expect(await move([])).toMatchObject({ skillsMoved: 0, skipped: 0, failed: 0 });

    const rows = await db.selectFrom('skills_v1_skills').selectAll().orderBy('skill_id').execute();
    expect(
      rows.map((r) => {
        const parsed = parseSkillManifest(r.manifest_yaml);
        return parsed.ok ? [r.skill_id, parsed.value.id, parsed.value.title] : parsed.code;
      }),
    ).toEqual([
      ['axle', 'axle', undefined],
      ['review-2', 'review-2', undefined],
      ['review-3', 'review-3', 'Review'],
      ['weekly-report', 'weekly-report', 'Weekly report'],
    ]);
    expect(rows[2]!.manifest_yaml).toContain('license: MIT');
    expect(await files.readTree(rows[2]!.bundle_tree_sha!)).toEqual([{ path: 'a.md', contents: 'a' }]);
    expect(await skillsOf('dana')).toEqual([['mail', 'Cx mail', 'Hers']]);
    expect(await skillsOf('noor')).toEqual([['mail', undefined, 'Untouched']]);
  });

  it('takes what goes by its id along: what its person asked to share, and everyone’s copy of it', async () => {
    await personal('dana', 'review');
    await personal('noor', 'review');
    await company('weekly');
    await company('review');
    // Dana's and Noor's, under the ids their own copies have now. The second goes by its own id.
    await db.updateTable('skills_v1_skills').set({ author_user_id: 'dana', author_skill_id: 'review' }).where('skill_id', '=', 'weekly').execute();
    await db.updateTable('skills_v1_skills').set({ author_user_id: 'noor' }).where('skill_id', '=', 'review').execute();
    const asked = { title: 'Review', description: 'd', connectors: '[]', body_md: 'x', bundle_tree_sha: null, decided_at: null, decided_by_user_id: null };
    await db
      .insertInto('skills_v1_share_requests')
      .values([
        { ...asked, request_id: 'r1', author_user_id: 'dana', skill_id: 'review' },
        { ...asked, request_id: 'r2', author_user_id: 'dana', skill_id: 'review', status: 'declined' },
        { ...asked, request_id: 'r3', author_user_id: 'sam', skill_id: 'review' },
      ])
      .execute();
    expect(await move([])).toMatchObject({ failed: 0 });
    const shared = await db.selectFrom('skills_v1_skills').select(['skill_id', 'author_user_id', 'author_skill_id']).orderBy('skill_id').execute();
    expect(shared).toEqual([
      { skill_id: 'review-2', author_user_id: 'noor', author_skill_id: 'review-2' },
      { skill_id: 'weekly', author_user_id: 'dana', author_skill_id: 'review-2' },
    ]);
    const requests = await db.selectFrom('skills_v1_share_requests').select(['request_id', 'skill_id']).orderBy('request_id').execute();
    expect(requests.map((r) => [r.request_id, r.skill_id])).toEqual([['r1', 'review-2'], ['r2', 'review-2'], ['r3', 'review']]);
  });

  it('leaves the company’s copy linked when only that one is renamed', async () => {
    await personal('dana', 'review', { manifest: 'name: [' });
    await company('review');
    await company('debug');
    await db.updateTable('skills_v1_skills').set({ author_user_id: 'dana' }).where('skill_id', '=', 'review').execute();
    await move([]);
    const shared = await db.selectFrom('skills_v1_skills').select(['skill_id', 'author_user_id', 'author_skill_id']).orderBy('skill_id').execute();
    expect(shared).toEqual([
      { skill_id: 'debug-2', author_user_id: null, author_skill_id: null },
      { skill_id: 'review-2', author_user_id: 'dana', author_skill_id: 'review' },
    ]);
  });

  it('is renamed for a draft too, and matched to one renamed before', async () => {
    await personal('dana', 'review', { body: 'one' });
    await draft('dana', 'fern', 'review', { body: 'one' });
    await draft('dana', 'juniper', 'review', { body: 'two' });
    await draft('dana', 'juniper', 'debug', { body: 'three' });
    await move([agent('fern'), agent('juniper')]);
    expect(await skillsOf('dana')).toEqual([
      ['debug-2', 'Debug', 'three'],
      ['review-2', 'Review', 'one'],
      ['review-juniper', 'Review (Juniper)', 'two'],
    ]);
  });

  it('keeps it when nobody can read its manifest, and is counted', async () => {
    await company('review', { manifest: 'name: [' });
    expect(await move([])).toMatchObject({ skipped: 1, failed: 0 });
    expect((await db.selectFrom('skills_v1_skills').select('skill_id').execute())[0]!.skill_id).toBe('review');
  });
});

it('leaves a share request alone, whatever its id', async () => {
  await db
    .insertInto('skills_v1_catalog_requests')
    .values({
      ...(await content('review', {}, 'dana')),
      request_id: 'r1',
      kind: 'share',
      requested_by_user_id: 'dana',
      source_owner_user_id: 'dana',
      status: 'pending',
      created_at: new Date(),
      updated_at: new Date(),
      decided_at: null,
      decided_by_user_id: null,
    })
    .execute();
  const before = await everything();
  await move([agent('fern')]);
  expect(await everything()).toEqual(before);
});

describe('running it again', () => {
  async function seed(): Promise<Agent[]> {
    await company('review');
    await draft('dana', 'fern', 'notes', { title: 'Meeting notes' });
    await draft('dana', 'juniper', 'triage', { body: 'one' });
    await draft('dana', 'fern', 'triage', { body: 'two' });
    return [agent('fern'), agent('juniper')];
  }

  it('changes nothing', async () => {
    const agents = await seed();
    expect(await move(agents)).toEqual({ connectors: [], leftOut: [], skillsMoved: 3, skipped: 0, failed: 0 });
    const after = await everything();
    expect(await move(agents)).toEqual({ connectors: [], leftOut: [], skillsMoved: 0, skipped: 0, failed: 0 });
    expect(await everything()).toEqual(after);
  });

  it.each(['skills_v1_user_skills', 'skills_v1_authored'] as const)(
    'finishes what a failed write to %s left, without duplicates',
    async (table) => {
      const agents = await seed();
      await breakWrites(table, 'triage');
      expect((await move(agents)).failed).toBeGreaterThan(0);
      // Never a skill without its draft marked, nor a marked draft without its skill.
      const marked = Object.values(await statuses()).filter((s) => s === 'adopted');
      expect(await skillsOf('dana')).toHaveLength(marked.length);

      await repair(table);
      expect(await move(agents)).toMatchObject({ failed: 0 });
      expect((await skillsOf('dana')).map(([, , body]) => body).sort()).toEqual(['# notes', 'one', 'two']);
      expect(new Set(Object.values(await statuses()))).toEqual(new Set(['adopted']));
    },
  );

  // What `renamed_from` is for: by then neither its id nor its title says so.
  it('matches a draft left over to the skill its twin became under another name', async () => {
    await personal('dana', 'notes', { body: 'zero' });
    await draft('dana', 'fern', 'notes', { body: 'one' });
    await draft('dana', 'juniper', 'notes', { body: 'one' });
    const plan = await planMove(db, [agent('fern'), agent('juniper')]);
    await applyMove(db, logger, { ...plan, drafts: plan.drafts.slice(0, 1) });
    expect(await statuses()).toEqual({ 'fern/notes': 'adopted', 'juniper/notes': 'active' });
    await move([agent('fern'), agent('juniper')]);
    expect(await skillsOf('dana')).toEqual([
      ['notes', undefined, 'zero'],
      ['notes-fern', 'Notes (Fern)', 'one'],
    ]);
    expect(await statuses()).toEqual({ 'fern/notes': 'adopted', 'juniper/notes': 'adopted' });
  });

  it('matches a draft left over to the skill of that id, when only that one was renamed so far', async () => {
    await personal('dana', 'review', { title: 'Check my work', body: 'same' });
    await draft('dana', 'fern', 'review', { title: 'Look it over', body: 'same' });
    const plan = await planMove(db, [agent('fern')]);
    await applyMove(db, logger, { ...plan, drafts: [] });
    expect(await statuses()).toEqual({ 'fern/review': 'active' });
    await move([agent('fern')]);
    expect(await skillsOf('dana')).toEqual([['check-my-work', 'Check my work', 'same']]);
    expect(await statuses()).toEqual({ 'fern/review': 'adopted' });
  });

  it('stops between two writes when told to, and goes on from there', async () => {
    const agents = await seed();
    // Aborted once the rename and the first draft are written.
    let asked = 0;
    const signal = { get aborted() { return ++asked > 2; } } as AbortSignal;
    expect(await call({ agents, signal })).toMatchObject({ skillsMoved: 1, failed: 0 });
    expect(Object.values(await statuses()).filter((s) => s === 'adopted')).toHaveLength(1);
    expect(await move(agents)).toMatchObject({ skillsMoved: 2, failed: 0 });
    expect(await skillsOf('dana')).toHaveLength(3);
  });

  it.each([
    ['body', { body_md: 'new' }],
    ['manifest', { manifest_yaml: manifest('notes', { title: 'New' }) }],
    ['files', { bundle_tree_sha: 'new' }],
  ])('never marks a draft whose %s changed after the plan was made', async (_what, edit) => {
    await draft('dana', 'fern', 'notes', { title: 'Old', body: 'old' });
    const plan = await planMove(db, [agent('fern')]);
    await db.updateTable('skills_v1_authored').set(edit).execute();
    expect(await applyMove(db, logger, plan)).toEqual({ skillsMoved: 0, failed: 1 });
    expect(await skillsOf('dana')).toEqual([]);
    expect(await statuses()).toEqual({ 'fern/notes': 'active' });
    await move([agent('fern')]);
    const [moved] = await db.selectFrom('skills_v1_user_skills').selectAll().execute();
    expect(moved).toMatchObject(edit);
  });

  it.each(['adopted', 'quarantined'])('never moves a draft that was %s after the plan was made', async (status) => {
    await draft('dana', 'fern', 'notes');
    const plan = await planMove(db, [agent('fern')]);
    await db.updateTable('skills_v1_authored').set({ status }).execute();
    expect(await applyMove(db, logger, plan)).toEqual({ skillsMoved: 0, failed: 1 });
    expect(await skillsOf('dana')).toEqual([]);
    expect(await statuses()).toEqual({ 'fern/notes': status });
    expect(await move([agent('fern')])).toMatchObject({ skillsMoved: 0, failed: 0 });
  });

  it('never gives a draft a name its person took after the plan was made', async () => {
    await draft('dana', 'fern', 'notes', { title: 'Meeting notes', body: 'draft' });
    const plan = await planMove(db, [agent('fern')]);
    await personal('dana', 'other', { title: 'meeting  notes', body: 'taken' });
    expect(await applyMove(db, logger, plan)).toEqual({ skillsMoved: 0, failed: 1 });
    expect(await statuses()).toEqual({ 'fern/notes': 'active' });
    await move([agent('fern')]);
    expect(await skillsOf('dana')).toEqual([
      ['notes', 'Meeting notes (Fern)', 'draft'],
      ['other', 'meeting  notes', 'taken'],
    ]);
  });

  it('never renames over an edit made after the plan', async () => {
    await company('review', { title: 'Old' });
    await personal('dana', 'review', { title: 'Old' });
    const plan = await planMove(db, []);
    const edit = { manifest_yaml: manifest('review', { title: 'New' }) };
    await db.updateTable('skills_v1_skills').set(edit).execute();
    await db.updateTable('skills_v1_user_skills').set(edit).execute();
    const before = await everything();
    expect(await applyMove(db, logger, plan)).toEqual({ skillsMoved: 0, failed: 2 });
    expect(await everything()).toEqual(before);
    await move([]);
    expect(await skillsOf('dana')).toEqual([['new', 'New', expect.anything()]]);
  });

  it.each([
    ['body', { body_md: 'edited' }],
    ['files', { bundle_tree_sha: 'edited' }],
    ['manifest', { manifest_yaml: manifest('notes', { title: 'Edited' }) }],
  ])('never folds a draft into a skill whose %s changed since', async (_what, edit) => {
    await personal('dana', 'notes', { body: 'same' });
    await draft('dana', 'fern', 'notes', { body: 'same' });
    const plan = await planMove(db, [agent('fern')]);
    await db.updateTable('skills_v1_user_skills').set(edit).execute();
    expect(await applyMove(db, logger, plan)).toEqual({ skillsMoved: 0, failed: 1 });
    expect(await statuses()).toEqual({ 'fern/notes': 'active' });
  });
});

it('can be planned without changing anything', async () => {
  await company('review', { connectors: ['help-desk'], onByDefault: true });
  await personal('dana', 'notes', { body: 'one' });
  await draft('dana', 'fern', 'notes', { body: 'two' });
  await draft('dana', 'fern', 'broken', { manifest: 'name: [' });
  const before = await everything();
  const connectors = [{ agentId: 'fern', connectorId: 'help-desk', onlyFromDraft: false, onlyForUserId: null }];
  // The hook says how many would move, the function which ones.
  expect(await plan([agent('fern')])).toEqual({ connectors, leftOut: [], skillsMoved: 1, skipped: 1, failed: 0 });
  expect(await planMove(db, [agent('fern')])).toMatchObject({
    connectors,
    renames: [{ ownerUserId: null, skillId: 'review', newSkillId: 'review-2' }],
    drafts: [{ ownerUserId: 'dana', agentId: 'fern', skillId: 'notes', newSkillId: 'notes-fern' }],
    skipped: [{ ownerUserId: 'dana', agentId: 'fern', skillId: 'broken', code: 'invalid-yaml' }],
  });
  expect(await everything()).toEqual(before);
});

it('logs ids and counts, never a name or any text', async () => {
  await company('review', { title: 'Secret title', body: 'Secret body' });
  await personal('dana', 'notes', { title: 'Secret title', body: 'Secret body' });
  await draft('dana', 'agt-1', 'notes', { title: 'Secret title', body: 'Secret other body' });
  await draft('dana', 'agt-1', 'broken', { manifest: 'Secret: [' });
  await draft('dana', 'agt-1', 'stuck', { title: 'Secret title', body: 'Secret body' });
  await breakWrites('skills_v1_user_skills', 'stuck');
  await move([agent('agt-1', { displayName: 'Hidden' })]);
  expect(logged).toContain('"skillId":"stuck"');
  expect(logged).toMatch(/"skillsMoved":1,"skipped":1,"failed":1/);
  expect(logged).not.toMatch(/secret (title|body|other)|Hidden|disk on fire/i);
});
