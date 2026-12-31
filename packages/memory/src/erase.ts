import { makeAgentContext, PluginError, type AgentContext, type HookBus, type Logger } from '@ax/core';

import { deleteChanges, dropFromChanges } from './changes.js';
import type { ExportFact } from './export-render.js';
import { FACTS_SCAN_HOOK, scanFacts } from './facts-scan.js';
import {
  deleteNotes,
  hideFor,
  keepNote,
  NOTE_HOOKS,
  notedRows,
  removeNote,
} from './forgotten-notes.js';
import { STORAGE_GET_HOOK, STORAGE_SET_HOOK } from './incremental.js';
import { deletePagesDoc, dropFromPages } from './pages-doc.js';
import type { PagesWorker } from './pages-worker.js';
import { PLUGIN_NAME } from './plugin-name.js';
import { isForgotten, isRetracted } from './profile.js';
import { deleteReceipts, dropFromReceipts } from './recall-receipts.js';
import { newSnapshotSweep, STORAGE_DELETE_HOOK, STORAGE_LIST_PREFIX_HOOK, type SnapshotSweep } from './snapshots.js';
import { goneAlong, goneForGood, type Hide } from './twins.js';

/**
 * The daily sweep that erases forgotten memories for good.
 *
 * It deletes people's data and there is no undo, so it fails closed: whatever
 * can't be read stops that agent's turn before anything of theirs is erased.
 * The order is what makes a stop at any point safe: the note first, then the
 * snapshots, the Memory pages and the files, then the row. No row is gone
 * without its note. (That holds for one sweep at a time, on one host.) From the
 * files to the row it holds that agent's turn at them, so no export writes them
 * in between.
 *
 * It acts as no person and asks `agents:resolve` nothing. Nothing here logs a
 * memory's text, a key, or an error's message, which may quote one.
 */

export const KEEP_FORGOTTEN_DAYS = 30;

export const FACTS_ERASE_HOOK = 'memory:facts:erase';
export const AGENTS_LIST_IDS_HOOK = 'agents:list-ids';

export const ERASED_EVENT = 'memory_forgotten_erased';
export const ERASE_FAILED_EVENT = 'memory_erase_failed';
export const ERASE_SWEEP_EVENT = 'memory_erase_sweep';
export const ERASE_UNAVAILABLE_EVENT = 'memory_erase_unavailable';
export const DELETED_IGNORED_EVENT = 'memory_erase_agent_deleted_ignored';

/** When the first sweep ever ran. What was forgotten before gets its 30 days from then. */
const SINCE_KEY = 'memory:erase-since';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface EraseReport {
  agents: number;
  erased: number;
  failed: number;
}

/** The exported `/memory` files (`exporter.ts`), on a host that has them. */
export interface ExportFiles {
  clearing<T>(agentId: string, values: readonly string[], then: () => Promise<T>): Promise<T>;
  removeAgent(agentId: string): Promise<void>;
}

/** Each takes erased rows out of one kind of snapshot, or out of the Memory pages. */
const SNAPSHOT_DROPPERS: ReadonlyArray<
  (bus: HookBus, ctx: AgentContext, agentId: string, ids: ReadonlySet<string>, sweep: SnapshotSweep) => Promise<void>
> = [dropFromReceipts, dropFromChanges, dropFromPages];

/** For each running sweep, the agents deleted since it began. */
const running = new WeakMap<HookBus, Set<Set<string>>>();

/**
 * Deleted agents whose clean-up failed: the next sweep starts with them. Only
 * a delete puts one here, never an id missing from the list of agents. A
 * restart forgets them; the log names them.
 */
const unfinished = new WeakMap<HookBus, Set<string>>();

function contextFor(agentId: string, logger: Logger | undefined): AgentContext {
  return makeAgentContext({
    sessionId: 'memory-erase',
    agentId,
    userId: 'system',
    ...(logger === undefined ? {} : { logger }),
  });
}

function failed(ctx: AgentContext, bindings: { agentId?: string; stage: string }, err: unknown): void {
  ctx.logger.error(ERASE_FAILED_EVENT, { ...bindings, errorName: err instanceof Error ? err.name : typeof err });
}

