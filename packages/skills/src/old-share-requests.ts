/**
 * The queue AX had before `skills_v1_share_requests`. Nothing new comes in. What
 * still waits there is read where it is (share-requests-store.ts), so nothing was
 * lost or answered twice when sharing got a table of its own.
 */
import { sql, type Kysely, type Transaction } from 'kysely';
import type { SkillsDatabase } from './migrations.js';

/** Somebody asked to share this skill, and nobody has answered. */
export interface OldShare {
  requestId: string;
  authorUserId: string;
  /** The id of the author's own copy now. The move to shared skills may have changed it. */
  skillId: string;
  /** The id it had when they asked. */
  askedAs: string;
  description: string;
  manifestYaml: string;
  bodyMd: string;
  filesRef: string | null;
  createdAt: Date;
}

export async function readOldShares(
  db: Kysely<SkillsDatabase>,
  { requestId, authorUserId }: { requestId?: string; authorUserId?: string },
): Promise<OldShare[]> {
  let query = db
    .selectFrom('skills_v1_catalog_requests as r')
    .select([
      'r.request_id',
      'r.source_owner_user_id',
      'r.skill_id',
      'r.description',
      'r.manifest_yaml',
      'r.body_md',
      'r.bundle_tree_sha',
      'r.created_at',
      sql<string | null>`(
        SELECT u.skill_id FROM skills_v1_user_skills u
        WHERE u.owner_user_id = r.source_owner_user_id AND u.renamed_from = r.skill_id
        ORDER BY u.skill_id LIMIT 1
      )`.as('renamed_to'),
    ])
    .where('r.kind', '=', 'share')
    .where('r.status', '=', 'pending');
  if (requestId !== undefined) query = query.where('r.request_id', '=', requestId);
  if (authorUserId !== undefined) query = query.where('r.source_owner_user_id', '=', authorUserId);
  return (await query.execute()).flatMap((r) =>
    r.source_owner_user_id === null || r.manifest_yaml === null || r.body_md === null
      ? []
      : [{
          requestId: r.request_id,
          authorUserId: r.source_owner_user_id,
          skillId: r.renamed_to ?? r.skill_id,
          askedAs: r.skill_id,
          description: r.description,
          manifestYaml: r.manifest_yaml,
          bodyMd: r.body_md,
          filesRef: r.bundle_tree_sha,
          createdAt: r.created_at,
        }],
  );
}

/**
 * The old queue knows only yes and no, so whatever else ended it is a no there. Its
 * text and files go, as they do from skills_v1_share_requests: nobody reads them
 * again, and the author would go on paying for the files.
 */
export async function closeOldShare(
  tx: Transaction<SkillsDatabase>,
  requestId: string,
  shared: boolean,
  decidedByUserId: string | null,
): Promise<void> {
  const now = new Date();
  await tx
    .updateTable('skills_v1_catalog_requests')
    .set({
      status: shared ? 'admitted' : 'rejected',
      description: '',
      manifest_yaml: null,
      body_md: null,
      bundle_tree_sha: null,
      decided_at: now,
      decided_by_user_id: decidedByUserId,
      updated_at: now,
    })
    .where('request_id', '=', requestId)
    .execute();
}
