/**
 * @ax/skills public hook payload types.
 *
 * Inter-plugin API. A future @ax/skills-fs (file-backed impl) would
 * register the same `skills:*` service hooks with these exact shapes —
 * no field here mentions postgres, rows, or any storage detail.
 */

import { z, type ZodType } from 'zod';
import type { SkillTier } from './catalog-tier.js';
import type { ApprovedCapEntry } from './approved-caps-store.js';
export type { CapabilitySlot, McpServerSpec, SkillCapabilities } from '@ax/skills-parser';
export type { SkillTier } from './catalog-tier.js';

export interface SkillSummary {
  id: string;
  description: string;
  version: number;
  /**
   * Soft-dependency reference list: the connector ids this skill declares it
   * uses (connectors-first-class design). Always present; defaults to `[]` for a
   * skill that declares none. A DECLARED REFERENCE only — the connector
   * definitions (allowedHosts / credentials / mcpServers / packages) live in
   * @ax/connectors. A skill no longer carries a capability block at all
   * (TASK-100 closed the half-wired window), and naming a connector doesn't
   * bring it: an agent's connectors are its own (TASK-1391).
   * Derived from the manifest YAML (one source of truth) on read — never a
   * stored column.
   */
  connectors: string[];
  defaultAttached: boolean;
  sourceUrl?: string;
  updatedAt: string;
  /** Storage scope for this skill. 'global' = admin-managed; 'user' = user-private copy. */
  scope: 'global' | 'user';
  /** Present iff scope === 'user'. The user who owns this private skill copy. */
  ownerUserId?: string;
}

/** An extra (non-SKILL.md) bundle file. SKILL.md stays in manifestYaml/bodyMd. */
export interface BundleFile {
  path: string;
  contents: string;
}

export interface SkillDetail extends SkillSummary {
  bodyMd: string;
  manifestYaml: string;
  /** Extra (non-SKILL.md) bundle files. Empty for single-file skills. */
  files: BundleFile[];
  /** Which version this is. Opaque. Only a company skill has it, for {@link SkillsUpsertInput.onlyIfRevision}. */
  revision?: string;
}

export interface ResolvedSkill {
  id: string;
  /**
   * Soft-dependency connector-id reference list (see {@link SkillSummary}).
   * Always present; defaults to `[]`. Derived from the manifest on read. Names
   * only: a skill carries no capability block (TASK-100) and brings no connector.
   */
  connectors: string[];
  bodyMd: string;
  manifestYaml: string;
  /** Extra (non-SKILL.md) bundle files. Empty for single-file skills. */
  files: BundleFile[];
}

export interface SkillsListInput {
  /** 'all' (default) = global + user rows unioned; 'global' = admin rows only; 'user' = user rows only. */
  scope?: 'all' | 'global' | 'user';
  /** Required when scope === 'user' or scope === 'all' to include user rows. */
  ownerUserId?: string;
}
export interface SkillsListOutput {
  skills: SkillSummary[];
}

export interface SkillsGetInput {
  skillId: string;
  /** If omitted or 'all': user row wins over global when ownerUserId is provided. */
  scope?: 'all' | 'global' | 'user';
  ownerUserId?: string;
}
export type SkillsGetOutput = SkillDetail;

/** Only the company's skills. A person's come from their yes to an offer (`skills:answer-offer`) or their own edit. */
export interface SkillsUpsertInput {
  manifestYaml: string;
  bodyMd: string;
  /**
   * Extra (non-SKILL.md) bundle files to persist alongside the manifest.
   * Optional — absent/empty means a single-file (SKILL.md-only) skill, the
   * byte-identical behavior of pre-bundle skills. Validated host-side
   * (validateBundleFiles) before the store writes them.
   */
  files?: BundleFile[];
  /** Absent = leave it as it is (off, on a new skill). */
  defaultAttached?: boolean;
  /** Refuse with `skill-exists`, and change nothing, when the company has a skill with this id. */
  onlyIfNew?: boolean;
  /**
   * The version whoever writes this was shown (`SkillDetail.revision`). Changes nothing, and refuses with
   * `changed`, when the company has another one by now, and with `skill-not-found` when it has none.
   */
  onlyIfRevision?: string;
}
export interface SkillsUpsertOutput {
  skillId: string;
  created: boolean;
}

export interface SkillsDeleteInput {
  skillId: string;
  /** 'global' (default) = admin-managed table; 'user' = user-private table. */
  scope?: 'global' | 'user';
  /** Required when scope === 'user'. */
  ownerUserId?: string;
}
export type SkillsDeleteOutput = Record<string, never>;

export interface SkillsResolveInput {
  skillIds: string[];
  /** When provided, user-scoped skills are resolved and override same-id globals. */
  ownerUserId?: string;
}
export interface SkillsResolveOutput {
  skills: ResolvedSkill[];
}

export interface SkillsListDefaultsInput {
  /** When provided, user-scoped default skills are unioned with globals (user wins on collision). */
  ownerUserId?: string;
}
export interface SkillsListDefaultsOutput {
  skills: ResolvedSkill[];
}

