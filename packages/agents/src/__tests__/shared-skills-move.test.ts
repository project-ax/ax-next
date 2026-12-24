import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import pg from 'pg';
import {
  createTestHarness,
  startTestContainer,
  stopPostgresContainer,
  type TestHarness,
} from '@ax/test-harness';
import { createDatabasePostgresPlugin } from '@ax/database-postgres';
import { PluginError, type AgentContext } from '@ax/core';
import { createAgentsPlugin } from '../plugin.js';
import type { CreateInput, CreateOutput } from '../types.js';

/**
 * The one-time move to shared skills, as @ax/agents drives it at the end of its
 * start: the real plugin on Postgres, with the skills, connectors, credentials
 * and tool-policy sides stubbed on the bus. Rebooting is a second harness on the
 * same database.
 */

interface Connector {
  /** `sign-in`, `key` (each agent's own), or `shared-key`. Nothing when it needs none. */
  needs?: 'sign-in' | 'key' | 'shared-key';
  sharedKeySaved?: boolean;
}

interface World {
  skills: 'present' | 'absent' | 'throws';
  /** What `skills:move-to-shared` answers. */
  connectors: Array<{ agentId: string; connectorId: string }>;
  failed: number;
  registry: Record<string, Connector>;
  /** Whether keys can be stored at all. */
  keyStore: boolean;
  /** Connector ids whose lookup, or whose copy of settings, throws. */
  lookupThrows: Set<string>;
  copyThrows: Set<string>;
  onMove: () => Promise<void>;
  moveCalls: Array<Array<Record<string, unknown>>>;
  copies: Array<{ userId: string; input: Record<string, unknown> }>;
  resolvedAs: string[];
}

let container: StartedPostgreSqlContainer;
let connectionString: string;
let world: World;
let client: pg.Client;
let logLines: Array<Record<string, unknown>>;
let logSpy: ReturnType<typeof vi.spyOn>;
const harnesses: TestHarness[] = [];

beforeAll(async () => {
  container = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine'));
  connectionString = container.getConnectionUri();
  client = new pg.Client({ connectionString });
  await client.connect();
}, 120_000);

beforeEach(() => {
  world = {
    skills: 'absent',
    connectors: [],
    failed: 0,
    registry: { mail: {}, crm: {}, wiki: {} },
    keyStore: true,
    lookupThrows: new Set(),
    copyThrows: new Set(),
    onMove: async () => {},
    moveCalls: [],
    copies: [],
    resolvedAs: [],
  };
  logLines = [];
  const original = process.stdout.write.bind(process.stdout);
  logSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
    const text = String(chunk);
    if (!text.startsWith('{')) return (original as (...a: unknown[]) => boolean)(chunk, ...rest);
    for (const line of text.trim().split('\n')) logLines.push(JSON.parse(line) as Record<string, unknown>);
    return true;
  }) as never);
});

afterEach(async () => {
  logSpy.mockRestore();
  await closeAll();
  const { rows } = await client.query<{ t: string }>(
    `SELECT tablename AS t FROM pg_tables WHERE tablename LIKE 'agents_v1_%'`,
  );
  for (const { t } of rows) await client.query(`DROP TABLE ${t}`);
});

afterAll(async () => {
  await client?.end();
  if (container) await stopPostgresContainer(container);
});

async function closeAll(): Promise<void> {
  while (harnesses.length > 0) await harnesses.pop()!.close({ onError: () => {} });
}

function credentials(id: string, { needs }: Connector) {
  if (needs === undefined) return { capabilities: { credentials: [] }, credentialPlan: [] };
  return {
    capabilities: { credentials: [{ slot: 'TOKEN', kind: needs === 'sign-in' ? 'oauth' : 'api-key' }] },
    credentialPlan: [
      { slot: 'TOKEN', scope: needs === 'shared-key' ? 'global' : 'agent', ref: `account:${id}`, service: id },
    ],
  };
}

