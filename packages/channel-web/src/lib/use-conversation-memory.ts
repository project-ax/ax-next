/**
 * What memory has picked up from ONE conversation, kept live — the state
 * behind the rail's "What I learned in this chat" block (TASK-627).
 *
 * Two reads, one list:
 *
 *   - the FEED, `recallMemory({ conversationId })` — the rows, with their
 *     text, that this person may see (owner-scoped even on a team agent);
 *   - the STREAM, `memoryEvents(conversationId)` — between-turn signals
 *     (extracting / recorded / paused / failed) carrying ids only.
 *
 * A `recorded` frame is a cue to re-read the feed, never a row by itself.
 * Whatever the re-read has that the list does not is one BATCH: it goes on
 * top, counts as unseen, and is announced once.
 *
 * WHY THIS IS A HOOK THAT `AgentView` OWNS, and not state inside the rail:
 * below `md` the rail is a `Sheet`, and its content is unmounted while the
 * sheet is shut. The "N new" count on the rail toggle and the announcement
 * both have to work exactly then, so the stream cannot live in that tree.
 *
 * FIXES ARE KEPT HERE TOO (TASK-643). A Fix can be saved from the rail or from
 * the "Memories used" list under an answer, and each surface has to show it
 * the moment it saves — the list by saying the row changed since that answer,
 * the rail by swapping the row for its fixed form. Before this, each surface
 * kept its own overlay, so a fix from the list left the rail showing the old
 * row until a reload. Now there is one ledger (`fixes`), written through
 * `recordFix` / `undoFix` by both surfaces, and the list reads it through
 * `MemoryFixesContext`, which `AgentView` provides.
 *
 * So is what was FORGOTTEN, wherever that was: settings, a list under a reply
 * (`recordForget`) or the rail itself (`forgetRow`).
 */
import { createContext, useCallback, useEffect, useRef, useState } from 'react';
import {
  workspaceApi,
  type FactMemoryStatement,
  type MemoryEventFrame,
} from './workspace-api';
import type { CorrectedMemory, MemoryChanged } from './workspace-types';

/** One listed memory, and which read brought it in. */
export interface LearnedRow {
  row: FactMemoryStatement;
  /** 0 = the first read. Every later batch counts up from 1. */
  batch: number;
  /** When a live batch landed (`Date.now()`); null for the first read. */
  arrivedAt: number | null;
}

/** A row as it is kept here: one that a Fix wrote knows the one it took the place of, which its Undo puts back. */
interface ListedRow extends LearnedRow {
  before?: ListedRow;
}

export type LearnedStatus =
  /** This workspace does not run facts memory (or the stream said 503). */
  | 'not-enabled'
  | 'loading'
  /** The list could not be read, or the live stream would not open. */
  | 'read-failed'
  | 'ready';

/**
 * A saved Fix: the row it closed (`row`), the row it wrote in its place (`id`,
 * `value`), and all it `saved`, which its Undo is sent.
 */
export interface SavedFix {
  row: FactMemoryStatement;
  id: string;
  value: string;
  saved: CorrectedMemory[];
}

/**
 * Corrects one memory. The server says what it saved, which isn't always word
 * for word what it was sent: it leaves out a label before the value.
 */
export async function saveFix(agentId: string, row: FactMemoryStatement, value: string): Promise<SavedFix> {
  const { saved } = await workspaceApi.correctMemory(agentId, { ids: [row.id], value });
  // For one memory the server saves one, and it never answers with none.
  const { id, value: said } = saved[0]!;
  return { row, id, value: said, saved };
}

/** The row a Fix wrote in the place of the one it closed. */
export type FixEntry = Pick<SavedFix, 'id' | 'value'>;

