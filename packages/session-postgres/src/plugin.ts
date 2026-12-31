import {
  createLogger,
  faultLogFields,
  PluginError,
  type AgentContext,
  type AgentContextAudience,
  type AgentContextSource,
  type Logger,
  type Plugin,
} from '@ax/core';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { z, type ZodType } from 'zod';
import {
  createInbox,
  type ClaimResult,
  type Inbox,
  type InboxEntry,
} from './inbox.js';
import { ListenConnection } from './listen-connection.js';
import { runSessionMigration, type SessionDatabase } from './migrations.js';
import {
  createSessionStore,
  OWNER_MISSING,
  UNKNOWN_SESSION,
  type AgentConfig,
  type AgentIdentityConfig,
  type SessionStore,
} from './store.js';

// ---------------------------------------------------------------------------
// @ax/session-postgres
//
// Postgres-backed peer of @ax/session-inmemory. Same five service hooks,
// same observable contract — only the storage differs.
//
// Why this plugin takes its own connectionString instead of reaching the
// shared pool via `database:get-instance`:
//
//   LISTEN/NOTIFY needs a dedicated client held open for the lifetime of
//   the subscription. A pooled connection can be returned to its idle set
//   mid-listen, breaking the binding. So we open both a pg.Pool (for
//   queries) and a dedicated LISTEN connection (`ListenConnection`)
//   directly, side-by-side, against the same connectionString. The
//   eventbus-postgres plugin set this precedent — we follow it
//   intentionally for the same reason. When Postgres ends the LISTEN
//   connection (a restart, a failover), it reconnects with backoff and
//   LISTENs on every waited-on channel again before anyone can use it
//   (TASK-1061).
//
//   This is an INTENTIONAL bypass of the database hook. Any postgres
//   plugin that needs LISTEN follows the same shape.
//
// Hook contract: identical to @ax/session-inmemory. The contract tests
// in `src/__tests__/plugin.test.ts` exercise the same surface; if both
// plugins ever drift, those tests are the canary.
//
// Cross-replica wakeup: `session:queue-work` fires `pg_notify` on a
// per-session channel; `session:claim-work` blocks on LISTEN of the same
// channel. So a queue on instance A wakes a claim on instance B against
// the same database.
// ---------------------------------------------------------------------------

const PLUGIN_NAME = '@ax/session-postgres';

// TASK-1058: the same codes, for the same pg-pool 3.13.0 messages, as
// @ax/database-postgres (copied, not imported: no cross-plugin imports).
// - `index.js:224` (`db-checkout-timeout`): the pool was full when the caller
//   asked, so it queued, and its wait ran out first. Usually starvation, but
//   in an outage the queued callers get it too.
// - `:276` (`db-connect-timeout`): the pool had room, and the database didn't
//   answer the new connection opened for the caller.
// timeouts.test.ts pins both against the real pool.
const CHECKOUT_TIMEOUT_CODES: ReadonlyMap<string, string> = new Map([
  ['timeout exceeded when trying to connect', 'db-checkout-timeout'],
  ['Connection terminated due to connection timeout', 'db-connect-timeout'],
]);

/**
 * Sets `code` on pg-pool's checkout-timeout errors and rethrows that same
 * object (message, stack, cause and class stay pg-pool's). Only an exact
 * message match with no code of its own is tagged.
 */
function tagCheckoutTimeout(err: unknown): never {
  if (err instanceof Error && (err as { code?: unknown }).code === undefined) {
    const code = CHECKOUT_TIMEOUT_CODES.get(err.message);
    if (code !== undefined) (err as { code?: string }).code = code;
  }
  throw err;
}

const DEFAULT_CHECKOUT_TIMEOUT_MS = 5_000;
// TASK-1061: pg's TCP keepalive is off by default. First probe after this long
// idle; Node then probes every 1 s, 10 times (its documented setKeepAlive
// socket options), so a dead peer shows up in about 20 s. Not configurable.
const KEEPALIVE_INITIAL_DELAY_MS = 10_000;
const DEFAULT_STATEMENT_TIMEOUT_MS = 30_000;
// The text sessions were started with is emptied after 7 days (see
// `emptyStartTexts` in store.ts): three minutes after boot, out of its way, then daily.
const EMPTY_START_TEXTS_FIRST_MS = 3 * 60_000;
const EMPTY_START_TEXTS_EVERY_MS = 24 * 60 * 60 * 1000;
// Node turns a longer timer into 1 ms, and Postgres refuses a longer
// statement_timeout (which would fail every connect).
const MAX_TIMEOUT_MS = 2_147_483_647;

export interface SessionPostgresConfig {
  connectionString: string;
  poolMax?: number;
  /**
   * How long a caller waits for a pooled connection, including a new one the
   * database has to answer. Each connect of the dedicated LISTEN connection
   * (at boot, and every reconnect) gets the same bound, for startup only: the
   * re-LISTEN replay after it isn't bounded (see listen-connection.ts). A pooled timeout
   * carries a code (TASK-1058): `db-checkout-timeout` when the pool was full
   * and the caller queued, `db-connect-timeout` when the database didn't
   * answer a new connection. The LISTEN connection's timeout (pg's own)
   * carries none. A whole number of ms from 1 to 2147483647; default 5000.
   * Maps to pg's `connectionTimeoutMillis`.
   */
  checkoutTimeoutMs?: number;
  /**
   * How long one statement on a pooled connection may run, a lock wait
   * included, before Postgres cancels it with SQLSTATE `57014`. The connection
   * stays usable and a surrounding transaction rolls back. A whole number of
   * ms from 1 to 2147483647; default 30000. Maps to pg's `statement_timeout`.
   * Pool only: the LISTEN connection gets none, because waiting for a
   * notification isn't a statement.
   */
  statementTimeoutMs?: number;
  /**
   * Optional logger for background connection failures that don't ride a
   * request (e.g., a postgres restart in k8s): `session_postgres_pool_error`
   * when an idle pooled connection fails, `session_postgres_client_error` when
   * a checked-out one does (TASK-1058), `session_postgres_listen_client_error`
   * (every 'error' event) when the LISTEN connection does, and
   * `session_postgres_listen_connect_failed` (warn) for each of its connect
   * attempts that fails, boot's included (TASK-1061). The daily emptying of
   * old start texts logs `session_postgres_empty_start_texts_failed`. All five
   * carry codes only (`faultLogFields`). It also logs
   * `session_postgres_start_texts_emptied` (info) with a count. Defaults to a
   * stdout JSON logger tagged `reqId=session-postgres-bg`. Tests can pass a
   * noop or recording logger.
   */
  logger?: Logger;
}

