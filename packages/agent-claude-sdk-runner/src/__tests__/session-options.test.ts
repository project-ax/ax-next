import { createHoldLatch } from '@ax/agent-runner-core';
import { describe, expect, it } from 'vitest';
import { buildBackgroundTasksEnv } from '../background-tasks-env.js';
import { buildBundledSkillsEnv } from '../bundled-skills-env.js';
import { buildInstructionFilesEnv } from '../instruction-files-env.js';
import { buildOrganizationSettingsEnv } from '../organization-settings-env.js';
import { buildSessionOptions } from '../session-options.js';
import { buildSkillListingEnv } from '../skill-listing-env.js';
import { buildTelemetryEnv } from '../telemetry-env.js';
import { stubIpcClient } from './scripted-model.js';

function optionsWith(providerEnv: Record<string, string>): ReturnType<typeof buildSessionOptions> {
  const server = { type: 'http', url: 'http://localhost' } as const;
  return buildSessionOptions({
    client: stubIpcClient().client,
    env: { ephemeralRoot: '/scratch' },
    agentConfig: { allowedTools: [], disallowedTools: [] },
    providerEnv,
    pythonVenvReady: false,
    homeDir: '/files',
    systemPrompt: 'You are an AX agent.',
    resumeSessionId: null,
    modelId: 'claude-sonnet-4-5',
    connectorServers: {},
    hostMcpServer: server,
    sandboxMcpServer: server,
    projectedSkills: { names: new Set() },
    holdLatch: createHoldLatch(),
    isInterrupted: () => false,
    onHold: () => {},
    onPromptConsumed: () => {},
    spawnClaudeCodeProcess: () => {
      throw new Error('not expected');
    },
  });
}

describe('buildSessionOptions', () => {
  it('nothing that was let through to the CLI undoes a switch the runner sets', () => {
    const floor = {
      ...buildTelemetryEnv(),
      ...buildBundledSkillsEnv(),
      ...buildSkillListingEnv(),
      ...buildInstructionFilesEnv(),
      ...buildBackgroundTasksEnv(),
      ...buildOrganizationSettingsEnv(),
    };
    const forwarded = Object.fromEntries(Object.keys(floor).map((name) => [name, 'forwarded']));
    expect(optionsWith({ ...forwarded, PATH: '/usr/bin' }).env).toMatchObject(floor);
  });
});
