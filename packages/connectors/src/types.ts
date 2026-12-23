import { z, type ZodType } from 'zod';
import type {
  Capabilities,
  McpServerSpec,
  PackagesSpec,
  ServiceDescriptor,
} from '@ax/skills-parser';
// Type-only import of the derived plan entry — no runtime cycle (types are
// erased; credential-plan.ts imports the domain types from here).
import type { CredentialPlanEntry } from './credential-plan.js';
import type { ToolNamespaceEntry } from './tool-namespace.js';

/**
 * @ax/connectors public types.
 *
 * Per Invariant I1, no field name in this file encodes a particular backend
 * (no `pg_`, `sha`, `bucket`, `pod_name`, …). The canonical alternate impl we
 * keep in mind is `@ax/connectors-sqlite` for single-replica dev — it would
 * register the same `connectors:*` service hooks with these exact shapes.
 *
 * Mechanism-agnostic by construction: a connector's BACKING mechanism (MCP
 * over http, a CLI package, a direct API) lives ONLY inside the
 * `Capabilities` spec (allowedHosts / credentials / mcpServers / packages).
 * The connector's own first-class fields — `keyMode` / `usageNote` — are
 * storage-agnostic, so no `transport` / `command` / `stdio`
 * / `url` / `mcp` ever appears as a first-class hook field. A subscriber keys
 * off the connector `id` + its declared `credentials` / `allowedHosts`, never
 * off "is this MCP?" — the backing mechanism can change without the connector's
 * identity changing.
 */

// ---------------------------------------------------------------------------
// Capabilities — single source of truth lives in @ax/skills-parser (I4).
//
// TASK-90 lifted the neutral `Capabilities` shape out of the skill manifest
// into the dependency-free `@ax/skills-parser` parser package precisely so a
// connector can reference the SAME shape WITHOUT a cross-plugin runtime import
// (Invariant I2 — type-only imports are allowed; runtime imports are not). We
// TYPE-import the interface and re-declare the zod validator LOCALLY below, so
// no runtime edge to @ax/skills-parser is created.
// ---------------------------------------------------------------------------
export type { Capabilities, McpServerSpec, PackagesSpec, ServiceDescriptor };

/**
 * An OAuth credential slot — `server` names the mcpServers[] entry whose
 * resource URL is the OAuth protected resource. Pinned client fields are
 * optional (DCR is the default path). No backend vocabulary: `.strict()` on
 * the zod schema rejects smuggled transport/command/url fields.
 */
export interface OAuthCapabilitySlot {
  slot: string;
  kind: 'oauth';
  server: string;
  scopes?: string[];
  clientId?: string;
  clientRegistration?: 'auto' | 'cimd' | 'dcr' | 'custom';
  clientSecretRef?: string;
  authServerUrl?: string;
  tokenUrl?: string;
}

/**
 * What an OAuth slot's optional fields MEAN when they are absent — the one
 * place this package spells it out:
 *   - `clientRegistration` absent → `'custom'` when a `clientId` is pinned,
 *     else `'auto'` (the sign-in flow reads it the same way);
 *   - `scopes` absent → `[]`, and an empty list asks for nothing explicit
 *     either way (the flow falls back to what the resource advertises).
 *
 * Returns the slot with those defaults written in, so two slots that differ
 * only by spelling a default out (or leaving it out) normalize to the same
 * value, while a real change of either value stays a difference. Pure; the
 * input is not modified.
 *
 * The runtime meaning this mirrors lives in @ax/mcp-oauth `routes.ts` (no
 * cross-plugin import, so it is restated here): `registration:
 * slot.clientRegistration ?? (slot.clientId ? 'custom' : 'auto')` and
 * `slot.scopes?.join(' ') || discoveredScope`. Keep the two in step — but the
 * owner-only guard in `admin-routes.ts` does NOT rely on this for security: a
 * non-owner admin's save always writes the stored reach back, so a mismatch
 * here can only produce a wrong 200/403 answer, not a changed connector.
 */
export function withOAuthSlotDefaults(slot: OAuthCapabilitySlot): OAuthCapabilitySlot {
  return {
    ...slot,
    // Truthiness, not `!== undefined`: an empty clientId pins nothing.
    clientRegistration: slot.clientRegistration ?? (slot.clientId ? 'custom' : 'auto'),
    scopes: slot.scopes ?? [],
  };
}

/**
 * {@link withOAuthSlotDefaults} applied to every OAuth slot in a Capabilities
 * (top-level `credentials` and each server's `credentials`). Other slots and
 * fields pass through unchanged. For comparing two capability sets by
 * meaning, never for storing (a stored row keeps what its author wrote).
 */
export function withCapabilityDefaults(caps: Capabilities): Capabilities {
  const slots = (list: CapabilitySlot[]): CapabilitySlot[] =>
    list.map((s) => (s.kind === 'oauth' ? withOAuthSlotDefaults(s) : s));
  return {
    ...caps,
    credentials: slots(caps.credentials as CapabilitySlot[]),
    mcpServers: caps.mcpServers.map((server) => ({
      ...server,
      credentials: slots(server.credentials as CapabilitySlot[]),
    })),
  } as Capabilities;
}

