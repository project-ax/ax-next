// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createLogger,
  HookBus,
  makeAgentContext,
  PluginError,
  type AgentContext,
} from '@ax/core';
import {
  bindActiveReqIdAuthoritative,
  createChatRouteHandlers,
  type RouteRequest,
  type RouteResponse,
} from '../../server/routes-chat';

// ---------------------------------------------------------------------------
// TASK-89 — the early bind of `active_req_id` is AUTHORITATIVE: it retries
// within a small budget, then signals failure (caller 503s the POST) rather
// than letting a reqId through whose `GET /api/chat/stream/:reqId` can never
// 200. These unit tests drive the helper against a real HookBus with a
// programmable `conversations:bind-session` so we can control fail-then-
// succeed / always-fail deterministically (the live-container route harness
// boots the REAL conversations plugin, which always binds first try — so the
// transient/never-establishes cases live here).
//
// Real timers: the whole budget is BIND_TOTAL_BUDGET_MS (400ms), so even the
// worst case (always-fail) returns well under a second.
// ---------------------------------------------------------------------------

const BIND = {
  conversationId: 'conv-1',
  reqId: 'req-abc',
  seenSessionId: 'sess-1',
  placeholderSessionId: 'sess-mine',
};
const UNAVAILABLE = { status: 503, error: 'bind-unavailable' };
const readsNothing = async (): Promise<never> => {
  throw new Error('the row is read again only after a conflict');
};

function ctx(lines: string[] = []): AgentContext {
  return makeAgentContext({
    sessionId: 'sess-1',
    agentId: 'agt-1',
    userId: 'user-1',
    conversationId: 'conv-1',
    reqId: 'req-abc',
    logger: createLogger({ reqId: 'req-abc', writer: (line) => { lines.push(line); } }),
  });
}

/** A HookBus with a `conversations:bind-session` whose handler is `impl`. */
function busWithBind(
  impl: (calls: number) => Promise<void>,
): { bus: HookBus; calls: () => number } {
  const bus = new HookBus();
  let n = 0;
  bus.registerService(
    'conversations:bind-session',
    'mock-conversations',
    async () => {
      n += 1;
      await impl(n);
    },
  );
  return { bus, calls: () => n };
}

