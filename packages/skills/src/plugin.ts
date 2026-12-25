import {
  BLOB_COLLECT_REFS_HOOK,
  answerBlobCollectRefs,
  makeAgentContext,
  PluginError,
  type AgentContext,
  type HookBus,
  type Plugin,
} from '@ax/core';
import { buildSkillMd, renameSkillManifest, titleOf } from '@ax/skills-parser';
import type { Kysely } from 'kysely';
import { collectBundleRefs } from './blob-refs-store.js';
import { createBlobBundleStore } from './blob-bundle-store.js';
import { validateBundleFiles } from './bundle-files.js';
import { parseSkillManifest } from './manifest.js';
import { runSkillsMigration, type SkillsDatabase } from './migrations.js';
import { migrateSkillCapabilitiesToConnectors } from './cap-migration.js';
import { createSkillsStore } from './store.js';
import { createUserSkillsStore } from './user-store.js';
import { createApprovedCapsStore, type ApprovedCapSubject } from './approved-caps-store.js';
import { createAgentPurgeStore } from './agent-purge-store.js';
import { createOffersStore } from './offers-store.js';
import { createOffers } from './offers.js';
import { createShareStore } from './share-requests-store.js';
import { createSharing } from './sharing.js';
import { createAuthorLookup } from './author-names.js';
import { buildTurnList, type PersonSkills, type TurnListEntry } from './turn-list.js';
import { applyMove, planMove, planSkills } from './move-to-shared.js';
import { registerAdminSkillsRoutes } from './admin-routes.js';
import { registerSkillsRoutes } from './skills-routes.js';
import {
  SkillsDeleteOutputSchema,
  SkillsGetOutputSchema,
  SkillsForTurnOutputSchema,
  SkillsOpenOutputSchema,
  SkillsListOutputSchema,
  SkillsUpsertOutputSchema,
  SkillsApprovedCapsListOutputSchema,
  SkillsApprovedCapsRevokeOutputSchema,
  SkillsProposeOutputSchema,
  SkillsOffersOutputSchema,
  SkillsAnswerOfferOutputSchema,
  SkillsShareOutputSchema,
  SkillsStopSharingOutputSchema,
  SkillsShareRequestsOutputSchema,
  SkillsAnswerShareOutputSchema,
  SkillsMoveToSharedOutputSchema,
} from './types.js';
import type {
  SkillsDeleteInput,
  SkillsDeleteOutput,
  SkillsGetInput,
  SkillsGetOutput,
  SkillsForTurnInput,
  SkillsForTurnOutput,
  SkillsOpenInput,
  SkillsOpenOutput,
  SkillsListInput,
  SkillsListOutput,
  SkillsUpsertInput,
  SkillsUpsertOutput,
  SkillsApprovedCapsListInput,
  SkillsApprovedCapsListOutput,
  SkillsApprovedCapsRevokeInput,
  SkillsApprovedCapsRevokeOutput,
  SkillsProposeInput,
  SkillsProposeOutput,
  SkillsOffersInput,
  SkillsOffersOutput,
  SkillsAnswerOfferInput,
  SkillsAnswerOfferOutput,
  SkillsShareInput,
  SkillsShareOutput,
  SkillsStopSharingInput,
  SkillsStopSharingOutput,
  SkillsShareRequestsInput,
  SkillsShareRequestsOutput,
  SkillsAnswerShareInput,
  SkillsAnswerShareOutput,
  SkillDetail,
  SkillsMoveToSharedInput,
  SkillsMoveToSharedOutput,
} from './types.js';

const PLUGIN_NAME = '@ax/skills';

/** The person a call is for. A caller that names nobody gets an error, never everybody's or somebody else's. */
function requireOwner(ownerUserId: string | undefined): string {
  if (!ownerUserId) {
    throw new PluginError({
      code: 'missing-owner',
      plugin: PLUGIN_NAME,
      message: 'this call has to say whose skills it is about',
    });
  }
  return ownerUserId;
}

