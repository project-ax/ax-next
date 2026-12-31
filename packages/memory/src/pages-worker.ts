import {
  faultLogFields,
  makeAgentContext,
  parseModelRef,
  PluginError,
  type AgentContext,
  type HookBus,
  type LlmCallInput,
  type LlmCallOutput,
} from '@ax/core';

import { resolveMemoryAccess, type MemoryAccess } from './access.js';
import { STORAGE_GET_HOOK, STORAGE_SET_HOOK } from './incremental.js';
import { MOST_CALLS, Unusable, type Prompt } from './pages-prompts.js';
import { sortPages } from './pages-sort.js';
import { PLUGIN_NAME } from './plugin-name.js';

/**
 * When a pass over an agent's memories (`pages-sort.ts`) runs, who pays for it,
 * and how many calls it can make.
 *
 * Nothing here starts by itself, not even when the host does: only a change or
 * a visit does. All of it is kept in this process, because the chart allows one
 * host only (`validateHostReplicas`).
 */

export const DEFAULT_PAGES_MODEL = 'anthropic/claude-sonnet-5-6';

const DEFAULT_QUIET_MS = 5 * 60_000;
const DEFAULT_REST_MS = 30 * 60_000;
const DEFAULT_CALLS_PER_DAY = 150;
/** Up to its first save, one chunk of memories takes four steps, each with a run of `askEach`. */
const FEWEST_CALLS_PER_DAY = 4 * (MOST_CALLS + 1);
/** After a pass that failed. A page that is open, or pressed again, would try every few seconds. */
const RETRY_MS = 60_000;
const MOST_PASSES = 2;
const SHUTDOWN_MS = 5000;
/** A timer that is set for longer goes off at once. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;
const DAY_LIMIT = 'pages-day-limit';

export interface PagesConfig {
  /** A `provider/model-id`. Default {@link DEFAULT_PAGES_MODEL}. */
  model?: string;
  /** How long after the last change a pass starts. Default 5 min. */
  quietMs?: number;
  /** How long after a pass the next change can start one. Default 30 min. */
  restMs?: number;
  /** For one person, over all their agents, in a UTC day. Default 150, at least 100. */
  callsPerDay?: number;
}

/** `stopped`: a call or a store failed, or this host has no model or no store for the pages. */
export type Sorting = 'idle' | 'working' | 'stopped';

export interface PagesWorker {
  /** Memory changed: sort when it has been quiet for a while. */
  soon(ctx: AgentContext): void;
  /** Someone has just saved something by hand: sort now. */
  now(ctx: AgentContext): void;
  /** Someone is looking: sort now, unless the last pass got to its end and nothing has changed since. */
  visit(ctx: AgentContext): void;
  /** `working` only when a pass is under way, or somebody waits for one that comes. */
  state(agentId: string): Sorting;
  /** The agent is gone: abort its pass, and plan nothing more for it. */
  drop(agentId: string): void;
  shutdown(): Promise<void>;
}

/** Checks them, too. The plugin needs this before it has a bus: its manifest names the model's hook. */
export function pagesSettings(config: PagesConfig): {
  modelHook: string;
  modelId: string;
  quietMs: number;
  restMs: number;
  callsPerDay: number;
} {
  const { provider, modelId } = parseModelRef(config.model ?? DEFAULT_PAGES_MODEL);
  const callsPerDay = config.callsPerDay ?? DEFAULT_CALLS_PER_DAY;
  if (!Number.isFinite(callsPerDay) || callsPerDay < FEWEST_CALLS_PER_DAY) {
    throw badSetting(
      `callsPerDay must be at least ${FEWEST_CALLS_PER_DAY} (got ${String(callsPerDay)}): one chunk of memories can cost that many ` +
        'calls before any of it is saved, and with fewer an agent could begin with the same notes every day',
    );
  }
  return {
    modelHook: `llm:call:${provider}`,
    modelId,
    quietMs: timeIn(config, 'quietMs', DEFAULT_QUIET_MS),
    restMs: timeIn(config, 'restMs', DEFAULT_REST_MS),
    callsPerDay,
  };
}

