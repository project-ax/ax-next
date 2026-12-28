/**
 * TASK-628 — "Memories used" under an answer.
 *
 * `@ax/memory` returns receipts containing only evidence the model explicitly
 * selected with `memory_use`, not the broader search candidates. This module
 * associates those snapshots with answers in the transcript.
 *
 * ATTRIBUTION IS BY TIME. A receipt taken at `t` belongs to the exchange opened
 * by the last person turn at or before `t` (an exchange runs up to the next
 * person turn), and the memories go on the LAST `agent` | `steps` message of that
 * exchange — the answer the person actually reads. A receipt with no answer in
 * its exchange yet (the turn is still live) attaches to nothing; the thread
 * re-read at turn end picks it up.
 *
 * "Person turn" is decided by the thread, not re-derived here: `buildThread`
 * already decided which user-role turns carry the person's content (text or a
 * file) and emitted a `user` message for exactly those, with `id = turnId`. A
 * second copy of that rule here would be two definitions of one boundary.
 *
 * THE PAYLOAD IS ANOTHER PLUGIN'S (invariant 2 — no import from @ax/memory;
 * the types below are local and structural). Every statement field is checked
 * and copied one at a time, never spread, so nothing rides to the browser that
 * this file did not name.
 *
 * WHAT A REPLY CHANGED in memory comes off the same hook (`changes`) and goes on
 * the same message by the same rule: `at` is taken just before the change, so it
 * falls inside the exchange that made it. Its `id` goes to the browser, `at` doesn't.
 */
import type {
  MemoryChanged,
  MemoryUsed,
  MemoryUsedStatement,
  ThreadMessage,
} from '../lib/workspace-types.js';

/** The most statements one answer carries. */
export const MEMORY_USED_MAX_STATEMENTS = 100;

/** The slice of a stored turn attribution needs. */
export interface MemoryUsedTurn {
  turnId: string;
  role: string;
  createdAt: string;
}

/** One receipt as it arrives off the hook — statements still untrusted. */
export interface RecallReceiptLike {
  at: string;
  statements: readonly unknown[];
}

export interface RecallReceiptsReply {
  receipts: RecallReceiptLike[];
  /** Still untrusted, like the statements. */
  changes: readonly unknown[];
  visibility?: 'personal' | 'team';
}

const CLOSED_SINCE = new Set(['replaced', 'forgotten', 'retracted']);
const SAVED_BY = new Set(['person', 'agent']);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Validate the `memory:recall-receipts` reply. Returns `null` for a reply that
 * is not the documented shape at all; a malformed individual receipt is
 * dropped rather than sinking the rest.
 */
export function parseRecallReceiptsReply(reply: unknown): RecallReceiptsReply | null {
  if (!isRecord(reply) || !Array.isArray(reply.receipts)) return null;
  const receipts: RecallReceiptLike[] = [];
  for (const r of reply.receipts as unknown[]) {
    if (!isRecord(r)) continue;
    if (typeof r.at !== 'string' || !Array.isArray(r.statements)) continue;
    receipts.push({ at: r.at, statements: r.statements as unknown[] });
  }
  const v = reply.visibility;
  return {
    receipts,
    changes: Array.isArray(reply.changes) ? (reply.changes as unknown[]) : [],
    ...(v === 'personal' || v === 'team' ? { visibility: v } : {}),
  };
}

function toStatement(raw: unknown): MemoryUsedStatement | null {
  if (!isRecord(raw)) return null;
  const { id, about, relation, value, when } = raw;
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    typeof about !== 'string' ||
    typeof relation !== 'string' ||
    typeof value !== 'string' ||
    typeof when !== 'string'
  ) {
    return null;
  }
  const out: MemoryUsedStatement = { id, about, relation, value, when };
  if (typeof raw.until === 'string') out.until = raw.until;
  if (typeof raw.kind === 'string') out.kind = raw.kind;
  if (typeof raw.slot === 'string') out.slot = raw.slot;
  if (typeof raw.aboutText === 'string') out.aboutText = raw.aboutText;
  if (typeof raw.savedBy === 'string' && SAVED_BY.has(raw.savedBy)) {
    out.savedBy = raw.savedBy as 'person' | 'agent';
  }
  if (typeof raw.closedSince === 'string' && CLOSED_SINCE.has(raw.closedSince)) {
    out.closedSince = raw.closedSince as 'replaced' | 'forgotten' | 'retracted';
  }
  return out;
}

/**
 * One change, or `null` when it can't be used. A list is all or nothing: Undo
 * brings back everything a change took, so a shorter list would lie about it.
 */
