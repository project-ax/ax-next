import { faultLogFields, PluginError, type AgentContext, type HookBus } from '@ax/core';

import { assertMayChangeMemory, mayChangeMemory, resolveMemoryAccess, type MemoryAccess } from './access.js';
import { recallAudienceScope } from './audience.js';
import { notInUse, rejectPrivilegeFields, requireNonEmptyString } from './checks.js';
import { KEEP_FORGOTTEN_DAYS } from './erase.js';
import type { ExportFact } from './export-render.js';
import { readAllRows } from './facts-scan.js';
import { isPerson, isSomeone, namesOf, peopleOf, type NamedThing } from './held-names.js';
import { hold, LIFT_FAILED_EVENT } from './holds.js';
import { STORAGE_GET_HOOK, STORAGE_SET_HOOK } from './incremental.js';
import { subjectTexts } from './member-names.js';
import {
  changePagesDoc,
  corrected,
  fixed,
  forgotThing,
  newestFirst,
  pageRows,
  pagesFor,
  placesIn,
  readPagesDoc,
  shown,
  takenBack,
  unforgot,
  workIn,
  type PageRows,
  type PagesDoc,
  type PageThing,
  type ShownThing,
} from './pages-doc.js';
import { allIn, isCalledBy, isOutdated, namedAfter, ownIn } from './pages-names.js';
import { liveLabels, movable, toPutAside, withNames } from './pages-pass.js';
import { pagesAudience, topicsFor } from './pages-topics.js';
import type { PagesWorker } from './pages-worker.js';
import { PLUGIN_NAME } from './plugin-name.js';
import { isForgotten, isRetracted } from './profile.js';
import { goneAlong, goneWith, isCopyOf, ONE_FORGET_MS } from './twins.js';
import type {
  MemoryForgetThingInput,
  MemoryForgetThingOutput,
  MemoryPagesOutput,
  PageMemory,
} from './types.js';

/**
 * An agent's Memory pages, for the person who looks at them: `memory:pages`
 * reads them, and `memory:forget-thing` forgets all of one thing on them.
 *
 * Nothing here is for the agent. A name and a sentence are a model's words
 * about many memories at once, so nobody gets them who may not read all of the
 * memory.
 */
export const MEMORY_PAGES_HOOK = 'memory:pages';
export const MEMORY_FORGET_THING_HOOK = 'memory:forget-thing';

const MOST_FORGOTTEN = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What the document has to know of a change to memory. None of these fails: the
 * change itself has worked, and what the document lacks the next pass files.
 */
export interface PagesChanges {
  /** A person said `text` instead of the memories in `old`. Somebody waits for its check. */
  corrected(ctx: AgentContext, old: readonly string[], saved: readonly string[], text: string): Promise<void>;
  /**
   * The agent saved `saved` instead of `old`. Nobody waits for it: it is sorted when any new memory would be.
   *
   * Only this says so when the old one was never right: then nothing on the two rows links them.
   */
  fixed(ctx: AgentContext, access: MemoryAccess, old: string, saved: string): Promise<void>;
  /**
   * Only what the store really took back, each with what it opened again instead. Any other is still live, and would be
   * new work in every pass.
   */
  takenBack(ctx: AgentContext, access: MemoryAccess, back: ReadonlyMap<string, readonly string[]>): Promise<void>;
  /** All that the store opened again, or a live one could be refused in every pass. */
  unforgot(ctx: AgentContext, ids: readonly string[]): Promise<void>;
  forgotThing(ctx: AgentContext, thing: string, ids: readonly string[]): Promise<void>;
}

