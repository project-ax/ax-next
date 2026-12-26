import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createLocalDispatcher, createSkillProposeExecutor } from '@ax/agent-runner-core';
import { SKILL_PROPOSE_DESCRIPTOR } from '@ax/tool-skill-propose';
import { MCP_SANDBOX_SERVER_NAME } from '../tool-names.js';
import { stripClaudeCodeEnv } from './real-sdk-env.js';
import {
  HAVE_BINARY,
  makeSandboxDirs,
  openSession,
  removeTree,
  startScriptedServer,
  toolResultsIn,
  type ScriptedServer,
} from './scripted-model.js';

// An agent offers a skill, on the REAL claude binary: what the model is told about
// the tool, what the host is sent, and what the model reads afterwards. The model
// is scripted, and the host is a stand-in. The host's own half is the k8s preset's
// `skill-offers` test. Skips itself when the binary is not installed.

const TOOL = `mcp__${MCP_SANDBOX_SERVER_NAME}__skill_propose`;

let server: ScriptedServer;
let tmp: string;
let files: string;
let cfg: string;
/** Where `openSession` puts the session's own. */
let scratch: string;

beforeEach(async () => {
  ({ tmp, files, cfg } = await makeSandboxDirs('ax-skill-offer-'));
  scratch = path.join(path.dirname(files), 'scratch');
  server = await startScriptedServer();
});
afterEach(async () => {
  await server.close();
  await removeTree(tmp);
});

it.skipIf(!HAVE_BINARY)('an agent writes a draft and offers it, and reads what the host says about it', async () => {
  const next = 'Other people read this chat. Don’t name the skill here.';
  const sent: unknown[] = [];
  const dispatcher = createLocalDispatcher();
  dispatcher.register(
    SKILL_PROPOSE_DESCRIPTOR.name,
    createSkillProposeExecutor({
      scratchRoot: scratch,
      toldSkills: [],
      client: {
        call: async (action: string, payload: unknown) => {
          sent.push([action, payload]);
          return sent.length === 1 ? { status: 'refused', reason: 'Give it another title.' } : { status: 'offered', next };
        },
      } as never,
    }),
  );
  const draft = path.join(scratch, '.skill-draft', 'meeting-notes');
  const SKILL_MD = '---\ntitle: Meeting notes\ndescription: Writes them up.\n---\n1. List the decisions.\n';
  server.setScript([
    // The CLI gives the model only the names of AX's tools, until it looks one up.
    { tool: 'ToolSearch', input: { query: `select:${TOOL}`, max_results: 1 } },
    { tool: 'Write', input: { file_path: path.join(draft, 'SKILL.md'), content: SKILL_MD } },
    { tool: TOOL, input: { path: draft, asked: true } },
    { tool: TOOL, input: { path: draft, asked: true, replaces: 'notes' } },
    { text: 'The card is there.' },
  ]);

  const session = await openSession({
    server,
    cfg,
    files,
    env: stripClaudeCodeEnv(),
    sandboxTools: { dispatcher, tools: [SKILL_PROPOSE_DESCRIPTOR] },
  });
  try {
    await session.send('make that a skill');
  } finally {
    await session.close();
  }

  const calls = server.agentCalls().map((c) => c.body);
  const { tools } = JSON.parse(calls.at(-1)!) as {
    tools: Array<{ name: string; description: string; input_schema: { properties: Record<string, { description?: string }> } }>;
  };
  const tool = tools.find((t) => t.name === TOOL)!;
  // The CLI cuts a long description short, and the end of this one says what an answer means.
  expect(tool.description).toBe(SKILL_PROPOSE_DESCRIPTOR.description);
  const wanted = SKILL_PROPOSE_DESCRIPTOR.inputSchema.properties as Record<string, { description: string }>;
  expect(Object.keys(tool.input_schema.properties)).toEqual(['path', 'asked', 'replaces']);
  expect(tool.input_schema.properties['asked']?.description).toBe(wanted['asked']!.description);

  const request = {
    manifestYaml: 'title: Meeting notes\ndescription: Writes them up.',
    bodyMd: '1. List the decisions.\n',
    files: [],
    asked: true,
  };
  expect(sent).toEqual([
    ['skill.propose', request],
    ['skill.propose', { ...request, replaces: 'notes' }],
  ]);
  const [refused, offered] = toolResultsIn(calls.at(-1)!).slice(-2);
  expect(refused!.isError).toBe(true);
  expect(refused!.text).toContain('{"status":"refused","reason":"Give it another title."}');
  expect(offered!.isError).toBe(false);
  expect(offered!.text).toContain(next);
  // Refused, the draft stayed for the second call. Offered, it is gone.
  await expect(fs.stat(draft)).rejects.toMatchObject({ code: 'ENOENT' });
}, 60_000);
