import { sql, type Kysely } from 'kysely';

/**
 * Per-plugin migration. Each postgres-backed AX plugin owns its own
 * tables under a unique prefix — `session_postgres_v1_` for this one.
 *
 * The `v1` in the prefix is the schema version. When the shape needs to
 * change incompatibly, we add a `v2` table and a forward-only migration —
 * we do NOT mutate v1 in place, because old code may still be reading it
 * during a rolling deploy.
 *
 * Schema decision (Week 7-9 / Week 9.5 handoff):
 * The v1 schema is intentionally session-resolution-only — token plus
 * the workspace-root metadata needed to dispatch messages. The
 * `user_id` / `agent_id` columns that Week 9.5's auth slice will need
 * are NOT pre-emptively added (not even nullable). 9.5 owns its own
 * forward-only migration; designing v1 additively means 9.5 lands
 * cleanly without renaming/relaxing v1 columns.
 *
 * No foreign keys between sessions and inbox. The inbox table COULD
 * reference sessions.session_id, but we deliberately don't — the
 * per-plugin-tables rule says no FKs, and keeping the inbox FK-less
 * means it can be split into its own plugin later without a schema
 * migration. (See architecture doc Section 6.)
 */
// The migration is schema-agnostic — it issues raw DDL via sql``.execute,
// which only needs the executor, not the type-level table map.
export async function runSessionMigration<DB>(db: Kysely<DB>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS session_postgres_v1_sessions (
      session_id TEXT PRIMARY KEY,
      token TEXT UNIQUE NOT NULL,
      workspace_root TEXT NOT NULL,
      terminated BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `.execute(db);

  // NB: no FK to session_postgres_v1_sessions on session_id. Defensive —
  // keeps the inbox split-able into its own plugin later. (architecture
  // doc Section 6 + Invariant 4.)
  await sql`
    CREATE TABLE IF NOT EXISTS session_postgres_v1_inbox (
      id BIGSERIAL PRIMARY KEY,
      session_id TEXT NOT NULL,
      cursor BIGINT NOT NULL,
      type TEXT NOT NULL,
      payload JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (session_id, cursor)
    )
  `.execute(db);

  // Index for the hot-path "next entry at cursor" lookup. Composite on
  // (session_id, cursor) is already unique, so the unique constraint
  // serves the same lookup — no extra index needed.

  // ----- v2 schema (Week 9.5) -----
  //
  // Side-table that pairs a v1 session_id with the {user_id, agent_id,
  // agent_config_json} that minted it. We do NOT add columns to v1 —
  // forward-only schema evolution lets a rolling deploy run old code
  // (which doesn't know about user/agent) alongside new code, and keeps
  // I10 (session ↔ agent immutability) crisp: who a session belongs to is
  // written once and never changes. One thing in the row does: after 7 days
  // the text the session was started with is emptied (`emptyStartTexts` in
  // store.ts), because it holds the agent's memory, and what a person has
  // forgotten must not live on here. Existing v1 sessions that pre-date 9.5
  // simply have no v2 row — `resolveToken` returns nulls for those, and
  // the orchestrator decides what to do.
  //
  // `agent_config_json` is the FROZEN snapshot of the resolving agent's
  // config at session-creation time. The runner reads it via
  // `session:get-config`. Frozen-at-creation is the correct semantics
  // (matches I10 — switching agents = new session, not mutate). Live
  // edits to the agent row (admin PATCH) DO NOT affect in-flight sessions.
  // The shape is opaque at the SQL layer — see SessionAgentConfigRow.
  await sql`
    CREATE TABLE IF NOT EXISTS session_postgres_v2_session_agent (
      session_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      agent_config_json JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `.execute(db);

  // Indexes for the read patterns we need before Week 12 — `user_id` for
  // "list this user's sessions" admin views, `agent_id` for "what's running
  // against agent X right now" debugging. Both are bounded-cardinality and
  // queried more often than session_id-by-itself.
  await sql`
    CREATE INDEX IF NOT EXISTS session_postgres_v2_session_agent_user_id_idx
      ON session_postgres_v2_session_agent (user_id)
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS session_postgres_v2_session_agent_agent_id_idx
      ON session_postgres_v2_session_agent (agent_id)
  `.execute(db);

  // ----- Week 10–12 Task 15: conversation_id on the v2 row ----------------
  //
  // Forward-only additive ALTER. The orchestrator (Task 16) populates this
  // when minting a session for an existing conversation; the runner reads
  // it back via `session:get-config` and uses it as the workspace /
  // runner-session lookup key (Phase E — replay-from-history is gone, the
  // runner relies on SDK `resume(sessionId)` against its native on-disk
  // transcript instead). Existing v2 rows pre-Task-15 simply have a NULL
  // — the runner treats null as "no prior conversation to rehydrate".
  //
  // Why a column on v2 instead of bumping to v3? The session ↔ agent
  // immutability contract (I10) says who a session belongs to is written once;
  // conversationId joins the same write. There's no UPDATE path that
  // changes it, so adding a nullable column doesn't violate I10 — it
  // widens the insert without changing the immutability promise.
  await sql`
    ALTER TABLE session_postgres_v2_session_agent
      ADD COLUMN IF NOT EXISTS conversation_id TEXT
  `.execute(db);

  // ----- TASK-181: source on the v2 row ----------------------------------
  //
  // Forward-only additive ALTER (same shape as conversation_id above). The
  // orchestrator populates this from `ctx.source` when minting a session: a
  // scheduled @ax/routines fire stamps `'routine'`, an interactive user turn
  // leaves it NULL. `resolveToken` reads it back so the IPC server can stamp
  // it onto the happy-path runner-completed `chat:end` ctx. (@ax/memory-strata's
  // routine-fire guard read it there; Strata was deleted in TASK-608. @ax/memory
  // now reads it to store a routine turn's rows with no conversation —
  // TASK-616.) Existing rows are NULL → treated as user.
  //
  // INSERT-once with the owner's ids (no UPDATE path), so a
  // nullable column doesn't dent I10 (session ↔ agent immutability). Stored as
  // plain TEXT and constrained in code (the store only ever writes the two
  // host-derived literals) — no CHECK constraint so a forward deploy can't
  // wedge on a legacy value.
  await sql`
    ALTER TABLE session_postgres_v2_session_agent
      ADD COLUMN IF NOT EXISTS source TEXT
  `.execute(db);

  // ----- TASK-1091: audience on the v2 row --------------------------------
  //
  // Same shape and reasoning as `source` above. The orchestrator populates it
  // from `ctx.audience` ('private' | 'shared'); `resolveToken` reads it back so
  // the IPC listeners can stamp it onto every runner-rebuilt ctx, where memory
  // reads it to decide what the session may recall. Existing rows are NULL →
  // treated as private. TASK-1091 also widened the values `source` may hold to
  // include 'external'; that needed no DDL because the column is plain TEXT.
  //
  // No CHECK constraint, like `source`: the store only writes host-derived
  // literals, and the read side normalizes anything else to the least
  // privileged value ('shared'), so a value from an older or newer build can
  // neither wedge a deploy nor widen what a session can read.
  await sql`
    ALTER TABLE session_postgres_v2_session_agent
      ADD COLUMN IF NOT EXISTS audience TEXT
  `.execute(db);
}

export interface SessionRow {
  session_id: string;
  token: string;
  workspace_root: string;
  terminated: boolean;
  created_at: Date;
}

export interface InboxRow {
  id: string; // BIGSERIAL — pg returns BIGINT as string by default
  session_id: string;
  cursor: string; // BIGINT — string for safety; we coerce in code
  type: 'user-message' | 'cancel' | 'interrupt' | 'decision-resolved' | 'host-note';
  payload: unknown; // JSONB — null for cancel/interrupt, AgentMessage for user-message
  created_at: Date;
}

/**
 * v2 side-table pairing a session with its {user_id, agent_id} owners and
 * the FROZEN agent config snapshot. One insert per session_id (the PK
 * enforces it); there is intentionally no `updated_at` — Invariant I10
 * (session ↔ agent immutability) is the contract and we want a missing
 * UPDATE-time column to make the contract obvious to anyone reading.
 *
 * The one update empties the text the session was started with, after 7 days:
 * it holds the agent's memory, and what a person has forgotten must not live
 * on here (`emptyStartTexts` in store.ts).
 *
 * `agent_config_json` is stored as JSONB but is opaque at the SQL layer.
 * Shape lives in TypeScript (`SessionAgentConfig` in store.ts) — kept off
 * the migration to keep the migration file shape-agnostic.
 */
export interface SessionAgentRow {
  session_id: string;
  user_id: string;
  agent_id: string;
  agent_config_json: unknown;
  /**
   * Optional conversation binding (Week 10–12 Task 15). Null for
   * non-conversation sessions (canary, admin, pre-Task-15 records).
   */
  conversation_id: string | null;
  /**
   * TASK-181: host-derived session origin — `'routine'` for a scheduled
   * @ax/routines fire, `'external'` (TASK-1091) when a person with no access
   * to the agent is present, NULL for an interactive user turn (and for every
   * pre-TASK-181 row). Stored as plain TEXT; the store only ever writes the
   * host-derived literals and narrows on read (`normalizeSource`).
   */
  source: string | null;
  /**
   * TASK-1091: host-derived audience — `'private'` or `'shared'`, NULL when
   * the session was opened without one (and for every pre-TASK-1091 row).
   * Plain TEXT, narrowed on read (`normalizeAudience`).
   */
  audience: string | null;
  created_at: Date;
}

export interface SessionDatabase {
  session_postgres_v1_sessions: SessionRow;
  session_postgres_v1_inbox: InboxRow;
  session_postgres_v2_session_agent: SessionAgentRow;
}
