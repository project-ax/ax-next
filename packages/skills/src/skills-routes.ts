import { randomUUID } from 'node:crypto';
import type { AgentContext, HookBus } from '@ax/core';
import { z } from 'zod';
import {
  forbidden,
  notFound,
  readBody,
  refuse,
  signedIn,
  SKILL_BODY_MAX_BYTES,
  type Handler,
  type RouteResponse,
} from './_routes-shared.js';
import { connectorNames } from './connector-names.js';
import { createOfferHandlers } from './offer-routes.js';
import type { Offers } from './offers.js';
import { createShareHandlers } from './share-routes.js';
import type { ShareStore } from './share-requests-store.js';
import type { Sharing } from './sharing.js';
import {
  checkText,
  concernWarning,
  COULDNT_CHECK,
  COULDNT_SAVE,
  rewordManifest,
  scanSkill,
  tidyText,
  titleTakenError,
} from './skill-text.js';
import { stillAdmin } from './still-admin.js';
import { findByTitle, sharedCopy, type PersonSkills, type TurnListEntry } from './turn-list.js';
import type {
  SkillDetail,
  SkillItem,
  SkillPageData,
  SkillsPageData,
} from './types.js';
import type { UserSkillsStore } from './user-store.js';

// ---------------------------------------------------------------------------
// The routes behind the Skills page, for anyone signed in.
//
//   GET    /api/skills             every skill your agents have
//   GET    /api/skills/:id         one of them, with its steps and the names of its files
//   GET    /api/skills/:id/files   what is in those files
//   PUT    /api/skills/:id         change one of your own
//   DELETE /api/skills/:id?sharing=shared|private
//                                  delete one of your own, and the company's copy if you shared it
//
// With them go the ones for the skills an agent offered you (offer-routes.ts) and
// for sharing (share-routes.ts).
//
// The list is the one `skills:for-turn` gives the person, so an id that isn't on
// it is a 404: someone else's private skill looks like one that doesn't exist.
// ---------------------------------------------------------------------------

export interface SkillsRouteDeps {
  bus: HookBus;
  /** Whether people may teach skills here. Off means no edits either. */
  canTeach: boolean;
  /** The skills this person's agents have, the way `skills:for-turn` works them out. */
  skillsOf(ctx: AgentContext, userId: string): Promise<PersonSkills>;
  /** Null when it was deleted a moment ago. */
  readSkill(entry: TurnListEntry, userId: string): Promise<SkillDetail | null>;
  userStore: UserSkillsStore;
  shares: Pick<ShareStore, 'deleteSkill'>;
  sharing: Sharing;
}

const saveBodySchema = z
  .object({
    title: z.string(),
    description: z.string(),
    steps: z.string(),
    revision: z.string(),
    anyway: z.enum(['unsafe', 'unchecked']).optional(),
  })
  .strict();

