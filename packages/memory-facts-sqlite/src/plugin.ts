import { randomUUID } from 'node:crypto';
import { faultLogFields, makeAgentContext, PluginError, type AgentContext, type HookBus, type Plugin } from '@ax/core';
import type {
  RecordInput,
  RecordOutput,
  RecordedStatement,
  FactStatementInput,
  FactScanInput,
  FactScanOutput,
  RecallInput,
  RecallOutput,
  FactRecord,
  DegradedFlag,
  SupersedeInput,
  SupersedeOutput,
  ReinstateInput,
  ReinstateOutput,
  RevertInput,
  RevertOutput,
  ClearInput,
  FactKind,
  Provenance,
  ReindexInput,
  ReindexOutput,
  EraseInput,
  EraseOutput,
  ResolvedSlot,
} from '@ax/memory-facts-contract';
import {
  openDatabase,
  indexFactRow,
  reconcileEmbeddingFingerprint,
  EMBEDDING_DIMENSIONS,
  TABLE,
  FTS_TABLE,
  VEC_TABLE,
  INFINITY_SENTINEL,
  RETRACTED_PREDICATE,
  rewriteFile,
  type FactRow,
} from './schema.js';
import {
  insertWithSlotClosure,
  resettleSlotGroups,
  supersedeIds,
  reinstateIds,
  revertIds,
  replaceIds,
  type SlotGroup,
} from './closure.js';
import { PENDING_SLOT, pendingStatus, semanticStatus, rankingStatus } from './pending.js';
import {
  buildFtsMatchQuery,
  denseChannel,
  factStatementText,
  reciprocalRankFusion,
  rowsInRankOrder,
  sparseChannel,
  temporalChannel,
  CHANNEL_LIMIT,
  POOL_SIZE,
  type ChannelScope,
} from './recall.js';
import { embedTexts, rerankDocuments, type ProducerRef } from './producers.js';
import { agentScopeKey } from './agent-scope-key.js';
import { deleteFactsForKey, eraseFactsById, purgeFactsForAgentId } from './purge.js';
import type { Database as BetterSqliteDb } from 'better-sqlite3';

const PLUGIN_NAME = '@ax/memory-facts-sqlite';

// Hard upper bound on `limit`, mirroring the (TASK-608-deleted)
// `@ax/memory-strata-index-sqlite`'s MAX_TOP_K — a non-positive limit is a real risk to clamp/reject rather
// than let through to `LIMIT -1` (unbounded in SQLite).
const MAX_LIMIT = 200;

/** How long the rewrite after a delete waits for another connection. */
const REWRITE_BUSY_TIMEOUT_MS = 100;

const PROVENANCES: readonly Provenance[] = ['extracted', 'agent', 'human'];

const KINDS: readonly FactKind[] = ['world', 'experience', 'observation', 'opinion'];

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

const FACT_TEXT_MAX_UNITS = { about: 1024, relation: 1024, value: 8192, slot: 256 } as const;

function validateFactText(
  field: keyof typeof FACT_TEXT_MAX_UNITS,
  value: string,
  label = `statement.${field}`,
): void {
  const maxUnits = FACT_TEXT_MAX_UNITS[field];
  if (value.length > maxUnits) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: `${label} must not exceed ${maxUnits} UTF-16 code units`,
    });
  }
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    const control = code <= 0x1f || (code >= 0x7f && code <= 0x9f);
    if (control && !(field === 'value' && (code === 0x09 || code === 0x0a))) {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        message: `${label} contains a disallowed control character`,
      });
    }
  }
}

// Every closure decision (rules 1-4, closure.ts) and recall's ORDER BY compare
// `when` lexicographically, which equals chronological order ONLY for a
// normalized ISO-8601 Z-suffixed instant — an unpadded date or epoch millis
// would silently mis-bound the (about, slot) chain with no error. `record`
// is the observer's door (default provenance `extracted` = model output),
// so this is a real trust-boundary check (Invariant 5), not decoration.
//
// The offset must be EXPLICIT (`Z` or `+HH:MM`/`-HH:MM`) rather than just
// "whatever Date.parse accepts": a bare local-time string like
// `2023-06-01T12:00:00` (no offset) parses as HOST-LOCAL time, so
// `.toISOString()` would silently shift the stored instant by the server's
// timezone — a correctness bug that varies by deployment, not just a loose
// message. Rejecting it here keeps the normalized value deployment-
// independent.
//
// The accepted grammar is narrower than "any ISO-8601 UTC instant" (the
// contract's doc comment on `FactStatementInput.when`): a colon-less offset
// (`+0530`), an hour-only offset (`+05`), and a no-seconds instant
// (`2023-06-01T12:00Z`) are all valid ISO-8601 but rejected here. Deliberate
// narrowing for a trust-boundary check, not an oversight — widen the regex
// if a real caller needs one of those forms.
//
// Residual, NOT closed by this check: `Date.parse` accepts (and this
// forwards) calendar-overflow instants like `2023-02-29T00:00:00Z` in a
// non-leap year or `...T24:00:00Z`, silently rolling them to the next valid
// date. That is deployment-independent (same result everywhere), unlike the
// TZ-shift bug this check exists for, so it's left as a known gap rather
// than adding full calendar validation here.
const EXPLICIT_OFFSET_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function normalizeIsoInstant(field: string, value: string): string {
  const ms = Date.parse(value);
  if (!EXPLICIT_OFFSET_ISO.test(value) || !Number.isFinite(ms)) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: `statement.${field} must be an ISO-8601 instant with an explicit Z or +/-HH:MM offset`,
    });
  }
  return new Date(ms).toISOString();
}

function validateStatement(input: unknown): FactStatementInput {
  if (typeof input !== 'object' || input === null) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'statement must be an object',
    });
  }
  const s = input as Record<string, unknown>;
  for (const field of ['about', 'relation', 'value', 'when'] as const) {
    const value = s[field];
    if (!isNonEmptyString(value)) {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        message: `statement.${field} must be a non-empty string`,
      });
    }
    if (field !== 'when') validateFactText(field, value);
  }
  const when = normalizeIsoInstant('when', s.when as string);
  if (s.slot !== undefined && !isNonEmptyString(s.slot)) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'statement.slot must be a non-empty string when set',
    });
  }
  if (s.slot !== undefined) validateFactText('slot', s.slot as string);
  if (s.provenance !== undefined && !PROVENANCES.includes(s.provenance as Provenance)) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: "statement.provenance must be 'extracted', 'agent', or 'human' when set",
    });
  }
  if (s.ownerUserId !== undefined && typeof s.ownerUserId !== 'string') {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'statement.ownerUserId must be a string when set',
    });
  }
  if (s.conversationId !== undefined && typeof s.conversationId !== 'string') {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'statement.conversationId must be a string when set',
    });
  }
  if (s.sourceTurnId !== undefined && typeof s.sourceTurnId !== 'string') {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'statement.sourceTurnId must be a string when set',
    });
  }
  if (s.sourceRole !== undefined && s.sourceRole !== 'user' && s.sourceRole !== 'assistant') {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: "statement.sourceRole must be 'user' or 'assistant' when set",
    });
  }
  // TASK-1091. The two spellings or nothing — `''`, `null` and other cases are
  // rejected, never coerced. A stamp that quietly became "no stamp" would drop
  // the row out of every shared read without a trace; one that quietly became
  // `shared` would publish it.
  if (s.audience !== undefined && s.audience !== 'private' && s.audience !== 'shared') {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: "statement.audience must be 'private' or 'shared' when set",
    });
  }
  if (s.kind !== undefined && !KINDS.includes(s.kind as FactKind)) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message:
        "statement.kind must be 'world', 'experience', 'observation', or 'opinion' when set",
    });
  }
  return { ...s, when } as unknown as FactStatementInput;
}

interface ValidatedRecordInput {
  statements: FactStatementInput[];
  batchKey?: string;
}

function validateRecordInput(input: RecordInput): ValidatedRecordInput {
  if (typeof input !== 'object' || input === null || !Array.isArray(input.statements)) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'statements must be an array',
    });
  }
  // Same shape as every other optional string on the payload. An EMPTY
  // batchKey is rejected rather than treated as absent: `''` is falsy in JS
  // but a perfectly good TEXT value in SQLite, so letting it through would
  // silently pool every accidentally-empty-keyed batch in a tenant into one
  // dedup bucket and make the second such call a no-op.
  if (input.batchKey !== undefined && !isNonEmptyString(input.batchKey)) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'batchKey must be a non-empty string when set',
    });
  }
  return {
    statements: input.statements.map(validateStatement),
    ...(input.batchKey !== undefined ? { batchKey: input.batchKey } : {}),
  };
}

/**
 * Validate `RecallInput.slots` (design §4.1's profile filter).
 *
 * Three refusals, each because the alternative is a WRONG ANSWER the caller
 * cannot detect — the same standard the empty-`query` and empty-`ownerUserId`
 * rejections above are held to:
 *
 *  - a non-array, or an element that is not a non-empty string: `''` is a
 *    perfectly good TEXT value, and silently dropping it would answer a
 *    narrower filter than the caller wrote;
 *  - an EMPTY array: it reads as "match nothing", and a caller who typed it
 *    meant "do not filter" — two opposite readings of the same payload, so
 *    neither is guessed;
 *  - `slots` together with `query`: ranked retrieval fuses three channels and
 *    this filter is not plumbed through them, so honouring the `query` and
 *    dropping the `slots` would return an unfiltered ranked set dressed up as
 *    a filtered one.
 *
 * Shared by both this backend and the postgres twin by CONVENTION rather than
 * by import — `@ax/memory-facts-contract` carries `vitest` as a runtime
 * dependency and eslint blocks `@ax/*` value imports from plugin code, so the
 * contract suite's parity cases are what pin the two copies together (the
 * precedent `PENDING_SLOT` already set).
 */
