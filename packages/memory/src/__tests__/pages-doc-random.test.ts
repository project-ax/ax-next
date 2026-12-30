import { describe, expect, it } from 'vitest';

import type { ExportFact } from '../export-render.js';
import {
  checkedTyped,
  corrected,
  emptyPages,
  fileNew,
  forgotThing,
  pageRows,
  partThings,
  shown,
  takenBack,
  unforgot,
  without,
  workIn,
  written,
  type Home,
  type PageRows,
  type PagesDoc,
  type PageThing,
  type Written,
} from '../pages-doc.js';
import type { TopicId } from '../pages-topics.js';
import { isForgotten, isRetracted, rementionedSlotRows } from '../profile.js';
import { randomBelow } from './forgotten-pairs.js';

const T0 = Date.parse('2026-12-01T09:00:00.000Z');
const NOTHING = { fresh: [], typed: [], toPart: [], toWrite: [] };

/**
 * Random histories. A person and a chat change memories while filings, writes
 * and checks are out, which use the rows from when they began. What has to hold
 * is written down here from the rules, without asking the code: only what a
 * step does to the document is the code's.
 */

/** The last two begin alike, and are two numbers. */
const NUMBERS = ['2027', 'q3', '4829117', '4829118'];
const SAID = ['harrow', 'fellside', 'takeover', 'renewal', 'audit', 'merger', 'pilot', 'layoffs', 'quillbrook', ...NUMBERS];
/** Every word a name here can have. None is in another, and no two without a digit share their first five letters. */
const TELLING = [...SAID, 'priya', 'assistant', 'nothing', 'much'];
const NO_SPACES = '収購計画';

/** Something a pass has out. `asked` is what it asked about, once it did. */
interface Out {
  kind: 'file' | 'write' | 'check';
  since: number;
  rows: PageRows;
  asked?: { ids: string[]; thing?: string };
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
};

