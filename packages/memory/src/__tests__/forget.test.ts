import { afterEach, describe, expect, it } from 'vitest';

import { ALICE, engineRecord, makeMemoryHarness, type MemoryHarness } from './harness.js';

/**
 * Forget, when an older copy of the same fact exists.
 *
 * The engine keeps one current row per single-valued slot, and each new
 * mention closes the one before it. Retracting the current row re-opens the
 * one it had closed (TASK-448). That is right when the older row says
 * something else ("Boston" comes back when "Seattle" goes), and wrong when it
 * says the same thing: the person pressed Forget and the memory was still
 * there. Over the REAL sqlite engine: the property is the two together.
 */

let harness: MemoryHarness | undefined;
afterEach(async () => {
  await harness?.teardown();
  harness = undefined;
});

/** Saves one `lives_in` row and returns its id. Each call is newer than the last. */
async function lives(
  h: MemoryHarness,
  value: string,
  day: number,
  provenance: 'extracted' | 'agent' = 'extracted',
): Promise<string> {
  const { records } = await engineRecord(h.bus, h.ctx(), [
    {
      about: `user:${ALICE}`,
      relation: 'lives_in',
      value,
      when: `2026-09-${String(day).padStart(2, '0')}T00:00:00.000Z`,
      slot: 'lives_in',
      provenance,
      ownerUserId: ALICE,
    },
  ]);
  return records[0]!.id;
}

async function active(h: MemoryHarness): Promise<string[]> {
  return (await h.recall({ activeOnly: true, limit: 50 })).statements.map((s) => s.value);
}

describe('Forget when older copies of the same fact exist', () => {
  it('forgets every older copy too, however many there are', async () => {
    harness = await makeMemoryHarness();
    await lives(harness, 'Seattle', 1);
    await lives(harness, 'seattle', 2);
    await lives(harness, 'Seattle, Washington', 3);
    const newest = await lives(harness, 'Seattle', 4, 'agent');
    expect(await active(harness)).toEqual(['Seattle']);

    await harness.forget({ ids: [newest] });
    expect(await active(harness)).toEqual([]);
  });

  it('an older, different value still comes back', async () => {
    harness = await makeMemoryHarness();
    await lives(harness, 'Boston', 1);
    await lives(harness, 'Seattle', 2);
    const newest = await lives(harness, 'Seattle', 3);

    await harness.forget({ ids: [newest] });
    expect(await active(harness)).toEqual(['Boston']);
  });

  it('Undo brings the memory back once', async () => {
    harness = await makeMemoryHarness();
    await lives(harness, 'Seattle', 1);
    const newest = await lives(harness, 'Seattle', 2);

    await harness.forget({ ids: [newest] });
    await harness.unforget({ ids: [newest] });
    expect(await active(harness)).toEqual(['Seattle']);
  });
});
