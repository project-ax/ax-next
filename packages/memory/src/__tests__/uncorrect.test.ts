import { afterEach, describe, expect, it, vi } from 'vitest';

import { FACTS_RECORD_HOOK, FACTS_REVERT_HOOK, MEMORY_UNCORRECT_HOOK } from '../plugin.js';
import { MEMORIES_IN_A_SENTENCE_MAX, type MemoryStatement, type MemoryUncorrectInput } from '../types.js';
import {
  ALICE,
  aMoment,
  BOB,
  engineRecall,
  engineRecord,
  fixWithReason,
  makeMemoryHarness,
  undoOf,
  type MemoryHarness,
} from './harness.js';

let harness: MemoryHarness | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await harness?.teardown();
  harness = undefined;
});

/**
 * `memory:uncorrect`: Undo for a correction. It must put memory back exactly
 * where it was, whatever the correction replaced, over the REAL sqlite engine:
 * the property is the two plugins together. All data is made up.
 */

const JAN = '2025-01-01T00:00:00.000Z';
const JUN = '2025-06-01T00:00:00.000Z';

type Row = Parameters<typeof engineRecord>[2][number];

const row = (relation: string, value: string, more: Partial<Row> = {}): Row => ({
  about: `user:${ALICE}`,
  relation,
  value,
  when: JUN,
  provenance: 'agent',
  ownerUserId: ALICE,
  ...more,
});

async function history(h: MemoryHarness): Promise<Map<string, MemoryStatement>> {
  const { statements } = await h.recall({ about: 'user', activeOnly: false, limit: 50 });
  return new Map(statements.map((s) => [s.id, s]));
}

/** Everything a person could see: History, the active list, the profile pick. */
async function snapshot(h: MemoryHarness) {
  const rows = await history(h);
  const active = (await h.recall({ about: 'user', limit: 50 })).statements.map((s) => s.id).sort();
  const profile = (await h.recall({ profile: true, limit: 100 })).statements.map((s) => s.id);
  return { rows, active, profile };
}

/** Memory is as it was `before`, and what the correction saved is there as something taken back. */
async function expectUndone(
  h: MemoryHarness,
  before: Awaited<ReturnType<typeof snapshot>>,
  saved: MemoryUncorrectInput['saved'],
): Promise<void> {
  const after = await snapshot(h);
  expect(after.active).toEqual(before.active);
  expect(after.profile).toEqual(before.profile);
  // Every row that existed reads back EXACTLY as it did: whose word it is, how
  // it was closed, and by what.
  for (const [id, one] of before.rows) expect(after.rows.get(id)).toEqual(one);
  expect(after.rows.size).toBe(before.rows.size + saved.length);
  for (const { id } of saved) {
    expect(after.rows.get(id)).toMatchObject({ closure: 'forgotten' });
    expect(after.rows.get(id)).not.toHaveProperty('closedBy');
  }
}

/** What a correction names, and what is there beside it. */
const CASES: ReadonlyArray<readonly [what: string, named: Row[], others: Row[]]> = [
  ['one in a slot', [row('lives_in', 'Seattle', { slot: 'lives_in' })], [row('lives_in', 'Boston', { slot: 'lives_in', when: JAN })]],
  ['one without a slot', [row('likes', 'tea')], [row('likes', 'coffee')]],
  ['two without a slot', [row('likes', 'tea'), row('drinks', 'tea in the morning')], [row('likes', 'coffee')]],
  [
    'two slots',
    [row('works_at', 'Fellside', { slot: 'works_at' }), row('role', 'operations lead', { slot: 'role' })],
    [row('works_at', 'Northgate', { slot: 'works_at', when: JAN })],
  ],
  [
    'two in one slot',
    [
      row('lives_in', 'Seattle', { slot: 'lives_in', provenance: 'human' }),
      row('based_in', 'Tacoma', { slot: 'lives_in', provenance: 'extracted' }),
    ],
    [],
  ],
  [
    'two slots, and two without one',
    [
      row('runs', 'operations'),
      row('works_at', 'Fellside', { slot: 'works_at' }),
      row('role', 'operations lead', { slot: 'role' }),
      row('reports_to', 'Dana'),
    ],
    [row('likes', 'coffee')],
  ],
];

