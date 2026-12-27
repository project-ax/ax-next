/**
 * Questions that wait for this person's answer: one list for the whole app, however many places draw them, so an answer
 * in one place settles it in the others. The server's list is the only source, and is read again now and then.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { logRequestFailure } from './http';
import { toReadOutcome } from './read-register';

export interface Waiting<T> {
  /** The ones that wait. What to count. */
  waiting: readonly T[];
  /** Those, and the ones a card holds on to ({@link WaitingList.hold}). What to draw. */
  shown: readonly T[];
  /** How the last read went. After one that didn't, the list is what we knew before. */
  read: 'loading' | 'ready' | 'expired' | 'failed';
}

export interface WaitingList<T> {
  /** Read the list again. The newest read wins, whichever answers last. */
  refresh(): Promise<void>;
  /** It has its answer, or it is gone. */
  settle(id: string): void;
  /**
   * Keep drawing this one, whatever the list says: its card is being answered, or says how that went. Until
   * {@link letGo}, which the card calls when it closes.
   */
  hold(item: T): void;
  letGo(id: string): void;
  use(): Waiting<T>;
  /** A read is under way. */
  isReading(): boolean;
  /** For tests: every one starts with nothing read. */
  reset(): void;
}

interface Options<T> {
  /** What a failed read is logged as. */
  name: string;
  load: () => Promise<readonly T[]>;
  idOf: (item: T) => string;
  /** The server's order: below zero when `a` comes first. */
  compare: (a: T, b: T) => number;
}

export function createWaitingList<T>({ name, load, idOf, compare }: Options<T>): WaitingList<T> {
  let state: Waiting<T> = { waiting: [], shown: [], read: 'loading' };
  let held: ReadonlyMap<string, T> = new Map();
  /** Answered here. None of them ever waits again, but a read that left before the answer still has it. */
  const settled = new Set<string>();
  let newestRead = 0;
  /** The newest read that was answered. Another than the newest: one is under way. */
  let answeredRead = 0;
  const listeners = new Set<() => void>();

  function update(waiting: readonly T[], read: Waiting<T>['read']): void {
    const still = waiting.filter((item) => !settled.has(idOf(item)));
    const only = [...held.values()].filter((item) => !still.some((w) => idOf(w) === idOf(item)));
    const shown = only.length === 0 ? still : [...still, ...only].sort(compare);
    const next: Waiting<T> = { waiting: still, shown, read };
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    for (const listener of listeners) listener();
  }

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  const now = () => state;

  return {
    async refresh() {
      const mine = ++newestRead;
      let read: Waiting<T>['read'] = 'ready';
      let items: readonly T[] | null = null;
      try {
        items = await load();
      } catch (e) {
        logRequestFailure(e, name);
        read = toReadOutcome(e) === 'expired' ? 'expired' : 'failed';
      }
      if (mine !== newestRead) return;
      answeredRead = mine;
      update(items ?? state.waiting, read);
    },
    settle(id) {
      settled.add(id);
      update(state.waiting, state.read);
    },
    hold(item) {
      held = new Map(held).set(idOf(item), item);
      update(state.waiting, state.read);
    },
    letGo(id) {
      if (!held.has(id)) return;
      held = new Map([...held].filter(([other]) => other !== id));
      update(state.waiting, state.read);
    },
    use: () => useSyncExternalStore(subscribe, now, now),
    isReading: () => answeredRead !== newestRead,
    reset() {
      newestRead += 1;
      answeredRead = newestRead;
      settled.clear();
      held = new Map();
      update([], 'loading');
    },
  };
}

/** While a chat is on screen, as often as its approvals are read. */
const IN_CHAT_MS = 10_000;

/**
 * When a list is read: on arriving at each `place`, on coming back to the tab, and every so often while a chat is on
 * screen. Never while it isn't `visible`.
 */
export function useWaitingListReads(
  list: WaitingList<unknown>,
  { place, inChat, visible }: { place: string; inChat: boolean; visible: boolean },
): void {
  useEffect(() => {
    if (visible) void list.refresh();
  }, [list, place, visible]);
  useEffect(() => {
    if (!visible || !inChat) return;
    const timer = setInterval(() => {
      if (!list.isReading()) void list.refresh();
    }, IN_CHAT_MS);
    return () => clearInterval(timer);
  }, [list, inChat, visible]);
}
