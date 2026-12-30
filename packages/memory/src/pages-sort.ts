import type { AgentContext, HookBus } from '@ax/core';

import type { MemoryAccess } from './access.js';
import type { ExportFact } from './export-render.js';
import { readAllRows } from './facts-scan.js';
import { AUTH_GET_USER_HOOK, memberLabels, memberName } from './member-names.js';
import {
  changePagesDoc,
  checkedTyped,
  emptyPages,
  fileNew,
  foldName,
  newestFirst,
  pageRows,
  placesIn,
  readPagesDoc,
  shown,
  without,
  workIn,
  written,
  type Home,
  type PageRows,
  type PagesDoc,
  type PageThing,
  type Written,
} from './pages-doc.js';
import { allIn, ownIn, wasTakenFrom } from './pages-names.js';
import {
  askEach,
  asidePrompt,
  checkPrompt,
  groupPrompt,
  homePrompt,
  lookPrompt,
  MOST_CALLS,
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
  type Prompt,
  type Reader,
} from './pages-prompts.js';
import type { PagesAudience } from './pages-topics.js';
import { isRecord } from './snapshots.js';

/**
 * One pass over an agent's memories: each new one is checked and gets a place,
 * and the things that changed are written again.
 *
 * It takes minutes, and people go on changing things meanwhile. So it works on
 * the rows from its start, never writes back a document it has read, and saves
 * by changes to the document as it is by then (`pages-doc.ts`).
 *
 * Nothing shows before it was checked and has a home. And a pass can stop at any
 * call: what it has saved by then is right, and the next one takes the rest.
 *
 * It logs nothing. A refused answer's message (`Unusable`) can quote a memory,
 * so it goes back to the model and nowhere else.
 */

/** The new memories of one pass. The others wait for the next. */
const MOST_NEW = 400;
const MOST_CALLS_AT_ONCE = 4;
/** What a model is shown of one thing. */
const MOST_NOTES = 60;

// What one call asks about. The spec's numbers were measured with these.
const NOTES_TO_CHECK = 38;
const NOTES_TO_FIND_A_HOME = 60;
const NOTES_TO_PUT_ASIDE = 45;
const THINGS_TO_FILE = 40;
const THINGS_TO_LOOK_AT = 12;

/** The most calls that one chunk can cost in one step: `askEach` also asks about its harmless item. */
const CHUNK_COST = MOST_CALLS + 1;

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

export interface PassDeps {
  /** One call. Throws what the provider throws, and `Unusable` when the answer was cut off or refused. */
  ask(prompt: Prompt): Promise<string>;
  /** What this person has left today when the pass starts, at least 1. */
  callsLeft: number;
  now(): Date;
  signal: AbortSignal;
}

/**
 * `more`: memories are waiting, beyond the 400 of this pass or what the day's
 * calls allow, or because nobody got to them. That ends: a pass that gets to its
 * end has given at least one of them a place, or checked one a person typed.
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
  // Once. After the check another name may no longer stand, and that thing is for the next pass.
  const { fresh, typed } = workIn(pass.doc, pass.rows);
  if (fresh.length > MOST_NEW) pass.more = true;

  const { onPage, offPage, passed } = await check(pass, fresh.slice(0, MOST_NEW), typed);
  await file(pass, await homesFor(pass, onPage));
  await putAside(pass, offPage);
  await pass.each(workIn(pass.doc, pass.rows).toWrite, (id) => writeThing(pass, id));
  await lookAgain(pass, passed);
  return { more: pass.more, filed: pass.filed, written: pass.written.size };
}

interface Pass {
  /** From its start. */
  rows: PageRows;
  who: Reader;
  /** As its last save left it. Only to read: a change gets the document as it is by then. */
  doc: PagesDoc;
  more: boolean;
  filed: number;
  /** Ids of things. */
  written: Set<string>;
  /** One call, unless the pass is over. */
  ask(prompt: Prompt): Promise<string>;
  /** Nothing happens when the document is gone, or is for another audience by now. */
  save(change: (doc: PagesDoc) => PagesDoc): Promise<void>;
  /** `askEach`, counted. What stays open is out of this pass, so that the next one finds it as it was. */
  settle<N, A>(
    items: readonly N[],
    ask: (items: readonly N[]) => Promise<[number, A][]>,
    harmless: N,
  ): Promise<{ answers: Map<N, A>; without: N[] }>;
  /** Whether the day's calls cover one more chunk, with `out` others out and `steps` to come before the save. */
  hasRoom(out: number, steps: number): boolean;
  /**
   * Runs a few at a time, each with one call out at most. True when some were
   * not taken, because `mayTake` never allowed it. After an error it takes no
   * more, lets those that are out save what they have, and throws.
   */
  each<T>(
    list: readonly T[],
    run: (one: T) => Promise<void>,
    mayTake?: (out: number, taken: number) => boolean,
  ): Promise<boolean>;
}

