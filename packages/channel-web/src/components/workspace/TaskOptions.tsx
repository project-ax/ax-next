/**
 * TaskDeleteDialog: the confirm behind the task page's ⋯ › "Delete task…"
 * (the minimal redesign, 2026-10-29). It replaces the "Task options"
 * collapsible at the bottom of the page. Its other two pieces moved: the
 * webhook signing secret lives in the App updates row (`TaskAppUpdates`), and
 * the agent-wide "what it can do without asking" lives in the agent's Settings
 * (`RoutinesTab`), linked from the About list.
 *
 * It asks once (`ConfirmAction`: Cancel, then "Delete task"), and offers the
 * gentler thing first: a running task can be paused instead, which keeps it
 * and its history. "Pause instead" sits in the confirm's body with its hint.
 * Delete goes through the routines admin route (`routineApi.remove`) against
 * the revision the page last read, so a task changed elsewhere is refused
 * rather than deleted blind.
 *
 * THE REQUEST ID (`TaskOptions`' rule, kept). A delete nobody could confirm
 * (no answer, a 5xx) may or may not have happened. Pressing Delete again sends
 * the very same request, even after Cancel and reopening, so the server
 * replays its answer instead of deleting twice. An answered refusal ends the
 * request; a revision conflict also asks the page to read the task again
 * (`onRefresh`), and the next press is a new request against what it read.
 * While a request is still open, Pause instead stays off: the task may be
 * gone. Each failure is worded from its status (an ended session, a task
 * that's gone, one that's no longer theirs, one changed elsewhere), and
 * `ConfirmAction` shows it, guards a second press, holds the confirm open
 * while the delete is on its way, and drops the last failure however it's
 * closed.
 *
 * A landed delete is announced (`onWriteSucceeded`) even if the page has gone
 * meanwhile; only a page still there moves on to Tasks (`onDeleted`).
 */
import { useEffect, useRef, useState } from 'react';
import { Pause } from 'lucide-react';
import { Button, ConfirmAction, Stack, Text, type DialogFailure } from '@project-ax/ui';
import { HTTP_SESSION_ENDED, logRequestFailure } from '@/lib/http';
import { routineApi, RoutineApiError } from '@/lib/routines';

/** A failed delete, one sentence per answer, worded from the status and never the message. */
type Failure = 'unconfirmed' | 'expired' | 'gone' | 'forbidden' | 'changed' | 'refused';
const FAILURE_COPY: Record<Failure, DialogFailure> = {
  unconfirmed: 'We couldn’t confirm the task was deleted. Try again, and it won’t happen twice.',
  // A session running out isn't a malfunction (`lib/read-register.ts`): drawn in the quiet register.
  expired: { message: HTTP_SESSION_ENDED, tone: 'info' },
  gone: 'This task isn’t available anymore. It may have been deleted.',
  forbidden: 'We couldn’t delete this task. You may not manage this agent’s tasks any more.',
  changed: 'This task changed while you had it open. We’ve loaded the latest, so try again.',
  refused: 'We couldn’t delete this task just now. Try again.',
};

/** What the confirm's `onConfirm` throws: the failure, for `errorMessage` to word. */
class DeleteFailed extends Error {
  constructor(readonly failure: Failure) {
    super(failure);
  }
}

function failureOf(status: number): Exclude<Failure, 'unconfirmed'> {
  switch (status) {
    case 401:
      return 'expired';
    case 404:
      return 'gone';
    case 403:
      return 'forbidden';
    case 409:
      return 'changed';
    default:
      return 'refused';
  }
}

export function TaskDeleteDialog({
  open,
  onOpenChange,
  agentId,
  routineId,
  name,
  revision,
  repeat,
  canPauseInstead,
  onPauseInstead,
  onWriteSucceeded,
  onDeleted,
  onRefresh,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agentId: string;
  routineId: string;
  /** The task's name, agent-written: drawn only as text. */
  name: string;
  /** The revision the page last read: the delete's `expectedRevision`. */
  revision: string;
  /** A Repeat job says "runs" where a task says "check-ins". */
  repeat: boolean;
  /** The task is running and the viewer may pause it: offer that first. */
  canPauseInstead: boolean;
  onPauseInstead: () => void;
  onWriteSucceeded: () => void;
  onDeleted: () => void;
  /** A revision conflict: read the task again. */
  onRefresh: () => void;
}) {
  // The open request: its id is kept until it's answered, across Cancel and reopening. `requestOpen` mirrors it for
  // the render (Pause instead), since a ref change alone doesn't redraw the body.
  const operation = useRef<{ requestId: string; revision: string } | null>(null);
  const [requestOpen, setRequestOpen] = useState(false);
  function setOperation(next: { requestId: string; revision: string } | null) {
    operation.current = next;
    setRequestOpen(next !== null);
  }
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  async function remove() {
    const current = operation.current ?? { requestId: crypto.randomUUID(), revision };
    setOperation(current);
    try {
      await routineApi.remove({
        agentId,
        routineId,
        expectedRevision: current.revision,
        requestId: current.requestId,
      });
    } catch (error) {
      logRequestFailure(error, 'task-delete');
      const answered = error instanceof RoutineApiError && error.status >= 400 && error.status < 500;
      if (answered) {
        setOperation(null);
      }
      const failed = answered ? failureOf(error.status) : 'unconfirmed';
      if (failed === 'changed' && alive.current) onRefresh();
      throw new DeleteFailed(failed);
    }
    setOperation(null);
    onWriteSucceeded();
    if (alive.current) onDeleted();
  }

  return (
    <ConfirmAction
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete “${name}”?`}
      description={
        repeat
          ? 'It leaves Tasks and no new runs will start. A run that’s already going may finish.'
          : 'It leaves Tasks and no new check-ins will start. A check-in that’s already running may finish.'
      }
      confirmLabel="Delete task"
      onConfirm={remove}
      errorMessage={(err) => FAILURE_COPY[err instanceof DeleteFailed ? err.failure : 'refused']}
    >
      {canPauseInstead && (
        <Stack gap="sm" align="start">
          <Text role="body">Just need it to stop for a while? Pause it instead.</Text>
          {/* A delete nobody could confirm may have happened: until its retry is answered, pausing the task
              instead would only confuse it. The request, not the failure Notice, says so. */}
          <Button intent="secondary" icon={Pause} disabled={requestOpen} onClick={onPauseInstead}>
            Pause instead
          </Button>
        </Stack>
      )}
    </ConfirmAction>
  );
}
