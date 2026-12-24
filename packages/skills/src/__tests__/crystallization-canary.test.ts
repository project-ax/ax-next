/**
 * Skill-crystallization wiring canary (TASK-178, skill-crystallization PR-C).
 *
 * The skill-crystallization loop (design: 2026-06-08-skill-crystallization-design.md)
 * is: a `skill-reflection` routine fires per agent → runs the agent in a hidden
 * per-fire reflection turn → the turn writes a skill and offers it via
 * `skill_propose` → `skills:propose` → it waits for its person's yes.
 *
 * A unit test CANNOT exercise the model's judgment (no real LLM) — whether the
 * reflection crystallizes the RIGHT things and respects the ≥2-conversation
 * recurrence gate is the MANUAL-ACCEPTANCE walk (plan §"MANUAL-ACCEPTANCE walk").
 * This canary exercises the WIRING, with no over-mock:
 *
 *   1. wiring — the registered routine services (from @ax/routines) drive a stub
 *      `agent:invoke` that calls the REAL `skills:propose` (real @ax/skills +
 *      real Postgres). We assert the offer waits for the REAL owner (ctx.userId
 *      from the fire path), so an owner/auth regression surfaces here — NOT a
 *      synthetic actor.
 *
 *   2. the fence — nothing a routine offers is saved by itself, and it is a
 *      `suggested` one whatever the model claims, because the host knows a
 *      routine is running.
 *
 *   3. no-self-reflection — the real fire path stamps `source: 'routine'` on the
 *      fire ctx (PR-A, host-side, unforgeable by the runner). A `chat:end`
 *      subscriber that mimics the memory observer's guard MUST skip a
 *      routine-origin turn, so the reflection turn never feeds the agent's own
 *      memory (which would make the loop reflect on itself). We assert the
 *      source-stamped ctx the fire path produces carries `source: 'routine'`
 *      and that a guard keyed on it skips — the established TASK-176 source path.
 *      (The REAL observer that carried this guard was @ax/memory-strata's,
 *      deleted in TASK-608. @ax/memory's observer deliberately does NOT skip
 *      routine turns, so no in-tree subscriber enforces this via a skip today. TASK-611
 *      turned skill-reflection back on under facts memory; its prompt tells
 *      the model not to count rows about reflection passes or skills. TASK-616
 *      then chose attribution over a skip: a routine turn's rows are stored
 *      with no conversation, so they never count toward the recurrence gate.)
 *
 *   4. recurrence prompt-guard — assert SKILL_REFLECTION_PROMPT carries the
 *      ≥2-distinct-conversations clause, the anti-pattern list, prefer-patch,
 *      and the ≤3-ops cap, so the IP can't silently regress. Behavioral gating
 *      is the manual walk, NOT this unit test (logged below). It also asserts
 *      that the prompt names no file and takes its last-pass date from the
 *      host (TASK-991), and a fire test proves the host really fills it in.
 *
 * Why this is a TEST-only import of @ax/routines: it's a devDependency, imported
 * only here. eslint's no-restricted-imports cross-plugin guard does not apply
 * under __tests__/ (same pattern as the skill-install e2e canary importing
 * @ax/agents + @ax/chat-orchestrator). We are NOT establishing a runtime
 * cross-plugin dep — the production coupling is the hook bus (skill_propose tool
 * → skill.propose IPC → skills:propose), exercised here through the real plugin.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import pg from 'pg';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  createTestHarness,
  type TestHarness,
  stopPostgresContainer,
  startTestContainer,
} from '@ax/test-harness';
import { createDatabasePostgresPlugin } from '@ax/database-postgres';
import {
  type HookBus,
  makeAgentContext,
  type AgentContext,
  type ServiceHandler,
} from '@ax/core';
import {
  createRoutinesPlugin,
  SKILL_REFLECTION_PROMPT,
} from '@ax/routines';
import { createAgentsPlugin } from '@ax/agents';
import { createSkillsPlugin } from '../plugin.js';
import { blobStoreFakeServices } from './_blob-fake.js';
import type {
  SkillsForTurnOutput,
  SkillsOffersOutput,
  SkillsProposeInput,
  SkillsProposeOutput,
} from '../types.js';

// ---------------------------------------------------------------------------
// Postgres testcontainer (shared across the file; fresh harness per test).
// ---------------------------------------------------------------------------
let container: StartedPostgreSqlContainer;
let connectionString: string;
const harnesses: TestHarness[] = [];

const httpRegisterRouteStub: ServiceHandler = async () => ({ unregister: () => {} });
const authRequireUserStub: ServiceHandler = async () => ({
  user: { id: 'admin', isAdmin: true },
});

async function makeSkillsHarness(
  services: Record<string, ServiceHandler> = {},
): Promise<TestHarness> {
  const h = await createTestHarness({
    services: {
      ...blobStoreFakeServices(),
      'http:register-route': httpRegisterRouteStub,
      'auth:require-user': authRequireUserStub,
      ...services,
    },
    plugins: [
      createDatabasePostgresPlugin({ connectionString }),
      createSkillsPlugin({ allowUserInstalledSkills: true }),
    ],
  });
  harnesses.push(h);
  return h;
}

/** Use the registered DB services and real agent ACL for the reflection turn. */
async function makeFireBus(invoke: (ctx: AgentContext) => Promise<unknown>): Promise<{
  bus: HookBus; agentId: string; owner: AgentContext;
}> {
  const unusedApproval = async () => { throw new Error('Human services must not call tool authorization'); };
  const h = await createTestHarness({
    services: {
      ...blobStoreFakeServices(),
      'conversations:get-metadata': async () => ({ activeSessionId: null }),
      'tool:register': async () => ({}),
      'decisions:authorize-routine-call': unusedApproval,
      'decisions:settle-routine-call': unusedApproval,
      'decisions:reject-unstarted-routine-call': unusedApproval,
      'http:register-route': httpRegisterRouteStub,
      'auth:require-user': async ctx => ({ user: { id: ctx.userId, isAdmin: false } }),
      'auth:get-user': async (_ctx, raw) => ({ id: (raw as { userId: string }).userId, isAdmin: false }),
      'credentials:get': async () => null,
      'credentials:set': async () => { throw new Error('No secret in reflection'); },
      'credentials:delete': async () => undefined,
      'conversations:find-or-create': async () => ({ conversation: { conversationId: 'cnv_reflection' }, created: true }),
      'conversations:create': async () => ({ conversationId: 'cnv_reflection' }),
      'conversations:drop-turn': async () => undefined,
      'conversations:hide': async () => undefined,
      'agent:invoke': async ctx => {
        const result = await invoke(ctx);
        await liveBus.fire('chat:turn-end', ctx, { reqId: ctx.reqId, turnId: 'reflection-turn', contentBlocks: [{ type: 'text', text: 'REFLECTION_DONE' }] });
        return result;
      },
    },
    plugins: [createDatabasePostgresPlugin({ connectionString }), createAgentsPlugin(), createRoutinesPlugin({ tickIntervalMs: 3600000 })],
  });
  harnesses.push(h); const liveBus = h.bus;
  const owner = makeAgentContext({ userId: 'u1', agentId: 'create', sessionId: 'reflection-test' });
  const { agent } = await h.bus.call<unknown, { agent: { id: string } }>('agents:create', owner, {
    actor: { userId: 'u1', isAdmin: false },
    input: { displayName: 'Reflection', model: 'anthropic/claude-sonnet-4-6', allowedTools: [], mcpConfigIds: [], visibility: 'personal' },
  });
  return { bus: h.bus, agentId: agent.id, owner };
}

