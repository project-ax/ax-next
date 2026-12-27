import {
  faultLogFields,
  makeAgentContext,
  PluginError,
  type AgentContext,
  type HookBus,
  type Plugin,
} from '@ax/core';
import { AgentFileBlockSchema, type ContentBlock } from '@ax/ipc-protocol';
import { type Kysely } from 'kysely';
import { withCheckoutRetry } from './checkout-retry.js';
import {
  runConversationsMigration,
  type ConversationDatabase,
} from './migrations.js';
import {
  createConversationStore,
  dropTurnFromJsonl,
  validateContentBlocks,
  validateOptionalBoolean,
  validateOptionalOrigin,
  validateRunnerType,
  validateTitle,
  type ConversationStore,
  type PendingPurgeKind,
  type StoredEvent,
} from './store.js';
import {
  AppendTranscriptOutputSchema,
  CONVERSATIONS_PURGED_CHUNK_SIZE,
  AgentIdsInputSchema,
  ConversationsAgentIdsOutputSchema,
  GetMetadataOutputSchema,
  GetTranscriptOutputSchema,
  ReplaceTranscriptOutputSchema,
  SetServiceSetOutputSchema,
  StoreRunnerSessionOutputSchema,
} from './types.js';
import type {
  AgentIdsOutput,
  AppendEventInput,
  AppendEventOutput,
  AppendTranscriptInput,
  AppendTranscriptOutput,
  BindSessionInput,
  BindSessionOutput,
  GetTranscriptInput,
  GetTranscriptOutput,
  ReplaceTranscriptInput,
  ReplaceTranscriptOutput,
  ConversationDisplayEvent,
  ConversationsPurgedEvent,
  CreateInput,
  CreateOutput,
  DeleteInput,
  DeleteOutput,
  DropTurnInput,
  DropTurnOutput,
  FindOrCreateInput,
  FindOrCreateOutput,
  GetByReqIdInput,
  GetByReqIdOutput,
  GetInput,
  GetMetadataInput,
  GetMetadataOutput,
  GetOutput,
  HideInput,
  HideOutput,
  ListInput,
  ListOutput,
  SetServiceSetInput,
  SetServiceSetOutput,
  SetTitleInput,
  SetTitleOutput,
  StoreRunnerSessionInput,
  StoreRunnerSessionOutput,
  TitleUpdatedEvent,
  Turn,
  TurnRole,
  UnbindSessionInput,
  UnbindSessionOutput,
} from './types.js';

const PLUGIN_NAME = '@ax/conversations';

// ---------------------------------------------------------------------------
// @ax/conversations plugin
//
// Registers the five `conversations:*` service hooks. Every hook calls
// `agents:resolve(agentId, userId)` BEFORE touching the store
// (Invariant J1). On `forbidden` / `not-found` from `agents:resolve` we
// propagate the matching `PluginError` code; the store is not consulted.
//
// Manifest decisions:
//   - `calls: ['agents:resolve', 'database:get-instance']` — both hard.
//     The plugin can't function without an agent ACL gate or a postgres
//     instance.
//   - `subscribes: ['chat:turn-end']` is declared in the manifest. Task 3
//     wires the subscriber. Task 2 (this slice) only ships service hooks;
//     a plugin that subscribes-but-handles is allowed because
//     `chat:turn-end` is a fire-and-forget event with no required
//     observers, so the missing subscriber is not a half-wired plugin
//     in the I3 sense.
//   - We DO NOT add `bind-session` / `unbind-session` hooks here — Task 14.
// ---------------------------------------------------------------------------

/** Default retry-sweep interval for pending purges. */
const DEFAULT_PURGE_SWEEP_INTERVAL_MS = 60_000;
/** The first pass after init — picks up rows a crash left behind — runs after this (or the interval, if shorter). */
const PURGE_STARTUP_DELAY_MS = 5_000;
/** Pending purges retried per sweep pass. */
const PURGE_SWEEP_BATCH = 50;
/** `last_error` keeps at most this much of an error message. */
const PURGE_ERROR_MAX_CHARS = 500;

export interface ConversationsPluginOptions {
  /**
   * How often the durable-purge sweep retries purges that failed (or were
   * interrupted by a crash). Default 60 s; 0 disables both the timer and the
   * post-init pass (tests drive `sweepPendingPurges()` directly).
   */
  purgeSweepIntervalMs?: number;
}

export interface ConversationsPlugin extends Plugin {
  /**
   * Run one retry pass over the pending purges due at `now`. A pass already
   * running is joined, not doubled. Resolves with how many were attempted and
   * how many purged; never rejects for a single target's failure.
   */
  sweepPendingPurges(now?: Date): Promise<{ attempted: number; purged: number }>;
}

