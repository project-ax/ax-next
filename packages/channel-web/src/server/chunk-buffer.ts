import type { PermissionRequest, PhaseKind, StreamChunk } from './types.js';

// ---------------------------------------------------------------------------
// Per-reqId chunk ring buffer for SSE reconnect tail.
//
// Single-replica only (Invariant J7 — the per-reqId chunk ring buffer
// itself; J8 is the Origin/CSRF allow-list, distinct concern). This buffer
// is replica-local, so the k8s chart REFUSES to render replicas > 1
// (ax-next.validateHostReplicas in deploy/charts/ax-next/templates/
// _helpers.tpl). A distributed stream broker (redis stream, postgres
// logical replication, etc.) is the tracked follow-up that would lift that
// guard; the chunk-buffer interface is the boundary the SSE handler talks
// to and stays the same shape when it lands.
//
// Capacity / TTL constants are deliberately conservative:
//
//   MAX_CHUNKS_PER_REQ_ID — 20,000, and MAX_BYTES_PER_REQ_ID — 4 MiB
//     A whole turn, because a page reloaded mid-turn replays it from here
//     (the runner stores a reply only when it ends). Past either cap the
//     oldest frames drop and a reattaching client sees the gap banner.
//
//   IDLE_TTL_MS — 15 min
//     Time since last write before the entry is evictable. Long enough
//     that a long, quiet command does not cost a reload its history. The
//     chat:turn-end subscriber explicitly evicts on success so this TTL is
//     mostly the "browser closed mid-stream" path.
//
//   SWEEP_INTERVAL_MS — 30 s
//     One timer per buffer instance. Walks all entries and drops any
//     past TTL. setInterval is .unref()'d so a buffer hanging around in
//     a process that's otherwise idle doesn't keep the event loop alive.
// ---------------------------------------------------------------------------

/*
  A page reloaded mid-turn reattaches and replays the WHOLE turn from this
  buffer (`liveReqId` on the agent detail), because the runner stores a reply
  only when it ends. So a turn has to fit: generous on count, bounded on
  bytes, and not reclaimed while a long command runs quietly. Past either cap
  the oldest frames drop and a reattaching page sees the gap banner rather
  than a silently short reply (TASK-23).
*/
export const MAX_CHUNKS_PER_REQ_ID = 20_000;
export const MAX_BYTES_PER_REQ_ID = 4 * 1024 * 1024;
export const IDLE_TTL_MS = 15 * 60_000;

/** What a frame costs to hold: its serialized length (what the replay writes). */
function frameBytes(chunk: StreamChunk): number {
  return JSON.stringify(chunk).length;
}
export const SWEEP_INTERVAL_MS = 30_000;

// Ceiling on how many distinct pending approval cards we retain per
// conversation. A turn proposes at most a handful of cap-bearing skills; this
// bound just stops a pathological loop (an agent re-proposing endlessly) from
// growing the per-conversation card list without limit. Oldest is dropped on
// overflow. Cards are keyed by skillId, so a re-proposal of the SAME skill
// updates in place and never counts twice (see appendPermissionCard).
const MAX_PENDING_CARDS_PER_CONV = 16;

// DEFAULT ceiling on how long a cursor-only shell (a TTL-reclaimed entry whose
// monotonic seq we keep so a still-live quiet turn doesn't reset to 1 — Codex
// P1) may linger without being revived or explicitly evicted, used when the
// caller doesn't pass `shellMaxAgeMs`. A real turn fires its terminal
// chat:turn-end / chat:turn-error within the chat run timeout
// (DEFAULT_CHAT_TIMEOUT_MS = 10 min in @ax/chat-orchestrator), which evicts the
// reqId; this default sits comfortably above that so a legitimately-quiet live
// turn is never dropped early, while a genuinely orphaned shell — a runner that
// crashed before firing any terminal hook, or a malformed event — is still
// reaped instead of leaking one map entry per abandoned reqId (Codex P2). When
// operators raise AX_CHAT_TIMEOUT_MS above this, the channel-web plugin passes a
// larger `shellMaxAgeMs` derived from that timeout so the ceiling always stays
// above the max live turn duration (Codex P2 round 2).
const SHELL_MAX_AGE_MS = 15 * 60_000;

