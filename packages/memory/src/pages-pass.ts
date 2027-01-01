import type { AgentContext, HookBus } from '@ax/core';

import type { MemoryAccess } from './access.js';
import type { ExportFact } from './export-render.js';
import { readAllRows } from './facts-scan.js';
import { AUTH_GET_USER_HOOK, memberLabels, memberName, TEAMMATE_TEXT } from './member-names.js';
import {
  changePagesDoc,
  pagesFor,
  pageRows,
  newestFirst,
  placesIn,
  readPagesDoc,
  shown,
  toMoveFrom,
  unforgot,
  without,
  type Home,
  type PageRows,
  type PagesDoc,
  type PageThing,
} from './pages-doc.js';
import { allIn, isOutdated, ownIn, wasTakenFrom } from './pages-names.js';
import { askEach, MOST_CALLS, type Prompt, type Reader } from './pages-prompts.js';
import { pagesAudience } from './pages-topics.js';
import { isRecord } from './snapshots.js';
import { rewriteSpeaker, SPEAKER_SUBJECT } from './subject.js';

/**
 * What every step of a pass (`pages-sort.ts`) works with: the memories from its
 * start, the document, and a way to ask, to save and to do a few things at a
 * time that stops when the pass has to.
 */

const MOST_CALLS_AT_ONCE = 4;

/** The most calls that one chunk can cost in one step: `askEach` also asks about its harmless item. */
const CHUNK_COST = MOST_CALLS + 1;

/** For all names together. A chat waits 2 seconds. Nobody waits for a pass, and without a name a new memory is left out. */
const NAMES_DEADLINE_MS = 30_000;

/** What a save throws when the document is gone, or is for another audience by now. Then the pass has nothing left to do. */
export const PAGES_GONE = new Error('The pages of this pass are gone.');

export interface PassDeps {
  /** One call. Throws what the provider throws, and `Unusable` when the answer was cut off or refused. */
  ask(prompt: Prompt): Promise<string>;
  /** What this person has left today when the pass starts, at least 1. */
  callsLeft: number;
  now(): Date;
  signal: AbortSignal;
}