/** The fixes made on screen, and the only way to add or take one back. */
export interface MemoryFixes {
  /** Every row a Fix closed, by that row's id. */
  fixes: ReadonlyMap<string, FixEntry>;
  /** What was forgotten on screen, in settings too. The rail leaves it out, without restarting the feed. */
  forgotten?: ReadonlySet<string> | undefined;
  recordForget?: ((row: Pick<FactMemoryStatement, 'id'>) => void) | undefined;
  undoForget?: ((row: Pick<FactMemoryStatement, 'id'>) => void) | undefined;
  recordFix: (fix: SavedFix) => void;
  /** After a Fix's Undo worked: the closed row is back in effect. */
  undoFix: (fix: SavedFix) => void;
}

/**
 * The conversation's fixes, for a surface below `AgentView` ("Memories used"). Null
 * outside it — a list drawn on its own keeps a ledger of its own.
 */
export const MemoryFixesContext = createContext<MemoryFixes | null>(null);

/**
 * The ledger itself, with nothing else attached. `useConversationMemory`
 * builds on it; a "Memories used" with no `MemoryFixesContext` above it uses it alone.
 * It starts over whenever `resetKey` changes.
 */
export function useFixLedger(resetKey: string): MemoryFixes {
  const [fixes, setFixes] = useState<ReadonlyMap<string, FixEntry>>(() => new Map());
  const [forgotten, setForgotten] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    setFixes(new Map());
    setForgotten(new Set());
  }, [resetKey]);
  const recordForget = useCallback((row: Pick<FactMemoryStatement, 'id'>) => {
    setForgotten((ids) => new Set(ids).add(row.id));
  }, []);
  const undoForget = useCallback((row: Pick<FactMemoryStatement, 'id'>) => {
    setForgotten((ids) => {
      const next = new Set(ids);
      next.delete(row.id);
      return next;
    });
  }, []);
  const recordFix = useCallback((fix: SavedFix) => {
    setFixes((m) => new Map(m).set(fix.row.id, { id: fix.id, value: fix.value }));
  }, []);
  const undoFix = useCallback((fix: SavedFix) => {
    setFixes((m) => {
      if (!m.has(fix.row.id)) return m;
      const next = new Map(m);
      next.delete(fix.row.id);
      return next;
    });
  }, []);
  return { fixes, recordFix, undoFix, forgotten, recordForget, undoForget };
}

export interface ConversationMemory extends MemoryFixes {
  status: LearnedStatus;
  /** Newest batch first. */
  rows: LearnedRow[];
  extraction: 'ok' | 'paused';
  pass: 'idle' | 'extracting' | 'failed';
  /** Rows from live batches the person has not had on screen yet. */
  unseen: number;
  /** The latest batch's sentence; `seq` changes with every batch. */
  announcement: { text: string; seq: number } | null;
  markSeen: () => void;
  /** Start over: re-read the list and re-open the stream. */
  retry: () => void;
  /**
   * Keep a row listed whatever the feed says next — a row mid-Forget (its
   * receipt is drawn in its place), or one a Fix replaced (the fixed row is
   * a person's write with no conversation, so the feed no longer has it).
   */
  pin: (id: string) => void;
  /**
   * Swap a row for its fixed version, in place, and keep it listed. The
   * primitive under `recordFix`; a surface records a Fix through that, so the
   * other surfaces see it too.
   */
  replaceRow: (oldId: string, next: FactMemoryStatement) => void;
  /**
   * A Forget of the rail's own. The lists under the replies say it at once,
   * and the row stays listed, for its receipt to stand in its place, until
   * `removeRow`.
   */
  forgetRow: (row: FactMemoryStatement) => void;
  /** Take a row off the list (a Forget whose receipt has run out). */
  removeRow: (id: string) => void;
  /**
   * Read the list again, as nothing new, after what a reply changed in memory
   * or an Undo under it (`MemoryChanges`): the stream says nothing about
   * either. With those changes, as the chat has them now.
   */
  followChanges: (changes: readonly MemoryChanged[]) => void;
}

/** First reconnect delay after the stream ends; doubles up to the cap. */
export const RECONNECT_BASE_MS = 2_000;
const RECONNECT_CAP_MS = 30_000;