interface BufferEntry {
  chunks: StreamChunk[];
  /** Serialized size of `chunks`, kept under MAX_BYTES_PER_REQ_ID. */
  bytes: number;
  /**
   * Next per-reqId monotonic sequence number to mint (1-based). Incremented on
   * every `append` and stamped onto the buffered frame (TASK-23). Keeps
   * climbing past the MAX_CHUNKS cap drop, so a client whose last-seen seq
   * falls below the retained tail's first seq detects the hole and falls back
   * to the visible banner rather than silently rendering a truncated reply.
   *
   * It also SURVIVES the IDLE_TTL sweep (the entry becomes a lightweight
   * cursor-only shell — see `reclaimed`) so a still-live turn that goes quiet
   * past the TTL (e.g. a long tool call) never has its counter reset to 1
   * underneath a connected client — a reset would make the client silently
   * dedup the post-quiet chunks as duplicates. Only `evictReqId` (the real
   * turn-end / turn-error boundary) resets the cursor.
   */
  nextSeq: number;
  /**
   * True once the IDLE_TTL sweep has reclaimed this entry's heavy fields
   * (chunk array, phase, turn-error) but KEPT the `nextSeq` cursor alive
   * (Codex P1, TASK-23). A reclaimed shell holds only the monotonic cursor; it
   * is NOT swept on the normal IDLE_TTL cadence (that would reset seq mid-turn)
   * — it is dropped by `evictReqId` (the real turn boundary), by a later stored
   * turn-error, or, as a backstop against a runner that crashed before firing
   * any terminal hook, once it ages past SHELL_MAX_AGE_MS (see `reclaimedAtMs`).
   * FAULTA-5 guarantees every turn fires a terminal chat:turn-end /
   * chat:turn-error, which evicts the reqId, so shells are reliably reclaimed at
   * turn end and don't accumulate in the common case.
   */
  reclaimed: boolean;
  /**
   * Wall-clock ms when this entry became a reclaimed cursor-only shell, or null
   * if it isn't a shell. The sweep drops a shell once it's older than
   * SHELL_MAX_AGE_MS so a genuinely orphaned shell (a runner that crashed before
   * firing any terminal hook) can't leak indefinitely (Codex P2). Reset to null
   * when a new chunk revives the shell.
   */
  reclaimedAtMs: number | null;
  /**
   * Latest phase event for this reqId, or null. Phase is single-slot
   * (only one in-flight phase at a time today) and is automatically
   * evicted as soon as any content chunk lands — once the model is
   * streaming text, "Starting sandbox…" is no longer the truth.
   */
  phase: PhaseKind | null;
  /**
   * Terminal turn-error reason for this reqId, or null. Single-slot. Stored
   * so an SSE handler that attaches AFTER the orchestrator fired
   * `chat:turn-error` (the pre-SSE-connect race — acute for fast session-open
   * failures like a credential-resolution error, which reject before the
   * browser opens `/api/chat/stream/:reqId`) still replays the terminal error
   * frame on connect instead of hanging on keepalives forever. The IDLE_TTL
   * sweep reaps it like any other entry once the connect window passes.
   */
  turnError: string | null;
  /**
   * TASK-160 — optional author-facing free-text detail accompanying the
   * terminal turn-error reason (e.g. the dev-service-sidecar self-diagnosis).
   * Single-slot, paired with `turnError`. Bounded + sanitized upstream
   * (formatServiceDiagnosis); rendered as untrusted text by the client.
   */
  turnErrorDetail: string | null;
  /** Wall-clock ms at the most recent append. */
  lastWriteMs: number;
}

