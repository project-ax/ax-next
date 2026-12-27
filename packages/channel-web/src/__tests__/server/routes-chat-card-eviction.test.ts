// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { HookBus, makeAgentContext } from '@ax/core';
import { createChatRouteHandlers, type RouteRequest, type RouteResponse } from '../../server/routes-chat';

// ---------------------------------------------------------------------------
// TASK-82 — deleting a conversation must clear its pending approval cards from
// the replay buffer, so a later SSE (re)connect doesn't ask about a chat that
// is gone. We exercise the handler factory directly with a minimal bus + a fake
// req/res, capturing the eviction callback. The full HTTP integration of the
// route is covered in routes-chat.test.ts.
// ---------------------------------------------------------------------------

const initCtx = makeAgentContext({
  sessionId: 'init',
  agentId: '@ax/channel-web',
  userId: 'system',
});

function fakeReq(body: unknown, params: Record<string, string> = {}): RouteRequest {
  return {
    headers: {},
    body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8'),
    cookies: {},
    query: {},
    params,
    signedCookie() {
      return null;
    },
  };
}

function fakeRes(): { res: RouteResponse; captured: { status?: number; json?: unknown } } {
  const captured: { status?: number; json?: unknown } = {};
  const res: RouteResponse = {
    status(n) {
      captured.status = n;
      return res;
    },
    json(v) {
      captured.json = v;
    },
    text() {},
    end() {},
  };
  return { res, captured };
}

/** Bus with the services deleteConversation reaches. */
function makeBus(): HookBus {
  const bus = new HookBus();
  bus.registerService('auth:require-user', 'mock-auth', async () => ({
    user: { id: 'userA', isAdmin: false },
  }));
  bus.registerService('conversations:delete', 'mock-delete', async () => undefined);
  return bus;
}

describe('TASK-82 — card eviction wiring', () => {
  it('fires onConversationDeleted on a successful delete', async () => {
    const bus = makeBus();
    const deleted: string[] = [];
    const handlers = createChatRouteHandlers({
      bus,
      initCtx,
      onConversationDeleted: (c) => deleted.push(c),
    });
    const { res, captured } = fakeRes();
    await handlers.deleteConversation(fakeReq({}, { id: 'cnv1' }), res);
    expect(captured.status).toBe(204);
    expect(deleted).toEqual(['cnv1']);
  });
});
