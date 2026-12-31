/**
 * The pieces every memory-correction surface shares: the Fix dialog, the
 * Forget dialog, and the receipt that follows either one.
 *
 * They live outside `FactsMemory` so the rail's "What I learned in this chat"
 * block and "Memories used" under a reply can offer the same Fix and Forget with the
 * same words and the same receipt, instead of growing their own. The words
 * themselves are in `memory-copy.ts`; nothing in this file spells one out.
 *
 * WHY UNDO UN-FORGETS. Undo calls `memory:unforget` (TASK-630), which puts
 * the SAME row back with the provenance it had. It used to re-save the
 * subject, relation and value as the person who pressed Undo — and a
 * person-saved row outranks newer values the agent learned, so one Undo
 * silently changed which fact the profile shows. The forget itself is never
 * deferred to make Undo cheaper; a person who asks us to forget something
 * and closes the tab has had it forgotten.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefCallback,
  type RefObject,
} from 'react';
import { Announcer, Button, ConfirmAction, FormDialog, Inline, Notice, Text, TextField, toast } from '@project-ax/ui';
import { afterDialogCloses } from '@/lib/focus-after-removal';
import { takeResolutionFocus } from '@/lib/consent-focus';
import { saveFix, type SavedFix } from '@/lib/use-conversation-memory';
import { workspaceApi, type FactMemoryStatement } from '@/lib/workspace-api';
import { UNDO_WINDOW_MS } from '@/lib/workspace-types';
import {
  MEMORY_FIX_FIELD_LABEL,
  MEMORY_FIX_SAVE,
  MEMORY_FIX_SAVE_FAILED,
  MEMORY_FIX_TITLE,
  MEMORY_FIX_UNDO_FAILED,
  MEMORY_FIX_UNDONE,
  MEMORY_FORGET,
  MEMORY_FORGET_FAILED,
  MEMORY_FORGET_TITLE,
  MEMORY_FORGOTTEN,
  MEMORY_RESTORED,
  MEMORY_UNDO,
  MEMORY_UNDO_FAILED,
  MEMORY_UNDO_RETRY,
  MEMORY_UPDATED,
  memoryFixHelper,
  memoryForgetHelper,
  memoryUndoFixLabel,
  memoryUndoLabel,
  memoryUndoSecondsLeft,
  memoryUndoTime,
  type MemoryVisibility,
} from './memory-copy';
import { memoryText } from './memory-text';

/**
 * The receipt's two landing places, owned by `useMemoryReceipt` and handed to
 * the `MemoryReceipt` it draws (and to the dialogs, for `outcomeLine`).
 */
export interface MemoryLandings {
  /** The receipt's Notice: whether the receipt holds focus, and where the retry button is. */
  receipt: RefObject<HTMLDivElement | null>;
  /** The "Forgotten" / "Updated." line a save lands on (TASK-644). */
  outcomeLine: RefObject<HTMLElement | null>;
}

/**
 * Where keyboard focus goes when a Fix or Forget dialog closes (TASK-644).
 *
 * THE BUG. The dialogs are opened from state, so the dialog shell
 * hands focus back to the button that opened them —
 * which is right for Cancel and Escape, where that button is still there. A
 * SAVE takes it away: "Memories used" swaps the row's Fix for a badge, the rail
 * re-keys the row to the fixed memory's new id (or, on Forget, draws the
 * receipt in its place), and the Memory tab re-reads its list. The opener is
 * detached by the time the dialog closes, and focus fell to `<body>` — with a
 * ten-second Undo that is then a blind crawl away.
 *
 * WHERE IT LANDS: on the receipt's outcome line, not on Undo — the same call
 * the approval cards made (`consent-focus.ts`, TASK-427). Focus on Undo would
 * leave the key that just said "save" or "forget" one repeat away from taking
 * it back. The outcome line is inert (`tabIndex={-1}`), a screen reader reads
 * what happened, and Undo is the very next Tab stop.
 *
 * Only a close that FOLLOWS a save lands there — `arm()` is called just
 * before `onSaved` / `onForgotten`. Any other close (Cancel, Escape, a click
 * outside) is left to the opener restore. And if the surface drew no outcome
 * line (the ref is empty), this steps aside rather than guess.
 *
 * `outcomeLine` is the receipt's outcome line; a surface draws at most one
 * receipt at a time.
 */