/**
 * A credential slot declared inside a connector's Capabilities. Either an
 * API-key slot (back-compat with existing connectors) or an OAuth slot (new
 * for MCP connectors that use the OAuth authorization flow). Replaces the
 * @ax/skills-parser CapabilitySlot (which is api-key-only) for all
 * @ax/connectors consumers.
 */
export type CapabilitySlot =
  | { slot: string; kind: 'api-key'; description?: string; account?: string; headerName?: string; server?: string }
  | OAuthCapabilitySlot;

/**
 * Local zod validator for the type-imported {@link Capabilities} shape. The
 * connector store NEVER trusts the JSONB column blindly — it parses on write
 * AND on read (the same don't-trust-the-DB posture as @ax/conversations'
 * ContentBlock column). Re-declaring the schema here keeps it a TYPE-only
 * dependency on @ax/skills-parser (no runtime cross-plugin import). The write
 * funnels parse with {@link CapabilitiesWriteSchema} instead: the same shape,
 * with every list bounded by {@link CAPABILITY_WRITE_LIMITS}.
 *
 * Cast to `ZodType<Capabilities>` (not `satisfies`): zod's `.optional()` infers
 * `field?: T | undefined`, which `exactOptionalPropertyTypes: true` won't prove
 * directly assignable to the interface's `field?: T`. The structure matches;
 * `oauth-slot.test.ts` round-trips real specs through it, and
 * `capability-limits.test.ts` pins the read/write pair. (Same pattern as
 * @ax/skills' return schemas.)
 */
// Each connector owns its own key(s): there is NO share-by-service `account`
// tag. A slot's vault ref is keyed by the connector id (see credential-plan.ts).
// `account` is deliberately ABSENT from the api-key schema, so a legacy `account`
// field on stored JSONB is STRIPPED on read (zod drops unknown keys on non-strict
// objects) — the read path can therefore never resurrect the old shared-key
// behaviour. NOTE: the api-key variant deliberately does NOT use `.strict()` to
// preserve that silent-strip behaviour for legacy `account` field on stored rows.
const ApiKeySlotSchema = z.object({
  slot: z.string(),
  kind: z.literal('api-key'),
  description: z.string().optional(),
  headerName: z.string().max(64).regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/)
    .refine((name) => !['host', 'content-length', 'transfer-encoding', 'connection', 'cookie', 'set-cookie', 'proxy-authorization', 'proxy-connection', 'upgrade', 'trailer', 'te', 'content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id'].includes(name.toLowerCase()), 'This header is managed by the transport.').optional(),
  server: z.string().optional(),
});

/**
 * TASK-945: the most entries each capability list may carry on WRITE
 * (`connectors:upsert`, `connectors:install-authored`). Never applied on
 * read: CapabilitiesSchema also parses every stored row, and a row that fails
 * it can't be opened, edited or deleted (the TASK-712 rule).
 *
 * 64 hosts, 32 credential slots and 8 MCP servers are the sandbox wire's own
 * per-entry limits (@ax/sandbox-protocol InstalledSkillSchema). A connector
 * becomes one entry, so a bigger list could never reach a sandbox. An MCP
 * server's own hosts and slots use the same numbers. Packages (per npm/pypi
 * list) and OAuth scopes (per slot) have no downstream limit; real connectors
 * carry 1-5 packages and request up to about 50 scopes.
 */
export const CAPABILITY_WRITE_LIMITS = {
  allowedHosts: 64,
  credentials: 32,
  mcpServers: 8,
  packages: 64,
  scopes: 128,
} as const;

/** `z.array(item)`, bounded by `max` when a write limit applies. */
function list<T extends z.ZodTypeAny>(item: T, max: number | undefined): z.ZodArray<T> {
  return max === undefined ? z.array(item) : z.array(item).max(max);
}

/**
 * One shape, two schemas: {@link CapabilitiesSchema} (no limits) and
 * {@link CapabilitiesWriteSchema} ({@link CAPABILITY_WRITE_LIMITS}). One
 * factory builds both, so their shapes can't drift apart. Each list goes
 * through `list()`; `services` keeps its own limits in both. An array over
 * its `.max()` is refused right after its size issue, before any element is
 * parsed.
 */