function unreadable(message: string): PluginError {
  return new PluginError({ code: 'invalid-return', plugin: PLUGIN_NAME, message });
}

/** What this host lacks to erase anything. */
function missingToErase(bus: HookBus): string[] {
  return [...NOTE_HOOKS, FACTS_SCAN_HOOK, FACTS_ERASE_HOOK, AGENTS_LIST_IDS_HOOK].filter((hook) => !bus.hasService(hook));
}

async function storedSince(bus: HookBus, ctx: AgentContext): Promise<Uint8Array | undefined> {
  const out = await bus.call<{ key: string }, { value?: Uint8Array } | null | undefined>(STORAGE_GET_HOOK, ctx, {
    key: SINCE_KEY,
  });
  return out?.value ?? undefined;
}

/** When the first sweep ran, writing it down if this is the one. */
async function eraseSince(bus: HookBus, ctx: AgentContext, now: Date): Promise<number> {
  let value = await storedSince(bus, ctx);
  if (value === undefined) {
    await bus.call<{ key: string; value: Uint8Array }, unknown>(STORAGE_SET_HOOK, ctx, {
      key: SINCE_KEY,
      value: new TextEncoder().encode(now.toISOString()),
    });
    value = await storedSince(bus, ctx);
  }
  // Only the way we write it: a looser reading could put it years back.
  const text = value === undefined ? '' : new TextDecoder().decode(value);
  const at = Date.parse(text);
  if (!Number.isFinite(at) || new Date(at).toISOString() !== text) {
    throw unreadable('the time of the first sweep could not be read');
  }
  return at;
}

/** The agent's key for new notes. A new one only where there are no notes it could leave behind. */
async function keyForNotes(bus: HookBus, ctx: AgentContext): Promise<Hide> {
  const there = await hideFor(bus, ctx, { create: false });
  if (there !== undefined) return there;
  if ((await notedRows(bus, ctx)).length > 0) {
    throw unreadable('there are notes of forgotten memories and no key for them');
  }
  return (await hideFor(bus, ctx, { create: true }))!;
}

async function eraseIds(bus: HookBus, ctx: AgentContext, ids: string[]): Promise<Set<string>> {
  const out = await bus.call<{ ids: string[] }, { erased?: unknown } | null>(FACTS_ERASE_HOOK, ctx, { ids });
  if (!Array.isArray(out?.erased) || !out.erased.every((id) => typeof id === 'string')) {
    throw unreadable(`${FACTS_ERASE_HOOK} returned no erased list`);
  }
  return new Set(out.erased as string[]);
}

