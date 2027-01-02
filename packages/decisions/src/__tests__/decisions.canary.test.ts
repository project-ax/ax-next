/**
 * The canary: the whole path, through a real bus, a real Postgres, and the
 * real `@ax/tool-policy` rule table.
 *
 * hold → durable row → approve → exactly one authorised retry.
 *
 * This is also where the half-wired window on `tool-policy:evaluate` is proved
 * closed: nothing here stubs it, so if `@ax/decisions` ever stopped calling it
 * the hold would stop happening and every test below would fail.
 */
import { createDatabasePostgresPlugin } from '@ax/database-postgres';
import {
  createTestHarness,
  stopPostgresContainer,
  type TestHarness,
  startTestContainer,
} from '@ax/test-harness';
import {
  BUILTIN_RULES,
  createToolPolicyPlugin,
  type PolicyRule,
  type ToolPolicyPluginOptions,
} from '@ax/tool-policy';
import {
  createLogger,
  isHold,
  isRejection,
  PluginError,
  reject,
  type AgentContext,
  type Hold,
  type ToolCall,
} from '@ax/core';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { STRANDED_REPLAY_TIMEOUT_MS } from '../expiry.js';
import { UNDO_WINDOW_MS } from '../machine.js';
import {
  ABANDONED_RECEIPT,
  CLAIM_ALREADY_RAN_DETAIL,
  CLAIM_OUTCOME_UNKNOWN_DETAIL,
  CLAIM_REFUSED_DETAIL,
  CONNECTOR_CALL_DETAIL,
  CONNECTOR_POLICY_DENIED_DETAIL,
  FAILED_RECEIPT,
  PENDING_AGENT_RECEIPT,
  TOOL_ERROR_RECEIPT,
} from '../templates.js';
import { createDecisionsPlugin, type DecisionsPluginOptions } from '../plugin.js';
import type {
  Decision,
  DecisionReceipt,
  DecisionRaisedPayload,
  DecisionsApproveOutput,
  DecisionsCountInput,
  DecisionsCountOutput,
  DecisionsDismissOutput,
  DecisionsGetOutput,
  DecisionsListOutput,
  DecisionsRecentReceiptsInput,
  DecisionsRecentReceiptsOutput,
  DecisionsSweepOutput,
  DecisionsUndoOutput,
} from '../types.js';

let container: StartedPostgreSqlContainer;
let connectionString: string;
const harnesses: TestHarness[] = [];

/**
 * `sweepIntervalMs: 0` disables the maintenance timer in every boot below.
 * A background sweep firing mid-assertion would make the deferred-replay and
 * expiry tests race a clock; the ones that need a sweep drive `decisions:sweep`
 * themselves and get a deterministic answer back.
 */
async function boot(
  decisions: DecisionsPluginOptions = {},
  policy: ToolPolicyPluginOptions = { rules: [...BUILTIN_RULES, SANDBOX_HOLD_RULE] },
  channels: Record<string, Channel> = liveChannels(),
  /**
   * Makes `session:queue-work` refuse, the way the real one does when the
   * reaper tore the session down after we had already looked and found it
   * alive. That millisecond is the only gap the liveness read cannot close, so
   * it needs a way to be reproduced.
   */
  queue: { throws?: string } = {},
): Promise<TestHarness & { delivered: DeliveredEntry[]; stopAdmission: () => void }> {
  const delivered: DeliveredEntry[] = [];
  const plugin = createDecisionsPlugin({ sweepIntervalMs: 0, ...decisions });
  const h = await createTestHarness({
    // AW-6. Two stand-ins for plugins @ax/decisions reaches through
    // `optionalCalls`. Nothing about attendance is injected any more — the
    // plugin resolves it through `conversations:get-metadata` exactly as it
    // does in the k8s preset, so a regression in that path fails HERE rather
    // than only in the cluster.
    services: {
      'conversations:get-metadata': async (_c, input) => {
        const { conversationId, userId } = input as {
          conversationId: string;
          userId: string;
        };
        const row = channels[conversationId];
        if (row === undefined || row.userId !== userId) {
          throw new PluginError({
            code: 'not-found',
            plugin: 'stub-conversations',
            message: `conversation '${conversationId}' not found`,
          });
        }
        return {
          conversationId,
          userId,
          agentId: 'a1',
          runnerType: null,
          runnerSessionId: null,
          title: null,
          lastActivityAt: null,
          createdAt: '2026-08-21T09:00:00.000Z',
          origin: row.origin,
          activeSessionId: row.activeSessionId,
        };
      },
      'session:queue-work': async (_c, input) => {
        if (queue.throws !== undefined) {
          throw new PluginError({
            code: 'unknown-session',
            plugin: 'stub-sessions',
            message: queue.throws,
          });
        }
        delivered.push(input as DeliveredEntry);
        return { cursor: delivered.length - 1 };
      },
    },
    plugins: [
      createDatabasePostgresPlugin({ connectionString }),
      // Registration order matters and is asserted in the k8s preset test:
      // decisions must be able to see tool-policy's hook, and its subscriber
      // must run after anything that can deny outright.
      createToolPolicyPlugin(policy),
      plugin,
    ],
  });
  harnesses.push(h);
  // What the kernel calls on every plugin before it shuts any of them down.
  return Object.assign(h, { delivered, stopAdmission: () => void plugin.stopAdmission?.() });
}

/** What the stub conversations store holds for one conversation. */
interface Channel {
  origin: 'web' | 'routine' | 'slack';
  activeSessionId: string | null;
  userId: string;
}

interface DeliveredEntry {
  sessionId: string;
  entry: { type: string; decisionId: string; outcome: string; note: string; reqId?: string };
}

/**
 * The two channels every canary boot has: a live web thread someone is
 * watching, and a routine's own conversation with no session behind it.
 *
 * `conv-web` carries an `activeSessionId` because that is what ATTENDED means
 * mechanically — the runner is parked on that session's inbox waiting for the
 * answer.
 *
 * A FUNCTION rather than a shared constant: a session ENDING between the hold
 * and the approval is the whole of TASK-277, and the only way to say that to
 * the stub is to mutate the map it reads. One shared object would carry that
 * mutation into every other test in the file.
 */
function liveChannels(): Record<string, Channel> {
  return {
    'conv-web': { origin: 'web', activeSessionId: 'sess-warm', userId: 'u1' },
    'conv-tick': { origin: 'routine', activeSessionId: null, userId: 'u1' },
  };
}

/**
 * The rule `HOLD_RULE` and `IRREVERSIBLE_RULES` are built from: the first hold
 * in the table that holds WHOEVER is there. `connectors.request` comes
 * first, but since TASK-1135 it holds only when nobody is there to answer its
 * own card (`holdsOnlyUnattended`), and most tests here hold on the attended
 * path. Its own block, over the real table, is
 * `request_connector over the real rule table (TASK-1135)` below.
 */
const holdsWhoeverIsThere = (r: PolicyRule): boolean =>
  r.verdict === 'hold' && r.holdsOnlyUnattended !== true;

/**
 * No rule in `BUILTIN_RULES` is marked `irreversible` — deliberately, and the
 * rule table says so. So the deferred-replay path needs an injected table. It
 * is the same shape a real irreversible rule would have; only the flag differs
 * from `HOLD_RULE`.
 */
const IRREVERSIBLE_RULES = [{ ...BUILTIN_RULES.find(holdsWhoeverIsThere)!, irreversible: true }];

beforeAll(async () => {
  container = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine'));
  connectionString = container.getConnectionUri();
}, 120_000);

afterEach(async () => {
  while (harnesses.length > 0) await harnesses.pop()!.close({ onError: () => {} });
  const c = new pg.Client({ connectionString });
  await c.connect();
  try {
    await c.query('DROP TABLE IF EXISTS decisions_v1_decisions');
  } finally {
    await c.end().catch(() => {});
  }
});

afterAll(async () => {
  if (container) await stopPostgresContainer(container);
});

const HOLD_RULE = BUILTIN_RULES.find(holdsWhoeverIsThere)!;
const DENY_RULE = BUILTIN_RULES.find((r) => r.verdict === 'deny')!;
const ALLOW_RULE = BUILTIN_RULES.find((r) => r.verdict === 'allow')!;
/**
 * A SECOND held tool, and the one the host can never replay. It runs in the
 * sandbox, so no `tool:execute:<tool>` hook exists — which is exactly the fourth
 * row of AW-5's table, not a gap in the harness. No built-in rule holds such a
 * tool any more, so the table gets one of its own. A person still can: "Ask
 * first" on `Bash`.
 */
const SANDBOX_HOLD_RULE: PolicyRule = {
  id: 'test.sandbox-only',
  match: { tool: 'sandbox_only' },
  providedBy: 'sandbox',
  verdict: 'hold',
  capability: 'make a digest in its own workspace',
  subject: 'agent',
  provenance: 'rule',
};

/** The ATTENDED path: a live web thread with a warm session behind it. */
function userCtx(h: TestHarness): AgentContext {
  return h.ctx({ agentId: 'a1', userId: 'u1', conversationId: 'conv-web', sessionId: 's1' });
}

/**
 * The UNATTENDED path: a routine's own conversation.
 *
 * AW-6: attendance comes from the CONVERSATION's channel, not from
 * `ctx.source`. This ctx deliberately does NOT set `source: 'routine'` — if
 * anything in the gate ever starts reading it again, the unattended tests
 * below keep passing for the wrong reason, and this is where that would be
 * hidden.
 */
function routineCtx(h: TestHarness): AgentContext {
  return h.ctx({
    agentId: 'a1',
    userId: 'u1',
    conversationId: 'conv-tick',
    sessionId: 's-routine',
  });
}

/**
 * TASK-1095. Slack threads (origin `'slack'`), each with a warm session behind
 * it, the way the orchestrator binds one for a Slack turn as for a web one.
 * channel-slack runs a DM, and a member's turn in a connected channel, as
 * `source: 'user'`; an outsider's turn in a connected channel runs as
 * `source: 'external'`, as whoever connected the channel, in a conversation of
 * its own (`conv-slack-outsider`).
 */
function slackChannels(): Record<string, Channel> {
  return {
    ...liveChannels(),
    'conv-slack': { origin: 'slack', activeSessionId: 'sess-slack', userId: 'u1' },
    'conv-slack-outsider': { origin: 'slack', activeSessionId: 'sess-slack-outsider', userId: 'u1' },
  };
}

function slackCtx(
  h: TestHarness,
  source: 'user' | 'external',
  conversationId: 'conv-slack' | 'conv-slack-outsider' = source === 'user' ? 'conv-slack' : 'conv-slack-outsider',
  sessionId = 's-slack',
): AgentContext {
  return h.ctx({ agentId: 'a1', userId: 'u1', conversationId, sessionId, source });
}

const CALL = { id: 'c1', name: HOLD_RULE.match.tool, input: { to: 'a@b.c' } };
/**
 * The same tool with other input, so a second hold for the same person and
 * agent is a second question rather than a reuse of the first (TASK-254).
 */
const OTHER_CALL = { id: 'c-other', name: HOLD_RULE.match.tool, input: { to: 'x@y.z' } };
const SANDBOX_CALL = {
  id: 'c-sandbox',
  name: SANDBOX_HOLD_RULE.match.tool,
  input: { name: 'weekly-digest' },
};

/**
 * Stand in for a host-side tool executor — the same dynamic
 * `tool:execute:<name>` service hook `tool.execute-host` dispatches to. What
 * it records is the argument the replay actually handed it, which is the only
 * way to prove the card was WYSIWYG.
 */
function recordExecutor(
  h: TestHarness,
  toolName: string,
  opts: { throws?: string } = {},
): { calls: ToolCall[]; ctxs: AgentContext[] } {
  const calls: ToolCall[] = [];
  const ctxs: AgentContext[] = [];
  h.bus.registerService<ToolCall, unknown>(
    `tool:execute:${toolName}`,
    '@ax/decisions/test/host-tool',
    async (ctx, call) => {
      ctxs.push(ctx);
      calls.push(call);
      if (opts.throws !== undefined) throw new Error(opts.throws);
      return { ok: true };
    },
  );
  return { calls, ctxs };
}

/** Fire a held call and hand back the decision id off the hold itself. */
async function holdAndId(
  h: TestHarness,
  ctx: AgentContext,
  call: { id: string; name: string; input: unknown },
): Promise<string> {
  const fired = await h.bus.fire('tool:pre-call', ctx, call);
  expect(isHold(fired)).toBe(true);
  return (fired as unknown as Hold).hold.decisionId;
}

/**
 * `approval` carries what the approving surface adds about this yes. Review F2:
 * `requestShownInFull: true` says the card showed the whole request, and only
 * then does the host make a CONNECTOR call. Every other caller here sends
 * nothing, which is what a host tool's replay is unaffected by.
 */
function approve(
  h: TestHarness,
  ctx: AgentContext,
  decisionId: string,
  approval: { requestShownInFull?: unknown } = {},
): Promise<DecisionsApproveOutput> {
  return h.bus.call<unknown, DecisionsApproveOutput>('decisions:approve', ctx, {
    decisionId,
    userId: 'u1',
    ...approval,
  });
}

async function readDecision(
  h: TestHarness,
  ctx: AgentContext,
  decisionId: string,
): Promise<Decision> {
  const { decision } = await h.bus.call<unknown, DecisionsGetOutput>('decisions:get', ctx, {
    decisionId,
    userId: 'u1',
  });
  return decision!;
}

/**
 * Read this agent's receipts back off the rows, through the real hook.
 *
 * A PULL, not a spy on a fire, and that is the point of TASK-279. The old
 * helper subscribed to `decisions:executed` and collected what went past —
 * which measured that an event was emitted, not that any receipt existed. It
 * could not have caught the fact that nothing in the deployment subscribed, and
 * it did not. Reading is the same thing the Activity feed does, so a receipt
 * that fails to appear here fails to appear there.
 */
async function readReceipts(h: TestHarness): Promise<DecisionReceipt[]> {
  const out = await h.bus.call<DecisionsRecentReceiptsInput, DecisionsRecentReceiptsOutput>(
    'decisions:recent-receipts-for-agent',
    userCtx(h),
    { userId: 'u1', agentId: 'a1' },
  );
  return out.receipts;
}

/**
 * A clock the test moves (TASK-574). An attended approval tells the warm agent
 * only once the undo window closes, so every test that wants the delivery has
 * to get past that window — and a test that waited the ten seconds out would be
 * a test that sleeps.
 */
function movableClock(start = '2026-08-21T09:00:00.000Z'): {
  now: () => Date;
  advance: (ms: number) => void;
  pastWindow: () => void;
} {
  let at = new Date(start);
  const advance = (ms: number): void => {
    at = new Date(at.getTime() + ms);
  };
  return { now: () => at, advance, pastWindow: () => advance(UNDO_WINDOW_MS + 1) };
}

/** One maintenance pass, the way the timer (or the nudge) runs it. */
function sweepNow(h: TestHarness, ctx: AgentContext = userCtx(h)): Promise<DecisionsSweepOutput> {
  return h.bus.call<unknown, DecisionsSweepOutput>('decisions:sweep', ctx, {});
}

