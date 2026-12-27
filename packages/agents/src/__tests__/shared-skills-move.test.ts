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
 * The one-time move to shared skills, as @ax/agents drives it after its start:
 * the real plugin on Postgres, with the skills, connectors and tool-policy sides
 * stubbed on the bus. Rebooting is a second harness on the same database.
 */

interface Connector {
  /** `sign-in`, `key` (each agent's own), or `shared-key`. Nothing when it needs none. */
  needs?: 'sign-in' | 'key' | 'shared-key';
}

interface Pair {
  agentId: string;
  connectorId: string;
  onlyFromDraft?: boolean;
  onlyForUserId?: string | null;
}

interface World {
  /** What `skills:move-to-shared` answers to `planOnly`. */
  connectors: Pair[];
  leftOut: Array<{ agentId: string; connectorId: string; reason: string }>;
  /** What it answers when it moves the skills. */
  failed: number;
  onPlan: () => Promise<void>;
  onMove: (signal: AbortSignal) => Promise<void>;
  registry: Record<string, Connector>;
  /** What `connectors:live-ids` says is gone. */
  dead: Set<string>;
  /** What looking up these connectors, or copying their settings, throws. */
  lookupThrows: Record<string, Error>;
  copyThrows: Set<string>;
  onCopy: () => Promise<void>;
  // What happened since the last start:
  plans: Array<Array<Record<string, unknown>>>;
  moves: Array<Array<Record<string, unknown>>>;
  copies: Array<{ userId: string; input: Record<string, unknown>; onAgentAlready: boolean }>;
  lookups: Array<{ userId: string; connectorId: string }>;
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
    connectors: [],
    leftOut: [],
    failed: 0,
    onPlan: async () => {},
    onMove: async () => {},
    registry: { mail: {}, crm: {}, wiki: {} },
    dead: new Set(),
    lookupThrows: {},
    copyThrows: new Set(),
    onCopy: async () => {},
    plans: [],
    moves: [],
    copies: [],
    lookups: [],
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

interface Boot {
  /** Whether @ax/skills is there. Not when an older release seeds the data. */
  skills?: boolean;
  waitMs?: number;
  retryMs?: number;
}

async function boot({ skills = true, ...timing }: Boot = {}): Promise<TestHarness> {
  const services: Record<string, (ctx: AgentContext, input: never) => Promise<unknown>> = {
    'http:register-route': async () => ({ unregister: () => {} }),
    'auth:require-user': async () => {
      throw new Error('not used');
    },
    'teams:is-member': async () => ({ member: true, role: 'admin' }),
    'connectors:resolve': async (_ctx, input: { userId: string; connectorId: string }) => {
      const { connectorId } = input;
      world.lookups.push(input);
      if (connectorId in world.lookupThrows) throw world.lookupThrows[connectorId];
      const connector = world.registry[connectorId];
      if (connector === undefined) throw pluginError('not-found');
      return {
        ...credentials(connectorId, connector),
        toolNamespaces: [{ server: connectorId, toolNamespace: `ns_${connectorId}` }],
      };
    },
    'connectors:live-ids': async (_ctx, { connectorIds }: { connectorIds: string[] }) => ({
      live: connectorIds.filter((id) => !world.dead.has(id)),
    }),
    'tool-policy:snapshot-connector-for-agent': async (ctx, input: Record<string, string>) => {
      const now = (await lists(input['agentId']!)) as Awaited<ReturnType<typeof lists>> | undefined;
      const onAgentAlready = now?.attached.includes(input['connectorId']!) ?? false;
      world.copies.push({ userId: ctx.userId, input, onAgentAlready });
      await world.onCopy();
      if (world.copyThrows.has(input['connectorId']!)) throw new Error('Secret policy down');
      return { copied: 0 };
    },
  };
  if (skills) {
    services['skills:move-to-shared'] = async (
      _ctx,
      { agents, planOnly, signal }: { agents: Array<Record<string, unknown>>; planOnly?: boolean; signal: AbortSignal },
    ) => {
      const none = { connectors: [], leftOut: [], skillsMoved: 0, skipped: 0, failed: 0 };
      if (planOnly === true) {
        world.plans.push(agents);
        await world.onPlan();
        const connectors = world.connectors.map((c) => ({ onlyFromDraft: false, onlyForUserId: null, ...c }));
        return { ...none, connectors, leftOut: world.leftOut };
      }
      world.moves.push(agents);
      await world.onMove(signal);
      return { ...none, failed: world.failed };
    };
  }
  const h = await createTestHarness({
    services: services as never,
    plugins: [
      createDatabasePostgresPlugin({ connectionString }),
      createAgentsPlugin({ sharedSkillsMove: timing }),
    ],
  });
  harnesses.push(h);
  return h;
}

const pluginError = (code: string) => new PluginError({ code, plugin: '@ax/other', message: 'Secret message' });

/** Start again on the same database. */
async function reboot(options?: Boot): Promise<TestHarness> {
  await closeAll();
  world.plans = [];
  world.moves = [];
  world.copies = [];
  world.lookups = [];
  return boot(options);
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

/** An agent of Dana's from before the release, whose skills name `connectorIds`: only her own. */
async function oldAgent(...connectorIds: string[]): Promise<string> {
  const id = await newAgent(await boot({ skills: false }));
  world.connectors = connectorIds.map((connectorId) => ({ agentId: id, connectorId, onlyForUserId: 'dana' }));
  return id;
}

/** Two agents of Dana's, by id. The move has yet to give the last one `connectorId`, once it runs. */
async function twoOldAgents(connectorId: string): Promise<[first: string, last: string]> {
  const h = await boot({ skills: false });
  await newAgent(h);
  await newAgent(h);
  const { rows } = await client.query<{ id: string }>('SELECT agent_id AS id FROM agents_v1_agents ORDER BY agent_id');
  const [first, last] = rows.map((r) => r.id);
  world.connectors = [{ agentId: last!, connectorId, onlyForUserId: 'dana' }];
  world.lookupThrows = { [connectorId]: new Error('Secret connectors down') };
  return [first!, last!];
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

/** `done`, or what is still open. Null before the plan is saved. */
async function progress(): Promise<'done' | string[] | null> {
  const { rows } = await client.query<{ name: string; connector_id: string | null; done: boolean }>(
    'SELECT name, connector_id, done_at IS NOT NULL AS done FROM agents_v1_moves ORDER BY name',
  );
  if (rows.length === 0) return null;
  const [move, ...pairs] = rows;
  expect(move).toMatchObject({ name: 'shared-skills-1', connector_id: null });
  if (!move!.done) return pairs.filter((p) => !p.done).map((p) => p.connector_id!);
  // Done leaves nothing but the mark.
  expect(pairs).toEqual([]);
  return 'done';
}

const logs = (msg: string) => logLines.filter((l) => l['msg'] === `agents_shared_skills_move_${msg}`);

/** `connector: reason`, for each one that was left out. */
const leftOut = () => logs('left_out').map((l) => `${l['connectorId']}: ${l['reason']}`);

const removeByHand = (h: TestHarness, agentId: string, connectorId: string) =>
  h.bus.call('agents:detach-connector', h.ctx({ userId: 'dana' }), {
    actor: { userId: 'dana', isAdmin: false },
    agentId,
    connectorId,
  });

const deleteConnector = (h: TestHarness, connectorId: string) =>
  h.bus.fire('connectors:deleted', h.ctx(), { connectorId, toolNamespaces: [], idStillLive: false });

/** Do `change` in a transaction, and commit it once something waits for it, after `last`. */
async function commitOnceWaitedFor(
  change: (other: pg.Client) => Promise<unknown>,
  meanwhile: () => void,
  last: (other: pg.Client) => Promise<unknown> = async () => {},
): Promise<void> {
  const other = new pg.Client({ connectionString });
  await other.connect();
  try {
    await other.query('BEGIN');
    await change(other);
    meanwhile();
    await soon(async () => {
      const { rows } = await client.query('SELECT 1 FROM pg_locks WHERE NOT granted');
      expect(rows).not.toEqual([]);
    });
    await last(other);
    await other.query('COMMIT');
  } finally {
    await other.end();
  }
}

const addByHand = (h: TestHarness, agentId: string, connectorId: string) =>
  h.bus.call('agents:attach-connector', h.ctx({ userId: 'dana' }), {
    actor: { userId: 'dana', isAdmin: false },
    agentId,
    connectorId,
  });

/** Wait for `check` to hold, with room for a slow machine: vitest gives up after a second. */
const soon = (check: () => unknown): Promise<unknown> => vi.waitFor(check, 10_000);

/** `waitMs` counts from the host's start, so on a slow machine the host is up before the move gets this far. */
const moveUnderWay = (): Promise<unknown> => soon(() => expect(world.moves).toHaveLength(1));

/** Something a test lets happen when it wants. */
function gate(): { reached: Promise<void>; reach: () => void; opened: Promise<void>; open: () => void } {
  let reach = (): void => {};
  let open = (): void => {};
  const reached = new Promise<void>((r) => (reach = r));
  const opened = new Promise<void>((r) => (open = r));
  return { reached, reach, opened, open };
}

describe('what it tells @ax/skills about each agent', () => {
  it('says who owns it, whether anyone else uses it, and which skills it has', async () => {
    const h = await boot({ skills: false });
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

    const [agents] = world.plans;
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
    // The same again when the skills move, for the names they may need.
    expect(world.moves).toEqual([agents]);
  });

  it('leaves out an agent whose row nobody can read, and goes on with the others', async () => {
    const h = await boot({ skills: false });
    const broken = await newAgent(h);
    const fine = await newAgent(h);
    world.connectors = [{ agentId: fine, connectorId: 'mail' }];
    await client.query(`UPDATE agents_v1_agents SET runner = 'nope' WHERE agent_id = $1`, [broken]);
    await reboot();
    expect(world.plans[0]!.map((a) => a['agentId'])).toEqual([fine]);
    expect((await lists(fine)).attached).toEqual(['mail']);
    expect(logs('agent_skipped')).toEqual([expect.objectContaining({ agentId: broken, code: 'corrupt-row' })]);
    expect(await progress()).toBe('done');
  });
});

describe('a connector only a skill brought', () => {
  it('is added to the agent, after its settings are copied as its owner', async () => {
    const id = await oldAgent('mail', 'crm');
    await setList(id, 'attachments', ['wiki']);
    await reboot();
    expect(await lists(id)).toEqual({ attached: ['wiki', 'crm', 'mail'], excluded: [] });
    expect(world.copies).toEqual(
      ['crm', 'mail'].map((connectorId) => ({
        userId: 'dana',
        input: { agentId: id, connectorId, toolNamespaces: [`ns_${connectorId}`], onlyIfNotCopied: true },
        onAgentAlready: false,
      })),
    );
    expect(await progress()).toBe('done');
    expect(logs('done')).toEqual([
      expect.objectContaining({ level: 'info', agents: 1, connectorsAdded: 2, connectorsLeftOut: 0, failed: 0 }),
    ]);
  });

  it('is listed with whether only a draft names it, and so is each one left out, with why', async () => {
    const id = await oldAgent();
    await setList(id, 'exclusions', ['wiki']);
    world.connectors = [
      { agentId: id, connectorId: 'crm', onlyFromDraft: true },
      { agentId: id, connectorId: 'mail' },
      { agentId: id, connectorId: 'wiki' },
    ];
    world.leftOut = [
      { agentId: id, connectorId: 'bank', reason: 'others-use-agent' },
      { agentId: id, connectorId: 'calendar', reason: 'another-person' },
    ];
    await reboot();
    expect(logs('planned').map((l) => [l['agentId'], l['connectorId'], l['onlyFromDraft']])).toEqual([
      [id, 'crm', true],
      [id, 'mail', false],
    ]);
    expect(leftOut()).toEqual(['bank: others-use-agent', 'calendar: another-person', 'wiki: excluded']);
    expect(logs('plan')).toEqual([
      expect.objectContaining({ agents: 1, connectors: 2, onlyFromDrafts: 1, leftOut: 3 }),
    ]);
  });

  it("is looked up as nobody in particular for a team's agent", async () => {
    const team = await newAgent(await boot({ skills: false }), { teamId: 't1' });
    world.connectors = [{ agentId: team, connectorId: 'mail' }];
    await reboot();
    expect((await lists(team)).attached).toEqual(['mail']);
    expect(world.lookups).toEqual([{ userId: 'system', connectorId: 'mail' }]);
  });

  it('is looked up once for all the agents of one owner', async () => {
    const h = await boot({ skills: false });
    const agents = [await newAgent(h), await newAgent(h), await newAgent(h, { owner: 'noor' })];
    world.connectors = agents.map((agentId) => ({ agentId, connectorId: 'mail' }));
    await reboot();
    for (const id of agents) expect((await lists(id)).attached).toEqual(['mail']);
    expect(world.lookups.map((l) => l.userId).sort()).toEqual(['dana', 'noor']);
  });

  it('is left alone where the agent has it already', async () => {
    const id = await oldAgent('mail');
    await setList(id, 'attachments', ['mail']);
    await reboot();
    expect(await lists(id)).toEqual({ attached: ['mail'], excluded: [] });
    expect(world.copies).toEqual([]);
    expect(leftOut()).toEqual([]);
  });

  it("is not listed as left out where the agent has it, whoever else's skill names it", async () => {
    const id = await oldAgent();
    await setList(id, 'attachments', ['mail']);
    world.leftOut = [{ agentId: id, connectorId: 'mail', reason: 'another-person' }];
    await reboot();
    expect(leftOut()).toEqual([]);
    expect(logs('plan')).toEqual([expect.objectContaining({ leftOut: 0 })]);
  });

  it('is left out when a person removes it while the host is adding it', async () => {
    const id = await oldAgent('mail');
    const move = gate();
    world.onMove = () => move.opened;
    world.onCopy = async () => void (await removeByHand(h, id, 'mail'));
    const h: TestHarness = await reboot({ waitMs: 20 });
    move.open();
    await soon(async () => expect(await progress()).toBe('done'));
    expect(await lists(id)).toEqual({ attached: [], excluded: [] });
    expect(leftOut()).toEqual(['mail: removed']);
  });

  it('is left out when it was marked as removed a moment before', async () => {
    const id = await oldAgent('mail');
    world.onMove = async () => void (await setList(id, 'exclusions', ['mail']));
    await reboot();
    expect(await lists(id)).toEqual({ attached: [], excluded: ['mail'] });
    expect(leftOut()).toEqual(['mail: excluded']);
    expect(await progress()).toBe('done');
  });

  it("is left out when the agent's owner couldn't add it today, which doesn't hold the move up", async () => {
    world.registry = { 'own-key': { needs: 'key' }, 'signs-in': { needs: 'sign-in' }, mail: {} };
    world.lookupThrows = { broken: pluginError('corrupt-row') };
    const id = await oldAgent('gone', 'signs-in', 'own-key', 'broken', 'mail');
    await reboot();
    expect((await lists(id)).attached).toEqual(['mail']);
    expect(world.copies.map((c) => c.input['connectorId'])).toEqual(['mail']);
    expect(leftOut()).toEqual([
      'broken: connector-corrupt',
      'gone: connector-gone',
      'own-key: needs-key',
      'signs-in: needs-sign-in',
    ]);
    expect(await progress()).toBe('done');
  });

  it('is added when it needs a shared key, saved or not, as adding it by hand does', async () => {
    world.registry = { crm: { needs: 'shared-key' } };
    const id = await oldAgent('crm');
    await reboot();
    expect((await lists(id)).attached).toEqual(['crm']);
    expect(await progress()).toBe('done');
  });

  it('is left out when the agent is full', async () => {
    const id = await oldAgent('mail', 'crm');
    const full = Array.from({ length: 49 }, (_, i) => `c${i}`);
    await setList(id, 'attachments', full);
    await reboot();
    expect((await lists(id)).attached).toEqual([...full, 'crm']);
    expect(leftOut()).toEqual(['mail: attachment-cap']);
    expect(await progress()).toBe('done');
  });

  describe("is left out when it came from the owner's own skills and others use the agent by now", () => {
    const lock = 'SELECT 1 FROM agents_v1_agents WHERE agent_id = $1 FOR UPDATE';
    const shares: Array<[string, string]> = [
      ['everyone can use it', `UPDATE agents_v1_agents SET audience = 'everyone' WHERE agent_id = $1`],
      ['some people can use it', `UPDATE agents_v1_agents SET audience = 'list' WHERE agent_id = $1`],
      ['it has a second owner', `INSERT INTO agents_v1_owners (agent_id, user_id) VALUES ($1, 'noor')`],
      ['it has another owner', `UPDATE agents_v1_owners SET user_id = 'noor' WHERE agent_id = $1`],
    ];

    it.each(shares)('%s', async (_what, share) => {
      const id = await oldAgent('mail');
      world.connectors.push({ agentId: id, connectorId: 'crm', onlyForUserId: null });
      world.onMove = async () => void (await client.query(share, [id]));
      await reboot();
      // The company's skills would have brought everyone this one.
      expect((await lists(id)).attached).toEqual(['crm']);
      expect(leftOut()).toEqual(['mail: others-use-agent']);
      expect(logs('done')).toEqual([expect.objectContaining({ connectorsAdded: 1, connectorsLeftOut: 1 })]);
    });

    it.each(shares)('%s, from the very moment it is added', async (_what, share) => {
      const id = await oldAgent('mail');
      const move = gate();
      world.onMove = () => move.opened;
      await reboot({ waitMs: 20 });
      // As the sharing store does it: the agent's row is locked first.
      await commitOnceWaitedFor(async (other) => {
        await other.query(lock, [id]);
        await other.query(share, [id]);
      }, move.open);
      await soon(async () => expect(await progress()).toBe('done'));
      expect((await lists(id)).attached).toEqual([]);
      expect(leftOut()).toEqual(['mail: others-use-agent']);
    });

    it('also when it was shared before a later start', async () => {
      const id = await oldAgent('mail');
      world.lookupThrows = { mail: new Error('Secret connectors down') };
      await reboot();
      expect(await progress()).toEqual(['mail']);
      await client.query(shares[0]![1], [id]);
      world.lookupThrows = {};
      await reboot();
      expect((await lists(id)).attached).toEqual([]);
      expect(leftOut()).toEqual(['mail: others-use-agent']);
    });
  });

  it.each(['the agent', 'every agent'])('is left out when %s was deleted a moment before', async (which) => {
    const id = await oldAgent('mail');
    world.onMove = async () => {
      if (which === 'every agent') await client.query('TRUNCATE agents_v1_agents CASCADE');
      else await client.query('DELETE FROM agents_v1_agents WHERE agent_id = $1', [id]);
    };
    await reboot();
    expect(leftOut()).toEqual(['mail: agent-gone']);
    expect(await progress()).toBe('done');
  });
});

describe('it runs once', () => {
  it('and a connector removed afterwards stays removed', async () => {
    const id = await oldAgent('mail');
    await reboot();
    const h = await reboot();
    expect([world.plans, world.moves]).toEqual([[], []]);
    await removeByHand(h, id, 'mail');
    await reboot();
    expect(await lists(id)).toEqual({ attached: [], excluded: [] });
    expect(await progress()).toBe('done');
  });

  it('also on a system with nothing to move', async () => {
    await boot();
    expect([world.plans, world.moves]).toEqual([[[]], [[]]]);
    expect(await progress()).toBe('done');
    await reboot();
    expect([world.plans, world.moves]).toEqual([[], []]);
  });

  it('but not until there are skills to ask', async () => {
    const id = await oldAgent('mail');
    await reboot({ skills: false });
    expect(await progress()).toBeNull();
    await reboot();
    expect((await lists(id)).attached).toEqual(['mail']);
  });

  it('when two hosts start together, and the second one does not wait', async () => {
    const id = await oldAgent('mail');
    await closeAll();
    const move = gate();
    world.onMove = async () => {
      move.reach();
      await move.opened;
    };
    const first = boot();
    await move.reached;
    await boot();
    expect(logs('running_elsewhere')).toHaveLength(1);
    expect(await progress()).toEqual(['mail']);
    move.open();
    await first;
    expect(world.moves).toHaveLength(1);
    expect((await lists(id)).attached).toEqual(['mail']);
    expect(await progress()).toBe('done');
  });

  it('and resetting the workspace does not start it over', async () => {
    const h = await boot();
    await h.bus.fire('bootstrap:reset-cleanup', h.ctx(), {});
    await reboot();
    expect(world.plans).toEqual([]);
  });
});

describe('connectors are worked out once, before anything moves', () => {
  it('so a later agent, skill or draft adds none', async () => {
    const id = await oldAgent('crm', 'mail');
    world.lookupThrows = { crm: new Error('Secret connectors down') };
    const h = await reboot();
    expect((await lists(id)).attached).toEqual(['mail']);
    expect(await progress()).toEqual(['crm']);

    const later = await newAgent(h);
    world.connectors = [id, later].flatMap((agentId) =>
      ['crm', 'mail', 'wiki'].map((connectorId) => ({ agentId, connectorId })),
    );
    world.lookupThrows = {};
    await reboot();
    expect(world.plans).toEqual([]);
    expect((await lists(id)).attached).toEqual(['mail', 'crm']);
    expect((await lists(later)).attached).toEqual([]);
    expect(await progress()).toBe('done');
  });

  it('and the first plan counts, should two hosts make one after all', async () => {
    const id = await oldAgent('mail');
    // The lock goes with its connection, so another host can get in between.
    world.onPlan = async () => {
      await client.query(
        `INSERT INTO agents_v1_moves (name, agent_id, connector_id)
         VALUES ('shared-skills-1', NULL, NULL), ('shared-skills-1:' || $1 || ':crm', $1, 'crm')`,
        [id],
      );
    };
    await reboot();
    expect((await lists(id)).attached).toEqual(['crm']);
    expect(await progress()).toBe('done');
  });

  it("and not at all while it isn't clear who uses each agent", async () => {
    const id = await oldAgent('mail');
    // Only the read fails: start-up writes its own rows to this table first.
    await client.query('ALTER TABLE agents_v1_owners RENAME COLUMN created_at TO created');
    await reboot();
    expect([world.plans, world.moves]).toEqual([[], []]);
    expect(await progress()).toBeNull();
    await client.query('ALTER TABLE agents_v1_owners RENAME COLUMN created TO created_at');
    await reboot();
    expect(world.plans[0]![0]).toMatchObject({ usedByOthers: false });
    expect((await lists(id)).attached).toEqual(['mail']);
    expect(await progress()).toBe('done');
  });

  it('and one saved for an agent whose row nobody can read since is left out', async () => {
    const id = await oldAgent('mail');
    world.lookupThrows = { mail: new Error('Secret connectors down') };
    await reboot();
    await client.query(`UPDATE agents_v1_agents SET runner = 'nope'`);
    await reboot();
    expect(leftOut()).toEqual(['mail: agent-corrupt']);
    expect(logs('agent_skipped')).toEqual([expect.objectContaining({ agentId: id })]);
    expect(await progress()).toBe('done');
  });

  describe('and one deleted since is left out, even when there is a new one with its id', () => {
    it('after it was deleted while the move was unfinished', async () => {
      const id = await oldAgent('crm', 'mail');
      world.lookupThrows = { crm: new Error('Secret connectors down') };
      const h = await reboot();
      expect(await progress()).toEqual(['crm']);
      await deleteConnector(h, 'crm');
      expect(await progress()).toEqual([]);
      world.lookupThrows = {};
      await reboot();
      expect((await lists(id)).attached).toEqual(['mail']);
      expect(await progress()).toBe('done');
    });

    it('after a delete nobody heard of, which the next start finds before it adds anything', async () => {
      const id = await oldAgent('crm', 'mail');
      world.onMove = async () => {
        throw new Error('Secret skills down');
      };
      await reboot();
      expect(await progress()).toEqual(['crm', 'mail']);
      world.onMove = async () => {};
      // Gone when the start asks, and there again a moment later.
      world.dead.add('crm');
      await reboot();
      expect(world.lookups.map((l) => l.connectorId)).toEqual(['mail']);
      expect((await lists(id)).attached).toEqual(['mail']);
      expect(await progress()).toBe('done');
    });

    it('from the agents it was added to, and the ones it was still to be added to', async () => {
      const h0 = await boot({ skills: false });
      const agents = [await newAgent(h0), await newAgent(h0), await newAgent(h0)];
      world.connectors = agents.map((agentId) => ({ agentId, connectorId: 'crm' }));
      const move = gate();
      world.onMove = () => move.opened;
      world.onCopy = async () => void (world.copies.length === 2 && (await deleteConnector(h, 'crm')));
      const h: TestHarness = await reboot({ waitMs: 20 });
      move.open();
      await soon(async () => expect(await progress()).toBe('done'));
      for (const id of agents) expect((await lists(id)).attached).toEqual([]);
      expect(world.lookups).toHaveLength(1);
      expect(leftOut()).toEqual(['crm: removed', 'crm: removed']);
    });

    it('from an agent it is being added to at that moment', async () => {
      const id = await oldAgent('crm');
      world.lookupThrows = { crm: new Error('Secret connectors down') };
      const h = await reboot();
      let deleted: Promise<unknown> | undefined;
      // As the move does it: the agent's row is locked first, then its list and the pair change.
      await commitOnceWaitedFor(
        async (other) => {
          await other.query('SELECT 1 FROM agents_v1_agents WHERE agent_id = $1 FOR UPDATE', [id]);
          await other.query(`UPDATE agents_v1_moves SET done_at = now() WHERE agent_id = $1`, [id]);
          await other.query(`UPDATE agents_v1_agents SET connector_attachments = '["crm"]' WHERE agent_id = $1`, [id]);
        },
        () => void (deleted = deleteConnector(h, 'crm')),
      );
      await deleted;
      expect((await lists(id)).attached).toEqual([]);
    });

    it('without getting in the way of a change to an agent that has it already', async () => {
      const id = await oldAgent('crm');
      world.lookupThrows = { crm: new Error('Secret connectors down') };
      const h = await reboot();
      await setList(id, 'exclusions', ['crm']);
      let deleted: Promise<unknown> | undefined;
      await commitOnceWaitedFor(
        (other) => other.query('SELECT 1 FROM agents_v1_agents WHERE agent_id = $1 FOR UPDATE', [id]),
        () => void (deleted = deleteConnector(h, 'crm')),
        // Two that each wait for the other: Postgres would stop one of them.
        (other) => other.query(`UPDATE agents_v1_moves SET done_at = now() WHERE agent_id = $1`, [id]),
      );
      await deleted;
      expect(await lists(id)).toEqual({ attached: [], excluded: [] });
    });

    it('nor of one to an agent the move was still to give it, and somebody just did', async () => {
      const [has, gets] = await twoOldAgents('crm');
      const h = await reboot();
      await setList(has, 'attachments', ['crm']);
      const holder = new pg.Client({ connectionString });
      const change = new pg.Client({ connectionString });
      await Promise.all([holder.connect(), change.connect()]);
      const waitsFor = (blocker: pg.Client) =>
        soon(async () => {
          const { rows } = await client.query(
            'SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))',
            [(blocker as unknown as { processID: number }).processID],
          );
          expect(rows).not.toEqual([]);
        });
      try {
        // The delete starts, and waits for the agent that has it already.
        await holder.query('BEGIN');
        await holder.query('SELECT 1 FROM agents_v1_agents WHERE agent_id = $1 FOR UPDATE', [has]);
        const deleted = deleteConnector(h, 'crm');
        await waitsFor(holder);
        // Meanwhile the other agent is given it by hand, and changed again right after.
        await addByHand(h, gets, 'crm');
        await change.query('BEGIN');
        await change.query('SELECT 1 FROM agents_v1_agents WHERE agent_id = $1 FOR UPDATE', [gets]);
        await holder.query('COMMIT');
        await waitsFor(change);
        // Two that each wait for the other: Postgres would stop one of them.
        await change.query('UPDATE agents_v1_moves SET done_at = now() WHERE agent_id = $1', [gets]);
        await change.query('COMMIT');
        await deleted;
      } finally {
        await Promise.all([holder.end(), change.end()]);
      }
      expect(logLines.filter((l) => l['msg'] === 'agents_connector_detach_on_delete_failed')).toEqual([]);
      expect([await lists(has), await lists(gets)]).toEqual([
        { attached: [], excluded: [] },
        { attached: [], excluded: [] },
      ]);
    });
  });

  it("and a deleted agent's go with it", async () => {
    const id = await oldAgent('mail');
    world.lookupThrows = { mail: new Error('Secret connectors down') };
    const h = await reboot();
    expect(await progress()).toEqual(['mail']);
    await h.bus.call('agents:delete', h.ctx({ userId: 'dana' }), {
      actor: { userId: 'dana', isAdmin: false },
      agentId: id,
    });
    expect(await progress()).toEqual([]);
  });
});

describe('when something fails, the host still starts and the next start finishes', () => {
  it('asking @ax/skills for the plan: nothing has moved', async () => {
    const id = await oldAgent('mail');
    world.onPlan = async () => {
      throw new Error('Secret skills down');
    };
    const h = await reboot();
    expect(h.bus.hasService('agents:resolve')).toBe(true);
    expect(world.moves).toEqual([]);
    expect(await progress()).toBeNull();
    expect(logs('failed')).toHaveLength(1);
    world.onPlan = async () => {};
    await reboot();
    expect((await lists(id)).attached).toEqual(['mail']);
    expect(await progress()).toBe('done');
  });

  // A host that dies there leaves the same.
  it('after the plan is saved, before any skill has moved', async () => {
    const id = await oldAgent('mail');
    world.onMove = async () => {
      throw new Error('Secret skills down');
    };
    await reboot();
    expect((await lists(id)).attached).toEqual([]);
    expect(await progress()).toEqual(['mail']);
    // By now the skills would answer something else.
    world.connectors = [];
    world.onMove = async () => {};
    await reboot();
    expect([world.plans.length, world.moves.length]).toEqual([0, 1]);
    expect((await lists(id)).attached).toEqual(['mail']);
    expect(await progress()).toBe('done');
  });

  it('after the skills have moved, before any connector is added', async () => {
    const id = await oldAgent('crm', 'mail');
    const down = new Error('Secret connectors down');
    world.lookupThrows = { crm: down, mail: down };
    await reboot();
    expect(world.moves).toHaveLength(1);
    expect((await lists(id)).attached).toEqual([]);
    expect(await progress()).toEqual(['crm', 'mail']);
    world.connectors = [];
    world.lookupThrows = {};
    await reboot();
    expect((await lists(id)).attached).toEqual(['crm', 'mail']);
    expect(world.copies).toHaveLength(2);
    expect(await progress()).toBe('done');
  });

  it("one person's skill: every agent still gets its connectors", async () => {
    const id = await oldAgent('mail');
    world.failed = 1;
    await reboot();
    expect((await lists(id)).attached).toEqual(['mail']);
    expect(await progress()).toEqual([]);
    world.failed = 0;
    await reboot();
    expect(world.copies).toEqual([]);
    expect(await progress()).toBe('done');
  });

  it('one connector: the next start does only that one, and what a person removed stays removed', async () => {
    const id = await oldAgent('bank', 'crm', 'mail', 'wiki');
    world.registry['bank'] = {};
    await setList(id, 'attachments', ['wiki']);
    const down = new Error('Secret connectors down');
    world.lookupThrows = { bank: down, crm: down };
    const h = await reboot();
    expect((await lists(id)).attached).toEqual(['wiki', 'mail']);

    await removeByHand(h, id, 'mail'); // added by the move
    await removeByHand(h, id, 'wiki'); // there before it
    await addByHand(h, id, 'bank'); // added by a person who missed it,
    await removeByHand(h, id, 'bank'); // and changed their mind
    world.lookupThrows = {};
    await reboot();
    expect(world.lookups).toEqual([{ userId: 'dana', connectorId: 'crm' }]);
    expect((await lists(id)).attached).toEqual(['crm']);
    expect(await progress()).toBe('done');
  });

  it('the copy of its settings: it is not added without them', async () => {
    const id = await oldAgent('crm', 'mail');
    world.copyThrows.add('mail');
    await reboot();
    expect((await lists(id)).attached).toEqual(['crm']);
    expect(await progress()).toEqual(['mail']);
    world.copyThrows.clear();
    await reboot();
    expect((await lists(id)).attached).toEqual(['crm', 'mail']);
    expect(await progress()).toBe('done');
  });

  it('or on the same start a little later', async () => {
    const id = await oldAgent('mail');
    world.failed = 1;
    world.onMove = async () => void (world.failed = world.moves.length < 3 ? 1 : 0);
    await reboot({ retryMs: 10 });
    await soon(async () => expect(await progress()).toBe('done'));
    expect(world.moves).toHaveLength(3);
    expect((await lists(id)).attached).toEqual(['mail']);
  });

  it('or not, after five more tries', async () => {
    world.failed = 1;
    await boot({ retryMs: 10 });
    await soon(() => expect(logs('given_up')).toHaveLength(1));
    expect(world.moves).toHaveLength(6);
    expect(await progress()).toEqual([]);
  });

  it('logging ids and codes, never a name or a message', async () => {
    const id = await oldAgent('crm', 'gone', 'mail');
    await client.query(`UPDATE agents_v1_agents SET display_name = 'Secret name'`);
    world.lookupThrows = { crm: new Error('Secret connectors down') };
    world.copyThrows.add('mail');
    await reboot();
    world.onMove = async () => {
      throw new Error('Secret skills down');
    };
    await reboot();
    const mine = logLines.filter((l) => String(l['msg']).startsWith('agents_shared_skills_move_'));
    expect(mine.length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(mine)).not.toContain('Secret');
    expect(logs('failed')[0]).toMatchObject({ agentId: id, connectorId: 'crm' });
  });
});

describe('a move that takes long', () => {
  it('lets the host start after a while and finishes behind it, still the only one', async () => {
    const id = await oldAgent('mail');
    const move = gate();
    world.onMove = () => move.opened;
    const h = await reboot({ waitMs: 50 });
    expect(h.bus.hasService('agents:resolve')).toBe(true);
    expect(logs('continues')).toHaveLength(1);
    await moveUnderWay();
    expect(await progress()).toEqual(['mail']);

    await boot();
    expect(logs('running_elsewhere')).toHaveLength(1);
    expect(world.moves).toHaveLength(1);

    move.open();
    await soon(async () => expect(await progress()).toBe('done'));
    expect((await lists(id)).attached).toEqual(['mail']);
  });

  it('stops when the host does, and the next start picks it up', async () => {
    const id = await oldAgent('mail');
    let finishedItsWrite = false;
    world.onMove = async (signal) => {
      await new Promise<void>((stopped) => signal.addEventListener('abort', () => stopped()));
      // The write it was in the middle of still needs the database.
      await new Promise((r) => setTimeout(r, 100));
      await h.bus.call('agents:list-ids', h.ctx(), {});
      finishedItsWrite = true;
    };
    const h: TestHarness = await reboot({ waitMs: 50 });
    // `onMove` would miss a stop that came first.
    await moveUnderWay();
    const errors: unknown[] = [];
    const started = Date.now();
    await h.close({ onError: (...e: unknown[]) => errors.push(e) });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(errors).toEqual([]);
    expect(finishedItsWrite).toBe(true);
    expect(logs('failed')).toEqual([]);
    expect(await progress()).toEqual(['mail']);
    expect((await lists(id)).attached).toEqual([]);

    world.onMove = async () => {};
    await reboot();
    expect((await lists(id)).attached).toEqual(['mail']);
    expect(await progress()).toBe('done');
  });

  it('is not tried again by a host that has stopped', async () => {
    world.failed = 1;
    const h = await boot({ retryMs: 50 });
    await h.close();
    await new Promise((r) => setTimeout(r, 150));
    expect(world.moves).toHaveLength(1);
  });
});
