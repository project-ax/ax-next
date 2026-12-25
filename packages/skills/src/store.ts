import { renameSkillManifest, skillIdFromTitle } from '@ax/skills-parser';
import { sql, type Kysely } from 'kysely';
import { lockCompanysSkills } from './locks.js';
import type { SkillsDatabase } from './migrations.js';
import {
  createInMemoryBundleStore,
  type BlobBundleStore,
} from './blob-bundle-store.js';
import {
  bodyDigest,
  contentKey,
  manifestColumns,
  rowsToStoredSkills,
  rowToGlobalDetail,
  rowToGlobalSummary,
  rowToResolved,
} from './_row-mappers.js';
import { takenBy, type StoredSkill } from './turn-list.js';
import type {
  BundleFile,
  ResolvedSkill,
  SkillDetail,
  SkillSummary,
} from './types.js';

/** What a write says about a skill. */
export interface NewText {
  description: string;
  manifestYaml: string;
  bodyMd: string;
  version: number;
  /** Absent = leave it as it is (off, on a new skill). */
  defaultAttached?: boolean;
  sourceUrl?: string | null;
  /** Extra (non-SKILL.md) bundle files. Absent = leave them as they are (none, on a new skill). */
  files?: BundleFile[];
}

export interface UpsertInput extends NewText {
  id: string;
  /** Who shared their own copy with this id. Absent = leave the author as it is (none, on a new skill). */
  authorUserId?: string;
}

export interface SkillsStore {
  list(): Promise<SkillSummary[]>;
  /** Every company skill with a readable manifest, as `buildTurnList` takes them. */
  listForTurn(): Promise<StoredSkill[]>;
  get(skillId: string): Promise<SkillDetail | null>;
  /** One of {@link listForTurn}'s with its steps. All of it is from one read, so `contentKey` is this text's. */
  readStored(skillId: string): Promise<(StoredSkill & { steps: string }) | null>;
  /** Put this under this id, whatever is there. */
  upsert(input: UpsertInput): Promise<'created' | 'updated'>;
  /** Add a skill with this title, under a free id made from it. Null: another one has the title. */
  add(input: NewText & { title: string }): Promise<string | null>;
  /** Change it, if `revision` is still the version there is (`StoredSkill.contentKey`) and no other has the title. */
  edit(input: NewText & { id: string; title: string; revision: string }): Promise<'updated' | 'changed' | 'gone' | 'title-taken'>;
  resolve(skillIds: string[]): Promise<ResolvedSkill[]>;
  getDefaults(): Promise<ResolvedSkill[]>;
}

const FOR_TURN = ['skill_id', 'manifest_yaml', 'bundle_tree_sha', 'author_user_id', 'author_skill_id', bodyDigest] as const;

/** Every company skill with a readable manifest, as `buildTurnList` takes them. */
export async function readCompanySkills(db: Kysely<SkillsDatabase>): Promise<StoredSkill[]> {
  return rowsToStoredSkills(await db.selectFrom('skills_v1_skills').select(FOR_TURN).execute());
}

/** Every id the company has, also of a skill nobody can read. */
export async function readCompanyIds(db: Kysely<SkillsDatabase>): Promise<Set<string>> {
  return new Set((await db.selectFrom('skills_v1_skills').select('skill_id').execute()).map((r) => r.skill_id));
}

/** Whether whoever shared it has a copy of their own, which is the one their agents use. */
const authorHasOwn = sql<boolean>`EXISTS (
  SELECT 1 FROM skills_v1_user_skills u
  WHERE u.owner_user_id = skills_v1_skills.author_user_id
    AND u.skill_id = COALESCE(skills_v1_skills.author_skill_id, skills_v1_skills.skill_id)
)`.as('author_has_own');

