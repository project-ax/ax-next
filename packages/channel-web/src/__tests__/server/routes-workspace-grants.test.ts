// @vitest-environment node
/**
 * Tier-A direct-handler tests for GET /api/workspace/grants (TASK-373).
 *
 * The route is thin on purpose — authenticate, read the caller's own rows off
 * the pending-card buffer, put them on the wire — so these tests are mostly
 * the "did we leak anybody?" checks the route exists to pass: a cross-tenant
 * read is an empty list and never a 403-vs-404 oracle, an unowned card is
 * never enumerable, and an answered grant stops being offered.
 *
 * The buffer is the REAL `createChunkBuffer()`, not a stub: the scoping
 * contract under test (owner recorded at append, filter in the accessor) is
 * the buffer's, and a stub would agree with whatever the route assumes.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HookBus, PluginError, makeAgentContext, type AgentContext } from '@ax/core';
import { makeWorkspaceHandlers } from '../../server/routes-workspace.js';
import { createChunkBuffer, type ChunkBuffer } from '../../server/chunk-buffer.js';
import { grantDeclineKey } from '../../server/grant-declines.js';
import type { RouteRequest, RouteResponse } from '../../server/routes-chat.js';

function mkReq(params: Record<string, string> = {}): RouteRequest {
  return {
    headers: {},
    body: Buffer.alloc(0),
    cookies: {},
    query: {},
    params,
    signedCookie: () => null,
  };
}

interface CapturedRes {
  statusCode: number;
  body: unknown;
}
function mkRes(): { res: RouteResponse; captured: CapturedRes } {
  const captured: CapturedRes = { statusCode: 0, body: undefined };
  const res: RouteResponse = {
    status(n: number) {
      captured.statusCode = n;
      return res;
    },
    json(v: unknown) {
      captured.body = v;
    },
    text(_s: string) {
      /* unused */
    },
    end() {
      /* unused */
    },
  };
  return { res, captured };
}

const initCtx: AgentContext = makeAgentContext({
  sessionId: 'init',
  agentId: '@ax/channel-web',
  userId: 'system',
});

const connector = (connectorId: string) => ({
  kind: 'connector' as const,
  connectorId,
  name: 'Help desk',
  needs: 'nothing' as const,
});

