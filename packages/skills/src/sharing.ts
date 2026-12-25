/**
 * The rules for sharing: who may share a skill with everyone, what an admin is
 * shown before they answer, and what the answer does. share-requests-store.ts
 * keeps the requests and writes the company's copy.
 *
 * A yes makes every agent follow one person's text, also for people who can't see
 * the skill. So an admin is shown all of what a yes publishes, and nothing else
 * is published. Only a request's author and the admins can learn that it exists.
 */
import { createHash, randomUUID } from 'node:crypto';
import { faultLogFields, PluginError, type AgentContext, type HookBus } from '@ax/core';
import { firstHiddenCharacter } from '@ax/core/surface-text';
import { atMost } from './at-most.js';
import { lookUpAuthors } from './author-names.js';
import type { BlobBundleStore } from './blob-bundle-store.js';
import { compareFiles } from './bundle-files.js';
import { connectorNames } from './connector-names.js';
import { isUuid } from './offers.js';
import { takenBy, type Own, type ShareStore, type Taken, type WaitingShare } from './share-requests-store.js';
import { asScanned, scanForNow, shareWarning, type Found } from './skill-text.js';
import { stillAdmin } from './still-admin.js';
import type { SkillsStore } from './store.js';
import { sharedCopy, type PersonSkills, type StoredSkill, type TurnListEntry } from './turn-list.js';
import type {
  BundleFile,
  NameTaken,
  ShareComparison,
  ShareFile,
  SharePreview,
  ShareRefusal,
  ShareRequest,
  SkillDetail,
  SkillShare,
  SkillsAnswerShareInput,
  SkillsAnswerShareOutput,
  SkillsShareInput,
  SkillsShareOutput,
  SkillsStopSharingInput,
  SkillsStopSharingOutput,
} from './types.js';

const PLUGIN_NAME = '@ax/skills';

/** How many of the requests that wait are checked at the same time. After a restart none of them has been. */
const CHECKS_AT_ONCE = 3;
/** How long the list waits for its checks, all together. One that takes longer goes on, for the next look. */
const CHECKS_MS = 10_000;
/**
 * How long a request is left alone after a check that didn't look at all of it. An admin
 * with a chat open looks every ten seconds, and what kept the model from answering is
 * seldom over by then. The scanner keeps what it has read, so the next check goes on there.
 */
const REST_MS = 5 * 60_000;

/** What a yes may publish, in words an admin and the author can check: see {@link ShareComparison}. */
type Text = Pick<ShareComparison, 'title' | 'description' | 'steps'> & { connectors: string[] };

export interface SharingDeps {
  bus: HookBus;
  /** Whether people may teach skills here. Off means nobody asks to share one. Taking back always works. */
  canTeach: boolean;
  shares: ShareStore;
  companyStore: SkillsStore;
  bundleStore: BlobBundleStore;
  /** The skills this person's agents have, the way `skills:for-turn` works them out. */
  skillsOf(ctx: AgentContext, userId: string): Promise<PersonSkills>;
  /** Null when it was deleted a moment ago. */
  readSkill(entry: TurnListEntry, userId: string): Promise<SkillDetail | null>;
}

/** What may be another answer later is asked again: by the first look from `againAt` on. */
interface Checked {
  found: Promise<Found>;
  againAt: number;
}

export interface ComparedFiles {
  /** The ones that get published. */
  files: BundleFile[];
  /** Those of everyone's version that would change or go. */
  replaces: BundleFile[];
  /** The version these are from, to hold against `ShareComparison.replacesVersion`. */
  replacesVersion: string | null;
}

