import { replaceSurfaceRewriters } from '@ax/core/surface-text';
import {
  answerRequireUserFailure,
  PluginError,
  type AgentContext,
  type HookBus,
} from '@ax/core';
import type { ChunkBuffer } from './chunk-buffer.js';
// The durable "Not now" filter (TASK-444). Same package, this plugin's own
// module — and the SAME comparison GET /api/workspace/grants reads through,
// deliberately: two server paths put a pending card in front of somebody and a
// second copy of that comparison is how they drift apart. Split in two here
// because this handler cannot await where it filters: the read happens before
// the stream opens (step 3a), the filter after (step 4a-ter).
import { filterDeclinedGrants, readGrantDeclines } from './grant-declines.js';
import type { StoredDecline } from './grant-declines.js';
import { dropAnsweredConnectorCards, readConnectorCard } from './connector-cards.js';
import type { PermissionRequest, PhaseEvent, SseFrame, StreamChunk } from './types.js';
import { STEP_INTENT_MAX_CHARS } from '../lib/workspace-steps.js';

// ---------------------------------------------------------------------------
// SSE handler factory.
//
// Wires GET /api/chat/stream/:reqId. Per request:
//
//   1. auth:require-user → 401 when unauthenticated, logged 500 otherwise.
//   2. conversations:get-by-req-id → 404 (NOT 403) on not-found.
//      404-not-403 is intentional (J9): we don't tell foreign callers
//      whether a reqId exists at all.
//   3. agents:resolve(agentId, userId) → 404 same posture as above.
//   4. Open the stream, replay the buffer's current chunks for this
//      reqId, then attach BOTH a `chat:stream-chunk` subscriber (filtered
//      by reqId) AND a `chat:turn-end` subscriber (filtered by
//      conversationId, and by the payload's reqId when it names one —
//      TASK-569). The chunk subscriber emits one `data:` frame
//      per chunk; the turn-end subscriber emits a final `done: true` and
//      closes.
//
// Subscribers are unwired on:
//   - `done: true` emitted (turn-end)
//   - client disconnect (res.stream's onClose)
//
// Keepalive: a 25 s `:\n\n` heartbeat keeps the connection alive through
// proxies that idle-cull. The sweep is a SINGLE setInterval per
// connection; cleared in onClose.
// ---------------------------------------------------------------------------

const SSE_KEEPALIVE_MS = 25_000;

/**
 * How much of a decision's summary rides the wire.
 *
 * It is one line on a card — a person reads it and decides — so it gets a
 * sentence's worth of room and no more. "However long the summary happened to
 * come out" is not a size, and an unbounded string on a stream that a browser
 * holds open for the length of a turn is a cost we'd pay every time.
 */
const DECISION_SUMMARY_MAX_CHARS = 120;

/**
 * What a person sees when the summary fences down to nothing.
 *
 * A card with an empty title is worse than a generic one: it looks like a bug,
 * it gives no reason to click, and the thing it is hiding is a call that is
 * genuinely waiting. A plain sentence at least tells the truth — something is
 * waiting, go look — and the full decision is one fetch away on the card.
 */
const DECISION_SUMMARY_FALLBACK = 'A decision is waiting for you';

/**
 * One line, plain text, bounded — or `null` when nothing legible survives.
 *
 * The characters that rewrite the surface rather than appear on it become
 * spaces — the one class in `@ax/core/surface-text`. That is the Trojan-source
 * problem (CVE-2021-42574) pointed at an approval card: a lone U+202E can make
 * a summary read as one action while describing another, and a person
 * approves it.
 *
 * The cap counts CODE POINTS, not UTF-16 units, so truncation can never split a
 * surrogate pair and leave a lone half behind — ill-formed UTF-16 out of a
 * function whose whole job is "plain text" would be a poor joke.
 */
function fenceLine(value: string | null | undefined, maxChars: number): string | null {
  if (typeof value !== 'string') return null;
  const flattened = replaceSurfaceRewriters(value).replace(/\s+/g, ' ').trim();
  if (flattened.length === 0) return null;
  const points = [...flattened];
  if (points.length <= maxChars) return flattened;
  return `${points.slice(0, maxChars - 1).join('').trimEnd()}…`;
}

// Duck-typed request/response. The full @ax/http-server `HttpResponse` adds
// `stream()` (we extended it for this slice); we re-declare just the
// piece we need so this file stays free of @ax/http-server imports
// (Invariant I2).
export interface RouteRequest {
  readonly headers: Record<string, string>;
  readonly body: Buffer;
  readonly cookies: Record<string, string>;
  readonly query: Record<string, string>;
  readonly params: Record<string, string>;
  signedCookie(name: string): string | null;
}

export interface RouteStream {
  write(chunk: string | Buffer): void;
  close(): void;
  onClose(handler: () => void): void;
}

export interface RouteResponse {
  status(n: number): RouteResponse;
  header(name: string, value: string): RouteResponse;
  json(v: unknown): void;
  text(s: string): void;
  end(): void;
  stream(opts?: { contentType?: string }): RouteStream;
}

export interface SseHandlerDeps {
  bus: HookBus;
  initCtx: AgentContext;
  buffer: ChunkBuffer;
}

