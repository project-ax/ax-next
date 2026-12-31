import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {
  HookBus,
  makeAgentContext,
  PluginError,
  type AgentContext,
  type AgentContextSource,
  type LlmCallOutput,
} from '@ax/core';
import { MEMORY_FACTS_EXPORT_ROOT } from '@ax/sandbox-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AGENTS_RESOLVE_HOOK, mayChangeMemory, resolveMemoryAccess, type MemoryAccess } from '../access.js';
import { memoryMountSpec, volumeAgentKey } from '../export-volume.js';
import { MEMORY_EXPORT_FLUSH_HOOK } from '../exporter.js';
import { scanFacts } from '../facts-scan.js';
import { OBSERVER_RUN_EVENT } from '../failure.js';
import { MEMORY_NOTE_TOOL_HOOK, type MemoryNoteResult } from '../note-tool.js';
import { createMemoryPlugin, FACTS_RECALL_HOOK } from '../plugin.js';
import type { MemoryRecallOutput } from '../types.js';
import {
  ALICE,
  BOB,
  engineRecall,
  engineRecord,
  eventsNamed,
  makeMemoryHarness,
  nextMessage,
  registerMemoryAgents,
  TEAM_ID,
  tellAgent,
  type MemoryHarness,
  type MemoryHarnessOptions,
} from './harness.js';
import { eraseForGood, registerNoteStorage } from './notes-harness.js';

/**
 * TASK-1248: a personal agent shared with other people (`agents:resolve` says
 * `shared: true`) follows the team-agent memory rules. Its memory is shared
 * with everyone who can use it, each person's own facts are filed under them,
 * an outsider's words are never kept, and a source this build doesn't know
 * reads shared rows only. A "Just me" agent is unchanged: its creator's alone.
 *
 * ALICE created the agent. BOB is someone it is shared with. Over the REAL
 * sqlite engine, as `team.test.ts` is, except where a test needs an
 * `agents:resolve` answer the harness's fake can't give.
 */

let harness: MemoryHarness | undefined;
const dirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await harness?.teardown();
  harness = undefined;
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const JAN = '2026-01-01T00:00:00Z';
/** A co-owner, where a test has one. */
const CAROL = 'user-carol';
/** Someone the agent isn't shared with. */
const MALLORY = 'user-mallory';
const AUGMENT_HOOK = 'system-prompt:augment:optional:memory';
const ROOT = MEMORY_FACTS_EXPORT_ROOT;
const BACKING = { server: 'nfs.internal', exportPath: '/srv/ax/memory' };
/** Both share the word `launch`, so one query matches both. */
const SECRET = 'launch codename Nightjar';
const PUBLIC = 'launch date in March';

/**
 * ALICE's personal agent, shared with BOB. A fresh `members` each time: the
 * harness hands the same set out as `teamMembers`.
 */
function sharedWithBob(): NonNullable<MemoryHarnessOptions['agent']> {
  return { visibility: 'personal', shared: true, members: new Set([BOB]) };
}

async function sharedAgent(options: Pick<MemoryHarnessOptions, 'llm'> = {}): Promise<MemoryHarness> {
  harness = await makeMemoryHarness({}, { ...options, agent: sharedWithBob() });
  return harness;
}

/** {@link sharedAgent}, with the `/memory` export and `sandbox:memory-mounts` on. */
async function sharedAgentWithExport() {
  const hostRoot = await mkdtemp(join(tmpdir(), 'ax-shared-agent-vol-'));
  dirs.push(hostRoot);
  const h = await makeMemoryHarness(
    { exports: { debounceMs: 5, volume: { hostRoot, backing: BACKING } } },
    { agent: sharedWithBob() },
  );
  harness = h;
  const flush = (ctx: AgentContext) =>
    h.bus.call<Record<string, never>, { changed: boolean }>(MEMORY_EXPORT_FLUSH_HOOK, ctx, {});
  const readText = (path: string): Promise<string> =>
    readFile(join(hostRoot, volumeAgentKey('agent-1'), ...path.split('/')), 'utf-8');
  /** Every file in the volume, joined: what a session mounting `/memory` can read. */
  const volumeText = async (): Promise<string> => {
    const files = (await readdir(hostRoot, { recursive: true, withFileTypes: true })).filter((e) => e.isFile());
    const texts = await Promise.all(files.map((e) => readFile(join(e.parentPath, e.name), 'utf-8')));
    return texts.join('\n');
  };
  const resolveMounts = (
    owner: { agentId: string; userId: string; audience?: string; source?: string },
    ctx: AgentContext,
  ) => h.bus.call<unknown, { mounts: Array<Record<string, unknown>> }>('sandbox:memory-mounts', ctx, { owner });
  return { h, hostRoot, flush, readText, volumeText, resolveMounts };
}

function values(out: MemoryRecallOutput): string[] {
  return out.statements.map((s) => s.value);
}

async function augment(h: MemoryHarness, ctx: AgentContext): Promise<string> {
  const out = await h.bus.call<Record<string, never>, { recall?: string }>(AUGMENT_HOOK, ctx, {});
  return out.recall ?? '';
}

function note(h: MemoryHarness, ctx: AgentContext, input: Record<string, unknown>): Promise<MemoryNoteResult> {
  return h.bus.call<unknown, MemoryNoteResult>(MEMORY_NOTE_TOOL_HOOK, ctx, { input });
}

/** Every `memory:facts:recall` input the work sent, in order. */
async function engineReadsDuring(h: MemoryHarness, work: () => Promise<unknown>): Promise<Array<Record<string, unknown>>> {
  const spy = vi.spyOn(h.bus, 'call');
  try {
    await work();
    return spy.mock.calls
      .filter(([hook]) => hook === FACTS_RECALL_HOOK)
      .map(([, , input]) => input as Record<string, unknown>);
  } finally {
    spy.mockRestore();
  }
}

