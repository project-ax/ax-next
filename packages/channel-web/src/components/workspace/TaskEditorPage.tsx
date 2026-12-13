/**
 * The task editor on a page (S6b-3a): New task at `/workspace/tasks/new`, Edit at
 * `/workspace/tasks/<agentId>/<routineId>/edit`. It was `TaskDialog`; the form, its one logical write and its copy are
 * the same `RoutineEditor taskMode` (`TaskForm`), now on an `EditorPage`.
 *
 * - New task reads the agents a new task may go to, with the dialog's loading, error and no-agent states. A landed
 *   create opens the new task in the editor's place, so Back from the task goes where New task was opened from.
 * - Edit reads the task for its agent's name (the task page's read and its load errors), then the routine itself. A
 *   landed save goes back to where Edit was opened from, or to the task for a pasted link.
 * - A landed write always invalidates the shell's tasks read (`onTaskWriteSucceeded`), even one that lands after the
 *   person left. Only a page still on screen moves anyone: one that has unmounted leaves them where they went.
 */
import { useEffect, useRef, useState } from 'react';
import { AsyncState, EmptyState } from '@project-ax/ui';
import type { RoutineView } from '@ax/routines-contract';
import { EditorPage, useEditorExit } from '@/components/editor/EditorPage';
import { RoutineEditor } from '@/components/routines/RoutineEditor';
import { readNoticeTone } from '@/lib/read-register';
import { workspaceApi } from '@/lib/workspace-api';
import { workspaceRoutePath, type WorkspaceRoute } from '@/lib/workspace-route';
import { useTask } from '@/lib/workspace-task';
import { TASK_LOAD_COPY } from './TaskPage';

type TaskAgent = { agentId: string; agentName: string };
export type TaskEditorRoute = Extract<WorkspaceRoute, { kind: 'task-new' | 'task-edit' }>;

/** False once the page has unmounted: a save that lands after that moves nothing. */
function useMounted() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}

function NewTask({ onTaskWriteSucceeded }: { onTaskWriteSucceeded: () => void }) {
  const exit = useEditorExit();
  const mounted = useMounted();
  const [agents, setAgents] = useState<TaskAgent[] | null>(null);
  const [selected, setSelected] = useState('');
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    setAgents(null);
    setFailed(false);
    void workspaceApi
      .taskAgents()
      .then((result) => {
        if (!current) return;
        setAgents(result.agents);
        setSelected(result.agents[0]?.agentId ?? '');
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [retry]);
  if (failed)
    return (
      <AsyncState
        status="error"
        skeleton="rows"
        loadingLabel="Loading agents"
        error={{ message: 'We couldn’t load available agents.', onRetry: () => setRetry((value) => value + 1) }}
      />
    );
  if (agents === null) return <AsyncState status="loading" skeleton="rows" loadingLabel="Loading agents" />;
  const chosen = agents.find((candidate) => candidate.agentId === selected);
  if (chosen === undefined)
    return <EmptyState title="No agents are available for a new task" description="Join an agent or create one first." />;
  return (
    <RoutineEditor
      taskMode
      mode="create"
      agentId={chosen.agentId}
      agentName={chosen.agentName}
      // The form's agent chip, shown only when there's a choice to make.
      agentChoices={agents.length > 1 ? { agents, selected, onSelect: setSelected } : undefined}
      onCancel={exit.cancel}
      onSaved={(saved: RoutineView) => {
        // A landed write invalidates the shell read even after this page unmounts.
        onTaskWriteSucceeded();
        if (!mounted.current) return;
        // In the editor's place, so Back from the new task doesn't reopen an empty form.
        exit.done(workspaceRoutePath({ kind: 'task', agentId: saved.agentId, routineId: saved.routineId }));
      }}
    />
  );
}

function EditTask({
  agentId,
  routineId,
  onTaskWriteSucceeded,
}: {
  agentId: string;
  routineId: string;
  onTaskWriteSucceeded: () => void;
}) {
  const exit = useEditorExit();
  const mounted = useMounted();
  const { state, refresh } = useTask(agentId, routineId);
  if (state.kind === 'loading') return <AsyncState status="loading" skeleton="block" loadingLabel="Loading task" />;
  if (state.kind === 'failed')
    return (
      <AsyncState
        status="error"
        skeleton="block"
        loadingLabel="Loading task"
        error={{
          message: TASK_LOAD_COPY[state.error],
          tone: readNoticeTone(state.error),
          ...(state.error === 'failed' ? { onRetry: refresh } : {}),
        }}
      />
    );
  return (
    <RoutineEditor
      taskMode
      mode="edit"
      agentId={agentId}
      agentName={state.detail.agentName}
      routine={{ routineId }}
      onCancel={exit.cancel}
      onSaved={() => {
        onTaskWriteSucceeded();
        if (!mounted.current) return;
        exit.done();
      }}
    />
  );
}

export function TaskEditorPage({
  route,
  onTaskWriteSucceeded,
}: {
  route: TaskEditorRoute;
  onTaskWriteSucceeded: () => void;
}) {
  if (route.kind === 'task-new')
    return (
      <EditorPage title="New task" fallback={workspaceRoutePath({ kind: 'tasks' })}>
        <NewTask onTaskWriteSucceeded={onTaskWriteSucceeded} />
      </EditorPage>
    );
  return (
    <EditorPage
      title="Edit task"
      fallback={workspaceRoutePath({ kind: 'task', agentId: route.agentId, routineId: route.routineId })}
    >
      <EditTask agentId={route.agentId} routineId={route.routineId} onTaskWriteSucceeded={onTaskWriteSucceeded} />
    </EditorPage>
  );
}
