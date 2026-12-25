import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { IpcClient, ToolDescriptor } from '@ax/ipc-protocol';
import { createHostMcpServer } from '../host-mcp-server.js';
import { MCP_HOST_SERVER_NAME } from '../tool-names.js';
import { stripClaudeCodeEnv } from './real-sdk-env.js';
import {
  HAVE_BINARY,
  makeSandboxDirs,
  mainFloors,
  openSession,
  removeTree,
  startScriptedServer,
  toolResultsIn,
  type ScriptedServer,
} from './scripted-model.js';

// ---------------------------------------------------------------------------
// TASK-1259 — a host tool that turns a request down (`{ ok: false, message }`)
// must reach the model as a failed step, on the REAL claude binary. The runner
// sets `isError` on the MCP result; turning that into a `tool_result` with
// `is_error: true` is the CLI's job, which no unit test can see. The same
// session also makes a call that works, to show it stays unflagged.
//
// No ToolSearch step: the CLI turns tool search off for a non-Anthropic base
// URL, so the host tool is offered directly.
//
// Skips itself when the platform's native binary is not installed.
// ---------------------------------------------------------------------------

let server: ScriptedServer;
let tmp: string;
let files: string;
let cfg: string;

beforeEach(async () => {
  ({ tmp, files, cfg } = await makeSandboxDirs('ax-t1259-refusal-'));
  server = await startScriptedServer();
});

afterEach(async () => {
  await server.close();
  await removeTree(tmp);
});

// `mode` has to be declared: the SDK strips input keys the schema does not name.
const PROBE: ToolDescriptor = {
  name: 'probe_save',
  description: 'Save a note (test tool).',
  inputSchema: { type: 'object', properties: { mode: { type: 'string' } }, required: ['mode'] },
  executesIn: 'host',
};
const PROBE_WIRE_NAME = `mcp__${MCP_HOST_SERVER_NAME}__${PROBE.name}`;

const REFUSAL = { ok: false, error: 'refused', message: 'Nothing was saved because the note is empty.' };
const SUCCESS = { ok: true, message: 'Saved the note.' };

/**
 * The `tool_result` blocks the CLI echoes back as `user` messages, read the way
 * `main.ts` reads them: replays skipped, a string `tool_use_id` required,
 * `is_error` only when it is `true`, and the text of a string or text-block
 * `content`.
 */
function echoedToolResults(messages: readonly unknown[]): Array<{ isError: boolean; text: string }> {
  const out: Array<{ isError: boolean; text: string }> = [];
  for (const m of messages) {
    const msg = m as { type?: string; isReplay?: unknown; message?: { content?: unknown } };
    if (msg.type !== 'user' || msg.isReplay === true || !Array.isArray(msg.message?.content)) continue;
    for (const block of msg.message.content as Array<Record<string, unknown>>) {
      if (block['type'] !== 'tool_result' || typeof block['tool_use_id'] !== 'string') continue;
      const content = block['content'];
      const text =
        typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? (content as Array<{ type?: string; text?: unknown }>)
                .map((c) => (c.type === 'text' && typeof c.text === 'string' ? c.text : ''))
                .join('')
            : '';
      out.push({ isError: block['is_error'] === true, text });
    }
  }
  return out;
}

/** An IPC client that answers `tool.execute-host` and records each call's input. */
function hostIpcClient(): { client: IpcClient; inputs: unknown[] } {
  const inputs: unknown[] = [];
  const client: IpcClient = {
    async call(action, payload) {
      if (action !== 'tool.execute-host') throw new Error(`${action} not expected`);
      const { input } = (payload as { call: { input: { mode?: unknown } } }).call;
      inputs.push(input);
      return { output: input.mode === 'refuse' ? REFUSAL : SUCCESS } as never;
    },
    callGet: async () => {
      throw new Error('callGet not expected');
    },
    callBinary: async () => {
      throw new Error('callBinary not expected');
    },
    callBinaryUpload: async () => {
      throw new Error('callBinaryUpload not expected');
    },
    event: async () => {
      throw new Error('event not expected');
    },
    close: async () => {
      /* no-op */
    },
  };
  return { client, inputs };
}

describe.skipIf(!HAVE_BINARY)('a host tool that turns a request down, on the real claude-sdk binary (TASK-1259)', () => {
  it('reaches the model as an error result in its own words, and a success stays unflagged', async () => {
    const { client, inputs } = hostIpcClient();
    server.setScript([
      { tool: PROBE_WIRE_NAME, input: { mode: 'refuse' } },
      { tool: PROBE_WIRE_NAME, input: { mode: 'ok' } },
      { text: 'done' },
    ]);
    const s = await openSession({
      server,
      cfg,
      files,
      env: { ...stripClaudeCodeEnv(), ...mainFloors() },
      mcpServers: { [MCP_HOST_SERVER_NAME]: createHostMcpServer({ client, tools: [PROBE] }) },
    });
    let turn: Awaited<ReturnType<typeof s.send>>;
    try {
      turn = await s.send('save a note');
    } finally {
      await s.close();
    }

    // A refusal is one failed step, not a failed turn: the runner fails a
    // turn whose result is not a success or is flagged `is_error`.
    expect(turn.result).toMatchObject({ subtype: 'success', is_error: false });

    // Both handlers ran, so the results below are theirs and not the CLI's own.
    expect(inputs).toEqual([{ mode: 'refuse' }, { mode: 'ok' }]);
    const results = toolResultsIn(server.agentCalls().at(-1)!.body);
    expect(results).toHaveLength(2);
    expect(results[0]!.isError).toBe(true);
    expect(results[0]!.text).toContain(REFUSAL.message);
    expect(results[1]!.isError).toBe(false);
    expect(results[1]!.text).toContain(SUCCESS.message);

    // The CLI's echo of each result is what the runner turns into the live
    // `isError` and the saved `is_error`, so pin that half too.
    const echoes = echoedToolResults(s.messages.map(({ m }) => m));
    expect(echoes).toHaveLength(2);
    expect(echoes[0]!.isError).toBe(true);
    expect(echoes[0]!.text).toContain(REFUSAL.message);
    expect(echoes[1]!.isError).toBe(false);
    expect(echoes[1]!.text).toContain(SUCCESS.message);
  }, 90_000);
});
