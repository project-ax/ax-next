/**
 * The skills your agents have, the ones they offered you, and sharing one with everyone: the requests behind the Skills
 * pages and behind the cards that ask (`packages/skills/src/{skills,offer,share}-routes.ts`).
 *
 *   GET    /api/skills                                → SkillsPageData
 *   GET    /api/skills/:id                            → SkillPageData
 *   GET    /api/skills/:id/files                      → { files: BundleFile[] }
 *   PUT    /api/skills/:id                            SkillSaveInput
 *   DELETE /api/skills/:id?sharing=                   shared | private: what the person was told
 *   GET    /api/skills/:id/share                      → SharePreview: yours, and what everyone has now
 *   GET    /api/skills/:id/share/files                → { files, replaces: BundleFile[], replacesVersion }
 *   POST   /api/skills/:id/share                      { revision, replacesVersion, anyway? } → { status: 'waiting' | 'shared' }
 *   DELETE /api/skills/:id/share[?only=request]
 *   GET    /api/skill-offers                          → SkillsOffersOutput
 *   GET    /api/skill-offers/:offerId/files           → { files: BundleFile[] }
 *   POST   /api/skill-offers/:offerId                 { answer, edit?, anyway? }
 *   GET    /api/skill-share-refusals                  → { refusals: ShareRefusal[] }
 *   DELETE /api/skill-share-refusals/:requestId
 *
 * For admins:
 *
 *   GET    /api/skill-share-requests                  → { requests: ShareRequest[] }
 *   GET    /api/skill-share-requests/:requestId/files → { files, replaces: BundleFile[], replacesVersion }
 *   POST   /api/skill-share-requests/:requestId       { answer, replacesVersion? }
 *
 * An id is checked before a path is built from it. `encodeURIComponent` leaves `..` alone and the browser then resolves
 * it, so a crafted link could otherwise aim a write at another route. An id no skill can have is answered here, as the
 * server would: 404.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BundleFile, Offer, SharePreview, ShareRefusal, ShareRequest, SkillItem, SkillPageData, SkillSaveInput, SkillsPageData, SkillText,
} from '@ax/skills';
import { HttpError, httpFetch, logRequestFailure } from './http';
import { toReadOutcome, type ReadOutcome } from './read-register';
import { isSkillOfferId } from './workspace-route';

/** What the safety check made them stop for: a warning, or that it couldn't look at all of it. */
export type Concern = 'unsafe' | 'unchecked';

/** Whether it is that, and nothing else, that keeps this from going out. */
export const isConcern = (e: unknown): e is SkillRefused & { code: Concern } =>
  e instanceof SkillRefused && (e.code === 'unsafe' || e.code === 'unchecked');

const SKILLS = '/api/skills';
const OFFERS = '/api/skill-offers';
const SHARE_REQUESTS = '/api/skill-share-requests';
const SHARE_REFUSALS = '/api/skill-share-refusals';
const SKILL_ID = /^[a-z][a-z0-9-]{0,63}$/;
export const isSkillId = (id: string): boolean => SKILL_ID.test(id);
const CSRF = { 'x-requested-with': 'ax-admin' } as const;

/** As the route says it. */
const STEPS_TOO_LONG = 'Write how it’s done, in up to 500,000 characters.';

const REFUSALS = [
  'title-taken', 'invalid-title', 'invalid-description', 'invalid-steps', 'changed', 'unsafe', 'unchecked',
  'already-answered', 'name-taken', 'sharing-changed', 'asked-again', 'taken-back', 'too-many', 'unreadable',
] as const;
export type SkillRefusal = (typeof REFUSALS)[number];

/** What the server turned down with a reason. `message` is that reason, written for the person. */
export class SkillRefused extends HttpError {
  constructor(path: string, status: number, readonly code: SkillRefusal, message: string) {
    super(path, status, message);
    this.name = 'SkillRefused';
  }
}

function skillPath(id: string): string {
  if (!isSkillId(id)) throw new HttpError(SKILLS, 404);
  return `${SKILLS}/${id}`;
}

