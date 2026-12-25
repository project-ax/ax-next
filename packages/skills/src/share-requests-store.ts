/**
 * What people asked to share with everyone (`skills_v1_share_requests`), and the
 * company's copy that a yes writes. sharing.ts has the rules.
 *
 * A row's text never changes. Asking again is a new row that takes the old one's
 * place, so a yes always publishes the text the admin read. It has only what the
 * admin is shown: whatever else a skill's frontmatter says never gets in here.
 *
 * The author keeps their own copy through all of it. The company's is linked to
 * it by `author_user_id` and `author_skill_id` (`sharedCopy`). Whoever shared one
 * before it worked this way lost theirs to the yes, and gets it back when the
 * company's goes (`takeFromEveryone`).
 *
 * LOCKS (locks.ts). Everything here takes the author's lock, and then the
 * company's if it reads or writes the company's copy.
 */
import { createHash, randomUUID } from 'node:crypto';
import { clampCodeUnits, PluginError } from '@ax/core';
import { buildSkillManifestYaml, parseSkillManifest, renameSkillManifest, skillIdFromTitle, titleOf } from '@ax/skills-parser';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { BlobBundleStore } from './blob-bundle-store.js';
import { bodyDigest, manifestColumns, readsKey, rowsToStoredSkills, type TurnSkillRow } from './_row-mappers.js';
import { closeOldShare, readOldShares, type OldShare } from './catalog-requests-store.js';
import { lockCompanysSkills, lockPersonsSkills } from './locks.js';
import type { SkillsDatabase } from './migrations.js';
import { DESCRIPTION_MAX } from './skill-text.js';
import { readCompanySkills } from './store.js';
import { findByTitle, freeTitle, isUsableId, sharedCopy, titleKey, type StoredSkill } from './turn-list.js';

type Tx = Transaction<SkillsDatabase>;

/** Everything of a skill that people are shown, which is everything a yes publishes. */
export interface ShareText {
  title: string;
  description: string;
  connectors: string[];
  bodyMd: string;
  /** Where its extra files are, or null for none. */
  filesRef: string | null;
}

/** The author, and the id of their own copy. */
export interface Own {
  authorUserId: string;
  skillId: string;
}

export interface WaitingShare extends Own, ShareText {
  requestId: string;
  createdAt: Date;
  /** From the queue AX had before (`skills_v1_catalog_requests`). */
  old: boolean;
}

/** What became of a request that doesn't wait any more. */
export type Closed = 'answered' | 'asked-again' | 'taken-back';
type ClosedStatus = 'shared' | 'declined' | 'replaced' | 'taken-back';
const WHY: Record<ClosedStatus, Closed> = {
  shared: 'answered',
  declined: 'answered',
  replaced: 'asked-again',
  'taken-back': 'taken-back',
};

/** Everyone has it now, under this id. */
export interface Shared {
  status: 'shared';
  companyId: string;
}

/** At most this many of one person's requests wait at the same time. */
const MOST_WAITING = 10;

/** Another skill of the company's has the name. */
export interface Taken {
  status: 'name-taken';
  title: string;
  authorUserId: string | null;
}

/** The version of everyone's that a person was shown (`StoredSkill.contentKey`), or null when there was none. */
export type Seen = string | null;

/** What keeps a skill from being shared: `too-many` of its author's wait already. */
interface NotAsked {
  status: 'gone' | 'changed' | 'too-many';
}

export interface Unreadable {
  status: 'unreadable';
  whose: 'request' | 'everyones';
}

