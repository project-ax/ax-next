import { describe, expect, it } from 'vitest';
import {
  ORCHESTRATOR_SCOPED_TOOLS,
  identityToolScope,
  withBrokerDefaults,
} from '../orchestrator.js';
import { serviceToolScope } from '../service-tools.js';

// TASK-1243 — ORCHESTRATOR_SCOPED_TOOLS is a hand-built list, and channel-web's
// contract test only checks the picker's copy against it. This closes the
// other direction: run every session-open rule that adds tools on its own,
// with everything turned on, and the tools they add together must be exactly
// that list. A rule that starts adding a tool (or a new rule) without listing
// it there fails here, not silently in the agent form.
describe('ORCHESTRATOR_SCOPED_TOOLS (TASK-1243)', () => {
  it('is exactly the tools the session-open scope rules add by themselves', () => {
    // A non-wildcard agent, so every rule appends instead of leaving it alone.
    const agent = { allowedTools: ['bash'], mcpConfigIds: [] as string[] };
    const broker = withBrokerDefaults(agent.allowedTools, agent.mcpConfigIds, { routineRun: true });
    const identity = identityToolScope(agent, broker, undefined, {
      attended: true,
      bootstrapMode: true,
      mayChangeIdentity: true,
    });
    const services = serviceToolScope(agent, identity.allowedTools, identity.disallowedTools, {
      offered: true,
    });
    const added = services.allowedTools.filter((t) => !agent.allowedTools.includes(t));
    expect([...added].sort()).toEqual([...new Set(ORCHESTRATOR_SCOPED_TOOLS)].sort());
  });
});
