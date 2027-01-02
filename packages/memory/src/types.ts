/**
 * The caller-facing memory surface — `memory:recall`, `memory:remember`,
 * `memory:correct`, `memory:forget`.
 *
 * These shapes are the product layer's whole contract with the rest of the
 * system. They are DELIBERATELY not the engine's shapes:
 *
 * - **Provenance is determined by WHICH HOOK was called, never by a payload
 *   field** (design §2.2/§3.4). There is no `provenance` anywhere below, and
 *   `memory:remember` actively REFUSES a payload that carries one. Provenance
 *   immunity (`human > agent > extracted`) is the only thing making a
 *   person's correction survive the next chat mention; a caller that could
 *   write `provenance: 'human'` could make its own note immune to correction.
 * - **`ownerUserId` is not a payload field either.** It is a SCOPE taken from
 *   `ctx`, not a hint taken from a caller (the `@ax/decisions` phrasing). A
 *   caller that could name an owner could read or retract another person's
 *   memory. On a "Just me" personal agent it is also the READ filter; where
 *   the agent's memory is shared (a team agent, or a personal agent shared
 *   with other people, TASK-1248) the read filter is the agent itself and
 *   `ownerUserId` is attribution.
 * - **Sharing is never a payload field either.** No `scope`, `visibility`,
 *   `teamId` or `agentId` below: whether memory is shared is a property of
 *   the resolved agent (`agents:resolve` on every call), not of the request.
 * - **The tenant (`agentId`) is likewise ambient**, from `ctx`.
 * - **Everyone who can use an agent may read its memory; not all may change
 *   it.** On a personal agent shared with other people only its owners may, and
 *   nobody may in a turn no person started (`mayChangeMemory`). Every hook here
 *   that changes memory refuses the rest `forbidden`, before it reads anything.
 *
 * Nothing here names a backend. No `validStart`, `valid_end`, `bankId`,
 * `rerankPool`, `poolSize`, `RRF`, `vec0`, `FTS5` or `cosine` reaches a
 * payload (CLAUDE.md invariant 1, and the boundary review in design
 * Appendix B).
 */

/**
 * The statement's epistemic category, straight from the extractor.
 *
 * **Optional passthrough, end to end.** `kind` is in the extraction prompt
 * that scored 87.4% and has no measured consumer beyond evidence rendering,
 * so design §10.6 settled that it is carried rather than consumed: the
 * extractor's `network` becomes `kind`, the engine stores it verbatim on
 * `FactStatementInput`/`FactRecord`, and `memory:recall` forwards it. Absent
 * means absent at every hop — a row recorded without one (a human
 * `memory:remember`, a legacy row) comes back with no kind, never an invented
 * `'world'`.
 */
export type MemoryStatementKind = 'world' | 'experience' | 'observation' | 'opinion';

