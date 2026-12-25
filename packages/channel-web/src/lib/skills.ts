/**
 * The company's skills, for the admins who look after them: the requests behind Admin › Skills
 * (`packages/skills/src/admin-routes.ts`). A person's own go through `lib/skills-api.ts`.
 *
 *   GET    /admin/skills      → { skills: CompanySkillItem[] }
 *   GET    /admin/skills/:id  → CompanySkill
 *   POST   /admin/skills      { skillMd, files, anyway? }
 *   PUT    /admin/skills/:id  { skillMd, files, anyway?, revision }
 *   DELETE /admin/skills/:id
 *
 * SECURITY: the server lets only admins in. What the pages hide is for convenience.
 *
 * An id is checked before a path is built from it, as in `lib/skills-api.ts`.
 */
import type { BundleFile, CompanySkill, CompanySkillItem } from '@ax/skills';
import { HttpError, httpFetch } from './http';
import { isSkillId } from './skill-id';
import type { Concern } from './skills-api';

const CSRF = { 'x-requested-with': 'ax-admin' } as const;

/** What the server turned down with a reason. `message` is that reason, written for the admin. */
export class CompanySkillRefused extends HttpError {
  constructor(path: string, status: number, readonly code: string, message: string) {
    super(path, status, message);
    this.name = 'CompanySkillRefused';
  }
}

const SKILLS = '/admin/skills';

function skillPath(id: string): string {
  if (!isSkillId(id)) throw new HttpError(SKILLS, 404);
  return `${SKILLS}/${id}`;
}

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

export async function listSkills(): Promise<CompanySkillItem[]> {
  return (await readJson<{ skills: CompanySkillItem[] }>(SKILLS)).skills;
}

export async function getSkill(id: string): Promise<CompanySkill> {
  return readJson(skillPath(id));
}

/** `anyway`: what they were told about exactly this, and save it in spite of. */
interface Sent {
  files: BundleFile[];
  anyway?: Concern;
}

const send = (path: string, method: 'POST' | 'PUT', body: unknown) =>
  request(path, { method, headers: { 'content-type': 'application/json', ...CSRF }, body: JSON.stringify(body) });

/** Its id is made from its name. Refused with `title-taken` when the company has one called that. */
export async function addSkill(skillMd: string, sent: Sent): Promise<void> {
  await send(SKILLS, 'POST', { skillMd, ...sent });
}

/**
 * The files replace all the ones it has. `revision` is of the version this goes on top of: refused with `changed` when
 * everyone has another by now, and with a 404 when it is gone.
 */
export async function updateSkill(id: string, skillMd: string, sent: Sent & { revision: string }): Promise<void> {
  await send(skillPath(id), 'PUT', { skillMd, ...sent });
}

export async function deleteSkill(id: string): Promise<void> {
  await request(skillPath(id), { method: 'DELETE', headers: CSRF });
}
