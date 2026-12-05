import { useId, useState } from 'react';
import { putUserLimits, type UsageUser } from '@/lib/usage-admin';
import { failureMessage, personLabel } from '@/lib/usage-copy';
import { Form, FormActions, Grid, Notice, Text, TextField } from '@project-ax/ui';

export function UsageOverrideEditor({
  user,
  onSaved,
  onCancel,
}: {
  user: UsageUser;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [daily, setDaily] = useState(String(user.overrides?.dailySpendUsd ?? ''));
  const [turns, setTurns] = useState(String(user.overrides?.turnsPerHour ?? ''));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hintId = `limits-hint-${useId()}`;
  const dailyValid =
    daily.trim() === '' ||
    (Number.isFinite(Number(daily)) && Number(daily) >= 0.01 && Number(daily) <= 10_000);
  const turnsValid =
    turns.trim() === '' ||
    (Number.isInteger(Number(turns)) && Number(turns) >= 1 && Number(turns) <= 100_000);
  const save = async () => {
    if (!dailyValid || !turnsValid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const input = {
        ...(daily.trim() === '' ? {} : { dailySpendUsd: Number(daily) }),
        ...(turns.trim() === '' ? {} : { turnsPerHour: Number(turns) }),
      };
      await putUserLimits(user.userId, Object.keys(input).length ? input : null);
      onSaved();
    } catch (err) {
      setError(failureMessage("We couldn't save these limits.", err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Form onSubmit={() => void save()} noValidate>
      <Text role="body-strong">Limits for {personLabel(user)}</Text>
      <Grid columns={{ base: 1, md: 2 }}>
        <TextField
          id={`daily-${user.userId}`}
          label="Daily spend (USD)"
          type="number"
          min={0.01}
          max={10000}
          step="0.01"
          value={daily}
          onChange={setDaily}
          invalid={!dailyValid}
          aria-describedby={hintId}
        />
        <TextField
          id={`turns-${user.userId}`}
          label="Messages per hour"
          type="number"
          min={1}
          max={100000}
          step="1"
          value={turns}
          onChange={setTurns}
          invalid={!turnsValid}
          aria-describedby={hintId}
        />
      </Grid>
      <Text role="caption" id={hintId}>
        Leave a field empty to use the workspace default. The workspace spend limit always applies.
      </Text>
      {error && (
        <Notice tone="danger">{error}</Notice>
      )}
      {/* Cancel waits while a save is in flight, as it always has. */}
      <FormActions
        submitLabel="Save person’s limits"
        busy={busy}
        disabled={!dailyValid || !turnsValid}
        onCancel={() => {
          if (!busy) onCancel();
        }}
      />
    </Form>
  );
}
