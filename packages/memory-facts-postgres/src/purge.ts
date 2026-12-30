import { PluginError } from '@ax/core';
import { sql } from 'kysely';
import { TABLE, INFINITY_SENTINEL } from './schema.js';
import { agentScopeKeyForAgentId } from './agent-scope-key.js';
import type { FactsDatabase } from './closure.js';

const PLUGIN_NAME = '@ax/memory-facts-postgres';

/**
 * Delete EVERY row this engine holds for one scope key, closed history
 * included, and say how many went.
 *
 * The one place "forget this partition" is spelled, shared by
 * `memory:facts:clear` (the calling agent forgets) and the `agents:deleted`
 * purge (the agent no longer exists), so the two cannot drift into forgetting
 * different things (Invariant 4).
 *
 * `memory_facts_v1` is the only table in this package that carries
 * `agent_key`. Postgres has no derived-index shadow tables to sweep (the sqlite
 * twin has FTS5/vec0 ones), so this is one statement — and one statement is
 * one transaction: it deletes all of the partition or none of it.
 *
 * `numDeletedRows` is a **bigint** in Kysely's postgres dialect (the same trap
 * as `numUpdatedRows`, see `reindex`), hence the `Number(...)`. A partition is
 * nowhere near 2^53 rows.
 */
export async function deleteFactsForKey(store: FactsDatabase, agentKey: string): Promise<number> {
  const out = await store.deleteFrom(TABLE).where('agent_key', '=', agentKey).executeTakeFirst();
  return Number(out.numDeletedRows);
}

/**
 * `memory:facts:erase`: delete these rows of one partition for good, open ones
 * excepted, and change no other row. Returns the ids erased, in the caller's
 * order, each once.
 *
 * Nothing is re-settled, on purpose. A row an erased one had closed keeps its
 * `valid_end` and its `closed_by`, which now names no row, and
 * `resettleSlotGroups` reads that as an end it must not lift. Re-deriving here
 * would open an old value on its own, weeks after anybody did anything.
 *
 * One transaction, and the open-row check is part of the lock, so an Undo that
 * committed after the caller chose its ids is respected. The locked rows are the
 * authority on what goes.
 *
 * It never waits for a row, so it can't deadlock with a write that wants the
 * same ones. No order would do instead: an Undo starts with the new row,
 * whatever its id. One row that is taken fails the whole erase, and the caller
 * tries again later. Skipping just that one could leave a copy behind whose
 * forgotten row is gone, and nothing would find it again.
 *
 * Postgres keeps a deleted row's bytes in its page, and in its write-ahead log,
 * until vacuum and later writes overwrite them. There is no per-statement
 * overwrite to ask for: here the row is gone from every query at once, and the
 * bytes follow.
 */
export async function eraseFactsById(
  db: FactsDatabase,
  agentKey: string,
  ids: readonly string[],
): Promise<string[]> {
  return db.transaction().execute(async (trx) => {
    const locked = await trx
      .selectFrom(TABLE)
      .select('id')
      .where('agent_key', '=', agentKey)
      .where('valid_end', '<>', sql.lit(INFINITY_SENTINEL))
      .where('id', 'in', [...ids])
      .orderBy('id')
      .forUpdate()
      .noWait()
      .execute();
    const gone = new Set(locked.map((row) => row.id));
    if (gone.size === 0) return [];
    // Only the locked ones. A row closed since then isn't locked, and the
    // DELETE could wait for it.
    await trx.deleteFrom(TABLE).where('agent_key', '=', agentKey).where('id', 'in', [...gone]).execute();
    return [...new Set(ids)].filter((id) => gone.has(id));
  });
}

/**
 * Purge everything remembered by the agent with this id — the `agents:deleted`
 * door (TASK-718).
 *
 * An empty or non-string id THROWS, before a key is derived or a statement is
 * sent. `agentScopeKeyForAgentId('')` is a perfectly good digest (it is pinned),
 * so without this guard an event with a blank id would issue a real DELETE
 * against whatever partition an empty id maps to. The subscriber validates the
 * payload first and never reaches this with a bad id; this is the second lock
 * on the same door, for the next caller that is not the subscriber.
 */
export async function purgeFactsForAgentId(store: FactsDatabase, agentId: string): Promise<number> {
  if (typeof agentId !== 'string' || agentId.length === 0) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'agentId must be a non-empty string',
    });
  }
  return deleteFactsForKey(store, agentScopeKeyForAgentId(agentId));
}
