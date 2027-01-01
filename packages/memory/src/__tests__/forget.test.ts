import type { AgentContext } from '@ax/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildFactsExport, type ExportFact } from '../export-render.js';
import { scanFacts } from '../facts-scan.js';
import { FACTS_SUPERSEDE_HOOK, MEMORY_FORGET_HOOK } from '../plugin.js';
import { goneAlong } from '../twins.js';
import {
  ALICE,
  BOB,
  engineRecord,
  fixWithReason,
  makeMemoryHarness,
  undoOf,
  type MemoryHarness,
} from './harness.js';

/**
 * Forget, when an older copy of the same fact exists.
 *
 * The engine keeps one current row per single-valued slot, and each new
 * mention closes the one before it. Retracting the current row re-opens the
 * one it had closed (TASK-448). That is right when the older row says
 * something else ("Boston" comes back when "Seattle" goes), and wrong when it
 * says the same thing: the person pressed Forget and the memory was still
 * there. Copies the slot rule never closes (another tier, no slot at all) are
 * the same bug. Over the REAL sqlite engine: the property is the two together.
 */

let harness: MemoryHarness | undefined;
afterEach(async () => {
  await harness?.teardown();
  harness = undefined;
});

interface Row {
  value: string;
  /** Day of September 2026 the value starts on. */
  day: number;
  slot?: string;
  relation?: string;
  about?: string;
  owner?: string;
  provenance?: 'extracted' | 'agent' | 'human';
  conversationId?: string;
  audience?: 'shared' | 'private';
}

/** Stores one row and returns its id. A `slot` doubles as the relation. */
async function put(h: MemoryHarness, row: Row, ctx: AgentContext = h.ctx()): Promise<string> {
  const { slot, relation = slot ?? 'note', about = `user:${ALICE}`, owner = ALICE } = row;
  const { records } = await engineRecord(h.bus, ctx, [
    {
      about,
      relation,
      value: row.value,
      when: `2026-09-${String(row.day).padStart(2, '0')}T00:00:00.000Z`,
      ...(slot !== undefined ? { slot } : {}),
      provenance: row.provenance ?? 'extracted',
      ownerUserId: owner,
      ...(row.conversationId !== undefined ? { conversationId: row.conversationId } : {}),
      ...(row.audience !== undefined ? { audience: row.audience } : {}),
    },
  ]);
  return records[0]!.id;
}

const lives = (
  h: MemoryHarness,
  value: string,
  day: number,
  provenance: Row['provenance'] = 'extracted',
): Promise<string> => put(h, { slot: 'lives_in', value, day, provenance });

/** Long enough for the next write to carry a later time. Two in one millisecond are in random order. */
const aMoment = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

