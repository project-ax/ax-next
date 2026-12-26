/**
 * The one-time move from skills an agent had to skills people and the company
 * have (`skills:move-to-shared`). `planMove` reads and decides, `applyMove`
 * writes. @ax/agents calls the hook (shared-skills-move.ts there): first for the
 * plan, then to move, and again if that didn't finish.
 *
 *   - Which connectors each agent had only because a skill of its names them.
 *     A skill brings none any more, so the agent gets those as its own.
 *   - An agent's live draft becomes a skill of the person it was working for,
 *     and is marked `adopted`.
 *   - A stored skill whose id AX keeps for itself gets another one.
 *
 * Each write is one transaction with the person's skills locked, and changes
 * nothing when what it was planned for has changed. So nothing is lost between
 * the two steps, and a run that died halfway is finished by the next.
 */
import { faultLogFields, PluginError, type Logger } from '@ax/core';
import {
  dumpAsWritten,
  loadAsWritten,
  renameSkillManifest,
  skillIdFromTitle,
  titleOf,
} from '@ax/skills-parser';
import { sql, type Kysely } from 'kysely';
import { bodyDigest, manifestColumns } from './_row-mappers.js';
import { cleanName } from './author-names.js';
import { lockCompanysSkills, lockPersonsSkills } from './locks.js';
import { parseSkillManifest } from './manifest.js';
import type { SkillsDatabase } from './migrations.js';
import { findByTitle, freeTitle, isUsableId, titleKey } from './turn-list.js';
import type { SkillsMoveToSharedInput, SkillsMoveToSharedOutput } from './types.js';
import { readPersonsSkills } from './user-store.js';

type MovingAgent = SkillsMoveToSharedInput['agents'][number];

/** Everything here but the ids is for `applyMove`. To list a plan, see `previewMoveToShared`. */
export type MovePlan = ConnectorPlan & SkillPlan;

export type ConnectorPlan = Pick<SkillsMoveToSharedOutput, 'connectors' | 'leftOut'>;

export interface SkillPlan {
  renames: Rename[];
  drafts: DraftMove[];
  skipped: Skip[];
}

/** What makes two rows the same skill, or one row the same as when we read it. */
interface Content {
  manifest_yaml: string;
  body_digest: string;
  bundle_tree_sha: string | null;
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
  content: Content;
  newSkillId: string;
  /** The skill it becomes, or the one its person has that says the same already. */
  becomes:
    | { create: { title: string; manifest_yaml: string; description: string; version: number; source_url: string | null } }
    | { twin: Content };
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
  options?: Parameters<typeof readSkills>[1],
): Promise<MovePlan> {
  const old = await readSkills(db, options);
  const attached = await db
    .selectFrom('skills_v1_user_attachments')
    .select(['owner_user_id', 'agent_id', 'skill_id'])
    .execute();
  return { ...connectorsFromSkills(agents, { ...old, attached }), ...moveSkills(agents, old) };
}

export async function planSkills(
  db: Kysely<SkillsDatabase>,
  agents: readonly MovingAgent[],
): Promise<SkillPlan> {
  return moveSkills(agents, await readSkills(db));
}

/** A plan by its ids: nothing of what a skill says. */
export type MovePreview = ConnectorPlan & {
  renames: Array<Pick<Rename, 'ownerUserId' | 'skillId' | 'newSkillId'>>;
  /** `hadAlready`: its person has that skill, so no new one is made. */
  drafts: Array<Pick<DraftMove, 'ownerUserId' | 'agentId' | 'skillId' | 'newSkillId'> & { hadAlready: boolean }>;
  skipped: Skip[];
  /** Drafts the safety check had stopped. The move leaves them where they are. */
  stopped: number;
};

/**
 * What the move would do if it began now, worked out by its own code. It only
 * reads, and works on a database that no release with this move has started on.
 */
