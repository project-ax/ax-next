import { describe, it, expect } from 'vitest';
import type { ToolDescriptor } from '@ax/ipc-protocol';
import { createLocalDispatcher } from '@ax/agent-runner-core';
import { SHOW_VISUAL_DESCRIPTOR } from '@ax/tool-artifact-publish';
import { SKILL_PROPOSE_DESCRIPTOR } from '@ax/tool-skill-propose';
import { buildSandboxToolEntries, createSandboxMcpServer } from '../sandbox-mcp-server.js';

const sampleSandboxDescriptor: ToolDescriptor = {
  name: 'echo_local',
  description: 'echo (sandbox-executed)',
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
  },
  executesIn: 'sandbox',
};

const sampleHostDescriptor: ToolDescriptor = {
  ...sampleSandboxDescriptor,
  name: 'echo_host',
  executesIn: 'host',
};

// The model fills in `asked` and `replaces` from what their descriptions say.
it("tells the model what each argument is for, in the tool's own words", async () => {
  const server = createSandboxMcpServer({ dispatcher: createLocalDispatcher(), tools: [SKILL_PROPOSE_DESCRIPTOR] });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const list = (server.instance as any).server._requestHandlers.get('tools/list');
  const { tools } = await list({ method: 'tools/list', params: {} }, {});
  const described = (properties: unknown) =>
    Object.entries(properties as Record<string, { description?: string }>).map(([key, p]) => [key, p.description]);
  expect(described(tools[0].inputSchema.properties)).toEqual(described(SKILL_PROPOSE_DESCRIPTOR.inputSchema.properties));
});

describe('buildSandboxToolEntries', () => {
  it('filters to executesIn=sandbox tools only', () => {
    const dispatcher = createLocalDispatcher();
    dispatcher.register('echo_local', async (call) => ({ echoed: call.input }));
    const entries = buildSandboxToolEntries(dispatcher, [
      sampleSandboxDescriptor,
      sampleHostDescriptor,
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0].name).toBe('echo_local');
  });

  it('dispatches to local-dispatcher in-process (no IPC)', async () => {
    const dispatcher = createLocalDispatcher();
    let dispatched = 0;
    dispatcher.register('echo_local', async (call) => {
      dispatched += 1;
      return { input: call.input, name: call.name };
    });
    const [entry] = buildSandboxToolEntries(dispatcher, [sampleSandboxDescriptor]);

    // The SDK calls `entry.handler(args)` with the model's parsed input.
    const out = await entry.handler({ text: 'hi' }, { signal: undefined } as never);
    expect(dispatched).toBe(1);
    expect(out.content[0].type).toBe('text');
    const parsed = JSON.parse(out.content[0].text);
    expect(parsed.input).toEqual({ text: 'hi' });
    expect(parsed.name).toBe('echo_local');
    expect(out.isError ?? false).toBe(false);
  });

  it('returns isError on executor failure with the message', async () => {
    const dispatcher = createLocalDispatcher();
    dispatcher.register('echo_local', async () => {
      throw new Error('artifact-path-not-publishable: bad prefix');
    });
    const [entry] = buildSandboxToolEntries(dispatcher, [sampleSandboxDescriptor]);
    const out = await entry.handler({ text: 'x' }, { signal: undefined } as never);
    expect(out.isError).toBe(true);
    expect(out.content[0].text).toContain('artifact-path-not-publishable');
  });

  it('errors on a sandbox descriptor with no registered executor', async () => {
    const dispatcher = createLocalDispatcher();
    // Note: no dispatcher.register for echo_local.
    const [entry] = buildSandboxToolEntries(dispatcher, [sampleSandboxDescriptor]);
    const out = await entry.handler({ text: 'x' }, { signal: undefined } as never);
    expect(out.isError).toBe(true);
    expect(out.content[0].text).toMatch(/echo_local/);
  });

  it('coerces undefined executor output to a string so the SDK content shape stays valid', async () => {
    // JSON.stringify(undefined) === undefined; without the coercion the
    // handler would emit `text: undefined` and the SDK would reject the
    // shape at the boundary. artifact_publish never returns undefined,
    // but future sandbox tools might.
    const dispatcher = createLocalDispatcher();
    dispatcher.register('echo_local', async () => undefined);
    const [entry] = buildSandboxToolEntries(dispatcher, [sampleSandboxDescriptor]);
    const out = await entry.handler({ text: 'x' }, { signal: undefined } as never);
    expect(out.isError ?? false).toBe(false);
    expect(typeof out.content[0].text).toBe('string');
    expect(out.content[0].text).toBe('undefined');
  });

  it('(VISUALS-1) exposes show_visual with its description and passes title/summary/html through', async () => {
    const dispatcher = createLocalDispatcher();
    const seen: unknown[] = [];
    dispatcher.register('show_visual', async (c) => {
      seen.push(c.input);
      return { artifactId: 'a', title: 't', summary: 's' };
    });
    const [entry] = buildSandboxToolEntries(dispatcher, [SHOW_VISUAL_DESCRIPTOR], () => 'id-1');
    expect([entry!.name, entry!.description]).toEqual(['show_visual', SHOW_VISUAL_DESCRIPTOR.description]);
    expect(await entry!.handler({ title: 't', summary: 's', html: '<p>x</p>' }, {} as never)).toEqual({
      content: [{ type: 'text', text: JSON.stringify({ artifactId: 'a', title: 't', summary: 's' }) }],
    });
    expect(seen).toEqual([{ title: 't', summary: 's', html: '<p>x</p>' }]);
  });
});