/** Undefined when somebody has deleted the document meanwhile. */
async function startPass(bus: HookBus, ctx: AgentContext, access: MemoryAccess, deps: PassDeps): Promise<Pass | undefined> {
  const audience: PagesAudience = access.visibility === 'team' ? 'shared' : 'own';
  let failure: { error: unknown } | undefined;
  /** Without the calls of chunks that are out. */
  let callsDone = 0;

  const save = async (change: (doc: PagesDoc | undefined) => PagesDoc | undefined): Promise<PagesDoc | undefined> => {
    const saved: { doc?: PagesDoc | undefined } = {};
    await changePagesDoc(bus, ctx, ctx.agentId, (now) => {
      // Here too, or a pass could bring back the document of an agent that was just deleted.
      deps.signal.throwIfAborted();
      saved.doc = change(now?.audience === audience ? now : undefined);
      return saved.doc;
    });
    return saved.doc;
  };

  // The document first. The other way round, a correction saved between the two would look erased.
  const before = await readPagesDoc(bus, ctx, ctx.agentId, audience);
  const rows = pageRows(await readAllRows(bus, ctx, access));
  const erased = new Set(before === undefined ? [] : idsIn(before).filter((id) => !rows.all.has(id)));
  // Also when nothing was erased: a name that doesn't stand goes. And before any call: what is
  // forgotten after these rows were read would leave its thing, and lose its words with it.
  const doc = await save((now) => {
    const known = now ?? (before === undefined ? emptyPages(audience) : undefined);
    return known && without(known, erased, rows);
  });
  if (doc === undefined) return undefined;

  const person = await personName(bus, ctx, access);
  const subjects = [...rows.live].map((id) => rows.all.get(id)!.about);
  const labels = await memberLabels(bus, ctx, access, subjects, undefined);

  const pass: Pass = {
    rows,
    who: { audience, today: deps.now(), labels, ...(person === undefined ? {} : { person }) },
    doc,
    more: false,
    filed: 0,
    written: new Set(),
    ask: async (prompt) => {
      deps.signal.throwIfAborted();
      // Not that error itself: `askEach` would take an `Unusable` for a refused note.
      if (failure !== undefined) throw new Error('This pass has stopped.');
      return deps.ask(prompt);
    },
    save: async (change) => {
      pass.doc = (await save((now) => now && change(now))) ?? pass.doc;
    },
    settle: async (items, ask, harmless) => {
      let calls = 0;
      const counted: typeof ask = (some) => {
        calls += 1;
        return ask(some);
      };
      try {
        const { answers, without, open } = await askEach(items, counted, harmless);
        if (open.length > 0) pass.more = true;
        return { answers, without };
      } finally {
        callsDone += calls;
      }
    },
    hasRoom: (out, steps) => callsDone + CHUNK_COST * (out + 1 + steps) <= deps.callsLeft,
    each: async (list, run, mayTake = () => true) => {
      const out = new Set<Promise<void>>();
      let taken = 0;
      const canTake = (): boolean =>
        failure === undefined && taken < list.length && out.size < MOST_CALLS_AT_ONCE && mayTake(out.size, taken);
      while (out.size > 0 || canTake()) {
        while (canTake()) {
          const work = run(list[taken]!)
            .catch((error: unknown) => {
              failure ??= { error };
            })
            .finally(() => out.delete(work));
          out.add(work);
          taken += 1;
        }
        await Promise.race(out);
      }
      if (failure !== undefined) throw failure.error;
      return taken < list.length;
    },
  };
  return pass;
}

function idsIn(doc: PagesDoc): string[] {
  return [...placesIn(doc), ...doc.undone, ...doc.forgotten.flatMap(({ ids }) => ids)];
}

