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
  lives_in: ['Boston', 'boston.', 'Boston, Massachusetts', 'Denver', 'Miami', 'Austin'],
  works_at: ['Acme', 'Globex', 'ACME', 'Initech'],
  likes: ['tea', 'long walks', 'chess'],
};
const places = VALUES['lives_in']!;
const hasOne = (relation: string): boolean => relation !== 'likes';
const keyOf = (value: string): string => value.toLowerCase().replace(/\W+$/, '');
/** Forgetting a place also takes the same one with more detail, or with less. */
const saysSame = (a: string, b: string): boolean => {
  const [one, other] = [keyOf(a), keyOf(b)];
  return one === other || one.startsWith(`${other}, `) || other.startsWith(`${one}, `);
};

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
  /** When it was taken back, and what said the same by then and was over. */
  copies?: { at: number; all: readonly Word[] };
  /** And how it was before it went with that. */
  was?: Pick<Word, 'gone' | 'over' | 'was'>;
}
/** One press on Forget, which is one line in Recently forgotten. */
interface Press {
  at: number;
  ids: readonly string[];
  line: string;
  /** What stayed in use. */
  left?: readonly Word[];
  inParts?: true;
  undone?: true;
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

const count = { steps: 0, corrected: 0, tookOldAlong: 0, leftMoreDetail: 0, leftLessDetail: 0, broughtBack: 0, all: 0, undoneAtOnce: 0, undoneLater: 0, erased: 0, during: 0, shared: 0 };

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
    for (let looks = 0; ; ) {
      // A pass rests for a moment after the one before it, by this clock. So when one has only just ended, look again.
      wait(2);
      const read = await page();
      if (read.sorting !== 'working' && (read.unsorted === 0 || (looks += 1) > 3)) return read;
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  };
  /** What memory says is in use. */
  const inUseNow = async (): Promise<Array<{ relation: string; value: string }>> =>
    (await h.recall({ activeOnly: true, limit: 50 })).statements.map(({ relation, value }) => ({ relation, value }));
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
        word.relation === relation && word !== theirs && word !== heard && (counts(word) || isReplaced(word) || word.gone === 'replaced') && keyOf(word.value) === keyOf(heard.value),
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

  const save = async (relation: string, value: string): Promise<Word> => {
    const { id } = await h.remember({ about: 'user', relation, value });
    const word: Word = { id, relation, value, theirs: true, saved: now };
    words.push(word);
    return word;
  };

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
          const press: Press = { at: whole.at, ids: [first.id], line: first.value, left: whole.left! };
          presses.push(press);
          // Nor has what was still under it.
          for (const word of there.filter(({ value, was }) => keys.has(keyOf(value)) || was?.over === first)) {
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
    /** The last word somebody has said there. It can be hidden, but nothing has ended it. */
    const isLast = (one: Word): boolean =>
      !words.slice(words.indexOf(one) + 1).some((later) => later.relation === one.relation && counts(later) && (later.theirs || !one.theirs));
    const [open, used] = [there.filter(isLast), inUse()];
    const hidden = words.filter(({ gone, over }) => typeof gone === 'object' && over !== undefined && now.includes(over));
    for (const one of [...now, ...hidden]) {
      if (hidden.includes(one)) one.was = { ...one };
      one.gone = press;
      const later = words.slice(words.indexOf(one) + 1).filter(({ relation }) => relation === one.relation && hasOne(relation));
      one.over = later.find((word) => (word.theirs || !one.theirs) && counts(word) && !now.includes(word));
    }
    // What would be in use again now, but says what an earlier Forget still holds, and was over by then: it goes too.
    const isHeld = (one: Word): boolean =>
      !used.includes(one) &&
      !open.includes(one) &&
      words.some((word) => {
        const { gone, relation, value } = word;
        if (typeof gone !== 'object' || gone === press || isReplaced(word) || relation !== one.relation || !saysSame(value, one.value)) return false;
        return one.saved <= gone.at && !gone.left!.includes(one);
      });
    for (let one = inUse().find(isHeld); one !== undefined; one = inUse().find(isHeld)) one.gone = press;
    press.left = inUse();
  };