/** The path of one offer, request or refusal. Their ids look the same. */
function pathOf(list: typeof OFFERS | typeof SHARE_REQUESTS | typeof SHARE_REFUSALS, id: string): string {
  if (!isSkillOfferId(id)) throw new HttpError(list, 404);
  return `${list}/${id}`;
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

/** A list that has to be in the answer. An older server can answer with a page instead, which is no empty list. */
async function readList<T>(path: string, name: string): Promise<T[]> {
  return listIn(await readJson(path), path, name);
}

function listIn<T>(answer: Record<string, unknown>, path: string, name: string): T[] {
  const list = answer[name];
  if (!Array.isArray(list)) throw new Error(`${path}: the answer has no ${name}`);
  return list as T[];
}

/** Send what a person wrote. */
async function send(path: string, method: 'PUT' | 'POST', body: unknown): Promise<Response> {
  try {
    return await request(path, {
      method,
      headers: { 'content-type': 'application/json', ...CSRF },
      body: JSON.stringify(body),
    });
  } catch (e) {
    // The web server turns a very large save away before the route can say why. Only the steps can be that long.
    if (e instanceof HttpError && e.status === 413) throw new SkillRefused(path, 413, 'invalid-steps', STEPS_TOO_LONG);
    throw e;
  }
}

export function readSkills(): Promise<SkillsPageData> {
  return readJson(SKILLS);
}

export async function readSkill(id: string): Promise<SkillPageData> {
  return readJson(skillPath(id));
}

export async function readSkillFiles(id: string): Promise<BundleFile[]> {
  return readList(`${skillPath(id)}/files`, 'files');
}

/**
 * Refused (`SkillRefused`) with `changed` when the skill isn't the one `revision` was read from, and with `unsafe` when
 * the safety check has a warning. With `unchecked` only when everyone would get it at once, and the check couldn't look
 * at all of it. Send the same again with that as `anyway` to save it after that.
 */
export async function saveSkill(id: string, input: SkillSaveInput): Promise<void> {
  await send(skillPath(id), 'PUT', input);
}

const remove = (path: string) => request(path, { method: 'DELETE', headers: CSRF });

/**
 * `sharing` is what the person was told: with `shared`, everyone loses it. Refused with `sharing-changed`, and nothing
 * deleted, when that isn't so any more.
 */
export async function deleteSkill(id: string, sharing: SkillItem['sharing']): Promise<void> {
  await remove(`${skillPath(id)}?sharing=${sharing}`);
}

/** What sharing yours would change for everyone. */
export async function readShareComparison(id: string): Promise<SharePreview> {
  return readJson(`${skillPath(id)}/share`);
}

/** The files of yours, and what everyone has now of the ones it changes or takes away. */
export async function readShareComparisonFiles(id: string): Promise<ComparedFiles> {
  return readComparedFiles(`${skillPath(id)}/share/files`);
}

export interface ShareInput {
  /** The version of theirs that they read. */
  revision: string;
  /** The one everyone had then, or null when there was none. */
  replacesVersion: string | null;
  /** What they were told about it, and share it in spite of. */
  anyway?: Concern;
}

/**
 * Share it with everyone, or ask an admin to: `waiting` until one answers. Refused with `name-taken` when the company
 * has another skill of that name, with `too-many` when too many of theirs wait already, and with `changed` when either
 * version isn't the one in `input` any more. An admin asks nobody, so for them it is refused with `unsafe` when the
 * safety check has a warning, and with `unchecked` when it couldn't look at all of it. Send the same again with that as
 * `anyway` to share it after that.
 */
export async function shareSkill(id: string, input: ShareInput): Promise<'waiting' | 'shared'> {
  const res = await send(`${skillPath(id)}/share`, 'POST', input);
  return ((await res.json()) as { status: 'waiting' | 'shared' }).status;
}

/** Everyone but its author loses it. A change that waits for an admin goes too. */
export async function stopSharing(id: string): Promise<void> {
  await remove(`${skillPath(id)}/share`);
}

/** Take back what you asked. Refused with `sharing-changed` when an admin answered first. */
export async function takeBackRequest(id: string): Promise<void> {
  await remove(`${skillPath(id)}/share?only=request`);
}

/** For admins: what people ask to share, the one that waited longest first. Nobody else has any. */
export async function readShareRequests(): Promise<ShareRequest[]> {
  try {
    return await readList(SHARE_REQUESTS, 'requests');
  } catch (e) {
    // Not an admin any more.
    if (e instanceof HttpError && e.status === 403) return [];
    throw e;
  }
}

/** Exactly what a yes shares, and what everyone has now of the files it changes or takes away. */
export async function readShareRequestFiles(requestId: string): Promise<ComparedFiles> {
  return readComparedFiles(`${pathOf(SHARE_REQUESTS, requestId)}/files`);
}

export interface ComparedFiles {
  files: BundleFile[];
  replaces: BundleFile[];
  /** Which version `replaces` is from: the one the comparison said, or another when it changed between the two reads. */
  replacesVersion: string | null;
}

async function readComparedFiles(path: string): Promise<ComparedFiles> {
  const answer = await readJson<Record<string, unknown>>(path);
  const { replacesVersion } = answer;
  if (replacesVersion !== null && typeof replacesVersion !== 'string') throw new Error(`${path}: the answer has no replacesVersion`);
  return { files: listIn(answer, path, 'files'), replaces: listIn(answer, path, 'replaces'), replacesVersion };
}

/**
 * Yes, to exactly what `request` shows. Refused with `name-taken`, `changed` or `unreadable` while it still waits:
 * `changed` means that everyone has another version than it says. `already-answered`, `asked-again` and `taken-back` mean it doesn't wait.
 */
export async function acceptShareRequest({ requestId, replacesVersion }: Pick<ShareRequest, 'requestId' | 'replacesVersion'>): Promise<void> {
  await send(pathOf(SHARE_REQUESTS, requestId), 'POST', { answer: 'yes', replacesVersion });
}

export async function declineShareRequest(requestId: string): Promise<void> {
  await send(pathOf(SHARE_REQUESTS, requestId), 'POST', { answer: 'no' });
}

/** The skills of yours an admin said no to, until you put that away. */
export async function readShareRefusals(): Promise<ShareRefusal[]> {
  return readList(SHARE_REFUSALS, 'refusals');
}

export async function putAwayShareRefusal(requestId: string): Promise<void> {
  await remove(pathOf(SHARE_REFUSALS, requestId));
}

/** The offers that wait for you, the newest first. */
export async function readSkillOffers(): Promise<Offer[]> {
  return readList(OFFERS, 'offers');
}

/** What is in the files of an offer: exactly what a yes saves. */
export async function readOfferFiles(offerId: string): Promise<BundleFile[]> {
  return readList(`${pathOf(OFFERS, offerId)}/files`, 'files');
}

/**
 * Yes. Gives the id of the skill it became. With `edit`, that is saved instead of what the agent wrote. Refused like
 * {@link saveSkill}'s. `already-answered` means it got its answer somewhere else, and a 404 that it is gone.
 */
export async function saveOffer(offerId: string, more: { edit?: SkillText; anyway?: Concern } = {}): Promise<string> {
  const res = await send(pathOf(OFFERS, offerId), 'POST', { answer: 'save', ...more });
  return ((await res.json()) as { skillId: string }).skillId;
}

export async function declineOffer(offerId: string): Promise<void> {
  await send(pathOf(OFFERS, offerId), 'POST', { answer: 'no' });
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
