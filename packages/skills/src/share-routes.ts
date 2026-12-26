import type { AgentContext, HookBus } from '@ax/core';
import { titleInQuotes } from '@ax/skills-parser';
import { z } from 'zod';
import {
  forbidden,
  orDeny,
  readBody,
  refuse,
  signedIn,
  type Handler,
  type RouteRequest,
  type RouteResponse,
} from './_routes-shared.js';
import type { Sharing } from './sharing.js';
import { shareWarning, type Concern } from './skill-text.js';
import type { SkillsAnswerShareOutput } from './types.js';

// ---------------------------------------------------------------------------
// Sharing a skill with everyone. For whoever is signed in:
//
//   GET    /api/skills/:id/share                  what sharing one of your own would change for everyone
//   GET    /api/skills/:id/share/files            what is in the files that go with it
//   POST   /api/skills/:id/share                  share one of your own, or ask an admin to
//   DELETE /api/skills/:id/share                  stop sharing it, and take back what waits
//   DELETE /api/skills/:id/share?only=request     take back only what waits
//   GET    /api/skill-share-refusals              what an admin said no to, until you put it away
//   DELETE /api/skill-share-refusals/:requestId   put it away
//
// For admins:
//
//   GET    /api/skill-share-requests                    what people ask to share
//   GET    /api/skill-share-requests/:requestId/files   what is in the files of one
//   POST   /api/skill-share-requests/:requestId         yes or no
//
// Who is an admin comes from the session, at every request. Anybody else gets a
// 403 for the three of them, whether or not there is such a request.
// ---------------------------------------------------------------------------

const shareBodySchema = z
  .object({
    revision: z.string().optional(),
    replacesVersion: z.string().nullable().optional(),
    anyway: z.enum(['unsafe', 'unchecked']).optional(),
  })
  .strict();
const answerBodySchema = z
  .object({ answer: z.enum(['yes', 'no']), replacesVersion: z.string().nullable().optional() })
  .strict();

const CLOSED = {
  answered: ['already-answered', 'This was answered somewhere else.'],
  'asked-again': ['asked-again', 'This skill changed after it came up here. The new version is waiting for you.'],
  'taken-back': ['taken-back', 'This isn’t waiting for an answer any more.'],
} as const;

const COMPARE_AGAIN = 'Everyone’s version changed. Have another look.';
const UNREADABLE = {
  request: 'We can’t open this one’s files, so it can’t be shared.',
  everyones: 'We can’t open the files everyone has now, so we can’t compare them.',
} as const;

const alreadyThere = ({ title, takenBy }: { title?: string; takenBy?: string }): string =>
  `There’s already a “${titleInQuotes(title ?? '')}”${takenBy === undefined ? '' : `, from ${takenBy}`}.`;

