import {
  answerRequireUserFailure,
  makeAgentContext,
  PluginError,
  type AgentContext,
  type HookBus,
} from '@ax/core';
import {
  CONNECTOR_SIGN_OUT_FAILED,
  TOOL_PERMISSIONS_RESET_FAILED,
} from '@ax/core/error-codes';
import type {
  ClearAuthoredByIdInput,
  ClearAuthoredByIdOutput,
  Connector,
  ConnectorSummary,
  DeleteInput,
  DeleteOutput,
  GetInput,
  GetOutput,
  ListInput,
  ListOutput,
  ListAuthoredPendingAllInput,
  ListAuthoredPendingAllOutput,
  UpsertInput,
  UpsertOutput,
} from './types.js';
import { CapabilitiesSchema, withCapabilityDefaults } from './types.js';
import { deriveCredentialPlan } from './credential-plan.js';
import { deriveToolNamespaces } from './tool-namespace.js';
import {
  parseToolPermissionsBody,
  shapeInventory,
  type DescribeToolsInputLike,
  type DescribeToolsOutputLike,
  type GetConnectorDefaultsInputLike,
  type GetConnectorDefaultsOutputLike,
  type InventoryToolLike,
  type SetConnectorDefaultsInputLike,
  type SetConnectorDefaultsOutputLike,
} from './tool-permissions.js';
import {
  DIRECTORY_CURSOR_RE,
  DIRECTORY_OFF_BODY,
  DIRECTORY_PAGE_SIZE,
  DIRECTORY_QUERY_MAX,
  DIRECTORY_SEARCH_HOOK,
  shapeDirectoryBody,
  type DirectorySearchInputLike,
  type DirectorySearchOutputLike,
} from './directory-route.js';
import { resolveImageDigest, REQUEST_TIMEOUT_MS } from './image-pin.js';
import { createPinnedFetch } from './safe-registry-fetch.js';
import {
  markDirectoryProvenanceEdited,
  parseFromDirectory,
  recordDirectoryProvenance,
  serverAddressesChanged,
} from './directory-provenance.js';

// Structural mirror of `auth:get-user` (registered by the auth plugin; I2 — no
// import). Only the display fields are read, to label who asked for a proposal.
interface AuthUserLike {
  displayName?: string | null;
  email?: string | null;
}

/** One request in the admin "Awaiting approval" queue, as the route returns it. */
interface AuthoredProposalView {
  connectorId: string;
  name: string;
  usageNote: string;
  keyMode: string;
  proposal: unknown;
  updatedAt: string;
  /** Who asked: their id and a display label (name, else email, else the id). */
  proposedBy: { userId: string; label: string };
}

// ---------------------------------------------------------------------------
// HTTP route handlers for /admin/connectors[/:id].
//
// This is the connector registry's wire surface — channel-web's admin UI hits
// real `/admin/*` HTTP routes (it never reaches the bus directly), so the
// registry needs an HTTP bridge over the `connectors:*` service hooks. Mirrors
// the @ax/mcp-client / @ax/agents admin-route pattern: handlers DUCK-TYPE the
// http-server's req/res surface (Invariant I2 — no @ax/http-server import) and
// delegate to the existing `connectors:{list,get,upsert,delete}` hooks for
// validation + persistence (Invariant I4 — the connector store stays the one
// source of truth).
//
// Mechanism-agnostic (Invariant I1): no `transport` / `command` / `url` / `mcp`
// appears as a first-class route field. The backing-mechanism vocabulary rides
// ONLY inside the opaque `capabilities` object in request/response bodies — the
// same posture the bus hooks keep.
//
// TASK-1102: a create (POST) may carry `fromDirectory` beside the connector's
// fields, naming the directory listing the editor was filled from. It never
// becomes part of the connector: the route strips it before the write and hands
// it to the optional directory after a successful create (directory-provenance.ts).
//
// All endpoints require auth:require-user (401 on miss). The `/admin/connectors*`
// bundle (mode 'admin') is ADMIN-ONLY: a signed-in non-admin gets 403 on every one
// of its routes, exactly like the other `/admin/*` surfaces (TASK-698) — it is the
// curation surface (shared / workspace-keyed connectors, the Test
// probe), and before the gate it was a bypass of the `/settings/connectors`
// rejections. The `/settings/connectors*` bundle (mode 'user') is READS only
// (list + show GET; any signed-in user). No
// write route is registered there: a POST / PATCH / DELETE on a path a GET
// shares answers 405 (Allow: GET) from the http-server router, and the handlers
// themselves are adminOnly in case one is ever bundled there. Every connector is
// shared (SIGNINS-9), so every live definition is readable by any signed-in
// user. Writes are owner-only, with one exception: on the admin bundle any
// admin may edit or delete a definition someone else owns, and the write lands
// on the OWNER's row (owner taken from the stored row, never the request;
// ownership never changes). Actor identity is forced from the session and
// canEdit is derived by the store. On the user surface foreign definitions are
// read-only.
//
// Responses NEVER include resolved credential VALUES — a connector declares
// credential SLOT names only (the `capabilities.credentials[].slot`); the actual
// secret resolves at proxy time inside the sandbox and never touches a response.
// ---------------------------------------------------------------------------

const PLUGIN_NAME = '@ax/connectors';

/** Most images one pin-images request may name. */
const PIN_IMAGES_MAX = 32;

/** 64 KiB cap on request bodies. Mirrors @ax/mcp-client / @ax/agents — wide
 *  enough for a full connector with its capabilities spec but smaller than the
 *  http-server's 1 MiB cap so the admin API doesn't accept blobs the storage
 *  layer can't sanely hold. */
export const ADMIN_BODY_MAX_BYTES = 64 * 1024;

// --- duck-typed request/response (mirrors @ax/http-server's HttpRequest /
// HttpResponse minus the import) -------------------------------------------

export interface RouteRequest {
  readonly headers: Record<string, string>;
  readonly body: Buffer;
  readonly cookies: Record<string, string>;
  readonly query: Record<string, string>;
  /** Pattern-route capture for `/admin/connectors/:id`. */
  readonly params: Record<string, string>;
  signedCookie(name: string): string | null;
}

export interface RouteResponse {
  status(n: number): RouteResponse;
  json(v: unknown): void;
  text(s: string): void;
  end(): void;
}

// --- helpers --------------------------------------------------------------