function timeIn(config: PagesConfig, name: 'quietMs' | 'restMs', byDefault: number): number {
  const value = config[name] ?? byDefault;
  if (value > 0 && value <= LONGEST_TIMER_MS) return value;
  throw badSetting(`${name} must be a positive number of milliseconds, 24 days at most (got ${String(value)})`);
}

function badSetting(message: string): PluginError {
  return new PluginError({ code: 'invalid-payload', plugin: PLUGIN_NAME, message: `pages.${message}` });
}

/** Who asked. Not their whole context: a chat in a shared channel may read less than a pass has to. */
type Person = Pick<AgentContext, 'userId' | 'logger'>;

interface Ask {
  by: Person;
  /** When it has been quiet long enough after their change. Undefined: they are waiting for the pass. */
  quietAt: number | undefined;
}

interface Pass {
  by: Person;
  /** What the others had asked for when it began. It is for them too, if it gets to its end. */
  others: Ask[];
  abort: AbortController;
  /** Never rejects. */
  over: Promise<void>;
}

/**
 * `stuck`: there is more to do, and it made no call. `limit`: the person's
 * calls for the day are used up. `refused`: they may not use the agent, so
 * there was no pass.
 */
type Ending = 'done' | 'more' | 'stuck' | 'limit' | 'stopped' | 'refused';

interface Agent {
  readonly id: string;
  /**
   * Who asked for a pass that hasn't begun, the last one at the end. One for
   * each person: a pass that comes to nothing uses up only the request of who
   * paid for it.
   */
  readonly asks: Map<string, Ask>;
  timer: ReturnType<typeof setTimeout> | undefined;
  pass: Pass | undefined;
  /** Since the last pass began. What came during it, it may not have seen. */
  isChanged: boolean;
  /** The last pass got to its end. What it left over, another one would leave too. */
  isDone: boolean;
  /** The last pass failed, and no call has had an answer since. */
  isStopped: boolean;
  /** From when on a change can start one, and from when on anything can. */
  restedAt: number;
  retryAt: number;
}

