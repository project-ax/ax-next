import { createHash } from 'node:crypto';
import { beforeAll, afterAll, beforeEach, describe, it, expect } from 'vitest';
import { CompiledQuery, Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { startTestContainer, stopPostgresContainer } from '@ax/test-harness';
import { CHECK_IN_MISSES, ROUTINE_REPORT_STATUSES } from '@ax/routines-contract';
import { runRoutinesMigration, type RoutinesDatabase } from '../migrations.js';
import { createRoutinesStore, taskConversationQuery } from '../store.js';
import { runRoutinesMigration as legacyMigration } from './fixtures/legacy-migration.js';
import { SKILL_REFLECTION_PROMPT, SKILL_REFLECTION_SEED_HASH, SKILL_REFLECTION_STRATA_SEED_HASH } from '../reflection-prompt.js';
import {
  SKILL_REFLECTION_DAILY_DESCRIPTION, SKILL_REFLECTION_DAILY_PROMPT, SKILL_REFLECTION_DAILY_SEED_HASH,
  SKILL_REFLECTION_MARKER_PROMPT, SKILL_REFLECTION_MARKER_SEED_HASH,
} from '../reflection-prompt-history.js';
let container: StartedPostgreSqlContainer; let db: Kysely<RoutinesDatabase>;
beforeAll(async () => { container = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine')); db = new Kysely({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: container.getConnectionUri() }) }) }); }, 120_000);
afterAll(async () => { await db?.destroy(); if (container) await stopPostgresContainer(container); }, 60_000);
beforeEach(async () => { await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public`.execute(db); });
const definitionColumns = async () => (await sql<{ column_name: string }>`SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='routines_v1_definitions'`.execute(db)).rows.map(r => r.column_name);
const versions = async () => (await sql<{ version: number }>`SELECT version FROM routines_schema_versions ORDER BY version`.execute(db)).rows.map(r => r.version);
const kindChecks = async () => (await sql<{ n: number }>`SELECT count(*)::int AS n FROM pg_constraint WHERE conname='routines_v1_definitions_kind_chk' AND conrelid='routines_v1_definitions'::regclass`.execute(db)).rows[0]?.n;
const rewindToVersion2 = async () => {
  await sql`ALTER TABLE routines_v1_definitions DROP CONSTRAINT IF EXISTS routines_v1_definitions_kind_chk, DROP COLUMN IF EXISTS kind, DROP COLUMN IF EXISTS good_when`.execute(db);
  await sql`DELETE FROM routines_schema_versions WHERE version = 3`.execute(db);
};
const constraintCount = async (name: string, table: string) => (await sql<{ n: number }>`SELECT count(*)::int AS n FROM pg_constraint WHERE conname=${name} AND conrelid=${table}::regclass`.execute(db)).rows[0]?.n;
const rewindToVersion3 = async () => {
  await sql`DROP INDEX IF EXISTS routines_v1_dispatches_open_conversation`.execute(db);
  await sql`ALTER TABLE routines_v1_dispatches DROP COLUMN IF EXISTS conversation_id, DROP COLUMN IF EXISTS report`.execute(db);
  await sql`ALTER TABLE routines_v1_definitions DROP CONSTRAINT IF EXISTS routines_v1_definitions_task_status_chk,
    DROP COLUMN IF EXISTS task_status, DROP COLUMN IF EXISTS task_update, DROP COLUMN IF EXISTS task_ask,
    DROP COLUMN IF EXISTS task_reported_at, DROP COLUMN IF EXISTS task_report_accepted_at, DROP COLUMN IF EXISTS agent_notes`.execute(db);
  await sql`ALTER TABLE routines_v1_fires DROP CONSTRAINT IF EXISTS routines_v1_fires_report_status_chk,
    DROP COLUMN IF EXISTS report_status, DROP COLUMN IF EXISTS report_update, DROP COLUMN IF EXISTS report_ask`.execute(db);
  await sql`DELETE FROM routines_schema_versions WHERE version = 4`.execute(db);
};
const insertTask = (extraColumns = sql``, extraValues = sql``, routineId = 'r_task') => sql`INSERT INTO routines_v1_definitions (agent_id,routine_id,revision,owner_user_id,name,description,spec_hash,schedule_spec,webhook_spec,conversation,prompt_body,kind,good_when${extraColumns}) VALUES ('a',${routineId},'rev_task','owner','task','','hash','{"kind":"interval","every":"15m"}',NULL,'per-fire','body','stay-on-top','Nothing waits a day.'${extraValues})`.execute(db);
/** What the look-back's row holds of its rhythm. The column is a bigint, which pg answers as text. */
const WEEKLY = { kind: 'interval', every: '7d' };
const WEEK = '604800';
const MISS_REASON_CHECK = 'routines_v1_definitions_task_miss_reason_chk';
const FINISH_BY_CHECK = 'routines_v1_definitions_finish_by_chk';
const missColumns = async () => (await sql`SELECT task_misses_in_a_row, task_miss_reason, task_miss_at, task_auto_paused_at FROM routines_v1_definitions WHERE routine_id='r_task'`.execute(db)).rows;
const reportColumns = async () => ({
  dispatches: (await sql`SELECT dispatch_id, conversation_id, report FROM routines_v1_dispatches ORDER BY dispatch_id`.execute(db)).rows,
  definitions: (await sql`SELECT task_status, task_update, task_ask, task_reported_at, task_report_accepted_at, agent_notes FROM routines_v1_definitions WHERE routine_id='r_task'`.execute(db)).rows,
  fires: (await sql`SELECT dispatch_id, report_status, report_update, report_ask FROM routines_v1_fires ORDER BY dispatch_id`.execute(db)).rows,
});
describe('versioned routines migration', () => {
  it('seeds canonical defaults once, the look-back on and weekly, and creates required indexes', async () => {
    await runRoutinesMigration(db); await runRoutinesMigration(db);
    const defaults = await db.selectFrom('default_routines_v1').selectAll().orderBy('name').execute();
    expect(defaults).toHaveLength(2); expect(defaults[0]?.name).toBe('heartbeat'); expect(defaults[0]?.enabled).toBe(true);
    expect(defaults[1]).toMatchObject({ name: 'skill-reflection', enabled: true, trigger_spec: WEEKLY, interval_seconds: WEEK, prompt_body: SKILL_REFLECTION_PROMPT, spec_hash: SKILL_REFLECTION_SEED_HASH });
    const indexes = (await sql<{ indexname: string }>`SELECT indexname FROM pg_indexes WHERE tablename IN ('routines_v1_definitions','routines_v1_fires')`.execute(db)).rows.map(r => r.indexname);
    expect(indexes).toEqual(expect.arrayContaining(['routines_v1_due', 'routines_v1_fires_by_agent', 'routines_v1_webhook_path_unique', 'routines_v1_fires_dispatch_id_key']));
    await db.deleteFrom('default_routines_v1').where('name', '=', 'heartbeat').execute(); await runRoutinesMigration(db);
    expect(await db.selectFrom('default_routines_v1').selectAll().execute()).toHaveLength(1);
  });
  it.each([false, true])('a Strata-era seed ends on and weekly, with prior fire=%s', async (fired) => {
    await legacyMigration(db as never);
    await sql`UPDATE default_routines_v1 SET spec_hash=${SKILL_REFLECTION_STRATA_SEED_HASH},source_md='seed',prompt_body='old',enabled=false WHERE name='skill-reflection'`.execute(db);
    if (fired) await sql`INSERT INTO routines_v1_fires(agent_id,path,trigger_source,status) VALUES ('a','default:skill-reflection','tick','silenced')`.execute(db);
    await runRoutinesMigration(db);
    const row = await db.selectFrom('default_routines_v1').selectAll().where('name', '=', 'skill-reflection').executeTakeFirstOrThrow();
    expect(row.prompt_body).toBe(SKILL_REFLECTION_PROMPT); expect(row.spec_hash).toBe(SKILL_REFLECTION_SEED_HASH); expect(row.enabled).toBe(true);
    expect(row).toMatchObject({ trigger_spec: WEEKLY, interval_seconds: WEEK });
    expect(await definitionColumns()).toEqual(expect.arrayContaining(['kind', 'good_when']));
  });
  it('does not overwrite a customized legacy seed even when its old hash remains', async () => {
    await legacyMigration(db as never);
    await sql`UPDATE default_routines_v1 SET spec_hash=${SKILL_REFLECTION_STRATA_SEED_HASH},source_md='custom',prompt_body='my prompt',enabled=false WHERE name='skill-reflection'`.execute(db);
    await runRoutinesMigration(db); expect((await db.selectFrom('default_routines_v1').selectAll().where('name', '=', 'skill-reflection').executeTakeFirstOrThrow()).prompt_body).toBe('my prompt');
    expect(await definitionColumns()).toEqual(expect.arrayContaining(['kind', 'good_when']));
  });
  it('repairs missing v3 kind/good_when fields without changing canonical method storage', async () => {
    await runRoutinesMigration(db);
    await rewindToVersion2();
    // Repair the missing v3 fields while retaining the later canonical method storage.
    await sql`INSERT INTO routines_v1_definitions (agent_id,routine_id,revision,owner_user_id,name,description,spec_hash,schedule_spec,webhook_spec,conversation,prompt_body) VALUES ('a','r_old','rev_old','owner','old','','hash','{"kind":"interval","every":"60s"}',NULL,'per-fire','old')`.execute(db);
    await runRoutinesMigration(db); await runRoutinesMigration(db);
    expect((await sql`SELECT kind, good_when FROM routines_v1_definitions WHERE routine_id='r_old'`.execute(db)).rows).toEqual([{ kind: 'repeat', good_when: null }]);
    expect(await createRoutinesStore(db).findOne({ agentId: 'a', routineId: 'r_old' })).toMatchObject({ kind: 'repeat', goodWhen: null });
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
  });
  it('refuses an unknown kind at the database', async () => {
    await runRoutinesMigration(db);
    await expect(sql`INSERT INTO routines_v1_definitions (agent_id,routine_id,revision,owner_user_id,name,description,spec_hash,schedule_spec,webhook_spec,conversation,prompt_body,kind) VALUES ('a','r_new','rev_new','owner','new','','hash','{"kind":"interval","every":"60s"}',NULL,'per-fire','new','nope')`.execute(db))
      .rejects.toMatchObject({ code: '23514', constraint: 'routines_v1_definitions_kind_chk' });
  });
  it.each([false, true])('finishes version 3 over kind and good_when that already exist (check dropped=%s), keeping their values', async (dropCheck) => {
    await runRoutinesMigration(db);
    await sql`INSERT INTO routines_v1_definitions (agent_id,routine_id,revision,owner_user_id,name,description,spec_hash,schedule_spec,webhook_spec,conversation,prompt_body,kind,good_when) VALUES ('a','r_task','rev_task','owner','task','','hash','{"kind":"interval","every":"15m"}',NULL,'per-fire','body','stay-on-top','Nothing waits a day.')`.execute(db);
    if (dropCheck) await sql`ALTER TABLE routines_v1_definitions DROP CONSTRAINT routines_v1_definitions_kind_chk`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 3`.execute(db);
    await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect(await kindChecks()).toBe(1);
    expect((await sql`SELECT kind, good_when FROM routines_v1_definitions`.execute(db)).rows).toEqual([{ kind: 'stay-on-top', good_when: 'Nothing waits a day.' }]);
  });
  it('adds the report columns to a version-3 database; existing rows read back with no report', async () => {
    await runRoutinesMigration(db);
    await rewindToVersion3();
    // Version-3 shapes: a task, an open run that began before the upgrade, and a finished run's fire.
    await insertTask();
    await sql`INSERT INTO routines_v1_dispatches (dispatch_id,agent_id,routine_id,revision,req_id,accepted_at,completed_at,trigger_source) VALUES ('d_open','a','r_task','rev_task','req_open','2031-01-01T00:00:00Z',NULL,'tick')`.execute(db);
    await sql`INSERT INTO routines_v1_fires (agent_id,routine_id,dispatch_id,fired_at,trigger_source,conversation_id,status) VALUES ('a','r_task','d_done','2030-12-31T23:45:00Z','tick','c_done','ok')`.execute(db);
    await runRoutinesMigration(db); await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect(await reportColumns()).toEqual({
      dispatches: [{ dispatch_id: 'd_open', conversation_id: null, report: null }],
      definitions: [{ task_status: null, task_update: null, task_ask: null, task_reported_at: null, task_report_accepted_at: null, agent_notes: null }],
      fires: [{ dispatch_id: 'd_done', report_status: null, report_update: null, report_ask: null }],
    });
    const indexes = (await sql<{ indexname: string }>`SELECT indexname FROM pg_indexes WHERE tablename='routines_v1_dispatches'`.execute(db)).rows.map(r => r.indexname);
    expect(indexes).toContain('routines_v1_dispatches_open_conversation');
    const store = createRoutinesStore(db);
    expect(await store.findOne({ agentId: 'a', routineId: 'r_task' })).toMatchObject({ routineId: 'r_task', kind: 'stay-on-top', goodWhen: 'Nothing waits a day.' });
    // The run that was open across the upgrade still finishes, with no report.
    expect(await store.finishDispatch({ dispatchId: 'd_open', outcome: { status: 'ok', conversationId: 'c_open', error: null, renderedPrompt: 'body', warning: null } })).toBe(true);
    expect((await reportColumns()).fires).toEqual([
      { dispatch_id: 'd_done', report_status: null, report_update: null, report_ask: null },
      { dispatch_id: 'd_open', report_status: null, report_update: null, report_ask: null },
    ]);
  });
  it('version 5 indexes every run\'s conversation, and a finished run\'s lookup can use it (TASK-908)', async () => {
    await runRoutinesMigration(db);
    await sql`INSERT INTO routines_v1_dispatches (dispatch_id,agent_id,routine_id,revision,req_id,accepted_at,completed_at,trigger_source,conversation_id) VALUES ('d_done','a','r','rev','req_done','2031-01-01T00:00:00Z','2031-01-01T00:01:00Z','tick','c_done')`.execute(db);
    await sql`DROP INDEX routines_v1_dispatches_conversation`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 5`.execute(db);
    await runRoutinesMigration(db); await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect((await sql`SELECT 1 FROM pg_indexes WHERE indexname='routines_v1_dispatches_conversation'`.execute(db)).rows).toHaveLength(1);
    expect((await sql`SELECT dispatch_id FROM routines_v1_dispatches`.execute(db)).rows).toEqual([{ dispatch_id: 'd_done' }]);
    // The planner may still pick a scan on a tiny table; with scans priced out, the store's own query reads the index.
    const compiled = taskConversationQuery(db, { agentId: 'a', conversationId: 'c_done' }).compile();
    await db.connection().execute(async conn => {
      await sql`SET enable_seqscan = off`.execute(conn);
      const plan = (await conn.executeQuery<{ 'QUERY PLAN': string }>(CompiledQuery.raw(`EXPLAIN ${compiled.sql}`, [...compiled.parameters]))).rows
        .map(row => row['QUERY PLAN']).join('\n');
      await sql`RESET enable_seqscan`.execute(conn);
      expect(plan).toContain('routines_v1_dispatches_conversation');
    });
  });
  it('refuses an unknown task or report status at the database', async () => {
    await runRoutinesMigration(db);
    // INSERT, not UPDATE: the schema is dropped before each test, so an UPDATE would touch no row.
    await expect(insertTask(sql`,task_status`, sql`,'done'`)).rejects.toMatchObject({ code: '23514', constraint: 'routines_v1_definitions_task_status_chk' });
    await expect(sql`INSERT INTO routines_v1_fires (agent_id,routine_id,trigger_source,status,report_status) VALUES ('a','r_task','tick','ok','done')`.execute(db))
      .rejects.toMatchObject({ code: '23514', constraint: 'routines_v1_fires_report_status_chk' });
    for (const status of ROUTINE_REPORT_STATUSES) {
      await sql`INSERT INTO routines_v1_fires (agent_id,routine_id,trigger_source,status,report_status,report_update) VALUES ('a','r_task','tick','ok',${status},'ok')`.execute(db);
    }
    await insertTask(sql`,task_status`, sql`,'needs-you'`);
  });
  it.each(['none', 'routines_v1_definitions_task_status_chk', 'routines_v1_fires_report_status_chk'])('finishes version 4 over columns that already exist (check dropped=%s), keeping their values', async (dropped) => {
    await runRoutinesMigration(db);
    await insertTask(sql`,task_status,task_update,task_ask,task_reported_at,task_report_accepted_at,agent_notes`,
      sql`,'needs-you','Two tickets are late.','Can I refund order 1234?','2031-01-01T00:10:00Z','2031-01-01T00:00:00Z','Order 1234 waits on a refund.'`);
    await sql`INSERT INTO routines_v1_dispatches (dispatch_id,agent_id,routine_id,revision,req_id,accepted_at,completed_at,trigger_source,conversation_id,report) VALUES ('d_open','a','r_task','rev_task','req_open','2031-01-01T00:00:00Z',NULL,'tick','c_open','{"status":"needs-you","update":"Two tickets are late.","ask":null}')`.execute(db);
    await sql`INSERT INTO routines_v1_fires (agent_id,routine_id,dispatch_id,trigger_source,status,report_status,report_update,report_ask) VALUES ('a','r_task','d_done','tick','ok','off-track','Behind by one.',NULL)`.execute(db);
    if (dropped === 'routines_v1_definitions_task_status_chk') await sql`ALTER TABLE routines_v1_definitions DROP CONSTRAINT routines_v1_definitions_task_status_chk`.execute(db);
    if (dropped === 'routines_v1_fires_report_status_chk') await sql`ALTER TABLE routines_v1_fires DROP CONSTRAINT routines_v1_fires_report_status_chk`.execute(db);
    const before = await reportColumns();
    await sql`DELETE FROM routines_schema_versions WHERE version = 4`.execute(db);
    await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect(await constraintCount('routines_v1_definitions_task_status_chk', 'routines_v1_definitions')).toBe(1);
    expect(await constraintCount('routines_v1_fires_report_status_chk', 'routines_v1_fires')).toBe(1);
    expect((await sql`SELECT 1 FROM pg_indexes WHERE indexname='routines_v1_dispatches_open_conversation'`.execute(db)).rows).toHaveLength(1);
    expect(await reportColumns()).toEqual(before);
    expect(before.definitions).toEqual([{ task_status: 'needs-you', task_update: 'Two tickets are late.', task_ask: 'Can I refund order 1234?',
      task_reported_at: new Date('2031-01-01T00:10:00Z'), task_report_accepted_at: new Date('2031-01-01T00:00:00Z'), agent_notes: 'Order 1234 waits on a refund.' }]);
  });
  it('version 6 adds agent_notes_cleared_at; existing rows read back with none (TASK-910)', async () => {
    const cleared = async () => (await sql`SELECT agent_notes, agent_notes_cleared_at FROM routines_v1_definitions WHERE routine_id='r_task'`.execute(db)).rows;
    await runRoutinesMigration(db);
    await sql`ALTER TABLE routines_v1_definitions DROP COLUMN IF EXISTS agent_notes_cleared_at`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 6`.execute(db);
    // A version-5 task whose check-in left notes.
    await insertTask(sql`,agent_notes`, sql`,'Order 1234 waits on a refund.'`);
    await runRoutinesMigration(db); await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect(await cleared()).toEqual([{ agent_notes: 'Order 1234 waits on a refund.', agent_notes_cleared_at: null }]);
    expect(await createRoutinesStore(db).findOne({ agentId: 'a', routineId: 'r_task' })).toMatchObject({ routineId: 'r_task', kind: 'stay-on-top' });
    // Finishing version 6 over the column it added keeps the column's values.
    await sql`UPDATE routines_v1_definitions SET agent_notes = NULL, agent_notes_cleared_at = '2031-01-01T00:00:00Z' WHERE routine_id='r_task'`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 6`.execute(db);
    await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect(await cleared()).toEqual([{ agent_notes: null, agent_notes_cleared_at: new Date('2031-01-01T00:00:00Z') }]);
  });
  it('version 7 adds the miss columns; existing rows read back with none (TASK-930)', async () => {
    await runRoutinesMigration(db);
    await sql`ALTER TABLE routines_v1_definitions DROP CONSTRAINT IF EXISTS routines_v1_definitions_task_miss_reason_chk,
      DROP COLUMN IF EXISTS task_misses_in_a_row, DROP COLUMN IF EXISTS task_miss_reason,
      DROP COLUMN IF EXISTS task_miss_at, DROP COLUMN IF EXISTS task_auto_paused_at`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 7`.execute(db);
    // A version-6 task.
    await insertTask();
    await runRoutinesMigration(db); await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect(await missColumns()).toEqual([{ task_misses_in_a_row: 0, task_miss_reason: null, task_miss_at: null, task_auto_paused_at: null }]);
    expect(await constraintCount(MISS_REASON_CHECK, 'routines_v1_definitions')).toBe(1);
    expect((await createRoutinesStore(db).findOne({ agentId: 'a', routineId: 'r_task' }))?.noRecentUpdate).toBeNull();
    // Finishing version 7 over the columns it added keeps their values, with its CHECK in place or dropped.
    const at = new Date('2031-01-01T00:00:00Z');
    await sql`UPDATE routines_v1_definitions SET task_misses_in_a_row = 2, task_miss_reason = 'interrupted', task_miss_at = ${at} WHERE routine_id='r_task'`.execute(db);
    for (const dropCheck of [false, true]) {
      if (dropCheck) await sql`ALTER TABLE routines_v1_definitions DROP CONSTRAINT routines_v1_definitions_task_miss_reason_chk`.execute(db);
      await sql`DELETE FROM routines_schema_versions WHERE version = 7`.execute(db);
      await runRoutinesMigration(db);
      expect(await versions(), `check dropped=${dropCheck}`).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
      expect(await constraintCount(MISS_REASON_CHECK, 'routines_v1_definitions'), `check dropped=${dropCheck}`).toBe(1);
      expect(await missColumns(), `check dropped=${dropCheck}`).toEqual([{ task_misses_in_a_row: 2, task_miss_reason: 'interrupted', task_miss_at: at, task_auto_paused_at: null }]);
    }
    expect((await createRoutinesStore(db).findOne({ agentId: 'a', routineId: 'r_task' }))?.noRecentUpdate).toEqual({ inARow: 2, reason: 'interrupted', at, autoPausedAt: null });
  });
  it('version 8 adds the replies table; a re-run keeps its rows (TASK-931)', async () => {
    await runRoutinesMigration(db);
    await sql`DROP TABLE routines_v1_replies`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 8`.execute(db);
    // A version-7 task.
    await insertTask();
    await runRoutinesMigration(db); await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect((await sql`SELECT column_name, data_type, is_nullable FROM information_schema.columns
      WHERE table_schema=current_schema() AND table_name='routines_v1_replies' ORDER BY ordinal_position`.execute(db)).rows).toEqual([
      { column_name: 'reply_id', data_type: 'text', is_nullable: 'NO' },
      { column_name: 'agent_id', data_type: 'text', is_nullable: 'NO' },
      { column_name: 'routine_id', data_type: 'text', is_nullable: 'NO' },
      { column_name: 'author_user_id', data_type: 'text', is_nullable: 'NO' },
      { column_name: 'request_id', data_type: 'text', is_nullable: 'NO' },
      { column_name: 'body', data_type: 'text', is_nullable: 'NO' },
      { column_name: 'created_at', data_type: 'timestamp with time zone', is_nullable: 'NO' },
    ]);
    const byRoutine = (await sql<{ indexdef: string }>`SELECT indexdef FROM pg_indexes WHERE indexname='routines_v1_replies_by_routine'`.execute(db)).rows;
    expect(byRoutine).toHaveLength(1);
    expect(byRoutine[0]?.indexdef).toContain('(agent_id, routine_id, created_at DESC)');
    expect(await constraintCount('routines_v1_replies_pkey', 'routines_v1_replies')).toBe(1);
    expect(await constraintCount('routines_v1_replies_request_unique', 'routines_v1_replies')).toBe(1);
    // A retry's key: the same person, request and routine is one reply, whatever its id.
    const reply = (replyId: string) => sql`INSERT INTO routines_v1_replies (reply_id,agent_id,routine_id,author_user_id,request_id,body,created_at)
      VALUES (${replyId},'a','r_task','owner','req_1','I answered Acme.','2031-01-01T00:00:00Z')`.execute(db);
    await reply('reply_1');
    await expect(reply('reply_2')).rejects.toMatchObject({ code: '23505', constraint: 'routines_v1_replies_request_unique' });
    // Finishing version 8 over the table it made keeps its rows.
    await sql`DELETE FROM routines_schema_versions WHERE version = 8`.execute(db);
    await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect((await sql`SELECT reply_id, body FROM routines_v1_replies`.execute(db)).rows).toEqual([{ reply_id: 'reply_1', body: 'I answered Acme.' }]);
    expect(await createRoutinesStore(db).findOne({ agentId: 'a', routineId: 'r_task' })).toMatchObject({ routineId: 'r_task', kind: 'stay-on-top' });
  });
  it('version 9 records who each run ran as: existing runs read as their routine’s owner, a gone routine’s stay unknown, and a re-run keeps them (TASK-936)', async () => {
    await runRoutinesMigration(db);
    await sql`ALTER TABLE routines_v1_dispatches DROP COLUMN IF EXISTS run_as_user_id`.execute(db);
    await sql`ALTER TABLE routines_v1_fires DROP COLUMN IF EXISTS run_as_user_id`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 9`.execute(db);
    // Version-8 rows: a task, a run open across the upgrade, a finished run's fire, and a fire whose routine is gone.
    await insertTask();
    await sql`INSERT INTO routines_v1_dispatches (dispatch_id,agent_id,routine_id,revision,req_id,accepted_at,completed_at,trigger_source) VALUES ('d_open','a','r_task','rev_task','req_open','2031-01-01T00:00:00Z',NULL,'tick')`.execute(db);
    await sql`INSERT INTO routines_v1_fires (agent_id,routine_id,dispatch_id,fired_at,trigger_source,conversation_id,status,report_status,report_update) VALUES ('a','r_task','d_done','2030-12-31T23:45:00Z','tick','c_done','ok','on-track','Queue is empty.')`.execute(db);
    await sql`INSERT INTO routines_v1_fires (agent_id,routine_id,dispatch_id,fired_at,trigger_source,conversation_id,status) VALUES ('a','r_gone','d_gone','2030-12-31T23:30:00Z','tick','c_gone','ok')`.execute(db);
    await runRoutinesMigration(db); await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect((await sql`SELECT table_name, data_type, is_nullable FROM information_schema.columns
      WHERE table_schema=current_schema() AND column_name='run_as_user_id' ORDER BY table_name`.execute(db)).rows).toEqual([
      { table_name: 'routines_v1_dispatches', data_type: 'text', is_nullable: 'YES' },
      { table_name: 'routines_v1_fires', data_type: 'text', is_nullable: 'YES' },
    ]);
    const runAs = async () => ({
      dispatches: (await sql`SELECT dispatch_id, run_as_user_id FROM routines_v1_dispatches ORDER BY dispatch_id`.execute(db)).rows,
      fires: (await sql`SELECT dispatch_id, run_as_user_id FROM routines_v1_fires ORDER BY dispatch_id`.execute(db)).rows,
    });
    const backfilled = {
      dispatches: [{ dispatch_id: 'd_open', run_as_user_id: 'owner' }],
      fires: [{ dispatch_id: 'd_done', run_as_user_id: 'owner' }, { dispatch_id: 'd_gone', run_as_user_id: null }],
    };
    expect(await runAs()).toEqual(backfilled);
    // Finishing version 9 over the columns it added keeps their values, even once the routine has another owner.
    await sql`UPDATE routines_v1_definitions SET owner_user_id = 'someone-else' WHERE routine_id = 'r_task'`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 9`.execute(db);
    await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect(await runAs()).toEqual(backfilled);
  });
  it('version 10 adds the reading columns; existing rows read back with none, and a re-run keeps values (TASK-952)', async () => {
    await runRoutinesMigration(db);
    for (const statement of [
      sql`ALTER TABLE routines_v1_definitions DROP COLUMN IF EXISTS task_reading_value`,
      sql`ALTER TABLE routines_v1_definitions DROP COLUMN IF EXISTS task_reading_label`,
      sql`ALTER TABLE routines_v1_definitions DROP COLUMN IF EXISTS task_reading_reported_at`,
      sql`ALTER TABLE routines_v1_dispatches DROP COLUMN IF EXISTS report_reading_value`,
      sql`ALTER TABLE routines_v1_dispatches DROP COLUMN IF EXISTS report_reading_label`,
      sql`ALTER TABLE routines_v1_fires DROP COLUMN IF EXISTS report_reading_value`,
      sql`ALTER TABLE routines_v1_fires DROP COLUMN IF EXISTS report_reading_label`,
    ]) await statement.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 10`.execute(db);
    // A version-9 row.
    await insertTask();
    await runRoutinesMigration(db); await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect((await sql`SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
      WHERE table_schema=current_schema() AND column_name LIKE '%reading%' ORDER BY table_name, column_name`.execute(db)).rows).toEqual([
      { table_name: 'routines_v1_definitions', column_name: 'task_reading_label', data_type: 'text', is_nullable: 'YES' },
      { table_name: 'routines_v1_definitions', column_name: 'task_reading_reported_at', data_type: 'timestamp with time zone', is_nullable: 'YES' },
      { table_name: 'routines_v1_definitions', column_name: 'task_reading_value', data_type: 'double precision', is_nullable: 'YES' },
      { table_name: 'routines_v1_dispatches', column_name: 'report_reading_label', data_type: 'text', is_nullable: 'YES' },
      { table_name: 'routines_v1_dispatches', column_name: 'report_reading_value', data_type: 'double precision', is_nullable: 'YES' },
      { table_name: 'routines_v1_fires', column_name: 'report_reading_label', data_type: 'text', is_nullable: 'YES' },
      { table_name: 'routines_v1_fires', column_name: 'report_reading_value', data_type: 'double precision', is_nullable: 'YES' },
    ]);
    const reading = async () => (await sql`SELECT task_reading_value, task_reading_label, task_reading_reported_at FROM routines_v1_definitions WHERE routine_id='r_task'`.execute(db)).rows;
    expect(await reading()).toEqual([{ task_reading_value: null, task_reading_label: null, task_reading_reported_at: null }]);
    // Finishing version 10 over the columns it added keeps their values.
    const at = new Date('2031-01-01T00:00:00Z');
    await sql`UPDATE routines_v1_definitions SET task_reading_value = 3, task_reading_label = 'Open tickets', task_reading_reported_at = ${at} WHERE routine_id='r_task'`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 10`.execute(db);
    await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect(await reading()).toEqual([{ task_reading_value: 3, task_reading_label: 'Open tickets', task_reading_reported_at: at }]);
  });
  it('version 11 lets a task be get-done and gives every task an empty checklist; a re-run keeps both (TASK-948)', async () => {
    const insertKind = (routineId: string, kind: string) => sql`INSERT INTO routines_v1_definitions (agent_id,routine_id,revision,owner_user_id,name,description,spec_hash,schedule_spec,webhook_spec,conversation,prompt_body,kind,good_when) VALUES ('a',${routineId},'rev','owner','task','','hash','{"kind":"interval","every":"15m"}',NULL,'per-fire','body',${kind},'Done when it is done.')`.execute(db);
    const stepsOf = async (routineId: string) => (await sql<{ task_steps: unknown }>`SELECT task_steps FROM routines_v1_definitions WHERE routine_id = ${routineId}`.execute(db)).rows[0]?.task_steps;
    await runRoutinesMigration(db);
    // Back to version 10: the column gone and the old check in place.
    await sql`ALTER TABLE routines_v1_definitions DROP COLUMN IF EXISTS task_steps`.execute(db);
    await sql`ALTER TABLE routines_v1_definitions DROP CONSTRAINT routines_v1_definitions_kind_chk, ADD CONSTRAINT routines_v1_definitions_kind_chk CHECK (kind IN ('repeat', 'stay-on-top'))`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 11`.execute(db);
    await insertTask();
    await expect(insertKind('r_early', 'get-done')).rejects.toMatchObject({ code: '23514', constraint: 'routines_v1_definitions_kind_chk' });
    await runRoutinesMigration(db); await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect(await kindChecks()).toBe(1);
    expect((await sql`SELECT data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='routines_v1_definitions' AND column_name='task_steps'`.execute(db)).rows)
      .toEqual([{ data_type: 'jsonb', is_nullable: 'NO', column_default: "'[]'::jsonb" }]);
    expect(await stepsOf('r_task')).toEqual([]);
    await insertKind('r_get_done', 'get-done');
    await expect(insertKind('r_nope', 'nope')).rejects.toMatchObject({ code: '23514', constraint: 'routines_v1_definitions_kind_chk' });
    // Finishing version 11 over the swap it already made keeps the check and every checklist.
    const kept = [{ id: 's000001', text: 'Keep me', done: true, addedBy: 'agent' }];
    await sql`UPDATE routines_v1_definitions SET task_steps = ${JSON.stringify(kept)}::jsonb WHERE routine_id = 'r_get_done'`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 11`.execute(db);
    await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect(await kindChecks()).toBe(1);
    expect(await stepsOf('r_get_done')).toEqual(kept);
    await expect(insertKind('r_nope_2', 'nope')).rejects.toMatchObject({ code: '23514', constraint: 'routines_v1_definitions_kind_chk' });
  });
  it('version 12 gives a task a finish date column and its check; a re-run keeps both and every date (TASK-951)', async () => {
    const finishBy = async () => (await sql`SELECT finish_by FROM routines_v1_definitions WHERE routine_id='r_task'`.execute(db)).rows;
    await runRoutinesMigration(db);
    // Back to version 11: the column and its check gone.
    await sql`ALTER TABLE routines_v1_definitions DROP CONSTRAINT IF EXISTS routines_v1_definitions_finish_by_chk, DROP COLUMN IF EXISTS finish_by`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 12`.execute(db);
    // A version-11 task.
    await insertTask();
    await runRoutinesMigration(db); await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect((await sql`SELECT data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='routines_v1_definitions' AND column_name='finish_by'`.execute(db)).rows)
      .toEqual([{ data_type: 'text', is_nullable: 'YES', column_default: null }]);
    expect(await constraintCount(FINISH_BY_CHECK, 'routines_v1_definitions')).toBe(1);
    expect(await finishBy()).toEqual([{ finish_by: null }]);
    expect((await createRoutinesStore(db).findOne({ agentId: 'a', routineId: 'r_task' }))?.finishBy).toBeNull();
    // Finishing version 12 over the column it added keeps its values and its one check.
    await sql`UPDATE routines_v1_definitions SET finish_by = '2026-11-14' WHERE routine_id='r_task'`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 12`.execute(db);
    await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect(await constraintCount(FINISH_BY_CHECK, 'routines_v1_definitions')).toBe(1);
    expect(await finishBy()).toEqual([{ finish_by: '2026-11-14' }]);
  });
  it('refuses a finish_by that isn\'t YYYY-MM-DD at the database, and takes one that is (TASK-951)', async () => {
    await runRoutinesMigration(db);
    // INSERT, not UPDATE: the schema is dropped before each test, so an UPDATE would touch no row.
    // The second and third catch a check with no anchors, the last a digit class wider than ASCII.
    for (const value of ['Nov 14', ' 2026-11-14', '2026-11-14T00:00:00Z', '2026-1-14', '', '\uFF12\uFF10\uFF12\uFF16-11-14']) {
      await expect(insertTask(sql`,finish_by`, sql`,${value}`), JSON.stringify(value)).rejects.toMatchObject({ code: '23514', constraint: FINISH_BY_CHECK });
    }
    // The check is the format alone: a real date and NULL go in, and so does a day no calendar has, which a read
    // refuses instead (store.ts). A check written with \d, which Kysely's sql tag sends as a plain d, refuses both dates.
    await insertTask(sql`,finish_by`, sql`,'2026-11-14'`, 'r_dated');
    await insertTask(sql`,finish_by`, sql`,NULL`, 'r_undated');
    await insertTask(sql`,finish_by`, sql`,'2026-02-30'`, 'r_no_such_day');
    expect((await sql`SELECT routine_id, finish_by FROM routines_v1_definitions ORDER BY routine_id`.execute(db)).rows).toEqual([
      { routine_id: 'r_dated', finish_by: '2026-11-14' },
      { routine_id: 'r_no_such_day', finish_by: '2026-02-30' },
      { routine_id: 'r_undated', finish_by: null },
    ]);
  });
  it('version 13 adds a task’s claim and completion, nullable and empty; a re-run keeps them (TASK-950)', async () => {
    await runRoutinesMigration(db);
    await sql`ALTER TABLE routines_v1_definitions DROP COLUMN IF EXISTS task_done_claimed_at, DROP COLUMN IF EXISTS task_completed_at,
      DROP COLUMN IF EXISTS task_completed_by_user_id`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 13`.execute(db);
    // A version-12 row.
    await insertTask();
    await runRoutinesMigration(db); await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect((await sql`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema=current_schema() AND table_name='routines_v1_definitions'
        AND column_name IN ('task_done_claimed_at', 'task_completed_at', 'task_completed_by_user_id') ORDER BY column_name`.execute(db)).rows).toEqual([
      { column_name: 'task_completed_at', data_type: 'timestamp with time zone', is_nullable: 'YES', column_default: null },
      { column_name: 'task_completed_by_user_id', data_type: 'text', is_nullable: 'YES', column_default: null },
      { column_name: 'task_done_claimed_at', data_type: 'timestamp with time zone', is_nullable: 'YES', column_default: null },
    ]);
    const doneColumns = async () => (await sql`SELECT task_done_claimed_at, task_completed_at, task_completed_by_user_id FROM routines_v1_definitions WHERE routine_id='r_task'`.execute(db)).rows;
    expect(await doneColumns()).toEqual([{ task_done_claimed_at: null, task_completed_at: null, task_completed_by_user_id: null }]);
    // Finishing version 13 over the columns it added keeps their values.
    const at = new Date('2031-01-01T00:00:00Z');
    await sql`UPDATE routines_v1_definitions SET task_done_claimed_at = ${at}, task_completed_at = ${at}, task_completed_by_user_id = 'owner' WHERE routine_id='r_task'`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 13`.execute(db);
    await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect(await doneColumns()).toEqual([{ task_done_claimed_at: at, task_completed_at: at, task_completed_by_user_id: 'owner' }]);
  });
  it('version 14 gives a finish date the zone it was set from, nullable with no default or check; a re-run keeps every value (TASK-955)', async () => {
    const zoneOf = async (routineId: string) => (await sql`SELECT finish_by, finish_by_time_zone FROM routines_v1_definitions WHERE routine_id=${routineId}`.execute(db)).rows;
    await runRoutinesMigration(db);
    // Back to version 13: the column gone.
    await sql`ALTER TABLE routines_v1_definitions DROP COLUMN IF EXISTS finish_by_time_zone`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 14`.execute(db);
    // A version-13 row.
    await insertTask();
    await runRoutinesMigration(db); await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect((await sql`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema=current_schema() AND table_name='routines_v1_definitions' AND column_name='finish_by_time_zone'`.execute(db)).rows)
      .toEqual([{ column_name: 'finish_by_time_zone', data_type: 'text', is_nullable: 'YES', column_default: null }]);
    expect((await sql`SELECT finish_by_time_zone FROM routines_v1_definitions WHERE routine_id='r_task'`.execute(db)).rows).toEqual([{ finish_by_time_zone: null }]);
    // Finishing version 14 over the column it added keeps its values.
    await sql`UPDATE routines_v1_definitions SET finish_by = '2026-10-25', finish_by_time_zone = 'America/Los_Angeles' WHERE routine_id='r_task'`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 14`.execute(db);
    await runRoutinesMigration(db);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect(await zoneOf('r_task')).toEqual([{ finish_by: '2026-10-25', finish_by_time_zone: 'America/Los_Angeles' }]);
    // No check of any kind. A zone no calendar has goes in: the read refuses it instead (`storedFinishByTimeZone`,
    // store.ts). So does a zone beside no date: code from before this version clears the date alone (its Remove date,
    // its change of kind), and that must still work after a rollback.
    expect((await sql<{ n: number }>`SELECT count(*)::int AS n FROM pg_constraint
      WHERE conrelid='routines_v1_definitions'::regclass AND pg_get_constraintdef(oid) LIKE '%finish_by_time_zone%'`.execute(db)).rows[0]?.n).toBe(0);
    await insertTask(sql`,finish_by_time_zone`, sql`,'Not/AZone'`, 'r_odd_zone');
    await insertTask(sql`,finish_by_time_zone`, sql`,'America/Los_Angeles'`, 'r_zone_no_date');
    expect(await zoneOf('r_odd_zone')).toEqual([{ finish_by: null, finish_by_time_zone: 'Not/AZone' }]);
    expect(await zoneOf('r_zone_no_date')).toEqual([{ finish_by: null, finish_by_time_zone: 'America/Los_Angeles' }]);
  });
  it('refuses an unknown miss reason at the database (TASK-930)', async () => {
    await runRoutinesMigration(db);
    // INSERT, not UPDATE: the schema is dropped before each test, so an UPDATE would touch no row.
    await expect(insertTask(sql`,task_miss_reason`, sql`,'gremlins'`)).rejects.toMatchObject({ code: '23514', constraint: MISS_REASON_CHECK });
    for (const reason of CHECK_IN_MISSES) await insertTask(sql`,task_miss_reason`, sql`,${reason}`, `r_${reason}`);
    expect((await sql<{ task_miss_reason: string }>`SELECT task_miss_reason FROM routines_v1_definitions ORDER BY routine_id`.execute(db)).rows.map(r => r.task_miss_reason).sort())
      .toEqual([...CHECK_IN_MISSES].sort());
  });
  it('a stored reason no code knows reads as failed and doesn\'t stop the tick (TASK-930)', async () => {
    await runRoutinesMigration(db);
    // A later version's reason, read after a rollback (TASK-913): its CHECK would allow it.
    await sql`ALTER TABLE routines_v1_definitions DROP CONSTRAINT routines_v1_definitions_task_miss_reason_chk`.execute(db);
    const at = new Date('2031-01-01T00:00:00Z');
    const due = new Date('2031-01-01T00:15:00Z');
    await insertTask(sql`,task_misses_in_a_row,task_miss_reason,task_miss_at,next_run_at`, sql`,2,'gremlins',${at},${due}`);
    const store = createRoutinesStore(db);
    const misses = { inARow: 2, reason: 'failed', at, autoPausedAt: null };
    expect((await store.findOne({ agentId: 'a', routineId: 'r_task' }))?.noRecentUpdate).toEqual(misses);
    const claimed = await store.claimDue({ now: new Date(due.getTime() + 60_000), limit: 10, claimWindowMinutes: 5 });
    expect(claimed).toEqual([expect.objectContaining({ routineId: 'r_task', noRecentUpdate: misses })]);
  });
});

describe('version 16 immutable dispatch kinds (TASK-919)', () => {
  it('upgrades actual prior columns and recovers only consistent explicit historical kinds', async () => {
    await runRoutinesMigration(db);
    await sql`ALTER TABLE routines_v1_dispatches DROP COLUMN kind`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version=16`.execute(db);
    const expected = new Map<string, string | null>();
    const add = async (id: string, kinds: unknown[] | null, override: Record<string, unknown> = {}, operation = 'dispatch') => {
      await sql`INSERT INTO routines_v1_dispatches
        (dispatch_id,agent_id,routine_id,revision,req_id,accepted_at,completed_at,trigger_source,conversation_id)
        VALUES (${id},'a','r_task','rev_task',${`req-${id}`},'2031-01-01T00:00:00Z','2031-01-01T00:00:00Z','manual',${`c-${id}`})`.execute(db);
      for (const [i, kind] of (kinds ?? []).entries()) {
        const result = { dispatchId: id, reqId: `req-${id}`, row: {
          agentId: 'a', routineId: 'r_task', revision: 'rev_task', ...(kind === undefined ? {} : { kind }),
        }, ...override };
        await sql`INSERT INTO routines_v1_requests(agent_id,owner_user_id,operation,request_id,input_hash,result)
          VALUES ('a','owner',${operation},${`${id}-${i}`},'hash',${JSON.stringify(result)}::jsonb)`.execute(db);
      }
    };
    for (const kind of ['repeat', 'stay-on-top', 'get-done']) {
      await add(`known-${kind}`, [kind]); expected.set(`known-${kind}`, kind);
    }
    await add('consistent', ['repeat', 'repeat']); expected.set('consistent', 'repeat');
    for (const [id, kinds] of [
      ['absent', null], ['missing', [undefined]], ['json-null', [null]], ['unknown', ['future-kind']],
      ['wrong-type', [{ kind: 'repeat' }]], ['conflict', ['repeat', 'stay-on-top']], ['incomplete-conflict', ['repeat', undefined]],
    ] as const) { await add(id, kinds === null ? null : [...kinds]); expected.set(id, null); }
    for (const [id, override] of [
      ['wrong-request', { reqId: 'not-this-run' }], ['wrong-dispatch', { dispatchId: 'other-dispatch' }],
      ['wrong-agent', { row: { agentId: 'b', routineId: 'r_task', revision: 'rev_task', kind: 'repeat' } }],
      ['wrong-routine', { row: { agentId: 'a', routineId: 'other', revision: 'rev_task', kind: 'repeat' } }],
      ['wrong-revision', { row: { agentId: 'a', routineId: 'r_task', revision: 'other', kind: 'repeat' } }],
    ] as const) { await add(id, ['repeat'], override); expected.set(id, null); }
    await add('wrong-operation', ['repeat'], {}, 'create'); expected.set('wrong-operation', null);
    await add('pending', null); expected.set('pending', null);
    await sql`INSERT INTO routines_v1_requests(agent_id,owner_user_id,operation,request_id,input_hash,result)
      VALUES ('a','owner','dispatch','pending','hash',NULL)`.execute(db);
    const receipts = (await sql`SELECT * FROM routines_v1_requests ORDER BY request_id`.execute(db)).rows;
    const priorRuns = (await sql`SELECT * FROM routines_v1_dispatches ORDER BY dispatch_id`.execute(db)).rows;
    await Promise.all([runRoutinesMigration(db), runRoutinesMigration(db)]);
    const rows = (await sql<{ dispatch_id: string; kind: string | null }>`SELECT dispatch_id,kind FROM routines_v1_dispatches`.execute(db)).rows;
    expect(new Map(rows.map(row => [row.dispatch_id, row.kind]))).toEqual(expected);
    expect((await sql`SELECT * FROM routines_v1_requests ORDER BY request_id`.execute(db)).rows).toEqual(receipts);
    expect((await sql<Record<string, unknown>>`SELECT * FROM routines_v1_dispatches ORDER BY dispatch_id`.execute(db)).rows
      .map(({ kind: _kind, ...row }) => row)).toEqual(priorRuns);
    for (const [id, kind] of expected) {
      expect(await createRoutinesStore(db).isTaskConversation({ agentId: 'a', conversationId: `c-${id}` }), id)
        .toBe(kind !== 'repeat');
    }
    // Neither an ordinary rerun nor an interrupted version-marker repair rewrites known history.
    await sql`UPDATE routines_v1_requests SET result=jsonb_set(result,'{row,kind}','"repeat"')
      WHERE result->>'dispatchId'='known-stay-on-top'`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version=16`.execute(db);
    await runRoutinesMigration(db);
    expect((await sql`SELECT kind FROM routines_v1_dispatches WHERE dispatch_id='known-stay-on-top'`.execute(db)).rows)
      .toEqual([{ kind: 'stay-on-top' }]);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
  });

  it('allows an older binary to omit kind, leaving unknown history refused without a repeat default', async () => {
    await runRoutinesMigration(db);
    await sql`INSERT INTO routines_v1_dispatches
      (dispatch_id,agent_id,routine_id,revision,req_id,accepted_at,completed_at,trigger_source,conversation_id)
      VALUES ('old-binary','a','gone','rev','old-binary','2031-01-01T00:00:00Z',NULL,'manual','c-old-binary')`.execute(db);
    expect((await sql`SELECT kind FROM routines_v1_dispatches WHERE dispatch_id='old-binary'`.execute(db)).rows)
      .toEqual([{ kind: null }]);
    expect(await createRoutinesStore(db).isTaskConversation({ agentId: 'a', conversationId: 'c-old-binary' })).toBe(true);
  });
});

describe('version 21 refreshes the untouched skill-reflection seed (TASK-991)', () => {
  // In the PAST on purpose: the container's now() is real time, so a moved updated_at is later than this.
  const PAST = '2020-01-01T00:00:00Z';
  const reflection = () => db.selectFrom('default_routines_v1').selectAll().where('name', '=', 'skill-reflection').executeTakeFirstOrThrow();
  /** A version-20 database whose catalog row `shape` has set, taken through version 21 alone; returns the row as v21 found it. */
  const upgradeFromVersion20 = async (shape: () => Promise<unknown>) => {
    await runRoutinesMigration(db);
    await shape();
    await sql`DELETE FROM routines_schema_versions WHERE version = 21`.execute(db);
    const before = await reflection();
    await runRoutinesMigration(db);
    return before;
  };

  it('version 21 swaps the untouched 2026-09-27 reflection seed and moves its seed hash (TASK-991)', async () => {
    await upgradeFromVersion20(() => sql`UPDATE default_routines_v1
      SET prompt_body=${SKILL_REFLECTION_MARKER_PROMPT}, spec_hash=${SKILL_REFLECTION_MARKER_SEED_HASH}, enabled=false, updated_at=${PAST}
      WHERE name='skill-reflection'`.execute(db));
    const row = await reflection();
    expect(row.prompt_body).toBe(SKILL_REFLECTION_DAILY_PROMPT);
    expect(row.spec_hash).toBe(SKILL_REFLECTION_DAILY_SEED_HASH);
    // Moved, so refreshStale re-copies the prompt into every agent's materialized row.
    expect(row.updated_at.getTime()).toBeGreaterThan(Date.parse(PAST));
    expect(row.enabled).toBe(false);
    expect(await versions()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
  });

  it('a pre-v2 database still holding the 2026-09-27 seed ends at the current prompt and seed hash (TASK-991)', async () => {
    await legacyMigration(db as never);
    // The frozen fixture seeds what a pre-v2 deployment actually held, never the live prompt.
    const legacy = (await sql<{ prompt_body: string; spec_hash: string }>`SELECT prompt_body, spec_hash FROM default_routines_v1 WHERE name='skill-reflection'`.execute(db)).rows[0];
    expect(legacy).toEqual({ prompt_body: SKILL_REFLECTION_MARKER_PROMPT, spec_hash: SKILL_REFLECTION_MARKER_SEED_HASH });
    await runRoutinesMigration(db);
    const row = await reflection();
    expect(row.prompt_body).toBe(SKILL_REFLECTION_PROMPT);
    expect(row.spec_hash).toBe(SKILL_REFLECTION_SEED_HASH);
    expect(row).toMatchObject({ enabled: true, trigger_spec: WEEKLY, interval_seconds: WEEK });
  });

  it('version 21 swaps a re-sent seed but keeps the operator\'s hash and switch', async () => {
    // Turning reflection on re-sends the whole definition through routines:upsert-default, which
    // keeps the prompt as sent (here, the unedited seed) and replaces spec_hash with a real hash.
    await upgradeFromVersion20(() => sql`UPDATE default_routines_v1
      SET prompt_body=${SKILL_REFLECTION_MARKER_PROMPT}, spec_hash='h_operator', enabled=true, updated_at=${PAST}
      WHERE name='skill-reflection'`.execute(db));
    const row = await reflection();
    expect(row.prompt_body).toBe(SKILL_REFLECTION_DAILY_PROMPT);
    expect(row.spec_hash).toBe('h_operator');
    expect(row.enabled).toBe(true);
    expect(row.updated_at.getTime()).toBeGreaterThan(Date.parse(PAST));
  });

  it('version 21 leaves an edited prompt alone', async () => {
    const before = await upgradeFromVersion20(() => sql`UPDATE default_routines_v1
      SET prompt_body='my prompt', spec_hash=${SKILL_REFLECTION_MARKER_SEED_HASH}, updated_at=${PAST}
      WHERE name='skill-reflection'`.execute(db));
    const row = await reflection();
    expect(row).toEqual(before);
    expect(row.prompt_body).toBe('my prompt');
    expect(row.spec_hash).toBe(SKILL_REFLECTION_MARKER_SEED_HASH);
    expect(row.updated_at.toISOString()).toBe(new Date(PAST).toISOString());
  });
});

describe('version 22 turns the untouched look-back on, once a week', () => {
  // In the PAST on purpose, as above.
  const PAST = '2020-01-01T00:00:00Z';
  const reflection = () => db.selectFrom('default_routines_v1').selectAll().where('name', '=', 'skill-reflection').executeTakeFirstOrThrow();
  /** A version-21 database whose row is the 2026-10-30 seed with `shape` on top, upgraded. Returns the row before and after. */
  const upgradeFromVersion21 = async (shape: Partial<{ prompt_body: string; spec_hash: string; enabled: boolean; description: string; every: string; seconds: number }> = {}) => {
    await runRoutinesMigration(db);
    const row = {
      prompt_body: SKILL_REFLECTION_DAILY_PROMPT, spec_hash: SKILL_REFLECTION_DAILY_SEED_HASH, enabled: false,
      description: SKILL_REFLECTION_DAILY_DESCRIPTION, every: '24h', seconds: 86400, ...shape,
    };
    await sql`UPDATE default_routines_v1
      SET prompt_body=${row.prompt_body}, spec_hash=${row.spec_hash}, enabled=${row.enabled}, description=${row.description},
          trigger_spec=${JSON.stringify({ kind: 'interval', every: row.every })}::jsonb, interval_seconds=${row.seconds}, updated_at=${PAST}
      WHERE name='skill-reflection'`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 22`.execute(db);
    const before = await reflection();
    await runRoutinesMigration(db);
    return { before, after: await reflection() };
  };

  it('knows the released 2026-10-30 seed by its exact text', () => {
    // The hash of the text that was released, so an edit to the frozen copy can't go unseen.
    expect(createHash('sha256').update(SKILL_REFLECTION_DAILY_PROMPT).digest('hex'))
      .toBe('c636b0c946c6349de2587b121de1b6233c9f7805dada6e185355c823b32284aa');
  });

  it.each([false, true])('a row that is still ours becomes the new seed (enabled=%s before)', async (enabled) => {
    const { after } = await upgradeFromVersion21({ enabled });
    expect(after).toMatchObject({
      enabled: true, trigger_spec: WEEKLY, interval_seconds: WEEK,
      prompt_body: SKILL_REFLECTION_PROMPT, spec_hash: SKILL_REFLECTION_SEED_HASH,
      silence_token: 'REFLECTION_DONE', conversation: 'per-fire',
    });
    expect(after.description).not.toBe(SKILL_REFLECTION_DAILY_DESCRIPTION);
    // Moved, so that refreshStale copies it into every agent's own row.
    expect(after.updated_at.getTime()).toBeGreaterThan(Date.parse(PAST));
  });

  it('an upgraded row and a fresh one are the same', async () => {
    const { after } = await upgradeFromVersion21();
    await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public`.execute(db);
    await runRoutinesMigration(db);
    const { created_at: _a, updated_at: _b, ...fresh } = await reflection();
    expect(after).toMatchObject(fresh);
  });

  // Saving the row in Admin sends the whole definition, so the hash is theirs even when the words are ours.
  it.each([
    { enabled: true, every: '24h', seconds: 86400 },
    { enabled: false, every: '48h', seconds: 172800 },
  ])('an admin who saved the row keeps their switch and rhythm ($enabled, $every), and gets the new words', async (theirs) => {
    const { after } = await upgradeFromVersion21({ ...theirs, spec_hash: 'h_admin' });
    expect(after).toMatchObject({
      enabled: theirs.enabled, trigger_spec: { kind: 'interval', every: theirs.every }, interval_seconds: String(theirs.seconds),
      spec_hash: 'h_admin', prompt_body: SKILL_REFLECTION_PROMPT,
    });
    expect(after.updated_at.getTime()).toBeGreaterThan(Date.parse(PAST));
  });

  it('leaves an admin’s own description alone', async () => {
    const { after } = await upgradeFromVersion21({ spec_hash: 'h_admin', description: 'Our weekly look-back.' });
    expect(after.description).toBe('Our weekly look-back.');
  });

  it.each([
    { enabled: true, spec_hash: 'h_admin' },
    { enabled: false, spec_hash: 'h_admin' },
    { enabled: false, spec_hash: SKILL_REFLECTION_DAILY_SEED_HASH },
  ])('leaves an admin’s own prompt alone, whole row ($enabled, $spec_hash)', async (theirs) => {
    const { before, after } = await upgradeFromVersion21({ ...theirs, prompt_body: 'my prompt' });
    expect(after).toEqual(before);
  });

  it('doesn’t bring it back for an admin who deleted it', async () => {
    await runRoutinesMigration(db);
    await db.deleteFrom('default_routines_v1').where('name', '=', 'skill-reflection').execute();
    await sql`DELETE FROM routines_schema_versions WHERE version = 22`.execute(db);
    await runRoutinesMigration(db);
    expect(await db.selectFrom('default_routines_v1').select('name').execute()).toEqual([{ name: 'heartbeat' }]);
  });

  it('an agent whose owner switched it off stays off, through the migration and the refresh after it', async () => {
    await runRoutinesMigration(db);
    await sql`INSERT INTO agent_default_routine_overrides_v1 (agent_id,default_routine_id,owner_user_id,enabled) VALUES ('off','skill-reflection','owner',false)`.execute(db);
    await upgradeFromVersion21();
    const store = createRoutinesStore(db);
    const now = new Date();
    await store.materializeMissing({ agents: [{ agentId: 'off', ownerUserId: 'owner' }, { agentId: 'on', ownerUserId: 'owner' }], now });
    await store.refreshStale({ now });
    expect(await store.isAgentDefaultEnabled({ agentId: 'off', defaultRoutineId: 'skill-reflection' })).toBe(false);
    const names = async (agentId: string) => (await store.list({ agentId })).map(r => r.name).sort();
    expect(await names('off')).toEqual(['heartbeat']);
    expect(await names('on')).toEqual(['heartbeat', 'skill-reflection']);
  });
});

describe('version 23 marks the runs that are a look-back', () => {
  // This branch's version 22 had the column for a while, so a development database may have it.
  it.each([
    ['a database from version 21', 21, false],
    ['one with version 22', 22, false],
    ['one with version 22 and the column', 22, true],
  ])('%s: by what each was accepted as. One it can’t place stays unknown', async (_name, from, hasColumn) => {
    await runRoutinesMigration(db);
    const store = createRoutinesStore(db);
    const now = new Date();
    await store.materializeMissing({ agents: ['a', 'b', 'c'].map(agentId => ({ agentId, ownerUserId: 'owner' })), now });
    const defaults = (await sql<{ agent_id: string; routine_id: string; name: string; revision: string }>`SELECT agent_id, routine_id, name, revision FROM routines_v1_definitions`.execute(db)).rows;
    const accept = async (agentId: string, name: string) => {
      const row = defaults.find(d => d.agent_id === agentId && d.name === name)!;
      return (await store.acceptDispatch({ agentId, routineId: row.routine_id, expectedRevision: row.revision, actorUserId: 'owner', requestId: `${agentId}-${name}`, source: 'tick', now }))!.accepted.dispatchId;
    };
    const lookBack = await accept('a', 'skill-reflection');
    const heartbeat = await accept('a', 'heartbeat');
    const noReceipt = await accept('b', 'skill-reflection');
    const theirs = 'theirs';
    await sql`INSERT INTO routines_v1_dispatches (dispatch_id, agent_id, routine_id, revision, req_id, accepted_at, trigger_source) VALUES (${theirs}, 'a', 'rtn_1', 'rev', 'r', ${now}, 'tick')`.execute(db);
    const marks = async () => Object.fromEntries((await db.selectFrom('routines_v1_dispatches').select(['dispatch_id', 'look_back']).execute()).map(row => [row.dispatch_id, row.look_back]));
    // Written down when it is accepted.
    expect(await marks()).toEqual({ [lookBack]: true, [heartbeat]: false, [noReceipt]: true, [theirs]: null });

    // As that version left them, with names that say something else by now.
    await sql`DELETE FROM routines_v1_requests WHERE agent_id='b'`.execute(db);
    await sql`UPDATE routines_v1_definitions SET name='weekly-news' WHERE agent_id='a' AND name='skill-reflection'`.execute(db);
    await sql`UPDATE routines_v1_definitions SET name='skill-reflection' WHERE agent_id='a' AND name='heartbeat'`.execute(db);
    if (!hasColumn) await sql`ALTER TABLE routines_v1_dispatches DROP COLUMN look_back`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version > ${from}`.execute(db);
    await runRoutinesMigration(db);
    // What was written down when it was accepted is never worked out again.
    const expected = { [lookBack]: true, [heartbeat]: false, [noReceipt]: hasColumn ? true : null, [theirs]: false };
    expect(await marks()).toEqual(expected);
    // And a run can be accepted.
    const c = defaults.find(d => d.agent_id === 'c' && d.name === 'heartbeat')!;
    await sql`UPDATE routines_v1_definitions SET definition_updated_at=now() WHERE agent_id='c'`.execute(db);
    const { dispatchId } = (await store.acceptDispatch({ agentId: 'c', routineId: c.routine_id, expectedRevision: c.revision, actorUserId: 'owner', requestId: 'later', source: 'tick', now }))!.accepted;
    expect(await marks()).toEqual({ ...expected, [dispatchId]: false });

    // A second pass changes nothing.
    await sql`DELETE FROM routines_schema_versions WHERE version > ${from}`.execute(db);
    await runRoutinesMigration(db);
    expect(await marks()).toEqual({ ...expected, [dispatchId]: false });
  });
});

describe('version 23 lets go of the defaults that were never due again', () => {
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;
  const REFLECTION = 'skill-reflection';
  const HEARTBEAT = 'heartbeat';
  /** The agents whose `name` is due at `now`, and has its run then. */
  const claim = async (name: string, now: Date) => {
    const store = createRoutinesStore(db);
    await store.refreshStale({ now });
    const due = await store.claimDue({ now, limit: 1000, claimWindowMinutes: 5, lookBackAgentIds: agents });
    for (const row of due) await store.advance({ agentId: row.agentId, routineId: row.routineId, expectedRevision: row.revision, nextRunAt: null, lastRunAt: now });
    return due.filter(row => row.name === name).map(row => row.agentId);
  };
  const agents = Array.from({ length: 96 }, (_unused, i) => `agent-${i}`);
  /**
   * Version 22 with 96 agents that have both defaults, last run 40 days ago. An admin
   * saved `name` since, and the copy each agent has is as old hosts wrote it: its time
   * went through a JS Date, so it is short of the microseconds.
   */
  const stuck = async (name: string) => {
    await runRoutinesMigration(db);
    const store = createRoutinesStore(db);
    const then = new Date(Date.now() - 40 * DAY);
    await store.materializeMissing({ agents: agents.map(agentId => ({ agentId, ownerUserId: 'owner' })), now: then });
    await sql`UPDATE routines_v1_definitions SET last_run_at=${then}`.execute(db);
    await sql`UPDATE default_routines_v1 SET prompt_body='theirs', spec_hash='h_admin', updated_at=date_trunc('milliseconds', now() - interval '39 days') + interval '456 microseconds' WHERE name=${name}`.execute(db);
    await sql`UPDATE routines_v1_definitions r SET prompt_body='theirs', spec_hash='h_admin', definition_updated_at=date_trunc('milliseconds', d.updated_at)
      FROM default_routines_v1 d WHERE d.default_routine_id=r.definition_id AND d.name=${name}`.execute(db);
    await sql`DELETE FROM routines_schema_versions WHERE version = 23`.execute(db);
  };

  it.each([[HEARTBEAT, 24], [REFLECTION, 168]])('%s: each agent has one run, spread over its %i hours, and then its own rhythm', async (name, hours) => {
    await stuck(name);
    await runRoutinesMigration(db);
    const released = Date.now();
    const at = (hour: number) => new Date(released + hour * HOUR);
    const first = await claim(name, at(0));
    expect(first.length).toBeLessThan(8);
    const ran = [...first];
    let most = first.length;
    const step = hours / 24;
    for (let i = 1; i <= 24; i++) {
      const now = await claim(name, at(i * step));
      most = Math.max(most, now.length);
      ran.push(...now);
    }
    expect([...ran].sort()).toEqual([...agents].sort());
    expect(most).toBeLessThan(14);
    // From here on they run a full interval after that first one, as ever.
    expect((await claim(name, at(hours + step))).length).toBeLessThan(14);
  });

  it('leaves alone a copy that is right, and one that is really old', async () => {
    await runRoutinesMigration(db);
    const store = createRoutinesStore(db);
    await store.materializeMissing({ agents: [{ agentId: 'a', ownerUserId: 'owner' }], now: new Date() });
    // Saved after the copy was made: this one is for the next refresh, with the new words.
    await sql`UPDATE default_routines_v1 SET prompt_body='theirs', updated_at=now() + interval '1 second' WHERE name=${HEARTBEAT}`.execute(db);
    const copies = async () => (await sql`SELECT name, definition_updated_at::text, prompt_body FROM routines_v1_definitions ORDER BY name`.execute(db)).rows;
    const before = await copies();
    await sql`DELETE FROM routines_schema_versions WHERE version = 23`.execute(db);
    await runRoutinesMigration(db);
    expect(await copies()).toEqual(before);
  });

  it('versions 22 and 23 together: an agent that had the look-back already gets the new one, and runs it', async () => {
    await runRoutinesMigration(db);
    const store = createRoutinesStore(db);
    // An admin had turned the old one on, so its agent has a copy.
    await sql`UPDATE default_routines_v1 SET prompt_body=${SKILL_REFLECTION_DAILY_PROMPT}, spec_hash='h_admin', enabled=true WHERE name=${REFLECTION}`.execute(db);
    await store.materializeMissing({ agents: [{ agentId: 'a', ownerUserId: 'owner' }], now: new Date(Date.now() - 40 * DAY) });
    await sql`DELETE FROM routines_schema_versions WHERE version > 21`.execute(db);
    await runRoutinesMigration(db);
    const now = new Date(Date.now() + 7 * DAY);
    await store.refreshStale({ now });
    const [due] = (await store.claimDue({ now, limit: 10, claimWindowMinutes: 5, lookBackAgentIds: ['a'] })).filter(row => row.name === REFLECTION);
    expect(due).toMatchObject({ agentId: 'a', promptBody: SKILL_REFLECTION_PROMPT });
  });
});
