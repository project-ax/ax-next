/**
 * `/workspace/tasks/<agentId>/<routineId>/checkins/<conversationId>` — one
 * task check-in, read-only (See what it did, TASK-911).
 *
 * It says when the check-in ran, why, and the report it ended with (with the
 * agent's reading, when the report sent one: TASK-956), then what the agent
 * said and every tool it ran. The page reads its own check-in
 * (`useTaskCheckin`), so it only fetches while it is mounted; the shell keys it
 * by the check-in's ids, since a refresh keeps what's on screen.
 *
 * NOTHING HERE SENDS. A check-in is a finished, unattended run, and nobody
 * reading it should be able to add to it, stop it or pick it back up. So the
 * transcript is the agent view's own renderer (`AgentConversation`) in
 * `readOnly` mode, which draws no composer (and with it no Stop) and turns
 * "Edit first" off, the one in-thread path that sends. Its `onSend` does
 * nothing anyway, and the page passes no `onStop`, makes no `workspaceApi`
 * write and opens no chat or stream. The only controls it hands the thread are
 * the approval cards' buttons: those cards are the decision queue's own rows,
 * answered exactly as on Today (decisions row 7).
 *
 * AGENT-WRITTEN TEXT IS DRAWN AS TEXT, outside the transcript. The report's
 * update, its reading's label (TASK-956) and a failed check-in's reason were
 * written by a model or carry text from outside, and the server fenced all
 * three to one line before they left (`server/routes-workspace.ts`; the label
 * to 40 code points, beside a finite number). Here they are only React text
 * children: never `dangerouslySetInnerHTML`, never the markdown renderer, so
 * `**bold**` or `<img>` shows as those characters, and the reading's line says
 * it is the agent's. The task's name is text too: it labels the header's link
 * back to the task, and the only attributes built from it are that link's name
 * ("Back to {name}") and its inert `title`, both set by the package. The transcript is
 * drawn only by `AgentConversation`, exactly as the agent view draws it: its
 * markdown shows an image as its alt text, so nothing a model wrote makes the
 * browser fetch, and it leaves file links out of prose.
 */
import { useLayoutEffect, useState } from 'react';
import { AsyncState, Notice, Section, Stack, StatusMark, Text, WorkspacePage } from '@project-ax/ui';
import { HTTP_SESSION_ENDED } from '@/lib/http';
import { momentWords } from '@/lib/moment-words';
import { readNoticeTone } from '@/lib/read-register';
import { linkOf, routeLinkProps } from '@/lib/route-link';
import { RUN_SOURCE_WORDS } from '@/lib/routines';
import { TASK_GROUP_LABELS } from '@/lib/task-groups';
import { readingText } from '@/lib/task-reading';
import { runFailureText, updateText } from '@/lib/task-updates';
import type { DecisionQueue } from '@/lib/workspace-decisions';
import type { WorkspaceGrant } from '@/lib/workspace-grant-store';
import type { WorkspaceRoute } from '@/lib/workspace-route';
import type { TaskReadError } from '@/lib/workspace-task';
import { useTaskCheckin } from '@/lib/workspace-task-checkin';
import type { TaskCheckin } from '@/lib/workspace-types';
import { AgentConversation, approvalReadFrom } from './AgentConversation';
import { STATE_TONE } from './bits';

const LOAD_COPY: Record<TaskReadError, string> = {
  failed: 'We couldn’t load this check-in just now. Nothing was lost.',
  gone: 'We couldn’t find this check-in. It may be too old to open here, or it belongs to someone else.',
  expired: HTTP_SESSION_ENDED,
};
const REFRESH_FAILED =
  'We couldn’t refresh this check-in just now, so what you see may be out of date.';
const NOTHING_ELSE = 'There’s nothing else to show from this check-in.';
const NO_REASON = 'No reason was recorded.';


/**
 * Sends nothing. `readOnly` draws no composer and this page holds no way to
 * send, so a composer drawn by mistake would still reach nothing.
 */
