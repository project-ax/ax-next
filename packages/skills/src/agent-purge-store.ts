/**
 * @ax/skills agent-purge store (TASK-718).
 *
 * Deleting an agent must take the skills rows keyed on it with it. Five
 * `skills_v1_*` tables carry an `agent_id` column and, by design, no FK to the
 * agents table (cross-plugin FKs are banned — invariant I4), so nothing but the
 * `agents:deleted` subscriber ever removes them:
 *
 *   - skills_v1_user_attachments — per-(user, agent) skill activation
 *   - skills_v1_quarantine       — old drafts the scan stopped
 *   - skills_v1_authored         — old drafts, from before agents had to offer
 *   - skills_v1_approved_caps    — old per-(user, agent, subject) grants
 *   - skills_v1_offers           — skills it offered people that still wait. What
 *                                  they answered stays, because a no is the
 *                                  person's, and holds for all their agents. But
 *                                  nothing in it says which agent, run or chat it
 *                                  came from, or what it was called: fingerprints
 *                                  of the title and the steps are left.
 *                                  The skills they saved are theirs, and stay
 *
 * The other skills tables (`skills_v1_skills`, `skills_v1_user_skills`,
 * `skills_v1_catalog_requests`, `skills_v1_skill_files`) have no agent column:
 * they belong to the workspace or to a user, not to an agent, and survive.
 *
 * Every delete is keyed on `agent_id` ALONE. A team agent has rows for several
 * owner users; scoping by owner would strand the rest. The content-addressed
 * bundle bytes behind a `bundle_tree_sha` are NOT touched —
 * the blob store dedups across skills, so a blob may be shared and reclaiming
 * it needs a reference authority this plugin does not have.
 */
import { PluginError } from '@ax/core';
import { sql, type Kysely } from 'kysely';
import type { SkillsDatabase } from './migrations.js';
import { DROP_CONTENT, stillWaiting } from './offers-store.js';

const PLUGIN_NAME = '@ax/skills';

/** Rows removed per table by one {@link AgentPurgeStore.deleteAllForAgent}. Of the offers, those that waited. */
export interface AgentPurgeCounts {
  userAttachments: number;
  quarantine: number;
  authored: number;
  approvedCaps: number;
  offers: number;
}

export interface AgentPurgeStore {
  /**
   * Delete every row in the five agent-keyed tables whose `agent_id` is
   * `agentId`, for ALL owner users, in ONE transaction: either every table is
   * emptied for the agent or none is, so a failed purge leaves nothing half
   * done and a retry starts clean. An answered offer isn't deleted, it only
   * loses the agent and its title. Idempotent — an agent with no rows yields all-zero counts.
   *
   * Throws on an empty `agentId` BEFORE any statement runs: an empty key must
   * never reach a `DELETE`.
   */
  deleteAllForAgent(agentId: string): Promise<AgentPurgeCounts>;
}

export function createAgentPurgeStore(db: Kysely<SkillsDatabase>): AgentPurgeStore {
  return {
    async deleteAllForAgent(agentId) {
      if (typeof agentId !== 'string' || agentId.length === 0) {
        throw new PluginError({
          code: 'invalid-payload',
          plugin: PLUGIN_NAME,
          message: 'deleteAllForAgent requires a non-empty agentId',
        });
      }
      return db.transaction().execute(async (trx) => {
        const userAttachments = await trx
          .deleteFrom('skills_v1_user_attachments')
          .where('agent_id', '=', agentId)
          .executeTakeFirst();
        const quarantine = await trx
          .deleteFrom('skills_v1_quarantine')
          .where('agent_id', '=', agentId)
          .executeTakeFirst();
        const authored = await trx
          .deleteFrom('skills_v1_authored')
          .where('agent_id', '=', agentId)
          .executeTakeFirst();
        const approvedCaps = await trx
          .deleteFrom('skills_v1_approved_caps')
          .where('agent_id', '=', agentId)
          .executeTakeFirst();
        // Without the lock on each person's skills: a yes that got there first has
        // saved the skill, and one that comes later finds no offer.
        //
        // An offer can still arrive after this, from a turn that was running when
        // the agent was deleted. One of the agent's own accord runs out after 30
        // days. One the person asked for stays until they answer it, if any page
        // shows it. Stopping that takes a list of deleted agents: we can't ask
        // whether an agent exists, because @ax/agents already calls this plugin.
        const offers = await trx
          .deleteFrom('skills_v1_offers')
          .where('agent_id', '=', agentId)
          .where((eb) => eb.or([stillWaiting, eb('status', '=', 'replaced')]))
          .executeTakeFirst();
        // One that ran out counts as answered, whether or not its text is gone yet.
        await trx
          .updateTable('skills_v1_offers')
          .set({ agent_id: '', conversation_id: null, session_id: null, title: '', ...DROP_CONTENT, status: sql`CASE WHEN status = 'waiting' THEN 'expired' ELSE status END` })
          .where('agent_id', '=', agentId)
          .execute();
        return {
          userAttachments: Number(userAttachments.numDeletedRows),
          quarantine: Number(quarantine.numDeletedRows),
          authored: Number(authored.numDeletedRows),
          approvedCaps: Number(approvedCaps.numDeletedRows),
          offers: Number(offers.numDeletedRows),
        };
      });
    },
  };
}
