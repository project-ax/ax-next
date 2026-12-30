import { randomUUID } from 'node:crypto';

import type { AgentContext, HookBus } from '@ax/core';

import type { ExportFact } from './export-render.js';
import { STORAGE_GET_HOOK, STORAGE_SET_HOOK } from './incremental.js';
import { topicsFor, type PagesAudience, type TopicId } from './pages-topics.js';
import { isForgotten, isRetracted, rementionedSlotRows } from './profile.js';
import { isString } from './recall-receipts.js';
import { isAgentSubject } from './self-report.js';
import { isRecord, STORAGE_DELETE_HOOK } from './snapshots.js';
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
  /** Empty once it was parted, and is only there for what was forgotten: see {@link partThings}. */
  name: string;
  topic: TopicId;
  /** Finished: folded at the end of its topic. */
  over: boolean;
  /** A memory that its name may come from has left it for good: see {@link nameStands}. Never false again. */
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
}

export interface PagesDoc {
  v: 1;
  audience: PagesAudience;
  things: PageThing[];
  /** Search only, and about none of the things. */
  loose: string[];
  /** Saved from the dialog, not checked yet. Each has a place too. */
  typed: string[];
  /** Saved from the dialog and taken back. */
  undone: string[];
  /** "Forget all of". */
  forgotten: { at: string; thing: string; ids: string[] }[];
}

export function emptyPages(audience: PagesAudience): PagesDoc {
  return { v: VERSION, audience, things: [], loose: [], typed: [], undone: [], forgotten: [] };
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
  const [left, unseen, told, aside] = [idsOf(raw.left), idsOf(raw.unseen), idsOf(raw.told), idsOf(raw.aside)];
  if (!topic || !sentences || !left || !unseen || !told || !aside) return undefined;
  return { id: raw.id, name: raw.name, topic, over: raw.over, lost: raw.lost, sentences, left, unseen, told, aside };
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
  const out = await bus.call<{ key: string }, { value?: Uint8Array } | null | undefined>(STORAGE_GET_HOOK, ctx, {
    key: pagesKey(agentId),
  });
  const value = out?.value;
  if (value === undefined || value === null) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(value));
  } catch {
    return undefined;
  }
  const doc = toDoc(parsed);
  return audience === undefined || doc?.audience === audience ? doc : undefined;
}

/** One change on the document as it is now. `change` answers undefined to leave it alone. */
export async function changePagesDoc(
  bus: HookBus,
  ctx: AgentContext,
  agentId: string,
  change: (doc: PagesDoc | undefined) => PagesDoc | undefined,
): Promise<void> {
  const key = pagesKey(agentId);
  await inWriteOrder(bus, key, async () => {
    const next = change(await readPagesDoc(bus, ctx, agentId));
    if (next === undefined) return;
    await bus.call<{ key: string; value: Uint8Array }, unknown>(STORAGE_SET_HOOK, ctx, {
      key,
      value: new TextEncoder().encode(JSON.stringify(next)),
    });
  });
}

export async function deletePagesDoc(bus: HookBus, ctx: AgentContext, agentId: string): Promise<void> {
  const key = pagesKey(agentId);
  await inWriteOrder(bus, key, () => bus.call<{ key: string }, unknown>(STORAGE_DELETE_HOOK, ctx, { key }));
}

// The memories it is compared with.

export interface PageRows {
  all: ReadonlyMap<string, ExportFact>;
  /** What recall goes by: open, and not an old value said again. */
  live: ReadonlySet<string>;
}

export function pageRows(rows: readonly ExportFact[]): PageRows {
  const open = rows.filter((row) => row.until === undefined);
  const hidden = rementionedSlotRows(open, rows);
  return {
    all: new Map(rows.map((row) => [row.id, row])),
    live: new Set(open.filter((row) => !hidden.has(row)).map((row) => row.id)),
  };
}

/** Said by the agent itself. */
export function isTold(row: ExportFact): boolean {
  return isAgentSubject(row.about) && row.provenance !== 'human';
}

