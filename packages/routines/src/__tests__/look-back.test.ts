import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import { COULD_NOT_CHECK, HookBus, makeAgentContext, type AgentContext } from '@ax/core';
import type { RoutineListAgentDefaultsOutput, RoutineUpsertDefaultInput } from '@ax/routines-contract';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Clock } from '../clock.js';
import { anythingNew, limitLookBack, type PersonalAgent } from '../look-back.js';
import { runTickOnce } from '../tick.js';
import type { AcceptedDispatch } from '../types.js';
import { createInput, defaultDefinition, fixture } from './store-fixture.js';
import { createRoutineHarness, materializePersonalDefaults, type RoutineHarness } from './support/routine-harness.js';

/** The seeded look-back: who gets it, when it's due, and when there is nothing to look back at. */
const f = fixture();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const NAME = 'skill-reflection';
const ID = `default:${NAME}`;
/** The catalog's own clock is the database's, so the agents here are made after it. */
const start = new Date('2031-01-01T00:00:00Z');
const at = (ms: number) => new Date(start.getTime() + ms);
/** The same share of a week the database works out from the agent's id. */
const offset = (agentId: string, seconds = WEEK / 1000) =>
  (Number.parseInt(createHash('md5').update(agentId).digest('hex').slice(0, 12), 16) % seconds) * 1000;

// Some of these change the catalog's row, which the fixture's reset keeps. Each starts from the seeded ones.
beforeAll(async () => { await sql`CREATE TABLE seeded_defaults AS SELECT * FROM default_routines_v1`.execute(f.db); });
afterEach(async () => {
  await sql`DELETE FROM default_routines_v1`.execute(f.db);
  await sql`INSERT INTO default_routines_v1 SELECT * FROM seeded_defaults`.execute(f.db);
});

const agent = (agentId: string, usedByOthers?: boolean): PersonalAgent =>
  ({ agentId, ownerUserId: `owner-${agentId}`, ...(usedByOthers === undefined ? {} : { usedByOthers }) });

const ran = vi.fn(async (_run: AcceptedDispatch) => ({ status: 'ok' as const, error: null, renderedPrompt: null, recordedAtTurnEnd: true }));
/** One tick. Answers the agents that got a run of `name`. */
const tick = async (now: Date, agents: PersonalAgent[] | Error, over: Partial<Parameters<typeof runTickOnce>[0]> = {}, name = NAME) => {
  ran.mockClear();
  await runTickOnce({
    store: f.store, fire: ran, now, claimBatchSize: 50, claimWindowMinutes: 5,
    getAgents: async () => { if (agents instanceof Error) throw agents; return agents; }, ...over,
  });
  return ran.mock.calls.map(([run]) => run.row).filter(row => row.name === name).map(row => row.agentId).sort();
};
/** An admin saves a default, the way their page does: the time is the database's own, to the microsecond. */
const save = async (name: string, change: Partial<RoutineUpsertDefaultInput> = {}) => {
  const { enabled: _enabled, ...fields } = defaultDefinition();
  await f.store.upsertDefault({ ...fields, name, trigger: { kind: 'interval', every: '24h' }, promptBody: 'theirs', enabled: true, ...change });
};