  const forget = async (word: Word, correctedToo: boolean, who: string): Promise<Press> => {
    const press: Press = { at: now, ids: [word.id], line: word.value };
    const there = words.filter((one) => one.relation === word.relation && counts(one));
    const same = there.filter((one) => saysSame(one.value, word.value));
    const theirs = current(word.relation).filter((one) => one.theirs && same.includes(one));
    const older = correctedToo ? theirs.flatMap((one) => olderThan(one, there)) : [];
    // What a chat has said again since, nobody has seen: their word hid it. That goes for a value too that they had forgotten before.
    const before = correctedToo ? theirs.flatMap((one) => olderThan(one, words.filter(({ relation }) => relation === one.relation))) : [];
    const keys = new Set([word, ...older, ...before.filter(isReplaced)].map(({ value }) => keyOf(value)));
    const usedBefore = await inUseNow();
    await h.forget({ ids: [word.id], ...(correctedToo ? { correctedToo: true } : {}) }, h.ctx({ userId: who }));
    // Whatever this test thinks was said when: what they could see and didn't press is still there.
    const usedAfter = await inUseNow();
    for (const one of usedBefore.filter(({ relation, value }) => relation !== word.relation || !saysSame(value, word.value))) {
      expect(usedAfter, `they didn't forget ${one.value}, ${log.join('\n')}`).toContainEqual(one);
      for (const { value } of older.filter(({ value }) => saysSame(value, one.value))) {
        if (keyOf(value).length < keyOf(one.value).length) count.leftMoreDetail += 1;
        else count.leftLessDetail += 1;
      }
    }
    if (older.some((one) => !same.includes(one))) count.tookOldAlong += 1;
    const isPressed = (one: Word): boolean => same.includes(one) || keys.has(keyOf(one.value)) || older.includes(one);
    // Without the field too, what a chat has learned something over meanwhile: the rows don't say which Forget it was. Not what is under an older word of theirs.
    const isUnder = (one: Word): boolean => {
      const since = there.slice(there.indexOf(one) + 1).filter((later) => !isPressed(later));
      return (
        !since.some((later) => later.theirs) &&
        same.some(
          (last) =>
            olderThan(last, there).some((old) => old === one || keyOf(old.value) === keyOf(one.value)) &&
            since.some((later) => there.indexOf(later) > there.indexOf(last)),
        )
      );
    };
    const goes = (one: Word): boolean => isPressed(one) || (!one.theirs && isUnder(one));
    take(press, there, goes);
    presses.push(press);
    if (current(word.relation).length > 0 && hasOne(word.relation)) count.broughtBack += 1;
    return press;
  };
  /** As it was before that Forget. What had gone before that stays gone, unless that was undone since. */
  const giveBack = (word: Word): void => {
    let { was } = word;
    while (typeof was?.gone === 'object' && was.gone.undone) was = was.was;
    for (const key of ['gone', 'over', 'was'] as const) delete word[key];
    Object.assign(word, was && { gone: was.gone, over: was.over, was: was.was });
  };
  const undo = async (press: Press, ids: readonly string[], who: string): Promise<void> => {
    await h.unforget({ ids: [...ids] }, h.ctx({ userId: who }));
    presses.splice(presses.indexOf(press), 1);
    press.undone = true;
    const back = words.filter(({ gone }) => gone === press);
    for (const word of back) giveBack(word);
    // And what says the same as what they had pressed, was there by then and went later. When that went with all of a thing, the rest of it is listed one by one from now on.
    for (const word of words) {
      const { gone, relation, value } = word;
      if (typeof gone !== 'object' || gone.at < press.at || word.saved > press.at) continue;
      const isOfThat = (one: Word): boolean => press.line === 'Alice' || saysSame(one.value, press.line);
      if (!back.some((one) => one.relation === relation && isOfThat(one) && saysSame(one.value, value))) continue;
      giveBack(word);
      back.push(word);
      gone.inParts = true;
    }
    // Another word of theirs had come after these and is forgotten too. What a chat had learned beside that one is over them now.
    for (const word of back.filter((one) => counts(one) && hasOne(one.relation))) {
      const there = words.slice(words.indexOf(word) + 1).filter(({ relation }) => relation === word.relation);
      for (const { theirs, gone } of there) {
        if (!theirs || typeof gone !== 'object') continue;
        const over = there.slice(there.findIndex((one) => one.theirs && one.gone === gone) + 1).find((one) => counts(one) && one.saved <= gone.at);
        if (over !== undefined && !word.theirs) Object.assign(word, { gone, over });
      }
    }
  };

