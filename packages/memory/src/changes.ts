import { PluginError, type AgentContext, type HookBus } from '@ax/core';

import { conversationOf } from './conversation.js';
import type { ExportFact } from './export-render.js';
import type { Holds } from './holds.js';
import { STORAGE_GET_HOOK, STORAGE_SET_HOOK } from './incremental.js';
import { PLUGIN_NAME } from './plugin-name.js';
import { isForgotten, retractedRementionRows, sameValue } from './profile.js';
import { hasStorage, inWriteOrder, isString, toUsedStatement, warn } from './recall-receipts.js';
import type { DialogueTurn } from './transcript.js';
import { eachSnapshot, isRecord, newSnapshotSweep, type Snapshot, type SnapshotSweep } from './snapshots.js';
import { isCopyOf, oneWithinTheOther, type TwinCandidate } from './twins.js';
import type { MemoryChange, MemoryUsedStatement } from './types.js';

/**
 * What each reply changed in memory, kept per conversation so the page can show
 * it and offer Undo.
 *
 * The list belongs to one agent. So does the conversation, and to one person:
 * in a Slack thread everyone has their own. Each entry still keeps who made it,
 * and only they read it back or change it, because the id is all this plugin
 * knows of a conversation. It can't tell whose it is.
 */

/** The newest changes kept per conversation. */
const CHANGES_CAP = 200;

const STORED_VERSION = 1;

/**
 * `erased`: a Forget whose rows are gone. The pass after a chat still needs to
 * know when it happened ({@link sinceLastForget}), and nobody is shown it.
 */
type KeptChange = MemoryChange & { erased?: true };

type StoredChange = KeptChange & { userId: string };

interface StoredChanges {
  v: 1;
  agentId: string;
  changes: StoredChange[];
}

const CHANGES_PREFIX = 'memory:changes:';

function changesKey(conversationId: string): string {
  return `${CHANGES_PREFIX}${conversationId}`;
}

/**
 * One change, copied field by field, or `undefined` when it can't be used.
 * Both the writer and the reader go through here, so nothing is written that
 * would not be read back. `after` may be missing: a change is written down
 * before it is made, and the new row is added once there is one.
 */
function toChange(raw: unknown): KeptChange | undefined {
  if (raw === null || typeof raw !== 'object') return undefined;
  const c = raw as Record<string, unknown>;
  if (!isString(c.id) || !isString(c.at) || !Array.isArray(c.before)) return undefined;
  if (c.kind !== 'saved' && c.kind !== 'fixed' && c.kind !== 'forgot') return undefined;
  if (c.erased === true && c.kind === 'forgot') return { id: c.id, at: c.at, kind: c.kind, before: [], erased: true };
  const before = (c.before as unknown[])
    .map(toUsedStatement)
    .filter((s): s is MemoryUsedStatement => s !== undefined);
  if (c.kind !== 'saved' && before.length === 0) return undefined;
  const after = toUsedStatement(c.after);
  return { id: c.id, at: c.at, kind: c.kind, before, ...(after !== undefined ? { after } : {}) };
}

/**
 * The stored list, or `undefined` when there is none. Throws when there is one
 * that can't be read.
 */
async function readStored(
  bus: HookBus,
  ctx: AgentContext,
  conversationId: string,
): Promise<StoredChanges | undefined> {
  const out = await bus.call<{ key: string }, { value?: Uint8Array } | null | undefined>(
    STORAGE_GET_HOOK,
    ctx,
    { key: changesKey(conversationId) },
  );
  const value = out?.value;
  if (value === undefined || value === null) return undefined;
  const parsed = JSON.parse(new TextDecoder().decode(value)) as Record<string, unknown> | null;
  if (parsed?.v !== STORED_VERSION || !isString(parsed.agentId) || !Array.isArray(parsed.changes)) {
    throw new PluginError({
      code: 'invalid-return',
      plugin: PLUGIN_NAME,
      message: 'the stored list of memory changes is not readable',
    });
  }
  const changes: StoredChange[] = [];
  for (const raw of parsed.changes as unknown[]) {
    const change = toChange(raw);
    const userId = (raw as { userId?: unknown } | null)?.userId;
    if (change !== undefined && isString(userId)) changes.push({ userId, ...change });
  }
  return { v: STORED_VERSION, agentId: parsed.agentId, changes };
}