// ---------------------------------------------------------------------------
// The skills a turn has. The caller says who the turn runs for and whether an
// outsider asked (`isOutsiderTurn`, worked out by the host); this plugin
// decides what that means, so no caller can hand out a private skill by
// mistake. Alternate impl: skills kept in a company's own document store.
// ---------------------------------------------------------------------------
export interface SkillsForTurnInput {
  userId: string;
  outsider: boolean;
}
/** One skill on a turn's list. Its text and names are untrusted. */
export interface TurnSkill {
  /** Unique on this list. Pass it to `skills:open`; it can differ between people. */
  id: string;
  /** What people call it, at most 60 characters. */
  title: string;
  description: string;
  from: 'person' | 'company';
  /** Who shared a company skill. Absent when nobody did, or when they are gone. */
  authorUserId?: string;
  /** Ids of the connectors it works with. Information, not access. */
  connectors: string[];
  /** Opaque: changes when the skill's text or files do. Compare it, never parse it. */
  revision: string;
}
export interface SkillsForTurnOutput {
  skills: TurnSkill[];
}

export interface SkillsOpenInput extends SkillsForTurnInput {
  /** An id from `skills:for-turn` for the same person. */
  id: string;
}
export interface SkillsOpenOutput {
  id: string;
  /** `SKILL.md` first, under the name the skill is listed by, then the rest by path. */
  files: BundleFile[];
}

// ---------------------------------------------------------------------------
// The Skills page (skills-routes.ts): what /api/skills answers. Titles,
// descriptions, names and steps are other people's text.
// ---------------------------------------------------------------------------
export interface SkillItem {
  /** As the agents have it, which may not be the id it is stored under. */
  id: string;
  title: string;
  description: string;
  mine: boolean;
  /** Who shared it. Null for your own, and when there is nobody to name. */
  author: string | null;
  /** `shared`: everyone has it, or an earlier version of it. */
  sharing: 'private' | 'shared';
  /** The connectors it uses, of those this person has. */
  worksWith: { id: string; name: string }[];
}
/** GET /api/skills. In the order of the agents' own list: yours, then the company's. */
export interface SkillsPageData {
  /** Whether people may teach and edit skills here. Deleting your own is always allowed. */
  canTeach: boolean;
  skills: SkillItem[];
}
/** GET /api/skills/:id */
export interface SkillPageData extends SkillItem {
  canTeach: boolean;
  /** The SKILL.md below its frontmatter, byte for byte. */
  steps: string;
  /** The names of its extra files, by path. What is in them is at GET /api/skills/:id/files. */
  files: string[];
  /** Send it back with a save, which is refused if the skill has changed since. Opaque. */
  revision: string;
  /**
   * How far everyone else is with it. Null when this person has no say in that:
   * a colleague's skill, unless they are an admin, and the company's own.
   */
  share: SkillShare | null;
}
export interface SkillShare {
  /**
   * `waiting`: they asked, and no admin has answered. `change-waiting`: everyone
   * has a version, and they asked to replace it. `differs`: everyone has another
   * version, and nobody asked for anything.
   */
  state: 'private' | 'waiting' | 'shared' | 'change-waiting' | 'differs';
  /** The company's skill that has this name already, so that an admin can't say yes. */
  nameTaken: NameTaken | null;
  /**
   * Whose agents still know it once it isn't shared any more, when those aren't this person's: its author's, or
   * nobody's, because the author has left. Left out where they are this person's, with a copy of their own or not.
   */
  keptBy?: 'author' | 'nobody';
}
export interface NameTaken {
  title: string;
  /** Who shared that one. Null when there is nobody to name. */
  by: string | null;
}
/** PUT /api/skills/:id */
export interface SkillSaveInput {
  title: string;
  description: string;
  steps: string;
  revision: string;
  /**
   * Save it in spite of what the safety check said, which is the refusal the person has read. `unchecked` covers no
   * warning (`unsafe`): that is worse, and they haven't read it.
   */
  anyway?: 'unsafe' | 'unchecked';
}

// Phase C — version-aware refresh hook surface. Storage-agnostic and
// alternate-impl-friendly: a future "skill registry index" plugin can
// implement this same hook against an internal catalog instead of the
// fetch-based logic in @ax/skills/check-updates.ts. See the locked
// boundary review in docs/plans/2026-05-20-skills-versioning-design-note.md
// (C-design.3) for details.
export interface SkillsCheckForUpdatesInput {
  skillId: string;
}
export interface SkillsCheckForUpdatesOutput {
  available: boolean;        // false if sourceUrl unset OR latestVersion <= currentVersion
  currentVersion: number;
  latestVersion?: number;    // when sourceUrl is set, the version we successfully fetched
  latestSkillMd?: string;    // present iff available === true (the freshly-fetched body)
}

// ---------------------------------------------------------------------------
// Per-user skill attachment (TASK-33). Self-serve layer above the admin-managed
// agent-global attachments owned by @ax/agents. A future @ax/skills-fs impl
// would register these same hooks with these exact shapes — no field mentions
// postgres, rows, or any storage detail. `agentId`/`skillId`/`userId` are
// opaque ids; `credentialBindings` maps a declared slot to an opaque credential
// ref (NEVER a secret — same posture as the agent-global attachment shape).
// ---------------------------------------------------------------------------
export interface UserSkillAttachment {
  skillId: string;
  credentialBindings: Record<string, string>;
}

export interface SkillsAttachForUserInput {
  userId: string;
  agentId: string;
  skillId: string;
  credentialBindings: Record<string, string>;
}
export interface SkillsAttachForUserOutput {
  created: boolean;
}

