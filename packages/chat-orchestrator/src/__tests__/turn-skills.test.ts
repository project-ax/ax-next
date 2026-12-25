/**
 * What a skill does to a chat, seen from the orchestrator: it can bring a fresh
 * sandbox (the list the agent holds has changed), and it never brings a
 * connector.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  makeAgentContext, createLogger, PluginError,
  type AgentContextSource, type AgentOutcome, type ServiceHandler,
} from '@ax/core';
import { createTestHarness } from '@ax/test-harness';
import { createChatOrchestratorPlugin } from '../index.js';

const AGENT = {
  id: 'agent-1', ownerId: 'user-1', ownerType: 'user' as const,
  visibility: 'personal' as const, displayName: 'Test',
  allowedTools: ['file.read'], mcpConfigIds: [], model: 'anthropic/claude-sonnet-4-7',
  runner: 'claude-sdk',
};

/** What `skills:for-turn` answers for one skill, as far as these tests need it. */
interface ListedSkill {
  id: string;
  title: string;
  description: string;
  from: 'person' | 'company';
  connectors: string[];
  revision: string;
}
const skill = (id: string, revision: string, connectors: string[] = []): ListedSkill =>
  ({ id, title: id, description: `use ${id}`, from: 'person', connectors, revision });

/** A connector that adds one of everything a connector can add. */
const LINEAR = {
  summary: { id: 'linear', name: 'Linear' },
  capabilities: {
    allowedHosts: ['mcp.linear.app'],
    credentials: [{ slot: 'LINEAR_API_KEY', kind: 'api-key' }],
    mcpServers: [{
      name: 'linear', transport: 'http', url: 'https://mcp.linear.app/mcp', allowedHosts: ['mcp.linear.app'],
      credentials: [{ slot: 'LINEAR_API_KEY', kind: 'api-key' }],
    }],
    packages: { npm: ['@linear/cli'], pypi: ['linear-sdk'] },
    services: [{
      name: 'postgres', image: `postgres@sha256:${'a'.repeat(64)}`, ports: [5432],
      env: { POSTGRES_PASSWORD: 'devsecret' }, writablePaths: [],
    }],
  },
  toolNamespaces: [{ server: 'linear', toolNamespace: 'c0123456789' }],
};

interface Opened {
  sessionId: string;
  allowlist: string[];
  credentials: string[];
  installed: Array<{ id: string; mcpServers: unknown[] }>;
  services: unknown;
  model?: string;
  turnLimitMs?: string;
}

interface SetupOptions {
  /** False: a preset without @ax/skills. */
  skillsLoaded?: boolean;
  attachments?: string[];
  /** The agent's own turn limit. Without one it has the host's (`chatTimeoutMs` below). */
  turnLimitMinutes?: number;
  /** The agent's own idle time. Without one it has the host's (`idleWindowMs` below). */
  idleMinutes?: number;
  /** Every place a skill used to reach a session from names this connector. */
  oldSourcesName?: string;
}

/**
 * What the orchestrator does on the way from one sandbox to the next, that a test
 * can stop at. Whether a sandbox is alive has two: as it is asked, and with the answer.
 */
type Step = 'ask-alive' | 'told-alive' | 'bind' | 'terminate' | 'open' | 'queue';

