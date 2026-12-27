import { randomUUID } from 'node:crypto';
import { PluginError, type AgentContext, type HookBus } from '@ax/core';
import { titleInQuotes } from '@ax/skills-parser';
import { z } from 'zod';
import {
  forbidden,
  readBody,
  refuse,
  signedInAdmin,
  writeServiceError,
  type Handler,
  type RouteResponse,
} from './_routes-shared.js';
import type { LookUpAuthors } from './author-names.js';
import { problemWithFiles } from './bundle-files.js';
import {
  CHANGED_SINCE,
  concernWarning,
  COULDNT_CHECK,
  FRONTMATTER_MAX,
  readCompanyText,
  scanForEveryone,
  STEPS_MAX,
} from './skill-text.js';
import { stillAdmin } from './still-admin.js';
import { takenBy, type AuthorNames } from './turn-list.js';
import type {
  CompanySkill,
  CompanySkillItem,
  SkillDetail,
  SkillsGetInput,
  SkillsGetOutput,
  SkillsListInput,
  SkillsListOutput,
  SkillsUpsertInput,
  SkillsUpsertOutput,
} from './types.js';

// ---------------------------------------------------------------------------
// The routes behind Admin › Skills: the company's skills, for admins only. Every
// agent has them all, so there is nothing to install, switch on or attach here. A
// person's own skills are in skills-routes.ts.
//
//   GET    /admin/skills      every one, with who shared it
//   GET    /admin/skills/:id  one of them, whole
//   POST   /admin/skills      add one. Its id is made from its title.
//   PUT    /admin/skills/:id  change it, if it is still the version in `revision`. Never adds one.
//   DELETE /admin/skills/:id
//
// A save goes to everyone at once, so its text is checked first. What the check
// finds, or that it couldn't look, is a 422 until the admin says `anyway`.
// ---------------------------------------------------------------------------

const written = {
  /** The whole SKILL.md, as `readCompanyText` takes it. */
  skillMd: z.string(),
  /** All the extra files it should have. Left out: the ones it has. `problemWithFiles` has the limits. */
  files: z.array(z.object({ path: z.string(), contents: z.string() }).strict()).optional(),
  /** What the admin was told about this text, and saves it in spite of. */
  anyway: z.enum(['unsafe', 'unchecked']).optional(),
};
const addBodySchema = z.object(written).strict();
const saveBodySchema = z.object({ ...written, revision: z.string() }).strict();
type Written = z.infer<typeof addBodySchema>;
type Admin = { ctx: AgentContext; userId: string };

/**
 * Room for the longest skill there can be, in any script: no character takes more
 * than three bytes for each unit of `length`, and JSON writes a quote or a new line
 * in two. The web server turns away anything longer before we see it.
 */
const BODY_MAX_BYTES = 3 * (STEPS_MAX + FRONTMATTER_MAX) + 2 * 512 * 1024 + 16 * 1024;

const FILES_WRONG =
  'We can’t save these files. A skill has room for 16, of up to 256 KB each and 512 KB together. Their names are in lowercase, without spaces, and all different.';

export function createAdminSkillsHandlers({ bus, lookUpAuthors }: { bus: HookBus; lookUpAuthors: LookUpAuthors }): Record<
  'list' | 'get' | 'create' | 'update' | 'destroy',
  Handler
