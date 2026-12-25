/**
 * Skills wire client — typed wrappers around `/admin/skills*`, the skills the
 * company has. A person's own go through `lib/skills-api.ts` (`/api/skills*`).
 *
 * Path convention matches `lib/credentials.ts` (`/admin/...`, no `/api`
 * prefix). Server-side routes live in `@ax/skills`.
 *
 * Wire posture:
 *
 *   - `x-requested-with: ax-admin` on writes so requests pass the
 *     http-server's CSRF guard. Same posture as `lib/credentials.ts`.
 *   - A refusal with a reason throws `CompanySkillRefused`; any other non-2xx
 *     throws `HttpError`, which knows only the status.
 *
 * SECURITY NOTE — every endpoint is admin-gated server-side. UI hiding is
 * convenience; the gate is on the server.
 */

import type { BundleFile, SkillDetail, SkillSummary } from '@ax/skills';
import { HttpError, httpFetch } from './http';

const writeHeaders = {
  'content-type': 'application/json',
  'x-requested-with': 'ax-admin',
} as const;

const csrfHeader = { 'x-requested-with': 'ax-admin' } as const;

/** A write the server turned down and said why. `message` is its reason, for the admin to act on. */
export class CompanySkillRefused extends HttpError {
  constructor(path: string, status: number, readonly code: string, message: string) {
    super(path, status, message);
    this.name = 'CompanySkillRefused';
  }
}

const SKILLS = '/admin/skills';
const skillPath = (skillId: string) => `${SKILLS}/${encodeURIComponent(skillId)}`;

async function request(path: string, init?: RequestInit): Promise<Response> {
  const res = await httpFetch(path, init);
  if (res.ok) return res;
  if (res.status < 500) {
    const { code, error } = ((await res.json().catch(() => null)) ?? {}) as { code?: unknown; error?: unknown };
    if (typeof code === 'string' && typeof error === 'string') throw new CompanySkillRefused(path, res.status, code, error);
  }
  throw new HttpError(path, res.status);
}

async function readJson<T>(path: string): Promise<T> {
  const res = await request(path);
  try {
    return (await res.json()) as T;
  } catch {
    // The parser's own message quotes the answer, and a skill's text stays out of the console.
    throw new Error(`${path}: the answer could not be read`);
  }
}

export async function listSkills(): Promise<SkillSummary[]> {
  return (await readJson<{ skills: SkillSummary[] }>(SKILLS)).skills;
}

export function getSkill(skillId: string): Promise<SkillDetail> {
  return readJson(skillPath(skillId));
}

/**
 * Add a skill from a full SKILL.md string (frontmatter fence + body). Refused
 * (`CompanySkillRefused`, code `skill-exists`) when the company has one with
 * this name. The server splits the fence and validates the manifest.
 *
 * `files` are the bundle's extra (non-SKILL.md) files. The server re-validates
 * paths/bytes via validateBundleFiles.
 */
export async function addSkill(skillMd: string, { files }: { files: BundleFile[] }): Promise<void> {
  await request(SKILLS, { method: 'POST', headers: writeHeaders, body: JSON.stringify({ skillMd, files }) });
}

/**
 * Update an existing skill identified by `skillId`. The manifest `name`
 * field in `skillMd` must match `skillId`; the server enforces this.
 * `files` replace the ones it has, `[]` included. `revision` is of the skill
 * the editor was opened with: refused with `changed` when it is another by now,
 * and with a 404 when it is gone.
 */
export async function updateSkill(skillId: string, skillMd: string, more: { files: BundleFile[]; revision: string }): Promise<void> {
  await request(skillPath(skillId), { method: 'PUT', headers: writeHeaders, body: JSON.stringify({ skillMd, ...more }) });
}

export async function deleteSkill(skillId: string): Promise<void> {
  await request(skillPath(skillId), { method: 'DELETE', headers: csrfHeader });
}
