/**
 * The Today queue's state — one fetch, three actions, and NO decision machine.
 *
 * `@ax/decisions` owns the machine. It decides whether an approval executes, is
 * parked for the agent's next run, is deferred behind the undo window, trips the
 * freshness guard, or lands on an already-expired row. There is exactly one copy
 * of those rules (invariant 4) and it is not in this file.
 *
 * SO WE DO NOT GUESS AN OUTCOME. A click marks its row BUSY — the buttons go
 * quiet, the row says we are working on it — and when the POST returns we swap
 * in the row the server handed back, whatever it says. The tempting "optimistic"
 * version, flipping the row to `executed` on click, is not a shortcut here: to
 * pick a status to flip TO, this file would have to know which of five outcomes
 * the approval will take, which is the machine, rebuilt on the client, from
 * memory, and wrong for three of them. A row that briefly says "Sent" and then
 * corrects itself to "it can do this the next time it tries" has already told
 * someone something untrue (design H1).
 *
 * A FAILED POST CHANGES NOTHING AND SAYS SO. The row is left exactly as it was
 * and a notice appears on it. The one outcome this surface must never produce is
 * a button that swallows a click.
 *
 * `error` is separate from an empty `decisions` on purpose. An empty queue means
 * "nothing is waiting on you", which is a CLAIM — and it is the single most
 * reassuring claim this product makes. It may only be rendered when we actually
 * read the list.
 *
 * ONE MORE THING ON THIS SCREEN GOES STALE ON ITS OWN: the undo affordance. A
 * row can read "Undo · 6s" while the thing it promises to undo has already
 * happened — the agent consumed the standing authorisation, or the host
 * replayed the call, in the seconds since the approve response was applied.
 * `Decision.undoable` is the SERVER's answer to whether that has happened, and
 * `undoSecondsLeft` (decision-copy.ts) already gates on it before it gates on
 * the clock. The countdown alone is not a safety property — it just measures
 * time, and time is not the thing that closes the window. So this file's job
 * is not to invent an outcome, it is to keep HEARING the server's: while a row
 * is inside its own undo window, or the host still owes it an outcome, we poll
 * that one row and apply whatever it says, so the affordance can go away the
 * moment it is no longer true rather than sitting there until the ten seconds
 * run out on the clock alone.
 *
 * AND A ROW KEEPS ITS TASK LABEL THROUGH ITS ANSWERS AND ITS UNDO WINDOW
 * (TASK-933). The host names the task an approval came from (`checkIn`) on an
 * open row only, so the approve and dismiss answers, a refused undo and every
 * poll of a receipt carry null, and so does any answer whose label lookup
 * missed its deadline. Today groups approvals under their task by that label,
 * so swapping such an answer in verbatim would move the receipt out of its
 * task's block. Every single-row answer therefore keeps the label the row
 * already had when it carries none (`keepCheckIn`); a new label replaces the
 * old. A list read still decides an open row's label: it is the server's fresh
 * word on it (a deleted task, an owner change).
 *
 * AND AN APPROVED ROUTINE CHANGE IS ANNOUNCED ONCE (TASK-939). Whichever answer
 * or poll first carries its success (`routineOutcome: 'succeeded'`) tells the
 * queue's owner (`onRoutineChangeSucceeded`), so the shell can read the tasks
 * list again. The set of ids already announced lasts as long as the queue: one
 * id per change.
 */
import { isRoutineDecision } from '@/components/workspace/decision-copy';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  workspaceApi,
  WorkspaceApiError,
  type Decision,
  type ThreadMessage,
} from './workspace-api';
import {
  DECISION_ACTION_FAILED,
  DECISION_UNDO_TOO_LATE,
  undoSecondsLeft,
} from '@/components/workspace/decision-copy';
import { isJustResolved, isOpenDecision } from './workspace-types';

/**
 * How often we re-read a row that can still be undone, or whose outcome we are
 * waiting for. Usually that is the ten-second window and a moment after it. It
 * can be longer (a slow tool, a host that is restarting), and the re-read goes
 * on for as long as the outcome is missing.
 */
const UNDO_POLL_MS = 1000;

/** And how often once `POLL_FAILURES_BEFORE_NOTE` of them in a row have failed. */
const FAILING_POLL_MS = 10_000;

/**
 * How many failures in a row on ONE row before the re-read leaves a trace.
 *
 * Three, so a single blip stays quiet — the poll is deliberately silent to a
 * person and this does not change that — but a genuinely broken route says so
 * to a developer instead of looking exactly like the bug it was added to fix.
 */
const POLL_FAILURES_BEFORE_NOTE = 3;