export interface SkillsListUserAttachmentsInput {
  userId: string;
  agentId: string;
}
export interface SkillsListUserAttachmentsOutput {
  attachments: UserSkillAttachment[];
}

// Detach (TASK-42, Settings "Connections" mirror property — design P6). The
// out-of-band twin of skills:attach-for-user: removes one per-(user, agent)
// attachment so a user can revoke a skill they self-attached. Host-internal,
// NOT an IPC action — the untrusted runner must never detach a user's skills;
// the sole caller is the authenticated, CSRF-gated channel-web detach route.
// Same storage-agnostic posture as attach: opaque ids in, a plain boolean out.
export interface SkillsDetachForUserInput {
  userId: string;
  agentId: string;
  skillId: string;
}
export interface SkillsDetachForUserOutput {
  removed: boolean;
}

// ---------------------------------------------------------------------------
// Catalog search (TASK-34, JIT surfacing spine — design §11.1). Read-only:
// match a free-text intent against the GLOBAL catalog and return candidate
// summaries the model can act on. Storage-agnostic — `tier` is derived from
// declared capabilities (one source of truth, no row), `hosts`/`slots` are
// already public in the manifest. Alternate impl: keyword today, vector
// tomorrow; the payload is impl-agnostic.
// ---------------------------------------------------------------------------
export interface SkillsSearchCatalogInput {
  /** Free-text intent/keywords from the model. UNTRUSTED — never reaches SQL. */
  intent: string;
  /** Max candidates to return. Clamped to [1, 50]; defaults to 10. */
  limit?: number;
}
export interface CatalogCandidate {
  id: string;
  description: string;
  tier: SkillTier;
  /** Hostnames the skill is allowed to reach (already public in the manifest). */
  hosts: string[];
  /** Credential slot names the skill declares. */
  slots: string[];
}
export interface SkillsSearchCatalogOutput {
  skills: CatalogCandidate[];
}

// ---------------------------------------------------------------------------
// Runtime `returns` contracts for the `skills:*` service hooks (ARCH-13,
// the non-IPC / non-boundary long tail spun out of ARCH-6 #150).
//
// Same recipe as ARCH-6's credentials precedent: a per-registration in-process
// shape assertion (NOT an inter-plugin wire — that's @ax/ipc-protocol),
// co-located with the I/O interfaces above. The HookBus validates the handler's
// return against the schema and strips undeclared keys (hook-bus.ts:141-147),
// so each schema is a faithful shape of the public interface.
//
// Storage-agnostic by construction — every field name mirrors the interface
// (no postgres/row vocab). `version`/`currentVersion`/`latestVersion` are plain
// numbers; `updatedAt` is an ISO-8601 string (the interfaces declare `string`,
// NOT `Date`, so `z.string()` is correct here — unlike agents/teams which
// return real `Date` instances). Cast to `ZodType<…>` because zod's
// `.optional()` infers `| undefined` shapes that `exactOptionalPropertyTypes`
// won't prove directly assignable to the interface; `return-schemas.test.ts` is
// the drift guard.
// ---------------------------------------------------------------------------
// TASK-100 — the SkillCapabilities / CapabilitySlot / McpServerSpec zod schemas
// were removed: a skill's hook payloads (SkillSummary / ResolvedSkill / the
// catalog candidate) no longer carry a capability block. The Capabilities shape
// is still validated where it belongs — on the CONNECTOR, by @ax/connectors'
// own CapabilitiesSchema.

const SkillSummarySchema = z.object({
  id: z.string(),
  description: z.string(),
  version: z.number(),
  connectors: z.array(z.string()),
  defaultAttached: z.boolean(),
  sourceUrl: z.string().optional(),
  updatedAt: z.string(),
  scope: z.union([z.literal('global'), z.literal('user')]),
  ownerUserId: z.string().optional(),
});

// Bundle extra-file shape — present on SkillDetail and ResolvedSkill. The
// HookBus strips undeclared keys against the `returns` schema, so `files`
// MUST appear here or skills:get / skills:resolve would silently drop the
// bundle's extra files. `return-schemas.test.ts` is the drift guard.
const BundleFileSchema = z.object({
  path: z.string(),
  contents: z.string(),
});

const SkillDetailSchema = SkillSummarySchema.extend({
  bodyMd: z.string(),
  manifestYaml: z.string(),
  files: z.array(BundleFileSchema),
  revision: z.string().optional(),
});

const ResolvedSkillSchema = z.object({
  id: z.string(),
  connectors: z.array(z.string()),
  bodyMd: z.string(),
  manifestYaml: z.string(),
  files: z.array(BundleFileSchema),
});

export const SkillsListOutputSchema = z.object({
  skills: z.array(SkillSummarySchema),
}) as unknown as ZodType<SkillsListOutput>;

export const SkillsGetOutputSchema = SkillDetailSchema as unknown as ZodType<SkillsGetOutput>;

export const SkillsUpsertOutputSchema = z.object({
  skillId: z.string(),
  created: z.boolean(),
}) as unknown as ZodType<SkillsUpsertOutput>;

export const SkillsDeleteOutputSchema = z
  .object({})
  .strict() as unknown as ZodType<SkillsDeleteOutput>;

