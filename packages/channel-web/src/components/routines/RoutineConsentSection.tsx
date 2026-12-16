import { useEffect, useRef, useState } from 'react';
import { AsyncState, ConfirmAction, Inline, Notice, Section, Stack, Text } from '@project-ax/ui';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import { ALWAYS_ALLOW_STILL_ASKS } from '@/components/workspace/decision-copy';
import { routineApi, type RoutineConsent } from '@/lib/routines';

export function RoutineConsentSection({
  agentId,
  agentName,
}: {
  agentId: string;
  agentName: string;
}) {
  const [consent, setConsent] = useState<RoutineConsent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const readVersion = useRef(0);
  const reload = useRef<() => void>(() => {});
  useEffect(() => {
    let active = true;
    setConsent(null);
    setError(null);
    const load = () => {
      const version = ++readVersion.current;
      void routineApi
        .getConsent(agentId)
        .then((value) => {
          if (active && version === readVersion.current) {
            setConsent(value);
            setError(null);
          }
        })
        .catch(() => {
          if (active && version === readVersion.current) {
            setConsent(null);
            setError('Task permissions are unavailable.');
          }
        });
    };
    const changed = (event: Event) => {
      if (
        (event as CustomEvent<{ agentId: string }>).detail?.agentId === agentId
      )
        load();
    };
    reload.current = load;
    load();
    const poll = window.setInterval(load, 5000);
    window.addEventListener('ax:routine-permissions-changed', changed);
    return () => {
      active = false;
      window.clearInterval(poll);
      window.removeEventListener('ax:routine-permissions-changed', changed);
    };
  }, [agentId]);
  async function revoke() {
    // A failure is shown inside the confirmation, and the grant stays.
    const revoked = await routineApi.revokeConsent(agentId);
    ++readVersion.current;
    setConsent(revoked);
    window.dispatchEvent(
      new CustomEvent('ax:routine-permissions-changed', {
        detail: { agentId },
      }),
    );
    // The Revoke button leaves with the grant; park focus on this section's title.
    focusAfterRemoval(() => titleRef.current);
  }
  return (
    <Section title="Task permissions" titleRef={titleRef}>
      <Stack gap="sm">
        {consent === null && error === null && (
          <AsyncState status="loading" skeleton="lines" loadingLabel="Loading task permissions" />
        )}
        {consent !== null && (
          <Inline justify="between" wrap gap="md">
            <Stack gap="none">
              <Text role="body-strong">
                {consent.enabled
                  ? 'Always allow for this agent'
                  : 'Ask before creating or editing tasks'}
              </Text>
              <Text role="meta">
                {consent.enabled
                  ? `${agentName} may create and edit tasks for you. ${ALWAYS_ALLOW_STILL_ASKS}`
                  : `Choose Always Allow on a request from ${agentName} to permit future creates and edits.`}
              </Text>
            </Stack>
            {consent.enabled && (
              <ConfirmAction
                trigger={{ label: 'Revoke', intent: 'secondary', size: 'sm' }}
                title="Revoke this permission?"
                description={`${agentName} will ask before creating or editing tasks again. Anything already running may still have it until it finishes.`}
                confirmLabel="Revoke"
                errorMessage={() => 'We couldn’t revoke task permission. Try again.'}
                onConfirm={revoke}
              />
            )}
          </Inline>
        )}
        {error && (
          <Notice tone="danger" action={{ label: 'Try again', onClick: () => reload.current() }}>
            {error}
          </Notice>
        )}
      </Stack>
    </Section>
  );
}
