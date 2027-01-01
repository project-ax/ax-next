import type { LlmCallInput, LlmCallOutput } from '@ax/core';
import { afterEach, describe, expect, it } from 'vitest';

import { resolveMemoryAccess } from '../access.js';
import { readAllRows } from '../facts-scan.js';
import { pageRows, readPagesDoc, usedIn, type PagesDoc } from '../pages-doc.js';
import { allIn, isOutdated } from '../pages-names.js';
import { Unusable } from '../pages-prompts.js';
import { sortPages } from '../pages-sort.js';
import { randomBelow } from './forgotten-pairs.js';
import { ALICE, aMoment, BOB, DEFAULT_AGENT, engineRecord, makeMemoryHarness, undoOf, type MemoryHarness } from './harness.js';
import { askedIn, checkedAs, HARMLESS, pagesModel, REFUSED, type Asked, type Placed } from './pages-model.js';

/**
 * A pass that has more to do is followed by the next one, at the person's expense.
 * So each chain has to end, whatever the model says. And where it ends, a heading
 * that is out of date has only what no pass can move, and nothing private stays behind
 * in one that nobody sees. This one gives names again that are out of date, refuses,
 * answers half and changes its mind, and some memories are about somebody who has
 * left, whom no pass can name.
 */

/** No chain may be longer. Most are over after one or two. */
const MOST_PASSES = 15;
const TOPICS = ['Customers and partners', 'Projects', 'People'];
const NAMES = ['Harrow takeover', 'Harrow deal', 'Takeover and deal', 'Harrow'];
/** A heading can come from the first ones, and not from the others. */
const SAYS = ['a takeover', 'the deal', 'the takeover and the deal'];
const SAYS_OTHERS = ['Priya', 'in May', 'no news', 'twelve seats'];

const harnesses: MemoryHarness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.teardown();
});

/** How often each hard case came up. */
const tally = {
  chains: 0,
  passes: 0,
  /** A heading that was out of date was given again. */
  namedAgain: 0,
  /** One stayed over what nobody can name, and the rest left it. */
  leftInPart: 0,
  /** A correction was corrected before its check. */
  correctedTwice: 0,
  /** The agent corrected one in a chat, and the pages heard nothing of it. */
  fixedInChat: 0,
  refused: 0,
  halfAnswered: 0,
};