export const SkillsResolveOutputSchema = z.object({
  skills: z.array(ResolvedSkillSchema),
}) as unknown as ZodType<SkillsResolveOutput>;

export const SkillsListDefaultsOutputSchema = z.object({
  skills: z.array(ResolvedSkillSchema),
}) as unknown as ZodType<SkillsListDefaultsOutput>;

export const SkillsForTurnOutputSchema = z.object({
  skills: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      description: z.string(),
      from: z.union([z.literal('person'), z.literal('company')]),
      authorUserId: z.string().optional(),
      connectors: z.array(z.string()),
      revision: z.string(),
    }),
  ),
}) as unknown as ZodType<SkillsForTurnOutput>;

export const SkillsOpenOutputSchema = z.object({
  id: z.string(),
  files: z.array(BundleFileSchema),
}) as unknown as ZodType<SkillsOpenOutput>;

export const SkillsCheckForUpdatesOutputSchema = z.object({
  available: z.boolean(),
  currentVersion: z.number(),
  latestVersion: z.number().optional(),
  latestSkillMd: z.string().optional(),
}) as unknown as ZodType<SkillsCheckForUpdatesOutput>;

export const SkillsAttachForUserOutputSchema = z.object({
  created: z.boolean(),
}) as unknown as ZodType<SkillsAttachForUserOutput>;

export const SkillsListUserAttachmentsOutputSchema = z.object({
  attachments: z.array(
    z.object({
      skillId: z.string(),
      credentialBindings: z.record(z.string()),
    }),
  ),
}) as unknown as ZodType<SkillsListUserAttachmentsOutput>;

export const SkillsDetachForUserOutputSchema = z.object({
  removed: z.boolean(),
}) as unknown as ZodType<SkillsDetachForUserOutput>;

const CatalogCandidateSchema = z.object({
  id: z.string(),
  description: z.string(),
  tier: z.union([z.literal('inert'), z.literal('bounded'), z.literal('registry')]),
  hosts: z.array(z.string()),
  slots: z.array(z.string()),
});

export const SkillsSearchCatalogOutputSchema = z.object({
  skills: z.array(CatalogCandidateSchema),
}) as unknown as ZodType<SkillsSearchCatalogOutput>;

// ---------------------------------------------------------------------------
// Admit-to-catalog queue (TASK-41, JIT §6D / §11.6). The self-healing
// catalog's admit queue: BOTH cold-start "a user needed X" requests and
// share-to-catalog submissions land here; an admin admits a share (promote +
// retire the author's working copy) or rejects. Storage-agnostic — a share's
// bundle crosses the boundary as files[] (NEVER a tree sha); the snapshot's
// content-addressed pointer is an internal storage detail. Alternate impl: a
// generic approval queue.
// ---------------------------------------------------------------------------
export type CatalogSubmitInput =
  | {
      kind: 'share';
      /** The catalog id to propose; must be the requester's own user-scoped skill. */
      skillId: string;
      /** The authenticated user sharing their own skill (host-supplied). */
      requestedByUserId: string;
      description?: string;
    }
  | {
      kind: 'cold-start';
      /** A proposed slug for the missing capability (dedup key). */
      skillId: string;
      requestedByUserId: string;
      /** What the user wanted — free text the admin triages. */
      description: string;
    };
export interface CatalogSubmitOutput {
  requestId: string;
  /** false when a pending request for this skillId already existed (deduped). */
  created: boolean;
  status: 'pending' | 'admitted' | 'rejected';
}

/** One admit-queue request as seen by the admin review surface. */
export interface CatalogRequest {
  requestId: string;
  kind: 'share' | 'cold-start';
  skillId: string;
  requestedByUserId: string;
  sourceOwnerUserId: string | null;
  status: 'pending' | 'admitted' | 'rejected';
  description: string;
  createdAt: string;
  /** Snapshot of the submitted bundle (share only; null for cold-start). */
  manifestYaml: string | null;
  bodyMd: string | null;
  /** Extra (non-SKILL.md) files of the snapshot. [] for cold-start/single-file. */
  files: BundleFile[];
}
export interface CatalogListRequestsInput {
  /** Defaults to 'pending'. */
  status?: 'pending' | 'admitted' | 'rejected' | 'all';
}
export interface CatalogListRequestsOutput {
  requests: CatalogRequest[];
}

export interface CatalogAdmitInput {
  requestId: string;
  decision: 'admit' | 'reject';
  /** The authenticated admin deciding (host-supplied). */
  decidedByUserId: string;
}
export interface CatalogAdmitOutput {
  /** The promoted catalog id (present on a successful admit). */
  skillId?: string;
  admitted: boolean;
}

export const CatalogSubmitOutputSchema = z.object({
  requestId: z.string(),
  created: z.boolean(),
  status: z.union([z.literal('pending'), z.literal('admitted'), z.literal('rejected')]),
}) as unknown as ZodType<CatalogSubmitOutput>;

const CatalogRequestSchema = z.object({
  requestId: z.string(),
  kind: z.union([z.literal('share'), z.literal('cold-start')]),
  skillId: z.string(),
  requestedByUserId: z.string(),
  sourceOwnerUserId: z.string().nullable(),
  status: z.union([z.literal('pending'), z.literal('admitted'), z.literal('rejected')]),
  description: z.string(),
  createdAt: z.string(),
  manifestYaml: z.string().nullable(),
  bodyMd: z.string().nullable(),
  files: z.array(BundleFileSchema),
});