describe('the weekly look-back: which agents, and when', () => {
  const dispatches = async () => (await sql<{ n: string }>`SELECT count(*) AS n FROM routines_v1_dispatches WHERE routine_id=${ID}`.execute(f.db)).rows[0]!.n;

  it('starts for an agent only its owner uses, once, and again a week later', async () => {
    await tick(start, [agent('a', false)]);
    const first = at(offset('a'));
    expect(await tick(new Date(first.getTime() - 1000), [agent('a', false)])).toEqual([]);
    expect(await tick(first, [agent('a', false)])).toEqual(['a']);
    expect(await tick(new Date(first.getTime() + WEEK - 1000), [agent('a', false)])).toEqual([]);
    expect(await tick(new Date(first.getTime() + WEEK), [agent('a', false)])).toEqual(['a']);
  });

  it.each([
    ['somebody else can use it', agent('a', true)],
    ['nobody said whether anybody else can', agent('a')],
  ])('starts nothing and leaves no run behind when %s', async (_name, one) => {
    await tick(start, [one]);
    expect(await tick(at(3 * WEEK), [one])).toEqual([]);
    expect(await dispatches()).toBe('0');
    expect((await f.store.findOne({ agentId: 'a', routineId: ID }))!.lastRunAt).toBeNull();
    expect(await f.store.recentFires({ agentId: 'a', routineId: ID, actorUserId: one.ownerUserId })).toEqual([]);
  });

  it('starts nothing when the list of agents can’t be read', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    await tick(start, [agent('a', false)]);
    expect(await tick(at(2 * WEEK), new Error('down'))).toEqual([]);
    expect(await dispatches()).toBe('0');
    stderr.mockRestore();
  });

  it('asks each time: an agent shared between two runs waits, and one that is private again runs', async () => {
    await tick(start, [agent('a', false)]);
    expect(await tick(at(WEEK), [agent('a', false)])).toEqual(['a']);
    expect(await tick(at(2 * WEEK), [agent('a', true)])).toEqual([]);
    expect(await tick(at(5 * WEEK), [agent('a', true)])).toEqual([]);
    expect(await dispatches()).toBe('1');
    expect(await tick(at(5 * WEEK + HOUR), [agent('a', false)])).toEqual(['a']);
  });

  it('agents that wait don’t take the places of agents that can run', async () => {
    await sql`UPDATE default_routines_v1 SET enabled=false WHERE name='heartbeat'`.execute(f.db);
    const shared = Array.from({ length: 5 }, (_unused, i) => agent(`shared-${i}`, true));
    await tick(start, [...shared, agent('a', false)]);
    expect(await tick(at(WEEK), [...shared, agent('a', false)], { claimBatchSize: 1 })).toEqual(['a']);
  });

  it('the heartbeat still runs for every agent, shared or not', async () => {
    await tick(start, [agent('a', true)]);
    await tick(at(2 * DAY), [agent('a', true)]);
    expect(ran.mock.calls.map(([run]) => run.row.name)).toEqual(['heartbeat']);
  });

  it('spreads the first run over the week, so a release doesn’t start them all together', async () => {
    const agents = Array.from({ length: 168 }, (_unused, i) => agent(`agent-${i}`, false));
    await tick(start, agents, { claimBatchSize: 200 });
    const perDay: number[] = [];
    for (let day = 0; day < 7; day++) {
      const started = (await tick(at((day + 1) * DAY), agents, { claimBatchSize: 400 })).length;
      perDay.push(started);
    }
    expect(perDay.reduce((sum, n) => sum + n, 0)).toBe(168);
    // 24 a day if it were perfectly even.
    expect(Math.max(...perDay)).toBeLessThan(45);
    expect(Math.min(...perDay)).toBeGreaterThan(8);
  });

  it('spreads again when an admin changes it, over their own rhythm', async () => {
    await tick(start, [agent('a', false)]);
    await tick(at(WEEK), [agent('a', false)]);
    await save(NAME);
    // Only moved to this test's time, with the microseconds a database writes.
    const changed = at(WEEK + DAY);
    await sql`UPDATE default_routines_v1 SET updated_at=${changed}::timestamptz + interval '456 microseconds' WHERE name=${NAME}`.execute(f.db);
    const due = new Date(changed.getTime() + offset('a', DAY / 1000) + 1);
    expect(await tick(new Date(due.getTime() - 1000), [agent('a', false)])).toEqual([]);
    expect(await tick(due, [agent('a', false)])).toEqual(['a']);
    expect(ran.mock.calls[0]![0].row.promptBody).toBe('theirs');
    // Their words don't change who gets it.
    expect(await tick(at(4 * WEEK), [agent('a', true)])).toEqual([]);
  });

  it('never starts for an agent whose owner switched it off, or once an admin did', async () => {
    await tick(start, [agent('a', false), agent('b', false)]);
    await f.store.setAgentDefaultEnabled({ agentId: 'a', defaultRoutineId: NAME, ownerUserId: 'owner-a', enabled: false });
    expect(await tick(at(WEEK), [agent('a', false), agent('b', false)])).toEqual(['b']);
    await sql`UPDATE default_routines_v1 SET enabled=false, updated_at=${at(WEEK)} WHERE name=${NAME}`.execute(f.db);
    expect(await tick(at(3 * WEEK), [agent('a', false), agent('b', false)])).toEqual([]);
  });

  it('nothing new: starts no run, leaves none behind, and looks again a week later', async () => {
    await tick(start, [agent('a', false)]);
    const asked: string[] = [];
    const quiet = { anythingNew: async (row: { agentId: string }) => { asked.push(row.agentId); return false; } };
    expect(await tick(at(WEEK), [agent('a', false)], quiet)).toEqual([]);
    expect(await tick(at(WEEK + DAY), [agent('a', false)], quiet)).toEqual([]);
    expect(asked).toEqual(['a']);
    expect(await dispatches()).toBe('0');
    expect(await f.store.recentFires({ agentId: 'a', routineId: ID, actorUserId: 'owner-a' })).toEqual([]);
    expect(await tick(at(2 * WEEK), [agent('a', false)], { anythingNew: async () => true })).toEqual(['a']);
  });

  it('nobody may teach an agent skills here: none starts, and no agent gets one to start later', async () => {
    await tick(start, [agent('a', false)]);
    expect(await tick(at(WEEK), [agent('a', false), agent('b', false)], { lookBacks: false })).toEqual([]);
    expect(await dispatches()).toBe('0');
    expect(await f.store.findOne({ agentId: 'b', routineId: ID })).toBeNull();
    // Allowed again, a new agent's first one is some way into a week from then, not overdue.
    expect(await tick(at(9 * WEEK), [agent('b', false)])).toEqual([]);
    expect(await tick(at(10 * WEEK), [agent('b', false)])).toEqual(['b']);
  });

  it('asks whether there is anything new for the look-back only', async () => {
    const anything = vi.fn(async () => false);
    await f.store.createAuthored(createInput());
    await tick(start, [agent('a', false)]);
    await tick(at(2 * DAY), [agent('a', true)], { anythingNew: anything });
    expect(ran.mock.calls.map(([run]) => run.row.name).sort()).toEqual(['Check in', 'heartbeat']);
    expect(anything).not.toHaveBeenCalled();
  });
});

