import { describe, expect, it } from 'vitest';

import type { ExportFact } from '../export-render.js';
import {
  checkedTyped,
  corrected,
  emptyPages,
  fileNew,
  forgotThing,
  movedOut,
  pageRows,
  partThings,
  shown,
  takenBack,
  unforgot,
  without,
  toWriteFrom,
  workIn,
  written,
  type Home,
  type PageRows,
  type PagesDoc,
  type PageThing,
  type Written,
} from '../pages-doc.js';
import { isOutdated } from '../pages-names.js';
import type { TopicId } from '../pages-topics.js';
import { isForgotten, rementionedSlotRows } from '../profile.js';
import { randomBelow } from './forgotten-pairs.js';

const T0 = Date.parse('2026-12-01T09:00:00.000Z');
const NOTHING = { fresh: [], aside: [], typed: [], toPart: [], toMove: [], toWrite: [] };

/**
 * Random histories. A person and a chat change memories while filings, writes
 * and checks are out, which use the rows from when they began. What has to hold
 * is written down here from the rules, without asking the code: only what a
 * step does to the document is the code's.
 */

/**
 * What a name can say, and how: in a name, and in a memory. The test knows what
 * each means and never compares words, so it can find where the code compares
 * them wrongly. None of the texts says anything else in this list.
 */
const MEANINGS: Readonly<Record<string, { named: readonly string[]; said: readonly string[] }>> = {
  harrow: { named: ['Harrow', 'HARROW', 'Harrow’s'], said: ['Harrow signs'] },
  fellside: { named: ['Fellside'], said: ['as at Fellside'] },
  priya: { named: ['Priya'], said: ['Priya knows'] },
  // A model names things in its own words.
  takeover: { named: ['takeover', 'TAKEOVERS', 'acquisition'], said: ['the takeover', 'two takeovers'] },
  deal: { named: ['deal', 'Deals'], said: ['a deal', 'three deals'] },
  hiring: { named: ['hiring'], said: ['we hire in June', 'the hiring'] },
  audit: { named: ['audit'], said: ['audit'] },
  pilot: { named: ['pilot'], said: ['pilot'] },
  merger: { named: ['merger'], said: ['merger'] },
  mergersAndAcquisitions: { named: ['M&A'], said: ['M&A talks'] },
  seriesB: { named: ['Series B'], said: ['a Series B', 'series b in May'] },
  staff: { named: ['HR'], said: ['their HR'] },
  america: { named: ['US'], said: ['in the US'] },
  price: { named: ['£48,000', '48000'], said: ['£48,000', '48.000 a year', '48 000 kr', '48000 in all'] },
  // The other half of a price is in it too.
  seats: { named: ['48'], said: ['48 seats', '48 seats at £12,000'] },
  year: { named: ['2027'], said: ['in 2027', 'on 12.05.2027'] },
  quarter: { named: ['Q3'], said: ['by q3'] },
  // These two begin alike.
  invoice: { named: ['4829117'], said: ['invoice 4829117'] },
  nextInvoice: { named: ['4829118'], said: ['invoice 4829118'] },
  // These begin alike too, and say different things.
  complaint: { named: ['complaint', 'Complaints'], said: ['a complaint'] },
  complete: { named: ['complete'], said: ['complete since May'] },
  project: { named: ['プロジェクト'], said: ['プロジェクト'] },
  cancelled: { named: ['プロジェクト中止'], said: ['中止', 'プロジェクト中止'] },
  seriesA: { named: ['Series A'], said: ['the Series A', 'Series A in May'] },
  // Short, and yet they say something.
  novelty: { named: ['new', 'New'], said: ['a new one'] },
  refusal: { named: ['no', 'No'], said: ['no more of it'] },
  purchase: { named: ['인수'], said: ['인수', '인수를'] }, // The second has an ending: another word to a program.
  plan: { named: ['収購計画'], said: ['収購計画', '収購'] },
};
const MEANT = Object.keys(MEANINGS);
/** Whom or what a memory is about says something too. */
const ABOUT = ['harrow', 'fellside', 'priya', 'assistant'];
/** Texts that mean none of these, with small words in them. */
const IDLE = ['let us know', 'it is with the team', 'as we said to you', 'A call is due', 'and so I said'];

const bare = (name: string): string => name.replace(/[“”]/g, '').toLowerCase();

/** Something a pass has out. `asked` is what it asked about, once it did. */
interface Out {
  kind: 'file' | 'write' | 'check';
  since: number;
  rows: PageRows;
  /** `toMove`: things with a name that is out of date. */
  asked?: { ids: string[]; thing?: string; toMove?: string[] };
}

/** How often each hard case came up. A simulation in which nothing happens holds every rule. */
const tally = {
  changes: 0,
  /** Sentences in the document, added up over all changes. */
  sentences: 0,
  /** While a write was out, about its own thing. */
  forgottenMeanwhile: 0,
  correctedMeanwhile: 0,
  undoneMeanwhile: 0,
  erased: 0,
  parted: 0,
  joinedHidden: 0,
  /** Names that had to go: only replaced memories said it, and what replaced them was taken away. */
  hiddenByReplaced: 0,
  /** Only a replaced one said it, and what was forgotten is the same thing, learned again. */
  hiddenByCopy: 0,
  /** Though a search-only memory still says it. */
  hiddenThoughAside: 0,
  /** What said it was erased before a pass had parted the thing. */
  erasedUnparted: 0,
  /** Nothing of the thing's own was live then: its name was on no page, and would have stayed in the document. */
  erasedHidden: 0,
  undoneBeforeCheck: 0,
  undoneAfterCheck: 0,
  /** A memory gave a name, and was taken back or put elsewhere before it was filed. */
  namedByOneThatNeverCame: 0,
  /** A write left out one that waits for its check. */
  leftOutUnchecked: 0,
  /** Forgotten ones that kept their place when their thing was parted, and those for search only. */
  keptPlace: 0,
  /** For search only and without a thing, and then with another one, or with none. */
  putAside: 0,
  /** Another pass had something on a page for one of these. */
  keptOffPage: 0,
  /** Of these, the ones an Undo brought back. */
  backWithoutName: 0,
  /** Forgotten whole after it had lost a memory for good: name and entry wait for the Undo all the same. */
  wholeWaits: 0,
  /** A model answered a name with nothing in it. */
  noName: 0,
  /** Things whose name somebody had corrected away. */
  moved: 0,
  /** Their live memories, all with a new place in the same step. */
  movedAlong: 0,
  /** For want of a home for the others, only some. */
  movedInPart: 0,
  /** Something that had left like that was taken away where it was by then, and the old name had to go. */
  hiddenByMoved: 0,
  /** These were to be moved when the pass asked, and not any more when it saved: an Undo, a Forget, another correction. */
  stayedAfterAll: 0,
  /** The model found the very name that was out of date, for what is in use. */
  namedAgain: 0,
  /** The same, while something typed there waited for its check. */
  namedBeforeCheck: 0,
  /** Something came back to a thing it had left. */
  cameBack: 0,
  /** One that had been let on a page was found private later. */
  privateAfterAll: 0,
  /** And only that one had said what a heading says. */
  hiddenByPrivate: 0,
  /** Among the passes at the end, which nobody disturbs. */
  partingsInARow: 0,
};

