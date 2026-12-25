import type { Kysely } from 'kysely';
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
  rowToGlobalResolved,
  rowToGlobalSummary,
} from './_row-mappers.js';
import type { StoredSkill } from './turn-list.js';
import type {
  BundleFile,
  ResolvedSkill,
  SkillDetail,
  SkillSummary,
} from './types.js';

// ---------------------------------------------------------------------------
// Connector-reference re-parse on read.
//
// `skills:upsert` validates the manifest at write time via parseSkillManifest;
// the row's `manifest_yaml` is the canonical store. On read we re-parse the
// top-level `connectors:` list rather than denormalize it into a column — for
// the v1 admin-managed scale (~10s of skills), the parse cost is negligible.
// A corrupt row degrades to an empty connector list (logged, never thrown), so
// one bad row never freezes skills:list / the admin UI.
//
// TASK-100 — a skill manifest no longer carries a capability block, so there is
// nothing to re-parse beyond the connector references; the parseConnectors
// helper + row mappers live in _row-mappers.ts so both store.ts and
// user-store.ts share the same logic (DRY without violating I4 — the mapper
// module is internal to @ax/skills).
// ---------------------------------------------------------------------------

export interface UpsertInput {
  id: string;
  description: string;
  manifestYaml: string;
  bodyMd: string;
  version: number;
  /** Absent = leave it as it is (off, on a new skill). */
  defaultAttached?: boolean;
  sourceUrl?: string | null;
  /** Extra (non-SKILL.md) bundle files. Absent/empty = single-file skill. */
  files?: BundleFile[];
  /** Who shared their own copy with this id. Absent = leave the author as it is (none, on a new skill). */
  authorUserId?: string;
  /** Write nothing when the id is taken: `exists`. */
  onlyIfNew?: boolean;
  /** Write nothing unless this is the version there is (`StoredSkill.contentKey`): `changed`, or `gone`. */
  onlyIfRevision?: string;
}

export interface SkillsStore {
  list(): Promise<SkillSummary[]>;
  /** Every company skill with a readable manifest, as `buildTurnList` takes them. */
  listForTurn(): Promise<StoredSkill[]>;
  get(skillId: string): Promise<SkillDetail | null>;
  /** One of {@link listForTurn}'s with its steps. All of it is from one read, so `contentKey` is this text's. */
  readStored(skillId: string): Promise<(StoredSkill & { steps: string }) | null>;
  upsert(input: UpsertInput): Promise<'created' | 'updated' | 'exists' | 'changed' | 'gone'>;
  delete(skillId: string): Promise<void>;
  resolve(skillIds: string[]): Promise<ResolvedSkill[]>;
  getDefaults(): Promise<ResolvedSkill[]>;
}

const FOR_TURN = ['skill_id', 'manifest_yaml', 'bundle_tree_sha', 'author_user_id', 'author_skill_id', bodyDigest] as const;

/** Every company skill with a readable manifest, as `buildTurnList` takes them. */
export async function readCompanySkills(db: Kysely<SkillsDatabase>): Promise<StoredSkill[]> {
  return rowsToStoredSkills(await db.selectFrom('skills_v1_skills').select(FOR_TURN).execute());
}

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
        .select(bodyDigest)
        .where('skill_id', '=', skillId)
        .executeTakeFirst();

      if (row === undefined) return null;

      return { ...rowToGlobalDetail(row, await loadFiles(row.bundle_tree_sha)), revision: contentKey(row) };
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
      // Write the extra-file tree FIRST (only when `files` is explicitly
      // provided). `undefined` = leave the current bundle unchanged (the
      // admin route sends none for a text-only edit; treating
      // that as [] would wipe a multi-file bundle on a body edit — the §6D
      // data-loss bug). An explicit `[]` → null SHA → cleared bundle.
      const filesProvided = input.files !== undefined;
      const treeSha = filesProvided ? await bundleStore.writeTree(input.files!) : null;

      return db.transaction().execute(async (tx) => {
        await lockCompanysSkills(tx);
        const now = new Date();
        if (input.onlyIfRevision !== undefined) {
          const there = await tx
            .selectFrom('skills_v1_skills')
            .select(['manifest_yaml', 'bundle_tree_sha', bodyDigest])
            .where('skill_id', '=', input.id)
            .executeTakeFirst();
          if (there === undefined) return 'gone';
          if (contentKey(there) !== input.onlyIfRevision) return 'changed';
        }
        // The insert decides whether the id is free, so of two adds at once only one can have it.
        const inserted = await tx
          .insertInto('skills_v1_skills')
          .values({
            skill_id: input.id,
            description: input.description,
            manifest_yaml: input.manifestYaml,
            body_md: input.bodyMd,
            ...manifestColumns(input),
            default_attached: input.defaultAttached ?? false,
            // null when no files provided on create (single-file skill).
            bundle_tree_sha: treeSha,
            author_user_id: input.authorUserId ?? null,
            created_at: now,
            updated_at: now,
          })
          .onConflict((oc) => oc.column('skill_id').doNothing())
          .returning('skill_id')
          .executeTakeFirst();
        if (inserted !== undefined) return 'created';
        if (input.onlyIfNew === true) return 'exists';

        await tx
          .updateTable('skills_v1_skills')
          .set({
            description: input.description,
            manifest_yaml: input.manifestYaml,
            body_md: input.bodyMd,
            ...manifestColumns(input),
            ...(input.defaultAttached !== undefined ? { default_attached: input.defaultAttached } : {}),
            // Only touch bundle_tree_sha when `files` was explicitly provided —
            // a metadata-only edit must NOT wipe the bundle (§6D).
            ...(filesProvided ? { bundle_tree_sha: treeSha } : {}),
            ...(input.authorUserId !== undefined ? { author_user_id: input.authorUserId, author_skill_id: null } : {}),
            updated_at: now,
          })
          .where('skill_id', '=', input.id)
          .execute();
        return 'updated';
      });
    },

    async delete(skillId) {
      // Silent if the id doesn't exist — the plugin layer adds the not-found
      // error when needed. The store is the dumb persistence layer. Just delete
      // the row: orphaned bundle tree/blobs are content-addressed (dedup-shared,
      // GC-reclaimable) — no explicit cleanup needed at the admin (~10 skills)
      // scale.
      await db.transaction().execute(async (tx) => {
        await lockCompanysSkills(tx);
        await tx.deleteFrom('skills_v1_skills').where('skill_id', '=', skillId).execute();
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
        out.push(rowToGlobalResolved(r, await loadFiles(r.bundle_tree_sha)));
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
        result.push(rowToGlobalResolved(row, await loadFiles(row.bundle_tree_sha)));
      }
      return result;
    },
  };
}