  /**
   * The erase of these. `under`: what had gone with them, but is still under something that a chat had learned. It has no
   * end of its own, which is a known limit: from now on it is like any other that was replaced. An erase never changes
   * what is in use. When it would, it waits.
   */
  const erase = (goes: readonly Word[], under: readonly Word[] = []): boolean => {
    const [used, before] = [inUse(), words.map((word) => ({ ...word }))];
    const isThere = (word: Word): boolean => counts(word) || isReplaced(word);
    // What one of these had replaced is over for good: nothing opens it again.
    const overForGood = new Set(goes);
    for (const word of [...words].reverse()) {
      if (!isThere(word) || used.includes(word) || !hasOne(word.relation)) continue;
      const later = words.slice(words.indexOf(word) + 1).filter(({ relation }) => relation === word.relation);
      if (overForGood.has(later.find((one) => (one.theirs || !word.theirs) && isThere(one))!)) overForGood.add(word);
    }
    const clear = (word: Word): void => {
      for (const key of ['gone', 'over', 'was', 'copies'] as const) delete word[key];
    };
    for (const word of [...under, ...overForGood]) clear(word);
    for (const word of overForGood) word.gone = goes.includes(word) ? 'erased' : 'replaced';
    if (inUse().every((word) => used.includes(word))) return true;
    words.forEach((word, i) => {
      clear(word);
      Object.assign(word, before[i]);
    });
    return false;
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
    const what = pick(['learn', 'learn', 'learn', 'said again', 'said again', 'save', 'correct', 'correct', 'correct', 'take back', 'forget', 'forget', 'forget', 'undo in the chat', 'all', 'later', 'later', 'share'] as const);
    if (what === 'learn' && !isThere) {
      log.push(`a chat learns ${relation} ${value}`);
      await learn(relation, value);
    } else if (what === 'said again') {
      // By chance this seldom comes together: they say another place, and a chat mentions the old one again in its own words.
      const old = pick(places);
      const theirs = pick(places.filter((place) => !saysSame(place, old)));
      const again = pick(places.filter((place) => saysSame(place, old)));
      log.push(`a chat learns ${old}, they say ${theirs}, a chat learns ${again}`);
      await learn('lives_in', old);
      wait(MINUTE);
      const word = await save('lives_in', theirs);
      wait(MINUTE);
      await learn('lives_in', again);
      wait(MINUTE);
      if (below(4) === 0) return true;
      log.push(`they forget ${theirs}`);
      await forget(word, true, who);
    } else if (what === 'save' && !isThere) {
      log.push(`they say ${relation} ${value}`);
      await save(relation, value);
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
      for (const word of fix.saved.filter(({ relation }) => hasOne(relation))) {
        const isOver = (one: Word): boolean => one.relation === word.relation && counts(one) && !current(one.relation).includes(one);
        word.copies = { at: now, all: words.filter((one) => isOver(one) && saysSame(one.value, word.value)) };
      }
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
      // A known limit: what had gone with this one, and then with a later one, gets a line of its own from now on.
      if (words.some(({ was }) => was?.gone === press)) return false;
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
    // A chat that says again what is there, or with more detail, leaves two memories, and this writer gives each its sentence. Both went, so both are listed.
    const says = ({ text, thing }: Line, press: Press | undefined): string | undefined => {
      if (press?.line === 'Alice' && press.inParts === true && thing === undefined) return `${presses.indexOf(press)}`;
      return press && text && `${presses.indexOf(press)} ${keyOf(text).replace('about ', '').split(', ')[0]!}`;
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
    const there = listed.flatMap(taken);
    for (const press of recent) {
      if (!listed.includes(press) && !taken(press).some((key) => there.some((one) => saysSame(one, key)))) expect.fail(`no line for "${press.line}", ${why}`);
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
      const isDue = ({ at }: { at: number }): boolean => at <= now - KEEP_FORGOTTEN_DAYS * DAY;
      for (const word of words) {
        // What a correction said that was taken back looks like something forgotten, and ends the same way.
        if (word.copies && isDue(word.copies)) erase([word, ...word.copies.all.filter((one) => counts(one) && !inUse().includes(one))]);
      }
      for (const press of presses.filter(isDue)) {
        const all = words.filter(({ gone }) => gone === press);
        const ended = all.filter((word) => !isReplaced(word));
        const isCopy = (word: Word): boolean => ended.some(({ relation, value }) => relation === word.relation && saysSame(value, word.value));
        // Also one that an Undo has given back since, when it was over by then.
        const goes = words.filter(
          (word) => isCopy(word) && (word.gone === press || (counts(word) && word.saved <= press.at && ![...press.left!, ...inUse()].includes(word))),
        );
        if (!erase(goes, all.filter((word) => !goes.includes(word)))) continue;
        presses.splice(presses.indexOf(press), 1);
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
}, 120_000);
