import { PluginError, type AgentContext } from '@ax/core';

import { PLUGIN_NAME } from './plugin-name.js';

/**
 * The failure-event vocabulary for `@ax/memory`'s write path — design §6.4.
 *
 * ## Why every failure has to be an event
 *
 * The observer is fire-and-forget: it returns to `chat:end` immediately and
 * the extraction runs detached. `HookBus.fire` already swallows a subscriber
 * throw as a clean pass, and a detached promise's rejection is swallowed by
 * construction. So a failure inside this path is INVISIBLE unless it emits an
 * event — no turn fails, no caller notices, and the deployment quietly stops
 * remembering anything. The event is the only evidence.
 *
 * ## Why a missing credential is its own event
 *
 * Every `llm:call:<provider>` registrar throws `no-<provider>-credential`
 * when nothing resolves a key, and it throws PER CALL rather than at boot
 * (keys resolve per user, so a key stored in the credentials UI has to start
 * working without a redeploy). The cost of that design is that a host with no
 * key at all looks, to this catch block, exactly like a host whose provider
 * just 504'd.
 *
 * They are not the same. A 504 fixes itself; a missing credential does not,
 * and every turn until someone stores a key silently loses its memory. Hence
 * one distinct, greppable, alertable event — the "memory paused" state — at
 * `error` volume, while everything else stays a `warn`.
 *
 * ## Why this started as a copy of `@ax/memory-strata`'s `llm-failure.ts`
 *
 * Invariant 2: no cross-plugin imports. `@ax/memory` and `@ax/memory-strata`
 * were two plugins, with the hook bus the only thing between them, so this
 * was copied rather than imported. Strata was deleted in TASK-608; this is now
 * the only copy.
 *
 * The event NAMES were deliberately distinct (`memory_*`, not
 * `memory_strata_*`) so an operator reading a log could tell which plugin
 * produced the line — which still means an old `memory_strata_*` line in a
 * log predates TASK-608.
 */

/** The event every `@ax/memory` path emits when the cause is an absent credential. */
export const NO_CREDENTIAL_EVENT = 'memory_no_llm_credential';

/** The observer's own failure event, for every other cause. */
export const OBSERVER_FAILED_EVENT = 'memory_observer_failed';

/** The observer's audit line for a run that completed, successfully or not. */
export const OBSERVER_RUN_EVENT = 'memory_observer_run';

export const NOTE_FAILED_EVENT = 'memory_note_failed';

/** `memory_forget`, `memory_fix`, and a correction that couldn't be taken back, told apart by `path`. */
export const CHANGE_FAILED_EVENT = 'memory_change_failed';

/**
 * True when `err` is a provider's "no credential resolved" error.
 *
 * Matches on the error CODE shape (`no-<provider>-credential`) rather than a
 * list of providers, so a provider plugin added later is covered without
 * editing this file — the code shape is the providers' shared convention.
 */
export function isMissingCredential(err: unknown): boolean {
  return err instanceof PluginError && /^no-.+-credential$/.test(err.code);
}

/**
 * Pick the event name for a failure on the memory write path.
 *
 * `fallbackEvent` is the path's own event, kept for every other cause, so
 * this changes volume for exactly one class of failure.
 */
export function memoryFailureEvent(err: unknown, fallbackEvent: string): string {
  return isMissingCredential(err) ? NO_CREDENTIAL_EVENT : fallbackEvent;
}

/**
 * Extra fields worth carrying on the credential event: what broke and what to
 * do about it. An operator reading this line should not need the source.
 */
export function noCredentialFields(): Record<string, unknown> {
  return {
    remedy:
      'store a credential for this provider (credentials UI, or the provider env var) — ' +
      'until then memory extraction is paused and every turn loses its memory',
  };
}

export type MemoryNoteErrorCode = 'invalid-input' | 'forbidden' | 'memory-unavailable';

/** What the model reads for a failure no tool worded itself. */
export const FAILURE_MESSAGES: Record<MemoryNoteErrorCode, string> = {
  // Engine-side rejection: deliberately generic — the engine's own error text
  // is never relayed into model-visible output.
  'invalid-input':
    'memory rejected the statement (a field may be too long or contain control characters).',
  forbidden: "the person isn't allowed to write this agent's memory.",
  'memory-unavailable': "memory couldn't be reached right now; you may retry later.",
};