/** Everything here that isn't there for whoever asks throws `not-found`, and `forbidden` when they can see it. */
export interface Sharing {
  /** How far everyone else is with this skill, or null when this person has no say in that. */
  shareOf(viewer: { userId: string; isAdmin: boolean }, entry: TurnListEntry, skills: PersonSkills): Promise<SkillShare | null>;
  /** What sharing this person's own skill would publish, next to what everyone has now. For its author. */
  preview(ctx: AgentContext, userId: string, skillId: string): Promise<SharePreview>;
  /** The files that go with {@link preview}, as {@link files}. */
  previewFiles(ctx: AgentContext, userId: string, skillId: string): Promise<ComparedFiles>;
  share(ctx: AgentContext, input: SkillsShareInput): Promise<SkillsShareOutput>;
  stop(ctx: AgentContext, input: SkillsStopSharingInput): Promise<SkillsStopSharingOutput>;
  /** For admins. The connectors are called what `ctx.userId` knows them as. */
  requests(ctx: AgentContext): Promise<ShareRequest[]>;
  /** For admins: what is in the files of a request. */
  files(requestId: string): Promise<ComparedFiles>;
  answer(ctx: AgentContext, input: SkillsAnswerShareInput): Promise<SkillsAnswerShareOutput>;
  /** The noes this person hasn't put away. */
  refusals(userId: string): Promise<ShareRefusal[]>;
  forgetRefusal(userId: string, requestId: string): Promise<void>;
}

const notThere = () => new PluginError({ code: 'not-found', plugin: PLUGIN_NAME, message: 'not found' });
const notAllowed = () => new PluginError({ code: 'forbidden', plugin: PLUGIN_NAME, message: 'not allowed' });

