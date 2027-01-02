import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '@ax/core';
import { createRunEnds, RUN_END_LIMITS as LIMIT } from '../run-ends.js';
import type { DispatchOutcome } from '../types.js';

// The ends a host couldn't save yet, on a fake clock and a fake write. run-end-not-saved.test.ts has the real ones.

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const ANSWER: DispatchOutcome = { status: 'ok', conversationId: 'c', error: null, renderedPrompt: 'SECRET prompt', warning: 'SECRET warning' };
const AWAY = () => Promise.reject(Object.assign(new Error('SECRET host'), { code: 'ECONNREFUSED' }));
const SAVED = () => Promise.resolve(true);

function setup() {
  const write = vi.fn<(input: { dispatchId: string; outcome: DispatchOutcome }) => Promise<boolean>>(SAVED);
  const lines: string[] = [];
  let stopping = false;
  const ends = createRunEnds({
    store: { finishDispatch: write }, stopping: () => stopping,
    logger: createLogger({ reqId: 'test', writer: line => { lines.push(line); } }),
  });
  return {
    ends, write,
    end: (dispatchId: string, outcome = ANSWER) => ends.end({ dispatchId, outcome }),
    stop() { stopping = true; },
    tried: () => write.mock.calls.map(([input]) => input.dispatchId),
    logged: () => lines.map(line => JSON.parse(line) as Record<string, unknown>).map(({ ts: _ts, reqId: _reqId, ...entry }) => entry),
    /** `ms` of the host's timer, which asks once a second. Returns the seconds at which a write was tried. */
    async run(ms: number) {
      const at: number[] = [];
      for (let s = 1; s * 1000 <= ms; s++) {
        await vi.advanceTimersByTimeAsync(1000);
        const before = write.mock.calls.length;
        await ends.retry();
        if (write.mock.calls.length > before) at.push(s);
      }
      return at;
    },
  };
}

