import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import pg from 'pg';

import {
  createTestHarness,
  mockBlobStoreServices,
  startTestContainer,
  stopPostgresContainer,
  type TestHarness,
} from '@ax/test-harness';
import { createDatabasePostgresPlugin } from '@ax/database-postgres';
import { createStoragePostgresPlugin } from '@ax/storage-postgres';
import { createCredentialsStoreDbPlugin } from '@ax/credentials-store-db';
import { createCredentialsPlugin } from '@ax/credentials';
import { createConnectorsPlugin } from '@ax/connectors';
import { createToolPolicyPlugin } from '@ax/tool-policy';
import { createSkillsPlugin } from '@ax/skills';
import { createAgentsPlugin, type CreateOutput } from '@ax/agents';

// The one-time move to shared skills with every real plugin it goes through.
// @ax/skills and @ax/agents each test their half against stubs of the others;
// this proves the halves agree, and that the start-up order lets them.

let container: StartedPostgreSqlContainer;
let connectionString: string;
let client: pg.Client;
let savedCredentialsKey: string | undefined;
const harnesses: TestHarness[] = [];
const files = mockBlobStoreServices();

beforeAll(async () => {
  savedCredentialsKey = process.env.AX_CREDENTIALS_KEY;
  process.env.AX_CREDENTIALS_KEY = '42'.repeat(32);
  container = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine'));
  connectionString = container.getConnectionUri();
  client = new pg.Client({ connectionString });
  await client.connect();
}, 180_000);

afterEach(closeAll);

afterAll(async () => {
  await client?.end();
  if (container) await stopPostgresContainer(container);
  if (savedCredentialsKey === undefined) delete process.env.AX_CREDENTIALS_KEY;
  else process.env.AX_CREDENTIALS_KEY = savedCredentialsKey;
});

async function closeAll(): Promise<void> {
  while (harnesses.length > 0) await harnesses.pop()!.close({ onError: () => {} });
}

async function boot(): Promise<TestHarness> {
  const h = await createTestHarness({
    services: {
      ...files,
      'http:register-route': async () => ({ unregister: () => {} }),
      'auth:require-user': async () => {
        throw new Error('not used');
      },
      'auth:get-user': async (_ctx: unknown, { userId }: { userId: string }) => ({ id: userId, isAdmin: true }),
    } as never,
    plugins: [
      createDatabasePostgresPlugin({ connectionString }),
      createStoragePostgresPlugin(),
      createCredentialsStoreDbPlugin(),
      createCredentialsPlugin(),
      createToolPolicyPlugin(),
      createConnectorsPlugin(),
      createSkillsPlugin(),
      createAgentsPlugin(),
    ],
  });
  harnesses.push(h);
  return h;
}

it("a person's agent keeps its connectors and settings, and its draft becomes their skill", async () => {
  const old = await boot();
  const dana = old.ctx({ userId: 'dana' });
  const agentId = (
    await old.bus.call<unknown, CreateOutput>('agents:create', dana, {
      actor: { userId: 'dana', isAdmin: true },
      input: {
        displayName: 'Fern',
        allowedTools: [],
        mcpConfigIds: [],
        model: 'anthropic/claude-opus-4-7',
        visibility: 'personal',
      },
    })
  ).agent.id;

  const connector = (id: string, keyMode: string, slots: string[]) =>
    old.bus.call('connectors:upsert', dana, {
      userId: 'dana',
      connectorId: id,
      name: id,
      keyMode,
      capabilities: {
        allowedHosts: [],
        credentials: slots.map((slot) => ({ slot, kind: 'api-key' })),
        mcpServers: [
          { name: id, transport: 'http', url: `https://mcp.example.com/${id}`, allowedHosts: [], credentials: [] },
        ],
        packages: { npm: [], pypi: [] },
        services: [],
      },
    });
  await connector('open', 'personal', []);
  await connector('own-key', 'personal', ['TOKEN']);
  await connector('shared-key', 'workspace', ['TOKEN']);
  await connector('no-shared-key', 'workspace', ['TOKEN']);
  const { credentialPlan, toolNamespaces } = await old.bus.call<
    unknown,
    { credentialPlan: Array<{ ref: string }>; toolNamespaces: Array<{ toolNamespace: string }> }
  >('connectors:resolve', dana, { userId: 'dana', connectorId: 'shared-key' });
  await old.bus.call('credentials:set', dana, {
    scope: 'global',
    ownerId: null,
    ref: credentialPlan[0]!.ref,
    kind: 'api-key',
    payload: new TextEncoder().encode('k'),
  });
  const namespace = toolNamespaces[0]!.toolNamespace;
  await client.query(
    `INSERT INTO tool_policy_v1_connector_defaults (connector_id, tool_namespace, tool_name, verdict, updated_by)
     VALUES ('shared-key', $1, 'send', 'hold', 'dana')`,
    [namespace],
  );

  await old.bus.call('skills:upsert', dana, {
    asNew: true,
    manifestYaml: 'name: triage\ndescription: Sort new mail.\nversion: 1\nconnectors: [open, own-key]\n',
    bodyMd: 'Sort it.',
  });
  // On by default, as an admin could have it then.
  await client.query('UPDATE skills_v1_skills SET default_attached = true');
  // A draft and its file, by hand, as `skill_propose` stored them before agents
  // could only offer a skill.
  const { sha256 } = await old.bus.call<unknown, { sha256: string }>('blob:put', dana, {
    bytes: new TextEncoder().encode('{"v":1,"files":[{"path":"template.md","contents":"# Notes"}]}'),
  });
  await client.query(
    `INSERT INTO skills_v1_authored
       (owner_user_id, agent_id, skill_id, description, manifest_yaml, body_md, bundle_tree_sha, origin, status)
     VALUES ('dana', $1, 'notes', 'Write up a call.', $2, 'Write it up.', $3, 'authored', 'active')`,
    [
      agentId,
      'name: notes\ntitle: Meeting notes\ndescription: Write up a call.\nversion: 1\nconnectors: [shared-key, no-shared-key]\n',
      sha256,
    ],
  );
  await closeAll();
  // As before the release: the start above had nothing to move and said so.
  await client.query('DELETE FROM agents_v1_moves');

  const h = await boot();
  const { rows } = await client.query(
    'SELECT connector_attachments AS ids FROM agents_v1_agents WHERE agent_id = $1',
    [agentId],
  );
  // A shared key nobody has saved yet is no reason to leave a connector out.
  expect(rows).toEqual([{ ids: ['no-shared-key', 'open', 'shared-key'] }]);
  const copied = await client.query(
    'SELECT tool_key, verdict FROM tool_policy_v1_agent_overrides WHERE agent_id = $1',
    [agentId],
  );
  expect(copied.rows).toEqual([{ tool_key: expect.stringContaining(namespace), verdict: 'hold' }]);
  const { skills } = await h.bus.call<unknown, { skills: Array<{ id: string; title: string }> }>(
    'skills:for-turn',
    h.ctx({ userId: 'dana' }),
    { userId: 'dana', outsider: false },
  );
  expect(skills.map((s) => s.title).sort()).toEqual(['Meeting notes', 'Triage']);
  const opened = await h.bus.call<unknown, { files: Array<{ path: string; contents: string }> }>(
    'skills:open',
    h.ctx({ userId: 'dana' }),
    { userId: 'dana', outsider: false, id: 'notes' },
  );
  expect(JSON.stringify(opened)).toContain('template.md');
  expect((await client.query('SELECT name, done_at IS NOT NULL AS done FROM agents_v1_moves')).rows).toEqual([
    { name: 'shared-skills-1', done: true },
  ]);
});