/** Only ids that `rows` has. */
function newestFirst(ids: readonly string[], rows: PageRows): string[] {
  const age = (a: ExportFact, b: ExportFact): number =>
    Date.parse(b.when) - Date.parse(a.when) || Date.parse(b.recordedAt) - Date.parse(a.recordedAt);
  return ids
    .map((id) => rows.all.get(id)!)
    .sort((a, b) => age(a, b) || b.id.localeCompare(a.id))
    .map((row) => row.id);
}

/** All its memories except the told ones and the search-only ones. */
function ownIn(thing: PageThing): string[] {
  return [...thing.sentences.flatMap((sentence) => sentence.ids), ...thing.left, ...thing.unseen];
}

function allIn(thing: PageThing): string[] {
  return [...ownIn(thing), ...thing.told, ...thing.aside];
}

function placesIn(doc: PagesDoc): string[] {
  return [...doc.things.flatMap(allIn), ...doc.loose];
}

// What shows.

/** They give nothing away. */
const SMALL_WORDS: ReadonlySet<string> = new Set(
  (
    'a an and as at be by for from i in is it its me my new no not of on or our per she he the their they this to ' +
    'team us via vs was we with you your'
  ).split(' '),
);

/** "48,000", "48.000" and "48 000" are 48000. A date isn't one number: its parts aren't three digits long. */
const THOUSANDS = /(?<![\p{L}\p{N}]|\d[.,'’ ])\d{1,3}([.,'’ ])\d{3}(?:\1\d{3})*(?!\d)/gu;