async function setup(opts: SetupOptions = {}) {
  const list = {
    skills: [skill('a', 'a1'), skill('b', 'b1')],
    /** How many more reads work. The ones after that fail. */
    worksFor: Infinity,
    /** The next read waits for this, then answers with the list as it is by then. */
    holdNext: null as Promise<void> | null,
  };
  /** How long an answer takes: `session:is-alive` for these requests, and closing a proxy session. */
  const takesMs = { isAlive: new Map<string, number>(), proxyClose: 0 };
  const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
  /** A request's next step of a kind says it got there, then waits, and then works or fails. */
  const stops = new Map<string, { reach: () => void; until: Promise<void> }>();
  const arriveAt = async (step: Step, reqId: string): Promise<void> => {
    const stop = stops.get(`${step} ${reqId}`);
    stops.delete(`${step} ${reqId}`);
    stop?.reach();
    await stop?.until;
  };
  /** By request: why it can't have the agent. */
  const noAgentFor = new Map<string, Error>();
  const asked: Array<{ userId: string; outsider: boolean }> = [];
  const agentRow = {
    ...AGENT,
    connectorAttachments: [...(opts.attachments ?? [])],
    ...(opts.turnLimitMinutes !== undefined ? { turnLimitMinutes: opts.turnLimitMinutes } : {}),
    ...(opts.idleMinutes !== undefined ? { idleMinutes: opts.idleMinutes } : {}),
    ...(opts.oldSourcesName !== undefined ? { skillAttachments: [{ skillId: 'old', credentialBindings: {} }] } : {}),
  };
  /** Conversation → the sandbox its row names. */
  const activeSession = new Map<string, string>();
  const live = new Set<string>();
  const exits: Array<() => void> = [];
  const opened: Opened[] = [];
  const queued: Array<{ sessionId: string; reqId: string }> = [];
  const terminated: string[] = [];
  const resolvedConnectors: string[] = [];
  const turnErrors: unknown[] = [];
  const logs: Array<Record<string, unknown>> = [];

  const services: Record<string, ServiceHandler> = {
    'agents:resolve': async (c) => {
      const refused = noAgentFor.get(c.reqId);
      if (refused !== undefined) throw refused;
      return { agent: structuredClone(agentRow) };
    },
    'connectors:list-effective': async (_c, input) => ({
      connectors: (input as { attachmentIds: string[] }).attachmentIds
        .filter((id) => id === 'linear').map(() => structuredClone(LINEAR)),
    }),
    'connectors:resolve': async (_c, input) => {
      const { connectorId } = input as { connectorId: string };
      resolvedConnectors.push(connectorId);
      return { id: connectorId, capabilities: structuredClone(LINEAR.capabilities), toolNamespaces: LINEAR.toolNamespaces };
    },
    'session:queue-work': async (_c, input) => {
      const { sessionId, entry } = input as { sessionId: string; entry: { type: string; reqId: string } };
      if (entry.type === 'user-message') {
        await arriveAt('queue', entry.reqId);
        if (!live.has(sessionId)) throw new Error('unknown session');
        queued.push({ sessionId, reqId: entry.reqId });
      }
      return { cursor: 0 };
    },
    'session:terminate': async (c, input) => {
      const { sessionId } = input as { sessionId: string };
      await arriveAt('terminate', c.reqId);
      terminated.push(sessionId);
      live.delete(sessionId);
      // As @ax/conversations does when it hears of it.
      for (const [id, named] of activeSession) if (named === sessionId) activeSession.delete(id);
      // As both session stores do: it is how a reply still running there ends.
      await h.bus.fire('session:terminate', c, { sessionId });
      return {};
    },
    'session:is-alive': async (c, input) => {
      await arriveAt('ask-alive', c.reqId);
      const alive = live.has((input as { sessionId: string }).sessionId);
      const ms = takesMs.isAlive.get(c.reqId) ?? 0;
      if (ms > 0) await sleep(ms);
      await arriveAt('told-alive', c.reqId);
      return { alive };
    },
    'conversations:get': async (_c, input) => {
      const { conversationId } = input as { conversationId: string };
      const activeSessionId = activeSession.get(conversationId) ?? null;
      return { conversation: { ...(input as object), agentId: AGENT.id, activeSessionId, activeReqId: null } };
    },
    'conversations:bind-session': async (_c, input) => {
      const { conversationId, sessionId, reqId, expectedSessionId } = input as {
        conversationId: string; sessionId: string; reqId: string; expectedSessionId?: string | null;
      };
      await arriveAt('bind', reqId);
      if (expectedSessionId !== undefined && (activeSession.get(conversationId) ?? null) !== expectedSessionId) {
        throw new PluginError({ code: 'conflict', plugin: 'test/conversations', message: 'bound to another session' });
      }
      activeSession.set(conversationId, sessionId);
      return undefined;
    },
    'proxy:open-session': async (_c, input) => {
      const i = input as { sessionId: string; allowlist: string[]; credentials: Record<string, unknown> };
      opened.push({
        sessionId: i.sessionId, allowlist: i.allowlist, credentials: Object.keys(i.credentials),
        installed: [], services: undefined,
      });
      return { proxyEndpoint: 'tcp://127.0.0.1:1', caCertPem: 'CA', envMap: {}, proxyAuthToken: 'a'.repeat(32) };
    },
    'proxy:close-session': async () => {
      if (takesMs.proxyClose > 0) await sleep(takesMs.proxyClose);
      return {};
    },
    'sandbox:open-session': async (c, input) => {
      const i = input as {
        sessionId: string; installedSkills?: Opened['installed']; services?: unknown;
        owner: { agentConfig: { model: string } }; env: { AX_TURN_LIMIT_MS: string };
      };
      await arriveAt('open', c.reqId);
      live.add(i.sessionId);
      const mine = opened.find((o) => o.sessionId === i.sessionId)!;
      mine.installed = i.installedSkills ?? [];
      mine.services = i.services;
      mine.model = i.owner.agentConfig.model;
      mine.turnLimitMs = i.env.AX_TURN_LIMIT_MS;
      const exited = new Promise<{ code: number; signal: null }>((resolve) => {
        exits.push(() => resolve({ code: 0, signal: null }));
      });
      // As on k8s: `kill` answers while the sandbox still runs.
      return { runnerEndpoint: 'unix:///tmp/x.sock', handle: { kill: async () => undefined, exited } };
    },
  };
  if (opts.skillsLoaded !== false) {
    services['skills:for-turn'] = async (_c, input) => {
      asked.push(input as { userId: string; outsider: boolean });
      const hold = list.holdNext;
      list.holdNext = null;
      if (hold !== null) await hold;
      if (list.worksFor <= 0) throw new Error('could not read the skill "payroll secrets"');
      list.worksFor -= 1;
      return { skills: structuredClone(list.skills) };
    };
  }
  if (opts.oldSourcesName !== undefined) {
    const old = (id: string) => ({
      id, connectors: [opts.oldSourcesName!], bodyMd: 'body', manifestYaml: `name: ${id}\ndescription: ${id}\n`,
    });
    services['skills:resolve'] = async () => ({ skills: [old('attached')] });
    services['skills:list-user-attachments'] = async () => ({ attachments: [{ skillId: 'mine', credentialBindings: {} }] });
    services['skills:list-defaults'] = async () => ({ skills: [old('default')] });
  }

  const h = await createTestHarness({
    services,
    plugins: [createChatOrchestratorPlugin({
      runnerBinaries: { 'claude-sdk': '/irrelevant' }, chatTimeoutMs: 5_000, keepAlive: true, idleWindowMs: 60_000,
    })],
  });
  h.bus.subscribe('chat:turn-error', 'test/turn-errors', async (_c, payload) => {
    turnErrors.push(payload);
    return undefined;
  });

  interface Sender { source?: AgentContextSource; userId?: string; conversationId?: string }
  const ctxFor = (o: Sender & { sessionId: string; reqId: string }) =>
    makeAgentContext({
      agentId: AGENT.id, userId: AGENT.ownerId, conversationId: 'conv-1', ...o,
      logger: createLogger({
        reqId: o.reqId,
        writer: (line) => { logs.push(JSON.parse(line) as Record<string, unknown>); },
      }),
    });
  /** `foldedReqIds`: the messages that arrived while that turn ran, and were answered in it. */
  const endTurn = (sessionId: string, reqId: string, foldedReqIds: string[] = [], conversationId = 'conv-1') =>
    h.bus.fire('chat:turn-end', ctxFor({ sessionId, reqId: 'ipc', conversationId }), {
      reason: 'user-message-wait', reqId, ...(foldedReqIds.length > 0 ? { foldedReqIds } : {}),
    });
  /** What the runner sends for a turn no request follows: it names none. A turn that used a tool ends in two. */
  const endUnnamedTurn = (
    sessionId: string,
    { role = 'assistant', conversationId = 'conv-1' }: { role?: 'tool' | 'assistant'; conversationId?: string } = {},
  ) =>
    h.bus.fire('chat:turn-end', ctxFor({ sessionId, reqId: 'ipc', conversationId }), { reason: 'user-message-wait', role });
  let decisions = 0;
  /**
   * What @ax/decisions fires before a person's answer wakes the agent. Only an
   * approval can have a request that follows the reply (`streamed`); a No never
   * has one. Returns the reply's request id, which means nothing for a No.
   */
  const answerDecision = async (outcome: 'approved' | 'dismissed', conversationId = 'conv-1'): Promise<string> => {
    decisions += 1;
    const reqId = `cont-${decisions}`;
    await h.bus.fire(
      'chat:resume',
      ctxFor({ sessionId: `decision-${decisions}`, reqId, conversationId, source: 'routine' }),
      { decisionId: `dec-${decisions}`, outcome, streamed: outcome === 'approved' },
    );
    return reqId;
  };

  let n = 0;
  const api = {
    list, takesMs, asked, agentRow, noAgentFor, opened, queued, terminated, resolvedConnectors, turnErrors, logs, endTurn, endUnnamedTurn, answerDecision, h,
    /** Send the next message. It would open a sandbox called `s-<n>`, and its request is `req-<n>`. */
    send(o: Sender = {}) {
      n += 1;
      const reqId = `req-${n}`;
      const outcome = h.bus.call<unknown, AgentOutcome>(
        'agent:invoke', ctxFor({ sessionId: `s-${n}`, reqId, ...o }), { message: { role: 'user', content: 'hi' } },
      );
      return { reqId, outcome };
    },
    /** The sandbox a message went to, once it is there. */
    async sandboxOf(reqId: string): Promise<string> {
      return vi.waitFor(() => {
        const q = queued.find((e) => e.reqId === reqId);
        if (q === undefined) throw new Error(`${reqId} is not queued yet`);
        return q.sessionId;
      });
    },
    /** Send a message, let the runner answer it, and say which sandbox did. */
    async turn(o: Sender = {}): Promise<string> {
      const { reqId, outcome } = api.send(o);
      const sessionId = await api.sandboxOf(reqId);
      await endTurn(sessionId, reqId, [], o.conversationId);
      expect(await outcome).toEqual({ kind: 'complete', messages: [] });
      return sessionId;
    },
    /**
     * Stop a request at a step. `reached` settles when it gets there, and it
     * goes on when `goOn` or `fail` is called.
     */
    stopAt(step: Step, reqId: string) {
      let reach!: () => void;
      let goOn!: () => void;
      let fail!: () => void;
      const reached = new Promise<void>((resolve) => { reach = resolve; });
      const until = new Promise<void>((resolve, reject) => {
        goOn = resolve;
        fail = () => reject(new Error(`${step} failed`));
      });
      stops.set(`${step} ${reqId}`, { reach, until });
      return { reached, goOn, fail };
    },
    conversationNames: (sessionId: string) => { activeSession.set('conv-1', sessionId); },
    conversationNow: () => activeSession.get('conv-1') ?? null,
    /**
     * A message from the web app. It reads what the conversation names now, and
     * writes that back in `send`, if it is still true. If not, it reads again.
     */
    webMessage: () => {
      const read = () => activeSession.get('conv-1') ?? null;
      let seen = read();
      return {
        send: async () => {
          const { sessionId, reqId } = { sessionId: `s-${n + 1}`, reqId: `req-${n + 1}` };
          const bind = () => h.bus.call('conversations:bind-session', ctxFor({ sessionId, reqId }), {
            conversationId: 'conv-1', sessionId: seen ?? sessionId, reqId, expectedSessionId: seen,
          });
          await bind().catch(() => {
            seen = read();
            return bind();
          });
          return api.send();
        },
      };
    },
    /** Until a message is in some sandbox, or says that it waits for one. Nothing more happens to it then. */
    async settled(reqId: string): Promise<void> {
      await vi.waitFor(() => {
        const waits = logs.some((l) => l.msg === 'route_waits_for_opening_sandbox' && l.reqId === reqId);
        if (!waits && !queued.some((e) => e.reqId === reqId)) throw new Error(`${reqId} is still on its way`);
      });
    },
    respawnReasons: () => logs.filter((l) => l.msg === 'stale_session_respawn').map((l) => l.reason),
    close: () => { for (const exit of exits) exit(); },
  };
  return api;
}