/**
 * Why the queue could not be read — in the two shapes that call for different
 * sentences.
 *
 * `expired` is a 401. The read did not fail, it was REFUSED: the session this
 * tab is holding is no longer valid, and it will go on being refused until the
 * reader signs in again. "Try again" is the wrong offer there — it points at a
 * button that cannot work — and "something went wrong" is the wrong sentence,
 * because nothing did. The person is signed out, which is both knowable and
 * fixable, and only the status can tell us.
 *
 * `failed` is everything else: an unreachable host, a 500, a body we could not
 * parse. Those are blips, and trying again is exactly right for them.
 *
 * Modelled on `UserFilesError` in `user-files.ts`, which draws the same line
 * at 503 for the same reason. The route answers 401 from `authOr401` alone —
 * i.e. `auth:require-user` rejected — so a 401 is evidence about the SESSION
 * and never about this route's own authority.
 *
 * `detail` is for LOGS. No surface renders it. It used to read
 * `workspace /decisions → 401` — a request path, not a sentence anybody can
 * act on — and since TASK-288 gave `WorkspaceApiError` authored copy it is a
 * plain sentence instead. Still logs-only: the surfaces here choose their own
 * words from `kind`, which is the whole point of splitting the two.
 */
export interface DecisionReadError {
  kind: 'expired' | 'failed';
  detail: string;
}

function toDecisionReadError(e: unknown): DecisionReadError {
  const detail = e instanceof Error ? e.message : String(e);
  if (e instanceof WorkspaceApiError && e.status === 401) {
    return { kind: 'expired', detail };
  }
  return { kind: 'failed', detail };
}

/**
 * A fresh queue read, plus the receipts it does not know about (TASK-509).
 *
 * `GET /api/workspace/decisions` lists OPEN rows only — `decisions:list`'s
 * default status set — so a row resolved a moment ago is, correctly, not in
 * it. But that row is still on screen as its own receipt, carrying the
 * ten-second Undo, and a re-read is exactly what follows an in-thread answer:
 * the turn resumes, finishes, and the thread asks the shell to refresh. Taking
 * the read verbatim removed the row the person had just answered, the thread's
 * `ApprovalCard` (which looks its decision up by id) rendered nothing, and
 * focus fell from the receipt to `<body>` about 0.6s after the click —
 * measured on the TASK-358 walk. Today only looked immune because nothing on
 * Today triggers that refresh.
 *
 * So a row survives a read that omits it iff `isJustResolved` still draws it —
 * the same predicate Today uses, so the two surfaces cannot disagree about the
 * same receipt — or it is still waiting to hear how it went (`awaitsOutcome`).
 *
 * Which direction it fails in: CLOSED for anything still asking a question. An
 * OPEN row the server stopped listing is dropped as before — it was answered
 * or expired somewhere else, and keeping it would offer buttons for a question
 * that is already closed. A row the server DOES list is always the server's
 * copy. Retained rows go after the fresh ones, in the order they already had.
 *
 * ONE EXCEPTION TO "THE SERVER'S COPY WINS" (TASK-530): `newer`, the rows a
 * click changed AFTER this read was issued. The read's snapshot of those rows
 * predates the person's own action, so it knows less than we do. The case that
 * found it is Undo: a refresh issued while the row was still resolved (the
 * resumed turn's `onDone`) lands after the undo reopened it. The row is open
 * locally, so the receipt rule above does not keep it, and the read's list
 * omits it — so the reopened card unmounted and focus fell to `<body>`, the
 * TASK-509 symptom in the other direction. The approve direction is the same
 * race: a read issued before the click still lists the row OPEN, and applying
 * it would put the buttons back over a question just answered.
 *
 * Which direction THIS fails in: it keeps our copy for exactly one read — the
 * ones already in flight when the click landed. Every read issued after it
 * applies normally, so an open row answered elsewhere is still dropped by the
 * next read, never kept indefinitely.
 */
function awaitsOutcome(d: Decision): boolean {
  return d.outcomePending === true || (d.approvalScope === 'agent-routines' && d.consentDeliveryState === 'pending') || ((isRoutineDecision(d) || d.approvalScope === 'agent-routines') && d.routineOutcome == null && (d.status === 'executed' || d.status === 'approved-pending-agent'));
}

function mergeReadWithReceipts(
  prev: readonly Decision[],
  fresh: readonly Decision[],
  now: number,
  newer: ReadonlySet<string>,
): Decision[] {
  const had = new Map(prev.map((d) => [d.id, d]));
  const listed = new Set(fresh.map((d) => d.id));
  const merged = fresh.map((d) => {
    const ours = had.get(d.id);
    if (ours === undefined) return d;
    return newer.has(d.id) ? ours : keepSeen(ours, d, now);
  });
  const kept = prev.filter(
    (d) => !listed.has(d.id) && (newer.has(d.id) || isJustResolved(d, now) || awaitsOutcome(d)),
  );
  return [...merged, ...kept];
}