export function createSharing({ bus, canTeach, shares, companyStore, bundleStore, skillsOf, readSkill }: SharingDeps): Sharing {
  /** What the check said about the requests that wait. A request's text never changes, so one answer is enough. */
  const checked = new Map<string, Checked>();
  const inTurn = atMost(CHECKS_AT_ONCE);

  /** The safety check. Text nobody can see counts as hidden, whatever the scanner makes of it. */
  async function check(ctx: AgentContext, id: string, { connectors, ...text }: Text, files: BundleFile[]) {
    const said = await scanForNow(bus, ctx, { ...asScanned(id, text, connectors), files });
    if (said.found !== null && said.found !== 'unchecked') return said;
    const read = [text.title, text.description, text.steps, ...files.map((f) => f.contents)];
    return read.some((part) => firstHiddenCharacter(part) !== null) ? { found: 'obfuscation' as const, provisional: false } : said;
  }

  function checkRequest(ctx: AgentContext, request: WaitingShare, files: BundleFile[]): Promise<Found> {
    const { requestId, bodyMd: steps } = request;
    const before = checked.get(requestId);
    if (before !== undefined && Date.now() < before.againAt) return before.found;
    const now: Checked = {
      againAt: Infinity,
      found: inTurn(() => check(ctx, requestId, { ...request, steps }, files)).then(({ found, provisional }) => {
        // While there is no model to ask, every look tries again: the rules alone are quick.
        if (provisional) now.againAt = Date.now() + (found === 'unchecked' ? REST_MS : 0);
        return found;
      }),
    };
    checked.set(requestId, now);
    return now.found;
  }

  const filesAt = async (ref: string | null): Promise<BundleFile[]> => (ref === null ? [] : bundleStore.readTree(ref));

  const find = async (requestId: string) => (isUuid(requestId) ? shares.get(requestId) : 'none');

  /**
   * Everyone's version of this skill, which `company` says where to find. The version and the texts are from one
   * read: a yes names the version, so it must never be another one than the admin was shown.
   */
  async function everyones(company: readonly StoredSkill[], { authorUserId, skillId }: Own) {
    const found = sharedCopy(company, authorUserId, skillId);
    const now = found === undefined ? null : await companyStore.readStored(found.id);
    return now !== null && sharedCopy([now], authorUserId, skillId) !== undefined ? now : null;
  }

  type Everyones = Awaited<ReturnType<typeof everyones>>;

  /** The connectors' names, as this person knows them. An id without one is shown as it is: it gets published too. */
  async function namesOf(ctx: AgentContext) {
    const names = await connectorNames(bus, ctx, ctx.userId);
    return (ids: string[]) => [...new Set(ids)].map((id) => names.get(id) || id);
  }

  /** This text next to everyone's. */
  function compare(
    { title, description, steps, connectors }: Text,
    files: BundleFile[],
    now: Everyones,
    existing: BundleFile[],
    worksWith: (ids: string[]) => string[],
  ): ShareComparison {
    return {
      title,
      description,
      steps,
      files: withRemoved(files, existing),
      worksWith: worksWith(connectors),
      replacesTitle: now?.title ?? null,
      replacesDescription: now?.description ?? null,
      replacesSteps: now?.steps ?? null,
      replacesWorksWith: now === null ? null : worksWith(now.connectors),
      replacesVersion: now?.contentKey ?? null,
    };
  }

  /** What is in the files of these two. */
  async function compareTexts(files: BundleFile[], own: Own): Promise<ComparedFiles> {
    const now = await everyones(await companyStore.listForTurn(), own);
    const existing = await filesAt(now?.filesRef ?? null);
    const differ = new Set(
      withRemoved(files, existing).filter((f) => f.change === 'changed' || f.change === 'removed').map((f) => f.path),
    );
    return { files, replaces: existing.filter((f) => differ.has(f.path)), replacesVersion: now?.contentKey ?? null };
  }

  /** One of this person's own skills, as it is now. */
  async function ownSkill(ctx: AgentContext, userId: string, skillId: string) {
    const { entries, personal, company } = await skillsOf(ctx, userId);
    const entry = entries.find((e) => e.skill.id === skillId);
    if (entry === undefined) throw notThere();
    if (entry.skill.from !== 'person') throw notAllowed();
    const own: Own = { authorUserId: userId, skillId: entry.storedId };
    const mine = personal.find((s) => s.id === own.skillId);
    const detail = await readSkill(entry, userId);
    if (mine === undefined || detail === null) throw notThere();
    const { title, description, connectors, contentKey } = mine;
    const text: Text = { title, description, connectors, steps: detail.bodyMd };
    return { own, text, files: detail.files, contentKey, revision: entry.skill.revision, company };
  }

  /** `name-taken`, with the name of whoever shared that one. */
  async function nameTaken(ctx: AgentContext, { title, authorUserId }: Pick<Taken, 'title' | 'authorUserId'>) {
    const names = await lookUpAuthors(bus, ctx, new Set(authorUserId === null ? [] : [authorUserId]));
    const by = authorUserId === null ? null : names.get(authorUserId);
    return { status: 'name-taken' as const, title, ...(by ? { takenBy: by } : {}) };
  }

  return {
    async shareOf({ userId, isAdmin }, { skill, storedId }, { personal, company, names }) {
      if (skill.from === 'company') {
        const author = company.find((s) => s.id === storedId)?.authorUserId;
        if (author === undefined || !(isAdmin || author === userId)) return null;
        const share: SkillShare = { state: 'shared', nameTaken: null };
        return author === userId ? share : { ...share, keptBy: names.get(author) === null ? 'nobody' : 'author' };
      }
      const current = sharedCopy(company, userId, storedId);
      const waiting = (await shares.waitingOf(userId)).find((r) => r.skillId === storedId);
      const mine = personal.find((s) => s.id === storedId);
      const other = (title: string | undefined): NameTaken | null => {
        const taken = title === undefined ? undefined : takenBy(company, title, current);
        if (taken === undefined) return null;
        return { title: taken.title, by: (taken.authorUserId !== undefined ? names.get(taken.authorUserId) : null) ?? null };
      };
      if (waiting !== undefined) {
        return { state: current === undefined ? 'waiting' : 'change-waiting', nameTaken: other(waiting.title) };
      }
      if (current === undefined) return { state: 'private', nameTaken: null };
      if (current.readsKey === mine?.readsKey) return { state: 'shared', nameTaken: null };
      return { state: 'differs', nameTaken: other(mine?.title) };
    },

    async preview(ctx, userId, skillId) {
      const [{ own, text, files, revision, company }, worksWith] = await Promise.all([
        ownSkill(ctx, userId, skillId),
        namesOf(ctx),
      ]);
      const now = await everyones(company, own);
      return { ...compare(text, files, now, await filesAt(now?.filesRef ?? null), worksWith), revision };
    },

    async previewFiles(ctx, userId, skillId) {
      const { own, files } = await ownSkill(ctx, userId, skillId);
      return compareTexts(files, own);
    },

    async share(ctx, { userId, isAdmin, skillId, revision, replacesVersion = null, anyway }) {
      if (!canTeach) throw notAllowed();
      const { own, text, files, contentKey, revision: now, company } = await ownSkill(ctx, userId, skillId);
      if (revision !== undefined && revision !== now) return { status: 'changed', what: 'own' };

      // For the log. The skill's own id is made from its title, so that one never goes in there.
      const shareId = randomUUID();
      let found: Found = null;
      let atOnce = isAdmin;
      if (isAdmin) {
        // First, because then there is nothing to check yet.
        const taken = takenBy(company, text.title, sharedCopy(company, userId, own.skillId));
        if (taken !== undefined) return nameTaken(ctx, { title: taken.title, authorUserId: taken.authorUserId ?? null });
        // Nobody else reads this one. Anybody else's is checked for the admin who does.
        ({ found } = await check(ctx, shareId, text, files));
        if (found === 'unchecked' && anyway === undefined) return { status: 'unchecked' };
        if (found !== null && found !== 'unchecked' && anyway !== 'unsafe') return { status: 'unsafe', category: found };
        atOnce = await stillAdmin(bus, ctx, userId);
      }

      // Looks again, now with the locks: the check can take seconds.
      const result = atOnce ? await shares.shareOwn({ ...own, contentKey }, replacesVersion) : await shares.ask({ ...own, contentKey });
      switch (result.status) {
        case 'gone':
          throw notThere();
        case 'name-taken':
          return nameTaken(ctx, result);
        case 'changed':
          return { status: 'changed', what: 'own' };
        case 'compare-again':
          return { status: 'changed', what: 'everyones' };
        case 'too-many':
          return { status: result.status };
      }
      const { status } = result;
      ctx.logger.info('skills_share_asked', { ...(status === 'waiting' ? { requestId: result.requestId } : { shareId }), status });
      if (found !== null && status === 'shared') ctx.logger.warn('skills_shared_after_warning', { shareId, category: found });
      return { status };
    },

    async stop(ctx, { userId, isAdmin, skillId, onlyRequest = false }) {
      const { entries, company, names } = await skillsOf(ctx, userId);
      const entry = entries.find((e) => e.skill.id === skillId);
      if (entry === undefined) throw notThere();
      let own: Own = { authorUserId: userId, skillId: entry.storedId };
      if (entry.skill.from === 'company') {
        const { authorUserId, authorSkillId } = company.find((s) => s.id === entry.storedId) ?? {};
        // One without an author was never shared: an admin added it, and removes it in Admin.
        if (authorUserId === undefined || authorSkillId === undefined) throw notAllowed();
        // What a colleague asked for is theirs to take back.
        if (authorUserId !== userId && (!isAdmin || onlyRequest)) throw notAllowed();
        own = { authorUserId, skillId: authorSkillId };
      }
      const requestIds = onlyRequest
        ? await shares.takeBack(own)
        : await shares.stop({ ...own, authorLeft: names.get(own.authorUserId) === null });
      if (requestIds === null) return { status: 'changed' };
      ctx.logger.info('skills_share_stopped', { requestIds, onlyRequest });
      return { status: 'stopped' };
    },

    async requests(ctx) {
      const waiting = await shares.waiting();
      const ids = new Set(waiting.map((r) => r.requestId));
      for (const id of checked.keys()) if (!ids.has(id)) checked.delete(id);
      if (waiting.length === 0) return [];

      const company = await companyStore.listForTurn();
      const people = [...waiting, ...company].flatMap((s) => s.authorUserId ?? []);
      const [names, worksWith] = await Promise.all([lookUpAuthors(bus, ctx, new Set(people)), namesOf(ctx)]);
      const nameOf = (userId: string | undefined) => (userId === undefined ? null : (names.get(userId) ?? null));

      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<Found>((resolve) => {
        timer = setTimeout(() => resolve('unchecked'), CHECKS_MS);
      });
      const show = async (request: WaitingShare): Promise<ShareRequest> => {
        const { requestId, authorUserId, title } = request;
        const now = await everyones(company, request);
        // One that can't be opened mustn't keep the others from being shown.
        const open = (ref: string | null, whose: 'request' | 'everyones') =>
          filesAt(ref).catch((err: unknown) => {
            ctx.logger.warn('skills_share_files_unreadable', { requestId, whose, ...faultLogFields(err) });
            return null;
          });
        const [itself, everyonesNow] = await Promise.all([
          open(request.filesRef, 'request'),
          open(now?.filesRef ?? null, 'everyones'),
        ]);
        const unreadable = itself === null ? 'request' : everyonesNow === null ? 'everyones' : null;
        const [files, existing] = itself === null || everyonesNow === null ? [[], []] : [itself, everyonesNow];
        const taken = takenBy(company, title, now ?? undefined);
        const found = unreadable !== null ? null : await Promise.race([checkRequest(ctx, request, files), late]);
        return {
          ...compare({ ...request, steps: request.bodyMd }, files, now, existing, worksWith),
          requestId,
          aboutSkill: opaque(request),
          author: nameOf(authorUserId),
          unreadable,
          warning: found === null ? null : shareWarning(found),
          nameTaken: taken === undefined ? null : { title: taken.title, by: nameOf(taken.authorUserId) },
          createdAt: request.createdAt.toISOString(),
        };
      };
      try {
        return await Promise.all(waiting.map(show));
      } finally {
        clearTimeout(timer);
      }
    },

    async files(requestId) {
      const request = await find(requestId);
      if (typeof request === 'string') throw notThere();
      return compareTexts(await filesAt(request.filesRef), request);
    },

    async answer(ctx, { requestId, adminUserId, answer, replacesVersion = null }) {
      if (!isUuid(requestId)) throw notThere();
      const result =
        answer === 'yes'
          ? await shares.accept(requestId, adminUserId, replacesVersion)
          : await shares.decline(requestId, adminUserId);
      if (result === 'none') throw notThere();
      if (result === 'answered' || result === 'asked-again' || result === 'taken-back') {
        return { status: 'already-answered', why: result };
      }
      const answered = result === 'declined' ? { status: result } : result;
      const { status } = answered;
      ctx.logger.info('skills_share_answered', { requestId, status });
      if (answered.status === 'name-taken') return nameTaken(ctx, answered);
      return answered.status === 'unreadable' ? answered : { status };
    },

    refusals: (userId) => shares.refusals(userId),

    async forgetRefusal(userId, requestId) {
      if (!isUuid(requestId) || !(await shares.forgetRefusal(userId, requestId))) throw notThere();
    },
  };
}

const opaque = ({ authorUserId, skillId }: Own): string =>
  createHash('sha256').update(JSON.stringify([authorUserId, skillId])).digest('hex');

/** The files a yes publishes, and those that everyone would lose with it. By path. */
function withRemoved(files: BundleFile[], existing: BundleFile[]): ShareFile[] {
  const kept = new Set(files.map((f) => f.path));
  const removed = existing.filter((f) => !kept.has(f.path)).map(({ path }): ShareFile => ({ path, change: 'removed' }));
  return [...compareFiles(files, existing), ...removed].sort((a, b) => (a.path < b.path ? -1 : 1));
}
