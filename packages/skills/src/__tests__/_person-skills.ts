import type { TestHarness } from '@ax/test-harness';
import type { Kysely } from 'kysely';
import { manifestColumns } from '../_row-mappers.js';
import { createBlobBundleStore, type BlobBundleStore } from '../blob-bundle-store.js';
import { lockPersonsSkills } from '../locks.js';
import { parseSkillManifest } from '../manifest.js';
import type { SkillsDatabase } from '../migrations.js';
import type { BundleFile } from '../types.js';
import { createUserSkillsStore, type UserSkillsStore } from '../user-store.js';

// People's skills, written straight into the table. AX itself writes one only when
// its person says yes to an offer or edits it, or in the one-time move, and none of
// those can make one as a test may need it: with an id of its choice, on by
// default, or from before some rule was made.

export interface PersonSkill {
  ownerUserId: string;
  id: string;
  description: string;
  manifestYaml: string;
  bodyMd: string;
  version: number;
  sourceUrl?: string | null;
  defaultAttached?: boolean;
  /** Left out: the files it has stay. */
  files?: BundleFile[];
}

export interface PersonSkills extends UserSkillsStore {
  /** Add one, or change the one with this id. */
  upsert(skill: PersonSkill): Promise<void>;
  /** Take this row away, and do nothing about what is shared. */
  delete(ownerUserId: string, id: string): Promise<void>;
}

export function personSkills(db: Kysely<SkillsDatabase>, bundles: BlobBundleStore): PersonSkills {
  return {
    ...createUserSkillsStore(db, bundles),
    async upsert({ ownerUserId, files, ...skill }) {
      const now = new Date();
      const row = {
        description: skill.description,
        manifest_yaml: skill.manifestYaml,
        body_md: skill.bodyMd,
        ...manifestColumns(skill),
        ...(skill.defaultAttached !== undefined ? { default_attached: skill.defaultAttached } : {}),
        ...(files !== undefined ? { bundle_tree_sha: await bundles.writeTree(files, ownerUserId) } : {}),
        updated_at: now,
      };
      await db
        .insertInto('skills_v1_user_skills')
        .values({
          default_attached: false,
          bundle_tree_sha: null,
          ...row,
          owner_user_id: ownerUserId,
          skill_id: skill.id,
          created_at: now,
        })
        .onConflict((conflict) => conflict.columns(['owner_user_id', 'skill_id']).doUpdateSet(row))
        .execute();
    },
    async delete(ownerUserId, id) {
      await db.transaction().execute(async (tx) => {
        await lockPersonsSkills(tx, ownerUserId);
        await tx.deleteFrom('skills_v1_user_skills').where('owner_user_id', '=', ownerUserId).where('skill_id', '=', id).execute();
      });
    },
  };
}

/** One skill for one person, in a test that boots the plugin. Its id and the rest come from the manifest. */
export async function givePersonSkill(
  h: TestHarness,
  skill: Pick<PersonSkill, 'ownerUserId' | 'manifestYaml' | 'bodyMd' | 'defaultAttached' | 'files'>,
): Promise<void> {
  const parsed = parseSkillManifest(skill.manifestYaml);
  if (!parsed.ok) throw new Error(parsed.message);
  const { db } = await h.bus.call<unknown, { db: Kysely<SkillsDatabase> }>('database:get-instance', h.ctx(), {});
  await personSkills(db, createBlobBundleStore(h.bus, h.ctx())).upsert({ ...parsed.value, ...skill });
}
