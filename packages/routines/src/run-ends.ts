import { faultLogFields, type Logger } from '@ax/core';
import type { RoutinesStore } from './store.js';
import type { DispatchOutcome } from './types.js';

export type RunEnd = { dispatchId: string; outcome: DispatchOutcome };

export const RUN_END_LIMITS = Object.freeze({
  /** The pause after a failed try. It doubles each time, up to the second number. */
  firstPauseMs: 1_000,
  maxPauseMs: 30_000,
  /** The first try after this long is an end's last, so one the database never takes can't keep its task busy for good. */
  keepMs: 15 * 60_000,
  kept: 200,
  /** The longest anyone waits for one write, a stopping host included: just under the 10 s the kernel gives each plugin. */
  waitMs: 9_000,
});

/**
 * Saves how this host's runs ended, and keeps an end the database couldn't
 * take until it can. Until then the run stays open in the database, and the
 * host goes on renewing it (`unsaved`), so nobody starts a second run beside
 * it. An end that is given up, or that a stopping host still holds, leaves its
 * run to the lease: once that runs out, the run is recorded as interrupted
 * (repeat-runtime.ts, `interruptAbandonedDispatches`).
 *
 * A second try is safe because `finishDispatch` is one transaction that does
 * nothing to a run that has already ended or is gone. It is all that is tried
 * again: what a caller did before it (hiding a silent turn, say) is not.
 */
export function createRunEnds({ store, stopping, logger }: {
  store: Pick<RoutinesStore, 'finishDispatch'>;
  stopping: () => boolean;
  logger: Pick<Logger, 'warn' | 'error'>;
}) {
  type Kept = RunEnd & { since: number; writing: boolean };
  const kept = new Map<string, Kept>();
  let failures = 0;
  let nextTryAt = 0;

  /** One try. True once the run has an end in the database: this one, or one somebody else wrote first. */
  async function save(run: Kept): Promise<boolean> {
    let saved = false;
    run.writing = true;
    const write = store.finishDispatch({ dispatchId: run.dispatchId, outcome: run.outcome }).then(
      () => { saved = true; failures = 0; kept.delete(run.dispatchId); },
      (err: unknown) => { logger.warn('routines_run_end_not_saved', { dispatchId: run.dispatchId, ...faultLogFields(err) }); },
    ).finally(() => { run.writing = false; });
    await noLongerThan(RUN_END_LIMITS.waitMs, write);
    return saved;
  }
  function pause(): void {
    nextTryAt = Date.now() + Math.min(RUN_END_LIMITS.firstPauseMs * 2 ** failures, RUN_END_LIMITS.maxPauseMs);
    failures += 1;
  }
  function giveUp(run: Kept): void {
    kept.delete(run.dispatchId);
    logger.error('routines_run_end_given_up', { dispatchId: run.dispatchId });
  }

  return {
    /** Records a run's end, now or later. Never rejects for a write that failed. A run's first end is the one that counts. */
    async end({ dispatchId, outcome }: RunEnd): Promise<void> {
      if (kept.has(dispatchId)) return;
      const run: Kept = { dispatchId, outcome, since: Date.now(), writing: false };
      kept.set(dispatchId, run);
      if (await save(run)) return;
      if (kept.size > RUN_END_LIMITS.kept) return giveUp(run);
      if (Date.now() >= nextTryAt) pause();
    },
    /** Called by the host's timer. Writes what is unsaved, unless it is still pausing, and stops at the first failure. */
    async retry(): Promise<void> {
      if (Date.now() < nextTryAt) return;
      for (const run of [...kept.values()]) {
        if (stopping()) return;
        const last = Date.now() - run.since >= RUN_END_LIMITS.keepMs;
        if (run.writing) {
          // The last try is the one that is still out.
          if (last) giveUp(run);
          continue;
        }
        if (await save(run)) continue;
        if (last) giveUp(run);
        else {
          // To the back: one end the database refuses can't hold up the others.
          kept.delete(run.dispatchId);
          kept.set(run.dispatchId, run);
        }
        pause();
        return;
      }
    },
    /** The runs whose end isn't in the database yet. */
    unsaved: (): string[] => [...kept.keys()],
  };
}
export type RunEnds = ReturnType<typeof createRunEnds>;

async function noLongerThan(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise(resolve => { timer = setTimeout(resolve, ms); })]);
  clearTimeout(timer);
}
