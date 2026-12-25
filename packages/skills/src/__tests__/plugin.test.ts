import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  createTestHarness,
  type TestHarness,
  stopPostgresContainer,
  startTestContainer,
} from '@ax/test-harness';
import { createDatabasePostgresPlugin } from '@ax/database-postgres';
import { PluginError, type ServiceHandler } from '@ax/core';
import { createSkillsPlugin, type SkillsPluginConfig } from '../plugin.js';
import { blobStoreFakeServices } from './_blob-fake.js';
import { givePersonSkill } from './_person-skills.js';
import type {
  SkillsDeleteInput,
  SkillsDeleteOutput,
  SkillsGetInput,
  SkillsGetOutput,
  SkillsListInput,
  SkillsListOutput,
  SkillsUpsertInput,
  SkillsUpsertOutput,
} from '../types.js';

let container: StartedPostgreSqlContainer;
let connectionString: string;
const harnesses: TestHarness[] = [];

// Sample manifest. TASK-100 — a skill carries no capability block; it references
// the connector(s) it uses.
const SAMPLE_MANIFEST = `name: github
description: Know-how for driving the GitHub connector.
version: 1
connectors:
  - github
`;

const SAMPLE_BODY = '# GitHub\n\nGitHub skill body.\n';

// Stub for http:register-route — @ax/skills now declares this as a `calls`
// dep (for the admin HTTP routes). In tests we don't boot http-server, so we
// provide a no-op that returns the unregister callback shape the plugin expects.
const httpRegisterRouteStub = async () => ({ unregister: () => {} });

// Stub for auth:require-user — similarly declared as a `calls` dep.
const authRequireUserStub = async () => ({ user: { id: 'admin', isAdmin: true } });

async function makeHarness(opts: {
  services?: Record<string, (ctx: unknown, input: unknown) => Promise<unknown>>;
  skillsConfig?: SkillsPluginConfig;
  /**
   * Optional SHARED blob backend (out-of-git Part D2). Pass the same map across
   * two harness instances to simulate a process restart against a durable blob
   * store — the role the old shared `bundleStore.repoRoot` played. Omitted → a
   * fresh per-harness in-memory blob fake.
   */
  blobServices?: Record<string, ServiceHandler>;
} = {}): Promise<TestHarness> {
  const h = await createTestHarness({
    services: {
      ...(opts.blobServices ?? blobStoreFakeServices()),
      'http:register-route': httpRegisterRouteStub,
      'auth:require-user': authRequireUserStub,
      ...opts.services,
    },
    plugins: [
      createDatabasePostgresPlugin({ connectionString }),
      createSkillsPlugin(opts.skillsConfig),
    ],
  });
  harnesses.push(h);
  return h;
}

/** What nothing writes any more, written by hand. */
async function query(text: string, values: unknown[] = []): Promise<void> {
  const c = new (await import('pg')).default.Client({ connectionString });
  await c.connect();
  try {
    await c.query(text, values);
  } finally {
    await c.end().catch(() => {});
  }
}

beforeAll(async () => {
  container = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine'));
  connectionString = container.getConnectionUri();
}, 120_000);

afterEach(async () => {
  while (harnesses.length > 0) {
    const h = harnesses.pop()!;
    await h.close({ onError: () => {} });
  }
  const cleanup = new (await import('pg')).default.Client({ connectionString });
  await cleanup.connect();
  try {
    // Truncate every table so rows don't bleed between tests.
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_catalog_requests');
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_share_requests');
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_user_attachments');
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_skill_files');
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_user_skills');
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_skills');
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_quarantine');
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_approved_caps');
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_authored');
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_offers');
  } finally {
    await cleanup.end().catch(() => {});
  }
});

afterAll(async () => {
  if (container) await stopPostgresContainer(container);
});

describe('@ax/skills plugin manifest + lifecycle', () => {
  it('manifest matches the documented surface', () => {
    const plugin = createSkillsPlugin();
    expect(plugin.manifest).toEqual({
      name: '@ax/skills',
      version: '0.0.0',
      registers: [
        'skills:list',
        'skills:get',
        'skills:upsert',
        'skills:delete',
        'skills:for-turn',
        'skills:open',
        'skills:approved-caps-list',
        'skills:approved-caps-revoke',
        'skills:propose',
        'skills:offers',
        'skills:answer-offer',
        'skills:share',
        'skills:stop-sharing',
        'skills:share-requests',
        'skills:answer-share',
        'skills:move-to-shared',
      ],
      calls: [
        'database:get-instance',
        'http:register-route',
        'auth:require-user',
        'blob:put',
        'blob:get',
      ],
      optionalCalls: [
        { hook: 'auth:get-user', degradation: expect.any(String) },
        { hook: 'connectors:list', degradation: expect.any(String) },
      ],
      // TASK-718 — a deleted agent's skills rows go with it. TASK-776 — six of
      // our tables store blob shas, so we answer blob:collect-refs.
      subscribes: ['agents:deleted', 'blob:collect-refs'],
    });
  });
});

