import { faultLogFields, makeAgentContext, PluginError, type HookBus, type Logger } from '@ax/core';
import type { SharingStore } from './sharing/store.js';
import type { AgentStore } from './store.js';
import type { Agent } from './types.js';

// ---------------------------------------------------------------------------
// The one-time move to shared skills, run at the end of this plugin's start.
//
// @ax/skills moves the skills (`skills:move-to-shared`) and answers with the
// connectors each agent had only because a skill of its names them. A skill
// brings none any more, so those are added to the agent's own list here, the way
// its owner would add them: not one marked as removed there, not one its owner
// couldn't add today, and with its per-tool settings copied, so nothing that
// asked first stops asking.
//
// One host at a time, and once: the lock and the marker are `store.runMove`'s.
// The marker is written last, and only when nothing failed that could work the
// next time. Until then every start does it again, which adds nothing twice and
// brings back nothing a person removed in between.
//
// Never throws: a failure is logged and the host starts. Ids and codes only.
//
// The other plugins' hooks are mirrored structurally (Invariant I2).
// ---------------------------------------------------------------------------

const PLUGIN_NAME = '@ax/agents';
const MOVE = 'shared-skills-1';
const EVENT = 'agents_shared_skills_move_';

interface MoveToSharedInput {
  agents: Array<{
    agentId: string;
    ownerUserId: string | null;
    usedByOthers: boolean;
    displayName: string;
    skillIds: string[];
  }>;
}

interface MoveToSharedOutput {
  connectors: Array<{ agentId: string; connectorId: string }>;
  skillsMoved: number;
  skipped: number;
  failed: number;
}

interface ResolvedConnector {
  capabilities: { credentials: Array<{ kind: string }> };
  credentialPlan: Array<{ scope: string; ref: string }>;
  toolNamespaces: Array<{ toolNamespace: string }>;
}

export interface SharedSkillsMoveDeps {
  bus: HookBus;
  store: Pick<AgentStore, 'listAll' | 'runMove' | 'attachConnectorInMove'>;
  listOwners: SharingStore['listOwners'];
  logger: Logger;
}

/** `ran`: this start finished the move and marked it done. */
export async function runSharedSkillsMove(
  deps: SharedSkillsMoveDeps,
): Promise<{ ran: boolean; connectorsAdded: number }> {
  const { bus, store, logger } = deps;
  let connectorsAdded = 0;
  // Without @ax/skills there is nothing to move, and nothing to mark as done.
  if (!bus.hasService('skills:move-to-shared')) return { ran: false, connectorsAdded };
  try {
    const outcome = await store.runMove(MOVE, async () => {
      const moved = await moveOnce(deps);
      connectorsAdded = moved.connectorsAdded;
      return moved.failed === 0;
    });
    if (outcome === 'running-elsewhere') logger.info(`${EVENT}running_elsewhere`);
    return { ran: outcome === 'finished', connectorsAdded };
  } catch (err) {
    logger.error(`${EVENT}failed`, { ...faultLogFields(err) });
    return { ran: false, connectorsAdded };
  }
}