describe('a default an admin saved, in the agents that had it already', () => {
  // `updated_at` has microseconds and a JS Date hasn't, so a copy of it that went
  // through one was always a little too old, and its agent never had a turn again.
  const revisions = async () => (await sql<{ revision: string }>`SELECT revision FROM routines_v1_definitions ORDER BY agent_id, routine_id`.execute(f.db)).rows.map(r => r.revision);

  it.each(['heartbeat', NAME])('%s: still runs, with the new words', async (name) => {
    await tick(start, [agent('a', false)]);
    await save(name);
    await tick(at(HOUR), [agent('a', false)]);
    expect(await tick(at(90 * DAY), [agent('a', false)], {}, name)).toEqual(['a']);
    expect(ran.mock.calls.map(([run]) => run.row).find(row => row.name === name)!.promptBody).toBe('theirs');
    expect(await tick(at(91 * DAY), [agent('a', false)], {}, name)).toEqual(['a']);
  });

  it('is copied once, not at every tick', async () => {
    await tick(start, [agent('a', false), agent('b', true)]);
    const before = await revisions();
    await save('heartbeat');
    await tick(at(HOUR), []);
    const after = await revisions();
    expect(after.filter(r => !before.includes(r))).toHaveLength(2);
    for (const minutes of [1, 2, 3]) await tick(at(HOUR + minutes * 60_000), []);
    expect(await revisions()).toEqual(after);
  });

  it('one that wasn’t due yet keeps its own time', async () => {
    // Every agent's time of day is its own, from when it was made.
    await tick(start, [agent('a', true)]);
    await save('heartbeat');
    await sql`UPDATE default_routines_v1 SET updated_at=${at(HOUR)}::timestamptz + interval '456 microseconds' WHERE name='heartbeat'`.execute(f.db);
    expect(await tick(at(DAY - 1000), [agent('a', true)], {}, 'heartbeat')).toEqual([]);
    expect(await tick(at(DAY), [agent('a', true)], {}, 'heartbeat')).toEqual(['a']);
  });

  it('those that were overdue when it changed don’t all start at once', async () => {
    const agents = Array.from({ length: 96 }, (_unused, i) => agent(`agent-${i}`, true));
    await tick(start, agents, { claimBatchSize: 200 });
    await save('heartbeat', { enabled: false });
    await tick(at(HOUR), agents);
    // A month later an admin turns it on again.
    const on = at(30 * DAY);
    await save('heartbeat');
    await sql`UPDATE default_routines_v1 SET updated_at=${on}::timestamptz + interval '456 microseconds' WHERE name='heartbeat'`.execute(f.db);
    const perHour: number[] = [];
    for (let hour = 0; hour <= 24; hour++) perHour.push((await tick(new Date(on.getTime() + hour * HOUR + 1000), agents, { claimBatchSize: 400 }, 'heartbeat')).length);
    expect(perHour.reduce((sum, n) => sum + n, 0)).toBe(96);
    expect(Math.max(...perHour)).toBeLessThan(14);
  });
});