async function requireUser(
  bus: HookBus,
  ctx: AgentContext,
  req: RouteRequest,
  res: RouteResponse,
): Promise<{ id: string; isAdmin: boolean } | null> {
  try {
    const result = await bus.call<
      { req: RouteRequest },
      { user: { id: string; isAdmin: boolean } }
    >('auth:require-user', ctx, { req });
    return { id: result.user.id, isAdmin: result.user.isAdmin };
  } catch (err) {
    answerRequireUserFailure(ctx, res, err, 'connectors_admin_require_user_failed');
    return null;
  }
}

interface ParsedBody<T> {
  ok: true;
  value: T;
}
interface ParseError {
  ok: false;
  status: 400 | 413;
  message: string;
}

function parseAndValidateBody(body: Buffer): ParsedBody<unknown> | ParseError {
  if (body.length > ADMIN_BODY_MAX_BYTES) {
    return { ok: false, status: 413, message: 'body-too-large' };
  }
  if (body.length === 0) {
    return { ok: false, status: 400, message: 'invalid-json' };
  }
  try {
    return { ok: true, value: JSON.parse(body.toString('utf8')) };
  } catch {
    return { ok: false, status: 400, message: 'invalid-json' };
  }
}

/**
 * Map a thrown PluginError from a `connectors:*` hook to an HTTP status. The
 * hooks throw structured codes (`invalid-payload`, `not-found`,
 * `tool-permissions-reset-failed`, `connector-sign-out-failed`,
 * `corrupt-row`); everything
 * else bubbles as a 500 (re-thrown). We collapse the message — never echo
 * internal stack/field detail beyond the hook's own message string.
 *
 * `corrupt-row` (TASK-1031) is a stored row the read schema refuses: the
 * host's fault, not the caller's. Its message is the store's fixed text, since
 * TASK-1036 a field-level line such as `capabilities.mcpServers is not valid`
 * (never zod's issue text), and it describes our row, not the request. It is
 * logged with the error and answered 500 `{ error: 'internal' }`.
 */
function handleHookError(err: unknown, res: RouteResponse, logger: AgentContext['logger']): void {
  if (err instanceof PluginError) {
    if (err.code === 'corrupt-row') {
      logger.error('connectors_admin_corrupt_row', { err });
      res.status(500).json({ error: 'internal' });
      return;
    }
    if (err.code === 'not-found') {
      res.status(404).json({ error: 'not-found' });
      return;
    }
    if (err.code === 'invalid-payload') {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err.code === 'connector-id-taken') {
      res.status(409).json({ error: 'connector-id-taken' });
      return;
    }
    // TASK-758 — an endpoint change whose tool-permission reset failed was
    // refused before anything was written. Retryable, so a 503, and a fixed
    // string the editors key their message on (never the cause's text).
    if (err.code === TOOL_PERMISSIONS_RESET_FAILED) {
      res.status(503).json({ error: TOOL_PERMISSIONS_RESET_FAILED });
      return;
    }
    // TASK-887 — an edit that would point the connector somewhere new, whose
    // sign-out of every agent failed, was refused before anything was
    // written. Same shape: retryable 503, fixed string, never the cause.
    if (err.code === CONNECTOR_SIGN_OUT_FAILED) {
      res.status(503).json({ error: CONNECTOR_SIGN_OUT_FAILED });
      return;
    }
  }
  throw err;
}

// --- connector Test probe (TASK-108) --------------------------------------
//
// The connector equivalent of the old McpServerForm `/test`. The deleted MCP
// form opened a REAL outbound MCP connection; a connector's backing mechanism
// is deliberately hidden (a connector may be MCP, a CLI/package, or a direct
// API), so a connector-level probe stays at the right altitude: it reports
// whether the connector is set up to work, WITHOUT opening any network
// connection. Two checks, both derivable from data the connectors plugin
// already owns plus a metadata-only credential read:
//
//   needs-key   — a declared credential slot has no shared (global) key in the
//                 vault yet (`credentials:list` is metadata-only — it NEVER
//                 returns a secret value; we only check whether a row at the
//                 derived ref exists), or the connector's keys are added per
//                 agent, which the probe has no agent to check.
//   unreachable — the config is malformed: an MCP-backed connector whose
//                 leading server declares no `url`, so it can't connect to
//                 anything.
//   reachable   — required slots filled + config sane (covers CLI/package and
//                 direct-API connectors, which need only slot presence).
//
// I1: the verdict (`reachable`/`unreachable`/`needs-key`) is a neutral status —
// no `transport`/`url`/`pod`/`sha` leaks into it. I2: credential presence is
// read over the EXISTING `credentials:list` bus hook — no @ax/credentials or
// @ax/mcp-client runtime import. I5: metadata-only (no `credentials:get`, no
// secret values reach the probe). A real outbound-connection probe (what the
// old MCP /test did) is a deferred follow-up — it would need a new host-side
// network-egress hook + untrusted-remote-response handling.

export type ProbeStatus = 'reachable' | 'unreachable' | 'needs-key';

export interface ProbeResult {
  status: ProbeStatus;
  /** Optional human-readable hint (e.g. the first unfilled slot). Neutral —
   *  never echoes a secret or a backend-specific identifier. */
  detail?: string;
}

/** Minimal shape of a `credentials:list` row we read — METADATA ONLY. The
 *  full @ax/credentials `CredentialMeta` carries more, but the probe only needs
 *  `(scope, ref)` to decide presence; we never touch a value. */
interface CredentialMetaLike {
  scope: string;
  ownerId: string | null;
  ref: string;
}

/**
 * Probe a connector for setup-completeness. `scope:'global'` (workspace) keys
 * live under `ownerId:null` and are checked by presence.
 *
 * A `personal` connector's keys live on each AGENT it is added to
 * (`scope:'agent'`), and the admin's Test runs outside any agent, so there is no
 * single row to check: it reports `needs-key` without reading anything. It never
 * looks in the admin's own (user) scope — connector keys are never stored per
 * person (agent-owned sign-ins, slice 5).
 *
 * Returns `needs-key` the moment a required slot has no key, otherwise checks
 * config sanity, otherwise `reachable`. Never throws on a missing credential —
 * a `credentials:list` failure is folded into a conservative `unreachable`.
 */
