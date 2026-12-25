import { makeAgentContext, type AgentContext, type HookBus } from '@ax/core';
import type {
  SkillsListOutput,
  SkillsGetOutput,
  SkillsUpsertInput,
  SkillsUpsertOutput,
} from './types.js';
import {
  requireAdmin,
  parseRequestBody,
  writeServiceError,
  splitSkillMd,
  updateBodySchema,
  upsertBodySchema,
  type RouteRequest,
  type RouteResponse,
} from './_routes-shared.js';

// Re-export the shared plumbing so existing consumers (tests, plugin.ts) that
// import from 'admin-routes.js' continue to compile without changes.
export type {
  RouteRequest,
  RouteResponse,
  AuthedUser,
  ParseBodyResult,
} from './_routes-shared.js';
export {
  ADMIN_BODY_MAX_BYTES,
  requireAuthenticated,
  requireAdmin,
  parseRequestBody,
  writeServiceError,
} from './_routes-shared.js';

// ---------------------------------------------------------------------------
// /admin/skills*: the company's skills, for admins only. Every agent has them
// all, so there is nothing to install, switch on or attach here. A person's own
// skills are in skills-routes.ts.
//
// Routes:
//   GET    /admin/skills            → list skill summaries
//   GET    /admin/skills/:id        → get full skill detail
//   POST   /admin/skills            → add from full SKILL.md; 409 `skill-exists` when the name is taken
//   PUT    /admin/skills/:id        → update from full SKILL.md; 409 `changed` when it isn't the version in
//                                     `revision` any more, and 404 when it is gone. Never adds one.
//   DELETE /admin/skills/:id        → delete
//
// Shared plumbing lives in _routes-shared.ts (Invariant I4: one source of
// truth per concept). Re-exported above for backward compatibility.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

const PLUGIN_NAME = '@ax/skills';

export interface AdminRouteDeps {
  bus: HookBus;
}