async function fireReflection(fire: Awaited<ReturnType<typeof makeFireBus>>): Promise<void> {
  const row = await fire.bus.call<unknown, { routineId: string; revision: string }>('routines:create', fire.owner, {
    agentId: fire.agentId, requestId: 'create-reflection',
    definition: { name: 'skill-reflection', promptBody: SKILL_REFLECTION_PROMPT, trigger: { kind: 'interval', every: '24h' }, conversation: 'per-fire', silenceToken: 'REFLECTION_DONE', silenceMaxChars: 4000 },
  });
  await fire.bus.call('routines:fire-now', fire.owner, { agentId: fire.agentId, routineId: row.routineId, expectedRevision: row.revision, requestId: 'fire-reflection' });
  // The fire's row is written after fire-now answers, by the detached turn (the stub's invoke, then
  // routines' turn-end subscriber), so this waits on real database work: vitest's default one second
  // ran out on a loaded CI runner with nothing wrong. Still answers the moment the row is there.
  await vi.waitFor(async () => {
    const result = await fire.bus.call<unknown, { fires: Array<{ status: string }> }>('routines:recent-fires', fire.owner, { agentId: fire.agentId, routineId: row.routineId });
    expect(result.fires[0]?.status).toBe('silenced');
  }, { timeout: FIRE_RECORDED_TIMEOUT_MS });
}

