import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import {
  stopPostgresContainer,
  startTestContainer,
} from '@ax/test-harness';
import { Kysely, PostgresDialect, sql } from 'kysely';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import pg from 'pg';
import { collectBundleRefs } from '../blob-refs-store.js';
import { runSkillsMigration, type SkillsDatabase } from '../migrations.js';

let container: StartedPostgreSqlContainer;
let connectionString: string;
const opened: Kysely<SkillsDatabase>[] = [];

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
      await k.schema.dropTable('skills_v1_catalog_requests').ifExists().execute();
    } catch {
      /* drained pool — ignore */
    }
    try {
      await k.schema.dropTable('skills_v1_offers').ifExists().execute();
    } catch {
      /* drained pool — ignore */
    }
    try {
      await k.schema.dropTable('skills_v1_share_requests').ifExists().execute();
    } catch {
      /* drained pool — ignore */
    }
    try {
      await k.schema.dropTable('skills_v1_authored').ifExists().execute();
    } catch {
      /* drained pool — ignore */
    }
    try {
      await k.schema.dropTable('skills_v1_user_attachments').ifExists().execute();
    } catch {
      /* drained pool — ignore */
    }
    try {
      await k.schema.dropTable('skills_v1_skill_files').ifExists().execute();
    } catch {
      /* drained pool — ignore */
    }
    try {
      await k.schema.dropTable('skills_v1_user_skills').ifExists().execute();
    } catch {
      /* drained pool — ignore */
    }
    try {
      await k.schema.dropTable('skills_v1_skills').ifExists().execute();
    } catch {
      /* drained pool — ignore */
    }
    await k.destroy().catch(() => {});
  }
});

afterAll(async () => {
  if (container) await stopPostgresContainer(container);
});

