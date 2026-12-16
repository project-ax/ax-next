import { useEffect, useState } from 'react';
import { AsyncState, Notice, Stack, Text } from '@project-ax/ui';
import { fetchOwnUsage, type PersonalUsage } from '@/lib/usage-admin';
import { formatUsd } from '@/lib/usage-copy';

/** Mounted inside the account menu: read only the authenticated user's totals. */
export function PersonalUsageLine() {
  const [usage, setUsage] = useState<PersonalUsage | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    const read = async () => {
      try {
        const value = await fetchOwnUsage();
        if (live) {
          setUsage(value);
          setFailed(false);
        }
      } catch {
        if (live) setFailed(true);
      }
    };
    void read();
    const timer = setInterval(() => void read(), 60_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [attempt]);
  return failed ? (
    <Notice
      tone="danger"
      action={{
        label: 'Try again',
        onClick: () => {
          setFailed(false);
          setAttempt((n) => n + 1);
        },
      }}
    >
      Usage unavailable
    </Notice>
  ) : usage ? (
    <Stack gap="none">
      <Text role="caption" live="polite">{`${formatUsd(usage.spendUsd)} of ${formatUsd(usage.limits.dailySpendUsd)} used in the last 24 hours`}</Text>
      <Text role="caption" live="polite">{`${usage.turnsLastHour} of ${usage.limits.turnsPerHour} messages in the last hour`}</Text>
    </Stack>
  ) : (
    <AsyncState status="loading" skeleton="lines" loadingLabel="Loading your usage" />
  );
}
