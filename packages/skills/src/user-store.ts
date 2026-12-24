/**
 * @ax/skills user-scoped store.
 *
 * Mirrors store.ts but operates on `skills_v1_user_skills` and scopes
 * every query to `owner_user_id = ownerUserId`. This is the scope-isolation
 * boundary: user A's queries MUST NEVER touch user B's rows.
 *
 * Row mapping delegates to _row-mappers.ts (shared with store.ts) so the
 * two stores stay in sync without duplicating parsing logic.
 */
import { buildSkillManifestYaml, skillIdFromTitle } from '@ax/skills-parser';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { SkillsDatabase } from './migrations.js';
import {
  createInMemoryBundleStore,
  type BlobBundleStore,
} from './blob-bundle-store.js';
import {
  bodyDigest,
  manifestColumns,
  rowsToStoredSkills,
  rowToUserDetail,
  rowToUserResolved,
  rowToUserSummary,
} from './_row-mappers.js';
import { titleKey, type StoredSkill } from './turn-list.js';
import type { BundleFile, ResolvedSkill, SkillDetail, SkillSummary } from './types.js';

export interface UpsertUserSkillInput {
  ownerUserId: string;
  id: string;
  description: string;
  manifestYaml: string;
  bodyMd: string;
  version: number;
  defaultAttached?: boolean;
  sourceUrl?: string | null;
  /** Extra (non-SKILL.md) bundle files. Absent/empty = single-file skill. */
  files?: BundleFile[];
}

/** One person's change to one of their skills. The id and the flags stay. */
export interface SkillEdit {
  ownerUserId: string;
  skillId: string;
  /** The version the change was made to (`StoredSkill.contentKey`). If the skill has moved on, nothing is saved. */
  contentKey: string;
  title: string;
  description: string;
  manifestYaml: string;
  bodyMd: string;
  /** Where its files are now, or null for none. Leave it out to keep those it has. */
  filesRef?: string | null;
}

/** A skill as an agent offered it, and maybe as its person changed it. Its id comes from the title. */
export interface NewSkill {
  ownerUserId: string;
  title: string;
  description: string;
  bodyMd: string;
  filesRef: string | null;
}

/** `taken`: another skill of theirs has the new title. `gone` and `changed` happened since they opened it. */
export type EditResult =
  | { status: 'saved' }
  | { status: 'gone' | 'changed' }
  | { status: 'taken'; title: string };

export interface UserSkillsStore {
  /** List all skills for the given user. Each summary has scope:'user', ownerUserId set. */
  list(ownerUserId: string): Promise<SkillSummary[]>;
  /** Every skill of theirs with a readable manifest, as `buildTurnList` takes them. */
  listForTurn(ownerUserId: string): Promise<StoredSkill[]>;
  /** Get a single skill for the given user, or null if not found. */
  get(ownerUserId: string, skillId: string): Promise<SkillDetail | null>;
  /** Upsert a user-scoped skill. Returns { created: true } on insert, false on update. */
  upsert(input: UpsertUserSkillInput): Promise<{ created: boolean }>;
  /** What a change to one of their skills starts from, or null when there is no such skill or it can't be read. */
  getForChange(
    ownerUserId: string,
    skillId: string,
  ): Promise<{ skill: StoredSkill; manifestYaml: string; filesRef: string | null } | null>;
  /** Save a change, all in one step. */
  edit(edit: SkillEdit): Promise<EditResult>;
  /** Delete a user-scoped skill. Silent if the row doesn't exist. */
  delete(ownerUserId: string, skillId: string): Promise<void>;
  /** {@link delete}, along with the company's copy if this person shared it. */
  deleteWithShared(ownerUserId: string, skillId: string): Promise<void>;
  /** Resolve a list of skill IDs for the given user (preserves input order, drops unknowns). */
  resolve(ownerUserId: string, skillIds: string[]): Promise<ResolvedSkill[]>;
  /** Return all skills for the given user that have default_attached === true. */
  getDefaults(ownerUserId: string): Promise<ResolvedSkill[]>;
}

/**
 * Wait until nobody else is changing this person's skills, and keep it so until
 * the transaction ends. EVERY write to `skills_v1_user_skills` and
 * `skills_v1_offers` takes this first, or two of them could each find a title or
 * an id free and both take it: row locks can't stop two inserts. (All but two that
 * only take offers away: the agent purge, and dropping the ones that ran out.)
 *
 * What it depends on must be read after this, in a statement of its own.
 */
