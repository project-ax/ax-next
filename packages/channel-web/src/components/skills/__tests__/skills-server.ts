/**
 * The skills routes, kept in memory behind `fetch`, so a test drives the real client. It keeps the rules the pages
 * depend on: who may change what, and a save from an old copy is refused.
 */
import { vi } from 'vitest';
import type { SkillItem, SkillSaveInput } from '@ax/skills';

export interface StoredSkill extends SkillItem {
  steps: string;
  revision: string;
}

/** One of your own, unless `over` says otherwise. */
export function skill(id: string, over: Partial<StoredSkill> = {}): StoredSkill {
  return {
    id,
    title: id,
    description: `About ${id}`,
    mine: true,
    author: null,
    sharing: 'private',
    worksWith: [],
    steps: `Steps for ${id}`,
    revision: 'r1',
    ...over,
  };
}

/** A colleague's. */
export function shared(id: string, author: string | null, over: Partial<StoredSkill> = {}): StoredSkill {
  return skill(id, { mine: false, author, sharing: 'shared', ...over });
}

export type Reply = Response | Promise<Response>;

export function skillsServer(skills: StoredSkill[], { canTeach = true }: { canTeach?: boolean } = {}) {
  const server = {
    canTeach,
    skills,
    /** What was asked for: `GET /api/skills`. */
    requests: [] as string[],
    saves: [] as SkillSaveInput[],
    /** The safety check: what it says about a save, or null. */
    flags: null as ((save: SkillSaveInput) => string | null) | null,
    /** Answers the next request itself, or passes when it returns null. */
    intercept: null as ((method: string, path: string) => Reply | null) | null,
  };
  const answer = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? 'GET';
    const path = String(input);
    server.requests.push(`${method} ${path}`);
    const own = server.intercept?.(method, path) ?? null;
    if (own !== null) return own;
    if (path === '/api/skills') {
      const list = server.skills.map(({ steps: _steps, revision: _revision, ...item }) => item);
      return Response.json({ canTeach: server.canTeach, skills: list });
    }
    const found = server.skills.find((s) => path === `/api/skills/${s.id}`);
    if (found === undefined) return Response.json({ error: 'not-found' }, { status: 404 });
    if (method === 'GET') return Response.json({ ...found, canTeach: server.canTeach });
    if (new Headers(init?.headers).get('x-requested-with') !== 'ax-admin') return new Response(null, { status: 403 });
    if (!found.mine) return Response.json({ error: 'forbidden' }, { status: 403 });
    if (method === 'DELETE') {
      server.skills = server.skills.filter((s) => s !== found);
      return new Response(null, { status: 204 });
    }
    const save = JSON.parse(String(init?.body)) as SkillSaveInput;
    server.saves.push(save);
    const { revision, anyway, ...changes } = save;
    if (revision !== found.revision) return refusal(409, 'changed', 'It changed.');
    const warning = server.flags?.(save) ?? null;
    if (warning !== null && anyway !== true) return refusal(422, 'unsafe', warning);
    Object.assign(found, changes, { revision: `${revision}+` });
    return new Response(null, { status: 204 });
  };
  vi.stubGlobal('fetch', vi.fn(answer));
  return server;
}

export type SkillsServer = ReturnType<typeof skillsServer>;

export function refusal(status: number, code: string, error: string): Response {
  return Response.json({ error, code }, { status });
}
