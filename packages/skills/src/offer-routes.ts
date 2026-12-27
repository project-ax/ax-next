import type { HookBus } from '@ax/core';
import { z } from 'zod';
import { forbidden, orDeny, readBody, refuse, signedIn, type Handler } from './_routes-shared.js';
import type { Offers } from './offers.js';
import { COULDNT_SAVE } from './skill-text.js';
import type { OfferRefusal, SkillsOffersOutput } from './types.js';

// ---------------------------------------------------------------------------
// The routes behind the card for a skill an agent offered, for anyone signed in.
//
//   GET  /api/skill-offers                  what your agents offered you, still waiting
//   GET  /api/skill-offers/:offerId/files   what is in the extra files of one
//   POST /api/skill-offers/:offerId         save it, as it is or as you changed it, or don't
//
// One that was made to someone else is a 404, like one that doesn't exist, ran
// out, or was replaced by a newer version. The files of one you answered are too.
// ---------------------------------------------------------------------------

const answerBodySchema = z
  .object({
    answer: z.enum(['save', 'no']),
    edit: z.object({ title: z.string(), description: z.string(), steps: z.string() }).strict().optional(),
    anyway: z.enum(['unsafe', 'unchecked']).optional(),
  })
  .strict();

/** The statuses `PUT /api/skills/:id` uses. `forbidden` has an answer of its own. */
const STATUS: Record<Exclude<OfferRefusal, 'forbidden'>, number> = {
  'invalid-title': 400,
  'invalid-description': 400,
  'invalid-steps': 400,
  'title-taken': 409,
  changed: 409,
  unsafe: 422,
  unchecked: 422,
  'invalid-payload': 400,
};

export function createOfferHandlers({ bus, offers }: { bus: HookBus; offers: Offers }): Record<'list' | 'files' | 'answer', Handler> {
  return {
    async list(req, res) {
      const who = await signedIn(bus, req, res);
      if (who === null) return;
      const body: SkillsOffersOutput = { offers: await offers.list(who.userId) };
      res.status(200).json(body);
    },

    async files(req, res) {
      const who = await signedIn(bus, req, res);
      if (who === null) return;
      const files = await orDeny(res, () => offers.files(who.userId, req.params['offerId'] ?? ''));
      if (files !== null) res.status(200).json({ files });
    },

    async answer(req, res) {
      const who = await signedIn(bus, req, res);
      if (who === null) return;
      const input = readBody(req, res, answerBodySchema);
      if (input === null) return;
      const { answer, edit, anyway } = input;
      const out = await orDeny(res, () =>
        offers.answer(who.ctx, {
          ownerUserId: who.userId,
          isAdmin: who.isAdmin,
          offerId: req.params['offerId'] ?? '',
          answer,
          ...(edit === undefined ? {} : { edit }),
          ...(anyway === undefined ? {} : { anyway }),
        }),
      );
      if (out === null) return;
      if (out.status === 'already-answered') {
        return refuse(res, 409, 'already-answered', 'This was answered somewhere else.');
      }
      if (out.status !== 'refused') return void res.status(200).json(out);
      if (out.code === undefined || out.code === 'forbidden') return forbidden(res);
      refuse(res, STATUS[out.code], out.code, out.reason ?? COULDNT_SAVE);
    },
  };
}
