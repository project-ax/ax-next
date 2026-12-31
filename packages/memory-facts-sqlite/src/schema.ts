import BetterSqlite3 from 'better-sqlite3';
import type { Database as BetterSqliteDb } from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import type { FactKind } from '@ax/memory-facts-contract';

export const TABLE = 'memory_facts_v1';

/** FTS5 shadow table over `about`/`relation`/`value` — see the block below `migrateAddColumns`. */
export const FTS_TABLE = 'memory_facts_v1_fts';

/** `vec0` shadow table over the dense embedding — see the block below `migrateAddColumns`. */
export const VEC_TABLE = 'memory_facts_v1_vec';

/**
 * Key/value facts ABOUT the store (TASK-523). `cleaned` ({@link CLEANED_KEY}),
 * and `model`: the embedding RECIPE fingerprint every vector in
 * {@link VEC_TABLE} was produced under — model plus how it was asked
 * (`plugin.ts`'s `embeddingFingerprint`, generation-suffixed since
 * TASK-590) — see {@link reconcileEmbeddingFingerprint}.
 */
export const EMBEDDING_META_TABLE = 'memory_facts_v1_embedding_meta';

const FINGERPRINT_KEY = 'model';

/**
 * The row that says this file holds no leftover copy of anything deleted — see
 * {@link rewriteFile}. An erase, a clear or an agent's purge takes it away
 * until the file has been rewritten. It lives in the key/value table
 * above rather than in `PRAGMA user_version`, because the CLI shares one file
 * between several plugins and that number belongs to none of them.
 */
const CLEANED_KEY = 'cleaned';

/**
 * Dimensionality of the stored embedding (bge-small, matching `dem-memory` and
 * the `vec0` table of `memory-strata-index-sqlite`, deleted in TASK-608). `vectorToBlob` enforces
 * this at the boundary so a mismatched embedder fails loudly at the write
 * site rather than corrupting `vec0`'s fixed-width column silently.
 */
export const EMBEDDING_DIMENSIONS = 384;

/**
 * Ported verbatim from `dem-memory/src/db/memory-repository.ts`. `vec0`
 * stores embeddings as raw `Float32Array` bytes, not JSON — `sqlite-vec`
 * reads the blob directly as a packed float vector, so the byte length IS the
 * dimension count as far as the extension is concerned. The explicit length
 * check exists because a silently-truncated or padded blob would still
 * "work" (no error from `sqlite-vec`) while comparing distances over the
 * wrong dimensionality.
 */