export function createConversationsPlugin(
  opts: ConversationsPluginOptions = {},
): ConversationsPlugin {
  const purgeSweepIntervalMs = opts.purgeSweepIntervalMs ?? DEFAULT_PURGE_SWEEP_INTERVAL_MS;
  let db: Kysely<ConversationDatabase> | undefined;
  let _store: ConversationStore | undefined;
  let busRef: HookBus | undefined;
  let sweepTimer: ReturnType<typeof setInterval> | undefined;
  let startupTimer: ReturnType<typeof setTimeout> | undefined;
  let sweepInFlight: Promise<{ attempted: number; purged: number }> | undefined;
  let stopped = false;
  /**
   * Purges running right now in THIS process (`kind:targetId`): the sweep skips
   * them rather than racing the subscriber, and vice versa. Another replica can
   * still run the same purge concurrently; that is safe (the second waits on
   * the first's row locks, then deletes and announces nothing).
   */
  const purging = new Set<string>();

  const sweepCtx = (): AgentContext =>
    makeAgentContext({
      sessionId: 'conversations-purge-sweep',
      agentId: PLUGIN_NAME,
      userId: 'system',
    });

  async function runPurgeSweep(now: Date): Promise<{ attempted: number; purged: number }> {
    const store = _store;
    const bus = busRef;
    if (store === undefined || bus === undefined) return { attempted: 0, purged: 0 };
    const ctx = sweepCtx();
    const due = await store.duePurges(now, PURGE_SWEEP_BATCH);
    let attempted = 0;
    let purged = 0;
    for (const { kind, targetId } of due) {
      if (stopped) break;
      const key = purgeKey(kind, targetId);
      if (purging.has(key)) continue;
      attempted++;
      purging.add(key);
      try {
        if (await purgeAndAnnounce(store, bus, ctx, kind, targetId, now)) purged++;
      } finally {
        purging.delete(key);
      }
    }
    return { attempted, purged };
  }

  /** One pass at a time: a pass still running when the next is asked for is joined, not doubled. */
  function sweepPendingPurges(now: Date = new Date()): Promise<{ attempted: number; purged: number }> {
    if (sweepInFlight !== undefined) return sweepInFlight;
    const p = runPurgeSweep(now).finally(() => {
      sweepInFlight = undefined;
    });
    sweepInFlight = p;
    return p;
  }

  function sweepInBackground(): void {
    void sweepPendingPurges().catch((err: unknown) => {
      sweepCtx().logger.error('conversations_purge_sweep_failed', {
        err: err instanceof Error ? err : new Error(String(err)),
      });
    });
  }

  /**
   * The subscriber half of the durable purge. Record the debt FIRST, then
   * purge-and-dequeue in one transaction, then announce. Never throws (K10).
   */
  async function purgeForDeletion(
    store: ConversationStore,
    bus: HookBus,
    ctx: AgentContext,
    kind: PendingPurgeKind,
    targetId: string,
  ): Promise<void> {
    try {
      await store.enqueuePurge(kind, targetId);
    } catch (err) {
      // We could not write down that this purge is owed. Still try it now: if
      // it succeeds nothing is lost. If it fails too, recordPurgeFailure
      // upserts the row — and if THAT fails as well, nothing more can be done
      // here: the chats stay behind until someone purges them by hand, and
      // these error lines are the only trace.
      ctx.logger.error('conversations_purge_enqueue_failed', {
        kind,
        targetId,
        err: err instanceof Error ? err : new Error(String(err)),
      });
    }
    const key = purgeKey(kind, targetId);
    // The sweep is already on it (it found the row we just inserted, or one a
    // previous failure left). Its outcome — purge or reschedule — stands.
    if (purging.has(key)) return;
    purging.add(key);
    try {
      await purgeAndAnnounce(store, bus, ctx, kind, targetId, new Date());
    } finally {
      purging.delete(key);
    }
  }

  return {
    manifest: {
      name: PLUGIN_NAME,
      version: '0.0.0',
      registers: [
        'conversations:create',
        'conversations:get',
        'conversations:list',
        'conversations:delete',
        'conversations:get-by-req-id',
        // Task 14 (Week 10–12): active_session_id lifecycle (J6).
        'conversations:bind-session',
        'conversations:unbind-session',
        // Phase B (2026-04-29): runner-owned-sessions metadata reads.
        // Sidebar / runner-plugin call site lands in Phase C — half-
        // wired window OPEN (closed by Phase C, see PR notes).
        'conversations:get-metadata',
        'conversations:agent-ids',
        // Phase B (2026-04-29): idempotent first-bind for the runner's
        // native session id. Caller (Phase C) is the runner-plugin's
        // host-side IPC handler.
        'conversations:store-runner-session',
        // Phase F (2026-05-03): post-creation title update for the
        // auto-title pipeline (caller is @ax/conversation-titles' Phase
        // F chat:turn-end subscriber) plus future user-driven rename UI.
        'conversations:set-title',
        // Dev services on demand: records which service set the sandbox runs
        // with. First caller lands with the orchestrator's
        // `restart_with_services` (stacked, squashed with this).
        'conversations:set-service-set',
        // Phase A (routines foundation, 2026-05-14): mark a conversation
        // hidden so it disappears from list queries but remains readable
        // by id. Half-wired window OPEN: caller lands in Phase B
        // (@ax/routines plugin).
        'conversations:hide',
        // Phase B (2026-05-14): runner-native jsonl rewrite shipped here;
        // first caller is @ax/routines silence-token logic. Half-wired
        // window CLOSED.
        'conversations:drop-turn',
        // Phase A (routines foundation, 2026-05-14): stable per-(user,
        // agent, key) conversation lookup for `conversation: shared`
        // routines. Returns { conversation, created } so callers know
        // which path ran. ACL gate (J1) runs BEFORE the SELECT to
        // prevent foreign callers from probing for a routine's
        // externalKey. Half-wired window OPEN: caller lands in Phase B.
        'conversations:find-or-create',
        // TASK-66 (out-of-git Part B / B1, 2026-05-30): host-internal
        // append to the display event log (the redisplay SoT). Four
        // host-side callers: @ax/ipc-core's event.turn-end persist (the
        // runner's assistant and tool turns), @ax/chat-orchestrator's user
        // turn, and this plugin's chat:turn-error and chat:permission-request
        // subscribers below. NOT an IPC action: the untrusted runner reaches
        // it only through event.turn-end, with a host-stamped ctx. TASK-1059:
        // it retries a checkout that never got a connection (see
        // appendEvent). Half-wired window CLOSED: TASK-66 shipped its callers
        // and its consumer (conversations:get reading the log) in one PR.
        'conversations:append-event',
        // TASK-67 (out-of-git Part B / B2, 2026-05-30): the resume transcript
        // store (the resume SoT). Host-internal, ctx-scoped — the untrusted
        // runner reaches them ONLY via the host's session.* IPC handlers
        // (session.append-transcript / .replace-transcript / .get-transcript),
        // which stamp ctx from the bearer token. Half-wired window CLOSED: the
        // callers (the IPC handlers) AND the consumers (the runner delta-ship
        // + resume rebuild) ship in this same PR.
        'conversations:append-transcript',
        'conversations:replace-transcript',
        'conversations:get-transcript',
      ],
      calls: [
        'agents:resolve',
        'database:get-instance',
        // No workspace hooks (TASK-75): TASK-70 deleted conversations:get's
        // old transcript-file fallback, and conversations:drop-turn rewrites
        // the transcript-ROW store, so this plugin never reads or writes an
        // agent's files (I5: minimal capabilities).
      ],
      // Task 14 (Week 10–12): subscribe to session:terminate so a sandbox
      // teardown clears active_session_id on every bound conversation row.
      // TASK-66 (2026-05-30): also subscribe to the HOST-only display events
      // the SDK jsonl never sees — chat:turn-error (surfaced provider/sandbox
      // errors) and chat:permission-request (approval cards) — and persist
      // them into the display event log so redisplay includes them.
      // TASK-718: agents:deleted hard-deletes the agent's conversations,
      // events and transcripts. The manifest has no field for hooks a plugin
      // FIRES; the one it fires in response (`conversations:purged`) is
      // documented at its fire site, in announcePurged (reached through
      // purgeAndAnnounce, which is durable: see there).
      subscribes: [
        'chat:turn-end',
        'session:terminate',
        'chat:turn-error',
        'chat:permission-request',
        'agents:deleted',
      ],
    },

    async init({ bus }) {
      const initCtx = makeAgentContext({
        sessionId: 'init',
        agentId: PLUGIN_NAME,
        userId: 'system',
      });
      const { db: shared } = await bus.call<unknown, { db: Kysely<unknown> }>(
        'database:get-instance',
        initCtx,
        {},
      );
      db = shared as Kysely<ConversationDatabase>;
      await runConversationsMigration(db);
      const localStore = createConversationStore(db);
      // TASK-1059: the append-event handler pins a connection per attempt, so
      // it takes the pool-level handle itself. Captured as a const, like
      // localStore: shutdown() clears `db`, and an undefined handle inside the
      // retry would throw before any checkout and be retried as if the pool
      // had refused.
      const localDb = db;
      _store = localStore;
      busRef = bus;
      stopped = false;

      bus.registerService<CreateInput, CreateOutput>(
        'conversations:create',
        PLUGIN_NAME,
        async (ctx, input) =>
          createConversation(localStore, bus, ctx, input),
      );

      bus.registerService<GetInput, GetOutput>(
        'conversations:get',
        PLUGIN_NAME,
        async (ctx, input) => getConversation(localStore, bus, ctx, input),
      );

      bus.registerService<ListInput, ListOutput>(
        'conversations:list',
        PLUGIN_NAME,
        async (ctx, input) => listConversations(localStore, bus, ctx, input),
      );

      bus.registerService<DeleteInput, DeleteOutput>(
        'conversations:delete',
        PLUGIN_NAME,
        async (ctx, input) => deleteConversation(localStore, bus, ctx, input),
      );

      bus.registerService<GetByReqIdInput, GetByReqIdOutput>(
        'conversations:get-by-req-id',
        PLUGIN_NAME,
        async (_ctx, input) => getByReqId(localStore, input),
      );

      // Task 14 (Week 10–12): active_session_id lifecycle (J6).
      //
      // bind-session sets BOTH active_session_id AND active_req_id atomically
      // on `(conversationId, ctx.userId)`. unbind-session clears both. Both
      // hooks scope by ctx.userId — a misbehaving caller can't bind/unbind a
      // cross-tenant row. Neither hook calls `agents:resolve`: the
      // chat-orchestrator (Task 16) has already gated the user at agent:invoke
      // entry; re-running the gate here would only add latency.
      bus.registerService<BindSessionInput, BindSessionOutput>(
        'conversations:bind-session',
        PLUGIN_NAME,
        async (ctx, input) => bindSession(localStore, ctx, input),
      );

      bus.registerService<UnbindSessionInput, UnbindSessionOutput>(
        'conversations:unbind-session',
        PLUGIN_NAME,
        async (ctx, input) => unbindSession(localStore, ctx, input),
      );

      // Phase B (2026-04-29). Metadata-only read. Same ACL posture as
      // conversations:get — user_id pre-filter, then agents:resolve.
      // Half-wired window: no in-process caller until Phase C wires
      // the runner plugin's host-side surface.
      bus.registerService<GetMetadataInput, GetMetadataOutput>(
        'conversations:get-metadata',
        PLUGIN_NAME,
        async (ctx, input) =>
          getConversationMetadata(localStore, bus, ctx, input),
        { returns: GetMetadataOutputSchema },
      );

      // HOST-ONLY (never in ipc-core ACTIONS, never an HTTP route): batch
      // conversation id -> agent id, no ACL, soft-deleted/hidden included.
      bus.registerService<unknown, AgentIdsOutput>(
        'conversations:agent-ids',
        PLUGIN_NAME,
        async (_ctx, raw) => {
          const parsed = AgentIdsInputSchema.safeParse(raw);
          if (!parsed.success) {
            throw new PluginError({
              code: 'invalid-payload',
              plugin: PLUGIN_NAME,
              hookName: 'conversations:agent-ids',
              message:
                'conversationIds must be 1..500 non-empty strings',
            });
          }
          return {
            conversations: await localStore.agentIdsFor(
              parsed.data.conversationIds,
            ),
          };
        },
        { returns: ConversationsAgentIdsOutputSchema },
      );

      // Phase B (2026-04-29). Idempotent first-bind. Mirrors the
      // bind-session ACL posture: ctx.userId-scoped UPDATE only, no
      // agents:resolve round-trip (the orchestrator has already gated
      // the user at agent:invoke entry). Half-wired window: closed by
      // Phase C.
      bus.registerService<StoreRunnerSessionInput, StoreRunnerSessionOutput>(
        'conversations:store-runner-session',
        PLUGIN_NAME,
        async (ctx, input) => storeRunnerSession(localStore, ctx, input),
        { returns: StoreRunnerSessionOutputSchema },
      );

      // Phase F (2026-05-03). Post-creation title update. Same ACL
      // posture as `conversations:get` — load the row first (user_id
      // pre-filter), then call agents:resolve. A foreign / missing /
      // tombstoned row surfaces as 'not-found' BEFORE the gate fires,
      // so the agents:resolve denial path doesn't leak existence.
      bus.registerService<SetTitleInput, SetTitleOutput>(
        'conversations:set-title',
        PLUGIN_NAME,
        async (ctx, input) =>
          setConversationTitle(localStore, bus, ctx, input),
      );

      // Same owner scope and ACL posture as set-title.
      bus.registerService<SetServiceSetInput, SetServiceSetOutput>(
        'conversations:set-service-set',
        PLUGIN_NAME,
        async (ctx, input) =>
          setConversationServiceSet(localStore, bus, ctx, input),
        { returns: SetServiceSetOutputSchema },
      );

      // Phase A (routines foundation, 2026-05-14). Same ACL posture as
      // conversations:get — user_id pre-filter, then agents:resolve. Half-
      // wired window OPEN: caller lands in Phase B (the @ax/routines plugin).
      bus.registerService<HideInput, HideOutput>(
        'conversations:hide',
        PLUGIN_NAME,
        async (ctx, input) => hideConversation(localStore, bus, ctx, input),
      );

      // Phase B (2026-05-14): runner-native jsonl rewrite. Drops the line
      // whose uuid matches turnId (or the most recent turn if turnId is
      // empty), then writes the surviving lines back to the transcript rows
      // (TASK-75). Half-wired window CLOSED — first caller is @ax/routines
      // silence-token logic (Task 13).
      bus.registerService<DropTurnInput, DropTurnOutput>(
        'conversations:drop-turn',
        PLUGIN_NAME,
        async (ctx, input) => dropTurn(localStore, bus, ctx, input),
      );

      // Phase A (routines foundation, 2026-05-14). Stable per-(user, agent,
      // key) conversation lookup for `conversation: shared` routines. ACL
      // gate (J1) runs BEFORE the SELECT to prevent foreign callers from
      // probing for the existence of a routine's externalKey. Half-wired
      // window OPEN: caller lands in Phase B.
      bus.registerService<FindOrCreateInput, FindOrCreateOutput>(
        'conversations:find-or-create',
        PLUGIN_NAME,
        async (ctx, input) => findOrCreateConversation(localStore, bus, ctx, input),
      );

      // TASK-66 (out-of-git Part B / B1): host-internal append to the display
      // event log. ctx-scoped only (no agents:resolve round-trip — same
      // posture as bind-session: the orchestrator already gated the user at
      // agent:invoke entry, and the untrusted runner never calls this hook
      // directly; ipc-core's event.turn-end handler calls it with a
      // host-stamped ctx). The conversationId comes from the input; the seq
      // is minted by the store. Four callers: that event.turn-end persist,
      // the orchestrator's user turn, and this plugin's turn-error and
      // permission-card subscribers below. Registered as a hook so the
      // persist stays storage-agnostic (an alternate display-log backend
      // could register it). TASK-1059: it gets the pool-level handle, not
      // localStore, because each attempt pins its own connection and a
      // checkout that never got one is retried.
      bus.registerService<AppendEventInput, AppendEventOutput>(
        'conversations:append-event',
        PLUGIN_NAME,
        async (ctx, input) => appendEvent(localDb, ctx, input),
      );

      // TASK-67 (out-of-git Part B / B2): the resume transcript store. All
      // ctx-scoped, host-internal — the conversationId is host-stamped on ctx
      // by the session.* IPC handler (NOT taken from the untrusted payload), so
      // a runner can't aim a transcript at a foreign conversation. The append
      // path runs the B3 structural divergence detector after the rows land.
      bus.registerService<AppendTranscriptInput, AppendTranscriptOutput>(
        'conversations:append-transcript',
        PLUGIN_NAME,
        async (ctx, input) => appendTranscript(localStore, ctx, input),
        { returns: AppendTranscriptOutputSchema },
      );
      bus.registerService<ReplaceTranscriptInput, ReplaceTranscriptOutput>(
        'conversations:replace-transcript',
        PLUGIN_NAME,
        async (_ctx, input) => replaceTranscript(localStore, input),
        { returns: ReplaceTranscriptOutputSchema },
      );
      bus.registerService<GetTranscriptInput, GetTranscriptOutput>(
        'conversations:get-transcript',
        PLUGIN_NAME,
        async (_ctx, input) => getTranscript(localStore, input),
        { returns: GetTranscriptOutputSchema },
      );

      // chat:turn-end subscriber.
      //
      // Phase D (2026-05-02): the runner's native jsonl is the source of
      // truth for transcripts. The subscriber bumps `last_activity_at`
      // so sidebar ordering keeps tracking user-visible activity (I8).
      // Heartbeats stay heartbeats (no bump). Phase E Task 3 deleted the
      // `conversations:append-turn` service hook entirely.
      //
      // TASK-66 (2026-05-30): the turn's display frame is persisted into the
      // display event log via `conversations:append-event` — but NOT from this
      // broadcast subscriber. The @ax/ipc-core event.turn-end handler calls
      // `conversations:append-event` AWAITED + isolated, BEFORE this broadcast
      // fires, so persist-before-ack (B3) holds without blocking the turn-end
      // ack on this chain's other (potentially slow, e.g. title-LLM)
      // subscribers. This subscriber stays display-persist-free.
      bus.subscribe<TurnEndPayload>(
        'chat:turn-end',
        PLUGIN_NAME,
        async (ctx, payload) => {
          await handleTurnEnd(localStore, ctx, payload);
          // Task 14 (J6): once the turn ends, clear active_req_id while
          // KEEPING active_session_id. The sandbox stays alive for the next
          // user message; only the in-flight reqId is dead. Compare-and-
          // clear on reqId so a stale callback can't clobber a newer
          // in-flight reqId.
          await handleTurnEndClearReqId(localStore, ctx, payload);
          // Return undefined: pass-through (don't mutate the payload, don't
          // reject). HookBus treats undefined as "no change" so other
          // subscribers see the same payload we did.
          return undefined;
        },
      );

      // TASK-66: host-only display events the SDK jsonl never sees. Persist
      // them into the display event log so reload shows the same cards /
      // surfaced errors a live chat folds. Subscribers MUST NOT throw
      // (observation-only fire-and-forget) — failures are logged + swallowed.
      bus.subscribe<TurnErrorPayload>(
        'chat:turn-error',
        PLUGIN_NAME,
        async (ctx, payload) => {
          await persistTurnError(bus, ctx, payload);
          return undefined;
        },
      );
      bus.subscribe<PermissionRequestPayload>(
        'chat:permission-request',
        PLUGIN_NAME,
        async (ctx, payload) => {
          await persistPermissionCard(bus, ctx, payload);
          return undefined;
        },
      );

      // Task 14 (J6): session:terminate observation. Same hookName is used
      // by both the session-backend service hook AND this subscriber lane;
      // HookBus keeps them separate. We clear ALL conversations bound to
      // this sessionId — the typical case is one row, but a defensive
      // multi-row clear is correct (host-internal, no userId scope).
      // Subscriber MUST NOT throw — fire-and-forget.
      bus.subscribe<SessionTerminatePayload>(
        'session:terminate',
        PLUGIN_NAME,
        async (ctx, payload) => {
          await handleSessionTerminate(localStore, ctx, payload);
          return undefined;
        },
      );

      // TASK-718: an agent was deleted — hard-delete its conversations (and
      // their events + transcripts) and announce what went so other plugins can
      // drop the rows they keep per conversation. @ax/agents fires this AFTER
      // the agent row is gone, with `{ agentId, ownerId, ownerType }`; only
      // `agentId` matters here. Subscriber MUST NOT throw — it logs + swallows.
      // A purge that fails is retried by the sweep below until it succeeds
      // (see purgeAndAnnounce).
      bus.subscribe<AgentDeletedPayload>(
        'agents:deleted',
        PLUGIN_NAME,
        async (ctx, payload) => {
          const agentId = validDeletedId(ctx, payload?.agentId);
          if (agentId !== undefined) {
            await purgeForDeletion(localStore, bus, ctx, 'agent', agentId);
          }
          return undefined;
        },
      );

      // The durable-purge retry sweep: failed purges are retried with
      // backoff, and a pass shortly after init picks up rows a crash
      // part-way through a purge left behind. unref() so the timers never
      // keep a process alive on their own.
      if (purgeSweepIntervalMs > 0) {
        startupTimer = setTimeout(() => {
          startupTimer = undefined;
          sweepInBackground();
        }, Math.min(PURGE_STARTUP_DELAY_MS, purgeSweepIntervalMs));
        startupTimer.unref?.();
        sweepTimer = setInterval(sweepInBackground, purgeSweepIntervalMs);
        sweepTimer.unref?.();
      }
    },

    sweepPendingPurges,

    async shutdown() {
      stopped = true;
      if (startupTimer !== undefined) {
        clearTimeout(startupTimer);
        startupTimer = undefined;
      }
      if (sweepTimer !== undefined) {
        clearInterval(sweepTimer);
        sweepTimer = undefined;
      }
      // A pass in flight stops after its current target; wait for it so it
      // never touches the database after the pool is closed.
      if (sweepInFlight !== undefined) await sweepInFlight.catch(() => undefined);
      // The shared db handle is owned by @ax/database-postgres; don't close
      // it here. Drop our references so a re-init doesn't read a stale
      // store.
      db = undefined;
      _store = undefined;
      busRef = undefined;
    },
  };
}