async function corrected(h: MemoryHarness, named: Row[], others: Row[]) {
  // Each in a call of its own, as they get in, and never two in one millisecond: those have no order.
  const store = async (one: Row): Promise<string> => {
    const { records } = await engineRecord(h.bus, h.ctx(), [one]);
    await aMoment();
    return records[0]!.id;
  };
  for (const one of others) await store(one);
  const ids: string[] = [];
  for (const one of named) ids.push(await store(one));
  const before = await snapshot(h);
  expect(before.active).toEqual(expect.arrayContaining(ids));
  const { saved } = undoOf(await h.correct({ ids, value: 'COO at Fellside' }));
  // It did something visible, or the test proves nothing.
  const during = await snapshot(h);
  expect(during.active).toEqual(expect.arrayContaining(saved.map((one) => one.id)));
  for (const id of ids) expect(during.active).not.toContain(id);
  return { ids, before, saved };
}

describe('memory:uncorrect', () => {
  it.each(CASES)('%s: brings back every one, exactly as it was, and a second Undo does nothing', async (_what, named, others) => {
    const h = (harness = await makeMemoryHarness());
    const { before, saved } = await corrected(h, named, others);

    expect(await h.uncorrect({ saved })).toEqual({ undone: true });
    await expectUndone(h, before, saved);

    const once = await snapshot(h);
    expect(await h.uncorrect({ saved })).toEqual({ undone: false });
    expect(await snapshot(h)).toEqual(once);
  });

  // `memory_fix` still says so, and its Undo comes through here.
  it.each([
    ['in a slot', row('lives_in', 'Seattle', { slot: 'lives_in' })],
    ['without one', row('likes', 'tea')],
  ])('one that was marked never right, %s', async (_where, old) => {
    const h = (harness = await makeMemoryHarness());
    const { id } = (await engineRecord(h.bus, h.ctx(), [old])).records[0]!;
    const before = await snapshot(h);
    const fix = await fixWithReason(h, { id, relation: old.relation, value: 'Denver', reason: 'never-right' });
    expect((await history(h)).get(id)!.closure).toBe('retracted');

    expect(await h.uncorrect(fix.undo)).toEqual({ undone: true });
    await expectUndone(h, before, fix.undo.saved);
  });

  it('writes nothing new, and asks the store once for each, with the scope of the person', async () => {
    const h = (harness = await makeMemoryHarness());
    const { ids, saved } = await corrected(h, CASES[3]![1], CASES[3]![2]);
    const spy = vi.spyOn(h.bus, 'call');
    await h.uncorrect({ saved });
    expect(spy.mock.calls.map(([hook]) => hook)).not.toContain(FACTS_RECORD_HOOK);
    expect(spy.mock.calls.filter(([hook]) => hook === FACTS_REVERT_HOOK).map(([, , input]) => input)).toEqual([
      { id: saved[0]!.id, restore: [ids[0]], ownerUserId: ALICE },
      { id: saved[1]!.id, restore: [ids[1]], ownerUserId: ALICE },
    ]);
  });

  it('one of two was changed since: the other is still undone', async () => {
    const h = (harness = await makeMemoryHarness());
    const { ids, saved } = await corrected(h, CASES[3]![1], CASES[3]![2]);
    const again = await h.correct({ ids: [saved[0]!.id], value: 'Northgate' });

    expect(await h.uncorrect({ saved })).toEqual({ undone: true });
    const { active } = await snapshot(h);
    expect(active).toEqual([again.saved[0]!.id, ids[1]!].sort());
    expect(await h.uncorrect({ saved })).toEqual({ undone: false });
  });

  it('that stopped halfway is finished by pressing it again', async () => {
    const h = (harness = await makeMemoryHarness());
    const { before, saved } = await corrected(h, CASES[3]![1], CASES[3]![2]);
    const real = h.bus.call.bind(h.bus);
    let calls = 0;
    vi.spyOn(h.bus, 'call').mockImplementation(async (name, ctx, input) => {
      if (name === FACTS_REVERT_HOOK && ++calls === 2) throw new Error('the store is away');
      return real(name, ctx, input);
    });
    await expect(h.uncorrect({ saved })).rejects.toThrow('the store is away');
    vi.restoreAllMocks();
    expect(await h.uncorrect({ saved })).toEqual({ undone: true });
    await expectUndone(h, before, saved);
  });

  it("on a personal agent, cannot undo somebody else's", async () => {
    const h = (harness = await makeMemoryHarness());
    const theirs = { about: `user:${BOB}`, ownerUserId: BOB };
    const { records } = await engineRecord(h.bus, h.ctx(), [
      row('likes', 'tea', { ...theirs, when: JAN }),
      row('likes', 'green tea', { ...theirs, provenance: 'human' }),
    ]);
    const [old, fixed] = records.map((one) => one.id) as [string, string];
    await h.bus.call('memory:facts:supersede', h.ctx(), { ids: [old], by: fixed });

    expect(await h.uncorrect({ saved: [{ id: fixed, replaced: [old] }] })).toEqual({ undone: false });
    const { statements } = await engineRecall(h.bus, h.ctx(), { limit: 10, activeOnly: false });
    const rows = new Map(statements.map((one) => [one.id, one]));
    expect(rows.get(fixed)!.until).toBeUndefined();
    expect(rows.get(old)).toMatchObject({ closedBy: fixed });
  });

  it.each<[string, unknown]>([
    ['nothing', undefined],
    ['no list', {}],
    ['an empty list', { saved: [] }],
    ['something else than a list', { saved: { id: 'x', replaced: ['y'] } }],
    ['an entry that is nothing', { saved: [null] }],
    ['a blank id', { saved: [{ id: ' ', replaced: ['y'] }] }],
    ['no id', { saved: [{ replaced: ['y'] }] }],
    ['no replaced', { saved: [{ id: 'x' }] }],
    ['an empty replaced', { saved: [{ id: 'x', replaced: [] }] }],
    ['a replaced that is no list', { saved: [{ id: 'x', replaced: 'y' }] }],
    ['a blank one among the replaced', { saved: [{ id: 'x', replaced: ['y', ''] }] }],
    ['a second entry that is no good', { saved: [{ id: 'x', replaced: ['y'] }, { id: 'z', replaced: [7] }] }],
    ['too many entries', { saved: Array.from({ length: MEMORIES_IN_A_SENTENCE_MAX + 1 }, (_, i) => ({ id: `x${i}`, replaced: ['y'] })) }],
    ['too many replaced', { saved: [{ id: 'x', replaced: Array.from({ length: MEMORIES_IN_A_SENTENCE_MAX + 1 }, (_, i) => `y${i}`) }] }],
    ['the old shape', { id: 'x', restore: 'y' }],
    ['a field too many', { saved: [{ id: 'x', replaced: ['y'] }], restore: 'y' }],
    ['a privilege field', { saved: [{ id: 'x', replaced: ['y'] }], ownerUserId: ALICE }],
    ['the values as well', { saved: [{ id: 'x', value: 'Denver', replaced: ['y'] }] }],
    ['one inside an entry', { saved: [{ id: 'x', replaced: ['y'], ownerUserId: BOB }] }],
  ])('refuses %s as invalid-payload, before the store is asked', async (_label, payload) => {
    const h = (harness = await makeMemoryHarness());
    const spy = vi.spyOn(h.bus, 'call');
    await expect(h.bus.call(MEMORY_UNCORRECT_HOOK, h.ctx(), payload)).rejects.toMatchObject({
      code: 'invalid-payload',
    });
    expect(spy.mock.calls.map(([hook]) => hook)).not.toContain(FACTS_REVERT_HOOK);
  });
});
