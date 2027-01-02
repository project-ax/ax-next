/**
 * What an agent knows, for its Memory pages, and what a person changes there.
 *
 * READING starts a sort when there is something to sort, and the person who asks pays for it. So it reads when `page` is
 * on screen and never ahead of that, and again only while the sort is working or what is on screen is known to be old.
 *
 * A CHANGE is drawn over the answer it was made on (`at`), and nothing is read while it can be seen: the lines stay where
 * they are under somebody's hand, and while a dialog is open on one (`hold`). It is over with the next change, or when its
 * page is left. Then what is there now is read. Until somebody answers, what is on screen is older than what was changed,
 * so that is kept by memory: a sort can have put it on another line by then.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HttpError, REQUEST_TIMEOUT_MS } from './http';
import { lineKey, placesIn, standsIn, type MemoryRow } from './memory-pages';
import type { MemoryFixes } from './use-conversation-memory';
import { workspaceApi, type FactMemoryStatement, type MemoryPages } from './workspace-api';

const POLL_MS = 5_000;
const MISSES_IN_A_ROW = 3;
/** Signed out, or the agent is gone or not theirs any more. */
const NOBODY_ANSWERS = [401, 403, 404];
/** As many as `POST …/memory/unforget` takes. */
const UNFORGET_AT_ONCE = 1000;

type Made =
  /** `thing`: its name, when it was everything about that and something went. */
  | { kind: 'forgot'; thing?: string }
  /** The new words, and the memories they are now, to correct them again. */
  | { kind: 'saved'; text: string; memories: MemoryRow[] };

export type MemoryRowChange = Made & { canUndo: boolean; undoing: boolean; undoFailed: boolean };

export interface MemoryPagesRead {
  pages: MemoryPages | null;
  /** The first read failed, or it has stopped reading again because nobody answers. */
  failed: boolean;
  retry: () => void;
  /**
   * What became of a row since the answer it is drawn from, by the memories it stands on, or by its thing: the last
   * change, with its Undo, or one before it. `gone`: something on it was forgotten earlier, or together with another row
   * that says so. Nothing: it stands.
   */
  at: (row: readonly Pick<MemoryRow, 'id'>[]) => MemoryRowChange | 'gone' | undefined;
  /** Nothing new is drawn from here on, until what this answers is called: somebody has a line in their hand. */
  hold: () => () => void;
  /** Each of these resolves when it is done, and rejects when nothing was changed. `key`: the row that says so. */
  save: (key: string, memories: readonly MemoryRow[], text: string) => Promise<void>;
  forget: (key: string, memories: readonly MemoryRow[]) => Promise<void>;
  forgetThing: (key: string, thing: { id: string; name: string }) => Promise<void>;
  /** Takes the last change back. It never rejects: the row says when it failed. */
  undo: () => Promise<void>;
  /** The same for something under "Recently forgotten". */
  bringBack: (ids: readonly string[]) => Promise<void>;
  /** A search has just answered with these. So they are there, whatever was done to them before. */
  found: (memories: readonly Pick<MemoryRow, 'id'>[]) => void;
  /** The last change can't be seen any more. */
  leave: () => void;
}

interface Change {
  made: Made;
  /** The row that says so: as it was called where it was pressed, and as it is called since an earlier correction. */
  keys: readonly string[];
  /** The memories it was done to. */
  ids: ReadonlySet<string>;
  /** Answers with what is there now, when it had to look. */
  takeBack?: (() => Promise<MemoryPages | null>) | undefined;
}

interface Shown {
  pages: MemoryPages | null;
  failed: boolean;
  last: Change | null;
  undo: 'idle' | 'working' | 'failed';
  /** What was changed before `last`, the oldest first, as far as no answer has said otherwise since. */
  earlier: readonly Change[];
  /** `pages` is older than something that was changed, or that is known to be there. */
  isOld: boolean;
}

const NOTHING: Shown = { pages: null, failed: false, last: null, undo: 'idle', earlier: [], isOld: false };

