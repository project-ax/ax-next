import { IpcRequestError } from '@ax/ipc-protocol';
import { describe, expect, it, vi } from 'vitest';
import type { IpcClient, ToolDescriptor } from '@ax/ipc-protocol';
import { createHoldLatch, type PreToolVerdict, type ToolPolicy } from '@ax/agent-runner-core';
import { POLICY_WRAPPED, type WrappedExecute } from '../tools/policy-wrap.js';
import { buildHostTools } from '../tools/host-tools.js';

function fakePolicy(over: Partial<ToolPolicy> = {}): ToolPolicy & {
  preToolUse: ReturnType<typeof vi.fn>;
  postToolUse: ReturnType<typeof vi.fn>;
} {
  const policy = {
    preToolUse: vi.fn(
      async (): Promise<PreToolVerdict> => ({ decision: 'allow' }),
    ),
    postToolUse: vi.fn(async () => ({})),
    ...over,
  };
  return policy as never;
}

function mkClient(
  callImpl: (action: string, payload: unknown) => Promise<unknown>,
): { client: IpcClient; calls: Array<{ action: string; payload: unknown }> } {
  const calls: Array<{ action: string; payload: unknown }> = [];
  const client: IpcClient = {
    call: async (action, payload) => {
      calls.push({ action, payload });
      return await callImpl(action, payload);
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
  return { client, calls };
}

const holdLatch = createHoldLatch();

const HOST_TOOL_A: ToolDescriptor = {
  name: 'memory.recall',
  description: 'recall a memory',
  inputSchema: { type: 'object' },
  executesIn: 'host',
};
const HOST_TOOL_B: ToolDescriptor = {
  name: 'memory.store',
  description: 'store a memory',
  inputSchema: { type: 'object' },
  executesIn: 'host',
};
const SANDBOX_TOOL: ToolDescriptor = {
  name: 'Bash',
  description: 'run a shell command',
  inputSchema: { type: 'object' },
  executesIn: 'sandbox',
};
// A host tool that reads files the agent just wrote: the kind that once had
// the runner flush its git workspace first (retired in TASK-995).
const HOST_TOOL_READS_FILES: ToolDescriptor = {
  name: 'host_reads_files',
  description: 'a host tool that reads files the agent just wrote',
  inputSchema: { type: 'object' },
  executesIn: 'host',
};
// A host tool whose name happens to look like an MCP tool. Connector tools no
// longer come this way: TASK-792 retired host MCP servers, and this runner
// reaches connectors through `tools/connector-tools.ts` (TASK-826). A name is
// not a routing signal here, so this one registers and dispatches like any
// other host tool.
const MCP_NAMED_HOST_TOOL: ToolDescriptor = {
  name: 'mcp__linear__search_issues',
  description: 'search Linear issues via a connected MCP server',
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string' } },
    required: ['query'],
  },
  executesIn: 'host',
};

const OPTS = { toolCallId: 'call-1', messages: [], context: {} };

function unwrap(execute: unknown): WrappedExecute {
  return execute as WrappedExecute;
}

describe('buildHostTools', () => {
  it('filters to executesIn=host tools only', () => {
    const { client } = mkClient(async () => ({ output: 'x' }));
    const tools = buildHostTools({
      policy: fakePolicy(),
      client,
      tools: [HOST_TOOL_A, SANDBOX_TOOL, HOST_TOOL_B],
      holdLatch, onHold: () => {}, onToolFailure: () => {},
    });
    expect(Object.keys(tools).sort()).toEqual(['memory.recall', 'memory.store']);
  });

  it('returns an empty object when no host tools are present', () => {
    const { client } = mkClient(async () => ({ output: 'x' }));
    const tools = buildHostTools({ policy: fakePolicy(), client, tools: [SANDBOX_TOOL], holdLatch, onHold: () => {}, onToolFailure: () => {} });
    expect(tools).toEqual({});
  });

  it('registers a host tool whose name looks like an MCP tool like any other host tool', async () => {
    const { client, calls } = mkClient(async () => ({ output: 'issue-123' }));
    const tools = buildHostTools({
      policy: fakePolicy(),
      client,
      tools: [MCP_NAMED_HOST_TOOL],
      idGen: () => 'id-1',
      holdLatch, onHold: () => {}, onToolFailure: () => {},
    });
    expect(Object.keys(tools)).toEqual(['mcp__linear__search_issues']);
    const out = await unwrap(tools['mcp__linear__search_issues']?.execute)(
      { query: 'bug' },
      OPTS,
    );
    expect(out).toBe('issue-123');
    expect(calls).toEqual([
      {
        action: 'tool.execute-host',
        payload: {
          call: { id: 'id-1', name: 'mcp__linear__search_issues', input: { query: 'bug' } },
        },
      },
    ]);
  });

  it('forwards to tool.execute-host with the right name + input', async () => {
    const { client, calls } = mkClient(async () => ({ output: 'ok' }));
    const tools = buildHostTools({
      policy: fakePolicy(),
      client,
      tools: [HOST_TOOL_A],
      idGen: () => 'id-1',
      holdLatch, onHold: () => {}, onToolFailure: () => {},
    });
    await unwrap(tools['memory.recall']?.execute)({ query: 'hello' }, OPTS);
    expect(calls).toEqual([
      {
        action: 'tool.execute-host',
        payload: {
          call: { id: 'id-1', name: 'memory.recall', input: { query: 'hello' } },
        },
      },
    ]);
  });

  it('renders string output verbatim', async () => {
    const { client } = mkClient(async () => ({ output: 'hello world' }));
    const tools = buildHostTools({ policy: fakePolicy(), client, tools: [HOST_TOOL_A], holdLatch, onHold: () => {}, onToolFailure: () => {} });
    const out = await unwrap(tools['memory.recall']?.execute)({}, OPTS);
    expect(out).toBe('hello world');
  });

  it('renders object output as JSON-stringified text', async () => {
    const payload = { hits: [1, 2, 3], ok: true };
    const { client } = mkClient(async () => ({ output: payload }));
    const tools = buildHostTools({ policy: fakePolicy(), client, tools: [HOST_TOOL_A], holdLatch, onHold: () => {}, onToolFailure: () => {} });
    const out = await unwrap(tools['memory.recall']?.execute)({}, OPTS);
    expect(out).toBe(JSON.stringify(payload));
  });

  it('renders a null output as the string "null"', async () => {
    const { client } = mkClient(async () => ({ output: null }));
    const tools = buildHostTools({ policy: fakePolicy(), client, tools: [HOST_TOOL_A], holdLatch, onHold: () => {}, onToolFailure: () => {} });
    const out = await unwrap(tools['memory.recall']?.execute)({}, OPTS);
    expect(out).toBe('null');
  });

  it('lets an IPC failure propagate as a throw (constraint 5 — not an isError result)', async () => {
    const { client } = mkClient(async () => {
      throw new Error('host refused');
    });
    const tools = buildHostTools({ policy: fakePolicy(), client, tools: [HOST_TOOL_A], holdLatch, onHold: () => {}, onToolFailure: () => {} });
    await expect(unwrap(tools['memory.recall']?.execute)({}, OPTS)).rejects.toThrow(
      'host refused',
    );
  });

  it('uses the default randomUUID idGen when none is supplied', async () => {
    const { client, calls } = mkClient(async () => ({ output: 'ok' }));
    const tools = buildHostTools({ policy: fakePolicy(), client, tools: [HOST_TOOL_A], holdLatch, onHold: () => {}, onToolFailure: () => {} });
    await unwrap(tools['memory.recall']?.execute)({}, OPTS);
    const payload = calls[0]?.payload as { call: { id: string } };
    expect(typeof payload.call.id).toBe('string');
    expect(payload.call.id.length).toBeGreaterThan(0);
  });

  it('tolerates a missing description by falling back to empty string', () => {
    const toolNoDesc: ToolDescriptor = {
      name: 'no.desc',
      inputSchema: { type: 'object' },
      executesIn: 'host',
    };
    const { client } = mkClient(async () => ({ output: 'x' }));
    const tools = buildHostTools({ policy: fakePolicy(), client, tools: [toolNoDesc], holdLatch, onHold: () => {}, onToolFailure: () => {} });
    expect(tools['no.desc']?.description).toBe('');
  });

  // Constraint 4 — the regression the SDK's shapeFromInputSchema workaround
  // existed to prevent. ai@7's jsonSchema() does not validate-and-strip like
  // the SDK's `z.object(shape)` did, so a key the declared schema doesn't
  // mention must still reach the executor (here: still reach the IPC call).
  it('passes an undeclared key straight through to the executor (constraint 4)', async () => {
    const toolWithProps: ToolDescriptor = {
      name: 'echo.host',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
      },
      executesIn: 'host',
    };
    const { client, calls } = mkClient(async () => ({ output: 'ok' }));
    const tools = buildHostTools({
      policy: fakePolicy(),
      client,
      tools: [toolWithProps],
      idGen: () => 'id-1',
      holdLatch, onHold: () => {}, onToolFailure: () => {},
    });
    await unwrap(tools['echo.host']?.execute)(
      { text: 'hi', undeclaredKey: 'still here' },
      OPTS,
    );
    const payload = calls[0]?.payload as { call: { input: Record<string, unknown> } };
    expect(payload.call.input).toEqual({ text: 'hi', undeclaredKey: 'still here' });
  });

  // Every registered execute must be policy-wrapped — enumerate the whole
  // set rather than spot-checking one entry.
  it('policy-wraps every registered execute', () => {
    const { client } = mkClient(async () => ({ output: 'ok' }));
    const tools = buildHostTools({
      policy: fakePolicy(),
      client,
      tools: [HOST_TOOL_A, HOST_TOOL_B, HOST_TOOL_READS_FILES, MCP_NAMED_HOST_TOOL],
      holdLatch, onHold: () => {}, onToolFailure: () => {},
    });
    const names = Object.keys(tools);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const execute = tools[name]?.execute as WrappedExecute | undefined;
      expect(typeof execute).toBe('function');
      expect(execute?.[POLICY_WRAPPED]).toBe(true);
    }
  });

  it('runs the executor through the policy (deny short-circuits the forward)', async () => {
    const policy = fakePolicy({
      preToolUse: vi.fn(async () => ({
        decision: 'deny' as const,
        reason: 'not on the allowlist',
        cause: 'policy' as const,
      })),
    } as never);
    const { client, calls } = mkClient(async () => ({ output: 'should not run' }));
    const tools = buildHostTools({ policy, client, tools: [HOST_TOOL_A], holdLatch, onHold: () => {}, onToolFailure: () => {} });
    const out = await unwrap(tools['memory.recall']?.execute)({}, OPTS);
    expect(out).toContain('not on the allowlist');
    expect(calls).toEqual([]);
  });

  // A catalog tool is never a builtin, even one that happens to be NAMED
  // `Bash` (like SANDBOX_TOOL above, though that one is executesIn:'sandbox'
  // and thus never reaches buildHostTools). `isBuiltin: false` here is what
  // keeps such a tool OUT of the policy's Bash egress-block drain, which is
  // gated on builtin-AND-Bash.
  it('always tells the policy isBuiltin:false, even for a tool named Bash', async () => {
    const policy = fakePolicy();
    const hostNamedBash: ToolDescriptor = { ...HOST_TOOL_A, name: 'Bash' };
    const { client } = mkClient(async () => ({ output: 'ok' }));
    const tools = buildHostTools({ policy, client, tools: [hostNamedBash], holdLatch, onHold: () => {}, onToolFailure: () => {} });
    await unwrap(tools['Bash']?.execute)({}, OPTS);
    expect(policy.preToolUse).toHaveBeenCalledWith('Bash', {}, 'call-1');
    expect(policy.postToolUse).toHaveBeenCalledWith(
      'Bash',
      'call-1',
      {},
      'ok',
      false,
    );
  });

  // TASK-995: there is no workspace to flush, and the descriptor field that
  // asked for a flush is gone from the wire. A host tool that reads the
  // agent's files forwards like any other — straight to `tool.execute-host`,
  // with nothing run first. `flushWorkspace` is the option the old gate read;
  // nothing may call it now.
  it('forwards a host tool that reads the agent\'s files straight to tool.execute-host, with no flush first', async () => {
    const { client, calls } = mkClient(async () => ({ output: 'host-ok' }));
    let flushed = false;
    const tools = buildHostTools({
      policy: fakePolicy(),
      client,
      tools: [HOST_TOOL_READS_FILES],
      idGen: () => 'id-1',
      holdLatch, onHold: () => {}, onToolFailure: () => {},
      ...({
        flushWorkspace: async () => {
          flushed = true;
          return { outcome: 'kept' as const };
        },
      } as object),
    });
    const out = await unwrap(tools['host_reads_files']?.execute)({ q: 'x' }, OPTS);
    expect(flushed).toBe(false);
    expect(calls).toEqual([
      {
        action: 'tool.execute-host',
        payload: { call: { id: 'id-1', name: 'host_reads_files', input: { q: 'x' } } },
      },
    ]);
    expect(out).toBe('host-ok');
  });
});