export function useLandOnOutcome(outcomeLine: RefObject<HTMLElement | null> | undefined) {
  const armed = useRef(false);
  const arm = useCallback(() => {
    armed.current = true;
  }, []);
  const disarm = useCallback(() => {
    armed.current = false;
  }, []);
  // Run once the dialog has closed and focus has gone back to the opener: a save took the opener away, so the landing
  // goes to the receipt's outcome line instead (FormDialog's `onClosed`, or `afterDialogCloses` for ConfirmAction).
  const landNow = useCallback(() => {
    if (!armed.current) return;
    armed.current = false;
    const line = outcomeLine?.current;
    if (line != null && line.isConnected) takeResolutionFocus(line);
  }, [outcomeLine]);
  return { arm, disarm, landNow };
}

export function MemoryFixDialog({
  target,
  agentId,
  visibility,
  onClose,
  onSaved,
  outcomeLine,
}: {
  target: FactMemoryStatement | null;
  agentId: string;
  visibility: MemoryVisibility;
  onClose: () => void;
  /**
   * The receipt's outcome line, `useMemoryReceipt().landings.outcomeLine`:
   * focus lands there once a save closes the dialog (TASK-644).
   */
  outcomeLine?: RefObject<HTMLElement | null>;
  /**
   * Called once the fix is saved. It wrote a NEW row and closed the old one,
   * so a surface that keeps the row on screen (the rail block, TASK-627) needs
   * the new one to redraw it; the Memory tab just re-reads.
   */
  onSaved: (fix: SavedFix) => void;
}) {
  const [value, setValue] = useState('');
  const land = useLandOnOutcome(outcomeLine);
  const { disarm } = land;

  useEffect(() => {
    if (target !== null) {
      setValue(target.value);
      disarm();
    }
  }, [target, disarm]);

  async function save() {
    if (target === null) return;
    const fix = await saveFix(agentId, target, value);
    // Armed before the close: the landing runs from `onClosed`, once focus has gone back to the (by then detached) opener.
    land.arm();
    onSaved(fix);
  }

  return (
    <FormDialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="md"
      title={MEMORY_FIX_TITLE}
      description={memoryFixHelper(visibility)}
      submitLabel={MEMORY_FIX_SAVE}
      submitDisabled={value.trim() === ''}
      onSubmit={save}
      errorMessage={() => MEMORY_FIX_SAVE_FAILED}
      onClosed={land.landNow}
    >
      <TextField label={MEMORY_FIX_FIELD_LABEL} value={value} onChange={setValue} />
    </FormDialog>
  );
}

export function MemoryForgetDialog({
  target,
  agentId,
  visibility,
  onClose,
  onForgotten,
  outcomeLine,
}: {
  target: FactMemoryStatement | null;
  agentId: string;
  visibility: MemoryVisibility;
  onClose: () => void;
  /** Called with the row that is now forgotten, so the caller can offer Undo. */
  onForgotten: (row: FactMemoryStatement) => void;
  /**
   * The receipt's outcome line, `useMemoryReceipt().landings.outcomeLine`:
   * focus lands there once a save closes the dialog (TASK-644).
   */
  outcomeLine?: RefObject<HTMLElement | null>;
}) {
  const land = useLandOnOutcome(outcomeLine);
  const { disarm, landNow } = land;

  useEffect(() => {
    if (target !== null) disarm();
  }, [target, disarm]);

  async function forget() {
    if (target === null) return;
    await workspaceApi.forgetMemory(agentId, [target.id]);
    land.arm();
    onForgotten(target);
    // The row, and the button that opened this, leave with the forget; focus lands on the receipt's outcome
    // line (TASK-644) once the confirmation has closed.
    afterDialogCloses(landNow);
  }

  return (
    <ConfirmAction
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={MEMORY_FORGET_TITLE}
      description={`${target === null ? '' : `“${memoryText(target)}” — `}${memoryForgetHelper(visibility)}`}
      confirmLabel={MEMORY_FORGET}
      errorMessage={() => MEMORY_FORGET_FAILED}
      onConfirm={forget}
    />
  );
}