export interface ShareStore {
  /** The one that has waited longest first. */
  waiting(): Promise<WaitingShare[]>;
  /** What this person asked to share, and nobody has answered. */
  waitingOf(authorUserId: string): Promise<WaitingShare[]>;
  /** `none`: there never was one with this id. */
  get(requestId: string): Promise<WaitingShare | Closed | 'none'>;
  /** Put this version of a skill before the admins. `gone` and `changed` happened since `contentKey` was read. */
  ask(own: Own & { contentKey: string }): Promise<Shared | { status: 'waiting'; requestId: string } | NotAsked | Taken>;
  /**
   * An admin shares this version of their own, at once, if `seen` is still the version everyone has. Whoever
   * calls this has read that admin the version it replaces: nobody else will.
   */
  shareOwn(own: Own & { contentKey: string }, seen: Seen): Promise<Shared | NotAsked | { status: 'compare-again' } | Taken>;
  /** Take back what waits. The ids of that, or null when there was nothing. */
  takeBack(own: Own): Promise<string[] | null>;
  /** Take it from everyone, and take back what waits: the ids of that. The author keeps it, unless they left. */
  stop(own: Own & { authorLeft: boolean }): Promise<string[]>;
  /** Delete one of the company's, whoever added it. An author keeps it, unless `hasLeft` says that they did. */
  deleteCompanySkill(skillId: string, hasLeft: (userId: string) => Promise<boolean>): Promise<void>;
  /**
   * Say yes, if `seen` is still the version everyone has. `unreadable`: the files of this one can't be opened, or
   * those of everyone's version (`whose`), so nobody has seen all of what changes.
   */
  accept(requestId: string, adminUserId: string, seen: Seen): Promise<Shared | { status: 'changed' } | Unreadable | Taken | Closed | 'none'>;
  decline(requestId: string, adminUserId: string): Promise<'declined' | Closed | 'none'>;
  /** The noes this person hasn't put away, the newest first. */
  refusals(authorUserId: string): Promise<Array<{ requestId: string; title: string; wasChange: boolean }>>;
  /** False when there is none of theirs with this id. */
  forgetRefusal(authorUserId: string, requestId: string): Promise<boolean>;
  /** Delete a skill and everyone's copy of it, unless `shared` isn't whether there is one. */
  deleteSkill(own: Own, shared: boolean): Promise<'deleted' | 'changed'>;
}

const same = (a: ShareText, b: ShareText): boolean => keyOf(a) === keyOf(b);
const digestOf = (bodyMd: string): string => createHash('sha256').update(bodyMd).digest('hex');
const keyOf = ({ bodyMd, ...text }: ShareText): string => readsKey({ ...text, bodyDigest: digestOf(bodyMd) });

/** What people are shown of a skill, out of its row. Null when its manifest can't be read. */
export function textOf(row: Omit<TurnSkillRow, 'body_digest'> & { body_md: string }): (ShareText & { contentKey: string }) | null {
  const [skill] = rowsToStoredSkills([{ ...row, body_digest: digestOf(row.body_md) }]);
  if (skill === undefined) return null;
  const { title, description, connectors, contentKey, filesRef } = skill;
  return { title, description, connectors, contentKey, filesRef, bodyMd: row.body_md };
}

async function readOwn(tx: Tx, { authorUserId, skillId }: Own): Promise<(ShareText & { contentKey: string }) | null> {
  const row = await tx
    .selectFrom('skills_v1_user_skills')
    .select(['skill_id', 'manifest_yaml', 'bundle_tree_sha', 'body_md'])
    .where('owner_user_id', '=', authorUserId)
    .where('skill_id', '=', skillId)
    .executeTakeFirst();
  return row === undefined ? null : textOf(row);
}

/** The old queue has whole manifests. Of those too, only what is shown is taken. */
function fromOld({ requestId, authorUserId, skillId, askedAs, manifestYaml, description, bodyMd, filesRef, createdAt }: OldShare): WaitingShare {
  const parsed = parseSkillManifest(manifestYaml);
  const title = titleOf({ ...(parsed.ok ? parsed.value : {}), id: askedAs });
  const text = parsed.ok
    ? { title, description: parsed.value.description, connectors: parsed.value.connectors }
    : { title, description: clampCodeUnits(description.trim(), DESCRIPTION_MAX) || title, connectors: [] };
  return { requestId, authorUserId, skillId, ...text, bodyMd, filesRef, createdAt, old: true };
}

interface Where {
  requestId?: string;
  authorUserId?: string;
  skillId?: string;
}

