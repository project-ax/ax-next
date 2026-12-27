import { createHash, randomBytes } from 'node:crypto';
import { PluginError, stringifyWellFormed } from '@ax/core';
import { ContentBlockSchema, type ContentBlock } from '@ax/ipc-protocol';
import { z } from 'zod';
import { sql, type Kysely } from 'kysely';
import type {
  ConversationDatabase,
  ConversationsRow,
} from './migrations.js';
import { scopedConversations } from './scope.js';
import { CONVERSATION_ORIGINS } from './types.js';
import type {
  Conversation,
  ConversationEventKind,
  ConversationOrigin,
  TurnRole,
} from './types.js';

// Array-of-blocks parser — used at every store ingress AND egress (we don't
// trust the JSONB column blindly; the same canonical schema validates on
// both sides of the DB boundary).
const ContentBlockArraySchema = z.array(ContentBlockSchema);

const PLUGIN_NAME = '@ax/conversations';

// ---------------------------------------------------------------------------
// Validation helpers — caller-supplied strings are bounded BEFORE INSERT.
// The DB has a CHECK on role; everything else is enforced here because
// length limits don't translate cleanly to SQL.
// ---------------------------------------------------------------------------

const TITLE_MAX = 256;
const VALID_ROLES: ReadonlySet<TurnRole> = new Set([
  'user',
  'assistant',
  'tool',
]);

// Phase B (2026-04-29). The runner-plugin-name shape — short, lowercase,
// kebab-case identifiers like 'claude-sdk'. Bounded so log output and
// audit trails stay readable.
const RUNNER_TYPE_MAX = 64;
const RUNNER_TYPE_RE = /^[a-z0-9-]+$/;
const REPLACE_ROWS_PER_INSERT = 10_000;

function invalid(message: string): PluginError {
  return new PluginError({
    code: 'invalid-payload',
    plugin: PLUGIN_NAME,
    message,
  });
}

export function validateTitle(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw invalid('title must be a string or null');
  }
  if (value.length === 0 || value.length > TITLE_MAX) {
    throw invalid(`title must be 1-${TITLE_MAX} chars`);
  }
  return value;
}

/**
 * Reject a non-boolean, non-undefined value for an optional boolean field.
 * Caller passes `field` so the error message points at the right key.
 *
 * Used for `hidden` on createConversation / findOrCreateConversation —
 * without this check a stray `hidden: "true"` or `hidden: 1` from an
 * external caller surfaces as a less-helpful "invalid input syntax for
 * type boolean" error from postgres at INSERT time. Validating at the
 * boundary keeps the error close to the field.
 */
export function validateOptionalBoolean(
  value: unknown,
  field: string,
): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw invalid(`${field} must be a boolean if provided`);
  }
  return value;
}

function isConversationOrigin(value: unknown): value is ConversationOrigin {
  return typeof value === 'string' && (CONVERSATION_ORIGINS as readonly string[]).includes(value);
}

/**
 * Reject an `origin` outside the known channels.
 *
 * Validated at the boundary rather than trusted, for the same reason `hidden`
 * is: a caller passing `'Web'` or `'Slack'` would otherwise persist a value the
 * read path silently narrows to `'web'` — an attendance answer that is wrong in
 * the permissive direction, arrived at by a typo, with nothing failing.
 */
export function validateOptionalOrigin(
  value: unknown,
  field: string,
): ConversationOrigin | undefined {
  if (value === undefined) return undefined;
  if (!isConversationOrigin(value)) {
    throw invalid(`${field} must be one of ${CONVERSATION_ORIGINS.join(' | ')} if provided`);
  }
  return value;
}

/**
 * AW-6. The stored `origin` as a value of the union: itself when it is one
 * this build knows, else `'web'`. NULL is every row that predates the column,
 * a conversation a human opened in the browser, which is exactly what `'web'`
 * means (there is no backfill). Anything else (a hand-edited row, a channel
 * a newer host wrote) must not widen the union everything downstream switches
 * on. Both projections of the row use this one function: two that read the
 * column differently is how an attendance answer starts depending on which
 * hook asked.
 */
export function readOrigin(raw: unknown): ConversationOrigin {
  return isConversationOrigin(raw) ? raw : 'web';
}

export function validateRole(value: unknown): TurnRole {
  if (typeof value !== 'string' || !VALID_ROLES.has(value as TurnRole)) {
    throw invalid("role must be 'user', 'assistant', or 'tool'");
  }
  return value as TurnRole;
}

export function validateContentBlocks(value: unknown): ContentBlock[] {
  // Canonical Anthropic-compatible schema lives in @ax/ipc-protocol; this
  // is the single source of truth for both the IPC wire and our JSONB
  // column (Invariant I4).
  const parsed = ContentBlockArraySchema.safeParse(value);
  if (!parsed.success) {
    throw invalid(
      `contentBlocks must be an array of ContentBlock objects: ${parsed.error.message}`,
    );
  }
  return parsed.data;
}

export function validateRunnerType(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw invalid('runnerType must be a string or null');
  }
  if (value.length === 0 || value.length > RUNNER_TYPE_MAX) {
    throw invalid(`runnerType must be 1-${RUNNER_TYPE_MAX} chars`);
  }
  if (!RUNNER_TYPE_RE.test(value)) {
    throw invalid(`runnerType must match ${RUNNER_TYPE_RE.source}`);
  }
  return value;
}

// ---------------------------------------------------------------------------
// ID minting — `crypto.randomBytes`-derived prefixed ids, mirroring the
// `agt_` / `usr_` posture in @ax/agents and @ax/auth-better.
// ---------------------------------------------------------------------------

export function mintConversationId(): string {
  return `cnv_${randomBytes(16).toString('base64url')}`;
}

// ---------------------------------------------------------------------------
// Row → domain mapping. Defensive — JSONB columns return parsed JS values
// from `pg`'s default casts; we narrow them before exposing.
// ---------------------------------------------------------------------------

