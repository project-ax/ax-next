import type { AgentContext, HookBus } from '@ax/core';

import type { MemoryAccess } from './access.js';
import type { ExportFact } from './export-render.js';
import {
  checkedTyped,
  fileNew,
  foldName,
  movedOut,
  newestFirst,
  placesIn,
  shown,
  toMoveFrom,
  toWriteFrom,
  workIn,
  written,
  type Home,
  type PageRows,
  type PageThing,
  type Written,
} from './pages-doc.js';
import { allIn, isOutdated, nameStands, ownIn } from './pages-names.js';
import { movable, PAGES_GONE, startPass, thingsOnOffer, toPutAside, withNames, type Pass, type PassDeps } from './pages-pass.js';
import {
  askEach,
  asidePrompt,
  checkPrompt,
  groupPrompt,
  homePrompt,
  lookPrompt,
  readCheck,
  readGroups,
  readHomes,
  readLook,
  readTopics,
  readWritten,
  saysOf,
  topicPrompt,
  Unusable,
  writePrompt,
  type ListedThing,
} from './pages-prompts.js';
import { MEMORIES_IN_A_SENTENCE_MAX } from './types.js';

export type { PassDeps } from './pages-pass.js';

/**
 * One pass over an agent's memories: each new one is checked and gets a place,
 * and the things that changed are written again.
 *
 * It takes minutes, and people go on changing things meanwhile. So it works on
 * the rows from its start, never writes back a document it has read, and saves
 * by changes to the document as it is by then (`pages-doc.ts`). What has gone
 * since the start can still be in a prompt that checks or files, but in none
 * that writes.
 *
 * Nothing shows before it was checked and has a home. And a pass can stop at any
 * call: what it has saved by then is right, and the next one takes the rest.
 *
 * It logs nothing. A refused answer's message (`Unusable`) can quote a memory,
 * so it goes back to the model and nowhere else.
 */

/** The new memories of one pass. The others wait for the next. */
const MOST_NEW = 400;
/** What a model is shown of one thing, so also the most that one sentence can stand on. */
const MOST_NOTES = MEMORIES_IN_A_SENTENCE_MAX;

// What one call asks about. The spec's numbers were measured with these.
const NOTES_TO_CHECK = 38;
const NOTES_TO_FIND_A_HOME = 60;
const NOTES_TO_PUT_ASIDE = 45;
const THINGS_TO_FILE = 40;
/** Also what is written before the next look. */
const THINGS_TO_LOOK_AT = 12;

/** Any model that works has an answer about it. It is never filed or counted. */
const PLANT: ExportFact = {
  id: 'office-plant',
  about: 'office plant',
  relation: 'stands_by',
  value: 'the window',
  when: '2026-01-05T09:00:00.000Z',
  recordedAt: '2026-01-05T09:00:00.000Z',
  provenance: 'extracted',
};
const PLANT_THING = { name: 'Office plant', notes: [PLANT] };
const PLANT_PAGE = { id: '', name: 'Office plant', sentences: [{ text: 'The office plant stands by the window.', notes: [PLANT] }] };

/**
 * `more`: memories are waiting, beyond the 400 of this pass or what the day's
 * calls allow, or because nobody got to them. That ends: a pass that gets to its
 * end has given at least one of them a place, or checked one a person typed. Or
 * something went from a thing while it was written, and it is to be written again.
 * That takes a new change each time. Or the check cost a thing its name. The next
 * pass parts it before anything else, and then it has none to lose. Or a thing
 * whose name is out of date became ready to be moved during the pass. That takes
 * a change too. Or some of it is left: then a memory has left it that wasn't moved
 * out of it before, and none is moved out of the same thing twice (`toMoveFrom`).
 *
 * The counts are for the log: memories with a new place, and things written.
 */