async function readWaiting(q: Kysely<SkillsDatabase>, where: Where = {}): Promise<WaitingShare[]> {
  let query = q.selectFrom('skills_v1_share_requests').selectAll().where('status', '=', 'waiting');
  if (where.requestId !== undefined) query = query.where('request_id', '=', where.requestId);
  if (where.authorUserId !== undefined) query = query.where('author_user_id', '=', where.authorUserId);
  if (where.skillId !== undefined) query = query.where('skill_id', '=', where.skillId);
  const now = (await query.execute()).map((row): WaitingShare => ({
    requestId: row.request_id,
    authorUserId: row.author_user_id,
    skillId: row.skill_id,
    title: row.title,
    description: row.description,
    connectors: row.connectors,
    bodyMd: row.body_md,
    filesRef: row.bundle_tree_sha,
    createdAt: row.created_at,
    old: false,
  }));
  const old = (await readOldShares(q, where)).map(fromOld);
  return [...now, ...(where.skillId === undefined ? old : old.filter((o) => o.skillId === where.skillId))].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.requestId < b.requestId ? -1 : 1),
  );
}

/** The text goes once a request stops waiting. */
const DROP_TEXT = { description: '', connectors: '[]', body_md: '', bundle_tree_sha: null };

/** End these. The title of one that was declined stays, for its author to be told. */
async function close(
  tx: Tx,
  requests: readonly WaitingShare[],
  status: ClosedStatus,
  { by = null, wasChange = false }: { by?: string | null; wasChange?: boolean } = {},
): Promise<void> {
  for (const { requestId, authorUserId, skillId, title, createdAt, old } of requests) {
    const ended = {
      status,
      title: status === 'declined' ? title : '',
      ...DROP_TEXT,
      was_change: wasChange,
      decided_at: sql<Date>`now()`,
      decided_by_user_id: by,
    };
    if (old) {
      await closeOldShare(tx, requestId, status === 'shared', by);
      // From here on it is known where the others are.
      await tx
        .insertInto('skills_v1_share_requests')
        .values({ request_id: requestId, author_user_id: authorUserId, skill_id: skillId, created_at: createdAt, ...ended })
        .execute();
    } else {
      await tx.updateTable('skills_v1_share_requests').set(ended).where('request_id', '=', requestId).execute();
    }
  }
}

/** A no is about what they had asked. Once they ask again, stop sharing or delete the skill, it isn't news any more. */
async function forgetRefusals(tx: Tx, { authorUserId, skillId }: Own): Promise<void> {
  await tx
    .updateTable('skills_v1_share_requests')
    .set({ title: '' })
    .where('author_user_id', '=', authorUserId)
    .where('skill_id', '=', skillId)
    .where('status', '=', 'declined')
    .execute();
}

/**
 * Put it before the admins, in the place of what waits already. The same text keeps
 * its place. Gives the request's id, or null when this person has too many waiting.
 */
async function file(tx: Tx, own: Own, text: ShareText): Promise<string | null> {
  const theirs = await readWaiting(tx, { authorUserId: own.authorUserId });
  const waiting = theirs.filter((r) => r.skillId === own.skillId);
  if (waiting.length === 1 && same(waiting[0]!, text)) return waiting[0]!.requestId;
  if (waiting.length === 0 && theirs.length >= MOST_WAITING) return null;
  await close(tx, waiting, 'replaced');
  await forgetRefusals(tx, own);
  const requestId = randomUUID();
  await tx
    .insertInto('skills_v1_share_requests')
    .values({
      request_id: requestId,
      author_user_id: own.authorUserId,
      skill_id: own.skillId,
      title: text.title,
      description: text.description,
      connectors: JSON.stringify(text.connectors),
      body_md: text.bodyMd,
      bundle_tree_sha: text.filesRef,
      decided_at: null,
      decided_by_user_id: null,
    })
    .execute();
  return requestId;
}

/** Another skill of the company's that has this name. One that kept its own name clashes with nobody new. */
export function takenBy(company: readonly StoredSkill[], title: string, current: StoredSkill | undefined): StoredSkill | undefined {
  if (current !== undefined && titleKey(current.title) === titleKey(title)) return undefined;
  return findByTitle(company, title, current?.id);
}

