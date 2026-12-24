import { describe, it, expect } from 'vitest';
import {
  createLogger,
  HookBus,
  makeAgentContext,
  ownerlessIdFor,
  PluginError,
  type AgentContext,
  type AgentContextSource,
} from '@ax/core';
import { SKILL_PROPOSE_REASON_MAX } from '@ax/ipc-protocol';
import { hookRejected } from '../errors.js';
import { skillProposeHandler } from '../handlers/skill-propose.js';

const validPayload = {
  manifestYaml: 'title: Commit style\ndescription: How we write commits.',
  bodyMd: '# body',
  files: [],
  asked: true,
  replaces: 'commit-style',
};
const OFFERED = { status: 'offered', offerId: 'offer-1' };

function boundCtx(): AgentContext {
  return makeAgentContext({ sessionId: 's1', agentId: 'a1', userId: 'u1' });
}

// A bound ctx whose logger records every structured entry, so a test can
// assert what the host actually logged (and that the reqId rode along).
function loggedCtx(): { ctx: AgentContext; entries: Array<Record<string, unknown>> } {
  const entries: Array<Record<string, unknown>> = [];
  const reqId = 'req-skillpropose';
  const logger = createLogger({
    reqId,
    writer: (line) => entries.push(JSON.parse(line) as Record<string, unknown>),
  });
  return {
    ctx: makeAgentContext({ reqId, sessionId: 's1', agentId: 'a1', userId: 'u1', logger }),
    entries,
  };
}

function busWithPropose(
  impl: (ctx: AgentContext, input: unknown) => Promise<unknown>,
): HookBus {
  const bus = new HookBus();
  bus.registerService('skills:propose', '@test/skills', impl as never);
  return bus;
}

