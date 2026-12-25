import { faultLogFields, type AgentContext, type HookBus } from '@ax/core';
import { cleanName } from './author-names.js';

/** The names of the connectors this person has, by id. None is not an error: a skill reads fine without them. */
export async function connectorNames(bus: HookBus, ctx: AgentContext, userId: string): Promise<ReadonlyMap<string, string>> {
  if (!bus.hasService('connectors:list')) return new Map();
  try {
    const { connectors } = await bus.call<{ userId: string }, { connectors: { id: string; name: string }[] }>(
      'connectors:list',
      ctx,
      { userId },
    );
    return new Map(connectors.map((c) => [c.id, cleanName(c.name)]));
  } catch (err) {
    ctx.logger.warn('skills_connector_names_failed', { ...faultLogFields(err) });
    return new Map();
  }
}
