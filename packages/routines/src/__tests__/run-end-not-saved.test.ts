import { sql } from 'kysely';
import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoutineDefinitionSchema, type RoutineView } from '@ax/routines-contract';
import type { AgentContext, HookBus, ToolCall } from '@ax/core';
import { createRepeatDeliveryStore } from '../repeat-deliveries.js';
import { createRoutinesStore, RUN_INTERRUPTED } from '../store.js';
import { failQueries, loseCommitAnswer } from './support/fail-query.js';
import { createCheckInHarness, routineRunner, TASK_DEFINITION } from './support/check-in.js';
import { createRoutineHarness, type RoutineHarness } from './support/routine-harness.js';

// A run's end that the database couldn't take when the run ended, through the real plugin and Postgres.

let h: RoutineHarness;
let restoreQueries: (() => void) | undefined;
let releaseHeld: (() => void) | undefined;
afterEach(async () => {
  restoreQueries?.();
  restoreQueries = undefined;
  releaseHeld?.();
  releaseHeld = undefined;
  vi.restoreAllMocks();
  await h?.close();
});

const JOB = { name: 'Job', promptBody: 'Do it.', silenceToken: 'QUIET', trigger: { kind: 'interval', every: '1h' } };
const REPORT = { status: 'on-track', update: 'Nothing waits.', ask: null } as const;
const WRITES_AN_END = /insert into "routines_v1_fires"/;
const REFUSED = Object.assign(new Error('PRIVATE pg text at 10.0.0.7'), { code: '57P01' });

const create = (definition: object, requestId = 'create') => h.bus.call<unknown, RoutineView>('routines:create', h.owner, {
  agentId: h.agentId, requestId, definition: RoutineDefinitionSchema.parse(definition),
});
const start = (view: RoutineView, requestId: string) => h.bus.call<unknown, { status: string }>('routines:fire-now', h.owner, {
  agentId: view.agentId, routineId: view.routineId, expectedRevision: view.revision, requestId,
});
const runs = (view: RoutineView) => createRoutinesStore(h.db).recentFires({ agentId: view.agentId, routineId: view.routineId, actorUserId: h.owner.userId });
const endTurn = (ctx: AgentContext, bus: HookBus, text: string) =>
  bus.fire('chat:turn-end', ctx, { reqId: ctx.reqId, contentBlocks: [{ type: 'text', text }], turnId: 'turn' });
/**
 * How many tries to write an end have begun. Call it late in the run: binding a run to its conversation begins with the same
 * statement. And before `failQueries`, so that putting that one back leaves the count in place.
 */
function countTries(): () => number {
  const query = vi.spyOn(pg.Client.prototype, 'query');
  return () => query.mock.calls.filter(([text]) => text as unknown as string === 'select "agent_id" from "routines_v1_dispatches" where "dispatch_id" = $1').length;
}
/** How many tries the host's log says have failed. */
function countFailedTries(): () => number {
  const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  return () => out.mock.calls.filter(([line]) => String(line).includes('"routines_run_end_not_saved"')).length;
}

describe('an end the database refuses once', () => {
  it("a check-in's is saved a moment later with its report, and only then can the next one start", async () => {
    const tasks = await createCheckInHarness();
    h = tasks;
    const task = await create(TASK_DEFINITION);
    await tasks.checkIn(task, 'first', async ctx => {
      await h.bus.call<ToolCall, unknown>('tool:execute:routine_report', routineRunner(ctx), { id: 'report', name: 'routine_report', input: REPORT });
      restoreQueries = failQueries(WRITES_AN_END, REFUSED);
    });
    expect(await runs(task)).toEqual([]);
    await expect(start(task, 'too-early')).rejects.toMatchObject({ toolCode: 'busy' });
    await expect.poll(() => runs(task)).toMatchObject([{ status: 'ok', error: null, conversationId: 'conversation', report: REPORT }]);
    await tasks.checkIn(task, 'second', async () => {});
    await expect.poll(async () => (await runs(task)).length).toBe(2);
  });

  it.each([
    ['answers', async (ctx: AgentContext, bus: HookBus) => { await endTurn(ctx, bus, 'done'); return { kind: 'complete' }; }, { status: 'ok', error: null }],
    ['has nothing to say', async (ctx: AgentContext, bus: HookBus) => { await endTurn(ctx, bus, 'QUIET'); return { kind: 'complete' }; }, { status: 'silenced', error: null }],
    ['is stopped', async () => ({ kind: 'terminated', reason: 'stopped' }), { status: 'error', error: 'This run failed because of a problem on our side (code: stopped).' }],
  ])("three runs of a repeat job, when each %s, give their places back", async (_name, invoke, outcome) => {
    h = await createRoutineHarness({ invoke: async (ctx, bus) => {
      await bus.fire('chat:connectors-skipped', ctx, { reqId: ctx.reqId, connectors: [{ connectorId: 'gmail', name: 'Gmail', reason: 'not-signed-in' }] });
      return invoke(ctx, bus);
    } });
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const job = await create(JOB);
    restoreQueries = failQueries(WRITES_AN_END, REFUSED, 3);
    for (const id of ['one', 'two', 'three']) await start(job, id);
    await expect.poll(async () => (await runs(job)).length).toBe(3);
    for (const run of await runs(job)) expect(run).toMatchObject({ ...outcome, warning: expect.stringContaining('Gmail') });
    await expect(start(job, 'four')).resolves.toEqual({ status: 'ok' });
  });
});