export const CatalogListRequestsOutputSchema = z.object({
  requests: z.array(CatalogRequestSchema),
}) as unknown as ZodType<CatalogListRequestsOutput>;

export const CatalogAdmitOutputSchema = z.object({
  skillId: z.string().optional(),
  admitted: z.boolean(),
}) as unknown as ZodType<CatalogAdmitOutput>;

// ---- Approved capabilities (Phase 4) --------------------------------------
// What a person allowed one agent for a skill or connector it wrote itself. No
// agent skill brings reach any more and nothing writes these; the person can
// still see the old ones on the agent's page, and take them back.

/** A capability a human approved, storage-agnostic. Single source of truth
 * lives in the store (same plugin) — re-exported here as part of the public
 * hook payload surface so consumers import it from @ax/skills. */
export type { ApprovedCapEntry };

// TASK-93 — the grant SUBJECT is exactly one of {skill, connector}. The same
// wall now attributes an approved capability to a connector ref as well as a
// skill ref (design §"reuse the existing approval wall"). Both fields are
// optional on the wire; the registered handler enforces exactly-one (a
// PluginError otherwise). Existing `{ skillId }` callers are unchanged.
export interface SkillsApprovedCapsListInput {
  ownerUserId: string;
  agentId: string;
  /** Skill-scoped grant subject (mutually exclusive with `connectorId`). */
  skillId?: string;
  /** Connector-scoped grant subject (mutually exclusive with `skillId`). */
  connectorId?: string;
}
export interface SkillsApprovedCapsListOutput {
  capabilities: ApprovedCapEntry[];
}

export const SkillsApprovedCapsListOutputSchema = z.object({
  capabilities: z.array(
    z.object({
      kind: z.union([
        z.literal('host'),
        z.literal('slot'),
        z.literal('npm'),
        z.literal('pypi'),
        z.literal('mcp'),
      ]),
      value: z.string(),
    }),
  ),
}) as unknown as ZodType<SkillsApprovedCapsListOutput>;

export interface SkillsApprovedCapsRevokeInput {
  ownerUserId: string;
  agentId: string;
  /** Skill-scoped grant subject (mutually exclusive with `connectorId`). */
  skillId?: string;
  /** Connector-scoped grant subject (mutually exclusive with `skillId`). */
  connectorId?: string;
  kind: 'host' | 'slot' | 'npm' | 'pypi' | 'mcp';
  value: string;
}
export interface SkillsApprovedCapsRevokeOutput {
  cleared: boolean;
}

export const SkillsApprovedCapsRevokeOutputSchema = z.object({
  cleared: z.boolean(),
}) as unknown as ZodType<SkillsApprovedCapsRevokeOutput>;

// ---- Offers ---------------------------------------------------------------
//
// An agent can't save a skill. It offers one (`skills:propose`), its person
// reads the whole of it (`skills:offers`, and its files over HTTP) and says yes
// or no (`skills:answer-offer`). Alternate impl: the same three over any inbox
// that keeps an item for one person until they answer it.
//
// An offer's title, description, steps and files are untrusted: a web page may
// have talked the agent into them. Show them as text, and never log them.

/** `asked`: the agent says the person asked for it, which proves nothing. `suggested`: a routine made it. */
export type OfferKind = 'asked' | 'offered' | 'suggested';

/**
 * Who it is offered to, by which agent, in which chat and whether a routine is
 * running all come from the call's own context, so nothing here can claim them.
 */
export interface SkillsProposeInput {
  /** The frontmatter of the agent's SKILL.md. Only its `title` (or `name`) and `description` are used. */
  manifestYaml: string;
  bodyMd: string;
  files: BundleFile[];
  /** Whether the person asked for it, as the agent says. In a chat other people read, one nobody asked for is refused. */
  asked: boolean;
  /** The id, on this turn's own list, of the skill it changes. */
  replaces?: string;
}
export interface SkillsProposeOutput {
  status: 'offered' | 'refused';
  offerId?: string;
  /** For the agent, with `refused`: what to change before it offers this again, or to leave it. */
  reason?: string;
  /** For the agent, with `offered`: what to do and say now. It depends on who reads the chat. */
  next?: string;
}

/** One extra file the skill will have, next to what the skill it changes has now. */
export interface OfferFile {
  path: string;
  /** `new` for every file of a new skill. `same` for one that stays as it is. */
  change: 'new' | 'changed' | 'same';
}

/** What an agent offers one person, for as long as it waits for their answer. */
export interface Offer {
  offerId: string;
  ownerUserId: string;
  agentId: string;
  conversationId: string | null;
  kind: OfferKind;
  title: string;
  description: string;
  steps: string;
  /**
   * Every extra file the skill will have, by path. What is in them is at
   * GET /api/skill-offers/:offerId/files, and in no list, event or log.
   */
  files: OfferFile[];
  /** The id of the skill it changes, or null for a new one. */
  replaces: string | null;
  /**
   * What that skill is called now. An offer can also rename it, so its own title
   * doesn't say which skill a yes changes. Null for a new one, and once it is gone.
   */
  replacesTitle: string | null;
  /** Whether everyone has the skill it changes: as it is now, in another version, or (null) not at all. */
  everyoneHas: 'this' | 'another' | null;
  createdAt: string;
}

