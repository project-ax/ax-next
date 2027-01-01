// Shared contract test-suite for any plugin that registers the four
// memory:facts:* service hooks (design doc `docs/plans/2026-09-18-dem-first-
// memory-design.md` §2.1-2.2, §3.4). Scope of THIS contract, per
// `.claude/memory/decisions.md`'s "TASK-421 memory-facts contract + sqlite
// engine" section: the closure/tenancy contract only.
//
//  - `memory:facts:recall` here is a simple filtered listing (tenant scope +
//    optional `about` + activeOnly), sorted by `when` desc, capped at
//    `limit`.
//  - No `temporalAnchor`/`at` time-travel — DEM's `invalidatesPrevious` mode
//    and temporal-anchor recall are explicitly not built here (see
//    decisions.md; `dem-memory/tests/temporal-invalidation.test.ts` is NOT
//    ported).
//
// TASK-422 extends that scope with the write-path/signal half of the design:
// batch idempotency + atomicity (§3.5), the `pending` slot sentinel and the
// `memory:facts:reindex` drain (§3.5), `activeOnly: false` history (§4.2),
// a real `degraded` signal and `store-unavailable` errors (§4.4).
//
// TASK-434 adds the read half — ranked retrieval behind `query` (§2.3, §4.4).
// The two engines get there at different times, so that half runs behind the
// {@link FactsBackendCapabilities.fusionRecall} flag: a backend declaring it
// is held to the fusion cases, a backend that doesn't is held to rejecting
// `query`. Nobody is silently exempt, and there is exactly one contract.
//
// This file imports `@ax/core` types only — no plugin imports — so the
// contract itself stays storage-agnostic (Invariant 1).

import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from 'vitest';
import type { TestContext } from 'vitest';
import { HookBus, makeAgentContext } from '@ax/core';
import type { AgentContext, Plugin } from '@ax/core';

/**
 * What a backend claims it can do, so ONE contract can hold engines that are
 * deliberately at different stages without silently exempting either.
 *
 * Every field defaults to `false` when absent: a backend opts IN to a
 * capability, it never has to opt out of one. That is what lets a new
 * capability land without touching the backends that do not have it yet.
 */
export interface FactsBackendCapabilities {
  /**
   * The backend implements fusion recall — `query` is answered by ranked
   * retrieval instead of rejected (design §2.3; TASK-434 on sqlite, TASK-457
   * on postgres).
   *
   * Absent or `false` means `query` is still rejected with `invalid-payload`,
   * and the contract asserts exactly that. Flipping it to `true` inherits
   * every fusion case below, which is the point: the second engine gets held
   * to the first engine's behaviour by changing one boolean.
   */
  fusionRecall?: boolean;
}

export interface FactsBackendFactory {
  (bus: HookBus): Promise<{
    plugin: Plugin;
    teardown: () => Promise<void>;
    capabilities?: FactsBackendCapabilities;
  }>;
}

// ---------------------------------------------------------------------------
// Hook I/O types
// ---------------------------------------------------------------------------

/**
 * Who asserted a statement. A row is only ever closed by a row of
 * equal-or-higher provenance (rule 3), so a human correction survives the
 * next time an extractor meets the old value in a transcript.
 */
export type Provenance = 'extracted' | 'agent' | 'human';

export type FactKind = 'world' | 'experience' | 'observation' | 'opinion';

/** Who spoke a source turn — see {@link FactStatementInput.sourceRole}. */
export type SourceRole = 'user' | 'assistant';

/** Who could see the turn a statement was learned in — see {@link FactStatementInput.audience}. */
export type FactAudience = 'private' | 'shared';

export interface FactStatementInput {
  /** Entity (dem-memory's subject): 1..1024 UTF-16 units; no C0, DEL or C1 controls. */
  about: string;
  /** Free-text relationship: 1..1024 UTF-16 units; no C0, DEL or C1 controls. */
  relation: string;
  /** Value: 1..8192 UTF-16 units; TAB/LF allowed, other C0, DEL and C1 controls rejected. */
  value: string;
  /**
   * ISO-8601 instant the statement became true (dem-memory's `validStart`),
   * with an EXPLICIT `Z` or `+HH:MM`/`-HH:MM` offset — a backend rejects an
   * offsetless local-time string rather than guess a timezone. Seconds are
   * required (no `2023-06-01T12:00Z`); a colon-less or hour-only offset
   * (`+0530`, `+05`) is also rejected even though both are valid ISO-8601.
   */
  when: string;
  /**
   * The slot-supersession key. Derivation lives OUTSIDE this engine (in
   * `@ax/memory`) — a statement arrives with `slot` already set, or absent.
   * Absent means "no slot": stored, retrievable, inert — it closes nothing
   * and nothing closes it.
   *
   * {@link PENDING_SLOT} is the one reserved value: "the caller's normalizer
   * could not derive a slot yet" (design §3.5). It behaves exactly like an
   * absent slot — inert — until `memory:facts:reindex` resolves it. Pending
   * is the SAFE direction: under-closing, never mis-closing.
   *
   * When present: 1..256 UTF-16 units; no C0, DEL or C1 controls. The write
   * validators reject, never trim or sanitize. These bounds apply to new and
   * replayed payloads, not a migration of persisted rows: legacy rows remain
   * readable and are not automatically rewritten or removed.
   */
  slot?: string;
  /** Defaults to `extracted` — `record` is the observer's door. */
  provenance?: Provenance;
  kind?: FactKind;
  ownerUserId?: string;
  conversationId?: string;
  /**
   * The conversation turn this statement was extracted from — an opaque id
   * supplied by the producer (today `@ax/memory`'s observer passes the
   * display transcript's turnId, the id the chat UI keys each message on),
   * so a UI can link a statement to the message it came from — the person's
   * or the agent's reply; the id alone does not say which ({@link sourceRole}
   * does). Echoed back exactly as supplied.
   *
   * ⚠ Provenance, never a retrieval key (design §3.1): no input on this
   * contract filters or ranks by it. Absent on rows not extracted from a
   * specific turn.
   */
  sourceTurnId?: string;
  /**
   * WHO spoke the turn this statement was extracted from (TASK-648): the
   * person (`user`) or the agent's reply (`assistant`). Supplied by the
   * producer and echoed back exactly as supplied; absent when the producer
   * could not tell.
   *
   * ⚠ Provenance, never a retrieval key and never an authority: it does NOT
   * change {@link Provenance} or any closure rule in this contract. The
   * product layer reads it only to let a person's own chat restatement of a
   * value they had marked never-right show again.
   */
  sourceRole?: SourceRole;
  /**
   * WHO could see the turn this statement was learned in (TASK-1091):
   * `private` (the agent's owner, or someone with access to the agent) or
   * `shared` (a reply anyone in the room could read). Decided and stamped by
   * the product layer — `@ax/memory` copies it off the turn's context — and
   * echoed back exactly as supplied. Absent on a row stored without one,
   * which includes every row written before this field existed.
   *
   * Any value other than the two spellings — `''`, `null`, another case, a
   * non-string — is `invalid-payload`, never coerced: a stamp that silently
   * became "no stamp" would drop the row out of every shared read without a
   * trace, and one that silently became `shared` would publish it.
   *
   * Unlike {@link sourceRole} this IS a retrieval key, and only in one
   * direction: {@link RecallInput.audience} narrows a read to rows stamped
   * `shared`. It changes no closure rule — slot chains stay tenant-wide, so a
   * private statement can still close a shared one.
   */
  audience?: FactAudience;
}

export interface RecordInput {
  /**
   * Idempotency key for the whole batch (design §3.5) — `chat:end` can fire
   * twice on the same conversation. Recording a batch whose key this tenant
   * has already seen writes NOTHING and returns the ORIGINAL rows, in input
   * order. Scoped per tenant: two agents may reuse a key independently.
   *
   * Omitted means "no dedup" — every call is a fresh batch.
   *
   * A batch is also ALL-OR-NOTHING: if any statement fails to settle, none of
   * them are stored, so a retry under the same key is a clean retry rather
   * than a permanently half-written batch.
   */
  batchKey?: string;
  statements: FactStatementInput[];
}

/** One stored row, as returned by `record` or `recall`. */
export interface FactRecord {
  id: string;
  about: string;
  relation: string;
  value: string;
  when: string;
  /** Set only when this row has been closed (by a rule, a self-close, or an explicit supersede). */
  until?: string;
  provenance: Provenance;
  /**
   * The id of the row that closed this one. Absent on an active row AND on
   * an explicit `supersede` — that absence is what tells a retraction
   * ("forgotten") apart from a rule-closure ("superseded by that row").
   * A `supersede` with {@link SupersedeInput.by} is a replacement, not a
   * retraction, and sets it to `by`.
   *
   * It can name a row that is no longer there: `memory:facts:erase` deletes a
   * row and leaves the ones it had closed as they were. Such a row still reads
   * as replaced, and a later replay of its chain may end it earlier than
   * `until`, never later.
   */
  closedBy?: string;
  /**
   * Present — and only ever `true` — on a row that was closed by a
   * {@link SupersedeInput.neverTrue} supersede: a person said the value was
   * NEVER right, not that it stopped being right. Absent on every other row:
   * active, rule-closed, and closed by a plain supersede (a Forget) alike.
   *
   * Why a stored bit rather than something derived: a Forget and a "never
   * right" leave byte-identical closure columns (`until` set, `closedBy`
   * absent), and History has to tell them apart long after the call that made
   * the difference. Encoding it as a zero-length validity interval instead
   * would lose the retraction date a reader shows.
   *
   * It changes no closure rule. The row IS a retraction like any other — out
   * of the `(about, slot)` chain replay, bounding nothing, re-opened by
   * nothing. There is no point-in-time (`at`) recall on this contract (see
   * {@link RecallInput.activeOnly}), so there is no "hidden from `at`"
   * behaviour either; the flag is only ever read back. It is returned by
   * `recall` with `activeOnly: false` (listing and `query` paths alike) and by
   * `scan`; an active-only read never returns the row at all.
   *
   * Written as an optional `true` rather than a `boolean` so "absent" has one
   * spelling: a reader tests presence, never `=== false`.
   */
  neverTrue?: true;
  /**
   * The slot this row was stored under, echoed back exactly as
   * {@link FactStatementInput.slot} supplied it — including
   * {@link PENDING_SLOT}. Absent means the row has no slot: inert, closing
   * nothing and closed by nothing.
   *
   * It is returned, not re-derived. Derivation lives in `@ax/memory` and a
   * reader that recomputed a slot from `relation` would be a SECOND copy of
   * the mapping under another name — the rule the `slot` column exists to
   * make unnecessary (Invariant 4). `@ax/memory`'s injected profile block
   * (design §4.1) renders the slot NAME rather than the free-text relation,
   * so `works_at` and a synonym relation that mapped to it read as one line
   * shape; without this field it could only render the relation and the two
   * would diverge.
   */
  slot?: string;
  /**
   * The conversation this row was recorded from, when it had one — echoed
   * back exactly as {@link FactStatementInput.conversationId} supplied it.
   *
   * Provenance first (design §3.1): it is returned because one `chat:end`
   * emits ~12 statements, so a flat last-N recency listing is the tail of ONE
   * topic; design §4.1's Recent section is grouped by conversation precisely
   * to avoid that, and grouping is not possible without this field. A row
   * recorded outside a conversation (a UI write, an admin probe) has none.
   *
   * It is ALSO now a filter — {@link RecallInput.conversationId} — but only on
   * the filtered listing, the same carve-out {@link RecallInput.slots} has:
   * ranked retrieval (`query`) is not plumbed for it and rejects the two
   * together. Never RANKED by, so a hit does not change a row's relevance.
   *
   * It does NOT reach a caller-facing `@ax/memory` payload — `MemoryStatement`
   * deliberately omits it. This is the engine contract, whose consumer is the
   * product layer.
   */
  conversationId?: string;
  /**
   * The conversation turn this statement was extracted from — an opaque id
   * supplied by the producer (today `@ax/memory`'s observer passes the
   * display transcript's turnId, the id the chat UI keys each message on),
   * so a UI can link a statement to the message it came from — the person's
   * or the agent's reply; the id alone does not say which ({@link sourceRole}
   * does). Echoed back exactly as supplied.
   *
   * ⚠ Provenance, never a retrieval key (design §3.1): no input on this
   * contract filters or ranks by it. Absent on rows not extracted from a
   * specific turn.
   */
  sourceTurnId?: string;
  /**
   * WHO spoke the turn this statement was extracted from (TASK-648): the
   * person (`user`) or the agent's reply (`assistant`). Supplied by the
   * producer and echoed back exactly as supplied; absent when the producer
   * could not tell.
   *
   * ⚠ Provenance, never a retrieval key and never an authority: it does NOT
   * change {@link Provenance} or any closure rule in this contract. The
   * product layer reads it only to let a person's own chat restatement of a
   * value they had marked never-right show again.
   */
  sourceRole?: SourceRole;
  /**
   * The audience this row was stamped with (TASK-1091), echoed back exactly as
   * {@link FactStatementInput.audience} supplied it — on the `record`
   * response, a recalled row, a `batchKey` replay and `scan`. Absent on a row
   * stored without one; a reader must treat that as private, never as shared.
   */
  audience?: FactAudience;
  kind?: FactKind;
}

export interface RecordedStatement extends FactRecord {
  /**
   * Ids of previously-active (or previously rule-closed) rows THIS
   * statement's arrival closed (rule 1) — empty when it closed nothing.
   * A `batchKey` replay rebuilds it from the stored closures, so it then also
   * names rows a later {@link SupersedeInput.by} replaced with this one.
   */
  closes: string[];
}

export interface RecordOutput {
  /** One entry per input statement, in input order. */
  records: RecordedStatement[];
}

export interface RecallInput {
  about?: string;
  /**
   * Scope this read to rows stamped with this owner; omitted = every owner in
   * the tenant, which is exactly today's behaviour and is what every other
   * case in this contract keeps asserting.
   *
   * It is a SCOPE, not a hint — the same phrasing and the same rule
   * `@ax/decisions` already enforces on its `userId`. The tenant key is
   * `agentId` ALONE (see the `per-agent isolation` cases), so one agent's
   * store can hold rows belonging to several people; reaching the tenant is
   * therefore not the same as being entitled to read every row in it. A caller
   * naming an owner is asserting which of those people it reads AS, and the
   * engine enforces it rather than trusting it.
   *
   * Pushed into the store's own predicate, never applied to rows after they
   * come back. That is not a performance preference: `limit` has to count rows
   * this owner may SEE, and a filter applied after a widened page has already
   * been cut returns an empty answer to an owner whose rows were simply
   * outranked by someone else's. Design §6.1, in four words: "Never
   * post-filter a widened pool."
   *
   * Matching is STRICT EQUALITY, with one consequence worth stating out loud:
   * a row stamped with NO owner is NOT visible to an owner-scoped read.
   * Unowned is not provably yours. The alternative — treating an unstamped row
   * as everybody's — turns a caller that forgot to stamp a write into a
   * cross-owner channel, and the whole point of Invariant 5 is that the
   * failure direction is the closed one.
   */
  ownerUserId?: string;
  /**
   * Defaults to `true`: only currently-active rows. `false` is the `history`
   * mode of design §4.2 — no validity filter at all, so closed rows come back
   * alongside active ones, each carrying its `until` and (for a rule-closure)
   * `closedBy`.
   *
   * History exists because closing a row correctly can still lose the answer:
   * a question about a TRANSITION ("when did I change jobs") needs the row the
   * slot rule superseded. Only slot-mapped statements are ever closed, so this
   * is a no-op for the overwhelming majority of rows.
   *
   * Deliberately NOT point-in-time travel (`at`/`temporalAnchor`) — that is
   * the footgun §4.2 keeps off the agent-facing tool.
   */
  activeOnly?: boolean;
  /**
   * Maximum rows to return.
   *
   * On the `query` path this is a ceiling, not a target, and the real ceiling
   * is lower than it looks: each channel contributes at most its own channel
   * limit, so a fused answer cannot exceed the union of the channels however
   * large `limit` is. A caller asking for more than that gets what the
   * channels found. The filtered-listing path (no `query`) has no such cap and
   * will return up to `limit`.
   */
  limit: number;
  /**
   * Free text to retrieve by. Present, the answer is built by ranked
   * retrieval over the tenant's rows and ordered by RELEVANCE; absent, this is
   * the filtered listing ordered by recency. `about`, `activeOnly` and tenant
   * scope apply either way.
   *
   * Only a backend declaring {@link FactsBackendCapabilities.fusionRecall}
   * implements it. One that does not rejects any non-`undefined` value with
   * `invalid-payload` rather than silently returning an unfiltered result set
   * dressed up as a search — a wrong answer the caller cannot detect is worse
   * than a rejection it can.
   */
  query?: string;
  /**
   * How many of the top-ranked candidates the rerank step reorders, defaulting
   * to {@link DEFAULT_POOL_SIZE}. Ignored when {@link query} is absent (there
   * is nothing to rerank) and by a backend without fusion recall.
   *
   * Named `poolSize` and not `rerankPool`: it is a count of candidates, and
   * nothing about it should tie the payload to whether a reranker exists at
   * all (Appendix B).
   */
  poolSize?: number;
  /**
   * Restrict the FILTERED LISTING to rows whose {@link FactRecord.slot} is one
   * of these. Omitted = no slot restriction, which is every existing case in
   * this contract.
   *
   * It exists for design §4.1's profile section — "active rows, `about =
   * user:<caller>`, slot rows only, ≤ ~10". Pushed into the store's own
   * predicate for the same reason {@link ownerUserId} is: `limit` has to count
   * rows the caller asked for, and a slot filter applied to a page that has
   * already been cut returns an empty profile to a person whose eight slot
   * rows happen to be older than a hundred slot-less ones. Design §6.1,
   * "Never post-filter a widened pool."
   *
   * **Rejected, not ignored, alongside {@link query}.** Ranked retrieval fuses
   * three channels and this filter is not plumbed through them; answering a
   * `{query, slots}` call with an unfiltered ranked set would hand a caller
   * who asked for eight slots a result set dressed up as filtered. Same call
   * this contract already makes for an empty `query` on a backend without
   * fusion: a rejection the caller can detect beats a wrong answer it cannot.
   *
   * {@link PENDING_SLOT} is a legal entry and matches literally — a caller
   * that wants the unresolved rows asks for them by name. An empty array is
   * rejected: it would mean "match nothing", and a caller who wrote it meant
   * "do not filter".
   */
  slots?: string[];
  /**
   * Restrict the FILTERED LISTING to rows whose {@link FactRecord.conversationId}
   * strictly equals this. Omitted = no conversation restriction, which is
   * every existing case in this contract.
   *
   * Pushed into the store's own predicate, never applied to rows after they
   * come back — the same reason {@link ownerUserId} and {@link slots} are:
   * `limit` has to count rows FROM this conversation, and a filter applied to
   * a page that has already been cut would return an empty answer for a
   * conversation whose rows happen to be older than someone else's. Design
   * §6.1, "Never post-filter a widened pool."
   *
   * Strict equality: a row with NO conversationId never matches, the same
   * fail-closed rule {@link ownerUserId} uses for an unstamped row.
   *
   * An empty string is rejected, not treated as absent — same reasoning as
   * the empty `ownerUserId`: `''` is a perfectly storable value, and treating
   * it as "no filter" would silently widen a read the caller believed it had
   * narrowed. A non-string is rejected the same way.
   *
   * **Rejected, not ignored, alongside {@link query}.** Ranked retrieval
   * fuses three channels and this filter is not plumbed through them, for
   * the identical reason {@link slots} gives: answering a `{query,
   * conversationId}` call with an unfiltered ranked set would hand a caller
   * who asked for one conversation a result set dressed up as filtered.
   */
  conversationId?: string;
  /**
   * `'shared'` scopes this read to rows whose {@link FactRecord.audience} is
   * `shared` (TASK-1091): a reply that people without access to the agent can
   * read recalls only what was learned where they could see it. Omitted = no
   * audience restriction, which is every other case in this contract.
   *
   * A SCOPE, not a hint, held to the same rules as {@link ownerUserId}:
   *
   *  - Pushed into the store's own predicate, never applied to rows after
   *    they come back — `limit` has to count rows a shared reply may SEE.
   *    Design §6.1, "Never post-filter a widened pool."
   *  - Applied on BOTH paths. Unlike {@link slots} and {@link conversationId},
   *    a `query` recall honours it: every ranked-retrieval channel, and the
   *    step that turns ranked ids back into rows, carries the predicate.
   *  - Strict equality, so a row stored with NO audience — including every row
   *    that predates this field — never matches. Unstamped is not provably
   *    shared.
   *
   * `'shared'` is the ONLY accepted value. `'private'` is rejected rather than
   * read as "rows not stamped shared": that reading has to decide what an
   * unstamped row means, and a scope that needs `IS NULL OR …` to say what it
   * means is a scope someone will get backwards. Any other value — `''`, a
   * different case, a non-string — is `invalid-payload` too, because treating
   * it as absent would widen a read the caller believed it had narrowed.
   */
  audience?: 'shared';
}

export interface RecallOutput {
  statements: FactRecord[];
  /**
   * What was degraded about THIS answer — empty when nothing was (design
   * §4.4). Never a reason to return fewer rows silently.
   */
  degraded: DegradedFlag[];
}

export interface FactScanInput {
  ownerUserId?: string;
  after?: string;
  limit?: number;
  /** Only rows somebody took back: closed, with no row that replaced them. */
  retracted?: true;
}

export interface ScannedFactRecord extends FactRecord {
  recordedAt: string;
  /**
   * Whose the row is, as recorded. A scan says it because the daily sweep acts
   * as no person, and what it keeps of an erased row must count exactly where
   * the row did. It stays inside the host: nothing that answers a page or an
   * agent passes it on.
   */
  ownerUserId?: string;
}

export interface FactScanOutput {
  statements: ScannedFactRecord[];
  nextAfter?: string;
}

/**
 * `memory:facts:erase`: delete closed rows for good. There is no undo.
 *
 * An open row is never deleted, and each backend checks that inside its own
 * transaction. No other row changes: nothing is re-derived, so a row that an
 * erased one had closed stays closed, then and when its chain is replayed
 * later. A replay may end it earlier, under a row that is still there, and then
 * the erased row's end is forgotten: should that newer closer be retracted, the
 * row can open again. That takes a later, back-dated arrival first, and is the
 * one exception. "For good" means the text itself is gone from the store, not merely
 * unreachable through the hooks.
 *
 * An erase may fail as a whole because a row is in use at that moment, and
 * calling it again later is safe.
 */
export interface EraseInput {
  ids: string[];
}

/** The ids that are gone. An open row, an unknown id and another agent's id are left out. */
export interface EraseOutput {
  erased: string[];
}

export interface SupersedeInput {
  ids: string[];
  /**
   * Close only ids stamped with this owner; omitted = no owner check, which is
   * exactly today's behaviour. A SCOPE and not a hint, for the same reasons
   * spelled out on {@link RecallInput.ownerUserId}, and enforced in the same
   * place — the UPDATE's own predicate, so the store decides what was closed
   * rather than the caller being trusted to have asked nicely.
   *
   * A foreign-owner id is REFUSED, and "refused" here means precisely: it is
   * NOT CLOSED, so it does not appear in `closed`. Nothing throws. That is
   * deliberately the identical shape a foreign-TENANT id already has today —
   * this hook has always been forgiving about ids it will not touch, and the
   * caller learns what happened by reading `closed` rather than by catching.
   * One refusal shape, not two, because a second one would be a second thing
   * every caller has to handle to be correct.
   *
   * Strict equality again, so an UNOWNED row is not closable by an
   * owner-scoped supersede either.
   *
   * Owner scope NARROWS, it never widens: naming the owner of a row in ANOTHER
   * tenant still closes nothing, because both predicates are ANDed.
   */
  ownerUserId?: string;
  /**
   * `true` records that every row THIS call closes was never true — a
   * person's "it was never right" fix, as opposed to a plain retraction
   * ("forget this", which says nothing about whether it once held). The rows
   * come back from `recall`/`scan` carrying {@link FactRecord.neverTrue}.
   * Omitted or `false` is exactly today's supersede. Any other type is
   * `invalid-payload`, checked before the store is touched.
   *
   * Marks ONLY what this call actually closes, and in the same write: an id
   * that is foreign (tenant or owner), missing, or ALREADY closed is absent
   * from `closed` and is left exactly as it was. So a never-true supersede
   * never re-labels an already-closed row — a Forget from last week, or a
   * row the slot rule closed, cannot be turned into "never right" after the
   * fact through this hook.
   *
   * It changes no closure rule. The closed row is a retraction like any
   * other (`until` set, `closedBy` absent), dropped from the chain replay, and
   * the same call re-opens whatever it had closed exactly as a plain
   * supersede would — which is precisely what makes "never right" come out
   * right: Boston → Seattle (wrong) → a never-true supersede of Seattle
   * re-opens Boston, so the corrected value that follows closes Boston
   * directly and Seattle is never part of the chain. There is no point-in-time
   * (`at`) recall to exclude it from; the flag is a stored label, nothing more.
   * The re-settle never rewrites it.
   *
   * Refused together with {@link by}: see there.
   */
  neverTrue?: boolean;
  /**
   * Close these ids as REPLACED BY row `by` rather than retracting them — a
   * person's "it changed" fix (TASK-632): the old value held, and this newer
   * row is what holds now. Omitted is exactly the plain supersede above.
   *
   * It exists for the rows the slot rule cannot reach. A row with a slot is
   * closed by its successor on arrival (rule 1), but a row with NO slot is in
   * no chain and nothing ever closes it — so without this, "it changed" left
   * the old row active beside the new one.
   *
   * When set:
   *
   * 1. `by` must name a row in the same tenant (and, when {@link ownerUserId}
   *    is set, stamped with that owner) that still ASSERTS something — active,
   *    or closed by a rule. A retracted `by`, a missing one, a foreign one, or
   *    one that is itself among `ids` closes nothing: `closed: []`, the same
   *    forgiving no-throw refusal a foreign id gets. No second error shape,
   *    and no way to probe another tenant's ids through the difference.
   * 2. An id is closed only if it is in the same tenant (and owner scope),
   *    still ACTIVE, not `by` itself, and has NO slot. A slotted row — and a
   *    {@link PENDING_SLOT} row, which will have one — is refused and left
   *    untouched: its closure belongs to its `(about, slot)` chain, and the
   *    next re-settle of that chain would silently overwrite an explicit
   *    closure written here. An already-closed id (retracted or rule-closed)
   *    is refused too, so this never re-labels a Forget as a replacement.
   * 3. A closed row reads back like a rule-closure: `closedBy` is `by`, and
   *    `until` is the LATER of the row's own `when` and `by`'s `when` — a row
   *    never ends before it starts, even when the replacement is back-dated.
   *    `by`'s {@link RecordedStatement.closes} lists it on a replay. It is not
   *    {@link FactRecord.neverTrue}.
   * 4. `resettled` is always empty: a slot-less row is in no chain, so
   *    closing it strands no neighbour.
   * 5. `by` must be a non-empty string, and `by` with `neverTrue: true` is
   *    rejected: a replaced value was true, which is the opposite claim. Both
   *    are `invalid-payload`, checked before the store is touched.
   *    (`neverTrue: false` is simply absent.)
   * 6. Retracting `by` later does NOT re-open the replaced row. The person
   *    said the old value changed; forgetting the new value does not make the
   *    old one current again. `memory:facts:reinstate` does not re-open it
   *    either — it is not a retraction. `memory:facts:revert` is the path that
   *    does: undoing the Fix itself retracts `by` and re-opens the row it
   *    replaced (TASK-634).
   *
   * The whole call is one atomic write: `by` is read and every id closed in
   * the same transaction, so `by` cannot be retracted between the check and
   * the closure.
   */
  by?: string;
}

/**
 * The re-settle half of a write outcome. Both hooks that can invalidate a
 * `(about, slot)` chain — `memory:facts:supersede` and `memory:facts:reindex`
 * — re-derive §3.4 over the whole chain and owe the caller the SAME list, so
 * the field and its caveats are declared once rather than described twice and
 * allowed to drift (Invariant 4, applied to prose).
 */
export interface ResettleOutcome {
  /**
   * Every id whose closure state CHANGED as a result of this call — auditable,
   * like `record`'s `closes`. Empty means nothing moved, which is the ordinary
   * answer: most rows close nothing, and a chain that re-derives to the state
   * it was already in writes nothing.
   *
   * Not "re-closed". The list includes rows that were RE-OPENED, because
   * re-settling a chain re-derives §3.4 from scratch over the rows that still
   * assert something, and a row the caller retracted asserts nothing. So if
   * the row that had closed some older row has since been retracted, that
   * older row comes back ACTIVE (`until`/`closedBy` both cleared) and is named
   * here.
   *
   * The scenario, in one line: `A(lives_in, Jan)`; `B(lives_in, Jun)` closes A;
   * `supersede([B])` retracts B — the replay drops B from the peer set, A's
   * closure has no basis left, and A is re-opened and named in that same
   * call's `resettled`. (`reindex` reaches the same rows from the other side:
   * resolving a pending row into a chain replays that chain too.)
   *
   * That is the intended behaviour, not a wart: nothing should stay closed on
   * the authority of a statement a person asked us to forget. A consumer
   * reading this list must therefore treat it as "go re-read these rows",
   * never as "these rows are now closed".
   */
  resettled: string[];
}

/**
 * The retraction is atomic with the repair it forces: closing a row that had
 * itself closed a neighbour leaves that neighbour ended on the authority of a
 * row that now asserts nothing, so the same call re-derives the `(about, slot)`
 * chains of the rows it closed. A retracted row whose slot is absent or
 * {@link PENDING_SLOT} is inert and has no chain, so it strands nothing and
 * re-settles nothing.
 *
 * A {@link SupersedeInput.by} call is not a retraction and closes only
 * slot-less rows, so its `resettled` is always empty.
 */
export interface SupersedeOutput extends ResettleOutcome {
  /** Ids actually closed by this call — a foreign, missing, or already-closed id is silently absent. */
  closed: string[];
}

/**
 * `memory:facts:reinstate` — the inverse of a retraction (TASK-630). Re-opens
 * rows a `memory:facts:supersede` closed, exactly as they were stored: same
 * id, same `about`/`relation`/`value`/`when`, same `provenance`, same owner.
 * Nothing is re-recorded, so an agent-saved fact that is forgotten and then
 * restored is still agent-saved — which is the whole point, because a
 * person-saved copy would outrank newer extracted values it never outranked
 * before.
 *
 * Only a RETRACTION can be reinstated: a row with `until` set and `closedBy`
 * absent. A row the slot rule closed (`closedBy` set) was not forgotten by
 * anybody, and an active row has nothing to undo; both are left exactly as
 * they are and are absent from `reinstated`. So are foreign (tenant or owner)
 * and missing ids — the same forgiving, no-throw refusal shape `supersede`
 * has, and for the same reason.
 */
export interface ReinstateInput {
  ids: string[];
  /**
   * Re-open only ids stamped with this owner; omitted = no owner check. The
   * same SCOPE, enforced the same way (in the UPDATE's own predicate), as
   * {@link SupersedeInput.ownerUserId}: whoever could retract a row can
   * reinstate it, and nobody else.
   */
  ownerUserId?: string;
}

/**
 * A reinstated row is dropped back into its `(about, slot)` chain and the
 * chain is re-derived in the same transaction, so the store ends in the state
 * it would be in had the row never been retracted: a neighbour the
 * retraction had re-opened is closed by it again, and a newer row that
 * arrived meanwhile closes IT. `resettled` names every row whose closure
 * moved — including, possibly, the reinstated row itself (re-opened and then
 * bounded by a later row).
 *
 * The `neverTrue` label does not survive a reinstate: "it was never right" is
 * a claim about a retraction, and the row is no longer retracted. Leaving it
 * would mislabel the row the next time the slot rule closes it.
 */
export interface ReinstateOutput extends ResettleOutcome {
  /** Ids this call re-opened — a foreign, missing, active or rule-closed id is silently absent. */
  reinstated: string[];
}