/** The words of a text that can give something away, so that two forms of one are the same. */
function tellingWords(text: string): Set<string> {
  // One spelling of an accented letter: a name and a memory can come with different ones.
  const plain = text
    .normalize('NFKC')
    .replace(/(?<=[\p{L}\p{N}])['’]s(?![\p{L}\p{N}])/giu, '')
    .replace(THOUSANDS, (number) => number.replace(/\D/gu, ''));
  const words = new Set<string>();
  for (const word of plain.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) {
    const small = word.toLowerCase();
    if (SMALL_WORDS.has(small)) {
      // "US" isn't "us", and "IT" isn't "it".
      if (word.length > 1 && word === word.toUpperCase()) words.add(word);
    } else if (/\p{N}/u.test(word)) {
      // 20271 and 20272 are two numbers.
      words.add(small);
    } else {
      const letters = [...small];
      if (letters.length > 4 && letters.at(-1) === 's') letters.pop();
      words.add(letters.slice(0, 5).join(''));
    }
  }
  return words;
}

/** Forgotten or never right, or replaced by one that is. A successor that is gone was erased. */
function isTakenAway(id: string, rows: PageRows): boolean {
  const passed = new Set<string>();
  let row = rows.all.get(id);
  while (row !== undefined && !passed.has(row.id)) {
    if (isForgotten(row) || isRetracted(row)) return true;
    if (row.closedBy === undefined) return false;
    passed.add(row.id);
    row = rows.all.get(row.closedBy);
    if (row === undefined) return true;
  }
  return false;
}

/**
 * "Harrow takeover" gives the takeover away after it was forgotten. A model made
 * the name from the memories that were there, in its own words. So once one of
 * them was taken away, or left for good (`lost`), only what the page shows
 * vouches for the name: every word of it must be in a live memory, its own or a
 * told one. Not in a search-only one, which no page may repeat. A word that isn't
 * found, in whatever language, costs the thing a new name and nothing else.
 *
 * With nothing of its own live, a thing is on no page and waits for an Undo.
 * Unless it is `lost`: its name may be all that is left of an erased memory. And
 * without a name it can't show, so what comes back in it needs a new home.
 */
export function nameStands(thing: PageThing, rows: PageRows): boolean {
  const isLive = (id: string): boolean => rows.live.has(id);
  if (thing.name === '') return !allIn(thing).some(isLive);
  const own = ownIn(thing).filter(isLive);
  if (own.length === 0) return !thing.lost;
  if (!thing.lost && !allIn(thing).some((id) => isTakenAway(id, rows))) return true;
  const said = new Set(
    [...own, ...thing.told.filter(isLive)].flatMap((id) => {
      const { about, relation, value } = rows.all.get(id)!;
      return [...tellingWords(`${about} ${relation} ${value}`)];
    }),
  );
  return [...tellingWords(thing.name)].every((word) => said.has(word));
}

export interface ShownThing {
  /** Without a `text`: a memory shown as it is. */
  sentences: { text?: string; ids: string[] }[];
  more: string[];
  told: string[];
}

/**
 * Undefined when nothing about the thing is live, or its name doesn't stand.
 *
 * With only search-only memories left it answers no sentences, on purpose: the
 * thing is still there for sorting to send a new memory to. The page lists only
 * things with a sentence.
 */
export function shown(thing: PageThing, rows: PageRows): ShownThing | undefined {
  const isLive = (id: string): boolean => rows.live.has(id);
  if (!allIn(thing).some(isLive) || !nameStands(thing, rows)) return undefined;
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

/** `fresh`: newest first. `toPart` and `toWrite`: ids of things. */
export function workIn(
  doc: PagesDoc,
  rows: PageRows,
): { fresh: string[]; typed: string[]; toPart: string[]; toWrite: string[] } {
  const isLive = (id: string): boolean => rows.live.has(id);
  const toPart = doc.things.filter((thing) => !nameStands(thing, rows));
  const others = doc.things.filter((thing) => !toPart.includes(thing));
  const placed = new Set(placesIn({ ...doc, things: others }));
  // Written before one of its memories came back, or went.
  const isHalfLive = ({ ids }: Sentence): boolean => ids.some(isLive) && !ids.every(isLive);
  return {
    fresh: newestFirst([...rows.live].filter((id) => !placed.has(id)), rows),
    typed: doc.typed.filter(isLive),
    toPart: toPart.map((thing) => thing.id),
    toWrite: others
      .filter((thing) => thing.unseen.some(isLive) || thing.sentences.some(isHalfLive))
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
  };
}

/**
 * These things lose their name, and their live memories, which are sorted again.
 *
 * What was forgotten keeps its place until it is erased: Recently forgotten has
 * words only for what was on a page. So one for search only stays just that. A
 * replaced or never-right one leaves with the rest: that list never has it, and
 * after its own Undo the next pass files it.
 */
export function partThings(doc: PagesDoc, things: readonly string[], rows: PageRows): PagesDoc {
  const isKept = (id: string): boolean => {
    const row = rows.all.get(id);
    return row !== undefined && isForgotten(row);
  };
  const parted = doc.things.map((thing) =>
    things.includes(thing.id)
      ? { ...leaving(thing, new Set(allIn(thing).filter((id) => !isKept(id)))), name: '' }
      : thing,
  );
  return typedWithPlace({ ...doc, things: parted.filter((thing) => thing.name !== '' || allIn(thing).length > 0) });
}

/** In any case, and without quotes. */
function foldName(name: string): string {
  return name.normalize('NFKC').replace(/["'`“”„‟‘’‚‛«»‹›]/gu, '').replace(/\s+/gu, ' ').trim().toLowerCase();
}

/**
 * A place for each id that has none yet and wasn't taken back meanwhile. A name
 * some thing already has, a hidden one too, is that thing. A topic that these
 * pages don't have is none: a shared agent has no "About you". Nor is a name of
 * quotes only, which would be that of every thing that lost its own.
 */
export function fileNew(doc: PagesDoc, homes: ReadonlyMap<string, Home>, rows: PageRows): PagesDoc {
  const settled = new Set([...placesIn(doc), ...doc.undone]);
  const things = doc.things.map((thing) => ({
    ...thing,
    unseen: [...thing.unseen],
    told: [...thing.told],
    aside: [...thing.aside],
  }));
  const loose = [...doc.loose];
  /** Names that may come from a memory that isn't let in. */
  const refused = new Set(
    [...homes].flatMap(([id, home]) => (settled.has(id) && home !== 'search' && 'name' in home ? [foldName(home.name)] : [])),
  );
  const isNone = (home: Exclude<Home, 'search'>): boolean =>
    'name' in home && (foldName(home.name) === '' || !topicsFor(doc.audience).some(({ id }) => id === home.topic));
  const thingFor = (home: Exclude<Home, 'search'>): PageThing | undefined => {
    if ('thing' in home) return things.find(({ id }) => id === home.thing);
    const { name, topic } = home;
    const known = things.find((thing) => foldName(thing.name) === foldName(name));
    if (known !== undefined) return known;
    const lost = refused.has(foldName(name));
    const made = { id: randomUUID(), name, topic, over: false, lost, sentences: [], left: [], unseen: [], told: [], aside: [] };
    things.push(made);
    return made;
  };
  for (const [id, home] of homes) {
    if (settled.has(id)) continue;
    if (home === 'search' || isNone(home)) {
      loose.push(id);
      continue;
    }
    const thing = thingFor(home);
    const row = rows.all.get(id);
    if ('aside' in home && home.aside === true) thing?.aside.push(id);
    else if (row !== undefined && isTold(row)) thing?.told.push(id);
    else thing?.unseen.push(id);
  }
  return { ...doc, things, loose };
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
  const undone = new Set(doc.undone);
  const isReplaced = (id: string): boolean => {
    const by = rows.all.get(id)?.closedBy;
    return by !== undefined && !undone.has(by);
  };
  const notSeen = (id: string): boolean => !about.has(id);

  return inThing(doc, thing, (old) => {
    const own = new Set(ownIn(old));
    /** Those of `seen` that are still in the thing, and have no new place yet. */
    const open = new Set(seen.filter((id) => own.has(id)));
    const isOlder = ({ ids }: Sentence): boolean => !ids.some((id) => about.has(id) || isReplaced(id));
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
 * The Undo of a correction. One that is still waiting for its check was put into
 * a thing that had its name already, so that name can't come from it.
 */
export function takenBack(doc: PagesDoc, saved: readonly string[]): PagesDoc {
  const gone = new Set(saved);
  const typed = new Set(doc.typed);
  return typedWithPlace({
    ...doc,
    things: doc.things.map((thing) => ({
      ...leaving(thing, gone),
      lost: thing.lost || allIn(thing).some((id) => gone.has(id) && !typed.has(id)),
    })),
    loose: doc.loose.filter((id) => !gone.has(id)),
    undone: [...new Set([...doc.undone, ...saved])],
  });
}

/** `ids` were checked. Those in `offPage` are for search only. */
export function checkedTyped(doc: PagesDoc, ids: readonly string[], offPage: ReadonlySet<string>): PagesDoc {
  const checked = new Set(ids);
  const typed = new Set(doc.typed);
  const aside = new Set<string>();
  const things = doc.things.map((thing) => {
    const off = new Set(allIn(thing).filter((id) => checked.has(id) && offPage.has(id)));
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
  return { ...doc, things, typed: doc.typed.filter((id) => !checked.has(id) && !aside.has(id)) };
}

/** "Forget all of". The thing stays, hidden, for the Undo. */
export function forgotThing(doc: PagesDoc, thing: string, ids: readonly string[], at: string): PagesDoc {
  const name = doc.things.find(({ id }) => id === thing)?.name;
  if (name === undefined) return doc;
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
    things: doc.things.map((thing) => ({ ...leaving(thing, ids), lost: thing.lost || !allIn(thing).every(stays) })),
    loose: doc.loose.filter(stays),
    undone: doc.undone.filter(stays),
    // It has the thing's name too. All of it was forgotten at once, so all of it is past its time.
    forgotten: doc.forgotten.filter((entry) => entry.ids.every(stays)),
  });
  return partThings(next, workIn(next, rows).toPart, rows);
}