describe('bindActiveReqIdAuthoritative (TASK-89)', () => {
  it('happy path: binds on the FIRST try, exactly one bind call', async () => {
    const { bus, calls } = busWithBind(async () => {
      // success
    });
    const refusal = await bindActiveReqIdAuthoritative(bus, ctx(), BIND, readsNothing);
    expect(refusal).toBeNull();
    expect(calls()).toBe(1);
  });

  it('transient-then-recovers: throws on first calls, succeeds within budget → 202-equivalent', async () => {
    // Fail the first two attempts (transient — e.g. read-after-write replica
    // lag right after the row was created/fetched in the same request), then
    // succeed. The helper must keep retrying within the budget and end bound.
    const { bus, calls } = busWithBind(async (call) => {
      if (call < 3) {
        throw new PluginError({
          code: 'not-found',
          plugin: 'mock-conversations',
          hookName: 'conversations:bind-session',
          message: 'transient: row not visible yet',
        });
      }
      // 3rd call succeeds.
    });
    const refusal = await bindActiveReqIdAuthoritative(bus, ctx(), BIND, readsNothing);
    expect(refusal).toBeNull();
    expect(calls()).toBe(3);
  });

  it('never-establishes: the bind always throws → 503 within the budget', async () => {
    const start = Date.now();
    const { bus, calls } = busWithBind(async () => {
      throw new PluginError({
        code: 'not-found',
        plugin: 'mock-conversations',
        hookName: 'conversations:bind-session',
        message: 'row genuinely absent',
      });
    });
    const refusal = await bindActiveReqIdAuthoritative(bus, ctx(), BIND, readsNothing);
    expect(refusal).toEqual(UNAVAILABLE);
    // It retried more than once (bounded retry, not single best-effort)…
    expect(calls()).toBeGreaterThan(1);
    // …and it stayed bounded — well under a wall-second.
    expect(Date.now() - start).toBeLessThan(2_000);
  });

  it('service absent: hasService=false → 503 immediately, no call attempted', async () => {
    const bus = new HookBus(); // no conversations:bind-session registered
    const refusal = await bindActiveReqIdAuthoritative(bus, ctx(), BIND, readsNothing);
    expect(refusal).toEqual(UNAVAILABLE);
  });

  it('a row that names another session by then is an ordinary thing: read again at once, and not logged', async () => {
    const lines: string[] = [];
    const { bus, calls } = busWithBind(async (call) => {
      if (call === 1) throw new PluginError({ code: 'conflict', plugin: 'mock-conversations', message: 'another session' });
    });
    const refusal = await bindActiveReqIdAuthoritative(bus, ctx(lines), BIND, async () => ({ activeSessionId: 'sess-2' }));
    expect(refusal).toBeNull();
    expect(calls()).toBe(2);
    expect(lines).toEqual([]);
  });

  describe('a slow bind', () => {
    afterEach(() => vi.restoreAllMocks());
    /** Every bind takes a second, and finds another session on the row until the `lands`th. */
    function slow(lands: number) {
      let now = 1_000;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      return busWithBind(async (call) => {
        now += 1_000;
        if (call < lands) throw new PluginError({ code: 'conflict', plugin: 'mock-conversations', message: 'another session' });
      });
    }
    let looks = 0;
    const looksAgain = async () => ({ activeSessionId: `sess-${(looks += 1)}` });

    it('that finds another session after the time is up still gets its second look', async () => {
      const { bus, calls } = slow(2);
      expect(await bindActiveReqIdAuthoritative(bus, ctx(), BIND, looksAgain)).toBeNull();
      expect(calls()).toBe(2);
    });

    it('gets one, not more', async () => {
      const { bus, calls } = slow(3);
      expect(await bindActiveReqIdAuthoritative(bus, ctx(), BIND, looksAgain)).toEqual(UNAVAILABLE);
      expect(calls()).toBe(2);
    });
  });

  it('a failed attempt is logged, by number', async () => {
    const lines: string[] = [];
    const { bus } = busWithBind(async (call) => {
      if (call === 1) throw new Error('no connection');
    });
    expect(await bindActiveReqIdAuthoritative(bus, ctx(lines), BIND, readsNothing)).toBeNull();
    expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual([
      expect.objectContaining({ msg: 'chat_bind_session_failed', conversationId: 'conv-1', attempt: 1 }),
    ]);
  });

  it('passes through the conversationId / sessionId / reqId to the bind hook', async () => {
    const bus = new HookBus();
    let seen: unknown;
    bus.registerService(
      'conversations:bind-session',
      'mock-conversations',
      async (_c, input: unknown) => {
        seen = input;
      },
    );
    const refusal = await bindActiveReqIdAuthoritative(bus, ctx(), BIND, readsNothing);
    expect(refusal).toBeNull();
    expect(seen).toEqual({
      conversationId: 'conv-1',
      sessionId: 'sess-1',
      reqId: 'req-abc',
      expectedSessionId: 'sess-1',
    });
  });
});

// ---------------------------------------------------------------------------
// The route reads the row, saves the files, and binds. Meanwhile another message
// can have closed the row's sandbox and named the next one. Writing back what was
// read would send this message to the closed one, and then into a sandbox of its
// own beside the new one.
// ---------------------------------------------------------------------------

interface Row { activeSessionId: string | null; activeReqId: string | null; origin: string; agentId: string; deleted: boolean }