export function createShareHandlers({
  bus,
  sharing,
}: {
  bus: HookBus;
  sharing: Sharing;
}): Record<'preview' | 'previewFiles' | 'share' | 'stop' | 'requests' | 'files' | 'answer' | 'refusals' | 'forgetRefusal', Handler> {
  /** An admin, or null once a 401 or a 403 has been sent. */
  async function admin(req: RouteRequest, res: RouteResponse) {
    const who = await signedIn(bus, req, res);
    if (who === null || who.isAdmin) return who;
    forbidden(res);
    return null;
  }

  /** What `read` gives of one of their own skills. */
  const ofTheirs = (read: (ctx: AgentContext, userId: string, skillId: string) => Promise<unknown>): Handler => async (req, res) => {
    const who = await signedIn(bus, req, res);
    if (who === null) return;
    const shown = await orDeny(res, () => read(who.ctx, who.userId, req.params['id'] ?? ''));
    if (shown !== null) res.status(200).json(shown);
  };

  return {
    preview: ofTheirs((ctx, userId, skillId) => sharing.preview(ctx, userId, skillId)),
    previewFiles: ofTheirs((ctx, userId, skillId) => sharing.previewFiles(ctx, userId, skillId)),

    async share(req, res) {
      const who = await signedIn(bus, req, res);
      if (who === null) return;
      const input = readBody(req, res, shareBodySchema);
      if (input === null) return;
      const { revision, replacesVersion, anyway } = input;
      const out = await orDeny(res, () =>
        sharing.share(who.ctx, {
          userId: who.userId,
          isAdmin: who.isAdmin,
          skillId: req.params['id'] ?? '',
          ...(revision === undefined ? {} : { revision }),
          ...(replacesVersion === undefined ? {} : { replacesVersion }),
          ...(anyway === undefined ? {} : { anyway }),
        }),
      );
      if (out === null) return;
      if (out.status === 'name-taken') return refuse(res, 409, out.status, `${alreadyThere(out)} Rename yours first.`);
      if (out.status === 'changed') {
        const own = 'This skill changed after you opened it. Read it again, then share it.';
        return refuse(res, 409, out.status, out.what === 'everyones' ? COMPARE_AGAIN : own);
      }
      if (out.status === 'too-many') {
        return refuse(res, 409, out.status, 'Ten of your skills are waiting for an admin. Take one back first.');
      }
      if (out.status === 'unsafe') return refuse(res, 422, out.status, shareWarning(out.category as Concern));
      if (out.status === 'unchecked') return refuse(res, 422, out.status, shareWarning(out.status));
      res.status(200).json(out);
    },

    async stop(req, res) {
      const who = await signedIn(bus, req, res);
      if (who === null) return;
      const { only } = req.query;
      if (only !== undefined && only !== 'request') return refuse(res, 400, 'invalid-payload', COULDNT);
      const out = await orDeny(res, () =>
        sharing.stop(who.ctx, {
          userId: who.userId,
          isAdmin: who.isAdmin,
          skillId: req.params['id'] ?? '',
          onlyRequest: only === 'request',
        }),
      );
      if (out === null) return;
      if (out.status === 'changed') return refuse(res, 409, 'sharing-changed', 'An admin has answered already.');
      res.status(204).end();
    },

    async requests(req, res) {
      const who = await admin(req, res);
      if (who !== null) res.status(200).json({ requests: await sharing.requests(who.ctx) });
    },

    async files(req, res) {
      const who = await admin(req, res);
      if (who === null) return;
      const files = await orDeny(res, () => sharing.files(req.params['requestId'] ?? ''));
      if (files !== null) res.status(200).json(files);
    },

    async answer(req, res) {
      const who = await admin(req, res);
      if (who === null) return;
      const input = readBody(req, res, answerBodySchema);
      if (input === null) return;
      const { answer, replacesVersion } = input;
      const out: SkillsAnswerShareOutput | null = await orDeny(res, () =>
        sharing.answer(who.ctx, {
          requestId: req.params['requestId'] ?? '',
          adminUserId: who.userId,
          answer,
          ...(replacesVersion === undefined ? {} : { replacesVersion }),
        }),
      );
      if (out === null) return;
      switch (out.status) {
        case 'already-answered': {
          const [code, error] = CLOSED[out.why ?? 'answered'];
          return refuse(res, 409, code, error);
        }
        case 'name-taken':
          return refuse(res, 409, out.status, `${alreadyThere(out)} One of the two needs another name first.`);
        case 'changed':
          return refuse(res, 409, out.status, COMPARE_AGAIN);
        case 'unreadable':
          return refuse(res, 409, out.status, UNREADABLE[out.whose ?? 'request']);
        default:
          res.status(200).json({ status: out.status });
      }
    },

    async refusals(req, res) {
      const who = await signedIn(bus, req, res);
      if (who !== null) res.status(200).json({ refusals: await sharing.refusals(who.userId) });
    },

    async forgetRefusal(req, res) {
      const who = await signedIn(bus, req, res);
      if (who === null) return;
      const done = await orDeny(res, async () => {
        await sharing.forgetRefusal(who.userId, req.params['requestId'] ?? '');
        return true;
      });
      if (done !== null) res.status(204).end();
    },
  };
}

const COULDNT = 'We couldn’t read that. Please try again.';