export interface ChunkBuffer {
  /** Push a chunk into the per-reqId ring. Mints + stamps the next per-reqId
   *  monotonic `seq` (1-based; TASK-23) and RETURNS the seq-stamped frame so
   *  the buffer-fill subscriber can propagate the SAME seq to live SSE
   *  listeners (the dedup cursor must be identical on the replay and live
   *  paths). Refreshes the entry's TTL. Also evicts any pending phase slot —
   *  phase belongs to the pre-content window only, so the first content chunk
   *  supersedes it. */
  append(chunk: StreamChunk): StreamChunk;
  /** Set the latest phase for a reqId. Replaces any prior phase slot.
   *  Refreshes the entry's TTL. Ignored if a content chunk has already
   *  arrived for this reqId (phase is pre-content only). */
  appendPhase(reqId: string, phase: PhaseKind): void;
  /**
   * Record the terminal turn-error reason for a reqId so an SSE handler that
   * connects after the error fired can replay it. Replaces any prior slot and
   * refreshes the entry's TTL; creates the entry if absent (the error may be
   * the very first event for this reqId — fast pre-SSE-connect failures emit
   * no chunks or phase at all).
   */
  appendTurnError(reqId: string, reason: string, detail?: string): void;
  /** Snapshot of the current chunks for a reqId, in insertion order. */
  tail(reqId: string): readonly StreamChunk[];
  /** Latest phase for a reqId, or null. Cleared by the first content chunk. */
  tailPhase(reqId: string): PhaseKind | null;
  /** Terminal turn-error reason + optional detail for a reqId, or null. */
  tailTurnError(reqId: string): { reason: string; detail?: string } | null;
  /** Drop the entry for `reqId`. Idempotent. Also drops any pending host
   *  approval card stored under this reqId (host cards are session/turn-scoped
   *  — once the turn ends the reactive-wall card is no longer live). */
  evictReqId(reqId: string): void;
  /**
   * Record a pending JIT approval card so an SSE handler that connects (or
   * reconnects) AFTER the card fired can replay it. This is the durable
   * delivery store for `chat:permission-request` — the live per-connection
   * subscriber in sse.ts only reaches an ALREADY-attached stream, so a card
   * raised during the cold-boot window (every gated turn cold-spawns a runner
   * pod, and the SSE GET races that boot) would otherwise be lost forever — and
   * the orchestrator's per-conversation dedup then suppresses re-emission, so
   * the pending cap-skill becomes permanently un-approvable (TASK-82).
   *
   * Skill and connector cards are keyed by `conversationId` (their SSE match
   * key — the firing ctx carries the real conversationId; its reqId is fresh) +
   * the `skillId` or `connectorId` (asking for the same one again replaces in
   * place — never duplicates).
   * A replace is stamped with a FRESH `raisedAt`, because a re-proposal is a
   * fresh need: that stamp is what lets a grant outrank a durable "Not now"
   * the person gave earlier (TASK-444).
   * Host cards are keyed by the routing `reqId` carried on the payload (the SSE
   * host match key) + host. Unlike the chunk/phase/turn-error slots, skill and
   * connector cards are NOT reaped by the IDLE_TTL sweep — a pending approval
   * legitimately outlives the turn (the human may take minutes) and is only
   * cleared by `evictPermissionCard` / `evictConnectorCard` once answered or by
   * conversation eviction. Host cards ride the turn and are dropped by
   * `evictReqId` at the turn boundary.
   */
  appendPermissionCard(
    key: string,
    card: PermissionRequest,
    /**
     * Who the card belongs to, recorded by the producer (TASK-373).
     *
     * The alternative was resolving it at READ time — enumerate every pending
     * conversation, then ask `conversations:get` whose each one is. That is an
     * N+1 (the shape already filed against `/api/workspace/state`) and a weaker
     * posture, because the scope would be re-derived on every read from data
     * the reader supplies. The producer already holds an `AgentContext` with
     * both ids, so it records them once and the filter is exact thereafter.
     *
     * Optional so a caller that genuinely has no identity (canary probes,
     * ephemeral admin paths) can still buffer a card for same-turn replay; such
     * a card is simply never enumerable by user.
     */
    owner?: { userId: string; agentId: string },
  ): void;
  /**
   * Snapshot of pending skill and connector cards for a conversation, in
   * insertion order, each with the instant it was raised beside it. Empty when
   * none. The SSE handler replays these on stream open, keyed by conversationId.
   *
   * `raisedAt` is OUR bookkeeping and does not go on the wire — the caller
   * writes `card` and nothing else. It is here because the one caller has to
   * decide something about each card before writing it: the replay drops the
   * grants this person already said "Not now" to, and that decision is
   * `declinedAt >= raisedAt` (see `filterDeclinedGrants` in
   * grant-declines.ts).
   */
  tailPermissionCardEntries(
    conversationId: string,
  ): readonly { card: PermissionRequest; raisedAt: number }[];
  /**
   * Every pending conversation-keyed card belonging to this user, with the
   * conversation and agent it was raised on (TASK-373).
   *
   * This is what lets a grant outlive the stream it arrived on: the Today queue
   * reads it on mount, so a skill grant raised while the workspace
   * was closed is waiting when the person opens it.
   *
   * HOST CARDS ARE DELIBERATELY EXCLUDED. They are turn-scoped, and a host
   * grant answered after its session has gone is only half-meaningful —
   * `proxy:add-host` widens the LIVE session's allowlist, so "just this once"
   * would report success and change nothing. Surfacing one here would put a
   * dead control on screen. The post-session wall is TASK-375, and it needs a
   * different question rather than this card replayed.
   *
   * Cards buffered without an owner are never returned: an unattributed card
   * cannot be shown to somebody without guessing whose it is.
   *
   * `raisedAt` is the host-clock instant this card was last asked at, and it
   * exists for exactly one comparison (TASK-444): the grants route reads the
   * durable "Not now" marker for the same `(user, agent, kind, subject)` and
   * drops the row while the refusal is the NEWER of the two. A re-proposal
   * re-stamps it (see `appendPermissionCard`), so a grant the agent genuinely
   * needs again outranks the older decline and comes back with no timer and no
   * expiry anywhere in the path — "Not now" defers until the next real need,
   * not until a clock says so.
   */
  pendingGrantsForUser(userId: string): readonly {
    conversationId: string;
    agentId: string;
    card: PermissionRequest;
    /** Host-clock ms when this card was last raised. See above. */
    raisedAt: number;
  }[];
  /**
   * Snapshot of pending host cards for a routing reqId, in insertion order.
   * Empty when none. The SSE handler replays these on stream open keyed by the
   * connection reqId.
   */
  tailHostCards(reqId: string): readonly PermissionRequest[];
  /**
   * Drop one pending conversation-keyed card by its skillId. Called when the
   * grant is applied (the card is resolved — replaying it would re-prompt for
   * an already-approved skill). Idempotent.
   */
  evictPermissionCard(conversationId: string, subjectId: string): void;
  /** Drop one pending connector card: its agent has the connector now
   *  (connector-cards.ts). Only the card raised at `raisedAt`: one asked again
   *  since the caller read it is a new question, and stays. Never touches a
   *  skill of the same name. Idempotent. */
  evictConnectorCard(conversationId: string, connectorId: string, raisedAt: number): void;
  /** Drop all pending skill and connector cards for a conversation. Called on
   *  conversation delete. Idempotent. */
  evictConversationCards(conversationId: string): void;
  /** Stop the sweep timer. Safe to call multiple times. */
  dispose(): void;
}

