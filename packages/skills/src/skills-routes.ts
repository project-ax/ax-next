import { faultLogFields, makeAgentContext, type AgentContext, type HookBus } from '@ax/core';
import { editSkillManifest, isUsableTitle } from '@ax/skills-parser';
import { z } from 'zod';
import {
  parseRequestBody,
  requireAuthenticated,
  type RouteRequest,
  type RouteResponse,
} from './_routes-shared.js';
import { cleanName } from './author-names.js';
import { parseSkillManifest } from './manifest.js';
import type { AuthorNames, StoredSkill, TurnListEntry } from './turn-list.js';
import type {
  SkillDetail,
  SkillItem,
  SkillPageData,
  SkillsPageData,
  SkillsScanInput,
  SkillsScanOutput,
} from './types.js';
import { findTitle, type UserSkillsStore } from './user-store.js';

// ---------------------------------------------------------------------------
// The routes behind the Skills page, for anyone signed in.
//
//   GET    /api/skills       every skill your agents have
//   GET    /api/skills/:id   one of them, with its steps
//   PUT    /api/skills/:id   change one of your own
//   DELETE /api/skills/:id   delete one of your own, and the company's copy if you shared it
//
// The list is the one `skills:for-turn` gives the person, so an id that isn't on
// it is a 404: someone else's private skill looks like one that doesn't exist.
// ---------------------------------------------------------------------------

const PLUGIN_NAME = '@ax/skills';

/** What `buildTurnList` made for one person, and what it made it from. */
export interface PersonSkills {
  entries: TurnListEntry[];
  personal: readonly StoredSkill[];
  company: readonly StoredSkill[];
  names: AuthorNames;
}

export interface SkillsRouteDeps {
  bus: HookBus;
  /** Whether people may teach skills here. Off means no edits either. */
  canTeach: boolean;
  /** The skills this person's agents have, the way `skills:for-turn` works them out. */
  skillsOf(ctx: AgentContext, userId: string): Promise<PersonSkills>;
  /** Null when it was deleted a moment ago. */
  readSkill(entry: TurnListEntry, userId: string): Promise<SkillDetail | null>;
  userStore: UserSkillsStore;
}

const DESCRIPTION_MAX = 240;
/** As long as the steps an agent may write (`skill.propose`). */
const STEPS_MAX = 512 * 1024;
/**
 * Room for the longest steps in any script: no character takes more than three
 * bytes for each unit of `length`, and JSON writes a quote or a new line in two.
 * The rest is for the title, the description and the keys. The web server turns
 * away anything longer before we see it.
 */
const BODY_MAX_BYTES = 3 * STEPS_MAX + 4096;

const saveBodySchema = z
  .object({
    title: z.string(),
    description: z.string(),
    steps: z.string(),
    revision: z.string(),
    anyway: z.boolean().optional(),
  })
  .strict();

const OTHER_CONCERN = 'It could make your agent do something you didn’t mean.';
/** What a hit means, in words for the person. The scanner's own reason is never shown. */
const CONCERNS: ReadonlyMap<string | undefined, string> = new Map([
  ['instruction-override', 'It seems to tell your agent to ignore its rules.'],
  ['credential-exfiltration', 'It seems to send a password or key somewhere.'],
  ['obfuscation', 'Part of it is hidden or scrambled.'],
  ['llm', OTHER_CONCERN],
]);

type Handler = (req: RouteRequest, res: RouteResponse) => Promise<void>;