export async function previewMoveToShared(
  database: Kysely<unknown>,
  agents: readonly MovingAgent[],
): Promise<MovePreview> {
  const db = database as Kysely<SkillsDatabase>;
  const { rows } = await sql<{ there: boolean }>`
    SELECT EXISTS (
      SELECT FROM pg_attribute
      WHERE attrelid = 'skills_v1_user_skills'::regclass AND attname = 'renamed_from' AND NOT attisdropped
    ) AS there
  `.execute(db);
  const plan = await planMove(db, agents, { knowsRenames: rows[0]?.there === true });
  const stopped = await db
    .selectFrom('skills_v1_authored')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('status', '=', 'quarantined')
    .executeTakeFirstOrThrow();
  return {
    connectors: plan.connectors,
    leftOut: plan.leftOut,
    renames: plan.renames.map(({ ownerUserId, skillId, newSkillId }) => ({ ownerUserId, skillId, newSkillId })),
    drafts: plan.drafts.map(({ ownerUserId, agentId, skillId, newSkillId, becomes }) => ({
      ownerUserId,
      agentId,
      skillId,
      newSkillId,
      hadAlready: 'twin' in becomes,
    })),
    skipped: plan.skipped,
    stopped: Number(stopped.n),
  };
}

type OldSkills = Awaited<ReturnType<typeof readSkills>>;

/** `knowsRenames` is false only before the release that brings the move, which is the first to rename any. */
async function readSkills(db: Kysely<SkillsDatabase>, { knowsRenames = true } = {}) {
  const text = ['skill_id', 'manifest_yaml', 'bundle_tree_sha', bodyDigest] as const;
  return {
    company: await db
      .selectFrom('skills_v1_skills')
      .select([...text, 'default_attached'])
      .orderBy('skill_id')
      .execute(),
    personal: await db
      .selectFrom('skills_v1_user_skills')
      .select([...text, 'owner_user_id', 'default_attached'])
      .$if(knowsRenames, (q) => q.select('renamed_from'))
      .orderBy('skill_id')
      .execute(),
    // The oldest first: when two have the same name, that one keeps it.
    drafts: await db
      .selectFrom('skills_v1_authored')
      .select([...text, 'owner_user_id', 'agent_id'])
      .where('status', '=', 'active')
      .orderBy('created_at')
      .orderBy('agent_id')
      .orderBy('skill_id')
      .execute(),
  };
}

// ---------------------------------------------------------------------------
// Connectors
// ---------------------------------------------------------------------------

/**
 * The connectors each agent had through its skills. On an agent others use, only
 * the company's skills count: a connector on the agent works for everyone there,
 * and one person's skill never did. What that leaves out is listed too.
 */
