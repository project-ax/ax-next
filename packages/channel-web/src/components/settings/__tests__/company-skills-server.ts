/** Stands in for /admin/skills (`packages/skills/src/admin-routes.ts`), as far as the pages can tell. */
import { vi } from 'vitest';
import type { CompanySkill } from '@ax/skills';

export const REST = 'license: MIT\nspec: 1.0\n';
export function companySkill(more: Partial<CompanySkill> = {}): CompanySkill {
  const { id = 'ticket-triage', title = 'Ticket triage', description = 'Sort new tickets.' } = more;
  return {
    id,
    title,
    description,
    bodyMd: 'Read the whole thread.',
    manifestYaml: `name: ${id}\ntitle: ${title}\ndescription: ${description}\n${REST}`,
    connectors: [],
    files: [],
    version: 0,
    defaultAttached: false,
    updatedAt: '2026-12-25T00:00:00.000Z',
    scope: 'global',
    revision: 'one',
    author: null,
    ...more,
  };
}

export interface Refusal {
  status: number;
  code?: string;
  error: string;
}
export const refusal = (status: number, code: string, error: string): Refusal => ({ status, code, error });
export const CHANGED = refusal(409, 'changed', 'This skill changed after you opened it. Copy what you wrote, then open it again.');
export const UNSAFE = refusal(422, 'unsafe', 'Check this before you save. It seems to tell your agent to ignore its rules.');
export const UNCHECKED = refusal(422, 'unchecked', 'We couldn’t check this one. Read it closely before you save it.');

export interface Write {
  method: 'POST' | 'PUT';
  id: string | null;
  skillMd: string;
  files: { path: string; contents: string }[];
  revision?: string;
  anyway?: string;
}

/** `skill`: what everyone has now; null once it is gone. A test changes it while a page is open. */
export function companySkillsServer(skill: CompanySkill | null) {
  const server = {
    skill,
    connectors: [{ id: 'help-desk', name: 'Help desk' }, { id: 'calendar', name: 'Calendar' }] as { id: string; name: string }[] | null,
    /** The answers to the next writes, before anything else is looked at. */
    refuse: [] as (Refusal | 'offline')[],
    /** The answers to the next reads of a skill. */
    refuseRead: [] as Refusal[],
    writes: [] as Write[],
    /** A write waits for this one. */
    hold: null as Promise<void> | null,
    /** The same, for a read of a skill. */
    holdRead: null as (() => Promise<void>) | null,
  };
  const answer = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status });
  const refused = ({ status, code, error }: Refusal) => answer(status, { error, ...(code === undefined ? {} : { code }) });
  const handle = async (url: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? 'GET';
    if (url === '/settings/connectors') return server.connectors === null ? answer(500, {}) : answer(200, { connectors: server.connectors });
    const [, id = null] = /^\/admin\/skills(?:\/([a-z0-9-]+))?$/.exec(url) ?? [];
    if (method === 'GET') {
      await server.holdRead?.();
      const failure = server.refuseRead.shift();
      if (failure !== undefined) return refused(failure);
      return server.skill?.id === id ? answer(200, server.skill) : answer(404, { error: 'not-found' });
    }
    if (method !== 'POST' && method !== 'PUT') throw new Error(`${method} ${url}`);
    const body = JSON.parse(String(init?.body)) as Omit<Write, 'method' | 'id'>;
    server.writes.push({ method, id, ...body });
    await server.hold;
    const failure = server.refuse.shift();
    if (failure === 'offline') throw new TypeError('Failed to fetch');
    if (failure !== undefined) return refused(failure);
    if (method === 'POST') return answer(201, { skillId: 'made-from-its-name' });
    if (server.skill?.id !== id) return answer(404, { error: 'not-found' });
    if (server.skill.revision !== body.revision) return refused(CHANGED);
    // The steps and the files are all that a test looks at after this.
    const bodyMd = body.skillMd.replace(/^---\n[^]*?\n---\n/, '');
    server.skill = { ...server.skill, bodyMd, files: body.files, revision: `save ${server.writes.length}` };
    return answer(200, { skillId: id });
  };
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => handle(String(input), init)));
  return server;
}