export function rowToConversation(row: ConversationsRow): Conversation {
  return {
    conversationId: row.conversation_id,
    userId: row.user_id,
    agentId: row.agent_id,
    title: row.title,
    titleProvisional: row.title !== null && row.title_provisional === true,
    activeSessionId: row.active_session_id,
    activeReqId: row.active_req_id,
    runnerType: row.runner_type,
    runnerSessionId: row.runner_session_id,
    lastActivityAt:
      row.last_activity_at === null ? null : row.last_activity_at.toISOString(),
    hidden: row.hidden,
    serviceSet: row.service_set,
    // AW-6. Narrowed, never cast: see `readOrigin`.
    origin: readOrigin(row.origin),
    externalKey: row.external_key,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Store API. The plugin's hook handlers call into this; the lint rule
// `local/no-bare-tenant-tables` enforces that bare `selectFrom` against
// `conversations_v1_*` only happens inside this file (or scope.ts /
// tests).
// ---------------------------------------------------------------------------

export interface ConversationStoreCreateArgs {
  userId: string;
  agentId: string;
  title: string | null;
  /** `title` is a provisional stand-in (see `Conversation.titleProvisional`). */
  titleProvisional?: boolean;
  /**
   * The runner that will serve this conversation's first turn — the plugin
   * layer seeds it from the resolved agent's `runner`. NOT frozen: every
   * `conversations:bind-session` refreshes it, because an agent's runner can
   * be switched at any time and that switch replaces the stored transcript
   * with the new runner's format.
   *
   * Optional, and `null` is a legitimate value meaning "no runner has served
   * this yet" — which is also how pre-Phase-B rows read.
   */
  runnerType?: string | null;
  /**
   * Phase A (routines foundation, 2026-05-14). Stable per-(user, agent,
   * key) lookup handle. NULL for non-routine conversations.
   */
  externalKey?: string | null;
  /**
   * Phase D (2026-05-17). When true, the new row is created with
   * `hidden = true` so it does not appear in chat-sidebar list queries
   * (routine per-fire conversations). Defaults to `false`.
   */
  hidden?: boolean;
  /**
   * AW-6 (2026-08-21). The channel opening this conversation. Optional;
   * absent persists as NULL, which reads back as `'web'`.
   */
  origin?: ConversationOrigin;
}

/**
 * Phase B (2026-04-29). Metadata projection — what
 * `conversations:get-metadata` returns. Deliberately omits turns; the
 * runner-plugin's `runner:read-transcript` hook (Phase C) is the
 * transcript read path. Combining them here would re-create the lossy-
 * projection problem the design solves (I6).
 */
export interface ConversationMetadata {
  conversationId: string;
  userId: string;
  agentId: string;
  runnerType: string | null;
  runnerSessionId: string | null;
  title: string | null;
  /** ISO-8601 string, or null if no turns yet / pre-Phase-B row. */
  lastActivityAt: string | null;
  /** ISO-8601 string. */
  createdAt: string;
  /** AW-6. The channel that opened this conversation. See `Conversation.origin`. */
  origin: ConversationOrigin;
  /** AW-6. The live session serving this conversation, or null. */
  activeSessionId: string | null;
}

/**
 * Phase B. Result of an idempotent `runner_session_id` bind:
 *   - bound:              first bind, success.
 *   - already-bound-same: idempotent re-bind to the same value.
 *   - conflict:           re-bind attempt to a DIFFERENT value (I7).
 *   - not-found:          unknown id / foreign user / tombstoned row.
 */
export type StoreRunnerSessionResult =
  | 'bound'
  | 'already-bound-same'
  | 'conflict'
  | 'not-found';

/** Result of `setActiveSession`; see its doc on `ConversationStore`. */
export type SetActiveSessionResult = 'bound' | 'conflict' | 'not-found';

/**
 * Phase A (routines foundation, 2026-05-14). Input for the store-level
 * find-or-create operation. `fallback` holds the fields used when
 * creating a new row — all optional (defaults applied in the handler).
 */
export interface ConversationStoreFindOrCreateArgs {
  userId: string;
  agentId: string;
  externalKey: string;
  fallback: Omit<ConversationStoreCreateArgs, 'externalKey'>;
}

/**
 * Phase A. Result of `store.findOrCreate` — `created` distinguishes a
 * new row from a found one so callers (and test assertions) can tell
 * which path ran.
 */
export interface FindOrCreateResult {
  conversation: Conversation;
  created: boolean;
}

export interface ConversationStore {
  /** Single-row lookup; skips tombstones. Used in hook handlers after agents:resolve. */
  getByIdNotDeleted(conversationId: string): Promise<Conversation | null>;
  /**
   * Lookup a non-tombstoned conversation by `(user_id, active_req_id)`.
   * Returns null if no row matches OR the row is tombstoned. Used by the
   * `conversations:get-by-req-id` hook (Week 10–12 Task 7, Invariant J9).
   */
  getByReqIdForUser(
    userId: string,
    reqId: string,
  ): Promise<Conversation | null>;
  /** Multi-row reads always go through scopedConversations(). */
  listForUser(userId: string, agentId?: string): Promise<Conversation[]>;
  create(args: ConversationStoreCreateArgs): Promise<Conversation>;
  /** Soft delete — sets deleted_at on the matching row. Idempotent: returns false on missing/already-deleted. */
  softDelete(conversationId: string): Promise<boolean>;
  /**
   * Set `active_session_id` + `active_req_id` atomically on the row
   * matching `(conversationId, userId)`. Returns:
   *   - bound:     a non-tombstoned row was updated.
   *   - conflict:  `expectedSessionId` was given and the row's
   *                `active_session_id` is not exactly that value (`null` =
   *                no session bound); nothing was written (TASK-1226).
   *   - not-found: no non-tombstoned row for `(conversationId, userId)`,
   *                including foreign-user rows (never `conflict`).
   * The plugin-level handler turns the last two into PluginErrors (J6).
   */
  setActiveSession(args: {
    conversationId: string;
    userId: string;
    sessionId: string;
    reqId: string;
    /**
     * The runner about to serve this turn. Written on every bind, NOT frozen
     * at create — see the `runner_type` note on `ConversationRow`. Omitted
     * leaves the column untouched (callers that genuinely don't know).
     */
    runnerType?: string | null;
    /**
     * Compare-and-set guard on `active_session_id`. Omitted = unconditional.
     */
    expectedSessionId?: string | null;
  }): Promise<SetActiveSessionResult>;
  /**
   * Clear `active_session_id` + `active_req_id` on the row matching
   * `(conversationId, userId)`. Returns true if a non-tombstoned row was
   * updated, false otherwise.
   */
  clearActiveSession(args: {
    conversationId: string;
    userId: string;
  }): Promise<boolean>;
  /**
   * Compare-and-clear `active_req_id` on the row matching `conversationId`
   * IFF the current `active_req_id` equals `expectedReqId`. Used by the
   * `chat:turn-end` subscriber so a stale callback (turn-end for r1
   * arrives after a fresh r2 has been bound) does NOT clobber the
   * newer in-flight reqId. `active_session_id` is left untouched (J6:
   * the sandbox stays alive for the next user message).
   *
   * Returns true if a row was updated, false otherwise (mismatched
   * reqId, tombstoned, or already null).
   */
  clearActiveReqId(
    conversationId: string,
    expectedReqId: string,
  ): Promise<boolean>;
  /**
   * Host-internal: clear `active_session_id` + `active_req_id` on EVERY
   * conversation bound to `sessionId`. Triggered by the `session:terminate`
   * subscriber — there's no userId scope because the host is observing
   * a sandbox teardown, not acting on behalf of a tenant. By J6 / I4 the
   * "many conversations bound to one sessionId" case shouldn't normally
   * happen, but a defensive multi-row clear is correct: if the session is
   * gone, no conversation may keep an active_req_id pointing at it.
   *
   * Returns the number of rows updated (0+).
   */
  clearBySessionId(sessionId: string): Promise<number>;
  /**
   * Phase B (2026-04-29). Metadata-only projection for sidebar / runner
   * plugin reads. Skips tombstones; returns null on miss. Caller is
   * responsible for the user_id pre-filter (handled at the plugin layer).
   */
  getMetadata(conversationId: string): Promise<ConversationMetadata | null>;
  /**
   * Host-only batch id -> agent id map. No user filter, no `deleted_at` /
   * `hidden` filter; unknown ids are absent from the result.
   */
  agentIdsFor(
    ids: string[],
  ): Promise<Array<{ conversationId: string; agentId: string }>>;
  /**
   * Phase B. Bind `runner_session_id` once per conversation. Idempotent
   * for the same value; conflict on a different value (I7). The user_id
   * filter ensures a misbehaving caller cannot bind a cross-tenant row.
   */
  storeRunnerSession(args: {
    conversationId: string;
    userId: string;
    runnerSessionId: string;
  }): Promise<StoreRunnerSessionResult>;
  /**
   * Phase B. Bump `last_activity_at`. Subscriber-friendly; returns false
   * on tombstoned / unknown rows. No userId scope — called only by the
   * `chat:turn-end` subscriber, which has already been gated upstream by
   * the orchestrator's J1 ACL check at agent:invoke entry.
   */
  bumpLastActivity(conversationId: string, at: Date): Promise<boolean>;
  /**
   * Phase F (2026-05-03). Update an existing row's title. Always scopes
   * by `(conversation_id, user_id, deleted_at IS NULL)`. When
   * `ifNull === true`, additionally requires `title IS NULL` — atomic
   * single-statement compare-and-set so a slow auto-title proposal
   * cannot clobber a user's rename. The `title` is validated via
   * `validateTitle()` before this call (the plugin layer does so).
   *
   * Returns true iff a row was updated.
   */
  setTitle(args: {
    conversationId: string;
    userId: string;
    title: string;
    ifNull?: boolean;
    /** Write only if the title is NULL or still provisional. */
    ifProvisional?: boolean;
  }): Promise<boolean>;
  /**
   * Phase A (routines foundation, 2026-05-14). Set `hidden = true`. Filtered
   * by `deleted_at IS NULL` so tombstoned rows can't be re-hidden into
   * limbo. Returns true if a row matched (idempotent for already-hidden
   * rows). Caller has already validated user ownership at the plugin
   * layer; this method does NOT take userId.
   */
  hide(conversationId: string): Promise<boolean>;
  /**
   * Set (or, with null, clear) the conversation's on-demand service set,
   * scoped by `(conversation_id, user_id, deleted_at IS NULL)`. Returns true
   * iff a row matched. `serviceSet` is validated at the plugin layer.
   */
  setServiceSet(args: {
    conversationId: string;
    userId: string;
    serviceSet: string | null;
  }): Promise<boolean>;
  /**
   * Phase A (routines foundation, 2026-05-14). Find-or-create by stable
   * `(userId, agentId, externalKey)` tuple. Race-safe via the partial
   * unique index + INSERT ... ON CONFLICT DO NOTHING + re-SELECT.
   *
   * The partial unique index excludes NULL keys (so non-routine callers
   * can coexist) AND tombstones (re-create after delete is allowed).
   */
  findOrCreate(args: ConversationStoreFindOrCreateArgs): Promise<FindOrCreateResult>;
  /**
   * TASK-66 (out-of-git Part B / B1). Append one display frame to the
   * conversation's redisplay log: one transaction that takes the
   * per-conversation advisory lock, then mints the next monotonic `seq` and
   * INSERTs (see the CONTRACT comment in the implementation). Returns the
   * seq assigned. No userId scope — its only caller is the
   * `conversations:append-event` handler, which is host-internal and runs it
   * on a connection it pinned for the call (TASK-1059).
   */
  appendEvent(args: StoreAppendEventArgs): Promise<number>;
  /**
   * TASK-66. Read the conversation's redisplay log in seq order. Returns the
   * raw stored rows (kind/role/foldKey/payload/createdAt) — the plugin layer
   * projects `turn` rows to `Turn[]` and folds host-only events. Empty when
   * the conversation has no event rows (a legacy conversation whose redisplay
   * still comes from the jsonl).
   */
  listEvents(
    conversationId: string,
    opts?: ListEventsOptions,
  ): Promise<StoredEvent[]>;
  // -------------------------------------------------------------------------
  // TASK-67 (out-of-git Part B / B2) — resume transcript store.
  // One opaque row per SDK jsonl LINE, raw verbatim, keyed (conversationId,
  // seq). Single writer per session — contention-free, NOT a CAS.
  // -------------------------------------------------------------------------

  /**
   * Append `lines` at seq `fromSeq+1 .. fromSeq+lines.length` for the
   * conversation. Caller guarantees `fromSeq` is the current max seq (the
   * delta-ship guard checks it host-side before calling). Stores each line
   * verbatim. Returns the new max seq. A unique-violation (a stale fromSeq)
   * propagates so the host returns resync-required rather than silently
   * over/under-writing.
   */
  appendTranscriptLines(
    conversationId: string,
    fromSeq: number,
    lines: string[],
  ): Promise<number>;

  /**
   * The current max seq for the conversation (0 when empty). The F2a resume
   * guard (max(seq) > 0) and the delta-ship prefix-hash guard both read this.
   */
  getTranscriptMaxSeq(conversationId: string): Promise<number>;

  /**
   * Reconstruct the resume jsonl: rows ORDER BY seq joined with `\n`. Empty
   * string when the conversation has no transcript rows. Pure join — never
   * re-serializes a parsed line (round-trips byte-identically).
   */
  getTranscriptBytes(conversationId: string): Promise<string>;

  /**
   * sha256 (hex) of the verbatim bytes of rows `seq <= throughSeq` joined with
   * `\n`, PLUS the trailing `\n` that terminated the last such line on disk
   * (the SDK writes each jsonl line `\n`-terminated). This must equal the
   * runner's `sha256(fileBytes[0..sentOffset))` where `sentOffset` sits at the
   * byte boundary AFTER a complete `\n`-terminated line. `throughSeq <= 0`
   * hashes the empty prefix.
   */
  getTranscriptPrefixHash(
    conversationId: string,
    throughSeq: number,
  ): Promise<string>;

  /**
   * The per-line role sequence (in seq order) for the B3 structural divergence
   * detector: parse `type` off each line and map user/assistant to a role,
   * tool_result-bearing user lines to 'tool', everything else (SDK bookkeeping)
   * to null. The detector collapses consecutive same-role runs before
   * comparing against the display log, so this is the raw per-line view.
   */
  getTranscriptRoles(conversationId: string): Promise<(TurnRole | null)[]>;

  /**
   * Resync path: DELETE every transcript row for the conversation and INSERT
   * `lines` as seq `1 .. lines.length`, in one transaction. Returns the new
   * max seq (= lines.length). Used when the SDK rewrote earlier bytes and the
   * delta append returned resync-required.
   */
  replaceTranscript(conversationId: string, lines: string[]): Promise<number>;

  // -------------------------------------------------------------------------
  // TASK-718 — deleting an agent deletes its conversations.
  // -------------------------------------------------------------------------

  /**
   * HARD-delete every conversation of `agentId` together with its display
   * events and resume-transcript rows, in ONE transaction (children first, so
   * a failure part-way rolls everything back rather than stranding orphans).
   * This is the only hard-delete path for `conversations_v1_*` — the
   * `conversations:delete` hook is a soft delete.
   *
   * Keyed on `agent_id` ALONE. A team agent's conversations belong to many
   * users, and the agent is going away for all of them, so there is
   * deliberately no user scope. Soft-deleted and hidden rows are included:
   * tombstones are still that agent's data.
   *
   * Returns the purged conversation ids — exactly the rows removed (taken from
   * the RETURNING of the final delete), so a caller announcing "these are gone"
   * cannot over- or under-report. `[]` when the agent has none (idempotent).
   * An empty/non-string `agentId` throws `invalid-payload` BEFORE any SQL
   * runs: a delete keyed on an empty string must never be issued.
   *
   * `purgeAndDequeue` runs this same delete, plus the outbox row, for the
   * `agents:deleted` subscriber.
   */
  purgeForAgent(agentId: string): Promise<string[]>;

  // -------------------------------------------------------------------------
  // Durable purge — the `conversations_v1_pending_purges` outbox.
  // -------------------------------------------------------------------------

  /**
   * Record that the chats of a deleted agent are owed a purge. Idempotent
   * (ON CONFLICT DO NOTHING): a re-delivered event never resets an existing
   * row's attempts or backoff.
   */
  enqueuePurge(kind: PendingPurgeKind, targetId: string): Promise<void>;

  /**
   * `purgeForAgent`, plus deleting the pending row, in the SAME transaction:
   * the purge and its dequeue commit together or not at all. Returns the
   * purged conversation ids (`[]` when nothing was left).
   */
  purgeAndDequeue(kind: PendingPurgeKind, targetId: string): Promise<string[]>;

  /**
   * A purge attempt failed: bump `attempts`, store `error` (the caller passes a
   * message only), and push `next_attempt_at` to `now` + 30 s × 2^(attempts−1),
   * capped at one hour. Upserts, so a failure is recorded even when the
   * earlier enqueue did not land.
   */
  recordPurgeFailure(
    kind: PendingPurgeKind,
    targetId: string,
    error: string,
    now: Date,
  ): Promise<void>;

  /**
   * Pending purges due at `now`, earliest-due first, at most `limit`. Reads
   * `agent` rows only: a database that ran W3's migration (#991, reverted) may
   * still hold a `project` row, and that row must never be retried.
   */
  duePurges(now: Date, limit: number): Promise<PendingPurge[]>;

  /**
   * Does a `conversations_v1_conversations` row exist for this id? PK lookup
   * that IGNORES `deleted_at` — a soft-deleted conversation still exists (its
   * transcript is still appended to by a turn that outlives the sidebar
   * delete). Used by the append-path guards to tell "purged with its agent"
   * apart from "merely tombstoned".
   */
  conversationExists(conversationId: string): Promise<boolean>;
}

/** Which deletion a pending purge is for. */
export type PendingPurgeKind = 'agent';

/** One row of the pending-purge outbox, as the sweep reads it. */
export interface PendingPurge {
  kind: PendingPurgeKind;
  targetId: string;
}

/** Retry backoff for a failed purge: 30 s · 2^(attempts−1), capped at one hour (seconds). */
const PURGE_BACKOFF_BASE_S = 30;
const PURGE_BACKOFF_MAX_S = 60 * 60;

/** TASK-66 — args for ConversationStore.appendEvent. */
export interface StoreAppendEventArgs {
  conversationId: string;
  kind: ConversationEventKind;
  /** Turn role — present only for `kind: 'turn'`. */
  role?: TurnRole;
  /** Fold key (see ConversationDisplayEvent.key). Defaults to ''. */
  foldKey?: string;
  payload: Record<string, unknown>;
}

/** TASK-731 — options for ConversationStore.listEvents. */
export interface ListEventsOptions {
  /**
   * Called once per row the read SKIPPED because this release does not know
   * its `event_kind` (a newer release wrote it, or we rolled back past the
   * release that added it). The store has no logger; the caller logs.
   */
  onSkippedRow?: (row: { seq: number; eventKind: string }) => void;
}

/** TASK-66 — one stored display event, as returned by listEvents. */
export interface StoredEvent {
  seq: number;
  kind: ConversationEventKind;
  role: TurnRole | null;
  foldKey: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

/** Refuse an unknown kind or an empty/non-string id before any SQL runs. */
function validatePurgeTarget(kind: unknown, targetId: unknown): void {
  if (kind !== 'agent') {
    throw invalid("kind must be 'agent'");
  }
  if (typeof targetId !== 'string' || targetId.length === 0) {
    throw invalid('targetId must be a non-empty string');
  }
}

/**
 * The one hard-delete: every conversation of `agentId`, with its display events
 * and transcript rows, in ONE transaction. `purgeForAgent` (TASK-718) is the
 * direct form. The `agents:deleted` subscriber reaches it through
 * `purgeAndDequeue`, which sets `dequeue` so the pending-purge row is removed
 * in the same transaction. Every caller validates `agentId` first.
 */
async function purgeAgentConversations(
  db: Kysely<ConversationDatabase>,
  agentId: string,
  dequeue: boolean,
): Promise<string[]> {
  // Default isolation (READ COMMITTED) on purpose. REPEATABLE READ would pin
  // one snapshot for all three statements, but then a concurrent UPDATE of a
  // victim row (an in-flight turn's last_activity bump) would abort the whole
  // purge with a serialization failure. Under READ COMMITTED that UPDATE just
  // makes the delete wait and then delete the updated row.
  return db.transaction().execute(async (trx) => {
    // Children first, addressed through the parent's agent_id so no id list
    // ever crosses the wire (an agent can hold tens of thousands of rows, and
    // a bound-parameter list caps at 65535). The conversations rows go last
    // so their RETURNING is the authoritative "what was removed".
    await trx
      .deleteFrom('conversations_v1_events')
      .where(
        'conversation_id',
        'in',
        trx
          .selectFrom('conversations_v1_conversations')
          .select('conversation_id')
          .where('agent_id', '=', agentId),
      )
      .execute();
    await trx
      .deleteFrom('conversations_v1_transcripts')
      .where(
        'conversation_id',
        'in',
        trx
          .selectFrom('conversations_v1_conversations')
          .select('conversation_id')
          .where('agent_id', '=', agentId),
      )
      .execute();
    const removed = await trx
      .deleteFrom('conversations_v1_conversations')
      .where('agent_id', '=', agentId)
      .returning('conversation_id')
      .execute();
    // The durable-purge outbox row goes in the same transaction, so "purged"
    // and "no longer owed" commit together: a crash before the commit leaves
    // both the chats and the row (the sweep retries), never one without the other.
    if (dequeue) {
      await trx
        .deleteFrom('conversations_v1_pending_purges')
        .where('kind', '=', 'agent')
        .where('target_id', '=', agentId)
        .execute();
    }
    return removed.map((r) => r.conversation_id);
  });
}

export function createConversationStore(
  db: Kysely<ConversationDatabase>,
): ConversationStore {
  return {
    async getByIdNotDeleted(conversationId) {
      const row = await db
        .selectFrom('conversations_v1_conversations')
        .selectAll('conversations_v1_conversations')
        .where('conversation_id', '=', conversationId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      return row === undefined ? null : rowToConversation(row);
    },

    async getByReqIdForUser(userId, reqId) {
      // Filter by user_id FIRST so a foreign reqId can't trigger a row
      // existence oracle: every miss is identical to "no such row" from
      // the caller's perspective. The conversations_v1_conversations_owner
      // index covers (user_id, agent_id) — adding active_req_id to the
      // WHERE clause is still cheap because user_id alone narrows to a
      // single user's rowset.
      const row = await db
        .selectFrom('conversations_v1_conversations')
        .selectAll('conversations_v1_conversations')
        .where('user_id', '=', userId)
        .where('active_req_id', '=', reqId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      return row === undefined ? null : rowToConversation(row);
    },

    async listForUser(userId, agentId) {
      let q = scopedConversations(db, { userId }).orderBy('created_at', 'desc');
      if (agentId !== undefined) {
        q = q.where('agent_id', '=', agentId);
      }
      const rows = await q.execute();
      return rows.map(rowToConversation);
    },

    async create({
      userId,
      agentId,
      title,
      titleProvisional,
      runnerType,
      externalKey,
      hidden,
      origin,
    }) {
      const id = mintConversationId();
      const now = new Date();
      const row = await db
        .insertInto('conversations_v1_conversations')
        .values({
          conversation_id: id,
          user_id: userId,
          agent_id: agentId,
          title,
          title_provisional: title !== null && titleProvisional === true,
          active_session_id: null,
          active_req_id: null,
          // Phase B: seed runner_type onto the row (bind-session refreshes
          // it). Callers that omit it (test fixtures) persist NULL — opaque
          // to the correctness path (I8).
          runner_type: runnerType ?? null,
          runner_session_id: null,
          last_activity_at: null,
          // Phase A: external_key for routines find-or-create lookup.
          external_key: externalKey ?? null,
          // Phase D (2026-05-17): routines pass `hidden: true` for
          // per-fire conversations. Defaults to false; the column DEFAULT
          // matches, but supply explicitly for Kysely's non-nullable check.
          hidden: hidden ?? false,
          // AW-6: NULL when the caller did not say. `rowToConversation` reads
          // that as `'web'`, so an untaught caller lands on the value it would
          // have chosen anyway — and no backfill is needed.
          origin: origin ?? null,
          deleted_at: null,
          created_at: now,
          updated_at: now,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return rowToConversation(row as ConversationsRow);
    },

    async softDelete(conversationId) {
      const result = await db
        .updateTable('conversations_v1_conversations')
        .set({ deleted_at: new Date(), updated_at: new Date() })
        .where('conversation_id', '=', conversationId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      return Number(result.numUpdatedRows ?? 0n) > 0;
    },

    async setActiveSession({
      conversationId,
      userId,
      sessionId,
      reqId,
      runnerType,
      expectedSessionId,
    }) {
      // Filter by user_id alongside conversation_id so a foreign caller
      // can never bind a row they don't own. Non-existence + foreign-user
      // both look identical from the caller's perspective: numUpdatedRows
      // === 0 → 'not-found' at the plugin layer.
      let q = db
        .updateTable('conversations_v1_conversations')
        .set({
          active_session_id: sessionId,
          active_req_id: reqId,
          // `undefined` means "caller didn't say" and must leave the column
          // alone; `null` is a real value meaning "unknown runner". Spreading
          // a conditional key is the only way to express that difference to
          // kysely — `.set({ runner_type: undefined })` would still emit the
          // column in some builders.
          ...(runnerType !== undefined ? { runner_type: runnerType } : {}),
          updated_at: new Date(),
        })
        .where('conversation_id', '=', conversationId)
        .where('user_id', '=', userId)
        .where('deleted_at', 'is', null);
      // TASK-1226: compare-and-set on the bound session, in the same UPDATE,
      // so a newer binding that landed first is never overwritten.
      if (expectedSessionId === null) {
        q = q.where('active_session_id', 'is', null);
      } else if (expectedSessionId !== undefined) {
        q = q.where('active_session_id', '=', expectedSessionId);
      }
      const result = await q.executeTakeFirst();
      if (Number(result.numUpdatedRows ?? 0n) > 0) return 'bound';
      if (expectedSessionId === undefined) return 'not-found';
      // Zero rows under the condition: either there is no row this caller
      // can see, or it names another session. Re-read with the same scoping
      // to tell them apart (the storeRunnerSession pattern), so a foreign or
      // tombstoned row still reads as not-found, never conflict.
      const existing = await db
        .selectFrom('conversations_v1_conversations')
        .select(['conversation_id'])
        .where('conversation_id', '=', conversationId)
        .where('user_id', '=', userId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      return existing === undefined ? 'not-found' : 'conflict';
    },

    async clearActiveSession({ conversationId, userId }) {
      const result = await db
        .updateTable('conversations_v1_conversations')
        .set({
          active_session_id: null,
          active_req_id: null,
          updated_at: new Date(),
        })
        .where('conversation_id', '=', conversationId)
        .where('user_id', '=', userId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      return Number(result.numUpdatedRows ?? 0n) > 0;
    },

    async clearActiveReqId(conversationId, expectedReqId) {
      // Compare-and-clear on `active_req_id`. If a fresh reqId has already
      // been bound (e.g. a second user message arrived between this turn-
      // end being fired and the subscriber running), the WHERE will miss
      // and the newer in-flight reqId is preserved. This is essential for
      // J6's "no stale clobber" property.
      const result = await db
        .updateTable('conversations_v1_conversations')
        .set({ active_req_id: null, updated_at: new Date() })
        .where('conversation_id', '=', conversationId)
        .where('active_req_id', '=', expectedReqId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      return Number(result.numUpdatedRows ?? 0n) > 0;
    },

    async clearBySessionId(sessionId) {
      // No user_id filter — host-internal observation of a sandbox
      // teardown. We clear active_session_id AND active_req_id together
      // because if the session is gone, an in-flight reqId pointing at
      // it is dead too.
      const result = await db
        .updateTable('conversations_v1_conversations')
        .set({
          active_session_id: null,
          active_req_id: null,
          updated_at: new Date(),
        })
        .where('active_session_id', '=', sessionId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      return Number(result.numUpdatedRows ?? 0n);
    },

    async agentIdsFor(ids) {
      if (ids.length === 0) return [];
      const rows = await db
        .selectFrom('conversations_v1_conversations')
        .select(['conversation_id', 'agent_id'])
        .where('conversation_id', 'in', ids)
        .execute();
      return rows.map((r) => ({
        conversationId: r.conversation_id,
        agentId: r.agent_id,
      }));
    },

    async getMetadata(conversationId) {
      const row = await db
        .selectFrom('conversations_v1_conversations')
        .selectAll('conversations_v1_conversations')
        .where('conversation_id', '=', conversationId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      if (row === undefined) return null;
      return {
        conversationId: row.conversation_id,
        userId: row.user_id,
        agentId: row.agent_id,
        runnerType: row.runner_type,
        runnerSessionId: row.runner_session_id,
        title: row.title,
        lastActivityAt:
          row.last_activity_at === null
            ? null
            : row.last_activity_at.toISOString(),
        createdAt: row.created_at.toISOString(),
        // AW-6. The same `readOrigin` as `rowToConversation`.
        origin: readOrigin(row.origin),
        activeSessionId: row.active_session_id,
      };
    },

    async storeRunnerSession({ conversationId, userId, runnerSessionId }) {
      // Compare-and-set: write iff the column is NULL. The
      // `(conversation_id, user_id, deleted_at IS NULL, runner_session_id
      // IS NULL)` filter guarantees we never overwrite an already-bound
      // row AND never bind a cross-tenant / tombstoned row.
      const result = await db
        .updateTable('conversations_v1_conversations')
        .set({
          runner_session_id: runnerSessionId,
          updated_at: new Date(),
        })
        .where('conversation_id', '=', conversationId)
        .where('user_id', '=', userId)
        .where('deleted_at', 'is', null)
        .where('runner_session_id', 'is', null)
        .executeTakeFirst();
      if (Number(result.numUpdatedRows ?? 0n) > 0) {
        return 'bound';
      }
      // No row updated. Either the row doesn't exist for this
      // (id, user, alive) tuple OR runner_session_id is already set.
      // Read current state to distinguish idempotent re-bind from conflict
      // (I7).
      const existing = await db
        .selectFrom('conversations_v1_conversations')
        .select(['runner_session_id'])
        .where('conversation_id', '=', conversationId)
        .where('user_id', '=', userId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      if (existing === undefined) return 'not-found';
      if (existing.runner_session_id === runnerSessionId) {
        return 'already-bound-same';
      }
      return 'conflict';
    },

    async bumpLastActivity(conversationId, at) {
      const result = await db
        .updateTable('conversations_v1_conversations')
        .set({ last_activity_at: at, updated_at: at })
        .where('conversation_id', '=', conversationId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      return Number(result.numUpdatedRows ?? 0n) > 0;
    },

    async setTitle({ conversationId, userId, title, ifNull, ifProvisional }) {
      // The plugin layer has already validated `title` via
      // validateTitle(); we accept the trusted string here. The
      // (user_id, deleted_at IS NULL) predicates ensure foreign /
      // tombstoned rows can never be updated. When ifNull is true we
      // additionally gate on `title IS NULL` for an atomic
      // compare-and-set: a slow auto-title proposal cannot clobber
      // a user-driven rename that landed first.
      let q = db
        .updateTable('conversations_v1_conversations')
        // Every title written here is final (a model's or a person's); only
        // create stores a provisional one.
        .set({ title, title_provisional: false, updated_at: new Date() })
        .where('conversation_id', '=', conversationId)
        .where('user_id', '=', userId)
        .where('deleted_at', 'is', null);
      if (ifNull === true) {
        q = q.where('title', 'is', null);
      } else if (ifProvisional === true) {
        q = q.where((eb) =>
          eb.or([eb('title', 'is', null), eb('title_provisional', '=', true)]),
        );
      }
      const result = await q.executeTakeFirst();
      return Number(result.numUpdatedRows ?? 0n) > 0;
    },

    async setServiceSet({ conversationId, userId, serviceSet }) {
      const result = await db
        .updateTable('conversations_v1_conversations')
        .set({ service_set: serviceSet, updated_at: new Date() })
        .where('conversation_id', '=', conversationId)
        .where('user_id', '=', userId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      return Number(result.numUpdatedRows ?? 0n) > 0;
    },

    async hide(conversationId) {
      const result = await db
        .updateTable('conversations_v1_conversations')
        .set({ hidden: true, updated_at: new Date() })
        .where('conversation_id', '=', conversationId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      return Number(result.numUpdatedRows ?? 0n) > 0;
    },

    async findOrCreate({ userId, agentId, externalKey, fallback }) {
      // SELECT first — partial unique index makes this safe under concurrent
      // INSERTs because the failing-race INSERT will throw, and we re-SELECT.
      const existing = await db
        .selectFrom('conversations_v1_conversations')
        .selectAll('conversations_v1_conversations')
        .where('user_id', '=', userId)
        .where('agent_id', '=', agentId)
        .where('external_key', '=', externalKey)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();

      if (existing !== undefined) {
        return { conversation: rowToConversation(existing), created: false };
      }

      // No existing row. Try to insert. The partial unique index
      // (user_id, agent_id, external_key) WHERE deleted_at IS NULL +
      // ON CONFLICT DO NOTHING handles the race where another concurrent
      // caller raced us to insert.
      const id = mintConversationId();
      const now = new Date();
      const inserted = await db
        .insertInto('conversations_v1_conversations')
        .values({
          conversation_id: id,
          user_id: userId,
          agent_id: agentId,
          title: fallback.title ?? null,
          title_provisional: false,
          active_session_id: null,
          active_req_id: null,
          runner_type: fallback.runnerType ?? null,
          runner_session_id: null,
          last_activity_at: null,
          external_key: externalKey,
          // Phase D (2026-05-17): routines pass `hidden: true` for
          // per-fire conversations. Defaults to false.
          hidden: fallback.hidden ?? false,
          // AW-6: see `create` above.
          origin: fallback.origin ?? null,
          deleted_at: null,
          created_at: now,
          updated_at: now,
        })
        .onConflict((oc) => oc.doNothing())
        .returningAll()
        .executeTakeFirst();

      if (inserted !== undefined) {
        return { conversation: rowToConversation(inserted as ConversationsRow), created: true };
      }

      // Lost the race. The conflicting row exists; re-SELECT.
      const winner = await db
        .selectFrom('conversations_v1_conversations')
        .selectAll('conversations_v1_conversations')
        .where('user_id', '=', userId)
        .where('agent_id', '=', agentId)
        .where('external_key', '=', externalKey)
        .where('deleted_at', 'is', null)
        .executeTakeFirstOrThrow();
      return { conversation: rowToConversation(winner), created: false };
    },

    async appendEvent({ conversationId, kind, role, foldKey, payload }) {
      // Reject an unknown OR retired kind before touching the DB. The read is
      // lenient about kinds (TASK-731); the write is not. The CHECK
      // constraint is the backstop for unknown kinds only: it still admits
      // the retired `save-refused` (old rows stay valid), so this check is
      // what refuses a new one (TASK-995).
      validateEventKind(kind);
      // jsonb refuses U+0000 and lone surrogates, which a message or tool
      // output can carry, and a refused row fails on every retry. They become
      // U+FFFD here (TASK-1059): a replacement character in a redisplay beats
      // a missing row. Done before the transaction so a large payload's
      // serialization never stretches the advisory lock or the transaction.
      const payloadJson = stringifyWellFormed(payload);
      // CONTRACT: appends to ONE conversation are fully serialized, so an
      // append never fails on a seq race, at any concurrency. It CAN still
      // fail in two bounded ways: the pool refuses a connection on every
      // attempt (append-event retries a checkout only 3 times, TASK-1059), or
      // the lock wait outlasts the pool's statement timeout (30 s by default,
      // SQLSTATE 57014, TASK-1056; after hand-over, so not retried). Either
      // surfaces like any other lost row: the card subscribers log it, the
      // person's message ends its turn, and event.turn-end answers 500.
      //
      // Why a lock and not a retry budget. The seq is minted by
      // INSERT ... SELECT COALESCE(MAX(seq),0)+1 — atomic within ONE
      // statement, but NOT across concurrent statements: under READ COMMITTED
      // two in-flight appends for the same conversation both read the same
      // MAX (neither has committed, so neither sees the other's row) and the
      // loser hits the (conversation_id, seq) PK with a unique violation
      // (SQLSTATE 23505). This used to be papered over with a bounded retry
      // (APPEND_MAX_RETRIES = 8), which is a silent correctness CLIFF: with k
      // contenders one unlucky append can lose up to k-1 times, so past ~8-way
      // contention the 23505 escapes to the caller and the event is DROPPED.
      // `chat:turn-end` and the permission-card persist both land here, so a
      // genuine burst lost display frames — exactly what this table exists to
      // prevent.
      //
      // Fix: take a Postgres transaction-scoped advisory lock keyed on
      // `hashtext(conversation_id)` first (same pattern as
      // @ax/attachments' per-user quota gate). Concurrent appends to the SAME
      // conversation queue on the lock instead of racing the PK; each one
      // reads a MAX that already includes every committed predecessor, so
      // seqs stay gapless 1..N with no retries and no ceiling. Different
      // conversations never block each other (distinct lock keys; hashtext
      // collisions only cost a little extra serialization, never
      // correctness). The lock auto-releases on COMMIT/ROLLBACK, and a
      // rolled-back append inserts nothing, so contiguity survives failure.
      //
      // The PK stays as the last-resort integrity backstop. A 23505 now means
      // a writer reached this table WITHOUT taking the lock — a real bug — so
      // it propagates instead of being retried away.
      //
      // TWO STANDING ASSUMPTIONS, both currently true, neither enforced by a
      // test — if you change either, this method stops being correct:
      //
      //  1. READ COMMITTED. Correctness needs the MAX(seq) read to happen
      //     AFTER the lock is granted, on a snapshot that includes every
      //     committed predecessor. Under REPEATABLE READ or SERIALIZABLE the
      //     snapshot pins at the transaction's FIRST statement — the
      //     pg_advisory_xact_lock call, whose snapshot registers BEFORE the
      //     lock is granted — so a predecessor that commits while we block on
      //     the lock would be invisible, we'd mint its seq, and hit the PK.
      //     With the retry loop gone that now THROWS after the connection was
      //     handed over, so append-event does not retry it (TASK-1059) and
      //     the event is lost: the card subscribers log it, the person's own
      //     message ends its turn, and event.turn-end answers 500.
      //     Postgres defaults to READ COMMITTED and nothing here overrides it.
      //     Do not raise the isolation default without revisiting this.
      //
      //  2. Never called from inside an outer transaction on the shared pool.
      //     This opens its OWN transaction and holds a pooled connection while
      //     waiting on the lock. The old single-statement version was safe to
      //     nest; this is not. If a caller ever wraps append-event in an outer
      //     db.transaction(), a burst can deadlock on pool exhaustion — outer
      //     transactions holding every connection, each awaiting an append
      //     that cannot get one. The only caller, the append-event handler,
      //     runs this on a connection it pinned for the call, never inside a
      //     transaction (TASK-1059), and the hook's four callers are single
      //     awaited calls outside any transaction.
      //
      // Advisory-lock keyspace note: pg_advisory_xact_lock(hashtext(...)) is a
      // SINGLE global bigint space, shared here with @ax/attachments' per-user
      // quota gate and @ax/routines' tick lock. A cross-subsystem hashtext
      // collision is ~2^-32 per pair and costs only brief spurious
      // serialization — never correctness, and never deadlock, since each of
      // those transactions takes exactly one lock.
      return db.transaction().execute(async (trx) => {
        await sql`SELECT pg_advisory_xact_lock(hashtext(${conversationId}))`.execute(
          trx,
        );
        const inserted = await trx
          .insertInto('conversations_v1_events')
          .columns([
            'conversation_id',
            'seq',
            'event_kind',
            'role',
            'fold_key',
            'payload',
          ])
          .expression((eb) =>
            eb
              .selectFrom('conversations_v1_events as e')
              .where('e.conversation_id', '=', conversationId)
              .select(() => [
                sql<string>`${conversationId}`.as('conversation_id'),
                sql<number>`COALESCE(MAX(e.seq), 0) + 1`.as('seq'),
                sql<string>`${kind}`.as('event_kind'),
                sql<string | null>`${role ?? null}`.as('role'),
                sql<string>`${foldKey ?? ''}`.as('fold_key'),
                // Serialized once, above the lock (see `payloadJson`); kysely's
                // pg driver passes the string straight through to ::jsonb.
                // The payload is opaque; never interpolated.
                sql<string>`${payloadJson}::jsonb`.as('payload'),
              ]),
          )
          .returning('seq')
          .executeTakeFirst();
        // The aggregate sub-select always returns one row, so the INSERT
        // always inserts; `inserted` is defined.
        return coerceSeq(inserted?.seq ?? 1);
      });
    },

    async listEvents(conversationId, opts) {
      const rows = await db
        .selectFrom('conversations_v1_events')
        .selectAll('conversations_v1_events')
        .where('conversation_id', '=', conversationId)
        .orderBy('seq', 'asc')
        .execute();
      // TASK-731: an unknown kind is SKIPPED, not thrown. This read feeds
      // conversations:get, so a throw here blanks the whole thread over one
      // row. A kind added by a newer release (or a rollback past the release
      // that added it) should cost that one row. Writes stay strict: the
      // CHECK constraint and validateEventKind in appendEvent still refuse
      // an unknown kind.
      //
      // TASK-995: a RETIRED kind (rows an earlier release wrote) is left out
      // too, but quietly — it is not unknown, so there is nothing to report.
      const known = rows.filter((r) => {
        if (RETIRED_EVENT_KINDS.has(r.event_kind)) return false;
        if (isEventKind(r.event_kind)) return true;
        opts?.onSkippedRow?.({ seq: coerceSeq(r.seq), eventKind: r.event_kind });
        return false;
      });
      return known.map((r) => ({
        seq: coerceSeq(r.seq),
        kind: validateEventKind(r.event_kind),
        role: r.role === null ? null : validateRole(r.role),
        foldKey: r.fold_key,
        // Don't trust the JSONB column blindly: it must be a JSON object
        // (the frame body). A non-object payload (corruption / a hand-edited
        // row) collapses to an empty object so the read can't crash — the
        // renderer treats an empty frame as a no-op.
        payload: asRecord(r.payload),
        createdAt: r.created_at.toISOString(),
      }));
    },

    // -----------------------------------------------------------------------
    // TASK-67 — resume transcript store.
    // -----------------------------------------------------------------------

    async appendTranscriptLines(conversationId, fromSeq, lines) {
      if (lines.length === 0) return fromSeq;
      const base = fromSeq < 0 ? 0 : fromSeq;
      // One multi-row INSERT. seq = base + 1-based index. A unique-violation
      // (a stale fromSeq racing another writer — should never happen with a
      // single writer per session, but the PK is the backstop) propagates so
      // the host can return resync-required rather than silently overwrite.
      await db
        .insertInto('conversations_v1_transcripts')
        .values(
          lines.map((line, i) => ({
            conversation_id: conversationId,
            seq: base + i + 1,
            line,
          })),
        )
        .execute();
      return base + lines.length;
    },

    async getTranscriptMaxSeq(conversationId) {
      const row = await db
        .selectFrom('conversations_v1_transcripts')
        .where('conversation_id', '=', conversationId)
        .select(() => sql<number>`COALESCE(MAX(seq), 0)`.as('m'))
        .executeTakeFirst();
      return coerceSeq(row?.m ?? 0);
    },

    async getTranscriptBytes(conversationId) {
      const rows = await db
        .selectFrom('conversations_v1_transcripts')
        .where('conversation_id', '=', conversationId)
        .select('line')
        .orderBy('seq', 'asc')
        .execute();
      // Reconstruct the on-disk SDK jsonl byte-for-byte: each line is stored
      // verbatim WITHOUT its terminator, and the SDK writes every line (incl.
      // the last) `\n`-terminated — so we re-emit `line + '\n'` per row. This
      // matches the prefix-hash convention (line + trailing '\n' per line) so
      // the runner's `sha256(fileBytes[0..sentOffset))` agrees with
      // `getTranscriptPrefixHash`. Pure concatenation — never re-serializes a
      // parsed line. Empty transcript → '' (no spurious newline).
      if (rows.length === 0) return '';
      return rows.map((r) => r.line + '\n').join('');
    },

    async getTranscriptPrefixHash(conversationId, throughSeq) {
      const hash = createHash('sha256');
      if (throughSeq > 0) {
        const rows = await db
          .selectFrom('conversations_v1_transcripts')
          .where('conversation_id', '=', conversationId)
          .where('seq', '<=', throughSeq)
          .select('line')
          .orderBy('seq', 'asc')
          .execute();
        // Each stored line was written to disk `\n`-terminated by the SDK; the
        // runner's sentOffset sits AFTER a complete line's terminator. So the
        // hashed prefix is every line + its own trailing `\n` — matching
        // `sha256(fileBytes[0..sentOffset))`.
        for (const r of rows) {
          hash.update(r.line);
          hash.update('\n');
        }
      }
      return hash.digest('hex');
    },

    async getTranscriptRoles(conversationId) {
      const rows = await db
        .selectFrom('conversations_v1_transcripts')
        .where('conversation_id', '=', conversationId)
        .select('line')
        .orderBy('seq', 'asc')
        .execute();
      return rows.map((r) => roleOfJsonlLine(r.line));
    },

    async replaceTranscript(conversationId, lines) {
      // DELETE + re-INSERT in one transaction so a reader never sees a
      // partial transcript mid-resync.
      return db.transaction().execute(async (trx) => {
        await trx
          .deleteFrom('conversations_v1_transcripts')
          .where('conversation_id', '=', conversationId)
          .execute();
        // In parts: a statement takes at most 65,535 parameters, and a row has three.
        for (let start = 0; start < lines.length; start += REPLACE_ROWS_PER_INSERT) {
          await trx
            .insertInto('conversations_v1_transcripts')
            .values(
              lines.slice(start, start + REPLACE_ROWS_PER_INSERT).map((line, i) => ({
                conversation_id: conversationId,
                seq: start + i + 1,
                line,
              })),
            )
            .execute();
        }
        return lines.length;
      });
    },

    async purgeForAgent(agentId) {
      if (typeof agentId !== 'string' || agentId.length === 0) {
        throw invalid('agentId must be a non-empty string');
      }
      return purgeAgentConversations(db, agentId, false);
    },

    async enqueuePurge(kind, targetId) {
      validatePurgeTarget(kind, targetId);
      await db
        .insertInto('conversations_v1_pending_purges')
        .values({ kind, target_id: targetId })
        .onConflict((oc) => oc.columns(['kind', 'target_id']).doNothing())
        .execute();
    },

    async purgeAndDequeue(kind, targetId) {
      validatePurgeTarget(kind, targetId);
      return purgeAgentConversations(db, targetId, true);
    },

    async recordPurgeFailure(kind, targetId, error, now) {
      validatePurgeTarget(kind, targetId);
      // One statement. In ON CONFLICT DO UPDATE, `p.attempts` is the value
      // BEFORE this update, so the new delay is 30 s · 2^(old attempts) =
      // 30 s · 2^(new attempts − 1). The exponent is clamped so 2^n can never
      // overflow on a row that has failed for months.
      await sql`
        INSERT INTO conversations_v1_pending_purges AS p
          (kind, target_id, attempts, next_attempt_at, last_error)
        VALUES (
          ${kind}, ${targetId}, 1,
          ${now}::timestamptz + make_interval(secs => ${PURGE_BACKOFF_BASE_S}),
          ${error}
        )
        ON CONFLICT (kind, target_id) DO UPDATE SET
          attempts = p.attempts + 1,
          next_attempt_at = ${now}::timestamptz + make_interval(
            secs => LEAST(
              ${PURGE_BACKOFF_MAX_S}::double precision,
              ${PURGE_BACKOFF_BASE_S}::double precision * power(2, LEAST(p.attempts, 20))
            )
          ),
          last_error = EXCLUDED.last_error
      `.execute(db);
    },

    async duePurges(now, limit) {
      const rows = await db
        .selectFrom('conversations_v1_pending_purges')
        .select(['kind', 'target_id'])
        .where('kind', '=', 'agent')
        .where('next_attempt_at', '<=', now)
        .orderBy('next_attempt_at')
        .limit(limit)
        .execute();
      return rows.map((r) => ({ kind: r.kind, targetId: r.target_id }));
    },

    async conversationExists(conversationId) {
      const row = await db
        .selectFrom('conversations_v1_conversations')
        .select('conversation_id')
        .where('conversation_id', '=', conversationId)
        .executeTakeFirst();
      return row !== undefined;
    },
  };
}

/**
 * TASK-67 (B3) — map ONE raw transcript line to a display-comparable role.
 *
 * TWO line shapes reach this function, one per runner:
 *
 *   1. A line that DECLARES its role (`{"role":"assistant",…}`). Preferred and
 *      checked first. `@ax/agent-aisdk-runner` writes these, and any future
 *      runner should too — declaring the display role is runner-neutral, and it
 *      spares the host from reverse-engineering roles out of a vendor's private
 *      serialization the way branch 2 has to.
 *   2. The Claude Agent SDK's own jsonl, which does not. It whitelists
 *      turn-bearing entry types (`user` / `assistant`); a `user` line carrying a
 *      `tool_result` block is the SDK's echo of a tool turn, so it maps to
 *      `'tool'`.
 *
 * Everything else (SDK bookkeeping: queue-operation, last-prompt,
 * skill_listing, system, etc., and the aisdk runner's header line) maps to
 * `null` — not a display turn. A malformed/partial line is also `null`. We
 * parse defensively — the line is untrusted; a parse failure must never throw
 * here.
 *
 * Exported ONLY so the pure line-shape suite can drive both branches without a
 * database (the store's own suites need testcontainers). It is a pure function
 * — no I/O — so exporting it grants no runtime capability. Same posture as
 * `validateMcpEntry` in @ax/agent-runner-core.
 */
export function roleOfJsonlLine(line: string): TurnRole | null {
  const trimmed = line.trim();
  if (trimmed.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object') return null;
  const o = parsed as { type?: unknown; role?: unknown; message?: unknown };
  // Shape 1: the line states its own role. `system` is a real transcript role
  // but not a display turn, so it falls through to null with everything else.
  if (o.role === 'assistant' || o.role === 'user' || o.role === 'tool') {
    return o.role;
  }
  if (o.type === 'assistant') return 'assistant';
  if (o.type === 'user') {
    // A user line whose message content carries a tool_result block is the
    // SDK's echo of a tool turn (the display log tags it role='tool').
    const msg = o.message as { content?: unknown } | undefined;
    const content = msg?.content;
    if (
      Array.isArray(content) &&
      content.some(
        (b) =>
          b !== null &&
          typeof b === 'object' &&
          (b as { type?: unknown }).type === 'tool_result',
      )
    ) {
      return 'tool';
    }
    return 'user';
  }
  return null;
}

// ---------------------------------------------------------------------------
// TASK-66 display-event helpers.
// ---------------------------------------------------------------------------

const VALID_EVENT_KINDS: ReadonlySet<ConversationEventKind> = new Set([
  'turn',
  'permission-card',
  'turn-error',
  'step-summary',
]);

/**
 * TASK-995 — kinds an earlier release wrote that this one neither writes nor
 * reads. `save-refused` (TASK-731) told the person the host had refused to
 * keep a reply's files; nothing refuses a save any more. The table's CHECK
 * still admits it, so old rows stay valid; `listEvents` leaves them out
 * without reporting them, and `appendEvent` refuses the kind.
 */
const RETIRED_EVENT_KINDS: ReadonlySet<string> = new Set(['save-refused']);

function isEventKind(value: string): value is ConversationEventKind {
  return VALID_EVENT_KINDS.has(value as ConversationEventKind);
}

/** BIGINT may surface as a string (pg) or number; coerce to a finite int. */
function coerceSeq(value: string | number): number {
  const n = typeof value === 'string' ? Number(value) : value;
  return Number.isFinite(n) ? n : 0;
}

function validateEventKind(value: string): ConversationEventKind {
  if (!isEventKind(value)) {
    throw invalid("event_kind must be 'turn', 'permission-card', 'turn-error', or 'step-summary'");
  }
  return value as ConversationEventKind;
}

/** Coerce an opaque JSONB value to a plain string-keyed object (or {}). */
function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

// ---------------------------------------------------------------------------
// dropTurnFromJsonl — pure byte-rewrite helper (no I/O).
//
// Parses `bytes` as a newline-delimited JSON stream, drops the line whose
// `uuid` equals `turnId` plus any later assistant lines that share the same
// `message.id` (coalesced streaming chunks from the same model response).
// Empty `turnId` means "drop the most recent user-or-assistant turn."
//
// Returns the rewritten bytes, or null when:
//   - the file is empty,
//   - turnId is empty and no turn-bearing line exists, OR
//   - turnId is non-empty and no line matches it.
//
// Null is a signal to the caller to skip the write-back (best-effort
// semantics — the transcript may already have been rewritten by a
// concurrent caller or the runner).
// ---------------------------------------------------------------------------

export function dropTurnFromJsonl(
  bytes: Uint8Array,
  turnId: string,
): Uint8Array | null {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  if (text.length === 0) return null;
  const rawLines = text.split('\n');
  interface Parsed {
    line: string;
    uuid?: string;
    messageId?: string;
    isAssistant: boolean;
    isTurnBearing: boolean;
  }
  const parsed: Parsed[] = rawLines.map((line) => {
    if (line.trim().length === 0) return { line, isAssistant: false, isTurnBearing: false };
    try {
      const o = JSON.parse(line) as {
        type?: string;
        role?: string;
        uuid?: string;
        message?: { id?: string };
      };
      // A line that declares its own `role` wins over the Claude SDK's `type`
      // sniffing, for the same reason `roleOfJsonlLine` prefers it: the host
      // must be able to drop a turn from ANY runner's transcript without
      // knowing that runner's message shape.
      //
      // Scope note, so nobody over-credits this branch: targeting an EXPLICIT
      // `turnId` already worked for any runner, because that match is on the
      // top-level `uuid` alone (which every runner's lines carry). What this
      // branch adds is the two paths that need to know what a line IS rather
      // than which line it is — the empty-`turnId` "drop the most recent turn"
      // scan, and the assistant-sibling coalescing below.
      const isAssistant =
        o.role === undefined ? o.type === 'assistant' : o.role === 'assistant';
      // `tool` is deliberately NOT turn-bearing, matching the SDK branch (which
      // only counts `assistant`/`user`). Turn-bearing drives the empty-`turnId`
      // "drop the most recent turn" scan, and a runner that stores tool results
      // as their own lines can legitimately END a turn on one — dropping that
      // line alone would leave the preceding assistant message holding a
      // tool-call with no matching result, which the provider rejects on the
      // very next request. A tool line is still droppable by an EXPLICIT
      // turnId, since that match is on `uuid` and ignores this flag.
      const isTurnBearing =
        o.role === undefined
          ? o.type === 'assistant' || o.type === 'user'
          : o.role === 'assistant' || o.role === 'user';
      const result: Parsed = { line, isAssistant, isTurnBearing };
      if (typeof o.uuid === 'string') result.uuid = o.uuid;
      if (isAssistant && typeof o.message?.id === 'string') result.messageId = o.message.id;
      return result;
    } catch {
      return { line, isAssistant: false, isTurnBearing: false };
    }
  });

  let dropUuid = turnId;
  if (dropUuid === '') {
    for (let i = parsed.length - 1; i >= 0; i--) {
      if (parsed[i]!.isTurnBearing && parsed[i]!.uuid !== undefined) {
        dropUuid = parsed[i]!.uuid!;
        break;
      }
    }
    if (dropUuid === '') return null;
  }

  const targetIdx = parsed.findIndex((p) => p.uuid === dropUuid);
  if (targetIdx < 0) return null;
  const target = parsed[targetIdx]!;
  const dropMessageId = target.messageId;

  const survivors = parsed.filter((p, i) => {
    if (i === targetIdx) return false;
    if (
      dropMessageId !== undefined &&
      i > targetIdx &&
      p.isAssistant &&
      p.messageId === dropMessageId
    ) return false;
    return true;
  }).map((p) => p.line);

  const rewritten = survivors.join('\n');
  return new TextEncoder().encode(
    rewritten.endsWith('\n') || rewritten.length === 0 ? rewritten : rewritten + '\n',
  );
}