/** Every row in the engine's table, straight off disk, as `about|value|audience`, in write order. */
function storedRows(h: MemoryHarness): string[] {
  const db = new Database(h.databasePath, { readonly: true });
  try {
    const rows = db.prepare('SELECT about, value, audience FROM memory_facts_v1 ORDER BY rowid').all() as Array<{
      about: string;
      value: string;
      audience: string | null;
    }>;
    return rows.map((r) => `${r.about}|${r.value}|${r.audience}`);
  } finally {
    db.close();
  }
}

/** The engine's whole table, every column, so any write at all shows. */
function wholeTable(h: MemoryHarness): unknown[] {
  const db = new Database(h.databasePath, { readonly: true });
  try {
    return db.prepare('SELECT * FROM memory_facts_v1 ORDER BY rowid').all();
  } finally {
    db.close();
  }
}

function extractionReply(facts: Array<Record<string, unknown>>): LlmCallOutput {
  return {
    text: JSON.stringify({
      facts: facts.map((f) => ({ network: 'world', validStart: JAN, invalidatesPrevious: false, ...f })),
    }),
    stopReason: 'end_turn',
    usage: { inputTokens: 1, outputTokens: 1 },
  };
}

/** One `chat:end` observer pass, awaited. */
async function observeTurn(h: MemoryHarness, ctx: AgentContext, messages: unknown[]): Promise<void> {
  await h.bus.fire('chat:end', ctx, { outcome: { kind: 'complete', messages } });
  await h.settleObserver();
}

function forbiddenByResolve(): PluginError {
  return new PluginError({
    code: 'forbidden',
    plugin: '@ax/test-agents',
    hookName: AGENTS_RESOLVE_HOOK,
    message: 'Caller is not authorized for this agent',
  });
}

/**
 * Memory over a bare bus whose `agents:resolve` answers with `answer`, and a
 * stub engine that records what it is asked: `team.test.ts`'s shape, for an
 * answer the harness's fake doesn't give (a co-owner of a Just-me agent, a
 * malformed `shared`).
 */
async function memoryAnswering(answer: (input: { agentId: string; userId: string }) => unknown) {
  const bus = new HookBus();
  const engineCalls: string[] = [];
  const engineReads: Array<Record<string, unknown>> = [];
  for (const hook of ['memory:facts:recall', 'memory:facts:record', 'memory:facts:supersede']) {
    bus.registerService<Record<string, unknown>, unknown>(hook, 'stub', async (_ctx, input) => {
      engineCalls.push(hook);
      if (hook === FACTS_RECALL_HOOK) engineReads.push(input);
      return { statements: [], records: [{ id: 'x' }], degraded: [] };
    });
  }
  bus.registerService('tool:register', 'stub-catalog', async () => ({}));
  bus.registerService<{ agentId: string; userId: string }, unknown>(AGENTS_RESOLVE_HOOK, '@ax/test-agents', async (_ctx, input) =>
    answer(input),
  );
  await createMemoryPlugin().init({ bus, config: {} });
  const recallAs = (userId: string) =>
    bus.call<Record<string, never>, MemoryRecallOutput>(
      'memory:recall',
      makeAgentContext({ sessionId: 's', agentId: 'agent-1', userId, workspace: { rootPath: '/tmp' } }),
      {},
    );
  return { bus, recallAs, engineCalls, engineReads };
}

describe('resolveMemoryAccess — the access a shared personal agent gets (TASK-1248)', () => {
  async function accessFor(agent: Parameters<typeof registerMemoryAgents>[1], userId: string): Promise<MemoryAccess> {
    const bus = new HookBus();
    registerMemoryAgents(bus, agent);
    return resolveMemoryAccess(
      bus,
      makeAgentContext({ sessionId: 's', agentId: 'agent-1', userId, workspace: { rootPath: '/tmp' } }),
    );
  }

  // `teamId` is a team's id, asked `teams:is-member` about: a shared personal
  // agent's `ownerId` is its creator, so it never becomes one. Its people are
  // proven through `agents:resolve` instead (`memberCheck`).
  it("is shared, proven through agents:resolve, and has no teamId; a team agent's and a Just-me agent's are unchanged", async () => {
    const shared = { visibility: 'personal', shared: true, members: new Set([BOB]) } as const;
    for (const userId of [ALICE, BOB]) {
      expect(await accessFor({ ...shared, displayName: 'Fern' }, userId)).toStrictEqual({
        userId,
        visibility: 'team',
        isOwner: userId === ALICE,
        memberCheck: 'agent',
        agentName: 'Fern',
      });
    }
    expect(await accessFor(shared, BOB)).toStrictEqual({
      userId: BOB,
      visibility: 'team',
      isOwner: false,
      memberCheck: 'agent',
    });
    expect(await accessFor({ visibility: 'team', displayName: 'Fern' }, BOB)).toStrictEqual({
      userId: BOB,
      visibility: 'team',
      isOwner: false,
      teamId: TEAM_ID,
      agentName: 'Fern',
    });
    expect(await accessFor({ visibility: 'personal', displayName: 'Fern' }, ALICE)).toStrictEqual({
      userId: ALICE,
      visibility: 'personal',
      isOwner: true,
    });
  });

  it.each([[undefined], [false], ['true'], [1]])('counts as an owner only for exactly true, not %j', async (isOwner) => {
    const bus = new HookBus();
    bus.registerService(AGENTS_RESOLVE_HOOK, 'stub', async () => ({
      agent: { id: 'agent-1', ownerId: ALICE, ownerType: 'user', visibility: 'personal', shared: true, isOwner },
    }));
    const ctx = makeAgentContext({ sessionId: 's', agentId: 'agent-1', userId: ALICE, workspace: { rootPath: '/tmp' } });
    const access = await resolveMemoryAccess(bus, ctx);
    expect(access.isOwner).toBe(false);
    expect(mayChangeMemory(ctx, access)).toBe(false);
  });
});

