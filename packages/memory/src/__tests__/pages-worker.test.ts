import { HookBus, makeAgentContext, PluginError, type AgentContext, type LlmCallInput, type LlmCallOutput } from '@ax/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deletePagesDoc, placesIn, readPagesDoc } from '../pages-doc.js';
import { Unusable } from '../pages-prompts.js';
import { sortPages, type PassDeps } from '../pages-sort.js';
import { createPagesWorker, DEFAULT_PAGES_MODEL, pagesSettings, type PagesConfig, type PagesWorker, type Sorting } from '../pages-worker.js';
import {
  ALICE,
  BOB,
  capturingLogger,
  engineRecord,
  makeMemoryHarness,
  registerMemoryAgents,
  type LoggedEvent,
  type MemoryHarness,
  type MemoryHarnessOptions,
} from './harness.js';
import { HARMLESS, pagesModel, REFUSED, type Asked, type Placed } from './pages-model.js';

// The real pass, unless a test puts a stand-in in its place (`office`).
vi.mock('../pages-sort.js', async (original) => {
  const real = await original<typeof import('../pages-sort.js')>();
  return { ...real, sortPages: vi.fn(real.sortPages) };
});

const CAROL = 'user-carol';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** So that no test runs over midnight, except where it wants to. */
const NOON = Date.parse('2026-12-30T12:00:00.000Z');
const NO_KEY = new PluginError({ code: 'no-anthropic-credential', plugin: 'llm', message: 'no key for Fellside' });
const DOWN = new PluginError({ code: 'rate-limited', plugin: 'llm', message: 'not now, Fellside' });

const workers: PagesWorker[] = [];
const harnesses: MemoryHarness[] = [];
const loose: unknown[] = [];
const keepLoose = (reason: unknown): void => void loose.push(reason);
beforeEach(() => void process.on('unhandledRejection', keepLoose));
afterEach(async () => {
  vi.useRealTimers();
  for (const worker of workers.splice(0)) await worker.shutdown();
  for (const h of harnesses.splice(0)) await h.teardown();
  vi.mocked(sortPages).mockReset();
  process.off('unhandledRejection', keepLoose);
  expect(loose.splice(0)).toEqual([]);
});

/** Waits for a condition, never for a time. */
const until = (isSo: () => boolean): Promise<void> => vi.waitFor(() => expect(isSo()).toBe(true), { timeout: 20_000, interval: 2 });
const aTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function workerOn(bus: HookBus, config: PagesConfig): { worker: PagesWorker; clock: { ahead: number }; now: () => Date } {
  const start = Date.now();
  const clock = { ahead: 0 };
  const now = (): Date => new Date(NOON + Date.now() - start + clock.ahead);
  const worker = createPagesWorker(bus, { ...config, clock: now });
  workers.push(worker);
  return { worker, clock, now };
}

/** One pass of the stand-in: a test ends it. */
interface StandIn {
  agent: string;
  user: string;
  ctx: AgentContext;
  deps: PassDeps;
  end: (more?: boolean) => void;
  fail: (error: unknown) => void;
}

/** A worker whose passes do nothing until a test ends them. Everyone may use every agent, except who is in `out`. */
function office(config: PagesConfig = {}, services: { get?: false; set?: false; model?: false } = {}) {
  const bus = new HookBus();
  const members = new Set([ALICE, BOB, CAROL]);
  const { resolveCalls } = registerMemoryAgents(bus, { visibility: 'team', members });
  if (services.get !== false) bus.registerService('storage:get', 'test', async () => ({ value: undefined }));
  if (services.set !== false) bus.registerService('storage:set', 'test', async () => undefined);
  const o = {
    answer: (async () => ({ text: '{}', stopReason: 'end_turn' })) as (input: LlmCallInput, ctx: AgentContext) => Promise<unknown>,
  };
  const calls: LlmCallInput[] = [];
  if (services.model !== false) {
    bus.registerService<LlmCallInput, unknown>('llm:call:anthropic', 'test', async (ctx, input) => {
      calls.push(input);
      return o.answer(input, ctx);
    });
  }

  const passes: StandIn[] = [];
  vi.mocked(sortPages).mockImplementation(
    (_bus, ctx, _access, deps) =>
      new Promise((resolve, reject) => {
        // As the real one: an abort ends it.
        deps.signal.addEventListener('abort', () => reject(deps.signal.reason));
        passes.push({
          agent: ctx.agentId,
          user: ctx.userId,
          ctx,
          deps,
          end: (more = false) => resolve({ more, filed: 2, written: 1 }),
          fail: reject,
        });
      }),
  );
  const logs: LoggedEvent[] = [];
  const logger = capturingLogger(logs);
  const { worker, clock, now } = workerOn(bus, config);
  const from = (userId: string, agentId = 'a', more: Partial<Parameters<typeof makeAgentContext>[0]> = {}): AgentContext =>
    makeAgentContext({ sessionId: 'chat', agentId, userId, logger, ...more });
  /** Until there have been so many passes. Answers the last one. */
  const pass = async (count: number): Promise<StandIn> => {
    await until(() => passes.length >= count);
    expect(passes).toHaveLength(count);
    return passes.at(-1)!;
  };
  const isOver = (count: number): Promise<void> => until(() => logs.length >= count);
  return Object.assign(o, {
    bus,
    worker,
    clock,
    now,
    from,
    passes,
    pass,
    /** Until so many passes have logged how they ended. */
    isOver,
    logs,
    calls,
    members,
    resolveCalls,
    /** One whole pass, from a `now`. */
    sorted: async (userId = ALICE, agentId = 'a', more = false): Promise<void> => {
      const [passesBefore, logsBefore] = [passes.length, logs.length];
      worker.now(from(userId, agentId));
      (await pass(passesBefore + 1)).end(more);
      await isOver(logsBefore + 1);
    },
  });
}

const PROMPT = { system: 'the system', user: 'the user' };
/** So many calls, one after the other. */
async function ask(pass: StandIn, count: number): Promise<void> {
  for (let n = 0; n < count; n += 1) await pass.deps.ask(PROMPT);
}

/** It has made a call, and there is more to do. */
async function goesOn(pass: StandIn): Promise<void> {
  await ask(pass, 1);
  pass.end(true);
}

type Memory = [says: string, page: string, thing?: string];
const CUSTOMER = 'Customers and partners';
const FELLSIDE: Memory[] = [
  ['fellside | renewal | March', CUSTOMER, 'Fellside'],
  ['fellside | contact | Maria', CUSTOMER, 'Fellside'],
];
/** Each about a thing of its own. */
const many = (count: number, from = 1): Memory[] =>
  Array.from({ length: count }, (_, at) => from + at).map((n) => [`customer ${n} | renews | in week ${n}`, CUSTOMER, `Customer ${n}`]);

/** A worker over the real pass, the real facts store and a model that knows these memories. `ownModel`: the test brings one. */
async function company(options: MemoryHarnessOptions & { ownModel?: true } = {}, config: PagesConfig = {}) {
  const table: Record<string, Placed> = {};
  const c = { say: undefined as ((asked: Asked) => string | undefined | Promise<string | undefined>) | undefined };
  const { ownModel, ...others } = options;
  const anthropic = ownModel ? {} : { anthropic: pagesModel(table, (asked) => c.say?.(asked)) };
  const h = await makeMemoryHarness({}, { storage: true, ...anthropic, ...others });
  harnesses.push(h);
  const { worker, clock } = workerOn(h.bus, config);
  const from = (userId = ALICE, agentId = 'a'): AgentContext => h.ctx({ userId, agentId });
  const doc = (agentId = 'a') => readPagesDoc(h.bus, from(ALICE, agentId), agentId);
  return Object.assign(c, {
    h,
    worker,
    clock,
    from,
    doc,
    learn: async (memories: readonly Memory[], agentId = 'a'): Promise<void> => {
      const statements = memories.map(([says, page, thing], at) => {
        const [about, relation, value] = says.split(' | ') as [string, string, string];
        table[value] = thing === undefined ? { page } : { page, thing };
        return { about, relation, value, when: new Date(NOON - (memories.length - at) * HOUR).toISOString(), ownerUserId: ALICE };
      });
      await engineRecord(h.bus, from(ALICE, agentId), statements);
    },
    /** How many memories have a place. */
    placed: async (agentId = 'a'): Promise<number> => {
      const now = await doc(agentId);
      return now === undefined ? 0 : placesIn(now).length;
    },
    calls: (): number => h.anthropicCalls.length,
    ended: (): LoggedEvent[] => h.logs.filter(({ event }) => event.startsWith('memory_pages_')),
    isOver: (count: number): Promise<void> => until(() => h.logs.filter(({ event }) => event.startsWith('memory_pages_')).length >= count),
  });
}

describe('its settings', () => {
  const make = (config: PagesConfig) => () => createPagesWorker(new HookBus(), config);

  it('names the hook of its model', () => {
    expect(pagesSettings({ model: 'openrouter/some/model' }).modelHook).toBe('llm:call:openrouter');
    expect(DEFAULT_PAGES_MODEL).toBe('anthropic/claude-sonnet-5-6');
    // Without a bus, for the manifest.
    expect(pagesSettings({}).modelHook).toBe('llm:call:anthropic');
  });

  it('a bad one throws at once', () => {
    expect(make({ model: 'sonnet' })).toThrow('provider/model-id');
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(make({ quietMs: bad })).toThrow('quietMs');
      expect(make({ restMs: bad })).toThrow('restMs');
      expect(make({ callsPerDay: bad })).toThrow('callsPerDay');
    }
    // A timer can't wait longer, and would go off at once.
    expect(make({ quietMs: 2 ** 31 })).toThrow('quietMs');
    expect(make({ restMs: 2 ** 31 })).toThrow('restMs');
    expect(make({ quietMs: 2 ** 31 - 1, restMs: 2 ** 31 - 1 })).not.toThrow();
  });

  it("a limit that can't work", () => {
    expect(make({ callsPerDay: 99 })).toThrow(/at least 100.*same notes every day/);
    expect(make({ callsPerDay: 100 })).not.toThrow();
  });

  it('without them: 5 minutes quiet, 30 between passes, 150 calls, a minute after a stop', async () => {
    vi.useFakeTimers();
    const o = office();
    const after = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    o.worker.soon(o.from(ALICE));
    await after(5 * MINUTE - 1);
    expect(o.passes).toHaveLength(0);
    await after(1);
    expect(o.passes).toHaveLength(1);
    expect(o.passes[0]!.deps.callsLeft).toBe(150);

    o.passes[0]!.end();
    await after(0);
    o.worker.soon(o.from(ALICE));
    await after(30 * MINUTE - 1);
    expect(o.passes).toHaveLength(1);
    await after(1);
    expect(o.passes).toHaveLength(2);

    // By itself, when somebody has asked within the minute.
    o.passes[1]!.fail(DOWN);
    await after(0);
    o.worker.now(o.from(ALICE));
    await after(MINUTE - 1);
    expect(o.passes).toHaveLength(2);
    await after(1);
    expect(o.passes).toHaveLength(3);
  });
});