/**
 * A fresh THREAD read, plus the approval pointers it no longer carries for a
 * row the queue is still drawing (TASK-536).
 *
 * `mergeReadWithReceipts` above is half of this. An in-thread answer is
 * followed by two reads, and the queue's is only one of them: the thread
 * re-reads `GET /api/workspace/agents/:id` too, and the server builds its
 * approval pointers from OPEN decisions only. The card is drawn only where a
 * pointer is, so the thread's read took the receipt away even while the queue
 * was keeping it — the card unmounted and focus fell to `<body>` ~1.2s after
 * the click (measured on the TASK-358 walk). The server is right not to invent
 * a receipt: on a fresh page load there is none to show.
 *
 * ONE RULE, NOT TWO (invariant 4). A dropped pointer survives iff the queue
 * still holds its row AND that row is either open or `isJustResolved` — the
 * predicate the queue and Today already use. So the thread cannot keep a
 * receipt the queue has let go of, and cannot let go of one Today still shows.
 * The open case is the queue's own TASK-530 rule arriving here: a thread read
 * issued while the row was resolved can land after an Undo reopened it, and the
 * reopened question must not vanish either. Whatever the queue decides about an
 * open row the server stopped listing, the card follows on its next read — it
 * draws from the queue, never from this pointer.
 *
 * WHERE IT GOES. Right after the nearest message before it that the fresh read
 * still has — where it was, with the continuation of the turn below it. That is
 * where the reader saw it while the turn streamed, and it is also what keeps it
 * MOUNTED: the transcript keys each message by position (`${index}:${id}`), so a
 * receipt that moved would remount, and a remount drops focus exactly as an
 * unmount does.
 *
 * AND A POINTER THE FRESH READ STILL CARRIES STAYS PUT TOO (TASK-543). The
 * server appends every open pointer AFTER all the turns, so the moment a row
 * is open again — an Undo reopened it — the next read puts it below the
 * continuation, one slot further down than the receipt it was kept as. The
 * card remounted and `ThreadApproval` handed focus from the reopened question
 * to the conversation region, ~2.6s after the Undo (measured on the TASK-358
 * walk). A turn landing above an open card's tail pointer does the same thing
 * with no Undo at all. So every pointer the PREVIOUS read had is held in its
 * slot, whether the fresh read dropped it (and the rule above keeps it) or
 * carries it again. Only a pointer new to this read takes the server's place.
 *
 * Which direction it fails in: CLOSED. Only a pointer the previous read had,
 * for a row the queue is still drawing, can come back; the caller applies this
 * only within one conversation; and every later read re-asks, so a pointer
 * lasts no longer than its row's receipt. Holding a carried pointer in place
 * changes where it is drawn, never whether.
 */
export function keepAnsweredApprovals(
  prev: readonly ThreadMessage[],
  fresh: readonly ThreadMessage[],
  decisions: readonly Decision[],
  _now: number,
): ThreadMessage[] {
  const freshById = new Map(fresh.map((m) => [m.id, m]));
  const still = (decisionId: string): boolean => {
    const d = decisions.find((x) => x.id === decisionId);
    return d !== undefined;
  };
  /** Anchor message id (or `null` for "before everything") → pointers after it. */
  const after = new Map<string | null, ThreadMessage[]>();
  /** Fresh pointers drawn at their previous slot instead of the server's. */
  const held = new Set<string>();
  let anchor: string | null = null;
  for (const m of prev) {
    const carried = freshById.get(m.id);
    if (m.kind !== 'approval') {
      if (carried !== undefined) anchor = m.id;
      continue;
    }
    if (carried !== undefined) {
      held.add(m.id);
      // The FRESH copy: the read is the source of truth for what it carries.
      after.set(anchor, [...(after.get(anchor) ?? []), carried]);
      continue;
    }
    if (!still(m.decisionId)) continue;
    after.set(anchor, [...(after.get(anchor) ?? []), m]);
  }
  if (after.size === 0) return [...fresh];
  const out: ThreadMessage[] = [...(after.get(null) ?? [])];
  for (const m of fresh) {
    if (held.has(m.id)) continue;
    out.push(m, ...(after.get(m.id) ?? []));
  }
  return out;
}

