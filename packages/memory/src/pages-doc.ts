import { randomUUID } from 'node:crypto';

import type { AgentContext, HookBus } from '@ax/core';

import type { ExportFact } from './export-render.js';
import { scanFacts } from './facts-scan.js';
import { STORAGE_GET_HOOK, STORAGE_SET_HOOK } from './incremental.js';
import { allIn, isOutdated, namedAfter, nameStands, ownIn, tellingWords, withCapital, wordsOf } from './pages-names.js';
import { topicsFor, type PagesAudience, type TopicId } from './pages-topics.js';
import { isForgotten, rementionedSlotRows } from './profile.js';
import { isString } from './recall-receipts.js';
import { isAgentSubject } from './self-report.js';
import { isRecord, STORAGE_DELETE_HOOK } from './snapshots.js';
import { replacedCopiesOfForgotten } from './twins.js';
import { inWriteOrder } from './write-order.js';

/**
 * The document behind an agent's Memory pages: which thing each memory belongs
 * to, and the sentences a model wrote from them. It holds ids, names and
 * sentences, never a memory's text.
 *
 * It only says where a memory belongs. What shows is worked out from the
 * memories on every read, so a forgotten one is off the page at once, and an
 * Undo puts it back where it was, without a change here.
 *
 * A pass sorts and writes with the rows it read at its start, and people go on
 * changing things meanwhile. So each change below takes the document as it is
 * now, and never trusts those rows about what they can't know: an id they don't
 * have was saved later. The rules were tried out on random histories, and
 * shorter ones lost memories (`.claude/memory/decisions/2026-12-29-memory-pages.md`).
 */

const VERSION = 1;

/** "At most four plain sentences" for a thing. */
const MOST_SENTENCES = 4;

interface Sentence {
  text: string;
  /** The memories it was written from. It is never on only some of them. */
  ids: string[];
}

export interface PageThing {
  /** Random. */
  id: string;
  /** Empty once it was parted, and is only there for what was forgotten or is for search only: see {@link partThings}. */
  name: string;
  topic: TopicId;
  /** Finished: folded at the end of its topic. */
  over: boolean;
  /** A memory that its name may come from has left it for good: see `nameStands`. Never false again. */
  lost: boolean;
  sentences: Sentence[];
  /** No sentence is about these: "N more". */
  left: string[];
  /** Filed, not written yet: also "N more". And what was replaced, out of sight until an Undo. */
  unseen: string[];
  /** What the agent said itself. */
  told: string[];
  /** Search only, but forgotten with the thing. */
  aside: string[];
  /**
   * These have left. While the thing has a name ({@link movedOut}), that can still
   * come from them, and one that has come back stays ({@link toMoveFrom}). When it
   * has none ({@link partThings}), they tell where what is `aside` goes: with them, or
   * with what has come instead of them.
   */
  moved: string[];
}

export interface PagesDoc {
  v: 1;
  audience: PagesAudience;
  things: PageThing[];
  /** Search only, and about none of the things. */
  loose: string[];
  /** A correction by a person or the agent, not checked yet. Each has a place too. */
  typed: string[];
  /** Saved from the dialog and taken back. */
  undone: string[];
  /** "Forget all of". */
  forgotten: { at: string; thing: string; ids: string[] }[];
}

export function emptyPages(audience: PagesAudience): PagesDoc {
  return { v: VERSION, audience, things: [], loose: [], typed: [], undone: [], forgotten: [] };
}

/**
 * The document for these readers: a new one when it was made for others. That
 * has no more of the old one than which memories were taken back, or Recently
 * forgotten would list those as forgotten.
 */
export function pagesFor(audience: PagesAudience, doc: PagesDoc | undefined): PagesDoc {
  if (doc?.audience === audience) return doc;
  return { ...emptyPages(audience), undone: [...(doc?.undone ?? [])] };
}

// Reading and writing it.

function pagesKey(agentId: string): string {
  return `memory:pages:${encodeURIComponent(agentId)}`;
}

