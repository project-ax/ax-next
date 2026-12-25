/**
 * The skills routes, kept in memory behind `fetch`, so a test drives the real client. It keeps the rules the pages
 * depend on: who may change what, a save from an old copy is refused, a question is answered once, and what somebody
 * asks to share is for admins.
 */
import { vi } from 'vitest';
import type { BundleFile, Offer, SharePreview, ShareRefusal, ShareRequest, SkillItem, SkillSaveInput, SkillShare, SkillText } from '@ax/skills';

export interface StoredSkill extends SkillItem {
  steps: string;
  revision: string;
  share: SkillShare | null;
  /** With what is in them. The page gets their names. */
  files: BundleFile[];
  /** What everyone has now, where that is another version than theirs. */
  everyones?: Everyones;
}

export interface Everyones {
  version: string;
  title: string;
  description: string;
  steps: string;
  files?: BundleFile[];
}

/** An offer, with what is in its files. */
export interface StoredOffer extends Offer {
  contents: Record<string, string>;
}

/** What somebody asks to share, with what is in its files, and in those it changes or takes away. */
export interface StoredRequest extends ShareRequest {
  contents: Record<string, string>;
  replaces: Record<string, string>;
}

/** What was sent for an offer. */
export interface OfferAnswer {
  offerId: string;
  answer: 'save' | 'no';
  edit?: SkillText;
  anyway?: 'unsafe' | 'unchecked';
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
    share: { state: over.sharing === 'shared' ? 'shared' : 'private', nameTaken: null },
    ...over,
  };
}

/** A colleague's. */
export function shared(id: string, author: string | null, over: Partial<StoredSkill> = {}): StoredSkill {
  return skill(id, { mine: false, author, sharing: 'shared', share: null, ...over });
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
    everyoneHas: null,
    createdAt: '2026-12-24T10:00:00.000Z',
    contents,
    ...rest,
  };
}

/** Noor asks to share her new "Ticket triage", unless `over` says otherwise. */
export function shareRequest(over: Partial<StoredRequest> = {}): StoredRequest {
  const { contents = {}, ...rest } = over;
  return {
    requestId: '5e0c1b1e-0d3a-4c4e-8a56-1f2b3c4d5e01',
    aboutSkill: 'noors-triage',
    title: 'Ticket triage',
    author: 'Noor',
    description: 'Urgent tickets first.',
    steps: '1. Read the thread.\n2. Sort it.\n',
    files: Object.keys(contents).map((path) => ({ path, change: 'new' })),
    worksWith: [],
    replacesTitle: null,
    replacesDescription: null,
    replacesSteps: null,
    replacesWorksWith: null,
    replacesVersion: null,
    unreadable: null,
    warning: null,
    nameTaken: null,
    createdAt: '2026-12-24T10:00:00.000Z',
    contents,
    replaces: {},
    ...rest,
  };
}

export type Reply = Response | Promise<Response | null>;

