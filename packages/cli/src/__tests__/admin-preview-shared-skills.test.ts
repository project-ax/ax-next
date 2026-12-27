import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import {
  createTestHarness,
  mockBlobStoreServices,
  startTestContainer,
  stopPostgresContainer,
  type TestHarness,
} from '@ax/test-harness';
import { createAgentsPlugin, type CreateOutput } from '@ax/agents';
import { createConnectorsPlugin } from '@ax/connectors';
import { createCredentialsPlugin } from '@ax/credentials';
import { createCredentialsStoreDbPlugin } from '@ax/credentials-store-db';
import { createDatabasePostgresPlugin } from '@ax/database-postgres';
import { createSkillsPlugin } from '@ax/skills';
import { createStoragePostgresPlugin } from '@ax/storage-postgres';
import { runAdminCommand } from '../commands/admin.js';

/**
 * `ax-next admin preview-shared-skills`, on real Postgres and against the real
 * move: what it lists is compared with what the plugins then do. Every test gets
 * its own copy of one database, filled as an older release left it.
 */

let container: StartedPostgreSqlContainer;
let server: pg.Client;
let savedKey: string | undefined;
let copies = 0;
const clients: pg.Client[] = [];
const harnesses: TestHarness[] = [];
const files = mockBlobStoreServices();
/** Agent ids by the name they are seeded with. */
const agents: Record<string, string> = {};

/** In the order of code. A database can sort them as words, where `-` and `_` count last: mail2, maila, mail-in, mail_out. */
const SORTED_EITHER_WAY = ['mail-in', 'mail2', 'mail_out', 'maila'];

/** Undoes what the release with the move adds to these tables. */
const BEFORE_THE_RELEASE = `
  DROP TABLE agents_v1_moves, skills_v1_offers, skills_v1_share_requests;
  ALTER TABLE skills_v1_user_skills DROP COLUMN renamed_from;
  ALTER TABLE skills_v1_skills DROP COLUMN author_user_id, DROP COLUMN author_skill_id;
`;

beforeAll(async () => {
  savedKey = process.env.AX_CREDENTIALS_KEY;
  process.env.AX_CREDENTIALS_KEY = '42'.repeat(32);
  container = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine'));
  server = new pg.Client({ connectionString: container.getConnectionUri() });
  await server.connect();
  await server.query('CREATE DATABASE seeded');
  await seed();
  await closeAll();
}, 120_000);

afterEach(closeAll);

afterAll(async () => {
  await server?.end();
  if (container) await stopPostgresContainer(container);
  if (savedKey === undefined) delete process.env.AX_CREDENTIALS_KEY;
  else process.env.AX_CREDENTIALS_KEY = savedKey;
});

async function closeAll(): Promise<void> {
  while (harnesses.length > 0) await harnesses.pop()!.close({ onError: () => {} });
  while (clients.length > 0) await clients.pop()!.end();
}

const urlOf = (database: string): string => {
  const url = new URL(container.getConnectionUri());
  url.pathname = `/${database}`;
  return url.toString();
};

async function connect(url: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  clients.push(client);
  return client;
}

/** A copy of the seeded database, changed by `change`, and a connection to it. */
async function copy(
  change: (client: pg.Client) => Promise<unknown> = async () => {},
): Promise<{ url: string; client: pg.Client }> {
  const name = `copy_${++copies}`;
  await server.query(`CREATE DATABASE ${name} TEMPLATE seeded`);
  const url = urlOf(name);
  const client = await connect(url);
  await change(client);
  return { url, client };
}

/** The plugins the move goes through, for real. Starting them runs it. */
async function boot(connectionString: string): Promise<TestHarness> {
  const h = await createTestHarness({
    services: {
      ...files,
      'http:register-route': async () => ({ unregister: () => {} }),
      'auth:require-user': async () => {
        throw new Error('not used');
      },
      'auth:get-user': async (_ctx: unknown, { userId }: { userId: string }) => ({ id: userId, isAdmin: true }),
      'teams:is-member': async () => ({ member: true, role: 'admin' }),
    } as never,
    plugins: [
      createDatabasePostgresPlugin({ connectionString }),
      createStoragePostgresPlugin(),
      createCredentialsStoreDbPlugin(),
      createCredentialsPlugin(),
      createConnectorsPlugin(),
      createSkillsPlugin(),
      createAgentsPlugin(),
    ],
  });
  harnesses.push(h);
  return h;
}

