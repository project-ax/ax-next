import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { eraseForgotten, KEEP_FORGOTTEN_DAYS } from '../erase.js';
import type { ExportFact } from '../export-render.js';
import { scanFacts } from '../facts-scan.js';
import { isForgotten } from '../profile.js';
import type { MemoryForgetThingOutput, MemoryPagesOutput, MemoryUncorrectInput } from '../types.js';
import { randomBelow } from './forgotten-pairs.js';
import { ALICE, BOB, capturingLogger, engineRecord, makeMemoryHarness, undoOf, type MemoryHarness } from './harness.js';
import { registerNoteStorage } from './notes-harness.js';
import { pagesModel, type Placed } from './pages-model.js';

/**
 * Random histories of one person's memories over the real store, the real pages
 * and the real sweep: a chat learns something, they correct it, correct that
 * too, forget one or all of it, press Undo at once or weeks later, share the
 * agent. The test keeps its own list of what was said, in order, and says from
 * that alone what has to be in use after each step.
 */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const T0 = Date.parse('2026-06-01T12:00:00.000Z');

/** The first two have one value at a time, the third any number. */
const VALUES: Record<string, readonly string[]> = {
  lives_in: ['Boston', 'boston.', 'Denver', 'Miami', 'Austin'],
  works_at: ['Acme', 'Globex', 'ACME', 'Initech'],
  likes: ['tea', 'long walks', 'chess'],
};
const hasOne = (relation: string): boolean => relation !== 'likes';
const keyOf = (value: string): string => value.toLowerCase().replace(/\W+$/, '');

