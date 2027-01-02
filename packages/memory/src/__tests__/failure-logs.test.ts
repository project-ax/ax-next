import { inspect } from 'node:util';
import { PluginError, type AgentContext, type LlmCallOutput } from '@ax/core';
import { afterEach, describe, expect, it } from 'vitest';

import { NO_CREDENTIAL_EVENT, NOTE_FAILED_EVENT, OBSERVER_FAILED_EVENT, OBSERVER_RUN_EVENT } from '../failure.js';
import { MEMORY_NOTE_TOOL_HOOK } from '../note-tool.js';
import { engineRecord, eventsNamed, makeMemoryHarness, type LoggedEvent, type MemoryHarness } from './harness.js';

/**
 * An error's message can quote a memory or a provider's reply, and the core
 * logger writes the message of an `err` field whole. So a line about a failure
 * has the codes of its error, and never the error.
 */

const QUOTED = 'Quillfern moves to Renton in May';
const broken = (code: string): PluginError =>
  new PluginError({ code, plugin: '@ax/made-up', hookName: 'made:up', message: `refused "${QUOTED}"` });
const CODES = { code: 'store-down', name: 'PluginError', hookName: 'made:up', plugin: '@ax/made-up' };

const CONV = 'conv-1';
const LEARNED = { about: 'acme', relation: 'office_city', value: 'Tacoma' };

let harness: MemoryHarness | undefined;
afterEach(async () => {
  await harness?.teardown();
  harness = undefined;
});

/** A chat with one exchange, which an extraction reads at its end. What `fails` matches throws. */
async function chat(
  fails: (hook: string, input: { about?: unknown; conversationId?: unknown }) => boolean,
  llm?: () => LlmCallOutput,
): Promise<{ h: MemoryHarness; ctx: AgentContext; end: () => Promise<void>; lines: (event: string) => LoggedEvent[] }> {
  const fact = { network: 'world', subject: LEARNED.about, predicate: LEARNED.relation, object: LEARNED.value, validStart: '2026-01-01T00:00:00Z', invalidatesPrevious: false };
  const extracted = (): LlmCallOutput => ({
    text: JSON.stringify({ facts: [fact] }),
    stopReason: 'end_turn',
    usage: { inputTokens: 1, outputTokens: 1 },
  });
  const h = await makeMemoryHarness({}, { llm: llm ?? extracted, storage: true });
  harness = h;
  const turn = (turnIndex: number, role: string, text: string): object => ({
    turnId: `${turnIndex}`,
    turnIndex,
    role,
    contentBlocks: [{ type: 'text', text }],
    createdAt: '2026-01-01T00:00:00Z',
  });
  h.bus.registerService('conversations:get', 'fake-conversations', async () => ({
    conversation: { title: null, origin: 'web' },
    turns: [turn(0, 'user', 'The Acme office is in Tacoma.'), turn(1, 'assistant', 'Noted.')],
  }));
  const call = h.bus.call.bind(h.bus);
  h.bus.call = (async (hook: string, ctx: AgentContext, input: unknown) => {
    if (fails(hook, (input ?? {}) as never)) throw broken('store-down');
    return call(hook, ctx, input);
  }) as typeof h.bus.call;
  const ctx = h.ctx({ conversationId: CONV });
  return {
    h,
    ctx,
    end: async () => {
      await h.bus.fire('chat:end', ctx, { outcome: { kind: 'complete', messages: [] } });
      await h.settleObserver();
    },
    lines: (event) => {
      expect(inspect(h.logs, { depth: null, showHidden: true })).not.toContain(QUOTED);
      return eventsNamed(h.logs, event);
    },
  };
}

const isTwinRead = (hook: string, input: { about?: unknown; conversationId?: unknown }): boolean =>
  hook === 'memory:facts:recall' && input.about !== undefined && input.conversationId === CONV;

describe('a log line about a failure has its codes and not its message', () => {
  it('an extraction that threw', async () => {
    const { end, lines } = await chat((hook) => hook === 'conversations:get');
    await end();
    expect(lines(OBSERVER_FAILED_EVENT).map(({ level, bindings }) => [level, bindings])).toEqual([
      ['warn', { ...CODES, agentId: 'agent-1', reason: 'observer-threw', trigger: 'chat-end' }],
    ]);
  });

  it('a missing key', async () => {
    const { end, lines } = await chat(
      () => false,
      () => {
        throw broken('no-made-up-credential');
      },
    );
    await end();
    const [line, ...more] = lines(NO_CREDENTIAL_EVENT);
    expect(more).toEqual([]);
    expect(line!.level).toBe('error');
    expect(line!.bindings).toMatchObject({ agentId: 'agent-1', path: 'observer', remedy: expect.any(String) });
    // Behind the bus the code is one level down.
    expect([line!.bindings.code, line!.bindings.causeCode]).toContain('no-made-up-credential');
    expect(line!.bindings).not.toHaveProperty('err');
  });

  it('a place in the chat that could not be saved', async () => {
    const { end, lines } = await chat((hook) => hook === 'storage:set');
    await end();
    expect(lines(OBSERVER_RUN_EVENT).at(-1)!.bindings).toMatchObject({ outcome: 'recorded', recorded: 1 });
    expect(lines(OBSERVER_FAILED_EVENT).map(({ level, bindings }) => [level, bindings])).toEqual([
      ['warn', { ...CODES, agentId: 'agent-1', reason: 'cursor-write-failed', trigger: 'chat-end' }],
    ]);
  });

  it('a look for the same memory that failed, in an extraction', async () => {
    const { h, end, lines } = await chat(isTwinRead);
    await engineRecord(h.bus, h.ctx(), [
      { ...LEARNED, when: '2026-01-01T00:00:00Z', ownerUserId: 'user-alice', conversationId: CONV, provenance: 'agent' },
    ]);
    await end();
    const [line, ...more] = lines(OBSERVER_FAILED_EVENT);
    expect(more).toEqual([]);
    expect(line!.level).toBe('warn');
    expect(line!.bindings).toMatchObject({ ...CODES, reason: 'twin-check-failed' });
    expect(line!.bindings).not.toHaveProperty('err');
  });

  it('and for a note', async () => {
    const { h, ctx, lines } = await chat(isTwinRead);
    expect(await h.bus.call(MEMORY_NOTE_TOOL_HOOK, ctx, { input: LEARNED })).toEqual({ ok: true });
    expect(lines(NOTE_FAILED_EVENT).map(({ level, bindings }) => [level, bindings])).toEqual([
      ['warn', { ...CODES, agentId: 'agent-1', path: 'note', reason: 'twin-check-failed' }],
    ]);
  });
});
