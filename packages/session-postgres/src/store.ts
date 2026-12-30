import { randomBytes } from 'node:crypto';
import { PluginError, type AgentContextAudience, type AgentContextSource } from '@ax/core';
import { sql, type Kysely } from 'kysely';
import { deleteInboxEntries } from './inbox.js';
import type { SessionDatabase } from './migrations.js';

const PLUGIN_NAME = '@ax/session-postgres';

// Plugin-specific error codes, matching @ax/session-inmemory exactly so
// callers can switch implementations without changing their catch blocks.
export const DUPLICATE_SESSION = 'duplicate-session';
export const UNKNOWN_SESSION = 'unknown-session';
export const OWNER_MISSING = 'owner-missing';

// ---------------------------------------------------------------------------
// AgentConfig — frozen-at-creation snapshot of the resolving agent's
// runner-relevant fields. Duplicated structurally with @ax/session-inmemory's
// AgentConfig (Invariant I2 — no cross-plugin imports between session
// backends; the bus shape is the contract). A drift would surface at the
// resolveAgent → session:create call site in @ax/chat-orchestrator.
// ---------------------------------------------------------------------------

/** TASK-989 — the agent's identity from @ax/agents, frozen at spawn. Prose for
 * the LLM prompt only; never interpolated into a shell command, path or HTML. */
export interface AgentIdentityConfig {
  identity: string;
  soul: string;
  instructions: string;
  /** Host decision: bootstrap pending AND a person present. */
  bootstrapMode: boolean;
}

export interface AgentConfig {
  /** The agent's display name — the runner's fallback identity line when the
   * agent has no identity text of its own (TASK-142, TASK-989). */
  displayName: string;
  /** The joined host `system-prompt:augment:*` contributions, prepended on top of the
   * composed prompt. Empty when no augment provider contributes, and in a
   * stored row older than 7 days (`emptyStartTexts`). */
  systemPromptAugment: string;
  /** The `rules` section of the host `system-prompt:augment:*` contributions
   * that the runner prepends in bootstrap mode.
   * Optional: absent means '' (no bootstrap augment) — session rows persisted
   * before this field existed don't carry it. Same untrusted-string handling
   * as `systemPromptAugment` — flows into the LLM prompt only. */
  systemPromptBootstrapAugment?: string;
  allowedTools: string[];
  /** Canonical AX tool names the agent's tool policy DENIES. Catalog hygiene
   * for the runner; enforcement stays host-side. Optional: absent = none. */
  disallowedTools?: string[];
  mcpConfigIds: string[];
  model: string;
  /** Runner id (e.g. `'claude-sdk'`) the host resolves to a binary path via
   * `ChatOrchestratorConfig.runnerBinaries`. Allow-listed at agent creation. */
  runner: string;
  /** TASK-989 — optional: absent on session rows written before this field and
   * when the host has no identity store (the runner then uses `displayName`). */
  identity?: AgentIdentityConfig;
}

// ---------------------------------------------------------------------------
// Session store (postgres)
//
// Same surface as @ax/session-inmemory's SessionStore: create, resolveToken,
// get, getConfig, terminate. Backed by `session_postgres_v1_sessions` plus
// the v2 side-table `session_postgres_v2_session_agent` for {userId, agentId,
// agentConfig}.
//
// `terminate()` sets the v1 row's `terminated` flag — we keep both v1 and v2
// rows for forensic visibility, mirroring the in-memory plugin which keeps
// the record around with a flag.
//
// Token minting: 32 bytes of crypto.randomBytes, base64url-encoded. 43
// chars exactly (matches /^[A-Za-z0-9_-]{43}$/). NEVER JWT (Invariant I9
// from the Week 4-6 audit).
//
// Atomicity: when an `owner` is supplied, both rows are inserted in a single
// transaction. Without the transaction, a v1-insert-succeeds /
// v2-insert-fails partial would leave a session with no agent — and the
// runner would boot with a session that resolveToken accepts but
// session:get-config rejects. The transaction closes that window.
// ---------------------------------------------------------------------------