/** This agent's list, or none when there is nothing stored for it. */
async function listFor(
  bus: HookBus,
  ctx: AgentContext,
  conversationId: string,
): Promise<StoredChange[]> {
  const stored = await readStored(bus, ctx, conversationId);
  return stored?.agentId === ctx.agentId ? stored.changes : [];
}

/**
 * Read the list, edit it, write it back, one writer at a time. Throws if it
 * can't. An `edit` that answers nothing writes nothing: the stored list may be
 * another agent's.
 */
async function rewrite(
  bus: HookBus,
  ctx: AgentContext,
  edit: (changes: StoredChange[]) => StoredChange[] | undefined,
): Promise<void> {
  const conversationId = conversationOf(ctx);
  if (!conversationId || !ctx.userId || !ctx.agentId || !hasStorage(bus)) {
    throw new PluginError({
      code: 'no-service',
      plugin: PLUGIN_NAME,
      message: 'a memory change needs storage, a conversation, a person and an agent',
    });
  }
  await inWriteOrder(bus, changesKey(conversationId), async () => {
    let changes: StoredChange[] = [];
    try {
      changes = await listFor(bus, ctx, conversationId);
    } catch (err) {
      // A list that can't be parsed is started over. A store that can't be
      // read is not: the write below would drop what it holds.
      if (!(err instanceof SyntaxError)) throw err;
    }
    const edited = edit(changes);
    if (edited === undefined) return;
    const next: StoredChanges = { v: STORED_VERSION, agentId: ctx.agentId, changes: edited };
    await bus.call<{ key: string; value: Uint8Array }, unknown>(STORAGE_SET_HOOK, ctx, {
      key: changesKey(conversationId),
      value: new TextEncoder().encode(JSON.stringify(next)),
    });
  });
}

/** The change as it will read back. Throws when any row of it would be lost. */
function checked(change: MemoryChange): MemoryChange {
  const out = toChange(change);
  if (
    out === undefined ||
    out.before.length !== change.before.length ||
    (change.after !== undefined && out.after === undefined)
  ) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'this memory change could not be read back',
    });
  }
  return out;
}

/** Write a change down. Throws when it can't, so the caller doesn't make it. */
export async function recordMemoryChange(
  bus: HookBus,
  ctx: AgentContext,
  change: MemoryChange,
): Promise<void> {
  const entry = { userId: ctx.userId, ...checked(change) };
  await rewrite(bus, ctx, (changes) => [...changes, entry].slice(-CHANGES_CAP));
}

/** Add what is there now to one of the caller's own changes. */
export async function updateMemoryChange(
  bus: HookBus,
  ctx: AgentContext,
  id: string,
  after: MemoryUsedStatement,
): Promise<void> {
  const mine = (c: StoredChange): boolean => c.id === id && c.userId === ctx.userId;
  await rewrite(bus, ctx, (changes) =>
    changes.some(mine)
      ? changes.map((c) => (mine(c) ? { userId: c.userId, ...checked({ ...c, after }) } : c))
      : undefined,
  );
}

/** Take one of the caller's own changes out: it did not happen. */
export async function removeMemoryChange(
  bus: HookBus,
  ctx: AgentContext,
  id: string,
): Promise<void> {
  await rewrite(bus, ctx, (changes) => {
    const left = changes.filter((c) => c.id !== id || c.userId !== ctx.userId);
    return left.length < changes.length ? left : undefined;
  });
}

/**
 * For the list's own upkeep once a change is made, or wasn't: a failure here is
 * logged, and doesn't undo what was done. Answers whether it worked.
 */
export async function quietly(ctx: AgentContext, upkeep: Promise<void>): Promise<boolean> {
  try {
    await upkeep;
    return true;
  } catch (err) {
    warn(ctx, 'changes', err);
    return false;
  }
}

/**
 * After a write that failed: the row it added all the same, if there is one
 * that wasn't there before and says what was to be saved.
 */
export function addedRow(
  before: readonly ExportFact[],
  now: readonly ExportFact[],
  wanted: { about: string; relation: string; value: string },
): ExportFact | undefined {
  const known = new Set(before.map((row) => row.id));
  return now.find(
    (row) =>
      !known.has(row.id) &&
      row.about === wanted.about &&
      row.relation === wanted.relation &&
      row.value === wanted.value,
  );
}