describe('@ax/skills service hooks (round-trip)', () => {
  it('skills:upsert of well-formed manifest returns { skillId, created: true }', async () => {
    const h = await makeHarness();
    const result = await h.bus.call<SkillsUpsertInput, SkillsUpsertOutput>(
      'skills:upsert',
      h.ctx(),
      { manifestYaml: SAMPLE_MANIFEST, bodyMd: SAMPLE_BODY, asNew: true },
    );
    expect(result.skillId).toBe('github');
    expect(result.created).toBe(true);
  });

  it('skills:upsert of the version somebody saw changes it, and returns { created: false }', async () => {
    const h = await makeHarness();
    await h.bus.call('skills:upsert', h.ctx(), { asNew: true, manifestYaml: SAMPLE_MANIFEST, bodyMd: SAMPLE_BODY });
    const read = () => h.bus.call<SkillsGetInput, SkillsGetOutput>('skills:get', h.ctx(), { skillId: 'github' });

    const updated = { manifestYaml: SAMPLE_MANIFEST, bodyMd: '# Updated GitHub\n' };
    const { revision } = await read();
    expect(
      await h.bus.call<SkillsUpsertInput, SkillsUpsertOutput>('skills:upsert', h.ctx(), { ...updated, onlyIfRevision: revision! }),
    ).toEqual({ skillId: 'github', created: false });
    expect(await read()).toMatchObject(updated);
  });

  // Only their own yes, or their own edit, writes a person's skill. Whoever still
  // asks for one here is told so, and doesn't get a company skill instead.
  it.each([
    { scope: 'user', ownerUserId: 'alice' },
    { scope: 'user' },
    { ownerUserId: 'alice' },
  ])('skills:upsert writes only the company’s skills: %o is refused', async (whose) => {
    const h = await makeHarness();
    await expect(
      h.bus.call('skills:upsert', h.ctx(), { manifestYaml: SAMPLE_MANIFEST, bodyMd: 'mine', ...whose, asNew: true }),
    ).rejects.toMatchObject({ code: 'invalid-payload' });
    // Neither hers nor the company's.
    expect(await h.bus.call('skills:for-turn', h.ctx(), { userId: 'alice', outsider: false })).toEqual({ skills: [] });
  });

  // `onlyIfNew` is what "add it" was called before. A call that still says so means "never over what is there".
  it.each([
    { onlyIfNew: true },
    {},
    { asNew: undefined, onlyIfRevision: undefined },
    { asNew: false },
    { asNew: true, onlyIfRevision: 'the one there is' },
    { onlyIfNew: true, asNew: true },
    { onlyIfRevision: 7 },
  ])('skills:upsert writes nothing for who doesn’t say whether it is new or which version they saw: %o', async (how) => {
    const h = await makeHarness();
    await h.bus.call('skills:upsert', h.ctx(), { manifestYaml: SAMPLE_MANIFEST, bodyMd: SAMPLE_BODY, asNew: true });
    const before = await h.bus.call<SkillsGetInput, SkillsGetOutput>('skills:get', h.ctx(), { skillId: 'github' });
    const mine = { ...how, ...(how.onlyIfRevision === 'the one there is' ? { onlyIfRevision: before.revision } : {}) };
    for (const manifestYaml of [SAMPLE_MANIFEST, 'name: other\ndescription: Another.\n']) {
      await expect(
        h.bus.call('skills:upsert', h.ctx(), { manifestYaml, bodyMd: 'mine', ...mine }),
      ).rejects.toMatchObject({ code: 'invalid-payload' });
    }
    expect((await h.bus.call<SkillsListInput, SkillsListOutput>('skills:list', h.ctx(), {})).skills.map((s) => s.id)).toEqual(['github']);
    expect(await h.bus.call('skills:get', h.ctx(), { skillId: 'github' })).toEqual(before);
  });

  it('a fresh plugin against the SAME durable blob store reads a previously-written bundle', async () => {
    // out-of-git Part D2: the blob store (not a git repoRoot) is the durable
    // byte-store now. Share ONE blob fake across two harness instances to
    // simulate a process restart against a durable blob backend.
    const sharedBlob = blobStoreFakeServices();

    // First plugin instance writes the bundle.
    const h1 = await makeHarness({ blobServices: sharedBlob });
    await h1.bus.call<SkillsUpsertInput, SkillsUpsertOutput>('skills:upsert', h1.ctx(), {
      asNew: true,
      manifestYaml: SAMPLE_MANIFEST,
      bodyMd: SAMPLE_BODY,
      files: [{ path: 'data/x.json', contents: '{"k":1}' }],
    });
    await h1.close({ onError: () => {} });
    // Drop it from the cleanup stack so afterEach doesn't double-close.
    const idx = harnesses.indexOf(h1);
    if (idx >= 0) harnesses.splice(idx, 1);

    // A SECOND plugin instance against the SAME blob store (the row's
    // bundle_tree_sha survives in the shared DB; the bytes survive in the
    // shared blob store) reconstructs the bundle — proving the bytes aren't
    // held in process memory of the first instance.
    const h2 = await makeHarness({ blobServices: sharedBlob });
    const got = await h2.bus.call<SkillsGetInput, SkillsGetOutput>('skills:get', h2.ctx(), {
      skillId: 'github',
    });
    expect(got.files).toEqual([{ path: 'data/x.json', contents: '{"k":1}' }]);
  });

  it('skills:upsert of malformed manifest throws PluginError with manifest code', async () => {
    const h = await makeHarness();
    let caught: unknown;
    try {
      await h.bus.call<SkillsUpsertInput, SkillsUpsertOutput>(
        'skills:upsert',
        h.ctx(),
        // name starts with uppercase — invalid-name
        { manifestYaml: 'name: GitHub\ndescription: Bad name.\n', bodyMd: '', asNew: true },
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PluginError);
    expect((caught as PluginError).code).toBe('invalid-name');
  });

  it('skills:list returns the upserted skill with parsed connectors', async () => {
    const h = await makeHarness();
    await h.bus.call<SkillsUpsertInput, SkillsUpsertOutput>(
      'skills:upsert',
      h.ctx(),
      { manifestYaml: SAMPLE_MANIFEST, bodyMd: SAMPLE_BODY, asNew: true },
    );

    const { skills } = await h.bus.call<SkillsListInput, SkillsListOutput>(
      'skills:list',
      h.ctx(),
      {},
    );
    expect(skills).toHaveLength(1);
    const skill = skills[0]!;
    expect(skill.id).toBe('github');
    expect(skill.connectors).toEqual(['github']);
    expect('capabilities' in skill).toBe(false);
  });

  it('skills:get returns full detail (bodyMd + manifestYaml)', async () => {
    const h = await makeHarness();
    await h.bus.call<SkillsUpsertInput, SkillsUpsertOutput>(
      'skills:upsert',
      h.ctx(),
      { manifestYaml: SAMPLE_MANIFEST, bodyMd: SAMPLE_BODY, asNew: true },
    );

    const detail = await h.bus.call<SkillsGetInput, SkillsGetOutput>(
      'skills:get',
      h.ctx(),
      { skillId: 'github' },
    );
    expect(detail.id).toBe('github');
    expect(detail.bodyMd).toBe(SAMPLE_BODY);
    expect(detail.manifestYaml).toBe(SAMPLE_MANIFEST);
    expect(detail.connectors).toEqual(['github']);
  });

  it('skills:get of nonexistent id throws PluginError with code skill-not-found', async () => {
    const h = await makeHarness();
    let caught: unknown;
    try {
      await h.bus.call<SkillsGetInput, SkillsGetOutput>('skills:get', h.ctx(), {
        skillId: 'nonexistent',
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PluginError);
    expect((caught as PluginError).code).toBe('skill-not-found');
  });

  it("skills:delete never takes the company's when somebody means a person's", async () => {
    const h = await makeHarness();
    await h.bus.call('skills:upsert', h.ctx(), { manifestYaml: SAMPLE_MANIFEST, bodyMd: SAMPLE_BODY, asNew: true });
    for (const whose of [{ scope: 'user', ownerUserId: 'alice' }, { ownerUserId: 'alice' }, { scope: 'user' }]) {
      await expect(h.bus.call('skills:delete', h.ctx(), { skillId: 'github', ...whose })).rejects.toMatchObject({ code: 'invalid-payload' });
    }
    expect(await h.bus.call('skills:get', h.ctx(), { skillId: 'github' })).toMatchObject({ id: 'github' });
  });

  it('skills:delete removes the skill; subsequent :get throws skill-not-found', async () => {
    const h = await makeHarness();
    await h.bus.call<SkillsUpsertInput, SkillsUpsertOutput>(
      'skills:upsert',
      h.ctx(),
      { manifestYaml: SAMPLE_MANIFEST, bodyMd: SAMPLE_BODY, asNew: true },
    );

    await h.bus.call<SkillsDeleteInput, SkillsDeleteOutput>(
      'skills:delete',
      h.ctx(),
      { skillId: 'github' },
    );

    let caught: unknown;
    try {
      await h.bus.call<SkillsGetInput, SkillsGetOutput>('skills:get', h.ctx(), {
        skillId: 'github',
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PluginError);
    expect((caught as PluginError).code).toBe('skill-not-found');
  });

});


// TASK-100 — the @ax/skills credential-purge tests were removed: a skill
// manifest can no longer declare credential slots (its reach is the connectors
// it references), so skills:upsert/delete never owns skill:<id>:<slot> credential
// rows to purge. A connector credential lifecycle is owned by @ax/connectors.


describe('a person has a skill of their own', () => {
  it("skills:list and skills:get answer with the company's, never theirs", async () => {
    const h = await makeHarness();
    await h.bus.call('skills:upsert', h.ctx(), { asNew: true, manifestYaml: SAMPLE_MANIFEST, bodyMd: "the company's" });
    // One with the same id, and one that only she has.
    await givePersonSkill(h, { ownerUserId: 'alice', manifestYaml: SAMPLE_MANIFEST, bodyMd: "alice's" });
    await givePersonSkill(h, { ownerUserId: 'alice', manifestYaml: 'name: linear\ndescription: Linear.\n', bodyMd: "alice's" });

    const { skills } = await h.bus.call<SkillsListInput, SkillsListOutput>('skills:list', h.ctx({ userId: 'alice' }), {});
    expect(skills.map((s) => s.id)).toEqual(['github']);
    const get = (skillId: string) => h.bus.call<SkillsGetInput, SkillsGetOutput>('skills:get', h.ctx({ userId: 'alice' }), { skillId });
    expect(await get('github')).toMatchObject({ bodyMd: "the company's" });
    await expect(get('linear')).rejects.toMatchObject({ code: 'skill-not-found' });
  });
});

// From before every agent had them all, and no screen can take it off any more. If
// that held a skill in place, an admin could never remove it.
it("deletes a company's skill even when a person still has it on an agent", async () => {
  const h = await makeHarness();
  await h.bus.call('skills:upsert', h.ctx(), { asNew: true, manifestYaml: SAMPLE_MANIFEST, bodyMd: 'body' });
  await query(
    `INSERT INTO skills_v1_user_attachments (owner_user_id, agent_id, skill_id, credential_bindings, created_at, updated_at)
     VALUES ('alice', 'a1', 'github', '{}', NOW(), NOW())`,
  );
  expect(await h.bus.call<SkillsDeleteInput, SkillsDeleteOutput>('skills:delete', h.ctx(), { skillId: 'github' })).toEqual({});
  await expect(
    h.bus.call<SkillsGetInput, SkillsGetOutput>('skills:get', h.ctx(), { skillId: 'github' }),
  ).rejects.toMatchObject({ code: 'skill-not-found' });
});

describe('@ax/skills bundle extra files (JIT Phase 1a)', () => {
  it('skills:upsert rejects a bundle file that escapes the dir', async () => {
    const h = await makeHarness();
    await expect(
      h.bus.call<SkillsUpsertInput, SkillsUpsertOutput>('skills:upsert', h.ctx(), {
        asNew: true,
        manifestYaml: SAMPLE_MANIFEST,
        bodyMd: SAMPLE_BODY,
        files: [{ path: '../evil.txt', contents: 'x' }],
      }),
    ).rejects.toThrow(/invalid path/i);
  });

  it('skills:upsert rejects a reserved bundle path (.mcp.json)', async () => {
    const h = await makeHarness();
    await expect(
      h.bus.call<SkillsUpsertInput, SkillsUpsertOutput>('skills:upsert', h.ctx(), {
        asNew: true,
        manifestYaml: SAMPLE_MANIFEST,
        bodyMd: SAMPLE_BODY,
        files: [{ path: '.mcp.json', contents: '{}' }],
      }),
    ).rejects.toThrow(/reserved/i);
  });

  it('skills:get returns bundle files; a single-file skill reports files: []', async () => {
    const h = await makeHarness();
    const files = [{ path: 'scripts/run.py', contents: 'print(1)' }];
    await h.bus.call('skills:upsert', h.ctx(), { asNew: true, manifestYaml: SAMPLE_MANIFEST, bodyMd: SAMPLE_BODY, files });
    await h.bus.call('skills:upsert', h.ctx(), { asNew: true, manifestYaml: 'name: linear\ndescription: Linear.\n', bodyMd: 'b' });
    const get = (skillId: string) => h.bus.call<SkillsGetInput, SkillsGetOutput>('skills:get', h.ctx(), { skillId });
    expect((await get('github')).files).toEqual(files);
    expect((await get('linear')).files).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// TASK-93 — approved-caps hooks accept a connector subject; exactly-one is
// enforced; the skill-scoped path is unchanged (additive).
// ---------------------------------------------------------------------------
// Rows are legacy data now (nothing writes them); seed directly.
const seedApprovedCap = (row: {
  ownerUserId: string;
  agentId: string;
  skillId?: string;
  connectorId?: string;
  kind: string;
  value: string;
}): Promise<void> =>
  query(
    `INSERT INTO skills_v1_approved_caps
       (owner_user_id, agent_id, skill_id, connector_id, cap_kind, cap_value, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
    [row.ownerUserId, row.agentId, row.skillId ?? '', row.connectorId ?? '', row.kind, row.value],
  );

describe('@ax/skills approved-caps connector subject (TASK-93)', () => {
  const owner = { ownerUserId: 'u1', agentId: 'a1' };

  it('connector-scoped list → revoke round-trips through the bus', async () => {
    const h = await makeHarness();
    const subj = { ...owner, connectorId: 'salesforce' };
    await seedApprovedCap({ ...subj, kind: 'host', value: 'api.salesforce.com' });
    expect(await h.bus.call('skills:approved-caps-list', h.ctx(), subj)).toEqual({
      capabilities: [{ kind: 'host', value: 'api.salesforce.com' }],
    });
    expect(await h.bus.call('skills:approved-caps-revoke', h.ctx(), { ...subj, kind: 'host', value: 'api.salesforce.com' })).toEqual({ cleared: true });
    expect(await h.bus.call('skills:approved-caps-list', h.ctx(), subj)).toEqual({ capabilities: [] });
  });

  it('a skill grant and a connector grant with the same id stay disjoint', async () => {
    const h = await makeHarness();
    await seedApprovedCap({ ...owner, skillId: 'linear', kind: 'host', value: 'skill-host' });
    await seedApprovedCap({ ...owner, connectorId: 'linear', kind: 'host', value: 'connector-host' });
    expect(await h.bus.call('skills:approved-caps-list', h.ctx(), { ...owner, skillId: 'linear' })).toEqual({
      capabilities: [{ kind: 'host', value: 'skill-host' }],
    });
    expect(await h.bus.call('skills:approved-caps-list', h.ctx(), { ...owner, connectorId: 'linear' })).toEqual({
      capabilities: [{ kind: 'host', value: 'connector-host' }],
    });
  });

  it('revoke rejects a request with BOTH skillId and connectorId', async () => {
    const h = await makeHarness();
    await expect(
      h.bus.call('skills:approved-caps-revoke', h.ctx(), { ...owner, skillId: 's', connectorId: 'c', kind: 'host', value: 'h' }),
    ).rejects.toMatchObject({ code: 'invalid-payload' });
  });

  it('revoke rejects a request with NEITHER skillId nor connectorId', async () => {
    const h = await makeHarness();
    await expect(
      h.bus.call('skills:approved-caps-revoke', h.ctx(), { ...owner, kind: 'host', value: 'h' }),
    ).rejects.toMatchObject({ code: 'invalid-payload' });
  });

  it('list rejects when no subject is supplied', async () => {
    const h = await makeHarness();
    await expect(h.bus.call('skills:approved-caps-list', h.ctx(), owner)).rejects.toMatchObject({
      code: 'invalid-payload',
    });
  });

  it('skill-scoped path still works', async () => {
    const h = await makeHarness();
    await seedApprovedCap({ ...owner, skillId: 'github', kind: 'npm', value: 'left-pad' });
    expect(await h.bus.call('skills:approved-caps-list', h.ctx(), { ...owner, skillId: 'github' })).toEqual({
      capabilities: [{ kind: 'npm', value: 'left-pad' }],
    });
  });
});
