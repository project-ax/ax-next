import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHAT_TURN_END_HOLD_HOOK,
  CHAT_TURN_SEGMENT_END_HOOK,
  HookBus,
  PluginError,
  createLogger,
  makeAgentContext,
  reject,
  type AgentContextSource,
  type AgentOutcome,
  type ChatTurnEndHoldPayload,
  type ServiceHandler,
} from '@ax/core';
import { createTestHarness } from '@ax/test-harness';
import { createChatOrchestratorPlugin } from '../index.js';
import {
  RESTART_WITH_SERVICES,
  SERVICE_RESTART_TOOL_REFUSAL,
  STOP_SERVICES,
  type ServiceToolResult,
} from '../service-tools.js';
import {
  SERVICE_SET_READ_FAILED_AGAIN_NOTE,
  SERVICE_SET_READ_FAILED_NOTE,
  serviceSetFailurePromptLine,
  type ServiceSetFailure,
} from '../service-sets.js';

// ---------------------------------------------------------------------------
// Dev services on demand (spec §3.2, R27) — restart_with_services swaps the
// sandbox INSIDE one agent:invoke. The runner and @ax/ipc-core are simulated:
// a tool call is a `tool:execute:<name>` call with the runner's IPC ctx, and a
// runner turn-end goes through `emitTurnEnd`, which does what ipc-core's
// `fireEventTurnEnd` does (ask `chat:turn-end-hold`, then fire the segment-end
// or `chat:turn-end`). @ax/ipc-core's own test drives the real emitter.
// ---------------------------------------------------------------------------

const DIGEST = '@sha256:' + 'a'.repeat(64);
const MONGO = {
  name: 'mongo',
  image: 'mongo' + DIGEST,
  ports: [27017],
  env: {},
  writablePaths: [],
  publishedPorts: [{ published: 47017, target: 27017 }],
};
const AGENT = {
  id: 'agent-1', ownerId: 'user-1', ownerType: 'user' as const, visibility: 'personal' as const,
  displayName: 'Fern', allowedTools: ['file.read'], mcpConfigIds: [],
  model: 'anthropic/claude-sonnet-4-7', runner: 'claude-sdk',
};

type ConnectorMode = 'on-demand' | 'always';

interface Row {
  activeSessionId: string | null;
  activeReqId: string | null;
  serviceSet: string | null;
}

/** A `conversations:bind-session` input, as the fake records it. */
interface BindInput {
  conversationId: string;
  sessionId: string;
  reqId: string;
  runnerType?: string;
  expectedSessionId?: string | null;
}