async function live(seed: number): Promise<void> {
  const below = randomBelow(seed);
  const pick = <T>(from: readonly T[]): T => from[below(from.length)]!;
  const maybe = (oneIn: number): boolean => below(oneIn) === 0;

  const steps: string[] = [];
  /** The model never answers a call with one of these in it. */
  const refused = new Set<string>();
  /** How often it leaves a note out, and how often a name is the one that is already there. */
  const [forgetful, repeats] = [pick([3, 8, 1000]), pick([1, 2, 5])];
  let doc: PagesDoc | undefined;
  let hasLeft = false;

  const nameOf = (): string => {
    const now = (doc?.things ?? []).map(({ name }) => name).filter((name) => name !== '');
    const name = now.length > 0 && maybe(repeats) ? pick(now) : pick(NAMES);
    return pick([name, name.toUpperCase(), `“${name}”`, name]);
  };
  const say = ({ step, values, things }: Asked): string | undefined => {
    // It works, or a pass would stop and not go on.
    if (values.every((value) => value === HARMLESS)) return undefined;
    if (values.some((value) => refused.has(value))) {
      tally.refused += 1;
      return REFUSED;
    }
    const answered = values.flatMap((value, at) => (values.length > 1 && maybe(forgetful) ? [] : [{ value, n: at + 1 }]));
    if (answered.length < values.length && step !== 'write') tally.halfAnswered += 1;
    switch (step) {
      case 'check':
        return JSON.stringify({
          notes: answered.map(({ value, n }) => {
            const isPrivate = value !== HARMLESS && maybe(10);
            return { n, ...checkedAs(isPrivate ? 'private' : pick(TOPICS)) };
          }),
        });
      case 'home':
      case 'aside':
        return JSON.stringify({ notes: answered.map(({ n }) => ({ n, thing: maybe(2) ? null : below(things.length) })) });
      case 'group': {
        // Mostly all of it is about one thing, or two.
        const names = [nameOf(), ...(maybe(2) ? [nameOf()] : [])];
        const groups = new Map<string, number[]>();
        for (const { n } of answered) {
          const name = pick(names);
          groups.set(name, [...(groups.get(name) ?? []), n]);
        }
        return JSON.stringify({ things: [...groups].map(([name, notes]) => ({ name, what: 'made up', notes })) });
      }
      default:
        return undefined;
    }
  };

  // The table is for what it is asked the ordinary way: a topic for each.
  const table: Record<string, Placed> = {};
  const model = pagesModel(table, say);
  const h = await makeMemoryHarness(
    { pages: { model: 'nobody/none' } },
    {
      storage: true,
      anthropic: model,
      agent: { shared: true, members: new Set([ALICE, BOB]) },
      authUser: (id) => {
        if (id === BOB && hasLeft) throw new Error('no such account');
        return { id, displayName: id === ALICE ? 'Alice' : 'Bob' };
      },
    },
  );
  harnesses.push(h);
  const ctx = h.ctx();
  let made = 0;
  const words = (from: readonly string[] = [...SAYS, ...SAYS_OTHERS]): string => {
    const value = `${pick(from)} ${(made += 1)}`;
    table[value] = { page: pick(TOPICS), thing: 'made up' };
    if (maybe(15)) refused.add(value);
    return value;
  };
  const add = async (count: number): Promise<void> => {
    const statements = Array.from({ length: count }, () => {
      const isBobs = maybe(4);
      return {
        about: isBobs ? `user:${BOB}` : 'harrow',
        relation: `note_${made}`,
        value: words(isBobs ? SAYS_OTHERS : undefined),
        when: new Date(Date.parse('2026-06-01T00:00:00.000Z') + made * 3_600_000).toISOString(),
        ownerUserId: isBobs ? BOB : ALICE,
      };
    });
    await engineRecord(h.bus, ctx, statements);
  };
  const rows = async () => pageRows(await readAllRows(h.bus, ctx, await resolveMemoryAccess(h.bus, ctx)));
  const sort = async () => {
    doc = await readPagesDoc(h.bus, ctx, DEFAULT_AGENT);
    const out = await sortPages(h.bus, ctx, await resolveMemoryAccess(h.bus, ctx), {
      ask: async ({ system, user }) => {
        const input: LlmCallInput = { system, messages: [{ role: 'user', content: user }] };
        const { text, stopReason } = await h.bus.call<LlmCallInput, LlmCallOutput>('llm:call:anthropic', ctx, input);
        if (stopReason !== 'end_turn') throw new Unusable('It was cut off.');
        return text;
      },
      callsLeft: 150,
      now: () => new Date('2026-12-30T12:00:00.000Z'),
      signal: new AbortController().signal,
    });
    const before = doc;
    doc = await readPagesDoc(h.bus, ctx, DEFAULT_AGENT);
    for (const thing of doc?.things ?? []) {
      const old = before?.things.find(({ id }) => id === thing.id);
      if (thing.name === '' || old === undefined) continue;
      // What was corrected goes only then, and nothing remembers it.
      if (allIn(old).some((id) => !allIn(thing).includes(id) && !thing.moved.includes(id))) tally.namedAgain += 1;
      else if (thing.moved.length > old.moved.length) tally.leftInPart += 1;
    }
    return out;
  };
  const fixes: Parameters<typeof undoOf>[0][] = [];
  const change = async (): Promise<void> => {
    const { all, live: inUse } = await rows();
    // Ids are random, and a seed has to be the same history each time.
    const number = (id: string): number => Number(all.get(id)!.value.split(' ').at(-1));
    const ids = [...inUse].sort((a, b) => number(a) - number(b));
    await aMoment();
    const what = pick(['correct', 'correct', 'correct', 'correct twice', 'correct several', 'fix in a chat', 'fix in a chat', 'undo', 'forget', 'add'] as const);
    if (what === 'add' || ids.length === 0) await add(1 + below(3));
    else if (what === 'forget') await h.forget({ ids: [pick(ids)] });
    else if (what === 'undo') {
      const last = fixes.pop();
      if (last !== undefined) await h.uncorrect(undoOf(last));
    } else {
      // Mostly what a heading comes from, to something that it doesn't.
      const telling = ids.filter((id) => /takeover|deal/.test(all.get(id)!.value));
      const from = telling.length > 0 && !maybe(4) ? telling : ids;
      const some = what === 'correct several' ? from.filter(() => !maybe(3)) : [pick(from)];
      const value = (): string => words(maybe(3) ? SAYS : SAYS_OTHERS);
      if (what === 'fix in a chat') {
        const { about, relation } = all.get(some[0]!)!;
        const fix = { about, relation, value: value(), when: new Date().toISOString(), ownerUserId: ALICE, provenance: 'agent' as const };
        const { records } = await engineRecord(h.bus, ctx, [fix]);
        await h.bus.call('memory:facts:supersede', ctx, { ids: some, by: records[0]!.id });
        tally.fixedInChat += 1;
      } else if (some.length > 0) fixes.push(await h.correct({ ids: some, value: value() }));
      if (what === 'correct twice') {
        await aMoment();
        fixes.push(await h.correct({ ids: fixes.at(-1)!.saved.map(({ id }) => id), value: value() }));
        tally.correctedTwice += 1;
      }
    }
    const { all: known, live: then } = await rows();
    const says = (some: readonly string[]): string => some.map((id) => known.get(id)!.value).join();
    steps.push(`${what}: not ${says(ids.filter((id) => !then.has(id)))}, but ${says([...then].filter((id) => !ids.includes(id)))}`);
  };

  await add(3 + below(8));
  for (let round = 0; round < 6; round += 1) {
    if (round > 0) for (let i = 0; i <= below(2); i += 1) await change();
    // Bob is there for the first one, so that what is about him has a place.
    if (round === 1) hasLeft = true;
    let passes = 1;
    while ((await sort()).more) {
      passes += 1;
      if (passes > MOST_PASSES) throw new Error(`seed ${seed}: pass after pass\n${steps.join('\n')}\n${JSON.stringify(doc)}`);
    }
    tally.chains += 1;
    tally.passes += passes;
    const now = await rows();
    for (const thing of doc?.things ?? []) {
      if (thing.name === '' || !isOutdated(doc!, thing, now)) continue;
      const shows = usedIn(thing, now);
      // Where a correction went from here, "Forget all of" has to find what is private in this one.
      // Not one of memories under two headings: no page offers that, and it is filed under the first.
      const went = allIn(thing).some((id) => {
        const by = now.all.get(id)?.closedBy;
        const old = [...now.all.values()].filter(({ closedBy }) => closedBy === by);
        return doc!.things.some((one) => one !== thing && usedIn(one, now).includes(by ?? '')) && old.every((row) => allIn(thing).includes(row.id));
      });
      const behind = thing.aside.filter((id) => now.live.has(id));
      const isFound = thing.moved.some((id) => doc!.things.some((one) => one !== thing && allIn(one).includes(id)));
      if (shows.length === 0 && went && !isFound && behind.length > 0) throw new Error(`seed ${seed}: ${behind.map((id) => now.all.get(id)!.value).join()} stays behind in "${thing.name}"\n${steps.join('\n')}\n${JSON.stringify(doc)}`);
      const stuck = shows.map((id) => now.all.get(id)!).filter(({ about }) => !(hasLeft && about === `user:${BOB}`));
      if (stuck.length > 0) throw new Error(`seed ${seed}: ${stuck.map(({ value }) => value).join()} stays under "${thing.name}"\n${steps.join('\n')}\n${JSON.stringify(doc)}`);
    }
    // Nothing is new, and a day later there is nothing to pay for.
    const calls = h.anthropicCalls.length;
    const again = await sort();
    const asked = h.anthropicCalls.slice(calls).map((input) => askedIn(input).step);
    if (again.more || asked.length > 0) throw new Error(`seed ${seed}: with nothing new it asks ${asked.join()}\n${steps.join('\n')}\n${JSON.stringify(doc)}`);
  }
}

const HISTORIES = 120;

describe('pass after pass, with a model that says anything', () => {
  it('comes to an end, and then costs nothing', async () => {
    for (let seed = 1; seed <= HISTORIES; seed += 1) await live(seed);
    // Nearly all are over after the first.
    expect(tally.passes).toBeGreaterThan(tally.chains);
    expect(tally.passes).toBeLessThan(tally.chains * 1.1);
    expect(tally.namedAgain).toBeGreaterThan(5);
    expect(tally.leftInPart).toBeGreaterThan(5);
    expect(tally.correctedTwice).toBeGreaterThan(50);
    expect(tally.fixedInChat).toBeGreaterThan(50);
    expect(tally.refused).toBeGreaterThan(100);
    expect(tally.halfAnswered).toBeGreaterThan(100);
  });
});