export interface SkillsOffersInput {
  ownerUserId: string;
}
export interface SkillsOffersOutput {
  /** The newest first. */
  offers: Offer[];
}

/** What a person can change on the card. */
export interface SkillText {
  title: string;
  description: string;
  steps: string;
}

export interface SkillsAnswerOfferInput {
  ownerUserId: string;
  offerId: string;
  answer: 'save' | 'no';
  /** Save this instead. The files stay as they were offered. */
  edit?: SkillText;
  /** The answer they got before (`unsafe` or `unchecked`), and save it in spite of. A worse one than that is still given. */
  anyway?: 'unsafe' | 'unchecked';
  /**
   * Whether this person is an admin, as the host knows it. An admin's change to a
   * skill they shared reaches everyone at once. Left out, it waits for an admin.
   */
  isAdmin?: boolean;
}
/** Why a save was refused. The offer still waits. */
export type OfferRefusal =
  | 'forbidden'
  | 'invalid-title'
  | 'invalid-description'
  | 'invalid-steps'
  | 'title-taken'
  | 'changed'
  | 'unsafe'
  /** Everyone would get it at once, and the safety check didn't look at all of it. */
  | 'unchecked'
  /** The skill it changes can't be written with this text. Nothing the person did. */
  | 'invalid-payload';
/**
 * An offer that isn't there throws `not-found`. The answer is the same for one
 * that was made to someone else, that ran out, or that a newer one replaced.
 */
export interface SkillsAnswerOfferOutput {
  status: 'saved' | 'declined' | 'already-answered' | 'refused';
  /** The skill it became, with `saved`. */
  skillId?: string;
  /** With `refused`: what to act on, and what to show. */
  code?: OfferRefusal;
  reason?: string;
  /** With `unsafe`: the kind of warning. */
  category?: string;
}

/** Fired once an offer waits for its person. Ids only: read the offer to see what is in it. */
export interface SkillsOfferedEvent {
  offerId: string;
  ownerUserId: string;
  agentId: string;
  conversationId: string | null;
  kind: OfferKind;
}

const OfferKindSchema = z.enum(['asked', 'offered', 'suggested']);

export const SkillsProposeOutputSchema = z.object({
  status: z.enum(['offered', 'refused']),
  offerId: z.string().optional(),
  reason: z.string().optional(),
  next: z.string().optional(),
}) as unknown as ZodType<SkillsProposeOutput>;

export const SkillsOffersOutputSchema = z.object({
  offers: z.array(
    z.object({
      offerId: z.string(),
      ownerUserId: z.string(),
      agentId: z.string(),
      conversationId: z.string().nullable(),
      kind: OfferKindSchema,
      title: z.string(),
      description: z.string(),
      steps: z.string(),
      files: z.array(z.object({ path: z.string(), change: z.enum(['new', 'changed', 'same']) })),
      replaces: z.string().nullable(),
      replacesTitle: z.string().nullable(),
      everyoneHas: z.enum(['this', 'another']).nullable(),
      createdAt: z.string(),
    }),
  ),
}) as unknown as ZodType<SkillsOffersOutput>;

export const SkillsAnswerOfferOutputSchema = z.object({
  status: z.enum(['saved', 'declined', 'already-answered', 'refused']),
  skillId: z.string().optional(),
  code: z
    .enum(['forbidden', 'invalid-title', 'invalid-description', 'invalid-steps', 'title-taken', 'changed', 'unsafe', 'unchecked', 'invalid-payload'])
    .optional(),
  reason: z.string().optional(),
  category: z.string().optional(),
}) as unknown as ZodType<SkillsAnswerOfferOutput>;

// ---- Sharing --------------------------------------------------------------
//
// A person shares one of their skills with everyone (`skills:share`), and an admin
// reads the whole of it (`skills:share-requests`, and its files over HTTP) and says
// yes or no (`skills:answer-share`). `skills:stop-sharing` takes it back. All four
// are for the host's own pages, which know who is signed in; no runner can call
// them. Alternate impl: the same four over a company's document store, where a yes
// moves a page into a shared folder.
//
// The text is untrusted, whoever wrote it, and a yes makes every agent follow it.
// Show it as text, and never log it.

export interface SkillsShareInput {
  userId: string;
  /** As the host knows it, never as a page says it. An admin's own skill doesn't wait. */
  isAdmin: boolean;
  /** One of this person's own skills. */
  skillId: string;
  /** The version they were looking at (`SkillPageData.revision`). Another one isn't shared. */
  revision?: string;
  /**
   * Everyone's version as they were shown it (`SharePreview.replacesVersion`). Left out or null, they were
   * shown none. Only an admin's counts: what anybody else shares is held next to everyone's by the admin.
   */
  replacesVersion?: string | null;
  /** The answer they got before, and share it in spite of. A worse one than that is still given. */
  anyway?: 'unsafe' | 'unchecked';
}
/**
 * `changed`: it isn't the version they were shown any more. `too-many`: this
 * person has as many waiting as they may. For an admin only, whose skill nobody
 * else reads first: `unsafe`, the safety check has a warning, and `unchecked`,
 * it couldn't look at all of it. A skill that isn't there throws `not-found`, and
 * one that isn't theirs to share `forbidden`.
 */