function makeHandle() {
  let resolveExit!: () => void;
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((res) => {
    resolveExit = () => res({ code: 0, signal: null });
  });
  const state = { kills: 0 };
  return { state, handle: { kill: async () => { state.kills += 1; resolveExit(); }, exited } };
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
async function waitFor(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (cond()) return;
    await flush();
  }
  // Then by the clock, for steps that wait on a timer (a turn limit). A fake
  // clock never moves on its own, so under one that would hang: fail here.
  if (vi.isFakeTimers()) throw new Error(`timed out waiting for ${what} (the clock is fake: advance it first)`);
  for (let i = 0; i < 400; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function setup(opts: {
  rows?: Record<string, Partial<Row>>;
  connectorMode?: ConnectorMode;
  connectorId?: string;
  maxPerAgent?: number;
  enabled?: boolean;
  chatTimeoutMs?: number;
  /** Hold the Nth sandbox:open-session until this resolves. */
  openGate?: { on: number; until: Promise<void> };
  /** The invoking request's logger throws on a line containing this. */
  throwOnLog?: string;
  /** The Nth sandbox:open-session (or each of these) fails, with the sidecar's diagnosis. */
  openSessionThrowsOn?: number | readonly number[];
  /** A failing open throws a plain error, with no diagnosis. */
  openSessionPlainError?: boolean;
  /** Register agents:identity:get, answering this first-run state (read at each spawn). */
  identityBootstrap?: { current: 'none' | 'pending' | 'done' };
  /** The gated open's session is alive while it opens (k8s: session:create runs inside the open). */
  aliveWhileOpening?: boolean;
  /** Hold the host-note's session:queue-work until this resolves (it lands in the inbox after). */
  noteGate?: Promise<void>;
  /** Runs at the start of every session:queue-work, before it lands in the inbox: a throw is the call's error. */
  onQueueWork?: (q: { sessionId: string; entry: { type: string; reqId?: string } }) => void;
  /** Also attach an always-on connector carrying this service (a fold collision with the set). */
  alwaysOnCollision?: boolean;
  /** Replaces the whole onDemandServices config (undefined key: omitted). */
  onDemandConfig?: { enabled?: boolean; maxPerAgent?: number } | 'omit';
  keepAlive?: boolean;
  /**
   * Runs at the start of every conversations:bind-session, before it writes:
   * lets a test move the row just before a bind lands, or fail the bind (a
   * throw is the bind's error). A conflicting bind can be followed by a
   * second one, so a hook that moves the row acts once.
   */
  onBind?: (input: BindInput, row: Row) => void;
  /** Hold every proxy:close-session (recorded in `proxyCloses` first) until this resolves. */
  proxyCloseGate?: Promise<void>;
  /** Hold every session:terminate until this resolves, before it changes anything. */
  terminateGate?: Promise<void>;
  /** session:terminate of this session throws, before it changes anything. */
  terminateFailsFor?: string;
  /**
   * TASK-1234: which connectors:list-effective calls (counting every call since
   * setup, routing's included) throw: the Nth, each of a list of Ns, or 'always'.
   */
  listEffectiveThrowsOn?: number | readonly number[] | 'always';
  /** TASK-1234: the Nth conversations:set-service-set call (counted, and recorded, before it throws) throws and writes nothing. */
  setServiceSetThrowsOn?: number | readonly number[];
  /** TASK-1384: hold every conversations:set-service-set (recorded in `setServiceSetCalls` first) until this resolves. */
  setServiceSetGate?: Promise<void>;
} = {}) {
  const rows: Record<string, Row> = {};
  for (const [id, r] of Object.entries(opts.rows ?? {})) {
    rows[id] = { activeSessionId: null, activeReqId: null, serviceSet: null, ...r };
  }
  const row = (id: string): Row => (rows[id] ??= { activeSessionId: null, activeReqId: null, serviceSet: null });
  const live = new Set<string>();
  /** Every sandbox:open-session: its session, the services it folds, its system-prompt augment, and whether it opens in first-run setup. */
  const opens: Array<{ sessionId: string; services?: Array<{ name: string }>; augment: string; bootstrap?: true }> = [];
  const openThrows = (n: number): boolean =>
    typeof opts.openSessionThrowsOn === 'number'
      ? opts.openSessionThrowsOn === n
      : (opts.openSessionThrowsOn ?? []).includes(n);
  const handles = new Map<string, ReturnType<typeof makeHandle>>();
  const queued: Array<{ sessionId: string; entry: { type: string; reqId?: string; note?: string } }> = [];
  const terminated: string[] = [];
  const setServiceSetCalls: Array<{ conversationId: string; userId: string; serviceSet: string | null }> = [];
  const turnEnds: Array<{ reqId?: string; sessionId: string; foldedReqIds?: string[] }> = [];
  const segmentEnds: Array<{ reqId?: string; sessionId: string }> = [];
  const turnErrors: Array<{ reqId: string; reason: string; detail?: string }> = [];
  const activeReqClears: string[] = [];
  const logs: string[] = [];
  const registeredTools: string[] = [];
  /** Every conversations:bind-session input, in call order. */
  const binds: BindInput[] = [];
  /** Every proxy:close-session, by session, in call order. */
  const proxyCloses: string[] = [];
  /** The sessions terminated when each `queued` entry was handed over (same index). */
  const terminatedAtQueue: string[][] = [];

  const services: Record<string, ServiceHandler> = {
    'agents:resolve': async () => ({ agent: { ...AGENT } }),
    'connectors:list-effective': async () => ({
      connectors: [{
        summary: { id: opts.connectorId ?? 'e2e' },
        source: 'attached',
        capabilities: {
          allowedHosts: [], credentials: [], mcpServers: [],
          servicesMode: opts.connectorMode ?? 'on-demand',
          services: [MONGO],
        },
      }, ...(opts.alwaysOnCollision === true ? [{
        summary: { id: 'always-db' },
        source: 'attached',
        capabilities: {
          allowedHosts: [], credentials: [], mcpServers: [], servicesMode: 'always',
          services: [{ ...MONGO, publishedPorts: [] }],
        },
      }] : [])],
    }),
    'session:queue-work': async (_c, input: unknown) => {
      const q = input as (typeof queued)[number];
      opts.onQueueWork?.(q);
      const terminatedSoFar = [...terminated];
      if (q.entry.type === 'host-note' && opts.noteGate !== undefined) await opts.noteGate;
      queued.push(q);
      terminatedAtQueue.push(terminatedSoFar);
      return { cursor: queued.length };
    },
    'session:terminate': async (c, input: unknown) => {
      const sessionId = (input as { sessionId: string }).sessionId;
      if (opts.terminateGate !== undefined) await opts.terminateGate;
      if (opts.terminateFailsFor === sessionId) throw new Error('terminate failed');
      terminated.push(sessionId);
      live.delete(sessionId);
      // @ax/conversations' session:terminate subscriber: clear rows still bound to it.
      for (const [id, r] of Object.entries(rows)) {
        if (r.activeSessionId === sessionId) {
          r.activeSessionId = null;
          if (r.activeReqId !== null) activeReqClears.push(`${id}:${r.activeReqId}`);
          r.activeReqId = null;
        }
      }
      await busRef.bus!.fire('session:terminate', c, { sessionId });
      return {};
    },
    'session:is-alive': async (_c, input: unknown) => ({ alive: live.has((input as { sessionId: string }).sessionId) }),
    'conversations:get': async (_c, input: unknown) => {
      const i = input as { conversationId: string; userId: string };
      if (i.userId !== AGENT.ownerId) throw new PluginError({ code: 'not-found', plugin: 'test', message: 'nf' });
      const r = row(i.conversationId);
      return { conversation: { conversationId: i.conversationId, userId: i.userId, agentId: AGENT.id, ...r } };
    },
    'conversations:bind-session': async (_c, input: unknown) => {
      const i = input as BindInput;
      binds.push({ ...i });
      const r = row(i.conversationId);
      opts.onBind?.(i, r);
      // @ax/conversations' compare-and-set (TASK-1226): a bind naming the
      // session it expects (null: none bound) writes only if the row still
      // says exactly that.
      if (i.expectedSessionId !== undefined && r.activeSessionId !== i.expectedSessionId) {
        throw new PluginError({ code: 'conflict', plugin: 'test', message: 'moved on' });
      }
      r.activeSessionId = i.sessionId;
      r.activeReqId = i.reqId;
      return undefined;
    },
    'conversations:set-service-set': async (_c, input: unknown) => {
      const i = input as { conversationId: string; userId: string; serviceSet: string | null };
      setServiceSetCalls.push(i);
      if (opts.setServiceSetGate !== undefined) await opts.setServiceSetGate;
      const throwsOn = opts.setServiceSetThrowsOn;
      const n = setServiceSetCalls.length;
      if (typeof throwsOn === 'number' ? throwsOn === n : (throwsOn ?? []).includes(n)) {
        throw new Error('conversation store unavailable');
      }
      row(i.conversationId).serviceSet = i.serviceSet;
      return { ok: true };
    },
    'sandbox:open-session': async (_c, input: unknown) => {
      const i = input as {
        sessionId: string;
        services?: Array<{ name: string }>;
        owner?: { agentConfig?: { systemPromptAugment?: string; identity?: { bootstrapMode?: boolean } } };
      };
      opens.push({
        sessionId: i.sessionId,
        ...(i.services !== undefined ? { services: i.services } : {}),
        augment: i.owner?.agentConfig?.systemPromptAugment ?? '',
        ...(i.owner?.agentConfig?.identity?.bootstrapMode === true ? { bootstrap: true as const } : {}),
      });
      const n = opens.length;
      if (opts.openGate !== undefined && opts.openGate.on === n) {
        if (opts.aliveWhileOpening === true) live.add(i.sessionId);
        await opts.openGate.until;
      }
      if (openThrows(n)) {
        if (opts.openSessionPlainError === true) throw new Error('boom');
        throw new PluginError({
          code: 'service-sidecar-failed', plugin: '@ax/sandbox-k8s', hookName: 'sandbox:open-session',
          message: "dev service 'mongo' failed to start",
          diagnosis: { service: 'mongo', path: '/data/db', reason: 'read-only filesystem' },
        });
      }
      live.add(i.sessionId);
      const hk = makeHandle();
      handles.set(i.sessionId, hk);
      return { runnerEndpoint: 'unix:///tmp/x.sock', handle: hk.handle };
    },
    ...(opts.identityBootstrap !== undefined
      ? {
          'agents:identity:get': async () => ({
            identity: '', soul: '', instructions: '', bootstrap: opts.identityBootstrap!.current,
          }),
        }
      : {}),
    'proxy:open-session': async () => ({ proxyEndpoint: 'tcp://127.0.0.1:1', caCertPem: 'CA', envMap: {}, proxyAuthToken: 'a'.repeat(32) }),
    'proxy:close-session': async (_c, input: unknown) => {
      proxyCloses.push((input as { sessionId: string }).sessionId);
      if (opts.proxyCloseGate !== undefined) await opts.proxyCloseGate;
      return {};
    },
    // The tool catalog (@ax/mcp-client's dispatcher): what agents are offered.
    'tool:register': async (_c, input: unknown) => {
      registeredTools.push((input as { name: string }).name);
      return { ok: true };
    },
  };
  // TASK-1234 — a connector-store hiccup: the Nth connectors:list-effective call throws.
  if (opts.listEffectiveThrowsOn !== undefined) {
    const listEffective = services['connectors:list-effective']!;
    let calls = 0;
    services['connectors:list-effective'] = async (c, i) => {
      calls += 1;
      const on = opts.listEffectiveThrowsOn;
      const throws = on === 'always' || (Array.isArray(on) ? on.includes(calls) : calls === on);
      if (throws) throw new Error('connector store unavailable');
      return listEffective(c, i);
    };
  }
  const busRef: { bus: HookBus | null } = { bus: null };
  const h = await createTestHarness({
    services,
    plugins: [createChatOrchestratorPlugin({
      runnerBinaries: { 'claude-sdk': '/irrelevant' }, chatTimeoutMs: opts.chatTimeoutMs ?? 60_000,
      keepAlive: opts.keepAlive ?? true, idleWindowMs: 60_000, idleGraceMs: 1_000,
      // A gated close must never hit the bound (the wait would end on its own).
      ...(opts.proxyCloseGate !== undefined ? { proxyCloseTimeoutMs: 60_000 } : {}),
      ...(opts.onDemandConfig === 'omit'
        ? {}
        : {
            onDemandServices: opts.onDemandConfig ?? {
              ...(opts.maxPerAgent !== undefined ? { maxPerAgent: opts.maxPerAgent } : {}),
              enabled: opts.enabled ?? true,
            },
          }),
    })],
  });
  busRef.bus = h.bus;
  // The callers: every chat:turn-end and chat:turn-error, by reqId. A turn-end
  // is what closes a web stream, ends a Slack reply, finishes a routine run
  // and clears active_req_id; none may arrive mid-restart.
  h.bus.subscribe<{ reqId?: string; foldedReqIds?: string[] }>('chat:turn-end', 'test/callers', async (c, p) => {
    turnEnds.push({
      ...(p.reqId !== undefined ? { reqId: p.reqId } : {}),
      sessionId: c.sessionId,
      ...(p.foldedReqIds !== undefined ? { foldedReqIds: p.foldedReqIds } : {}),
    });
    // @ax/conversations: compare-and-clear active_req_id on the turn's end.
    const r = c.conversationId !== undefined ? rows[c.conversationId] : undefined;
    if (r !== undefined && p.reqId !== undefined && r.activeReqId === p.reqId) r.activeReqId = null;
    return undefined;
  });
  h.bus.subscribe<{ reqId?: string }>(CHAT_TURN_SEGMENT_END_HOOK, 'test/segments', async (c, p) => {
    segmentEnds.push({ ...(p.reqId !== undefined ? { reqId: p.reqId } : {}), sessionId: c.sessionId });
    return undefined;
  });
  h.bus.subscribe<{ reqId: string; reason: string; detail?: string }>('chat:turn-error', 'test/callers', async (_c, p) => {
    turnErrors.push(p);
    return undefined;
  });

  const ipcCtx = (sessionId: string, conversationId: string, source?: AgentContextSource) =>
    makeAgentContext({
      sessionId, agentId: AGENT.id, userId: AGENT.ownerId, conversationId, reqId: 'ipc-fresh',
      ...(source !== undefined ? { source } : {}),
      logger: createLogger({ reqId: 'ipc-fresh', writer: (line) => { logs.push(line); } }),
    });

  /**
   * Mirrors @ax/ipc-core `fireEventTurnEnd`: ask the hold, then segment-end or
   * chat:turn-end. Not held, the ids the answer names join the runner's own
   * (TASK-1224; ipc-core also bounds them, which this mirror leaves out).
   */
  async function emitTurnEnd(
    sessionId: string, conversationId: string, reqId: string, role: 'tool' | 'assistant', foldedReqIds?: string[],
  ) {
    const c = ipcCtx(sessionId, conversationId);
    const payload = { reason: 'user-message-wait', role, reqId, ...(foldedReqIds !== undefined ? { foldedReqIds } : {}) };
    const answer = await h.bus.fire<ChatTurnEndHoldPayload>(CHAT_TURN_END_HOLD_HOOK, c, { sessionId, reqId, held: false });
    if (!answer.rejected && answer.payload.held) {
      await h.bus.fire(CHAT_TURN_SEGMENT_END_HOOK, c, payload);
      return;
    }
    const own = foldedReqIds ?? [];
    const added = answer.rejected
      ? []
      : [...new Set(answer.payload.foldedReqIds ?? [])].filter((id) => id !== reqId && !own.includes(id));
    await h.bus.fire('chat:turn-end', c, added.length > 0 ? { ...payload, foldedReqIds: [...own, ...added] } : payload);
  }
  /** A runner segment ends: its two turn-ends, tool then assistant. */
  async function endSegment(sessionId: string, conversationId: string, reqId: string, foldedReqIds?: string[]) {
    await emitTurnEnd(sessionId, conversationId, reqId, 'tool', foldedReqIds);
    await emitTurnEnd(sessionId, conversationId, reqId, 'assistant', foldedReqIds);
  }
  function tool(name: string, sessionId: string, conversationId: string, input: unknown, source?: AgentContextSource) {
    return h.bus.call<unknown, ServiceToolResult>(`tool:execute:${name}`, ipcCtx(sessionId, conversationId, source), {
      id: 'call-1', name, input,
    });
  }
  function invoke(sessionId: string, conversationId: string, reqId: string, source?: AgentContextSource) {
    return h.bus.call<unknown, AgentOutcome>(
      'agent:invoke',
      makeAgentContext({
        sessionId, agentId: AGENT.id, userId: AGENT.ownerId, conversationId, reqId,
        ...(source !== undefined ? { source } : {}),
        logger: createLogger({
          reqId,
          writer: (line) => {
            logs.push(line);
            if (opts.throwOnLog !== undefined && line.includes(opts.throwOnLog)) throw new Error('log sink down');
          },
        }),
      }),
      { message: { role: 'user', content: 'run the e2e tests' } },
    );
  }
  /**
   * Mirrors @ax/decisions `deliverResolution`: before it queues a resolved
   * decision's `decision-resolved` entry, it fires `chat:resume` under a ctx it
   * builds from the decision row (`replayContext`: its agent, owner and
   * conversation), carrying the continuation's own reqId. `streamed: false`
   * is a resume that runs dark: no caller follows its reqId (TASK-1263).
   */
  async function resume(
    conversationId: string, reqId: string, agentId: string = AGENT.id,
    { streamed = true }: { streamed?: boolean } = {},
  ) {
    const payload = { decisionId: 'dec-1', outcome: 'approved', streamed };
    const fired = await h.bus.fire(
      'chat:resume',
      makeAgentContext({
        sessionId: 'decision-replay-dec-1', agentId, userId: AGENT.ownerId, conversationId, reqId, source: 'routine',
      }),
      payload,
    );
    // The orchestrator only listens: it never refuses or rewrites a resume.
    expect(fired).toEqual({ rejected: false, payload });
  }
  const notes = () => queued.filter((q) => q.entry.type === 'host-note');
  /** TASK-1384 — what @ax/ipc-core's `tool.pre-call` handler does with a runner's call. */
  function preCall(sessionId: string, call: { id: string; name: string; input: unknown }, conversationId = 'conv-1') {
    return h.bus.fire<typeof call>('tool:pre-call', ipcCtx(sessionId, conversationId), call);
  }
  return {
    h, rows, row, opens, handles, queued, terminated, setServiceSetCalls, turnEnds, segmentEnds, turnErrors,
    activeReqClears, logs, emitTurnEnd, endSegment, tool, invoke, resume, notes, preCall, registeredTools, binds,
    proxyCloses, terminatedAtQueue,
  };
}

describe('restart_with_services (dev services on demand)', () => {
  it('restart swaps the sandbox inside one invoke and the turn continues', async () => {
    const t = await setup();
    const p = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.some((q) => q.entry.type === 'user-message'), 'the first message');
    expect(t.opens).toHaveLength(1);
    expect(t.opens[0]!.services).toBeUndefined(); // an on-demand set is off until asked for

    const r = await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' });
    expect(r).toEqual({
      ok: true,
      message:
        "Restarting with the e2e services. Your turn ends here and continues in a new sandbox, where AX tells you what's running. " +
        "This sandbox runs no more tools. Anything you ran here ran without the new services, so don't describe them yet. " +
        'Finish this reply in a sentence.',
    });
    expect(t.row('conv-1').serviceSet).toBe('e2e');

    await t.endSegment('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.notes().length === 1, 'the host note');
    // Two opens, the second with the set; the note under the SAME request.
    expect(t.opens).toHaveLength(2);
    const second = t.opens[1]!;
    expect(second.sessionId).not.toBe('s-1');
    expect(second.services?.map((s) => s.name)).toEqual(['mongo']);
    const note = t.notes()[0]!;
    expect(note.sessionId).toBe(second.sessionId);
    expect(note.entry.reqId).toBe('req-1');
    expect(note.entry.note).toContain('mongo at mongo:27017 (also localhost:47017)');
    // The old sandbox is closed; the conversation names the new one and still the request.
    expect(t.terminated).toContain('s-1');
    expect(t.handles.get('s-1')!.state.kills).toBe(1);
    expect(t.row('conv-1')).toMatchObject({ activeSessionId: second.sessionId, activeReqId: 'req-1' });

    // The continuation ends the turn: ONE chat:turn-end for the request, at the very end.
    expect(t.turnEnds).toEqual([]);
    await t.emitTurnEnd(second.sessionId, 'conv-1', 'req-1', 'assistant');
    const out = await p;
    expect(out).toEqual({ kind: 'complete', messages: [] });
    expect(t.turnEnds.filter((e) => e.reqId === 'req-1')).toHaveLength(1);
    expect(t.segmentEnds.map((e) => e.sessionId)).toEqual(['s-1', 's-1']);
    expect(t.turnErrors).toEqual([]);
    expect(t.activeReqClears).toEqual([]);
  });

  // An answer to a held question is for whoever the conversation names, and that is the new sandbox by now.
  it('listens in the new sandbox while the old one still closes, and no longer in the old one', async () => {
    let releaseTerminate!: () => void;
    const t = await setup({ terminateGate: new Promise<void>((r) => { releaseTerminate = r; }) });
    const listening = async (sessionId: string): Promise<boolean> =>
      (await t.h.bus.call<{ sessionId: string }, { listening: boolean }>('agent:is-listening', makeAgentContext({ sessionId: 'host', agentId: AGENT.id, userId: AGENT.ownerId }), { sessionId })).listening;
    const p = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.some((q) => q.entry.type === 'user-message'), 'the first message');
    expect(await listening('s-1')).toBe(true);
    await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' });
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.row('conv-1').activeSessionId !== 's-1', 'the rebind');
    const fresh = t.row('conv-1').activeSessionId!;
    expect([t.opens.length, await listening(fresh)]).toEqual([1, true]);

    releaseTerminate();
    await waitFor(() => t.notes().length === 1, 'the host note');
    expect([await listening('s-1'), await listening(fresh)]).toEqual([false, true]);
    await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
    expect(await p).toEqual({ kind: 'complete', messages: [] });
  });

  it('a restart from a routed (warm) turn swaps without a turn-error (R19)', async () => {
    const t = await setup();
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'turn 1');
    await t.emitTurnEnd('s-1', 'conv-1', 'req-1', 'assistant');
    await p1;
    const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
    await waitFor(() => t.queued.length === 2, 'turn 2 routed');
    expect(t.opens).toHaveLength(1); // routed into s-1
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    await t.endSegment('s-1', 'conv-1', 'req-2');
    await waitFor(() => t.notes().length === 1, 'the host note');
    const second = t.opens[1]!;
    await t.emitTurnEnd(second.sessionId, 'conv-1', 'req-2', 'assistant');
    expect(await p2).toEqual({ kind: 'complete', messages: [] });
    expect(t.turnErrors).toEqual([]);
    expect(t.turnEnds.filter((e) => e.reqId === 'req-2')).toHaveLength(1);
  });

  it('refuses when services are already on', async () => {
    const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } } });
    const p = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    expect(t.opens[0]!.services?.map((s) => s.name)).toEqual(['mongo']); // the set is on: folded
    const r = await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' });
    expect(r.ok).toBe(false);
    expect(r.message).toContain('already running');
    expect(r.message).toContain('stop_services');
    // Not held: the turn ends as usual, with no second sandbox.
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await p;
    expect(t.opens).toHaveLength(1);
    expect(t.setServiceSetCalls).toEqual([]);
  });

  it('refuses a second restart in the same invoke', async () => {
    const t = await setup();
    const p = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    const [a, b] = await Promise.all([
      t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' }),
      t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' }),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect((a.ok ? b : a).message).toContain('already restarted once');
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.notes().length === 1, 'the host note');
    const second = t.opens[1]!.sessionId;
    // From the new sandbox, the same request can't restart again.
    const again = await t.tool(RESTART_WITH_SERVICES, second, 'conv-1', { set: 'e2e' });
    expect(again.ok).toBe(false);
    expect(again.message).toContain('already restarted once');
    await t.emitTurnEnd(second, 'conv-1', 'req-1', 'assistant');
    await p;
    expect(t.opens).toHaveLength(2);
  });

  it('refuses an unknown set', async () => {
    const t = await setup();
    const p = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    const r = await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'nope' });
    expect(r).toEqual({ ok: false, message: expect.stringContaining('Yours: e2e') });
    const bad = await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e', extra: 1 });
    expect(bad.ok).toBe(false);
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await p;
    expect(t.opens).toHaveLength(1);
    expect(t.row('conv-1').serviceSet).toBeNull();
  });

  it('concurrent restarts at the cap admit one', async () => {
    const t = await setup({ maxPerAgent: 1 });
    const pa = t.invoke('s-a', 'conv-a', 'req-a');
    const pb = t.invoke('s-b', 'conv-b', 'req-b');
    await waitFor(() => t.queued.length === 2, 'both messages');
    const [a, b] = await Promise.all([
      t.tool(RESTART_WITH_SERVICES, 's-a', 'conv-a', { set: 'e2e' }),
      t.tool(RESTART_WITH_SERVICES, 's-b', 'conv-b', { set: 'e2e' }),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    const loser = a.ok ? b : a;
    expect(loser.message).toContain('already has 1 conversations running services');
    const [winConv, winSession, winReq, loseConv, loseSession, loseReq] = a.ok
      ? ['conv-a', 's-a', 'req-a', 'conv-b', 's-b', 'req-b']
      : ['conv-b', 's-b', 'req-b', 'conv-a', 's-a', 'req-a'];
    expect(t.row(loseConv).serviceSet).toBeNull();
    // The loser's turn ends normally; the winner restarts.
    await t.endSegment(loseSession, loseConv, loseReq);
    await t.endSegment(winSession, winConv, winReq);
    await waitFor(() => t.notes().length === 1, 'the host note');
    await t.emitTurnEnd(t.opens[2]!.sessionId, winConv, winReq, 'assistant');
    await Promise.all([pa, pb]);
    expect(t.opens.filter((o) => o.services !== undefined)).toHaveLength(1);
  });

  it('a failed restart clears serviceSet and reports the service', async () => {
    const t = await setup({ openSessionThrowsOn: 2 });
    const p = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    await t.endSegment('s-1', 'conv-1', 'req-1');
    const out = await p;
    expect(out).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });
    // TASK-160's diagnosis on the request's own turn-error.
    expect(t.turnErrors).toEqual([
      { reqId: 'req-1', reason: 'dev-service-failed', detail: expect.stringContaining('mongo') },
    ]);
    // The set is cleared, so the next turn isn't stuck failing the same way.
    expect(t.setServiceSetCalls.at(-1)).toEqual({ conversationId: 'conv-1', userId: AGENT.ownerId, serviceSet: null });
    expect(t.row('conv-1').serviceSet).toBeNull();
    // No orphan: the new session was terminated too, and the old one before it.
    const failed = t.opens[1]!.sessionId;
    expect(t.terminated).toEqual(['s-1', failed]);
    // No leaked slot: with a cap of 1 this would refuse. Next turn re-spawns plainly.
    const p2 = t.invoke('s-2', 'conv-1', 'req-2');
    await waitFor(() => t.queued.filter((q) => q.entry.type === 'user-message').length === 2, 'turn 2');
    expect(t.opens.at(-1)!.services).toBeUndefined();
    await t.emitTurnEnd(t.opens.at(-1)!.sessionId, 'conv-1', 'req-2', 'assistant');
    await p2;
  });

  it('a failed restart releases its slot (cap of 1)', async () => {
    const t = await setup({ openSessionThrowsOn: 2, maxPerAgent: 1 });
    const p = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await p;
    const p2 = t.invoke('s-2', 'conv-2', 'req-2');
    await waitFor(() => t.queued.filter((q) => q.entry.type === 'user-message').length === 2, 'turn 2');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-2', 'conv-2', { set: 'e2e' })).ok).toBe(true);
    await t.endSegment('s-2', 'conv-2', 'req-2');
    await waitFor(() => t.notes().length === 1, 'the host note');
    await t.emitTurnEnd(t.opens.at(-1)!.sessionId, 'conv-2', 'req-2', 'assistant');
    await p2;
  });

  it('a Stop before the segment ends calls the restart off; callers see the turn end', async () => {
    const t = await setup();
    const p = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    const stop = await t.h.bus.call<unknown, { interrupted: boolean }>(
      'agent:interrupt', makeAgentContext({ sessionId: 'x', agentId: AGENT.id, userId: AGENT.ownerId }),
      { conversationId: 'conv-1', userId: AGENT.ownerId },
    );
    expect(stop.interrupted).toBe(true);
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await p;
    expect(t.segmentEnds).toEqual([]);
    expect(t.turnEnds.filter((e) => e.reqId === 'req-1')).toHaveLength(2);
    expect(t.opens).toHaveLength(1);
    await waitFor(() => t.row('conv-1').serviceSet === null, 'the set cleared');
  });

  it('TASK-1262: a Stop whose set clear fails, and whose log of it throws, rejects nothing', async () => {
    // Stop clears the set with `void`: a rejection there is unhandled, and
    // Node exits on one by default.
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      const t = await setup({ setServiceSetThrowsOn: 2 });
      const p = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'the first message');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      const stopLogs: string[] = [];
      const stop = await t.h.bus.call<unknown, { interrupted: boolean }>(
        'agent:interrupt',
        makeAgentContext({
          sessionId: 'x', agentId: AGENT.id, userId: AGENT.ownerId,
          logger: createLogger({
            reqId: 'stop',
            writer: (line) => {
              stopLogs.push(line);
              if (line.includes('conversation_service_set_write_failed')) throw new Error('log sink down');
            },
          }),
        }),
        { conversationId: 'conv-1', userId: AGENT.ownerId },
      );
      expect(stop.interrupted).toBe(true);
      await waitFor(() => t.setServiceSetCalls.length === 2, 'the Stop\'s set clear');
      await waitFor(() => stopLogs.some((l) => l.includes('conversation_service_set_write_failed')), 'its failure logged');
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await p;
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('a vanished set is cleared at routing', async () => {
    // The row names a set no on-demand connector offers any more (deleted).
    const gone = await setup({ rows: { 'conv-1': { serviceSet: 'old-set' } } });
    const p = gone.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => gone.queued.length === 1, 'the message');
    expect(gone.opens[0]!.services).toBeUndefined();
    expect(gone.setServiceSetCalls).toEqual([{ conversationId: 'conv-1', userId: AGENT.ownerId, serviceSet: null }]);
    await gone.emitTurnEnd('s-1', 'conv-1', 'req-1', 'assistant');
    expect(await p).toEqual({ kind: 'complete', messages: [] });
    expect(gone.turnErrors).toEqual([]);

    // The connector was switched to always-on: its services fold as always-on, and the set is cleared.
    const always = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } }, connectorMode: 'always' });
    const p2 = always.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => always.queued.length === 1, 'the message');
    expect(always.opens[0]!.services?.map((s) => s.name)).toEqual(['mongo']);
    expect(always.row('conv-1').serviceSet).toBeNull();
    await always.emitTurnEnd('s-1', 'conv-1', 'req-1', 'assistant');
    await p2;
  });

  it('stop_services clears the set; the next routing retires the warm sandbox', async () => {
    const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } } });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'turn 1');
    expect(t.opens[0]!.services?.map((s) => s.name)).toEqual(['mongo']);
    const stop = await t.tool(STOP_SERVICES, 's-1', 'conv-1', {});
    expect(stop).toEqual({ ok: true, message: expect.stringContaining('Services are off') });
    expect(t.row('conv-1').serviceSet).toBeNull();
    await t.emitTurnEnd('s-1', 'conv-1', 'req-1', 'assistant');
    await p1;
    expect(t.terminated).toEqual([]); // nothing restarts now

    const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
    await waitFor(() => t.queued.length === 2, 'turn 2');
    expect(t.terminated).toEqual(['s-1']);
    expect(t.opens).toHaveLength(2);
    expect(t.opens[1]!.services).toBeUndefined();
    expect(t.logs.some((l) => l.includes('service-set-changed'))).toBe(true);
    await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-2', 'assistant');
    await p2;
  });

  it('a routine invoke can restart; the next check-in starts without services', async () => {
    const t = await setup();
    const p = t.invoke('s-r1', 'conv-run-1', 'req-r1', 'routine');
    await waitFor(() => t.queued.length === 1, 'check-in 1');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-r1', 'conv-run-1', { set: 'e2e' }, 'routine')).ok).toBe(true);
    await t.endSegment('s-r1', 'conv-run-1', 'req-r1');
    await waitFor(() => t.notes().length === 1, 'the host note');
    expect(t.opens[1]!.services?.map((s) => s.name)).toEqual(['mongo']);
    await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-run-1', 'req-r1', 'assistant');
    expect(await p).toEqual({ kind: 'complete', messages: [] });
    expect(t.turnEnds.filter((e) => e.reqId === 'req-r1')).toHaveLength(1);

    // The next check-in is a fresh conversation: no services.
    const p2 = t.invoke('s-r2', 'conv-run-2', 'req-r2', 'routine');
    await waitFor(() => t.queued.filter((q) => q.entry.type === 'user-message').length === 2, 'check-in 2');
    expect(t.opens.at(-1)!.services).toBeUndefined();
    await t.emitTurnEnd(t.opens.at(-1)!.sessionId, 'conv-run-2', 'req-r2', 'assistant');
    await p2;
  });

  it('a normal turn is not held: chat:turn-end, no segment-end', async () => {
    const t = await setup();
    const p = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the message');
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await p;
    expect(t.segmentEnds).toEqual([]);
    expect(t.turnEnds.map((e) => e.reqId)).toEqual(['req-1', 'req-1']);
  });

  it('on-demand services off on this host: nothing folds and the tool refuses', async () => {
    const t = await setup({ enabled: false, rows: { 'conv-1': { serviceSet: 'e2e' } } });
    const p = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the message');
    expect(t.opens[0]!.services).toBeUndefined();
    const r = await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' });
    expect(r).toEqual({ ok: false, message: expect.stringContaining('turned off on this host') });
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await p;
    expect(t.opens).toHaveLength(1);
  });

  it('refuses a cap that is not a positive integer at init', async () => {
    for (const maxPerAgent of [0, -1, 1.5, Number.NaN]) {
      await expect(setup({ maxPerAgent })).rejects.toThrow(/maxPerAgent must be a positive integer/);
    }
  });

  // ---- Fix round 1 -------------------------------------------------------

  /** Settles-once probe: how many times an invoke's promise settled, and with what. */
  function track(p: Promise<AgentOutcome>) {
    const seen: AgentOutcome[] = [];
    void p.then((o) => { seen.push(o); });
    return seen;
  }

  it('R30: a message queued behind the restarting turn moves to the new sandbox, after the note', async () => {
    const t = await setup();
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'turn 1');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    // A second message arrives while the segment runs: routed into the busy s-1, not yet claimed.
    const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
    await waitFor(() => t.queued.length === 2, 'message 2 queued on s-1');
    expect(t.queued[1]).toMatchObject({ sessionId: 's-1', entry: { type: 'user-message', reqId: 'req-2' } });
    const out1 = track(p1);
    const out2 = track(p2);

    await t.endSegment('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 4, 'the note and the moved message');
    const fresh = t.opens[1]!.sessionId;
    // On the new sandbox: the host note first, then the moved message.
    expect(t.queued.slice(2)).toEqual([
      { sessionId: fresh, entry: expect.objectContaining({ type: 'host-note', reqId: 'req-1' }) },
      { sessionId: fresh, entry: expect.objectContaining({ type: 'user-message', reqId: 'req-2' }) },
    ]);
    expect(t.turnErrors).toEqual([]);
    expect(out2).toEqual([]);

    await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
    await t.emitTurnEnd(fresh, 'conv-1', 'req-2', 'assistant');
    await Promise.all([p1, p2]);
    await flush();
    expect(out1).toEqual([{ kind: 'complete', messages: [] }]);
    expect(out2).toEqual([{ kind: 'complete', messages: [] }]);
    expect(t.turnErrors).toEqual([]);
  });

  it('R30: a message folded into the held segment settles with the restarting turn, never sandbox-terminated', async () => {
    const t = await setup();
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'turn 1');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
    await waitFor(() => t.queued.length === 2, 'message 2 queued on s-1');
    const out1 = track(p1);
    const out2 = track(p2);

    // The runner folded req-2 into the segment that called the restart.
    await t.endSegment('s-1', 'conv-1', 'req-1', ['req-2']);
    await waitFor(() => t.notes().length === 1, 'the note');
    const fresh = t.opens[1]!.sessionId;
    // Answered already: not queued again.
    expect(t.queued.filter((q) => q.sessionId === fresh).map((q) => q.entry.type)).toEqual(['host-note']);
    expect(t.turnErrors).toEqual([]);
    expect(out2).toEqual([]);

    await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
    await Promise.all([p1, p2]);
    await flush();
    expect(out1).toEqual([{ kind: 'complete', messages: [] }]);
    expect(out2).toEqual([{ kind: 'complete', messages: [] }]);
    expect(t.turnErrors).toEqual([]);
    // TASK-1224 — and its callers hear it end: the continuation's turn-end names it.
    expect(t.turnEnds.find((e) => e.reqId === 'req-1')?.foldedReqIds).toEqual(['req-2']);
  });

  it('a live restarted sandbox keeps its slot; it comes back when that sandbox goes', async () => {
    const t = await setup({ maxPerAgent: 1 });
    const pa = t.invoke('s-a', 'conv-a', 'req-a');
    await waitFor(() => t.queued.length === 1, 'turn a');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-a', 'conv-a', { set: 'e2e' })).ok).toBe(true);
    await t.endSegment('s-a', 'conv-a', 'req-a');
    await waitFor(() => t.notes().length === 1, 'the note');
    const live = t.opens[1]!.sessionId;
    await t.emitTurnEnd(live, 'conv-a', 'req-a', 'assistant');
    await pa; // the request is over; its sandbox stays warm with the set

    const pb = t.invoke('s-b', 'conv-b', 'req-b');
    await waitFor(() => t.queued.filter((q) => q.entry.type === 'user-message').length === 2, 'turn b');
    const refused = await t.tool(RESTART_WITH_SERVICES, 's-b', 'conv-b', { set: 'e2e' });
    expect(refused).toEqual({ ok: false, message: expect.stringContaining('already has 1 conversations running services') });

    // conv-a's sandbox goes (reaped / terminated): the slot comes back.
    await t.h.bus.call('session:terminate', makeAgentContext({ sessionId: live, agentId: AGENT.id, userId: AGENT.ownerId }), { sessionId: live });
    expect((await t.tool(RESTART_WITH_SERVICES, 's-b', 'conv-b', { set: 'e2e' })).ok).toBe(true);
    await t.endSegment('s-b', 'conv-b', 'req-b');
    await waitFor(() => t.notes().length === 2, 'note b');
    await t.emitTurnEnd(t.opens.at(-1)!.sessionId, 'conv-b', 'req-b', 'assistant');
    await pb;
  });

  it('R29: a re-spawn at the cap opens without the set and clears it', async () => {
    const t = await setup({ maxPerAgent: 1, rows: { 'conv-c': { serviceSet: 'e2e' } } });
    const pa = t.invoke('s-a', 'conv-a', 'req-a');
    await waitFor(() => t.queued.length === 1, 'turn a');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-a', 'conv-a', { set: 'e2e' })).ok).toBe(true);
    await t.endSegment('s-a', 'conv-a', 'req-a');
    await waitFor(() => t.notes().length === 1, 'the note');
    await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-a', 'req-a', 'assistant');
    await pa;

    // conv-c had its set on; its sandbox was reaped; the agent is at its cap.
    const pc = t.invoke('s-c', 'conv-c', 'req-c');
    await waitFor(() => t.queued.filter((q) => q.entry.type === 'user-message').length === 2, 'turn c');
    // No services; the prompt offers the set and says why this conversation's
    // set was turned off (TASK-1267), nothing else.
    expect(t.opens.at(-1)).toEqual({
      sessionId: 's-c',
      augment:
        'Service sets you can start with restart_with_services: "e2e" ("e2e": mongo). Starting one ' +
        'restarts your sandbox inside this turn, so save your work first (push your branch, or write to ' +
        '/files). Turn them off with stop_services.\n\n' +
        serviceSetFailurePromptLine({ set: 'e2e', cause: 'at-cap' }),
    });
    expect(t.opens.at(-1)!.augment).toContain('as many conversations running services as it\'s allowed');
    expect(t.row('conv-c').serviceSet).toBeNull();
    expect(t.setServiceSetCalls.at(-1)).toEqual({ conversationId: 'conv-c', userId: AGENT.ownerId, serviceSet: null });
    await t.emitTurnEnd('s-c', 'conv-c', 'req-c', 'assistant');
    await pc;
  });

  it('R32: a failed open of a sandbox carrying the set clears it (a re-spawn, not only a restart)', async () => {
    const t = await setup({ openSessionThrowsOn: 1, rows: { 'conv-1': { serviceSet: 'e2e' } } });
    const out = await t.invoke('s-1', 'conv-1', 'req-1');
    expect(out).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });
    expect(t.opens[0]!.services?.map((s) => s.name)).toEqual(['mongo']);
    expect(t.row('conv-1').serviceSet).toBeNull();
    expect(t.turnErrors).toEqual([
      { reqId: 'req-1', reason: 'dev-service-failed', detail: expect.stringContaining('mongo') },
    ]);
  });

  it('R31: a held segment end settles only its own request, never the oldest waiter', async () => {
    // req-1 times out while its restart is pending; its turn-error is held up
    // by a slow subscriber, so the restart isn't called off yet. A segment end
    // naming req-1 then arrives: req-2, routed into the same sandbox, must not
    // be settled in its place.
    const t = await setup({ chatTimeoutMs: 150 });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    t.h.bus.subscribe<{ reqId: string }>('chat:turn-error', 'test/slow', async (_c, p) => {
      if (p.reqId === 'req-1') await gate;
      return undefined;
    });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'turn 1');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    await new Promise((r) => setTimeout(r, 100)); // req-2's own clock runs out well after req-1's
    const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
    await waitFor(() => t.queued.length === 2, 'message 2');
    const out2 = track(p2);
    await waitFor(() => t.turnErrors.some((e) => e.reqId === 'req-1'), 'req-1 timed out');
    await t.emitTurnEnd('s-1', 'conv-1', 'req-1', 'assistant');
    await flush();
    expect(out2).toEqual([]); // req-2 still waiting
    release();
    await p1;
    await p2;
    await flush();
    expect(out2).toEqual([expect.objectContaining({ kind: 'terminated', reason: 'chat-run-timeout' })]);
    expect(t.opens).toHaveLength(1);
  });

  // ---- Fix round 2 -------------------------------------------------------

  /** Restart req-1 on s-1 with req-2 routed in behind it; returns once the swap's note is queued. */
  async function restartWithQueued(t: Awaited<ReturnType<typeof setup>>) {
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'turn 1');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
    await waitFor(() => t.queued.length === 2, 'message 2 queued on s-1');
    return { p1, p2, out1: track(p1), out2: track(p2) };
  }

  it('N2: after the restarting turn ends, the row still binds the moved request, and Stop reaches it', async () => {
    const t = await setup();
    const { p1, p2, out2 } = await restartWithQueued(t);
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 4, 'the note and the moved message');
    const fresh = t.opens[1]!.sessionId;
    expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-2' });

    await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
    await p1;
    // req-1's turn end compare-and-clears req-1 only: the moved req-2 still owns the row.
    expect(t.row('conv-1').activeReqId).toBe('req-2');
    expect(out2).toEqual([]);

    const stop = await t.h.bus.call<unknown, { interrupted: boolean }>(
      'agent:interrupt', makeAgentContext({ sessionId: 'x', agentId: AGENT.id, userId: AGENT.ownerId }),
      { conversationId: 'conv-1', userId: AGENT.ownerId },
    );
    expect(stop.interrupted).toBe(true);
    expect(t.queued.at(-1)).toEqual({ sessionId: fresh, entry: { type: 'interrupt' } });
    await t.emitTurnEnd(fresh, 'conv-1', 'req-2', 'assistant');
    await p2;
    expect(t.row('conv-1').activeReqId).toBeNull();
    expect(t.turnErrors).toEqual([]);
  });

  it('a restart that throws still ends every detached request exactly once', async () => {
    // The restart's rebind of req-1 onto the new sandbox fails, and logging
    // that failure throws, so the continuation throws instead of returning an
    // outcome. (This used the failed open's chat_turn_error line until
    // TASK-1264 made that line unable to throw.)
    let acted = false;
    const t = await setup({
      throwOnLog: 'conversation_bind_failed_restart',
      onBind: (i) => {
        if (acted || i.reqId !== 'req-1' || i.sessionId === 's-1') return;
        acted = true;
        throw new Error('connection reset');
      },
    });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'turn 1');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
    const p3 = t.invoke('placeholder', 'conv-1', 'req-3');
    await waitFor(() => t.queued.length === 3, 'messages 2 and 3');
    const out2 = track(p2);
    const out3 = track(p3);
    const thrown = p1.then(() => null, (err: unknown) => err);
    await t.endSegment('s-1', 'conv-1', 'req-1', ['req-3']); // req-3 folded, req-2 queued
    expect(await thrown).toBeInstanceOf(Error);
    await Promise.all([p2, p3]);
    await flush();
    // Promptly, not at their own limits (60 s), and once each.
    expect(out2).toEqual([expect.objectContaining({ kind: 'terminated', reason: 'sandbox-terminated' })]);
    expect(out3).toEqual([expect.objectContaining({ kind: 'terminated', reason: 'chat-run-error' })]);
    expect(t.turnErrors.filter((e) => e.reqId === 'req-2')).toHaveLength(1);
    expect(t.turnErrors.filter((e) => e.reqId === 'req-3')).toHaveLength(1);
    expect(t.row('conv-1').serviceSet).toBeNull();
  });

  it('TASK-1264: a restart whose open fails while the log sink is down ends with its outcome, and ends every detached request exactly once', async () => {
    // Every chat_turn_error line throws (the failed open's reason is in it).
    // Before TASK-1264 that skipped the restarting request's own turn-error
    // and made the continuation throw.
    const t = await setup({ openSessionThrowsOn: 2, throwOnLog: 'dev-service-failed' });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'turn 1');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
    const p3 = t.invoke('placeholder', 'conv-1', 'req-3');
    await waitFor(() => t.queued.length === 3, 'messages 2 and 3');
    const out2 = track(p2);
    const out3 = track(p3);
    await t.endSegment('s-1', 'conv-1', 'req-1', ['req-3']); // req-3 folded, req-2 queued
    expect(await p1).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });
    expect(t.turnErrors.filter((e) => e.reqId === 'req-1')).toEqual([
      expect.objectContaining({ reqId: 'req-1', reason: 'dev-service-failed' }),
    ]);
    await Promise.all([p2, p3]);
    await flush();
    // Promptly, not at their own limits (60 s), and once each.
    expect(out2).toEqual([expect.objectContaining({ kind: 'terminated', reason: 'sandbox-terminated' })]);
    // The folded request ends with the restart's own failure, not chat-run-error (that is a throw's).
    expect(out3).toEqual([expect.objectContaining({ kind: 'terminated', reason: 'dev-service-failed' })]);
    expect(t.turnErrors.filter((e) => e.reqId === 'req-2')).toHaveLength(1);
    expect(t.turnErrors.filter((e) => e.reqId === 'req-3')).toHaveLength(1);
    expect(t.row('conv-1').serviceSet).toBeNull();
  });

  it('N3: a moved request\'s R19 listener works on the new sandbox', async () => {
    const t = await setup();
    const { p1, p2, out2 } = await restartWithQueued(t);
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 4, 'the note and the moved message');
    const fresh = t.opens[1]!.sessionId;
    expect(out2).toEqual([]);

    // The new sandbox dies.
    await t.h.bus.call('session:terminate', makeAgentContext({ sessionId: fresh, agentId: AGENT.id, userId: AGENT.ownerId }), { sessionId: fresh });
    await waitFor(() => out2.length === 1, 'req-2 ended');
    expect(out2).toEqual([expect.objectContaining({ kind: 'terminated', reason: 'sandbox-terminated' })]);
    await p2;
    expect(t.turnErrors.filter((e) => e.reqId === 'req-2')).toEqual([
      { reqId: 'req-2', reason: 'sandbox-terminated' },
    ]);
    // Let req-1 end too (its own path watches the handle).
    await t.handles.get(fresh)!.handle.kill();
    await p1;
  });

  // TASK-1245 — the turn limit counts a request's time in each sandbox it
  // runs in, not a services restart's swap between them (§3.2). Each test
  // holds the restart's open (the 2nd sandbox:open-session) past the whole
  // 1 s limit, as a big services stack can. The clock is fake, `performance`
  // included: the turn clock reads performance.now(), which the real clock
  // would barely move. Every waitFor here must be reachable by flushes alone
  // (under a fake clock it fails rather than wait on the timers), so a state
  // that waits on a timer is reached by advancing the clock first.
  describe('TASK-1245: a services restart\'s swap is not on the turn clock', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** A 1 s turn limit, with the restart's open (the 2nd open) held until `openNew()`. */
    async function setupHeldOpen(extra: Parameters<typeof setup>[0] = {}) {
      let openNew!: () => void;
      const until = new Promise<void>((r) => { openNew = r; });
      const t = await setup({ chatTimeoutMs: 1_000, ...extra, openGate: { on: 2, until } });
      return { t, openNew };
    }

    it('(harness) the fake clock moves performance.now(), which the turn clock reads', async () => {
      const t0 = performance.now();
      await vi.advanceTimersByTimeAsync(250);
      expect(performance.now() - t0).toBe(250);
    });

    it('T1: a restart open longer than the whole turn limit: the turn continues and ends normally', async () => {
      const { t, openNew } = await setupHeldOpen();
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      const out1 = track(p1);
      await waitFor(() => t.queued.length === 1, 'turn 1');
      await flush();
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.opens.length === 2, 'the restart opening'); // held at the gate
      await vi.advanceTimersByTimeAsync(1_100); // the open outlasts the whole 1 s limit
      openNew();
      await waitFor(() => t.notes().length === 1, 'the note');
      await flush();
      await vi.advanceTimersByTimeAsync(500); // inside what the first segment left
      expect(out1).toEqual([]);
      expect(t.turnErrors).toEqual([]);
      await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-1', 'assistant');
      expect(await p1).toEqual({ kind: 'complete', messages: [] });
      expect(t.turnErrors).toEqual([]);
      expect(t.turnEnds.filter((e) => e.reqId === 'req-1')).toHaveLength(1);
    });

    it('T2: the first segment\'s time still counts: the continuation gets exactly what it left, not a fresh limit', async () => {
      const { t, openNew } = await setupHeldOpen();
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      const out1 = track(p1);
      await waitFor(() => t.queued.length === 1, 'turn 1');
      await flush();
      await vi.advanceTimersByTimeAsync(400); // the first segment uses 400 of its 1_000
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.opens.length === 2, 'the restart opening');
      await vi.advanceTimersByTimeAsync(1_100);
      openNew();
      await waitFor(() => t.notes().length === 1, 'the note');
      await flush();
      await vi.advanceTimersByTimeAsync(590); // 10 ms short of the 600 left
      expect(out1).toEqual([]);
      await vi.advanceTimersByTimeAsync(20);
      await waitFor(() => out1.length === 1, 'the continuation timed out');
      expect(out1).toEqual([expect.objectContaining({ kind: 'terminated', reason: 'chat-run-timeout' })]);
      expect(t.turnErrors.map((e) => [e.reqId, e.reason])).toEqual([['req-1', 'chat-run-timeout']]);
    });

    it("TASK-1265: a continuation that runs out of time after its sandbox opened keeps the set; the next message's sandbox starts the services again", async () => {
      const { t, openNew } = await setupHeldOpen();
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      const out1 = track(p1);
      await waitFor(() => t.queued.length === 1, 'turn 1');
      await flush();
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.opens.length === 2, 'the restart opening');
      await vi.advanceTimersByTimeAsync(1_100); // a big stack's open, off the clock
      openNew();
      await waitFor(() => t.notes().length === 1, 'the note');
      await flush();
      expect(t.opens[1]!.services?.map((s) => s.name)).toEqual(['mongo']);
      await vi.advanceTimersByTimeAsync(1_010); // past the 1_000 the first segment left
      await waitFor(() => out1.length === 1, 'the continuation timed out');
      expect(out1).toEqual([expect.objectContaining({ kind: 'terminated', reason: 'chat-run-timeout' })]);
      expect(t.setServiceSetCalls.map((c) => c.serviceSet)).toEqual(['e2e']);
      expect(t.row('conv-1').serviceSet).toBe('e2e');
      const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
      await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
      expect(t.opens).toHaveLength(3);
      expect(t.opens[2]!.services?.map((s) => s.name)).toEqual(['mongo']);
      await t.emitTurnEnd(t.opens[2]!.sessionId, 'conv-1', 'req-2', 'assistant');
      expect(await p2).toEqual({ kind: 'complete', messages: [] });
    });

    /**
     * req-1 on s-1 asks for a restart; `req2AfterMs` later, req-2 is routed
     * into the busy s-1 behind it. p1 isn't tracked: when a test's swap
     * throws, the test handles p1's rejection itself.
     */
    async function restartWithQueuedAfter(t: Awaited<ReturnType<typeof setup>>, req2AfterMs = 0) {
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      await flush();
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      if (req2AfterMs > 0) await vi.advanceTimersByTimeAsync(req2AfterMs);
      const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
      const out2 = track(p2);
      await waitFor(() => t.queued.length === 2, 'message 2 queued on s-1');
      await flush();
      expect(t.queued[1]).toMatchObject({ sessionId: 's-1', entry: { type: 'user-message', reqId: 'req-2' } });
      return { p1, p2, out2 };
    }

    // Replaces N1 (a moved request whose own timer fired while it was
    // detached): that can't happen now, so this pins what happens instead.
    it('T3 (N1): a moved request\'s clock stands still while the swap moves it, then runs on with what it had left', async () => {
      const { t, openNew } = await setupHeldOpen();
      const { p1, out2 } = await restartWithQueuedAfter(t, 200); // req-1 has used 200 when req-2 starts
      await vi.advanceTimersByTimeAsync(300); // req-2 has used 300 of its 1_000
      await t.endSegment('s-1', 'conv-1', 'req-1'); // not folded: req-2 moves
      await waitFor(() => t.opens.length === 2, 'the restart opening'); // held at the gate
      await vi.advanceTimersByTimeAsync(1_100); // past req-2's whole limit while it is detached
      expect(out2).toEqual([]);
      expect(t.turnErrors).toEqual([]);
      openNew();
      await waitFor(() => t.queued.length === 4, 'the note and the moved message');
      await flush();
      const fresh = t.opens[1]!.sessionId;
      expect(t.queued.slice(2).map((q) => [q.sessionId, q.entry.type, q.entry.reqId])).toEqual([
        [fresh, 'host-note', 'req-1'], [fresh, 'user-message', 'req-2'],
      ]);
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
      expect(await p1).toEqual({ kind: 'complete', messages: [] });
      await vi.advanceTimersByTimeAsync(690); // 10 ms short of the 700 req-2 had left
      expect(out2).toEqual([]);
      await vi.advanceTimersByTimeAsync(20);
      await waitFor(() => out2.length === 1, 'req-2 timed out');
      expect(out2).toEqual([expect.objectContaining({ kind: 'terminated', reason: 'chat-run-timeout' })]);
      expect(t.turnErrors.map((e) => [e.reqId, e.reason])).toEqual([['req-2', 'chat-run-timeout']]);
      // No turn timer or mid-turn rotation interval left for req-2 (the old
      // N1's leak check): the one timer left is the idle reaper req-1's turn
      // end armed for the warm sandbox.
      expect(vi.getTimerCount()).toBe(1);
    });

    it('T4: a request folded into the held segment is not timed out by a long open: it ends with the continuation', async () => {
      const { t, openNew } = await setupHeldOpen();
      const { p1, p2, out2 } = await restartWithQueuedAfter(t);
      await t.endSegment('s-1', 'conv-1', 'req-1', ['req-2']); // the runner answered req-2 in this segment
      await waitFor(() => t.opens.length === 2, 'the restart opening');
      await vi.advanceTimersByTimeAsync(1_100); // past req-2's whole limit
      expect(out2).toEqual([]);
      expect(t.turnErrors).toEqual([]);
      openNew();
      await waitFor(() => t.notes().length === 1, 'the note');
      await flush();
      await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-1', 'assistant');
      expect(await p1).toEqual({ kind: 'complete', messages: [] });
      expect(await p2).toEqual({ kind: 'complete', messages: [] });
      expect(t.turnErrors).toEqual([]);
    });

    it('G1: a restart open that fails after outliving the limit reports the failure; the moved request ends at once; nothing times out later', async () => {
      const { t, openNew } = await setupHeldOpen({ openSessionThrowsOn: 2 });
      const { p1, p2 } = await restartWithQueuedAfter(t);
      await t.endSegment('s-1', 'conv-1', 'req-1'); // not folded: req-2 moves
      await waitFor(() => t.opens.length === 2, 'the restart opening');
      await vi.advanceTimersByTimeAsync(1_100); // past both requests' whole limits
      openNew(); // ...and then the open fails
      expect(await p1).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });
      expect(await p2).toMatchObject({ kind: 'terminated', reason: 'sandbox-terminated' });
      await vi.advanceTimersByTimeAsync(5_000); // well past every limit
      expect(t.turnErrors.filter((e) => e.reason === 'chat-run-timeout')).toEqual([]);
      expect(t.turnErrors.filter((e) => e.reqId === 'req-2')).toHaveLength(1);
      // One turn-error for the restarting request too, never a second.
      expect(t.turnErrors.filter((e) => e.reqId === 'req-1')).toHaveLength(1);
      expect(t.row('conv-1').serviceSet).toBeNull();
    });

    // A detached wait has no turn timer now, so only the swap can end it: a
    // swap that throws part-way must still end every wait it didn't move,
    // at once and once. Each throw is a failure whose log line throws too
    // (`throwOnLog`), as in "a restart that throws still ends every detached
    // request exactly once".
    it('S1: a swap whose rebind throws still ends the request it was moving, at once and once', async () => {
      let acted = false;
      const t = await setup({
        chatTimeoutMs: 1_000,
        throwOnLog: 'conversation_bind_failed_restart',
        // R19 (req-1 onto the new sandbox) fails, so its failure is logged.
        onBind: (i) => {
          if (acted || i.reqId !== 'req-1' || i.sessionId === 's-1') return;
          acted = true;
          throw new Error('connection reset');
        },
      });
      const { p1, out2 } = await restartWithQueuedAfter(t);
      const thrown = p1.then(() => null, (err: unknown) => err);
      await t.endSegment('s-1', 'conv-1', 'req-1'); // not folded: req-2 is detached, to move
      expect(await thrown).toBeInstanceOf(Error);
      // At once: the clock hasn't moved, so no limit ended it.
      await waitFor(() => out2.length === 1, 'req-2 ended');
      expect(out2).toEqual([expect.objectContaining({ kind: 'terminated', reason: 'sandbox-terminated' })]);
      await vi.advanceTimersByTimeAsync(10_000); // well past every limit
      expect(t.turnErrors.filter((e) => e.reqId === 'req-2')).toEqual([{ reqId: 'req-2', reason: 'sandbox-terminated' }]);
      expect(t.turnErrors.filter((e) => e.reason === 'chat-run-timeout')).toEqual([]);
      expect(t.row('conv-1').serviceSet).toBeNull();
    });

    it('S2: a swap that throws while moving requests still ends each one at once, and once', async () => {
      const t = await setup({
        chatTimeoutMs: 1_000,
        throwOnLog: 'service_restart_move_failed',
        // req-2's message can't be queued on the new sandbox, so that is logged.
        onQueueWork: (q) => {
          if (q.entry.type === 'user-message' && q.entry.reqId === 'req-2' && q.sessionId !== 's-1') {
            throw new Error('inbox write failed');
          }
        },
      });
      const { p1, out2 } = await restartWithQueuedAfter(t);
      const out3 = track(t.invoke('placeholder', 'conv-1', 'req-3'));
      await waitFor(() => t.queued.length === 3, 'message 3 queued on s-1');
      await flush();
      const thrown = p1.then(() => null, (err: unknown) => err);
      await t.endSegment('s-1', 'conv-1', 'req-1'); // neither folded: both move, req-2 first
      expect(await thrown).toBeInstanceOf(Error);
      // At once: req-3, never re-attached, as its old sandbox's close would
      // have ended it; req-2 by its failed queueing, not later by its timer.
      await waitFor(() => out2.length === 1 && out3.length === 1, 'both moved requests ended');
      expect(out2).toEqual([expect.objectContaining({ kind: 'terminated', reason: 'queue-work-failed' })]);
      expect(out3).toEqual([expect.objectContaining({ kind: 'terminated', reason: 'sandbox-terminated' })]);
      await vi.advanceTimersByTimeAsync(10_000); // well past every limit
      expect(t.turnErrors.filter((e) => e.reqId === 'req-2')).toEqual([{ reqId: 'req-2', reason: 'queue-work-failed' }]);
      expect(t.turnErrors.filter((e) => e.reqId === 'req-3')).toEqual([{ reqId: 'req-3', reason: 'sandbox-terminated' }]);
      expect(t.turnErrors.filter((e) => e.reason === 'chat-run-timeout')).toEqual([]);
      // TASK-1265 — the throw came after the note was queued (moving requests onto the new sandbox): the set stays.
      expect(t.row('conv-1').serviceSet).toBe('e2e');
    });
  });

  // TASK-1226 — the swap binds the row twice, late: R19 (the restarting
  // request, onto the new sandbox) and N2 (the last moved request). A newer
  // request can bind its own sandbox before either lands; taking the row back
  // from it would orphan that sandbox.
  describe('TASK-1226: the swap never takes the row from a newer request', () => {
    const isRestartRebind = (i: BindInput): boolean => i.reqId === 'req-1' && i.sessionId !== 's-1';
    const keptNewer = (t: Awaited<ReturnType<typeof setup>>, site: string): boolean =>
      t.logs.some((l) => l.includes('conversation_bind_kept_newer') && l.includes(site));

    it('the swap\'s rebind keeps a newer binding that landed first', async () => {
      let acted = false;
      const t = await setup({
        onBind: (i, r) => {
          if (acted || !isRestartRebind(i)) return;
          acted = true;
          r.activeSessionId = 's-newer';
          r.activeReqId = 'req-9';
        },
      });
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.notes().length === 1, 'the host note');
      const fresh = t.opens[1]!.sessionId;
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
      expect(await p1).toEqual({ kind: 'complete', messages: [] });

      expect(t.row('conv-1')).toMatchObject({ activeSessionId: 's-newer', activeReqId: 'req-9' });
      expect(keptNewer(t, 'restart-rebind')).toBe(true);
      expect(t.turnErrors).toEqual([]);
    });

    // An unbound row at N2 means a stale writer bound the OLD session after
    // R19 and the old session's terminate cleared it: that newer request is
    // opening its own sandbox and must get the row, so N2 is strict.
    for (const [label, newer] of [
      ['a newer session', { activeSessionId: 's-newer', activeReqId: 'req-9' }],
      ['a row a newer request is about to take', { activeSessionId: null, activeReqId: null }],
    ] as const) {
      it(`the moved-request bind keeps a newer binding that landed during the open (${label})`, async () => {
        let release!: () => void;
        const t = await setup({ openGate: { on: 2, until: new Promise<void>((r) => { release = r; }) } });
        const { p1, p2, out1, out2 } = await restartWithQueued(t);
        await t.endSegment('s-1', 'conv-1', 'req-1');
        await waitFor(() => t.opens.length === 2, 'the restart opening');
        const fresh = t.opens[1]!.sessionId;
        Object.assign(t.row('conv-1'), newer);
        release();
        await waitFor(() => t.queued.length === 4, 'the note and the moved message');
        await waitFor(() => t.binds.some((b) => b.reqId === 'req-2' && b.sessionId === fresh), 'the moved-request bind');
        await flush();

        expect(t.row('conv-1')).toMatchObject(newer);
        expect(keptNewer(t, 'restart-moved')).toBe(true);
        // Both requests still finish on the new sandbox.
        await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
        await t.emitTurnEnd(fresh, 'conv-1', 'req-2', 'assistant');
        await Promise.all([p1, p2]);
        await flush();
        expect(out1).toEqual([{ kind: 'complete', messages: [] }]);
        expect(out2).toEqual([{ kind: 'complete', messages: [] }]);
        expect(t.turnErrors).toEqual([]);
      });
    }

    it('the swap\'s binds name the session they expect', async () => {
      const t = await setup();
      const { p1, p2 } = await restartWithQueued(t);
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 4, 'the note and the moved message');
      const fresh = t.opens[1]!.sessionId;
      await waitFor(() => t.binds.some((b) => b.reqId === 'req-2' && b.sessionId === fresh), 'the moved-request bind');

      // R19 over the old session; N2 over the new one, which R19 just bound.
      expect(t.binds.filter((b) => b.sessionId === fresh)).toEqual([
        expect.objectContaining({ conversationId: 'conv-1', reqId: 'req-1', expectedSessionId: 's-1' }),
        expect.objectContaining({ conversationId: 'conv-1', reqId: 'req-2', expectedSessionId: fresh }),
      ]);
      expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-2' });
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
      await t.emitTurnEnd(fresh, 'conv-1', 'req-2', 'assistant');
      await Promise.all([p1, p2]);
    });

    it('the swap\'s rebind takes an unbound row (guard: the unbound-row try)', async () => {
      // The old sandbox's row was cleared (its pod died) just before R19 lands.
      let acted = false;
      const t = await setup({
        onBind: (i, r) => {
          if (acted || !isRestartRebind(i)) return;
          acted = true;
          r.activeSessionId = null;
          r.activeReqId = null;
        },
      });
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.notes().length === 1, 'the host note');
      const fresh = t.opens[1]!.sessionId;

      expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-1' });
      expect(keptNewer(t, 'restart-rebind')).toBe(false);
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
      expect(await p1).toEqual({ kind: 'complete', messages: [] });
      expect(t.turnErrors).toEqual([]);
    });

    /**
     * The rebind (R19) fails for a reason other than a newer binding: a DB
     * blip. `times` (default 1) is how many of the restarting request's binds
     * fail, so 2 fails R19 and its retry after the old session's terminate
     * (TASK-1258), and N2 is left to bind a moved request, or, with none
     * moved, R19's second chance after the note (TASK-1272); 3 fails that
     * second chance too. `landed`: each failed write
     * lands all the same, and only the call fails (the bus timed it out and
     * the UPDATE committed later, or the connection reset after the commit).
     */
    const failRebind = (opts: { landed?: boolean; times?: number } = {}) => {
      let failures = 0;
      return (i: BindInput, r: Row): void => {
        if (failures >= (opts.times ?? 1) || !isRestartRebind(i)) return;
        failures += 1;
        if (opts.landed === true) Object.assign(r, { activeSessionId: i.sessionId, activeReqId: i.reqId });
        throw new Error('connection reset');
      };
    };
    /** R19's own failure line: at warn, and not N2's (which names the moved request). */
    const rebindFailureWarned = (t: Awaited<ReturnType<typeof setup>>): boolean =>
      t.logs.some((l) => {
        const e = JSON.parse(l) as { level?: string; msg?: string; movedReqId?: string };
        return e.level === 'warn' && e.msg === 'conversation_bind_failed_restart' && e.movedReqId === undefined;
      });

    // A failed R19 that never wrote leaves the row on the old session, and the
    // old session's terminate then clears it. Its retry after that terminate
    // (TASK-1258) fails too here, so N2 is the only bind left, and binds the
    // way R19 would have (over the old session, or an unbound row), not
    // strictly over the new session R19 never wrote: left unbound, the moved
    // request runs off the row, so the idle reaper (it reads only the row)
    // can reap it mid-turn, and Stop and a stream reconnect can't find it.
    it('the moved-request bind after a failed rebind binds as the rebind would have', async () => {
      const t = await setup({ onBind: failRebind({ times: 2 }) });
      const { p1, p2, out1, out2 } = await restartWithQueued(t);
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 4, 'the note and the moved message');
      const fresh = t.opens[1]!.sessionId;
      await waitFor(() => t.binds.some((b) => b.reqId === 'req-2' && b.sessionId === fresh), 'the moved-request bind');
      await flush();

      expect(rebindFailureWarned(t)).toBe(true);
      expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-2' });
      expect(keptNewer(t, 'restart-moved')).toBe(false);

      // The restarting request ends; the moved one still owns the row, so Stop reaches it.
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
      await p1;
      const stop = await t.h.bus.call<unknown, { interrupted: boolean }>(
        'agent:interrupt', makeAgentContext({ sessionId: 'x', agentId: AGENT.id, userId: AGENT.ownerId }),
        { conversationId: 'conv-1', userId: AGENT.ownerId },
      );
      expect(stop.interrupted).toBe(true);
      expect(t.queued.at(-1)).toEqual({ sessionId: fresh, entry: { type: 'interrupt' } });
      await t.emitTurnEnd(fresh, 'conv-1', 'req-2', 'assistant');
      await p2;
      await flush();
      expect(out1).toEqual([{ kind: 'complete', messages: [] }]);
      expect(out2).toEqual([{ kind: 'complete', messages: [] }]);
      expect(t.turnErrors).toEqual([]);
    });

    // A failed R19 may still have written: the bus can time the call out
    // while its UPDATE commits later, and a connection can reset after the
    // commit. Then the row names the new session with the restarting request,
    // R19's own write, not a newer binding, and N2 must take it. Left on
    // req-1, the row loses its request at req-1's turn end while the moved
    // req-2 still runs there, so Stop misses req-2 and the idle reaper can
    // reap it mid-turn.
    it('the moved-request bind after a failed rebind whose write landed still binds the moved request', async () => {
      const t = await setup({ onBind: failRebind({ landed: true, times: 2 }) });
      const { p1, p2, out1, out2 } = await restartWithQueued(t);
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 4, 'the note and the moved message');
      const fresh = t.opens[1]!.sessionId;
      await waitFor(() => t.binds.some((b) => b.reqId === 'req-2' && b.sessionId === fresh), 'the moved-request bind');
      await flush();

      expect(rebindFailureWarned(t)).toBe(true);
      expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-2' });
      expect(keptNewer(t, 'restart-moved')).toBe(false);

      // req-1's turn end clears req-1 only: the moved req-2 keeps the row, so Stop reaches it.
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
      await p1;
      expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-2' });
      const stop = await t.h.bus.call<unknown, { interrupted: boolean }>(
        'agent:interrupt', makeAgentContext({ sessionId: 'x', agentId: AGENT.id, userId: AGENT.ownerId }),
        { conversationId: 'conv-1', userId: AGENT.ownerId },
      );
      expect(stop.interrupted).toBe(true);
      expect(t.queued.at(-1)).toEqual({ sessionId: fresh, entry: { type: 'interrupt' } });
      await t.emitTurnEnd(fresh, 'conv-1', 'req-2', 'assistant');
      await p2;
      await flush();
      expect(out1).toEqual([{ kind: 'complete', messages: [] }]);
      expect(out2).toEqual([{ kind: 'complete', messages: [] }]);
      expect(t.turnErrors).toEqual([]);
    });

    // The order matters: R19's write that commits WHILE N2 runs (its first
    // compare-and-set conflicted on a just-cleared row, its unbound-row try
    // timed out with the UPDATE in flight) is still taken, because N2 tries
    // the new session last. Tried first, it would see the unbound row, and the
    // old-session and unbound tries would then conflict with the late write.
    it('(order) a failed rebind whose write commits during the moved-request bind is still taken', async () => {
      let r19Calls = 0;
      let lateWrite: Partial<Row> | undefined;
      const t = await setup({
        onBind: (i, r) => {
          if (isRestartRebind(i)) {
            r19Calls += 1;
            if (r19Calls === 1) {
              Object.assign(r, { activeSessionId: null, activeReqId: null });
              return;
            }
            if (r19Calls === 2) {
              lateWrite = { activeSessionId: i.sessionId, activeReqId: i.reqId };
              throw new Error('timed out with the write still in flight');
            }
            // R19's retry after the terminate (TASK-1258) fails before
            // writing, so the late write lands during N2, not during it.
            if (r19Calls === 3) throw new Error('connection reset');
            return;
          }
          if (i.reqId === 'req-2' && i.sessionId !== 's-1' && i.expectedSessionId === null && lateWrite !== undefined) {
            Object.assign(r, lateWrite);
            lateWrite = undefined;
          }
        },
      });
      const { p1, p2 } = await restartWithQueued(t);
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 4, 'the note and the moved message');
      const fresh = t.opens[1]!.sessionId;
      await waitFor(() => t.binds.some((b) => b.reqId === 'req-2' && b.sessionId === fresh), 'the moved-request bind');
      await flush();

      expect(rebindFailureWarned(t)).toBe(true);
      expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-2' });
      expect(keptNewer(t, 'restart-moved')).toBe(false);
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
      await t.emitTurnEnd(fresh, 'conv-1', 'req-2', 'assistant');
      await Promise.all([p1, p2]);
    });

    it('(guard) after a failed rebind, the moved-request bind still keeps a newer binding', async () => {
      let release!: () => void;
      const t = await setup({
        onBind: failRebind({ times: 2 }),
        openGate: { on: 2, until: new Promise<void>((r) => { release = r; }) },
      });
      const { p1, p2, out1, out2 } = await restartWithQueued(t);
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.opens.length === 2, 'the restart opening');
      const fresh = t.opens[1]!.sessionId;
      // A newer request bound its own sandbox while the restart's opened.
      Object.assign(t.row('conv-1'), { activeSessionId: 's-newer', activeReqId: 'req-9' });
      release();
      await waitFor(() => t.queued.length === 4, 'the note and the moved message');
      await waitFor(() => t.binds.some((b) => b.reqId === 'req-2' && b.sessionId === fresh), 'the moved-request bind');
      await flush();

      expect(rebindFailureWarned(t)).toBe(true);
      expect(t.row('conv-1')).toMatchObject({ activeSessionId: 's-newer', activeReqId: 'req-9' });
      expect(keptNewer(t, 'restart-moved')).toBe(true);
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
      await t.emitTurnEnd(fresh, 'conv-1', 'req-2', 'assistant');
      await Promise.all([p1, p2]);
      await flush();
      expect(out1).toEqual([{ kind: 'complete', messages: [] }]);
      expect(out2).toEqual([{ kind: 'complete', messages: [] }]);
      expect(t.turnErrors).toEqual([]);
    });

    // TASK-1258 — R19 fails without writing (a DB blip) and nothing moves, so
    // N2 never runs. The row still names the old session, whose terminate
    // clears it, and the restarting request's continuation runs in the new
    // sandbox off the row: the idle reaper (it reads only the row) can reap
    // it mid-turn, and Stop and a stream reconnect can't find it. R19 is
    // tried once more after that terminate.
    describe('TASK-1258: a failed rebind is tried again after the old session\'s terminate', () => {
      const restartAlone = async (t: Awaited<ReturnType<typeof setup>>) => {
        const p1 = t.invoke('s-1', 'conv-1', 'req-1');
        await waitFor(() => t.queued.length === 1, 'turn 1');
        expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
        await t.endSegment('s-1', 'conv-1', 'req-1');
        await waitFor(() => t.notes().length === 1, 'the host note');
        await flush();
        return { p1, fresh: t.opens[1]!.sessionId };
      };
      /** The restarting request's binds onto a new sandbox, in call order. */
      const rebinds = (t: Awaited<ReturnType<typeof setup>>): BindInput[] => t.binds.filter(isRestartRebind);

      it('with nothing moved, the restarting request still owns the row, so Stop reaches it', async () => {
        const t = await setup({ onBind: failRebind() });
        const { p1, fresh } = await restartAlone(t);

        expect(rebindFailureWarned(t)).toBe(true);
        expect(t.terminated).toContain('s-1');
        expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-1' });
        const stop = await t.h.bus.call<unknown, { interrupted: boolean }>(
          'agent:interrupt', makeAgentContext({ sessionId: 'x', agentId: AGENT.id, userId: AGENT.ownerId }),
          { conversationId: 'conv-1', userId: AGENT.ownerId },
        );
        expect(stop.interrupted).toBe(true);
        expect(t.queued.at(-1)).toEqual({ sessionId: fresh, entry: { type: 'interrupt' } });
        await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
        expect(await p1).toEqual({ kind: 'complete', messages: [] });
        expect(t.turnErrors).toEqual([]);
      });

      it('the retry runs after the old session\'s terminate, over the old session, then an unbound row', async () => {
        const t = await setup({ onBind: failRebind() });
        const { p1, fresh } = await restartAlone(t);

        const [r19, ...retry] = rebinds(t);
        expect(r19).toMatchObject({ sessionId: fresh, expectedSessionId: 's-1' });
        // The terminate cleared the row, so the old-session try conflicts and
        // the unbound-row try writes.
        expect(retry.map((b) => b.expectedSessionId)).toEqual(['s-1', null]);
        expect(retry.every((b) => b.sessionId === fresh && b.conversationId === 'conv-1')).toBe(true);
        await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
        await p1;
      });

      it('a failed rebind whose write landed is left as it is by the retry', async () => {
        const t = await setup({ onBind: failRebind({ landed: true }) });
        const { p1, fresh } = await restartAlone(t);

        expect(rebindFailureWarned(t)).toBe(true);
        // The retry ran (old session, then unbound row; both conflict with
        // R19's landed write) and never tried over the new session.
        expect(rebinds(t).map((b) => b.expectedSessionId)).toEqual(['s-1', 's-1', null]);
        expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-1' });
        await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
        expect(await p1).toEqual({ kind: 'complete', messages: [] });
      });

      // R19's write lands but its call fails, and during the close a POST
      // reads the new session and binds its own request there (channel-web
      // binds at POST). The retry can't tell that row from R19's own write,
      // so it leaves it: taking it back would hide the newer request from
      // Stop and a stream reconnect until it routes in after the open.
      it('(guard) the retry leaves a newer request bound on the new session', async () => {
        let acted = false;
        const t = await setup({
          onBind: (i, r) => {
            if (acted || !isRestartRebind(i)) return;
            acted = true;
            Object.assign(r, { activeSessionId: i.sessionId, activeReqId: 'req-P' });
            throw new Error('connection reset');
          },
        });
        const { p1, fresh } = await restartAlone(t);

        expect(rebindFailureWarned(t)).toBe(true);
        expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-P' });
        expect(keptNewer(t, 'restart-rebind')).toBe(true); // the retry ran, and kept it
        await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
        expect(await p1).toEqual({ kind: 'complete', messages: [] });
      });

      // The old session's terminate fails, so the row still names it: the
      // retry's old-session try takes it.
      it('after a failed terminate, the retry takes the row over the old session', async () => {
        const t = await setup({ onBind: failRebind(), terminateFailsFor: 's-1' });
        const { p1, fresh } = await restartAlone(t);

        expect(rebindFailureWarned(t)).toBe(true);
        expect(t.logs.some((l) => l.includes('service_restart_terminate_failed'))).toBe(true);
        expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-1' });
        await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
        expect(await p1).toEqual({ kind: 'complete', messages: [] });
      });

      it('(guard) the retry keeps a newer binding', async () => {
        // R19 fails, and a newer request binds its own sandbox before the
        // old session's terminate (which then leaves its row alone).
        let acted = false;
        const t = await setup({
          onBind: (i, r) => {
            if (acted || !isRestartRebind(i)) return;
            acted = true;
            Object.assign(r, { activeSessionId: 's-newer', activeReqId: 'req-9' });
            throw new Error('connection reset');
          },
        });
        const { p1, fresh } = await restartAlone(t);

        expect(rebindFailureWarned(t)).toBe(true);
        expect(t.row('conv-1')).toMatchObject({ activeSessionId: 's-newer', activeReqId: 'req-9' });
        expect(keptNewer(t, 'restart-rebind')).toBe(true);
        // The restarting request still finishes in the new sandbox.
        await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
        expect(await p1).toEqual({ kind: 'complete', messages: [] });
        expect(t.turnErrors).toEqual([]);
      });

      // TASK-1272 — an outage that outlasts the old sandbox's close fails the
      // retry too. With nothing moved, N2 never runs, so the swap gives the
      // restarting request one more chance once the new sandbox has its note,
      // over the same rows the retry would take (old session, unbound row).
      describe('TASK-1272: a second chance once the note is queued, when the retry failed too', () => {
        /** Every `conversation_bind_failed_restart` warn, in order. */
        const bindWarns = (t: Awaited<ReturnType<typeof setup>>) => t.logs
          .map((l) => JSON.parse(l) as { level?: string; msg?: string; retry?: boolean; afterNote?: boolean; movedReqId?: string })
          .filter((e) => e.level === 'warn' && e.msg === 'conversation_bind_failed_restart');

        it('binds the restarting request after its note, so Stop reaches it', async () => {
          const t = await setup({ onBind: failRebind({ times: 2 }) });
          const { p1, fresh } = await restartAlone(t);

          expect(bindWarns(t).map((e) => e.retry)).toEqual([undefined, true]);
          // R19, the retry (failed at its first try), then the second chance:
          // old session (cleared by the terminate, so it conflicts), then unbound.
          expect(rebinds(t).map((b) => b.expectedSessionId)).toEqual(['s-1', 's-1', 's-1', null]);
          expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-1' });
          const stop = await t.h.bus.call<unknown, { interrupted: boolean }>(
            'agent:interrupt', makeAgentContext({ sessionId: 'x', agentId: AGENT.id, userId: AGENT.ownerId }),
            { conversationId: 'conv-1', userId: AGENT.ownerId },
          );
          expect(stop.interrupted).toBe(true);
          expect(t.queued.at(-1)).toEqual({ sessionId: fresh, entry: { type: 'interrupt' } });
          await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
          expect(await p1).toEqual({ kind: 'complete', messages: [] });
          expect(t.turnErrors).toEqual([]);
        });

        it('runs only after the note is queued', async () => {
          let release!: () => void;
          const t = await setup({
            onBind: failRebind({ times: 2 }),
            noteGate: new Promise<void>((r) => { release = r; }),
          });
          const p1 = t.invoke('s-1', 'conv-1', 'req-1');
          await waitFor(() => t.queued.length === 1, 'turn 1');
          expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
          await t.endSegment('s-1', 'conv-1', 'req-1');
          await waitFor(() => t.opens.length === 2, 'the restart opening');
          await flush();
          // R19 and its retry only: the note is held, so no second chance yet.
          expect(rebinds(t)).toHaveLength(2);
          expect(t.row('conv-1')).toMatchObject({ activeSessionId: null, activeReqId: null });
          release();
          await waitFor(() => t.notes().length === 1, 'the host note');
          await flush();
          const fresh = t.opens[1]!.sessionId;
          expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-1' });
          await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
          expect(await p1).toEqual({ kind: 'complete', messages: [] });
        });

        it('takes the row over the old session when its terminate failed', async () => {
          const t = await setup({ onBind: failRebind({ times: 2 }), terminateFailsFor: 's-1' });
          const { p1, fresh } = await restartAlone(t);

          expect(t.logs.some((l) => l.includes('service_restart_terminate_failed'))).toBe(true);
          expect(rebinds(t).map((b) => b.expectedSessionId)).toEqual(['s-1', 's-1', 's-1']);
          expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-1' });
          await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
          expect(await p1).toEqual({ kind: 'complete', messages: [] });
        });

        // R19's write landed (only the call failed), and the retry's first try
        // failed the same way. The row names the new session with the
        // restarting request; a new-session row may also be a newer POST that
        // read it, so the second chance never tries over the new session.
        it('(guard) never tries over the new session, so a landed write stays as it is', async () => {
          const t = await setup({ onBind: failRebind({ landed: true, times: 2 }) });
          const { p1, fresh } = await restartAlone(t);

          expect(rebinds(t).map((b) => b.expectedSessionId)).toEqual(['s-1', 's-1', 's-1', null]);
          expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-1' });
          expect(keptNewer(t, 'restart-rebind')).toBe(true);
          await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
          expect(await p1).toEqual({ kind: 'complete', messages: [] });
        });

        it('(guard) keeps a newer binding that landed during the open', async () => {
          let release!: () => void;
          const t = await setup({
            onBind: failRebind({ times: 2 }),
            openGate: { on: 2, until: new Promise<void>((r) => { release = r; }) },
          });
          const p1 = t.invoke('s-1', 'conv-1', 'req-1');
          await waitFor(() => t.queued.length === 1, 'turn 1');
          expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
          await t.endSegment('s-1', 'conv-1', 'req-1');
          await waitFor(() => t.opens.length === 2, 'the restart opening');
          // A newer request bound its own sandbox while the restart's opened.
          Object.assign(t.row('conv-1'), { activeSessionId: 's-newer', activeReqId: 'req-9' });
          release();
          await waitFor(() => t.notes().length === 1, 'the host note');
          await flush();
          const fresh = t.opens[1]!.sessionId;

          expect(rebinds(t)).toHaveLength(4);
          expect(t.row('conv-1')).toMatchObject({ activeSessionId: 's-newer', activeReqId: 'req-9' });
          expect(keptNewer(t, 'restart-rebind')).toBe(true);
          await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
          expect(await p1).toEqual({ kind: 'complete', messages: [] });
          expect(t.turnErrors).toEqual([]);
        });

        // A request queued for the move whose queueing failed did not move: the
        // restarting request is still the only one running in the new sandbox.
        it('runs when the only request to move failed to queue', async () => {
          const t = await setup({
            onBind: failRebind({ times: 2 }),
            onQueueWork: (q) => {
              if (q.entry.type === 'user-message' && q.entry.reqId === 'req-2' && q.sessionId !== 's-1') {
                throw new Error('inbox write failed');
              }
            },
          });
          const { p1, p2, out2 } = await restartWithQueued(t);
          await t.endSegment('s-1', 'conv-1', 'req-1');
          await waitFor(() => out2.length === 1, 'req-2 ended');
          await flush();
          const fresh = t.opens[1]!.sessionId;

          expect(out2).toEqual([expect.objectContaining({ kind: 'terminated', reason: 'queue-work-failed' })]);
          expect(t.binds.some((b) => b.reqId === 'req-2' && b.sessionId === fresh)).toBe(false);
          expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-1' });
          await p2.catch(() => undefined);
          await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
          expect(await p1).toEqual({ kind: 'complete', messages: [] });
        });

        it('(guard) not when a request moved: N2 binds it instead', async () => {
          const t = await setup({ onBind: failRebind({ times: 2 }) });
          const { p1, p2 } = await restartWithQueued(t);
          await t.endSegment('s-1', 'conv-1', 'req-1');
          await waitFor(() => t.queued.length === 4, 'the note and the moved message');
          const fresh = t.opens[1]!.sessionId;
          await waitFor(() => t.binds.some((b) => b.reqId === 'req-2' && b.sessionId === fresh), 'the moved-request bind');
          await flush();

          expect(rebinds(t)).toHaveLength(2);
          expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-2' });
          await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
          await t.emitTurnEnd(fresh, 'conv-1', 'req-2', 'assistant');
          await Promise.all([p1, p2]);
        });

        it('(guard) not when the retry bound', async () => {
          const t = await setup({ onBind: failRebind() });
          const { p1, fresh } = await restartAlone(t);

          expect(rebinds(t).map((b) => b.expectedSessionId)).toEqual(['s-1', 's-1', null]);
          await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
          await p1;
        });

        it('a second chance that fails too is logged, and the turn still finishes in the new sandbox', async () => {
          const t = await setup({ onBind: failRebind({ times: 3 }) });
          const { p1, fresh } = await restartAlone(t);

          expect(bindWarns(t).map((e) => [e.retry, e.afterNote])).toEqual([
            [undefined, undefined], [true, undefined], [true, true],
          ]);
          expect(t.row('conv-1')).toMatchObject({ activeSessionId: null, activeReqId: null });
          await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
          expect(await p1).toEqual({ kind: 'complete', messages: [] });
          expect(t.turnErrors).toEqual([]);
        });
      });

      // A retry that bound is R19 bound, late: N2 is strict over the new
      // session again. A stale writer (a message just joining the old session) that
      // binds the old session after the terminate is newer, and keeps the row.
      it('(guard) a retry that bound makes the moved-request bind strict again', async () => {
        let release!: () => void;
        const t = await setup({
          onBind: failRebind(),
          openGate: { on: 2, until: new Promise<void>((r) => { release = r; }) },
        });
        const { p1, p2 } = await restartWithQueued(t);
        await t.endSegment('s-1', 'conv-1', 'req-1');
        await waitFor(() => t.opens.length === 2, 'the restart opening');
        const fresh = t.opens[1]!.sessionId;
        expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-1' });
        Object.assign(t.row('conv-1'), { activeSessionId: 's-1', activeReqId: 'req-9' });
        release();
        await waitFor(() => t.queued.length === 4, 'the note and the moved message');
        await waitFor(() => t.binds.some((b) => b.reqId === 'req-2' && b.sessionId === fresh), 'the moved-request bind');
        await flush();

        expect(t.binds.filter((b) => b.reqId === 'req-2' && b.sessionId === fresh).map((b) => b.expectedSessionId))
          .toEqual([fresh]);
        expect(t.row('conv-1')).toMatchObject({ activeSessionId: 's-1', activeReqId: 'req-9' });
        expect(keptNewer(t, 'restart-moved')).toBe(true);
        await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
        await t.emitTurnEnd(fresh, 'conv-1', 'req-2', 'assistant');
        await Promise.all([p1, p2]);
      });

      it('(guard) a rebind that worked is not tried again', async () => {
        const t = await setup();
        const { p1, fresh } = await restartAlone(t);

        expect(rebinds(t)).toEqual([expect.objectContaining({ sessionId: fresh, expectedSessionId: 's-1' })]);
        expect(t.row('conv-1')).toMatchObject({ activeSessionId: fresh, activeReqId: 'req-1' });
        await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
        await p1;
      });
    });
  });

  // TASK-1224 — a request the runner folded into the held segment was named
  // only on that segment's turn-ends, which no caller sees, and the
  // continuation's runner never saw it. The hold's answer names it on the
  // continuation's turn-end instead, so its caller (web stream, Slack reply,
  // activity line) ends with the restarting turn.
  describe('TASK-1224: a request folded into the held segment ends with the continuation', () => {
    it('a folded request with no waiter is named too', async () => {
      // A decision continuation folded into the segment has a stream, but no waiter here.
      const t = await setup();
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.endSegment('s-1', 'conv-1', 'req-1', ['cont-1']);
      await waitFor(() => t.notes().length === 1, 'the note');
      const fresh = t.opens[1]!.sessionId;
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
      expect(await p1).toEqual({ kind: 'complete', messages: [] });
      expect(t.turnEnds).toEqual([{ reqId: 'req-1', sessionId: fresh, foldedReqIds: ['cont-1'] }]);
    });

    // The continuation's closing turn-ends come tool, then assistant, and the
    // first one already ends the invoke (any turn-end naming it settles its
    // waiter), so it always names the folded requests. The second names them
    // too if it arrives before the invoke's cleanup runs, and nothing orders
    // the two; either is harmless, since callers end a request on the first
    // turn-end naming it, whatever its role, and ending it again is a no-op.
    // So this pins only: the first closing turn-end names them, and once the
    // invoke is over (awaited, plus a tick for its cleanup) a turn-end names
    // nothing, so the entry doesn't outlive the request.
    it('the first closing turn-end carries the folded ids, and none outlive the invoke; a moved request is not named', async () => {
      const t = await setup();
      const { p1, p2, out1, out2 } = await restartWithQueued(t);
      const p3 = t.invoke('placeholder', 'conv-1', 'req-3');
      await waitFor(() => t.queued.length === 3, 'message 3 queued on s-1');
      const out3 = track(p3);
      await t.endSegment('s-1', 'conv-1', 'req-1', ['req-3']); // req-3 folded, req-2 moved
      await waitFor(() => t.queued.length === 5, 'the note and the moved message');
      const fresh = t.opens[1]!.sessionId;

      // The moved request ends in the new sandbox while req-1's continuation
      // still runs there: the answer is keyed on the request too, so it names nothing.
      await t.emitTurnEnd(fresh, 'conv-1', 'req-2', 'assistant');
      expect(await p2).toEqual({ kind: 'complete', messages: [] });
      expect(t.turnEnds).toEqual([{ reqId: 'req-2', sessionId: fresh }]);

      // The continuation's closing pair: the first names the folded request.
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'tool');
      expect(t.turnEnds.at(-1)).toEqual({ reqId: 'req-1', sessionId: fresh, foldedReqIds: ['req-3'] });
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant'); // may name it again: not pinned
      expect(await p1).toEqual({ kind: 'complete', messages: [] });
      await p3;
      await flush();

      // The invoke and its cleanup are over: a turn-end that arrives now names nothing folded.
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
      expect(t.turnEnds.at(-1)).toEqual({ reqId: 'req-1', sessionId: fresh });
      // req-3's callers heard it end at least once; req-2 was never named as folded.
      expect(t.turnEnds.filter((e) => e.foldedReqIds?.includes('req-3')).length).toBeGreaterThanOrEqual(1);
      expect(t.turnEnds.some((e) => e.foldedReqIds?.includes('req-2'))).toBe(false);
      for (const out of [out1, out2, out3]) expect(out).toEqual([{ kind: 'complete', messages: [] }]);
      expect(t.turnErrors).toEqual([]);
    });

    it('(guard) a turn-end from another sandbox gets no ids', async () => {
      const t = await setup();
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.endSegment('s-1', 'conv-1', 'req-1', ['cont-1']);
      await waitFor(() => t.notes().length === 1, 'the note');
      const fresh = t.opens[1]!.sessionId;
      // The old sandbox names the restarting request again: the answer is keyed
      // on the host-stamped session, so it names nothing.
      await t.emitTurnEnd('s-1', 'conv-1', 'req-1', 'assistant');
      expect(t.turnEnds).toEqual([{ reqId: 'req-1', sessionId: 's-1' }]);
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
      await p1;
    });

    // The bus hands each hold subscriber the answer before it. Another owner
    // that answered first keeps its ids: the orchestrator appends to the list
    // rather than replacing it, so both owners' requests end with the turn.
    it('(guard) the answer adds to the ids an earlier owner named', async () => {
      const t = await setup();
      t.h.bus.subscribe<ChatTurnEndHoldPayload>(
        CHAT_TURN_END_HOLD_HOOK,
        'test/earlier-owner',
        async (_c, p) => (p.reqId === 'req-1' ? { ...p, foldedReqIds: [...(p.foldedReqIds ?? []), 'other-1'] } : undefined),
        { priority: -1 },
      );
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.endSegment('s-1', 'conv-1', 'req-1', ['cont-1']);
      await waitFor(() => t.notes().length === 1, 'the note');
      const fresh = t.opens[1]!.sessionId;
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
      expect(await p1).toEqual({ kind: 'complete', messages: [] });
      expect(t.turnEnds).toEqual([{ reqId: 'req-1', sessionId: fresh, foldedReqIds: ['other-1', 'cont-1'] }]);
    });
  });

  // TASK-1257 — a request folded into the held segment that has no agent:invoke
  // of its own (a decision continuation: a stream, no waiter) is named only on
  // the continuation's turn-end (TASK-1224). A continuation that fails sends
  // none, so the swap's finally gives it the restarting request's turn-error.
  // The folded ids are the runner's, and a turn-error's callers end a request
  // by its reqId alone, so only a continuation the host itself resumed
  // (`chat:resume`, @ax/decisions) in this conversation, for this agent, is
  // told. A continuation is resumed before the runner folds it in, as
  // @ax/decisions resumes one before it queues it.
  describe('TASK-1257: a folded request with no agent:invoke ends with a failed continuation', () => {
    it('a failed restart open: a folded decision continuation gets the same turn-error, without the detail', async () => {
      const t = await setup({ openSessionThrowsOn: 2 });
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.resume('conv-1', 'cont-1');
      await t.endSegment('s-1', 'conv-1', 'req-1', ['cont-1']);
      expect(await p1).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });
      await flush();
      expect(t.turnErrors).toEqual([
        { reqId: 'req-1', reason: 'dev-service-failed', detail: expect.stringContaining('mongo') },
        { reqId: 'cont-1', reason: 'dev-service-failed' },
      ]);
      expect(t.turnEnds).toEqual([]);
      expect(t.row('conv-1').serviceSet).toBeNull();
      // `reqId` is a reserved log field (the logger's own), so the line names the ended request apart.
      const logged = t.logs
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .find((l) => l.msg === 'chat_turn_error' && l.turnReqId === 'cont-1');
      expect(logged).toMatchObject({ reqId: 'req-1', reason: 'dev-service-failed' });
    });

    it("an outsider's continuation the runner reports failed: a folded wait is told once by its own path, a decision continuation once from here, a host code only", async () => {
      const RAW = "Error: mcpServers entry 'gmail' has invalid transport";
      const t = await setup();
      const p1 = t.invoke('s-1', 'conv-1', 'req-1', 'external');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' }, 'external')).ok).toBe(true);
      const p2 = t.invoke('placeholder', 'conv-1', 'req-2', 'external');
      await waitFor(() => t.queued.length === 2, 'message 2 queued on s-1');
      await t.resume('conv-1', 'cont-1');
      await t.endSegment('s-1', 'conv-1', 'req-1', ['req-2', 'cont-1']);
      await waitFor(() => t.notes().length === 1, 'the note');
      const fresh = t.opens[1]!.sessionId;
      // The new runner reports the turn failed in its own words (ipc-core's runner-reported chat:end).
      await t.h.bus.fire(
        'chat:end',
        makeAgentContext({
          sessionId: fresh, agentId: AGENT.id, userId: AGENT.ownerId, conversationId: 'conv-1',
          reqId: 'ipc-fresh', source: 'external',
        }),
        { outcome: { kind: 'terminated', reason: RAW } },
      );
      expect(await p1).toEqual({ kind: 'terminated', reason: 'runner-error' });
      expect(await p2).toEqual({ kind: 'terminated', reason: 'runner-error' });
      await flush();
      expect(t.turnErrors.filter((e) => e.reqId === 'req-2')).toEqual([{ reqId: 'req-2', reason: 'runner-error' }]);
      expect(t.turnErrors.filter((e) => e.reqId === 'cont-1')).toEqual([{ reqId: 'cont-1', reason: 'runner-error' }]);
      expect(JSON.stringify(t.turnErrors)).not.toMatch(/gmail|transport/i);
    });

    // A restart that THROWS (chat-run-error for the continuation) is 'a swap
    // whose rebind throws tells a folded decision continuation chat-run-error
    // once'. This one used the failed open's chat_turn_error line to throw
    // until TASK-1264 made that line unable to.
    it('TASK-1264: a failed open while the log sink is down still tells a folded decision continuation, once', async () => {
      const t = await setup({ openSessionThrowsOn: 2, throwOnLog: 'dev-service-failed' });
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.resume('conv-1', 'cont-1');
      await t.endSegment('s-1', 'conv-1', 'req-1', ['cont-1']);
      expect(await p1).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });
      await flush();
      expect(t.turnErrors.filter((e) => e.reqId === 'cont-1')).toEqual([{ reqId: 'cont-1', reason: 'dev-service-failed' }]);
      expect(t.row('conv-1').serviceSet).toBeNull();
    });

    it('(guard) a Stop of the continuation ends a folded decision continuation by its turn-end, with no turn-error', async () => {
      const t = await setup();
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.resume('conv-1', 'cont-1');
      await t.endSegment('s-1', 'conv-1', 'req-1', ['cont-1']);
      await waitFor(() => t.notes().length === 1, 'the note');
      const fresh = t.opens[1]!.sessionId;
      const stop = await t.h.bus.call<unknown, { interrupted: boolean }>(
        'agent:interrupt', makeAgentContext({ sessionId: 'x', agentId: AGENT.id, userId: AGENT.ownerId }),
        { conversationId: 'conv-1', userId: AGENT.ownerId },
      );
      expect(stop.interrupted).toBe(true);
      await waitFor(
        () => t.queued.some((q) => q.sessionId === fresh && q.entry.type === 'interrupt'),
        'the interrupt on the new sandbox',
      );
      // A stopped turn ends with ordinary turn-ends and no chat:end (run-runner's closeTurn).
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
      expect(await p1).toEqual({ kind: 'complete', messages: [] });
      await flush();
      expect(t.turnEnds).toEqual([{ reqId: 'req-1', sessionId: fresh, foldedReqIds: ['cont-1'] }]);
      expect(t.turnErrors).toEqual([]);
    });

    /** req-1 restarts on s-1 in conv-1, the runner folds `folded` into its held segment, and the new sandbox fails to open. */
    async function failedRestartFolding(
      t: Awaited<ReturnType<typeof setup>>,
      folded: string[],
      { sessionId = 's-1', reqId = 'req-1', conversationId = 'conv-1' } = {},
    ) {
      const before = t.queued.length;
      const p1 = t.invoke(sessionId, conversationId, reqId);
      await waitFor(() => t.queued.length === before + 1, `turn ${reqId}`);
      expect((await t.tool(RESTART_WITH_SERVICES, sessionId, conversationId, { set: 'e2e' })).ok).toBe(true);
      await t.endSegment(sessionId, conversationId, reqId, folded);
      expect(await p1).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });
      await flush();
    }

    it("(guard) a folded id the host resumed in another conversation gets no turn-error (that conversation's stream stays open)", async () => {
      const t = await setup({ openSessionThrowsOn: 2 });
      await t.resume('conv-2', 'cont-2');
      await failedRestartFolding(t, ['cont-2']);
      expect(t.turnErrors.map((e) => e.reqId)).toEqual(['req-1']);
    });

    it("(guard) a failed restart naming another conversation's continuation doesn't stop it being told there", async () => {
      // Opens 2 and 4 fail: conv-1's restart, then conv-2's.
      const t = await setup({ openSessionThrowsOn: [2, 4] });
      await t.resume('conv-2', 'cont-2');
      await failedRestartFolding(t, ['cont-2']);
      expect(t.turnErrors.map((e) => e.reqId)).toEqual(['req-1']);
      // conv-1's swap claimed nothing it doesn't own, so conv-2's restart still tells it.
      await failedRestartFolding(t, ['cont-2'], { sessionId: 's-2', reqId: 'req-2', conversationId: 'conv-2' });
      expect(t.turnErrors.map((e) => e.reqId)).toEqual(['req-1', 'req-2', 'cont-2']);
    });

    it('(guard) a folded id the host never resumed gets no turn-error', async () => {
      const t = await setup({ openSessionThrowsOn: 2 });
      await failedRestartFolding(t, ['req-forged']);
      expect(t.turnErrors.map((e) => e.reqId)).toEqual(['req-1']);
    });

    it('TASK-1263: a resume a gate refused is not recorded, so a runner naming it gets it nothing', async () => {
      const t = await setup({ openSessionThrowsOn: 2 });
      // usage-limits' gate: the default priority, registered after the orchestrator.
      t.h.bus.subscribe<unknown>('chat:resume', 'test/usage-gate', async () => reject({ reason: 'usage-limit-daily' }));
      const refused = await t.h.bus.fire(
        'chat:resume',
        makeAgentContext({
          sessionId: 'decision-replay-dec-1', agentId: AGENT.id, userId: AGENT.ownerId,
          conversationId: 'conv-1', reqId: 'cont-refused', source: 'routine',
        }),
        { decisionId: 'dec-1', outcome: 'approved', streamed: true },
      );
      expect(refused.rejected).toBe(true);
      await failedRestartFolding(t, ['cont-refused']);
      expect(t.turnErrors.map((e) => e.reqId)).toEqual(['req-1']);
    });

    it('TASK-1263: a dark resume (no caller follows its id) is not recorded, so a runner naming it gets it nothing', async () => {
      const t = await setup({ openSessionThrowsOn: 2 });
      await t.resume('conv-1', 'cont-dark', AGENT.id, { streamed: false });
      await failedRestartFolding(t, ['cont-dark']);
      expect(t.turnErrors.map((e) => e.reqId)).toEqual(['req-1']);
    });

    it('(guard) a folded id resumed in this conversation for another agent gets no turn-error', async () => {
      const t = await setup({ openSessionThrowsOn: 2 });
      await t.resume('conv-1', 'cont-3', 'agent-2');
      await failedRestartFolding(t, ['cont-3']);
      expect(t.turnErrors.map((e) => e.reqId)).toEqual(['req-1']);
    });

    it('(guard) a folded agent:invoke is told once, by its own path, even when its id was resumed too', async () => {
      const t = await setup({ openSessionThrowsOn: 2 });
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
      await waitFor(() => t.queued.length === 2, 'message 2 queued on s-1');
      await t.resume('conv-1', 'req-2');
      await t.endSegment('s-1', 'conv-1', 'req-1', ['req-2']);
      expect(await p1).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });
      expect(await p2).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });
      await flush();
      expect(t.turnErrors.filter((e) => e.reqId === 'req-2')).toHaveLength(1);
    });

    it('(guard) a continuation a turn-end of its conversation already ended is not told again', async () => {
      const t = await setup({ openSessionThrowsOn: 2 });
      // Earlier, in the conversation's previous sandbox: cont-1's own turn
      // ended, and cont-2 was folded into a turn that ended. Their callers
      // have their answers.
      await t.resume('conv-1', 'cont-1');
      await t.resume('conv-1', 'cont-2');
      await t.emitTurnEnd('s-0', 'conv-1', 'cont-1', 'assistant');
      await t.emitTurnEnd('s-0', 'conv-1', 'req-0', 'assistant', ['cont-2']);
      // The runner names them as folded all the same.
      await failedRestartFolding(t, ['cont-1', 'cont-2']);
      expect(t.turnErrors.map((e) => e.reqId)).toEqual(['req-1']);
    });

    it("(guard) a turn-end of another conversation naming a continuation doesn't stop it being told", async () => {
      const t = await setup({ openSessionThrowsOn: 2 });
      await t.resume('conv-1', 'cont-1');
      // Another conversation's runner names it, as its own turn's and as folded.
      await t.emitTurnEnd('s-9', 'conv-2', 'cont-1', 'assistant', ['cont-1']);
      await failedRestartFolding(t, ['cont-1']);
      expect(t.turnErrors.map((e) => e.reqId)).toEqual(['req-1', 'cont-1']);
    });

    it('remembers the newest 256 resumed continuations: the oldest is forgotten first', async () => {
      const t = await setup({ openSessionThrowsOn: 2 });
      await t.resume('conv-1', 'cont-oldest');
      for (let i = 1; i <= 255; i++) await t.resume('conv-1', `cont-${i}`);
      // The 257th: past the cap, so the oldest goes.
      await t.resume('conv-1', 'cont-newest');
      await failedRestartFolding(t, ['cont-oldest', 'cont-1', 'cont-newest']);
      expect(t.turnErrors.map((e) => e.reqId).sort()).toEqual(['cont-1', 'cont-newest', 'req-1']);
    });

    it('a continuation a failed restart told is not told again by a later failed restart naming it', async () => {
      // Opens 2 and 4 fail: the first restart, then the second turn's.
      const t = await setup({ openSessionThrowsOn: [2, 4] });
      await t.resume('conv-1', 'cont-1');
      await failedRestartFolding(t, ['cont-1']);
      expect(t.turnErrors.map((e) => e.reqId)).toEqual(['req-1', 'cont-1']);
      await failedRestartFolding(t, ['cont-1'], { sessionId: 's-2', reqId: 'req-2' });
      expect(t.turnErrors.map((e) => e.reqId)).toEqual(['req-1', 'cont-1', 'req-2']);
    });

    it('two failed restarts in one conversation at once, whose runners both name a continuation, tell it once', async () => {
      // The first restart's open (the 2nd) is held, then fails; the second's (the 4th) fails at once.
      let release!: () => void;
      const until = new Promise<void>((r) => { release = r; });
      const t = await setup({ openGate: { on: 2, until }, openSessionThrowsOn: [2, 4] });
      await t.resume('conv-1', 'cont-1');
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.endSegment('s-1', 'conv-1', 'req-1', ['cont-1']);
      await waitFor(() => t.opens.length === 2, 'the first restart opening'); // held at the gate
      // A newer request is about to take the row with a sandbox of its own
      // (TASK-1226: a stale writer bound the old session after R19, and its
      // terminate cleared the row).
      Object.assign(t.row('conv-1'), { activeSessionId: null, activeReqId: null });
      const p2 = t.invoke('s-2', 'conv-1', 'req-2');
      await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 in its own sandbox');
      const s2 = t.opens[2]!.sessionId;
      // Its runner turns the set off and on again, and also names cont-1 as folded.
      expect((await t.tool(STOP_SERVICES, s2, 'conv-1', {})).ok).toBe(true);
      expect((await t.tool(RESTART_WITH_SERVICES, s2, 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.endSegment(s2, 'conv-1', 'req-2', ['cont-1']);
      expect(await p2).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });
      release();
      expect(await p1).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });
      await flush();
      // The first restart claimed it at its swap, so it is the one that tells it.
      expect(t.turnErrors.map((e) => e.reqId)).toEqual(['req-2', 'req-1', 'cont-1']);
    });

    it('a repeat resume is made newest, so it outlasts older ones past the cap', async () => {
      const t = await setup({ openSessionThrowsOn: 2 });
      await t.resume('conv-1', 'cont-A');
      for (let i = 1; i <= 255; i++) await t.resume('conv-1', `cont-${i}`);
      // cont-A resumed again: now the newest, so cont-1 is the oldest.
      await t.resume('conv-1', 'cont-A');
      await t.resume('conv-1', 'cont-newest');
      await failedRestartFolding(t, ['cont-A', 'cont-1']);
      expect(t.turnErrors.map((e) => e.reqId).sort()).toEqual(['cont-A', 'req-1']);
    });
  });

  // TASK-1263 — a restart called off after its segment ended (the turn
  // failed while that segment was ending, so it was held) leaves requests
  // folded into it that no turn-end will name. The restarting request here is
  // ROUTED into a warm sandbox: a fresh-spawned one's own chat:end reaches a
  // co-resident waiter first through resolveWaiterFor's oldest-waiter fallback.
  describe('TASK-1263: a restart called off after its segment ended tells the requests folded into it', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** s-1 warm (req-0 ran there); req-1 routed in asks for a restart; req-1's turn-error waits for `release`. */
    async function routedRestartWithSlowError() {
      const t = await setup({ chatTimeoutMs: 1_000 });
      const p0 = t.invoke('s-1', 'conv-1', 'req-0');
      await waitFor(() => t.queued.length === 1, 'turn 0');
      await t.emitTurnEnd('s-1', 'conv-1', 'req-0', 'assistant');
      await p0;
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      t.h.bus.subscribe<{ reqId: string }>('chat:turn-error', 'test/slow', async (_c, p) => {
        if (p.reqId === 'req-1') await gate;
        return undefined;
      });
      const p1 = t.invoke('placeholder', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 2, 'turn 1 routed into s-1');
      await flush();
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      return { t, p1, release };
    }

    it("a folded decision continuation gets the turn's failure; a folded id the host did not resume here gets nothing", async () => {
      const { t, p1, release } = await routedRestartWithSlowError();
      const setWhenTold: Array<string | null> = [];
      t.h.bus.subscribe<{ reqId: string }>('chat:turn-error', 'test/set-when-told', async (_c, p) => {
        if (p.reqId === 'cont-1') setWhenTold.push(t.row('conv-1').serviceSet);
        return undefined;
      });
      await t.resume('conv-1', 'cont-1');
      await t.resume('conv-2', 'cont-other');
      await t.resume('conv-1', 'cont-queued'); // queued behind, not folded: the old sandbox stays, so it is answered there
      await vi.advanceTimersByTimeAsync(1_000); // req-1's limit, with its restart pending
      await waitFor(() => t.turnErrors.some((e) => e.reqId === 'req-1'), 'req-1 timed out');
      await t.endSegment('s-1', 'conv-1', 'req-1', ['cont-1', 'cont-other', 'cont-forged']);
      expect(t.segmentEnds).toHaveLength(2); // held: no caller saw it
      release();
      expect(await p1).toMatchObject({ kind: 'terminated', reason: 'chat-run-timeout' });
      await flush();
      expect(t.turnErrors.filter((e) => e.reqId !== 'req-1')).toEqual([{ reqId: 'cont-1', reason: 'chat-run-timeout' }]);
      expect(setWhenTold).toEqual([null]); // the set went off first
      expect(t.opens).toHaveLength(1);
      expect(t.row('conv-1').serviceSet).toBeNull();
    });

    it('a folded request waiting in that sandbox ends with the turn now, not at its own limit, and is told once', async () => {
      const { t, p1, release } = await routedRestartWithSlowError();
      await vi.advanceTimersByTimeAsync(500);
      const p2 = t.invoke('placeholder', 'conv-1', 'req-2'); // its own limit: at 1_500
      await waitFor(() => t.queued.length === 3, 'message 2 routed into s-1');
      const out2 = track(p2);
      await t.resume('conv-1', 'req-2'); // even if its id was resumed too
      await vi.advanceTimersByTimeAsync(500); // req-1's limit, at 1_000
      await waitFor(() => t.turnErrors.some((e) => e.reqId === 'req-1'), 'req-1 timed out');
      await t.endSegment('s-1', 'conv-1', 'req-1', ['req-2']);
      release();
      await p1;
      await flush();
      expect(out2).toEqual([expect.objectContaining({ kind: 'terminated', reason: 'chat-run-timeout' })]);
      expect(t.turnErrors.filter((e) => e.reqId === 'req-2')).toEqual([{ reqId: 'req-2', reason: 'chat-run-timeout' }]);
    });

    it('(guard) a wait on that sandbox the runner did not fold is left to the old runner', async () => {
      const { t, p1, release } = await routedRestartWithSlowError();
      await vi.advanceTimersByTimeAsync(500);
      const p3 = t.invoke('placeholder', 'conv-1', 'req-3'); // its own limit: at 1_500
      await waitFor(() => t.queued.length === 3, 'message 3 routed into s-1');
      const out3 = track(p3);
      await vi.advanceTimersByTimeAsync(500); // req-1's limit, at 1_000
      await waitFor(() => t.turnErrors.some((e) => e.reqId === 'req-1'), 'req-1 timed out');
      await t.endSegment('s-1', 'conv-1', 'req-1', []);
      release();
      await p1;
      await flush();
      expect(out3).toEqual([]);
      expect(t.turnErrors.filter((e) => e.reqId === 'req-3')).toEqual([]);
    });
  });

  // TASK-1263 — a decision continuation @ax/decisions queued on the old
  // sandbox that the runner didn't fold has no wait to move (R30): its entry
  // goes with the old inbox. Once that sandbox is cut off, its caller is told.
  describe('TASK-1263: a decision continuation queued on the old sandbox and not folded is told it ended', () => {
    it('told sandbox-terminated once the old sandbox is cut off, not before; one the old runner finished first is not', async () => {
      let releaseTerminate!: () => void;
      const t = await setup({ terminateGate: new Promise<void>((r) => { releaseTerminate = r; }) });
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      // @ax/decisions resumes each, then queues its entry on s-1. The runner folds neither.
      await t.resume('conv-1', 'cont-1');
      await t.resume('conv-1', 'cont-done');
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.proxyCloses.includes('s-1'), 'the old sandbox closing');
      for (let i = 0; i < 20; i++) await flush();
      expect(t.turnErrors).toEqual([]); // until the terminate, the old runner can still answer them
      await t.emitTurnEnd('s-1', 'conv-1', 'cont-done', 'assistant'); // and it answers one
      releaseTerminate();
      await waitFor(() => t.notes().length === 1, 'the note');
      await flush();
      expect(t.turnErrors).toEqual([{ reqId: 'cont-1', reason: 'sandbox-terminated' }]);
      await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-1', 'assistant');
      expect(await p1).toEqual({ kind: 'complete', messages: [] });
      expect(t.turnErrors).toEqual([{ reqId: 'cont-1', reason: 'sandbox-terminated' }]);
    });

    it('only one resumed while this request ran and before its swap, streamed, for this conversation and agent, and not folded', async () => {
      let releaseTerminate!: () => void;
      const t = await setup({ terminateGate: new Promise<void>((r) => { releaseTerminate = r; }) });
      await t.resume('conv-1', 'cont-early'); // before this request: its own turn ran before this one
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.resume('conv-1', 'cont-1');
      await t.resume('conv-1', 'cont-dark', AGENT.id, { streamed: false });
      await t.resume('conv-2', 'cont-conv2');
      await t.resume('conv-1', 'cont-agent2', 'agent-2');
      await t.resume('conv-1', 'cont-folded');
      await t.endSegment('s-1', 'conv-1', 'req-1', ['cont-folded']);
      await waitFor(() => t.proxyCloses.includes('s-1'), 'the old sandbox closing');
      await t.resume('conv-1', 'cont-late'); // after the swap began: it may have read the new session
      releaseTerminate();
      await waitFor(() => t.notes().length === 1, 'the note');
      await flush();
      expect(t.turnErrors).toEqual([{ reqId: 'cont-1', reason: 'sandbox-terminated' }]);
      await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-1', 'assistant');
      expect(await p1).toEqual({ kind: 'complete', messages: [] });
      expect(t.turnEnds).toEqual([{ reqId: 'req-1', sessionId: t.opens[1]!.sessionId, foldedReqIds: ['cont-folded'] }]);
      expect(t.turnErrors).toEqual([{ reqId: 'cont-1', reason: 'sandbox-terminated' }]);
    });

    it('a restart whose new sandbox fails to open: the queued one is told at the close, the folded one by the finally, each once', async () => {
      const t = await setup({ openSessionThrowsOn: 2 });
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.resume('conv-1', 'cont-1');
      await t.resume('conv-1', 'cont-folded');
      await t.endSegment('s-1', 'conv-1', 'req-1', ['cont-folded']);
      expect(await p1).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });
      await flush();
      expect(t.turnErrors).toEqual([
        { reqId: 'cont-1', reason: 'sandbox-terminated' },
        { reqId: 'req-1', reason: 'dev-service-failed', detail: expect.stringContaining('mongo') },
        { reqId: 'cont-folded', reason: 'dev-service-failed' },
      ]);
    });

    it('(guard) a swap that throws before closing the old sandbox tells the queued one nothing: the old runner still has it', async () => {
      let acted = false;
      const t = await setup({
        throwOnLog: 'conversation_bind_failed_restart',
        onBind: (i, r) => {
          if (acted || i.reqId !== 'req-1' || i.sessionId === 's-1') return;
          acted = true;
          Object.assign(r, { activeSessionId: i.sessionId, activeReqId: i.reqId });
          throw new Error('connection reset');
        },
      });
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.resume('conv-1', 'cont-1');
      const thrown = p1.then(() => null, (err: unknown) => err);
      await t.endSegment('s-1', 'conv-1', 'req-1');
      expect(await thrown).toBeInstanceOf(Error);
      await flush();
      expect(t.terminated).toEqual([]);
      expect(t.turnErrors.filter((e) => e.reqId === 'cont-1')).toEqual([]);
    });

    it('a terminate that fails still tells it: the old sandbox is killed all the same, so its runner is cut off', async () => {
      const t = await setup({ terminateFailsFor: 's-1' });
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.resume('conv-1', 'cont-1');
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.notes().length === 1, 'the note');
      await flush();
      expect(t.logs.some((l) => l.includes('service_restart_terminate_failed'))).toBe(true);
      expect(t.handles.get('s-1')!.state.kills).toBe(1);
      expect(t.turnErrors).toEqual([{ reqId: 'cont-1', reason: 'sandbox-terminated' }]);
      await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-1', 'assistant');
      expect(await p1).toEqual({ kind: 'complete', messages: [] });
      expect(t.turnErrors).toEqual([{ reqId: 'cont-1', reason: 'sandbox-terminated' }]);
    });

    it('(guard) a terminate that fails and whose failure line throws tells it nothing: no kill was sent, the old runner may still answer', async () => {
      const t = await setup({ terminateFailsFor: 's-1', throwOnLog: 'service_restart_terminate_failed' });
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.resume('conv-1', 'cont-1');
      const thrown = p1.then(() => null, (err: unknown) => err);
      await t.endSegment('s-1', 'conv-1', 'req-1');
      expect(await thrown).toBeInstanceOf(Error);
      await flush();
      expect(t.handles.get('s-1')!.state.kills).toBe(0);
      expect(t.turnErrors.filter((e) => e.reqId === 'cont-1')).toEqual([]);
    });

    it('a close that throws once the terminate has landed still tells it: the old runner is cut off', async () => {
      // The old proxy's close fails after the terminate, and its failure line can't be logged.
      let failClose!: (err: Error) => void;
      const t = await setup({
        proxyCloseGate: new Promise<void>((_resolve, fail) => { failClose = fail; }),
        throwOnLog: 'proxy_close_session_failed',
      });
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.resume('conv-1', 'cont-1');
      const thrown = p1.then(() => null, (err: unknown) => err);
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.terminated.includes('s-1'), 'the old session revoked');
      failClose(new Error('proxy unreachable'));
      expect(await thrown).toBeInstanceOf(Error);
      await flush();
      expect(t.turnErrors.filter((e) => e.reqId === 'cont-1')).toEqual([{ reqId: 'cont-1', reason: 'sandbox-terminated' }]);
    });

    it('told after a failed rebind is tried again (TASK-1258), so the row is bound again by then', async () => {
      // R19 fails once without writing (a database error): the old session's
      // terminate clears the row, and the retry after it binds the new session.
      let failed = false;
      const t = await setup({
        onBind: (i) => {
          if (failed || i.reqId !== 'req-1' || i.sessionId === 's-1') return;
          failed = true;
          throw new Error('connection reset');
        },
      });
      const rowWhenTold: Array<string | null> = [];
      t.h.bus.subscribe<{ reqId: string }>('chat:turn-error', 'test/row-when-told', async (_c, p) => {
        if (p.reqId === 'cont-1') rowWhenTold.push(t.row('conv-1').activeSessionId);
        return undefined;
      });
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.resume('conv-1', 'cont-1');
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.notes().length === 1, 'the note');
      await flush();
      const fresh = t.opens[1]!.sessionId;
      expect(rowWhenTold).toEqual([fresh]);
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
      expect(await p1).toEqual({ kind: 'complete', messages: [] });
      expect(t.turnErrors).toEqual([{ reqId: 'cont-1', reason: 'sandbox-terminated' }]);
    });
  });

  // TASK-1225 — the old session's terminate is what cuts the old runner off:
  // its token stops authenticating and its inbox serves nothing more. A slow
  // proxy close (up to proxyCloseTimeoutMs) must not hold that up, and no
  // message may move to the new sandbox before it.
  describe('TASK-1225: the swap cuts the old sandbox off without waiting for its proxy', () => {
    it('the swap revokes the old session while its proxy close is still pending', async () => {
      let releaseClose!: () => void;
      const t = await setup({ proxyCloseGate: new Promise<void>((r) => { releaseClose = r; }) });
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.proxyCloses.includes('s-1'), 'the old proxy close');
      await waitFor(() => t.terminated.includes('s-1'), 'old session revoked before its proxy close returns');

      releaseClose();
      await waitFor(() => t.notes().length === 1, 'the host note');
      const fresh = t.opens[1]!.sessionId;
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
      expect(await p1).toEqual({ kind: 'complete', messages: [] });
      expect(t.handles.get('s-1')!.state.kills).toBe(1);
      expect(t.turnErrors).toEqual([]);
    });

    it('a moved message is queued only after the old session is revoked (guard)', async () => {
      // The terminate is held a while: a swap that moved without waiting for
      // it would queue to the new sandbox in the meantime.
      let releaseTerminate!: () => void;
      const t = await setup({ terminateGate: new Promise<void>((r) => { releaseTerminate = r; }) });
      const { p1, p2 } = await restartWithQueued(t);
      await t.endSegment('s-1', 'conv-1', 'req-1');
      for (let i = 0; i < 50; i++) await flush();
      releaseTerminate();
      await waitFor(() => t.queued.length === 4, 'the note and the moved message');
      const fresh = t.opens[1]!.sessionId;

      const toFresh = t.queued.flatMap((q, i) =>
        q.sessionId === fresh ? [{ type: q.entry.type, afterRevoke: t.terminatedAtQueue[i]!.includes('s-1') }] : [],
      );
      expect(toFresh).toEqual([
        { type: 'host-note', afterRevoke: true },
        { type: 'user-message', afterRevoke: true },
      ]);
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
      await t.emitTurnEnd(fresh, 'conv-1', 'req-2', 'assistant');
      expect(await Promise.all([p1, p2])).toEqual([
        { kind: 'complete', messages: [] },
        { kind: 'complete', messages: [] },
      ]);
    });

    it('(guard) a failing terminate still closes the old proxy, kills the old sandbox, and the swap completes', async () => {
      // The close is held so the swap's own close can be told from the one
      // the old sandbox's exit watcher sends after the kill.
      let releaseClose!: () => void;
      const t = await setup({
        terminateFailsFor: 's-1',
        proxyCloseGate: new Promise<void>((r) => { releaseClose = r; }),
      });
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.proxyCloses.includes('s-1'), 'the old proxy close');
      expect(t.handles.get('s-1')!.state.kills).toBe(0); // the swap's own close, before the kill

      releaseClose();
      await waitFor(() => t.notes().length === 1, 'the host note');
      expect(t.handles.get('s-1')!.state.kills).toBe(1);
      expect(t.logs.some((l) => l.includes('service_restart_terminate_failed'))).toBe(true);
      const fresh = t.opens[1]!.sessionId;
      await t.emitTurnEnd(fresh, 'conv-1', 'req-1', 'assistant');
      expect(await p1).toEqual({ kind: 'complete', messages: [] });
      expect(t.turnErrors).toEqual([]);
    });
  });
});