export async function sortPages(
  bus: HookBus,
  ctx: AgentContext,
  access: MemoryAccess,
  deps: PassDeps,
): Promise<{ more: boolean; filed: number; written: number }> {
  const pass = await startPass(bus, ctx, access, deps);
  if (pass === undefined) return { more: false, filed: 0, written: 0 };
  try {
    await sortAll(pass);
  } catch (error) {
    if (error !== PAGES_GONE) throw error;
    pass.more = false;
  }
  return { more: pass.more, filed: pass.filed, written: pass.written.size };
}

async function sortAll(pass: Pass): Promise<void> {
  // Once. After the check another name may no longer stand, and that thing is for the next pass.
  const { fresh, typed } = workIn(pass.doc, pass.rows);
  const named = withNames(fresh, pass.rows, pass.who.labels);
  if (named.length > MOST_NEW) pass.more = true;

  const { onPage, offPage, passed } = await check(pass, named.slice(0, MOST_NEW), typed);
  await fileOnPages(pass, onPage);
  await putAside(pass, offPage);

  const left = { ...workIn(pass.doc, pass.rows), toMove: toBeMoved(pass).map(({ id }) => id) };
  // What was private took a word of its thing's name along. Until the next pass that is on no page, and somebody has just
  // corrected a line of it.
  if (left.toPart.length > 0 || left.toMove.length > 0) pass.more = true;
  const toWrite = new Set(left.toWrite.filter((id) => !left.toMove.includes(id)));
  const others = pass.doc.things.filter((thing) => !toWrite.has(thing.id) && ownIn(thing).some((id) => passed.has(id)));
  // A few at a time. What a pass has written when it stops, no other looks at.
  for (const things of chunksOf([...others.map(({ id }) => id), ...toWrite], THINGS_TO_LOOK_AT)) {
    await pass.each(things.filter((id) => toWrite.has(id)), (id) => writeThing(pass, id));
    await lookAgain(pass, things, passed);
  }
}

function chunksOf<T>(list: readonly T[], most: number, sizeOf: (one: T) => number = () => 1): T[][] {
  const chunks: T[][] = [];
  let size = most;
  for (const one of list) {
    if (size + sizeOf(one) > most) {
      chunks.push([]);
      size = 0;
    }
    chunks.at(-1)!.push(one);
    size += sizeOf(one);
  }
  return chunks;
}

/**
 * These get a place, and with them all that is in the things whose name is out of
 * date. After the check: what a person typed can say the name too, unless it is
 * private.
 */
async function fileOnPages(pass: Pass, onPage: readonly ExportFact[]): Promise<void> {
  const { rows } = pass;
  const things = toBeMoved(pass);
  const toMove = things.map(({ id }) => id);
  // They aren't asked about again whether they may show.
  const used = withNames(things.flatMap((thing) => toMoveFrom(thing, rows)), rows, pass.who.labels);
  const homeless = new Set([...onPage.map(({ id }) => id), ...used]);
  // Only this pass sees it like that. In the document they leave their thing when they have a new home.
  pass.doc = movedOut(pass.doc, toMove, () => true, rows);
  await file(pass, await homesFor(pass, notesOf(pass, newestFirst([...homeless], rows))), toMove);
}

/** The things whose name is out of date, and that this pass can do something about. */
function toBeMoved(pass: Pass): PageThing[] {
  return movable(pass.doc, workIn(pass.doc, pass.rows).toMove, pass.rows, pass.who.labels);
}

function notesOf(pass: Pass, ids: readonly string[]): ExportFact[] {
  return ids.map((id) => pass.rows.all.get(id)!);
}

async function file(pass: Pass, homes: ReadonlyMap<string, Home>, toMove: readonly string[] = []): Promise<void> {
  if (homes.size === 0 && toMove.length === 0) return;
  await pass.save((doc) => {
    const before = movedOut(doc, toMove, (id) => homes.has(id), pass.rows);
    const next = fileNew(before, homes, pass.rows);
    pass.filed += placesIn(next).length - placesIn(before).length;
    return next;
  });
}

// May it show?

/** Several only when a person typed them: one text, saved in place of several memories. */
interface ToCheck {
  notes: ExportFact[];
  isTyped: boolean;
}