export interface Pass {
  /** From its start. What came since is for the next pass. */
  rows: PageRows;
  /** To see what of those has gone since. */
  rowsNow(): Promise<PageRows>;
  who: Reader;
  /** As its last save left it. Only to read: a change gets the document as it is by then. */
  doc: PagesDoc;
  more: boolean;
  filed: number;
  /** Ids of things, each with the notes that its writer read. */
  written: Map<string, readonly ExportFact[]>;
  /** One call, unless the pass is over. */
  ask(prompt: Prompt): Promise<string>;
  /** Throws `PAGES_GONE` when there is no document to change. */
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
export async function startPass(bus: HookBus, ctx: AgentContext, access: MemoryAccess, deps: PassDeps): Promise<Pass | undefined> {
  const audience = pagesAudience(access);
  let failure: { error: unknown } | undefined;
  /** Without the calls of chunks that are out. */
  let callsDone = 0;

  const save = async (change: (doc: PagesDoc | undefined) => PagesDoc | undefined): Promise<PagesDoc | undefined> => {
    const saved: { doc?: PagesDoc | undefined } = {};
    await changePagesDoc(bus, ctx, ctx.agentId, (now) => {
      // Here too, or a pass could bring back the document of an agent that was just deleted.
      deps.signal.throwIfAborted();
      saved.doc = change(now);
      return saved.doc;
    });
    return saved.doc;
  };

  // The document first. The other way round, a correction saved between the two would look erased.
  const before = await readPagesDoc(bus, ctx, ctx.agentId, audience);
  const rowsNow = async (): Promise<PageRows> => pageRows(await readAllRows(bus, ctx, access));
  const rows = await rowsNow();
  const erased = new Set(before === undefined ? [] : idsIn(before).filter((id) => !rows.all.has(id)));
  // Taken back once, and in use again without a word to the document: its save failed, or an older version did it. It
  // would be new in every pass, and never get a place.
  const back = before?.undone.filter((id) => rows.live.has(id)) ?? [];
  // Also when nothing was erased: a name that doesn't stand goes. And before any call: what is
  // forgotten after these rows were read would leave its thing, and lose its words with it.
  const doc = await save((now) => {
    const isGone = before !== undefined && now?.audience !== audience;
    return isGone ? undefined : without(unforgot(pagesFor(audience, now), back), erased, rows);
  });
  if (doc === undefined) return undefined;

  const person = await personName(bus, ctx, access);
  const labels = await liveLabels(bus, ctx, access, rows, { deadlineMs: NAMES_DEADLINE_MS });

  const pass: Pass = {
    rows,
    rowsNow,
    who: {
      audience,
      today: deps.now(),
      labels,
      ...(person === undefined ? {} : { person }),
      ...(audience === 'own' ? { self: rewriteSpeaker(SPEAKER_SUBJECT, access.userId) } : {}),
    },
    doc,
    more: false,
    filed: 0,
    written: new Map(),
    ask: async (prompt) => {
      deps.signal.throwIfAborted();
      // Not that error itself: `askEach` would take an `Unusable` for a refused note.
      if (failure !== undefined) throw new Error('This pass has stopped.');
      return deps.ask(prompt);
    },
    save: async (change) => {
      const saved = await save((now) => (now?.audience === audience ? change(now) : undefined));
      if (saved === undefined) throw PAGES_GONE;
      pass.doc = saved;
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

/** What the prompts call each person that the live memories are about. */
export function liveLabels(
  bus: HookBus,
  ctx: AgentContext,
  access: MemoryAccess,
  rows: PageRows,
  opts?: { deadlineMs: number },
): Promise<ReadonlyMap<string, string>> {
  const subjects = [...rows.live].map((id) => rows.all.get(id)!.about);
  return memberLabels(bus, ctx, access, subjects, undefined, opts);
}

/** The new ones that a pass takes. Without their names two colleagues are one "a teammate", and would share a thing for good. */
export function withNames(fresh: readonly string[], rows: PageRows, labels: ReadonlyMap<string, string>): string[] {
  return fresh.filter((id) => labels.get(rows.all.get(id)!.about) !== TEAMMATE_TEXT);
}

/**
 * Of the things in `toMove` (`workIn`), those with something that a pass can
 * move. The others are no work: their memories have no other place to go to, or
 * have been there and are back.
 */
export function movable(
  doc: PagesDoc,
  toMove: readonly string[],
  rows: PageRows,
  labels: ReadonlyMap<string, string>,
): PageThing[] {
  return doc.things.filter((thing) => toMove.includes(thing.id) && withNames(toMoveFrom(thing, rows), rows, labels).length > 0);
}

/**
 * The things a note can go to: all that show, under a name that isn't out of date. One with nothing of its own live is
 * on no page and only waits. When something was taken away from it, its name can
 * hold a forgotten word, and a model must not read that. What went there would
 * also be sorted twice, because then its name no longer stands.
 */
export function thingsOnOffer({ doc, rows }: Pick<Pass, 'doc' | 'rows'>): PageThing[] {
  return doc.things.filter(
    (thing) =>
      shown(thing, rows) !== undefined &&
      (ownIn(thing).some((id) => rows.live.has(id)) || !wasTakenFrom(thing, rows)) &&
      !isOutdated(doc, thing, rows),
  );
}

/**
 * What a pass does with each memory for search only whose thing was parted (`aside`
 * in `workIn`). The others from there have a thing by now, or what replaced them has
 * (`moved`). A model can't know that: it sees names, and the memory may say the old one.
 *
 * `withOthers`: they are all in one thing, so it goes there too, and nobody is asked.
 * `toAsk`: they are in several, or in none. Each with where it goes when the model
 * doesn't know: to the thing that has most of them, and of two with as many to the one
 * that has the newest. About none only when none of them has a thing.
 *
 * One in neither waits, and that is no work: no thing of the others can be offered now,
 * and one of them has a thing or no place yet. Or the model would have to be asked, and
 * nobody can name whom it is about.
 */
export function toPutAside(
  doc: PagesDoc,
  rows: PageRows,
  labels: ReadonlyMap<string, string>,
): { withOthers: Map<string, Home>; toAsk: Map<string, Home> } {
  const withOthers = new Map<string, Home>();
  const toAsk = new Map<string, Home>();
  const things = doc.things.filter(({ name }) => name !== '');
  // Without those that wait themselves.
  const placed = new Set(placesIn({ ...doc, things }));
  const onOffer = thingsOnOffer({ doc, rows });
  // Taken back since these rows were read: what is in use again instead isn't in them.
  const isOld = doc.undone.some((id) => rows.live.has(id));
  for (const { name, aside, moved } of doc.things) {
    const waiting = name === '' ? aside.filter((id) => rows.live.has(id)) : [];
    if (waiting.length === 0) continue;
    // Not one that waits here too, because it took the place of one that had left: they would wait for each other for good.
    const others = newestFirst([...new Set(moved.flatMap((id) => inUseFor(id, rows) ?? []))].filter((id) => !aside.includes(id)), rows);
    const theirs = things
      .map((thing) => ({ thing, here: others.filter((id) => allIn(thing).includes(id)) }))
      .filter(({ here }) => here.length > 0);
    theirs.sort((a, b) => b.here.length - a.here.length || others.indexOf(a.here[0]!) - others.indexOf(b.here[0]!));
    const best = theirs.find(({ thing }) => onOffer.includes(thing))?.thing;
    if (best === undefined && (theirs.length > 0 || isOld || others.some((id) => !placed.has(id)))) continue;
    const home: Home = best === undefined ? 'search' : { thing: best.id, aside: true };
    if (theirs.length === 1) for (const id of waiting) withOthers.set(id, home);
    else for (const id of withNames(waiting, rows, labels)) toAsk.set(id, home);
  }
  return { withOthers, toAsk };
}

/** What is in use now instead of this one, or itself. */
function inUseFor(id: string, rows: PageRows): string | undefined {
  const passed = new Set<string>();
  let now: string | undefined = id;
  while (now !== undefined && !rows.live.has(now) && !passed.has(now)) {
    passed.add(now);
    now = rows.all.get(now)?.closedBy;
  }
  return now !== undefined && rows.live.has(now) ? now : undefined;
}

function idsIn(doc: PagesDoc): string[] {
  return [...placesIn(doc), ...doc.things.flatMap(({ moved }) => moved), ...doc.undone, ...doc.forgotten.flatMap(({ ids }) => ids)];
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