const taken = ({ title, authorUserId }: StoredSkill): Taken => ({ status: 'name-taken', title, authorUserId: authorUserId ?? null });

/** Make this what everyone has. The caller holds both locks, and has just read `company`. */
async function publish(tx: Tx, company: readonly StoredSkill[], own: Own, text: ShareText): Promise<Shared | Taken> {
  const current = sharedCopy(company, own.authorUserId, own.skillId);
  const other = takenBy(company, text.title, current);
  if (other !== undefined) return taken(other);
  const skillId = current?.id ?? (await freeId(tx, own.skillId, text.title));
  const { title, description, connectors, bodyMd, filesRef } = text;
  const version = 1;
  const manifestYaml = buildSkillManifestYaml({ id: skillId, title, description, version, connectors });
  const parsed = parseSkillManifest(manifestYaml);
  // Only an old request can be this wrong. Everyone's agents would skip it, and nobody would know why.
  if (!parsed.ok) throw new PluginError({ code: 'invalid-payload', plugin: '@ax/skills', message: `can't share this: ${parsed.code}` });
  const now = new Date();
  const row = {
    description,
    manifest_yaml: manifestYaml,
    body_md: bodyMd,
    ...manifestColumns({ version }),
    bundle_tree_sha: filesRef,
    author_user_id: own.authorUserId,
    author_skill_id: own.skillId,
    updated_at: now,
  };
  if (current !== undefined) {
    await tx.updateTable('skills_v1_skills').set(row).where('skill_id', '=', skillId).execute();
  } else {
    await tx.insertInto('skills_v1_skills').values({ skill_id: skillId, default_attached: false, created_at: now, ...row }).execute();
  }
  return { status: 'shared', companyId: skillId };
}

/** The author's own id if the company hasn't got it, else one made from the title. Of every row, also one we can't read. */
async function freeId(tx: Tx, wanted: string, title: string): Promise<string> {
  const ids = new Set((await tx.selectFrom('skills_v1_skills').select('skill_id').execute()).map((r) => r.skill_id));
  return isUsableId(wanted) && !ids.has(wanted) ? wanted : skillIdFromTitle(title, ids);
}

/** Every id that a new skill of this person's can't have. The caller holds their lock. */
export async function idsNotFor(tx: Tx, ownerUserId: string): Promise<Set<string>> {
  // The ids of every row, with those we can't read. The company's count too: one
  // of those with the same id would be taken for the shared copy of this skill.
  // And so would one this person shared from a copy that is gone.
  const ids = await tx
    .selectFrom('skills_v1_user_skills')
    .select('skill_id')
    .where('owner_user_id', '=', ownerUserId)
    .union(tx.selectFrom('skills_v1_skills').select('skill_id'))
    .union(
      tx
        .selectFrom('skills_v1_skills')
        .select(sql<string>`author_skill_id`.as('skill_id'))
        .where('author_user_id', '=', ownerUserId)
        .where('author_skill_id', 'is not', null),
    )
    .execute();
  return new Set(ids.map((r) => r.skill_id));
}

/**
 * Everyone loses this one, and its author keeps it: that is what whoever does this
 * is told. Most have a copy of their own, which stays as it is. A yes in the queue
 * AX had before deleted that, so everyone's is the only one there is, and then it
 * becomes theirs, with its files and all that its manifest says. The caller holds
 * both locks.
 */