// Same input/output shapes as session-inmemory — kept here as locally
// declared interfaces rather than imported across the plugin boundary
// (Invariant 2: no cross-plugin imports). The contract is the bus shape;
// type duplication is fine.
export interface SessionCreateInput {
  sessionId: string;
  workspaceRoot: string;
  /**
   * Owner triple. Required for sessions minted via the Week-9.5
   * orchestrator path; pre-9.5 callers MAY omit it, in which case the
   * v2 row is not written and `session:get-config` will reject with
   * `owner-missing`.
   *
   * Week 10–12 Task 15: optional `conversationId` ties this session to a
   * persisted conversation row; the runner reads it back via
   * `session:get-config` and uses it as the workspace / runner-session
   * lookup key (Phase E — replay-from-history is gone, the runner relies
   * on SDK `resume(sessionId)` against its native on-disk transcript
   * instead). Null/undefined for non-conversation sessions.
   */
  owner?: {
    userId: string;
    agentId: string;
    agentConfig: AgentConfig;
    conversationId?: string | null;
    /**
     * TASK-181: host-derived session origin — `'routine'` for a scheduled
     * @ax/routines fire, `'user'`/absent for a user turn, `'external'`
     * (TASK-1091) when a person with no access to the agent is present.
     * Persisted on the v2 row; echoed back by `session:resolve-token`.
     * Host-only — never from the runner wire.
     */
    source?: AgentContextSource | null;
    /**
     * TASK-1091: host-derived audience (`ctx.audience`) — `'private'`/absent
     * or `'shared'`. Persisted and echoed exactly like `source`, and host-only
     * for the same reason: it decides what memory the runner's calls may read.
     */
    audience?: AgentContextAudience | null;
  };
}
export interface SessionCreateOutput {
  sessionId: string;
  token: string;
}
export interface SessionResolveTokenInput {
  token: string;
}
export type SessionResolveTokenOutput =
  | {
      sessionId: string;
      workspaceRoot: string;
      userId: string | null;
      agentId: string | null;
      /**
       * Conversation this session is bound to (Task 15). Null for canary /
       * admin sessions or for any session minted before Task 15. Used by
       * the IPC server to stamp ctx.conversationId on every per-request
       * AgentContext so runner-fired `chat:turn-end` subscribers see the
       * binding (auto-append, clearActiveReqId, SSE done-frame).
       */
      conversationId: string | null;
      /**
       * TASK-181: host-derived session origin. The IPC server stamps it onto
       * the per-request AgentContext so the happy-path runner-completed
       * `chat:end` carries `source: 'routine'` for scheduled fires. Null ≡
       * user / canary / pre-TASK-181. A stored value this build doesn't know
       * reads as `'unrecognized'` (TASK-1213; TASK-1091 fail closed): read
       * back only, since `session:create` still refuses it.
       */
      source: AgentContextSource | null;
      /**
       * TASK-1091: host-derived audience, stamped like `source`. REQUIRED on
       * the reply (null when unset) so a resolver that forgot it fails at the
       * bus instead of reading as private. Null ≡ private; a stored value this
       * build doesn't know reads as `'shared'` (fail closed).
       */
      audience: AgentContextAudience | null;
    }
  | null;
export type SessionGetConfigInput = Record<string, never>;
export interface SessionGetConfigOutput {
  userId: string;
  agentId: string;
  agentConfig: AgentConfig;
  /**
   * Conversation this session is bound to (Week 10–12 Task 15). Null
   * for non-conversation sessions. Storage-only at this layer — the
   * session backend just persists what the orchestrator passed at
   * create time and hands it back unchanged.
   *
   * The IPC handler for `session.get-config` (in `@ax/ipc-core`)
   * enriches its wire response with `runnerSessionId` via a separate
   * `conversations:get-metadata` round-trip; the runner reads BOTH
   * fields from that wire response and uses them to decide between a
   * fresh SDK boot and an SDK `resume(sessionId)`. There is no
   * separate fetch-history IPC. (I4 — `runnerSessionId` lives in
   * `@ax/conversations`, not here.)
   */
  conversationId: string | null;
}
export interface SessionQueueWorkInput {
  sessionId: string;
  entry: InboxEntry;
}
export interface SessionQueueWorkOutput {
  cursor: number;
}
export interface SessionClaimWorkInput {
  sessionId: string;
  cursor: number;
  timeoutMs: number;
}
export type SessionClaimWorkOutput = ClaimResult;
export interface SessionTerminateInput {
  sessionId: string;
}
export type SessionTerminateOutput = Record<string, never>;

// ---------------------------------------------------------------------------
// session:is-alive — host-internal liveness probe (Week 10–12 Task 16, J6).
// True iff the row exists AND `terminated = false`. Nonexistent sessionIds
// return `{ alive: false }` rather than throwing — see session-inmemory's
// twin handler for rationale.
// ---------------------------------------------------------------------------
export interface SessionIsAliveInput {
  sessionId: string;
}
export interface SessionIsAliveOutput {
  alive: boolean;
}

// ---------------------------------------------------------------------------
// Runtime `returns` contracts (ARCH-6). Structurally identical to
// @ax/session-inmemory's copy — same boundary cost as the I/O interface
// duplication above (I2: no cross-plugin import; the bus shape is the
// contract). Each is a per-registration, in-process shape assertion the
// HookBus enforces on the handler's return value. Casts to `ZodType<...>`
// bridge zod's inferred type to the interface where `.optional()`/`.nullable()`
// can't be proven assignable; `return-schemas.test.ts` is the real drift guard.
// ---------------------------------------------------------------------------
const AgentMessageSchema = z.object({
  role: z.union([z.literal('user'), z.literal('assistant')]),
  content: z.string(),
  contentBlocks: z.array(z.unknown()).optional(),
  turnId: z.string().optional(),
});

export const SessionCreateOutputSchema = z.object({
  sessionId: z.string(),
  token: z.string(),
}) as unknown as ZodType<SessionCreateOutput>;