async function boot(skills: World['skills']): Promise<TestHarness> {
  world.skills = skills;
  const services: Record<string, (ctx: AgentContext, input: never) => Promise<unknown>> = {
    'http:register-route': async () => ({ unregister: () => {} }),
    'auth:require-user': async () => {
      throw new Error('not used');
    },
    'teams:is-member': async () => ({ member: true, role: 'admin' }),
    'connectors:resolve': async (_ctx, { userId, connectorId }: { userId: string; connectorId: string }) => {
      world.resolvedAs.push(userId);
      if (world.lookupThrows.has(connectorId)) throw new Error('Secret connectors down');
      const connector = world.registry[connectorId];
      if (connector === undefined) {
        throw new PluginError({ code: 'not-found', plugin: '@ax/connectors', message: 'Secret gone' });
      }
      return {
        ...credentials(connectorId, connector),
        toolNamespaces: [{ server: connectorId, toolNamespace: `ns_${connectorId}` }],
      };
    },
    'credentials:has': async (_ctx, { ref }: { ref: string }) => ({
      present: world.registry[ref.replace('account:', '')]?.sharedKeySaved === true,
    }),
    'tool-policy:snapshot-connector-for-agent': async (ctx, input: Record<string, unknown>) => {
      world.copies.push({ userId: ctx.userId, input });
      if (world.copyThrows.has(input['connectorId'] as string)) throw new Error('Secret policy down');
      return { copied: 0 };
    },
  };
  if (!world.keyStore) delete services['credentials:has'];
  if (skills !== 'absent') {
    services['skills:move-to-shared'] = async (_ctx, { agents }: { agents: Array<Record<string, unknown>> }) => {
      world.moveCalls.push(agents);
      if (world.skills === 'throws') throw new Error('Secret skills down');
      await world.onMove();
      return { connectors: world.connectors, skillsMoved: 0, skipped: 0, failed: world.failed };
    };
  }
  const h = await createTestHarness({
    services: services as never,
    plugins: [createDatabasePostgresPlugin({ connectionString }), createAgentsPlugin()],
  });
  harnesses.push(h);
  return h;
}

/** Start again on the same database, by default with skills there to move. */
async function reboot(skills: World['skills'] = 'present'): Promise<TestHarness> {
  await closeAll();
  world.moveCalls = [];
  world.copies = [];
  return boot(skills);
}

async function newAgent(
  h: TestHarness,
  { owner = 'dana', name = 'Fern', teamId }: { owner?: string; name?: string; teamId?: string } = {},
): Promise<string> {
  const out = await h.bus.call<CreateInput, CreateOutput>('agents:create', h.ctx({ userId: owner }), {
    actor: { userId: owner, isAdmin: true },
    input: {
      displayName: name,
      allowedTools: [],
      mcpConfigIds: [],
      model: 'anthropic/claude-opus-4-7',
      visibility: teamId === undefined ? 'personal' : 'team',
      ...(teamId === undefined ? {} : { teamId }),
    },
  });
  return out.agent.id;
}

/** An agent of Dana's from before the release, whose skills name `connectorIds`. */
async function oldAgent(...connectorIds: string[]): Promise<string> {
  const id = await newAgent(await boot('absent'));
  world.connectors = connectorIds.map((connectorId) => ({ agentId: id, connectorId }));
  return id;
}

async function lists(agentId: string): Promise<{ attached: string[]; excluded: string[] }> {
  const { rows } = await client.query<{ attached: string[]; excluded: string[] }>(
    `SELECT connector_attachments AS attached, connector_exclusions AS excluded
       FROM agents_v1_agents WHERE agent_id = $1`,
    [agentId],
  );
  return rows[0]!;
}

const setList = (agentId: string, column: 'attachments' | 'exclusions', ids: string[]) =>
  client.query(`UPDATE agents_v1_agents SET connector_${column} = $2::jsonb WHERE agent_id = $1`, [
    agentId,
    JSON.stringify(ids),
  ]);

const markers = async (): Promise<string[]> =>
  (await client.query<{ name: string }>('SELECT name FROM agents_v1_moves')).rows.map((r) => r.name);

const DONE = ['shared-skills-1'];

const logs = (msg: string) => logLines.filter((l) => l['msg'] === `agents_shared_skills_move_${msg}`);