/**
 * A caller that doesn't say who is asking, or whether they are an outsider, gets
 * an error rather than a guess: guessing wrong hands out private skills.
 */
function requireViewer(input: SkillsForTurnInput): SkillsForTurnInput {
  if (typeof input.userId !== 'string' || typeof input.outsider !== 'boolean') {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'userId (string) and outsider (boolean) are required',
    });
  }
  return { userId: input.userId, outsider: input.outsider };
}

// ---------------------------------------------------------------------------
// resolveApprovedCapSubject — TASK-93. The approved-caps wall attributes a grant
// to exactly one of {skill, connector}. The wire input carries both as optional
// fields; enforce exactly-one here so neither a caller nor the store can persist
// an ambiguous (both-set) or unattributed (neither-set) grant. An empty-string
// id counts as absent (it's the store's reserved sentinel for "no subject").
// ---------------------------------------------------------------------------
function resolveApprovedCapSubject(input: {
  skillId?: string;
  connectorId?: string;
}): ApprovedCapSubject {
  const hasSkill = !!input.skillId;
  const hasConnector = !!input.connectorId;
  if (hasSkill === hasConnector) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message:
        'approved-caps: exactly one of skillId or connectorId is required (a grant is attributed to one subject)',
    });
  }
  return hasConnector ? { connectorId: input.connectorId! } : { skillId: input.skillId! };
}

// ---------------------------------------------------------------------------
// @ax/skills plugin
//
// Registers the `skills:*` service hooks and two sets of HTTP routes:
// /api/skill* (a person's own, with offers and sharing) and /admin/skills* (the
// company's).
//
// Manifest decisions:
//   - `calls: ['database:get-instance', 'http:register-route', 'auth:require-user']`
//     are the hard deps. We call no `agents:*` hook: @ax/agents calls
//     `skills:move-to-shared`, so an edge back would be a call cycle that boot
//     rejects.
// ---------------------------------------------------------------------------

// TASK-100 — the skill credential-purge helper was removed: a skill manifest no
// longer declares credential slots (its reach is the connectors it references),
// so a skill upsert/delete never owns `skill:<id>:<slot>` credential rows to
// purge. A connector's credential lifecycle is owned by @ax/connectors /
// @ax/credentials, not the skill store.

export interface SkillsPluginConfig {
  /** Whether people may teach and edit skills themselves. Off unless set. */
  allowUserInstalledSkills?: boolean;
}

