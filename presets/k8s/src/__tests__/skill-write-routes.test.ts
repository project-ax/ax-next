import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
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

// Who can change a skill over HTTP, with the real web server and both plugins
// that ever wrote one. A person changes their own through /api/skills, which
// asks whether they may (`canTeach`) and scans the text first. An admin changes
// the company's through /admin/skills. The addresses that used to do either
// without those checks answer 404.

const SKILL_MD = '---\nname: triage\ndescription: Sort new mail.\nversion: 1\n---\nSort it.\n';

let container: StartedPostgreSqlContainer;
let h: TestHarness;
let base: string;
let agentId: string;
/** Every route the two plugins registered, as `METHOD /path`. */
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
  h = await createTestHarness({
    services: {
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
      createSkillsPlugin({ allowUserInstalledSkills: true }),
      createAgentsPlugin(),
    ],
  });
  base = `http://127.0.0.1:${http.boundPort()}`;

  const noor = h.ctx({ userId: 'noor' });
  const upsert = (input: Record<string, unknown>) =>
    h.bus.call('skills:upsert', noor, {
      manifestYaml: 'name: triage\ndescription: Sort new mail.\nversion: 1\n',
      bodyMd: 'Sort it.',
      ...input,
    });
  await upsert({ scope: 'user', ownerUserId: 'noor' });
  await upsert({ scope: 'global' });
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

describe('the ways that are left', () => {
  it('are these, and a new one has to be added here on purpose', () => {
    expect(routes.length).toBeGreaterThan(10);
    expect(
      routes
        .filter((route) => /skill|catalog/.test(route) && !route.startsWith('GET '))
        .sort(),
    ).toEqual([
      'DELETE /admin/skills/:id',
      'DELETE /api/skills/:id',
      // An admin's answer to an old request to share. It writes the company's
      // copy only, and has no screen until sharing gets its new one.
      'POST /admin/catalog/requests/:id/decision',
      'POST /admin/skills',
      'PUT /admin/skills/:id',
      'PUT /api/skills/:id',
    ]);
  });

  it("a person can't use the admin's", async () => {
    expect(await send('noor', 'POST', '/admin/skills', { skillMd: SKILL_MD })).toMatchObject({ status: 403 });
    expect(await send('noor', 'PUT', '/admin/skills/triage', { skillMd: SKILL_MD })).toMatchObject({ status: 403 });
    expect(await send('noor', 'DELETE', '/admin/skills/triage')).toMatchObject({ status: 403 });
  });
});