export function createPagesChanges(bus: HookBus, worker: PagesWorker): PagesChanges {
  type Change = (doc: PagesDoc | undefined) => PagesDoc | undefined;
  /** Never rejects: the memories are changed already, and that stands. */
  const changeWith = async (ctx: AgentContext, prepare: () => Promise<Change>): Promise<void> => {
    if (![STORAGE_GET_HOOK, STORAGE_SET_HOOK].every((hook) => bus.hasService(hook))) return;
    try {
      const to = await prepare();
      // An Undo can be under way while its agent is deleted, and it makes a document where there is none.
      await changePagesDoc(bus, ctx, ctx.agentId, (doc) => (worker.isGone(ctx.agentId) ? undefined : to(doc)));
    } catch (error) {
      // Codes only: a message can quote what was to be written.
      ctx.logger.warn('memory_pages_write_failed', { agentId: ctx.agentId, ...faultLogFields(error) });
    }
  };
  const change = (ctx: AgentContext, to: Change): Promise<void> => changeWith(ctx, async () => to);
  return {
    async corrected(ctx, old, saved, text) {
      await change(ctx, (doc) => doc && corrected(doc, old, saved, text));
      worker.now(ctx);
    },
    async fixed(ctx, access, old, saved) {
      const file = (): Promise<void> =>
        changeWith(ctx, async () => {
          const rows = pageRows(await readAllRows(bus, ctx, access));
          const olds = [old, ...newestFirst([...replacedBy(new Set([old]), rows)], rows)];
          const isLinked = rows.all.get(old)?.closedBy === saved;
          // Not on pages for other readers: theirs can be without this row, and a thing with an id that has none is never moved.
          return (doc) => (doc?.audience === pagesAudience(access) ? fixed(doc, olds, saved, isLinked) : undefined);
        });
      // Asked before the first one: a pass can end while that is under way.
      const over = worker.passOver(ctx.agentId);
      await file();
      // And once more after a pass that was under way: it read the old one before this, and can still give it its first
      // place. No later pass does. Nobody waits for that, and the second time changes nothing that has a place.
      void over?.then(file);
    },
    // Also when there is no document for these readers yet, or Recently forgotten would list what nobody forgot.
    takenBack: (ctx, access, back) =>
      change(ctx, (doc) => takenBack(pagesFor(pagesAudience(access), doc), [...back.keys()], back)),
    unforgot: (ctx, ids) => change(ctx, (doc) => doc && unforgot(doc, ids)),
    forgotThing: (ctx, thing, ids) => change(ctx, (doc) => doc && forgotThing(doc, thing, ids, new Date().toISOString())),
  };
}

/**
 * Whether `row` went with the Forget of `named`: one that says the same, went
 * with it or later, and was there by then. One forgotten before, or saved after
 * it, was its own Forget.
 */
function wentWith(row: ExportFact, named: ExportFact): boolean {
  const at = Date.parse(named.until!);
  return Date.parse(row.until!) >= at && Date.parse(row.recordedAt) <= at && isCopyOf(row, named);
}

/**
 * What the Undo of `named` brings back: all that the Forget pressed on it took.
 * If `named` had been replaced, that was not itself but what says the same, and
 * its own end says nothing about when. So this goes by the others. A Forget
 * leaves none in use, so if one is, there is nothing to bring back, and what was
 * forgotten before the newest of them was saved had its own Forget. So had what
 * was forgotten a while before the rest.
 *
 * Of several Forgets like that it is the last one: nothing tells which was meant.
 *
 * With a person's own word comes what had gone along with it. That is replaced
 * again then, as it was before.
 */
export function takenWith(named: ExportFact, rows: readonly ExportFact[]): ExportFact[] {
  const isGone = isForgotten(named);
  if (!isGone && named.closedBy === undefined) return [];
  const end = (row: ExportFact): number => Date.parse(row.until!);
  const by = isGone ? end(named) : Infinity;
  const same = rows.filter((row) => isCopyOf(row, named) && Date.parse(row.recordedAt) <= by);
  if (!isGone && same.some((row) => row.until === undefined)) return [];
  const newest = Math.max(...same.map((row) => Date.parse(row.recordedAt)));
  const gone = same.filter((row) => isForgotten(row) && end(row) >= newest);
  const at = isGone ? by : Math.max(...gone.map(end));
  const taken = gone.filter((row) => end(row) > at - ONE_FORGET_MS);
  return [...new Set([...taken, ...taken.flatMap((row) => goneWith(row, rows))])];
}