export function createSkillsHandlers(deps: SkillsRouteDeps): Record<'list' | 'get' | 'files' | 'save' | 'destroy', Handler> {
  const { bus, userStore, shares, sharing } = deps;

  async function find(ctx: AgentContext, userId: string, id: string | undefined) {
    const skills = await deps.skillsOf(ctx, userId);
    return { skills, entry: skills.entries.find((e) => e.skill.id === id) };
  }

  return {
    async list(req, res) {
      const who = await signedIn(bus, req, res);
      if (who === null) return;
      const [skills, connectors] = await Promise.all([
        deps.skillsOf(who.ctx, who.userId),
        connectorNames(bus, who.ctx, who.userId),
      ]);
      const body: SkillsPageData = {
        canTeach: deps.canTeach,
        skills: skills.entries.map((entry) => toItem(entry, who.userId, skills, connectors)),
      };
      res.status(200).json(body);
    },

    async get(req, res) {
      const who = await signedIn(bus, req, res);
      if (who === null) return;
      const { skills, entry } = await find(who.ctx, who.userId, req.params['id']);
      const detail = entry === undefined ? null : await deps.readSkill(entry, who.userId);
      if (entry === undefined || detail === null) return notFound(res);
      const body: SkillPageData = {
        ...toItem(entry, who.userId, skills, await connectorNames(bus, who.ctx, who.userId)),
        steps: detail.bodyMd,
        files: detail.files.map((f) => f.path),
        // Read before the steps were. If the skill changed in between, a save from
        // this page is refused rather than put on top of text nobody saw.
        revision: entry.skill.revision,
        canTeach: deps.canTeach,
        share: await sharing.shareOf(who, entry, skills),
      };
      res.status(200).json(body);
    },

    async files(req, res) {
      const who = await signedIn(bus, req, res);
      if (who === null) return;
      const { entry } = await find(who.ctx, who.userId, req.params['id']);
      const detail = entry === undefined ? null : await deps.readSkill(entry, who.userId);
      if (detail === null) return notFound(res);
      res.status(200).json({ files: detail.files });
    },

    async save(req, res) {
      const who = await signedIn(bus, req, res);
      if (who === null) return;
      const { skills, entry } = await find(who.ctx, who.userId, req.params['id']);
      if (entry === undefined) return notFound(res);
      if (!deps.canTeach || entry.skill.from !== 'person') return forbidden(res);

      const input = readBody(req, res, saveBodySchema);
      if (input === null) return;

      const { revision, anyway, ...written } = input;
      const text = tidyText(written, entry.skill);
      const { title, description, steps } = text;
      const problem = checkText(text);
      if (problem !== null) return refuse(res, 400, problem.code, problem.error);

      const { storedId } = entry;
      const stored = skills.personal.find((s) => s.id === storedId);
      const detail = await deps.readSkill(entry, who.userId);
      if (stored === undefined || detail === null) return notFound(res);
      if (revision !== entry.skill.revision) return changed(res);
      const taken = title === stored.title ? undefined : findByTitle(skills.personal, title, storedId);
      if (taken !== undefined) return titleTaken(res, taken.title);

      const manifestYaml = rewordManifest(detail.manifestYaml, entry.skill, text);
      if (manifestYaml === null) return refuse(res, 400, 'invalid-payload', COULDNT_SAVE);
      // A warning, not a wall: the scanner flags ordinary steps too, and this is the
      // person's own skill. For others too when they shared it: then an admin reads it
      // first, or is the one who writes here and hears it too when the check didn't look
      // at all of it. The scan goes by an id of its own, which is for the log: the
      // skill's is made from its title.
      const scanId = randomUUID();
      const found = await scanSkill(bus, who.ctx, { skillId: scanId, manifestYaml, bodyMd: steps, files: detail.files });
      if (found !== null && found !== 'unchecked' && anyway !== 'unsafe') return refuse(res, 422, 'unsafe', concernWarning(found));
      const isAdmin = who.isAdmin && (await stillAdmin(bus, who.ctx, who.userId));

      // Looks again, now with the skill locked: the scan can take seconds.
      const result = await userStore.edit({
        ownerUserId: who.userId,
        skillId: storedId,
        contentKey: stored.contentKey,
        title,
        description,
        manifestYaml,
        bodyMd: steps,
        isAdmin,
        checked: found !== 'unchecked' || anyway !== undefined,
      });
      if (result.status === 'gone') return notFound(res);
      if (result.status === 'changed') return changed(res);
      if (result.status === 'taken') return titleTaken(res, result.title);
      if (result.status === 'untold') return refuse(res, 422, 'unchecked', COULDNT_CHECK);
      if (found !== null && anyway !== undefined) who.ctx.logger.warn('skills_saved_after_warning', { scanId, category: found });
      res.status(204).end();
    },

    async destroy(req, res) {
      const who = await signedIn(bus, req, res);
      if (who === null) return;
      const { entry } = await find(who.ctx, who.userId, req.params['id']);
      if (entry === undefined) return notFound(res);
      if (entry.skill.from !== 'person') return forbidden(res);
      // What the page told them: whether everyone loses it too. It must still be so.
      const { sharing: said } = req.query;
      if (said !== 'shared' && said !== 'private') return refuse(res, 400, 'invalid-payload', COULDNT_DELETE);
      const own = { authorUserId: who.userId, skillId: entry.storedId };
      if ((await shares.deleteSkill(own, said === 'shared')) === 'changed') {
        return refuse(
          res,
          409,
          'sharing-changed',
          'Nothing was deleted, because who has this skill changed just now. Check it, then try again.',
        );
      }
      res.status(204).end();
    },
  };
}