/** One recalled statement, as `memory:recall` renders it. */
export interface MemoryStatement {
  id: string;
  /** Canonical subject. The speaker arrives already rewritten (see `subject.ts`). */
  about: string;
  /** Free text — what retrieval reads. Never a key. */
  relation: string;
  value: string;
  /** ISO-8601 instant the statement became true. */
  when: string;
  /** Set only when this statement has been closed by a later one. */
  until?: string;
  /** See {@link MemoryStatementKind} — absent when the row has none. */
  kind?: MemoryStatementKind;
  slot?: string;
  closedBy?: string;
  /**
   * Why a row is not current. `replaced`/`forgotten`/`retracted` describe a
   * closed row (`until` set):
   *
   * - `replaced` — a later row in the same slot closed it (`closedBy`).
   * - `forgotten` — a person retracted it (`memory:forget`), which says
   *   nothing about whether it once held.
   * - `retracted` — a person told the agent it was NEVER right (`memory_fix`
   *   with `reason: 'never-right'`). Same closure columns as `forgotten`; told
   *   apart by the engine's stored never-true bit, never by guessing.
   *
   * `overridden` appears only on history reads (`activeOnly: false`), on a
   * row that is still ACTIVE but that the equivalent active read hides
   * because a higher-provenance row outranks it. (A re-mention of a
   * RETRACTED value is not marked: history leaves it out, TASK-665.)
   */
  closure?: 'replaced' | 'forgotten' | 'retracted' | 'overridden';
  /**
   * Who saved a row that was not extracted from a conversation: `person` for
   * `memory:remember`, `agent` for `memory_note`. Absent for extracted rows
   * and unknown provenance. A read-only display coarsening of provenance —
   * provenance itself is still never accepted on any input payload.
   */
  savedBy?: 'person' | 'agent';
  whenText?: string;
  /**
   * Who or what the row is about, as a person reads it. `you` for the caller's
   * own key, and for no one else: never in an outsider's turn, never for a
   * member whose name reads as "you". On a team agent the key of another
   * current member of its team reads as their display name (TASK-1209,
   * `member-names.ts`), and so, on a personal agent shared with other people,
   * does the key of anyone who can use it now (TASK-1248). Any other person's
   * key reads `a teammate`, as it does on a Just-me agent. Never a raw id,
   * never an email. Any other subject reads as its words (`launch_plan` →
   * `launch plan`).
   */
  aboutText?: string;
  /**
   * A 1-based ordinal LOCAL TO ONE ANSWER. Two statements carrying the same
   * number in the same `memory:recall` answer were recorded in the same
   * conversation; that is all this number claims. It is not an id, it is not
   * stable across answers (a different recall may hand the same underlying
   * conversation a different number, or none at all if it falls outside the
   * page), and it reveals nothing about WHICH conversation a row came from —
   * the raw conversation id never reaches this payload. Absent when the row
   * was recorded outside a conversation (`memory:remember`, `memory_note`
   * without one) or during a routine run, whose hidden per-fire conversation
   * is not one the person had (TASK-616) — otherwise skill-reflection's own
   * passes would count toward the gate below.
   *
   * Exists so recurrence — "this procedure showed up in 2+ distinct
   * conversations", the gate the `skill-reflection` routine reads — is
   * answerable from `memory:recall` alone, without handing callers a
   * conversation id to key off of.
   */
  conversation?: number;
  /**
   * The source turn's id in the conversation's display log — the id the chat
   * UI keys its messages on, so a feed can point at the message a statement
   * came from (TASK-626). Opaque: memory never parses it. Present only on
   * rows extracted incrementally from the canonical transcript (TASK-625);
   * absent on `chat:end`-only extraction, `memory:remember` and
   * `memory_note` rows.
   */
  sourceTurnId?: string;
  /**
   * `'shared'` when the statement was learned in a conversation people
   * without access to the agent could read (TASK-1091), with no exception
   * (TASK-1209). A read-only display field: absent for a private row and for
   * one stored before memory kept audiences, and refused on every input
   * payload.
   */
  audience?: 'shared';
}

/**
 * ⚠ **`at` is deliberately absent, and the design table is why it looks
 * missing.** Design §2.2's hook row reads `{query?, about?, at?, activeOnly?,
 * limit}`, but §4.2 is the section that decides: point-in-time travel
 * (`at`/`temporalAnchor`) is "the footgun §4.2 keeps off the agent-facing
 * tool", and neither engine implements it — `@ax/memory-facts-contract`'s
 * `RecallInput` has no `at` and says so in as many words. Declaring one here
 * would be a field with nothing behind it: a caller sets it, gets a `200`, and
 * silently receives the un-travelled answer.
 *
 * `activeOnly: false` is the supported neighbour — history, not time travel.
 * It returns closed rows alongside active ones so a question about a
 * TRANSITION ("when did I change jobs") is answerable, without letting a
 * caller ask what we believed on some particular Tuesday.
 *
 * Re-adding `at` is a hook-surface change and needs the engines first. Do not
 * add it here as a passthrough.
 */