/** The last change is over: what it did holds, and can't be taken back here. */
function over(shown: Shown): Shown {
  const { last, earlier } = shown;
  if (last === null) return shown;
  return { ...shown, last: null, undo: 'idle', earlier: [...earlier, last], isOld: true };
}

/** These are there now, whatever was done to them before. */
function there(shown: Shown, now: Iterable<string>): Shown {
  const back = new Set(now);
  const earlier = shown.earlier.map((change) => ({ ...change, ids: new Set([...change.ids].filter((id) => !back.has(id))) }));
  return { ...shown, earlier };
}

/** An answer knows better than any change before it. What isn't in it may still be on a list that is older. */
const answered = (shown: Shown, pages: MemoryPages): Shown => ({
  ...there(shown, placesIn(pages).keys()),
  pages,
  failed: false,
  isOld: false,
});

/** What became of each memory. One that was corrected goes on as what it is now. */
function whatBecame(changes: readonly Change[]): Map<string, Made> {
  const by = new Map<string, Made>();
  for (const { made, ids } of changes) {
    for (const [id, was] of by) if (was.kind === 'saved' && was.memories.some((row) => ids.has(row.id))) by.set(id, made);
    for (const id of ids) by.set(id, made);
  }
  return by;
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
  const isHeld = useRef(false);
  const misses = useRef(0);
  const turn = useRef<Promise<unknown>>(Promise.resolve());

  /** The answer to a read that is still out is about what was there before. */
  const dropRead = useCallback(() => {
    asked.current += 1;
    isReading.current = false;
  }, []);

  /** Not while something is held: it is drawn later, and only known to be there. */
  const draw = useCallback(
    (on: Shown, pages: MemoryPages) => put(isHeld.current ? { ...on, isOld: true } : answered(over(on), pages)),
    [put],
  );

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
      draw(now.current, pages);
      return;
    }
    misses.current += 1;
    const isOver =
      misses.current >= MISSES_IN_A_ROW || (error instanceof HttpError && NOBODY_ANSWERS.includes(error.status));
    put({ ...now.current, failed: isOver || now.current.pages === null });
  }, [agentId, draw, dropRead, put]);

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

  const hold = useCallback(() => {
    isHeld.current = true;
    return () => {
      isHeld.current = false;
    };
  }, []);

  const found = useCallback(
    (memories: readonly Pick<MemoryRow, 'id'>[]) => put(there(now.current, memories.map(({ id }) => id))),
    [put],
  );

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
      if (isReading.current || isChanging.current || isHeld.current || document.visibilityState !== 'visible') return;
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

  /** `was` is what stands on the page now, and `is` the same in a newer answer: a line by its key, a thing by its id. */
  const change = useCallback(
    ({ was, is }: { was: string; is: string }, make: () => Promise<Change>) =>
      inTurn(async () => {
        const from = left.current;
        // The one before this is over, so what is there now can be drawn. It is read first: a line that was forgotten
        // isn't in it any more, and has to say so. Somebody waits for that, so not for long.
        const isDue = now.current.last !== null || now.current.isOld;
        const fresh = isDue ? await workspaceApi.readMemoryPages(agentId, REQUEST_TIMEOUT_MS).catch(() => null) : null;
        const last = await make().catch((error: unknown) => {
          // Refused, because what is there isn't what is on screen.
          if (error instanceof HttpError && error.status === 409) put({ ...now.current, isOld: true });
          throw error;
        });
        if (!isOpen.current) return;
        misses.current = 0;
        const next = over(now.current);
        const { pages } = next;
        // What was pressed stays where it is. When a sort has put it somewhere else, so does everything around it.
        // And not when its page was left: another line can be open by now, and must not move either.
        const canDraw = from === left.current && fresh !== null && pages !== null && standsIn(fresh, is) === standsIn(pages, was);
        put({ ...(canDraw ? answered(next, fresh) : next), failed: false, last });
        if (from !== left.current) leave();
      }),
    [agentId, inTurn, leave, put],
  );

  const actions = useMemo(() => {
    const idsOf = (memories: readonly MemoryRow[]) => memories.map(({ id }) => id);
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
        change({ was: key, is: lineKey(memories) }, async () => {
          const { saved } = await workspaceApi.correctMemory(agentId, { ids: idsOf(memories), value: text });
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
            keys: [key, lineKey(memories)],
            ids: new Set(idsOf(memories)),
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
        change({ was: key, is: lineKey(memories) }, async () => {
          await workspaceApi.forgetMemory(agentId, idsOf(memories), { correctedToo: true });
          return {
            made: { kind: 'forgot' },
            keys: [key, lineKey(memories)],
            ids: new Set(idsOf(memories)),
            takeBack: forgot(memories),
          };
        }),
      forgetThing: (key: string, { id: thing, name }: { id: string; name: string }) =>
        change({ was: thing, is: thing }, async () => {
          const { ids } = await workspaceApi.forgetMemoryThing(agentId, thing);
          const { pages } = now.current;
          // What the page still has of it, though somebody else had forgotten that before, has gone as well.
          const listed = pages === null ? [] : [...placesIn(pages)].filter(([, place]) => place.thing?.id === thing);
          return {
            // Somebody else had forgotten it already. Then this press promises nothing for later.
            made: ids.length === 0 ? { kind: 'forgot' } : { kind: 'forgot', thing: name },
            keys: [key],
            ids: new Set([...ids, ...listed.map(([id]) => id)]),
            takeBack: ids.length === 0 ? undefined : forgot(ids.map((id) => ({ id }))),
          };
        }),
      undo: async () => {
        // What it was pressed on. By its turn, one before it may have ended that change, and it still has to go back.
        const { last, undo, pages } = now.current;
        if (last?.takeBack === undefined || undo === 'working') return;
        const { made: undone, takeBack } = last;
        const from = left.current;
        put({ ...now.current, undo: 'working' });
        await inTurn(async () => {
          const [fresh, worked] = await takeBack().then(
            (answer) => [answer, true] as const,
            () => [null, false] as const,
          );
          if (!isOpen.current) return;
          if (now.current.last !== last) {
            // Its page was left before the answer, or another change came first. What was read since doesn't have it.
            const without = (shown: Shown): Shown => ({ ...shown, earlier: shown.earlier.filter(({ made }) => made !== undone), isOld: true });
            if (worked) {
              put(without(now.current));
              void read();
            } else if (from === left.current && (!isHeld.current || now.current.pages === pages)) {
              // Its line is back to say so, unless nobody is on that page any more, or it would move a line that somebody has in their hand.
              put({ ...without(over(now.current)), pages, last, undo: 'failed' });
            }
            return;
          }
          if (!worked) {
            put({ ...now.current, undo: 'failed' });
            return;
          }
          const back: Shown = { ...now.current, last: null, undo: 'idle' };
          if (fresh === null) put(back);
          else draw(back, fresh);
        });
      },
      bringBack: (ids: readonly string[]) =>
        inTurn(async () => {
          await unforget(agentId, ids);
          ids.forEach((id) => chatRef.current.undoForget?.({ id }));
          if (!isOpen.current) return;
          put({ ...there(over(now.current), ids), isOld: true });
          await read();
        }),
    };
  }, [agentId, change, draw, inTurn, put, read]);

  const { pages, failed, last, undo: undoState, earlier } = shown;
  const became = useMemo(() => whatBecame(last === null ? earlier : [...earlier, last]), [earlier, last]);
  const at = useCallback(
    (row: readonly Pick<MemoryRow, 'id'>[]): MemoryRowChange | 'gone' | undefined => {
      if (last !== null && last.keys.includes(lineKey(row))) {
        return { ...last.made, canUndo: last.takeBack !== undefined, undoing: undoState === 'working', undoFailed: undoState === 'failed' };
      }
      const made = row.flatMap(({ id }) => became.get(id) ?? []);
      if (made.some(({ kind }) => kind === 'forgot')) return 'gone';
      return made[0] && { ...made[0], canUndo: false, undoing: false, undoFailed: false };
    },
    [last, undoState, became],
  );

  return useMemo(
    () => ({ pages, failed, retry, at, hold, ...actions, found, leave }),
    [pages, failed, retry, at, hold, actions, found, leave],
  );
}
