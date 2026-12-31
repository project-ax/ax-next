/**
 * What an agent knows, for its Memory pages, and what a person changes there.
 *
 * READING starts a sort when there is something to sort, and the person who asks pays for it. So it reads when `page` is
 * on screen and never ahead of that, and again only while the sort is working.
 *
 * A CHANGE is drawn over the answer it was made on (`at`), and nothing is read while it can be seen: the lines stay where
 * they are under somebody's hand. It is over with the next change, or when its page is left. Then what is there now is
 * read.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HttpError } from './http';
import { placesIn, type MemoryRow } from './memory-pages';
import type { MemoryFixes } from './use-conversation-memory';
import { workspaceApi, type FactMemoryStatement, type MemoryPages } from './workspace-api';

const POLL_MS = 5_000;
const MISSES_IN_A_ROW = 3;
/** Signed out, or the agent is gone or not theirs any more. */
const NOBODY_ANSWERS = [401, 403, 404];
/** As many as `POST …/memory/unforget` takes. */
const UNFORGET_AT_ONCE = 1000;

export type MemoryRowChange = { canUndo: boolean; undoing: boolean; undoFailed: boolean } & (
  | { kind: 'forgot' }
  /** The new words, and the memories they are now, to correct them again. */
  | { kind: 'saved'; text: string; memories: MemoryRow[] }
);

export interface MemoryPagesRead {
  pages: MemoryPages | null;
  /** The first read failed, or it has stopped reading again because nobody answers. */
  failed: boolean;
  retry: () => void;
  /**
   * What became of a row since the answer it is drawn from: the last change, with its Undo, or one before it. `gone`: it
   * was forgotten earlier, or together with another row that says so. Nothing: it stands.
   */
  at: (key: string) => MemoryRowChange | 'gone' | undefined;
  /** Each of these resolves when it is done, and rejects when nothing was changed. `key`: the row that says so. */
  save: (key: string, memories: readonly MemoryRow[], text: string) => Promise<void>;
  forget: (key: string, memories: readonly MemoryRow[]) => Promise<void>;
  forgetThing: (key: string, thing: string) => Promise<void>;
  /** Takes the last change back. It never rejects: the row says when it failed. */
  undo: () => Promise<void>;
  /** The same for something under "Recently forgotten". */
  bringBack: (ids: readonly string[]) => Promise<void>;
  /** The last change can't be seen any more. */
  leave: () => void;
}

type Made = { kind: 'forgot' } | { kind: 'saved'; text: string; memories: MemoryRow[] };

interface Change {
  made: Made;
  /** The rows that say so: the one that was pressed, and what it is called in the answer drawn now. */
  keys: readonly string[];
  /** What went with it and has a row of its own: a memory, or the thing. */
  with: readonly string[];
  /** Answers with what is there now, when it had to look. */
  takeBack?: (() => Promise<MemoryPages | null>) | undefined;
}

interface Shown {
  pages: MemoryPages | null;
  failed: boolean;
  last: Change | null;
  undo: 'idle' | 'working' | 'failed';
  /** By row: what changed before `last` and isn't in `pages`. */
  earlier: ReadonlyMap<string, Made>;
  /** `pages` is older than something that was changed. */
  isOld: boolean;
}

const NOTHING: Shown = { pages: null, failed: false, last: null, undo: 'idle', earlier: new Map(), isOld: false };

/** The last change is over: what it did holds, and can't be taken back here. */
function over(shown: Shown): Shown {
  const { last } = shown;
  if (last === null) return shown;
  const earlier = new Map(shown.earlier);
  for (const id of last.with) earlier.set(id, { kind: 'forgot' });
  for (const key of last.keys) earlier.set(key, last.made);
  return { ...shown, last: null, undo: 'idle', earlier, isOld: true };
}

/** An answer knows better than any change before it. What isn't in it may still be on a list that is older. */
function answered(shown: Shown, pages: MemoryPages): Shown {
  const there = new Set([...placesIn(pages).values()].map(({ key }) => key));
  const earlier = new Map([...shown.earlier].filter(([key]) => !there.has(key)));
  return { ...shown, pages, failed: false, earlier, isOld: false };
}

/** Whether there is more to come, and nothing on screen that must not move. */
const wantsMore = ({ pages, failed, last, isOld }: Shown): boolean =>
  pages !== null && !failed && last === null && (isOld || pages.sorting === 'working');

const asStatement = (row: MemoryRow): FactMemoryStatement => ({ about: row.aboutText ?? '', ...row });