export function createSkillsStore(
  db: Kysely<SkillsDatabase>,
  // The content-addressed bundle byte-store. Optional so the existing
  // `createSkillsStore(db)` unit-test call sites keep working — they get a
  // fresh in-memory store (each test upserts+reads on one store instance).
  // Production wires the blob-backed store via the plugin (out-of-git Part D2).
  bundleStore: BlobBundleStore = createInMemoryBundleStore(),
): SkillsStore {
  // ---- bundle extra-file helpers (content-addressed blob byte-store) ----

  // Load a single skill's extra files from its bundle sha (NULL → []). The
  // blob-extract boundary (bundle-store readTree) re-validates paths.
  async function loadFiles(treeSha: string | null): Promise<BundleFile[]> {
    return treeSha === null ? [] : bundleStore.readTree(treeSha);
  }

  /**
   * The columns a write sets. What it says nothing about stays as it is: an edit of
   * the text alone must not take the files away. The files are stored first, before
   * anything is locked.
   */
  async function columnsOf(input: NewText) {
    return {
      description: input.description,
      manifest_yaml: input.manifestYaml,
      body_md: input.bodyMd,
      ...manifestColumns(input),
      ...(input.defaultAttached !== undefined ? { default_attached: input.defaultAttached } : {}),
      ...(input.files !== undefined ? { bundle_tree_sha: await bundleStore.writeTree(input.files) } : {}),
      updated_at: new Date(),
    };
  }

  /** What a new row has where a write says nothing. */
  const fresh = () => ({ default_attached: false, bundle_tree_sha: null, created_at: new Date() });

  return {
    async list() {
      const rows = await db
        .selectFrom('skills_v1_skills')
        .selectAll()
        .orderBy('skill_id', 'asc')
        .execute();

      return rows.map(rowToGlobalSummary);
    },

    listForTurn: () => readCompanySkills(db),

    async get(skillId) {
      const row = await db
        .selectFrom('skills_v1_skills')
        .selectAll()
        .select([bodyDigest, authorHasOwn])
        .where('skill_id', '=', skillId)
        .executeTakeFirst();

      if (row === undefined) return null;

      return {
        ...rowToGlobalDetail(row, await loadFiles(row.bundle_tree_sha)),
        revision: contentKey(row),
        authorHasOwn: row.author_has_own,
      };
    },

    async readStored(skillId) {
      const row = await db
        .selectFrom('skills_v1_skills')
        .select([...FOR_TURN, 'body_md'])
        .where('skill_id', '=', skillId)
        .executeTakeFirst();
      const [skill] = row === undefined ? [] : rowsToStoredSkills([row]);
      return row === undefined || skill === undefined ? null : { ...skill, steps: row.body_md };
    },

    async upsert(input) {
      const columns = await columnsOf(input);
      return db.transaction().execute(async (tx) => {
        await lockCompanysSkills(tx);
        const inserted = await tx
          .insertInto('skills_v1_skills')
          .values({ ...fresh(), ...columns, skill_id: input.id, author_user_id: input.authorUserId ?? null })
          .onConflict((oc) => oc.column('skill_id').doNothing())
          .returning('skill_id')
          .executeTakeFirst();
        if (inserted !== undefined) return 'created';
        await tx
          .updateTable('skills_v1_skills')
          .set({ ...columns, ...(input.authorUserId !== undefined ? { author_user_id: input.authorUserId, author_skill_id: null } : {}) })
          .where('skill_id', '=', input.id)
          .execute();
        return 'updated';
      });
    },

    async add({ title, ...input }) {
      const columns = await columnsOf(input);
      return db.transaction().execute(async (tx) => {
        await lockCompanysSkills(tx);
        if (takenBy(await readCompanySkills(tx), title, undefined) !== undefined) return null;
        const id = skillIdFromTitle(title, await readCompanyIds(tx));
        await tx
          .insertInto('skills_v1_skills')
          .values({ ...fresh(), ...columns, skill_id: id, manifest_yaml: renameSkillManifest(input.manifestYaml, id), author_user_id: null })
          .execute();
        return id;
      });
    },

    async edit({ id, title, revision, ...input }) {
      const columns = await columnsOf(input);
      return db.transaction().execute(async (tx) => {
        await lockCompanysSkills(tx);
        const there = await tx
          .selectFrom('skills_v1_skills')
          .select(['manifest_yaml', 'bundle_tree_sha', bodyDigest])
          .where('skill_id', '=', id)
          .executeTakeFirst();
        if (there === undefined) return 'gone';
        if (contentKey(there) !== revision) return 'changed';
        const company = await readCompanySkills(tx);
        if (takenBy(company, title, company.find((s) => s.id === id)) !== undefined) return 'title-taken';
        await tx.updateTable('skills_v1_skills').set(columns).where('skill_id', '=', id).execute();
        return 'updated';
      });
    },

    async getDefaults() {
      const rows = await db
        .selectFrom('skills_v1_skills')
        .selectAll()
        .where('default_attached', '=', true)
        .orderBy('skill_id', 'asc')
        .execute();

      // Per-row readTree over the (≤ ~10) default ids — in-process git object
      // reads, no DB N+1 (the bytes already live in the bundle repo).
      const out: ResolvedSkill[] = [];
      for (const r of rows) {
        out.push(rowToResolved(r, await loadFiles(r.bundle_tree_sha)));
      }
      return out;
    },

    async resolve(skillIds) {
      if (skillIds.length === 0) return [];

      const rows = await db
        .selectFrom('skills_v1_skills')
        .selectAll()
        .where('skill_id', 'in', skillIds)
        .execute();

      const byId = new Map(rows.map((r) => [r.skill_id, r]));

      // Preserve input order; drop unknown ids silently.
      const result: ResolvedSkill[] = [];
      for (const id of skillIds) {
        const row = byId.get(id);
        if (row === undefined) continue;
        result.push(rowToResolved(row, await loadFiles(row.bundle_tree_sha)));
      }
      return result;
    },
  };
}