// ---------------------------------------------------------------------------
// chat:turn-end subscriber payload. Mirrors the optional fields on
// EventTurnEndSchema (locked in Task 4): the runner attaches contentBlocks
// + role for turns we want to persist; older / non-conversation runners
// can still fire turn-ends without them and we just skip.
// ---------------------------------------------------------------------------
interface TurnEndPayload {
  reqId?: string;
  reason?: string;
  contentBlocks?: ContentBlock[];
  role?: 'user' | 'assistant' | 'tool';
  /** TASK-785 — runner-written, untrusted; read only as exact string matches. */
  foldedReqIds?: unknown;
}

// session:terminate fire payload — host-internal observation. The session
// backend (session-postgres / session-inmemory) fires this AFTER the
// service work completes. We only care about sessionId; any other fields
// are forward-compat and we ignore them.
interface SessionTerminatePayload {
  sessionId?: string;
}

// agents:deleted fire payload (TASK-718). @ax/agents fires
// `{ agentId, ownerId, ownerType }` after the agent row is gone; duck-typed
// here (no cross-plugin import). Only `agentId` is used, and it is validated:
// the field is untrusted at the subscriber boundary like any other payload.
interface AgentDeletedPayload {
  agentId?: unknown;
}

// ---------------------------------------------------------------------------
// TASK-66 — host-only display-event subscriber payloads.
//
// chat:turn-error (Fault A) and chat:permission-request (the JIT approval
// card / reactive egress wall). Both are fired by the orchestrator with the
// conversation ctx; we duck-type only the fields we persist. These are
// UNTRUSTED host/model output — stored opaque, re-emitted to the renderer
// verbatim (J2 hardening lives at render).
// ---------------------------------------------------------------------------
interface TurnErrorPayload {
  reqId?: string;
  reason?: string;
  /**
   * The optional TASK-160 author-facing line under the label — which service
   * failed, and where.
   *
   * IT USED TO BE DROPPED HERE, and that was only invisible while nothing
   * replayed these events. TASK-498 made the agent view render persisted
   * turn-errors on reload, and a `dev-service-failed` then showed its
   * actionable line live and lost it on refresh — the same failure, worded two
   * different ways depending on when you looked. Untrusted host text: stored
   * opaque, bounded by its producer and again by every renderer.
   */
  detail?: string;
}

// The fired card shape is a discriminated union (`kind`); the
// orchestrator strips routing fields (reqId) before the browser sees it but
// they may still be on the fired payload. We persist the whole frame opaquely
// and derive a stable fold key from the card identity so a later resolution
// frame for the same card folds onto the earlier one.
interface PermissionRequestPayload {
  kind?: 'skill' | 'host' | 'connector';
  skillId?: string;
  host?: string;
  connectorId?: string;
  [k: string]: unknown;
}

/**
 * TASK-718: the `agents:deleted` subscriber.
 *
 * Deleting an agent used to leave every conversation, display event and
 * transcript row it ever had behind, for good: nothing hard-deleted these
 * tables, and every per-conversation hook answers 404 once the agent is gone.
 * Product decision: conversations are deleted WITH the agent (no retention),
 * for every user who talked to it — hence `purgeForAgent` keys on agent_id
 * alone and includes soft-deleted and hidden rows.
 *
 * Durable (retried until it succeeds). The event fires ONCE, after the agent
 * row is gone, so nobody will ever ask again. The subscriber therefore:
 *   1. records the debt in `conversations_v1_pending_purges` (idempotent);
 *   2. purges the chats AND deletes that row in ONE transaction — success and
 *      dequeue commit together;
 *   3. after the commit, announces `conversations:purged` for exactly the ids
 *      removed.
 * On failure the row stays with attempts+1, the error message and a backoff
 * (30 s · 2^(attempts−1), capped at 1 h), and the plugin's sweep retries it.
 * A crash anywhere before the commit leaves the row too, and the sweep's
 * first pass after restart picks it up. Re-delivery is a no-op: nothing left
 * to purge, nothing announced.
 *
 * NOT covered — said plainly: an event this subscriber never received. If the
 * process dies after @ax/agents deleted its row but before (or while) the
 * event reached us and step 1 committed, there is no record that a purge is
 * owed, and those chats stay behind (still scoped to their own users,
 * unreadable through every per-conversation hook). Closing that needs
 * @ax/agents to keep its own outbox / re-fire, which is outside this package.
 * Likewise a `conversations:purged` subscriber that fails is not re-announced
 * (the ids are gone once the purge commits).
 *
 * Order matters: purge (one transaction) FIRST, announce SECOND. The fire is
 * deliberately outside the transaction, so a subscriber never sees ids whose
 * deletion could still roll back, and a slow or failing subscriber can never
 * hold the purge open or undo it.
 *
 * Subscriber-must-not-throw (K10): every failure (an invalid payload, a
 * database error, a fire that throws) is logged at `error` and swallowed. The
 * agent row is already gone by the time this runs; failing here would only
 * tell @ax/agents about a problem it cannot act on.
 */