/** Do this as if so many minutes had passed. */
async function after<T>(minutes: number, act: () => Promise<T>): Promise<T> {
  const realNow = performance.now.bind(performance);
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => realNow() + minutes * 60_000);
  try {
    return await act();
  } finally {
    clock.mockRestore();
  }
}

describe("a changed skill list reaches the agent at its next message", () => {
  it('the same list, in another order, keeps the sandbox', async () => {
    const t = await setup();
    expect(await t.turn()).toBe('s-1');
    t.list.skills = [skill('b', 'b1'), skill('a', 'a1')];
    expect(await t.turn()).toBe('s-1');
    expect(t.opened).toHaveLength(1);
    expect(t.terminated).toEqual([]);
    t.close();
  });

  it.each([
    ['a skill was edited', [skill('a', 'a2'), skill('b', 'b1')]],
    ['a skill was added', [skill('a', 'a1'), skill('b', 'b1'), skill('c', 'c1')]],
    ['a skill was removed', [skill('a', 'a1')]],
    // Its author has another name, or another skill is called the same by now. The skill is as it was.
    ['only what a skill is called changed', [{ ...skill('a', 'a1'), title: 'a (Noor)' }, skill('b', 'b1')]],
    ['the last skill was removed', []],
  ])('%s: the next message gets a fresh sandbox, and the one after stays in it', async (_why, next) => {
    const t = await setup();
    expect(await t.turn()).toBe('s-1');
    t.list.skills = next;
    expect(await t.turn()).toBe('s-2');
    expect(t.terminated).toEqual(['s-1']);
    expect(t.respawnReasons()).toEqual(['skill-list-changed']);
    expect(await t.turn()).toBe('s-2');
    expect(t.opened).toHaveLength(2);
    t.close();
  });

  it('a change made while a reply is running does not cut it: that reply finishes, and the next message gets the fresh sandbox', async () => {
    const t = await setup();
    await t.turn();
    const running = t.send();
    expect(await t.sandboxOf(running.reqId)).toBe('s-1');
    t.list.skills = [skill('a', 'a2')];
    const joins = t.send();
    expect(await t.sandboxOf(joins.reqId)).toBe('s-1'); // queued behind it, as today
    expect(t.terminated).toEqual([]);
    await t.endTurn('s-1', running.reqId);
    await t.endTurn('s-1', joins.reqId);
    expect(await running.outcome).toEqual({ kind: 'complete', messages: [] });
    expect(await joins.outcome).toEqual({ kind: 'complete', messages: [] });
    expect(t.turnErrors).toEqual([]);
    expect(await t.turn()).toBe('s-4');
    expect(t.terminated).toEqual(['s-1']);
    t.close();
  });

  // An approved decision wakes the agent without a message, so no request of
  // ours waits for that reply. It is still a reply somebody is reading.
  it('a change made while the agent carries on after an approval does not cut that reply either', async () => {
    const t = await setup();
    await t.turn();
    const reply = await t.answerDecision('approved');
    t.list.skills = [skill('a', 'a2')];
    const joins = t.send();
    expect(await t.sandboxOf(joins.reqId)).toBe('s-1');
    expect(t.terminated).toEqual([]);
    await t.endTurn('s-1', reply);
    await t.endTurn('s-1', joins.reqId);
    await joins.outcome;
    expect(await t.turn()).toBe('s-3');
    t.close();
  });

  // A No wakes the agent too. Nobody streams that reply, so its turn-end names
  // no request, and its text is saved only then: cut, it is lost.
  it('a change made while the agent answers a No does not cut that reply either', async () => {
    const t = await setup();
    await t.turn();
    await t.answerDecision('dismissed');
    t.list.skills = [skill('a', 'a2')];
    const joins = t.send(); // saying No, then typing a correction
    expect(await t.sandboxOf(joins.reqId)).toBe('s-1');
    expect(t.terminated).toEqual([]);
    await t.endUnnamedTurn('s-1');
    await t.endTurn('s-1', joins.reqId);
    expect(await joins.outcome).toEqual({ kind: 'complete', messages: [] });
    expect(await t.turn()).toBe('s-3');
    t.close();
  });

  it('a reply to a No that used a tool ends in two parts, and only the second is the end', async () => {
    const t = await setup();
    await t.turn();
    await t.answerDecision('dismissed');
    t.list.skills = [skill('a', 'a2')];
    await t.endUnnamedTurn('s-1', { role: 'tool' });
    const joins = t.send();
    expect(await t.sandboxOf(joins.reqId)).toBe('s-1');
    await t.endUnnamedTurn('s-1');
    await t.endTurn('s-1', joins.reqId);
    await joins.outcome;
    expect(await t.turn()).toBe('s-3');
    t.close();
  });

  it('after two Nos, the end of the first reply is not taken for the end of both', async () => {
    const t = await setup();
    await t.turn();
    await t.answerDecision('dismissed');
    await t.answerDecision('dismissed');
    t.list.skills = [skill('a', 'a2')];
    await t.endUnnamedTurn('s-1');
    const joins = t.send();
    expect(await t.sandboxOf(joins.reqId)).toBe('s-1');
    await t.endUnnamedTurn('s-1');
    await t.endTurn('s-1', joins.reqId);
    await joins.outcome;
    expect(await t.turn()).toBe('s-3');
    t.close();
  });

  it('a No said while the agent is still writing is answered after that, and the end of the first reply is not the end of both', async () => {
    const t = await setup();
    await t.turn();
    const running = t.send();
    expect(await t.sandboxOf(running.reqId)).toBe('s-1');
    await t.answerDecision('dismissed');
    await t.endTurn('s-1', running.reqId);
    await running.outcome;
    t.list.skills = [skill('a', 'a2')];
    expect(await t.turn()).toBe('s-1');
    await t.endUnnamedTurn('s-1');
    expect(await t.turn()).toBe('s-4');
    t.close();
  });

  it('what runs in another conversation holds nothing back here, and what ends there ends nothing here', async () => {
    const t = await setup();
    const there = { conversationId: 'conv-2' };
    expect(await t.turn(there)).toBe('s-1');
    expect(await t.turn()).toBe('s-2');
    const running = t.send(there);
    expect(await t.sandboxOf(running.reqId)).toBe('s-1');
    await t.answerDecision('dismissed', 'conv-2');
    t.list.skills = [skill('a', 'a2')];
    expect(await t.turn()).toBe('s-4');
    await t.endTurn('s-1', running.reqId);
    await running.outcome;
    await t.endUnnamedTurn('s-1', there);

    await t.answerDecision('dismissed');
    await t.answerDecision('dismissed', 'conv-2');
    await t.endUnnamedTurn('s-1', there);
    t.list.skills = [skill('a', 'a3')];
    expect(await t.turn()).toBe('s-4');
    await t.endUnnamedTurn('s-4');
    expect(await t.turn()).toBe('s-6');
    t.close();
  });

  it("a No whose reply went down with its sandbox does not stand in for the next one's", async () => {
    const t = await setup();
    await t.turn();
    await t.answerDecision('dismissed');
    t.agentRow.connectorAttachments = ['linear']; // this one does not wait for a reply
    expect(await t.turn()).toBe('s-2');
    await t.answerDecision('dismissed');
    await t.endUnnamedTurn('s-2');
    t.list.skills = [skill('a', 'a2')];
    expect(await t.turn()).toBe('s-3');
    t.close();
  });

  // A turn limit ends a message's turn, not the reply that follows a decision.
  // Only the idle reaper ends that one. So we count the 10 minutes a reply before
  // it may run, the 20 the sandbox may idle, and after an approval the 30 for which
  // the reaper holds off. Past that we take it that it never ran: the entry was
  // recorded, then the delivery failed.
  it.each([
    ['approved', 59, 's-1'],
    ['approved', 61, 's-2'],
    ['dismissed', 29, 's-1'],
    ['dismissed', 31, 's-2'],
  ] as const)(
    'the reply to a decision (%s) that we heard nothing of for %i minutes, with a turn limit of 10: the next message goes to %s',
    async (outcome, minutes, sandbox) => {
      const t = await setup({ turnLimitMinutes: 10, idleMinutes: 20 });
      await t.turn();
      await t.answerDecision(outcome);
      t.list.skills = [skill('a', 'a2')];
      expect(await after(minutes, () => t.turn())).toBe(sandbox);
      t.close();
    },
  );

  // The reaper of a sandbox that is already up goes by what the agent was set to at
  // its last message.
  it('and the times are those of the sandbox the reply runs in, not what the agent is set to since', async () => {
    const t = await setup({ turnLimitMinutes: 10, idleMinutes: 60 });
    await t.turn();
    await t.answerDecision('approved');
    t.list.skills = [skill('a', 'a2')];
    t.agentRow.idleMinutes = 5;
    expect(await after(50, () => t.turn())).toBe('s-1');
    t.close();
  });

  it.each(['approved', 'dismissed'] as const)(
    'a decision (%s) that never reached the agent holds a change back until the next message is answered',
    async (outcome) => {
      const t = await setup();
      await t.turn();
      await t.answerDecision(outcome);
      t.list.skills = [skill('a', 'a2')];
      expect(await t.turn()).toBe('s-1');
      expect(await t.turn()).toBe('s-3');
      t.close();
    },
  );

  it('but not until a message in another conversation is', async () => {
    const t = await setup();
    await t.turn();
    await t.answerDecision('dismissed');
    t.list.skills = [skill('a', 'a2')];
    expect(await t.turn({ conversationId: 'conv-2' })).toBe('s-2');
    expect(await t.turn()).toBe('s-1');
    t.close();
  });

  // The runner answers what comes in while a reply runs in that reply. A No has no
  // name that the end of it could mention. But everything is taken in order: when a
  // later message has its answer, the No had its own.
  it.each<[string, (t: Awaited<ReturnType<typeof setup>>, running: string) => Promise<void>]>([
    ['the next message is answered', async (t, running) => {
      await t.endTurn('s-1', running);
      expect(await t.turn()).toBe('s-1');
    }],
    ['a message that went into that reply too is answered with it', async (t, running) => {
      const joins = t.send();
      expect(await t.sandboxOf(joins.reqId)).toBe('s-1');
      await t.endTurn('s-1', running, [joins.reqId]);
      await joins.outcome;
    }],
  ])('a No that was answered in a reply already running holds a change back until %s', async (_when, answered) => {
    const t = await setup();
    await t.turn();
    const running = t.send();
    expect(await t.sandboxOf(running.reqId)).toBe('s-1');
    await t.answerDecision('dismissed');
    t.list.skills = [skill('a', 'a2')];
    await answered(t, running.reqId);
    await running.outcome;
    expect(t.terminated).toEqual([]);
    expect(await t.turn()).toBe('s-4');
    t.close();
  });

  // Both find the old sandbox on the conversation. If the first closed it, the
  // second would be sent there anyway, and lost.
  it.each([
    ['in step', 0],
    ['with the second a little behind', 5],
  ])('two messages sent at once after a change (%s) are both answered, and the next one gets the fresh sandbox', async (_how, behindMs) => {
    const t = await setup();
    await t.turn();
    t.list.skills = [skill('a', 'a2')];
    const both = [t.send(), t.send()];
    t.takesMs.isAlive.set(both[1]!.reqId, behindMs);
    t.takesMs.proxyClose = 30;
    const sandboxes = await Promise.all(both.map((m) => t.sandboxOf(m.reqId)));
    for (const [i, m] of both.entries()) await t.endTurn(sandboxes[i]!, m.reqId);
    const complete = { kind: 'complete', messages: [] };
    expect(await Promise.all(both.map((m) => m.outcome))).toEqual([complete, complete]);
    expect(t.turnErrors).toEqual([]);
    expect(sandboxes).toEqual(['s-1', 's-1']);
    expect(await t.turn()).toBe('s-4');
    t.close();
  });

  it('a reply that starts while the list is being read is not cut either', async () => {
    const t = await setup();
    await t.turn();
    let release!: () => void;
    t.list.holdNext = new Promise((resolve) => { release = resolve; });
    const slow = t.send(); // its read is on the way ...
    await vi.waitFor(() => expect(t.list.holdNext).toBeNull());
    const running = t.send(); // ... while this one reads the unchanged list and starts
    expect(await t.sandboxOf(running.reqId)).toBe('s-1');
    t.list.skills = [skill('a', 'a2')];
    release();
    expect(await t.sandboxOf(slow.reqId)).toBe('s-1');
    expect(t.terminated).toEqual([]);
    await t.endTurn('s-1', running.reqId);
    await t.endTurn('s-1', slow.reqId);
    await Promise.all([running.outcome, slow.outcome]);
    expect(await t.turn()).toBe('s-4');
    t.close();
  });

  // It takes a few steps to close a sandbox and open the next one. Both messages
  // belong in the new one: in the old one the second would be cut, and in one of
  // its own it would be answered by an agent that has not heard the first.
  describe('a message sent while the old sandbox is being closed is answered in the new one, after the message that closed it', () => {
    const editSkill: Change = (t) => { t.list.skills = [skill('a', 'a2')]; };
    const addConnector: Change = (t) => { t.agentRow.connectorAttachments = ['linear']; };
    type Change = (t: Awaited<ReturnType<typeof setup>>) => void;

    it.each<[string, { step: Step; names?: Change; change?: Change }]>([
      ['the conversation still names the old one', { step: 'bind' }],
      ['the conversation names the new one', { step: 'terminate' }],
      ['the old one was put back', { step: 'terminate', names: (t) => t.conversationNames('s-1') }],
      ['the new one is still opening', { step: 'open' }],
      ['it closes for another reason: the agent was given a connector', { step: 'bind', change: addConnector }],
    ])('%s', async (_when, { step, names, change = editSkill }) => {
      const t = await setup();
      await t.turn();
      change(t);
      const stop = t.stopAt(step, 'req-2');
      const first = t.send();
      await stop.reached;
      names?.(t);
      const second = t.send();
      await t.settled(second.reqId);
      stop.goOn();
      const sandboxes = [await t.sandboxOf(first.reqId), await t.sandboxOf(second.reqId)];
      await t.endTurn(sandboxes[0]!, first.reqId);
      await t.endTurn(sandboxes[1]!, second.reqId);
      const complete = { kind: 'complete', messages: [] };
      expect([await first.outcome, await second.outcome]).toEqual([complete, complete]);
      expect(t.turnErrors).toEqual([]);
      expect(sandboxes).toEqual(['s-2', 's-2']);
      expect(t.queued.map((q) => q.reqId)).toEqual(['req-1', 'req-2', 'req-3']);
      expect(t.terminated).toEqual(['s-1']);
      expect(await t.turn()).toBe('s-2');
      t.close();
    });

    // Such a message has read the conversation already, and looked whether to wait.
    // It must look once more after everything it reads next.
    it.each<[string, { second: Step | 'read-skills'; first: Step }]>([
      ['was told that the old one is alive', { second: 'told-alive', first: 'terminate' }],
      ['asks if it is alive once it is closed', { second: 'ask-alive', first: 'open' }],
      ['is reading the skills', { second: 'read-skills', first: 'terminate' }],
    ])('and so is one that was sent just before, and %s', async (_what, at) => {
      const t = await setup();
      await t.turn();
      let goOn!: () => void;
      const second = t.send();
      if (at.second === 'read-skills') {
        t.list.holdNext = new Promise((resolve) => { goOn = resolve; });
        await vi.waitFor(() => expect(t.list.holdNext).toBeNull());
      } else {
        const stop = t.stopAt(at.second, second.reqId);
        goOn = stop.goOn;
        await stop.reached;
      }
      // The agent gets a connector. Only the message after that knows.
      addConnector(t);
      const closes = t.stopAt(at.first, 'req-3');
      const first = t.send();
      await closes.reached;
      goOn();
      await t.settled(second.reqId);
      closes.goOn();
      const sandboxes = [await t.sandboxOf(first.reqId), await t.sandboxOf(second.reqId)];
      expect(t.queued.map((q) => q.reqId)).toEqual(['req-1', 'req-3', 'req-2']);
      expect(sandboxes).toEqual(['s-3', 's-3']);
      await t.endTurn(sandboxes[0]!, first.reqId);
      await t.endTurn(sandboxes[1]!, second.reqId);
      const complete = { kind: 'complete', messages: [] };
      expect([await first.outcome, await second.outcome]).toEqual([complete, complete]);
      expect(t.turnErrors).toEqual([]);
      t.close();
    });

    it('one that waited, and then has to open a sandbox itself, opens it for the agent as it is by then', async () => {
      const t = await setup();
      await t.turn();
      const second = t.send();
      const told = t.stopAt('told-alive', second.reqId);
      await told.reached;
      addConnector(t);
      t.agentRow.model = 'anthropic/claude-newer';
      t.agentRow.turnLimitMinutes = 20;
      const opens = t.stopAt('open', 'req-3');
      const first = t.send();
      await opens.reached;
      told.goOn();
      await t.settled(second.reqId);
      opens.fail();
      expect(await first.outcome).toMatchObject({ kind: 'terminated', reason: 'sandbox-open-failed' });
      expect(await t.sandboxOf(second.reqId)).toBe('s-2');
      const its = t.opened.find((o) => o.sessionId === 's-2');
      expect(its).toMatchObject({ model: 'anthropic/claude-newer', turnLimitMs: '1200000' });
      expect(its?.allowlist).toContain(LINEAR.capabilities.allowedHosts[0]);
      await t.endTurn('s-2', second.reqId);
      await second.outcome;
      t.close();
    });

    it.each<[string, { fails: Error; reason: string }]>([
      ['may not use the agent any more', {
        fails: new PluginError({ code: 'forbidden', plugin: 'test/agents', message: 'no access' }), reason: 'agent-resolve:forbidden',
      }],
      ['cannot find out if it may', { fails: new Error('no connection'), reason: 'agent-resolve:unknown' }],
    ])('one that waited, and then %s, ends as one does that is only sent then', async (_what, { fails, reason }) => {
      const t = await setup();
      await t.turn();
      const second = t.send();
      const told = t.stopAt('told-alive', second.reqId);
      await told.reached;
      addConnector(t);
      const opens = t.stopAt('open', 'req-3');
      const first = t.send();
      await opens.reached;
      told.goOn();
      await t.settled(second.reqId);
      t.noAgentFor.set(second.reqId, fails).set('req-4', fails);
      opens.goOn();
      const outcome = await second.outcome;
      expect(outcome).toMatchObject({ kind: 'terminated', reason });
      const sentThen = t.send();
      expect(await sentThen.outcome).toEqual(outcome);
      expect(t.turnErrors).toEqual([{ reqId: second.reqId, reason }, { reqId: sentThen.reqId, reason }]);
      // The one it waited for is left alone.
      expect(await t.sandboxOf(first.reqId)).toBe('s-3');
      await t.endTurn('s-3', first.reqId);
      expect(await first.outcome).toEqual({ kind: 'complete', messages: [] });
      expect(t.queued.map((q) => q.reqId)).toEqual(['req-1', 'req-3']);
      expect(t.terminated).toEqual(['s-1']);
      expect(await t.turn()).toBe('s-3');
      t.close();
    });

    // The web app reads the conversation, saves the message's files, and writes back
    // what it read, if that is still true.
    it.each<[string, Step | 'after']>([
      ['the conversation names the new one', 'terminate'],
      ['the new one is opening', 'open'],
      ['the new one is about to get the message that opened it', 'queue'],
      ['all is done', 'after'],
    ])('a web message that came before the closing, and is sent when %s', async (_when, step) => {
      const t = await setup();
      await t.turn();
      editSkill(t);
      const web = t.webMessage();
      const stop = t.stopAt(step === 'after' ? 'queue' : step, 'req-2');
      const first = t.send();
      await stop.reached;
      if (step === 'after') {
        stop.goOn();
        await t.sandboxOf(first.reqId);
      }
      const second = await web.send();
      await t.settled(second.reqId);
      stop.goOn();
      expect([await t.sandboxOf(first.reqId), await t.sandboxOf(second.reqId)]).toEqual(['s-2', 's-2']);
      expect(t.opened.map((o) => o.sessionId)).toEqual(['s-1', 's-2']);
      t.close();
    });

    // A message that joins a sandbox puts its request on the conversation, with that
    // sandbox. It doesn't look whether it is still named: here the write is slow.
    it.each<[string, Step, string | null]>([
      ['while that one is closed, which takes it off again', 'terminate', null],
      ['after that one was closed', 'open', 's-1'],
    ])('a message that was just joining the old one writes it back %s', async (_when, step, named) => {
      const t = await setup();
      await t.turn();
      const joining = t.send();
      const joins = t.stopAt('bind', joining.reqId);
      await joins.reached;
      addConnector(t);
      const opens = t.stopAt('open', 'req-3');
      const at = step === 'open' ? opens : t.stopAt(step, 'req-3');
      const first = t.send();
      await at.reached;
      joins.goOn();
      await vi.waitFor(() => expect(t.conversationNow()).toBe('s-1'));
      if (at !== opens) at.goOn();
      await opens.reached;
      expect(t.conversationNow()).toBe(named);
      const next = t.send();
      await t.settled(next.reqId);
      opens.goOn();
      expect([await t.sandboxOf(first.reqId), await t.sandboxOf(next.reqId)]).toEqual(['s-3', 's-3']);
      expect(t.opened.map((o) => o.sessionId)).toEqual(['s-1', 's-3']);
      // Its own sandbox was closed under it, as for any message that had joined.
      expect(await joining.outcome).toMatchObject({ kind: 'terminated' });
      t.close();
    });

    it('three web messages at once: the first closes the old one, the second came before that, the third while it closes', async () => {
      const t = await setup();
      await t.turn();
      editSkill(t);
      const early = t.webMessage();
      const closes = t.stopAt('terminate', 'req-2');
      const opens = t.stopAt('open', 'req-2');
      const first = await t.webMessage().send();
      await closes.reached;
      const second = await early.send();
      closes.goOn();
      await opens.reached;
      const third = await t.webMessage().send();
      await t.settled(second.reqId);
      await t.settled(third.reqId);
      opens.goOn();
      const all = [first, second, third];
      expect(await Promise.all(all.map((m) => t.sandboxOf(m.reqId)))).toEqual(['s-2', 's-2', 's-2']);
      expect(t.opened.map((o) => o.sessionId)).toEqual(['s-1', 's-2']);
      t.close();
    });

    it.each<[string, { step: Step; putBack?: true; sandbox: string }]>([
      ['the old one cannot be closed', { step: 'terminate', sandbox: 's-2' }],
      ['the old one cannot be closed, and it was put back', { step: 'terminate', putBack: true, sandbox: 's-2' }],
      ['the conversation cannot be written', { step: 'bind', sandbox: 's-2' }],
      ['the new one does not open', { step: 'open', sandbox: 's-3' }],
      // It still runs, but it is being killed: nobody may join it.
      ['the new one does not take the message', { step: 'queue', sandbox: 's-3' }],
    ])('and it does not wait for ever when %s', async (_what, { step, putBack, sandbox }) => {
      const t = await setup();
      await t.turn();
      editSkill(t);
      const stop = t.stopAt(step, 'req-2');
      const first = t.send();
      await stop.reached;
      if (putBack) t.conversationNames('s-1');
      const second = t.send();
      await t.settled(second.reqId);
      stop.fail();
      if (step === 'open' || step === 'queue') {
        expect(await first.outcome).toMatchObject({
          kind: 'terminated', reason: step === 'open' ? 'sandbox-open-failed' : 'queue-work-failed',
        });
      } else {
        await t.endTurn(await t.sandboxOf(first.reqId), first.reqId);
        expect(await first.outcome).toEqual({ kind: 'complete', messages: [] });
      }
      expect(await t.sandboxOf(second.reqId)).toBe(sandbox);
      await t.endTurn(sandbox, second.reqId);
      expect(await second.outcome).toEqual({ kind: 'complete', messages: [] });
      expect(await t.turn()).toBe(sandbox);
      t.close();
    });

    // It may still run, but with nothing it needs.
    it('a sandbox that could not be closed is never joined again, even when it is put back later', async () => {
      const t = await setup();
      await t.turn();
      editSkill(t);
      const closes = t.stopAt('terminate', 'req-2');
      const first = t.send();
      await closes.reached;
      closes.fail();
      await t.endTurn(await t.sandboxOf(first.reqId), first.reqId);
      await first.outcome;
      t.conversationNames('s-1');
      expect(await t.turn()).toBe('s-3');
      t.close();
    });

    // The mark that keeps messages out goes when the sandbox is gone, with no message
    // waiting on it either. Here only the news of its end is sent, and the stand-ins go
    // on saying that it runs, so the next message shows whether the mark is still there.
    it('what keeps messages out of a sandbox goes with it', async () => {
      const t = await setup();
      const stop = t.stopAt('queue', 'req-1');
      const first = t.send();
      await stop.reached;
      stop.fail();
      expect(await first.outcome).toMatchObject({ kind: 'terminated', reason: 'queue-work-failed' });
      expect(t.conversationNow()).toBe('s-1');
      await t.h.bus.fire('session:terminate', t.h.ctx({ sessionId: 's-1' }), { sessionId: 's-1' });
      expect(await t.turn()).toBe('s-1');
      t.close();
    });
  });

  it('a list that cannot be read keeps the sandbox, and a change is caught by the next read that works', async () => {
    const t = await setup();
    await t.turn();
    t.list.skills = [skill('a', 'a2')];
    t.list.worksFor = 0;
    expect(await t.turn()).toBe('s-1');
    expect(await t.turn()).toBe('s-1');
    expect(t.terminated).toEqual([]);
    t.list.worksFor = Infinity;
    expect(await t.turn()).toBe('s-4');
    t.close();
  });

  it('a list that cannot be read when the sandbox opens: the chat still starts, and one fresh sandbox follows once it can be read', async () => {
    const t = await setup();
    t.list.worksFor = 0;
    expect(await t.turn()).toBe('s-1');
    expect(await t.turn()).toBe('s-1');
    t.list.worksFor = Infinity;
    expect(await t.turn()).toBe('s-3');
    expect(await t.turn()).toBe('s-3');
    expect(await t.turn()).toBe('s-3');
    expect(t.opened).toHaveLength(2);
    t.close();
  });

  it('a list that can be read once, when the change is noticed, is enough: one fresh sandbox, not one more after it', async () => {
    const t = await setup();
    await t.turn();
    t.list.skills = [skill('a', 'a2')];
    t.list.worksFor = 1;
    expect(await t.turn()).toBe('s-2');
    t.list.worksFor = Infinity;
    expect(await t.turn()).toBe('s-2');
    expect(t.opened).toHaveLength(2);
    t.close();
  });

  it('a failed read says so in the log, without what the error said', async () => {
    const t = await setup();
    t.list.worksFor = 0;
    await t.turn();
    const line = t.logs.find((l) => l.msg === 'turn_skills_read_failed');
    expect(line).toMatchObject({ name: expect.any(String) });
    expect(JSON.stringify(t.logs)).not.toContain('payroll');
    t.close();
  });

  it('without @ax/skills the sandbox is kept from one message to the next', async () => {
    const t = await setup({ skillsLoaded: false });
    expect(await t.turn()).toBe('s-1');
    expect(await t.turn()).toBe('s-1');
    expect(t.opened).toHaveLength(1);
    t.close();
  });

  it.each([
    [undefined, false],
    ['external' as const, true],
    ['unrecognized' as const, true],
  ])("a turn whose source is %s asks for the list with outsider: %s", async (source, outsider) => {
    const t = await setup();
    const from = { userId: 'user-9', ...(source !== undefined ? { source } : {}) };
    await t.turn(from);
    await t.turn(from);
    expect(t.asked.length).toBeGreaterThanOrEqual(2); // at the spawn, and at the second message
    for (const input of t.asked) expect(input).toEqual({ userId: 'user-9', outsider });
    t.close();
  });
});

