/**
 * `expiry.ts` — hermetic tests.
 *
 * No Postgres: a real `HookBus` from `@ax/core`, `createFakeStore()` for the
 * `DecisionStore`. The store's own conditional-update contract is covered
 * against real Postgres in `store.test.ts`; this file is about what
 * `sweepExpired`/`runDueReplays` decide to touch and how many times.
 */
import { describe, expect, it } from 'vitest';
import { HookBus, makeAgentContext, type ToolCall } from '@ax/core';
import {
  reclaimStrandedReplays,
  runDueDeliveries,
  runDueReplays,
  STRANDED_REPLAY_TIMEOUT_MS,
  sweepExpired,
} from '../expiry.js';
import type { Decision } from '../types.js';
import { createFakeStore, type FakeStore } from './fake-store.js';

const NOW = new Date('2026-08-20T09:00:00.000Z');
/** The rows' owner taking their own yes, in their own turn (TASK-1095 `ApprovalTaker`). */
const OWNER = { userId: 'owner-1', outsider: false, conversationId: 'conv-1' } as const;
const ONE_SEC = 1000;

const CALL: ToolCall = {
  id: 'call-1',
  name: 'request_connector',
  input: { reason: 'I need the Linear key' },
};

function base(over: Partial<Decision> = {}): Decision {
  return {
    id: 'dec_1',
    agentId: 'agent-1',
    ownerUserId: 'owner-1',
    conversationId: 'conv-1',
    kind: 'action',
    attendance: 'unattended',
    status: 'pending',
    call: CALL,
    callFingerprint: 'fp-1',
    ruleId: 'connectors.request',
    irreversible: true,
    freshness: null,
    summary: 'Wants to gain access to a new service or key',
    detail: 'It stopped before running request_connector.',
    preview: null,
    primaryLabel: 'Yes, go ahead',
    secondaryLabel: 'Show me the details',
    ghostLabel: "No — I'll handle it",
    approvedText: 'You said yes, so it may gain access to a new service or key.',
    dismissedText: 'You turned this down. Nothing ran.',
    createdAt: '2026-08-18T09:00:00.000Z',
    expiresAt: '2026-08-22T09:00:00.000Z',
    resolvedAt: null,
    staleReason: null,
    consumedAt: null,
    replayDueAt: null,
    replayClaimedAt: null,
    replayedAt: null,
    replayAbandonedAt: null,
    replayError: null,
    deliveryDueAt: null,
    deliveredAt: null,
    approvalScope: 'once',
    consentExpectedRevision: null,
    consentDeliveryState: 'none',
    consentGranted: null,
    consentDeliveryClaimedAt: null,
    routineReleaseAt: null,
    routineAuthorizationId: null,
    routineExecutionFingerprint: null,
    routineOutcome: null,
    routineFailureCode: null,
    routineFailureField: null,

    ...over,
  };
}

const logCtx = makeAgentContext({
  sessionId: 'sweep-session',
  agentId: 'sweep',
  userId: 'sweep',
});

describe('sweepExpired', () => {
  it('moves a row one second past expiresAt, leaves one a second short, and never touches a resolved row', async () => {
    const store = createFakeStore();

    const past = base({
      id: 'dec_past',
      status: 'pending',
      expiresAt: new Date(NOW.getTime() - ONE_SEC).toISOString(),
    });
    const notYet = base({
      id: 'dec_not_yet',
      status: 'pending',
      expiresAt: new Date(NOW.getTime() + ONE_SEC).toISOString(),
    });
    const resolved = base({
      id: 'dec_resolved',
      status: 'dismissed',
      expiresAt: new Date(NOW.getTime() - 10 * ONE_SEC).toISOString(),
      resolvedAt: new Date(NOW.getTime() - 20 * ONE_SEC).toISOString(),
    });
    store.rows.set(past.id, past);
    store.rows.set(notYet.id, notYet);
    store.rows.set(resolved.id, resolved);

    const moved = await sweepExpired(store, NOW);

    expect(moved).toBe(1);
    expect(store.rows.get('dec_past')!.status).toBe('expired');
    expect(store.rows.get('dec_not_yet')!.status).toBe('pending');
    expect(store.rows.get('dec_resolved')!.status).toBe('dismissed');
  });
});

