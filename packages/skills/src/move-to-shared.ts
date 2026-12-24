/**
 * The one-time move from skills an agent had to skills people and the company
 * have (`skills:move-to-shared`). `planMove` reads and decides, `applyMove`
 * writes. @ax/agents calls the hook under a lock, once, and again only after a
 * run that didn't finish (shared-skills-move.ts there).
 *
 *   - Which connectors each agent had only because a skill of its names them.
 *     A skill brings none any more, so the agent gets those as its own.
 *   - An agent's live draft becomes a skill of the person it was working for.
 *   - A stored skill whose id AX keeps for itself gets another one.
 *
 * A second run decides the same as the first, because every row says what the
 * first one did to it: a draft's `moved`, a skill's `renamed_from` and
 * `from_draft`. Each write is one transaction, and gives up when what it was
 * planned for has changed, so nothing is lost between the two steps.
 */
import { faultLogFields, PluginError, type Logger } from '@ax/core';
import {
  RESERVED_SKILL_IDS,
  renameSkillManifest,
  skillIdFromTitle,
  titleOf,
} from '@ax/skills-parser';
import { dump as yamlDump, load as yamlLoad } from 'js-yaml';
import type { Kysely } from 'kysely';
import { bodyDigest, parseConnectors } from './_row-mappers.js';
import { cleanName } from './author-names.js';
import { parseSkillManifest } from './manifest.js';
import type { SkillsDatabase } from './migrations.js';
import { titleKey, titleWithOwner } from './turn-list.js';
import type { SkillsMoveToSharedInput, SkillsMoveToSharedOutput } from './types.js';

type MovingAgent = SkillsMoveToSharedInput['agents'][number];

/** What makes two rows the same skill, or one row the same as when we read it. */
interface Content {
  manifest_yaml: string;
  body_digest: string;
  bundle_tree_sha: string | null;
}

/** Everything here but the ids is for `applyMove`. To list a plan, print the ids. */
export interface MovePlan {
  connectors: SkillsMoveToSharedOutput['connectors'];
  renames: Rename[];
  drafts: DraftMove[];
  skipped: Skip[];
}

export interface Rename {
  /** Null for a company skill. */
  ownerUserId: string | null;
  skillId: string;
  newSkillId: string;
  manifestYaml: string;
  newManifestYaml: string;
}

export interface DraftMove {
  ownerUserId: string;
  agentId: string;
  skillId: string;
  /** The skill it becomes, or the one that says the same already. */
  newSkillId: string;
  /** Absent when its person has the same skill already. */
  create?: { manifest_yaml: string; description: string; version: number; source_url: string | null };
  content: Content;
}

export interface Skip {
  ownerUserId: string | null;
  agentId?: string;
  skillId: string;
  code: string;
}

