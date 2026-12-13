/**
 * The Workspace defaults editor on a page (S6b-3a): Create a default routine at
 * `/workspace/settings/routines/defaults/new`, Edit at `…/defaults/<id>/edit`, inside Settings on the shared
 * `EditorPage`. They were the list's create and edit dialogs; the form, its request logic and its load error with
 * Try again are the same.
 *
 * A landed write leaves to where the editor was opened from (the defaults list, which reads again as it mounts), or
 * to the defaults list for a pasted link. A save that lands after the person left moves nobody (`done` ignores a
 * page that has unmounted). Admins only: `AdminShell` never renders it for anyone else.
 */
import { useEffect, useState } from 'react';
import { AsyncState, Notice } from '@project-ax/ui';
import { RoutineDefinitionSchema, type RoutineDefinition } from '@ax/routines-contract';
import { EditorPage, useEditorExit } from '@/components/editor/EditorPage';
import { DefaultRoutineEditor } from '@/components/routines/RoutineEditor';
import { getDefaultRoutine, updateDefaultRoutine, upsertDefaultRoutine } from '@/lib/default-routines';
import { settingsRoutePath, type SettingsRoute } from '@/lib/settings-route';

export type DefaultRoutineEditorRoute = Extract<SettingsRoute, { kind: 'default-routine-new' | 'default-routine-edit' }>;

const DEFAULTS_LIST = settingsRoutePath({ kind: 'settings', tab: 'routines', category: 'defaults' });

function EditDefault({ id }: { id: string }) {
  const exit = useEditorExit();
  const [initial, setInitial] = useState<RoutineDefinition | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setInitial(null);
    setLoadError(null);
    getDefaultRoutine(id)
      .then((detail) => {
        if (cancelled) return;
        const { defaultRoutineId: _id, updatedAt: _updated, ...definition } = detail;
        setInitial(RoutineDefinitionSchema.parse(definition));
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [id, tick]);
  if (loadError !== null)
    return (
      <Notice tone="danger" action={{ label: 'Try again', onClick: () => setTick((n) => n + 1) }}>
        {loadError}
      </Notice>
    );
  if (initial === null) return <AsyncState status="loading" skeleton="lines" loadingLabel="Loading default routine" />;
  return (
    <DefaultRoutineEditor
      initial={initial}
      onSave={async (definition) => {
        await updateDefaultRoutine(id, definition);
      }}
      onSaved={() => exit.done()}
      onCancel={exit.cancel}
      onReload={() => setTick((n) => n + 1)}
    />
  );
}

function NewDefault() {
  const exit = useEditorExit();
  return (
    <DefaultRoutineEditor
      onSave={async (definition) => {
        await upsertDefaultRoutine(definition);
      }}
      onSaved={() => exit.done()}
      onCancel={exit.cancel}
    />
  );
}

export function DefaultRoutineEditorPage({ route }: { route: DefaultRoutineEditorRoute }) {
  const edit = route.kind === 'default-routine-edit';
  return (
    <EditorPage
      title={edit ? `Edit default routine: ${route.id}` : 'Create a default routine'}
      fallback={DEFAULTS_LIST}
    >
      {edit ? <EditDefault id={route.id} /> : <NewDefault />}
    </EditorPage>
  );
}
