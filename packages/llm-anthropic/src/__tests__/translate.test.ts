import { describe, expect, it } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { PluginError, type LlmCallInput } from '@ax/core';
import { fromAnthropicResponse, takesThinkingBudget, toAnthropicRequest } from '../translate.js';

describe('toAnthropicRequest', () => {
  it('uses the default model and the input maxTokens, copies messages through', () => {
    const req = toAnthropicRequest(
      { messages: [{ role: 'user', content: 'hello' }], maxTokens: 32 },
      {},
    );
    expect(req).toEqual({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 32,
      messages: [{ role: 'user', content: 'hello' }],
    });
  });

  it('honors cfg.defaultModel when input.model is unset', () => {
    const req = toAnthropicRequest(
      { messages: [{ role: 'user', content: 'hi' }] },
      { defaultModel: 'override-model' },
    );
    expect(req.model).toBe('override-model');
  });

  it('lets input.model override cfg.defaultModel', () => {
    const req = toAnthropicRequest(
      { model: 'caller-model', messages: [{ role: 'user', content: 'hi' }] },
      { defaultModel: 'cfg-model' },
    );
    expect(req.model).toBe('caller-model');
  });

  it('falls back to cfg.defaultMaxTokens, then to the package default', () => {
    const a = toAnthropicRequest(
      { messages: [{ role: 'user', content: 'hi' }] },
      { defaultMaxTokens: 128 },
    );
    expect(a.max_tokens).toBe(128);

    const b = toAnthropicRequest({ messages: [{ role: 'user', content: 'hi' }] }, {});
    expect(b.max_tokens).toBe(4096);
  });

  it('passes through system when set, omits when unset', () => {
    const withSystem = toAnthropicRequest(
      { system: 'you are a robot', messages: [{ role: 'user', content: 'hi' }] },
      {},
    );
    expect(withSystem.system).toBe('you are a robot');

    const without = toAnthropicRequest({ messages: [{ role: 'user', content: 'hi' }] }, {});
    expect(without.system).toBeUndefined();
  });

  it('passes through temperature when set, omits when unset', () => {
    const withTemp = toAnthropicRequest(
      { temperature: 0.2, messages: [{ role: 'user', content: 'hi' }] },
      {},
    );
    expect(withTemp.temperature).toBe(0.2);

    const without = toAnthropicRequest({ messages: [{ role: 'user', content: 'hi' }] }, {});
    expect(without.temperature).toBeUndefined();
  });
});