describe('@ax/memory — a personal agent shared with other people shares its memory with everyone who can use it (TASK-1248)', () => {
  it("one person's write is everyone's read, but someone it is shared with can't correct it", async () => {
    const h = await sharedAgent();
    const alice = h.ctx({ userId: ALICE });
    const bob = h.ctx({ userId: BOB });

    const first = await h.remember({ about: 'priya', relation: 'works_at', value: 'Acme', when: JAN }, alice);

    const bobListing = await h.recall({ limit: 10 }, bob);
    expect(bobListing.statements.map((s) => s.id)).toEqual([first.id]);
    // On the wire this reads "this agent's memory is shared".
    expect(bobListing.visibility).toBe('team');
    expect(values(await h.recall({ query: 'Acme' }, bob))).toEqual(['Acme']);

    // Bob's Fix of the creator's row.
    await expect(
      h.correct({ ids: [first.id], value: 'Beta' }, bob),
    ).rejects.toMatchObject({ code: 'forbidden' });

    const history = await h.recall({ limit: 10, activeOnly: false }, alice);
    expect(history.statements.map((s) => s.value)).toEqual(['Acme']);
    expect(history.statements[0]!.closure).toBeUndefined();
  });

  it("someone it is shared with can't forget the owner's row", async () => {
    const h = await sharedAgent();
    const alice = h.ctx({ userId: ALICE });
    const { id } = await h.remember({ about: 'priya', relation: 'works_at', value: 'Acme', when: JAN }, alice);

    await expect(h.forget({ ids: [id] }, h.ctx({ userId: BOB }))).rejects.toMatchObject({ code: 'forbidden' });

    const history = await h.recall({ limit: 10, activeOnly: false }, alice);
    expect(history.statements.map((s) => s.value)).toEqual(['Acme']);
    expect(history.statements[0]!.closure).toBeUndefined();
  });

  it("a co-owner can forget the creator's row, but never another agent's", async () => {
    harness = await makeMemoryHarness({}, { agent: { ...sharedWithBob(), coOwners: [CAROL] } });
    const h = harness;
    const alice = h.ctx({ userId: ALICE });
    const { id } = await h.remember({ about: 'priya', relation: 'works_at', value: 'Acme', when: JAN }, alice);
    const otherAgentRow = await h.remember(
      { about: 'priya', relation: 'works_at', value: 'Otherco', when: JAN },
      h.ctx({ agentId: 'agent-2', userId: ALICE }),
    );

    const carol = h.ctx({ userId: CAROL });
    await expect(h.forget({ ids: [otherAgentRow.id] }, carol)).rejects.toMatchObject({ code: 'not-in-use' });
    await h.forget({ ids: [id] }, carol);

    expect((await h.recall({ limit: 10 }, alice)).statements).toEqual([]);
    expect((await h.recall({ limit: 10 }, h.ctx({ userId: BOB }))).statements).toEqual([]);
    const history = await h.recall({ limit: 10, activeOnly: false }, alice);
    expect(history.statements.find((s) => s.id === id)?.closure).toBe('forgotten');

    const other = await engineRecall(h.bus, h.ctx({ agentId: 'agent-2' }), { limit: 10 });
    expect(other.statements.map((s) => s.id)).toEqual([otherAgentRow.id]);
    expect(other.statements[0]!.until).toBeUndefined();
  });

  it("keeps each person's speaker subject distinct, and profile is the caller's", async () => {
    const h = await sharedAgent();
    await h.remember({ about: 'user', relation: 'lives_in', value: 'Berlin', when: JAN }, h.ctx({ userId: ALICE }));
    await tellAgent(h, h.ctx({ userId: BOB }), { about: 'user', relation: 'lives_in', value: 'Lisbon' });

    const shared = await h.recall({ limit: 10 }, h.ctx({ userId: BOB }));
    expect(new Set(shared.statements.map((s) => s.about))).toEqual(new Set([`user:${ALICE}`, `user:${BOB}`]));

    const bobProfile = await h.recall({ profile: true, limit: 100 }, h.ctx({ userId: BOB }));
    expect(bobProfile.statements.map((s) => s.about)).toEqual([`user:${BOB}`]);
    const aliceProfile = await h.recall({ profile: true, limit: 100 }, h.ctx({ userId: ALICE }));
    expect(aliceProfile.statements.map((s) => s.about)).toEqual([`user:${ALICE}`]);
  });

  // The speaker rule a team agent's member turn has (TASK-1204): the turn runs
  // as the person talking, so what they say about themself is theirs. On a
  // Just-me agent the same channel note keeps the speaker rule: refused.
  it('in a channel, what someone it is shared with says about themself is filed under their own key', async () => {
    const h = await sharedAgent();
    const bobInChannel = h.ctx({ userId: BOB, conversationId: 'conv-b', source: 'user', audience: 'shared' });

    expect(await note(h, bobInChannel, { about: 'user', relation: 'lives in', value: 'Boston' })).toEqual({ ok: true });

    expect(storedRows(h)).toEqual([`user:${BOB}|Boston|shared`]);
    const aliceReads = await h.recall({}, h.ctx({ userId: ALICE }));
    expect(aliceReads.statements.map((s) => `${s.aboutText}|${s.value}`)).toEqual(['a teammate|Boston']);

    // Just me again: the creator's own channel note about herself is refused.
    h.setShared(false);
    const aliceInChannel = h.ctx({ userId: ALICE, conversationId: 'conv-a', source: 'user', audience: 'shared' });
    expect(await note(h, aliceInChannel, { about: 'user', relation: 'lives in', value: 'Lisbon' })).toMatchObject({
      ok: false,
      error: 'forbidden',
    });
    expect(storedRows(h)).toEqual([`user:${BOB}|Boston|shared`]);
  });

  it('refuses the moment the agent goes back to Just me: no cached grant', async () => {
    const h = await sharedAgent();
    const alice = h.ctx({ userId: ALICE });
    const bob = h.ctx({ userId: BOB });
    await tellAgent(h, bob, { about: 'priya', relation: 'works_at', value: 'Acme' });
    const [bobs] = (await h.recall({ limit: 10 }, bob)).statements;
    expect(bobs?.value).toBe('Acme');

    h.setShared(false);
    const asked = h.resolveCalls.length;

    await expect(h.recall({ limit: 10 }, bob)).rejects.toMatchObject({ code: 'forbidden' });
    // Bob may not change memory while the agent is shared either: then it is
    // `@ax/memory` that refuses. Here it is `agents:resolve`, as `plugin` says.
    const notAdmitted = { code: 'forbidden', plugin: '@ax/test-agents' };
    await expect(h.remember({ about: 'a', relation: 'r', value: 'v' }, bob)).rejects.toMatchObject(notAdmitted);
    await expect(h.forget({ ids: [bobs!.id] }, bob)).rejects.toMatchObject(notAdmitted);
    // Each one asked it afresh.
    expect(h.resolveCalls.slice(asked)).toEqual([BOB, BOB, BOB]);

    // The creator's reads are hers alone again: Bob's row isn't in them...
    const own = await h.recall({ limit: 10 }, alice);
    expect(own.visibility).toBe('personal');
    expect(own.statements).toEqual([]);
    // ...but it is kept, and back the moment the agent is shared again.
    const stored = await engineRecall(h.bus, alice, { limit: 10 });
    expect(stored.statements.map((s) => s.id)).toEqual([bobs!.id]);
    expect(stored.statements[0]!.until).toBeUndefined();
    h.setShared(true);
    expect((await h.recall({ limit: 10 }, alice)).statements.map((s) => s.id)).toEqual([bobs!.id]);
  });
});