/**
 * What just happened to a memory. One at a time: a new correction replaces the
 * previous receipt, the way a second approval replaces the first one's toast.
 */
export type MemoryReceiptState =
  | { kind: 'forgotten'; row: FactMemoryStatement; since: number; status: 'idle' | 'undoing' }
  | { kind: 'undo-failed'; row: FactMemoryStatement; status: 'idle' | 'undoing' }
  | { kind: 'updated'; fix: SavedFix; since: number; status: 'idle' | 'undoing' }
  | { kind: 'fix-undo-failed'; fix: SavedFix; status: 'idle' | 'undoing' }
  | { kind: 'restored'; rowId: string; since: number }
  | { kind: 'fix-undone'; rowId: string; since: number };

/**
 * Where focus should go once the receipt it was in changes (TASK-651): the
 * first of `rows` that is drawn, else the failed Undo's "Try again" (`retry`),
 * else the list heading. `wait` keeps watching for the row after parking on
 * the heading, for a surface that re-reads its list before drawing it.
 */
interface Landing {
  rows: string[];
  retry: boolean;
  wait: boolean;
}

/**
 * How long a landing waits for its row to be drawn (the Memory tab re-reads
 * its list after an Undo). Past this, focus stays on the heading.
 */
const LAND_WAIT_MS = 5_000;

/**
 * The first of `ids` that is drawn, and of its drawn copies the first in
 * document order (one id can be drawn twice: "Memories used" lists what an
 * answer used, repeats and all).
 */
function firstDrawn(drawn: ReadonlyMap<string, ReadonlySet<HTMLElement>>, ids: readonly string[]): HTMLElement | null {
  for (const id of ids) {
    const live = [...(drawn.get(id) ?? [])].filter((el) => el.isConnected);
    if (live.length > 0)
      return live.reduce((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING ? b : a));
  }
  return null;
}

/** The rows a receipt that runs out while it has focus hands focus to. */
function rowsAfterExpiry(r: MemoryReceiptState, keepsForgotten: boolean): string[] {
  switch (r.kind) {
    // A forgotten row leaves the list with its receipt: nothing to land on. Unless the list keeps it.
    case 'forgotten':
    case 'undo-failed':
      return keepsForgotten ? [r.row.id] : [];
    // The fixed row, under its new id (rail, Memory tab) or its old one ("Memories used").
    case 'updated':
    case 'fix-undo-failed':
      return [r.fix.id, r.fix.row.id];
    case 'restored':
    case 'fix-undone':
      return [r.rowId];
  }
}

/** The receipts that wait for a person (a retry) rather than for the clock. */
function isUndoFailed(
  r: MemoryReceiptState,
): r is Extract<MemoryReceiptState, { kind: 'undo-failed' | 'fix-undo-failed' }> {
  return r.kind === 'undo-failed' || r.kind === 'fix-undo-failed';
}

/**
 * Says on the page that an Undo didn't work, unless the list is in sight: that
 * says it too, with a way to try again. Whoever closed it believes that it was
 * undone. Opened again, the list takes over.
 */
export function useSayUndoFailed(isInSight: boolean): (said: string) => void {
  const inSight = useRef(false);
  /** The failures said on the page. */
  const failures = useRef<string[]>([]);
  useEffect(() => {
    inSight.current = isInSight;
    if (isInSight) failures.current.splice(0).forEach((id) => toast.dismiss(id));
    return () => {
      inSight.current = false;
    };
  }, [isInSight]);
  return useCallback((title: string) => {
    if (!inSight.current) failures.current.push(toast.show({ title, tone: 'danger' }));
  }, []);
}