export async function probeConnector(
  connector: Connector,
  deps: { bus: HookBus; ctx: AgentContext },
): Promise<ProbeResult> {
  const plan = deriveCredentialPlan(connector);
  for (const entry of plan) {
    if (entry.scope === 'agent') {
      return {
        status: 'needs-key',
        detail: "Each agent adds its own key, so there's nothing to test here.",
      };
    }
    let rows: CredentialMetaLike[];
    try {
      const out = await deps.bus.call<
        { scope: string; ownerId: string | null },
        { credentials: CredentialMetaLike[] }
      >('credentials:list', deps.ctx, { scope: 'global', ownerId: null });
      rows = out.credentials;
    } catch {
      // A read failure can't prove the key exists — conservatively report the
      // connector as not-yet-usable rather than a false "reachable".
      return { status: 'unreachable', detail: 'could not verify credentials' };
    }
    const present = rows.some((r) => r.ref === entry.ref && r.scope === 'global');
    if (!present) {
      return { status: 'needs-key', detail: `missing key for slot "${entry.slot}"` };
    }
  }

  // Config sanity: an MCP-backed connector's leading server must have a url.
  // A connector with no mcpServers is CLI/package/direct-API backed and passes
  // (its reach is the allowedHosts + the now-verified slots).
  const leadServer = connector.capabilities.mcpServers[0];
  if (leadServer !== undefined) {
    if (typeof leadServer.url !== 'string' || leadServer.url.trim().length === 0) {
      return { status: 'unreachable', detail: 'MCP server has no url' };
    }
  }

  return { status: 'reachable' };
}

// --- handler factory ------------------------------------------------------

export interface AdminRouteDeps {
  bus: HookBus;
  /** Test seam for the image-pin registry calls. Default: an undici fetch whose
   *  DNS lookup rejects private addresses. */
  fetchImpl?: typeof fetch;
}

/**
 * The route bundle's authoring MODE — the policy difference between the admin
 * Connector registry and the read-only `/settings` surface (TASK-129).
 *
 *   - `'admin'` — the folded Connector registry (`/admin/connectors`). The actor
 *     may curate the workspace catalog, including `keyMode: 'workspace'`.
 *     Owner is still forced from the session.
 *   - `'user'`  — the `/settings/connectors` READ surface (list/show). Only admins write
 *     connector definitions (slice 2a), so no write route is registered in this
 *     mode and the write handlers 403 a non-admin even if one were wired.
 *
 * Both modes share the read paths (list/show) and the owner-forced-from-session
 * posture verbatim; the `'admin'` bundle requires an admin (403 otherwise —
 * TASK-698), while the user reads have no role gate (any authenticated user may
 * read, e.g. the agent rail's Add list).
 */
export type ConnectorRouteMode = 'admin' | 'user';

/** A foreign read grants no writes; workspace credentials remain admin-curated. */
function isReadOnly(c: Connector): boolean {
  return c.canEdit === false;
}

/**
 * Slice 2a — any admin may curate any connector, whoever defined it (every
 * connector is shared since SIGNINS-9). True only on the admin bundle (whose
 * `authenticate` already 403s a non-admin); the user surface never gets this
 * reach.
 */
function adminCurates(mode: ConnectorRouteMode): boolean {
  return mode === 'admin';
}

/**
 * Whose row a write acts on, or null when the actor may only read it. The
 * actor's own row when they may edit it; on the admin bundle, a row another
 * person owns is written AS that owner's row — the hooks are keyed by
 * owner, and ownership never changes on an edit. The owner always comes from
 * the stored row (`connectors:get`), never from the request.
 */
function writeOwner(
  got: GetOutput,
  actorId: string,
  mode: ConnectorRouteMode,
): string | null {
  if (!isReadOnly(got.connector) && got.connector.canEdit === true) return actorId;
  if (adminCurates(mode)) return got.ownerUserId;
  return null;
}