export function vectorToBlob(vector: readonly number[]): Buffer {
  if (vector.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Embedding dimension mismatch: expected ${EMBEDDING_DIMENSIONS}, got ${vector.length}`,
    );
  }
  return Buffer.from(new Float32Array(vector).buffer);
}

/** Sentinel `valid_end` value meaning "still active" — never actually the year 9999. */
export const INFINITY_SENTINEL = '9999-12-31T23:59:59.999Z';

/**
 * "Somebody took this back": closed, with no row that replaced it. One spelling
 * for the partial index and the `retracted` scan, because SQLite only uses a
 * partial index when the query repeats its predicate.
 */
export const RETRACTED_PREDICATE = `closed_by IS NULL AND valid_end <> '${INFINITY_SENTINEL}'`;

export interface FactRow {
  id: string;
  agent_key: string;
  about: string;
  relation: string;
  value: string;
  slot: string | null;
  provenance: 'extracted' | 'agent' | 'human';
  owner_user_id: string | null;
  conversation_id: string | null;
  source_turn_id: string | null;
  source_role: 'user' | 'assistant' | null;
  /**
   * Who could see the turn this row was learned in (TASK-1091), as stamped by
   * the producer: `'private'` or `'shared'`, validated at `record`. NULL on
   * every row stored without a stamp, including every row that predates the
   * column — and NULL never matches a shared recall, because the predicate is
   * a strict `audience = 'shared'`. No CHECK constraint, matching the other
   * enum-ish provenance columns, so a forward deploy cannot wedge on it.
   */
  audience: 'private' | 'shared' | null;
  kind: FactKind | null;
  valid_start: string;
  valid_end: string;
  transaction_time: string;
  closed_by: string | null;
  /**
   * `1` when an explicit `memory:facts:supersede` with `neverTrue` closed
   * this row — a person said it was never right, not that it stopped being
   * right. NULL on every other row, including a plain retraction; nothing
   * ever writes `0`, so "not never-true" has one spelling. Written only by
   * the same UPDATE that closes the row (`supersedeIds`), never by the
   * re-settle, and read back as `FactRecord.neverTrue`.
   */
  never_true: number | null;
  /**
   * The `batchKey` of the `memory:facts:record` call that wrote this row, or
   * NULL when the caller passed none. Every row of one batch carries the same
   * value; dedup is `(agent_key, batch_key)`, never `batch_key` alone.
   */
  batch_key: string | null;
  /**
   * 0-based position of this row WITHIN its batch.
   *
   * It exists because `transaction_time` cannot order a batch: `record`
   * computes `now` once per call, so every row of a batch shares one value to
   * the millisecond. Nor can `id` — it is a random UUID. Nor is `rowid` safe:
   * SQLite explicitly reserves the right to renumber it during `VACUUM` on a
   * table (like this one) whose primary key is not an INTEGER. A stored
   * counter is the only tiebreak that survives all three.
   *
   * Set on every row, batched or not, so the column has one meaning.
   */
  batch_seq: number | null;
}

// ---------------------------------------------------------------------------
// Close-on-exit safety net — copied verbatim (pattern and rationale) from
// `@ax/memory-strata-index-sqlite`'s `schema.ts` (deleted in TASK-608).
//
// better-sqlite3's `Database` destructor calls `RemoveEnvironmentCleanupHook`.
// If a Database is still OPEN when the Node environment tears down, that hook
// removal runs with a null env and aborts the process (SIGABRT, no exception).
// Under vitest's forks pool that surfaces as `Worker exited unexpectedly`,
// blaming whichever test file the dying worker happened to hold.
//
// `shutdown()` (closing the driver) remains the real contract; this is the
// net under every caller that exits without one.
//
// STRONG references, deliberately: keeping a handle reachable stops GC from
// finalizing it on V8's own schedule, which is what triggers the abort if it
// lands mid-teardown. The only thing that closes a tracked driver is this
// sweep, on `exit`, while the environment is still alive.
// ---------------------------------------------------------------------------

const openDrivers = new Set<BetterSqliteDb>();
let exitHookInstalled = false;

/** Exported for a regression test, mirroring the sibling package's pattern. */
export function closeTrackedDatabasesForExit(): void {
  for (const driver of openDrivers) {
    try {
      if (driver.open) driver.close();
    } catch {
      // The process is on its way out; nothing left to corrupt or report.
    }
  }
  openDrivers.clear();
}

function trackDriver(driver: BetterSqliteDb): void {
  openDrivers.add(driver);
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', closeTrackedDatabasesForExit);
}

export interface OpenDatabaseResult {
  driver: BetterSqliteDb;
  /**
   * Whether the `sqlite-vec` extension loaded successfully on THIS platform,
   * for THIS open. `false` means the dense channel has no `VEC_TABLE` to read
   * or write — a later task (T3/T4) raises the `'semantic'` degraded flag
   * from this, rather than `recall` re-deriving it by, say, probing for the
   * table's existence on every call.
   *
   * The load can fail for reasons entirely outside our control: no prebuilt
   * binary for this OS/arch (`sqlite-vec`'s optional platform packages cover
   * five targets, not every target), a sandboxed runtime that disallows
   * `loadExtension` outright, or a corrupted/partial install. None of those
   * are bugs in this plugin, so none of them may throw out of `openDatabase` —
   * see the guarded `try`/`catch` below.
   */
  vectorExtensionLoaded: boolean;
  /**
   * Set when {@link cleanOldDeletes} could not finish: a short code, never any
   * of the file's text. The store works; the next open tries again.
   */
  cleanupFailed?: string;
}

/**
 * Empty the write-ahead log, which still holds pages as they were before a
 * delete. `false` when another connection's use of the log prevented it.
 */
function truncateWriteAheadLog(driver: BetterSqliteDb): boolean {
  const [result] = driver.pragma('wal_checkpoint(TRUNCATE)') as Array<{ busy: number }>;
  return result?.busy === 0;
}

/** Run `run` waiting at most `ms` for another connection, then wait as long as before. */
function withBusyTimeout<T>(driver: BetterSqliteDb, ms: number, run: () => T): T {
  const before = driver.pragma('busy_timeout', { simple: true }) as number;
  driver.pragma(`busy_timeout = ${ms}`);
  try {
    return run();
  } finally {
    driver.pragma(`busy_timeout = ${before}`);
  }
}

/** How long a step that is only tidying up may hold the host, which it blocks. */
const SHORT_BUSY_TIMEOUT_MS = 100;

function markCleaned(driver: BetterSqliteDb): void {
  driver
    .prepare(`INSERT OR REPLACE INTO ${EMBEDDING_META_TABLE} (key, value) VALUES (?, '1')`)
    .run(CLEANED_KEY);
}

/** Say the file owes a {@link rewriteFile}. Call it in the transaction that deletes. */
export function unmarkCleaned(driver: BetterSqliteDb): void {
  driver.prepare(`DELETE FROM ${EMBEDDING_META_TABLE} WHERE key = ?`).run(CLEANED_KEY);
}

/**
 * Write the file afresh, so that nothing deleted is left anywhere in it, then
 * mark it. `secure_delete` alone is not enough: it overwrites the copy of a row
 * being deleted, not the copies SQLite left behind when it moved that row
 * between pages.
 *
 * `rebuild` writes the search index from the rows that exist, `VACUUM` writes
 * the file without its free space, and the log is emptied last. Only when all
 * three worked is the file marked. Never throws: the return value is a short
 * code, never any of the file's text.
 *
 * `rebuild` is here even though an erase's own index deletes need none. There
 * is one mark, and a file that still owes its first clean-up does need it; an
 * erase must not mark such a file without it.
 *
 * `VACUUM` may renumber the rowids of a table with no `INTEGER PRIMARY KEY`,
 * and one of `vec0`'s shadow tables is such a table. The bundled SQLite keeps
 * them; `erase.test.ts` holds it to that.
 */
export function rewriteFile(driver: BetterSqliteDb, busyTimeoutMs?: number): string | undefined {
  const rewrite = (): string | undefined => {
    try {
      driver.exec(`INSERT INTO ${FTS_TABLE}(${FTS_TABLE}) VALUES('rebuild')`);
      driver.exec('VACUUM');
      if (!truncateWriteAheadLog(driver)) return 'busy';
      markCleaned(driver);
      return undefined;
    } catch (err) {
      // A rewrite that ran out of disk can leave a log as big as the file.
      try {
        withBusyTimeout(driver, SHORT_BUSY_TIMEOUT_MS, () => truncateWriteAheadLog(driver));
      } catch {
        // Nothing more to try; the failure below is the one to report.
      }
      const { code, name } = err as { code?: string; name: string };
      return code ?? name;
    }
  };
  return busyTimeoutMs === undefined ? rewrite() : withBusyTimeout(driver, busyTimeoutMs, rewrite);
}

/**
 * {@link rewriteFile} for a file that isn't marked: once for what was deleted
 * before this version overwrote its deletes, and again after a delete whose own
 * rewrite didn't finish. A file that never held facts is just marked.
 */
function cleanOldDeletes(driver: BetterSqliteDb, hadFacts: boolean): string | undefined {
  try {
    const done = driver
      .prepare(`SELECT 1 FROM ${EMBEDDING_META_TABLE} WHERE key = ?`)
      .get(CLEANED_KEY);
    if (done !== undefined) return undefined;
    if (hadFacts) return rewriteFile(driver);
    markCleaned(driver);
    return undefined;
  } catch (err) {
    const { code, name } = err as { code?: string; name: string };
    return code ?? name;
  }
}

export function openDatabase(databasePath: string): OpenDatabaseResult {
  // `allowExtension` is required for `sqliteVec.load` below to be permitted
  // at all — better-sqlite3 rejects `loadExtension` calls without it. Not yet
  // reflected in `@types/better-sqlite3` (7.6.13), hence the cast.
  const driver = new BetterSqlite3(databasePath, {
    allowExtension: true,
  } as ConstructorParameters<typeof BetterSqlite3>[1]);
  trackDriver(driver);
  driver.pragma('journal_mode = WAL');
  // Overwrite deleted content with zeros. Without it a DELETE only marks the
  // space free, and an erased memory stays readable in the file.
  driver.pragma('secure_delete = ON');

  // Guarded, deliberately: a load failure here must degrade the dense
  // channel to unavailable, never fail the whole store. See
  // `OpenDatabaseResult.vectorExtensionLoaded`'s docblock for why this can
  // fail on a platform we don't control.
  let vectorExtensionLoaded = true;
  try {
    sqliteVec.load(driver);
  } catch {
    vectorExtensionLoaded = false;
  }

  // Asked before the table is created: a file that never had it has nothing
  // of ours to clean.
  const hadFacts =
    driver.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(TABLE) !==
    undefined;

  // Fully static SQL — no user input, no injection risk.
  driver.exec(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      id TEXT PRIMARY KEY,
      agent_key TEXT NOT NULL,
      about TEXT NOT NULL,
      relation TEXT NOT NULL,
      value TEXT NOT NULL,
      slot TEXT,
      provenance TEXT NOT NULL CHECK(provenance IN ('extracted','agent','human')),
      owner_user_id TEXT,
      conversation_id TEXT,
      source_turn_id TEXT,
      source_role TEXT,
      audience TEXT,
      kind TEXT,
      valid_start TEXT NOT NULL,
      valid_end TEXT NOT NULL DEFAULT '${INFINITY_SENTINEL}',
      transaction_time TEXT NOT NULL,
      closed_by TEXT,
      batch_key TEXT,
      batch_seq INTEGER,
      never_true INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_facts_slot ON ${TABLE}(agent_key, about, slot, valid_end);
  `);

  // `CREATE TABLE IF NOT EXISTS` is a no-op against a db TASK-421 already
  // created, so that db would keep the 13-column shape forever and every
  // `batch_key` read would fail with "no such column". The additive migration
  // below is what actually moves an existing store forward. It has to run
  // BEFORE idx_facts_batch, which indexes the column it adds. It also creates
  // the FTS5/vec0 shadow tables (TASK-434) — see its docblock for why that
  // lives here rather than in a second migration helper.
  migrateAddColumns(driver, vectorExtensionLoaded);

  driver.exec(
    `CREATE INDEX IF NOT EXISTS idx_facts_batch ON ${TABLE}(agent_key, batch_key);`,
  );

  // `(agent_key, slot)` — the pending probe. `memory:facts:recall` asks "does
  // this tenant hold any `slot = 'pending'` row?" on EVERY read to build its
  // `degraded` flag, and idx_facts_slot cannot serve that: `about` sits
  // between `agent_key` and `slot` in its key, so the question would degrade
  // to a full scan of the tenant on the hot read path.
  driver.exec(`CREATE INDEX IF NOT EXISTS idx_facts_pending ON ${TABLE}(agent_key, slot);`);

  // `(agent_key, valid_end, transaction_time DESC, valid_start DESC)` — the
  // temporal channel (TASK-434). That channel ADMITS candidates rather than
  // ranking ones another channel found, so it runs on every `query` recall and
  // always sorts the tenant's rows by a key no other index carries: none of the
  // three above mentions `transaction_time`, so without this the hot read path
  // is a scan of the tenant plus a sort. The DESC markers match the query's own
  // direction, which is what lets SQLite walk the index instead of sorting.
  // `valid_end` sits second because the channel's common case is the
  // `activeOnly` equality on the sentinel. `id DESC` is in the key rather than
  // left to a sort: measured with EXPLAIN QUERY PLAN, omitting it still SEARCHes
  // this index but adds `USE TEMP B-TREE FOR LAST TERM OF ORDER BY`, because a
  // TEXT primary key is not the rowid the index carries implicitly.
  driver.exec(
    `CREATE INDEX IF NOT EXISTS idx_facts_temporal
       ON ${TABLE}(agent_key, valid_end, transaction_time DESC, valid_start DESC, id DESC);`,
  );

  // `memory:facts:scan({ retracted: true })`, which the daily erase sweep asks
  // for every agent. Partial, so it holds only the rows taken back.
  driver.exec(
    `CREATE INDEX IF NOT EXISTS idx_facts_retracted
       ON ${TABLE}(agent_key, id) WHERE ${RETRACTED_PREDICATE};`,
  );

  const cleanupFailed = cleanOldDeletes(driver, hadFacts);
  return {
    driver,
    vectorExtensionLoaded,
    ...(cleanupFailed !== undefined ? { cleanupFailed } : {}),
  };
}