describe('runSkillsMigration', () => {
  it('creates skills_v1_skills table', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);

    const tables = await sql<{ table_name: string }>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'skills_v1_skills'
    `.execute(db);
    expect(tables.rows.map((r) => r.table_name)).toEqual(['skills_v1_skills']);
  });

  it('columns exist with expected types', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);

    const cols = await sql<{ column_name: string; data_type: string; udt_name: string }>`
      SELECT column_name, data_type, udt_name
        FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'skills_v1_skills'
       ORDER BY ordinal_position
    `.execute(db);

    const byName = Object.fromEntries(
      cols.rows.map((r) => [r.column_name, { data_type: r.data_type, udt_name: r.udt_name }]),
    );

    expect(byName['skill_id']?.data_type).toBe('text');
    expect(byName['description']?.data_type).toBe('text');
    expect(byName['manifest_yaml']?.data_type).toBe('text');
    expect(byName['body_md']?.data_type).toBe('text');
    expect(byName['version']?.data_type).toBe('integer');
    // TIMESTAMPTZ maps to 'timestamp with time zone' in data_type
    expect(byName['created_at']?.data_type).toBe('timestamp with time zone');
    expect(byName['updated_at']?.data_type).toBe('timestamp with time zone');
  });

  it('is idempotent — running twice does not throw', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    await runSkillsMigration(db);

    // Table is still usable after double migration.
    await db
      .insertInto('skills_v1_skills')
      .values({
        skill_id: 'github',
        description: 'GitHub skill',
        manifest_yaml: 'name: github\ndescription: GitHub\n',
        body_md: '# GitHub',
        version: 1,
        created_at: new Date(),
        updated_at: new Date(),
      })
      .execute();
    const rows = await db.selectFrom('skills_v1_skills').select('skill_id').execute();
    expect(rows).toHaveLength(1);
  });

  it('PRIMARY KEY rejects duplicate skill_id (pg error 23505)', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);

    const row = {
      skill_id: 'github',
      description: 'GitHub skill',
      manifest_yaml: 'name: github\ndescription: GitHub\n',
      body_md: '# GitHub',
      version: 1,
      created_at: new Date(),
      updated_at: new Date(),
    };

    await db.insertInto('skills_v1_skills').values(row).execute();

    let caught: unknown;
    try {
      await db.insertInto('skills_v1_skills').values({ ...row, version: 2 }).execute();
    } catch (err) {
      caught = err;
    }
    expect((caught as { code?: string } | undefined)?.code).toBe('23505');
  });

  it('default_attached column exists with the expected default', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);

    const cols = await sql<{ column_name: string; data_type: string; column_default: string | null; is_nullable: string }>`
      SELECT column_name, data_type, column_default, is_nullable
        FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'skills_v1_skills'
         AND column_name = 'default_attached'
    `.execute(db);

    expect(cols.rows).toHaveLength(1);
    expect(cols.rows[0]?.data_type).toBe('boolean');
    expect(cols.rows[0]?.is_nullable).toBe('NO');
    // postgres normalises `DEFAULT false` to the textual literal "false".
    expect(cols.rows[0]?.column_default).toBe('false');
  });

  it('migration is idempotent when the column already exists', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    // Run again — should not throw.
    await runSkillsMigration(db);

    // Smoke: column still readable, default holds.
    await db
      .insertInto('skills_v1_skills')
      .values({
        skill_id: 'rerun',
        description: 'd',
        manifest_yaml: 'name: rerun\ndescription: d\n',
        body_md: '',
        version: 0,
        created_at: new Date(),
        updated_at: new Date(),
      })
      .execute();
    const rows = await db
      .selectFrom('skills_v1_skills')
      .select(['skill_id', 'default_attached'])
      .execute();
    expect(rows).toEqual([{ skill_id: 'rerun', default_attached: false }]);
  });

  it('source_url column exists and is nullable TEXT', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);

    const cols = await sql<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>`
      SELECT column_name, data_type, is_nullable, column_default
        FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'skills_v1_skills'
         AND column_name = 'source_url'
    `.execute(db);

    expect(cols.rows).toHaveLength(1);
    expect(cols.rows[0]?.data_type).toBe('text');
    expect(cols.rows[0]?.is_nullable).toBe('YES');
    expect(cols.rows[0]?.column_default).toBeNull();
  });

  it('creates skills_v1_skill_files with the compound PK', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);

    // Insert two files for one skill; the compound PK (scope, owner_user_id,
    // skill_id, path) must allow distinct paths and reject a duplicate path.
    await db
      .insertInto('skills_v1_skill_files')
      .values([
        { scope: 'global', owner_user_id: '', skill_id: 'demo', path: 'scripts/a.py', contents: 'print(1)' },
        { scope: 'global', owner_user_id: '', skill_id: 'demo', path: 'data/b.json', contents: '{}' },
      ])
      .execute();

    const rows = await db
      .selectFrom('skills_v1_skill_files')
      .selectAll()
      .where('skill_id', '=', 'demo')
      .orderBy('path')
      .execute();
    expect(rows.map((r) => r.path)).toEqual(['data/b.json', 'scripts/a.py']);

    await expect(
      db
        .insertInto('skills_v1_skill_files')
        .values({ scope: 'global', owner_user_id: '', skill_id: 'demo', path: 'scripts/a.py', contents: 'dup' })
        .execute(),
    ).rejects.toThrow();
  });

  it('skills_v1_skills has a nullable bundle_tree_sha column', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);

    // Insert WITHOUT bundle_tree_sha → defaults to NULL.
    await db
      .insertInto('skills_v1_skills')
      .values({
        skill_id: 'demo',
        description: 'd',
        manifest_yaml: 'name: demo\ndescription: d\nversion: 1\n',
        body_md: '# demo\n',
        version: 1,
      })
      .execute();
    const row = await db
      .selectFrom('skills_v1_skills')
      .select(['skill_id', 'bundle_tree_sha'])
      .where('skill_id', '=', 'demo')
      .executeTakeFirstOrThrow();
    expect(row.bundle_tree_sha).toBeNull();

    // And it accepts a SHA string.
    await db
      .updateTable('skills_v1_skills')
      .set({ bundle_tree_sha: 'a'.repeat(40) })
      .where('skill_id', '=', 'demo')
      .execute();
    const updated = await db
      .selectFrom('skills_v1_skills')
      .select('bundle_tree_sha')
      .where('skill_id', '=', 'demo')
      .executeTakeFirstOrThrow();
    expect(updated.bundle_tree_sha).toBe('a'.repeat(40));
  });

  it('source_url migration is idempotent on re-run', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    await runSkillsMigration(db);

    // smoke: insert with explicit NULL source_url succeeds
    await db
      .insertInto('skills_v1_skills')
      .values({
        skill_id: 'su-smoke',
        description: 'd',
        manifest_yaml: 'name: su-smoke\ndescription: d\n',
        body_md: '',
        version: 0,
        source_url: null,
        created_at: new Date(),
        updated_at: new Date(),
      })
      .execute();
    const r = await db.selectFrom('skills_v1_skills').selectAll().where('skill_id', '=', 'su-smoke').executeTakeFirstOrThrow();
    expect(r.source_url).toBeNull();
  });
});

describe('runSkillsMigration — skills_v1_user_skills side-table', () => {
  // SkillsDatabase now includes skills_v1_user_skills, so makeKysely() is sufficient.

  it('creates skills_v1_user_skills table', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);

    const tables = await sql<{ table_name: string }>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'skills_v1_user_skills'
    `.execute(db);
    expect(tables.rows.map((r) => r.table_name)).toEqual(['skills_v1_user_skills']);
  });

  it('columns exist with expected types', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);

    const cols = await sql<{
      column_name: string;
      data_type: string;
      is_nullable: string;
      column_default: string | null;
    }>`
      SELECT column_name, data_type, is_nullable, column_default
        FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'skills_v1_user_skills'
       ORDER BY ordinal_position
    `.execute(db);

    const byName = Object.fromEntries(
      cols.rows.map((r) => [
        r.column_name,
        { data_type: r.data_type, is_nullable: r.is_nullable, column_default: r.column_default },
      ]),
    );

    expect(byName['owner_user_id']?.data_type).toBe('text');
    expect(byName['owner_user_id']?.is_nullable).toBe('NO');
    expect(byName['skill_id']?.data_type).toBe('text');
    expect(byName['skill_id']?.is_nullable).toBe('NO');
    expect(byName['description']?.data_type).toBe('text');
    expect(byName['manifest_yaml']?.data_type).toBe('text');
    expect(byName['body_md']?.data_type).toBe('text');
    expect(byName['version']?.data_type).toBe('integer');
    expect(byName['source_url']?.data_type).toBe('text');
    expect(byName['source_url']?.is_nullable).toBe('YES');
    expect(byName['default_attached']?.data_type).toBe('boolean');
    expect(byName['default_attached']?.is_nullable).toBe('NO');
    expect(byName['default_attached']?.column_default).toBe('false');
    expect(byName['created_at']?.data_type).toBe('timestamp with time zone');
    expect(byName['updated_at']?.data_type).toBe('timestamp with time zone');
  });

  it('compound PRIMARY KEY allows same skill_id with different owner_user_id', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);

    const base = {
      skill_id: 'github',
      description: 'GitHub skill',
      manifest_yaml: 'name: github\ndescription: GitHub\n',
      body_md: '# GitHub',
      version: 1,
      source_url: null,
      default_attached: false,
      created_at: new Date(),
      updated_at: new Date(),
    };

    // Two rows with the same skill_id but different owner_user_id — both must succeed.
    await db.insertInto('skills_v1_user_skills').values({ ...base, owner_user_id: 'user-a' }).execute();
    await db.insertInto('skills_v1_user_skills').values({ ...base, owner_user_id: 'user-b' }).execute();

    const rows = await db.selectFrom('skills_v1_user_skills').select(['owner_user_id', 'skill_id']).orderBy('owner_user_id').execute();
    expect(rows).toHaveLength(2);
    expect(rows[0]?.owner_user_id).toBe('user-a');
    expect(rows[1]?.owner_user_id).toBe('user-b');
  });

  it('compound PRIMARY KEY rejects duplicate (owner_user_id, skill_id) with pg error 23505', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);

    const row = {
      owner_user_id: 'user-a',
      skill_id: 'github',
      description: 'GitHub skill',
      manifest_yaml: 'name: github\ndescription: GitHub\n',
      body_md: '# GitHub',
      version: 1,
      source_url: null,
      default_attached: false,
      created_at: new Date(),
      updated_at: new Date(),
    };

    await db.insertInto('skills_v1_user_skills').values(row).execute();

    let caught: unknown;
    try {
      await db.insertInto('skills_v1_user_skills').values({ ...row, version: 2 }).execute();
    } catch (err) {
      caught = err;
    }
    expect((caught as { code?: string } | undefined)?.code).toBe('23505');
  });

  it('skills_v1_user_skills has a nullable bundle_tree_sha column', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    await db
      .insertInto('skills_v1_user_skills')
      .values({
        owner_user_id: 'alice',
        skill_id: 'demo',
        description: 'd',
        manifest_yaml: 'name: demo\ndescription: d\nversion: 1\n',
        body_md: '# demo\n',
        version: 1,
      })
      .execute();
    const row = await db
      .selectFrom('skills_v1_user_skills')
      .select('bundle_tree_sha')
      .where('owner_user_id', '=', 'alice')
      .where('skill_id', '=', 'demo')
      .executeTakeFirstOrThrow();
    expect(row.bundle_tree_sha).toBeNull();
  });

  it('is idempotent — running runSkillsMigration twice does not throw and table stays usable', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    await runSkillsMigration(db);

    await db
      .insertInto('skills_v1_user_skills')
      .values({
        owner_user_id: 'user-x',
        skill_id: 'my-skill',
        description: 'A test skill',
        manifest_yaml: 'name: my-skill\ndescription: A test skill\n',
        body_md: '# My Skill',
        version: 0,
        source_url: null,
        default_attached: false,
        created_at: new Date(),
        updated_at: new Date(),
      })
      .execute();

    const rows = await db
      .selectFrom('skills_v1_user_skills')
      .select(['owner_user_id', 'skill_id'])
      .execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({ owner_user_id: 'user-x', skill_id: 'my-skill' });
  });
});