/** One thing somebody said. */
interface Word {
  id: string;
  relation: string;
  value: string;
  theirs: boolean;
  saved: number;
  /** Why it doesn't count: the Forget that took it, or a correction that replaced or lost it. */
  gone?: Press | 'replaced' | 'taken back' | 'erased';
  /** What had replaced it and still does since a Forget took it. When that goes too, it goes with that. */
  over?: Word;
}
/** One press on Forget, which is one line in Recently forgotten. */
interface Press {
  at: number;
  ids: readonly string[];
  line: string;
  inParts?: true;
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

type Line = MemoryPagesOutput['forgotten'][number];

const count = { steps: 0, corrected: 0, tookOldAlong: 0, broughtBack: 0, all: 0, undoneAtOnce: 0, undoneLater: 0, erased: 0, during: 0, shared: 0 };

async function live(seed: number): Promise<void> {
  const below = randomBelow(seed);
  const pick = <T>(from: readonly T[]): T => from[below(from.length)]!;
  let now = T0;
  const wait = (ms: number): void => {
    now += ms;
    vi.setSystemTime(now);
  };
  wait(0);
  const table: Record<string, Placed> = { Maria: { page: 'Customers and partners', thing: 'Fellside' } };
  for (const values of Object.values(VALUES)) for (const value of values) table[value] = { page: 'People', thing: 'Alice' };
  let gate: Promise<void> | undefined;
  const h = await makeMemoryHarness(
    { pages: { restMs: 1 } },
    {
      agent: { members: new Set([ALICE, BOB]), coOwners: [BOB] },
      authUser: (id) => ({ id, displayName: id === ALICE ? 'Alice' : 'Bob' }),
      anthropic: pagesModel(table, async () => {
        await gate;
        return undefined;
      }),
    },
  );
  harness = h;
  registerNoteStorage(h.bus);
  h.bus.registerService('agents:list-ids', 'test-agent-list', async () => ({ agentIds: ['agent-1'] }));
  const sweep = () => eraseForgotten(h.bus, { now: () => new Date(now), logger: capturingLogger(h.logs) });
  await sweep();

  const page = (): Promise<MemoryPagesOutput> => h.bus.call('memory:pages', h.ctx(), {});
  const sorted = async (): Promise<MemoryPagesOutput> => {
    for (;;) {
      // A pass rests for a moment after the one before it, by this clock.
      wait(2);
      const read = await page();
      if (read.sorting !== 'working') return read;
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  };
  const stored = async (): Promise<ExportFact[]> =>
    (await scanFacts(h.bus, h.ctx(), {})).sort((a, b) => (a.id < b.id ? -1 : 1));

  const words: Word[] = [];
  const presses: Press[] = [];
  const log: string[] = [];
  const counts = (word: Word): boolean => word.gone === undefined;
  /** Gone, but what had replaced it still does. */
  const isReplaced = ({ gone, over }: Word): boolean => typeof gone === 'object' && over !== undefined && counts(over);
  /**
   * What is in use there now: their own last word, and what a chat learned after
   * it. Not when that is a value which something had replaced: it is the old one
   * that a chat has said again.
   */
  const current = (relation: string): Word[] => {
    const all = words.filter((word) => word.relation === relation && counts(word));
    if (!hasOne(relation)) return all;
    const theirs = all.filter((word) => word.theirs).at(-1);
    const heard = all.filter((word) => !word.theirs).at(-1);
    if (theirs === undefined || heard === undefined) return [theirs ?? heard ?? []].flat();
    const isOver = all.indexOf(heard) < all.indexOf(theirs);
    const isOld = words.some(
      (word) =>
        word.relation === relation && word !== theirs && word !== heard && (counts(word) || isReplaced(word)) && keyOf(word.value) === keyOf(heard.value),
    );
    return isOver || isOld ? [theirs] : [theirs, heard];
  };
  const inUse = (): Word[] => Object.keys(VALUES).flatMap(current);

  const learn = async (relation: string, value: string): Promise<void> => {
    const { records } = await engineRecord(h.bus, h.ctx(), [
      { about: `user:${ALICE}`, relation, value, when: new Date(now).toISOString(), ownerUserId: ALICE, ...(hasOne(relation) ? { slot: relation } : {}) },
    ]);
    words.push({ id: records[0]!.id, relation, value, theirs: false, saved: now });
  };
  await engineRecord(h.bus, h.ctx(), [
    { about: 'fellside', relation: 'contact', value: 'Maria', when: new Date(now).toISOString(), ownerUserId: ALICE },
  ]);

  /** What somebody has said is over with this word of their own. */
  const olderThan = (word: Word, there: readonly Word[]): Word[] =>
    word.theirs && hasOne(word.relation) ? there.slice(0, there.indexOf(word)) : [];
  const pressOf = (line: { ids: readonly string[] }): Press | undefined =>
    words.flatMap(({ id, gone }) => (typeof gone === 'object' && line.ids.includes(id) ? [gone] : []))[0];
  /** Who may read changes, so the page is new, and doesn't know any more what went as one thing. Then each has a line. */
  const newPage = (): void => {
    for (const whole of presses.filter(({ line }) => line === 'Alice')) {
      presses.splice(presses.indexOf(whole), 1);
      for (const relation of Object.keys(VALUES)) {
        const there = words.filter((word) => word.relation === relation && word.gone === whole);
        while (there.length > 0) {
          const first = there.filter(({ theirs }) => theirs).at(-1) ?? there.at(-1)!;
          const older = olderThan(first, there);
          const keys = new Set([first, ...older].map(({ value }) => keyOf(value)));
          const press: Press = { at: whole.at, ids: [first.id], line: first.value };
          presses.push(press);
          for (const word of there.filter(({ value }) => keys.has(keyOf(value)))) {
            word.gone = press;
            there.splice(there.indexOf(word), 1);
          }
        }
      }
    }
  };

  /** What goes with this Forget. And what an earlier one had taken, if one of these had still replaced it. */
  const take = (press: Press, there: readonly Word[], goes: (one: Word) => boolean): void => {
    const now = there.filter(goes);
    const hidden = words.filter(({ gone, over }) => typeof gone === 'object' && over !== undefined && now.includes(over));
    for (const one of [...now, ...hidden]) {
      one.gone = press;
      const later = words.slice(words.indexOf(one) + 1).filter(({ relation }) => relation === one.relation && hasOne(relation));
      one.over = later.find((word) => (word.theirs || !one.theirs) && counts(word) && !now.includes(word));
    }
  };

  const forget = async (word: Word, correctedToo: boolean, who: string): Promise<Press> => {
    const press: Press = { at: now, ids: [word.id], line: word.value };
    const there = words.filter((one) => one.relation === word.relation && counts(one));
    const same = there.filter((one) => keyOf(one.value) === keyOf(word.value));
    const theirs = current(word.relation).filter((one) => one.theirs && same.includes(one));
    const older = correctedToo ? theirs.flatMap((one) => olderThan(one, there)) : [];
    // What a chat has said again since, nobody has seen: their word hid it. That goes for a value too that they had forgotten before.
    const before = correctedToo ? theirs.flatMap((one) => olderThan(one, words.filter(({ relation }) => relation === one.relation))) : [];
    const keys = new Set([word, ...older, ...before.filter(isReplaced)].map(({ value }) => keyOf(value)));
    await h.forget({ ids: [word.id], ...(correctedToo ? { correctedToo: true } : {}) }, h.ctx({ userId: who }));
    if (older.some((one) => !same.includes(one))) count.tookOldAlong += 1;
    // Without the field too, what a chat has learned something over meanwhile: the rows don't say which Forget it was.
    const isUnder = (one: Word): boolean =>
      theirs.some((word) => olderThan(word, there).includes(one) && there.slice(there.indexOf(word) + 1).some((later) => !keys.has(keyOf(later.value))));
    const goes = (one: Word): boolean => keys.has(keyOf(one.value)) || older.includes(one) || (!one.theirs && isUnder(one));
    take(press, there, goes);
    presses.push(press);
    if (current(word.relation).length > 0 && hasOne(word.relation)) count.broughtBack += 1;
    return press;
  };
  const undo = async (press: Press, ids: readonly string[], who: string): Promise<void> => {
    await h.unforget({ ids: [...ids] }, h.ctx({ userId: who }));
    presses.splice(presses.indexOf(press), 1);
    const back = words.filter(({ gone }) => gone === press);
    for (const word of back) delete word.gone;
    // And what says the same, was there by then and went later. When that went with all of a thing, the rest of it is listed one by one from now on.
    for (const word of words) {
      const { gone, relation, value } = word;
      if (typeof gone !== 'object' || gone.at < press.at || word.saved > press.at) continue;
      if (!back.some((one) => one.relation === relation && keyOf(one.value) === keyOf(value))) continue;
      delete word.gone;
      gone.inParts = true;
    }
  };

  let isShared = false;
  let lastFix: { undo: MemoryUncorrectInput; saved: Word[]; replaced: Word[] } | undefined;
  const step = async (): Promise<boolean> => {
    const relation = pick(Object.keys(VALUES));
    const value = pick(VALUES[relation]!);
    // In a slot a second one replaces the first. Elsewhere both would be on the page, and it would forget two lines at once.
    const isThere = !hasOne(relation) && current(relation).some((word) => keyOf(word.value) === keyOf(value));
    const who = isShared && below(2) === 0 ? BOB : ALICE;
    const shown = inUse();
    const fix = lastFix;
    lastFix = undefined;
    const what = pick(['learn', 'learn', 'learn', 'save', 'correct', 'correct', 'correct', 'take back', 'forget', 'forget', 'forget', 'undo in the chat', 'all', 'later', 'later', 'share'] as const);
    if (what === 'learn' && !isThere) {
      log.push(`a chat learns ${relation} ${value}`);
      await learn(relation, value);
    } else if (what === 'save' && !isThere) {
      log.push(`they say ${relation} ${value}`);
      const { id } = await h.remember({ about: 'user', relation, value });
      words.push({ id, relation, value, theirs: true, saved: now });
    } else if (what === 'correct' && shown.length > 0) {
      const one = pick(shown);
      const named = shown.filter((word) => word === one || below(4) === 0);
      const to = pick(VALUES[one.relation]!);
      if (shown.some((word) => keyOf(word.value) === keyOf(to))) return false;
      log.push(`they correct ${named.map((word) => word.value).join(' and ')} to ${to}`);
      const out = await h.correct({ ids: named.map(({ id }) => id), value: to });
      const replaced = named.filter((word) => !hasOne(word.relation));
      for (const word of replaced) word.gone = 'replaced';
      const saved = out.saved.map((row): Word => {
        const relations = row.replaced.map((id) => words.find((word) => word.id === id)!.relation);
        return { id: row.id, relation: relations.find(hasOne) ?? relations[0]!, value: to, theirs: true, saved: now };
      });
      words.push(...saved);
      lastFix = { undo: undoOf(out), saved, replaced };
      count.corrected += 1;
    } else if (what === 'take back' && fix !== undefined) {
      log.push('they take that back');
      await h.uncorrect(fix.undo);
      for (const word of fix.saved) word.gone = 'taken back';
      for (const word of fix.replaced) delete word.gone;
    } else if ((what === 'forget' || what === 'undo in the chat') && shown.length > 0) {
      const word = pick(shown);
      const before = await stored();
      // Something forgotten before that this opens again is closed again at once, with a new date. It isn't in use either way.
      const said = (row: ExportFact): string => `${row.relation} ${keyOf(row.value)}`;
      const forgotten = new Set(before.filter(isForgotten).map(said));
      // Of the others that are over, only how: of two that say the same, either can be the one that replaced it.
      const apart = (rows: ExportFact[]): unknown[] =>
        rows
          .filter((row) => row.until === undefined || !forgotten.has(said(row)))
          .map((row) => (row.until === undefined ? row : { id: row.id, isReplaced: row.closedBy !== undefined }));
      log.push(`they forget ${word.value}${what === 'forget' ? '' : ', without the field'}`);
      const press = await forget(word, what === 'forget', who);
      if (below(3) === 0) {
        wait(pick([1, 5_000]));
        log.push('Undo');
        await undo(press, press.ids, who);
        expect(apart(await stored()), log.join('\n')).toEqual(apart(before));
        count.undoneAtOnce += 1;
      }
    } else if (what === 'all') {
      const alice = (await sorted()).topics.flatMap(({ things }) => things).find(({ name }) => name === 'Alice');
      if (alice === undefined) return false;
      log.push('they forget all of Alice');
      const { ids } = await h.bus.call<unknown, MemoryForgetThingOutput>('memory:forget-thing', h.ctx({ userId: who }), { thing: alice.id });
      const press: Press = { at: now, ids, line: 'Alice' };
      take(press, words.filter(counts), () => true);
      presses.push(press);
      count.all += 1;
    } else if (what === 'later') {
      const { forgotten } = await page();
      if (forgotten.length === 0) return false;
      const line = pick(forgotten);
      const press = pressOf(line);
      expect(press, `${JSON.stringify(line)} after\n${log.join('\n')}`).toBeDefined();
      // One part of what went as one thing. This list doesn't say which words are in it.
      if (press!.inParts === true) return false;
      log.push(`from the list, they undo what they forgot on ${line.at}`);
      await undo(press!, line.ids, who);
      count.undoneLater += 1;
    } else if (what === 'share' && below(3) === 0) {
      isShared = !isShared;
      log.push(isShared ? 'they share the agent' : 'they stop sharing');
      h.setShared(isShared);
      newPage();
      count.shared += 1;
    } else {
      return false;
    }
    return true;
  };

  const check = async (): Promise<void> => {
    const why = `history ${seed}\n${log.join('\n')}`;
    const wanted = [...new Set(inUse().map(({ value }) => keyOf(value)))].sort();
    const about = (values: readonly string[]): string[] => [...new Set(values.map(keyOf))].filter((key) => key !== 'maria').sort();
    const { statements } = await h.recall({ activeOnly: true, limit: 50 });
    expect(about(statements.map(({ value }) => value)), why).toEqual(wanted);
    const read = await sorted();
    const memories = read.topics.flatMap(({ things }) =>
      things.flatMap(({ sentences, more }) => [...sentences.flatMap((sentence) => sentence.memories), ...more]),
    );
    expect(about(memories.map(({ value }) => value)), `on the page, ${why}`).toEqual(wanted);
    // An Undo can have brought back all of a later one as well.
    const recent = presses.filter((press) => press.at > now - KEEP_FORGOTTEN_DAYS * DAY && words.some(({ gone }) => gone === press));
    // A chat that says again what is there leaves two memories, and this writer gives each its sentence. Both went, so both are listed.
    const says = ({ text, thing }: Line, press: Press | undefined): string | undefined => {
      if (press?.line === 'Alice' && press.inParts === true && thing === undefined) return `${presses.indexOf(press)}`;
      return press && text && `${presses.indexOf(press)} ${keyOf(text).replace('about ', '')}`;
    };
    const lines = read.forgotten.filter((line, at, all) => {
      const words = says(line, pressOf(line));
      return words === undefined || all.findIndex((one) => says(one, pressOf(one)) === words) === at;
    });
    const listed = lines.map(pressOf);
    // One line each. Only the same thing forgotten twice is there once.
    expect(new Set(listed).size, `a line too many, ${JSON.stringify(read.forgotten)}, ${why}`).toBe(lines.length);
    expect(listed, `a line that nobody forgot, ${why}`).not.toContain(undefined);
    const taken = (press: Press | undefined): string[] => words.filter(({ gone }) => gone === press).map(({ value }) => keyOf(value));
    const there = new Set(listed.flatMap(taken));
    for (const press of recent) {
      if (!listed.includes(press) && !taken(press).some((key) => there.has(key))) expect.fail(`no line for "${press.line}", ${why}`);
    }
  };

  for (let i = 0; i < 24; i += 1) {
    wait(below(3) === 0 ? DAY * (1 + below(9)) : MINUTE * (1 + below(500)));
    log.push(new Date(now).toISOString());
    if (below(9) === 0) {
      log.push('sweep');
      // By then the ten seconds are over in which a correction can be taken back.
      lastFix = undefined;
      if (below(2) === 0) wait(31 * DAY);
      await sweep();
      for (const press of presses.filter(({ at }) => at <= now - KEEP_FORGOTTEN_DAYS * DAY)) {
        presses.splice(presses.indexOf(press), 1);
        for (const word of words) if (word.gone === press) word.gone = 'erased';
        count.erased += 1;
      }
    } else {
      let open = (): void => undefined;
      if (below(3) === 0) {
        gate = new Promise((resolve) => (open = resolve));
        const value = `book ${i}`;
        table[value] = { page: 'People', thing: 'Alice' };
        await learn('likes', value);
        log.push(`a chat learns likes ${value}, and a pass begins`);
        await page();
        wait(1);
        count.during += 1;
        open = ((release) => () => {
          gate = undefined;
          release();
        })(open);
      }
      // What waits for the pass has to be able to end, so the gate opens a little later by itself.
      const timer = setTimeout(() => open(), 20);
      const did = await step();
      clearTimeout(timer);
      open();
      if (!did) continue;
    }
    count.steps += 1;
    await check();
  }
}

it('after each step just that is in use which should be, and each Forget is one line', async () => {
  for (let seed = 1; seed <= 120; seed += 1) {
    await live(seed);
    await harness!.teardown();
    harness = undefined;
  }
  // Every kind of thing did happen, and not once or twice.
  for (const [what, times] of Object.entries(count)) expect(times, what).toBeGreaterThan(10);
}, 180_000);