/**
 * Add any column this version needs that an older db does not have, and
 * create the derived-index shadow tables (FTS5, `vec0`) a pre-TASK-434 db
 * won't have either.
 *
 * Idempotent by construction: `PRAGMA table_info` is read first and a column
 * already present is skipped, so a second `openDatabase` on the same file is a
 * no-op rather than a "duplicate column name" throw. (SQLite has no
 * `ADD COLUMN IF NOT EXISTS`, which is why the pragma is needed at all.)
 *
 * Every identifier here is a module constant — `TABLE` and the literal column
 * names — so the SQL stays fully static even though it is template-built. No
 * caller value reaches it.
 *
 * The FTS5/vec0 tables are deliberately migrated in THIS function rather than
 * a second helper: they are, structurally, the same problem — "a db opened by
 * an older version of this file is missing something the current version
 * needs" — and `CREATE VIRTUAL TABLE IF NOT EXISTS` is its own idempotence
 * guard, so no `PRAGMA table_info`-style presence check is needed for them.
 * (Virtual tables have no `ALTER TABLE ADD COLUMN` story at all — if a future
 * change needs new columns on either shadow table, that IS a second
 * migration, e.g. the versioned-table approach the now-deleted
 * `memory-strata-index-sqlite` used, not an extension of this one.)
 */