describe('what it tells @ax/skills about each agent', () => {
  it('says who owns it, whether anyone else uses it, and which skills it has', async () => {
    const h = await boot('absent');
    const mine = await newAgent(h, { name: 'Mine' });
    const everyones = await newAgent(h, { name: 'Everyones' });
    const listed = await newAgent(h, { name: 'Listed' });
    const coOwned = await newAgent(h, { name: 'CoOwned' });
    const handedOn = await newAgent(h, { name: 'HandedOn' });
    const orphan = await newAgent(h, { name: 'Orphan' });
    const team = await newAgent(h, { name: 'Team', teamId: 't1' });
    await client.query(`UPDATE agents_v1_agents SET audience = 'everyone' WHERE agent_id = $1`, [everyones]);
    await client.query(`UPDATE agents_v1_agents SET audience = 'list' WHERE agent_id = $1`, [listed]);
    await client.query(`INSERT INTO agents_v1_owners (agent_id, user_id) VALUES ($1, 'noor')`, [coOwned]);
    await client.query(`UPDATE agents_v1_owners SET user_id = 'noor' WHERE agent_id = $1`, [handedOn]);
    await client.query(`DELETE FROM agents_v1_owners WHERE agent_id = $1`, [orphan]);
    await client.query(`UPDATE agents_v1_agents SET skill_attachments = $2::jsonb WHERE agent_id = $1`, [
      mine,
      JSON.stringify([{ skillId: 'triage', credentialBindings: {} }]),
    ]);
    await reboot();

    const [agents] = world.moveCalls;
    const facts = (id: string) => {
      const { ownerUserId, usedByOthers, displayName, skillIds } = agents!.find((a) => a['agentId'] === id)!;
      return [displayName, ownerUserId, usedByOthers, skillIds];
    };
    expect(agents).toHaveLength(7);
    expect(facts(mine)).toEqual(['Mine', 'dana', false, ['triage']]);
    expect(facts(everyones)).toEqual(['Everyones', 'dana', true, []]);
    expect(facts(listed)).toEqual(['Listed', 'dana', true, []]);
    expect(facts(coOwned)).toEqual(['CoOwned', 'dana', true, []]);
    expect(facts(handedOn)).toEqual(['HandedOn', 'dana', true, []]);
    expect(facts(team)).toEqual(['Team', null, true, []]);
    // Start-up gives an agent without owners its creator back, so this one isn't unclear.
    expect(facts(orphan)).toEqual(['Orphan', 'dana', false, []]);
  });
});