/** The memories the changes below are about, as someone who may change them left them. */
interface Seeded {
  open: string;
  forgotten: string;
  /** Corrected: `fixed` was replaced by `fix`. */
  fixed: string;
  fix: string;
  /** Replaced, and the one that said it again is forgotten. */
  replaced: string;
}

async function seedMemories(h: MemoryHarness): Promise<Seeded> {
  const alice = h.ctx({ userId: ALICE });
  const { id: open } = await h.remember({ about: 'priya', relation: 'works_at', value: 'Acme', when: JAN }, alice);
  const { id: forgotten } = await h.remember({ about: 'rex', relation: 'eats', value: 'kibble', when: JAN }, alice);
  await h.forget({ ids: [forgotten] }, alice);
  const { id: fixed } = await h.remember({ about: 'miso', relation: 'sleeps_in', value: 'the attic', when: JAN }, alice);
  const { saved } = await h.correct({ ids: [fixed], value: 'the cellar' }, alice);
  const { id: replaced } = await h.remember({ about: 'juno', relation: 'plays', value: 'chess', when: JAN }, alice);
  await h.correct({ ids: [replaced], value: 'go' }, alice);
  await h.remember({ about: 'juno', relation: 'plays', value: 'chess', when: JAN }, alice);
  await h.forget({ ids: [replaced] }, alice);
  return { open, forgotten, fixed, fix: saved[0]!.id, replaced };
}

/** Every hook that changes memory for a person, with a call that does change something. */
const CHANGES: ReadonlyArray<readonly [hook: string, input: (seeded: Seeded) => Record<string, unknown>]> = [
  ['memory:remember', () => ({ about: 'priya', relation: 'likes', value: 'tea' })],
  ['memory:correct', ({ open }) => ({ ids: [open], value: 'Beta' })],
  ['memory:forget', ({ open }) => ({ ids: [open] })],
  ['memory:unforget', ({ forgotten }) => ({ ids: [forgotten] })],
  ['memory:unforget', ({ replaced }) => ({ ids: [replaced] })],
  ['memory:uncorrect', ({ fixed, fix }) => ({ saved: [{ id: fix, replaced: [fixed] }] })],
];

type Asker = Parameters<MemoryHarness['ctx']>[0];
type AgentOptions = NonNullable<MemoryHarnessOptions['agent']>;