function connectorsFromSkills(
  agents: readonly MovingAgent[],
  old: OldSkills & { attached: Array<{ owner_user_id: string; agent_id: string; skill_id: string }> },
): ConnectorPlan {
  const company = new Map(old.company.map((s) => [s.skill_id, s]));
  const personal = groupBy(old.personal, (s) => s.owner_user_id);
  const drafts = groupBy(old.drafts, (d) => d.agent_id);
  const attached = groupBy(old.attached, (a) => a.agent_id);

  // Each manifest is read once, however many agents have the skill.
  const read = new Map<Content, string[] | undefined>();
  const connectorsOf = (skill: Content): string[] | undefined => {
    if (!read.has(skill)) {
      const parsed = parseSkillManifest(skill.manifest_yaml);
      read.set(skill, parsed.ok ? parsed.value.connectors : undefined);
    }
    return read.get(skill);
  };

  /**
   * What a turn for `person` had on this agent, or anyone's when null. The value
   * says whether only drafts name it.
   *
   * A turn used one skill per id: a draft first, then one attached to the agent,
   * then one on by default, and the person's before the company's. So the first
   * `use` of an id wins.
   */
  const had = (agent: MovingAgent, person: string | null): Map<string, boolean> => {
    const connectors = new Map<string, boolean>();
    const used = new Set<string>();
    const use = (id: string, skill: Content | undefined, isDraft = false): void => {
      if (skill === undefined || used.has(id)) return;
      used.add(id);
      for (const c of connectorsOf(skill) ?? []) connectors.set(c, isDraft && connectors.get(c) !== false);
    };
    const mine = new Map((personal.get(person ?? '') ?? []).map((s) => [s.skill_id, s]));
    for (const d of drafts.get(agent.agentId) ?? []) {
      if (d.owner_user_id === person && connectorsOf(d) !== undefined) use(d.skill_id, d, true);
    }
    const theirs = (attached.get(agent.agentId) ?? []).filter((a) => a.owner_user_id === person);
    for (const id of [...agent.skillIds, ...theirs.map((a) => a.skill_id)]) {
      use(id, mine.get(id) ?? company.get(id));
    }
    for (const s of [...mine.values(), ...company.values()]) if (s.default_attached) use(s.skill_id, s);
    return connectors;
  };

  const plan: ConnectorPlan = { connectors: [], leftOut: [] };
  for (const agent of agents) {
    const { agentId, ownerUserId } = agent;
    const everyoneHad = had(agent, null);
    const gets = agent.usedByOthers === false ? had(agent, ownerUserId) : everyoneHad;
    plan.connectors.push(
      ...byId(gets).map(([connectorId, onlyFromDraft]) => ({
        agentId,
        connectorId,
        onlyFromDraft,
        onlyForUserId: everyoneHad.has(connectorId) ? null : ownerUserId,
      })),
    );

    const people = [...(drafts.get(agentId) ?? []), ...(attached.get(agentId) ?? [])].map((r) => r.owner_user_id);
    const leftOut = new Map<string, ConnectorPlan['leftOut'][number]['reason']>();
    for (const person of new Set([...(ownerUserId === null ? [] : [ownerUserId]), ...people])) {
      const reason = person === ownerUserId ? 'others-use-agent' : 'another-person';
      for (const c of had(agent, person).keys()) if (!gets.has(c) && !leftOut.has(c)) leftOut.set(c, reason);
    }
    plan.leftOut.push(...byId(leftOut).map(([connectorId, reason]) => ({ agentId, connectorId, reason })));
  }
  return plan;
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group === undefined) groups.set(key(row), [row]);
    else group.push(row);
  }
  return groups;
}

const byId = <T>(map: Map<string, T>): Array<[string, T]> =>
  [...map].sort(([a], [b]) => (a < b ? -1 : 1));

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

/** One person's skills, or the company's, as they will be. */
interface Has {
  ids: Set<string>;
  titles: Set<string>;
  /** Without the ones nobody can read. */
  skills: Array<{ id: string; oldId: string; titleKey: string; content: Content }>;
}

function moveSkills(agents: readonly MovingAgent[], { company, personal, drafts }: OldSkills): SkillPlan {
  const plan: SkillPlan = { renames: [], drafts: [], skipped: [] };
  planRenames(plan, null, company);
  const agentNames = new Map(agents.map((a) => [a.agentId, cleanName(a.displayName)]));
  const skillsOf = groupBy(personal, (s) => s.owner_user_id);
  const draftsOf = groupBy(drafts, (d) => d.owner_user_id);
  for (const owner of new Set([...skillsOf.keys(), ...draftsOf.keys()])) {
    const has = planRenames(plan, owner, skillsOf.get(owner) ?? []);
    for (const draft of draftsOf.get(owner) ?? []) {
      planDraft(plan, draft, has, agentNames.get(draft.agent_id) ?? '');
    }
  }
  return plan;
}

function planRenames(
  plan: SkillPlan,
  ownerUserId: string | null,
  rows: ReadonlyArray<Content & { skill_id: string; renamed_from?: string | null }>,
): Has {
  const has: Has = { ids: new Set(rows.map((r) => r.skill_id)), titles: new Set(), skills: [] };
  for (const row of rows) {
    const skillId = row.skill_id;
    const parsed = parseSkillManifest(row.manifest_yaml);
    if (!parsed.ok) {
      if (!isUsableId(skillId)) plan.skipped.push({ ownerUserId, skillId, code: parsed.code });
      continue;
    }
    const title = titleOf({ ...parsed.value, id: skillId });
    if (isUsableId(skillId)) {
      add(has, { id: skillId, oldId: row.renamed_from ?? skillId, titleKey: titleKey(title), content: row });
      continue;
    }
    const newSkillId = skillIdFromTitle(title, has.ids);
    const newManifestYaml = renameSkillManifest(row.manifest_yaml, newSkillId, title);
    plan.renames.push({ ownerUserId, skillId, newSkillId, manifestYaml: row.manifest_yaml, newManifestYaml });
    add(has, {
      id: newSkillId,
      oldId: skillId,
      titleKey: titleKey(title),
      content: { ...row, manifest_yaml: newManifestYaml },
    });
  }
  return has;
}

