/**
 * The leave guard (S6b-3a): a page with unsaved edits turns a guard on, and every way out asks "Discard unsaved
 * changes?" first.
 *
 * - An in-app move goes through `leaveThen(go)`: it runs `go` at once when no guard is on, and otherwise opens the one
 *   question `LeaveGuardHost` draws (mounted once, in App). Cancel keeps the page; Discard releases every guard and
 *   runs `go`.
 * - Browser Back and Forward arrive through `app-history`, which asks the same question (see the note there).
 * - A reload or a closed tab gets the browser's own prompt: while any guard is on, a `beforeunload` listener calls
 *   `preventDefault()`. It is attached only then, so an unguarded page keeps the back-forward cache.
 *
 * Any number of guards may be on at once. `release()` turns its own guard off until its `active` next goes from false
 * to true — for a page leaving after its own save landed. `releaseAllLeaveGuards()` does that for every guard.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { ConfirmAction } from '@project-ax/ui';
import { afterDialogCloses } from './focus-after-removal';
import { focusFirst, keyboardIsClaimed, NAV_TRIGGER_ATTR } from './focus-when-ready';

const TITLE = 'Discard unsaved changes?';
const DESCRIPTION = 'You have changes that haven’t been saved. If you leave now, they’re lost.';

interface Guard {
  active: boolean;
  released: boolean;
}

const guards = new Set<Guard>();
const listeners = new Set<() => void>();
/** The move waiting on the question, or null when nothing is being asked. */
let pending: (() => void) | null = null;
let unloadAttached = false;

const on = (guard: Guard) => guard.active && !guard.released;

export function isLeaveGuarded(): boolean {
  for (const guard of guards) if (on(guard)) return true;
  return false;
}

function onBeforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
  // Older browsers prompt only when returnValue is set.
  event.returnValue = '';
}

function changed() {
  const guarded = isLeaveGuarded();
  // Every guard went off while the question was up (a save landed, the page released or left): nothing is unsaved
  // any more, so the question closes and its move is dropped, never run. Whoever turned the guards off decides where
  // the person goes. For a guarded Back, the entry put back stays and nothing moves.
  if (!guarded) pending = null;
  if (guarded !== unloadAttached) {
    if (guarded) window.addEventListener('beforeunload', onBeforeUnload);
    else window.removeEventListener('beforeunload', onBeforeUnload);
    unloadAttached = guarded;
  }
  for (const listener of [...listeners]) listener();
}

/**
 * Told whenever a guard turns on or off, or the question opens or closes. `app-history` uses it to note the entry a
 * guard went on at, so a guarded Back can put that entry back.
 */
export function subscribeLeaveGuard(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Turns every guard off, each until its `active` next goes from false to true. */
export function releaseAllLeaveGuards(): void {
  for (const guard of guards) guard.released = true;
  changed();
}

/**
 * Runs `go` now if no guard is on; otherwise asks first and runs it on Discard. A second leave while the question is
 * already up asks nothing more: the first one is the one Discard runs.
 */
export function leaveThen(go: () => void): void {
  if (!isLeaveGuarded()) {
    go();
    return;
  }
  if (pending !== null) return;
  pending = go;
  changed();
}

export function useLeaveGuard(active: boolean): { release(): void } {
  const guard = useRef<Guard>({ active: false, released: false }).current;

  useEffect(() => {
    guards.add(guard);
    changed();
    return () => {
      guards.delete(guard);
      changed();
    };
  }, [guard]);

  useEffect(() => {
    if (active && !guard.active) guard.released = false;
    guard.active = active;
    changed();
  }, [active, guard]);

  return useRef({
    release() {
      guard.released = true;
      changed();
    },
  }).current;
}

const asking = () => pending !== null;

/**
 * After Cancel: the question hands focus back to what tried to leave, but a pick in a compact nav drawer closed the
 * drawer, and the pick went with it (S6-walk). Then focus lands on the drawer's trigger, the control on screen that
 * leads back to it, as the workspace does after a drawer pick. Only when focus was lost: a restore that landed stays.
 */
function afterCancel(): void {
  afterDialogCloses(() => {
    if (!keyboardIsClaimed(document)) focusFirst([shownNavTrigger]);
  });
}

// The first trigger on screen. A page can keep another page mounted but hidden, each with its own trigger (AppShell's
// close restore skips hidden ones the same way): focusing a hidden one would leave the person on <body> again.
function shownNavTrigger(root: ParentNode): HTMLElement | null {
  const triggers = root.querySelectorAll<HTMLElement>(`[${NAV_TRIGGER_ATTR}]`);
  return [...triggers].find(isShown) ?? null;
}

// Neither it nor an ancestor is display:none. checkVisibility where the browser has it; otherwise (jsdom) by hand.
function isShown(el: HTMLElement): boolean {
  if (typeof el.checkVisibility === 'function') return el.checkVisibility();
  for (let node: Element | null = el; node !== null; node = node.parentElement) {
    if (getComputedStyle(node).display === 'none') return false;
  }
  return true;
}

/** The one question, mounted once in App beside the toasts. Cancel returns focus to what tried to leave. */
export function LeaveGuardHost() {
  const open = useSyncExternalStore(subscribeLeaveGuard, asking, asking);

  // Unmounted mid-question (a test, or App tearing down): nothing is left to answer it.
  useEffect(
    () => () => {
      if (pending !== null) {
        pending = null;
        changed();
      }
    },
    [],
  );

  return (
    <ConfirmAction
      open={open}
      onOpenChange={(next) => {
        if (next || pending === null) return;
        pending = null;
        changed();
        afterCancel();
      }}
      title={TITLE}
      description={DESCRIPTION}
      confirmLabel="Discard"
      tone="danger"
      onConfirm={() => {
        const go = pending;
        pending = null;
        releaseAllLeaveGuards();
        go?.();
      }}
    />
  );
}