describe('anythingNew: did this person say anything since the last completed pass?', () => {
  const row = { agentId: 'a', routineId: ID, ownerUserId: 'owner-a' };
  const ctx = (): AgentContext => makeAgentContext({ sessionId: 's', agentId: 'a', userId: 'system' });
  const conversation = (createdAt: Date, lastActivityAt: Date | null = null) =>
    ({ createdAt: createdAt.toISOString(), lastActivityAt: lastActivityAt?.toISOString() ?? null });
  const ask = (list: unknown[] | Error | null) => {
    const call = vi.fn(async (_hook: string, _ctx: AgentContext, _input: unknown) => { if (list instanceof Error) throw list; return list; });
    const bus = { hasService: () => list !== null, callJoined: call } as unknown as Parameters<typeof anythingNew>[0]['bus'];
    return { call, answer: (logged = ctx()) => anythingNew({ bus, store: f.store, ctx: logged }, row) };
  };
  /** A run of the look-back that ended as `status`. */
  const run = async (firedAt: Date, status: 'silenced' | 'error') => sql`INSERT INTO routines_v1_fires
    (agent_id, routine_id, fired_at, trigger_source, status, run_as_user_id) VALUES ('a', ${ID}, ${firedAt}, 'tick', ${status}, 'owner-a')`.execute(f.db);
  const reply = (author: string, when: Date) => sql`INSERT INTO routines_v1_replies
    (reply_id, agent_id, routine_id, author_user_id, request_id, body, created_at) VALUES (${`r-${author}`}, 'a', 'task', ${author}, 'q', 'yes', ${when})`.execute(f.db);

  it('nothing at all: an agent nobody ever talked to', async () => {
    const { call, answer } = ask([]);
    expect(await answer()).toBe(false);
    // As the person, about this agent. The hook leaves out hidden conversations, so no run of a routine counts.
    expect(call).toHaveBeenCalledWith('conversations:list', expect.anything(), { userId: 'owner-a', agentId: 'a' });
  });

  it('before the first pass, any conversation counts', async () => {
    expect(await ask([conversation(at(-WEEK))]).answer()).toBe(true);
  });

  it.each([
    ['one that was quiet since', conversation(at(-WEEK), at(-HOUR)), false],
    ['one with a turn since', conversation(at(-WEEK), at(HOUR)), true],
    ['a new one whose first turn hasn’t ended', conversation(at(HOUR)), true],
    ['a turn that ended just as the pass began', conversation(at(-WEEK), start), true],
    ['one whose times can’t be read', { createdAt: 'soon', lastActivityAt: null }, true],
  ])('after a completed pass: %s', async (_name, one, expected) => {
    await run(start, 'silenced');
    expect(await ask([one]).answer()).toBe(expected);
  });

  it('a pass that was cut off half-way doesn’t count, so what came before it is still new', async () => {
    await run(at(-WEEK), 'silenced');
    await run(start, 'error');
    expect(await ask([conversation(at(-2 * WEEK), at(-DAY))]).answer()).toBe(true);
  });

  it('an answer to a task counts, when it is theirs and came since', async () => {
    await run(start, 'silenced');
    await reply('somebody-else', at(HOUR));
    expect(await ask([]).answer()).toBe(false);
    await reply('owner-a', at(HOUR));
    expect(await ask([]).answer()).toBe(true);
    await sql`UPDATE routines_v1_replies SET created_at=${at(-HOUR)}`.execute(f.db);
    expect(await ask([]).answer()).toBe(false);
  });

  it('runs the pass when it can’t tell: no such hook, or one that fails', async () => {
    await run(start, 'silenced');
    expect(await ask(null).answer()).toBe(true);
    const warn = vi.fn();
    const logged = { ...ctx(), logger: { ...ctx().logger, warn } } as AgentContext;
    expect(await ask(new Error('PRIVATE')).answer(logged)).toBe(true);
    expect(warn).toHaveBeenCalledWith('routines_look_back_check_failed', { agentId: 'a', name: 'Error' });
  });
});