/** `onPage` and `offPage`: new ones, newest first. `passed`: typed ones that stay where they are. */
interface Checked {
  onPage: ExportFact[];
  offPage: ExportFact[];
  passed: Set<string>;
}

async function check(pass: Pass, fresh: readonly string[], typed: readonly string[]): Promise<Checked> {
  const { rows, who } = pass;
  const notes = notesOf(pass, fresh);
  // By their words: if half of what one sentence was saved as is private, all of it is.
  const sameWords = new Map<string, ExportFact[]>();
  for (const note of notesOf(pass, newestFirst(typed, rows))) {
    sameWords.set(note.value, [...(sameWords.get(note.value) ?? []), note]);
  }
  // Typed ones first: somebody waits for them, and what is new could keep them waiting for good.
  const items: ToCheck[] = [
    ...[...sameWords.values()].map((same) => ({ notes: same, isTyped: true })),
    ...notes.map((note) => ({ notes: [note], isTyped: false })),
  ];

  /** What a person typed they put there, so only what is private goes. What the agent saved instead of something is checked like any new one. */
  const mayShow = (note: ExportFact, isTyped: boolean, topics: readonly string[]): boolean => {
    const isTheirs = isTyped && note.provenance === 'human';
    return !topics.some((topic) => topic === 'private' || (!isTheirs && (topic === 'daily' || (topic === 'nowhere' && who.audience === 'shared'))));
  };
  const ask = async (some: readonly ToCheck[]): Promise<[number, string[]][]> => {
    const all = some.flatMap((item) => item.notes);
    const said = readCheck(await pass.ask(checkPrompt(all, who)), who).map(([at, topic]) => ({ note: all[at], topic }));
    return some.flatMap((item, at): [number, string[]][] => {
      const isAnswered = item.notes.every((note) => said.some((one) => one.note === note));
      // All that was said, also when that is two things about one note: then nobody is sure.
      const topics = said.filter((one) => item.notes.some((note) => note === one.note)).map(({ topic }) => topic);
      // One "private" is enough. Asked again, the model could say no, and nobody would know of the yes.
      return isAnswered || topics.includes('private') ? [[at, topics]] : [];
    });
  };

  const answered = new Map<ExportFact, boolean>();
  const passed = new Set<string>();
  const isLeft = await pass.each(
    chunksOf(items, NOTES_TO_CHECK, (item) => item.notes.length),
    async (chunk) => {
      const { answers, without: refused } = await pass.settle(chunk, ask, { notes: [PLANT], isTyped: false });
      const checked = new Set<string>();
      const off = new Set<string>();
      for (const item of chunk) {
        const topics = answers.get(item);
        if (topics === undefined && !refused.includes(item)) continue;
        // Private words go wherever they stand in the thing. Otherwise a person's stay when only the agent's may not show.
        const isPrivate = topics === undefined || topics.includes('private');
        for (const note of item.notes) {
          const shows = topics && mayShow(note, item.isTyped, topics);
          if (!item.isTyped) {
            if (shows !== undefined) answered.set(note, shows);
          } else if (shows === true) {
            checked.add(note.id);
            passed.add(note.id);
          } else {
            for (const id of isPrivate ? sameWordsIn(pass, note) : [note.id]) {
              checked.add(id);
              off.add(id);
            }
          }
        }
      }
      if (checked.size > 0) await pass.save((doc) => checkedTyped(doc, [...checked], off));
      // No later call has a refused one: it would only be refused again.
      const { homes, others } = withReplaced(pass, refused.flatMap((item) => (item.isTyped ? [] : item.notes)), true);
      for (const { id } of others) homes.set(id, 'search');
      await file(pass, homes);
    },
    // The first goes alone: a model that isn't there, or talks nonsense, costs one chunk and not more.
    // Three steps to the save: HOME, GROUP and TOPIC.
    (out, taken) => taken === 0 || (taken > out && pass.hasRoom(out, 3)),
  );
  if (isLeft) pass.more = true;
  return {
    onPage: notes.filter((note) => answered.get(note) === true),
    offPage: notes.filter((note) => answered.get(note) === false),
    passed,
  };
}