export const SessionResolveTokenOutputSchema = z
  .object({
    sessionId: z.string(),
    workspaceRoot: z.string(),
    userId: z.string().nullable(),
    agentId: z.string().nullable(),
    conversationId: z.string().nullable(),
    // TASK-181 — host-derived session origin echoed onto the resolve result.
    // TASK-1091 widened it: a stored 'external' must pass, or every IPC call
    // of that session would fail at this schema. TASK-1213 widened it again
    // for the same reason: the store reads a stored source it can't place as
    // 'unrecognized'. Read back only; session:create still refuses it.
    source: z.enum(['routine', 'user', 'external', 'unrecognized']).nullable(),
    // TASK-1091 — required + nullable: a z.object strips an undeclared key,
    // which would make a shared session's IPC ctx look private.
    audience: z.enum(['private', 'shared']).nullable(),
  })
  .nullable() as unknown as ZodType<SessionResolveTokenOutput>;

export const SessionGetConfigOutputSchema = z.object({
  userId: z.string(),
  agentId: z.string(),
  agentConfig: z.object({
    displayName: z.string(),
    systemPromptAugment: z.string(),
    systemPromptBootstrapAugment: z.string().optional(),
    allowedTools: z.array(z.string()),
    // Optional — absent on rows persisted before the field existed.
    disallowedTools: z.array(z.string()).optional(),
    mcpConfigIds: z.array(z.string()),
    model: z.string(),
    // z.string(), not a zod enum — wire is a transport boundary; the
    // authoritative allow-list (SUPPORTED_RUNNERS) lives in @ax/agents.
    runner: z.string(),
    // TASK-989 — optional; a z.object would silently strip it if undeclared.
    identity: z
      .object({
        identity: z.string(),
        soul: z.string(),
        instructions: z.string(),
        bootstrapMode: z.boolean(),
      })
      .optional(),
  }),
  conversationId: z.string().nullable(),
}) as unknown as ZodType<SessionGetConfigOutput>;

export const SessionQueueWorkOutputSchema = z.object({
  cursor: z.number(),
}) as unknown as ZodType<SessionQueueWorkOutput>;

export const SessionClaimWorkOutputSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('user-message'),
    payload: AgentMessageSchema,
    reqId: z.string(),
    cursor: z.number(),
  }),
  z.object({ type: z.literal('cancel'), cursor: z.number() }),
  // TASK-688. Same `returns`-contract rule as the AW-6 arm below.
  z.object({ type: z.literal('interrupt'), cursor: z.number() }),
  // AW-6. Must appear here as well as on the wire schema: this is the
  // `returns` contract the bus validates the handler against, and a variant
  // missing from it is refused at the hook boundary before it ever reaches
  // @ax/ipc-core's handler.
  z.object({
    type: z.literal('host-note'),
    note: z.string(),
    reqId: z.string().min(1).max(128),
    cursor: z.number(),
  }),
  z.object({
    type: z.literal('decision-resolved'),
    decisionId: z.string(),
    outcome: z.enum(['approved', 'dismissed']),
    note: z.string(),
    // TASK-278: mirrors @ax/session-inmemory — the continuation correlation.
    reqId: z.string().min(1).max(128).optional(),
    cursor: z.number(),
  }),
  z.object({ type: z.literal('timeout'), cursor: z.number() }),
]) as unknown as ZodType<SessionClaimWorkOutput>;

export const SessionTerminateOutputSchema =
  z.object({}).strict() as unknown as ZodType<SessionTerminateOutput>;

export const SessionIsAliveOutputSchema = z.object({
  alive: z.boolean(),
}) as unknown as ZodType<SessionIsAliveOutput>;

function requireString(
  value: unknown,
  field: string,
  hookName: string,
): asserts value is string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName,
      message: `'${field}' must be a non-empty string`,
    });
  }
}

/** Like requireString but allows the empty string — for fields that are
 * legitimately empty (e.g. `systemPromptAugment`, '' when no
 * `system-prompt:augment:*` provider contributes). */
function requireStringAllowEmpty(
  value: unknown,
  field: string,
  hookName: string,
): asserts value is string {
  if (typeof value !== 'string') {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName,
      message: `'${field}' must be a string`,
    });
  }
}

/** For optional fields that must be a string WHEN present (e.g.
 * `systemPromptBootstrapAugment`, absent on session rows persisted before
 * the field existed). undefined is fine; anything else non-string throws. */
function requireOptionalString(
  value: unknown,
  field: string,
  hookName: string,
): asserts value is string | undefined {
  if (value === undefined) return;
  if (typeof value !== 'string') {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName,
      message: `'${field}' must be a string when present`,
    });
  }
}

function requireNonNegativeInt(
  value: unknown,
  field: string,
  hookName: string,
): asserts value is number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName,
      message: `'${field}' must be a non-negative integer`,
    });
  }
}

// AgentMessage.role narrowed to 'user' | 'assistant' in Phase 7 — must stay
// in lockstep with @ax/core's AgentMessage type and @ax/ipc-protocol's
// AgentMessageSchema. This is a trust-boundary check: the IPC server feeds
// untrusted wire payloads through `session:queue-work`, and a divergence
// here would create a second source of truth for what 'valid role' means.
const VALID_ROLES = new Set(['user', 'assistant']);

