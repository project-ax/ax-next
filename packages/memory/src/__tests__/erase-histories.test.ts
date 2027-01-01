import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { eraseForgotten, KEEP_FORGOTTEN_DAYS } from '../erase.js';
import type { ExportFact } from '../export-render.js';
import { scanFacts } from '../facts-scan.js';
import { isForgotten, isRetracted, rementionedSlotRows, sameValue } from '../profile.js';
import { randomBelow } from './forgotten-pairs.js';
import type { MemoryUncorrectInput } from '../types.js';
import { ALICE, capturingLogger, engineRecord, fixWithReason, makeMemoryHarness, undoOf, type MemoryHarness } from './harness.js';
import { registerNoteStorage } from './notes-harness.js';

/**
 * Random histories on the REAL sqlite store, made of what a person can do:
 * save, forget, fix one memory or several at once, undo either, and wait. And
 * of chat passes that learn two homes at once. After each change the test
 * writes down what is in use. So it knows what a Forget took, or an undone Fix,
 * which looks like one, without asking the rule that decides what an erase
 * takes.
 */

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2026-06-01T12:00:00.000Z');

/** `lives_in` has one value at a time, `allergic_to` any number. */
const VALUES: Record<string, readonly string[]> = {
  lives_in: ['Seattle', 'Seattle, Washington', 'Seattle (WA)', 'seattle', 'Boston', 'Boston, Massachusetts'],
  allergic_to: ['peanuts', 'Peanuts.', 'peanuts, shellfish', 'peanuts, shellfish, eggs', 'peanuts (mild)', 'eggs', 'shellfish'],
};