// ---- TASK-1384: once a restart is accepted, its sandbox runs no more tools for the rest of that segment ----
describe('TASK-1384: after an ok restart, the old sandbox runs no more tools in that segment', () => {
  const call = { id: 'call-2', name: 'Bash', input: { command: 'psql -c "select version()"' } };
  const refused = { rejected: true, reason: SERVICE_RESTART_TOOL_REFUSAL, source: '@ax/chat-orchestrator' };

  it('a tool call after an ok restart is refused at tool:pre-call, whatever the tool; the new sandbox runs tools', async () => {
    const t = await setup();
    const p = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    expect(await t.preCall('s-1', call)).toEqual({ rejected: false, payload: call });
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    // A sandbox tool, a host tool, a connector tool, the restart tool itself: none runs.
    for (const name of ['Bash', 'Read', 'mcp.c0123456789.list_issues', 'memory_write', RESTART_WITH_SERVICES]) {
      expect(await t.preCall('s-1', { ...call, name })).toEqual(refused);
    }
    expect(SERVICE_RESTART_TOOL_REFUSAL).toBe(
      'Nothing ran. This sandbox is being replaced for your services restart, so it runs no more tools, ' +
        "and anything you ran here ran without the new services. Work you hadn't saved is gone with it; " +
        'if there was any, tell the person. Finish this reply in a sentence; your turn carries on in the new ' +
        "sandbox, where AX tells you what's running.",
    );
    // The runner attaches files the turn saved to the agent's files with an
    // artifact_publish pre-call at the turn's close, before its turn-ends.
    const attach = { id: 'gen-1', name: 'artifact_publish', input: { path: '/home/agent/report.md' } };
    expect(await t.preCall('s-1', attach)).toEqual({ rejected: false, payload: attach });
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.notes().length === 1, 'the host note');
    const second = t.opens[1]!.sessionId;
    expect(await t.preCall(second, call)).toEqual({ rejected: false, payload: call });
    await t.emitTurnEnd(second, 'conv-1', 'req-1', 'assistant');
    expect(await p).toEqual({ kind: 'complete', messages: [] });
  });

  it('(guard) stop_services still runs and calls the restart off: the old sandbox, which stays, runs tools again', async () => {
    const t = await setup();
    const p = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    const stop = { id: 'call-3', name: STOP_SERVICES, input: {} };
    expect(await t.preCall('s-1', stop)).toEqual({ rejected: false, payload: stop });
    expect((await t.tool(STOP_SERVICES, 's-1', 'conv-1', {})).message).toContain('Services are off');
    expect(await t.preCall('s-1', call)).toEqual({ rejected: false, payload: call });
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await p;
    expect(t.opens).toHaveLength(1);
    expect(t.segmentEnds).toEqual([]);
  });

  it('(guard) a Stop calls the restart off: the old sandbox, which stays, runs tools again', async () => {
    const t = await setup();
    const p = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    expect(await t.preCall('s-1', call)).toEqual(refused);
    const stop = await t.h.bus.call<unknown, { interrupted: boolean }>(
      'agent:interrupt', makeAgentContext({ sessionId: 'x', agentId: AGENT.id, userId: AGENT.ownerId }),
      { conversationId: 'conv-1', userId: AGENT.ownerId },
    );
    expect(stop.interrupted).toBe(true);
    expect(await t.preCall('s-1', call)).toEqual({ rejected: false, payload: call });
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await p;
    expect(t.opens).toHaveLength(1);
  });

  it('nothing is refused while the restart is still being written: its ok starts the refusal', async () => {
    let release!: () => void;
    const t = await setup({ setServiceSetGate: new Promise<void>((r) => { release = r; }) });
    const p = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    const restart = t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' });
    await waitFor(() => t.setServiceSetCalls.length === 1, 'the set write');
    // Claimed, not accepted: the write can still fail and refuse the restart.
    expect(await t.preCall('s-1', call)).toEqual({ rejected: false, payload: call });
    release();
    expect((await restart).ok).toBe(true);
    expect(await t.preCall('s-1', call)).toEqual(refused);
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.notes().length === 1, 'the host note');
    await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-1', 'assistant');
    await p;
  });

  it('(guard) a restart refused after its claim leaves the sandbox running tools', async () => {
    const t = await setup({ setServiceSetThrowsOn: 1 });
    const p = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(false);
    expect(await t.preCall('s-1', call)).toEqual({ rejected: false, payload: call });
    await t.emitTurnEnd('s-1', 'conv-1', 'req-1', 'assistant');
    await p;
  });

  it('another sandbox runs tools as usual, even one of the same agent', async () => {
    const t = await setup();
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    const p2 = t.invoke('s-2', 'conv-2', 'req-2');
    await waitFor(() => t.queued.length === 2, 'both messages');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    expect(await t.preCall('s-1', call)).toEqual(refused);
    expect(await t.preCall('s-2', call, 'conv-2')).toEqual({ rejected: false, payload: call });
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.notes().length === 1, 'the host note');
    await t.emitTurnEnd(t.notes()[0]!.sessionId, 'conv-1', 'req-1', 'assistant');
    await t.emitTurnEnd('s-2', 'conv-2', 'req-2', 'assistant');
    await Promise.all([p1, p2]);
  });

  it("the refusal ends with the segment's closing turn-end, not its tool turn-end (the k8s canary's stub idles on a call after it)", async () => {
    const t = await setup();
    const p = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    await t.emitTurnEnd('s-1', 'conv-1', 'req-1', 'tool');
    expect(await t.preCall('s-1', call)).toEqual(refused);
    await t.emitTurnEnd('s-1', 'conv-1', 'req-1', 'assistant');
    expect(await t.preCall('s-1', call)).toEqual({ rejected: false, payload: call });
    await waitFor(() => t.notes().length === 1, 'the host note');
    await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-1', 'assistant');
    await p;
  });

  it('a refused call reaches no other tool:pre-call subscriber: no routines preflight, no activity line, no approval', async () => {
    const t = await setup();
    const seen: string[] = [];
    // Where @ax/routines (-100) and @ax/agent-activity / @ax/decisions (default 0) subscribe.
    t.h.bus.subscribe('tool:pre-call', 'test/routines-like', async () => { seen.push('routines'); return undefined; }, { priority: -100 });
    t.h.bus.subscribe('tool:pre-call', 'test/decisions-like', async () => { seen.push('decisions'); return undefined; });
    const p = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    await t.preCall('s-1', call);
    expect(seen).toEqual(['routines', 'decisions']);
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    seen.length = 0;
    expect(await t.preCall('s-1', call)).toEqual(refused);
    expect(seen).toEqual([]);
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.notes().length === 1, 'the host note');
    await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-1', 'assistant');
    await p;
  });
});

