import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ExportFact } from '../export-render.js';
import { scanFacts } from '../facts-scan.js';
import { FACTS_RECORD_HOOK, FACTS_REVERT_HOOK, FACTS_SUPERSEDE_HOOK, MEMORY_CORRECT_HOOK } from '../plugin.js';
import { MEMORIES_IN_A_SENTENCE_MAX, type MemoryCorrectOutput } from '../types.js';
import { ALICE, aMoment, BOB, engineRecord, makeMemoryHarness, undoOf, type MemoryHarness } from './harness.js';

/**
 * `memory:correct`: what a person says instead of one or more memories. Over
 * the REAL sqlite engine: which memories are closed, and by what, is the two
 * plugins together. All data is made up.
 */

let harness: MemoryHarness | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await harness?.teardown();
  harness = undefined;
});

const DAY = 24 * 60 * 60 * 1000;
const JAN = '2025-01-01T00:00:00.000Z';
const JUN = '2025-06-01T00:00:00.000Z';
const nextWeek = (): string => new Date(Date.now() + 7 * DAY).toISOString();

type Row = Parameters<typeof engineRecord>[2][number];

/** One the agent noted about Alice, unless said otherwise. */
const row = (relation: string, value: string, more: Partial<Row> = {}): Row => ({
  about: `user:${ALICE}`,
  relation,
  value,
  when: JAN,
  provenance: 'agent',
  ownerUserId: ALICE,
  ...more,
});

/** Each in a call of its own, as they get in, and never two in one millisecond: those have no order. */
async function store(h: MemoryHarness, ...rows: Row[]): Promise<string[]> {
  const ids: string[] = [];
  for (const one of rows) {
    ids.push((await engineRecord(h.bus, h.ctx(), [one])).records[0]!.id);
    await aMoment();
  }
  return ids;
}

/** Every row there is, whoever's it is. */
async function all(h: MemoryHarness): Promise<Map<string, ExportFact>> {
  return new Map((await scanFacts(h.bus, h.ctx(), {})).map((one) => [one.id, one]));
}

async function open(h: MemoryHarness): Promise<string[]> {
  return [...(await all(h)).values()].filter((one) => one.until === undefined).map((one) => one.id).sort();
}

/** The engine writes a call makes, in order. */
function writes(h: MemoryHarness): () => Array<[string, unknown]> {
  const spy = vi.spyOn(h.bus, 'call');
  const hooks = [FACTS_RECORD_HOOK, FACTS_SUPERSEDE_HOOK, FACTS_REVERT_HOOK];
  return () => spy.mock.calls.filter(([hook]) => hooks.includes(hook)).map(([hook, , input]) => [hook, input]);
}

/** Fail the next call of `hook`. With `late`, only once its work is done. */
function breakOnce(h: MemoryHarness, hook: string, { late = false } = {}): void {
  const real = h.bus.call.bind(h.bus);
  let done = false;
  vi.spyOn(h.bus, 'call').mockImplementation(async (name, ctx, input) => {
    if (name !== hook || done) return real(name, ctx, input);
    done = true;
    if (late) await real(name, ctx, input);
    throw new Error('the store is away');
  });
}

const ids = (out: MemoryCorrectOutput): string[] => out.saved.map((one) => one.id);

