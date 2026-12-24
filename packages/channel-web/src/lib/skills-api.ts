/**
 * The skills your agents have: the requests behind the Skills pages (`packages/skills/src/skills-routes.ts`).
 *
 *   GET    /api/skills       → SkillsPageData
 *   GET    /api/skills/:id   → SkillPageData
 *   PUT    /api/skills/:id   SkillSaveInput
 *   DELETE /api/skills/:id
 *
 * An id is checked before a path is built from it. `encodeURIComponent` leaves `..` alone and the browser then resolves
 * it, so a crafted link could otherwise aim a write at another route. An id no skill can have is answered here, as the
 * server would: 404.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SkillPageData, SkillSaveInput, SkillsPageData } from '@ax/skills';
import { HttpError, httpFetch, logRequestFailure } from './http';
import { toReadOutcome, type ReadOutcome } from './read-register';

const SKILLS = '/api/skills';
const SKILL_ID = /^[a-z][a-z0-9-]{0,63}$/;
const CSRF = { 'x-requested-with': 'ax-admin' } as const;

/** As the route says it. */
const STEPS_TOO_LONG = 'Write how it’s done, in up to 500,000 characters.';

const REFUSALS = [
  'title-taken', 'invalid-title', 'invalid-description', 'invalid-steps', 'changed', 'unsafe',
] as const;
export type SkillRefusal = (typeof REFUSALS)[number];

/** A save the server turned down with a reason. `message` is that reason, written for the person. */
export class SkillRefused extends HttpError {
  constructor(path: string, status: number, readonly code: SkillRefusal, message: string) {
    super(path, status, message);
    this.name = 'SkillRefused';
  }
}

function skillPath(id: string): string {
  if (!SKILL_ID.test(id)) throw new HttpError(SKILLS, 404);
  return `${SKILLS}/${id}`;
}

async function request(path: string, init?: RequestInit): Promise<Response> {
  const res = await httpFetch(path, init);
  if (res.ok) return res;
  const { code, error } = ((await res.json().catch(() => null)) ?? {}) as { code?: unknown; error?: unknown };
  const known = REFUSALS.find((c) => c === code);
  if (known !== undefined && typeof error === 'string') throw new SkillRefused(path, res.status, known, error);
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

export function readSkills(): Promise<SkillsPageData> {
  return readJson(SKILLS);
}

export async function readSkill(id: string): Promise<SkillPageData> {
  return readJson(skillPath(id));
}

/**
 * Refused (`SkillRefused`) with `changed` when the skill isn't the one `revision` was read from, and with `unsafe` when
 * the safety check has a warning. Send the same again with `anyway` to save it after that.
 */
export async function saveSkill(id: string, input: SkillSaveInput): Promise<void> {
  const path = skillPath(id);
  try {
    await request(path, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...CSRF },
      body: JSON.stringify(input),
    });
  } catch (e) {
    // The web server turns a very large save away before the route can say why. Only the steps can be that long.
    if (e instanceof HttpError && e.status === 413) throw new SkillRefused(path, 413, 'invalid-steps', STEPS_TOO_LONG);
    throw e;
  }
}

export async function deleteSkill(id: string): Promise<void> {
  await request(skillPath(id), { method: 'DELETE', headers: CSRF });
}

export type SkillsRead<T> =
  | { kind: 'loading' }
  | { kind: 'failed'; error: ReadOutcome }
  | { kind: 'ready'; data: T };

/** Reads once shown. `reload` reads again, with what's on screen left there until the new answer comes. */
function useRead<T>(read: () => Promise<T>, context: string): { state: SkillsRead<T>; reload: () => Promise<void> } {
  const [state, setState] = useState<SkillsRead<T>>({ kind: 'loading' });
  // Only the newest read may draw, and none once the page has gone.
  const newest = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++newest.current;
    setState((now) => (now.kind === 'ready' ? now : { kind: 'loading' }));
    let next: SkillsRead<T>;
    try {
      next = { kind: 'ready', data: await read() };
    } catch (e) {
      logRequestFailure(e, context);
      next = { kind: 'failed', error: toReadOutcome(e) };
    }
    if (mine === newest.current) setState(next);
  }, [read, context]);
  useEffect(() => {
    void reload();
    return () => {
      newest.current += 1;
    };
  }, [reload]);
  return { state, reload };
}

export function useSkills() {
  return useRead(readSkills, 'skills');
}

export function useSkill(id: string) {
  return useRead(useCallback(() => readSkill(id), [id]), 'skill');
}
