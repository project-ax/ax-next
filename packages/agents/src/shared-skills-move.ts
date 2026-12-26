import { setTimeout as delay } from 'node:timers/promises';
import {
  createLogger,
  faultLogFields,
  makeAgentContext,
  PluginError,
  type HookBus,
  type Logger,
} from '@ax/core';
import type { Kysely } from 'kysely';
import type { AgentsDatabase } from './migrations.js';
import {
  addToList,
  createMoveStore,
  keepsMoves,
  type MovePair,
  type MoveStore,
  type PlannedPair,
} from './moves/store.js';
import { createSharingStore, isOnlyUsedBy, type SharingStore } from './sharing/store.js';
import { createAgentStore, type AgentStore } from './store.js';
import type { Agent } from './types.js';

// ---------------------------------------------------------------------------
// The one-time move to shared skills, begun at the end of this plugin's start.
//
// @ax/skills moves the skills (`skills:move-to-shared`). A skill brings no
// connector any more, so the ones an agent had only because a skill of its names
// them are added to the agent's own list here.
//
//   1. Work out those (agent, connector) pairs, and save them all together.
//      Nothing has moved yet, and from here on only the saved pairs count: not a
//      later agent, an edited skill, or a draft an agent writes in between.
//   2. Have the skills moved.
//   3. Add the connectors, agent by agent, the way the agent's owner would: not
//      one marked as removed there, not one that asks for a sign-in or a key
//      first, and only after its per-tool settings are copied, so nothing that
//      asked first stops asking. Nor one that came from the owner's own skills
//      when others use the agent by now. A pair is closed in the transaction that
//      adds it, so one that a person removes afterwards stays removed, and
//      deleting a connector closes its pairs, so a new one with its id isn't added.
//   4. Mark the move done, if nothing failed that could work the next time.
//
// It can stop anywhere, and the next try does what is left. A failed try is
// repeated a few times, then left to the next start. One host at a time.
//
// Never throws: a failure is logged and the host starts. Ids and codes only.
//
// The other plugins' hooks are mirrored structurally (Invariant I2).
// ---------------------------------------------------------------------------

const PLUGIN_NAME = '@ax/agents';
const MOVE = 'shared-skills-1';
const EVENT = 'agents_shared_skills_move_';
/** Well below what the host's liveness probe allows: it answers only once every plugin has started. */
const WAIT_MS = 20_000;
const RETRY_MS = 60_000;
const RETRIES = 5;

interface MovingAgent {
  agentId: string;
  ownerUserId: string | null;
  usedByOthers: boolean;
  displayName: string;
  skillIds: string[];
}

interface MoveToSharedInput {
  agents: MovingAgent[];
  planOnly?: boolean;
  signal?: AbortSignal;
}

type Addition = PlannedPair & { onlyFromDraft: boolean };
type LeftOut = MovePair & { reason: string };

interface MoveToSharedOutput {
  connectors: Addition[];
  leftOut: LeftOut[];
  skillsMoved: number;
  skipped: number;
  failed: number;
}

interface ResolvedConnector {
  capabilities: { credentials: Array<{ kind: string }> };
  credentialPlan: Array<{ scope: string }>;
  toolNamespaces: Array<{ toolNamespace: string }>;
}

export interface SharedSkillsMoveDeps {
  bus: HookBus;
  agents: Pick<AgentStore, 'listAll'>;
  owners: Pick<SharingStore, 'listAllOwners'>;
  moves: MoveStore;
  logger: Logger;
}

/** What working out the plan needs. Nothing in it writes. */
type PlanningDeps = Omit<SharedSkillsMoveDeps, 'moves'>;

export interface SharedSkillsMove {
  /** The first try is over, or has taken long enough and goes on by itself. */
  started: Promise<void>;
  /** Stop at the next safe point, and answer once nothing runs any more. */
  stop(): Promise<void>;
}

export function startSharedSkillsMove(
  deps: SharedSkillsMoveDeps,
  { waitMs = WAIT_MS, retryMs = RETRY_MS }: { waitMs?: number; retryMs?: number } = {},
): SharedSkillsMove {
  const { bus, logger } = deps;
  // Without @ax/skills there is nothing to move, and nothing to mark as done.
  if (!bus.hasService('skills:move-to-shared')) {
    return { started: Promise.resolve(), stop: async () => {} };
  }
  const stopping = new AbortController();
  const { signal } = stopping;
  const first = tryMove(deps, signal);
  const over = (async () => {
    let done = await first;
    for (let i = 0; i < RETRIES && !done && !signal.aborted; i++) {
      await pause(retryMs, signal);
      if (!signal.aborted) done = await tryMove(deps, signal);
    }
    if (!done && !signal.aborted) logger.error(`${EVENT}given_up`, { tries: 1 + RETRIES });
  })();

  const firstOver = new AbortController();
  const started = Promise.race([
    first.then(() => firstOver.abort()),
    pause(waitMs, firstOver.signal).then(() => {
      if (!firstOver.signal.aborted) logger.info(`${EVENT}continues`);
    }),
  ]);
  return {
    started,
    stop: async () => {
      stopping.abort();
      await over;
    },
  };
}

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  delay(ms, undefined, { signal, ref: false }).catch(() => {});