it('rejects actionable routine IPC refusals and reports failure to policy', async () => {
  const message = 'The routine changed. Read it with routine_get and submit a fresh edit. Field: expectedRevision';
  const error = new IpcRequestError('HOOK_REJECTED', 409, message);
  const { client } = mkClient(async () => { throw error; });
  const policy = fakePolicy();
  const onToolFailure = vi.fn();
  const tools = buildHostTools({ policy, client, tools: [{ ...HOST_TOOL_A, name: 'routine_update' }], holdLatch, onHold: () => {}, onToolFailure });
  await expect(unwrap(tools.routine_update?.execute)({}, OPTS)).rejects.toThrow(message);
  expect(policy.postToolUse).toHaveBeenCalledWith('routine_update', 'call-1', {}, `IpcRequestError: ${message}`, false);
  // Thrown errors use the SDK error channel; this callback records returned failures only.
  expect(onToolFailure).not.toHaveBeenCalled();
});

it('throws a host tool refusal so the model sees an error, and tells the policy (TASK-1259)', async () => {
  const REFUSAL = { ok: false, error: 'refused', message: 'Nothing was saved.' };
  const { client } = mkClient(async () => ({ output: REFUSAL }));
  const policy = fakePolicy();
  const onToolFailure = vi.fn();
  const tools = buildHostTools({ policy, client, tools: [HOST_TOOL_A], holdLatch, onHold: () => {}, onToolFailure });
  await expect(unwrap(tools['memory.recall']?.execute)({}, OPTS)).rejects.toThrow(JSON.stringify(REFUSAL));
  expect(policy.postToolUse).toHaveBeenCalledWith('memory.recall', 'call-1', {}, `Error: ${JSON.stringify(REFUSAL)}`, false);
  // A thrown executor is marked by the SDK's own channel; the returned-failure channel stays unused.
  expect(onToolFailure).not.toHaveBeenCalled();
});

it('returns a success that says ok: true, unflagged', async () => {
  const { client } = mkClient(async () => ({ output: { ok: true, message: 'Restarting.' } }));
  const onToolFailure = vi.fn();
  const tools = buildHostTools({ policy: fakePolicy(), client, tools: [HOST_TOOL_A], holdLatch, onHold: () => {}, onToolFailure });
  await expect(unwrap(tools['memory.recall']?.execute)({}, OPTS)).resolves.toBe('{"ok":true,"message":"Restarting."}');
  expect(onToolFailure).not.toHaveBeenCalled();
});