async function moveOnce(deps: SharedSkillsMoveDeps): Promise<{ connectorsAdded: number; failed: number }> {
  const { bus, store, logger } = deps;
  let connectorsAdded = 0;
  let connectorsSkipped = 0;
  let failed = 0;
  const fail = (ids: Record<string, string>, err: unknown): void => {
    failed += 1;
    logger.error(`${EVENT}failed`, { ...ids, ...faultLogFields(err) });
  };

  const agents = await store.listAll();
  const facts: MoveToSharedInput['agents'] = [];
  for (const agent of agents) {
    // Unsure counts as yes: then nothing of one person's reaches the others.
    let usedByOthers = true;
    try {
      usedByOthers = await isUsedByOthers(agent, deps.listOwners);
    } catch (err) {
      fail({ agentId: agent.id }, err);
    }
    facts.push({
      agentId: agent.id,
      ownerUserId: agent.ownerType === 'user' ? agent.ownerId : null,
      usedByOthers,
      displayName: agent.displayName,
      skillIds: agent.skillAttachments.map((a) => a.skillId),
    });
  }

  const moved = await bus.call<MoveToSharedInput, MoveToSharedOutput>(
    'skills:move-to-shared',
    contextFor('system', logger),
    { agents: facts },
  );
  // @ax/skills has logged each of these.
  failed += moved.failed;

  const owners = new Map(facts.map((a) => [a.agentId, a.ownerUserId]));
  for (const { agentId, connectorId } of moved.connectors) {
    const ids = { agentId, connectorId };
    try {
      const outcome = await addConnector(deps, agentId, owners.get(agentId) ?? 'system', connectorId);
      if (outcome === 'attached') connectorsAdded += 1;
      else if (outcome !== 'present') {
        connectorsSkipped += 1;
        logger.warn(`${EVENT}skipped`, { ...ids, reason: outcome });
      }
    } catch (err) {
      fail(ids, err);
    }
  }
  logger.info(`${EVENT}done`, {
    agents: agents.length,
    connectorsAdded,
    connectorsSkipped,
    skillsMoved: moved.skillsMoved,
    skillsSkipped: moved.skipped,
    failed,
  });
  return { connectorsAdded, failed };
}

async function isUsedByOthers(agent: Agent, listOwners: SharingStore['listOwners']): Promise<boolean> {
  if (agent.shared) return true;
  const owners = await listOwners(agent.id);
  return owners.length !== 1 || owners[0] !== agent.ownerId;
}

/**
 * Add one connector as `userId`, the agent's owner (or as nobody in particular,
 * for a team's agent). Answers why not when it would be the same the next time,
 * and throws when it might not be.
 */
async function addConnector(
  { bus, store, logger }: SharedSkillsMoveDeps,
  agentId: string,
  userId: string,
  connectorId: string,
): Promise<string> {
  const ctx = contextFor(userId, logger);
  let connector: ResolvedConnector;
  try {
    connector = await bus.call<{ userId: string; connectorId: string }, ResolvedConnector>(
      'connectors:resolve',
      ctx,
      { userId, connectorId },
    );
  } catch (err) {
    if (err instanceof PluginError && (err.code === 'not-found' || err.code === 'no-service')) {
      return 'connector-gone';
    }
    throw err;
  }

  // What Add on the Connectors page asks for first. A skill never got an agent
  // past these either: a sign-in or key kept on the agent can't be used until
  // the connector is on its list, and adding it here would wake up an old one.
  if (connector.capabilities.credentials.some((c) => c.kind === 'oauth')) return 'needs-sign-in';
  for (const { scope, ref } of connector.credentialPlan) {
    if (scope !== 'global') return 'needs-key';
    // Nowhere to keep a shared key, so there is none.
    if (!bus.hasService('credentials:has')) return 'needs-shared-key';
    const { present } = await bus.call<{ ref: string; userId: string }, { present: boolean }>(
      'credentials:has',
      ctx,
      { ref, userId },
    );
    if (!present) return 'needs-shared-key';
  }

  let outcome;
  try {
    outcome = await store.attachConnectorInMove(MOVE, agentId, connectorId);
  } catch (err) {
    if (err instanceof PluginError && err.code === 'invalid-payload') return 'attachment-cap';
    if (err instanceof PluginError && err.code === 'not-found') return 'agent-gone';
    throw err;
  }
  if (outcome === 'excluded' || outcome === 'removed') return outcome;

  // Also when it was there already: a start that died right after adding it is
  // healed here. `onlyIfNotCopied` keeps the settings the agent has.
  const toolNamespaces = connector.toolNamespaces.map((n) => n.toolNamespace);
  if (toolNamespaces.length > 0 && bus.hasService('tool-policy:snapshot-connector-for-agent')) {
    await bus.call('tool-policy:snapshot-connector-for-agent', ctx, {
      agentId,
      connectorId,
      toolNamespaces,
      onlyIfNotCopied: true,
    });
  }
  return outcome;
}

const contextFor = (userId: string, logger: Logger) =>
  makeAgentContext({ sessionId: 'init', agentId: PLUGIN_NAME, userId, logger });