// ---- Final review C1: a message that arrives while the restart's sandbox opens ----
describe('restart_with_services: a message during the restart open (C1)', () => {
  /** Restart req-1 on s-1 up to the gated open of its new sandbox; returns that sandbox's id. */
  async function restartUpToOpen(t: Awaited<ReturnType<typeof setup>>) {
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.some((q) => q.entry.type === 'user-message'), 'the first message');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.opens.length === 2, 'the restart open started');
    return { p1, restartSid: t.opens[1]!.sessionId };
  }
  /** channel-web's POST: bind the request to the row's live session, then dispatch. */
  function postMessage(t: Awaited<ReturnType<typeof setup>>, reqId: string) {
    t.row('conv-1').activeReqId = reqId;
    return t.invoke(`placeholder-${reqId}`, 'conv-1', reqId);
  }
  function track(p: Promise<AgentOutcome>) {
    const seen: AgentOutcome[] = [];
    void p.then((o) => { seen.push(o); });
    return seen;
  }
  /** Long enough for a routed turn to route, retire or spawn if it were going to. */
  async function settle(): Promise<void> {
    for (let i = 0; i < 50; i++) await flush();
    await new Promise((r) => setTimeout(r, 20));
  }

  for (const aliveWhileOpening of [true, false]) {
    it(`waits for the opening sandbox (${aliveWhileOpening ? 'already alive' : 'not alive yet'}): no retire, no third sandbox, queued behind the note`, async () => {
      let release!: () => void;
      const until = new Promise<void>((r) => { release = r; });
      const t = await setup({ openGate: { on: 2, until }, aliveWhileOpening });
      const { p1, restartSid } = await restartUpToOpen(t);

      const p2 = postMessage(t, 'req-2');
      const out2 = track(p2);
      await settle();
      expect(t.terminated).not.toContain(restartSid);
      expect(t.opens).toHaveLength(2);
      expect(out2).toEqual([]);

      release();
      await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
      const noteAt = t.queued.findIndex((q) => q.entry.type === 'host-note');
      const msgAt = t.queued.findIndex((q) => q.entry.type === 'user-message' && q.entry.reqId === 'req-2');
      expect(noteAt).toBeGreaterThanOrEqual(0);
      expect(msgAt).toBeGreaterThan(noteAt);
      expect(t.queued[msgAt]!.sessionId).toBe(restartSid);
      expect(t.opens).toHaveLength(2);
      expect(t.row('conv-1')).toMatchObject({ activeSessionId: restartSid, activeReqId: 'req-2', serviceSet: 'e2e' });

      await t.emitTurnEnd(restartSid, 'conv-1', 'req-1', 'assistant');
      expect(await p1).toEqual({ kind: 'complete', messages: [] });
      expect(t.row('conv-1').activeReqId).toBe('req-2');
      await t.emitTurnEnd(restartSid, 'conv-1', 'req-2', 'assistant');
      expect(await p2).toEqual({ kind: 'complete', messages: [] });
      expect(t.terminated).toEqual(['s-1']);
      expect(t.turnErrors).toEqual([]);
    });
  }

  it('a message arriving after the open but before the note lands behind the note', async () => {
    let releaseNote!: () => void;
    const noteGate = new Promise<void>((r) => { releaseNote = r; });
    const t = await setup({ noteGate });
    const { p1, restartSid } = await restartUpToOpen(t);
    // The new sandbox is open (warm on this host); its note isn't in the inbox yet.
    const p2 = postMessage(t, 'req-2');
    await settle();
    expect(t.queued.some((q) => q.entry.reqId === 'req-2')).toBe(false);
    // The fresh path does not rebind the row over the newer request (step 7).
    expect(t.row('conv-1')).toMatchObject({ activeSessionId: restartSid, activeReqId: 'req-2' });

    releaseNote();
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
    const noteAt = t.queued.findIndex((q) => q.entry.type === 'host-note');
    const msgAt = t.queued.findIndex((q) => q.entry.type === 'user-message' && q.entry.reqId === 'req-2');
    expect(msgAt).toBeGreaterThan(noteAt);
    await t.emitTurnEnd(restartSid, 'conv-1', 'req-1', 'assistant');
    await p1;
    await t.emitTurnEnd(restartSid, 'conv-1', 'req-2', 'assistant');
    expect(await p2).toEqual({ kind: 'complete', messages: [] });
    expect(t.opens).toHaveLength(2);
    expect(t.turnErrors).toEqual([]);
  });

  it('a restart open that fails: the waiting message opens a fresh sandbox without the set', async () => {
    let release!: () => void;
    const until = new Promise<void>((r) => { release = r; });
    const t = await setup({ openGate: { on: 2, until }, openSessionThrowsOn: 2 });
    const { p1 } = await restartUpToOpen(t);
    const p2 = postMessage(t, 'req-2');
    await settle();
    expect(t.opens).toHaveLength(2);

    release();
    expect(await p1).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });
    await waitFor(() => t.opens.length === 3, 'req-2 spawns fresh');
    expect(t.opens[2]!.services).toBeUndefined();
    // TASK-1240 — and its agent hears which service failed.
    expect(t.opens[2]!.augment).toContain('dev service "mongo" failed');
    const third = t.opens[2]!.sessionId;
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
    await t.emitTurnEnd(third, 'conv-1', 'req-2', 'assistant');
    expect(await p2).toEqual({ kind: 'complete', messages: [] });
    expect(t.turnErrors.map((e) => e.reqId)).toEqual(['req-1']);
    expect(t.row('conv-1').serviceSet).toBeNull();
  });

  it('(guard) TASK-1257: a failed restart whose folded turn-error cannot be logged still releases the waiting message', async () => {
    let release!: () => void;
    const until = new Promise<void>((r) => { release = r; });
    // Every chat_turn_error log line throws. Before TASK-1264 that made every
    // turn-error fire reject (so the turn threw, and the folded continuation
    // heard nothing); now the line is dropped and every fire still goes out.
    // So this no longer reaches the finally's `.catch` on the folded fires:
    // fireTurnError cannot reject any more, and the release here is the
    // normal path's.
    const t = await setup({ openGate: { on: 2, until }, openSessionThrowsOn: 2, throwOnLog: 'chat_turn_error' });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.some((q) => q.entry.type === 'user-message'), 'the first message');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    await t.resume('conv-1', 'cont-1');
    await t.endSegment('s-1', 'conv-1', 'req-1', ['cont-1']);
    await waitFor(() => t.opens.length === 2, 'the restart open started');
    const p2 = postMessage(t, 'req-2');
    await settle();
    release();
    expect(await p1).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });
    expect(t.turnErrors.filter((e) => e.reqId === 'req-1')).toEqual([
      expect.objectContaining({ reqId: 'req-1', reason: 'dev-service-failed' }),
    ]);
    expect(t.turnErrors.filter((e) => e.reqId === 'cont-1')).toEqual([{ reqId: 'cont-1', reason: 'dev-service-failed' }]);
    // The opening was released and the set cleared: req-2 opens a fresh sandbox without it.
    await waitFor(() => t.opens.length === 3, 'req-2 spawns fresh');
    expect(t.opens[2]!.services).toBeUndefined();
    expect(t.row('conv-1').serviceSet).toBeNull();
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
    await t.emitTurnEnd(t.opens[2]!.sessionId, 'conv-1', 'req-2', 'assistant');
    expect(await p2).toEqual({ kind: 'complete', messages: [] });
  });

  it('TASK-1262: a failed restart whose set clear cannot be logged still releases the waiting message', async () => {
    let release!: () => void;
    const until = new Promise<void>((r) => { release = r; });
    // The restart's open fails. Its R32 clear (write 2) lands; the finally's
    // restart-failed clear (write 3) fails, and logging that failure throws.
    // Before the fix that throw skipped openingDone() and rejected the invoke.
    const t = await setup({
      openGate: { on: 2, until },
      openSessionThrowsOn: 2,
      setServiceSetThrowsOn: 3,
      throwOnLog: 'conversation_service_set_write_failed',
    });
    const { p1 } = await restartUpToOpen(t);
    const p2 = postMessage(t, 'req-2');
    await settle();
    expect(t.opens).toHaveLength(2);

    release();
    // The invoke keeps its contract: an outcome, the real one, not the log's throw.
    expect(await p1).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });
    // The failure reached the finally's clear: write 3 was tried, and its log line attempted.
    expect(t.setServiceSetCalls.map((c) => c.serviceSet)).toEqual(['e2e', null, null]);
    expect(t.logs.some((l) => l.includes('conversation_service_set_write_failed'))).toBe(true);
    expect(t.row('conv-1').serviceSet).toBeNull();
    // The opening was released all the same: req-2 opens a fresh sandbox
    // instead of waiting on the failed one forever.
    await waitFor(() => t.opens.length === 3, 'req-2 spawns fresh');
    expect(t.opens[2]!.services).toBeUndefined();
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
    await t.emitTurnEnd(t.opens[2]!.sessionId, 'conv-1', 'req-2', 'assistant');
    expect(await p2).toEqual({ kind: 'complete', messages: [] });
    expect(t.turnErrors.map((e) => e.reqId)).toEqual(['req-1']);
  });

  it('TASK-1257: a swap whose rebind throws tells a folded decision continuation chat-run-error once, and releases the opening', async () => {
    let acted = false;
    const t = await setup({
      throwOnLog: 'conversation_bind_failed_restart',
      // R19 (req-1 onto the new sandbox): its write lands, then the call
      // fails, and logging that failure throws, so R19 throws.
      onBind: (i, r) => {
        if (acted || i.reqId !== 'req-1' || i.sessionId === 's-1') return;
        acted = true;
        Object.assign(r, { activeSessionId: i.sessionId, activeReqId: i.reqId });
        throw new Error('connection reset');
      },
    });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.some((q) => q.entry.type === 'user-message'), 'the first message');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    await t.resume('conv-1', 'cont-1');
    const thrown = p1.then(() => null, (err: unknown) => err);
    await t.endSegment('s-1', 'conv-1', 'req-1', ['cont-1']);
    expect(await thrown).toBeInstanceOf(Error);
    await flush();
    expect(t.turnErrors.filter((e) => e.reqId === 'cont-1')).toEqual([{ reqId: 'cont-1', reason: 'chat-run-error' }]);
    // The new sandbox never opened, but the row names it (R19's write
    // landed): a message reading the row waits for that opening, forever if
    // the finally didn't release it.
    expect(t.opens).toHaveLength(1);
    expect(t.row('conv-1')).toMatchObject({ activeReqId: 'req-1', serviceSet: null });
    expect(t.row('conv-1').activeSessionId).not.toBe('s-1');
    const p2 = postMessage(t, 'req-2');
    await waitFor(() => t.opens.length === 2, 'req-2 spawns fresh');
    expect(t.opens[1]!.services).toBeUndefined();
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
    await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-2', 'assistant');
    expect(await p2).toEqual({ kind: 'complete', messages: [] });
    expect(t.turnErrors.filter((e) => e.reqId === 'cont-1')).toHaveLength(1);
  });
});