function makeCapabilitiesSchema(
  limits: Partial<typeof CAPABILITY_WRITE_LIMITS>,
): ZodType<Capabilities> {
  // OAuth slot: `server` names the mcpServers[] entry whose `url` is the OAuth
  // resource. Pinned client fields are optional (DCR is the default path). No
  // backend vocabulary leaks — `.strict()` rejects smuggled transport/command/url.
  const OAuthSlotSchema = z
    .object({
      slot: z.string(),
      kind: z.literal('oauth'),
      server: z.string(),
      scopes: list(z.string(), limits.scopes).optional(),
      clientId: z.string().optional(),
      clientRegistration: z.enum(['auto', 'cimd', 'dcr', 'custom']).optional(),
      clientSecretRef: z.string().optional(),
      authServerUrl: z.string().url().optional(),
      tokenUrl: z.string().url().optional(),
    })
    .strict();

  const CapabilitySlotSchema = z.discriminatedUnion('kind', [
    ApiKeySlotSchema,
    OAuthSlotSchema,
  ]);

  const McpServerSpecSchema = z.object({
    name: z.string(),
    transport: z.literal('http'),
    url: z.string().optional(),
    allowedHosts: list(z.string(), limits.allowedHosts),
    credentials: list(CapabilitySlotSchema, limits.credentials),
  });

  const PackagesSpecSchema = z.object({
    npm: list(z.string(), limits.packages),
    pypi: list(z.string(), limits.packages),
  });

  return z.object({
    allowedHosts: list(z.string(), limits.allowedHosts),
    credentials: list(CapabilitySlotSchema, limits.credentials),
    mcpServers: list(McpServerSpecSchema, limits.mcpServers),
    packages: PackagesSpecSchema,
    // Optional on ingress (legacy rows + existing callers omit it); the schema
    // defaults it to `[]` so a parsed Capabilities always carries `services`.
    services: z.array(ServiceDescriptorSchema).max(SERVICES_MAX).default([]),
    // Absent means 'always'. Only 'on-demand' may carry more than
    // ALWAYS_ON_SERVICES_MAX services.
    servicesMode: z.enum(['always', 'on-demand']).optional(),
  }).superRefine((caps, ctx) => {
    if (caps.servicesMode !== 'on-demand' && caps.services.length > ALWAYS_ON_SERVICES_MAX) {
      ctx.addIssue({
        code: z.ZodIssueCode.too_big,
        type: 'array',
        maximum: ALWAYS_ON_SERVICES_MAX,
        inclusive: true,
        path: ['services'],
        message: `at most ${ALWAYS_ON_SERVICES_MAX} always-on services (got ${caps.services.length})`,
      });
    }
  }) as unknown as ZodType<Capabilities>;
}

// TASK-150 — the neutral dev-service descriptor. Canonical shape lives in
// @ax/skills-parser (`ServiceDescriptorSchema`); re-declared LOCALLY here so the
// store's CapabilitiesSchema round-trips `services` while keeping the
// @ax/skills-parser import TYPE-only (I2 — same stance as the McpServerSpec
// re-declaration above). `.strict()` rejects smuggled backend vocabulary (I2);
// the digest-pin regex enforces I8. The store stores this verbatim; the wire
// (@ax/sandbox-protocol) and @ax/validator-service re-validate independently.
const ServicePortSchema = z.number().int().min(1).max(65535);
const HealthcheckSchema = z.union([
  z.object({ kind: z.literal('tcp'), port: ServicePortSchema }).strict(),
  z
    .object({
      kind: z.literal('exec'),
      command: z.array(z.string().max(256)).min(1).max(16),
    })
    .strict(),
]);
const ServiceArgvSchema = z.array(z.string().max(4096)).max(32);
const ServicePositiveInt = z.number().int().positive();
// Same rule as @ax/skills-parser's isSafeWritablePath (kept in step by hand).
function isSafeWritablePath(p: string): boolean {
  if (!p.startsWith('/')) return false;
  const segs = p.split('/').slice(1);
  const real = segs.filter((s) => s !== '');
  if (real.length === 0) return false; // bare "/"
  if (segs.some((s) => s === '.' || s === '..')) return false;
  return !['proc', 'sys', 'dev'].includes(real[0]!);
}
const ServiceSizeRangeSchema = z
  .object({ request: ServicePositiveInt, limit: ServicePositiveInt })
  .strict()
  .refine((r) => r.request <= r.limit, { message: 'request must not exceed limit' });
const ServiceDescriptorSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    // Same pattern as @ax/skills-parser's DIGEST_PINNED_IMAGE_RE (see why there): accepts what `.+` did, in linear time.
    image: z.string().regex(/.@sha256:[0-9a-f]{64}$/),
    ports: z.array(ServicePortSchema).max(16),
    env: z.record(z.string().max(256), z.string().max(2048)).superRefine((rec, ctx) => {
      if (Object.keys(rec).length > 32) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `env may declare at most 32 entries, got ${Object.keys(rec).length}`,
        });
      }
    }),
    healthcheck: HealthcheckSchema.optional(),
    writablePaths: z
      .array(z.string().max(256).refine(isSafeWritablePath, 'writablePaths entries must be absolute, not / or under /proc /sys /dev, with no . or .. segments'))
      .max(16)
      .default([]),
    command: ServiceArgvSchema.optional(),
    entrypoint: ServiceArgvSchema.optional(),
    job: z.boolean().optional(),
    publishedPorts: z
      .array(z.object({ published: ServicePortSchema, target: ServicePortSchema }).strict())
      .max(16)
      .optional(),
    resources: z
      .object({
        cpuMillis: ServiceSizeRangeSchema.optional(),
        memoryMiB: ServiceSizeRangeSchema.optional(),
      })
      .strict()
      .optional(),
    storageMiB: ServicePositiveInt.optional(),
  })
  .strict();

/** The store's copy of the descriptor grammar, exported for the A6 drift test
 *  (service-descriptor-drift.test.ts); not part of any hook payload. */
export const ConnectorServiceDescriptorSchema = ServiceDescriptorSchema;

/** Mirrors SERVICES_MAX / ALWAYS_ON_SERVICES_MAX in @ax/skills-parser. */
const SERVICES_MAX = 16;
const ALWAYS_ON_SERVICES_MAX = 8;

/** Reads and return schemas: the CAPABILITY_WRITE_LIMITS list bounds don't
 *  apply, so every stored row parses. `services` keeps its own caps here too
 *  (16, and 8 unless on-demand), as it always has on read. */