// ---------------------------------------------------------------------------
// validateOwner — runs at session:create time on the optional `owner`
// field. We require the full triple (no half-set owners) because a
// session that's "kind of" owned is exactly the bug I10 is meant to
// prevent. Mirrors @ax/session-inmemory's validateOwner so the two
// backends reject identical inputs identically.
// ---------------------------------------------------------------------------
function validateOwner(
  raw: unknown,
  hookName: string,
):
  | {
      userId: string;
      agentId: string;
      agentConfig: AgentConfig;
      conversationId: string | null;
      source: AgentContextSource | null;
      audience: AgentContextAudience | null;
    }
  | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'object' || raw === null) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName,
      message: `'owner' must be an object when present`,
    });
  }
  const userId = (raw as { userId?: unknown }).userId;
  const agentId = (raw as { agentId?: unknown }).agentId;
  const agentConfig = (raw as { agentConfig?: unknown }).agentConfig;
  const conversationIdRaw = (raw as { conversationId?: unknown }).conversationId;
  const sourceRaw = (raw as { source?: unknown }).source;
  const audienceRaw = (raw as { audience?: unknown }).audience;
  requireString(userId, 'owner.userId', hookName);
  requireString(agentId, 'owner.agentId', hookName);
  if (typeof agentConfig !== 'object' || agentConfig === null) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName,
      message: `'owner.agentConfig' must be an object`,
    });
  }
  const cfg = agentConfig as Record<string, unknown>;
  requireString(cfg.displayName, 'owner.agentConfig.displayName', hookName);
  // systemPromptAugment is '' whenever no augment provider is registered.
  requireStringAllowEmpty(
    cfg.systemPromptAugment,
    'owner.agentConfig.systemPromptAugment',
    hookName,
  );
  // systemPromptBootstrapAugment is optional — absent on session rows
  // persisted before this field existed.
  requireOptionalString(
    cfg.systemPromptBootstrapAugment,
    'owner.agentConfig.systemPromptBootstrapAugment',
    hookName,
  );
  requireString(cfg.model, 'owner.agentConfig.model', hookName);
  requireString(cfg.runner, 'owner.agentConfig.runner', hookName);
  if (!Array.isArray(cfg.allowedTools) || !cfg.allowedTools.every((t) => typeof t === 'string')) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName,
      message: `'owner.agentConfig.allowedTools' must be a string[]`,
    });
  }
  // disallowedTools is optional — absent on session rows persisted before
  // this field existed. A string[] WHEN present.
  if (
    cfg.disallowedTools !== undefined &&
    (!Array.isArray(cfg.disallowedTools) ||
      !cfg.disallowedTools.every((t) => typeof t === 'string'))
  ) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName,
      message: `'owner.agentConfig.disallowedTools' must be a string[] when present`,
    });
  }
  if (!Array.isArray(cfg.mcpConfigIds) || !cfg.mcpConfigIds.every((t) => typeof t === 'string')) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName,
      message: `'owner.agentConfig.mcpConfigIds' must be a string[]`,
    });
  }
  // identity — TASK-989 — optional (absent on rows persisted before this field
  // and when the host has no identity store). Prompt prose only; the shape
  // check here is defensive, sizes were bounded when the text was written.
  const identity = parseOptionalIdentity(cfg.identity, hookName);
  // conversationId — optional. Accept `string|null|undefined`. Reject
  // empty strings so a wiring bug fails loud rather than silently
  // storing an unbound session.
  let conversationId: string | null;
  if (conversationIdRaw === undefined || conversationIdRaw === null) {
    conversationId = null;
  } else if (typeof conversationIdRaw === 'string' && conversationIdRaw.length > 0) {
    if (conversationIdRaw.length > 256) {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        hookName,
        message: `'owner.conversationId' must be ≤ 256 chars`,
      });
    }
    conversationId = conversationIdRaw;
  } else {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName,
      message: `'owner.conversationId' must be a non-empty string or null/undefined`,
    });
  }
  // source — TASK-181, widened by TASK-1091 — optional, accepts 'routine' |
  // 'user' | 'external' | null | undefined. Reject anything else so a wiring
  // bug (or a smuggled value) fails loud. That includes 'unrecognized'
  // (TASK-1213): it is only ever read back, never written. The runner never
  // reaches this hook; the only writers are the orchestrator (forwarding
  // ctx.source) and test harnesses. Mirrors the inmemory backend.
  let source: AgentContextSource | null;
  if (sourceRaw === undefined || sourceRaw === null) {
    source = null;
  } else if (sourceRaw === 'routine' || sourceRaw === 'user' || sourceRaw === 'external') {
    source = sourceRaw;
  } else {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName,
      message: `'owner.source' must be 'routine', 'user', 'external', or null/undefined`,
    });
  }
  // audience — TASK-1091 — optional, accepts 'private' | 'shared' | null |
  // undefined, and rejects anything else, for the same reasons as `source`.
  // Mirrors the inmemory backend.
  let audience: AgentContextAudience | null;
  if (audienceRaw === undefined || audienceRaw === null) {
    audience = null;
  } else if (audienceRaw === 'private' || audienceRaw === 'shared') {
    audience = audienceRaw;
  } else {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName,
      message: `'owner.audience' must be 'private', 'shared', or null/undefined`,
    });
  }
  return {
    userId,
    agentId,
    agentConfig: {
      displayName: cfg.displayName as string,
      systemPromptAugment: cfg.systemPromptAugment as string,
      ...(cfg.systemPromptBootstrapAugment !== undefined
        ? { systemPromptBootstrapAugment: cfg.systemPromptBootstrapAugment as string }
        : {}),
      allowedTools: cfg.allowedTools as string[],
      ...(cfg.disallowedTools !== undefined
        ? { disallowedTools: cfg.disallowedTools as string[] }
        : {}),
      mcpConfigIds: cfg.mcpConfigIds as string[],
      model: cfg.model as string,
      runner: cfg.runner as string,
      ...(identity !== undefined ? { identity } : {}),
    },
    conversationId,
    source,
    audience,
  };
}

// TASK-989 — `owner.agentConfig.identity` must be absent or exactly an object
// with three strings and a boolean. Rebuilt field by field so unknown keys
// never reach the JSONB snapshot. Mirrors @ax/session-inmemory.
function parseOptionalIdentity(
  raw: unknown,
  hookName: string,
): AgentIdentityConfig | undefined {
  if (raw === undefined) return undefined;
  const r = raw as Record<string, unknown> | null;
  if (
    typeof raw !== 'object' ||
    r === null ||
    typeof r.identity !== 'string' ||
    typeof r.soul !== 'string' ||
    typeof r.instructions !== 'string' ||
    typeof r.bootstrapMode !== 'boolean'
  ) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName,
      message: `'owner.agentConfig.identity' must be { identity, soul, instructions: string; bootstrapMode: boolean } when present`,
    });
  }
  return {
    identity: r.identity,
    soul: r.soul,
    instructions: r.instructions,
    bootstrapMode: r.bootstrapMode,
  };
}

/**
 * Cap on the host-authored `decision-resolved` note. Mirrors the wire schema's
 * bound in @ax/ipc-protocol — a note that passes here but fails there would
 * make the runner's poll error out at exactly this cursor and never advance.
 */
const DECISION_NOTE_MAX = 2000;

/**
 * Cap on the host-authored `host-note` note. Mirrors `HOST_NOTE_MAX` in
 * @ax/ipc-protocol, for the same reason as above.
 */
const HOST_NOTE_MAX = 4000;