function toChange(raw: unknown): MemoryChanged | null {
  if (!isRecord(raw)) return null;
  const { id, kind } = raw;
  if (typeof id !== 'string' || id.length === 0) return null;
  if (kind !== 'saved' && kind !== 'fixed' && kind !== 'forgot') return null;
  if (!Array.isArray(raw.before)) return null;
  const before: MemoryUsedStatement[] = [];
  for (const row of raw.before as unknown[]) {
    const s = toStatement(row);
    if (s === null) return null;
    before.push(s);
  }
  if (kind !== 'saved' && before.length === 0) return null;
  const out: MemoryChanged = { id, kind, before };
  if (kind !== 'forgot') {
    const after = toStatement(raw.after);
    if (after === null) return null;
    out.after = after;
  }
  if (raw.undone === true) out.undone = true;
  if (raw.final === true) out.final = true;
  return out;
}

/**
 * Return a copy of `thread` with `memoryUsed` set on each answer that had
 * recall receipts in its exchange, and `memoryChanged` on each that changed
 * memory. Messages with neither are returned untouched (same object).
 */
export function attachMemoryUsed(
  thread: readonly ThreadMessage[],
  turns: readonly MemoryUsedTurn[],
  receipts: readonly RecallReceiptLike[],
  visibility: 'personal' | 'team' | undefined,
  changes: readonly unknown[] = [],
): ThreadMessage[] {
  if (receipts.length === 0 && changes.length === 0) return [...thread];

  const personIds = new Set<string>();
  const answerIds = new Set<string>();
  for (const m of thread) {
    if (m.kind === 'user') personIds.add(m.id);
    else if (m.kind === 'agent' || m.kind === 'steps') answerIds.add(m.id);
  }

  /*
    Each person turn opens an exchange; the answer is the LAST assistant
    message whose turn falls before the next person turn. Turns are in
    conversation order (the event log's), which is the order that decides
    "last" — not their timestamps, which several turns can share.
  */
  const exchanges: Array<{ openedAt: number; answerId: string | null }> = [];
  for (const t of turns) {
    if (personIds.has(t.turnId)) {
      exchanges.push({ openedAt: Date.parse(t.createdAt), answerId: null });
    } else if (exchanges.length > 0 && answerIds.has(t.turnId)) {
      exchanges[exchanges.length - 1]!.answerId = t.turnId;
    }
  }

  /** Which answer something stamped `stamp` belongs to, if it has one yet. */
  const answerFor = (stamp: string): string | undefined => {
    const at = Date.parse(stamp);
    if (Number.isNaN(at)) return undefined;
    let target: (typeof exchanges)[number] | undefined;
    for (const ex of exchanges) {
      // An exchange whose opening instant is unreadable can never be chosen,
      // but it still ends the exchange before it.
      if (!Number.isNaN(ex.openedAt) && ex.openedAt <= at) target = ex;
    }
    return target?.answerId ?? undefined;
  };

  const byAnswer = new Map<string, { seen: Set<string>; statements: MemoryUsedStatement[] }>();
  for (const r of receipts) {
    const answerId = answerFor(r.at);
    if (answerId === undefined) continue;
    let acc = byAnswer.get(answerId);
    for (const raw of r.statements) {
      const s = toStatement(raw);
      if (s === null) continue;
      if (acc === undefined) {
        acc = { seen: new Set(), statements: [] };
        byAnswer.set(answerId, acc);
      }
      if (acc.seen.has(s.id)) continue;
      if (acc.statements.length >= MEMORY_USED_MAX_STATEMENTS) break;
      acc.seen.add(s.id);
      acc.statements.push(s);
    }
  }

  const changedBy = new Map<string, MemoryChanged[]>();
  for (const raw of changes) {
    if (!isRecord(raw) || typeof raw.at !== 'string') continue;
    const answerId = answerFor(raw.at);
    const change = toChange(raw);
    if (answerId === undefined || change === null) continue;
    const list = changedBy.get(answerId);
    if (list === undefined) changedBy.set(answerId, [change]);
    else list.push(change);
  }

  return thread.map((m) => {
    if (m.kind !== 'agent' && m.kind !== 'steps') return m;
    const acc = byAnswer.get(m.id);
    const memoryUsed: MemoryUsed | undefined =
      acc === undefined || acc.statements.length === 0
        ? undefined
        : { statements: acc.statements, ...(visibility !== undefined ? { visibility } : {}) };
    const memoryChanged = changedBy.get(m.id);
    if (memoryUsed === undefined && memoryChanged === undefined) return m;
    return {
      ...m,
      ...(memoryUsed !== undefined ? { memoryUsed } : {}),
      ...(memoryChanged !== undefined ? { memoryChanged } : {}),
    };
  });
}