export function createSkillsHandlers(deps: SkillsRouteDeps): { list: Handler; get: Handler; save: Handler; destroy: Handler } {
  const { bus, userStore } = deps;

  /** Who is asking, or null once a 401 has been sent. */
  async function signedIn(req: RouteRequest, res: RouteResponse): Promise<{ ctx: AgentContext; userId: string } | null> {
    const ctx = (userId: string) => makeAgentContext({ sessionId: 'skills', agentId: PLUGIN_NAME, userId });
    const user = await requireAuthenticated(bus, ctx('system'), req, res);
    return user === null ? null : { ctx: ctx(user.id), userId: user.id };
  }

  async function find(ctx: AgentContext, userId: string, id: string | undefined) {
    const skills = await deps.skillsOf(ctx, userId);
    return { skills, entry: skills.entries.find((e) => e.skill.id === id) };
  }

  /** The names of the connectors this person has. None is not an error: a skill reads fine without them. */
  async function connectorNames(ctx: AgentContext, userId: string): Promise<ReadonlyMap<string, string>> {
    if (!bus.hasService('connectors:list')) return new Map();
    try {
      const { connectors } = await bus.call<{ userId: string }, { connectors: { id: string; name: string }[] }>(
        'connectors:list',
        ctx,
        { userId },
      );
      return new Map(connectors.map((c) => [c.id, cleanName(c.name)]));
    } catch (err) {
      ctx.logger.warn('skills_connector_names_failed', { ...faultLogFields(err) });
      return new Map();
    }
  }

  /** What the scanner found, or null. One that is missing or down finds nothing, as in `skills:propose`. */
  async function scan(ctx: AgentContext, input: SkillsScanInput): Promise<{ category: string | undefined } | null> {
    if (!bus.hasService('skills:scan')) return null;
    try {
      const { verdict, category } = await bus.call<SkillsScanInput, SkillsScanOutput>('skills:scan', ctx, input);
      return verdict === 'hit' ? { category } : null;
    } catch (err) {
      ctx.logger.warn('skills_scan_failed', { skillId: input.skillId, ...faultLogFields(err) });
      return null;
    }
  }

  return {
    async list(req, res) {
      const who = await signedIn(req, res);
      if (who === null) return;
      const [skills, connectors] = await Promise.all([
        deps.skillsOf(who.ctx, who.userId),
        connectorNames(who.ctx, who.userId),
      ]);
      const body: SkillsPageData = {
        canTeach: deps.canTeach,
        skills: skills.entries.map((entry) => toItem(entry, who.userId, skills, connectors)),
      };
      res.status(200).json(body);
    },

    async get(req, res) {
      const who = await signedIn(req, res);
      if (who === null) return;
      const { skills, entry } = await find(who.ctx, who.userId, req.params['id']);
      const detail = entry === undefined ? null : await deps.readSkill(entry, who.userId);
      if (entry === undefined || detail === null) return notFound(res);
      const body: SkillPageData = {
        ...toItem(entry, who.userId, skills, await connectorNames(who.ctx, who.userId)),
        steps: detail.bodyMd,
        // Read before the steps were. If the skill changed in between, a save from
        // this page is refused rather than put on top of text nobody saw.
        revision: entry.skill.revision,
        canTeach: deps.canTeach,
      };
      res.status(200).json(body);
    },

    async save(req, res) {
      const who = await signedIn(req, res);
      if (who === null) return;
      const { skills, entry } = await find(who.ctx, who.userId, req.params['id']);
      if (entry === undefined) return notFound(res);
      if (!deps.canTeach || entry.skill.from !== 'person') return forbidden(res);

      const raw = parseRequestBody(req.body, BODY_MAX_BYTES);
      if (!raw.ok) return refuse(res, raw.status, raw.message, 'We couldn’t read that. Please try again.');
      const input = saveBodySchema.safeParse(raw.value);
      if (!input.success) return refuse(res, 400, 'invalid-payload', 'We couldn’t read that. Please try again.');

      // Text that wasn't touched stays as it is stored, down to its spaces.
      const title = input.data.title === entry.skill.title ? entry.skill.title : input.data.title.trim();
      const description =
        input.data.description === entry.skill.description ? entry.skill.description : input.data.description.trim();
      const { steps, revision } = input.data;
      if (!isUsableTitle(title)) return refuse(res, 400, 'invalid-title', 'Give it a name of up to 60 characters, on one line.');
      if (!isUsableText(description, DESCRIPTION_MAX)) {
        return refuse(res, 400, 'invalid-description', 'Say what it’s for, in up to 240 characters.');
      }
      if (!isUsableText(steps, STEPS_MAX)) {
        return refuse(res, 400, 'invalid-steps', 'Write how it’s done, in up to 500,000 characters.');
      }

      const { storedId } = entry;
      const stored = skills.personal.find((s) => s.id === storedId);
      const detail = await deps.readSkill(entry, who.userId);
      if (stored === undefined || detail === null) return notFound(res);
      if (revision !== entry.skill.revision) return changed(res);
      const taken = title === stored.title ? undefined : findTitle(skills.personal, title, storedId);
      if (taken !== undefined) return titleTaken(res, taken);

      const manifestYaml = editSkillManifest(detail.manifestYaml, {
        // A title worked out from the id isn't in the manifest, and needn't be.
        ...(title === entry.skill.title ? {} : { title }),
        ...(description === entry.skill.description ? {} : { description }),
      });
      if (!parseSkillManifest(manifestYaml).ok) {
        return refuse(res, 400, 'invalid-payload', 'We couldn’t save this. Please try again.');
      }
      // A warning, not a wall: the scanner flags ordinary steps too, and this is
      // the person's own skill, which only their own agents use.
      const hit = await scan(who.ctx, { skillId: storedId, manifestYaml, bodyMd: steps, files: detail.files });
      if (hit !== null && input.data.anyway !== true) {
        return refuse(res, 422, 'unsafe', `Check this before you save. ${CONCERNS.get(hit.category) ?? OTHER_CONCERN}`);
      }

      // Looks again, now with the skill locked: the scan can take seconds.
      const result = await userStore.edit({
        ownerUserId: who.userId,
        skillId: storedId,
        contentKey: stored.contentKey,
        title,
        description,
        manifestYaml,
        bodyMd: steps,
      });
      if (result.status === 'gone') return notFound(res);
      if (result.status === 'changed') return changed(res);
      if (result.status === 'taken') return titleTaken(res, result.title);
      if (hit !== null) {
        // Only a category we know: anything else is text from another plugin.
        const category = CONCERNS.has(hit.category) ? hit.category : 'other';
        who.ctx.logger.warn('skills_saved_after_warning', { skillId: storedId, category });
      }
      res.status(204).end();
    },

    async destroy(req, res) {
      const who = await signedIn(req, res);
      if (who === null) return;
      const { entry } = await find(who.ctx, who.userId, req.params['id']);
      if (entry === undefined) return notFound(res);
      if (entry.skill.from !== 'person') return forbidden(res);
      await userStore.deleteWithShared(who.userId, entry.storedId);
      res.status(204).end();
    },
  };
}