export interface DecisionQueue {
  decisions: Decision[];
  threadDecisions: Decision[];
  historyError: DecisionReadError | null;
  loading: boolean;
  /**
   * Non-null means we do not have the queue. Never rendered as an empty queue,
   * and `kind` decides which of two sentences the reader gets.
   */
  error: DecisionReadError | null;
  /** Rows with a POST in flight. Their controls are disabled, not hidden. */
  busyIds: ReadonlySet<string>;
  /** Per-row line from the last action that failed or was refused. */
  notices: ReadonlyMap<string, string>;
  approve: (id: string, scope?: 'once' | 'agent-routines') => void;
  dismiss: (id: string) => void;
  undo: (id: string) => void;
  clearNotice: (id: string) => void;
  refresh: () => Promise<void>;
}

/** A value we are willing to treat as a decision row. */
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/**
 * TASK-933 — `next`, carrying `prev`'s task label when `next` has none. A label
 * belongs to the row's conversation, so an answer without one (a resolved row,
 * or a lookup that missed its deadline) must not move the row out of its task's
 * block. A new label replaces the old.
 */
function keepCheckIn(prev: Decision, next: Decision): Decision {
  const had = prev.checkIn ?? null;
  return had !== null && (next.checkIn ?? null) === null ? { ...next, checkIn: had } : next;
}

/**
 * `next`, carrying what this page has seen of `prev` that a fresh copy from the
 * server doesn't say:
 *
 *  - WHEN ITS OUTCOME LANDED, if we were waiting for it, so that the receipt
 *    stays up for a while after the news and not only after the yes.
 *  - THAT UNDO IS OVER. A refused undo writes nothing, so a later read of the
 *    row can still answer `undoable: true` while the host has not made the call
 *    yet, and a browser clock that runs behind would offer the button again. A
 *    resolved row never becomes undoable a second time, so off stays off.
 *
 * A row that is open, or was, carries neither: it is a question again.
 */
function keepSeen(prev: Decision, next: Decision, now: number): Decision {
  if (isOpenDecision(prev) || isOpenDecision(next)) return next;
  const outcomeSeenAt =
    prev.outcomePending === true && next.outcomePending !== true
      ? new Date(now).toISOString()
      : prev.outcomeSeenAt;
  return {
    ...next,
    undoable: prev.undoable && next.undoable,
    ...(outcomeSeenAt === undefined ? {} : { outcomeSeenAt }),
  };
}

export interface DecisionQueueHooks {
  conversationScope?: { agentId: string; conversationId: string } | null;
  /**
   * TASK-278 — fires after an approve POST resolves with a row applied.
   * Carries the row and the approve response's `streamReqId` (null when no
   * turn runs to watch). A surface with an open thread uses it to attach a
   * stream consumer for the continuation; a surface with no thread (Today)
   * ignores it.
   */
  onDecisionApproved?: (decision: Decision, streamReqId: string | null) => void;
  /**
   * TASK-574 — fires when an undo POST answers `undone: true`, and ONLY then:
   * the server took the approval back, so a continuation the host was holding
   * for the end of the undo window will never run. The thread surface drops
   * its deferred attach (`continuationActions.cancelApprovedTurn`). A refused
   * undo (`undone: false`) or a failed POST leaves the approval — and the
   * continuation — standing, so it says nothing.
   */
  onDecisionUndone?: (decisionId: string) => void;
  /**
   * TASK-939 — fires once per decision, when an answer or a poll of its row
   * first says its approved routine change succeeded (`routineOutcome:
   * 'succeeded'`): a task was started, edited or deleted, or a check-in was
   * started. The shell reads the tasks list again when it fires.
   *
   * An unattended create, edit or delete is replayed inside the approve
   * request, so the approve answer already says so. So is an unattended
   * standing (`agent-routines`) approval whose consent was delivered in that
   * request. A fire-now, an attended approval, or a standing one whose consent
   * is still pending says so on a later poll.
   *
   * A failed change, an Undo the server accepted and any other approval don't
   * fire it, and nor does a dismissal: none of them changes a task. An Undo
   * refused because the change already ran, or a dismissal that lost the race
   * to an approval elsewhere, is answered with the stored row; when that row
   * carries the change's success, it fires, once.
   *
   * A subscriber that throws is logged and goes no further (see
   * `noteRoutineChange`).
   */
  onRoutineChangeSucceeded?: (decision: Decision) => void;
}

