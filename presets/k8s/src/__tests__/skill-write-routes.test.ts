import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import pg from 'pg';
import { PluginError } from '@ax/core';
import {
  createTestHarness,
  mockBlobStoreServices,
  startTestContainer,
  stopPostgresContainer,
  type TestHarness,
} from '@ax/test-harness';
import { createDatabasePostgresPlugin } from '@ax/database-postgres';
import { createHttpServerPlugin } from '@ax/http-server';
import { createSkillsPlugin } from '@ax/skills';
import { createAgentsPlugin, type CreateOutput } from '@ax/agents';
import { createChannelWebServerPlugin } from '@ax/channel-web/server';

// Who can change a skill over HTTP, with the real web server and the three
// plugins that ever wrote one or could. A person changes their own through /api/skills, which
// asks whether they may (`canTeach`) and scans the text first. An admin changes
// the company's through /admin/skills. The addresses that used to do either
// without those checks answer 404.

const SKILL_MD = '---\nname: triage\ndescription: Sort new mail.\nversion: 1\n---\nSort it.\n';

let container: StartedPostgreSqlContainer;
let h: TestHarness;
let base: string;
let agentId: string;
/** Every route the three plugins registered, as `METHOD /path`. */
const routes: string[] = [];

beforeAll(async () => {
  container = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine'));
  vi.stubEnv('AX_HTTP_ALLOW_NO_ORIGINS', '1');
  const http = createHttpServerPlugin({
    host: '127.0.0.1',
    port: 0,
    cookieKey: randomBytes(32),
    allowedOrigins: [],
  });
  const skills = createSkillsPlugin({ allowUserInstalledSkills: true });
  const agents = createAgentsPlugin();
  const web = createChannelWebServerPlugin();
  // The web app needs these to start. No route here gets as far as calling one.
  const registered = new Set([http, skills, agents].flatMap((plugin) => plugin.manifest.registers));
  const elsewhere = web.manifest.calls
    .filter((hook) => !registered.has(hook))
    .map((hook) => [hook, async () => Promise.reject(new Error(`${hook} is not part of this test`))]);
  h = await createTestHarness({
    services: {
      ...Object.fromEntries(elsewhere),
      ...mockBlobStoreServices(),
      'auth:require-user': async (_ctx: unknown, input: unknown) => {
        const who = (input as { req: { headers: Record<string, string> } }).req.headers['x-test-user'];
        if (who === undefined) {
          throw new PluginError({ code: 'unauthenticated', plugin: 'test', message: 'no session' });
        }
        return { user: { id: who, isAdmin: who === 'ada' } };
      },
    } as never,
    plugins: [
      createDatabasePostgresPlugin({ connectionString: container.getConnectionUri() }),
      http,
      {
        manifest: { name: 'route-recorder', version: '0.0.0', registers: [], calls: ['http:register-route'], subscribes: [] },
        init({ bus }) {
          const call = bus.call.bind(bus);
          vi.spyOn(bus, 'call').mockImplementation((hook, ctx, input) => {
            if (hook === 'http:register-route') {
              const { method, path } = input as { method: string; path: string };
              routes.push(`${method} ${path}`);
            }
            return call(hook, ctx, input) as never;
          });
        },
      },
      skills,
      agents,
      web,
    ],
  });
  base = `http://127.0.0.1:${http.boundPort()}`;

  const noor = h.ctx({ userId: 'noor' });
  const triage = { manifestYaml: 'name: triage\ndescription: Sort new mail.\nversion: 1\n', bodyMd: 'Sort it.' };
  await h.bus.call('skills:upsert', noor, triage);
  // Noor's own, straight into the table: only her yes to an offer adds one.
  const db = new pg.Client({ connectionString: container.getConnectionUri() });
  await db.connect();
  await db.query(
    `INSERT INTO skills_v1_user_skills (owner_user_id, skill_id, description, manifest_yaml, body_md, version)
     VALUES ('noor', 'triage', 'Sort new mail.', $1, $2, 1)`,
    [triage.manifestYaml, triage.bodyMd],
  );
  await db.end();
  agentId = (
    await h.bus.call<unknown, CreateOutput>('agents:create', noor, {
      actor: { userId: 'noor', isAdmin: false },
      input: {
        displayName: 'Fern',
        allowedTools: [],
        mcpConfigIds: [],
        model: 'anthropic/claude-opus-4-7',
        visibility: 'personal',
      },
    })
  ).agent.id;
}, 180_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  await h?.close({ onError: () => {} });
  if (container) await stopPostgresContainer(container);
});

interface Answer {
  status: number;
  body: string;
}