describe('the ends a host still has to save', () => {
  it('writes an end at once, and keeps nothing once it is saved', async () => {
    const t = setup();
    await t.end('d');
    expect(t.write.mock.calls).toEqual([[{ dispatchId: 'd', outcome: ANSWER }]]);
    expect(t.ends.unsaved()).toEqual([]);
    expect(await t.run(60_000)).toEqual([]);
    expect(t.logged()).toEqual([]);
  });

  it('keeps an end the database refused, and saves that same end later', async () => {
    const t = setup();
    t.write.mockImplementationOnce(AWAY);
    await expect(t.end('d')).resolves.toBeUndefined();
    expect(t.ends.unsaved()).toEqual(['d']);
    expect(await t.run(10_000)).toEqual([1]);
    expect(t.write.mock.calls[1]).toEqual([{ dispatchId: 'd', outcome: ANSWER }]);
    expect(t.ends.unsaved()).toEqual([]);
  });

  it("counts a run as unsaved while its first write is out, and doesn't start a second beside it", async () => {
    const t = setup();
    let saved!: (value: boolean) => void;
    t.write.mockImplementationOnce(() => new Promise(resolve => { saved = resolve; }));
    const ending = t.end('d');
    expect(t.ends.unsaved()).toEqual(['d']);
    expect(await t.run(5_000)).toEqual([]);
    saved(true);
    await ending;
    expect(t.ends.unsaved()).toEqual([]);
  });

  it('lets go of a run somebody else ended, without another write', async () => {
    const t = setup();
    t.write.mockImplementationOnce(AWAY).mockResolvedValueOnce(false);
    await t.end('d');
    expect(await t.run(60_000)).toEqual([1]);
    expect(t.ends.unsaved()).toEqual([]);
  });

  it("keeps a run's first end when a second one is given", async () => {
    const t = setup();
    t.write.mockImplementationOnce(AWAY);
    await t.end('d');
    await t.end('d', { ...ANSWER, status: 'error', error: 'a later guess' });
    await t.run(2_000);
    expect(t.write.mock.calls.map(([input]) => input.outcome)).toEqual([ANSWER, ANSWER]);
  });

  it('waits longer after every failure, up to a limit, with one try for all the ends together', async () => {
    const t = setup();
    t.write.mockImplementation(AWAY);
    for (const id of ['a', 'b', 'c']) await t.end(id);
    t.write.mockClear();
    expect(await t.run(125_000)).toEqual([1, 3, 7, 15, 31, 61, 91, 121]);
    expect(t.write).toHaveBeenCalledTimes(8);
    // The database is back: one pass saves them all, and the next failure starts from a short pause again.
    t.write.mockImplementation(SAVED);
    await t.run(LIMIT.maxPauseMs);
    expect(t.ends.unsaved()).toEqual([]);
    t.write.mockImplementationOnce(AWAY);
    await t.end('d');
    expect(await t.run(5_000)).toEqual([1]);
  });

  it('starts from a short pause again once an end is saved, at its first try too', async () => {
    const t = setup();
    t.write.mockImplementation(AWAY);
    await t.end('lost');
    await t.run(LIMIT.keepMs + LIMIT.maxPauseMs);
    expect(t.ends.unsaved()).toEqual([]);
    await t.run(LIMIT.maxPauseMs);
    t.write.mockImplementation(SAVED);
    await t.end('healthy');
    t.write.mockImplementationOnce(AWAY);
    await t.end('d');
    expect(await t.run(5_000)).toEqual([1]);
  });

  it("doesn't let one end the database refuses hold up the others", async () => {
    const t = setup();
    t.write.mockImplementation(AWAY);
    for (const id of ['refused', 'a', 'b']) await t.end(id);
    t.write.mockImplementation(async ({ dispatchId }) => dispatchId === 'refused' ? AWAY() : true);
    await t.run(4_000);
    expect(t.ends.unsaved()).toEqual(['refused']);
  });

  it('gives an end up after a while, so that its run is nobody’s and its lease can run out', async () => {
    const t = setup();
    t.write.mockImplementation(AWAY);
    await t.end('d');
    await t.run(LIMIT.keepMs - 60_000);
    expect(t.ends.unsaved()).toEqual(['d']);
    await t.run(60_000 + LIMIT.maxPauseMs);
    expect(t.ends.unsaved()).toEqual([]);
    t.write.mockClear();
    expect(await t.run(120_000)).toEqual([]);
    expect(t.logged().filter(entry => entry.level === 'error')).toEqual([{ level: 'error', msg: 'routines_run_end_given_up', dispatchId: 'd' }]);
  });

  it('tries once more before it gives an end up', async () => {
    const t = setup();
    t.write.mockImplementation(AWAY);
    await t.end('d');
    await t.run(LIMIT.keepMs - 12_000);
    t.write.mockImplementation(SAVED);
    await t.run(LIMIT.maxPauseMs);
    expect(t.ends.unsaved()).toEqual([]);
    expect(t.logged().filter(entry => entry.level === 'error')).toEqual([]);
    expect(t.write.mock.lastCall).toEqual([{ dispatchId: 'd', outcome: ANSWER }]);
  });

  it("doesn't rush the last tries: one in every pause, though several ends are due", async () => {
    const t = setup();
    t.write.mockImplementation(AWAY);
    for (const id of ['a', 'b', 'c']) await t.end(id);
    await t.run(LIMIT.keepMs - 30_000);
    t.write.mockClear();
    const at = await t.run(5 * LIMIT.maxPauseMs);
    expect(new Set(at.slice(1).map((second, i) => second - at[i]!))).toEqual(new Set([LIMIT.maxPauseMs / 1000]));
    expect(t.tried()).toHaveLength(at.length);
    expect(t.ends.unsaved()).toEqual([]);
  });

  it('gives up an end whose write never comes back, too', async () => {
    const t = setup();
    t.write.mockImplementation(() => new Promise(() => {}));
    void t.end('d');
    await t.run(LIMIT.keepMs);
    expect(t.ends.unsaved()).toEqual([]);
    expect(t.write).toHaveBeenCalledOnce();
  });

  it('keeps no more than its limit', async () => {
    const t = setup();
    t.write.mockImplementation(AWAY);
    for (let i = 0; i < LIMIT.kept + 2; i++) await t.end(`d${i}`);
    expect(t.ends.unsaved()).toHaveLength(LIMIT.kept);
    expect(t.logged().filter(entry => entry.msg === 'routines_run_end_given_up').map(entry => entry.dispatchId)).toEqual([`d${LIMIT.kept}`, `d${LIMIT.kept + 1}`]);
  });

  it('starts no new try once the host is stopping, in the middle of a pass either', async () => {
    const t = setup();
    t.write.mockImplementation(AWAY);
    for (const id of ['a', 'b']) await t.end(id);
    t.write.mockClear();
    t.write.mockImplementation(async () => { t.stop(); return true; });
    await t.run(60_000);
    expect(t.tried()).toEqual(['a']);
    expect(t.ends.unsaved()).toEqual(['b']);
  });

  it('waits for a write that hangs for a bounded time, leaves it running, and starts none beside it', async () => {
    const t = setup();
    let saved!: (value: boolean) => void;
    t.write.mockImplementation(() => new Promise(resolve => { saved = resolve; }));
    let waiting = true;
    void t.end('d').then(() => { waiting = false; });
    await vi.advanceTimersByTimeAsync(LIMIT.waitMs - 1);
    expect(waiting).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(waiting).toBe(false);
    expect(await t.run(60_000)).toEqual([]);
    expect(t.ends.unsaved()).toEqual(['d']);
    saved(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.ends.unsaved()).toEqual([]);
    expect(t.write).toHaveBeenCalledOnce();
  });

  it('logs ids and codes, never what the run said or what the database said', async () => {
    const t = setup();
    t.write.mockImplementationOnce(AWAY);
    await t.end('d');
    expect(t.logged()).toEqual([{ level: 'warn', msg: 'routines_run_end_not_saved', dispatchId: 'd', code: 'ECONNREFUSED', name: 'Error' }]);
    expect(JSON.stringify(t.logged())).not.toContain('SECRET');
  });
});