describe('decisions canary', () => {
  it('a held call becomes a durable row, and approving it authorises exactly one retry', async () => {
    // TASK-1135: the rule every attended test in this file holds on must hold
    // whoever is there. One that holds only unattended calls lets them run.
    expect(HOLD_RULE.holdsOnlyUnattended).not.toBe(true);
    expect(IRREVERSIBLE_RULES[0]!.holdsOnlyUnattended).not.toBe(true);
    const h = await boot();
    const ctx = userCtx(h);

    const fired = await h.bus.fire('tool:pre-call', ctx, CALL);
    expect(isHold(fired)).toBe(true);

    const { decisions } = await h.bus.call<unknown, DecisionsListOutput>(
      'decisions:list',
      ctx,
      { userId: 'u1', status: 'pending' },
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.call).toEqual(CALL);
    expect(decisions[0]!.ruleId).toBe(HOLD_RULE.id);
    // The sentence a human reads comes from the rule that held the call.
    expect(decisions[0]!.summary).toContain(HOLD_RULE.capability);

    const approved = await h.bus.call<unknown, DecisionsApproveOutput>(
      'decisions:approve',
      ctx,
      { decisionId: decisions[0]!.id, userId: 'u1' },
    );
    expect(approved.decision!.status).toBe('executed');
    // The ATTENDED path: the agent is still warm, so the HOST ran nothing —
    // it says so, and it says whose job it is. The standing authorisation is
    // what the agent's own retry cashes in, two lines below.
    expect(approved.executed).toBe(false);
    expect(approved.path).toBe('agent-executes');
    expect(approved.error).toBeNull();
    // TASK-574: the warm agent is told when the undo window closes, not now.
    expect(approved.pendingUntil).toBe(
      new Date(Date.parse(approved.decision!.resolvedAt!) + UNDO_WINDOW_MS).toISOString(),
    );

    // The warm agent re-issues its call…
    expect((await h.bus.fire('tool:pre-call', ctx, CALL)).rejected).toBe(false);
    // …exactly once.
    expect(isHold(await h.bus.fire('tool:pre-call', ctx, CALL))).toBe(true);
  });

  it('the durable row survives a full restart of the plugin', async () => {
    const first = await boot();
    await first.bus.fire('tool:pre-call', userCtx(first), CALL);
    await harnesses.pop()!.close({ onError: () => {} });

    // Same database, brand new bus and plugin instances.
    const h = await boot();
    const { decisions } = await h.bus.call<unknown, DecisionsListOutput>(
      'decisions:list',
      userCtx(h),
      { userId: 'u1' },
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.call).toEqual(CALL);
  });

  it('an approval is byte-bound to the call the human read', async () => {
    const h = await boot();
    const ctx = userCtx(h);
    await h.bus.fire('tool:pre-call', ctx, CALL);
    const { decisions } = await h.bus.call<unknown, DecisionsListOutput>(
      'decisions:list',
      ctx,
      { userId: 'u1' },
    );
    await h.bus.call('decisions:approve', ctx, {
      decisionId: decisions[0]!.id,
      userId: 'u1',
    });

    // One character different. Holds again — and leaves a second row, so the
    // human sees the substitution rather than it silently passing.
    const tampered = { ...CALL, input: { to: 'attacker@example.com' } };
    expect(isHold(await h.bus.fire('tool:pre-call', ctx, tampered))).toBe(true);
    const after = await h.bus.call<unknown, DecisionsListOutput>('decisions:list', ctx, {
      userId: 'u1',
      status: 'pending',
    });
    expect(after.decisions).toHaveLength(1);
    expect(after.decisions[0]!.call).toEqual(tampered);
  });

  it('a denied tool is denied and NOT held — no row, no question for a human', async () => {
    const h = await boot();
    const ctx = userCtx(h);
    const fired = await h.bus.fire('tool:pre-call', ctx, {
      id: 'c2',
      name: DENY_RULE.match.tool,
      input: {},
    });
    expect(fired.rejected).toBe(true);
    expect(isHold(fired)).toBe(false);

    const { decisions } = await h.bus.call<unknown, DecisionsListOutput>(
      'decisions:list',
      ctx,
      { userId: 'u1' },
    );
    expect(decisions).toEqual([]);
  });

  it('an allowed tool passes straight through with its call intact', async () => {
    const h = await boot();
    const call = { id: 'c3', name: ALLOW_RULE.match.tool, input: { q: 'weather' } };
    const fired = await h.bus.fire('tool:pre-call', userCtx(h), call);
    expect(fired.rejected).toBe(false);
    expect((fired as { payload: unknown }).payload).toEqual(call);
  });

  it('a tool no rule mentions passes through', async () => {
    const h = await boot();
    const fired = await h.bus.fire('tool:pre-call', userCtx(h), {
      id: 'c4',
      name: 'Bash',
      input: { command: 'ls' },
    });
    expect(fired.rejected).toBe(false);
  });

  it('dismiss records the authored line and never authorises anything', async () => {
    const h = await boot();
    const ctx = userCtx(h);
    await h.bus.fire('tool:pre-call', ctx, CALL);
    const { decisions } = await h.bus.call<unknown, DecisionsListOutput>(
      'decisions:list',
      ctx,
      { userId: 'u1' },
    );
    const dismissed = await h.bus.call<unknown, { decision: Decision | null }>(
      'decisions:dismiss',
      ctx,
      { decisionId: decisions[0]!.id, userId: 'u1' },
    );
    expect(dismissed.decision!.status).toBe('dismissed');
    // The dismissed line is the STORED one, not a rewrite of the approved one.
    expect(dismissed.decision!.dismissedText).toBe(decisions[0]!.dismissedText);
    expect(dismissed.decision!.dismissedText).not.toBe(decisions[0]!.approvedText);

    // Still held — a dismissal authorises nothing.
    expect(isHold(await h.bus.fire('tool:pre-call', ctx, CALL))).toBe(true);
  });

  it('undo inside the window returns the decision to the queue and revokes the authorisation', async () => {
    const h = await boot();
    const ctx = userCtx(h);
    await h.bus.fire('tool:pre-call', ctx, CALL);
    const { decisions } = await h.bus.call<unknown, DecisionsListOutput>(
      'decisions:list',
      ctx,
      { userId: 'u1' },
    );
    const id = decisions[0]!.id;
    await h.bus.call('decisions:approve', ctx, { decisionId: id, userId: 'u1' });

    const undone = await h.bus.call<unknown, { decision: Decision | null; undone: boolean }>(
      'decisions:undo',
      ctx,
      { decisionId: id, userId: 'u1' },
    );
    expect(undone.undone).toBe(true);
    expect(undone.decision!.status).toBe('pending');
    // The standing authorisation went with it.
    expect(isHold(await h.bus.fire('tool:pre-call', ctx, CALL))).toBe(true);
  });

  it('undo refuses once the authorisation has been consumed', async () => {
    const h = await boot();
    const ctx = userCtx(h);
    await h.bus.fire('tool:pre-call', ctx, CALL);
    const { decisions } = await h.bus.call<unknown, DecisionsListOutput>(
      'decisions:list',
      ctx,
      { userId: 'u1' },
    );
    const id = decisions[0]!.id;
    await h.bus.call('decisions:approve', ctx, { decisionId: id, userId: 'u1' });
    // The agent takes the authorisation up.
    await h.bus.fire('tool:pre-call', ctx, CALL);

    const undone = await h.bus.call<unknown, { undone: boolean }>('decisions:undo', ctx, {
      decisionId: id,
      userId: 'u1',
    });
    // That bell cannot be un-rung.
    expect(undone.undone).toBe(false);
  });

  it('a decision belongs to its owner — another user cannot see or resolve it', async () => {
    const h = await boot();
    await h.bus.fire('tool:pre-call', userCtx(h), CALL);

    const other = h.ctx({ agentId: 'a1', userId: 'u2', sessionId: 's2' });
    const list = await h.bus.call<unknown, DecisionsListOutput>('decisions:list', other, {
      userId: 'u2',
    });
    expect(list.decisions).toEqual([]);

    const { decisions } = await h.bus.call<unknown, DecisionsListOutput>(
      'decisions:list',
      userCtx(h),
      { userId: 'u1' },
    );
    const stolen = await h.bus.call<unknown, DecisionsApproveOutput>(
      'decisions:approve',
      other,
      { decisionId: decisions[0]!.id, userId: 'u2' },
    );
    expect(stolen.decision).toBeNull();
    // And the real decision is untouched.
    expect(isHold(await h.bus.fire('tool:pre-call', userCtx(h), CALL))).toBe(true);
  });

  it('survives the returns schema with every declared field intact', async () => {
    // A `z.object` STRIPS keys it does not declare, so this is the test that
    // fails if a field is added to `Decision` and not to `DecisionSchema`.
    const h = await boot();
    const ctx = userCtx(h);
    await h.bus.fire('tool:pre-call', ctx, CALL);
    const { decisions } = await h.bus.call<unknown, DecisionsListOutput>(
      'decisions:list',
      ctx,
      { userId: 'u1' },
    );
    expect(Object.keys(decisions[0]!).sort()).toEqual(
      [
        'id',
        'agentId',
        'ownerUserId',
        'conversationId',
        'kind',
        'attendance',
        'status',
        'call',
        'callFingerprint',
        'ruleId',
        // AW-5's four. A field added to `Decision` and not to `DecisionSchema`
        // is silently STRIPPED on the way out of the bus, and `irreversible`
        // going missing would mean an irreversible call replays with no undo
        // window at all.
        'irreversible',
        'replayDueAt',
        'replayClaimedAt',
        'replayedAt',
        // TASK-253's. Stripped here, an abandoned row would read back as an
        // ordinary failure and the receipt would claim nothing was completed.
        'replayAbandonedAt',
        'replayError',
        // TASK-574's. Stripped here, a delivered row would read back as
        // undoable and the wire would offer an Undo the store refuses.
        'deliveryDueAt',
        'deliveredAt',
        'approvalScope',
        'consentExpectedRevision',
        'consentDeliveryState',
        'consentGranted',
        'consentDeliveryClaimedAt',
        'routineReleaseAt',
        'routineAuthorizationId',
        'routineExecutionFingerprint',
        'routineOutcome',
        'routineFailureCode',
        'routineFailureField',
        'freshness',
        'summary',
        'detail',
        'preview',
        'primaryLabel',
        'secondaryLabel',
        'ghostLabel',
        'approvedText',
        'dismissedText',
        'createdAt',
        'expiresAt',
        'resolvedAt',
        'staleReason',
        'consumedAt',
      ].sort(),
    );
  });

  it('an expired decision cannot be approved', async () => {
    // A TTL already in the past by the time anyone looks.
    const h = await boot({ ttlMs: -1 });
    const ctx = userCtx(h);
    expect(isHold(await h.bus.fire('tool:pre-call', ctx, CALL))).toBe(true);

    // The list sweep moves it out of the queue on its own.
    const open = await h.bus.call<unknown, DecisionsListOutput>('decisions:list', ctx, {
      userId: 'u1',
    });
    expect(open.decisions).toEqual([]);

    const expired = await h.bus.call<unknown, DecisionsListOutput>('decisions:list', ctx, {
      userId: 'u1',
      status: 'expired',
    });
    expect(expired.decisions).toHaveLength(1);

    const approved = await h.bus.call<unknown, DecisionsApproveOutput>(
      'decisions:approve',
      ctx,
      { decisionId: expired.decisions[0]!.id, userId: 'u1' },
    );
    expect(approved.decision!.status).toBe('expired');
    expect(approved.executed).toBe(false);
    // And no authorisation was left behind.
    expect(isHold(await h.bus.fire('tool:pre-call', ctx, CALL))).toBe(true);
  });

  it('fires decisions:raised with the summary — and never with the tool input', async () => {
    // AW-11's SSE is the consumer. It is fire-and-forget on purpose: a slow
    // subscriber must not push the gate past the 10 s `tool.pre-call` ceiling,
    // which the runner converts into a deny.
    const h = await boot();
    const seen: DecisionRaisedPayload[] = [];
    let resolveFirst: () => void;
    const fired = new Promise<void>((r) => {
      resolveFirst = r;
    });
    h.bus.subscribe<DecisionRaisedPayload>(
      'decisions:raised',
      '@ax/decisions/test/listener',
      async (_c, payload) => {
        seen.push(payload);
        resolveFirst();
        return undefined;
      },
    );

    const ctx = userCtx(h);
    await h.bus.fire('tool:pre-call', ctx, CALL);
    await fired;

    expect(seen).toHaveLength(1);
    expect(seen[0]!.agentId).toBe('a1');
    expect(seen[0]!.conversationId).toBe('conv-web');
    expect(seen[0]!.decisionId).toMatch(/^dec_[0-9a-f]{32}$/);
    expect(seen[0]!.summary).toContain(HOLD_RULE.capability);
    // The payload carries no `call` at all: a subscriber that rendered raw
    // model output would put untrusted text on a trust surface.
    expect(Object.keys(seen[0]!).sort()).toEqual(
      ['agentId', 'conversationId', 'decisionId', 'summary'].sort(),
    );
  });

  it('a throwing decisions:raised subscriber cannot turn a hold into anything else', async () => {
    const h = await boot();
    h.bus.subscribe('decisions:raised', '@ax/decisions/test/thrower', async () => {
      throw new Error('SSE is down');
    });
    expect(isHold(await h.bus.fire('tool:pre-call', userCtx(h), CALL))).toBe(true);
    const { decisions } = await h.bus.call<unknown, DecisionsListOutput>(
      'decisions:list',
      userCtx(h),
      { userId: 'u1' },
    );
    expect(decisions).toHaveLength(1);
  });

  it('resolving an already-resolved decision hands back the STORED row, not null', async () => {
    // The bug this caught: approve/dismiss ran the conditional update, got
    // "nothing changed" back because the row was already resolved, and
    // returned `decision: null` — which reads as "no such decision" for a
    // decision the caller is looking straight at.
    const h = await boot();
    const ctx = userCtx(h);
    await h.bus.fire('tool:pre-call', ctx, CALL);
    const { decisions } = await h.bus.call<unknown, DecisionsListOutput>(
      'decisions:list',
      ctx,
      { userId: 'u1' },
    );
    const id = decisions[0]!.id;
    await h.bus.call('decisions:dismiss', ctx, { decisionId: id, userId: 'u1' });

    const reApproved = await h.bus.call<unknown, DecisionsApproveOutput>(
      'decisions:approve',
      ctx,
      { decisionId: id, userId: 'u1' },
    );
    expect(reApproved.decision).not.toBeNull();
    expect(reApproved.decision!.status).toBe('dismissed');
    expect(reApproved.executed).toBe(false);

    const reDismissed = await h.bus.call<unknown, { decision: Decision | null }>(
      'decisions:dismiss',
      ctx,
      { decisionId: id, userId: 'u1' },
    );
    expect(reDismissed.decision!.status).toBe('dismissed');

    // And a dismissal that was absorbed authorises nothing.
    expect(isHold(await h.bus.fire('tool:pre-call', ctx, CALL))).toBe(true);
  });

  it('an attended approve with a continuationReqId streams the answer live (TASK-278)', async () => {
    const clock = movableClock();
    const h = await boot({ now: clock.now });
    const ctx = userCtx(h);
    const id = await holdAndId(h, ctx, CALL);

    const approved = await h.bus.call<unknown, DecisionsApproveOutput>(
      'decisions:approve',
      ctx,
      { decisionId: id, userId: 'u1', continuationReqId: 'req-continuation-1' },
    );
    expect(approved.path).toBe('agent-executes');
    // The client opens its stream consumer off this id — at `pendingUntil`.
    expect(approved.streamReqId).toBe('req-continuation-1');
    expect(approved.pendingUntil).not.toBeNull();
    // TASK-574: nothing is handed over inside the undo window…
    expect(h.delivered).toHaveLength(0);
    clock.pastWindow();
    expect((await sweepNow(h)).delivered).toBe(1);
    // …and the woken runner emits the continuation under it.
    expect(h.delivered).toHaveLength(1);
    expect(h.delivered[0]!.entry).toMatchObject({
      type: 'decision-resolved',
      decisionId: id,
      outcome: 'approved',
    });
    expect(h.delivered[0]!.entry.reqId).toBe('req-continuation-1');
  });

  it('an attended approve without one leaves the continuation dark, as before (TASK-278)', async () => {
    const clock = movableClock();
    const h = await boot({ now: clock.now });
    const ctx = userCtx(h);
    const id = await holdAndId(h, ctx, CALL);

    const approved = await approve(h, ctx, id);
    expect(approved.path).toBe('agent-executes');
    expect(approved.streamReqId).toBeNull();
    clock.pastWindow();
    await sweepNow(h);
    // Vacuity guard the other way: no reqId key at all, not an undefined one.
    expect(h.delivered).toHaveLength(1);
    expect('reqId' in h.delivered[0]!.entry).toBe(false);
  });

  it('a parked approve swallows the continuationReqId — nothing runs to stream (TASK-278)', async () => {
    const h = await boot();
    const ctx = routineCtx(h);
    const id = await holdAndId(h, ctx, SANDBOX_CALL);

    const approved = await h.bus.call<unknown, DecisionsApproveOutput>(
      'decisions:approve',
      ctx,
      { decisionId: id, userId: 'u1', continuationReqId: 'req-continuation-9' },
    );
    expect(approved.decision!.status).toBe('approved-pending-agent');
    expect(approved.streamReqId).toBeNull();
    expect(h.delivered).toHaveLength(0);
  });

  it('holds do not pre-empt a deny when both would fire', async () => {
    // `HookBus.fire` stops at the FIRST rejection, so a subscriber returning a
    // hold ahead of one returning a deny would ask a human to permit something
    // the system already forbids. The k8s preset asserts the registration
    // order; this asserts what that order buys.
    const h = await boot();
    const ctx = userCtx(h);
    const denier = await h.bus.fire('tool:pre-call', ctx, {
      id: 'c9',
      name: DENY_RULE.match.tool,
      input: {},
    });
    expect(isRejection(denier)).toBe(true);
    expect(isHold(denier)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// AW-5. Approving an UNATTENDED decision actually does the thing — or says,
// in our own words, exactly why it did not.
//
// Every boot here approves from a normal web context (`userCtx`) a decision
// that was RAISED from a routine (`routineCtx`). That split is the point: the
// person clicking approve is not the turn that made the call, and the replay
// has to run under the decision's own owner and agent, not the clicker's.
// ---------------------------------------------------------------------------
describe('decisions canary — execute on approve', () => {
  it('replays the recorded call on the host, byte for byte', async () => {
    const h = await boot();
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const id = await holdAndId(h, routineCtx(h), CALL);
    const stored = await readDecision(h, userCtx(h), id);

    const out = await approve(h, userCtx(h), id);

    // The executor saw the recorded call — same id, same name, same nested
    // input object. Nothing re-derived, re-serialised or "normalised" on the
    // way in; that is the whole basis of the card's WYSIWYG promise.
    expect(executor.calls).toHaveLength(1);
    expect(executor.calls[0]).toEqual(stored.call);
    expect(executor.calls[0]).toEqual(CALL);

    // …and it ran under the DECISION's owner and agent, not the approving
    // request's session. Firing with the clicker's ctx is how work lands in
    // somebody else's workspace.
    expect(executor.ctxs[0]!.userId).toBe('u1');
    expect(executor.ctxs[0]!.agentId).toBe('a1');
    expect(executor.ctxs[0]!.conversationId).toBe('conv-tick');

    expect(out.executed).toBe(true);
    expect(out.path).toBe('host-replays');
    expect(out.error).toBeNull();
    expect(out.pendingUntil).toBeNull();

    const after = await readDecision(h, userCtx(h), id);
    expect(after.status).toBe('executed');
    // The consume belongs to the agent-retry path. Replay IS the execution, so
    // nothing is left standing at the gate for an agent to take up as well.
    expect(after.consumedAt).toBeNull();
    expect(after.replayedAt).not.toBeNull();
    expect(after.replayError).toBeNull();
    expect(after.replayDueAt).toBeNull();

    // And the yes is SPENT. An agent making the identical call on its next run
    // holds again rather than sailing through on an authorisation the host
    // already used — otherwise one approval buys two sends.
    expect(isHold(await h.bus.fire('tool:pre-call', userCtx(h), CALL))).toBe(true);
    expect(executor.calls).toHaveLength(1);
  });

  it('parks a sandbox-only tool instead of pretending to send it', async () => {
    // The fourth row of AW-5's table. The tool runs in the sandbox, the turn
    // is over, and there is no `tool:execute:sandbox_only` hook — so the
    // host does not try, does not fail, and does not fabricate a receipt.
    const h = await boot();
    const id = await holdAndId(h, routineCtx(h), SANDBOX_CALL);

    const out = await approve(h, userCtx(h), id);
    expect(out.executed).toBe(false);
    expect(out.path).toBeNull();
    expect(out.error).toBeNull();
    expect(out.decision!.status).toBe('approved-pending-agent');

    // The approval is REAL and waits at the gate. The next time that agent
    // runs, its call goes through…
    expect((await h.bus.fire('tool:pre-call', userCtx(h), SANDBOX_CALL)).rejected).toBe(false);
    // …exactly once.
    expect(isHold(await h.bus.fire('tool:pre-call', userCtx(h), SANDBOX_CALL))).toBe(true);
  });

  it('the parked receipt promises the future and never claims a send', async () => {
    const h = await boot();
    const id = await holdAndId(h, routineCtx(h), SANDBOX_CALL);
    const stored = await readDecision(h, userCtx(h), id);

    await approve(h, userCtx(h), id);

    const receipts = await readReceipts(h);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.outcome).toBe('pending-agent');
    expect(receipts[0]!.decisionId).toBe(id);
    // `approvedText` says the call may run and would read as "done" next to a
    // decision where nothing has happened yet.
    expect(receipts[0]!.receipt).not.toBe(stored.approvedText);
    expect(receipts[0]!.receipt).toContain('the next time it tries');
  });

  it('two concurrent approvals execute exactly once', async () => {
    // A double click, two open tabs, a retried POST. The claim is a single
    // conditional UPDATE, so only one of these is entitled to run anything.
    const h = await boot();
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const id = await holdAndId(h, routineCtx(h), CALL);

    const [a, b] = await Promise.all([
      approve(h, userCtx(h), id),
      approve(h, userCtx(h), id),
    ]);

    expect(executor.calls).toHaveLength(1);
    expect([a.executed, b.executed].filter(Boolean)).toHaveLength(1);

    // The loser reports the STORED outcome. `decision: null` would read as
    // "no such decision" for a decision the human is looking straight at.
    const loser = a.executed ? b : a;
    expect(loser.decision).not.toBeNull();
    expect(loser.decision!.status).toBe('executed');
    expect(loser.path).toBeNull();
    expect(loser.error).toBeNull();
  });

  it('an agent that calls again WHILE the host is replaying is held, not let through', async () => {
    // The window a review caught: between the host committing to the replay and
    // the call returning, the row is `executed` with nothing consumed. An agent
    // re-issuing the byte-identical call in that window would have spent the
    // same yes and run the call a second time. `replay_claimed_at` is set in the
    // same statement that claims the approval, so the door is shut the whole
    // time the call is in flight.
    const h = await boot();
    let insideReplay: Awaited<ReturnType<typeof h.bus.fire>> | undefined;
    h.bus.registerService<ToolCall, unknown>(
      `tool:execute:${HOLD_RULE.match.tool}`,
      '@ax/decisions/test/slow-host-tool',
      async () => {
        // The agent wakes up mid-send and asks for exactly the same thing.
        insideReplay = await h.bus.fire('tool:pre-call', userCtx(h), CALL);
        return { ok: true };
      },
    );
    const id = await holdAndId(h, routineCtx(h), CALL);

    const out = await approve(h, userCtx(h), id);
    expect(out.executed).toBe(true);

    // Held — a SECOND decision row, so the human sees the second attempt rather
    // than it silently riding the first approval.
    expect(isHold(insideReplay)).toBe(true);
    expect((insideReplay as unknown as Hold).hold.decisionId).not.toBe(id);
    expect((await readDecision(h, userCtx(h), id)).consumedAt).toBeNull();
  });

  it('a failed replay never emits the approved receipt', async () => {
    // H1: an action that did not happen must not leave a log line saying it
    // did — and must not leave a standing "yes" behind either.
    const h = await boot();
    recordExecutor(h, HOLD_RULE.match.tool, { throws: 'upstream 503' });
    const id = await holdAndId(h, routineCtx(h), CALL);
    const stored = await readDecision(h, userCtx(h), id);

    const out = await approve(h, userCtx(h), id);
    expect(out.executed).toBe(false);
    expect(out.error).not.toBeNull();
    expect(out.error).toContain('upstream 503');

    const after = await readDecision(h, userCtx(h), id);
    expect(after.status).toBe('failed');
    expect(after.replayError).toContain('upstream 503');

    const receipts = await readReceipts(h);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.outcome).toBe('failed');
    // The receipt a human reads is the AUTHORED failure line — never the
    // approved one, and never the executor's own message.
    expect(receipts[0]!.receipt).not.toContain(stored.approvedText);
    expect(receipts[0]!.receipt).not.toContain('upstream 503');
    // The executor's words ride BESIDE it, as audit-trail detail.
    expect(receipts[0]!.error).toContain('upstream 503');

    // And the agent cannot quietly cash in a yes for something that failed.
    expect(isHold(await h.bus.fire('tool:pre-call', userCtx(h), CALL))).toBe(true);
  });

  it('an undone execution\'s receipt DISAPPEARS', async () => {
    /*
      TASK-237's acceptance criterion, which could not be exercised until now:
      there was no receipt anywhere, so there was nothing for an undo to remove
      and the criterion could not fail in the interesting way.

      The sandbox-only case, because it is the one where an approval is real and
      nothing has gone out yet — so there is genuinely something an undo can
      take back. Driven through the REAL `decisions:undo` against real Postgres,
      and read back through the REAL hook the Activity feed reads: no fire-spy
      is involved on either side, because a spy would only have shown that an
      event went past and this repo has been bitten by exactly that.
    */
    const h = await boot();
    const id = await holdAndId(h, routineCtx(h), SANDBOX_CALL);

    await approve(h, userCtx(h), id);
    expect((await readReceipts(h))[0]).toMatchObject({
      decisionId: id,
      outcome: 'pending-agent',
    });

    const undone = await h.bus.call<unknown, { undone: boolean; decision: Decision | null }>(
      'decisions:undo',
      userCtx(h),
      { decisionId: id, userId: 'u1' },
    );
    expect(undone.undone).toBe(true);
    expect(undone.decision!.status).toBe('pending');

    // GONE. Nothing deleted it and nothing was told to: the row is open again,
    // and a receipt read off an open row does not exist. A line still claiming
    // the agent would go on to do this would be the same class of lie as
    // claiming an unsent email was sent (design H1).
    expect(await readReceipts(h)).toEqual([]);
    // And the standing authorisation went with it.
    expect(isHold(await h.bus.fire('tool:pre-call', userCtx(h), SANDBOX_CALL))).toBe(true);
  });

  it('refuses to undo a call the host has already made', async () => {
    // Undo does not un-send an email. Once the replay has run, the honest
    // answer is "no" — putting the row back on the queue would let a second
    // approval do the whole thing again.
    const h = await boot();
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const id = await holdAndId(h, routineCtx(h), CALL);

    await approve(h, userCtx(h), id);
    expect((await readReceipts(h))[0]!.outcome).toBe('executed');

    const undone = await h.bus.call<unknown, { undone: boolean; decision: Decision | null }>(
      'decisions:undo',
      userCtx(h),
      { decisionId: id, userId: 'u1' },
    );
    expect(undone.undone).toBe(false);
    expect(undone.decision!.status).toBe('executed');
    // The refusal changed nothing, so the receipt still stands and still says
    // the same thing — read back off the row, not remembered from earlier.
    expect((await readReceipts(h))[0]!.outcome).toBe('executed');
    // …and nothing ran a second time.
    expect(executor.calls).toHaveLength(1);
  });

  it('an irreversible rule waits out the undo window before the call goes out', async () => {
    // The grace period, end to end. `pendingUntil` is exactly when the undo
    // window closes, nothing has gone out in the meantime, and the sweep is
    // what finally sends it.
    // A clock we control: the deferral is measured in real milliseconds, and a
    // test that waited them out would be a test that sleeps.
    let clock = new Date('2026-08-21T09:00:00.000Z');
    const h = await boot({ now: () => clock }, { rules: IRREVERSIBLE_RULES });
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const id = await holdAndId(h, routineCtx(h), CALL);

    const out = await approve(h, userCtx(h), id);
    // Approved — and deliberately NOT executed yet.
    expect(out.executed).toBe(false);
    expect(out.path).toBe('host-replays');
    expect(out.pendingUntil).not.toBeNull();
    expect(executor.calls).toEqual([]);
    // No receipt yet either: nothing has happened, so nothing says it has —
    // and for the next ten seconds an undo can still stop it.
    expect(await readReceipts(h)).toEqual([]);

    const stored = await readDecision(h, userCtx(h), id);
    expect(stored.irreversible).toBe(true);
    expect(stored.replayDueAt).toBe(out.pendingUntil);
    expect(Date.parse(stored.replayDueAt!) - Date.parse(stored.resolvedAt!)).toBe(
      UNDO_WINDOW_MS,
    );
    // And the agent cannot cash the authorisation in underneath the host while
    // the send is still pending — otherwise one approval buys two sends.
    expect(isHold(await h.bus.fire('tool:pre-call', userCtx(h), CALL))).toBe(true);

    // The window closes.
    clock = new Date(clock.getTime() + UNDO_WINDOW_MS + 1);
    const swept = await h.bus.call<unknown, DecisionsSweepOutput>(
      'decisions:sweep',
      userCtx(h),
      {},
    );
    expect(swept.replayed).toBe(1);
    expect(executor.calls).toEqual([CALL]);
    expect((await readReceipts(h))[0]).toMatchObject({
      decisionId: id,
      outcome: 'executed',
    });

    const after = await readDecision(h, userCtx(h), id);
    expect(after.status).toBe('executed');
    expect(after.replayDueAt).toBeNull();
    expect(after.replayedAt).not.toBeNull();

    // Sweeping again does nothing — the claim cleared the due-time.
    const again = await h.bus.call<unknown, DecisionsSweepOutput>(
      'decisions:sweep',
      userCtx(h),
      {},
    );
    expect(again.replayed).toBe(0);
    expect(executor.calls).toHaveLength(1);
  });

  it('undo inside the window cancels the send outright', async () => {
    // This is the whole point of deferring an irreversible call: the undo
    // button has to stop the outward action, not apologise for it afterwards.
    let clock = new Date('2026-08-21T09:00:00.000Z');
    const h = await boot({ now: () => clock }, { rules: IRREVERSIBLE_RULES });
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const id = await holdAndId(h, routineCtx(h), CALL);
    await approve(h, userCtx(h), id);

    const undone = await h.bus.call<unknown, { undone: boolean; decision: Decision | null }>(
      'decisions:undo',
      userCtx(h),
      { decisionId: id, userId: 'u1' },
    );
    expect(undone.undone).toBe(true);
    expect(undone.decision!.status).toBe('pending');
    expect(undone.decision!.replayDueAt).toBeNull();

    // Even once the window has long passed, there is nothing left to send.
    clock = new Date(clock.getTime() + UNDO_WINDOW_MS * 10);
    const swept = await h.bus.call<unknown, DecisionsSweepOutput>(
      'decisions:sweep',
      userCtx(h),
      {},
    );
    expect(swept.replayed).toBe(0);
    // Nothing ever went out.
    expect(executor.calls).toEqual([]);
  });

  it('the sweep expires an unanswered decision, and an expired one cannot be approved', async () => {
    // A TTL that is already up. Nothing here reads the queue first, so the
    // SWEEP is what moves the row — `decisions:list` has its own sweep and
    // would otherwise be the one doing the work.
    const h = await boot({ ttlMs: 0 });
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const id = await holdAndId(h, routineCtx(h), CALL);

    const swept = await h.bus.call<unknown, DecisionsSweepOutput>(
      'decisions:sweep',
      userCtx(h),
      {},
    );
    expect(swept.expired).toBe(1);
    expect(swept.replayed).toBe(0);
    expect((await readDecision(h, userCtx(h), id)).status).toBe('expired');

    const out = await approve(h, userCtx(h), id);
    expect(out.decision!.status).toBe('expired');
    expect(out.executed).toBe(false);
    expect(out.path).toBeNull();
    // Approving a world that is gone runs nothing and authorises nothing.
    expect(executor.calls).toEqual([]);
    expect(isHold(await h.bus.fire('tool:pre-call', userCtx(h), CALL))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// TASK-254. The gate raises ONE question per (agent, call shape) that is still
// open, so the human is never asked the same thing twice for one call — and
// the unique index's refusal, which TASK-253 made loud, stops being reachable
// from the ordinary "the agent tried again" path that used to produce it.
// ---------------------------------------------------------------------------
describe('decisions canary — the same call, held twice', () => {
  it('asks one question for two identical held calls, and approving it sends ONCE', async () => {
    const h = await boot();
    const executor = recordExecutor(h, HOLD_RULE.match.tool);

    // The agent issues the identical call twice: a retry, a re-run of the turn,
    // two parallel tool calls in one turn. Both are held.
    const first = await holdAndId(h, routineCtx(h), CALL);
    const second = await holdAndId(h, routineCtx(h), { ...CALL, id: 'c1-retry' });

    // The card's own case: "two holds of the same call, then approving each".
    const a = await approve(h, userCtx(h), first);
    const b = await approve(h, userCtx(h), second);

    // THE ASSERTION, and it is a side effect rather than a row status: the
    // call went out ONCE. Before this collapse it went out TWICE on exactly
    // this path, and both rows read `executed` while it did — the index frees
    // its slot the moment `replayed_at` is stamped, so nothing refused the
    // second approval and nothing looked wrong afterwards.
    expect(executor.calls).toHaveLength(1);
    expect(executor.calls[0]).toEqual(CALL);

    // Because there was one question, not two. The call ids differ and the
    // fingerprints do not.
    expect(second).toBe(first);
    const { decisions } = await h.bus.call<unknown, DecisionsListOutput>(
      'decisions:list',
      userCtx(h),
      { userId: 'u1', status: 'executed' },
    );
    expect(decisions).toHaveLength(1);

    // And the second click is the idempotent one the machine already absorbs —
    // it reports the stored outcome rather than dying on the unique index and
    // coming back with TASK-253's refusal sentence. That branch still exists
    // and still speaks (an undo can still leave one person two cards for one
    // call); the ordinary "the agent tried again" path no longer reaches it.
    expect(a.executed).toBe(true);
    expect(a.error).toBeNull();
    expect(b.error).toBeNull();
    expect(b.decision!.status).toBe('executed');
  });

  /**
   * TWO OPEN ROWS FOR ONE CALL, AND STILL ONE SEND (TASK-286).
   *
   * `restore` (undo) walks a row back into `pending` without consulting the
   * open row the agent's retry raised in the meantime, and it is never refused
   * for that (the TASK-280 ruling). So dismiss → the agent tries the identical
   * call → undo still produces two open rows for one call shape, and the gate's
   * collapse never sees them.
   *
   * What happens next is decided at approval. While the first yes is unspent,
   * the index refuses the second (`CLAIM_REFUSED_DETAIL`). Once the first has
   * gone out — the host replayed it, the warm agent took it, or it went out
   * with no answer — `claimForApproval` refuses the second itself and says
   * which. Before TASK-286 that second approval found the index slot free and
   * the call went out again, silently: these tests used to pin exactly that,
   * with the executor counting two.
   */
  /** Raise, dismiss, raise again, undo the first: two open rows for one call. */
  async function twoOpenRowsFromAnUndo(
    h: TestHarness,
    ctx: AgentContext,
  ): Promise<{ first: string; second: string }> {
    const first = await holdAndId(h, ctx, CALL);
    await h.bus.call<unknown, DecisionsDismissOutput>('decisions:dismiss', userCtx(h), {
      decisionId: first,
      userId: 'u1',
    });
    // Dismissed is not open, so this is a genuinely new row.
    const second = await holdAndId(h, ctx, CALL);
    expect(second).not.toBe(first);
    const undone = await h.bus.call<unknown, DecisionsUndoOutput>('decisions:undo', userCtx(h), {
      decisionId: first,
      userId: 'u1',
    });
    expect(undone.undone).toBe(true);
    const open = await h.bus.call<unknown, DecisionsListOutput>('decisions:list', userCtx(h), {
      userId: 'u1',
      status: 'pending',
    });
    expect(open.decisions).toHaveLength(2);
    return { first, second };
  }

  it('two open rows made by an undo cannot both run a reversible call: approving the second is refused, and says the call already ran', async () => {
    const h = await boot();
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const { first, second } = await twoOpenRowsFromAnUndo(h, routineCtx(h));

    const a = await approve(h, userCtx(h), first);
    // The second approval runs under a ctx whose log we can read: the card
    // does not render `error` yet, so this line is what an operator sees.
    const lines: string[] = [];
    const approver = h.ctx({
      agentId: 'a1',
      userId: 'u1',
      conversationId: 'conv-web',
      sessionId: 's1',
      logger: createLogger({ reqId: 'req-approve', writer: (line) => lines.push(line) }),
    });
    const b = await approve(h, approver, second);

    // THE ASSERTION is the side effect: the call went out once. It used to go
    // out twice, with both rows reading `executed` and nothing said.
    expect(executor.calls).toHaveLength(1);
    expect(a.executed).toBe(true);
    expect(a.error).toBeNull();
    expect(b.executed).toBe(false);
    expect(b.path).toBeNull();
    expect(b.error).toBe(CLAIM_ALREADY_RAN_DETAIL);
    // The row stays open rather than reading as answered.
    expect(b.decision!.status).toBe('pending');

    // Said in the log too, with closed fields and ids only — never a message.
    const refused = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.msg === 'decision_claim_refused_twin_tried');
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({
      plugin: '@ax/decisions',
      decisionId: second,
      twinId: first,
      outcome: 'ran',
      level: 'warn',
    });
    expect(refused[0]).not.toHaveProperty('err');
  });

  it('in the other order too: the restored card, approved after its twin ran, is the one refused', async () => {
    const h = await boot();
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const { first, second } = await twoOpenRowsFromAnUndo(h, routineCtx(h));

    const b = await approve(h, userCtx(h), second);
    const a = await approve(h, userCtx(h), first);

    expect(executor.calls).toHaveLength(1);
    expect(b.executed).toBe(true);
    expect(b.error).toBeNull();
    expect(a.executed).toBe(false);
    expect(a.error).toBe(CLAIM_ALREADY_RAN_DETAIL);
    expect(a.decision!.status).toBe('pending');
  });

  it('the same two rows on the ATTENDED path are refused through the index while the first yes is unspent', async () => {
    // The contrasting half. Nothing has been sent when the second approval
    // arrives — the warm agent has not cashed the authorisation yet — so the
    // first row still occupies its (agent, owner, fingerprint) slot and the
    // index does its job. This is the sub-case TASK-253 made audible, and the
    // same person's duplicate is the one the index still refuses.
    const h = await boot();
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const { first, second } = await twoOpenRowsFromAnUndo(h, userCtx(h));

    const a = await approve(h, userCtx(h), first);
    expect(a.error).toBeNull();
    const b = await approve(h, userCtx(h), second);

    // Refused, and the answer says why (CLAIM_REFUSED_DETAIL); the row stays open rather than reading as answered.
    expect(b.error).toBe(CLAIM_REFUSED_DETAIL);
    expect(b.decision!.status).toBe('pending');
    // The host ran nothing on either: attended both times.
    expect(executor.calls).toHaveLength(0);
  });

  it('once the warm agent has spent the first yes, approving its twin is refused and the identical call is held, not authorised again', async () => {
    // A clock the test moves, so "later" is later: an ask raised in the same
    // instant as the answer it follows counts as that answer's twin.
    const clock = movableClock();
    const h = await boot({ now: clock.now });
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const { first, second } = await twoOpenRowsFromAnUndo(h, userCtx(h));

    const a = await approve(h, userCtx(h), first);
    expect(a.error).toBeNull();
    // The agent's own call goes through once, spending the yes.
    expect(isHold(await h.bus.fire('tool:pre-call', userCtx(h), CALL))).toBe(false);

    const b = await approve(h, userCtx(h), second);
    expect(b.error).toBe(CLAIM_ALREADY_RAN_DETAIL);
    expect(b.decision!.status).toBe('pending');
    // Its next identical call is held, not authorised again — and held on a
    // card of its OWN. Folding it into the refused card would make it
    // unapprovable too, for as long as that card stayed open; it is asked
    // after the call ran, so it is a new question the person can answer.
    clock.advance(60_000);
    const third = await holdAndId(h, userCtx(h), { ...CALL, id: 'c1-again' });
    expect(third).not.toBe(second);
    expect(third).not.toBe(first);
    const c = await approve(h, userCtx(h), third);
    expect(c.error).toBeNull();
    expect(c.decision!.status).toBe('executed');
    // The refused card stays refused: its twin ran, and that never changes.
    expect((await approve(h, userCtx(h), second)).error).toBe(CLAIM_ALREADY_RAN_DETAIL);
    // Attended throughout: the host ran nothing.
    expect(executor.calls).toHaveLength(0);
  });

  it('a twin that went out with no answer refuses the other approval too, saying we cannot tell whether it finished', async () => {
    const h = await boot();
    // Not `recordExecutor`: this one stops answering, the nested-timeout shape
    // TASK-285 records as outcome-unknown.
    const calls: ToolCall[] = [];
    h.bus.registerService<ToolCall, unknown>(
      `tool:execute:${HOLD_RULE.match.tool}`,
      '@ax/decisions/test/host-tool',
      async (_c, call) => {
        calls.push(call);
        throw new PluginError({
          code: 'timeout',
          plugin: '@ax/decisions/test/host-tool',
          message: 'stopped waiting',
        });
      },
    );
    const { first, second } = await twoOpenRowsFromAnUndo(h, routineCtx(h));

    const a = await approve(h, userCtx(h), first);
    const b = await approve(h, userCtx(h), second);

    expect(a.executed).toBe(false);
    expect(a.error).toBeNull();
    expect(a.decision!.status).toBe('failed');
    expect(a.decision!.replayAbandonedAt).not.toBeNull();
    expect(b.error).toBe(CLAIM_OUTCOME_UNKNOWN_DETAIL);
    expect(b.decision!.status).toBe('pending');
    expect(calls).toHaveLength(1);
  });

  it('gives the human a fresh question after they said no, and it sends nothing until they say yes', async () => {
    // The collapse keys on the OPEN statuses only. A dismissal is an answer, so
    // an agent that tries again is asking something new — reviving the
    // dismissed row instead would put a "no" back on the queue as if the person
    // had never touched it.
    const h = await boot();
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const first = await holdAndId(h, routineCtx(h), CALL);
    await h.bus.call<unknown, DecisionsDismissOutput>('decisions:dismiss', userCtx(h), {
      decisionId: first,
      userId: 'u1',
    });

    const second = await holdAndId(h, routineCtx(h), CALL);
    expect(second).not.toBe(first);
    expect(executor.calls).toHaveLength(0);

    const out = await approve(h, userCtx(h), second);
    expect(out.executed).toBe(true);
    expect(executor.calls).toHaveLength(1);
  });

  it('answers a reused question under the thread that RAISED it, not the one that reused it', async () => {
    // The collapse has no conversation in its key, so a hold raised on a
    // routine's thread can be reused by a live web thread — and the row's
    // ATTENDANCE came from the first thread. Approval routes on that stored
    // value, so the host replays and the warm agent watching the second thread
    // is never told its call went through.
    //
    // The call still runs exactly once and the person still sees exactly one
    // card on the Today queue, so nothing is lost or doubled; what is lost is
    // the narration in the second thread. It degrades in the direction
    // `attendance.ts` argues for — the host doing the work is the recoverable
    // mistake — and it is the price of keying the collapse the same way the
    // authorisation is keyed.
    const h = await boot();
    const executor = recordExecutor(h, HOLD_RULE.match.tool);

    const first = await holdAndId(h, routineCtx(h), CALL);
    const second = await holdAndId(h, userCtx(h), CALL);
    expect(second).toBe(first);
    expect((await readDecision(h, userCtx(h), first)).conversationId).toBe('conv-tick');
    expect((await readDecision(h, userCtx(h), first)).attendance).toBe('unattended');

    const out = await approve(h, userCtx(h), first);
    expect(out.path).toBe('host-replays');
    expect(executor.calls).toHaveLength(1);
    // Nobody was told. `conv-web`'s session is warm and gets nothing, because
    // the row it would be told about belongs to `conv-tick`.
    expect(h.delivered).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// AW-6. Attendance is the conversation's channel, and a resolved ATTENDED
// decision comes back to the still-warm agent as its next inbox message.
//
// Nothing here injects `attendanceFor`. The plugin resolves it through
// `conversations:get-metadata` exactly as it does in the k8s preset, so if that
// path regresses these fail rather than only the cluster walk.
// ---------------------------------------------------------------------------
describe('decisions canary — attendance and delivery', () => {
  it('derives attendance from the conversation, not from the turn', async () => {
    const h = await boot();
    const web = await readDecision(h, userCtx(h), await holdAndId(h, userCtx(h), CALL));
    expect(web.attendance).toBe('attended');

    const tick = await readDecision(
      h,
      userCtx(h),
      await holdAndId(h, routineCtx(h), SANDBOX_CALL),
    );
    expect(tick.attendance).toBe('unattended');
  });

  it('is unattended when the conversation cannot be read at all', async () => {
    // The fail-safe. Unattended misread as attended strands the decision
    // waiting for a warm agent that is already gone; the reverse just means the
    // host replays the call itself.
    const h = await boot();
    const ctx = h.ctx({
      agentId: 'a1',
      userId: 'u1',
      conversationId: 'conv-nowhere',
      sessionId: 's-x',
    });
    const stored = await readDecision(h, userCtx(h), await holdAndId(h, ctx, CALL));
    expect(stored.attendance).toBe('unattended');
  });

  it('delivers an approval to the warm agent, and the retry cashes it in', async () => {
    const clock = movableClock();
    const h = await boot({ now: clock.now });
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const ctx = userCtx(h);
    const id = await holdAndId(h, ctx, CALL);

    const out = await approve(h, ctx, id);
    // TASK-574: told when the undo window closes, not at the click.
    expect(h.delivered).toHaveLength(0);
    clock.pastWindow();
    expect((await sweepNow(h)).delivered).toBe(1);
    expect(out.path).toBe('agent-executes');
    // The HOST ran nothing — that is the whole point of the attended path.
    expect(out.executed).toBe(false);
    expect(executor.calls).toEqual([]);
    // And it left no host-replay trace behind. TASK-277 made this branch
    // conditional on a LIVE session lookup, so this pair is now also the guard
    // against over-correcting: a lookup that failed to see the warm session
    // would send this decision down the host path and stamp `replayedAt`.
    const row = await readDecision(h, ctx, id);
    expect(row.status).toBe('executed');
    expect(row.replayedAt).toBeNull();

    // The delivery landed on the session the runner is parked on.
    expect(h.delivered).toHaveLength(1);
    expect(h.delivered[0]!.sessionId).toBe('sess-warm');
    expect(h.delivered[0]!.entry.type).toBe('decision-resolved');
    expect(h.delivered[0]!.entry.decisionId).toBe(id);
    expect(h.delivered[0]!.entry.outcome).toBe('approved');
    // HOST-AUTHORED. The recorded call's input is model-authored and never
    // reaches a line the model reads back as instruction. Nor does the
    // decision id — the model never saw it in the hold note either, so it
    // has no use for it here.
    expect(h.delivered[0]!.entry.note).not.toContain(id);
    expect(h.delivered[0]!.entry.note).not.toContain('a@b.c');

    // And the authorisation the delivery is telling the agent about is real:
    // one byte-identical retry passes, the next holds again.
    expect((await h.bus.fire('tool:pre-call', ctx, CALL)).rejected).toBe(false);
    expect(isHold(await h.bus.fire('tool:pre-call', ctx, CALL))).toBe(true);
  });

  it('delivers a dismissal too, so the agent is not left parked on a dead question', async () => {
    const h = await boot();
    const ctx = userCtx(h);
    const id = await holdAndId(h, ctx, CALL);

    await h.bus.call('decisions:dismiss', ctx, { decisionId: id, userId: 'u1' });
    expect(h.delivered).toHaveLength(1);
    expect(h.delivered[0]!.entry.outcome).toBe('dismissed');
    // A dismissal authorises nothing: the call still holds.
    expect(isHold(await h.bus.fire('tool:pre-call', ctx, CALL))).toBe(true);
  });

  it('delivers a dismissal exactly once even when two tabs click it', async () => {
    // Only the caller who actually made the transition delivers. Otherwise the
    // second tab wakes the agent again with news it already has.
    const h = await boot();
    const ctx = userCtx(h);
    const id = await holdAndId(h, ctx, CALL);

    await Promise.all([
      h.bus.call('decisions:dismiss', ctx, { decisionId: id, userId: 'u1' }),
      h.bus.call('decisions:dismiss', ctx, { decisionId: id, userId: 'u1' }),
    ]);
    expect(h.delivered).toHaveLength(1);
  });

  it('never delivers on the unattended path — nobody is listening', async () => {
    const h = await boot();
    recordExecutor(h, HOLD_RULE.match.tool);
    const id = await holdAndId(h, routineCtx(h), CALL);

    const out = await approve(h, userCtx(h), id);
    expect(out.executed).toBe(true);
    expect(out.path).toBe('host-replays');
    expect(h.delivered).toEqual([]);
  });

  it('an attended decision whose session has since ended is replayed by the host', async () => {
    // TASK-277, THE REGRESSION. `attendance` is captured at hold time and
    // answers which CHANNEL opened the conversation — a web thread is
    // `attended` forever, including hours after its runner was reaped. Routing
    // the approval on that alone took the attended branch anyway: the row was
    // claimed `executed`, no replay was scheduled, the delivery found no
    // session and logged, and the call never happened. The person's yes was
    // silently consumed.
    //
    // What proves the fix is the EXECUTOR's call count. The row's status
    // reading `executed` is precisely the false signal this test exists to
    // catch, so it is never the evidence.
    const channels = liveChannels();
    const h = await boot({}, undefined, channels);
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const ctx = userCtx(h);
    const id = await holdAndId(h, ctx, CALL);
    // Held while somebody was watching…
    expect((await readDecision(h, ctx, id)).attendance).toBe('attended');

    // …and then they walked away. The idle reaper took the session down long
    // before they came back and clicked Approve.
    channels['conv-web']!.activeSessionId = null;

    const out = await approve(h, ctx, id);

    // The host made the call — once, byte for byte, exactly what was on the
    // card.
    expect(executor.calls).toEqual([CALL]);
    expect(out.executed).toBe(true);
    expect(out.path).toBe('host-replays');
    expect(out.error).toBeNull();
    // Nothing was queued: there was no session to queue onto.
    expect(h.delivered).toEqual([]);

    const after = await readDecision(h, ctx, id);
    expect(after.replayedAt).not.toBeNull();
    // The host decided it was making this call BEFORE it claimed the row, so
    // the row closed to the agent's gate and to undo in the same statement. A
    // decision that only discovers the host is replaying it afterwards leaves a
    // window wide enough for a byte-identical agent call to spend the same yes.
    expect(after.replayClaimedAt).not.toBeNull();
    // The consume belongs to the agent-retry path. The host ran it, so nothing
    // is left standing at the gate…
    expect(after.consumedAt).toBeNull();
    // …and a later agent run cannot cash the same yes in a second time.
    const later = h.ctx({
      agentId: 'a1',
      userId: 'u1',
      conversationId: 'conv-web',
      sessionId: 's-much-later',
    });
    expect(isHold(await h.bus.fire('tool:pre-call', later, CALL))).toBe(true);
    expect(executor.calls).toHaveLength(1);
  });

  it('an idle-expired decision the host cannot replay parks, rather than reading executed', async () => {
    // The same dead session, but for a tool that runs in the sandbox, so there
    // is no `tool:execute:sandbox_only` hook and no sandbox left to
    // run in. Nothing can run here whichever branch is taken, which is exactly
    // why the STATUS is the thing to assert: `executed` would be a claim that
    // the call went out, and `approved-pending-agent` is the honest answer that
    // the approval stands and the agent goes ahead if a later run makes the identical call.
    const channels = liveChannels();
    const h = await boot({}, undefined, channels);
    const ctx = userCtx(h);
    const id = await holdAndId(h, ctx, SANDBOX_CALL);
    expect((await readDecision(h, ctx, id)).attendance).toBe('attended');
    channels['conv-web']!.activeSessionId = null;

    const out = await approve(h, ctx, id);
    expect(out.decision!.status).toBe('approved-pending-agent');
    expect(out.executed).toBe(false);
    expect(out.path).toBeNull();
    expect(h.delivered).toEqual([]);

    // And the receipt promises the future instead of claiming a send.
    const receipts = await readReceipts(h);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.outcome).toBe('pending-agent');
    expect(receipts[0]!.receipt).toContain('the next time it tries');

    // The approval is REAL and waits at the gate — `approved-pending-agent` is
    // one of the two AUTHORISING_STATUSES, and a status the host chose for a
    // person's yes had better still be worth something. The next time that
    // agent runs, its call goes through…
    expect((await h.bus.fire('tool:pre-call', ctx, SANDBOX_CALL)).rejected).toBe(false);
    // …exactly once.
    expect(isHold(await h.bus.fire('tool:pre-call', ctx, SANDBOX_CALL))).toBe(true);
  });

  describe('a session the chat still names, and nobody runs any more', () => {
    // A host restart loses its sandboxes, and the rows still name them. An answer
    // queued there is read by nobody, and the page waits for a reply forever.
    const lost = async (): Promise<TestHarness & { delivered: DeliveredEntry[]; asked: string[] }> => {
      const h = await boot();
      const asked: string[] = [];
      h.bus.registerService('agent:is-listening', 'stub-orchestrator', async (_c, input) => {
        asked.push((input as { sessionId: string }).sessionId);
        return { listening: false };
      });
      return Object.assign(h, { asked });
    };

    it('the host makes the approved call, and promises no reply', async () => {
      const h = await lost();
      const executor = recordExecutor(h, HOLD_RULE.match.tool);
      const id = await holdAndId(h, userCtx(h), CALL);

      const out = await h.bus.call<unknown, DecisionsApproveOutput>('decisions:approve', userCtx(h), {
        decisionId: id,
        userId: 'u1',
        continuationReqId: 'req-0123456789ab',
      });
      expect(out).toMatchObject({ path: 'host-replays', executed: true, streamReqId: null });
      expect(executor.calls).toEqual([CALL]);
      expect(h.delivered).toEqual([]);
      expect(h.asked).toEqual(['sess-warm']);
    });

    it('a call only a sandbox can make waits for the agent, rather than reading executed', async () => {
      const h = await lost();
      const id = await holdAndId(h, userCtx(h), SANDBOX_CALL);
      const out = await approve(h, userCtx(h), id);
      expect(out).toMatchObject({ path: null, executed: false, streamReqId: null });
      expect(out.decision!.status).toBe('approved-pending-agent');
      expect(h.delivered).toEqual([]);
    });

    it('a no is not left with it either', async () => {
      const h = await lost();
      const id = await holdAndId(h, userCtx(h), CALL);
      await h.bus.call('decisions:dismiss', userCtx(h), { decisionId: id, userId: 'u1' });
      expect(h.delivered).toEqual([]);
    });

    it('one that is lost inside the undo window falls back to the host too', async () => {
      const clock = movableClock();
      const h = await boot({ now: clock.now });
      let listening = true;
      h.bus.registerService('agent:is-listening', 'stub-orchestrator', async () => ({ listening }));
      const executor = recordExecutor(h, HOLD_RULE.match.tool);
      const id = await holdAndId(h, userCtx(h), CALL);
      expect((await approve(h, userCtx(h), id)).path).toBe('agent-executes');
      listening = false;
      clock.pastWindow();
      await sweepNow(h);
      expect(h.delivered).toEqual([]);
      expect(executor.calls).toEqual([CALL]);
    });

    it('counts as gone when nobody can say', async () => {
      const h = await boot();
      h.bus.registerService('agent:is-listening', 'stub-orchestrator', async () => {
        throw new Error('boom');
      });
      const executor = recordExecutor(h, HOLD_RULE.match.tool);
      const id = await holdAndId(h, userCtx(h), CALL);
      expect((await approve(h, userCtx(h), id)).path).toBe('host-replays');
      expect(executor.calls).toEqual([CALL]);
    });
  });

  it('an idle-expired irreversible decision gets the undo window it was owed', async () => {
    // An irreversible call raised on a web thread never used to get a grace
    // period at all: the attended branch hands the decision straight back to
    // the agent, and nothing can hold a warm agent back for ten seconds. Once
    // the session is gone that reasoning no longer applies — the HOST is
    // making this call, so the host can wait.
    let clock = new Date('2026-08-21T09:00:00.000Z');
    const channels = liveChannels();
    const h = await boot({ now: () => clock }, { rules: IRREVERSIBLE_RULES }, channels);
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const ctx = userCtx(h);
    const id = await holdAndId(h, ctx, CALL);
    channels['conv-web']!.activeSessionId = null;

    const out = await approve(h, ctx, id);
    expect(out.path).toBe('host-replays');
    expect(out.executed).toBe(false);
    expect(out.pendingUntil).not.toBeNull();
    expect(executor.calls).toEqual([]);

    const stored = await readDecision(h, ctx, id);
    expect(stored.replayDueAt).toBe(out.pendingUntil);
    expect(Date.parse(stored.replayDueAt!) - Date.parse(stored.resolvedAt!)).toBe(
      UNDO_WINDOW_MS,
    );

    // "Not yet" and "never" look identical until the window closes, so the
    // sweep is the half of this test that carries it.
    clock = new Date(clock.getTime() + UNDO_WINDOW_MS + 1);
    const swept = await h.bus.call<unknown, DecisionsSweepOutput>(
      'decisions:sweep',
      ctx,
      {},
    );
    expect(swept.replayed).toBe(1);
    expect(executor.calls).toEqual([CALL]);
  });

  it('a session that dies between the liveness read and the queue falls back to the replay', async () => {
    // The millisecond the live read cannot close. The session is there when we
    // look and gone when we queue, so `session:queue-work` answers
    // `unknown-session`. The agent was NOT told, so the host must not assume it
    // was — and the fallback has to be loud, because a discarded delivery
    // result is what TASK-277 was in the first place.
    //
    // TASK-574 moved WHEN this is decided: at delivery time, once the undo
    // window has closed — the approve itself only schedules the hand-over.
    const lines: string[] = [];
    const clock = movableClock();
    const h = await boot({ now: clock.now }, undefined, liveChannels(), {
      throws: 'unknown-session',
    });
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const id = await holdAndId(h, userCtx(h), CALL);
    const sweeper = h.ctx({
      agentId: 'a1',
      userId: 'u1',
      conversationId: 'conv-web',
      sessionId: 's1',
      logger: createLogger({ reqId: 'req-sweep', writer: (line) => lines.push(line) }),
    });

    const out = await approve(h, userCtx(h), id);
    expect(out.path).toBe('agent-executes');
    expect(executor.calls).toEqual([]);
    clock.pastWindow();
    expect((await sweepNow(h, sweeper)).delivered).toBe(1);
    expect(executor.calls).toEqual([CALL]);
    expect(lines.join('\n')).toContain('decision_delivery_fell_back_to_replay');

    const after = await readDecision(h, userCtx(h), id);
    expect(after.replayedAt).not.toBeNull();
    // One approval, one execution: the fallback replay spent the yes.
    expect(isHold(await h.bus.fire('tool:pre-call', userCtx(h), CALL))).toBe(true);
    expect(executor.calls).toHaveLength(1);
  });

  it('a wake-up the chat:resume gate refuses leaves the agent parked, and the person’s approved call still runs (TASK-692)', async () => {
    // The gate (per-user usage limits / the kill switch) decides whether the
    // AGENT may start another turn: model spend. It does not decide whether a
    // human-approved tool call may run. So a refused wake-up is treated like
    // any other delivery that found nobody home: the agent is NOT woken, and the
    // host replay makes the call the person already said yes to, so the yes is
    // never stranded. (A suspended account can still spend exactly one approval
    // per hold created before it was suspended; no model spend, no new turn.)
    const lines: string[] = [];
    const clock = movableClock();
    const h = await boot({ now: clock.now }, undefined, liveChannels());
    h.bus.subscribe<unknown>('chat:resume', 'test-usage-gate', async () =>
      reject({ reason: 'usage-suspended' }),
    );
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const id = await holdAndId(h, userCtx(h), CALL);
    const sweeper = h.ctx({
      agentId: 'a1',
      userId: 'u1',
      conversationId: 'conv-web',
      sessionId: 's1',
      logger: createLogger({ reqId: 'req-sweep', writer: (line) => lines.push(line) }),
    });

    await approve(h, userCtx(h), id);
    clock.pastWindow();
    await sweepNow(h, sweeper);

    // The agent was never woken...
    expect(h.delivered).toHaveLength(0);
    const log = lines.join('\n');
    expect(log).toContain('decision_delivery_refused');
    // ...and the approved call ran once, through the replay fallback.
    expect(log).toContain('decision_delivery_fell_back_to_replay');
    expect(executor.calls).toEqual([CALL]);
    const after = await readDecision(h, userCtx(h), id);
    expect(after.replayedAt).not.toBeNull();
  });

  it('the fallback parks a sandbox-only tool rather than leaving the row reading executed', async () => {
    // The fallback's SECOND landing. The delivery failed, so the host takes
    // over — and then finds it cannot make this call either, because
    // the tool runs in the sandbox and the turn is over.
    //
    // The row has already been claimed `executed` by the time we get here: the
    // attended branch had no reason to check for an executor, since it was not
    // expecting to make the call itself. So this is the one path where
    // `executed` is written and then walked back, and the assertion that
    // matters is that it IS walked back.
    const clock = movableClock();
    const h = await boot({ now: clock.now }, undefined, liveChannels(), {
      throws: 'unknown-session',
    });
    const ctx = userCtx(h);
    const id = await holdAndId(h, ctx, SANDBOX_CALL);

    const out = await approve(h, ctx, id);
    expect(out.path).toBe('agent-executes');
    clock.pastWindow();
    expect((await sweepNow(h)).delivered).toBe(1);
    expect((await readDecision(h, ctx, id)).status).toBe('approved-pending-agent');

    // "Approved — it can do this the next time it tries", never "Sent".
    const receipts = await readReceipts(h);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.outcome).toBe('pending-agent');
    expect(receipts[0]!.receipt).toContain('the next time it tries');

    // And the yes is still there to be cashed in, once.
    expect((await h.bus.fire('tool:pre-call', ctx, SANDBOX_CALL)).rejected).toBe(false);
    expect(isHold(await h.bus.fire('tool:pre-call', ctx, SANDBOX_CALL))).toBe(true);
  });

  it('the fallback records a THROWN replay as failed and drops the authorisation', async () => {
    // The fallback's THIRD landing. H1: an action that did not happen must not
    // leave a trace saying it did — and must not leave a standing yes behind
    // either, or the agent quietly inherits an approval for something that
    // failed.
    const clock = movableClock();
    const h = await boot({ now: clock.now }, undefined, liveChannels(), {
      throws: 'unknown-session',
    });
    recordExecutor(h, HOLD_RULE.match.tool, { throws: 'upstream 503' });
    const ctx = userCtx(h);
    const id = await holdAndId(h, ctx, CALL);
    const stored = await readDecision(h, ctx, id);

    const out = await approve(h, ctx, id);
    expect(out.path).toBe('agent-executes');
    clock.pastWindow();
    expect((await sweepNow(h)).delivered).toBe(1);

    const after = await readDecision(h, ctx, id);
    expect(after.status).toBe('failed');
    expect(after.replayError).toContain('upstream 503');
    expect(after.replayedAt).toBeNull();

    const receipts = await readReceipts(h);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.outcome).toBe('failed');
    // The authored failure line — never the approved one, never the executor's
    // own message, which can quote model-authored input back at us.
    expect(receipts[0]!.receipt).not.toContain(stored.approvedText);
    expect(receipts[0]!.receipt).not.toContain('upstream 503');

    // Nothing left standing at the gate.
    expect(isHold(await h.bus.fire('tool:pre-call', ctx, CALL))).toBe(true);
  });

  it('never reports "undone" for a call the fallback replay has already made', async () => {
    // THE WINDOW THE FALLBACK OPENED, and the reason it is worth a test of its
    // own: the attended branch claims with `replayClaimedAt` null, because at
    // claim time it expects the warm agent to make the call. When the delivery
    // then fails and the host takes over, the row sat `executed` with both
    // `replay_claimed_at` and `replayed_at` null — exactly what `restore`
    // accepts — for the whole duration of the host tool. An undo landing there
    // answered `undone: true` — telling the person it was taken back — while
    // the call was already going out, and `markReplayed` then wrote `executed`
    // back over the person who thought they had stopped it.
    //
    // Undo needs no warm agent, which is what the first version of this branch
    // failed to consider. It is a person and a button.
    //
    // TASK-574: the fallback now runs from the sweep, after the window — and
    // the claim that starts it also stamps `deliveredAt`, which `restore`
    // refuses on its own. The flight is still taken first (asserted below).
    const clock = movableClock();
    const h = await boot({ now: clock.now }, undefined, liveChannels(), {
      throws: 'unknown-session',
    });
    const ctx = userCtx(h);
    const calls: ToolCall[] = [];
    let id = '';
    let undoInside: DecisionsUndoOutput | undefined;

    // The person hits Undo mid-flight — inside the host tool, which is the only
    // instant that can distinguish the guard from its absence.
    h.bus.registerService<ToolCall, unknown>(
      `tool:execute:${HOLD_RULE.match.tool}`,
      '@ax/decisions/test/slow-host-tool',
      async (_c, call) => {
        calls.push(call);
        undoInside = await h.bus.call<unknown, DecisionsUndoOutput>('decisions:undo', ctx, {
          decisionId: id,
          userId: 'u1',
        });
        return { ok: true };
      },
    );

    id = await holdAndId(h, ctx, CALL);
    expect((await approve(h, ctx, id)).path).toBe('agent-executes');
    clock.pastWindow();
    expect((await sweepNow(h)).delivered).toBe(1);

    // THE INVARIANT, stated as one expression so it cannot be satisfied by
    // reading half of it: it must never be true both that the person was told
    // the approval was taken back AND that the call went out. Either undo is
    // refused, or nothing was ever sent.
    expect(undoInside!.undone && calls.length === 1).toBe(false);

    // Which way it resolves here: the host had already taken the flight, so
    // undo is refused and says so.
    expect(calls).toHaveLength(1);
    expect(undoInside!.undone).toBe(false);
    expect(undoInside!.decision!.status).toBe('executed');

    // The row is what a reader sees, and it says the call went out. There is
    // no separate retraction anybody could have written over it.
    expect((await readReceipts(h)).map((r) => r.outcome)).toEqual(['executed']);

    const after = await readDecision(h, ctx, id);
    expect(after.status).toBe('executed');
    expect(after.replayedAt).not.toBeNull();
    // The flight was taken BEFORE the call, not stamped after it.
    expect(after.replayClaimedAt).not.toBeNull();
    expect(Date.parse(after.replayClaimedAt!)).toBeLessThanOrEqual(
      Date.parse(after.replayedAt!),
    );
  });

  it('an attended decision whose conversation cannot be read at approve time still runs', async () => {
    // The fail-safe, on the approve side this time. The conversation was
    // deleted, or the store is unreachable, or this host has no conversations
    // plugin at all — `conversationChannel` answers null for every one of them,
    // and null is not "somebody is there". Unattended is the recoverable
    // reading: the host replays and the call still happens.
    const channels = liveChannels();
    const h = await boot({}, undefined, channels);
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const ctx = userCtx(h);
    const id = await holdAndId(h, ctx, CALL);
    expect((await readDecision(h, ctx, id)).attendance).toBe('attended');

    delete channels['conv-web'];

    const out = await approve(h, ctx, id);
    expect(executor.calls).toEqual([CALL]);
    expect(out.executed).toBe(true);
    expect(out.path).toBe('host-replays');
    expect(h.delivered).toEqual([]);
  });

  // TASK-1095. A Slack thread is a chat a person answers in (Allow and Deny in
  // the thread), so its own person's holds are attended, exactly like a web
  // thread's, and an outsider's turn stays unattended. What that changes for a
  // Slack hold is pinned here and in the connector block (review F1) below.
  it('a slack thread’s own turn holds attended, and an outsider’s turn holds unattended (TASK-1095)', async () => {
    const h = await boot({}, undefined, slackChannels());
    const own = await holdAndId(h, slackCtx(h, 'user'), CALL);
    const outsider = await holdAndId(h, slackCtx(h, 'external'), OTHER_CALL);
    expect(own).not.toBe(outsider);
    expect((await readDecision(h, userCtx(h), own)).attendance).toBe('attended');
    // The outsider's thread is a Slack thread with a warm session too: only
    // the turn says nobody with access to the agent is there.
    expect((await readDecision(h, userCtx(h), outsider)).attendance).toBe('unattended');
  });

  it('a slack hold approved while its session is warm goes back to the agent, under the continuation id Slack follows (TASK-1095)', async () => {
    // What changed: before TASK-1095 the host made this call on approval and
    // the agent never heard. Now the warm agent is told, after the undo
    // window, and the continuation runs under the id the approver minted.
    const clock = movableClock();
    const h = await boot({ now: clock.now }, undefined, slackChannels());
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const ctx = slackCtx(h, 'user');
    const id = await holdAndId(h, ctx, CALL);

    // What channel-slack's Allow sends (plan Task 9). Slack shows the
    // decision's summary, never the recorded request.
    const out = await h.bus.call<unknown, DecisionsApproveOutput>('decisions:approve', ctx, {
      decisionId: id,
      userId: 'u1',
      continuationReqId: 'req-slack-1',
      requestShownInFull: false,
    });
    expect(out.path).toBe('agent-executes');
    expect(out.executed).toBe(false);
    expect(out.streamReqId).toBe('req-slack-1');
    expect(out.pendingUntil).not.toBeNull();
    expect(h.delivered).toEqual([]);

    clock.pastWindow();
    expect((await sweepNow(h)).delivered).toBe(1);
    expect(h.delivered).toHaveLength(1);
    expect(h.delivered[0]).toMatchObject({
      sessionId: 'sess-slack',
      entry: { type: 'decision-resolved', decisionId: id, outcome: 'approved', reqId: 'req-slack-1' },
    });
    // The host made nothing. The agent's re-issued call cashes the yes, once.
    expect(executor.calls).toEqual([]);
    expect((await h.bus.fire('tool:pre-call', ctx, CALL)).rejected).toBe(false);
    expect(isHold(await h.bus.fire('tool:pre-call', ctx, CALL))).toBe(true);
    expect(executor.calls).toEqual([]);
  });

  it('a deny in a slack thread tells its warm agent no, and an outsider’s deny wakes nobody (TASK-1095)', async () => {
    const h = await boot({}, undefined, slackChannels());
    const own = await holdAndId(h, slackCtx(h, 'user'), CALL);
    const outsider = await holdAndId(h, slackCtx(h, 'external'), OTHER_CALL);

    await h.bus.call('decisions:dismiss', userCtx(h), { decisionId: outsider, userId: 'u1' });
    expect(h.delivered).toEqual([]);

    await h.bus.call('decisions:dismiss', userCtx(h), { decisionId: own, userId: 'u1' });
    expect(h.delivered).toHaveLength(1);
    expect(h.delivered[0]).toMatchObject({
      sessionId: 'sess-slack',
      entry: { type: 'decision-resolved', decisionId: own, outcome: 'dismissed' },
    });
  });
});

/**
 * TASK-1095 review. A standing yes is one person's answer about one call. Now
 * that a Slack thread is attended, a yes stands from the click until the warm
 * agent re-issues its call (the undo window at least), and a late connector yes
 * until the next identical call. Who may spend it, over the real gate, store
 * and policy: the asker's own turn. Not a team-mate's on the same agent, and
 * not an outsider's, which runs AS the asker when the asker connected the
 * channel.
 */
describe('decisions canary — whose yes it is (TASK-1095)', () => {
  /** `slackChannels()` plus a thread of u2's: a second member of the same team agent. */
  function teamChannels(): Record<string, Channel> {
    return {
      ...slackChannels(),
      'conv-slack-u2': { origin: 'slack', activeSessionId: 'sess-slack-u2', userId: 'u2' },
    };
  }

  function teamMateCtx(h: TestHarness): AgentContext {
    return h.ctx({
      agentId: 'a1',
      userId: 'u2',
      conversationId: 'conv-slack-u2',
      sessionId: 's-slack-u2',
      source: 'user',
    });
  }

  it("a team-mate's identical call on the same team agent is their own question, not a ride on the asker's yes", async () => {
    const h = await boot({}, undefined, teamChannels());
    const mine = slackCtx(h, 'user');
    const id = await holdAndId(h, mine, CALL);
    expect((await approve(h, mine, id)).path).toBe('agent-executes');

    const teamMate = teamMateCtx(h);
    const theirId = await holdAndId(h, teamMate, CALL);
    expect(theirId).not.toBe(id);
    const theirQueue = await h.bus.call<unknown, DecisionsListOutput>('decisions:list', teamMate, {
      userId: 'u2',
      status: 'pending',
    });
    expect(theirQueue.decisions.map((d) => d.id)).toEqual([theirId]);

    // The asker's yes is untouched, and theirs to spend, once.
    expect((await readDecision(h, mine, id)).consumedAt).toBeNull();
    expect((await h.bus.fire('tool:pre-call', mine, CALL)).rejected).toBe(false);
    expect(isHold(await h.bus.fire('tool:pre-call', mine, CALL))).toBe(true);
  });

  it("the team-mate's own yes stands beside the asker's, and each turn spends only its own", async () => {
    // The standing-authorisation slot is one person's (agent, owner, call
    // shape), so the team-mate's approval is not refused while the asker's
    // yes stands. It used to be, with CLAIM_REFUSED_DETAIL, for as long as the
    // asker's yes stood: a parked one, until the asker's next identical call.
    const h = await boot({}, undefined, teamChannels());
    const mine = slackCtx(h, 'user');
    const id = await holdAndId(h, mine, CALL);
    expect((await approve(h, mine, id)).path).toBe('agent-executes');
    const teamMate = teamMateCtx(h);
    const theirId = await holdAndId(h, teamMate, CALL);

    const theirs = await h.bus.call<unknown, DecisionsApproveOutput>('decisions:approve', teamMate, {
      decisionId: theirId,
      userId: 'u2',
    });
    expect(theirs.error).toBeNull();
    expect(theirs.path).toBe('agent-executes');
    expect(theirs.decision!.status).toBe('executed');

    // Each turn spends its own yes, once, and leaves the other's standing.
    expect((await h.bus.fire('tool:pre-call', teamMate, CALL)).rejected).toBe(false);
    const spent = await h.bus.call<unknown, DecisionsGetOutput>('decisions:get', teamMate, {
      decisionId: theirId,
      userId: 'u2',
    });
    expect(spent.decision!.consumedAt).not.toBeNull();
    expect((await readDecision(h, mine, id)).consumedAt).toBeNull();
    expect(isHold(await h.bus.fire('tool:pre-call', teamMate, CALL))).toBe(true);
    expect((await h.bus.fire('tool:pre-call', mine, CALL)).rejected).toBe(false);
    expect(isHold(await h.bus.fire('tool:pre-call', mine, CALL))).toBe(true);
  });

  it("an outsider's identical call cannot spend a member's yes, though its turn runs as that member", async () => {
    const h = await boot({}, undefined, slackChannels());
    const mine = slackCtx(h, 'user');
    const id = await holdAndId(h, mine, CALL);
    await approve(h, mine, id);

    // u1 connected the channel, so the outsider's turn runs as u1, in a
    // conversation of its own.
    const outsiderId = await holdAndId(h, slackCtx(h, 'external'), CALL);
    expect(outsiderId).not.toBe(id);
    // A question in u1's Today, on the unattended path like any outsider's.
    expect((await readDecision(h, mine, outsiderId)).attendance).toBe('unattended');
    expect((await readDecision(h, mine, id)).consumedAt).toBeNull();
    expect((await h.bus.fire('tool:pre-call', mine, CALL)).rejected).toBe(false);
    expect(isHold(await h.bus.fire('tool:pre-call', mine, CALL))).toBe(true);
  });

  it("a member's yes handed to a session that runs an outsider's turns is not spent there", async () => {
    // channel-slack gives an outsider's turns a conversation of their own
    // (router.ts, the `:external` key), so a member's thread should never have
    // such a session behind it. Pinned for the day one does: decisions wakes
    // the conversation's active session, and a runner there re-issues the
    // call under its session's `source: 'external'`.
    const clock = movableClock();
    const h = await boot({ now: clock.now }, undefined, slackChannels());
    const mine = slackCtx(h, 'user');
    const id = await holdAndId(h, mine, CALL);
    const out = await h.bus.call<unknown, DecisionsApproveOutput>('decisions:approve', mine, {
      decisionId: id,
      userId: 'u1',
      continuationReqId: 'req-slack-1',
      requestShownInFull: false,
    });
    expect(out.path).toBe('agent-executes');
    clock.pastWindow();
    expect((await sweepNow(h)).delivered).toBe(1);
    expect(h.delivered[0]).toMatchObject({
      sessionId: 'sess-slack',
      entry: { decisionId: id, outcome: 'approved', reqId: 'req-slack-1' },
    });

    const woken = slackCtx(h, 'external', 'conv-slack', 'sess-slack');
    expect(isHold(await h.bus.fire('tool:pre-call', woken, CALL))).toBe(true);
    expect((await readDecision(h, mine, id)).consumedAt).toBeNull();
    // The member's own next turn still has it, once.
    expect((await h.bus.fire('tool:pre-call', mine, CALL)).rejected).toBe(false);
    expect(isHold(await h.bus.fire('tool:pre-call', mine, CALL))).toBe(true);
  });

  it("an outsider's own question, answered from Today, is still spent by the outsider's turn", async () => {
    // The counter-control: the rule keeps an outsider off a member's yes, not
    // off its own. A tool the host cannot make (sandbox-only), so the yes
    // parks for the agent's next identical call.
    const h = await boot({}, undefined, slackChannels());
    const outsider = slackCtx(h, 'external');
    const id = await holdAndId(h, outsider, SANDBOX_CALL);
    expect((await approve(h, userCtx(h), id)).decision!.status).toBe('approved-pending-agent');

    expect((await h.bus.fire('tool:pre-call', outsider, SANDBOX_CALL)).rejected).toBe(false);
    expect(isHold(await h.bus.fire('tool:pre-call', outsider, SANDBOX_CALL))).toBe(true);
  });

  it("an outsider's turn cannot spend its connector's own unattended yes from another conversation", async () => {
    // u1's routine asked, u1 said yes from Today, and the yes parks for the
    // routine's next identical call. An outsider's turn runs AS u1, so only
    // the conversation keeps it off that yes.
    const h = await boot({}, undefined, slackChannels());
    const id = await holdAndId(h, routineCtx(h), SANDBOX_CALL);
    expect((await approve(h, userCtx(h), id)).decision!.status).toBe('approved-pending-agent');

    expect(isHold(await h.bus.fire('tool:pre-call', slackCtx(h, 'external'), SANDBOX_CALL))).toBe(true);
    expect((await readDecision(h, userCtx(h), id)).consumedAt).toBeNull();
    // The routine's own next call still has it, once.
    expect((await h.bus.fire('tool:pre-call', routineCtx(h), SANDBOX_CALL)).rejected).toBe(false);
    expect(isHold(await h.bus.fire('tool:pre-call', routineCtx(h), SANDBOX_CALL))).toBe(true);
  });
});

/**
 * TASK-1135, over the real rule table and the real attendance read rather than
 * an injected answer. `request_connector` does nothing but fire its own
 * card, and Add on that card is what grants, so `connectors.request` holds
 * only when nobody is there to answer the card. A member's own turn, on
 * the web or in Slack, runs it, and the card is the one question. A turn
 * nobody is there for is held as before: an outsider's waits for its user in
 * Today, and a routine's own run is made by the host once its owner says yes.
 */
describe('decisions canary — request_connector over the real rule table (TASK-1135)', () => {
  const CAP_CALL = { id: 'c-cap', name: 'request_connector', input: { connectorId: 'walk-weather' } };

  /** Every `decisions:raised` heard on `h` from now on, as the SSE subscriber hears it. */
  function raisedOn(h: TestHarness): DecisionRaisedPayload[] {
    const seen: DecisionRaisedPayload[] = [];
    h.bus.subscribe<DecisionRaisedPayload>('decisions:raised', '@ax/decisions/test/raised', async (_c, payload) => {
      seen.push(payload);
      return undefined;
    });
    return seen;
  }

  /** u1's open questions: what Today shows. */
  async function openFor(h: TestHarness): Promise<Decision[]> {
    const { decisions } = await h.bus.call<unknown, DecisionsListOutput>('decisions:list', userCtx(h), {
      userId: 'u1',
    });
    return decisions;
  }

  it("a member's own turn, on the web or in Slack, runs it: nothing is held, recorded or raised", async () => {
    const h = await boot({}, undefined, slackChannels());
    const raised = raisedOn(h);

    for (const ctx of [userCtx(h), slackCtx(h, 'user')]) {
      const fired = await h.bus.fire('tool:pre-call', ctx, CAP_CALL);
      expect(fired.rejected, ctx.conversationId).toBe(false);
      expect(isHold(fired), ctx.conversationId).toBe(false);
    }
    // `decisions:raised` is fired without awaiting, so let anything it queued run.
    await new Promise((resolve) => setImmediate(resolve));
    expect(await openFor(h)).toEqual([]);
    expect(raised).toEqual([]);

    // The control: this listener hears a hold raised on the same boot, so its
    // silence above is the gate's and not the listener's.
    const id = await holdAndId(h, slackCtx(h, 'external'), CAP_CALL);
    await vi.waitFor(() => expect(raised.map((r) => r.decisionId)).toEqual([id]));
  });

  it("an outsider's turn is still held, for its user's Today, on the unattended path", async () => {
    const h = await boot({}, undefined, slackChannels());
    const id = await holdAndId(h, slackCtx(h, 'external'), CAP_CALL);
    expect(await readDecision(h, userCtx(h), id)).toMatchObject({
      attendance: 'unattended',
      ruleId: 'connectors.request',
      status: 'pending',
      call: CAP_CALL,
    });
    expect((await openFor(h)).map((d) => d.id)).toEqual([id]);
  });

  it("a routine's own run is still held, and its owner's yes has the host make it exactly once", async () => {
    const h = await boot({}, undefined, slackChannels());
    const executor = recordExecutor(h, 'request_connector');
    const id = await holdAndId(h, routineCtx(h), CAP_CALL);
    const stored = await readDecision(h, userCtx(h), id);
    expect(stored).toMatchObject({ attendance: 'unattended', ruleId: 'connectors.request' });

    const out = await approve(h, userCtx(h), id);
    expect(out.path).toBe('host-replays');
    expect(out.executed).toBe(true);
    expect(executor.calls).toEqual([stored.call]);
    expect(executor.calls).toEqual([CAP_CALL]);
  });
});

/**
 * What a held call was checked against, as an older release stored it on the row. Nothing writes
 * one any more, so these tests write it straight to the database.
 */
const FRESH_LABEL = "Priya's thread, last message 8:41 AM";

async function storePredicate(decisionId: string, value: string): Promise<void> {
  const c = new pg.Client({ connectionString });
  await c.connect();
  try {
    const { rowCount } = await c.query(
      'UPDATE decisions_v1_decisions SET freshness_json = $2 WHERE decision_id = $1',
      [decisionId, JSON.stringify({ kind: 'thread-head', value, label: FRESH_LABEL })],
    );
    expect(rowCount).toBe(1);
  } finally {
    await c.end().catch(() => {});
  }
}

/**
 * `world` is a mutable box a test moves between the hold and the approval. The machine already
 * knows what to do with a moved predicate. What has to be proved here is that a real approval
 * really re-reads the stored one, and that a tripped guard really stops the host executor.
 */
interface FreshWorld {
  value: string;
  changed?: string;
  checkThrows?: boolean;
}

function freshnessCheck(h: TestHarness, toolName: string, world: FreshWorld): void {
  h.bus.registerService(`tool-freshness:check:${toolName}`, '@ax/decisions/test/freshness', async () => {
    if (world.checkThrows === true) throw new Error('the mailbox is unreachable');
    return world.changed === undefined
      ? { value: world.value }
      : { value: world.value, changed: world.changed };
  });
}

/**
 * A QUESTION ASKED BEFORE THE RELEASE THAT RETIRED ITS TOOL.
 *
 * `request_capability` asked to install a skill. Nothing is installed any more, so no agent is
 * offered it, no rule names it, and nothing registers it or its freshness check. A row it left
 * behind still belongs to somebody. The names below are the old ones on purpose: they are what
 * the database holds. Everything the card says is stored on the row, so it draws without the rule.
 */
describe('decisions canary — a stored question whose tool is gone', () => {
  const OLD_TOOL = 'request_capability';
  const OLD_CALL = { id: 'c-old', name: OLD_TOOL, input: { skillId: 'walk-weather-report' } };
  const OLD_RULE: PolicyRule = {
    id: 'skills.request-capability',
    match: { tool: OLD_TOOL },
    providedBy: 'host',
    verdict: 'hold',
    capability: 'gain access to a new service or key',
    subject: 'agent',
    provenance: 'rule',
    holdsOnlyUnattended: true,
  };

  /** The old build holds the call, then this build starts on the same database. */
  async function storedByTheOldBuild(): Promise<{ h: TestHarness; id: string }> {
    const old = await boot({}, { rules: [OLD_RULE] });
    const id = await holdAndId(old, routineCtx(old), OLD_CALL);
    await storePredicate(id, 'walk-weather-report@d1');
    harnesses.splice(harnesses.indexOf(old), 1);
    await old.close({ onError: () => {} });
    return { h: await boot(), id };
  }

  async function open(h: TestHarness): Promise<Decision[]> {
    const { decisions } = await h.bus.call<unknown, DecisionsListOutput>('decisions:list', userCtx(h), { userId: 'u1' });
    return decisions;
  }

  it('is still listed, with everything its card says', async () => {
    const { h, id } = await storedByTheOldBuild();
    expect(await open(h)).toEqual([
      expect.objectContaining({
        id,
        status: 'pending',
        ruleId: 'skills.request-capability',
        call: OLD_CALL,
        summary: 'Wants to gain access to a new service or key',
      }),
    ]);
  });

  it('can be dismissed, and then it is gone from the list', async () => {
    const { h, id } = await storedByTheOldBuild();
    await h.bus.call<unknown, DecisionsDismissOutput>('decisions:dismiss', userCtx(h), { decisionId: id, userId: 'u1' });
    expect((await readDecision(h, userCtx(h), id)).status).toBe('dismissed');
    expect(await open(h)).toEqual([]);
  });

  it('can be answered yes: it says once that it could not re-check, then takes the yes, and nothing runs', async () => {
    const { h, id } = await storedByTheOldBuild();
    const first = await approve(h, userCtx(h), id);
    expect(first).toMatchObject({ executed: false, decision: { status: 'stale' } });
    expect(first.decision!.staleReason).toMatch(/could not re-check/i);

    const second = await approve(h, userCtx(h), id);
    expect(second).toMatchObject({ executed: false, decision: { status: 'approved-pending-agent' } });
    expect(await open(h)).toEqual([]);
  });
});

/**
 * A QUESTION ASKED BEFORE THE RELEASE THAT STOPPED ASKING IT.
 *
 * `skill_propose` used to be held as "Wants to install a skill it wrote for itself". Now it runs
 * without a question, because it only puts a card in front of the person with the skill to read.
 * So a yes to an old question saves nothing by itself. An agent that is still there calls the tool
 * again. When it isn't, nothing more happens until the person asks for the skill again, as the
 * k8s preset's `skill-offers` test shows.
 */
describe('decisions canary — a stored question about a skill the agent wrote', () => {
  /** As the old build stored it: only a path. */
  const OLD_CALL = { id: 'c-skill', name: 'skill_propose', input: { path: '/files/.skill-draft/weekly-digest' } };
  const OLD_RULE: PolicyRule = {
    id: 'skills.propose',
    match: { tool: 'skill_propose' },
    providedBy: 'host',
    verdict: 'hold',
    capability: 'install a skill it wrote for itself',
    subject: 'agent',
    provenance: 'rule',
  };

  /** The old build holds the call, then this build starts on the same database. */
  async function storedByTheOldBuild(
    ctxOf: (h: TestHarness) => AgentContext,
    options: DecisionsPluginOptions = {},
  ): Promise<{ h: Awaited<ReturnType<typeof boot>>; id: string }> {
    const old = await boot(options, { rules: [OLD_RULE] });
    const id = await holdAndId(old, ctxOf(old), OLD_CALL);
    harnesses.splice(harnesses.indexOf(old), 1);
    await old.close({ onError: () => {} });
    return { h: await boot(options), id };
  }

  it('a yes with the agent still there tells it to make the call again, and the host runs nothing', async () => {
    const clock = movableClock();
    const { h, id } = await storedByTheOldBuild(userCtx, { now: clock.now });
    expect((await readDecision(h, userCtx(h), id)).summary).toBe('Wants to install a skill it wrote for itself');

    expect(await approve(h, userCtx(h), id)).toMatchObject({ executed: false, path: 'agent-executes' });
    clock.pastWindow();
    expect((await sweepNow(h)).delivered).toBe(1);
    expect(h.delivered[0]!.entry).toMatchObject({ type: 'decision-resolved', decisionId: id, outcome: 'approved' });

    // The call it was held for goes through. So does one that says whether it was asked for.
    expect((await h.bus.fire('tool:pre-call', userCtx(h), OLD_CALL)).rejected).toBe(false);
    const again = { ...OLD_CALL, input: { ...OLD_CALL.input, asked: true } };
    expect((await h.bus.fire('tool:pre-call', userCtx(h), again)).rejected).toBe(false);
  });

  it('a yes with nobody running waits for the agent, and the host runs nothing', async () => {
    const { h, id } = await storedByTheOldBuild(routineCtx);
    expect(await approve(h, userCtx(h), id)).toMatchObject({
      executed: false,
      path: null,
      error: null,
      decision: { status: 'approved-pending-agent' },
    });
  });

  it('asks no new question like it', async () => {
    const h = await boot();
    for (const ctx of [userCtx(h), routineCtx(h)]) {
      expect((await h.bus.fire('tool:pre-call', ctx, OLD_CALL)).rejected).toBe(false);
    }
  });
});

describe('decisions canary — the attended undo window (TASK-574)', () => {
  /** The questions still waiting on this person — what the queue shows. */
  async function openQuestions(h: TestHarness): Promise<Decision[]> {
    const { decisions } = await h.bus.call<unknown, DecisionsListOutput>(
      'decisions:list',
      userCtx(h),
      { userId: 'u1' },
    );
    return decisions;
  }

  function approveWith(
    h: TestHarness,
    decisionId: string,
    continuationReqId: string,
  ): Promise<DecisionsApproveOutput> {
    return h.bus.call<unknown, DecisionsApproveOutput>('decisions:approve', userCtx(h), {
      decisionId,
      userId: 'u1',
      continuationReqId,
    });
  }

  function undo(h: TestHarness, decisionId: string): Promise<DecisionsUndoOutput> {
    return h.bus.call<unknown, DecisionsUndoOutput>('decisions:undo', userCtx(h), {
      decisionId,
      userId: 'u1',
    });
  }

  it('undo, then re-approve: the agent is told ONCE, and its call is held no second time', async () => {
    // THE WALK'S SHAPE (TASK-358 attempt 4). Before TASK-574 the approval was
    // on the warm agent's inbox the instant it was clicked; the runner pulled
    // it, the model re-issued its call, the Undo put the row back to pending,
    // and the re-issued call met an open question and was held AGAIN — a
    // second "held" reply for one question. The first expectation below is
    // the one that fails on that code: `delivered` was 1 before any sweep.
    const clock = movableClock();
    const h = await boot({ now: clock.now });
    const id = await holdAndId(h, userCtx(h), CALL);

    const first = await approveWith(h, id, 'req-first');
    expect(first.path).toBe('agent-executes');
    expect(first.streamReqId).toBe('req-first');
    expect(first.pendingUntil).toBe(
      new Date(clock.now().getTime() + UNDO_WINDOW_MS).toISOString(),
    );
    expect(h.delivered).toHaveLength(0);

    clock.advance(3_000);
    const undone = await undo(h, id);
    expect(undone.undone).toBe(true);
    expect(undone.decision!.status).toBe('pending');
    expect(undone.decision!.deliveryDueAt).toBeNull();

    // Long past the first approval's due-time, nothing is handed over: the
    // Undo cancelled it outright rather than racing it.
    clock.advance(UNDO_WINDOW_MS * 3);
    expect((await sweepNow(h)).delivered).toBe(0);
    expect(h.delivered).toHaveLength(0);

    // The person says yes again, and waits it out.
    const second = await approveWith(h, id, 'req-second');
    expect(second.streamReqId).toBe('req-second');
    clock.pastWindow();
    expect((await sweepNow(h)).delivered).toBe(1);
    expect(await sweepNow(h)).toMatchObject({ delivered: 0 });

    // ONE hand-over, carrying the SECOND approval's continuation id.
    expect(h.delivered).toHaveLength(1);
    expect(h.delivered[0]!.entry).toMatchObject({
      type: 'decision-resolved',
      decisionId: id,
      outcome: 'approved',
      reqId: 'req-second',
    });

    // The agent re-issues its call once — and it RUNS, rather than raising a
    // fresh question. Nothing is waiting on the person afterwards.
    expect((await h.bus.fire('tool:pre-call', userCtx(h), CALL)).rejected).toBe(false);
    expect(await openQuestions(h)).toEqual([]);
    const row = await readDecision(h, userCtx(h), id);
    expect(row.consumedAt).not.toBeNull();
    expect(row.deliveredAt).not.toBeNull();
  });

  it("a first approval's hand-over can never land after a re-approval", async () => {
    // The race the investigation flagged: approve (due t+10), undo at t+3,
    // re-approve at t+5 (due t+15). A sweep at t+11 is past the FIRST
    // due-time and before the second — if the first were still scheduled, it
    // would be handed over here, the agent would cash the second approval, and
    // the second hand-over would then raise a fresh hold. Option A makes that
    // impossible: the first is gone, so t+11 hands over nothing.
    const clock = movableClock();
    const h = await boot({ now: clock.now });
    const id = await holdAndId(h, userCtx(h), CALL);

    await approveWith(h, id, 'req-first');
    clock.advance(3_000);
    expect((await undo(h, id)).undone).toBe(true);
    clock.advance(2_000);
    await approveWith(h, id, 'req-second');

    clock.advance(6_000); // t+11: past the first due-time, before the second.
    expect((await sweepNow(h)).delivered).toBe(0);
    expect(h.delivered).toHaveLength(0);

    clock.advance(5_000); // t+16.
    expect((await sweepNow(h)).delivered).toBe(1);
    expect(h.delivered.map((d) => d.entry.reqId)).toEqual(['req-second']);

    // One approval standing, cashed exactly once.
    expect((await h.bus.fire('tool:pre-call', userCtx(h), CALL)).rejected).toBe(false);
    expect(isHold(await h.bus.fire('tool:pre-call', userCtx(h), CALL))).toBe(true);
  });

  it('at the edge of the window, the agent is told OR the undo lands — never both', async () => {
    // Exactly UNDO_WINDOW_MS after the click the pure machine still allows an
    // undo (`>` not `>=`) and the delivery is due (`<=`). Both cannot win.
    const clock = movableClock();
    const h = await boot({ now: clock.now });
    const id = await holdAndId(h, userCtx(h), CALL);
    await approveWith(h, id, 'req-edge');

    clock.advance(UNDO_WINDOW_MS);
    expect((await sweepNow(h)).delivered).toBe(1);
    const late = await undo(h, id);

    expect(late.undone && h.delivered.length === 1).toBe(false);
    expect(late.undone).toBe(false);
    expect(late.decision!.status).toBe('executed');
    expect(late.decision!.deliveredAt).not.toBeNull();
  });

  it('an agent that takes the approval up inside the window is not told about it again', async () => {
    // Something ELSE woke it (a new message) and it re-issued the call before
    // the window closed. The gate let it through once; a hand-over arriving
    // afterwards would prompt a second call that meets no authorisation and
    // is held — the very reply this card removes.
    const clock = movableClock();
    const h = await boot({ now: clock.now });
    const id = await holdAndId(h, userCtx(h), CALL);
    await approveWith(h, id, 'req-early');

    clock.advance(2_000);
    expect((await h.bus.fire('tool:pre-call', userCtx(h), CALL)).rejected).toBe(false);
    expect((await readDecision(h, userCtx(h), id)).deliveryDueAt).toBeNull();

    clock.pastWindow();
    expect((await sweepNow(h)).delivered).toBe(0);
    expect(h.delivered).toHaveLength(0);
    // And the Undo is refused honestly: the call has been made.
    expect((await undo(h, id)).undone).toBe(false);
  });

  it('the nudge hands it over at the close of the window without waiting on the interval sweep', async () => {
    // Production arms a one-shot pass at UNDO_WINDOW_MS + a margin; the test
    // shortens it and moves the clock instead of sleeping ten seconds. The
    // interval sweep is set far out of reach, so only the nudge can deliver.
    const clock = movableClock();
    const h = await boot({ now: clock.now, sweepIntervalMs: 3_600_000, deliveryNudgeMs: 20 });
    const id = await holdAndId(h, userCtx(h), CALL);
    await approveWith(h, id, 'req-nudged');
    clock.pastWindow();

    await vi.waitFor(() => expect(h.delivered).toHaveLength(1), {
      timeout: 5_000,
      interval: 10,
    });
    expect(h.delivered.map((d) => d.entry.reqId)).toEqual(['req-nudged']);
  });
});

describe('decisions canary — the freshness guard on a stored row', () => {
  it('executes when the world has not moved', async () => {
    const h = await boot();
    const world: FreshWorld = { value: 'msg-8841' };
    freshnessCheck(h, HOLD_RULE.match.tool, world);
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const ctx = routineCtx(h);
    const id = await holdAndId(h, ctx, CALL);
    await storePredicate(id, 'msg-8841');

    // The row still answers with it, and with the clause a human reads.
    const held = await readDecision(h, ctx, id);
    expect(held.freshness).toEqual({
      kind: 'thread-head',
      value: 'msg-8841',
      label: FRESH_LABEL,
    });

    const out = await approve(h, userCtx(h), id);
    expect(out.executed).toBe(true);
    expect(executor.calls).toEqual([CALL]);
  });

  it('re-opens instead of executing when the predicate moved', async () => {
    const h = await boot();
    const world: FreshWorld = { value: 'msg-8841' };
    freshnessCheck(h, HOLD_RULE.match.tool, world);
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const ctx = routineCtx(h);
    const id = await holdAndId(h, ctx, CALL);
    await storePredicate(id, 'msg-8841');

    // Six hours pass. Priya replies again.
    world.value = 'msg-9002';
    world.changed = 'Priya replied again after this was drafted.';

    const out = await approve(h, userCtx(h), id);
    expect(out.executed).toBe(false);
    expect(out.decision!.status).toBe('stale');
    expect(out.decision!.staleReason).toBe('Priya replied again after this was drafted.');
    // NOTHING ran. That is the entire point of the guard.
    expect(executor.calls).toEqual([]);
    // And the row says so durably, not just in this response.
    expect((await readDecision(h, ctx, id)).status).toBe('stale');
  });

  it('drops the "checked against" clause on a stale row', async () => {
    // The clause describes hold-time and is FALSE once the guard has tripped.
    // Repeating it under an alert saying the opposite is worse than silence.
    const h = await boot();
    const world: FreshWorld = { value: 'msg-8841' };
    freshnessCheck(h, HOLD_RULE.match.tool, world);
    recordExecutor(h, HOLD_RULE.match.tool);
    const ctx = routineCtx(h);
    const id = await holdAndId(h, ctx, CALL);
    await storePredicate(id, 'msg-8841');

    world.value = 'msg-9002';
    const { decision } = await approve(h, userCtx(h), id);
    expect(decision!.freshness!.label).toBeNull();
    // The predicate itself SURVIVES, re-recorded at the new value — dropping
    // the sentence is not dropping the guard.
    expect(decision!.freshness!.value).toBe('msg-9002');
  });

  it('records the new value, so a second approval proceeds', async () => {
    // Annoying but honest, once. A guard that could never be satisfied would
    // be a decision nobody can ever act on.
    const h = await boot();
    const world: FreshWorld = { value: 'msg-8841' };
    freshnessCheck(h, HOLD_RULE.match.tool, world);
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const ctx = routineCtx(h);
    const id = await holdAndId(h, ctx, CALL);
    await storePredicate(id, 'msg-8841');

    world.value = 'msg-9002';
    const first = await approve(h, userCtx(h), id);
    expect(first.executed).toBe(false);

    // The human looked at the new state and said yes anyway.
    const second = await approve(h, userCtx(h), id);
    expect(second.executed).toBe(true);
    expect(second.decision!.status).toBe('executed');
    expect(executor.calls).toEqual([CALL]);
  });

  it('a call held today carries nothing to re-check, claims nothing, and runs on a yes', async () => {
    const h = await boot();
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const ctx = routineCtx(h);
    const id = await holdAndId(h, ctx, CALL);
    expect((await readDecision(h, ctx, id)).freshness).toBeNull();

    const out = await approve(h, userCtx(h), id);
    expect(out.executed).toBe(true);
    expect(executor.calls).toEqual([CALL]);
  });

  it('treats a check that THROWS as changed — an unreadable world is a changed world', async () => {
    const h = await boot();
    const world: FreshWorld = { value: 'msg-8841' };
    freshnessCheck(h, HOLD_RULE.match.tool, world);
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const ctx = routineCtx(h);
    const id = await holdAndId(h, ctx, CALL);
    await storePredicate(id, 'msg-8841');

    world.checkThrows = true;
    const out = await approve(h, userCtx(h), id);
    expect(out.executed).toBe(false);
    expect(out.decision!.status).toBe('stale');
    expect(out.decision!.staleReason).toMatch(/could not re-check/i);
    expect(executor.calls).toEqual([]);

    // Still broken on the second click — and the human, having been told once,
    // gets to proceed rather than bounce forever.
    const second = await approve(h, userCtx(h), id);
    expect(second.executed).toBe(true);
    expect(executor.calls).toEqual([CALL]);
  });

  it('guards the ATTENDED path too, and hands nothing to the warm agent', async () => {
    // Attended staleness is a seconds-long risk rather than an hours-long one,
    // but the guard is not special-cased away: a moved predicate stops the
    // approval BEFORE the resolution is delivered, so the agent is never told
    // to go ahead with something the human would not have approved.
    const h = await boot();
    const world: FreshWorld = { value: 'msg-8841' };
    freshnessCheck(h, HOLD_RULE.match.tool, world);
    const ctx = userCtx(h);
    const id = await holdAndId(h, ctx, CALL);
    await storePredicate(id, 'msg-8841');

    world.value = 'msg-9002';
    const out = await approve(h, ctx, id);
    expect(out.decision!.status).toBe('stale');
    expect(out.path).toBeNull();
    expect(h.delivered).toEqual([]);
  });
});

/**
 * TASK-253 — the host dies with a call already on its way out.
 *
 * Every host replay is bracketed by two writes: one that TAKES the flight
 * (`replay_claimed_at`) and one that records what happened (`markReplayed`,
 * `markFailed`, `parkForAgent`). Claim first, then act, is deliberate — acting
 * first would leave an action that happened behind a row that says it did not.
 * The cost is the window between them, and a host that dies inside it leaves a
 * row that is `executed`, claimed, and un-replayed forever: nothing retries it,
 * nothing consumes it, undo refuses it, and it goes on occupying its
 * `(agent, owner, fingerprint)` slot in the partial unique index — so approving the
 * same call again collides and, before this card, was absorbed in silence.
 *
 * The crash is simulated by CRASHING, not by mocking the store: a host executor
 * that never returns, an approval nobody waits for, and then the whole harness
 * torn down with the call still out. The row the next host reads is the one a
 * real `SIGKILL` would have left, written by the real claim.
 */
describe('decisions canary — a replay stranded by a host crash', () => {
  /** When the host that dies takes the flight. */
  const T_CRASH = new Date('2026-08-21T09:00:00.000Z');
  /**
   * The next host's clock, well past any flight the bus could still be holding
   * open — `HookBus` bounds every service call at 120 s by default, so an hour
   * is not a guess about how long a tool takes, it is a bound plus room.
   */
  const T_RECOVERED = new Date(T_CRASH.getTime() + 60 * 60_000);
  /** A minute after the crash: too soon to say the flight is not still running. */
  const T_TOO_SOON = new Date(T_CRASH.getTime() + 60_000);

  /**
   * A host executor that takes the call and NEVER answers.
   *
   * It is never released, on purpose. Releasing it would run the settle writes
   * against a torn-down harness, which is not what a crashed process does — a
   * crashed process's in-flight call is simply gone. The pending promise is
   * garbage the moment the harness is closed.
   */
  function hangingExecutor(h: TestHarness, toolName: string): { calls: ToolCall[] } {
    const calls: ToolCall[] = [];
    h.bus.registerService<ToolCall, unknown>(
      `tool:execute:${toolName}`,
      '@ax/decisions/test/hanging-tool',
      async (_ctx, call) => {
        calls.push(call);
        return new Promise<never>(() => {});
      },
    );
    return { calls };
  }

  async function waitFor(condition: () => boolean, what: string): Promise<void> {
    for (let i = 0; i < 500; i += 1) {
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`timed out waiting for ${what}`);
  }

  function sweep(h: TestHarness): Promise<DecisionsSweepOutput> {
    return h.bus.call<unknown, DecisionsSweepOutput>('decisions:sweep', routineCtx(h), {});
  }

  /**
   * Hold, approve, let the host take the flight — then kill it.
   *
   * `attended` picks WHICH of the two entry points takes the flight. Both end
   * at the same row shape and both have to be recoverable:
   *
   *   * unattended + a host executor + reversible — `claimForApproval` stamps
   *     the flight in the claim itself (the `immediate` path);
   *   * attended, with the session queue refusing — the row is claimed with no
   *     flight, the delivery fails, and `claimReplayFlight` takes it afterwards
   *     (TASK-277's fallback, which did not exist when this card was written).
   */
  async function strandOnACrash(attended: boolean): Promise<string> {
    // The attended fallback runs from the sweep once the undo window closes
    // (TASK-574), so that host's clock has to be able to get there.
    let at = T_CRASH;
    const dead = attended
      ? await boot({ now: () => at }, undefined, liveChannels(), {
          throws: 'the session ended under us',
        })
      : await boot({ now: () => at });
    const ctx = attended ? userCtx(dead) : routineCtx(dead);
    const hung = hangingExecutor(dead, HOLD_RULE.match.tool);

    const id = await holdAndId(dead, ctx, CALL);
    if (attended) {
      await approve(dead, ctx, id);
      at = new Date(T_CRASH.getTime() + UNDO_WINDOW_MS + 1);
      // Nobody awaits this: the host is about to die underneath it.
      void sweep(dead).catch(() => {});
    } else {
      // Nobody awaits this: the host is about to die underneath it.
      void approve(dead, ctx, id).catch(() => {});
    }
    await waitFor(() => hung.calls.length === 1, 'the host to take the flight');

    // The shape a crash leaves, read back off the real row before we pull the
    // plug. Asserting it here is what makes the recovery below a test of
    // recovery rather than of a fixture somebody wrote by hand.
    const stranded = await readDecision(dead, ctx, id);
    expect(stranded.status).toBe('executed');
    expect(stranded.replayClaimedAt).not.toBeNull();
    expect(stranded.replayedAt).toBeNull();
    expect(stranded.consumedAt).toBeNull();

    // THE CRASH.
    await harnesses.pop()!.close({ onError: () => {} });
    return id;
  }

  it('recovers a flight the immediate path took and never came back from', async () => {
    const id = await strandOnACrash(false);

    const h = await boot({ now: () => T_RECOVERED });
    const exec = recordExecutor(h, HOLD_RULE.match.tool);
    expect((await sweep(h)).reclaimed).toBe(1);

    // THE ASSERTION THAT MATTERS. The reclaim does not re-run the call and
    // cannot: a status is a claim about what happened, and this epic keeps
    // producing rows that read `executed` with nothing behind them. The
    // executor's invocation count is the only thing that cannot be faked.
    expect(exec.calls).toEqual([]);

    const row = await readDecision(h, routineCtx(h), id);
    expect(row.status).toBe('failed');
    expect(row.replayAbandonedAt).not.toBeNull();
    expect(row.replayedAt).toBeNull();

    // And the receipt does not tell the person something we cannot know. The
    // crash could have landed either side of the tool's own side effect, so
    // "Nothing was completed" — the ordinary failure line — would be a claim we
    // have no standing to make.
    const receipts = await readReceipts(h);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.outcome).toBe('failed');
    expect(receipts[0]!.receipt).not.toContain('Nothing was completed');
  });

  it("recovers a flight the ATTENDED fallback took and never came back from", async () => {
    const id = await strandOnACrash(true);

    const h = await boot({ now: () => T_RECOVERED });
    const exec = recordExecutor(h, HOLD_RULE.match.tool);
    expect((await sweep(h)).reclaimed).toBe(1);
    expect(exec.calls).toEqual([]);
    expect((await readDecision(h, userCtx(h), id)).status).toBe('failed');
  });

  it('leaves a flight alone while it could still be running, and says so out loud', async () => {
    // The other half of the acceptance: BEFORE recovery, re-approving must not
    // be a silent no-op either. It cannot succeed — the stranded row still
    // holds the standing authorisation, and taking it away from a flight that
    // might genuinely still be in progress is how one approval becomes two
    // sends — so it has to fail, and be seen to.
    await strandOnACrash(false);

    const h = await boot({ now: () => T_TOO_SOON });
    const exec = recordExecutor(h, HOLD_RULE.match.tool);
    // A minute is not long enough to conclude anything. Nothing is reclaimed.
    expect((await sweep(h)).reclaimed).toBe(0);

    // The agent asks again; the person says yes again.
    const second = await holdAndId(h, routineCtx(h), CALL);
    const out = await approve(h, routineCtx(h), second);

    expect(exec.calls).toEqual([]);
    expect(out.executed).toBe(false);
    // THE BUG: this used to come back with `error: null` and a row still
    // reading `pending` — a button that did nothing and said nothing.
    expect(out.error).not.toBeNull();
    expect(out.decision!.status).toBe('pending');
  });

  it('lets the same call be approved again — and actually run — once it is recovered', async () => {
    await strandOnACrash(false);

    const h = await boot({ now: () => T_RECOVERED });
    const exec = recordExecutor(h, HOLD_RULE.match.tool);
    expect((await sweep(h)).reclaimed).toBe(1);
    expect(exec.calls).toEqual([]);

    // The slot is free, so the second approval is a real one.
    const second = await holdAndId(h, routineCtx(h), CALL);
    const out = await approve(h, routineCtx(h), second);
    expect(out.executed).toBe(true);
    expect(out.path).toBe('host-replays');
    expect(out.error).toBeNull();
    // ONCE. Not the reclaim plus this one.
    expect(exec.calls).toHaveLength(1);
    expect(exec.calls[0]).toEqual(CALL);
  });

  it('reports a TRANSIENT write failure as a fault, never as "already approved"', async () => {
    // The refusal branch this card added says something specific — an
    // identical request is already approved and has not been carried out —
    // and for a while it said it for EVERY way the claim could throw.
    //
    // Under the turbulence this whole feature exists for (eviction, failover,
    // load) that write can fail with a deadlock or a lock timeout, and those
    // are gone by the time the handler re-reads the row. The person would be
    // told their approval was not recorded because an identical one is
    // pending, and the correct recovery — press it again — is exactly what
    // that sentence talks them out of. A confident sentence about a cause
    // nobody checked is this epic's signature defect wearing our own uniform.
    //
    // Simulated with a trigger that raises a real `40P01`, so the store sees
    // the driver error a genuine deadlock produces. Nothing is mocked.
    const h = await boot({ now: () => T_CRASH });
    const exec = recordExecutor(h, HOLD_RULE.match.tool);
    const id = await holdAndId(h, routineCtx(h), CALL);

    const client = new pg.Client({ connectionString });
    await client.connect();
    let thrown: unknown;
    try {
      await client.query(`
        CREATE OR REPLACE FUNCTION decisions_v1_canary_boom() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'deadlock detected' USING ERRCODE = '40P01'; END;
        $$ LANGUAGE plpgsql
      `);
      await client.query(`
        CREATE TRIGGER decisions_v1_canary_boom_trg
          BEFORE UPDATE ON decisions_v1_decisions
          FOR EACH ROW WHEN (NEW.status = 'executed')
          EXECUTE FUNCTION decisions_v1_canary_boom()
      `);
      thrown = await approve(h, routineCtx(h), id).then(
        () => null,
        (err: unknown) => err,
      );
    } finally {
      await client
        .query('DROP TRIGGER IF EXISTS decisions_v1_canary_boom_trg ON decisions_v1_decisions')
        .catch(() => {});
      await client.end().catch(() => {});
    }

    // It must FAIL, not resolve. Before the fix it resolved with the standing
    // authorisation sentence, so `thrown` was null here.
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toContain('deadlock detected');
    expect((thrown as Error).message).not.toContain(CLAIM_REFUSED_DETAIL);

    // And the decision is still an open question with nothing run, which is
    // what makes pressing approve again the right recovery.
    expect(exec.calls).toEqual([]);
    expect((await readDecision(h, routineCtx(h), id)).status).toBe('pending');
  });

  it('never reclaims a row that is not in flight at all, however long it sits', async () => {
    // The counter-control, and the one that would hurt most if it broke. An
    // ATTENDED approval waits for its warm agent with no flight and no clock —
    // `approved-pending-agent` waits the same way. Both are live standing
    // authorisations. Failing one because it is old would cancel a yes nobody
    // withdrew.
    const h = await boot({ now: () => T_CRASH });
    const waiting = await holdAndId(h, userCtx(h), CALL);
    expect((await approve(h, userCtx(h), waiting)).path).toBe('agent-executes');

    const parked = await holdAndId(h, routineCtx(h), SANDBOX_CALL);
    expect((await approve(h, routineCtx(h), parked)).decision!.status).toBe(
      'approved-pending-agent',
    );

    const later = await boot({ now: () => T_RECOVERED });
    expect((await sweep(later)).reclaimed).toBe(0);
    expect((await readDecision(later, userCtx(later), waiting)).status).toBe('executed');
    expect((await readDecision(later, routineCtx(later), parked)).status).toBe(
      'approved-pending-agent',
    );
  });
});

// ---------------------------------------------------------------------------
// TASK-266. The rail's counter, as ONE question.
//
// The number the workspace rail draws is "decisions this agent raised for you
// in the last 7 days, whatever you decided — including the ones that expired".
// `decisions:list` takes one exact status, so answering that meant walking all
// seven — and every one of those reads swept the expiry table before it
// answered. Seven table writes to draw one integer, on every render.
// ---------------------------------------------------------------------------
describe('decisions canary — counting a window', () => {
  const DAY = 24 * 60 * 60 * 1000;
  /** The instant these tests pretend it is, so the window has a real edge. */
  const T_ASKED = new Date('2026-08-21T12:00:00.000Z');

  /** A second held call. A DIFFERENT input, so the gate does not collapse it
   * into the first (TASK-254 keys the collapse on the call's fingerprint). */
  function otherCall(id: string, to: string): ToolCall {
    return { id, name: HOLD_RULE.match.tool, input: { to } };
  }

  function countFor(
    h: TestHarness,
    input: Partial<DecisionsCountInput> & { since: string },
  ): Promise<DecisionsCountOutput> {
    return h.bus.call<DecisionsCountInput, DecisionsCountOutput>(
      'decisions:count',
      userCtx(h),
      { userId: 'u1', agentId: 'a1', ...input },
    );
  }

  it('counts what this agent raised in the window, whatever became of it', async () => {
    let clock = new Date(T_ASKED.getTime() - 8 * DAY);
    // A TTL long enough that nothing here expires on its own — this test is
    // about the WINDOW, and an expiry firing inside it would be a second
    // variable.
    const h = await boot({ now: () => clock, ttlMs: 30 * DAY });

    const tooOld = await holdAndId(h, userCtx(h), otherCall('c-old', 'old@b.c'));
    clock = new Date(T_ASKED.getTime() - 2 * DAY);
    const answered = await holdAndId(h, userCtx(h), otherCall('c-answered', 'yes@b.c'));
    clock = new Date(T_ASKED.getTime() - 1 * DAY);
    const open = await holdAndId(h, userCtx(h), otherCall('c-open', 'open@b.c'));

    await h.bus.call<unknown, DecisionsDismissOutput>('decisions:dismiss', userCtx(h), {
      decisionId: answered,
      userId: 'u1',
    });

    clock = T_ASKED;
    const since = new Date(T_ASKED.getTime() - 7 * DAY).toISOString();
    // Two: the one still waiting and the one already turned down. A dismissal
    // is still a time this agent stopped and asked, which is what the shipped
    // sentence promises to count.
    expect((await countFor(h, { since })).count).toBe(2);
    // The eight-day-old one is out, and it is out because of WHEN it was
    // raised, not what became of it — it is `pending`, exactly like `open`.
    expect((await readDecision(h, userCtx(h), tooOld)).status).toBe('pending');
    expect((await readDecision(h, userCtx(h), open)).status).toBe('pending');
  });

  it('a count expires nothing — asking for a number changes no row', async () => {
    // WHERE THE SWEEP LIVES, after this card. It rides `decisions:list` (still
    // — TASK-246 is its own card) and the maintenance timer, and it does NOT
    // ride the counter. The count is invariant under it: expiry rewrites a
    // status, and a count over a `createdAt` window naming no status cannot
    // see the difference. So the worst case of not sweeping here is a number
    // that is correct.
    const h = await boot({ ttlMs: 0 });
    const id = await holdAndId(h, routineCtx(h), CALL);
    const since = new Date(Date.now() - 7 * DAY).toISOString();

    expect((await countFor(h, { since })).count).toBe(1);
    // Past its TTL and still pending: the count did not sweep on its way past.
    expect((await readDecision(h, userCtx(h), id)).status).toBe('pending');

    // The queue read still does, which is the half this card deliberately
    // leaves alone — a pending card that has actually expired is a button that
    // lies, and that surface is where it matters.
    await h.bus.call<unknown, DecisionsListOutput>('decisions:list', userCtx(h), {
      userId: 'u1',
    });
    expect((await readDecision(h, userCtx(h), id)).status).toBe('expired');

    // And the number did not move when the row's status did.
    expect((await countFor(h, { since })).count).toBe(1);
  });

  it('counts one person\'s questions — a team-mate on the same agent gets zero', async () => {
    // The same rule `decisions:list` and `decisions:get` enforce. Reaching a
    // shared agent is not being entitled to know what it asked somebody else.
    const h = await boot();
    await holdAndId(h, userCtx(h), CALL);
    const since = new Date(Date.now() - 7 * DAY).toISOString();

    expect((await countFor(h, { since })).count).toBe(1);
    expect((await countFor(h, { since, userId: 'u2' })).count).toBe(0);
  });

  it('refuses a window it cannot read, rather than handing it to the database', async () => {
    const h = await boot();
    await expect(countFor(h, { since: 'last tuesday' })).rejects.toThrow(/since/);
    await expect(countFor(h, { since: '' })).rejects.toThrow(/since/);
  });
});

// ---------------------------------------------------------------------------
// TASK-736 (connectors rail slice 3). A connector tool nobody set a default for
// is "Ask first" — and in a ROUTINE, which nobody is watching, that means the
// call is queued as an unattended decision and does not run this turn (design
// decision 3: "Unattended runs wait"). Proved through the real gate and the
// real `@ax/tool-policy` verdict store, not a stubbed evaluate.
// ---------------------------------------------------------------------------
describe('decisions canary — per-tool verdicts (TASK-736)', () => {
  const CONNECTOR_CALL = {
    id: 'c-connector',
    name: 'mcp.c5e0235982f.send_message',
    input: { to: 'team@example.com' },
  };

  it('a routine’s call to an unconfigured connector tool queues an unattended decision', async () => {
    const h = await boot();
    const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);
    const stored = await readDecision(h, userCtx(h), id);
    expect(stored).toMatchObject({
      status: 'pending',
      attendance: 'unattended',
      agentId: 'a1',
      call: { name: CONNECTOR_CALL.name },
    });
  });

  it('an admin Allow lets it run; the agent’s own Deny refuses it outright', async () => {
    const h = await boot();
    await h.bus.call('tool-policy:set-connector-defaults', userCtx(h), {
      connectorId: 'gmail',
      verdicts: [{ toolKey: CONNECTOR_CALL.name, verdict: 'allow' }],
    });
    const allowed = await h.bus.fire('tool:pre-call', routineCtx(h), CONNECTOR_CALL);
    expect(isHold(allowed)).toBe(false);
    expect(isRejection(allowed)).toBe(false);

    await h.bus.call('tool-policy:set-agent-override', userCtx(h), {
      agentId: 'a1',
      toolKey: CONNECTOR_CALL.name,
      verdict: 'deny',
    });
    const denied = await h.bus.fire('tool:pre-call', routineCtx(h), CONNECTOR_CALL);
    expect(isRejection(denied)).toBe(true);
    expect(isHold(denied)).toBe(false);
  });
});

describe('decisions canary — connector tools are named, never hashed (TASK-744)', () => {
  // `c5e0235982f` is the literal @ax/connectors' tests pin as a real derived
  // namespace. The policy is stubbed here (not the real rule table) because
  // every real rule carries a capability clause, and the connector name only
  // matters on the clause-less path — the one per-tool verdicts produce.
  const NS = 'c5e0235982f';
  const CONNECTOR_CALL = { id: 'c-conn', name: `mcp.${NS}.create_issue`, input: { title: 'x' } };

  async function bootWithConnectors(
    labels: Array<{ toolNamespace: string; connectorId: string; name: string }> | 'absent',
  ): Promise<{ h: TestHarness; askedFor: string[] }> {
    const askedFor: string[] = [];
    const h = await createTestHarness({
      services: {
        'tool-policy:evaluate': async () => ({ verdict: 'hold', ruleId: null, capability: null }),
        ...(labels === 'absent'
          ? {}
          : {
              'connectors:tool-labels': async (_c: AgentContext, input: unknown) => {
                askedFor.push((input as { userId: string }).userId);
                return { connectors: labels };
              },
            }),
      },
      plugins: [
        createDatabasePostgresPlugin({ connectionString }),
        createDecisionsPlugin({ sweepIntervalMs: 0 }),
      ],
    });
    harnesses.push(h);
    return { h, askedFor };
  }

  async function heldRow(h: TestHarness): Promise<Decision> {
    const ctx = userCtx(h);
    expect(isHold(await h.bus.fire('tool:pre-call', ctx, CONNECTOR_CALL))).toBe(true);
    const { decisions } = await h.bus.call<unknown, DecisionsListOutput>(
      'decisions:list',
      ctx,
      { userId: 'u1', status: 'pending' },
    );
    expect(decisions).toHaveLength(1);
    return decisions[0]!;
  }

  it('asks connectors:tool-labels as the calling user and writes "<connector> · <tool>"', async () => {
    const { h, askedFor } = await bootWithConnectors([
      { toolNamespace: 'c0000000000', connectorId: 'other', name: 'Other' },
      { toolNamespace: NS, connectorId: 'linear', name: 'Linear' },
    ]);
    const row = await heldRow(h);
    expect(askedFor).toEqual(['u1']);
    expect(row.summary).toBe('Wants to use Linear · Create issue');
    expect(row.approvedText).toBe('You said yes, so it may use Linear · Create issue.');
    // The call itself is still recorded verbatim — only the prose is friendly.
    expect(row.call).toEqual(CONNECTOR_CALL);
  });

  it('an unknown namespace falls back to the tool name alone', async () => {
    const { h } = await bootWithConnectors([]);
    const row = await heldRow(h);
    expect(row.summary).toBe('Wants to use Create issue');
    expect(`${row.summary} ${row.detail} ${row.approvedText}`).not.toContain(NS);
  });

  it('a REAL tool-policy hold (TASK-736: unconfigured connector tool) is worded with the connector name', async () => {
    // Real rule table + verdict store, not the stub above: TASK-736 holds a
    // connector tool nobody set a default for, with no capability clause —
    // exactly the path this card names.
    const h = await boot();
    h.bus.registerService('connectors:tool-labels', 'stub-connectors', async () => ({
      connectors: [{ toolNamespace: NS, connectorId: 'linear', name: 'Linear' }],
    }));
    const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);
    const row = await readDecision(h, userCtx(h), id);
    expect(row.summary).toBe('Wants to use Linear · Create issue');
    expect(`${row.summary} ${row.detail} ${row.approvedText}`).not.toContain(NS);
  });

  it('with no connectors plugin loaded, the tool name still stands alone', async () => {
    const { h } = await bootWithConnectors('absent');
    const row = await heldRow(h);
    expect(row.summary).toBe('Wants to use Create issue');
  });
});

// ---------------------------------------------------------------------------
// TASK-1046. An approved connector call with no live agent behind it is made by
// the HOST, through @ax/mcp-client's `connectors:call-tool`. The service is a
// recording stub here (mcp-client has its own suite); what is real is
// everything @ax/decisions owns around it: Postgres, the claim, the real
// tool-policy rule table, the sweep.
// ---------------------------------------------------------------------------
describe('decisions canary — approved connector calls run on the host (TASK-1046)', () => {
  const CONNECTOR_CALL = {
    id: 'c-conn',
    name: 'mcp.c5e0235982f.save_comment',
    input: { issueId: 'ENG-1', body: 'Shipped', nested: { b: 2, a: [1, 2] } },
  };

  interface ConnectorCallSeen {
    input: unknown;
    ctx: AgentContext;
  }

  /**
   * What channel-web's approve route sends when the card showed this request
   * whole (review F2). Every case here that expects the host to make the call
   * sends it, and so do the cases that expect a park for some OTHER reason, so
   * that each park is pinned to its own cause.
   */
  const SHOWN = { requestShownInFull: true } as const;

  /**
   * Stand in for `@ax/mcp-client`'s `connectors:call-tool`. Records what the
   * replay handed it and answers `outcome`. `delayMs` keeps a call in flight
   * long enough for a concurrent approval to arrive.
   */
  function recordConnectorCalls(
    h: TestHarness,
    outcome: unknown = { outcome: 'succeeded' },
    delayMs = 0,
  ): { calls: ConnectorCallSeen[] } {
    const calls: ConnectorCallSeen[] = [];
    h.bus.registerService<unknown, unknown>(
      'connectors:call-tool',
      '@ax/decisions/test/connectors',
      async (ctx, input) => {
        calls.push({ input, ctx });
        if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
        return outcome;
      },
    );
    return { calls };
  }

  /**
   * A yes to a connector call held in a task's run waits out the undo window
   * before the host makes it. So every case here that wants the call made has
   * to get past the window: `sendOnceDue` moves the clock there and runs one
   * pass, and says how many calls it took on.
   */
  async function bootWithClock(channels = liveChannels()): Promise<{
    h: Awaited<ReturnType<typeof boot>>;
    clock: ReturnType<typeof movableClock>;
    sendOnceDue: () => Promise<number>;
  }> {
    const clock = movableClock();
    const h = await boot({ now: clock.now }, undefined, channels);
    return {
      h,
      clock,
      sendOnceDue: async () => {
        clock.pastWindow();
        return (await sweepNow(h)).replayed;
      },
    };
  }

  it('an unattended connector approval is made by the host, once, byte for byte, as the decision’s owner', async () => {
    // THE test for the approve route's park-or-claim question. With the route
    // asking `hasService('tool:execute:mcp.…')` (the pre-TASK-1046 question)
    // this approval parks and the stub below is never called.
    const { h, sendOnceDue } = await bootWithClock();
    const connector = recordConnectorCalls(h);
    const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);

    const out = await approve(h, userCtx(h), id, SHOWN);
    await sendOnceDue();

    expect(connector.calls).toHaveLength(1);
    expect(connector.calls[0]!.input).toEqual({
      userId: 'u1',
      agentId: 'a1',
      toolKey: CONNECTOR_CALL.name,
      input: CONNECTOR_CALL.input,
    });
    expect(connector.calls[0]!.ctx.userId).toBe('u1');
    expect(connector.calls[0]!.ctx.agentId).toBe('a1');
    expect(out.path).toBe('host-replays');
    expect(out.error).toBeNull();

    const row = await readDecision(h, userCtx(h), id);
    expect(row.status).toBe('executed');
    expect(row.replayedAt).not.toBeNull();
    const receipts = await readReceipts(h);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.outcome).toBe('executed');
    expect(receipts[0]!.receipt).toBe(row.approvedText);

    // The yes is spent: the same call again holds, and nothing ran twice.
    expect(isHold(await h.bus.fire('tool:pre-call', routineCtx(h), CONNECTOR_CALL))).toBe(true);
    expect(connector.calls).toHaveLength(1);
  });

  it('the host call runs under the decision’s owner and agent, never the approver’s', async () => {
    // The approving request is the owner (approve refuses anyone else) but
    // can be ANY of their sessions: another thread, another agent's chat. The
    // hook re-derives access from the ctx it is handed and from the payload,
    // and both must name the decision's agent, not this session's.
    const { h, sendOnceDue } = await bootWithClock();
    const connector = recordConnectorCalls(h);
    const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);
    const approver = h.ctx({
      agentId: 'a-approver',
      userId: 'u1',
      conversationId: 'conv-elsewhere',
      sessionId: 's-approver',
    });

    const out = await approve(h, approver, id, SHOWN);
    await sendOnceDue();

    expect(out.path).toBe('host-replays');
    expect(connector.calls).toHaveLength(1);
    const seen = connector.calls[0]!;
    expect(seen.ctx.userId).toBe('u1');
    expect(seen.ctx.agentId).toBe('a1');
    expect(seen.ctx.sessionId).toBe(`decision-replay-${id}`);
    expect(seen.ctx.sessionId).not.toBe('s-approver');
    expect(seen.input).toMatchObject({ userId: 'u1', agentId: 'a1' });
  });

  it('an attended connector approval with a live session is left to the agent; the host never calls', async () => {
    const clock = movableClock();
    const h = await boot({ now: clock.now });
    const connector = recordConnectorCalls(h);
    const id = await holdAndId(h, userCtx(h), CONNECTOR_CALL);
    expect((await readDecision(h, userCtx(h), id)).attendance).toBe('attended');

    const out = await approve(h, userCtx(h), id, SHOWN);

    expect(out.path).toBe('agent-executes');
    expect(out.pendingUntil).not.toBeNull();
    expect(connector.calls).toEqual([]);
    // Past the undo window the warm agent is told. Still not the host's call.
    clock.pastWindow();
    expect((await sweepNow(h)).delivered).toBe(1);
    expect(h.delivered).toHaveLength(1);
    expect(connector.calls).toEqual([]);
    expect((await readDecision(h, userCtx(h), id)).replayedAt).toBeNull();
  });

  // Review F1. Host replay is for connector calls held during a TASK RUN. A
  // call held in a chat (`attended`) stays the agent's: the host making it
  // after the session ended would leave the agent's next turn to re-issue it
  // and hold it again, a second card for a call that already went out. So an
  // attended connector call parks exactly as it did before TASK-1046.
  it('an attended connector decision whose session has since ended parks for the agent, as before (review F1)', async () => {
    const channels = liveChannels();
    const h = await boot({}, undefined, channels);
    const connector = recordConnectorCalls(h);
    const id = await holdAndId(h, userCtx(h), CONNECTOR_CALL);
    expect((await readDecision(h, userCtx(h), id)).attendance).toBe('attended');
    channels['conv-web']!.activeSessionId = null;

    const out = await approve(h, userCtx(h), id, SHOWN);

    expect(connector.calls).toEqual([]);
    expect(out.decision!.status).toBe('approved-pending-agent');
    expect(out.executed).toBe(false);
    expect(out.path).toBeNull();
    expect(out.pendingUntil).toBeNull();
    expect(h.delivered).toEqual([]);
    const after = await readDecision(h, userCtx(h), id);
    expect(after.replayClaimedAt).toBeNull();
    expect(after.replayedAt).toBeNull();
    const receipts = await readReceipts(h);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.receipt).toBe(PENDING_AGENT_RECEIPT);
  });

  it('the next chat turn’s identical connector call goes ahead once, with no second card (review F1)', async () => {
    // THE REGRESSION. With the host making the call, the yes was spent by
    // `replayed_at`, the agent never heard, and this re-issued call met the
    // gate with nothing standing: a second hold, a second card, and a person
    // one click from posting the same comment twice.
    const channels = liveChannels();
    const h = await boot({}, undefined, channels);
    const connector = recordConnectorCalls(h);
    const id = await holdAndId(h, userCtx(h), CONNECTOR_CALL);
    channels['conv-web']!.activeSessionId = null;
    await approve(h, userCtx(h), id, SHOWN);

    // The person comes back and the thread wakes a fresh session, whose agent
    // re-issues the call it was held on.
    channels['conv-web']!.activeSessionId = 'sess-next';
    const nextTurn = h.ctx({
      agentId: 'a1',
      userId: 'u1',
      conversationId: 'conv-web',
      sessionId: 'sess-next',
    });
    const fired = await h.bus.fire('tool:pre-call', nextTurn, CONNECTOR_CALL);

    expect(isHold(fired)).toBe(false);
    expect(fired.rejected).toBe(false);
    const open = await h.bus.call<unknown, DecisionsListOutput>('decisions:list', nextTurn, {
      userId: 'u1',
      status: 'pending',
    });
    expect(open.decisions).toEqual([]);
    expect((await readDecision(h, nextTurn, id)).consumedAt).not.toBeNull();
    // The agent made the call itself; the host never did.
    expect(connector.calls).toEqual([]);
    // One yes, one call: the same call after that is a new question.
    expect(isHold(await h.bus.fire('tool:pre-call', nextTurn, CONNECTOR_CALL))).toBe(true);
  });

  it('an attended connector call parks at the approve route itself, even an irreversible one (review F1)', async () => {
    // The route must park it IN THE CLAIM, not leave the replay to discover
    // it. Every connector call the host makes is deferred, and a rule may mark
    // one irreversible besides, so a route that took this for a host replay
    // would defer it: the row sits `executed` with a replay due, closed to the
    // agent's gate, so the next turn's re-issued call is held a second time.
    const clock = movableClock();
    const channels = liveChannels();
    const irreversible = [
      { ...HOLD_RULE, id: 'test.connector-irreversible', match: { tool: CONNECTOR_CALL.name }, irreversible: true },
    ];
    const h = await boot({ now: clock.now }, { rules: irreversible }, channels);
    const connector = recordConnectorCalls(h);
    const id = await holdAndId(h, userCtx(h), CONNECTOR_CALL);
    const held = await readDecision(h, userCtx(h), id);
    expect(held.irreversible).toBe(true);
    expect(held.attendance).toBe('attended');
    channels['conv-web']!.activeSessionId = null;

    const out = await approve(h, userCtx(h), id, SHOWN);

    expect(out.decision!.status).toBe('approved-pending-agent');
    expect(out.path).toBeNull();
    expect(out.pendingUntil).toBeNull();
    expect((await readDecision(h, userCtx(h), id)).replayDueAt).toBeNull();
    // Inside what would have been the undo window, the agent's own call goes
    // through once, and the host never calls.
    expect(isHold(await h.bus.fire('tool:pre-call', userCtx(h), CONNECTOR_CALL))).toBe(false);
    clock.pastWindow();
    expect((await sweepNow(h)).replayed).toBe(0);
    expect(connector.calls).toEqual([]);
  });

  it('a session that dies before the hand-over parks the connector call for the agent (review F1)', async () => {
    const clock = movableClock();
    const h = await boot({ now: clock.now }, undefined, liveChannels(), {
      throws: 'unknown-session',
    });
    const connector = recordConnectorCalls(h);
    const id = await holdAndId(h, userCtx(h), CONNECTOR_CALL);

    const out = await approve(h, userCtx(h), id, SHOWN);
    expect(out.path).toBe('agent-executes');
    expect(connector.calls).toEqual([]);

    clock.pastWindow();
    expect((await sweepNow(h)).delivered).toBe(1);

    // The fallback parks, as it does for a call the host cannot make: the
    // host never calls, and the yes waits at the gate for the agent.
    expect(connector.calls).toEqual([]);
    const after = await readDecision(h, userCtx(h), id);
    expect(after.status).toBe('approved-pending-agent');
    expect(after.replayClaimedAt).toBeNull();
    expect(after.replayedAt).toBeNull();
    expect((await h.bus.fire('tool:pre-call', userCtx(h), CONNECTOR_CALL)).rejected).toBe(false);
    expect(isHold(await h.bus.fire('tool:pre-call', userCtx(h), CONNECTOR_CALL))).toBe(true);
    expect(connector.calls).toEqual([]);
  });

  // TASK-1095. A Slack thread is a chat too, so review F1 now covers it: a late
  // yes to a connector call held there parks for the agent. Before TASK-1095
  // the thread read unattended, the host made the call, and the agent's
  // re-issued call in the thread then raised a second card for it.
  it('approved after a slack thread’s session ended, a connector call parks for the agent and a host tool is still made by the host (review F1, TASK-1095)', async () => {
    const channels = slackChannels();
    const h = await boot({}, undefined, channels);
    const connector = recordConnectorCalls(h);
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const ctx = slackCtx(h, 'user');
    const connectorId = await holdAndId(h, ctx, CONNECTOR_CALL);
    const toolId = await holdAndId(h, ctx, CALL);
    // Nobody answered before the warm session was reaped.
    channels['conv-slack']!.activeSessionId = null;

    // SHOWN, so this park is attendance's and not review F2's: even a yes from
    // Today, which showed the whole request, leaves the call to the agent.
    const parked = await approve(h, ctx, connectorId, SHOWN);
    expect(parked.decision!.status).toBe('approved-pending-agent');
    expect(parked.path).toBeNull();
    expect(connector.calls).toEqual([]);

    // A host tool is unchanged by the flip: the host makes it, once.
    const made = await approve(h, ctx, toolId);
    expect(made.path).toBe('host-replays');
    expect(made.executed).toBe(true);
    expect(executor.calls).toEqual([CALL]);
    expect(h.delivered).toEqual([]);

    // The person asks again in the thread. A fresh session's identical call
    // cashes the parked yes once, and the host still never calls.
    channels['conv-slack']!.activeSessionId = 'sess-slack-next';
    const next = slackCtx(h, 'user', 'conv-slack', 'sess-slack-next');
    expect((await h.bus.fire('tool:pre-call', next, CONNECTOR_CALL)).rejected).toBe(false);
    expect(isHold(await h.bus.fire('tool:pre-call', next, CONNECTOR_CALL))).toBe(true);
    expect(connector.calls).toEqual([]);
  });

  it('an outsider’s connector call in a slack thread stays a task-run call: the host makes it on its owner’s yes, and the warm session is never told (TASK-1095)', async () => {
    // The flip must not reach an external turn. Its thread has a warm
    // session, so reading it as attended would hand the yes to that agent.
    const { h, sendOnceDue } = await bootWithClock(slackChannels());
    const connector = recordConnectorCalls(h);
    const id = await holdAndId(h, slackCtx(h, 'external'), CONNECTOR_CALL);
    expect((await readDecision(h, userCtx(h), id)).attendance).toBe('unattended');

    // Slack shows an outsider no buttons. Its owner answers from Today.
    const out = await approve(h, userCtx(h), id, SHOWN);
    await sendOnceDue();

    expect(out.path).toBe('host-replays');
    expect(connector.calls).toHaveLength(1);
    expect(h.delivered).toEqual([]);
  });

  it('a Deny saved after the hold stops the call', async () => {
    // Its OWN tool name: tool-policy's verdict store is not the decisions
    // table, so the afterEach drop does not clear a saved Deny, and one on the
    // shared fixture would turn every later hold in this file into a rejection.
    const denied = { ...CONNECTOR_CALL, id: 'c-deny', name: 'mcp.c5e0235982f.deny_probe' };
    const { h, sendOnceDue } = await bootWithClock();
    const connector = recordConnectorCalls(h);
    const id = await holdAndId(h, routineCtx(h), denied);
    await h.bus.call('tool-policy:set-agent-override', userCtx(h), {
      agentId: 'a1',
      toolKey: denied.name,
      verdict: 'deny',
    });

    await approve(h, userCtx(h), id, SHOWN);
    await sendOnceDue();

    expect(connector.calls).toEqual([]);
    const row = await readDecision(h, userCtx(h), id);
    expect(row.status).toBe('failed');
    expect(row.replayError).toBe(CONNECTOR_POLICY_DENIED_DETAIL);
    const receipts = await readReceipts(h);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.receipt).toBe(FAILED_RECEIPT);
    expect(receipts[0]!.error).toBe(CONNECTOR_POLICY_DENIED_DETAIL);
  });

  it('a refused call fails honestly and spends the yes', async () => {
    const { h, sendOnceDue } = await bootWithClock();
    const connector = recordConnectorCalls(h, { outcome: 'failed', reason: 'rejected' });
    const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);

    await approve(h, userCtx(h), id, SHOWN);
    await sendOnceDue();

    expect(connector.calls).toHaveLength(1);
    const row = await readDecision(h, userCtx(h), id);
    expect(row.status).toBe('failed');
    expect(row.replayAbandonedAt).toBeNull();
    const receipts = await readReceipts(h);
    expect(receipts[0]!.receipt).toBe(FAILED_RECEIPT);
    expect(receipts[0]!.error).toBe(CONNECTOR_CALL_DETAIL.rejected);
    // The yes does not carry over.
    expect(isHold(await h.bus.fire('tool:pre-call', routineCtx(h), CONNECTOR_CALL))).toBe(true);
    expect(connector.calls).toHaveLength(1);
  });

  it('a call with no reliable answer never reads as nothing-completed', async () => {
    const { h, sendOnceDue } = await bootWithClock();
    const connector = recordConnectorCalls(h, { outcome: 'unknown', reason: 'timeout' });
    const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);

    await approve(h, userCtx(h), id, SHOWN);
    await sendOnceDue();

    expect(connector.calls).toHaveLength(1);
    const row = await readDecision(h, userCtx(h), id);
    expect(row.status).toBe('failed');
    expect(row.replayAbandonedAt).not.toBeNull();
    const receipts = await readReceipts(h);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.receipt).toBe(ABANDONED_RECEIPT);
    expect(receipts[0]!.receipt).not.toContain('Nothing was completed');
    const undone = await h.bus.call<unknown, DecisionsUndoOutput>('decisions:undo', userCtx(h), {
      decisionId: id,
      userId: 'u1',
    });
    expect(undone.undone).toBe(false);
  });

  it('a call the service said failed reads as "may have done part of it", never nothing-completed or interrupted (review F3)', async () => {
    const { h, sendOnceDue } = await bootWithClock();
    const connector = recordConnectorCalls(h, { outcome: 'failed', reason: 'tool-error' });
    const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);

    await approve(h, userCtx(h), id, SHOWN);
    await sendOnceDue();

    expect(connector.calls).toHaveLength(1);
    const row = await readDecision(h, userCtx(h), id);
    expect(row.status).toBe('failed');
    expect(row.replayAbandonedAt).not.toBeNull();
    expect(row.replayError).toBe('tool-error');
    const receipts = await readReceipts(h);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.receipt).toBe(TOOL_ERROR_RECEIPT);
    expect(receipts[0]!.error).toBeNull();
    expect(receipts[0]!.receipt).not.toContain('Nothing was completed');
    expect(receipts[0]!.receipt).not.toContain('interrupted');
    const undone = await h.bus.call<unknown, DecisionsUndoOutput>('decisions:undo', userCtx(h), {
      decisionId: id,
      userId: 'u1',
    });
    expect(undone.undone).toBe(false);
    // The yes is spent: the same call again is a new question, and nothing re-ran.
    expect(isHold(await h.bus.fire('tool:pre-call', routineCtx(h), CONNECTOR_CALL))).toBe(true);
    expect(connector.calls).toHaveLength(1);
  });

  it('without connectors:call-tool a connector approval still parks', async () => {
    const h = await boot();
    const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);

    const out = await approve(h, userCtx(h), id, SHOWN);

    expect(out.decision!.status).toBe('approved-pending-agent');
    const receipts = await readReceipts(h);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.receipt).toBe(PENDING_AGENT_RECEIPT);
  });

  // Review F2. The card cuts a long request short ("This is only the
  // beginning…"), and the host would send all of it. So the host makes a
  // connector call only on an approval that says the card showed it whole.
  // Anything else parks, through the real approve route, and stays parked.
  it.each([
    ['says nothing about it', {}],
    ['says the card cut it short', { requestShownInFull: false }],
    ['says so with anything but true', { requestShownInFull: 'true' }],
  ])('an approval that %s parks the connector call and the host never sends it (review F2)', async (_label, approval) => {
    const h = await boot();
    const connector = recordConnectorCalls(h);
    const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);

    const out = await approve(h, userCtx(h), id, approval);

    expect(connector.calls).toEqual([]);
    expect(out.decision!.status).toBe('approved-pending-agent');
    expect(out.executed).toBe(false);
    expect(out.path).toBeNull();
    const receipts = await readReceipts(h);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.receipt).toBe(PENDING_AGENT_RECEIPT);
    // Nothing is due later either: no sweep pass makes it.
    expect((await sweepNow(h)).replayed).toBe(0);
    expect(connector.calls).toEqual([]);
  });

  // Review F5. The hook takes only a 1-128 printable-ASCII tool name and
  // answers `invalid-call` for anything else. A key only the label parser
  // accepts must park, not go to the host to spend the yes on that refusal.
  it.each([
    ['a non-ASCII tool name', 'mcp.c5e0235982f.créer_problème'],
    ['a spaced tool name', 'mcp.c5e0235982f.save comment'],
    ['a 129-character tool name', `mcp.c5e0235982f.${'a'.repeat(129)}`],
  ])('a held connector call with %s parks rather than replaying (review F5)', async (_label, name) => {
    const h = await boot();
    const connector = recordConnectorCalls(h);
    const call = { ...CONNECTOR_CALL, id: 'c-loose', name };
    const id = await holdAndId(h, routineCtx(h), call);

    const out = await approve(h, userCtx(h), id, SHOWN);

    expect(connector.calls).toEqual([]);
    expect(out.decision!.status).toBe('approved-pending-agent');
    expect(out.executed).toBe(false);
    expect(out.path).toBeNull();
  });

  it('a host tool’s replay is unaffected by the flag (review F2)', async () => {
    const h = await boot();
    const executor = recordExecutor(h, HOLD_RULE.match.tool);
    const id = await holdAndId(h, routineCtx(h), CALL);

    const out = await approve(h, userCtx(h), id, { requestShownInFull: false });

    expect(out.executed).toBe(true);
    expect(out.path).toBe('host-replays');
    expect(executor.calls).toEqual([CALL]);
  });

  it('a connector key never goes to a registered tool:execute:<key>', async () => {
    // Every `tool:execute:*` is reachable from the sandbox, so a connector
    // call must go through the named host hook or park, never through one.
    const h = await boot();
    const executor = recordExecutor(h, CONNECTOR_CALL.name);
    const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);

    const out = await approve(h, userCtx(h), id, SHOWN);

    expect(executor.calls).toEqual([]);
    expect(out.decision!.status).toBe('approved-pending-agent');
  });

  it('two concurrent approvals make the connector call exactly once', async () => {
    const { h, sendOnceDue } = await bootWithClock();
    const connector = recordConnectorCalls(h, { outcome: 'succeeded' }, 25);
    const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);

    const [a, b] = await Promise.all([approve(h, userCtx(h), id, SHOWN), approve(h, userCtx(h), id, SHOWN)]);
    await sendOnceDue();

    expect(connector.calls).toHaveLength(1);
    expect([a.pendingUntil, b.pendingUntil].filter((t) => t !== null)).toHaveLength(1);
    const loser = a.pendingUntil !== null ? b : a;
    expect(loser.decision).not.toBeNull();
    expect(loser.path).toBeNull();
  });

  // A yes to an app's action can be taken back for ten seconds, whatever the
  // rule that held it said about `irreversible`: the host makes the call only
  // once the window has closed. A connector call is a send as often as not, and
  // we cannot tell a read from a write, so every one of them waits.
  describe('a yes waits out the undo window before the call goes out', () => {
    function undo(h: TestHarness, decisionId: string): Promise<DecisionsUndoOutput> {
      return h.bus.call<unknown, DecisionsUndoOutput>('decisions:undo', userCtx(h), {
        decisionId,
        userId: 'u1',
      });
    }

    it('sends nothing inside the window, then sends once', async () => {
      const { h, clock } = await bootWithClock();
      const connector = recordConnectorCalls(h);
      const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);
      const due = new Date(clock.now().getTime() + UNDO_WINDOW_MS).toISOString();

      const out = await approve(h, userCtx(h), id, SHOWN);

      // Approved, and nothing claims it has happened.
      expect(out).toMatchObject({
        executed: false,
        path: 'host-replays',
        error: null,
        pendingUntil: due,
        streamReqId: null,
      });
      expect(out.decision).toMatchObject({
        status: 'executed',
        irreversible: false,
        replayDueAt: due,
        replayClaimedAt: null,
        replayedAt: null,
      });
      expect(await readReceipts(h)).toEqual([]);

      // To the last millisecond, a pass finds nothing due.
      clock.advance(UNDO_WINDOW_MS - 1);
      expect((await sweepNow(h)).replayed).toBe(0);
      expect(connector.calls).toEqual([]);

      clock.advance(1);
      expect((await sweepNow(h)).replayed).toBe(1);
      expect(connector.calls).toHaveLength(1);
      const row = await readDecision(h, userCtx(h), id);
      expect(row).toMatchObject({ status: 'executed', replayDueAt: null });
      expect(row.replayedAt).not.toBeNull();
      expect((await readReceipts(h)).map((r) => r.outcome)).toEqual(['executed']);

      // And never again.
      clock.advance(UNDO_WINDOW_MS * 100);
      expect((await sweepNow(h)).replayed).toBe(0);
      expect(connector.calls).toHaveLength(1);
    });

    it('an undo inside the window sends nothing and asks the question again; a new yes sends once, in its own time', async () => {
      const { h, clock } = await bootWithClock();
      const connector = recordConnectorCalls(h);
      const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);
      await approve(h, userCtx(h), id, SHOWN);

      clock.advance(8_000);
      const undone = await undo(h, id);
      expect(undone.undone).toBe(true);
      expect(undone.decision).toMatchObject({ status: 'pending', replayDueAt: null, resolvedAt: null });
      const open = await h.bus.call<unknown, DecisionsListOutput>('decisions:list', userCtx(h), {
        userId: 'u1',
      });
      expect(open.decisions.map((d) => d.id)).toEqual([id]);

      // t+13: past the FIRST yes's due-time. It was taken back, so nothing goes.
      clock.advance(2_000);
      const again = await approve(h, userCtx(h), id, SHOWN);
      expect(again.pendingUntil).toBe(new Date(clock.now().getTime() + UNDO_WINDOW_MS).toISOString());
      clock.advance(3_000);
      expect((await sweepNow(h)).replayed).toBe(0);
      expect(connector.calls).toEqual([]);

      clock.pastWindow();
      expect((await sweepNow(h)).replayed).toBe(1);
      expect((await sweepNow(h)).replayed).toBe(0);
      expect(connector.calls).toHaveLength(1);
    });

    it('an undo after the window is refused, whether or not the call has gone out yet', async () => {
      const { h, clock } = await bootWithClock();
      const connector = recordConnectorCalls(h);
      const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);
      await approve(h, userCtx(h), id, SHOWN);

      // The window has closed and no pass has run: still too late.
      clock.pastWindow();
      const late = await undo(h, id);
      expect(late.undone).toBe(false);
      expect(late.decision!.status).toBe('executed');

      // A refused undo changes nothing, so the call goes out, once.
      expect((await sweepNow(h)).replayed).toBe(1);
      expect((await undo(h, id)).undone).toBe(false);
      expect(connector.calls).toHaveLength(1);
    });

    // Exactly ten seconds after the yes, an undo is still allowed (`>`) and the
    // call is due (`<=`): the one instant both can try.
    it.each(['the undo first', 'the undo while the call is out', 'both at once'] as const)(
      'at the edge of the window the call goes out OR the undo lands, never both: %s',
      async (order) => {
        const { h, clock } = await bootWithClock();
        const connector = recordConnectorCalls(h, { outcome: 'succeeded' }, 50);
        const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);
        await approve(h, userCtx(h), id, SHOWN);
        clock.advance(UNDO_WINDOW_MS);

        let undone: DecisionsUndoOutput;
        if (order === 'the undo first') {
          undone = await undo(h, id);
          expect(undone.undone).toBe(true);
          await sweepNow(h);
        } else if (order === 'the undo while the call is out') {
          const pass = sweepNow(h);
          await vi.waitFor(() => expect(connector.calls).toHaveLength(1));
          undone = await undo(h, id);
          expect(undone.undone).toBe(false);
          await pass;
        } else {
          [undone] = await Promise.all([undo(h, id), sweepNow(h)]);
        }
        // A later pass must not pick up a yes that was taken back.
        clock.pastWindow();
        await sweepNow(h);

        expect(connector.calls).toHaveLength(undone.undone ? 0 : 1);
        expect((await readDecision(h, userCtx(h), id)).status).toBe(
          undone.undone ? 'pending' : 'executed',
        );
      },
    );

    it('a Deny saved inside the window stops the call', async () => {
      // Its own tool name, for the reason the Deny test above gives.
      const denied = { ...CONNECTOR_CALL, id: 'c-deny-late', name: 'mcp.c5e0235982f.deny_in_window' };
      const { h, clock, sendOnceDue } = await bootWithClock();
      const connector = recordConnectorCalls(h);
      const id = await holdAndId(h, routineCtx(h), denied);
      const out = await approve(h, userCtx(h), id, SHOWN);
      expect(out.pendingUntil).not.toBeNull();

      clock.advance(4_000);
      await h.bus.call('tool-policy:set-agent-override', userCtx(h), {
        agentId: 'a1',
        toolKey: denied.name,
        verdict: 'deny',
      });
      await sendOnceDue();

      expect(connector.calls).toEqual([]);
      const row = await readDecision(h, userCtx(h), id);
      expect(row.status).toBe('failed');
      expect(row.replayedAt).toBeNull();
      expect((await readReceipts(h))[0]).toMatchObject({
        decisionId: id,
        receipt: FAILED_RECEIPT,
        error: CONNECTOR_POLICY_DENIED_DETAIL,
      });
    });

    it('an agent deleted inside the window sends nothing', async () => {
      const { h, sendOnceDue } = await bootWithClock();
      const connector = recordConnectorCalls(h);
      const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);
      await approve(h, userCtx(h), id, SHOWN);

      await h.bus.fire('agents:deleted', userCtx(h), { agentId: 'a1', ownerId: 'u1', ownerType: 'user' });

      expect(await sendOnceDue()).toBe(0);
      expect(connector.calls).toEqual([]);
      const gone = await h.bus.call<unknown, DecisionsGetOutput>('decisions:get', userCtx(h), {
        decisionId: id,
        userId: 'u1',
      });
      expect(gone.decision).toBeNull();
    });

    it('the identical call, made again inside the window, is held and never rides on the yes', async () => {
      const { h, clock, sendOnceDue } = await bootWithClock();
      const connector = recordConnectorCalls(h);
      const first = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);
      await approve(h, userCtx(h), first, SHOWN);

      // A second run of the task asks for the same thing. The host holds the
      // first yes, so this is not let through on it: it is its own question.
      clock.advance(3_000);
      const second = await holdAndId(h, routineCtx(h), { ...CONNECTOR_CALL, id: 'c-conn-again' });
      expect(second).not.toBe(first);
      // And while the first has not gone out, a yes to it is refused out loud.
      const refused = await approve(h, userCtx(h), second, SHOWN);
      expect(refused.error).toBe(CLAIM_REFUSED_DETAIL);
      expect(refused.decision!.status).toBe('pending');

      await sendOnceDue();
      expect(connector.calls).toHaveLength(1);
      expect(connector.calls[0]!.input).toMatchObject({ input: CONNECTOR_CALL.input });
    });

    it('a yes taken back beside its identical twin: whichever is approved, the call goes out once', async () => {
      const { h, clock, sendOnceDue } = await bootWithClock();
      const connector = recordConnectorCalls(h);
      const first = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);
      await approve(h, userCtx(h), first, SHOWN);
      clock.advance(3_000);
      const second = await holdAndId(h, routineCtx(h), { ...CONNECTOR_CALL, id: 'c-conn-twin' });
      // The undo reopens the first beside the second: two cards, one call.
      expect((await undo(h, first)).undone).toBe(true);

      await approve(h, userCtx(h), second, SHOWN);
      expect((await approve(h, userCtx(h), first, SHOWN)).error).toBe(CLAIM_REFUSED_DETAIL);
      await sendOnceDue();
      expect(connector.calls).toHaveLength(1);
      expect((await approve(h, userCtx(h), first, SHOWN)).error).toBe(CLAIM_ALREADY_RAN_DETAIL);
      await sendOnceDue();
      expect(connector.calls).toHaveLength(1);
    });

    it('a host that stops inside the window leaves the call to the next one: not early, and once', async () => {
      const clock = movableClock();
      const dead = await boot({ now: clock.now, sweepIntervalMs: 3_600_000 });
      const lost = recordConnectorCalls(dead);
      const id = await holdAndId(dead, routineCtx(dead), CONNECTOR_CALL);
      const undoneId = await holdAndId(dead, routineCtx(dead), {
        ...CONNECTOR_CALL,
        id: 'c-conn-undone',
        input: { body: 'taken back' },
      });
      await approve(dead, userCtx(dead), id, SHOWN);
      await approve(dead, userCtx(dead), undoneId, SHOWN);
      clock.advance(5_000);
      // Its nudge dies with it.
      await harnesses.pop()!.close({ onError: () => {} });

      const h = await boot({ now: clock.now });
      const connector = recordConnectorCalls(h);
      expect((await sweepNow(h)).replayed).toBe(0);
      // The undo still works on the new host, for what is left of the window.
      expect((await undo(h, undoneId)).undone).toBe(true);

      clock.advance(5_000);
      expect(await sweepNow(h)).toMatchObject({ replayed: 1, reclaimed: 0 });
      expect((await sweepNow(h)).replayed).toBe(0);
      expect(connector.calls).toHaveLength(1);
      expect(connector.calls[0]!.input).toMatchObject({ input: CONNECTOR_CALL.input });
      expect(lost.calls).toEqual([]);
      expect((await readDecision(h, userCtx(h), id)).replayedAt).not.toBeNull();
    });

    it('the nudge sends it at the close of the window without waiting on the interval sweep', async () => {
      // As for the attended hand-over: the interval is out of reach, so only
      // the one-shot pass armed by the approval can send it.
      const clock = movableClock();
      const h = await boot({ now: clock.now, sweepIntervalMs: 3_600_000, deliveryNudgeMs: 20 });
      const connector = recordConnectorCalls(h);
      const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);
      await approve(h, userCtx(h), id, SHOWN);
      expect(connector.calls).toEqual([]);
      clock.pastWindow();

      await vi.waitFor(() => expect(connector.calls).toHaveLength(1), {
        timeout: 5_000,
        interval: 10,
      });
    });
  });

  describe('several calls come due together', () => {
    /** A `connectors:call-tool` whose FIRST call stays out until `answer()`. */
    function firstCallHangs(h: TestHarness): { calls: ConnectorCallSeen[]; answer: () => void } {
      const calls: ConnectorCallSeen[] = [];
      let answer: () => void = () => {};
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      h.bus.registerService<unknown, unknown>(
        'connectors:call-tool',
        '@ax/decisions/test/first-hangs',
        async (ctx, input) => {
          calls.push({ ctx, input });
          if (calls.length === 1) await answered;
          return { outcome: 'succeeded' };
        },
      );
      return { calls, answer: () => answer() };
    }

    /** Two approved calls, the first due a second before the second. */
    async function approveTwo(
      h: TestHarness,
      clock: ReturnType<typeof movableClock>,
    ): Promise<[string, string]> {
      const first = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);
      await approve(h, userCtx(h), first, SHOWN);
      clock.advance(1_000);
      const second = await holdAndId(h, routineCtx(h), {
        ...CONNECTOR_CALL,
        id: 'c-conn-second',
        input: { body: 'the second one' },
      });
      await approve(h, userCtx(h), second, SHOWN);
      return [first, second];
    }

    /** Anything still on its way out when a case ends would hold the close. */
    const abandon: Array<() => void> = [];
    afterEach(() => {
      while (abandon.length > 0) abandon.pop()!();
    });

    it('one behind a hung call is not claimed, never reads "cannot tell", and is sent once', async () => {
      const { h, clock } = await bootWithClock();
      const connector = firstCallHangs(h);
      abandon.push(connector.answer);
      const [hung, waiting] = await approveTwo(h, clock);
      clock.pastWindow();

      const pass = sweepNow(h);
      await vi.waitFor(() => expect(connector.calls).toHaveLength(1));
      expect(await readDecision(h, userCtx(h), waiting)).toMatchObject({
        replayClaimedAt: null,
        status: 'executed',
      });

      // Past the mark. The next pass gives up the hung one only, and sends the
      // other for the first time.
      clock.advance(STRANDED_REPLAY_TIMEOUT_MS + 60_000);
      expect(await sweepNow(h)).toMatchObject({ reclaimed: 1, replayed: 1 });
      expect((await readDecision(h, userCtx(h), hung)).status).toBe('failed');

      connector.answer();
      await pass;
      expect(connector.calls).toHaveLength(2);
      const row = await readDecision(h, userCtx(h), waiting);
      expect(row).toMatchObject({ status: 'executed', replayAbandonedAt: null });
      expect(row.replayedAt).toBe(clock.now().toISOString());
    });

    it('a host that shuts down waits for the call under way, starts no other, and leaves that one to the next host', async () => {
      const { h, clock } = await bootWithClock();
      const connector = firstCallHangs(h);
      abandon.push(connector.answer);
      const [out, waiting] = await approveTwo(h, clock);
      clock.pastWindow();
      const pass = sweepNow(h);
      await vi.waitFor(() => expect(connector.calls).toHaveLength(1));

      let closed = false;
      const closing = harnesses
        .pop()!
        .close()
        .then(() => {
          closed = true;
        });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(closed).toBe(false);

      connector.answer();
      await closing;
      await pass;
      expect(connector.calls).toHaveLength(1);

      const next = await boot({ now: clock.now });
      const later = recordConnectorCalls(next);
      // The outcome was written before the database went away…
      const first = await readDecision(next, userCtx(next), out);
      expect(first).toMatchObject({ status: 'executed', replayAbandonedAt: null });
      expect(first.replayedAt).not.toBeNull();
      // …and the other is simply still due.
      expect((await sweepNow(next)).replayed).toBe(1);
      expect(later.calls).toHaveLength(1);
      expect(later.calls[0]!.input).toMatchObject({ input: { body: 'the second one' } });
      expect((await readDecision(next, userCtx(next), waiting)).replayedAt).not.toBeNull();
    });

    it('shutdown waits only so long for a call that does not answer', async () => {
      const clock = movableClock();
      const h = await boot({ now: clock.now, shutdownWaitMs: 50 });
      const connector = firstCallHangs(h);
      abandon.push(connector.answer);
      const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);
      await approve(h, userCtx(h), id, SHOWN);
      clock.pastWindow();
      const pass = sweepNow(h).catch(() => {});
      await vi.waitFor(() => expect(connector.calls).toHaveLength(1));

      const errors: unknown[] = [];
      await harnesses.pop()!.close({ timeoutMs: 5_000, onError: (_name, err) => errors.push(err) });
      // It came back by itself, not because the kernel gave up on it.
      expect(errors).toEqual([]);

      connector.answer();
      await pass;
    });

    it('once the host begins to stop, before any plugin shuts down, nothing new goes out', async () => {
      const clock = movableClock();
      const h = await boot({ now: clock.now, sweepIntervalMs: 20, deliveryNudgeMs: 20 });
      const connector = recordConnectorCalls(h);
      const id = await holdAndId(h, routineCtx(h), CONNECTOR_CALL);
      await approve(h, userCtx(h), id, SHOWN);

      h.stopAdmission();
      clock.pastWindow();
      expect((await sweepNow(h)).replayed).toBe(0);
      await new Promise((resolve) => setTimeout(resolve, 200));

      expect(connector.calls).toEqual([]);
      expect(await readDecision(h, userCtx(h), id)).toMatchObject({
        status: 'executed',
        replayClaimedAt: null,
      });
    });
  });

  describe('a connector flight stranded by a crash', () => {
    const T_CRASH = new Date('2026-08-21T09:00:00.000Z');
    const T_RECOVERED = new Date(T_CRASH.getTime() + 60 * 60_000);

    it('is given up, never re-sent', async () => {
      let at = T_CRASH;
      // A crash waits for nothing.
      const dead = await boot({ now: () => at, shutdownWaitMs: 0 });
      const sent: unknown[] = [];
      // Takes the call and NEVER answers: what a crashed process leaves behind.
      dead.bus.registerService<unknown, unknown>(
        'connectors:call-tool',
        '@ax/decisions/test/hanging-connectors',
        async (_ctx, input) => {
          sent.push(input);
          return new Promise<never>(() => {});
        },
      );
      const id = await holdAndId(dead, routineCtx(dead), CONNECTOR_CALL);
      await approve(dead, userCtx(dead), id, SHOWN);
      at = new Date(T_CRASH.getTime() + UNDO_WINDOW_MS + 1);
      // Nobody awaits this: the host is about to die underneath it.
      void sweepNow(dead, routineCtx(dead)).catch(() => {});
      await vi.waitFor(() => expect(sent).toHaveLength(1), {
        timeout: 5_000,
        interval: 10,
      });

      const stranded = await readDecision(dead, userCtx(dead), id);
      expect(stranded.status).toBe('executed');
      expect(stranded.replayClaimedAt).not.toBeNull();
      expect(stranded.replayedAt).toBeNull();

      // THE CRASH.
      await harnesses.pop()!.close({ onError: () => {} });

      const h = await boot({ now: () => T_RECOVERED });
      const recovered = recordConnectorCalls(h);
      expect((await sweepNow(h, routineCtx(h))).reclaimed).toBe(1);

      expect(recovered.calls).toEqual([]);
      const row = await readDecision(h, userCtx(h), id);
      expect(row.status).toBe('failed');
      expect(row.replayAbandonedAt).not.toBeNull();
      const receipts = await readReceipts(h);
      expect(receipts).toHaveLength(1);
      expect(receipts[0]!.receipt).toBe(ABANDONED_RECEIPT);
    });
  });
});