export interface SessionOwner {
  userId: string;
  agentId: string;
  agentConfig: AgentConfig;
  /**
   * Conversation binding (Week 10–12 Task 15). Optional — canary / admin
   * sessions have no conversation.
   */
  conversationId?: string | null;
  /**
   * TASK-181: host-derived session origin — `'routine'` for a scheduled
   * @ax/routines fire, `'user'`/absent for an interactive turn, `'external'`
   * (TASK-1091) when a person with no access to the agent is present.
   * Persisted on the v2 row and echoed back by `resolveToken`. Host-only —
   * never sourced from the runner wire.
   */
  source?: AgentContextSource | null;
  /**
   * TASK-1091: host-derived audience (`ctx.audience`). Persisted and echoed
   * exactly like `source`, and host-only for the same reason.
   */
  audience?: AgentContextAudience | null;
}

export interface SessionRecord {
  readonly sessionId: string;
  readonly workspaceRoot: string;
  readonly token: string;
  readonly userId: string | null;
  readonly agentId: string | null;
  readonly agentConfig: AgentConfig | null;
  readonly conversationId: string | null;
  /** TASK-181: host-derived session origin. Null ≡ user / canary / pre-TASK-181. */
  readonly source: AgentContextSource | null;
  /** TASK-1091: host-derived audience. Null ≡ private / pre-TASK-1091. */
  readonly audience: AgentContextAudience | null;
  readonly terminated: boolean;
}

export interface ResolveTokenResult {
  sessionId: string;
  workspaceRoot: string;
  userId: string | null;
  agentId: string | null;
  /**
   * Conversation this session is bound to (Task 15). Null for canary /
   * admin sessions OR for any session minted before Task 15. Carried on
   * the resolve-token result so the IPC server can stamp it onto every
   * per-request AgentContext — without it, `chat:turn-end` subscribers
   * (auto-append, clearActiveReqId, SSE done-frame) silently no-op.
   */
  conversationId: string | null;
  /**
   * TASK-181: host-derived session origin. Carried on the resolve-token
   * result so the IPC server stamps it onto the per-request AgentContext —
   * without it, the happy-path runner-completed `chat:end` carries no
   * `source`, and @ax/memory could not keep a successful routine turn's rows
   * out of the conversation count (TASK-616). Null ≡
   * user / canary / pre-TASK-181.
   */
  source: AgentContextSource | null;
  /**
   * TASK-1091: host-derived audience, carried for the same reason as
   * `source` — without it a shared session's runner-side tool calls
   * (memory_recall) would run on a ctx that looks private. Null ≡ private.
   */
  audience: AgentContextAudience | null;
}

export interface SessionStore {
  create(
    sessionId: string,
    workspaceRoot: string,
    owner?: SessionOwner,
  ): Promise<SessionRecord>;
  resolveToken(token: string): Promise<ResolveTokenResult | null>;
  get(sessionId: string): Promise<SessionRecord | null>;
  /**
   * Read just the {userId, agentId, agentConfig, conversationId} for a
   * session — what the runner needs at boot. Returns null when the
   * session is unknown, terminated, or has no owner row (pre-9.5 record).
   */
  getConfig(
    sessionId: string,
  ): Promise<{
    userId: string;
    agentId: string;
    agentConfig: AgentConfig;
    conversationId: string | null;
  } | null>;
  terminate(sessionId: string): Promise<void>;
  /**
   * TASK-718. Every session minted for `agentId`, terminated or not, with the
   * v1 row's `terminated` flag (a v2 row whose v1 row is gone reads as
   * terminated: there is nothing left to tear down). Empty `agentId` throws.
   */
  listForAgent(agentId: string): Promise<AgentSessionRef[]>;
  /**
   * TASK-718. Hard-delete the agent's session data — inbox, v1 session rows
   * (which hold the bearer token) and v2 owner rows — in ONE transaction, and
   * report how many rows went. Idempotent. Empty `agentId` throws.
   *
   * Does NOT tear anything down: callers terminate live sessions first (see
   * the `agents:deleted` subscriber), because once these rows are gone there
   * is nothing left to flip a flag on.
   */
  deleteForAgent(agentId: string): Promise<AgentPurgeCounts>;
  /**
   * Empty the text sessions were started with, in rows older than 7 days: it
   * holds the agent's memory, and what a person has forgotten must not live on
   * here. A runner reads it once, when it starts, and is long gone by then.
   *
   * By age, not when a session ends: after a crash some are never marked as
   * ended. Goes 500 rows at a time, and stops between two once `stopped`
   * answers true. Answers how many rows it changed.
   */
  emptyStartTexts(stopped?: () => boolean): Promise<number>;
}

