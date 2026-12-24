import { isOutsiderTurn, isOwnerlessId } from '@ax/core';
import { SkillOpenRequestSchema, SkillOpenResponseSchema } from '@ax/ipc-protocol';
import {
  hookFault,
  internalError,
  logInternalError,
  notFound,
  validationError,
  zodSummary,
} from '../errors.js';
import type { ActionHandler } from './types.js';

// ---------------------------------------------------------------------------
// POST /skill.open: the text of one skill on this turn's list.
//
// `skills:open` works out the same list `/skill.list` gave and looks the id up
// on it, on every request. So knowing an id gets a runner nothing: a private
// skill can't be opened from an outsider's session, or from anyone else's. Like
// the list, the person and `outsider` come from the session, never the body.
//
// Every id that isn't on the list gets the same 404, which doesn't repeat it.
// ---------------------------------------------------------------------------

interface SkillsOpenInput {
  userId: string;
  outsider: boolean;
  id: string;
}

export const skillOpenHandler: ActionHandler = async (rawPayload, ctx, bus) => {
  const parsed = SkillOpenRequestSchema.safeParse(rawPayload);
  if (!parsed.success) {
    return validationError(`skill.open: ${zodSummary(parsed.error)}`);
  }
  if (isOwnerlessId(ctx.userId) || !bus.hasService('skills:open')) {
    return notFound('not found');
  }

  const { id } = parsed.data;
  let opened: unknown;
  try {
    opened = await bus.call<SkillsOpenInput, unknown>('skills:open', ctx, {
      userId: ctx.userId,
      outsider: isOutsiderTurn(ctx),
      id,
    });
  } catch (err) {
    return hookFault(ctx.logger, 'skill.open', err, { skillId: id });
  }

  const answer = SkillOpenResponseSchema.safeParse(opened);
  if (!answer.success) {
    logInternalError(
      ctx.logger,
      'skill.open',
      new Error(`response shape drift: ${zodSummary(answer.error)}`),
    );
    return internalError();
  }
  return { status: 200, body: answer.data };
};
