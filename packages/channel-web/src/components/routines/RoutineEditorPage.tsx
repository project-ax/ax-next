/**
 * The Settings routine editor on a page (S6b-3a): New routine at `/workspace/settings/routines/agents/<agentId>/new`,
 * Edit at `…/<routineId>/edit`, inside Settings on the shared `EditorPage`. It was the list's editor `Dialog`; the form,
 * its one logical write, its load error and its copy are the same `RoutineEditor`.
 *
 * A landed write leaves, to where the editor was opened from (the list, or agent settings), or to the list for a pasted
 * link. A save that lands after the person left (Discard-and-leave mid-save) moves nobody: only a page still on screen
 * navigates.
 */
import { useEffect, useRef } from 'react';
import { EditorPage, useEditorExit } from '@/components/editor/EditorPage';
import { useAgentStore } from '@/lib/agent-store';
import { settingsRoutePath, type SettingsRoute } from '@/lib/settings-route';
import { RoutineEditor } from './RoutineEditor';

export type RoutineEditorRoute = Extract<SettingsRoute, { kind: 'routine-new' | 'routine-edit' }>;

const DESCRIPTION = 'Set the trigger and the work this agent should do.';

function Editor({ route }: { route: RoutineEditorRoute }) {
  const exit = useEditorExit();
  const { agents } = useAgentStore();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const agentName = agents.find((agent) => agent.id === route.agentId)?.name ?? 'This agent';
  return (
    <RoutineEditor
      mode={route.kind === 'routine-edit' ? 'edit' : 'create'}
      agentId={route.agentId}
      agentName={agentName}
      routine={route.kind === 'routine-edit' ? { routineId: route.routineId } : undefined}
      onCancel={exit.cancel}
      onSaved={() => {
        if (mounted.current) exit.done();
      }}
    />
  );
}

export function RoutineEditorPage({ route }: { route: RoutineEditorRoute }) {
  return (
    <EditorPage
      title={route.kind === 'routine-edit' ? 'Edit routine' : 'New routine'}
      description={DESCRIPTION}
      fallback={settingsRoutePath({ kind: 'settings', tab: 'routines' })}
    >
      <Editor route={route} />
    </EditorPage>
  );
}