describe('the weekly look-back through the running plugin', () => {
  /** A clock the test moves: every `next` is one more tick. */
  function steppedClock() {
    let now = new Date('2031-01-01T00:00:00Z');
    let wake: (() => void) | undefined;
    let slept: (() => void) | undefined;
    const clock: Clock = {
      now: () => now,
      sleep: (_ms, signal) => new Promise(resolve => {
        wake = resolve; slept?.();
        signal?.addEventListener('abort', () => resolve(), { once: true });
      }),
    };
    return { clock, next: async (to: Date) => { now = to; const done = new Promise<void>(resolve => { slept = resolve; }); wake!(); await done; } };
  }
  const audience = (h: RoutineHarness, value: string) => sql`UPDATE agents_v1_agents SET audience=${value} WHERE agent_id=${h.agentId}`.execute(h.db);

  it('starts only while the agent is its owner’s alone and they said something, and fire-now follows the same rule', async () => {
    const stepped = steppedClock();
    let conversations: Array<{ createdAt: string; lastActivityAt: string | null }> = [];
    const ran: Array<string | undefined> = [];
    const h = await createRoutineHarness({
      clock: stepped.clock, conversations: () => conversations,
      invoke: async (ctx, bus) => {
        ran.push(ctx.triggerLabel);
        await bus.fire('chat:turn-end', ctx, { reqId: ctx.reqId, contentBlocks: [{ type: 'text', text: 'REFLECTION_DONE' }] });
        return { kind: 'complete' };
      },
    });
    try {
      const lookBacks = async () => (await sql<{ n: string }>`SELECT count(*) AS n FROM routines_v1_dispatches WHERE routine_id=${ID}`.execute(h.db)).rows[0]!.n;
      await stepped.next(start);
      await stepped.next(at(WEEK));
      expect(await lookBacks()).toBe('0'); // They never said anything.

      conversations = [{ createdAt: at(WEEK + DAY).toISOString(), lastActivityAt: null }];
      await audience(h, 'everyone');
      await stepped.next(at(2 * WEEK));
      expect(await lookBacks()).toBe('0'); // Somebody else can use it.
      const row = (await sql<{ revision: string }>`SELECT revision FROM routines_v1_definitions WHERE agent_id=${h.agentId} AND routine_id=${ID}`.execute(h.db)).rows[0]!;
      const now = { agentId: h.agentId, routineId: ID, expectedRevision: row.revision, requestId: 'now' };
      await expect(h.bus.call('routines:fire-now', h.owner, now)).rejects.toMatchObject({ toolCode: 'forbidden' });
      expect(await lookBacks()).toBe('0');

      await audience(h, 'just-me');
      await stepped.next(at(2 * WEEK + HOUR));
      expect(await lookBacks()).toBe('1');
      await vi.waitFor(async () => expect((await sql<{ n: string }>`SELECT count(*) AS n FROM routines_v1_fires WHERE routine_id=${ID}`.execute(h.db)).rows[0]!.n).toBe('1'));
      // What the page says the agent is doing, in words a person knows.
      expect(ran.filter(label => label !== 'heartbeat')).toEqual(['Looking back at recent work']);
      await expect(h.bus.call('routines:fire-now', h.owner, { ...now, requestId: 'again' })).resolves.toEqual({ status: 'ok' });
    } finally { await h.close(); }
  });

  it('the agent’s own settings hear whether it is on for the workspace, and whether it is for this agent at all', async () => {
    const h = await createRoutineHarness();
    try {
      const lists = async () => {
        const { defaults } = await h.bus.call<unknown, RoutineListAgentDefaultsOutput>('routines:list-agent-defaults', h.owner, { agentId: h.agentId });
        return Object.fromEntries(defaults.map(({ name, enabled, workspaceEnabled, available }) => [name, { enabled, workspaceEnabled, available }]));
      };
      const ON = { enabled: true, workspaceEnabled: true, available: true };
      expect(await lists()).toEqual({ heartbeat: ON, 'skill-reflection': ON });

      // An admin's switch leaves the owner's own as it was.
      await sql`UPDATE default_routines_v1 SET enabled=false WHERE name='skill-reflection'`.execute(h.db);
      expect(await lists()).toEqual({ heartbeat: ON, 'skill-reflection': { ...ON, workspaceEnabled: false } });

      await audience(h, 'everyone');
      expect(await lists()).toEqual({ heartbeat: ON, 'skill-reflection': { enabled: true, workspaceEnabled: false, available: false } });
    } finally { await h.close(); }
  });

  it('where nobody may teach an agent skills, it isn’t for any agent, and can’t be started', async () => {
    const h = await createRoutineHarness({ allowUserInstalledSkills: false });
    try {
      await materializePersonalDefaults(h);
      const { defaults } = await h.bus.call<unknown, RoutineListAgentDefaultsOutput>('routines:list-agent-defaults', h.owner, { agentId: h.agentId });
      expect(Object.fromEntries(defaults.map(d => [d.name, d.available]))).toEqual({ heartbeat: true, 'skill-reflection': false });
      const { revision } = (await sql<{ revision: string }>`SELECT revision FROM routines_v1_definitions WHERE agent_id=${h.agentId} AND routine_id=${ID}`.execute(h.db)).rows[0]!;
      await expect(h.bus.call('routines:fire-now', h.owner, { agentId: h.agentId, routineId: ID, expectedRevision: revision, requestId: 'now' }))
        .rejects.toMatchObject({ toolCode: 'forbidden' });
    } finally { await h.close(); }
  });

  it('when we can’t read who uses the agent, only the look-back’s part is missing', async () => {
    const h = await createRoutineHarness();
    try {
      const call = h.bus.callJoined.bind(h.bus);
      vi.spyOn(h.bus, 'callJoined').mockImplementation(((hook: string, ctx: AgentContext, input: unknown) =>
        hook === 'agents:list-personal-owners' ? Promise.reject(new Error('PRIVATE')) : call(hook, ctx, input)) as typeof h.bus.callJoined);
      const warn = vi.fn();
      const ctx = { ...h.owner, logger: { ...h.owner.logger, warn } } as AgentContext;
      const { defaults } = await h.bus.call<unknown, RoutineListAgentDefaultsOutput>('routines:list-agent-defaults', ctx, { agentId: h.agentId });
      expect(Object.fromEntries(defaults.map(d => [d.name, d.available]))).toEqual({ heartbeat: true, 'skill-reflection': false });
      expect(warn).toHaveBeenCalledWith('routines_look_back_agents_unavailable', { agentId: h.agentId, name: 'Error' });
    } finally { await h.close(); }
  });

  describe('what a pass may use', () => {
    const DRAFT = '/files/.skill-draft/weekly-report/SKILL.md';
    const ONLY = 'A look back can only search your memory, open your skills, write a draft in `.skill-draft` and suggest it. Go on without this.';
    const TRY_AGAIN = 'We couldn’t check just now whether this run may use that. Try again.';
    const BASH = { name: 'Bash', input: { command: 'ls' } };

    /** A real run of a default, stopped where its agent starts. `ctx` is what the host gave it. */
    const running = async (name = NAME) => {
      let begin!: (ctx: AgentContext) => void, end!: () => void;
      const begun = new Promise<AgentContext>(resolve => { begin = resolve; });
      const ended = new Promise<void>(resolve => { end = resolve; });
      const h = await createRoutineHarness({
        invoke: async (ctx, bus) => {
          begin(ctx); await ended;
          await bus.fire('chat:turn-end', ctx, { reqId: ctx.reqId, contentBlocks: [{ type: 'text', text: 'REFLECTION_DONE' }] });
          return { kind: 'complete' };
        },
      });
      await materializePersonalDefaults(h);
      const row = (await sql<{ routine_id: string; revision: string }>`SELECT routine_id, revision FROM routines_v1_definitions WHERE agent_id=${h.agentId} AND name=${name}`.execute(h.db)).rows[0]!;
      await h.bus.call('routines:fire-now', h.owner, { agentId: h.agentId, routineId: row.routine_id, expectedRevision: row.revision, requestId: 'now' });
      return { h, ctx: await begun, close: async () => { end(); await h.close(); } };
    };
    /** Its call, as it reaches the host: a new request of the same session. */
    const verdict = async (h: Pick<RoutineHarness, 'bus'>, run: AgentContext, call: { name: string; input?: unknown }, over: Partial<AgentContext> = {}) => {
      const { sessionId, agentId, userId, conversationId, source } = { ...run, ...over };
      const ctx = makeAgentContext({ sessionId, agentId, userId, ...(conversationId === undefined ? {} : { conversationId }), ...(source === undefined ? {} : { source }) });
      const out = await h.bus.fire('tool:pre-call', { ...ctx, logger: over.logger ?? ctx.logger }, { id: 'c1', input: {}, ...call });
      return out.rejected ? out.reason : 'allowed';
    };
    /** From here on, nobody can read which run a conversation belongs to. */
    const breakTheLookup = (h: RoutineHarness) => sql`ALTER TABLE routines_v1_dispatches RENAME COLUMN conversation_id TO gone`.execute(h.db);
    const mendTheLookup = (h: RoutineHarness) => sql`ALTER TABLE routines_v1_dispatches RENAME COLUMN gone TO conversation_id`.execute(h.db);

    it('its memory, its skills and its draft, and nothing that could ask the person something', async () => {
      const { h, ctx, close } = await running();
      try {
        for (const call of [
          { name: 'memory_recall', input: { query: 'jobs' } }, { name: 'memory_use', input: { recallId: 'r1', ids: [] } }, { name: 'Skill', input: { skill: 'weekly-report' } }, { name: 'ToolSearch' },
          { name: 'Read', input: { file_path: '/files/notes.md' } }, { name: 'Glob' }, { name: 'Grep' },
          { name: 'Write', input: { file_path: DRAFT } }, { name: 'Edit', input: { file_path: DRAFT } }, { name: 'skill_propose' },
        ]) expect(await verdict(h, ctx, call), call.name).toBe('allowed');
        for (const call of [
          BASH, { name: 'web_extract' }, { name: 'mcp.c0123456789.send_mail' }, { name: 'request_connector' },
          { name: 'restart_with_services' }, { name: 'routine_create' }, { name: 'something_new' },
          { name: 'Write', input: { file_path: '/files/notes.md' } }, { name: 'Edit', input: { file_path: '/files/.skill-draft/../notes.md' } }, { name: 'Write' },
        ]) expect(await verdict(h, ctx, call), call.name).toBe(ONLY);
        // Refused before anything could be held for them.
        expect((await sql<{ n: string }>`SELECT count(*) AS n FROM decisions_v1_decisions`.execute(h.db)).rows[0]!.n).toBe('0');
      } finally { await close(); }
    });

    it('stays so until the run ends, whatever becomes of its definition', async () => {
      const { h, ctx, close } = await running();
      try {
        await sql`UPDATE routines_v1_definitions SET name='weekly-news' WHERE routine_id=${ID}`.execute(h.db);
        await sql`UPDATE default_routines_v1 SET name='weekly-news' WHERE name=${NAME}`.execute(h.db);
        expect(await verdict(h, ctx, BASH)).toBe(ONLY);
        await h.bus.call('routines:delete-default', h.teamAdmin, { defaultRoutineId: ID.slice('default:'.length) });
        expect((await sql`SELECT 1 FROM routines_v1_definitions WHERE routine_id=${ID}`.execute(h.db)).rows).toEqual([]);
        expect(await verdict(h, ctx, BASH)).toBe(ONLY);
      } finally { await close(); }
    });

    it('nor does a restart of the host half-way let it out', async () => {
      const { h, ctx, close } = await running();
      // Its sandbox goes on, and now asks the new host. The run itself counts as cut off there.
      await sql`UPDATE routines_v1_dispatches SET executor_released=true`.execute(h.db);
      const next = await h.successor();
      try {
        await vi.waitFor(async () => expect((await sql<{ done: boolean }>`SELECT completed_at IS NOT NULL AS done FROM routines_v1_dispatches`.execute(next.db)).rows).toEqual([{ done: true }]));
        await sql`UPDATE routines_v1_definitions SET name='weekly-news' WHERE routine_id=${ID}`.execute(next.db);
        expect(await verdict(next, ctx, BASH)).toBe(ONLY);
        expect(await verdict(next, ctx, { name: 'skill_propose' })).toBe('allowed');
      } finally { await next.close(); await close(); }
    });

    it('refuses what it can’t check, says to try again, and what is always allowed doesn’t wait for that', async () => {
      const { h, ctx, close } = await running();
      try {
        await breakTheLookup(h);
        const warn = vi.fn();
        expect(await verdict(h, ctx, BASH, { logger: { ...ctx.logger, warn } as AgentContext['logger'] })).toBe(TRY_AGAIN);
        expect(warn.mock.calls.filter(([event]) => event === 'routines_look_back_limit_failed')).toEqual([['routines_look_back_limit_failed', { agentId: h.agentId, code: '42703', name: 'error' }]]);
        // Nor can a log that is broken as well let it through.
        const broken = { ...ctx.logger, warn: () => { throw new Error('PRIVATE'); } } as AgentContext['logger'];
        expect(await verdict(h, ctx, BASH, { logger: broken })).toBe(TRY_AGAIN);
        // The runner says that no rule was applied, and leaves out that trying again is no use.
        expect(await h.bus.fire('tool:pre-call', ctx, { id: 'c1', ...BASH })).toMatchObject({ rejected: true, reason: TRY_AGAIN, code: COULD_NOT_CHECK });
        expect(await verdict(h, ctx, { name: 'memory_recall' })).toBe('allowed');
        // The same moment, in a person's chat.
        expect(await verdict(h, ctx, BASH, { sessionId: 'req-0123456789ab', source: 'user' })).toBe('allowed');
        await mendTheLookup(h);
        const ruled = await h.bus.fire('tool:pre-call', ctx, { id: 'c1', ...BASH });
        expect(ruled).toMatchObject({ rejected: true, reason: ONLY });
        expect(ruled).not.toHaveProperty('code');
        // A run nobody knows of can't be checked either.
        expect(await verdict(h, ctx, BASH, { conversationId: 'another' })).toBe(TRY_AGAIN);
      } finally { await close(); }
    });

    it('says nothing about another default’s run, and can’t tell about that one either while it can’t check', async () => {
      const { h, ctx, close } = await running('heartbeat');
      try {
        expect(await verdict(h, ctx, BASH)).toBe('allowed');
        // Its name now isn't what it was when it was accepted.
        await sql`DELETE FROM routines_v1_definitions WHERE routine_id=${ID}`.execute(h.db);
        await sql`UPDATE routines_v1_definitions SET name=${NAME} WHERE agent_id=${h.agentId}`.execute(h.db);
        expect(await verdict(h, ctx, BASH)).toBe('allowed');
        await breakTheLookup(h);
        expect(await verdict(h, ctx, BASH)).toBe(TRY_AGAIN);
        await mendTheLookup(h);
      } finally { await close(); }
    });

    it('a person’s chat, Slack, a task and a routine of their own don’t even ask', async () => {
      const { h, ctx, close } = await running();
      try {
        const lookup = vi.fn(async () => { throw new Error('PRIVATE'); });
        const bus = new HookBus();
        limitLookBack({ bus, store: { isLookBackRun: lookup }, plugin: '@ax/routines' });
        const chat = { ...ctx, sessionId: 'req-0123456789ab' };
        const { source: _source, ...unattributed } = chat;
        for (const [who, run] of Object.entries({
          'a chat': { ...chat, source: 'user' }, 'a chat from before there was a source': unattributed, Slack: { ...chat, source: 'external' },
          // Even one that got hold of a run's session id.
          'a chat with that id': { ...ctx, source: 'user' },
          'a task or a routine of theirs': { ...ctx, sessionId: `routine-${h.agentId}-rtn_0123456789abcdef-routine_run_1` },
          'one whose services were restarted': chat,
          'one of another agent': { ...ctx, agentId: 'fern' },
        } as Record<string, AgentContext>)) expect(await verdict({ bus }, run, BASH), who).toBe('allowed');
        expect(lookup).not.toHaveBeenCalled();
        expect(await verdict({ bus }, ctx, BASH)).toBe(TRY_AGAIN);
        expect(lookup).toHaveBeenCalledTimes(1);
      } finally { await close(); }
    });

    it('in a conversation its runs share, the runs that are open decide, and then the newest', async () => {
      const add = (id: string, accepted: Date, done: boolean, lookBack: boolean | null) => sql`
        INSERT INTO routines_v1_dispatches (dispatch_id, agent_id, routine_id, revision, run_as_user_id, trigger_source, req_id, accepted_at, completed_at, conversation_id, kind, look_back)
        VALUES (${id}, 'a', ${ID}, 'rev', 'owner', 'tick', ${id}, ${accepted}, ${done ? accepted : null}, 'shared', 'repeat', ${lookBack})`.execute(f.db);
      const asked = () => f.store.isLookBackRun({ agentId: 'a', conversationId: 'shared' });
      expect(await asked()).toBeNull();
      await add('one', at(0), true, true);
      expect(await asked()).toBe(true);
      await add('two', at(HOUR), true, false);
      expect(await asked()).toBe(false);
      await add('three', at(HOUR + 1), false, true);
      await add('four', at(HOUR + 2), false, false);
      expect(await asked()).toBe(true);
      await sql`UPDATE routines_v1_dispatches SET completed_at=accepted_at`.execute(f.db);
      expect(await asked()).toBe(false);
      // Accepted by a host that didn't write it down: it may be one.
      await add('five', at(HOUR + 3), false, null);
      expect(await asked()).toBe(true);
    });
  });
});