export async function planMove(
  db: Kysely<SkillsDatabase>,
  agents: readonly MovingAgent[],
): Promise<MovePlan> {
  const text = ['skill_id', 'manifest_yaml', 'bundle_tree_sha', bodyDigest] as const;
  const company = await db
    .selectFrom('skills_v1_skills')
    .select([...text, 'default_attached', 'renamed_from'])
    .orderBy('skill_id')
    .execute();
  const personal = await db
    .selectFrom('skills_v1_user_skills')
    .select([...text, 'owner_user_id', 'default_attached', 'renamed_from', 'from_draft'])
    .orderBy('skill_id')
    .execute();
  const attached = await db
    .selectFrom('skills_v1_user_attachments')
    .select(['owner_user_id', 'agent_id', 'skill_id'])
    .execute();
  // The oldest first: when two have the same name, that one keeps it.
  const drafts = await db
    .selectFrom('skills_v1_authored')
    .select([...text, 'owner_user_id', 'agent_id', 'status'])
    .where('status', 'in', ['active', 'moved'])
    .orderBy('created_at')
    .orderBy('agent_id')
    .orderBy('skill_id')
    .execute();

  const plan: MovePlan = {
    connectors: connectorsFromSkills(agents, { company, personal, attached, drafts }),
    renames: [],
    drafts: [],
    skipped: [],
  };
  planRenames(plan, null, company);
  const agentNames = new Map(agents.map((a) => [a.agentId, cleanName(a.displayName)]));
  const moving = drafts.filter((d) => d.status === 'active');
  for (const owner of new Set([...personal, ...moving].map((r) => r.owner_user_id))) {
    const has = planRenames(
      plan,
      owner,
      personal.filter((s) => s.owner_user_id === owner),
    );
    for (const draft of moving) {
      if (draft.owner_user_id === owner) planDraft(plan, draft, has, agentNames.get(draft.agent_id) ?? '');
    }
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Connectors
// ---------------------------------------------------------------------------

interface OldSkills {
  company: ReadonlyArray<StoredRow & { default_attached: boolean }>;
  personal: ReadonlyArray<
    StoredRow & { owner_user_id: string; default_attached: boolean; from_draft: boolean }
  >;
  attached: ReadonlyArray<{ owner_user_id: string; agent_id: string; skill_id: string }>;
  drafts: ReadonlyArray<StoredRow & { owner_user_id: string; agent_id: string }>;
}

interface StoredRow extends Content {
  skill_id: string;
  renamed_from?: string | null;
}

/**
 * The connectors each agent had through its skills. A turn used one skill per
 * id: a draft first, then one attached to the agent, then one on by default, and
 * the owner's before the company's. So the first `use` of an id wins here.
 *
 * On an agent others use, only the company's skills count. A connector on the
 * agent works for everyone there, and one person's skill never did.
 */
function connectorsFromSkills(agents: readonly MovingAgent[], old: OldSkills): MovePlan['connectors'] {
  const company = byOldId(old.company);
  return agents
    .flatMap((agent) => {
      const owner = agent.usedByOthers === false ? agent.ownerUserId : null;
      const personal = old.personal.filter((s) => s.owner_user_id === owner && !s.from_draft);
      const isTheirsHere = (r: { owner_user_id: string; agent_id: string }): boolean =>
        r.owner_user_id === owner && r.agent_id === agent.agentId;

      const used = byOldId(old.drafts.filter((d) => isTheirsHere(d) && parseSkillManifest(d.manifest_yaml).ok));
      const use = (id: string, skill: StoredRow | undefined): void => {
        if (skill !== undefined && !used.has(id)) used.set(id, skill);
      };
      const mine = byOldId(personal);
      const attached = old.attached.filter(isTheirsHere).map((a) => a.skill_id);
      for (const id of [...agent.skillIds, ...attached]) use(id, mine.get(id) ?? company.get(id));
      for (const [id, skill] of byOldId(personal.filter((s) => s.default_attached))) use(id, skill);
      for (const [id, skill] of byOldId(old.company.filter((s) => s.default_attached))) use(id, skill);

      const ids = [...used].flatMap(([id, skill]) => parseConnectors(skill.manifest_yaml, id));
      return [...new Set(ids)].sort().map((connectorId) => ({ agentId: agent.agentId, connectorId }));
    });
}

/** Skills by the id agents knew them by. */
const byOldId = (skills: ReadonlyArray<StoredRow>): Map<string, StoredRow> =>
  new Map(skills.map((s) => [s.renamed_from ?? s.skill_id, s]));

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

/** One person's skills, or the company's, as they will be. */
interface Has {
  ids: Set<string>;
  titles: Set<string>;
  /** `content` is null when nobody can read the manifest. */
  skills: Array<{ id: string; oldId: string; content: Content | null }>;
}

const isUsableId = (id: string): boolean => !RESERVED_SKILL_IDS.has(id) && !/^[ac]x-/.test(id);

function planRenames(plan: MovePlan, ownerUserId: string | null, rows: readonly StoredRow[]): Has {
  const has: Has = { ids: new Set(rows.map((r) => r.skill_id)), titles: new Set(), skills: [] };
  for (const row of rows) {
    const skillId = row.skill_id;
    const parsed = parseSkillManifest(row.manifest_yaml);
    let id = skillId;
    if (parsed.ok) {
      const title = titleOf({ ...parsed.value, id: skillId });
      has.titles.add(titleKey(title));
      if (!isUsableId(skillId)) {
        id = skillIdFromTitle(title, has.ids);
        plan.renames.push({
          ownerUserId,
          skillId,
          newSkillId: id,
          manifestYaml: row.manifest_yaml,
          newManifestYaml: renameSkillManifest(row.manifest_yaml, id, title),
        });
        has.ids.add(id);
      }
    } else if (!isUsableId(skillId)) {
      plan.skipped.push({ ownerUserId, skillId, code: parsed.code });
    }
    has.skills.push({ id, oldId: row.renamed_from ?? skillId, content: parsed.ok ? row : null });
  }
  return has;
}

function planDraft(
  plan: MovePlan,
  draft: StoredRow & { owner_user_id: string; agent_id: string },
  has: Has,
  agentName: string,
): void {
  const { owner_user_id: ownerUserId, agent_id: agentId, skill_id: skillId } = draft;
  const parsed = parseSkillManifest(draft.manifest_yaml);
  if (!parsed.ok) {
    plan.skipped.push({ ownerUserId, agentId, skillId, code: parsed.code });
    return;
  }
  const step = { ownerUserId, agentId, skillId, content: draft };
  const sameId = has.skills.filter((s) => s.id === skillId || s.oldId === skillId);
  const twin = sameId.find((s) => s.content !== null && saysTheSame(s.content, draft));
  if (twin !== undefined) {
    plan.drafts.push({ ...step, newSkillId: twin.id });
    return;
  }

  const clash = sameId.length > 0;
  const ownTitle = titleOf(parsed.value);
  const title = clash ? freeTitle(ownTitle, agentName, has.titles) : ownTitle;
  const keepsId = !clash && isUsableId(skillId);
  const newSkillId = keepsId ? skillId : skillIdFromTitle(title, has.ids);
  has.ids.add(newSkillId);
  has.titles.add(titleKey(title));
  has.skills.push({ id: newSkillId, oldId: skillId, content: draft });
  plan.drafts.push({
    ...step,
    newSkillId,
    create: {
      // Its own words when it keeps its id, comments and all.
      manifest_yaml: keepsId ? draft.manifest_yaml : renameSkillManifest(draft.manifest_yaml, newSkillId, title),
      description: parsed.value.description,
      version: parsed.value.version,
      source_url: parsed.value.sourceUrl ?? null,
    },
  });
}

/** `Meeting notes (Fern)`, after the agent it comes from, or a number when that won't do. */
function freeTitle(title: string, agentName: string, taken: ReadonlySet<string>): string {
  const named = titleWithOwner(title, agentName);
  if (agentName !== '' && !taken.has(titleKey(named))) return named;
  for (let n = 2; ; n++) {
    const numbered = titleWithOwner(title, String(n));
    if (!taken.has(titleKey(numbered))) return numbered;
  }
}

/** The same skill, whatever each is called: the manifest without its names, the body and the files. */
function saysTheSame(a: Content, b: Content): boolean {
  return (
    a.body_digest === b.body_digest &&
    a.bundle_tree_sha === b.bundle_tree_sha &&
    withoutNames(a.manifest_yaml) === withoutNames(b.manifest_yaml)
  );
}

function withoutNames(manifestYaml: string): string {
  const { name: _name, title: _title, ...rest } = yamlLoad(manifestYaml) as Record<string, unknown>;
  // Aliases stay aliases (no `noRefs`): this is untrusted text, and written out
  // in full a few nested ones are gigabytes.
  return yamlDump(rest, { sortKeys: true });
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/**
 * Carry out a plan. Every write stands or falls alone, so one that fails keeps
 * nobody else's skill from moving. It is logged and counted, and the next run
 * plans it again from what is there by then.
 */
export async function applyMove(
  db: Kysely<SkillsDatabase>,
  logger: Logger,
  plan: MovePlan,
): Promise<{ skillsMoved: number; failed: number }> {
  let failed = 0;
  const attempt = async (ids: Record<string, string | null>, write: () => Promise<void>): Promise<boolean> => {
    try {
      await write();
      return true;
    } catch (err) {
      failed += 1;
      logger.error('skills_move_failed', { ...ids, ...faultLogFields(err) });
      return false;
    }
  };

  for (const skip of plan.skipped) logger.warn('skills_move_skipped', { ...skip });
  for (const rename of plan.renames) {
    const { ownerUserId, skillId, newSkillId } = rename;
    const ids = { ownerUserId, skillId, newSkillId };
    if (await attempt(ids, () => applyRename(db, rename))) logger.info('skills_move_renamed', ids);
  }
  let skillsMoved = 0;
  for (const draft of plan.drafts) {
    const { ownerUserId, agentId, skillId, newSkillId } = draft;
    const ids = { ownerUserId, agentId, skillId, newSkillId };
    if (await attempt(ids, () => applyDraft(db, draft))) skillsMoved += 1;
  }
  return { skillsMoved, failed };
}

async function applyRename(db: Kysely<SkillsDatabase>, rename: Rename): Promise<void> {
  const { ownerUserId, skillId, newSkillId, manifestYaml, newManifestYaml } = rename;
  const set = { skill_id: newSkillId, manifest_yaml: newManifestYaml, renamed_from: skillId };
  const { numUpdatedRows } =
    ownerUserId === null
      ? await db
          .updateTable('skills_v1_skills')
          .set(set)
          .where('skill_id', '=', skillId)
          .where('manifest_yaml', '=', manifestYaml)
          .executeTakeFirst()
      : await db
          .updateTable('skills_v1_user_skills')
          .set(set)
          .where('owner_user_id', '=', ownerUserId)
          .where('skill_id', '=', skillId)
          .where('manifest_yaml', '=', manifestYaml)
          .executeTakeFirst();
  if (numUpdatedRows !== 1n) throw changed();
}

async function applyDraft(db: Kysely<SkillsDatabase>, draft: DraftMove): Promise<void> {
  const { ownerUserId, agentId, skillId, newSkillId, create, content } = draft;
  await db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom('skills_v1_authored')
      .selectAll()
      .select(bodyDigest)
      .where('owner_user_id', '=', ownerUserId)
      .where('agent_id', '=', agentId)
      .where('skill_id', '=', skillId)
      .where('status', '=', 'active')
      .forUpdate()
      .executeTakeFirst();
    if (
      row === undefined ||
      row.manifest_yaml !== content.manifest_yaml ||
      row.body_digest !== content.body_digest ||
      row.bundle_tree_sha !== content.bundle_tree_sha
    ) {
      throw changed();
    }

    if (create !== undefined) {
      await trx
        .insertInto('skills_v1_user_skills')
        .values({
          ...create,
          owner_user_id: ownerUserId,
          skill_id: newSkillId,
          body_md: row.body_md,
          // The same stored files. The draft lets go of them when it is `moved`
          // (blob-refs-store.ts), and they were its person's all along, so their
          // storage stays as it is.
          bundle_tree_sha: row.bundle_tree_sha,
          default_attached: false,
          renamed_from: newSkillId === skillId ? null : skillId,
          from_draft: true,
          created_at: row.created_at,
          updated_at: row.updated_at,
        })
        .execute();
    } else {
      const twin = await trx
        .selectFrom('skills_v1_user_skills')
        .select(['manifest_yaml', 'bundle_tree_sha', bodyDigest])
        .where('owner_user_id', '=', ownerUserId)
        .where('skill_id', '=', newSkillId)
        .forShare()
        .executeTakeFirst();
      if (twin === undefined || !saysTheSame(twin, content)) throw changed();
    }

    await trx
      .updateTable('skills_v1_authored')
      .set({ status: 'moved', updated_at: new Date() })
      .where('owner_user_id', '=', ownerUserId)
      .where('agent_id', '=', agentId)
      .where('skill_id', '=', skillId)
      .execute();
  });
}

const changed = (): PluginError =>
  new PluginError({
    code: 'changed-since-planned',
    plugin: '@ax/skills',
    message: 'the skill changed after the move was planned',
  });