async function send(who: string, method: string, address: string, body?: unknown): Promise<Answer> {
  const r = await fetch(base + address.replace('AGENT', agentId), {
    method,
    headers: {
      'x-test-user': who,
      'x-requested-with': 'ax-admin',
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: r.status, body: await r.text() };
}

/** The web server's own answer for an address nothing answers, not a route saying "no such skill". */
const NOBODY_HOME: Answer = { status: 404, body: '{"error":"not-found"}' };

const attachments = { skillAttachments: [{ skillId: 'triage', credentialBindings: {} }] };

describe('the old ways to change a skill are gone', () => {
  it.each<[string, string, unknown]>([
    // A person's own skills.
    ['POST', '/settings/skills', { skillMd: SKILL_MD }],
    ['PUT', '/settings/skills/triage', { skillMd: SKILL_MD }],
    ['DELETE', '/settings/skills/triage', undefined],
    ['POST', '/settings/skills/triage/share', {}],
    ['POST', '/settings/skills/authored/AGENT/triage/adopt', {}],
    ['DELETE', '/settings/skills/authored/AGENT/triage', undefined],
    ['GET', '/settings/skills', undefined],
    ['GET', '/settings/skills/triage', undefined],
    ['GET', '/settings/skills/authored', undefined],
    // One agent's skills.
    ['PATCH', '/admin/agents/AGENT/skill-attachments', attachments],
    ['GET', '/admin/agents/AGENT/authored-skills', undefined],
    ['DELETE', '/admin/agents/AGENT/authored-skills/triage', undefined],
    ['POST', '/admin/agents/AGENT/authored-skills/promote', { skillId: 'triage', targetScope: 'user' }],
    // The company's: on by default, and updates from a web address.
    ['POST', '/admin/skills/triage/check-update', {}],
    ['POST', '/admin/skills/triage/refresh-from-source', {}],
  ])('%s %s answers 404, signed in or an admin', async (method, address, body) => {
    expect(await send('noor', method, address, body)).toEqual(NOBODY_HOME);
    expect(await send('ada', method, address, body)).toEqual(NOBODY_HOME);
  });

  it('nothing changes whether every agent gets a company skill: they all do', async () => {
    const answer = await send('ada', 'PATCH', '/admin/skills/triage', { defaultAttached: true });
    expect(answer.status).toBe(405);
  });
});

const WRITES_A_SKILL = [
  'DELETE /admin/skills/:id',
  // Their own, and everyone's copy of it if they shared it.
  'DELETE /api/skills/:id',
  // Stop sharing: everyone's copy goes, and the author keeps theirs. The author's
  // to do, or an admin's.
  'DELETE /api/skills/:id/share',
  // An admin's answer to an old request to share. It does what the one below does,
  // and no screen has it.
  'POST /admin/catalog/requests/:id/decision',
  'POST /admin/skills',
  // A person's yes to a skill their agent offered. Only they can give it, and
  // what they change on the card is scanned like an edit on the Skills page.
  'POST /api/skill-offers/:offerId',
  // An admin's yes or no to a skill somebody asked to share with everyone. A yes
  // writes the text that the admin read. The text was checked for them to read.
  'POST /api/skill-share-requests/:requestId',
  // Ask to share one's own, which writes only the question. An admin's own goes
  // out at once, after the same check.
  'POST /api/skills/:id/share',
  'PUT /admin/skills/:id',
  'PUT /api/skills/:id',
];

/**
 * Every other address that takes a write. A new one, whatever it is called,
 * fails the test below until someone has looked at it. If it can write, share
 * or delete a skill it goes in the list above, with the checks those have.
 */
const WRITES_SOMETHING_ELSE = [
  'DELETE /admin/agents/:id',
  'DELETE /api/chat/allowed-sites/:agentId/:host',
  'DELETE /api/chat/conversations/:id',
  'DELETE /api/chat/remembered-sites/:host',
  // Put away the line that says an admin said no. The skill stays as it is.
  'DELETE /api/skill-share-refusals/:requestId',
  'DELETE /api/workspace/agents/:agentId/connectors/:connectorId',
  'DELETE /api/workspace/artifacts/:artifactId',
  'DELETE /api/workspace/tasks/:agentId/:routineId/notes',
  'PATCH /admin/agents/:id',
  'PATCH /api/chat/conversations/:id',
  'PATCH /api/workspace/artifacts/:artifactId',
  'POST /admin/agents',
  'POST /admin/agents/models/impact',
  'POST /api/agents/bootstrap',
  'POST /api/attachments',
  'POST /api/chat/allow-host',
  'POST /api/chat/allowed-sites/:agentId',
  'POST /api/chat/conversations/:id/interrupt',
  'POST /api/chat/messages',
  'POST /api/shared/:code/token',
  'POST /api/workspace/agents/:agentId/connectors',
  'POST /api/workspace/agents/:agentId/grants/revoke',
  'POST /api/workspace/agents/:agentId/memory/correct',
  'POST /api/workspace/agents/:agentId/memory/forget',
  'POST /api/workspace/agents/:agentId/memory/recall',
  'POST /api/workspace/agents/:agentId/memory/remember',
  'POST /api/workspace/agents/:agentId/memory/uncorrect',
  'POST /api/workspace/agents/:agentId/memory/unforget',
  'POST /api/workspace/artifacts/:artifactId/link',
  'POST /api/workspace/artifacts/:artifactId/restore',
  'POST /api/workspace/artifacts/:artifactId/versions/:version/token',
  'POST /api/workspace/decisions/:decisionId/approve',
  'POST /api/workspace/decisions/:decisionId/dismiss',
  'POST /api/workspace/decisions/:decisionId/undo',
  'POST /api/workspace/grants/decline',
  'POST /api/workspace/route',
  'POST /api/workspace/tasks/:agentId/:routineId/complete',
  'POST /api/workspace/tasks/:agentId/:routineId/duplicate',
  'POST /api/workspace/tasks/:agentId/:routineId/reopen',
  'POST /api/workspace/tasks/:agentId/:routineId/replies',
  'POST /api/workspace/tasks/:agentId/:routineId/steps',
  'PUT /admin/agents/:id/audience',
  'PUT /admin/agents/:id/identity',
  'PUT /admin/agents/:id/owners',
  'PUT /api/workspace/agents/:agentId/abilities',
  'PUT /api/workspace/agents/:agentId/connectors/:connectorId/key',
  'PUT /api/workspace/agents/:agentId/connectors/:connectorId/tool-verdicts',
  'PUT /api/workspace/agents/:agentId/memory/rules',
  'PUT /api/workspace/tasks/:agentId/:routineId/finish-by',
];

describe('the ways that are left', () => {
  it('are these, out of every address the three plugins take a write at', () => {
    expect(routes.filter((route) => !route.startsWith('GET ')).sort()).toEqual(
      [...WRITES_A_SKILL, ...WRITES_SOMETHING_ELSE].sort(),
    );
  });

  it("a person can't use the admin's", async () => {
    expect(await send('noor', 'POST', '/admin/skills', { skillMd: SKILL_MD })).toMatchObject({ status: 403 });
    expect(await send('noor', 'PUT', '/admin/skills/triage', { skillMd: SKILL_MD })).toMatchObject({ status: 403 });
    expect(await send('noor', 'DELETE', '/admin/skills/triage')).toMatchObject({ status: 403 });
  });

  it('only an admin sees what somebody asks to share, and only their yes shares it', async () => {
    const { revision } = JSON.parse((await send('noor', 'GET', '/api/skills/triage')).body);
    const text = { title: 'Mail triage', description: 'Sort new mail.', steps: 'Sort it well.', revision };
    expect(await send('noor', 'PUT', '/api/skills/triage', text)).toMatchObject({ status: 204 });
    expect(await send('noor', 'POST', '/api/skills/triage/share', {})).toEqual({ status: 200, body: '{"status":"waiting"}' });

    const { requests } = JSON.parse((await send('ada', 'GET', '/api/skill-share-requests')).body);
    expect(requests).toMatchObject([{ title: 'Mail triage', steps: 'Sort it well.' }]);
    const request = `/api/skill-share-requests/${requests[0].requestId}`;
    const yes = { answer: 'yes', replacesVersion: null };
    for (const who of ['noor', 'dana']) {
      expect(await send(who, 'GET', '/api/skill-share-requests')).toMatchObject({ status: 403 });
      expect(await send(who, 'GET', `${request}/files`)).toMatchObject({ status: 403 });
      expect(await send(who, 'POST', request, yes)).toMatchObject({ status: 403 });
    }
    const danas = async () => JSON.parse((await send('dana', 'GET', '/api/skills')).body).skills.map((s: { title: string }) => s.title);
    expect(await danas()).toEqual(['Triage']);
    expect(await send('ada', 'POST', request, yes)).toEqual({ status: 200, body: '{"status":"shared"}' });
    expect(await danas()).toEqual(['Mail triage', 'Triage']);

    // What the page said goes with a delete, and it has to be so still.
    expect(await send('noor', 'DELETE', '/api/skills/triage')).toMatchObject({ status: 400 });
    expect(await send('noor', 'DELETE', '/api/skills/triage?sharing=private')).toMatchObject({ status: 409 });
    expect(await send('noor', 'DELETE', '/api/skills/triage?sharing=shared')).toMatchObject({ status: 204 });
    expect(await danas()).toEqual(['Triage']);
  });
});