/** Closes these memories and those that say the same, and each `along` that is open or that this opens again. Answers all it closed. */
export type ForgetRows = (
  ctx: AgentContext,
  access: MemoryAccess,
  ids: readonly string[],
  along?: ReadonlySet<string>,
) => Promise<string[]>;

export function registerMemoryPages(bus: HookBus, worker: PagesWorker, changes: PagesChanges, forgetRows: ForgetRows): void {
  /** The memories first. The other way round, a correction saved between the two would be off the page, and its old one too. */
  const read = async (ctx: AgentContext, access: MemoryAccess): Promise<{ rows: PageRows; doc: PagesDoc; isNew: boolean }> => {
    const rows = pageRows(await readAllRows(bus, ctx, access));
    const stored = bus.hasService(STORAGE_GET_HOOK) ? await readPagesDoc(bus, ctx, ctx.agentId) : undefined;
    const audience = pagesAudience(access);
    return { rows, doc: pagesFor(audience, stored), isNew: stored?.audience !== audience };
  };

  bus.registerService<Record<string, never>, MemoryPagesOutput>(MEMORY_PAGES_HOOK, PLUGIN_NAME, async (ctx, input) => {
    rejectPrivilegeFields(input, MEMORY_PAGES_HOOK);
    const access = await resolveMemoryAccess(bus, ctx);
    assertReadsAll(ctx, access, MEMORY_PAGES_HOOK);
    const isSorting = (): boolean => worker.state(ctx.agentId) === 'working';
    const wasSorting = isSorting();
    const { rows, doc, isNew } = await read(ctx, access);
    const canChange = mayChangeMemory(ctx, access);

    const { fresh, aside, typed, toPart, toMove, toWrite } = workIn(doc, rows);
    // One that a pass leaves out isn't still to be sorted, or the page would say so for good, and start one pass after the other.
    const labels = fresh.length + aside.length + toMove.length === 0 ? new Map<string, string>() : await liveLabels(bus, ctx, access, rows);
    const unsorted = withNames(fresh, rows, labels);
    const { withOthers, toAsk } = toPutAside(doc, rows, labels);
    const hasWork = [unsorted, [...withOthers, ...toAsk], typed, toPart, movable(doc, toMove, rows, labels), toWrite].some((work) => work.length > 0);
    if (hasWork) {
      // Without a document the last pass was for other readers, so its rest doesn't count.
      if (isNew && !wasSorting && !isSorting()) worker.now(ctx);
      else worker.visit(ctx);
    }
    // A pass can end while we wait for names. This answer is from before that, so they have to ask once more.
    const isOld = hasWork && (wasSorting || isSorting());

    const topics = topicsOf(doc, canChange ? rows : withoutUnchecked(doc, rows));
    const forgotten = canChange ? recentlyForgotten(doc, rows, Date.now()) : [];
    const named = [...rows.live, ...forgotten.flatMap(({ memory }) => memory ?? [])];
    const aboutText = await subjectTexts(bus, ctx, access, named.map((id) => rows.all.get(id)!.about));
    const memoryOf = (id: string): PageMemory => {
      const { about, relation, value, when, provenance } = rows.all.get(id)!;
      const savedBy = provenance === 'human' ? 'person' : provenance === 'agent' ? 'agent' : undefined;
      return { id, aboutText: aboutText(about), relation, value, when, ...(savedBy === undefined ? {} : { savedBy }) };
    };
    return {
      shared: doc.audience === 'shared',
      canChange,
      sorting: isOld ? 'working' : worker.state(ctx.agentId),
      total: rows.live.size,
      unsorted: unsorted.length,
      topics: topics.map(({ id, name, things, told }) => ({
        id,
        name,
        things: things.map(({ thing, sentences, more }) => ({
          id: thing.id,
          name: thing.name,
          over: thing.over,
          sentences: sentences.map(({ ids, ...text }) => ({ ...text, memories: ids.map(memoryOf) })),
          more: more.map(memoryOf),
        })),
        told: told.map(memoryOf),
      })),
      emptyTopics: topicsFor(doc.audience).flatMap(({ id, name }) => (topics.some((topic) => topic.id === id) ? [] : [{ id, name }])),
      forgotten: forgotten.map(({ memory, ...one }) => ({ ...one, ...(memory === undefined ? {} : { memory: memoryOf(memory) }) })),
    };
  });

  bus.registerService<MemoryForgetThingInput, MemoryForgetThingOutput>(MEMORY_FORGET_THING_HOOK, PLUGIN_NAME, async (ctx, input) => {
    rejectPrivilegeFields(input, MEMORY_FORGET_THING_HOOK);
    const access = await resolveMemoryAccess(bus, ctx);
    assertMayChangeMemory(ctx, access, MEMORY_FORGET_THING_HOOK);
    assertReadsAll(ctx, access, MEMORY_FORGET_THING_HOOK);
    const id = requireNonEmptyString(input?.thing, 'thing', MEMORY_FORGET_THING_HOOK);
    const { rows, doc } = await read(ctx, access);
    const thing = doc.things.find((one) => one.id === id);
    if (thing === undefined || shown(thing, rows) === undefined) {
      throw notInUse(MEMORY_FORGET_THING_HOOK, 'thing must be one that is on the page');
    }
    // As everybody sees them: for an owner who forgets themselves their key must not be "you". Under another topic
    // nobody is meant: "Chase" can be a bank.
    const labels = thing.topic === 'people' ? await liveLabels(bus, ctx, access, rows) : new Map<string, string>();
    const its = openIn([...allIn(thing), ...onlyAbout(thing, doc, rows, labels)], rows);
    const waiting = new Set([...openIn(waitingWith(thing, doc, rows), rows)].filter((one) => !its.has(one)));
    const all = (ids: Iterable<string>): ExportFact[] => [...ids].map((one) => rows.all.get(one)!);
    const named: NamedThing = {
      name: thing.name,
      gone: all(its),
      stays: all([...rows.live].filter((one) => !its.has(one))),
      // Not one with nothing in use: what was forgotten as a whole stays in the document for a while.
      headings: doc.things.flatMap((one) => (one === thing || one.name === '' || !ownIn(one).some((own) => rows.live.has(own)) ? [] : [one.name])),
    };
    // Before anything is forgotten: what can't be kept away must not look as if it was.
    // What they replaced can go along, and be what somebody brings back.
    const takeBack = await hold(bus, ctx, [...its, ...replacedBy(its, rows)], namesOf(named), peopleOf(thing.name, named.gone, labels));
    try {
      // First, and not in the entry of the thing: if it belongs to another one, its own line in Recently forgotten says that it went.
      const others = waiting.size === 0 ? [] : await forgetRows(ctx, access, [...waiting], replacedBy(waiting, rows));
      const ids = await forgetRows(ctx, access, [...its], replacedBy(its, rows));
      // Somebody else had just forgotten all of it: no Undo would take this back.
      if (ids.length === 0) await takeBack?.();
      else await changes.forgotThing(ctx, id, ids);
      return { ids: [...others, ...ids] };
    } catch (error) {
      if (takeBack === undefined) throw error;
      // Some of it can be gone all the same. Then the name stays held, and bringing one of those back lets go of it.
      try {
        const now = await readAllRows(bus, ctx, access);
        if (now.every((row) => !its.has(row.id) || row.until === undefined)) await takeBack();
      } catch (unread) {
        // Nobody can say. It stays held, and the log says so.
        ctx.logger.warn(LIFT_FAILED_EVENT, { agentId: ctx.agentId, ...faultLogFields(unread) });
      }
      throw error;
    }
  });
}