describe('when it runs', () => {
  it('waits until it is quiet', async () => {
    const o = office({ quietMs: 20, restMs: 1 });
    const start = Date.now();
    for (const user of [ALICE, CAROL, BOB]) o.worker.soon(o.from(user));
    expect(o.worker.state('a')).toBe('idle');
    const first = await o.pass(1);
    // A timer can be a millisecond early.
    expect(Date.now() - start).toBeGreaterThanOrEqual(19);
    expect(first.user).toBe(ALICE);
    first.end();
    await o.isOver(1);

    // One pass for all three. Any other of them would have come before this one.
    o.worker.soon(o.from(CAROL));
    expect((await o.pass(2)).user).toBe(CAROL);
  });

  it('counts the quiet time from the last change', async () => {
    vi.useFakeTimers();
    const o = office({ quietMs: 1000 });
    for (const user of [ALICE, BOB, ALICE, BOB, CAROL]) {
      o.worker.soon(o.from(user));
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(999);
    }
    expect(o.passes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(o.passes).toHaveLength(1);
  });

  it('rests between passes', async () => {
    const o = office({ quietMs: 1, restMs: 200 });
    o.worker.now(o.from(ALICE));
    const first = await o.pass(1);
    const end = Date.now();
    first.end();
    await o.isOver(1);
    o.worker.soon(o.from(ALICE));
    await o.pass(2);
    expect(Date.now() - end).toBeGreaterThanOrEqual(199);
  });

  it("now doesn't rest, and takes the place of a pass that was waiting", async () => {
    const o = office({ quietMs: 50, restMs: 50 });
    await o.sorted();
    o.worker.soon(o.from(ALICE));
    o.worker.now(o.from(BOB));
    expect(o.worker.state('a')).toBe('working');
    (await o.pass(2)).end();
    await o.isOver(2);
    // The one that was waiting would come before this one.
    o.worker.soon(o.from(CAROL));
    expect((await o.pass(3)).user).toBe(CAROL);
  });

  it('a change during a pass gets one of its own', async () => {
    const o = office({ quietMs: 5, restMs: 50 });
    o.worker.now(o.from(ALICE));
    const first = await o.pass(1);
    o.worker.soon(o.from(BOB));
    await new Promise((resolve) => setTimeout(resolve, 60));
    // Not beside it, however long it takes.
    expect(o.passes).toHaveLength(1);
    const end = Date.now();
    first.end();
    const second = await o.pass(2);
    expect(Date.now() - end).toBeGreaterThanOrEqual(49);
    expect(second.user).toBe(BOB);

    // `now` counts from its end too, and doesn't rest.
    o.worker.now(o.from(CAROL));
    o.worker.soon(o.from(ALICE));
    expect(o.passes).toHaveLength(2);
    second.end();
    await o.isOver(2);
    expect(o.worker.state('a')).toBe('working');
    expect((await o.pass(3)).user).toBe(CAROL);
  });

  it('goes on at once when there is more', async () => {
    const o = office();
    o.worker.soon(o.from(ALICE));
    o.worker.now(o.from(ALICE));
    await goesOn(await o.pass(1));
    const second = await o.pass(2);
    expect(second.user).toBe(ALICE);
    expect(o.worker.state('a')).toBe('working');
    // For somebody else's change, too.
    o.worker.soon(o.from(BOB));
    await goesOn(second);
    const third = await o.pass(3);
    expect(third.user).toBe(ALICE);
    third.end();
    await o.isOver(3);
    expect(o.worker.state('a')).toBe('idle');
  });

  it('others come first when there is more', async () => {
    const o = office();
    o.worker.now(o.from(ALICE, 'a'));
    const first = await o.pass(1);
    o.worker.now(o.from(ALICE, 'b'));
    await goesOn(first);
    const second = await o.pass(2);
    expect(second.agent).toBe('b');
    second.end();
    expect((await o.pass(3)).agent).toBe('a');
  });

  it('nothing starts before somebody asks', async () => {
    vi.useFakeTimers();
    const o = office();
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(o.passes).toHaveLength(0);
    expect(o.worker.state('a')).toBe('idle');
  });
});

describe('who waits for whom', () => {
  it('one pass for a person, two in all', async () => {
    const { sortPages: real } = await vi.importActual<typeof import('../pages-sort.js')>('../pages-sort.js');
    const c = await company({ agent: { visibility: 'team' } }, { callsPerDay: 1000 });
    const running: string[] = [];
    const order: string[] = [];
    let mostPasses = 0;
    vi.mocked(sortPages).mockImplementation(async (bus, ctx, access, deps) => {
      expect(running).not.toContain(ctx.userId);
      running.push(ctx.userId);
      order.push(ctx.agentId);
      mostPasses = Math.max(mostPasses, running.length);
      try {
        return await real(bus, ctx, access, deps);
      } finally {
        running.splice(running.indexOf(ctx.userId), 1);
      }
    });
    let out = 0;
    let mostOut = 0;
    c.say = async () => {
      out += 1;
      mostOut = Math.max(mostOut, out);
      for (let n = 0; n < 20; n += 1) await aTurn();
      out -= 1;
      return undefined;
    };

    const agents: [string, string][] = [['a1', ALICE], ['a2', ALICE], ['a3', ALICE], ['b1', BOB], ['b2', BOB]];
    for (const [agent] of agents) await c.learn(many(12), agent);
    for (const [agent, user] of agents) c.worker.now(c.from(user, agent));
    // Those in line, too.
    for (const [agent] of agents) expect(c.worker.state(agent)).toBe('working');
    await c.isOver(5);

    expect(mostPasses).toBe(2);
    expect(mostOut).toBeGreaterThan(4);
    expect(mostOut).toBeLessThanOrEqual(8);
    expect(order.slice(0, 2)).toEqual(['a1', 'b1']);
    expect(order.filter((agent) => agent.startsWith('a'))).toEqual(['a1', 'a2', 'a3']);
    expect(order.filter((agent) => agent.startsWith('b'))).toEqual(['b1', 'b2']);
    for (const [agent] of agents) {
      expect(await c.placed(agent)).toBe(12);
      expect(c.worker.state(agent)).toBe('idle');
    }
  });

  it('with agents of one person only, one at a time', async () => {
    const o = office();
    for (const agent of ['a', 'b', 'c']) o.worker.now(o.from(ALICE, agent));
    for (const [at, agent] of ['a', 'b', 'c'].entries()) {
      const pass = await o.pass(at + 1);
      expect(pass.agent).toBe(agent);
      pass.end();
    }
    await o.isOver(3);
  });

  it('a third person waits for one of the two', async () => {
    const o = office();
    for (const user of [ALICE, BOB, CAROL]) o.worker.now(o.from(user, `of ${user}`));
    await o.pass(2);
    for (let n = 0; n < 5; n += 1) await aTurn();
    expect(o.passes.map(({ user }) => user)).toEqual([ALICE, BOB]);
    expect(o.worker.state(`of ${CAROL}`)).toBe('working');
    o.passes[1]!.end();
    expect((await o.pass(3)).user).toBe(CAROL);
  });

  it('asking again keeps the place in line', async () => {
    const o = office();
    for (const agent of ['a', 'b', 'c']) o.worker.now(o.from(ALICE, agent));
    const first = await o.pass(1);
    for (const ask of ['now', 'visit', 'soon'] as const) o.worker[ask](o.from(ALICE, 'b'));
    first.end();
    const second = await o.pass(2);
    expect(second.agent).toBe('b');
    second.end();
    const third = await o.pass(3);
    expect(third.agent).toBe('c');
    third.end();
    await o.isOver(3);
    for (const agent of ['a', 'b', 'c']) expect(o.worker.state(agent)).toBe('idle');
  });

  it('a change starts the quiet time again, also in line', async () => {
    vi.useFakeTimers();
    const o = office();
    o.worker.now(o.from(ALICE, 'first'));
    o.worker.soon(o.from(ALICE));
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    // In line it needs no timer: that would go off during its pass.
    expect(vi.getTimerCount()).toBe(0);
    o.worker.soon(o.from(ALICE));
    o.worker.now(o.from(ALICE, 'second'));
    o.passes[0]!.end();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    o.passes[1]!.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(o.passes.map(({ agent }) => agent)).toEqual(['first', 'second', 'a']);
  });
});

describe('a visit', () => {
  it('sorts now, whoever comes first', async () => {
    const o = office();
    o.worker.visit(o.from(BOB));
    expect(o.worker.state('a')).toBe('working');
    expect((await o.pass(1)).user).toBe(BOB);
  });

  it('when there is nothing it could do', async () => {
    const c = await company({ agent: { visibility: 'team' }, authUser: () => Promise.reject(new Error('down')) });
    await c.learn([FELLSIDE[0]!, [`user:${BOB} | covers | sales`, 'People', 'Bob']]);
    c.worker.visit(c.from());
    await c.isOver(1);
    // The colleague's is left over.
    expect(await c.placed()).toBe(1);

    const [looked, calls] = [c.h.authCalls.length, c.calls()];
    c.h.resolveCalls.length = 0;
    for (let n = 0; n < 50; n += 1) {
      c.worker.visit(c.from(n % 2 === 0 ? ALICE : BOB));
      expect(c.worker.state('a')).toBe('idle');
    }
    await aTurn();
    expect(sortPages).toHaveBeenCalledTimes(1);
    expect(c.h.resolveCalls).toEqual([]);
    expect(c.h.authCalls).toHaveLength(looked);
    expect(c.calls()).toBe(calls);
  });

  it('counts what came since the last pass began', async () => {
    const o = office({ quietMs: HOUR });
    const isIdleAfterAVisit = (): boolean => {
      o.worker.visit(o.from(ALICE));
      return o.worker.state('a') === 'idle';
    };
    await o.sorted();
    expect(isIdleAfterAVisit()).toBe(true);

    // A change that waits for its quiet time.
    o.worker.soon(o.from(ALICE));
    expect(isIdleAfterAVisit()).toBe(false);
    const second = await o.pass(2);
    // One during the pass, which that one hasn't seen.
    o.worker.soon(o.from(ALICE));
    second.end();
    await o.isOver(2);
    expect(o.worker.state('a')).toBe('idle');
    expect(isIdleAfterAVisit()).toBe(false);
    (await o.pass(3)).end();
    await o.isOver(3);
    // The visit took it along.
    expect(isIdleAfterAVisit()).toBe(true);
  });

  it('starts one again when the rest is over', async () => {
    const o = office({ restMs: HOUR });
    await o.sorted();
    o.clock.ahead += HOUR - MINUTE;
    o.worker.visit(o.from(ALICE));
    expect(o.worker.state('a')).toBe('idle');
    o.clock.ahead += MINUTE;
    o.worker.visit(o.from(ALICE));
    expect(o.worker.state('a')).toBe('working');
    await o.pass(2);
  });

  it('does nothing during a pass', async () => {
    const o = office();
    o.worker.now(o.from(ALICE));
    const first = await o.pass(1);
    for (let n = 0; n < 5; n += 1) o.worker.visit(o.from(BOB));
    first.end();
    await o.isOver(1);
    expect(o.worker.state('a')).toBe('idle');
    // And no pass of Bob's comes first.
    o.worker.now(o.from(CAROL));
    expect((await o.pass(2)).user).toBe(CAROL);
  });

  it.each<[string, Sorting, number, (pass: StandIn, at: number) => unknown]>([
    ['all is done', 'idle', 1, (pass) => pass.end()],
    ['there was more', 'idle', 3, (pass, at) => (at < 2 ? goesOn(pass) : pass.end())],
    ['the model is down', 'stopped', 1, (pass) => pass.fail(DOWN)],
    ['it answers, and then it is down', 'stopped', 1, (pass) => ask(pass, 3).then(() => pass.fail(DOWN))],
    ['it talks nonsense', 'stopped', 1, (pass) => ask(pass, 3).then(() => pass.fail(new Unusable('nothing')))],
    ['the day is used up', 'idle', 1, (pass) => ask(pass, 101).catch(pass.fail)],
    ['there is more, and it made no call', 'idle', 1, (pass) => pass.end(true)],
    ['there is always more', 'idle', 3, (pass) => ask(pass, 40).then(() => pass.end(true)).catch(pass.fail)],
  ])('a page that reads again while it is sorted comes to an end: %s', async (_, state, passes, end) => {
    const o = office({ callsPerDay: 100 });
    let ended = 0;
    let reads = 0;
    do {
      o.worker.visit(o.from(ALICE));
      for (; ended < o.passes.length; ended += 1) void end(o.passes[ended]!, ended);
      await aTurn();
      reads += 1;
    } while (o.worker.state('a') === 'working' && reads < 2000);
    expect(o.worker.state('a')).toBe(state);
    expect(o.passes).toHaveLength(passes);
    expect(o.calls.length).toBeLessThanOrEqual(100);
  });
});

describe('what it says it is doing', () => {
  it('working only when a pass follows', async () => {
    const o = office({ callsPerDay: 100 });
    // On its own a change isn't work yet.
    o.worker.soon(o.from(ALICE));
    expect(o.worker.state('a')).toBe('idle');
    o.worker.now(o.from(ALICE));
    const first = await o.pass(1);
    expect(o.worker.state('a')).toBe('working');
    first.fail(DOWN);
    await o.isOver(1);
    expect(o.worker.state('a')).toBe('stopped');

    // In the minute after it, they wait.
    o.worker.visit(o.from(ALICE));
    expect(o.worker.state('a')).toBe('stopped');
    o.worker.now(o.from(ALICE));
    expect(o.worker.state('a')).toBe('stopped');
    await aTurn();
    expect(o.passes).toHaveLength(1);

    // After it, one starts. Whether it works, only its first answer says.
    o.clock.ahead += MINUTE;
    o.worker.visit(o.from(ALICE));
    const second = await o.pass(2);
    expect(o.worker.state('a')).toBe('stopped');
    await ask(second, 1);
    expect(o.worker.state('a')).toBe('working');
    await ask(second, 99);
    second.end();
    await o.isOver(2);
    expect(o.worker.state('a')).toBe('idle');

    // She has no calls left today.
    for (const start of ['now', 'visit'] as const) {
      o.worker[start](o.from(ALICE));
      expect(o.worker.state('a')).toBe('idle');
      o.worker[start](o.from(ALICE, 'b'));
      expect(o.worker.state('b')).toBe('idle');
    }
    expect(o.resolveCalls).toHaveLength(2);
  });

  it('a visit after the minute, when everyone else is being sorted', async () => {
    const o = office();
    o.worker.now(o.from(ALICE));
    (await o.pass(1)).fail(DOWN);
    await o.isOver(1);
    o.clock.ahead += MINUTE;
    o.worker.now(o.from(BOB, 'b'));
    o.worker.now(o.from(CAROL, 'c'));
    await o.pass(3);
    o.worker.visit(o.from(ALICE));
    // In line. Nobody knows yet whether it works again.
    expect(o.worker.state('a')).toBe('stopped');
    o.passes[1]!.end();
    (await o.pass(4)).end();
    await o.isOver(3);
    // It needed no answer.
    expect(o.worker.state('a')).toBe('idle');
  });

  it('in line, until there are no calls left for it', async () => {
    const o = office({ callsPerDay: 100 });
    o.worker.now(o.from(ALICE, 'a'));
    const first = await o.pass(1);
    o.worker.visit(o.from(ALICE, 'b'));
    o.worker.soon(o.from(ALICE, 'c'));
    expect(o.worker.state('b')).toBe('working');
    expect(o.worker.state('c')).toBe('idle');
    await ask(first, 100);
    first.end();
    await o.isOver(1);
    expect(o.worker.state('b')).toBe('idle');
    expect(o.passes).toHaveLength(1);
    // The place is free: somebody else can start.
    o.worker.now(o.from(BOB, 'b'));
    await o.pass(2);
  });

  it('a change that waits in line is no work that anybody waits for, until they look', async () => {
    const o = office({ quietMs: 1 });
    o.worker.now(o.from(ALICE, 'a'));
    const first = await o.pass(1);
    o.worker.soon(o.from(ALICE, 'b'));
    // Its timer goes off before this one, which was set after it.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(o.worker.state('b')).toBe('idle');
    // The next change finds it there.
    o.worker.soon(o.from(ALICE, 'b'));
    o.worker.visit(o.from(ALICE, 'b'));
    expect(o.worker.state('b')).toBe('working');
    first.end();
    const second = await o.pass(2);
    expect(second.agent).toBe('b');
    await new Promise((resolve) => setTimeout(resolve, 20));
    second.end();
    await o.isOver(2);
    expect(o.worker.state('b')).toBe('idle');
  });

  it('stopped, when an answer came and then none', async () => {
    const o = office();
    o.worker.now(o.from(ALICE));
    const first = await o.pass(1);
    await ask(first, 3);
    first.fail(DOWN);
    await o.isOver(1);
    expect(o.worker.state('a')).toBe('stopped');
  });

  it('a change after a stop waits for the minute too, however short the rest', async () => {
    vi.useFakeTimers();
    const o = office({ quietMs: 1, restMs: 1 });
    o.worker.now(o.from(ALICE));
    await vi.advanceTimersByTimeAsync(0);
    o.passes[0]!.fail(DOWN);
    await vi.advanceTimersByTimeAsync(0);
    o.worker.soon(o.from(ALICE));
    await vi.advanceTimersByTimeAsync(MINUTE - 1);
    expect(o.passes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(o.passes).toHaveLength(2);
  });

  it('what is asked for during a pass that stops waits for the minute', async () => {
    const o = office();
    o.worker.now(o.from(ALICE));
    const first = await o.pass(1);
    o.worker.now(o.from(ALICE));
    first.fail(DOWN);
    await o.isOver(1);
    await aTurn();
    expect(o.passes).toHaveLength(1);
    expect(o.worker.state('a')).toBe('stopped');
  });

  it("without a place for the pages, or without a model, it can't", async () => {
    for (const services of [{ get: false }, { set: false }, { model: false }] as const) {
      const o = office({ quietMs: 1 }, services);
      for (const start of ['soon', 'now', 'visit'] as const) o.worker[start](o.from(ALICE));
      expect(o.worker.state('a')).toBe('stopped');
      expect(o.resolveCalls).toEqual([]);
      // Its timer would go off before this one.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(o.resolveCalls).toEqual([]);
    }
  });

  it('someone who may not use the agent any more starts nothing, and nobody is told that it stopped', async () => {
    const o = office({ quietMs: 1 });
    o.members.delete(BOB);
    o.worker.soon(o.from(BOB));
    await until(() => o.resolveCalls.length === 1);
    for (let n = 0; n < 5; n += 1) await aTurn();
    expect(o.worker.state('a')).toBe('idle');
    expect(o.logs).toEqual([]);

    // Nor does it count as a pass: what Bob changed is still to be sorted.
    await o.sorted();
    o.worker.now(o.from(BOB));
    await until(() => o.resolveCalls.length === 3);
    for (let n = 0; n < 5; n += 1) await aTurn();
    o.worker.visit(o.from(ALICE));
    expect((await o.pass(2)).user).toBe(ALICE);
  });

  it('nor does an agent that is no longer there', async () => {
    const o = office();
    o.members.has = () => {
      throw new PluginError({ code: 'not-found', plugin: 'agents', message: 'no such agent' });
    };
    o.worker.now(o.from(ALICE));
    await until(() => o.worker.state('a') === 'idle');
    expect(o.logs).toEqual([]);
  });

  it('stopped, when it cannot be asked who may use the agent', async () => {
    const o = office();
    o.members.has = () => {
      throw new Error('the agents of Fellside are down');
    };
    o.worker.now(o.from(ALICE));
    await o.isOver(1);
    expect(o.worker.state('a')).toBe('stopped');
    expect(JSON.stringify(o.logs)).not.toContain('Fellside');
    expect(o.logs[0]).toMatchObject({ event: 'memory_pages_stopped', bindings: { agentId: 'a', hookName: 'agents:resolve' } });
  });
});

describe('someone who may not use the agent any more', () => {
  const settle = async (): Promise<void> => {
    for (let n = 0; n < 5; n += 1) await aTurn();
  };

  it.each(['now', 'visit'] as const)('their %s leaves the state as it was before', async (start) => {
    const o = office();
    o.members.delete(BOB);
    o.worker[start](o.from(BOB));
    expect(o.worker.state('a')).toBe('working');
    await settle();
    expect(o.worker.state('a')).toBe('idle');

    // In line, too.
    o.worker.now(o.from(ALICE, 'b'));
    o.worker.now(o.from(CAROL, 'c'));
    const first = await o.pass(2).then(() => o.passes[0]!);
    o.worker[start](o.from(BOB));
    expect(o.worker.state('a')).toBe('working');
    first.end();
    await settle();
    expect(o.worker.state('a')).toBe('idle');

    // And after a stop it is still stopped.
    o.worker.now(o.from(ALICE));
    (await o.pass(3)).fail(DOWN);
    await until(() => o.worker.state('a') === 'stopped');
    o.clock.ahead += MINUTE;
    o.worker[start](o.from(BOB));
    await settle();
    expect(o.worker.state('a')).toBe('stopped');
    expect(o.passes).toHaveLength(3);
  });

  it('can look as often as they like: no pass, no call, and nothing goes on by itself', async () => {
    vi.useFakeTimers();
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const o = office();
    o.members.delete(BOB);
    o.worker.now(o.from(BOB));
    for (let n = 0; n < 50; n += 1) {
      await vi.advanceTimersByTimeAsync(5000);
      expect(o.worker.state('a')).toBe('idle');
      o.worker.visit(o.from(BOB));
    }
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(o.resolveCalls).toHaveLength(51);
    expect(o.passes).toHaveLength(0);
    expect(o.calls).toHaveLength(0);
    // The bus has some of its own. An endless one would go off at once.
    expect(timers.mock.calls.map(([, ms]) => ms)).not.toContain(Number.POSITIVE_INFINITY);
    expect(vi.getTimerCount()).toBe(0);
    timers.mockRestore();
  });

  it.each(['soon', 'now', 'visit'] as const)("their %s costs nobody else the pass that is planned, and doesn't bring it forward", async (start) => {
    vi.useFakeTimers();
    const o = office();
    o.members.delete(BOB);
    o.worker.soon(o.from(ALICE));
    await vi.advanceTimersByTimeAsync(0);
    o.worker[start](o.from(BOB));
    await vi.advanceTimersByTimeAsync(5 * MINUTE - 1);
    expect(o.worker.state('a')).toBe('idle');
    expect(o.passes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(o.passes.map(({ user }) => user)).toEqual([ALICE]);
  });

  it.each([
    ['soon', 'before'],
    ['now', 'before'],
    ['visit', 'before'],
    ['soon', 'after'],
    ['now', 'after'],
    ['visit', 'after'],
  ] as const)('nor does their %s cost one that waits in line, and it is still working: %s her', async (start, when) => {
    vi.useFakeTimers();
    const o = office();
    o.members.delete(BOB);
    o.worker.now(o.from(ALICE, 'first'));
    o.worker.now(o.from(CAROL, 'other'));
    if (when === 'before') o.worker[start](o.from(BOB));
    o.worker.now(o.from(ALICE));
    if (when === 'after') o.worker[start](o.from(BOB));
    await vi.advanceTimersByTimeAsync(0);
    expect(o.worker.state('a')).toBe('working');
    o.passes[0]!.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(o.worker.state('a')).toBe('working');
    expect(o.passes.slice(2).map(({ agent, user }) => [agent, user])).toEqual([['a', ALICE]]);
    // Whoever came before her was asked for, and refused.
    expect(o.resolveCalls.includes(BOB)).toBe(when === 'before' && start !== 'soon');
  });

  it("someone else's change still gets its pass, and when it was due", async () => {
    vi.useFakeTimers();
    const o = office();
    o.members.delete(BOB);
    o.worker.soon(o.from(ALICE));
    for (let ms = 5000; ms < 5 * MINUTE; ms += 5000) {
      await vi.advanceTimersByTimeAsync(5000);
      o.worker.visit(o.from(BOB));
      await vi.advanceTimersByTimeAsync(0);
      expect(o.worker.state('a')).toBe('idle');
    }
    expect(o.passes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(o.passes.map(({ user }) => user)).toEqual([ALICE]);
  });

  it('with several of them before her, too', async () => {
    const o = office({ quietMs: 5 });
    o.members.delete(BOB);
    o.members.delete(CAROL);
    for (const user of [CAROL, BOB, ALICE]) o.worker.soon(o.from(user));
    expect((await o.pass(1)).user).toBe(ALICE);
    expect(o.resolveCalls).toEqual([CAROL, BOB, ALICE]);
  });

  it('someone who waits in line keeps the place', async () => {
    const o = office();
    o.members.delete(BOB);
    o.worker.now(o.from(ALICE, 'first'));
    const first = await o.pass(1);
    o.worker.now(o.from(CAROL, 'other'));
    const other = await o.pass(2);
    o.worker.visit(o.from(BOB, 'a'));
    o.worker.now(o.from(ALICE, 'a'));
    o.worker.now(o.from(ALICE, 'behind'));
    first.end();
    const third = await o.pass(3);
    expect([third.agent, third.user]).toEqual(['a', ALICE]);
    expect(o.resolveCalls).toEqual([ALICE, CAROL, BOB, ALICE]);
    third.end();
    expect((await o.pass(4)).agent).toBe('behind');
    other.end();
  });

  it('a change that comes while they wait in line still waits until it is quiet', async () => {
    vi.useFakeTimers();
    const o = office();
    // An earlier change has had its pass. Its time doesn't count for this one.
    o.worker.soon(o.from(ALICE));
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    o.passes[0]!.end();
    await vi.advanceTimersByTimeAsync(HOUR);
    o.worker.now(o.from(ALICE, 'first'));
    o.worker.now(o.from(CAROL, 'other'));
    await vi.advanceTimersByTimeAsync(0);
    o.members.delete(BOB);
    o.worker.visit(o.from(BOB));
    o.worker.soon(o.from(ALICE));
    o.worker.visit(o.from(BOB));
    for (const pass of [...o.passes]) pass.end();
    await vi.advanceTimersByTimeAsync(5 * MINUTE - 1);
    expect(o.passes).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(o.passes).toHaveLength(4);
  });

  it('their change is not counted as quiet time for the next one', async () => {
    vi.useFakeTimers();
    const o = office();
    o.members.delete(BOB);
    o.worker.soon(o.from(BOB));
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(o.resolveCalls).toEqual([BOB]);
    o.worker.soon(o.from(ALICE));
    await vi.advanceTimersByTimeAsync(5 * MINUTE - 1);
    expect(o.passes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(o.passes).toHaveLength(1);
  });

  it('changes nothing about what a visit by someone else would do', async () => {
    const o = office({ restMs: HOUR });
    await o.sorted();
    o.clock.ahead += HOUR;
    o.members.delete(BOB);
    o.worker.visit(o.from(BOB));
    await settle();
    // Within the rest again: there is nothing to do.
    o.clock.ahead -= HOUR;
    o.worker.visit(o.from(ALICE));
    expect(o.worker.state('a')).toBe('idle');
  });

  it('and what is planned for later holds no place in line because of them', async () => {
    vi.useFakeTimers();
    const o = office();
    o.members.delete(BOB);
    o.worker.now(o.from(ALICE, 'first'));
    o.worker.soon(o.from(ALICE));
    await vi.advanceTimersByTimeAsync(0);
    o.worker.visit(o.from(BOB));
    await vi.advanceTimersByTimeAsync(MINUTE);
    o.worker.now(o.from(ALICE, 'second'));
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    o.passes[0]!.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(o.passes.map(({ agent }) => agent)).toEqual(['first', 'second']);
  });

  it('what is asked for while they are being refused is not lost', async () => {
    const o = office();
    o.members.delete(BOB);
    o.worker.now(o.from(BOB));
    // Not answered yet.
    o.worker.now(o.from(ALICE));
    expect((await o.pass(1)).user).toBe(ALICE);
  });
});

describe('several who ask for the same agent', () => {
  it('never get two passes at a time, whatever else is asked for', async () => {
    const o = office();
    o.worker.now(o.from(BOB));
    // Nobody has said yet whether Bob may use it.
    o.worker.now(o.from(ALICE));
    o.worker.now(o.from(CAROL, 'c'));
    await o.pass(2);
    expect(o.passes.map(({ agent, user }) => [agent, user])).toEqual([
      ['a', BOB],
      ['c', CAROL],
    ]);
  });

  it('go to the end of the line when it has just had a pass', async () => {
    const o = office();
    o.worker.now(o.from(ALICE));
    const first = await o.pass(1);
    o.worker.now(o.from(ALICE));
    o.worker.now(o.from(ALICE, 'b'));
    first.end();
    expect((await o.pass(2)).agent).toBe('b');
  });

  it('it has to be quiet after the last change, also when they come during a pass', async () => {
    vi.useFakeTimers();
    const o = office({ quietMs: 1000, restMs: 1 });
    o.worker.now(o.from(ALICE));
    await vi.advanceTimersByTimeAsync(0);
    o.worker.soon(o.from(ALICE));
    await vi.advanceTimersByTimeAsync(1000);
    o.worker.soon(o.from(ALICE));
    o.passes[0]!.end();
    await vi.advanceTimersByTimeAsync(999);
    expect(o.passes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(o.passes).toHaveLength(2);
  });

  it('the first pays, also when somebody else would be free sooner', async () => {
    const o = office();
    o.worker.now(o.from(ALICE, 'first'));
    const first = await o.pass(1);
    o.worker.now(o.from(ALICE));
    o.worker.visit(o.from(BOB));
    expect(o.worker.state('a')).toBe('working');
    expect(o.passes).toHaveLength(1);
    first.end();
    expect((await o.pass(2)).user).toBe(ALICE);
  });

  it('one pass is for all who asked before it, and there is no other after it', async () => {
    vi.useFakeTimers();
    const o = office();
    o.worker.soon(o.from(ALICE));
    o.worker.soon(o.from(BOB));
    o.worker.now(o.from(CAROL));
    await vi.advanceTimersByTimeAsync(0);
    o.passes[0]!.end();
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(o.passes.map(({ user }) => user)).toEqual([CAROL]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('when nobody can say who may use it, the others get their turn after the minute', async () => {
    vi.useFakeTimers();
    const o = office();
    const resolve = vi.spyOn(o.bus, 'call').mockRejectedValueOnce(DOWN);
    o.worker.soon(o.from(ALICE));
    // It starts at once, and is the one that fails.
    o.worker.now(o.from(CAROL));
    o.worker.now(o.from(BOB));
    await vi.advanceTimersByTimeAsync(0);
    resolve.mockRestore();
    expect(o.worker.state('a')).toBe('stopped');
    await vi.advanceTimersByTimeAsync(MINUTE - 1);
    expect(o.passes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(o.passes.map(({ user }) => user)).toEqual([BOB]);
  });

  it('more to do goes on at once, also when the same person has only chatted since', async () => {
    const o = office();
    o.worker.now(o.from(ALICE));
    const first = await o.pass(1);
    o.worker.soon(o.from(BOB));
    o.worker.soon(o.from(ALICE));
    await goesOn(first);
    expect((await o.pass(2)).user).toBe(ALICE);
  });
});

describe('when the model does not work', () => {
  it('no key', async () => {
    const c = await company();
    await c.learn(FELLSIDE);
    c.say = () => Promise.reject(NO_KEY);
    c.worker.now(c.from());
    await c.isOver(1);
    expect(c.calls()).toBe(1);
    expect(c.worker.state('a')).toBe('stopped');
    expect(c.ended()).toEqual([
      {
        level: 'warn',
        event: 'memory_pages_stopped',
        bindings: { agentId: 'a', code: 'no-anthropic-credential', name: 'PluginError', plugin: 'llm' },
      },
    ]);
    expect(JSON.stringify(c.h.logs)).not.toContain('Fellside');

    c.worker.now(c.from());
    for (let n = 0; n < 5; n += 1) await aTurn();
    expect(c.calls()).toBe(1);

    c.say = undefined;
    c.clock.ahead += MINUTE;
    c.worker.now(c.from());
    await c.isOver(2);
    expect(c.worker.state('a')).toBe('idle');
    expect(await c.placed()).toBe(2);
  });

  it('a model that talks nonsense', async () => {
    const c = await company();
    await c.learn(many(100));
    const asked: string[][] = [];
    c.say = ({ values }) => {
      asked.push(values);
      return REFUSED;
    };
    c.worker.now(c.from());
    await c.isOver(1);
    expect(asked).toHaveLength(3);
    expect(asked[2]).toEqual([HARMLESS]);
    expect(c.worker.state('a')).toBe('stopped');
    expect(c.ended()[0]).toMatchObject({ level: 'warn', bindings: { name: 'Unusable' } });
    expect(await c.placed()).toBe(0);

    c.say = undefined;
    c.clock.ahead += MINUTE;
    c.worker.now(c.from());
    await c.isOver(2);
    expect(await c.placed()).toBe(100);
    expect((await c.doc())!.loose).toEqual([]);
  });

  it('an answer that was cut off or refused is none, and only then', async () => {
    const o = office();
    o.worker.now(o.from(ALICE));
    const pass = await o.pass(1);
    for (const stopReason of ['max_tokens', 'unknown', 'tool_use', 'stop_sequence']) {
      o.answer = async () => ({ text: 'About Fellside', stopReason });
      const error = await pass.deps.ask(PROMPT).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(Unusable);
      // It goes back to the model.
      expect((error as Error).message).not.toContain('Fellside');
    }
    o.answer = async () => ({ text: 'fine', stopReason: 'end_turn' });
    await expect(pass.deps.ask(PROMPT)).resolves.toBe('fine');

    // A hook that is broken isn't a refused note.
    for (const nothing of [null, undefined, {}, { stopReason: 'end_turn' }, { text: 7, stopReason: 'end_turn' }]) {
      o.answer = async () => nothing;
      const error = await pass.deps.ask(PROMPT).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(Unusable);
    }
    o.answer = () => Promise.reject(DOWN);
    await expect(pass.deps.ask(PROMPT)).rejects.toBe(DOWN);
  });

  it('a failure stays in the worker, and the next one gets its place', async () => {
    const o = office();
    const broken = { ...capturingLogger([]), info: () => { throw new Error('no log'); }, warn: () => { throw new Error('no log'); } };
    for (const [at, agent] of ['a', 'b', 'c', 'd'].entries()) {
      o.worker.now(o.from(ALICE, agent, { logger: broken }));
      const pass = await o.pass(at + 1);
      if (at % 2 === 0) pass.end();
      else pass.fail('not even an error');
      await until(() => o.worker.state(agent) !== 'working');
      expect(o.worker.state(agent)).toBe(at % 2 === 0 ? 'idle' : 'stopped');
    }
  });
});

describe('who pays', () => {
  const users = (o: { passes: StandIn[] }): string[] => o.passes.map(({ user }) => user);

  it.each([
    ['soon', 25 * MINUTE, 5 * MINUTE],
    ['soon', 5000, 5 * MINUTE],
    ['now', 50_000, 0],
    ['now', 5000, 0],
  ] as const)('who is over their own spend limit and looks again and again holds up nobody: after a %s, every %i ms', async (start, every, due) => {
    vi.useFakeTimers();
    const o = office();
    o.answer = (_, { userId }) => (userId === BOB ? Promise.reject(DOWN) : Promise.resolve({ text: '{}', stopReason: 'end_turn' }));
    let ended = 0;
    let began: number | undefined;
    const goOn = async (ms: number): Promise<void> => {
      for (let n = 0; n < ms / 1000; n += 1) {
        await vi.advanceTimersByTimeAsync(1000);
        for (; ended < o.passes.length; ended += 1) {
          const pass = o.passes[ended]!;
          if (pass.user === ALICE) began ??= Date.now();
          await ask(pass, 1).then(() => pass.end(), pass.fail);
        }
      }
    };
    o.worker.visit(o.from(BOB));
    await goOn(1000);
    const asked = Date.now();
    o.worker[start](o.from(ALICE));
    while (began === undefined && Date.now() - asked < 3 * HOUR) {
      o.worker.visit(o.from(BOB));
      await goOn(every);
    }
    expect(began).toBeGreaterThanOrEqual(asked + due);
    // One of his can have stopped a moment before, and that minute holds for her too.
    expect(began).toBeLessThanOrEqual(asked + due + MINUTE);
    expect(users(o).filter((user) => user === BOB).length).toBeLessThanOrEqual(due / MINUTE + 1);
  });

  it('the first to ask, when the time of both has come', async () => {
    vi.useFakeTimers();
    const o = office({ callsPerDay: 100 });
    for (const user of [ALICE, BOB, CAROL, ALICE]) o.worker.soon(o.from(user));
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(users(o)).toEqual([ALICE]);
    // Hers comes to nothing. She asks again, and is behind the others now.
    o.worker.now(o.from(ALICE));
    o.passes[0]!.fail(DOWN);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(users(o)).toEqual([ALICE, BOB]);
    o.passes[1]!.fail(DOWN);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(users(o)).toEqual([ALICE, BOB, CAROL]);
    o.passes[2]!.fail(DOWN);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(users(o)).toEqual([ALICE, BOB, CAROL, ALICE]);
  });

  it('whoever looks, while the time of the others has not come', async () => {
    vi.useFakeTimers();
    const o = office();
    o.worker.soon(o.from(ALICE));
    o.worker.visit(o.from(BOB));
    await vi.advanceTimersByTimeAsync(0);
    expect(users(o)).toEqual([BOB]);
    // There is more: he goes on, also when others want it now, and she had asked before him.
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    o.worker.now(o.from(CAROL));
    o.worker.now(o.from(ALICE));
    await goesOn(o.passes[0]!);
    await vi.advanceTimersByTimeAsync(0);
    expect(users(o)).toEqual([BOB, BOB]);
  });

  it.each(['fail', 'limit'] as const)("a rest that is nearly over doesn't begin again after a pass that came to nothing: %s", async (how) => {
    vi.useFakeTimers();
    const o = office({ callsPerDay: 100 });
    o.worker.now(o.from(CAROL));
    await vi.advanceTimersByTimeAsync(0);
    o.passes[0]!.end();
    await vi.advanceTimersByTimeAsync(0);
    o.worker.soon(o.from(ALICE));
    await vi.advanceTimersByTimeAsync(28 * MINUTE);
    o.worker.visit(o.from(BOB));
    await vi.advanceTimersByTimeAsync(0);
    if (how === 'fail') o.passes[1]!.fail(DOWN);
    else await ask(o.passes[1]!, 101).catch(o.passes[1]!.fail);
    await vi.advanceTimersByTimeAsync(2 * MINUTE - 1);
    expect(users(o)).toEqual([CAROL, BOB]);
    await vi.advanceTimersByTimeAsync(1);
    expect(users(o)).toEqual([CAROL, BOB, ALICE]);
  });

  it('nobody at once after a pass that made no call, however many wait for it', async () => {
    vi.useFakeTimers();
    const o = office();
    o.worker.now(o.from(CAROL));
    await vi.advanceTimersByTimeAsync(0);
    o.worker.now(o.from(ALICE));
    o.worker.now(o.from(BOB));
    o.passes[0]!.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(users(o)).toEqual([CAROL, ALICE]);
    o.passes[1]!.end(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(o.worker.state('a')).toBe('idle');
    await vi.advanceTimersByTimeAsync(30 * MINUTE - 1);
    expect(users(o)).toEqual([CAROL, ALICE]);
    await vi.advanceTimersByTimeAsync(1);
    expect(users(o)).toEqual([CAROL, ALICE, ALICE]);
  });
});

describe("a pass that doesn't get to its end", () => {
  /** Bob asks before Alice, and is about to use up his day. His other agent has made so many calls. */
  const bobFirst = async (made: number, start: 'soon' | 'now' | 'visit') => {
    vi.useFakeTimers();
    const o = office({ callsPerDay: 100 });
    o.worker.now(o.from(BOB, 'his'));
    await vi.advanceTimersByTimeAsync(0);
    o.worker[start](o.from(BOB));
    o.worker.soon(o.from(ALICE));
    await ask(o.passes[0]!, made);
    return o;
  };
  const users = (o: { passes: StandIn[] }): string[] => o.passes.map(({ user }) => user);

  it.each(['soon', 'now', 'visit'] as const)('never begins without calls: after a %s, it is for who asked after them, when that is due', async (start) => {
    const o = await bobFirst(100, start);
    o.passes[0]!.end();
    await vi.advanceTimersByTimeAsync(5 * MINUTE - 1);
    expect(o.worker.state('a')).toBe('idle');
    expect(users(o)).toEqual([BOB]);
    await vi.advanceTimersByTimeAsync(1);
    expect(users(o)).toEqual([BOB, ALICE]);
  });

  it.each(['soon', 'now', 'visit'] as const)("ends at the day's limit: after a %s, who asked after them gets one of their own", async (start) => {
    const o = await bobFirst(99, start);
    o.passes[0]!.end();
    // One call is enough to begin with.
    await vi.advanceTimersByTimeAsync(start === 'soon' ? 5 * MINUTE : 0);
    expect(users(o)).toEqual([BOB, BOB]);
    await ask(o.passes[1]!, 2).catch(o.passes[1]!.fail);
    await vi.advanceTimersByTimeAsync(0);
    // When hers is due, it follows at once.
    expect(o.worker.state('a')).toBe(start === 'soon' ? 'working' : 'idle');
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(users(o)).toEqual([BOB, BOB, ALICE]);
    o.passes[2]!.end();
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(users(o)).toHaveLength(3);
  });

  it('nor do they lose it when it went on once or twice before the limit', async () => {
    const o = await bobFirst(50, 'now');
    o.passes[0]!.end();
    await vi.advanceTimersByTimeAsync(0);
    for (const calls of [20, 30]) {
      await ask(o.passes.at(-1)!, calls);
      o.passes.at(-1)!.end(true);
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(users(o)).toEqual([BOB, BOB, BOB]);
    expect(o.worker.state('a')).toBe('idle');
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(users(o)).toEqual([BOB, BOB, BOB, ALICE]);
  });

  it('who was waiting for it still is, and theirs begins at once', async () => {
    vi.useFakeTimers();
    const o = office({ callsPerDay: 100 });
    for (const user of [CAROL, BOB, ALICE]) o.worker.now(o.from(user));
    await vi.advanceTimersByTimeAsync(0);
    // The others came during this one. Whoever waits doesn't wait for the rest after it.
    o.passes[0]!.end();
    await vi.advanceTimersByTimeAsync(0);
    await ask(o.passes[1]!, 101).catch(o.passes[1]!.fail);
    await vi.advanceTimersByTimeAsync(0);
    expect(users(o)).toEqual([CAROL, BOB, ALICE]);
    expect(o.worker.state('a')).toBe('working');
  });

  it("stops at somebody's own spend limit, which says nothing about the others", async () => {
    vi.useFakeTimers();
    const o = office();
    o.worker.soon(o.from(ALICE));
    o.worker.visit(o.from(BOB));
    await vi.advanceTimersByTimeAsync(0);
    o.answer = () => Promise.reject(new PluginError({ code: 'user-monthly-limit', plugin: 'llm', message: 'paused' }));
    await ask(o.passes[0]!, 1).catch(o.passes[0]!.fail);
    await vi.advanceTimersByTimeAsync(0);
    expect(o.worker.state('a')).toBe('stopped');
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(users(o)).toEqual([BOB, ALICE]);
    // Each failure uses up one person's request, so it is over when they all had theirs.
    o.passes[1]!.fail(DOWN);
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(users(o)).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('but gets to it for everyone who asked before it began', async () => {
    vi.useFakeTimers();
    const o = office();
    o.worker.soon(o.from(ALICE));
    o.worker.now(o.from(BOB));
    await vi.advanceTimersByTimeAsync(0);
    await goesOn(o.passes[0]!);
    await vi.advanceTimersByTimeAsync(0);
    o.passes.at(-1)!.end();
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(users(o)).toEqual([BOB, BOB]);
  });

  it('has more to do and made no call: the next one waits like a change', async () => {
    vi.useFakeTimers();
    const o = office();
    o.worker.visit(o.from(ALICE));
    await vi.advanceTimersByTimeAsync(0);
    o.passes[0]!.end(true);
    await vi.advanceTimersByTimeAsync(30 * MINUTE - 1);
    expect(o.worker.state('a')).toBe('idle');
    expect(o.passes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(o.passes).toHaveLength(2);
    // With a call it goes on at once.
    await goesOn(o.passes[1]!);
    await vi.advanceTimersByTimeAsync(0);
    expect(o.passes).toHaveLength(3);
    // Whoever looks doesn't wait either: there is something to do.
    o.passes[2]!.end(true);
    await vi.advanceTimersByTimeAsync(0);
    o.worker.visit(o.from(BOB));
    await vi.advanceTimersByTimeAsync(0);
    expect(o.passes).toHaveLength(4);
  });

  it('nor does anyone lose their request when it made no call', async () => {
    vi.useFakeTimers();
    const o = office();
    o.worker.soon(o.from(ALICE));
    o.worker.visit(o.from(BOB));
    await vi.advanceTimersByTimeAsync(0);
    o.passes[0]!.end(true);
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(users(o)).toEqual([BOB, ALICE]);
  });
});

describe('what a day allows', () => {
  it('a limit for each person', async () => {
    const c = await company({ agent: { visibility: 'team' } }, { callsPerDay: 100 });
    for (const agent of ['a', 'b', 'shared']) await c.learn(many(60), agent);
    const looseIn = async (agent: string) => (await c.doc(agent))?.loose ?? [];
    c.worker.now(c.from(ALICE, 'a'));
    c.worker.now(c.from(ALICE, 'b'));
    await c.isOver(3);
    expect(c.calls()).toBe(100);
    // Each takes 38 memories at first: a day's calls have to reach the save. Then the first goes on.
    const ms = expect.any(Number) as number;
    expect(c.ended()).toEqual(
      [
        { agentId: 'a', calls: 41, filed: 38, written: 38, ms },
        { agentId: 'b', calls: 41, filed: 38, written: 38, ms },
        { agentId: 'a', calls: 18, ms, code: 'pages-day-limit' },
      ].map((bindings) => ({ level: 'info', event: 'memory_pages_pass', bindings })),
    );
    c.worker.now(c.from(ALICE, 'shared'));
    for (const agent of ['a', 'b', 'shared']) {
      expect(c.worker.state(agent)).toBe('idle');
      expect(await looseIn(agent)).toEqual([]);
    }
    expect(await c.placed('shared')).toBe(0);

    c.worker.now(c.from(BOB, 'shared'));
    await until(() => c.worker.state('shared') === 'idle');
    expect(await c.placed('shared')).toBe(60);

    // Hers go on with the next visit, on the next day.
    c.worker.visit(c.from(ALICE, 'b'));
    expect(c.worker.state('b')).toBe('idle');
    c.clock.ahead += 24 * HOUR;
    for (const agent of ['a', 'b']) {
      c.worker.visit(c.from(ALICE, agent));
      await until(() => c.worker.state(agent) === 'idle');
      expect(await c.placed(agent)).toBe(60);
      expect(await looseIn(agent)).toEqual([]);
      expect((await c.doc(agent))!.things.every(({ sentences }) => sentences.length === 1)).toBe(true);
    }
    expect(c.h.logs.filter(({ level }) => level === 'warn')).toEqual([]);
  });

  it('hands over what is left', async () => {
    const o = office({ callsPerDay: 100 });
    o.worker.now(o.from(ALICE, 'a'));
    const first = await o.pass(1);
    expect(first.deps.callsLeft).toBe(100);
    await ask(first, 90);
    first.end();
    o.worker.now(o.from(ALICE, 'b'));
    const second = await o.pass(2);
    expect(second.deps.callsLeft).toBe(10);
    o.worker.now(o.from(BOB, 'c'));
    expect((await o.pass(3)).deps.callsLeft).toBe(100);
    await ask(second, 10);
    second.end();
    await o.isOver(2);

    // Hours later it is still the same day.
    o.clock.ahead += 11 * HOUR;
    for (const agent of ['a', 'b', 'd']) o.worker.now(o.from(ALICE, agent));
    await aTurn();
    expect(o.passes).toHaveLength(3);
    o.clock.ahead += HOUR;
    o.worker.now(o.from(ALICE, 'a'));
    expect((await o.pass(4)).deps.callsLeft).toBe(100);
  });

  it('the day is the one in UTC, and a call counts on the day it is made', async () => {
    const o = office({ callsPerDay: 100 });
    o.clock.ahead += 11 * HOUR + 59 * MINUTE;
    o.worker.now(o.from(ALICE, 'a'));
    const first = await o.pass(1);
    await ask(first, 80);
    o.clock.ahead += MINUTE;
    await ask(first, 30);
    first.end();
    await o.isOver(1);
    o.worker.now(o.from(ALICE, 'b'));
    expect((await o.pass(2)).deps.callsLeft).toBe(70);
  });

  it('no call beyond it, and the pass is told so in a way that costs no memory', async () => {
    const o = office({ callsPerDay: 100 });
    // One that fails counts as well.
    o.answer = () => Promise.reject(DOWN);
    o.worker.now(o.from(ALICE));
    const pass = await o.pass(1);
    for (let n = 0; n < 60; n += 1) await pass.deps.ask(PROMPT).catch(() => undefined);
    o.answer = async () => ({ text: 'fine', stopReason: 'end_turn' });
    // At the same time: counted before they are made.
    const answers = await Promise.allSettled(Array.from({ length: 50 }, () => pass.deps.ask(PROMPT)));
    expect(o.calls).toHaveLength(100);
    const refused = answers.flatMap((answer) => (answer.status === 'rejected' ? [answer.reason as unknown] : []));
    expect(refused).toHaveLength(10);
    for (const error of refused) {
      expect(error).toBeInstanceOf(PluginError);
      expect(error).not.toBeInstanceOf(Unusable);
      expect(error).toMatchObject({ code: 'pages-day-limit', plugin: '@ax/memory' });
    }

    pass.fail(refused[0]);
    await o.isOver(1);
    expect(o.worker.state('a')).toBe('idle');
    expect(o.logs).toEqual([
      { level: 'info', event: 'memory_pages_pass', bindings: { agentId: 'a', calls: 100, ms: expect.any(Number), code: 'pages-day-limit' } },
    ]);
  });

  it('more to do and no calls left: it is over for today', async () => {
    const o = office({ callsPerDay: 100 });
    // A rest is running, so a visit starts nothing unless there is something to do.
    await o.sorted(CAROL);
    o.worker.now(o.from(ALICE));
    const pass = await o.pass(2);
    await ask(pass, 100);
    pass.end(true);
    await o.isOver(2);
    expect(o.worker.state('a')).toBe('idle');
    await aTurn();
    expect(o.passes).toHaveLength(2);
    // Not for somebody else who looks.
    o.worker.visit(o.from(BOB));
    expect((await o.pass(3)).user).toBe(BOB);
  });

  it('who has no calls left pays for nothing, and somebody else does', async () => {
    const o = office({ callsPerDay: 100, quietMs: 30 });
    o.worker.now(o.from(BOB, 'other'));
    const other = await o.pass(1);
    await ask(other, 100);
    other.end();
    await o.isOver(1);

    o.worker.soon(o.from(BOB));
    o.worker.soon(o.from(ALICE));
    const first = await o.pass(2);
    expect(first.user).toBe(ALICE);
    // During a pass as well, and when there is more.
    o.worker.soon(o.from(BOB));
    await goesOn(first);
    const second = await o.pass(3);
    expect(second.user).toBe(ALICE);
    second.end();
    await o.isOver(3);

    // Alone they start none, but it is still a change: the next one who looks gets it.
    o.worker.visit(o.from(ALICE));
    expect(o.worker.state('a')).toBe('idle');
    o.worker.now(o.from(BOB));
    expect(o.worker.state('a')).toBe('idle');
    o.worker.visit(o.from(ALICE));
    expect((await o.pass(4)).user).toBe(ALICE);
  });

  it('nor do they start at once what someone else has planned for later', async () => {
    const o = office({ callsPerDay: 100 });
    o.worker.now(o.from(BOB, 'other'));
    const first = await o.pass(1);
    await ask(first, 100);
    first.end();
    await o.isOver(1);
    o.worker.soon(o.from(ALICE));
    for (const start of ['now', 'visit'] as const) {
      o.worker[start](o.from(BOB));
      expect(o.worker.state('a')).toBe('idle');
    }
    expect(o.resolveCalls).toEqual([BOB]);
  });

  it('on the next day they can start one again, without a new change', async () => {
    const o = office({ callsPerDay: 100, quietMs: 5 });
    o.worker.now(o.from(ALICE, 'other'));
    const first = await o.pass(1);
    await ask(first, 100);
    first.end();
    await o.isOver(1);
    // Its time comes today, and there is nobody to pay for it.
    o.worker.soon(o.from(ALICE));
    await new Promise((resolve) => setTimeout(resolve, 20));
    o.worker.visit(o.from(ALICE));
    expect(o.worker.state('a')).toBe('idle');
    expect(o.passes).toHaveLength(1);

    o.clock.ahead += 24 * HOUR;
    o.worker.visit(o.from(ALICE));
    expect((await o.pass(2)).user).toBe(ALICE);
  });

  it('on the next day they come first again, when they asked first', async () => {
    vi.useFakeTimers();
    const o = office({ callsPerDay: 100 });
    o.clock.ahead += 11 * HOUR + 57 * MINUTE;
    o.worker.now(o.from(BOB, 'other'));
    await vi.advanceTimersByTimeAsync(0);
    await ask(o.passes[0]!, 100);
    o.passes[0]!.end();
    await vi.advanceTimersByTimeAsync(0);
    o.worker.soon(o.from(BOB));
    o.worker.soon(o.from(ALICE));
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(o.passes.map(({ user }) => user)).toEqual([BOB, BOB]);
  });

  it('a pass in line goes to who asked next, when the first one has used up the day', async () => {
    const o = office({ callsPerDay: 100 });
    o.worker.now(o.from(ALICE, 'first'));
    const first = await o.pass(1);
    o.worker.now(o.from(CAROL, 'other'));
    await o.pass(2);
    o.worker.now(o.from(ALICE, 'a'));
    o.worker.now(o.from(BOB, 'a'));
    await ask(first, 100);
    first.end();
    const third = await o.pass(3);
    expect([third.agent, third.user]).toEqual(['a', BOB]);
  });

  it('a change just before midnight is sorted by whoever made it, when its time has come', async () => {
    vi.useFakeTimers();
    const o = office({ callsPerDay: 100 });
    o.clock.ahead += 11 * HOUR + 57 * MINUTE;
    o.worker.now(o.from(ALICE, 'other'));
    await vi.advanceTimersByTimeAsync(0);
    await ask(o.passes[0]!, 100);
    o.passes[0]!.end();
    await vi.advanceTimersByTimeAsync(0);
    o.worker.soon(o.from(ALICE));
    // Today that starts none, and takes nothing back.
    o.worker.now(o.from(ALICE));
    o.worker.visit(o.from(ALICE));
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(o.passes).toHaveLength(2);
  });

  it('who was waiting when their calls ran out is not waiting the next day, and nothing starts by itself', async () => {
    vi.useFakeTimers();
    const o = office({ callsPerDay: 100 });
    o.worker.now(o.from(ALICE, 'hers'));
    o.worker.now(o.from(BOB, 'his'));
    // One in line, one asked for during a pass.
    o.worker.now(o.from(ALICE, 'in line'));
    await vi.advanceTimersByTimeAsync(0);
    o.worker.now(o.from(ALICE, 'his'));
    await ask(o.passes[0]!, 100);
    for (const pass of [...o.passes]) pass.end();
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    o.worker.now(o.from(CAROL, 'another'));
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(o.passes.map(({ agent }) => agent)).toEqual(['hers', 'his', 'another']);
    for (const agent of ['hers', 'his', 'in line']) expect(o.worker.state(agent)).toBe('idle');
  });
});

describe('a pass that has to end in the middle', () => {
  // CHECK, HOME, GROUP, TOPIC, three WRITE and a LOOK.
  const STEPS = [1, 2, 3, 4, 5, 6, 7, 8];
  const NEW: Memory[] = [
    ...['Leeds', 'on Mondays', 'by phone', 'late'].map((value, n): Memory => [`fellside | note_${n} | ${value}`, CUSTOMER, 'Fellside']),
    ['quill | launch | in May', 'Projects', 'Quill'],
    ['harbour | rent | unpaid', 'Operations', 'Harbour'],
  ];
  /** Has one thing with two memories, and six new ones that nothing has sorted. */
  async function halfSorted() {
    const c = await company({}, { callsPerDay: 100 });
    await c.learn(FELLSIDE);
    c.worker.now(c.from());
    await c.isOver(1);
    c.clock.ahead += 24 * HOUR;
    await c.learn(NEW);
    return c;
  }
  async function expectAllSorted(c: Awaited<ReturnType<typeof halfSorted>>): Promise<void> {
    const doc = (await c.doc())!;
    expect(Object.fromEntries(doc.things.map((thing) => [thing.name, placesIn({ ...doc, things: [thing], loose: [] }).length]))).toEqual({
      Fellside: 6,
      Quill: 1,
      Harbour: 1,
    });
    expect(doc.loose).toEqual([]);
    expect(doc.things.every(({ sentences, unseen }) => sentences.length > 0 && unseen.length === 0)).toBe(true);
  }

  it('makes eight calls when nothing ends it', async () => {
    const c = await halfSorted();
    const before = c.calls();
    c.worker.now(c.from());
    await c.isOver(2);
    expect(c.calls() - before).toBe(STEPS.length);
    await expectAllSorted(c);
  });

  it.each(STEPS)("the day's limit before call %i costs no memory", async (step) => {
    const c = await halfSorted();
    // Another agent has taken the rest.
    vi.mocked(sortPages).mockImplementationOnce(async (_bus, _ctx, _access, { ask: askOnce, callsLeft }) => {
      for (let n = 0; n < callsLeft - (step - 1); n += 1) await askOnce(PROMPT).catch(() => undefined);
      return { more: false, filed: 0, written: 0 };
    });
    c.worker.now(c.from(ALICE, 'other'));
    await c.isOver(2);
    c.worker.now(c.from());
    await until(() => c.worker.state('a') === 'idle');
    expect((await c.doc())!.loose).toEqual([]);

    c.clock.ahead += 24 * HOUR;
    c.worker.visit(c.from());
    await until(() => c.worker.state('a') === 'idle');
    await expectAllSorted(c);
    expect(c.h.logs.filter(({ level }) => level === 'warn')).toEqual([]);
  });

  it.each(STEPS)('a shutdown during call %i costs no memory', async (step) => {
    const c = await halfSorted();
    const before = c.calls();
    c.say = () => (c.calls() - before >= step ? new Promise(() => {}) : undefined);
    c.worker.now(c.from());
    // Not exactly: the three WRITE go out together.
    await until(() => c.calls() - before >= step);
    await c.worker.shutdown();
    expect((await c.doc())!.loose).toEqual([]);

    c.say = undefined;
    const { worker } = workerOn(c.h.bus, {});
    worker.visit(c.from());
    await until(() => worker.state('a') === 'idle');
    await expectAllSorted(c);
  });
});

describe('a call', () => {
  it('goes to the model that was chosen, with little effort and no tools', async () => {
    const o = office();
    o.worker.now(o.from(ALICE));
    await ask(await o.pass(1), 1);
    expect(o.calls).toEqual([
      {
        model: 'claude-sonnet-5-6',
        system: 'the system',
        messages: [{ role: 'user', content: 'the user' }],
        maxTokens: 16_000,
        reasoningEffort: 'low',
      },
    ]);
  });

  it('its context is its own', async () => {
    const c = await company({ ownModel: true });
    const seen: AgentContext[] = [];
    const answer = pagesModel({
      March: { page: CUSTOMER, thing: 'Fellside' },
      'the back door': { page: 'Operations', thing: 'Office' },
    });
    c.h.bus.registerService<LlmCallInput, LlmCallOutput>('llm:call:anthropic', 'test', async (ctx, input) => {
      seen.push(ctx);
      return answer(input, seen.length);
    });
    await engineRecord(c.h.bus, c.from(), [
      { about: 'fellside', relation: 'renewal', value: 'March', when: '2026-12-01T09:00:00.000Z', ownerUserId: ALICE, audience: 'shared' },
      { about: 'office', relation: 'key', value: 'the back door', when: '2026-12-02T09:00:00.000Z', ownerUserId: ALICE, audience: 'private' },
    ]);
    const chat = c.h.ctx({ agentId: 'a', audience: 'shared', source: 'external', conversationId: 'c-1', sessionId: 'chat' });
    c.worker.now(chat);
    await c.isOver(1);
    // Both, or the private one would look erased.
    expect(await c.placed()).toBe(2);
    expect(seen.length).toBeGreaterThan(0);
    for (const ctx of seen) {
      expect(ctx).toMatchObject({ sessionId: 'memory-pages', agentId: 'a', userId: ALICE });
      expect(ctx).not.toHaveProperty('audience');
      expect(ctx).not.toHaveProperty('source');
      expect(ctx).not.toHaveProperty('conversationId');
      expect(ctx.reqId).not.toBe(chat.reqId);
    }
  });

  it('gets the time from the clock', async () => {
    const o = office();
    o.clock.ahead += 48 * HOUR;
    o.worker.now(o.from(ALICE));
    expect((await o.pass(1)).deps.now().toISOString().slice(0, 10)).toBe('2027-01-01');
  });
});

describe('an agent that is gone', () => {
  /** What `sortPages` has answered or thrown, the last time. */
  const lastPass = (): Promise<unknown> =>
    Promise.resolve(vi.mocked(sortPages).mock.results.at(-1)!.value as unknown).catch((error: unknown) => error);

  it('while a call is out: no document, no further call, and it ends at once', async () => {
    const c = await company();
    await c.learn(many(50));
    let answer = (_text: undefined): void => {};
    c.say = () => new Promise<undefined>((resolve) => (answer = resolve));
    c.worker.now(c.from());
    await until(() => c.calls() === 1);
    c.worker.drop('a');
    await deletePagesDoc(c.h.bus, c.from(), 'a');
    expect(c.worker.state('a')).toBe('idle');

    // The call has no answer yet, and the pass is over.
    expect(await lastPass()).toMatchObject({ name: 'AbortError' });
    answer(undefined);
    for (let n = 0; n < 5; n += 1) await aTurn();
    expect(c.h.storage.values.size).toBe(0);
    expect(c.calls()).toBe(1);
    expect(c.ended()).toEqual([]);

    // Its place is free.
    c.say = undefined;
    await c.learn(FELLSIDE, 'b');
    c.worker.now(c.from(ALICE, 'b'));
    await c.isOver(1);
    expect(await c.placed('b')).toBe(2);
  });

  it('before the first save of its pass', async () => {
    const c = await company();
    await c.learn(FELLSIDE);
    c.h.storage.beforeNextGet(async () => {
      c.worker.drop('a');
      await deletePagesDoc(c.h.bus, c.from(), 'a');
    });
    c.worker.now(c.from());
    await until(() => vi.mocked(sortPages).mock.results.length === 1);
    expect(await lastPass()).toMatchObject({ name: 'AbortError' });
    expect(c.h.storage.values.size).toBe(0);
    expect(c.calls()).toBe(0);
  });

  it('an answer that fails after that bothers nobody', async () => {
    const o = office();
    let fail = (_error: unknown): void => {};
    o.answer = () => new Promise((_, reject) => (fail = reject));
    o.worker.now(o.from(ALICE));
    const asked = (await o.pass(1)).deps.ask(PROMPT);
    o.worker.drop('a');
    const error = await asked.catch((reason: unknown) => reason);
    expect(error).not.toBeInstanceOf(Unusable);
    expect(error).toMatchObject({ name: 'AbortError' });
    fail(DOWN);
    for (let n = 0; n < 5; n += 1) await aTurn();
    expect(o.logs).toEqual([]);
  });

  it('what was asked for during its pass never starts', async () => {
    vi.useFakeTimers();
    const o = office();
    o.worker.now(o.from(ALICE));
    await vi.advanceTimersByTimeAsync(0);
    o.worker.now(o.from(ALICE));
    o.worker.soon(o.from(BOB));
    o.worker.drop('a');
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(o.passes).toHaveLength(1);
    expect(o.resolveCalls).toEqual([ALICE]);
  });

  it('nothing more is planned for it: not what waits, not what comes after', async () => {
    const o = office({ quietMs: 10, restMs: 10 });
    o.worker.now(o.from(ALICE, 'first'));
    const first = await o.pass(1);
    o.worker.now(o.from(ALICE, 'in line'));
    o.worker.soon(o.from(ALICE, 'waiting'));
    o.worker.now(o.from(BOB, 'running'));
    const running = await o.pass(2);
    o.worker.now(o.from(BOB, 'running'));
    const gone = ['in line', 'waiting', 'running', 'never seen'];
    for (const agent of gone) {
      o.worker.drop(agent);
      for (const start of ['soon', 'now', 'visit'] as const) o.worker[start](o.from(ALICE, agent));
      expect(o.worker.state(agent)).toBe('idle');
    }
    expect(running.deps.signal.aborted).toBe(true);
    expect(first.deps.signal.aborted).toBe(false);
    first.end();
    await o.isOver(1);
    // Set after all of those, so its timer is the last.
    o.worker.soon(o.from(ALICE, 'last'));
    expect((await o.pass(3)).agent).toBe('last');
  });
});

describe('shutdown', () => {
  it('keeps no process alive that waits for nothing else', () => {
    const o = office();
    const timers = vi.spyOn(globalThis, 'setTimeout');
    o.worker.soon(o.from(ALICE));
    const [timer] = timers.mock.results.map(({ value }) => value as NodeJS.Timeout);
    timers.mockRestore();
    expect(timer!.hasRef()).toBe(false);
  });

  it('in the middle of a call', async () => {
    const c = await company();
    await c.learn(many(50));
    let answer = (_text: undefined): void => {};
    c.say = ({ step }) => (step === 'group' ? new Promise<undefined>((resolve) => (answer = resolve)) : undefined);
    c.worker.now(c.from());
    await until(() => c.h.anthropicCalls.some(({ system }) => system?.includes('Group them by thing')));
    // The call never answers before this is over.
    await c.worker.shutdown();
    const [calls, values] = [c.calls(), new Map(c.h.storage.values)];
    answer(undefined);
    for (let n = 0; n < 20; n += 1) await aTurn();
    expect(c.h.storage.values).toEqual(values);
    expect(c.calls()).toBe(calls);
    expect(c.ended()).toEqual([]);
  });

  it('starts nothing more, and waits for the passes that are out', async () => {
    const o = office({ quietMs: 10 });
    o.worker.now(o.from(ALICE, 'a'));
    o.worker.now(o.from(ALICE, 'in line'));
    o.worker.soon(o.from(BOB, 'waiting'));
    const pass = await o.pass(1);
    await o.worker.shutdown();
    expect(pass.deps.signal.aborted).toBe(true);
    for (const start of ['soon', 'now', 'visit'] as const) o.worker[start](o.from(BOB, 'late'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(o.passes).toHaveLength(1);
  });

  it('waits for 5 seconds at most', async () => {
    vi.useFakeTimers();
    const o = office();
    // It doesn't hear the abort, as when it waits for a name.
    vi.mocked(sortPages).mockImplementation(() => new Promise(() => {}));
    o.worker.now(o.from(ALICE));
    await vi.advanceTimersByTimeAsync(0);
    let isOver = false;
    void o.worker.shutdown().then(() => (isOver = true));
    await vi.advanceTimersByTimeAsync(4999);
    expect(isOver).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(isOver).toBe(true);
    // Its pass never ends, so it isn't shut down again.
    workers.length = 0;
  });

  it('leaves no timer behind', async () => {
    vi.useFakeTimers();
    const o = office();
    o.worker.soon(o.from(ALICE));
    o.worker.now(o.from(BOB, 'b'));
    await vi.advanceTimersByTimeAsync(0);
    // Asked for during a pass, which now ends.
    o.worker.now(o.from(BOB, 'b'));
    await o.worker.shutdown();
    expect(vi.getTimerCount()).toBe(0);
  });
});