export interface ChunkBufferOptions {
  /**
   * Test seam: returns "now" in ms. Default `Date.now`. Also the source of
   * each pending card's `raisedAt` (TASK-444) — one clock, so the sweep's
   * deadlines and the grant-decline comparison can never drift apart.
   *
   * IT HAS A TWIN, and the pair is load-bearing: `WorkspaceHandlerDeps.now`
   * in routes-workspace.ts stamps the `declinedAt` this `raisedAt` is
   * compared against. Production injects NEITHER, so both are the system
   * clock and the comparison is between two readings of one clock. A test
   * that stubs one seam and not the other is comparing two different clocks
   * and will get an answer that means nothing — stub both or stub neither.
   */
  now?: () => number;
  /**
   * Test seam: alternate setInterval/clearInterval. Defaults to globals.
   * setInterval is .unref()'d on the production path; tests using fake
   * timers (vitest's `vi.useFakeTimers`) work without overriding this.
   */
  setInterval?: typeof setInterval;
  clearInterval?: typeof clearInterval;
  /**
   * Max age (ms) of a reclaimed cursor-only shell before the sweep reaps it as
   * an orphan (TASK-23 / Codex P2). MUST exceed the maximum live turn duration
   * — i.e. the configured chat timeout — or a legitimately-quiet-but-still-live
   * turn could have its seq cursor reset to 1 mid-turn, silently dropping
   * output for a connected client. The channel-web plugin derives this from its
   * `chatTimeoutMs` config (+ slack); defaults to SHELL_MAX_AGE_MS when unset.
   * A value at/below 0 is treated as the default.
   */
  shellMaxAgeMs?: number;
}

/** Two conversation-keyed cards that ask about the same skill or connector. */
function sameSubject(a: PermissionRequest, b: PermissionRequest): boolean {
  if (a.kind === 'skill' && b.kind === 'skill') return a.skillId === b.skillId;
  return a.kind === 'connector' && b.kind === 'connector' && a.connectorId === b.connectorId;
}