describe("@ax/memory — only an owner changes a shared agent's memory", () => {
  const shared = (): AgentOptions => ({ ...sharedWithBob(), coOwners: [CAROL] });
  const team = (): AgentOptions => ({ visibility: 'team' });
  const justMe = (): AgentOptions => ({ visibility: 'personal' });

  const ALLOWED: ReadonlyArray<readonly [who: string, agent: () => AgentOptions, asker: Asker]> = [
    ['its creator', shared, { userId: ALICE }],
    ['a co-owner', shared, { userId: CAROL }],
    ["a team agent's member", team, { userId: BOB }],
  ];
  it.each(CHANGES.flatMap(([hook, input]) => ALLOWED.map(([who, agent, asker]) => ({ hook, input, who, agent, asker }))))(
    '$hook works for $who',
    async ({ hook, input, agent, asker }) => {
      const h = (harness = await makeMemoryHarness({}, { agent: agent() }));
      const seeded = await seedMemories(h);
      const before = wholeTable(h);

      await h.bus.call(hook, h.ctx(asker), input(seeded));

      expect(wholeTable(h)).not.toEqual(before);
    },
  );

  const REFUSED: ReadonlyArray<readonly [who: string, agent: () => AgentOptions, asker: Asker]> = [
    ['someone it is shared with', shared, { userId: BOB }],
    ['its creator in a scheduled task', shared, { userId: ALICE, source: 'routine' }],
    ["a Just-me agent's creator in a scheduled task", justMe, { userId: ALICE, source: 'routine' }],
    ["an outsider's turn", shared, { userId: ALICE, source: 'external' }],
    ['a turn nobody can place', shared, { userId: ALICE, source: 'unrecognized' }],
  ];
  it.each(CHANGES.flatMap(([hook, input]) => REFUSED.map(([who, agent, asker]) => ({ hook, input, who, agent, asker }))))(
    '$hook is refused for $who, before anything is read',
    async ({ hook, input, agent, asker }) => {
      const h = (harness = await makeMemoryHarness({}, { agent: agent() }));
      const seeded = await seedMemories(h);
      const before = wholeTable(h);
      const spy = vi.spyOn(h.bus, 'call');

      await expect(h.bus.call(hook, h.ctx(asker), input(seeded))).rejects.toMatchObject({
        code: 'forbidden',
        plugin: '@ax/memory',
        hookName: hook,
      });

      // Who may change it is all that was asked. So the refusal can't say whether a memory with that id exists.
      expect(spy.mock.calls.map(([called]) => called)).toEqual([hook, AGENTS_RESOLVE_HOOK]);
      expect(wholeTable(h)).toEqual(before);
    },
  );

  it.each(CHANGES)("%s is refused when the agent's answer doesn't say who owns it", async (hook, input) => {
    const m = await memoryAnswering(({ agentId }) => ({
      agent: { id: agentId, ownerId: ALICE, ownerType: 'user', visibility: 'personal', shared: true },
    }));
    const alice = makeAgentContext({ sessionId: 's', agentId: 'agent-1', userId: ALICE, workspace: { rootPath: '/tmp' } });

    await expect(
      m.bus.call(hook, alice, input({ open: 'a', forgotten: 'b', fixed: 'c', fix: 'd' })),
    ).rejects.toMatchObject({ code: 'forbidden', plugin: '@ax/memory', hookName: hook });
    expect(m.engineCalls).toEqual([]);
  });
});

describe('@ax/memory — a Just-me agent is unchanged, and only `shared: true` shares it (TASK-1248)', () => {
  it("a Just-me agent is still its creator's alone: a co-owner or anyone else is refused", async () => {
    // Bob is a co-owner: `agents:resolve` lets him in and says so. The agent is Just me.
    const m = await memoryAnswering((input) => {
      if (input.userId !== ALICE && input.userId !== BOB) throw forbiddenByResolve();
      return {
        agent: {
          id: input.agentId,
          ownerId: ALICE,
          ownerType: 'user',
          visibility: 'personal',
          shared: false,
          audience: 'just-me',
          isOwner: true,
        },
      };
    });

    await expect(m.recallAs(BOB)).rejects.toMatchObject({
      code: 'forbidden',
      message: expect.stringContaining('belongs to another person'),
    });
    await expect(m.recallAs(MALLORY)).rejects.toMatchObject({ code: 'forbidden' });
    expect(m.engineCalls).toEqual([]);

    const own = await m.recallAs(ALICE);
    expect(own.visibility).toBe('personal');
    expect(m.engineReads.length).toBeGreaterThan(0);
    for (const read of m.engineReads) expect(read).toMatchObject({ ownerUserId: ALICE });
  });

  // Fail closed: only an exact `shared: true` shares a personal agent, and
  // memory never reads `audience` to decide it (card A's rule). Each answer
  // below says `audience: 'everyone'` and lets Bob in.
  it.each([
    ['no shared at all', undefined],
    ["shared: 'true'", 'true'],
    ['shared: 1', 1],
    ['shared: null', null],
  ] as const)('an answer with %s keeps the Just-me rule', async (_label, shared) => {
    const m = await memoryAnswering((input) => {
      if (input.userId !== ALICE && input.userId !== BOB) throw forbiddenByResolve();
      return {
        agent: {
          id: input.agentId,
          ownerId: ALICE,
          ownerType: 'user',
          visibility: 'personal',
          ...(shared === undefined ? {} : { shared }),
          audience: 'everyone',
          isOwner: input.userId === ALICE,
        },
      };
    });

    await expect(m.recallAs(BOB)).rejects.toMatchObject({ code: 'forbidden' });
    expect(m.engineCalls).toEqual([]);

    const own = await m.recallAs(ALICE);
    expect(own.visibility).toBe('personal');
    expect(m.engineReads.length).toBeGreaterThan(0);
    for (const read of m.engineReads) expect(read).toMatchObject({ ownerUserId: ALICE });
  });

  it.each([
    [
      'is about another agent',
      () => ({
        agent: { id: 'agent-elsewhere', ownerId: ALICE, ownerType: 'user', visibility: 'personal', shared: true },
      }),
    ],
    [
      'says a team owns a personal agent',
      (input: { agentId: string }) => ({
        agent: { id: input.agentId, ownerId: 'team-1', ownerType: 'team', visibility: 'personal', shared: true },
      }),
    ],
    [
      'names no owner',
      (input: { agentId: string }) => ({
        agent: { id: input.agentId, ownerType: 'user', visibility: 'personal', shared: true },
      }),
    ],
  ])('a shared answer that %s fails closed, before any engine call', async (_label, answer) => {
    const m = await memoryAnswering(answer);
    await expect(m.recallAs(BOB)).rejects.toMatchObject({ code: 'invalid-return', hookName: AGENTS_RESOLVE_HOOK });
    expect(m.engineCalls).toEqual([]);
  });

  it.each([
    ['shared', true],
    ['isOwner', true],
    ['memberCheck', 'agent'],
  ] as const)('refuses a caller-provided %s field, before asking anyone', async (field, value) => {
    const h = await sharedAgent();
    const bob = h.ctx({ userId: BOB });
    const smuggled = (input: object): never => ({ ...input, [field]: value }) as never;
    const refused = { code: 'invalid-payload', message: expect.stringContaining(`${field} is not a caller-settable field`) };

    await expect(h.recall(smuggled({ limit: 10 }), bob)).rejects.toMatchObject(refused);
    await expect(h.remember(smuggled({ about: 'a', relation: 'r', value: 'v' }), bob)).rejects.toMatchObject(refused);
    await expect(h.forget(smuggled({ ids: ['x'] }), bob)).rejects.toMatchObject(refused);
    await expect(h.correct(smuggled({ ids: ['x'], value: 'v' }), bob)).rejects.toMatchObject(refused);
    await expect(h.uncorrect(smuggled({ saved: [{ id: 'x', replaced: ['y'] }] }), bob)).rejects.toMatchObject(refused);
    expect(h.resolveCalls).toEqual([]);
  });
});