function validateSlotsFilter(input: RecallInput): void {
  if (input.slots === undefined) return;
  if (!Array.isArray(input.slots)) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'slots must be an array of non-empty strings when set',
    });
  }
  if (input.slots.length === 0) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message:
        'slots must not be empty: an empty list reads as "match nothing", and omitting the field is how you say "do not filter"',
    });
  }
  for (const slot of input.slots) {
    if (!isNonEmptyString(slot)) {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        message: 'slots[] entries must be non-empty strings',
      });
    }
  }
  if (input.query !== undefined) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message:
        'slots cannot be combined with query: the slot filter is not plumbed through the ranked-retrieval channels, and returning an unfiltered ranked set would answer a filter the caller cannot see was ignored',
    });
  }
}

/**
 * Validate `RecallInput.conversationId` (the filtered-listing conversation
 * scope). Same three-part shape as `validateSlotsFilter`, minus the array
 * concern:
 *
 *  - a non-string, or an EMPTY string: `''` is a perfectly good TEXT value in
 *    SQLite, and treating it as absent would answer a caller who asked to be
 *    scoped with every conversation instead — a read silently WIDER than the
 *    one it requested, the one direction a scope must never fail in;
 *  - `conversationId` together with `query`: ranked retrieval fuses three
 *    channels and this filter is not plumbed through them, so honouring the
 *    `query` and dropping the `conversationId` would return an unfiltered
 *    ranked set dressed up as a filtered one.
 *
 * Shared by both this backend and the postgres twin by CONVENTION, same as
 * `validateSlotsFilter` — see that function's doc comment for why.
 */
function validateConversationIdFilter(input: RecallInput): void {
  if (input.conversationId === undefined) return;
  if (!isNonEmptyString(input.conversationId)) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'conversationId must be a non-empty string when set',
    });
  }
  if (input.query !== undefined) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message:
        'conversationId cannot be combined with query: the conversation filter is not plumbed through the ranked-retrieval channels, and returning an unfiltered ranked set would answer a filter the caller cannot see was ignored',
    });
  }
}

function validateRecallInput(input: RecallInput): {
  about?: string;
  query?: string;
  ownerUserId?: string;
  audience?: 'shared';
  slots?: string[];
  conversationId?: string;
  limit: number;
  poolSize: number;
  activeOnly: boolean;
} {
  if (
    typeof input.limit !== 'number' ||
    !Number.isFinite(input.limit) ||
    input.limit < 1
  ) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'limit must be a positive number',
    });
  }
  if (input.about !== undefined && typeof input.about !== 'string') {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'about must be a string when set',
    });
  }
  // `query` IS implemented here (TASK-434) — this engine declares
  // `capabilities.fusionRecall`. An EMPTY query is still rejected rather than
  // treated as absent: `''` is falsy in JS but a perfectly good value on the
  // wire, and silently answering it with the recency listing would hand a
  // caller who thought they were searching an unfiltered result set dressed up
  // as a search. Same reasoning as the empty-`batchKey` rejection above.
  if (input.query !== undefined && !isNonEmptyString(input.query)) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'query must be a non-empty string when set',
    });
  }
  // Owner scope (design §6.1). Same non-empty-string rule as `query` and
  // `batchKey`, and it earns it harder than either: `''` is falsy in JS but a
  // perfectly good TEXT value in SQLite, so treating it as absent would hand a
  // caller who ASKED to be scoped the whole tenant instead — a read silently
  // WIDER than the one it requested, which is the one direction a scope must
  // never fail in. Rejecting is the only outcome the caller can detect.
  if (input.ownerUserId !== undefined && !isNonEmptyString(input.ownerUserId)) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'ownerUserId must be a non-empty string when set',
    });
  }
  // Audience scope (TASK-1091). `'shared'` is the only value: `'private'`
  // would have to decide what an unstamped row means, and every other value
  // treated as absent would hand a caller who ASKED for a shared-only read the
  // whole tenant — the one direction a scope must never fail in. Unlike
  // `slots` and `conversationId` it composes with `query`: every channel and
  // the rank hydration carry it.
  if (input.audience !== undefined && input.audience !== 'shared') {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: "audience must be 'shared' when set",
    });
  }
  if (
    input.poolSize !== undefined &&
    (typeof input.poolSize !== 'number' || !Number.isFinite(input.poolSize) || input.poolSize < 1)
  ) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'poolSize must be a positive number when set',
    });
  }
  if (input.activeOnly !== undefined && typeof input.activeOnly !== 'boolean') {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'activeOnly must be a boolean when set',
    });
  }
  validateSlotsFilter(input);
  validateConversationIdFilter(input);
  return {
    ...(input.about !== undefined ? { about: input.about } : {}),
    ...(input.query !== undefined ? { query: input.query } : {}),
    ...(input.ownerUserId !== undefined ? { ownerUserId: input.ownerUserId } : {}),
    ...(input.audience !== undefined ? { audience: input.audience } : {}),
    ...(input.slots !== undefined ? { slots: [...input.slots] } : {}),
    ...(input.conversationId !== undefined ? { conversationId: input.conversationId } : {}),
    limit: Math.min(Math.floor(input.limit), MAX_LIMIT),
    // Clamped by the same ceiling as `limit`, for the same reason: this one
    // sizes the payload handed to a third-party reranker, so an unbounded
    // value would be an unbounded outbound request carrying memory content.
    poolSize: Math.min(Math.floor(input.poolSize ?? POOL_SIZE), MAX_LIMIT),
    // Omitted or `true` -> only currently-active rows (unchanged TASK-421
    // behavior). `false` -> history mode (design §4.2): no validity filter,
    // so closed rows come back too, each carrying `until` and (for a
    // rule-closure) `closedBy` via `rowToFactRecord` — no new field needed.
    activeOnly: input.activeOnly !== false,
  };
}

/**
 * `memory:facts:reindex`'s payload check. Runs BEFORE the store region for
 * the same reason every other hook's does — a malformed payload is the
 * caller's bug and must keep saying `invalid-payload` even when the store is
 * also down — and it is also what makes the drain all-or-nothing: every entry
 * is known-good before a single slot is written, so the only way to fail
 * partway is a store failure, which the transaction rolls back.
 *
 * `slot: null` is legal and means "no slot after all" — a real outcome of the
 * caller's normalizer, and the row stays inert forever.
 *
 * `slot: PENDING_SLOT` is REJECTED rather than treated as a no-op. Resolving
 * a pending row to "pending" cannot be anything but a caller bug (most likely
 * echoing the row back unchanged), and silently accepting it would report
 * `resolved: 1` for a row that is still undrained — a lie in the one number
 * this hook exists to make trustworthy.
 */
function validateReindexInput(input: ReindexInput): ResolvedSlot[] {
  if (typeof input !== 'object' || input === null) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'reindex input must be an object',
    });
  }
  if (input.slots === undefined) return [];
  if (!Array.isArray(input.slots)) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'slots must be an array when set',
    });
  }
  return input.slots.map((entry): ResolvedSlot => {
    if (typeof entry !== 'object' || entry === null) {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        message: 'each slots entry must be an object',
      });
    }
    const e = entry as unknown as Record<string, unknown>;
    if (!isNonEmptyString(e.id)) {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        message: 'slots[].id must be a non-empty string',
      });
    }
    if (e.slot !== null && !isNonEmptyString(e.slot)) {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        message: 'slots[].slot must be a non-empty string, or null for "no slot after all"',
      });
    }
    if (e.slot === PENDING_SLOT) {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        message: `slots[].slot cannot be '${PENDING_SLOT}' — that is the unresolved sentinel, not a slot`,
      });
    }
    if (e.slot !== null) validateFactText('slot', e.slot as string, 'slots[].slot');
    return { id: e.id, slot: e.slot as string | null };
  });
}

function validateScanInput(input: FactScanInput): {
  ownerUserId?: string;
  after?: string;
  limit: number;
  retracted?: true;
} {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'scan input must be an object',
    });
  }
  if (input.ownerUserId !== undefined && !isNonEmptyString(input.ownerUserId)) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'ownerUserId must be a non-empty string when set',
    });
  }
  if (input.after !== undefined && !isNonEmptyString(input.after)) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'after must be a non-empty string when set',
    });
  }
  if (
    input.limit !== undefined &&
    (typeof input.limit !== 'number' ||
      !Number.isFinite(input.limit) ||
      input.limit < 1 ||
      !Number.isInteger(input.limit))
  ) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'limit must be a positive integer when set',
    });
  }
  // `true` or absent. Reading `false` or `null` as "no filter" would hand a
  // caller who sends them the whole memory.
  if (input.retracted !== undefined && input.retracted !== true) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'retracted must be true when set',
    });
  }
  return {
    ...(input.ownerUserId !== undefined ? { ownerUserId: input.ownerUserId } : {}),
    ...(input.after !== undefined ? { after: input.after } : {}),
    ...(input.retracted === true ? { retracted: true as const } : {}),
    limit: Math.min(input.limit ?? MAX_LIMIT, MAX_LIMIT),
  };
}