const opens = (short: string, long: string): boolean =>
  long.startsWith(short) && /^(?:, | \()/.test(long.slice(short.length));

/** The same thing, give or take the detail after it. */
function alike(a: ExportFact, b: ExportFact): boolean {
  const [x, y] = [sameValue(a.value), sameValue(b.value)];
  return a.relation === b.relation && (x === y || opens(x, y) || opens(y, x));
}

let harness: MemoryHarness | undefined;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(async () => {
  await harness?.teardown();
  harness = undefined;
  vi.useRealTimers();
});

/** By seed, the first time the erase and this test disagreed about a memory that was replaced. */
const unsure = new Map<number, string>();
/** The same, only where the erase took one it shouldn't have. That one is gone for good, so there may be fewer. */
const wronglyErased = new Map<number, string>();
const count = { fixedTogether: 0, passes: 0, erased: 0, replacedAgain: 0, inUse: 0, broughtBack: 0 };

async function live(seed: number): Promise<void> {
  const below = randomBelow(seed);
  const pick = <T>(from: readonly T[]): T => from[below(from.length)]!;
  let now = T0;
  const wait = (ms: number): void => {
    now += ms;
    vi.setSystemTime(now);
  };
  wait(0);
  const h = await makeMemoryHarness();
  harness = h;
  registerNoteStorage(h.bus);
  h.bus.registerService('agents:list-ids', 'test-agent-list', async () => ({ agentIds: ['agent-1'] }));
  const sweep = () => eraseForgotten(h.bus, { now: () => new Date(now), logger: capturingLogger(h.logs) });
  await sweep();

  /** In the order they were saved. The ids are random. */
  const stored = async (): Promise<ExportFact[]> =>
    (await scanFacts(h.bus, h.ctx(), {})).sort(
      (a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt) || a.value.localeCompare(b.value),
    );

  const log: string[] = [];
  const name = (row: ExportFact): string => `"${row.value}" of ${row.recordedAt}`;
  const fixes: MemoryUncorrectInput[] = [];
  /** Every row right after a change, by when that was. */
  const rowsAfter = new Map<string, ExportFact[]>();
  const wasAfter = (at: string, id: string | undefined): ExportFact | undefined => rowsAfter.get(at)!.find((row) => row.id === id);
  /** When an Undo last brought a memory back, in use or as one that was replaced. */
  const broughtBack = new Map<string, number>();
  const backInUse = new Map<string, number>();

  const change = async (rows: readonly ExportFact[]): Promise<void> => {
    const open = rows.filter((row) => row.until === undefined);
    // A person fixes only what they are shown.
    const hidden = rementionedSlotRows(open, rows);
    const shown = open.filter((row) => !hidden.has(row));
    const forgotten = rows.filter(isForgotten);
    const what = pick(['learn', 'learn', 'save', 'save', 'save', 'forget', 'forget', 'fix', 'fix', 'fix', 'undo a Forget', 'undo a Fix'] as const);
    const relation = pick(Object.keys(VALUES));
    if (what === 'save') {
      const value = pick(VALUES[relation]!);
      log.push(`save "${value}"`);
      await h.remember({ about: 'user', relation, value });
    } else if (what === 'learn') {
      // What was forgotten or never right isn't learned again.
      const learned = { about: `user:${ALICE}`, relation: 'lives_in', slot: 'lives_in', ownerUserId: ALICE, when: new Date(now).toISOString() };
      const values = [pick(VALUES.lives_in!), pick(VALUES.lives_in!)].filter(
        (value) => !rows.some((row) => (isForgotten(row) || isRetracted(row)) && alike(row, { ...row, relation: 'lives_in', value })),
      );
      if (values.length < 2 || values[0] === values[1]) return;
      log.push(`a chat pass learns "${values.join('" and "')}"`);
      await engineRecord(h.bus, h.ctx(), values.map((value) => ({ ...learned, value, provenance: 'extracted' as const })));
      count.passes += 1;
    } else if (what === 'forget' && open.length > 0) {
      const row = pick(open);
      log.push(`forget ${name(row)}`);
      await h.forget({ ids: [row.id] });
    } else if (what === 'fix' && shown.length > 0) {
      const row = pick(shown);
      const value = pick(VALUES[row.relation]!);
      const how = pick(['changed', 'together', 'never-right'] as const);
      if (how === 'never-right') {
        log.push(`fix ${name(row)} to "${value}", it was never right`);
        fixes.push((await fixWithReason(h, { id: row.id, relation: row.relation, value, reason: how })).undo);
      } else {
        // In a slot and without one, in any mix.
        const named = how === 'changed' ? [row] : shown.filter((one) => one === row || below(2) === 0);
        log.push(`fix ${named.map(name).join(' and ')} to "${value}"`);
        const out = await h.correct({ ids: named.map((one) => one.id), value });
        fixes.push(undoOf(out));
        if (named.length > 1) count.fixedTogether += 1;
        const current = new Map((await stored()).map((one) => [one.id, one]));
        for (const { id, replaced } of out.saved) {
          expect(current.get(id)!.until).toBeUndefined();
          for (const old of replaced) expect(current.get(old)!.closedBy).toBe(id);
        }
        expect(out.saved.flatMap((one) => one.replaced).sort()).toEqual(named.map((one) => one.id).sort());
      }
    } else if (what === 'undo a Forget' && forgotten.length > 0) {
      const row = pick(forgotten);
      log.push(`undo the Forget of ${name(row)}`);
      await h.unforget({ ids: [row.id] });
    } else if (what === 'undo a Fix' && fixes.length > 0) {
      log.push('undo the last Fix');
      await h.uncorrect(fixes.pop()!);
    } else {
      return;
    }
    const after = await stored();
    rowsAfter.set(new Date(now).toISOString(), after);
    if (!what.startsWith('undo')) return;
    for (const row of after) {
      const before = rows.find((one) => one.id === row.id)!;
      const isBack = row.until === undefined ? before.until !== undefined : isForgotten(before) && !isForgotten(row);
      if (isBack) broughtBack.set(row.id, now);
      if (isBack && row.until === undefined) backInUse.set(row.id, now);
    }
  };

  const erase = async (before: readonly ExportFact[]): Promise<void> => {
    log.push('sweep');
    await sweep();
    const after = await stored();
    const left = new Set(after.map((row) => row.id));
    const gone = before.filter((row) => !left.has(row.id));
    const why = (row: ExportFact): string => `${name(row)} in history ${seed}:\n${log.join('\n')}\n`;
    const disagree = (what: string, row: ExportFact): void => {
      if (!unsure.has(seed)) unsure.set(seed, `${what}: ${why(row)}`);
    };
    /** The Forgets that are gone now and can be about this row. */
    const forgets = (row: ExportFact) =>
      gone
        .filter((one) => isForgotten(one) && alike(one, row) && row.recordedAt <= one.until!)
        .map((one) => {
          const closer = wasAfter(one.until!, row.closedBy);
          return {
            at: Date.parse(one.until!),
            wasInUse: wasAfter(one.until!, row.id)!.until === undefined,
            closerWasForgotten: closer !== undefined && isForgotten(closer),
          };
        });

    expect(after).toEqual(before.filter((row) => left.has(row.id)));
    for (const row of gone) {
      expect(row.until, `erased while in use: ${why(row)}`).toBeDefined();
      if (isForgotten(row)) {
        expect(now - Date.parse(row.until!), why(row)).toBeGreaterThanOrEqual(KEEP_FORGOTTEN_DAYS * DAY);
      } else {
        const byForget = forgets(row).some(({ at, wasInUse }) => !wasInUse && (backInUse.get(row.id) ?? 0) <= at);
        // Accepted: what ended it was forgotten just then, and an Undo brought that back since. The rows don't say so.
        const replacedAgain = !byForget && forgets(row).some(({ closerWasForgotten }) => closerWasForgotten);
        if (!byForget && !replacedAgain) {
          disagree('erased, and nobody forgot it', row);
          if (!wronglyErased.has(seed)) wronglyErased.set(seed, why(row));
        }
        count.erased += 1;
        if (replacedAgain) count.replacedAgain += 1;
      }
    }
    for (const row of after.filter((one) => one.until !== undefined && !isForgotten(one))) {
      const over = forgets(row).filter((one) => !one.wasInUse);
      const back = broughtBack.get(row.id) ?? 0;
      if (over.some(({ at }) => at >= back)) disagree('left, and over at the Forget', row);
      if (over.length > 0) count.broughtBack += 1;
      else if (forgets(row).length > 0) count.inUse += 1;
    }
  };

  for (let step = 0; step < 34; step += 1) {
    wait(below(3) === 0 ? DAY * (1 + below(9)) : 60_000 * (1 + below(500)));
    if (below(8) === 0) {
      if (below(3) === 0) wait(31 * DAY);
      await erase(await stored());
    } else {
      log.push(new Date(now).toISOString());
      await change(await stored());
    }
  }
}

it('an erase takes what was over at the Forget, and nothing that was still in use', async () => {
  // 300 are too few for the rarest case counted below.
  for (let seed = 1; seed <= 500; seed += 1) {
    await live(seed);
    await harness!.teardown();
    harness = undefined;
  }
  // The rows can't always say whether a REPLACED memory was over at the Forget: limit 10 in the plan of the erase step,
  // docs/superpowers/plans/2026-12-29-erase-forgotten.md. That step's own code had 15 such histories in 3,000. Three of
  // the four that kept a memory wait on purpose, because erasing it would change what memory shows.
  // A bound, and no list of seeds: the ids are random, so a rare one doesn't always repeat. Usually it is 3.
  expect(unsure.size, [...unsure.values()].join('\n')).toBeLessThanOrEqual(6);
  expect(wronglyErased.size, [...wronglyErased.values()].join('\n')).toBeLessThanOrEqual(2);
  expect(count.fixedTogether).toBeGreaterThan(100);
  expect(count.passes).toBeGreaterThan(200);
  expect(count.erased).toBeGreaterThan(100);
  expect(count.inUse).toBeGreaterThan(10);
  expect(count.broughtBack).toBeGreaterThan(3);
  // Rare, and it has to stay so.
  expect(count.replacedAgain).toBeGreaterThan(0);
  expect(count.replacedAgain).toBeLessThan(3);
}, 120_000);
