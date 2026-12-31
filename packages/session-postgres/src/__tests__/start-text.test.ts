import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import type { Logger } from '@ax/core';
import { createTestHarness, startTestContainer, stopPostgresContainer } from '@ax/test-harness';
import { runSessionMigration, type SessionDatabase } from '../migrations.js';
import { createSessionPostgresPlugin } from '../plugin.js';
import { createSessionStore, type AgentConfig, type SessionStore } from '../store.js';

// ---------------------------------------------------------------------------
// The text an agent is given when a session starts holds its memory. It is
// stored with the session, and a memory that someone forgets must not live on
// there: `session_postgres_v2_session_agent` keeps its rows until the agent is
// deleted. So that text is emptied after 7 days. All data here is made up.
// ---------------------------------------------------------------------------

const WORDS = 'lives_in: Quillfern';
const CONFIG: AgentConfig = {
  displayName: 'Sorrel',
  systemPromptAugment: `# Memory\n\n- ${WORDS}`,
  systemPromptBootstrapAugment: `Rules.\n- ${WORDS}`,
  allowedTools: ['file.read', 'web.search'],
  disallowedTools: ['shell'],
  mcpConfigIds: ['mcp-1'],
  model: 'anthropic/claude-sonnet-4-7',
  runner: 'claude-sdk',
  identity: { identity: 'Sorrel', soul: 'Calm, ünhurried', instructions: 'Be "brief".', bootstrapMode: false },
};
const { systemPromptBootstrapAugment: _gone, ...REST } = CONFIG;
const EMPTIED = { ...REST, systemPromptAugment: '' };

const FIRST_RUN = 3 * 60_000;
const DAY = 24 * 60 * 60 * 1000;

let container: StartedPostgreSqlContainer;
let connectionString: string;
/** The tests' own connection, beside the plugin's. */
let client: pg.Client;
let db: Kysely<SessionDatabase>;
let store: SessionStore;

beforeAll(async () => {
  container = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine'));
  connectionString = container.getConnectionUri();
});
afterAll(async () => {
  if (container) await stopPostgresContainer(container);
});

beforeEach(async () => {
  client = new pg.Client({ connectionString });
  await client.connect();
  db = new Kysely<SessionDatabase>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString }) }) });
  await runSessionMigration(db);
  store = createSessionStore(db);
});
afterEach(async () => {
  // In this order: a spy on a fake timer puts the fake one back.
  vi.restoreAllMocks();
  vi.useRealTimers();
  await db.destroy();
  await client.query('ROLLBACK');
  await client.query('DROP TABLE IF EXISTS session_postgres_v2_session_agent, session_postgres_v1_inbox, session_postgres_v1_sessions');
  await client.query('DROP FUNCTION IF EXISTS session_postgres_test_refuse_update()');
  await client.end();
});

async function session(sessionId: string, daysOld: number, agentConfig: AgentConfig = CONFIG): Promise<void> {
  await store.create(sessionId, '/tmp/ws', {
    userId: 'u-1',
    agentId: 'agent-A',
    agentConfig,
    conversationId: 'conv-1',
    source: 'routine',
    audience: 'shared',
  });
  await client.query(
    `UPDATE session_postgres_v2_session_agent SET created_at = NOW() - $2 * INTERVAL '1 day' WHERE session_id = $1`,
    [sessionId, daysOld],
  );
}

/** Many sessions of 8 days, each with the words. */
async function sessions(count: number): Promise<void> {
  await client.query(
    `INSERT INTO session_postgres_v2_session_agent (session_id, user_id, agent_id, agent_config_json, created_at)
     SELECT 's-' || n, 'u-1', 'agent-A', $1::jsonb, NOW() - INTERVAL '8 days' FROM generate_series(1, $2::int) n`,
    [JSON.stringify(CONFIG), count],
  );
}

/** Every column as the database writes it, and `xmin`, which changes with every write to the row. */
async function stored(sessionId: string): Promise<{ config: AgentConfig; rest: unknown; written: string }> {
  const { rows } = await client.query(
    `SELECT xmin::text AS written, agent_config_json AS config,
            (to_jsonb(a) - 'agent_config_json')::text AS owner,
            (SELECT to_jsonb(s)::text FROM session_postgres_v1_sessions s WHERE s.session_id = a.session_id) AS session,
            (agent_config_json - 'systemPromptAugment' - 'systemPromptBootstrapAugment')::text AS others
       FROM session_postgres_v2_session_agent a WHERE session_id = $1`,
    [sessionId],
  );
  const { written, config, ...rest } = rows[0];
  return { config, rest, written };
}

async function withWords(): Promise<number> {
  const { rows } = await client.query(
    `SELECT COUNT(*)::int AS n FROM session_postgres_v2_session_agent WHERE agent_config_json::text LIKE '%Quillfern%'`,
  );
  return rows[0].n;
}