/** Leaving out rows isn't enough: the name of a thing is made from all its memories. */
function assertReadsAll(ctx: AgentContext, access: MemoryAccess, hookName: string): void {
  if (recallAudienceScope(ctx, access).audience === undefined) return;
  throw new PluginError({
    code: 'forbidden',
    plugin: PLUGIN_NAME,
    hookName,
    message: 'The pages are only for someone who may read all of this memory',
  });
}

/** The memories as someone has them who can't change any: without a correction that nobody has checked. */
function withoutUnchecked(doc: PagesDoc, rows: PageRows): PageRows {
  const unchecked = new Set(doc.typed);
  return { ...rows, live: new Set([...rows.live].filter((id) => !unchecked.has(id))) };
}

interface TopicOnPage {
  id: string;
  name: string;
  things: ({ thing: PageThing } & ShownThing)[];
  told: string[];
}

function topicsOf(doc: PagesDoc, rows: PageRows): TopicOnPage[] {
  return topicsFor(doc.audience).flatMap(({ id, name }) => {
    const here = doc.things.filter(({ topic }) => topic === id);
    const things = here
      .flatMap((thing) => {
        const says = shown(thing, rows);
        // A name never stands alone.
        return says === undefined || says.sentences.length === 0 ? [] : [{ thing, ...says }];
      })
      .sort(({ thing: a }, { thing: b }) => Number(a.over) - Number(b.over) || a.name.localeCompare(b.name, 'en'));
    if (things.length === 0) return [];
    const told = here.flatMap((thing) => thing.told).filter((one) => rows.live.has(one));
    return [{ id, name, things, told: newestFirst(told, rows) }];
  });
}