/** How long fireReflection waits for the fire's row: well under the 60 s testTimeout, far over a slow runner's few seconds. */
const FIRE_RECORDED_TIMEOUT_MS = 15_000;

/**
 * Holds every statement any pg client in this test process sends for `ms` before it goes out,
 * the way a loaded CI runner does. Returns the function that puts `query` back.
 */
function slowDatabase(ms: number): () => void {
  const proto = pg.Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const original = proto.query;
  proto.query = function slowQuery(this: unknown, ...args: unknown[]): unknown {
    if (typeof args[args.length - 1] === 'function') {
      setTimeout(() => original.apply(this, args), ms);
      return undefined;
    }
    return new Promise(resolve => setTimeout(resolve, ms)).then(() => original.apply(this, args));
  };
  return () => { proto.query = original; };
}

beforeAll(async () => {
  container = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine'));
  connectionString = container.getConnectionUri();
}, 120_000);

afterEach(async () => {
  while (harnesses.length > 0) {
    const h = harnesses.pop()!;
    await h.close({ onError: () => {} });
  }
  const cleanup = new (await import('pg')).default.Client({ connectionString });
  await cleanup.connect();
  try {
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_offers');
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_authored');
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_skills');
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_user_skills');
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_user_attachments');
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_skill_files');
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_catalog_requests');
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_quarantine');
    await cleanup.query('DROP TABLE IF EXISTS skills_v1_approved_caps');
  } finally {
    await cleanup.end().catch(() => {});
  }
});

afterAll(async () => {
  if (container) await stopPostgresContainer(container);
});

