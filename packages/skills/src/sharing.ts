/**
 * The rules for sharing: who may share a skill with everyone, what an admin is
 * shown before they answer, and what the answer does. share-requests-store.ts
 * keeps the requests and writes the company's copy.
 *
 * A yes makes every agent follow one person's text, also for people who can't see
 * the skill. So an admin is shown all of what a yes publishes, and nothing else
 * is published. Only a request's author and the admins can learn that it exists.
 */
import { createHash } from 'node:crypto';
import { PluginError, type AgentContext, type HookBus } from '@ax/core';
import { firstHiddenCharacter } from '@ax/core/surface-text';
import { lookUpAuthors } from './author-names.js';
import type { BlobBundleStore } from './blob-bundle-store.js';
import { compareFiles } from './bundle-files.js';
import { connectorNames } from './connector-names.js';
import { isUuid } from './offers.js';
import { takenBy, type Own, type ShareStore, type Taken, type WaitingShare } from './share-requests-store.js';
import { asScanned, shareWarning, tryScan, type Concern } from './skill-text.js';
import type { SkillsStore } from './store.js';
import { sharedCopy, type PersonSkills, type StoredSkill, type TurnListEntry } from './turn-list.js';
import type {
  BundleFile,
  NameTaken,
  ShareFile,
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

/** Everything here that isn't there for whoever asks throws `not-found`, and `forbidden` when they can see it. */
export interface Sharing {
  /** How far everyone else is with this skill, or null when this person has no say in that. */
  shareOf(viewer: { userId: string; isAdmin: boolean }, entry: TurnListEntry, skills: PersonSkills): Promise<SkillShare | null>;
  share(ctx: AgentContext, input: SkillsShareInput): Promise<SkillsShareOutput>;
  stop(ctx: AgentContext, input: SkillsStopSharingInput): Promise<SkillsStopSharingOutput>;
  /** For admins. The connectors are called what `ctx.userId` knows them as. */
  requests(ctx: AgentContext): Promise<ShareRequest[]>;
  /**
   * For admins: what is in the files a yes publishes, and in those of everyone's version that would change or go.
   * `replacesVersion` is the version these are from, to hold against `ShareRequest.replacesVersion`.
   */
  files(requestId: string): Promise<{ files: BundleFile[]; replaces: BundleFile[]; replacesVersion: string | null }>;
  answer(ctx: AgentContext, input: SkillsAnswerShareInput): Promise<SkillsAnswerShareOutput>;
  /** The noes this person hasn't put away. */
  refusals(userId: string): Promise<ShareRefusal[]>;
  forgetRefusal(userId: string, requestId: string): Promise<void>;
}

const notThere = () => new PluginError({ code: 'not-found', plugin: PLUGIN_NAME, message: 'not found' });
const notAllowed = () => new PluginError({ code: 'forbidden', plugin: PLUGIN_NAME, message: 'not allowed' });

export function createSharing({ bus, canTeach, shares, companyStore, bundleStore, skillsOf, readSkill }: SharingDeps): Sharing {
  /** What the check said about the requests that wait. A request's text never changes, so once is enough. */
  const checked = new Map<string, Promise<Concern | null>>();

  /** The safety check. Text nobody can see counts as hidden, whatever the scanner makes of it. */
  async function check(
    ctx: AgentContext,
    id: string,
    { connectors, ...text }: { title: string; description: string; steps: string; connectors: string[] },
    files: BundleFile[],
  ): Promise<{ concern: Concern | null; failed: boolean }> {
    const { concern, failed } = await tryScan(bus, ctx, { ...asScanned(id, text, connectors), files });
    const read = [text.title, text.description, text.steps, ...files.map((f) => f.contents)];
    const hidden = read.some((part) => firstHiddenCharacter(part) !== null);
    return { concern: concern ?? (hidden ? 'obfuscation' : null), failed };
  }

  function checkRequest(ctx: AgentContext, request: WaitingShare, files: BundleFile[]): Promise<Concern | null> {
    const { requestId, bodyMd: steps, title, description, connectors } = request;
    const before = checked.get(requestId);
    if (before !== undefined) return before;
    const now = check(ctx, requestId, { title, description, steps, connectors }, files).then(({ concern, failed }) => {
      if (failed) checked.delete(requestId);
      return concern;
    });
    checked.set(requestId, now);
    return now;
  }

  const filesAt = async (ref: string | null): Promise<BundleFile[]> => (ref === null ? [] : bundleStore.readTree(ref));

  const find = async (requestId: string) => (isUuid(requestId) ? shares.get(requestId) : 'none');

  /**
   * Everyone's version of what this request is about, which `company` says where to find. The version and the texts are
   * from one read: a yes names the version, so it must never be another one than the admin was shown.
   */
  async function everyones(company: readonly StoredSkill[], { authorUserId, skillId }: Own) {
    const found = sharedCopy(company, authorUserId, skillId);
    const now = found === undefined ? null : await companyStore.readStored(found.id);
    return now !== null && sharedCopy([now], authorUserId, skillId) !== undefined ? now : null;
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
        return author !== undefined && (isAdmin || author === userId) ? { state: 'shared', nameTaken: null } : null;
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

    async share(ctx, { userId, isAdmin, skillId, revision, anyway }) {
      if (!canTeach) throw notAllowed();
      const { entries, personal, company } = await skillsOf(ctx, userId);
      const entry = entries.find((e) => e.skill.id === skillId);
      if (entry === undefined) throw notThere();
      if (entry.skill.from !== 'person') throw notAllowed();
      const own = { authorUserId: userId, skillId: entry.storedId };
      const mine = personal.find((s) => s.id === own.skillId);
      const detail = await readSkill(entry, userId);
      if (mine === undefined || detail === null) throw notThere();
      if (revision !== undefined && revision !== entry.skill.revision) return { status: 'changed' };

      let concern: Concern | null = null;
      if (isAdmin) {
        // First, because then there is nothing to check yet.
        const taken = takenBy(company, mine.title, sharedCopy(company, userId, own.skillId));
        if (taken !== undefined) return nameTaken(ctx, { title: taken.title, authorUserId: taken.authorUserId ?? null });
        // Nobody else reads this one. Anybody else's is checked for the admin who does.
        ({ concern } = await check(ctx, own.skillId, { ...mine, steps: detail.bodyMd }, detail.files));
        if (concern !== null && anyway !== true) return { status: 'unsafe', category: concern };
      }

      // Looks again, now with the locks: the check can take seconds.
      const result = await shares.ask({ ...own, contentKey: mine.contentKey }, isAdmin);
      if (result.status === 'gone') throw notThere();
      if (result.status === 'name-taken') return nameTaken(ctx, result);
      if (result.status === 'changed') return { status: 'changed' };
      ctx.logger.info('skills_share_asked', { skillId: own.skillId, status: result.status });
      if (concern !== null) ctx.logger.warn('skills_shared_after_warning', { skillId: own.skillId, category: concern });
      return { status: result.status };
    },

    async stop(ctx, { userId, isAdmin, skillId, onlyRequest = false }) {
      const { entries, company } = await skillsOf(ctx, userId);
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
      if (!(await shares.stop(own, onlyRequest))) return { status: 'changed' };
      ctx.logger.info('skills_share_stopped', { skillId: own.skillId, onlyRequest });
      return { status: 'stopped' };
    },

    async requests(ctx) {
      const waiting = await shares.waiting();
      const ids = new Set(waiting.map((r) => r.requestId));
      for (const id of checked.keys()) if (!ids.has(id)) checked.delete(id);
      if (waiting.length === 0) return [];

      const company = await companyStore.listForTurn();
      const people = [...waiting, ...company].flatMap((s) => s.authorUserId ?? []);
      const [names, connectors] = await Promise.all([
        lookUpAuthors(bus, ctx, new Set(people)),
        connectorNames(bus, ctx, ctx.userId),
      ]);
      // An id without a name is shown as it is: a yes publishes it, so it can't be left out.
      const worksWith = (of: string[]) => [...new Set(of)].map((id) => connectors.get(id) || id);

      return Promise.all(
        waiting.map(async (request): Promise<ShareRequest> => {
          const [files, now] = await Promise.all([filesAt(request.filesRef), everyones(company, request)]);
          const taken = takenBy(company, request.title, now ?? undefined);
          const concern = await checkRequest(ctx, request, files);
          return {
            requestId: request.requestId,
            aboutSkill: opaque(request),
            title: request.title,
            author: names.get(request.authorUserId) ?? null,
            description: request.description,
            steps: request.bodyMd,
            files: withRemoved(files, now?.files ?? []),
            worksWith: worksWith(request.connectors),
            replacesTitle: now?.title ?? null,
            replacesDescription: now?.description ?? null,
            replacesSteps: now?.steps ?? null,
            replacesWorksWith: now === null ? null : worksWith(now.connectors),
            replacesVersion: now?.contentKey ?? null,
            warning: concern === null ? null : shareWarning(concern),
            nameTaken:
              taken === undefined
                ? null
                : { title: taken.title, by: (taken.authorUserId !== undefined ? names.get(taken.authorUserId) : null) ?? null },
            createdAt: request.createdAt.toISOString(),
          };
        }),
      );
    },

    async files(requestId) {
      const request = await find(requestId);
      if (typeof request === 'string') throw notThere();
      const [files, now] = await Promise.all([
        filesAt(request.filesRef),
        companyStore.listForTurn().then((company) => everyones(company, request)),
      ]);
      const existing = now?.files ?? [];
      const differ = new Set(
        withRemoved(files, existing).filter((f) => f.change === 'changed' || f.change === 'removed').map((f) => f.path),
      );
      return { files, replaces: existing.filter((f) => differ.has(f.path)), replacesVersion: now?.contentKey ?? null };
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
      const status = result === 'declined' ? result : result.status;
      ctx.logger.info('skills_share_answered', { requestId, status });
      return result !== 'declined' && result.status === 'name-taken' ? nameTaken(ctx, result) : { status };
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