function migrateAddColumns(driver: BetterSqliteDb, vectorExtensionLoaded: boolean): void {
  const present = new Set(
    (driver.pragma(`table_info(${TABLE})`) as Array<{ name: string }>).map((c) => c.name),
  );
  // Nullable and with no default, so the ALTER is instant and needs no
  // backfill: an older row genuinely has no batch, and NULL says exactly that.
  // A NULL `batch_key` never matches a dedup lookup, because every lookup
  // binds a non-empty string.
  if (!present.has('batch_key')) {
    driver.exec(`ALTER TABLE ${TABLE} ADD COLUMN batch_key TEXT`);
  }
  if (!present.has('batch_seq')) {
    driver.exec(`ALTER TABLE ${TABLE} ADD COLUMN batch_seq INTEGER`);
  }
  if (!present.has('kind')) {
    driver.exec(`ALTER TABLE ${TABLE} ADD COLUMN kind TEXT`);
  }
  // Provenance column (sourceTurnId) — same additive story as `kind`: nullable,
  // no default, no backfill. An older row genuinely has no source turn.
  if (!present.has('source_turn_id')) {
    driver.exec(`ALTER TABLE ${TABLE} ADD COLUMN source_turn_id TEXT`);
  }
  // TASK-648 — same additive story: an older row's speaker is simply unknown.
  if (!present.has('source_role')) {
    driver.exec(`ALTER TABLE ${TABLE} ADD COLUMN source_role TEXT`);
  }
  // TASK-1091 — the audience stamp. Same additive story, and here the NULL is
  // load-bearing rather than merely honest: an older row was never stamped
  // shared, and a shared recall's strict `audience = ?` never matches NULL.
  // The FTS5/vec0 shadow tables are untouched: every channel reaches this
  // column through the base table, never through a copy of it.
  if (!present.has('audience')) {
    driver.exec(`ALTER TABLE ${TABLE} ADD COLUMN audience TEXT`);
  }
  // TASK-624. Nullable, no default, no backfill: every row that predates the
  // column was closed (if at all) by a rule or a plain retraction, and NULL
  // says exactly "not never-true".
  if (!present.has('never_true')) {
    driver.exec(`ALTER TABLE ${TABLE} ADD COLUMN never_true INTEGER`);
  }

  // Sparse channel (TASK-434). `porter unicode61` matches both `dem-memory`
  // and the (TASK-608-deleted) `@ax/memory-strata-index-sqlite` — same
  // stemming/tokenizing behaviour for the same class of query. `id UNINDEXED`: it is an exact-match join key
  // back to `TABLE`, never itself full-text-searched. Built into
  // better-sqlite3 (FTS5 ships compiled in), so unlike `vec0` this needs no
  // extension load and no availability guard.
  driver.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS ${FTS_TABLE} USING fts5(
      id UNINDEXED,
      about,
      relation,
      value,
      tokenize = 'porter unicode61'
    );
  `);
  // The same for the search index, which has its own copy of every word: a
  // plain FTS5 delete only adds a "this is gone" marker and leaves the word.
  // Stored in the index's own config, and written only when it isn't there yet:
  // an open should not need the write lock for something already done.
  const secureDelete = driver
    .prepare(`SELECT 1 FROM ${FTS_TABLE}_config WHERE k = 'secure-delete' AND v = 1`)
    .get();
  if (secureDelete === undefined) {
    driver.exec(`INSERT INTO ${FTS_TABLE}(${FTS_TABLE}, rank) VALUES('secure-delete', 1);`);
  }

  // Dense channel (TASK-434). Only created when the extension actually
  // loaded — `vec0` is a virtual-table module `sqlite-vec` registers, so
  // issuing this DDL without it would throw "no such module: vec0" and take
  // `openDatabase` down with it, defeating the whole point of the guard
  // above. A db opened once WITHOUT the extension and later WITH it will
  // simply pick up `VEC_TABLE` on that later open — still additive, just
  // gated on a runtime capability instead of a schema version.
  if (vectorExtensionLoaded) {
    driver.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS ${VEC_TABLE} USING vec0(
        id TEXT PRIMARY KEY,
        embedding float[${EMBEDDING_DIMENSIONS}]
      );
    `);
  }

  // Embedding-model fingerprint (TASK-523). A plain table, so unlike `vec0`
  // it is created unconditionally — it costs nothing on a host without the
  // extension, and it means "the table exists" never depends on which
  // machine happened to open the file first. Additive: a pre-TASK-523 db
  // simply gains it, empty, and `reconcileEmbeddingFingerprint` treats "no
  // row" as "unknown model".
  driver.exec(`
    CREATE TABLE IF NOT EXISTS ${EMBEDDING_META_TABLE} (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
}

/**
 * Make {@link VEC_TABLE} hold vectors from exactly ONE embedding RECIPE: the
 * model this deployment is configured to ask for, asked for the same way
 * every time (TASK-523 decision 4; the "asked for" half added by TASK-590's
 * generation suffix — see `plugin.ts`'s `EMBEDDING_RECIPE_GENERATION`).
 *
 * Vectors from two recipes are not comparable — different geometry, same
 * dimensionality — and nothing errors when they are compared: `vec0` returns
 * real distances and the dense channel returns confident nonsense. So when
 * the stored fingerprint differs from `fingerprint`, every vector is deleted
 * and the new fingerprint recorded, in ONE transaction: a crash between the
 * two would either leave old vectors under a new name (the bug) or a wiped
 * table under the old name (harmless — the next open wipes it again).
 *
 * "No fingerprint stored" counts as different when vectors exist: that is a
 * pre-TASK-523 store whose vectors came from a model nobody recorded (Vertex
 * `text-embedding-005`, before OpenRouter). Even when the configured model
 * might be the one that wrote them, the store cannot know that, and guessing
 * is exactly how two spaces end up side by side. An EMPTY vec table with no
 * fingerprint just records it — there is nothing to be wrong about. The same
 * "cannot know, so wipe" logic is what makes a bumped generation safe: a
 * pre-TASK-590 store recorded the bare model id, which mismatches the new
 * `<model>#<generation>` even when the model itself never changed.
 *
 * Only callable with the extension loaded on this connection (deleting from
 * `vec0` needs the module) — the caller's job to check; see `plugin.ts`.
 * Wiped vectors come back through the detached backfill in `plugin.ts`, started
 * by the next record or `query` recall whose embed succeeds (TASK-598).
 */
export function reconcileEmbeddingFingerprint(
  driver: BetterSqliteDb,
  fingerprint: string,
): { wiped: boolean } {
  const reconcile = driver.transaction((): { wiped: boolean } => {
    const stored = (
      driver
        .prepare(`SELECT value FROM ${EMBEDDING_META_TABLE} WHERE key = ?`)
        .get(FINGERPRINT_KEY) as { value: string } | undefined
    )?.value;
    if (stored === fingerprint) return { wiped: false };

    let wiped = false;
    const hasVectors = driver.prepare(`SELECT 1 FROM ${VEC_TABLE} LIMIT 1`).get() !== undefined;
    if (hasVectors) {
      driver.prepare(`DELETE FROM ${VEC_TABLE}`).run();
      wiped = true;
    }
    driver
      .prepare(
        `INSERT INTO ${EMBEDDING_META_TABLE} (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(FINGERPRINT_KEY, fingerprint);
    return { wiped };
  });
  return reconcile();
}

export interface FtsIndexInput {
  id: string;
  about: string;
  relation: string;
  value: string;
}

export interface IndexFactRowOptions {
  /**
   * The fact's dense embedding, when one could be produced. Absent means "no
   * embedder was available for this write" — an ordinary state, not an error;
   * the next successful `memory:facts:record` (or `memory:facts:reindex`)
   * backfills the vector later.
   */
  vector?: readonly number[];
  /**
   * Whether THIS connection can use {@link VEC_TABLE} — `openDatabase`'s
   * {@link OpenDatabaseResult.vectorExtensionLoaded}, threaded through by the
   * caller rather than re-derived here.
   *
   * It has to be the CONNECTION's answer and not "does the table exist": a db
   * created on a machine with the prebuilt binary and reopened on one without
   * it still has a `VEC_TABLE` row in `sqlite_master`, and every statement
   * touching it throws `no such module: vec0`. Asking `sqlite_master` would
   * say yes and then fail.
   */
  vectorExtensionLoaded: boolean;
}

export interface IndexFactRowResult {
  /**
   * Whether the dense vector actually landed in {@link VEC_TABLE}. `false`
   * when no vector was supplied or the extension is unavailable — the caller
   * turns that into §4.4's `'semantic'` signal instead of guessing.
   */
  vectorStored: boolean;
}

/**
 * Populate (or refresh) the derived-index rows for one fact — the FTS5 row
 * always, the `vec0` row when a vector is supplied and the extension is
 * available. `record` calls this inside its existing write transaction;
 * `reindex` calls it in a backfill loop.
 *
 * IDEMPOTENT PER ID, by delete-then-insert. FTS5 has no primary key and no
 * upsert, so an unconditional INSERT would give a re-indexed fact two rows —
 * and `reindex`'s backfill re-indexes by design. The sparse channel would then
 * return that id twice and `reciprocalRankFusion` would sum `1/(k+rank+1)`
 * twice for one row, quietly promoting whichever facts happened to be indexed
 * more often. ("Append-only" in the T2 design note was about not tracking
 * `valid_end` in the shadow table — see the paragraph below — never a licence
 * for duplicate ids.)
 *
 * What IS append-only is validity: nothing here, and no trigger anywhere in
 * this module, ever removes an FTS row because a fact was superseded or
 * closed. Staleness is filtered by joining `FTS_TABLE` back to `TABLE` on `id`
 * at query time, so `TABLE.valid_end`/`closed_by` stay the SOLE authority on
 * what is current (Invariant 4) — a trigger-synced mirror would be a second
 * copy of that authority, and the two are exactly the kind of thing that
 * drifts. (`clear` is the one exception, and it deletes the base row too: a
 * "forget this" that left the text searchable in a shadow table would be a
 * retention bug, not a validity question.)
 *
 * No bare `catch` around the vector write, deliberately. The three things the
 * old one collapsed into "shrug" are now three different outcomes:
 *
 *  - `vectorToBlob` rejecting a mis-shaped vector is a PROGRAMMING error (the
 *    embedder returned the wrong dimensionality) and throws, which is why it
 *    is computed before anything is written.
 *  - the extension being unavailable is a platform capability gap, decided by
 *    ASKING (`options.vectorExtensionLoaded`) rather than by failing, and
 *    reported as `vectorStored: false`.
 *  - anything else — a real failure against a `vec0` table that exists — is a
 *    store failure and propagates, so `record`'s `inStore` reports it as
 *    `store-unavailable` rather than committing a fact whose vector silently
 *    went missing.
 *
 * A failed FTS insert is likewise not caught: FTS5 ships compiled into
 * better-sqlite3, so a throw there means something is genuinely broken.
 */
export function indexFactRow(
  driver: BetterSqliteDb,
  fact: FtsIndexInput,
  options: IndexFactRowOptions,
): IndexFactRowResult {
  // Computed BEFORE the first write so a dimension mismatch cannot leave the
  // FTS row written and the vector absent.
  const blob = options.vector === undefined ? undefined : vectorToBlob(options.vector);

  driver.prepare(`DELETE FROM ${FTS_TABLE} WHERE id = ?`).run(fact.id);
  driver
    .prepare(`INSERT INTO ${FTS_TABLE} (id, about, relation, value) VALUES (?, ?, ?, ?)`)
    .run(fact.id, fact.about, fact.relation, fact.value);

  if (blob === undefined || !options.vectorExtensionLoaded) return { vectorStored: false };

  driver
    .prepare(`INSERT OR REPLACE INTO ${VEC_TABLE} (id, embedding) VALUES (?, ?)`)
    .run(fact.id, blob);
  return { vectorStored: true };
}

/**
 * Drop the derived-index rows for a set of ids — the counterpart to
 * `indexFactRow`, used by `deleteFactsForKey` (`memory:facts:clear` and the
 * `agents:deleted` purge) and `eraseFactsById` (`memory:facts:erase`).
 *
 * It exists because those DELETE the base rows: without this the FTS5
 * shadow would keep the tenant's statement text on disk forever, unreachable
 * through recall (the join drops it) but very much still there. For a
 * "forget this" operation that is the wrong kind of leftover.
 *
 * `vectorExtensionLoaded` gates the `vec0` delete for the same reason
 * `indexFactRow`'s write is gated: the table can exist in `sqlite_master`
 * while the module is unavailable on this connection.
 */
export function deleteIndexedFactRows(
  driver: BetterSqliteDb,
  ids: readonly string[],
  vectorExtensionLoaded: boolean,
): void {
  if (ids.length === 0) return;
  const dropFts = driver.prepare(`DELETE FROM ${FTS_TABLE} WHERE id = ?`);
  const dropVec = vectorExtensionLoaded
    ? driver.prepare(`DELETE FROM ${VEC_TABLE} WHERE id = ?`)
    : undefined;
  for (const id of ids) {
    dropFts.run(id);
    dropVec?.run(id);
  }
}