export interface SkillsShareOutput {
  status: 'waiting' | 'shared' | 'name-taken' | 'changed' | 'too-many' | 'unsafe' | 'unchecked';
  /** With `changed`: which of the two did, their own skill or everyone's version of it. */
  what?: 'own' | 'everyones';
  /** With `name-taken`: who shared the one that has the name, if anyone. */
  takenBy?: string;
  /** With `name-taken`: what that one is called. */
  title?: string;
  /** With `unsafe`: the kind of warning. */
  category?: string;
}

export interface SkillsStopSharingInput {
  userId: string;
  /** As the host knows it. An admin can stop the sharing of a colleague's skill too. */
  isAdmin: boolean;
  /** As this person's own list has it. */
  skillId: string;
  /** Take back only what they asked an admin. What everyone has stays. */
  onlyRequest?: boolean;
}
export interface SkillsStopSharingOutput {
  /** `changed`: with `onlyRequest`, nothing was waiting any more. */
  status: 'stopped' | 'changed';
}

/** A file of a skill somebody shares, next to what everyone's version has. `removed`: only that one has it. */
export interface ShareFile {
  path: string;
  change: 'new' | 'changed' | 'same' | 'removed';
}

/** What sharing a skill publishes, next to what everyone has now. */
export interface ShareComparison {
  title: string;
  description: string;
  steps: string;
  /** By path. */
  files: ShareFile[];
  /** The connectors it names. An id we have no name for stands for itself. */
  worksWith: string[];
  /** What everyone has now, when this changes it. All null for a new skill. */
  replacesTitle: string | null;
  replacesDescription: string | null;
  replacesSteps: string | null;
  replacesWorksWith: string[] | null;
  /** Which version that is. Opaque. Send it back with a yes, which is refused once everyone has another one. */
  replacesVersion: string | null;
}

/** GET /api/skills/:id/share, for its author. What is in the files is at GET /api/skills/:id/share/files. */
export interface SharePreview extends ShareComparison {
  /** Which version of their own skill this is, as `SkillPageData.revision`. */
  revision: string;
}

/** A skill somebody wants to share, as it was when they asked. A yes publishes exactly this. */
export interface ShareRequest extends ShareComparison {
  requestId: string;
  /** Which skill it is about. Opaque: two requests with the same one are two versions of one skill. */
  aboutSkill: string;
  /** Who asks. Null when they are gone, or have no name. */
  author: string | null;
  /**
   * Whose files can't be opened right now: this one's, or those of everyone's version, which it can't be held
   * next to then. `files` is empty then, and a yes is refused. What is in them otherwise is at
   * GET /api/skill-share-requests/:requestId/files.
   */
  unreadable: 'request' | 'everyones' | null;
  /** What the safety check says about it, or that it couldn't look at all of it, in words for a person. Or null. */
  warning: string | null;
  /** The company's skill that has this name already. A yes is refused while it does. */
  nameTaken: NameTaken | null;
  createdAt: string;
}
export type SkillsShareRequestsInput = Record<string, never>;
export interface SkillsShareRequestsOutput {
  /** The one that has waited longest first. */
  requests: ShareRequest[];
}

export interface SkillsAnswerShareInput {
  requestId: string;
  adminUserId: string;
  answer: 'yes' | 'no';
  /** `ShareRequest.replacesVersion`, with a yes. Left out, it stands for a new skill. */
  replacesVersion?: string | null;
}
/**
 * `name-taken`, `changed` (everyone has another version by now) and `unreadable`
 * (its files can't be opened, or everyone's) leave it waiting. A request that never was throws
 * `not-found`.
 */
export interface SkillsAnswerShareOutput {
  status: 'shared' | 'declined' | 'already-answered' | 'name-taken' | 'changed' | 'unreadable';
  /** With `already-answered`: what happened to it. */
  why?: 'answered' | 'asked-again' | 'taken-back';
  /** With `unreadable`, as `ShareRequest.unreadable`. */
  whose?: 'request' | 'everyones';
  /** With `name-taken`. */
  title?: string;
  takenBy?: string;
}

/** An admin said no to this. Only for its author, until they have seen it. */
export interface ShareRefusal {
  requestId: string;
  title: string;
  /** It was a change to a skill everyone has. They keep the earlier version. */
  wasChange: boolean;
}

export const SkillsShareOutputSchema = z.object({
  status: z.enum(['waiting', 'shared', 'name-taken', 'changed', 'too-many', 'unsafe', 'unchecked']),
  what: z.enum(['own', 'everyones']).optional(),
  takenBy: z.string().optional(),
  title: z.string().optional(),
  category: z.string().optional(),
}) as unknown as ZodType<SkillsShareOutput>;

export const SkillsStopSharingOutputSchema = z.object({
  status: z.enum(['stopped', 'changed']),
}) as unknown as ZodType<SkillsStopSharingOutput>;

export const SkillsShareRequestsOutputSchema = z.object({
  requests: z.array(
    z.object({
      requestId: z.string(),
      aboutSkill: z.string(),
      title: z.string(),
      author: z.string().nullable(),
      description: z.string(),
      steps: z.string(),
      files: z.array(z.object({ path: z.string(), change: z.enum(['new', 'changed', 'same', 'removed']) })),
      worksWith: z.array(z.string()),
      replacesTitle: z.string().nullable(),
      replacesDescription: z.string().nullable(),
      replacesSteps: z.string().nullable(),
      replacesWorksWith: z.array(z.string()).nullable(),
      replacesVersion: z.string().nullable(),
      unreadable: z.enum(['request', 'everyones']).nullable(),
      warning: z.string().nullable(),
      nameTaken: z.object({ title: z.string(), by: z.string().nullable() }).nullable(),
      createdAt: z.string(),
    }),
  ),
}) as unknown as ZodType<SkillsShareRequestsOutput>;