/** Whether the move is done, by this try or before it. */
async function tryMove(deps: SharedSkillsMoveDeps, signal: AbortSignal): Promise<boolean> {
  const { moves, logger } = deps;
  let done = false;
  try {
    const alone = await moves.underLock(MOVE, async () => {
      done = await moveOn(deps, signal);
    });
    if (!alone) logger.info(`${EVENT}running_elsewhere`);
  } catch (err) {
    if (!signal.aborted) logger.error(`${EVENT}failed`, { ...faultLogFields(err) });
  }
  return done;
}

/** Do what is left of the move. */
async function moveOn(deps: SharedSkillsMoveDeps, signal: AbortSignal): Promise<boolean> {
  const { bus, moves, logger } = deps;
  const state = await moves.state(MOVE);
  if (state === 'done') return true;

  const { agents, unreadable } = await readAgents(deps);
  if (state === 'new') {
    const plan = await planConnectors(deps, agents);
    logPlan(logger, agents.length, plan);
    await moves.savePlan(MOVE, plan.pairs);
  }
  const skills = await bus.call<MoveToSharedInput, MoveToSharedOutput>(
    'skills:move-to-shared',
    contextFor('system', logger),
    { agents: agents.map((a) => a.facts), signal },
  );
  const connectors = await addConnectors(deps, agents, unreadable, signal);

  // @ax/skills has logged each of its own.
  const failed = skills.failed + connectors.failed;
  const done = failed === 0 && !signal.aborted;
  if (done) await moves.finish(MOVE);
  logger.info(`${EVENT}${done ? 'done' : 'unfinished'}`, {
    agents: agents.length,
    connectorsAdded: connectors.added,
    connectorsLeftOut: connectors.leftOut,
    skillsMoved: skills.skillsMoved,
    skillsSkipped: skills.skipped,
    failed,
  });
  return done;
}

interface ReadAgent {
  agent: Agent;
  facts: MovingAgent;
}

/**
 * Every agent whose row can be read, and who uses it. A read that fails throws:
 * guessing who uses an agent could give it a connector it never had.
 */
async function readAgents({
  agents,
  owners,
  logger,
}: PlanningDeps): Promise<{ agents: ReadAgent[]; unreadable: Set<string> }> {
  const ownersOf = await owners.listAllOwners();
  const unreadable = new Set<string>();
  const all = await agents.listAll((agentId, err) => {
    unreadable.add(agentId);
    logger.warn(`${EVENT}agent_skipped`, { agentId, ...faultLogFields(err) });
  });
  const read = all.map((agent) => {
    const itsOwners = ownersOf.get(agent.id) ?? [];
    return {
      agent,
      facts: {
        agentId: agent.id,
        ownerUserId: agent.ownerType === 'user' ? agent.ownerId : null,
        usedByOthers: !isOnlyUsedBy(agent.ownerId, agent, itsOwners),
        displayName: agent.displayName,
        skillIds: agent.skillAttachments.map((a) => a.skillId),
      },
    };
  });
  return { agents: read, unreadable };
}

/**
 * The connectors to add, before anything moves, and the ones left out with why.
 * Changes nothing.
 */
async function planConnectors(
  { bus, logger }: PlanningDeps,
  agents: readonly ReadAgent[],
): Promise<{ pairs: Addition[]; leftOut: LeftOut[] }> {
  const plan = await bus.call<MoveToSharedInput, MoveToSharedOutput>(
    'skills:move-to-shared',
    contextFor('system', logger),
    { agents: agents.map((a) => a.facts), planOnly: true },
  );
  const agentOf = new Map(agents.map((a) => [a.agent.id, a.agent]));
  // One the agent has already is its own: nothing to do, now or if it is removed.
  const isMissing = (c: MovePair) =>
    agentOf.get(c.agentId)?.connectorAttachments.includes(c.connectorId) === false;
  const isExcluded = (c: MovePair) => agentOf.get(c.agentId)!.connectorExclusions.includes(c.connectorId);
  const missing = plan.connectors.filter(isMissing);
  return {
    pairs: missing.filter((c) => !isExcluded(c)),
    leftOut: [
      ...plan.leftOut.filter(isMissing),
      ...missing.filter(isExcluded).map((c) => ({ ...c, reason: 'excluded' })),
    ],
  };
}