export function skillsServer(
  skills: StoredSkill[],
  {
    canTeach = true,
    admin = false,
    offers = [],
    shareRequests = [],
    refusals = [],
  }: { canTeach?: boolean; admin?: boolean; offers?: StoredOffer[]; shareRequests?: StoredRequest[]; refusals?: ShareRefusal[] } = {},
) {
  const server = {
    canTeach,
    /** Whether whoever is signed in is an admin. */
    admin,
    skills,
    /** What people ask to share, as long as it waits. */
    shareRequests,
    /** The ones that don't wait any more, with the code an answer to them is refused with. */
    closedRequests: new Map<string, [code: string, words: string]>(),
    shareAnswers: [] as { requestId: string; answer: 'yes' | 'no'; replacesVersion?: string | null }[],
    refusals,
    /** What the company is called. It may have no name. */
    company: 'Example Co',
    /** What was sent to share a skill. */
    shares: [] as { id: string; revision?: string; replacesVersion?: string | null; anyway?: 'unsafe' | 'unchecked' }[],
    /** The ones still waiting. */
    offers,
    answers: [] as OfferAnswer[],
    /** The ids of the ones that were answered. */
    answered: new Set<string>(),
    /** What was asked for: `GET /api/skills`. */
    requests: [] as string[],
    saves: [] as SkillSaveInput[],
    /** The safety check looked at only some of it. Whoever puts a skill before everyone at once hears of that. */
    unchecked: false,
    /** The safety check: what it says about a save, or null. */
    flags: null as ((save: SkillText) => string | null) | null,
    /** Answers the next request itself, or passes when it returns null. */
    intercept: null as ((method: string, path: string) => Reply | null) | null,
  };
  const answer = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? 'GET';
    const asked = String(input);
    const [path = '', query = ''] = asked.split('?');
    server.requests.push(`${method} ${asked}`);
    const own = server.intercept === null ? null : await server.intercept(method, path);
    if (own !== null) return own;
    const notFound = () => Response.json({ error: 'not-found' }, { status: 404 });
    const forbidden = () => Response.json({ error: 'forbidden' }, { status: 403 });
    const done = () => new Response(null, { status: 204 });
    const fromTheApp = new Headers(init?.headers).get('x-requested-with') === 'ax-admin';
    if (path === '/api/branding') {
      return Response.json({ name: server.company, logoType: 'full', light: false, dark: false, version: '' });
    }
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
      if (sent.answer === 'save') {
        const atOnce = server.admin && waiting.everyoneHas === 'this';
        const warning = sent.edit === undefined && !atOnce ? null : (server.flags?.(sent.edit ?? waiting) ?? null);
        if (warning !== null && sent.anyway !== 'unsafe') return refusal(422, 'unsafe', warning);
        if (atOnce && server.unchecked && sent.anyway === undefined) return refusal(422, 'unchecked', UNCHECKED_SAVE);
      }
      server.offers = server.offers.filter((o) => o !== waiting);
      server.answered.add(offerId);
      return Response.json(sent.answer === 'no' ? { status: 'declined' } : { status: 'saved', skillId: waiting.replaces ?? 'compare-quotes' });
    }
    if (path.startsWith('/api/skill-share-refusals')) {
      if (method === 'GET') return Response.json({ refusals: server.refusals });
      const id = path.split('/')[3];
      if (!server.refusals.some((r) => r.requestId === id)) return notFound();
      server.refusals = server.refusals.filter((r) => r.requestId !== id);
      return done();
    }
    if (path.startsWith('/api/skill-share-requests')) {
      if (!server.admin) return forbidden();
      if (path === '/api/skill-share-requests') {
        return Response.json({ requests: server.shareRequests.map(({ contents: _contents, replaces: _replaces, ...r }) => r) });
      }
      const [, , , requestId = '', rest] = path.split('/');
      const waiting = server.shareRequests.find((r) => r.requestId === requestId);
      if (rest === 'files') {
        if (waiting === undefined) return notFound();
        const list = (of: Record<string, string>) => Object.entries(of).map(([at, contents]) => ({ path: at, contents }));
        return Response.json({ files: list(waiting.contents), replaces: list(waiting.replaces), replacesVersion: waiting.replacesVersion });
      }
      const closed = server.closedRequests.get(requestId);
      if (closed !== undefined) return refusal(409, ...closed);
      if (waiting === undefined) return notFound();
      const sent = JSON.parse(String(init?.body)) as Omit<(typeof server.shareAnswers)[number], 'requestId'>;
      server.shareAnswers.push({ requestId, ...sent });
      if (sent.answer === 'yes') {
        if (waiting.unreadable !== null) return refusal(409, 'unreadable', UNREADABLE[waiting.unreadable]);
        if (waiting.nameTaken !== null) return refusal(409, 'name-taken', 'The name is taken.');
        if (sent.replacesVersion !== waiting.replacesVersion) return refusal(409, 'changed', 'Compare them again.');
      }
      server.shareRequests = server.shareRequests.filter((r) => r !== waiting);
      server.closedRequests.set(requestId, ['already-answered', 'This was answered somewhere else.']);
      return Response.json({ status: sent.answer === 'yes' ? 'shared' : 'declined' });
    }
    const found = server.skills.find((s) => [s.id, `${s.id}/files`, `${s.id}/share`, `${s.id}/share/files`].some((at) => path === `/api/skills/${at}`));
    if (found === undefined) return notFound();
    if (path.endsWith('/share/files')) {
      return Response.json({ files: found.files, replaces: found.everyones?.files ?? [], replacesVersion: found.everyones?.version ?? null });
    }
    if (path.endsWith('/files')) return Response.json({ files: found.files });
    if (path.endsWith('/share')) {
      if (method === 'GET') return found.mine ? Response.json(comparisonOf(found)) : forbidden();
      if (method === 'POST') {
        if (!found.mine || !server.canTeach) return forbidden();
        const sent = JSON.parse(String(init?.body)) as Omit<(typeof server.shares)[number], 'id'>;
        server.shares.push({ id: found.id, ...sent });
        if (sent.revision !== found.revision) return refusal(409, 'changed', 'Read it again, then share it.');
        if (server.admin) {
          if (sent.replacesVersion !== (found.everyones?.version ?? null)) return refusal(409, 'changed', COMPARE_AGAIN);
          const warning = server.flags?.(found) ?? null;
          if (warning !== null && sent.anyway !== 'unsafe') return refusal(422, 'unsafe', warning);
          if (warning === null && server.unchecked && sent.anyway === undefined) return refusal(422, 'unchecked', UNCHECKED);
        }
        const state = server.admin ? 'shared' : found.sharing === 'shared' ? 'change-waiting' : 'waiting';
        Object.assign(found, { share: { state, nameTaken: null }, sharing: server.admin ? 'shared' : found.sharing });
        return Response.json({ status: server.admin ? 'shared' : 'waiting' });
      }
      // Whoever shared it, also without a copy of their own.
      if (!found.mine && !server.admin && found.share?.keptBy !== undefined) return forbidden();
      const waits = found.share?.state === 'waiting' || found.share?.state === 'change-waiting';
      if (query === 'only=request') {
        if (!waits) return refusal(409, 'sharing-changed', 'An admin has answered already.');
        found.share = { state: found.share?.state === 'waiting' ? 'private' : 'differs', nameTaken: null };
      } else if (found.mine) Object.assign(found, { sharing: 'private', share: { state: 'private', nameTaken: null } });
      else server.skills = server.skills.filter((s) => s !== found);
      return done();
    }
    if (method === 'GET') return Response.json({ ...found, files: found.files.map((f) => f.path), canTeach: server.canTeach });
    if (!fromTheApp) return new Response(null, { status: 403 });
    if (!found.mine) return forbidden();
    if (method === 'DELETE') {
      if (query !== `sharing=${found.sharing}`) return refusal(409, 'sharing-changed', 'Nothing was deleted. Who has this changed.');
      server.skills = server.skills.filter((s) => s !== found);
      return done();
    }
    const save = JSON.parse(String(init?.body)) as SkillSaveInput;
    server.saves.push(save);
    const { revision, anyway, ...changes } = save;
    if (revision !== found.revision) return refusal(409, 'changed', 'It changed.');
    const warning = server.flags?.(save) ?? null;
    if (warning !== null && anyway !== 'unsafe') return refusal(422, 'unsafe', warning);
    if (server.admin && found.share?.state === 'shared' && server.unchecked && anyway === undefined) return refusal(422, 'unchecked', UNCHECKED_SAVE);
    Object.assign(found, changes, { revision: `${revision}+` });
    // A change to what everyone has, or is asked to have, goes the same way.
    if (found.share?.state === 'shared' && !server.admin) found.share = { state: 'change-waiting', nameTaken: null };
    return done();
  };
  vi.stubGlobal('fetch', vi.fn(answer));
  return server;
}