/** Every run of this host's own that is still open. */
const openRuns = () => h.db.selectFrom('routines_v1_dispatches').selectAll().where('completed_at', 'is', null).execute();
/** An accepted run of this host's that nothing started: what a lost answer to the accept, or a failure right after it, leaves. */
async function acceptWithoutStarting(view: RoutineView, requestId: string) {
  const { executor_id } = await h.db.selectFrom('routines_v1_dispatches').select('executor_id').where('executor_id', 'is not', null).limit(1).executeTakeFirstOrThrow();
  const accepted = await createRoutinesStore(h.db, executor_id!).acceptDispatch({
    agentId: view.agentId, routineId: view.routineId, expectedRevision: view.revision, actorUserId: h.owner.userId, source: 'manual', requestId, now: new Date(),
  });
  return accepted!.accepted;
}

describe('an accepted run that was never started', () => {
  it("isn't renewed by its host: the lease runs out, it reads as interrupted, and the next check-in can start", async () => {
    const tasks = await createCheckInHarness();
    h = tasks;
    const task = await create(TASK_DEFINITION);
    await tasks.checkIn(task, 'first', async () => {});
    await expect.poll(openRuns).toEqual([]);
    await acceptWithoutStarting(task, 'lost');
    // Long enough for the host's first heartbeat, which comes a second after it starts.
    await sql`UPDATE routines_v1_dispatches SET lease_expires_at = clock_timestamp() + interval '3 seconds' WHERE completed_at IS NULL`.execute(h.db);
    await expect(start(task, 'too-early')).rejects.toMatchObject({ toolCode: 'busy' });
    await expect.poll(() => runs(task)).toMatchObject([{ status: 'error', error: RUN_INTERRUPTED }, { status: 'ok' }]);
    await tasks.checkIn(task, 'second', async () => {});
  });
});

/** Holds the host's calls of `hook` until the test is over. Resolves when the first one has come. */
function hold(hook: string): Promise<void> {
  const callJoined = h.bus.callJoined.bind(h.bus);
  const released = new Promise<void>(resolve => { releaseHeld = resolve; });
  return new Promise(held => {
    vi.spyOn(h.bus, 'callJoined').mockImplementation(async (name, ctx, input) => {
      if (name === hook) { held(); await released; }
      return callJoined(name, ctx, input);
    });
  });
}

describe('a run that is still going is renewed by its host', () => {
  /** Its lease, nearly over, is a long one again after the host's next heartbeat. Recovery's own extension is ten seconds. */
  async function expectRenewed(): Promise<void> {
    await sql`UPDATE routines_v1_dispatches SET lease_expires_at = clock_timestamp() + interval '20 seconds'`.execute(h.db);
    const renewed = () => h.db.selectFrom('routines_v1_dispatches').select(sql<boolean>`lease_expires_at > clock_timestamp() + interval '60 seconds'`.as('renewed')).execute();
    await expect.poll(renewed).toEqual([{ renewed: true }]);
  }

  it('while its agent works', async () => {
    const tasks = await createCheckInHarness();
    h = tasks;
    const task = await create(TASK_DEFINITION);
    await tasks.checkIn(task, 'long', expectRenewed);
  });

  it('while its app update is read, before it starts', async () => {
    h = await createRoutineHarness();
    const job = await create({ ...JOB, trigger: { kind: 'webhook', path: '/updates' } });
    const reading = hold('blob:get');
    const row = (await createRoutinesStore(h.db).findOne(job))!;
    await createRepeatDeliveryStore(h.db, 'receiver').admit({ row, payload: { title: 'New' }, deliveryId: 'one', now: new Date(), signature: null },
      bytes => h.bus.call('blob:put-internal', h.owner, { bytes }));
    await reading;
    await expectRenewed();
  });

  it('while its conversation is opened', async () => {
    h = await createRoutineHarness();
    const job = await create(JOB);
    const opening = hold('conversations:create');
    const started = start(job, 'slow');
    await opening;
    await expectRenewed();
    releaseHeld!();
    await started;
  });

  it('while its silent turn is hidden, after its agent has answered', async () => {
    let answered = false;
    h = await createRoutineHarness({ invoke: async (ctx, bus) => {
      const hiding = hold('conversations:drop-turn');
      void endTurn(ctx, bus, 'QUIET');
      await hiding;
      answered = true;
      return { kind: 'complete' };
    } });
    const job = await create(JOB);
    await start(job, 'quiet');
    await expect.poll(() => answered).toBe(true);
    await expectRenewed();
  });
});