function rowToFactRecord(row: FactRow): FactRecord {
  return {
    id: row.id,
    about: row.about,
    relation: row.relation,
    value: row.value,
    when: row.valid_start,
    provenance: row.provenance,
    ...(row.valid_end !== INFINITY_SENTINEL ? { until: row.valid_end } : {}),
    ...(row.closed_by !== null ? { closedBy: row.closed_by } : {}),
    // Present only as `true`; NULL (and any other stored value) is absence.
    ...(row.never_true === 1 ? { neverTrue: true as const } : {}),
    // Echoed, never re-derived. Slot derivation lives in `@ax/memory`; a
    // reader recomputing it from `relation` would be a second copy of the
    // mapping (Invariant 4). `PENDING_SLOT` comes back as itself.
    ...(row.slot !== null ? { slot: row.slot } : {}),
    // Provenance only — nothing in `RecallInput` filters or ranks by it.
    // `@ax/memory` groups design §4.1's Recent section by it.
    ...(row.conversation_id !== null ? { conversationId: row.conversation_id } : {}),
    // Provenance only, mirroring conversationId exactly — see
    // FactRecord.sourceTurnId's docblock.
    ...(row.source_turn_id !== null ? { sourceTurnId: row.source_turn_id } : {}),
    // TASK-648 — who spoke that turn; provenance only, echoed as stored.
    ...(row.source_role !== null ? { sourceRole: row.source_role } : {}),
    // TASK-1091 — who could see that turn; echoed as stored, absent on NULL.
    ...(row.audience !== null ? { audience: row.audience } : {}),
    ...(row.kind !== null ? { kind: row.kind } : {}),
  };
}

/**
 * Run a STORE-ACCESS region and make sure any failure inside it leaves the
 * caller holding an error, never a plausible-looking empty answer (design
 * §4.4: "an empty table is a valid answer; a failed store is not"). Without
 * this, a `SELECT` that throws mid-handler would propagate a raw
 * `SqliteError`/`TypeError` that nothing downstream recognises as "the memory
 * was unreachable" — and the temptation on the calling side is always to
 * catch-and-continue with zero facts, which silently rewrites the user's
 * memory to empty.
 *
 * Two deliberate choices:
 *
 *  - An already-thrown `PluginError` passes through UNTOUCHED. Payload
 *    validation runs BEFORE every wrapped region for the same reason, so an
 *    `invalid-payload` can never come back relabelled as a store outage and
 *    send the caller chasing the wrong problem. The `instanceof` re-throw is
 *    the belt to that braces.
 *  - Every non-`PluginError` failure gets ONE code, `store-unavailable`,
 *    even a constraint violation that is technically "the store is fine, your
 *    row isn't". The distinction has no caller today, and collapsing it keeps
 *    the promise simple: if `record`/`recall` returns, it touched the store.
 *    The original error is preserved on `cause` for whoever is debugging.
 */
function inStore<T>(hookName: string, run: () => T): T {
  try {
    return run();
  } catch (err) {
    if (err instanceof PluginError) throw err;
    throw new PluginError({
      code: 'store-unavailable',
      plugin: PLUGIN_NAME,
      hookName,
      message: `${hookName} could not reach the fact store`,
      cause: err,
    });
  }
}

/**
 * Rebuild a previously-stored batch's `RecordedStatement[]` from the rows
 * themselves — the idempotent-replay path (design §3.5). Nothing is written.
 *
 * Order is `batch_seq`, which is the ORIGINAL insertion order of the first
 * call and is deliberately NOT the retrying call's argument order: a retry
 * that happens to shuffle its statements must still describe the rows that
 * exist, in the order they were written. `transaction_time` cannot do this
 * job — `record` stamps one `now` across the whole batch — and `id` is a
 * random UUID, so `batch_seq` is the tiebreak that makes this deterministic.
 * See `FactRow.batch_seq`.
 *
 * One honest difference from the first call's response: these are the rows as
 * they stand NOW, not a recording of what was returned then. A row that a
 * LATER statement closed comes back carrying `until`/`closedBy`, and `closes`
 * is whatever currently points at it. That is the more truthful answer — and
 * it is the only one available, since the original response was never stored.
 */
function rebuildBatch(
  db: BetterSqliteDb,
  agentKey: string,
  batchKey: string,
): RecordedStatement[] {
  const rows = db
    .prepare(
      `SELECT * FROM ${TABLE}
        WHERE agent_key = ? AND batch_key = ?
        ORDER BY batch_seq`,
    )
    .all(agentKey, batchKey) as FactRow[];

  // `closes` is not a stored column — it is the inverse of `closed_by`,
  // re-derived per row and tenant-scoped like every other read here.
  const closesOf = db.prepare(
    `SELECT id FROM ${TABLE} WHERE agent_key = ? AND closed_by = ?`,
  );

  return rows.map((row) => ({
    ...rowToFactRecord(row),
    closes: (closesOf.all(agentKey, row.id) as Array<{ id: string }>).map((r) => r.id),
  }));
}

export interface MemoryFactsSqliteConfig {
  databasePath: string;
  /**
   * Which service hook produces embeddings, and optionally which model to ask
   * it for. Absent means the dense channel never runs and every `query`
   * recall reports `degraded: ['semantic']` (design §4.4). See `producers.ts`.
   *
   * A hook NAME rather than a function, deliberately: it makes this read-path
   * embedder and §3.3's write-path (slot-normalization) one the SAME seam —
   * one provider, one credential, one egress host.
   *
   * The model also feeds the store's EMBEDDING FINGERPRINT (TASK-523,
   * generation-suffixed since TASK-590 — see `EMBEDDING_RECIPE_GENERATION` in
   * `plugin.ts`): the fingerprint names the RECIPE that produced the vectors
   * in `vec0` — the model asked for, plus how it was asked. At `init` the
   * store compares it with the one it recorded; on a mismatch (a different
   * model, OR the same model under a bumped recipe generation) every stored
   * vector is deleted (two recipes' vectors are not comparable) and the
   * detached backfill — started by the agent's next healthy record or
   * `query` recall — re-embeds them under the new one. Without a `model`
   * the fingerprint falls back to `hook-default:<hook>` — whatever the
   * producer defaults to, which the store cannot see change. `@ax/preset-
   * memory` always pins a model, so that fallback is for tests and hand-built
   * configs only.
   */
  embedder?: ProducerRef;
  /**
   * Which service hook reranks a candidate pool. Absent means the fused order
   * stands and a `query` recall reports `degraded: ['ranking']` — except when
   * the answer is empty, where there was no pool to rank and nothing was lost.
   */
  reranker?: ProducerRef;
  /**
   * Test/observability seam: handed every DETACHED background job this store
   * starts — today only the vector backfill a record or recall triggers — so a test can await
   * it instead of sleeping. Mirrors `@ax/preset-memory`'s `onObserverDetached`.
   * The promise never rejects. Production leaves it unset.
   */
  onBackgroundWork?: (work: Promise<void>) => void;
}

/**
 * Ceiling on how many rows ONE `memory:facts:reindex` call re-derives.
 *
 * Backfill exists because rows recorded before a provider (or before
 * TASK-434's tables) would otherwise be permanently invisible to the sparse
 * and dense channels. It is bounded because the vector half makes an outbound
 * call per chunk, and an unbounded sweep over a large tenant would sit inside
 * one hook call until the bus timed it out — leaving nothing committed. The
 * drain is re-runnable, so a big backlog clears over several calls.
 */
const BACKFILL_LIMIT = 200;

/** Texts per embed call during backfill — one bounded request, not one per row. */
const BACKFILL_EMBED_CHUNK = 32;

/**
 * Names the RECIPE that produced the vectors sitting in `vec0` — not just the
 * model, but how it was asked. `embeddingFingerprint` is `<model-or-hook-
 * sentinel>#<generation>`; bump this string whenever the recipe changes
 * WITHOUT the model id changing, so two incompatible vector spaces never sit
 * side by side under one fingerprint (see `reconcileEmbeddingFingerprint` in
 * `schema.ts`).
 *
 * TASK-590: the OpenRouter producer dropped the document/query `task` on
 * every embed call, so every fact ever stored was embedded as a QUERY, not a
 * document — model unchanged, recipe silently different. Bumping this
 * generation makes every pre-TASK-590 fingerprint (the bare model id) mismatch
 * once, which wipes `vec0` (`reconcileEmbeddingFingerprint`) and lets the
 * TASK-523 backfill (`triggerVectorBackfill` → `backfillMissingVectors`,
 * which only re-embeds rows with no vector; started by a healthy record and,
 * since TASK-598, by a healthy `query` recall) redo them as documents.
 */
export const EMBEDDING_RECIPE_GENERATION = 'tasks-v1';

/**
 * The embedding fingerprint for a configured embedder — see
 * `MemoryFactsSqliteConfig.embedder`. The pinned model when there is one,
 * otherwise a sentinel naming the hook (the best the store can say about
 * "whatever that producer defaults to"), suffixed with the recipe generation
 * — see {@link EMBEDDING_RECIPE_GENERATION}.
 */
function embeddingFingerprint(ref: ProducerRef): string {
  return `${ref.model ?? `hook-default:${ref.hook}`}#${EMBEDDING_RECIPE_GENERATION}`;
}

