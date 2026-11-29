import { describe, expect, it } from 'vitest';
import { ORCHESTRATOR_SCOPED_TOOLS } from '@ax/chat-orchestrator';
import { AUTOMATIC_TOOLS } from '../lib/agent-tool-areas.js';

/**
 * Contract (TASK-1243): the agent form's picker hides exactly the tools the
 * orchestrator adds to a session by itself.
 *
 * WHY TWO COPIES. The SPA can't import @ax/chat-orchestrator at runtime (it
 * runs in the browser, and invariant 2 keeps plugins off each other), so the
 * picker's `AUTOMATIC_TOOLS` is a hand-kept mirror of the orchestrator's
 * `ORCHESTRATOR_SCOPED_TOOLS`. This test imports the orchestrator's export
 * (a frozen list, no bus, no state) and compares the two.
 *
 * WHAT DRIFTED. #1255 added the dev-services tools (restart_with_services,
 * stop_services) the day after TASK-1214 accepted "comments only" as the guard
 * for this mirror. They fell into the picker's "Other tools" group, where
 * ticking them changes nothing.
 *
 * ON A FAILURE. A new session-open rule that adds a tool by itself lists the
 * tool in BOTH places: orchestrator.ts `ORCHESTRATOR_SCOPED_TOOLS` and
 * channel-web `lib/agent-tool-areas.ts` `AUTOMATIC_TOOLS`. Needs a built
 * @ax/chat-orchestrator (`pnpm --filter @ax/chat-orchestrator build`).
 */
describe('agent form picker vs the orchestrator (TASK-1243)', () => {
  it('hides exactly the tools the orchestrator adds to a session by itself', () => {
    expect([...AUTOMATIC_TOOLS].sort()).toEqual([...new Set(ORCHESTRATOR_SCOPED_TOOLS)].sort());
  });
});