/** The route over a conversation's row that behaves like the stored one. */
function web(stored: Partial<Row> = {}) {
  const row: Row = {
    activeSessionId: 'sess-old', activeReqId: 'req-earlier', origin: 'web', agentId: 'agent', deleted: false, ...stored,
  };
  const binds: Array<{ sessionId: string; reqId: string; expectedSessionId?: string | null }> = [];
  const invokes: AgentContext[] = [];
  const dropped: string[] = [];
  /** What happens to the row while the files are saved, and right after a bind that found another session on it. */
  const meanwhile = { saving: () => {}, afterConflict: () => {} };
  /** Errors for the next binds, by whether the bind was written all the same, and for the next reads. */
  const fails = { binds: [] as Array<'written' | 'not written'>, reads: 0 };
  const bus = new HookBus();
  const pluginError = (code: string) => new PluginError({ code, plugin: 'test/conversations', message: code });
  bus.registerService('auth:require-user', 'test/auth', async () => ({ user: { id: 'owner', isAdmin: false } }));
  bus.registerService('agents:resolve', 'test/agents', async (_c, input) => ({ agent: { id: (input as { agentId: string }).agentId } }));
  bus.registerService('conversations:get', 'test/conversations', async () => {
    // The first read is the route's own.
    if (binds.length > 0 && fails.reads > 0) {
      fails.reads -= 1;
      throw new Error('no connection');
    }
    if (row.deleted) throw pluginError('not-found');
    return { conversation: { conversationId: 'conversation', userId: 'owner', title: null, ...row }, turns: [] };
  });
  bus.registerService('conversations:create', 'test/conversations', async () => {
    Object.assign(row, { activeSessionId: null, activeReqId: null });
    return { conversationId: 'conversation' };
  });
  bus.registerService('conversations:delete', 'test/conversations', async (_c, input) => {
    dropped.push((input as { conversationId: string }).conversationId);
  });
  bus.registerService('conversations:bind-session', 'test/conversations', async (_c, input) => {
    const bind = input as (typeof binds)[number];
    binds.push(bind);
    // As any store: it takes a moment.
    await new Promise((resolve) => { setTimeout(resolve, 1); });
    if (row.deleted) throw pluginError('not-found');
    const fails1 = fails.binds.shift();
    if (fails1 === 'not written') throw new Error('no connection');
    if (bind.expectedSessionId !== undefined && bind.expectedSessionId !== row.activeSessionId) {
      meanwhile.afterConflict();
      throw pluginError('conflict');
    }
    Object.assign(row, { activeSessionId: bind.sessionId, activeReqId: bind.reqId });
    if (fails1 === 'written') throw new Error('connection lost');
  });
  bus.registerService('attachments:commit', 'test/attachments', async (_c, input) => {
    meanwhile.saving();
    return { ...(input as object), filename: 'a.txt', mediaType: 'text/plain', sizeBytes: 1 };
  });
  bus.registerService('agent:invoke', 'test/orchestrator', async (c: AgentContext) => { invokes.push(c); });
  const handlers = createChatRouteHandlers({
    bus, initCtx: makeAgentContext({ sessionId: 'init', agentId: '@ax/channel-web', userId: 'system' }),
  });
  /** Send a message with a file. Says what the browser is told. */
  const send = async (conversationId: string | null = 'conversation') => {
    const told: { status?: number; json?: unknown } = {};
    const res: RouteResponse = {
      status(status) { told.status = status; return res; }, json(json) { told.json = json; }, text() {}, end() {},
    };
    const req: RouteRequest = {
      headers: {}, cookies: {}, query: {}, params: {}, signedCookie() { return null; },
      body: Buffer.from(JSON.stringify({
        conversationId, agentId: 'agent',
        contentBlocks: [{ type: 'text', text: 'and this' }, { type: 'attachment_ref', attachmentId: 'file' }],
      })),
    };
    await handlers.postMessage(req, res);
    return { ...told, reqId: (told.json as { reqId?: string }).reqId };
  };
  return { row, binds, invokes, dropped, meanwhile, fails, send };
}