async function takeFromEveryone(tx: Tx, skill: StoredSkill, authorLeft: boolean): Promise<void> {
  const row = await tx.deleteFrom('skills_v1_skills').where('skill_id', '=', skill.id).returningAll().executeTakeFirst();
  const { author_user_id: owner } = row ?? {};
  if (row === undefined || owner == null || authorLeft) return;
  const theirs = rowsToStoredSkills(
    await tx
      .selectFrom('skills_v1_user_skills')
      .select(['skill_id', 'manifest_yaml', 'bundle_tree_sha', bodyDigest])
      .where('owner_user_id', '=', owner)
      .execute(),
  );
  const wanted = row.author_skill_id ?? row.skill_id;
  const own = theirs.find((s) => s.id === wanted);
  // A row from before doesn't say which one of theirs it was. With another name it is another skill.
  if (own !== undefined && (row.author_skill_id !== null || titleKey(own.title) === titleKey(skill.title))) return;

  const isTaken = (title: string): boolean => findByTitle(theirs, title) !== undefined;
  const title = isTaken(skill.title) ? freeTitle(skill.title, 'company', isTaken) : skill.title;
  const ids = await idsNotFor(tx, owner);
  const id = isUsableId(wanted) && !ids.has(wanted) ? wanted : skillIdFromTitle(title, ids);
  const asItWas = id === row.skill_id && title === skill.title;
  const now = new Date();
  await tx
    .insertInto('skills_v1_user_skills')
    .values({
      owner_user_id: owner,
      skill_id: id,
      description: row.description,
      manifest_yaml: asItWas ? row.manifest_yaml : renameSkillManifest(row.manifest_yaml, id, title),
      body_md: row.body_md,
      version: row.version,
      source_url: row.source_url,
      default_attached: false,
      bundle_tree_sha: row.bundle_tree_sha,
      created_at: now,
      updated_at: now,
    })
    .execute();
}

/** Who changes their own copy, and how. */
export interface Change {
  isAdmin: boolean;
  /** The version they changed. */
  before: Pick<StoredSkill, 'readsKey'>;
}

/** Whether a change goes over what everyone has, `current`, at once. If not, it stays with them or an admin reads it first. */
export const goesOutAtOnce = (current: StoredSkill | undefined, { isAdmin, before }: Change): boolean =>
  isAdmin && current !== undefined && current.readsKey === before.readsKey;

/**
 * A person's own copy is about to become `text`, in this transaction and with their
 * lock. If everyone has it, or they asked for that, the new text has to go the same
 * way: an admin's at once, anybody else's before an admin. Never throws for a name
 * that is taken or for one request too many, because the change to their own copy
 * stands either way. Their page says that everyone else has another version.
 *
 * `untold`, and nothing is written: it would go out at once, `checked` says that the
 * safety check didn't look at all of it, and they haven't been told. That is decided
 * here, because they may have shared the skill since the check began.
 *
 * An admin's doesn't go over a version that isn't the one they had `before`: another
 * admin may have changed everyone's, and nobody has shown them that. Their page says
 * that everyone else has another version, and lets them share theirs over it. What
 * they asked before they were an admin still waits, for an admin to compare the two.
 */
export async function shareTheChange(
  tx: Tx,
  own: Own,
  text: ShareText,
  { checked, ...change }: Change & { checked: boolean },
): Promise<'done' | 'untold'> {
  const waiting = await readWaiting(tx, own);
  // Nothing but this person's own writes makes a company's copy of theirs, so it can't turn up after this.
  if (waiting.length === 0 && sharedCopy(await readCompanySkills(tx), own.authorUserId, own.skillId) === undefined) return 'done';
  await lockCompanysSkills(tx);
  const company = await readCompanySkills(tx);
  const current = sharedCopy(company, own.authorUserId, own.skillId);
  if (current?.readsKey === keyOf(text)) {
    await close(tx, waiting, 'taken-back');
  } else if (goesOutAtOnce(current, change)) {
    const nameTaken = takenBy(company, text.title, current) !== undefined;
    if (!checked && !nameTaken) return 'untold';
    const { status } = await publish(tx, company, own, text);
    await close(tx, waiting, status === 'shared' ? 'shared' : 'replaced', { by: own.authorUserId });
  } else if (!change.isAdmin || waiting.length > 0) {
    await file(tx, own, text);
  }
  return 'done';
}

