import { PluginError, answerRequireUserFailure, makeAgentContext, type AgentContext, type HookBus } from '@ax/core';
import { MANIFEST_CODES } from '@ax/skills-parser';
import type { z } from 'zod';
import { CHANGED_SINCE, STEPS_MAX } from './skill-text.js';

// ---------------------------------------------------------------------------
// Shared route plumbing for @ax/skills HTTP route modules.
//
// This file is MODULE-PRIVATE to the @ax/skills package — NOT part of the
// public index.ts surface. It exists solely to avoid duplicating guards,
// body parsing, and schema definitions across admin-routes.ts and skills-routes.ts
// (Invariant I4: one source of truth per concept).
//
// Copied from @ax/credentials-admin-routes/shared.ts per Invariant I2 (no
// cross-plugin imports). If the shared surface needs to change, change it
// here; every route module imports from here.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Duck-typed route plumbing
// ---------------------------------------------------------------------------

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

export type ParseBodyResult =
  | { ok: true; value: unknown }
  | { ok: false; status: 400 | 413; message: string };

export function parseRequestBody(body: Buffer, maxBytes: number): ParseBodyResult {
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
  'invalid-bundle-file',
] as const;

/**
 * PluginError codes that map to 400. Every manifest-parser code is in here by
 * construction — `skills:upsert` re-runs the parser, so a write that fails it
 * (an inline secret, a leftover `capabilities:` block, a malformed connector
 * reference) gets a clean client error instead of a 500. Derived from the
 * parser's own list (TASK-1018): the hand-kept copy this replaced still carried
 * six codes the parser stopped emitting when capabilities moved onto connectors
 * (TASK-100).
 */
export const BAD_REQUEST_CODES: ReadonlySet<string> = new Set<string>([
  ...MANIFEST_CODES,
  ...SKILLS_OWN_BAD_REQUEST_CODES,
]);

export function writeServiceError(res: RouteResponse, err: unknown): boolean {
  if (err instanceof PluginError) {
    if (err.code === 'skill-not-found') {
      notFound(res);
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
    if (err.code === 'changed') {
      refuse(res, 409, 'changed', CHANGED_SINCE);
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
// What every handler here starts and ends with
// ---------------------------------------------------------------------------

export type Handler = (req: RouteRequest, res: RouteResponse) => Promise<void>;

/**
 * Room for the longest steps in any script: no character takes more than three
 * bytes for each unit of `length`, and JSON writes a quote or a new line in two.
 * The rest is for the title, the description and the keys. The web server turns
 * away anything longer before we see it.
 */
export const SKILL_BODY_MAX_BYTES = 3 * STEPS_MAX + 4096;

/** Who is asking, or null once a 401 has been sent. */
export async function signedIn(
  bus: HookBus,
  req: RouteRequest,
  res: RouteResponse,
): Promise<{ ctx: AgentContext; userId: string; isAdmin: boolean } | null> {
  const ctx = (userId: string) => makeAgentContext({ sessionId: 'skills', agentId: '@ax/skills', userId });
  const user = await requireAuthenticated(bus, ctx('system'), req, res);
  return user === null ? null : { ctx: ctx(user.id), userId: user.id, isAdmin: user.isAdmin };
}

/** {@link signedIn}, or null once a 401 or a 403 has been sent. */
export async function signedInAdmin(...asked: Parameters<typeof signedIn>): ReturnType<typeof signedIn> {
  const who = await signedIn(...asked);
  if (who === null || who.isAdmin) return who;
  forbidden(asked[2]);
  return null;
}

/** The body, or null once a refusal has been sent. */
export function readBody<T>(req: RouteRequest, res: RouteResponse, schema: z.ZodType<T>, maxBytes = SKILL_BODY_MAX_BYTES): T | null {
  const unreadable = 'We couldn’t read that. Please try again.';
  const raw = parseRequestBody(req.body, maxBytes);
  if (!raw.ok) {
    refuse(res, raw.status, raw.message, unreadable);
    return null;
  }
  const input = schema.safeParse(raw.value);
  if (input.success) return input.data;
  refuse(res, 400, 'invalid-payload', unreadable);
  return null;
}

export function notFound(res: RouteResponse): void {
  res.status(404).json({ error: 'not-found' });
}

export function forbidden(res: RouteResponse): void {
  res.status(403).json({ error: 'forbidden' });
}

/**
 * What `run` gives. If it isn't there for them, or isn't theirs to do, the 404 or
 * the 403 is sent and this gives null.
 */
export async function orDeny<T>(res: RouteResponse, run: () => Promise<T>): Promise<T | null> {
  try {
    return await run();
  } catch (err) {
    const code = err instanceof PluginError ? err.code : null;
    if (code === 'not-found') notFound(res);
    else if (code === 'forbidden') forbidden(res);
    else throw err;
    return null;
  }
}

/** `error` is what the person reads, `code` what the page acts on. */
export function refuse(res: RouteResponse, status: number, code: string, error: string): void {
  res.status(status).json({ error, code });
}
