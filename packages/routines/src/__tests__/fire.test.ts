import { afterEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import { createLogger, HookBus, makeAgentContext, PluginError, type AgentContext } from '@ax/core';
import { RoutineDefinitionSchema, RoutinePatchSchema } from '@ax/routines-contract';
import { connectorsSkippedPayload } from '@ax/chat-orchestrator';
import { checkInBrief } from '../brief.js';
import { createFireRoutine, runFailedText, stashConnectorsSkipped, warningFor, type PendingFire, type PendingFires } from '../fire.js';
import { captureExpectedStderr } from './support/expected-diagnostics.js';
import { fixture, createInput, now } from './store-fixture.js';
import { purgeRoutineAgent } from '../cleanup.js';
import { createRunEnds } from '../run-ends.js';
import { RUN_CLOSED, RUN_INTERRUPTED } from '../store.js';
import { renderCheckInMessage } from '../checkin-message.js';
import type { FireReport, StoredReply, StoredRoutine } from '../types.js';
const f = fixture();
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); vi.restoreAllMocks(); });
/** TASK-1031: what the owner sees for a host failure: fixed words, never the error's text. */
const RUN_FAILED = 'This run failed because of a problem on our side.';
/** fire builds its own ctx, so its log lines are read off stdout. */
async function stdoutOf(run: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  });
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
  return lines.flatMap((l) => l.split('\n')).filter((l) => l.startsWith('{'));
}
function sampleRow(): StoredRoutine { return { ...createInput().definition, agentId: 'a', routineId: 'r', revision: 'v', ownerUserId: 'owner', definitionId: null, definitionUpdatedAt: null, nextRunAt: null, lastRunAt: null, lastStatus: null, lastError: null, lastWarning: null, task: null, noRecentUpdate: null, steps: [], finishBy: null, finishByTimeZone: null, done: null }; }
async function setup(options: {
  resolveError?: PluginError;
  invoke?: (ctx: AgentContext, bus: HookBus) => Promise<unknown>;
  grace?: number;
  definition?: object;
  bind?: () => Promise<void>;
  /** TASK-1031. Stands in for the store's write of the fire's row. */
  finish?: () => Promise<boolean>;
  reports?: () => Promise<Array<{ firedAt: Date; report: FireReport }>>;
  replies?: (input: { agentId: string; routineId: string; actorUserId: string; limit: number }) => Promise<StoredReply[]>;
  /** TASK-991. Stands in for the store's read of the routine's last completed run. */
  lastCompletedRun?: (input: { agentId: string; routineId: string; actorUserId: string }) => Promise<Date | null>;
  /** TASK-921. Stands in for the store's read of when the task's newest run that reported started. */
  lastReportedRun?: (input: { agentId: string; routineId: string; actorUserId: string }) => Promise<Date | null>;
  /** TASK-951. The finish date the owner sets on the task before its run is accepted. */
  finishBy?: string;
  /** TASK-955. The time zone that date is set from. */
  finishByTimeZone?: string;
} = {}) {
  const overrides = options.definition ?? {};
  const patch = Object.keys(overrides).length === 0 ? {} : RoutinePatchSchema.parse(overrides);
  const row = await f.store.createAuthored({ ...createInput(), definition: RoutineDefinitionSchema.parse({ ...createInput().definition, ...patch }) });
  if (options.finishBy !== undefined) {
    const finishByTimeZone = options.finishByTimeZone ?? null;
    expect(await f.store.setFinishBy({ agentId: row.agentId, routineId: row.routineId, actorUserId: 'owner', finishBy: options.finishBy, finishByTimeZone }))
      .toEqual({ finishBy: options.finishBy, finishByTimeZone });
  }
  const accepted = (await f.store.acceptDispatch({ ...row, expectedRevision: row.revision, actorUserId: 'owner', requestId: 'fire', source: 'manual', now }))!.accepted;
  const bus = new HookBus();
  const pending: PendingFires = new Map();
  const invoked = vi.fn(async (ctx: AgentContext, _input?: unknown) => options.invoke ? options.invoke(ctx, bus) : { kind: 'complete' });
  const conversation = vi.fn(async () => ({ conversationId: 'c' }));
  const shared = vi.fn(async () => ({ conversation: { conversationId: 'c' }, created: false }));
  bus.registerService('agents:resolve', 'test', async () => { if (options.resolveError)
    throw options.resolveError; return { agent: { id: 'a', displayName: 'Bob' } }; });
  bus.registerService('agent:invoke', 'test', invoked);
  bus.registerService('conversations:create', 'test', conversation);
  bus.registerService('conversations:find-or-create', 'test', shared);
  bus.registerService('credentials:delete', 'test', async () => undefined);
  const store = { ...f.store, ...(options.bind ? { bindDispatchConversation: options.bind } : {}), ...(options.finish ? { finishDispatch: options.finish } : {}), ...(options.reports ? { recentReports: options.reports } : {}),
    ...(options.replies ? { recentReplies: options.replies } : {}), ...(options.lastCompletedRun ? { lastCompletedRun: options.lastCompletedRun } : {}),
    ...(options.lastReportedRun ? { lastReportedRun: options.lastReportedRun } : {}) };
  const { end: endRun } = createRunEnds({ store, stopping: () => false, logger: createLogger({ reqId: 'run-ends' }) });
  const fire = createFireRoutine({ bus, pending, store, endRun, purgeAgent: agentId => purgeRoutineAgent({ bus, store: f.store, pending, agentId }), turnEndGraceMs: options.grace ?? 60000 });
  cleanups.push(async () => { pending.clear(); await fire.shutdown(); });
  return { bus, row, accepted, pending, invoked, conversation, shared, fire };
}
describe('accepted DB fire dispatch', () => {
  it('uses durable request identity and real execution owner, with routine origin and label', async () => {
    const h = await setup();
    const result = await h.fire(h.accepted);
    expect(result.recordedAtTurnEnd).toBe(true);
    expect(h.invoked.mock.calls[0]![0]).toMatchObject({ reqId: h.accepted.reqId, userId: 'owner', agentId: 'a', source: 'routine', triggerLabel: h.row.name });
    expect(h.pending.get(h.accepted.reqId)).toMatchObject({ dispatchId: h.accepted.dispatchId, agentName: 'Bob', skips: [], brief: 'waiting' });
    expect(await f.store.recentFires(h.row)).toEqual([]);
  });
  it('preserves shared conversation externalKey as the opaque routine identity', async () => {
    const h = await setup({ definition: { conversation: 'shared' } });
    await h.fire(h.accepted);
    expect(h.shared.mock.calls[0]).toBeDefined();
    expect(h.shared).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ externalKey: h.row.routineId }));
  });
  it('renders webhook payload once into the user prompt', async () => {
    const h = await setup({ definition: { promptBody: 'Review {{payload.title}}' } });
    await h.fire(h.accepted, { deliveryId: 'delivery_1', payload: { title: 'literal {{payload.title}}' } });
    expect(h.pending.get(h.accepted.reqId)?.renderedPrompt).toBe('Review literal {{payload.title}}');
  });
  it('binds the run\'s conversation onto its dispatch before the agent is invoked', async () => {
    let seen: { run: { dispatchId: string } | null } | undefined;
    const h = await setup({ invoke: async ctx => { seen = await f.store.findOpenDispatchByConversation({ agentId: ctx.agentId, conversationId: ctx.conversationId! }); return { kind: 'complete' }; } });
    await h.fire(h.accepted);
    await expect.poll(() => seen).not.toBeUndefined();
    expect(seen?.run?.dispatchId).toBe(h.accepted.dispatchId);
    const bound = await sql<{ conversation_id: string | null }>`SELECT conversation_id FROM routines_v1_dispatches WHERE dispatch_id = ${h.accepted.dispatchId}`.execute(f.db);
    expect(bound.rows[0]?.conversation_id).toBe('c');
  });
  it('binds a shared conversation too', async () => {
    let seen: { run: { dispatchId: string } | null } | undefined;
    const h = await setup({ definition: { conversation: 'shared' }, invoke: async ctx => { seen = await f.store.findOpenDispatchByConversation({ agentId: ctx.agentId, conversationId: ctx.conversationId! }); return { kind: 'complete' }; } });
    await h.fire(h.accepted);
    await expect.poll(() => seen).not.toBeUndefined();
    expect(seen?.run?.dispatchId).toBe(h.accepted.dispatchId);
    const bound = await sql<{ conversation_id: string | null }>`SELECT conversation_id FROM routines_v1_dispatches WHERE dispatch_id = ${h.accepted.dispatchId}`.execute(f.db);
    expect(bound.rows[0]?.conversation_id).toBe('c');
  });
  it('a bind failure fails the fire before the agent runs', async () => {
    const h = await setup({ bind: async () => { throw new Error('database unavailable'); } });
    const result = await h.fire(h.accepted);
    expect(result).toMatchObject({ status: 'error', error: RUN_FAILED, conversationId: null, renderedPrompt: null });
    expect(h.invoked).not.toHaveBeenCalled();
    expect(h.pending.size).toBe(0);
    expect(await f.store.recentFires(h.row)).toMatchObject([{ status: 'error', error: RUN_FAILED }]);
  });
  // TASK-1031: a hook failure's code reaches the owner. TASK-1058: the log gets its codes too, never its message.
  it('records a hook failure as fixed words and its code, and logs codes only', async () => {
    const h = await setup({ resolveError: new PluginError({ code: 'forbidden', plugin: 'teams', hookName: 'teams:is-member', message: 'PRIVATE pg text at 10.0.0.7' }) });
    const lines = await stdoutOf(() => h.fire(h.accepted).then(() => undefined));
    const [fire] = await f.store.recentFires(h.row);
    expect(fire).toMatchObject({ status: 'error', error: 'This run failed because of a problem on our side (code: forbidden).' });
    expect((await f.store.findOne(h.row))?.lastError).toBe('This run failed because of a problem on our side (code: forbidden).');
    const logged = lines.filter((l) => l.includes('routines_fire_failed')).map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ level: 'error', code: 'forbidden', routineId: h.row.routineId });
    expect(logged[0]).not.toHaveProperty('err');
    expect(lines.join('\n')).not.toMatch(/PRIVATE|10\.0\.0\.7/);
  });
  it('a bind refused because the run closed keeps the store\'s own sentence', async () => {
    const h = await setup({ bind: async () => { throw new Error(RUN_CLOSED); } });
    expect(await h.fire(h.accepted)).toMatchObject({ status: 'error', error: RUN_CLOSED });
    expect((await f.store.recentFires(h.row))[0]?.error).toBe(RUN_CLOSED);
  });
  it('still logs the original failure when recording it fails too', async () => {
    const h = await setup({
      resolveError: new PluginError({ code: 'forbidden', plugin: 'teams', message: 'denied' }),
      finish: async () => { throw new Error('database unavailable'); },
    });
    // The caller hears how the run went. Its row is written later (run-ends.ts).
    const lines = await stdoutOf(() => expect(h.fire(h.accepted)).resolves.toMatchObject({ status: 'error', error: 'This run failed because of a problem on our side (code: forbidden).' }));
    const logged = lines.filter((l) => l.includes('routines_fire_failed')).map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ level: 'error', code: 'forbidden' });
  });
  it('a closed run is logged as a warning, not an error', async () => {
    const h = await setup({ bind: async () => { throw new Error(RUN_CLOSED); } });
    const lines = await stdoutOf(() => h.fire(h.accepted).then(() => undefined));
    const logged = lines.filter((l) => l.includes('routines_fire_failed')).map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(logged).toHaveLength(1);
    expect(logged[0]?.level).toBe('warn');
  });
  it('a hostile message getter still records the run', async () => {
    const hostile = new PluginError({ code: 'forbidden', plugin: 'teams', message: 'denied' });
    Object.defineProperty(hostile, 'message', { get() { throw new Error('getter'); } });
    const h = await setup({ resolveError: hostile });
    const lines = await stdoutOf(() => h.fire(h.accepted).then(() => undefined));
    expect((await f.store.recentFires(h.row))[0]?.error).toBe('This run failed because of a problem on our side (code: forbidden).');
    // The log line survives too, with its codes and without the unreadable error.
    const logged = lines.filter((l) => l.includes('routines_fire_failed')).map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ code: 'forbidden' });
    expect(logged[0]).not.toHaveProperty('errUnreadable');
  });
  it('a log line that throws neither rejects the fire nor costs the run its row', async () => {
    const h = await setup({ resolveError: new PluginError({ code: 'forbidden', plugin: 'teams', message: 'denied' }) });
    // TASK-1058: the line carries codes only, so no getter on the error is read; the logger's write is what throws.
    let thrown = 0;
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      if (String(chunk).includes('routines_fire_failed')) { thrown += 1; throw new Error('stdout closed'); }
      return true;
    });
    try {
      await expect(h.fire(h.accepted)).resolves.toMatchObject({ status: 'error' });
    } finally {
      spy.mockRestore();
    }
    expect(thrown).toBe(1); // the write really threw, so logFault's catch was reached
    expect((await f.store.recentFires(h.row))[0]).toMatchObject({ status: 'error', error: 'This run failed because of a problem on our side (code: forbidden).' });
  });
  it("a run that can't be recorded after its invoke writes codes, not the message (TASK-1058)", async () => {
    const h = await setup({
      finish: async () => { throw Object.assign(new Error('PRIVATE pg text at 10.0.0.7'), { code: '57P01' }); },
      invoke: async () => ({ kind: 'terminated', reason: 'stopped' }),
    });
    const diagnostic = captureExpectedStderr((m) => m.startsWith('[ax/routines] '));
    const lines = await stdoutOf(async () => { await h.fire(h.accepted); await h.fire.shutdown(); }).finally(diagnostic.restore);
    expect(lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.msg === 'routines_run_end_not_saved'))
      .toEqual([expect.objectContaining({ level: 'warn', dispatchId: h.accepted.dispatchId, code: '57P01', name: 'Error' })]);
    expect([...diagnostic.messages, ...lines].join('')).not.toMatch(/PRIVATE|10\.0\.0\.7/);
  });
  it('a webhook fire logs codes only', async () => {
    const h = await setup({ resolveError: new PluginError({ code: 'forbidden', plugin: 'teams', message: 'PRIVATE' }) });
    const lines = await stdoutOf(() => h.fire({ ...h.accepted, source: 'webhook' }).then(() => undefined));
    expect((await f.store.recentFires(h.row))[0]?.error).toBe('This app update could not run.');
    const logged = lines.filter((l) => l.includes('routines_fire_failed'));
    expect(logged).toHaveLength(1);
    expect(logged[0]).not.toContain('PRIVATE');
    expect(JSON.parse(logged[0]!)).toMatchObject({ code: 'forbidden' });
  });
  it('an invoke that throws records fixed words, not its message', async () => {
    const h = await setup({ invoke: async () => { throw Object.assign(new Error('PRIVATE runner text'), { code: 'ECONNRESET' }); } });
    const diagnostic = captureExpectedStderr(message => message.startsWith(`[ax/routines] agent:invoke failed for a/${h.row.routineId}:`));
    const lines = await stdoutOf(async () => {
      await h.fire(h.accepted);
      await expect.poll(async () => (await f.store.recentFires(h.row)).length).toBe(1);
    });
    expect((await f.store.recentFires(h.row))[0]?.error).toBe('This run failed because of a problem on our side (code: ECONNRESET).');
    expect(diagnostic.messages.join('')).not.toContain('PRIVATE');
    const logged = lines.filter((l) => l.includes('routines_fire_invoke_failed')).map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ level: 'error', code: 'unknown', causeCode: 'ECONNRESET' });
  });
  it.each(['forbidden', 'not-found'])('records %s from another provider without purging a live agent', async (code) => {
    const h = await setup({ resolveError: new PluginError({ code, plugin: 'teams', hookName: 'teams:is-member', message: 'denied' }) });
    expect((await h.fire(h.accepted)).status).toBe('error');
    expect(h.invoked).not.toHaveBeenCalled();
    expect(await f.store.findOne(h.row)).not.toBeNull();
    expect((await f.store.recentFires(h.row))[0]?.status).toBe('error');
  });
  it('purges only exact agents:resolve not-found, including pending correlations and HMAC cleanup', async () => {
    const h = await setup({ definition: { trigger: { kind: 'webhook', path: '/hook', hmac: { header: 'sig' } } }, resolveError: new PluginError({ code: 'not-found', plugin: 'agents', hookName: 'agents:resolve', message: 'gone' }) });
    h.pending.set('other', { row: h.row, dispatchId: 'other', conversationId: 'c', source: 'manual', renderedPrompt: 'p', agentName: null, skips: [], brief: 'waiting', acceptedAt: now, onTurnEnd: async () => { } });
    expect((await h.fire(h.accepted)).agentGone).toBe(true);
    expect(h.pending.size).toBe(0);
    expect(await f.store.findOne(h.row)).toBeNull();
    expect(await f.store.recentFires({ agentId: h.row.agentId, routineId: h.row.routineId, actorUserId: 'owner' })).toEqual([]);
    expect(await f.store.pendingCleanup({ limit: 10 })).toEqual([]);
  });
  // TASK-1036: an error's getters are arbitrary. Reading them must not cost the run its row,
  // and an error that can't be read is never "the agent is gone".
  it.each([
    ['code', RUN_FAILED],
    ['hookName', 'This run failed because of a problem on our side (code: not-found).'],
  ] as const)('records the run, and purges nothing, when the agents:resolve error throws reading %s', async (key, stored) => {
    const resolveError = new PluginError({ code: 'not-found', plugin: 'agents', hookName: 'agents:resolve', message: 'gone' });
    Object.defineProperty(resolveError, key, { get() { throw new Error('getter'); } });
    const h = await setup({ resolveError });
    await stdoutOf(async () => {
      const result = await h.fire(h.accepted);
      expect(result).toMatchObject({ status: 'error' });
      expect(result).not.toHaveProperty('agentGone');
    });
    expect(h.invoked).not.toHaveBeenCalled();
    expect(await f.store.findOne(h.row)).not.toBeNull();
    expect((await f.store.recentFires(h.row))[0]).toMatchObject({ status: 'error', error: stored });
  });
  it.each(['throw', 'terminated', 'missing-turn'])('records exactly one terminal error for %s', async (kind) => {
    const h = await setup({ grace: 0, invoke: async () => { if (kind === 'throw')
        throw new Error('failed'); return { kind: kind === 'terminated' ? 'terminated' : 'complete', reason: 'stopped' }; } });
    const diagnostic = captureExpectedStderr(message => message.startsWith(`[ax/routines] agent:invoke failed for a/${h.row.routineId}:`));
    await h.fire(h.accepted);
    await expect.poll(async () => (await f.store.recentFires(h.row)).length).toBe(1);
    expect((await f.store.recentFires(h.row))[0]?.status).toBe('error');
    expect(diagnostic.messages).toHaveLength(1);
    expect(h.pending.size).toBe(0);
    expect(await f.store.finishDispatch({ dispatchId: h.accepted.dispatchId, outcome: { status: 'ok', error: null, conversationId: 'c', renderedPrompt: 'p', warning: null } })).toBe(false);
  });
  it('records a connector warning once when a dispatched invocation terminates', async () => {
    const h = await setup({ invoke: async (ctx) => { stashConnectorsSkipped(h.pending, { reqId: ctx.reqId, connectors: [{ connectorId: 'gmail', name: 'Gmail', reason: 'not-signed-in' }] }); return { kind: 'terminated', reason: 'runner' }; } });
    const diagnostic = captureExpectedStderr(message => message.startsWith(`[ax/routines] agent:invoke failed for a/${h.row.routineId}:`));
    await h.fire(h.accepted);
    await expect.poll(async () => (await f.store.recentFires(h.row)).length).toBe(1);
    expect(diagnostic.messages).toHaveLength(1);
    expect((await f.store.recentFires(h.row))[0]?.warning).toContain("Gmail isn't signed in on Bob");
  });
  it('finishes an accepted dispatch after routine deletion without resurrecting the definition', async () => {
    const h = await setup();
    await h.fire(h.accepted);
    await f.store.deleteAuthored({ ...h.row, expectedRevision: h.row.revision, actorUserId: 'owner', requestId: 'delete', now });
    expect(await f.store.finishDispatch({ dispatchId: h.accepted.dispatchId, outcome: { status: 'ok', error: null, conversationId: 'c', renderedPrompt: 'p', warning: null } })).toBe(true);
    expect(await f.store.findOne(h.row)).toBeNull();
    expect(await f.store.recentFires({ agentId: h.row.agentId, routineId: h.row.routineId, actorUserId: 'owner' })).toHaveLength(1);
  });
  // TASK-908: `system-prompt:` is the landed veto's, fired before connector assembly too. A repeat routine's run
  // stores the reason as its code (TASK-1038); only a task's is worded (checkin.test.ts). TASK-1091: so is
  // `conversation:busy`, refused while the conversation's session runs a turn of another mode, before any spawn.
  it.each(['chat:start:denied', 'agent-resolve:forbidden', 'system-prompt:brief-missing', 'conversation:message-not-saved', 'conversation:busy'])('preserves the previous warning for a pre-assembly gate %s', async (reason) => {
    const h = await setup({ invoke: async () => ({ kind: 'terminated', reason }) });
    await f.store.finishDispatch({ dispatchId: h.accepted.dispatchId, outcome: { status: 'ok', conversationId: 'c', error: null, renderedPrompt: 'p', warning: 'Previous warning' } });
    const next = (await f.store.acceptDispatch({ ...h.row, expectedRevision: h.row.revision, actorUserId: 'owner', requestId: 'second', source: 'manual', now: new Date(now.getTime() + 1) }))!.accepted;
    const diagnostic = captureExpectedStderr(message => message.startsWith(`[ax/routines] agent:invoke failed for a/${h.row.routineId}: This run failed because of a problem on our side (code: ${reason}).`));
    await h.fire(next);
    await expect.poll(async () => (await f.store.recentFires(h.row)).length).toBe(2);
    expect((await f.store.recentFires(h.row))[0]).toMatchObject({ status: 'error', error: `This run failed because of a problem on our side (code: ${reason}).`, warning: 'Previous warning' });
    expect(diagnostic.messages).toHaveLength(1);
  });
  // TASK-1059: only the one `conversation:` reason the orchestrator raises before routing counts; any other
  // `conversation:` reason is an ordinary run failure and does not keep the old warning.
  it('does not treat another conversation: reason as a pre-assembly gate', async () => {
    const reason = 'conversation:something-else';
    const h = await setup({ invoke: async () => ({ kind: 'terminated', reason }) });
    await f.store.finishDispatch({ dispatchId: h.accepted.dispatchId, outcome: { status: 'ok', conversationId: 'c', error: null, renderedPrompt: 'p', warning: 'Previous warning' } });
    const next = (await f.store.acceptDispatch({ ...h.row, expectedRevision: h.row.revision, actorUserId: 'owner', requestId: 'second', source: 'manual', now: new Date(now.getTime() + 1) }))!.accepted;
    const diagnostic = captureExpectedStderr(message => message.startsWith(`[ax/routines] agent:invoke failed for a/${h.row.routineId}:`));
    await h.fire(next);
    await expect.poll(async () => (await f.store.recentFires(h.row)).length).toBe(2);
    const latest = (await f.store.recentFires(h.row))[0];
    expect(latest).toMatchObject({ status: 'error' });
    expect(latest?.warning).not.toBe('Previous warning');
    expect(diagnostic.messages).toHaveLength(1);
  });
  it('marks abandoned accepted work interrupted on startup without reinvocation', async () => {
    const h = await setup();
    expect(await f.store.interruptAbandonedDispatches()).toBe(1);
    expect(await f.store.interruptAbandonedDispatches()).toBe(0);
    expect(h.invoked).not.toHaveBeenCalled();
    expect((await f.store.recentFires(h.row))[0]).toMatchObject({ status: 'error', error: expect.stringContaining('interrupted') });
  });
});
// TASK-1038: a `terminated` reason can be the runner's own error text, and runner output is untrusted. A run's
// error is its history row and the routine's lastError (owners, team members and the agent read both): fixed
// words and a code, which is the reason only when it is shaped like a host code.
describe('a run its invoke ended terminated stores fixed words and a code (TASK-1038)', () => {
  const stored = (code: string) => `This run failed because of a problem on our side (code: ${code}).`;
  /** Fires once with an invoke that ends `terminated` with `reason`: the run's error, the routine's lastError, and the stderr line. */
  async function terminatedWith(reason: unknown, source?: 'webhook') {
    const h = await setup({ invoke: async () => ({ kind: 'terminated', reason }) });
    const prefix = `[ax/routines] agent:invoke failed for a/${h.row.routineId}: `;
    const diagnostic = captureExpectedStderr(message => message.startsWith(prefix));
    await h.fire(source === undefined ? h.accepted : { ...h.accepted, source });
    await expect.poll(async () => (await f.store.recentFires(h.row)).length).toBe(1);
    return {
      error: (await f.store.recentFires(h.row))[0]?.error,
      lastError: (await f.store.findOne(h.row))?.lastError,
      stderr: diagnostic.messages.map(m => m.slice(prefix.length)),
    };
  }
  it.each([
    'chat-run-timeout', 'sandbox-exit-before-chat-end', 'connector-needs-reconnect',
    'chat:start:usage-limit-daily', 'agent-resolve:forbidden', 'system-prompt:identity-unavailable', 'conversation:message-not-saved',
    'a'.repeat(64),
  ])('keeps the host code %s', async (reason) => {
    expect(await terminatedWith(reason)).toEqual({ error: stored(reason), lastError: stored(reason), stderr: [`${stored(reason)}\n`] });
  });
  it.each([
    ['a runner error', 'ClaudeSdkTurnError: Claude SDK turn failed (error_during_execution): PRIVATE provider reply'],
    ['a bare runner message', 'PRIVATE connection reset by peer'],
    ['a gate prefix with words after it', 'chat:start:PRIVATE words the runner chose'],
    ['capital letters', 'PRIVATE-CODE'],
    ['a dot, which could spell a host', 'private.example.com'],
    ['a slash', 'private/path'],
    ['a space', 'private words'],
    ['an underscore', 'private_code'],
    ['a host code with a second line', 'chat-run-timeout\nPRIVATE second line'],
    ['a code one character too long', 'a'.repeat(65)],
    ['nothing', ''],
  ])('stores runner-error, never %s', async (_name, reason) => {
    const fixed = stored('runner-error');
    expect(await terminatedWith(reason)).toEqual({ error: fixed, lastError: fixed, stderr: [`${fixed}\n`] });
  });
  it.each([
    ['a number', 42],
    ['an object whose toString throws', { toString() { throw new Error('PRIVATE'); } }],
    ['missing', undefined],
  ])('stores unknown when the reason is %s, not a string', async (_name, reason) => {
    expect((await terminatedWith(reason)).error).toBe(stored('unknown'));
  });
  // A pin, not a red test: this passed before TASK-1038 too (the webhook text never carried the runner's words). It guards that staying true.
  it('a webhook run that a runner ended still says only that the app update could not run', async () => {
    const run = await terminatedWith('ClaudeSdkTurnError: PRIVATE runner text', 'webhook');
    expect(run).toEqual({ error: 'This app update could not run.', lastError: 'This app update could not run.', stderr: ['This app update could not run.\n'] });
  });
});
// TASK-908: a task run starts with its check-in message instead of its
// instructions, and no run of a task keeps that message as its prompt. A repeat
// routine's run is exactly what it was.
describe('the check-in message and the stored prompt (TASK-908)', () => {
  const TASK = { kind: 'stay-on-top', goodWhen: 'All good.', trigger: { kind: 'interval', every: '15m' }, silenceToken: null, conversation: 'per-fire' };
  it("a task run's pending entry keeps no renderedPrompt and its invoke gets the check-in message", async () => {
    const h = await setup({ definition: TASK });
    const result = await h.fire(h.accepted);
    expect(h.pending.get(h.accepted.reqId)!.renderedPrompt).toBeNull();
    expect(h.invoked.mock.calls[0]![1]).toEqual({ message: { role: 'user', content: renderCheckInMessage({ source: 'manual', agentNotes: null, reports: [], lastReportedRun: null, replies: [], missesInARow: 0, steps: null, doneClaimed: false }) } });
    expect(result).toMatchObject({ status: 'ok', renderedPrompt: null, recordedAtTurnEnd: true });
  });
  // TASK-931: the person's replies on the task reach the run only in its check-in message.
  it('a task run reads its 20 latest replies into its check-in message', async () => {
    const replies = vi.fn(async (): Promise<StoredReply[]> => [
      { replyId: 'reply_1', authorUserId: 'owner', text: 'Refunds under $100 are fine.', sentAt: new Date('2030-12-31T23:00:00Z') },
    ]);
    const h = await setup({ definition: TASK, replies });
    await h.fire(h.accepted);
    // Read for the person the check-in runs as, the accepted row's owner: the store answers only while the task is still theirs.
    expect(replies.mock.calls).toEqual([[{ agentId: 'a', routineId: h.row.routineId, actorUserId: 'owner', limit: 20 }]]);
    const message = (h.invoked.mock.calls[0]![1] as { message: { content: string } }).message.content;
    expect(message).toContain('- 2030-12-31 23:00 UTC (new since your last report):\n  > Refunds under $100 are fine.');
    expect(message).not.toContain('reply_1');
  });
  // TASK-921: a reply is new against the newest reporting run's start, a read of its own, not the first report listed.
  it('a task run anchors its replies on its newest reported run, read for the accepted row’s owner (TASK-921)', async () => {
    const lastReportedRun = vi.fn(async () => new Date('2030-12-31T23:00:00Z'));
    const replies = vi.fn(async (): Promise<StoredReply[]> => [
      { replyId: 'reply_1', authorUserId: 'owner', text: 'Refunds under $100 are fine.', sentAt: new Date('2030-12-31T23:00:00Z') },
    ]);
    const h = await setup({ definition: TASK, replies, lastReportedRun });
    await h.fire(h.accepted);
    expect(lastReportedRun.mock.calls).toEqual([[{ agentId: 'a', routineId: h.row.routineId, actorUserId: 'owner' }]]);
    const message = (h.invoked.mock.calls[0]![1] as { message: { content: string } }).message.content;
    expect(message).toContain('- 2030-12-31 23:00 UTC:\n  > Refunds under $100 are fine.');
    expect(message).not.toContain('(new since your last report)');
  });
  it('a failed replies read fails the task run before the agent starts, as a missed check-in', async () => {
    const h = await setup({ definition: TASK, replies: async () => { throw new Error('database unavailable'); } });
    const result = await h.fire(h.accepted);
    expect(result).toMatchObject({ status: 'error', error: RUN_FAILED, conversationId: null, renderedPrompt: null });
    expect(h.invoked).not.toHaveBeenCalled();
    expect(h.pending.size).toBe(0);
    expect(await f.store.recentFires(h.row)).toMatchObject([{ status: 'error', error: RUN_FAILED, renderedPrompt: null }]);
    expect((await f.store.findOne(h.row))?.noRecentUpdate).toMatchObject({ inARow: 1, reason: 'failed' });
  });
  it('a failed report read fails the task run before the agent starts', async () => {
    const h = await setup({ definition: TASK, reports: async () => { throw new Error('database unavailable'); } });
    const result = await h.fire(h.accepted);
    expect(result).toMatchObject({ status: 'error', error: RUN_FAILED, conversationId: null, renderedPrompt: null });
    expect(h.invoked).not.toHaveBeenCalled();
    expect(h.pending.size).toBe(0);
    expect(await f.store.recentFires(h.row)).toMatchObject([{ status: 'error', error: RUN_FAILED, renderedPrompt: null }]);
  });
  it('a failed last-report read fails the task run before the agent starts (TASK-921)', async () => {
    const h = await setup({ definition: TASK, lastReportedRun: async () => { throw new Error('database unavailable'); } });
    const result = await h.fire(h.accepted);
    expect(result).toMatchObject({ status: 'error', error: RUN_FAILED, conversationId: null, renderedPrompt: null });
    expect(h.invoked).not.toHaveBeenCalled();
    expect(h.pending.size).toBe(0);
    expect(await f.store.recentFires(h.row)).toMatchObject([{ status: 'error', error: RUN_FAILED, renderedPrompt: null }]);
  });
  it('a failed report read counts as a missed check-in, as failed', async () => {
    const h = await setup({ definition: TASK, reports: async () => { throw new Error('database unavailable'); } });
    await h.fire(h.accepted);
    expect((await f.store.findOne(h.row))?.noRecentUpdate).toMatchObject({ inARow: 1, reason: 'failed' });
  });
  it.each([
    ['system-prompt:brief-too-long', 'brief-too-long'],
    ['system-prompt:brief-missing', 'brief-missing'],
    ['system-prompt:other', 'failed'],
    ['chat:start:quota', 'failed'],
  ])('a task run the orchestrator ended as %s is recorded as %s', async (reason, miss) => {
    const h = await setup({ definition: TASK, invoke: async () => ({ kind: 'terminated', reason }) });
    const diagnostic = captureExpectedStderr(message => message.startsWith(`[ax/routines] agent:invoke failed for a/${h.row.routineId}:`));
    await h.fire(h.accepted);
    await expect.poll(async () => (await f.store.recentFires(h.row)).length).toBe(1);
    expect(diagnostic.messages).toHaveLength(1);
    expect((await f.store.findOne(h.row))?.noRecentUpdate).toMatchObject({ inARow: 1, reason: miss });
  });
  it.each(['throw', 'terminated', 'missing-turn'])('a task run that never finishes its turn keeps no renderedPrompt either (%s)', async (kind) => {
    const h = await setup({ definition: TASK, grace: 0, invoke: async () => { if (kind === 'throw')
        throw new Error('failed'); return { kind: kind === 'terminated' ? 'terminated' : 'complete', reason: 'stopped' }; } });
    const diagnostic = captureExpectedStderr(message => message.startsWith(`[ax/routines] agent:invoke failed for a/${h.row.routineId}:`));
    await h.fire(h.accepted);
    await expect.poll(async () => (await f.store.recentFires(h.row)).length).toBe(1);
    expect((await f.store.recentFires(h.row))[0]).toMatchObject({ status: 'error', renderedPrompt: null });
    expect(diagnostic.messages).toHaveLength(1);
  });
  it.each([
    { from: 'fire-now or the tick', definition: {}, payload: undefined, prompt: '  first line\n\nsecond line\n' },
    { from: 'a webhook', definition: { promptBody: 'Review {{payload.title}}' }, payload: { title: 'literal {{payload.title}}' }, prompt: 'Review literal {{payload.title}}' },
  ])("a repeat routine's run from $from is unchanged: its instructions, byte for byte, are its message and its prompt, and it reads no reports or replies", async ({ definition, payload, prompt }) => {
    const reports = vi.fn(async (): Promise<Array<{ firedAt: Date; report: FireReport }>> => { throw new Error('a repeat run must not read reports'); });
    const replies = vi.fn(async (): Promise<StoredReply[]> => { throw new Error('a repeat run must not read replies'); });
    const h = await setup({ definition, reports, replies });
    const result = await h.fire(h.accepted, payload === undefined ? undefined : { deliveryId: 'delivery_1', payload });
    expect(h.invoked.mock.calls[0]![1]).toEqual({ message: { role: 'user', content: prompt } });
    expect(h.pending.get(h.accepted.reqId)!.renderedPrompt).toBe(prompt);
    expect(result).toMatchObject({ status: 'ok', renderedPrompt: prompt, recordedAtTurnEnd: true });
    expect(reports).not.toHaveBeenCalled();
    expect(replies).not.toHaveBeenCalled();
  });
  it("a repeat routine's run whose turn never ends still records its instructions as its prompt", async () => {
    const h = await setup({ grace: 0, invoke: async () => ({ kind: 'terminated', reason: 'stopped' }) });
    const diagnostic = captureExpectedStderr(message => message.startsWith(`[ax/routines] agent:invoke failed for a/${h.row.routineId}:`));
    await h.fire(h.accepted);
    await expect.poll(async () => (await f.store.recentFires(h.row)).length).toBe(1);
    expect((await f.store.recentFires(h.row))[0]).toMatchObject({ status: 'error', renderedPrompt: '  first line\n\nsecond line\n' });
    expect(diagnostic.messages).toHaveLength(1);
  });
});
// TASK-951: a check-in's brief counts a finish date's days from the day its run was accepted, on the task's own
// calendar: the accepted row is the snapshot the brief is built from, so its day is the one the count starts on.
describe("a check-in's accept time (TASK-951)", () => {
  it("a check-in's brief counts from the day it was accepted, in the task's time zone, not the clock when the brief is built (TASK-951)", async () => {
    const h = await setup({
      definition: { kind: 'get-done', goodWhen: 'Done when it is done.', trigger: { kind: 'cron', expr: '0 9 * * *', tz: 'America/Los_Angeles' } },
      finishBy: '2031-01-10',
    });
    await h.fire(h.accepted);
    // The fixture's `now`, 2031-01-01T00:00Z, is 16:00 on 31 December 2030 in Los Angeles. The wall clock is years
    // earlier, so a brief that counted from `new Date()` would say something else.
    expect(h.accepted.acceptedAt).toEqual(now);
    expect(h.pending.get(h.accepted.reqId)?.acceptedAt).toEqual(h.accepted.acceptedAt);
    const ctx = makeAgentContext({ reqId: h.accepted.reqId, sessionId: 's', agentId: 'a', userId: 'owner', conversationId: 'c', source: 'routine' });
    expect(checkInBrief(h.pending, ctx).brief).toContain('That’s 10 days from today (Tuesday, 31 December 2030).');
  });
  it("a zoneless task's brief counts on the calendar its date was set from, through the stored row (TASK-955)", async () => {
    // An interval and no active hours: the task has no zone of its own, so the zone stored with its date counts.
    const h = await setup({
      definition: { kind: 'get-done', goodWhen: 'Done when it is done.', trigger: { kind: 'interval', every: '1h' } },
      finishBy: '2030-12-31',
      finishByTimeZone: 'America/Los_Angeles',
    });
    await h.fire(h.accepted);
    // The zone rides on the row the run was accepted with, the snapshot the brief is built from.
    expect(h.accepted.row.finishByTimeZone).toBe('America/Los_Angeles');
    const ctx = makeAgentContext({ reqId: h.accepted.reqId, sessionId: 's', agentId: 'a', userId: 'owner', conversationId: 'c', source: 'routine' });
    // The fixture's `now`, 2031-01-01T00:00Z, is 16:00 on 31 December 2030 in Los Angeles. On UTC's calendar, already
    // on 1 January, the brief would say 1 day ago.
    const brief = checkInBrief(h.pending, ctx).brief;
    expect(brief).toContain('The person wants this finished today (Tuesday, 31 December 2030).');
    expect(brief).not.toContain('1 day ago');
  });
});
// TASK-991: a repeat routine's prompt may ask for the date of its last completed pass. The host fills it from the
// routine's own fire records, before any webhook payload is rendered; a task's check-in never reads it.
describe('the host-supplied last completed run (TASK-991)', () => {
  const ASKS = { promptBody: 'Last: {{lastCompletedRun}}.' };
  async function seedFire(agentId: string, routineId: string, firedAt: string, status: 'ok' | 'silenced' | 'error', runAs: string, error: string | null = null) {
    await sql`INSERT INTO routines_v1_fires (agent_id, routine_id, fired_at, trigger_source, status, error, run_as_user_id)
      VALUES (${agentId}, ${routineId}, ${firedAt}, 'tick', ${status}, ${error}, ${runAs})`.execute(f.db);
  }
  it('a prompt that asks for it before any run completed gets "never"', async () => {
    const h = await setup({ definition: ASKS });
    await h.fire(h.accepted);
    expect(h.pending.get(h.accepted.reqId)?.renderedPrompt).toBe('Last: never.');
    expect(h.invoked.mock.calls[0]![1]).toEqual({ message: { role: 'user', content: 'Last: never.' } });
  });
  it('it is the start date of the newest run that finished ok or silenced, as the person the run acts as', async () => {
    const h = await setup({ definition: ASKS });
    const r = h.row.routineId;
    await seedFire('a', r, '2030-12-20T10:00:00Z', 'ok', 'owner');
    await seedFire('a', r, '2030-12-28T10:00:00Z', 'silenced', 'owner');
    // Newer, and none of them a pass that completed as the owner.
    await seedFire('a', r, '2030-12-29T10:00:00Z', 'error', 'owner', 'terminated: stopped');
    await seedFire('a', r, '2030-12-31T10:00:00Z', 'error', 'owner', RUN_INTERRUPTED);
    await seedFire('a', r, '2030-12-30T10:00:00Z', 'silenced', 'someone-else');
    await seedFire('a', 'other', '2030-12-31T09:00:00Z', 'silenced', 'owner');
    await seedFire('b', r, '2030-12-31T09:00:00Z', 'silenced', 'owner');
    await h.fire(h.accepted);
    expect(h.pending.get(h.accepted.reqId)?.renderedPrompt).toBe('Last: 2030-12-28.');
  });
  it('a run that finished ok counts, even when a silenced run is older: a routine without a silence token only ever ends ok', async () => {
    const h = await setup({ definition: ASKS });
    const r = h.row.routineId;
    await seedFire('a', r, '2030-12-20T10:00:00Z', 'silenced', 'owner');
    await seedFire('a', r, '2030-12-27T10:00:00Z', 'ok', 'owner');
    await h.fire(h.accepted);
    expect(h.pending.get(h.accepted.reqId)?.renderedPrompt).toBe('Last: 2030-12-27.');
  });
  it("counts a run by its start, from the store's own writes, and never one a restart cut off", async () => {
    const h = await setup({ definition: ASKS });
    // The setup's run, accepted at `now` (2031-01-01T00:00Z), ends silenced, as the turn-end subscriber records it.
    // finishDispatch stamps its end from the wall clock, years before `now`, so only the start can show 2031-01-01.
    expect(await f.store.finishDispatch({ dispatchId: h.accepted.dispatchId, outcome: { status: 'silenced', conversationId: 'c', error: null, renderedPrompt: 'p', warning: null } })).toBe(true);
    const accept = async (requestId: string, at: string) => (await f.store.acceptDispatch({ ...h.row, expectedRevision: h.row.revision, actorUserId: 'owner', requestId, source: 'manual', now: new Date(at) }))!.accepted;
    await accept('cut-off', '2031-01-02T00:00:00Z');
    expect(await f.store.interruptAbandonedDispatches()).toBe(1);
    const next = await accept('next', '2031-01-03T00:00:00Z');
    await h.fire(next);
    expect(h.pending.get(next.reqId)?.renderedPrompt).toBe('Last: 2031-01-01.');
  });
  it('a prompt without the token never reads run history', async () => {
    const lastCompletedRun = vi.fn(async () => null);
    const h = await setup({ lastCompletedRun });
    await h.fire(h.accepted);
    expect(lastCompletedRun).not.toHaveBeenCalled();
    expect(h.pending.get(h.accepted.reqId)?.renderedPrompt).toBe(h.row.promptBody);
  });
  it("a task's check-in never reads or renders it, even when its instructions name it", async () => {
    const lastCompletedRun = vi.fn(async () => new Date('2030-12-28T10:00:00Z'));
    const h = await setup({ definition: { kind: 'stay-on-top', goodWhen: 'All good.', trigger: { kind: 'interval', every: '15m' }, silenceToken: null, conversation: 'per-fire', ...ASKS }, lastCompletedRun });
    await h.fire(h.accepted);
    expect(lastCompletedRun).not.toHaveBeenCalled();
    expect(h.invoked.mock.calls[0]![1]).toEqual({ message: { role: 'user', content: renderCheckInMessage({ source: 'manual', agentNotes: null, reports: [], lastReportedRun: null, replies: [], missesInARow: 0, steps: null, doneClaimed: false }) } });
  });
  it('a payload can neither supply it nor have its own text rendered as it', async () => {
    const h = await setup({ definition: { promptBody: 'Last: {{lastCompletedRun}}; title: {{payload.title}}' } });
    await h.fire(h.accepted, { deliveryId: 'delivery_1', payload: { title: '{{lastCompletedRun}}', lastCompletedRun: '2099-01-01' } });
    expect(h.pending.get(h.accepted.reqId)?.renderedPrompt).toBe('Last: never; title: {{lastCompletedRun}}');
    expect(h.invoked.mock.calls[0]![1]).toEqual({ message: { role: 'user', content: 'Last: never; title: {{lastCompletedRun}}' } });
  });
  it('a failed read fails the fire before the agent runs', async () => {
    const h = await setup({ definition: ASKS, lastCompletedRun: async () => { throw new Error('database unavailable'); } });
    const result = await h.fire(h.accepted);
    expect(result).toMatchObject({ status: 'error', error: RUN_FAILED, conversationId: null, renderedPrompt: null });
    expect(h.invoked).not.toHaveBeenCalled();
    expect(h.pending.size).toBe(0);
    expect(await f.store.recentFires(h.row)).toMatchObject([{ status: 'error', error: RUN_FAILED }]);
  });
});
describe('connector skips per fire (slice 6)', () => {
  function pendingEntry(over: Partial<PendingFire> = {}): PendingFire {
    return {
      row: sampleRow(), dispatchId: 'dispatch', conversationId: 'cnv', source: 'tick', renderedPrompt: 'p',
      agentName: 'Bob', skips: [], brief: 'waiting', acceptedAt: now, onTurnEnd: async () => { },
      ...over,
    };
  }
  it('an event for an unknown reqId is ignored', () => {
    const pending: PendingFires = new Map([['req-1', pendingEntry()]]);
    stashConnectorsSkipped(pending, {
      reqId: 'req-other',
      connectors: [{ connectorId: 'gmail', name: 'Gmail', reason: 'not-signed-in' }],
    });
    expect(pending.size).toBe(1);
    expect(pending.get('req-1')!.skips).toEqual([]);
    expect(pending.has('req-other')).toBe(false);
  });
  it('stashes valid skips, drops malformed entries, keeps an unknown reason as unavailable, and merges a repeat', () => {
    const pending: PendingFires = new Map([['req-1', pendingEntry()]]);
    stashConnectorsSkipped(pending, {
      reqId: 'req-1',
      connectors: [
        { connectorId: 'gmail', name: 'Gmail', reason: 'not-signed-in' },
        { connectorId: 'x', name: 'X', reason: 'exploded' },
        { connectorId: 7, name: 'Seven', reason: 'not-signed-in' },
        { connectorId: 'y', name: null, reason: 'not-signed-in' },
        null,
        'nope',
      ],
    });
    stashConnectorsSkipped(pending, {
      reqId: 'req-1',
      connectors: [
        { connectorId: 'gmail', name: 'Gmail', reason: 'not-signed-in' },
        { connectorId: 'linear', name: 'Linear', reason: 'needs-reconnect' },
      ],
    });
    expect(pending.get('req-1')!.skips).toEqual([
      { connectorId: 'gmail', name: 'Gmail', reason: 'not-signed-in' },
      { connectorId: 'x', name: 'X', reason: 'unavailable' },
      { connectorId: 'linear', name: 'Linear', reason: 'needs-reconnect' },
    ]);
  });
  // Final review — an unknown reason is worded generically, not dropped.
  it('an unknown reason is recorded as "wasn\'t available"', () => {
    const pending: PendingFires = new Map([['req-1', pendingEntry()]]);
    stashConnectorsSkipped(pending, {
      reqId: 'req-1',
      connectors: [{ connectorId: 'drive', name: 'Drive', reason: 'quota-exceeded' }],
    });
    expect(warningFor(pending.get('req-1')!)).toBe("Drive wasn't available on Bob, so this run went without it.");
  });
  // Final review — dropped entries for a REAL in-flight fire are logged
  // (counts only); an unknown reqId's payload is not.
  it('logs counts (never names) when a payload for an in-flight fire loses entries', () => {
    const pending: PendingFires = new Map([['req-1', pendingEntry()]]);
    const warns: Array<[
      string,
      Record<string, unknown>
    ]> = [];
    const logger = { warn: (msg: string, fields: Record<string, unknown>) => { warns.push([msg, fields]); } };
    stashConnectorsSkipped(pending, {
      reqId: 'req-1',
      connectors: [
        { connectorId: 'gmail', name: 'Gmail', reason: 'not-signed-in' },
        { connectorId: 7, name: 'Seven', reason: 'not-signed-in' },
        null,
      ],
    }, logger);
    expect(warns).toEqual([
      ['routines_connectors_skipped_entries_dropped', { received: 3, malformed: 2, overCap: 0 }],
    ]);
    expect(JSON.stringify(warns)).not.toMatch(/Seven|Gmail/);
    warns.length = 0;
    stashConnectorsSkipped(pending, { reqId: 'req-other', connectors: [null] }, logger);
    stashConnectorsSkipped(pending, {
      reqId: 'req-1', connectors: [{ connectorId: 'gmail', name: 'Gmail', reason: 'not-signed-in' }],
    }, logger); // a repeat is a merge, not a drop
    expect(warns).toEqual([]);
  });
  // Final review — contract: the producer's REAL payload (chat-orchestrator's
  // connectorsSkippedPayload) is accepted whole by this consumer.
  it('contract: connectorsSkippedPayload() output is stashed with every skip kept', () => {
    const pending: PendingFires = new Map([['req-c', pendingEntry()]]);
    const warns: unknown[] = [];
    const caps = { allowedHosts: [], credentials: [], mcpServers: [] };
    const payload = connectorsSkippedPayload('req-c', [
      { connector: { id: 'gmail', name: 'Gmail', capabilities: caps }, refs: ['account:gmail'], reason: 'not-signed-in' },
      { connector: { id: 'linear', name: 'Linear', capabilities: caps }, refs: [], reason: 'needs-reconnect' },
      { connector: { id: 'notion', capabilities: caps }, refs: ['account:notion'], reason: 'not-signed-in' },
    ]);
    stashConnectorsSkipped(pending, payload, { warn: (...a) => { warns.push(a); } });
    expect(warns).toEqual([]);
    expect(pending.get('req-c')!.skips).toEqual([
      { connectorId: 'gmail', name: 'Gmail', reason: 'not-signed-in' },
      { connectorId: 'linear', name: 'Linear', reason: 'needs-reconnect' },
      { connectorId: 'notion', name: 'notion', reason: 'not-signed-in' },
    ]);
    expect(warningFor(pending.get('req-c')!)).toBe("Gmail and notion aren't signed in on Bob, so this run went without them. "
      + 'Linear needs to be signed in again on Bob, so this run went without it.');
  });
  it('a payload that is not the expected shape is ignored without throwing', () => {
    const pending: PendingFires = new Map([['req-1', pendingEntry()]]);
    for (const bad of [undefined, null, 'x', { reqId: 'req-1' }, { reqId: 'req-1', connectors: 'x' }, { reqId: 5, connectors: [] }]) {
      expect(() => stashConnectorsSkipped(pending, bad)).not.toThrow();
    }
    expect(pending.get('req-1')!.skips).toEqual([]);
  });
  it('holds at most 50 skips per fire', () => {
    const pending: PendingFires = new Map([['req-1', pendingEntry()]]);
    stashConnectorsSkipped(pending, {
      reqId: 'req-1',
      connectors: Array.from({ length: 500 }, (_, i) => ({ connectorId: `c${i}`, name: `C${i}`, reason: 'not-signed-in' })),
    });
    expect(pending.get('req-1')!.skips).toHaveLength(50);
  });
  it('a nameless skip falls back to its connector id', () => {
    const pending: PendingFires = new Map([['req-1', pendingEntry()]]);
    stashConnectorsSkipped(pending, {
      reqId: 'req-1',
      connectors: [{ connectorId: 'gmail', name: ' ‮ ', reason: 'not-signed-in' }],
    });
    expect(warningFor(pending.get('req-1')!)).toBe("gmail isn't signed in on Bob, so this run went without it.");
  });
  it('warningFor: null when nothing was skipped', () => {
    expect(warningFor(pendingEntry())).toBeNull();
  });
});
describe('runFailedText (TASK-1031)', () => {
  const wrap = (code: string, cause: Error) => new PluginError({ code, plugin: 'p', message: 'PRIVATE', cause });
  it("shows the error's own code, and its cause's only behind the bus's unknown wrap", () => {
    const pg = Object.assign(new Error('PRIVATE'), { code: '57014' });
    expect(runFailedText(wrap('timeout', pg))).toBe('This run failed because of a problem on our side (code: timeout).');
    expect(runFailedText(wrap('unknown', pg))).toBe('This run failed because of a problem on our side (code: 57014).');
    expect(runFailedText(wrap('unknown', new Error('PRIVATE')))).toBe('This run failed because of a problem on our side.');
  });
  it('never shows a code shaped like a host or address', () => {
    for (const code of ['10.0.0.7', 'db.internal:5432']) {
      expect(runFailedText(Object.assign(new Error('PRIVATE'), { code }))).toBe('This run failed because of a problem on our side.');
    }
  });
});
