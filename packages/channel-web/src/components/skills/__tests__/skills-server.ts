/**
 * The skills routes, kept in memory behind `fetch`, so a test drives the real client. It keeps the rules the pages
 * depend on: who may change what, a save from an old copy is refused, and an offer is answered once.
 */
import { vi } from 'vitest';
import type { BundleFile, Offer, SkillItem, SkillSaveInput, SkillText } from '@ax/skills';

export interface StoredSkill extends SkillItem {
  steps: string;
  revision: string;
  /** With what is in them. The page gets their names. */
  files: BundleFile[];
}

/** An offer, with what is in its files. */
export interface StoredOffer extends Offer {
  contents: Record<string, string>;
}

/** What was sent for an offer. */
export interface OfferAnswer {
  offerId: string;
  answer: 'save' | 'no';
  edit?: SkillText;
  anyway?: boolean;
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
    files: [],
    ...over,
  };
}

/** A colleague's. */
export function shared(id: string, author: string | null, over: Partial<StoredSkill> = {}): StoredSkill {
  return skill(id, { mine: false, author, sharing: 'shared', ...over });
}

/** Juniper's offer of "Compare quotes" in the chat `chat-1`, which the person asked for, unless `over` says otherwise. */
export function offer(over: Partial<StoredOffer> = {}): StoredOffer {
  const { contents = {}, ...rest } = over;
  return {
    offerId: '2f1c5a52-6d0f-4c55-9d1b-0a3a5f6f7f10',
    ownerUserId: 'user-1',
    agentId: 'juniper',
    conversationId: 'chat-1',
    kind: 'asked',
    title: 'Compare quotes',
    description: 'Compare supplier quotes.',
    steps: '1. Read each quote.\n2. Make a table.\n',
    files: Object.keys(contents).map((path) => ({ path, change: 'new' })),
    replaces: null,
    replacesTitle: null,
    createdAt: '2026-12-24T10:00:00.000Z',
    contents,
    ...rest,
  };
}

export type Reply = Response | Promise<Response>;

export function skillsServer(
  skills: StoredSkill[],
  { canTeach = true, offers = [] }: { canTeach?: boolean; offers?: StoredOffer[] } = {},
) {
  const server = {
    canTeach,
    skills,
    /** The ones still waiting. */
    offers,
    answers: [] as OfferAnswer[],
    /** The ids of the ones that were answered. */
    answered: new Set<string>(),
    /** What was asked for: `GET /api/skills`. */
    requests: [] as string[],
    saves: [] as SkillSaveInput[],
    /** The safety check: what it says about a save, or null. */
    flags: null as ((save: SkillText) => string | null) | null,
    /** Answers the next request itself, or passes when it returns null. */
    intercept: null as ((method: string, path: string) => Reply | null) | null,
  };
  const answer = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? 'GET';
    const path = String(input);
    server.requests.push(`${method} ${path}`);
    const own = server.intercept?.(method, path) ?? null;
    if (own !== null) return own;
    const notFound = () => Response.json({ error: 'not-found' }, { status: 404 });
    const fromTheApp = new Headers(init?.headers).get('x-requested-with') === 'ax-admin';
    if (path === '/api/skills') {
      const list = server.skills.map(({ steps: _steps, revision: _revision, files: _files, ...item }) => item);
      return Response.json({ canTeach: server.canTeach, skills: list });
    }
    if (path.startsWith('/api/skill-offers')) {
      if (path === '/api/skill-offers') {
        return Response.json({ offers: server.canTeach ? server.offers.map(({ contents: _contents, ...o }) => o) : [] });
      }
      const [, , , offerId = '', rest] = path.split('/');
      const waiting = server.offers.find((o) => o.offerId === offerId);
      if (rest === 'files') {
        if (waiting === undefined) return notFound();
        return Response.json({ files: waiting.files.map((f) => ({ path: f.path, contents: waiting.contents[f.path] ?? '' })) });
      }
      if (!fromTheApp) return new Response(null, { status: 403 });
      if (server.answered.has(offerId)) return refusal(409, 'already-answered', 'This was answered somewhere else.');
      if (waiting === undefined) return notFound();
      const sent = JSON.parse(String(init?.body)) as Omit<OfferAnswer, 'offerId'>;
      server.answers.push({ offerId, ...sent });
      const warning = sent.edit === undefined ? null : (server.flags?.(sent.edit) ?? null);
      if (warning !== null && sent.anyway !== true) return refusal(422, 'unsafe', warning);
      server.offers = server.offers.filter((o) => o !== waiting);
      server.answered.add(offerId);
      return Response.json(sent.answer === 'no' ? { status: 'declined' } : { status: 'saved', skillId: waiting.replaces ?? 'compare-quotes' });
    }
    const found = server.skills.find((s) => path === `/api/skills/${s.id}` || path === `/api/skills/${s.id}/files`);
    if (found === undefined) return notFound();
    if (path.endsWith('/files')) return Response.json({ files: found.files });
    if (method === 'GET') return Response.json({ ...found, files: found.files.map((f) => f.path), canTeach: server.canTeach });
    if (!fromTheApp) return new Response(null, { status: 403 });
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