function requireInboxEntry(
  value: unknown,
  hookName: string,
): asserts value is InboxEntry {
  if (typeof value !== 'object' || value === null) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName,
      message: `'entry' must be an object`,
    });
  }
  const type = (value as { type?: unknown }).type;
  if (type === 'user-message') {
    const payload = (value as { payload?: unknown }).payload;
    if (
      typeof payload !== 'object' ||
      payload === null ||
      typeof (payload as { content?: unknown }).content !== 'string'
    ) {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        hookName,
        message: `'entry.payload' must be an AgentMessage`,
      });
    }
    const role = (payload as { role?: unknown }).role;
    if (typeof role !== 'string' || !VALID_ROLES.has(role)) {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        hookName,
        message: `'entry.payload.role' must be 'user' | 'assistant'`,
      });
    }
    // J9: every server-delivered user message MUST carry the host-minted
    // reqId so the runner can stamp event.stream-chunk emissions with
    // it. Mirrors @ax/session-inmemory.
    const reqId = (value as { reqId?: unknown }).reqId;
    if (typeof reqId !== 'string' || reqId.length === 0) {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        hookName,
        message: `'entry.reqId' must be a non-empty string for user-message entries`,
      });
    }
    return;
  }
  if (type === 'cancel') return;
  // TASK-688. Payload-free: nothing to validate, and `inboxPayload` stores null.
  if (type === 'interrupt') return;
  if (type === 'host-note') {
    const note = (value as { note?: unknown }).note;
    if (typeof note !== 'string' || note.length === 0 || note.length > HOST_NOTE_MAX) {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        hookName,
        message: `'entry.note' must be a non-empty string of at most ${HOST_NOTE_MAX} characters`,
      });
    }
    const reqId = (value as { reqId?: unknown }).reqId;
    if (typeof reqId !== 'string' || reqId.length === 0 || reqId.length > 128) {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        hookName,
        message: `'entry.reqId' is required: a non-empty string of at most 128 characters for host-note entries`,
      });
    }
    return;
  }
  // AW-6. `decision-resolved` is HOST-INTERNAL: it is produced only by
  // @ax/decisions after a human answered, and no IPC action routes to
  // `session:queue-work`. The checks below are the trust-boundary belt anyway
  // — the note is prose the RUNNER hands straight to the model, so a
  // malformed or unbounded one is worth refusing at the producer rather than
  // discovering at the wire schema (which would fail the runner's poll and
  // wedge it at this cursor).
  //
  // The cap matches @ax/ipc-protocol's `SessionNextMessageResponseSchema`
  // note bound. Two copies of a number is how they stop agreeing, but the
  // alternative is importing the wire schema into a storage plugin — a
  // dependency this package deliberately does not have.
  if (type === 'decision-resolved') {
    const decisionId = (value as { decisionId?: unknown }).decisionId;
    if (typeof decisionId !== 'string' || decisionId.length === 0) {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        hookName,
        message: `'entry.decisionId' must be a non-empty string for decision-resolved entries`,
      });
    }
    const outcome = (value as { outcome?: unknown }).outcome;
    if (outcome !== 'approved' && outcome !== 'dismissed') {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        hookName,
        message: `'entry.outcome' must be 'approved' | 'dismissed'`,
      });
    }
    const note = (value as { note?: unknown }).note;
    if (typeof note !== 'string' || note.length === 0 || note.length > DECISION_NOTE_MAX) {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        hookName,
        message: `'entry.note' must be a non-empty string of at most ${DECISION_NOTE_MAX} characters`,
      });
    }
    // TASK-278: mirrors @ax/session-inmemory — the continuation correlation
    // is optional, but when present it must be a real id.
    const reqId = (value as { reqId?: unknown }).reqId;
    if (reqId !== undefined && (typeof reqId !== 'string' || reqId.length === 0 || reqId.length > 128)) {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        hookName,
        message: `'entry.reqId' must be a non-empty string of at most 128 characters for decision-resolved entries`,
      });
    }
    return;
  }
  throw new PluginError({
    code: 'invalid-payload',
    plugin: PLUGIN_NAME,
    hookName,
    message: `'entry.type' must be 'user-message', 'cancel', 'interrupt', 'host-note' or 'decision-resolved'`,
  });
}

function validateConnectionString(connectionString: unknown): void {
  if (typeof connectionString !== 'string' || connectionString.length === 0) {
    throw new PluginError({
      code: 'invalid-config',
      plugin: PLUGIN_NAME,
      message: `${PLUGIN_NAME}: connectionString must be a non-empty string`,
    });
  }
  if (!/^postgres(ql)?:\/\//.test(connectionString)) {
    throw new PluginError({
      code: 'invalid-config',
      plugin: PLUGIN_NAME,
      message: `${PLUGIN_NAME}: connectionString must start with postgres:// or postgresql://`,
    });
  }
}

// pg lays the connection string's query parameters over the explicit config,
// so `?statement_timeout=0` (or a bare `?statement_timeout`, which pg reads as
// unset) would silently replace statementTimeoutMs or switch the bound off.
// The bound has one home: refuse the other. This refuses at least every key
// pg would read (pg-connection-string parses with `new URL`): the query ends
// at the first `#`, and tab, LF and CR are dropped everywhere before it is
// split, so they can't break up a key or an escape. Each key is then decoded on its own (a malformed escape
// elsewhere can't hide it; a key with no `=` still counts), and any code unit
// at or below 0x20 is dropped from it, because `new URL` trims control
// characters and spaces off the end of the string. `statement_timeout` has
// none of those, so stripping them can only refuse more. `options` isn't
// checked: pg always sends the explicit parameter, and Postgres applies it
// after `-c` options (measured on 16). Linear: no backtracking regex.
function refuseStatementTimeoutInConnectionString(connectionString: string): void {
  const queryStart = connectionString.indexOf('?');
  if (queryStart === -1) return;
  const hashAt = connectionString.indexOf('#', queryStart);
  const query = connectionString
    .slice(queryStart + 1, hashAt === -1 ? undefined : hashAt)
    .replace(/[\t\n\r]/g, '');
  for (const part of query.split('&')) {
    const rawKey = part.split('=', 1)[0] ?? '';
    let key = rawKey;
    try {
      key = decodeURIComponent(rawKey);
    } catch {
      // A malformed escape in this key: compare it raw.
    }
    if (key.replace(/[\x00-\x20]/g, '') === 'statement_timeout') {
      throw new PluginError({
        code: 'invalid-config',
        plugin: PLUGIN_NAME,
        message: `${PLUGIN_NAME}: connectionString must not set statement_timeout; use statementTimeoutMs`,
      });
    }
  }
}

function resolveTimeoutMs(
  field: 'checkoutTimeoutMs' | 'statementTimeoutMs',
  value: unknown,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MAX_TIMEOUT_MS) {
    return value;
  }
  throw new PluginError({
    code: 'invalid-config',
    plugin: PLUGIN_NAME,
    message: `${PLUGIN_NAME}: ${field} must be a whole number of milliseconds from 1 to ${MAX_TIMEOUT_MS}`,
  });
}

