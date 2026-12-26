import { faultLogFields, type AgentContext, type HookBus } from '@ax/core';

/**
 * Whether this person, who was an admin when they asked, still is one. For after
 * something slow. Auth that can't say means no: then an admin has to say yes.
 */
export async function stillAdmin(bus: HookBus, ctx: AgentContext, userId: string): Promise<boolean> {
  if (!bus.hasService('auth:get-user')) return true;
  try {
    const user = await bus.call<{ userId: string }, { id?: unknown; isAdmin?: unknown } | null>('auth:get-user', ctx, { userId });
    return user !== null && user.id === userId && user.isAdmin === true;
  } catch (err) {
    ctx.logger.warn('skills_admin_lookup_failed', { ...faultLogFields(err) });
    return false;
  }
}
