import { useEffect, useState } from 'react';
import { Trash2, Pencil, Plus } from 'lucide-react';
import { AsyncState, Card, ConfirmAction, DataTable, Inline, Notice, Section, Stack, StatusBadge, Text, Timestamp, type DataTableColumn } from '@project-ax/ui';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  listDefaultRoutines,
  deleteDefaultRoutine,
  getDefaultRoutine,
  upsertDefaultRoutine,
  updateDefaultRoutine,
} from '@/lib/default-routines';
import type {
  DefaultRoutineSummary,
} from '@/lib/default-routines';
import {
  RoutineDefinitionSchema,
  type RoutineDefinition,
} from '@ax/routines-contract';
import { DefaultRoutineEditor } from '@/components/routines/RoutineEditor';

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
  const [editReadTick, setEditReadTick] = useState(0);
  const [editorPending, setEditorPending] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  // Load the canonical definition when the editor opens.
  const [editingInitial, setEditingInitial] =
    useState<RoutineDefinition | null>(null);
  const [editLoadError, setEditLoadError] = useState<string | null>(null);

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

  // Load the routine being edited so the editor opens populated.
  useEffect(() => {
    if (editingId === null) {
      setEditingInitial(null);
      setEditLoadError(null);
      return;
    }
    let cancelled = false;
    setEditingInitial(null);
    setEditLoadError(null);
    getDefaultRoutine(editingId)
      .then((detail) => {
        if (!cancelled) {
          const { defaultRoutineId: _id, updatedAt: _updated, ...definition } = detail;
          setEditingInitial(RoutineDefinitionSchema.parse(definition));
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setEditLoadError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [editingId, editReadTick]);

  const columns: DataTableColumn<DefaultRoutineSummary>[] = [
    {
      key: 'name',
      header: 'Name',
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
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setEditingId(d.defaultRoutineId)}
            aria-label={`Edit ${d.name}`}
          >
            <Pencil className="h-3.5 w-3.5" />
          </Button>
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
              focusAfterRemoval('[data-return-focus="default-routines"]');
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
        <Dialog
          open={showNew}
          onOpenChange={(open) => {
            if (!editorPending) setShowNew(open);
          }}
        >
          <DialogTrigger asChild>
            <Button size="sm" data-return-focus="default-routines">
              <Plus className="h-3.5 w-3.5 mr-1" />
              New default routine
            </Button>
          </DialogTrigger>
          <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-[688px]">
            <DialogHeader>
              <DialogTitle>Create a default routine</DialogTitle>
            </DialogHeader>
            <DefaultRoutineEditor
              onPendingChange={setEditorPending}
              onSave={async (definition) => {
                await upsertDefaultRoutine(definition);
              }}
              onSaved={() => {
                setEditorPending(false);
                setShowNew(false);
                void refresh();
              }}
              onCancel={() => setShowNew(false)}
            />
          </DialogContent>
        </Dialog>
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

          {editingId !== null && (
            <Dialog
              open={true}
              onOpenChange={(o) => {
                if (!o && !editorPending) setEditingId(null);
              }}
            >
              <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-[688px]">
                <DialogHeader>
                  <DialogTitle>Edit default routine: {editingId}</DialogTitle>
                </DialogHeader>
                {editLoadError !== null ? (
                  <Notice
                    tone="danger"
                    action={{ label: 'Try again', onClick: () => setEditReadTick((n) => n + 1) }}
                  >
                    {editLoadError}
                  </Notice>
                ) : editingInitial === null ? (
                  <AsyncState status="loading" skeleton="lines" loadingLabel="Loading default routine" />
                ) : (
                  <DefaultRoutineEditor
                    onPendingChange={setEditorPending}
                    initial={editingInitial}
                    onSave={async (definition) => {
                      await updateDefaultRoutine(editingId, definition);
                    }}
                    onSaved={() => {
                      setEditorPending(false);
                      setEditingId(null);
                      void refresh();
                    }}
                    onCancel={() => setEditingId(null)}
                  />
                )}
              </DialogContent>
            </Dialog>
          )}
        </Stack>
      </Card>
    </Section>
  );
}