function validDeletedId(ctx: AgentContext, value: unknown): string | undefined {
  // A payload without a non-empty string id is a caller bug. Refuse it HERE as
  // well as in the store: nothing may ever reach a delete keyed on an empty or
  // non-string value — nor be written to the pending-purge outbox.
  if (typeof value === 'string' && value.length > 0) return value;
  ctx.logger.error(PURGE_LOG.agent.failed, {
    agentId: value,
    err: new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName: 'agents:deleted',
      message: "'agentId' must be a non-empty string",
    }),
  });
  return undefined;
}

/** Log lines per kind — the names predate the outbox and are kept stable. */
const PURGE_LOG: Record<PendingPurgeKind, { ok: string; failed: string; idField: string }> = {
  agent: {
    ok: 'conversations_purged_for_deleted_agent',
    failed: 'conversations_purge_for_deleted_agent_failed',
    idField: 'agentId',
  },
};

function purgeKey(kind: PendingPurgeKind, targetId: string): string {
  return `${kind}:${targetId}`;
}

/** The error's message only (never a stack or a whole object), truncated. */
function shortErrorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.length > PURGE_ERROR_MAX_CHARS ? `${msg.slice(0, PURGE_ERROR_MAX_CHARS)}…` : msg;
}

/**
 * One attempt, shared by the subscriber and the sweep: purge-and-dequeue in one
 * transaction, then announce; on failure, reschedule. Returns whether the purge
 * committed. Never throws.
 */
async function purgeAndAnnounce(
  store: ConversationStore,
  bus: HookBus,
  ctx: AgentContext,
  kind: PendingPurgeKind,
  targetId: string,
  now: Date,
): Promise<boolean> {
  // `kind` is typed, but on the sweep's path it was read back from the
  // database. A kind with no PURGE_LOG entry is logged and skipped: reading
  // its log names would throw out of this function and end the sweep's pass,
  // stranding every row behind it. It is skipped WITHOUT rescheduling
  // (recordPurgeFailure accepts only known kinds), so such a row would stay
  // due and be logged again on every pass. What keeps one out of the queue
  // is duePurges' kind filter, not this guard: nothing takes this path today.
  const log = Object.hasOwn(PURGE_LOG, kind) ? PURGE_LOG[kind] : undefined;
  if (log === undefined) {
    ctx.logger.error('conversations_purge_unknown_kind', { kind, targetId });
    return false;
  }
  let conversationIds: string[];
  try {
    conversationIds = await store.purgeAndDequeue(kind, targetId);
  } catch (err) {
    ctx.logger.error(log.failed, {
      [log.idField]: targetId,
      err: err instanceof Error ? err : new Error(String(err)),
    });
    try {
      await store.recordPurgeFailure(kind, targetId, shortErrorMessage(err), now);
    } catch (recordErr) {
      // The pending row (if the enqueue landed) still exists with its old
      // schedule, so the sweep will retry anyway — just without the backoff
      // bump or the error text.
      ctx.logger.error('conversations_purge_retry_record_failed', {
        kind,
        targetId,
        err: recordErr instanceof Error ? recordErr : new Error(String(recordErr)),
      });
    }
    return false;
  }
  ctx.logger.info(log.ok, { [log.idField]: targetId, count: conversationIds.length });
  try {
    await announcePurged(bus, ctx, conversationIds);
  } catch (err) {
    // The purge is committed and dequeued; a failed announce is not retried.
    ctx.logger.error('conversations_purged_announce_failed', {
      kind,
      targetId,
      err: err instanceof Error ? err : new Error(String(err)),
    });
  }
  return true;
}

/**
 * `conversations:purged`: a subscriber hook this plugin FIRES for others
 * (@ax/attachments deletes the rows it keeps per conversation). Payload is
 * ConversationsPurgedEvent `{ conversationIds }`, at most
 * CONVERSATIONS_PURGED_CHUNK_SIZE ids per fire so a subscriber's own query
 * stays bounded however many conversations the agent had. Nothing is fired
 * when nothing was purged. Not an IPC action; domain vocabulary only.
 *
 * Alternate impl: a different conversations backend fires the same event, and
 * any store that keeps per-conversation data (a blob service, a search index)
 * subscribes the same way.
 *
 * Callers invoke this only AFTER the purge transaction committed.
 */
async function announcePurged(
  bus: HookBus,
  ctx: AgentContext,
  conversationIds: string[],
): Promise<void> {
  for (let i = 0; i < conversationIds.length; i += CONVERSATIONS_PURGED_CHUNK_SIZE) {
    await bus.fire('conversations:purged', ctx, {
      conversationIds: conversationIds.slice(i, i + CONVERSATIONS_PURGED_CHUNK_SIZE),
    } satisfies ConversationsPurgedEvent);
  }
}

async function handleTurnEnd(
  store: ConversationStore,
  ctx: AgentContext,
  payload: TurnEndPayload,
): Promise<void> {
  // No conversation context → nothing to do (canary acceptance tests,
  // ephemeral admin probes).
  const conversationId = ctx.conversationId;
  if (conversationId === undefined) return;

  // Heartbeat turn-end (no content). The runner emits these every turn
  // so the host knows the SDK is awaiting input. I8: we DO NOT bump
  // last_activity_at on heartbeats — the timestamp must reflect
  // persisted user-visible activity, not the SDK's internal cadence.
  const blocks = payload.contentBlocks;
  if (blocks === undefined || blocks.length === 0) return;

  // Phase D (2026-05-02): we no longer write a conversation_turns row
  // here. Redisplay reads the display event log (TASK-66), filled through
  // `conversations:append-event`. The bump remains because
  // sidebar ordering keys off last_activity_at (I8). Subscriber-must-
  // not-throw posture: log + swallow on bump failure.
  try {
    await store.bumpLastActivity(conversationId, new Date());
  } catch (err) {
    ctx.logger.warn('conversations_bump_last_activity_failed', {
      conversationId,
      err: err instanceof Error ? err : new Error(String(err)),
    });
  }
}

// ---------------------------------------------------------------------------
// TASK-66 — display-event persist (out-of-git Part B / B1).
// ---------------------------------------------------------------------------

/**
 * conversations:append-event hook handler. Validates the conversationId at the
 * boundary, then mints + appends a row. ctx-scoped only (no agents:resolve —
 * host-internal; see the registration comment). `appendEvent` is the persist
 * primitive both the subscribers and any alternate display-log backend use.
 *
 * TASK-1059: the existence check and the append run on ONE pinned connection
 * per attempt, and an attempt whose checkout never got a connection is retried
 * (`withCheckoutRetry`: three attempts, waiting 250 ms and then 1 s). A failure
 * after the connection was handed over is never retried, so a row is never
 * written twice. Each retry logs `conversations_append_event_retrying`, codes
 * only; a failure that is left propagates, and the caller logs it once.
 */
async function appendEvent(
  db: Kysely<ConversationDatabase>,
  ctx: AgentContext,
  input: AppendEventInput,
): Promise<AppendEventOutput> {
  const hookName = 'conversations:append-event';
  const conversationId = requireBoundedString(
    input.conversationId,
    'conversationId',
    hookName,
  );
  // Everything here runs on `pinned`; a second checkout from in here waits out
  // the checkout timeout on a one-connection pool (and, coming after hand-over,
  // is not retried).
  await withCheckoutRetry(
    db,
    async (pinned) => {
      const store = createConversationStore(pinned);
      // TASK-718: a turn already in flight when its agent was deleted finishes
      // AFTER the purge and would write an event row for a conversation that no
      // longer exists: an orphan nothing can ever read or clean up. Drop it
      // quietly. The turn-end that got here has nothing left to display into,
      // and failing it would only turn a clean delete into a runner-side error.
      // Rows that DO exist, soft-deleted ones included, are written as before.
      //
      // Check-then-insert is not atomic: a purge that commits in the
      // millisecond between the two can still leave one orphan. This shrinks
      // "every late turn" to "one racing append", and neither is readable.
      if (!(await store.conversationExists(conversationId))) {
        ctx.logger.debug('conversations_append_event_skipped_missing_conversation', {
          conversationId,
        });
        return;
      }
      await store.appendEvent({
        conversationId,
        kind: input.kind,
        ...(input.role !== undefined ? { role: input.role } : {}),
        ...(input.key !== undefined ? { foldKey: input.key } : {}),
        payload: input.payload,
      });
    },
    {
      // Codes only: the core logger writes an Error's message whole, and a
      // driver's message can name a host, a user or a query value.
      onRetry: (err, attempt, retryInMs) => {
        ctx.logger.warn('conversations_append_event_retrying', {
          conversationId,
          attempt,
          retryInMs,
          ...faultLogFields(err),
        });
      },
    },
  );
}

// ---------------------------------------------------------------------------
// TASK-67 — resume transcript store (out-of-git Part B / B2 + B3 detector).
// ---------------------------------------------------------------------------

/**
 * conversations:append-transcript hook handler. The delta-ship guard:
 *   - If the runner's `fromSeq` doesn't match the store's current max seq, OR
 *     its `prefixHash` doesn't match the hash of the store's bytes up to
 *     `fromSeq`, the SDK rewrote earlier bytes (compaction / in-place update)
 *     — return `resync-required` WITHOUT writing. The runner re-ships the whole
 *     file via conversations:replace-transcript.
 *   - Otherwise append the new lines (the O(1)-per-turn common case) and run
 *     the B3 structural divergence detector.
 * conversationId comes from the host-stamped ctx (NOT the untrusted payload).
 */
