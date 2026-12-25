import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import {
  stopPostgresContainer,
  startTestContainer,
} from '@ax/test-harness';
import { Kysely, PostgresDialect } from 'kysely';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import pg from 'pg';
import { runSkillsMigration, type SkillsDatabase } from '../migrations.js';
import { createSkillsStore, type NewText, type SkillsStore } from '../store.js';
import { createInMemoryBundleStore } from '../blob-bundle-store.js';
import { companySkills } from './_company-skills.js';
import { personSkills } from './_person-skills.js';

let container: StartedPostgreSqlContainer;
let connectionString: string;
const opened: Kysely<SkillsDatabase>[] = [];

// Sample manifest. TASK-100 — a skill carries no capability block; it references
// the connector(s) it uses, which round-trip through list/get/resolve.
const SAMPLE_MANIFEST = `name: github
description: Know-how for driving the GitHub connector.
version: 1
connectors:
  - github
`;

const SAMPLE_BODY = '# GitHub\n\nGitHub skill body.\n';

const WRITTEN: NewText = { description: 'Access the GitHub REST API.', manifestYaml: SAMPLE_MANIFEST, bodyMd: SAMPLE_BODY, version: 1 };

/** Change this on the version there is. */
const changed = async (store: SkillsStore, id: string, changes: Partial<NewText>) =>
  store.edit({ ...WRITTEN, ...changes, id, title: 'GitHub', revision: (await store.get(id))!.revision! });

function makeKysely(): Kysely<SkillsDatabase> {
  const k = new Kysely<SkillsDatabase>({
    dialect: new PostgresDialect({
      pool: new pg.Pool({ connectionString, max: 2 }),
    }),
  });
  opened.push(k);
  return k;
}

beforeAll(async () => {
  container = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine'));
  connectionString = container.getConnectionUri();
}, 120_000);

afterEach(async () => {
  while (opened.length > 0) {
    const k = opened.pop()!;
    try {
      await k.schema.dropTable('skills_v1_skill_files').ifExists().execute();
    } catch {
      /* drained pool */
    }
    try {
      await k.schema.dropTable('skills_v1_user_skills').ifExists().execute();
    } catch {
      /* drained pool */
    }
    try {
      await k.schema.dropTable('skills_v1_skills').ifExists().execute();
    } catch {
      /* drained pool */
    }
    await k.destroy().catch(() => {});
  }
});

afterAll(async () => {
  if (container) await stopPostgresContainer(container);
});