function toItem(
  { skill, storedId }: TurnListEntry,
  userId: string,
  { company, names }: PersonSkills,
  connectors: ReadonlyMap<string, string>,
): SkillItem {
  const mine = skill.from === 'person';
  const shared = !mine || company.some((s) => s.id === storedId && s.authorUserId === userId);
  return {
    id: skill.id,
    title: skill.title,
    description: skill.description,
    mine,
    author: (skill.authorUserId !== undefined ? names.get(skill.authorUserId) : null) ?? null,
    sharing: shared ? 'shared' : 'private',
    worksWith: [...new Set(skill.connectors)].flatMap((id) => {
      const name = connectors.get(id);
      return name ? [{ id, name }] : [];
    }),
  };
}

/** Some text, not too much of it, and no NUL, which Postgres can't store. */
function isUsableText(text: string, max: number): boolean {
  return text.trim() !== '' && text.length <= max && !text.includes('\0');
}

function notFound(res: RouteResponse): void {
  res.status(404).json({ error: 'not-found' });
}

function forbidden(res: RouteResponse): void {
  res.status(403).json({ error: 'forbidden' });
}

/** `error` is what the person reads, `code` what the page acts on. */
function refuse(res: RouteResponse, status: number, code: string, error: string): void {
  res.status(status).json({ error, code });
}

function titleTaken(res: RouteResponse, title: string): void {
  refuse(res, 409, 'title-taken', `You already have a skill called “${title}”.`);
}

function changed(res: RouteResponse): void {
  refuse(res, 409, 'changed', 'This skill changed after you opened it. Copy what you wrote, then open it again.');
}

export async function registerSkillsRoutes(
  bus: HookBus,
  initCtx: AgentContext,
  deps: Omit<SkillsRouteDeps, 'bus'>,
): Promise<Array<() => void>> {
  const handlers = createSkillsHandlers({ bus, ...deps });
  const routes = [
    { method: 'GET', path: '/api/skills', handler: handlers.list },
    { method: 'GET', path: '/api/skills/:id', handler: handlers.get },
    { method: 'PUT', path: '/api/skills/:id', handler: handlers.save, maxBodyBytes: BODY_MAX_BYTES },
    { method: 'DELETE', path: '/api/skills/:id', handler: handlers.destroy },
  ];
  const unregisters: Array<() => void> = [];
  try {
    for (const route of routes) {
      const { unregister } = await bus.call<unknown, { unregister: () => void }>('http:register-route', initCtx, route);
      unregisters.push(unregister);
    }
  } catch (err) {
    // The caller never gets the ones already registered, so take them back here.
    for (const unregister of unregisters.reverse()) {
      try {
        unregister();
      } catch {
        // best effort
      }
    }
    throw err;
  }
  return unregisters;
}