async function appendTranscript(
  store: ConversationStore,
  ctx: AgentContext,
  input: AppendTranscriptInput,
): Promise<AppendTranscriptOutput> {
  const hookName = 'conversations:append-transcript';
  const conversationId = requireBoundedString(
    input.conversationId,
    'conversationId',
    hookName,
  );
  await assertConversationExists(store, conversationId, hookName);
  const currentMax = await store.getTranscriptMaxSeq(conversationId);
  const expectedPrefixHash = await store.getTranscriptPrefixHash(
    conversationId,
    input.fromSeq,
  );
  if (input.fromSeq !== currentMax || input.prefixHash !== expectedPrefixHash) {
    // The runner's view diverged from ours — never a silent partial append.
    return { outcome: 'resync-required', maxSeq: currentMax };
  }
  const maxSeq = await store.appendTranscriptLines(
    conversationId,
    input.fromSeq,
    input.lines,
  );
  await runDivergenceDetector(store, ctx, conversationId);
  return { outcome: 'appended', maxSeq };
}

/** conversations:replace-transcript hook handler (resync path). */
async function replaceTranscript(
  store: ConversationStore,
  input: ReplaceTranscriptInput,
): Promise<ReplaceTranscriptOutput> {
  const hookName = 'conversations:replace-transcript';
  const conversationId = requireBoundedString(
    input.conversationId,
    'conversationId',
    hookName,
  );
  await assertConversationExists(store, conversationId, hookName);
  const maxSeq = await store.replaceTranscript(conversationId, input.lines);
  return { maxSeq };
}

/**
 * TASK-718: refuse to write a transcript for a conversation whose row is gone
 * (purged with its agent). Throws `not-found` rather than answering quietly, for
 * two reasons that both come from the only caller, the host's
 * `session.append-transcript` / `.replace-transcript` IPC handlers:
 *
 *   - `not-found` maps to a 404 (`mapPluginError`), which the runner's client
 *     treats as non-retryable. A success-shaped answer would be a lie: the
 *     runner would take `appended` to mean the transcript is durable and go on to
 *     bind its session id to it. `resync-required` would be worse: the runner
 *     answers that by re-shipping the whole file through replace-transcript,
 *     which would fail the same way.
 *   - The failure is contained to that one runner's transcript ship. The agent
 *     is deleted, so there is nothing left to protect.
 *
 * Soft-deleted rows DO exist, so they pass: a user deleting a chat from their
 * sidebar mid-turn must not break that turn's transcript.
 */
async function assertConversationExists(
  store: ConversationStore,
  conversationId: string,
  hookName: string,
): Promise<void> {
  if (await store.conversationExists(conversationId)) return;
  throw new PluginError({
    code: 'not-found',
    plugin: PLUGIN_NAME,
    hookName,
    message: `conversation '${conversationId}' not found`,
  });
}

/** conversations:get-transcript hook handler (resume read). */
async function getTranscript(
  store: ConversationStore,
  input: GetTranscriptInput,
): Promise<GetTranscriptOutput> {
  const hookName = 'conversations:get-transcript';
  const conversationId = requireBoundedString(
    input.conversationId,
    'conversationId',
    hookName,
  );
  const [bytes, maxSeq] = await Promise.all([
    store.getTranscriptBytes(conversationId),
    store.getTranscriptMaxSeq(conversationId),
  ]);
  return { bytes, maxSeq };
}

/**
 * B3 structural divergence detector (out-of-git Part B / B3). At transcript
 * append time, cross-check the COLLAPSED turn-role sequence of the two host
 * stores — the display log (what the user saw) and the resume rows (what the
 * model saw). The enemy is OMISSION: a completed turn missing from one side.
 *
 * It is STRUCTURAL, not a content hash: a hash false-positives on legitimate
 * by-audience divergence (a masked credential in display vs. the real value in
 * resume, a host-only error never in resume). Counting turn boundaries catches
 * the only thing that's actually a bug — a dropped/reordered turn.
 *
 * Lag-tolerant: the two stores are written by SEPARATE IPC calls, so one is
 * routinely a turn ahead of the other in flight. We compare only the COMMON
 * PREFIX of the two collapsed role sequences; a mismatch WITHIN the shorter
 * length is the divergence we alarm on. A pure length difference (one store
 * ahead) is expected lag, not a bug.
 *
 * The SDK jsonl coalesces consecutive assistant lines and writes intermediate
 * tool_use assistant lines, while the display log folds a turn to ONE
 * role-tagged event — so we collapse consecutive same-role runs on BOTH sides
 * before comparing (structural turn boundaries, not raw line/row counts).
 *
 * Best-effort: a `logger.warn` + metric on divergence, NEVER a throw — the
 * detector must not block the append ack (B3: install the alarm only; the
 * derivation escalation is deferred / YAGNI). WARN, not ERROR (TASK-85): the
 * alarm never throws, so a benign by-design resume must not surface an ERROR.
 */
async function runDivergenceDetector(
  store: ConversationStore,
  ctx: AgentContext,
  conversationId: string,
): Promise<void> {
  try {
    const [events, roles] = await Promise.all([
      store.listEvents(conversationId),
      store.getTranscriptRoles(conversationId),
    ]);
    const displayRoles = collapseRoleRuns(
      events
        .filter((e) => e.kind === 'turn' && e.role !== null)
        .map((e) => e.role as TurnRole),
    );
    const resumeRoles = collapseRoleRuns(
      roles.filter((r): r is TurnRole => r !== null),
    );
    const common = Math.min(displayRoles.length, resumeRoles.length);
    for (let i = 0; i < common; i++) {
      if (displayRoles[i] !== resumeRoles[i]) {
        // WARN, not ERROR (TASK-85): the detector is a best-effort smoke alarm
        // that NEVER throws (B3 — derivation/escalation is deferred). A benign
        // by-design resume must not log at ERROR; a real divergence is still
        // visible at WARN with the full position/role payload.
        ctx.logger.warn('transcript_display_divergence', {
          conversationId,
          position: i,
          displayRole: displayRoles[i],
          resumeRole: resumeRoles[i],
          displayTurns: displayRoles.length,
          resumeTurns: resumeRoles.length,
        });
        return;
      }
    }
  } catch (err) {
    // The detector is a smoke alarm, not a gate — a read failure must never
    // fail the append. Log at warn so a persistent detector outage is visible
    // without masking the actual append result.
    ctx.logger.warn('transcript_divergence_detector_failed', {
      conversationId,
      err: err instanceof Error ? err : new Error(String(err)),
    });
  }
}

/** Collapse consecutive same-role entries to one (structural turn boundaries). */
function collapseRoleRuns(roles: TurnRole[]): TurnRole[] {
  const out: TurnRole[] = [];
  for (const r of roles) {
    if (out.length === 0 || out[out.length - 1] !== r) out.push(r);
  }
  return out;
}

/**
 * Persist a surfaced turn-error display event. Folds on the originating reqId
 * so a re-fire for the same turn replaces the earlier one. ctx-less fires are
 * skipped. MUST NOT throw.
 * The hook retries a checkout that never got a connection; a row still lost
 * is logged once at error, codes only.
 */
async function persistTurnError(
  bus: HookBus,
  ctx: AgentContext,
  payload: TurnErrorPayload,
): Promise<void> {
  const conversationId = ctx.conversationId;
  if (conversationId === undefined) return;
  const reqId = payload.reqId;
  const reason = payload.reason;
  if (typeof reason !== 'string' || reason.length === 0) return;
  // See `TurnErrorPayload.detail` — kept so a reloaded failure says what the
  // live one said. Only a non-empty string travels; an absent one must stay
  // absent rather than becoming an empty line under the label.
  const detail = payload.detail;
  const hasDetail = typeof detail === 'string' && detail.length > 0;
  try {
    await bus.call<AppendEventInput, AppendEventOutput>(
      'conversations:append-event',
      ctx,
      {
        conversationId,
        kind: 'turn-error',
        // Fold per originating reqId so a duplicate turn-error for the same
        // turn (the bounded-timeout path re-fires after session:terminate)
        // collapses to one card on replay.
        key: typeof reqId === 'string' && reqId.length > 0 ? reqId : '',
        payload: {
          ...(reqId !== undefined ? { reqId } : {}),
          error: reason,
          ...(hasDetail ? { detail } : {}),
        },
      },
    );
  } catch (err) {
    ctx.logger.error('conversations_persist_turn_error_failed', {
      conversationId,
      ...faultLogFields(err),
    });
  }
}

/**
 * Persist a permission-request (approval card) display event. Folds on the
 * card identity (skillId for the skill variant, connectorId for the connector
 * variant, host for the reactive-wall variant) so a later resolution frame for
 * the same card folds onto it on replay — no special final-state bookkeeping.
 * ctx-less fires are skipped.
 * MUST NOT throw.
 * The hook retries a checkout that never got a connection; a row still lost
 * is logged once at error, codes only.
 */
async function persistPermissionCard(
  bus: HookBus,
  ctx: AgentContext,
  payload: PermissionRequestPayload,
): Promise<void> {
  const conversationId = ctx.conversationId;
  if (conversationId === undefined) return;
  // Derive a stable fold key from the card identity. Unknown shapes get the
  // empty key (single-slot) rather than being dropped — better to over-fold a
  // malformed card than to lose it.
  const foldKey =
    payload.kind === 'skill' && typeof payload.skillId === 'string'
      ? `skill:${payload.skillId}`
      : payload.kind === 'host' && typeof payload.host === 'string'
        ? `host:${payload.host}`
        : payload.kind === 'connector' && typeof payload.connectorId === 'string'
          ? `connector:${payload.connectorId}`
          : '';
  try {
    await bus.call<AppendEventInput, AppendEventOutput>(
      'conversations:append-event',
      ctx,
      {
        conversationId,
        kind: 'permission-card',
        key: foldKey,
        // Persist the whole frame opaquely. The renderer re-validates; we
        // never interpret it beyond the fold key derived above.
        payload: { ...payload },
      },
    );
  } catch (err) {
    ctx.logger.error('conversations_persist_permission_card_failed', {
      conversationId,
      ...faultLogFields(err),
    });
  }
}

