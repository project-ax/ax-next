import { isOutsiderTurn, isOwnerlessId } from '@ax/core';
import { SkillListRequestSchema, SkillListResponseSchema } from '@ax/ipc-protocol';
import { hookFault, internalError, logInternalError, validationError, zodSummary } from '../errors.js';
import type { ActionHandler } from './types.js';

// ---------------------------------------------------------------------------
// POST /skill.list: the skills of the turn this runner is working on.
//
// Who the turn runs for, and whether an outsider asked, come from `ctx`, which
// the listener stamps from the session's own record. The body has to be empty,
// so a runner can't ask as someone else. @ax/skills decides what the two mean.
//
// A session with no owner has nobody's skills, and a deployment without
// @ax/skills has none at all. Both answer with an empty list, so the chat
// starts as it would for someone who has no skills.
// ---------------------------------------------------------------------------

interface SkillsForTurnInput {
  userId: string;
  outsider: boolean;
}

export const skillListHandler: ActionHandler = async (rawPayload, ctx, bus) => {
  const parsed = SkillListRequestSchema.safeParse(rawPayload);
  if (!parsed.success) {
    return validationError(`skill.list: ${zodSummary(parsed.error)}`);
  }
  if (isOwnerlessId(ctx.userId) || !bus.hasService('skills:for-turn')) {
    return { status: 200, body: { skills: [] } };
  }

  let listed: unknown;
  try {
    listed = await bus.call<SkillsForTurnInput, unknown>('skills:for-turn', ctx, {
      userId: ctx.userId,
      outsider: isOutsiderTurn(ctx),
    });
  } catch (err) {
    return hookFault(ctx.logger, 'skill.list', err);
  }

  // Parsing also drops what a runner has no use for: who shared a skill, whose
  // it is, and the connectors it names.
  const answer = SkillListResponseSchema.safeParse(listed);
  if (!answer.success) {
    logInternalError(
      ctx.logger,
      'skill.list',
      new Error(`response shape drift: ${zodSummary(answer.error)}`),
    );
    return internalError();
  }
  return { status: 200, body: answer.data };
};
