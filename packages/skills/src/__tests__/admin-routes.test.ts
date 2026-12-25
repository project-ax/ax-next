import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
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
import type { Kysely } from 'kysely';
import { createDatabasePostgresPlugin } from '@ax/database-postgres';
import { PluginError } from '@ax/core';
import { createSkillsPlugin } from '../plugin.js';
import { blobStoreFakeServices } from './_blob-fake.js';
import { createAdminSkillsHandlers, writeServiceError } from '../admin-routes.js';
import type { RouteRequest, RouteResponse } from '../admin-routes.js';
import type { SkillsDatabase } from '../migrations.js';

// ---------------------------------------------------------------------------
// /admin/skills* CRUD handler tests.
//
// We boot the skills plugin against a real postgres testcontainer (same
// pattern as plugin.test.ts — @ax/skills uses postgres-style DDL) and stub
// `auth:require-user` so we can drive the actor identity per case.
// ---------------------------------------------------------------------------

let container: StartedPostgreSqlContainer;
let connectionString: string;
const harnesses: TestHarness[] = [];

// A well-formed SKILL.md (frontmatter fence + body). TASK-100 — a skill carries
// no capability block; it references the connector(s) it uses instead.
const SAMPLE_SKILL_MD = `---
name: github
description: Know-how for driving the GitHub connector.
version: 1
connectors:
  - github
---
# GitHub

GitHub skill body.
`;

// Same manifest but with an inline secret — should trigger inline-secret-forbidden.
const SECRET_SKILL_MD = `---
name: github
description: Access the GitHub REST API.
version: 1
apiKey: should-not-be-here
---
# GitHub
`;

// Malformed YAML — keys with duplicate colon.
const BAD_YAML_SKILL_MD = `---
name: github
description: : bad colon
---
# GitHub
`;

function mkRes(): {
  res: RouteResponse;
  statusOf: () => number;
  bodyOf: () => unknown;
} {
  let _status = 200;
  let _body: unknown = undefined;
  const res: RouteResponse = {
    status(n: number) {
      _status = n;
      return res;
    },
    json(v: unknown) {
      _body = v;
    },
    text(s: string) {
      _body = s;
    },
    end() {},
  };
  return { res, statusOf: () => _status, bodyOf: () => _body };
}

function mkReq(opts: {
  body?: unknown;
  params?: Record<string, string>;
}): RouteRequest {
  return {
    headers: {},
    body:
      opts.body === undefined
        ? Buffer.alloc(0)
        : Buffer.from(JSON.stringify(opts.body)),
    cookies: {},
    query: {},
    params: opts.params ?? {},
    signedCookie: () => null,
  };
}

// Stub http:register-route — @ax/skills now declares this as a `calls` dep.
// In tests we don't boot http-server, so we provide a no-op that returns the
// unregister callback shape the plugin expects.
const httpRegisterRouteStub = async () => ({ unregister: () => {} });

async function makeHarness(opts: {
  authedUser?: { id: string; isAdmin: boolean };
  services?: Record<string, (ctx: unknown, input: unknown) => Promise<unknown>>;
} = {}): Promise<TestHarness> {
  const authedUser = opts.authedUser ?? { id: 'admin', isAdmin: true };
  const h = await createTestHarness({
    services: {
      ...blobStoreFakeServices(),
      'http:register-route': httpRegisterRouteStub,
      'auth:require-user': async () => ({ user: authedUser }),
      ...opts.services,
    },
    plugins: [
      createDatabasePostgresPlugin({ connectionString }),
      createSkillsPlugin(),
    ],
  });
  harnesses.push(h);
  return h;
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
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_skills');
  } finally {
    await cleanup.end().catch(() => {});
  }
});

afterAll(async () => {
  if (container) await stopPostgresContainer(container);
});

/** The version the editor would be opened with. */
async function revisionOf(handlers: ReturnType<typeof createAdminSkillsHandlers>, id: string): Promise<string> {
  const { res, bodyOf } = mkRes();
  await handlers.get(mkReq({ params: { id } }), res);
  return (bodyOf() as { revision: string }).revision;
}