export interface AgentSessionRef {
  sessionId: string;
  terminated: boolean;
}

export interface AgentPurgeCounts {
  sessions: number;
  inboxEntries: number;
}

/** Few enough that one statement stays far inside `statementTimeoutMs`. */
const START_TEXT_BATCH = 500;

function requireAgentId(agentId: unknown, method: string): asserts agentId is string {
  if (typeof agentId !== 'string' || agentId.length === 0) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      hookName: method,
      message: `'agentId' must be a non-empty string`,
    });
  }
}

function mintToken(): string {
  return randomBytes(32).toString('base64url');
}

// TASK-181 — the DB columns are plain TEXT (`string | null`); narrow them to
// the host-derived literal unions on read. NULL (a session opened without the
// field, or a row written before the column existed) stays null.
//
// TASK-1091 — a stored value this build doesn't know (hand-edited, or written
// by a newer build that knows more values) FAILS CLOSED to the least
// privileged one. An unknown source reads as 'unrecognized' (TASK-1213; it
// read as 'external' before): an outsider for every gate (unattended, no
// identity or skill edits) and shared-only memory recall on any agent, a
// team agent's included. An unknown audience reads as 'shared' (least
// recall). A value that differs from a known one only in case or spacing is
// not that value. Before TASK-1091 an unknown source read as null, i.e. a
// user turn — the most privileged reading. The session record is the only
// place the IPC listeners learn these from, so a misread here widens what a
// runner can do. 'unrecognized' is read back only: session:create still
// refuses it (`validateOwner` in plugin.ts), so no row is written with it on
// purpose, and a stored 'unrecognized' reads as itself.
function normalizeSource(raw: string | null | undefined): AgentContextSource | null {
  if (raw === null || raw === undefined) return null;
  return raw === 'routine' || raw === 'user' || raw === 'external' ? raw : 'unrecognized';
}

function normalizeAudience(raw: string | null | undefined): AgentContextAudience | null {
  if (raw === null || raw === undefined) return null;
  return raw === 'private' || raw === 'shared' ? raw : 'shared';
}

function isUniqueViolation(err: unknown): boolean {
  return (
    err !== null &&
    typeof err === 'object' &&
    'code' in err &&
    (err as { code?: unknown }).code === '23505'
  );
}

