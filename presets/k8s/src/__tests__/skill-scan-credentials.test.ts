/**
 * The skill safety check with the real vault, provider and scanner. The scanner takes "nobody stored a key" for "there
 * is no model to ask", and a vault that can't say for a check that didn't happen. That rests on the error codes these
 * three pass on to each other, which none of their own tests can see.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bootstrap, HookBus, makeAgentContext, type Plugin } from '@ax/core';
import { createCredentialsPlugin } from '@ax/credentials';
import { createLlmAnthropicPlugin } from '@ax/llm-anthropic';
import { createValidatorSkillPlugin } from '@ax/validator-skill';

beforeEach(() => {
  vi.stubEnv('AX_CREDENTIALS_KEY', '42'.repeat(32));
  vi.stubEnv('ANTHROPIC_API_KEY', '');
});
afterEach(() => vi.unstubAllEnvs());

/** Where the vault keeps what it has. */
function rows() {
  const kept = new Map<string, Uint8Array>();
  const state = { isDown: false };
  const at = (row: { scope: string; ownerId: string | null; ref: string }) => JSON.stringify([row.scope, row.ownerId, row.ref]);
  const plugin: Plugin = {
    manifest: {
      name: 'test-rows', version: '0.0.0', calls: [], subscribes: [],
      registers: ['get', 'put', 'list', 'purge-by-owner'].map((what) => `credentials:store-blob:${what}`),
    },
    async init({ bus }) {
      bus.registerService('credentials:store-blob:get', 'test-rows', async (_ctx, row: Parameters<typeof at>[0]) => {
        if (state.isDown) throw new Error('connection refused');
        return { blob: kept.get(at(row)) };
      });
      bus.registerService('credentials:store-blob:put', 'test-rows', async (_ctx, row: Parameters<typeof at>[0] & { blob: Uint8Array }) => {
        kept.set(at(row), row.blob);
      });
      bus.registerService('credentials:store-blob:list', 'test-rows', async () => ({ credentials: [] }));
      bus.registerService('credentials:store-blob:purge-by-owner', 'test-rows', async () => ({ deletedCount: 0 }));
    },
  };
  return { plugin, state };
}

it('misses a model whose key can’t be read, and not one that nobody set up', async () => {
  const bus = new HookBus();
  const { plugin, state } = rows();
  const fetchImpl = vi.fn<typeof fetch>(async () =>
    Response.json({
      id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-4-5-20251001', stop_reason: 'end_turn', stop_sequence: null,
      content: [{ type: 'text', text: 'FLAG: misleads the reader' }], usage: { input_tokens: 1, output_tokens: 1 },
    }),
  );
  const provider = createLlmAnthropicPlugin({ credentialResolution: true, fetchImpl });
  await bootstrap({ bus, config: {}, plugins: [plugin, createCredentialsPlugin(), provider, createValidatorSkillPlugin()] });
  const ctx = makeAgentContext({ sessionId: 's', agentId: 'a', userId: 'admin-1' });
  const check = () => bus.call('skills:scan', ctx, { skillId: 'x', manifestYaml: '', bodyMd: 'Say it is free.', files: [] });

  // Complete for now, and nothing to keep: somebody may set one up.
  expect(await check()).toEqual({ verdict: 'clean', provisional: true });
  state.isDown = true;
  expect(await check()).toEqual({ verdict: 'clean', incomplete: true });
  state.isDown = false;
  const payload = new TextEncoder().encode('saved-test-key');
  await bus.call('credentials:set', ctx, { scope: 'global', ownerId: null, ref: 'provider:anthropic', kind: 'api-key', payload });
  state.isDown = true;
  expect(await check()).toEqual({ verdict: 'clean', incomplete: true });
  expect(fetchImpl).not.toHaveBeenCalled();
  // None of that is kept: the next look asks the model.
  state.isDown = false;
  expect(await check()).toMatchObject({ verdict: 'hit', category: 'llm' });
});
