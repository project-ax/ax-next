/**
 * `Suggest skills`, in an agent's Advanced settings: once a week the agent looks back at what its person asked it for,
 * and may suggest a skill. The suggestion waits on Today, and only their yes saves it.
 *
 * It's there only when this can happen at all: the host says so (`available`), and never does for an agent that other
 * people can use. When an admin turned it off for the workspace it shows off and says so. The agent's own setting stays
 * as it was, and counts again when the admin turns it back on.
 */
import { useEffect, useState } from 'react';
import { AsyncState, Switch } from '@project-ax/ui';
import { LOOK_BACK_NAME, routineApi, type AgentDefaultState } from '@/lib/routines';

export function SuggestSkills({ agentId, agentName }: { agentId: string; agentName: string }) {
  const [load, setLoad] = useState<'loading' | 'failed' | AgentDefaultState | null>('loading');
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setLoad('loading');
    setFailed(false);
    routineApi.listAgentDefaults(agentId).then(
      (defaults) => live && setLoad(defaults.find((d) => d.name === LOOK_BACK_NAME) ?? null),
      () => live && setLoad('failed'),
    );
    return () => {
      live = false;
    };
  }, [agentId, attempt]);

  if (load === 'loading' || load === 'failed') {
    return (
      <AsyncState
        status={load === 'failed' ? 'error' : 'loading'}
        skeleton="lines"
        loadingLabel="Loading Suggest skills"
        error={{ message: 'We couldn’t load “Suggest skills”.', onRetry: () => setAttempt((n) => n + 1) }}
      />
    );
  }
  if (load === null || !load.available) return null;

  const { defaultRoutineId, enabled, workspaceEnabled } = load;
  const change = async (next: boolean) => {
    setBusy(true);
    setFailed(false);
    setLoad({ ...load, enabled: next });
    try {
      await routineApi.setAgentDefaultEnabled({ agentId, defaultRoutineId, enabled: next });
    } catch {
      setLoad(load);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Switch
      label="Suggest skills"
      description={
        workspaceEnabled
          ? `Once a week, ${agentName} looks for work you repeat and may suggest a skill for it on Today.`
          : 'An admin turned this off for the whole workspace.'
      }
      checked={enabled && workspaceEnabled}
      disabled={!workspaceEnabled}
      busy={busy}
      onChange={(next) => void change(next)}
      {...(failed ? { error: `We couldn’t save that, so it’s still ${enabled ? 'on' : 'off'}. Try again.`, invalid: false } : {})}
    />
  );
}