function add(has: Has, skill: Has['skills'][number]): void {
  has.ids.add(skill.id);
  has.titles.add(skill.titleKey);
  has.skills.push(skill);
}

function planDraft(plan: SkillPlan, draft: OldSkills['drafts'][number], has: Has, agentName: string): void {
  const { owner_user_id: ownerUserId, agent_id: agentId, skill_id: skillId } = draft;
  const parsed = parseSkillManifest(draft.manifest_yaml);
  if (!parsed.ok) {
    plan.skipped.push({ ownerUserId, agentId, skillId, code: parsed.code });
    return;
  }
  const step = { ownerUserId, agentId, skillId, content: draft };
  const ownTitle = titleOf(parsed.value);
  const key = titleKey(ownTitle);
  const sameName = has.skills.filter((s) => s.id === skillId || s.oldId === skillId || s.titleKey === key);
  const twin = sameName.find((s) => saysTheSame(s.content, draft));
  if (twin !== undefined) {
    plan.drafts.push({ ...step, newSkillId: twin.id, becomes: { twin: twin.content } });
    return;
  }

  const clash = sameName.length > 0 || has.ids.has(skillId);
  const title = clash ? freeTitle(ownTitle, agentName, (t) => has.titles.has(titleKey(t))) : ownTitle;
  const keepsId = isUsableId(skillId) && !has.ids.has(skillId);
  const newSkillId = keepsId ? skillId : skillIdFromTitle(title, has.ids);
  const manifestYaml =
    keepsId && !clash
      ? draft.manifest_yaml // in its own words, comments and all
      : renameSkillManifest(draft.manifest_yaml, newSkillId, title);
  add(has, {
    id: newSkillId,
    oldId: skillId,
    titleKey: titleKey(title),
    content: { ...draft, manifest_yaml: manifestYaml },
  });
  const { description } = parsed.value;
  const create = { title, manifest_yaml: manifestYaml, description, ...manifestColumns(parsed.value) };
  plan.drafts.push({ ...step, newSkillId, becomes: { create } });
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
  const { name: _name, title: _title, ...rest } = loadAsWritten(manifestYaml) as Record<string, unknown>;
  // Aliases stay aliases (no `noRefs`): this is untrusted text, and written out
  // in full a few nested ones are gigabytes.
  return dumpAsWritten(rest, { sortKeys: true });
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/**
 * Carry out a plan. Every write stands or falls alone, so one that fails keeps
 * nobody else's skill from moving. It is logged and counted, and the next run
 * plans it again from what is there by then. So does what is left when `signal`
 * is aborted.
 */
export async function applyMove(
  db: Kysely<SkillsDatabase>,
  logger: Logger,
  plan: SkillPlan,
  signal?: AbortSignal,
): Promise<{ skillsMoved: number; failed: number }> {
  let failed = 0;
  const attempt = async (ids: Record<string, string | null>, write: () => Promise<boolean>): Promise<boolean> => {
    if (signal?.aborted === true) return false;
    try {
      if (!(await write())) throw changedSincePlanned();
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

const changedSincePlanned = (): PluginError =>
  new PluginError({
    code: 'changed-since-planned',
    plugin: '@ax/skills',
    message: 'the skill changed after the move was planned',
  });

/** False when the skill isn't the one that was planned for. */
async function applyRename(db: Kysely<SkillsDatabase>, rename: Rename): Promise<boolean> {
  const { ownerUserId, skillId, newSkillId, manifestYaml, newManifestYaml } = rename;
  return db.transaction().execute(async (tx) => {
    if (ownerUserId === null) {
      await lockCompanysSkills(tx);
      const { numUpdatedRows } = await tx
        .updateTable('skills_v1_skills')
        .set({
          skill_id: newSkillId,
          manifest_yaml: newManifestYaml,
          // The author's own copy keeps its id here. Without one of its own, this said that it is the same as this row's.
          author_skill_id: sql<string | null>`CASE WHEN author_user_id IS NULL THEN author_skill_id ELSE COALESCE(author_skill_id, skill_id) END`,
        })
        .where('skill_id', '=', skillId)
        .where('manifest_yaml', '=', manifestYaml)
        .executeTakeFirst();
      return numUpdatedRows === 1n;
    }
    await lockPersonsSkills(tx, ownerUserId);
    const { numUpdatedRows } = await tx
      .updateTable('skills_v1_user_skills')
      .set({ skill_id: newSkillId, manifest_yaml: newManifestYaml, renamed_from: skillId })
      .where('owner_user_id', '=', ownerUserId)
      .where('skill_id', '=', skillId)
      .where('manifest_yaml', '=', manifestYaml)
      .executeTakeFirst();
    if (numUpdatedRows !== 1n) return false;
    // What goes by the id of their own copy: what they asked to share, and the company's copy of it.
    await tx
      .updateTable('skills_v1_share_requests')
      .set({ skill_id: newSkillId })
      .where('author_user_id', '=', ownerUserId)
      .where('skill_id', '=', skillId)
      .execute();
    await lockCompanysSkills(tx);
    await tx
      .updateTable('skills_v1_skills')
      .set({ author_skill_id: newSkillId })
      .where('author_user_id', '=', ownerUserId)
      .where(sql<string>`COALESCE(author_skill_id, skill_id)`, '=', skillId)
      .execute();
    return true;
  });
}

/**
 * Mark a draft, and in the same statement make the skill it becomes. False when
 * the draft, or its twin, isn't the one that was planned for, or when its person
 * has another skill with that title by now.
 */
async function applyDraft(db: Kysely<SkillsDatabase>, draft: DraftMove): Promise<boolean> {
  const { ownerUserId, agentId, skillId, newSkillId, becomes, content } = draft;
  const mark = sql`
    UPDATE skills_v1_authored SET status = 'adopted'
    WHERE owner_user_id = ${ownerUserId} AND agent_id = ${agentId} AND skill_id = ${skillId}
      AND status = 'active' AND ${stillSays(content)}
  `;
  // The new skill points at the draft's stored files. They were its person's all
  // along, so their storage stays as it is.
  const write =
    'create' in becomes
      ? sql`
          WITH draft AS (${mark} RETURNING body_md, bundle_tree_sha, created_at, updated_at)
          INSERT INTO skills_v1_user_skills (
            owner_user_id, skill_id, manifest_yaml, description, version, source_url,
            default_attached, renamed_from, body_md, bundle_tree_sha, created_at, updated_at
          )
          SELECT
            ${ownerUserId}, ${newSkillId}, ${becomes.create.manifest_yaml}, ${becomes.create.description},
            ${becomes.create.version}::integer, ${becomes.create.source_url}, false,
            ${newSkillId === skillId ? null : skillId},
            body_md, bundle_tree_sha, created_at, updated_at
          FROM draft
        `
      : sql`
          ${mark} AND EXISTS (
            SELECT FROM skills_v1_user_skills
            WHERE owner_user_id = ${ownerUserId} AND skill_id = ${newSkillId} AND ${stillSays(becomes.twin)}
          )
        `;
  return db.transaction().execute(async (tx) => {
    await lockPersonsSkills(tx, ownerUserId);
    if ('create' in becomes && findByTitle(await readPersonsSkills(tx, ownerUserId), becomes.create.title) !== undefined) {
      return false;
    }
    const { numAffectedRows } = await write.execute(tx);
    return numAffectedRows === 1n;
  });
}

const stillSays = (c: Content) => sql`(
  manifest_yaml = ${c.manifest_yaml}
  AND ${bodyDigest.expression} = ${c.body_digest}
  AND bundle_tree_sha IS NOT DISTINCT FROM ${c.bundle_tree_sha}
)`;