export const CapabilitiesSchema = makeCapabilitiesSchema({});
/** The write funnels only: the same shape, every untrusted list bounded. */
export const CapabilitiesWriteSchema = makeCapabilitiesSchema(CAPABILITY_WRITE_LIMITS);

// ---------------------------------------------------------------------------
// Domain types — exposed on hook payloads.
// ---------------------------------------------------------------------------

/**
 * Whose key the connect flow uses (design "Connector keyMode"):
 *   - `personal`  — each user supplies their own key; everyone acts as
 *                   themselves (per-user data: my Gmail, my Drive).
 *   - `workspace` — an admin supplies ONE key; every allowed agent spends it
 *                   as a shared service identity (org-wide Salesforce).
 */
export type KeyMode = 'personal' | 'workspace';

/**
 * The first-class Connector object: authenticated ACCESS to a data source,
 * mechanism hidden. `{ id, name, description, usageNote, keyMode }` plus the
 * neutral {@link Capabilities} spec. Every connector is shared (SIGNINS-9):
 * any signed-in user can see it and attach it to an agent.
 */
export interface Connector {
  /** Whether the requesting user owns this definition and may edit it. */
  canEdit?: boolean;
  /** Skip legacy implicit owner attachment; only an explicit attachment reaches an agent. */
  requiresAttachment?: boolean;
  /** Stable connector identity (slug). Frozen for the connector's lifetime. */
  id: string;
  name: string;
  description: string;
  /**
   * Light "how to use me" blurb — mirrors how an MCP server self-describes its
   * tools, so connecting a service yields a working capability out of the box
   * (design decision option b). Empty string when none.
   */
  usageNote: string;
  keyMode: KeyMode;
  /**
   * The mechanism-agnostic fill (allowedHosts / credentials / mcpServers /
   * packages). The ONLY place backing-mechanism vocabulary lives.
   */
  capabilities: Capabilities;
  /** ISO-8601. */
  createdAt: string;
  /** ISO-8601. */
  updatedAt: string;
}

/**
 * Metadata-only descriptor for list views — omits the `capabilities` spec so a
 * list query stays cheap and the UI's mechanism detail stays behind "Advanced"
 * (it fetches the full connector via `connectors:get` on demand).
 */