describe('an end the database refuses for some minutes', () => {
  it("is still the run's own end, though its lease ran out in the meantime", async () => {
    const tasks = await createCheckInHarness();
    h = tasks;
    const task = await create(TASK_DEFINITION);
    const failedTries = countFailedTries();
    await tasks.checkIn(task, 'first', async ctx => {
      await h.bus.call<ToolCall, unknown>('tool:execute:routine_report', routineRunner(ctx), { id: 'report', name: 'routine_report', input: REPORT });
      // Everything this process sends fails, its heartbeat too. Only this test's own statement gets through.
      restoreQueries = failQueries(/^(?!\/\* the test \*\/)/, REFUSED, Infinity);
    });
    await sql`/* the test */ UPDATE routines_v1_dispatches SET lease_expires_at = clock_timestamp() - interval '5 minutes'`.execute(h.db);
    // The run's session is over, so recovery would end the run at once if it took it for an abandoned one. The pause
    // after the second failed try is two seconds, and recovery looks every second: it comes first.
    h.setAttended(false);
    await expect.poll(failedTries).toBe(2);
    restoreQueries!();
    await expect.poll(() => runs(task)).toMatchObject([{ status: 'ok', error: null, report: REPORT }]);
  });
});

describe('a second try', () => {
  it('changes nothing when the first one was saved and only its answer was lost: one row, one missed check-in', async () => {
    const tasks = await createCheckInHarness();
    h = tasks;
    const task = await create(TASK_DEFINITION);
    let tries!: () => number;
    const failedTries = countFailedTries();
    await tasks.checkIn(task, 'silent', async () => { tries = countTries(); restoreQueries = loseCommitAnswer(WRITES_AN_END, REFUSED); });
    await expect.poll(() => tries()).toBe(2);
    await h.shutdownRoutines();
    expect(failedTries()).toBe(1);
    expect(await runs(task)).toHaveLength(1);
    expect((await createRoutinesStore(h.db).findOne(task))?.noRecentUpdate).toMatchObject({ inARow: 1, reason: 'no-report' });
  });

  it("doesn't hide the silent turn or its conversation again", async () => {
    h = await createRoutineHarness({ invoke: async (ctx, bus) => { await endTurn(ctx, bus, 'QUIET'); return { kind: 'complete' }; } });
    const job = await create(JOB);
    const calls = vi.spyOn(h.bus, 'call');
    restoreQueries = failQueries(WRITES_AN_END, REFUSED);
    await start(job, 'quiet');
    await expect.poll(() => runs(job)).toMatchObject([{ status: 'silenced' }]);
    for (const hook of ['conversations:drop-turn', 'conversations:hide']) expect(calls.mock.calls.filter(([called]) => called === hook), hook).toHaveLength(1);
  });

  it("leaves an end that somebody else wrote in the meantime as it is", async () => {
    const tasks = await createCheckInHarness();
    h = tasks;
    const task = await create(TASK_DEFINITION);
    let tries!: () => number;
    const failedTries = countFailedTries();
    await tasks.checkIn(task, 'first', async () => { tries = countTries(); restoreQueries = failQueries(WRITES_AN_END, REFUSED); });
    const [open] = await openRuns();
    const theirs = { status: 'error', error: RUN_INTERRUPTED, conversationId: null, renderedPrompt: null, warning: null, miss: 'interrupted' } as const;
    expect(await createRoutinesStore(h.db).finishDispatch({ dispatchId: open!.dispatch_id, outcome: theirs })).toBe(true);
    await expect.poll(() => tries()).toBe(3);
    await h.shutdownRoutines();
    expect(failedTries()).toBe(1);
    expect(await runs(task)).toMatchObject([{ status: 'error', error: RUN_INTERRUPTED }]);
    expect((await createRoutinesStore(h.db).findOne(task))?.noRecentUpdate).toMatchObject({ inARow: 1, reason: 'interrupted' });
  });

  it('brings nothing of a deleted agent back', async () => {
    const tasks = await createCheckInHarness();
    h = tasks;
    const task = await create(TASK_DEFINITION);
    let tries!: () => number;
    await tasks.checkIn(task, 'first', async () => { tries = countTries(); restoreQueries = failQueries(WRITES_AN_END, REFUSED); });
    await h.bus.call('agents:delete', h.owner, { agentId: h.agentId, actor: { userId: h.owner.userId, isAdmin: false } });
    await expect.poll(() => tries()).toBe(2);
    await h.shutdownRoutines();
    for (const table of ['routines_v1_fires', 'routines_v1_dispatches', 'routines_v1_definitions'] as const) {
      expect(await h.db.selectFrom(table).selectAll().where('agent_id', '=', h.agentId).execute(), table).toEqual([]);
    }
  });
});