/** One agent's turn. Answers how many rows were erased; throws where it stopped. */
async function eraseAgent(
  bus: HookBus,
  ctx: AgentContext,
  times: { since: number; cutoff: number },
  snapshots: SnapshotSweep,
  files: ExportFiles | undefined,
  at: (stage: string) => void,
): Promise<number> {
  // A note stands in for a row that is gone. A sweep that stopped can leave one
  // whose row is still here, and Undo would then not be the end of it.
  at('old-notes');
  const noted = await notedRows(bus, ctx);
  let whole: ExportFact[] | undefined;
  if (noted.length > 0) {
    at('read');
    whole = await scanFacts(bus, ctx, {});
    const there = new Set(whole.map((row) => row.id));
    at('old-notes');
    for (const id of noted) if (there.has(id)) await removeNote(bus, ctx, id);
  }

  // From the one reading, when there is one: a second could disagree with it
  // about an Undo in between.
  at('scan');
  const due = (whole ?? (await scanFacts(bus, ctx, { retracted: true }))).filter(
    (row) => isForgotten(row) && Math.max(Date.parse(row.until!), times.since) <= times.cutoff,
  );
  if (due.length === 0) return 0;

  at('read');
  const rows = whole ?? (await scanFacts(bus, ctx, {}));
  const gone = goneForGood(rows, new Date(times.cutoff).toISOString());
  const ids = new Set(gone.map((row) => row.id));
  // Not the replaced copies: no check counted one while it was there. Nor did
  // the agent ask about one that went along with its correction.
  const takenBack = gone.filter((row) => isForgotten(row) || isRetracted(row));
  const along = goneAlong(rows);
  const toNote = takenBack.filter((row) => !along.has(row));

  const log = (erased: number, notes: number, waiting: number): void => {
    ctx.logger.info(ERASED_EVENT, { agentId: ctx.agentId, erased, notes, waiting });
  };
  const takeBack = async (which: readonly ExportFact[]): Promise<void> => {
    at('take-notes-back');
    for (const row of which) await removeNote(bus, ctx, row.id);
  };
  let erased = new Set<string>();
  let notes = 0;
  if (gone.length > 0) {
    at('notes');
    if (toNote.length > 0) {
      const hide = await keyForNotes(bus, ctx);
      for (const row of toNote) await keepNote(bus, ctx, row, hide);
    }
    at('snapshots');
    for (const drop of SNAPSHOT_DROPPERS) await drop(bus, ctx, ctx.agentId, ids, snapshots);
    // The store refuses open rows only, and an Undo can bring one back closed.
    // So look again just before the erase, and if one of them was undone, leave
    // the lot for the next sweep to work out.
    const eraseUnlessUndone = async (): Promise<Set<string> | undefined> => {
      at('recheck');
      const still = new Map((await scanFacts(bus, ctx, { retracted: true })).map((row) => [row.id, row.until]));
      if (takenBack.some((row) => still.get(row.id) !== row.until)) return undefined;
      at('erase');
      return eraseIds(bus, ctx, [...ids]);
    };
    at('files');
    const done =
      files === undefined
        ? await eraseUnlessUndone()
        : await files.clearing(ctx.agentId, gone.map((row) => row.value), eraseUnlessUndone);
    if (done === undefined) {
      await takeBack(toNote);
      log(0, 0, due.length);
      return 0;
    }
    erased = done;
    notes = toNote.filter((row) => erased.has(row.id)).length;
    // One that is still there was undone meanwhile: no note for it.
    await takeBack(toNote.filter((row) => !erased.has(row.id)));
  }
  log(erased.size, notes, due.filter((row) => !ids.has(row.id)).length);
  return erased.size;
}

/**
 * Everything memory keeps outside the facts store for an agent that is gone.
 * Never throws. Answers whether all of it went; if not, it is remembered.
 */
async function forgetAgent(
  bus: HookBus,
  ctx: AgentContext,
  agentId: string,
  files: ExportFiles | undefined,
  snapshots: SnapshotSweep,
): Promise<boolean> {
  const parts: Array<[stage: string, remove: () => Promise<void>]> = [];
  const canList = [STORAGE_LIST_PREFIX_HOOK, STORAGE_DELETE_HOOK, STORAGE_GET_HOOK, STORAGE_SET_HOOK];
  if (canList.every((hook) => bus.hasService(hook))) {
    // A listing of its own: the agent's last writes may be newer than the sweep's.
    const fresh: SnapshotSweep = { listed: new Map(), unreadable: snapshots.unreadable };
    parts.push(
      ['deleted-notes', () => deleteNotes(bus, ctx, agentId)],
      ['deleted-receipts', () => deleteReceipts(bus, ctx, agentId, fresh)],
      ['deleted-changes', () => deleteChanges(bus, ctx, agentId, fresh)],
      ['deleted-pages', () => deletePagesDoc(bus, ctx, agentId)],
    );
  }
  if (files !== undefined) parts.push(['deleted-files', () => files.removeAgent(agentId)]);

  let done = true;
  for (const [stage, remove] of parts) {
    try {
      await remove();
    } catch (err) {
      done = false;
      failed(ctx, { agentId, stage }, err);
    }
  }
  const left = unfinished.get(bus) ?? new Set<string>();
  unfinished.set(bus, left);
  if (done) left.delete(agentId);
  else left.add(agentId);
  return done;
}

function logUnreadable(ctx: AgentContext, snapshots: SnapshotSweep): void {
  if (snapshots.unreadable.size > 0) {
    ctx.logger.error(ERASE_FAILED_EVENT, { stage: 'snapshot', errorName: 'UnreadableSnapshot' });
  }
}

/**
 * The `agents:deleted` subscriber. The payload is another plugin's, and its
 * `ctx` is whoever asked for the delete. Never throws.
 */