export interface ConnectorSummary {
  /** Whether the requesting user owns this definition and may edit it. */
  canEdit?: boolean;
  /** Skip legacy implicit owner attachment; only an explicit attachment reaches an agent. */
  requiresAttachment?: boolean;
  id: string;
  name: string;
  description: string;
  usageNote: string;
  keyMode: KeyMode;
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Hook I/O — the inter-plugin API. Every field is storage- and mechanism-
// agnostic. The untrusted backing-mechanism vocabulary appears ONLY inside the
// `capabilities` spec object, never as a first-class field here.
// ---------------------------------------------------------------------------

export interface ListInput {
  userId: string;
}
export interface ListOutput {
  connectors: ConnectorSummary[];
}

export interface GetInput {
  userId: string;
  connectorId: string;
}
export interface GetOutput {
  connector: Connector;
  /**
   * Who owns the returned definition (the row's owner, not the requester).
   * Host-internal: the admin routes use it to act on the owner's row when an
   * admin edits a shared connector someone else defined. Never serialized to
   * a browser — routes send `connector` only.
   */
  ownerUserId: string;
}

export interface UpsertInput {
  userId: string;
  connectorId: string;
  name: string;
  description?: string;
  usageNote?: string;
  keyMode: KeyMode;
  capabilities: Capabilities;
  /** Refuse (`connector-id-taken`) a NEW connector whose id another owner holds live. */
  requireUniqueId?: boolean;
  /**
   * Slice 2c — create only: refuse (`connector-id-taken`) when the CALLER
   * already owns a live connector with this id, instead of updating it. The
   * admin POST route sets it, so creating a connector from an agent's request
   * can never overwrite an existing one (edits are a PATCH).
   */
  createOnly?: boolean;
  /**
   * Edit only: refuse (`not-found`) instead of creating — or resurrecting a
   * deleted — connector. An edit that lost a race with a delete must not bring
   * the connector back.
   */
  updateOnly?: boolean;
}
export interface UpsertOutput {
  connector: Connector;
  /** True iff this call created a new connector (vs. updating an existing one). */
  created: boolean;
}

export interface DeleteInput {
  userId: string;
  connectorId: string;
  /**
   * Whether the caller is authorized to purge GLOBAL-scope (shared/company)
   * credentials as part of the delete. Omitted/false ⟹ global-scope refs and
   * agents' keys are LEFT INTACT (nothing is stored per person any more, so
   * there is no caller-owned row to purge). A global (company) key is shared
   * infrastructure — owner-independent, keyed by the connector id — so only an
   * admin may tombstone it on delete. Routes pass `actor.isAdmin`. This is the
   * security boundary that stops a non-admin who somehow owns a workspace
   * connector (e.g. via the authored-connector approve path, which the HTTP
   * keyMode gate doesn't cover) from wiping a company key. Storage-agnostic:
   * a granted capability flag, no backend vocabulary.
   */
  purgeGlobal?: boolean;
}
export interface DeleteOutput {
  deleted: boolean;
}

/**
 * Payload of the `connectors:deleted` SUBSCRIBER event, fired by
 * `connectors:delete` after a connector is actually removed (`deleted: true`
 * and the row was live). Lets other plugins reclaim per-tool state keyed on the
 * connector's tool namespaces (e.g. `@ax/tool-policy` verdict rows) without this
 * plugin knowing they exist.
 *
 * `toolNamespaces` is the same shape `connectors:resolve` returns, derived from
 * the row OWNER before the delete, so a subscriber can match the exact
 * namespaces it was handed earlier. No owner/user field rides the payload (the
 * namespace already encodes the owner) and nothing here is storage-specific.
 * Empty for a connector with no MCP servers. Best-effort: subscriber failures
 * never fail the delete.
 *
 * `idStillLive` (agent-owned sign-ins slice 2b) — whether ANY live connector
 * (any owner) still carries `connectorId` after this delete.
 * Connector ids are not unique across owners, so a subscriber that keys state
 * on the id alone (an agent's attachment, a reconnect marker) must drop it only
 * when this is false. Computed after the delete commits; when the check itself
 * fails it is reported as `true` (keep data when unsure).
 */
export interface ConnectorDeletedEvent {
  connectorId: string;
  toolNamespaces: ToolNamespaceEntry[];
  idStillLive: boolean;
}

/**
 * `connectors:live-ids` (agent-owned sign-ins slice 2b) — which of these ids
 * does at least one live connector, of ANY owner, still carry? For a plugin
 * that holds id-keyed state (agents' attachments) to drop references to ids
 * that no longer exist, e.g. in a boot sweep. Host-internal: no HTTP / IPC
 * surface. Answers only ids the caller already named, never lists the
 * registry. Each id must match the connector-id grammar; at most
 * `LIVE_IDS_MAX` per call.
 */
export interface LiveIdsInput {
  connectorIds: string[];
}
export interface LiveIdsOutput {
  /** The subset of the input still live, deduped. */
  live: string[];
}
export const LIVE_IDS_MAX = 500;

/**
 * Payload of the `connectors:tool-namespaces-changed` SUBSCRIBER event
 * (TASK-752), fired by `connectors:upsert` when an edit changed which
 * namespaces a LIVE connector's MCP servers live under — a server was renamed
 * (its namespace is a hash of its name) or removed — or kept a server's name
 * but pointed it at a different endpoint (TASK-755). Lets plugins that key
 * per-tool state on a namespace (`@ax/tool-policy` verdict rows) move it to
 * the new namespace or drop it, instead of leaving it orphaned or handing it
 * to a different service.
 *
 * `renamed` pairs the old entry with the new one for a server that is the same
 * server under a new name; `removed` lists entries whose per-tool state must be
 * dropped: the server is gone, OR it kept its name (so the namespace is still
 * live) but now reaches a different endpoint. A subscriber must treat `removed`
 * as "forget what you stored here", not as "this namespace no longer exists". Same
 * entry shape as `connectors:deleted`; no owner field (the namespace encodes
 * it). Not fired for a create, or when nothing moved. Best-effort: subscriber
 * failures never fail the upsert.
 */
export interface ConnectorToolNamespacesChangedEvent {
  connectorId: string;
  renamed: Array<{ from: ToolNamespaceEntry; to: ToolNamespaceEntry }>;
  removed: ToolNamespaceEntry[];
}

/**
 * Resolve a connector id to its mechanism-agnostic spec descriptor — the
 * future routing entry point (a credential-proxy / sandbox-spawn caller will
 * resolve a connector to its declared credentials + allowedHosts + backing
 * mechanism here, instead of reading the skill's capability block). Distinct
 * from `connectors:get` so the routing surface can evolve (e.g. union shared
 * + catalog connectors) without widening the management read.
 */
export interface ResolveInput {
  userId: string;
  connectorId: string;
}
export interface ResolveOutput {
  id: string;
  keyMode: KeyMode;
  /**
   * The connector's "how to use me" blurb. Storage-agnostic, model-facing text
   * (not management chrome like name/description) — the orchestrator folds it
   * into the connector's synthetic SKILL.md body so the agent learns how to use
   * the connector. Empty string when the owner left it blank, in which case the
   * orchestrator falls back to a generic blurb. MUST be carried here: it's the
   * resolve path for owner-owned / per-agent-attached connectors, so dropping it
   * silently strips every such connector's instructions.
   */
  usageNote: string;
  /** The mechanism-agnostic fill the resolver routes on. */
  capabilities: Capabilities;
  /**
   * The derived credential plan (TASK-96 — reach-by-attachment). One entry per
   * declared credential slot, mapping the connector's `keyMode` to the credential
   * SCOPE the key attaches to (`personal` → `user`, `workspace` → `global`) and
   * the deterministic `account:<service>` vault ref. The connect flow / future
   * credential-proxy router uses this to know whose key to prompt for / spend.
   * Empty when the connector declares no credential slots. Storage-agnostic —
   * `scope` is the neutral credential-scope contract, not backend vocabulary.
   */
  credentialPlan: CredentialPlanEntry[];
  /**
   * The canonical tool namespace of each MCP server this connector declares —
   * one entry per `capabilities.mcpServers[]` entry, in that order; empty when
   * the connector declares none. The orchestrator materializes each server into
   * the sandbox under its `toolNamespace` (not its spec `name`), so the tool the
   * model calls (`mcp__<toolNamespace>__<tool>`) maps to the permission toolKey
   * `mcp.<toolNamespace>.<tool>` and can never collide with another connector's
   * server of the same name. Derived from the connector ROW owner + id + server
   * name (see `tool-namespace.ts`) — NOT the requesting user and NOT the agent,
   * so a shared connector resolves to the same namespace for everyone.
   * Storage-agnostic: an opaque alias, no backend vocabulary.
   */
  toolNamespaces: ToolNamespaceEntry[];
}

/**
 * TASK-744 — `connectors:tool-labels`: which connector each tool namespace
 * belongs to, so a person reads "Linear · Create issue" instead of the opaque
 * `mcp.c0123456789.create_issue` toolKey (TASK-734).
 *
 * Scope: exactly the connectors `userId` can resolve (`connectors:list`'s set —
 * owned, or an unambiguous shared one), one entry per declared MCP server. A
 * namespace that is not in the answer is NOT the caller's to name: render the
 * tool name alone. That is also the fallback for a connector deleted since the
 * call ran.
 *
 * `name` is the connector's management display name — written by its author
 * (a person, or a model for an approved authored connector), so callers fence
 * it before it reaches a screen. `toolNamespace` is the same opaque alias
 * `connectors:resolve` returns; it is a lookup key, never something to show.
 *
 * TASK-753 — `tools`, when present, is the MCP server's own display title for
 * each of that namespace's tools that has one, as `connectors:describe-tools`
 * last cached it for `userId` (read through @ax/mcp-client's cache-only
 * `connectors:inventory-tool-titles` — this hook never reaches a server).
 * Callers prefer `title` over a humanized `name`. Absent when no title is
 * cached (or no inventory plugin is loaded). `title` is UNTRUSTED third-party
 * text: fence and clamp it before it reaches a screen, exactly like `name`.
 */
export interface ToolLabelsInput {
  userId: string;
}
export interface ToolLabelsOutput {
  connectors: Array<{
    toolNamespace: string;
    connectorId: string;
    name: string;
    tools?: Array<{ name: string; title: string }>;
  }>;
}

/**
 * TASK-808 — TRANSITIONAL. "Set default" (a connector flowing into every one of
 * its owner's agents without an attachment) is retired; what is left of it is a
 * column no code writes any more. These two hooks exist ONLY so `@ax/agents` can
 * convert each still-flagged row into explicit per-agent attachments at boot and
 * then clear the flag. Host-internal (no HTTP / IPC surface). Delete them, and
 * the column's last readers, once a boot has converted every database.
 *
 * `connectors:list-legacy-defaults` — every LIVE flagged row across ALL owners
 * (the conversion has no session user), ordered by (owner, connector id). Bare
 * identities only: the converter resolves the connector through
 * `connectors:resolve` like any other caller.
 */
// Empty by design: the conversion reads the whole table.
export type ListLegacyDefaultsInput = Record<string, never>;
export interface ListLegacyDefaultsOutput {
  connectors: Array<{ ownerUserId: string; connectorId: string }>;
}

/**
 * `connectors:clear-legacy-default` — flip one (owner, connector) row's flag off
 * once its attachments exist. Idempotent: `cleared` is true only when this call
 * actually changed the flag. NOT a user edit, so `updatedAt` is left alone.
 */
export interface ClearLegacyDefaultInput {
  ownerUserId: string;
  connectorId: string;
}
export interface ClearLegacyDefaultOutput {
  cleared: boolean;
}

/**
 * TASK-739 — `connectors:list-effective`: the ONE implementation of an agent's
 * effective connector set. Host-internal (no IPC surface). The orchestrator
 * folds `capabilities` + `toolNamespaces` into the sandbox; the agent connector
 * list UI shows `summary` + `source`.
 *
 * Union, in order, deduped by id (first wins); an id in `exclusions` is
 * skipped in the IMPLICIT source (`legacy-owned`) — an explicit attachment
 * always wins over a stale exclusion:
 *   1. `attached`     — each `attachmentIds` entry the user can resolve; a
 *                       malformed / unknown id is skipped (grants nothing).
 *   2. `legacy-owned` — the user's own connectors that predate explicit
 *                       attachment (`canEdit !== false && requiresAttachment !== true`).
 *
 * TASK-808 — there is no workspace-default source: a connector reaches an agent
 * only by an attachment (or, for a pre-attachment row, as `legacy-owned`).
 *
 * `attachmentIds` / `exclusions` are the agent row's per-agent lists; the caller
 * passes them (this plugin never reads agent state — I2/I4).
 */
export interface ListEffectiveInput {
  userId: string;
  attachmentIds?: string[];
  exclusions?: string[];
}

export type EffectiveConnectorSource = 'attached' | 'legacy-owned';

export interface EffectiveConnectorEntry {
  /** The same metadata-only shape `connectors:list` returns (no capabilities). */
  summary: ConnectorSummary;
  /** Which union source contributed the connector. */
  source: EffectiveConnectorSource;
  /** The mechanism-agnostic fill the orchestrator folds into the session. */
  capabilities: Capabilities;
  /** Same derivation as `connectors:resolve` (row owner + id + server name). */
  toolNamespaces: ToolNamespaceEntry[];
}

export interface ListEffectiveOutput {
  connectors: EffectiveConnectorEntry[];
}

// ---------------------------------------------------------------------------
// Authored-connector drafts (TASK-94 — install_authored_connector + the
// approval gate). The hook fields are FLAT (hosts / slots / packages /
// mcpServers) so the model-authored caller declares its surface without
// nesting a Capabilities object; the handler assembles + validates the
// canonical Capabilities from them. Backing-mechanism vocabulary stays inside
// `mcpServers` (the spec object), never as a first-class field. `status` is
// the gate verdict; a draft is `pending` (zero reach) until a human approves.
// ---------------------------------------------------------------------------

/** A single declared credential slot — public metadata, never a secret. No
 *  share-by-service `account` tag: the key is keyed by the connector id. */
export interface AuthoredConnectorSlot {
  slot: string;
  kind: 'api-key';
  description?: string;
}

/**
 * `install_authored_connector` — an agent submits a connector draft for
 * approval. (owner, agent) come from the trusted host context (the caller
 * passes them; a runner can never author into a foreign namespace because the
 * IPC server stamps them from the bound session — see the IPC seam in TASK-95).
 */
export interface InstallAuthoredInput {
  ownerUserId: string;
  agentId: string;
  connectorId: string;
  name: string;
  /** Direct-API + CLI network reach. */
  hosts: string[];
  /** Declared credential slots (names only — never values). */
  slots: AuthoredConnectorSlot[];
  /** CLI/binary backing (public registries). Defaults to empty. */
  packages?: { npm?: string[]; pypi?: string[] };
  /** MCP backing (http). Defaults to empty. */
  mcpServers?: McpServerSpec[];
  /** Light "how to use me" blurb. Defaults to ''. */
  usageNote?: string;
  keyMode: KeyMode;
}
export interface InstallAuthoredOutput {
  connectorId: string;
  /**
   * `pending` — a freshly installed draft grants zero reach; it waits in the
   * workspace admins' queue until an admin creates the connector (the common
   * case).
   *
   * `active` — the install was a NO-OP because a live connector with
   * this id already exists (TASK-114 re-propose dedup, reshaped in slice 2c).
   * No draft was (re)created; the model learns it is already available to add
   * from Connectors rather than re-proposing it every turn. NOTE: this never
   * grants new reach — it only reports an existing connector.
   */
  status: 'pending' | 'active';
}

/**
 * Slice 2c — one pending proposal in the ADMIN queue (every owner's drafts).
 * `ownerUserId` is who asked and `agentId` the agent that asked for them; both
 * are opaque ids. `updatedAt` is an ISO-8601 timestamp of the latest proposal.
 */
export interface PendingAuthoredProposal {
  ownerUserId: string;
  agentId: string;
  connectorId: string;
  name: string;
  usageNote: string;
  keyMode: KeyMode;
  proposal: Capabilities;
  updatedAt: string;
}

/** `connectors:list-authored-pending-all` — admin use only; takes nothing. */
export type ListAuthoredPendingAllInput = Record<string, never>;
export interface ListAuthoredPendingAllOutput {
  /** Pending proposals whose id is not already live as a connector. */
  drafts: PendingAuthoredProposal[];
}

/** `connectors:clear-authored-by-id` — admin Dismiss: every proposer's draft
 *  with this id. */
export interface ClearAuthoredByIdInput {
  connectorId: string;
}
export interface ClearAuthoredByIdOutput {
  /** How many draft rows were removed (0 when none matched). */
  cleared: number;
}

/**
 * `credentials:authorize-global:account` — the read-authorization seam
 * @ax/credentials consults before it lets an `account:` ref fall through to the
 * GLOBAL (company-wide) scope (TASK-697). Structural mirror of the contract
 * @ax/credentials declares (I2 — no cross-plugin import). Storage- and
 * mechanism-agnostic: a user id and an opaque ref in, a boolean out.
 */
export interface AuthorizeGlobalInput {
  userId: string;
  ref: string;
}
export interface AuthorizeGlobalOutput {
  allowed: boolean;
}

/**
 * `credentials:authorize-agent:account` — the AGENT-scope twin (TASK-711):
 * may `userId` read the credential stored on agent `agentId` for this
 * `account:` ref? Consulted by @ax/credentials before the agent step, and by
 * @ax/mcp-oauth to pick where a team-agent sign-in is stored. Ids and an
 * opaque ref in, a boolean out.
 */
export interface AuthorizeAgentInput {
  userId: string;
  agentId: string;
  ref: string;
  /**
   * TASK-788 — absent (or anything but `'store'`) asks the READ question,
   * which also requires the connector to be effective on the agent for this
   * user. `'store'` asks only "may a sign-in be stored on this agent?" — the
   * sole-definition half — because a sign-in can precede the attachment.
   */
  purpose?: 'read' | 'store';
}
export interface AuthorizeAgentOutput {
  allowed: boolean;
}

// ---------------------------------------------------------------------------
// Return schemas — registered with the hooks so the bus validates the response
// shape (a mismatch becomes PluginError('invalid-return')).
// ---------------------------------------------------------------------------

const KeyModeSchema = z.union([z.literal('personal'), z.literal('workspace')]);

const ConnectorSummarySchema = z.object({
  canEdit: z.boolean().optional(),
  requiresAttachment: z.boolean().optional(),
  id: z.string(),
  name: z.string(),
  description: z.string(),
  usageNote: z.string(),
  keyMode: KeyModeSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

const ConnectorSchema = z.object({
  canEdit: z.boolean().optional(),
  requiresAttachment: z.boolean().optional(),
  id: z.string(),
  name: z.string(),
  description: z.string(),
  usageNote: z.string(),
  keyMode: KeyModeSchema,
  capabilities: CapabilitiesSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

// Cast to `ZodType<…Output>` (not direct assignment): the embedded
// CapabilitiesSchema is itself a cast (exactOptionalPropertyTypes vs zod's
// `.optional()` widening), so the inferred output type won't prove directly
// assignable to the interface. `return-schemas.test.ts` is the drift guard.
export const ListOutputSchema = z.object({
  connectors: z.array(ConnectorSummarySchema),
}) as unknown as ZodType<ListOutput>;

export const GetOutputSchema = z.object({
  connector: ConnectorSchema,
  ownerUserId: z.string(),
}) as unknown as ZodType<GetOutput>;

export const UpsertOutputSchema = z.object({
  connector: ConnectorSchema,
  created: z.boolean(),
}) as unknown as ZodType<UpsertOutput>;

export const DeleteOutputSchema = z.object({
  deleted: z.boolean(),
}) as unknown as ZodType<DeleteOutput>;

export const LiveIdsOutputSchema = z.object({
  live: z.array(z.string()),
}) as unknown as ZodType<LiveIdsOutput>;

// The derived credential plan (TASK-96). `scope` is the neutral
// credential-scope contract (NOT backend vocab); only the two scopes the keyMode
// derivation produces are accepted. `ref` is the opaque `account:<service>` vault
// ref. These are storage-agnostic first-class fields (like keyMode) —
// the leak-guard test pins that they introduce no mechanism vocabulary.
const CredentialPlanEntrySchema = z.object({
  slot: z.string(),
  scope: z.union([z.literal('agent'), z.literal('global')]),
  ref: z.string(),
  // TASK-124 — structured destination bits so the connect-flow UI rebuilds the
  // `{kind:'account', service, slot?}` destination without string-parsing the
  // `:`-bearing per-slot ref. `service` is always present; `slotTag` is present
  // only for a multi-slot connector's per-slot ref. Storage-agnostic.
  service: z.string(),
  slotTag: z.string().optional(),
});

// TASK-734 — one opaque namespace per declared MCP server. `server` is the spec's
// own name (an input to the derivation); `toolNamespace` is the derived alias the
// tools are exposed under. Both are neutral strings, never backend vocabulary.
const ToolNamespaceEntrySchema = z.object({
  server: z.string(),
  toolNamespace: z.string(),
});

export const ResolveOutputSchema = z.object({
  id: z.string(),
  keyMode: KeyModeSchema,
  usageNote: z.string(),
  capabilities: CapabilitiesSchema,
  credentialPlan: z.array(CredentialPlanEntrySchema),
  toolNamespaces: z.array(ToolNamespaceEntrySchema),
}) as unknown as ZodType<ResolveOutput>;

export const ToolLabelsOutputSchema = z.object({
  connectors: z.array(
    z.object({
      toolNamespace: z.string(),
      connectorId: z.string(),
      name: z.string(),
      tools: z.array(z.object({ name: z.string(), title: z.string() })).optional(),
    }),
  ),
}) as unknown as ZodType<ToolLabelsOutput>;

export const ListLegacyDefaultsOutputSchema = z.object({
  connectors: z.array(
    z.object({ ownerUserId: z.string(), connectorId: z.string() }),
  ),
}) as unknown as ZodType<ListLegacyDefaultsOutput>;

export const ClearLegacyDefaultOutputSchema = z.object({
  cleared: z.boolean(),
}) as unknown as ZodType<ClearLegacyDefaultOutput>;

export const ListEffectiveOutputSchema = z.object({
  connectors: z.array(
    z.object({
      summary: ConnectorSummarySchema,
      source: z.union([z.literal('attached'), z.literal('legacy-owned')]),
      capabilities: CapabilitiesSchema,
      toolNamespaces: z.array(ToolNamespaceEntrySchema),
    }),
  ),
}) as unknown as ZodType<ListEffectiveOutput>;

export const InstallAuthoredOutputSchema = z.object({
  connectorId: z.string(),
  // `active` is returned only by the TASK-114 re-propose dedup no-op (an
  // equivalent connector is already approved/active in the live registry).
  status: z.union([z.literal('pending'), z.literal('active')]),
}) as unknown as ZodType<InstallAuthoredOutput>;

export const ListAuthoredPendingAllOutputSchema = z.object({
  drafts: z.array(
    z.object({
      ownerUserId: z.string(),
      agentId: z.string(),
      connectorId: z.string(),
      name: z.string(),
      usageNote: z.string(),
      keyMode: KeyModeSchema,
      proposal: CapabilitiesSchema,
      updatedAt: z.string(),
    }),
  ),
}) as unknown as ZodType<ListAuthoredPendingAllOutput>;

export const ClearAuthoredByIdOutputSchema = z.object({
  cleared: z.number().int().nonnegative(),
}) as unknown as ZodType<ClearAuthoredByIdOutput>;

export const AuthorizeGlobalOutputSchema = z.object({
  allowed: z.boolean(),
}) as unknown as ZodType<AuthorizeGlobalOutput>;

export const AuthorizeAgentOutputSchema = z.object({
  allowed: z.boolean(),
}) as unknown as ZodType<AuthorizeAgentOutput>;
