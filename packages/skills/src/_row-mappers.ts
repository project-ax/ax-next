/**
 * Shared row-to-domain mappers for @ax/skills.
 *
 * Both `store.ts` (global skills_v1_skills) and `user-store.ts`
 * (user-private skills_v1_user_skills) use the same manifest parsing
 * and row mapping logic. Extracting it here avoids duplication while
 * keeping both stores independent (Invariant I4 — one source of truth
 * per concept; the mapper IS the source of truth for the shape).
 *
 * DO NOT import this file from outside the @ax/skills package.
 */
import { createHash } from 'node:crypto';
import { titleOf } from '@ax/skills-parser';
import { sql } from 'kysely';
import { parseSkillManifest } from './manifest.js';
import type { StoredSkill } from './turn-list.js';
import type {
  BundleFile,
  ResolvedSkill,
  SkillDetail,
  SkillSummary,
} from './types.js';

const loggedCorrupt = new Set<string>();

/**
 * Log a corrupt manifest by id and code only: the parser's message can quote the
 * skill's text. Once per process, because these rows are read on every turn. The
 * manifest is part of the key because two people's skills can share an id.
 */
function logCorruptManifest(skillId: string, manifestYaml: string, code: string): void {
  const key = createHash('sha256').update(JSON.stringify([skillId, manifestYaml])).digest('hex');
  if (loggedCorrupt.has(key)) return;
  loggedCorrupt.add(key);
  process.stderr.write(
    `[@ax/skills/store] corrupt_manifest skillId=${JSON.stringify(skillId)} code=${code}\n`,
  );
}

/**
 * Derive the skill's connector-id reference list from its manifest YAML
 * (connectors-first-class design). The manifest YAML is the single source of
 * truth, re-parsed on read — there is no stored `connectors` column. A corrupt
 * manifest degrades to `[]` (logged once so a bad row never breaks list/resolve).
 * A manifest with no `connectors:` parses to `[]`.
 *
 * Names only: an agent whose skill names a connector it lacks doesn't get it
 * (TASK-1391).
 */
export function parseConnectors(
  manifestYaml: string,
  skillId: string,
): string[] {
  const result = parseSkillManifest(manifestYaml);
  if (!result.ok) {
    logCorruptManifest(skillId, manifestYaml, result.code);
    return [];
  }
  return result.value.connectors;
}

// ---------------------------------------------------------------------------
// Row shapes (minimal — only the columns both stores share)
// ---------------------------------------------------------------------------
export interface BaseSkillRow {
  skill_id: string;
  description: string;
  manifest_yaml: string;
  body_md: string;
  version: number;
  default_attached: boolean;
  source_url: string | null;
  updated_at: Date;
}

/**
 * The columns that repeat what a manifest says, for every write of a skill. They
 * can't hold all it may say: `version` is a 32-bit integer, and Postgres takes no
 * NUL in a text. So they get the nearest thing they can. The manifest itself is
 * stored in its own words.
 */
export function manifestColumns(manifest: {
  version: number;
  sourceUrl?: string | null | undefined;
}): { version: number; source_url: string | null } {
  return {
    version: Math.min(manifest.version, 2_147_483_647),
    source_url: manifest.sourceUrl?.replaceAll('\0', '') ?? null,
  };
}

// ---------------------------------------------------------------------------
// Turn-list mapper — the same for both scopes
// ---------------------------------------------------------------------------

/**
 * A digest of the body, worked out by the database. The list is built on every
 * turn, and again each time a skill is opened, and needs to know only whether a
 * body changed, so the bodies themselves stay put.
 */
export const bodyDigest = sql<string>`encode(sha256(convert_to(body_md, 'UTF8')), 'hex')`.as('body_digest');

export interface TurnSkillRow {
  skill_id: string;
  manifest_yaml: string;
  body_digest: string;
  bundle_tree_sha: string | null;
  author_user_id?: string | null;
  author_skill_id?: string | null;
}

