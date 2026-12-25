/**
 * The two locks on skills. Each lasts until its transaction ends, and holds for
 * everyone who writes: row locks can't stop two inserts that each found a name
 * or an id free.
 *
 * ORDER: a person's lock first, then the company's. Never two people's, and never
 * a person's while holding the company's. So no two writers can wait for each
 * other.
 *
 * What a write depends on must be read after the lock, in a statement of its own.
 */
import { sql, type Transaction } from 'kysely';
import type { SkillsDatabase } from './migrations.js';

const lock = async (tx: Transaction<SkillsDatabase>, name: string): Promise<void> => {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${name}, 0))`.execute(tx);
};

/**
 * One person's skills, the offers made to them (`skills_v1_offers`) and what they
 * ask to share (`skills_v1_share_requests`). EVERY write to those takes it. (All
 * but two that only take offers away: the agent purge, and dropping the ones that
 * ran out.)
 */
export function lockPersonsSkills(tx: Transaction<SkillsDatabase>, ownerUserId: string): Promise<void> {
  return lock(tx, `skills_v1_user_skills:${ownerUserId}`);
}

/** The company's skills. EVERY write to `skills_v1_skills` takes it, but for the one at start-up that names authors (migrations.ts). */
export function lockCompanysSkills(tx: Transaction<SkillsDatabase>): Promise<void> {
  return lock(tx, 'skills_v1_skills');
}