/**
 * `memory:facts:revert` — undo a person's Fix (TASK-634). A Fix corrected one
 * or more old rows `restore` (each an O) by recording a new person-saved row
 * `id` (N), and it closed each O in one of three ways depending on why:
 *
 * - **"It changed", O slotted:** N joined O's `(about, slot)` chain and the
 *   slot rule closed O (`closedBy: N`).
 * - **"It changed", O slot-less:** `memory:facts:supersede` with `by: N`
 *   closed O as replaced by N (`closedBy: N`, TASK-632).
 * - **"It was never right":** O was RETRACTED with `neverTrue` first (which
 *   re-opened whatever O had closed in its chain), and N was recorded after
 *   (closing, by the slot rule, the row the retraction had re-opened).
 *
 * None of the existing hooks undoes that. Retracting N re-opens a slotted O
 * (the chain re-settles) but never a slot-less one — the person said the old
 * value changed. `memory:facts:reinstate` re-opens only retractions, so it
 * refuses an O that N closed; and while it would re-open a never-right O, it
 * would leave N standing beside it. This hook does the whole undo as ONE
 * write, so the store ends exactly as it was before the Fix, except that N is
 * kept as a plain retraction (so History still shows the Fix happened and was
 * taken back). That is also why `restore` is a list: a second call finds N
 * closed and opens nothing.
 *
 * In one transaction:
 *
 * 1. N is retracted exactly like a plain `supersede` (`until` set, `closedBy`
 *    absent, NOT `neverTrue`) — only if it is in this tenant (and owner scope)
 *    and still ACTIVE. If it is not (missing, foreign, already closed — which
 *    includes "already reverted"), or `restore` holds `id` itself, nothing else
 *    is touched and every list in the answer is empty. That is what makes a
 *    second revert a no-op and a foreign `id` a refusal with no oracle.
 *    The same when none of `restore` names a row in that scope. An O can have
 *    been erased, 30 days after a Forget, and without any of them N is all
 *    that is left.
 * 2. Each O is re-opened, as the same row with its own provenance, iff N closed
 *    it (`closedBy: N`) or it is a never-true retraction. A plain Forget of O
 *    (retracted without `neverTrue`) is NOT re-opened: that is not something
 *    the Fix did. Same tenant and owner scope as step 1. One that fails this is
 *    left out, and the others still open. `neverTrue` is cleared on a re-opened
 *    row, as `reinstate` clears it.
 * 3. The `(about, slot)` chains of N and of every O are re-derived once, at the
 *    end (tenant-scoped, as every re-settle is), so a row the Fix's retraction
 *    had re-opened is closed by its O again and each O is bounded by any newer
 *    row.
 */
export interface RevertInput {
  /** The row the Fix recorded (N). It is retracted. */
  id: string;
  /**
   * The rows the Fix corrected, each re-opened when the Fix closed it. At least
   * one, each a non-empty string, else `invalid-payload`.
   */
  restore: string[];
  /**
   * Revert only rows stamped with this owner; omitted = no owner check. The
   * same SCOPE, enforced the same way (in the UPDATEs' own predicates), as
   * {@link SupersedeInput.ownerUserId}: `id` must carry it, and so must each of
   * `restore` that is to open.
   */
  ownerUserId?: string;
}

/**
 * What one revert did. `resettled` is the chain repair of step 3 — see
 * {@link ResettleOutcome}; it can name a row re-closed by a restored one.
 */
export interface RevertOutput extends ResettleOutcome {
  /** `[id]` when this call retracted it, else `[]` (and nothing else moved). */
  reverted: string[];
  /** Those of `restore` this call opened again, in the order asked, each once. */
  restored: string[];
}

export type ClearInput = Record<string, never>;

/**
 * The reserved `slot` value meaning "not derived yet" (design §3.5). A row
 * carrying it is stored and retrievable but INERT for closure — it closes
 * nothing and nothing closes it — until `memory:facts:reindex` is handed the
 * resolved slot.
 *
 * It cannot collide with a real slot: the slot list is a fixed eight entries
 * in `@ax/memory` (design §3.3) — `name`, `pronouns`, `lives_in`, `works_at`,
 * `role`, `timezone`, `language`, `birthday`.
 *
 * One spelling, shared by every backend (Invariant 4).
 */
export const PENDING_SLOT = 'pending';

/**
 * What was degraded about a `recall` answer (design §4.4). Degraded mode is a
 * SIGNAL — the caller still gets rows, and still gets told the answer was
 * built on less than the full machinery.
 *
 * - `'pending'` — this tenant holds rows whose slot is {@link PENDING_SLOT},
 *   so supersession has not fully run: a value a later statement should have
 *   closed may still read as active. Under-closing, the safe direction.
 *   Produced by every backend that implements the pending drain.
 * - `'semantic'` — the dense/embedding channel did not contribute, because no
 *   embedder was registered, the embed call failed, or the embed succeeded but
 *   the search found nothing while the scope held rows (TASK-591: the stored
 *   vectors were wiped by a model change or are still awaiting backfill, or a
 *   shared index's nearest-neighbour search was crowded out by other tenants;
 *   a query vector alone is not a contribution). Raised only by a backend
 *   declaring {@link FactsBackendCapabilities.fusionRecall}, and only on a
 *   `query` recall: an `about`-only listing runs no channels, so flagging it
 *   there would be noise rather than signal.
 * - `'ranking'` — the rerank step did not run, for the same two reasons, and
 *   the fused order stands. Same two conditions on when it is raised, plus one
 *   CARVE-OUT a second backend must match: an **empty answer does not raise
 *   it**. With no candidates there is nothing to rank, the reranker is never
 *   invoked, and a flag fired there would report degradation on every recall
 *   against a day-one empty store — the opposite of a signal.
 *
 *   Note the resulting asymmetry, which is deliberate rather than an
 *   oversight: on an empty store with no providers configured, a fusion
 *   backend raises `'semantic'` but NOT `'ranking'`. Embedding is
 *   store-independent (the *query* is embedded, so the call happens and its
 *   absence is real), while reranking is pool-dependent (there is no pool, so
 *   nothing was lost).
 *
 * Don't read a `degraded: []` from a backend WITHOUT fusion recall as
 * "semantic recall worked" — it has no dense channel to skip.
 *
 * A store that is unavailable is NOT a degraded flag — it is a thrown
 * `PluginError` (`code: 'store-unavailable'`). An empty table is a valid
 * answer; a failed store is not.
 */
export type DegradedFlag = 'semantic' | 'ranking' | 'pending';

/** One caller-resolved slot for a row that was recorded as {@link PENDING_SLOT}. */
export interface ResolvedSlot {
  id: string;
  /**
   * The derived slot, or `null` for "no slot after all" — a legitimate
   * outcome of the normalizer, and the row stays inert forever.
   *
   * Non-null values follow FactStatementInput.slot's length/control grammar;
   * every entry is validated before any pending row is updated.
   */
  slot: string | null;
}

export interface ReindexInput {
  /**
   * Slots the CALLER derived for rows it previously recorded as pending.
   * Derivation is not the engine's job (design §3.3) — the engine applies
   * these and re-settles the affected `(about, slot)` chains.
   *
   * An id that is foreign to this tenant, missing, or no longer pending is
   * ignored rather than an error — the same forgiving shape `supersede` has.
   *
   * Omitted, this is a STATUS read: nothing is resolved and no chain is
   * re-settled, and the caller learns how many rows are still pending.
   */
  slots?: ResolvedSlot[];
}

/**
 * `resettled` here names the chains a newly-resolved pending row joined —
 * `reindex` re-settles those and nothing else. It is not a tenant-wide repair
 * sweep, and it does not need to be: a retraction repairs its own chains in
 * the `supersede` call that caused it.
 */
export interface ReindexOutput extends ResettleOutcome {
  /** How many pending rows this call actually resolved. */
  resolved: number;
  /** Rows still pending in this tenant AFTER the call. */
  pending: number;
  /** Same vocabulary as `recall` — `['pending']` while any row is still undrained. */
  degraded: DegradedFlag[];
}

// ---------------------------------------------------------------------------
// Fusion: the constants and the ONE implementation both engines share
// ---------------------------------------------------------------------------
//
// A `query` recall fuses several independently-ranked candidate lists with
// Reciprocal Rank Fusion (design §2.3). `@ax/memory-facts-sqlite` builds those
// lists out of FTS5 + vec0; TASK-457's postgres engine will build them out of
// something else entirely. What must NOT differ is the fusion itself: the
// contract's ordering cases assert one ranking, and if the two engines score
// or tiebreak differently, the same case means two different things. So the
// arithmetic lives here, imported by both, exactly like the `, id DESC`
// tiebreak that already had to be identical in both backends (Invariant 4).
//
// These are internal constants, not payload fields — Appendix B's "`RRF`,
// `vec0`, `FTS5`, `cosine` do not appear in any payload" still holds, and
// nothing below leaks into a hook surface.

/**
 * RRF's rank-damping constant. 60 is the value `dem-memory` measured with, and
 * rung 4 re-measures this engine against those numbers — a retuned `k` would
 * make that comparison meaningless, so it is a constant and not config.
 */
export const DEFAULT_RRF_K = 60;

/** How many candidates one channel contributes to the fusion. */
export const DEFAULT_CHANNEL_LIMIT = 40;

/**
 * How many fused candidates the rerank step reorders. The tail beyond it keeps
 * raw RRF order, so raise this alongside a raised `limit` rather than letting a
 * long answer run off the end of the reranked pool.
 */
export const DEFAULT_POOL_SIZE = 40;

/** One fused candidate: a row id and its summed reciprocal-rank score. */
export interface FusedCandidate {
  id: string;
  score: number;
}

/**
 * Reciprocal Rank Fusion over any number of ranked id lists, best-first.
 *
 * `score += 1 / (k + rank + 1)` with a 0-BASED rank, summed across lists and
 * UNWEIGHTED — every channel counts the same, which is what lets two channels
 * agreeing on a mediocre row outrank one channel's single best hit.
 *
 * Ties are broken by ascending id, and that tiebreak is load-bearing rather
 * than cosmetic: `Array.prototype.sort` is stable, so without it the output
 * order of two equally-scored rows is whatever order the channels happened to
 * be passed in — which differs between backends and makes every ordering
 * assertion in the contract suite quietly backend-specific. (The bench copy
 * that lived at `packages/memory-strata/test/bench/configs/c-rrf.ts` until
 * TASK-608 omitted it; this is the port of `dem-memory/src/engine/recall.ts`, which does not.)
 *
 * An id repeated within a single list is summed twice, same as the reference
 * implementation; channels are expected to return distinct ids.
 */