/** `StoredSkill.contentKey`: which version of a skill this is. */
export const contentKey = (row: Pick<TurnSkillRow, 'manifest_yaml' | 'body_digest' | 'bundle_tree_sha'>): string =>
  digest([row.manifest_yaml, row.body_digest, row.bundle_tree_sha]);

const digest = (parts: unknown[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/** `StoredSkill.readsKey`, for a skill in the table or one that is only asked about. */
export function readsKey(skill: {
  title: string;
  description: string;
  connectors: readonly string[];
  bodyDigest: string;
  filesRef: string | null;
}): string {
  return digest([skill.title, skill.description, skill.connectors, skill.bodyDigest, skill.filesRef]);
}

/** The rows a turn can use. One with a corrupt manifest is left out and logged. */
export function rowsToStoredSkills(rows: readonly TurnSkillRow[]): StoredSkill[] {
  return rows.flatMap((row) => {
    const parsed = parseSkillManifest(row.manifest_yaml);
    if (!parsed.ok) {
      logCorruptManifest(row.skill_id, row.manifest_yaml, parsed.code);
      return [];
    }
    const { description, connectors } = parsed.value;
    const title = titleOf({ ...parsed.value, id: row.skill_id });
    return [{
      id: row.skill_id,
      title,
      description,
      connectors,
      contentKey: contentKey(row),
      filesRef: row.bundle_tree_sha,
      readsKey: readsKey({ title, description, connectors, bodyDigest: row.body_digest, filesRef: row.bundle_tree_sha }),
      ...(row.author_user_id != null
        ? { authorUserId: row.author_user_id, authorSkillId: row.author_skill_id ?? row.skill_id }
        : {}),
    }];
  });
}

// ---------------------------------------------------------------------------
// Global mappers — scope is always 'global'
// ---------------------------------------------------------------------------

export function rowToGlobalSummary(row: BaseSkillRow): SkillSummary {
  return {
    id: row.skill_id,
    description: row.description,
    version: row.version,
    connectors: parseConnectors(row.manifest_yaml, row.skill_id),
    defaultAttached: row.default_attached,
    ...(row.source_url !== null ? { sourceUrl: row.source_url } : {}),
    updatedAt: row.updated_at.toISOString(),
    scope: 'global',
  };
}

export function rowToGlobalDetail(
  row: BaseSkillRow,
  files: BundleFile[] = [],
): SkillDetail {
  return {
    ...rowToGlobalSummary(row),
    bodyMd: row.body_md,
    manifestYaml: row.manifest_yaml,
    files,
  };
}

export function rowToGlobalResolved(
  row: BaseSkillRow,
  files: BundleFile[] = [],
): ResolvedSkill {
  return {
    id: row.skill_id,
    connectors: parseConnectors(row.manifest_yaml, row.skill_id),
    bodyMd: row.body_md,
    manifestYaml: row.manifest_yaml,
    files,
  };
}

// ---------------------------------------------------------------------------
// User-scoped mappers — scope is always 'user', ownerUserId is always set
// ---------------------------------------------------------------------------

export function rowToUserSummary(
  row: BaseSkillRow,
  ownerUserId: string,
): SkillSummary {
  return {
    id: row.skill_id,
    description: row.description,
    version: row.version,
    connectors: parseConnectors(row.manifest_yaml, row.skill_id),
    defaultAttached: row.default_attached,
    ...(row.source_url !== null ? { sourceUrl: row.source_url } : {}),
    updatedAt: row.updated_at.toISOString(),
    scope: 'user',
    ownerUserId,
  };
}

export function rowToUserDetail(
  row: BaseSkillRow,
  ownerUserId: string,
  files: BundleFile[] = [],
): SkillDetail {
  return {
    ...rowToUserSummary(row, ownerUserId),
    bodyMd: row.body_md,
    manifestYaml: row.manifest_yaml,
    files,
  };
}

export function rowToUserResolved(
  row: BaseSkillRow,
  files: BundleFile[] = [],
): ResolvedSkill {
  return {
    id: row.skill_id,
    connectors: parseConnectors(row.manifest_yaml, row.skill_id),
    bodyMd: row.body_md,
    manifestYaml: row.manifest_yaml,
    files,
  };
}