function live(seed: number, changes: number): void {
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
  const names = (word: string, ids: readonly string[]): boolean =>
    ids.some((id) => {
      const { about, relation, value } = store.get(id)!;
      return `${about} ${relation} ${value}`.includes(word);
    });
  const takenAway = (id: string): boolean => isForgotten(store.get(id)!) || isRetracted(store.get(id)!);
  /** Whether the heading says something that only a memory someone took away does. */
  const tells = (t: PageThing, isLive: ReadonlySet<string>): boolean => {
    const gone = all(t).filter(takenAway);
    if (t.name === NO_SPACES) return gone.length > 0;
    const left = all(t).filter((id) => isLive.has(id));
    return TELLING.some((word) => t.name.toLowerCase().includes(word) && names(word, gone) && !names(word, left));
  };

  const add = (more: Partial<ExportFact> = {}): string => {
    const id = `m${(made += 1)}`;
    const inSlot = maybe(4);
    const about = inSlot ? 'priya' : pick(['harrow', 'fellside', 'priya', 'assistant']);
    const value = inSlot ? pick(['audit', 'pilot', 'merger']) : some(SAID, 4).join(' ') || 'nothing much';
    store.set(id, {
      id,
      about,
      relation: inSlot ? 'lives_in' : 'note',
      value,
      ...(inSlot ? { slot: 'lives_in' } : {}),
      when: new Date(T0 + now * 60_000).toISOString(),
      recordedAt: new Date(T0 + now * 60_000).toISOString(),
      provenance: pick(['extracted', 'agent', 'human']),
      ...more,
    });
    return id;
  };
  const close = (id: string, how: Partial<ExportFact> = {}): void =>
    void store.set(id, { ...store.get(id)!, until: new Date(T0 + now * 60_000).toISOString(), ...how });
  const reopen = (id: string): void => {
    const { until: _until, closedBy: _closedBy, neverTrue: _neverTrue, ...rest } = store.get(id)!;
    store.set(id, rest);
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
  /** In a quiet pass a name comes from the memory itself, as the model's do. */
  const homeOf = (id: string, quiet: boolean): Home => {
    const isLive = liveNow();
    const showing = pages.things.filter((t) => all(t).some((one) => isLive.has(one)) && !tells(t, isLive));
    const at = quiet ? showing : pages.things;
    if (at.length > 0 && maybe(2)) return maybe(4) ? { thing: pick(at).id, aside: true } : { thing: pick(at).id };
    if (maybe(6)) return 'search';
    if (maybe(6)) return { name: NO_SPACES, topic: 'projects' };
    const { about, value } = store.get(id)!;
    const words = quiet || maybe(2) ? [about, ...value.split(' ')] : SAID;
    const name = [...new Set([pick(words), pick(words)])].join(' ');
    return { name: pick([name, name.toUpperCase(), `“${name}”`]), topic: pick<TopicId>(['projects', 'customers', 'you']) };
  };

  /** What must be true after any step. `mayGo`: the ids it takes out of the document on purpose. */
  const check = (before: PagesDoc, mayGo: ReadonlySet<string>): void => {
    const places = placed(pages);
    const has = new Set(places);
    const isLive = liveNow();
    hold(has.size === places.length, () => `an id has two places: ${places.filter((id, i) => places.indexOf(id) !== i).join()}`);
    for (const id of pages.typed) hold(has.has(id), () => `${id} is typed, and has no place`);
    for (const id of pages.undone) hold(!has.has(id), () => `${id} was taken back, and has a place`);
    for (const id of [...places, ...pages.typed, ...pages.undone, ...pages.forgotten.flatMap((one) => one.ids)]) {
      hold(!erased.has(id), () => `${id} was erased, and is back`);
    }
    for (const id of placed(before)) {
      // Only what was replaced goes by itself: a forgotten one waits for its Undo, and a wrong one keeps the name honest.
      hold(has.has(id) || mayGo.has(id) || store.get(id)?.closedBy !== undefined, () => `${id} has lost its place`);
    }
    for (const t of pages.things) {
      for (const { text, ids } of t.sentences) {
        hold(writtenFrom.get(text) === [...ids].sort().join(), () => `"${text}" stands on ${ids.join()}, and was written from ${writtenFrom.get(text)}`);
      }
      const agentSaidIt = (id: string): boolean => store.get(id)!.about === 'assistant' && store.get(id)!.provenance !== 'human';
      hold(t.told.every(agentSaidIt) && !own(t).some(agentSaidIt), () => `"${t.name}" mixes up what the agent told: ${t.told.join()}`);
      looks(t, isLive);
    }
    work(isLive);
  };

  /** What shows of a thing, by the rules. */
  const looks = (t: PageThing, isLive: ReadonlySet<string>): void => {
    const page = shown(t, pageRows(stored()));
    const theirs = all(t).filter((id) => isLive.has(id));
    const hides = theirs.length === 0 || tells(t, isLive);
    hold((page === undefined) === hides, () => `"${t.name}" ${hides ? 'shows' : 'does not show'}`);
    if (page === undefined) return;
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
  const work = (isLive: ReadonlySet<string>): void => {
    const found = workIn(pages, pageRows(stored()));
    const anyLive = (ids: readonly string[]): boolean => ids.some((id) => isLive.has(id));
    const toPart = pages.things.filter((t) => anyLive(all(t)) && tells(t, isLive));
    const others = pages.things.filter((t) => !toPart.includes(t));
    const filed = new Set([...others.flatMap(all), ...pages.loose]);
    const expected = {
      fresh: [...isLive].filter((id) => !filed.has(id)).sort(),
      typed: pages.typed.filter((id) => isLive.has(id)).sort(),
      toPart: toPart.map((t) => t.id).sort(),
      toWrite: others
        .filter((t) => anyLive(t.unseen) || t.sentences.some((s) => anyLive(s.ids) && !s.ids.every((id) => isLive.has(id))))
        .map((t) => t.id)
        .sort(),
    };
    const got = Object.fromEntries(Object.entries(found).map(([what, ids]) => [what, [...ids].sort()]));
    hold(JSON.stringify(got) === JSON.stringify(expected), () => `to do: ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
  };

  /** One step of the document, checked. */
  const step = (what: string, next: PagesDoc, mayGo: Iterable<string> = []): void => {
    steps.push(what);
    const before = pages;
    const copy = JSON.stringify(before);
    pages = next;
    hold(JSON.stringify(before) === copy, () => 'the old document was changed');
    check(before, new Set(mayGo));
  };

  const begin = (kind: Out['kind']): void => {
    const rows = pageRows(stored());
    out.push({ kind, since: now, rows });
    steps.push(`a ${kind} begins`);
  };
  const partWhatTells = (rows: PageRows): void => {
    const { toPart } = workIn(pages, rows);
    if (toPart.length === 0) return;
    tally.parted += toPart.length;
    const theirs = pages.things.filter((t) => toPart.includes(t.id)).flatMap(all);
    step(`part ${toPart.length} things: ${theirs.join()}`, partThings(pages, toPart), theirs);
  };
  const ask = (job: Out): void => {
    if (job.kind === 'file') {
      partWhatTells(job.rows);
      job.asked = { ids: workIn(pages, job.rows).fresh };
    } else if (job.kind === 'check') {
      job.asked = { ids: workIn(pages, job.rows).typed };
    } else {
      const can = pages.things.filter((t) => own(t).some((id) => job.rows.live.has(id)));
      const { toWrite } = workIn(pages, job.rows);
      const due = can.filter((t) => toWrite.includes(t.id));
      const t = due.length > 0 && !maybe(4) ? pick(due) : can.length > 0 ? pick(can) : undefined;
      job.asked = t === undefined ? { ids: [] } : { ids: own(t).filter((id) => job.rows.live.has(id)), thing: t.id };
    }
    steps.push(`the ${job.kind} asks about ${job.asked.ids.join() || 'nothing'}`);
  };
  const file = (ids: readonly string[], rows: PageRows, quiet: boolean): void => {
    const homes = new Map(ids.map((id) => [id, homeOf(id, quiet)] as const));
    const isLive = liveNow();
    for (const home of homes.values()) {
      if (typeof home === 'object' && 'name' in home) {
        const same = pages.things.find((t) => t.name.replace(/[“”]/g, '').toLowerCase() === home.name.replace(/[“”]/g, '').toLowerCase());
        if (same !== undefined && !all(same).some((id) => isLive.has(id))) tally.joinedHidden += 1;
      }
    }
    step(`file ${JSON.stringify([...homes])}`, fileNew(pages, homes, rows));
  };
  const end = ({ kind, rows, asked }: Out): void => {
    const ids = asked!.ids;
    if (kind === 'file') {
      file(ids, rows, false);
    } else if (kind === 'check') {
      const offPage = some(ids, 3);
      const together = pages.things
        .flatMap((t) => t.sentences)
        .filter((s) => s.ids.some((id) => offPage.includes(id)))
        .flatMap((s) => s.ids.filter((id) => pages.typed.includes(id)));
      step(`check ${ids.join()}, off the page ${offPage.join()}`, checkedTyped(pages, ids, new Set(offPage)));
      const aside = pages.things.flatMap((t) => t.aside);
      hold(together.every((id) => aside.includes(id)), () => `${together.join()} were saved with the same words, and not all are aside`);
    } else if (asked!.thing !== undefined) {
      write(asked!.thing, ids, rows);
    }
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
    // And what the pass knows was replaced doesn't pile up.
    const over = all(now).filter((id) => !ids.includes(id) && rows.all.get(id)?.closedBy !== undefined && !pages.undone.includes(rows.all.get(id)!.closedBy!));
    hold(over.length === 0, () => `${over.join()} was replaced, and is still there`);
  };

  /** A person says it better, or a chat learns something newer, which tells the document nothing. */
  const replace = (olds: readonly string[], byPerson: boolean): void => {
    const saved = Array.from({ length: byPerson ? 1 + below(2) : 1 }, () => add(byPerson ? { provenance: 'human' } : {}));
    for (const id of olds) close(id, { closedBy: pick(saved) });
    fixes.push({ saved });
    if (!byPerson) return step(`learn ${saved.join()} instead of ${olds.join()}`, pages);
    const { text } = sentence(saved);
    step(`correct ${olds.join()} to ${saved.join()}`, corrected(pages, olds, saved, text));
  };
  const undoFix = (saved: readonly string[]): void => {
    // One that was replaced or forgotten since isn't taken back.
    const back = saved.filter((id) => store.has(id) && store.get(id)!.until === undefined);
    const olds = stored().filter((one) => one.closedBy !== undefined && back.includes(one.closedBy)).map((one) => one.id);
    if (back.length === 0) return;
    for (const id of olds) reopen(id);
    for (const id of back) close(id);
    const busy = beingWritten();
    if (back.some((id) => busy.has(id))) tally.undoneMeanwhile += 1;
    step(`undo ${back.join()}: ${olds.join()} back`, takenBack(pages, back), back);
  };
  const unforget = (ids: readonly string[]): void => {
    // The app never offers to bring back what a person took back themselves. If somebody does, no pass is out.
    if (ids.length === 0 || (out.length > 0 && ids.some((id) => pages.undone.includes(id)))) return;
    for (const id of ids) reopen(id);
    step(`un-forget ${ids.join()}`, unforgot(pages, ids));
  };

  /** The memories of the things that are being written just now. */
  const beingWritten = (): Set<string> =>
    new Set(out.flatMap(({ kind, asked }) => (kind === 'write' ? pages.things.filter((t) => t.id === asked?.thing).flatMap(all) : [])));
  /** One of these, and often one that a write is about. */
  const aim = (ids: readonly string[]): string => {
    const busy = beingWritten();
    const near = ids.filter((id) => busy.has(id));
    return near.length > 0 && !maybe(3) ? pick(near) : pick(ids);
  };

  const change = (): void => {
    now += 1;
    const isLive = liveNow();
    const inUse = stored().filter((one) => one.until === undefined).map((one) => one.id);
    const forgotten = stored().filter(isForgotten).map((one) => one.id);
    const what = pick([
      'add', 'add', 'add', 'learn', 'forget', 'forget', 'un-forget', 'un-forget', 'never right', 'correct', 'correct', 'correct',
      'undo', 'undo', 'forget a thing', 'un-forget a thing', 'un-forget a thing', 'erase',
      'begin', 'begin', 'begin', 'begin', 'go on', 'go on', 'go on', 'go on', 'go on', 'go on',
    ] as const);
    if (what === 'add') {
      const id = add();
      step(`add ${id}, ${store.get(id)!.about}: ${store.get(id)!.value}`, pages);
    } else if (what === 'learn' && inUse.length > 0) {
      replace([aim(inUse)], false);
    } else if (what === 'forget' && inUse.length > 0) {
      const id = aim(inUse);
      if (beingWritten().has(id)) tally.forgottenMeanwhile += 1;
      close(id);
      step(`forget ${id}`, pages);
    } else if (what === 'un-forget' && forgotten.length > 0) {
      const offered = forgotten.filter((id) => !pages.undone.includes(id));
      unforget([offered.length > 0 && !maybe(5) ? aim(offered) : pick(forgotten)]);
    } else if (what === 'never right' && inUse.length > 0) {
      const id = aim(inUse);
      close(id, { neverTrue: true });
      step(`${id} was never right`, pages);
    } else if (what === 'correct' && isLive.size > 0) {
      const busy = beingWritten();
      const one = aim([...isLive]);
      const its = pages.things.flatMap((t) => t.sentences).find((s) => s.ids.includes(one))?.ids;
      const olds = its?.every((id) => isLive.has(id)) === true && !maybe(3) ? its : [one, ...some([...isLive], 15)];
      if (olds.some((id) => busy.has(id))) tally.correctedMeanwhile += 1;
      const rows = pageRows(stored());
      const before = pages.things.map((t) => shown(t, rows));
      replace([...new Set(olds)], true);
      if (!maybe(3)) return;
      undoFix(fixes.pop()!.saved);
      const after = pages.things.map((t) => shown(t, pageRows(stored())));
      hold(JSON.stringify(after) === JSON.stringify(before), () => `an Undo right after moved something: ${JSON.stringify(before)}, now ${JSON.stringify(after)}`);
    } else if (what === 'undo' && fixes.length > 0) {
      undoFix(fixes.splice(maybe(2) ? -1 : below(fixes.length), 1)[0]!.saved);
    } else if (what === 'forget a thing') {
      const showing = pages.things.filter((t) => all(t).some((id) => isLive.has(id)));
      if (showing.length === 0) return;
      const t = pick(showing);
      const ids = all(t).filter((id) => isLive.has(id));
      for (const id of ids) close(id);
      step(`forget all of "${t.name}": ${ids.join()}`, forgotThing(pages, t.id, ids, new Date(T0 + now * 60_000).toISOString()));
    } else if (what === 'un-forget a thing' && pages.forgotten.length > 0) {
      unforget(pick(pages.forgotten).ids.filter((id) => forgotten.includes(id)));
    } else if (what === 'erase') {
      const since = Math.min(now, ...out.map((job) => job.since));
      const old = stored().filter((one) => one.until !== undefined && Date.parse(one.until) < T0 + since * 60_000);
      const ids = some(old, 4).map((one) => one.id);
      if (ids.length === 0) return;
      tally.erased += ids.length;
      const rows = pageRows(stored());
      const next = without(pages, new Set(ids), rows);
      // A thing whose name only they explain goes as well, and its others with it.
      const kept = new Set(next.things.map((t) => t.id));
      const parted = pages.things.filter((t) => !kept.has(t.id));
      for (const t of pages.things) {
        const [gone, stay] = [all(t).filter((id) => ids.includes(id)), all(t).filter((id) => !ids.includes(id))];
        const onlyTheyExplain =
          t.name === NO_SPACES
            ? gone.length > 0
            : TELLING.some((word) => t.name.toLowerCase().includes(word) && names(word, gone) && !names(word, stay));
        hold(kept.has(t.id) !== (stay.length === 0 || onlyTheyExplain), () => `"${t.name}" ${kept.has(t.id) ? 'stays' : 'goes'} at the erase of ${ids.join()}`);
      }
      for (const id of ids) {
        erased.add(id);
        store.delete(id);
      }
      step(`erase ${ids.join()}`, next, [...ids, ...parted.flatMap(all)]);
    } else if (what === 'begin' && out.length < 3) {
      const { fresh, typed } = workIn(pages, pageRows(stored()));
      begin(fresh.length > 0 && maybe(2) ? 'file' : typed.length > 0 && maybe(3) ? 'check' : 'write');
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
    const typed = workIn(pages, rows).typed;
    if (typed.length > 0) step(`check ${typed.join()}`, checkedTyped(pages, typed, new Set(some(typed, 3))));
    const { fresh } = workIn(pages, rows);
    if (fresh.length > 0) file(fresh, rows, true);
    for (const id of workIn(pages, rows).toWrite) {
      write(id, own(pages.things.find((t) => t.id === id)!).filter((one) => rows.live.has(one)), rows);
    }
  };

  try {
    for (let i = 0; i < 12; i += 1) add();
    quietPass();
    for (let i = 0; i < changes; i += 1) {
      change();
      tally.sentences += pages.things.flatMap((t) => t.sentences).length;
    }
    for (const job of out.splice(0)) {
      if (job.asked === undefined) ask(job);
      end(job);
    }
    for (let i = 0; i < 3; i += 1) {
      steps.push('a pass that nobody disturbs');
      quietPass();
    }
    hold(JSON.stringify(workIn(pages, pageRows(stored()))) === JSON.stringify(NOTHING), () => 'there is still work to do');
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

describe('whatever happens in between', () => {
  it('nothing is lost, doubled or left undone', () => {
    for (let seed = 1; seed <= HISTORIES; seed += 1) live(seed, CHANGES);
    expect(tally.sentences / tally.changes).toBeGreaterThan(4);
    expect(tally.forgottenMeanwhile).toBeGreaterThan(100);
    expect(tally.correctedMeanwhile).toBeGreaterThan(100);
    expect(tally.undoneMeanwhile).toBeGreaterThan(70);
    expect(tally.erased).toBeGreaterThan(500);
    expect(tally.parted).toBeGreaterThan(100);
    expect(tally.joinedHidden).toBeGreaterThan(30);
  });
});
