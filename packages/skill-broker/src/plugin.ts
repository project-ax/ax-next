import type { Plugin } from '@ax/core';
import { registerRequestConnector } from './tools/request-connector.js';

const PLUGIN_NAME = '@ax/skill-broker';
const PLUGIN_VERSION = '0.0.0';

/** @ax/skill-broker construction config. Empty: there is nothing to turn on or off. */
export type SkillBrokerConfig = Record<string, never>;

/**
 * @ax/skill-broker — the always-on host tool an agent calls to ask for a
 * connector it doesn't have. Built on the generic host-tool surface
 * (tool:register + tool:execute:${name}), like @ax/web-tools — NOT an MCP
 * server. Nothing here is about skills any more, whatever the name says: every
 * agent has its people's and the company's skills, so there is none to look for
 * or ask for.
 */
export function createSkillBrokerPlugin(_config: SkillBrokerConfig = {}): Plugin {
  return {
    manifest: {
      name: PLUGIN_NAME,
      version: PLUGIN_VERSION,
      registers: ['tool:execute:request_connector'],
      // Hard dep → init-ordering edge: the dispatcher must init first.
      calls: ['tool:register'],
      optionalCalls: [
        // request_connector's reads. It asks for nothing at boot, and a call on a
        // preset without them is a tool error, never a made-up answer.
        ...[
          'agents:resolve',
          'agents:can-manage-connectors',
          'connectors:list',
          'connectors:get',
          'connectors:list-effective',
        ].map((hook) => ({
          hook,
          degradation: 'request_connector fails with "connectors are not available here" and raises no card',
        })),
        {
          hook: 'auth:get-user',
          degradation: 'a refused request_connector says "the agent\'s owner" instead of their name',
        },
        {
          hook: 'credentials:has',
          degradation:
            'request_connector raises no card for a connector that runs on a shared key, and says it could not be checked',
        },
      ],
      subscribes: [],
    },
    async init({ bus }) {
      await registerRequestConnector(bus);
    },
  };
}
