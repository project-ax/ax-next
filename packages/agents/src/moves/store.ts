import { PluginError } from '@ax/core';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { AgentsDatabase } from '../migrations.js';
import { createSharingStore, isOnlyUsedBy } from '../sharing/store.js';
import { CONNECTOR_ATTACHMENTS_MAX, editConnectorLists } from '../store.js';

// ---------------------------------------------------------------------------
// The queries behind a one-time move of old data that gives agents connectors
// (`agents_v1_moves`, see the migration).
//
// A move goes: work out every (agent, connector) pair, save them all together,
// then close them one agent at a time, and at last mark the move done. From the
// save on only the saved pairs count, however often it is tried.
//
// It doesn't decide which connectors an agent should have. It does check, as it
// adds one, that nothing has happened since that says no.
// ---------------------------------------------------------------------------

export interface MovePair {
  agentId: string;
  connectorId: string;
}

export interface PlannedPair extends MovePair {
  /** Whose own skills alone brought it. The agent gets it only while nobody else uses that agent. */
  onlyForUserId: string | null;
}

/** What became of a connector that was to be added. */
export type AddOutcome =
  | 'attached'
  /** Someone added it by hand meanwhile. */
  | 'present'
  /** Marked as removed on this agent. */
  | 'excluded'
  /** Its pair was closed since: a person removed it, or the connector was deleted. */
  | 'removed'
  /** It is only for one person, and others can use the agent by now. */
  | 'others-use-agent'
  | 'attachment-cap'
  /** Deleted since it was read. */
  | 'agent-gone';

export interface MoveStore {
  /**
   * Run `run` while no other host can, or answer false. The lock is tried, never
   * waited for. It is there to save work, not for safety: a lost connection
   * drops it halfway, so everything `run` does must stand being done twice.
   */
  underLock(move: string, run: () => Promise<void>): Promise<boolean>;
  state(move: string): Promise<'new' | 'planned' | 'done'>;
  /** All or none, and only the first time. */
  savePlan(move: string, pairs: readonly PlannedPair[]): Promise<void>;
  /** The pairs still to do, by agent and connector. */
  openPairs(move: string): Promise<MovePair[]>;
  /**
   * Put connectors on one agent and close their pairs, in one transaction that
   * holds the agent's row lock. Every other change to its list, its audience or
   * its owners takes that lock too, and so does deleting it. Deleting one of the
   * connectors closes its pairs, so it waits for this, or this for it. So what is
   * checked here still holds when it is written, and what people decided stays.
   */
  addConnectors(
    move: string,
    agentId: string,
    connectorIds: readonly string[],
  ): Promise<Map<string, AddOutcome>>;
  /** Close pairs without adding anything. */
  closePairs(move: string, agentId: string, connectorIds: readonly string[]): Promise<void>;
  /** Mark the move done. Its pairs have served their purpose. */
  finish(move: string): Promise<void>;
}

const pairName = (move: string, agentId: string, connectorId: string): string =>
  `${move}:${agentId}:${connectorId}`;

const isPairOf = (move: string) => sql<boolean>`starts_with(name, ${`${move}:`})`;

/** False on a database that no release with a move has started on. */
export async function keepsMoves(db: Kysely<AgentsDatabase>): Promise<boolean> {
  const { rows } = await sql<{ there: boolean }>`
    SELECT to_regclass('agents_v1_moves') IS NOT NULL AS there
  `.execute(db);
  return rows[0]?.there === true;
}

