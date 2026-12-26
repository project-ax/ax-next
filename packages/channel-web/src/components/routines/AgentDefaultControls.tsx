import { useEffect, useRef, useState } from 'react';
import { AsyncState, Card, List, ListRow, Notice, Section, Stack, Switch } from '@project-ax/ui';
import { LOOK_BACK_NAME, routineApi, type AgentDefaultState } from '@/lib/routines';

/**
 * One agent's switches for the routines the workspace provides, like the
 * heartbeat. The look-back that suggests skills has a switch of its own, with
 * words for people, in Advanced (`SuggestSkills`).
 */
export function AgentDefaultControls({ agentId, onChanged }: { agentId: string; onChanged?: (() => void) | undefined }) {
  const [rows, setRows] = useState<AgentDefaultState[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Bumped by "Try again" so the read runs again.
  const [attempt, setAttempt] = useState(0);
  const flight = useRef(false);
  useEffect(() => {
    let active = true;
    setRows(null);
    setReadError(null);
    setError(null);
    void routineApi
      .listAgentDefaults(agentId)
      .then((defaults) => {
        if (active)
          setRows(
            defaults.filter((d) => d.name !== LOOK_BACK_NAME),
          );
      })
      .catch(() => {
        if (active) setReadError('Default routines are unavailable.');
      });
    return () => {
      active = false;
    };
  }, [agentId, attempt]);
  return (
    <Card>
      <Stack gap="lg">
      <Section title="Default routines" description="Existing routines provided by the workspace.">
      <Stack gap="md">
        {readError !== null && (
          <AsyncState
            status="error"
            skeleton="rows"
            loadingLabel="Loading default routines…"
            error={{ message: readError, onRetry: () => setAttempt((n) => n + 1) }}
          />
        )}
        {error !== null && <Notice tone="danger">{error}</Notice>}
        {rows === null && readError === null && (
          <AsyncState status="loading" skeleton="rows" loadingLabel="Loading default routines…" />
        )}
        {rows && rows.length > 0 && <List label="Default routines">{rows.map((row) => (
          <ListRow
            key={row.defaultRoutineId}
            title={row.name}
            trailing={<Switch
              label={row.name}
              hideLabel
              checked={row.enabled}
              busy={busy === row.defaultRoutineId}
              disabled={busy !== null && busy !== row.defaultRoutineId}
              onChange={(enabled) => {
                if (flight.current) return;
                flight.current = true;
                setBusy(row.defaultRoutineId);
                setError(null);
                void routineApi
                  .setAgentDefaultEnabled({
                    agentId,
                    defaultRoutineId: row.defaultRoutineId,
                    enabled,
                  })
                  .then(() =>
                    setRows(
                      (previous) =>
                        previous?.map((d) =>
                          d.defaultRoutineId === row.defaultRoutineId
                            ? { ...d, enabled }
                            : d,
                        ) ?? null,
                    ),
                  )
                  .then(() => onChanged?.())
                  .catch(() =>
                    setError(
                      'We couldn’t change this default routine. Try again.',
                    ),
                  )
                  .finally(() => {
                    flight.current = false;
                    setBusy(null);
                  });
              }}
            />}
          />
        ))}</List>}
      </Stack>
      </Section>
    </Stack>
    </Card>
  );
}