/**
 * What a person typed, and all that people typed in the same words in its thing: also
 * one that was checked before, or that only an Undo would bring back. A model can
 * change its mind. One learned in a chat says the same by chance.
 */
function sameWordsIn(pass: Pass, note: ExportFact): string[] {
  const things = pass.doc.things.map(allIn).filter((ids) => ids.includes(note.id));
  const same = things.flat().filter((id) => {
    const row = pass.rows.all.get(id);
    return row?.value === note.value && row.provenance === 'human';
  });
  return [note.id, ...same];
}

// Where does it belong?

/**
 * The notes that replaced one in a thing go to that thing, without a call. Not to one
 * without a name, where nothing shows, and the next pass would sort it again. Nor do
 * they go back to one that they have left, unless they are for search only: nothing
 * is moved out of the same thing twice (`toMoveFrom`), so they would stay for good.
 *
 * Also to one whose name is out of date, for a pass. From there they are moved, and
 * only that says where its memories went (`moved`). "Forget all of" needs it to find
 * what is private there.
 */
function withReplaced(
  pass: Pass,
  notes: readonly ExportFact[],
  aside?: true,
): { homes: Map<string, Home>; others: ExportFact[] } {
  const things = new Map<string, string>();
  for (const thing of pass.doc.things) {
    if (thing.name === '') continue;
    for (const old of allIn(thing)) {
      const by = pass.rows.all.get(old)?.closedBy;
      if (by !== undefined && (aside !== undefined || !thing.moved.includes(by))) things.set(by, thing.id);
    }
  }
  const homes = new Map<string, Home>();
  const others = notes.filter(({ id }) => {
    const thing = things.get(id);
    if (thing !== undefined) homes.set(id, aside === undefined ? { thing } : { thing, aside });
    return thing === undefined;
  });
  return { homes, others };
}

/** With the start of what its page says: two sentences, or its two newest memories. */
function listedOf(pass: Pass, thing: PageThing): ListedThing {
  const says = (shown(thing, pass.rows)?.sentences ?? [])
    .slice(0, 2)
    .map(({ text, ids }) => text ?? saysOf(notesOf(pass, ids)[0]!, pass.who))
    .map((text) => [...text].slice(0, 120).join(''));
  return { name: thing.name, topic: thing.topic, says: says.join(' ') };
}

/**
 * Which of the things each note is about. `none`: about none of them, or refused.
 *
 * Also when there is no answer at all: each of these calls has the list of all
 * things, so one name that the model refuses looks like a broken model, in every
 * pass. What comes next has no such list. If the model is down, that fails too.
 */
async function findThings(
  pass: Pass,
  prompt: typeof homePrompt,
  things: readonly PageThing[],
  notes: readonly ExportFact[],
): Promise<{ found: Map<ExportFact, string>; none: readonly ExportFact[] }> {
  const listed = things.map((thing) => listedOf(pass, thing));
  try {
    const { answers, without: refused } = await pass.settle(
      notes,
      async (some) => readHomes(await pass.ask(prompt(listed, some, pass.who)), listed.length),
      PLANT,
    );
    const found = new Map([...answers].flatMap(([note, at]) => (at === null ? [] : [[note, things[at]!.id] as const])));
    return { found, none: [...refused, ...[...answers.keys()].filter((note) => !found.has(note))] };
  } catch (error) {
    if (!(error instanceof Unusable)) throw error;
    return { found: new Map(), none: notes };
  }
}

/** For notes that may show. One without an entry is for the next pass. */
async function homesFor(pass: Pass, notes: readonly ExportFact[]): Promise<Map<string, Home>> {
  const { homes, others } = withReplaced(pass, notes);
  const things = thingsOnOffer(pass);
  if (things.length === 0) {
    await makeThings(pass, others, homes);
    return homes;
  }
  const homeless = new Set<ExportFact>();
  const isLeft = await pass.each(
    chunksOf(others, NOTES_TO_FIND_A_HOME),
    async (chunk) => {
      const { found, none } = await findThings(pass, homePrompt, things, chunk);
      for (const [note, thing] of found) homes.set(note.id, { thing });
      for (const note of none) homeless.add(note);
    },
    // Two steps to the save: GROUP and TOPIC.
    (out, taken) => taken === 0 || pass.hasRoom(out, 2),
  );
  if (isLeft) pass.more = true;
  await makeThings(pass, others.filter((note) => homeless.has(note)), homes);
  return homes;
}

