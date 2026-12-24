import { PluginError, answerRequireUserFailure, type AgentContext, type HookBus } from '@ax/core';
import { MANIFEST_CODES } from '@ax/skills-parser';
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Shared route plumbing for @ax/skills HTTP route modules.
//
// This file is MODULE-PRIVATE to the @ax/skills package — NOT part of the
// public index.ts surface. It exists solely to avoid duplicating guards,
// body parsing, and schema definitions across admin-routes.ts and
// settings-routes.ts (Invariant I4: one source of truth per concept).
//
// Copied from @ax/credentials-admin-routes/shared.ts per Invariant I2 (no
// cross-plugin imports). If the shared surface needs to change, change it
// here; both route modules import from here.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Duck-typed route plumbing
// ---------------------------------------------------------------------------

export const ADMIN_BODY_MAX_BYTES = 64 * 1024;

export interface RouteRequest {
  readonly headers: Record<string, string>;
  readonly body: Buffer;
  readonly cookies: Record<string, string>;
  readonly query: Record<string, string>;
  readonly params: Record<string, string>;
  signedCookie(name: string): string | null;
}

export interface RouteResponse {
  status(n: number): RouteResponse;
  json(v: unknown): void;
  text(s: string): void;
  end(): void;
}

export interface AuthedUser {
  id: string;
  isAdmin: boolean;
}

export async function requireAuthenticated(
  bus: HookBus,
  ctx: AgentContext,
  req: RouteRequest,
  res: RouteResponse,
): Promise<AuthedUser | null> {
  try {
    const result = await bus.call<
      { req: RouteRequest },
      { user: { id: string; isAdmin: boolean } }
    >('auth:require-user', ctx, { req });
    return { id: result.user.id, isAdmin: result.user.isAdmin };
  } catch (err) {
    // Only 'unauthenticated' is a 401; any other failure is a logged 500.
    answerRequireUserFailure(ctx, res, err, 'skills_require_user_failed');
    return null;
  }
}

export async function requireAdmin(
  bus: HookBus,
  ctx: AgentContext,
  req: RouteRequest,
  res: RouteResponse,
): Promise<AuthedUser | null> {
  const actor = await requireAuthenticated(bus, ctx, req, res);
  if (actor === null) return null;
  if (!actor.isAdmin) {
    res.status(403).json({ error: 'forbidden' });
    return null;
  }
  return actor;
}

export type ParseBodyResult =
  | { ok: true; value: unknown }
  | { ok: false; status: 400 | 413; message: string };

export function parseRequestBody(body: Buffer, maxBytes = ADMIN_BODY_MAX_BYTES): ParseBodyResult {
  if (body.length > maxBytes) {
    return { ok: false, status: 413, message: 'body-too-large' };
  }
  if (body.length === 0) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(body.toString('utf8')) };
  } catch {
    return { ok: false, status: 400, message: 'invalid-json' };
  }
}

// ---------------------------------------------------------------------------
// Skills-specific PluginError -> HTTP status mapping
// ---------------------------------------------------------------------------

/**
 * Codes this plugin's own hooks throw for a bad request, beyond the manifest
 * parser's. Each is thrown somewhere in this package (a test pins that).
 */
export const SKILLS_OWN_BAD_REQUEST_CODES = [
  'invalid-payload',
  // admin-routes: a default-attached skill must be credential-free (I-S2).
  'default-attached-requires-no-credentials',
  'cold-start-not-promotable',
  'invalid-bundle-file',
] as const;

/**
 * PluginError codes that map to 400. Every manifest-parser code is in here by
 * construction — `skills:upsert` re-runs the parser, so a user-scoped write or
 * an adopted authored draft that fails it (an inline secret, a leftover
 * `capabilities:` block, a malformed connector reference) gets a clean client
 * error instead of a 500. Derived from the parser's own list (TASK-1018): the
 * hand-kept copy this replaced still carried six codes the parser stopped
 * emitting when capabilities moved onto connectors (TASK-100).
 */