> {
  const listAll = async (ctx: AgentContext) =>
    (await bus.call<SkillsListInput, SkillsListOutput>('skills:list', ctx, {})).skills;
  const readOne = (ctx: AgentContext, skillId: string) =>
    bus.call<SkillsGetInput, SkillsGetOutput>('skills:get', ctx, { skillId });

  /** `current` is the version it goes on top of, or null for a new one. */
  async function save(
    { ctx, userId }: Admin,
    res: RouteResponse,
    input: Written,
    current: (SkillDetail & { revision: string }) | null,
  ): Promise<void> {
    const { skillMd, files, anyway } = input;
    const read = readCompanyText(skillMd, current?.id ?? null);
    if ('code' in read) return refuse(res, 400, read.code, read.error);
    if (files !== undefined && problemWithFiles(files) !== null) return refuse(res, 400, 'invalid-bundle-file', FILES_WRONG);
    const { manifestYaml, text } = read;
    const company = await listAll(ctx);
    const taken = takenBy(company, text.title, company.find((s) => s.id === current?.id));
    if (taken !== undefined) return titleTaken(res, taken.title);

    // The scan goes by an id of its own, which is for the log: the skill's is made from its title.
    const scanId = randomUUID();
    const { found } = await scanForEveryone(
      bus,
      ctx,
      { skillId: scanId, manifestYaml, bodyMd: text.steps, files: files ?? current?.files ?? [] },
      text,
    );
    if (found === 'unchecked' && anyway === undefined) return refuse(res, 422, 'unchecked', COULDNT_CHECK);
    if (found !== null && found !== 'unchecked' && anyway !== 'unsafe') return refuse(res, 422, 'unsafe', concernWarning(found));
    if (!(await stillAdmin(bus, ctx, userId))) return forbidden(res);

    try {
      // Looks again, now with the company's skills locked: the scan can take seconds.
      const { skillId } = await bus.call<SkillsUpsertInput, SkillsUpsertOutput>('skills:upsert', ctx, {
        manifestYaml,
        bodyMd: text.steps,
        ...(files !== undefined ? { files } : {}),
        ...(current === null ? { asNew: true } : { onlyIfRevision: current.revision }),
      });
      if (found !== null) ctx.logger.warn('skills_saved_after_warning', { scanId, category: found });
      res.status(current === null ? 201 : 200).json({ skillId });
    } catch (err) {
      if (err instanceof PluginError && err.code === 'title-taken') return titleTaken(res, text.title);
      throw err;
    }
  }

  /** `run` for an admin, with what the hooks refuse sent as an answer. */
  const asAdmin =
    (run: (who: Admin, ...args: Parameters<Handler>) => Promise<void>): Handler =>
    async (req, res) => {
      const who = await signedInAdmin(bus, req, res);
      if (who === null) return;
      try {
        await run(who, req, res);
      } catch (err) {
        if (!writeServiceError(res, err)) throw err;
      }
    };

  return {
    list: asAdmin(async ({ ctx, userId }, _req, res) => {
      const skills = await listAll(ctx);
      const names = await lookUpAuthors(ctx, new Set(skills.flatMap((s) => s.authorUserId ?? [])));
      const items = skills
        .map((s): CompanySkillItem => ({ id: s.id, title: s.title, description: s.description, ...whose(s.authorUserId, names, userId) }))
        .sort((a, b) => a.title.localeCompare(b.title, 'en'));
      res.status(200).json({ skills: items });
    }),

    get: asAdmin(async ({ ctx, userId }, req, res) => {
      const { authorUserId, ...skill } = await readOne(ctx, req.params['id'] ?? '');
      const names = await lookUpAuthors(ctx, new Set(authorUserId === undefined ? [] : [authorUserId]));
      const whole: CompanySkill = { ...skill, ...whose(authorUserId, names, userId) };
      res.status(200).json(whole);
    }),

    create: asAdmin(async (who, req, res) => {
      const input = readBody(req, res, addBodySchema, BODY_MAX_BYTES);
      if (input !== null) await save(who, res, input, null);
    }),

    update: asAdmin(async (who, req, res) => {
      const input = readBody(req, res, saveBodySchema, BODY_MAX_BYTES);
      if (input === null) return;
      const current = await readOne(who.ctx, req.params['id'] ?? '');
      const { revision } = input;
      if (revision !== current.revision) return refuse(res, 409, 'changed', CHANGED_SINCE);
      await save(who, res, input, { ...current, revision });
    }),

    destroy: asAdmin(async ({ ctx }, req, res) => {
      await bus.call<{ skillId: string }, Record<string, never>>('skills:delete', ctx, { skillId: req.params['id'] ?? '' });
      res.status(204).end();
    }),
  };
}

function titleTaken(res: RouteResponse, title: string): void {
  refuse(res, 409, 'title-taken', `The company already has a skill called “${titleInQuotes(title)}”.`);
}

/** Who shared it, and who still has it once it is deleted, as `userId` hears it. */
function whose(authorUserId: string | undefined, names: AuthorNames, userId: string): Pick<CompanySkillItem, 'author' | 'keptBy'> {
  if (authorUserId === undefined) return { author: null };
  const name = names.get(authorUserId);
  // Null is somebody who left. When auth can't say, they may well still be here.
  return { author: name ?? null, keptBy: authorUserId === userId ? 'you' : name === null ? 'nobody' : 'author' };
}

export async function registerAdminSkillsRoutes(
  bus: HookBus,
  initCtx: AgentContext,
  lookUpAuthors: LookUpAuthors,
): Promise<Array<() => void>> {
  const handlers = createAdminSkillsHandlers({ bus, lookUpAuthors });
  const routes = [
    { method: 'GET', path: '/admin/skills', handler: handlers.list },
    { method: 'GET', path: '/admin/skills/:id', handler: handlers.get },
    { method: 'POST', path: '/admin/skills', handler: handlers.create, maxBodyBytes: BODY_MAX_BYTES },
    { method: 'PUT', path: '/admin/skills/:id', handler: handlers.update, maxBodyBytes: BODY_MAX_BYTES },
    { method: 'DELETE', path: '/admin/skills/:id', handler: handlers.destroy },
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