/** Each entry as `read` copies it, or `undefined` when one can't be read. */
function listOf<T>(raw: unknown, read: (one: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = (raw as unknown[]).map(read);
  return list.every((one) => one !== undefined) ? list : undefined;
}

const idsOf = (raw: unknown): string[] | undefined => listOf(raw, (id) => (isString(id) ? id : undefined));

function toSentence(raw: unknown): Sentence | undefined {
  if (!isRecord(raw) || !isString(raw.text)) return undefined;
  const ids = idsOf(raw.ids);
  // One on no memory would show for good.
  return ids === undefined || ids.length === 0 ? undefined : { text: raw.text, ids };
}

function toThing(raw: unknown, audience: PagesAudience): PageThing | undefined {
  if (!isRecord(raw) || !isString(raw.id) || !isString(raw.name)) return undefined;
  if (typeof raw.over !== 'boolean' || typeof raw.lost !== 'boolean') return undefined;
  const topic = topicsFor(audience).find(({ id }) => id === raw.topic)?.id;
  const sentences = listOf(raw.sentences, toSentence);
  const [left, unseen, told] = [idsOf(raw.left), idsOf(raw.unseen), idsOf(raw.told)];
  const [aside, moved] = [idsOf(raw.aside), idsOf(raw.moved)];
  if (!topic || !sentences || !left || !unseen || !told || !aside || !moved) return undefined;
  return { id: raw.id, name: raw.name, topic, over: raw.over, lost: raw.lost, sentences, left, unseen, told, aside, moved };
}

function toForgotten(raw: unknown): PagesDoc['forgotten'][number] | undefined {
  if (!isRecord(raw) || !isString(raw.at) || !isString(raw.thing)) return undefined;
  const ids = idsOf(raw.ids);
  return ids === undefined ? undefined : { at: raw.at, thing: raw.thing, ids };
}

/** Field by field. Anything odd makes all of it unreadable: it can be made again. */
function toDoc(raw: unknown): PagesDoc | undefined {
  if (!isRecord(raw) || raw.v !== VERSION) return undefined;
  const { audience } = raw;
  if (audience !== 'own' && audience !== 'shared') return undefined;
  const things = listOf(raw.things, (one) => toThing(one, audience));
  const [loose, typed, undone] = [idsOf(raw.loose), idsOf(raw.typed), idsOf(raw.undone)];
  const forgotten = listOf(raw.forgotten, toForgotten);
  if (!things || !loose || !typed || !undone || !forgotten) return undefined;
  const doc: PagesDoc = { v: VERSION, audience, things, loose, typed, undone, forgotten };
  const places = placesIn(doc);
  return new Set(places).size === places.length ? doc : undefined;
}

/** Undefined when nothing is stored, and without a `doc` when what is stored can't be read. */
async function storedPages(bus: HookBus, ctx: AgentContext, agentId: string): Promise<{ doc?: PagesDoc | undefined } | undefined> {
  const out = await bus.call<{ key: string }, { value?: Uint8Array } | null | undefined>(STORAGE_GET_HOOK, ctx, {
    key: pagesKey(agentId),
  });
  const value = out?.value;
  if (value === undefined || value === null) return undefined;
  try {
    return { doc: toDoc(JSON.parse(new TextDecoder().decode(value))) };
  } catch {
    return {};
  }
}

/**
 * Undefined when there is none, it can't be read, or it was made for another
 * audience. A store that fails throws: whoever took that for "none" would save
 * an empty document over a good one.
 */
export async function readPagesDoc(
  bus: HookBus,
  ctx: AgentContext,
  agentId: string,
  audience?: PagesAudience,
): Promise<PagesDoc | undefined> {
  const doc = (await storedPages(bus, ctx, agentId))?.doc;
  return audience === undefined || doc?.audience === audience ? doc : undefined;
}

/** One change on the document as it is now. `change` answers undefined to leave it alone. */
export async function changePagesDoc(
  bus: HookBus,
  ctx: AgentContext,
  agentId: string,
  change: (doc: PagesDoc | undefined) => PagesDoc | undefined,
): Promise<void> {
  await inWriteOrder(bus, pagesKey(agentId), async () => {
    const next = change(await readPagesDoc(bus, ctx, agentId));
    if (next !== undefined) await store(bus, ctx, agentId, next);
  });
}

/** The daily erase deleted a document that nobody could read. */
const UNREADABLE_EVENT = 'memory_pages_unreadable';

// These two only in the document's turn (`inWriteOrder`).

async function store(bus: HookBus, ctx: AgentContext, agentId: string, doc: PagesDoc): Promise<void> {
  await bus.call<{ key: string; value: Uint8Array }, unknown>(STORAGE_SET_HOOK, ctx, {
    key: pagesKey(agentId),
    value: new TextEncoder().encode(JSON.stringify(doc)),
  });
}

async function remove(bus: HookBus, ctx: AgentContext, agentId: string): Promise<void> {
  await bus.call<{ key: string }, unknown>(STORAGE_DELETE_HOOK, ctx, { key: pagesKey(agentId) });
}

/**
 * These memories are about to be erased, so the document lets go of them first.
 *
 * It reads the others after the document, and no change comes in between: a
 * memory that was filed meanwhile would have no row here, and count as gone.
 *
 * One that can't be read may hold their words too, so it goes. To everyone else
 * it is none already, and the next pass makes a new one.
 */
export async function dropFromPages(
  bus: HookBus,
  ctx: AgentContext,
  agentId: string,
  ids: ReadonlySet<string>,
): Promise<void> {
  await inWriteOrder(bus, pagesKey(agentId), async () => {
    const stored = await storedPages(bus, ctx, agentId);
    if (stored === undefined) return;
    if (stored.doc === undefined) {
      await remove(bus, ctx, agentId);
      ctx.logger.warn(UNREADABLE_EVENT, { agentId, code: 'pages-unreadable' });
      return;
    }
    const rows = await scanFacts(bus, ctx, {});
    const erased = rows.filter(({ id }) => ids.has(id));
    const staying = pageRows(rows.filter(({ id }) => !ids.has(id)));
    await store(bus, ctx, agentId, withoutTheirWords(stored.doc, erased, without(stored.doc, ids, staying), staying));
  });
}

export async function deletePagesDoc(bus: HookBus, ctx: AgentContext, agentId: string): Promise<void> {
  await inWriteOrder(bus, pagesKey(agentId), () => remove(bus, ctx, agentId));
}

// The memories it is compared with.

export interface PageRows {
  all: ReadonlyMap<string, ExportFact>;
  /** What recall goes by: open, and not an old value said again. */
  live: ReadonlySet<string>;
  /** Replaced, and then somebody forgot the same thing where it was learned again. They meant these too. */
  forgottenCopies: ReadonlySet<string>;
}

export function pageRows(rows: readonly ExportFact[]): PageRows {
  const open = rows.filter((row) => row.until === undefined);
  const hidden = rementionedSlotRows(open, rows);
  return {
    all: new Map(rows.map((row) => [row.id, row])),
    live: new Set(open.filter((row) => !hidden.has(row)).map((row) => row.id)),
    forgottenCopies: new Set([...replacedCopiesOfForgotten(rows)].map((row) => row.id)),
  };
}

/** Said by the agent itself. */
export function isTold(row: ExportFact): boolean {
  return isAgentSubject(row.about) && row.provenance !== 'human';
}

/**
 * Only ids that `rows` has. What is about a day to come counts from when it was
 * noted: a launch in February that was written down before yesterday's correction
 * is the older of the two.
 */
export function newestFirst(ids: readonly string[], rows: PageRows): string[] {
  const noted = ({ when, recordedAt }: ExportFact): number => Math.min(Date.parse(when), Date.parse(recordedAt));
  const age = (a: ExportFact, b: ExportFact): number =>
    noted(b) - noted(a) || Date.parse(b.recordedAt) - Date.parse(a.recordedAt) || Date.parse(b.when) - Date.parse(a.when);
  return ids
    .map((id) => rows.all.get(id)!)
    .sort((a, b) => age(a, b) || b.id.localeCompare(a.id))
    .map((row) => row.id);
}

/** What a thing can show, all of it in use: not what is for search only. */
export function usedIn(thing: PageThing, rows: PageRows): string[] {
  return [...ownIn(thing), ...thing.told].filter((id) => rows.live.has(id));
}

/**
 * What a pass looks for a new home for, when the name of the thing is out of date:
 * all that it can show, but for what has left it once already and is back. That
 * would go round for good, pass after pass, whatever sends it back.
 */
export function toMoveFrom(thing: PageThing, rows: PageRows): string[] {
  return usedIn(thing, rows).filter((id) => !thing.moved.includes(id));
}

/** Every id that has a place. */
export function placesIn(doc: PagesDoc): string[] {
  return [...doc.things.flatMap(allIn), ...doc.loose];
}

// What shows.

export interface ShownThing {
  /** Without a `text`: a memory shown as it is. */
  sentences: { text?: string; ids: string[] }[];
  more: string[];
  told: string[];
}

/**
 * Undefined when nothing about the thing is live, or its name doesn't stand, or
 * it has none.
 *
 * With only search-only memories left it answers no sentences, on purpose: the
 * thing is still there for sorting to send a new memory to. The page lists only
 * things with a sentence.
 */
export function shown(thing: PageThing, rows: PageRows): ShownThing | undefined {
  const isLive = (id: string): boolean => rows.live.has(id);
  if (thing.name === '' || !allIn(thing).some(isLive) || !nameStands(thing, rows)) return undefined;
  const sentences = thing.sentences
    .filter(({ ids }) => ids.every(isLive))
    .slice(0, MOST_SENTENCES)
    .map(({ text, ids }) => ({ text, ids: [...ids] }));
  const said = new Set(sentences.flatMap(({ ids }) => ids));
  const others = newestFirst(ownIn(thing).filter((id) => isLive(id) && !said.has(id)), rows);
  const told = newestFirst(thing.told.filter(isLive), rows);
  if (sentences.length > 0) return { sentences, more: others, told };
  return {
    sentences: others.slice(0, MOST_SENTENCES).map((id) => ({ ids: [id] })),
    more: others.slice(MOST_SENTENCES),
    told,
  };
}

/**
 * What a model may write about: the thing's live own memories, newest first.
 *
 * Not from one a person typed that nobody has checked. Only some see it until
 * then, and its words could get into a sentence on other memories, which all
 * see. The sentence it is in stays as it is, so what else is in there waits too.
 */
export function toWriteFrom(doc: PagesDoc, thing: PageThing, rows: PageRows): string[] {
  const isLive = (id: string): boolean => rows.live.has(id);
  const waiting = new Set(doc.typed);
  for (const { ids } of thing.sentences) {
    if (ids.every(isLive) && ids.some((id) => waiting.has(id))) for (const id of ids) waiting.add(id);
  }
  return newestFirst(ownIn(thing).filter((id) => isLive(id) && !waiting.has(id)), rows);
}

/**
 * `fresh`: newest first. `aside`: for search only, and their thing was parted, so
 * they wait for another one. Nobody asks again whether they may show. Those with
 * `to` are ids of things. `toPart`: their name gives something away, so they are
 * on no page. `toMove`: only out of date (`isOutdated`), so they are. Not while
 * something in there waits for its check, or was saved after `rows` were read.
 */
export function workIn(
  doc: PagesDoc,
  rows: PageRows,
): { fresh: string[]; aside: string[]; typed: string[]; toPart: string[]; toMove: string[]; toWrite: string[] } {
  const isLive = (id: string): boolean => rows.live.has(id);
  const toPart = doc.things.filter((thing) => !nameStands(thing, rows));
  const others = doc.things.filter((thing) => !toPart.includes(thing));
  const placed = new Set([...placesIn({ ...doc, things: others }), ...toPart.flatMap(({ aside }) => aside)]);
  const waiting = new Set(doc.typed.filter(isLive));
  const canMove = (thing: PageThing): boolean =>
    ownIn(thing).some(isLive) && allIn(thing).every((id) => rows.all.has(id) && !waiting.has(id));
  /** New ones, and those of a sentence that was written before one of its memories came back, or went. */
  const unwritten = (thing: PageThing): string[] => [
    ...thing.unseen,
    ...thing.sentences.flatMap(({ ids }) => (ids.every(isLive) ? [] : ids)),
  ];
  return {
    fresh: newestFirst([...rows.live].filter((id) => !placed.has(id)), rows),
    aside: newestFirst(doc.things.flatMap(({ name, aside }) => (name === '' ? aside.filter(isLive) : [])), rows),
    typed: doc.typed.filter(isLive),
    toPart: toPart.map((thing) => thing.id),
    toMove: others.filter((thing) => canMove(thing) && isOutdated(doc, thing, rows)).map((thing) => thing.id),
    toWrite: others
      .filter((thing) => {
        const can = new Set(toWriteFrom(doc, thing, rows));
        return unwritten(thing).some((id) => can.has(id));
      })
      .map((thing) => thing.id),
  };
}

// Changes. Each answers a new document. A thing that isn't there any more
// changes nothing: the next pass takes its memories.

/** `aside`: search only, but about that thing. `'search'`: search only, and about none. */
export type Home = { thing: string; aside?: true } | { name: string; topic: TopicId } | 'search';

export interface Written {
  sentences: { text: string; ids: string[] }[];
  left: string[];
  over: boolean;
}

function inThing(doc: PagesDoc, id: string, change: (thing: PageThing) => PageThing): PagesDoc {
  return { ...doc, things: doc.things.map((thing) => (thing.id === id ? change(thing) : thing)) };
}

/** Only an id with a place waits for its check. */
function typedWithPlace(doc: PagesDoc): PagesDoc {
  const placed = new Set(placesIn(doc));
  return { ...doc, typed: doc.typed.filter((id) => placed.has(id)) };
}

/** The thing without these ids. A sentence that loses one goes, and its others wait to be written again. */
function leaving(thing: PageThing, gone: ReadonlySet<string>): PageThing {
  const stays = (id: string): boolean => !gone.has(id);
  const broken = thing.sentences.filter(({ ids }) => !ids.every(stays));
  return {
    ...thing,
    sentences: thing.sentences.filter((sentence) => !broken.includes(sentence)),
    left: thing.left.filter(stays),
    unseen: [...thing.unseen, ...broken.flatMap(({ ids }) => ids)].filter(stays),
    told: thing.told.filter(stays),
    aside: thing.aside.filter(stays),
    moved: thing.moved.filter(stays),
  };
}

/**
 * These things lose their name, and what the page showed of them, which is sorted
 * again.
 *
 * What is for search only stays in there, in use or not, until {@link fileNew} has
 * another thing for it. Anywhere else it would be new, and be asked about again:
 * one other answer, and something private is on a page.
 *
 * What was forgotten keeps its place until it is erased: Recently forgotten has
 * words only for what was on a page. A replaced or never-right one leaves with the
 * rest: that list never has it, and after its own Undo the next pass files it. A
 * "Forget all of" entry goes with the name it has, or it would keep a word that
 * was erased.
 *
 * What is for search only may belong to any thing that gets some of the rest. So
 * the ids of the rest stay (`moved`): a pass follows them, and until then a "Forget
 * all of" one of those takes it along.
 */
export function partThings(doc: PagesDoc, things: readonly string[], rows: PageRows): PagesDoc {
  const isKept = (id: string): boolean => {
    const row = rows.all.get(id);
    return row !== undefined && isForgotten(row);
  };
  const parted = doc.things.map((thing) => {
    if (!things.includes(thing.id)) return thing;
    const gone = new Set([...ownIn(thing), ...thing.told].filter((id) => !isKept(id)));
    return { ...leaving(thing, gone), name: '', moved: [...new Set([...thing.moved, ...gone])] };
  });
  const names = new Set(doc.things.filter(({ id }) => things.includes(id)).map(({ name }) => name));
  return typedWithPlace({
    ...doc,
    things: parted.filter((thing) => thing.name !== '' || allIn(thing).length > 0),
    forgotten: doc.forgotten.filter((entry) => !names.has(entry.thing)),
  });
}

/**
 * What has a new home leaves these things, if they are still to be moved
 * (`workIn`). It gets its place in the same change (`fileNew`), so the page
 * never lacks a line that somebody has just corrected. A thing that is left with
 * nothing in use is parted. Else the rest stays, under the old name, for the next
 * pass. All or nothing would never end for a thing with more than a pass gets a
 * home for: each one would begin again with all of it. So the thing keeps in mind
 * who has left (`moved`), or its name could say what is forgotten elsewhere.
 */
export function movedOut(doc: PagesDoc, things: readonly string[], hasHome: (id: string) => boolean, rows: PageRows): PagesDoc {
  const { toMove } = workIn(doc, rows);
  const empty: string[] = [];
  const next = doc.things.map((thing) => {
    if (!things.includes(thing.id) || !toMove.includes(thing.id)) return thing;
    const inUse = usedIn(thing, rows);
    if (inUse.every(hasHome)) empty.push(thing.id);
    const gone = new Set(inUse.filter(hasHome));
    const rest = leaving(thing, gone);
    return { ...rest, moved: [...new Set([...rest.moved, ...gone])] };
  });
  return partThings({ ...doc, things: next }, empty, rows);
}

/** What makes two names one: in any case, and without quotes. Empty when nothing is left. */
export function foldName(name: string): string {
  return name.normalize('NFKC').replace(/["'`“”„‟‘’‚‛«»‹›]/gu, '').replace(/\s+/gu, ' ').trim().toLowerCase();
}

/**
 * A place for each id that has none yet and wasn't taken back meanwhile. One that
 * waits in a parted thing (`workIn`) only gets another place for search only. A
 * name some thing already has, a hidden one too, is that thing. A topic that these
 * pages don't have is none: a shared agent has no "About you". Nor is a name of
 * quotes only, which would be that of every thing that lost its own.
 *
 * A thing whose name is out of date can get the same one again. Then it is a new
 * one: the model read only what is in use, and not what it had been called. So
 * what was replaced leaves, as when a thing is parted, and `moved` is forgotten.
 */
export function fileNew(doc: PagesDoc, homes: ReadonlyMap<string, Home>, rows: PageRows): PagesDoc {
  const waiting = new Set(doc.things.flatMap(({ name, aside }) => (name === '' ? aside : [])));
  const settled = new Set([...placesIn(doc).filter((id) => !waiting.has(id)), ...doc.undone]);
  const isOffPage = (home: Home): boolean => home === 'search' || ('aside' in home && home.aside === true);
  const isIn = (id: string, home: Home): boolean => !settled.has(id) && (!waiting.has(id) || isOffPage(home));
  const things = doc.things.map((thing) => ({
    ...thing,
    unseen: [...thing.unseen],
    told: [...thing.told],
    aside: [...thing.aside],
  }));
  const loose = [...doc.loose];
  const outdated = new Set(doc.things.filter((thing) => isOutdated(doc, thing, rows)).map(({ id }) => id));
  /** In use, or saved after `rows` were read. One that was corrected again, or forgotten, only waits once it is back. */
  const isWaiting = (id: string): boolean => doc.typed.includes(id) && (rows.live.has(id) || !rows.all.has(id));
  /** Names that may come from a memory that isn't let in. */
  const refused = new Set(
    [...homes].flatMap(([id, home]) => (!isIn(id, home) && home !== 'search' && 'name' in home ? [foldName(home.name)] : [])),
  );
  const isNone = (home: Exclude<Home, 'search'>): boolean =>
    'name' in home && (foldName(home.name) === '' || !topicsFor(doc.audience).some(({ id }) => id === home.topic));
  const thingFor = (home: Exclude<Home, 'search'>): PageThing | undefined => {
    if ('thing' in home) return things.find(({ id }) => id === home.thing);
    const { name, topic } = home;
    const lost = refused.has(foldName(name));
    const known = things.find((thing) => foldName(thing.name) === foldName(name));
    if (known !== undefined && outdated.has(known.id)) {
      // Not while something typed there waits for its check: its Undo needs what it replaced.
      const replaced = allIn(known).some(isWaiting) ? [] : [...ownIn(known), ...known.told].filter((id) => isReplaced(id, doc, rows));
      Object.assign(known, leaving(known, new Set(replaced)), { moved: [], lost });
      outdated.delete(known.id);
    }
    if (known !== undefined) return known;
    const made = {
      id: randomUUID(),
      name: withCapital(name),
      topic,
      over: false,
      lost,
      sentences: [],
      left: [],
      unseen: [],
      told: [],
      aside: [],
      moved: [],
    };
    things.push(made);
    return made;
  };
  for (const [id, home] of homes) {
    if (!isIn(id, home)) continue;
    const isLoose = home === 'search' || isNone(home);
    const thing = isLoose ? undefined : thingFor(home);
    if (!isLoose && thing === undefined) continue;
    if (waiting.has(id)) for (const old of things) old.aside = old.aside.filter((one) => one !== id);
    // It left when the name was out of date, and that is over.
    if (thing !== undefined && !outdated.has(thing.id)) thing.moved = thing.moved.filter((one) => one !== id);
    const row = rows.all.get(id);
    if (thing === undefined) loose.push(id);
    else if (isOffPage(home)) thing.aside.push(id);
    else if (row !== undefined && isTold(row)) thing.told.push(id);
    else thing.unseen.push(id);
  }
  return typedWithPlace({ ...doc, things: things.filter((thing) => thing.name !== '' || allIn(thing).length > 0), loose });
}

/** By one that wasn't taken back since these rows were read. */
function isReplaced(id: string, doc: PagesDoc, rows: PageRows): boolean {
  const by = rows.all.get(id)?.closedBy;
  return by !== undefined && !doc.undone.includes(by);
}

/**
 * What a model wrote about one thing, from the memories in `seen`. `undefined`:
 * no usable answer, so they show as they are.
 *
 * `rows` are the pass's own, from its start. An older sentence on none of
 * `seen` stays, in front: it was typed meanwhile, or waits for Undo. Unless one
 * of its memories was replaced. Replaced by one that was taken back doesn't
 * count, or an Undo pressed while the model writes would lose the old sentence.
 */
export function written(
  doc: PagesDoc,
  thing: string,
  seen: readonly string[],
  answer: Written | undefined,
  rows: PageRows,
): PagesDoc {
  const about = new Set(seen);
  const notSeen = (id: string): boolean => !about.has(id);

  return inThing(doc, thing, (old) => {
    const own = new Set(ownIn(old));
    /** Those of `seen` that are still in the thing, and have no new place yet. */
    const open = new Set(seen.filter((id) => own.has(id)));
    const isOlder = ({ ids }: Sentence): boolean => !ids.some((id) => about.has(id) || isReplaced(id, doc, rows));
    const sentences = old.sentences.filter(isOlder);
    // What was replaced loses its sentence, or hidden ones would pile up. It never leaves
    // the thing: the name can come from it, and after an Undo it is written again.
    const gone = old.sentences.filter((sentence) => !isOlder(sentence));
    const waiting = [...old.unseen, ...gone.flatMap(({ ids }) => ids)].filter(notSeen);
    for (const { text, ids } of answer?.sentences ?? []) {
      // Each id is taken once, whatever the answer says.
      const here = ids.filter((id) => open.delete(id));
      // One of them has left meanwhile: it was erased, taken back, or is for search only.
      if (here.length < ids.length) waiting.push(...here);
      else if (here.length > 0) sentences.push({ text, ids: here });
    }
    return {
      ...old,
      over: answer?.over ?? old.over,
      sentences,
      left: [...old.left.filter(notSeen), ...open],
      unseen: waiting,
    };
  });
}

/**
 * A person said `text` instead of the memories in `old`. It was saved as
 * `saved`, which go where the old ones are, to be checked there.
 */
export function corrected(
  doc: PagesDoc,
  old: readonly string[],
  saved: readonly string[],
  text: string,
): PagesDoc {
  const placed = new Set(placesIn(doc));
  // A pass can have filed one already, and then it is checked too.
  if (saved.length === 0 || saved.some((id) => placed.has(id) || doc.undone.includes(id))) return doc;
  const olds = new Set(old);
  const typed = [...doc.typed, ...saved];
  const isCovered = ({ ids }: Sentence): boolean => ids.every((id) => olds.has(id));
  const said = doc.things.find((thing) => thing.sentences.some(isCovered));
  if (said !== undefined) {
    // The old one stays, hidden, for the Undo.
    const after = said.sentences.findIndex(isCovered) + 1;
    const sentences = [...said.sentences.slice(0, after), { text, ids: [...saved] }, ...said.sentences.slice(after)];
    return { ...inThing(doc, said.id, (thing) => ({ ...thing, sentences })), typed };
  }
  const first = old.find((id) => placed.has(id));
  if (first === undefined) return doc;
  const thing = doc.things.find((one) => allIn(one).includes(first));
  if (thing === undefined) return { ...doc, loose: [...doc.loose, ...saved] };
  if (thing.aside.includes(first)) {
    return inThing(doc, thing.id, (one) => ({ ...one, aside: [...one.aside, ...saved] }));
  }
  const list = thing.left.includes(first) || thing.told.includes(first) ? 'left' : 'unseen';
  return { ...inThing(doc, thing.id, (one) => ({ ...one, [list]: [...one[list], ...saved] })), typed };
}

/**
 * The agent saved `saved` instead of the first of `olds`. The others are what that one
 * had replaced, the last one first: it can have no place yet. What the agent saves is a
 * value ("Lisbon") and not a sentence, so it waits to be written, as any new memory does.
 *
 * `isLinked`: the rows say that it replaced the old one. They don't when that was never
 * right, and no later step can tell. So then it counts as having left (`moved`) each
 * other thing that they have left, or where one of them was replaced: one memory can
 * replace two under two names. Not always: an Undo takes the name from a thing that it has left.
 */
export function fixed(doc: PagesDoc, olds: readonly string[], saved: string, isLinked: boolean): PagesDoc {
  // A pass can have filed it already, or somebody has taken it back.
  if (placesIn(doc).includes(saved) || doc.undone.includes(saved)) return doc;
  const old = olds[0]!;
  if (doc.loose.includes(old)) return { ...doc, loose: [...doc.loose, saved] };
  const homeOf = (id: string): PageThing[] => doc.things.filter((thing) => allIn(thing).includes(id));
  const home = olds.flatMap(homeOf)[0];
  const isAside = home?.aside.includes(old) === true;
  const list = isAside ? 'aside' : home?.told.includes(old) === true ? 'told' : 'unseen';
  const things = doc.things.map((thing) => {
    if (thing === home) return { ...thing, [list]: [...thing[list], saved] };
    return !isLinked && namedAfter(thing).some((id) => olds.includes(id)) ? { ...thing, moved: [...thing.moved, saved] } : thing;
  });
  return { ...doc, things, typed: home === undefined || isAside ? doc.typed : [...doc.typed, saved] };
}

/**
 * The Undo of a correction. One that is still waiting for its check was put into
 * a thing that had its name already, so that name can't come from it. Nor from one
 * that is for search only: a page that let it on before is marked already ({@link checkedTyped}).
 *
 * `back`: what is in use again instead of each. The next pass can give that any
 * thing, and what is for search only here has to find it there. So it counts as one
 * that has left this thing (`moved`).
 */
export function takenBack(doc: PagesDoc, saved: readonly string[], back: ReadonlyMap<string, readonly string[]> = new Map()): PagesDoc {
  const gone = new Set(saved);
  const gaveNone = new Set([...doc.typed, ...doc.loose, ...doc.things.flatMap(({ aside }) => aside)]);
  return typedWithPlace({
    ...doc,
    things: doc.things.map((thing) => {
      const rest = leaving(thing, gone);
      const lost = namedAfter(thing).filter((id) => gone.has(id) && !gaveNone.has(id));
      if (lost.length === 0) return rest;
      const others = lost.flatMap((id) => back.get(id) ?? []).filter((id) => !allIn(rest).includes(id));
      return { ...rest, lost: true, moved: [...new Set([...rest.moved, ...others])] };
    }),
    loose: doc.loose.filter((id) => !gone.has(id)),
    undone: [...new Set([...doc.undone, ...saved])],
  });
}

/**
 * `ids` were checked. Those in `offPage` are for search only. One that had been
 * checked before can have given a thing its name, also one that it has left since.
 */
export function checkedTyped(doc: PagesDoc, ids: readonly string[], offPage: ReadonlySet<string>): PagesDoc {
  const checked = new Set(ids);
  const typed = new Set(doc.typed);
  const aside = new Set<string>();
  const left = doc.things.map((thing) => {
    const off = new Set([...ownIn(thing), ...thing.told].filter((id) => checked.has(id) && offPage.has(id)));
    if (off.size === 0) return thing;
    // Typed ones in one sentence were saved with the same words.
    for (const sentence of thing.sentences) {
      if (!sentence.ids.some((id) => off.has(id))) continue;
      for (const id of sentence.ids) if (typed.has(id)) off.add(id);
    }
    for (const id of off) aside.add(id);
    const others = leaving(thing, off);
    return { ...others, aside: [...others.aside, ...off] };
  });
  const hadGiven = (id: string): boolean => aside.has(id) && !typed.has(id);
  const things = left.map((thing, at) => (namedAfter(doc.things[at]!).some(hadGiven) ? { ...thing, lost: true } : thing));
  return { ...doc, things, typed: doc.typed.filter((id) => !checked.has(id) && !aside.has(id)) };
}

/** "Forget all of". The thing stays, hidden, for the Undo. */
export function forgotThing(doc: PagesDoc, thing: string, ids: readonly string[], at: string): PagesDoc {
  const name = doc.things.find(({ id }) => id === thing)?.name;
  // Without a name, its memories are listed one by one.
  if (!name) return doc;
  return { ...doc, forgotten: [...doc.forgotten, { at, thing: name, ids: [...ids] }] };
}

/**
 * These memories are back. One a person had taken back can be filed again: a
 * live memory that {@link fileNew} refuses would be new work in every pass.
 */
export function unforgot(doc: PagesDoc, ids: readonly string[]): PagesDoc {
  const back = new Set(ids);
  return {
    ...doc,
    undone: doc.undone.filter((id) => !back.has(id)),
    forgotten: doc.forgotten.filter((entry) => !entry.ids.some((id) => back.has(id))),
  };
}

/**
 * These memories are erased, and `rows` are those that stay. Nothing in the
 * document says anything of theirs afterwards, also in a thing nobody sees.
 */
export function without(doc: PagesDoc, ids: ReadonlySet<string>, rows: PageRows): PagesDoc {
  const stays = (id: string): boolean => !ids.has(id);
  const next = typedWithPlace({
    ...doc,
    things: doc.things.map((thing) => ({ ...leaving(thing, ids), lost: thing.lost || !namedAfter(thing).every(stays) })),
    loose: doc.loose.filter(stays),
    undone: doc.undone.filter(stays),
    // All of it was forgotten at once, so all of it is past its time.
    forgotten: doc.forgotten.filter((entry) => entry.ids.every(stays)),
  });
  return partThings(next, workIn(next, rows).toPart, rows);
}

/**
 * `next` is `doc` without the `erased` memories, by their ids. But the writer
 * reads all memories of a thing, and can put a word of one into a sentence on
 * another. The check for that (`readWritten`) sees only numbers and names, so
 * "Priya handles the takeover" can be on Priya's memory alone.
 *
 * So in a thing that loses a memory, a sentence goes too when it has a word of
 * that memory that no other one there has. One for search only doesn't count, as
 * for names (`nameStands`). What else it says is written again. A name needs no
 * look of its own: one that still stands has only words of those.
 *
 * Once for each erase. A thing that has already let go of the memory loses
 * nothing, so its writer may come to the same word by itself. One that has only
 * left for another thing (`moved`) counts here too.
 */
function withoutTheirWords(doc: PagesDoc, erased: readonly ExportFact[], next: PagesDoc, rows: PageRows): PagesDoc {
  const before = new Map(doc.things.map((thing) => [thing.id, new Set(namedAfter(thing))]));
  const things = next.things.map((thing) => {
    const lost = new Set(erased.filter(({ id }) => before.get(thing.id)!.has(id)).flatMap(wordsOf));
    // An id can be there without a row: an older version, which doesn't know the document, erased it.
    const others = [...ownIn(thing), ...thing.told].flatMap((id) => rows.all.get(id) ?? []);
    for (const word of others.flatMap(wordsOf)) lost.delete(word);
    const borrowed = thing.sentences.filter(({ text }) => [...tellingWords(text)].some((word) => lost.has(word)));
    return {
      ...thing,
      sentences: thing.sentences.filter((sentence) => !borrowed.includes(sentence)),
      unseen: [...thing.unseen, ...borrowed.flatMap(({ ids }) => ids)],
    };
  });
  return { ...next, things };
}