/**
 * Build the GET /api/chat/stream/:reqId handler. The SSE handler factory
 * also returns the bus subscriber the channel-web plugin needs to attach
 * to `chat:stream-chunk` so the buffer fills as chunks arrive — this
 * keeps subscriber + handler in one file (the handler reads from the
 * same buffer).
 */
export function createSseHandler(deps: SseHandlerDeps) {
  const PLUGIN_NAME = '@ax/channel-web';

  /** Helper — format a single frame as a complete SSE event line. */
  function formatFrame(frame: SseFrame): string {
    // Newlines inside JSON.stringify output are escaped; \n separators
    // delimit the SSE event. The browser EventSource splits on \n\n.
    return `data: ${JSON.stringify(frame)}\n\n`;
  }

  return async function handle(
    req: RouteRequest,
    res: RouteResponse,
  ): Promise<void> {
    // 1) Authenticate.
    let userId: string;
    try {
      const result = await deps.bus.call<
        { req: RouteRequest },
        { user: { id: string; isAdmin: boolean } }
      >('auth:require-user', deps.initCtx, { req });
      userId = result.user.id;
    } catch (err) {
      // Only 'unauthenticated' is a 401; any other failure is a logged 500.
      answerRequireUserFailure(deps.initCtx, res, err, 'chat_sse_require_user_failed');
      return;
    }

    // 2) Resolve the reqId → conversation (J9 — server-derived ACL).
    const reqId = req.params.reqId;
    if (typeof reqId !== 'string' || reqId.length === 0) {
      // Same 404 posture as a missing row — the URL didn't shape into
      // a conversation we own.
      res.status(404).json({ error: 'not-found' });
      return;
    }
    let conversationId: string;
    let agentId: string;
    try {
      const conv = await deps.bus.call<
        { reqId: string; userId: string },
        {
          conversationId: string;
          agentId: string;
          userId: string;
          activeReqId: string | null;
        }
      >('conversations:get-by-req-id', deps.initCtx, { reqId, userId });
      conversationId = conv.conversationId;
      agentId = conv.agentId;
    } catch (err) {
      // not-found OR forbidden from the lookup → 404. We deliberately
      // collapse those two to the same code so callers can't tell "your
      // reqId doesn't exist" from "you don't own it" (J9). Anything else
      // (a store crash arrives as PluginError 'unknown') is a host fault,
      // not a missing row: logged, generic 500.
      if (err instanceof PluginError && (err.code === 'not-found' || err.code === 'forbidden')) {
        res.status(404).json({ error: 'not-found' });
        return;
      }
      deps.initCtx.logger.error('chat_sse_conversation_lookup_failed', {
        hook: 'conversations:get-by-req-id',
        err,
      });
      res.status(500).json({ error: 'internal' });
      return;
    }

    // 3) ACL the conversation's agent against the calling user. Same
    // 404-not-403 posture: an agent the user can no longer reach
    // shouldn't even confirm the conversation is theirs. A host fault
    // (anything but not-found / forbidden) is a logged 500, not a 404.
    try {
      await deps.bus.call<
        { agentId: string; userId: string },
        unknown
      >('agents:resolve', deps.initCtx, { agentId, userId });
    } catch (err) {
      if (err instanceof PluginError && (err.code === 'not-found' || err.code === 'forbidden')) {
        res.status(404).json({ error: 'not-found' });
        return;
      }
      deps.initCtx.logger.error('chat_sse_agent_resolve_failed', {
        hook: 'agents:resolve',
        err,
      });
      res.status(500).json({ error: 'internal' });
      return;
    }

    // 3a) Read this person's durable "Not now" markers (TASK-444). The
    // pending-card replay in step 4a-ter is where they are USED, three steps
    // down; they are fetched here, and moving this read down to its use would
    // reintroduce the bug this placement fixes.
    //
    // WHY. Everything from `res.status(200).stream()` below to the last
    // `subscribe()` call in step 4c-quinquies is ONE synchronous span, and step 4a
    // spells out what depends on that: the buffer drain and the live-subscriber
    // attach must not be separated by an `await`. A frame fired inside such a
    // gap is appended to the buffer AFTER the drain and handed to a subscriber
    // that is not attached YET — so to nobody — and a client that disconnects
    // inside it runs `cleanup()` against subscribers that do not exist yet,
    // leaving the real ones (and the keepalive) attached with nothing left to
    // tear them down. `storage:list-prefix` is a same-tick map lookup on
    // sqlite and real I/O on postgres, which is exactly the shape of bug that
    // passes every local test and only shows up in the cluster.
    //
    // So: read here, where awaiting is free, and filter down there, where it
    // is not. `filterDeclinedGrants` is synchronous and cannot throw.
    //
    // AND ONLY WHEN THERE IS SOMETHING TO FILTER. Most streams open on a
    // conversation with no pending card at all, and a scan of this person's
    // markers to filter an empty list is a per-turn round trip to the store
    // bought for nothing (it would also be wasted outright on the turn-error
    // replay below, which returns before the filter is ever reached).
    // `withoutDeclinedGrants` short-circuits on an empty list for exactly this
    // reason; splitting the read from the filter left that behind, so the
    // guard is restored here explicitly.
    //
    // Counting from a snapshot taken BEFORE the read is safe in both
    // directions, and the two directions have different reasons. Zero pending
    // cards: nothing is awaited at all, so no card can arrive before the
    // replay reads the buffer again a few lines down. One or more: the read
    // happens, and the replay still re-reads the buffer, so a card that lands
    // DURING the read is filtered against the complete map rather than missed.
    const pendingAtOpen = deps.buffer.tailPermissionCardEntries(conversationId);
    // Same placement, same reason: a connector card whose agent has the
    // connector by now is answered, and finding that out takes a read. Without
    // it, the turn a person's own Add restarted would replay the card at them.
    await dropAnsweredConnectorCards(
      deps,
      userId,
      pendingAtOpen.map((e) => ({ conversationId, agentId, ...e })),
    );
    let grantDeclines: ReadonlyMap<string, StoredDecline> = new Map();
    if (pendingAtOpen.length > 0 && deps.bus.hasService('storage:list-prefix')) {
      try {
        grantDeclines = await readGrantDeclines(deps.bus, deps.initCtx, userId);
      } catch (err) {
        // Replay UNFILTERED rather than not at all — same posture, and the same
        // event name, as the mount read-back: a question shown twice is an
        // annoyance, a question the person never sees is an agent stuck with
        // nobody able to unstick it.
        deps.initCtx.logger.warn('workspace_grant_declines_read_failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // 4) Open the SSE stream. From here on we own the response — write
    // failures and exceptions degrade to a quiet close.
    //
    // NOTHING BELOW THIS LINE MAY `await` until the last `subscribe()` call in
    // step 4c-quinquies. See step 3a and step 4a.
    const stream = res.status(200).stream({
      contentType: 'text/event-stream; charset=utf-8',
    });

    let closed = false;
    let keepaliveTimer: ReturnType<typeof setInterval> | null = null;

    // Subscriber keys are unique per connection so multiple SSE
    // listeners on the same reqId (multi-tab) each get their own
    // subscription instead of fighting over a shared one. Mixing in
    // crypto-random isn't strictly needed (the bus uses the key only
    // for unsubscribe), but it keeps two opens on the same reqId
    // cleanly distinguishable in logs.
    const subscriberSuffix = `${reqId}-${Math.random().toString(36).slice(2, 10)}`;
    const chunkSubKey = `${PLUGIN_NAME}/sse-chunk/${subscriberSuffix}`;
    const phaseSubKey = `${PLUGIN_NAME}/sse-phase/${subscriberSuffix}`;
    const turnEndSubKey = `${PLUGIN_NAME}/sse-turn-end/${subscriberSuffix}`;
    const turnErrorSubKey = `${PLUGIN_NAME}/sse-turn-error/${subscriberSuffix}`;
    const permissionSubKey = `${PLUGIN_NAME}/sse-permission/${subscriberSuffix}`;
    const decisionSubKey = `${PLUGIN_NAME}/sse-decision/${subscriberSuffix}`;
    const skillOfferSubKey = `${PLUGIN_NAME}/sse-skill-offer/${subscriberSuffix}`;

    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      if (keepaliveTimer !== null) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
      // unsubscribe is idempotent if no match — safe to call even when a
      // subscriber was never registered (e.g. error in setup).
      deps.bus.unsubscribe('chat:stream-chunk', chunkSubKey);
      deps.bus.unsubscribe('chat:phase', phaseSubKey);
      deps.bus.unsubscribe('chat:turn-end', turnEndSubKey);
      deps.bus.unsubscribe('chat:turn-error', turnErrorSubKey);
      deps.bus.unsubscribe('chat:permission-request', permissionSubKey);
      deps.bus.unsubscribe('decisions:raised', decisionSubKey);
      deps.bus.unsubscribe('skills:offered', skillOfferSubKey);
    };

    stream.onClose(() => {
      cleanup();
    });

    const safeWrite = (frame: SseFrame): void => {
      if (closed) return;
      try {
        stream.write(formatFrame(frame));
      } catch {
        cleanup();
        try {
          stream.close();
        } catch {
          // already closed
        }
      }
    };

    // 4a) Replay the existing buffer BEFORE attaching the live
    // subscriber. If we attached the subscriber first and THEN drained,
    // a chunk that fired in between would arrive twice (once via the
    // subscriber, once via the buffer drain). If we drained first and
    // THEN attached, a chunk fired in between would be lost. We do
    // drain-first because the bus runs subscribers serially: the
    // subscribe call below executes synchronously after this drain,
    // and bus.fire() can't interleave with the same async tick (it
    // awaits each subscriber). That sentence is a claim about this
    // code, and it is only true while no `await` sits between here
    // and step 4c-quinquies — one did, briefly (TASK-444), and the
    // regression tests in sse.test.ts hold it. The narrow window where a chunk lands
    // in the buffer DURING the drain is harmless because we re-snapshot
    // a copy via `tail()`, so any concurrent appends are visible to
    // the subscriber pass that follows.
    //
    // Phase replays first — it's "before content" by construction (the
    // buffer evicts phase as soon as a content chunk lands), so emitting
    // it ahead of the chunks matches the order the original turn fired.
    const replayPhase = deps.buffer.tailPhase(reqId);
    if (replayPhase !== null) {
      safeWrite({ reqId, phase: replayPhase });
    }
    const replay = deps.buffer.tail(reqId);
    for (const chunk of replay) {
      // The chunk *is* a valid SseFrame variant — types align by design.
      safeWrite(chunk);
    }

    // 4a-bis) Replay a buffered terminal turn-error. The orchestrator can fire
    // `chat:turn-error` BEFORE this EventSource connected and installed the
    // live subscriber below — especially for fast session-open failures (a
    // credential-resolution error rejects `proxy:open-session` synchronously,
    // before the browser's separate GET /api/chat/stream/:reqId arrives). The
    // plugin-level turn-error fill subscriber stored the reason, so we replay
    // the error frame on connect and close — the turn already ended, so we do
    // NOT attach the live subscribers (there's nothing more coming). Without
    // this the client would sit on keepalives forever — the exact silent hang
    // this path is meant to surface. This replay works only because a refused
    // turn's reqId stays bound: step 2 resolves the stream through
    // `active_req_id`, so a refusal that cleared it would get a 404 here
    // instead (TASK-1063). `routes-chat.test.ts` pins this conversations side;
    // the orchestrator guards in `route-by-conversation.test.ts` pin that its
    // pre-save refusals take none of the three clear paths (`chat:turn-end`,
    // `conversations:unbind-session`, `session:terminate`).
    const replayTurnError = deps.buffer.tailTurnError(reqId);
    if (replayTurnError !== null) {
      safeWrite({
        reqId,
        error: replayTurnError.reason,
        ...(replayTurnError.detail !== undefined
          ? { detail: replayTurnError.detail }
          : {}),
      });
      deps.buffer.evictReqId(reqId);
      cleanup();
      try {
        stream.close();
      } catch {
        // already closed
      }
      return;
    }

    // 4a-ter) Replay pending JIT approval cards (TASK-82). A
    // `chat:permission-request` fires onto the live bus the instant the runner
    // asks to use a connector (or a blocked egress hits the wall). On a
    // gated turn the runner pod is COLD-spawned, so that card routinely fires
    // BEFORE this EventSource opened and installed the live subscriber below —
    // the per-reqId stream even 404s on the boot race. The live-only path then
    // drops the card, and the orchestrator's per-conversation dedup suppresses
    // re-emission, so the question could never be answered. The
    // boot-level permission-card fill subscriber buffered the card, so we replay
    // it on connect here. These frames are NON-terminal (unlike turn-error) —
    // we replay and KEEP the stream open for the live subscribers below. Connector
    // cards key off conversationId; host cards off the connection reqId — both
    // match the live subscriber's filter posture so replay + live agree exactly.
    //
    // MINUS THE ONES ALREADY ANSWERED (TASK-444). Declining does NOT evict the
    // card — the durable marker is the record, not the deletion — so the card
    // sits in the buffer with its original `raisedAt` and this replay would
    // hand it straight back the next time a stream opens on this conversation.
    // That is not a reload-only path: it is what happens when the person
    // declines and then simply sends one more message to the same agent. The
    // agent re-proposing IS a fresh need and re-stamps `raisedAt`, so it
    // outranks the older refusal and comes back; a replay is not, and does not.
    // Same one comparison the mount read-back uses — two copies of it is how
    // the two paths drift apart (grant-declines.ts). SYNCHRONOUS here: the
    // markers were read back in step 3a precisely so this call cannot suspend
    // the setup span, and `filterDeclinedGrants` is total, so it cannot throw
    // out of it either.
    //
    // `userId` is the authenticated caller and `agentId` came out of the
    // conversation lookup above: both authoritative, neither read off the card
    // or out of the request.
    const pendingCards = filterDeclinedGrants(
      deps.initCtx,
      grantDeclines,
      userId,
      deps.buffer
        .tailPermissionCardEntries(conversationId)
        .map((e) => ({ agentId, card: e.card, raisedAt: e.raisedAt })),
    );
    for (const { card } of pendingCards) {
      safeWrite({ reqId, permissionRequest: card });
    }
    // HOST CARDS ARE NOT FILTERED, and must not be. They are turn-scoped and
    // never enumerated, "Not now" on one stays purely local, and a later
    // session that hits the same wall is a genuine new need rather than the
    // answered question repeated.
    for (const card of deps.buffer.tailHostCards(reqId)) {
      // Strip the routing reqId before the browser sees it (same posture as the
      // live host-card subscriber): the connection already knows its reqId.
      if (card.kind === 'host') {
        safeWrite({
          reqId,
          permissionRequest: {
            kind: 'host',
            host: card.host,
            sessionId: card.sessionId,
          },
        });
      }
    }

    // 4b) Attach the live chunk subscriber. Filter by reqId so multiple
    // in-flight conversations sharing the same host don't bleed.
    deps.bus.subscribe<StreamChunk>(
      'chat:stream-chunk',
      chunkSubKey,
      async (_ctx, payload) => {
        if (payload.reqId !== reqId) return undefined;
        safeWrite(payload);
        // Subscribers are observation-only here; we never reject or
        // mutate. Returning undefined means "pass through".
        return undefined;
      },
    );

    // 4b-bis) Attach the live phase subscriber. Same filter posture as
    // chunks; subscribers are observation-only and never veto.
    deps.bus.subscribe<PhaseEvent>(
      'chat:phase',
      phaseSubKey,
      async (_ctx, payload) => {
        if (payload.reqId !== reqId) return undefined;
        safeWrite({ reqId: payload.reqId, phase: payload.phase });
        return undefined;
      },
    );

    // 4c) Attach the turn-end subscriber. Filter by ctx.conversationId
    // so a turn-end on a different conversation doesn't close us out.
    //
    // AND by the payload's reqId whenever it names one (TASK-569). The ctx
    // reqId is useless here — the IPC listener restamps it per request — but
    // the runner stamps the inbox entry's reqId onto every turn-end it emits,
    // and that IS this connection's key. Two turns can overlap on one
    // conversation: approving a hold while the held reply is still streaming
    // binds the continuation's reqId (this stream) while the held turn is
    // still running under its own. Matching on conversation alone let the
    // HELD turn's turn-end close the continuation's stream ~1s in, and the
    // continuation never rendered until the next send. A turn-end that names
    // no reqId (a turn run dark, with no stream to address) keeps the old
    // conversation-only match, so nothing that used to close us now hangs.
    //
    // TASK-785 — OR when the turn-end lists this stream's reqId in
    // `foldedReqIds`. A message sent mid-reply can be folded into the running
    // turn; that turn answers it and ends under its OWN reqId, so this stream
    // never sees a turn-end naming it and used to hang until chat:end. The
    // runner names the folded ids on the turn-ends of the turn that answered
    // them. Still conversation-scoped above, and the list is runner-written
    // (untrusted), so only a real array of exact matches counts.
    deps.bus.subscribe<{
      reqId?: string;
      reason?: string;
      foldedReqIds?: unknown;
    }>(
      'chat:turn-end',
      turnEndSubKey,
      async (ctx, payload) => {
        if (ctx.conversationId !== conversationId) return undefined;
        const endedReqId = payload?.reqId;
        const folded = payload?.foldedReqIds;
        const foldedHere = Array.isArray(folded) && folded.includes(reqId);
        if (
          !foldedHere &&
          typeof endedReqId === 'string' &&
          endedReqId.length > 0 &&
          endedReqId !== reqId
        ) {
          return undefined;
        }
        // Emit the done frame, evict the buffer (this turn is over),
        // then close. The eviction here is the success path; the TTL
        // sweep in chunk-buffer is the fallback for browsers that
        // never get here (closed mid-stream).
        safeWrite({ reqId, done: true });
        deps.buffer.evictReqId(reqId);
        cleanup();
        try {
          stream.close();
        } catch {
          // already closed
        }
        return undefined;
      },
    );

    // 4c-bis) Attach the turn-error subscriber. The orchestrator fires
    // `chat:turn-error` when a turn ends abnormally — the runner died mid-turn,
    // wedged past the chat timeout, an early-spawn step failed, OR the runner
    // itself reported a terminated outcome (F2b) — instead of the normal
    // `chat:turn-end`. Without this the stream would never get a terminal frame
    // and the client's "Thinking…" spinner hangs forever (the keepalive
    // heartbeat keeps the connection open). Match by reqId — the precise
    // per-turn key. Every orchestrator fire site carries the reqId of the
    // request the error ends. That is the ORIGINAL agent:invoke reqId (the F2b
    // onChatEnd path passes the reqId resolveWaiterFor recovered, since the
    // IPC server restamps ctx.reqId), or, for a decision continuation folded
    // into a services restart that failed, that continuation's own reqId,
    // which the orchestrator names only when it saw that continuation resumed
    // (chat:resume) in the same conversation (TASK-1257). So a turn-error
    // never closes a co-resident turn's stream on the same conversation. Emit
    // an `error` frame, evict, and close.
    deps.bus.subscribe<{ reqId?: string; reason?: string; detail?: string }>(
      'chat:turn-error',
      turnErrorSubKey,
      async (_ctx, payload) => {
        if (payload.reqId !== reqId) return undefined;
        safeWrite({
          reqId,
          error: payload.reason ?? 'unknown',
          ...(typeof payload.detail === 'string' ? { detail: payload.detail } : {}),
        });
        deps.buffer.evictReqId(reqId);
        cleanup();
        try {
          stream.close();
        } catch {
          // already closed
        }
        return undefined;
      },
    );

    // 4c-ter) Attach the permission-request subscriber. @ax/skill-broker's
    // request_connector fires `chat:permission-request` mid-turn to surface
    // its approval card. Match by ctx.conversationId —
    // the firing ctx is the runner-driven IPC ctx (a FRESH reqId, but the REAL
    // conversationId; see ipc-server/listener.ts), so reqId can't be the key
    // here. One active turn per conversation makes the conversation the right
    // grain. The card is NON-terminal: emit it and KEEP the stream open (unlike
    // turn-error, which closes). We stamp the connection's own reqId onto the
    // frame envelope. The card payload carries only public data — no secret
    // ever rides this frame.
    deps.bus.subscribe<PermissionRequest & { reqId?: string }>(
      'chat:permission-request',
      permissionSubKey,
      async (ctx, payload) => {
        if (payload.kind === 'host') {
          // Host-grant card (TASK-37): orchestrator-fired, matched by the
          // routing reqId carried on the payload (like chat:turn-error — the
          // firing ctx is the proxy's synthetic egress ctx, NOT this turn's).
          // Forward only the card data the browser needs; the routing reqId is
          // stripped (the browser already knows its reqId from the connection).
          if (payload.reqId !== reqId) return undefined;
          safeWrite({
            reqId,
            permissionRequest: {
              kind: 'host',
              host: payload.host,
              sessionId: payload.sessionId,
            },
          });
          return undefined;
        }
        // Connector card: broker-fired, matched by conversation (the firing
        // ctx carries the real conversationId; reqId is fresh). Any other kind
        // is dropped.
        const card = readConnectorCard(payload);
        if (card === null) return undefined;
        if (ctx.conversationId !== conversationId) return undefined;
        safeWrite({ reqId, permissionRequest: card });
        return undefined;
      },
    );

    // 4c-quater) Attach the decisions:raised subscriber (AW-11). @ax/decisions
    // holds an outward-facing tool call inside `tool.pre-call` and fires this so
    // the person already reading the thread sees the waiting card without
    // hunting for it.
    //
    // Matched on the payload's OWN conversationId, not on ctx.conversationId
    // like the connector card above. That card has no choice — the broker's
    // payload doesn't name a conversation, so the firing ctx is all there is.
    // Here the payload names it explicitly, and the explicit field is the
    // authoritative one: `tool.pre-call` runs under whatever ctx invoked the
    // tool, which for a routine or a replayed call is not this turn's, and a
    // synthetic ctx can't quietly steer a card into the wrong thread.
    //
    // NON-terminal: we emit and KEEP the stream open (unlike turn-error, which
    // closes) — the turn is still running, waiting on the hold. The connection's
    // own reqId is stamped onto the envelope, exactly as the permission
    // subscriber does.
    deps.bus.subscribe<{
      decisionId?: string;
      agentId?: string;
      conversationId?: string;
      summary?: string;
    }>('decisions:raised', decisionSubKey, async (_ctx, payload) => {
      if (payload.conversationId !== conversationId) return undefined;
      // A frame with no id would draw a card that cannot be acted on — every
      // button on it needs the decisionId to post anywhere — and a frame with
      // no summary has nothing to say. Neither is worth guessing at, so a
      // payload missing either one matches nothing at all.
      if (typeof payload.decisionId !== 'string' || payload.decisionId.length === 0) {
        return undefined;
      }
      if (typeof payload.summary !== 'string') return undefined;
      safeWrite({
        reqId,
        // Two fields, named one at a time, never a spread of the payload: a
        // spread is how a field someone adds upstream later ends up on the wire
        // without anyone deciding it should — and the field most likely to be
        // added is the held call itself, whose input is model-authored.
        decisionRaised: {
          decisionId: payload.decisionId,
          // The summary is host-authored, but it is BUILT from tool names and
          // capability strings that arrive from MCP servers and agent-authored
          // skills. That makes it untrusted text crossing a trust boundary, and
          // this is the boundary — fencing here bounds what goes on the wire,
          // not just what one renderer happens to do with it.
          summary:
            fenceLine(payload.summary, DECISION_SUMMARY_MAX_CHARS) ??
            DECISION_SUMMARY_FALLBACK,
        },
      });
      return undefined;
    });

    // 4c-quinquies) A skill this person's agent offered them. The chat may be one
    // that other people can open, and an offer is one person's: nobody else hears
    // of it, not even that there is one. So the owner is matched too, and only the
    // id goes out. The browser reads the offer over HTTP, which checks the owner
    // again. One made while nobody was listening isn't kept: the browser reads its
    // offers whenever it opens a chat and whenever a reply ends.
    deps.bus.subscribe<{ offerId?: unknown; ownerUserId?: unknown; conversationId?: unknown }>(
      'skills:offered',
      skillOfferSubKey,
      async (_ctx, { offerId, ownerUserId, conversationId: offeredIn }) => {
        if (ownerUserId !== userId || offeredIn !== conversationId) return undefined;
        if (typeof offerId !== 'string' || offerId === '') return undefined;
        safeWrite({ reqId, skillOffer: { offerId } });
        return undefined;
      },
    );

    // 4d) Keepalive. The SSE comment ":\n\n" is silently dropped by
    // EventSource but keeps proxies (and the http-server's idle
    // timeout) from culling the connection. setInterval handle is
    // unref'd so a hung connection doesn't block process exit.
    keepaliveTimer = setInterval(() => {
      if (closed) return;
      try {
        stream.write(':\n\n');
      } catch {
        cleanup();
      }
    }, SSE_KEEPALIVE_MS);
    if (typeof (keepaliveTimer as { unref?: () => void }).unref === 'function') {
      (keepaliveTimer as { unref: () => void }).unref();
    }

    // 4e) TASK-27 — did the turn end before we were listening?
    //
    // Step 2 looked the reqId up, then steps 2–3a awaited, and only after
    // that did 4c attach the turn-end subscriber. A turn that ended inside
    // that window fired its `chat:turn-end` at nobody here, so this stream
    // would replay the buffered tail and then sit on keepalives forever. That
    // window was always there on a first open; the browser's same-reqId
    // reconnect (a phone coming back from the background) makes it a real
    // path, because it reopens exactly when a turn may be finishing.
    //
    // So ask again, now that the subscribers are attached: either the turn
    // is still running (its turn-end will reach us) or the lookup now says
    // not-found (`@ax/conversations` clears the active reqId at turn end) and
    // we close with `done` — the browser re-reads the transcript, which holds
    // the whole answer. Any other failure leaves the stream as it is; the
    // normal terminal paths still apply.
    void (async () => {
      try {
        await deps.bus.call<{ reqId: string; userId: string }, unknown>(
          'conversations:get-by-req-id',
          deps.initCtx,
          { reqId, userId },
        );
      } catch (err) {
        if (closed) return;
        if (!(err instanceof PluginError && err.code === 'not-found')) return;
        safeWrite({ reqId, done: true });
        deps.buffer.evictReqId(reqId);
        cleanup();
        try {
          stream.close();
        } catch {
          // already closed
        }
      }
    })();

    // Handler returns now; the stream lives on until cleanup fires.
  };
}

/**
 * Subscriber the plugin attaches at boot to fill the chunk buffer. Lives
 * here (not in plugin.ts) so the buffer + write-path stay in one file —
 * the SSE handler's `tail()` drain depends on it.
 */
export function createBufferFillSubscriber(buffer: ChunkBuffer) {
  return async function (
    _ctx: AgentContext,
    payload: StreamChunk,
  ): Promise<StreamChunk | undefined> {
    // Defensive: a malformed event from the bus shouldn't tear down the
    // host. The schema validation already happened in the IPC handler
    // (Task 5); this is belt-and-braces.
    if (typeof payload?.reqId !== 'string' || typeof payload?.kind !== 'string') {
      return undefined;
    }
    // TASK-23: `buffer.append` mints + stamps the host-minted per-reqId seq and
    // returns the stamped frame. We RETURN it from the subscriber so the bus
    // propagates the seq-stamped payload to the per-connection live SSE
    // subscriber (and any downstream subscriber) — the documented bus merge
    // contract (`result !== undefined → current = result`), NOT an implicit
    // in-place mutation. The replay path reads the same stamped frame from
    // `tail()`, so the live and replay cursors are identical and the client
    // can dedup an arbitrary partial replay exactly.
    if (payload.kind === 'text' || payload.kind === 'thinking') {
      if (typeof (payload as { text?: unknown }).text !== 'string') {
        return undefined;
      }
      return buffer.append(payload as StreamChunk);
    }
    if (payload.kind === 'tool-use') {
      const p = payload as {
        toolCallId?: unknown;
        toolName?: unknown;
        input?: unknown;
        activityPhrase?: unknown;
      };
      if (
        typeof p.toolCallId !== 'string' ||
        typeof p.toolName !== 'string' ||
        typeof p.input !== 'object' ||
        p.input === null ||
        Array.isArray(p.input)
      ) {
        return undefined;
      }
      // TASK-271: the phrase is already fenced at the IPC ingress; here we
      // only type-guard the optional field so a malformed plugin payload
      // cannot smuggle a non-string into the SSE frame. Drop the field, not
      // the chunk. Rebuilt field-by-field (no spread: spreading would invoke
      // getters on every own prop of the malformed payload, and a throwing
      // getter would lose the whole chunk).
      if (
        p.activityPhrase !== undefined &&
        typeof p.activityPhrase !== 'string'
      ) {
        const raw = payload as {
          reqId?: unknown;
          seq?: unknown;
        };
        return buffer.append({
          reqId: raw.reqId as string,
          kind: 'tool-use',
          toolCallId: p.toolCallId as string,
          toolName: p.toolName as string,
          input: p.input as Record<string, unknown>,
          ...(typeof raw.seq === 'number' ? { seq: raw.seq } : {}),
        });
      }
      return buffer.append(payload as StreamChunk);
    }
    if (payload.kind === 'tool-result') {
      const p = payload as {
        toolCallId?: unknown;
        output?: unknown;
        isError?: unknown;
        held?: unknown;
      };
      if (
        typeof p.toolCallId !== 'string' ||
        typeof p.output !== 'string' ||
        (p.isError !== undefined && typeof p.isError !== 'boolean') ||
        // TASK-270: the persisted-held flag's live twin — type-guarded
        // exactly like its sibling boolean. A boolean needs no content
        // fencing (unlike activityPhrase); a mistyped one drops the chunk,
        // same as a mistyped isError.
        (p.held !== undefined && typeof p.held !== 'boolean')
      ) {
        return undefined;
      }
      return buffer.append(payload as StreamChunk);
    }
    if (payload.kind === 'step-summary') {
      const p = payload as { toolCallId?: unknown; text?: unknown };
      if (typeof p.toolCallId !== 'string' || typeof p.text !== 'string') return undefined;
      const text = fenceLine(p.text, STEP_INTENT_MAX_CHARS);
      if (text === null || text.length === 0) return undefined;
      // Rebuilt field by field: nothing else on the payload reaches a client.
      return buffer.append({
        reqId: payload.reqId,
        kind: 'step-summary',
        toolCallId: p.toolCallId,
        text,
      });
    }
    return undefined;
  };
}

/**
 * Sister to `createBufferFillSubscriber`, but for `chat:phase`. Captures
 * the latest phase per reqId so an SSE handler attaching after the phase
 * fired still sees it on replay.
 */
export function createPhaseFillSubscriber(buffer: ChunkBuffer) {
  return async function (
    _ctx: AgentContext,
    payload: PhaseEvent,
  ): Promise<undefined> {
    if (
      typeof payload?.reqId !== 'string' ||
      payload.reqId.length === 0 ||
      (payload?.phase !== 'sandbox-starting' && payload?.phase !== 'sandbox-ready')
    ) {
      return undefined;
    }
    buffer.appendPhase(payload.reqId, payload.phase);
    return undefined;
  };
}

/**
 * Sister to `createPhaseFillSubscriber`, but for `chat:turn-error`. Records the
 * terminal error reason per reqId so an SSE handler that attaches AFTER the
 * orchestrator already fired `chat:turn-error` still replays the error frame on
 * connect (the pre-SSE-connect race). This is acute for fast session-open
 * failures — a credential-resolution error rejects `proxy:open-session`
 * synchronously, well before the browser opens `/api/chat/stream/:reqId`, so a
 * live-subscriber-only path would drop the event and the stream would hang on
 * keepalives forever. Replaces the buffer's turn-error evictor at the plugin
 * level: storing the reason (rather than evicting) is what makes replay
 * possible; the IDLE_TTL sweep reaps the entry once the connect window passes.
 */
export function createTurnErrorFillSubscriber(buffer: ChunkBuffer) {
  return async function (
    _ctx: AgentContext,
    payload: { reqId?: string; reason?: string; detail?: string },
  ): Promise<undefined> {
    if (typeof payload?.reqId !== 'string' || payload.reqId.length === 0) {
      return undefined;
    }
    buffer.appendTurnError(
      payload.reqId,
      payload.reason ?? 'unknown',
      typeof payload.detail === 'string' ? payload.detail : undefined,
    );
    return undefined;
  };
}

/**
 * Sister to `createTurnErrorFillSubscriber`, but for `chat:permission-request`.
 * Records the pending JIT approval card so an SSE handler that connects (or
 * reconnects) AFTER the card fired still replays it on connect (TASK-82). This
 * is the cold-boot delivery race: every gated turn cold-spawns a runner pod and
 * the card fires the instant the runner asks to use the connector — routinely
 * before the browser's separate GET /api/chat/stream/:reqId opens and installs
 * the live subscriber, so a live-only path drops the card and the
 * orchestrator's per-conversation dedup suppresses re-emission → the question
 * could never be answered. Storing the card here (rather than relying
 * on the live subscriber alone) is what makes replay possible.
 *
 * Keying mirrors the live subscriber's match posture so replay and live agree:
 *   - connector cards key off the firing ctx's conversationId (the
 *     broker fires with the real conversationId; its reqId is fresh — see
 *     ipc-server/listener.ts).
 *   - host cards key off the routing reqId carried on the payload (the
 *     orchestrator fires with its synthetic egress ctx, NOT the turn's).
 *
 * The card payload carries only PUBLIC manifest data — hostnames, slot names,
 * the opaque sessionId. No secret ever rides this frame or the buffer (the key
 * posts straight to the credential store; design §10), so buffering it adds no
 * capability or secret-exposure surface.
 */
export function createPermissionCardFillSubscriber(buffer: ChunkBuffer) {
  return async function (
    ctx: AgentContext,
    payload: PermissionRequest & { reqId?: string },
  ): Promise<undefined> {
    // Connector cards are matched by conversationId on the SSE side.
    // No conversationId → nothing the replay path can key off, so don't buffer.
    // Any kind other than this and host is dropped.
    if (payload.kind === 'connector') {
      if (
        typeof ctx.conversationId !== 'string' ||
        ctx.conversationId.length === 0
      ) {
        return undefined;
      }
      // Stored field by field, so an optional reqId envelope never is (the
      // replay path stamps the connection reqId).
      const card = readConnectorCard(payload);
      if (card === null) return undefined;
      // Record who it belongs to (TASK-373) so the Today queue can read back
      // "grants waiting on ME" without re-deriving ownership per request. The
      // ctx is the host's own, never the browser's.
      buffer.appendPermissionCard(ctx.conversationId, card, {
        userId: ctx.userId,
        agentId: ctx.agentId,
      });
      return undefined;
    }
    if (payload.kind === 'host') {
      // Host cards are matched by the routing reqId carried on the payload.
      if (typeof payload.reqId !== 'string' || payload.reqId.length === 0) {
        return undefined;
      }
      buffer.appendPermissionCard(payload.reqId, {
        kind: 'host',
        host: payload.host,
        sessionId: payload.sessionId,
      });
      return undefined;
    }
    return undefined;
  };
}

/**
 * Turn-end subscriber the plugin attaches at boot. Pre-evicts the buffer
 * for reqIds that ended successfully so the per-connection turn-end
 * subscriber is the only path that needs to fire the done frame. Lives
 * here for the same one-file reason as the chunk filler.
 *
 * NOTE: this subscriber MUST NOT close any per-connection streams — it
 * runs on the host bus and doesn't know about the SSE handlers. Per-
 * connection turn-end handling is inside `createSseHandler` and matches
 * `ctx.conversationId`. We keep this subscriber separate because a
 * conversation may end without any SSE listener attached, and the
 * buffer should still be cleaned up.
 */
export function createTurnEndEvictor(buffer: ChunkBuffer) {
  return async function (
    _ctx: AgentContext,
    payload: { reqId?: string },
  ): Promise<undefined> {
    if (typeof payload?.reqId === 'string' && payload.reqId.length > 0) {
      buffer.evictReqId(payload.reqId);
    }
    return undefined;
  };
}
