import { createHoldLatch } from '@ax/agent-runner-core';
import { describe, expect, it } from 'vitest';
import { buildBackgroundTasksEnv } from '../background-tasks-env.js';
import { buildBundledSkillsEnv } from '../bundled-skills-env.js';
import { buildInstructionFilesEnv } from '../instruction-files-env.js';
import { buildSessionOptions } from '../session-options.js';
import { buildSkillListingEnv } from '../skill-listing-env.js';
import { buildTelemetryEnv } from '../telemetry-env.js';
import { KEY_PLACEHOLDER, stubIpcClient } from './scripted-model.js';

function optionsWith(providerEnv: Record<string, string>): ReturnType<typeof buildSessionOptions> {
  const server = { type: 'http', url: 'http://localhost' } as const;
  return buildSessionOptions({
    client: stubIpcClient().client,
    env: { ephemeralRoot: '/scratch' },
    agentConfig: { allowedTools: [], disallowedTools: [] },
    providerEnv,
    apiKeyPlaceholder: KEY_PLACEHOLDER,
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
    };
    const forwarded = Object.fromEntries(Object.keys(floor).map((name) => [name, 'forwarded']));
    expect(optionsWith({ ...forwarded, PATH: '/usr/bin' }).env).toMatchObject(floor);
  });

  it("the CLI gets its key from the helper alone, and the agent's other credentials in its env", () => {
    const slot = `ax-cred:${'1'.repeat(32)}`;
    const { env, managedSettings } = optionsWith({ ANTHROPIC_API_KEY: KEY_PLACEHOLDER, NOTION_TOKEN: slot });
    expect(env).toMatchObject({ NOTION_TOKEN: slot });
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(managedSettings?.apiKeyHelper).toBe(`echo ${KEY_PLACEHOLDER}`);
  });
});