export function createPagesWorker(bus: HookBus, config: PagesConfig & { clock?: () => Date }): PagesWorker {
  const { modelHook, modelId, quietMs, restMs, callsPerDay } = pagesSettings(config);
  const clock = config.clock ?? (() => new Date());
  const time = (): number => clock().getTime();

  const agents = new Map<string, Agent>();
  /** An event about an agent can come after it was deleted, and a pass would bring its document back. */
  const gone = new Set<string>();
  /** In the order they came. An agent leaves it when its pass begins, not while we ask whether the person may use it. */
  const line = new Set<Agent>();
  const passes = new Set<Pass>();
  let isShutDown = false;

  /** For each person, since midnight UTC. */
  const callsMade = new Map<string, number>();
  let today = '';
  function madeToday(userId: string): number {
    const day = clock().toISOString().slice(0, 10);
    if (day !== today) callsMade.clear();
    today = day;
    return callsMade.get(userId) ?? 0;
  }
  const callsLeft = ({ userId }: Person): number => callsPerDay - madeToday(userId);

  const canSort = (): boolean => !isShutDown && [modelHook, STORAGE_GET_HOOK, STORAGE_SET_HOOK].every((hook) => bus.hasService(hook));

  /** Undefined when nothing can be planned for it. */
  function agentOf({ agentId: id }: AgentContext): Agent | undefined {
    if (!canSort() || gone.has(id)) return undefined;
    const agent = agents.get(id) ?? {
      id,
      asks: new Map(),
      timer: undefined,
      pass: undefined,
      isChanged: false,
      isDone: false,
      isStopped: false,
      restedAt: 0,
      retryAt: 0,
    };
    agents.set(id, agent);
    return agent;
  }

  function want(agent: Agent, { userId, logger }: Person, quietAt?: number): void {
    const before = agent.asks.get(userId);
    const isWaiting = before !== undefined && before.quietAt === undefined;
    agent.asks.delete(userId);
    agent.asks.set(userId, { by: { userId, logger }, quietAt: isWaiting ? undefined : quietAt });
  }

  /**
   * The last one to ask pays. But who has no calls left doesn't take over from
   * someone else, or a colleague's changes would wait for as long as they chat.
   */
  const payerOf = (agent: Agent): Person | undefined => [...agent.asks.values()].findLast(({ by }) => callsLeft(by) > 0)?.by;

  /** Does somebody wait who can pay? Another person's change must not start early for one who can't. */
  const isAwaited = (agent: Agent): boolean => [...agent.asks.values()].some(({ by, quietAt }) => quietAt === undefined && callsLeft(by) > 0);

  /** When its changes can start a pass. Never, if there are none. */
  function dueAt(agent: Agent): number {
    const quiet = [...agent.asks.values()].flatMap(({ quietAt }) => quietAt ?? []);
    return quiet.length === 0 ? Number.POSITIVE_INFINITY : Math.max(agent.restedAt, agent.retryAt, ...quiet);
  }

  const startsAt = (agent: Agent): number => (isAwaited(agent) ? agent.retryAt : dueAt(agent));

  function askForNothing(agent: Agent): void {
    agent.asks.clear();
    line.delete(agent);
  }

  /** In line, or a timer until it can be. During a pass neither: its end does this again. */
  function plan(agent: Agent): void {
    if (agent.pass !== undefined) return;
    clearTimeout(agent.timer);
    const join = (): void => {
      line.add(agent);
      startNext();
    };
    const wait = startsAt(agent) - time();
    if (wait <= 0) join();
    else if (wait === Number.POSITIVE_INFINITY) askForNothing(agent);
    else {
      line.delete(agent);
      agent.timer = setTimeout(join, wait);
      agent.timer.unref?.();
    }
  }

  function startNext(): void {
    for (const agent of line) {
      if (agent.pass !== undefined) continue;
      const by = payerOf(agent);
      // Nothing is lost: the memories are still unsorted for the next change or visit.
      if (by === undefined) askForNothing(agent);
      // Who was waiting for it has used up their day.
      else if (startsAt(agent) > time()) plan(agent);
      else if (passes.size < MOST_PASSES && ![...passes].some((pass) => pass.by.userId === by.userId)) start(agent, by);
    }
  }

  function start(agent: Agent, by: Person): void {
    const abort = new AbortController();
    const pass: Pass = { by, others: [], abort, over: Promise.resolve() };
    passes.add(pass);
    agent.pass = pass;
    pass.over = run(agent, pass).then((ending) => {
      passes.delete(pass);
      agent.pass = undefined;
      if (!abort.signal.aborted) finish(agent, pass, ending);
      startNext();
    });
  }

  function finish(agent: Agent, { by, others }: Pass, ending: Ending): void {
    const now = time();
    if (ending !== 'refused') {
      agent.restedAt = now + restMs;
      agent.isDone = ending === 'done';
      agent.isStopped = ending === 'stopped';
      if (agent.isStopped) agent.retryAt = now + RETRY_MS;
    }
    if (ending !== 'done') {
      // As if they had asked again before everyone who did during the pass.
      const during = [...agent.asks.values()];
      for (const other of others) want(agent, other.by, other.quietAt);
      if (ending === 'more') want(agent, by);
      // The day's limit wouldn't end a chain of these.
      if (ending === 'stuck') want(agent, by, now);
      for (const other of during) want(agent, other.by, other.quietAt);
    }
    plan(agent);
  }

  /** One pass. Never rejects. */
  async function run(agent: Agent, pass: Pass): Promise<Ending> {
    const { by } = pass;
    const { signal } = pass.abort;
    const ctx = makeAgentContext({ sessionId: 'memory-pages', agentId: agent.id, userId: by.userId, logger: by.logger });
    const began = time();
    let calls = 0;
    const log = (level: 'info' | 'warn', event: string, more: Record<string, unknown>): void => {
      try {
        by.logger[level](event, { agentId: agent.id, ...more });
      } catch {
        // A logger that throws must not take the agent's place for good.
      }
    };

    // The hook takes no signal, and a call can last 5 minutes. After an abort it goes on, and nobody waits for it.
    const aborted = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    });
    aborted.catch(() => undefined);

    const ask = async ({ system, user }: Prompt): Promise<string> => {
      if (callsLeft(by) < 1) {
        // Never an `Unusable`: that says it is the memories, and they would be off the pages for good.
        throw new PluginError({ code: DAY_LIMIT, plugin: PLUGIN_NAME, message: 'This person has no calls left today.' });
      }
      callsMade.set(by.userId, madeToday(by.userId) + 1);
      calls += 1;
      const call = bus.call<LlmCallInput, LlmCallOutput | null | undefined>(modelHook, ctx, {
        model: modelId,
        system,
        messages: [{ role: 'user', content: user }],
        maxTokens: 16_000,
        reasoningEffort: 'low',
      });
      const out = await Promise.race([call, aborted]);
      if (typeof out?.text !== 'string') {
        throw new PluginError({ code: 'invalid-return', plugin: PLUGIN_NAME, hookName: modelHook, message: 'The model hook gave no text.' });
      }
      if (out.stopReason !== 'end_turn') throw new Unusable('It was cut off, or there was no answer.');
      agent.isStopped = false;
      return out.text;
    };

    try {
      let access: MemoryAccess;
      try {
        access = await resolveMemoryAccess(bus, ctx);
      } catch (error) {
        // Nothing has begun. What the others asked for stays as it was.
        agent.asks.delete(by.userId);
        if (error instanceof PluginError && (error.code === 'forbidden' || error.code === 'not-found')) return 'refused';
        throw error;
      }
      pass.others = [...agent.asks.values()].filter((other) => other.by.userId !== by.userId);
      askForNothing(agent);
      agent.isChanged = false;
      const { more, filed, written } = await sortPages(bus, ctx, access, { ask, callsLeft: callsLeft(by), now: clock, signal });
      log('info', 'memory_pages_pass', { calls, filed, written, ms: time() - began });
      if (!more) return 'done';
      return calls > 0 ? 'more' : 'stuck';
    } catch (error) {
      if (signal.aborted) return 'stopped';
      if (error instanceof PluginError && error.code === DAY_LIMIT) {
        // What it saved is right. How much that was, the error doesn't say.
        log('info', 'memory_pages_pass', { calls, ms: time() - began, code: DAY_LIMIT });
        return 'limit';
      }
      // Codes only: a message can quote a memory.
      log('warn', 'memory_pages_stopped', faultLogFields(error));
      return 'stopped';
    }
  }

  return {
    soon(ctx) {
      const agent = agentOf(ctx);
      if (agent === undefined) return;
      agent.isChanged = true;
      const now = time();
      // In line for its changes, it keeps its place.
      want(agent, ctx, line.has(agent) && dueAt(agent) <= now ? now : now + quietMs);
      plan(agent);
    },

    now(ctx) {
      const agent = agentOf(ctx);
      if (agent === undefined) return;
      agent.isChanged = true;
      if (callsLeft(ctx) < 1) return;
      want(agent, ctx);
      plan(agent);
    },

    visit(ctx) {
      const agent = agentOf(ctx);
      if (agent === undefined || agent.pass !== undefined || callsLeft(ctx) < 1) return;
      const wouldDoNothing = agent.isDone && !agent.isChanged && time() < agent.restedAt;
      if (wouldDoNothing) return;
      want(agent, ctx);
      plan(agent);
    },

    state(agentId) {
      if (!canSort()) return 'stopped';
      const agent = agents.get(agentId);
      if (agent === undefined) return 'idle';
      if (agent.isStopped) return 'stopped';
      return agent.pass !== undefined || isAwaited(agent) ? 'working' : 'idle';
    },

    drop(agentId) {
      gone.add(agentId);
      const agent = agents.get(agentId);
      if (agent === undefined) return;
      agents.delete(agentId);
      clearTimeout(agent.timer);
      line.delete(agent);
      agent.pass?.abort.abort();
    },

    async shutdown() {
      isShutDown = true;
      for (const agent of agents.values()) clearTimeout(agent.timer);
      line.clear();
      for (const pass of passes) pass.abort.abort();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, SHUTDOWN_MS);
      });
      await Promise.race([Promise.all([...passes].map(({ over }) => over)), late]);
      clearTimeout(timer);
    },
  };
}