describe('runSkillsMigration — skills_v1_user_attachments side-table', () => {
  it('creates skills_v1_user_attachments with the compound PK (user, agent, skill)', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);

    await db
      .insertInto('skills_v1_user_attachments')
      .values([
        { owner_user_id: 'u1', agent_id: 'a1', skill_id: 'github', credential_bindings: JSON.stringify({ GITHUB_TOKEN: 'ref1' }) as unknown },
        { owner_user_id: 'u1', agent_id: 'a1', skill_id: 'linear', credential_bindings: JSON.stringify({}) as unknown },
        { owner_user_id: 'u1', agent_id: 'a2', skill_id: 'github', credential_bindings: JSON.stringify({ GITHUB_TOKEN: 'ref2' }) as unknown },
      ])
      .execute();

    // Distinct (user, agent) pairs keep their own rows.
    const a1 = await db
      .selectFrom('skills_v1_user_attachments')
      .selectAll()
      .where('owner_user_id', '=', 'u1')
      .where('agent_id', '=', 'a1')
      .orderBy('skill_id')
      .execute();
    expect(a1.map((r) => r.skill_id)).toEqual(['github', 'linear']);

    // Same (user, agent, skill) again must violate the compound PK.
    await expect(
      db
        .insertInto('skills_v1_user_attachments')
        .values({ owner_user_id: 'u1', agent_id: 'a1', skill_id: 'github', credential_bindings: JSON.stringify({}) as unknown })
        .execute(),
    ).rejects.toThrow();
  });

  it('credential_bindings is JSONB defaulting to {}', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);

    const cols = await sql<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>`
      SELECT column_name, data_type, is_nullable, column_default
        FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'skills_v1_user_attachments'
         AND column_name = 'credential_bindings'
    `.execute(db);

    expect(cols.rows).toHaveLength(1);
    expect(cols.rows[0]?.data_type).toBe('jsonb');
    expect(cols.rows[0]?.is_nullable).toBe('NO');
  });

  it('is idempotent — running runSkillsMigration twice does not throw', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    await runSkillsMigration(db);

    await db
      .insertInto('skills_v1_user_attachments')
      .values({ owner_user_id: 'u1', agent_id: 'a1', skill_id: 'github', credential_bindings: JSON.stringify({}) as unknown })
      .execute();
    const rows = await db.selectFrom('skills_v1_user_attachments').select('skill_id').execute();
    expect(rows).toHaveLength(1);
  });
});