describe('memory:correct', () => {
  it('one memory', async () => {
    const h = (harness = await makeMemoryHarness());
    const [old] = await store(h, row('drives', 'a Civic'));

    const out = await h.correct({ ids: [old!], value: ' a Tesla ' });

    expect(out).toEqual({ saved: [{ id: expect.any(String), value: 'a Tesla', replaced: [old] }] });
    const rows = await all(h);
    const saved = rows.get(ids(out)[0]!)!;
    expect(saved).toMatchObject({
      about: `user:${ALICE}`,
      relation: 'drives',
      value: 'a Tesla',
      provenance: 'human',
      ownerUserId: ALICE,
    });
    expect(saved.until).toBeUndefined();
    expect(rows.get(old!)).toMatchObject({ value: 'a Civic', provenance: 'agent', closedBy: saved.id });
    expect(rows.size).toBe(2);
  });

  it('two without a slot', async () => {
    const h = (harness = await makeMemoryHarness());
    const olds = await store(
      h,
      row('allergic_to', 'peanuts', { when: JAN }),
      row('avoids', 'peanut butter', { when: JUN }),
    );

    const out = await h.correct({ ids: olds, value: 'cashews' });

    expect(out).toEqual({ saved: [{ id: expect.any(String), value: 'cashews', replaced: olds }] });
    const rows = await all(h);
    const [id] = ids(out);
    // The words of the newest one, whichever was named first.
    expect(rows.get(id!)).toMatchObject({ relation: 'avoids', value: 'cashews' });
    for (const old of olds) expect(rows.get(old)!.closedBy).toBe(id);
    expect(await open(h)).toEqual([id]);
  });

  it('two slots', async () => {
    const h = (harness = await makeMemoryHarness());
    const [work, role] = await store(
      h,
      row('works_at', 'Fellside', { slot: 'works_at' }),
      row('role', 'operations lead', { slot: 'role' }),
    );

    const out = await h.correct({ ids: [work!, role!], value: 'COO at Fellside' });

    expect(out.saved).toEqual([
      { id: expect.any(String), value: 'COO at Fellside', replaced: [work] },
      { id: expect.any(String), value: 'COO at Fellside', replaced: [role] },
    ]);
    const rows = await all(h);
    const [first, second] = ids(out);
    expect(rows.get(first!)).toMatchObject({ relation: 'works_at', slot: 'works_at', provenance: 'human' });
    expect(rows.get(second!)).toMatchObject({ relation: 'role', slot: 'role', provenance: 'human' });
    expect(rows.get(work!)!.closedBy).toBe(first);
    expect(rows.get(role!)!.closedBy).toBe(second);
    expect(await open(h)).toEqual([first!, second!].sort());
  });

  it('two in one slot, and one without: one new memory, in the slot', async () => {
    const h = (harness = await makeMemoryHarness());
    // The person's own stands beside what a chat said later: that can't close it.
    const [theirs, heard, loose] = await store(
      h,
      row('lives_in', 'Seattle', { slot: 'lives_in', provenance: 'human' }),
      row('based_in', 'Tacoma', { slot: 'lives_in', when: JUN, provenance: 'extracted' }),
      row('has_flat_in', 'Seattle', { when: nextWeek() }),
    );
    expect(await open(h)).toEqual([theirs!, heard!, loose!].sort());

    const out = await h.correct({ ids: [loose!, theirs!, heard!], value: 'Denver' });

    expect(out.saved).toEqual([{ id: expect.any(String), value: 'Denver', replaced: [loose, theirs, heard] }]);
    const rows = await all(h);
    const [id] = ids(out);
    expect(rows.get(id!)).toMatchObject({ relation: 'based_in', slot: 'lives_in' });
    for (const old of [theirs!, heard!, loose!]) expect(rows.get(old)!.closedBy).toBe(id);
    expect(await open(h)).toEqual([id]);
  });

  it('two subjects with the same slot: one new memory for each', async () => {
    const h = (harness = await makeMemoryHarness());
    const olds = await store(
      h,
      row('lives_in', 'Seattle', { about: 'priya', slot: 'lives_in' }),
      row('lives_in', 'Seattle', { about: 'tomas', slot: 'lives_in' }),
    );
    const out = await h.correct({ ids: olds, value: 'Denver' });
    expect(out.saved.map((one) => one.replaced)).toEqual(olds.map((id) => [id]));
    const rows = await all(h);
    expect(ids(out).map((id) => rows.get(id)!.about)).toEqual(['priya', 'tomas']);
  });

  it('leaves what was not named alone', async () => {
    const h = (harness = await makeMemoryHarness());
    const [old, other, home] = await store(
      h,
      row('likes', 'tea'),
      row('likes', 'cider'),
      row('lives_in', 'Seattle', { slot: 'lives_in' }),
    );
    const out = await h.correct({ ids: [old!], value: 'coffee' });
    expect(await open(h)).toEqual([...ids(out), other!, home!].sort());
  });

  describe('a memory dated ahead', () => {
    it('in a slot is replaced by one that is later', async () => {
      const h = (harness = await makeMemoryHarness());
      const ahead = nextWeek();
      const [old] = await store(h, row('lives_in', 'Seattle', { slot: 'lives_in', when: ahead }));
      const out = await h.correct({ ids: [old!], value: 'something else' });
      const rows = await all(h);
      const saved = rows.get(ids(out)[0]!)!;
      expect(rows.get(old!)!.closedBy).toBe(saved.id);
      expect(saved.until).toBeUndefined();
      expect(Date.parse(saved.when)).toBe(Date.parse(ahead) + 1);
    });

    it.each([false, true])('in no slot is replaced by one from now (with one in a slot: %s)', async (withOther) => {
      const h = (harness = await makeMemoryHarness());
      const ahead = nextWeek();
      const [due, ...others] = await store(
        h,
        row('due_date', 'February 26', { when: ahead }),
        ...(withOther ? [row('lives_in', 'Seattle', { slot: 'lives_in' })] : []),
      );
      const before = Date.now();
      const out = await h.correct({ ids: [due!, ...others], value: 'due on March 5' });
      const rows = await all(h);
      const saved = rows.get(ids(out)[0]!)!;
      expect(Date.parse(saved.when)).toBeGreaterThanOrEqual(before);
      expect(Date.parse(saved.when)).toBeLessThanOrEqual(Date.now());
      expect(await open(h)).toEqual([saved.id]);
      // It never held: it ends where it began, and not before.
      expect(rows.get(due!)).toMatchObject({ closedBy: saved.id, when: ahead, until: ahead });
      // With Undo it is as it was, and so is its date.
      expect(await h.uncorrect(undoOf(out))).toEqual({ undone: true });
      expect((await all(h)).get(due!)).toMatchObject({ when: ahead });
      expect(await open(h)).toEqual([due!, ...others].sort());
    });

    it('one in the same slot that was not named does not end the new one', async () => {
      const h = (harness = await makeMemoryHarness());
      const [heard, ahead] = await store(
        h,
        row('lives_in', 'Seattle', { slot: 'lives_in', provenance: 'agent' }),
        row('lives_in', 'Tacoma', { slot: 'lives_in', provenance: 'extracted', when: nextWeek() }),
      );
      expect(await open(h)).toEqual([heard!, ahead!].sort());

      const out = await h.correct({ ids: [heard!], value: 'Denver' });

      // A slot has one value, and the person has just said it.
      expect(out.saved).toMatchObject([{ replaced: [heard] }]);
      expect(await open(h)).toEqual(ids(out));
      // Their Undo brings both back.
      expect(await h.uncorrect(undoOf(out))).toEqual({ undone: true });
      expect(await open(h)).toEqual([heard!, ahead!].sort());
    });

    it('nor does one that recall hides', async () => {
      const h = (harness = await makeMemoryHarness());
      const [, seattle, again] = await store(
        h,
        row('lives_in', 'Portland', { slot: 'lives_in' }),
        row('lives_in', 'Seattle', { slot: 'lives_in', when: JUN, provenance: 'human' }),
        row('lives_in', 'Portland', { slot: 'lives_in', when: nextWeek(), provenance: 'extracted' }),
      );
      expect(await open(h)).toEqual([seattle!, again!].sort());
      const out = await h.correct({ ids: [seattle!], value: 'Denver' });
      expect(await open(h)).toEqual(ids(out));
    });

    it('is saved as true from now otherwise', async () => {
      const h = (harness = await makeMemoryHarness());
      const [old] = await store(h, row('drives', 'a Civic'));
      const before = Date.now();
      const out = await h.correct({ ids: [old!], value: 'a Tesla' });
      const when = Date.parse((await all(h)).get(ids(out)[0]!)!.when);
      expect(when).toBeGreaterThanOrEqual(before);
      expect(when).toBeLessThanOrEqual(Date.now());
    });
  });

  // A row that says what is over has no slot, though its label has one. What a
  // person makes of it has none either: it would end what is true now, which
  // nobody named.
  it.each([
    'no longer in Tacoma',
    'left Tacoma in 2023',
    'lived in Tacoma until 2023',
    'Tacoma, until 2023',
    // Said as what is true now, it stands beside the other. Two lines are better than one lost.
    'Denver',
  ])('correcting what is over leaves what is true now: "%s"', async (value) => {
    const h = (harness = await makeMemoryHarness());
    const [over, home] = await store(
      h,
      row('lives_in', 'no longer in Boston'),
      row('lives_in', 'Seattle', { slot: 'lives_in', when: JUN }),
    );
    const out = await h.correct({ ids: [over!], value });
    expect(out.saved).toMatchObject([{ value, replaced: [over] }]);
    expect(await open(h)).toEqual([...ids(out), home!].sort());
    expect((await all(h)).get(ids(out)[0]!)!.slot).toBeUndefined();
  });

  it.each(['left Acme in 2023', 'worked at Acme until 2023', 'Acme, until 2023'])(
    "and a person's own word about now: \"%s\"",
    async (value) => {
      const h = (harness = await makeMemoryHarness());
      const [over, job] = await store(
        h,
        row('works_at', 'no longer at Acme', { provenance: 'extracted' }),
        row('works_at', 'Initech', { slot: 'works_at', when: JUN, provenance: 'human' }),
      );
      const out = await h.correct({ ids: [over!], value });
      expect(await open(h)).toEqual([...ids(out), job!].sort());
      const { statements } = await h.recall({ profile: true });
      expect(statements.map((one) => one.value)).toEqual(['Initech']);
    },
  );

  describe('takes the label off a value', () => {
    it.each([
      ['launch', 'renewal_date', 'April 1', 'Renewal date: April 3', 'April 3'],
      ['priya', 'prefers', 'tea', 'Priya prefers: cider', 'cider'],
      [`user:${ALICE}`, 'sister', 'Lena', 'You sister: Mina', 'Mina'],
      ['launch', 'note', 'Bring slides', 'Deadline: March 19', 'Deadline: March 19'],
    ])('%s, %s, "%s": "%s" is saved as "%s"', async (about, relation, old, value, left) => {
      const h = (harness = await makeMemoryHarness());
      const stored = await store(h, row(relation, old, { about }));
      const out = await h.correct({ ids: stored, value });
      expect(out.saved.map((one) => one.value)).toEqual([left]);
      expect((await all(h)).get(ids(out)[0]!)!.value).toBe(left);
    });

    // A sentence can stand on several, and the label is that of one.
    it.each<[string, string, string, Row[]]>([
      [
        'of one of two slots',
        'Role: COO at Fellside',
        'COO at Fellside',
        [row('works_at', 'Fellside', { slot: 'works_at' }), row('role', 'operations lead', { slot: 'role' })],
      ],
      [
        'of one without a slot',
        'Runs: all of Fellside',
        'all of Fellside',
        [row('works_at', 'Fellside', { slot: 'works_at' }), row('runs', 'operations')],
      ],
      [
        'of the older of two without a slot',
        'Runs: all of Fellside',
        'all of Fellside',
        [row('runs', 'operations'), row('leads', 'the Fellside team', { when: JUN })],
      ],
    ])('%s, from all that is saved', async (_label, value, left, rows) => {
      const h = (harness = await makeMemoryHarness());
      const out = await h.correct({ ids: await store(h, ...rows), value });
      expect(new Set(out.saved.map((one) => one.value))).toEqual(new Set([left]));
      const saved = await all(h);
      expect(ids(out).map((id) => saved.get(id)!.value)).toEqual(ids(out).map(() => left));
    });

    // What reads "You …" about something else is shown with its label, each time it is corrected.
    it('of a sentence that starts with "You", again and again', async () => {
      const h = (harness = await makeMemoryHarness());
      let at = await store(h, row('meetings', 'on Mondays', { about: 'harrow' }));
      for (const day of ['Mondays', 'Tuesdays', 'Fridays']) {
        const out = await h.correct({ ids: at, value: `Harrow: You meet them on ${day}.` });
        expect(out.saved.map((one) => one.value)).toEqual([`You meet them on ${day}.`]);
        at = ids(out);
      }
    });

    // The page shows a person's own label without another one before it, so what is typed next has only that one.
    it.each<[string, string, string, [typed: string, saved: string][]]>([
      ['works_at', 'Acme', 'another word', [['Worked at: Acme', 'Worked at: Acme']]],
      [
        'prefers',
        'tea',
        'the opposite, and back',
        [
          ['Dislikes: tea', 'Dislikes: tea'],
          ['Dislikes: coffee', 'Dislikes: coffee'],
          ['Prefers: coffee', 'coffee'],
        ],
      ],
      ['lives_in', 'Boston', 'a sentence', [['I live in Denver', 'I live in Denver']]],
      [
        'prefers',
        'reports in two parts: summary and details',
        'a colon in the value, three times',
        ['one page', 'two pages', 'three pages'].map((end): [string, string] => {
          const text = `Prefers: reports in two parts: summary and details, ${end}`;
          return [text, text];
        }),
      ],
    ])('%s "%s": %s, and it never grows a second label', async (relation, first, _what, steps) => {
      const h = (harness = await makeMemoryHarness());
      let at = await store(h, row(relation, first));
      for (const [typed, saved] of steps) {
        const out = await h.correct({ ids: at, value: typed });
        expect(out.saved.map((one) => one.value)).toEqual([saved]);
        at = ids(out);
        expect((await all(h)).get(at[0]!)!.value).toBe(saved);
      }
    });

    it("another member's name, on a shared agent", async () => {
      const h = (harness = await makeMemoryHarness(
        {},
        {
          agent: { visibility: 'team' },
          authUser: (id) => ({ id, displayName: id === BOB ? 'Robin Miller' : 'Alex Reed' }),
        },
      ));
      const stored = await store(h, row('prefers', 'tea', { about: `user:${BOB}`, ownerUserId: BOB }));
      // The name is what the page shows for this memory.
      const { statements } = await h.recall({});
      expect(statements.map((one) => one.aboutText)).toEqual(['Robin Miller']);

      const out = await h.correct({ ids: stored, value: 'Robin Miller prefers: cider' });
      expect(out.saved.map((one) => one.value)).toEqual(['cider']);
    });
  });

  describe('refuses, and writes nothing', () => {
    it('a closed, hidden, unknown or foreign id among good ones', async () => {
      const h = (harness = await makeMemoryHarness());
      const [good, forgotten, replaced, now, foreign, wrong] = await store(
        h,
        row('likes', 'tea'),
        row('likes', 'cider'),
        row('lives_in', 'Portland', { slot: 'lives_in', when: JAN }),
        row('lives_in', 'Seattle', { slot: 'lives_in', when: JUN, provenance: 'human' }),
        row('likes', 'cocoa', { about: `user:${BOB}`, ownerUserId: BOB }),
        row('works_at', 'Acme', { slot: 'works_at' }),
      );
      await h.forget({ ids: [forgotten!] });
      expect((await all(h)).get(replaced!)!.closedBy).toBe(now);
      await h.bus.call(FACTS_SUPERSEDE_HOOK, h.ctx(), { ids: [wrong!], neverTrue: true });
      // A chat says both again. They are open, and nobody is shown them.
      const heard = { provenance: 'extracted', when: new Date().toISOString() } as const;
      const [saidAgain, neverRight] = await store(
        h,
        row('lives_in', 'Portland', { slot: 'lives_in', ...heard }),
        row('works_at', 'Acme', { slot: 'works_at', ...heard }),
      );
      expect(await open(h)).toEqual([good!, now!, foreign!, saidAgain!, neverRight!].sort());
      expect((await h.recall({ activeOnly: true })).statements.map((one) => one.id).sort()).toEqual([good!, now!].sort());
      const before = await all(h);

      // All of it: what differs in one of them tells whose it is, or whether it was ever there.
      const refusal = async (ids: string[]): Promise<string> => {
        const err: unknown = await h.correct({ ids, value: 'coffee' }).then(() => expect.unreachable(), (e) => e);
        expect(err).toMatchObject({ code: 'not-in-use', plugin: '@ax/memory', hookName: MEMORY_CORRECT_HOOK });
        const { stack: _stack, ...rest } = Object.getOwnPropertyDescriptors(err as Error);
        return JSON.stringify([String(err), rest]);
      };
      const unknown = await refusal(['no-such-memory']);
      for (const [what, bad] of Object.entries({ forgotten, replaced, saidAgain, neverRight, foreign })) {
        expect(unknown, what).not.toContain(bad!);
        expect(await refusal([bad!]), what).toBe(unknown);
        expect(await refusal([good!, bad!]), what).toBe(unknown);
      }
      expect(await all(h)).toEqual(before);
    });

    it.each<[string, (id: string) => unknown]>([
      ['nothing', () => undefined],
      ['no ids', () => ({ value: 'Denver' })],
      ['an empty list', () => ({ ids: [], value: 'Denver' })],
      ['ids that are no list', (id) => ({ ids: id, value: 'Denver' })],
      ['a blank id', (id) => ({ ids: [id, ' '], value: 'Denver' })],
      ['an id that is no text', (id) => ({ ids: [id, 7], value: 'Denver' })],
      ['more ids than a sentence can stand on', (id) => ({ ids: Array.from({ length: MEMORIES_IN_A_SENTENCE_MAX + 1 }, () => id), value: 'Denver' })],
      ['no value', (id) => ({ ids: [id] })],
      ['an empty value', (id) => ({ ids: [id], value: ' \n ' })],
      ['a value that is no text', (id) => ({ ids: [id], value: 7 })],
      ['a value that is too long', (id) => ({ ids: [id], value: 'x'.repeat(8193) })],
      ['a value with a control character', (id) => ({ ids: [id], value: 'Den\u0000ver' })],
      ['the old shape', (id) => ({ id, about: 'user', relation: 'lives_in', value: 'Denver', reason: 'changed' })],
      ['an old field: id', (id) => ({ ids: [id], value: 'Denver', id })],
      ['an old field: about', (id) => ({ ids: [id], value: 'Denver', about: 'user' })],
      ['an old field: relation', (id) => ({ ids: [id], value: 'Denver', relation: 'lives_in' })],
      ['an old field: reason', (id) => ({ ids: [id], value: 'Denver', reason: 'changed' })],
      ['a date', (id) => ({ ids: [id], value: 'Denver', when: JAN })],
      ['whose word it is', (id) => ({ ids: [id], value: 'Denver', provenance: 'human' })],
      ['whose memory it is', (id) => ({ ids: [id], value: 'Denver', ownerUserId: BOB })],
      ['which agent', (id) => ({ ids: [id], value: 'Denver', agentId: 'agent-other' })],
    ])('%s', async (_label, input) => {
      const h = (harness = await makeMemoryHarness());
      const [old] = await store(h, row('lives_in', 'Seattle', { slot: 'lives_in' }));
      const before = await all(h);
      const written = writes(h);

      await expect(h.bus.call(MEMORY_CORRECT_HOOK, h.ctx(), input(old!))).rejects.toMatchObject({
        code: 'invalid-payload',
      });

      expect(written()).toEqual([]);
      expect(await all(h)).toEqual(before);
    });
  });

  it('takes 20, and one named twice counts once', async () => {
    const h = (harness = await makeMemoryHarness());
    const olds = await store(h, ...Array.from({ length: 19 }, (_, i) => row('likes', `tea ${i}`)));
    const out = await h.correct({ ids: [...olds, olds[0]!], value: 'coffee' });
    expect(out.saved.map((one) => one.replaced)).toEqual([olds]);
    expect(await open(h)).toEqual(ids(out));
  });

  it('on a shared agent, replaces what someone else saved there', async () => {
    const h = (harness = await makeMemoryHarness({}, { agent: { visibility: 'team' } }));
    const [old] = await store(h, row('stage', 'seed', { about: 'acme_corp', ownerUserId: BOB }));
    const out = await h.correct({ ids: [old!], value: 'series B' });
    const rows = await all(h);
    expect(rows.get(old!)!.closedBy).toBe(ids(out)[0]);
    expect(rows.get(ids(out)[0]!)).toMatchObject({ about: 'acme_corp', ownerUserId: ALICE });
  });

  it('corrected in two tabs at once: the second is refused', async () => {
    const h = (harness = await makeMemoryHarness());
    const [old] = await store(h, row('likes', 'tea'));
    const [first, second] = await Promise.allSettled([
      h.correct({ ids: [old!], value: 'coffee' }),
      h.correct({ ids: [old!], value: 'cocoa' }),
    ]);
    expect(first.status).toBe('fulfilled');
    expect(second).toMatchObject({ status: 'rejected', reason: { code: 'not-in-use' } });
    expect([...(await all(h)).values()].filter((one) => one.until === undefined).map((one) => one.value)).toEqual([
      'coffee',
    ]);
  });

  // What a person is left with. Never an old memory closed with nothing in its place.
  describe('when the store fails', () => {
    /** In two slots, and two without one. */
    async function mixed(): Promise<{ h: MemoryHarness; olds: string[] }> {
      const h = (harness = await makeMemoryHarness());
      const olds = await store(
        h,
        row('works_at', 'Fellside', { slot: 'works_at' }),
        row('role', 'operations lead', { slot: 'role' }),
        row('runs', 'operations'),
        row('reports_to', 'Dana'),
      );
      return { h, olds };
    }

    it('to save the new ones: the old ones stay as they were', async () => {
      const { h, olds } = await mixed();
      const before = await all(h);
      breakOnce(h, FACTS_RECORD_HOOK);
      await expect(h.correct({ ids: olds, value: 'COO at Fellside' })).rejects.toThrow('the store is away');
      expect(await all(h)).toEqual(before);
    });

    it.each([false, true])('to close the ones without a slot: all of it is taken back (it was done: %s)', async (late) => {
      const { h, olds } = await mixed();
      breakOnce(h, FACTS_SUPERSEDE_HOOK, { late });
      await expect(h.correct({ ids: olds, value: 'COO at Fellside' })).rejects.toThrow('the store is away');
      vi.restoreAllMocks();
      expect(await open(h)).toEqual([...olds].sort());

      // So trying again works.
      const out = await h.correct({ ids: olds, value: 'COO at Fellside' });
      expect(await open(h)).toEqual(ids(out).sort());
    });

    it('and to take it back as well: the new ones are there, beside the old ones left open', async () => {
      const { h, olds } = await mixed();
      const real = h.bus.call.bind(h.bus);
      vi.spyOn(h.bus, 'call').mockImplementation(async (name, ctx, input) => {
        if (name === FACTS_SUPERSEDE_HOOK) throw new Error('the store is away');
        if (name === FACTS_REVERT_HOOK) throw new Error('and stays away');
        return real(name, ctx, input);
      });
      // The first failure is the one that says what went wrong.
      await expect(h.correct({ ids: olds, value: 'COO at Fellside' })).rejects.toThrow('the store is away');
      vi.restoreAllMocks();
      const rows = await all(h);
      for (const old of olds) {
        const { until, closedBy } = rows.get(old)!;
        if (until !== undefined) expect(rows.get(closedBy!)).toMatchObject({ value: 'COO at Fellside' });
      }
      const values = [...rows.values()].filter((one) => one.until === undefined).map((one) => one.value);
      expect(values.sort()).toEqual(['COO at Fellside', 'COO at Fellside', 'Dana', 'operations']);
    });
  });
});