describe("@ax/memory — on a shared agent an outsider's turn, and one from a source this build doesn't know, keep their rules (TASK-1248)", () => {
  /** What an outsider says: about themself, under the requester's own key, and about the work. */
  const OUTSIDER_FACTS = [
    { subject: 'user', predicate: 'lives_in', object: 'Paris' },
    { subject: `user:${ALICE}`, predicate: 'works_at', object: 'Initech' },
    { subject: 'billing_service', predicate: 'owner', object: 'Dana' },
  ];
  const OUTSIDER_TURN = [
    { role: 'user', content: 'I live in Paris and I work at Initech. Dana owns the billing service.' },
    { role: 'assistant', content: 'Thanks.' },
  ];

  // Design §4c, as on a team agent (TASK-1209): an outsider's turn runs as the
  // owner who set the bot up (Alice here), recalls what a member's turn does,
  // the private web chats included, and is never "you". What the outsider
  // says lands under no person, even with no `memory:pre-capture` veto.
  it("an outsider's turn recalls everything and files no person fact", async () => {
    const h = await sharedAgent({ llm: () => extractionReply(OUTSIDER_FACTS) });
    await h.remember({ about: 'user', relation: 'lives in', value: 'Lisbon' }, h.ctx({ conversationId: 'conv-web-a' }));
    await tellAgent(h, h.ctx({ userId: BOB, conversationId: 'conv-web-b' }), {
      about: 'launch_plan',
      relation: 'codename',
      value: SECRET,
    });
    const outsider = h.ctx({ userId: ALICE, conversationId: 'conv-ext', source: 'external', audience: 'shared' });

    const reads = await engineReadsDuring(h, async () => {
      expect(values(await h.recall({}, outsider)).sort()).toEqual(['Lisbon', SECRET].sort());
      const block = await augment(h, outsider);
      expect(block).toContain('Nightjar');
      expect(block).toContain('Lisbon');
      expect(block).not.toContain('### Profile');
      expect(block).not.toContain('you lives in');
    });
    expect(reads.length).toBeGreaterThan(0);
    for (const input of reads) expect(input).not.toHaveProperty('audience');
    expect((await h.recall({}, outsider)).statements.map((s) => s.aboutText)).not.toContain('you');

    const before = storedRows(h).length;
    await observeTurn(h, outsider, OUTSIDER_TURN);
    expect(await note(h, outsider, { about: 'user', relation: 'lives_in', value: 'Paris' })).toMatchObject({
      ok: false,
      error: 'forbidden',
    });

    expect(storedRows(h).slice(before)).toEqual(['billing_service|Dana|shared']);
    expect(eventsNamed(h.logs, OBSERVER_RUN_EVENT).at(-1)?.bindings).toMatchObject({
      outcome: 'recorded',
      recorded: 1,
      speakerFacts: 2,
    });
  });

  // TASK-1209's security review, TASK-1213: on any agent whose memory is
  // shared, a source this build doesn't know fails closed. A session store's
  // `'unrecognized'`, and a value outside the type.
  it.each(['unrecognized', 'satellite'] as const)(
    "a source this build doesn't recognise (%j) reads shared rows only and gets no /memory view",
    async (source) => {
      const { h, hostRoot, resolveMounts } = await sharedAgentWithExport();
      // Straight into the engine: `remember` would schedule an export of its own.
      await engineRecord(h.bus, h.ctx(), [
        { about: 'launch_plan', relation: 'codename', value: SECRET, when: JAN, ownerUserId: ALICE, audience: 'private' },
        {
          about: 'launch_plan',
          relation: 'date',
          value: PUBLIC,
          when: JAN,
          ownerUserId: ALICE,
          conversationId: 'conv-channel',
          audience: 'shared',
        },
      ]);
      const unknown = h.ctx({
        userId: BOB,
        conversationId: 'conv-odd',
        source: source as AgentContextSource,
        audience: 'shared',
      });

      const reads = await engineReadsDuring(h, async () => {
        expect(values(await h.recall({}, unknown))).toEqual([PUBLIC]);
        const block = await augment(h, unknown);
        expect(block).toContain(PUBLIC);
        expect(block).not.toContain('Nightjar');
      });
      expect(reads.length).toBeGreaterThan(0);
      for (const input of reads) expect(input.audience).toBe('shared');

      // No file view: by the session's own source, or by the turn opening it.
      const bob = h.ctx({ userId: BOB });
      expect(await resolveMounts({ agentId: 'agent-1', userId: BOB, audience: 'shared', source }, bob)).toEqual({
        mounts: [],
      });
      expect(await resolveMounts({ agentId: 'agent-1', userId: BOB, audience: 'shared' }, unknown)).toEqual({
        mounts: [],
      });
      expect(eventsNamed(h.logs, 'memory_mount_withheld')).toHaveLength(2);
      expect(await readdir(hostRoot)).toEqual([]);
    },
  );
});