describe('GET /api/workspace/grants', () => {
  let bus: HookBus;
  let buffer: ChunkBuffer;
  /** The caller `auth:require-user` answers with. `null` = unauthenticated. */
  let caller: { id: string } | null;
  /**
   * One clock for the buffer's `raisedAt` and the decline route's
   * `declinedAt`. They are compared against each other, so a test that let
   * them drift would be testing two different worlds (TASK-444).
   */
  let clock: number;

  beforeEach(() => {
    bus = new HookBus();
    clock = 1_000_000;
    buffer = createChunkBuffer({ now: () => clock });
    caller = null;
    bus.registerService('auth:require-user', 'auth', async () => {
      if (caller === null) {
        throw new PluginError({
          code: 'unauthenticated',
          plugin: 'auth',
          message: 'no session',
        });
      }
      return { user: { id: caller.id, isAdmin: false } };
    });
  });

  afterEach(() => {
    buffer.dispose();
  });

  function handlers() {
    return makeWorkspaceHandlers({
      bus,
      initCtx,
      buffer,
      now: () => new Date(clock),
    });
  }

  async function read(user: { id: string } | null): Promise<CapturedRes> {
    caller = user;
    const { res, captured } = mkRes();
    await handlers().grants(mkReq(), res);
    return captured;
  }

  /** POST /api/workspace/grants/decline with a raw body. */
  async function decline(
    user: { id: string } | null,
    body: unknown,
  ): Promise<CapturedRes> {
    caller = user;
    const { res, captured } = mkRes();
    const req: RouteRequest = {
      ...mkReq(),
      body: Buffer.from(
        typeof body === 'string' ? body : JSON.stringify(body),
        'utf-8',
      ),
    };
    await handlers().declineGrant(req, res);
    return captured;
  }

  /**
   * How many rows each `storage:list-prefix` had to hand back, in order. This
   * is the cost TASK-482 is about — the scan behind the read, not a proxy for
   * it.
   */
  let scans: number[];

  /** A KV store on the bus, the same shape @ax/storage-sqlite registers. */
  function registerStorage(
    opts: { listThrows?: boolean; noSet?: boolean; noDelete?: boolean } = {},
  ): Map<string, Uint8Array> {
    scans = [];
    const store = new Map<string, Uint8Array>();
    if (opts.noSet !== true) {
      bus.registerService<{ key: string; value: Uint8Array }, void>(
        'storage:set',
        'storage',
        async (_ctx, { key, value }) => {
          store.set(key, value);
        },
      );
    }
    bus.registerService<
      { prefix: string },
      { entries: Array<{ key: string; value: Uint8Array }> }
    >('storage:list-prefix', 'storage', async (_ctx, { prefix }) => {
      if (opts.listThrows === true) throw new Error('kv is having a day');
      scans.push(
        [...store.keys()].filter((k) => k.startsWith(prefix)).length,
      );
      return {
        entries: [...store.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .map(([key, value]) => ({ key, value })),
      };
    });
    // TASK-482 — the exact-key delete the reclaim path needs. `noDelete`
    // stands in for a deployment whose KV store predates it.
    if (opts.noDelete !== true) {
      bus.registerService<{ key: string }, { deleted: number }>(
        'storage:delete',
        'storage',
        async (_ctx, { key }) => ({ deleted: store.delete(key) ? 1 : 0 }),
      );
    }
    return store;
  }

  it('returns only the caller’s own pending grants, with the conversation and agent', async () => {
    buffer.appendPermissionCard('cnv-ann', connector('linear'), {
      userId: 'u-ann',
      agentId: 'a-quill',
    });
    buffer.appendPermissionCard('cnv-ann', connector('github'), {
      userId: 'u-ann',
      agentId: 'a-quill',
    });

    const captured = await read({ id: 'u-ann' });
    expect(captured.statusCode).toBe(200);
    expect(captured.body).toEqual({
      grants: [
        { conversationId: 'cnv-ann', agentId: 'a-quill', request: connector('linear') },
        { conversationId: 'cnv-ann', agentId: 'a-quill', request: connector('github') },
      ],
    });
  });

  describe('a connector card', () => {
    /** The agents this person can use, each with what is attached and turned off. */
    function registerConnectors(
      o: { attached?: string[]; resolveFails?: boolean; listFails?: boolean; whileListing?: () => void } = {},
    ) {
      const asked: unknown[] = [];
      const attached = o.attached ?? [];
      bus.registerService('agents:resolve', 'agents', async (_ctx, input) => {
        if (o.resolveFails === true) throw new Error('agents is having a day');
        const { agentId, userId } = input as { agentId: string; userId: string };
        asked.push({ agentId, userId });
        return {
          agent: { id: agentId, ownerId: userId, connectorAttachments: attached, connectorExclusions: ['off'] },
        };
      });
      bus.registerService('connectors:list-effective', 'connectors', async (_ctx, input) => {
        if (o.listFails === true) throw new Error('connectors is having a day');
        asked.push(input);
        const { attachmentIds } = input as { attachmentIds: string[] };
        o.whileListing?.();
        return { connectors: attachmentIds.map((id) => ({ summary: { id, name: id }, source: 'attached' })) };
      });
      return { asked, attached };
    }
    const ann = { userId: 'u-ann', agentId: 'a-quill' };
    const row = (connectorId: string, conversationId = 'cnv-ann') => ({
      conversationId,
      agentId: 'a-quill',
      request: connector(connectorId),
    });

    it('is still waiting after a reload, and gone for good once the agent has the connector', async () => {
      const { asked, attached } = registerConnectors();
      buffer.appendPermissionCard('cnv-ann', connector('help-desk'), ann);
      buffer.appendPermissionCard('cnv-ann', connector('calendar'), ann);
      expect((await read({ id: 'u-ann' })).body).toEqual({ grants: [row('help-desk'), row('calendar')] });

      // Added: by this route, by a sign-in's callback, from Slack or from the
      // agent's settings. Nothing tells this process, so the read looks.
      attached.push('help-desk');
      expect((await read({ id: 'u-ann' })).body).toEqual({ grants: [row('calendar')] });
      expect(asked.at(-1)).toEqual({ userId: 'u-ann', attachmentIds: ['help-desk'], exclusions: ['off'] });

      // Removed again later: the old question must not come back by itself.
      attached.pop();
      expect((await read({ id: 'u-ann' })).body).toEqual({ grants: [row('calendar')] });
    });

    it('one answer settles it wherever that agent asked', async () => {
      registerConnectors({ attached: ['help-desk'] });
      buffer.appendPermissionCard('cnv-ann', connector('help-desk'), ann);
      buffer.appendPermissionCard('cnv-two', connector('help-desk'), ann);
      expect((await read({ id: 'u-ann' })).body).toEqual({ grants: [] });
    });

    it.each([
      ['the agent read fails', { resolveFails: true }],
      ['the connector read fails', { listFails: true }],
    ])('is kept when %s: a question asked twice beats one nobody sees', async (_name, o) => {
      registerConnectors(o);
      buffer.appendPermissionCard('cnv-ann', connector('help-desk'), ann);
      const captured = await read({ id: 'u-ann' });
      expect(captured.statusCode).toBe(200);
      expect(captured.body).toEqual({ grants: [row('help-desk')] });
    });

    it('a question asked again while that was being looked up is a new one, and stays', async () => {
      registerConnectors({
        attached: ['help-desk'],
        // Removed from the agent, and asked for again, after the list was read.
        whileListing: () => {
          clock += 1;
          buffer.appendPermissionCard('cnv-ann', connector('help-desk'), ann);
        },
      });
      buffer.appendPermissionCard('cnv-ann', connector('help-desk'), ann);
      expect((await read({ id: 'u-ann' })).body).toEqual({ grants: [row('help-desk')] });
    });

    it('costs a read with nothing waiting nothing', async () => {
      const { asked } = registerConnectors();
      buffer.appendPermissionCard('cnv-bob', connector('linear'), { userId: 'u-bob', agentId: 'a-scout' });
      expect((await read({ id: 'u-ann' })).body).toEqual({ grants: [] });
      expect(asked).toEqual([]);
    });
  });

  it('a second user reading the same deployment gets their own and never the first’s', async () => {
    // The leak this route exists to not have: a card's connector id and name
    // belong to somebody. Scoping ran at APPEND time
    // against the producer's identity, so there is no parameter a caller
    // could have supplied to widen this read even if the route wanted one.
    buffer.appendPermissionCard('cnv-ann', connector('linear'), {
      userId: 'u-ann',
      agentId: 'a-quill',
    });
    buffer.appendPermissionCard('cnv-bob', connector('github'), {
      userId: 'u-bob',
      agentId: 'a-scout',
    });

    const captured = await read({ id: 'u-bob' });
    expect(captured.statusCode).toBe(200);
    // u-bob's OWN row comes back; u-ann's does not. And "not yours" was never
    // a 403 or a 404 — it is the same 200 shape, so a caller cannot probe the
    // deployment into mapping which users hold which pending grants.
    expect(captured.body).toEqual({
      grants: [
        { conversationId: 'cnv-bob', agentId: 'a-scout', request: connector('github') },
      ],
    });

    // A second card of u-bob's lands beside it, still without u-ann's.
    buffer.appendPermissionCard('cnv-bob', connector('npm-scan'), {
      userId: 'u-bob',
      agentId: 'a-scout',
    });
    const again = await read({ id: 'u-bob' });
    expect(again.body).toEqual({
      grants: [
        { conversationId: 'cnv-bob', agentId: 'a-scout', request: connector('github') },
        {
          conversationId: 'cnv-bob',
          agentId: 'a-scout',
          request: connector('npm-scan'),
        },
      ],
    });
  });

  it('never enumerates an unowned card, and never enumerates a host card', async () => {
    // Unowned: buffered with no identity (a canary probe, an ephemeral admin
    // path) — replayable on its own stream, but attributing it to whoever
    // asked is the failure mode this route must not have.
    buffer.appendPermissionCard('cnv-x', connector('linear'));
    // Host: turn-scoped (the wall widens the LIVE session's allowlist), so a
    // stale one would offer a control that cannot do what it says — TASK-375,
    // deliberately out of here.
    buffer.appendPermissionCard('req-1', {
      kind: 'host',
      host: 'example.org',
      sessionId: 's-1',
    });

    const captured = await read({ id: 'u-ann' });
    expect(captured.body).toEqual({ grants: [] });
  });

  it('unauthenticated is 401', async () => {
    buffer.appendPermissionCard('cnv-ann', connector('linear'), {
      userId: 'u-ann',
      agentId: 'a-quill',
    });

    const captured = await read(null);
    expect(captured.statusCode).toBe(401);
    expect(captured.body).toEqual({ error: 'unauthenticated' });
  });

  it('an answered grant is gone', async () => {
    buffer.appendPermissionCard('cnv-ann', connector('linear'), {
      userId: 'u-ann',
      agentId: 'a-quill',
    });
    buffer.appendPermissionCard('cnv-ann', connector('github'), {
      userId: 'u-ann',
      agentId: 'a-quill',
    });

    // The answer, not this route, ends a grant's life (connector-cards.ts).
    buffer.evictConnectorCard('cnv-ann', 'linear', clock);

    const captured = await read({ id: 'u-ann' });
    expect(captured.body).toEqual({
      grants: [
        { conversationId: 'cnv-ann', agentId: 'a-quill', request: connector('github') },
      ],
    });
  });

  it('answers an empty list when no buffer is wired at all', async () => {
    // plugin.ts always passes one; this documents the handler-test posture.
    // A process with no pending-card store has no cards to offer, so `[]` is
    // the true answer rather than a failed read.
    const h = makeWorkspaceHandlers({ bus, initCtx });
    const { res, captured } = mkRes();
    caller = { id: 'u-ann' };
    await h.grants(mkReq(), res);
    expect(captured.statusCode).toBe(200);
    expect(captured.body).toEqual({ grants: [] });
  });

  describe('POST /api/workspace/grants/decline (TASK-444)', () => {
    it('a declined grant is not handed back on the next workspace mount', async () => {
      /*
        THE ACCEPTANCE TEST. Before this card, "Not now" dropped the row in the
        browser and told nobody: the card was still in the buffer, so the very
        next mount read handed the same question back and the person had no way
        to tell except by reloading. Decline, then re-read the source of truth.
      */
      registerStorage();
      buffer.appendPermissionCard('cnv-ann', connector('linear'), {
        userId: 'u-ann',
        agentId: 'a-quill',
      });

      const before = await read({ id: 'u-ann' });
      expect(before.body).toEqual({
        grants: [
          { conversationId: 'cnv-ann', agentId: 'a-quill', request: connector('linear') },
        ],
      });

      const posted = await decline(
        { id: 'u-ann' },
        { agentId: 'a-quill', kind: 'connector', subjectId: 'linear' },
      );
      expect(posted.statusCode).toBe(200);
      expect(posted.body).toEqual({ declined: true });

      const after = await read({ id: 'u-ann' });
      expect(after.statusCode).toBe(200);
      expect(after.body).toEqual({ grants: [] });
    });

    it('a declined connector stays down on a reload, and comes back only when the agent asks again', async () => {
      const store = registerStorage();
      const ann = { userId: 'u-ann', agentId: 'a-quill' };
      buffer.appendPermissionCard('cnv-ann', connector('github'), ann);
      // Another connector is another question.
      buffer.appendPermissionCard('cnv-ann', connector('linear'), ann);
      const otherRow = { conversationId: 'cnv-ann', agentId: 'a-quill', request: connector('linear') };

      const posted = await decline(
        { id: 'u-ann' },
        { agentId: 'a-quill', kind: 'connector', subjectId: 'github' },
      );
      expect(posted.statusCode).toBe(200);
      expect(posted.body).toEqual({ declined: true });
      expect([...store.keys()]).toEqual([grantDeclineKey('u-ann', 'a-quill', 'connector', 'github')]);
      expect((await read({ id: 'u-ann' })).body).toEqual({ grants: [otherRow] });

      clock += 1;
      buffer.appendPermissionCard('cnv-ann', connector('github'), ann);
      expect((await read({ id: 'u-ann' })).body).toEqual({
        grants: [
          { conversationId: 'cnv-ann', agentId: 'a-quill', request: connector('github') },
          otherRow,
        ],
      });
    });

    it('an old connector "Not now" marker is swept like any dead marker (slice 2c)', async () => {
      const store = registerStorage();
      const oldKey = grantDeclineKey('u-ann', 'a-quill', 'connector', 'github');
      store.set(oldKey, new TextEncoder().encode(JSON.stringify({ declinedAt: 1 })));
      buffer.appendPermissionCard('cnv-ann', connector('linear'), {
        userId: 'u-ann',
        agentId: 'a-quill',
      });

      const captured = await read({ id: 'u-ann' });
      expect(captured.body).toEqual({
        grants: [
          { conversationId: 'cnv-ann', agentId: 'a-quill', request: connector('linear') },
        ],
      });
      expect(store.has(oldKey)).toBe(false);
    });

    it('the deferral is need-triggered, not time-triggered: only a fresh ask brings it back', async () => {
      registerStorage();
      buffer.appendPermissionCard('cnv-ann', connector('linear'), {
        userId: 'u-ann',
        agentId: 'a-quill',
      });
      await decline(
        { id: 'u-ann' },
        { agentId: 'a-quill', kind: 'connector', subjectId: 'linear' },
      );
      expect((await read({ id: 'u-ann' })).body).toEqual({ grants: [] });

      // A week of wall-clock goes by with nothing asking for the connector. The
      // grant MUST stay down — this is the assertion that there is no timer
      // and no `deferred_until` hiding anywhere in the path.
      clock += 7 * 24 * 60 * 60 * 1000;
      expect((await read({ id: 'u-ann' })).body).toEqual({ grants: [] });

      // Now the agent genuinely needs it again and re-proposes. The card is
      // re-stamped, its `raisedAt` outranks the older decline, and the
      // question comes back — no write, no expiry, no second decision.
      buffer.appendPermissionCard('cnv-ann', connector('linear'), {
        userId: 'u-ann',
        agentId: 'a-quill',
      });
      expect((await read({ id: 'u-ann' })).body).toEqual({
        grants: [
          { conversationId: 'cnv-ann', agentId: 'a-quill', request: connector('linear') },
        ],
      });
    });

    it('declining leaves the person’s OTHER pending grants alone', async () => {
      registerStorage();
      buffer.appendPermissionCard('cnv-ann', connector('linear'), {
        userId: 'u-ann',
        agentId: 'a-quill',
      });
      buffer.appendPermissionCard('cnv-ann', connector('github'), {
        userId: 'u-ann',
        agentId: 'a-quill',
      });

      await decline(
        { id: 'u-ann' },
        { agentId: 'a-quill', kind: 'connector', subjectId: 'linear' },
      );

      expect((await read({ id: 'u-ann' })).body).toEqual({
        grants: [
          { conversationId: 'cnv-ann', agentId: 'a-quill', request: connector('github') },
        ],
      });
    });

    it('a subjectId full of separators cannot suppress a different grant', async () => {
      /*
        Both of these spell the SAME storage key if the segments are pasted in
        raw — `…:u-ann:a:connector:evil:connector:s`. Declining one would then silently
        answer the other, on a different agent, and nothing on screen would say
        so. Every id here came out of an agent-authored manifest.
      */
      registerStorage();
      buffer.appendPermissionCard('cnv-1', connector('s'), {
        userId: 'u-ann',
        agentId: 'a:connector:evil',
      });
      buffer.appendPermissionCard('cnv-2', connector('evil:connector:s'), {
        userId: 'u-ann',
        agentId: 'a',
      });

      await decline(
        { id: 'u-ann' },
        { agentId: 'a:connector:evil', kind: 'connector', subjectId: 's' },
      );

      expect((await read({ id: 'u-ann' })).body).toEqual({
        grants: [
          {
            conversationId: 'cnv-2',
            agentId: 'a',
            request: connector('evil:connector:s'),
          },
        ],
      });
    });

    it('declining a grant that is not pending is 404', async () => {
      registerStorage();
      const captured = await decline(
        { id: 'u-ann' },
        { agentId: 'a-quill', kind: 'connector', subjectId: 'linear' },
      );
      expect(captured.statusCode).toBe(404);
      expect(captured.body).toEqual({ error: 'grant-not-pending' });
    });

    it('declining somebody else’s pending grant is the same 404, never a 403', async () => {
      /*
        A 403 would confirm the grant exists and belongs to someone. The probe
        and the genuine miss have to be one answer — the same posture the GET
        takes with its empty list.
      */
      const store = registerStorage();
      buffer.appendPermissionCard('cnv-bob', connector('linear'), {
        userId: 'u-bob',
        agentId: 'a-scout',
      });

      const captured = await decline(
        { id: 'u-ann' },
        { agentId: 'a-scout', kind: 'connector', subjectId: 'linear' },
      );
      expect(captured.statusCode).toBe(404);
      expect(captured.body).toEqual({ error: 'grant-not-pending' });
      // And nothing was written — a failed probe must not leave a marker that
      // would later suppress the real owner's grant.
      expect(store.size).toBe(0);
      expect((await read({ id: 'u-bob' })).body).toEqual({
        grants: [
          { conversationId: 'cnv-bob', agentId: 'a-scout', request: connector('linear') },
        ],
      });
    });

    it('the agentId on the wire is checked against the pending card, not trusted', async () => {
      registerStorage();
      buffer.appendPermissionCard('cnv-ann', connector('linear'), {
        userId: 'u-ann',
        agentId: 'a-quill',
      });

      const captured = await decline(
        { id: 'u-ann' },
        { agentId: 'a-someone-else', kind: 'connector', subjectId: 'linear' },
      );
      expect(captured.statusCode).toBe(404);
    });

    it('without a KV store the decline is 503 and the grant comes back', async () => {
      // Never a silent success: a refusal we failed to record is a refusal
      // that will be asked again, and the person is told so now rather than
      // discovering it on the next mount.
      registerStorage({ noSet: true });
      buffer.appendPermissionCard('cnv-ann', connector('linear'), {
        userId: 'u-ann',
        agentId: 'a-quill',
      });

      const captured = await decline(
        { id: 'u-ann' },
        { agentId: 'a-quill', kind: 'connector', subjectId: 'linear' },
      );
      expect(captured.statusCode).toBe(503);
      expect(captured.body).toEqual({ error: 'declines-unavailable' });
      expect((await read({ id: 'u-ann' })).body).toEqual({
        grants: [
          { conversationId: 'cnv-ann', agentId: 'a-quill', request: connector('linear') },
        ],
      });
    });

    it('with no KV store at all the grants read behaves exactly as it did before', async () => {
      buffer.appendPermissionCard('cnv-ann', connector('linear'), {
        userId: 'u-ann',
        agentId: 'a-quill',
      });
      expect((await read({ id: 'u-ann' })).body).toEqual({
        grants: [
          { conversationId: 'cnv-ann', agentId: 'a-quill', request: connector('linear') },
        ],
      });
    });

    it('a KV read that throws leaves the list unfiltered rather than empty', async () => {
      // Losing the grants list entirely is worse than re-asking one question:
      // the person cannot answer what they cannot see.
      registerStorage({ listThrows: true });
      buffer.appendPermissionCard('cnv-ann', connector('linear'), {
        userId: 'u-ann',
        agentId: 'a-quill',
      });

      const captured = await read({ id: 'u-ann' });
      expect(captured.statusCode).toBe(200);
      expect(captured.body).toEqual({
        grants: [
          { conversationId: 'cnv-ann', agentId: 'a-quill', request: connector('linear') },
        ],
      });
    });

    it('a malformed body is 400, and a kind we do not know is 400', async () => {
      registerStorage();
      expect((await decline({ id: 'u-ann' }, 'not json at all')).statusCode).toBe(400);
      expect((await decline({ id: 'u-ann' }, { agentId: 'a-quill' })).statusCode).toBe(
        400,
      );
      // Nothing asks for a skill any more, so there is none to turn down.
      for (const [kind, subjectId] of [['host', 'example.org'], ['skill', 'linear']]) {
        const badKind = await decline({ id: 'u-ann' }, { agentId: 'a-quill', kind, subjectId });
        expect(badKind.statusCode).toBe(400);
        expect(badKind.body).toEqual({ error: 'invalid-grant' });
      }
    });

    it('unauthenticated is 401 before anything is read or written', async () => {
      const store = registerStorage();
      buffer.appendPermissionCard('cnv-ann', connector('linear'), {
        userId: 'u-ann',
        agentId: 'a-quill',
      });

      const captured = await decline(null, {
        agentId: 'a-quill',
        kind: 'connector',
        subjectId: 'linear',
      });
      expect(captured.statusCode).toBe(401);
      expect(store.size).toBe(0);
    });
  });


  // -------------------------------------------------------------------------
  // Reclaiming the markers (TASK-482), through the route that does it.
  //
  // The unit tests next door own the rules; these own the wiring — that the
  // mount read-back really is the path that prunes, that it prunes against the
  // COMPLETE user-wide pending set, and that the read it rides is the same one
  // it was before.
  // -------------------------------------------------------------------------
  describe('reclaiming dead decline markers', () => {
    /** Every marker in the store, oldest-written first. */
    const keys = (store: Map<string, Uint8Array>): string[] =>
      [...store.keys()].sort();

    /** Decline `subjectId`, asserting the route actually recorded it. */
    async function declineOk(subjectId: string): Promise<void> {
      const res = await decline(
        { id: 'u-ann' },
        { agentId: 'a-quill', kind: 'connector', subjectId },
      );
      expect(res.statusCode).toBe(200);
    }

    /*
      THE CARD'S FIRST ACCEPTANCE, end to end. Two refusals; then one of the
      two cards is resolved (the grant was applied, so the buffer evicts it).
      That refusal now answers nothing and can never answer anything again —
      a re-raise carries a newer `raisedAt` — and the next mount read drops it.
      The OTHER one is still answering a live card and survives, which is the
      half that makes this a reclamation rather than a wipe.
    */
    it('drops the marker whose card is gone and keeps the one still answering', async () => {
      const store = registerStorage();
      buffer.appendPermissionCard('cnv-ann', connector('linear'), {
        userId: 'u-ann',
        agentId: 'a-quill',
      });
      buffer.appendPermissionCard('cnv-ann', connector('github'), {
        userId: 'u-ann',
        agentId: 'a-quill',
      });

      const raisedAt = clock;
      clock += 1;
      await declineOk('linear');
      await declineOk('github');
      expect(keys(store)).toHaveLength(2);

      // The person went back and granted `linear` after all: the card is
      // resolved and the buffer drops it.
      buffer.evictConnectorCard('cnv-ann', 'linear', raisedAt);

      const captured = await read({ id: 'u-ann' });
      expect(captured.statusCode).toBe(200);
      // `github` is still declined, so the list is empty either way — the
      // answer is unchanged and only the housekeeping moved.
      expect(captured.body).toEqual({ grants: [] });
      expect(keys(store)).toEqual([
        grantDeclineKey('u-ann', 'a-quill', 'connector', 'github'),
      ]);
    });

    /*
      THE SECOND COST, MEASURED. Not "a row went away" — the scan the person
      waits on getting smaller. `scans` records what `storage:list-prefix`
      actually handed back on each read.
    */
    it('shrinks the scan the next mount pays for', async () => {
      const store = registerStorage();
      buffer.appendPermissionCard('cnv-ann', connector('github'), {
        userId: 'u-ann',
        agentId: 'a-quill',
      });
      clock += 1;
      await declineOk('github');
      // Nine refusals for cards that are long gone — a year of "Not now".
      for (let i = 0; i < 9; i += 1) {
        store.set(
          grantDeclineKey('u-ann', 'a-quill', 'connector', `gone-${i}`),
          new TextEncoder().encode(JSON.stringify({ declinedAt: clock })),
        );
      }
      expect(keys(store)).toHaveLength(10);

      await read({ id: 'u-ann' });
      await read({ id: 'u-ann' });

      expect(scans).toEqual([10, 1]);
      expect(keys(store)).toEqual([
        grantDeclineKey('u-ann', 'a-quill', 'connector', 'github'),
      ]);
    });

    /*
      ONE PERSON'S HOUSEKEEPING IS NOT ANOTHER'S. The prefix scan is already
      per-user, so this is really a check that nothing widened it on the way to
      a delete — the failure mode being a reclaim that walks the namespace it
      just proved it should not be reading.
    */
    it('never reclaims another user’s marker', async () => {
      const store = registerStorage();
      buffer.appendPermissionCard('cnv-ann', connector('github'), {
        userId: 'u-ann',
        agentId: 'a-quill',
      });
      clock += 1;
      await declineOk('github');
      const bobs = grantDeclineKey('u-bob', 'a-scout', 'connector', 'github');
      store.set(
        bobs,
        new TextEncoder().encode(JSON.stringify({ declinedAt: clock })),
      );

      await read({ id: 'u-ann' });

      expect(store.has(bobs)).toBe(true);
    });

    /*
      THE GUARD TASK-444 LOST ONCE. A mount with nothing pending does not go to
      the store at all — and pruning, which would dearly love a scan, does not
      get to be the reason it starts. The markers stay; they are unread, so
      they cost this read nothing.
    */
    it('does not scan — or prune — on a mount with nothing pending', async () => {
      const store = registerStorage();
      store.set(
        grantDeclineKey('u-ann', 'a-quill', 'connector', 'gone'),
        new TextEncoder().encode(JSON.stringify({ declinedAt: 1 })),
      );

      const captured = await read({ id: 'u-ann' });

      expect(captured.body).toEqual({ grants: [] });
      expect(scans).toEqual([]);
      expect(keys(store)).toHaveLength(1);
    });

    /*
      DEGRADATION DIRECTION. A KV store with no exact-key delete answers the
      read exactly as it did before TASK-482 — the manifest says so, and this
      is the assertion behind that sentence. Both rows are still there
      afterwards, so "degraded" means the housekeeping did not run, not that it
      ran through some other hook. (The unit test next door is the one that
      pins WHICH other hook: it asserts `storage:delete-prefix` was never
      called, because a fallback to it would take a prefix-colliding sibling
      with it. A throw here would be swallowed by the reclaim's try/catch and
      this test would not notice.)
    */
    it('answers the read unchanged when the store cannot delete one key', async () => {
      const store = registerStorage({ noDelete: true });
      buffer.appendPermissionCard('cnv-ann', connector('github'), {
        userId: 'u-ann',
        agentId: 'a-quill',
      });
      clock += 1;
      await declineOk('github');
      store.set(
        grantDeclineKey('u-ann', 'a-quill', 'connector', 'gone'),
        new TextEncoder().encode(JSON.stringify({ declinedAt: clock })),
      );

      const captured = await read({ id: 'u-ann' });

      expect(captured.statusCode).toBe(200);
      expect(captured.body).toEqual({ grants: [] });
      expect(keys(store)).toHaveLength(2);
    });
  });
});
