import {
  PRE_CALL_REJECT_REASON_MAX,
  ToolPreCallRequestSchema,
  ToolPreCallResponseSchema,
  type ToolCall,
} from '@ax/ipc-protocol';
import { clampCodeUnits, COULD_NOT_CHECK, isHold } from '@ax/core';
import { zodSummary,
  internalError,
  logInternalError,
  validationError,
} from '../errors.js';
import type { ActionHandler } from './types.js';

// ---------------------------------------------------------------------------
// POST /tool.pre-call
//
// Fires the `tool:pre-call` subscriber chain. Subscribers vote on whether the
// call proceeds:
//
//   - pass-through         → { verdict: 'allow', modifiedCall: <call> }
//   - modified             → { verdict: 'allow', modifiedCall: <modified> }
//   - vetoed (reject)      → { verdict: 'reject', reason }
//   - held (hold)          → { verdict: 'hold', decisionId, note }
//
// A `reject` is NOT a protocol error (not a 409) — it's a first-class answer:
// the pre-call hook's whole purpose is to vote, and "no" is an expected
// verdict. We always include `modifiedCall` on the allow path (cheap + the
// client needs it) rather than comparing input vs output deeply. `hold` is a
// `Rejection` subtype (see @ax/core's `Hold`) checked BEFORE the generic
// rejection branch so it isn't flattened into a plain deny.
// ---------------------------------------------------------------------------

export const toolPreCallHandler: ActionHandler = async (rawPayload, ctx, bus) => {
  const parsed = ToolPreCallRequestSchema.safeParse(rawPayload);
  if (!parsed.success) {
    return validationError(`tool.pre-call: ${zodSummary(parsed.error)}`);
  }

  const result = await bus.fire<ToolCall>('tool:pre-call', ctx, parsed.data.call);

  // A hold is a rejection subtype (see @ax/core's Hold). Check for it FIRST —
  // `result.rejected` is true for both, and the generic branch below would
  // otherwise flatten a hold into a deny, which is exactly the outcome `hold`
  // exists to avoid (a deny invites the model to route around it).
  if (isHold(result)) {
    const body = {
      verdict: 'hold' as const,
      decisionId: result.hold.decisionId,
      note: result.hold.note,
    };
    const checked = ToolPreCallResponseSchema.safeParse(body);
    if (!checked.success) {
      logInternalError(
        ctx.logger,
        'tool.pre-call',
        new Error(`response shape drift: ${zodSummary(checked.error)}`),
      );
      return internalError();
    }
    return { status: 200, body: checked.data };
  }

  if (result.rejected) {
    // This handler is the only thing that builds the `reject` arm, and any
    // `tool:pre-call` subscriber can put any string in `reason` — so the clamp
    // lives here, not in each subscriber. Too long becomes shorter, never a
    // 500: a deny must still read as this deny. `clampCodeUnits` never cuts a
    // surrogate pair in half.
    const body = {
      verdict: 'reject' as const,
      reason: clampCodeUnits(result.reason, PRE_CALL_REJECT_REASON_MAX),
      // The one code a runner acts on. Any other stays on this side.
      ...(result.code === COULD_NOT_CHECK ? { cause: 'unavailable' as const } : {}),
    };
    const checked = ToolPreCallResponseSchema.safeParse(body);
    if (!checked.success) {
      logInternalError(
        ctx.logger,
        'tool.pre-call',
        new Error(`response shape drift: ${zodSummary(checked.error)}`),
      );
      return internalError();
    }
    return { status: 200, body: checked.data };
  }

  const body = { verdict: 'allow' as const, modifiedCall: result.payload };
  const checked = ToolPreCallResponseSchema.safeParse(body);
  if (!checked.success) {
    logInternalError(
      ctx.logger,
      'tool.pre-call',
      new Error(`response shape drift: ${zodSummary(checked.error)}`),
    );
    return internalError();
  }
  return { status: 200, body: checked.data };
};