const NO_SEND = (): void => {};
/**
 * No permission requests here. Presence routes a grant only to the agent's own
 * thread, and Today shows every one, so there is nothing for this page to add.
 */
const NO_GRANTS: readonly WorkspaceGrant[] = [];
/** `onGrantResolved` for a thread that draws no grants: nothing can call it. */
const IGNORE = (): void => {};
/** `onGranted` for a thread that draws no grants: nothing is picked back up from here. */
const NOT_GRANTED = async (): Promise<boolean> => false;

export function TaskCheckinPage({
  agentId,
  routineId,
  conversationId,
  onNavigate,
  decisions,
  onApprove,
  onDismiss,
  onUndo,
  busyIds,
  notices,
  decisionsError,
  onRetryDecisions,
}: {
  agentId: string;
  routineId: string;
  conversationId: string;
  onNavigate: (route: WorkspaceRoute) => void;
  /*
    The decision queue's own members, typed as the queue types them. AgentView
    types `onApprove` as `(id) => void` but hands `queue.approve` straight
    through, so Always Allow's scope still reaches the server there; only the
    type is narrower. Typed as the queue's own, the scope is visible here too.
  */
  decisions: DecisionQueue['decisions'];
  onApprove: DecisionQueue['approve'];
  onDismiss: DecisionQueue['dismiss'];
  onUndo: DecisionQueue['undo'];
  busyIds?: DecisionQueue['busyIds'];
  notices?: DecisionQueue['notices'];
  decisionsError: DecisionQueue['error'];
  onRetryDecisions: () => void;
}) {
  const { state, refresh } = useTaskCheckin(agentId, routineId, conversationId);
  const page = state.kind === 'ready' ? state.page : null;
  // The time in the title is read against the clock when the check-in last
  // arrived, not when the page first opened (`TaskBody`'s rule). A layout
  // effect, so a stale time never reaches the screen.
  const [now, setNow] = useState(() => new Date());
  useLayoutEffect(() => setNow(new Date()), [page]);
  const when = page === null ? null : momentWords(page.checkIn.firedAt, now);

  // The transcript is the one child that scrolls itself: with it on screen the
  // body is `fill`, so `Thread` stays the scroller and keeps to the newest line.
  // Everything else (loading, a failed read, nothing to show) is a `scroll` body.
  const transcriptShown = page !== null && page.thread.length > 0;

  return (
    <WorkspacePage
      title={page?.kind === 'repeat' ? page.sharedThread ? 'Shared run thread' : 'Run transcript' : when === null ? 'Check-in' : `Check-in ${when}`}
      /*
        Back goes to the task. Tasks is a click further, from the task's own
        back or the sidebar. The label is "Task" until the check-in arrives
        with the task's name.
      */
      back={{
        label: page?.taskName ?? 'Task',
        ...linkOf(routeLinkProps({ kind: 'task', agentId, routineId }, onNavigate)),
      }}
      body={transcriptShown ? 'fill' : 'scroll'}
      /*
        Above the body, so neither scrolls away with the transcript. The
        refresh Notice has no title: it sits over a check-in the page can still
        show, and knows nothing about what it couldn't load
        (`lib/read-register.ts`).
      */
      top={
        state.kind === 'ready' ? (
          <Stack gap="md">
            {state.refreshFailed && (
              <Notice
                tone="danger"
                action={{ label: 'Try again', onClick: refresh, busy: state.refreshing }}
              >
                {REFRESH_FAILED}
              </Notice>
            )}
            {state.page.kind === 'repeat' ? (
              <Text role="meta">
                {state.page.sharedThread ? 'This shared thread can contain several runs. It is read-only.' : 'This run transcript is read-only.'}
              </Text>
            ) : (
              <CheckinSummary page={state.page} />
            )}
          </Stack>
        ) : undefined
      }
    >
      {state.kind === 'loading' ? (
        <AsyncState status="loading" skeleton="block" loadingLabel="Loading check-in" />
      ) : state.kind === 'failed' ? (
        <AsyncState
          status="error"
          skeleton="block"
          loadingLabel="Loading check-in"
          error={{
            message: LOAD_COPY[state.error],
            tone: readNoticeTone(state.error),
            ...(state.error === 'failed' ? { onRetry: refresh } : {}),
          }}
        />
      ) : state.page.thread.length === 0 ? (
        <Text role="meta">{NOTHING_ELSE}</Text>
      ) : (
        /*
          No `busy`, `onStop` or `stopping`: nothing is running here, since
          a check-in reaches Updates only once it has finished. No
          `conversationKey`: the shell mounts this page once per check-in,
          so the thread never swaps under it. `settling` and
          `failureStripShown` only quiet the empty-thread welcome, which
          `readOnly` never draws. The conversation id is the one the
          server found (it trims what it is handed), not the address as
          typed, since file downloads are scoped by it. It is never null
          here (the server answers only for a check-in with that id);
          null would still fail safe: the agent's files wouldn't be
          drawn, rather than download under the address as typed.
        */
        <AgentConversation
          agent={{ id: agentId, name: state.page.agentName }}
          thread={state.page.thread}
          conversationId={state.page.checkIn.conversationId ?? null}
          decisions={decisions}
          readOnly
          onSend={NO_SEND}
          onApprove={onApprove}
          onDismiss={onDismiss}
          onUndo={onUndo}
          {...(busyIds !== undefined ? { busyIds } : {})}
          {...(notices !== undefined ? { notices } : {})}
          approvalRead={approvalReadFrom(state.page.decisions.status, decisionsError)}
          onRetryApprovals={() => {
            onRetryDecisions();
            refresh();
          }}
          grants={NO_GRANTS}
          onGrantResolved={IGNORE}
          onGranted={NOT_GRANTED}
        />
      )}
    </WorkspacePage>
  );
}