describe('emptyStartTexts', () => {
  it('empties the text in rows older than 7 days, ended or not, and changes nothing else', async () => {
    await session('running', 8);
    await session('ended', 8);
    await store.terminate('ended');
    await session('recent', 6);
    const before = { running: await stored('running'), ended: await stored('ended'), recent: await stored('recent') };

    expect(await store.emptyStartTexts()).toBe(2);

    for (const id of ['running', 'ended'] as const) {
      const after = await stored(id);
      expect(after.config).toEqual(EMPTIED);
      expect(after.rest).toEqual(before[id].rest);
    }
    expect(await stored('recent')).toEqual(before.recent);
  });

  it('touches no row that has none, and changes nothing the second time', async () => {
    const { systemPromptBootstrapAugment: _absent, ...older } = { ...CONFIG, systemPromptAugment: '' };
    await session('none', 8, older);
    await session('both-empty', 8, { ...CONFIG, systemPromptAugment: '', systemPromptBootstrapAugment: '' });
    await session('first-only', 8, { ...older, systemPromptAugment: WORDS });
    await session('second-only', 8, { ...CONFIG, systemPromptAugment: '' });
    const untouched = [await stored('none'), await stored('both-empty')];

    expect(await store.emptyStartTexts()).toBe(2);

    expect([await stored('none'), await stored('both-empty')]).toEqual(untouched);
    for (const id of ['first-only', 'second-only']) expect((await stored(id)).config).toEqual(EMPTIED);
    const after = [await stored('first-only'), await stored('second-only')];
    expect(await store.emptyStartTexts()).toBe(0);
    expect([await stored('first-only'), await stored('second-only')]).toEqual(after);
  });

  it('goes 500 rows at a time, and stops between two when told to', async () => {
    await sessions(1_100);
    let asked = 0;
    expect(await store.emptyStartTexts(() => (asked += 1) > 1)).toBe(500);
    expect(await withWords()).toBe(600);

    expect(await store.emptyStartTexts()).toBe(600);
    expect(await withWords()).toBe(0);
  });

  it('waits for no row another transaction holds, and takes it the next time', async () => {
    // Deleting an agent locks its rows in an order of its own. Two that wait for each other would end one of them.
    await sessions(3);
    await client.query('BEGIN');
    await client.query(`SELECT 1 FROM session_postgres_v2_session_agent WHERE session_id = 's-2' FOR UPDATE`);
    expect(await store.emptyStartTexts()).toBe(2);
    await client.query('COMMIT');
    expect(await store.emptyStartTexts()).toBe(1);
  });
});