/** Things for the notes that have none. One that gets no name, or no topic, is search only. */
async function makeThings(pass: Pass, notes: readonly ExportFact[], homes: Map<string, Home>): Promise<void> {
  const { who } = pass;
  const { answers: names, without: nameless } = await pass.settle(
    notes,
    async (some) => readGroups(await pass.ask(groupPrompt(some, who))),
    PLANT,
  );
  for (const { id } of nameless) homes.set(id, 'search');

  const made = new Map<string, { name: string; notes: ExportFact[] }>();
  for (const note of notes) {
    const name = names.get(note);
    if (name === undefined) continue;
    const key = foldName(name);
    const known = pass.doc.things.find((thing) => foldName(thing.name) === key);
    if (key === '') homes.set(note.id, 'search');
    // By its name when that is out of date: then it is a new one (`fileNew`).
    else if (known !== undefined && isOutdated(pass.doc, known, pass.rows)) homes.set(note.id, { name, topic: known.topic });
    else if (known !== undefined) homes.set(note.id, { thing: known.id });
    else made.set(key, { name: made.get(key)?.name ?? name, notes: [...(made.get(key)?.notes ?? []), note] });
  }

  await pass.each(chunksOf([...made.values()], THINGS_TO_FILE), async (things) => {
    const { answers: topics, without: homeless } = await pass.settle(
      things,
      async (some) => {
        const newest = some.map((thing) => ({ ...thing, notes: thing.notes.slice(0, MOST_NOTES) }));
        return readTopics(await pass.ask(topicPrompt(newest, who)), who);
      },
      PLANT_THING,
    );
    for (const [{ name, notes: its }, topic] of topics) for (const { id } of its) homes.set(id, { name, topic });
    for (const { id } of homeless.flatMap((thing) => thing.notes)) homes.set(id, 'search');
  });
}

/** New ones first. One that waits since its thing was parted, by this pass or before it, can belong where they go. */
async function putAside(pass: Pass, fresh: readonly ExportFact[]): Promise<void> {
  await findAside(pass, fresh);
  const { withOthers, toAsk } = toPutAside(pass.doc, pass.rows, pass.who.labels);
  await file(pass, withOthers);
  await findAside(pass, notesOf(pass, [...toAsk.keys()]), toAsk);
}

/** Notes for search only, each with the thing it is forgotten with. `unknown`: where one goes when the model doesn't know, if not to about none. */
async function findAside(pass: Pass, notes: readonly ExportFact[], unknown?: ReadonlyMap<string, Home>): Promise<void> {
  const { homes: known, others } = withReplaced(pass, notes, true);
  await file(pass, known);
  const things = thingsOnOffer(pass);
  await pass.each(chunksOf(others, NOTES_TO_PUT_ASIDE), async (chunk) => {
    const { found, none } = things.length === 0 ? { found: [], none: chunk } : await findThings(pass, asidePrompt, things, chunk);
    const homes = new Map<string, Home>(none.map(({ id }) => [id, unknown?.get(id) ?? 'search']));
    for (const [note, thing] of found) homes.set(note.id, { thing, aside: true });
    await file(pass, homes);
  });
}

// What does its page say?

/** What is wrong with the sentences of a thing, and all the notes that it can have a word of. */
interface Fault {
  why: string;
  read: ExportFact[];
}

/**
 * With a `fault` there is one try, else two. Without a usable answer its memories
 * show as they are.
 *
 * A model can put a word of one note into a sentence on another, and there it
 * would stay when the one is forgotten. So it reads only what is still there,
 * and when some of that has gone by the time of the answer, nothing comes of it.
 * Nor of a second try, or a fault: what is wrong with a sentence can quote a note.
 */