describe('runSkillsMigration — skills_v1_catalog_requests, the queue before share requests', () => {
  it('creates skills_v1_catalog_requests; one pending request per skill_id', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);

    await db
      .insertInto('skills_v1_catalog_requests')
      .values({
        request_id: 'req-1',
        kind: 'share',
        skill_id: 'linear',
        requested_by_user_id: 'alice',
        source_owner_user_id: 'alice',
        status: 'pending',
        description: 'share my linear skill',
        manifest_yaml: 'name: linear\ndescription: d\nversion: 1\n',
        body_md: '# linear\n',
        bundle_tree_sha: null,
      })
      .execute();

    const row = await db
      .selectFrom('skills_v1_catalog_requests')
      .selectAll()
      .where('request_id', '=', 'req-1')
      .executeTakeFirstOrThrow();
    expect(row.status).toBe('pending');
    expect(row.decided_at).toBeNull();

    // A SECOND pending request for the same skill_id is rejected by the partial
    // unique index (one pending per skill_id — the dedup guarantee).
    await expect(
      db
        .insertInto('skills_v1_catalog_requests')
        .values({
          request_id: 'req-2',
          kind: 'share',
          skill_id: 'linear',
          requested_by_user_id: 'bob',
          source_owner_user_id: 'bob',
          status: 'pending',
          description: 'dup',
          manifest_yaml: null,
          body_md: null,
          bundle_tree_sha: null,
        })
        .execute(),
    ).rejects.toThrow();

    // But once req-1 is decided, a fresh pending request for the same id is allowed.
    await db
      .updateTable('skills_v1_catalog_requests')
      .set({ status: 'admitted', decided_at: new Date(), decided_by_user_id: 'admin' })
      .where('request_id', '=', 'req-1')
      .execute();
    await db
      .insertInto('skills_v1_catalog_requests')
      .values({
        request_id: 'req-3',
        kind: 'share',
        skill_id: 'linear',
        requested_by_user_id: 'bob',
        source_owner_user_id: 'bob',
        status: 'pending',
        description: 're-submit after decision',
        manifest_yaml: null,
        body_md: null,
        bundle_tree_sha: null,
      })
      .execute();

    const pending = await db
      .selectFrom('skills_v1_catalog_requests')
      .select('request_id')
      .where('status', '=', 'pending')
      .execute();
    expect(pending.map((r) => r.request_id)).toEqual(['req-3']);
  });

  it('is idempotent — running runSkillsMigration twice does not throw', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    await runSkillsMigration(db);

    await db
      .insertInto('skills_v1_catalog_requests')
      .values({
        request_id: 'rerun-1',
        kind: 'cold-start',
        skill_id: 'jira',
        requested_by_user_id: 'alice',
        source_owner_user_id: null,
        status: 'pending',
        description: 'need jira',
        manifest_yaml: null,
        body_md: null,
        bundle_tree_sha: null,
      })
      .execute();
    const rows = await db.selectFrom('skills_v1_catalog_requests').select('request_id').execute();
    expect(rows).toHaveLength(1);
  });
});