export type SkillsServer = ReturnType<typeof skillsServer>;

/** What the card and the dialog say when everyone's version is another one than it was. */
export const LOOK_AGAIN = 'Everyone’s version changed. Have another look.';
/** As the server says them. */
const COMPARE_AGAIN = 'Everyone’s version has changed since you read it. Compare them again.';
export const UNCHECKED = 'We couldn’t check this one. Read it closely before you share it.';
export const UNCHECKED_SAVE = 'We couldn’t check this one. Read it closely before you save it.';
export const UNREADABLE = {
  request: 'We can’t open this one’s files, so it can’t be shared.',
  everyones: 'We can’t open the files everyone has now, so we can’t compare them.',
};

function comparisonOf({ title, description, steps, files, worksWith, revision, everyones }: StoredSkill): SharePreview {
  const theirs = everyones?.files ?? [];
  const change = (path: string, contents: string) => {
    const before = theirs.find((f) => f.path === path);
    return before === undefined ? 'new' : before.contents === contents ? 'same' : 'changed';
  };
  const names = worksWith.map((c) => c.name);
  return {
    revision,
    title,
    description,
    steps,
    files: [
      ...files.map((f) => ({ path: f.path, change: change(f.path, f.contents) }) as const),
      ...theirs.filter((f) => !files.some((own) => own.path === f.path)).map((f) => ({ path: f.path, change: 'removed' }) as const),
    ],
    worksWith: names,
    replacesTitle: everyones?.title ?? null,
    replacesDescription: everyones?.description ?? null,
    replacesSteps: everyones?.steps ?? null,
    replacesWorksWith: everyones === undefined ? null : names,
    replacesVersion: everyones?.version ?? null,
  };
}

export function refusal(status: number, code: string, error: string): Response {
  return Response.json({ error, code }, { status });
}