// ---- Final review C2: a set whose fold fails is cleared, not stuck ----
describe('restart_with_services: a set that no longer folds (C2)', () => {
  it('a re-spawn whose set collides with an always-on service clears the set; the next turn opens', async () => {
    const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } }, alwaysOnCollision: true });
    const o1 = await t.invoke('s-1', 'conv-1', 'req-1');
    expect(o1).toMatchObject({ kind: 'terminated', reason: 'connector-services-invalid' });
    expect(t.opens).toHaveLength(0);
    expect(t.row('conv-1').serviceSet).toBeNull();
    expect(t.setServiceSetCalls).toEqual([{ conversationId: 'conv-1', userId: AGENT.ownerId, serviceSet: null }]);

    // The next turn is not stuck: it opens, with only the always-on service.
    const p2 = t.invoke('s-2', 'conv-1', 'req-2');
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
    expect(t.opens).toHaveLength(1);
    expect(t.opens[0]!.services?.map((s) => s.name)).toEqual(['mongo']);
    await t.emitTurnEnd('s-2', 'conv-1', 'req-2', 'assistant');
    expect(await p2).toEqual({ kind: 'complete', messages: [] });
  });

  it('a fold failure with no set on leaves the conversation alone', async () => {
    const t = await setup({ alwaysOnCollision: true, connectorMode: 'always' });
    const o1 = await t.invoke('s-1', 'conv-1', 'req-1');
    expect(o1).toMatchObject({ kind: 'terminated', reason: 'connector-services-invalid' });
    expect(t.setServiceSetCalls).toEqual([]);
  });
});