describe('skill-crystallization wiring canary (TASK-178)', () => {
  it('reflection fire → an offer for the agent’s real owner, always a suggestion, and nothing saved', async () => {
    const h = await makeSkillsHarness();
    let out: SkillsProposeOutput | undefined;
    const fire = await makeFireBus(async (ctx) => {
      // What the host does for a runner's skill.propose. The model's claim that
      // it was asked is false: nobody is here.
      out = await h.bus.call<SkillsProposeInput, SkillsProposeOutput>('skills:propose', ctx, {
        manifestYaml: 'title: Commit style\ndescription: How we write commit messages.\n',
        bodyMd: '# Commit style\nUse conventional commits.',
        files: [],
        asked: true,
      });
      return { kind: 'complete', messages: [] };
    });

    await fireReflection(fire);

    expect(out).toEqual({ status: 'offered', offerId: expect.any(String), next: expect.any(String) });
    const { offers } = await h.bus.call<unknown, SkillsOffersOutput>('skills:offers', h.ctx(), { ownerUserId: 'u1' });
    expect(offers).toMatchObject([
      { offerId: out!.offerId, ownerUserId: 'u1', agentId: fire.agentId, kind: 'suggested', title: 'Commit style' },
    ]);
    const { skills } = await h.bus.call<unknown, SkillsForTurnOutput>('skills:for-turn', h.ctx(), { userId: 'u1', outsider: false });
    expect(skills).toEqual([]);
  });

  it('no-self-reflection: the fire path stamps source=routine, so a memory-observer-shaped guard skips', async () => {
    // The registered routine fire stamps source:'routine' on the fire ctx
    // (PR-A/TASK-181, host-side, unforgeable by the runner). A chat:end
    // subscriber shaped like the memory observer's guard must skip it, so the
    // reflection turn never pollutes the agent's own memory. We assert the
    // source-stamped ctx the fire path produces — the established TASK-176 path
    // the no-self-reflection guarantee is built on. (No skills harness needed:
    // this exercises the routine-origin signal + the guard, not the propose path.)

    // A stand-in for the memory observer's extraction LLM. It must NOT run for
    // a routine-origin turn.
    const observerExtraction = vi.fn();
    // The guard, copied from @ax/memory-strata's chat:end observer (plugin.ts;
    // deleted in TASK-608 — @ax/memory has no equivalent):
    //   if (ctx.source === 'routine') return undefined;
    const observerGuard = (ctx: AgentContext): void => {
      if (ctx.source === 'routine') return; // skip — don't reflect on automated turns
      observerExtraction();
    };

    let invokeCtx: AgentContext | undefined;
    const fire = await makeFireBus(async (ctx) => {
      invokeCtx = ctx;
      // The turn ends; the host would fire chat:end with this ctx. Run the
      // observer-shaped guard against the SAME source-stamped ctx.
      observerGuard(ctx);
      return { kind: 'complete', messages: [] };
    });

    await fireReflection(fire);

    // The fire ctx really carries source:'routine' (not hand-set in the test).
    expect(invokeCtx?.source).toBe('routine');
    // So the observer-shaped guard skipped — no memory extraction on a routine turn.
    expect(observerExtraction).not.toHaveBeenCalled();

    // Control: a user-origin turn (no source) does NOT skip — the guard runs.
    observerExtraction.mockClear();
    const userCtx = makeAgentContext({
      reqId: 'r-user',
      sessionId: 's-user',
      agentId: 'a1',
      userId: 'u1',
    });
    expect(userCtx.source).toBeUndefined();
    observerGuard(userCtx);
    expect(observerExtraction).toHaveBeenCalledTimes(1);
  });

  // fireReflection's wait, on a database as slow as a loaded CI runner's: with vitest's default
  // one-second waitFor this failed every run, as the first test did on main's CI after TASK-948.
  it('a reflection fire on a slow database is still seen being recorded as silenced', async () => {
    const fire = await makeFireBus(async () => ({ kind: 'complete', messages: [] }));
    const restore = slowDatabase(200);
    try {
      await fireReflection(fire);
    } finally {
      restore();
    }
  });

  it('recurrence prompt-guard: SKILL_REFLECTION_PROMPT carries the gating clauses', () => {
    // Behavioral recurrence-gating (does the model actually crystallize only
    // ≥2-conversation procedures) is the MANUAL-ACCEPTANCE walk, NOT this unit
    // test — a unit test has no real LLM judgment. This guards the IP against a
    // silent regression of the clauses the design requires.
    const p = SKILL_REFLECTION_PROMPT;
    // Recurrence ≥2 distinct conversations (the structural inversion of Hermes).
    expect(p).toMatch(/2 DISTINCT past conversations/);
    expect(p).toMatch(/at least 2 DISTINCT past conversations/);
    // TASK-611: the recurrence signal is `memory_recall`'s per-answer
    // conversation numbers (Strata's `source_conversations` frontmatter went
    // with Strata in TASK-608), and still NOT a transcript grep (TASK-67
    // gitignores `.claude/projects/` out of /agent, so a transcript grep always
    // saw only the current session and always no-op'd). Lock in:
    //   - the prompt names the signal it reads and the >=2-numbers rule,
    //   - numbers are compared within ONE answer (they are per-answer ordinals),
    //   - rows saved outside a conversation, and rows about reflection itself,
    //     do not count,
    //   - no Strata-era path survives, and
    //   - it does not instruct the agent to grep `.claude/projects/` transcripts.
    expect(p).toMatch(/memory_recall/);
    expect(p).toMatch(/2 or more different conversation numbers in the same answer/);
    expect(p).toMatch(/only comparable within ONE answer/);
    expect(p).toMatch(/Rows marked "-" were saved outside a conversation and do not count/);
    expect(p).toMatch(/Rows about these reflection passes, or about skills you created or proposed, do not count/);
    expect(p).not.toMatch(/source_conversations/);
    expect(p).not.toMatch(/memory\/docs/);
    expect(p).not.toMatch(/memory\/system/);
    expect(p).not.toMatch(/\.claude\/projects/);
    expect(p).not.toMatch(/\.jsonl/);
    expect(p.toLowerCase()).not.toContain('grep your own transcripts');
    // TASK-188: the earlier wording carried a *residual* "do NOT grep
    // transcripts" clause in the recurrence step. Naming the deprecated path —
    // even to forbid it — still cued the model to go grep `.claude/projects/`
    // transcripts and then second-guess itself (2 of 3 reflection fires in the
    // TASK-180 walk). The recurrence step must reference ONLY the memory_recall
    // recurrence signal and must not mention transcripts or grepping
    // them at all (neither permitting nor prohibiting). Guard the prompt body
    // against re-acquiring any transcript/grep vocabulary.
    expect(p.toLowerCase()).not.toContain('transcript');
    expect(p.toLowerCase()).not.toContain('grep');
    // A no-op is the correct default (do not invent work).
    expect(p).toMatch(/A pass that changes nothing is the correct/);
    // Prefer patch over create.
    expect(p).toMatch(/prefer patch over create/i);
    expect(p).toMatch(/PATCH it/);
    // Hard cap: ≤3 author/patch ops per pass.
    expect(p).toMatch(/At most 3 author\/patch operations/);
    // Explicit anti-pattern list.
    expect(p).toMatch(/Do NOT crystallize/);
    expect(p).toMatch(/environment-dependent failures/);
    expect(p).toMatch(/one-off\/transient errors/);
    // Instruction-only by default.
    expect(p).toMatch(/INSTRUCTION-ONLY/);
    // TASK-991: no marker file. The host fills {{lastCompletedRun}} from the routine's own run
    // history; the prompt names no file and asks for no write.
    expect(p).toContain('Your last completed reflection pass: {{lastCompletedRun}}.');
    expect(p).toContain('"never" means no pass has completed yet');
    // "On or after", never strictly "after": the date is a UTC day and evidence is day-granular,
    // so evidence recorded later on a pass's own day would never be "after" again (TASK-991 review).
    expect(p).toContain('If no such row is dated on or after that date, you are done');
    expect(p).not.toMatch(/dated after that date/);
    // Only conversation-numbered rows short-circuit-count: a pass's own turns are recorded with no
    // conversation ("-"), and "on or after" would let them re-trigger a full pass every day.
    expect(p).toContain('Only rows with a conversation number (such as #1) count here; rows marked "-", which include everything these reflection passes record, do not.');
    expect(p).not.toMatch(/last-run|\.json\b|\.ax\b/);
    expect(p).not.toMatch(/\bwrit(?:e|es|ing|ten)\b/i);
    // Silence token contract: the prompt instructs the turn to end by replying
    // with the REFLECTION_DONE token (the closing sentence carries a trailing
    // period; the routine's silence detection matches the token itself, seeded
    // as silence_token = 'REFLECTION_DONE').
    expect(p).toContain('REFLECTION_DONE');
    expect(p.trim()).toMatch(/REFLECTION_DONE\.?$/);
  });

  it('reflection reads its last completed pass from the routine\'s own run history (TASK-991)', async () => {
    const fire = await makeFireBus(async () => ({ kind: 'complete', messages: [] }));
    const row = await fire.bus.call<unknown, { routineId: string; revision: string }>('routines:create', fire.owner, {
      agentId: fire.agentId, requestId: 'create-reflection',
      definition: { name: 'skill-reflection', promptBody: SKILL_REFLECTION_PROMPT, trigger: { kind: 'interval', every: '24h' }, conversation: 'per-fire', silenceToken: 'REFLECTION_DONE', silenceMaxChars: 4000 },
    });
    type Fire = { status: string; firedAt: string; renderedPrompt: string | null };
    const fireNow = (requestId: string) => fire.bus.call('routines:fire-now', fire.owner, {
      agentId: fire.agentId, routineId: row.routineId, expectedRevision: row.revision, requestId,
    });
    const recentFires = async () => (await fire.bus.call<unknown, { fires: Fire[] }>(
      'routines:recent-fires', fire.owner, { agentId: fire.agentId, routineId: row.routineId },
    )).fires;

    // The first pass: nothing has completed yet, and the host says so.
    await fireNow('fire-1');
    let fires: Fire[] = [];
    await vi.waitFor(async () => {
      fires = await recentFires();
      expect(fires[0]?.status).toBe('silenced');
    }, { timeout: FIRE_RECORDED_TIMEOUT_MS });
    expect(fires[0]?.renderedPrompt).toContain('Your last completed reflection pass: never.');
    expect(fires[0]?.renderedPrompt).not.toContain('{{lastCompletedRun}}');

    // The next pass gets the (UTC) start date of the silenced pass before it.
    await fireNow('fire-2');
    await vi.waitFor(async () => {
      fires = await recentFires();
      expect(fires).toHaveLength(2);
      expect(fires[0]?.status).toBe('silenced');
    }, { timeout: FIRE_RECORDED_TIMEOUT_MS });
    expect(fires[0]?.renderedPrompt).toContain(`Your last completed reflection pass: ${fires[1]?.firedAt.slice(0, 10)}.`);
  });
});
