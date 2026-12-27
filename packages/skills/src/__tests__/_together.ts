import { expect, vi } from 'vitest';
import pg from 'pg';

export const NOORS_LOCK = 'skills_v1_user_skills:noor';
export const COMPANYS_LOCK = 'skills_v1_skills';

/**
 * Start `jobs` while another connection holds a lock (Noor's, unless said), wait
 * until every one of them is queued, and let go. So each has passed whatever it
 * checks before the lock, and only what it does under the lock can keep them
 * apart. `inOrder` starts each one once the one before it is in the queue, and
 * `meanwhile` runs to its end while they all wait.
 */
export async function together<T>(
  connectionString: string,
  jobs: Array<() => Promise<T>>,
  { inOrder = false, lock = NOORS_LOCK, meanwhile }: { inOrder?: boolean; lock?: string; meanwhile?: () => Promise<void> } = {},
): Promise<T[]> {
  const other = new pg.Client({ connectionString });
  await other.connect();
  try {
    await other.query('BEGIN');
    await other.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lock]);
    const queued = (count: number) =>
      vi.waitFor(
        async () => {
          const { rows } = await other.query(`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`);
          expect(rows).toHaveLength(count);
        },
        { timeout: 10_000, interval: 20 },
      );
    const started: Array<Promise<T>> = [];
    for (const job of jobs) {
      const running = job();
      running.catch(() => {});
      started.push(running);
      if (inOrder) await queued(started.length);
    }
    await queued(jobs.length);
    await meanwhile?.();
    await other.query('COMMIT');
    return await Promise.all(started);
  } finally {
    await other.end();
  }
}