export function createMemoryFactsSqlitePlugin(config: MemoryFactsSqliteConfig): Plugin {
  let driver: BetterSqliteDb | undefined;
  // Set by `openDatabase`: whether THIS connection can use `VEC_TABLE`. The
  // dense channel's availability is a property of the host (is there a
  // prebuilt `sqlite-vec` binary for it?), not of any one call, so it is read
  // once at init and threaded everywhere instead of being re-derived — or,
  // as it was before, discovered by letting a write fail.
  let vectorExtensionLoaded = false;

  /**
   * Rewrite the file after rows were deleted, so no older copy of them stays.
   * Best effort: the rows are already gone, so a busy or full disk must not
   * report the delete as failed. The file stays unmarked, and the next delete
   * that removes something, or the next open, rewrites it. A short wait only,
   * because this call blocks the host.
   */
  function rewriteAfterDelete(ctx: AgentContext): void {
    const failed = rewriteFile(requireDriver(), REWRITE_BUSY_TIMEOUT_MS);
    if (failed !== undefined) {
      ctx.logger.warn('memory_facts_rewrite_failed', { reason: failed });
    }
  }

  /**
   * On a host without `sqlite-vec`, a file that has the vector table keeps the
   * erased rows' vectors, and nothing removes them later: say how many.
   */
  function warnIfVectorsKept(ctx: AgentContext, count: number): void {
    if (vectorExtensionLoaded) return;
    const table = requireDriver()
      .prepare(`SELECT 1 FROM sqlite_master WHERE name = ?`)
      .get(VEC_TABLE);
    if (table !== undefined) ctx.logger.warn('memory_facts_erase_vectors_kept', { count });
  }

  /**
   * The one legal way to reach the driver from a handler.
   *
   * `driver` is `undefined` before `init` and after `shutdown`, and a
   * better-sqlite3 handle can also be closed underneath us (`.open === false`)
   * — the previous `driver!.prepare(...)` turned both into a bare
   * `TypeError: Cannot read properties of undefined`, which carries no code,
   * no plugin name, and nothing to tell a caller apart from a genuine bug in
   * the handler. This is the same outage, said out loud.
   */
  function requireDriver(): BetterSqliteDb {
    if (driver === undefined || !driver.open) {
      throw new PluginError({
        code: 'store-unavailable',
        plugin: PLUGIN_NAME,
        message: 'the fact store is not open (plugin not initialised, or already shut down)',
      });
    }
    return driver;
  }

  /**
   * The `query` half of `memory:facts:recall` — three channels, RRF, an
   * optional rerank (design §2.3), ported from `dem-memory`'s `RecallEngine`.
   *
   * The interleaving of async producer calls and synchronous store regions is
   * the shape of the whole function, so it is worth naming: better-sqlite3 is
   * synchronous and nothing may be awaited inside a transaction, while both
   * producers are network calls. So it runs embed (async) → channels + fetch
   * (one store region) → rerank (async) → reorder (pure). The store region
   * fetches the rows for EVERY fused candidate rather than only the page that
   * will be returned, which is what lets the rerank reorder without a second
   * read — and a second read taken after an awaited rerank could see a
   * different store than the one the ranking was computed over.
   */
  async function fusionRecall(
    bus: HookBus,
    ctx: AgentContext,
    args: {
      agentKey: string;
      query: string;
      about?: string;
      ownerUserId?: string;
      audience?: 'shared';
      limit: number;
      poolSize: number;
      activeOnly: boolean;
    },
  ): Promise<RecallOutput> {
    // One scope object, every channel AND the hydration. The owner and
    // audience predicates go in HERE rather than being applied to the fused
    // result for the reason design §6.1 states as a rule: a channel
    // contributes at most `CHANNEL_LIMIT` candidates, so filtering after the
    // fact silently shrinks a scoped answer by however many of those slots
    // out-of-scope rows took — for a shared recall, by every slot a private
    // row took. Never post-filter a widened pool.
    const scope: ChannelScope = {
      agentKey: args.agentKey,
      activeOnly: args.activeOnly,
      limit: CHANNEL_LIMIT,
      ...(args.about !== undefined ? { about: args.about } : {}),
      ...(args.ownerUserId !== undefined ? { ownerUserId: args.ownerUserId } : {}),
      ...(args.audience !== undefined ? { audience: args.audience } : {}),
    };

    // No vec0 on this host means no dense channel whatever the embedder says,
    // so the call is not even attempted — an outbound request carrying memory
    // content whose answer has nowhere to go is pure cost and pure exposure.
    // Both roads lead to the same `'semantic'`.
    const queryVectors = vectorExtensionLoaded
      ? await embedTexts(bus, ctx, config.embedder, [args.query], 'query', EMBEDDING_DIMENSIONS)
      : undefined;
    const queryVector = queryVectors?.[0];

    const { fusedRows, pendingFlags, denseContributed } = inStore('memory:facts:recall', () => {
      const db = requireDriver();

      // The sanitizer returns null when nothing survives tokenizing; that is
      // "the sparse channel found nothing", not an error.
      const match = buildFtsMatchQuery(args.query);
      const sparse = match === null ? [] : sparseChannel(db, { ...scope, match });
      const dense = queryVector === undefined ? [] : denseChannel(db, scope, queryVector);
      const temporal = temporalChannel(db, scope);

      // Unweighted, k = 60, three channels — `dem-memory`'s constants exactly,
      // taken from the contract so postgres cannot drift (TASK-457). The graph
      // channel is ABSENT rather than an empty list: it was ablated at rung 0
      // and deleted upstream in #587, and passing `[]` for it would change
      // nothing while implying it might come back.
      const fused = reciprocalRankFusion([sparse, dense, temporal]);
      return {
        // The SAME scope object the channels ran with, so the hydration
        // cannot disagree with them about who is reading.
        fusedRows: rowsInRankOrder<FactRow>(
          db,
          args.agentKey,
          fused.map((c) => c.id),
          scope,
        ),
        pendingFlags: pendingStatus(db, args.agentKey).degraded,
        // A query vector is not the same thing as a dense contribution
        // (TASK-591). Right after a model change wipes every stored vector —
        // or while rows recorded without a provider await backfill — the embed
        // succeeds and the channel searches an index holding none of this
        // scope's rows, so it returns nothing and the answer is lexical. That
        // is `'semantic'`, measured on kind as a silent `degraded: []`.
        //
        // The test is on the channel's OUTPUT, so it also fires when this
        // scope's vectors are present but `denseChannel`'s fixed-k search over
        // the shared `vec0` table is crowded out by other tenants' neighbours
        // (see that function's comment). That is the same honest answer —
        // the dense channel did not contribute to THIS recall — just a rarer
        // cause than a wipe.
        //
        // The carve-out mirrors `'ranking'`'s: when the fused list is empty
        // there were no rows in scope for ANY channel to find (the temporal
        // channel admits every scope's recent rows regardless of the query),
        // so an empty dense answer lost nothing — a day-one empty store with a
        // healthy embedder must not read as degraded.
        denseContributed: queryVector !== undefined && (dense.length > 0 || fused.length === 0),
      };
    });

    // Rerank the head of the fused list and leave the tail in raw RRF order —
    // the reference implementation's behaviour, and the reason `poolSize`
    // wants raising alongside a raised `limit` rather than being left at its
    // default while a long answer runs off the end of the reranked pool.
    const pool = fusedRows.slice(0, args.poolSize);
    const scores = await rerankDocuments(
      bus,
      ctx,
      config.reranker,
      args.query,
      pool.map((row) => factStatementText(row.about, row.relation, row.value)),
    );
    const ranked =
      scores === undefined
        ? fusedRows
        : [
            ...pool
              .map((row, index) => ({ row, score: scores[index] ?? 0 }))
              // `id.localeCompare` on ties for the same reason RRF has it: a
              // reranker that returns equal scores must not leave the order to
              // whatever `sort` stability happens to hand us.
              .sort((a, b) => b.score - a.score || a.row.id.localeCompare(b.row.id))
              .map((entry) => entry.row),
            ...fusedRows.slice(args.poolSize),
          ];

    // ONE array, assembled in ONE place out of independent probes
    // (Invariant 4). APPENDED to the pending flags, never substituted for
    // them: a caller that already depends on `'pending'` must not lose it the
    // moment it starts passing a `query`.
    const degraded: DegradedFlag[] = [
      ...pendingFlags,
      ...semanticStatus(denseContributed),
      // `pool.length === 0` is NOT degraded ranking. With nothing to rank, a
      // healthy configured reranker is never called, `rerankDocuments` returns
      // `undefined` at its empty-`documents` guard, and a naive
      // `scores !== undefined` would report the reranker as degraded on every
      // empty answer — which is every recall on a day-one empty store (design
      // §5's first walk step). A flag that fires when nothing is wrong is the
      // opposite of §4.4's "degraded mode is a signal".
      ...rankingStatus(pool.length === 0 || scores !== undefined),
    ];
    // TASK-598: the query embed answered, so the producer works — the same
    // proof a healthy record gives. Start (or skip, if already complete or
    // running) this agent's detached vector backfill, so an agent that only
    // reads after a fingerprint wipe recovers without waiting for a write.
    // Last, after the rerank, and never awaited: this recall's answer is
    // already built and does not wait on it.
    if (queryVector !== undefined) {
      triggerVectorBackfill(bus, ctx, args.agentKey, 'memory:facts:recall');
    }
    return { statements: ranked.slice(0, args.limit).map(rowToFactRecord), degraded };
  }

  /**
   * Re-derive the sparse (and, when an embedder is configured, dense) index
   * rows for facts that have none — `memory:facts:reindex`'s other half.
   *
   * It is `reindex`'s job rather than a new hook because that hook already
   * promises to rebuild derived indexes, and because there are exactly two
   * ways a fact ends up unindexed and both are ordinary: it was recorded
   * before TASK-434 added the tables, or it was recorded while no embedder
   * was configured (or answering). Without this those rows are permanently
   * invisible to the two channels that rank by relevance — present in the
   * store, unreachable by search.
   *
   * NOT the only road back for vectors: nothing in production calls
   * `reindex`, so the dense half also runs detached after a healthy record or `query` recall
   * (`triggerVectorBackfill`, TASK-523/TASK-598). The sparse half has no such trigger
   * — FTS rows are written with every record, so only a pre-TASK-434 store
   * lacks them.
   *
   * Bounded at {@link BACKFILL_LIMIT} rows per call and re-runnable; see that
   * constant for why an unbounded sweep would be worse than a partial one.
   * Everything here is tenant-scoped like every other read in this plugin.
   */
  async function backfillDerivedIndexes(
    bus: HookBus,
    ctx: AgentContext,
    agentKey: string,
  ): Promise<void> {
    const missingFts = inStore('memory:facts:reindex', () => {
      const db = requireDriver();
      // One scan of each side and a set difference, rather than a correlated
      // `NOT EXISTS` per row: an FTS5 table has no index on `id` (it is
      // UNINDEXED — a join key, never a search term), so the per-row form is
      // a full scan of the shadow table for every fact in the tenant.
      const indexed = new Set(
        (db.prepare(`SELECT id FROM ${FTS_TABLE}`).all() as Array<{ id: string }>).map(
          (r) => r.id,
        ),
      );
      return (
        db
          .prepare(`SELECT id, about, relation, value FROM ${TABLE} WHERE agent_key = ?`)
          .all(agentKey) as Array<{
          id: string;
          about: string;
          relation: string;
          value: string;
        }>
      )
        .filter((row) => !indexed.has(row.id))
        .slice(0, BACKFILL_LIMIT);
    });

    if (missingFts.length > 0) {
      inStore('memory:facts:reindex', () => {
        const db = requireDriver();
        const writeAll = db.transaction(() => {
          for (const row of missingFts) indexFactRow(db, row, { vectorExtensionLoaded });
        });
        writeAll();
      });
    }

    await backfillMissingVectors(bus, ctx, agentKey, 'memory:facts:reindex');
  }

  /**
   * Agents whose every fact is KNOWN to have a vector, as of the last check in
   * this process. Purely a cost cut for the backfill trigger: without it
   * every successful record or `query` recall would run the missing-vector
   * probe, which is a point lookup into `vec0` per tenant row — measured
   * ~40ms at 5k rows, synchronous, on the event loop. Starts empty on every
   * boot, so the first successful record or `query` recall per agent per
   * process always checks — which is also
   * what picks up rows an earlier process stored without vectors, and the
   * whole table after a fingerprint wipe.
   *
   * Only ever ADDED to in the same synchronous block as a probe that found
   * nothing missing, and REMOVED whenever a record commits rows without
   * vectors — so it can never claim "clean" across a write it did not see.
   */
  const vectorsCompleteFor = new Set<string>();

  /** Agents with a detached backfill running right now — the single-flight guard. */
  const backfillInFlight = new Set<string>();

  /**
   * Re-embed up to {@link BACKFILL_LIMIT} of this agent's facts that have no
   * vector — the dense half of the backfill, shared by `memory:facts:reindex`
   * (awaited) and the post-record/post-recall trigger (detached; TASK-523 decision 5, TASK-598).
   *
   * The probe is a `NOT EXISTS ... LIMIT` against `vec0`'s `id` primary key,
   * which sqlite-vec answers as a point lookup (EXPLAIN: `SCAN v VIRTUAL
   * TABLE INDEX 1:2!`), so it touches this tenant's rows only and stops at the
   * cap — unlike building a Set of every vector id in the store.
   */
  async function backfillMissingVectors(
    bus: HookBus,
    ctx: AgentContext,
    agentKey: string,
    hookName: string,
  ): Promise<void> {
    if (config.embedder === undefined || !vectorExtensionLoaded) return;

    const missingVectors = inStore(hookName, () => {
      const db = requireDriver();
      const rows = db
        .prepare(
          `SELECT t.id, t.about, t.relation, t.value FROM ${TABLE} t
            WHERE t.agent_key = ?
              AND NOT EXISTS (SELECT 1 FROM ${VEC_TABLE} v WHERE v.id = t.id)
            LIMIT ?`,
        )
        .all(agentKey, BACKFILL_LIMIT) as Array<{
        id: string;
        about: string;
        relation: string;
        value: string;
      }>;
      // Same synchronous block as the probe — see `vectorsCompleteFor`.
      if (rows.length === 0) vectorsCompleteFor.add(agentKey);
      return rows;
    });

    for (let start = 0; start < missingVectors.length; start += BACKFILL_EMBED_CHUNK) {
      const chunk = missingVectors.slice(start, start + BACKFILL_EMBED_CHUNK);
      const vectors = await embedTexts(
        bus,
        ctx,
        config.embedder,
        chunk.map((row) => factStatementText(row.about, row.relation, row.value)),
        'document',
        EMBEDDING_DIMENSIONS,
      );
      // The producer did not answer. Stop rather than hammering it for every
      // remaining chunk: the backlog is still there and the next successful
      // record (or `reindex` call) picks it up, which is the same degradation
      // as never having had a provider at all.
      if (vectors === undefined) return;
      inStore(hookName, () => {
        const db = requireDriver();
        // Re-checked inside the write: the embed was awaited, and a
        // `memory:facts:clear` that landed meanwhile deleted the base row.
        // Indexing it anyway would put the tenant's statement text back into
        // the FTS shadow after they asked us to forget it.
        const stillThere = db.prepare(`SELECT 1 FROM ${TABLE} WHERE id = ? AND agent_key = ?`);
        const writeAll = db.transaction(() => {
          chunk.forEach((row, index) => {
            const vector = vectors[index];
            if (vector === undefined) return;
            if (stillThere.get(row.id, agentKey) === undefined) return;
            indexFactRow(db, row, { vector, vectorExtensionLoaded });
          });
        });
        writeAll();
      });
    }
  }

  /**
   * The re-embed trigger (TASK-523 decision 5, widened by TASK-598). Nothing
   * in production calls `memory:facts:reindex`, so without this, vectors wiped
   * by a model or recipe change — or never written because the producer was
   * down at record time — would never come back.
   *
   * Two callers, one gate: a `memory:facts:record` whose embed SUCCEEDED and
   * whose transaction committed, and a `query` recall whose query embed
   * SUCCEEDED. Either success is the proof the producer and its credential
   * work right now, so the backfill is not a speculative outbound call. The
   * recall caller is what reaches an agent that only reads: before TASK-598,
   * an agent that never recorded again after a fingerprint wipe answered
   * `degraded: ['semantic']` for as long as the process lived.
   *
   * DETACHED — neither caller's latency grows by a backfill's worth of embed
   * calls — and SINGLE-FLIGHT per agent: a second trigger while one runs is a
   * no-op, since the running one is already working through the same backlog
   * (and a duplicate would pay twice for the same vectors). The bound per run
   * is `backfillMissingVectors`'s; a backlog past it drains over later
   * triggers. Once a probe finds nothing missing, the agent is known complete
   * (`vectorsCompleteFor`) and every later trigger returns before touching
   * the store, so a healthy agent's recall pays two Set lookups.
   *
   * Deferred one macrotask (`setImmediate`) before its first store read, so
   * even the missing-vector PROBE — synchronous, and on a complete agent a
   * walk over all of its rows — runs after the triggering call has returned
   * rather than inside it (TASK-520 measured recall's store work as
   * synchronous and linear in rows; this must not add to it).
   *
   * It runs under the triggering call's ctx, exactly as `reindex`'s backfill
   * does — agent-scoped, and the producer sees the same caller identity.
   */
  function triggerVectorBackfill(
    bus: HookBus,
    ctx: AgentContext,
    agentKey: string,
    hookName: 'memory:facts:record' | 'memory:facts:recall',
  ): void {
    if (vectorsCompleteFor.has(agentKey) || backfillInFlight.has(agentKey)) return;
    backfillInFlight.add(agentKey);
    const work = new Promise<void>((resolve) => {
      setImmediate(resolve);
    })
      .then(() => backfillMissingVectors(bus, ctx, agentKey, hookName))
      // Swallowed, all of it, because nobody is awaiting this promise: a
      // rejection here is an unhandled rejection, which can take the process
      // down. The realistic one is `shutdown()` closing the driver while an
      // embed is in flight (or before the deferred probe ran) —
      // `requireDriver` then says `store-unavailable`, and there is nothing
      // to do about that but stop; the rows are still missing their vectors
      // and the next process's first trigger retries.
      // Anything else is the same backlog, left for the next trigger.
      .catch(() => {})
      .finally(() => {
        backfillInFlight.delete(agentKey);
      });
    config.onBackgroundWork?.(work);
  }

  // Declared only when CONFIGURED, the same shape `@ax/llm-anthropic` uses for
  // `credentials:get`: a deployment that never sets `embedder` has no business
  // advertising a dependency on a hook it will never call, and a deployment
  // that does gets the gap documented at the manifest level rather than buried
  // in a comment. `bootstrap.ts`'s `verifyCalls` deliberately skips
  // `optionalCalls`, so an absent producer is non-fatal at boot — which is
  // also what keeps this plugin out of the preset canaries' `PLUGINS_TO_DROP`.
  const optionalCalls = [
    ...(config.embedder !== undefined
      ? [
          {
            hook: config.embedder.hook,
            degradation:
              "the dense (semantic) recall channel does not run: `memory:facts:recall` answers a `query` from the lexical and recency channels alone and reports degraded: ['semantic']; newly recorded facts store no vector, and they are backfilled after the first record or `query` recall whose embed succeeds (or by `memory:facts:reindex`)",
          },
        ]
      : []),
    ...(config.reranker !== undefined
      ? [
          {
            hook: config.reranker.hook,
            degradation:
              "the rerank step does not run: `memory:facts:recall` returns candidates in fused-rank order instead of reranked order and reports degraded: ['ranking']",
          },
        ]
      : []),
  ];

  return {
    manifest: {
      name: PLUGIN_NAME,
      version: '0.0.0',
      registers: [
        'memory:facts:record',
        'memory:facts:recall',
        'memory:facts:scan',
        'memory:facts:supersede',
        'memory:facts:reinstate',
        'memory:facts:revert',
        'memory:facts:erase',
        'memory:facts:clear',
        'memory:facts:reindex',
      ],
      calls: [],
      ...(optionalCalls.length > 0 ? { optionalCalls } : {}),
      subscribes: ['agents:deleted'],
    },

    init({ bus }) {
      const opened = openDatabase(config.databasePath);
      driver = opened.driver;
      vectorExtensionLoaded = opened.vectorExtensionLoaded;
      if (opened.cleanupFailed !== undefined) {
        makeAgentContext({
          sessionId: 'init',
          agentId: PLUGIN_NAME,
          userId: 'system',
        }).logger.warn('memory_facts_old_deletes_not_cleaned', { reason: opened.cleanupFailed });
      }

      // TASK-523 decision 4: one embedding model per `vec0` table. Skipped
      // entirely — nothing read, nothing written — in two cases:
      //  - no embedder configured: this deployment writes no vectors, so it
      //    has no model to compare against, and wiping another deployment's
      //    vectors on its behalf would be destroying data it never used;
      //  - no extension on this connection: deleting from `vec0` needs the
      //    module ("no such module: vec0"), and nothing here reads or writes
      //    the vectors anyway. The next open WITH the extension reconciles.
      if (vectorExtensionLoaded && config.embedder !== undefined) {
        reconcileEmbeddingFingerprint(opened.driver, embeddingFingerprint(config.embedder));
      }

      // Every handler derives the per-agent scope key from the calling ctx
      // so the single shared sqlite db is partitioned by agentId alone
      // (the TASK-257 partition, first used by the now-deleted
      // @ax/memory-strata-index-sqlite). The
      // hook I/O payloads stay unchanged — the key is ambient (from ctx),
      // never a wire field.
      bus.registerService<RecordInput, RecordOutput>(
        'memory:facts:record',
        PLUGIN_NAME,
        async (ctx, input) => {
          // Validation FIRST, outside the store region: a malformed payload is
          // the caller's bug and must keep saying `invalid-payload` even when
          // the store is also down. It is also what makes the batch
          // all-or-nothing cheap — every statement is known-good before a
          // single row is written, so the only way to fail partway is a store
          // failure, which the transaction below rolls back.
          const { statements, batchKey } = validateRecordInput(input);
          const agentKey = agentScopeKey(ctx);
          // ONE timestamp for the whole batch, which is why `batch_seq` has to
          // exist: `transaction_time` cannot order rows that all share it.
          const now = new Date().toISOString();

          // Embed BEFORE the store region, because better-sqlite3's
          // transactions are synchronous and nothing may be awaited inside
          // one. The engine owns the `vec0` table, so it owns DOCUMENT
          // embedding too (task `document`, as against `recall`'s `query`) —
          // a different use of the same seam from §3.3's slot normalizer,
          // which stays in `@ax/memory`.
          //
          // `undefined` here is the ordinary no-provider case, not a failure:
          // the rows are stored without vectors, and the first later record
          // whose embed succeeds backfills them (`triggerVectorBackfill`
          // below; `reindex` does too). One honest cost: an idempotent REPLAY of a
          // batch pays for an embed call whose result the dedup path then
          // discards. Avoiding it would mean reading the dedup row outside the
          // transaction, which is exactly the check-then-write race that
          // transaction was moved inward to close.
          const vectors = vectorExtensionLoaded
            ? await embedTexts(
                bus,
                ctx,
                config.embedder,
                statements.map((s) => factStatementText(s.about, s.relation, s.value)),
                'document',
                EMBEDDING_DIMENSIONS,
              )
            : undefined;

          const records = inStore('memory:facts:record', () => {
            const db = requireDriver();

            // The WHOLE batch settles in ONE transaction (design §3.5).
            // Previously each statement got its own, so a batch that died on
            // statement 3 left 1 and 2 committed — and a retry under the same
            // `batchKey` would then see "already recorded" and return a
            // permanently half-written batch. Atomicity is what makes the
            // idempotency key safe, not a separate nicety.
            //
            // `insertWithSlotClosure` opens its own transaction inside this
            // one; better-sqlite3 renders a nested transaction function as a
            // SAVEPOINT, so the outer BEGIN/COMMIT still bounds the batch.
            const settleBatch = db.transaction((): RecordedStatement[] => {
              // The dedup read lives INSIDE the transaction so the
              // check-then-write is not a race: two concurrent replays of the
              // same key cannot both decide the batch is new.
              //
              // "Rows exist for this key" IS the have-we-seen-it test. An
              // empty `statements` array therefore leaves no trace and stays
              // re-runnable forever — correct, because it stored nothing, so
              // there is nothing to be idempotent about.
              if (batchKey !== undefined) {
                const existing = rebuildBatch(db, agentKey, batchKey);
                if (existing.length > 0) return existing;
              }

              return statements.map((statement, index) => {
                const id = randomUUID();
                const closure = insertWithSlotClosure(db, agentKey, {
                  id,
                  about: statement.about,
                  relation: statement.relation,
                  value: statement.value,
                  when: statement.when,
                  provenance: statement.provenance ?? 'extracted',
                  transactionTime: now,
                  batchSeq: index,
                  ...(batchKey !== undefined ? { batchKey } : {}),
                  ...(statement.slot !== undefined ? { slot: statement.slot } : {}),
                  ...(statement.ownerUserId !== undefined
                    ? { ownerUserId: statement.ownerUserId }
                    : {}),
                  ...(statement.conversationId !== undefined
                    ? { conversationId: statement.conversationId }
                    : {}),
                  ...(statement.sourceTurnId !== undefined
                    ? { sourceTurnId: statement.sourceTurnId }
                    : {}),
                  ...(statement.sourceRole !== undefined ? { sourceRole: statement.sourceRole } : {}),
                  ...(statement.audience !== undefined ? { audience: statement.audience } : {}),
                  ...(statement.kind !== undefined ? { kind: statement.kind } : {}),
                });

                // Derived indexes are written INSIDE the batch transaction, so
                // a fact and its searchability commit or roll back together —
                // design §1's "record is atomic across relational + FTS +
                // vector". A row that existed but could not be found would be
                // the worst of both.
                indexFactRow(
                  db,
                  {
                    id,
                    about: statement.about,
                    relation: statement.relation,
                    value: statement.value,
                  },
                  {
                    vectorExtensionLoaded,
                    ...(vectors?.[index] !== undefined ? { vector: vectors[index] } : {}),
                  },
                );

                return {
                  id,
                  about: statement.about,
                  relation: statement.relation,
                  value: statement.value,
                  when: statement.when,
                  provenance: statement.provenance ?? 'extracted',
                  closes: closure.closed,
                  ...(closure.selfClosedAt !== null ? { until: closure.selfClosedAt } : {}),
                  ...(closure.selfClosedBy !== null ? { closedBy: closure.selfClosedBy } : {}),
                  ...(statement.kind !== undefined ? { kind: statement.kind } : {}),
                  ...(statement.sourceTurnId !== undefined
                    ? { sourceTurnId: statement.sourceTurnId }
                    : {}),
                  ...(statement.sourceRole !== undefined ? { sourceRole: statement.sourceRole } : {}),
                  ...(statement.audience !== undefined ? { audience: statement.audience } : {}),
                };
              });
            });

            return settleBatch();
          });

          // Committed. Now the vector backlog (TASK-523 decision 5), and only
          // with an embed that ANSWERED for a non-empty batch — `embedTexts`
          // returns `[]` for zero texts without calling anyone, which proves
          // nothing about the producer. A batch that stored rows WITHOUT
          // vectors (producer down) instead marks the agent as having a
          // backlog, so the next healthy record or `query` recall goes looking for it.
          if (vectorExtensionLoaded && config.embedder !== undefined && statements.length > 0) {
            if (vectors !== undefined) {
              triggerVectorBackfill(bus, ctx, agentKey, 'memory:facts:record');
            } else {
              vectorsCompleteFor.delete(agentKey);
            }
          }

          return { records };
        },
      );

      bus.registerService<RecallInput, RecallOutput>(
        'memory:facts:recall',
        PLUGIN_NAME,
        async (ctx, input) => {
          // Validation before the store region — see `record`.
          const {
            about,
            query,
            ownerUserId,
            audience,
            slots,
            conversationId,
            limit,
            poolSize,
            activeOnly,
          } = validateRecallInput(input);
          const agentKey = agentScopeKey(ctx);

          if (query !== undefined) {
            return fusionRecall(bus, ctx, {
              agentKey,
              query,
              limit,
              poolSize,
              activeOnly,
              ...(about !== undefined ? { about } : {}),
              ...(ownerUserId !== undefined ? { ownerUserId } : {}),
              ...(audience !== undefined ? { audience } : {}),
            });
          }

          // `activeOnly` (§4.2 `history`) gates the validity predicate:
          // omitted/`true` keeps the TASK-421 behavior of only currently-
          // active rows; `false` drops the predicate entirely, so active AND
          // closed rows both come back. This is the LISTING path — no `query`,
          // therefore no channels, therefore nothing that could degrade beyond
          // `'pending'`. Raising `'semantic'`/`'ranking'` here would be noise:
          // no dense channel was skipped, because none was asked for.
          //
          // Recall is the handler where swallowing a store failure would be
          // most tempting and most harmful: "no facts" and "could not read the
          // facts" render identically to the model, and one of them is a lie.
          // `degraded` is read from the SAME store region for the same
          // reason — a failed pending count must surface as `store-
          // unavailable`, not silently report a clean tenant.
          const { rows, degraded } = inStore('memory:facts:recall', () => {
            const db = requireDriver();

            const conditions = ['agent_key = ?'];
            const params: unknown[] = [agentKey];
            if (about !== undefined) {
              conditions.push('about = ?');
              params.push(about);
            }
            // Owner scope, in the WHERE and not in a `.filter()` on the rows.
            // The `LIMIT` below is the whole argument: cut the page first and
            // filter after, and an owner whose rows are older than another
            // owner's gets a short answer — or an empty one — while their rows
            // sit there active and perfectly visible. Design §6.1, "Never
            // post-filter a widened pool". Strict `=`, so an unstamped row
            // (`owner_user_id IS NULL`) does not match a scoped read: unowned
            // is not provably yours, and fail-closed is the only direction a
            // scope may be wrong in (Invariant 5).
            if (ownerUserId !== undefined) {
              conditions.push('owner_user_id = ?');
              params.push(ownerUserId);
            }
            // Audience scope (TASK-1091), in the WHERE for the owner scope's
            // exact reason: `LIMIT` has to count rows a shared reply may see,
            // not a page of newer private rows cut before the filter ran.
            // Strict `=`, so an unstamped row (`audience IS NULL`, which is
            // every row older than the column) never answers a shared read.
            if (audience !== undefined) {
              conditions.push('audience = ?');
              params.push(audience);
            }
            // Slot filter in the WHERE, for the same reason the owner scope
            // is: a profile is ≤ ~10 rows out of a tenant that may hold
            // thousands of slot-less ones, so cutting the page first and
            // filtering after would answer an empty profile to a person whose
            // slot rows are simply older. `validateSlotsFilter` has already
            // proved this is a non-empty array of non-empty strings, so the
            // placeholder list can never be empty (`IN ()` is a syntax error).
            if (slots !== undefined) {
              conditions.push(`slot IN (${slots.map(() => '?').join(', ')})`);
              params.push(...slots);
            }
            // Conversation filter, in the WHERE for the identical reason the
            // owner scope and slot filter are: `LIMIT` below has to count
            // rows FROM this conversation, not a widened pool cut before the
            // filter is applied. Strict `=`, so a row with no
            // `conversation_id` never matches a scoped read.
            if (conversationId !== undefined) {
              conditions.push('conversation_id = ?');
              params.push(conversationId);
            }
            if (activeOnly) {
              conditions.push('valid_end = ?');
              params.push(INFINITY_SENTINEL);
            }
            params.push(limit);

            // `, id DESC` is a tiebreak the postgres twin needed and this one
            // gets for parity (Invariant 4 — two backends behind one contract
            // must not differ in ways the contract cannot see). SQLite has no
            // documented promise about row order for rows tied on
            // `valid_start` either; it is only STABLE by rowid in practice,
            // which is an implementation detail, not a guarantee. Under a
            // `LIMIT` a nondeterministic order is a nondeterministic result
            // SET, not merely a nondeterministic order, so this closes the
            // same gap postgres's `.orderBy('id', 'desc')` does — no contract
            // case can observe it (see the sibling comment there).
            const rows = db
              .prepare(
                `SELECT * FROM ${TABLE}
                WHERE ${conditions.join(' AND ')}
                ORDER BY valid_start DESC, id DESC LIMIT ?`,
              )
              .all(...params) as FactRow[];

            return { rows, degraded: pendingStatus(db, agentKey).degraded };
          });

          return { statements: rows.map(rowToFactRecord), degraded };
        },
      );

      bus.registerService<FactScanInput, FactScanOutput>(
        'memory:facts:scan',
        PLUGIN_NAME,
        async (ctx, input) => {
          const { ownerUserId, after, limit, retracted } = validateScanInput(input);
          const agentKey = agentScopeKey(ctx);

          const rows = inStore('memory:facts:scan', () => {
            const db = requireDriver();
            const conditions = ['agent_key = ?'];
            const params: unknown[] = [agentKey];
            if (ownerUserId !== undefined) {
              conditions.push('owner_user_id = ?');
              params.push(ownerUserId);
            }
            // The sentinel is spliced, not bound: SQLite only uses the partial
            // index `idx_facts_retracted` when it can see the same predicate.
            if (retracted === true) conditions.push(RETRACTED_PREDICATE);
            if (after !== undefined) {
              conditions.push('id > ?');
              params.push(after);
            }
            params.push(limit + 1);
            return db
              .prepare(
                `SELECT * FROM ${TABLE}
                WHERE ${conditions.join(' AND ')}
                ORDER BY id ASC LIMIT ?`,
              )
              .all(...params) as FactRow[];
          });

          const page = rows.slice(0, limit);
          return {
            statements: page.map((row) => ({
              ...rowToFactRecord(row),
              recordedAt: row.transaction_time,
              ...(row.owner_user_id !== null ? { ownerUserId: row.owner_user_id } : {}),
            })),
            ...(rows.length > limit ? { nextAfter: page[page.length - 1]!.id } : {}),
          };
        },
      );

      bus.registerService<SupersedeInput, SupersedeOutput>(
        'memory:facts:supersede',
        PLUGIN_NAME,
        async (ctx, input) => {
          // Validation before the store region — see `record`.
          if (!Array.isArray(input.ids)) {
            throw new PluginError({
              code: 'invalid-payload',
              plugin: PLUGIN_NAME,
              message: 'ids must be an array',
            });
          }
          // Same rule and same reason as `recall`'s: `''` is storable, so
          // treating it as absent would turn "close only MY rows" into "close
          // any row in the tenant" — a scope failing OPEN, on the one hook
          // that destroys state.
          if (input.ownerUserId !== undefined && !isNonEmptyString(input.ownerUserId)) {
            throw new PluginError({
              code: 'invalid-payload',
              plugin: PLUGIN_NAME,
              message: 'ownerUserId must be a non-empty string when set',
            });
          }
          // A boolean or nothing. A truthy string must not quietly label a
          // row "never right", and `null` is not a spelling of "absent".
          if (input.neverTrue !== undefined && typeof input.neverTrue !== 'boolean') {
            throw new PluginError({
              code: 'invalid-payload',
              plugin: PLUGIN_NAME,
              message: 'neverTrue must be a boolean when set',
            });
          }
          // `by` names a row, so `''` names nothing — and `null` is not a
          // spelling of "absent" either (TASK-632).
          if (input.by !== undefined && !isNonEmptyString(input.by)) {
            throw new PluginError({
              code: 'invalid-payload',
              plugin: PLUGIN_NAME,
              message: 'by must be a non-empty string when set',
            });
          }
          // A replaced row held and then changed; a never-true row never held.
          // One call cannot make both claims.
          if (input.by !== undefined && input.neverTrue === true) {
            throw new PluginError({
              code: 'invalid-payload',
              plugin: PLUGIN_NAME,
              message: 'by cannot be combined with neverTrue: true',
            });
          }
          const agentKey = agentScopeKey(ctx);
          const by = input.by;
          if (by !== undefined) {
            // Close-X-by-Y: a replacement, not a retraction — see `replaceIds`.
            // Same reason for the store region as the retraction below.
            return inStore('memory:facts:supersede', () =>
              replaceIds(requireDriver(), agentKey, input.ids, by, input.ownerUserId),
            );
          }
          const at = new Date().toISOString();
          // A supersede that silently did nothing is indistinguishable from
          // one whose ids were all foreign — `closed: []` is a legitimate
          // answer here, so a store failure MUST be an error instead. Same
          // for `resettled: []`, which is the ordinary answer whenever the
          // retracted rows had closed nothing.
          //
          // `supersedeIds` owns the transaction that spans the retraction AND
          // the re-settle of the chains it invalidated (TASK-448), so this
          // handler hands its result straight out: `SupersedeResult` and
          // `SupersedeOutput` are the same two fields, one in engine terms and
          // one in the hook's.
          return inStore('memory:facts:supersede', () =>
            supersedeIds(
              requireDriver(),
              agentKey,
              input.ids,
              at,
              input.ownerUserId,
              input.neverTrue === true,
            ),
          );
        },
      );

      bus.registerService<ReinstateInput, ReinstateOutput>(
        'memory:facts:reinstate',
        PLUGIN_NAME,
        async (ctx, input) => {
          // Validation before the store region, and the same two rules as
          // `supersede`: an `ownerUserId` of `''` must not read as "no owner
          // check", or an owner-scoped undo would fail OPEN across the tenant.
          if (!Array.isArray(input.ids)) {
            throw new PluginError({
              code: 'invalid-payload',
              plugin: PLUGIN_NAME,
              message: 'ids must be an array',
            });
          }
          if (input.ownerUserId !== undefined && !isNonEmptyString(input.ownerUserId)) {
            throw new PluginError({
              code: 'invalid-payload',
              plugin: PLUGIN_NAME,
              message: 'ownerUserId must be a non-empty string when set',
            });
          }
          const agentKey = agentScopeKey(ctx);
          // `reinstated: []` is a legitimate answer, so a store failure must
          // be an error rather than an empty list — same as `supersede`.
          return inStore('memory:facts:reinstate', () =>
            reinstateIds(requireDriver(), agentKey, input.ids, input.ownerUserId),
          );
        },
      );

      bus.registerService<RevertInput, RevertOutput>(
        'memory:facts:revert',
        PLUGIN_NAME,
        async (ctx, input) => {
          // Validation before the store region. Every id names a row, so `''`
          // names nothing; and an `ownerUserId` of `''` must not read as "no
          // owner check", or an owner-scoped undo would fail OPEN.
          if (!isNonEmptyString(input?.id)) {
            throw new PluginError({
              code: 'invalid-payload',
              plugin: PLUGIN_NAME,
              message: 'id must be a non-empty string',
            });
          }
          const restore: unknown = input.restore;
          if (!Array.isArray(restore) || restore.length === 0 || !restore.every(isNonEmptyString)) {
            throw new PluginError({
              code: 'invalid-payload',
              plugin: PLUGIN_NAME,
              message: 'restore must be a non-empty array of non-empty strings',
            });
          }
          if (input.ownerUserId !== undefined && !isNonEmptyString(input.ownerUserId)) {
            throw new PluginError({
              code: 'invalid-payload',
              plugin: PLUGIN_NAME,
              message: 'ownerUserId must be a non-empty string when set',
            });
          }
          const agentKey = agentScopeKey(ctx);
          const at = new Date().toISOString();
          // `reverted: []` is a legitimate answer, so a store failure must be
          // an error rather than an empty list — same as `supersede`.
          return inStore('memory:facts:revert', () =>
            revertIds(requireDriver(), agentKey, input.id, restore, at, input.ownerUserId),
          );
        },
      );

      bus.registerService<EraseInput, EraseOutput>(
        'memory:facts:erase',
        PLUGIN_NAME,
        async (ctx, input) => {
          // Validation before the store region — see `record`.
          const ids: unknown = input?.ids;
          if (!Array.isArray(ids) || !ids.every(isNonEmptyString)) {
            throw new PluginError({
              code: 'invalid-payload',
              plugin: PLUGIN_NAME,
              message: 'ids must be an array of non-empty strings',
            });
          }
          if (ids.length === 0) return { erased: [] };
          const agentKey = agentScopeKey(ctx);
          const erased = inStore('memory:facts:erase', () =>
            eraseFactsById(requireDriver(), agentKey, ids, vectorExtensionLoaded),
          );
          if (erased.length > 0) {
            warnIfVectorsKept(ctx, erased.length);
            rewriteAfterDelete(ctx);
          }
          return { erased };
        },
      );

      bus.registerService<ClearInput, void>(
        'memory:facts:clear',
        PLUGIN_NAME,
        async (ctx, _input) => {
          const agentKey = agentScopeKey(ctx);
          // `clear` returns void, so a swallowed failure would report success
          // for a tenant whose data is still there — the worst possible lie
          // for a "forget this" operation.
          const deleted = inStore('memory:facts:clear', () =>
            // The derived FTS5/vec0 rows go too, in the same transaction — see
            // `deleteFactsForKey` for why that is a retention question rather
            // than a ranking one.
            deleteFactsForKey(requireDriver(), agentKey, vectorExtensionLoaded),
          );
          if (deleted > 0) rewriteAfterDelete(ctx);
        },
      );

      // TASK-718 — a deleted agent's memory goes with it. `@ax/agents` fires
      // this AFTER the agent row is gone; the payload is `{ agentId, ownerId,
      // ownerType }` and only `agentId` is used here.
      //
      // The key comes from the EVENT's `agentId`, never from `ctx`: the ctx on
      // a `fire` belongs to whoever issued the delete (an admin, or another
      // agent's session), and keying off it would purge the wrong partition.
      //
      // Never throws (`fire` would isolate a throw, but only as a generic
      // subscriber failure). A purge that fails leaves the rows in place, which
      // is exactly what the error line says, so an operator can re-run it.
      bus.subscribe<unknown>('agents:deleted', PLUGIN_NAME, async (ctx, payload) => {
        const agentId = (payload as { agentId?: unknown } | null | undefined)?.agentId;
        if (!isNonEmptyString(agentId)) {
          ctx.logger.warn('memory_facts_purge_for_deleted_agent_skipped', {
            reason: 'agents:deleted payload has no non-empty string agentId',
          });
          return undefined;
        }
        try {
          const purged = purgeFactsForAgentId(requireDriver(), agentId, vectorExtensionLoaded);
          ctx.logger.info('memory_facts_purged_for_deleted_agent', { agentId, purged });
          if (purged > 0) rewriteAfterDelete(ctx);
        } catch (err) {
          ctx.logger.error('memory_facts_purge_for_deleted_agent_failed', { agentId, ...faultLogFields(err) });
        }
        return undefined;
      });

      bus.registerService<ReindexInput, ReindexOutput>(
        'memory:facts:reindex',
        PLUGIN_NAME,
        async (ctx, input) => {
          // Validation before the store region — see `record`.
          const slots = validateReindexInput(input);
          const agentKey = agentScopeKey(ctx);

          const drained = inStore('memory:facts:reindex', () => {
            const db = requireDriver();

            // ONE transaction for the whole drain. Writing a resolved slot and
            // re-settling the chain that row just joined are halves of the
            // same operation: a crash between them would leave a real-slot row
            // sitting in a chain that had never been re-derived, which reads
            // as two simultaneously-active values for one slot — the exact
            // corruption pending exists to avoid. It is also what makes the
            // reported `resolved`/`resettled`/`pending` numbers describe one
            // consistent snapshot rather than three moments.
            const drain = db.transaction((): ReindexOutput => {
              // Tenant-scoped AND still-pending, in one predicate: a foreign
              // id, a missing id, and an already-resolved id are all just "no
              // row", and all three are silently ignored — the same forgiving
              // shape `supersede` has, because the caller is draining a list
              // it built earlier and a racing second drain is normal.
              const findPending = db.prepare(
                `SELECT about FROM ${TABLE} WHERE id = ? AND agent_key = ? AND slot = ?`,
              );
              const resolveSlot = db.prepare(
                `UPDATE ${TABLE} SET slot = ? WHERE id = ? AND agent_key = ? AND slot = ?`,
              );

              let resolved = 0;
              // Deduped by `(about, slot)`: two rows resolved into the same
              // chain re-derive it once, not twice. A Map keyed structurally
              // (`JSON.stringify([about, slot])`), not by joining the two
              // fields with a delimiter: printable delimiters remain valid
              // in both fields. `about = "x|y", slot = "z"` and `about = "x",
              // slot = "y|z"` produce the same pipe-joined string but different
              // JSON arrays (same reasoning as `supersedeIds` in `closure.ts`).
              const groups = new Map<string, SlotGroup>();

              for (const entry of slots) {
                const row = findPending.get(entry.id, agentKey, PENDING_SLOT) as
                  | { about: string }
                  | undefined;
                if (row === undefined) continue;
                // A repeated id in one call therefore resolves ONCE: the
                // second occurrence no longer finds a pending row. First
                // entry wins, deterministically.
                const { changes } = resolveSlot.run(entry.slot, entry.id, agentKey, PENDING_SLOT);
                if (changes === 0) continue;
                resolved += changes;
                // `slot: null` is "no slot after all" — the row is inert
                // forever, joins no chain, and so touches nothing to re-settle.
                if (entry.slot !== null) {
                  groups.set(JSON.stringify([row.about, entry.slot]), {
                    about: row.about,
                    slot: entry.slot,
                  });
                }
              }

              const resettled = resettleSlotGroups(db, agentKey, [...groups.values()]);
              // Counted AFTER the writes, inside the same transaction, so the
              // number is the state this call left behind — not the one it
              // found. Called with no `slots` this is the whole hook: a status
              // read (design §2.2). A whole-tenant repair sweep is deliberately
              // NOT built — it has no caller (plan §6).
              return { resolved, resettled, ...pendingStatus(db, agentKey) };
            });

            return drain();
          });

          // The index backfill runs AFTER the drain and outside its
          // transaction, because embedding is an awaited network call and a
          // better-sqlite3 transaction is synchronous. It is deliberately not
          // reported in the return payload: `ReindexOutput`'s three numbers
          // describe the pending drain, which is one consistent snapshot taken
          // inside one transaction, and folding in a count from a later,
          // separately-committed pass would quietly break that promise.
          await backfillDerivedIndexes(bus, ctx, agentKey);

          return drained;
        },
      );
    },

    shutdown() {
      if (driver !== undefined && driver.open) {
        driver.close();
      }
      driver = undefined;
    },
  };
}