describe('SkillsStore', () => {
  it('an edit changes everything it says, and nothing else', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const store = createSkillsStore(db);
    expect(await store.add({ title: 'GitHub', ...WRITTEN, sourceUrl: 'https://example.com/skill.md' })).toBe('github');
    const { updatedAt: _then, revision: _first, ...before } = (await store.get('github'))!;

    const changes = { description: 'Updated description.', bodyMd: '# Updated GitHub\n', version: 2 };
    expect(await changed(store, 'github', { ...changes, sourceUrl: 'https://example.com/other.md' })).toBe('updated');
    expect(await store.get('github')).toMatchObject({ ...before, ...changes, sourceUrl: 'https://example.com/other.md' });
  });

  it('list() returns all skills ordered by skill_id with connectors parsed', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const store = companySkills(db, createInMemoryBundleStore());

    await store.upsert({
      id: 'github',
      description: 'GitHub.',
      manifestYaml: SAMPLE_MANIFEST,
      bodyMd: SAMPLE_BODY,
      version: 1,
    });

    const aManifest = 'name: airtable\ndescription: Airtable skill.\n';
    await store.upsert({
      id: 'airtable',
      description: 'Airtable.',
      manifestYaml: aManifest,
      bodyMd: '# Airtable\n',
      version: 0,
    });

    const skills = await store.list();
    expect(skills.map((s) => s.id)).toEqual(['airtable', 'github']);
    // connectors re-parsed from manifest_yaml (the only declared reach now)
    const github = skills.find((s) => s.id === 'github');
    expect(github?.connectors).toEqual(['github']);
    expect('capabilities' in (github ?? {})).toBe(false);
  });

  it('get(id) returns full detail for existing skill, null for missing', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const store = companySkills(db, createInMemoryBundleStore());

    expect(await store.get('github')).toBeNull();

    await store.upsert({
      id: 'github',
      description: 'GitHub.',
      manifestYaml: SAMPLE_MANIFEST,
      bodyMd: SAMPLE_BODY,
      version: 1,
    });

    const detail = await store.get('github');
    expect(detail).not.toBeNull();
    expect(detail!.id).toBe('github');
    expect(detail!.bodyMd).toBe(SAMPLE_BODY);
    expect(detail!.manifestYaml).toBe(SAMPLE_MANIFEST);
    expect(typeof detail!.updatedAt).toBe('string');
    // updatedAt is a valid ISO timestamp — `new Date(garbage)` returns
    // Invalid Date (does not throw), so check round-trip parse equality
    // to actually pin the format.
    const parsedUpdatedAt = new Date(detail!.updatedAt);
    expect(Number.isNaN(parsedUpdatedAt.getTime())).toBe(false);
    expect(parsedUpdatedAt.toISOString()).toBe(detail!.updatedAt);
  });

  // TASK-92/TASK-100 — a skill that declares a non-empty connectors[] soft-
  // dependency list round-trips it across list/get/resolve (derived from
  // manifest_yaml — no stored column). This is the ONLY reach a skill declares.
  it('round-trips a non-empty connectors[] across list/get/resolve', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const store = companySkills(db, createInMemoryBundleStore());

    const manifestWithConnectors = `name: github
description: GitHub helper with declared connectors.
version: 1
connectors:
  - github-connector
  - gitlab_ce
`;

    await store.upsert({
      id: 'github',
      description: 'GitHub.',
      manifestYaml: manifestWithConnectors,
      bodyMd: SAMPLE_BODY,
      version: 1,
    });

    // summary (list)
    const [summary] = await store.list();
    expect(summary?.connectors).toEqual(['github-connector', 'gitlab_ce']);

    // detail (get)
    const detail = await store.get('github');
    expect(detail?.connectors).toEqual(['github-connector', 'gitlab_ce']);

    // resolved (resolve)
    const [resolved] = await store.resolve(['github']);
    expect(resolved?.connectors).toEqual(['github-connector', 'gitlab_ce']);
  });

  it('surfaces connectors as [] for a skill with no connectors: (additive default)', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const store = companySkills(db, createInMemoryBundleStore());

    // A bare cap-free manifest that declares no connectors: → the default is [].
    await store.upsert({
      id: 'github',
      description: 'GitHub know-how.',
      manifestYaml: 'name: github\ndescription: GitHub know-how.\nversion: 1\n',
      bodyMd: SAMPLE_BODY,
      version: 1,
    });

    const detail = await store.get('github');
    expect(detail?.connectors).toEqual([]);
    const [resolved] = await store.resolve(['github']);
    expect(resolved?.connectors).toEqual([]);
  });

  it('one that is on by default says so in get() and list()', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const store = createSkillsStore(db);
    await store.add({ title: 'GitHub', ...WRITTEN, defaultAttached: true });
    expect((await store.get('github'))!.defaultAttached).toBe(true);
    expect((await store.list()).map((s) => s.defaultAttached)).toEqual([true]);
  });

  it("an edit that doesn't say leaves defaultAttached as it was", async () => {
    // Nobody can switch it any more, but the one-time move to shared skills
    // reads it to work out which connectors an agent had. An admin fixing a
    // typo first must not lose anyone a connector.
    const db = makeKysely();
    await runSkillsMigration(db);
    const store = createSkillsStore(db);
    await store.add({ title: 'GitHub', ...WRITTEN, defaultAttached: true });
    await changed(store, 'github', { bodyMd: '# Heart beat\n' });
    expect(await store.get('github')).toMatchObject({ bodyMd: '# Heart beat\n', defaultAttached: true });
    await changed(store, 'github', { defaultAttached: false });
    expect((await store.get('github'))!.defaultAttached).toBe(false);
  });

  it('getDefaults() returns ResolvedSkill[] for default-attached rows ordered by id', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const store = companySkills(db, createInMemoryBundleStore());

    // Two defaults + one explicit-only skill.
    await store.upsert({
      id: 'heartbeat',
      description: 'd',
      manifestYaml: 'name: heartbeat\ndescription: d\n',
      bodyMd: '# heartbeat\n',
      version: 0,
      defaultAttached: true,
    });
    await store.upsert({
      id: 'acceptance-canary',
      description: 'd',
      manifestYaml: 'name: acceptance-canary\ndescription: d\n',
      bodyMd: '# canary\n',
      version: 0,
      defaultAttached: true,
    });
    await store.upsert({
      id: 'github',
      description: 'd',
      manifestYaml: SAMPLE_MANIFEST,
      bodyMd: SAMPLE_BODY,
      version: 1,
      defaultAttached: false,
    });

    const defaults = await store.getDefaults();
    expect(defaults.map((s) => s.id)).toEqual(['acceptance-canary', 'heartbeat']);
    // Returns the ResolvedSkill shape — same as resolve().
    expect(defaults[0]).toMatchObject({
      id: 'acceptance-canary',
      bodyMd: '# canary\n',
      connectors: [],
    });
    expect(defaults[0]).toHaveProperty('manifestYaml');
  });

  it('persists and reads back sourceUrl', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const store = companySkills(db, createInMemoryBundleStore());

    await store.upsert({
      id: 'su-skill',
      description: 'd',
      manifestYaml: 'name: su-skill\ndescription: d\n',
      bodyMd: 'b',
      version: 1,
      sourceUrl: 'https://example.com/skill.md',
    });
    const summary = (await store.list()).find((s) => s.id === 'su-skill');
    expect(summary?.sourceUrl).toBe('https://example.com/skill.md');

    const detail = await store.get('su-skill');
    expect(detail!.sourceUrl).toBe('https://example.com/skill.md');
  });

  it('an edit without a sourceUrl clears it', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const store = createSkillsStore(db);
    await store.add({ title: 'GitHub', ...WRITTEN, sourceUrl: 'https://example.com/skill.md' });
    await changed(store, 'github', { version: 2 });
    expect((await store.get('github'))!.sourceUrl).toBeUndefined();
  });

  // TASK-100 — mcpServers (and all capabilities) live on the connector now, not
  // the skill manifest, so the old "roundtrips capabilities.mcpServers" store
  // test was removed; @ax/connectors owns that round-trip.

  it('resolve preserves input order and drops unknown ids silently', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const store = companySkills(db, createInMemoryBundleStore());

    await store.upsert({
      id: 'github',
      description: 'GitHub.',
      manifestYaml: SAMPLE_MANIFEST,
      bodyMd: SAMPLE_BODY,
      version: 1,
    });

    const slackManifest = `name: slack
description: Post to Slack.
version: 0
connectors:
  - slack
`;
    await store.upsert({
      id: 'slack',
      description: 'Slack.',
      manifestYaml: slackManifest,
      bodyMd: '# Slack\n',
      version: 0,
    });

    // Input order: missing, slack, also-missing, github → only slack+github returned in that order.
    const resolved = await store.resolve(['missing', 'slack', 'also-missing', 'github']);
    expect(resolved.map((r) => r.id)).toEqual(['slack', 'github']);

    const github = resolved.find((r) => r.id === 'github');
    expect(github?.connectors).toEqual(['github']);
  });

  // TASK-100 — packages (and all capabilities) live on the connector now; the
  // old "skills:resolve carries capabilities.packages" store test was removed.

  it('files: added, left alone by an edit that says nothing, replaced, and cleared by an empty list', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const store = createSkillsStore(db);
    const files = async () => {
      const [detail, [resolved], row] = await Promise.all([
        store.get('github'),
        store.resolve(['github']),
        db.selectFrom('skills_v1_skills').select('bundle_tree_sha').where('skill_id', '=', 'github').executeTakeFirstOrThrow(),
      ]);
      expect(resolved!.files).toEqual(detail!.files);
      // A pointer when there are any, and none when there aren't.
      if (detail!.files.length === 0) expect(row.bundle_tree_sha).toBeNull();
      else expect(row.bundle_tree_sha).toMatch(/^[0-9a-f]{64}$/);
      return detail!.files;
    };

    const script = [{ path: 'scripts/run.py', contents: 'print(1)' }];
    await store.add({ title: 'GitHub', ...WRITTEN, files: script });
    expect(await files()).toEqual(script);
    // The text alone changed. Taking that for "no files" would lose them without a word.
    await changed(store, 'github', { bodyMd: '# edited\n', version: 2 });
    expect(await files()).toEqual(script);
    const data = [{ path: 'data/x.json', contents: '{}' }];
    await changed(store, 'github', { files: data });
    expect(await files()).toEqual(data);
    await changed(store, 'github', { files: [] });
    expect(await files()).toEqual([]);

    expect(await store.add({ title: 'Without files', ...WRITTEN })).toBe('without-files');
    expect((await store.get('without-files'))!.files).toEqual([]);
  });

  it('resolve over multiple ids returns each skill its own files (no N+1 leak)', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const store = companySkills(db, createInMemoryBundleStore());
    await store.upsert({
      id: 'alpha',
      description: 'd',
      manifestYaml: 'name: alpha\ndescription: d\n',
      bodyMd: '# a\n',
      version: 1,
      files: [{ path: 'a.txt', contents: 'A' }],
    });
    await store.upsert({
      id: 'beta',
      description: 'd',
      manifestYaml: 'name: beta\ndescription: d\n',
      bodyMd: '# b\n',
      version: 1,
      files: [{ path: 'b.txt', contents: 'B' }],
    });
    const resolved = await store.resolve(['alpha', 'beta']);
    expect(resolved.map((r) => r.id)).toEqual(['alpha', 'beta']);
    expect(resolved[0]?.files).toEqual([{ path: 'a.txt', contents: 'A' }]);
    expect(resolved[1]?.files).toEqual([{ path: 'b.txt', contents: 'B' }]);
  });

  it("a company skill is saved when the database can't hold its version or source as it is", async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const skill = {
      ...WRITTEN,
      manifestYaml: `${SAMPLE_MANIFEST}# as it was\n`,
      version: 202612240530,
      sourceUrl: 'https://example.com/skill.md\0',
    };
    const saved = { version: 2_147_483_647, sourceUrl: 'https://example.com/skill.md', manifestYaml: skill.manifestYaml };
    const store = createSkillsStore(db);
    expect(await store.add({ title: 'GitHub', ...skill })).toBe('github');
    expect(await store.get('github')).toMatchObject(saved);
    expect(await changed(store, 'github', { ...skill, bodyMd: 'Other.\n' })).toBe('updated');
    expect(await store.get('github')).toMatchObject(saved);
  });

  it("reads a person's skill with its files", async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const userStore = personSkills(db, createInMemoryBundleStore());
    await userStore.upsert({
      ownerUserId: 'alice', id: 'demo', description: 'd',
      manifestYaml: SAMPLE_MANIFEST, bodyMd: SAMPLE_BODY, version: 1,
      files: [{ path: 'scripts/run.py', contents: 'print(1)' }],
    });
    expect((await userStore.get('alice', 'demo'))?.files).toEqual([{ path: 'scripts/run.py', contents: 'print(1)' }]);
    const [resolved] = await userStore.resolve('alice', ['demo']);
    expect(resolved?.files).toEqual([{ path: 'scripts/run.py', contents: 'print(1)' }]);
  });

  it("TASK-690: a company skill's files are charged to nobody", async () => {
    // The storage limit charges whoever `blob:put` is called for. Nobody owns
    // these. The files of a person's skill arrive with an offer, and
    // skill-offers.test.ts has whose they are.
    const db = makeKysely();
    await runSkillsMigration(db);
    const inner = createInMemoryBundleStore();
    const owners: Array<string | undefined> = [];
    const store = createSkillsStore(db, {
      readTree: (sha) => inner.readTree(sha),
      writeTree: (files, owner) => {
        owners.push(owner);
        return inner.writeTree(files, owner);
      },
    });
    await store.add({ title: 'GitHub', ...WRITTEN, files: [{ path: 'b.txt', contents: 'B' }] });
    await changed(store, 'github', { files: [{ path: 'c.txt', contents: 'C' }] });
    expect(owners).toEqual([undefined, undefined]);
  });
});