describe('runDueReplays', () => {
  it('claims a due row, replays it through the registered executor, and returns 1', async () => {
    const bus = new HookBus();
    const received: unknown[] = [];
    bus.registerService('tool:execute:request_connector', 'test', async (_ctx, input) => {
      received.push(input);
      return { ok: true };
    });
    const store = createFakeStore();
    const due = base({
      id: 'dec_due',
      status: 'executed',
      replayDueAt: new Date(NOW.getTime() - ONE_SEC).toISOString(),
    });
    store.rows.set(due.id, due);

    const ran = await runDueReplays({ store, bus, now: () => NOW, logCtx });

    expect(ran).toBe(1);
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual(due.call);
    expect(store.rows.get('dec_due')!.status).toBe('executed');
    expect(store.rows.get('dec_due')!.replayDueAt).toBeNull();
  });

  it('does not pick up a row whose replayDueAt is still in the future', async () => {
    const bus = new HookBus();
    let calls = 0;
    bus.registerService('tool:execute:request_connector', 'test', async () => {
      calls += 1;
      return {};
    });
    const store = createFakeStore();
    const notYet = base({
      id: 'dec_future',
      status: 'executed',
      replayDueAt: new Date(NOW.getTime() + ONE_SEC).toISOString(),
    });
    store.rows.set(notYet.id, notYet);

    const ran = await runDueReplays({ store, bus, now: () => NOW, logCtx });

    expect(ran).toBe(0);
    expect(calls).toBe(0);
    expect(store.rows.get('dec_future')!.replayDueAt).not.toBeNull();
  });

  it('is one-shot: calling it twice in a row executes the tool exactly once', async () => {
    const bus = new HookBus();
    let calls = 0;
    bus.registerService('tool:execute:request_connector', 'test', async () => {
      calls += 1;
      return {};
    });
    const store = createFakeStore();
    const due = base({
      id: 'dec_due',
      status: 'executed',
      replayDueAt: new Date(NOW.getTime() - ONE_SEC).toISOString(),
    });
    store.rows.set(due.id, due);

    const first = await runDueReplays({ store, bus, now: () => NOW, logCtx });
    const second = await runDueReplays({ store, bus, now: () => NOW, logCtx });

    expect(first).toBe(1);
    expect(second).toBe(0);
    expect(calls).toBe(1);
  });

  it('honours limit', async () => {
    const bus = new HookBus();
    let calls = 0;
    bus.registerService('tool:execute:request_connector', 'test', async () => {
      calls += 1;
      return {};
    });
    const store = createFakeStore();
    for (const id of ['dec_a', 'dec_b', 'dec_c']) {
      store.rows.set(
        id,
        base({
          id,
          status: 'executed',
          replayDueAt: new Date(NOW.getTime() - ONE_SEC).toISOString(),
        }),
      );
    }

    const ran = await runDueReplays({ store, bus, now: () => NOW, limit: 2, logCtx });

    expect(ran).toBe(2);
    expect(calls).toBe(2);
  });

  it('returns 0 and calls nothing when there is nothing due', async () => {
    const bus = new HookBus();
    let calls = 0;
    bus.registerService('tool:execute:request_connector', 'test', async () => {
      calls += 1;
      return {};
    });
    const store = createFakeStore();

    const ran = await runDueReplays({ store, bus, now: () => NOW, logCtx });

    expect(ran).toBe(0);
    expect(calls).toBe(0);
  });
});

/**
 * The cutoff arithmetic, and nothing else — the predicates it feeds are pinned
 * against real Postgres in `store.test.ts`, and the whole path is driven
 * through a real crash in the canary.
 *
 * What is worth a hermetic test is the DIRECTION and the BOUNDARY: a sign error
 * here would reclaim every flight the instant it was taken, which is the one
 * outcome worse than the bug — an approval cancelled while its call is still on
 * its way out.
 */