export function createChunkBuffer(opts: ChunkBufferOptions = {}): ChunkBuffer {
  const now = opts.now ?? (() => Date.now());
  const setIntervalFn = opts.setInterval ?? setInterval;
  const clearIntervalFn = opts.clearInterval ?? clearInterval;
  const shellMaxAgeMs =
    opts.shellMaxAgeMs !== undefined && opts.shellMaxAgeMs > 0
      ? opts.shellMaxAgeMs
      : SHELL_MAX_AGE_MS;

  const map = new Map<string, BufferEntry>();
  // Durable pending-card stores, separate from the chunk ring so the IDLE_TTL
  // sweep (which reaps chunk/phase/turn-error entries) never drops a pending
  // approval card out from under a human who hasn't decided yet (TASK-82).
  //   - conversationCards: conversationId → ordered list of pending skill and
  //     connector cards (their SSE match key). Cleared only once answered / on
  //     conversation delete.
  //   - hostCards: routing reqId → ordered list of pending host cards (the SSE
  //     host match key). Cleared by evictReqId at the turn boundary.
  //
  // These carry a `raisedAt` instant alongside the card rather
  // than on it: the card object itself is what the SSE replay hands the
  // browser, and this is host bookkeeping the grants route compares against a
  // durable decline marker (TASK-444).
  const conversationCards = new Map<
    string,
    { card: PermissionRequest; raisedAt: number }[]
  >();
  /**
   * conversationId → who it belongs to (TASK-373). A sibling map rather than a
   * field on each card so the stored card stays byte-identical to the wire
   * shape the SSE replay path writes out — the owner is OUR bookkeeping and
   * must never reach the browser.
   */
  const cardOwners = new Map<string, { userId: string; agentId: string }>();
  const hostCards = new Map<string, PermissionRequest[]>();
  let timer: ReturnType<typeof setInterval> | null = setIntervalFn(() => {
    sweep();
  }, SWEEP_INTERVAL_MS);
  // Don't keep the event loop alive on the sweep timer alone — a host
  // that's otherwise quiescent should be allowed to exit.
  if (timer !== null && typeof (timer as { unref?: () => void }).unref === 'function') {
    (timer as { unref: () => void }).unref();
  }

  function sweep(): void {
    const cutoff = now() - IDLE_TTL_MS;
    for (const [reqId, entry] of map) {
      if (entry.lastWriteMs > cutoff) continue;
      // A TERMINATED turn (a terminal turn-error is stored) is fully dropped
      // once its replay window passes — its seq cursor is dead (no more chunks
      // will follow a turn-error), so there's nothing to preserve and keeping a
      // shell would leak one entry per abandoned failed turn that no SSE
      // listener ever evicted (Codex P2). This precedes the reclaimed check so
      // a previously-reclaimed entry that later took a turn-error still reaps.
      if (entry.turnError !== null) {
        map.delete(reqId);
        continue;
      }
      if (entry.reclaimed) {
        // Already a cursor-only shell for a (presumed) still-live, long-quiet
        // turn — normally left alone, because resetting it would let the counter
        // restart at 1 underneath a connected client (Codex P1). BUT a shell
        // that has lingered past SHELL_MAX_AGE_MS without being revived or
        // evicted is almost certainly orphaned (a runner that crashed before any
        // terminal hook), so reap it to bound memory (Codex P2). A legitimate
        // turn fires its terminal hook (→ evictReqId) well within that ceiling.
        if (
          entry.reclaimedAtMs !== null &&
          now() - entry.reclaimedAtMs > shellMaxAgeMs
        ) {
          map.delete(reqId);
        }
        continue;
      }
      if (entry.nextSeq > 1) {
        // This reqId minted at least one chunk seq → a client may be tracking
        // a lastSeq for it. Reclaim the heavy fields to free memory but KEEP
        // the monotonic cursor so a revival (e.g. a tool-result after a long
        // quiet tool call) continues the sequence instead of resetting to 1.
        entry.chunks = [];
        entry.bytes = 0;
        entry.phase = null;
        entry.reclaimed = true;
        entry.reclaimedAtMs = now();
        continue;
      }
      // Never minted a content seq (only a phase, or an empty entry) → no
      // cursor worth preserving; drop it outright.
      map.delete(reqId);
    }
  }

  /** Forget the conversation's pending cards that `match`. */
  function dropCards(conversationId: string, match: (card: PermissionRequest, raisedAt: number) => boolean): void {
    const list = conversationCards.get(conversationId);
    if (list === undefined) return;
    const next = list.filter(({ card, raisedAt }) => !match(card, raisedAt));
    if (next.length === 0) {
      conversationCards.delete(conversationId);
      // Drop the owner with the last card, or the map grows forever with
      // entries pointing at nothing.
      cardOwners.delete(conversationId);
    } else {
      conversationCards.set(conversationId, next);
    }
  }

  return {
    append(chunk) {
      const existing = map.get(chunk.reqId);
      if (existing === undefined) {
        // Fresh reqId — seq starts at 1; nextSeq advances to 2.
        const stamped: StreamChunk = { ...chunk, seq: 1 };
        map.set(chunk.reqId, {
          chunks: [stamped],
          bytes: frameBytes(stamped),
          nextSeq: 2,
          reclaimed: false,
          reclaimedAtMs: null,
          phase: null,
          turnError: null,
          turnErrorDetail: null,
          lastWriteMs: now(),
        });
        return stamped;
      }
      const seq = existing.nextSeq;
      existing.nextSeq = seq + 1;
      // Revive a cursor-only shell (TTL-reclaimed mid-turn): the cursor
      // continued monotonically, so a connected client accepts this frame
      // contiguously (or sees a gap → banner) — never a silent dedup.
      existing.reclaimed = false;
      existing.reclaimedAtMs = null;
      const stamped: StreamChunk = { ...chunk, seq };
      existing.chunks.push(stamped);
      existing.bytes += frameBytes(stamped);
      // Hard cap — drop the oldest. Array.shift() is O(n) but n ≤ 256
      // and we only shift on overflow; not worth a circular-buffer
      // structure for this slice. NOTE: nextSeq keeps climbing across the
      // drop, so the retained tail's first seq sits ABOVE a reconnecting
      // client's last-seen seq → the client detects the hole and surfaces
      // the banner instead of silently rendering a truncated reply (TASK-23).
      while (
        existing.chunks.length > 1 &&
        (existing.chunks.length > MAX_CHUNKS_PER_REQ_ID || existing.bytes > MAX_BYTES_PER_REQ_ID)
      ) {
        existing.bytes -= frameBytes(existing.chunks.shift()!);
      }
      // Once content starts streaming, the phase ("Starting sandbox…")
      // is no longer the truth. Evict so reconnects don't briefly
      // flicker back to a stale label.
      existing.phase = null;
      existing.lastWriteMs = now();
      return stamped;
    },

    appendPhase(reqId, phase) {
      const existing = map.get(reqId);
      if (existing === undefined) {
        map.set(reqId, {
          chunks: [],
          bytes: 0,
          nextSeq: 1,
          reclaimed: false,
          reclaimedAtMs: null,
          phase,
          turnError: null,
          turnErrorDetail: null,
          lastWriteMs: now(),
        });
        return;
      }
      // Already past pre-content window — phase is no longer relevant. We gate
      // on `nextSeq > 1` (any content seq ever minted) rather than the current
      // chunk count, because a TTL-reclaimed shell has an empty `chunks` array
      // yet has already streamed content — a stray late phase must still be
      // ignored there.
      if (existing.chunks.length > 0 || existing.nextSeq > 1) return;
      existing.phase = phase;
      existing.lastWriteMs = now();
    },

    appendTurnError(reqId, reason, detail) {
      const existing = map.get(reqId);
      if (existing === undefined) {
        map.set(reqId, {
          chunks: [],
          bytes: 0,
          nextSeq: 1,
          reclaimed: false,
          reclaimedAtMs: null,
          phase: null,
          turnError: reason,
          turnErrorDetail: detail ?? null,
          lastWriteMs: now(),
        });
        return;
      }
      existing.turnError = reason;
      existing.turnErrorDetail = detail ?? null;
      existing.lastWriteMs = now();
    },

    tail(reqId) {
      const entry = map.get(reqId);
      if (entry === undefined) return [];
      // Defensive copy — the caller iterates it AND we may push more
      // chunks before they finish, which would otherwise mutate their
      // snapshot mid-iteration.
      return entry.chunks.slice();
    },

    tailPhase(reqId) {
      return map.get(reqId)?.phase ?? null;
    },

    tailTurnError(reqId) {
      const entry = map.get(reqId);
      if (entry === undefined || entry.turnError === null) return null;
      return entry.turnErrorDetail !== null
        ? { reason: entry.turnError, detail: entry.turnErrorDetail }
        : { reason: entry.turnError };
    },

    evictReqId(reqId) {
      map.delete(reqId);
      // Host cards are turn-scoped (the reactive egress wall is per-session),
      // so the turn boundary drops them. Skill and connector cards are NOT keyed
      // by reqId and intentionally survive (the pending approval outlives the turn).
      hostCards.delete(reqId);
    },

    appendPermissionCard(key, card, owner) {
      if (typeof key !== 'string' || key.length === 0) return;
      // Skill and connector cards are conversationId-matched and kept in a
      // per-conversation replay list. De-dupe by what they ask for, so asking
      // again replaces in place rather than stacking a second prompt.
      if (card.kind === 'skill' || card.kind === 'connector') {
        const list = conversationCards.get(key) ?? [];
        const idx = list.findIndex((e) => sameSubject(e.card, card));
        // A fresh instant on BOTH branches. The replace branch is the one that
        // matters: a re-proposal is the agent asking again, and keeping the
        // original instant there would leave a genuinely re-needed grant
        // suppressed by an older "Not now" forever (TASK-444).
        const entry = { card, raisedAt: now() };
        if (idx >= 0) {
          list[idx] = entry;
        } else {
          list.push(entry);
          // Bound the per-conversation list — drop the oldest on overflow.
          if (list.length > MAX_PENDING_CARDS_PER_CONV) {
            list.splice(0, list.length - MAX_PENDING_CARDS_PER_CONV);
          }
        }
        conversationCards.set(key, list);
        // Record (or refresh) the owner. Only for conversation-keyed cards:
        // host cards are turn-scoped and never enumerated by user.
        if (owner !== undefined) cardOwners.set(key, owner);
        return;
      }
      // A kind this build doesn't know is dropped, never stored.
      if (card.kind !== 'host') return;
      // Host card.
      const list = hostCards.get(key) ?? [];
      // De-dupe by host: the same blocked host re-tried within a turn shouldn't
      // stack duplicate cards.
      const idx = list.findIndex(
        (c) => c.kind === 'host' && c.host === card.host,
      );
      if (idx >= 0) {
        list[idx] = card;
      } else {
        list.push(card);
        if (list.length > MAX_PENDING_CARDS_PER_CONV) {
          list.splice(0, list.length - MAX_PENDING_CARDS_PER_CONV);
        }
      }
      hostCards.set(key, list);
    },

    tailPermissionCardEntries(conversationId) {
      const list = conversationCards.get(conversationId);
      if (list === undefined) return [];
      // A copy, like every other tail: the caller must not be able to reach
      // back into the stored list.
      return list.map((e) => ({ card: e.card, raisedAt: e.raisedAt }));
    },

    pendingGrantsForUser(userId) {
      if (typeof userId !== 'string' || userId.length === 0) return [];
      const out: {
        conversationId: string;
        agentId: string;
        card: PermissionRequest;
        raisedAt: number;
      }[] = [];
      for (const [conversationId, list] of conversationCards) {
        const owner = cardOwners.get(conversationId);
        // No owner → not attributable → not enumerable. Falling back to
        // "show it to whoever asked" is exactly the leak this map exists to
        // prevent.
        if (owner === undefined || owner.userId !== userId) continue;
        for (const entry of list) {
          out.push({
            conversationId,
            agentId: owner.agentId,
            card: entry.card,
            raisedAt: entry.raisedAt,
          });
        }
      }
      return out;
    },

    tailHostCards(reqId) {
      const list = hostCards.get(reqId);
      if (list === undefined) return [];
      return list.slice();
    },

    evictPermissionCard(conversationId, subjectId) {
      dropCards(conversationId, (c) => c.kind === 'skill' && c.skillId === subjectId);
    },

    evictConnectorCard(conversationId, connectorId, raisedAt) {
      dropCards(
        conversationId,
        (c, at) => c.kind === 'connector' && c.connectorId === connectorId && at === raisedAt,
      );
    },

    evictConversationCards(conversationId) {
      conversationCards.delete(conversationId);
      // Drop the owner with the cards, exactly as `evictPermissionCard` does
      // with its LAST card. Otherwise a conversation that ever held a pending
      // card leaks one `{userId, agentId}` entry into a long-lived host
      // process (conversation delete is the caller, via plugin.ts) — and,
      // worse, a later OWNERLESS append to the same key would inherit the
      // stale owner and become enumerable to a user who was never asked.
      cardOwners.delete(conversationId);
    },

    dispose() {
      if (timer !== null) {
        clearIntervalFn(timer);
        timer = null;
      }
    },
  };
}