/** Stable JSON: object keys sorted, so key order never reads as a change. */
function canonicalJson(v: unknown): string {
  return JSON.stringify(v, (_k, val: unknown) =>
    val !== null && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(
          Object.entries(val as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : val,
  );
}

/**
 * The only body fields a NON-owner admin's PATCH writes: the labels. Everything
 * that decides reach (capabilities, keyMode) is taken from the stored row on
 * that path.
 */
const DISPLAY_FIELDS = ['name', 'description', 'usageNote'] as const;

/**
 * Whether a NON-owner admin's PATCH body tries to change an owner-only field.
 * Such an admin may relabel a connector (name / description / usage
 * note; tool permissions on their own route) but never change where it
 * connects or who supplies the key. `capabilities` (servers + endpoints,
 * allowed hosts, credential slots incl. OAuth client fields, packages,
 * services) and `keyMode` are the owner's: pointing a connector somewhere new
 * signs every agent out of it and clears its shared key and client secret
 * (TASK-887) — the owner's call, not another admin's. A field sent with its
 * STORED value is fine; editors send the whole form. Capabilities are
 * compared after the same parse the store applies, so
 * defaults (e.g. `services: []`) never read as a change; an unparseable value
 * is a change (refused). Both sides also get the OAuth slot defaults
 * (`withCapabilityDefaults`): a slot that spells out
 * `clientRegistration: 'custom'` / `scopes: []` means the same as one that
 * leaves them out, so an editor filling them in is not a retarget — while a
 * different value still is.
 *
 * This only picks the answer (403 vs 200). What keeps reach safe is that the
 * cross-owner write uses the stored reach whatever the body says, so a reading
 * of a field here that differs from the runtime's can never change reach.
 */
function changesOwnerOnlyFields(existing: Connector, patch: Record<string, unknown>): boolean {
  if ('keyMode' in patch && patch.keyMode !== existing.keyMode) return true;
  if ('capabilities' in patch) {
    const parsed = CapabilitiesSchema.safeParse(patch.capabilities);
    if (!parsed.success) return true;
    if (
      canonicalJson(withCapabilityDefaults(parsed.data)) !==
      canonicalJson(withCapabilityDefaults(existing.capabilities))
    )
      return true;
  }
  return false;
}

/** What the admin surface tells the UI it may edit (the store's `canEdit` is
 *  owner-only; an admin may also curate any connector). */
function presentCanEdit<T extends { canEdit?: boolean }>(
  c: T,
  mode: ConnectorRouteMode,
): T {
  return c.canEdit !== true && adminCurates(mode) ? { ...c, canEdit: true } : c;
}

/**
 * A write body (POST and PATCH) must be a JSON object: a field map. A primitive
 * would otherwise reach `in` checks (which throw on a primitive → 500) and an
 * array or string would be spread into the row key by key. Returns the 400
 * message, else null.
 */
function rejectNonObjectBody(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return 'body must be a JSON object';
  }
  return null;
}

/**
 * TASK-808 — "Set default" is gone. For one release a write that still carries
 * the field (a stale client, a pinned tab, a script) fails LOUDLY instead of
 * being silently dropped, whatever the value: `false` is as stale as `true`
 * because the field no longer means anything. Both modes, POST and PATCH.
 * Returns the 400 message, else null.
 */
function rejectRemovedFields(body: unknown): string | null {
  // The body is untrusted JSON: only an object can carry the field (and `in`
  // throws on a primitive, which must stay a normal validation path).
  if (typeof body === 'object' && body !== null && 'defaultAttached' in body) {
    return 'defaultAttached is no longer supported: add connectors to each agent instead';
  }
  return null;
}

export function createConnectorRouteHandlers(
  deps: AdminRouteDeps & { mode?: ConnectorRouteMode },
) {
  const mode: ConnectorRouteMode = deps.mode ?? 'admin';
  // Registry calls for pin-images: connect-time-vetted (safe-registry-fetch.ts).
  let pinnedFetch: typeof fetch | undefined;
  // Per-handler-bundle ctx mirrors the @ax/mcp-client / @ax/agents pattern. The
  // synthetic ctx attributes the bus calls; the real actor id flows through the
  // hook input (`userId`), forced from the authenticated session below.
  const ctx = makeAgentContext({
    sessionId: `connectors-${mode}`,
    agentId: PLUGIN_NAME,
    userId: mode,
  });

  /**
   * Authenticate the caller, then enforce the bundle's role policy. 401 when
   * signed out (checked first, so an anonymous caller learns nothing about roles),
   * then 403 `{ error: 'forbidden' }` when the bundle is admin-only and the actor
   * is not an admin — the same status/body every other `/admin/*` route answers.
   * Returns null once a response has been written (caller must early-return).
   *
   * `adminOnly` forces the role check regardless of mode: the Test probe and
   * every definition WRITE are curation actions, so they stay admin-only even
   * on a user-mode bundle (which registers reads only).
   */
  async function authenticate(
    req: RouteRequest,
    res: RouteResponse,
    opts: { adminOnly?: boolean } = {},
  ): Promise<{ id: string; isAdmin: boolean } | null> {
    const actor = await requireUser(deps.bus, ctx, req, res);
    if (actor === null) return null;
    if ((mode === 'admin' || opts.adminOnly === true) && !actor.isAdmin) {
      res.status(403).json({ error: 'forbidden' });
      return null;
    }
    return actor;
  }

  /**
   * When an admin acts on a connector someone else defined, record WHO
   * did it (the hooks only see the row owner).
   */
  function logCuration(
    action: string,
    actorId: string,
    ownerUserId: string,
    connectorId: string,
  ): void {
    if (ownerUserId === actorId) return;
    ctx.logger.info('connectors_admin_curated_shared', {
      action,
      actorId,
      ownerUserId,
      connectorId,
    });
  }

  /**
   * Authenticate, then load a connector the actor may EDIT (TASK-737). 404 for
   * a missing / invisible one (same leak posture as `show`), 403 `read-only`
   * for one they can only read. On success also returns the row owner the
   * writes act on (see `writeOwner`) and the connector's tool namespaces —
   * derived from that OWNER, since namespaces are keyed by the row owner.
   */
  async function loadEditable(
    req: RouteRequest,
    res: RouteResponse,
    opts: { adminOnly?: boolean } = {},
  ): Promise<{
    actor: { id: string; isAdmin: boolean };
    connector: Connector;
    owner: string;
    namespaces: string[];
  } | null> {
    const actor = await authenticate(req, res, opts);
    if (actor === null) return null;
    const id = req.params.id;
    if (typeof id !== 'string' || id.length === 0) {
      res.status(400).json({ error: 'missing-id' });
      return null;
    }
    let got: GetOutput;
    try {
      got = await deps.bus.call<GetInput, GetOutput>('connectors:get', ctx, {
        userId: actor.id,
        connectorId: id,
      });
    } catch (err) {
      handleHookError(err, res, ctx.logger);
      return null;
    }
    const owner = writeOwner(got, actor.id, mode);
    if (owner === null) {
      res.status(403).json({ error: 'read-only' });
      return null;
    }
    const { connector } = got;
    const namespaces = deriveToolNamespaces(owner, connector).map((e) => e.toolNamespace);
    return { actor, connector, owner, namespaces };
  }

  /**
   * Who asked for a proposal, for the admin queue: display name, else email,
   * else the id. Fail-soft — never fails the list.
   */
  async function proposerLabel(userId: string): Promise<string> {
    if (!deps.bus.hasService('auth:get-user')) return userId;
    try {
      const u = await deps.bus.call<{ userId: string }, AuthUserLike | null>(
        'auth:get-user',
        ctx,
        { userId },
      );
      const name = typeof u?.displayName === 'string' ? u.displayName.trim() : '';
      if (name.length > 0) return name;
      const email = typeof u?.email === 'string' ? u.email.trim() : '';
      if (email.length > 0) return email;
    } catch (err) {
      ctx.logger.warn('connectors_proposer_lookup_failed', {
        userId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
    return userId;
  }

  return {
    /** GET /admin/connectors */
    async list(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await authenticate(req, res);
      if (actor === null) return;
      const out = await deps.bus.call<ListInput, ListOutput>(
        'connectors:list',
        ctx,
        { userId: actor.id },
      );
      res.status(200).json({
        connectors: out.connectors.map((c) => presentCanEdit(c, mode)) satisfies ConnectorSummary[],
      });
    },

    /** GET /admin/connectors/:id */
    async show(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await authenticate(req, res);
      if (actor === null) return;
      const id = req.params.id;
      if (typeof id !== 'string' || id.length === 0) {
        res.status(400).json({ error: 'missing-id' });
        return;
      }
      try {
        const out = await deps.bus.call<GetInput, GetOutput>(
          'connectors:get',
          ctx,
          { userId: actor.id, connectorId: id },
        );
        // `connector` only — the owner id stays host-side.
        res.status(200).json({ connector: presentCanEdit(out.connector, mode) satisfies Connector });
      } catch (err) {
        handleHookError(err, res, ctx.logger);
      }
    },

    /**
     * POST /admin/connectors — CREATE only (slice 2c). Any live connector with
     * this id — the caller's own included — is a 409 `connector-id-taken`:
     * "Set it up" from an agent's request must never overwrite an existing
     * connector with agent-chosen reach. Edits are a PATCH.
     */
    async create(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await authenticate(req, res, { adminOnly: true });
      if (actor === null) return;
      const parsed = parseAndValidateBody(req.body);
      if (!parsed.ok) {
        res.status(parsed.status).json({ error: parsed.message });
        return;
      }
      // Force userId from the authenticated actor — a client cannot create a
      // connector owned by someone else. Strip any client-supplied userId.
      const removed = rejectNonObjectBody(parsed.value) ?? rejectRemovedFields(parsed.value);
      if (removed !== null) {
        res.status(400).json({ error: removed });
        return;
      }
      const raw = parsed.value as Record<string, unknown>;
      // TASK-1102 — the listing the editor was filled from rides beside the
      // connector's fields, never inside the write. A malformed value is
      // ignored, never a 400: the admin can't see or fix it. The line carries
      // no client strings.
      const fromDirectory = parseFromDirectory(raw.fromDirectory);
      delete raw.fromDirectory;
      if (fromDirectory === 'malformed') {
        ctx.logger.info('connectors_directory_provenance_malformed');
      }
      // The route decides uniqueness, never the body.
      delete raw.requireUniqueId;
      // Likewise `updateOnly` (PATCH only) and `createOnly` (set below).
      delete raw.updateOnly;
      delete raw.createOnly;
      // Answered before the upsert hook runs any side effect (ceiling sources,
      // endpoint resets): a live id (their own or another owner's) is taken.
      // The store's `requireUniqueId` re-checks at the write, and also covers
      // an id `connectors:get` can't pick (a legacy duplicate).
      if (typeof raw.connectorId === 'string' && raw.connectorId.length > 0) {
        try {
          await deps.bus.call<GetInput, GetOutput>(
            'connectors:get', ctx, { userId: actor.id, connectorId: raw.connectorId },
          );
          res.status(409).json({ error: 'connector-id-taken' });
          return;
        } catch (err) {
          if (!(err instanceof PluginError && err.code === 'not-found')) {
            handleHookError(err, res, ctx.logger);
            return;
          }
        }
      }
      // Every create is an admin create (the handler is adminOnly): an id
      // another owner holds is taken (`requireUniqueId`), and so is one the
      // caller holds (`createOnly`) — both answer 409 via handleHookError.
      const input = {
        ...raw,
        userId: actor.id,
        requireUniqueId: true,
        createOnly: true,
      } as unknown as UpsertInput;
      let out: UpsertOutput;
      try {
        out = await deps.bus.call<UpsertInput, UpsertOutput>(
          'connectors:upsert',
          ctx,
          input,
        );
      } catch (err) {
        handleHookError(err, res, ctx.logger);
        return;
      }
      // After the write committed, outside the error mapping above: recording
      // can't fail or change the create (it logs and swallows). The id and
      // address come from the stored connector, never the body.
      if (out.created && typeof fromDirectory === 'object') {
        await recordDirectoryProvenance(deps.bus, ctx, out.connector, fromDirectory);
      }
      res
        .status(out.created ? 201 : 200)
        .json({ connector: out.connector, created: out.created });
    },

    /** PATCH /admin/connectors/:id — the owner, or (admin bundle) any admin. */
    async update(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await authenticate(req, res, { adminOnly: true });
      if (actor === null) return;
      const id = req.params.id;
      if (typeof id !== 'string' || id.length === 0) {
        res.status(400).json({ error: 'missing-id' });
        return;
      }
      const parsed = parseAndValidateBody(req.body);
      if (!parsed.ok) {
        res.status(parsed.status).json({ error: parsed.message });
        return;
      }
      // Checked before any read, on the owner and the cross-owner path alike.
      const removed = rejectNonObjectBody(parsed.value) ?? rejectRemovedFields(parsed.value);
      if (removed !== null) {
        res.status(400).json({ error: removed });
        return;
      }
      // PATCH requires a live definition the actor may write. Missing ids
      // return 404; a foreign definition is read-only except to an admin on
      // the admin bundle, who writes the OWNER's row.
      let got: GetOutput;
      try {
        got = await deps.bus.call<GetInput, GetOutput>(
          'connectors:get',
          ctx,
          { userId: actor.id, connectorId: id },
        );
      } catch (err) {
        handleHookError(err, res, ctx.logger);
        return;
      }
      const existing = got.connector;
      const owner = writeOwner(got, actor.id, mode);
      if (owner === null) {
        res.status(403).json({ error: 'read-only' });
        return;
      }
      // Merge the patch over the existing connector, then re-assert id + userId
      // from the URL / session so a malicious body can't rename or owner-hijack.
      const patchRaw = parsed.value as Record<string, unknown>;
      delete patchRaw.userId;
      delete patchRaw.connectorId;
      delete patchRaw.id;
      // TASK-1102 — only a create records a listing; keep directory vocabulary
      // out of every `connectors:upsert` payload.
      delete patchRaw.fromDirectory;
      const crossOwner = owner !== actor.id;
      // `changesOwnerOnlyFields` only picks the ANSWER (a humane 403 for a body
      // that really tries to retarget). It is not what keeps reach safe: a
      // cross-owner save below writes the STORED capabilities / keyMode
      // whatever the body says, so a disagreement between the
      // comparison's reading of a field and the runtime's can at worst give a
      // wrong 200/403 — never a changed reach.
      if (crossOwner && changesOwnerOnlyFields(existing, patchRaw)) {
        res.status(403).json({ error: 'owner-only-change' });
        return;
      }
      const editable: Record<string, unknown> = crossOwner
        ? Object.fromEntries(
            DISPLAY_FIELDS.filter((k) => k in patchRaw).map((k) => [k, patchRaw[k]]),
          )
        : patchRaw;
      // A cross-owner edit re-submits the stored capabilities, so a row stored
      // over a write limit (TASK-945, CAPABILITY_WRITE_LIMITS) gets a 400 here
      // until its owner trims it. For a top-level list the 400 names the list
      // and its limit (`capabilities.allowedHosts can have at most 64 entries`).
      // A nested list (an MCP server's hosts or slots, `packages.npm`/`pypi`, a
      // slot's OAuth scopes) is named only by its top-level field
      // (`capabilities.mcpServers is not valid`). Likewise a row whose credential
      // slot name is now reserved (TASK-894) gets a 400 until its owner renames it.
      const input: UpsertInput = {
        name: existing.name,
        description: existing.description,
        usageNote: existing.usageNote,
        keyMode: existing.keyMode,
        capabilities: existing.capabilities,
        ...editable,
        requireUniqueId: false,
        // A stray `createOnly` in the body would turn this edit into a 409.
        createOnly: false,
        // An edit never creates or resurrects: a delete that lands between the
        // read above and this write wins (→ 404), so slice 1's purge stands.
        updateOnly: true,
        // Re-assert the immutable identity + owner AFTER the spread so a stray
        // patch field can't rename or owner-hijack. The owner is the stored
        // row's, so ownership never changes on an edit.
        userId: owner,
        connectorId: existing.id,
      } as UpsertInput;
      let out: UpsertOutput;
      try {
        out = await deps.bus.call<UpsertInput, UpsertOutput>(
          'connectors:upsert',
          ctx,
          input,
        );
      } catch (err) {
        handleHookError(err, res, ctx.logger);
        return;
      }
      logCuration('update', actor.id, owner, existing.id);
      // TASK-1102 — a committed edit that moved a server address no longer
      // matches the listing it came from. Never fails the edit; never un-marks.
      // It lives here, not in `connectors:upsert`, because these routes are the
      // only edit path today; a new caller of the upsert hook that can change
      // an address must call mark-edited too.
      if (serverAddressesChanged(existing.capabilities, out.connector.capabilities)) {
        await markDirectoryProvenanceEdited(deps.bus, ctx, existing.id);
      }
      res.status(200).json({
        connector: presentCanEdit(out.connector, mode),
        created: out.created,
      });
    },

    /** DELETE /admin/connectors/:id — the owner, or (admin bundle) any admin. */
    async destroy(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await authenticate(req, res, { adminOnly: true });
      if (actor === null) return;
      const id = req.params.id;
      if (typeof id !== 'string' || id.length === 0) {
        res.status(400).json({ error: 'missing-id' });
        return;
      }
      let owner: string | null;
      try {
        const got = await deps.bus.call<GetInput, GetOutput>('connectors:get', ctx, {
          userId: actor.id, connectorId: id,
        });
        owner = writeOwner(got, actor.id, mode);
      } catch (err) {
        handleHookError(err, res, ctx.logger);
        return;
      }
      if (owner === null) {
        res.status(403).json({ error: 'read-only' });
        return;
      }
      try {
        const out = await deps.bus.call<DeleteInput, DeleteOutput>(
          'connectors:delete',
          ctx,
          // The hook is keyed by the row OWNER (an admin deleting another
          // admin's shared connector deletes that owner's row). Only admins
          // reach here, and an admin may purge a GLOBAL (shared/company)
          // credential on delete — this is the authority the hook gates on.
          { userId: owner, connectorId: id, purgeGlobal: true },
        );
        if (!out.deleted) {
          // Soft-delete returns false when there was nothing (owned) to delete —
          // surface as 404 (same leak posture as a foreign-owned read).
          res.status(404).json({ error: 'not-found' });
          return;
        }
        logCuration('delete', actor.id, owner, id);
        res.status(204).end();
      } catch (err) {
        handleHookError(err, res, ctx.logger);
      }
    },

    /**
     * POST /admin/connectors/:id/test — probe an owned connector for setup
     * completeness (TASK-108). ADMIN-ONLY in every mode (TASK-698): the verdict
     * (`needs-key` / `reachable`) reveals whether a GLOBAL-scope key exists for the
     * connector's derived ref, which a non-admin must not be able to probe.
     * 200 `{ status, detail? }` where status is
     * `reachable` | `unreachable` | `needs-key`. A foreign / missing connector
     * 404s (same leak posture as the owner-scoped read). No request body.
     */
    async test(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await authenticate(req, res, { adminOnly: true });
      if (actor === null) return;
      const id = req.params.id;
      if (typeof id !== 'string' || id.length === 0) {
        res.status(400).json({ error: 'missing-id' });
        return;
      }
      let connector: Connector;
      try {
        const got = await deps.bus.call<GetInput, GetOutput>('connectors:get', ctx, {
          userId: actor.id,
          connectorId: id,
        });
        connector = got.connector;
      } catch (err) {
        handleHookError(err, res, ctx.logger);
        return;
      }
      const result = await probeConnector(connector, { bus: deps.bus, ctx });
      res.status(200).json(result);
    },

    /**
     * GET …/connectors/:id/tool-permissions[?refresh=1] — the connector's tool
     * list plus the per-tool defaults saved for it (TASK-737). Only someone who
     * may EDIT the connector gets an answer (the same `isReadOnly` gate PATCH
     * uses): a default here becomes a ceiling on every agent that uses it.
     *
     * Inventory is best-effort — an unreachable server or a preset without
     * `connectors:describe-tools` answers `status` + `tools: []`, and the saved
     * defaults still come back so the editor can show and change them.
     */
    async toolPermissions(req: RouteRequest, res: RouteResponse): Promise<void> {
      const target = await loadEditable(req, res);
      if (target === null) return;
      if (!deps.bus.hasService('tool-policy:get-connector-defaults')) {
        res.status(503).json({ error: 'unavailable' });
        return;
      }
      const { actor, connector, namespaces } = target;
      const own = new Set(namespaces);
      let status: DescribeToolsOutputLike['status'] = 'unknown';
      let checkedAt: string | null = null;
      let tools: InventoryToolLike[] = [];
      if (namespaces.length > 0 && deps.bus.hasService('connectors:describe-tools')) {
        try {
          const out = await deps.bus.call<DescribeToolsInputLike, DescribeToolsOutputLike>(
            'connectors:describe-tools',
            ctx,
            {
              // The actor's id resolves the same row `loadEditable` did (own row
              // first, else the single live one); the owner only keys the namespaces.
              userId: actor.id,
              connectorId: connector.id,
              ...(req.query.refresh === '1' && { force: true }),
            },
          );
          status = out.status;
          checkedAt = out.checkedAt;
          tools = shapeInventory(out.tools, own);
        } catch (err) {
          // The list of tools is a convenience for the editor, never a gate:
          // a failed lookup reads as "we can't list them right now".
          ctx.logger.warn('connectors_tool_permissions_inventory_failed', {
            connectorId: connector.id,
            err: err instanceof Error ? err.message : String(err),
          });
        }
      }
      const saved =
        namespaces.length === 0
          ? { defaults: [] }
          : await deps.bus.call<GetConnectorDefaultsInputLike, GetConnectorDefaultsOutputLike>(
              'tool-policy:get-connector-defaults',
              ctx,
              { connectorId: connector.id, toolNamespaces: namespaces },
            );
      res.status(200).json({ status, checkedAt, tools, defaults: saved.defaults });
    },

    /**
     * PUT …/connectors/:id/tool-permissions — body
     * `{ verdicts: [{ toolKey, verdict: 'allow'|'hold'|'deny'|null }] }`.
     * Same editor-only gate as the read. Every key must be one of THIS
     * connector's tools (see `parseToolPermissionsBody` — the policy hook does
     * not check that, by design). All-or-nothing.
     */
    async setToolPermissions(req: RouteRequest, res: RouteResponse): Promise<void> {
      const target = await loadEditable(req, res, { adminOnly: true });
      if (target === null) return;
      if (!deps.bus.hasService('tool-policy:set-connector-defaults')) {
        res.status(503).json({ error: 'unavailable' });
        return;
      }
      const body = parseAndValidateBody(req.body);
      if (!body.ok) {
        res.status(body.status).json({ error: body.message });
        return;
      }
      const parsed = parseToolPermissionsBody(body.value, new Set(target.namespaces));
      if (!parsed.ok) {
        res.status(400).json({
          error: parsed.error,
          ...(parsed.toolKey !== undefined && { toolKey: parsed.toolKey.slice(0, 200) }),
        });
        return;
      }
      if (parsed.verdicts.length === 0) {
        res.status(200).json({ ok: true });
        return;
      }
      const out = await deps.bus.call<SetConnectorDefaultsInputLike, SetConnectorDefaultsOutputLike>(
        'tool-policy:set-connector-defaults',
        // Attribute the write to the real editor (`updated_by`), not the
        // bundle's synthetic ctx.
        makeAgentContext({
          sessionId: `connectors-${mode}`,
          agentId: PLUGIN_NAME,
          userId: target.actor.id,
        }),
        { connectorId: target.connector.id, verdicts: parsed.verdicts },
      );
      if (!out.ok) {
        res.status(400).json({
          error: out.reason,
          ...(out.toolKey !== undefined && { toolKey: out.toolKey }),
        });
        return;
      }
      logCuration('set-tool-permissions', target.actor.id, target.owner, target.connector.id);
      res.status(200).json({ ok: true });
    },

    /**
     * GET /admin/connectors/authored — slice 2c's "Awaiting approval" queue:
     * every person's pending agent requests for a new connector (ids already
     * live are dropped by the hook). adminOnly on every bundle. One row per
     * (person, id): the agent is not named, so a person's several agents asking
     * for the same id read as one request (the newest one is shown).
     *
     * Each row is labelled with who asked via `auth:get-user` (display name,
     * else email). Fail-soft: no provider, a null user or a throw shows the id.
     * The proposal fields are agent-written: the UI renders them as text.
     */
    async listAuthoredProposals(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await authenticate(req, res, { adminOnly: true });
      if (actor === null) return;
      let out: ListAuthoredPendingAllOutput;
      try {
        out = await deps.bus.call<ListAuthoredPendingAllInput, ListAuthoredPendingAllOutput>(
          'connectors:list-authored-pending-all',
          ctx,
          {},
        );
      } catch (err) {
        handleHookError(err, res, ctx.logger);
        return;
      }
      const newest = new Map<string, ListAuthoredPendingAllOutput['drafts'][number]>();
      for (const d of out.drafts) {
        const key = `${d.ownerUserId}\u0000${d.connectorId}`;
        const seen = newest.get(key);
        if (seen === undefined || d.updatedAt > seen.updatedAt) newest.set(key, d);
      }
      const labels = new Map<string, Promise<string>>();
      const labelFor = (userId: string): Promise<string> => {
        let p = labels.get(userId);
        if (p === undefined) {
          p = proposerLabel(userId);
          labels.set(userId, p);
        }
        return p;
      };
      const drafts: AuthoredProposalView[] = await Promise.all(
        // Map iteration keeps the hook's order (connector id, then person).
        [...newest.values()].map(async (d) => ({
          connectorId: d.connectorId,
          name: d.name,
          usageNote: d.usageNote,
          keyMode: d.keyMode,
          proposal: d.proposal,
          updatedAt: d.updatedAt,
          proposedBy: { userId: d.ownerUserId, label: await labelFor(d.ownerUserId) },
        })),
      );
      res.status(200).json({ drafts });
    },

    /**
     * DELETE /admin/connectors/authored/:connectorId — Dismiss: clear every
     * person's request for this id. adminOnly. Idempotent (204 whether or not a
     * row matched, so two admins dismissing at once both succeed). The person
     * is not notified. A malformed id is a 400.
     */
    async dismissAuthoredProposal(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await authenticate(req, res, { adminOnly: true });
      if (actor === null) return;
      const connectorId = req.params.connectorId;
      if (typeof connectorId !== 'string' || connectorId.length === 0) {
        res.status(400).json({ error: 'missing-id' });
        return;
      }
      try {
        const out = await deps.bus.call<ClearAuthoredByIdInput, ClearAuthoredByIdOutput>(
          'connectors:clear-authored-by-id',
          ctx,
          { connectorId },
        );
        ctx.logger.info('connectors_admin_dismissed_proposal', {
          actorId: actor.id,
          connectorId,
          cleared: out.cleared,
        });
        res.status(204).end();
      } catch (err) {
        handleHookError(err, res, ctx.logger);
      }
    },

    /**
     * GET /admin/connectors/directory?q=&cursor= — search the public MCP
     * server directory mirror (TASK-1100). adminOnly on every bundle. Reads
     * only; the provider (`@ax/connector-directory`) is optional: without it
     * the answer is the "turned off" body, not an error. An empty `q` still
     * asks the hook (the UI shows freshness before the admin types).
     */
    async directorySearch(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await authenticate(req, res, { adminOnly: true });
      if (actor === null) return;
      const q = req.query.q ?? '';
      if (q.length > DIRECTORY_QUERY_MAX) {
        res.status(400).json({ error: 'invalid-query' });
        return;
      }
      const cursor = req.query.cursor;
      if (cursor !== undefined && cursor !== '' && !DIRECTORY_CURSOR_RE.test(cursor)) {
        res.status(400).json({ error: 'invalid-cursor' });
        return;
      }
      if (!deps.bus.hasService(DIRECTORY_SEARCH_HOOK)) {
        res.status(200).json(DIRECTORY_OFF_BODY);
        return;
      }
      try {
        const out = await deps.bus.call<DirectorySearchInputLike, DirectorySearchOutputLike>(
          DIRECTORY_SEARCH_HOOK,
          ctx,
          {
            query: q,
            limit: DIRECTORY_PAGE_SIZE,
            ...(cursor !== undefined && cursor !== '' && { cursor }),
          },
        );
        res.status(200).json(shapeDirectoryBody(out));
      } catch (err) {
        handleHookError(err, res, ctx.logger);
      }
    },

    /**
     * POST /admin/connectors/pin-images  { images: string[] } — resolve image
     * tags to `name@sha256:` pins (dev services import). adminOnly. Outbound,
     * anonymous registry calls with SSRF guards (image-pin.ts). A bad image is
     * a per-image `error`, never a failed request.
     */
    async pinImages(req: RouteRequest, res: RouteResponse): Promise<void> {
      const actor = await authenticate(req, res, { adminOnly: true });
      if (actor === null) return;
      const parsed = parseAndValidateBody(req.body);
      if (!parsed.ok) {
        res.status(parsed.status).json({ error: parsed.message });
        return;
      }
      const images = (parsed.value as { images?: unknown } | null)?.images;
      if (
        !Array.isArray(images) ||
        images.length > PIN_IMAGES_MAX ||
        !images.every((i) => typeof i === 'string')
      ) {
        res.status(400).json({ error: `images must be an array of at most ${PIN_IMAGES_MAX} strings` });
        return;
      }
      const doFetch: typeof fetch =
        deps.fetchImpl ?? (pinnedFetch ??= createPinnedFetch({ timeoutMs: REQUEST_TIMEOUT_MS }));
      const results = await Promise.all(
        (images as string[]).map(async (image) => {
          const out = await resolveImageDigest(image, { fetch: doFetch });
          return 'pinned' in out ? { image, pinned: out.pinned } : { image, error: out.error };
        }),
      );
      res.status(200).json({ results });
    },
  };
}

/**
 * Back-compat alias — the admin Connector registry route bundle. Equivalent to
 * `createConnectorRouteHandlers({ bus, mode: 'admin' })`. Kept so the existing
 * registration + tests keep their name.
 */
export function createAdminConnectorRouteHandlers(deps: AdminRouteDeps) {
  return createConnectorRouteHandlers({ ...deps, mode: 'admin' });
}

// --- registration ---------------------------------------------------------

/**
 * Register the admin routes against @ax/http-server. Returned unregister
 * callbacks should be tracked by the plugin and called on shutdown so a re-init
 * (tests) doesn't trip duplicate-route.
 */
export async function registerAdminConnectorRoutes(
  bus: HookBus,
  initCtx: AgentContext,
): Promise<Array<() => void>> {
  const handlers = createConnectorRouteHandlers({ bus, mode: 'admin' });
  const routes: Array<{
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    path: string;
    handler: (req: RouteRequest, res: RouteResponse) => Promise<void>;
  }> = [
    { method: 'GET', path: '/admin/connectors', handler: handlers.list },
    { method: 'POST', path: '/admin/connectors', handler: handlers.create },
    // Slice 2c — agent requests awaiting approval, and Dismiss. The router
    // prefers an exact path over a `:id` pattern, so `authored` would shadow a
    // connector with that id — no NEW connector may take it
    // (`assertConnectorIdCreatable`). Approving is creating: POST
    // /admin/connectors clears the requests.
    { method: 'GET', path: '/admin/connectors/authored', handler: handlers.listAuthoredProposals },
    {
      method: 'DELETE',
      path: '/admin/connectors/authored/:connectorId',
      handler: handlers.dismissAuthoredProposal,
    },
    // TASK-1100 — directory search. Exact paths beat `:id` whatever the
    // registration order, so `directory` is reserved like `authored`.
    { method: 'GET', path: '/admin/connectors/directory', handler: handlers.directorySearch },
    { method: 'POST', path: '/admin/connectors/pin-images', handler: handlers.pinImages },
    { method: 'GET', path: '/admin/connectors/:id', handler: handlers.show },
    { method: 'PATCH', path: '/admin/connectors/:id', handler: handlers.update },
    { method: 'DELETE', path: '/admin/connectors/:id', handler: handlers.destroy },
    { method: 'POST', path: '/admin/connectors/:id/test', handler: handlers.test },
    // TASK-737 — per-tool default permissions (editor-only; see handlers).
    {
      method: 'GET',
      path: '/admin/connectors/:id/tool-permissions',
      handler: handlers.toolPermissions,
    },
    {
      method: 'PUT',
      path: '/admin/connectors/:id/tool-permissions',
      handler: handlers.setToolPermissions,
    },
  ];
  const unregisters: Array<() => void> = [];
  for (const route of routes) {
    const result = await bus.call<unknown, { unregister: () => void }>(
      'http:register-route',
      initCtx,
      route,
    );
    unregisters.push(result.unregister);
  }
  return unregisters;
}

/**
 * Register the `/settings/connectors` routes against @ax/http-server (TASK-129).
 * Slice 2a: list + show only (slice 2c moved agent requests to the admin
 * bundle: `/admin/connectors/authored`). The writes (POST,
 * PATCH, DELETE, and the tool-permissions GET/PUT) were removed: admins write
 * connector definitions via `/admin/connectors`. Because GET still shares
 * `/settings/connectors` and `/settings/connectors/:id`, a write there answers
 * 405 (Allow: GET) from the router; `/settings/connectors/:id/tool-permissions`
 * has no route at all, so it 404s.
 *
 * NOTE: there is deliberately no `/settings/connectors/:id/test` — the Test
 * probe is an admin curation action, not part of user authoring.
 *
 * Returned unregister callbacks should be tracked by the plugin and called on
 * shutdown so a re-init (tests) doesn't trip duplicate-route.
 */
export async function registerUserConnectorRoutes(
  bus: HookBus,
  initCtx: AgentContext,
): Promise<Array<() => void>> {
  const handlers = createConnectorRouteHandlers({ bus, mode: 'user' });
  const routes: Array<{
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    path: string;
    handler: (req: RouteRequest, res: RouteResponse) => Promise<void>;
  }> = [
    { method: 'GET', path: '/settings/connectors', handler: handlers.list },
    // Reads only: the agent rail's Add list, the key dialogs and the skill editor
    // read these as non-admins. Writes, and the tool-permissions routes (whose
    // only client is the admin editor), live under `/admin/connectors`.
    { method: 'GET', path: '/settings/connectors/:id', handler: handlers.show },
  ];
  const unregisters: Array<() => void> = [];
  for (const route of routes) {
    const result = await bus.call<unknown, { unregister: () => void }>(
      'http:register-route',
      initCtx,
      route,
    );
    unregisters.push(result.unregister);
  }
  return unregisters;
}