// Task 14 (J6): turn-end → clear active_req_id (compare-and-clear on
// reqId) while leaving active_session_id alone. We need ctx.conversationId
// AND payload.reqId — without both, we can't safely target the row.
//
// Compare-and-clear uses an `AND active_req_id = ?` predicate so a stale
// turn-end (reqId=r1 arriving after a fresh r2 has been bound) is a no-op.
// Subscriber MUST NOT throw — failures are logged.
async function handleTurnEndClearReqId(
  store: ConversationStore,
  ctx: AgentContext,
  payload: TurnEndPayload,
): Promise<void> {
  const conversationId = ctx.conversationId;
  if (conversationId === undefined) return;
  const reqId = payload.reqId;
  if (typeof reqId !== 'string' || reqId.length === 0) return;
  // TASK-785 — a message folded into this turn (sent while it ran) is answered
  // here and never gets a turn-end of its own, yet it is usually the bound
  // active_req_id: it was posted last. Clear it too, so the row stops naming a
  // turn that has ended: `agent:interrupt` and the usage-limits suspend sweep
  // treat a bound reqId as a turn that may be running. A stream GET for a
  // stale-but-bound reqId would also resolve once the chunk buffer's TTL
  // (`chunk-buffer.ts`, ~60 s) has dropped the turn's error, find nothing
  // buffered, and sit on keepalives. A page that opens the chat doesn't ask for
  // one whose failure is on record (channel-web's `replyInFlight`). Same
  // compare-and-clear, so a listed id that is not the bound one (or is from
  // anywhere else) changes nothing.
  const folded = Array.isArray(payload.foldedReqIds)
    ? payload.foldedReqIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];
  try {
    await store.clearActiveReqId(conversationId, reqId);
    for (const id of folded) await store.clearActiveReqId(conversationId, id);
  } catch (err) {
    ctx.logger.warn('conversations_clear_active_req_id_failed', {
      conversationId,
      reqId,
      err: err instanceof Error ? err : new Error(String(err)),
    });
  }
}

// Task 14 (J6): session:terminate observation. Host-fired event with no
// userId scope — we clear ALL conversations bound to the terminated
// sessionId. By J6 this is typically a single row, but defensive multi-
// row clear is correct: if the session is gone, no row may keep an
// active_req_id pointing at it.
async function handleSessionTerminate(
  store: ConversationStore,
  ctx: AgentContext,
  payload: SessionTerminatePayload,
): Promise<void> {
  const sessionId = payload.sessionId;
  if (typeof sessionId !== 'string' || sessionId.length === 0) return;
  try {
    await store.clearBySessionId(sessionId);
  } catch (err) {
    ctx.logger.warn('conversations_clear_by_session_failed', {
      sessionId,
      err: err instanceof Error ? err : new Error(String(err)),
    });
  }
}

// ---------------------------------------------------------------------------
// agents:resolve gate. Wraps the bus call so every conversations hook can
// call `await assertAgentReachable(...)` and get a uniform PluginError
// surface back. Forbidden / not-found bubble through; everything else
// (network blips, validation failures, etc.) propagates verbatim.
// ---------------------------------------------------------------------------

interface ResolveInput {
  agentId: string;
  userId: string;
}

/**
 * Narrow shape of what conversations needs from `agents:resolve`. The
 * upstream type publishes more — we deliberately read only what we
 * use, so a future field change in @ax/agents doesn't ripple.
 */
interface ResolvedAgentShape {
  agent: {
    id?: string;
    /**
     * `agents.runner` — which runner will serve this agent's turns. Seeds
     * `runner_type` at create so the row is truthful from its first turn
     * rather than from a host-wide guess; `conversations:bind-session`
     * keeps it current afterwards.
     *
     * Duck-typed here rather than imported from @ax/agents (I2 — the hook
     * bus is the contract). Optional because this shape describes only the
     * fields we read.
     */
    runner?: string;
  };
}

async function assertAgentReachable(
  bus: HookBus,
  ctx: AgentContext,
  agentId: string,
  userId: string,
  hookName: string,
): Promise<ResolvedAgentShape['agent']> {
  try {
    const result = await bus.call<ResolveInput, ResolvedAgentShape>(
      'agents:resolve',
      ctx,
      { agentId, userId },
    );
    return result.agent;
  } catch (err) {
    if (err instanceof PluginError) {
      // Re-throw with our plugin name attached so audit can attribute the
      // denial to conversations, not agents — but preserve the underlying
      // code so callers can branch on 'forbidden' vs 'not-found'.
      if (err.code === 'forbidden' || err.code === 'not-found') {
        throw new PluginError({
          code: err.code,
          plugin: PLUGIN_NAME,
          hookName,
          message: err.message,
          cause: err,
        });
      }
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Hook handlers.
// ---------------------------------------------------------------------------

async function createConversation(
  store: ConversationStore,
  bus: HookBus,
  ctx: AgentContext,
  input: CreateInput,
): Promise<CreateOutput> {
  const title = validateTitle(input.title ?? null);
  // J1: ACL gate BEFORE persisting. The agent must be reachable to the
  // creator; otherwise no conversation should ever exist for it. We keep the
  // resolved agent: its runner seeds the new row's runner_type. One bus call
  // total; no separate agents:get round-trip.
  const agent = await assertAgentReachable(
    bus,
    ctx,
    input.agentId,
    input.userId,
    'conversations:create',
  );
  // Phase D (2026-05-17): routines call with `hidden: true` for per-fire
  // conversations. Default false matches the store contract. validate
  // boolean-ness at the boundary so an external caller passing a truthy
  // non-boolean (e.g. "true") gets a structured invalid-payload error
  // instead of a postgres "invalid input syntax" at INSERT time.
  const hidden = validateOptionalBoolean(input.hidden, 'hidden') ?? false;
  // AW-6 (2026-08-21): which channel is opening this. Validated at the
  // boundary for the same reason `hidden` is — a typo'd `'slack'` would
  // otherwise persist and read back as `'web'`, i.e. as ATTENDED, silently.
  // `exactOptionalPropertyTypes`: spread rather than pass `undefined`, so
  // "the caller said nothing" and "the caller said undefined" stay the same
  // thing all the way to the INSERT.
  const origin = validateOptionalOrigin(input.origin, 'origin');
  const titleProvisional =
    validateOptionalBoolean(input.titleProvisional, 'titleProvisional') ?? false;
  const conv = await store.create({
    userId: input.userId,
    agentId: input.agentId,
    title,
    titleProvisional,
    runnerType: validateRunnerType(agent.runner ?? null),
    hidden,
    ...(origin === undefined ? {} : { origin }),
  });
  return conv;
}

async function setConversationTitle(
  store: ConversationStore,
  bus: HookBus,
  ctx: AgentContext,
  input: SetTitleInput,
): Promise<SetTitleOutput> {
  const hookName = 'conversations:set-title';
  // Validate the title BEFORE any I/O. validateTitle() throws
  // PluginError({ code: 'invalid-payload' }) on empty / oversize /
  // wrong type. Null is rejected here (the hook contract requires a
  // string) — validateTitle returns null on null input, which the
  // contract treats as invalid.
  const title = validateTitle(input.title);
  if (title === null) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName,
      message: 'title must be a non-empty string',
    });
  }
  const ifProvisional = validateOptionalBoolean(input.ifProvisional, 'ifProvisional');
  // Load the row first with the user_id pre-filter. A foreign or
  // tombstoned row collapses to 'not-found' identically — the
  // agents:resolve gate runs ONLY after we've confirmed the row
  // exists for this user, so the denial path never leaks existence.
  const conv = await store.getByIdNotDeleted(input.conversationId);
  if (conv === null || conv.userId !== input.userId) {
    throw new PluginError({
      code: 'not-found',
      plugin: PLUGIN_NAME,
      hookName,
      message: `conversation '${input.conversationId}' not found`,
    });
  }
  // J1: ACL gate AFTER existence check, BEFORE the store write. If
  // resolve forbids/not-founds the agent, propagate verbatim and
  // leave the row untouched.
  await assertAgentReachable(bus, ctx, conv.agentId, input.userId, hookName);
  const updated = await store.setTitle({
    conversationId: input.conversationId,
    userId: input.userId,
    title,
    // exactOptionalPropertyTypes: only pass `ifNull` when the caller
    // explicitly set it. Spreading the property absent-when-undefined
    // matches the store's optional-property contract.
    ...(input.ifNull === undefined ? {} : { ifNull: input.ifNull }),
    ...(ifProvisional === undefined ? {} : { ifProvisional }),
  });

  // Live-title push (invariant #4 — single source of truth): the only
  // place a title is written is also the only place the change signal is
  // emitted, so any subscriber sees every caller (auto-title pipeline today,
  // rename UI later). Payload is domain-level; subscribers duck-type it (no
  // cross-plugin import).
  //
  // Guard on `conv.title !== title`, not just `updated`: `updated` reflects
  // that the row matched (rowCount), which is true even for an idempotent
  // rewrite of the same value (a future rename to the current title). Only
  // a genuine change should publish — never on the ifNull no-op or the
  // not-found path below, and never on a same-title rewrite.
  if (updated && conv.title !== title) {
    await bus.fire('conversations:title-updated', ctx, {
      conversationId: input.conversationId,
      userId: input.userId,
      title,
    } satisfies TitleUpdatedEvent);
  }
  if (updated) {
    return { updated: true };
  }

  // updated=false has two possible causes:
  //   (a) ifNull=true and the row was already titled — legitimate no-op.
  //   (b) the row was deleted (or moved cross-tenant) between the
  //       existence check above and the UPDATE — should surface as
  //       not-found so the caller sees the real failure rather than
  //       silently treating a vanished row as "no update needed".
  // Re-check existence to disambiguate. The contract on
  // SetTitleOutput.updated documents only meaning (a); leaking (b) as
  // updated=false would let callers ignore a real not-found.
  const current = await store.getByIdNotDeleted(input.conversationId);
  if (current === null || current.userId !== input.userId) {
    throw new PluginError({
      code: 'not-found',
      plugin: PLUGIN_NAME,
      hookName,
      message: `conversation '${input.conversationId}' not found`,
    });
  }

  return { updated: false };
}

async function setConversationServiceSet(
  store: ConversationStore,
  bus: HookBus,
  ctx: AgentContext,
  input: SetServiceSetInput,
): Promise<SetServiceSetOutput> {
  const hookName = 'conversations:set-service-set';
  const serviceSet: unknown = input.serviceSet;
  if (serviceSet !== null && (typeof serviceSet !== 'string' || serviceSet === '')) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName,
      message: 'serviceSet must be a non-empty string or null',
    });
  }
  // Same order as set-title: owner pre-filter first (a foreign or tombstoned
  // row is an identical not-found, so the ACL path never leaks existence),
  // then the agent gate, then the write.
  const conv = await store.getByIdNotDeleted(input.conversationId);
  if (conv === null || conv.userId !== input.userId) {
    throw new PluginError({
      code: 'not-found',
      plugin: PLUGIN_NAME,
      hookName,
      message: `conversation '${input.conversationId}' not found`,
    });
  }
  await assertAgentReachable(bus, ctx, conv.agentId, input.userId, hookName);
  const updated = await store.setServiceSet({
    conversationId: input.conversationId,
    userId: input.userId,
    serviceSet,
  });
  if (!updated) {
    // Deleted between the check and the UPDATE.
    throw new PluginError({
      code: 'not-found',
      plugin: PLUGIN_NAME,
      hookName,
      message: `conversation '${input.conversationId}' not found`,
    });
  }
  return { ok: true };
}