export function createSkillsPlugin(config: SkillsPluginConfig = {}): Plugin {
  let db: Kysely<SkillsDatabase> | undefined;
  let _busRef: HookBus | undefined;
  const routeUnregisters: Array<() => void> = [];
  const canTeach = config.allowUserInstalledSkills === true;

  return {
    manifest: {
      name: PLUGIN_NAME,
      version: '0.0.0',
      registers: [
        'skills:list',
        'skills:get',
        'skills:upsert',
        'skills:delete',
        'skills:for-turn',
        'skills:open',
        'skills:approved-caps-list',
        'skills:approved-caps-revoke',
        // An agent offers a skill; its person reads it and says yes or no.
        'skills:propose',
        'skills:offers',
        'skills:answer-offer',
        // A person shares a skill with everyone, and an admin says yes or no. Host-only.
        'skills:share',
        'skills:stop-sharing',
        'skills:share-requests',
        'skills:answer-share',
        // The one-time move to shared skills. Host-only.
        'skills:move-to-shared',
      ],
      calls: [
        'database:get-instance',
        'http:register-route',
        'auth:require-user',
        // out-of-git Part D2: skill bundle EXTRA files are stored as one
        // content-addressed object in the shared blob store (retires the
        // TASK-40 git-tree backing). Hard deps → init-ordering edges so the
        // blob backend (@ax/blob-store-fs|s3) is up before we read/write a
        // bundle. A skill that is only its SKILL.md needs neither.
        'blob:put',
        'blob:get',
      ],
      optionalCalls: [
        {
          hook: 'auth:get-user',
          degradation:
            "a company skill that shares a name with one of yours reads '(company)' instead of its author's name, and an author who is gone is still listed as one",
        },
        {
          hook: 'connectors:list',
          degradation: "the Skills page doesn't say which connectors a skill works with",
        },
      ],
      // TASK-718 — `@ax/agents` fires `agents:deleted` after the agent row is
      // gone. The five agent-keyed tables have no FK to it, so this plugin
      // deletes its own rows keyed on the agent.
      // TASK-776 — six of our tables store a blob sha (`bundle_tree_sha`), so we
      // are a `blob:collect-refs` holder. If we did not answer, a sweep would read
      // the silence as "no one holds these bundles".
      subscribes: ['agents:deleted', BLOB_COLLECT_REFS_HOOK],
    },

    async init({ bus }) {
      _busRef = bus;
      const initCtx = makeAgentContext({
        sessionId: 'init',
        agentId: PLUGIN_NAME,
        userId: 'system',
      });

      const { db: shared } = await bus.call<unknown, { db: Kysely<unknown> }>(
        'database:get-instance',
        initCtx,
        {},
      );
      db = shared as Kysely<SkillsDatabase>;
      await runSkillsMigration(db);

      // Strip any stored skill's legacy `capabilities:` block so its manifest
      // parses. Creates no connectors (only admins define those); a skill that
      // relied on the block loses that reach, logged per row. Idempotent.
      // Best-effort: a failure logs + never wedges boot.
      try {
        await migrateSkillCapabilitiesToConnectors(db, initCtx);
      } catch (err) {
        initCtx.logger.warn('skill_cap_migration_failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      }

      // Construct the content-addressed bundle byte-store ONCE and inject the
      // SAME instance into every store so identical bytes dedup across scopes.
      // Now blob-backed (out-of-git Part D2): bundle EXTRA files are written as
      // one object via blob:put and read via blob:get — durability, dedup, and
      // GC all come from the shared blob store. The store-owned initCtx is the
      // correct ctx because blob:* is purely content-addressed (no ownership
      // scope), so it carries only the logger.
      const bundleStore = createBlobBundleStore(bus, initCtx);
      const store = createSkillsStore(db, bundleStore);
      const userStore = createUserSkillsStore(db, bundleStore);
      const approvedCapsStore = createApprovedCapsStore(db);
      const shares = createShareStore(db, bundleStore);
      // One for all, so that a name one of them hears is there for the others.
      const lookUpAuthors = createAuthorLookup(bus);

      bus.registerService<SkillsListInput, SkillsListOutput>(
        'skills:list',
        PLUGIN_NAME,
        async () => ({ skills: await store.list() }),
        { returns: SkillsListOutputSchema },
      );

      bus.registerService<SkillsGetInput, SkillsGetOutput>(
        'skills:get',
        PLUGIN_NAME,
        async (_ctx, { skillId }) => {
          const found = await store.get(skillId);
          if (!found) {
            throw new PluginError({
              code: 'skill-not-found',
              plugin: PLUGIN_NAME,
              message: `skill '${skillId}' does not exist`,
            });
          }
          return found;
        },
        { returns: SkillsGetOutputSchema },
      );

      bus.registerService<SkillsUpsertInput, SkillsUpsertOutput>(
        'skills:upsert',
        PLUGIN_NAME,
        async (_ctx, input) => {
          // A person's skill is written only by their yes to an offer, by their own
          // edit, by the one-time move (`move-to-shared.ts`) and by the start-up rewrite of
          // old frontmatter (`cap-migration.ts`). Whoever still asks for one here must
          // not get the company's.
          const { scope = 'global', ownerUserId } = input as { scope?: unknown; ownerUserId?: unknown };
          if (scope !== 'global' || ownerUserId !== undefined) {
            throw new PluginError({
              code: 'invalid-payload',
              plugin: PLUGIN_NAME,
              message: "skills:upsert writes the company's skills only",
            });
          }
          // Every write says which of the two it is, so that none goes over what somebody else wrote
          // meanwhile. `onlyIfNew` was the name of the first: whoever still sends it must not overwrite.
          const { asNew, onlyIfRevision, onlyIfNew } = input as { asNew?: unknown; onlyIfRevision?: unknown; onlyIfNew?: unknown };
          const saysOne = onlyIfRevision === undefined ? asNew === true : asNew === undefined && typeof onlyIfRevision === 'string';
          if (!saysOne || onlyIfNew !== undefined) {
            throw new PluginError({
              code: 'invalid-payload',
              plugin: PLUGIN_NAME,
              message: 'skills:upsert takes either asNew or onlyIfRevision',
            });
          }
          if (typeof input.manifestYaml !== 'string') {
            throw new PluginError({
              code: 'invalid-payload',
              plugin: PLUGIN_NAME,
              message: 'manifestYaml must be a string',
            });
          }
          if (typeof input.bodyMd !== 'string') {
            throw new PluginError({
              code: 'invalid-payload',
              plugin: PLUGIN_NAME,
              message: 'bodyMd must be a string',
            });
          }
          const parsed = parseSkillManifest(input.manifestYaml);
          if (!parsed.ok) {
            throw new PluginError({
              code: parsed.code,
              plugin: PLUGIN_NAME,
              message: parsed.message,
            });
          }
          // JIT Phase 1a — validate the optional bundle extra files (path
          // safety + veto list + caps) BEFORE any write, but ONLY when the
          // caller provided `files`. `undefined` means "leave the current file
          // set unchanged" (the admin routes send none when only the text
          // changed; treating that as an empty set would
          // silently wipe a multi-file bundle on a body edit — the §6D
          // data-loss bug). The validator throws a plain Error; re-wrap as a
          // PluginError so the host surfaces a typed code while preserving the
          // (test-asserted) message. This is the host-side gate; the wire
          // schema + both runner materializers re-validate independently
          // (validateMcpEntry defense-in-depth).
          const files = input.files;
          if (files !== undefined) {
            try {
              validateBundleFiles(files);
            } catch (err) {
              throw new PluginError({
                code: 'invalid-bundle-file',
                plugin: PLUGIN_NAME,
                message: err instanceof Error ? err.message : String(err),
              });
            }
          }
          const { id, description, version, sourceUrl } = parsed.value;
          const skill = {
            title: titleOf(parsed.value),
            description,
            version,
            // The column repeats the manifest, so one that says none clears it.
            sourceUrl: sourceUrl ?? null,
            manifestYaml: input.manifestYaml,
            bodyMd: input.bodyMd,
            // Left out means "as they are", and an empty list means "none".
            ...(files !== undefined ? { files } : {}),
            ...(input.defaultAttached !== undefined ? { defaultAttached: input.defaultAttached } : {}),
          };
          const refuse = (code: string, message: string) => new PluginError({ code, plugin: PLUGIN_NAME, message });
          const titleTaken = () => refuse('title-taken', 'the company has another skill with this title');
          if (input.asNew === true) {
            const added = await store.add(skill);
            if (added === null) throw titleTaken();
            return { skillId: added, created: true };
          }
          const done = await store.edit({ ...skill, id, revision: input.onlyIfRevision });
          if (done === 'gone') throw refuse('skill-not-found', `skill '${id}' does not exist`);
          if (done === 'changed') throw refuse('changed', 'the company has another version of this skill by now');
          if (done === 'title-taken') throw titleTaken();
          return { skillId: id, created: false };
        },
        { returns: SkillsUpsertOutputSchema },
      );

      bus.registerService<SkillsDeleteInput, SkillsDeleteOutput>(
        'skills:delete',
        PLUGIN_NAME,
        async (ctx, input) => {
          // As with `skills:upsert`: whoever means a person's must not get the company's.
          const { scope = 'global', ownerUserId } = input as { scope?: unknown; ownerUserId?: unknown };
          if (scope !== 'global' || ownerUserId !== undefined) {
            throw new PluginError({
              code: 'invalid-payload',
              plugin: PLUGIN_NAME,
              message: "skills:delete deletes the company's skills only",
            });
          }
          // Its author keeps it, as when they stop sharing it, unless auth says there is no such person any more.
          await shares.deleteCompanySkill(
            input.skillId,
            async (userId) => (await lookUpAuthors(ctx, new Set([userId]))).get(userId) === null,
          );
          return {};
        },
        { returns: SkillsDeleteOutputSchema },
      );

      // -----------------------------------------------------------------------
      // skills:for-turn / skills:open: the skills a turn has, and the text of
      // one of them. turn-list.ts has the rule.
      // -----------------------------------------------------------------------
      const loadForTurn = async ({ userId, outsider }: SkillsForTurnInput) => {
        const [personal, company] = await Promise.all([
          outsider ? [] : userStore.listForTurn(userId),
          store.listForTurn(),
        ]);
        return { personal, company };
      };

      /** The list itself, for a turn and for the Skills page, so the two can't disagree. */
      const listFor = async (ctx: AgentContext, viewer: SkillsForTurnInput): Promise<PersonSkills> => {
        const { personal, company } = await loadForTurn(viewer);
        const names = await lookUpAuthors(ctx, new Set(company.flatMap((s) => s.authorUserId ?? [])));
        return { entries: buildTurnList(personal, company, viewer, names), personal, company, names };
      };

      bus.registerService<SkillsForTurnInput, SkillsForTurnOutput>(
        'skills:for-turn',
        PLUGIN_NAME,
        async (ctx, input) => {
          const { entries } = await listFor(ctx, requireViewer(input));
          return { skills: entries.map((e) => e.skill) };
        },
        { returns: SkillsForTurnOutputSchema },
      );

      bus.registerService<SkillsOpenInput, SkillsOpenOutput>(
        'skills:open',
        PLUGIN_NAME,
        async (_ctx, input) => {
          const viewer = requireViewer(input);
          const { personal, company } = await loadForTurn(viewer);
          // Names only label titles, so there is nobody to look up here.
          const entry = buildTurnList(personal, company, viewer, new Map()).find(
            (e) => e.skill.id === input.id,
          );
          const detail = entry === undefined ? null : await readSkill(entry, viewer.userId);
          if (entry === undefined || detail === null) {
            // The same words whether it is someone else's or doesn't exist.
            throw new PluginError({
              code: 'not-found',
              plugin: PLUGIN_NAME,
              message: 'no such skill on this list',
            });
          }
          return {
            id: entry.skill.id,
            files: [
              {
                path: 'SKILL.md',
                contents: buildSkillMd(
                  renameSkillManifest(detail.manifestYaml, entry.skill.id),
                  detail.bodyMd,
                ),
              },
              ...detail.files,
            ],
          };
        },
        { returns: SkillsOpenOutputSchema },
      );

      /** Null when it was deleted a moment ago. Any other trouble is an error, never "not found". */
      async function readSkill(entry: TurnListEntry, userId: string): Promise<SkillDetail | null> {
        try {
          return entry.skill.from === 'person'
            ? await userStore.get(userId, entry.storedId)
            : await store.get(entry.storedId);
        } catch (err) {
          throw new PluginError({
            code: 'skill-unavailable',
            plugin: PLUGIN_NAME,
            message: 'the skill could not be read',
            cause: err,
          });
        }
      }

      bus.registerService<SkillsApprovedCapsListInput, SkillsApprovedCapsListOutput>(
        'skills:approved-caps-list',
        PLUGIN_NAME,
        async (_ctx, input) => {
          // TASK-93: the grant subject is exactly one of {skill, connector}.
          const subject = resolveApprovedCapSubject(input);
          return {
            capabilities: await approvedCapsStore.list({
              ownerUserId: input.ownerUserId,
              agentId: input.agentId,
              ...subject,
            }),
          };
        },
        { returns: SkillsApprovedCapsListOutputSchema },
      );
      bus.registerService<SkillsApprovedCapsRevokeInput, SkillsApprovedCapsRevokeOutput>(
        'skills:approved-caps-revoke',
        PLUGIN_NAME,
        async (_ctx, input) => {
          const subject = resolveApprovedCapSubject(input);
          return approvedCapsStore.clear({
            ownerUserId: input.ownerUserId,
            agentId: input.agentId,
            kind: input.kind,
            value: input.value,
            ...subject,
          });
        },
        { returns: SkillsApprovedCapsRevokeOutputSchema },
      );

      // -----------------------------------------------------------------------
      // skills:propose / skills:offers / skills:answer-offer: an agent offers a
      // skill, and only its person's yes saves it. offers.ts has the rules.
      // -----------------------------------------------------------------------
      const offers = createOffers({
        bus,
        canTeach,
        offers: createOffersStore(db),
        userStore,
        bundleStore,
        turnList: async (userId) => {
          const viewer = { userId, outsider: false };
          const { personal, company } = await loadForTurn(viewer);
          return buildTurnList(personal, company, viewer, new Map());
        },
        companySkills: store.listForTurn,
      });
      bus.registerService<SkillsProposeInput, SkillsProposeOutput>(
        'skills:propose',
        PLUGIN_NAME,
        (ctx, input) => offers.propose(ctx, input),
        { returns: SkillsProposeOutputSchema },
      );
      bus.registerService<SkillsOffersInput, SkillsOffersOutput>(
        'skills:offers',
        PLUGIN_NAME,
        async (_ctx, input) => ({ offers: await offers.list(requireOwner(input.ownerUserId)) }),
        { returns: SkillsOffersOutputSchema },
      );
      bus.registerService<SkillsAnswerOfferInput, SkillsAnswerOfferOutput>(
        'skills:answer-offer',
        PLUGIN_NAME,
        (ctx, input) => offers.answer(ctx, { ...input, ownerUserId: requireOwner(input.ownerUserId) }),
        { returns: SkillsAnswerOfferOutputSchema },
      );

      // -----------------------------------------------------------------------
      // skills:share / skills:stop-sharing / skills:share-requests /
      // skills:answer-share: one person's skill for everyone. sharing.ts has the
      // rules.
      // -----------------------------------------------------------------------
      const sharing = createSharing({
        bus,
        lookUpAuthors,
        canTeach,
        shares,
        companyStore: store,
        bundleStore,
        skillsOf: (ctx, userId) => listFor(ctx, { userId, outsider: false }),
        readSkill,
      });
      bus.registerService<SkillsShareInput, SkillsShareOutput>(
        'skills:share',
        PLUGIN_NAME,
        (ctx, input) => sharing.share(ctx, { ...input, userId: requireOwner(input.userId) }),
        { returns: SkillsShareOutputSchema },
      );
      bus.registerService<SkillsStopSharingInput, SkillsStopSharingOutput>(
        'skills:stop-sharing',
        PLUGIN_NAME,
        (ctx, input) => sharing.stop(ctx, { ...input, userId: requireOwner(input.userId) }),
        { returns: SkillsStopSharingOutputSchema },
      );
      bus.registerService<SkillsShareRequestsInput, SkillsShareRequestsOutput>(
        'skills:share-requests',
        PLUGIN_NAME,
        async (ctx) => ({ requests: await sharing.requests(ctx) }),
        { returns: SkillsShareRequestsOutputSchema },
      );
      bus.registerService<SkillsAnswerShareInput, SkillsAnswerShareOutput>(
        'skills:answer-share',
        PLUGIN_NAME,
        (ctx, input) => sharing.answer(ctx, { ...input, adminUserId: requireOwner(input.adminUserId) }),
        { returns: SkillsAnswerShareOutputSchema },
      );

      const movable = db;
      bus.registerService<SkillsMoveToSharedInput, SkillsMoveToSharedOutput>(
        'skills:move-to-shared',
        PLUGIN_NAME,
        async (ctx, { agents, planOnly, signal }) => {
          if (planOnly === true) {
            const { connectors, leftOut, drafts, skipped } = await planMove(movable, agents);
            return { connectors, leftOut, skillsMoved: drafts.length, skipped: skipped.length, failed: 0 };
          }
          const plan = await planSkills(movable, agents);
          const { skillsMoved, failed } = await applyMove(movable, ctx.logger, plan, signal);
          const counts = { skillsMoved, skipped: plan.skipped.length, failed };
          ctx.logger.info('skills_move_done', { ...counts, renamed: plan.renames.length });
          return { connectors: [], leftOut: [], ...counts };
        },
        // No timeout: one would report a failure while the writes carry on. Each
        // statement has its own limit, and the caller can stop it.
        { returns: SkillsMoveToSharedOutputSchema, timeoutMs: Infinity },
      );

      // Register the HTTP routes. Every batch is pushed into the same
      // routeUnregisters array inside one atomic try/catch: if any
      // registration fails after earlier ones succeeded, all earlier ones are
      // unwound before rethrowing (bootstrap marks the plugin failed and won't
      // call shutdown, so the unwind must happen here).
      try {
        const adminUnregisters = await registerAdminSkillsRoutes(bus, initCtx, lookUpAuthors);
        routeUnregisters.push(...adminUnregisters);
        const skillsUnregisters = await registerSkillsRoutes(bus, initCtx, {
          canTeach,
          offers,
          skillsOf: (ctx, userId) => listFor(ctx, { userId, outsider: false }),
          readSkill,
          userStore,
          shares,
          sharing,
        });
        routeUnregisters.push(...skillsUnregisters);
      } catch (err) {
        while (routeUnregisters.length > 0) {
          const fn = routeUnregisters.pop();
          try {
            fn?.();
          } catch {
            // best-effort unwind
          }
        }
        throw err;
      }

      // TASK-718 — a deleted agent's skills rows must go with it. Fired AFTER
      // the agent row is gone; payload is `{ agentId, ownerId, ownerType }` and
      // only `agentId` is needed (a team agent has rows for several owners, so
      // the purge keys on the agent alone). K10: a subscriber must never
      // propagate — log and swallow. The purge is one transaction, so a failure
      // leaves every row in place and a re-delivered event retries cleanly.
      const purgeStore = createAgentPurgeStore(db);
      bus.subscribe<{ agentId?: unknown } | null>(
        'agents:deleted',
        PLUGIN_NAME,
        async (ctx, payload) => {
          const agentId = payload?.agentId;
          if (typeof agentId !== 'string' || agentId.length === 0) {
            ctx.logger.warn('skills_purge_invalid_agents_deleted_payload', {
              agentIdType: typeof agentId,
            });
            return undefined;
          }
          try {
            const removed = await purgeStore.deleteAllForAgent(agentId);
            ctx.logger.info('skills_purged_for_deleted_agent', { agentId, ...removed });
          } catch (err) {
            ctx.logger.error('skills_purge_for_deleted_agent_failed', {
              agentId,
              err: err instanceof Error ? err.message : String(err),
            });
          }
          return undefined;
        },
      );

      // TASK-776 — answer "which of these blobs do you still reference, and for
      // whom?" from our bundle pointers (design D7). `answerBlobCollectRefs`
      // validates the (untrusted) payload and turns any failure into `ok: false`
      // instead of throwing: HookBus.fire swallows a throw, which the caller
      // would read as "nothing here references these bytes".
      const refsDb = db;
      bus.subscribe<unknown>(BLOB_COLLECT_REFS_HOOK, PLUGIN_NAME, async (_ctx, payload) =>
        answerBlobCollectRefs(payload, PLUGIN_NAME, (shas) => collectBundleRefs(refsDb, shas)),
      );
    },

    async shutdown() {
      // Drop routes before clearing references so a re-init doesn't trip
      // duplicate-route on the http-server.
      while (routeUnregisters.length > 0) {
        const fn = routeUnregisters.pop();
        try {
          fn?.();
        } catch {
          // best-effort
        }
      }
      _busRef = undefined;
      // The shared db handle is owned by @ax/database-postgres; don't close
      // it here. Just drop our reference so a re-init doesn't read a stale store.
      db = undefined;
    },
  };
}