/** Dana's and Bo's agents, skills and drafts, with something for every reason there is. */
async function seed(): Promise<void> {
  const url = urlOf('seeded');
  const h = await boot(url);
  const client = await connect(url);

  const connector = (id: string, keyMode: string, credentials: unknown[] = []) =>
    h.bus.call('connectors:upsert', h.ctx({ userId: 'dana' }), {
      userId: 'dana',
      connectorId: id,
      name: id,
      keyMode,
      capabilities: {
        allowedHosts: [],
        credentials,
        mcpServers: [
          { name: id, transport: 'http', url: `https://mcp.example.com/${id}`, allowedHosts: [], credentials: [] },
        ],
        packages: { npm: [], pypi: [] },
        services: [],
      },
    });
  for (const id of ['open', 'wiki', 'mail', 'taken-off', 'broken-row', ...SORTED_EITHER_WAY]) await connector(id, 'personal');
  await connector('own-key', 'personal', [{ slot: 'TOKEN', kind: 'api-key' }]);
  await connector('shared-key', 'workspace', [{ slot: 'TOKEN', kind: 'api-key' }]);
  await connector('sign-in', 'personal', [{ slot: 'TOKEN', kind: 'oauth', server: 'sign-in' }]);
  await client.query(`UPDATE connectors_v1_connectors SET capabilities = '"x"' WHERE connector_id = 'broken-row'`);

  const agent = async (name: string, userId = 'dana', teamId?: string): Promise<string> => {
    const { agent } = await h.bus.call<unknown, CreateOutput>('agents:create', h.ctx({ userId }), {
      actor: { userId, isAdmin: true },
      input: {
        displayName: name,
        allowedTools: [],
        mcpConfigIds: [],
        model: 'anthropic/claude-opus-4-7',
        visibility: teamId === undefined ? 'personal' : 'team',
        ...(teamId === undefined ? {} : { teamId }),
      },
    });
    agents[name] = agent.id;
    return agent.id;
  };
  await agent('Fern');
  await agent('Everyones');
  await agent('Team', 'dana', 'sales');
  await agent('Full');
  await agent('Plain', 'bo');
  await agent('Unreadable');
  const set = (name: string, column: string, value: unknown) =>
    client.query(`UPDATE agents_v1_agents SET ${column} = $2 WHERE agent_id = $1`, [agents[name], value]);
  await set('Fern', 'connector_attachments', '["mail"]');
  await set('Fern', 'connector_exclusions', '["taken-off"]');
  await set('Everyones', 'audience', 'everyone');
  await set('Full', 'connector_attachments', JSON.stringify(Array.from({ length: 49 }, (_, i) => `c-${i}`)));
  await set('Unreadable', 'connector_attachments', '"Secret row"');

  const manifest = (id: string, connectors: string[], title?: string) =>
    [
      `name: ${id}`,
      ...(title === undefined ? [] : [`title: ${title}`]),
      'description: Secret description',
      'version: 1',
      `connectors: [${connectors.join(', ')}]`,
      '',
    ].join('\n');
  const company = (id: string, connectors: string[], onByDefault = false) =>
    client.query(
      `INSERT INTO skills_v1_skills (skill_id, description, manifest_yaml, body_md, version, default_attached)
       VALUES ($1, 'Secret description', $2, 'Secret body', 1, $3)`,
      [id, manifest(id, connectors), onByDefault],
    );
  const personal = (owner: string, id: string, text: string, onByDefault = false) =>
    client.query(
      `INSERT INTO skills_v1_user_skills
         (owner_user_id, skill_id, description, manifest_yaml, body_md, version, default_attached)
       VALUES ($1, $2, 'Secret description', $3, 'Secret body', 1, $4)`,
      [owner, id, text, onByDefault],
    );
  const draft = (owner: string, name: string, id: string, text: string, body = 'Secret body') =>
    client.query(
      `INSERT INTO skills_v1_authored
         (owner_user_id, agent_id, skill_id, description, manifest_yaml, body_md, origin, status)
       VALUES ($1, $2, $3, 'Secret description', $4, $5, 'authored', 'active')`,
      [owner, agents[name], id, text, body],
    );
  await company('triage', ['open', 'own-key', 'sign-in', 'never-was', 'broken-row', 'mail', 'taken-off'], true);
  await company('clear', []); // a command of the runtime's own
  await client.query(
    `INSERT INTO skills_v1_user_attachments (owner_user_id, agent_id, skill_id) VALUES ('bo', $1, 'theirs')`,
    [agents.Fern],
  );
  await personal('bo', 'theirs', manifest('theirs', ['bos-own']));
  await personal('dana', 'report', manifest('report', ['shared-key']), true);
  await personal('dana', 'compact', 'Secret: [unreadable');
  await draft('dana', 'Fern', 'notes', manifest('notes', ['shared-key', 'open']));
  await draft('dana', 'Fern', 'calls', manifest('calls', ['wiki']));
  await draft('dana', 'Everyones', 'notes', manifest('notes', ['wiki']), 'Secret other body');
  await draft('dana', 'Everyones', 'report', manifest('report', ['shared-key']));
  await draft('dana', 'Everyones', 'spoiled', 'Secret: [unreadable');
  await draft('dana', 'Everyones', 'stopped', 'Secret: [unreadable');
  await client.query("UPDATE skills_v1_authored SET status = 'quarantined' WHERE skill_id = 'stopped'");
}