export async function forgetDeletedAgent(
  bus: HookBus,
  ctx: AgentContext,
  payload: unknown,
  worker: Pick<PagesWorker, 'drop'>,
  files?: ExportFiles,
): Promise<void> {
  const agentId = (payload as { agentId?: unknown } | null | undefined)?.agentId;
  if (typeof agentId !== 'string' || agentId === '') {
    ctx.logger.warn(DELETED_IGNORED_EVENT, { reason: 'the payload has no non-empty string agentId' });
    return;
  }
  // Before anything is awaited: a running sweep cleans up again after its turn
  // with this agent. The delete doesn't wait for that turn, only for its last
  // part: removing the files waits while the sweep clears them and erases.
  for (const deleted of running.get(bus) ?? []) deleted.add(agentId);
  // As early: a pass that began after the document is deleted would write a new one.
  worker.drop(agentId);
  const snapshots = newSnapshotSweep();
  const own = contextFor(agentId, ctx.logger);
  await forgetAgent(bus, own, agentId, files, snapshots);
  logUnreadable(own, snapshots);
}

/**
 * One sweep over every agent. Never throws: an agent that fails is logged,
 * counted, and tried again next time. Once `stopped` answers true it finishes
 * the agent it is at and starts no other.
 */
export async function eraseForgotten(
  bus: HookBus,
  deps: { now: () => Date; logger?: Logger; stopped?: () => boolean; files?: ExportFiles },
): Promise<EraseReport> {
  const report: EraseReport = { agents: 0, erased: 0, failed: 0 };
  const snapshots = newSnapshotSweep();
  for (const agentId of [...(unfinished.get(bus) ?? [])]) {
    if (deps.stopped?.()) break;
    const agentCtx = contextFor(agentId, deps.logger);
    if (!(await forgetAgent(bus, agentCtx, agentId, deps.files, snapshots))) report.failed += 1;
  }
  const ctx = contextFor(PLUGIN_NAME, deps.logger);
  const missing = missingToErase(bus);
  if (missing.length > 0) {
    // Each time: the page goes on saying that what is forgotten gets erased.
    ctx.logger.warn(ERASE_UNAVAILABLE_EVENT, { missing });
    logUnreadable(ctx, snapshots);
    return report;
  }
  const deleted = new Set<string>();
  const sweeps = running.get(bus) ?? new Set<Set<string>>();
  running.set(bus, sweeps.add(deleted));
  let stage = 'since';
  let cutShort = false;
  try {
    const now = deps.now();
    const times = { since: await eraseSince(bus, ctx, now), cutoff: now.getTime() - KEEP_FORGOTTEN_DAYS * DAY_MS };
    stage = 'agents';
    const out = await bus.call<object, { agentIds?: unknown } | null>(AGENTS_LIST_IDS_HOOK, ctx, {});
    if (!Array.isArray(out?.agentIds) || !out.agentIds.every((id) => typeof id === 'string' && id !== '')) {
      throw unreadable(`${AGENTS_LIST_IDS_HOOK} returned no agent ids`);
    }
    for (const agentId of new Set(out.agentIds as string[])) {
      if (deps.stopped?.()) {
        cutShort = true;
        break;
      }
      report.agents += 1;
      const agentCtx = contextFor(agentId, deps.logger);
      let at = 'old-notes';
      try {
        report.erased += await eraseAgent(bus, agentCtx, times, snapshots, deps.files, (next) => {
          at = next;
        });
      } catch (err) {
        report.failed += 1;
        failed(agentCtx, { agentId, stage: at }, err);
      }
      if (deleted.has(agentId) && !(await forgetAgent(bus, agentCtx, agentId, deps.files, snapshots))) {
        report.failed += 1;
      }
    }
  } catch (err) {
    report.failed += 1;
    failed(ctx, { stage }, err);
  } finally {
    sweeps.delete(deleted);
  }
  report.failed += snapshots.unreadable.size;
  logUnreadable(ctx, snapshots);
  ctx.logger.info(ERASE_SWEEP_EVENT, { ...report, ...(cutShort ? { stopped: true } : {}) });
  return report;
}
