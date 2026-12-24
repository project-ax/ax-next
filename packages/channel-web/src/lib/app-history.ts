/**
 * The app's one way to move between same-document addresses (S6b-3a). Every push, replace and Back the app makes goes
 * through here, so the leave guard (`leave-guard.tsx`) sees all of them and listeners hear about each one.
 *
 * - `pushPath` / `replacePath` write `{ returnTo }` into `history.state` when given one, and `null` otherwise, then
 *   tell listeners. `readReturnTo` reads it back only through the caller's route parser: the answer is the parser's
 *   canonical path or null, never the raw stored value.
 * - Entries that each remember a `returnTo` form a chain (Settings opened from Tasks → its Routines tab → a routine's
 *   editor). `readOpenedFrom` answers where the chain started — Tasks — however deep it goes: each entry pushed with a
 *   `returnTo` carries the start forward (stored as `openedFrom` only when it differs from the entry's own
 *   `returnTo`). A caller that starts a new chain names it (`openedFrom`). An entry without `returnTo` ends the chain.
 *   Read back the same way as `returnTo`: through the caller's parser, never raw.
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
 * Canonicalization (WorkspaceShell, at mount and after each move) stays a bare `replaceState`: it keeps search and
 * hash, and moves nothing a listener needs to hear about.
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

export interface PathMove {
  /** Where this entry's page was opened from: its back link goes there. */
  returnTo?: string;
  /** Start a new chain here (see the header). Left out, the current entry's start rides along. */
  openedFrom?: string;
}

/** A string field of the current entry's state, as stored (not yet parsed). */
function storedField(name: 'returnTo' | 'openedFrom'): string | undefined {
  const state: unknown = window.history.state;
  if (state === null || typeof state !== 'object') return undefined;
  const value = (state as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : undefined;
}

function stateFor(opts: PathMove | undefined): { returnTo: string; openedFrom?: string } | null {
  if (opts?.returnTo === undefined) return null;
  // Carried as stored: every read parses it, so a raw value is never used.
  const openedFrom = opts.openedFrom ?? storedField('openedFrom') ?? storedField('returnTo');
  return openedFrom === undefined || openedFrom === opts.returnTo
    ? { returnTo: opts.returnTo }
    : { returnTo: opts.returnTo, openedFrom };
}

// `path` is a pathname: listeners are told it as given, the address this move wrote.
function write(method: 'pushState' | 'replaceState', path: string, opts?: PathMove) {
  window.history[method](stateFor(opts), '', path);
  noteEntry();
  tell(path);
}

export function pushPath(path: string, opts?: PathMove): void {
  write('pushState', path, opts);
}

export function replacePath(path: string, opts?: PathMove): void {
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
  const returnTo = storedField('returnTo');
  return returnTo === undefined ? null : isKnown(returnTo);
}

/** Where this entry's chain of `returnTo`s started (see the header), as `isKnown` parses it, or null. */
export function readOpenedFrom(isKnown: (path: string) => string | null): string | null {
  const openedFrom = storedField('openedFrom') ?? storedField('returnTo');
  return openedFrom === undefined ? null : isKnown(openedFrom);
}