describe('reclaimStrandedReplays', () => {
  function strandedAt(claimedAt: Date): ReturnType<typeof createFakeStore> {
    const store = createFakeStore();
    store.rows.set(
      'dec_stranded',
      base({
        id: 'dec_stranded',
        status: 'executed',
        resolvedAt: claimedAt.toISOString(),
        replayClaimedAt: claimedAt.toISOString(),
      }),
    );
    return store;
  }

  it('takes a flight that has been out for exactly the timeout, and leaves one a millisecond short', async () => {
    // Inclusive at the boundary, the same way `claimDueReplays` treats a
    // replay that is due to the millisecond. A flight taken exactly
    // `STRANDED_REPLAY_TIMEOUT_MS` ago has been out for exactly the timeout,
    // and the timeout is what "long enough" means.
    const onTheLine = new Date(NOW.getTime() - STRANDED_REPLAY_TIMEOUT_MS);
    const store = strandedAt(onTheLine);
    expect(await reclaimStrandedReplays({ store, now: NOW, logCtx })).toBe(1);
    const row = store.rows.get('dec_stranded')!;
    expect(row.status).toBe('failed');
    expect(row.replayAbandonedAt).toBe(NOW.toISOString());

    // And a millisecond short of it is left alone — which is the assertion
    // that would catch a sign error, the one mistake here that matters: a
    // cutoff of `now + timeout` would reclaim every flight the instant it was
    // taken.
    const younger = strandedAt(new Date(onTheLine.getTime() + 1));
    expect(await reclaimStrandedReplays({ store: younger, now: NOW, logCtx })).toBe(0);
    expect(younger.rows.get('dec_stranded')!.status).toBe('executed');
  });

  it('runs nothing — recovery is never a retry', async () => {
    // The safety property stated as a test. `reclaimStrandedReplays` takes no
    // bus and cannot reach an executor even in principle; this pins that the
    // signature stays that way.
    const store = strandedAt(new Date(NOW.getTime() - STRANDED_REPLAY_TIMEOUT_MS - 1));
    await reclaimStrandedReplays({ store, now: NOW, logCtx });
    expect(store.rows.get('dec_stranded')!.replayedAt).toBeNull();
    expect(store.rows.get('dec_stranded')!.consumedAt).toBeNull();
  });
});

/**
 * A pass takes one due row, settles it, and only then takes the next. Taking
 * the whole batch first started every row's clock at once: a row waiting behind
 * a slow call could be given up on, receipt and all, and then be sent.
 */
describe('a pass takes its rows one at a time', () => {
  const MIN = 60 * ONE_SEC;
  const at = (ms: number): string => new Date(NOW.getTime() + ms).toISOString();

  it('a due call waiting behind a hung one is not claimed, is never given up on, and is sent once', async () => {
    const store = createFakeStore();
    for (const [id, dueAgo] of [['dec_hung', 2], ['dec_next', 1]] as const) {
      store.rows.set(
        id,
        base({ id, status: 'executed', replayDueAt: at(-dueAgo * ONE_SEC), call: { ...CALL, id } }),
      );
    }
    const bus = new HookBus();
    let clock = NOW;
    let waiting: Decision | undefined;
    let givenUp: number | undefined;
    const sent: string[] = [];
    bus.registerService('tool:execute:request_connector', 'test', async (_ctx, input) => {
      const id = (input as ToolCall).id;
      sent.push(id);
      if (id !== 'dec_hung') return { ok: true };
      // The mark passes while this one is out, and the sweep gives it up.
      clock = new Date(NOW.getTime() + STRANDED_REPLAY_TIMEOUT_MS + MIN);
      waiting = store.rows.get('dec_next');
      givenUp = await reclaimStrandedReplays({ store, now: clock, logCtx });
      return { ok: true };
    });

    expect(await runDueReplays({ store, bus, now: () => clock, logCtx })).toBe(2);

    expect(waiting).toMatchObject({ status: 'executed', replayClaimedAt: null });
    expect(givenUp).toBe(1);
    expect(sent).toEqual(['dec_hung', 'dec_next']);
    // Its flight and its receipt carry the time it was really sent.
    expect(store.rows.get('dec_next')).toMatchObject({
      status: 'executed',
      replayClaimedAt: clock.toISOString(),
      replayedAt: clock.toISOString(),
      replayAbandonedAt: null,
    });
  });

  it('a hand-over that falls back to the host takes its flight when it is made, not when the pass began', async () => {
    const store = createFakeStore();
    for (const [id, dueAgo] of [['dec_hung', 2], ['dec_next', 1]] as const) {
      store.rows.set(
        id,
        base({
          id,
          status: 'executed',
          attendance: 'attended',
          deliveryDueAt: at(-dueAgo * ONE_SEC),
          call: { ...CALL, id },
        }),
      );
    }
    const bus = new HookBus();
    let clock = NOW;
    let waiting: Decision | undefined;
    let givenUp: number | undefined;
    const sent: string[] = [];
    // No `session:queue-work` on this bus: both hand-overs reach nobody.
    bus.registerService('tool:execute:request_connector', 'test', async (_ctx, input) => {
      const id = (input as ToolCall).id;
      sent.push(id);
      if (id === 'dec_hung') {
        waiting = store.rows.get('dec_next');
        clock = new Date(NOW.getTime() + STRANDED_REPLAY_TIMEOUT_MS + MIN);
      } else {
        givenUp = await reclaimStrandedReplays({ store, now: clock, logCtx });
      }
      return { ok: true };
    });

    expect(await runDueDeliveries({ store, bus, now: () => clock, logCtx })).toBe(2);

    expect(waiting).toMatchObject({ deliveryDueAt: at(-ONE_SEC), deliveredAt: null });
    // A flight taken a moment ago is nobody's to give up on.
    expect(givenUp).toBe(0);
    expect(sent).toEqual(['dec_hung', 'dec_next']);
    expect(store.rows.get('dec_next')).toMatchObject({
      status: 'executed',
      replayedAt: clock.toISOString(),
      replayAbandonedAt: null,
    });
  });

  it.each(['replays', 'deliveries'] as const)('a stopping host takes on no further %s, and leaves them due', async (kind) => {
    const store = createFakeStore();
    for (const id of ['dec_1', 'dec_2']) {
      store.rows.set(
        id,
        base({
          id,
          status: 'executed',
          ...(kind === 'replays' ? { replayDueAt: at(-ONE_SEC) } : { deliveryDueAt: at(-ONE_SEC) }),
          call: { ...CALL, id },
        }),
      );
    }
    const before = store.rows.get('dec_2');
    const bus = new HookBus();
    const sent: string[] = [];
    bus.registerService('tool:execute:request_connector', 'test', async (_ctx, input) => {
      sent.push((input as ToolCall).id);
      return { ok: true };
    });
    const run = kind === 'replays' ? runDueReplays : runDueDeliveries;

    expect(
      await run({ store, bus, now: () => NOW, logCtx, stopping: () => sent.length > 0 }),
    ).toBe(1);

    expect(sent).toEqual(['dec_1']);
    expect(store.rows.get('dec_2')).toEqual(before);
  });
});