const slotKey = ({ about, slot }: ExportFact): string => JSON.stringify([about, slot]);

/**
 * What is live, about a subject that this thing is called by and no other has.
 * That is also what is still to be sorted: the next pass would put the thing
 * back on the page with it. Only what the name says counts. A thing knows
 * something about its contacts too, and what else is known about them isn't
 * its own: nobody would notice that it went. For the same reason whoever speaks
 * or the agent is never such a subject. A colleague is: see {@link isPerson}.
 */
function onlyAbout(thing: PageThing, doc: PagesDoc, rows: PageRows, labels: ReadonlyMap<string, string>): string[] {
  const subjects = (ids: readonly string[]): Set<string> => new Set(ids.flatMap((id) => rows.all.get(id)?.about ?? []));
  // Without a name a thing only keeps what was forgotten, and what is for search only until it has another thing.
  const others = doc.things.filter((one) => one !== thing && one.name !== '');
  const elsewhere = subjects(placesIn({ ...doc, things: others }));
  const isItsOwn = (about: string): boolean =>
    (isSomeone(about) ? isPerson(thing.name, about, labels) : isCalledBy(thing.name, about)) && !elsewhere.has(about);
  const its = new Set([...subjects(allIn(thing))].filter(isItsOwn));
  return [...rows.live].filter((id) => its.has(rows.all.get(id)!.about));
}

/**
 * What is for search only, and was in one thing with some of what is in this one now,
 * or with what that replaced. It waits for a pass to say where it belongs, and can
 * wait for good. Nobody would learn that it is still there. In a thing whose name is
 * out of date it waits too: that name goes once one that gave it is forgotten here.
 * And in one that is on no page: what was there can have been replaced by one that
 * is filed here, as when that replaced memories under two names.
 */
function waitingWith(thing: PageThing, doc: PagesDoc, rows: PageRows): string[] {
  const its = new Set(allIn(thing));
  const before = new Set([...its, ...replacedBy(its, rows)]);
  const isWaiting = (one: PageThing): boolean => one.name === '' || isOutdated(doc, one, rows) || !ownIn(one).some((id) => rows.live.has(id));
  return doc.things.flatMap((one) => (namedAfter(one).some((id) => before.has(id)) && isWaiting(one) ? one.aside : []));
}

/** Of these, the ones that are open. Also what another value in the same slot only hides: with that one gone, it would show. */
function openIn(ids: readonly string[], rows: PageRows): Set<string> {
  const open = [...rows.all.values()].filter((row) => row.until === undefined);
  const all = new Set(ids);
  const here = open.filter((row) => all.has(row.id));
  const slots = new Set(here.map(slotKey));
  const hidden = open.filter((row) => !rows.live.has(row.id) && slots.has(slotKey(row)));
  return new Set([...here, ...hidden].map((row) => row.id));
}