describe('a host that stops with an end it has not saved', () => {
  /** A check-in whose end the database refuses for as long as this host runs. Resolves when the host's routines have stopped. */
  async function stoppedHost(): Promise<RoutineView> {
    const tasks = await createCheckInHarness();
    h = tasks;
    const task = await create(TASK_DEFINITION);
    await tasks.checkIn(task, 'first', async () => { restoreQueries = failQueries(WRITES_AN_END, REFUSED, Infinity); });
    await h.shutdownRoutines();
    restoreQueries!();
    expect(await openRuns()).toHaveLength(1);
    return task;
  }
  async function nextHost(): Promise<void> {
    const before = h;
    h = await before.successor();
    await before.close();
  }

  it('leaves the run to the next one, which records it as interrupted when it starts', async () => {
    const task = await stoppedHost();
    await nextHost();
    expect(await runs(task)).toMatchObject([{ status: 'error', error: RUN_INTERRUPTED }]);
    await start(task, 'second');
    await expect.poll(async () => (await runs(task)).length).toBe(2);
  });

  it('leaves it to the lease when it was killed: the run stays open until that runs out, and then reads as interrupted', async () => {
    const task = await stoppedHost();
    // A killed host doesn't let go of its runs.
    await sql`UPDATE routines_v1_dispatches SET executor_released = false, lease_expires_at = clock_timestamp() + interval '3 seconds'`.execute(h.db);
    await nextHost();
    h.setAttended(false);
    await expect(start(task, 'too-early')).rejects.toMatchObject({ toolCode: 'busy' });
    await expect.poll(() => runs(task)).toMatchObject([{ status: 'error', error: RUN_INTERRUPTED }]);
    await start(task, 'second');
    await expect.poll(async () => (await runs(task)).length).toBe(2);
  });

  it('waits for the try that is under way', async () => {
    const tasks = await createCheckInHarness();
    h = tasks;
    const task = await create(TASK_DEFINITION);
    let release!: () => void;
    const released = new Promise<void>(resolve => { release = resolve; });
    let holder: Promise<void> | undefined;
    await tasks.checkIn(task, 'first', async () => {
      await new Promise<void>(locked => {
        // The lock every write about this agent takes first. Letting go of the runs, the last step of a shutdown, doesn't.
        holder = h.db.transaction().execute(async trx => {
          await sql`SELECT pg_advisory_xact_lock(hashtextextended(${h.agentId}, 18427132))`.execute(trx);
          locked();
          await released;
        });
      });
      // The first try fails before it reaches the lock. The second waits for it.
      restoreQueries = failQueries(/^select "agent_id" from "routines_v1_dispatches" where "dispatch_id" = \$1$/, REFUSED);
    });
    const waiting = async () => (await sql`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'SELECT pg_advisory_xact_lock_shared(%18427132%'`.execute(h.db)).rows.length;
    await expect.poll(waiting).toBe(1);
    let stopped = false;
    const stopping = h.shutdownRoutines().then(() => { stopped = true; });
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(stopped).toBe(false);
    release();
    await Promise.all([holder, stopping]);
    expect(await runs(task)).toMatchObject([{ status: 'ok', error: null }]);
  });
});