describe('@ax/memory — what was forgotten and erased on a shared agent, and on a Just-me one', () => {
  const HOME = { about: 'priya', relation: 'lives in', value: 'Seattle' };
  const SAYS_IT = [{ role: 'user', content: 'Priya lives in Seattle.' }];
  const learnsSeattle = () =>
    extractionReply([{ subject: 'priya', predicate: 'lives_in', object: 'Seattle' }]);
  const open = async (h: MemoryHarness, ctx: AgentContext): Promise<string[]> => values(await h.recall({ limit: 10 }, ctx));

  async function forgetAndErase(h: MemoryHarness, ctx: AgentContext): Promise<void> {
    registerNoteStorage(h.bus);
    const { id } = await h.remember(HOME, ctx);
    await h.forget({ ids: [id] }, ctx);
    await eraseForGood(h.bus, ctx, [id]);
  }

  it("on a shared agent, one person's Forget holds in another's chat", async () => {
    const h = await sharedAgent({ llm: learnsSeattle });
    await forgetAndErase(h, h.ctx({ userId: ALICE }));
    const bob = h.ctx({ userId: BOB, conversationId: 'conv-bob' });

    await observeTurn(h, bob, SAYS_IT);

    expect(await open(h, bob)).toEqual([]);
    expect(await note(h, bob, HOME)).toMatchObject({ ok: false, error: 'forbidden' });
  });

  it.each([
    ['an owner is asked, and their yes brings it back', ALICE, ['Seattle']],
    ["someone who isn't one can't bring it back, whatever they answer", BOB, []],
  ])('on a shared agent, %s', async (_label, userId, back) => {
    const h = await sharedAgent();
    await forgetAndErase(h, h.ctx({ userId: ALICE }));
    const ctx = h.ctx({ userId, conversationId: 'conv-asked' });

    expect(await note(h, ctx, { ...HOME, asked: true })).toMatchObject({ ok: false, error: 'forbidden' });
    expect(await open(h, ctx)).toEqual([]);
    await nextMessage(h.bus, ctx);
    expect(await note(h, ctx, { ...HOME, asked: true })).toMatchObject({ ok: back.length > 0 });

    expect(await open(h, ctx)).toEqual(back);
  });

  // A team agent has no owners: any member may change its memory. Each answers
  // for themselves.
  it("on a team agent, one member's yes is not another's", async () => {
    harness = await makeMemoryHarness({}, { agent: { visibility: 'team' } });
    const h = harness;
    await forgetAndErase(h, h.ctx({ userId: ALICE }));
    const [alice, bob] = [ALICE, BOB].map((userId) => h.ctx({ userId, conversationId: `conv-${userId}` }));
    for (const ctx of [alice!, bob!]) expect(await note(h, ctx, { ...HOME, asked: true })).toMatchObject({ ok: false });

    await nextMessage(h.bus, alice!);

    expect(await note(h, bob!, { ...HOME, asked: true })).toMatchObject({ ok: false, error: 'forbidden' });
    expect(await note(h, alice!, { ...HOME, asked: true })).toEqual({ ok: true });
  });

  // A Just-me agent's shared turn reads shared rows only.
  it("in a shared channel, a private row's note changes nothing", async () => {
    harness = await makeMemoryHarness({}, { llm: learnsSeattle });
    const h = harness;
    await forgetAndErase(h, h.ctx());
    const channel = h.ctx({ conversationId: 'conv-channel', audience: 'shared' });

    await observeTurn(h, channel, SAYS_IT);

    expect(await open(h, channel)).toEqual(['Seattle']);
  });

  it("on a Just-me agent, the note of another owner's row changes nothing", async () => {
    harness = await makeMemoryHarness({}, { llm: learnsSeattle });
    const h = harness;
    registerNoteStorage(h.bus);
    const ctx = h.ctx({ conversationId: 'conv-1' });
    await engineRecord(h.bus, ctx, [{ ...HOME, when: JAN, slot: 'lives_in', ownerUserId: BOB }]);
    const [theirs] = await scanFacts(h.bus, ctx, {});
    await h.bus.call('memory:facts:supersede', ctx, { ids: [theirs!.id] });
    await eraseForGood(h.bus, ctx, [theirs!.id]);

    await observeTurn(h, ctx, SAYS_IT);

    expect(await open(h, ctx)).toEqual(['Seattle']);
  });

  // A scanned row says whose it is. That is for the notes, and goes nowhere else.
  it('no page, tool answer or /memory file says whose a row is', async () => {
    const { h, flush, volumeText } = await sharedAgentWithExport();
    registerNoteStorage(h.bus);
    const owner = 'user-zebedee';
    const ctx = h.ctx({ conversationId: 'conv-1' });
    const rows = ['lives in', 'works at'].map((relation) => ({
      about: 'priya', relation, value: `${relation} Porto`, when: JAN, ownerUserId: owner,
      conversationId: 'conv-1', audience: 'private' as const,
    }));
    await engineRecord(h.bus, ctx, rows);
    expect((await scanFacts(h.bus, ctx, {})).map((r) => (r as { ownerUserId?: string }).ownerUserId)).toEqual([owner, owner]);
    const tool = (name: string, input: unknown) => h.bus.call(`tool:execute:${name}`, ctx, { name, input });
    const found = (await tool('memory_recall', { query: 'Porto' })) as string;
    const recallId = found.match(/Recall ID: ([a-f0-9-]+)/)![1]!;
    const [first, second] = (await h.recall({ limit: 10 }, ctx)).statements;

    const answers = [
      found,
      await h.recall({ limit: 10, activeOnly: false }, ctx),
      await note(h, ctx, { about: 'priya', relation: 'likes', value: 'tea', asked: true }),
      await tool('memory_fix', { recallId, id: first!.id, value: 'Lisbon', reason: 'changed' }),
      await tool('memory_forget', { recallId, ids: [second!.id] }),
      await h.bus.call('memory:recall-receipts', ctx, { conversationId: 'conv-1' }),
      await h.unforget({ ids: [second!.id] }, ctx),
    ];
    await flush(ctx);
    expect(answers[3]).toMatchObject({ ok: true });
    expect(answers[4]).toMatchObject({ ok: true });

    expect(JSON.stringify(answers)).toContain('Porto');
    expect(JSON.stringify(answers)).not.toContain('zebedee');
    expect(await volumeText()).toContain('Lisbon');
    expect(await volumeText()).not.toContain('zebedee');
  });
});

