import { useEffect, useRef, useState } from 'react';
import { ACTIVE_HOURS_REPAIR_MESSAGE } from '@ax/routines-contract';
import { Pencil, ChevronRight } from 'lucide-react';
import { AsyncState, Button, ConfirmAction, EmptyState, IconButton, Inline, List, ListRow, Notice, Stack, Switch, Text } from '@project-ax/ui';
import { currentPath, pushPath } from '@/lib/app-history';
import { leaveThen } from '@/lib/leave-guard';
import { settingsRoutePath } from '@/lib/settings-route';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import {
  LOOK_BACK_NAME,
  routineApi,
  RoutineApiError,
  type Routine,
  type UnreadableRoutine,
  type Fire,
} from '@/lib/routines';
import { useAgentStore } from '@/lib/agent-store';
import { SigningSecretHelp } from './SigningSecretHelp';
import { FireNowControl } from './FireNowControl';
import { FireRowsTable } from './FireRowsTable';
import { TriggerChip } from './TriggerChip';
import { CredentialSlotRow } from '../credentials/CredentialSlotRow';

function rowKey(row: Pick<Routine, 'agentId' | 'routineId'>): string {
  return JSON.stringify([row.agentId, row.routineId]);
}
/** What a delete needs of a row: a readable routine, or one the host can't read (TASK-913). */
type DeleteTarget = Pick<Routine, 'agentId' | 'routineId' | 'revision' | 'name'>;
const UNCONFIRMED = 'We couldn’t confirm this change. Try again.';
const PENDING_FIRST = 'Try the unconfirmed change again before making another change.';
const UNREADABLE_LINE = 'We can’t read this routine anymore, so it isn’t running.';
const unreadableName = (r: Pick<UnreadableRoutine, 'name'>) => r.name || 'Untitled routine';