export async function lockPersonsSkills(tx: Transaction<SkillsDatabase>, ownerUserId: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`skills_v1_user_skills:${ownerUserId}`}, 0))`.execute(tx);
}

/** Every skill of this person, as the list has them. */
export async function readPersonsSkills(db: Kysely<SkillsDatabase>, ownerUserId: string): Promise<StoredSkill[]> {
  return rowsToStoredSkills(
    await db
      .selectFrom('skills_v1_user_skills')
      .select(['skill_id', 'manifest_yaml', 'bundle_tree_sha', bodyDigest])
      .where('owner_user_id', '=', ownerUserId)
      .execute(),
  );
}

/** Another of these skills that has this title, however it writes it. */
export function findByTitle(skills: readonly StoredSkill[], title: string, exceptId?: string): StoredSkill | undefined {
  return skills.find((s) => s.id !== exceptId && titleKey(s.title) === titleKey(title));
}

/** Change a skill, unless it isn't the one the change was written for any more. The caller holds the lock. */
export async function editSkill(tx: Transaction<SkillsDatabase>, edit: SkillEdit): Promise<EditResult> {
  const { ownerUserId, skillId, contentKey, title, description, manifestYaml, bodyMd, filesRef } = edit;
  const theirs = await readPersonsSkills(tx, ownerUserId);
  const current = theirs.find((s) => s.id === skillId);
  if (current === undefined) return { status: 'gone' };
  if (current.contentKey !== contentKey) return { status: 'changed' };
  const taken = title === current.title ? undefined : findByTitle(theirs, title, skillId);
  if (taken !== undefined) return { status: 'taken', title: taken.title };
  await tx
    .updateTable('skills_v1_user_skills')
    .set({
      description,
      manifest_yaml: manifestYaml,
      body_md: bodyMd,
      ...(filesRef !== undefined ? { bundle_tree_sha: filesRef } : {}),
      updated_at: new Date(),
    })
    .where('owner_user_id', '=', ownerUserId)
    .where('skill_id', '=', skillId)
    .execute();
  return { status: 'saved' };
}

/**
 * Add a skill under an id nobody has, so that it can never land on one that is
 * there already. The caller holds the lock.
 */
export async function addSkill(
  tx: Transaction<SkillsDatabase>,
  { ownerUserId, title, description, bodyMd, filesRef }: NewSkill,
): Promise<{ status: 'saved'; skillId: string } | { status: 'taken'; title: string }> {
  const taken = findByTitle(await readPersonsSkills(tx, ownerUserId), title);
  if (taken !== undefined) return { status: 'taken', title: taken.title };
  // The ids of every row, with those we can't read. The company's count too: one
  // of those with the same id would be taken for the shared copy of this skill.
  const ids = await tx
    .selectFrom('skills_v1_user_skills')
    .select('skill_id')
    .where('owner_user_id', '=', ownerUserId)
    .union(tx.selectFrom('skills_v1_skills').select('skill_id'))
    .execute();
  const skillId = skillIdFromTitle(title, new Set(ids.map((r) => r.skill_id)));
  const version = 1;
  const now = new Date();
  await tx
    .insertInto('skills_v1_user_skills')
    .values({
      owner_user_id: ownerUserId,
      skill_id: skillId,
      description,
      manifest_yaml: buildSkillManifestYaml({ id: skillId, title, description, version }),
      body_md: bodyMd,
      ...manifestColumns({ version }),
      default_attached: false,
      bundle_tree_sha: filesRef,
      created_at: now,
      updated_at: now,
    })
    .execute();
  return { status: 'saved', skillId };
}

export function createUserSkillsStore(
  db: Kysely<SkillsDatabase>,
  // Shared content-addressed bundle byte-store (see store.ts). Optional so the
  // existing `createUserSkillsStore(db)` test call sites keep working; in
  // production the plugin injects the SAME instance as the global store so
  // identical bytes dedup across scopes.
  bundleStore: BlobBundleStore = createInMemoryBundleStore(),
): UserSkillsStore {
  // ---- bundle extra-file helpers (content-addressed blob byte-store) ----

  async function loadFiles(treeSha: string | null): Promise<BundleFile[]> {
    return treeSha === null ? [] : bundleStore.readTree(treeSha);
  }

  return {
    async list(ownerUserId) {
      const rows = await db
        .selectFrom('skills_v1_user_skills')
        .selectAll()
        .where('owner_user_id', '=', ownerUserId)
        .orderBy('skill_id', 'asc')
        .execute();

      return rows.map((row) => rowToUserSummary(row, ownerUserId));
    },

    listForTurn: (ownerUserId) => readPersonsSkills(db, ownerUserId),

    async getForChange(ownerUserId, skillId) {
      const row = await db
        .selectFrom('skills_v1_user_skills')
        .select(['skill_id', 'manifest_yaml', 'bundle_tree_sha', bodyDigest])
        .where('owner_user_id', '=', ownerUserId)
        .where('skill_id', '=', skillId)
        .executeTakeFirst();
      const [skill] = row === undefined ? [] : rowsToStoredSkills([row]);
      if (row === undefined || skill === undefined) return null;
      return { skill, manifestYaml: row.manifest_yaml, filesRef: row.bundle_tree_sha };
    },

    async get(ownerUserId, skillId) {
      const row = await db
        .selectFrom('skills_v1_user_skills')
        .selectAll()
        .where('owner_user_id', '=', ownerUserId)
        .where('skill_id', '=', skillId)
        .executeTakeFirst();

      if (row === undefined) return null;
      return rowToUserDetail(row, ownerUserId, await loadFiles(row.bundle_tree_sha));
    },

    async upsert(input) {
      // Write the extra-file tree FIRST (only when `files` is explicitly
      // provided) — see store.ts for the §6D metadata-only-edit rationale.
      const filesProvided = input.files !== undefined;
      // Charged to the owner's storage limit (TASK-690).
      const treeSha = filesProvided
        ? await bundleStore.writeTree(input.files!, input.ownerUserId)
        : null;

      return db.transaction().execute(async (tx) => {
        await lockPersonsSkills(tx, input.ownerUserId);
        const existing = await tx
          .selectFrom('skills_v1_user_skills')
          .select('skill_id')
          .where('owner_user_id', '=', input.ownerUserId)
          .where('skill_id', '=', input.id)
          .executeTakeFirst();

        const created = existing === undefined;
        if (created) {
          const now = new Date();
          await tx
            .insertInto('skills_v1_user_skills')
            .values({
              owner_user_id: input.ownerUserId,
              skill_id: input.id,
              description: input.description,
              manifest_yaml: input.manifestYaml,
              body_md: input.bodyMd,
              ...manifestColumns(input),
              default_attached: input.defaultAttached ?? false,
              bundle_tree_sha: treeSha,
              created_at: now,
              updated_at: now,
            })
            .execute();
        } else {
          await tx
            .updateTable('skills_v1_user_skills')
            .set({
              description: input.description,
              manifest_yaml: input.manifestYaml,
              body_md: input.bodyMd,
              ...manifestColumns(input),
              ...(input.defaultAttached !== undefined ? { default_attached: input.defaultAttached } : {}),
              // Only touch bundle_tree_sha when `files` was explicitly provided (§6D).
              ...(filesProvided ? { bundle_tree_sha: treeSha } : {}),
              updated_at: new Date(),
            })
            .where('owner_user_id', '=', input.ownerUserId)
            .where('skill_id', '=', input.id)
            .execute();
        }
        return { created };
      });
    },

    async edit(edit) {
      return db.transaction().execute(async (tx) => {
        await lockPersonsSkills(tx, edit.ownerUserId);
        return editSkill(tx, edit);
      });
    },

    async delete(ownerUserId, skillId) {
      // Silent if the row doesn't exist — the plugin layer adds the not-found
      // error when needed. The store is the dumb persistence layer. Just delete
      // the row: orphaned bundle objects are content-addressed and harmless.
      await db.transaction().execute(async (tx) => {
        await lockPersonsSkills(tx, ownerUserId);
        await tx
          .deleteFrom('skills_v1_user_skills')
          .where('owner_user_id', '=', ownerUserId)
          .where('skill_id', '=', skillId)
          .execute();
      });
    },

    async deleteWithShared(ownerUserId, skillId) {
      await db.transaction().execute(async (tx) => {
        await lockPersonsSkills(tx, ownerUserId);
        await tx
          .deleteFrom('skills_v1_user_skills')
          .where('owner_user_id', '=', ownerUserId)
          .where('skill_id', '=', skillId)
          .execute();
        await tx
          .deleteFrom('skills_v1_skills')
          .where('author_user_id', '=', ownerUserId)
          .where('skill_id', '=', skillId)
          .execute();
      });
    },

    async getDefaults(ownerUserId) {
      const rows = await db
        .selectFrom('skills_v1_user_skills')
        .selectAll()
        .where('owner_user_id', '=', ownerUserId)
        .where('default_attached', '=', true)
        .orderBy('skill_id', 'asc')
        .execute();

      const out: ResolvedSkill[] = [];
      for (const r of rows) out.push(rowToUserResolved(r, await loadFiles(r.bundle_tree_sha)));
      return out;
    },

    async resolve(ownerUserId, skillIds) {
      if (skillIds.length === 0) return [];

      const rows = await db
        .selectFrom('skills_v1_user_skills')
        .selectAll()
        .where('owner_user_id', '=', ownerUserId)
        .where('skill_id', 'in', skillIds)
        .execute();

      const byId = new Map(rows.map((r) => [r.skill_id, r]));

      // Preserve input order; drop unknown ids silently.
      const result: ResolvedSkill[] = [];
      for (const id of skillIds) {
        const row = byId.get(id);
        if (row === undefined) continue;
        result.push(rowToUserResolved(row, await loadFiles(row.bundle_tree_sha)));
      }
      return result;
    },
  };
}