export function reciprocalRankFusion(
  lists: string[][],
  k: number = DEFAULT_RRF_K,
): FusedCandidate[] {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((id, rank) => {
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank + 1));
    });
  }
  return [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------------------
// runFactsContract
// ---------------------------------------------------------------------------

export function runFactsContract(label: string, factory: FactsBackendFactory): void {
  describe(`${label} — memory:facts contract`, () => {
    let bus: HookBus;
    // Initialise to a no-op so an exception in beforeEach (before `teardown`
    // gets assigned) doesn't trigger a second error in afterEach that masks
    // the real failure.
    let teardown: () => Promise<void> = async () => {};
    let fusionRecall = false;

    beforeEach(async () => {
      bus = new HookBus();
      const result = await factory(bus);
      teardown = result.teardown;
      fusionRecall = result.capabilities?.fusionRecall === true;
      await result.plugin.init({ bus, config: {} });
    });

    afterEach(async () => {
      await teardown();
    });

    function makeCtx(agentId = 'a', userId = 'u') {
      return makeAgentContext({
        sessionId: 's',
        agentId,
        userId,
        workspace: { rootPath: '/tmp' },
      });
    }

    async function record(input: RecordInput, ctx = makeCtx()): Promise<RecordOutput> {
      return bus.call<RecordInput, RecordOutput>('memory:facts:record', ctx, input);
    }

    async function recall(input: RecallInput, ctx = makeCtx()): Promise<RecallOutput> {
      return bus.call<RecallInput, RecallOutput>('memory:facts:recall', ctx, input);
    }

    // `ownerUserId` is a trailing OPTIONAL third argument rather than an
    // options object, so every existing call site keeps reading as
    // `supersede(ids)` / `supersede(ids, ctx)` and the owner cases are the only
    // ones that mention the owner at all. Omitted here means omitted on the
    // payload — not `undefined` spelled explicitly — because "absent" is the
    // behaviour under test in every other case in this file.
    async function supersede(
      ids: string[],
      ctx = makeCtx(),
      ownerUserId?: string,
    ): Promise<SupersedeOutput> {
      return bus.call<SupersedeInput, SupersedeOutput>('memory:facts:supersede', ctx, {
        ids,
        ...(ownerUserId !== undefined ? { ownerUserId } : {}),
      });
    }

    // The never-true variant, kept separate so `supersede(ids, ctx, owner)`
    // call sites above stay exactly as they were and "absent" stays the
    // default under test everywhere else.
    async function supersedeNeverTrue(
      ids: string[],
      ctx = makeCtx(),
      ownerUserId?: string,
    ): Promise<SupersedeOutput> {
      return bus.call<SupersedeInput, SupersedeOutput>('memory:facts:supersede', ctx, {
        ids,
        neverTrue: true,
        ...(ownerUserId !== undefined ? { ownerUserId } : {}),
      });
    }

    async function clear(ctx = makeCtx()): Promise<void> {
      await bus.call<ClearInput, void>('memory:facts:clear', ctx, {});
    }

    async function reindex(input: ReindexInput = {}, ctx = makeCtx()): Promise<ReindexOutput> {
      return bus.call<ReindexInput, ReindexOutput>('memory:facts:reindex', ctx, input);
    }

    async function scan(input: FactScanInput = {}, ctx = makeCtx()): Promise<FactScanOutput> {
      return bus.call<FactScanInput, FactScanOutput>('memory:facts:scan', ctx, input);
    }

    /**
     * Assert a hook call rejects with a specific `PluginError.code`. Written
     * as an explicit resolve-then-throw rather than `rejects.toThrow` so a
     * call that RESOLVES fails loudly — several cases below exist precisely
     * because resolving is the bug.
     */
    async function expectCode(code: string, run: () => Promise<unknown>): Promise<void> {
      let threw = false;
      try {
        await run();
      } catch (err) {
        threw = true;
        expect(err).toBeInstanceOf(Error);
        expect((err as { code?: string }).code).toBe(code);
      }
      expect(threw).toBe(true);
    }

    /**
     * Capability gates for the `query` half of the contract.
     *
     * These have to skip at RUN time rather than branch at collection time:
     * the factory is async, so a backend's `capabilities` are not known until
     * `beforeEach` has run, and vitest has finished collecting the suite long
     * before that. A plain `if` in the suite body would have to guess. A
     * runtime `ctx.skip()` reports the gated cases as SKIPPED — visible in the
     * run, never a silent pass.
     */
    function needsFusion(t: TestContext): void {
      t.skip(!fusionRecall, 'backend does not declare capabilities.fusionRecall');
    }

    function needsNoFusion(t: TestContext): void {
      t.skip(fusionRecall, 'backend declares capabilities.fusionRecall');
    }

    // One statement, one call — the common case used by most cases below.
    async function recordOne(
      statement: FactStatementInput,
      ctx = makeCtx(),
    ): Promise<RecordedStatement> {
      const out = await record({ statements: [statement] }, ctx);
      return out.records[0]!;
    }

    /**
     * Read a stored row back as it stands NOW, including `until`/`closedBy`
     * on a CLOSED row — which plain `recall` cannot show, since it filters
     * to active rows. A `batchKey` replay rebuilds every row of that batch
     * from the stored rows and writes nothing, so recording the fixture
     * under a key gives a read-only inspector for the whole chain.
     */
    async function reread(
      batchKey: string,
      statements: FactStatementInput[],
      ctx = makeCtx(),
    ): Promise<RecordedStatement[]> {
      return (await record({ batchKey, statements }, ctx)).records;
    }

    /**
     * An admitted printable delimiter carried by the two group-key fixtures.
     * TASK-448 originally used NUL; TASK-423 changed it to U+0001 because
     * postgres cannot store NUL. TASK-459 rejects both controls on new writes,
     * so these cases now use a pipe, which remains valid free text.
     *
     * They detect joining with THIS delimiter, not a NUL join. Legacy NUL
     * supersede coverage stays sqlite-local; newly supplied NUL reindex slots
     * are rejected at the write boundary before any group can be settled.
     */
    const COLLIDING_CHAR = '|';

    const JAN = '2023-01-01T00:00:00.000Z';
    const JUN = '2023-06-01T00:00:00.000Z';
    const SEP = '2023-09-01T00:00:00.000Z';

    // -----------------------------------------------------------------------
    // Rule 1 — close the prior, and only the prior
    // -----------------------------------------------------------------------
    describe('rule 1 — close the prior, and only the prior', () => {
      it('closes exactly the previous row of the same (about, slot)', async () => {
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
        });
        expect(seattle.closes).toEqual([boston.id]);

        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements.map((s) => s.value)).toEqual(['Seattle']);
      });

      it('closes across DIFFERENT relations that share a slot', async () => {
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        const seattle = await recordOne({
          about: 'user',
          relation: 'resides_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
        });
        expect(seattle.closes).toEqual([boston.id]);

        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements.map((s) => s.value)).toEqual(['Seattle']);
      });

      it('leaves other slots and other subjects alone', async () => {
        await record({
          statements: [
            { about: 'user', relation: 'lives_in', value: 'Boston', when: JAN, slot: 'lives_in' },
            { about: 'user', relation: 'works_at', value: 'Acme', when: JAN, slot: 'works_at' },
            { about: 'alice', relation: 'lives_in', value: 'Denver', when: JAN, slot: 'lives_in' },
          ],
        });
        await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
        });

        const userOut = await recall({ about: 'user', limit: 10 });
        expect(userOut.statements.map((s) => s.value).sort()).toEqual(['Acme', 'Seattle']);

        const aliceOut = await recall({ about: 'alice', limit: 10 });
        expect(aliceOut.statements.map((s) => s.value)).toEqual(['Denver']);
      });

      it('records closedBy — the closure is auditable through the return payload', async () => {
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
        });
        // The closure is visible on the NEW record's `closes` list — the
        // closed row itself is not returned by this DEFAULT `recall`
        // (activeOnly: true; `activeOnly: false` history is exercised
        // separately below), so this return payload is the auditability
        // surface for this case.
        expect(seattle.closes).toEqual([boston.id]);
        expect(seattle.closedBy).toBeUndefined();
      });

      it('settles a slot WITHIN one batch, in the order the facts arrive', async () => {
        const out = await record({
          statements: [
            { about: 'user', relation: 'lives_in', value: 'Boston', when: JAN, slot: 'lives_in' },
            { about: 'user', relation: 'lives_in', value: 'Seattle', when: JUN, slot: 'lives_in' },
          ],
        });
        expect(out.records[1]!.closes).toEqual([out.records[0]!.id]);

        const recallOut = await recall({ about: 'user', limit: 10 });
        expect(recallOut.statements.map((s) => s.value)).toEqual(['Seattle']);
      });
    });

    // -----------------------------------------------------------------------
    // Rule 2 — two-sided closure
    // -----------------------------------------------------------------------
    describe('rule 2 — two-sided closure', () => {
      it('closes the BACKDATED row itself rather than letting both stay active', async () => {
        await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
        });
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        expect(boston.closes).toEqual([]);
        expect(boston.until).toBe(JUN);
        expect(boston.closedBy).toBeDefined();

        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements.map((s) => s.value)).toEqual(['Seattle']);
      });

      it('bounds the backdated row at the EARLIEST later row, not the latest', async () => {
        await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Denver',
          when: SEP,
          slot: 'lives_in',
        });
        await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
        });
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        // Bounded by Seattle (the earliest row after it), not by Denver.
        expect(boston.until).toBe(JUN);

        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements.map((s) => s.value)).toEqual(['Denver']);
      });

      it('reports the closure on the returned record, not just the store', async () => {
        await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
        });
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        expect(boston.until).toBe(JUN);
        expect(boston.closedBy).toBeTruthy();
      });

      it('a superseded row (closedBy null) does not bound a later-inserted earlier statement, unlike a rule-closed one', async () => {
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
        });
        await supersede([seattle.id]);

        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        // An explicit retraction is no longer a reachable peer, so it cannot
        // bound a later-inserted earlier statement the way a rule-closed row
        // would.
        expect(boston.until).toBeUndefined();
        expect(boston.closedBy).toBeUndefined();

        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements.map((s) => s.value)).toEqual(['Boston']);
      });
    });

    // -------------------------------------------------------------------------
    // The invariant: exactly one active winner, regardless of arrival order.
    // NOTE what this block can and can't see: these assertions use the
    // DEFAULT `recall` (activeOnly: true), so they observe the ACTIVE row
    // and which ids `supersede` still
    // finds open — not whether two CLOSED intervals overlap. Non-overlap
    // itself (rule 2's "earliest later row, active-or-not") is pinned by the
    // dedicated "bounds the backdated row at the EARLIEST later row" case
    // above, which fails under the overlap-producing "active-only" mutation
    // this block cannot catch.
    // -------------------------------------------------------------------------
    describe('the invariant: exactly one active winner, any arrival order', () => {
      const orders: Array<Array<[string, string]>> = [
        [
          ['Boston', JAN],
          ['Seattle', JUN],
          ['Denver', SEP],
        ],
        [
          ['Boston', JAN],
          ['Denver', SEP],
          ['Seattle', JUN],
        ],
        [
          ['Seattle', JUN],
          ['Boston', JAN],
          ['Denver', SEP],
        ],
        [
          ['Seattle', JUN],
          ['Denver', SEP],
          ['Boston', JAN],
        ],
        [
          ['Denver', SEP],
          ['Boston', JAN],
          ['Seattle', JUN],
        ],
        [
          ['Denver', SEP],
          ['Seattle', JUN],
          ['Boston', JAN],
        ],
      ];

      for (const order of orders) {
        const label = order.map(([city]) => city).join(' -> ');
        it(`holds when the values arrive ${label}`, async () => {
          const ids: string[] = [];
          for (const [city, when] of order) {
            const rec = await recordOne({
              about: 'user',
              relation: 'lives_in',
              value: city,
              when,
              slot: 'lives_in',
            });
            ids.push(rec.id);
          }

          // Whatever order they arrived in, exactly one row is active, and
          // it is the newest (Denver).
          const out = await recall({ about: 'user', limit: 10 });
          expect(out.statements.map((s) => s.value)).toEqual(['Denver']);

          // This default `recall` (activeOnly: true) can't see the closed
          // rows, but `supersede` acts on whatever is still active — attempting to
          // close all three ids and reading back which ones it ACTUALLY
          // closed proves only one was open, regardless of arrival order.
          const result = await supersede(ids);
          const denverId = ids[order.findIndex(([city]) => city === 'Denver')]!;
          expect(result.closed).toEqual([denverId]);
        });
      }
    });

    // -----------------------------------------------------------------------
    // Rule 3 — provenance immunity
    // -----------------------------------------------------------------------
    describe('rule 3 — provenance immunity', () => {
      it('does not let an extracted row close a human one', async () => {
        await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JAN,
          slot: 'lives_in',
          provenance: 'human',
        });
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JUN,
          slot: 'lives_in',
        });
        expect(boston.closes).toEqual([]);

        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements.map((s) => s.value).sort()).toEqual(['Boston', 'Seattle']);
      });

      it('does not let a human row BOUND an extracted one either — immunity is two-directional', async () => {
        await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
          provenance: 'human',
        });
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        expect(boston.until).toBeUndefined();
        expect(boston.closedBy).toBeUndefined();
      });

      it('lets a human row close an extracted one', async () => {
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
          provenance: 'human',
        });
        expect(seattle.closes).toEqual([boston.id]);

        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements.map((s) => s.value)).toEqual(['Seattle']);
      });

      it('lets an agent row close an extracted one, and not the other way round', async () => {
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
          provenance: 'agent',
        });
        expect(seattle.closes).toEqual([boston.id]);

        const denver = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Denver',
          when: SEP,
          slot: 'lives_in',
        });
        expect(denver.closes).toEqual([]);

        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements.map((s) => s.value).sort()).toEqual(['Denver', 'Seattle']);
      });

      it('defaults to `extracted`, because `record` is the observer\'s door', async () => {
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        expect(boston.provenance).toBe('extracted');
      });
    });

    // -----------------------------------------------------------------------
    // Rule 4 — equal `when`
    // -----------------------------------------------------------------------
    describe('rule 4 — equal when', () => {
      it('lets the later write win, because that is what a correction is', async () => {
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JAN,
          slot: 'lives_in',
        });
        expect(seattle.closes).toEqual([boston.id]);

        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements.map((s) => s.value)).toEqual(['Seattle']);
      });
    });

    // -----------------------------------------------------------------------
    // Closure reaches retrieval, which is the point of it
    // -----------------------------------------------------------------------
    it('drops a closed row out of memory:facts:recall default (activeOnly) results', async () => {
      await recordOne({
        about: 'user',
        relation: 'lives_in',
        value: 'Boston',
        when: JAN,
        slot: 'lives_in',
      });
      const before = await recall({ about: 'user', limit: 10 });
      expect(before.statements.map((s) => s.value)).toContain('Boston');

      await recordOne({
        about: 'user',
        relation: 'lives_in',
        value: 'Seattle',
        when: JUN,
        slot: 'lives_in',
      });
      const after = await recall({ about: 'user', limit: 10 });
      expect(after.statements.map((s) => s.value)).toContain('Seattle');
      expect(after.statements.map((s) => s.value)).not.toContain('Boston');
    });

    // -----------------------------------------------------------------------
    // memory:facts:supersede — the explicit close
    // -----------------------------------------------------------------------
    describe('memory:facts:supersede', () => {
      it('closes the named ids and reports which it actually closed', async () => {
        const rec = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
        });

        const result = await supersede([rec.id]);
        expect(result.closed).toEqual([rec.id]);

        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements.map((s) => s.id)).not.toContain(rec.id);
      });

      it('refuses a foreign-tenant id (scoped by ctx.agentId, not a payload field)', async () => {
        const ctxA = makeCtx('agent-a', 'user-a');
        const ctxB = makeCtx('agent-b', 'user-b');
        const rec = await recordOne(
          { about: 'user', relation: 'likes_artist', value: 'Khalid', when: JAN },
          ctxA,
        );

        const result = await supersede([rec.id], ctxB);
        expect(result.closed).toEqual([]);

        const out = await recall({ about: 'user', limit: 10 }, ctxA);
        expect(out.statements.map((s) => s.id)).toContain(rec.id);
      });

      it('is idempotent — closing an already-closed row reports nothing closed', async () => {
        const rec = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
        });
        await supersede([rec.id]);
        const second = await supersede([rec.id]);
        expect(second.closed).toEqual([]);
      });

      // ---------------------------------------------------------------------
      // The retraction repairs the closures it invalidates (TASK-448)
      //
      // Ending a row is not the whole of retracting it. A row that had closed
      // a neighbour leaves that neighbour ended on ITS authority, and a
      // retracted row asserts nothing — so `supersede` re-derives §3.4 over
      // the `(about, slot)` chains of the rows it closed, in the same call.
      //
      // Every case below pairs its `resettled: []` with a positive assertion —
      // `closed: [id]`, or a `reread` of the stored chain. `resettled: []`
      // ALONE is satisfied by a `supersede` that ignores the feature entirely,
      // so on its own it pins nothing.
      // ---------------------------------------------------------------------
      describe('re-settles the chains it invalidates', () => {
        const LIVES_IN = 'lives_in';

        /** Boston (JAN), then Seattle (JUN) which closes it by rule 1. */
        const CHAIN: FactStatementInput[] = [
          { about: 'user', relation: 'lives_in', value: 'Boston', when: JAN, slot: LIVES_IN },
          { about: 'user', relation: 'lives_in', value: 'Seattle', when: JUN, slot: LIVES_IN },
        ];

        // The headline. Before this landed, `recall` here returned NEITHER
        // row — Boston closed, Seattle retracted — which is the user-facing
        // shape of the bug: "I deleted the new fact and my old one disappeared
        // too." An empty answer where Boston is the correct one.
        it('re-OPENS the row a retracted closer had closed, and names it in resettled', async () => {
          const KEY = 'retracted-closer';
          const [boston, seattle] = (await record({ batchKey: KEY, statements: CHAIN }))
            .records as [RecordedStatement, RecordedStatement];
          expect(seattle.closes).toEqual([boston.id]);

          const result = await supersede([seattle.id]);
          expect(result.closed).toEqual([seattle.id]);
          expect(result.resettled).toEqual([boston.id]);

          const [bostonNow, seattleNow] = (await reread(KEY, CHAIN)) as [
            RecordedStatement,
            RecordedStatement,
          ];
          // Genuinely active again: BOTH columns cleared, not merely
          // re-pointed at some other closer.
          expect(bostonNow.until).toBeUndefined();
          expect(bostonNow.closedBy).toBeUndefined();
          // The retracted row stays retracted — the replay drops it rather
          // than re-deriving it back into existence. Un-forgetting something a
          // person asked us to forget is the worst bug available here.
          expect(seattleNow.until).toBeDefined();
          expect(seattleNow.closedBy).toBeUndefined();
          expect(result.resettled).not.toContain(seattle.id);

          const active = await recall({ about: 'user', limit: 10 });
          expect(active.statements.map((s) => s.value)).toEqual(['Boston']);
        });

        it('reports nothing re-settled when the retracted row had closed nothing', async () => {
          const KEY = 'closed-nothing';
          const only: FactStatementInput[] = [CHAIN[0]!];
          const [boston] = (await record({ batchKey: KEY, statements: only })).records as [
            RecordedStatement,
          ];
          expect(boston.closes).toEqual([]);

          const result = await supersede([boston.id]);
          // The positive half: the row really WAS retracted, so the empty
          // `resettled` is "there was nothing to repair" rather than "this
          // call did nothing".
          expect(result.closed).toEqual([boston.id]);
          expect(result.resettled).toEqual([]);

          const [bostonNow] = (await reread(KEY, only)) as [RecordedStatement];
          expect(bostonNow.until).toBeDefined();
          expect(bostonNow.closedBy).toBeUndefined();
          expect((await recall({ about: 'user', limit: 10 })).statements).toHaveLength(0);
        });

        it('re-settles nothing for a row with NO slot — it never joined a chain', async () => {
          const KEY = 'no-slot';
          const statements: FactStatementInput[] = [
            ...CHAIN,
            // Same subject, no slot: stored, retrievable, inert.
            { about: 'user', relation: 'likes_artist', value: 'Khalid', when: JAN },
          ];
          const [boston, seattle, khalid] = (await record({ batchKey: KEY, statements }))
            .records as [RecordedStatement, RecordedStatement, RecordedStatement];
          expect(seattle.closes).toEqual([boston.id]);
          expect(khalid.closes).toEqual([]);

          const result = await supersede([khalid.id]);
          expect(result.closed).toEqual([khalid.id]);
          expect(result.resettled).toEqual([]);

          // The slotted chain in the same subject is untouched — Boston is
          // still closed, and by Seattle, which still asserts it.
          const [bostonNow, seattleNow, khalidNow] = (await reread(KEY, statements)) as [
            RecordedStatement,
            RecordedStatement,
            RecordedStatement,
          ];
          expect(bostonNow.until).toBe(JUN);
          expect(bostonNow.closedBy).toBe(seattle.id);
          expect(seattleNow.until).toBeUndefined();
          expect(khalidNow.until).toBeDefined();
          expect(khalidNow.closedBy).toBeUndefined();
          expect((await recall({ about: 'user', limit: 10 })).statements.map((s) => s.id)).toEqual([
            seattle.id,
          ]);
        });

        it('re-settles nothing for a PENDING-slot row — pending rows are inert', async () => {
          const KEY = 'pending-slot';
          const statements: FactStatementInput[] = [
            ...CHAIN,
            { about: 'user', relation: 'lives_in', value: 'Austin', when: SEP, slot: PENDING_SLOT },
          ];
          const [boston, seattle, austin] = (await record({ batchKey: KEY, statements }))
            .records as [RecordedStatement, RecordedStatement, RecordedStatement];
          // The real chain settled normally around it, and the pending row —
          // dated latest of the three — STILL closes nothing: pending is out
          // of the chain until `reindex` resolves it.
          expect(boston.closes).toEqual([]);
          expect(seattle.closes).toEqual([boston.id]);
          expect(austin.closes).toEqual([]);

          const result = await supersede([austin.id]);
          expect(result.closed).toEqual([austin.id]);
          expect(result.resettled).toEqual([]);

          const [bostonNow, seattleNow, austinNow] = (await reread(KEY, statements)) as [
            RecordedStatement,
            RecordedStatement,
            RecordedStatement,
          ];
          expect(bostonNow.until).toBe(JUN);
          expect(bostonNow.closedBy).toBe(seattle.id);
          expect(seattleNow.until).toBeUndefined();
          expect(austinNow.until).toBeDefined();
          expect(austinNow.closedBy).toBeUndefined();
          expect((await recall({ about: 'user', limit: 10 })).statements.map((s) => s.value)).toEqual(
            ['Seattle'],
          );
        });

        // A chain of three, so the repair has to be a REPLAY rather than "undo
        // the closures this row wrote". Dropping C re-opens B, but A stays
        // closed — by B, which still asserts itself.
        it('re-opens only the victim of the retracted row, leaving the rest of the chain closed', async () => {
          const KEY = 'chain-of-three';
          const statements: FactStatementInput[] = [
            ...CHAIN,
            { about: 'user', relation: 'lives_in', value: 'Austin', when: SEP, slot: LIVES_IN },
          ];
          const [boston, seattle, austin] = (await record({ batchKey: KEY, statements }))
            .records as [RecordedStatement, RecordedStatement, RecordedStatement];
          expect(seattle.closes).toEqual([boston.id]);
          expect(austin.closes).toEqual([seattle.id]);

          const result = await supersede([austin.id]);
          expect(result.closed).toEqual([austin.id]);
          expect(result.resettled).toEqual([seattle.id]);

          const [bostonNow, seattleNow, austinNow] = (await reread(KEY, statements)) as [
            RecordedStatement,
            RecordedStatement,
            RecordedStatement,
          ];
          // Boston is still closed, and still by Seattle — the replay
          // reproduced that closure rather than clearing everything it saw.
          expect(bostonNow.until).toBe(JUN);
          expect(bostonNow.closedBy).toBe(seattle.id);
          expect(seattleNow.until).toBeUndefined();
          expect(seattleNow.closedBy).toBeUndefined();
          expect(austinNow.until).toBeDefined();
          expect(austinNow.closedBy).toBeUndefined();
          expect((await recall({ about: 'user', limit: 10 })).statements.map((s) => s.value)).toEqual(
            ['Seattle'],
          );
        });

        // Two retracted rows of ONE chain, so the group is collected twice and
        // must be de-duplicated before the replay. Getting two ACTIVE rows
        // into one chain takes rule 3: the human row is unreachable from the
        // extracted ones, so it neither closes nor is closed, and both ends of
        // the chain are open at once. `supersede` can then retract two rows of
        // the same group in a single call — which it cannot do for a plain
        // chain, where only the newest row is ever open.
        //
        // What this pins is that the chain is re-derived from what SURVIVES
        // both retractions at once, not once per retracted row against a
        // half-repaired chain — and that `resettled` names Denver exactly
        // once, so a caller told to "go re-read these rows" reads it once.
        it('re-settles a chain ONCE when one call retracts two of its rows', async () => {
          const KEY = 'two-of-one-chain';
          const statements: FactStatementInput[] = [
            {
              about: 'user',
              relation: 'lives_in',
              value: 'Boston',
              when: JAN,
              slot: LIVES_IN,
              provenance: 'human',
            },
            { about: 'user', relation: 'lives_in', value: 'Denver', when: JUN, slot: LIVES_IN },
            { about: 'user', relation: 'lives_in', value: 'Seattle', when: SEP, slot: LIVES_IN },
          ];
          const [human, denver, seattle] = (await record({ batchKey: KEY, statements })).records as [
            RecordedStatement,
            RecordedStatement,
            RecordedStatement,
          ];
          // Denver never reached the human row (rule 3) and Seattle closed
          // Denver (rule 1), so the human row and Seattle are both active.
          expect(denver.closes).toEqual([]);
          expect(seattle.closes).toEqual([denver.id]);

          const result = await supersede([human.id, seattle.id]);
          expect(result.closed).toEqual([human.id, seattle.id]);
          expect(result.resettled).toEqual([denver.id]);

          const [humanNow, denverNow, seattleNow] = (await reread(KEY, statements)) as [
            RecordedStatement,
            RecordedStatement,
            RecordedStatement,
          ];
          expect(denverNow.until).toBeUndefined();
          expect(denverNow.closedBy).toBeUndefined();
          for (const row of [humanNow, seattleNow]) {
            expect(row.until).toBeDefined();
            expect(row.closedBy).toBeUndefined();
          }
          expect((await recall({ about: 'user', limit: 10 })).statements.map((s) => s.value)).toEqual(
            ['Denver'],
          );
        });

        // Rule 3 has to survive the repair, not just the original arrival.
        // The human row is unreachable from both lower ranks, so it neither
        // closes nor is closed; a replay that dropped provenance immunity
        // would have the extracted row (JUN) close the human one (JAN) — and
        // this is the only place that shows, because `record` never had the
        // chance to make that mistake.
        it('re-derives across a provenance boundary without closing over it', async () => {
          const KEY = 'provenance-immunity';
          const statements: FactStatementInput[] = [
            {
              about: 'user',
              relation: 'lives_in',
              value: 'Boston',
              when: JAN,
              slot: LIVES_IN,
              provenance: 'human',
            },
            {
              about: 'user',
              relation: 'lives_in',
              value: 'Seattle',
              when: JUN,
              slot: LIVES_IN,
              provenance: 'extracted',
            },
            {
              about: 'user',
              relation: 'lives_in',
              value: 'Austin',
              when: SEP,
              slot: LIVES_IN,
              provenance: 'agent',
            },
          ];
          const [human, extracted, agent] = (await record({ batchKey: KEY, statements }))
            .records as [RecordedStatement, RecordedStatement, RecordedStatement];
          // The agent row outranks the extracted one and closes it; the human
          // row outranks both, so it neither closes nor is closed.
          expect(human.closes).toEqual([]);
          expect(extracted.closes).toEqual([]);
          expect(agent.closes).toEqual([extracted.id]);

          const result = await supersede([agent.id]);
          expect(result.closed).toEqual([agent.id]);
          expect(result.resettled).toEqual([extracted.id]);

          const [humanNow, extractedNow, agentNow] = (await reread(KEY, statements)) as [
            RecordedStatement,
            RecordedStatement,
            RecordedStatement,
          ];
          // The rank boundary held through the replay.
          expect(humanNow.until).toBeUndefined();
          expect(humanNow.closedBy).toBeUndefined();
          expect(extractedNow.until).toBeUndefined();
          expect(extractedNow.closedBy).toBeUndefined();
          expect(agentNow.until).toBeDefined();
          expect(agentNow.closedBy).toBeUndefined();

          // Both survivors are active — newest `when` first.
          expect((await recall({ about: 'user', limit: 10 })).statements.map((s) => s.value)).toEqual(
            ['Seattle', 'Boston'],
          );
        });

        // The re-settle is scoped by `agentScopeKey(ctx)`, exactly like the
        // close it follows. Both tenants hold the SAME chain here, so a
        // re-settle that leaked would re-open the other agent's Boston too.
        it("never re-settles another agent's identical chain", async () => {
          const KEY = 'tenant-scoped-resettle';
          const ctxA = makeCtx('agent-a', 'user-a');
          const ctxB = makeCtx('agent-b', 'user-b');
          const [, aSeattle] = (await record({ batchKey: KEY, statements: CHAIN }, ctxA)).records as [
            RecordedStatement,
            RecordedStatement,
          ];
          const [bBoston, bSeattle] = (await record({ batchKey: KEY, statements: CHAIN }, ctxB))
            .records as [RecordedStatement, RecordedStatement];
          // Each tenant settled its own copy: B's Seattle closed B's Boston.
          expect(bSeattle.closes).toEqual([bBoston.id]);

          const mine = await supersede([aSeattle.id], ctxA);
          expect(mine.closed).toEqual([aSeattle.id]);
          expect(mine.resettled).toHaveLength(1);

          const [bBostonNow, bSeattleNow] = (await reread(KEY, CHAIN, ctxB)) as [
            RecordedStatement,
            RecordedStatement,
          ];
          expect(bBostonNow.until).toBe(JUN);
          expect(bBostonNow.closedBy).toBe(bSeattle.id);
          expect(bSeattleNow.until).toBeUndefined();
          expect((await recall({ about: 'user', limit: 10 }, ctxB)).statements.map((s) => s.value)).toEqual(
            ['Seattle'],
          );

          // And the foreign id is inert in the other direction: agent A
          // retracting agent B's row closes nothing, so there is no chain to
          // collect and B's Boston stays closed.
          const foreign = await supersede([bSeattle.id], ctxA);
          expect(foreign.closed).toEqual([]);
          expect(foreign.resettled).toEqual([]);
          const [bBostonStill] = (await reread(KEY, CHAIN, ctxB)) as [
            RecordedStatement,
            RecordedStatement,
          ];
          expect(bBostonStill.until).toBe(JUN);
          expect(bBostonStill.closedBy).toBe(bSeattle.id);
        });

        it('is idempotent — the second identical call closes and re-settles nothing', async () => {
          const KEY = 'idempotent-resettle';
          const [boston, seattle] = (await record({ batchKey: KEY, statements: CHAIN }))
            .records as [RecordedStatement, RecordedStatement];

          expect(await supersede([seattle.id])).toEqual({
            closed: [seattle.id],
            resettled: [boston.id],
          });
          const afterFirst = await reread(KEY, CHAIN);

          expect(await supersede([seattle.id])).toEqual({ closed: [], resettled: [] });
          // Byte-for-byte: the second call is a true no-op, not a repair that
          // happens to land on the same answer.
          expect(await reread(KEY, CHAIN)).toEqual(afterFirst);
        });

        // The group map inside `supersedeIds` used to key on
        // `${about}<delimiter>${slot}`, which only distinguishes the two fields
        // when neither contains the delimiter — and `about` is free text
        // (TASK-448). These two groups produce the SAME joined string
        // (`<C>` = {@link COLLIDING_CHAR}):
        //   about = "x<C>y", slot = "z"    -> "x<C>y<C>z"
        //   about = "x",     slot = "y<C>z" -> "x<C>y<C>z"
        // so a bug in that key collapses them to one Map entry and only one
        // chain gets re-settled. One `supersede` call retracts a closer in
        // BOTH groups; both older rows must re-open.
        it('re-settles BOTH groups when their delimiter-joined keys would collide', async () => {
          const KEY1 = 'delimiter-collision-group-1';
          const KEY2 = 'delimiter-collision-group-2';
          const ABOUT1 = `x${COLLIDING_CHAR}y`;
          const SLOT1 = 'z';
          const ABOUT2 = 'x';
          const SLOT2 = `y${COLLIDING_CHAR}z`;

          const stmts1: FactStatementInput[] = [
            { about: ABOUT1, relation: 'r', value: 'old1', when: JAN, slot: SLOT1 },
            { about: ABOUT1, relation: 'r', value: 'new1', when: JUN, slot: SLOT1 },
          ];
          const stmts2: FactStatementInput[] = [
            { about: ABOUT2, relation: 'r', value: 'old2', when: JAN, slot: SLOT2 },
            { about: ABOUT2, relation: 'r', value: 'new2', when: JUN, slot: SLOT2 },
          ];

          const [older1, newer1] = (await record({ batchKey: KEY1, statements: stmts1 }))
            .records as [RecordedStatement, RecordedStatement];
          expect(newer1.closes).toEqual([older1.id]);

          const [older2, newer2] = (await record({ batchKey: KEY2, statements: stmts2 }))
            .records as [RecordedStatement, RecordedStatement];
          expect(newer2.closes).toEqual([older2.id]);

          const result = await supersede([newer1.id, newer2.id]);
          expect(result.closed.slice().sort()).toEqual([newer1.id, newer2.id].sort());
          // Against a key joined with COLLIDING_CHAR, only ONE of these two groups
          // survives in the Map, so exactly one of these ids is missing here.
          expect(result.resettled.slice().sort()).toEqual([older1.id, older2.id].sort());

          const [older1Now, newer1Now] = (await reread(KEY1, stmts1)) as [
            RecordedStatement,
            RecordedStatement,
          ];
          expect(older1Now.until).toBeUndefined();
          expect(older1Now.closedBy).toBeUndefined();
          expect(newer1Now.until).toBeDefined();
          expect(newer1Now.closedBy).toBeUndefined();

          const [older2Now, newer2Now] = (await reread(KEY2, stmts2)) as [
            RecordedStatement,
            RecordedStatement,
          ];
          expect(older2Now.until).toBeUndefined();
          expect(older2Now.closedBy).toBeUndefined();
          expect(newer2Now.until).toBeDefined();
          expect(newer2Now.closedBy).toBeUndefined();
        });
      });
    });

    // -----------------------------------------------------------------------
    // Per-agent isolation (TASK-186 / TASK-257 pattern)
    // -----------------------------------------------------------------------
    describe('per-agent isolation', () => {
      const ctxA = makeCtx('agent-a', 'user-a');
      const ctxB = makeCtx('agent-b', 'user-b');

      it("agent A's writes/recall/supersede/clear never touch agent B's data", async () => {
        const a = await recordOne(
          { about: 'user', relation: 'lives_in', value: 'Boston', when: JAN, slot: 'lives_in' },
          ctxA,
        );
        const b = await recordOne(
          { about: 'user', relation: 'lives_in', value: 'Denver', when: JAN, slot: 'lives_in' },
          ctxB,
        );

        const outA = await recall({ about: 'user', limit: 10 }, ctxA);
        expect(outA.statements.map((s) => s.value)).toEqual(['Boston']);
        const outB = await recall({ about: 'user', limit: 10 }, ctxB);
        expect(outB.statements.map((s) => s.value)).toEqual(['Denver']);

        // A's write did not close B's same-slot row (no pooled collision).
        expect(a.closes).toEqual([]);
        expect(b.closes).toEqual([]);

        await supersede([b.id], ctxA);
        const stillThere = await recall({ about: 'user', limit: 10 }, ctxB);
        expect(stillThere.statements.map((s) => s.value)).toEqual(['Denver']);

        await clear(ctxA);
        const aAfterClear = await recall({ about: 'user', limit: 10 }, ctxA);
        expect(aAfterClear.statements).toHaveLength(0);
        const bAfterAClear = await recall({ about: 'user', limit: 10 }, ctxB);
        expect(bAfterAClear.statements.map((s) => s.value)).toEqual(['Denver']);
      });

      // Partition is agentId ALONE (the TASK-257 pattern, first pinned by the
      // now-deleted memory-strata-index-contract): two users on the SAME agent share one history;
      // the same user on a DIFFERENT agent is isolated. Pinned directly per
      // the TASK-257 lesson — an isolation-only case like the one above is
      // satisfied by the wrong partition (e.g. sha256([userId, agentId])).
      describe('partition is agentId alone', () => {
        const alice = makeCtx('shared-agent', 'user-alice');
        const bob = makeCtx('shared-agent', 'user-bob');
        const otherAgent = makeCtx('other-agent', 'user-alice');

        it("a second user on the SAME agent reads the first user's fact", async () => {
          await recordOne(
            { about: 'user', relation: 'likes_artist', value: 'Khalid', when: JAN },
            alice,
          );
          const out = await recall({ about: 'user', limit: 10 }, bob);
          expect(out.statements.map((s) => s.value)).toEqual(['Khalid']);
        });

        it('two users on the same agent share ONE slot history, not two', async () => {
          await recordOne(
            {
              about: 'user',
              relation: 'lives_in',
              value: 'Boston',
              when: JAN,
              slot: 'lives_in',
            },
            alice,
          );
          const bobsWrite = await recordOne(
            {
              about: 'user',
              relation: 'lives_in',
              value: 'Seattle',
              when: JUN,
              slot: 'lives_in',
            },
            bob,
          );
          // Bob's write closes Alice's row — one shared history, not two
          // private shards.
          expect(bobsWrite.closes).toHaveLength(1);

          const out = await recall({ about: 'user', limit: 10 }, alice);
          expect(out.statements.map((s) => s.value)).toEqual(['Seattle']);
        });

        it("a supersede by one user removes the other user's fact on the same agent", async () => {
          const rec = await recordOne(
            { about: 'user', relation: 'likes_artist', value: 'Khalid', when: JAN },
            alice,
          );
          const result = await supersede([rec.id], bob);
          expect(result.closed).toEqual([rec.id]);

          const out = await recall({ about: 'user', limit: 10 }, alice);
          expect(out.statements).toHaveLength(0);
        });

        it('the SAME user on a DIFFERENT agent is still isolated', async () => {
          await recordOne(
            { about: 'user', relation: 'likes_artist', value: 'Khalid', when: JAN },
            alice,
          );
          const out = await recall({ about: 'user', limit: 10 }, otherAgent);
          expect(out.statements).toHaveLength(0);
        });
      });
    });

    // -----------------------------------------------------------------------
    // Owner scope — `ownerUserId` is a SCOPE, not a hint (design §6.1)
    // -----------------------------------------------------------------------
    //
    // The tenant key is `agentId` ALONE, pinned directly above. So one agent's
    // store legitimately holds rows belonging to several people, and the owner
    // stamp is the SECOND axis: `record` has stamped it since TASK-421, and
    // these cases are what make it readable and enforceable rather than a
    // write-only column nothing ever consults.
    //
    // Every case below asserts BOTH directions, and that is the point rather
    // than thoroughness for its own sake: omitting `ownerUserId` must still
    // mean "every owner in the tenant", because that is what the other ~200
    // cases in this file are written against. A backend that scoped by owner
    // unconditionally would pass the narrowing half and quietly break
    // everything else.
    //
    // All of it runs on ONE ctx. Two owners, one tenant, one `ctx.userId` —
    // which is deliberate: `ctx.userId` is not the partition (see above), so
    // it cannot be the thing separating these rows, and a backend that somehow
    // passed by keying off it would be caught here rather than flattered.
    // -----------------------------------------------------------------------
    // What a returned row carries, and the slot filter that reads it
    //
    // Both halves exist for design §4.1's always-injected block, and neither
    // is reachable without the other: the profile section is "active rows,
    // `about = user:<caller>`, slot rows only" (so the filter) rendered as
    // `- lives_in: Seattle (noted Mar 2024)` (so the slot NAME on the row),
    // and the recent section is grouped by conversation (so the
    // conversationId on the row) because one `chat:end` emits ~12 statements
    // and a flat last-N is the tail of one topic.
    // -----------------------------------------------------------------------
    describe('row slot + conversationId, and the slots filter', () => {
      it('echoes the stored slot and conversationId back on a recalled row', async () => {
        await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JAN,
          slot: 'lives_in',
          conversationId: 'conv-1',
        });

        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements).toHaveLength(1);
        expect(out.statements[0]!.slot).toBe('lives_in');
        expect(out.statements[0]!.conversationId).toBe('conv-1');
      });

      // sourceTurnId mirrors conversationId exactly: opaque provenance,
      // echoed back verbatim on both the `record` response and a recalled
      // row, never used to filter or rank.
      it('echoes sourceTurnId back on both the record response and a recalled row', async () => {
        const written = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JAN,
          sourceTurnId: 'turn-1',
        });
        expect(written.sourceTurnId).toBe('turn-1');

        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements).toHaveLength(1);
        expect(out.statements[0]!.sourceTurnId).toBe('turn-1');
      });

      // Absent, not null and not `''`. A consumer branches on presence, and a
      // row that never had either is the overwhelming majority of rows.
      it('omits both fields entirely on a row that carries neither', async () => {
        await recordOne({ about: 'user', relation: 'stated', value: 'hello', when: JAN });

        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements[0]).not.toHaveProperty('slot');
        expect(out.statements[0]).not.toHaveProperty('conversationId');
      });

      it('omits sourceTurnId entirely on a row that carries none', async () => {
        await recordOne({ about: 'user', relation: 'stated', value: 'hello', when: JAN });

        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements[0]).not.toHaveProperty('sourceTurnId');
      });

      it('a batchKey replay returns the original rows\' sourceTurnId', async () => {
        const statements = [
          {
            about: 'user',
            relation: 'stated',
            value: 'source-turn-replay',
            when: JAN,
            sourceTurnId: 'turn-replay-1',
          },
        ];
        const first = await record({ batchKey: 'source-turn-replay-key', statements });
        const replay = await record({ batchKey: 'source-turn-replay-key', statements });
        expect(replay.records[0]!.id).toBe(first.records[0]!.id);
        expect(replay.records[0]!.sourceTurnId).toBe('turn-replay-1');
      });

      it('record rejects a non-string sourceTurnId', async () => {
        await expectCode('invalid-payload', () =>
          bus.call('memory:facts:record', makeCtx(), {
            statements: [
              {
                about: 'user',
                relation: 'stated',
                value: 'hello',
                when: JAN,
                sourceTurnId: 7,
              },
            ],
          }),
        );
      });

      // sourceRole (TASK-648) is the same kind of provenance as sourceTurnId:
      // echoed verbatim, absent when not supplied, never an authority.
      it.each(['user', 'assistant'] as const)(
        'echoes sourceRole `%s` back on the record response, a recalled row and a replay',
        async (role) => {
          const statements = [
            {
              about: 'user',
              relation: 'stated',
              value: `source-role-${role}`,
              when: JAN,
              sourceTurnId: `turn-${role}`,
              sourceRole: role,
            },
          ];
          const first = await record({ batchKey: `source-role-${role}`, statements });
          expect(first.records[0]!.sourceRole).toBe(role);
          // It does not lend a higher tier: the row is whatever provenance it was given.
          expect(first.records[0]!.provenance).toBe('extracted');

          const out = await recall({ about: 'user', limit: 10 });
          expect(out.statements[0]!.sourceRole).toBe(role);

          const replay = await record({ batchKey: `source-role-${role}`, statements });
          expect(replay.records[0]!.id).toBe(first.records[0]!.id);
          expect(replay.records[0]!.sourceRole).toBe(role);
        },
      );

      it('omits sourceRole entirely on a row that carries none', async () => {
        const written = await recordOne({
          about: 'user',
          relation: 'stated',
          value: 'hello',
          when: JAN,
          sourceTurnId: 'turn-1',
        });
        expect('sourceRole' in written).toBe(false);

        const out = await recall({ about: 'user', limit: 10 });
        expect('sourceRole' in out.statements[0]!).toBe(false);
      });

      it.each([7, 'person', '', 'USER'])('record rejects sourceRole %j', async (sourceRole) => {
        await expectCode('invalid-payload', () =>
          bus.call('memory:facts:record', makeCtx(), {
            statements: [
              { about: 'user', relation: 'stated', value: 'hello', when: JAN, sourceRole },
            ],
          }),
        );
      });

      // PENDING_SLOT comes back as ITSELF rather than being smoothed into
      // "no slot". A caller that wants to know a slot has not been derived
      // yet can only learn it from the row, and the `degraded: ['pending']`
      // flag is tenant-wide, not per-row.
      it('returns PENDING_SLOT as itself, not as an absent slot', async () => {
        await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JAN,
          slot: PENDING_SLOT,
        });

        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements[0]!.slot).toBe(PENDING_SLOT);
      });

      it('filters the listing to the named slots, and drops slot-less rows', async () => {
        await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JAN,
          slot: 'lives_in',
        });
        await recordOne({
          about: 'user',
          relation: 'works_at',
          value: 'Acme',
          when: JAN,
          slot: 'works_at',
        });
        await recordOne({ about: 'user', relation: 'stated', value: 'hello', when: JAN });

        const out = await recall({ about: 'user', limit: 10, slots: ['lives_in', 'works_at'] });
        expect(out.statements.map((r) => r.value).sort()).toEqual(['Acme', 'Seattle']);

        const one = await recall({ about: 'user', limit: 10, slots: ['lives_in'] });
        expect(one.statements.map((r) => r.value)).toEqual(['Seattle']);
      });

      // The push-down case, and the whole reason the predicate cannot live in
      // application code — the same argument as the owner scope's. The
      // slot-less row is NEWER, so it wins the recency order: a `limit: 1`
      // read that took the top row and filtered afterwards would hand back an
      // EMPTY profile while the slot row sat there active and visible.
      it('counts `limit` against the slot-filtered rows, not a widened pool', async () => {
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JAN,
          slot: 'lives_in',
        });
        await recordOne({ about: 'user', relation: 'stated', value: 'hello', when: JUN });

        const out = await recall({ about: 'user', limit: 1, slots: ['lives_in'] });
        expect(out.statements.map((r) => r.id)).toEqual([seattle.id]);
      });

      it('rejects a non-array slots', async () => {
        await expectCode('invalid-payload', () =>
          recall({ about: 'user', limit: 10, slots: 'lives_in' as unknown as string[] }),
        );
      });

      // "Match nothing" and "do not filter" are opposite readings of the same
      // payload, so neither is guessed.
      it('rejects an empty slots array', async () => {
        await expectCode('invalid-payload', () => recall({ about: 'user', limit: 10, slots: [] }));
      });

      it('rejects an empty-string slot entry', async () => {
        await expectCode('invalid-payload', () =>
          recall({ about: 'user', limit: 10, slots: ['lives_in', ''] }),
        );
      });

      // Refused rather than ignored, on BOTH backends and for the same reason
      // the empty `query` is: honouring the query and dropping the filter
      // returns an unfiltered ranked set dressed up as a filtered one, which
      // is a wrong answer the caller cannot detect. (On a backend with no
      // fusion recall the `query` is rejected first — same code, so the case
      // holds either way, which is what makes it a parity case.)
      it('rejects slots combined with query', async () => {
        await expectCode('invalid-payload', () =>
          recall({ query: 'where do I live', limit: 10, slots: ['lives_in'] }),
        );
      });
    });

    describe('conversationId filter', () => {
      it('returns only the rows of the named conversation', async () => {
        const conv1 = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JAN,
          conversationId: 'conv-1',
        });
        await recordOne({
          about: 'user',
          relation: 'works_at',
          value: 'Acme',
          when: JAN,
          conversationId: 'conv-2',
        });
        await recordOne({ about: 'user', relation: 'stated', value: 'hello', when: JAN });

        const out = await recall({ about: 'user', limit: 10, conversationId: 'conv-1' });
        expect(out.statements.map((r) => r.id)).toEqual([conv1.id]);
      });

      // Composes with ownerUserId: two owners' rows in the SAME conversation,
      // and only the scoped owner's row comes back. The two predicates are
      // ANDed, the same as ownerUserId + tenant.
      it('composes with ownerUserId', async () => {
        const alice = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
          conversationId: 'conv-1',
          ownerUserId: 'owner-alice',
        });
        await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Sade',
          when: JAN,
          conversationId: 'conv-1',
          ownerUserId: 'owner-bob',
        });

        const out = await recall({
          about: 'user',
          limit: 10,
          conversationId: 'conv-1',
          ownerUserId: 'owner-alice',
        });
        expect(out.statements.map((r) => r.id)).toEqual([alice.id]);
      });

      // The push-down case, and the reason the predicate cannot live in
      // application code — same argument as ownerUserId's and slots'. conv-2
      // gets five NEWER rows than conv-1's one row, so a `limit: 1` read that
      // took the top row first and filtered by conversation afterwards would
      // return conv-2's row instead of conv-1's, or an empty answer once
      // filtered — not the row this conversation actually has. Design §6.1,
      // "Never post-filter a widened pool."
      it('counts `limit` against the conversation-filtered rows, not a widened pool', async () => {
        const older = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JAN,
          conversationId: 'conv-1',
        });
        for (let i = 0; i < 5; i++) {
          await recordOne({
            about: 'user',
            relation: `newer_fact_${i}`,
            value: `fact-${i}`,
            when: JUN,
            conversationId: 'conv-2',
          });
        }

        const out = await recall({ about: 'user', limit: 1, conversationId: 'conv-1' });
        expect(out.statements.map((r) => r.id)).toEqual([older.id]);
      });

      it('rejects an empty-string conversationId rather than treating it as absent', async () => {
        await expectCode('invalid-payload', () => recall({ about: 'user', limit: 10, conversationId: '' }));
      });

      it('rejects a non-string conversationId', async () => {
        await expectCode('invalid-payload', () =>
          bus.call('memory:facts:recall', makeCtx(), {
            about: 'user',
            limit: 10,
            conversationId: 7,
          }),
        );
      });

      // Rejected, not ignored, alongside `query` — same argument as `slots`:
      // ranked retrieval fuses three channels and this filter is not plumbed
      // through them. (On a backend with no fusion recall `query` is rejected
      // first — same code, so the case holds either way, which is what makes
      // it a parity case, mirroring the `slots` + `query` case above.)
      it('rejects conversationId combined with query', async () => {
        await expectCode('invalid-payload', () =>
          recall({ query: 'where do I live', limit: 10, conversationId: 'conv-1' }),
        );
      });
    });

    // -----------------------------------------------------------------------
    // audience (TASK-1091) — a provenance stamp that is also a one-way scope
    // -----------------------------------------------------------------------
    //
    // A shared reply (a channel anyone in the room can read) must recall only
    // what was learned where those people could see it. The engine's part is
    // to store the stamp it is handed, echo it, and honour `audience: 'shared'`
    // as a SCOPE in its own predicate — the same rules `ownerUserId` is held
    // to, on the listing AND the `query` path.
    describe('audience stamp + shared-only recall', () => {
      const FEB = '2023-02-01T00:00:00.000Z';

      it.each(['private', 'shared'] as const)(
        'echoes audience %s on the record response, a recalled row, a replay and scan',
        async (audience) => {
          const statements: FactStatementInput[] = [
            { about: 'user', relation: 'stated', value: `audience-${audience}`, when: JAN, audience },
          ];
          const first = await record({ batchKey: `audience-${audience}`, statements });
          expect(first.records[0]!.audience).toBe(audience);

          // Recall, the replay and scan all read the STORED row back, so these
          // are the halves that prove the stamp round-trips through the store.
          const out = await recall({ about: 'user', limit: 10 });
          expect(out.statements[0]!.audience).toBe(audience);

          const replay = await record({ batchKey: `audience-${audience}`, statements });
          expect(replay.records[0]!.id).toBe(first.records[0]!.id);
          expect(replay.records[0]!.audience).toBe(audience);

          const scanned = await scan();
          expect(scanned.statements[0]!.audience).toBe(audience);
        },
      );

      it('omits audience when absent', async () => {
        const written = await recordOne({ about: 'user', relation: 'stated', value: 'hello', when: JAN });
        expect('audience' in written).toBe(false);

        const out = await recall({ about: 'user', limit: 10 });
        expect('audience' in out.statements[0]!).toBe(false);

        const scanned = await scan();
        expect('audience' in scanned.statements[0]!).toBe(false);
      });

      // Rejected, never coerced: `''` or `null` read as "no stamp" would drop
      // the row out of every shared read without a trace, and anything read
      // as `shared` would publish it.
      it.each(['public', '', 1, null])('record rejects audience %j', async (audience) => {
        await expectCode('invalid-payload', () =>
          bus.call('memory:facts:record', makeCtx(), {
            statements: [{ about: 'user', relation: 'stated', value: 'hello', when: JAN, audience }],
          }),
        );
        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements).toEqual([]);
      });

      // The "unstamped rows never match" case. Every row stored before this
      // field existed has NO audience, and a shared read must not return it:
      // unstamped is not provably shared. Strict equality gives that for free
      // in SQL, which is exactly why it needs pinning — a `COALESCE` or an
      // `IS NOT 'private'` written later would quietly publish them all.
      it('a shared recall returns only rows stamped shared', async () => {
        const shared = await recordOne({
          about: 'user',
          relation: 'uses_tool',
          value: 'Jira',
          when: JAN,
          audience: 'shared',
        });
        await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Paris',
          when: JUN,
          audience: 'private',
        });
        await recordOne({ about: 'user', relation: 'likes_food', value: 'ramen', when: SEP });

        const out = await recall({ about: 'user', limit: 10, audience: 'shared' });
        expect(out.statements.map((r) => r.id)).toEqual([shared.id]);
        expect(out.statements[0]!.audience).toBe('shared');
      });

      // The push-down case. Ten NEWER private rows lead the recency order, so a
      // `limit: 2` read that took the top rows first and filtered afterwards
      // would return nothing — while both shared rows sit there, visible.
      // Design §6.1, "Never post-filter a widened pool."
      it('limit counts shared rows, not a widened pool', async () => {
        const older = await recordOne({
          about: 'user',
          relation: 'uses_tool',
          value: 'Jira',
          when: JAN,
          audience: 'shared',
        });
        const newer = await recordOne({
          about: 'user',
          relation: 'uses_tool',
          value: 'Linear',
          when: FEB,
          audience: 'shared',
        });
        await record({
          statements: Array.from({ length: 10 }, (_, i) => ({
            about: 'user',
            relation: `private_fact_${i}`,
            value: `fact-${i}`,
            when: JUN,
            audience: 'private' as const,
          })),
        });

        const out = await recall({ about: 'user', limit: 2, audience: 'shared' });
        expect(out.statements.map((r) => r.id)).toEqual([newer.id, older.id]);
      });

      // ANDed, like ownerUserId + tenant: naming an owner does not widen a
      // shared read to that owner's private rows, and a shared read does not
      // widen an owner-scoped one to another owner's shared rows.
      it('composes with ownerUserId', async () => {
        const aliceShared = await recordOne({
          about: 'user',
          relation: 'uses_tool',
          value: 'Jira',
          when: JAN,
          ownerUserId: 'owner-alice',
          audience: 'shared',
        });
        await recordOne({
          about: 'user',
          relation: 'uses_tool',
          value: 'Linear',
          when: JUN,
          ownerUserId: 'owner-bob',
          audience: 'shared',
        });
        await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Paris',
          when: SEP,
          ownerUserId: 'owner-alice',
          audience: 'private',
        });

        const out = await recall({
          about: 'user',
          limit: 10,
          ownerUserId: 'owner-alice',
          audience: 'shared',
        });
        expect(out.statements.map((r) => r.id)).toEqual([aliceShared.id]);
      });

      // Unlike `slots` and `conversationId`, the audience scope is honoured by
      // ranked retrieval rather than rejected alongside `query`. The private
      // row is the query's best match and the unstamped one matches too; only
      // the shared row — a weaker match — may come back. The temporal channel
      // admits recent rows whatever the query says, so an unscoped channel
      // would leak the other two all by itself.
      it('a shared query recall returns only shared rows, even when a private row matches the query better', async (t) => {
        needsFusion(t);
        const privateRow = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
          audience: 'private',
        });
        const sharedRow = await recordOne({
          about: 'user',
          relation: 'stated',
          value: 'the team went to a Khalid tribute night after the offsite',
          when: JUN,
          audience: 'shared',
        });
        const unstamped = await recordOne({
          about: 'user',
          relation: 'stated',
          value: 'Khalid concert tickets',
          when: SEP,
        });

        // The contrast, pinned rather than assumed: unscoped, the query
        // reaches all three rows.
        const unscoped = await recall({ query: 'Khalid', limit: 10 });
        expect(unscoped.statements.map((s) => s.id).sort()).toEqual(
          [privateRow.id, sharedRow.id, unstamped.id].sort(),
        );

        const out = await recall({ query: 'Khalid', limit: 10, audience: 'shared' });
        expect(out.statements.map((s) => s.id)).toEqual([sharedRow.id]);

        // History mode runs the same scoped channels.
        const history = await recall({
          query: 'Khalid',
          limit: 10,
          audience: 'shared',
          activeOnly: false,
        });
        expect(history.statements.map((s) => s.id)).toEqual([sharedRow.id]);
      });

      // `'private'` is not a spelling of "everything not shared" — see
      // RecallInput.audience — and the rest would widen a read the caller
      // believed it had narrowed.
      it.each(['private', '', 'SHARED', 1, null])('recall rejects audience %j', async (audience) => {
        await expectCode('invalid-payload', () =>
          bus.call('memory:facts:recall', makeCtx(), { about: 'user', limit: 10, audience }),
        );
      });

      it('omitting audience recalls every row as before', async () => {
        const shared = await recordOne({
          about: 'user',
          relation: 'uses_tool',
          value: 'Jira',
          when: JAN,
          audience: 'shared',
        });
        const privateRow = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Paris',
          when: JUN,
          audience: 'private',
        });
        const unstamped = await recordOne({
          about: 'user',
          relation: 'likes_food',
          value: 'ramen',
          when: SEP,
        });

        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements.map((r) => r.id)).toEqual([unstamped.id, privateRow.id, shared.id]);
      });
    });

    describe('kind — the extractor\'s classification, verbatim', () => {
      it.each(['world', 'experience', 'observation', 'opinion'] as const)(
        'round-trips `%s` through record, listing recall, and dedup replay',
        async (kind) => {
          const written = await recordOne({
            about: 'user',
            relation: 'stated',
            value: `kind-${kind}`,
            when: JAN,
            kind,
          });
          expect(written.kind).toBe(kind);

          const out = await recall({ about: 'user', limit: 10 });
          expect(out.statements[0]!.kind).toBe(kind);

          const replayed = await record({
            batchKey: `kind-replay-${kind}`,
            statements: [
              { about: 'user', relation: 'stated', value: `kind-${kind}`, when: JAN, kind },
            ],
          });
          const again = await record({
            batchKey: `kind-replay-${kind}`,
            statements: [
              { about: 'user', relation: 'stated', value: `kind-${kind}`, when: JAN, kind },
            ],
          });
          expect(again.records.map((r) => r.id)).toEqual(replayed.records.map((r) => r.id));
          expect(again.records[0]!.kind).toBe(kind);
        },
      );

      it('omits `kind` entirely on a row that never carried one', async () => {
        const written = await recordOne({
          about: 'user',
          relation: 'stated',
          value: 'hello',
          when: JAN,
        });
        expect(written).not.toHaveProperty('kind');

        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements[0]).not.toHaveProperty('kind');
      });

      it.each(['nonsense', '', 'World', 'null'])('rejects kind `%s`', async (kind) => {
        await expectCode('invalid-payload', () =>
          record({
            statements: [
              {
                about: 'user',
                relation: 'stated',
                value: 'hello',
                when: JAN,
                kind: kind as 'world',
              },
            ],
          }),
        );
      });
    });

    describe('owner scope (ownerUserId)', () => {
      const OWNER_A = 'owner-alice';
      const OWNER_B = 'owner-bob';
      const team = makeCtx('team-agent', 'whoever');

      /** A's row and B's row in one tenant, neither slotted, so neither closes the other. */
      async function twoOwners(): Promise<{ a: RecordedStatement; b: RecordedStatement }> {
        const a = await recordOne(
          {
            about: 'user',
            relation: 'likes_artist',
            value: 'Khalid',
            when: JAN,
            ownerUserId: OWNER_A,
          },
          team,
        );
        const b = await recordOne(
          {
            about: 'user',
            relation: 'likes_artist',
            value: 'Sade',
            when: JUN,
            ownerUserId: OWNER_B,
          },
          team,
        );
        return { a, b };
      }

      it('scopes the listing to one owner, and returns every owner when omitted', async () => {
        await twoOwners();

        const scopedA = await recall({ about: 'user', limit: 10, ownerUserId: OWNER_A }, team);
        expect(scopedA.statements.map((s) => s.value)).toEqual(['Khalid']);

        const scopedB = await recall({ about: 'user', limit: 10, ownerUserId: OWNER_B }, team);
        expect(scopedB.statements.map((s) => s.value)).toEqual(['Sade']);

        // Omitted — unchanged behaviour, both owners' rows.
        const unscoped = await recall({ about: 'user', limit: 10 }, team);
        expect(unscoped.statements.map((s) => s.value).sort()).toEqual(['Khalid', 'Sade']);
      });

      // The push-down case, and the reason the predicate cannot live in
      // application code. B's row is NEWER, so it wins the recency order: a
      // `limit: 1` read that took the top row first and applied the owner
      // filter afterwards would hand A an EMPTY answer while A's row sat there
      // perfectly visible. Design §6.1: "Never post-filter a widened pool."
      it('counts `limit` against the owner-scoped rows, not a widened pool', async () => {
        const { a } = await twoOwners();

        const scopedA = await recall({ about: 'user', limit: 1, ownerUserId: OWNER_A }, team);
        expect(scopedA.statements.map((s) => s.id)).toEqual([a.id]);
      });

      // Same isolation on the `query` path. Both rows carry the SAME text, so
      // ranking cannot be what separates them — only the scope can. Note this
      // also covers the query-INDEPENDENT temporal channel, which admits the
      // tenant's recent rows whatever the query says and would leak B's row
      // into A's answer all by itself if it were left unscoped.
      it('scopes a `query` recall the same way', async (t) => {
        needsFusion(t);
        const a = await recordOne(
          {
            about: 'user',
            relation: 'likes_artist',
            value: 'Khalid',
            when: JAN,
            ownerUserId: OWNER_A,
          },
          team,
        );
        const b = await recordOne(
          {
            about: 'user',
            relation: 'likes_artist',
            value: 'Khalid',
            when: JUN,
            ownerUserId: OWNER_B,
          },
          team,
        );

        const scopedA = await recall(
          { query: 'likes artist Khalid', limit: 10, ownerUserId: OWNER_A },
          team,
        );
        expect(scopedA.statements.map((s) => s.id)).toEqual([a.id]);

        const scopedB = await recall(
          { query: 'likes artist Khalid', limit: 10, ownerUserId: OWNER_B },
          team,
        );
        expect(scopedB.statements.map((s) => s.id)).toEqual([b.id]);

        const unscoped = await recall({ query: 'likes artist Khalid', limit: 10 }, team);
        expect(unscoped.statements.map((s) => s.id).sort()).toEqual([a.id, b.id].sort());
      });

      // Unowned is not provably yours. A row nobody stamped is invisible to an
      // owner-scoped read — fail-closed (Invariant 5) — and still perfectly
      // visible to the unscoped one, which is what keeps it a scoping rule
      // rather than a data-loss bug.
      it('hides an UNOWNED row from an owner-scoped read, and still returns it unscoped', async () => {
        const unowned = await recordOne(
          { about: 'user', relation: 'likes_artist', value: 'Nobody', when: JAN },
          team,
        );

        const scoped = await recall({ about: 'user', limit: 10, ownerUserId: OWNER_A }, team);
        expect(scoped.statements).toHaveLength(0);

        const unscoped = await recall({ about: 'user', limit: 10 }, team);
        expect(unscoped.statements.map((s) => s.id)).toEqual([unowned.id]);
      });

      it("refuses a foreign-OWNER id — closes nothing, and the row is still active", async () => {
        const { a } = await twoOwners();

        const result = await supersede([a.id], team, OWNER_B);
        // Refused == not closed. Absent from `closed`, nothing thrown — the
        // same shape a foreign-TENANT id already has.
        expect(result.closed).toEqual([]);

        const stillThere = await recall({ about: 'user', limit: 10, ownerUserId: OWNER_A }, team);
        expect(stillThere.statements.map((s) => s.id)).toEqual([a.id]);
      });

      it('closes the id when the owner matches', async () => {
        const { a } = await twoOwners();

        const result = await supersede([a.id], team, OWNER_A);
        expect(result.closed).toEqual([a.id]);

        const gone = await recall({ about: 'user', limit: 10, ownerUserId: OWNER_A }, team);
        expect(gone.statements).toHaveLength(0);
      });

      // Tenant beats owner: the two predicates are ANDed, so knowing (or
      // guessing) the right owner buys no reach across the tenant boundary.
      it('still refuses a foreign-TENANT id even when the owner matches', async () => {
        const otherTenant = makeCtx('other-agent', 'whoever');
        const { a } = await twoOwners();

        const result = await supersede([a.id], otherTenant, OWNER_A);
        expect(result.closed).toEqual([]);

        const stillThere = await recall({ about: 'user', limit: 10, ownerUserId: OWNER_A }, team);
        expect(stillThere.statements.map((s) => s.id)).toEqual([a.id]);
      });
    });

    describe('fact text write grammar', () => {
      const limits = [['about', 1024], ['relation', 1024], ['value', 8192], ['slot', 256]] as const;
      const controls = [
        ...Array.from({ length: 0x20 }, (_, code) => code),
        ...Array.from({ length: 0x21 }, (_, index) => 0x7f + index),
      ];
      const base: FactStatementInput = {
        about: 'user', relation: 'r', value: 'v', when: JAN, slot: 'text-slot',
      };

      for (const [field, max] of limits) {
        it(`${field}: rejects forbidden C0/C1 characters without storing a row`, async () => {
          for (const code of controls) {
            if (field === 'value' && (code === 0x09 || code === 0x0a)) continue;
            await expectCode('invalid-payload', () => record({
              statements: [{ ...base, [field]: `prefix${String.fromCharCode(code)}suffix` }],
            }));
          }
          expect((await recall({ activeOnly: false, limit: 200 })).statements).toEqual([]);
        });

        it(`${field}: rejects text beyond the UTF-16 limit`, async () => {
          for (const text of ['a'.repeat(max + 1), '\u{10400}'.repeat(max / 2) + 'x']) {
            await expectCode('invalid-payload', () => record({ statements: [{ ...base, [field]: text }] }));
          }
          expect((await recall({ activeOnly: false, limit: 200 })).statements).toEqual([]);
        });

        it(`${field}: compatibility: preserves text at the UTF-16 limit`, async () => {
          const text = '\u{10400}'.repeat(max / 2);
          const written = await recordOne({ ...base, [field]: text });
          const rows = (await recall({ activeOnly: false, limit: 200 })).statements;
          expect(rows).toHaveLength(1);
          expect(rows[0]).toMatchObject({ id: written.id, [field]: text });
        });
      }

      it('compatibility: preserves Unicode, whitespace and free-text punctuation', async () => {
        const statement: FactStatementInput = {
          about: '  São 東京 | "quoted" \\ \u{10400}  ',
          relation: '  enjoys a/b | "AND" \\ reading  ',
          value: '  first\tcolumn\nnext | "quoted" \\ café \u{10400}  ',
          slot: '  custom slot | a/b \u{10400}  ',
          when: JAN,
        };
        const written = await recordOne(statement);
        expect((await recall({ activeOnly: false, limit: 200 })).statements).toEqual([
          expect.objectContaining({ ...statement, id: written.id }),
        ]);
      });

      it('rejects a later bad text field atomically and leaves the batch key retryable', async () => {
        const batchKey = 'invalid-text-batch';
        await expectCode('invalid-payload', () => record({
          batchKey,
          statements: [base, { ...base, value: `prefix${String.fromCharCode(0)}suffix` }],
        }));
        expect((await recall({ activeOnly: false, limit: 200 })).statements).toEqual([]);
        expect((await record({ batchKey, statements: [base] })).records).toHaveLength(1);
      });

      it('reindex rejects forbidden controls in new slots without resolving a pending row', async () => {
        const pending = await recordOne({ ...base, slot: PENDING_SLOT });
        for (const code of controls) {
          await expectCode('invalid-payload', () => reindex({
            slots: [{ id: pending.id, slot: `prefix${String.fromCharCode(code)}suffix` }],
          }));
        }
        const rows = (await recall({ activeOnly: false, limit: 200 })).statements;
        expect(rows).toHaveLength(1);
        expect(rows[0]!.slot).toBe(PENDING_SLOT);
        expect((await reindex()).pending).toBe(1);
      });

      it('reindex rejects an overlong new slot', async () => {
        const pending = await recordOne({ ...base, slot: PENDING_SLOT });
        await expectCode('invalid-payload', () => reindex({
          slots: [{ id: pending.id, slot: 'a'.repeat(257) }],
        }));
        expect((await recall({ activeOnly: false, limit: 200 })).statements[0]!.slot).toBe(PENDING_SLOT);
      });

      it('reindex compatibility: preserves a new slot at the exact UTF-16 limit', async () => {
        const pending = await recordOne({ ...base, slot: PENDING_SLOT });
        const slot = '\u{10400}'.repeat(128);
        expect((await reindex({ slots: [{ id: pending.id, slot }] })).resolved).toBe(1);
        expect((await recall({ activeOnly: false, limit: 200 })).statements[0]!.slot).toBe(slot);
      });

      it('reindex validates all new slots before resolving any of them', async () => {
        const first = await recordOne({ ...base, slot: PENDING_SLOT });
        const second = await recordOne({ ...base, value: 'second', slot: PENDING_SLOT });
        await expectCode('invalid-payload', () => reindex({
          slots: [
            { id: first.id, slot: 'valid-slot' },
            { id: second.id, slot: `bad${String.fromCharCode(0)}slot` },
          ],
        }));
        const rows = (await recall({ activeOnly: false, limit: 200 })).statements;
        expect(rows).toHaveLength(2);
        expect(rows.every((row) => row.slot === PENDING_SLOT)).toBe(true);
        expect((await reindex()).pending).toBe(2);
      });
    });

    // -----------------------------------------------------------------------
    // invalid-payload rejection at the boundary
    // -----------------------------------------------------------------------
    describe('invalid-payload rejection', () => {
      it('rejects non-positive limit on recall with PluginError code invalid-payload', async () => {
        const expectInvalid = async (limit: number): Promise<void> => {
          try {
            await bus.call('memory:facts:recall', makeCtx(), { about: 'user', limit });
            throw new Error(`expected memory:facts:recall to reject for limit=${limit}`);
          } catch (err) {
            expect(err).toBeInstanceOf(Error);
            expect((err as { code?: string }).code).toBe('invalid-payload');
          }
        };
        await expectInvalid(0);
        await expectInvalid(-5);
      });

      it('rejects a statement missing a required field with PluginError code invalid-payload', async () => {
        try {
          await bus.call('memory:facts:record', makeCtx(), {
            statements: [{ about: 'user', relation: 'lives_in', when: JAN }],
          });
          throw new Error('expected memory:facts:record to reject a statement missing `value`');
        } catch (err) {
          expect(err).toBeInstanceOf(Error);
          expect((err as { code?: string }).code).toBe('invalid-payload');
        }
      });

      it('rejects a statement whose `when` is not a parseable instant', async () => {
        try {
          await bus.call('memory:facts:record', makeCtx(), {
            statements: [
              { about: 'user', relation: 'lives_in', value: 'Boston', when: 'not a date' },
            ],
          });
          throw new Error('expected memory:facts:record to reject an unparseable `when`');
        } catch (err) {
          expect(err).toBeInstanceOf(Error);
          expect((err as { code?: string }).code).toBe('invalid-payload');
        }
      });

      it('rejects a `when` with no explicit Z/offset — bare local time is a TZ-shift footgun', async () => {
        // Regression guard: `Date.parse` alone ACCEPTS this (as host-local
        // time), which would silently shift the stored instant by the
        // server's timezone. A test asserting only 'not a date' rejects
        // does not exercise this branch — Date.parse already rejects that
        // string on its own, so it passes with or without the offset check.
        try {
          await bus.call('memory:facts:record', makeCtx(), {
            statements: [
              { about: 'user', relation: 'lives_in', value: 'Boston', when: '2023-06-01T12:00:00' },
            ],
          });
          throw new Error('expected memory:facts:record to reject an offsetless `when`');
        } catch (err) {
          expect(err).toBeInstanceOf(Error);
          expect((err as { code?: string }).code).toBe('invalid-payload');
        }
      });

      it('accepts a `when` with an explicit non-Z offset, normalized to the equivalent UTC instant', async () => {
        const recorded = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: '2023-06-01T12:00:00+05:30',
        });
        expect(recorded.when).toBe('2023-06-01T06:30:00.000Z');
      });

      it('recall rejects a non-boolean `activeOnly`', async () => {
        try {
          await recall({ activeOnly: 'true' as unknown as boolean, limit: 10 });
          throw new Error('expected memory:facts:recall to reject a non-boolean activeOnly');
        } catch (err) {
          expect(err).toBeInstanceOf(Error);
          expect((err as { code?: string }).code).toBe('invalid-payload');
        }
      });

      // Only for a backend WITHOUT fusion recall. The alternative — dropping
      // the assertion once the first engine implements `query` — would lose
      // the guarantee for the engine that still doesn't, which is the one that
      // needs it: a backend that quietly ignored `query` would answer a search
      // with an unfiltered listing and look fine.
      it('recall rejects `query` on a backend without fusion recall', async (t) => {
        needsNoFusion(t);
        try {
          await recall({ query: 'anything', limit: 10 });
          throw new Error('expected memory:facts:recall to reject a `query`');
        } catch (err) {
          expect(err).toBeInstanceOf(Error);
          expect((err as { code?: string }).code).toBe('invalid-payload');
        }
      });

      it('record rejects a non-string batchKey', async () => {
        await expectCode('invalid-payload', () =>
          bus.call('memory:facts:record', makeCtx(), {
            batchKey: 7,
            statements: [{ about: 'user', relation: 'likes_artist', value: 'Khalid', when: JAN }],
          }),
        );
      });

      // An empty key is NOT "no key": it is a perfectly storable value that
      // would pool every accidentally-empty-keyed batch into one dedup bucket,
      // so the second such call would silently record nothing.
      it('record rejects an EMPTY batchKey rather than treating it as absent', async () => {
        await expectCode('invalid-payload', () =>
          record({
            batchKey: '',
            statements: [{ about: 'user', relation: 'likes_artist', value: 'Khalid', when: JAN }],
          }),
        );
      });

      // Same argument as the empty `batchKey` and the empty `query`, and it
      // matters more here because this one is a SECURITY scope: `''` is falsy
      // in JS but a perfectly good column value, so a backend that treated it
      // as "absent" would answer a caller who asked to be scoped with the
      // whole tenant — silently widening a read the caller believed it had
      // narrowed. Rejecting is the only answer the caller can detect.
      it('recall rejects an EMPTY ownerUserId rather than treating it as absent', async () => {
        await expectCode('invalid-payload', () => recall({ limit: 10, ownerUserId: '' }));
      });

      it('recall rejects a non-string ownerUserId', async () => {
        await expectCode('invalid-payload', () =>
          bus.call('memory:facts:recall', makeCtx(), { limit: 10, ownerUserId: 7 }),
        );
      });

      it('supersede rejects an EMPTY ownerUserId rather than treating it as absent', async () => {
        await expectCode('invalid-payload', () => supersede([], makeCtx(), ''));
      });

      it('supersede rejects a non-string ownerUserId', async () => {
        await expectCode('invalid-payload', () =>
          bus.call('memory:facts:supersede', makeCtx(), { ids: [], ownerUserId: 7 }),
        );
      });
    });

    // -----------------------------------------------------------------------
    // memory:facts:recall — activeOnly: false is history mode (design §4.2)
    // -----------------------------------------------------------------------
    describe('memory:facts:recall — activeOnly: false (history)', () => {
      it('activeOnly: true is explicitly equivalent to omitting it', async () => {
        await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
        });

        const omitted = await recall({ about: 'user', limit: 10 });
        const explicitTrue = await recall({ about: 'user', limit: 10, activeOnly: true });
        expect(explicitTrue.statements.map((s) => s.value)).toEqual(
          omitted.statements.map((s) => s.value),
        );
        expect(explicitTrue.statements.map((s) => s.value)).toEqual(['Seattle']);
      });

      it('default recall returns only the active row; activeOnly: false returns both, the closed one carrying until + closedBy', async () => {
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
        });
        expect(seattle.closes).toEqual([boston.id]);

        const activeOnly = await recall({ about: 'user', limit: 10 });
        expect(activeOnly.statements.map((s) => s.value)).toEqual(['Seattle']);

        const history = await recall({ about: 'user', limit: 10, activeOnly: false });
        expect(history.statements.map((s) => s.value).sort()).toEqual(['Boston', 'Seattle']);

        const bostonRecord = history.statements.find((s) => s.id === boston.id);
        expect(bostonRecord?.until).toBeDefined();
        expect(bostonRecord?.closedBy).toBe(seattle.id);

        const seattleRecord = history.statements.find((s) => s.id === seattle.id);
        expect(seattleRecord?.until).toBeUndefined();
        expect(seattleRecord?.closedBy).toBeUndefined();
      });

      it('history includes an explicitly superseded row, with until set and closedBy ABSENT — that is what distinguishes a retraction from a rule-closure', async () => {
        const rec = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
        });
        expect((await supersede([rec.id])).closed).toEqual([rec.id]);

        const activeOnly = await recall({ about: 'user', limit: 10 });
        expect(activeOnly.statements.map((s) => s.id)).not.toContain(rec.id);

        const history = await recall({ about: 'user', limit: 10, activeOnly: false });
        const retracted = history.statements.find((s) => s.id === rec.id);
        expect(retracted).toBeDefined();
        expect(retracted?.until).toBeDefined();
        expect(retracted?.closedBy).toBeUndefined();
      });

      it('activeOnly: false still honours `about` filtering, the limit clamp, and tenant scoping', async () => {
        const ctxA = makeCtx('agent-a', 'user-a');
        const ctxB = makeCtx('agent-b', 'user-b');

        const boston = await recordOne(
          { about: 'user', relation: 'lives_in', value: 'Boston', when: JAN, slot: 'lives_in' },
          ctxA,
        );
        await recordOne(
          { about: 'user', relation: 'lives_in', value: 'Seattle', when: JUN, slot: 'lives_in' },
          ctxA,
        );
        await recordOne(
          { about: 'alice', relation: 'lives_in', value: 'Denver', when: JAN, slot: 'lives_in' },
          ctxA,
        );
        await recordOne(
          { about: 'user', relation: 'lives_in', value: 'Portland', when: JAN, slot: 'lives_in' },
          ctxB,
        );

        // `about` filtering: only `user`'s two rows, never `alice`'s.
        const aboutFiltered = await recall({ about: 'user', limit: 10, activeOnly: false }, ctxA);
        expect(aboutFiltered.statements.map((s) => s.value).sort()).toEqual(['Boston', 'Seattle']);

        // limit clamp: two rows exist for `user`, cap at 1.
        const limited = await recall({ about: 'user', limit: 1, activeOnly: false }, ctxA);
        expect(limited.statements).toHaveLength(1);

        // tenant scoping: agent B never sees agent A's closed Boston row —
        // or any of agent A's rows at all.
        const crossTenant = await recall({ about: 'user', limit: 10, activeOnly: false }, ctxB);
        expect(crossTenant.statements.map((s) => s.id)).not.toContain(boston.id);
        expect(crossTenant.statements.map((s) => s.value)).toEqual(['Portland']);
      });

      it('after teardown, recall with activeOnly: false rejects store-unavailable rather than resolving []', async () => {
        await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
        });
        // Tear the store down mid-test, same pattern as the dedicated
        // "store unavailable" describe below (disarm the shared afterEach —
        // the store is already gone).
        const close = teardown;
        teardown = async () => {};
        await close();

        let resolvedTo: RecallOutput | undefined;
        let caught: unknown;
        try {
          resolvedTo = await recall({ about: 'user', limit: 10, activeOnly: false });
        } catch (err) {
          caught = err;
        }
        expect(resolvedTo).toBeUndefined();
        expect(caught).toBeInstanceOf(Error);
        expect((caught as { code?: string }).code).toBe('store-unavailable');
      });
    });

    // -----------------------------------------------------------------------
    // memory:facts:recall — degraded (design §4.4, the `pending` flag)
    // -----------------------------------------------------------------------
    describe('memory:facts:recall — degraded', () => {
      it('is [] on a clean tenant, flags [\'pending\'] once a pending row exists, and drops back to [] once reindex resolves it', async () => {
        // Before: an ordinary resolved-slot row is not degraded. This is the
        // "before" half of the transition — asserted alone it would pass
        // against the OLD hardcoded `degraded: []` too, so it only earns its
        // place here, as the baseline the next two assertions move away from.
        await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        const clean = await recall({ about: 'user', limit: 10 });
        expect(clean.degraded).toEqual([]);

        // A pending row appears — the tenant's answers are now degraded.
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: PENDING_SLOT,
        });
        const duringPending = await recall({ about: 'user', limit: 10 });
        expect(duringPending.degraded).toEqual(['pending']);

        // Draining it through reindex clears the flag again.
        const drain = await reindex({ slots: [{ id: seattle.id, slot: 'lives_in' }] });
        expect(drain.resolved).toBe(1);
        const afterDrain = await recall({ about: 'user', limit: 10 });
        expect(afterDrain.degraded).toEqual([]);
      });

      it("is per-tenant — agent A's pending row does not flag agent B's recall", async () => {
        const ctxA = makeCtx('agent-a', 'user-a');
        const ctxB = makeCtx('agent-b', 'user-b');

        await recordOne(
          { about: 'user', relation: 'lives_in', value: 'Boston', when: JAN, slot: PENDING_SLOT },
          ctxA,
        );
        await recordOne(
          { about: 'user', relation: 'lives_in', value: 'Denver', when: JAN, slot: 'lives_in' },
          ctxB,
        );

        const outA = await recall({ about: 'user', limit: 10 }, ctxA);
        expect(outA.degraded).toEqual(['pending']);

        const outB = await recall({ about: 'user', limit: 10 }, ctxB);
        expect(outB.degraded).toEqual([]);
      });
    });

    // -----------------------------------------------------------------------
    // memory:facts:recall — `query` is ranked retrieval (design §2.3)
    // -----------------------------------------------------------------------
    //
    // Everything in here is gated on `capabilities.fusionRecall`, and
    // everything in here is deliberately backend-AGNOSTIC: no payload, no
    // assertion and no fixture below mentions a lexical index, a vector, a
    // score function or a fusion constant. What the contract can see is the
    // ANSWER — which rows come back, in what order, under which filters — and
    // that is the only part two engines built on different machinery can be
    // held to identically (Invariant 1).
    //
    // The property that makes these cases worth writing: the pre-fusion engine
    // answers `recall` as a filtered listing ordered by recency. Every case
    // below is built so the recency answer is a DIFFERENT answer — a different
    // ROW FIRST, and where the filters allow it a different row SET — so none
    // of them can pass by accident on a backend that took `query` and ignored
    // it. Order carries most of that weight because the temporal channel
    // admits candidates the query never reached (see the block further down),
    // so "the irrelevant row is absent" is not available as an assertion.
    describe('memory:facts:recall — query (fusion recall)', () => {
      // A fixture whose relevance order and recency order are opposites: the
      // only row mentioning Khalid is the OLDEST, so recency ranks it last.
      const KHALID: FactStatementInput = {
        about: 'user',
        relation: 'likes_artist',
        value: 'Khalid',
        when: JAN,
      };
      const BOSTON: FactStatementInput = {
        about: 'user',
        relation: 'lives_in',
        value: 'Boston',
        when: JUN,
      };
      const ACME: FactStatementInput = {
        about: 'user',
        relation: 'works_at',
        value: 'Acme',
        when: SEP,
      };

      it('ranks by relevance, NOT by the recency order the filtered listing uses', async (t) => {
        needsFusion(t);
        await record({ statements: [KHALID, BOSTON, ACME] });

        // Pin the contrast inside the test rather than asserting it from
        // memory: the listing really does put the Khalid row LAST, so a
        // `query` answer that merely re-ran the listing cannot pass below.
        const listing = await recall({ about: 'user', limit: 10 });
        expect(listing.statements.map((s) => s.value)).toEqual(['Acme', 'Boston', 'Khalid']);

        const queried = await recall({ query: 'Khalid', limit: 10 });
        expect(queried.statements[0]?.value).toBe('Khalid');
      });

      // There is deliberately NO "a term nothing matches returns []" case, and
      // this comment exists so nobody re-adds the obvious one.
      //
      // The temporal channel ADMITS candidates — it is query-independent, so
      // it contributes the tenant's most recent rows to every fusion whether
      // or not any relevance channel hit. A query matching nothing therefore
      // returns recent rows, not an empty answer. That is `dem-memory`'s
      // measured behaviour, and the whole point of the ladder is that rung 4
      // re-measures what rung 1 measured: an unmeasured retrieval change made
      // by fiat here would make that number answer a different question.
      // (`.claude/memory/decisions/2026-09-19-TASK-434.md` records the
      // argument, including the product objection — "memory has nothing about
      // that" beats fifteen unrelated recent facts as hallucination fuel —
      // which is filed to be settled by rung 4's numbers, not by assertion.)
      //
      // What still discriminates a working `query` from an ignored one is
      // ORDER, which is why every case below asserts position rather than
      // membership.

      it('treats a "-"-prefixed token as a literal term, not as boolean NOT', async (t) => {
        needsFusion(t);
        // Query text is untrusted — it reaches the engine as model or user
        // input through `@ax/memory` — and a full-text parser that honours
        // operators in raw input INVERTS this query: `-graduated` matches
        // every row LACKING the term, so the answer becomes the unrelated row
        // and the relevant one disappears. Mirrors
        // `memory-strata-index-contract`'s Test 8c, which pinned the same class
        // on the document index until TASK-608 deleted it.
        const graduated = await recordOne({
          about: 'user',
          relation: 'stated',
          value: 'The user graduated with honors',
          when: JAN,
        });
        // A distractor, and a NEWER one, so recency and relevance disagree.
        // Its id is deliberately not captured: the assertion below is about
        // order, and the temporal channel admits this row either way (see the
        // block above), so "where is pasta" is not a question the contract can
        // answer identically on both models.
        await recordOne({
          about: 'user',
          relation: 'stated',
          value: 'A completely unrelated note about pasta',
          when: SEP,
        });

        const out = await recall({ query: 'zzq_absent_term -graduated', limit: 10 });
        const ids = out.statements.map((s) => s.id);
        expect(ids).toContain(graduated.id);
        // ORDERING, not exclusion. The pasta row is in the answer either way —
        // the temporal channel admits it as one of the tenant's two rows (see
        // the block above) — so "it isn't there" cannot be the assertion. What
        // the leaked-NOT reading CANNOT produce is this order: under boolean
        // NOT the only relevance hit is the pasta row, and it is also the
        // newer of the two, so it would lead on both channels at once.
        expect(out.statements[0]?.id).toBe(graduated.id);
      });

      it('still applies the activeOnly filter — default hides a closed row, activeOnly: false returns it with until + closedBy', async (t) => {
        needsFusion(t);
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
        });
        expect(seattle.closes).toEqual([boston.id]);

        // The query reaches BOTH rows, so anything missing from the default
        // answer was dropped by the validity filter and not by the ranking.
        // Worth a case of its own because a candidate channel that cannot take
        // arbitrary predicates has to be validity-filtered afterwards, in
        // application code — exactly the step that gets forgotten.
        const active = await recall({ query: 'Boston Seattle', limit: 10 });
        expect(active.statements.map((s) => s.id)).toEqual([seattle.id]);

        const history = await recall({ query: 'Boston Seattle', limit: 10, activeOnly: false });
        const ids = history.statements.map((s) => s.id);
        expect(ids).toContain(boston.id);
        expect(ids).toContain(seattle.id);
        const closed = history.statements.find((s) => s.id === boston.id);
        expect(closed?.until).toBeDefined();
        expect(closed?.closedBy).toBe(seattle.id);
      });

      it("is tenant-scoped — agent A's query never reaches agent B's identical row", async (t) => {
        needsFusion(t);
        const ctxA = makeCtx('agent-a', 'user-a');
        const ctxB = makeCtx('agent-b', 'user-b');

        // Same text on both sides, so a leaked answer is unmistakable: only
        // the id tells them apart, and a pooled index would return both.
        const a = await recordOne(KHALID, ctxA);
        const b = await recordOne(KHALID, ctxB);

        const outA = await recall({ query: 'Khalid', limit: 10 }, ctxA);
        expect(outA.statements.map((s) => s.id)).toEqual([a.id]);
        const outB = await recall({ query: 'Khalid', limit: 10 }, ctxB);
        expect(outB.statements.map((s) => s.id)).toEqual([b.id]);
      });

      it('partitions a query by agentId ALONE — a second user on the same agent reads it, the same user on another agent does not', async (t) => {
        needsFusion(t);
        const alice = makeCtx('shared-agent', 'user-alice');
        const bob = makeCtx('shared-agent', 'user-bob');
        const otherAgent = makeCtx('other-agent', 'user-alice');

        const rec = await recordOne(KHALID, alice);

        // The same two directions the listing is already held to, restated for
        // the query path: an isolation-only case is satisfied by the WRONG
        // partition (a per-(user, agent) one), so both halves are needed.
        const sameAgent = await recall({ query: 'Khalid', limit: 10 }, bob);
        expect(sameAgent.statements.map((s) => s.id)).toEqual([rec.id]);

        const crossAgent = await recall({ query: 'Khalid', limit: 10 }, otherAgent);
        expect(crossAgent.statements).toEqual([]);
      });

      // Preconditions: the factory registers NO producer at the backend's
      // embedder or reranker hook. That is the default deployment — TASK-434
      // ships the seam, not a provider — and it is the state design §4.4 wants
      // observable rather than silent.
      it("reports degraded ['ranking', 'semantic'] on a query with no embedder or reranker, and neither on an `about`-only listing", async (t) => {
        needsFusion(t);
        await recordOne(KHALID);

        const queried = await recall({ query: 'Khalid', limit: 10 });
        expect([...queried.degraded].sort()).toEqual(['ranking', 'semantic']);

        // An `about`-only listing runs no channels at all, so it has nothing
        // to degrade — flagging it there would be noise, and a caller that
        // reads the flags as "memory is unhealthy" would read it wrong.
        const listing = await recall({ about: 'user', limit: 10 });
        expect(listing.degraded).toEqual([]);
      });

      // The empty-answer carve-out, pinned in the CONTRACT so a second fusion
      // backend cannot diverge on it silently. Without this case the suite
      // stays green whether a backend raises `'ranking'` on an empty answer or
      // not — every other fusion case records a row first, so none of them
      // ever exercises an empty pool — and TASK-457 would be free to implement
      // it from the flag's one-line description and disagree with sqlite on
      // day one of every deployment (Invariant 4: the two engines must not
      // differ in ways the contract cannot see).
      it("does not raise 'ranking' on an empty answer, but still raises 'semantic'", async (t) => {
        needsFusion(t);

        // Deliberately record NOTHING. This is the day-one state of every
        // deployment, not an edge case.
        const empty = await recall({ query: 'Khalid', limit: 10 });
        expect(empty.statements).toEqual([]);

        // Nothing to rank: the reranker is never reached, so nothing was lost
        // and there is nothing to report.
        expect(empty.degraded).not.toContain('ranking');

        // ...but the dense channel IS reported absent, and the asymmetry is
        // the point: embedding is store-independent (the QUERY is embedded, so
        // the missing producer really did cost the answer a channel), while
        // reranking is pool-dependent. A backend that reports both, or
        // neither, has got one of the two wrong.
        expect(empty.degraded).toContain('semantic');
      });

      it('accumulates the query flags ALONGSIDE pending rather than replacing them', async (t) => {
        needsFusion(t);
        await recordOne(KHALID);
        await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: PENDING_SLOT,
        });

        // `recall` assembles ONE array from independent probes (Invariant 4);
        // an implementation that returned the fusion flags instead of the
        // pending one would lose a signal the caller already depends on.
        const queried = await recall({ query: 'Khalid', limit: 10 });
        expect([...queried.degraded].sort()).toEqual(['pending', 'ranking', 'semantic']);
      });
    });

    // -----------------------------------------------------------------------
    // A failed store is an ERROR, never a quiet empty answer (design §4.4)
    // -----------------------------------------------------------------------
    describe('store unavailable', () => {
      // Each case tears the store down MID-TEST, so the shared afterEach must
      // not run the backend's teardown a second time — not every backend
      // promises that is safe. Disarm it here; the store is already gone.
      async function closeTheStore(): Promise<void> {
        const close = teardown;
        teardown = async () => {};
        await close();
      }

      it('rejects record / supersede / clear with store-unavailable once the store is closed', async () => {
        // Prove the store WAS working first, so a failure below is about the
        // closure and not about a backend that never came up.
        const rec = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
        });
        await closeTheStore();

        await expectCode('store-unavailable', () =>
          record({
            statements: [{ about: 'user', relation: 'lives_in', value: 'Boston', when: JAN }],
          }),
        );
        await expectCode('store-unavailable', () => supersede([rec.id]));
        await expectCode('store-unavailable', () => clear());
      });

      // The whole point of the case: `{ statements: [] }` and "the memory was
      // unreachable" render identically to a model, and one of them is a lie.
      // An empty table is a valid answer; a failed store is not.
      it('makes recall REJECT rather than resolve to an empty result set', async () => {
        await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
        });
        await closeTheStore();

        let resolvedTo: RecallOutput | undefined;
        let caught: unknown;
        try {
          resolvedTo = await recall({ about: 'user', limit: 10 });
        } catch (err) {
          caught = err;
        }
        expect(resolvedTo).toBeUndefined();
        expect(caught).toBeInstanceOf(Error);
        expect((caught as { code?: string }).code).toBe('store-unavailable');
      });

      // `reindex` has the same problem `recall` does: `{ resolved: 0,
      // resettled: [], pending: 0, degraded: [] }` is a perfectly plausible
      // answer for a clean tenant, so a store outage that came back as that
      // would read as "nothing left to drain" — and the drain would stop.
      it('rejects reindex with store-unavailable rather than reporting an empty drain', async () => {
        const rec = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: PENDING_SLOT,
        });
        await closeTheStore();

        let resolvedTo: ReindexOutput | undefined;
        let caught: unknown;
        try {
          resolvedTo = await reindex();
        } catch (err) {
          caught = err;
        }
        expect(resolvedTo).toBeUndefined();
        expect((caught as { code?: string }).code).toBe('store-unavailable');

        await expectCode('store-unavailable', () =>
          reindex({ slots: [{ id: rec.id, slot: 'lives_in' }] }),
        );
      });

      // Validation has to run BEFORE the store is touched, or a caller with a
      // malformed payload gets told to go investigate an outage that isn't
      // theirs. `invalid-payload` outranks `store-unavailable`.
      it('still reports a malformed payload as invalid-payload, not as store-unavailable', async () => {
        await closeTheStore();

        await expectCode('invalid-payload', () => recall({ about: 'user', limit: 0 }));
        await expectCode('invalid-payload', () =>
          record({ statements: [{ about: '', relation: 'r', value: 'v', when: JAN }] }),
        );
        await expectCode('invalid-payload', () => reindex({ slots: [{ id: '', slot: 'lives_in' }] }));
        for (const field of ['about', 'relation', 'value', 'slot'] as const) {
          await expectCode('invalid-payload', () => record({
            statements: [{ about: 'user', relation: 'r', value: 'v', when: JAN, [field]: `bad${String.fromCharCode(0)}text` }],
          }));
        }
        await expectCode('invalid-payload', () => reindex({
          slots: [{ id: 'x', slot: `bad${String.fromCharCode(0)}slot` }],
        }));
      });
    });

    // -----------------------------------------------------------------------
    // batchKey idempotency + all-or-nothing batches (design §3.5)
    // -----------------------------------------------------------------------
    describe('batch idempotency', () => {
      // Slot-less statements: nothing closes anything, so "how many rows are
      // there" is exactly "how many active rows does recall return".
      const KHALID: FactStatementInput = {
        about: 'user',
        relation: 'likes_artist',
        value: 'Khalid',
        when: JAN,
      };
      const RAMEN: FactStatementInput = {
        about: 'user',
        relation: 'likes_food',
        value: 'ramen',
        when: JAN,
      };

      async function activeCount(ctx = makeCtx()): Promise<number> {
        const out = await recall({ about: 'user', limit: 200 }, ctx);
        return out.statements.length;
      }

      // `chat:end` can fire twice on one conversation (§3.5). Row count alone
      // is a weak assertion — a second call that happened to be a no-op for an
      // unrelated reason satisfies it — so the ids are what is pinned here.
      it('writes nothing and returns the FIRST call\'s ids when a batchKey repeats', async () => {
        const first = await record({ batchKey: 'turn-1', statements: [KHALID, RAMEN] });
        const second = await record({ batchKey: 'turn-1', statements: [KHALID, RAMEN] });

        expect(second.records.map((r) => r.id)).toEqual(first.records.map((r) => r.id));
        expect(await activeCount()).toBe(2);
      });

      // The replay describes the rows that EXIST, in the order they were
      // written — not the order this call happened to pass them in.
      it('replays in the ORIGINAL insertion order even when the retry reorders its statements', async () => {
        const first = await record({ batchKey: 'turn-2', statements: [KHALID, RAMEN] });
        const second = await record({ batchKey: 'turn-2', statements: [RAMEN, KHALID] });

        expect(second.records.map((r) => r.value)).toEqual(['Khalid', 'ramen']);
        expect(second.records.map((r) => r.id)).toEqual(first.records.map((r) => r.id));
        expect(await activeCount()).toBe(2);
      });

      it('rebuilds closes/until/closedBy from the stored rows on a replay', async () => {
        const statements: FactStatementInput[] = [
          { about: 'user', relation: 'lives_in', value: 'Boston', when: JAN, slot: 'lives_in' },
          { about: 'user', relation: 'lives_in', value: 'Seattle', when: JUN, slot: 'lives_in' },
        ];
        const first = await record({ batchKey: 'turn-3', statements });
        expect(first.records[1]!.closes).toEqual([first.records[0]!.id]);

        const replay = await record({ batchKey: 'turn-3', statements });
        expect(replay.records.map((r) => r.id)).toEqual(first.records.map((r) => r.id));
        expect(replay.records[1]!.closes).toEqual([first.records[0]!.id]);
        // Honest difference from the first response: a replay reports the rows
        // as they stand NOW. Boston was closed by Seattle AFTER the first call
        // had already described it, so only the replay can say so.
        expect(replay.records[0]!.until).toBe(JUN);
        expect(replay.records[0]!.closedBy).toBe(first.records[1]!.id);

        const out = await recall({ about: 'user', limit: 200 });
        expect(out.statements.map((s) => s.value)).toEqual(['Seattle']);
      });

      it('does NOT dedup across different batchKeys, identical statements or not', async () => {
        await record({ batchKey: 'turn-a', statements: [KHALID] });
        await record({ batchKey: 'turn-b', statements: [KHALID] });
        expect(await activeCount()).toBe(2);
      });

      it('does NOT dedup when no batchKey is given — every call is a fresh batch', async () => {
        await record({ statements: [KHALID] });
        await record({ statements: [KHALID] });
        expect(await activeCount()).toBe(2);
      });

      it('scopes dedup per tenant — one agent\'s key never consumes another\'s', async () => {
        const ctxA = makeCtx('agent-a', 'user-a');
        const ctxB = makeCtx('agent-b', 'user-b');

        const a1 = await record({ batchKey: 'shared', statements: [KHALID] }, ctxA);
        const b1 = await record({ batchKey: 'shared', statements: [KHALID] }, ctxB);

        // B's write is its own row, not a replay of A's.
        expect(b1.records[0]!.id).not.toBe(a1.records[0]!.id);
        expect(await activeCount(ctxA)).toBe(1);
        expect(await activeCount(ctxB)).toBe(1);

        // ...and B using the key did not consume it for A: A's own retry still
        // dedups to A's original row.
        const a2 = await record({ batchKey: 'shared', statements: [KHALID] }, ctxA);
        expect(a2.records.map((r) => r.id)).toEqual(a1.records.map((r) => r.id));
        expect(await activeCount(ctxA)).toBe(1);
      });

      // All-or-nothing, the payload-validation half: every statement is
      // checked before ANY of them is written, so a bad statement at position
      // 2 cannot leave position 1 behind. (The store-failure half — a batch
      // that dies mid-WRITE — is backend-specific and lives in the backend's
      // own tests, since it takes a forced store fault to reach.)
      it('writes NOTHING when a later statement in the batch is invalid', async () => {
        await expectCode('invalid-payload', () =>
          record({
            batchKey: 'turn-doomed',
            statements: [KHALID, { about: 'user', relation: 'likes_food', value: '', when: JAN }],
          }),
        );
        expect(await activeCount()).toBe(0);

        // And the failed key is not poisoned — a corrected retry under the
        // same key records for real rather than replaying an empty batch.
        const retry = await record({ batchKey: 'turn-doomed', statements: [KHALID, RAMEN] });
        expect(retry.records).toHaveLength(2);
        expect(await activeCount()).toBe(2);
      });
    });

    // -----------------------------------------------------------------------
    // The `pending` slot is INERT — it closes nothing and nothing closes it
    // (design §3.5, task 4)
    // -----------------------------------------------------------------------
    describe('pending slot', () => {
      // The failure this exists to prevent: if `pending` were treated as an
      // ordinary slot string, every undrained fact about the same subject
      // would share one `(about, 'pending')` chain and close the one before
      // it — a `lives_in` guess ending a `works_at` guess purely because
      // neither had been normalized yet. That is MIS-closing, the exact
      // opposite of "pending = under-closing, the safe direction".
      it('lets two pending rows about the same subject coexist, whatever their relations', async () => {
        const lives = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: PENDING_SLOT,
        });
        const works = await recordOne({
          about: 'user',
          relation: 'works_at',
          value: 'Acme',
          when: JUN,
          slot: PENDING_SLOT,
        });

        expect(lives.closes).toEqual([]);
        expect(works.closes).toEqual([]);
        expect(lives.until).toBeUndefined();
        expect(lives.closedBy).toBeUndefined();
        expect(works.until).toBeUndefined();
        expect(works.closedBy).toBeUndefined();

        const out = await recall({ about: 'user', limit: 10 });
        expect(out.statements.map((s) => s.value).sort()).toEqual(['Acme', 'Boston']);
      });

      // Same subject, same relation, so the ONLY thing keeping them apart is
      // that `pending` is inert. Both arrival orders, because rule 1 and
      // rule 2 are different code paths and only one of them fires per order.
      for (const pendingFirst of [true, false]) {
        it(`neither closes the other when a pending row meets a real-slot row (pending ${
          pendingFirst ? 'first' : 'second'
        })`, async () => {
          const pendingStatement: FactStatementInput = {
            about: 'user',
            relation: 'lives_in',
            value: 'Boston',
            when: pendingFirst ? JAN : SEP,
            slot: PENDING_SLOT,
          };
          const realStatement: FactStatementInput = {
            about: 'user',
            relation: 'lives_in',
            value: 'Seattle',
            when: pendingFirst ? SEP : JAN,
            slot: 'lives_in',
          };

          const first = await recordOne(pendingFirst ? pendingStatement : realStatement);
          const second = await recordOne(pendingFirst ? realStatement : pendingStatement);

          expect(first.closes).toEqual([]);
          expect(second.closes).toEqual([]);
          expect(first.until).toBeUndefined();
          expect(first.closedBy).toBeUndefined();
          expect(second.until).toBeUndefined();
          expect(second.closedBy).toBeUndefined();

          const out = await recall({ about: 'user', limit: 10 });
          expect(out.statements.map((s) => s.value).sort()).toEqual(['Boston', 'Seattle']);
        });
      }

      // Inert is not the same as invisible. A pending row is a perfectly good
      // fact that simply has not been slotted yet — it must read back and be
      // forgettable like any other. Two rows, so an implementation that let
      // the second pending row close the first would fail here too rather
      // than quietly satisfying a one-row case.
      it('returns a pending row from recall and lets supersede close it', async () => {
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: PENDING_SLOT,
        });
        const acme = await recordOne({
          about: 'user',
          relation: 'works_at',
          value: 'Acme',
          when: JUN,
          slot: PENDING_SLOT,
        });

        const before = await recall({ about: 'user', limit: 10 });
        expect(before.statements.map((s) => s.id).sort()).toEqual([boston.id, acme.id].sort());

        expect((await supersede([boston.id])).closed).toEqual([boston.id]);

        const after = await recall({ about: 'user', limit: 10 });
        expect(after.statements.map((s) => s.value)).toEqual(['Acme']);
      });
    });

    // -----------------------------------------------------------------------
    // memory:facts:reindex — draining pending back into the closure rules
    // (design §3.5, §2.2, task 5)
    // -----------------------------------------------------------------------
    describe('memory:facts:reindex', () => {
      const LIVES_IN = 'lives_in';

      it('closes the older row of the slot it is resolved into, and names it in resettled', async () => {
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: LIVES_IN,
        });
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: PENDING_SLOT,
        });
        // Inert on arrival — this is the state reindex is asked to repair.
        expect(seattle.closes).toEqual([]);

        const out = await reindex({ slots: [{ id: seattle.id, slot: LIVES_IN }] });
        expect(out.resolved).toBe(1);
        expect(out.resettled).toEqual([boston.id]);
        expect(out.pending).toBe(0);
        expect(out.degraded).toEqual([]);

        const active = await recall({ about: 'user', limit: 10 });
        expect(active.statements.map((s) => s.value)).toEqual(['Seattle']);
      });

      it('leaves a row resolved to null inert forever — and says it resolved it', async () => {
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: LIVES_IN,
        });
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: PENDING_SLOT,
        });

        const out = await reindex({ slots: [{ id: seattle.id, slot: null }] });
        // `resolved: 1` next to `resettled: []` is the pairing that matters:
        // an implementation that silently did nothing would satisfy the empty
        // list but not the count, and it would still be reported as pending.
        expect(out.resolved).toBe(1);
        expect(out.resettled).toEqual([]);
        expect(out.pending).toBe(0);
        expect(out.degraded).toEqual([]);

        expect((await recall({ about: 'user', limit: 10 })).statements.map((s) => s.value).sort()).toEqual(
          ['Boston', 'Seattle'],
        );

        // "No slot after all" is permanent: a later real `lives_in` row closes
        // Boston and walks straight past the resolved-to-null row.
        const denver = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Denver',
          when: SEP,
          slot: LIVES_IN,
        });
        expect(denver.closes).toEqual([boston.id]);
        expect((await recall({ about: 'user', limit: 10 })).statements.map((s) => s.value).sort()).toEqual(
          ['Denver', 'Seattle'],
        );
      });

      // The case that catches a patch-in-place implementation: the resolved
      // row lands BETWEEN two rows that already settled with each other, so
      // it has to close the one before it (rule 1) AND be bounded by the one
      // after it (rule 2) in the same pass, while the later row's own closure
      // is re-derived away.
      //
      // The three rows go in ONE batch on purpose. Re-derivation replays in
      // arrival order, `record` stamps one `transaction_time` per call, and
      // `batch_seq` is what orders rows inside it — so a single batch pins the
      // replay order exactly rather than leaving it to whether two separate
      // calls happened to land in different milliseconds.
      it('re-derives the whole chain when a resolved row is backdated into the middle of it', async () => {
        const KEY = 'chain';
        const statements: FactStatementInput[] = [
          { about: 'user', relation: 'lives_in', value: 'Boston', when: JAN, slot: LIVES_IN },
          { about: 'user', relation: 'lives_in', value: 'Denver', when: SEP, slot: LIVES_IN },
          { about: 'user', relation: 'lives_in', value: 'Seattle', when: JUN, slot: PENDING_SLOT },
        ];
        const [boston, denver, seattle] = (await record({ batchKey: KEY, statements })).records as [
          RecordedStatement,
          RecordedStatement,
          RecordedStatement,
        ];
        expect(denver.closes).toEqual([boston.id]);
        expect(seattle.closes).toEqual([]);

        const out = await reindex({ slots: [{ id: seattle.id, slot: LIVES_IN }] });
        expect(out.resolved).toBe(1);
        expect(out.resettled).toEqual([boston.id, seattle.id]);
        expect(out.pending).toBe(0);

        const [bostonNow, denverNow, seattleNow] = (await reread(KEY, statements)) as [
          RecordedStatement,
          RecordedStatement,
          RecordedStatement,
        ];
        // Boston no longer ends at Denver — Seattle took that job.
        expect(bostonNow.until).toBe(JUN);
        expect(bostonNow.closedBy).toBe(seattle.id);
        // ...and Seattle is itself bounded at Denver, per rule 2.
        expect(seattleNow.until).toBe(SEP);
        expect(seattleNow.closedBy).toBe(denver.id);
        // Denver is the one active winner, untouched.
        expect(denverNow.until).toBeUndefined();
        expect(denverNow.closedBy).toBeUndefined();

        const active = await recall({ about: 'user', limit: 10 });
        expect(active.statements.map((s) => s.value)).toEqual(['Denver']);
      });

      // The multi-CALL companion to the case above. That one re-derives a
      // three-row chain inside ONE drain; this one hands the second drain a
      // group the FIRST drain already settled — which is the shape a real
      // caller produces, since the normalizer resolves what it can now and
      // the rest arrives on a later pass.
      //
      // What only this case can catch: an implementation that re-derives from
      // the closure state `record` originally wrote rather than from the state
      // the previous drain left behind, or one that skips a group on the
      // grounds that it has been settled once already. Both look correct
      // against a single-drain fixture.
      //
      // One batch again, so `batch_seq` pins the replay order (see above) and
      // Denver provably "arrived" before Seattle however the two reindex calls
      // are interleaved.
      it('re-derives a group that an earlier reindex call had already settled', async () => {
        const KEY = 'two-drains';
        const statements: FactStatementInput[] = [
          { about: 'user', relation: 'lives_in', value: 'Boston', when: JAN, slot: LIVES_IN },
          { about: 'user', relation: 'lives_in', value: 'Denver', when: SEP, slot: PENDING_SLOT },
          { about: 'user', relation: 'lives_in', value: 'Seattle', when: JUN, slot: PENDING_SLOT },
        ];
        const [boston, denver, seattle] = (await record({ batchKey: KEY, statements })).records as [
          RecordedStatement,
          RecordedStatement,
          RecordedStatement,
        ];
        // Both pending rows are inert on arrival, so Boston is still the only
        // row `lives_in` has and it is still open-ended.
        expect(denver.closes).toEqual([]);
        expect(seattle.closes).toEqual([]);

        // First drain: Denver joins the chain and closes Boston at SEP. The
        // second pending row is untouched and still flags the tenant degraded.
        const first = await reindex({ slots: [{ id: denver.id, slot: LIVES_IN }] });
        expect(first.resolved).toBe(1);
        expect(first.resettled).toEqual([boston.id]);
        expect(first.pending).toBe(1);
        expect(first.degraded).toEqual(['pending']);

        const midway = (await reread(KEY, statements)) as [
          RecordedStatement,
          RecordedStatement,
          RecordedStatement,
        ];
        expect(midway[0].until).toBe(SEP);
        expect(midway[0].closedBy).toBe(denver.id);
        expect(midway[1].until).toBeUndefined();
        expect(midway[1].closedBy).toBeUndefined();

        // Second drain: Seattle lands BETWEEN the two rows the first call
        // settled, so Boston's closure has to be re-derived off state this
        // hook wrote a moment ago — SEP/Denver, not the open-ended row
        // `record` left. Boston moving to JUN/Seattle is the assertion that
        // an already-settled group really was re-entered; `resolved: 1` next
        // to it rules out a call that simply did nothing.
        const second = await reindex({ slots: [{ id: seattle.id, slot: LIVES_IN }] });
        expect(second.resolved).toBe(1);
        expect(second.resettled).toEqual([boston.id, seattle.id]);
        expect(second.pending).toBe(0);
        expect(second.degraded).toEqual([]);

        // The whole chain, end to end: Boston ends where Seattle starts,
        // Seattle ends where Denver starts, Denver is the one active row.
        const [bostonNow, denverNow, seattleNow] = (await reread(KEY, statements)) as [
          RecordedStatement,
          RecordedStatement,
          RecordedStatement,
        ];
        expect(bostonNow.until).toBe(JUN);
        expect(bostonNow.closedBy).toBe(seattle.id);
        expect(seattleNow.until).toBe(SEP);
        expect(seattleNow.closedBy).toBe(denver.id);
        expect(denverNow.until).toBeUndefined();
        expect(denverNow.closedBy).toBeUndefined();

        const drained = await recall({ about: 'user', limit: 10 });
        expect(drained.statements.map((s) => s.value)).toEqual(['Denver']);
      });

      // Rule 3 is not suspended just because the row took the scenic route in.
      // Two subjects, so the two directions cannot interfere: under `user` the
      // resolved extracted row is dated BEFORE the human one (rule 2 would
      // bound it at JUN without immunity), and under `partner` it is dated
      // AFTER (rule 1 would close the human row without immunity).
      //
      // One batch, so the human row provably arrives first: re-derivation
      // replays arrivals, and "a human row recorded first is never closed by
      // an extracted one that shows up later" is exactly what is being pinned.
      it('keeps provenance immunity through a reindex, in both directions', async () => {
        const human = (about: string): FactStatementInput => ({
          about,
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: LIVES_IN,
          provenance: 'human',
        });
        const [userHuman, backdated, partnerHuman, later] = (
          await record({
            statements: [
              human('user'),
              {
                about: 'user',
                relation: 'lives_in',
                value: 'Boston',
                when: JAN,
                slot: PENDING_SLOT,
              },
              human('partner'),
              {
                about: 'partner',
                relation: 'lives_in',
                value: 'Denver',
                when: SEP,
                slot: PENDING_SLOT,
              },
            ],
          })
        ).records as [
          RecordedStatement,
          RecordedStatement,
          RecordedStatement,
          RecordedStatement,
        ];

        const out = await reindex({
          slots: [
            { id: backdated.id, slot: LIVES_IN },
            { id: later.id, slot: LIVES_IN },
          ],
        });
        // Two rows really were resolved — the empty `resettled` below is a
        // statement about the rules, not about the drain having skipped them.
        expect(out.resolved).toBe(2);
        expect(out.resettled).toEqual([]);
        expect(out.pending).toBe(0);
        expect(out.degraded).toEqual([]);

        const forUser = await recall({ about: 'user', limit: 10 });
        expect(forUser.statements.map((s) => s.id).sort()).toEqual(
          [userHuman.id, backdated.id].sort(),
        );
        const forPartner = await recall({ about: 'partner', limit: 10 });
        expect(forPartner.statements.map((s) => s.id).sort()).toEqual(
          [partnerHuman.id, later.id].sort(),
        );
      });

      // The worst bug available here is un-forgetting something a person asked
      // us to forget. A retracted row (`closed_by IS NULL`, finite `valid_end`)
      // asserts nothing: the re-derivation must leave its own columns alone AND
      // keep it out of the peer set, so it cannot bound the arriving row.
      it('does not resurrect or consult a retracted row dated AFTER the resolved one', async () => {
        const KEY = 'retracted-later';
        const denverStatement: FactStatementInput = {
          about: 'user',
          relation: 'lives_in',
          value: 'Denver',
          when: SEP,
          slot: LIVES_IN,
        };
        const [denver] = (await record({ batchKey: KEY, statements: [denverStatement] }))
          .records as [RecordedStatement];
        expect((await supersede([denver.id])).closed).toEqual([denver.id]);

        const [retracted] = (await reread(KEY, [denverStatement])) as [RecordedStatement];
        expect(retracted.closedBy).toBeUndefined();
        expect(retracted.until).toBeDefined();

        const SEATTLE_KEY = 'resolved-earlier';
        const seattleStatement: FactStatementInput = {
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: PENDING_SLOT,
        };
        const [seattle] = (await record({ batchKey: SEATTLE_KEY, statements: [seattleStatement] }))
          .records as [RecordedStatement];

        const out = await reindex({ slots: [{ id: seattle.id, slot: LIVES_IN }] });
        expect(out.resolved).toBe(1);
        expect(out.resettled).toEqual([]);
        expect(out.pending).toBe(0);

        // The retraction is byte-for-byte what supersede left behind.
        const [retractedNow] = (await reread(KEY, [denverStatement])) as [RecordedStatement];
        expect(retractedNow.closedBy).toBeUndefined();
        expect(retractedNow.until).toBe(retracted.until);

        // ...and it did not bound the row that arrived after it (rule 2 would
        // have ended Seattle at SEP had Denver still been a peer).
        const [seattleNow] = (await reread(SEATTLE_KEY, [seattleStatement])) as [RecordedStatement];
        expect(seattleNow.until).toBeUndefined();
        expect(seattleNow.closedBy).toBeUndefined();
        expect((await recall({ about: 'user', limit: 10 })).statements.map((s) => s.value)).toEqual(
          ['Seattle'],
        );
      });

      it('does not re-close a retracted row dated BEFORE the resolved one', async () => {
        const KEY = 'retracted-earlier';
        const bostonStatement: FactStatementInput = {
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: LIVES_IN,
        };
        const [boston] = (await record({ batchKey: KEY, statements: [bostonStatement] }))
          .records as [RecordedStatement];
        expect((await supersede([boston.id])).closed).toEqual([boston.id]);
        const [retracted] = (await reread(KEY, [bostonStatement])) as [RecordedStatement];

        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: PENDING_SLOT,
        });
        const out = await reindex({ slots: [{ id: seattle.id, slot: LIVES_IN }] });
        expect(out.resolved).toBe(1);
        // Rule 1 WOULD have closed Boston (JAN <= JUN, and its retraction
        // stamp is later than JUN) if a retracted row were still a peer.
        expect(out.resettled).toEqual([]);

        const [retractedNow] = (await reread(KEY, [bostonStatement])) as [RecordedStatement];
        expect(retractedNow.closedBy).toBeUndefined();
        expect(retractedNow.until).toBe(retracted.until);
      });

      // The two cases above each retract a row that had closed NOTHING. This
      // one retracts a CLOSER, and pins the handover between the two hooks:
      // `supersede` re-opens its victim itself, in the call that caused the
      // problem (TASK-448 — the re-OPEN assertion lives in the
      // `memory:facts:supersede` block, over the same `resettleSlotGroups`),
      // and the later drain then has to place the resolved row into the chain
      // that repair left behind rather than the one it found before it.
      //
      // Reading this as "the drain does the repair" is the stale mental model
      // TASK-448 retired: it left the store observably wrong in between, for
      // an unbounded window, since a chain with no pending row was never
      // revisited at all.
      //
      // One batch, so `batch_seq` pins the replay order: Boston, then Seattle,
      // then the pending row. That ordering is what decides where the pending
      // row lands once Seattle is out of the peer set.
      it('places a drained row beneath the row a retraction had already re-opened', async () => {
        const KEY = 'reopened-by-drain';
        const statements: FactStatementInput[] = [
          { about: 'user', relation: 'lives_in', value: 'Boston', when: JUN, slot: LIVES_IN },
          { about: 'user', relation: 'lives_in', value: 'Seattle', when: SEP, slot: LIVES_IN },
          { about: 'user', relation: 'lives_in', value: 'Austin', when: JAN, slot: PENDING_SLOT },
        ];
        const [boston, seattle, austin] = (await record({ batchKey: KEY, statements })).records as [
          RecordedStatement,
          RecordedStatement,
          RecordedStatement,
        ];
        // Seattle closed Boston on arrival (rule 1); the pending row is inert.
        expect(seattle.closes).toEqual([boston.id]);
        expect(austin.closes).toEqual([]);

        // Retract the CLOSER. Boston would otherwise be left ended at SEP by a
        // row that now asserts nothing — a closure with no authority behind
        // it — so the retraction re-derives the chain and re-opens Boston
        // then and there. The pending row is not in that chain yet.
        expect(await supersede([seattle.id])).toEqual({
          closed: [seattle.id],
          resettled: [boston.id],
        });
        const afterRetraction = (await reread(KEY, statements)) as [
          RecordedStatement,
          RecordedStatement,
          RecordedStatement,
        ];
        expect(afterRetraction[0].until).toBeUndefined();
        expect(afterRetraction[0].closedBy).toBeUndefined();
        // A retraction, not a rule-closure: finite `until`, no `closedBy`.
        expect(afterRetraction[1].until).toBeDefined();
        expect(afterRetraction[1].closedBy).toBeUndefined();

        const out = await reindex({ slots: [{ id: austin.id, slot: LIVES_IN }] });
        // The positive half: a drain that silently did nothing would leave
        // every row exactly as it is and could never be told apart otherwise.
        expect(out.resolved).toBe(1);
        expect(out.pending).toBe(0);
        expect(out.degraded).toEqual([]);
        // Only the drained row moved — Boston was already repaired, and a
        // second re-derivation of a chain that is already correct writes
        // nothing, which is what keeps `resettled` meaningful.
        expect(out.resettled).toEqual([austin.id]);

        const [bostonNow, seattleNow, austinNow] = (await reread(KEY, statements)) as [
          RecordedStatement,
          RecordedStatement,
          RecordedStatement,
        ];
        // Still active after the drain: the replay did not re-close the row
        // the retraction freed, and did not re-point it at some other closer.
        expect(bostonNow.until).toBeUndefined();
        expect(bostonNow.closedBy).toBeUndefined();

        // Where the resolved row lands, with Seattle dropped from the peer
        // set: Austin (JAN) is now the EARLIEST row in the chain, so rule 1
        // closes nothing — Boston starts after it — and rule 2 bounds Austin
        // at the earliest later peer, Boston. The backdated row becomes
        // Boston's predecessor rather than its successor.
        expect(austinNow.until).toBe(JUN);
        expect(austinNow.closedBy).toBe(boston.id);

        // ...and the retraction is byte-for-byte what `supersede` left behind.
        expect(seattleNow.until).toBe(afterRetraction[1].until);
        expect(seattleNow.closedBy).toBeUndefined();

        // The user-visible half: Boston is back in the active set, alone.
        const active = await recall({ about: 'user', limit: 10 });
        expect(active.statements.map((s) => s.value)).toEqual(['Boston']);
      });

      // The two cases above put the retraction on a NEIGHBOUR of the resolved
      // row. This one puts it on the resolved row ITSELF — a row that is both
      // pending and retracted, which is reachable because `supersede` closes a
      // row without touching its `slot`, so the drain's worklist still names
      // it. Two forgiving paths crossing, and neither knows about the other.
      //
      // The answer has to be "drained, and inert": the caller derived a slot
      // for it, so the backlog genuinely shrinks (`resolved`/`pending` move),
      // but a retracted row asserts nothing, so the chain it nominally joined
      // must come out of the replay untouched.
      //
      // Two subjects so BOTH ways it could wrongly participate are visible at
      // once, and one batch so `batch_seq` pins which arrived first. Under
      // `user` the retracted row arrives AFTER the healthy one and is dated
      // later — rule 1 would close Boston at JUN. Under `partner` it arrives
      // BEFORE the healthy one and is dated later — rule 2 would bound Denver
      // at JUN instead. Either bug ends with a healthy row carrying an `until`
      // it never earned.
      it('drains a pending row that was also retracted, and lets it assert nothing', async () => {
        const KEY = 'pending-and-retracted';
        const statements: FactStatementInput[] = [
          { about: 'user', relation: 'lives_in', value: 'Boston', when: JAN, slot: LIVES_IN },
          { about: 'user', relation: 'lives_in', value: 'Seattle', when: JUN, slot: PENDING_SLOT },
          { about: 'partner', relation: 'lives_in', value: 'Austin', when: JUN, slot: PENDING_SLOT },
          { about: 'partner', relation: 'lives_in', value: 'Denver', when: JAN, slot: LIVES_IN },
        ];
        const [boston, seattle, austin, denver] = (await record({ batchKey: KEY, statements }))
          .records as [
          RecordedStatement,
          RecordedStatement,
          RecordedStatement,
          RecordedStatement,
        ];
        // Pending on arrival means inert on arrival, in both directions: the
        // pending row closes nothing, and the healthy row that arrives after
        // one is not closed by it either.
        expect(boston.closes).toEqual([]);
        expect(seattle.closes).toEqual([]);
        expect(denver.closes).toEqual([]);

        expect((await supersede([seattle.id, austin.id])).closed.sort()).toEqual(
          [seattle.id, austin.id].sort(),
        );
        const afterRetraction = (await reread(KEY, statements)) as [
          RecordedStatement,
          RecordedStatement,
          RecordedStatement,
          RecordedStatement,
        ];
        // A retraction, not a rule-closure: finite `until`, no `closedBy`.
        for (const row of [afterRetraction[1], afterRetraction[2]]) {
          expect(row.until).toBeDefined();
          expect(row.closedBy).toBeUndefined();
        }

        // Retracted or not, their slot was never derived — so they are still
        // on the drain's worklist and the tenant still reads degraded.
        const before = await reindex();
        expect(before.pending).toBe(2);
        expect(before.degraded).toEqual(['pending']);

        const out = await reindex({
          slots: [
            { id: seattle.id, slot: LIVES_IN },
            { id: austin.id, slot: LIVES_IN },
          ],
        });
        // `resolved: 2` and `pending: 0` are the positive half: a backend that
        // skipped retracted rows outright would report `resolved: 0,
        // pending: 2` here, and would satisfy the empty `resettled` below for
        // entirely the wrong reason.
        expect(out.resolved).toBe(2);
        expect(out.resettled).toEqual([]);
        expect(out.pending).toBe(0);
        expect(out.degraded).toEqual([]);

        // Neither healthy row moved — not closed (rule 1, `user`), not bounded
        // (rule 2, `partner`). Both are still the open-ended answer.
        const [bostonNow, seattleNow, austinNow, denverNow] = (await reread(
          KEY,
          statements,
        )) as [RecordedStatement, RecordedStatement, RecordedStatement, RecordedStatement];
        expect(bostonNow.until).toBeUndefined();
        expect(bostonNow.closedBy).toBeUndefined();
        expect(denverNow.until).toBeUndefined();
        expect(denverNow.closedBy).toBeUndefined();
        expect((await recall({ about: 'user', limit: 10 })).statements.map((s) => s.value)).toEqual(
          ['Boston'],
        );
        expect(
          (await recall({ about: 'partner', limit: 10 })).statements.map((s) => s.value),
        ).toEqual(['Denver']);

        // ...and the retractions are byte-for-byte what `supersede` left: the
        // drain wrote their slot, never their closure. Un-forgetting a row a
        // person asked us to forget is the worst bug available here.
        expect(seattleNow.until).toBe(afterRetraction[1].until);
        expect(seattleNow.closedBy).toBeUndefined();
        expect(austinNow.until).toBe(afterRetraction[2].until);
        expect(austinNow.closedBy).toBeUndefined();

        // The slot really was written, so a repeat of the same drain finds
        // nothing pending and is a no-op — the row has left the worklist for
        // good rather than being skipped afresh every pass.
        expect(
          await reindex({
            slots: [
              { id: seattle.id, slot: LIVES_IN },
              { id: austin.id, slot: LIVES_IN },
            ],
          }),
        ).toEqual({ resolved: 0, resettled: [], pending: 0, degraded: [] });
      });

      it('ignores an id belonging to another agent, and leaves that agent\'s row pending', async () => {
        const ctxA = makeCtx('agent-a', 'user-a');
        const ctxB = makeCtx('agent-b', 'user-b');

        const boston = await recordOne(
          { about: 'user', relation: 'lives_in', value: 'Boston', when: JAN, slot: LIVES_IN },
          ctxA,
        );
        const seattle = await recordOne(
          { about: 'user', relation: 'lives_in', value: 'Seattle', when: JUN, slot: PENDING_SLOT },
          ctxA,
        );

        const stolen = await reindex({ slots: [{ id: seattle.id, slot: LIVES_IN }] }, ctxB);
        expect(stolen.resolved).toBe(0);
        expect(stolen.resettled).toEqual([]);
        expect(stolen.pending).toBe(0);
        expect(stolen.degraded).toEqual([]);

        // A's row is untouched — still pending, still flagged...
        const statusA = await reindex({}, ctxA);
        expect(statusA.pending).toBe(1);
        expect(statusA.degraded).toEqual(['pending']);

        // ...and still resolvable BY A, which proves B did not write the slot.
        const drained = await reindex({ slots: [{ id: seattle.id, slot: LIVES_IN }] }, ctxA);
        expect(drained.resolved).toBe(1);
        expect(drained.resettled).toEqual([boston.id]);
      });

      it('ignores an id that is no longer pending, and does not move its slot', async () => {
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: PENDING_SLOT,
        });
        expect((await reindex({ slots: [{ id: seattle.id, slot: LIVES_IN }] })).resolved).toBe(1);

        const again = await reindex({ slots: [{ id: seattle.id, slot: 'works_at' }] });
        expect(again.resolved).toBe(0);
        expect(again.resettled).toEqual([]);

        // If the second call HAD moved the row into `works_at`, this later
        // `works_at` row would have closed it.
        const acme = await recordOne({
          about: 'user',
          relation: 'works_at',
          value: 'Acme',
          when: SEP,
          slot: 'works_at',
        });
        expect(acme.closes).toEqual([]);
        expect((await recall({ about: 'user', limit: 10 })).statements.map((s) => s.value).sort()).toEqual(
          ['Acme', 'Seattle'],
        );
      });

      it('counts pending down and drops the degraded flag when the last one drains', async () => {
        const first = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: PENDING_SLOT,
        });
        const second = await recordOne({
          about: 'user',
          relation: 'works_at',
          value: 'Acme',
          when: JUN,
          slot: PENDING_SLOT,
        });

        const status = await reindex();
        expect(status).toEqual({ resolved: 0, resettled: [], pending: 2, degraded: ['pending'] });

        const half = await reindex({ slots: [{ id: first.id, slot: LIVES_IN }] });
        expect(half.resolved).toBe(1);
        expect(half.pending).toBe(1);
        expect(half.degraded).toEqual(['pending']);

        // Even a resolve to `null` drains — the row's slot was derived; the
        // answer was "none".
        const done = await reindex({ slots: [{ id: second.id, slot: null }] });
        expect(done.resolved).toBe(1);
        expect(done.pending).toBe(0);
        expect(done.degraded).toEqual([]);
      });

      it('is a pure status read with no slots — it resolves nothing and changes nothing', async () => {
        const KEY = 'status-read';
        const statements: FactStatementInput[] = [
          { about: 'user', relation: 'lives_in', value: 'Boston', when: JAN, slot: LIVES_IN },
          { about: 'user', relation: 'lives_in', value: 'Seattle', when: JUN, slot: PENDING_SLOT },
        ];
        const [boston, seattle] = (await record({ batchKey: KEY, statements })).records as [
          RecordedStatement,
          RecordedStatement,
        ];

        for (const input of [{}, { slots: [] }] as ReindexInput[]) {
          const out = await reindex(input);
          expect(out).toEqual({ resolved: 0, resettled: [], pending: 1, degraded: ['pending'] });
        }

        // Nothing moved: both rows still active, neither carrying a closure.
        const [bostonNow, seattleNow] = (await reread(KEY, statements)) as [
          RecordedStatement,
          RecordedStatement,
        ];
        expect(bostonNow.until).toBeUndefined();
        expect(bostonNow.closedBy).toBeUndefined();
        expect(seattleNow.until).toBeUndefined();
        expect(seattleNow.closedBy).toBeUndefined();

        // And the pending row is still pending — a status read did not quietly
        // consume it, so the real drain still has work to do.
        const drained = await reindex({ slots: [{ id: seattle.id, slot: LIVES_IN }] });
        expect(drained.resolved).toBe(1);
        expect(drained.resettled).toEqual([boston.id]);
      });

      it('is a complete no-op the second time the same drain runs', async () => {
        const KEY = 'idempotent';
        const statements: FactStatementInput[] = [
          { about: 'user', relation: 'lives_in', value: 'Boston', when: JAN, slot: LIVES_IN },
          { about: 'user', relation: 'lives_in', value: 'Seattle', when: JUN, slot: PENDING_SLOT },
        ];
        const [boston, seattle] = (await record({ batchKey: KEY, statements })).records as [
          RecordedStatement,
          RecordedStatement,
        ];

        const first = await reindex({ slots: [{ id: seattle.id, slot: LIVES_IN }] });
        expect(first).toEqual({
          resolved: 1,
          resettled: [boston.id],
          pending: 0,
          degraded: [],
        });
        const afterFirst = await reread(KEY, statements);

        const second = await reindex({ slots: [{ id: seattle.id, slot: LIVES_IN }] });
        expect(second).toEqual({ resolved: 0, resettled: [], pending: 0, degraded: [] });
        // Same rows, same closures, same everything.
        expect(await reread(KEY, statements)).toEqual(afterFirst);
      });

      // Same delimiter-joined-key collision as the `supersede` case above
      // (TASK-448), but through the drain's own group map in `plugin.ts`
      // (`<C>` = {@link COLLIDING_CHAR}):
      //   about = "x<C>y", slot = "z"    -> "x<C>y<C>z"
      //   about = "x",     slot = "y<C>z" -> "x<C>y<C>z"
      // One `reindex` call resolves a pending row in EACH group. Against the
      // unfixed key, only one group's older row gets re-derived and closed.
      it('settles BOTH groups when their delimiter-joined keys would collide', async () => {
        const KEY1 = 'reindex-delimiter-collision-1';
        const KEY2 = 'reindex-delimiter-collision-2';
        const ABOUT1 = `x${COLLIDING_CHAR}y`;
        const SLOT1 = 'z';
        const ABOUT2 = 'x';
        const SLOT2 = `y${COLLIDING_CHAR}z`;

        const older1Stmt: FactStatementInput = {
          about: ABOUT1,
          relation: 'r',
          value: 'old1',
          when: JAN,
          slot: SLOT1,
        };
        const pending1Stmt: FactStatementInput = {
          about: ABOUT1,
          relation: 'r',
          value: 'new1',
          when: JUN,
          slot: PENDING_SLOT,
        };
        const older2Stmt: FactStatementInput = {
          about: ABOUT2,
          relation: 'r',
          value: 'old2',
          when: JAN,
          slot: SLOT2,
        };
        const pending2Stmt: FactStatementInput = {
          about: ABOUT2,
          relation: 'r',
          value: 'new2',
          when: JUN,
          slot: PENDING_SLOT,
        };

        const [older1, pending1] = (
          await record({ batchKey: KEY1, statements: [older1Stmt, pending1Stmt] })
        ).records as [RecordedStatement, RecordedStatement];
        expect(pending1.closes).toEqual([]);

        const [older2, pending2] = (
          await record({ batchKey: KEY2, statements: [older2Stmt, pending2Stmt] })
        ).records as [RecordedStatement, RecordedStatement];
        expect(pending2.closes).toEqual([]);

        const out = await reindex({
          slots: [
            { id: pending1.id, slot: SLOT1 },
            { id: pending2.id, slot: SLOT2 },
          ],
        });
        expect(out.resolved).toBe(2);
        // Against a key joined with COLLIDING_CHAR, only ONE of these two groups
        // survives in the Map, so exactly one of these ids is missing here.
        expect(out.resettled.slice().sort()).toEqual([older1.id, older2.id].sort());
        expect(out.pending).toBe(0);
        expect(out.degraded).toEqual([]);

        const [older1Now, pending1Now] = (await reread(KEY1, [older1Stmt, pending1Stmt])) as [
          RecordedStatement,
          RecordedStatement,
        ];
        expect(older1Now.until).toBe(JUN);
        expect(older1Now.closedBy).toBe(pending1.id);
        expect(pending1Now.until).toBeUndefined();
        expect(pending1Now.closedBy).toBeUndefined();

        const [older2Now, pending2Now] = (await reread(KEY2, [older2Stmt, pending2Stmt])) as [
          RecordedStatement,
          RecordedStatement,
        ];
        expect(older2Now.until).toBe(JUN);
        expect(older2Now.closedBy).toBe(pending2.id);
        expect(pending2Now.until).toBeUndefined();
        expect(pending2Now.closedBy).toBeUndefined();
      });

      describe('invalid-payload rejection', () => {
        it('rejects a non-array slots', async () => {
          await expectCode('invalid-payload', () =>
            reindex({ slots: 'lives_in' as unknown as ResolvedSlot[] }),
          );
        });

        it('rejects an empty id', async () => {
          await expectCode('invalid-payload', () => reindex({ slots: [{ id: '', slot: LIVES_IN }] }));
        });

        it('rejects an empty slot — null is how you say "no slot"', async () => {
          await expectCode('invalid-payload', () => reindex({ slots: [{ id: 'x', slot: '' }] }));
        });

        // Resolving a pending row to "pending" is a caller bug (most likely
        // echoing the row back unchanged), not a no-op: accepting it would
        // report `resolved: 1` for a row that is still undrained.
        it('rejects PENDING_SLOT as a resolved slot', async () => {
          await expectCode('invalid-payload', () =>
            reindex({ slots: [{ id: 'x', slot: PENDING_SLOT }] }),
          );
        });

        // Validation runs before a single slot is written, so a bad entry at
        // position 2 cannot leave position 1 applied.
        it('applies nothing at all when a later entry is invalid', async () => {
          const seattle = await recordOne({
            about: 'user',
            relation: 'lives_in',
            value: 'Seattle',
            when: JUN,
            slot: PENDING_SLOT,
          });
          await expectCode('invalid-payload', () =>
            reindex({
              slots: [
                { id: seattle.id, slot: LIVES_IN },
                { id: '', slot: LIVES_IN },
              ],
            }),
          );
          expect(await reindex()).toEqual({
            resolved: 0,
            resettled: [],
            pending: 1,
            degraded: ['pending'],
          });
        });
      });
    });

    describe('memory:facts:scan', () => {
      async function scanAll(input: FactScanInput = {}, ctx = makeCtx()): Promise<ScannedFactRecord[]> {
        const out: ScannedFactRecord[] = [];
        let after: string | undefined;
        for (let i = 0; i < 100; i++) {
          const next: FactScanInput = { ...input };
          if (after !== undefined) next.after = after;
          const page = await scan(next, ctx);
          out.push(...page.statements);
          if (page.nextAfter === undefined) return out;
          after = page.nextAfter;
        }
        throw new Error('scan did not terminate within 100 pages');
      }

      it('pages a tenant larger than one page exhaustively, in id order, with no omissions or duplicates', async () => {
        const total = 250;
        const recorded = await record({
          statements: Array.from({ length: total }, (_, i) => ({
            about: 'user:u',
            relation: 'noted',
            value: `fact-${i}`,
            when: JAN,
          })),
        });
        const wantIds = recorded.records.map((r) => r.id);

        const first = await scan();
        expect(first.statements).toHaveLength(200);
        expect(first.nextAfter).toBe(first.statements[199]!.id);
        const second = await scan({ after: first.nextAfter! });
        expect(second.statements).toHaveLength(50);
        expect(second.nextAfter).toBeUndefined();

        const ids = [...first.statements, ...second.statements].map((r) => r.id);
        expect(new Set(ids).size).toBe(total);
        expect([...ids].sort()).toEqual([...wantIds].sort());
        expect(ids).toEqual([...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
      });

      it('clamps a limit above the maximum to the default page size', async () => {
        const total = 205;
        const recorded = await record({
          statements: Array.from({ length: total }, (_, i) => ({
            about: 'user:u',
            relation: 'noted',
            value: `fact-${i}`,
            when: JAN,
          })),
        });
        const page = await scan({ limit: 500 });
        expect(page.statements).toHaveLength(200);
        expect(page.nextAfter).toBe(page.statements[199]!.id);
        const rest = await scanAll({ after: page.nextAfter! });
        expect(rest).toHaveLength(5);
        const ids = [...page.statements, ...rest].map((r) => r.id);
        expect(new Set(ids).size).toBe(total);
        expect([...ids].sort()).toEqual([...recorded.records.map((r) => r.id)].sort());
      });

      it('honours a smaller explicit limit', async () => {
        await record({
          statements: Array.from({ length: 5 }, (_, i) => ({
            about: 'user:u',
            relation: 'noted',
            value: `fact-${i}`,
            when: JAN,
          })),
        });
        const first = await scan({ limit: 2 });
        expect(first.statements).toHaveLength(2);
        expect(first.nextAfter).toBe(first.statements[1]!.id);
        const rest = await scanAll({ after: first.nextAfter!, limit: 2 });
        expect(rest).toHaveLength(3);
      });

      it('scopes strictly by ownerUserId, and the predicate applies before the page is cut', async () => {
        const other = await record({
          statements: Array.from({ length: 5 }, (_, i) => ({
            about: 'user:v',
            relation: 'noted',
            value: `other-${i}`,
            when: JAN,
            ownerUserId: 'other-owner',
          })),
        });
        await record({
          statements: [{ about: 'user:w', relation: 'noted', value: 'unowned', when: JAN }],
        });
        const mine = await record({
          statements: [
            { about: 'user:u', relation: 'noted', value: 'mine-1', when: JAN, ownerUserId: 'u' },
            { about: 'user:u', relation: 'noted', value: 'mine-2', when: JAN, ownerUserId: 'u' },
          ],
        });

        const page = await scan({ ownerUserId: 'u', limit: 3 });
        expect(page.nextAfter).toBeUndefined();
        expect(page.statements.map((r) => r.id).sort()).toEqual(
          mine.records.map((r) => r.id).sort(),
        );
        expect(page.statements.map((r) => r.id)).not.toContain(other.records[0]!.id);
      });

      it('isolates tenants by agent', async () => {
        await recordOne(
          { about: 'user:u', relation: 'noted', value: 'a-fact', when: JAN },
          makeCtx('agent-a'),
        );
        await recordOne(
          { about: 'user:u', relation: 'noted', value: 'b-fact', when: JAN },
          makeCtx('agent-b'),
        );
        const a = await scanAll({}, makeCtx('agent-a'));
        expect(a).toHaveLength(1);
        expect(a[0]!.value).toBe('a-fact');
      });

      it('returns closed rows with until and closedBy', async () => {
        const first = await recordOne({
          about: 'user:u',
          relation: 'lives_in',
          value: 'Seattle',
          when: JAN,
          slot: 'lives_in',
        });
        await recordOne({
          about: 'user:u',
          relation: 'lives_in',
          value: 'Portland',
          when: JUN,
          slot: 'lives_in',
        });
        const rows = await scanAll();
        const closed = rows.find((r) => r.id === first.id);
        expect(closed).toBeDefined();
        expect(closed!.until).toBeDefined();
        expect(closed!.closedBy).toBeDefined();
      });

      it('stamps recordedAt with server time, independent of when', async () => {
        const before = Date.now();
        await record({
          statements: [
            { about: 'user:u', relation: 'noted', value: 'past', when: '1900-01-01T00:00:00.000Z' },
            { about: 'user:u', relation: 'noted', value: 'future', when: '3000-01-01T00:00:00.000Z' },
          ],
        });
        const after = Date.now();
        const rows = await scanAll();
        expect(rows).toHaveLength(2);
        for (const row of rows) {
          const ms = Date.parse(row.recordedAt);
          expect(Number.isFinite(ms)).toBe(true);
          expect(ms).toBeGreaterThanOrEqual(before);
          expect(ms).toBeLessThanOrEqual(after);
        }
        expect(rows.find((r) => r.value === 'past')!.when).toBe('1900-01-01T00:00:00.000Z');
        expect(rows.find((r) => r.value === 'future')!.when).toBe('3000-01-01T00:00:00.000Z');
      });

      it('treats after as an opaque cursor, bound as a value and never spliced into the query', async () => {
        const recorded = await record({
          statements: Array.from({ length: 4 }, (_, i) => ({
            about: 'user:u',
            relation: 'noted',
            value: `fact-${i}`,
            when: JAN,
          })),
        });
        const ids = recorded.records.map((r) => r.id).sort();
        const hostile = `${ids[1]}' OR '1'='1`;
        const tail = await scan({ after: hostile });
        expect(tail.statements.map((r) => r.id)).toEqual(ids.slice(2));
        expect(tail.nextAfter).toBeUndefined();
      });

      it('returns the strict tail after a known cursor', async () => {
        const recorded = await record({
          statements: Array.from({ length: 4 }, (_, i) => ({
            about: 'user:u',
            relation: 'noted',
            value: `fact-${i}`,
            when: JAN,
          })),
        });
        const ids = recorded.records.map((r) => r.id).sort();
        const tail = await scan({ after: ids[1]! });
        expect(tail.statements.map((r) => r.id)).toEqual(ids.slice(2));
      });

      it('reports an empty tenant as an empty page with no cursor', async () => {
        expect(await scan()).toEqual({ statements: [] });
      });

      it('runs no semantic or ranking machinery — the scan is the only hook call', async () => {
        await recordOne({ about: 'user:u', relation: 'noted', value: 'x', when: JAN });
        const spy = vi.spyOn(bus, 'call');
        const page = await scan({ limit: 10 });
        expect(page.statements).toHaveLength(1);
        expect((page as unknown as Record<string, unknown>).degraded).toBeUndefined();
        expect(spy.mock.calls.map((c) => c[0])).toEqual(['memory:facts:scan']);
        spy.mockRestore();
      });

      it('says whose a row is, as recorded, and nothing for a row with no owner', async () => {
        const owned = await recordOne({
          about: 'user:u',
          relation: 'noted',
          value: 'owned',
          when: JAN,
          ownerUserId: 'owner-alice',
        });
        const free = await recordOne({ about: 'user:u', relation: 'noted', value: 'free', when: JAN });
        const rows = new Map((await scanAll()).map((r) => [r.id, r]));
        expect(rows.get(owned.id)!.ownerUserId).toBe('owner-alice');
        expect('ownerUserId' in rows.get(free.id)!).toBe(false);
      });

      // Forgotten and never right are "taken back". Open rows and rows that
      // another row replaced (slot rule or `by`) are not.
      async function takenBackFixture(ownerUserId?: string) {
        const own = ownerUserId === undefined ? {} : { ownerUserId };
        const statement = (value: string, slot?: string, when = JAN): FactStatementInput => ({
          about: 'user:u',
          relation: slot ?? 'noted',
          value,
          when,
          ...(slot !== undefined ? { slot } : {}),
          ...own,
        });
        const forgotten = await recordOne(statement('forgotten'));
        const neverRight = await recordOne(statement('never-right'));
        const open = await recordOne(statement('open'));
        const ruled = await recordOne(statement('Austin', 'lives_in'));
        const winner = await recordOne(statement('Boston', 'lives_in', JUN));
        const replaced = await recordOne(statement('tea'));
        const by = await recordOne(statement('coffee'));
        await supersede([forgotten.id]);
        await supersedeNeverTrue([neverRight.id]);
        await bus.call('memory:facts:supersede', makeCtx(), { ids: [replaced.id], by: by.id });
        return {
          takenBack: [forgotten.id, neverRight.id].sort(),
          kept: [open.id, ruled.id, winner.id, replaced.id, by.id],
        };
      }

      it('scan({ retracted: true }) returns forgotten and never-right rows, and no open or replaced one', async () => {
        const { takenBack, kept } = await takenBackFixture();
        const page = await scan({ retracted: true });
        expect(page.statements.map((r) => r.id)).toEqual(takenBack);
        expect(page.nextAfter).toBeUndefined();
        expect((await scanAll()).map((r) => r.id).sort()).toEqual([...takenBack, ...kept].sort());
      });

      it('scan({ retracted: true }) pages through them', async () => {
        const recorded = await record({
          statements: Array.from({ length: 7 }, (_, i) => ({
            about: 'user:u',
            relation: 'noted',
            value: `fact-${i}`,
            when: JAN,
          })),
        });
        const gone = recorded.records.slice(0, 5).map((r) => r.id);
        await supersede(gone);

        const first = await scan({ retracted: true, limit: 2 });
        expect(first.statements).toHaveLength(2);
        expect(first.nextAfter).toBe(first.statements[1]!.id);
        const all = await scanAll({ retracted: true, limit: 2 });
        expect(all.map((r) => r.id)).toEqual([...gone].sort());
      });

      it('scan({ retracted: true }) keeps the owner scope', async () => {
        const mine = await takenBackFixture('u');
        const theirs = await recordOne({
          about: 'user:v',
          relation: 'noted',
          value: 'theirs',
          when: JAN,
          ownerUserId: 'other-owner',
        });
        await supersede([theirs.id]);
        const page = await scan({ retracted: true, ownerUserId: 'u' });
        expect(page.statements.map((r) => r.id)).toEqual(mine.takenBack);
      });

      it.each([false, null, 'true'])(
        'scan({ retracted: true }) refuses false, null and "true": %j',
        async (retracted) => {
          await expectCode('invalid-payload', () =>
            scan({ retracted } as unknown as FactScanInput),
          );
        },
      );

      describe('invalid-payload rejection', () => {
        it.each([
          ['ownerUserId empty', { ownerUserId: '' }],
          ['ownerUserId non-string', { ownerUserId: 5 }],
          ['after empty', { after: '' }],
          ['after non-string', { after: 5 }],
          ['limit zero', { limit: 0 }],
          ['limit negative', { limit: -1 }],
          ['limit non-finite', { limit: Number.NaN }],
          ['limit non-integer', { limit: 1.5 }],
          ['limit non-number', { limit: '5' }],
          ['input is an array', []],
          ['input is null', null],
        ])('rejects %s', async (_label, input) => {
          await expectCode('invalid-payload', () =>
            scan(input as unknown as FactScanInput),
          );
        });
      });
    });

    // -----------------------------------------------------------------------
    // memory:facts:supersede — neverTrue (TASK-624)
    //
    // "It was never right" is an explicit retraction that also records WHY.
    // Every case pairs the flag with the closure it rides on, and every
    // absence is asserted as `'neverTrue' in row === false` — a backend that
    // emitted `neverTrue: undefined` (or `false`) would pass `toBeUndefined`
    // while giving readers two spellings of "not never-true".
    // -----------------------------------------------------------------------
    describe('memory:facts:supersede — neverTrue', () => {
      const NT_LIVES_IN = 'lives_in';

      async function historyRow(id: string, ctx = makeCtx()): Promise<FactRecord | undefined> {
        const out = await recall({ about: 'user', limit: 50, activeOnly: false }, ctx);
        return out.statements.find((s) => s.id === id);
      }

      it('marks the row it closes: until set, closedBy absent, neverTrue true', async () => {
        const rec = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
        });
        const out = await supersedeNeverTrue([rec.id]);
        expect(out.closed).toEqual([rec.id]);

        const row = await historyRow(rec.id);
        expect(row).toBeDefined();
        expect(row!.until).toBeDefined();
        expect('closedBy' in row!).toBe(false);
        expect(row!.neverTrue).toBe(true);
      });

      it('a plain supersede leaves neverTrue ABSENT — a Forget is not a "never right"', async () => {
        const rec = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
        });
        expect((await supersede([rec.id])).closed).toEqual([rec.id]);

        const row = await historyRow(rec.id);
        expect(row!.until).toBeDefined();
        expect('neverTrue' in row!).toBe(false);
      });

      it('`neverTrue: false` is a plain supersede', async () => {
        const rec = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
        });
        const out = await bus.call<SupersedeInput, SupersedeOutput>(
          'memory:facts:supersede',
          makeCtx(),
          { ids: [rec.id], neverTrue: false },
        );
        expect(out.closed).toEqual([rec.id]);
        expect('neverTrue' in (await historyRow(rec.id))!).toBe(false);
      });

      it('a rule-closed row and an active row never carry neverTrue', async () => {
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: NT_LIVES_IN,
        });
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: NT_LIVES_IN,
        });
        expect(seattle.closes).toEqual([boston.id]);

        const bostonRow = await historyRow(boston.id);
        expect(bostonRow!.closedBy).toBe(seattle.id);
        expect('neverTrue' in bostonRow!).toBe(false);
        const seattleRow = await historyRow(seattle.id);
        expect(seattleRow!.until).toBeUndefined();
        expect('neverTrue' in seattleRow!).toBe(false);
      });

      it('an active-only recall never returns a never-true row', async () => {
        const rec = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
        });
        const keep = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Sade',
          when: JUN,
        });
        await supersedeNeverTrue([rec.id]);

        const active = await recall({ about: 'user', limit: 10 });
        expect(active.statements.map((s) => s.id)).toEqual([keep.id]);
      });

      // The whole reason the fix retracts FIRST: the never-true row drops out
      // of the chain and re-opens its victim, so the corrected value closes
      // the ORIGINAL row directly and the mistake is never in the chain.
      it('Boston → Seattle → never-true Seattle → Denver: Denver closes Boston; Seattle stays never-true, closedBy absent', async () => {
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: NT_LIVES_IN,
        });
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: NT_LIVES_IN,
        });
        expect(seattle.closes).toEqual([boston.id]);

        const out = await supersedeNeverTrue([seattle.id]);
        expect(out.closed).toEqual([seattle.id]);
        expect(out.resettled).toContain(boston.id);
        expect(out.resettled).not.toContain(seattle.id);

        const denver = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Denver',
          when: SEP,
          slot: NT_LIVES_IN,
        });
        expect(denver.closes).toEqual([boston.id]);

        const bostonRow = await historyRow(boston.id);
        expect(bostonRow!.closedBy).toBe(denver.id);
        expect('neverTrue' in bostonRow!).toBe(false);

        // The re-settle and the later record left the label alone.
        const seattleRow = await historyRow(seattle.id);
        expect(seattleRow!.until).toBeDefined();
        expect('closedBy' in seattleRow!).toBe(false);
        expect(seattleRow!.neverTrue).toBe(true);

        const active = await recall({ about: 'user', limit: 10 });
        expect(active.statements.map((s) => s.value)).toEqual(['Denver']);
      });

      it('never re-labels an already-closed row — a Forget stays a Forget', async () => {
        const rec = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
        });
        await supersede([rec.id]);
        const before = await historyRow(rec.id);

        const out = await supersedeNeverTrue([rec.id]);
        expect(out.closed).toEqual([]);
        expect(out.resettled).toEqual([]);

        const after = await historyRow(rec.id);
        expect('neverTrue' in after!).toBe(false);
        expect(after!.until).toBe(before!.until);
      });

      it('never re-labels a rule-closed row either', async () => {
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: NT_LIVES_IN,
        });
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: NT_LIVES_IN,
        });

        const out = await supersedeNeverTrue([boston.id]);
        expect(out.closed).toEqual([]);

        const bostonRow = await historyRow(boston.id);
        expect(bostonRow!.closedBy).toBe(seattle.id);
        expect('neverTrue' in bostonRow!).toBe(false);
      });

      it.each([
        ['a string', 'yes'],
        ['a number', 1],
        ['null', null],
        ['an object', {}],
      ])('rejects neverTrue as %s with invalid-payload, closing nothing', async (_label, neverTrue) => {
        const rec = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
        });
        await expectCode('invalid-payload', () =>
          bus.call('memory:facts:supersede', makeCtx(), { ids: [rec.id], neverTrue }),
        );
        const active = await recall({ about: 'user', limit: 10 });
        expect(active.statements.map((s) => s.id)).toEqual([rec.id]);
      });

      it('scan returns neverTrue on the never-true row, and only there', async () => {
        const wrong = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
        });
        const forgotten = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Sade',
          when: JUN,
        });
        const active = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Adele',
          when: SEP,
        });
        await supersedeNeverTrue([wrong.id]);
        await supersede([forgotten.id]);

        const rows = (await scan({ limit: 50 })).statements;
        const byId = new Map(rows.map((r) => [r.id, r]));
        expect(byId.get(wrong.id)!.neverTrue).toBe(true);
        expect(byId.get(wrong.id)!.until).toBeDefined();
        expect('neverTrue' in byId.get(forgotten.id)!).toBe(false);
        expect('neverTrue' in byId.get(active.id)!).toBe(false);
      });

      it('the query (fusion) history path returns neverTrue too', async (t) => {
        needsFusion(t);
        const rec = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
        });
        await supersedeNeverTrue([rec.id]);

        const history = await recall({ query: 'Khalid', limit: 10, activeOnly: false });
        const row = history.statements.find((s) => s.id === rec.id);
        expect(row).toBeDefined();
        expect(row!.neverTrue).toBe(true);

        const active = await recall({ query: 'Khalid', limit: 10 });
        expect(active.statements.map((s) => s.id)).not.toContain(rec.id);
      });

      it('owner-scoped: a foreign-owner id is neither closed nor marked', async () => {
        const team = makeCtx('team-agent', 'whoever');
        const mine = await recordOne(
          {
            about: 'user',
            relation: 'likes_artist',
            value: 'Khalid',
            when: JAN,
            ownerUserId: 'owner-alice',
          },
          team,
        );
        const theirs = await recordOne(
          {
            about: 'user',
            relation: 'likes_artist',
            value: 'Sade',
            when: JUN,
            ownerUserId: 'owner-bob',
          },
          team,
        );

        const out = await supersedeNeverTrue([mine.id, theirs.id], team, 'owner-alice');
        expect(out.closed).toEqual([mine.id]);

        const mineRow = await historyRow(mine.id, team);
        expect(mineRow!.neverTrue).toBe(true);
        const theirsRow = await historyRow(theirs.id, team);
        expect(theirsRow!.until).toBeUndefined();
        expect('neverTrue' in theirsRow!).toBe(false);
      });
    });

    // -----------------------------------------------------------------------
    // memory:facts:supersede — by (TASK-632)
    //
    // "It changed": close X, REPLACED BY row Y. The closure is a replacement,
    // not a retraction — X reads `closedBy: Y` with an `until`, exactly like a
    // rule-closure — and it is only ever applied to a row that has no chain
    // (slot absent). Every refusal asserts the row did not move, not merely
    // that `closed` is empty.
    // -----------------------------------------------------------------------
    describe('memory:facts:supersede — by (TASK-632)', () => {
      async function supersedeBy(
        ids: string[],
        by: string,
        ctx = makeCtx(),
        ownerUserId?: string,
      ): Promise<SupersedeOutput> {
        return bus.call<SupersedeInput, SupersedeOutput>('memory:facts:supersede', ctx, {
          ids,
          by,
          ...(ownerUserId !== undefined ? { ownerUserId } : {}),
        });
      }

      async function historyRow(id: string, ctx = makeCtx()): Promise<FactRecord | undefined> {
        const out = await recall({ about: 'user', limit: 50, activeOnly: false }, ctx);
        return out.statements.find((s) => s.id === id);
      }

      /** A slot-less row — the only kind `by` will close. */
      function slotless(value: string, when: string, ownerUserId?: string): FactStatementInput {
        return {
          about: 'user',
          relation: 'likes_artist',
          value,
          when,
          ...(ownerUserId !== undefined ? { ownerUserId } : {}),
        };
      }

      async function expectUntouched(id: string, ctx = makeCtx()): Promise<void> {
        const row = await historyRow(id, ctx);
        expect(row).toBeDefined();
        expect(row!.until).toBeUndefined();
        expect('closedBy' in row!).toBe(false);
      }

      it('closes a slot-less row as REPLACED: until set, closedBy = by, not a retraction, not never-true', async () => {
        const x = await recordOne(slotless('Khalid', JAN));
        const y = await recordOne(slotless('Sade', JUN));

        const out = await supersedeBy([x.id], y.id);
        expect(out.closed).toEqual([x.id]);
        expect(out.resettled).toEqual([]);

        const xRow = await historyRow(x.id);
        expect(xRow!.until).toBeDefined();
        expect(xRow!.closedBy).toBe(y.id);
        expect('neverTrue' in xRow!).toBe(false);

        const yRow = await historyRow(y.id);
        expect(yRow!.until).toBeUndefined();
        expect('closedBy' in yRow!).toBe(false);

        const active = await recall({ about: 'user', limit: 10 });
        expect(active.statements.map((s) => s.id)).toEqual([y.id]);
      });

      it('`by` may be a slotted row — the replaced row is still slot-less', async () => {
        const x = await recordOne(slotless('Khalid', JAN));
        const y = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
        });
        expect((await supersedeBy([x.id], y.id)).closed).toEqual([x.id]);
        expect((await historyRow(x.id))!.closedBy).toBe(y.id);
      });

      it('ends the row at the replacement\'s when, when that is later', async () => {
        const x = await recordOne(slotless('Khalid', JAN));
        const y = await recordOne(slotless('Sade', JUN));
        await supersedeBy([x.id], y.id);
        expect((await historyRow(x.id))!.until).toBe(JUN);
      });

      it('never ends a row before its own start: a replacement dated earlier ends it at its own when', async () => {
        const x = await recordOne(slotless('Khalid', SEP));
        const y = await recordOne(slotless('Sade', JAN));
        await supersedeBy([x.id], y.id);
        expect((await historyRow(x.id))!.until).toBe(SEP);
      });

      it('the replacement lists the row in its `closes` (read back through a batch replay)', async () => {
        const x = await recordOne(slotless('Khalid', JAN));
        const yStatement = slotless('Sade', JUN);
        const [y] = await reread('by-closes', [yStatement]);
        expect(y!.closes).toEqual([]);

        await supersedeBy([x.id], y!.id);
        const [yAgain] = await reread('by-closes', [yStatement]);
        expect(yAgain!.id).toBe(y!.id);
        expect(yAgain!.closes).toEqual([x.id]);
      });

      it.each([
        ['a slotted row', 'lives_in'],
        ['a PENDING row', PENDING_SLOT],
      ])('refuses %s — its closure belongs to the slot chain', async (_label, slot) => {
        const x = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot,
        });
        const y = await recordOne(slotless('Sade', JUN));

        const out = await supersedeBy([x.id], y.id);
        expect(out.closed).toEqual([]);
        expect(out.resettled).toEqual([]);
        await expectUntouched(x.id);
      });

      it('leaves a retracted row exactly as it was — a Forget stays a Forget', async () => {
        const x = await recordOne(slotless('Khalid', JAN));
        const y = await recordOne(slotless('Sade', JUN));
        await supersede([x.id]);
        const before = await historyRow(x.id);

        expect((await supersedeBy([x.id], y.id)).closed).toEqual([]);
        const after = await historyRow(x.id);
        expect(after!.until).toBe(before!.until);
        expect('closedBy' in after!).toBe(false);
      });

      it('leaves a rule-closed row exactly as it was', async () => {
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
        });
        const y = await recordOne(slotless('Sade', SEP));

        expect((await supersedeBy([boston.id], y.id)).closed).toEqual([]);
        const row = await historyRow(boston.id);
        expect(row!.closedBy).toBe(seattle.id);
        expect(row!.until).toBe(JUN);
      });

      it('refuses a retracted `by` — a row that asserts nothing replaces nothing', async () => {
        const x = await recordOne(slotless('Khalid', JAN));
        const y = await recordOne(slotless('Sade', JUN));
        await supersede([y.id]);

        expect((await supersedeBy([x.id], y.id)).closed).toEqual([]);
        await expectUntouched(x.id);
      });

      it('refuses a missing `by`', async () => {
        const x = await recordOne(slotless('Khalid', JAN));
        expect((await supersedeBy([x.id], 'no-such-row')).closed).toEqual([]);
        await expectUntouched(x.id);
      });

      it('refuses a `by` from another tenant', async () => {
        const x = await recordOne(slotless('Khalid', JAN));
        const y = await recordOne(slotless('Sade', JUN), makeCtx('other-agent'));
        expect((await supersedeBy([x.id], y.id)).closed).toEqual([]);
        await expectUntouched(x.id);
      });

      it('refuses `by` naming the row itself', async () => {
        const x = await recordOne(slotless('Khalid', JAN));
        expect((await supersedeBy([x.id], x.id)).closed).toEqual([]);
        await expectUntouched(x.id);
      });

      it('accepts a rule-closed `by` — it still asserts a past value', async () => {
        const x = await recordOne(slotless('Khalid', JAN));
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
        });
        await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Denver',
          when: SEP,
          slot: 'lives_in',
        });
        expect((await historyRow(seattle.id))!.closedBy).toBeDefined();

        expect((await supersedeBy([x.id], seattle.id)).closed).toEqual([x.id]);
        expect((await historyRow(x.id))!.closedBy).toBe(seattle.id);
      });

      // A PENDING row is active and asserts a value; its slot is merely not
      // resolved yet. The row being REPLACED is slot-less, so nothing about
      // `by`'s later slot resolution can reach it.
      it('accepts a PENDING `by` — it is active', async () => {
        const x = await recordOne(slotless('Khalid', JAN));
        const y = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: PENDING_SLOT,
        });
        expect((await supersedeBy([x.id], y.id)).closed).toEqual([x.id]);
        expect((await historyRow(x.id))!.closedBy).toBe(y.id);
      });

      it('refuses a foreign-TENANT id', async () => {
        const other = makeCtx('other-agent');
        const x = await recordOne(slotless('Khalid', JAN), other);
        const y = await recordOne(slotless('Sade', JUN));
        expect((await supersedeBy([x.id], y.id)).closed).toEqual([]);
        await expectUntouched(x.id, other);
      });

      describe('owner scope', () => {
        const team = makeCtx('team-agent', 'whoever');

        it('refuses an id stamped with another owner', async () => {
          const x = await recordOne(slotless('Khalid', JAN, 'owner-bob'), team);
          const y = await recordOne(slotless('Sade', JUN, 'owner-alice'), team);
          expect((await supersedeBy([x.id], y.id, team, 'owner-alice')).closed).toEqual([]);
          await expectUntouched(x.id, team);
        });

        it('refuses a `by` stamped with another owner', async () => {
          const x = await recordOne(slotless('Khalid', JAN, 'owner-alice'), team);
          const y = await recordOne(slotless('Sade', JUN, 'owner-bob'), team);
          expect((await supersedeBy([x.id], y.id, team, 'owner-alice')).closed).toEqual([]);
          await expectUntouched(x.id, team);
        });

        it('closes when both rows are the caller\'s own', async () => {
          const x = await recordOne(slotless('Khalid', JAN, 'owner-alice'), team);
          const y = await recordOne(slotless('Sade', JUN, 'owner-alice'), team);
          expect((await supersedeBy([x.id], y.id, team, 'owner-alice')).closed).toEqual([x.id]);
          expect((await historyRow(x.id, team))!.closedBy).toBe(y.id);
        });

        it('without an owner scope, closes across owners in one tenant', async () => {
          const x = await recordOne(slotless('Khalid', JAN, 'owner-bob'), team);
          const y = await recordOne(slotless('Sade', JUN, 'owner-alice'), team);
          expect((await supersedeBy([x.id], y.id, team)).closed).toEqual([x.id]);
          expect((await historyRow(x.id, team))!.closedBy).toBe(y.id);
        });
      });

      it.each([
        ['an empty string', ''],
        ['a number', 1],
        ['null', null],
        ['an object', {}],
      ])('rejects `by` as %s with invalid-payload, closing nothing', async (_label, by) => {
        const x = await recordOne(slotless('Khalid', JAN));
        await expectCode('invalid-payload', () =>
          bus.call('memory:facts:supersede', makeCtx(), { ids: [x.id], by }),
        );
        await expectUntouched(x.id);
      });

      it('rejects `by` together with `neverTrue: true` — a replaced row is not a retraction', async () => {
        const x = await recordOne(slotless('Khalid', JAN));
        const y = await recordOne(slotless('Sade', JUN));
        await expectCode('invalid-payload', () =>
          bus.call('memory:facts:supersede', makeCtx(), {
            ids: [x.id],
            by: y.id,
            neverTrue: true,
          }),
        );
        await expectUntouched(x.id);
      });

      it('`by` with `neverTrue: false` is an ordinary replacement', async () => {
        const x = await recordOne(slotless('Khalid', JAN));
        const y = await recordOne(slotless('Sade', JUN));
        const out = await bus.call<SupersedeInput, SupersedeOutput>(
          'memory:facts:supersede',
          makeCtx(),
          { ids: [x.id], by: y.id, neverTrue: false },
        );
        expect(out.closed).toEqual([x.id]);
        const row = await historyRow(x.id);
        expect(row!.closedBy).toBe(y.id);
        expect('neverTrue' in row!).toBe(false);
      });

      it('is idempotent, and reports each id once', async () => {
        const x = await recordOne(slotless('Khalid', JAN));
        const y = await recordOne(slotless('Sade', JUN));
        expect((await supersedeBy([x.id, x.id], y.id)).closed).toEqual([x.id]);
        const second = await supersedeBy([x.id], y.id);
        expect(second.closed).toEqual([]);
        expect(second.resettled).toEqual([]);
        expect((await historyRow(x.id))!.closedBy).toBe(y.id);
      });

      it('closes several ids in the caller\'s order, skipping the ones it refuses', async () => {
        const a = await recordOne(slotless('Khalid', JAN));
        const b = await recordOne(slotless('Adele', JAN));
        const slotted = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        const y = await recordOne(slotless('Sade', JUN));
        const out = await supersedeBy([b.id, slotted.id, 'missing', a.id], y.id);
        expect(out.closed).toEqual([b.id, a.id]);
        await expectUntouched(slotted.id);
      });

      // Decision, pinned: the person said the old value CHANGED. Forgetting the
      // new value afterwards does not make the old one current again.
      it('retracting `by` afterwards does NOT reopen the replaced row', async () => {
        const x = await recordOne(slotless('Khalid', JAN));
        const y = await recordOne(slotless('Sade', JUN));
        await supersedeBy([x.id], y.id);

        const out = await supersede([y.id]);
        expect(out.closed).toEqual([y.id]);
        expect(out.resettled).toEqual([]);

        const xRow = await historyRow(x.id);
        expect(xRow!.closedBy).toBe(y.id);
        expect(xRow!.until).toBe(JUN);
        const active = await recall({ about: 'user', limit: 10 });
        expect(active.statements).toEqual([]);
      });
    });

    // -----------------------------------------------------------------------
    // memory:facts:erase — closed rows deleted for good. There is no undo.
    // -----------------------------------------------------------------------
    describe('memory:facts:erase', () => {
      async function erase(ids: string[], ctx = makeCtx()): Promise<EraseOutput> {
        return bus.call<EraseInput, EraseOutput>('memory:facts:erase', ctx, { ids });
      }

      async function history(ctx = makeCtx()): Promise<FactRecord[]> {
        return (await recall({ limit: 200, activeOnly: false }, ctx)).statements;
      }

      function noted(value: string, when = JAN): FactStatementInput {
        return { about: 'user', relation: 'noted', value, when };
      }

      function livesIn(value: string, when: string): FactStatementInput {
        return { about: 'user', relation: 'lives_in', value, when, slot: 'lives_in' };
      }

      it('erase removes a forgotten row', async () => {
        const statements = [noted('secret'), noted('kept')];
        const [secret, kept] = (await record({ batchKey: 'b', statements })).records as [
          RecordedStatement,
          RecordedStatement,
        ];
        await supersede([secret.id]);

        expect(await erase([secret.id])).toEqual({ erased: [secret.id] });

        expect((await history()).map((r) => r.id)).toEqual([kept.id]);
        expect((await scan()).statements.map((r) => r.id)).toEqual([kept.id]);
        expect((await scan({ retracted: true })).statements).toEqual([]);
        expect((await reread('b', statements)).map((r) => r.id)).toEqual([kept.id]);
      });

      it('erase refuses an open row', async () => {
        const open = await recordOne(noted('still true'));
        expect(await erase([open.id])).toEqual({ erased: [] });
        expect((await recall({ limit: 10 })).statements.map((r) => r.id)).toEqual([open.id]);
      });

      it("erase refuses another agent's row", async () => {
        const theirs = await recordOne(noted('theirs'), makeCtx('agent-b'));
        await supersede([theirs.id], makeCtx('agent-b'));
        expect(await erase([theirs.id], makeCtx('agent-a'))).toEqual({ erased: [] });
        expect((await history(makeCtx('agent-b'))).map((r) => r.id)).toEqual([theirs.id]);
      });

      it('erase refuses an unknown id', async () => {
        const open = await recordOne(noted('here'));
        expect(await erase(['no-such-row'])).toEqual({ erased: [] });
        expect((await history()).map((r) => r.id)).toEqual([open.id]);
      });

      it('erase removes a replaced row and leaves its neighbours as they were', async () => {
        const austin = await recordOne(livesIn('Austin', '2018-01-01T00:00:00.000Z'));
        const seattle = await recordOne(livesIn('Seattle', '2020-01-01T00:00:00.000Z'));
        const boston = await recordOne(livesIn('Boston', '2023-01-01T00:00:00.000Z'));
        const before = await history();

        expect(await erase([seattle.id])).toEqual({ erased: [seattle.id] });

        const after = await history();
        expect(after).toEqual(before.filter((r) => r.id !== seattle.id));
        const rows = new Map(after.map((r) => [r.id, r]));
        expect(rows.get(austin.id)!.until).toBe(seattle.when);
        expect(rows.get(austin.id)!.closedBy).toBe(seattle.id);
        expect('until' in rows.get(boston.id)!).toBe(false);
      });

      // A later change to the chain replays it from the rows that are left. The
      // erased row is not one of them, so only the end it left behind keeps the
      // row it had closed from coming back.
      async function row(id: string): Promise<FactRecord> {
        return (await history()).find((r) => r.id === id)!;
      }

      it("a later change to the chain doesn't open what an erased row had ended", async () => {
        const seattle = await recordOne(livesIn('Seattle', '2020-01-01T00:00:00.000Z'));
        const boston = await recordOne({
          ...livesIn('Boston', '2023-01-01T00:00:00.000Z'),
          provenance: 'human',
        });
        const austin = await recordOne(livesIn('Austin', '2018-01-01T00:00:00.000Z'));
        await erase([seattle.id]);
        const ended = await row(austin.id);
        expect(ended.until).toBe(seattle.when);

        await supersede([boston.id]);
        expect(await row(austin.id)).toEqual(ended);
        await bus.call('memory:facts:reinstate', makeCtx(), { ids: [boston.id] });
        expect(await row(austin.id)).toEqual(ended);
        const pending = await recordOne({
          ...livesIn('Denver', '2021-01-01T00:00:00.000Z'),
          slot: PENDING_SLOT,
        });
        await reindex({ slots: [{ id: pending.id, slot: 'lives_in' }] });
        expect(await row(austin.id)).toEqual(ended);
      });

      it("a person's value stays ended when the erased row was a weaker one", async () => {
        const seattle = await recordOne(livesIn('Seattle', '2020-01-01T00:00:00.000Z'));
        const austin = await recordOne({
          ...livesIn('Austin', '2018-01-01T00:00:00.000Z'),
          provenance: 'human',
        });
        const boston = await recordOne({
          ...livesIn('Boston', '2023-01-01T00:00:00.000Z'),
          provenance: 'agent',
        });
        await erase([seattle.id]);
        const ended = await row(austin.id);
        expect(ended.until).toBe(seattle.when);

        await supersede([boston.id]);
        await bus.call('memory:facts:reinstate', makeCtx(), { ids: [boston.id] });
        expect(await row(austin.id)).toEqual(ended);
      });

      it('a value whose closer was forgotten, not erased, still comes back', async () => {
        const seattle = await recordOne(livesIn('Seattle', '2020-01-01T00:00:00.000Z'));
        const boston = await recordOne(livesIn('Boston', '2023-01-01T00:00:00.000Z'));
        expect((await supersede([boston.id])).resettled).toEqual([seattle.id]);
        expect('until' in (await row(seattle.id))).toBe(false);
      });

      it('erase lists each id once, in the order asked', async () => {
        const recorded = await record({ statements: ['a', 'b', 'c'].map((v) => noted(v)) });
        const [a, b, c] = recorded.records.map((r) => r.id) as [string, string, string];
        await supersede([a, b, c]);
        expect(await erase([c, 'no-such-row', a, c, b, a])).toEqual({ erased: [c, a, b] });
      });

      it('erase of no ids does nothing', async () => {
        const row = await recordOne(noted('a'));
        await supersede([row.id]);
        expect(await erase([])).toEqual({ erased: [] });
        expect((await history()).map((r) => r.id)).toEqual([row.id]);
      });

      it.each([
        ['ids missing', {}],
        ['ids not an array', { ids: 'a' }],
        ['an empty id', { ids: ['a', ''] }],
        ['an id that is not a string', { ids: [7] }],
        ['input is null', null],
      ])('erase rejects %s', async (_label, input) => {
        await expectCode('invalid-payload', () =>
          bus.call('memory:facts:erase', makeCtx(), input),
        );
      });

      it('erase rejects with store-unavailable once the store is closed', async () => {
        const close = teardown;
        teardown = async () => {};
        await close();
        await expectCode('store-unavailable', () => erase(['a']));
      });

      /**
       * Random histories of record, supersede, replace, revert and reinstate,
       * from a fixed seed. `step` does one more of those to a history.
       */
      function randomHistories() {
        // Fixed seed (mulberry32): a failure names the history that broke.
        let state = 0x5eed;
        const random = (): number => {
          state = (state + 0x6d2b79f5) | 0;
          let t = Math.imul(state ^ (state >>> 15), 1 | state);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!;
        /** How many Undos opened no row, one, or two. */
        const reverts = [0, 0, 0];
        const years = ['2018', '2019', '2020', '2021', '2022', '2023'];
        const provenances: Provenance[] = ['extracted', 'agent', 'human'];
        // A chain replays in `transaction_time` order. Two records in one
        // millisecond would replay in random-id order, so give each its own
        // and the seed builds the same histories every time.
        vi.useFakeTimers({ toFake: ['Date'] });
        onTestFinished(() => void vi.useRealTimers());
        let clock = Date.parse('2024-01-01T00:00:00.000Z');

        /**
         * Undo with one old row, two, or one and an id that names no row, and
         * hold the answer against the rows as they stood. No step here says a
         * value was never right, so an old row opens only when `id` closed it.
         */
        async function revertSome(ctx: AgentContext, ids: string[]): Promise<void> {
          const before = await history(ctx);
          const rows = new Map(before.map((r) => [r.id, r]));
          const closedBy = (id: string) => ids.filter((o) => rows.get(o)?.closedBy === id);
          // Any id, but more often one that fits: by chance alone almost none do.
          const lean = (fits: string[]) => pick(fits.length > 0 && random() < 0.7 ? fits : ids);
          const open = before.filter((r) => r.until === undefined).map((r) => r.id);
          const id = lean(ids.filter((n) => open.includes(n) && closedBy(n).length > 0));
          const restore = [lean(closedBy(id))];
          const more = random();
          if (more < 0.5) restore.push(lean(closedBy(id).filter((o) => !restore.includes(o))));
          else if (more < 0.7) restore.push('no-such-row');

          const goes = open.includes(id) && !restore.includes(id) && restore.some((o) => rows.has(o));
          const opens = goes ? [...new Set(restore)].filter((o) => closedBy(id).includes(o)) : [];
          const out = await bus.call<RevertInput, RevertOutput>('memory:facts:revert', ctx, { id, restore });
          expect([out.reverted, out.restored]).toEqual([goes ? [id] : [], opens]);
          if (!goes) expect(await history(ctx)).toEqual(before);
          reverts[opens.length]!++;
        }

        /** `second` keeps `when` unique, so no closure turns on an id tie-break. */
        async function step(ctx: AgentContext, ids: string[], second: number): Promise<void> {
          const roll = random();
          if (ids.length < 2 || roll < 0.55) {
            const slot = pick(['lives_in', 'works_at', undefined]);
            vi.setSystemTime((clock += 1000));
            const row = await recordOne(
              {
                about: 'user',
                relation: slot ?? 'noted',
                value: `v${second}`,
                when: `${pick(years)}-01-01T00:00:${String(second).padStart(2, '0')}.000Z`,
                provenance: pick(provenances),
                ...(slot !== undefined ? { slot } : {}),
              },
              ctx,
            );
            ids.push(row.id);
          } else if (roll < 0.7) {
            await supersede([pick(ids)], ctx);
          } else if (roll < 0.8) {
            // In the place of one row, or of every open one it can close. An
            // Undo of several needs the second, so one follows it.
            const all = random() < 0.5;
            await bus.call('memory:facts:supersede', ctx, { ids: all ? ids : [pick(ids)], by: pick(ids) });
            if (all) await revertSome(ctx, ids);
          } else if (roll < 0.9) {
            await revertSome(ctx, ids);
          } else {
            await bus.call('memory:facts:reinstate', ctx, { ids: [pick(ids)] });
          }
        }

        async function build(h: number): Promise<{ ctx: AgentContext; ids: string[] }> {
          const ctx = makeCtx(`history-${h}`);
          const ids: string[] = [];
          const steps = 4 + Math.floor(random() * 6);
          for (let s = 0; s < steps; s++) await step(ctx, ids, s);
          return { ctx, ids };
        }

        /** A retracted or replaced row (every row with an end), or none. */
        function pickClosed(ids: string[], rows: FactRecord[]): string | undefined {
          // Picked in record order, not recall order, so the seed replays.
          const closed = ids.filter((id) => rows.some((r) => r.id === id && r.until !== undefined));
          return closed.length === 0 ? undefined : pick(closed);
        }

        return { step, build, pickClosed, reverts };
      }

      it('erase changes no other row', { timeout: 300_000 }, async () => {
        const { build, pickClosed } = randomHistories();
        for (let h = 0; h < 300; h++) {
          const { ctx, ids } = await build(h);
          // One at a time, until no row has an end.
          for (;;) {
            const before = await history(ctx);
            const victim = pickClosed(ids, before);
            if (victim === undefined) break;
            expect(await erase([victim], ctx)).toEqual({ erased: [victim] });
            expect(await history(ctx), `history ${h}`).toEqual(before.filter((r) => r.id !== victim));
          }
        }
      });

      it('what an erased row had ended stays ended as the history goes on', { timeout: 300_000 }, async () => {
        const { step, build, pickClosed, reverts } = randomHistories();
        let checked = 0;
        let replaced = 0;
        for (let h = 0; h < 300; h++) {
          const { ctx, ids } = await build(h);
          // Erase rows that closed another, which is what leaves an end behind.
          const erased = new Set<string>();
          for (;;) {
            const rows = await history(ctx);
            const closers = new Set(rows.map((r) => r.closedBy));
            const victim = pickClosed(ids.filter((id) => closers.has(id)), rows);
            if (victim === undefined) break;
            await erase([victim], ctx);
            erased.add(victim);
          }

          // Rows whose `closedBy` names an erased row, as they stand.
          const held = new Map(
            (await history(ctx))
              .filter((r) => r.closedBy !== undefined && erased.has(r.closedBy))
              .map((r) => [r.id, r]),
          );
          for (let s = 0; s < 8; s++) {
            await step(ctx, ids, 10 + s);
            const rows = new Map((await history(ctx)).map((r) => [r.id, r]));
            for (const [id, was] of held) {
              const now = rows.get(id)!;
              checked++;
              if (now.closedBy === was.closedBy) {
                expect(now.until, `history ${h}`).toBe(was.until);
                continue;
              }
              // A row still there closed it, and earlier. From here the erased
              // row's end is gone, and retracting that closer can open it: the
              // contract's one exception. So stop holding this row.
              expect(now.until !== undefined && now.until < was.until!, `history ${h}`).toBe(true);
              held.delete(id);
              replaced++;
            }
          }
        }
        // Proof the histories produce what this is about.
        expect(checked).toBeGreaterThan(300);
        expect(replaced).toBeGreaterThan(0);
        expect(reverts[2]).toBeGreaterThan(0);
      });
    });

    // -----------------------------------------------------------------------
    // memory:facts:reinstate — undoing a retraction (TASK-630)
    //
    // The row comes back as the SAME row: same id, same provenance, same
    // fields. Every "left alone" case asserts the row did not move, not merely
    // that `reinstated` is empty — a backend that re-opened a rule-closed row
    // and forgot to report it would otherwise pass.
    // -----------------------------------------------------------------------
    describe('memory:facts:reinstate', () => {
      async function reinstate(
        ids: string[],
        ctx = makeCtx(),
        ownerUserId?: string,
      ): Promise<ReinstateOutput> {
        return bus.call<ReinstateInput, ReinstateOutput>('memory:facts:reinstate', ctx, {
          ids,
          ...(ownerUserId !== undefined ? { ownerUserId } : {}),
        });
      }

      async function historyRow(id: string, ctx = makeCtx()): Promise<FactRecord | undefined> {
        const out = await recall({ about: 'user', limit: 50, activeOnly: false }, ctx);
        return out.statements.find((s) => s.id === id);
      }

      it('re-opens a retracted row as the same row, with its original provenance', async () => {
        const rec = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
          provenance: 'agent',
          ownerUserId: 'owner-alice',
        });
        const before = await historyRow(rec.id);
        expect((await supersede([rec.id])).closed).toEqual([rec.id]);

        const out = await reinstate([rec.id]);
        expect(out.reinstated).toEqual([rec.id]);
        expect(out.resettled).toEqual([]);

        const after = await historyRow(rec.id);
        expect(after).toEqual(before);
        expect(after!.provenance).toBe('agent');
        expect('until' in after!).toBe(false);

        const active = await recall({ about: 'user', limit: 10 });
        expect(active.statements.map((s) => s.id)).toEqual([rec.id]);

        // Still owned by the same person: an owner-scoped read finds it.
        const owned = await recall({ about: 'user', limit: 10, ownerUserId: 'owner-alice' });
        expect(owned.statements.map((s) => s.id)).toEqual([rec.id]);
      });

      it('clears neverTrue — the row is no longer a retraction', async () => {
        const rec = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
        });
        await supersedeNeverTrue([rec.id]);
        expect((await historyRow(rec.id))!.neverTrue).toBe(true);

        expect((await reinstate([rec.id])).reinstated).toEqual([rec.id]);
        const row = await historyRow(rec.id);
        expect('neverTrue' in row!).toBe(false);
        expect('until' in row!).toBe(false);
      });

      it('a never-true label does not come back when the slot rule later closes the row', async () => {
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JAN,
          slot: 'lives_in',
        });
        await supersedeNeverTrue([seattle.id]);
        await reinstate([seattle.id]);
        const denver = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Denver',
          when: JUN,
          slot: 'lives_in',
        });
        expect(denver.closes).toEqual([seattle.id]);
        const row = await historyRow(seattle.id);
        expect(row!.closedBy).toBe(denver.id);
        expect('neverTrue' in row!).toBe(false);
      });

      it('re-settles the chain: the neighbour the retraction re-opened is closed again', async () => {
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
        });
        const bostonBefore = await historyRow(boston.id);
        const seattleBefore = await historyRow(seattle.id);
        expect(bostonBefore!.closedBy).toBe(seattle.id);

        const forgotten = await supersede([seattle.id]);
        expect(forgotten.resettled).toEqual([boston.id]);
        expect((await historyRow(boston.id))!.until).toBeUndefined();

        const out = await reinstate([seattle.id]);
        expect(out.reinstated).toEqual([seattle.id]);
        expect(out.resettled).toEqual([boston.id]);

        // Byte-for-byte the state before the forget.
        expect(await historyRow(boston.id)).toEqual(bostonBefore);
        expect(await historyRow(seattle.id)).toEqual(seattleBefore);
        const active = await recall({ about: 'user', limit: 10 });
        expect(active.statements.map((s) => s.value)).toEqual(['Seattle']);
      });

      it('two retracted one after the other, newest first, settle again as they were', async () => {
        const home = { about: 'user', relation: 'lives_in', slot: 'lives_in' };
        // ONE batch: two `record` calls in the same millisecond would replay in random-id order.
        const { records } = await record({
          statements: [
            { ...home, value: 'Austin', when: JAN },
            { ...home, value: 'Boston', when: JUN },
            { ...home, value: 'Denver', when: SEP, provenance: 'human' },
          ],
        });
        const [austin, boston, denver] = [records[0]!, records[1]!, records[2]!];
        const all = [austin.id, boston.id, denver.id];
        const before = await Promise.all(all.map((id) => historyRow(id)));

        // Each opens the one before it, and that one is retracted then.
        expect((await supersede([denver.id])).resettled).toEqual([boston.id]);
        expect((await supersede([boston.id])).resettled).toEqual([austin.id]);
        expect((await supersede([austin.id])).resettled).toEqual([]);
        expect((await recall({ about: 'user', limit: 10 })).statements).toEqual([]);

        expect([...(await reinstate([austin.id, denver.id, boston.id])).reinstated].sort()).toEqual([...all].sort());
        expect(await Promise.all(all.map((id) => historyRow(id)))).toEqual(before);
        expect((await recall({ about: 'user', limit: 10 })).statements.map((s) => s.value)).toEqual(['Denver']);
      });

      it('retractions tell by their times which came first, and all of one call have the same', async () => {
        const boston = { about: 'user', relation: 'lives_in', value: 'Boston' };
        const moment = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));
        const stored = async (id: string): Promise<ScannedFactRecord> =>
          (await scan({ limit: 50 })).statements.find((s) => s.id === id)!;
        const alone = await recordOne({ ...boston, slot: 'lives_in', when: JAN });
        await moment();
        await supersede([alone.id]);
        await moment();
        // Neither ends the other: one is in no slot.
        const again = await recordOne({ ...boston, slot: 'lives_in', when: JUN });
        const slotless = await recordOne({ ...boston, when: JUN });
        await moment();
        await supersede([again.id, slotless.id]);

        const first = await stored(alone.id);
        const both = [await stored(again.id), await stored(slotless.id)];
        const [at] = both.map((row) => row.until!);
        expect(both.map((row) => row.until)).toEqual([at, at]);
        for (const { recordedAt } of both) {
          expect(Date.parse(first.until!)).toBeLessThan(Date.parse(recordedAt));
          expect(Date.parse(recordedAt)).toBeLessThan(Date.parse(at!));
        }

        // Undone together, and the one before them stays retracted.
        expect((await reinstate([again.id, slotless.id])).reinstated).toEqual([again.id, slotless.id]);
        expect((await stored(alone.id)).until).toBe(first.until);
        const active = await recall({ about: 'user', limit: 10 });
        expect(active.statements.map((s) => s.id).sort()).toEqual([again.id, slotless.id].sort());
      });

      it('a newer row that arrived meanwhile closes the reinstated one', async () => {
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        await supersede([boston.id]);
        const seattle = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
        });

        const out = await reinstate([boston.id]);
        expect(out.reinstated).toEqual([boston.id]);
        expect(out.resettled).toEqual([boston.id]);

        const row = await historyRow(boston.id);
        expect(row!.until).toBe(JUN);
        expect(row!.closedBy).toBe(seattle.id);
        const active = await recall({ about: 'user', limit: 10 });
        expect(active.statements.map((s) => s.id)).toEqual([seattle.id]);
      });

      it('provenance immunity still holds: a reinstated agent row does not close a human one', async () => {
        // ONE batch, so the arrival order the replay walks is fixed by
        // `batch_seq` rather than by two `record` calls that may land in the
        // same millisecond and fall back to comparing random ids.
        const [human, agent] = (
          await record({
            statements: [
              {
                about: 'user',
                relation: 'lives_in',
                value: 'Boston',
                when: JAN,
                slot: 'lives_in',
                provenance: 'human',
              },
              {
                about: 'user',
                relation: 'lives_in',
                value: 'Seattle',
                when: JUN,
                slot: 'lives_in',
                provenance: 'agent',
              },
            ],
          })
        ).records as [RecordedStatement, RecordedStatement];
        expect(agent.closes).toEqual([]);
        await supersede([agent.id]);

        const out = await reinstate([agent.id]);
        expect(out.reinstated).toEqual([agent.id]);
        expect(out.resettled).toEqual([]);
        const humanRow = await historyRow(human.id);
        expect('until' in humanRow!).toBe(false);
        const agentRow = await historyRow(agent.id);
        expect(agentRow!.provenance).toBe('agent');
        expect('until' in agentRow!).toBe(false);
      });

      it('leaves a rule-closed row exactly as it is', async () => {
        const boston = await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Boston',
          when: JAN,
          slot: 'lives_in',
        });
        await recordOne({
          about: 'user',
          relation: 'lives_in',
          value: 'Seattle',
          when: JUN,
          slot: 'lives_in',
        });
        const before = await historyRow(boston.id);
        expect(before!.closedBy).toBeDefined();

        const out = await reinstate([boston.id]);
        expect(out).toEqual({ reinstated: [], resettled: [] });
        expect(await historyRow(boston.id)).toEqual(before);
      });

      it('an active id and a missing id are no-ops', async () => {
        const rec = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
        });
        const before = await historyRow(rec.id);
        const out = await reinstate([rec.id, 'no-such-id']);
        expect(out).toEqual({ reinstated: [], resettled: [] });
        expect(await historyRow(rec.id)).toEqual(before);
      });

      it('is idempotent, and a duplicated id is reported once', async () => {
        const rec = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
        });
        await supersede([rec.id]);
        expect((await reinstate([rec.id, rec.id])).reinstated).toEqual([rec.id]);
        expect(await reinstate([rec.id])).toEqual({ reinstated: [], resettled: [] });
      });

      it('refuses a foreign-tenant id (scoped by ctx.agentId)', async () => {
        const ctxA = makeCtx('agent-a', 'user-a');
        const ctxB = makeCtx('agent-b', 'user-b');
        const rec = await recordOne(
          { about: 'user', relation: 'likes_artist', value: 'Khalid', when: JAN },
          ctxA,
        );
        await supersede([rec.id], ctxA);

        expect((await reinstate([rec.id], ctxB)).reinstated).toEqual([]);
        expect((await historyRow(rec.id, ctxA))!.until).toBeDefined();
      });

      it('owner scope: re-opens only the named owner\'s rows', async () => {
        const team = makeCtx('agent-team', 'u');
        const mine = await recordOne(
          { about: 'user', relation: 'likes_artist', value: 'Khalid', when: JAN, ownerUserId: 'owner-alice' },
          team,
        );
        const theirs = await recordOne(
          { about: 'user', relation: 'likes_artist', value: 'Sade', when: JUN, ownerUserId: 'owner-bob' },
          team,
        );
        await supersede([mine.id, theirs.id], team);

        const out = await reinstate([mine.id, theirs.id], team, 'owner-alice');
        expect(out.reinstated).toEqual([mine.id]);
        expect('until' in (await historyRow(mine.id, team))!).toBe(false);
        expect((await historyRow(theirs.id, team))!.until).toBeDefined();
      });

      it.each([
        ['ids not an array', (id: string) => ({ ids: id })],
        ['ownerUserId empty', (id: string) => ({ ids: [id], ownerUserId: '' })],
        ['ownerUserId not a string', (id: string) => ({ ids: [id], ownerUserId: 7 })],
      ])('rejects %s with invalid-payload, re-opening nothing', async (_label, payloadFor) => {
        const rec = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JAN,
        });
        await supersede([rec.id]);
        await expectCode('invalid-payload', () =>
          bus.call('memory:facts:reinstate', makeCtx(), payloadFor(rec.id)),
        );
        expect((await historyRow(rec.id))!.until).toBeDefined();
      });
    });

    // -----------------------------------------------------------------------
    // memory:facts:revert — undoing a person's Fix (TASK-634)
    //
    // Each case simulates the Fix through the engine hooks exactly as
    // `memory_fix` drives them, and `memory:correct` too for "changed": that
    // records the person-saved row N and then supersedes O `by` N; "never
    // right" retracts O with `neverTrue` FIRST and records N after. The
    // assertion that matters is the whole-store one: after the revert every
    // pre-existing row reads back byte-for-byte as it did BEFORE the Fix, and N
    // is a plain retraction.
    //
    // Replay is path-dependent under ties (two `record` calls landing in the
    // same millisecond fall back to comparing random ids), so whenever a case
    // needs several pre-existing rows they are recorded in ONE batch.
    // -----------------------------------------------------------------------
    describe('memory:facts:revert', () => {
      async function revert(input: unknown, ctx = makeCtx()): Promise<RevertOutput> {
        return bus.call<RevertInput, RevertOutput>(
          'memory:facts:revert',
          ctx,
          input as RevertInput,
        );
      }

      async function supersedeBy(
        ids: string[],
        by: string,
        ctx = makeCtx(),
        ownerUserId?: string,
      ): Promise<SupersedeOutput> {
        return bus.call<SupersedeInput, SupersedeOutput>('memory:facts:supersede', ctx, {
          ids,
          by,
          ...(ownerUserId !== undefined ? { ownerUserId } : {}),
        });
      }

      /** Every row of the fixture, active or not, keyed by id. */
      async function rows(ctx = makeCtx()): Promise<Map<string, FactRecord>> {
        const out = await recall({ about: 'user', limit: 50, activeOnly: false }, ctx);
        return new Map(out.statements.map((s) => [s.id, s]));
      }

      async function activeIds(ctx = makeCtx()): Promise<string[]> {
        const out = await recall({ about: 'user', limit: 50 }, ctx);
        return out.statements.map((s) => s.id).sort();
      }

      /** A Fix, "it changed", as engine calls. */
      async function fixChanged(
        o: string,
        statement: FactStatementInput,
        ctx = makeCtx(),
        ownerUserId?: string,
      ): Promise<string> {
        const n = await recordOne({ ...statement, provenance: 'human' }, ctx);
        await supersedeBy([o], n.id, ctx, ownerUserId);
        return n.id;
      }

      /** A Fix, "it was never right", as engine calls. */
      async function fixNeverRight(
        o: string,
        statement: FactStatementInput,
        ctx = makeCtx(),
        ownerUserId?: string,
      ): Promise<string> {
        await supersedeNeverTrue([o], ctx, ownerUserId);
        const n = await recordOne({ ...statement, provenance: 'human' }, ctx);
        return n.id;
      }

      /**
       * The store is exactly what it was before the Fix — every pre-existing
       * row identical, the same active set — plus N as a plain retraction.
       */
      async function expectUndone(
        before: Map<string, FactRecord>,
        activeBefore: string[],
        n: string,
        ctx = makeCtx(),
      ): Promise<void> {
        const after = await rows(ctx);
        for (const [id, row] of before) expect(after.get(id)).toEqual(row);
        expect([...after.keys()].sort()).toEqual([...before.keys(), n].sort());
        const nRow = after.get(n)!;
        expect(nRow.until).toBeDefined();
        expect('closedBy' in nRow).toBe(false);
        expect('neverTrue' in nRow).toBe(false);
        expect(nRow.provenance).toBe('human');
        expect(await activeIds(ctx)).toEqual(activeBefore);
      }

      /** P (JAN) then O (JUN) in one chain, in ONE batch: O closes P. */
      async function slottedChain(
        oProvenance: Provenance = 'agent',
      ): Promise<[RecordedStatement, RecordedStatement]> {
        const [p, o] = (
          await record({
            statements: [
              {
                about: 'user',
                relation: 'lives_in',
                value: 'Boston',
                when: JAN,
                slot: 'lives_in',
                provenance: 'extracted',
              },
              {
                about: 'user',
                relation: 'lives_in',
                value: 'Seattle',
                when: JUN,
                slot: 'lives_in',
                provenance: oProvenance,
              },
            ],
          })
        ).records as [RecordedStatement, RecordedStatement];
        expect(o.closes).toEqual([p.id]);
        return [p, o];
      }

      const DENVER: FactStatementInput = {
        about: 'user',
        relation: 'lives_in',
        value: 'Denver',
        when: SEP,
        slot: 'lives_in',
      };

      it("changed + slotted: O comes back, P stays closed by O, N is a plain retraction", async () => {
        const [p, o] = await slottedChain();
        const before = await rows();
        const activeBefore = await activeIds();
        expect(activeBefore).toEqual([o.id]);

        const n = await fixChanged(o.id, DENVER);
        expect((await rows()).get(o.id)!.closedBy).toBe(n);

        const out = await revert({ id: n, restore: [o.id] });
        expect(out).toEqual({ reverted: [n], restored: [o.id], resettled: [] });
        await expectUndone(before, activeBefore, n);
        expect((await rows()).get(p.id)!.closedBy).toBe(o.id);
      });

      it('changed + slot-less: the replaced row comes back', async () => {
        const o = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JUN,
          provenance: 'agent',
        });
        const before = await rows();
        const activeBefore = await activeIds();

        const n = await fixChanged(o.id, {
          about: 'user',
          relation: 'likes_artist',
          value: 'Sade',
          when: SEP,
        });
        expect((await rows()).get(o.id)!.closedBy).toBe(n);

        const out = await revert({ id: n, restore: [o.id] });
        expect(out).toEqual({ reverted: [n], restored: [o.id], resettled: [] });
        await expectUndone(before, activeBefore, n);
      });

      it('never-right + slotted: O comes back and closes P again', async () => {
        const [p, o] = await slottedChain();
        const before = await rows();
        const activeBefore = await activeIds();

        const n = await fixNeverRight(o.id, DENVER);
        const mid = await rows();
        expect(mid.get(o.id)!.neverTrue).toBe(true);
        expect(mid.get(p.id)!.closedBy).toBe(n);

        const out = await revert({ id: n, restore: [o.id] });
        expect(out).toEqual({ reverted: [n], restored: [o.id], resettled: [p.id] });
        await expectUndone(before, activeBefore, n);
        expect((await rows()).get(p.id)!.closedBy).toBe(o.id);
      });

      it('never-right + slot-less: the retracted row comes back without the label', async () => {
        const o = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JUN,
        });
        const before = await rows();
        const activeBefore = await activeIds();

        const n = await fixNeverRight(o.id, {
          about: 'user',
          relation: 'likes_artist',
          value: 'Sade',
          when: SEP,
        });
        expect((await rows()).get(o.id)!.neverTrue).toBe(true);

        const out = await revert({ id: n, restore: [o.id] });
        expect(out).toEqual({ reverted: [n], restored: [o.id], resettled: [] });
        await expectUndone(before, activeBefore, n);
      });

      it('refuses once a newer row has closed N: nothing moves', async () => {
        const [, o] = await slottedChain();
        const n = await fixChanged(o.id, DENVER);
        // A later value lands in the same chain after the Fix and closes N.
        const later = await recordOne({ ...DENVER, value: 'Austin', when: '2023-12-01T00:00:00.000Z', provenance: 'human' });
        const settled = await rows();
        expect(settled.get(n)!.closedBy).toBe(later.id);

        expect(await revert({ id: n, restore: [o.id] })).toEqual({
          reverted: [],
          restored: [],
          resettled: [],
        });
        expect(await rows()).toEqual(settled);
      });

      it('a Fix whose new row landed in a different chain: N is retracted, O was never closed', async () => {
        const [p, o] = await slottedChain();
        const before = await rows();
        const activeBefore = await activeIds();
        // "It changed", but the new relation derives a different slot, so the
        // slot rule never reached O (and `by` refuses a slotted O).
        const n = await fixChanged(o.id, {
          about: 'user',
          relation: 'works_at',
          value: 'Acme',
          when: SEP,
          slot: 'works_at',
        });
        expect('until' in (await rows()).get(o.id)!).toBe(false);

        expect(await revert({ id: n, restore: [o.id] })).toEqual({
          reverted: [n],
          restored: [],
          resettled: [],
        });
        await expectUndone(before, activeBefore, n);
        expect((await rows()).get(p.id)!.closedBy).toBe(o.id);
      });

      it('a second revert is a no-op', async () => {
        const [, o] = await slottedChain();
        const n = await fixNeverRight(o.id, DENVER);
        expect((await revert({ id: n, restore: [o.id] })).reverted).toEqual([n]);

        const settled = await rows();
        expect(await revert({ id: n, restore: [o.id] })).toEqual({
          reverted: [],
          restored: [],
          resettled: [],
        });
        expect(await rows()).toEqual(settled);
      });

      it('refuses a foreign owner and a foreign tenant, touching nothing', async () => {
        const team = makeCtx('agent-team', 'u');
        const [, o] = (
          await record(
            {
              statements: [
                {
                  about: 'user',
                  relation: 'lives_in',
                  value: 'Boston',
                  when: JAN,
                  slot: 'lives_in',
                  ownerUserId: 'owner-alice',
                },
                {
                  about: 'user',
                  relation: 'lives_in',
                  value: 'Seattle',
                  when: JUN,
                  slot: 'lives_in',
                  ownerUserId: 'owner-alice',
                },
              ],
            },
            team,
          )
        ).records as [RecordedStatement, RecordedStatement];
        const before = await rows(team);
        const activeBefore = await activeIds(team);
        const n = await fixChanged(
          o.id,
          { ...DENVER, ownerUserId: 'owner-alice' },
          team,
          'owner-alice',
        );
        const mid = await rows(team);

        const empty = { reverted: [], restored: [], resettled: [] };
        expect(await revert({ id: n, restore: [o.id], ownerUserId: 'owner-bob' }, team)).toEqual(
          empty,
        );
        expect(await revert({ id: n, restore: [o.id] }, makeCtx('agent-b', 'user-b'))).toEqual(
          empty,
        );
        expect(await rows(team)).toEqual(mid);

        // The owner herself can.
        const out = await revert({ id: n, restore: [o.id], ownerUserId: 'owner-alice' }, team);
        expect(out).toEqual({ reverted: [n], restored: [o.id], resettled: [] });
        await expectUndone(before, activeBefore, n, team);
      });

      it('does not re-open a plain Forget of the restore row, but still retracts N', async () => {
        const o = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JUN,
        });
        await supersede([o.id]);
        const oBefore = (await rows()).get(o.id);
        const n = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Sade',
          when: SEP,
          provenance: 'human',
        });

        const out = await revert({ id: n.id, restore: [o.id] });
        expect(out).toEqual({ reverted: [n.id], restored: [], resettled: [] });
        const after = await rows();
        expect(after.get(o.id)).toEqual(oBefore);
        expect(after.get(n.id)!.until).toBeDefined();
        expect(await activeIds()).toEqual([]);
      });

      it.each<[string, (o: string) => Promise<string>]>([
        [
          'it was erased',
          async (o) => {
            const out = await bus.call<EraseInput, EraseOutput>('memory:facts:erase', makeCtx(), { ids: [o] });
            expect(out).toEqual({ erased: [o] });
            return o;
          },
        ],
        ['it never existed', async () => 'no-such-row'],
        [
          "it is another owner's",
          async () => (await recordOne({ ...DENVER, about: 'nina', ownerUserId: 'owner-bob' })).id,
        ],
      ])('changes nothing when there is no row to restore: %s', async (_label, restoreFor) => {
        const artist = { about: 'user', relation: 'likes_artist', ownerUserId: 'owner-alice' };
        const o = await recordOne({ ...artist, value: 'Khalid', when: JUN });
        const n = await fixChanged(o.id, { ...artist, value: 'Sade', when: SEP });
        const restore = await restoreFor(o.id);
        const before = await rows();

        expect(await revert({ id: n, restore: [restore], ownerUserId: 'owner-alice' })).toEqual({
          reverted: [],
          restored: [],
          resettled: [],
        });
        expect(await rows()).toEqual(before);
        expect(await activeIds()).toEqual([n]);
      });

      /**
       * `a` and `b`, two artists without a slot, and `n`, which a Fix saves in
       * their place. Each case closes the ones its Fix would.
       */
      async function twoAndTheirFix(): Promise<{ a: string; b: string; n: string }> {
        const artist = { about: 'user', relation: 'likes_artist', ownerUserId: 'owner-alice' };
        const { records } = await record({
          statements: [
            { ...artist, value: 'Khalid', when: JAN },
            { ...artist, value: 'Adele', when: JUN },
          ],
        });
        const [a, b] = records.map((r) => r.id) as [string, string];
        const n = (await recordOne({ ...artist, value: 'Sade', when: SEP, provenance: 'human' })).id;
        return { a, b, n };
      }

      it('opens every memory the correction closed', async () => {
        const { a, b, n } = await twoAndTheirFix();
        const before = await rows();
        before.delete(n);
        expect((await supersedeBy([a, b], n)).closed).toEqual([a, b]);
        expect(await activeIds()).toEqual([n]);

        expect(await revert({ id: n, restore: [a, b] })).toEqual({
          reverted: [n],
          restored: [a, b],
          resettled: [],
        });
        await expectUndone(before, [a, b].sort(), n);
      });

      it('answers in the order asked, each memory once', async () => {
        const { a, b, n } = await twoAndTheirFix();
        await supersedeBy([a, b], n);
        expect((await revert({ id: n, restore: [b, a, b] })).restored).toEqual([b, a]);
      });

      it('settles the chain of every memory it opens', async () => {
        const home = { about: 'user', relation: 'lives_in', slot: 'lives_in' };
        const job = { about: 'user', relation: 'works_at', slot: 'works_at' };
        const { records } = await record({
          statements: [
            { ...home, value: 'Boston', when: JAN },
            { ...home, value: 'Seattle', when: JUN },
            { ...job, value: 'Acme', when: JAN },
            { ...job, value: 'Globex', when: JUN },
          ],
        });
        const [boston, seattle, acme, globex] = records.map((r) => r.id) as [string, string, string, string];
        const before = await rows();
        const activeBefore = await activeIds();
        expect(activeBefore).toEqual([seattle, globex].sort());

        // Never right, both of them: what each had closed is open again.
        await supersedeNeverTrue([seattle, globex]);
        const n = (await recordOne({ ...DENVER, provenance: 'human' })).id;
        expect(await activeIds()).toEqual([n, acme].sort());

        expect(await revert({ id: n, restore: [seattle, globex] })).toEqual({
          reverted: [n],
          restored: [seattle, globex],
          resettled: [boston, acme],
        });
        await expectUndone(before, activeBefore, n);
      });

      it("leaves alone what the correction didn't close", async () => {
        const { a, b, n } = await twoAndTheirFix();
        await supersede([b]);
        const forgotten = (await rows()).get(b);
        expect((await supersedeBy([a, b], n)).closed).toEqual([a]);

        expect(await revert({ id: n, restore: [a, b] })).toEqual({
          reverted: [n],
          restored: [a],
          resettled: [],
        });
        expect((await rows()).get(b)).toEqual(forgotten);
        expect(await activeIds()).toEqual([a]);
      });

      it("someone else's memory in the list stays closed", async () => {
        const { a, n } = await twoAndTheirFix();
        const theirs = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Bowie',
          when: JUN,
          ownerUserId: 'owner-bob',
        });
        // Closed by `n` as well, so only its owner keeps it closed.
        expect((await supersedeBy([a, theirs.id], n)).closed).toEqual([a, theirs.id]);
        const closed = (await rows()).get(theirs.id);

        expect(await revert({ id: n, restore: [theirs.id, a], ownerUserId: 'owner-alice' })).toEqual({
          reverted: [n],
          restored: [a],
          resettled: [],
        });
        expect((await rows()).get(theirs.id)).toEqual(closed);
      });

      it('opens the ones that are left, and changes nothing once all are erased', async () => {
        const erase = (ids: string[]) =>
          bus.call<EraseInput, EraseOutput>('memory:facts:erase', makeCtx(), { ids });

        const one = await twoAndTheirFix();
        await supersedeBy([one.a, one.b], one.n);
        expect(await erase([one.a])).toEqual({ erased: [one.a] });
        expect(await revert({ id: one.n, restore: [one.a, one.b] })).toEqual({
          reverted: [one.n],
          restored: [one.b],
          resettled: [],
        });
        expect(await activeIds()).toEqual([one.b]);

        const both = await twoAndTheirFix();
        await supersedeBy([both.a, both.b], both.n);
        expect(await erase([both.a, both.b])).toEqual({ erased: [both.a, both.b] });
        const before = await rows();
        expect(await revert({ id: both.n, restore: [both.a, both.b] })).toEqual({
          reverted: [],
          restored: [],
          resettled: [],
        });
        expect(await rows()).toEqual(before);
        expect(await activeIds()).toEqual([one.b, both.n].sort());
      });

      it.each(['extracted', 'agent'] as const)(
        'the restored row keeps its own provenance (%s)',
        async (provenance) => {
          const [, o] = await slottedChain(provenance);
          const n = await fixChanged(o.id, DENVER);
          expect((await revert({ id: n, restore: [o.id] })).restored).toEqual([o.id]);
          const row = (await rows()).get(o.id)!;
          expect(row.provenance).toBe(provenance);
          expect('until' in row).toBe(false);
        },
      );

      it.each<[string, (n: string, a: string) => string[]]>([
        ['alone', (n) => [n]],
        ['beside another', (n, a) => [a, n]],
      ])('a list that holds `id` itself is a no-op: %s', async (_label, restoreFor) => {
        const { a, n } = await twoAndTheirFix();
        await supersedeBy([a], n);
        const before = await rows();
        expect(await revert({ id: n, restore: restoreFor(n, a) })).toEqual({
          reverted: [],
          restored: [],
          resettled: [],
        });
        expect(await rows()).toEqual(before);
      });

      it.each([
        ['id missing', (n: string, o: string) => ({ restore: [o] })],
        ['id empty', (_n: string, o: string) => ({ id: '', restore: [o] })],
        ['id not a string', (_n: string, o: string) => ({ id: 7, restore: [o] })],
        ['restore missing', (n: string) => ({ id: n })],
        ['restore not a list', (n: string, o: string) => ({ id: n, restore: o })],
        ['restore empty', (n: string) => ({ id: n, restore: [] })],
        ['an empty id in restore', (n: string, o: string) => ({ id: n, restore: [o, ''] })],
        ['a number in restore', (n: string, o: string) => ({ id: n, restore: [o, 7] })],
        ['ownerUserId empty', (n: string, o: string) => ({ id: n, restore: [o], ownerUserId: '' })],
        ['ownerUserId not a string', (n: string, o: string) => ({ id: n, restore: [o], ownerUserId: 7 })],
      ])('rejects %s with invalid-payload, changing nothing', async (_label, payloadFor) => {
        const o = await recordOne({
          about: 'user',
          relation: 'likes_artist',
          value: 'Khalid',
          when: JUN,
        });
        const n = await fixChanged(o.id, {
          about: 'user',
          relation: 'likes_artist',
          value: 'Sade',
          when: SEP,
        });
        const before = await rows();
        await expectCode('invalid-payload', () => revert(payloadFor(n, o.id)));
        expect(await rows()).toEqual(before);
      });
    });
  });
}