/** For a value marked never right that the person never saved themselves, so asking doesn't bring it back. */
export const NEVER_RIGHT_MESSAGE =
  'this was marked as never right. Undo under the earlier reply brings it back, or the Memory page.';

/** Where nobody is told that something was taken out of memory: with others there, or to somebody without access. */
export const NOT_THIS_HERE_MESSAGE = "this can't be saved from this conversation, whatever the wording.";

/**
 * For what the person took out of memory themselves: the agent has to ask them,
 * and `ask-first.ts` says whether it did. `again` is how to call the tool then:
 * as it was, because only what they were asked about is sure to go through. "Says
 * something", since a note can hold more than what was taken out.
 */
export function askFirstMessages(again: string): Record<'forgotten' | 'everything' | 'neverRight' | 'unknown', string> {
  const onlyAfterYes = `Only if they say yes in their next message, ${again}`;
  return {
    forgotten: `This says something the person had taken out of memory. Ask them whether to remember it again. ${onlyAfterYes}`,
    // "Forget all of" on the Memory page. A yes lets the agent learn about it again.
    everything: `The person had everything about this forgotten. Ask them whether you may remember things about it again. ${onlyAfterYes}`,
    neverRight: `This says something the person marked as never right. Ask them whether it is right after all. ${onlyAfterYes}`,
    // What is kept of the erased ones can't be read. Then a yes is all there is
    // to go by, and with it nothing they want remembered is lost.
    unknown: `It can't be checked whether the person had this forgotten. Ask them whether to remember it. ${onlyAfterYes}`,
  };
}

/**
 * A refusal authored by a memory tool. Its message is one of that tool's fixed
 * strings and never carries caller-supplied keys or values, so it is safe to
 * return to the model. `forbidden` for what the turn may not do at all.
 */
export class MemoryToolRefusal extends PluginError {
  readonly toolMessage: string;
  constructor(tool: string, toolMessage: string, code: 'invalid-payload' | 'forbidden' = 'invalid-payload') {
    super({
      code,
      plugin: PLUGIN_NAME,
      hookName: `tool:execute:${tool}`,
      message: `${tool} refused its input: ${toolMessage}`,
    });
    this.toolMessage = toolMessage;
  }
}

/**
 * Log why a memory tool didn't do what it was asked, and word it for the model.
 * A thrown error reaches the model redacted, so the answer is an `ok: false`
 * whose text must say on its own that nothing was done: `nothingDone`.
 */
export function toolFailure(
  ctx: AgentContext,
  err: unknown,
  path: 'note' | 'forget' | 'fix',
  event: string,
  nothingDone: string,
): { ok: false; error: MemoryNoteErrorCode; message: string } {
  const error: MemoryNoteErrorCode =
    err instanceof PluginError && err.code === 'invalid-payload'
      ? 'invalid-input'
      : err instanceof PluginError && err.code === 'forbidden'
        ? 'forbidden'
        : 'memory-unavailable';
  // A refusal the tool makes on purpose (a note about a person the turn
  // files nowhere, a conversation memory may not learn from) is a
  // decision, not a failure: info, so a "remember off" channel isn't a
  // stream of warns. Everything else, a resolver's own `forbidden`
  // included, stays warn.
  const deliberate = err instanceof MemoryToolRefusal && err.code === 'forbidden';
  try {
    ctx.logger[isMissingCredential(err) ? 'error' : deliberate ? 'info' : 'warn'](
      memoryFailureEvent(err, event),
      {
        agentId: ctx.agentId,
        path,
        reason: error,
        // Which hook faulted and how, never the message. Only for this
        // plugin's own errors: their code and hook are fixed strings,
        // while another plugin's code is text we don't control.
        ...(err instanceof PluginError && err.plugin === PLUGIN_NAME
          ? { code: err.code, hookName: err.hookName }
          : {}),
      },
    );
  } catch {
    // A logger that throws must not fail the tool either.
  }
  const detail = err instanceof MemoryToolRefusal ? err.toolMessage : FAILURE_MESSAGES[error];
  return { ok: false, error, message: `${nothingDone} ${detail}` };
}