export const SkillsAnswerShareOutputSchema = z.object({
  status: z.enum(['shared', 'declined', 'already-answered', 'name-taken', 'changed', 'unreadable']),
  why: z.enum(['answered', 'asked-again', 'taken-back']).optional(),
  whose: z.enum(['request', 'everyones']).optional(),
  title: z.string().optional(),
  takenBy: z.string().optional(),
}) as unknown as ZodType<SkillsAnswerShareOutput>;

// `skills:move-to-shared` — the one-time move from skills an agent had to skills
// people and the company have. Host-only: @ax/agents calls it after its start,
// with what only it knows about each agent. Alternate impl: the same move into a
// company's own document store.
//
// Ask with `planOnly` first and keep the connectors. A skill brings none any
// more, and once drafts have moved nobody can tell which agent had them.
export interface SkillsMoveToSharedInput {
  agents: Array<{
    agentId: string;
    /** The one person it belongs to. Null when a team does. */
    ownerUserId: string | null;
    /** Anyone but that person can use it. Only a clear `false` means nobody else can. */
    usedByOthers: boolean;
    /** Tells two different skills of one person apart when they have the same name. */
    displayName: string;
    /** The skills attached to the agent itself. */
    skillIds: string[];
  }>;
  /** Change nothing, and say what would happen. */
  planOnly?: boolean;
  /** Once aborted, it stops between two writes. The rest waits for the next call. */
  signal?: AbortSignal;
}
export interface SkillsMoveToSharedOutput {
  /** With `planOnly`, the connectors each agent has only because a skill of its names them. */
  connectors: Array<{
    agentId: string;
    connectorId: string;
    /** No person or admin wrote a skill that names it, only an agent. */
    onlyFromDraft: boolean;
    /**
     * The owner, when only what is theirs brought it: a skill of their own, or
     * one they attached. The agent may get it only while nobody else uses it.
     * Null when it came with a company skill, which works for everyone there.
     */
    onlyForUserId: string | null;
  }>;
  /**
   * With `planOnly`, the ones a person had there through skills of their own,
   * and the agent doesn't get: because others use it (`others-use-agent`), or
   * because it isn't that person's agent (`another-person`).
   */
  leftOut: Array<{
    agentId: string;
    connectorId: string;
    reason: 'others-use-agent' | 'another-person';
  }>;
  /** Drafts that became their person's skill, or would. */
  skillsMoved: number;
  /** Skills that can't be moved or renamed, now or later: nobody can read their manifest. */
  skipped: number;
  /** Writes that failed. Call again until it says 0. */
  failed: number;
}

export const SkillsMoveToSharedOutputSchema = z.object({
  connectors: z.array(
    z.object({
      agentId: z.string(),
      connectorId: z.string(),
      onlyFromDraft: z.boolean(),
      onlyForUserId: z.string().nullable(),
    }),
  ),
  leftOut: z.array(
    z.object({
      agentId: z.string(),
      connectorId: z.string(),
      reason: z.enum(['others-use-agent', 'another-person']),
    }),
  ),
  skillsMoved: z.number(),
  skipped: z.number(),
  failed: z.number(),
}) as unknown as ZodType<SkillsMoveToSharedOutput>;

// `skills:scan` — the safety scan of a skill's text (TASK-74): one authoritative
// scanner, @ax/validator-skill. What a hit means is up to the caller. An agent's
// offer is refused, and a person is warned. A missing, failing or half-done scan
// stops nobody from writing a skill, and an admin is told about it before a skill
// goes to everyone. Alternate impl: a company's own content filter behind an API.
export interface SkillsScanInput {
  /** Names it in a log line, and nothing else. Never a skill's own id, which is made from its title. */
  skillId: string;
  manifestYaml: string;
  bodyMd: string;
  files: BundleFile[];
}
export interface SkillsScanOutput {
  /** 'clean' = no safety concern; 'hit' = one, of this `category`. `reason` may quote the text: never show or log it. */
  verdict: 'clean' | 'hit';
  reason?: string;
  /**
   * The kind of concern, for a caller with words of its own. Ours says `instruction-override`,
   * `credential-exfiltration`, `obfuscation` or `llm`. Expect others, and none.
   */
  category?: string;
  /** Only with 'clean': it found nothing, and couldn't look at all of the text. Asking again may do better. */
  incomplete?: true;
  /**
   * Only with 'clean': all that is set up has looked, and more could be set up later. Enough to go on,
   * and not to be kept. Ours says it while there is no model to ask.
   */
  provisional?: true;
}

export const SkillsScanOutputSchema = z.object({
  verdict: z.union([z.literal('clean'), z.literal('hit')]),
  reason: z.string().optional(),
  category: z.string().optional(),
  incomplete: z.literal(true).optional(),
  provisional: z.literal(true).optional(),
}) as unknown as ZodType<SkillsScanOutput>;
