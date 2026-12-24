import {
  SKILL_PROPOSE_REASON_MAX,
  SkillProposeRequestSchema,
  SkillProposeResponseSchema,
  type SkillProposeRequest,
  type SkillProposeResponse,
} from '@ax/ipc-protocol';
import {
  hookFault,
  hookRejected,
  internalError,
  logInternalError,
  validationError,
  zodSummary,
} from '../errors.js';
import { clampCodeUnits, isOutsiderTurn, isOwnerlessId } from '@ax/core';
import type { ActionHandler } from './types.js';

// ---------------------------------------------------------------------------
// POST /skill.propose: the agent offers its person a skill. `skills:propose`
// checks and scans it, and keeps it until they answer. Nothing is saved here.
//
// Who it is for, which agent and chat it comes from, and whether a routine is
// running are on `ctx`, which the IPC server stamped from the session behind the
// bearer token. The body can't name any of them, so a runner can't put a skill
// in front of somebody else.
//
// The draft is UNTRUSTED model output, so nothing of it goes into a log line:
// `hookFault` writes codes only.
// ---------------------------------------------------------------------------

/** What an agent others can use is told when it has an idea of its own. */
const NOT_ONLY_THEIRS =
  'Other people can use this agent, so it can’t suggest skills. Nothing was offered. Don’t try again, and carry on without it.';

/** As `agents:list-personal-owners` answers it. A missing `usedByOthers` means nobody could say. */
interface PersonalAgents {
  agents: Array<{ agentId: string; ownerUserId: string; usedByOthers?: boolean }>;
}

interface SkillsProposeOutput {
  status: 'offered' | 'refused';
  reason?: string;
  next?: string;
}

export const skillProposeHandler: ActionHandler = async (rawPayload, ctx, bus) => {
  const parsed = SkillProposeRequestSchema.safeParse(rawPayload);
  if (!parsed.success) {
    return validationError(`skill.propose: ${zodSummary(parsed.error)}`);
  }
  // A session with no owner (canary / `serve` / pre-9.5) has nobody to offer a
  // skill to. `isOwnerlessId` is the kernel's single spelling of that, whichever
  // transport minted the stand-in (TASK-411).
  if (isOwnerlessId(ctx.userId) || isOwnerlessId(ctx.agentId)) {
    return validationError('skill.propose: session is not bound to a user+agent');
  }

  // TASK-1091: someone with no access to this agent is present. What they said
  // must not end up in front of its person as the agent's own idea, or be used
  // to see which skills they have. `source` is stamped by the IPC listener from
  // the session record, and one this build doesn't know is refused too. A
  // routine may offer: the weekly look-back's whole job is that. The
  // orchestrator also leaves skill_propose out of an external session's catalog;
  // this is the gate.
  if (isOutsiderTurn(ctx)) {
    return hookRejected(
      "skill.propose: a skill can't be offered while someone without access to this agent is in the conversation. Nothing was offered. Carry on without it.",
    );
  }

  let out: SkillsProposeOutput;
  try {
    // What a routine offers is the agent's own idea, out of its memory. The weekly
    // look-back only starts for an agent nobody else can use, but it can be shared
    // while the turn runs, and then other people's words can be in that memory too.
    // So we ask again here. (@ax/skills can't: @ax/agents calls it already.)
    if (ctx.source === 'routine' && bus.hasService('agents:list-personal-owners')) {
      const { agents } = await bus.call<Record<string, never>, PersonalAgents>('agents:list-personal-owners', ctx, {});
      const onlyTheirs = agents.some(
        (a) => a.agentId === ctx.agentId && a.ownerUserId === ctx.userId && a.usedByOthers === false,
      );
      if (!onlyTheirs) {
        return { status: 200, body: { status: 'refused', reason: NOT_ONLY_THEIRS } satisfies SkillProposeResponse };
      }
    }
    out = await bus.call<SkillProposeRequest, SkillsProposeOutput>('skills:propose', ctx, parsed.data);
  } catch (err) {
    return hookFault(ctx.logger, 'skill.propose', err);
  }

  const answer = SkillProposeResponseSchema.safeParse({
    status: out.status,
    // A reason can name a file of the draft's: clamp to the wire cap, so an
    // over-long one still arrives as this answer, not as a 500 (TASK-781).
    ...(out.reason === undefined ? {} : { reason: clampCodeUnits(out.reason, SKILL_PROPOSE_REASON_MAX) }),
    ...(out.next === undefined ? {} : { next: clampCodeUnits(out.next, SKILL_PROPOSE_REASON_MAX) }),
  });
  if (!answer.success) {
    logInternalError(ctx.logger, 'skill.propose', new Error(`response shape drift: ${zodSummary(answer.error)}`));
    return internalError();
  }
  return { status: 200, body: answer.data };
};