describe('TASK-1234: a hiccup keeps the set; a failure that would repeat clears it', () => {
  it('a failed connector read opens this sandbox without the set and keeps it; the next sandbox starts it', async () => {
    const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } }, listEffectiveThrowsOn: 1 });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-1'), 'req-1 queued');
    expect(t.opens).toHaveLength(1);
    expect(t.opens[0]!.services).toBeUndefined();
    expect(t.setServiceSetCalls).toEqual([]);
    expect(t.row('conv-1').serviceSet).toBe('e2e');
    expect(t.logs.some((l) => l.includes('service_set_dropped') && l.includes('connectors-read-failed'))).toBe(true);
    await t.emitTurnEnd('s-1', 'conv-1', 'req-1', 'assistant');
    expect(await p1).toEqual({ kind: 'complete', messages: [] });
    expect(t.turnErrors).toEqual([]);

    const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
    expect(t.terminated).toEqual(['s-1']);
    expect(t.logs.some((l) => l.includes('service-set-changed'))).toBe(true);
    expect(t.opens[1]!.services?.map((s) => s.name)).toEqual(['mongo']);
    expect(t.row('conv-1').serviceSet).toBe('e2e');
    await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-2', 'assistant');
    expect(await p2).toEqual({ kind: 'complete', messages: [] });
  });

  it('a connector read that fails every time keeps the set for one turn, then clears it; the third turn reuses the sandbox', async () => {
    const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } }, listEffectiveThrowsOn: 'always' });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-1'), 'req-1 queued');
    expect(t.opens).toHaveLength(1);
    expect(t.setServiceSetCalls).toEqual([]);
    expect(t.row('conv-1').serviceSet).toBe('e2e');
    expect(t.logs.some((l) => l.includes('service_set_dropped') && l.includes('connectors-read-failed') && !l.includes('-again'))).toBe(true);
    await t.emitTurnEnd('s-1', 'conv-1', 'req-1', 'assistant');
    expect(await p1).toEqual({ kind: 'complete', messages: [] });

    // Turn 2: the kept set retires the plain sandbox; the fresh spawn's read fails again, so the set goes off.
    const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
    expect(t.terminated).toEqual(['s-1']);
    expect(t.opens).toHaveLength(2);
    expect(t.opens[1]!.services).toBeUndefined();
    expect(t.setServiceSetCalls).toEqual([{ conversationId: 'conv-1', userId: AGENT.ownerId, serviceSet: null }]);
    expect(t.row('conv-1').serviceSet).toBeNull();
    expect(t.logs.some((l) => l.includes('service_set_dropped') && l.includes('connectors-read-failed-again'))).toBe(true);
    const second = t.opens[1]!.sessionId;
    await t.emitTurnEnd(second, 'conv-1', 'req-2', 'assistant');
    expect(await p2).toEqual({ kind: 'complete', messages: [] });

    // Turn 3: nothing differs any more, so the sandbox is reused: no new open, no new terminate.
    const p3 = t.invoke('placeholder', 'conv-1', 'req-3');
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-3'), 'req-3 queued');
    expect(t.opens).toHaveLength(2);
    expect(t.terminated).toEqual(['s-1']);
    expect(t.setServiceSetCalls).toHaveLength(1);
    await t.emitTurnEnd(second, 'conv-1', 'req-3', 'assistant');
    expect(await p3).toEqual({ kind: 'complete', messages: [] });
  });

  it('a good read in between resets the keep: fail, succeed, fail never clears the set', async () => {
    // Every list-effective call counts. Turn 1's spawn is call 1 (fails). Turn
    // 2 retires that sandbox for the set mismatch (no read at routing) and
    // spawns a fresh one: call 2, which works. Then the sandbox exits and turn
    // 3 spawns again: call 3, which fails (4 is spare).
    const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } }, listEffectiveThrowsOn: [1, 3, 4] });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-1'), 'req-1 queued');
    expect(t.opens[0]!.services).toBeUndefined();
    await t.emitTurnEnd('s-1', 'conv-1', 'req-1', 'assistant');
    await p1;

    const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
    expect(t.opens).toHaveLength(2);
    expect(t.opens[1]!.services?.map((s) => s.name)).toEqual(['mongo']);
    const second = t.opens[1]!.sessionId;
    await t.emitTurnEnd(second, 'conv-1', 'req-2', 'assistant');
    await p2;

    // The sandbox exits, so turn 3 spawns fresh, and its read fails: the set stays.
    await t.handles.get(second)!.handle.kill();
    await flush();
    const p3 = t.invoke('placeholder', 'conv-1', 'req-3');
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-3'), 'req-3 queued');
    expect(t.opens).toHaveLength(3);
    expect(t.opens[2]!.services).toBeUndefined();
    expect(t.logs.filter((l) => l.includes('service_set_dropped') && l.includes('"connectors-read-failed"'))).toHaveLength(2);
    expect(t.setServiceSetCalls).toEqual([]);
    expect(t.row('conv-1').serviceSet).toBe('e2e');
    expect(t.logs.some((l) => l.includes('connectors-read-failed-again'))).toBe(false);
    await t.emitTurnEnd(t.opens[2]!.sessionId, 'conv-1', 'req-3', 'assistant');
    await p3;
  });

  it('a clear for a vanished set resets the keep: fail (kept), set gone (cleared), set back, fail is kept, not cleared', async () => {
    // Calls to connectors:list-effective: 1 (turn 1's spawn) fails, 2 works, 3 fails.
    const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } }, listEffectiveThrowsOn: [1, 3] });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-1'), 'req-1 queued');
    expect(t.setServiceSetCalls).toEqual([]); // kept, and marked
    await t.emitTurnEnd('s-1', 'conv-1', 'req-1', 'assistant');
    await p1;

    // The conversation now names a set no connector offers. The next spawn reads fine, so it is gone: cleared, unmarked.
    t.row('conv-1').serviceSet = 'old-set';
    const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
    expect(t.opens).toHaveLength(2);
    expect(t.setServiceSetCalls).toEqual([{ conversationId: 'conv-1', userId: AGENT.ownerId, serviceSet: null }]);
    expect(t.row('conv-1').serviceSet).toBeNull();
    await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-2', 'assistant');
    await p2;

    // The set comes back and the next spawn's read fails: that is the FIRST failed read since the clear, so it is kept.
    t.row('conv-1').serviceSet = 'e2e';
    const p3 = t.invoke('placeholder', 'conv-1', 'req-3');
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-3'), 'req-3 queued');
    expect(t.opens).toHaveLength(3);
    expect(t.opens[2]!.services).toBeUndefined();
    expect(t.setServiceSetCalls).toHaveLength(1); // no second write
    expect(t.row('conv-1').serviceSet).toBe('e2e');
    expect(t.logs.filter((l) => l.includes('service_set_dropped') && l.includes('"connectors-read-failed"'))).toHaveLength(2);
    expect(t.logs.some((l) => l.includes('connectors-read-failed-again'))).toBe(false);
    await t.emitTurnEnd(t.opens[2]!.sessionId, 'conv-1', 'req-3', 'assistant');
    await p3;
  });

  it('a clear whose write fails keeps the mark: the next failed read retries the clear instead of keeping again', async () => {
    // Every read fails. Turn 1 keeps the set. Turn 2's clear write (call 1) throws. Turn 3 must try the clear again.
    const t = await setup({
      rows: { 'conv-1': { serviceSet: 'e2e' } },
      listEffectiveThrowsOn: 'always',
      setServiceSetThrowsOn: 1,
    });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-1'), 'req-1 queued');
    await t.emitTurnEnd('s-1', 'conv-1', 'req-1', 'assistant');
    await p1;

    const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
    expect(t.setServiceSetCalls).toHaveLength(1);
    expect(t.row('conv-1').serviceSet).toBe('e2e'); // the write failed: the row still names the set
    await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-2', 'assistant');
    await p2;

    // The row still has the set, so the sandbox is retired again and the next read fails again: still marked, so cleared (this write works).
    const p3 = t.invoke('placeholder', 'conv-1', 'req-3');
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-3'), 'req-3 queued');
    expect(t.setServiceSetCalls).toHaveLength(2);
    expect(t.row('conv-1').serviceSet).toBeNull();
    expect(t.logs.filter((l) => l.includes('service_set_dropped') && l.includes('"connectors-read-failed"'))).toHaveLength(1);
    expect(t.logs.filter((l) => l.includes('service_set_dropped') && l.includes('connectors-read-failed-again'))).toHaveLength(2);
    await t.emitTurnEnd(t.opens[2]!.sessionId, 'conv-1', 'req-3', 'assistant');
    await p3;
  });

  it('(guard) a services:validate call that throws still clears the set: it would throw again on every turn', async () => {
    const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } } });
    t.h.bus.registerService('services:validate', 'test-validator', async () => { throw new Error('validator bug'); });
    const o1 = await t.invoke('s-1', 'conv-1', 'req-1');
    expect(o1).toMatchObject({ kind: 'terminated', reason: 'connector-services-internal' });
    expect(t.opens).toHaveLength(0);
    expect(t.setServiceSetCalls).toEqual([{ conversationId: 'conv-1', userId: AGENT.ownerId, serviceSet: null }]);
    expect(t.turnErrors.map((e) => e.reason)).toEqual(['connector-services-internal']);

    // Not stuck: the set is off, so the next turn folds no services, never calls
    // the throwing validator (it is only called when something folded), and opens.
    const p2 = t.invoke('s-2', 'conv-1', 'req-2');
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
    expect(t.opens).toHaveLength(1);
    expect(t.opens[0]!.services).toBeUndefined();
    expect(t.setServiceSetCalls).toHaveLength(1);
    await t.emitTurnEnd('s-2', 'conv-1', 'req-2', 'assistant');
    expect(await p2).toEqual({ kind: 'complete', messages: [] });
  });

  it("a restart whose new sandbox can't read the connectors continues without the set's services and keeps the set", async () => {
    const t = await setup({ listEffectiveThrowsOn: 2 });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.notes().length === 1, 'the host note');
    expect(t.opens[1]!.services).toBeUndefined();
    // The set is kept, not gone: the note says the connectors couldn't be read,
    // and only promises the next sandbox TRIES the services again.
    const note = t.notes()[0]!.entry.note as string;
    expect(note).toContain("couldn't be read");
    expect(note).toContain("the service set you asked for isn't on in this sandbox this time");
    expect(note).not.toContain('without services');
    expect(note).toContain('tries to start the services again');
    expect(note).toContain('the services are turned off');
    expect(note).not.toContain('keeps the set');
    expect(note).not.toContain('no longer available');
    await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-1', 'assistant');
    expect(await p1).toEqual({ kind: 'complete', messages: [] });
    expect(t.setServiceSetCalls.map((c) => c.serviceSet)).toEqual(['e2e']);
    expect(t.row('conv-1').serviceSet).toBe('e2e');
    expect(t.turnErrors).toEqual([]);
  });

  it("a restart's sandbox and the next message's sandbox both fail to read: the first keeps the set, the second turns it off", async () => {
    const t = await setup({ listEffectiveThrowsOn: [2, 3] });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.notes().length === 1, 'the host note');
    // The restart's sandbox: one failed read, so the hedged read-failed note and the set stays.
    expect(t.notes()[0]!.entry.note).toBe(SERVICE_SET_READ_FAILED_NOTE);
    expect(t.opens[1]!.services).toBeUndefined();
    expect(t.row('conv-1').serviceSet).toBe('e2e');
    expect(t.logs.some((l) => l.includes('connectors-read-failed') && !l.includes('-again'))).toBe(true);
    await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-1', 'assistant');
    expect(await p1).toEqual({ kind: 'complete', messages: [] });
    expect(t.setServiceSetCalls.map((c) => c.serviceSet)).toEqual(['e2e']);

    // The next message: the plain sandbox is retired for the set mismatch and the fresh spawn's read fails again.
    const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
    expect(t.opens).toHaveLength(3);
    expect(t.opens[2]!.services).toBeUndefined();
    expect(t.setServiceSetCalls.map((c) => c.serviceSet)).toEqual(['e2e', null]);
    expect(t.row('conv-1').serviceSet).toBeNull();
    expect(t.logs.some((l) => l.includes('service_set_dropped') && l.includes('connectors-read-failed-again'))).toBe(true);
    await t.emitTurnEnd(t.opens[2]!.sessionId, 'conv-1', 'req-2', 'assistant');
    expect(await p2).toEqual({ kind: 'complete', messages: [] });
    expect(t.turnErrors).toEqual([]);
  });
});