it('takes along what was written on the old release, after going back to it for a while', async () => {
  // The statement people are told to run.
  const runbook = readFileSync(new URL('../../../../deploy/GKE.md', import.meta.url), 'utf8');
  const [statement, ...others] = runbook.match(/UPDATE agents_v1_moves [^;]*;/g) ?? [];
  expect(others).toEqual([]);

  // Ivy has a skill on her agent when the release comes.
  const old = await boot();
  const ivy = old.ctx({ userId: 'ivy' });
  const { agent } = await old.bus.call<unknown, CreateOutput>('agents:create', ivy, {
    actor: { userId: 'ivy', isAdmin: false },
    input: {
      displayName: 'Fern',
      allowedTools: [],
      mcpConfigIds: [],
      model: 'anthropic/claude-opus-4-7',
      visibility: 'personal',
    },
  });
  await old.bus.call('connectors:upsert', ivy, {
    userId: 'ivy',
    connectorId: 'ivys',
    name: 'ivys',
    keyMode: 'personal',
    capabilities: {
      allowedHosts: [],
      credentials: [],
      mcpServers: [{ name: 'ivys', transport: 'http', url: 'https://mcp.example.com/ivys', allowedHosts: [], credentials: [] }],
      packages: { npm: [], pypi: [] },
      services: [],
    },
  });
  /** What the release before stored when an agent wrote a skill, or wrote one again. */
  const write = (id: string, steps: string) =>
    client.query(
      `INSERT INTO skills_v1_authored (owner_user_id, agent_id, skill_id, description, manifest_yaml, body_md, origin, status)
       VALUES ('ivy', $1, $2, 'About it.', $3, $4, 'authored', 'active')
       ON CONFLICT (owner_user_id, agent_id, skill_id)
         DO UPDATE SET manifest_yaml = EXCLUDED.manifest_yaml, body_md = EXCLUDED.body_md, status = 'active', updated_at = now()`,
      [agent.id, id, `name: ${id}\ndescription: About it.\nversion: 1\nconnectors: [ivys]\n`, steps],
    );
  const connectors = async () =>
    (await client.query('SELECT connector_attachments AS ids FROM agents_v1_agents WHERE agent_id = $1', [agent.id])).rows[0].ids;
  const skills = async () =>
    (await client.query(`SELECT skill_id AS id, body_md AS steps FROM skills_v1_user_skills WHERE owner_user_id = 'ivy' ORDER BY 1`)).rows;
  await write('weekly-report', 'As it was.');
  await closeAll();
  await client.query('DELETE FROM agents_v1_moves');

  await boot();
  expect(await connectors()).toContain('ivys');
  expect(await skills()).toEqual([{ id: 'weekly-report', steps: 'As it was.' }]);
  // She takes the connector off again, and then the old release is back for a day.
  await client.query(`UPDATE agents_v1_agents SET connector_attachments = '[]' WHERE agent_id = $1`, [agent.id]);
  await closeAll();
  await write('weekly-report', 'Written again.');
  await write('expenses', 'New that day.');

  // Going forward again isn't enough.
  await boot();
  expect(await skills()).toEqual([{ id: 'weekly-report', steps: 'As it was.' }]);
  await closeAll();
  expect((await client.query(statement!)).rowCount).toBe(1);
  await boot();
  expect(await skills()).toEqual([
    { id: 'expenses', steps: 'New that day.' },
    { id: 'weekly-report', steps: 'As it was.' },
    { id: 'weekly-report-fern', steps: 'Written again.' },
  ]);
  expect(await connectors()).toEqual([]);
  expect((await client.query('SELECT name, done_at IS NOT NULL AS done FROM agents_v1_moves')).rows).toEqual([
    { name: 'shared-skills-1', done: true },
  ]);
});
