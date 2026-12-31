// Pure translators between our canonical `LlmCallInput`/`LlmCallOutput` and
// the Anthropic SDK's `messages.create` request/response shapes. Keeping
// these in their own file means we can unit-test them without ever touching
// the network or constructing a real client.

import type Anthropic from '@anthropic-ai/sdk';
import {
  PluginError,
  type LlmCallInput,
  type LlmCallOutput,
  type ReasoningEffort,
} from '@ax/core';
import type { LlmAnthropicConfig } from './plugin.js';

export const DEFAULT_MODEL = 'claude-haiku-4-5-20251001';
export const DEFAULT_MAX_TOKENS = 4096;

/**
 * The older models, which take a thinking budget and accept a temperature:
 * Claude 3.x, and Opus, Sonnet and Haiku 4, 4.0, 4.1 and 4.5.
 *
 * A closed list on purpose. A model that is not on it is treated as current,
 * so the next release works without a change here. From 4.7 on, a model
 * refuses both. 4.6 would still take them, and is treated as current anyway:
 * it takes an effort too, and its budget is deprecated.
 */
const THINKING_BUDGET_MODELS = /^claude-(?:3-.+|(?:opus|sonnet|haiku)-4(?:-[015])?(?:-\d{8})?)$/;

export function takesThinkingBudget(model: string): boolean {
  return THINKING_BUDGET_MODELS.test(model);
}

/**
 * Tokens set aside for thinking at each rung of our `ReasoningEffort` ladder.
 * They go on top of the caller's `maxTokens`, because thinking counts in
 * `max_tokens`.
 *
 * On an older model, `low` and up are also the thinking budget itself. 1024 is
 * the smallest budget the API accepts, which is what makes it `'low'`.
 * `'minimal'` sends nothing there: thinking is off unless asked for, and
 * `thinking: {type:'disabled'}` would 400 on a model that has no thinking.
 *
 * A current model gets no budget. It takes `output_config.effort`, whose
 * floor is `'low'`, so `'minimal'` is sent as that.
 */
const THINKING_TOKENS: Readonly<Record<ReasoningEffort, number>> = Object.freeze({
  minimal: 1024,
  low: 1024,
  medium: 4096,
  high: 16384,
});

const KNOWN_STOP_REASONS = new Set<LlmCallOutput['stopReason']>([
  'end_turn',
  'max_tokens',
  'tool_use',
  'stop_sequence',
]);

export function toAnthropicRequest(
  input: LlmCallInput,
  cfg: LlmAnthropicConfig,
): Anthropic.MessageCreateParamsNonStreaming {
  const model = input.model ?? cfg.defaultModel ?? DEFAULT_MODEL;
  const older = takesThinkingBudget(model);
  const req: Anthropic.MessageCreateParamsNonStreaming = {
    model,
    max_tokens: input.maxTokens ?? cfg.defaultMaxTokens ?? DEFAULT_MAX_TOKENS,
    messages: input.messages.map((m) => ({ role: m.role, content: m.content })),
  };
  if (input.system !== undefined) req.system = input.system;
  // Models from 4.7 on answer 400 to a temperature, so only older ones than 4.6 get it.
  if (older && input.temperature !== undefined) req.temperature = input.temperature;

  const effort = input.reasoningEffort;
  if (effort === undefined) return req;
  // Own-property lookup, the same hygiene `@ax/llm-openrouter`'s
  // `mapFinishReason` uses: `Object.freeze` does not stop a prototype walk,
  // so a caller that got past the type (plain JS, a JSON-decoded config) and
  // passed 'constructor' would otherwise put a FUNCTION in the request and
  // NaN in `max_tokens` — a corrupt request, which is the one outcome
  // worse than a rejected one.
  if (!Object.prototype.hasOwnProperty.call(THINKING_TOKENS, effort)) {
    // Refuse rather than quietly drop the caller's request. An unrecognized
    // rung is a caller bug — TypeScript rejects it, so only plain JS or a
    // JSON-decoded config can get here — and the sibling provider is loud
    // about it too: @ax/llm-openrouter forwards whatever it was given and
    // OpenRouter answers 400. Degrading to a no-op here would make the same
    // bug silent on one provider and loud on the other, which is exactly the
    // kind of asymmetry nobody discovers until it matters.
    throw new PluginError({
      code: 'invalid-payload',
      plugin: '@ax/llm-anthropic',
      hookName: 'llm:call:anthropic',
      message: `unknown reasoningEffort ${JSON.stringify(effort)} — expected 'minimal', 'low', 'medium' or 'high'`,
    });
  }
  const tokens = THINKING_TOKENS[effort];

  if (!older) {
    if (effort === 'minimal') {
      req.output_config = { effort: 'low' };
    } else {
      req.thinking = { type: 'adaptive' };
      req.output_config = { effort };
    }
    req.max_tokens += tokens;
    return req;
  }

  if (effort === 'minimal') return req;
  req.thinking = { type: 'enabled', budget_tokens: tokens };
  // The API requires max_tokens > budget_tokens, STRICTLY, and the caller's
  // `maxTokens` is an allowance for the ANSWER — it was never sized to also
  // cover thinking. Spending the budget on top of it keeps the caller's
  // stated intent intact; capping at their number instead would either 400
  // (budget >= max) or silently leave no room for a reply. The `max(_, 1)`
  // is what keeps `maxTokens: 0` from landing exactly ON the budget and
  // tripping that strict inequality.
  req.max_tokens = tokens + Math.max(req.max_tokens, 1);
  // Anthropic rejects a temperature other than 1 alongside extended
  // thinking. The caller asked for thinking explicitly and for a temperature
  // only incidentally, so the temperature is what gives way.
  delete req.temperature;
  return req;
}

export function fromAnthropicResponse(res: Anthropic.Message): LlmCallOutput {
  const text = res.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('');
  return {
    text,
    stopReason: mapStopReason(res.stop_reason),
    usage: {
      inputTokens: res.usage.input_tokens,
      outputTokens: res.usage.output_tokens,
    },
  };
}

function mapStopReason(reason: Anthropic.StopReason | null): LlmCallOutput['stopReason'] {
  if (reason === null) return 'unknown';
  if (KNOWN_STOP_REASONS.has(reason as LlmCallOutput['stopReason'])) {
    return reason as LlmCallOutput['stopReason'];
  }
  // Provider-specific values like 'pause_turn' or 'refusal' collapse to
  // 'unknown' so subscribers can stay exhaustive.
  return 'unknown';
}