describe('fromAnthropicResponse', () => {
  it('leaves thinking blocks OUT of the text', () => {
    // Newly reachable as of TASK-348: before `reasoningEffort` existed no
    // caller could ask for extended thinking, so no `llm:call:anthropic`
    // response could contain a thinking block. Now that low/medium/high
    // enable one, the existing text-block filter is load-bearing — leaking
    // the model's scratchpad into `text` would hand every caller a body its
    // parser never expected (the orchestrator's op parser included).
    const res = makeMessage({
      content: [
        { type: 'thinking', thinking: 'let me consider...', signature: 'sig' },
        { type: 'text', text: 'The answer.' },
      ] as unknown as Anthropic.ContentBlock[],
      stop_reason: 'end_turn',
      usage: { input_tokens: 5, output_tokens: 3 },
    });
    expect(fromAnthropicResponse(res).text).toBe('The answer.');
  });

  it('extracts text and usage from a single text-block response', () => {
    const res = makeMessage({
      content: [{ type: 'text', text: 'Hello' } as Anthropic.TextBlock],
      stop_reason: 'end_turn',
      usage: { input_tokens: 5, output_tokens: 3 },
    });
    expect(fromAnthropicResponse(res)).toEqual({
      text: 'Hello',
      stopReason: 'end_turn',
      usage: { inputTokens: 5, outputTokens: 3 },
    });
  });

  it('concatenates multiple text blocks with no separator', () => {
    const res = makeMessage({
      content: [
        { type: 'text', text: 'Hello' } as Anthropic.TextBlock,
        { type: 'text', text: 'World' } as Anthropic.TextBlock,
      ],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 2 },
    });
    expect(fromAnthropicResponse(res).text).toBe('HelloWorld');
  });

  it('skips non-text blocks (e.g. tool_use) and concatenates the text either side', () => {
    const res = makeMessage({
      content: [
        { type: 'text', text: 'A' } as Anthropic.TextBlock,
        { type: 'tool_use', id: 't1', name: 'do_thing', input: {} } as unknown as Anthropic.ContentBlock,
        { type: 'text', text: 'B' } as Anthropic.TextBlock,
      ],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 2 },
    });
    expect(fromAnthropicResponse(res).text).toBe('AB');
  });

  it('maps stop_reason: null to stopReason: "unknown"', () => {
    const res = makeMessage({
      content: [{ type: 'text', text: 'x' } as Anthropic.TextBlock],
      stop_reason: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    });
    expect(fromAnthropicResponse(res).stopReason).toBe('unknown');
  });

  it('maps stop_reason: "tool_use" through verbatim', () => {
    const res = makeMessage({
      content: [{ type: 'text', text: 'x' } as Anthropic.TextBlock],
      stop_reason: 'tool_use',
      usage: { input_tokens: 0, output_tokens: 0 },
    });
    expect(fromAnthropicResponse(res).stopReason).toBe('tool_use');
  });

  it('maps stop_reason: "max_tokens" and "stop_sequence" through verbatim', () => {
    const a = fromAnthropicResponse(
      makeMessage({
        content: [{ type: 'text', text: 'x' } as Anthropic.TextBlock],
        stop_reason: 'max_tokens',
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    );
    expect(a.stopReason).toBe('max_tokens');

    const b = fromAnthropicResponse(
      makeMessage({
        content: [{ type: 'text', text: 'x' } as Anthropic.TextBlock],
        stop_reason: 'stop_sequence',
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    );
    expect(b.stopReason).toBe('stop_sequence');
  });

  it('maps unrecognized provider-specific stop reasons (e.g. "pause_turn", "refusal") to "unknown"', () => {
    const a = fromAnthropicResponse(
      makeMessage({
        content: [{ type: 'text', text: 'x' } as Anthropic.TextBlock],
        stop_reason: 'pause_turn' as Anthropic.StopReason,
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    );
    expect(a.stopReason).toBe('unknown');

    const b = fromAnthropicResponse(
      makeMessage({
        content: [{ type: 'text', text: 'x' } as Anthropic.TextBlock],
        stop_reason: 'refusal' as Anthropic.StopReason,
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    );
    expect(b.stopReason).toBe('unknown');
  });
});

// ---------------------------------------------------------------------------
// Helper: construct a minimum-viable Anthropic.Message for the translator. We
// only set the fields the translator reads; the SDK's Message type carries a
// pile of provider metadata we don't care about here.
// ---------------------------------------------------------------------------
function makeMessage(opts: {
  content: Anthropic.ContentBlock[];
  stop_reason: Anthropic.StopReason | null;
  usage: { input_tokens: number; output_tokens: number };
}): Anthropic.Message {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-4-5-20251001',
    content: opts.content,
    stop_reason: opts.stop_reason,
    stop_sequence: null,
    usage: {
      input_tokens: opts.usage.input_tokens,
      output_tokens: opts.usage.output_tokens,
      cache_creation_input_tokens: null,
      cache_read_input_tokens: null,
      server_tool_use: null,
      service_tier: null,
    },
  } as unknown as Anthropic.Message;
}

// ---------------------------------------------------------------------------
// reasoningEffort — TASK-348. These tests run on the default model, an older
// one, which takes an explicit thinking BUDGET. So the ladder maps onto token
// counts, and `'minimal'` is the ABSENCE of the field. Current models take an
// effort instead; see the describe block below.
// ---------------------------------------------------------------------------
describe('toAnthropicRequest — reasoningEffort', () => {
  it("omits `thinking` ENTIRELY for 'minimal' — absence IS Anthropic's floor", () => {
    const req = toAnthropicRequest(
      { messages: [{ role: 'user', content: 'hi' }], maxTokens: 512, reasoningEffort: 'minimal' },
      {},
    );
    // Negative space on purpose. `thinking: {type:'disabled'}` would ALSO read
    // as "don't think", but it 400s on models that don't support the parameter
    // at all, and the floor rung must degrade rather than fail the call.
    expect('thinking' in req).toBe(false);
    // And it must not disturb anything else while doing nothing.
    expect(req.max_tokens).toBe(512);
  });

  it('omits `thinking` when no effort is requested', () => {
    const req = toAnthropicRequest({ messages: [{ role: 'user', content: 'hi' }] }, {});
    expect('thinking' in req).toBe(false);
  });

  it.each([
    ['low', 1024],
    ['medium', 4096],
    ['high', 16384],
  ] as const)('maps %s to an enabled thinking budget of %i tokens', (effort, budget) => {
    const req = toAnthropicRequest(
      { messages: [{ role: 'user', content: 'hi' }], maxTokens: 512, reasoningEffort: effort },
      {},
    );
    expect(req.thinking).toEqual({ type: 'enabled', budget_tokens: budget });
  });

  it('raises max_tokens above the thinking budget instead of 400ing', () => {
    // Anthropic requires max_tokens > budget_tokens. The caller asked for 512
    // tokens of ANSWER; the thinking budget is spent on top of that, so the
    // cap becomes budget + the caller's ask rather than silently capping the
    // answer at zero.
    const req = toAnthropicRequest(
      { messages: [{ role: 'user', content: 'hi' }], maxTokens: 512, reasoningEffort: 'high' },
      {},
    );
    expect(req.max_tokens).toBe(16384 + 512);
    expect(req.max_tokens).toBeGreaterThan(16384);
  });

  it('drops temperature when thinking is enabled — the API rejects both together', () => {
    const req = toAnthropicRequest(
      {
        messages: [{ role: 'user', content: 'hi' }],
        maxTokens: 512,
        temperature: 0.2,
        reasoningEffort: 'low',
      },
      {},
    );
    expect('temperature' in req).toBe(false);
  });

  it('REFUSES an unrecognized rung rather than building a broken request', () => {
    // Only reachable from plain JS or a JSON-decoded config — TypeScript
    // rejects it. 'constructor' specifically: `Object.freeze` does not stop a
    // prototype walk, so an unguarded index would put a FUNCTION in
    // `budget_tokens` and NaN in `max_tokens` — a corrupt request rather than
    // a rejected one.
    //
    // It throws instead of degrading so that the SAME caller bug is loud on
    // both providers: @ax/llm-openrouter forwards the value and OpenRouter
    // answers 400.
    const build = (): unknown =>
      toAnthropicRequest(
        {
          messages: [{ role: 'user', content: 'hi' }],
          maxTokens: 512,
          reasoningEffort: 'constructor' as unknown as 'high',
        },
        {},
      );
    expect(build).toThrow(PluginError);
    expect(build).toThrow(/unknown reasoningEffort "constructor"/);
  });

  it('keeps max_tokens STRICTLY above the budget even when the caller asks for 0', () => {
    // Anthropic requires max_tokens > budget_tokens, strictly. `maxTokens: 0`
    // is nullish-coalescing-proof (0 ?? d === 0), so without the floor the cap
    // would land exactly ON the budget and the API would reject the call.
    const req = toAnthropicRequest(
      { messages: [{ role: 'user', content: 'hi' }], maxTokens: 0, reasoningEffort: 'low' },
      {},
    );
    expect(req.max_tokens).toBeGreaterThan(1024);
  });

  it("keeps temperature for 'minimal', which enables nothing", () => {
    const req = toAnthropicRequest(
      {
        messages: [{ role: 'user', content: 'hi' }],
        maxTokens: 512,
        temperature: 0.2,
        reasoningEffort: 'minimal',
      },
      {},
    );
    expect(req.temperature).toBe(0.2);
  });
});

// ---------------------------------------------------------------------------
// Claude 4.7 and newer refuse a thinking budget and a temperature. They take
// adaptive thinking and `output_config.effort` instead. 4.6 takes either, and
// is treated like them on purpose.
// ---------------------------------------------------------------------------
describe('takesThinkingBudget', () => {
  it.each([
    'claude-3-5-sonnet-20241022', 'claude-3-7-sonnet-latest', 'claude-opus-4-20250514', 'claude-sonnet-4-0',
    'claude-opus-4-1', 'claude-opus-4-1-20250805', 'claude-sonnet-4-5', 'claude-haiku-4-5-20251001', 'claude-opus-4-5-20251101',
  ])('%s takes a thinking budget', (model) => expect(takesThinkingBudget(model)).toBe(true));

  it.each([
    'claude-opus-4-6', 'claude-sonnet-4-6', 'claude-opus-4-7', 'claude-opus-4-8', 'claude-opus-5', 'claude-sonnet-5',
    'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-something-9',
  ])('%s takes an effort', (model) => expect(takesThinkingBudget(model)).toBe(false));
});

describe('toAnthropicRequest — current models', () => {
  const ask = (o: Partial<LlmCallInput>) =>
    toAnthropicRequest({ model: 'claude-sonnet-5-6', messages: [{ role: 'user', content: 'hi' }], maxTokens: 512, ...o }, {});

  it('asks a current model for an effort', () => {
    expect(ask({ reasoningEffort: 'low', temperature: 0, maxTokens: 16_000 })).toEqual({
      model: 'claude-sonnet-5-6', max_tokens: 17_024, messages: [{ role: 'user', content: 'hi' }],
      thinking: { type: 'adaptive' }, output_config: { effort: 'low' },
    });
    expect(ask({ reasoningEffort: 'medium' }).max_tokens).toBe(512 + 4096);
  });

  it("'minimal' on a current model is effort low, with no thinking field", () => {
    const req = ask({ reasoningEffort: 'minimal' });
    expect(req.output_config).toEqual({ effort: 'low' });
    expect('thinking' in req).toBe(false);
    expect(req.max_tokens).toBe(512 + 1024);
  });

  it('never sends a current model a temperature', () => expect('temperature' in ask({ temperature: 0.2 })).toBe(false));

  it('refuses an unknown rung on a current model too', () =>
    expect(() => ask({ reasoningEffort: 'constructor' as never })).toThrow(expect.objectContaining({ code: 'invalid-payload' })));
});