/**
 * How the check-in went, a region with a hidden heading above the transcript:
 * its mark and group word, what it said (an Updates entry's words), the
 * reading its report sent, if any, right under that, why it failed when it
 * did, and who ran it, why, and that this is read-only. People see no reply
 * box, so the last line says why.
 *
 * The reading line is "{agent}’s reading · Open tickets: 3" (TASK-956):
 * `readingText`, the words its Updates entry draws after the update, labelled
 * as the agent's because this page shows it alone, as every surface that
 * shows a reading does (`lib/task-reading.ts`).
 */
function CheckinSummary({ page }: { page: TaskCheckin }) {
  const { checkIn } = page;
  const { report } = checkIn;
  return (
    <Section title="How this check-in went" titleHidden>
      <Stack gap="xs">
        {report !== null ? (
          <>
            <p className="flex items-center gap-2 text-[12.5px] font-medium">
              <StatusMark tone={STATE_TONE[report.status]} />
              <span>{TASK_GROUP_LABELS[report.status]}</span>
            </p>
            <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed">
              {updateText(checkIn)}
            </p>
            {report.reading !== null && (
              <p className="break-words text-[13px] text-muted-foreground">
                {`${page.agentName}’s reading · ${readingText(report.reading)}`}
              </p>
            )}
          </>
        ) : (
          <p className="flex items-center gap-2 text-[13px] leading-relaxed">
            <StatusMark tone="neutral" />
            <span className="min-w-0 whitespace-pre-wrap break-words">{updateText(checkIn)}</span>
          </p>
        )}
        {checkIn.status === 'error' && (
          <p className="whitespace-pre-wrap break-words text-[12px] text-muted-foreground">
            {checkIn.error === null ? NO_REASON : runFailureText(checkIn.error)}
          </p>
        )}
        <p className="break-words text-[12px] text-muted-foreground">
          {`${page.agentName} · ${RUN_SOURCE_WORDS[page.triggerSource]} · read-only`}
        </p>
      </Stack>
    </Section>
  );
}