/**
 * TASK-1046 — the sweep's half of an approved connector call.
 *
 * `runDueDeliveries` decides whether to TAKE THE FLIGHT before a hand-over that
 * found nobody falls back to the host, and it must ask the same question the
 * replay asks (`hostExecutorFor`). Ask it differently and the host makes a
 * connector call on a row nothing has closed: an Undo could land mid-call, and
 * a byte-identical agent call could cash the same yes — the double send the
 * flight exists to prevent.
 *
 * And both sweep paths must make the call as the DECISION's owner and agent,
 * never as the sweep (`logCtx` is the sweep's own ctx, user and agent
 * `sweep`): @ax/mcp-client re-derives access from that pair, and refuses a ctx
 * that does not match the payload.
 */
describe('the sweep and approved connector calls (TASK-1046)', () => {
  const CONNECTOR_CALL: ToolCall = {
    id: 'call-c',
    name: 'mcp.c5e0235982f.save_comment',
    input: { issueId: 'ENG-1', body: 'Shipped' },
  };

  /** What the connector hook saw: who asked, what was sent, and the row's flight marker at that moment. */
  interface ConnectorCallSeen {
    ctx: { userId: string; agentId: string };
    payload: unknown;
    flight: string | null;
  }

  /** The decision's own identity, the only one these calls may run under. */
  const DECISION_CTX = { userId: 'owner-1', agentId: 'agent-1' };
  const SENT = {
    userId: 'owner-1',
    agentId: 'agent-1',
    toolKey: 'mcp.c5e0235982f.save_comment',
    input: { issueId: 'ENG-1', body: 'Shipped' },
  };

  function connectorHost(store: FakeStore): {
    bus: HookBus;
    calls: ConnectorCallSeen[];
    policyCtx: Array<{ userId: string; agentId: string }>;
  } {
    const bus = new HookBus();
    const calls: ConnectorCallSeen[] = [];
    const policyCtx: Array<{ userId: string; agentId: string }> = [];
    bus.registerService('tool-policy:evaluate', 'test', async (ctx) => {
      policyCtx.push({ userId: ctx.userId, agentId: ctx.agentId });
      return { verdict: 'hold', ruleId: null, capability: null, irreversible: false, effect: [] };
    });
    bus.registerService('connectors:call-tool', 'test', async (ctx, payload) => {
      calls.push({
        ctx: { userId: ctx.userId, agentId: ctx.agentId },
        payload,
        flight: store.rows.get('dec_conn')?.replayClaimedAt ?? null,
      });
      return { outcome: 'succeeded' };
    });
    return { bus, calls, policyCtx };
  }

  it('a hand-over that finds nobody leaves an attended connector call to the agent: no flight, no host call (review F1)', async () => {
    // Every row this path sees was held in a chat (`attended`). Host replay is
    // for calls held during a task run: a host-made call here would never
    // reach the agent, whose next turn in the thread re-issues it and meets a
    // second card. So the hand-over's fallback parks it, as it did before
    // TASK-1046, and the agent's own identical call cashes the yes once.
    const store = createFakeStore();
    store.rows.set(
      'dec_conn',
      base({
        id: 'dec_conn',
        status: 'executed',
        attendance: 'attended',
        irreversible: false,
        call: CONNECTOR_CALL,
        resolvedAt: new Date(NOW.getTime() - 11 * ONE_SEC).toISOString(),
        deliveryDueAt: new Date(NOW.getTime() - ONE_SEC).toISOString(),
      }),
    );
    const { bus, calls, policyCtx } = connectorHost(store);

    // No `session:queue-work` on this bus: the hand-over reaches nobody.
    expect(await runDueDeliveries({ store, bus, now: () => NOW, logCtx })).toBe(1);

    expect(calls).toEqual([]);
    expect(policyCtx).toEqual([]);
    expect(store.rows.get('dec_conn')).toMatchObject({
      status: 'approved-pending-agent',
      replayClaimedAt: null,
      replayedAt: null,
    });
    // The yes stands at the gate for the agent's own identical call, once.
    expect(await store.takeApproval('agent-1', 'fp-1', OWNER, NOW.toISOString())).not.toBeNull();
    expect(await store.takeApproval('agent-1', 'fp-1', OWNER, NOW.toISOString())).toBeNull();
  });

  it('a deferred connector replay is made through connectors:call-tool, as the decision’s owner and agent', async () => {
    // Structural, and unreachable today: tool-policy answers
    // `irreversible: false` for every connector key, so no connector approval
    // defers. The deferred path still asks the same helper, and the undo-window
    // follow-up (should outward connector writes wait?) would open it.
    const store = createFakeStore();
    store.rows.set(
      'dec_conn',
      base({
        id: 'dec_conn',
        status: 'executed',
        attendance: 'unattended',
        irreversible: true,
        call: CONNECTOR_CALL,
        resolvedAt: new Date(NOW.getTime() - 11 * ONE_SEC).toISOString(),
        replayDueAt: new Date(NOW.getTime() - ONE_SEC).toISOString(),
      }),
    );
    const { bus, calls, policyCtx } = connectorHost(store);

    expect(await runDueReplays({ store, bus, now: () => NOW, logCtx })).toBe(1);

    expect(calls).toEqual([{ ctx: DECISION_CTX, payload: SENT, flight: NOW.toISOString() }]);
    expect(policyCtx).toEqual([DECISION_CTX]);
    expect(store.rows.get('dec_conn')).toMatchObject({
      status: 'executed',
      replayDueAt: null,
      replayedAt: NOW.toISOString(),
    });
  });

  it('never picks up a row already parked for the agent: it was approved for "the next time it tries"', async () => {
    // Decision 7. A parked connector approval keeps its status once the host
    // CAN make the call: firing a days-old call out of context would surprise
    // the person who said yes to something else.
    const store = createFakeStore();
    const parked = base({
      id: 'dec_conn',
      status: 'approved-pending-agent',
      attendance: 'unattended',
      irreversible: false,
      call: CONNECTOR_CALL,
      resolvedAt: new Date(NOW.getTime() - 2 * 24 * 60 * 60 * ONE_SEC).toISOString(),
    });
    store.rows.set(parked.id, parked);
    const { bus, calls } = connectorHost(store);

    await runDueReplays({ store, bus, now: () => NOW, logCtx });
    await runDueDeliveries({ store, bus, now: () => NOW, logCtx });
    await reclaimStrandedReplays({ store, now: NOW, logCtx });

    expect(calls).toEqual([]);
    expect(store.rows.get('dec_conn')).toEqual(parked);
  });
});