/** What these replaced, and what that had replaced: closing them can open it again. */
function replacedBy(ids: ReadonlySet<string>, rows: PageRows): Set<string> {
  const leadsThere = ({ closedBy }: ExportFact): boolean => {
    const passed = new Set<string>();
    let by = closedBy;
    while (by !== undefined && !passed.has(by)) {
      if (ids.has(by)) return true;
      passed.add(by);
      by = rows.all.get(by)?.closedBy;
    }
    return false;
  };
  return new Set([...rows.all.values()].filter(leadsThere).map((row) => row.id));
}

/** As in `MemoryPagesOutput`, with the id of the `memory`. */
type Forgotten = Omit<MemoryPagesOutput['forgotten'][number], 'memory'> & { memory?: string };

/**
 * What was forgotten in the last 30 days, newest first: things, then sentences,
 * then single memories, each memory in the first of them that has it.
 *
 * One forgotten longer ago counts as erased, though it may still be there. And
 * there are words only for what was on a page: nobody has checked the rest.
 *
 * What went along with a correction isn't there: one Forget is one line, and
 * the Undo of that line brings it back too (`takenWith`).
 */
function recentlyForgotten(doc: PagesDoc, rows: PageRows, now: number): Forgotten[] {
  const typed = new Set(doc.typed);
  const undone = new Set(doc.undone);
  const along = goneAlong([...rows.all.values()].filter(({ id }) => !undone.has(id)));
  const at = (row: ExportFact): number => Date.parse(row.until!);
  const isRecent = (row: ExportFact): boolean => at(row) > now - KEEP_FORGOTTEN_DAYS * DAY_MS;
  const isListed = (row: ExportFact): boolean =>
    isForgotten(row) && isRecent(row) && !undone.has(row.id) && !along.has(row);
  const left = new Map([...rows.all.values()].filter(isListed).map((row) => [row.id, row]));

  const list: Forgotten[] = [];
  const listed: ExportFact[] = [];
  const add = (ids: readonly string[], what: Pick<Forgotten, 'thing' | 'text' | 'memory'>): void => {
    const here = ids.flatMap((id) => left.get(id) ?? []);
    if (here.length === 0) return;
    for (const { id } of here) left.delete(id);
    listed.push(...here);
    const last = here.reduce((a, b) => (at(b) > at(a) ? b : a));
    list.push({ at: last.until!, ids: here.map(({ id }) => id), ...what });
  };

  for (const { thing, ids } of doc.forgotten) add(ids, { thing });

  /** Gone, and neither for good nor because it was never right. One that says what was forgotten elsewhere is erased with that. */
  const mayBeQuoted = (id: string): boolean => {
    const row = rows.all.get(id);
    if (row?.until === undefined || typed.has(id)) return false;
    return isForgotten(row) ? isRecent(row) : !isRetracted(row) && !rows.forgottenCopies.has(id);
  };
  for (const { text, ids } of doc.things.flatMap(({ sentences }) => sentences)) {
    if (ids.every(mayBeQuoted)) add(ids, { text });
  }

  // One by one. What the Undo of one brings back with it is no entry of its own.
  const groups: ExportFact[][] = [];
  for (const row of [...left.values()].sort((a, b) => at(a) - at(b))) {
    const group = groups.find(([first]) => wentWith(row, first!));
    if (group === undefined) groups.push([row]);
    else group.push(row);
  }
  const onPage = new Set(doc.things.flatMap((thing) => [...ownIn(thing), ...thing.told]).filter((id) => !typed.has(id)));
  // The newest first: of the same thing forgotten twice, that is the one to list.
  for (const group of groups.reverse()) {
    if (group.some((row) => listed.some((other) => isCopyOf(row, other)))) continue;
    const memory = group.find(({ id }) => onPage.has(id))?.id;
    add(group.map(({ id }) => id), memory === undefined ? {} : { memory });
  }
  return list.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, MOST_FORGOTTEN);
}