async function active(h: MemoryHarness, ctx: AgentContext = h.ctx()): Promise<string[]> {
  return (await h.recall({ activeOnly: true, limit: 50 }, ctx)).statements.map((s) => s.value);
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

describe('Forget brings back an older value that only looks alike', () => {
  it.each([
    ['birthday', 'March 5, 1980', 'March 6, 1980'],
    ['role', 'Software Engineer', 'Senior Software Engineer'],
    ['role', 'Senior Software Engineer', 'Staff Software Engineer'],
    ['lives_in', '12 Oak Street, Portland, Oregon', '98 Pine Street, Portland, Oregon'],
    ['lives_in', 'Kansas City, Missouri', 'Kansas City, Kansas'],
    ['lives_in', 'San Francisco', 'South San Francisco'],
    ['works_at', 'Google', 'Google DeepMind'],
    ['timezone', 'US Pacific Time', 'US Eastern Time'],
  ])('%s: "%s", then "%s" by mistake', async (slot, right, wrong) => {
    harness = await makeMemoryHarness();
    await put(harness, { slot, value: right, day: 1 });
    const newest = await put(harness, { slot, value: wrong, day: 2 });

    await harness.forget({ ids: [newest] });
    expect(await active(harness)).toEqual([right]);
  });

  // A comma adds detail to a place or a date. Anywhere else it can start a list.
  it.each([
    ['language', 'English', 'English, Spanish'],
    ['pronouns', 'she/her', 'she/her, they/them'],
    ['works_at', 'Acme', 'Acme, Globex'],
    ['role', 'Designer', 'Designer, Manager'],
  ])('%s: "%s", then the list "%s" by mistake', async (slot, right, wrong) => {
    harness = await makeMemoryHarness();
    await put(harness, { slot, value: right, day: 1 });
    const newest = await put(harness, { slot, value: wrong, day: 2 });

    await harness.forget({ ids: [newest] });
    expect(await active(harness)).toEqual([right]);
  });

  // Only what the person named counts. If each closed copy widened the match,
  // the chain could walk from one value to a different one.
  it('a copy of a copy is not a copy', async () => {
    harness = await makeMemoryHarness();
    await lives(harness, 'Portland, Oregon', 1);
    await lives(harness, 'Portland', 2);
    const newest = await lives(harness, 'Portland, Maine', 3);

    await harness.forget({ ids: [newest] });
    expect(await active(harness)).toEqual(['Portland, Oregon']);
  });

  it("a shared agent: Bob's Forget leaves Alice's different value about the same person", async () => {
    harness = await makeMemoryHarness({}, { agent: { visibility: 'team' } });
    const alice = harness.ctx({ userId: ALICE });
    const bob = harness.ctx({ userId: BOB });
    const role = { slot: 'role', about: 'sarah_chen' };
    await put(harness, { ...role, value: 'Product Manager, Growth', day: 1, owner: ALICE }, alice);
    const mine = await put(
      harness,
      { ...role, value: 'Product Manager, Payments', day: 2, owner: BOB },
      bob,
    );

    await harness.forget({ ids: [mine] }, bob);
    expect(await active(harness, alice)).toEqual(['Product Manager, Growth']);
  });
});

describe('Forget finds the copies nothing had closed', () => {
  it.each([
    ['agent', 'extracted'],
    ['human', 'extracted'],
    ['human', 'agent'],
  ] as const)('a %s copy and a newer %s copy are both current', async (first, second) => {
    harness = await makeMemoryHarness();
    await lives(harness, 'Seattle', 1, first);
    await lives(harness, 'Seattle', 2, second);
    const [shown] = (await harness.recall({ profile: true, limit: 50 })).statements;

    await harness.forget({ ids: [shown!.id] });
    expect(await active(harness)).toEqual([]);
  });

  it('two chats saved the same thing in no slot', async () => {
    harness = await makeMemoryHarness();
    const allergy = { relation: 'allergic_to', value: 'penicillin' };
    await put(harness, { ...allergy, day: 1, conversationId: 'c1' });
    const newest = await put(harness, { ...allergy, day: 2, conversationId: 'c2' });

    await harness.forget({ ids: [newest] });
    expect(await active(harness)).toEqual([]);
  });

  it('a memory in no slot that says more than the forgotten one is left alone', async () => {
    harness = await makeMemoryHarness();
    await put(harness, { relation: 'likes', value: 'Thai, Italian and Greek food', day: 1 });
    const thai = await put(harness, { relation: 'likes', value: 'Thai', day: 2 });

    await harness.forget({ ids: [thai] });
    expect(await active(harness)).toEqual(['Thai, Italian and Greek food']);
  });

  it.each([
    ['allergic_to', 'penicillin', 'penicillin, amoxicillin'],
    ['has_child', 'Emma', 'Emma, Liam'],
  ])('%s: forgetting a list leaves the memory of its first item', async (relation, one, list) => {
    harness = await makeMemoryHarness();
    await put(harness, { relation, value: one, day: 1 });
    const wrong = await put(harness, { relation, value: list, day: 2 });

    await harness.forget({ ids: [wrong] });
    expect(await active(harness)).toEqual([one]);
  });

  it('from a turn other people can see, a private copy is not touched', async () => {
    harness = await makeMemoryHarness();
    const launch = { about: 'acme', relation: 'launch date', value: 'October 14' };
    await put(harness, { ...launch, day: 1, audience: 'private' });
    const shared = await put(harness, { ...launch, day: 2, audience: 'shared' });

    await harness.forget({ ids: [shared] }, harness.ctx({ audience: 'shared' }));
    expect(await active(harness)).toEqual(['October 14']);
  });

  it('the page was a moment old: a newer copy had just replaced the row named', async () => {
    harness = await makeMemoryHarness();
    const shown = await lives(harness, 'Seattle', 1);
    await lives(harness, 'Seattle', 2);

    await harness.forget({ ids: [shown] });
    expect(await active(harness)).toEqual([]);
  });

  it('a copy buried under hundreds of newer memories is found', async () => {
    harness = await makeMemoryHarness();
    await lives(harness, 'Seattle', 1, 'human');
    const newest = await lives(harness, 'Seattle', 2);
    await engineRecord(
      harness.bus,
      harness.ctx(),
      Array.from({ length: 250 }, (_, i) => ({
        about: `person_${i}`,
        relation: 'lives_in',
        value: `Town ${i}`,
        when: '2026-09-20T00:00:00.000Z',
        slot: 'lives_in',
        provenance: 'extracted' as const,
        ownerUserId: ALICE,
      })),
    );

    await harness.forget({ ids: [newest] });
    const { statements } = await harness.recall({ about: 'user', activeOnly: true, limit: 50 });
    expect(statements).toEqual([]);
  });

  it('a value forgotten earlier does not come back when the one after it is forgotten', async () => {
    harness = await makeMemoryHarness();
    await lives(harness, 'Seattle', 1);
    const boston = await lives(harness, 'Boston', 2);
    const newest = await lives(harness, 'Seattle', 3);

    await harness.forget({ ids: [newest] });
    expect(await active(harness)).toEqual(['Boston']);
    await harness.forget({ ids: [boston] });
    expect(await active(harness)).toEqual([]);
  });

  it.each(['extracted', 'human'] as const)('nor when the next one was never right (%s)', async (by) => {
    harness = await makeMemoryHarness();
    await lives(harness, 'Seattle', 1);
    const boston = await lives(harness, 'Boston', 2);
    const newest = await lives(harness, 'Seattle', 3, by);
    await harness.forget({ ids: [newest] });
    await aMoment();
    const denver = await fixWithReason(harness, { id: boston, relation: 'lives_in', value: 'Denver', reason: 'never-right' });
    expect(await active(harness)).toEqual(['Denver']);

    await harness.forget({ ids: [denver.id] });
    expect(await active(harness)).toEqual([]);
  });

  it('a stored row that makes no sense does not stop a Forget', async () => {
    harness = await makeMemoryHarness();
    const h = harness;
    const seattle = await lives(h, 'Seattle', 1);
    const real = h.bus.call.bind(h.bus);
    vi.spyOn(h.bus, 'call').mockImplementation((async (hook: string, ...rest: unknown[]) => {
      const out = await (real as (...a: unknown[]) => Promise<unknown>)(hook, ...rest);
      if (hook !== 'memory:facts:scan') return out;
      const page = out as { statements: unknown[] };
      return { ...page, statements: [null, { id: 'x', about: 'user', relation: 'lives_in' }, ...page.statements] };
    }) as never);

    await h.forget({ ids: [seattle] });
    expect(await active(h)).toEqual([]);
  });

  it('a memory with no words for what kind it is can still go', async () => {
    harness = await makeMemoryHarness();
    const id = await put(harness, { relation: '_', value: 'Seattle', day: 1 });

    await harness.forget({ ids: [id] });
    expect(await active(harness)).toEqual([]);
  });

  it('pressing Forget again finishes one that failed halfway', async () => {
    harness = await makeMemoryHarness();
    const h = harness;
    await lives(h, 'Seattle', 1);
    const newest = await lives(h, 'Seattle', 2);
    const real = h.bus.call.bind(h.bus);
    let closes = 0;
    const spy = vi.spyOn(h.bus, 'call').mockImplementation((async (hook: string, ...rest: unknown[]) => {
      if (hook === 'memory:facts:supersede' && ++closes === 2) throw new Error('store blip');
      return (real as (...a: unknown[]) => unknown)(hook, ...rest);
    }) as never);
    await expect(h.forget({ ids: [newest] })).rejects.toThrow('store blip');
    spy.mockRestore();
    expect(await active(h)).toEqual(['Seattle']);

    await h.forget({ ids: [newest] });
    expect(await active(h)).toEqual([]);
  });
});

describe('Forget says so when there is nothing left to forget', () => {
  const all = async (h: MemoryHarness): Promise<Map<string, ExportFact>> =>
    new Map((await scanFacts(h.bus, h.ctx(), {})).map((one) => [one.id, one]));

  /** All that a refusal says: what differs in one of them tells whose the memory is, or whether it was ever there. */
  const refusal = async (h: MemoryHarness, ids: string[]): Promise<string> => {
    const err: unknown = await h.forget({ ids }).then(() => expect.unreachable(), (e: unknown) => e);
    expect(err).toMatchObject({ code: 'not-in-use', plugin: '@ax/memory', hookName: MEMORY_FORGET_HOOK });
    const { stack: _stack, ...rest } = Object.getOwnPropertyDescriptors(err as Error);
    return JSON.stringify([String(err), rest]);
  };

  it('a chat had replaced it since the page was read', async () => {
    const h = (harness = await makeMemoryHarness());
    const boston = await lives(h, 'Boston', 1);
    const denver = await lives(h, 'Denver', 5);
    const before = await all(h);
    expect(before.get(boston)!.closedBy).toBe(denver);

    await refusal(h, [boston]);
    expect(await all(h)).toEqual(before);
    expect(await active(h)).toEqual(['Denver']);
  });

  it('in the same words for one replaced, never right, unknown or of someone else, and nothing is forgotten', async () => {
    const h = (harness = await makeMemoryHarness());
    const good = await put(h, { value: 'tea', day: 1 });
    const replaced = await lives(h, 'Boston', 1);
    await lives(h, 'Denver', 5);
    const wrong = await put(h, { slot: 'works_at', value: 'Acme', day: 1 });
    await h.bus.call(FACTS_SUPERSEDE_HOOK, h.ctx(), { ids: [wrong], neverTrue: true });
    const foreign = await put(h, { value: 'cocoa', day: 1, about: `user:${BOB}`, owner: BOB });
    const before = await all(h);

    const unknown = await refusal(h, ['no-such-memory']);
    for (const [what, bad] of Object.entries({ replaced, wrong, foreign })) {
      expect(unknown, what).not.toContain(bad);
      expect(await refusal(h, [bad]), what).toBe(unknown);
      expect(await refusal(h, [good, bad]), what).toBe(unknown);
    }
    expect(await all(h)).toEqual(before);
  });

  it('one forgotten before is forgotten: the answer to the first press may have got lost', async () => {
    const h = (harness = await makeMemoryHarness());
    const id = await lives(h, 'Boston', 1);
    await h.forget({ ids: [id] });
    const before = await all(h);

    expect(await h.forget({ ids: [id] })).toEqual({});
    expect(await all(h)).toEqual(before);
  });

  it('one replaced goes with the memory that says it again', async () => {
    const h = (harness = await makeMemoryHarness());
    const first = await lives(h, 'Boston', 1);
    await lives(h, 'Denver', 5);
    await lives(h, 'Boston', 9);

    expect(await h.forget({ ids: [first] })).toEqual({});
    expect(await active(h)).toEqual(['Denver']);
  });
});

describe('Undo puts everything back the way it was', () => {
  const history = async (h: MemoryHarness): Promise<unknown[]> =>
    (await h.recall({ activeOnly: false, limit: 50 })).statements.map((s) => [
      s.id,
      s.value,
      s.closure,
      s.until,
      s.closedBy,
    ]);

  it('the older copies are replaced again, not forgotten', async () => {
    harness = await makeMemoryHarness();
    await lives(harness, 'Boston', 1);
    await lives(harness, 'Seattle', 2);
    const newest = await lives(harness, 'Seattle', 3);
    const before = await history(harness);

    await harness.forget({ ids: [newest] });
    expect(await harness.unforget({ ids: [newest] })).toEqual({ restored: [newest] });
    expect(await history(harness)).toEqual(before);
  });

  it('copies in no slot come back too', async () => {
    harness = await makeMemoryHarness();
    const allergy = { relation: 'allergic_to', value: 'penicillin' };
    await put(harness, { ...allergy, day: 1 });
    const newest = await put(harness, { ...allergy, day: 2 });
    const before = await history(harness);

    await harness.forget({ ids: [newest] });
    await harness.unforget({ ids: [newest] });
    expect(await history(harness)).toEqual(before);
  });

  it('a copy forgotten earlier, on its own, stays forgotten', async () => {
    harness = await makeMemoryHarness();
    const first = await lives(harness, 'Seattle', 1);
    await harness.forget({ ids: [first] });
    await aMoment();
    const second = await lives(harness, 'Seattle', 2);
    const before = await history(harness);

    await harness.forget({ ids: [second] });
    await harness.unforget({ ids: [second] });
    expect(await history(harness)).toEqual(before);
  });

  it('a memory saved after it and forgotten on its own stays forgotten', async () => {
    harness = await makeMemoryHarness();
    const first = await lives(harness, 'Seattle', 1);
    await harness.forget({ ids: [first] });
    await aMoment();
    const second = await lives(harness, 'Seattle', 2);
    await harness.forget({ ids: [second] });

    await harness.unforget({ ids: [first] });
    const { statements } = await harness.recall({ activeOnly: false, limit: 50 });
    expect(statements.find((s) => s.id === first)!.closure).toBeUndefined();
    expect(statements.find((s) => s.id === second)!.closure).toBe('forgotten');
  });

  it('a copy fixed as never right since then stays never right', async () => {
    harness = await makeMemoryHarness();
    const h = harness;
    const older = await lives(h, 'Seattle', 1);
    await aMoment();
    const boston = await h.correct({ ids: [older], value: 'Boston' });
    await aMoment();
    const [newer] = (
      await engineRecord(h.bus, h.ctx(), [
        {
          about: `user:${ALICE}`,
          relation: 'lives_in',
          slot: 'lives_in',
          value: 'Seattle',
          when: new Date(Date.now() + 1000).toISOString(),
          provenance: 'extracted',
          ownerUserId: ALICE,
        },
      ])
    ).records;
    await aMoment();
    await h.forget({ ids: [newer!.id] });
    await aMoment();
    await h.uncorrect(undoOf(boston));
    await aMoment();
    await fixWithReason(h, { id: older, relation: 'lives_in', value: 'Denver', reason: 'never-right' });
    await aMoment();

    await h.unforget({ ids: [newer!.id] });
    const { statements } = await h.recall({ activeOnly: false, limit: 50 });
    expect(statements.find((s) => s.id === older)!.closure).toBe('retracted');
  });

  // What the Undo of a correction takes back is stored like a forgotten memory, and here it says the same.
  it.each([2, 4, 6])('a correction taken back %i seconds before the Forget stays taken back', async (seconds) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const h = (harness = await makeMemoryHarness());
      const old = await lives(h, 'Boston', 1);
      vi.advanceTimersByTime(60_000);
      const fixed = await h.correct({ ids: [old], value: 'Boston, Lincolnshire' });
      vi.advanceTimersByTime(3_000);
      await h.uncorrect(undoOf(fixed));
      const before = await history(h);
      vi.advanceTimersByTime(seconds * 1_000);

      await h.forget({ ids: [old] });
      vi.advanceTimersByTime(3_000);
      expect(await h.unforget({ ids: [old] })).toEqual({ restored: [old] });
      expect(await active(h)).toEqual(['Boston']);
      expect(await history(h)).toEqual(before);
    } finally {
      vi.useRealTimers();
    }
  });

  // The page still shows a memory that something newer has replaced since. Its
  // Forget takes the one that says it again, so its Undo has to bring that back.
  describe('also when the memory it was pressed on had been replaced', () => {
    /** Boston, then Denver, then Boston again: the first one is on the page. */
    async function saidAgain(h: MemoryHarness): Promise<{ first: string; again: string }> {
      const first = await lives(h, 'Boston', 1);
      await lives(h, 'Denver', 5);
      await aMoment();
      return { first, again: await lives(h, 'Boston', 9) };
    }
    const closureOf = async (h: MemoryHarness, id: string): Promise<unknown> =>
      (await h.recall({ activeOnly: false, limit: 50 })).statements.find((s) => s.id === id)!.closure;

    it('by another value, and said again twice', async () => {
      const h = (harness = await makeMemoryHarness());
      const { first } = await saidAgain(h);
      await lives(h, 'Boston, Massachusetts', 12);
      const before = await history(h);

      await h.forget({ ids: [first] });
      expect(await active(h)).toEqual(['Denver']);
      expect(await h.unforget({ ids: [first] })).toEqual({ restored: [first] });
      expect(await history(h)).toEqual(before);
      expect(await active(h)).toEqual(['Boston, Massachusetts']);
    });

    it('by a correction, in no slot', async () => {
      const h = (harness = await makeMemoryHarness());
      const tea = { relation: 'likes', value: 'tea' };
      const first = await put(h, { ...tea, day: 1 });
      await h.correct({ ids: [first], value: 'cider' });
      await put(h, { ...tea, day: 5 });
      await put(h, { ...tea, day: 6 });
      const before = await history(h);

      await h.forget({ ids: [first] });
      expect(await active(h)).toEqual(['cider']);
      expect(await h.unforget({ ids: [first] })).toEqual({ restored: [first] });
      expect(await history(h)).toEqual(before);
    });

    // Here the Forget closes the pressed one as well, a moment after the other.
    it('by one that says the same', async () => {
      const h = (harness = await makeMemoryHarness());
      const first = await lives(h, 'Boston', 1);
      await lives(h, 'Boston', 5);
      const before = await history(h);
      const real = h.bus.call.bind(h.bus);
      const spy = vi.spyOn(h.bus, 'call').mockImplementation((async (hook: string, ...rest: unknown[]) => {
        if (hook === FACTS_SUPERSEDE_HOOK) await aMoment();
        return (real as (...a: unknown[]) => unknown)(hook, ...rest);
      }) as never);
      await h.forget({ ids: [first] });
      spy.mockRestore();
      expect(await active(h)).toEqual([]);

      expect(await h.unforget({ ids: [first] })).toEqual({ restored: [first] });
      expect(await history(h)).toEqual(before);
    });

    it('but not a copy forgotten earlier, on its own, and a second press brings nothing more', async () => {
      const h = (harness = await makeMemoryHarness());
      const { first, again } = await saidAgain(h);
      await aMoment();
      await h.forget({ ids: [again] });
      await aMoment();
      await lives(h, 'Boston', 12);
      const before = await history(h);
      expect(await closureOf(h, again)).toBe('forgotten');

      await aMoment();
      await h.forget({ ids: [first] });
      expect(await h.unforget({ ids: [first] })).toEqual({ restored: [first] });
      expect(await history(h)).toEqual(before);

      expect(await h.unforget({ ids: [first] })).toEqual({ restored: [] });
      expect(await history(h)).toEqual(before);
    });

    // The other one was saved later and forgotten before, and this one was opened again after that. Only the time between tells.
    it.each(['itself', 'one that was replaced'])('nor when the last one was older, and in use again since (pressed on %s)', async (pressed) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        const h = (harness = await makeMemoryHarness());
        const minute = (): void => void vi.advanceTimersByTime(60_000);
        const tea = { relation: 'likes', value: 'tea' };
        const first = await put(h, { ...tea, day: 1 });
        minute();
        await h.correct({ ids: [first], value: 'cider' });
        const again = await put(h, { ...tea, day: 5 });
        minute();
        const cocoa = await h.correct({ ids: [again], value: 'cocoa' });
        const later = await put(h, { ...tea, day: 9 });
        minute();
        await h.forget({ ids: [later] });
        minute();
        await h.uncorrect(undoOf(cocoa));
        minute();
        const before = await history(h);
        expect((await active(h)).sort()).toEqual(['cider', 'tea']);

        const ids = [pressed === 'itself' ? again : first];
        await h.forget({ ids });
        minute();
        expect(await h.unforget({ ids })).toEqual({ restored: ids });
        expect(await history(h)).toEqual(before);

        // Now the last one forgotten is the other one.
        expect(await h.unforget({ ids })).toEqual({ restored: [] });
        expect(await history(h)).toEqual(before);
      } finally {
        vi.useRealTimers();
      }
    });

    it('nor anything when it has been said once more since', async () => {
      const h = (harness = await makeMemoryHarness());
      const { first } = await saidAgain(h);
      await h.forget({ ids: [first] });
      await aMoment();
      await lives(h, 'Boston', 12);
      const before = await history(h);

      expect(await h.unforget({ ids: [first] })).toEqual({ restored: [] });
      expect(await history(h)).toEqual(before);
    });

    it.each(['changed', 'never-right'] as const)('nor when that one was then fixed (%s)', async (reason) => {
      const h = (harness = await makeMemoryHarness());
      const { first } = await saidAgain(h);
      await h.forget({ ids: [first] });
      await aMoment();
      const id = await lives(h, 'Boston', 12);
      await aMoment();
      await fixWithReason(h, { id, relation: 'lives_in', value: 'Porto', reason });
      const before = await history(h);

      expect(await h.unforget({ ids: [first] })).toEqual({ restored: [] });
      expect(await history(h)).toEqual(before);
      expect(await active(h)).toEqual(['Porto']);
    });

    it('nor anything for one that is in use', async () => {
      const h = (harness = await makeMemoryHarness());
      const tea = { relation: 'likes', value: 'tea' };
      const first = await put(h, { ...tea, day: 1 });
      const cider = await h.correct({ ids: [first], value: 'cider' });
      await h.forget({ ids: [await put(h, { ...tea, day: 5 })] });
      await h.uncorrect(undoOf(cider));
      const before = await history(h);
      expect(await active(h)).toEqual(['tea']);

      expect(await h.unforget({ ids: [first] })).toEqual({ restored: [] });
      expect(await history(h)).toEqual(before);
    });

    it('and a newer value saved since stays the one in use', async () => {
      const h = (harness = await makeMemoryHarness());
      const { first, again } = await saidAgain(h);
      await h.forget({ ids: [first] });
      await lives(h, 'Seattle', 20);

      await h.unforget({ ids: [first] });
      expect(await active(h)).toEqual(['Seattle']);
      expect(await closureOf(h, again)).toBe('replaced');
    });

    it('several at once, each with its own', async () => {
      const h = (harness = await makeMemoryHarness());
      const { first } = await saidAgain(h);
      const cat = await put(h, { value: 'has a cat', day: 1 });
      const tea = { relation: 'likes', value: 'tea' };
      const oldTea = await put(h, { ...tea, day: 1 });
      await h.correct({ ids: [oldTea], value: 'cider' });
      await put(h, { ...tea, day: 5 });
      const before = await history(h);

      const ids = [oldTea, cat, first];
      await h.forget({ ids });
      expect((await active(h)).sort()).toEqual(['Denver', 'cider']);
      expect(await h.unforget({ ids: ['no-such-memory', ...ids, first] })).toEqual({ restored: ids });
      expect(await history(h)).toEqual(before);
    });
  });

  it('Fix, Forget, Undo the Forget, Undo the Fix', async () => {
    harness = await makeMemoryHarness();
    const old = await lives(harness, 'seattle', 1);
    const fixed = await harness.correct({ ids: [old], value: 'Seattle' });
    const ids = fixed.saved.map((one) => one.id);
    await harness.forget({ ids });
    await harness.unforget({ ids });
    await harness.uncorrect(undoOf(fixed));
    expect(await active(harness)).toEqual(['seattle']);
  });
});