describe('connectors the skills answer with', () => {
  it('are added to the agent, with their settings copied as its owner', async () => {
    const id = await oldAgent('mail', 'crm');
    await setList(id, 'attachments', ['wiki']);
    await reboot();
    expect(await lists(id)).toEqual({ attached: ['wiki', 'mail', 'crm'], excluded: [] });
    expect(world.copies).toEqual(
      ['mail', 'crm'].map((connectorId) => ({
        userId: 'dana',
        input: { agentId: id, connectorId, toolNamespaces: [`ns_${connectorId}`], onlyIfNotCopied: true },
      })),
    );
    expect(await markers()).toEqual(DONE);
    expect(logs('done')).toEqual([
      expect.objectContaining({ level: 'info', agents: 1, connectorsAdded: 2, connectorsSkipped: 0, failed: 0 }),
    ]);
  });

  it("are looked up as nobody in particular for a team's agent", async () => {
    const team = await newAgent(await boot('absent'), { teamId: 't1' });
    world.connectors = [{ agentId: team, connectorId: 'mail' }];
    await reboot();
    expect((await lists(team)).attached).toEqual(['mail']);
    expect(world.resolvedAs).toEqual(['system']);
  });

  it('are left off when marked as removed there', async () => {
    const id = await oldAgent('mail', 'crm');
    await setList(id, 'exclusions', ['mail']);
    await reboot();
    expect(await lists(id)).toEqual({ attached: ['crm'], excluded: ['mail'] });
    expect(await markers()).toEqual(DONE);
  });

  it('are left off when marked as removed a moment before', async () => {
    const id = await oldAgent('mail');
    world.onMove = async () => void (await setList(id, 'exclusions', ['mail']));
    await reboot();
    expect(await lists(id)).toEqual({ attached: [], excluded: ['mail'] });
  });

  it("are left off when the agent's owner couldn't add them today, which doesn't hold the move up", async () => {
    world.registry = {
      'signs-in': { needs: 'sign-in' },
      'own-key': { needs: 'key' },
      'no-shared-key': { needs: 'shared-key' },
      'shared-key': { needs: 'shared-key', sharedKeySaved: true },
    };
    const id = await oldAgent('gone', 'signs-in', 'own-key', 'no-shared-key', 'shared-key');
    await reboot();
    expect((await lists(id)).attached).toEqual(['shared-key']);
    expect(world.copies.map((c) => c.input['connectorId'])).toEqual(['shared-key']);
    expect(logs('skipped').map((l) => [l['connectorId'], l['reason']])).toEqual([
      ['gone', 'connector-gone'],
      ['signs-in', 'needs-sign-in'],
      ['own-key', 'needs-key'],
      ['no-shared-key', 'needs-shared-key'],
    ]);
    expect(await markers()).toEqual(DONE);
  });

  it('are left off when they need a shared key and there is nowhere to keep one', async () => {
    world.registry = { 'shared-key': { needs: 'shared-key', sharedKeySaved: true } };
    world.keyStore = false;
    const id = await oldAgent('shared-key');
    await reboot();
    expect((await lists(id)).attached).toEqual([]);
    expect(logs('skipped').map((l) => l['reason'])).toEqual(['needs-shared-key']);
    expect(await markers()).toEqual(DONE);
  });

  it('are left off when the agent is full', async () => {
    const id = await oldAgent('mail', 'crm');
    const full = Array.from({ length: 49 }, (_, i) => `c${i}`);
    await setList(id, 'attachments', full);
    await reboot();
    expect((await lists(id)).attached).toEqual([...full, 'mail']);
    expect(logs('skipped').map((l) => [l['connectorId'], l['reason']])).toEqual([['crm', 'attachment-cap']]);
    expect(await markers()).toEqual(DONE);
  });

  it('are left off an agent deleted a moment before', async () => {
    const id = await oldAgent('mail');
    world.onMove = async () => void (await client.query('DELETE FROM agents_v1_agents'));
    await reboot();
    expect(logs('skipped').map((l) => [l['agentId'], l['reason']])).toEqual([[id, 'agent-gone']]);
    expect(await markers()).toEqual(DONE);
  });
});

describe('it runs once', () => {
  it('and a connector removed afterwards stays removed', async () => {
    const id = await oldAgent('mail');
    await reboot();
    const h = await reboot();
    expect(world.moveCalls).toEqual([]);
    await h.bus.call('agents:detach-connector', h.ctx({ userId: 'dana' }), {
      actor: { userId: 'dana', isAdmin: false },
      agentId: id,
      connectorId: 'mail',
    });
    await reboot();
    expect(await lists(id)).toEqual({ attached: [], excluded: [] });
    expect(await markers()).toEqual(DONE);
  });

  it('also on a system with nothing to move', async () => {
    await boot('present');
    expect(world.moveCalls).toEqual([[]]);
    expect(await markers()).toEqual(DONE);
    await reboot();
    expect(world.moveCalls).toEqual([]);
  });

  it('but not until there are skills to ask', async () => {
    const id = await oldAgent('mail');
    await reboot('absent');
    expect(await markers()).toEqual([]);
    await reboot();
    expect((await lists(id)).attached).toEqual(['mail']);
  });

  it('when two hosts start together, and the second one does not wait', async () => {
    const id = await oldAgent('mail');
    await closeAll();
    let started = (): void => {};
    let finish = (): void => {};
    const running = new Promise<void>((r) => (started = r));
    const held = new Promise<void>((r) => (finish = r));
    world.onMove = async () => {
      started();
      await held;
    };
    const first = boot('present');
    await running;
    await boot('present');
    expect(logs('running_elsewhere')).toHaveLength(1);
    expect(await markers()).toEqual([]);
    finish();
    await first;
    expect(world.moveCalls).toHaveLength(1);
    expect((await lists(id)).attached).toEqual(['mail']);
    expect(await markers()).toEqual(DONE);
  });

  it('and resetting the workspace does not start it over', async () => {
    const h = await boot('present');
    await h.bus.fire('bootstrap:reset-cleanup', h.ctx(), {});
    await reboot();
    expect(world.moveCalls).toEqual([]);
  });
});