async function getConversationMetadata(
  store: ConversationStore,
  bus: HookBus,
  ctx: AgentContext,
  input: GetMetadataInput,
): Promise<GetMetadataOutput> {
  const hookName = 'conversations:get-metadata';
  // Same ACL posture as conversations:get — user_id pre-filter so a
  // foreign row surfaces as 'not-found' (no existence-leak via the
  // agents:resolve denial path).
  const md = await store.getMetadata(input.conversationId);
  if (md === null || md.userId !== input.userId) {
    throw new PluginError({
      code: 'not-found',
      plugin: PLUGIN_NAME,
      hookName,
      message: `conversation '${input.conversationId}' not found`,
    });
  }
  await assertAgentReachable(bus, ctx, md.agentId, input.userId, hookName);
  return md;
}

async function getConversation(
  store: ConversationStore,
  bus: HookBus,
  ctx: AgentContext,
  input: GetInput,
): Promise<GetOutput> {
  const conv = await store.getByIdNotDeleted(input.conversationId);
  if (conv === null || conv.userId !== input.userId) {
    throw new PluginError({
      code: 'not-found',
      plugin: PLUGIN_NAME,
      hookName: 'conversations:get',
      message: `conversation '${input.conversationId}' not found`,
    });
  }
  await assertAgentReachable(
    bus,
    ctx,
    conv.agentId,
    input.userId,
    'conversations:get',
  );

  // TASK-66 (out-of-git Part B / B1): redisplay reads the display event log
  // (the redisplay SoT), NOT the SDK jsonl. The persisted `turn` events are
  // the exact ordered display frames the host already emitted over SSE — the
  // model/tool content folded to its terminal state at the result boundary —
  // so a reloaded chat renders identically to a live one (same renderer path,
  // by construction). Host-only display events the SDK jsonl never sees
  // (approval cards, surfaced provider/sandbox errors) come back on
  // `displayEvents`, folded to their terminal state per key.
  // TASK-731: a row of a kind this release does not know is skipped by the
  // store (one lost row beats a blank thread); say so in the log.
  const events = await store.listEvents(conv.conversationId, {
    onSkippedRow: ({ seq, eventKind }) => {
      ctx.logger.warn('conversations_event_unknown_kind_skipped', {
        conversationId: conv.conversationId,
        seq,
        eventKind: eventKind.slice(0, 64),
      });
    },
  });
  if (events.length > 0) {
    return {
      conversation: conv,
      turns: projectEventTurns(events),
      displayEvents: projectDisplayEvents(events),
    };
  }

  // No display-event rows → nothing to redisplay. The legacy fallback that
  // re-read the runner's native jsonl from the agent's files is GONE (TASK-70 /
  // out-of-git Phase 5): the resume jsonl moved to the transcript store in
  // TASK-67, and there is no production data with pre-TASK-66 (event-log-less)
  // conversations to fall back FOR. The display event log (TASK-66) is now the
  // sole redisplay source of truth.
  return {
    conversation: conv,
    turns: [],
    displayEvents: [],
  };
}

// ---------------------------------------------------------------------------
// TASK-66 — read-side projection from the display event log.
//
// `turn` events project to the existing `Turn[]` wire shape (unchanged
// renderer path); host-only events (`permission-card` / `turn-error`)
// project to `displayEvents`, folded to their terminal state per (kind,
// foldKey). Old `save-refused` rows (retired in TASK-995) never get here:
// the store leaves them out of `listEvents`.
// ---------------------------------------------------------------------------

/**
 * Project `turn` events to `Turn[]`. The stored event order IS the display
 * order (the runner emits role-tagged turn-ends in chronological order: a
 * `tool` turn before the `assistant` turn that produced it). turnIndex is the
 * 0-based position among rendered turns; turnId/createdAt come from the row.
 *
 * Each event's `payload` is `{ blocks: ContentBlock[] }` (see the persist
 * subscriber). `validateContentBlocks` re-validates against the canonical
 * schema on read — we never trust the JSONB column blindly (I5 / J2). Old
 * path-shaped `attachment` blocks are turned into text first (see
 * `degradeLegacyAttachmentBlocks`), so they cost their chip, not their turn.
 * So do `agent_file` blocks that fail today's strict schema (a key rule
 * tightened since they were stored; see `degradeInvalidAgentFileBlocks`).
 */
function projectEventTurns(events: StoredEvent[]): Turn[] {
  const turns: Turn[] = [];
  let turnIndex = 0;
  for (const ev of events) {
    if (ev.kind !== 'turn' || ev.role === null) continue;
    const rawBlocks = (ev.payload as { blocks?: unknown }).blocks;
    let contentBlocks: ContentBlock[];
    try {
      contentBlocks = validateContentBlocks(
        degradeInvalidAgentFileBlocks(degradeLegacyAttachmentBlocks(rawBlocks ?? [])),
      );
    } catch {
      // A corrupt / hand-edited row must not crash redisplay; skip it.
      continue;
    }
    turns.push({
      turnId: `${turnIndex}`,
      turnIndex,
      role: ev.role,
      contentBlocks,
      createdAt: ev.createdAt,
    });
    turnIndex++;
  }
  return turns;
}

/** Longest file name `noLongerAvailableText` will repeat back. */
const LEGACY_ATTACHMENT_NAME_MAX = 255;

/**
 * TASK-995: `attachment` blocks are addressed by id now. Turns stored before
 * that carry `{ type: 'attachment', path, displayName, … }` — an upload's
 * `.ax/uploads/…` key, or an artifact chip's path — which no longer parses, and
 * a block that fails validation would drop its WHOLE turn, text included. So
 * any `attachment` block without a string `attachmentId` becomes a text line
 * naming the file. Its download is gone either way (design §10); the
 * conversation around it survives.
 *
 * There is deliberately no path → id upgrade: that would keep path lookups
 * alive for the download route.
 */
function degradeLegacyAttachmentBlocks(rawBlocks: unknown): unknown {
  if (!Array.isArray(rawBlocks)) return rawBlocks;
  return rawBlocks.map((block: unknown) => {
    if (block === null || typeof block !== 'object' || Array.isArray(block)) return block;
    const b = block as Record<string, unknown>;
    if (b['type'] !== 'attachment' || typeof b['attachmentId'] === 'string') return block;
    return { type: 'text', text: legacyAttachmentText(b) };
  });
}

/**
 * `<name> (this file is no longer available)`. The name is whatever the caller
 * remembers of the file — the old block's `displayName` (the person's own file
 * name, or a model-chosen artifact label) or an `agent_file` key's last
 * segment — kept to one line (control characters dropped) and to a file-name
 * length; anything else reads `A file`.
 */
function noLongerAvailableText(rawName: unknown): string {
  const name =
    typeof rawName === 'string' ? rawName.replace(/[\u0000-\u001f\u007f]/g, '').trim() : '';
  const shown =
    name.length > 0 && name.length <= LEGACY_ATTACHMENT_NAME_MAX ? name : 'A file';
  return `${shown} (this file is no longer available)`;
}

function legacyAttachmentText(block: Record<string, unknown>): string {
  return noLongerAvailableText(block['displayName']);
}

/**
 * TASK-1017: an `agent_file` block is stored as the runner wrote it, and the
 * key rule can tighten after the fact (`isAgentFilePath` mirrors `safePath`).
 * A block that fails today's `AgentFileBlockSchema` would drop its WHOLE turn,
 * text included, so it becomes a "no longer available" line naming the key's
 * last segment. The conversation around it survives; only the download goes.
 * A block that still parses is returned untouched.
 */
function degradeInvalidAgentFileBlocks(rawBlocks: unknown): unknown {
  if (!Array.isArray(rawBlocks)) return rawBlocks;
  return rawBlocks.map((block: unknown) => {
    if (block === null || typeof block !== 'object' || Array.isArray(block)) return block;
    const b = block as Record<string, unknown>;
    if (b['type'] !== 'agent_file' || AgentFileBlockSchema.safeParse(block).success) return block;
    const path = b['path'];
    const name = typeof path === 'string' ? path.slice(path.lastIndexOf('/') + 1) : undefined;
    return { type: 'text', text: noLongerAvailableText(name) };
  });
}

/**
 * Project host-only events to `displayEvents`, keeping the LAST event per
 * (kind, foldKey) so a later card-resolution frame folds an earlier card to
 * its terminal state on replay (append-only; a later append wins — no special
 * final-state bookkeeping). Order is by the terminal event's seq.
 */
function projectDisplayEvents(events: StoredEvent[]): ConversationDisplayEvent[] {
  // Map from "kind foldKey" → the latest event (events arrive in seq
  // order, so a later one overwrites an earlier one with the same key).
  const folded = new Map<
    string,
    { event: ConversationDisplayEvent; seq: number }
  >();
  for (const ev of events) {
    if (ev.kind === 'turn') continue;
    const mapKey = `${ev.kind}\u0000${ev.foldKey}`;
    folded.set(mapKey, {
      event: {
        kind: ev.kind,
        key: ev.foldKey,
        payload: ev.payload,
        createdAt: ev.createdAt,
      },
      seq: ev.seq,
    });
  }
  // Sort by the TERMINAL event's seq so a card resolved later sorts AFTER an
  // unrelated host event that landed between its pending + resolved frames
  // (NOT in the pending frame's original position, which a Map's insertion
  // order would otherwise preserve).
  return [...folded.values()]
    .sort((a, b) => a.seq - b.seq)
    .map((f) => f.event);
}

async function listConversations(
  store: ConversationStore,
  bus: HookBus,
  ctx: AgentContext,
  input: ListInput,
): Promise<ListOutput> {
  // J1: when agentId is supplied, gate via agents:resolve. When absent,
  // ACL is implicit (filter by user_id only) — the user's own
  // conversations are always reachable to them.
  if (input.agentId !== undefined) {
    await assertAgentReachable(
      bus,
      ctx,
      input.agentId,
      input.userId,
      'conversations:list',
    );
  }
  const rows = await store.listForUser(input.userId, input.agentId);
  return rows;
}