/**
 * "Forget this" in the dialog. Someone corrected "Boston" to "Denver" and later
 * forgets that too. They want nothing there, and not the value they had already
 * said was wrong. What a chat had learned over an older value is another case:
 * there the older one was right, and comes back.
 */
describe('Forget of what a person had said instead takes the old value along', () => {
  const homes = async (h: MemoryHarness): Promise<unknown[]> =>
    (await h.recall({ activeOnly: false, limit: 50 })).statements
      .map((s) => [s.value, s.closure, s.closedBy, s.until])
      .sort();
  const correct = async (h: MemoryHarness, ids: string[], value: string): Promise<string[]> => {
    await aMoment();
    const { saved } = await h.correct({ ids, value });
    await aMoment();
    return saved.map(({ id }) => id);
  };

  /** As a chat does now, after what is there. */
  const learnNow = async (
    h: MemoryHarness,
    value: string,
    more: { about?: string; ownerUserId?: string; sourceRole?: 'user' | 'assistant' } = {},
  ): Promise<string> => {
    const { records } = await engineRecord(h.bus, h.ctx(), [
      { about: `user:${ALICE}`, relation: 'lives_in', slot: 'lives_in', value, when: new Date().toISOString(), ownerUserId: ALICE, ...more },
    ]);
    await aMoment();
    return records[0]!.id;
  };

  it('one correction, and Undo gives back exactly what was there', async () => {
    const h = (harness = await makeMemoryHarness());
    const denver = await correct(h, [await lives(h, 'Boston', 1)], 'Denver');
    const before = await homes(h);

    await h.forget({ ids: denver, correctedToo: true });
    expect(await active(h)).toEqual([]);
    expect(await h.unforget({ ids: denver })).toEqual({ restored: denver });
    expect(await homes(h)).toEqual(before);
    expect(await active(h)).toEqual(['Denver']);
  });

  it('corrected twice, by someone who says so each time', async () => {
    const h = (harness = await makeMemoryHarness());
    // The first was over something a chat had learned over something else.
    await lives(h, 'Austin', 1);
    await aMoment();
    const denver = await correct(h, [await lives(h, 'Boston', 2, 'agent')], 'Denver');
    const miami = await correct(h, denver, 'Miami');
    const before = await homes(h);

    await h.forget({ ids: miami, correctedToo: true });
    expect(await active(h)).toEqual([]);
    await h.unforget({ ids: miami });
    expect(await homes(h)).toEqual(before);
  });

  it('once the second correction is taken back, the first one takes along what it had replaced', async () => {
    const h = (harness = await makeMemoryHarness());
    const denver = await correct(h, [await lives(h, 'Boston', 1)], 'Denver');
    await aMoment();
    await h.uncorrect(undoOf(await h.correct({ ids: denver, value: 'Miami' })));
    expect(await active(h)).toEqual(['Denver']);
    await aMoment();
    const before = await homes(h);

    await h.forget({ ids: denver, correctedToo: true });
    expect(await active(h)).toEqual([]);
    await h.unforget({ ids: denver });
    expect(await homes(h)).toEqual(before);
  });

  it('after the Undo of the only correction there is nothing to take along', async () => {
    const h = (harness = await makeMemoryHarness());
    await lives(h, 'Austin', 1);
    await aMoment();
    const boston = await lives(h, 'Boston', 2);
    await aMoment();
    await h.uncorrect(undoOf(await h.correct({ ids: [boston], value: 'Denver' })));
    await aMoment();

    // A chat had learned Boston over Austin.
    await h.forget({ ids: [boston], correctedToo: true });
    expect(await active(h)).toEqual(['Austin']);
  });

  it('two at once, each in its own slot, and one in none', async () => {
    const h = (harness = await makeMemoryHarness());
    const ids = [
      await lives(h, 'Boston', 1),
      await put(h, { slot: 'works_at', value: 'Acme', day: 1 }),
      await put(h, { relation: 'commutes', value: 'by train', day: 1 }),
    ];
    const saved = await correct(h, ids, 'Globex, in Denver');
    const before = await homes(h);

    await h.forget({ ids: saved, correctedToo: true });
    expect(await active(h)).toEqual([]);
    await h.unforget({ ids: saved });
    expect(await homes(h)).toEqual(before);
  });

  it.each([
    ['once', ['boston.']],
    ['twice, so that the second one had closed the first', ['Boston', 'boston.']],
  ])('also what a chat said again meanwhile, %s, which their own word hid', async (_times, again) => {
    const h = (harness = await makeMemoryHarness());
    const denver = await correct(h, [await lives(h, 'Boston', 1)], 'Denver');
    for (const value of again) {
      await engineRecord(h.bus, h.ctx(), [
        { about: `user:${ALICE}`, relation: 'lives_in', slot: 'lives_in', value, when: new Date().toISOString(), ownerUserId: ALICE },
      ]);
      await aMoment();
    }
    expect(await active(h)).toEqual(['Denver']);
    const before = await homes(h);

    await h.forget({ ids: denver, correctedToo: true });
    expect(await active(h)).toEqual([]);
    await h.unforget({ ids: denver });
    expect(await homes(h)).toEqual(before);
  });

  it('but not something else a chat learned meanwhile', async () => {
    const h = (harness = await makeMemoryHarness());
    const denver = await correct(h, [await lives(h, 'Boston', 1)], 'Denver');
    await engineRecord(h.bus, h.ctx(), [
      { about: `user:${ALICE}`, relation: 'lives_in', slot: 'lives_in', value: 'Austin', when: new Date().toISOString(), ownerUserId: ALICE },
    ]);

    await h.forget({ ids: denver, correctedToo: true });
    expect(await active(h)).toEqual(['Austin']);
  });

  describe('nor anything else that is in use beside it, however much it is like the old value', () => {
    /** Forgets their word with the field: `stays` is in use before, after and after Undo, which gives back exactly what was there. */
    const forgetsOnly = async (h: MemoryHarness, theirs: string[], stays: string): Promise<void> => {
      expect((await active(h)).sort()).toEqual([stays, 'Denver'].sort());
      const before = await homes(h);
      await h.forget({ ids: theirs, correctedToo: true });
      expect(await active(h)).toEqual([stays]);
      await h.unforget({ ids: theirs });
      expect(await homes(h)).toEqual(before);
    };

    it.each([
      ['more', 'Boston', 'Boston, Massachusetts'],
      ['less', 'Boston, Massachusetts', 'Boston'],
    ])('the same place with %s detail, which a chat learned later', async (_what, old, later) => {
      const h = (harness = await makeMemoryHarness());
      const denver = await correct(h, [await lives(h, old, 1)], 'Denver');
      await learnNow(h, later);
      await forgetsOnly(h, denver, later);
    });

    it.each([
      ['', []],
      [', and that a chat had learned before that too', ['Boston', 'Austin']],
    ])('what was never right, and what they then said in a chat after all%s', async (_too, before) => {
      const h = (harness = await makeMemoryHarness());
      for (const value of before) await learnNow(h, value);
      const wrong = await learnNow(h, 'Boston');
      const { id } = await fixWithReason(h, { id: wrong, relation: 'lives_in', value: 'Denver', reason: 'never-right' });
      await aMoment();
      await learnNow(h, 'Boston', { sourceRole: 'user' });
      await forgetsOnly(h, [id], 'Boston');
    });

    it('what they had forgotten for itself, and that was saved again since', async () => {
      const h = (harness = await makeMemoryHarness());
      await h.forget({ ids: [await learnNow(h, 'Boston')] });
      await aMoment();
      const { id } = await h.remember({ about: 'user', relation: 'lives_in', value: 'Denver' });
      await aMoment();
      await learnNow(h, 'Boston');
      await forgetsOnly(h, [id], 'Boston');
    });

    it('on a shared agent, what someone else has said', async () => {
      const h = (harness = await makeMemoryHarness({}, { agent: { shared: true, members: new Set([BOB]) } }));
      const denver = await correct(h, [await learnNow(h, 'Boston', { about: 'priya' })], 'Denver');
      await learnNow(h, 'Boston, Massachusetts', { about: 'priya', ownerUserId: BOB, sourceRole: 'user' });
      await forgetsOnly(h, denver, 'Boston, Massachusetts');
    });
  });

  it('an Undo in the chat gives back the older one, also when they had forgotten the same once before', async () => {
    const h = (harness = await makeMemoryHarness());
    const denver = await correct(h, [await lives(h, 'Boston', 1)], 'Denver');
    // A chat says it too, and later the agent forgets it.
    await learnNow(h, 'Denver');
    await h.forget({ ids: denver });
    expect(await active(h)).toEqual(['Boston']);
    await aMoment();
    const { id } = await h.remember({ about: 'user', relation: 'lives_in', value: 'Denver' });
    await aMoment();

    await h.forget({ ids: [id] });
    expect(await active(h)).toEqual(['Boston']);
  });

  it('and also when it had been never right, and they then said it in a chat after all', async () => {
    const h = (harness = await makeMemoryHarness());
    const denver = await correct(h, [await lives(h, 'Boston', 1)], 'Denver');
    const miami = await learnNow(h, 'Miami');
    await h.forget({ ids: denver });
    await aMoment();
    await h.bus.call(FACTS_SUPERSEDE_HOOK, h.ctx(), { ids: [miami], neverTrue: true });
    expect(await active(h)).toEqual(['Boston']);
    await aMoment();
    const again = await learnNow(h, 'Miami', { sourceRole: 'user' });
    expect(await active(h)).toEqual(['Miami']);

    await h.forget({ ids: [again] });
    expect(await active(h)).toEqual(['Boston']);
  });

  it('pressed on what says the same, it goes by the word of the person that goes with it', async () => {
    const h = (harness = await makeMemoryHarness());
    const early = await lives(h, 'Denver', 1);
    await aMoment();
    await lives(h, 'Boston', 2);
    await aMoment();
    await h.remember({ about: 'user', relation: 'lives_in', value: 'Denver, Colorado' });
    await aMoment();

    await h.forget({ ids: [early], correctedToo: true });
    expect(await active(h)).toEqual([]);
    await h.unforget({ ids: [early] });
    expect(await active(h)).toEqual(['Denver, Colorado']);
  });

  it.each([
    ['"Forget this"', { correctedToo: true as const }],
    ['the agent, or an Undo in the chat', {}],
  ])('a chat had learned something beside it, and that is forgotten later: the old value stays gone, %s', async (_name, more) => {
    const h = (harness = await makeMemoryHarness());
    const denver = await correct(h, [await lives(h, 'Boston', 1)], 'Denver');
    // Once more the old one, which nobody sees, and then something new.
    await learnNow(h, 'Boston');
    const miami = await learnNow(h, 'Miami');
    await h.forget({ ids: denver, correctedToo: true });
    expect(await active(h)).toEqual(['Miami']);
    await aMoment();
    const before = await homes(h);

    await h.forget({ ids: [miami], ...more });
    expect(await active(h)).toEqual([]);
    await h.unforget({ ids: [miami] });
    expect(await homes(h)).toEqual(before);
  });

  it('nor does it come back when what lies over it goes along with another word of theirs', async () => {
    const h = (harness = await makeMemoryHarness());
    const austin = await correct(h, [await lives(h, 'Boston', 1)], 'Austin');
    await h.forget({ ids: austin, correctedToo: true });
    await aMoment();
    const denver = await correct(h, [await learnNow(h, 'Miami')], 'Denver');
    await learnNow(h, 'Boston');
    await h.forget({ ids: denver, correctedToo: true });
    expect(await active(h)).toEqual(['Boston']);
    // From the list. Now Boston is what they had corrected to Austin again, and Miami is under it.
    await h.unforget({ ids: austin });
    expect(await active(h)).toEqual(['Austin']);
    const before = await homes(h);

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
    try {
      await h.forget({ ids: austin, correctedToo: true });
    } finally {
      vi.useRealTimers();
    }
    expect(await active(h)).toEqual([]);
    const rows = await scanFacts(h.bus, h.ctx(), {});
    expect([...goneAlong(rows)].map(({ value }) => value).sort()).toEqual(['Boston', 'Boston', 'Miami']);
    await h.unforget({ ids: austin });
    expect(await homes(h)).toEqual(before);
  });

  it('all of it at once, and only what the chat had learned is brought back: not what they had said before', async () => {
    const h = (harness = await makeMemoryHarness());
    const boston = await h.remember({ about: 'user', relation: 'lives_in', value: 'Boston' });
    const denver = await correct(h, [boston.id], 'Denver');
    const miami = await learnNow(h, 'Miami');
    await h.forget({ ids: [...denver, miami], correctedToo: true });
    expect(await active(h)).toEqual([]);

    await h.unforget({ ids: [miami] });
    expect(await active(h)).toEqual(['Miami']);
    await h.unforget({ ids: denver });
    expect((await active(h)).sort()).toEqual(['Denver', 'Miami']);
  });

  it('what was in use again before a chat learned something over it comes back with that', async () => {
    const h = (harness = await makeMemoryHarness());
    const denver = await correct(h, [await lives(h, 'Boston', 1)], 'Denver');
    // Without the field: Boston is in use, and a chat learns Miami over it.
    await h.forget({ ids: denver });
    await aMoment();
    const miami = await learnNow(h, 'Miami');

    await h.forget({ ids: [miami], correctedToo: true });
    expect(await active(h)).toEqual(['Boston']);
  });

  it('what a chat had learned over an older value still brings that back', async () => {
    const h = (harness = await makeMemoryHarness());
    await lives(h, 'Boston', 1);
    await aMoment();
    const wrong = await lives(h, 'Denver', 2, 'agent');

    await h.forget({ ids: [wrong], correctedToo: true });
    expect(await active(h)).toEqual(['Boston']);
  });

  it('without the field nothing is different: the older one is in use again', async () => {
    const h = (harness = await makeMemoryHarness());
    const denver = await correct(h, [await lives(h, 'Boston', 1)], 'Denver');

    await h.forget({ ids: denver });
    expect(await active(h)).toEqual(['Boston']);
    // And it isn't taken for part of that Forget when it goes by itself, later.
    const boston = (await scanFacts(h.bus, h.ctx(), {})).find((row) => row.value === 'Boston')!;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 60_000);
      await h.forget({ ids: [boston.id], correctedToo: true });
    } finally {
      vi.useRealTimers();
    }
    await h.unforget({ ids: denver });
    const now = await scanFacts(h.bus, h.ctx(), {});
    expect(now.find((row) => row.id === boston.id)).toMatchObject({ value: 'Boston', until: expect.any(String) });
    expect(now.find((row) => row.id === boston.id)!.closedBy).toBeUndefined();
  });

  it('pressing it again finishes one that failed halfway', async () => {
    const h = (harness = await makeMemoryHarness());
    const denver = await correct(h, [await lives(h, 'Boston', 1)], 'Denver');
    const call = h.bus.call.bind(h.bus);
    let calls = 0;
    const spy = vi.spyOn(h.bus, 'call').mockImplementation((async (hook: string, ctx: AgentContext, input: unknown) => {
      if (hook === FACTS_SUPERSEDE_HOOK && (calls += 1) === 2) throw new Error('the store is down');
      return call(hook, ctx, input);
    }) as typeof h.bus.call);
    await expect(h.forget({ ids: denver, correctedToo: true })).rejects.toThrow('the store is down');
    spy.mockRestore();
    expect(await active(h)).toEqual(['Boston']);

    await h.forget({ ids: denver, correctedToo: true });
    expect(await active(h)).toEqual([]);
  });

  it('the files an agent reads have neither, and after Undo both, the old one as over', async () => {
    const h = (harness = await makeMemoryHarness());
    const denver = await correct(h, [await lives(h, 'Boston', 1)], 'Denver');
    const files = async (): Promise<string> =>
      [...buildFactsExport(await scanFacts(h.bus, h.ctx(), {}), { userId: ALICE, visibility: 'personal' }).values()].join('\n');
    const before = await files();
    expect(before).toMatch(/Boston.*\(until /);

    await h.forget({ ids: denver, correctedToo: true });
    expect(await files()).not.toMatch(/Boston|Denver/);
    await h.unforget({ ids: denver });
    expect(await files()).toBe(before);
  });

  it.each([false, 'true', 1, null, {}])('refuses %j instead of true, and forgets nothing', async (correctedToo) => {
    const h = (harness = await makeMemoryHarness());
    const boston = await lives(h, 'Boston', 1);
    await expect(h.forget({ ids: [boston], correctedToo } as never)).rejects.toMatchObject({ code: 'invalid-payload' });
    expect(await active(h)).toEqual(['Boston']);
  });
});