export function createMoveStore(db: Kysely<AgentsDatabase>): MoveStore {
  return {
    async underLock(move, run) {
      // The lock belongs to one connection, so take and release it on the same
      // one. What `run` does goes through the pool as usual.
      return db.connection().execute(async (conn) => {
        const key = sql`hashtext(${`ax:agents:move:${move}`})`;
        const { rows } = await sql<{ locked: boolean }>`
          SELECT pg_try_advisory_lock(${key}) AS locked
        `.execute(conn);
        if (rows[0]?.locked !== true) return false;
        try {
          await run();
          return true;
        } finally {
          await sql`SELECT pg_advisory_unlock(${key})`.execute(conn);
        }
      });
    },

    async state(move) {
      const row = await db
        .selectFrom('agents_v1_moves')
        .select('done_at')
        .where('name', '=', move)
        .executeTakeFirst();
      if (row === undefined) return 'new';
      return row.done_at === null ? 'planned' : 'done';
    },

    async savePlan(move, pairs) {
      await db.transaction().execute(async (trx) => {
        const { numInsertedOrUpdatedRows } = await trx
          .insertInto('agents_v1_moves')
          .values({ name: move })
          .onConflict((oc) => oc.column('name').doNothing())
          .executeTakeFirstOrThrow();
        if (numInsertedOrUpdatedRows !== 1n) return;
        await sql`
          INSERT INTO agents_v1_moves (name, agent_id, connector_id, only_for_user_id)
          SELECT * FROM unnest(
            ${pairs.map((p) => pairName(move, p.agentId, p.connectorId))}::text[],
            ${pairs.map((p) => p.agentId)}::text[],
            ${pairs.map((p) => p.connectorId)}::text[],
            ${pairs.map((p) => p.onlyForUserId)}::text[]
          )
        `.execute(trx);
      });
    },

    async openPairs(move) {
      const rows = await db
        .selectFrom('agents_v1_moves')
        .select(['agent_id', 'connector_id'])
        .where(isPairOf(move))
        .where('done_at', 'is', null)
        .orderBy('name')
        .execute();
      return rows.map((r) => ({ agentId: r.agent_id!, connectorId: r.connector_id! }));
    },

    async addConnectors(move, agentId, connectorIds) {
      const outcomes = new Map<string, AddOutcome>();
      if (connectorIds.length === 0) return outcomes;
      const edit = editConnectorLists(db, agentId, async ({ agent, attachments, exclusions }, trx) => {
        const open = await close(trx, move, agentId, connectorIds);
        const owners = await createSharingStore(trx).listOwners(agentId);
        const mayHave = (onlyFor: string | null | undefined) =>
          onlyFor == null || isOnlyUsedBy(onlyFor, agent, owners);
        const added = addToList({ attachments, exclusions }, connectorIds, (id) =>
          !open.has(id) ? 'removed' : !mayHave(open.get(id)) ? 'others-use-agent' : undefined,
        );
        for (const [id, outcome] of added.outcomes) outcomes.set(id, outcome);
        return { attachments: added.attachments, exclusions };
      });
      try {
        await edit;
      } catch (err) {
        if (!(err instanceof PluginError) || err.code !== 'not-found') throw err;
        await close(db, move, agentId, connectorIds);
        for (const id of connectorIds) outcomes.set(id, 'agent-gone');
      }
      return outcomes;
    },

    async closePairs(move, agentId, connectorIds) {
      await close(db, move, agentId, connectorIds);
    },

    async finish(move) {
      await db.transaction().execute(async (trx) => {
        await trx.updateTable('agents_v1_moves').set({ done_at: new Date() }).where('name', '=', move).execute();
        await trx.deleteFrom('agents_v1_moves').where(isPairOf(move)).execute();
      });
    },
  };
}

/**
 * An agent's list with these connectors added, and what became of each. `since` says
 * what happened to one after it was planned. When the list gets full, the first ones
 * by name are on it. They are sorted here, for the move and its preview alike: a
 * database can have another idea of what comes first.
 */
export function addToList(
  { attachments, exclusions }: { attachments: readonly string[]; exclusions: readonly string[] },
  connectorIds: readonly string[],
  since: (connectorId: string) => 'removed' | 'others-use-agent' | undefined = () => undefined,
): { attachments: string[]; outcomes: Map<string, AddOutcome> } {
  const next = [...attachments];
  const outcomes = new Map<string, AddOutcome>();
  const outcomeOf = (id: string): AddOutcome => {
    if (next.includes(id)) return 'present';
    if (exclusions.includes(id)) return 'excluded';
    return since(id) ?? (next.length >= CONNECTOR_ATTACHMENTS_MAX ? 'attachment-cap' : 'attached');
  };
  for (const id of [...connectorIds].sort()) {
    const outcome = outcomeOf(id);
    if (outcome === 'attached') next.push(id);
    outcomes.set(id, outcome);
  }
  return { attachments: next, outcomes };
}

/** Close pairs, and answer which of them were still open, each with whom it is only for. */
async function close(
  db: Kysely<AgentsDatabase> | Transaction<AgentsDatabase>,
  move: string,
  agentId: string,
  connectorIds: readonly string[],
): Promise<Map<string, string | null>> {
  const names = connectorIds.map((id) => pairName(move, agentId, id));
  const rows = await db
    .updateTable('agents_v1_moves')
    .set({ done_at: new Date() })
    .where(sql<boolean>`name = ANY(${names}::text[])`)
    .where('done_at', 'is', null)
    .returning(['connector_id', 'only_for_user_id'])
    .execute();
  return new Map(rows.map((r) => [r.connector_id!, r.only_for_user_id]));
}