/** The name of the person whose own agent this is, if there is one. The pages do without. */
async function personName(bus: HookBus, ctx: AgentContext, access: MemoryAccess): Promise<string | undefined> {
  if (access.visibility === 'team' || !bus.hasService(AUTH_GET_USER_HOOK)) return undefined;
  const { userId } = access;
  try {
    const user = await bus.call<{ userId: string }, unknown>(AUTH_GET_USER_HOOK, ctx, { userId });
    return isRecord(user) && user.id === userId ? memberName(user.displayName, access.agentName) : undefined;
  } catch {
    return undefined;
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

function notesOf(pass: Pass, ids: readonly string[]): ExportFact[] {
  return ids.map((id) => pass.rows.all.get(id)!);
}

async function file(pass: Pass, homes: ReadonlyMap<string, Home>): Promise<void> {
  if (homes.size === 0) return;
  await pass.save((doc) => {
    const next = fileNew(doc, homes, pass.rows);
    pass.filed += placesIn(next).length - placesIn(doc).length;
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

  /** What a person typed they put there, so only what is private goes. */
  const mayShow = ({ isTyped }: ToCheck, topics: readonly string[]): boolean =>
    !topics.some((topic) => topic === 'private' || (!isTyped && (topic === 'daily' || (topic === 'nowhere' && who.audience === 'shared'))));
  const ask = async (some: readonly ToCheck[]): Promise<[number, boolean][]> => {
    const all = some.flatMap((item) => item.notes);
    const said = readCheck(await pass.ask(checkPrompt(all, who)), who).map(([at, topic]) => ({ note: all[at], topic }));
    return some.flatMap((item, at): [number, boolean][] => {
      const isAnswered = item.notes.every((note) => said.some((one) => one.note === note));
      // All that was said, also when that is two things about one note: then nobody is sure.
      const topics = said.filter((one) => item.notes.some((note) => note === one.note)).map(({ topic }) => topic);
      return isAnswered ? [[at, mayShow(item, topics)]] : [];
    });
  };

  const answered = new Map<ExportFact, boolean>();
  const passed = new Set<string>();
  const isLeft = await pass.each(
    chunksOf(items, NOTES_TO_CHECK, (item) => item.notes.length),
    async (chunk) => {
      const { answers, without: refused } = await pass.settle(chunk, ask, { notes: [PLANT], isTyped: false });
      const checked: string[] = [];
      const off = new Set<string>();
      const homes = new Map<string, Home>();
      const replaced = thingsByReplacement(pass);
      for (const item of chunk) {
        const shows = answers.get(item);
        if (shows === undefined && !refused.includes(item)) continue;
        for (const note of item.notes) {
          if (item.isTyped) {
            checked.push(note.id);
            (shows === true ? passed : off).add(note.id);
          } else if (shows === undefined) {
            // No later call has it: it would only be refused again.
            const thing = replaced.get(note.id);
            homes.set(note.id, thing === undefined ? 'search' : { thing, aside: true });
          } else {
            answered.set(note, shows);
          }
        }
      }
      if (checked.length > 0) await pass.save((doc) => checkedTyped(doc, checked, off));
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

// Where does it belong?

/**
 * For each memory that replaced one in a thing: that thing. Not in one without a
 * name, where nothing shows, and the next pass would sort it again.
 */
function thingsByReplacement(pass: Pass): Map<string, string> {
  const things = new Map<string, string>();
  for (const thing of pass.doc.things) {
    if (thing.name === '') continue;
    for (const old of allIn(thing)) {
      const by = pass.rows.all.get(old)?.closedBy;
      if (by !== undefined) things.set(by, thing.id);
    }
  }
  return things;
}

/**
 * The things a note can go to: all that show. One with nothing of its own live is
 * on no page and only waits. When something was taken away from it, its name can
 * hold a forgotten word, and a model must not read that. What went there would
 * also be sorted twice, because then its name no longer stands.
 */
function thingsOnOffer(pass: Pass): PageThing[] {
  const { rows } = pass;
  return pass.doc.things.filter(
    (thing) => shown(thing, rows) !== undefined && (ownIn(thing).some((id) => rows.live.has(id)) || !wasTakenFrom(thing, rows)),
  );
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
  const homes = new Map<string, Home>();
  const replaced = thingsByReplacement(pass);
  const others = notes.filter(({ id }) => {
    const thing = replaced.get(id);
    if (thing !== undefined) homes.set(id, { thing });
    return thing === undefined;
  });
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

/** Notes for search only, each with the thing it is forgotten with. */
async function putAside(pass: Pass, notes: readonly ExportFact[]): Promise<void> {
  const known = new Map<string, Home>();
  const replaced = thingsByReplacement(pass);
  const others = notes.filter(({ id }) => {
    const thing = replaced.get(id);
    if (thing !== undefined) known.set(id, { thing, aside: true });
    return thing === undefined;
  });
  await file(pass, known);
  const things = thingsOnOffer(pass);
  await pass.each(chunksOf(others, NOTES_TO_PUT_ASIDE), async (chunk) => {
    const { found, none } = things.length === 0 ? { found: [], none: chunk } : await findThings(pass, asidePrompt, things, chunk);
    const homes = new Map<string, Home>(none.map((note) => [note.id, 'search']));
    for (const [note, thing] of found) homes.set(note.id, { thing, aside: true });
    await file(pass, homes);
  });
}

// What does its page say?

/**
 * Its live own memories, newest first. Without those a person typed that nobody
 * has checked yet: only some see them, and their words could get into a sentence
 * on other memories, which all see.
 */
function toWriteFrom(pass: Pass, thing: PageThing): string[] {
  const unchecked = new Set(pass.doc.typed);
  return newestFirst(ownIn(thing).filter((id) => pass.rows.live.has(id) && !unchecked.has(id)), pass.rows);
}

/**
 * `fault`: what is wrong with the sentences it has. Then there is one try, else
 * two. Without a usable answer its memories show as they are.
 */
async function writeThing(pass: Pass, id: string, fault?: string): Promise<void> {
  const thing = pass.doc.things.find((one) => one.id === id);
  const seen = thing === undefined ? [] : toWriteFrom(pass, thing);
  if (thing === undefined || seen.length === 0) return;
  const notes = notesOf(pass, seen.slice(0, MOST_NOTES)).reverse();
  const attempt = async (sentBack?: string, last?: true): Promise<Written | Unusable> => {
    try {
      return readWritten(await pass.ask(writePrompt(thing, notes, pass.who, sentBack)), notes, thing, pass.who, last);
    } catch (error) {
      if (error instanceof Unusable) return error;
      throw error;
    }
  };
  let answer = fault === undefined ? await attempt() : await attempt(fault, true);
  if (answer instanceof Unusable && fault === undefined) answer = await attempt(answer.message, true);
  const usable = answer instanceof Unusable ? undefined : answer;
  await pass.save((doc) => written(doc, id, seen, usable, pass.rows));
  pass.written.add(id);
}

/** Things with many memories, and those where a person's own sentence stands beside others: do they agree? */
async function lookAgain(pass: Pass, passed: ReadonlySet<string>): Promise<void> {
  const unchecked = new Set(pass.doc.typed);
  const toLookAt = pass.doc.things.flatMap((thing) => {
    const sentences = (shown(thing, pass.rows)?.sentences ?? []).flatMap(({ text, ids }) =>
      text === undefined || ids.some((id) => unchecked.has(id)) ? [] : [{ text, notes: notesOf(pass, ids) }],
    );
    const isDue = pass.written.has(thing.id)
      ? toWriteFrom(pass, thing).length > 4
      : sentences.length > 1 && sentences.some(({ notes }) => notes.some(({ id }) => passed.has(id)));
    return isDue && sentences.length > 0 ? [{ id: thing.id, name: thing.name, sentences }] : [];
  });
  const faults: [thing: string, fault: string][] = [];
  await pass.each(chunksOf(toLookAt, THINGS_TO_LOOK_AT), async (chunk) => {
    // One without an answer has no fault that anybody found, and nobody asks again.
    const { answers } = await askEach(chunk, async (some) => readLook(await pass.ask(lookPrompt(some, pass.who))), PLANT_PAGE);
    for (const [{ id }, fault] of answers) if (fault !== null) faults.push([id, fault]);
  });
  await pass.each(faults, ([id, fault]) => writeThing(pass, id, fault));
}