interface Run {
  code: number;
  out: string;
  err: string;
}

async function preview(url: string | undefined, ...argv: string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runAdminCommand({
    argv: ['preview-shared-skills', ...argv],
    env: url === undefined ? {} : { DATABASE_URL: url },
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

/** Everything in every table, and the schema, down to the last row. */
async function contents(client: pg.Client): Promise<string> {
  const { rows } = await client.query<{ t: string }>(
    `SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`,
  );
  const tables: Record<string, unknown> = {
    columns: (
      await client.query(
        `SELECT table_name, column_name, data_type FROM information_schema.columns
         WHERE table_schema = 'public' ORDER BY 1, 2`,
      )
    ).rows,
  };
  for (const { t } of rows) {
    tables[t] = (await client.query(`SELECT to_jsonb(x)::text AS row FROM "${t}" x ORDER BY 1`)).rows;
  }
  return JSON.stringify(tables);
}

/** What the list says will happen, as `release` below reads it from the log and the tables. */
function listed(out: string) {
  const said = {
    adds: [] as string[],
    fromDraft: [] as string[],
    leavesOut: [] as string[],
    unreadable: [] as string[],
    newSkills: [] as string[],
    draftsMoved: [] as string[],
    skipped: [] as string[],
  };
  const patterns: Array<[RegExp, (m: RegExpExecArray) => void]> = [
    [/^\S.* \((agt_[^,)]+), /, (m) => (agent = m[1]!)],
    [
      /^ {2}adds {8}(\S+)( {2}only a draft names it)?$/,
      (m) => {
        said.adds.push(`${agent} ${m[1]}`);
        if (m[2] !== undefined) said.fromDraft.push(`${agent} ${m[1]}`);
      },
    ],
    [/^ {2}leaves out {2}(\S+) {2}\((\S+)\)$/, (m) => said.leavesOut.push(`${agent} ${m[1]}: ${m[2]}`)],
    [/^ {2}(agt_\S+)$/, (m) => said.unreadable.push(m[1]!)],
    [
      /^ {2}(\S+): (\S+) of agent (\S+) (becomes|is the same as) their (\S+)$/,
      (m) => {
        said.draftsMoved.push(`${m[1]} ${m[2]} ${m[3]}`);
        if (m[4] === 'becomes') said.newSkills.push(`${m[1]} ${m[5]}`);
      },
    ],
    [/^ {2}(\S.*): (\S+) gets the id (\S+), /, (m) => said.newSkills.push(`${m[1]} ${m[3]}`)],
    [/^ {2}(\S+): (\S+)(?: of agent \S+)? can't be read, .* {2}\((\S+)\)$/, (m) => said.skipped.push(`${m[1]} ${m[2]} ${m[3]}`)],
  ];
  let agent = '';
  for (const line of out.split('\n')) {
    for (const [pattern, take] of patterns) {
      const m = pattern.exec(line);
      if (m !== null) take(m);
    }
  }
  for (const list of Object.values(said)) list.sort();
  return said;
}

const connectorsOn = async (client: pg.Client): Promise<string[]> => {
  const { rows } = await client.query<{ id: string; ids: unknown }>(
    'SELECT agent_id AS id, connector_attachments AS ids FROM agents_v1_agents',
  );
  return rows.flatMap(({ id, ids }) => (Array.isArray(ids) ? ids.map((c) => `${id} ${c}`) : [])).sort();
};

const skillsOf = async (client: pg.Client): Promise<string[]> => {
  const { rows } = await client.query<{ s: string }>(
    `SELECT owner_user_id || ' ' || skill_id AS s FROM skills_v1_user_skills
     UNION ALL SELECT 'the company ' || skill_id FROM skills_v1_skills`,
  );
  return rows.map((r) => r.s).sort();
};

/** Start the release on this database, and answer what it did and logged. */
async function release(url: string, client: pg.Client) {
  const before = { connectors: await connectorsOn(client), skills: await skillsOf(client) };
  const log: Array<Record<string, string>> = [];
  const original = process.stdout.write.bind(process.stdout);
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
    const text = String(chunk);
    if (!text.startsWith('{')) return (original as (...a: unknown[]) => boolean)(chunk, ...rest);
    for (const line of text.trim().split('\n')) log.push(JSON.parse(line) as Record<string, string>);
    return true;
  }) as never);
  try {
    await boot(url);
  } finally {
    spy.mockRestore();
  }
  const logged = (msg: string) => log.filter((l) => l.msg === msg);
  const isNew = (old: string[]) => (x: string) => !old.includes(x);
  const adds = (await connectorsOn(client)).filter(isNew(before.connectors));
  expect(logged('agents_shared_skills_move_done')).toHaveLength(1);
  return {
    adds,
    fromDraft: logged('agents_shared_skills_move_planned')
      .filter((l) => l.onlyFromDraft)
      .map((l) => `${l.agentId} ${l.connectorId}`)
      .filter((x) => adds.includes(x))
      .sort(),
    leavesOut: logged('agents_shared_skills_move_left_out')
      .map((l) => `${l.agentId} ${l.connectorId}: ${l.reason}`)
      .sort(),
    unreadable: logged('agents_shared_skills_move_agent_skipped').map((l) => l.agentId),
    newSkills: (await skillsOf(client)).filter(isNew(before.skills)),
    draftsMoved: (
      await client.query<{ s: string }>(
        `SELECT owner_user_id || ' ' || skill_id || ' ' || agent_id AS s
         FROM skills_v1_authored WHERE status = 'adopted'`,
      )
    ).rows
      .map((r) => r.s)
      .sort(),
    skipped: logged('skills_move_skipped')
      .map((l) => `${l.ownerUserId} ${l.skillId} ${l.code}`)
      .sort(),
  };
}

describe('ax-next admin preview-shared-skills', () => {
  it('lists, on a database as it is before the release, exactly what its first start then does', async () => {
    const { url, client } = await copy((c) => c.query(BEFORE_THE_RELEASE));
    const before = await contents(client);

    const { code, out, err } = await preview(url);

    expect(err).toBe('');
    expect(code).toBe(0);
    expect(out).toContain("No release with this move has started on this database yet. Its first start does what's below.");
    expect(await contents(client)).toBe(before);

    const did = await release(url, client);
    expect(listed(out)).toEqual(did);

    // Which is worth something only with something of every kind to compare.
    const { Fern, Everyones, Team, Full, Plain, Unreadable } = agents;
    expect(did.adds).toEqual(
      [
        ...[`${Fern} open`, `${Fern} shared-key`, `${Fern} wiki`],
        ...[Everyones, Team, Plain].flatMap((a) => [`${a} open`, `${a} mail`, `${a} taken-off`]),
        `${Full} mail`,
      ].sort(),
    );
    expect(did.fromDraft).toEqual([`${Fern} wiki`]);
    expect([...new Set(did.leavesOut.map((l) => l.split(': ')[1]))].sort()).toEqual([
      'another-person',
      'attachment-cap',
      'connector-corrupt',
      'connector-gone',
      'excluded',
      'needs-key',
      'needs-sign-in',
      'others-use-agent',
    ]);
    expect(did.unreadable).toEqual([Unreadable]);
    expect(did.newSkills).toEqual(['dana calls', 'dana notes', 'dana notes-everyones', 'the company clear-2']);
    expect(did.draftsMoved).toEqual(
      [`dana calls ${Fern}`, `dana notes ${Fern}`, `dana notes ${Everyones}`, `dana report ${Everyones}`].sort(),
    );
    expect(did.skipped).toEqual(['dana compact invalid-yaml', 'dana spoiled invalid-yaml']);
  });

  it('names the same connectors as left out when an agent has too many, however the database sorts', async () => {
    const { url, client } = await copy(async (c) => {
      await c.query('DELETE FROM agents_v1_moves');
      await c.query('ALTER TABLE agents_v1_moves ALTER COLUMN name TYPE text COLLATE "en-US-x-icu"');
      await c.query(`UPDATE skills_v1_skills SET manifest_yaml = $1 WHERE skill_id = 'triage'`, [
        `name: triage\ndescription: Secret description\nversion: 1\nconnectors: [${SORTED_EITHER_WAY.join(', ')}]\n`,
      ]);
      await c.query('UPDATE agents_v1_agents SET connector_attachments = $2 WHERE agent_id = $1', [
        agents.Full,
        JSON.stringify(Array.from({ length: 48 }, (_, i) => `c-${i}`)),
      ]);
    });
    const { out } = await preview(url);
    const did = await release(url, client);
    expect(listed(out)).toEqual(did);
    expect(did.leavesOut.filter((l) => l.startsWith(agents.Full!))).toEqual(
      ['mail_out', 'maila', 'shared-key'].map((c) => `${agents.Full} ${c}: attachment-cap`),
    );
  });

  it('says what every reason means, and nothing of what a skill says', async () => {
    const { url } = await copy(async (client) => {
      await client.query('DELETE FROM agents_v1_moves');
      // Something a terminal would act on.
      await client.query("UPDATE skills_v1_authored SET skill_id = E'sp\\u001b\\u202eoiled' WHERE skill_id = 'spoiled'");
    });
    const { out } = await preview(url);
    expect(out).toContain('A release with this move has started on this database, but the move hasn\'t begun.');
    for (const reason of new Set(listed(out).leavesOut.map((l) => l.split(': ')[1]!))) {
      expect(out).toMatch(new RegExp(`^  ${reason}: (?!see the move)`, 'm'));
    }
    expect(out).toContain("THESE AGENTS CAN'T BE READ.");
    expect(out).toContain('dana: spoiled of agent');
    expect(out).toContain('Stopped by the safety check, and left behind: 1.');
    expect(out).toContain(`Plain (${agents.Plain}, owner bo)`);
    expect(out).toContain(`Team (${agents.Team}, a team's)`);
    expect(out).not.toContain('Secret');
  });

  it('says so when the move has happened, or has begun', async () => {
    const { url, client } = await copy();
    const done = await preview(url);
    expect(done.code).toBe(0);
    expect(done.out).toContain('The move has already happened on this database.');
    expect(done.out).not.toContain('CONNECTORS');

    await client.query('UPDATE agents_v1_moves SET done_at = NULL');
    const begun = await preview(url);
    expect(begun.code).toBe(0);
    expect(begun.out).toContain("The move has begun on this database and isn't finished.");
    expect(begun.out).not.toContain('CONNECTORS');
  });

  it('needs nothing but the right to read', async () => {
    const { url } = await copy(async (client) => {
      await client.query(BEFORE_THE_RELEASE);
      await client.query("CREATE ROLE looker LOGIN PASSWORD 'looks'");
      await client.query('GRANT SELECT ON ALL TABLES IN SCHEMA public TO looker');
    });
    const asLooker = new URL(url);
    asLooker.username = 'looker';
    asLooker.password = 'looks';
    const looked = await preview(asLooker.toString());
    expect(looked).toMatchObject({ code: 0, err: '' });
    expect(looked.out).toBe((await preview(url)).out);
  });

  it('is refused by the database if it ever writes', async () => {
    // Reading who owns an agent now writes a row, as a careless change could.
    const { url, client } = await copy(async (client) => {
      await client.query('DELETE FROM agents_v1_moves');
      await client.query(`
        CREATE TABLE written (n int);
        CREATE FUNCTION write_one() RETURNS int LANGUAGE sql AS 'INSERT INTO written VALUES (1) RETURNING n';
        ALTER TABLE agents_v1_owners RENAME TO owners_kept;
        CREATE VIEW agents_v1_owners AS SELECT * FROM owners_kept WHERE write_one() = 1;
      `);
    });
    const { code, out, err } = await preview(url);
    expect(code).toBe(1);
    expect(out).toBe('');
    expect(err).toContain("it couldn't read the database (25006). Nothing was changed.");
    expect((await client.query('SELECT * FROM written')).rows).toEqual([]);
  });

  it("says so when the database isn't AX's", async () => {
    await server.query('CREATE DATABASE empty');
    const { code, err } = await preview(urlOf('empty'));
    expect(code).toBe(1);
    expect(err).toContain("Is this AX's database?");
  });

  it('never prints the connection string', async () => {
    for (const url of ['postgres://ax:Secret@127.0.0.1:1/ax', 'postgres://ax:Secret@[/ax']) {
      const { code, out, err } = await preview(url);
      expect(code).toBe(1);
      expect(err).toContain("it couldn't read the database");
      expect(out + err).not.toMatch(/Secret|127\.0\.0\.1/);
    }
  });

  it('takes the database from the environment alone', async () => {
    for (const url of [undefined, ' ']) {
      const { code, err } = await preview(url);
      expect(code).toBe(2);
      expect(err).toContain('DATABASE_URL is unset');
    }
    const { code, err } = await preview(urlOf('seeded'), 'postgres://elsewhere');
    expect(code).toBe(2);
    expect(err).toContain('usage: ax-next admin preview-shared-skills');
    const help = await preview(undefined, '--help');
    expect(help).toMatchObject({ code: 0, out: expect.stringContaining('It only reads.') });
  });
});