export interface MemoryRecallInput {
  /**
   * Free text to retrieve by. Present, the answer is ranked by relevance;
   * absent, it is the recency listing. Whether ranked retrieval is available
   * at all is the engine's business, and its absence surfaces through
   * {@link MemoryRecallOutput.degraded} rather than silently.
   */
  query?: string;
  /**
   * Narrow to one subject. `'user'` is rewritten to the caller's own subject
   * key exactly as a write is, so a read finds what a write stored.
   */
  about?: string;
  /**
   * Defaults to `true` — only currently-active statements. `false` is the
   * history read: closed rows too, with one exception — a re-mention of a
   * value the person marked never right is left out, active or closed,
   * unless the person restated it (TASK-665).
   */
  activeOnly?: boolean;
  profile?: boolean;
  /** Defaults to {@link DEFAULT_RECALL_LIMIT}. */
  limit?: number;
  /**
   * Only the statements extracted from THIS conversation — the feed behind
   * "What I learned in this chat" (TASK-626). A non-empty string when set;
   * cannot combine with `query` or `profile`.
   *
   * Always owner-scoped to the caller, on a team agent too: a conversation
   * belongs to one person, so the answer is only the caller's own rows from
   * it, and a teammate's conversation id answers nothing rather than their
   * facts. The id is an opaque handle the caller already holds; it is a
   * filter, never an authority field — ownership still comes from `ctx`.
   */
  conversationId?: string;
}

export interface MemoryRecallOutput {
  statements: MemoryStatement[];
  /**
   * What was degraded about THIS answer — empty when nothing was (design
   * §4.4). Passed through from the engine **verbatim**: not re-derived, not
   * re-ordered, not filtered, not "corrected".
   *
   * Typed as `string[]` rather than a copy of the engine's flag union on
   * purpose. The vocabulary is the engine's to grow, and a local copy of the
   * union here would be a second source of truth for it (invariant 4) that
   * silently dropped any flag a newer engine raised.
   *
   * ⚠ **The asymmetry is intentional — do not "fix" it.** On an empty store
   * with no providers a fusion backend raises `'semantic'` but not
   * `'ranking'`, because embedding is store-independent (the *query* is
   * embedded) while reranking is pool-dependent (there is no pool to
   * reorder). It is pinned by an engine contract case.
   */
  degraded: string[];
  /**
   * Whose memory this answer is from. `'personal'`: the caller's own, on a
   * "Just me" agent. `'team'`: this agent's memory, shared with everyone who
   * can use it: a team agent, or a personal agent shared with other people
   * (TASK-1248). The name predates sharing; read `'team'` as "shared".
   */
  visibility?: 'personal' | 'team';
}

export interface MemoryRememberInput {
  about: string;
  relation: string;
  value: string;
  /** ISO-8601 with an explicit offset. Defaults to now. */
  when?: string;
}

export interface MemoryRememberOutput {
  id: string;
}

/**
 * The most memories that one sentence on a page can stand on, and so the most
 * that one correction replaces and that its Undo brings back. One number for
 * whoever writes the sentence and whoever corrects it: a sentence that one
 * allows and the other refuses could be read, but never corrected.
 */
export const MEMORIES_IN_A_SENTENCE_MAX = 60;

/**
 * `memory:correct` input: a person says what is right instead of what memory
 * says. 1 to `MEMORIES_IN_A_SENTENCE_MAX` live memories that say one thing, and
 * the new value.
 *
 * What the new ones are about, and their relation, come from the old ones. It
 * is the person's word because of the hook, as for `memory:remember`, and true
 * from now. A payload with any other field is refused.
 *
 * Every id has to be a live memory the caller may change: open, and not one
 * that recall hides because its value was replaced or never right. If one isn't,
 * the call is refused `not-in-use` and nothing is written. The refusal is
 * the same for a closed, a hidden, an unknown and another person's id, so it
 * tells nothing about who has what. A payload that is wrong itself is refused
 * `invalid-payload`.
 *
 * - **With slots:** one new memory in each `(about, slot)`, and it takes the
 *   place of all that is live there. Those without a slot are closed by the
 *   first new one.
 * - **Without:** one new memory, with the subject and relation of the newest,
 *   and no slot either. So it can't end a memory that nobody named.
 *
 * The old ones are closed as `replaced`, never as `forgotten` or `retracted`.
 *
 * The value is saved without the label a page shows before it: "Priya
 * prefers: cider" becomes "cider". `saved` says what it became.
 *
 * ⚠ **When the store fails halfway.** The new ones are saved together or not at
 * all. If closing the old ones then fails, the new ones are taken back, and
 * memory is as it was. If that fails too, the new ones stand beside old ones
 * that are still live. An old one is never closed with nothing in its place.
 */