/** `fromHalf`: it begins with a thing that is out of date, and has only partly left for others. Else with a dozen new memories. */
function live(seed: number, changes: number, fromHalf = false): void {
  const below = randomBelow(seed);
  const pick = <T>(from: readonly T[]): T => from[below(from.length)]!;
  const some = <T>(from: readonly T[], oneIn = 2): T[] => from.filter(() => below(oneIn) === 0);
  const maybe = (oneIn: number): boolean => below(oneIn) === 0;

  let now = 0;
  let made = 0;
  let pages = emptyPages('own');
  const store = new Map<string, ExportFact>();
  const erased = new Set<string>();
  /** What each sentence was written from. No two have the same text. */
  const writtenFrom = new Map<string, string>();
  const fixes: { saved: string[] }[] = [];
  const out: Out[] = [];
  const steps: string[] = [];
  const hold = (holds: boolean, what: () => string): void => {
    if (!holds) throw new Error(what());
  };

  const stored = (): ExportFact[] => [...store.values()];
  const liveNow = (): Set<string> => {
    const all = stored();
    const inUse = all.filter((one) => one.until === undefined);
    const hidden = rementionedSlotRows(inUse, all);
    return new Set(inUse.filter((one) => !hidden.has(one)).map((one) => one.id));
  };
  const own = (t: PageThing): string[] => [...t.sentences.flatMap((s) => s.ids), ...t.left, ...t.unseen];
  const all = (t: PageThing): string[] => [...own(t), ...t.told, ...t.aside];
  const placed = (of: PagesDoc): string[] => [...of.things.flatMap(all), ...of.loose];

  // The test's own account. Nothing here is ever asked of the document or the code.
  /** What each memory means. It stays when the memory is erased. */
  const means = new Map<string, ReadonlySet<string>>();
  /** What each name means. */
  const nameMeans = new Map<string, ReadonlySet<string>>([['', new Set()]]);
  /** Things that were parted, and are still there for what was forgotten, or is for search only. */
  const nameless = new Set<string>();
  /** What has left a thing, since a model named it last. */
  const leftIt = new Map<string, Set<string>>();
  const hadIn = (t: PageThing): string[] => [...all(t), ...(leftIt.get(t.id) ?? [])];
  /** For search only: that holds for good, unless a person takes it back. */
  const offPage = new Set<string>();
  /** Of these, the ones that had been checked before, and can have given a name. */
  const privateNow = new Set<string>();
  /** Every memory that was ever in a thing, or there when a model named it. */
  const gave = new Map<string, Set<string>>();
  /** Of these, the ones that were not for search only then. */
  const gaveOpenly = new Map<string, Set<string>>();
  /** Forgotten, never right, taken back after the check, or erased. */
  const takenAway = new Set<string>();
  const replacedBy = new Map<string, string>();
  /** Saved from the dialog, not checked yet. */
  const waiting = new Set<string>();
  /** Things that may ask more of their name: something was taken from them once, or was never let in. */
  const strict = new Set<string>();
  /** What was in a thing when it was forgotten whole, by the time of that. */
  const gaveWhole = new Map<string, ReadonlySet<string>>();
  /** Learned once more after it was replaced. */
  const again = new Set<string>();
  /** Of these, the ones that lost it for good: no Undo brings it back into them. */
  const poorer = new Set<string>();
  /** The same, give or take what comes after a comma. */
  const saysTheSame = (a: ExportFact, b: ExportFact): boolean =>
    a.about === b.about && a.relation === b.relation && (`${a.value}, `.startsWith(`${b.value}, `) || `${b.value}, `.startsWith(`${a.value}, `));
  const forgottenLike = (id: string, wasOver: (old: ExportFact, one: ExportFact) => boolean): boolean => {
    const old = store.get(id);
    if (old?.closedBy === undefined) return false;
    return stored().some((one) => isForgotten(one) && old.recordedAt <= one.until! && wasOver(old, one) && saysTheSame(old, one));
  };
  /** Replaced, and over when somebody forgot the same thing: they meant this one too. */
  const wasMeant = (id: string): boolean => forgottenLike(id, (old, one) => old.until! <= one.until!);
  /** This store leaves two open in one slot, and no real one does. The older one of them can count as over. */
  const mayBeMeant = (id: string): boolean => forgottenLike(id, (old, one) => old.until! <= one.until! || old.slot !== undefined);
  const isAway = (id: string, meant = wasMeant): boolean => {
    for (let at: string | undefined = id; at !== undefined; at = replacedBy.get(at)) if (takenAway.has(at) || meant(at)) return true;
    return false;
  };
  const vouches = (t: PageThing, what: string, isLive: ReadonlySet<string>): boolean =>
    [...own(t), ...t.told].some((id) => isLive.has(id) && means.get(id)!.has(what));
  /** What the heading says that something taken away said, and nothing the page shows does. */
  const givenAway = (t: PageThing, isLive: ReadonlySet<string>): { what: string; by: string[] }[] =>
    [...nameMeans.get(t.name)!].flatMap((what) => {
      const by = [...gave.get(t.id)!].filter((id) => means.get(id)!.has(what) && (isAway(id) || (privateNow.has(id) && gaveOpenly.get(t.id)!.has(id))));
      return by.length === 0 || vouches(t, what, isLive) ? [] : [{ what, by }];
    });

  /** What stands for it now, when a person or the agent put something else there. A chat that learned something newer doesn't count. */
  const fixedTo = (id: string): string | undefined => {
    let [at, isFixed] = [id, false];
    for (let by = replacedBy.get(at); by !== undefined; by = replacedBy.get(at)) {
      at = by;
      if (!store.has(at)) return undefined;
      isFixed ||= store.get(at)!.provenance !== 'extracted';
    }
    return isFixed ? at : undefined;
  };
  const saysOf = (id: string): string => `${store.get(id)!.about} ${store.get(id)!.value}`;
  const escaped = (one: string): string => one.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /** The same word, letter by letter. */
  const isIn = (word: string, says: string): boolean => new RegExp(`(?<![\\p{L}\\p{N}])${escaped(word)}(?![\\p{L}\\p{N}])`, 'iu').test(says);
  const wordsIn = (says: string): string[] =>
    (says.replace(/(\d)[.,'’ ](?=\d{3}(?!\d))/g, '$1').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((word) => word.replace(/s$/, ''));
  /**
   * Whether a heading says what somebody corrected away, and nothing on the page says it any more. `sure`: by what it
   * means, in the very words of the old memory. `maybe`: a word of it is in both, and not on the page. A name can be
   * exchanged for less than what it means ("Series B" for "Series A"), and that is all it costs.
   */
  const isOld = (t: PageThing, isLive: ReadonlySet<string>): { sure: boolean; maybe: boolean } => {
    // No name comes from what is for search only, and no page says it.
    const fixes = hadIn(t).flatMap((id) => (fixedTo(id) === undefined || t.aside.includes(id) ? [] : [{ old: id, by: fixedTo(id)! }]));
    const onPage = [...own(t), ...t.told, ...fixes.map(({ by }) => by).filter((id) => !offPage.has(id))].filter((id) => isLive.has(id));
    const forms = (what: string): string[] => MEANINGS[what]!.named.filter((form) => isIn(form, t.name));
    const sure = [...nameMeans.get(t.name)!].some(
      (what) =>
        fixes.some(({ old }) => means.get(old)!.has(what) && forms(what).some((form) => isIn(form, saysOf(old)))) &&
        !onPage.some((id) => means.get(id)!.has(what)),
    );
    const said = new Set(onPage.flatMap((id) => wordsIn(saysOf(id))));
    const past = new Set(fixes.flatMap(({ old }) => wordsIn(saysOf(old))));
    return { sure, maybe: wordsIn(t.name).some((word) => past.has(word) && !said.has(word)) };
  };

  /** Forgotten, and still there with all its words. */
  const waits = (id: string): boolean => store.has(id) && isForgotten(store.get(id)!);
  /** On no page, what was forgotten vouches for the name too. */
  const vouching = (t: PageThing, isLive: ReadonlySet<string>): ReadonlySet<string> =>
    own(t).some((id) => isLive.has(id)) ? isLive : new Set([...isLive, ...[...own(t), ...t.told].filter(waits)]);
  /** What a stored name says that only something erased said. */
  const outlives = (t: PageThing, isLive: ReadonlySet<string>): { what: string; by: string[] }[] =>
    givenAway(t, vouching(t, isLive)).map(({ what, by }) => ({ what, by: by.filter((id) => erased.has(id)) })).filter(({ by }) => by.length > 0);

  const nameOf = (what: readonly string[]): string => {
    const name = pick([(one: string) => one, (one: string) => `“${one}”`])(what.map((one) => pick(MEANINGS[one]!.named)).join(' '));
    // A new thing has it with a capital, which says nothing else.
    for (const one of [name, name.charAt(0).toUpperCase() + name.slice(1)]) nameMeans.set(one, new Set(what));
    return name;
  };

  const add = (more: Partial<ExportFact> = {}, given?: readonly string[]): string => {
    const id = `m${(made += 1)}`;
    const inSlot = given === undefined && maybe(4);
    const about = inSlot ? 'priya' : pick(ABOUT);
    const says = given ?? (inSlot ? [pick(['audit', 'pilot', 'merger'])] : some(MEANT, 8).slice(0, 4));
    const texts = says.map((what) => pick(MEANINGS[what]!.said));
    means.set(id, new Set(about === 'assistant' ? says : [about, ...says]));
    store.set(id, {
      id,
      about,
      relation: inSlot ? 'lives_in' : 'note',
      value: [...texts, ...(texts.length === 0 || (!inSlot && maybe(3)) ? [pick(IDLE)] : [])].join(', '),
      ...(inSlot ? { slot: 'lives_in' } : {}),
      when: new Date(T0 + now * 60_000).toISOString(),
      recordedAt: new Date(T0 + now * 60_000).toISOString(),
      provenance: pick(['extracted', 'agent', 'human']),
      ...more,
    });
    return id;
  };
  const learnAgain = (old: string): string => {
    const id = `m${(made += 1)}`;
    const { until: _until, closedBy: _closedBy, ...same } = store.get(old)!;
    const at = new Date(T0 + now * 60_000).toISOString();
    store.set(id, { ...same, id, when: at, recordedAt: at, provenance: pick(['extracted', 'agent', 'human']) });
    means.set(id, means.get(old)!);
    again.add(id);
    return id;
  };
  const close = (id: string, how: Partial<ExportFact> = {}): void =>
    void store.set(id, { ...store.get(id)!, until: new Date(T0 + now * 60_000).toISOString(), ...how });
  const reopen = (id: string): void => {
    const { until: _until, closedBy: _closedBy, neverTrue: _neverTrue, ...rest } = store.get(id)!;
    store.set(id, rest);
    takenAway.delete(id);
    replacedBy.delete(id);
  };
  const sentence = (ids: string[]): { text: string; ids: string[] } => {
    const text = `Sentence ${writtenFrom.size + 1}.`;
    writtenFrom.set(text, [...ids].sort().join());
    return { text, ids };
  };
  const answerOn = (ids: readonly string[]): Written | undefined => {
    if (maybe(6)) return undefined;
    const mixed = ids.map((id) => ({ id, at: below(1000) })).sort((a, b) => a.at - b.at).map(({ id }) => id);
    const sentences: Written['sentences'] = [];
    while (mixed.length > 0 && sentences.length < 4 && !(sentences.length > 0 && maybe(4))) {
      sentences.push(sentence(mixed.splice(0, 1 + below(3))));
    }
    // Now and then it forgets to say which ones are left.
    return { sentences, left: maybe(5) ? [] : mixed, over: maybe(5) };
  };
  /** `toMove`: no home for anything, because these are about to be taken apart. */
  const homeOf = (id: string, quiet: boolean, toMove: readonly string[]): Home => {
    const rows = pageRows(stored());
    const showing = pages.things.filter((t) => !toMove.includes(t.id) && (shown(t, rows)?.sentences.length ?? 0) > 0);
    const at = quiet ? showing : pages.things.filter((t) => !toMove.includes(t.id));
    // Search only, and about the very thing its heading names.
    const alike = at.filter((t) => [...nameMeans.get(t.name)!].some((what) => means.get(id)!.has(what)));
    if (alike.length > 0 && maybe(3)) return { thing: pick(alike).id, aside: true };
    if (at.length > 0 && maybe(2)) return maybe(4) ? { thing: pick(at).id, aside: true } : { thing: pick(at).id };
    if (maybe(6)) return 'search';
    const topic = pick<TopicId>(['projects', 'customers', 'you']);
    // Now and then it finds the very name of a thing nobody can see.
    if (maybe(40)) return { name: pick(['', '“”']), topic };
    // Nor does it know that it gives a name again that is about to go.
    const going = pages.things.filter((t) => toMove.includes(t.id) && !nameless.has(t.id));
    if (going.length > 0 && maybe(4)) {
      const { name } = pick(going);
      const other = pick([name, name.toUpperCase(), `“${name}”`]);
      nameMeans.set(other, nameMeans.get(name)!);
      return { name: other, topic };
    }
    const hidden = pages.things.filter((t) => !showing.includes(t) && !toMove.includes(t.id) && !nameless.has(t.id));
    if (hidden.length > 0 && maybe(4)) {
      const { name } = pick(hidden);
      const other = pick([name, name.toUpperCase(), `“${name}”`]);
      nameMeans.set(other, nameMeans.get(name)!);
      return { name: other, topic };
    }
    // Most names come from the memory. In the others the model has a word of its own.
    const from = maybe(4) ? MEANT : [...means.get(id)!];
    return { name: nameOf([...new Set(from.length === 0 ? [pick(MEANT)] : [pick(from), pick(from)])]), topic };
  };

  /** What must be true after any step. `mayGo`: the ids it takes out of the document on purpose. */
  const check = (before: PagesDoc, mayGo: ReadonlySet<string>): void => {
    for (const t of pages.things) {
      const theirs = gave.get(t.id) ?? new Set();
      for (const id of all(t)) theirs.add(id);
      gave.set(t.id, theirs);
      gaveOpenly.set(t.id, new Set([...(gaveOpenly.get(t.id) ?? []), ...own(t), ...t.told]));
      if ([...theirs].some((id) => isAway(id, mayBeMeant))) strict.add(t.id);
    }
    const places = placed(pages);
    const has = new Set(places);
    for (const id of pages.things.flatMap((t) => [...own(t), ...t.told])) hold(!offPage.has(id), () => `${id} was for search only, and is on a page`);
    for (const id of [...pages.things.flatMap((t) => t.aside), ...pages.loose]) offPage.add(id);
    for (const id of offPage) hold(has.has(id), () => `${id} was for search only, and would be asked about again`);
    for (const t of pages.things) {
      const moved = [...(leftIt.get(t.id) ?? [])].sort().join();
      hold([...new Set(t.moved)].sort().join() === moved, () => `"${t.name}" remembers ${t.moved.join()}, not ${moved}`);
    }
    for (const entry of pages.forgotten) hold(entry.thing !== '', () => `"Forget all of" nothing: ${entry.ids.join()}`);
    for (const t of pages.things) hold((t.name === '') === nameless.has(t.id), () => `${t.id} is called "${t.name}"`);
    const isLive = liveNow();
    const rows = pageRows(stored());
    hold(has.size === places.length, () => `an id has two places: ${places.filter((id, i) => places.indexOf(id) !== i).join()}`);
    for (const id of waiting) if (!has.has(id)) waiting.delete(id);
    hold([...pages.typed].sort().join() === [...waiting].sort().join(), () => `typed are ${pages.typed.join()}, and ${[...waiting].join()} wait for a check`);
    for (const id of pages.undone) hold(!has.has(id), () => `${id} was taken back, and has a place`);
    for (const id of [...places, ...pages.typed, ...pages.undone, ...pages.forgotten.flatMap((one) => one.ids)]) {
      hold(!erased.has(id), () => `${id} was erased, and is back`);
    }
    for (const id of placed(before)) {
      // Nothing goes by itself: it waits for its Undo, or keeps the name honest.
      hold(has.has(id) || mayGo.has(id), () => `${id} has lost its place`);
    }
    for (const t of pages.things) {
      for (const { text, ids } of t.sentences) {
        hold(writtenFrom.get(text) === [...ids].sort().join(), () => `"${text}" stands on ${ids.join()}, and was written from ${writtenFrom.get(text)}`);
      }
      const agentSaidIt = (id: string): boolean => store.get(id)!.about === 'assistant' && store.get(id)!.provenance !== 'human';
      hold(t.told.every(agentSaidIt) && !own(t).some(agentSaidIt), () => `"${t.name}" mixes up what the agent told: ${t.told.join()}`);
      looks(t, isLive, rows);
    }
    work(isLive, rows);
  };

  /** What shows of a thing, by the rules. */
  const looks = (t: PageThing, isLive: ReadonlySet<string>, rows: PageRows): void => {
    const page = shown(t, rows);
    if (page === undefined) {
      if (nameless.has(t.id)) return;
      // A word it can't find costs a name, but only once somebody took something away. On no page, only what lost something goes.
      hold(!all(t).some((id) => isLive.has(id)) || (own(t).some((id) => isLive.has(id)) ? strict : poorer).has(t.id), () => `"${t.name}" does not show`);
      return;
    }
    hold(!nameless.has(t.id), () => `${t.id} has no name, and shows`);
    if (page.sentences.length > 0) {
      const given = givenAway(t, isLive);
      hold(given.length === 0, () => `"${t.name}" shows, and only ${given.map(({ what, by }) => `${by.join()} said ${what}`).join(', ')}`);
    }
    const onPage = [...page.sentences.flatMap((s) => s.ids), ...page.more];
    const expected = own(t).filter((id) => isLive.has(id));
    hold([...onPage].sort().join() === [...expected].sort().join(), () => `"${t.name}" shows ${onPage.join()}, and has ${expected.join()}`);
    hold([...page.told].sort().join() === t.told.filter((id) => isLive.has(id)).sort().join(), () => `"${t.name}" told ${page.told.join()}`);
    const whole = t.sentences.filter((s) => s.ids.every((id) => isLive.has(id)));
    hold(
      page.sentences.map((s) => s.text).join() ===
        (whole.length > 0 ? whole.slice(0, 4).map((s) => s.text) : page.sentences.map(() => undefined)).join() &&
        page.sentences.length === Math.min(4, whole.length || expected.length),
      () => `"${t.name}" says ${JSON.stringify(page.sentences)}`,
    );
    const ages = (whole.length > 0 ? page.more : onPage).map((id) => Date.parse(store.get(id)!.when));
    hold(ages.every((age, i) => i === 0 || age <= ages[i - 1]!), () => `"${t.name}" isn't newest first`);
  };

  /** What there is to do, by the rules. */
  const work = (isLive: ReadonlySet<string>, rows: PageRows): void => {
    const found = workIn(pages, rows);
    const anyLive = (ids: readonly string[]): boolean => ids.some((id) => isLive.has(id));
    // On no page, what lost something for good has to go when nothing that waits there says what its name says.
    // It may go when one does, in other words.
    const hasToGo = (t: PageThing): boolean => {
      if (!poorer.has(t.id)) return false;
      const isUnsaid = [...nameMeans.get(t.name)!].some((what) => !vouches(t, what, vouching(t, isLive)));
      return isUnsaid || found.toPart.includes(t.id);
    };
    // Besides these, exactly what doesn't show although something of its own is live.
    const toPart = pages.things.filter((t) =>
      nameless.has(t.id) ? anyLive([...own(t), ...t.told]) : anyLive(own(t)) ? shown(t, rows) === undefined : hasToGo(t),
    );
    tally.wholeWaits += pages.forgotten.filter(({ thing }) => pages.things.some((t) => t.name === thing && poorer.has(t.id) && !toPart.includes(t))).length;
    const others = pages.things.filter((t) => !toPart.includes(t));
    const filed = new Set([...others.flatMap(all), ...toPart.flatMap((t) => t.aside), ...pages.loose]);
    // Not while somebody waits for the check of a line in it.
    const canMove = (t: PageThing): boolean => anyLive(own(t)) && !all(t).some((id) => isLive.has(id) && pages.typed.includes(id));
    const expected = {
      fresh: [...isLive].filter((id) => !filed.has(id)).sort(),
      aside: pages.things.filter((t) => nameless.has(t.id)).flatMap((t) => t.aside).filter((id) => isLive.has(id)).sort(),
      typed: pages.typed.filter((id) => isLive.has(id)).sort(),
      toPart: toPart.map((t) => t.id).sort(),
      toMove: others
        .filter((t) => {
          const { sure, maybe: may } = isOld(t, isLive);
          return canMove(t) && (sure || (may && found.toMove.includes(t.id)));
        })
        .map((t) => t.id)
        .sort(),
      toWrite: others
        .filter((t) => {
          const broken = t.sentences.filter((s) => !s.ids.every((id) => isLive.has(id))).flatMap((s) => s.ids);
          // One that a person typed waits for its check.
          return anyLive([...t.unseen, ...broken].filter((id) => !pages.typed.includes(id)));
        })
        .map((t) => t.id)
        .sort(),
    };
    const got = Object.fromEntries(Object.entries(found).map(([what, ids]) => [what, [...ids].sort()]));
    hold(JSON.stringify(got) === JSON.stringify(expected), () => `to do: ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
  };

  /** The things that had a sentence after the last step. */
  let showed = new Set<string>();
  /** One step of the document, checked. */
  const step = (what: string, next: PagesDoc, mayGo: Iterable<string> = []): void => {
    steps.push(what);
    const before = pages;
    const copy = JSON.stringify(before);
    pages = next;
    const isLive = liveNow();
    for (const t of pages.things) {
      const given = !showed.has(t.id) || !own(t).some((id) => isLive.has(id)) ? [] : givenAway(t, isLive);
      if (given.length === 0) continue;
      if (given.every(({ by }) => by.every((id) => !takenAway.has(id)))) tally.hiddenByReplaced += 1;
      if (given.every(({ by }) => by.every((id) => !isAway(id, () => false)))) tally.hiddenByCopy += 1;
      if (given.every(({ by }) => by.every((id) => leftIt.get(t.id)?.has(id) === true))) tally.hiddenByMoved += 1;
      if (given.some(({ what }) => t.aside.some((id) => isLive.has(id) && means.get(id)!.has(what)))) tally.hiddenThoughAside += 1;
      if (given.every(({ by }) => by.every((id) => privateNow.has(id)))) tally.hiddenByPrivate += 1;
    }
    hold(JSON.stringify(before) === copy, () => 'the old document was changed');
    check(before, new Set(mayGo));
    const rows = pageRows(stored());
    showed = new Set(pages.things.filter((t) => (shown(t, rows)?.sentences.length ?? 0) > 0).map((t) => t.id));
  };

  const begin = (kind: Out['kind']): void => {
    const rows = pageRows(stored());
    out.push({ kind, since: now, rows });
    steps.push(`a ${kind} begins`);
  };
  /** What a parted thing may give up: all but what the rows call forgotten, and what is for search only. Answers the ids that went. */
  const parting = (t: PageThing, now: PageThing | undefined, rows: PageRows, erasedNow: readonly string[] = []): string[] => {
    const isKept = (id: string): boolean => t.aside.includes(id) || (rows.all.has(id) && isForgotten(rows.all.get(id)!));
    const stays = all(t).filter((id) => !erasedNow.includes(id) && isKept(id));
    const kept = now === undefined ? [] : all(now);
    hold([...kept].sort().join() === [...stays].sort().join(), () => `"${t.name}" is parted, and keeps ${kept.join()}, not ${stays.join()}`);
    hold(now === undefined || kept.length > 0, () => `"${t.name}" is parted, and stays without a memory`);
    tally.parted += 1;
    tally.keptPlace += kept.length;
    const goes = all(t).filter((id) => !stays.includes(id));
    if (now === undefined) nameless.delete(t.id);
    else nameless.add(t.id);
    // What is for search only there may belong with any of them.
    if (now === undefined) leftIt.delete(t.id);
    else leftIt.set(t.id, new Set([...(leftIt.get(t.id) ?? []), ...goes.filter((id) => !erasedNow.includes(id))]));
    return goes;
  };
  const partWhatTells = (rows: PageRows): void => {
    const { toPart } = workIn(pages, rows);
    if (toPart.length === 0) return;
    const next = partThings(pages, toPart, rows);
    const goes = pages.things.filter((t) => toPart.includes(t.id)).flatMap((t) => parting(t, next.things.find((one) => one.id === t.id), rows));
    step(`part ${toPart.length} things, and ${goes.join() || 'nothing'} goes`, next, goes);
  };
  /**
   * All that is live, but nothing a person typed that waits for its check, nor what shows in one sentence with it.
   * No history here has a checked one in such a sentence. `pages-doc.test.ts` does.
   */
  const mayWrite = (t: PageThing, rows: PageRows): string[] => {
    const ids = toWriteFrom(pages, t, rows);
    const waits = pages.typed.filter((id) => rows.live.has(id));
    const kept = t.sentences.filter((s) => s.ids.every((id) => rows.live.has(id)) && s.ids.some((id) => waits.includes(id))).flatMap((s) => s.ids);
    if (own(t).some((id) => waits.includes(id))) tally.leftOutUnchecked += 1;
    const expected = own(t).filter((id) => rows.live.has(id) && !waits.includes(id) && !kept.includes(id));
    hold([...ids].sort().join() === expected.sort().join(), () => `${ids.join()} may be written, and not ${expected.join()}`);
    return ids;
  };
  const ask = (job: Out): void => {
    if (job.kind === 'file') {
      partWhatTells(job.rows);
      job.asked = toFile(job.rows);
    } else if (job.kind === 'check') {
      job.asked = { ids: workIn(pages, job.rows).typed };
    } else {
      const can = pages.things.filter((t) => own(t).some((id) => job.rows.live.has(id)));
      const { toWrite } = workIn(pages, job.rows);
      const due = can.filter((t) => toWrite.includes(t.id));
      const t = due.length > 0 && !maybe(4) ? pick(due) : can.length > 0 ? pick(can) : undefined;
      job.asked = t === undefined ? { ids: [] } : { ids: mayWrite(t, job.rows), thing: t.id };
    }
    steps.push(`the ${job.kind} asks about ${job.asked.ids.join() || 'nothing'}`);
  };
  /** What is new, and what is live in a thing that is to be moved. */
  const toFile = (rows: PageRows, fresh = workIn(pages, rows).fresh): { ids: string[]; toMove: string[] } => {
    const { toMove } = workIn(pages, rows);
    // Nobody is sent away twice.
    const inUse = pages.things.filter((t) => toMove.includes(t.id)).flatMap((t) => [...own(t), ...t.told].filter((id) => leftIt.get(t.id)?.has(id) !== true));
    return { ids: [...fresh, ...inUse.filter((id) => rows.live.has(id))], toMove };
  };
  const file = ({ ids, toMove = [] }: NonNullable<Out['asked']>, rows: PageRows, quiet: boolean): void => {
    const homes = new Map<string, Home>();
    let last: Home = 'search';
    // The day's calls were over before these had one.
    const moving = pages.things.filter((t) => toMove.includes(t.id)).map((t) => all(t).filter((id) => ids.includes(id)));
    const noHome = quiet ? [] : [...some(ids, 12), ...moving.flatMap((its) => (its.length > 1 && !maybe(3) ? [pick(its)] : []))];
    for (const id of ids) {
      if (noHome.includes(id)) continue;
      // A model names a group of them at once.
      if (typeof last !== 'object' || !('name' in last) || maybe(2)) last = homeOf(id, quiet, toMove);
      homes.set(id, last);
    }
    const isLive = liveNow();
    const namers = new Map<string, string[]>();
    for (const [id, home] of homes) {
      if (typeof home !== 'object' || !('name' in home)) continue;
      if (bare(home.name) === '') {
        tally.noName += 1;
        continue;
      }
      namers.set(bare(home.name), [...(namers.get(bare(home.name)) ?? []), id]);
      const same = pages.things.find((t) => bare(t.name) === bare(home.name));
      if (same !== undefined && !all(same).some((one) => isLive.has(one))) tally.joinedHidden += 1;
    }
    const apart = movedOut(pages, toMove, (id) => homes.has(id), rows);
    const next = fileNew(apart, homes, rows);
    const goes: string[] = [];
    tally.keptOffPage += apart.things.flatMap((t) => (t.name === '' ? t.aside : [])).filter((id) => {
      const home = homes.get(id);
      return home !== undefined && home !== 'search' && !('aside' in home);
    }).length;
    for (const t of pages.things.filter(({ id }) => toMove.includes(id))) {
      const left = apart.things.find((one) => one.id === t.id);
      // Without a name: another pass has parted it meanwhile.
      const rest = left?.name === t.name ? all(t).filter((id) => rows.live.has(id) && !homes.has(id) && !t.aside.includes(id)) : [];
      if (left !== undefined && (left.name !== '' || t.name === '') && all(left).length === all(t).length) {
        tally.stayedAfterAll += 1;
        hold(JSON.stringify(left) === JSON.stringify(t), () => `"${t.name}" stays, and is not what it was`);
        continue;
      }
      const inUse = [...own(t), ...t.told].filter((id) => rows.live.has(id));
      const its = rest.length > 0 ? inUse.filter((id) => homes.has(id)) : parting(t, left, rows);
      // The page never lacks one that it had.
      hold(inUse.every((id) => placed(next).includes(id)), () => `"${t.name}" is moved, and one of ${inUse.join()} has no place`);
      goes.push(...its);
      if (rest.length > 0) {
        const stays = all(t).filter((id) => !its.includes(id));
        hold(left !== undefined && [...all(left)].sort().join() === stays.sort().join(), () => `"${t.name}" keeps ${left && all(left).join()}, not ${stays.join()}`);
        leftIt.set(t.id, new Set([...(leftIt.get(t.id) ?? []), ...its]));
        tally.movedInPart += 1;
        continue;
      }
      tally.moved += 1;
      tally.movedAlong += inUse.length;
    }
    for (const t of next.things) {
      const by = namers.get(bare(t.name)) ?? [];
      const old = apart.things.find((one) => one.id === t.id);
      if (old !== undefined) {
        const gone = all(old).filter((id) => !all(t).includes(id) && !(nameless.has(t.id) && old.aside.includes(id)));
        const came = all(t).filter((id) => !all(old).includes(id));
        const { sure, maybe: may } = t.name === '' ? { sure: false, maybe: false } : isOld(old, liveNow());
        const wasOld = t.name !== '' && isOutdated(apart, old, rows);
        hold(!quiet || wasOld || !sure, () => `"${t.name}" was out of date, and nobody saw it`);
        // Somebody came under that name, and not because it was sent to this thing.
        if (!wasOld || !by.some((id) => came.includes(id))) {
          hold(gone.length === 0, () => `"${t.name}" lost ${gone.join()}, and nobody gave it that name again`);
          const back = came.filter((id) => leftIt.get(t.id)?.has(id) === true);
          if (back.length > 0) tally.cameBack += 1;
          // While its name is out of date they have had their try.
          const tried = back.filter((id) => t.moved.includes(id));
          hold(tried.length === 0 || wasOld, () => `${tried.join()} came back to "${t.name}", and can't leave it again`);
          for (const id of back) if (!tried.includes(id)) leftIt.get(t.id)!.delete(id);
          continue;
        }
        hold(!quiet || may, () => `"${t.name}" was found again, and wasn't out of date`);
        hold(t.moved.length === 0, () => `"${t.name}" was found again, and is still the old one`);
        // An Undo finds there what it replaced, until somebody has checked it.
        const isTyped = all(old).some((id) => pages.typed.includes(id) && (rows.live.has(id) || !rows.all.has(id)));
        if (isTyped) tally.namedBeforeCheck += 1;
        const replaced = [...own(old), ...old.told].filter((id) => {
          const closer = rows.all.get(id)?.closedBy;
          return !isTyped && closer !== undefined && !pages.undone.includes(closer);
        });
        hold([...gone].sort().join() === replaced.sort().join(), () => `"${t.name}" is a new one, and ${gone.join()} left it, not ${replaced.join()}`);
        goes.push(...gone);
        for (const before of [leftIt, strict, poorer]) before.delete(t.id);
        tally.namedAgain += 1;
      }
      hold(by.length > 0, () => `a thing is called "${t.name}", and nothing was filed under that name`);
      for (const given of [gave, gaveOpenly]) given.set(t.id, new Set(by));
      // One that was there already, typed meanwhile, wasn't let in under that name either.
      if (by.every((id) => all(t).includes(id) && !(old !== undefined && all(old).includes(id)))) continue;
      strict.add(t.id);
      poorer.add(t.id);
      tally.namedByOneThatNeverCame += 1;
    }
    step(`file ${JSON.stringify([...homes])}, and move ${toMove.join() || 'nothing'}`, next, goes);
    // It stops here now and then, or can't name whom something is about.
    const { aside } = workIn(pages, rows);
    putAside(quiet ? aside : some(aside), rows, quiet);
  };
  /** For search only before, and after it. The thing it is about can be gone by then, or parted. */
  const putAside = (ids: readonly string[], rows: PageRows, quiet: boolean): void => {
    if (ids.length === 0) return;
    const about = [...pages.things.filter((t) => !quiet || !nameless.has(t.id)).map((t) => t.id), ...(quiet ? [] : ['gone'])];
    const homes = ids.map((id): [string, Home] => [id, about.length > 0 && maybe(2) ? { thing: pick(about), aside: true } : 'search']);
    const next = fileNew(pages, new Map(homes), rows);
    for (const [id, home] of homes) {
      const t = typeof home === 'object' && 'thing' in home ? next.things.find((one) => one.id === home.thing) : undefined;
      const waits = next.things.some((one) => one.name === '' && one.aside.includes(id));
      hold(home === 'search' ? next.loose.includes(id) : t === undefined || t.name === '' ? waits : t.aside.includes(id), () => `${id} should be ${JSON.stringify(home)}`);
      if (!waits) tally.putAside += 1;
      // Back where it once left.
      if (t !== undefined && !t.moved.includes(id)) leftIt.get(t.id)?.delete(id);
    }
    for (const t of pages.things) if (!next.things.some((one) => one.id === t.id)) nameless.delete(t.id);
    step(`put aside ${JSON.stringify(homes)}`, next);
  };
  const end = ({ kind, rows, asked }: Out): void => {
    const ids = asked!.ids;
    if (kind === 'file') {
      file(asked!, rows, false);
    } else if (kind === 'check') {
      // With a line that says the same and was checked before: the model can change its mind.
      const before = pages.things.filter((t) => own(t).some((id) => ids.includes(id))).flatMap(own).filter((id) => !ids.includes(id) && !pages.typed.includes(id));
      const same = before.length > 0 && maybe(4) ? [pick(before)] : [];
      const offPage = [...some(ids, 3), ...same];
      const together = pages.things
        .flatMap((t) => t.sentences)
        .filter((s) => s.ids.some((id) => offPage.includes(id)))
        .flatMap((s) => s.ids.filter((id) => pages.typed.includes(id)));
      checked([...ids, ...same], offPage);
      const aside = pages.things.flatMap((t) => t.aside);
      hold(together.every((id) => aside.includes(id)), () => `${together.join()} were saved with the same words, and not all are aside`);
    } else if (asked!.thing !== undefined) {
      write(asked!.thing, ids, rows);
    }
  };
  const checked = (ids: readonly string[], offPage: readonly string[]): void => {
    const next = checkedTyped(pages, ids, new Set(offPage));
    const wasAside = new Set(pages.things.flatMap((t) => t.aside));
    for (const id of next.things.flatMap((t) => t.aside)) {
      if (wasAside.has(id) || waiting.has(id)) continue;
      privateNow.add(id);
      tally.privateAfterAll += 1;
      for (const t of pages.things) if (hadIn(t).includes(id)) for (const which of [strict, poorer]) which.add(t.id);
    }
    for (const id of ids) waiting.delete(id);
    for (const id of next.things.flatMap((t) => t.aside)) waiting.delete(id);
    step(`check ${ids.join()}, off the page ${offPage.join()}`, next);
  };
  const write = (thingId: string, ids: readonly string[], rows: PageRows): void => {
    const answer = answerOn(ids);
    const old = pages.things.find((t) => t.id === thingId);
    step(`write ${ids.join()}: ${JSON.stringify(answer)}`, written(pages, thingId, ids, answer, rows));
    if (old === undefined) return;
    const now = pages.things.find((t) => t.id === thingId)!;
    // Typed meanwhile, or waiting for its Undo: it is still there, and in front.
    const waits = old.sentences.filter((s) => !s.ids.some((id) => ids.includes(id) || store.get(id)!.closedBy !== undefined));
    const older = now.sentences.filter((s) => old.sentences.some((one) => one.text === s.text)).map((s) => s.text);
    hold(waits.every((s) => older.includes(s.text)), () => `one of ${waits.map((s) => s.text).join()} is gone`);
    hold(older.join() === now.sentences.slice(0, older.length).map((s) => s.text).join(), () => 'an older sentence is behind a new one');
    // Nothing leaves by a write, and what is for search only stays that.
    hold([...all(now)].sort().join() === [...all(old)].sort().join() && now.aside.join() === old.aside.join(), () => `the write moved ${all(old).join()}`);
    // The sentences of what the pass knows was replaced don't pile up.
    const over = now.sentences.flatMap((s) => s.ids).filter((id) => !ids.includes(id) && rows.all.get(id)?.closedBy !== undefined && !pages.undone.includes(rows.all.get(id)!.closedBy!));
    hold(over.length === 0, () => `${over.join()} was replaced, and still has a sentence`);
  };

  /** A person says it better, or a chat learns something newer, which tells the document nothing. */
  const replace = (olds: readonly string[], byPerson: boolean, whileSaving?: () => void): void => {
    const saved = Array.from({ length: byPerson ? 1 + below(2) : 1 }, () => add(byPerson ? { provenance: 'human' } : {}));
    for (const id of olds) {
      const by = pick(saved);
      close(id, { closedBy: by });
      replacedBy.set(id, by);
    }
    fixes.push({ saved });
    if (!byPerson) return step(`learn ${saved.join()} instead of ${olds.join()}`, pages);
    whileSaving?.();
    const { text } = sentence(saved);
    const had = new Set(placed(pages));
    const next = corrected(pages, olds, saved, text);
    for (const id of next.things.flatMap(own)) if (saved.includes(id) && !had.has(id)) waiting.add(id);
    step(`correct ${olds.join()} to ${saved.join()}`, next);
  };
  const undoFix = (saved: readonly string[]): void => {
    // One that was replaced or forgotten since isn't taken back.
    const back = saved.filter((id) => store.has(id) && store.get(id)!.until === undefined);
    const instead = new Map(back.map((id) => [id, stored().filter((one) => one.closedBy === id).map((one) => one.id)]));
    const olds = [...instead.values()].flat();
    if (back.length === 0) return;
    for (const id of olds) reopen(id);
    for (const id of back) {
      close(id);
      tally[waiting.has(id) ? 'undoneBeforeCheck' : 'undoneAfterCheck'] += 1;
      // Before the check it is as if it had never been there: the thing had its name already. So it is for one that was
      // for search only from the start. One that was on a page before has cost its things the name by then.
      if (waiting.has(id) || (offPage.has(id) && !privateNow.has(id))) for (const ids of gave.values()) ids.delete(id);
      else {
        takenAway.add(id);
        if (!offPage.has(id)) for (const t of pages.things) {
          if (!hadIn(t).includes(id)) continue;
          poorer.add(t.id);
          // What is back can go to another thing now.
          for (const old of instead.get(id)!) if (!all(t).includes(old)) leftIt.set(t.id, (leftIt.get(t.id) ?? new Set()).add(old));
        }
      }
      for (const ids of leftIt.values()) ids.delete(id);
      offPage.delete(id);
      waiting.delete(id);
    }
    const busy = beingWritten();
    if (back.some((id) => busy.has(id))) tally.undoneMeanwhile += 1;
    step(`undo ${back.join()}: ${olds.join()} back`, takenBack(pages, back, instead), back);
  };
  const unforget = (ids: readonly string[]): void => {
    // The app never offers to bring back what a person took back themselves. If somebody does, no pass is out.
    if (ids.length === 0 || (out.length > 0 && ids.some((id) => pages.undone.includes(id)))) return;
    for (const id of ids) reopen(id);
    const without = pages.things.filter((t) => nameless.has(t.id)).flatMap(all);
    tally.backWithoutName += ids.filter((id) => without.includes(id)).length;
    step(`un-forget ${ids.join()}`, unforgot(pages, ids));
  };

  /** The memories of the things that are being written just now. */
  const beingWritten = (): Set<string> =>
    new Set(out.flatMap(({ kind, asked }) => (kind === 'write' ? pages.things.filter((t) => t.id === asked?.thing).flatMap(all) : [])));
  /** One of these, and often one that a write is about, or that has left a thing which kept its name. */
  const aim = (ids: readonly string[]): string => {
    const busy = beingWritten();
    const near = ids.filter((id) => busy.has(id));
    const left = ids.filter((id) => [...leftIt.values()].some((its) => its.has(id)));
    if (left.length > 0 && maybe(2)) return pick(left);
    return near.length > 0 && !maybe(3) ? pick(near) : pick(ids);
  };

  const change = (): void => {
    now += 1;
    const isLive = liveNow();
    const inUse = stored().filter((one) => one.until === undefined).map((one) => one.id);
    const forgotten = stored().filter(isForgotten).map((one) => one.id);
    const what = pick([
      'add', 'add', 'add', 'learn', 'learn again', 'forget', 'forget', 'un-forget', 'un-forget', 'never right', 'correct', 'correct', 'correct',
      'undo', 'undo', 'forget a thing', 'un-forget a thing', 'un-forget a thing', 'erase',
      'begin', 'begin', 'begin', 'begin', 'go on', 'go on', 'go on', 'go on', 'go on', 'go on',
    ] as const);
    if (what === 'add') {
      const id = add();
      step(`add ${id}, ${store.get(id)!.about}: ${store.get(id)!.value}`, pages);
    } else if (what === 'learn' && inUse.length > 0) {
      replace([aim(inUse)], false);
    } else if (what === 'learn again') {
      const replaced = stored().filter((one) => one.closedBy !== undefined).map((one) => one.id);
      if (replaced.length === 0) return;
      const old = aim(replaced);
      step(`learn ${old} again, as ${learnAgain(old)}`, pages);
    } else if (what === 'forget' && inUse.length > 0) {
      const twice = inUse.filter((one) => again.has(one));
      const id = twice.length > 0 && maybe(2) ? pick(twice) : aim(inUse);
      if (beingWritten().has(id)) tally.forgottenMeanwhile += 1;
      close(id);
      takenAway.add(id);
      step(`forget ${id}`, pages);
    } else if (what === 'un-forget' && forgotten.length > 0) {
      const offered = forgotten.filter((id) => !pages.undone.includes(id));
      unforget([offered.length > 0 && !maybe(5) ? aim(offered) : pick(forgotten)]);
    } else if (what === 'never right' && inUse.length > 0) {
      const id = aim(inUse);
      close(id, { neverTrue: true });
      takenAway.add(id);
      step(`${id} was never right`, pages);
    } else if (what === 'correct' && isLive.size > 0) {
      const busy = beingWritten();
      const one = aim([...isLive]);
      const its = pages.things.flatMap((t) => t.sentences).find((s) => s.ids.includes(one))?.ids;
      const olds = its?.every((id) => isLive.has(id)) === true && !maybe(3) ? its : [one, ...some([...isLive], 15)];
      if (olds.some((id) => busy.has(id))) tally.correctedMeanwhile += 1;
      const rows = pageRows(stored());
      const before = pages.things.map((t) => shown(t, rows));
      if (out.length < 3 && maybe(6)) {
        // A pass reads the document before the correction is in it, and the memories after.
        return replace([...new Set(olds)], true, () => {
          begin('file');
          ask(out.at(-1)!);
        });
      }
      replace([...new Set(olds)], true);
      if (!maybe(3)) return;
      const { saved } = fixes.pop()!;
      // One that a pass had filed already isn't waiting: then the thing may have to go.
      const unchecked = saved.every((id) => waiting.has(id));
      undoFix(saved);
      // Nor when it was corrected back to what an older one says: the store keeps what was taken back like a Forget.
      const older = saved.some((id) => stored().some((one) => one.closedBy !== undefined && saysTheSame(one, store.get(id)!)));
      const after = pages.things.map((t, i) => shown(t, pageRows(stored())) ?? (unchecked && !older ? undefined : before[i]));
      hold(JSON.stringify(after) === JSON.stringify(before), () => `an Undo right after moved something: ${JSON.stringify(before)}, now ${JSON.stringify(after)}`);
    } else if (what === 'undo' && fixes.length > 0) {
      // Often one that a model is finding a home for just now.
      const asked = out.flatMap((job) => (job.kind === 'file' ? (job.asked?.ids ?? []) : []));
      const near = fixes.findIndex(({ saved }) => saved.some((id) => asked.includes(id)));
      undoFix(fixes.splice(near >= 0 ? near : maybe(2) ? -1 : below(fixes.length), 1)[0]!.saved);
    } else if (what === 'forget a thing') {
      // Also one that a pass has parted since the person opened the page.
      const showing = pages.things.filter((t) => all(t).some((id) => isLive.has(id)));
      if (showing.length === 0) return;
      const t = pick(showing);
      const ids = all(t).filter((id) => isLive.has(id));
      for (const id of ids) {
        close(id);
        takenAway.add(id);
      }
      const at = new Date(T0 + now * 60_000).toISOString();
      gaveWhole.set(at, new Set(gave.get(t.id)));
      step(`forget all of "${t.name}": ${ids.join()}`, forgotThing(pages, t.id, ids, at));
    } else if (what === 'un-forget a thing' && pages.forgotten.length > 0) {
      unforget(pick(pages.forgotten).ids.filter((id) => forgotten.includes(id)));
    } else if (what === 'erase') {
      const since = Math.min(now, ...out.map((job) => job.since));
      const old = stored().filter((one) => one.until !== undefined && Date.parse(one.until) < T0 + since * 60_000);
      // Often what a heading still stands or falls with.
      const theirs = pages.things.filter((t) => own(t).some((id) => isLive.has(id)) && !showed.has(t.id)).flatMap(all);
      const near = old.filter((one) => theirs.includes(one.id));
      const ids = (near.length > 0 && maybe(2) ? near : some(old, 4)).map((one) => one.id);
      if (ids.length === 0) return;
      tally.erased += ids.length;
      const rows = pageRows(stored().filter((one) => !ids.includes(one.id)));
      const next = without(pages, new Set(ids), rows);
      const goes = [...ids];
      const nameGoes = new Set<string>();
      for (const t of pages.things) {
        const now = next.things.find((one) => one.id === t.id);
        const left = all(t).filter((id) => !ids.includes(id));
        const shows = [...own(t), ...t.told].filter((id) => !ids.includes(id) && rows.live.has(id));
        if (left.length === 0) hold(now === undefined, () => `"${t.name}" stays at the erase of ${ids.join()}`);
        else if (now === undefined || (now.name === '' && (!nameless.has(t.id) || shows.length > 0))) {
          goes.push(...parting(t, now, rows, ids));
          nameGoes.add(t.name);
        }
        else hold(all(now).length === left.length, () => `"${t.name}" has lost more than ${ids.join()}`);
        const gone = leftIt.get(t.id);
        if (gone !== undefined && ids.some((id) => gone.has(id))) poorer.add(t.id);
        for (const id of ids) gone?.delete(id);
        if (left.length === all(t).length) continue;
        poorer.add(t.id);
        const alone = givenAway(t, isLive).some(({ by }) => by.some((id) => ids.includes(id) && all(t).includes(id)));
        if (alone && left.length > 0) tally[own(t).some((id) => isLive.has(id)) ? 'erasedUnparted' : 'erasedHidden'] += 1;
      }
      const whole = pages.forgotten.filter((entry) => !entry.ids.some((id) => ids.includes(id)) && !nameGoes.has(entry.thing));
      for (const id of ids) {
        erased.add(id);
        takenAway.add(id);
        offPage.delete(id);
        store.delete(id);
      }
      step(`erase ${ids.join()}`, next, goes);
      // All in the same go, so that nobody has to visit for a word to leave the document.
      hold(workIn(pages, pageRows(stored())).toPart.length === 0, () => 'after an erase there is still something to part');
      hold(JSON.stringify(pages.forgotten) === JSON.stringify(whole), () => `"Forget all of" has ${JSON.stringify(pages.forgotten)}, not ${JSON.stringify(whole)}`);
      for (const { at, thing, ids: theirs } of pages.forgotten) {
        // It is looked at below, and the entry goes with it.
        if (pages.things.some((t) => t.name === thing)) continue;
        for (const what of nameMeans.get(thing)!) {
          const by = [...gaveWhole.get(at)!].filter((id) => erased.has(id) && means.get(id)!.has(what));
          hold(by.length === 0 || theirs.some((id) => means.get(id)!.has(what)), () => `"Forget all of ${thing}" is still stored, and only ${by.join()} said ${what}, now erased`);
        }
      }
      for (const t of pages.things) {
        // An erase can make an older value live again.
        const kept = outlives(t, liveNow());
        hold(kept.length === 0, () => `"${t.name}" is still stored, and only ${kept.map(({ what, by }) => `${by.join()} said ${what}`).join(', ')}, now erased`);
      }
    } else if (what === 'begin' && out.length < 3) {
      const { fresh, typed, toMove } = workIn(pages, pageRows(stored()));
      begin(fresh.length + toMove.length > 0 && maybe(2) ? 'file' : typed.length > 0 && maybe(3) ? 'check' : 'write');
    } else if (what === 'go on' && out.length > 0) {
      const job = pick(out);
      if (job.asked === undefined) return ask(job);
      out.splice(out.indexOf(job), 1);
      end(job);
    }
  };

  const quietPass = (): void => {
    const rows = pageRows(stored());
    partWhatTells(rows);
    // Read once, as a pass does. A check can take away what a name stands on, and that thing is for the next pass.
    const { fresh, typed } = workIn(pages, rows);
    if (typed.length > 0) checked(typed, some(typed, 3));
    const asked = toFile(rows, fresh);
    file(asked, rows, true);
    for (const id of workIn(pages, rows).toWrite) {
      write(id, mayWrite(pages.things.find((t) => t.id === id)!, rows), rows);
    }
  };

  /** One memory gave the thing the first half of its name, another one the second. The first was corrected, and not all had a new home. */
  const moveHalf = (): void => {
    const first = pick(MEANT.filter((what) => !ABOUT.includes(what)));
    const second = pick(MEANT.filter((what) => !ABOUT.includes(what) && what !== first));
    const ids = [[first], [second], [], []].map((says) => add({}, says));
    const name = nameOf([first, second]);
    step(`file ${ids.join()} under "${name}"`, fileNew(pages, new Map(ids.map((id): [string, Home] => [id, { name, topic: 'projects' }])), pageRows(stored())));
    now += 1;
    replace([ids[0]!], true);
    checked(pages.typed, []);
    file(toFile(pageRows(stored())), pageRows(stored()), false);
  };

  try {
    if (fromHalf) moveHalf();
    else for (let i = 0; i < 12; i += 1) add();
    if (!fromHalf) quietPass();
    for (let i = 0; i < changes; i += 1) {
      change();
      tally.sentences += pages.things.flatMap((t) => t.sentences).length;
    }
    for (const job of out.splice(0)) {
      if (job.asked === undefined) ask(job);
      end(job);
    }
    // Three in a row have nothing to part. Before that, a new name can meet a hidden thing that has it, which is
    // then parted in the next pass. But never one that such a pass made: that would cost money on every visit, for good.
    const old = new Set(pages.things.map((t) => t.id));
    const fromQuiet = new Set<string>();
    for (let calm = 0, partings = 0; calm < 3; ) {
      steps.push('a pass that nobody disturbs');
      const before = tally.parted;
      quietPass();
      calm = tally.parted === before ? calm + 1 : 0;
      partings += calm === 0 ? 1 : 0;
      tally.partingsInARow = Math.max(tally.partingsInARow, partings);
      const now = pages.things.filter((t) => t.name !== '').map((t) => t.id);
      hold([...fromQuiet].every((id) => now.includes(id)), () => 'a quiet pass parted what another one had made');
      for (const id of now) if (!old.has(id)) fromQuiet.add(id);
    }
    // What has had its try isn't asked about again, or this would never end.
    const { toMove, ...others } = workIn(pages, pageRows(stored()));
    hold(JSON.stringify({ ...others, toMove: [] }) === JSON.stringify({ ...others, ...NOTHING }), () => 'there is still work to do');
    const isLive = liveNow();
    for (const t of pages.things.filter(({ id }) => toMove.includes(id))) {
      const its = [...own(t), ...t.told].filter((id) => isLive.has(id));
      hold(its.every((id) => leftIt.get(t.id)?.has(id) === true), () => `"${t.name}" is out of date, and nobody asks any more`);
    }
    const has = new Set(placed(pages));
    for (const id of liveNow()) hold(has.has(id), () => `${id} has no place`);
  } catch (err) {
    const history = steps.map((one, i) => `${i + 1}. ${one}`).join('\n');
    throw new Error(`${err instanceof Error ? err.message : String(err)}\nseed ${seed}, after\n${history}\n`, { cause: err });
  }
  tally.changes += changes;
}

const HISTORIES = 200;
const CHANGES = 100;
const HALF_MOVED = 300;

describe('whatever happens in between', () => {
  it('nothing is lost, doubled or left undone', () => {
    for (let seed = 1; seed <= HISTORIES; seed += 1) live(seed, CHANGES);
    expect(tally.sentences / tally.changes).toBeGreaterThan(4);
    for (let seed = 1; seed <= HALF_MOVED; seed += 1) live(seed, 12, true);
    expect(tally.forgottenMeanwhile).toBeGreaterThan(100);
    expect(tally.correctedMeanwhile).toBeGreaterThan(100);
    expect(tally.undoneMeanwhile).toBeGreaterThan(70);
    expect(tally.erased).toBeGreaterThan(500);
    expect(tally.parted).toBeGreaterThan(100);
    expect(tally.joinedHidden).toBeGreaterThan(30);
    expect(tally.hiddenByReplaced).toBeGreaterThan(20);
    expect(tally.hiddenByCopy).toBeGreaterThan(5);
    expect(tally.hiddenThoughAside).toBeGreaterThan(10);
    expect(tally.erasedUnparted).toBeGreaterThan(25);
    expect(tally.erasedHidden).toBeGreaterThan(25);
    expect(tally.keptPlace).toBeGreaterThan(100);
    expect(tally.putAside).toBeGreaterThan(50);
    expect(tally.keptOffPage).toBeGreaterThan(0);
    expect(tally.backWithoutName).toBeGreaterThan(30);
    expect(tally.wholeWaits).toBeGreaterThan(100);
    expect(tally.noName).toBeGreaterThan(20);
    expect(tally.undoneBeforeCheck).toBeGreaterThan(500);
    expect(tally.undoneAfterCheck).toBeGreaterThan(400);
    expect(tally.namedByOneThatNeverCame).toBeGreaterThan(30);
    expect(tally.leftOutUnchecked).toBeGreaterThan(50);
    expect(tally.moved).toBeGreaterThan(40);
    expect(tally.movedAlong).toBeGreaterThan(60);
    expect(tally.movedInPart).toBeGreaterThan(100);
    expect(tally.hiddenByMoved).toBeGreaterThan(5);
    expect(tally.stayedAfterAll).toBeGreaterThan(10);
    expect(tally.namedAgain).toBeGreaterThan(50);
    expect(tally.namedBeforeCheck).toBeGreaterThan(5);
    expect(tally.cameBack).toBeGreaterThan(15);
    expect(tally.privateAfterAll).toBeGreaterThan(10);
    expect(tally.hiddenByPrivate).toBeGreaterThan(0);
  });
});