export interface RoutinesListProps {
  agentId?: string | undefined;
  agentName?: string | undefined;
  refreshKey?: number;
  onFired: () => void;
  isAdmin?: boolean;
  origin?: 'authored' | 'default';
}
export function RoutinesList({
  agentId,
  agentName,
  refreshKey = 0,
  onFired,
  origin = 'authored',
}: RoutinesListProps) {
  const { agents, agentsStatus } = useAgentStore();
  const ids = agentId ? [agentId] : agents.map((a) => a.id);
  const idKey = ids.join('\0');
  const [list, setList] = useState<Routine[] | null>(null);
  const [unreadable, setUnreadable] = useState<UnreadableRoutine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [fires, setFires] = useState<Fire[] | null>(null);
  const [firesError, setFiresError] = useState(false);
  const [firesTick, setFiresTick] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null);
  const [fireProtected, setFireProtected] = useState(false);
  const fireProtectedRef = useRef(false);
  // The page's primary action: where focus parks after a delete takes its row away (the first agent's, with no agent).
  const newButton = useRef<HTMLButtonElement>(null);
  // The fallback landing when New routine cannot take focus: the page's own intro line, always rendered.
  const introRef = useRef<HTMLElement>(null);
  function protectFire(pending: boolean) {
    fireProtectedRef.current = pending;
    setFireProtected(pending);
  }
  const flight = useRef(false);
  const loadedRead = useRef<string | null>(null);
  const operation = useRef<
    | { key: string; requestId: string; kind: 'enabled'; row: Routine }
    | { key: string; requestId: string; kind: 'delete'; row: DeleteTarget }
    | null
  >(null);
  useEffect(() => {
    // Preserve the child and its exact retry identity. A changed refresh key is
    // picked up when the operation is confirmed or explicitly refused.
    if (fireProtectedRef.current) return;
    const readKey = JSON.stringify([idKey, agentsStatus, version, refreshKey, origin]);
    // Releasing a definite refusal changes the lock, not the query. Keep its mounted result.
    if (loadedRead.current === readKey) return;
    loadedRead.current = null;
    let active = true;
    setList(null);
    setUnreadable([]);
    setError(null);
    if (!agentId && agentsStatus === 'loading') return;
    if (!agentId && agentsStatus === 'error') {
      setError('We couldn’t load your agents.');
      return;
    }
    const inThisList = (r: Pick<Routine, 'origin' | 'name'>) => r.origin === origin && !(r.origin === 'default' && r.name === LOOK_BACK_NAME);
    void Promise.all(ids.map((id) => routineApi.list(id)))
      .then((pages) => {
        if (active) {
          loadedRead.current = readKey;
          setList(pages.flatMap((p) => p.routines).filter(inThisList));
          setUnreadable(pages.flatMap((p) => p.unreadable).filter(inThisList));
        }
      })
      .catch(() => {
        if (active) setError('We couldn’t load routines.');
      });
    return () => {
      active = false;
    };
  }, [idKey, agentsStatus, version, refreshKey, fireProtected, origin]);
  useEffect(() => {
    const row = list?.find((r) => rowKey(r) === expanded);
    if (!row) return;
    let active = true;
    setFires(null);
    setFiresError(false);
    void routineApi
      .recentFires({
        agentId: row.agentId,
        routineId: row.routineId,
        limit: 20,
      })
      .then((rows) => {
        if (active) setFires(rows);
      })
      .catch(() => {
        if (active) setFiresError(true);
      });
    return () => {
      active = false;
    };
  }, [expanded, refreshKey, list, firesTick]);
  const nameFor = (id: string) =>
    agentId === id && agentName
      ? agentName
      : (agents.find((a) => a.id === id)?.name ?? 'This agent');
  // The editor is a page (S6b-3a); Back and a landed save return here, to the page it was opened from.
  const openEditor = (to: Parameters<typeof settingsRoutePath>[0]) =>
    leaveThen(() => pushPath(settingsRoutePath(to), { returnTo: currentPath() }));
  // Resolves to why the change failed, or null when it went through (or was not started). With `inDialog` the
  // failure is for the delete confirmation to show, so the page's own error line stays quiet behind it.
  function mutate(row: Routine, kind: 'enabled'): Promise<string | null>;
  function mutate(row: DeleteTarget, kind: 'delete', inDialog?: boolean): Promise<string | null>;
  async function mutate(
    row: DeleteTarget & { enabled?: boolean },
    kind: 'enabled' | 'delete',
    inDialog = false,
  ): Promise<string | null> {
    if (flight.current || fireProtectedRef.current) return inDialog ? UNCONFIRMED : null;
    const key = JSON.stringify([row.agentId, row.routineId, row.revision, kind]);
    if (operation.current && operation.current.key !== key) {
      if (inDialog) return PENDING_FIRST;
      setError(PENDING_FIRST);
      return null;
    }
    operation.current ??= { key, requestId: crypto.randomUUID(), row, kind } as NonNullable<typeof operation.current>;
    flight.current = true;
    setBusy(row.routineId);
    setError(null);
    try {
      const identity = {
        agentId: row.agentId,
        routineId: row.routineId,
        expectedRevision: row.revision,
        requestId: operation.current.requestId,
      };
      if (kind === 'delete') {
        await routineApi.remove(identity);
        setDeleting(null);
      } else
        await routineApi.update({
          ...identity,
          patch: { enabled: !row.enabled },
        });
      operation.current = null;
      setUncertain(false);
      setVersion((n) => n + 1);
      return null;
    } catch (e) {
      const message = e instanceof RoutineApiError ? e.message : UNCONFIRMED;
      if (!inDialog) setError(message);
      if (e instanceof RoutineApiError && e.status > 0 && e.status < 500) {
        operation.current = null;
        setUncertain(false);
      } else setUncertain(true);
      return message;
    } finally {
      flight.current = false;
      setBusy(null);
    }
  }
  return (
    <Stack gap="lg">
      <Inline justify="between" wrap gap="sm">
        <Text role="meta" landing ref={introRef}>
          {origin === 'default' ? 'Run workspace defaults and inspect their recent runs.' : 'Work that runs when its trigger fires.'}
        </Text>
        {origin === 'authored' && (agentId ? (
          <Button
            ref={newButton}
            intent="primary"
            disabled={busy !== null || uncertain || fireProtected}
            onClick={() => openEditor({ kind: 'routine-new', agentId })}
          >
            New routine
          </Button>
        ) : (
          <Inline gap="lg" wrap>
            {/* The agent's name is the person's words, so it sits beside the button as text that wraps: the button
                never wraps, and a long name inside it would push the row wider than a phone. The button's name still
                says whose routine it makes. */}
            {agents.map((a, i) => (
              <Inline key={a.id} gap="xs" wrap>
                <Text role="meta" inline wrap="words">{a.name}</Text>
                <Button
                  {...(i === 0 ? { ref: newButton } : {})}
                  size="sm"
                  aria-label={`New routine for ${a.name}`}
                  disabled={busy !== null || uncertain || fireProtected}
                  onClick={() => openEditor({ kind: 'routine-new', agentId: a.id })}
                >
                  New routine
                </Button>
              </Inline>
            ))}
          </Inline>
        ))}
      </Inline>
      {error && (
        <Notice
          tone="danger"
          action={{ label: 'Refresh', busy: fireProtected, onClick: () => setVersion((n) => n + 1) }}
        >
          {error}
        </Notice>
      )}
      {uncertain && (
        <Notice
          tone="info"
          action={{
            label: 'Try again',
            busy: busy !== null,
            onClick: () => {
              const pending = operation.current;
              if (pending?.kind === 'delete') void mutate(pending.row, 'delete');
              else if (pending) void mutate(pending.row, 'enabled');
            },
          }}
        >
          We couldn’t confirm this change. Try again sends the same change.
        </Notice>
      )}
      {list === null && !error ? (
        <AsyncState status="loading" skeleton="rows" loadingLabel="Loading routines" />
      ) : list?.length === 0 && unreadable.length === 0 ? (
        <EmptyState
          title={origin === 'default' ? 'No active default routines' : 'No routines yet'}
          description={origin === 'default' ? 'Enabled workspace defaults appear here.' : `Create a routine to schedule work for ${agentName ?? 'an agent'}.`}
        />
      ) : (
        <List label="Routines">
        {list?.map((row) => (
            <ListRow
              key={rowKey(row)}
              title={row.name}
              meta={<>
                <TriggerChip schedule={row.schedule} webhook={row.webhook} />
                {!agentId && <>{' · '}{nameFor(row.agentId)}</>}
                {row.delivery !== null && row.delivery !== undefined && row.delivery.waiting > 0 && (
                  <>{' · '}<Text role="meta" inline live="polite">{row.delivery.waiting} app {row.delivery.waiting === 1 ? 'update' : 'updates'} waiting.</Text></>
                )}
              </>}
              {...(row.lastWarning === ACTIVE_HOURS_REPAIR_MESSAGE ? { description: row.lastWarning } : {})}
              trailing={<>
                <IconButton
                  icon={ChevronRight}
                  label={`Recent runs for ${row.name}`}
                  aria-expanded={expanded === rowKey(row)}
                  disabled={fireProtected}
                  onClick={() => {
                    if (!fireProtectedRef.current)
                      setExpanded((v) =>
                        v === rowKey(row) ? null : rowKey(row),
                      );
                  }}
                />
                {row.origin === 'authored' && <Inline gap="xs">
                  {/* The visible word for sighted users; the switch's own name says what it turns on. */}
                  <Text role="meta" inline>{row.enabled ? 'On' : 'Off'}</Text>
                  <Switch
                    id={`routine-${row.routineId}`}
                    label={`Enabled for ${row.name}`}
                    hideLabel
                    checked={row.enabled}
                    busy={busy === row.routineId}
                    disabled={
                      (busy !== null && busy !== row.routineId) || uncertain || fireProtected || !(row.enabled ? row.permissions.stop : row.permissions.edit)
                    }
                    onChange={() => void mutate(row, 'enabled')}
                  />
                </Inline>}
                {row.permissions.edit && (
                  <IconButton
                    icon={Pencil}
                    label={`Edit ${row.name}`}
                    disabled={busy !== null || uncertain || fireProtected}
                    onClick={() => openEditor({ kind: 'routine-edit', agentId: row.agentId, routineId: row.routineId })}
                  />
                )}
              </>}
              {...(expanded === rowKey(row) ? { below: (
                <Stack gap="md">
                  {row.description && (
                    <Text role="meta">
                      {row.description}
                    </Text>
                  )}
                  <Inline wrap>
                    {row.permissions.fire && (
                      <FireNowControl
                        routine={row}
                        onFired={onFired}
                        onPendingChange={protectFire}
                      />
                    )}
                    {row.permissions.stop && (
                      <Button
                        size="sm"
                        disabled={busy !== null || uncertain || fireProtected}
                        onClick={() => setDeleting(row)}
                      >
                        Delete routine
                      </Button>
                    )}
                  </Inline>
                  {row.lastError && (
                    <Notice tone="danger">{row.lastError}</Notice>
                  )}
                  {row.webhook !== null &&
                    row.permissions.manageSecret && (
                      <>
                        <CredentialSlotRow
                          destination={{
                            kind: 'routine-hmac',
                            agentId: row.agentId,
                            routineId: row.routineId,
                          }}
                          slot={{ label: 'Signing secret', kind: 'api-key' }}
                          scope={{ scope: 'agent', ownerId: row.agentId }}
                        />
                        <SigningSecretHelp />
                      </>
                    )}
                  {firesError ? (
                    <Notice tone="danger" action={{ label: 'Try again', onClick: () => setFiresTick((n) => n + 1) }}>
                      Recent runs are unavailable.
                    </Notice>
                  ) : fires === null ? (
                    <AsyncState status="loading" skeleton="lines" loadingLabel="Loading recent runs" />
                  ) : fires.length ? (
                    <FireRowsTable fires={fires} />
                  ) : (
                    <Text role="meta">No runs yet.</Text>
                  )}
                </Stack>
              ) } : {})}
            />
        ))}
        {unreadable.map((row) => (
          <ListRow
            key={rowKey(row)}
            title={unreadableName(row)}
            {...(!agentId ? { meta: nameFor(row.agentId) } : {})}
            description={`${UNREADABLE_LINE}${row.canDelete ? ' Delete it and set it up again.' : ''}`}
            {...(row.canDelete ? { trailing: (
              <Button
                size="sm"
                aria-label={`Delete routine ${unreadableName(row)}`}
                disabled={busy !== null || uncertain || fireProtected}
                onClick={() => setDeleting({ ...row, name: unreadableName(row) })}
              >
                Delete routine
              </Button>
            ) } : {})}
          />
        ))}
        </List>
      )}
      <ConfirmAction
        open={deleting !== null}
        onOpenChange={(open) => {
          // A change we couldn't confirm stays pending (same request id) and the page's "Try again" resends it.
          if (!open && !flight.current) setDeleting(null);
        }}
        title={`Delete ${deleting?.name ?? ''}?`}
        description="This stops future runs. Existing Activity remains available."
        confirmLabel="Delete"
        errorMessage={(err) => (err instanceof Error ? err.message : UNCONFIRMED)}
        onConfirm={async () => {
          if (deleting === null) return;
          const failure = await mutate(deleting, 'delete', true);
          if (failure !== null) throw new Error(failure);
          // The routine's row is gone; park focus on the page's primary action.
          focusAfterRemoval(() => newButton.current, () => introRef.current);
        }}
      />
    </Stack>
  );
}
