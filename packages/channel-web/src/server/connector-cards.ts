import { makeAgentContext, PluginError, type AgentContext, type HookBus } from '@ax/core';
import { fenceLine } from '../lib/fence-line.js';
import type { ChunkBuffer } from './chunk-buffer.js';
import type { PermissionRequest } from './types.js';

// ---------------------------------------------------------------------------
// The connector card: an agent asked to use a connector it doesn't have
// (@ax/skill-broker's `request_connector`). Everything that is about this card
// and not about a skill's lives here.
// ---------------------------------------------------------------------------

export type ConnectorCard = Extract<PermissionRequest, { kind: 'connector' }>;

const NEEDS: readonly unknown[] = ['nothing', 'sign-in', 'key'] satisfies ConnectorCard['needs'][];
/** The id rule @ax/connectors and @ax/agents enforce. */
const CONNECTOR_ID_RE = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const NAME_MAX_CHARS = 60;

/**
 * A fired card as we buffer and send it: exactly its four fields, the name one
 * plain line (or the id when nothing legible is left of it). `null` for
 * anything that is not a connector card we can ask about, including the card
 * slice 2c retired, which had no `needs`.
 */
export function readConnectorCard(payload: unknown): ConnectorCard | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const { kind, connectorId, name, needs } = payload as Record<string, unknown>;
  if (kind !== 'connector') return null;
  if (typeof connectorId !== 'string' || !CONNECTOR_ID_RE.test(connectorId)) return null;
  if (!NEEDS.includes(needs)) return null;
  return {
    kind: 'connector',
    connectorId,
    name: fenceLine(typeof name === 'string' ? name : null, NAME_MAX_CHARS) ?? connectorId,
    needs: needs as ConnectorCard['needs'],
  };
}

// Structural mirrors of @ax/agents' and @ax/connectors' answers (no import,
// invariant 2): only what is read here.
interface AgentsResolveOutput {
  agent: { connectorAttachments?: string[]; connectorExclusions?: string[] };
}
interface ConnectorsListEffectiveOutput {
  connectors: Array<{ summary: { id: string } }>;
}

/**
 * Drop the pending connector cards this person has already answered: the ones
 * whose connector their agent has by now.
 *
 * A connector can be added from the card, by a sign-in's callback (another
 * plugin), from Slack or from the agent's settings, and nothing announces it.
 * So the agent's own list is the answer, read just before a card would be shown
 * again: the same list `request_connector` checks before it asks.
 *
 * Asks nothing when `cards` holds no connector card. A read that fails keeps
 * the card: a question shown twice beats one nobody can see.
 */
export async function dropAnsweredConnectorCards(
  deps: { bus: HookBus; initCtx: AgentContext; buffer: ChunkBuffer },
  userId: string,
  cards: readonly { conversationId: string; agentId: string; card: PermissionRequest }[],
): Promise<void> {
  const { bus, initCtx, buffer } = deps;
  const asked = cards.flatMap(({ conversationId, agentId, card }) =>
    card.kind === 'connector' ? [{ conversationId, agentId, connectorId: card.connectorId }] : [],
  );
  if (asked.length === 0) return;
  if (!bus.hasService('agents:resolve') || !bus.hasService('connectors:list-effective')) return;

  await Promise.all(
    [...new Set(asked.map((a) => a.agentId))].map(async (agentId) => {
      const ctx = makeAgentContext({ sessionId: 'connector-cards', agentId, userId, logger: initCtx.logger });
      try {
        const { agent } = await bus.call<{ agentId: string; userId: string }, AgentsResolveOutput>(
          'agents:resolve',
          ctx,
          { agentId, userId },
        );
        const { connectors } = await bus.call<
          { userId: string; attachmentIds: string[]; exclusions: string[] },
          ConnectorsListEffectiveOutput
        >('connectors:list-effective', ctx, {
          userId,
          attachmentIds: [...(agent.connectorAttachments ?? [])],
          exclusions: [...(agent.connectorExclusions ?? [])],
        });
        const has = new Set(connectors.map((c) => c.summary.id));
        for (const a of asked) {
          if (a.agentId === agentId && has.has(a.connectorId)) {
            buffer.evictConnectorCard(a.conversationId, a.connectorId);
          }
        }
      } catch (err) {
        initCtx.logger.warn('connector_cards_check_failed', {
          agentId,
          code: err instanceof PluginError ? err.code : 'unknown',
        });
      }
    }),
  );
}