async function writeThing(pass: Pass, id: string, fault?: Fault): Promise<void> {
  const thing = pass.doc.things.find((one) => one.id === id);
  if (thing === undefined) return;
  const atFirst = await pass.rowsNow();
  const seen = toWriteFrom(pass.doc, thing, pass.rows).filter((one) => atFirst.live.has(one));
  if (seen.length === 0) return;
  const notes = notesOf(pass, seen.slice(0, MOST_NOTES)).reverse();
  const read = [...notes, ...(fault?.read ?? [])];
  const isAllThere = (rows: PageRows): boolean => nameStands(thing, rows) && read.every((note) => rows.live.has(note.id));

  /** Undefined when nothing may come of it. */
  const attempt = async (sentBack?: string): Promise<Written | Unusable | undefined> => {
    let answer: Written | Unusable;
    try {
      const reply = await pass.ask(writePrompt(thing, notes, pass.who, sentBack));
      answer = readWritten(reply, notes, thing, pass.who, sentBack === undefined ? undefined : true);
    } catch (error) {
      if (!(error instanceof Unusable)) throw error;
      answer = error;
    }
    return isAllThere(await pass.rowsNow()) ? answer : undefined;
  };
  let answer = isAllThere(atFirst) ? await attempt(fault?.why) : undefined;
  if (answer instanceof Unusable && fault === undefined) answer = await attempt(answer.message);
  if (answer === undefined) {
    // It is still to be written. With a fault, the sentences from before stay.
    if (fault === undefined) pass.more = true;
    return;
  }
  const usable = answer instanceof Unusable ? undefined : answer;
  await pass.save((doc) => written(doc, id, seen, usable, pass.rows));
  pass.written.set(id, notes);
}

/** What the writer of a thing's sentences read. In an earlier pass that can have been any of its notes. */
function writtenFrom(pass: Pass, id: string): readonly ExportFact[] {
  const things = pass.doc.things.filter((thing) => thing.id === id);
  return pass.written.get(id) ?? notesOf(pass, things.flatMap((thing) => toWriteFrom(pass.doc, thing, pass.rows)));
}

/**
 * Of these things, those with many memories that were just written, and those
 * where a person's own sentence stands beside others: do they agree?
 */
async function lookAgain(pass: Pass, things: readonly string[], passed: ReadonlySet<string>): Promise<void> {
  const unchecked = new Set(pass.doc.typed);
  const rows = await pass.rowsNow();
  const toLookAt = pass.doc.things.flatMap((thing) => {
    if (!things.includes(thing.id)) return [];
    // Notes from these rows: another pass can have put one there that is newer than this one.
    const sentences = (shown(thing, rows)?.sentences ?? []).flatMap(({ text, ids }) =>
      text === undefined || ids.some((id) => unchecked.has(id)) ? [] : [{ text, notes: ids.map((id) => rows.all.get(id)!) }],
    );
    const isDue = pass.written.has(thing.id)
      ? toWriteFrom(pass.doc, thing, rows).length > 4
      : sentences.length > 1 && sentences.some(({ notes }) => notes.some(({ id }) => passed.has(id)));
    return isDue && sentences.length > 0 ? [{ id: thing.id, name: thing.name, sentences }] : [];
  });
  // One without an answer has no fault that anybody found, and nobody asks again.
  const { answers } = await askEach(toLookAt, async (some) => readLook(await pass.ask(lookPrompt(some, pass.who))), PLANT_PAGE);
  // A fault can quote each thing of the call. And a sentence can have a word of a note it isn't on, but its writer read.
  const read = toLookAt.flatMap(({ id, sentences }) => [...sentences.flatMap(({ notes }) => notes), ...writtenFrom(pass, id)]);
  const faults = [...answers].flatMap(([{ id }, why]) => (why === null ? [] : [{ id, why }]));
  await pass.each(faults, ({ id, why }) => writeThing(pass, id, { why, read }));
}
