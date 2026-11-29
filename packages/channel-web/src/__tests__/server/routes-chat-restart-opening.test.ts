// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { HookBus, makeAgentContext, type AgentContext } from '@ax/core';
import {
  createChatRouteHandlers,
  type RouteRequest,
  type RouteResponse,
} from '../../server/routes-chat';

/*
  TASK-1242: a message sent while a services restart opens its new sandbox.

  The walk (TASK-1223, check 10) timed a 73 s POST here and filed it as "the
  POST blocks until the new sandbox opens". The host never held it. This
  route answers 202 right after its bind and never awaits `agent:invoke`, and
  the wait for the opening sandbox (C1) is inside that turn
  (`runAgentInvokeTurn`'s routing). The walk's request reached the host only
  after the restarting turn ended (the correction at the end of
  deploy/kind/walks/2026-11-24-TASK-1223/REPORT.md).

  These tests pin the route's half: the sender gets its 202 while the turn is
  still parked at the opening. The orchestrator's half, the message answered in
  the new sandbox behind the opening note, is pinned by
  chat-orchestrator `restart-with-services.test.ts`, "a message during the
  restart open (C1)".
*/

const initCtx = makeAgentContext({
  sessionId: 'init', agentId: '@ax/channel-web', userId: 'system',
});

/** The sandbox the restart is opening; the swap's rebind (R19) already put it on the row. */
const OPENING_SESSION = 'restart-sandbox';

function fixture() {
  const order: string[] = [];
  const binds: unknown[] = [];
  const invokes: Array<{ ctx: AgentContext; input: unknown }> = [];
  const routed: string[] = [];
  const turnErrors: unknown[] = [];
  let release!: () => void;
  const opening = new Promise<void>((resolve) => { release = resolve; });
  const bus = new HookBus();
  bus.registerService('auth:require-user', 'test-auth', async () => ({
    user: { id: 'owner', isAdmin: false },
  }));
  bus.registerService('agents:resolve', 'test-agents', async (_ctx, input) => ({
    agent: { id: (input as { agentId: string }).agentId },
  }));
  bus.registerService('conversations:get', 'test-conversations', async () => ({
    conversation: {
      conversationId: 'conversation', userId: 'owner', agentId: 'agent', origin: 'web', title: null,
      activeSessionId: OPENING_SESSION, activeReqId: 'req-restarting',
      createdAt: '2026-11-29T00:00:00Z', updatedAt: '2026-11-29T00:00:00Z',
    },
    turns: [],
  }));
  bus.registerService('conversations:bind-session', 'test-conversations', async (_ctx, input) => {
    order.push('bind');
    binds.push(input);
  });
  // Stands in for the orchestrator, which parks the turn at the opening
  // sandbox before it routes (C1).
  bus.registerService('agent:invoke', 'test-orchestrator', async (ctx: AgentContext, input) => {
    order.push('invoke');
    invokes.push({ ctx, input });
    await opening;
    routed.push(ctx.reqId);
    return { kind: 'complete', messages: [] };
  });
  bus.subscribe('chat:turn-error', 'test-observer', async (_ctx, payload) => {
    turnErrors.push(payload);
    return undefined;
  });
  return {
    order, binds, invokes, routed, turnErrors,
    release: () => release(),
    handlers: createChatRouteHandlers({ bus, initCtx }),
  };
}

function request(text: string): RouteRequest {
  return {
    headers: {}, cookies: {}, query: {}, params: {}, signedCookie() { return null; },
    body: Buffer.from(JSON.stringify({
      conversationId: 'conversation', agentId: 'agent',
      contentBlocks: [{ type: 'text', text }],
    })),
  };
}

function response() {
  const value: { status?: number; json?: unknown; answers: number } = { answers: 0 };
  const res: RouteResponse = {
    status(status) { value.status = status; return res; },
    json(json) { value.answers += 1; value.json = json; },
    text() {}, end() {},
  };
  return { value, res };
}

/** 'answered' if `handling` settles within `ms`, else 'held'. */
async function settlesWithin(ms: number, handling: Promise<void>): Promise<'answered' | 'held'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      handling.then(() => 'answered' as const),
      new Promise<'held'>((resolve) => { timer = setTimeout(() => resolve('held'), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

describe('POST /api/chat/messages while a services restart opens its sandbox (TASK-1242)', () => {
  it('answers 202 within a second while the turn still waits for the opening sandbox', async () => {
    const t = fixture();
    const { res, value } = response();

    expect(await settlesWithin(1_000, t.handlers.postMessage(request('sent during the restart'), res))).toBe('answered');
    expect(value.status).toBe(202);
    expect(value.json).toEqual({ conversationId: 'conversation', reqId: expect.any(String) });
    const { reqId } = value.json as { reqId: string };

    // Bound first, keeping the opening sandbox on the row: C1 finds the opening by it.
    expect(t.binds).toEqual([
      expect.objectContaining({ conversationId: 'conversation', sessionId: OPENING_SESSION, reqId }),
    ]);
    // Dispatched, and still parked at the opening.
    await vi.waitFor(() => expect(t.invokes).toHaveLength(1));
    expect(t.order).toEqual(['bind', 'invoke']);
    expect(t.invokes[0]!.ctx).toMatchObject({ reqId, conversationId: 'conversation' });
    expect(t.invokes[0]!.input).toMatchObject({ message: { role: 'user', content: 'sent during the restart' } });
    expect(t.routed).toEqual([]);

    // The sandbox opens and the turn goes on. The sender was answered once, and nothing failed.
    t.release();
    await vi.waitFor(() => expect(t.routed).toEqual([reqId]));
    expect(t.binds).toHaveLength(1);
    expect(value.answers).toBe(1);
    expect(t.turnErrors).toEqual([]);
  });

  it('two sends in a row while a turn waits (a second tab, the API) are each answered at once', async () => {
    const t = fixture();
    const first = response();
    const second = response();

    expect(await settlesWithin(1_000, t.handlers.postMessage(request('from one tab'), first.res))).toBe('answered');
    expect(await settlesWithin(1_000, t.handlers.postMessage(request('from another'), second.res))).toBe('answered');
    expect([first.value.status, second.value.status]).toEqual([202, 202]);
    const reqIds = [first.value.json, second.value.json].map((json) => (json as { reqId: string }).reqId);
    expect(new Set(reqIds).size).toBe(2);
    expect(t.binds).toEqual(reqIds.map((reqId) =>
      expect.objectContaining({ conversationId: 'conversation', sessionId: OPENING_SESSION, reqId })));
    await vi.waitFor(() => expect(t.invokes).toHaveLength(2));
    expect(t.routed).toEqual([]);

    t.release();
    await vi.waitFor(() => expect([...t.routed].sort()).toEqual([...reqIds].sort()));
    expect([first.value.answers, second.value.answers]).toEqual([1, 1]);
    expect(t.turnErrors).toEqual([]);
  });
});