describe('/admin/skills handlers', () => {
  // 1. POST with valid manifest → 201
  it('POST /admin/skills with valid manifest returns 201 + skillId', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    const { res, statusOf, bodyOf } = mkRes();
    await handlers.create(mkReq({ body: { skillMd: SAMPLE_SKILL_MD } }), res);
    expect(statusOf()).toBe(201);
    expect(bodyOf()).toMatchObject({ skillId: 'github', created: true });
  });

  // 2. POST with malformed YAML body → 400
  it('POST /admin/skills with malformed YAML returns 400', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    const { res, statusOf, bodyOf } = mkRes();
    await handlers.create(mkReq({ body: { skillMd: BAD_YAML_SKILL_MD } }), res);
    expect(statusOf()).toBe(400);
    expect((bodyOf() as { error: string }).error).toBeTruthy();
  });

  // 3. POST with inline secret → 400 inline-secret-forbidden
  it('POST /admin/skills with inline apiKey returns 400 inline-secret-forbidden', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    const { res, statusOf, bodyOf } = mkRes();
    await handlers.create(mkReq({ body: { skillMd: SECRET_SKILL_MD } }), res);
    expect(statusOf()).toBe(400);
    const body = bodyOf() as { code: string };
    expect(body.code).toBe('inline-secret-forbidden');
  });

  // 4. POST with a connectors[] reference → persists and round-trips through GET.
  // TASK-100 — a skill names connectors (mechanism lives on the connector now).
  it('POST /admin/skills with a connectors[] list persists and returns it on GET', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });

    // Create
    const skillMd = `---\nname: ghub\ndescription: GitHub know-how\nconnectors:\n  - github\n---\nbody`;
    const { res: r1, statusOf: s1 } = mkRes();
    await handlers.create(mkReq({ body: { skillMd } }), r1);
    expect(s1()).toBe(201);

    // GET
    const { res: r2, statusOf: s2, bodyOf: b2 } = mkRes();
    await handlers.get(mkReq({ params: { id: 'ghub' } }), r2);
    expect(s2()).toBe(200);
    const detail = b2() as { connectors: string[] };
    expect(detail.connectors).toEqual(['github']);
  });

  // 5. PUT with new body → 200, created: false, GET returns new body
  it('PUT /admin/skills/:id updates and returns 200 + created: false', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });

    // Create first
    const { res: r1, statusOf: s1 } = mkRes();
    await handlers.create(mkReq({ body: { skillMd: SAMPLE_SKILL_MD } }), r1);
    expect(s1()).toBe(201);

    // Update
    const updatedSkillMd = SAMPLE_SKILL_MD.replace(
      '# GitHub\n\nGitHub skill body.\n',
      '# GitHub\n\nUpdated body.\n',
    );
    const { res: r2, statusOf: s2, bodyOf: b2 } = mkRes();
    await handlers.update(
      mkReq({ body: { skillMd: updatedSkillMd, revision: await revisionOf(handlers, 'github') }, params: { id: 'github' } }),
      r2,
    );
    expect(s2()).toBe(200);
    expect((b2() as { created: boolean }).created).toBe(false);

    // Verify GET shows new body
    const { res: r3, statusOf: s3, bodyOf: b3 } = mkRes();
    await handlers.get(mkReq({ params: { id: 'github' } }), r3);
    expect(s3()).toBe(200);
    expect((b3() as { bodyMd: string }).bodyMd).toContain('Updated body.');
  });

  // 5b. POST with `files` persists the bundle; GET returns the extra files.
  it('POST /admin/skills with files persists the bundle and GET returns them', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });

    const { res: r1, statusOf: s1 } = mkRes();
    await handlers.create(
      mkReq({
        body: {
          skillMd: SAMPLE_SKILL_MD,
          files: [
            { path: 'scripts/run.py', contents: 'print("hi")\n' },
            { path: 'reference.md', contents: '# Reference\n' },
          ],
        },
      }),
      r1,
    );
    expect(s1()).toBe(201);

    const { res: r2, statusOf: s2, bodyOf: b2 } = mkRes();
    await handlers.get(mkReq({ params: { id: 'github' } }), r2);
    expect(s2()).toBe(200);
    const detail = b2() as { files: { path: string; contents: string }[] };
    expect(detail.files).toHaveLength(2);
    expect(detail.files.map((f) => f.path).sort()).toEqual([
      'reference.md',
      'scripts/run.py',
    ]);
    expect(
      detail.files.find((f) => f.path === 'scripts/run.py')?.contents,
    ).toBe('print("hi")\n');
  });

  // 5c. PUT WITHOUT `files` leaves an existing bundle's extra files unchanged.
  it('PUT /admin/skills/:id without files preserves the existing bundle', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });

    // Create with files.
    const { res: r1 } = mkRes();
    await handlers.create(
      mkReq({
        body: {
          skillMd: SAMPLE_SKILL_MD,
          files: [{ path: 'helper.md', contents: 'help\n' }],
        },
      }),
      r1,
    );

    // SKILL.md-only update (no `files` key) — bundle must survive.
    const updatedSkillMd = SAMPLE_SKILL_MD.replace(
      'GitHub skill body.',
      'Edited body only.',
    );
    const { res: r2, statusOf: s2 } = mkRes();
    await handlers.update(
      mkReq({ body: { skillMd: updatedSkillMd, revision: await revisionOf(handlers, 'github') }, params: { id: 'github' } }),
      r2,
    );
    expect(s2()).toBe(200);

    const { res: r3, bodyOf: b3 } = mkRes();
    await handlers.get(mkReq({ params: { id: 'github' } }), r3);
    const detail = b3() as {
      bodyMd: string;
      files: { path: string }[];
    };
    expect(detail.bodyMd).toContain('Edited body only.');
    expect(detail.files.map((f) => f.path)).toEqual(['helper.md']);
  });

  // 5d. PUT WITH `files: []` clears an existing bundle's extra files.
  it('PUT /admin/skills/:id with files:[] clears the existing bundle', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });

    const { res: r1 } = mkRes();
    await handlers.create(
      mkReq({
        body: {
          skillMd: SAMPLE_SKILL_MD,
          files: [{ path: 'helper.md', contents: 'help\n' }],
        },
      }),
      r1,
    );

    const { res: r2, statusOf: s2 } = mkRes();
    await handlers.update(
      mkReq({ body: { skillMd: SAMPLE_SKILL_MD, files: [], revision: await revisionOf(handlers, 'github') }, params: { id: 'github' } }),
      r2,
    );
    expect(s2()).toBe(200);

    const { res: r3, bodyOf: b3 } = mkRes();
    await handlers.get(mkReq({ params: { id: 'github' } }), r3);
    expect((b3() as { files: unknown[] }).files).toEqual([]);
  });

  const skillsDb = async (h: TestHarness) =>
    (await h.bus.call<unknown, { db: Kysely<SkillsDatabase> }>('database:get-instance', h.ctx(), {})).db;
  /** The stored `github`, every column of it. */
  const storedRow = async (h: TestHarness) =>
    (await skillsDb(h)).selectFrom('skills_v1_skills').selectAll().where('skill_id', '=', 'github').executeTakeFirst();

  it('POST /admin/skills refuses a name that is taken, and the skill that has it keeps every column', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    await handlers.create(
      mkReq({ body: { skillMd: SAMPLE_SKILL_MD, files: [{ path: 'helper.md', contents: 'help\n' }] } }),
      mkRes().res,
    );
    await (await skillsDb(h)).updateTable('skills_v1_skills').set({ author_user_id: 'ada', default_attached: true }).execute();
    const before = await storedRow(h);
    expect(before).toMatchObject({ skill_id: 'github', author_user_id: 'ada', bundle_tree_sha: expect.any(String) });

    const { res, statusOf, bodyOf } = mkRes();
    const mine = '---\nname: github\ndescription: Mine.\n---\nMy steps.';
    await handlers.create(mkReq({ body: { skillMd: mine, files: [{ path: 'mine.md', contents: 'mine\n' }] } }), res);
    expect({ status: statusOf(), body: bodyOf() }).toMatchObject({ status: 409, body: { code: 'skill-exists' } });
    expect(await storedRow(h)).toEqual(before);
  });

  it('of two adds of one name at the same moment, one lands and the other is refused', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    const add = async (steps: string) => {
      const { res, statusOf } = mkRes();
      await handlers.create(mkReq({ body: { skillMd: SAMPLE_SKILL_MD.replace('GitHub skill body.', steps) } }), res);
      return { steps, status: statusOf() };
    };
    // Reads go through and writes wait, so both adds have found out all they can before either writes.
    const gate = new (await import('pg')).default.Client({ connectionString });
    await gate.connect();
    try {
      await gate.query('BEGIN');
      await gate.query('LOCK TABLE skills_v1_skills IN SHARE MODE');
      const adds = Promise.all([add('First.'), add('Second.')]);
      await vi.waitFor(async () => {
        const waiting = await gate.query(
          // The first waits for the table, and the second for the first.
          "SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND (relation = 'skills_v1_skills'::regclass OR locktype = 'advisory')",
        );
        expect(waiting.rows[0].n).toBe(2);
      }, 10_000);
      await gate.query('COMMIT');
      const [landed, refused] = (await adds).sort((a, b) => a.status - b.status);
      expect([landed!.status, refused!.status]).toEqual([201, 409]);
      expect(await storedRow(h)).toMatchObject({ body_md: expect.stringContaining(landed!.steps) });
    } finally {
      await gate.end().catch(() => {});
    }
  });

  // 5e. A malformed `files` shape 400s at the body schema (before the hook).
  it('POST /admin/skills with malformed files shape returns 400', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    const { res, statusOf } = mkRes();
    await handlers.create(
      mkReq({
        body: { skillMd: SAMPLE_SKILL_MD, files: [{ path: 'ok.md' }] }, // missing contents
      }),
      res,
    );
    expect(statusOf()).toBe(400);
  });

  // 5f. A path that passes the schema but violates validateBundleFiles
  // (e.g. a `..` traversal) surfaces the host gate's invalid-bundle-file 400.
  it('POST /admin/skills with a path-traversal file returns 400 invalid-bundle-file', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    const { res, statusOf, bodyOf } = mkRes();
    await handlers.create(
      mkReq({
        body: {
          skillMd: SAMPLE_SKILL_MD,
          files: [{ path: '../escape.md', contents: 'nope\n' }],
        },
      }),
      res,
    );
    expect(statusOf()).toBe(400);
    expect((bodyOf() as { code?: string }).code).toBe('invalid-bundle-file');
  });

  it('a skill with too much text is refused with a reason an admin can act on, added or edited', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    const body = { skillMd: `${SAMPLE_SKILL_MD}${'x'.repeat(33_000)}` };
    for (const write of [handlers.create, handlers.update]) {
      const { res, statusOf, bodyOf } = mkRes();
      await write(mkReq({ body, params: { id: 'github' } }), res);
      expect(statusOf()).toBe(400);
      expect(bodyOf()).toEqual({
        error: 'This skill has too much text. Keep it under 32,000 characters, or move some of it to an extra file.',
        code: 'invalid-payload',
      });
    }
  });

  // 6. PUT where path id != manifest name → 400
  it('PUT /admin/skills/:id where path id != manifest name returns 400', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    const { res, statusOf, bodyOf } = mkRes();
    await handlers.update(
      mkReq({ body: { skillMd: SAMPLE_SKILL_MD, revision: 'any' }, params: { id: 'wrong-id' } }),
      res,
    );
    expect(statusOf()).toBe(400);
    expect((bodyOf() as { error: string }).error).toMatch(/does not match manifest name/);
  });

  // 7. GET /admin/skills → returns { skills: [...] }
  it('GET /admin/skills returns skills array', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });

    // Seed one skill
    const { res: r1 } = mkRes();
    await handlers.create(mkReq({ body: { skillMd: SAMPLE_SKILL_MD } }), r1);

    const { res, statusOf, bodyOf } = mkRes();
    await handlers.list(mkReq({}), res);
    expect(statusOf()).toBe(200);
    const body = bodyOf() as { skills: unknown[] };
    expect(Array.isArray(body.skills)).toBe(true);
    expect(body.skills).toHaveLength(1);
  });

  // 8. GET /admin/skills/:id → returns full detail
  it('GET /admin/skills/:id returns full detail with bodyMd and manifestYaml', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });

    const { res: r1 } = mkRes();
    await handlers.create(mkReq({ body: { skillMd: SAMPLE_SKILL_MD } }), r1);

    const { res, statusOf, bodyOf } = mkRes();
    await handlers.get(mkReq({ params: { id: 'github' } }), res);
    expect(statusOf()).toBe(200);
    const body = bodyOf() as { id: string; bodyMd: string; manifestYaml: string };
    expect(body.id).toBe('github');
    expect(body.bodyMd).toContain('GitHub skill body');
    expect(body.manifestYaml).toContain('github'); // the connector reference
  });

  // 9. GET /admin/skills/nonexistent → 404
  it('GET /admin/skills/nonexistent returns 404', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    const { res, statusOf } = mkRes();
    await handlers.get(mkReq({ params: { id: 'nonexistent' } }), res);
    expect(statusOf()).toBe(404);
  });

  // 10. DELETE /admin/skills/:id → 204, whatever is still attached (plugin.test.ts)
  it('DELETE /admin/skills/:id returns 204', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });

    const { res: r1 } = mkRes();
    await handlers.create(mkReq({ body: { skillMd: SAMPLE_SKILL_MD } }), r1);

    const { res, statusOf } = mkRes();
    await handlers.destroy(mkReq({ params: { id: 'github' } }), res);
    expect(statusOf()).toBe(204);
  });

  // 12. Body over 64 KiB → 413
  it('POST /admin/skills with body > 64 KiB returns 413', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    const { res, statusOf } = mkRes();
    const req = mkReq({});
    (req as { body: Buffer }).body = Buffer.alloc(65 * 1024);
    await handlers.create(req, res);
    expect(statusOf()).toBe(413);
  });

  // 13. Non-admin session → 403
  it('POST /admin/skills with non-admin user returns 403', async () => {
    const h = await makeHarness({ authedUser: { id: 'alice', isAdmin: false } });
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    const { res, statusOf } = mkRes();
    await handlers.create(mkReq({ body: { skillMd: SAMPLE_SKILL_MD } }), res);
    expect(statusOf()).toBe(403);
  });

  it('GET /admin/skills with non-admin user returns 403', async () => {
    const h = await makeHarness({ authedUser: { id: 'alice', isAdmin: false } });
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    const { res, statusOf } = mkRes();
    await handlers.list(mkReq({}), res);
    expect(statusOf()).toBe(403);
  });

  it('DELETE /admin/skills/:id with non-admin user returns 403', async () => {
    const h = await makeHarness({ authedUser: { id: 'alice', isAdmin: false } });
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    const { res, statusOf } = mkRes();
    await handlers.destroy(mkReq({ params: { id: 'github' } }), res);
    expect(statusOf()).toBe(403);
  });

  // 14. Missing auth → 401
  it('GET /admin/skills returns 401 when auth:require-user throws unauthenticated', async () => {
    const h = await createTestHarness({
      services: {
        ...blobStoreFakeServices(),
        'http:register-route': httpRegisterRouteStub,
        'auth:require-user': async () => {
          throw new PluginError({
            code: 'unauthenticated',
            plugin: 'test',
            message: 'no cookie',
          });
        },
      },
      plugins: [
        createDatabasePostgresPlugin({ connectionString }),
        createSkillsPlugin(),
      ],
    });
    harnesses.push(h);
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    const { res, statusOf } = mkRes();
    await handlers.list(mkReq({}), res);
    expect(statusOf()).toBe(401);
  });

  // 15. POST body missing skillMd → 400
  it('POST /admin/skills with body missing skillMd returns 400', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    const { res, statusOf } = mkRes();
    await handlers.create(mkReq({ body: {} }), res);
    expect(statusOf()).toBe(400);
  });

  // 16. POST body with extra fields → 400 (zod .strict())
  it('POST /admin/skills with extra unknown fields returns 400', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    const { res, statusOf } = mkRes();
    await handlers.create(
      mkReq({ body: { skillMd: SAMPLE_SKILL_MD, extraField: 'oops' } }),
      res,
    );
    expect(statusOf()).toBe(400);
  });

  // 17. POST body where skillMd lacks frontmatter fence → 400 missing frontmatter fence
  it('POST /admin/skills with skillMd lacking frontmatter fence returns 400', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    const { res, statusOf, bodyOf } = mkRes();
    await handlers.create(
      mkReq({ body: { skillMd: '# No frontmatter here\n\nJust a body.\n' } }),
      res,
    );
    expect(statusOf()).toBe(400);
    expect((bodyOf() as { error: string }).error).toBe('missing frontmatter fence');
  });

  // 18. Every agent has every company skill, so there is no "on by default" to set.
  it('refuses defaultAttached, on a new skill and on an edit', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    const body = { skillMd: SAMPLE_SKILL_MD, defaultAttached: true };
    const created = mkRes();
    await handlers.create(mkReq({ body }), created.res);
    expect(created.statusOf()).toBe(400);
    const updated = mkRes();
    await handlers.update(mkReq({ params: { id: 'github' }, body }), updated.res);
    expect(updated.statusOf()).toBe(400);
  });

  it('POST /admin/skills with sourceUrl persists it and reflects it on GET', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });

    const skillMd = `---\nname: src\ndescription: src\nsourceUrl: https://example.com/src.md\n---\nbody`;
    const { res: r1, statusOf: s1 } = mkRes();
    await handlers.create(mkReq({ body: { skillMd } }), r1);
    expect(s1()).toBe(201);

    const { res: r2, statusOf: s2, bodyOf: b2 } = mkRes();
    await handlers.get(mkReq({ params: { id: 'src' } }), r2);
    expect(s2()).toBe(200);
    const detail = b2() as { sourceUrl?: string };
    expect(detail.sourceUrl).toBe('https://example.com/src.md');
  });

  it('PUT /admin/skills/:id clears sourceUrl when re-upserted without one', async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });

    // Create with sourceUrl
    await handlers.create(mkReq({ body: { skillMd: `---\nname: src2\ndescription: d\nsourceUrl: https://example.com/x.md\n---\nbody` } }), mkRes().res);

    // PUT without sourceUrl
    const { res: r2, statusOf: s2 } = mkRes();
    await handlers.update(mkReq({ body: { skillMd: `---\nname: src2\ndescription: d\n---\nupdated body`, revision: await revisionOf(handlers, 'src2') }, params: { id: 'src2' } }), r2);
    expect(s2()).toBe(200);

    const { res: r3, bodyOf: b3 } = mkRes();
    await handlers.get(mkReq({ params: { id: 'src2' } }), r3);
    const detail = b3() as { sourceUrl?: string };
    expect(detail.sourceUrl).toBeUndefined();
  });

  it("PUT preserves a bundle's extra files when only SKILL.md is edited", async () => {
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });

    await h.bus.call('skills:upsert', h.ctx(), {
      manifestYaml: 'name: helper\ndescription: A helper.\nversion: 1\n',
      bodyMd: '# helper\n',
      files: [{ path: 'scripts/run.py', contents: 'print(1)' }],
    });

    const editedSkillMd =
      '---\nname: helper\ndescription: A helper (edited).\nversion: 2\n---\n# helper edited\n';
    const { res, statusOf } = mkRes();
    await handlers.update(mkReq({ params: { id: 'helper' }, body: { skillMd: editedSkillMd, revision: await revisionOf(handlers, 'helper') } }), res);
    expect(statusOf()).toBe(200);

    const detail = await h.bus.call<
      { skillId: string; scope: 'global' },
      { description: string; files: Array<{ path: string; contents: string }> }
    >('skills:get', h.ctx(), { skillId: 'helper', scope: 'global' });
    expect(detail.description).toBe('A helper (edited).');
    expect(detail.files).toEqual([{ path: 'scripts/run.py', contents: 'print(1)' }]); // NOT wiped
  });

  it('PUT with a name not matching the path id is 400 and copies no files', async () => {
    // A manifest whose `name` differs from the path id must be rejected and
    // must NOT promote/copy the path id's bundle onto the parsed id. (Regression
    // for the metadata-only-save / name-mismatch file-copy edge.)
    const h = await makeHarness();
    const handlers = createAdminSkillsHandlers({ bus: h.bus });
    await h.bus.call('skills:upsert', h.ctx(), {
      manifestYaml: 'name: helper\ndescription: A helper.\nversion: 1\n',
      bodyMd: '# helper\n',
      files: [{ path: 'scripts/run.py', contents: 'print(1)' }],
    });

    const { res, statusOf, bodyOf } = mkRes();
    const mismatched = '---\nname: somethingelse\ndescription: x\nversion: 2\n---\n# x\n';
    await handlers.update(mkReq({ params: { id: 'helper' }, body: { skillMd: mismatched, revision: await revisionOf(handlers, 'helper') } }), res);
    expect(statusOf()).toBe(400);
    expect((bodyOf() as { error?: string }).error).toMatch(/does not match/i);
    // The would-be target id must not have been created (no file copy).
    await expect(
      h.bus.call('skills:get', h.ctx(), { skillId: 'somethingelse', scope: 'global' }),
    ).rejects.toThrow();
  });

  describe('PUT names the version the editor was opened with', () => {
    const md = (body: string) => SAMPLE_SKILL_MD.replace('GitHub skill body.', body);
    async function opened() {
      const h = await makeHarness();
      const handlers = createAdminSkillsHandlers({ bus: h.bus });
      const put = async (body: unknown): Promise<[number, unknown]> => {
        const { res, statusOf, bodyOf } = mkRes();
        await handlers.update(mkReq({ body, params: { id: 'github' } }), res);
        return [statusOf(), bodyOf()];
      };
      await handlers.create(mkReq({ body: { skillMd: SAMPLE_SKILL_MD, files: [{ path: 'a.md', contents: 'a' }] } }), mkRes().res);
      return { h, put, revision: () => revisionOf(handlers, 'github') };
    }
    const CHANGED = [409, { error: expect.any(String), code: 'changed' }];

    it('and is refused once there is another, whether its text changed or its files', async () => {
      const { h, put, revision } = await opened();
      const first = await revision();
      expect(await put({ skillMd: md('Second.'), revision: first })).toEqual([200, { skillId: 'github', created: false }]);
      expect(await put({ skillMd: md('Late.'), revision: first })).toEqual(CHANGED);
      const second = await revision();
      expect(await put({ skillMd: md('Second.'), files: [{ path: 'a.md', contents: 'b' }], revision: second })).toMatchObject([200, {}]);
      expect(await put({ skillMd: md('Late.'), files: [], revision: second })).toEqual(CHANGED);
      expect(await storedRow(h)).toMatchObject({ body_md: expect.stringContaining('Second.') });
    });

    it('and never adds one: 404 when it is gone', async () => {
      const { h, put, revision } = await opened();
      const first = await revision();
      await h.bus.call('skills:delete', h.ctx(), { skillId: 'github' });
      expect(await put({ skillMd: md('Late.'), revision: first })).toMatchObject([404, {}]);
      expect(await storedRow(h)).toBeUndefined();
    });

    it('and has to', async () => {
      const { put } = await opened();
      expect(await put({ skillMd: md('Late.') })).toMatchObject([400, { code: 'invalid-payload' }]);
    });

    it('of two at the same moment one lands', async () => {
      const { put, revision } = await opened();
      const first = await revision();
      const answers = await Promise.all([put({ skillMd: md('One.'), revision: first }), put({ skillMd: md('Two.'), revision: first })]);
      expect(answers.map(([status]) => status).sort()).toEqual([200, 409]);
    });
  });

  it('TASK-690: maps a refused bundle write (storage limit) to a 413 carrying the reason, not a 500', () => {
    // `blob:put` throws PluginError code 'rejected' when a `blob:pre-put`
    // subscriber (the per-person storage limit) says no. It propagates up
    // through skills:upsert; an unmapped code would surface as an opaque 500.
    const reason = "You've used all of your storage (1 GB of 1 GB), so that file wasn't saved.";
    const { res, statusOf, bodyOf } = mkRes();
    const handled = writeServiceError(
      res,
      new PluginError({ code: 'rejected', plugin: '@ax/blob-store-fs', message: reason }),
    );
    expect(handled).toBe(true);
    expect(statusOf()).toBe(413);
    expect(bodyOf()).toEqual({ error: reason, code: 'storage-full' });
  });

  it('maps catalog admit error codes to HTTP statuses', () => {
    const cases: Array<[string, number]> = [
      ['request-not-found', 404],
      ['request-already-decided', 409],
      ['cold-start-not-promotable', 400],
      ['invalid-bundle-file', 400],
    ];
    for (const [code, status] of cases) {
      const { res, statusOf } = mkRes();
      const handled = writeServiceError(
        res,
        new PluginError({ code, plugin: '@ax/skills', message: 'x' }),
      );
      expect(handled).toBe(true);
      expect(statusOf()).toBe(status);
    }
  });
});