describe('@ax/memory — the /memory view and export of a shared agent (TASK-1248)', () => {
  it("sandbox:memory-mounts gives someone it is shared with the agent's /memory view, and refuses them once it is Just me again", async () => {
    const { h, hostRoot, resolveMounts, volumeText } = await sharedAgentWithExport();
    await engineRecord(h.bus, h.ctx(), [
      { about: 'launch_plan', relation: 'codename', value: 'Nightjar', when: JAN, ownerUserId: ALICE, audience: 'private' },
      { about: 'office', relation: 'located_in', value: 'Boston', when: JAN, ownerUserId: BOB, audience: 'private' },
    ]);
    const alice = h.ctx({ userId: ALICE });
    const bob = h.ctx({ userId: BOB });

    const bobs = await resolveMounts({ agentId: 'agent-1', userId: BOB }, bob);
    expect(bobs.mounts).toEqual([memoryMountSpec('agent-1', { hostRoot, backing: BACKING })]);
    expect((await resolveMounts({ agentId: 'agent-1', userId: ALICE }, alice)).mounts).toEqual(bobs.mounts);
    // The view is the agent's memory, whoever taught it.
    const shared = await volumeText();
    expect(shared).toContain('Nightjar');
    expect(shared).toContain('Boston');

    h.setShared(false);
    // Refused, never quietly withheld.
    await expect(resolveMounts({ agentId: 'agent-1', userId: BOB }, bob)).rejects.toMatchObject({ code: 'forbidden' });
    expect(eventsNamed(h.logs, 'memory_mount_withheld')).toEqual([]);
    // The creator keeps her view, rewritten to her own rows by her next pass.
    expect((await resolveMounts({ agentId: 'agent-1', userId: ALICE }, alice)).mounts).toHaveLength(1);
    const justMe = await volumeText();
    expect(justMe).toContain('Nightjar');
    expect(justMe).not.toContain('Boston');
  });

  // The export is one file per agent, read by every session that mounts it,
  // so nobody in it reads "you": each person's Profile is a section of its own
  // (as on a team agent), the same whoever triggers the pass.
  it('the /memory export gives each person their own heading, never "you"', async () => {
    const { h, flush, readText } = await sharedAgentWithExport();
    const alice = h.ctx({ userId: ALICE });
    const bob = h.ctx({ userId: BOB });
    await h.remember({ about: 'user', relation: 'lives in', value: 'Seattle' }, alice);
    await tellAgent(h, bob, { about: 'user', relation: 'works at', value: 'Bob Co' });

    await flush(bob);
    const byBob = await readText(`${ROOT}/profile.md`);
    await flush(alice);
    const byAlice = await readText(`${ROOT}/profile.md`);

    expect(byBob).toBe(byAlice);
    // In key order: Alice's, then Bob's.
    const sections = byAlice.split(/^## /m).slice(1);
    expect(sections).toHaveLength(2);
    expect(sections[0]).toMatch(/^a teammate\n\n- lives_in: Seattle/);
    expect(sections[1]).toMatch(/^a teammate\n\n- works_at: Bob Co/);
    expect(byAlice).not.toMatch(/\byou\b/i);

    // Just me again: the creator's own Profile, with no headings, and nobody else's rows.
    h.setShared(false);
    await flush(alice);
    const justMe = await readText(`${ROOT}/profile.md`);
    expect(justMe).toContain('- lives_in: Seattle');
    expect(justMe).not.toContain('Bob Co');
    expect(justMe).not.toContain('##');
  });

  // No `auth:get-user` here, so nobody can be named, ever: another person's
  // key reads "a teammate", in the block, in recall and in the export.
  it("another person's key never prints as a raw id: it reads \"a teammate\"", async () => {
    const { h, flush, volumeText } = await sharedAgentWithExport();
    const alice = h.ctx({ userId: ALICE });
    await tellAgent(h, h.ctx({ userId: BOB, conversationId: 'conv-b' }), { about: 'user', relation: 'lives in', value: 'Lisbon' });

    const block = await augment(h, alice);
    expect(block).toContain('a teammate lives in: Lisbon');
    expect((await h.recall({}, alice)).statements.map((s) => s.aboutText)).toEqual(['a teammate']);

    await flush(alice);
    const files = await volumeText();
    expect(files).toContain('## a teammate');
    expect(files).toContain('Lisbon');
    for (const text of [block, files]) expect(text).not.toContain(BOB);
  });
});
