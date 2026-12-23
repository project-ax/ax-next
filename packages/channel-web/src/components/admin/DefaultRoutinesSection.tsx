import { useEffect, useRef, useState } from 'react';
import { Trash2, Pencil, Plus } from 'lucide-react';
import { Button, Card, ConfirmAction, IconButton, DataTable, Inline, Section, Stack, StatusBadge, Text, Timestamp, type DataTableColumn } from '@project-ax/ui';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import {
  listDefaultRoutines,
  deleteDefaultRoutine,
} from '@/lib/default-routines';
import type {
  DefaultRoutineSummary,
} from '@/lib/default-routines';
import { currentPath, pushPath } from '@/lib/app-history';
import { leaveThen } from '@/lib/leave-guard';
import { settingsRoutePath, type SettingsRoute } from '@/lib/settings-route';

function triggerLabel(t: DefaultRoutineSummary['trigger']): string {
  switch (t.kind) {
    case 'interval':
      return `interval ${t.every}`;
  }
}

export function DefaultRoutinesSection() {
  const [defaults, setDefaults] = useState<DefaultRoutineSummary[] | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  // Where focus parks after a delete takes the row (and its trigger) with it.
  const newButton = useRef<HTMLButtonElement>(null);
  // The editor is a page; Back and a landed save return here, to the page it was opened from.
  const openEditor = (to: Extract<SettingsRoute, { kind: 'default-routine-new' | 'default-routine-edit' }>) =>
    leaveThen(() => pushPath(settingsRoutePath(to), { returnTo: currentPath() }));

  async function refresh() {
    setError(null);
    try {
      const items = await listDefaultRoutines();
      setDefaults(items);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      // Surface an empty list alongside the alert so the render branch
      // doesn't stay stuck on "Loading…" (mirror SkillsTab's posture).
      setDefaults([]);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  const columns: DataTableColumn<DefaultRoutineSummary>[] = [
    {
      key: 'name',
      header: 'Name',
      wrap: true, // Up to 128 characters.
      cell: (d) => (
        <Inline gap="xs" wrap>
          <Text role="code" inline>{d.name}</Text>
          {!d.enabled && <StatusBadge tone="neutral" dot>disabled</StatusBadge>}
        </Inline>
      ),
    },
    { key: 'description', header: 'Description', grow: true, cell: (d) => d.description },
    { key: 'trigger', header: 'Trigger', cell: (d) => <StatusBadge tone="neutral">{triggerLabel(d.trigger)}</StatusBadge> },
    { key: 'updated', header: 'Updated', cell: (d) => <Timestamp value={d.updatedAt} /> },
    {
      key: 'actions',
      header: 'Actions',
      hideHeader: true,
      align: 'end',
      cell: (d) => (
        <Inline gap="xs" justify="end">
          <IconButton
            icon={Pencil}
            size="sm"
            label={`Edit ${d.name}`}
            onClick={() => openEditor({ kind: 'default-routine-edit', id: d.defaultRoutineId })}
          />
          <ConfirmAction
            trigger={{ label: `Delete ${d.name}`, intent: 'quiet', size: 'sm', icon: Trash2, iconOnly: true }}
            title="Delete default routine?"
            description={`Delete ${d.defaultRoutineId}? This cascades to every agent that materialized this template. The next tick will not re-create them.`}
            confirmLabel="Delete"
            errorMessage={(err) => (err instanceof Error ? err.message : String(err))}
            onConfirm={async () => {
              await deleteDefaultRoutine(d.defaultRoutineId);
              await refresh();
              // The row that opened this is gone; park focus on the list's primary action.
              focusAfterRemoval(() => newButton.current);
            }}
          />
        </Inline>
      ),
    },
  ];

  return (
    <Section
      title="Default routines"
      scope="workspace"
      action={
        <Button ref={newButton} size="sm" intent="primary" icon={Plus} onClick={() => openEditor({ kind: 'default-routine-new' })}>
          New default routine
        </Button>
      }
    >
      <Card>
        <Stack gap="md">
          <DataTable
            caption="Default routines"
            hideCaption
            columns={columns}
            rows={defaults ?? []}
            rowKey={(d) => d.defaultRoutineId}
            loading={defaults === null}
            loadingLabel="Loading default routines…"
            error={error === null ? null : { message: error, onRetry: () => void refresh() }}
            empty={{ title: 'No default routines yet.', description: 'Click "New default routine" to add one.' }}
          />

        </Stack>
      </Card>
    </Section>
  );
}