/** Where a change stands now, going by its rows. */
function since(
  change: MemoryChange,
  rows: ReadonlyMap<string, ExportFact>,
): { undone?: true; final?: true } {
  if (change.kind === 'forgot') {
    const found = change.before.map((s) => rows.get(s.id)).filter((row) => row !== undefined);
    if (found.some(isForgotten)) return {};
    // Back, and in effect. One that came back behind what was saved since is
    // history: nothing remembers it again.
    return found.some((row) => row.until === undefined) ? { undone: true } : { final: true };
  }
  const now = change.after && rows.get(change.after.id);
  if (now === undefined) return { final: true };
  if (change.kind === 'saved') {
    if (now.until === undefined) return {};
    // Its Undo is a Forget. Replaced, or marked never right, it was corrected.
    return isForgotten(now) ? { undone: true } : { final: true };
  }
  const old = rows.get(change.before[0]!.id);
  if (old === undefined) return { final: true };
  if (now.until === undefined) return {};
  return old.until === undefined ? { undone: true } : { final: true };
}

/**
 * The caller's own changes in one conversation, oldest first. Given a way to
 * read the rows, each is marked `undone` or `final`; rows are read only when
 * there is a change to look up.
 *
 * A list that can't be parsed reads as empty. If the rows can't be read the
 * changes come back unmarked: the page would rather show them than hide them.
 */
export async function readMemoryChanges(
  bus: HookBus,
  ctx: AgentContext,
  conversationId: string,
  readRows?: () => Promise<readonly ExportFact[]>,
): Promise<MemoryChange[]> {
  if (!hasStorage(bus)) return [];
  let stored: StoredChange[];
  try {
    stored = await listFor(bus, ctx, conversationId);
  } catch (err) {
    warn(ctx, 'changes', err);
    return [];
  }
  const mine = stored
    .filter((c) => c.userId === ctx.userId && c.erased !== true)
    .map(({ userId: _userId, ...change }) => change);
  if (mine.length === 0 || readRows === undefined) return mine;
  try {
    const rows = new Map((await readRows()).map((row) => [row.id, row]));
    return mine.map((change) => ({ ...change, ...since(change, rows) }));
  } catch (err) {
    warn(ctx, 'changes', err);
    return mine;
  }
}

/**
 * `snapshot` without what says the words of these rows, or `undefined` when
 * nothing in it does.
 */
function withoutRows(snapshot: Snapshot, ids: ReadonlySet<string>): Snapshot | undefined {
  const isErased = (row: unknown): boolean => isRecord(row) && isString(row.id) && ids.has(row.id);
  let changed = false;
  const changes = (snapshot.changes as unknown[]).flatMap((change) => {
    if (!isRecord(change)) return [change];
    const before = Array.isArray(change.before) ? (change.before as unknown[]) : [];
    if (!before.some(isErased) && !isErased(change.after)) return [change];
    changed = true;
    const { id, at, kind, userId } = change;
    return kind === 'forgot' ? [{ id, at, kind, userId, before: [], erased: true }] : [];
  });
  return changed ? { ...snapshot, changes } : undefined;
}

/** Take erased rows out of this agent's lists of changes, in every conversation. */
export async function dropFromChanges(
  bus: HookBus,
  ctx: AgentContext,
  agentId: string,
  ids: ReadonlySet<string>,
  sweep: SnapshotSweep = newSnapshotSweep(),
): Promise<void> {
  const kind = { prefix: CHANGES_PREFIX, versions: [STORED_VERSION], list: 'changes', agentId };
  await eachSnapshot(bus, ctx, kind, (snapshot) => withoutRows(snapshot, ids), sweep);
}

/** Delete every list of changes of an agent that is gone. */
export async function deleteChanges(
  bus: HookBus,
  ctx: AgentContext,
  agentId: string,
  sweep: SnapshotSweep = newSnapshotSweep(),
): Promise<void> {
  const kind = { prefix: CHANGES_PREFIX, versions: [STORED_VERSION], list: 'changes', agentId };
  await eachSnapshot(bus, ctx, kind, () => null, sweep);
}

/**
 * Everything forgotten in a conversation, for the pass that learns from it
 * afterwards, and nothing else: it doesn't ask who made an entry. That is one
 * person in every host we have, and were it ever another, their Forget must
 * hold too. Throws when the list can't be read, so that pass can wait.
 *
 * A list of the wrong shape or version throws every time. So that chat teaches
 * nothing any more, and each pass over it logs one warning. Better than
 * learning back what may be on it.
 */