describe('when something fails, the host still starts and the next start finishes', () => {
  it('the skills side as a whole', async () => {
    const id = await oldAgent('mail');
    const h = await reboot('throws');
    expect(h.bus.hasService('agents:resolve')).toBe(true);
    expect((await lists(id)).attached).toEqual([]);
    expect(await markers()).toEqual([]);
    expect(logs('failed')).toHaveLength(1);
    await reboot();
    expect((await lists(id)).attached).toEqual(['mail']);
    expect(await markers()).toEqual(DONE);
  });

  it("one person's skill: every agent still gets its connectors", async () => {
    const id = await oldAgent('mail');
    world.failed = 1;
    await reboot();
    expect((await lists(id)).attached).toEqual(['mail']);
    expect(await markers()).not.toContain(DONE[0]);
    world.failed = 0;
    await reboot();
    expect(await markers()).toEqual(DONE);
  });

  it('one connector: the others are added, and one removed in between stays removed', async () => {
    const id = await oldAgent('mail', 'crm', 'wiki');
    await setList(id, 'attachments', ['wiki']);
    world.lookupThrows.add('crm');
    const h = await reboot();
    expect((await lists(id)).attached).toEqual(['wiki', 'mail']);
    expect(await markers()).not.toContain(DONE[0]);

    for (const connectorId of ['mail', 'wiki']) {
      await h.bus.call('agents:detach-connector', h.ctx({ userId: 'dana' }), {
        actor: { userId: 'dana', isAdmin: false },
        agentId: id,
        connectorId,
      });
    }
    world.lookupThrows.clear();
    await reboot();
    expect((await lists(id)).attached).toEqual(['crm']);
    expect(await markers()).toEqual(DONE);
  });

  it('the copy of its settings: made the next time', async () => {
    const id = await oldAgent('mail');
    world.copyThrows.add('mail');
    await reboot();
    expect((await lists(id)).attached).toEqual(['mail']);
    expect(await markers()).not.toContain(DONE[0]);
    world.copyThrows.clear();
    await reboot();
    expect(world.copies.map((c) => c.input)).toEqual([
      { agentId: id, connectorId: 'mail', toolNamespaces: ['ns_mail'], onlyIfNotCopied: true },
    ]);
    expect(await markers()).toEqual(DONE);
  });

  it('knowing who uses an agent: others do, for now', async () => {
    await oldAgent('mail');
    // Only the read fails: start-up writes its own rows to this table first.
    await client.query(`ALTER TABLE agents_v1_owners RENAME COLUMN created_at TO created`);
    await client.query(`CREATE INDEX IF NOT EXISTS agents_v1_owners_user ON agents_v1_owners (user_id)`);
    await reboot();
    expect(world.moveCalls[0]![0]).toMatchObject({ usedByOthers: true });
    expect(await markers()).not.toContain(DONE[0]);
    await client.query(`ALTER TABLE agents_v1_owners RENAME COLUMN created TO created_at`);
    await reboot();
    expect(world.moveCalls[0]![0]).toMatchObject({ usedByOthers: false });
    expect(await markers()).toEqual(DONE);
  });

  it('logging ids and codes, never a name or a message', async () => {
    const id = await oldAgent('mail', 'crm', 'gone');
    await client.query(`UPDATE agents_v1_agents SET display_name = 'Secret name'`);
    world.lookupThrows.add('mail');
    world.copyThrows.add('crm');
    await reboot();
    await reboot('throws');
    const mine = logLines.filter((l) => String(l['msg']).startsWith('agents_shared_skills_move_'));
    expect(mine.length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(mine)).not.toContain('Secret');
    expect(logs('failed')[0]).toMatchObject({ agentId: id, connectorId: 'mail' });
  });
});
