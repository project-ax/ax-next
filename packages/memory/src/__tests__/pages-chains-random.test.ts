import type { LlmCallInput, LlmCallOutput } from '@ax/core';
import { afterEach, describe, expect, it } from 'vitest';

import { resolveMemoryAccess } from '../access.js';
import { readAllRows } from '../facts-scan.js';
import { emptyPages, pageRows, placesIn, readPagesDoc, usedIn, type PageRows, type PagesDoc, type PageThing } from '../pages-doc.js';
import { allIn, isOutdated, ownIn } from '../pages-names.js';
import { Unusable } from '../pages-prompts.js';
import { sortPages } from '../pages-sort.js';
import type { MemoryForgetThingOutput, MemoryPagesOutput, MemoryUncorrectInput } from '../types.js';
import { randomBelow } from './forgotten-pairs.js';
import { ALICE, aMoment, BOB, DEFAULT_AGENT, engineRecord, fixInChat, makeMemoryHarness, undoOf, type MemoryHarness } from './harness.js';
import { askedIn, checkedAs, HARMLESS, pagesModel, REFUSED, type Asked, type Placed } from './pages-model.js';

/**
 * A pass that has more to do is followed by the next one, at the person's expense.
 * So each chain has to end, whatever the model says. And where it ends, a heading
 * that is out of date has only what no pass can move, and nothing private stays behind
 * in one that nobody sees: "Forget all of" what came instead of its lines takes it
 * too, and the Undo of that brings all of it back. And as long as something that was
 * with it is in use, a private one is never about none, and only goes where some of
 * that is. The model here gives names again that are out of date, refuses, answers half
 * and changes its mind. In three of four chains it doesn't know where such a private one
 * belongs, as a real one doesn't. And some memories are about somebody who has left,
 * whom no pass can name.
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
  /** The agent corrected one in a chat, for each reason. */
  fixedInChat: { changed: 0, 'never-right': 0 },
  /** And then that one, the agent or a person, or the agent what a person had said. */
  fixedTwice: 0,
  fixedThenCorrected: 0,
  correctedThenFixed: 0,
  /** A new value in a slot, noted by the agent or learned. No page is told of it. */
  noted: 0,
  notedTwice: 0,
  /** "Forget all of" one heading had to take what is for search only and waits in another. */
  waited: 0,
  /** Something private got another heading, and the model hadn't said which. */
  wentAlong: 0,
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
  /** What it says about something private that had a heading. A real one sees only names, and mostly can't know. */
  const whereItBelongs = (['anything', 'none', 'refuses', 'can’t be read'] as const)[seed % 4]!;
  /** Those, by their value. */
  const hadHeading = new Set<string>();
  let doc: PagesDoc | undefined;
  let hasLeft = false;
  const fail = (what: string): never => {
    throw new Error(`seed ${seed}: ${what}\n${steps.join('\n')}\n${JSON.stringify(doc)}`);
  };

  const nameOf = (): string => {
    const now = (doc?.things ?? []).map(({ name }) => name).filter((name) => name !== '');
    const name = now.length > 0 && maybe(repeats) ? pick(now) : pick(NAMES);
    return pick([name, name.toUpperCase(), `“${name}”`, name]);
  };
  const say = ({ step, values, things }: Asked): string | undefined => {
    if (step === 'aside' && whereItBelongs !== 'anything') {
      const isOld = (value: string): boolean => hadHeading.has(value);
      if (whereItBelongs === 'refuses' && values.some(isOld)) return REFUSED;
      // Then no answer is about anything, also not about the harmless one.
      if (whereItBelongs === 'can’t be read' && hadHeading.size > 0) return JSON.stringify({ notes: values.map((_, at) => ({ n: at + 1, thing: 'Harrow' })) });
      return JSON.stringify({ notes: values.map((value, at) => ({ n: at + 1, thing: isOld(value) ? null : below(things.length) })) });
    }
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
  /** What came instead of each. The rows don't say it of one that was never right, so this is the history's own word. */
  const instead = new Map<string, string>();
  /** All that was ever in a thing, and of that what could show there, or is back instead of one that was there. */
  const everIn = new Map<string, Set<string>>();
  const shownIn = new Map<string, Set<string>>();
  const look = async (): Promise<PagesDoc | undefined> => {
    const now = await readPagesDoc(h.bus, ctx, DEFAULT_AGENT);
    const { all } = await rows();
    for (const thing of now?.things ?? []) {
      for (const one of thing.aside) hadHeading.add(all.get(one)!.value);
      everIn.set(thing.id, new Set([...(everIn.get(thing.id) ?? []), ...allIn(thing)]));
      shownIn.set(thing.id, new Set([...(shownIn.get(thing.id) ?? []), ...ownIn(thing), ...thing.told]));
    }
    return now;
  };
  /**
   * What is private and had a heading may only be about none when nothing that was there with it is in use any more, or
   * has a heading. And unless the model said so, it only goes to one that has some of that.
   */
  const checkPrivate = async (before: PagesDoc | undefined, after: PagesDoc | undefined): Promise<void> => {
    const { all, live: inUse } = await rows();
    for (const old of before?.things ?? []) {
      const now = new Set<string>();
      for (let id of shownIn.get(old.id) ?? []) {
        for (let by = instead.get(id); by !== undefined && !inUse.has(id); by = instead.get(id)) id = by;
        if (inUse.has(id)) now.add(id);
      }
      const theirs = (after?.things ?? []).filter((thing) => thing.name !== '' && allIn(thing).some((id) => now.has(id)));
      const placed = new Set(placesIn(after ?? emptyPages('shared')));
      for (const id of old.aside.filter((one) => inUse.has(one))) {
        const says = all.get(id)!.value;
        if (after!.loose.includes(id) && (theirs.length > 0 || [...now].some((one) => !placed.has(one)))) {
          fail(`${says} is about none, and what was with it is under ${theirs.map(({ name }) => name).join() || 'none yet'}`);
        }
        const home = after!.things.find(({ name, aside }) => name !== '' && aside.includes(id));
        if (home === undefined || home.id === old.id || whereItBelongs === 'anything') continue;
        tally.wentAlong += 1;
        // Or what it had itself come instead of.
        const isThere = allIn(home).some((one) => instead.get(one) === id);
        if (!theirs.includes(home) && !isThere) fail(`${says} goes to ${home.name}, where nothing is that was with it`);
      }
    }
  };
  const sort = async () => {
    doc = await look();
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
    doc = await look();
    await checkPrivate(before, doc);
    for (const thing of doc?.things ?? []) {
      const old = before?.things.find(({ id }) => id === thing.id);
      if (thing.name === '' || old === undefined) continue;
      // What was corrected goes only then, and nothing remembers it.
      if (allIn(old).some((id) => !allIn(thing).includes(id) && !thing.moved.includes(id))) tally.namedAgain += 1;
      else if (thing.moved.length > old.moved.length) tally.leftInPart += 1;
    }
    return out;
  };
  const fixes: MemoryUncorrectInput[] = [];
  /** `by` can close more than it was for: what the agent said in the same slot, and what was learned. */
  const closed = async (before: PageRows, by: string): Promise<void> => {
    const { all } = await rows();
    for (const id of before.live) if (all.get(id)!.until !== undefined) instead.set(id, by);
  };
  const done = async (before: PageRows, fix: MemoryUncorrectInput): Promise<string> => {
    fixes.push(fix);
    for (const { id, replaced } of fix.saved) for (const old of replaced) instead.set(old, id);
    await closed(before, fix.saved[0]!.id);
    return fix.saved[0]!.id;
  };
  const correct = async (ids: string[], value: string): Promise<string> => {
    const before = await rows();
    return done(before, undoOf(await h.correct({ ids, value })));
  };
  const fix = async (id: string, value: string): Promise<string> => {
    const reason = pick(['changed', 'never-right'] as const);
    steps.push(`(${reason})`);
    const before = await rows();
    try {
      const now = await done(before, await fixInChat(h, before.all.get(id)!.value, value, reason));
      tally.fixedInChat[reason] += 1;
      return now;
    } catch (error) {
      // What a person said about it counts more than what was learned later, and the agent can't fix that one.
      if (!String(error).includes('the person saved something about this themselves')) throw error;
      return id;
    }
  };
  const note = async (value: string): Promise<void> => {
    await aMoment();
    const before = await rows();
    const provenance = pick(['agent', 'extracted'] as const);
    const statement = { about: `user:${ALICE}`, relation: 'works_at', slot: 'works_at', value, when: new Date().toISOString(), ownerUserId: ALICE, provenance };
    const { records } = await engineRecord(h.bus, ctx, [statement]);
    // Or none: a person's word counts more.
    await closed(before, records[0]!.id);
    tally.noted += 1;
  };
  const change = async (): Promise<void> => {
    const { all, live: inUse } = await rows();
    // Ids are random, and a seed has to be the same history each time.
    const number = (id: string): number => Number(all.get(id)!.value.split(' ').at(-1));
    const ids = [...inUse].sort((a, b) => number(a) - number(b));
    await aMoment();
    const what = pick([
      ...['correct', 'correct', 'correct twice', 'correct several', 'undo', 'forget', 'add'],
      ...['fix', 'fix', 'fix twice', 'fix, then correct', 'correct, then fix', 'note', 'note', 'note twice', 'note, then fix'],
    ]);
    if (what === 'add' || ids.length === 0) await add(1 + below(3));
    else if (what === 'forget') await h.forget({ ids: [pick(ids)] });
    else if (what === 'undo') {
      const last = fixes.pop();
      if (last !== undefined) {
        const { undone } = await h.uncorrect(last);
        if (undone) for (const { id, replaced } of last.saved) for (const old of replaced) {
          instead.delete(old);
          for (const [thing, ids] of everIn) if (ids.has(id)) shownIn.get(thing)!.add(old);
        }
      }
    } else if (what.startsWith('note')) {
      await note(words());
      if (what === 'note twice') {
        await note(words());
        tally.notedTwice += 1;
      } else if (what === 'note, then fix') {
        const now = await rows();
        await fix([...now.live].find((id) => now.all.get(id)!.slot === 'works_at')!, words(SAYS_OTHERS));
      }
    } else {
      // Mostly what a heading comes from, to something that it doesn't.
      const telling = ids.filter((id) => /takeover|deal/.test(all.get(id)!.value));
      const from = telling.length > 0 && !maybe(4) ? telling : ids;
      const some = what === 'correct several' ? from.filter(() => !maybe(3)) : [pick(from)];
      const value = (): string => words(maybe(3) ? SAYS : SAYS_OTHERS);
      if (some.length > 0) {
        const now = await (what.startsWith('fix') ? fix(some[0]!, value()) : correct(some, value()));
        await aMoment();
        if (what === 'correct twice') {
          await correct([now], value());
          tally.correctedTwice += 1;
        } else if (what === 'fix twice') {
          await fix(now, value());
          tally.fixedTwice += 1;
        } else if (what === 'fix, then correct') {
          await correct([now], value());
          tally.fixedThenCorrected += 1;
        } else if (what === 'correct, then fix') {
          await fix(now, value());
          tally.correctedThenFixed += 1;
        }
      }
    }
    const { all: known, live: then } = await rows();
    const says = (some: readonly string[]): string => some.map((id) => known.get(id)!.value).join();
    steps.push(`${what}: not ${says(ids.filter((id) => !then.has(id)))}, but ${says([...then].filter((id) => !ids.includes(id)))}`);
  };
  /** Whether a line in use under `heading` came instead of one that was in `thing`. */
  const cameFrom = (thing: PageThing, heading: PageThing, now: PageRows): boolean => {
    const its = new Set([...allIn(thing), ...thing.moved]);
    const isFrom = (id: string): boolean => [...instead].some(([old, by]) => by === id && (its.has(old) || isFrom(old)));
    return usedIn(heading, now).some(isFrom);
  };
  /** Presses "Forget all of" each heading, where something private waits elsewhere that belongs to what came instead. */
  const forgetAll = async (): Promise<void> => {
    const now = await rows();
    const { topics } = await h.bus.call<unknown, MemoryPagesOutput>('memory:pages', ctx, {});
    for (const { id, name } of topics.flatMap(({ things }) => things)) {
      const heading = doc!.things.find((one) => one.id === id)!;
      const waiting = doc!.things.flatMap((thing) => {
        // A heading that shows something of its own can have all of it forgotten there.
        const isSeen = thing.name !== '' && usedIn(thing, now).length > 0;
        return thing === heading || isSeen || !cameFrom(thing, heading, now) ? [] : thing.aside.filter((one) => now.live.has(one));
      });
      if (waiting.length === 0) continue;
      tally.waited += 1;
      const before = await readPagesDoc(h.bus, ctx, DEFAULT_AGENT);
      const { ids } = await h.bus.call<unknown, MemoryForgetThingOutput>('memory:forget-thing', ctx, { thing: id });
      const behind = waiting.filter((one) => !ids.includes(one));
      if (behind.length > 0) fail(`${behind.map((one) => now.all.get(one)!.value).join()} stays behind after "Forget all of ${name}"`);
      await h.bus.call('memory:unforget', ctx, { ids });
      const after = await rows();
      if ([...now.live].sort().join() !== [...after.live].sort().join()) fail(`the Undo of "Forget all of ${name}" doesn't bring back the same`);
      expect(await readPagesDoc(h.bus, ctx, DEFAULT_AGENT)).toEqual(before);
    }
  };

  await add(3 + below(8));
  for (let round = 0; round < 6; round += 1) {
    if (round > 0) for (let i = 0; i <= below(2); i += 1) await change();
    const placed = placesIn((await readPagesDoc(h.bus, ctx, DEFAULT_AGENT)) ?? emptyPages('shared'));
    if (new Set(placed).size < placed.length) fail('a change puts a memory in two places');
    // Bob is there for the first one, so that what is about him has a place.
    if (round === 1) hasLeft = true;
    let passes = 1;
    while ((await sort()).more) {
      passes += 1;
      if (passes > MOST_PASSES) fail('pass after pass');
    }
    tally.chains += 1;
    tally.passes += passes;
    const now = await rows();
    for (const thing of doc?.things ?? []) {
      if (thing.name === '' || !isOutdated(doc!, thing, now)) continue;
      const stuck = usedIn(thing, now).map((id) => now.all.get(id)!).filter(({ about }) => !(hasLeft && about === `user:${BOB}`));
      if (stuck.length > 0) fail(`${stuck.map(({ value }) => value).join()} stays under "${thing.name}"`);
    }
    const all = placesIn(doc!);
    if (new Set(all).size < all.length) fail('a pass puts a memory in two places');
    await forgetAll();
    // Nothing is new, and a day later there is nothing to pay for.
    const calls = h.anthropicCalls.length;
    const again = await sort();
    const asked = h.anthropicCalls.slice(calls).map((input) => askedIn(input).step);
    if (again.more || asked.length > 0) fail(`with nothing new it asks ${asked.join()}`);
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
    expect(tally.fixedInChat.changed).toBeGreaterThan(50);
    expect(tally.fixedInChat['never-right']).toBeGreaterThan(50);
    for (const count of [tally.fixedTwice, tally.fixedThenCorrected, tally.correctedThenFixed, tally.notedTwice]) expect(count).toBeGreaterThan(20);
    expect(tally.noted).toBeGreaterThan(50);
    expect(tally.waited).toBeGreaterThan(5);
    expect(tally.wentAlong).toBeGreaterThan(5);
    expect(tally.refused).toBeGreaterThan(100);
    expect(tally.halfAnswered).toBeGreaterThan(100);
  });
});