// TASK-1391 — a skill used to pull in every connector it names, so detaching
// one from the agent took nothing away while a skill still named it.
describe('a skill never brings a connector', () => {
  const nothingOfLinear = (o: Opened) => {
    expect(o.allowlist.filter((host) => /linear|npmjs|pypi|pythonhosted/.test(host))).toEqual([]);
    expect(o.credentials.filter((name) => /linear/i.test(name))).toEqual([]);
    expect(o.installed.flatMap((e) => e.mcpServers)).toEqual([]);
    expect(o.installed.filter((e) => e.id.startsWith('cx-'))).toEqual([]);
    expect(o.services).toBeUndefined();
  };

  it('a skill naming a connector the agent does not have adds no host, credential, MCP server, package or service', async () => {
    const t = await setup({ oldSourcesName: 'linear' });
    t.list.skills = [skill('triage', 't1', ['linear'])];
    await t.turn();
    nothingOfLinear(t.opened[0]!);
    expect(t.resolvedConnectors).toEqual([]);
    t.close();
  });

  it('detaching a connector a skill names takes it away at the next message, and it stays away', async () => {
    const t = await setup({ oldSourcesName: 'linear', attachments: ['linear'] });
    t.list.skills = [skill('triage', 't1', ['linear'])];
    await t.turn();
    // Attached, it brings everything: the checks above look for the right things.
    expect(t.opened[0]).toMatchObject({
      allowlist: expect.arrayContaining(['mcp.linear.app', 'registry.npmjs.org', 'pypi.org']),
      credentials: expect.arrayContaining(['connector:linear:LINEAR_API_KEY']),
      installed: expect.arrayContaining([
        expect.objectContaining({ id: expect.stringMatching(/^cx-linear-/), mcpServers: [expect.anything()] }),
      ]),
      services: [expect.objectContaining({ name: 'postgres' })],
    });

    t.agentRow.connectorAttachments = [];
    expect(await t.turn()).toBe('s-2');
    expect(t.respawnReasons()).toEqual(['connectors-changed']);
    nothingOfLinear(t.opened[1]!);
    expect(await t.turn()).toBe('s-2');
    expect(t.resolvedConnectors).toEqual([]);
    t.close();
  });
});