export function createSessionStore(db: Kysely<SessionDatabase>): SessionStore {
  return {
    async create(sessionId, workspaceRoot, owner) {
      const token = mintToken();
      try {
        // Wrap in a transaction so a v2-insert failure rolls back v1 and
        // we don't leave a session row that resolveToken finds but
        // session:get-config rejects.
        return await db.transaction().execute(async (trx) => {
          const v1Row = await trx
            .insertInto('session_postgres_v1_sessions')
            .values({
              session_id: sessionId,
              token,
              workspace_root: workspaceRoot,
              terminated: false,
              // created_at defaults to NOW() at the DB
            } as never)
            .returning(['session_id', 'token', 'workspace_root', 'terminated'])
            .executeTakeFirstOrThrow();
          if (owner !== undefined) {
            await trx
              .insertInto('session_postgres_v2_session_agent')
              .values({
                session_id: sessionId,
                user_id: owner.userId,
                agent_id: owner.agentId,
                // Cast: kysely's insertInto types JSONB columns as their
                // declared shape; we passed `unknown` in the row type so
                // the value rides as opaque JSON.
                agent_config_json: owner.agentConfig as never,
                conversation_id: owner.conversationId ?? null,
                // TASK-181 — host-derived session origin; null for user turns.
                source: owner.source ?? null,
                // TASK-1091 — host-derived audience; null when unset (private).
                audience: owner.audience ?? null,
              } as never)
              .execute();
          }
          return {
            sessionId: v1Row.session_id,
            workspaceRoot: v1Row.workspace_root,
            token: v1Row.token,
            userId: owner?.userId ?? null,
            agentId: owner?.agentId ?? null,
            agentConfig: owner?.agentConfig ?? null,
            conversationId: owner?.conversationId ?? null,
            source: owner?.source ?? null,
            audience: owner?.audience ?? null,
            terminated: v1Row.terminated,
          };
        });
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new PluginError({
            code: DUPLICATE_SESSION,
            plugin: PLUGIN_NAME,
            hookName: 'session:create',
            message: `session '${sessionId}' already exists`,
          });
        }
        throw err;
      }
    },

    async resolveToken(token) {
      // LEFT JOIN: v2 row may not exist for pre-9.5 sessions. We surface
      // userId/agentId as null in that case rather than rejecting at the
      // resolve layer — which subscribers (e.g. tool-dispatcher's per-agent
      // filter) might want to allow legacy sessions through; the call site
      // makes that decision.
      const row = await db
        .selectFrom('session_postgres_v1_sessions as s')
        .leftJoin(
          'session_postgres_v2_session_agent as a',
          'a.session_id',
          's.session_id',
        )
        .select([
          's.session_id',
          's.workspace_root',
          's.terminated',
          'a.user_id',
          'a.agent_id',
          'a.conversation_id',
          'a.source',
          'a.audience',
        ])
        .where('s.token', '=', token)
        .executeTakeFirst();
      if (row === undefined || row.terminated) return null;
      return {
        sessionId: row.session_id,
        workspaceRoot: row.workspace_root,
        userId: row.user_id ?? null,
        agentId: row.agent_id ?? null,
        conversationId: row.conversation_id ?? null,
        source: normalizeSource(row.source),
        audience: normalizeAudience(row.audience),
      };
    },

    async get(sessionId) {
      const row = await db
        .selectFrom('session_postgres_v1_sessions as s')
        .leftJoin(
          'session_postgres_v2_session_agent as a',
          'a.session_id',
          's.session_id',
        )
        .select([
          's.session_id',
          's.token',
          's.workspace_root',
          's.terminated',
          'a.user_id',
          'a.agent_id',
          'a.agent_config_json',
          'a.conversation_id',
          'a.source',
          'a.audience',
        ])
        .where('s.session_id', '=', sessionId)
        .executeTakeFirst();
      if (row === undefined) return null;
      return {
        sessionId: row.session_id,
        workspaceRoot: row.workspace_root,
        token: row.token,
        userId: row.user_id ?? null,
        agentId: row.agent_id ?? null,
        agentConfig: (row.agent_config_json as AgentConfig | null) ?? null,
        conversationId: row.conversation_id ?? null,
        source: normalizeSource(row.source),
        audience: normalizeAudience(row.audience),
        terminated: row.terminated,
      };
    },

    async getConfig(sessionId) {
      // INNER JOIN here — a session without an owner row simply returns
      // null; the bus-side handler maps that to an OWNER_MISSING error.
      const row = await db
        .selectFrom('session_postgres_v1_sessions as s')
        .innerJoin(
          'session_postgres_v2_session_agent as a',
          'a.session_id',
          's.session_id',
        )
        .select([
          's.terminated',
          'a.user_id',
          'a.agent_id',
          'a.agent_config_json',
          'a.conversation_id',
        ])
        .where('s.session_id', '=', sessionId)
        .executeTakeFirst();
      if (row === undefined || row.terminated) return null;
      return {
        userId: row.user_id,
        agentId: row.agent_id,
        agentConfig: row.agent_config_json as AgentConfig,
        conversationId: row.conversation_id ?? null,
      };
    },

    async terminate(sessionId) {
      // Idempotent: UPDATE with no row matched is a no-op, same as the
      // in-memory plugin's behavior.
      await db
        .updateTable('session_postgres_v1_sessions')
        .set({ terminated: true })
        .where('session_id', '=', sessionId)
        .execute();
    },

    async listForAgent(agentId) {
      requireAgentId(agentId, 'listForAgent');
      // v2 is the side that knows the agent; LEFT JOIN so a v2 row whose v1
      // row is missing still shows up (as terminated — nothing to tear down).
      const rows = await db
        .selectFrom('session_postgres_v2_session_agent as a')
        .leftJoin('session_postgres_v1_sessions as s', 's.session_id', 'a.session_id')
        .select(['a.session_id', 's.terminated'])
        .where('a.agent_id', '=', agentId)
        .orderBy('a.created_at')
        .execute();
      return rows.map((r) => ({
        sessionId: r.session_id,
        terminated: r.terminated ?? true,
      }));
    },

    async deleteForAgent(agentId) {
      requireAgentId(agentId, 'deleteForAgent');
      return db.transaction().execute(async (trx) => {
        // Delete the v2 rows FIRST and take the session ids from what that
        // statement actually removed. A session created for this agent between
        // an earlier list and this delete is then either fully in (its v1 row
        // is inserted in the same transaction as its v2 row, so it is visible
        // whenever the v2 row is) or fully out — never a v1 row stranded
        // without an owner, which would still resolve its token as an
        // ownerless session.
        const removed = await trx
          .deleteFrom('session_postgres_v2_session_agent')
          .where('agent_id', '=', agentId)
          .returning('session_id')
          .execute();
        const sessionIds = removed.map((r) => r.session_id);
        if (sessionIds.length === 0) return { sessions: 0, inboxEntries: 0 };
        const inboxEntries = await deleteInboxEntries(trx, sessionIds);
        const res = await trx
          .deleteFrom('session_postgres_v1_sessions')
          .where(sql<boolean>`session_id = ANY(${sessionIds})`)
          .executeTakeFirst();
        return { sessions: Number(res.numDeletedRows), inboxEntries };
      });
    },

    async emptyStartTexts(stopped = () => false) {
      let changed = 0;
      while (!stopped()) {
        // SKIP LOCKED: an agent being deleted takes its rows with it, and the
        // two must not end up waiting for each other.
        const { numAffectedRows } = await sql`
          WITH old AS (
            SELECT session_id FROM session_postgres_v2_session_agent
             WHERE created_at < NOW() - INTERVAL '7 days'
               AND (agent_config_json ->> 'systemPromptAugment' <> ''
                 OR agent_config_json ->> 'systemPromptBootstrapAugment' <> '')
             LIMIT ${START_TEXT_BATCH}
               FOR UPDATE SKIP LOCKED
          )
          UPDATE session_postgres_v2_session_agent AS a
             SET agent_config_json =
                   (a.agent_config_json - 'systemPromptBootstrapAugment') || '{"systemPromptAugment": ""}'
            FROM old
           WHERE a.session_id = old.session_id
        `.execute(db);
        const batch = Number(numAffectedRows ?? 0);
        changed += batch;
        if (batch < START_TEXT_BATCH) break;
      }
      return changed;
    },
  };
}