describe('runSkillsMigration — sharing', () => {
  it('leaves the author’s copy unnamed on the company skills there are: it has the same id', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    await sql`ALTER TABLE skills_v1_skills DROP COLUMN author_skill_id`.execute(db);
    await sql`
      INSERT INTO skills_v1_skills (skill_id, description, manifest_yaml, body_md, author_user_id)
      VALUES ('notes', 'd', 'name: notes', '', 'noor')
    `.execute(db);
    await runSkillsMigration(db);
    await runSkillsMigration(db);
    expect(await db.selectFrom('skills_v1_skills').select(['skill_id', 'author_user_id', 'author_skill_id']).execute()).toEqual([
      { skill_id: 'notes', author_user_id: 'noor', author_skill_id: null },
    ]);
  });

  it('names whose request brought a company skill its text, from the old queue', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const skill = (id: string, added: string, author: string | null = null) => sql`
      INSERT INTO skills_v1_skills (skill_id, description, manifest_yaml, body_md, author_user_id, created_at)
      VALUES (${id}, 'd', ${`name: ${id}`}, '', ${author}, ${added})
    `.execute(db);
    const admitted = (id: string, who: string | null, decided: string, status = 'admitted', kind = 'share') => sql`
      INSERT INTO skills_v1_catalog_requests (request_id, kind, skill_id, requested_by_user_id, source_owner_user_id, status, decided_at)
      VALUES (${`${id}-${who}-${decided}`}, ${kind}, ${id}, 'x', ${who}, ${status}, ${decided})
    `.execute(db);
    await skill('last-one', '2026-01-01');
    await admitted('last-one', 'noor', '2026-01-02');
    await admitted('last-one', 'dana', '2026-02-02');
    await admitted('last-one', 'sam', '2026-03-03', 'rejected');
    // Added again by an admin after Noor's was deleted.
    await skill('added-again', '2026-05-05');
    await admitted('added-again', 'noor', '2026-01-02');
    await skill('has-one', '2026-01-01', 'sam');
    await admitted('has-one', 'noor', '2026-01-02');
    await skill('asked-for', '2026-01-01');
    await admitted('asked-for', null, '2026-01-02', 'admitted', 'cold-start');
    await skill('an-admins', '2026-01-01');
    for (let twice = 0; twice < 2; twice++) await runSkillsMigration(db);
    const rows = await db.selectFrom('skills_v1_skills').select(['skill_id', 'author_user_id']).orderBy('skill_id').execute();
    expect(rows.map((r) => [r.skill_id, r.author_user_id])).toEqual([
      ['added-again', null],
      ['an-admins', null],
      ['asked-for', null],
      ['has-one', 'sam'],
      ['last-one', 'dana'],
    ]);
  });

  it('names nobody for a request the new code answered, nor somebody whose skill is there already', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const skill = (id: string, author: string | null = null, theirs: string | null = null) => sql`
      INSERT INTO skills_v1_skills (skill_id, description, manifest_yaml, body_md, author_user_id, author_skill_id, created_at)
      VALUES (${id}, 'd', ${`name: ${id}`}, '', ${author}, ${theirs}, '2026-01-01')
    `.execute(db);
    const admitted = (request: string, id: string, who: string, decided: string) => sql`
      INSERT INTO skills_v1_catalog_requests (request_id, kind, skill_id, requested_by_user_id, source_owner_user_id, status, decided_at)
      VALUES (${request}, 'share', ${id}, ${who}, ${who}, 'admitted', ${decided})
    `.execute(db);
    /** What the new code leaves of an old request it has answered. */
    const answered = (request: string, id: string, who: string) => sql`
      INSERT INTO skills_v1_share_requests (request_id, author_user_id, skill_id, status, title, description, body_md, decided_at)
      VALUES (${request}, ${who}, ${id}, 'shared', '', '', '', now())
    `.execute(db);
    // An admin's. Noor's, with the same id and another name, went out as `triage-2`.
    await skill('triage');
    await admitted('r1', 'triage', 'noor', '2026-02-02');
    await answered('r1', 'triage', 'noor');
    await skill('triage-2', 'noor', 'triage');
    // Sam's request brought this one its text, long before the new code answered Noor's.
    await skill('notes');
    await admitted('r2', 'notes', 'sam', '2026-01-02');
    await admitted('r3', 'notes', 'noor', '2026-02-02');
    await answered('r3', 'notes', 'noor');
    // Dana shared hers again before anything named her as the author of the first one.
    await skill('plan');
    await admitted('r4', 'plan', 'dana', '2026-01-02');
    await skill('plan-2', 'dana', 'plan');
    // The same, where the later one has the id of its own.
    await skill('plan-3', 'dana');
    await skill('report');
    await admitted('r5', 'report', 'dana', '2026-01-02');
    for (let twice = 0; twice < 2; twice++) await runSkillsMigration(db);
    const rows = await db.selectFrom('skills_v1_skills').select(['skill_id', 'author_user_id']).orderBy('skill_id').execute();
    expect(rows.map((r) => [r.skill_id, r.author_user_id])).toEqual([
      ['notes', 'sam'],
      ['plan', null],
      ['plan-2', 'dana'],
      ['plan-3', 'dana'],
      ['report', 'dana'],
      ['triage', null],
      ['triage-2', 'noor'],
    ]);
  });

  // An answer from before the text went with it. Nobody reads it again, and its
  // author would go on paying for the files.
  it('forgets the text and files of old requests that were answered, and keeps those that wait', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    await sql`
      INSERT INTO skills_v1_skills (skill_id, description, manifest_yaml, body_md, created_at)
      VALUES ('yes', 'd', 'name: yes', '', '2026-01-01')
    `.execute(db);
    for (const [id, status] of [['yes', 'admitted'], ['no', 'rejected'], ['waits', 'pending']] as const) {
      await sql`
        INSERT INTO skills_v1_catalog_requests
          (request_id, kind, skill_id, requested_by_user_id, source_owner_user_id, status, description, manifest_yaml, body_md, bundle_tree_sha, decided_at)
        VALUES (${id}, 'share', ${id}, 'noor', 'noor', ${status}, 'about it', ${`name: ${id}`}, 'steps', ${`sha-${id}`}, '2026-02-02')
      `.execute(db);
    }
    for (let twice = 0; twice < 2; twice++) await runSkillsMigration(db);
    const rows = await db
      .selectFrom('skills_v1_catalog_requests')
      .select(['request_id', 'status', 'description', 'manifest_yaml', 'body_md', 'bundle_tree_sha', 'source_owner_user_id'])
      .orderBy('request_id')
      .execute();
    const forgotten = { description: '', manifest_yaml: null, body_md: null, bundle_tree_sha: null, source_owner_user_id: 'noor' };
    expect(rows).toEqual([
      { request_id: 'no', status: 'rejected', ...forgotten },
      {
        request_id: 'waits', status: 'pending', description: 'about it', manifest_yaml: 'name: waits', body_md: 'steps',
        bundle_tree_sha: 'sha-waits', source_owner_user_id: 'noor',
      },
      { request_id: 'yes', status: 'admitted', ...forgotten },
    ]);
    expect(await collectBundleRefs(db, ['sha-yes', 'sha-no', 'sha-waits'])).toEqual([{ sha256: 'sha-waits', userIds: ['noor'] }]);
    // Whose text the company's skill had is still known.
    expect(await db.selectFrom('skills_v1_skills').select('author_user_id').execute()).toEqual([{ author_user_id: 'noor' }]);
  });

  // Somebody once said what they needed and no skill did. No page shows those any more, so nobody can answer one.
  it('closes the old requests for a skill nobody had, and forgets what they said', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    for (const [id, status, decided] of [['waits', 'pending', null], ['no', 'rejected', '2026-02-02']] as const) {
      await sql`
        INSERT INTO skills_v1_catalog_requests (request_id, kind, skill_id, requested_by_user_id, status, description, decided_at)
        VALUES (${id}, 'cold-start', ${id}, 'noor', ${status}, 'Something that files my receipts', ${decided})
      `.execute(db);
    }
    const read = () =>
      db
        .selectFrom('skills_v1_catalog_requests')
        .select(['request_id', 'status', 'description', 'decided_at', 'decided_by_user_id'])
        .orderBy('request_id')
        .execute();
    await runSkillsMigration(db);
    const rows = await read();
    expect(rows).toEqual([
      { request_id: 'no', status: 'rejected', description: '', decided_at: new Date('2026-02-02'), decided_by_user_id: null },
      { request_id: 'waits', status: 'rejected', description: '', decided_at: expect.any(Date), decided_by_user_id: null },
    ]);
    // The next start leaves them as they are.
    await runSkillsMigration(db);
    expect(await read()).toEqual(rows);
  });

  it('lets one question wait for each skill of each person', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const ask = (request_id: string, author_user_id: string) =>
      db
        .insertInto('skills_v1_share_requests')
        .values({
          request_id, author_user_id, skill_id: 'notes', title: 't', description: 'd', connectors: '["a"]',
          body_md: 'b', bundle_tree_sha: null, decided_at: null, decided_by_user_id: null,
        })
        .execute();
    await ask('1', 'noor');
    await ask('2', 'dana');
    await expect(ask('3', 'noor')).rejects.toMatchObject({ code: '23505' });
    await db.updateTable('skills_v1_share_requests').set({ status: 'declined' }).where('request_id', '=', '1').execute();
    await ask('3', 'noor');
    const rows = await db.selectFrom('skills_v1_share_requests').selectAll().where('request_id', '=', '3').execute();
    expect(rows).toMatchObject([{ status: 'waiting', connectors: ['a'], was_change: false, decided_at: null }]);
  });
});