async function unforget(agentId: string, ids: readonly string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += UNFORGET_AT_ONCE) {
    await workspaceApi.unforgetMemory(agentId, ids.slice(i, i + UNFORGET_AT_ONCE));
  }
}

/** `page`: which of the pages is on screen, or null when none is. `chat`: the open chat's own lists, which hear of every change. */
export function useMemoryPages(agentId: string, page: string | null, chat: MemoryFixes): MemoryPagesRead {
  const [shown, setShown] = useState(NOTHING);
  const now = useRef(NOTHING);
  const put = useCallback((next: Shown) => {
    now.current = next;
    setShown(next);
  }, []);
  const chatRef = useRef(chat);
  chatRef.current = chat;

  const isOpen = useRef(false);
  /** Counts the pages that were left, or closed. */
  const left = useRef(0);
  /** Counts the reads: only the answer to the last one is drawn. */
  const asked = useRef(0);
  const isReading = useRef(false);
  const isChanging = useRef(false);
  const misses = useRef(0);
  const turn = useRef<Promise<unknown>>(Promise.resolve());

  /** The answer to a read that is still out is about what was there before. */
  const dropRead = useCallback(() => {
    asked.current += 1;
    isReading.current = false;
  }, []);

  const read = useCallback(async () => {
    dropRead();
    const mine = asked.current;
    isReading.current = true;
    const [pages, error] = await workspaceApi.readMemoryPages(agentId).then(
      (answer) => [answer, null] as const,
      (failure: unknown) => [null, failure] as const,
    );
    if (mine !== asked.current) return;
    isReading.current = false;
    if (pages !== null) {
      misses.current = 0;
      put(answered(over(now.current), pages));
      return;
    }
    misses.current += 1;
    const isOver =
      misses.current >= MISSES_IN_A_ROW || (error instanceof HttpError && NOBODY_ANSWERS.includes(error.status));
    put({ ...now.current, failed: isOver || now.current.pages === null });
  }, [agentId, dropRead, put]);

  const retry = useCallback(() => {
    misses.current = 0;
    put({ ...now.current, failed: false });
    void read();
  }, [put, read]);

  const leave = useCallback(() => {
    left.current += 1;
    if (now.current.last === null) return;
    put(over(now.current));
    void read();
  }, [put, read]);

  const open = page !== null;
  useEffect(() => {
    if (!open) return;
    isOpen.current = true;
    void read();
    return () => {
      isOpen.current = false;
      left.current += 1;
      misses.current = 0;
      dropRead();
      put(NOTHING);
    };
  }, [open, read, dropRead, put]);

  const before = useRef(page);
  useEffect(() => {
    const was = before.current;
    before.current = page;
    if (was !== null && page !== null && was !== page) leave();
  }, [page, leave]);

  const polls = open && wantsMore(shown);
  useEffect(() => {
    if (!polls) return;
    const timer = setInterval(() => {
      if (isReading.current || isChanging.current || document.visibilityState !== 'visible') return;
      if (wantsMore(now.current)) void read();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [polls, read]);

  /** One after the other, so that each is made on what the one before left. */
  const inTurn = useCallback(<T,>(run: () => Promise<T>): Promise<T> => {
    const mine = turn.current.then(async () => {
      dropRead();
      isChanging.current = true;
      try {
        return await run();
      } finally {
        isChanging.current = false;
      }
    });
    turn.current = mine.catch(() => {});
    return mine;
  }, [dropRead]);

  const change = useCallback(
    (key: string, whereIn: (pages: MemoryPages) => string | undefined, make: () => Promise<Omit<Change, 'keys'>>) =>
      inTurn(async () => {
        const from = left.current;
        // The one before this is over, so what is there now can be drawn. It is read first: a line that was forgotten
        // isn't in it any more, and has to say so.
        const isDue = now.current.last !== null || now.current.isOld;
        const fresh = isDue ? await workspaceApi.readMemoryPages(agentId).catch(() => null) : null;
        const made = await make();
        if (!isOpen.current) return;
        misses.current = 0;
        const drawn = now.current.pages;
        const at = fresh === null ? undefined : whereIn(fresh);
        // One whose line the sort took off the page meanwhile stays where it was pressed.
        const isLost = at === undefined && drawn !== null && whereIn(drawn) !== undefined;
        const next = over(now.current);
        put({
          ...(fresh === null || isLost ? next : answered(next, fresh)),
          failed: false,
          last: { ...made, keys: at === undefined ? [key] : [key, at] },
        });
        if (from !== left.current) leave();
      }),
    [agentId, inTurn, leave, put],
  );

  const actions = useMemo(() => {
    const lineOf = (memories: readonly MemoryRow[]) => (from: MemoryPages) => {
      const places = placesIn(from);
      return memories.map(({ id }) => places.get(id)?.key).find((key) => key !== undefined);
    };
    const forgot = (rows: readonly Pick<MemoryRow, 'id'>[]) => {
      rows.forEach((row) => chatRef.current.recordForget?.(row));
      return async () => {
        await unforget(agentId, rows.map(({ id }) => id));
        rows.forEach((row) => chatRef.current.undoForget?.(row));
        return null;
      };
    };

    return {
      save: (key: string, memories: readonly MemoryRow[], text: string) =>
        change(key, lineOf(memories), async () => {
          const { saved } = await workspaceApi.correctMemory(agentId, { ids: memories.map(({ id }) => id), value: text });
          const fixes = saved.flatMap(({ id, value, replaced }) =>
            memories.filter((row) => replaced.includes(row.id)).map((row) => ({ row: asStatement(row), id, value, saved })),
          );
          fixes.forEach((fix) => chatRef.current.recordFix(fix));
          const when = new Date().toISOString();
          return {
            made: {
              kind: 'saved',
              text,
              memories: saved.map(({ id, value, replaced }) => {
                const old = memories.find((row) => replaced.includes(row.id)) ?? memories[0]!;
                return { ...old, id, value, when, savedBy: 'person' };
              }),
            },
            with: [],
            takeBack: async () => {
              const { undone } = await workspaceApi.uncorrectMemory(agentId, { saved });
              // Nothing was taken back. Either it had been already, and the answer got lost, or it didn't work. The page
              // tells: it still says the new words then.
              const fresh = undone ? null : await workspaceApi.readMemoryPages(agentId);
              if (fresh !== null) {
                const places = placesIn(fresh);
                if (saved.some(({ id }) => places.has(id))) throw new Error('the correction is still there');
              }
              fixes.forEach((fix) => chatRef.current.undoFix(fix));
              return fresh;
            },
          };
        }),
      forget: (key: string, memories: readonly MemoryRow[]) =>
        change(key, lineOf(memories), async () => {
          await workspaceApi.forgetMemory(agentId, memories.map(({ id }) => id));
          return { made: { kind: 'forgot' }, with: [], takeBack: forgot(memories) };
        }),
      forgetThing: (key: string, thing: string) =>
        change(
          key,
          ({ topics }) => (topics.some(({ things }) => things.some(({ id }) => id === thing)) ? thing : undefined),
          async () => {
            const { ids } = await workspaceApi.forgetMemoryThing(agentId, thing);
            return {
              made: { kind: 'forgot' },
              with: [thing, ...ids].filter((id) => id !== key),
              takeBack: ids.length === 0 ? undefined : forgot(ids.map((id) => ({ id }))),
            };
          },
        ),
      undo: () =>
        inTurn(async () => {
          const { last } = now.current;
          if (last?.takeBack === undefined) return;
          put({ ...now.current, undo: 'working' });
          const [fresh, worked] = await last.takeBack().then(
            (answer) => [answer, true] as const,
            () => [null, false] as const,
          );
          if (!isOpen.current) return;
          if (now.current.last !== last) {
            // Its page was left before the answer. What was read since doesn't have it.
            if (worked) void read();
            return;
          }
          if (!worked) {
            put({ ...now.current, undo: 'failed' });
            return;
          }
          const back: Shown = { ...now.current, last: null, undo: 'idle' };
          put(fresh === null ? back : answered(back, fresh));
        }),
      bringBack: (ids: readonly string[]) =>
        inTurn(async () => {
          await unforget(agentId, ids);
          ids.forEach((id) => chatRef.current.undoForget?.({ id }));
          if (!isOpen.current) return;
          put({ ...over(now.current), isOld: true });
          await read();
        }),
    };
  }, [agentId, change, inTurn, put, read]);

  const { pages, failed, last, undo: undoState, earlier } = shown;
  const at = useCallback(
    (key: string): MemoryRowChange | 'gone' | undefined => {
      if (last !== null && last.keys.includes(key)) {
        return { ...last.made, canUndo: last.takeBack !== undefined, undoing: undoState === 'working', undoFailed: undoState === 'failed' };
      }
      if (last !== null && last.with.includes(key)) return 'gone';
      const made = earlier.get(key);
      if (made === undefined || made.kind === 'forgot') return made && 'gone';
      return { ...made, canUndo: false, undoing: false, undoFailed: false };
    },
    [last, undoState, earlier],
  );

  return { pages, failed, retry, at, ...actions, leave };
}
