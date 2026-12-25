import type { Kysely } from 'kysely';
import { manifestColumns } from '../_row-mappers.js';
import type { BlobBundleStore } from '../blob-bundle-store.js';
import { lockCompanysSkills } from '../locks.js';
import type { SkillsDatabase } from '../migrations.js';
import { createSkillsStore, type NewText, type SkillsStore } from '../store.js';

// The company's skills, written straight into the table. AX itself adds one under an
// id made from its title, or changes the version somebody was shown, and neither can
// make one as a test may need it: with an id of its choice, with an author, on by
// default, or with a manifest that nobody can read.

export interface CompanySkillRow extends NewText {
  id: string;
  /** Who shared their own copy with this id. Left out: it stays as it is (nobody, on a new one). */
  authorUserId?: string;
}

export interface CompanySkills extends SkillsStore {
  /** Put this under this id, whatever is there. */
  upsert(skill: CompanySkillRow): Promise<void>;
}

export function companySkills(db: Kysely<SkillsDatabase>, bundles: BlobBundleStore): CompanySkills {
  return {
    ...createSkillsStore(db, bundles),
    async upsert({ files, authorUserId, ...skill }) {
      const now = new Date();
      const row = {
        description: skill.description,
        manifest_yaml: skill.manifestYaml,
        body_md: skill.bodyMd,
        ...manifestColumns(skill),
        ...(skill.defaultAttached !== undefined ? { default_attached: skill.defaultAttached } : {}),
        ...(files !== undefined ? { bundle_tree_sha: await bundles.writeTree(files) } : {}),
        ...(authorUserId !== undefined ? { author_user_id: authorUserId, author_skill_id: null } : {}),
        updated_at: now,
      };
      await db.transaction().execute(async (tx) => {
        await lockCompanysSkills(tx);
        await tx
          .insertInto('skills_v1_skills')
          .values({ default_attached: false, bundle_tree_sha: null, author_user_id: null, ...row, skill_id: skill.id, created_at: now })
          .onConflict((conflict) => conflict.column('skill_id').doUpdateSet(row))
          .execute();
      });
    },
  };
}
