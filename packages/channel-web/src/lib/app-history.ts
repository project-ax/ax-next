/**
 * The app's one way to move between same-document addresses (S6b-3a). Every push, replace and Back the app makes goes
 * through here, so the leave guard (`leave-guard.tsx`) sees all of them and listeners hear about each one.
 *
 * - `pushPath` / `replacePath` write `{ returnTo }` into `history.state` when given one, and `null` otherwise, then
 *   tell listeners. `readReturnTo` reads it back only through the caller's route parser: the answer is the parser's
 *   canonical path or null, never the raw stored value.
 * - A `popstate` (browser Back or Forward) is told to listeners when no guard is on.
 *
 * Browser Back while a guard is on: the browser has already moved when `popstate` fires, and it can't be cancelled. So
 * the guarded entry is put back with `history.pushState(stateBefore, '', urlBefore)` and the leave guard asks. On
 * Cancel nothing else happens: the page and its draft stay. On Discard every guard is released and `history.back()`
 * runs; the `popstate` that follows passes through unasked, once. A Back that stays on the guarded page (only the
 * fragment or query differs) isn't leaving it, and passes unasked.
 *
 * Accepted cost: pushing the guarded entry back drops the forward history. After a Cancel, Forward has nowhere to go.
 *
 * Mount-time canonicalization (WorkspaceShell) stays a bare `replaceState`: it keeps search and hash, and moves
 * nothing a listener needs to hear about.
 */
import { useSyncExternalStore } from 'react';
import { isLeaveGuarded, leaveThen, subscribeLeaveGuard } from './leave-guard';

type PathListener = (path: string) => void;

const listeners = new Set<PathListener>();

/** The entry a guarded Back puts back: the current one as of the last move made here, or the last guard going on. */
let entry = { pathname: '', url: '', state: null as unknown };
/** Set by a Discard on a guarded Back: the `popstate` its `history.back()` causes passes unasked. */
let passNextPop = false;
let wasGuarded = false;

function noteEntry() {
  const { pathname, search, hash } = window.location;
  entry = { pathname, url: pathname + search + hash, state: window.history.state as unknown };
}

function tell(path: string) {
  for (const listener of [...listeners]) listener(path);
}

function onPopState() {
  // A Back between two spellings of the same page (a fragment, a query) doesn't leave it.
  if (passNextPop || !isLeaveGuarded() || window.location.pathname === entry.pathname) {
    passNextPop = false;
    noteEntry();
    tell(window.location.pathname);
    return;
  }
  window.history.pushState(entry.state, '', entry.url);
  leaveThen(() => {
    passNextPop = true;
    window.history.back();
  });
}

if (typeof window !== 'undefined') {
  noteEntry();
  wasGuarded = isLeaveGuarded();
  window.addEventListener('popstate', onPopState);
  subscribeLeaveGuard(() => {
    const guarded = isLeaveGuarded();
    // The page a guard went on at is the entry Back must put back, whoever wrote it (a bare replaceState included).
    if (guarded && !wasGuarded) noteEntry();
    wasGuarded = guarded;
  });
}

export function currentPath(): string {
  return window.location.pathname;
}

// `path` is a pathname: listeners are told it as given, the address this move wrote.
function write(method: 'pushState' | 'replaceState', path: string, opts?: { returnTo?: string }) {
  window.history[method](opts?.returnTo !== undefined ? { returnTo: opts.returnTo } : null, '', path);
  noteEntry();
  tell(path);
}

export function pushPath(path: string, opts?: { returnTo?: string }): void {
  write('pushState', path, opts);
}

export function replacePath(path: string, opts?: { returnTo?: string }): void {
  write('replaceState', path, opts);
}

export function goBack(): void {
  window.history.back();
}

export function subscribePath(listener: PathListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAppPath(): string {
  return useSyncExternalStore(subscribePath, currentPath, currentPath);
}

/**
 * Where this entry said to return to, as `isKnown` parses it: `isKnown` gets the stored string and answers with the
 * canonical path of a route it knows, or null. Anything else in the state (absent, not a string) is null.
 */
export function readReturnTo(isKnown: (path: string) => string | null): string | null {
  const state: unknown = window.history.state;
  if (state === null || typeof state !== 'object') return null;
  const returnTo = (state as { returnTo?: unknown }).returnTo;
  return typeof returnTo === 'string' ? isKnown(returnTo) : null;
}