describe('runSkillsMigration — blob reference columns (TASK-776)', () => {
  // TASK-776 (blob-gc design D7): @ax/skills answers `blob:collect-refs` with
  // `WHERE bundle_tree_sha = ANY($1)` over six tables, once per sweep batch.
  it.each([
    'skills_v1_skills',
    'skills_v1_user_skills',
    'skills_v1_authored',
    'skills_v1_catalog_requests',
    'skills_v1_offers',
    'skills_v1_share_requests',
  ])('indexes %s.bundle_tree_sha for the blob:collect-refs holder lookup', async (table) => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const result = await sql<{ indexdef: string }>`
      SELECT indexdef FROM pg_indexes WHERE tablename = ${table}
    `.execute(db);
    expect(result.rows.some((r) => /\(bundle_tree_sha\)/.test(r.indexdef))).toBe(true);
  });

  // TASK-776 (design D7, "verify"): the one other table that once held bundle
  // content must hold NO blob sha, or it would have to be a holder too. Pinned
  // on a real Postgres so a future column named like a sha fails here, not as a
  // silently deleted bundle.
  it('skills_v1_skill_files holds no blob sha (so it is not a blob:collect-refs holder)', async () => {
    const db = makeKysely();
    await runSkillsMigration(db);
    const cols = await sql<{ column_name: string }>`
      SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'skills_v1_skill_files'
       ORDER BY column_name
    `.execute(db);
    expect(cols.rows.map((r) => r.column_name)).toEqual([
      'contents',
      'owner_user_id',
      'path',
      'scope',
      'skill_id',
    ]);
  });
});