export const BAD_REQUEST_CODES: ReadonlySet<string> = new Set<string>([
  ...MANIFEST_CODES,
  ...SKILLS_OWN_BAD_REQUEST_CODES,
]);

export function writeServiceError(res: RouteResponse, err: unknown): boolean {
  if (err instanceof PluginError) {
    if (err.code === 'skill-not-found') {
      res.status(404).json({ error: err.message });
      return true;
    }
    if (err.code === 'skill-in-use') {
      res.status(409).json({ error: err.message, code: 'skill-in-use' });
      return true;
    }
    if (err.code === 'request-not-found') {
      res.status(404).json({ error: err.message });
      return true;
    }
    // TASK-690: writing a bundle goes through `blob:put`, which throws code
    // 'rejected' with a host-authored, person-facing sentence when a
    // `blob:pre-put` subscriber (the per-person storage limit) refuses. That is
    // an answer, not a fault: say so with 413 and pass the sentence along.
    if (err.code === 'rejected') {
      res.status(413).json({ error: err.message, code: 'storage-full' });
      return true;
    }
    if (err.code === 'request-already-decided') {
      res.status(409).json({ error: err.message, code: 'request-already-decided' });
      return true;
    }
    // TASK-134 (adopt-&-edit): the named draft isn't a draft of this agent at
    // all (404), or it exists but isn't in a user-facing adoptable state —
    // quarantined / already adopted (409, like other lifecycle-conflict codes).
    if (err.code === 'not-authored') {
      res.status(404).json({ error: err.message, code: 'not-authored' });
      return true;
    }
    if (err.code === 'not-adoptable') {
      res.status(409).json({ error: err.message, code: 'not-adoptable' });
      return true;
    }
    if (BAD_REQUEST_CODES.has(err.code)) {
      res.status(400).json({ error: err.message, code: err.code });
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Body schema
// ---------------------------------------------------------------------------

export const SKILL_MD_MAX = 32 * 1024;

// Bundle extra-file shape at the HTTP boundary. These bounds mirror the caps in
// `validateBundleFiles` (MAX_FILES=16, MAX_PATH_LEN=256, MAX_FILE_BYTES=256 KiB)
// so a grossly-malformed body 400s at the schema before the round-trip. The
// canonical path-safety + veto-list + total-byte rules stay in
// `validateBundleFiles` (the host-side gate inside skills:upsert), which is also
// re-run at the wire schema and both runner extract boundaries
// (validateMcpEntry defense-in-depth, invariant I2) — this schema is only the
// cheap early reject, never the source of truth.
export const BUNDLE_FILE_CONTENTS_MAX = 256 * 1024;
export const bundleFilesSchema = z
  .array(
    z
      .object({
        path: z.string().min(1).max(256),
        contents: z.string().max(BUNDLE_FILE_CONTENTS_MAX),
      })
      .strict(),
  )
  .max(16);

// `files` is OPTIONAL and the absence is load-bearing: an absent `files` key
// means "leave the current bundle unchanged" (skills:upsert only rewrites the
// tree when `files !== undefined`). A present array — even `[]` — REPLACES the
// bundle. The metadata-only callers (PATCH default-attached, refresh-from-source)
// send no `files`; the multi-file editor sends the full intended set.
export const upsertBodySchema = z
  .object({
    skillMd: z.string().min(1).max(SKILL_MD_MAX),
    defaultAttached: z.boolean().optional(),
    files: bundleFilesSchema.optional(),
  })
  .strict();

export const patchDefaultBodySchema = z
  .object({ defaultAttached: z.boolean() })
  .strict();

// ---------------------------------------------------------------------------
// SKILL.md splitter — re-exported from @ax/skills-parser (pure leaf package).
// ---------------------------------------------------------------------------

export { splitSkillMd } from '@ax/skills-parser';