describe('skill.propose handler (TASK-74)', () => {
  it('hands the draft to skills:propose as it is, and leaves who and where to the session', async () => {
    let seen: { ctx: AgentContext; input: unknown } | undefined;
    const bus = busWithPropose(async (ctx, input) => {
      seen = { ctx, input };
      return OFFERED;
    });
    const ctx = boundCtx();
    // The offer's id stays here: a runner has no use for it.
    expect(await skillProposeHandler(validPayload, ctx, bus)).toEqual({ status: 200, body: { status: 'offered' } });
    expect(seen).toEqual({ ctx, input: validPayload });
  });

  it('leaves `replaces` out when there is none', async () => {
    const { replaces: _replaces, ...fresh } = validPayload;
    let seen: unknown;
    const bus = busWithPropose(async (_ctx, input) => {
      seen = input;
      return OFFERED;
    });
    await skillProposeHandler(fresh, boundCtx(), bus);
    expect(seen).toStrictEqual(fresh);
  });

  it('passes on why a draft was refused', async () => {
    const refused = { status: 'refused', reason: 'Give the skill another title, then offer it again.' };
    const r = await skillProposeHandler(validPayload, boundCtx(), busWithPropose(async () => refused));
    expect(r).toEqual({ status: 200, body: refused });
  });

  it('passes on what to do after an offer, which is the host’s to say', async () => {
    const next = 'Other people read this chat. Don’t name the skill here.';
    const say = (words: string) => skillProposeHandler(validPayload, boundCtx(), busWithPropose(async () => ({ ...OFFERED, next: words })));
    expect(await say(next)).toEqual({ status: 200, body: { status: 'offered', next } });
    // The offer is made by then, so words that are too long can't be an error.
    expect(await say('x'.repeat(SKILL_PROPOSE_REASON_MAX + 1))).toEqual({
      status: 200,
      body: { status: 'offered', next: 'x'.repeat(SKILL_PROPOSE_REASON_MAX) },
    });
  });

  it('TASK-781: clamps an over-long reason to the wire ceiling instead of 500ing', async () => {
    // A reason can carry a file name of the agent's, so its length is not ours
    // to promise. Put an astral character straddling the cut: a plain slice
    // would leave a lone high surrogate.
    const long = 'x'.repeat(SKILL_PROPOSE_REASON_MAX - 1) + '\u{1F6AB}' + 'tail';
    const bus = busWithPropose(async () => ({ status: 'refused', reason: long }));
    const r = await skillProposeHandler(validPayload, boundCtx(), bus);
    expect(r).toEqual({ status: 200, body: { status: 'refused', reason: 'x'.repeat(SKILL_PROPOSE_REASON_MAX - 1) } });
  });

  it.each([
    ['nothing', {}],
    ['an owner', { ...validPayload, ownerUserId: 'u2' }],
    ['a kind', { ...validPayload, kind: 'asked' }],
  ])('400s a body with %s in it (no skills:propose call)', async (_what, body) => {
    let called = false;
    const bus = busWithPropose(async () => {
      called = true;
      return OFFERED;
    });
    expect((await skillProposeHandler(body, boundCtx(), bus)).status).toBe(400);
    expect(called).toBe(false);
  });

  it('rejects an unbound (owner-less) session — cannot author into a foreign scope', async () => {
    const bus = busWithPropose(async () => OFFERED);
    const unbound = makeAgentContext({
      sessionId: 's',
      agentId: ownerlessIdFor('s'),
      userId: ownerlessIdFor('s'),
    });
    const r = await skillProposeHandler(validPayload, unbound, bus);
    expect(r.status).toBe(400);
  });

  it('rejects an owner-less session whatever transport minted it (TASK-411)', async () => {
    // This guard used to read `ctx.userId === 'ipc-server' || ctx.agentId ===
    // 'ipc-server'` — ONE transport's literal. @ax/ipc-http stamped
    // 'ipc-http' and walked straight through, on the transport that serves
    // production. The ids below stand for two different owner-less sessions;
    // neither is a literal the guard could be enumerating.
    const bus = busWithPropose(async () => OFFERED);
    for (const sessionId of ['sess-unix-1', 'sess-tcp-1']) {
      const ctx = makeAgentContext({
        sessionId,
        agentId: ownerlessIdFor(sessionId),
        userId: ownerlessIdFor(sessionId),
      });
      const r = await skillProposeHandler(validPayload, ctx, bus);
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.body)).toContain('not bound to a user+agent');
    }
  });

  it('ANTI-VACUITY: a half-owner-less ctx is still refused, a fully owned one is not', async () => {
    const bus = busWithPropose(async () => OFFERED);
    // Only the user is owner-less (the agent looks real) — still refused.
    const halfUser = makeAgentContext({
      sessionId: 's',
      agentId: 'agt_real',
      userId: ownerlessIdFor('s'),
    });
    expect((await skillProposeHandler(validPayload, halfUser, bus)).status).toBe(400);
    // Only the agent is owner-less — still refused.
    const halfAgent = makeAgentContext({
      sessionId: 's',
      agentId: ownerlessIdFor('s'),
      userId: 'usr_real',
    });
    expect((await skillProposeHandler(validPayload, halfAgent, bus)).status).toBe(400);
    // A fully owned session reaches the hook — proving the guard is about the
    // scope and not about rejecting every proposal.
    expect((await skillProposeHandler(validPayload, boundCtx(), bus)).status).toBe(200);
  });

  // TASK-1015: the real HookBus wraps every plain throw from a service impl
  // (a store or DB outage) into PluginError{code:'unknown'}. That shape fell
  // through to mapPluginError → 500 without ever being logged, so the host
  // had no record of the failure. The first row reaches the handler through
  // the real bus's own wrapping; the rest are thrown pre-wrapped. A fake bus
  // that rethrows a raw Error would hide the bug, because the raw-Error branch
  // was already logged. `invalid-return` is the bus's code for a service answer
  // that fails its `returns` schema. Nothing the failure says is logged: it can
  // quote the draft.
  const wrapped = (code: string) => async (): Promise<never> => {
    throw new PluginError({
      code,
      plugin: '@ax/skills',
      hookName: 'skills:propose',
      message: 'connection refused',
    });
  };
  it.each([
    [
      'a plain throw the real bus wraps',
      'unknown',
      async (): Promise<never> => {
        throw new Error('connection refused');
      },
    ],
    ['a pre-wrapped PluginError{code:unknown}', 'unknown', wrapped('unknown')],
    ['a bus timeout', 'timeout', wrapped('timeout')],
    ['a bus invalid-return (service answer failed its schema)', 'invalid-return', wrapped('invalid-return')],
  ])('TASK-1015: logs %s once, then returns a sanitized 500', async (_label, code, impl) => {
    const { ctx, entries } = loggedCtx();
    const r = await skillProposeHandler(validPayload, ctx, busWithPropose(impl));
    expect(r.status).toBe(500);
    expect(JSON.stringify((r as { body: unknown }).body)).not.toContain('connection refused');
    const errors = entries.filter((e) => e.level === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      msg: 'ipc_dispatch_internal_error',
      reqId: 'req-skillpropose',
      action: 'skill.propose',
    });
    expect(JSON.stringify(errors[0])).toContain(code);
    expect(JSON.stringify(entries)).not.toContain('connection refused');
  });

  it('TASK-1015: an unregistered skills:propose (optional hook) is a logged 500', async () => {
    const { ctx, entries } = loggedCtx();
    const r = await skillProposeHandler(validPayload, ctx, new HookBus());
    expect(r.status).toBe(500);
    const errors = entries.filter((e) => e.level === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ action: 'skill.propose' });
    expect(JSON.stringify(errors[0])).toContain('no-service');
  });

  // Anti-vacuity for the 500 rows: the error log is gated on the mapped 500,
  // not on "any PluginError". These codes all reach mapPluginError and map to
  // a 4xx: an expected answer, so a `warn` carrying the code only (no plugin
  // message), never an `error`.
  it.each(['forbidden', 'not-found', 'unknown-session', 'conflict'])(
    'TASK-1015: fall-through %s is a 4xx with a code-only warn, not an error log',
    async (code) => {
      const { ctx, entries } = loggedCtx();
      const bus = busWithPropose(async () => {
        throw new PluginError({ code, plugin: '@ax/skills', message: 'echo-me-not' });
      });
      const r = await skillProposeHandler(validPayload, ctx, bus);
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(r.status).toBeLessThan(500);
      expect(entries.filter((e) => e.level === 'error')).toHaveLength(0);
      const warns = entries.filter((e) => e.level === 'warn');
      expect(warns).toHaveLength(1);
      expect(warns[0]).toMatchObject({
        msg: 'ipc_dispatch_refused',
        action: 'skill.propose',
      });
      expect(JSON.stringify(warns[0])).toContain(code);
      expect(JSON.stringify(warns[0])).not.toContain('echo-me-not');
    },
  );

  // TASK-1091: an external turn (a person with no access to this agent is
  // present) can't offer a skill. What an outsider said would end up in front of
  // the agent's person as their own agent's idea. `source` is stamped by the IPC
  // listener from the session record, never read off this payload. A routine
  // keeps offering: the skill-reflection routine depends on it.
  describe('TASK-1091: external turns', () => {
    const EXTERNAL_REFUSAL =
      "skill.propose: a skill can't be offered while someone without access to this agent is in the conversation. Nothing was offered. Carry on without it.";

    function sourcedCtx(source: AgentContextSource): AgentContext {
      return makeAgentContext({ sessionId: 's1', agentId: 'a1', userId: 'u1', source });
    }

    function countingBus(): { bus: HookBus; calls: () => number } {
      let n = 0;
      const bus = busWithPropose(async () => {
        n += 1;
        return OFFERED;
      });
      return { bus, calls: () => n };
    }

    it("refuses an external session's proposal without calling skills:propose", async () => {
      const { bus, calls } = countingBus();
      const r = await skillProposeHandler(validPayload, sourcedCtx('external'), bus);
      expect(calls()).toBe(0);
      expect(r).toEqual(hookRejected(EXTERNAL_REFUSAL));
      // A fixed sentence the runner relays to the model, so pin the wire too.
      expect(r).toEqual({
        status: 409,
        body: { error: { code: 'HOOK_REJECTED', message: EXTERNAL_REFUSAL } },
      });
    });

    it("refuses a session whose source this build doesn't know (fails closed)", async () => {
      const { bus, calls } = countingBus();
      const r = await skillProposeHandler(validPayload, sourcedCtx('bogus' as never), bus);
      expect(calls()).toBe(0);
      expect(r).toEqual(hookRejected(EXTERNAL_REFUSAL));
    });

    it.each(['routine', 'user'] as const)("still forwards a %s session's proposal", async (source) => {
      const { bus, calls } = countingBus();
      const r = await skillProposeHandler(validPayload, sourcedCtx(source), bus);
      expect(calls()).toBe(1);
      expect(r).toEqual({ status: 200, body: { status: 'offered' } });
    });
  });

  // A routine's idea comes from the agent's memory. The routine only starts for an
  // agent nobody else can use, and that can change while it runs: then other
  // people's words can be in that memory too.
  describe('an agent’s own idea, from a routine', () => {
    const turn = (source: AgentContextSource) => makeAgentContext({ sessionId: 's1', agentId: 'a1', userId: 'u1', source });
    /** `agents` answers who has which agent; null leaves the hook out. */
    function withAgents(agents: (() => unknown[]) | null) {
      const proposed: unknown[] = [];
      const bus = busWithPropose(async (_ctx, input) => { proposed.push(input); return OFFERED; });
      if (agents !== null) bus.registerService('agents:list-personal-owners', '@test/agents', async () => ({ agents: agents() }));
      return { proposed, propose: (source: AgentContextSource) => skillProposeHandler(validPayload, turn(source), bus) };
    }
    const mine = { agentId: 'a1', ownerUserId: 'u1', usedByOthers: false };
    const REFUSED = {
      status: 200,
      body: { status: 'refused', reason: 'Other people can use this agent, so it can’t suggest skills. Nothing was offered. Don’t try again, and carry on without it.' },
    };

    it('goes through while only its owner uses the agent', async () => {
      const { proposed, propose } = withAgents(() => [{ ...mine, agentId: 'a0', usedByOthers: true }, mine]);
      expect(await propose('routine')).toEqual({ status: 200, body: { status: 'offered' } });
      expect(proposed).toHaveLength(1);
    });

    it.each([
      ['somebody else can use the agent by now', [{ ...mine, usedByOthers: true }]],
      ['nobody said whether they can', [{ agentId: 'a1', ownerUserId: 'u1' }]],
      ['it belongs to somebody else by now', [{ ...mine, ownerUserId: 'u2' }]],
      ['it is no person’s agent', [{ ...mine, agentId: 'a0' }]],
    ])('keeps nothing when %s', async (_when, agents) => {
      const { proposed, propose } = withAgents(() => agents);
      expect(await propose('routine')).toEqual(REFUSED);
      expect(proposed).toEqual([]);
    });

    it('keeps nothing when we can’t find out', async () => {
      const { proposed, propose } = withAgents(() => { throw new Error('down'); });
      expect((await propose('routine')).status).toBe(500);
      expect(proposed).toEqual([]);
    });

    it('is not asked in a chat, nor where there are no agents to ask about', async () => {
      const chat = withAgents(() => [{ ...mine, usedByOthers: true }]);
      expect(await chat.propose('user')).toEqual({ status: 200, body: { status: 'offered' } });
      const bare = withAgents(null);
      expect(await bare.propose('routine')).toEqual({ status: 200, body: { status: 'offered' } });
    });
  });
});