export async function forgottenHere(
  bus: HookBus,
  ctx: AgentContext,
  conversationId: string,
): Promise<MemoryChange[]> {
  if (!hasStorage(bus)) return [];
  return (await listFor(bus, ctx, conversationId))
    .filter((c) => c.kind === 'forgot')
    .map(({ userId: _userId, ...change }) => change);
}

/**
 * The turns of a chat from after its newest Forget, undone or not. What came
 * before may be about what was forgotten, in words no rule can match: "The
 * Vespa would not start" says it too, and so does the message that asked. An
 * Undo doesn't make that message something to remember.
 *
 * The first reply after it is the one that did the forgetting, and is left out
 * too. A reply is stored when it is done, so if the person went on meanwhile,
 * their message comes before it. Of a turn with no time nothing says that it
 * came after, so it is left out.
 *
 * This compares two clocks: the database's, which stamps a turn, and the
 * host's, which stamps a Forget. With the database's ahead, by more than the
 * time between the message that asked and the Forget, that message is read.
 * With it behind, what was said right after the Forget is lost, for as long as
 * the two are apart. At the same moment counts as before the Forget.
 */
export function sinceLastForget<T extends DialogueTurn & { createdAt?: string }>(
  turns: readonly T[],
  forgets: readonly MemoryChange[],
): T[] {
  if (forgets.length === 0) return [...turns];
  const newest = Math.max(...forgets.map(({ at }) => Date.parse(at)));
  let replied = false;
  return turns
    .filter((turn) => Date.parse(turn.createdAt ?? '') > newest)
    .filter((turn, i, after) => {
      if (turn.role === 'user' && after[i - 1]?.role === 'assistant') replied = true;
      return turn.role === 'user' || replied;
    });
}

/**
 * The values forgotten in a conversation that are still forgotten, one memory
 * at a time. Not one whose own row is open again (Undo), and not one the person
 * had remembered again: since the Forget, a note or the person themselves put
 * the same value back where memory shows it. A row learned from a chat doesn't
 * count, because nobody asked for that one.
 */
export function stillForgotten(forgets: readonly MemoryChange[], rows: readonly ExportFact[]): string[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const hidden = retractedRementionRows(rows, rows);
  const saved = rows.filter((row) => row.until === undefined && row.provenance !== 'extracted' && !hidden.has(row));
  return forgets.flatMap(({ at, before }) =>
    before
      .filter((memory) => {
        const own = byId.get(memory.id);
        if (own !== undefined && !isForgotten(own)) return false;
        return !saved.some(
          (row) =>
            Date.parse(row.recordedAt) > Date.parse(at) &&
            row.about === memory.about &&
            (sameValue(row.value) === sameValue(memory.value) || isCopyOf(row, memory)),
        );
      })
      .map((memory) => memory.value),
  );
}

/**
 * What one pass may read, and what it may save of it. Two things count: what was
 * forgotten in this chat, and the things that were forgotten as a whole, anywhere
 * (`holds.ts`). Both functions read them afresh, because somebody can press Forget
 * while the model is reading. If that was in this chat, `savable` answers
 * `undefined`. Both throw when they can't tell, and then the pass waits: nothing
 * is saved, and the next one reads the same turns.
 */
export function heedForgets(
  forgets: () => Promise<readonly MemoryChange[]>,
  allRows: () => Promise<readonly ExportFact[]>,
  holds: () => Promise<Holds | undefined>,
): {
  readable: <T extends DialogueTurn & { createdAt?: string }>(turns: readonly T[]) => Promise<T[]>;
  savable: <S extends TwinCandidate>(statements: readonly S[]) => Promise<S[] | undefined>;
} {
  let known: ReadonlySet<string> = new Set();
  return {
    readable: async (turns) => {
      // Only `savable` needs the answer. But when this throws, no pass can save, so none should pay for a model call.
      await holds();
      const made = await forgets();
      known = new Set(made.map((change) => change.id));
      return sinceLastForget(turns, made);
    },
    savable: async (statements) => {
      const made = await forgets();
      // A new one: all the pass read came before it.
      if (made.some((change) => !known.has(change.id))) return undefined;
      const held = await holds();
      const free = statements.filter((s) => held === undefined || held.over(s).length === 0);
      if (made.length === 0) return free;
      const values = stillForgotten(made, await allRows());
      return free.filter((s) => !values.some((value) => oneWithinTheOther(s.value, value)));
    },
  };
}
