import {
  BLOB_COLLECT_REFS_HOOK,
  answerBlobCollectRefs,
  makeAgentContext,
  PluginError,
  type AgentContext,
  type HookBus,
  type Plugin,
} from '@ax/core';
import { buildSkillMd, renameSkillManifest } from '@ax/skills-parser';
import type { Kysely } from 'kysely';
import { collectBundleRefs } from './blob-refs-store.js';
import { checkForUpdates } from './check-updates.js';
import { createBlobBundleStore } from './blob-bundle-store.js';
import { validateBundleFiles } from './bundle-files.js';
import { classifyTier } from './catalog-tier.js';
import { parseSkillManifest } from './manifest.js';
import { runSkillsMigration, type SkillsDatabase } from './migrations.js';
import { migrateSkillCapabilitiesToConnectors } from './cap-migration.js';
import { createSkillsStore } from './store.js';
import { createUserSkillsStore } from './user-store.js';
import { createUserAttachmentsStore } from './user-attachments-store.js';
import { createCatalogRequestsStore } from './catalog-requests-store.js';
import { createApprovedCapsStore, type ApprovedCapSubject } from './approved-caps-store.js';
import { createAgentPurgeStore } from './agent-purge-store.js';
import { createOffersStore } from './offers-store.js';
import { createOffers } from './offers.js';
import { createShareStore } from './share-requests-store.js';
import { createSharing } from './sharing.js';
import { validateAttachmentBindings } from './attachment-validation.js';
import { mergeUserWins, compareById } from './_merge.js';
import { lookUpAuthors } from './author-names.js';
import { buildTurnList, type PersonSkills, type TurnListEntry } from './turn-list.js';
import { applyMove, planMove, planSkills } from './move-to-shared.js';
import { registerAdminSkillsRoutes } from './admin-routes.js';
import { registerCatalogRoutes } from './catalog-routes.js';
import { registerSkillsRoutes } from './skills-routes.js';
import {
  SkillsCheckForUpdatesOutputSchema,
  SkillsDeleteOutputSchema,
  SkillsGetOutputSchema,
  SkillsListDefaultsOutputSchema,
  SkillsForTurnOutputSchema,
  SkillsOpenOutputSchema,
  SkillsListOutputSchema,
  SkillsResolveOutputSchema,
  SkillsUpsertOutputSchema,
  SkillsAttachForUserOutputSchema,
  SkillsListUserAttachmentsOutputSchema,
  SkillsDetachForUserOutputSchema,
  SkillsSearchCatalogOutputSchema,
  CatalogSubmitOutputSchema,
  CatalogListRequestsOutputSchema,
  CatalogAdmitOutputSchema,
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
  SkillsCheckForUpdatesInput,
  SkillsCheckForUpdatesOutput,
  SkillsDeleteInput,
  SkillsDeleteOutput,
  SkillsGetInput,
  SkillsGetOutput,
  SkillsListDefaultsInput,
  SkillsListDefaultsOutput,
  SkillsForTurnInput,
  SkillsForTurnOutput,
  SkillsOpenInput,
  SkillsOpenOutput,
  SkillsListInput,
  SkillsListOutput,
  SkillsResolveInput,
  SkillsResolveOutput,
  SkillsUpsertInput,
  SkillsUpsertOutput,
  SkillsAttachForUserInput,
  SkillsAttachForUserOutput,
  SkillsListUserAttachmentsInput,
  SkillsListUserAttachmentsOutput,
  SkillsDetachForUserInput,
  SkillsDetachForUserOutput,
  SkillsSearchCatalogInput,
  SkillsSearchCatalogOutput,
  CatalogSubmitInput,
  CatalogSubmitOutput,
  CatalogListRequestsInput,
  CatalogListRequestsOutput,
  CatalogAdmitInput,
  CatalogAdmitOutput,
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

// ---------------------------------------------------------------------------
// requireOwner — narrow `ownerUserId?: string` to a definite string for the
// user-scope paths, throwing the canonical missing-owner PluginError otherwise.
// Collapses the repeated throw + non-null-assertion across list/get/delete.
// ---------------------------------------------------------------------------
function requireOwner(ownerUserId: string | undefined): string {
  if (!ownerUserId) {
    throw new PluginError({
      code: 'missing-owner',
      plugin: PLUGIN_NAME,
      message: 'scope=user requires ownerUserId',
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
// Registers the `skills:*` service hooks and three sets of HTTP routes:
// /api/skill* (a person's own, with offers and sharing), /admin/skills* (the
// company's) and /admin/catalog/* (old requests to share).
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
        'skills:resolve',
        'skills:list-defaults',
        'skills:for-turn',
        'skills:open',
        'skills:check-for-updates',
        'skills:attach-for-user',
        'skills:list-user-attachments',
        'skills:detach-for-user',
        'skills:search-catalog',
        'catalog:submit',
        'catalog:list-requests',
        'catalog:admit',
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
      const attachmentsStore = createUserAttachmentsStore(db);
      // Reuse the shared content-addressed bundle store so a share snapshot
      // dedups against the source skill's own bundle and admit re-derives the
      // SAME sha when it registers the bundle in the global catalog.
      const catalogRequestsStore = createCatalogRequestsStore(db, bundleStore);
      const approvedCapsStore = createApprovedCapsStore(db);
      const shares = createShareStore(db, bundleStore);

      bus.registerService<SkillsListInput, SkillsListOutput>(
        'skills:list',
        PLUGIN_NAME,
        async (_ctx, input) => {
          const scope = input.scope ?? 'all';
          // Validate: scope=user requires ownerUserId.
          if (scope === 'user') requireOwner(input.ownerUserId);
          const { ownerUserId } = input;

          const includeGlobal = scope === 'global' || scope === 'all';
          const includeUser = (scope === 'user' || scope === 'all') && !!ownerUserId;

          const globalSkills = includeGlobal ? await store.list() : [];
          const userSkills = includeUser ? await userStore.list(ownerUserId!) : [];

          // User-wins on id collision; sort by id ascending for stable output.
          const merged = mergeUserWins(globalSkills, userSkills);
          const skills = [...merged.values()].sort(compareById);

          return { skills };
        },
        { returns: SkillsListOutputSchema },
      );

      bus.registerService<SkillsGetInput, SkillsGetOutput>(
        'skills:get',
        PLUGIN_NAME,
        async (_ctx, input) => {
          const { skillId, ownerUserId } = input;
          const scope = input.scope ?? (ownerUserId ? 'all' : 'global');

          if (scope === 'user') {
            const owner = requireOwner(ownerUserId);
            const found = await userStore.get(owner, skillId);
            if (!found) {
              throw new PluginError({
                code: 'skill-not-found',
                plugin: PLUGIN_NAME,
                message: `skill '${skillId}' does not exist`,
              });
            }
            return found;
          }

          if (scope === 'global') {
            const found = await store.get(skillId);
            if (!found) {
              throw new PluginError({
                code: 'skill-not-found',
                plugin: PLUGIN_NAME,
                message: `skill '${skillId}' does not exist`,
              });
            }
            return found;
          }

          // scope === 'all' with ownerUserId: user-wins strategy (single-id
          // form of mergeUserWins — try user first, fall back to global).
          if (ownerUserId) {
            const userFound = await userStore.get(ownerUserId, skillId);
            if (userFound) return userFound;
          }
          const globalFound = await store.get(skillId);
          if (!globalFound) {
            throw new PluginError({
              code: 'skill-not-found',
              plugin: PLUGIN_NAME,
              message: `skill '${skillId}' does not exist`,
            });
          }
          return globalFound;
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
          // I-S2 (TASK-100): default-attached skills are instruction-only — but a
          // skill manifest can no longer declare credential slots at ALL (reach
          // lives only on the connectors it references), so the old "default-on
          // skill must not carry credentials" reject is now trivially satisfied
          // and has been removed. A connector's reach-by-attachment is its own
          // gated path; a default-attached skill simply names connectors.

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
          // Spread `files` into the store call ONLY when provided — under
          // exactOptionalPropertyTypes an explicit `files: undefined` is not
          // assignable to the optional `files?` field, and (more importantly)
          // the store treats "key absent" as "leave files unchanged".
          const filesPatch = files !== undefined ? { files } : {};
          const defaultPatch =
            input.defaultAttached !== undefined ? { defaultAttached: input.defaultAttached } : {};

          // TASK-100 — a skill manifest no longer declares credential slots, so
          // there is nothing to purge on a manifest edit (the old
          // remove-slots → purgeSkillCredentials dance is gone). A skill's reach
          // is its connectors; a connector's credential lifecycle is owned by
          // @ax/connectors / @ax/credentials, not the skill upsert.
          const skillId = parsed.value.id;

          const r = await store.upsert({
            id: skillId,
            description: parsed.value.description,
            manifestYaml: input.manifestYaml,
            bodyMd: input.bodyMd,
            version: parsed.value.version,
            ...defaultPatch,
            // sourceUrl: undefined and null both clear the column on update;
            // an actual string persists. Threaded straight from the parsed
            // manifest so the column is the source of truth, kept in sync
            // with the manifest_yaml on every upsert.
            sourceUrl: parsed.value.sourceUrl ?? null,
            ...filesPatch,
            ...(input.onlyIfNew === true ? { onlyIfNew: true } : {}),
            ...(input.onlyIfRevision !== undefined ? { onlyIfRevision: input.onlyIfRevision } : {}),
          });
          if (r === 'exists') {
            throw new PluginError({
              code: 'skill-exists',
              plugin: PLUGIN_NAME,
              message: `the company already has a skill '${skillId}'`,
            });
          }
          if (r === 'gone') {
            throw new PluginError({
              code: 'skill-not-found',
              plugin: PLUGIN_NAME,
              message: `skill '${skillId}' does not exist`,
            });
          }
          if (r === 'changed') {
            throw new PluginError({
              code: 'changed',
              plugin: PLUGIN_NAME,
              message: 'This skill changed after you opened it.',
            });
          }

          return { skillId, created: r === 'created' };
        },
        { returns: SkillsUpsertOutputSchema },
      );

      bus.registerService<SkillsDeleteInput, SkillsDeleteOutput>(
        'skills:delete',
        PLUGIN_NAME,
        async (ctx, input) => {
          const scope = input.scope ?? 'global';

          if (scope === 'user') {
            const ownerUserId = requireOwner(input.ownerUserId);
            await userStore.delete(ownerUserId, input.skillId);
            // NOTE: credential purge is intentionally SKIPPED for user-scoped skills.
            // The `skill:<id>:<slot>` ref scheme is global-namespaced. Running purge
            // here could delete the same-id GLOBAL skill's credential rows — a
            // cross-scope deletion bug. User-scoped skill credential lifecycle
            // is deferred until the ref scheme gains scope awareness.
            return {};
          }

          // scope === 'global'. An attachment left on an agent doesn't hold a
          // skill in place: it brings nothing to a session (that list is
          // skills:for-turn), and no screen can take it off any more.

          // TASK-100 — a skill no longer declares credential slots (its reach is
          // its connectors), so deleting a skill never leaves orphan skill-keyed
          // credential rows: the old read-slots → delete → purgeSkillCredentials
          // dance is gone. A connector's credentials are owned + cleaned up by
          // @ax/connectors / @ax/credentials, independent of the skill row.
          //
          // Its author keeps it, as when they stop sharing it, unless auth says there is no such person any more.
          await shares.deleteCompanySkill(
            input.skillId,
            async (userId) => (await lookUpAuthors(bus, ctx, new Set([userId]))).get(userId) === null,
          );
          return {};
        },
        { returns: SkillsDeleteOutputSchema },
      );

      bus.registerService<SkillsResolveInput, SkillsResolveOutput>(
        'skills:resolve',
        PLUGIN_NAME,
        async (_ctx, input) => {
          const globalResolved = await store.resolve(input.skillIds);

          if (!input.ownerUserId) {
            return { skills: globalResolved };
          }

          const userResolved = await userStore.resolve(input.ownerUserId, input.skillIds);

          // User-wins on id collision; replay input order, drop unknowns.
          const byId = mergeUserWins(globalResolved, userResolved);
          const skills: typeof globalResolved = [];
          for (const id of input.skillIds) {
            const s = byId.get(id);
            if (s !== undefined) skills.push(s);
          }

          return { skills };
        },
        { returns: SkillsResolveOutputSchema },
      );

      bus.registerService<SkillsListDefaultsInput, SkillsListDefaultsOutput>(
        'skills:list-defaults',
        PLUGIN_NAME,
        async (_ctx, input) => {
          const globalDefaults = await store.getDefaults();

          if (!input.ownerUserId) {
            return { skills: globalDefaults };
          }

          const userDefaults = await userStore.getDefaults(input.ownerUserId);

          // User-wins on id collision; sort by id ascending (matches
          // store.getDefaults stable order).
          const byId = mergeUserWins(globalDefaults, userDefaults);
          const skills = [...byId.values()].sort(compareById);

          return { skills };
        },
        { returns: SkillsListDefaultsOutputSchema },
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
        const names = await lookUpAuthors(bus, ctx, new Set(company.flatMap((s) => s.authorUserId ?? [])));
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

      bus.registerService<SkillsCheckForUpdatesInput, SkillsCheckForUpdatesOutput>(
        'skills:check-for-updates',
        PLUGIN_NAME,
        async (_ctx, input) => {
          const detail = await store.get(input.skillId);
          if (detail === null) {
            throw new PluginError({
              code: 'skill-not-found',
              plugin: PLUGIN_NAME,
              message: `skill '${input.skillId}' does not exist`,
            });
          }
          // .bind(globalThis) — calling globalThis.fetch unbound triggers
          // "Illegal invocation" in some node versions.
          return checkForUpdates(detail, { fetch: globalThis.fetch.bind(globalThis) });
        },
        { returns: SkillsCheckForUpdatesOutputSchema },
      );

      // -----------------------------------------------------------------------
      // Per-user skill attachment (TASK-33). Self-serve layer ABOVE the admin-
      // managed agent-global attachments owned by @ax/agents. These hooks take
      // NO `actor` — capability is minimized to validation + storage. The
      // (host-side, authenticated) caller supplies `userId`. There is no
      // agent-reachable caller in this slice (half-wired write path); TASK-36
      // wires the post-approval host-side caller, which runs only after the
      // user has authenticated and approved the bundled card.
      // -----------------------------------------------------------------------
      bus.registerService<SkillsAttachForUserInput, SkillsAttachForUserOutput>(
        'skills:attach-for-user',
        PLUGIN_NAME,
        async (_ctx, input) => {
          // Resolve the skill (user-scoped content wins over global of the same
          // id — same precedence as skills:resolve) to confirm it exists.
          const resolved =
            (await userStore.resolve(input.userId, [input.skillId]))[0] ??
            (await store.resolve([input.skillId]))[0];
          if (resolved === undefined) {
            throw new PluginError({
              code: 'skill-not-found',
              plugin: PLUGIN_NAME,
              message: `skill '${input.skillId}' is not installed`,
            });
          }

          // TASK-100 — a skill declares NO credential slots (its reach is the
          // connectors it references), so the attachment must carry no bindings.
          // Validate against an EMPTY declared-slot set: any supplied binding is a
          // `binding-orphan` (a skill has nothing to bind to). The attachment row
          // still records WHICH skill is attached; credential reach is the
          // connector's, gated by the connector approval flow.
          const check = validateAttachmentBindings([], input.credentialBindings);
          if (!check.ok) {
            throw new PluginError({
              code: check.code,
              plugin: PLUGIN_NAME,
              message: check.message,
            });
          }

          const { created } = await attachmentsStore.upsert({
            ownerUserId: input.userId,
            agentId: input.agentId,
            skillId: input.skillId,
            credentialBindings: input.credentialBindings,
          });
          return { created };
        },
        { returns: SkillsAttachForUserOutputSchema },
      );

      bus.registerService<SkillsListUserAttachmentsInput, SkillsListUserAttachmentsOutput>(
        'skills:list-user-attachments',
        PLUGIN_NAME,
        async (_ctx, input) => {
          const attachments = await attachmentsStore.listForUserAgent(
            input.userId,
            input.agentId,
          );
          return { attachments };
        },
        { returns: SkillsListUserAttachmentsOutputSchema },
      );

      // -----------------------------------------------------------------------
      // skills:detach-for-user (TASK-42) — the out-of-band twin of
      // skills:attach-for-user (the Settings "Connections" revoke; design P6).
      // Host-internal, NOT an IPC action — same posture as attach: the untrusted
      // runner must never detach a user's skills. The (authenticated) caller
      // supplies userId; the delete is keyed to the full (userId, agentId,
      // skillId) compound key, so a user can only ever remove their own row.
      // Idempotent: removed:false when the row was already absent.
      // -----------------------------------------------------------------------
      bus.registerService<SkillsDetachForUserInput, SkillsDetachForUserOutput>(
        'skills:detach-for-user',
        PLUGIN_NAME,
        async (_ctx, input) => {
          return attachmentsStore.delete(input.userId, input.agentId, input.skillId);
        },
        { returns: SkillsDetachForUserOutputSchema },
      );

      // -----------------------------------------------------------------------
      // skills:search-catalog (TASK-34) — read-only intent→candidate matcher
      // backing the model-facing skill broker (JIT surfacing spine, design
      // §11.1). The untrusted `intent` is matched IN MEMORY over the global
      // catalog (store.list()) so it never reaches SQL — a SQL-injection-shaped
      // string is just a no-match. TASK-100 — a skill declares no capabilities,
      // so `tier` is always 'inert' and `hosts`/`slots` are empty (a skill's
      // reach is the connectors it references; the broker surfaces those
      // separately via the connector approval card).
      // -----------------------------------------------------------------------
      bus.registerService<SkillsSearchCatalogInput, SkillsSearchCatalogOutput>(
        'skills:search-catalog',
        PLUGIN_NAME,
        async (_ctx, input) => {
          const intent = typeof input.intent === 'string' ? input.intent.trim().toLowerCase() : '';
          const rawLimit = typeof input.limit === 'number' ? Math.floor(input.limit) : 10;
          const limit = Math.max(1, Math.min(50, rawLimit));
          if (intent.length === 0) return { skills: [] };

          const tokens = intent.split(/[^a-z0-9]+/).filter((t) => t.length > 0);
          if (tokens.length === 0) return { skills: [] };

          const catalog = await store.list(); // global catalog: SkillSummary[]
          const scored = catalog
            .map((s) => {
              const hay = `${s.id} ${s.description}`.toLowerCase();
              const score = tokens.reduce((n, t) => (hay.includes(t) ? n + 1 : n), 0);
              return { s, score };
            })
            .filter((x) => x.score > 0)
            .sort((a, b) => b.score - a.score || a.s.id.localeCompare(b.s.id))
            .slice(0, limit);

          return {
            skills: scored.map(({ s }) => ({
              id: s.id,
              description: s.description,
              tier: classifyTier(),
              hosts: [],
              slots: [],
            })),
          };
        },
        { returns: SkillsSearchCatalogOutputSchema },
      );

      // -----------------------------------------------------------------------
      // catalog:submit (TASK-41) — file an admit-to-catalog request. Two kinds:
      //   share      — the requester promotes their OWN user-scoped skill; we
      //                snapshot its bundle (manifest/body verbatim + extra files)
      //                so admit ships exactly the reviewed bytes (no drift).
      //   cold-start — a bundle-less "a user needed X" wishlist item.
      // requestedByUserId is host-supplied (the authenticated caller); a share
      // can only reference the requester's own skill (sourceOwner == requester).
      // Dedup: one pending request per skill_id (store + partial unique index).
      // -----------------------------------------------------------------------
      bus.registerService<CatalogSubmitInput, CatalogSubmitOutput>(
        'catalog:submit',
        PLUGIN_NAME,
        async (_ctx, input) => {
          if (input.kind === 'share') {
            const detail = await userStore.get(input.requestedByUserId, input.skillId);
            if (detail === null) {
              throw new PluginError({
                code: 'skill-not-found',
                plugin: PLUGIN_NAME,
                message: `user '${input.requestedByUserId}' has no skill '${input.skillId}' to share`,
              });
            }
            const { request, created } = await catalogRequestsStore.submitShare({
              skillId: input.skillId,
              requestedByUserId: input.requestedByUserId,
              description: input.description ?? detail.description,
              manifestYaml: detail.manifestYaml,
              bodyMd: detail.bodyMd,
              files: detail.files,
            });
            return { requestId: request.requestId, created, status: request.status };
          }
          // cold-start
          const { request, created } = await catalogRequestsStore.submitColdStart({
            skillId: input.skillId,
            requestedByUserId: input.requestedByUserId,
            description: input.description,
          });
          return { requestId: request.requestId, created, status: request.status };
        },
        { returns: CatalogSubmitOutputSchema },
      );

      // -----------------------------------------------------------------------
      // catalog:list-requests (TASK-41) — the admin review feed. Defaults to
      // pending. A share request reconstructs its snapshot files (storage-
      // agnostic files[] — the tree SHA stays internal). Read-only.
      // -----------------------------------------------------------------------
      bus.registerService<CatalogListRequestsInput, CatalogListRequestsOutput>(
        'catalog:list-requests',
        PLUGIN_NAME,
        async (_ctx, input) => {
          const status = input.status ?? 'pending';
          if (status !== 'pending' && status !== 'all') {
            // Decided-status filters are a TASK-45 refinement; MVP serves
            // pending (the actionable queue) + all.
            const requests = (await catalogRequestsStore.listPending()).filter(
              (r) => r.status === status,
            );
            return { requests };
          }
          // 'pending' and 'all' both serve the actionable pending set today;
          // decided-request history is a TASK-45 refinement (YAGNI now). The
          // `status` field exists on the input so the hook surface is stable.
          return { requests: await catalogRequestsStore.listPending() };
        },
        { returns: CatalogListRequestsOutputSchema },
      );

      // -----------------------------------------------------------------------
      // catalog:admit — an answer to a request in the old queue. The requests to
      // share are answered the way `skills:answer-share` does it, so a yes never
      // lands on another skill and the author keeps their own copy. A cold-start
      // request has no skill to share, so it can only be closed.
      // -----------------------------------------------------------------------
      bus.registerService<CatalogAdmitInput, CatalogAdmitOutput>(
        'catalog:admit',
        PLUGIN_NAME,
        async (_ctx, input) => {
          const request = await catalogRequestsStore.get(input.requestId);
          if (request === null) {
            throw new PluginError({
              code: 'request-not-found',
              plugin: PLUGIN_NAME,
              message: `catalog request '${input.requestId}' does not exist`,
            });
          }
          if (request.status !== 'pending') {
            throw new PluginError({
              code: 'request-already-decided',
              plugin: PLUGIN_NAME,
              message: `catalog request '${input.requestId}' is already ${request.status}`,
            });
          }

          if (request.kind !== 'share') {
            if (input.decision === 'admit') {
              throw new PluginError({
                code: 'cold-start-not-promotable',
                plugin: PLUGIN_NAME,
                message: `request '${input.requestId}' is a cold-start with no bundle to promote — author the skill, then reject`,
              });
            }
            await catalogRequestsStore.markDecided(input.requestId, 'rejected', input.decidedByUserId);
            return { admitted: false };
          }

          const result =
            input.decision === 'admit'
              ? // Whoever asks here wasn't shown a version it would replace, so it can only be a new skill.
                await shares.accept(input.requestId, input.decidedByUserId, null)
              : await shares.decline(input.requestId, input.decidedByUserId);
          if (result === 'declined') return { admitted: false };
          if (typeof result === 'string') {
            throw new PluginError({
              code: 'request-already-decided',
              plugin: PLUGIN_NAME,
              message: `catalog request '${input.requestId}' is already decided`,
            });
          }
          if (result.status !== 'shared') {
            throw new PluginError({
              code: 'skill-exists',
              plugin: PLUGIN_NAME,
              message: 'the company already has this skill, or one with its name',
            });
          }
          return { skillId: result.companyId, admitted: true };
        },
        { returns: CatalogAdmitOutputSchema },
      );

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
        const adminUnregisters = await registerAdminSkillsRoutes(bus, initCtx);
        routeUnregisters.push(...adminUnregisters);
        const catalogUnregisters = await registerCatalogRoutes(bus, initCtx);
        routeUnregisters.push(...catalogUnregisters);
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
