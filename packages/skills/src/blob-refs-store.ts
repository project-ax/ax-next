/**
 * @ax/skills blob-reference lookup (TASK-776, blob-gc design D2/D7).
 *
 * Six tables point at a bundle's content-addressed blob through a column named
 * `bundle_tree_sha` (the name is a leftover from the git-tree backing; the value
 * is a blob sha256). This answers one question for the `blob:collect-refs`
 * holder: of these candidate shas, which do our rows still reference, and for
 * whom?
 *
 *   skills_v1_skills           admin-managed, system-wide   -> nobody in particular
 *   skills_v1_user_skills      a user's own editable copy   -> owner_user_id
 *   skills_v1_authored         an agent's old draft         -> owner_user_id
 *   skills_v1_catalog_requests a share snapshot             -> source_owner_user_id
 *                                                              when set, else nobody
 *   skills_v1_offers           an offer still waiting       -> owner_user_id
 *   skills_v1_share_requests   what waits for an admin      -> author_user_id
 *
 * `userIds: []` means "held, but not by a person": the bytes are kept and no
 * ledger charge is released for them. A catalog request keeps its snapshot
 * whatever its status — a rejected or admitted request is still a row that
 * points at the bytes, and a missed reference deletes someone's skill.
 *
 * ONE STATEMENT, on purpose. Pointers move between these tables: from an offer
 * to the person's skill, from there to a request and on to the company's skill,
 * and back to the person when that isn't shared any more. No order of reading
 * them one after the other sees every move, and a statement sees them all as
 * they were at one moment. So a table that gets such a column goes in here, not
 * in a query of its own.
 *
 * `skills_v1_skill_files` is deliberately absent: it carries no sha column (the
 * migration test pins its columns), so it cannot hold a blob.
 *
 * The query throws on failure. The holder turns a throw into `ok: false`;
 * swallowing one here would read as "no references" and let a sweep delete live
 * bundles.
 */
import { sql, type Kysely } from 'kysely';
import type { BlobRef } from '@ax/core';
import type { SkillsDatabase } from './migrations.js';
import { stillWaiting } from './offers-store.js';

export async function collectBundleRefs(
  db: Kysely<SkillsDatabase>,
  shas: string[],
): Promise<BlobRef[]> {
  if (shas.length === 0) return [];
  // `= ANY(array)` rather than IN (...): one bind parameter for each table however
  // many candidates there are, and it uses the bundle_tree_sha indexes.
  const isCandidate = sql`bundle_tree_sha = ANY(${shas}::text[])`;
  const { rows } = await sql<{ sha256: string; owner: string | null }>`
    SELECT bundle_tree_sha AS sha256, owner_user_id AS owner FROM skills_v1_offers WHERE ${isCandidate} AND ${stillWaiting}
    UNION ALL
    SELECT bundle_tree_sha, owner_user_id FROM skills_v1_user_skills WHERE ${isCandidate}
    UNION ALL
    SELECT bundle_tree_sha, owner_user_id FROM skills_v1_authored WHERE ${isCandidate}
    UNION ALL
    SELECT bundle_tree_sha, author_user_id FROM skills_v1_share_requests WHERE ${isCandidate}
    UNION ALL
    SELECT bundle_tree_sha, source_owner_user_id FROM skills_v1_catalog_requests WHERE ${isCandidate}
    UNION ALL
    SELECT bundle_tree_sha, NULL FROM skills_v1_skills WHERE ${isCandidate}
  `.execute(db);
  return rows.map(({ sha256, owner }) => ({ sha256, userIds: owner ? [owner] : [] }));
}