// TASK-1265 — a restart that fails before its new sandbox is open and has its
// note queued is undone: the set goes back off, as it was before. Once the note
// is queued the restart happened, and a failure after it keeps the set, as for
// any sandbox carrying it.
describe('TASK-1265: a failed restart turns the set off only if it failed before its note was queued', () => {
  it('(guard) TASK-1265: a restart whose new sandbox never opened turns the set back off, even when its spawn kept it over a failed connector read', async () => {
    // The restart's spawn can't read the connectors (call 2): it keeps the set, opens plain, and that open fails.
    const t = await setup({ listEffectiveThrowsOn: 2, openSessionThrowsOn: 2, openSessionPlainError: true });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    await t.endSegment('s-1', 'conv-1', 'req-1');
    expect(await p1).toMatchObject({ kind: 'terminated', reason: 'sandbox-open-failed' });
    expect(t.opens[1]!.services).toBeUndefined(); // no set in it, so R32 had nothing to clear
    expect(t.setServiceSetCalls.map((c) => c.serviceSet)).toEqual(['e2e', null]); // one clear: the swap's
    expect(t.row('conv-1').serviceSet).toBeNull();
  });

  it("TASK-1265: a restart that kept the set over a failed connector read keeps it when its runner then dies; the next message's sandbox starts the services", async () => {
    // connectors:list-effective calls: 1 (turn 1) works, 2 (the restart's spawn) fails, 3 (the next message) works.
    const t = await setup({ listEffectiveThrowsOn: 2 });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.notes().length === 1, 'the host note');
    expect(t.notes()[0]!.entry.note).toBe(SERVICE_SET_READ_FAILED_NOTE);
    const fresh = t.opens[1]!.sessionId;
    await t.handles.get(fresh)!.handle.kill(); // opened, then the runner dies before the turn ends
    expect(await p1).toMatchObject({ kind: 'terminated', reason: 'sandbox-exit-before-chat-end' });
    expect(t.setServiceSetCalls.map((c) => c.serviceSet)).toEqual(['e2e']);
    expect(t.row('conv-1').serviceSet).toBe('e2e');
    const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
    expect(t.opens).toHaveLength(3);
    expect(t.opens[2]!.services?.map((s) => s.name)).toEqual(['mongo']);
    await t.emitTurnEnd(t.opens[2]!.sessionId, 'conv-1', 'req-2', 'assistant');
    expect(await p2).toEqual({ kind: 'complete', messages: [] });
  });

  it("(guard) TASK-1265: a restart whose note could not be queued is undone; a message waiting on the opening gets a fresh sandbox, not the killed one", async () => {
    // The note's queue fails, so the new sandbox is killed before the agent
    // hears of its services. On the k8s `pod` backend kill() returns at once
    // and `exited` comes after a grace period: the killed sandbox still looks
    // alive and warm when the waiting message is released.
    let release!: () => void;
    const until = new Promise<void>((r) => { release = r; });
    const ref: { t?: Awaited<ReturnType<typeof setup>>; exitNow?: () => Promise<void> } = {};
    const t = await setup({
      openGate: { on: 2, until },
      onQueueWork: (q) => {
        if (q.entry.type !== 'host-note') return;
        const hk = ref.t!.handles.get(q.sessionId)!;
        ref.exitNow = hk.handle.kill;
        hk.handle.kill = async () => { hk.state.kills += 1; };
        throw new Error('inbox write failed');
      },
    });
    ref.t = t;
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    await t.endSegment('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.opens.length === 2, 'the restart opening');
    const killed = t.opens[1]!.sessionId;
    t.row('conv-1').activeReqId = 'req-2'; // channel-web's POST bind
    const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
    for (let i = 0; i < 20; i++) await flush();
    expect(t.opens).toHaveLength(2); // req-2 waits on the opening (C1)
    release();
    expect(await p1).toMatchObject({ kind: 'terminated', reason: 'queue-work-failed' });
    expect(t.opens[1]!.services?.map((s) => s.name)).toEqual(['mongo']);
    expect(t.setServiceSetCalls.map((c) => c.serviceSet)).toEqual(['e2e', null]);
    expect(t.row('conv-1').serviceSet).toBeNull();
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
    const q2 = t.queued.find((q) => q.entry.reqId === 'req-2')!;
    expect(q2.sessionId).not.toBe(killed);
    expect(t.opens).toHaveLength(3);
    await ref.exitNow!(); // the pod finally goes
    await t.emitTurnEnd(q2.sessionId, 'conv-1', 'req-2', 'assistant');
    expect(await p2).toEqual({ kind: 'complete', messages: [] });
    expect(t.turnErrors.filter((e) => e.reqId === 'req-2')).toEqual([]);
  });
});

// ---- Final review C3: on-demand services are off unless a preset turns them on ----
describe('restart_with_services: the on-demand switch (C3)', () => {
  it('unset, on-demand services are OFF: no set folds, the tool refuses, no tool is offered', async () => {
    const t = await setup({ onDemandConfig: 'omit', rows: { 'conv-1': { serviceSet: 'e2e' } } });
    expect(t.registeredTools).toEqual([]);
    const p = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the message');
    expect(t.opens[0]!.services).toBeUndefined();
    const r = await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' });
    expect(r).toEqual({ ok: false, message: expect.stringContaining('turned off on this host') });
    await t.emitTurnEnd('s-1', 'conv-1', 'req-1', 'assistant');
    await p;
  });

  it('enabled: false offers neither tool', async () => {
    const t = await setup({ enabled: false });
    expect(t.registeredTools).toEqual([]);
  });

  it('enabled: true offers both tools', async () => {
    const t = await setup();
    expect(t.registeredTools.sort()).toEqual([RESTART_WITH_SERVICES, STOP_SERVICES].sort());
  });

  it('refuses enabled without keepAlive at init (the restart needs a warm sandbox to swap)', async () => {
    await expect(setup({ keepAlive: false })).rejects.toThrow(/onDemandServices\.enabled requires keepAlive/);
    // Off, keepAlive doesn't matter.
    await expect(setup({ keepAlive: false, enabled: false })).resolves.toBeDefined();
  });
});