async function getByReqId(
  store: ConversationStore,
  input: GetByReqIdInput,
): Promise<GetByReqIdOutput> {
  // Bound the inputs at the boundary. `reqId` is route-data — a tampered
  // empty string would otherwise collapse to "any conversation with a
  // null active_req_id," which is wrong. We don't bound to the
  // `req-XXXXXX` shape because the producer (chat-orchestrator) hasn't
  // locked it yet — Task 14 may widen the scheme.
  if (
    typeof input.reqId !== 'string' ||
    input.reqId.length === 0 ||
    input.reqId.length > 256
  ) {
    throw new PluginError({
      code: 'not-found',
      plugin: PLUGIN_NAME,
      hookName: 'conversations:get-by-req-id',
      message: 'reqId not found',
    });
  }
  if (typeof input.userId !== 'string' || input.userId.length === 0) {
    throw new PluginError({
      code: 'not-found',
      plugin: PLUGIN_NAME,
      hookName: 'conversations:get-by-req-id',
      message: 'reqId not found',
    });
  }
  const conv = await store.getByReqIdForUser(input.userId, input.reqId);
  if (conv === null) {
    throw new PluginError({
      code: 'not-found',
      plugin: PLUGIN_NAME,
      hookName: 'conversations:get-by-req-id',
      message: 'reqId not found',
    });
  }
  return conv;
}

// Bound conversationId / sessionId / reqId at the boundary. These come from
// the chat-orchestrator (host-internal), but the same defensive shape check
// we apply to every other hook input applies here — empty / oversized values
// mustn't sneak past.
function requireBoundedString(
  value: unknown,
  field: string,
  hookName: string,
): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName,
      message: `'${field}' must be a non-empty string (≤ 256 chars)`,
    });
  }
  return value;
}

async function bindSession(
  store: ConversationStore,
  ctx: AgentContext,
  input: BindSessionInput,
): Promise<BindSessionOutput> {
  const hookName = 'conversations:bind-session';
  const conversationId = requireBoundedString(
    input.conversationId,
    'conversationId',
    hookName,
  );
  const sessionId = requireBoundedString(input.sessionId, 'sessionId', hookName);
  const reqId = requireBoundedString(input.reqId, 'reqId', hookName);
  const userId = requireBoundedString(ctx.userId, 'ctx.userId', hookName);
  // `undefined` (caller said nothing) must leave the column alone; anything
  // else goes through the same shape validator the create path uses.
  const runnerType =
    input.runnerType === undefined
      ? undefined
      : validateRunnerType(input.runnerType);
  // TASK-1226. `undefined` = unconditional bind; `null` = "only if no
  // session is bound"; a string = "only if the row still names it".
  const expectedSessionId =
    input.expectedSessionId === undefined || input.expectedSessionId === null
      ? input.expectedSessionId
      : requireBoundedString(
          input.expectedSessionId,
          'expectedSessionId',
          hookName,
        );
  const result = await store.setActiveSession({
    conversationId,
    userId,
    sessionId,
    reqId,
    ...(runnerType !== undefined ? { runnerType } : {}),
    ...(expectedSessionId !== undefined ? { expectedSessionId } : {}),
  });
  switch (result) {
    case 'bound':
      return;
    case 'conflict':
      // Deliberately doesn't say which session holds the row.
      throw new PluginError({
        code: 'conflict',
        plugin: PLUGIN_NAME,
        hookName,
        message: `conversation '${conversationId}' is no longer bound to the expected session`,
      });
    case 'not-found':
      throw new PluginError({
        code: 'not-found',
        plugin: PLUGIN_NAME,
        hookName,
        message: `conversation '${conversationId}' not found`,
      });
  }
}

async function storeRunnerSession(
  store: ConversationStore,
  ctx: AgentContext,
  input: StoreRunnerSessionInput,
): Promise<StoreRunnerSessionOutput> {
  const hookName = 'conversations:store-runner-session';
  const conversationId = requireBoundedString(
    input.conversationId,
    'conversationId',
    hookName,
  );
  const runnerSessionId = requireBoundedString(
    input.runnerSessionId,
    'runnerSessionId',
    hookName,
  );
  const userId = requireBoundedString(ctx.userId, 'ctx.userId', hookName);
  const result = await store.storeRunnerSession({
    conversationId,
    userId,
    runnerSessionId,
  });
  switch (result) {
    case 'bound':
    case 'already-bound-same':
      return;
    case 'conflict':
      throw new PluginError({
        code: 'conflict',
        plugin: PLUGIN_NAME,
        hookName,
        message: `runner_session_id already bound to a different value for conversation '${conversationId}'`,
      });
    case 'not-found':
      throw new PluginError({
        code: 'not-found',
        plugin: PLUGIN_NAME,
        hookName,
        message: `conversation '${conversationId}' not found`,
      });
  }
}

async function unbindSession(
  store: ConversationStore,
  ctx: AgentContext,
  input: UnbindSessionInput,
): Promise<UnbindSessionOutput> {
  const hookName = 'conversations:unbind-session';
  const conversationId = requireBoundedString(
    input.conversationId,
    'conversationId',
    hookName,
  );
  const userId = requireBoundedString(ctx.userId, 'ctx.userId', hookName);
  const updated = await store.clearActiveSession({ conversationId, userId });
  if (!updated) {
    throw new PluginError({
      code: 'not-found',
      plugin: PLUGIN_NAME,
      hookName,
      message: `conversation '${conversationId}' not found`,
    });
  }
}

async function deleteConversation(
  store: ConversationStore,
  bus: HookBus,
  ctx: AgentContext,
  input: DeleteInput,
): Promise<DeleteOutput> {
  const conv = await store.getByIdNotDeleted(input.conversationId);
  if (conv === null || conv.userId !== input.userId) {
    throw new PluginError({
      code: 'not-found',
      plugin: PLUGIN_NAME,
      hookName: 'conversations:delete',
      message: `conversation '${input.conversationId}' not found`,
    });
  }
  await assertAgentReachable(
    bus,
    ctx,
    conv.agentId,
    input.userId,
    'conversations:delete',
  );
  await store.softDelete(input.conversationId);
}

async function findOrCreateConversation(
  store: ConversationStore,
  bus: HookBus,
  ctx: AgentContext,
  input: FindOrCreateInput,
): Promise<FindOrCreateOutput> {
  const hookName = 'conversations:find-or-create';
  // J1: ACL gate BEFORE any SELECT. Existence-leak prevention —
  // a foreign caller cannot probe for a routine's externalKey.
  const agent = await assertAgentReachable(
    bus, ctx, input.agentId, input.userId, hookName,
  );
  const title = validateTitle(input.fallback.title ?? null);
  // Phase D (2026-05-17): see createConversation for rationale.
  const hidden = validateOptionalBoolean(input.fallback.hidden, 'hidden') ?? false;
  // AW-6: see createConversation.
  const origin = validateOptionalOrigin(input.fallback.origin, 'origin');
  const result = await store.findOrCreate({
    userId: input.userId,
    agentId: input.agentId,
    externalKey: input.externalKey,
    fallback: {
      userId: input.userId,
      agentId: input.agentId,
      title,
      runnerType: validateRunnerType(agent.runner ?? null),
      hidden,
      ...(origin === undefined ? {} : { origin }),
    },
  });
  return result;
}

async function dropTurn(
  store: ConversationStore,
  bus: HookBus,
  ctx: AgentContext,
  input: DropTurnInput,
): Promise<DropTurnOutput> {
  const hookName = 'conversations:drop-turn';
  const conv = await store.getByIdNotDeleted(input.conversationId);
  if (conv === null || conv.userId !== input.userId) {
    throw new PluginError({
      code: 'not-found', plugin: PLUGIN_NAME, hookName,
      message: `conversation '${input.conversationId}' not found`,
    });
  }
  await assertAgentReachable(bus, ctx, conv.agentId, input.userId, hookName);

  if (conv.runnerSessionId === null) {
    return;
  }

  // TASK-75 (out-of-git follow-up): since TASK-67 the resume transcript lives
  // in the `conversations:get-transcript`/transcript-row store. The pre-TASK-67
  // path read+rewrote the SDK jsonl among the agent's files
  // (`.claude/projects/**/<sid>.jsonl`); after the move that glob matched
  // nothing → a SILENT no-op, so the silenced routine turn survived on resume.
  // Read the joined jsonl bytes from the rows, run the same pure byte-rewrite,
  // and write the survivors back via replaceTranscript (the existing DELETE +
  // re-INSERT seam).
  const bytes = await store.getTranscriptBytes(conv.conversationId);
  if (bytes.length === 0) return;

  const rewritten = dropTurnFromJsonl(new TextEncoder().encode(bytes), input.turnId);
  if (rewritten === null) return;

  // Split the rewritten bytes back into the verbatim per-line rows the store
  // holds, the same way the runner's resync ship does — so the round-trip is
  // byte-identical.
  await store.replaceTranscript(conv.conversationId, splitJsonlLines(rewritten));
}

/**
 * Split rewritten jsonl bytes into the verbatim per-line rows the transcript
 * store holds (no trailing `\n` per row). Mirrors the runner-side resync split
 * (`@ax/ipc-core` session-transcript handler): a trailing terminator produces a
 * final empty element which is the last line's terminator, not a new line —
 * drop it so the store doesn't gain a spurious blank row.
 */
function splitJsonlLines(bytes: Uint8Array): string[] {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  if (text.length === 0) return [];
  const parts = text.split('\n');
  if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
  return parts;
}

async function hideConversation(
  store: ConversationStore,
  bus: HookBus,
  ctx: AgentContext,
  input: HideInput,
): Promise<void> {
  const hookName = 'conversations:hide';
  const conv = await store.getByIdNotDeleted(input.conversationId);
  if (conv === null || conv.userId !== input.userId) {
    throw new PluginError({
      code: 'not-found',
      plugin: PLUGIN_NAME,
      hookName,
      message: `conversation '${input.conversationId}' not found`,
    });
  }
  await assertAgentReachable(bus, ctx, conv.agentId, input.userId, hookName);
  const ok = await store.hide(input.conversationId);
  if (!ok) {
    // Row vanished between the existence check and the UPDATE (race with
    // a concurrent soft-delete). Surface as not-found rather than silently
    // succeeding.
    throw new PluginError({
      code: 'not-found',
      plugin: PLUGIN_NAME,
      hookName,
      message: `conversation '${input.conversationId}' not found`,
    });
  }
}