export interface MemoryCorrectInput {
  ids: string[];
  value: string;
}

/** One new memory in each slot, or one in all. `replaced`: which of `ids` it took the place of. */
export interface MemoryCorrectOutput {
  saved: { id: string; value: string; replaced: string[] }[];
}

/**
 * `memory:forget` input. Besides closing the named memories, a Forget:
 *
 * - closes every other copy of the same fact, and leaves a different value alone;
 * - takes them out of the files an agent can read (`export-render.ts`);
 * - keeps them from being picked up from chat again (`observer.ts`'s
 *   `withoutRetractedTwins`). Undo brings them back, and so does a note the
 *   person asks the agent to save.
 *
 * The rows stay in the store as `closure: 'forgotten'`, for Undo and History,
 * until the daily sweep erases them after 30 days (`erase.ts`).
 *
 * Every id has to say something that is in use: an open memory, or one that was
 * replaced while an open one says the same, and that one goes. One forgotten
 * before is fine too, or a second press after a lost answer would fail. If one
 * is neither, the call is refused `not-in-use` and nothing is written. The
 * refusal is the same for a replaced, an unknown and another person's id, so
 * it tells nothing about who has what.
 */
export interface MemoryForgetInput {
  ids: string[];
  /**
   * Also forget what a person had corrected to these. Without it an old value
   * can be in use again: forget "Denver", and "Boston" is back, which the same
   * person had said was wrong.
   *
   * Only what a person's own words had replaced. An older value that a chat had
   * learned something over still comes back, because then it is the newer one
   * that was wrong. `memory:unforget` of the same ids brings all of it back.
   */
  correctedToo?: true;
}

/**
 * Empty, because there is one good outcome: what was named isn't in use any
 * more. Which other copies went with it is not said.
 */
export type MemoryForgetOutput = Record<string, never>;

/**
 * `memory:unforget` input (TASK-630) — Undo for a Forget. Puts the forgotten
 * memories back AS THEY WERE: same id, and the same "who saved it" — an
 * agent-saved memory comes back agent-saved, not re-saved as the person who
 * pressed Undo. Scoped exactly like `memory:forget`: whoever could forget a
 * memory can bring it back, and nobody else. The copies that Forget closed
 * come back with it, also when the named memory had been replaced and only a
 * copy of it was in use.
 */
export interface MemoryUnforgetInput {
  ids: string[];
}

/**
 * `restored` lists the ids whose Forget is undone, in the caller's order: that
 * memory is no longer forgotten, or it had been replaced and the copy that went
 * in its place is no longer forgotten. An id for which nothing was forgotten
 * (still in effect, missing) or that the caller may not touch is simply absent.
 *
 * This names ids, because one of them can be back in use already and the rest
 * still come back. That is no existence oracle: an id outside the caller's scope is
 * absent whether it exists or not, and every id inside it is one the caller
 * can already read back from its own History.
 */
export interface MemoryUnforgetOutput {
  restored: string[];
}

/**
 * `memory:uncorrect` input: Undo for a correction. It is what `memory:correct`
 * answered, without the values. For a fix the agent made, it is the one new
 * memory and the one it fixed.
 *
 * Undo takes each new memory back (it is then forgotten like any other) and
 * puts the old ones back exactly as they were: same id, same "who saved it",
 * and not "replaced" or "never right" any more. It is not `memory:unforget`: a
 * replaced memory was never forgotten, so there is nothing to unforget.
 *
 * Scoped exactly like `memory:forget`: whoever could forget the new memories
 * can undo the correction, and nobody else.
 */