export function createAdminSkillsHandlers(deps: AdminRouteDeps): {
  list: (req: RouteRequest, res: RouteResponse) => Promise<void>;
  get: (req: RouteRequest, res: RouteResponse) => Promise<void>;
  create: (req: RouteRequest, res: RouteResponse) => Promise<void>;
  update: (req: RouteRequest, res: RouteResponse) => Promise<void>;
  destroy: (req: RouteRequest, res: RouteResponse) => Promise<void>;
} {
  const ctx = makeAgentContext({
    sessionId: 'skills-admin',
    agentId: PLUGIN_NAME,
    userId: 'admin',
  });

  return {
    /** GET /admin/skills */
    async list(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await requireAdmin(deps.bus, ctx, req, res);
      if (actor === null) return;
      try {
        // Explicitly scope=global so the admin UI always shows only the
        // admin-managed skill list, not individual users' private copies.
        const out = await deps.bus.call<{ scope: 'global' }, SkillsListOutput>(
          'skills:list',
          ctx,
          { scope: 'global' },
        );
        res.status(200).json(out);
      } catch (err) {
        if (writeServiceError(res, err)) return;
        throw err;
      }
    },

    /** GET /admin/skills/:id */
    async get(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await requireAdmin(deps.bus, ctx, req, res);
      if (actor === null) return;
      const { id } = req.params;
      if (!id) {
        res.status(400).json({ error: 'missing skill id' });
        return;
      }
      try {
        // Explicitly scope=global so the admin UI always shows only the
        // admin-managed skill, not the user's private copy of the same id.
        const detail = await deps.bus.call<{ skillId: string; scope: 'global' }, SkillsGetOutput>(
          'skills:get',
          ctx,
          { skillId: id, scope: 'global' },
        );
        res.status(200).json(detail);
      } catch (err) {
        if (writeServiceError(res, err)) return;
        throw err;
      }
    },

    /** POST /admin/skills */
    async create(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await requireAdmin(deps.bus, ctx, req, res);
      if (actor === null) return;

      const parsedBody = parseRequestBody(req.body);
      if (!parsedBody.ok) {
        res.status(parsedBody.status).json({ error: parsedBody.message });
        return;
      }

      const zodResult = upsertBodySchema.safeParse(parsedBody.value);
      if (!zodResult.success) {
        const first = zodResult.error.issues[0];
        res.status(400).json({
          error:
            first?.message !== undefined && first.message.length > 0
              ? first.message
              : 'invalid-payload',
          code: 'invalid-payload',
        });
        return;
      }

      const split = splitSkillMd(zodResult.data.skillMd);
      if (split === null) {
        res.status(400).json({ error: 'missing frontmatter fence' });
        return;
      }

      // The host gate (validateBundleFiles) is the source of truth for `files`
      // and surfaces invalid-bundle-file as a 400 below.
      const filesPatch =
        zodResult.data.files !== undefined ? { files: zodResult.data.files } : {};

      try {
        const out = await deps.bus.call<SkillsUpsertInput, SkillsUpsertOutput>(
          'skills:upsert',
          ctx,
          { ...split, ...filesPatch, onlyIfNew: true },
        );
        res.status(201).json({ skillId: out.skillId, created: out.created });
      } catch (err) {
        if (writeServiceError(res, err)) return;
        throw err;
      }
    },

    /** PUT /admin/skills/:id */
    async update(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await requireAdmin(deps.bus, ctx, req, res);
      if (actor === null) return;

      const { id } = req.params;
      if (!id) {
        res.status(400).json({ error: 'missing skill id' });
        return;
      }

      const parsedBody = parseRequestBody(req.body);
      if (!parsedBody.ok) {
        res.status(parsedBody.status).json({ error: parsedBody.message });
        return;
      }

      const zodResult = updateBodySchema.safeParse(parsedBody.value);
      if (!zodResult.success) {
        const first = zodResult.error.issues[0];
        res.status(400).json({
          error:
            first?.message !== undefined && first.message.length > 0
              ? first.message
              : 'invalid-payload',
          code: 'invalid-payload',
        });
        return;
      }

      const split = splitSkillMd(zodResult.data.skillMd);
      if (split === null) {
        res.status(400).json({ error: 'missing frontmatter fence' });
        return;
      }

      // Quick name extraction to validate path-vs-manifest consistency
      // before the round-trip. The full parse happens inside skills:upsert
      // and the post-call equality check below is the source of truth;
      // this is just to give the caller a crisper 4xx without taking the
      // round-trip. Accepts unquoted, single-quoted, and double-quoted
      // scalars with optional trailing comments — same surface yaml itself
      // would accept.
      const nameMatch =
        /^\s*name\s*:\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s#\r\n]+))\s*(?:#.*)?$/m.exec(
          split.manifestYaml,
        );
      const skillIdFromManifest =
        nameMatch?.[1] ?? nameMatch?.[2] ?? nameMatch?.[3];
      if (skillIdFromManifest !== undefined && skillIdFromManifest !== id) {
        res
          .status(400)
          .json({ error: 'skill id in path does not match manifest name' });
        return;
      }

      // `files` semantics: a SKILL.md-only caller (no `files` key) preserves the
      // current bundle — skills:upsert treats an absent `files` as "leave the
      // current bundle unchanged" (store.upsert only rewrites the tree when
      // `files !== undefined`). The multi-file editor sends the full intended
      // set (even `[]` to clear), which REPLACES the bundle. We forward `files`
      // verbatim only when present; we never re-read + re-send the existing
      // files on the caller's behalf — a stale read could clobber a concurrent
      // change, and on a name-mismatch (caught only after the upsert below) it
      // would copy this id's files onto the wrong parsed id before the 400.
      const filesPatch =
        zodResult.data.files !== undefined ? { files: zodResult.data.files } : {};
      try {
        const out = await deps.bus.call<SkillsUpsertInput, SkillsUpsertOutput>(
          'skills:upsert',
          ctx,
          { ...split, ...filesPatch, onlyIfRevision: zodResult.data.revision },
        );

        // Double-check after the parse in case our quick regex missed something.
        if (out.skillId !== id) {
          res
            .status(400)
            .json({ error: 'skill id in path does not match manifest name' });
          return;
        }

        res.status(200).json({ skillId: out.skillId, created: out.created });
      } catch (err) {
        if (writeServiceError(res, err)) return;
        throw err;
      }
    },

    /** DELETE /admin/skills/:id */
    async destroy(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await requireAdmin(deps.bus, ctx, req, res);
      if (actor === null) return;

      const { id } = req.params;
      if (!id) {
        res.status(400).json({ error: 'missing skill id' });
        return;
      }

      try {
        await deps.bus.call<{ skillId: string }, Record<string, never>>(
          'skills:delete',
          ctx,
          { skillId: id },
        );
        res.status(204).end();
      } catch (err) {
        if (writeServiceError(res, err)) return;
        throw err;
      }
    },

  };
}

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

export async function registerAdminSkillsRoutes(
  bus: HookBus,
  initCtx: AgentContext,
): Promise<Array<() => void>> {
  const handlers = createAdminSkillsHandlers({ bus });
  const routes: Array<{
    method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    path: string;
    handler: (req: RouteRequest, res: RouteResponse) => Promise<void>;
  }> = [
    { method: 'GET', path: '/admin/skills', handler: handlers.list },
    { method: 'GET', path: '/admin/skills/:id', handler: handlers.get },
    { method: 'POST', path: '/admin/skills', handler: handlers.create },
    { method: 'PUT', path: '/admin/skills/:id', handler: handlers.update },
    { method: 'DELETE', path: '/admin/skills/:id', handler: handlers.destroy },
  ];
  const unregisters: Array<() => void> = [];
  try {
    for (const route of routes) {
      const result = await bus.call<unknown, { unregister: () => void }>(
        'http:register-route',
        initCtx,
        route,
      );
      unregisters.push(result.unregister);
    }
  } catch (err) {
    // If a later route fails to register (e.g. duplicate path), unwind the
    // ones that already went live before rethrowing — otherwise this throws
    // before returning `unregisters` and the plugin-level catch can't reach
    // the already-registered route, leaking it. (Mirrors registerCatalogRoutes.)
    while (unregisters.length > 0) {
      const fn = unregisters.pop();
      try {
        fn?.();
      } catch {
        // best-effort unwind
      }
    }
    throw err;
  }
  return unregisters;
}