describe('the plugin empties them by itself', () => {
  interface Line {
    level: string;
    msg: string;
    bindings: Record<string, unknown> | undefined;
  }

  async function boot(config: { poolMax?: number } = {}) {
    // Only the timers. The database is real, and so is the time it takes.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const set = [vi.spyOn(globalThis, 'setTimeout'), vi.spyOn(globalThis, 'setInterval')];
    /** The timer that was set for this long. */
    const timer = (ms: number): NodeJS.Timeout | undefined =>
      set.flatMap((spy) => spy.mock.results.filter((_, i) => spy.mock.calls[i]![1] === ms))[0]?.value as never;
    const lines: Line[] = [];
    const at = (level: string) => (msg: string, bindings?: Record<string, unknown>) => {
      lines.push({ level, msg, bindings });
    };
    const logger: Logger = { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error'), child: () => logger };
    const h = await createTestHarness({ plugins: [createSessionPostgresPlugin({ connectionString, logger, ...config })] });
    let closed = false;
    const close = async (): Promise<void> => {
      if (closed) return;
      closed = true;
      await h.close({ onError: (err) => { throw err; } });
    };
    harness = close;
    return { h, lines, close, timer };
  }
  let harness: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await client.query('ROLLBACK');
    await harness?.();
    harness = undefined;
  });

  /** A real wait, while the plugin's timers stand still. */
  const until = async (done: () => boolean | Promise<boolean>): Promise<void> => {
    for (let i = 0; !(await done()); i += 1) {
      if (i > 1_000) throw new Error('waited too long');
      await new Promise((resolve) => setImmediate(resolve));
      await client.query('SELECT pg_sleep(0.005)');
    }
  };
  /** The plugin's statements that wait for a lock on a table. On another connection: a transaction sees one snapshot of this. */
  const waiting = async (): Promise<number> => {
    const { rows } = await sql<{ n: number }>`
      SELECT COUNT(*)::int AS n FROM pg_stat_activity
       WHERE wait_event_type = 'Lock' AND query LIKE '%session_postgres_v%'`.execute(db);
    return rows[0]!.n;
  };
  const lockTable = async (): Promise<void> => {
    await client.query('BEGIN');
    await client.query('LOCK TABLE session_postgres_v2_session_agent IN ACCESS EXCLUSIVE MODE');
  };

  it('soon after it starts, then every day, and the session still answers', async () => {
    await session('old', 8);
    const { h, lines } = await boot();
    expect(await withWords()).toBe(1);

    await vi.advanceTimersByTimeAsync(FIRST_RUN);
    await until(() => lines.length > 0);
    expect(await withWords()).toBe(0);

    const answer = await h.bus.call('session:get-config', h.ctx({ sessionId: 'old' }), {});
    expect(answer).toEqual({ userId: 'u-1', agentId: 'agent-A', agentConfig: EMPTIED, conversationId: 'conv-1' });

    await session('next', 8);
    await vi.advanceTimersByTimeAsync(DAY - 1);
    expect(await withWords()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await until(() => lines.length > 1);
    expect(await withWords()).toBe(0);
    expect(lines).toEqual(
      [1, 1].map((sessions) => ({ level: 'info', msg: 'session_postgres_start_texts_emptied', bindings: { sessions } })),
    );
  });

  it('logs a failure without any of the text, and tries again the next day', async () => {
    await session('old', 8);
    const { lines } = await boot();
    await client.query(`CREATE FUNCTION session_postgres_test_refuse_update() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'refused %', OLD.agent_config_json; END $$ LANGUAGE plpgsql`);
    await client.query(`CREATE TRIGGER refuse BEFORE UPDATE ON session_postgres_v2_session_agent
      FOR EACH ROW EXECUTE FUNCTION session_postgres_test_refuse_update()`);

    await vi.advanceTimersByTimeAsync(FIRST_RUN);
    await until(() => lines.length > 0);
    expect(lines).toEqual([
      { level: 'error', msg: 'session_postgres_empty_start_texts_failed', bindings: { code: 'P0001', name: 'error' } },
    ]);
    expect(await withWords()).toBe(1);

    await client.query('DROP TRIGGER refuse ON session_postgres_v2_session_agent');
    await vi.advanceTimersByTimeAsync(DAY);
    await until(() => lines.length > 1);
    expect(lines[1]).toMatchObject({ level: 'info', bindings: { sessions: 1 } });
    expect(await withWords()).toBe(0);
  });

  it('runs once at a time', async () => {
    await session('old', 8);
    const { lines } = await boot();
    await lockTable();
    await vi.advanceTimersByTimeAsync(FIRST_RUN);
    await until(async () => (await waiting()) > 0);
    await vi.advanceTimersByTimeAsync(2 * DAY);
    await client.query('SELECT pg_sleep(0.1)');
    expect(await waiting()).toBe(1);
    await client.query('COMMIT');
    await until(() => lines.length > 0);
  });

  it('shutdown waits for a run, which stops at the next 500', async () => {
    await sessions(700);
    const { lines, close } = await boot();
    await lockTable();
    await vi.advanceTimersByTimeAsync(FIRST_RUN);
    await until(async () => (await waiting()) > 0);

    let stopped = false;
    const closing = close().then(() => (stopped = true));
    await client.query('SELECT pg_sleep(0.2)');
    expect(stopped).toBe(false);
    await client.query('COMMIT');
    await closing;

    expect(await withWords()).toBe(200);
    expect(lines).toEqual([{ level: 'info', msg: 'session_postgres_start_texts_emptied', bindings: { sessions: 500 } }]);
  });

  it('shutdown also waits for a run that has no connection yet', async () => {
    await session('old', 8);
    const { h, lines, close } = await boot({ poolMax: 1 });
    await vi.advanceTimersByTimeAsync(FIRST_RUN - 1);
    await client.query('BEGIN');
    await client.query('LOCK TABLE session_postgres_v1_sessions IN ACCESS EXCLUSIVE MODE');
    const other = h.bus.call('session:is-alive', h.ctx(), { sessionId: 'old' });
    await until(async () => (await waiting()) > 0);
    await vi.advanceTimersByTimeAsync(1);
    const closing = close();
    await client.query('SELECT pg_sleep(0.2)');
    await client.query('COMMIT');
    await Promise.all([closing, other]);

    expect(await withWords()).toBe(0);
    expect(lines).toMatchObject([{ level: 'info', bindings: { sessions: 1 } }]);
  });

  it('keeps no process alive with its timers', async () => {
    const { timer } = await boot();
    await vi.advanceTimersByTimeAsync(FIRST_RUN);
    expect([timer(FIRST_RUN)?.hasRef(), timer(DAY)?.hasRef()]).toEqual([false, false]);
  });

  it('does nothing after a shutdown', async () => {
    await session('old', 8);
    const { lines, close } = await boot();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await close();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(2 * DAY);
    expect(lines).toEqual([]);
    expect(await withWords()).toBe(1);
  });
});