function toItem(
  { skill, storedId }: TurnListEntry,
  userId: string,
  { company, names }: PersonSkills,
  connectors: ReadonlyMap<string, string>,
): SkillItem {
  const mine = skill.from === 'person';
  const shared = !mine || sharedCopy(company, userId, storedId) !== undefined;
  return {
    id: skill.id,
    title: skill.title,
    description: skill.description,
    mine,
    author: (skill.authorUserId !== undefined ? names.get(skill.authorUserId) : null) ?? null,
    sharing: shared ? 'shared' : 'private',
    worksWith: [...new Set(skill.connectors)].flatMap((id) => {
      const name = connectors.get(id);
      return name ? [{ id, name }] : [];
    }),
  };
}

const COULDNT_DELETE = 'We couldn’t delete this. Please try again.';

function titleTaken(res: RouteResponse, title: string): void {
  refuse(res, 409, 'title-taken', titleTakenError(title));
}

function changed(res: RouteResponse): void {
  refuse(res, 409, 'changed', 'This skill changed after you opened it. Copy what you wrote, then open it again.');
}

export async function registerSkillsRoutes(
  bus: HookBus,
  initCtx: AgentContext,
  deps: Omit<SkillsRouteDeps, 'bus'> & { offers: Offers },
): Promise<Array<() => void>> {
  const handlers = createSkillsHandlers({ bus, ...deps });
  const offers = createOfferHandlers({ bus, offers: deps.offers });
  const shares = createShareHandlers({ bus, sharing: deps.sharing });
  const routes = [
    { method: 'GET', path: '/api/skills', handler: handlers.list },
    { method: 'GET', path: '/api/skills/:id', handler: handlers.get },
    { method: 'GET', path: '/api/skills/:id/files', handler: handlers.files },
    { method: 'PUT', path: '/api/skills/:id', handler: handlers.save, maxBodyBytes: SKILL_BODY_MAX_BYTES },
    { method: 'DELETE', path: '/api/skills/:id', handler: handlers.destroy },
    { method: 'GET', path: '/api/skills/:id/share', handler: shares.preview },
    { method: 'GET', path: '/api/skills/:id/share/files', handler: shares.previewFiles },
    { method: 'POST', path: '/api/skills/:id/share', handler: shares.share },
    { method: 'DELETE', path: '/api/skills/:id/share', handler: shares.stop },
    { method: 'GET', path: '/api/skill-share-requests', handler: shares.requests },
    { method: 'GET', path: '/api/skill-share-requests/:requestId/files', handler: shares.files },
    { method: 'POST', path: '/api/skill-share-requests/:requestId', handler: shares.answer },
    { method: 'GET', path: '/api/skill-share-refusals', handler: shares.refusals },
    { method: 'DELETE', path: '/api/skill-share-refusals/:requestId', handler: shares.forgetRefusal },
    { method: 'GET', path: '/api/skill-offers', handler: offers.list },
    { method: 'GET', path: '/api/skill-offers/:offerId/files', handler: offers.files },
    { method: 'POST', path: '/api/skill-offers/:offerId', handler: offers.answer, maxBodyBytes: SKILL_BODY_MAX_BYTES },
  ];
  const unregisters: Array<() => void> = [];
  try {
    for (const route of routes) {
      const { unregister } = await bus.call<unknown, { unregister: () => void }>('http:register-route', initCtx, route);
      unregisters.push(unregister);
    }
  } catch (err) {
    // The caller never gets the ones already registered, so take them back here.
    for (const unregister of unregisters.reverse()) {
      try {
        unregister();
      } catch {
        // best effort
      }
    }
    throw err;
  }
  return unregisters;
}