export interface MemoryUncorrectInput {
  saved: { id: string; replaced: string[] }[];
}

/**
 * `undone` is true when this call took any of `saved` back. One is left alone
 * when it is no longer in effect (a second Undo, a retry after a lost response,
 * a second tab), when all it replaced has been erased (then it stays in
 * effect), or when the caller may not touch it. No oracle: an out-of-scope id
 * and a missing one read the same.
 *
 * Each is taken back on its own. If the store fails between two, asking again
 * finishes it.
 */
export interface MemoryUncorrectOutput {
  undone: boolean;
}

/** No subject id: another person's key is never handed out. */
export interface PageMemory {
  id: string;
  aboutText: string;
  relation: string;
  value: string;
  when: string;
  savedBy?: 'person' | 'agent';
}

/**
 * An agent's memory as pages, for a person who looks at it. `memory:pages`
 * takes `{}`. `forbidden` for a turn that may not read all of the memory.
 */
export interface MemoryPagesOutput {
  /** More than one person can read this memory. */
  shared: boolean;
  canChange: boolean;
  sorting: 'idle' | 'working' | 'stopped';
  /** How many memories there are, and how many of them are still to be sorted: not those that a pass leaves out. */
  total: number;
  unsorted: number;
  topics: {
    id: string;
    name: string;
    things: {
      id: string;
      name: string;
      /** Finished. These come last. */
      over: boolean;
      /** Without a `text`: a memory shown as it is. */
      sentences: { text?: string; memories: PageMemory[] }[];
      more: PageMemory[];
    }[];
    /** What the agent said itself, about any thing in this topic, listed or not. */
    told: PageMemory[];
  }[];
  /** The other topics this memory could have. Their pages are empty, and somebody can still be on one, or come back to it. */
  emptyTopics: { id: string; name: string }[];
  /**
   * What was forgotten in the last 30 days, newest first. Empty when the caller
   * can't change this memory. `thing`: all of it. `text`: a sentence. `memory`:
   * one that was on a page. None of them: one that never was. Undo is
   * `memory:unforget` with the ids.
   */
  forgotten: { at: string; ids: string[]; thing?: string; text?: string; memory?: PageMemory }[];
}

/**
 * Everything about one thing on the page, by its id there. `not-in-use` when it
 * isn't there any more. From then on nothing new that names it is noted either. When it is a colleague on a shared
 * agent, nothing that they say about themselves is, whoever of them asks.
 * `memory:unforget` with the id of a memory of that thing ends that, and so does a yes to the agent.
 */
export interface MemoryForgetThingInput {
  thing: string;
}

/** All that was closed. Undo is `memory:unforget` with these. */
export interface MemoryForgetThingOutput {
  ids: string[];
}

/**
 * `memory:status` output — whether background extraction is working for the
 * CALLER. Answers only for `ctx.userId`; the input carries no user id, so no
 * caller can probe another person's state.
 *
 * `'ok'` means "not known to be paused", not "verified working": right after
 * a host restart, before any `chat:end` has run, every user reads `'ok'`.
 *
 * `conversation` is present only when the input named a `conversationId`
 * (TASK-626): the caller's own extraction state for that conversation, read
 * from the same tracker `memory:conversation-activity` is fired from. It has
 * no `'paused'` — pausing is per user and is `extraction` above, one source
 * of truth.
 */
export type MemoryStatusOutput = (
  | { extraction: 'paused'; reason: 'missing-credential' }
  | { extraction: 'ok' }
) & { conversation?: { state: MemoryConversationExtractionState } };

/**
 * `memory:status` input. Every field optional, and `{}` / no input at all
 * mean what they always did. There is deliberately no user id: the answer is
 * for `ctx.userId`, so nobody can probe another person's state.
 */
export interface MemoryStatusInput {
  /** A non-empty string when set. Adds `conversation` to the output. */
  conversationId?: string;
}