export function useDecisionQueue(hooks?: DecisionQueueHooks): DecisionQueue {
  const { onDecisionApproved, onDecisionUndone, onRoutineChangeSucceeded } = hooks ?? {};
  const scope = hooks?.conversationScope ?? null;
  const scopeAgent = scope?.agentId ?? null;
  const scopeConversation = scope?.conversationId ?? null;
  const scopeKey = JSON.stringify([scopeAgent, scopeConversation]);
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;
  const [historyError, setHistoryError] = useState<DecisionReadError | null>(null);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<DecisionReadError | null>(null);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const [notices, setNotices] = useState<ReadonlyMap<string, string>>(new Map());

  /**
   * Bumped on every read. A response older than the newest request is dropped —
   * without this, a slow first fetch landing after a fast refresh would put the
   * pre-approval row back on screen, undoing a resolution in the UI only.
   */
  const readId = useRef(0);

  /**
   * Row id → the newest read id that was already issued when a click's server
   * row was applied to it (TASK-530). A read whose id is at or below that
   * number started before the click, so it may not overwrite or drop the row —
   * see `mergeReadWithReceipts`. Only the newest read ever applies, so once one
   * lands every entry is moot and the map is cleared.
   */
  const appliedAtRead = useRef(new Map<string, number>());

  /*
   * TASK-939 — the newest `onRoutineChangeSucceeded`, read through a ref like
   * `decisionsRef` below, so a caller passing a new function on every render
   * never re-subscribes the poll; and the ids already announced. Declared up
   * here, before `act`, whose dependency list reads `noteRoutineChange` during
   * render.
   */
  const routineSucceededRef = useRef(onRoutineChangeSucceeded);
  routineSucceededRef.current = onRoutineChangeSucceeded;
  const announcedRoutineChanges = useRef(new Set<string>());

  /**
   * Announce `row`'s routine change if this is the first word that it went
   * through. Called with a row an answer or a poll handed back, after it is
   * applied and never inside a state updater: React may run an updater twice,
   * and this reaches outside the queue. Stable, so listing it changes neither
   * `act` nor the poll.
   *
   * A subscriber that throws is the subscriber's failure, not the queue's: it
   * is logged here and goes no further, so this subscriber never makes an
   * approval the server accepted read as one that didn't reach it, and never
   * makes a poll that answered count as a failed re-read.
   */
  const noteRoutineChange = useCallback((row: Decision) => {
    if (row.routineOutcome !== 'succeeded') return;
    if (announcedRoutineChanges.current.has(row.id)) return;
    announcedRoutineChanges.current.add(row.id);
    try {
      routineSucceededRef.current?.(row);
    } catch (err) {
      console.warn(`[decisions] announcing the routine change of ${row.id} failed`, err);
    }
  }, []);

  const reading = useRef(false);
  const refresh = useCallback(async () => {
    reading.current = true;
    const id = ++readId.current;
    setLoading(true);
    const [queue, history] = await Promise.allSettled([
      workspaceApi.decisions(),
      scopeAgent !== null && scopeConversation !== null
        ? workspaceApi.conversationDecisions(scopeAgent, scopeConversation)
        : Promise.resolve({decisions: [] as Decision[]}),
    ]);
    if (readId.current === id) reading.current = false;
    if (readId.current !== id || scopeRef.current !== scopeKey) return;
    const newer = new Set<string>();
    for (const [rowId, at] of appliedAtRead.current) if (at >= id) newer.add(rowId);
    appliedAtRead.current.clear();
    setDecisions(prev => {
      const open = queue.status === 'fulfilled' ? queue.value.decisions : prev.filter(isOpenDecision);
      const thread = history.status === 'fulfilled' ? history.value.decisions.filter(d => d.agentId === scopeAgent && d.conversationId === scopeConversation)
        : prev.filter(d => d.agentId === scopeAgent && d.conversationId === scopeConversation);
      return mergeReadWithReceipts(prev, [...new Map([...thread, ...open].map(d => [d.id,d])).values()], Date.now(), newer);
    });
    setError(queue.status === 'rejected' ? toDecisionReadError(queue.reason) : null);
    setHistoryError(history.status === 'rejected' ? toDecisionReadError(history.reason) : null);
    setLoading(false);
  }, [scopeAgent, scopeConversation, scopeKey]);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (scopeAgent === null || scopeConversation === null) return;
    const timer = setInterval(() => { if (!reading.current && document.visibilityState !== 'hidden') void refresh(); }, 10_000);
    return () => clearInterval(timer);
  }, [scopeAgent, scopeConversation, refresh]);
  const setNotice = useCallback((id: string, line: string | null) => {
    setNotices((prev) => {
      const next = new Map(prev);
      if (line === null) next.delete(id);
      else next.set(id, line);
      return next;
    });
  }, []);

  const clearNotice = useCallback(
    (id: string) => setNotice(id, null),
    [setNotice],
  );

  /**
   * Swap one row for the version the server just handed back.
   *
   * Keyed on id and positional — a resolved decision stays exactly where it was
   * in the list until the next read, so the row a person just acted on turns
   * into its own receipt under their cursor instead of vanishing and reflowing
   * everything below it. It keeps its task label too (`keepCheckIn`), so it
   * stays under its task on Today.
   */
  const applyServerRow = useCallback((row: Decision) => {
    const now = Date.now();
    appliedAtRead.current.set(row.id, readId.current);
    setDecisions((prev) => {
      const at = prev.findIndex((d) => d.id === row.id);
      if (at === -1) return [...prev, row];
      const next = [...prev];
      next[at] = keepCheckIn(prev[at]!, keepSeen(prev[at]!, row, now));
      return next;
    });
  }, []);

  /**
   * Swap in a row a POLL just read back — never one a click produced.
   *
   * This is the race guard. A poll already in flight when the person clicks
   * Undo can land AFTER the undo's own response, and without this check it
   * would put the just-approved row back on screen: the click would visibly
   * un-happen. So a polled row is only ever applied while it is STILL being
   * watched — still in the list, and still inside its own undo window or
   * waiting for its outcome at the moment we are about to apply it. Once a row
   * stops being watchable (undone, or nothing left to hear), no poll response
   * may touch it again.
   */
  const applyPolledRow = useCallback((row: Decision) => {
    const now = Date.now();
    setDecisions((prev) => {
      const at = prev.findIndex((d) => d.id === row.id);
      if (at === -1) return prev;
      if (undoSecondsLeft(prev[at]!) <= 0 && !awaitsOutcome(prev[at]!)) return prev;
      const next = [...prev];
      next[at] = keepCheckIn(prev[at]!, keepSeen(prev[at]!, row, now));
      return next;
    });
  }, []);

  /**
   * One shape for all three actions: mark busy, POST, apply what came back.
   *
   * `read` turns the response into either the server's row plus an optional
   * notice, or `null` — which means the server answered but told us nothing we
   * can render, and that is a failure, not a quiet success.
   */
  const act = useCallback(
    <T>(
      id: string,
      post: () => Promise<T>,
      read: (out: T) => { decision: Decision | null; notice: string | null },
      /**
       * TASK-278 — sees the RAW post output on success (with the applied
       * row), so the approve path can hand the continuation id to whoever
       * renders the thread. Never called on failure or on a response with
       * nothing to apply: there is no continuation to attach to then.
       */
      report?: (raw: T, decision: Decision) => void,
    ) => {
      if (busyIds.has(id)) return; // Second click on an in-flight row: absorbed.
      setBusyIds((prev) => new Set(prev).add(id));
      setNotice(id, null);
      void (async () => {
        try {
          const raw = await post();
          const { decision, notice } = read(raw);
          /*
            The routes 404 rather than answering 200 with a null row, so a
            missing `decision` here means the response was not the shape we
            asked for. Either way there is nothing to apply, and "nothing to
            apply" must never be rendered as a quiet success.

            Checked as an OBJECT, not just non-null, for parity with the two
            READ paths that `checkedRead` guards in `workspace-api.ts`. A
            truthy non-record (`42`, `"gone"`) passes a `!= null` test and
            lands in state as a row nothing can render: `decisionOutcome`
            switches on `d.status`, has no `default`, and returns `undefined`
            for a status it does not know — while its declared type says
            `DecisionOutcome | null`, so a caller that trusts "non-null means
            safe to dereference" crashes. Cheaper to reject it here than to
            harden every reader.
          */
          if (!isRecord(decision)) {
            setNotice(id, DECISION_ACTION_FAILED);
            return;
          }
          applyServerRow(decision);
          setNotice(id, notice);
          // TASK-939 — an approve answer, an Undo refused because the change
          // already ran, or a dismissal that lost the race to an approval
          // elsewhere can be the first word that it went through. Before
          // `report`: it can't throw, and a continuation that throws must not
          // skip it (an unattended change's answer is the only word we get).
          noteRoutineChange(decision);
          report?.(raw, decision);
        } catch (err) {
          // Quiet in the UI is not silent anywhere else. The READ path
          // (`checkedRead`) logs its failure too, and this is the one
          // decision path that still discarded its cause entirely. The user
          // gets the authored notice below; an operator gets the reason.
          console.warn(`[decisions] the ${id} action did not reach the server`, err);
          // The row is untouched — we never changed it — so there is nothing to
          // roll back. What there IS, is a person who clicked a button and is
          // owed an answer.
          setNotice(id, DECISION_ACTION_FAILED);
        } finally {
          setBusyIds((prev) => {
            const next = new Set(prev);
            next.delete(id);
            return next;
          });
        }
      })();
    },
    [applyServerRow, busyIds, setNotice, noteRoutineChange],
  );

  const approve = useCallback(
    (id: string, scope?: 'once' | 'agent-routines') =>
      act(
        id,
        () => scope === undefined ? workspaceApi.approveDecision(id) : workspaceApi.approveDecision(id, scope),
        (out) => ({ decision: out.decision, notice: null }),
        // TASK-278 — hand the continuation id to the thread surface. `??`
        // null: a host predating TASK-278 answers no `streamReqId` at all,
        // which is absence, never a stream.
        //
        // TASK-574 — the thread attaches at `pendingUntil`, when the host
        // tells the agent. The row carries it (the wire maps the deferred
        // delivery onto it); the response's own `pendingUntil` is the same
        // fact, used only when the row did not carry it.
        (out, decision) =>
          onDecisionApproved?.(
            decision.pendingUntil == null && typeof out.pendingUntil === 'string'
              ? { ...decision, pendingUntil: out.pendingUntil }
              : decision,
            out.streamReqId ?? null,
          ),
      ),
    [act, onDecisionApproved],
  );

  const dismiss = useCallback(
    (id: string) =>
      act(
        id,
        () => workspaceApi.dismissDecision(id),
        (out) => ({ decision: out.decision, notice: null }),
      ),
    [act],
  );

  const undo = useCallback(
    (id: string) =>
      act(
        id,
        () => workspaceApi.undoDecision(id),
        (out) => ({
          /*
            A REFUSAL RETIRES THE AFFORDANCE (TASK-441).

            `undone: false` with a row attached is the server refusing, not
            failing: there was nothing left to take back. The row it hands back
            on that path is the stored row UNCHANGED — a refusal writes
            nothing, which is right — so when the refusal is the ten seconds
            running out server-side, `undoable` is still whatever it was before
            the click: true. Applying that row verbatim is what left the button
            on screen, counting down the rest of the window and pressable
            again, against a decision that can no longer be undone (measured on
            the TASK-358 walk).

            So we record the server's own verdict on the row we keep. This is
            not the decision machine rebuilt on the client — nothing is
            re-derived, and no clock is consulted. It is the one fact this
            response carries, written where `undoSecondsLeft` will read it, so
            the Undo control unmounts in every renderer at once.

            The server narrows the same field on the same condition
            (`undoDecision` in `server/routes-workspace.ts`). Two enforcement
            points on purpose, in the shape `@ax/decisions` already uses for
            the consumed/replayed guard: this one also holds against a host
            that predates that fix, which is exactly the host the walk ran on.

            Which direction it fails in: CLOSED. It only ever turns `undoable`
            from true to false, only on `undone: false`, and no later read can
            turn it back on. A row still waiting for its outcome goes on being
            read, and those reads can still say true; `keepSeen` holds it off.

            `isRecord` first so the narrowing cannot manufacture a row: the
            guard in `act` rejects a non-record body, and spreading `42` into
            an object would sneak `{ undoable: false }` past it.
          */
          decision:
            !out.undone && isRecord(out.decision)
              ? { ...out.decision, undoable: false }
              : out.decision,
          // Saying nothing here would leave the button looking broken; saying
          // "undone" would be a lie.
          notice: out.undone ? null : DECISION_UNDO_TOO_LATE,
        }),
        // TASK-574 — only a genuine take-back cancels the deferred
        // continuation; `=== true` so a malformed answer cancels nothing.
        (out) => {
          if (out.undone === true) onDecisionUndone?.(id);
        },
      ),
    [act, onDecisionUndone],
  );

  /*
   * The interval reads these two through refs rather than through the state
   * values directly, so applying a polled row (or a click starting a busy
   * POST) never has to re-subscribe the effect below — it just changes what
   * the next tick sees.
   */
  const decisionsRef = useRef(decisions);
  decisionsRef.current = decisions;
  const busyIdsRef = useRef(busyIds);
  busyIdsRef.current = busyIds;

  /**
   * Consecutive re-read failures per row, and when the last one was. A ref and
   * not state: nothing on screen is allowed to change because a poll failed, so
   * re-rendering over it would be the opposite of the point.
   */
  const pollFailures = useRef(new Map<string, { runs: number; at: number }>());

  /** Rows whose re-read is still out. One that hangs must not be joined by another every second. */
  const pollsOut = useRef(new Set<string>());

  /**
   * The set of rows still worth re-reading, as a STABLE
   * string key — sorted ids, joined. Using the ids (not the `Decision`
   * objects, which are replaced wholesale on every apply) means the effect
   * below only re-runs when a row starts or stops being watchable, not on
   * every clock tick or every poll response.
   */

  const watchedKey = decisions
    .filter((d) => undoSecondsLeft(d) > 0 || awaitsOutcome(d))
    .map((d) => d.id)
    .sort()
    .join(',');

  // Signed out: every re-read would be refused too. The page says so, and a read
  // of the queue that works again (`refresh`) starts this up where it left off.
  const signedOut = error?.kind === 'expired';

  useEffect(() => {
    if (watchedKey === '' || signedOut) return;
    const id = setInterval(() => {
      const watched = decisionsRef.current.filter((d) => undoSecondsLeft(d) > 0 || awaitsOutcome(d));
      if (watched.length === 0) {
        clearInterval(id);
        pollFailures.current.clear();
        return;
      }
      // A row that has left its window will never be polled again, so its
      // failure tally is dead weight. Dropped here rather than left to grow
      // for as long as the tab stays open.
      for (const key of pollFailures.current.keys()) {
        if (!watched.some((d) => d.id === key)) pollFailures.current.delete(key);
      }
      for (const d of watched) {
        // A POST is already in flight for this row (e.g. the person just hit
        // Undo) — a poll racing that response is exactly what `applyPolledRow`
        // guards against, but there is no reason to fire the extra request.
        if (busyIdsRef.current.has(d.id) || pollsOut.current.has(d.id)) continue;
        // A server that stays down is asked less often, but it is still asked:
        // the outcome is owed for as long as the row says it is coming.
        const failing = pollFailures.current.get(d.id);
        if (
          failing !== undefined &&
          failing.runs >= POLL_FAILURES_BEFORE_NOTE &&
          Date.now() - failing.at < FAILING_POLL_MS
        )
          continue;
        pollsOut.current.add(d.id);
        void workspaceApi
          .decision(d.id)
          .then((out) => {
            pollFailures.current.delete(d.id);
            applyPolledRow(out.decision);
            if (out.decision.approvalScope === 'agent-routines' && out.decision.consentDeliveryState !== d.consentDeliveryState) {
              window.dispatchEvent(new CustomEvent('ax:routine-permissions-changed', { detail: { agentId: d.agentId } }));
            }
            // TASK-939 — a fire-now, an attended approval or a standing one whose
            // consent was pending first says it went through here. Even when the
            // race guard keeps the row as it is, the server's word that a task
            // changed still stands.
            noteRoutineChange(out.decision);
          })
          // A FAILED poll changes nothing and sets no notice. The row keeps
          // saying what the server last told us: a transient network blip
          // must never blank or alter a receipt, and nobody clicked anything
          // here, so nobody is owed an answer for it. Undo also stays honest
          // whatever happens here — the server refuses a late one and the row
          // says so — so a blip costs punctuality, never correctness.
          //
          // TWO ANSWERS ARE NOT A BLIP. 404: the row is gone, or no longer this
          // person's to see, so it leaves the list as it would on a fresh read.
          // 401: the session is over, which the page says in its own words.
          //
          // But SILENT and INVISIBLE are different things. If this route were
          // actually broken, every symptom above is by design: no notice, no
          // changed row, just a row that stays behind what happened. So a
          // run of failures on one row leaves a trace for whoever is looking.
          // Dev-only and once per run, because this is a developer's signal,
          // not a user's: a person watching a countdown is owed nothing, and a
          // console line per second would bury the one that matters.
          .catch((err: unknown) => {
            const status = err instanceof WorkspaceApiError ? err.status : null;
            if (status === 404) {
              setDecisions((prev) => prev.filter((x) => x.id !== d.id));
              return;
            }
            if (status === 401) {
              setError(toDecisionReadError(err));
              return;
            }
            const runs = (pollFailures.current.get(d.id)?.runs ?? 0) + 1;
            pollFailures.current.set(d.id, { runs, at: Date.now() });
            if (runs === POLL_FAILURES_BEFORE_NOTE && import.meta.env.DEV) {
              console.debug(
                `[decisions] the re-read of ${d.id} has failed ${runs}x; ` +
                  'its Undo control and its outcome may be behind the server',
              );
            }
          })
          .finally(() => pollsOut.current.delete(d.id));
      }
    }, UNDO_POLL_MS);
    return () => clearInterval(id);
  }, [watchedKey, signedOut, applyPolledRow, noteRoutineChange]);

  return {
    decisions,
    threadDecisions: decisions.filter(d => d.agentId === scopeAgent && d.conversationId === scopeConversation),
    historyError,
    loading,
    error,
    busyIds,
    notices,
    approve,
    dismiss,
    undo,
    clearNotice,
    refresh,
  };
}