describe('POST /api/chat/messages binds over the session it read, and no other', () => {
  it('the row still names it: one bind', async () => {
    const t = web();
    const told = await t.send();
    expect(told.status).toBe(202);
    expect(t.binds).toEqual([
      { conversationId: 'conversation', sessionId: 'sess-old', reqId: told.reqId, expectedSessionId: 'sess-old' },
    ]);
  });

  it('a conversation it just created names none', async () => {
    const t = web();
    const told = await t.send(null);
    expect(told.status).toBe(202);
    expect(t.binds).toEqual([
      { conversationId: 'conversation', sessionId: t.invokes[0]!.sessionId, reqId: told.reqId, expectedSessionId: null },
    ]);
  });

  it('the row names another session by then: that one stays', async () => {
    const t = web();
    t.meanwhile.saving = () => { t.row.activeSessionId = 'sess-new'; };
    const told = await t.send();
    expect(told.status).toBe(202);
    expect(t.row).toMatchObject({ activeSessionId: 'sess-new', activeReqId: told.reqId });
    expect(t.invokes.map((c) => c.reqId)).toEqual([told.reqId]);
  });

  it('the row names none by then: the session this message would open', async () => {
    const t = web();
    t.meanwhile.saving = () => { t.row.activeSessionId = null; };
    const told = await t.send();
    expect(told.status).toBe(202);
    expect(t.invokes).toHaveLength(1);
    expect(t.row).toMatchObject({ activeSessionId: t.invokes[0]!.sessionId, activeReqId: told.reqId });
  });

  it('the row named none, and names one by then: that one stays', async () => {
    const t = web({ activeSessionId: null });
    t.meanwhile.saving = () => { t.row.activeSessionId = 'sess-new'; };
    const told = await t.send();
    expect(told.status).toBe(202);
    expect(t.row).toMatchObject({ activeSessionId: 'sess-new', activeReqId: told.reqId });
  });

  // Asking again must not let a message through that the first look would refuse.
  it.each<[string, Partial<Row>, number, string]>([
    ['is deleted', { deleted: true }, 404, 'conversation-not-found'],
    ['is no web chat', { origin: 'routine' }, 409, 'conversation-read-only'],
    ['belongs to another agent', { agentId: 'another' }, 400, 'agent-mismatch'],
  ])('the conversation %s by the second look: refused as at the first', async (_what, by, status, error) => {
    const first = web(by);
    expect(await first.send()).toMatchObject({ status, json: { error } });
    const t = web();
    t.meanwhile.saving = () => { t.row.activeSessionId = 'sess-new'; };
    t.meanwhile.afterConflict = () => { Object.assign(t.row, by); };
    expect(await t.send()).toMatchObject({ status, json: { error } });
    expect(t.invokes).toEqual([]);
    expect(t.row).toMatchObject({ activeSessionId: 'sess-new', activeReqId: 'req-earlier' });
    expect(t.dropped).toEqual([]);
  });

  it.each([['had a session', 'conversation'], ['is new', null]] as const)(
    'a bind that was written but reported as failed, in a conversation that %s, is no failure',
    async (_what, conversationId) => {
      const t = web();
      t.fails.binds = ['written'];
      const told = await t.send(conversationId);
      expect(told.status).toBe(202);
      expect(t.row).toMatchObject({
        activeSessionId: conversationId === null ? t.invokes[0]!.sessionId : 'sess-old', activeReqId: told.reqId,
      });
      expect(t.dropped).toEqual([]);
    },
  );

  it('the second look fails once: it looks again', async () => {
    const t = web();
    t.meanwhile.saving = () => { t.row.activeSessionId = 'sess-new'; };
    t.fails.reads = 1;
    const told = await t.send();
    expect(told.status).toBe(202);
    expect(t.row).toMatchObject({ activeSessionId: 'sess-new', activeReqId: told.reqId });
  });

  it('the row names another session at every look: 503 when the time is up, and nothing is sent', async () => {
    const t = web();
    let n = 0;
    Object.defineProperty(t.row, 'activeSessionId', { get: () => `sess-${(n += 1)}` });
    const start = Date.now();
    const told = await t.send();
    expect(told).toMatchObject({ status: 503, json: { error: 'bind-unavailable' } });
    expect(Date.now() - start).toBeLessThan(2_000);
    expect(t.invokes).toEqual([]);
  });
});