/** Every connector to add, with whether only a draft names it, and every one left out, with why. */
function logPlan(
  logger: Logger,
  agents: number,
  { pairs, leftOut }: { pairs: readonly Addition[]; leftOut: readonly LeftOut[] },
): void {
  for (const { agentId, connectorId, onlyFromDraft } of pairs) {
    logger.info(`${EVENT}planned`, { agentId, connectorId, onlyFromDraft });
  }
  for (const { agentId, connectorId, reason } of leftOut) logLeftOut(logger, { agentId, connectorId }, reason);
  logger.info(`${EVENT}plan`, {
    agents,
    connectors: pairs.length,
    onlyFromDrafts: pairs.filter((p) => p.onlyFromDraft).length,
    leftOut: leftOut.length,
  });
}

const logLeftOut = (logger: Logger, pair: MovePair, reason: string): void =>
  logger.warn(`${EVENT}left_out`, { ...pair, reason });

/** Work off the saved pairs that are still open. */
async function addConnectors(
  deps: SharedSkillsMoveDeps,
  agents: readonly ReadAgent[],
  unreadable: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<{ added: number; leftOut: number; failed: number }> {
  const { moves, logger } = deps;
  const count = { added: 0, leftOut: 0, failed: 0 };
  const failOn = (ids: { agentId: string; connectorId?: string }, err: unknown): void => {
    count.failed += 1;
    logger.error(`${EVENT}failed`, { ...ids, ...faultLogFields(err) });
  };
  const leaveOut = (agentId: string, connectorId: string, reason: string): void => {
    count.leftOut += 1;
    logLeftOut(logger, { agentId, connectorId }, reason);
  };
  const lookUp = connectorReader(deps);

  /** The ones that can be added, with their settings copied. The others are closed, or stay open when that failed. */
  const prepare = async (agentId: string, owner: string, connectorIds: string[]): Promise<string[]> => {
    const ready: string[] = [];
    for (const connectorId of connectorIds) {
      try {
        const connector = await lookUp(owner, connectorId);
        if (typeof connector === 'string') {
          await moves.closePairs(MOVE, agentId, [connectorId]);
          leaveOut(agentId, connectorId, connector);
        } else {
          await copySettings(deps, owner, agentId, connectorId, connector);
          ready.push(connectorId);
        }
      } catch (err) {
        failOn({ agentId, connectorId }, err);
      }
    }
    return ready;
  };

  const ownerOf = new Map(agents.map((a) => [a.agent.id, a.facts.ownerUserId]));
  const byAgent = new Map<string, string[]>();
  for (const { agentId, connectorId } of await moves.openPairs(MOVE)) {
    byAgent.set(agentId, [...(byAgent.get(agentId) ?? []), connectorId]);
  }
  for (const [agentId, connectorIds] of byAgent) {
    if (signal.aborted) break;
    try {
      const owner = ownerOf.get(agentId);
      if (owner === undefined) {
        await moves.closePairs(MOVE, agentId, connectorIds);
        for (const id of connectorIds) leaveOut(agentId, id, unreadable.has(agentId) ? 'agent-corrupt' : 'agent-gone');
        continue;
      }
      const ready = await prepare(agentId, lookedUpAs(owner), connectorIds);
      for (const [connectorId, outcome] of await moves.addConnectors(MOVE, agentId, ready)) {
        if (outcome === 'attached') count.added += 1;
        else if (outcome !== 'present') leaveOut(agentId, connectorId, outcome);
      }
    } catch (err) {
      failOn({ agentId }, err);
    }
  }
  return count;
}

/** Who a connector is looked up as: nobody in particular, for a team's agent. */
const lookedUpAs = (ownerUserId: string | null): string => ownerUserId ?? 'system';

/**
 * Looks a connector up as the agent's owner, once per owner. Answers why it
 * can't be added when that would be the same the next time, and throws when it
 * might not be.
 */
function connectorReader({ bus, logger }: Pick<PlanningDeps, 'bus' | 'logger'>) {
  const read = async (userId: string, connectorId: string): Promise<ResolvedConnector | string> => {
    try {
      const connector = await bus.call<{ userId: string; connectorId: string }, ResolvedConnector>(
        'connectors:resolve',
        contextFor(userId, logger),
        { userId, connectorId },
      );
      // What Add on the Connectors page asks for first. A skill never got an
      // agent past these either: a sign-in or key kept on the agent can't be
      // used until the connector is on its list, and adding it here would wake
      // up an old one. A shared key is for an admin to save, with or without
      // the connector on the agent.
      if (connector.capabilities.credentials.some((c) => c.kind === 'oauth')) return 'needs-sign-in';
      if (connector.credentialPlan.some((c) => c.scope !== 'global')) return 'needs-key';
      return connector;
    } catch (err) {
      const code = err instanceof PluginError ? err.code : undefined;
      if (code === 'not-found' || code === 'no-service') return 'connector-gone';
      if (code === 'corrupt-row') return 'connector-corrupt';
      throw err;
    }
  };
  const known = new Map<string, ReturnType<typeof read>>();
  return (userId: string, connectorId: string): ReturnType<typeof read> => {
    const key = JSON.stringify([userId, connectorId]);
    const answer = known.get(key) ?? read(userId, connectorId);
    known.set(key, answer);
    return answer;
  };
}

/** `onlyIfNotCopied` keeps the settings the agent has, from an earlier try or from a person. */
async function copySettings(
  { bus, logger }: SharedSkillsMoveDeps,
  owner: string,
  agentId: string,
  connectorId: string,
  connector: ResolvedConnector,
): Promise<void> {
  const toolNamespaces = connector.toolNamespaces.map((n) => n.toolNamespace);
  if (toolNamespaces.length === 0 || !bus.hasService('tool-policy:snapshot-connector-for-agent')) return;
  await bus.call('tool-policy:snapshot-connector-for-agent', contextFor(owner, logger), {
    agentId,
    connectorId,
    toolNamespaces,
    onlyIfNotCopied: true,
  });
}

const contextFor = (userId: string, logger: Logger) =>
  makeAgentContext({ sessionId: 'init', agentId: PLUGIN_NAME, userId, logger });

// ---------------------------------------------------------------------------
// Looking at it before it happens
// ---------------------------------------------------------------------------

export type SharedSkillsMovePreview =
  /** An earlier start drew up the plan. What is left of it is the host's to do. */
  | { state: 'planned' | 'done' }
  | {
      state: 'new';
      /** Whether a release that has this move ever started on the database. */
      releaseStarted: boolean;
      agents: AgentPreview[];
      /** Agents whose row can't be read. The move passes them by, and doesn't come back to them. */
      unreadable: string[];
    };

export interface AgentPreview {
  agentId: string;
  displayName: string;
  /** Null for a team's agent. */
  ownerUserId: string | null;
  adds: Array<{ connectorId: string; onlyFromDraft: boolean }>;
  leavesOut: Array<{ connectorId: string; reason: string }>;
}

/**
 * What the move would do to the agents' connectors if it began now, worked out by
 * its own code. It only reads, and works on a database that no release with this
 * move has started on. Give it a read-only transaction all the same.
 *
 * It asks `bus` what the move asks: `skills:move-to-shared` with `planOnly`, and
 * `connectors:resolve`.
 */
export async function previewSharedSkillsMove(
  database: Kysely<unknown>,
  bus: HookBus,
): Promise<SharedSkillsMovePreview> {
  const db = database as Kysely<AgentsDatabase>;
  const releaseStarted = await keepsMoves(db);
  const state = releaseStarted ? await createMoveStore(db).state(MOVE) : 'new';
  if (state !== 'new') return { state };

  const deps: PlanningDeps = {
    bus,
    agents: createAgentStore(db),
    owners: createSharingStore(db),
    // Everything it would log is in the answer.
    logger: createLogger({ reqId: 'preview', writer: () => {} }),
  };
  const { agents, unreadable } = await readAgents(deps);
  const plan = await planConnectors(deps, agents);
  const lookUp = connectorReader(deps);

  const previewOf = async ({ agent, facts }: ReadAgent): Promise<AgentPreview> => {
    const planned = plan.pairs.filter((p) => p.agentId === agent.id);
    const why = new Map<string, string>();
    const ready: string[] = [];
    for (const { connectorId } of planned) {
      const connector = await lookUp(lookedUpAs(facts.ownerUserId), connectorId);
      if (typeof connector === 'string') why.set(connectorId, connector);
      else ready.push(connectorId);
    }
    const lists = { attachments: agent.connectorAttachments, exclusions: agent.connectorExclusions };
    for (const [connectorId, outcome] of addToList(lists, ready).outcomes) {
      if (outcome !== 'attached') why.set(connectorId, outcome);
    }
    return {
      agentId: agent.id,
      displayName: agent.displayName,
      ownerUserId: facts.ownerUserId,
      adds: planned
        .filter((p) => !why.has(p.connectorId))
        .map(({ connectorId, onlyFromDraft }) => ({ connectorId, onlyFromDraft })),
      leavesOut: [
        ...plan.leftOut
          .filter((p) => p.agentId === agent.id)
          .map(({ connectorId, reason }) => ({ connectorId, reason })),
        ...[...why].map(([connectorId, reason]) => ({ connectorId, reason })),
      ],
    };
  };
  const previews: AgentPreview[] = [];
  for (const agent of agents) previews.push(await previewOf(agent));
  return { state: 'new', releaseStarted, agents: previews, unreadable: [...unreadable] };
}