export function createSessionPostgresPlugin(
  config: SessionPostgresConfig,
): Plugin {
  validateConnectionString(config.connectionString);
  refuseStatementTimeoutInConnectionString(config.connectionString);
  const checkoutTimeoutMs = resolveTimeoutMs(
    'checkoutTimeoutMs',
    config.checkoutTimeoutMs,
    DEFAULT_CHECKOUT_TIMEOUT_MS,
  );
  const statementTimeoutMs = resolveTimeoutMs(
    'statementTimeoutMs',
    config.statementTimeoutMs,
    DEFAULT_STATEMENT_TIMEOUT_MS,
  );

  let pool: pg.Pool | undefined;
  let listen: ListenConnection | undefined;
  let kysely: Kysely<SessionDatabase> | undefined;
  let store: SessionStore | undefined;
  let inbox: Inbox | undefined;
  let firstEmptying: ReturnType<typeof setTimeout> | undefined;
  let dailyEmptying: ReturnType<typeof setInterval> | undefined;
  let emptying: Promise<void> | undefined;
  let shuttingDown = false;

  return {
    manifest: {
      name: PLUGIN_NAME,
      version: '0.0.0',
      registers: [
        'session:create',
        'session:resolve-token',
        'session:get-config',
        'session:queue-work',
        'session:claim-work',
        'session:terminate',
        // Week 10–12 Task 16 (J6): host-internal liveness probe used by the
        // chat-orchestrator to decide between routing to an existing
        // sandbox session vs. opening a fresh one.
        'session:is-alive',
      ],
      // We deliberately do NOT call `database:get-instance` — see header
      // comment. session-postgres opens its own pool + listen connection
      // because LISTEN can't share a pool.
      calls: [],
      // TASK-718: a deleted agent takes its session data with it. Payload is
      // `{ agentId, ownerId, ownerType }`; only `agentId` is read.
      subscribes: ['agents:deleted'],
    },

    async init({ bus }) {
      const bgLogger =
        config.logger ?? createLogger({ reqId: 'session-postgres-bg' });

      pool = new pg.Pool({
        connectionString: config.connectionString,
        max: config.poolMax ?? 10,
        // TASK-1056: pg waits forever by default. Bound a new connection the
        // database never answers (a hung connect also holds up pool.end()),
        // and let Postgres cancel a statement that runs or waits on a lock
        // past statementTimeoutMs; the connection stays usable.
        connectionTimeoutMillis: checkoutTimeoutMs,
        statement_timeout: statementTimeoutMs,
        // TASK-1061: a peer that vanishes without closing the connection is
        // otherwise never noticed on a quiet socket. Set here, not in the URL:
        // pg ignores a URL `keepalives` param. Detection takes ~20 s.
        keepAlive: true,
        keepAliveInitialDelayMillis: KEEPALIVE_INITIAL_DELAY_MS,
      });
      // pg.Pool emits 'error' when an IDLE pooled client fails (e.g., a
      // postgres restart in k8s closing an idle connection). Without a
      // listener Node treats it as unhandled and crashes the process. This
      // listener covers idle clients only; checked-out ones are covered next.
      pool.on('error', (err) => {
        bgLogger.error('session_postgres_pool_error', faultLogFields(err));
      });
      // TASK-1058: the same gap and the same fix as @ax/database-postgres
      // (TASK-1048). pg-pool listens for a client's 'error' only while the
      // client is idle in the pool: it removes that listener at checkout and
      // puts it back at release, and Kysely adds none. A checked-out client
      // whose session Postgres ends (a restart, a failover,
      // pg_terminate_backend) emits 'error' with nobody listening, and Node
      // turns that into an uncaught exception that ends the host. Our
      // transactions (session:create, the agents:deleted purge) keep a client
      // checked out through Kysely's ROLLBACK while its socket closes, and an
      // abrupt drop (a reset, a killed pod) does the same mid-statement. So a
      // checked-out client gets a listener for exactly as long as pg-pool's
      // is off ('acquire' fires before pg-pool removes its own; 'release'
      // fires after it puts it back). The caller still sees the failure: its
      // queries reject, and pg-pool drops the dead client at release. A client
      // that dies between queries emits twice (the server's error with its
      // SQLSTATE, then the socket closing); one that dies mid-query hands the
      // server's error to that query and emits only the socket close, which
      // has no code. Either way only the first event is logged. Codes only: a
      // driver's message can carry a host, a user or a query value.
      const checkedOutListeners = new WeakMap<pg.PoolClient, (err: Error) => void>();
      pool.on('acquire', (client) => {
        let listener = checkedOutListeners.get(client);
        if (listener === undefined) {
          let reported = false;
          listener = (err) => {
            if (reported) return;
            reported = true;
            bgLogger.error('session_postgres_client_error', faultLogFields(err));
          };
          checkedOutListeners.set(client, listener);
        }
        client.on('error', listener);
      });
      pool.on('release', (_err, client) => {
        const listener = checkedOutListeners.get(client);
        if (listener !== undefined) client.removeListener('error', listener);
      });
      // TASK-1058: pg-pool's checkout timeouts carry a code (see
      // tagCheckoutTimeout). Kysely checks connections out through `connect()`
      // alone and rethrows what it rejects with, so tagging here reaches every
      // caller; the listeners above stay on the real pool.
      const timedPool = pool;
      kysely = new Kysely<SessionDatabase>({
        dialect: new PostgresDialect({
          pool: { connect: () => timedPool.connect().catch(tagCheckoutTimeout), end: () => timedPool.end() },
        }),
      });

      // TASK-1061: the LISTEN connection reconnects with backoff when Postgres
      // ends it, and LISTENs on every channel the inbox still counts before
      // anyone can use it again. It also logs every 'error' event of its
      // clients (session_postgres_listen_client_error, codes only), so a
      // postgres restart can't crash the host through an unhandled 'error'.
      // Each connect's startup is bounded by checkoutTimeoutMs (TASK-1056; the
      // re-LISTEN replay isn't, see listen-connection.ts), and TCP
      // keepalive is on: this connection is idle most of the time, exactly
      // where a vanished peer goes unnoticed. Constructing it opens nothing.
      listen = new ListenConnection({
        connectionString: config.connectionString,
        connectTimeoutMs: checkoutTimeoutMs,
        keepAliveInitialDelayMs: KEEPALIVE_INITIAL_DELAY_MS,
        logger: bgLogger,
      });

      // Mid-init failure: the kernel rolls back plugins 0..N-1 (the ones
      // that already initialized), but does NOT call our shutdown — our
      // init didn't complete, partial state may not be safe to close.
      // So we still own the cleanup of partial allocations between the
      // migrate / connect awaits. A failed LISTEN connect has already
      // scheduled its next attempt; listen.shutdown() cancels it, so no
      // reconnect outlives a failed init.
      try {
        await runSessionMigration(kysely);
        await listen.ensureConnected();
      } catch (err) {
        await listen.shutdown();
        try {
          await kysely.destroy();
        } catch {
          // best-effort; destroy() also closes the pool, so we don't double-end.
        }
        listen = undefined;
        kysely = undefined;
        pool = undefined;
        throw err;
      }

      store = createSessionStore(kysely);
      inbox = createInbox({
        db: kysely,
        listen,
        isTerminated: async (sessionId) => {
          const rec = await store!.get(sessionId);
          return rec === null || rec.terminated;
        },
      });

      // ----- session:create -----
      bus.registerService<SessionCreateInput, SessionCreateOutput>(
        'session:create',
        PLUGIN_NAME,
        async (_ctx, input) => {
          const hookName = 'session:create';
          const sessionId = (input as { sessionId?: unknown })?.sessionId;
          const workspaceRoot = (input as { workspaceRoot?: unknown })?.workspaceRoot;
          const owner = (input as { owner?: unknown })?.owner;
          requireString(sessionId, 'sessionId', hookName);
          requireString(workspaceRoot, 'workspaceRoot', hookName);
          const validated = validateOwner(owner, hookName);
          const record = await store!.create(sessionId, workspaceRoot, validated);
          return { sessionId: record.sessionId, token: record.token };
        },
        { returns: SessionCreateOutputSchema },
      );

      // ----- session:resolve-token -----
      bus.registerService<SessionResolveTokenInput, SessionResolveTokenOutput>(
        'session:resolve-token',
        PLUGIN_NAME,
        async (_ctx, input) => {
          const hookName = 'session:resolve-token';
          const token = (input as { token?: unknown })?.token;
          requireString(token, 'token', hookName);
          return store!.resolveToken(token);
        },
        { returns: SessionResolveTokenOutputSchema },
      );

      // ----- session:get-config -----
      //
      // The runner calls this at boot via IPC. The IPC server's
      // authenticate() resolved the runner's bearer token to a sessionId
      // and stamped that onto ctx.sessionId — we read it here. There is
      // intentionally NO sessionId in the input; closing that door means
      // a runner can't ask for someone else's config. Sessions without
      // a v2 row return `owner-missing`; sessions that are unknown or
      // terminated return `unknown-session`.
      bus.registerService<SessionGetConfigInput, SessionGetConfigOutput>(
        'session:get-config',
        PLUGIN_NAME,
        async (ctx) => {
          const hookName = 'session:get-config';
          requireString(ctx.sessionId, 'ctx.sessionId', hookName);
          const record = await store!.get(ctx.sessionId);
          if (record === null || record.terminated) {
            throw new PluginError({
              code: UNKNOWN_SESSION,
              plugin: PLUGIN_NAME,
              hookName,
              message: `session '${ctx.sessionId}' does not exist or has been terminated`,
            });
          }
          if (
            record.userId === null ||
            record.agentId === null ||
            record.agentConfig === null
          ) {
            // Pre-9.5 session (no v2 row) OR a session minted by a
            // non-orchestrator caller. Either way, the runner has no
            // system prompt — refuse explicitly.
            throw new PluginError({
              code: OWNER_MISSING,
              plugin: PLUGIN_NAME,
              hookName,
              message: `session '${ctx.sessionId}' has no owner — minted before Week 9.5 or by a non-orchestrator caller`,
            });
          }
          return {
            userId: record.userId,
            agentId: record.agentId,
            agentConfig: record.agentConfig,
            // conversationId may be null for sessions created before
            // Task 15 (the column was added then) or for non-conversation
            // sessions (canary, admin probes). Either way, the runner
            // treats null as "no history to replay".
            conversationId: record.conversationId,
          };
        },
        { returns: SessionGetConfigOutputSchema },
      );

      // ----- session:queue-work -----
      bus.registerService<SessionQueueWorkInput, SessionQueueWorkOutput>(
        'session:queue-work',
        PLUGIN_NAME,
        async (_ctx, input) => {
          const hookName = 'session:queue-work';
          const sessionId = (input as { sessionId?: unknown })?.sessionId;
          const entry = (input as { entry?: unknown })?.entry;
          requireString(sessionId, 'sessionId', hookName);
          requireInboxEntry(entry, hookName);
          const record = await store!.get(sessionId);
          if (record === null || record.terminated) {
            throw new PluginError({
              code: UNKNOWN_SESSION,
              plugin: PLUGIN_NAME,
              hookName,
              message: `session '${sessionId}' does not exist or has been terminated`,
            });
          }
          return inbox!.queue(sessionId, entry);
        },
        { returns: SessionQueueWorkOutputSchema },
      );

      // ----- session:claim-work -----
      bus.registerService<SessionClaimWorkInput, SessionClaimWorkOutput>(
        'session:claim-work',
        PLUGIN_NAME,
        async (_ctx, input) => {
          const hookName = 'session:claim-work';
          const sessionId = (input as { sessionId?: unknown })?.sessionId;
          const cursor = (input as { cursor?: unknown })?.cursor;
          const timeoutMs = (input as { timeoutMs?: unknown })?.timeoutMs;
          requireString(sessionId, 'sessionId', hookName);
          requireNonNegativeInt(cursor, 'cursor', hookName);
          requireNonNegativeInt(timeoutMs, 'timeoutMs', hookName);
          const record = await store!.get(sessionId);
          if (record === null) {
            throw new PluginError({
              code: UNKNOWN_SESSION,
              plugin: PLUGIN_NAME,
              hookName,
              message: `session '${sessionId}' does not exist`,
            });
          }
          return inbox!.claim(sessionId, cursor, timeoutMs);
        },
        { returns: SessionClaimWorkOutputSchema },
      );

      // ----- session:terminate -----
      //
      // After the service work is done, we ALSO `bus.fire('session:terminate',
      // ...)` so subscribers (e.g. @ax/conversations clearing
      // active_session_id, J6) observe the teardown without coupling through
      // a service-call dependency. Fire-and-forget — subscriber failures are
      // logged by HookBus and don't bubble back to the caller.
      //
      // The body lives in one local function because the `agents:deleted`
      // subscriber below must run EXACTLY this teardown for a deleted agent's
      // live sessions (TASK-718) — a second copy would be a second place for
      // "what does terminating a session mean" to drift.
      const terminateSession = async (
        ctx: AgentContext,
        sessionId: string,
      ): Promise<void> => {
        // Idempotent — store.terminate is a no-op on unknown.
        await store!.terminate(sessionId);
        // Wake any in-flight claims for this session; they'll see
        // terminated and resolve as `timeout` with echo cursor.
        await inbox!.terminate(sessionId);
        // Broadcast to subscribers. Same hookName is used for both service
        // and subscriber lanes; the bus keeps them separate.
        await bus.fire('session:terminate', ctx, { sessionId });
      };

      bus.registerService<SessionTerminateInput, SessionTerminateOutput>(
        'session:terminate',
        PLUGIN_NAME,
        async (ctx, input) => {
          const hookName = 'session:terminate';
          const sessionId = (input as { sessionId?: unknown })?.sessionId;
          requireString(sessionId, 'sessionId', hookName);
          await terminateSession(ctx, sessionId);
          return {};
        },
        { returns: SessionTerminateOutputSchema },
      );

      // ----- agents:deleted (TASK-718) -----
      //
      // @ax/agents fires this AFTER the agent row is gone. Two jobs, in order:
      //
      //   1. Terminate the agent's still-live sessions the way any terminate
      //      does (flag, wake blocked long-polls, fire `session:terminate` so
      //      @ax/conversations and @ax/chat-orchestrator react as usual). A
      //      deleted agent can have a warm sandbox idling for minutes, or one
      //      mid-turn; nothing else stops it.
      //   2. Hard-delete every row we hold for the agent — inbox, v1 sessions
      //      (which carry the bearer token) and v2 owner rows (a frozen
      //      agent-config snapshot). Nothing else ever deletes them:
      //      `session:terminate` only sets a flag.
      //
      // Deleting the rows also revokes the runner's IPC token on the spot,
      // which is intended: a deleted agent's runner must lose access at once.
      // A runner that is still polling then gets `unknown-session` (its
      // in-flight long-poll is woken by step 1 and resolves as a timeout).
      //
      // K10: a subscriber must not propagate. One session failing to terminate
      // must not stop the others or the delete; a failure of the purge itself
      // is logged at error and swallowed — the rows stay, so a re-fire (or an
      // operator) can finish the job.
      bus.subscribe<{ agentId?: unknown }>(
        'agents:deleted',
        PLUGIN_NAME,
        async (ctx, payload) => {
          const agentId = (payload as { agentId?: unknown } | undefined)?.agentId;
          if (typeof agentId !== 'string' || agentId.length === 0) {
            ctx.logger.warn('session_postgres_agents_deleted_invalid_payload', {});
            return undefined;
          }
          try {
            const sessions = await store!.listForAgent(agentId);
            let terminated = 0;
            let terminateFailed = 0;
            for (const session of sessions) {
              if (session.terminated) continue;
              try {
                await terminateSession(ctx, session.sessionId);
                terminated += 1;
              } catch (err) {
                terminateFailed += 1;
                ctx.logger.warn('session_postgres_terminate_for_deleted_agent_failed', {
                  agentId,
                  sessionId: session.sessionId,
                  err: err instanceof Error ? err : new Error(String(err)),
                });
              }
            }
            const purged = await store!.deleteForAgent(agentId);
            ctx.logger.info('session_postgres_purged_for_deleted_agent', {
              agentId,
              sessions: purged.sessions,
              inboxEntries: purged.inboxEntries,
              terminated,
              terminateFailed,
            });
          } catch (err) {
            ctx.logger.error('session_postgres_purge_for_deleted_agent_failed', {
              agentId,
              err: err instanceof Error ? err : new Error(String(err)),
            });
          }
          return undefined;
        },
      );

      // ----- session:is-alive -----
      //
      // Liveness probe (Week 10–12 Task 16, J6). True iff the v1 row exists
      // AND has `terminated = false`. Nonexistent sessionIds return
      // `{ alive: false }` (the caller's reaction to "stale pointer" and
      // "never existed" is identical: open a fresh sandbox). Empty /
      // non-string sessionIds remain a hard `invalid-payload`.
      bus.registerService<SessionIsAliveInput, SessionIsAliveOutput>(
        'session:is-alive',
        PLUGIN_NAME,
        async (_ctx, input) => {
          const hookName = 'session:is-alive';
          const sessionId = (input as { sessionId?: unknown })?.sessionId;
          requireString(sessionId, 'sessionId', hookName);
          const record = await store!.get(sessionId);
          return { alive: record !== null && !record.terminated };
        },
        { returns: SessionIsAliveOutputSchema },
      );

      // ----- the text sessions were started with, after 7 days -----
      const emptyStartTexts = async (from: SessionStore): Promise<void> => {
        try {
          const sessions = await from.emptyStartTexts(() => shuttingDown);
          if (sessions > 0) bgLogger.info('session_postgres_start_texts_emptied', { sessions });
        } catch (err) {
          // Codes only: a database's message can quote the row. The next day tries again.
          bgLogger.error('session_postgres_empty_start_texts_failed', faultLogFields(err));
        }
      };
      const runEmptying = (): void => {
        if (shuttingDown || emptying !== undefined || store === undefined) return;
        emptying = emptyStartTexts(store)
          // It never throws; a logger that does must not become a crash.
          .catch(() => {})
          .finally(() => {
            emptying = undefined;
          });
      };
      shuttingDown = false;
      firstEmptying = setTimeout(() => {
        runEmptying();
        dailyEmptying = setInterval(runEmptying, EMPTY_START_TEXTS_EVERY_MS);
        dailyEmptying.unref();
      }, EMPTY_START_TEXTS_FIRST_MS);
      firstEmptying.unref();
    },

    async shutdown() {
      shuttingDown = true;
      clearTimeout(firstEmptying);
      clearInterval(dailyEmptying);
      if (inbox !== undefined) {
        await inbox.shutdown();
        inbox = undefined;
      }
      if (listen !== undefined) {
        // Stops reconnecting, and ends the live client (a connect still in
        // flight ends its own when it lands).
        await listen.shutdown();
        listen = undefined;
      }
      // Before the pool goes. It stops at the next 500 rows.
      await emptying;
      if (kysely !== undefined) {
        await kysely.destroy().catch(() => {});
        kysely = undefined;
      }
      // pg.Pool is destroyed by kysely.destroy() (PostgresDialect closes it).
      pool = undefined;
      store = undefined;
    },
  };
}