/**
 * A conversation's extraction state as `memory:status` reports it. Absent
 * any tracked pass, `'idle'` — including right after a host restart, since
 * the tracker is in-process.
 */
export type MemoryConversationExtractionState = 'idle' | 'extracting' | 'failed';

/**
 * Payload of `memory:conversation-activity` (TASK-626), fired by
 * `@ax/memory` around each incremental extraction pass that had new turns to
 * extract — never for a routine run, never for a pass with nothing new.
 *
 * - `extracting` — a pass started;
 * - then EXACTLY ONE of: `recorded` (with the ids written), `idle` (the pass
 *   finished without recording — nothing durable, a timeout, an unreadable
 *   answer; those turns are done), `failed` (something threw; the turns are
 *   retried by the next pass), or `paused` (the caller has no usable
 *   credential — see `memory:status.extraction`).
 *
 * `statementIds` only on `recorded`. Never statement text: the rows come from
 * untrusted dialogue, and a subscriber is free to log its payload. Read them
 * back with `memory:recall({ conversationId })`, which is owner-scoped.
 */
export interface MemoryConversationActivity {
  conversationId: string;
  userId: string;
  state: 'extracting' | 'recorded' | 'idle' | 'failed' | 'paused';
  statementIds?: string[];
}

/**
 * How many statements `memory:recall` returns when the caller names no limit.
 * A ceiling the engine may lower further; never a target.
 */
export const DEFAULT_RECALL_LIMIT = 20;

/**
 * One statement as the model was handed it by `memory_recall` — a snapshot
 * taken when the tool answered, read back by `memory:recall-receipts`
 * (TASK-628).
 *
 * Only the recall-surface fields that describe the statement itself. The
 * per-answer ones (`conversation` ordinal, `whenText`, `closure`, `closedBy`)
 * and `sourceTurnId` are left out: they were true of one answer, not of the
 * statement, and a later read would present them as current.
 */
export type MemoryUsedStatement = Pick<
  MemoryStatement,
  'id' | 'about' | 'relation' | 'value' | 'when' | 'until' | 'kind' | 'slot' | 'savedBy' | 'aboutText'
> & {
  /**
   * The row's CURRENT closure when it has been closed since the answer —
   * see {@link MemoryStatement.closure}. Absent means still in effect, or
   * not determinable (the status read failed or did not reach the row).
   */
  closedSince?: 'replaced' | 'forgotten' | 'retracted';
};

/** Supporting evidence explicitly selected for an answer, with its recall timestamp. */
export interface MemoryRecallReceipt {
  /** ISO-8601 instant the tool answered. */
  at: string;
  statements: MemoryUsedStatement[];
}

/** One change a reply made to memory. */
export interface MemoryChange {
  /** Random, only to remove it again. */
  id: string;
  /** ISO-8601, taken before the change. */
  at: string;
  kind: 'saved' | 'fixed' | 'forgot';
  /** What was there: `fixed` (one) and `forgot`. */
  before: MemoryUsedStatement[];
  /** What is there now: `saved` and `fixed`. */
  after?: MemoryUsedStatement;
  // Worked out on read, never stored. At most one of the two.
  /** It was taken back. */
  undone?: true;
  /** It changed again since, or is gone: Undo would do nothing. */
  final?: true;
}

/**
 * `memory:recall-receipts` input. The conversation is a filter, never an
 * authority: a receipt is returned only when it was recorded for
 * `ctx.agentId` AND `ctx.userId`.
 */
export interface MemoryRecallReceiptsInput {
  conversationId: string;
}

export interface MemoryRecallReceiptsOutput {
  /** Oldest first. Empty when none were recorded, or none are the caller's. */
  receipts: MemoryRecallReceipt[];
  /** What the caller's replies changed here, oldest first. Absent when nothing did. */
  changes?: MemoryChange[];
  /** As {@link MemoryRecallOutput.visibility}: `'team'` reads as "shared". */
  visibility?: 'personal' | 'team';
}