function newestFirst(a: FactMemoryStatement, b: FactMemoryStatement): number {
  return b.when.localeCompare(a.when);
}

export function useConversationMemory({
  agentId,
  conversationId,
  enabled,
  announce,
}: {
  agentId: string;
  /**
   * The conversation to follow. `null` = none yet (nothing said, so nothing
   * learned). `undefined` = not known yet: the block says it is checking.
   */
  conversationId: string | null | undefined;
  /** False when this workspace has no facts memory at all. */
  enabled: boolean;
  /** Builds the batch sentence — the words live in `memory-copy.ts`. */
  announce: (count: number) => string;
}): ConversationMemory {
  const [status, setStatus] = useState<LearnedStatus>(enabled ? 'loading' : 'not-enabled');
  const [rows, setRowsState] = useState<ListedRow[]>([]);
  const [extraction, setExtraction] = useState<'ok' | 'paused'>('ok');
  const [pass, setPass] = useState<'idle' | 'extracting' | 'failed'>('idle');
  const [unseen, setUnseen] = useState(0);
  const [announcement, setAnnouncement] = useState<{ text: string; seq: number } | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** The forgotten row that is still listed, for its receipt (`forgetRow`). */
  const [receiptFor, setReceiptFor] = useState<string | null>(null);

  // The list is reconciled against itself on every re-read, so it lives in a
  // ref as well; `setRows` keeps the two in step.
  const rowsRef = useRef<ListedRow[]>([]);
  const pinned = useRef(new Set<string>());
  const removed = useRef(new Set<string>());
  const batchSeq = useRef(0);
  /** Reads the list on screen again, as nothing new. */
  const rereadQuietly = useRef(() => {});
  const ledger = useFixLedger(`${agentId}\u0000${conversationId ?? ''}`);
  const { undoForget } = ledger;
  const hidden = useRef(ledger.forgotten);
  hidden.current = ledger.forgotten;
  const announceRef = useRef(announce);
  announceRef.current = announce;

  const setRows = useCallback((next: ListedRow[]) => {
    rowsRef.current = next;
    setRowsState(next);
  }, []);

  useEffect(() => {
    setRows([]);
    setUnseen(0);
    setAnnouncement(null);
    setExtraction('ok');
    setPass('idle');
    pinned.current = new Set();
    removed.current = new Set();
    batchSeq.current = 0;
    if (!enabled) {
      setStatus('not-enabled');
      return;
    }
    if (conversationId === undefined) {
      setStatus('loading');
      return;
    }
    if (conversationId === null) {
      // Nothing said yet, so nothing learned yet: an honest empty list.
      setStatus('ready');
      return;
    }
    setStatus('loading');

    const abort = new AbortController();
    let live = true;
    const alive = () => live && !abort.signal.aborted;
    /** The `status`, before it is drawn. */
    let now: LearnedStatus = 'loading';
    const become = (next: LearnedStatus) => {
      now = next;
      setStatus(next);
    };

    /**
     * Re-reads are serialized: two at once would count one batch twice. A
     * `quiet` one brings nothing new, and nothing at all to a list that isn't
     * `ready`: that one waits for its first read (`retry`).
     */
    let chain: Promise<boolean> = Promise.resolve(true);
    const reread = (as: 'first' | 'batch' | 'quiet'): Promise<boolean> => {
      chain = chain.then(async () => {
        if (!alive() || (as === 'quiet' && now !== 'ready')) return false;
        const wasHidden = hidden.current;
        let statements: FactMemoryStatement[];
        try {
          const page = await workspaceApi.recallMemory(agentId, { conversationId });
          statements = page.statements;
        } catch (e) {
          if (!alive()) return false;
          console.warn('[workspace] conversation memory read failed', e);
          // Only the FIRST read can make the list unknown. A background
          // re-read that blips leaves the rows already shown exactly as true
          // as they were; hiding them behind "can't show" would throw away
          // known-good memories over a transient error. The next batch or
          // reconnect re-reads anyway.
          if (as === 'first') become('read-failed');
          return false;
        }
        if (!alive()) return false;
        // Forgotten in settings before this read, and in effect in it: an Undo under a reply brought it back. From here
        // on the list goes by what is read.
        for (const row of statements) {
          if (wasHidden?.has(row.id) !== true) continue;
          pinned.current.delete(row.id);
          undoForget?.(row);
        }
        const fetched = statements.filter((s) => !removed.current.has(s.id));
        const byId = new Map(fetched.map((s) => [s.id, s]));
        const current = rowsRef.current;
        const known = new Set(current.map((r) => r.row.id));
        // Keep what is still there (with its latest text), and what is pinned.
        const kept = current
          .filter((r) => byId.has(r.row.id) || pinned.current.has(r.row.id))
          .map((r) => {
            const latest = byId.get(r.row.id);
            return latest === undefined ? r : { ...r, row: latest };
          });
        const fresh = fetched.filter((s) => !known.has(s.id)).sort(newestFirst);
        // Any whole read makes the list whole again, including after a
        // re-read that failed in between.
        if (as !== 'quiet') become('ready');
        if (as !== 'batch') {
          setRows([...kept, ...fresh.map((row) => ({ row, batch: 0, arrivedAt: null }))]);
          return true;
        }
        if (fresh.length === 0) {
          setRows(kept);
          return true;
        }
        batchSeq.current += 1;
        const batch = batchSeq.current;
        const at = Date.now();
        setRows([...fresh.map((row) => ({ row, batch, arrivedAt: at })), ...kept]);
        setUnseen((n) => n + fresh.length);
        setAnnouncement({ text: announceRef.current(fresh.length), seq: batch });
        return true;
      });
      return chain;
    };
    rereadQuietly.current = () => void reread('quiet');

    const onFrame = (f: MemoryEventFrame) => {
      if (!alive()) return;
      if (f.kind === 'status-unknown') return; // the list is still the list
      if (f.kind === 'status') {
        setExtraction(f.extraction);
        setPass(f.conversation);
        return;
      }
      switch (f.state) {
        case 'extracting':
          setPass('extracting');
          return;
        case 'paused':
          setExtraction('paused');
          setPass('idle');
          return;
        case 'failed':
          setPass('failed');
          return;
        case 'idle':
          setPass('idle');
          return;
        case 'recorded':
          setPass('idle');
          setExtraction('ok');
          void reread('batch');
          return;
      }
    };

    void (async () => {
      // A list we could not read is "unknown", and a live stream on top of
      // it would add rows to a list that is not the whole story.
      if (!(await reread('first'))) return;
      let delay = RECONNECT_BASE_MS;
      let first = true;
      while (alive()) {
        if (!first) {
          // Anything recorded while we were disconnected arrives as a batch.
          // A failed re-read here does NOT stop the loop: stream liveness is
          // not gated on one feed read, and the next recorded frame re-reads.
          await reread('batch');
          if (!alive()) return;
        }
        first = false;
        const opened = Date.now();
        const end = await workspaceApi.memoryEvents(conversationId, onFrame, abort.signal);
        if (!alive() || end === 'aborted') return;
        if (end === 'unavailable') {
          become('not-enabled');
          return;
        }
        if (end === 'failed') {
          become('read-failed');
          return;
        }
        // A stream that stayed up a while earns a fresh backoff.
        if (Date.now() - opened > RECONNECT_CAP_MS) delay = RECONNECT_BASE_MS;
        await new Promise((r) => setTimeout(r, delay));
        delay = Math.min(delay * 2, RECONNECT_CAP_MS);
      }
    })();

    return () => {
      live = false;
      abort.abort();
      rereadQuietly.current = () => {};
    };
  }, [agentId, conversationId, enabled, attempt, setRows, undoForget]);

  const markSeen = useCallback(() => setUnseen(0), []);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const pin = useCallback((id: string) => {
    pinned.current.add(id);
  }, []);
  const replaceRow = useCallback(
    (oldId: string, next: FactMemoryStatement) => {
      pinned.current.add(next.id);
      removed.current.add(oldId);
      setRows(rowsRef.current.map((r) => (r.row.id === oldId ? { ...r, row: next, before: r } : r)));
    },
    [setRows],
  );
  const removeRow = useCallback(
    (id: string) => {
      pinned.current.delete(id);
      removed.current.add(id);
      setRows(rowsRef.current.filter((r) => r.row.id !== id));
    },
    [setRows],
  );

  /*
    The ledger, plus what the rail does about it: a fixed row that is listed
    is swapped for its fixed form, and an Undo swaps it back. The rail's own
    copy of a row is what goes back ("Memories used" hands in the copy the answer was
    given, which is not the feed's), so the fixed row keeps it. One correction on the
    Memory page can take the place of several rows: each stays where it is, for its
    Undo, and only the first is shown.
    The ledger lasts as long as the conversation on screen, a retry included:
    a retry re-reads the list, it does not take back a saved fix.
  */
  const { recordFix: record, undoFix: unrecord } = ledger;
  const recordFix = useCallback(
    (fix: SavedFix) => {
      record(fix);
      const listed = rowsRef.current.find((r) => r.row.id === fix.row.id);
      if (listed === undefined) return;
      // As the server saved it: what a person says is theirs, and true from now.
      const saved = { id: fix.id, value: fix.value, savedBy: 'person', when: new Date().toISOString() } as const;
      replaceRow(fix.row.id, { ...listed.row, ...saved });
    },
    [record, replaceRow],
  );
  const undoFix = useCallback(
    (fix: SavedFix) => {
      unrecord(fix);
      if (!rowsRef.current.some((r) => r.row.id === fix.id)) return;
      // Kept until a read has it, and then as it is there.
      pinned.current.add(fix.row.id);
      removed.current.delete(fix.row.id);
      removed.current.add(fix.id);
      setRows(
        rowsRef.current.map((r) => {
          if (r.row.id !== fix.id) return r;
          const before = r.before ?? { ...r, row: fix.row };
          return before.row.id === fix.row.id ? before : r;
        }),
      );
    },
    [unrecord, setRows],
  );

  const { recordForget: hide } = ledger;
  const recordForget = useCallback((row: Pick<FactMemoryStatement, 'id'>) => {
    // Its receipt lives outside this list, in settings or under a reply. Keep
    // its learned row even when a recorded batch/reconnect stops returning the
    // forgotten memory, so Undo can reveal the same source/batch without
    // restarting the feed.
    if (rowsRef.current.some((r) => r.row.id === row.id)) pin(row.id);
    setReceiptFor((at) => (at === row.id ? null : at));
    hide?.(row);
  }, [hide, pin]);
  const forgetRow = useCallback((row: FactMemoryStatement) => {
    pin(row.id);
    setReceiptFor(row.id);
    hide?.(row);
  }, [hide, pin]);

  const followChanges = useCallback((changes: readonly MemoryChanged[]) => {
    // What the rail itself did to these memories doesn't hold any more, or the read couldn't bring one back or take one out.
    for (const { before, after, undone } of changes) {
      for (const row of before) (undone === true ? removed : pinned).current.delete(row.id);
      if (undone === true && after !== undefined) pinned.current.delete(after.id);
    }
    rereadQuietly.current();
  }, []);

  return {
    fixes: ledger.fixes,
    forgotten: ledger.forgotten,
    recordForget,
    undoForget,
    recordFix,
    undoFix,
    status,
    rows: rows.filter(
      ({ row: { id } }, i) => (id === receiptFor || !ledger.forgotten?.has(id)) && rows.findIndex((r) => r.row.id === id) === i,
    ),
    extraction,
    pass,
    unseen,
    announcement,
    markSeen,
    retry,
    pin,
    replaceRow,
    forgetRow,
    removeRow,
    followChanges,
  };
}