/**
 * The receipt and its clock, for a surface that offers Fix and Forget.
 *
 * `onChanged` runs after any write that changed what is in memory (either
 * Undo), so the surface can re-read. `onFixUndone` runs once a Fix's Undo has
 * worked, for a surface that keeps rows on screen itself (the rail block, the
 * list under a reply) and has to put the old row back by hand, and
 * `onForgetUndone` once a Forget's has. `element` is the receipt
 * drawn for the Memory tab (pinned to the bottom of the scroll area); a
 * surface with other room — the rail, a popover — renders
 * `MemoryReceipt` itself from `receipt`, `now`, `undo`, `undoFix` and
 * `landings`. Every surface registers each row's words with `rowRef(id)`.
 *
 * WHY A FIX'S UNDO UN-CORRECTS (TASK-634). A Fix wrote a new row and closed
 * the old one. Undo calls `memory:uncorrect`, which retracts the new row and
 * re-opens the old one as it was — not a second Fix back to the old value,
 * which would re-save it as the person who pressed Undo.
 */
export function useMemoryReceipt(
  agentId: string,
  onChanged: () => void,
  options?: {
    onFixUndone?: (fix: SavedFix) => void;
    onForgetUndone?: (row: FactMemoryStatement) => void;
    /** Runs when an Undo didn't work, also if the surface has gone by then, with what there is to say. */
    onUndoFailed?: (said: string) => void;
    /** The list keeps a forgotten row, and says so on it: focus lands there once the receipt runs out. */
    keepsForgotten?: boolean;
    /**
     * The surface's list heading (TASK-651): where focus lands when the
     * receipt holds focus and goes away under it — an Undo, or its ten seconds
     * running out — and the row it was about is gone or not drawn yet. The row
     * itself, when drawn, comes first: each row's words register through
     * `rowRef(id)`. Pass a stable ref (`useRef`): it is a layout-effect
     * dependency, so a new object each render would re-run the landing early.
     */
    heading?: RefObject<HTMLElement | null>;
  },
) {
  const [receipt, setReceipt] = useState<MemoryReceiptState | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const onFixUndone = options?.onFixUndone;
  const onForgetUndone = options?.onForgetUndone;
  const onUndoFailed = options?.onUndoFailed;
  const keepsForgotten = options?.keepsForgotten ?? false;
  const headingRef = options?.heading;

  /*
    WHERE FOCUS GOES WHEN THE RECEIPT GOES (TASK-651). TASK-644 put focus on
    the receipt once a dialog saves; the receipt then leaves on its own — Undo
    swaps it for "Remembered again." (and drops the button that had focus), or
    its window runs out — and focus fell to `<body>`. So whether the receipt
    holds focus is read at the moment it is about to change (on the press, or
    on the tick that ends it), and the landing runs in the commit that draws
    what replaced it.

    Every place it can land is held by ref, not looked up in the page: the
    receipt's Notice (`landings.receipt`, which also holds the failed Undo's
    "Try again"), its outcome line (`landings.outcomeLine`), each row's words
    (`rowRef(id)`) and the list heading (`heading`). The order is the row, then
    "Try again", then the heading; a surface that re-reads its list after an
    Undo has focus wait on the heading, and the row takes it as it attaches.

    Only a receipt that HOLDS focus moves it. One that runs out while the
    person is somewhere else leaves them there: moving focus nobody asked to
    move is the focus theft `useResolutionFocus`'s arming avoids.
  */
  const landing = useRef<Landing | null>(null);
  const receiptBox = useRef<HTMLDivElement | null>(null);
  const outcomeLine = useRef<HTMLElement | null>(null);
  const landings = useMemo<MemoryLandings>(() => ({ receipt: receiptBox, outcomeLine }), []);

  // The rows drawn now, by id: each row's words register through `rowRef(id)`. One id can be drawn twice (the
  // list under a reply keys its rows by index for that), so each id holds a set. A re-read row that arrives while focus
  // waits on the heading takes focus as it attaches.
  const rows = useRef(new Map<string, Set<HTMLElement>>());
  const rowRefs = useRef(new Map<string, RefCallback<HTMLElement>>());
  const waiting = useRef<{ ids: readonly string[]; heading: HTMLElement; until: number } | null>(null);
  const rowRef = useCallback((id: string): RefCallback<HTMLElement> => {
    let ref = rowRefs.current.get(id);
    if (ref === undefined) {
      ref = (el: HTMLElement | null) => {
        // React 19 calls the returned cleanup on detach, not the ref with null; `undefined` keeps noImplicitReturns happy.
        if (el === null) return undefined;
        let drawn = rows.current.get(id);
        if (drawn === undefined) rows.current.set(id, (drawn = new Set()));
        drawn.add(el);
        const w = waiting.current;
        if (w !== null && w.ids.includes(id)) {
          waiting.current = null;
          // Only if the person is still waiting on the heading, never from wherever they have gone since.
          if (Date.now() <= w.until && document.activeElement === w.heading) takeResolutionFocus(el);
        }
        return () => {
          drawn.delete(el);
          if (drawn.size === 0 && rows.current.get(id) === drawn) rows.current.delete(id);
        };
      };
      rowRefs.current.set(id, ref);
    }
    return ref;
  }, []);
  const holdsFocus = useCallback((): boolean => {
    const active = document.activeElement;
    return active instanceof HTMLElement && (receiptBox.current?.contains(active) ?? false);
  }, []);

  useLayoutEffect(() => {
    const plan = landing.current;
    landing.current = null;
    if (plan === null) return;
    waiting.current = null;
    const row = firstDrawn(rows.current, plan.rows);
    if (row !== null) {
      takeResolutionFocus(row);
      return;
    }
    if (plan.retry) {
      // The failure Notice's one button: its action, "Try again".
      const retry = receiptBox.current?.querySelector<HTMLElement>('button') ?? null;
      if (retry !== null) {
        takeResolutionFocus(retry);
        return;
      }
    }
    const heading = headingRef?.current ?? null;
    takeResolutionFocus(heading);
    if (!plan.wait || heading === null || plan.rows.length === 0) return;
    // The row is on its way (a re-read): it takes focus as it attaches (`rowRef`), for the next five seconds.
    waiting.current = { ids: plan.rows, heading, until: Date.now() + LAND_WAIT_MS };
  }, [receipt, headingRef]);
  useEffect(
    () => () => {
      waiting.current = null;
    },
    [],
  );

  const timed = receipt !== null && !isUndoFailed(receipt);
  useEffect(() => {
    if (!timed) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [timed, receipt]);

  // The offer ends on the clock, not on the next render that happens to look.
  useEffect(() => {
    if (receipt === null || isUndoFailed(receipt)) return;
    if (
      (receipt.kind === 'forgotten' || receipt.kind === 'updated') &&
      receipt.status === 'undoing'
    ) {
      return;
    }
    if (now - receipt.since >= UNDO_WINDOW_MS) {
      if (holdsFocus()) {
        landing.current = { rows: rowsAfterExpiry(receipt, keepsForgotten), retry: false, wait: false };
      }
      setReceipt(null);
    }
  }, [receipt, now, holdsFocus, keepsForgotten]);

  // Every receipt starts its clock and `now` together, so its first paint never
  // counts from a stale `now` (it would read "73s" for a frame).
  const start = useCallback((next: (at: number) => MemoryReceiptState) => {
    const at = Date.now();
    setNow(at);
    setReceipt(next(at));
  }, []);

  const forgotten = useCallback(
    (row: FactMemoryStatement) =>
      start((since) => ({ kind: 'forgotten', row, since, status: 'idle' })),
    [start],
  );
  const updated = useCallback(
    (fix: SavedFix) => start((since) => ({ kind: 'updated', fix, since, status: 'idle' })),
    [start],
  );

  /*
    Where an Undo sends focus, read when it is PRESSED — the button is still
    there then; it is disabled while the write is out and gone once the
    receipt changes. It worked: the row it gave back (waiting for it, on a
    surface that re-reads). It failed: "Try again".
  */
  const landAfterUndo = useCallback(
    (held: boolean, rowId: string, ok: boolean) => {
      if (!held) return;
      landing.current = ok
        ? { rows: [rowId], retry: false, wait: true }
        : { rows: [], retry: true, wait: false };
    },
    [],
  );

  const undo = useCallback(
    async (row: FactMemoryStatement) => {
      const held = holdsFocus();
      setReceipt((r) =>
        r !== null && (r.kind === 'forgotten' || r.kind === 'undo-failed')
          ? { ...r, status: 'undoing' }
          : r,
      );
      try {
        // An empty `restored` means the row wasn't forgotten any more: a retry
        // after a lost response, a second tab. It is in effect then, as the
        // receipt says. (Not so if it was replaced, and the Forget took only a
        // newer memory that said the same. The answer doesn't tell.)
        await workspaceApi.unforgetMemory(agentId, [row.id]);
        landAfterUndo(held, row.id, true);
        start((since) => ({ kind: 'restored', rowId: row.id, since }));
        onForgetUndone?.(row);
        onChanged();
      } catch {
        landAfterUndo(held, row.id, false);
        setReceipt({ kind: 'undo-failed', row, status: 'idle' });
        onUndoFailed?.(MEMORY_UNDO_FAILED);
      }
    },
    [agentId, onChanged, onForgetUndone, onUndoFailed, start, holdsFocus, landAfterUndo],
  );

  const undoFix = useCallback(
    async (fix: SavedFix) => {
      const held = holdsFocus();
      setReceipt((r) =>
        r !== null && (r.kind === 'updated' || r.kind === 'fix-undo-failed')
          ? { ...r, status: 'undoing' }
          : r,
      );
      try {
        // `undone: false` means the fix was already taken back (a retry after
        // a lost response) — the old row IS in effect, so the receipt says so.
        await workspaceApi.uncorrectMemory(agentId, { saved: fix.saved });
        landAfterUndo(held, fix.row.id, true);
        start((since) => ({ kind: 'fix-undone', rowId: fix.row.id, since }));
        onFixUndone?.(fix);
        onChanged();
      } catch {
        landAfterUndo(held, fix.row.id, false);
        setReceipt({ kind: 'fix-undo-failed', fix, status: 'idle' });
        onUndoFailed?.(MEMORY_FIX_UNDO_FAILED);
      }
    },
    [agentId, onChanged, onFixUndone, onUndoFailed, start, holdsFocus, landAfterUndo],
  );

  const element =
    receipt === null ? null : (
      <MemoryReceipt
        receipt={receipt}
        now={now}
        landings={landings}
        onUndo={(row) => void undo(row)}
        onUndoFix={(fix) => void undoFix(fix)}
      />
    );

  /*
    WHAT IS SAID OUT LOUD, AND BY WHOM — each outcome once (TASK-651).
    "Updated." and "Forgotten" are said by FOCUS: the dialog lands on that
    very line (TASK-644), so the line is not also a live region — it used to
    be one, and a reader could hear it twice. "Remembered again." and "Fix
    undone." are said HERE: after an Undo focus goes to the row, which does
    not carry those words. It is a region the surface keeps mounted (one
    inserted already holding its message is not reliably announced — see
    `LearnedAnnouncer`), and `sequence` is the receipt's clock, so
    two Undos in a row are two announcements. It is empty on mount and once
    the receipt is gone, so a reader walking the page finds no stale news.
  */
  const said =
    receipt?.kind === 'restored'
      ? MEMORY_RESTORED
      : receipt?.kind === 'fix-undone'
        ? MEMORY_FIX_UNDONE
        : null;
  const announcer = (
    <Announcer sequence={said !== null && receipt !== null && 'since' in receipt ? receipt.since : undefined}>
      {said ?? ''}
    </Announcer>
  );

  return { receipt, now, forgotten, updated, undo, undoFix, element, announcer, landings, rowRef };
}

/**
 * One receipt. Only the failure is an alert. The others are not live regions
 * at all (TASK-651): "Forgotten" and "Updated." are read by the focus that
 * lands on them, and "Remembered again." / "Fix undone." by the hook's
 * `announcer` — never by a region wrapped around the ticking Undo, which would
 * read a number every second. `Notice` announces by default, so the quiet ones
 * pass `announce={false}`.
 */
export function MemoryReceipt({
  receipt,
  now,
  landings,
  onUndo,
  onUndoFix,
}: {
  receipt: MemoryReceiptState;
  now: number;
  /** `useMemoryReceipt().landings`: the hook reads focus and lands through these. */
  landings: MemoryLandings;
  onUndo: (row: FactMemoryStatement) => void;
  onUndoFix: (fix: SavedFix) => void;
}) {
  if (receipt.kind === 'restored' || receipt.kind === 'fix-undone') {
    // Said by the hook's `announcer`, not here (TASK-651): see `useMemoryReceipt`.
    return (
      <Notice ref={landings.receipt} tone="success" announce={false}>
        {receipt.kind === 'restored' ? MEMORY_RESTORED : MEMORY_FIX_UNDONE}
      </Notice>
    );
  }
  if (isUndoFailed(receipt)) {
    const retry =
      receipt.kind === 'undo-failed' ? () => onUndo(receipt.row) : () => onUndoFix(receipt.fix);
    return (
      // Where focus lands when an Undo fails (TASK-651): this Notice's one button, the retry, the
      // one thing to do next. The alert says what went wrong; the button is its own words.
      <Notice
        ref={landings.receipt}
        tone="danger"
        action={{ label: MEMORY_UNDO_RETRY, onClick: retry, busy: receipt.status === 'undoing' }}
      >
        {receipt.kind === 'undo-failed' ? MEMORY_UNDO_FAILED : MEMORY_FIX_UNDO_FAILED}
      </Notice>
    );
  }
  const left = memoryUndoSecondsLeft(receipt.since, now);
  const time = memoryUndoTime(left);
  const offer = left > 0 || receipt.status === 'undoing';
  const label =
    receipt.kind === 'forgotten'
      ? memoryUndoLabel(receipt.row.value)
      : memoryUndoFixLabel(receipt.fix.value);
  const undo =
    receipt.kind === 'forgotten' ? () => onUndo(receipt.row) : () => onUndoFix(receipt.fix);
  return (
    <Notice ref={landings.receipt} tone="info" announce={false}>
      <Inline gap="sm" align="center" wrap>
        {/*
          Where focus lands once the dialog that produced this closes
          (TASK-644). Not a live region (TASK-651): focus already reads it, and
          a line that is both was one way to hear "Updated." twice.
        */}
        <Text inline landing ref={landings.outcomeLine}>
          {receipt.kind === 'forgotten' ? MEMORY_FORGOTTEN : MEMORY_UPDATED}
        </Text>
        {offer && <Text inline role="meta" spoken="">·</Text>}
        {offer && (
          <Button
            type="button"
            intent="secondary"
            size="sm"
            aria-label={label}
            disabled={receipt.status === 'undoing'}
            onClick={undo}
          >
            {MEMORY_UNDO}
          </Button>
        )}
        {/* Outside the button, whose name can't change every second. Last in the line, so nothing moves with it. */}
        {left > 0 && <Text inline role="meta" spoken={time.spoken}>{time.shown}</Text>}
      </Inline>
    </Notice>
  );
}