export function createShareStore(db: Kysely<SkillsDatabase>, bundleStore: Pick<BlobBundleStore, 'readTree'>): ShareStore {
  const opens = async (ref: string | null | undefined): Promise<boolean> => {
    try {
      if (ref != null) await bundleStore.readTree(ref);
      return true;
    } catch {
      return false;
    }
  };

  async function get(q: Kysely<SkillsDatabase>, requestId: string): Promise<WaitingShare | Closed | 'none'> {
    const [waiting] = await readWaiting(q, { requestId });
    if (waiting !== undefined) return waiting;
    const row = await q.selectFrom('skills_v1_share_requests').select('status').where('request_id', '=', requestId).executeTakeFirst();
    return row === undefined || row.status === 'waiting' ? 'none' : WHY[row.status];
  }

  /** Do something about a request while it waits, with its author's lock. */
  async function whileWaiting<R>(requestId: string, act: (tx: Tx, request: WaitingShare) => Promise<R>): Promise<R | Closed | 'none'> {
    // Whose lock to take. Whether it still waits is looked at again under it.
    const found = await get(db, requestId);
    if (typeof found === 'string') return found;
    return db.transaction().execute(async (tx) => {
      await lockPersonsSkills(tx, found.authorUserId);
      const request = await get(tx, requestId);
      return typeof request === 'string' ? request : act(tx, request);
    });
  }

  /** Share a version of one's own, with both locks. Nothing is left to do when everyone has just that. */
  function sharing<R>(
    { contentKey, ...own }: Own & { contentKey: string },
    act: (tx: Tx, now: { text: ShareText; company: StoredSkill[]; current: StoredSkill | undefined }) => Promise<R>,
  ): Promise<R | Shared | { status: 'gone' | 'changed' }> {
    return db.transaction().execute(async (tx) => {
      await lockPersonsSkills(tx, own.authorUserId);
      const text = await readOwn(tx, own);
      if (text === null) return { status: 'gone' as const };
      if (text.contentKey !== contentKey) return { status: 'changed' as const };
      await lockCompanysSkills(tx);
      const company = await readCompanySkills(tx);
      const current = sharedCopy(company, own.authorUserId, own.skillId);
      if (current?.readsKey !== keyOf(text)) return act(tx, { text, company, current });
      await close(tx, await readWaiting(tx, own), 'taken-back');
      return { status: 'shared' as const, companyId: current.id };
    });
  }

  return {
    waiting: () => readWaiting(db),
    waitingOf: (authorUserId) => readWaiting(db, { authorUserId }),
    get: (requestId) => get(db, requestId),

    ask: (own) =>
      sharing(own, async (tx, { text, company, current }) => {
        const other = takenBy(company, text.title, current);
        if (other !== undefined) return taken(other);
        const requestId = await file(tx, own, text);
        return requestId === null ? { status: 'too-many' as const } : { status: 'waiting' as const, requestId };
      }),

    shareOwn: (own, seen) =>
      sharing(own, async (tx, { text, company, current }) => {
        if ((current?.contentKey ?? null) !== seen) return { status: 'compare-again' as const };
        const result = await publish(tx, company, own, text);
        if (result.status === 'shared') {
          await close(tx, await readWaiting(tx, own), 'shared', { by: own.authorUserId });
          await forgetRefusals(tx, own);
        }
        return result;
      }),

    takeBack: (own) =>
      db.transaction().execute(async (tx) => {
        await lockPersonsSkills(tx, own.authorUserId);
        const waiting = await readWaiting(tx, own);
        await close(tx, waiting, 'taken-back');
        return waiting.length === 0 ? null : waiting.map((r) => r.requestId);
      }),

    stop: ({ authorLeft, ...own }) =>
      db.transaction().execute(async (tx) => {
        await lockPersonsSkills(tx, own.authorUserId);
        const waiting = await readWaiting(tx, own);
        await close(tx, waiting, 'taken-back');
        // Nobody has an earlier version any more, so that is no news either.
        await forgetRefusals(tx, own);
        await lockCompanysSkills(tx);
        const current = sharedCopy(await readCompanySkills(tx), own.authorUserId, own.skillId);
        if (current !== undefined) await takeFromEveryone(tx, current, authorLeft);
        return waiting.map((r) => r.requestId);
      }),

    async deleteCompanySkill(skillId, hasLeft) {
      const authorOf = async (q: Kysely<SkillsDatabase>) =>
        (await q.selectFrom('skills_v1_skills').select('author_user_id').where('skill_id', '=', skillId).executeTakeFirst())
          ?.author_user_id ?? null;
      for (let done = false; !done; ) {
        // Whose lock to take. Whether it is still that person's is looked at again under it.
        const author = await authorOf(db);
        const authorLeft = author !== null && (await hasLeft(author));
        done = await db.transaction().execute(async (tx) => {
          if (author !== null) await lockPersonsSkills(tx, author);
          await lockCompanysSkills(tx);
          if ((await authorOf(tx)) !== author) return false;
          const skill = (await readCompanySkills(tx)).find((s) => s.id === skillId);
          if (skill === undefined) {
            // One that nobody can read is nobody's to keep.
            await tx.deleteFrom('skills_v1_skills').where('skill_id', '=', skillId).execute();
            return true;
          }
          if (author !== null) await forgetRefusals(tx, { authorUserId: author, skillId: skill.authorSkillId ?? skillId });
          await takeFromEveryone(tx, skill, authorLeft);
          return true;
        });
      }
    },

    async accept(requestId, adminUserId, seen) {
      const found = await get(db, requestId);
      if (typeof found === 'string') return found;
      // Looked at before the locks, because it may take a while. It holds under them too: a request's files
      // never change, and everyone's are of the version in `seen` or this is refused.
      const now = sharedCopy(await readCompanySkills(db), found.authorUserId, found.skillId);
      const [itself, everyones] = await Promise.all([opens(found.filesRef), opens(now?.filesRef)]);
      if (!itself || !everyones) return { status: 'unreadable', whose: itself ? 'everyones' : 'request' };
      return whileWaiting(requestId, async (tx, request) => {
        await lockCompanysSkills(tx);
        const company = await readCompanySkills(tx);
        const current = sharedCopy(company, request.authorUserId, request.skillId);
        if ((current?.contentKey ?? null) !== seen) return { status: 'changed' as const };
        const result = await publish(tx, company, request, request);
        if (result.status === 'shared') await close(tx, [request], 'shared', { by: adminUserId });
        return result;
      });
    },

    decline: (requestId, adminUserId) =>
      whileWaiting(requestId, async (tx, request) => {
        const company = await readCompanySkills(tx);
        const wasChange = sharedCopy(company, request.authorUserId, request.skillId) !== undefined;
        await close(tx, [request], 'declined', { by: adminUserId, wasChange });
        return 'declined' as const;
      }),

    async refusals(authorUserId) {
      const rows = await db
        .selectFrom('skills_v1_share_requests')
        .select(['request_id', 'title', 'was_change'])
        .where('author_user_id', '=', authorUserId)
        .where('status', '=', 'declined')
        .where('title', '<>', '')
        .orderBy('decided_at', 'desc')
        .orderBy('request_id')
        .execute();
      return rows.map((r) => ({ requestId: r.request_id, title: r.title, wasChange: r.was_change }));
    },

    async forgetRefusal(authorUserId, requestId) {
      const { numUpdatedRows } = await db
        .updateTable('skills_v1_share_requests')
        .set({ title: '' })
        .where('author_user_id', '=', authorUserId)
        .where('request_id', '=', requestId)
        .where('status', '=', 'declined')
        .executeTakeFirst();
      return numUpdatedRows > 0n;
    },

    deleteSkill: (own, shared) =>
      db.transaction().execute(async (tx) => {
        await lockPersonsSkills(tx, own.authorUserId);
        await lockCompanysSkills(tx);
        const current = sharedCopy(await readCompanySkills(tx), own.authorUserId, own.skillId);
        if ((current !== undefined) !== shared) return 'changed';
        await close(tx, await readWaiting(tx, own), 'taken-back');
        await forgetRefusals(tx, own);
        if (current !== undefined) await tx.deleteFrom('skills_v1_skills').where('skill_id', '=', current.id).execute();
        await tx
          .deleteFrom('skills_v1_user_skills')
          .where('owner_user_id', '=', own.authorUserId)
          .where('skill_id', '=', own.skillId)
          .execute();
        return 'deleted';
      }),
  };
}