// ---- TASK-1240: the agent hears which service failed, at its next sandbox ----
describe('restart_with_services: a failed services open is told to the agent (TASK-1240)', () => {
  const NOTICE = "service set didn't start";
  /** A sandbox exits (its runner ended): the conversation's next turn spawns fresh. */
  async function exitSandbox(t: Awaited<ReturnType<typeof setup>>, sessionId: string): Promise<void> {
    await t.handles.get(sessionId)!.handle.kill();
    await flush();
  }
  /** Invoke, wait until the request's message is queued, and return the open it spawned. */
  async function spawnTurn(
    t: Awaited<ReturnType<typeof setup>>, reqId: string, source?: AgentContextSource,
  ): Promise<{ p: Promise<AgentOutcome>; open: (typeof t.opens)[number] }> {
    const before = t.opens.length;
    const p = t.invoke(`placeholder-${reqId}`, 'conv-1', reqId, source);
    await waitFor(() => t.queued.some((q) => q.entry.reqId === reqId), `${reqId} queued`);
    expect(t.opens).toHaveLength(before + 1); // a fresh sandbox, not a routed turn
    return { p, open: t.opens.at(-1)! };
  }
  async function endTurn(t: Awaited<ReturnType<typeof setup>>, sessionId: string, reqId: string, p: Promise<AgentOutcome>) {
    await t.emitTurnEnd(sessionId, 'conv-1', reqId, 'assistant');
    expect(await p).toEqual({ kind: 'complete', messages: [] });
  }

  it('a failed restart tells the agent at its next sandbox which service failed, without the path (TASK-1240)', async () => {
    const t = await setup({ openSessionThrowsOn: 2 });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.queued.length === 1, 'the first message');
    expect(t.opens[0]!.augment).not.toContain(NOTICE);
    expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
    await t.endSegment('s-1', 'conv-1', 'req-1');
    expect(await p1).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });

    const next = await spawnTurn(t, 'req-3');
    expect(next.open).toBe(t.opens[2]);
    expect(next.open.services).toBeUndefined();
    expect(next.open.augment).toContain('"e2e"');
    expect(next.open.augment).toContain('dev service "mongo" failed (read-only filesystem)');
    expect(next.open.augment).not.toContain('/data/db');
    await endTurn(t, next.open.sessionId, 'req-3', next.p);

    // Told once: the sandbox after that one hears nothing more.
    await exitSandbox(t, next.open.sessionId);
    const after = await spawnTurn(t, 'req-4');
    expect(after.open.augment).not.toContain(NOTICE);
    await endTurn(t, after.open.sessionId, 'req-4', after.p);
  });

  it('R32 plain path: a sandbox carrying the set that fails to open tells the agent at the next sandbox', async () => {
    const t = await setup({ openSessionThrowsOn: 1, rows: { 'conv-1': { serviceSet: 'e2e' } } });
    expect(await t.invoke('s-1', 'conv-1', 'req-1')).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });
    expect(t.opens[0]!.augment).not.toContain(NOTICE);
    const next = await spawnTurn(t, 'req-2');
    expect(t.opens[1]!.augment).toContain('dev service "mongo" failed');
    expect(next.open.augment).not.toContain('/data/db');
    await endTurn(t, next.open.sessionId, 'req-2', next.p);
  });

  it('an outsider\'s turn neither hears nor consumes the notice', async () => {
    const t = await setup({ openSessionThrowsOn: 1, rows: { 'conv-1': { serviceSet: 'e2e' } } });
    await t.invoke('s-1', 'conv-1', 'req-1'); // R32: the set's sandbox fails to open

    const outsider = await spawnTurn(t, 'req-2', 'external');
    expect(outsider.open.augment).not.toContain(NOTICE);
    expect(outsider.open.augment).not.toContain('mongo" failed');
    await endTurn(t, outsider.open.sessionId, 'req-2', outsider.p);
    await exitSandbox(t, outsider.open.sessionId);

    // The next member's turn still hears it.
    const member = await spawnTurn(t, 'req-3');
    expect(member.open.augment).toContain('dev service "mongo" failed (read-only filesystem)');
    await endTurn(t, member.open.sessionId, 'req-3', member.p);
  });

  it('a failed open with no diagnosis still tells the agent the set was turned off', async () => {
    const t = await setup({
      openSessionThrowsOn: 1, openSessionPlainError: true, rows: { 'conv-1': { serviceSet: 'e2e' } },
    });
    expect(await t.invoke('s-1', 'conv-1', 'req-1')).toMatchObject({ kind: 'terminated', reason: 'sandbox-open-failed' });
    expect(t.row('conv-1').serviceSet).toBeNull();
    const next = await spawnTurn(t, 'req-2');
    expect(next.open.augment).toContain(
      'The last sandbox this conversation opened with the "e2e" service set didn\'t start, so the set was ' +
        'turned off and this sandbox has none of its services. Tell the person before calling ' +
        'restart_with_services again.',
    );
    expect(next.open.augment).not.toContain('boom');
    await endTurn(t, next.open.sessionId, 'req-2', next.p);
  });

  it('a sandbox in first-run setup leaves the notice for the first sandbox that can hear it', async () => {
    // Bootstrap mode: the runner shows only the bootstrap augment, never the
    // system-prompt augment the notice rides, so that sandbox must not spend it.
    const identityBootstrap: { current: 'none' | 'pending' | 'done' } = { current: 'pending' };
    const t = await setup({ openSessionThrowsOn: 1, rows: { 'conv-1': { serviceSet: 'e2e' } }, identityBootstrap });
    expect(await t.invoke('s-1', 'conv-1', 'req-1')).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });

    const setupTurn = await spawnTurn(t, 'req-2');
    expect(setupTurn.open.bootstrap).toBe(true);
    expect(setupTurn.open.augment).not.toContain(NOTICE);
    await endTurn(t, setupTurn.open.sessionId, 'req-2', setupTurn.p);

    // First-run setup is done: the next sandbox opens in normal mode and hears it.
    identityBootstrap.current = 'done';
    await exitSandbox(t, setupTurn.open.sessionId);
    const normal = await spawnTurn(t, 'req-3');
    expect(normal.open.bootstrap).toBeUndefined();
    expect(normal.open.augment).toContain('dev service "mongo" failed (read-only filesystem)');
    await endTurn(t, normal.open.sessionId, 'req-3', normal.p);
  });

  it('a failed open that carried no service set leaves no notice', async () => {
    const t = await setup({ openSessionThrowsOn: 1 });
    expect(await t.invoke('s-1', 'conv-1', 'req-1')).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });
    expect(t.opens[0]!.services).toBeUndefined();
    const next = await spawnTurn(t, 'req-2');
    expect(next.open.augment).not.toContain(NOTICE);
    await endTurn(t, next.open.sessionId, 'req-2', next.p);
  });

  it('a sandbox that folds the failed set again is not told it has none of its services, and the notice goes', async () => {
    const t = await setup({ openSessionThrowsOn: 1, rows: { 'conv-1': { serviceSet: 'e2e' } } });
    await t.invoke('s-1', 'conv-1', 'req-1'); // R32: the set's sandbox fails to open
    expect(t.row('conv-1').serviceSet).toBeNull();
    // The write that turns the set off didn't land (or a restart turned it back
    // on): the member's next sandbox folds `e2e` while the notice is stored.
    t.row('conv-1').serviceSet = 'e2e';

    // A member's sandbox folds the set and opens fine: telling it "this sandbox
    // has none of its services" would be false. The set starts now, so the
    // notice is gone for good.
    const member = await spawnTurn(t, 'req-2');
    expect(member.open.services?.map((s) => s.name)).toEqual(['mongo']);
    expect(member.open.augment).not.toContain(NOTICE);
    expect((await t.tool(STOP_SERVICES, member.open.sessionId, 'conv-1', {})).ok).toBe(true);
    await endTurn(t, member.open.sessionId, 'req-2', member.p);

    const plain = await spawnTurn(t, 'req-3'); // the set is off again: a fresh sandbox without it
    expect(plain.open.services).toBeUndefined();
    expect(plain.open.augment).not.toContain(NOTICE);
    await endTurn(t, plain.open.sessionId, 'req-3', plain.p);
  });

  it('an outsider\'s successful open of the failed set retires the notice for every later turn', async () => {
    // Review repro: (1) a member's sandbox carrying `e2e` fails to open (R32);
    // (2) an outsider's restart_with_services opens `e2e` fine; (3) the set is
    // turned off; (4) the member's next sandbox must not be told "mongo failed".
    const t = await setup({ openSessionThrowsOn: 1, rows: { 'conv-1': { serviceSet: 'e2e' } } });
    await t.invoke('s-1', 'conv-1', 'req-1'); // R32: the notice is recorded
    const outsider = await spawnTurn(t, 'req-2', 'external');
    expect((await t.tool(RESTART_WITH_SERVICES, outsider.open.sessionId, 'conv-1', { set: 'e2e' }, 'external')).ok).toBe(true);
    await t.endSegment(outsider.open.sessionId, 'conv-1', 'req-2');
    await waitFor(() => t.notes().length === 1, 'the restart note');
    const restarted = t.opens.at(-1)!;
    expect(restarted.services?.map((s) => s.name)).toEqual(['mongo']);
    expect(restarted.augment).not.toContain(NOTICE);
    // The set goes off again (the outsider's stop_services).
    expect((await t.tool(STOP_SERVICES, restarted.sessionId, 'conv-1', {}, 'external')).ok).toBe(true);
    await endTurn(t, restarted.sessionId, 'req-2', outsider.p);

    const member = await spawnTurn(t, 'req-3');
    expect(member.open.services).toBeUndefined();
    expect(member.open.augment).not.toContain(NOTICE);
    expect(member.open.augment).not.toContain('mongo" failed');
    await endTurn(t, member.open.sessionId, 'req-3', member.p);
  });

  it('a first-run-setup sandbox that opens the failed set fine retires the notice too', async () => {
    const identityBootstrap: { current: 'none' | 'pending' | 'done' } = { current: 'pending' };
    const t = await setup({ openSessionThrowsOn: 1, rows: { 'conv-1': { serviceSet: 'e2e' } }, identityBootstrap });
    await t.invoke('s-1', 'conv-1', 'req-1'); // R32: the notice is recorded, the set off
    t.row('conv-1').serviceSet = 'e2e'; // the set comes back on (a restart elsewhere, say)
    const setupTurn = await spawnTurn(t, 'req-2');
    expect(setupTurn.open.bootstrap).toBe(true);
    expect(setupTurn.open.services?.map((s) => s.name)).toEqual(['mongo']);
    await endTurn(t, setupTurn.open.sessionId, 'req-2', setupTurn.p);

    identityBootstrap.current = 'done';
    t.row('conv-1').serviceSet = null; // and goes off again
    await exitSandbox(t, setupTurn.open.sessionId);
    const normal = await spawnTurn(t, 'req-3');
    expect(normal.open.bootstrap).toBeUndefined();
    expect(normal.open.services).toBeUndefined();
    expect(normal.open.augment).not.toContain(NOTICE);
    await endTurn(t, normal.open.sessionId, 'req-3', normal.p);
  });

  it('a newer failure recorded while a notified sandbox opens survives that open', async () => {
    let release!: () => void;
    const until = new Promise<void>((r) => { release = r; });
    const t = await setup({
      openSessionThrowsOn: [1, 3], openGate: { on: 2, until }, rows: { 'conv-1': { serviceSet: 'e2e' } },
    });
    await t.invoke('s-1', 'conv-1', 'req-1'); // R32: the first notice
    const p2 = t.invoke('placeholder-req-2', 'conv-1', 'req-2');
    await waitFor(() => t.opens.length === 2, 'req-2 opening, held');
    expect(t.opens[1]!.augment).toContain('dev service "mongo" failed');

    // Meanwhile the set comes back on (an outsider's restart, say) and another
    // sandbox of the conversation carrying it fails too: a newer notice.
    t.row('conv-1').serviceSet = 'e2e';
    expect(await t.invoke('placeholder-req-3', 'conv-1', 'req-3')).toMatchObject({
      kind: 'terminated', reason: 'dev-service-failed',
    });
    expect(t.opens).toHaveLength(3);
    expect(t.opens[2]!.services?.map((s) => s.name)).toEqual(['mongo']);
    expect(t.row('conv-1').serviceSet).toBeNull();

    // req-2's open succeeds: it consumes only the notice it was given.
    release();
    await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
    await endTurn(t, t.opens[1]!.sessionId, 'req-2', p2);
    await exitSandbox(t, t.opens[1]!.sessionId);
    const next = await spawnTurn(t, 'req-4');
    expect(next.open.augment).toContain('dev service "mongo" failed');
    await endTurn(t, next.open.sessionId, 'req-4', next.p);
  });

  // ---- TASK-1267: the agent hears why its conversation's set is off, or kept for a turn ----
  describe('TASK-1267: a set a spawn turned off or kept, or that failed to fold, is told to the agent', () => {
    /**
     * The line a sandbox hears: `reqId` names the spawn that found the cause
     * and is hearing it; without one, a later sandbox's (past-tense) line.
     */
    const line = (set: string, cause: NonNullable<ServiceSetFailure['cause']>, reqId?: string) =>
      reqId !== undefined
        ? serviceSetFailurePromptLine({ set, cause, reqId }, { reqId })
        : serviceSetFailurePromptLine({ set, cause });

    it('a set no connector offers any more is turned off, and the sandbox answering is told, once', async () => {
      const t = await setup({ rows: { 'conv-1': { serviceSet: 'old-set' } } });
      const first = await spawnTurn(t, 'req-1');
      expect(t.row('conv-1').serviceSet).toBeNull();
      expect(first.open.augment).toContain(line('old-set', 'set-unavailable'));
      await endTurn(t, first.open.sessionId, 'req-1', first.p);
      await exitSandbox(t, first.open.sessionId);
      const next = await spawnTurn(t, 'req-2');
      expect(next.open.augment).not.toContain('"old-set"');
      await endTurn(t, next.open.sessionId, 'req-2', next.p);
    });

    it('a set whose connector now runs it always-on is told as turned off, with no claim that the sandbox lacks it', async () => {
      const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } }, connectorMode: 'always' });
      const first = await spawnTurn(t, 'req-1');
      expect(first.open.services?.map((s) => s.name)).toEqual(['mongo']);
      expect(first.open.augment).toContain(line('e2e', 'set-unavailable'));
      expect(first.open.augment).not.toMatch(/none of its services|without services/);
      await endTurn(t, first.open.sessionId, 'req-1', first.p);
    });

    it('a failed connector read keeps the set and says so; the next sandbox starts it and hears nothing', async () => {
      const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } }, listEffectiveThrowsOn: 1 });
      const first = await spawnTurn(t, 'req-1');
      expect(t.row('conv-1').serviceSet).toBe('e2e');
      expect(first.open.augment).toContain(line('e2e', 'connectors-read-failed', 'req-1'));
      await endTurn(t, first.open.sessionId, 'req-1', first.p);
      const next = await spawnTurn(t, 'req-2'); // routing retires the plain sandbox for the set mismatch
      expect(next.open.services?.map((s) => s.name)).toEqual(['mongo']);
      expect(next.open.augment).not.toContain("couldn't be read");
      await endTurn(t, next.open.sessionId, 'req-2', next.p);
    });

    it('a second failed read in a row turns the set off and says so', async () => {
      const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } }, listEffectiveThrowsOn: 'always' });
      const first = await spawnTurn(t, 'req-1');
      await endTurn(t, first.open.sessionId, 'req-1', first.p);
      const second = await spawnTurn(t, 'req-2');
      expect(t.row('conv-1').serviceSet).toBeNull();
      expect(second.open.augment).toContain(line('e2e', 'connectors-read-failed-again', 'req-2'));
      expect(second.open.augment).not.toContain('The set is still on');
      await endTurn(t, second.open.sessionId, 'req-2', second.p);
    });

    it('a clear whose write failed tells nothing yet; the re-spawn whose clear lands tells it', async () => {
      const t = await setup({ rows: { 'conv-1': { serviceSet: 'old-set' } }, setServiceSetThrowsOn: 1 });
      const first = await spawnTurn(t, 'req-1');
      expect(t.row('conv-1').serviceSet).toBe('old-set');
      expect(first.open.augment).not.toContain('"old-set"');
      await endTurn(t, first.open.sessionId, 'req-1', first.p);
      const next = await spawnTurn(t, 'req-2'); // the row still names the set: routing retires the plain sandbox
      expect(t.row('conv-1').serviceSet).toBeNull();
      expect(next.open.augment).toContain(line('old-set', 'set-unavailable'));
      await endTurn(t, next.open.sessionId, 'req-2', next.p);
    });

    it('a set that fails to fold (C2) is told at the next sandbox, once; an internal fold failure too', async () => {
      const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } }, alwaysOnCollision: true });
      expect(await t.invoke('s-1', 'conv-1', 'req-1')).toMatchObject({ kind: 'terminated', reason: 'connector-services-invalid' });
      const next = await spawnTurn(t, 'req-2');
      expect(next.open.augment).toContain(line('e2e', 'fold-failed'));
      await endTurn(t, next.open.sessionId, 'req-2', next.p);
      await exitSandbox(t, next.open.sessionId);
      const after = await spawnTurn(t, 'req-3');
      expect(after.open.augment).not.toContain("couldn't be set up");
      await endTurn(t, after.open.sessionId, 'req-3', after.p);

      const u = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } } });
      u.h.bus.registerService('services:validate', 'test-validator', async () => { throw new Error('validator bug'); });
      expect(await u.invoke('s-1', 'conv-1', 'req-1')).toMatchObject({ kind: 'terminated', reason: 'connector-services-internal' });
      const nextU = await spawnTurn(u, 'req-2');
      expect(nextU.open.augment).toContain(line('e2e', 'fold-failed'));
      await endTurn(u, nextU.open.sessionId, 'req-2', nextU.p);
    });

    it("an outsider's turn neither hears a dropped set's notice nor spends it", async () => {
      const t = await setup({ rows: { 'conv-1': { serviceSet: 'old-set' } } });
      const outsider = await spawnTurn(t, 'req-1', 'external');
      expect(t.row('conv-1').serviceSet).toBeNull();
      expect(outsider.open.augment).not.toContain('"old-set"');
      await endTurn(t, outsider.open.sessionId, 'req-1', outsider.p);
      await exitSandbox(t, outsider.open.sessionId);
      const member = await spawnTurn(t, 'req-2');
      expect(member.open.augment).toContain(line('old-set', 'set-unavailable'));
      await endTurn(t, member.open.sessionId, 'req-2', member.p);
    });

    // Round-3 review: a write of null to a set that's already off changes
    // nothing, so a "turned off" notice nobody heard yet is still true.
    it("a turned-off notice an outsider didn't hear survives the outsider's stop of a set that's already off", async () => {
      const t = await setup({ rows: { 'conv-1': { serviceSet: 'old-set' } } });
      const outsider = await spawnTurn(t, 'req-1', 'external'); // drops old-set: set-unavailable, not heard
      expect(t.row('conv-1').serviceSet).toBeNull();
      expect((await t.tool(STOP_SERVICES, outsider.open.sessionId, 'conv-1', {}, 'external')).ok).toBe(true);
      await endTurn(t, outsider.open.sessionId, 'req-1', outsider.p);
      await exitSandbox(t, outsider.open.sessionId);
      const member = await spawnTurn(t, 'req-2');
      expect(member.open.augment).toContain(line('old-set', 'set-unavailable'));
      await endTurn(t, member.open.sessionId, 'req-2', member.p);
    });

    it("a second-failed-read notice an outsider didn't hear survives the outsider's stop of the set it turned off", async () => {
      const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } }, listEffectiveThrowsOn: [1, 2] });
      const first = await spawnTurn(t, 'req-1', 'external'); // read #1 fails: kept, not heard
      await endTurn(t, first.open.sessionId, 'req-1', first.p);
      await exitSandbox(t, first.open.sessionId);
      const second = await spawnTurn(t, 'req-2', 'external'); // read #2 fails: turned off, not heard
      expect(t.row('conv-1').serviceSet).toBeNull();
      expect((await t.tool(STOP_SERVICES, second.open.sessionId, 'conv-1', {}, 'external')).ok).toBe(true);
      await endTurn(t, second.open.sessionId, 'req-2', second.p);
      await exitSandbox(t, second.open.sessionId);
      const member = await spawnTurn(t, 'req-3'); // the read works
      expect(member.open.augment).toContain(line('e2e', 'connectors-read-failed-again'));
      await endTurn(t, member.open.sessionId, 'req-3', member.p);
    });

    it("(guard) a notice goes only with a write that lands: a restart whose claim write fails leaves it for the next member", async () => {
      const t = await setup({ setServiceSetThrowsOn: 2 });
      const pA = t.invoke('s-a', 'conv-1', 'req-1'); // the member's sandbox, no set: offers e2e
      await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-1'), 'req-1 queued');
      // An outsider's sandbox of the conversation drops old-set (write #1 lands): not heard.
      t.row('conv-1').activeSessionId = null;
      t.row('conv-1').serviceSet = 'old-set';
      const pB = t.invoke('s-b', 'conv-1', 'req-2', 'external');
      await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
      expect(t.row('conv-1').serviceSet).toBeNull();
      expect(t.opens[1]!.augment).not.toContain('"old-set"');
      // The member asks for e2e; the claim's write (#2) fails, so nothing changed.
      expect((await t.tool(RESTART_WITH_SERVICES, 's-a', 'conv-1', { set: 'e2e' })).ok).toBe(false);
      // The claim did reach its write (and it failed): the drop's null, then e2e.
      expect(t.setServiceSetCalls.map((c) => c.serviceSet)).toEqual([null, 'e2e']);
      expect(t.row('conv-1').serviceSet).toBeNull();
      await t.emitTurnEnd('s-a', 'conv-1', 'req-1', 'assistant');
      await pA;
      await t.emitTurnEnd('s-b', 'conv-1', 'req-2', 'assistant');
      await pB;
      await exitSandbox(t, 's-a');
      await exitSandbox(t, 's-b');
      const member = await spawnTurn(t, 'req-3');
      expect(member.open.augment).toContain(line('old-set', 'set-unavailable'));
      await endTurn(t, member.open.sessionId, 'req-3', member.p);
    });

    it("a restart's own drop is told by its note, not again by the prompt", async () => {
      const t = await setup({ listEffectiveThrowsOn: 2 });
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'the first message');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.notes().length === 1, 'the host note');
      expect(t.notes()[0]!.entry.note).toBe(SERVICE_SET_READ_FAILED_NOTE);
      expect(t.opens[1]!.augment).not.toContain("couldn't be read");
      await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-1', 'assistant');
      expect(await p1).toEqual({ kind: 'complete', messages: [] });
      const next = await spawnTurn(t, 'req-2');
      expect(next.open.services?.map((s) => s.name)).toEqual(['mongo']);
      expect(next.open.augment).not.toContain("couldn't be read");
      await endTurn(t, next.open.sessionId, 'req-2', next.p);
    });

    it("a restart whose spawn finds the connectors unreadable a second time gets the AGAIN note, and the set is off", async () => {
      const t = await setup({ listEffectiveThrowsOn: [2, 3] });
      const pA = t.invoke('s-a', 'conv-1', 'req-1'); // read #1 works: offers e2e; stays busy
      await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-1'), 'req-1 queued');
      expect(t.opens[0]!.sessionId).toBe('s-a');
      // A second sandbox of the conversation (the row no longer names s-a), set on, read #2 fails: kept + marked.
      t.row('conv-1').activeSessionId = null;
      t.row('conv-1').serviceSet = 'e2e';
      const pB = t.invoke('s-b', 'conv-1', 'req-2');
      await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
      expect(t.opens).toHaveLength(2);
      expect(t.row('conv-1').serviceSet).toBe('e2e');
      // s-a's agent turns the set off and asks for it again: the restart's read #3 fails too.
      expect((await t.tool(STOP_SERVICES, 's-a', 'conv-1', {})).ok).toBe(true);
      expect((await t.tool(RESTART_WITH_SERVICES, 's-a', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.endSegment('s-a', 'conv-1', 'req-1');
      await waitFor(() => t.notes().length === 1, 'the host note');
      expect(t.notes()[0]!.entry.note).toBe(SERVICE_SET_READ_FAILED_AGAIN_NOTE);
      expect(t.row('conv-1').serviceSet).toBeNull();
      expect(t.opens.at(-1)!.augment).not.toContain("couldn't be read");
      await t.emitTurnEnd(t.opens.at(-1)!.sessionId, 'conv-1', 'req-1', 'assistant');
      await pA;
      await t.emitTurnEnd('s-b', 'conv-1', 'req-2', 'assistant');
      await pB;
    });

    // A read-failed notice not heard by the sandbox whose spawn found it
    // reaches a later sandbox, whose own read may have worked: that one is
    // told in the past tense, never "when this sandbox opened, so it may be
    // missing some of them" (review finding).
    it("a second failed read on an outsider's turn reaches the next member sandbox in the past tense: its read worked", async () => {
      const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } }, listEffectiveThrowsOn: [1, 2] });
      const first = await spawnTurn(t, 'req-1'); // member: one failed read, the set kept, told
      expect(first.open.augment).toContain(line('e2e', 'connectors-read-failed', 'req-1'));
      await endTurn(t, first.open.sessionId, 'req-1', first.p);
      await exitSandbox(t, first.open.sessionId);
      const outsider = await spawnTurn(t, 'req-2', 'external'); // second failed read: cleared, not heard
      expect(t.row('conv-1').serviceSet).toBeNull();
      expect(outsider.open.augment).not.toContain('"e2e"');
      await endTurn(t, outsider.open.sessionId, 'req-2', outsider.p);
      await exitSandbox(t, outsider.open.sessionId);
      const member = await spawnTurn(t, 'req-3'); // the third read works
      expect(member.open.augment).toContain('Service sets you can start with restart_with_services: "e2e"');
      expect(member.open.augment).toContain(line('e2e', 'connectors-read-failed-again'));
      expect(member.open.augment).not.toMatch(/may be missing|when this sandbox opened/);
      await endTurn(t, member.open.sessionId, 'req-3', member.p);
    });

    it('a second failed read whose sandbox fails to open reaches the next sandbox in the past tense', async () => {
      const t = await setup({
        rows: { 'conv-1': { serviceSet: 'e2e' } }, listEffectiveThrowsOn: [1, 2],
        openSessionThrowsOn: 2, openSessionPlainError: true,
      });
      const first = await spawnTurn(t, 'req-1');
      await endTurn(t, first.open.sessionId, 'req-1', first.p);
      await exitSandbox(t, first.open.sessionId);
      expect(await t.invoke('placeholder-req-2', 'conv-1', 'req-2')).toMatchObject({ kind: 'terminated', reason: 'sandbox-open-failed' });
      expect(t.row('conv-1').serviceSet).toBeNull();
      const next = await spawnTurn(t, 'req-3'); // the third read works
      expect(next.open.augment).toContain(line('e2e', 'connectors-read-failed-again'));
      expect(next.open.augment).not.toMatch(/may be missing|when this sandbox opened/);
      await endTurn(t, next.open.sessionId, 'req-3', next.p);
    });

    it('a first-run-setup sandbox hears nothing; the first normal sandbox, whose read worked, hears it in the past tense', async () => {
      const identityBootstrap: { current: 'none' | 'pending' | 'done' } = { current: 'done' };
      const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } }, listEffectiveThrowsOn: [1, 2], identityBootstrap });
      const first = await spawnTurn(t, 'req-1');
      await endTurn(t, first.open.sessionId, 'req-1', first.p);
      await exitSandbox(t, first.open.sessionId);
      identityBootstrap.current = 'pending';
      const setupTurn = await spawnTurn(t, 'req-2');
      expect(setupTurn.open.bootstrap).toBe(true);
      expect(t.row('conv-1').serviceSet).toBeNull();
      expect(setupTurn.open.augment).not.toContain('"e2e"');
      await endTurn(t, setupTurn.open.sessionId, 'req-2', setupTurn.p);
      identityBootstrap.current = 'done';
      await exitSandbox(t, setupTurn.open.sessionId);
      const normal = await spawnTurn(t, 'req-3');
      expect(normal.open.augment).toContain(line('e2e', 'connectors-read-failed-again'));
      expect(normal.open.augment).not.toMatch(/may be missing|when this sandbox opened/);
      await endTurn(t, normal.open.sessionId, 'req-3', normal.p);
    });

    // A drop or keep notice describes the set's state. A later write of the
    // set (stop_services, a restart, another spawn's clear) can change that
    // state, so a notice nobody heard yet goes with it: a kept one on any
    // write, a turned-off one when a set is turned on (round-2 review, P1–P3).
    it("a kept notice an outsider didn't hear goes when the outsider stops the set: the next member isn't told it's still on", async () => {
      const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } }, listEffectiveThrowsOn: 1 });
      const outsider = await spawnTurn(t, 'req-1', 'external'); // the read fails: kept, not heard
      expect(t.row('conv-1').serviceSet).toBe('e2e');
      expect(outsider.open.augment).not.toContain('"e2e"');
      expect((await t.tool(STOP_SERVICES, outsider.open.sessionId, 'conv-1', {}, 'external')).ok).toBe(true);
      expect(t.row('conv-1').serviceSet).toBeNull();
      await endTurn(t, outsider.open.sessionId, 'req-1', outsider.p);
      await exitSandbox(t, outsider.open.sessionId);
      const member = await spawnTurn(t, 'req-2'); // the read works; the set is off
      expect(member.open.augment).toContain('Service sets you can start with restart_with_services: "e2e"');
      expect(member.open.augment).not.toContain("couldn't be read");
      expect(member.open.augment).not.toContain('The set is still on');
      await endTurn(t, member.open.sessionId, 'req-2', member.p);
    });

    it("a kept notice an outsider didn't hear goes when a member stops and restarts the set; the restart's AGAIN note stands alone", async () => {
      const t = await setup({ listEffectiveThrowsOn: [2, 3] });
      const pA = t.invoke('s-a', 'conv-1', 'req-1'); // the member's sandbox: read #1 works, offers e2e
      await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-1'), 'req-1 queued');
      // An outsider's sandbox of the conversation, set on, read #2 fails: kept + marked, not heard.
      t.row('conv-1').activeSessionId = null;
      t.row('conv-1').serviceSet = 'e2e';
      const pB = t.invoke('s-b', 'conv-1', 'req-2', 'external');
      await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
      expect(t.opens[1]!.augment).not.toContain('"e2e"');
      // The member stops the set and asks for it again: the restart's read #3 fails too.
      expect((await t.tool(STOP_SERVICES, 's-a', 'conv-1', {})).ok).toBe(true);
      expect((await t.tool(RESTART_WITH_SERVICES, 's-a', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.endSegment('s-a', 'conv-1', 'req-1');
      await waitFor(() => t.notes().length === 1, 'the host note');
      expect(t.notes()[0]!.entry.note).toBe(SERVICE_SET_READ_FAILED_AGAIN_NOTE);
      expect(t.row('conv-1').serviceSet).toBeNull();
      const restarted = t.opens.at(-1)!;
      expect(restarted.augment).not.toContain("couldn't be read");
      expect(restarted.augment).not.toContain('The set is still on');
      await t.emitTurnEnd(restarted.sessionId, 'conv-1', 'req-1', 'assistant');
      await pA;
      await t.emitTurnEnd('s-b', 'conv-1', 'req-2', 'assistant');
      await pB;
    });

    it("an AGAIN notice an outsider didn't hear goes when a member restarts the set; the restart's kept note stands alone", async () => {
      const t = await setup({ listEffectiveThrowsOn: [2, 3, 4] });
      const pA = t.invoke('s-a', 'conv-1', 'req-1'); // the member's sandbox: read #1 works, offers e2e
      await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-1'), 'req-1 queued');
      // Two outsider sandboxes of the conversation, set on: read #2 keeps it, read #3 turns it off.
      t.row('conv-1').activeSessionId = null;
      t.row('conv-1').serviceSet = 'e2e';
      const pB = t.invoke('s-b', 'conv-1', 'req-2', 'external');
      await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
      expect(t.row('conv-1').serviceSet).toBe('e2e');
      t.row('conv-1').activeSessionId = null;
      const pC = t.invoke('s-c', 'conv-1', 'req-3', 'external');
      await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-3'), 'req-3 queued');
      expect(t.opens).toHaveLength(3);
      expect(t.row('conv-1').serviceSet).toBeNull();
      expect(t.opens[2]!.augment).not.toContain('"e2e"');
      // The member asks for the set again: the restart's read #4 fails once, so the set is kept.
      expect((await t.tool(RESTART_WITH_SERVICES, 's-a', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.endSegment('s-a', 'conv-1', 'req-1');
      await waitFor(() => t.notes().length === 1, 'the host note');
      expect(t.notes()[0]!.entry.note).toBe(SERVICE_SET_READ_FAILED_NOTE);
      expect(t.row('conv-1').serviceSet).toBe('e2e');
      const restarted = t.opens.at(-1)!;
      expect(restarted.augment).not.toContain("couldn't be read");
      expect(restarted.augment).not.toContain('turned off');
      await t.emitTurnEnd(restarted.sessionId, 'conv-1', 'req-1', 'assistant');
      await pA;
      await t.emitTurnEnd('s-b', 'conv-1', 'req-2', 'assistant');
      await pB;
      await t.emitTurnEnd('s-c', 'conv-1', 'req-3', 'assistant');
      await pC;
    });
  });
});

// ---- TASK-1226: a cold spawn's late bind (step 7) never takes the row back ----
describe('TASK-1226: a cold spawn keeps a newer binding', () => {
  const userMessageQueued = (t: Awaited<ReturnType<typeof setup>>, reqId: string): boolean =>
    t.queued.some((q) => q.entry.type === 'user-message' && q.entry.reqId === reqId);
  const keptNewer = (t: Awaited<ReturnType<typeof setup>>): boolean =>
    t.logs.some((l) => l.includes('conversation_bind_kept_newer') && l.includes('fresh'));

  it('a cold spawn keeps a newer binding that landed during its open', async () => {
    let release!: () => void;
    const t = await setup({ openGate: { on: 1, until: new Promise<void>((r) => { release = r; }) } });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.opens.length === 1, 'the open');
    // A newer request opened its own sandbox and bound it while this one opened.
    Object.assign(t.row('conv-1'), { activeSessionId: 's-newer', activeReqId: 'req-9' });
    release();
    await waitFor(() => userMessageQueued(t, 'req-1'), 'the message');

    expect(t.row('conv-1')).toMatchObject({ activeSessionId: 's-newer', activeReqId: 'req-9' });
    expect(keptNewer(t)).toBe(true);
    // Routing saw an unbound row, so step 7 makes exactly one try, on unbound.
    expect(
      t.binds.filter((b) => b.reqId === 'req-1' && b.expectedSessionId !== undefined).map((b) => b.expectedSessionId),
    ).toEqual([null]);
    await t.emitTurnEnd('s-1', 'conv-1', 'req-1', 'assistant');
    expect(await p1).toEqual({ kind: 'complete', messages: [] });
    expect(t.turnErrors).toEqual([]);
  });

  it('a cold spawn whose stale row is cleared during its open still binds (guard: the unbound-row try)', async () => {
    let release!: () => void;
    const t = await setup({
      rows: { 'conv-1': { activeSessionId: 's-stale', activeReqId: 'req-0' } }, // not alive
      openGate: { on: 1, until: new Promise<void>((r) => { release = r; }) },
    });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => t.opens.length === 1, 'the open');
    // The stale session's terminate (the idle reaper's clear) lands mid-open.
    Object.assign(t.row('conv-1'), { activeSessionId: null, activeReqId: null });
    release();
    await waitFor(() => userMessageQueued(t, 'req-1'), 'the message');

    expect(t.row('conv-1')).toMatchObject({ activeSessionId: 's-1', activeReqId: 'req-1' });
    expect(keptNewer(t)).toBe(false);
    await t.emitTurnEnd('s-1', 'conv-1', 'req-1', 'assistant');
    expect(await p1).toEqual({ kind: 'complete', messages: [] });
  });

  it('a spawn that retired the warm sandbox binds over its own retire bind', async () => {
    const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } } });
    const p1 = t.invoke('s-1', 'conv-1', 'req-1');
    await waitFor(() => userMessageQueued(t, 'req-1'), 'turn 1');
    expect((await t.tool(STOP_SERVICES, 's-1', 'conv-1', {})).ok).toBe(true);
    await t.emitTurnEnd('s-1', 'conv-1', 'req-1', 'assistant');
    await p1;

    // The set changed, so routing retires s-1: it binds s-2 first, then opens it.
    const p2 = t.invoke('s-2', 'conv-1', 'req-2');
    await waitFor(() => userMessageQueued(t, 'req-2'), 'turn 2');
    expect(t.terminated).toEqual(['s-1']);
    expect(t.binds.filter((b) => b.reqId === 'req-2' && b.expectedSessionId !== undefined)).toEqual([
      expect.objectContaining({ sessionId: 's-2', expectedSessionId: 's-2' }),
    ]);
    expect(t.row('conv-1')).toMatchObject({ activeSessionId: 's-2', activeReqId: 'req-2' });
    expect(keptNewer(t)).toBe(false);
    await t.emitTurnEnd('s-2', 'conv-1', 'req-2', 'assistant');
    expect(await p2).toEqual({ kind: 'complete', messages: [] });
  });
});
