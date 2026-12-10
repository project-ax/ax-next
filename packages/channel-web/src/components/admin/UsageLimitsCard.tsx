/**
 * The "Limits" card on the Usage tab: workspace protection and defaults for each person.
 *
 * The form mirrors the server's bounds so a typo gets a sentence at the field
 * rather than a refusal after the fact; the server re-checks and is the
 * authority (`USAGE_LIMIT_BOUNDS`). Save stays off until there is a valid
 * change to save, so the button is never a question.
 *
 * `limits === null` means "still loading": the card keeps its place and shows
 * skeletons, so the page does not jump when the numbers arrive.
 */
import { useState } from 'react';
import {
  AsyncState,
  Card,
  Form,
  FormActions,
  List,
  ListRow,
  Notice,
  Section,
  Stack,
  TextField,
  toast,
} from '@project-ax/ui';
import { USAGE_LIMIT_BOUNDS, putUsageLimits, type UsageLimits } from '@/lib/usage-admin';
import { DAILY_LIMIT_INVALID, TURNS_LIMIT_INVALID, failureMessage } from '@/lib/usage-copy';

const DAILY = USAGE_LIMIT_BOUNDS.dailySpendUsd;
const TURNS = USAGE_LIMIT_BOUNDS.turnsPerHour;

function parseDaily(text: string): number | null {
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= DAILY.min && n <= DAILY.max ? n : null;
}

function parseTurns(text: string): number | null {
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isInteger(n) && n >= TURNS.min && n <= TURNS.max ? n : null;
}

/** "5" -> "5.00" for dollars; anything already finer than cents is left alone. */
function dailyText(n: number): string {
  return Math.abs(n * 100 - Math.round(n * 100)) < 1e-9 ? n.toFixed(2) : String(n);
}

interface Draft {
  daily: string;
  turns: string;
  fleet: string;
  assumed: string;
}

export interface UsageLimitsCardProps {
  /** The saved limits, or `null` while the first read is in flight. */
  limits: UsageLimits | null;
  /** Called with what the server saved, so the rest of the tab uses it too. */
  onSaved: (limits: UsageLimits) => void;
}

export function UsageLimitsCard({ limits, onSaved }: UsageLimitsCardProps) {
  /*
    `draft === null` means "untouched": the inputs mirror the saved limits, so
    there is no effect syncing props into state and no way for a background
    refresh to overwrite half-typed numbers. The first keystroke copies both
    fields into a draft; a save (or nothing) puts it back to null.
  */
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const dailyValue = draft?.daily ?? (limits ? dailyText(limits.dailySpendUsd) : '');
  const turnsValue = draft?.turns ?? (limits ? String(limits.turnsPerHour) : '');

  const fleetValue = draft?.fleet ?? (limits ? dailyText(limits.fleetDailySpendUsd) : '');
  const assumedValue = draft?.assumed ?? (limits ? dailyText(limits.assumedTurnCostUsd) : '');
  const fleet = fleetValue.trim() === '' ? null : Number(fleetValue);
  const assumed = assumedValue.trim() === '' ? null : Number(assumedValue);
  const fleetValid =
    fleet !== null && Number.isFinite(fleet) && fleet >= 0.01 && fleet <= 1_000_000;
  const assumedValid =
    assumed !== null && Number.isFinite(assumed) && assumed >= 0 && assumed <= 100;
  const daily = parseDaily(dailyValue);
  const turns = parseTurns(turnsValue);
  // A field can only be wrong once it has been edited: saved values are valid.
  const dailyInvalid = draft !== null && daily === null;
  const turnsInvalid = draft !== null && turns === null;
  const changed =
    limits !== null &&
    daily !== null &&
    turns !== null &&
    fleetValid &&
    assumedValid &&
    (daily !== limits.dailySpendUsd ||
      turns !== limits.turnsPerHour ||
      fleet !== limits.fleetDailySpendUsd ||
      assumed !== limits.assumedTurnCostUsd);

  const edit = (patch: Partial<Draft>) => {
    if (limits === null) return;
    setSaveError(null);
    setDraft({
      daily: dailyValue,
      turns: turnsValue,
      fleet: fleetValue,
      assumed: assumedValue,
      ...patch,
    });
  };

  const save = async () => {
    // Enter can submit even while the button is off; the same guard applies.
    if (daily === null || turns === null || !changed || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await putUsageLimits({
        dailySpendUsd: daily,
        turnsPerHour: turns,
        fleetDailySpendUsd: fleet!,
        assumedTurnCostUsd: assumed!,
      });
      setDraft(null);
      onSaved(saved);
      toast.show({
        title: 'Limits saved',
        description: 'Default limits updated. Individual overrides still apply.',
      });
    } catch (err) {
      setSaveError(
        failureMessage("We couldn't save your changes.", err, {
          settled: 'Nothing was changed.',
        }),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Form onSubmit={() => void save()} noValidate>
      <Section title="Limits">
        <Card>
            <Stack gap="lg">
            <Stack gap="lg">
              {limits === null ? (
                <AsyncState status="loading" skeleton="rows" loadingLabel="Loading usage limits" />
              ) : (
                <List label="Limits">
                  <ListRow title="Workspace per day" meta={`$${fleetValue}`} expandable={{ content: (<>
                  <TextField
                    id="usage-fleet-limit"
                    label="Daily spend limit for the whole workspace (USD)"
                    type="number"
                    inputMode="decimal"
                    min={0.01}
                    max={1_000_000}
                    step="0.01"
                    value={fleetValue}
                    onChange={(fleet) => edit({ fleet })}
                    description="At this total across all people over a rolling 24 hours, new model calls pause for everyone. Calls already running may finish and add spend."
                    error={draft !== null && !fleetValid ? 'Enter an amount between $0.01 and $1,000,000.' : undefined}
                  />
                  </>) }} />
                  <ListRow title="Per person per day" meta={`$${dailyValue}`} expandable={{ content: (<>
                  <TextField
                    id="usage-daily-limit"
                    label="Daily spend limit per person (USD)"
                    type="number"
                    inputMode="decimal"
                    min={DAILY.min}
                    max={DAILY.max}
                    step="0.01"
                    value={dailyValue}
                    onChange={(daily) => edit({ daily })}
                    description="We estimate spend from how much each person's agents use, over a rolling 24 hours. It's a safety limit, not a bill: models we don't recognize are counted at a high rate. At the limit, their next message waits until usage frees up. A running task can continue up to twice this amount before its next model call is blocked. The workspace limit can stop it sooner."
                    error={dailyInvalid ? DAILY_LIMIT_INVALID : undefined}
                  />
                  </>) }} />

                  <ListRow title="Messages per person per hour" meta={turnsValue} expandable={{ content: (<>
                  <TextField
                    id="usage-turns-limit"
                    label="Messages per person per hour"
                    type="number"
                    inputMode="numeric"
                    min={TURNS.min}
                    max={TURNS.max}
                    step="1"
                    value={turnsValue}
                    onChange={(turns) => edit({ turns })}
                    description="Includes messages that scheduled routines send for them."
                    error={turnsInvalid ? TURNS_LIMIT_INVALID : undefined}
                  />
                  </>) }} />
                  <ListRow title="Unreported usage estimate" meta={`$${assumedValue}`} expandable={{ content: (<>
                  <TextField
                    id="usage-assumed-cost"
                    label="Estimate for an unreported or interrupted turn (USD)"
                    type="number"
                    inputMode="decimal"
                    min={0}
                    max={100}
                    step="0.01"
                    value={assumedValue}
                    onChange={(assumed) => edit({ assumed })}
                    description="Used when a turn ends without reporting usage. If the credential proxy measured more, we use its larger estimate."
                    error={draft !== null && !assumedValid ? 'Enter an amount between $0 and $100.' : undefined}
                  />
                  </>) }} />
                </List>
              )}
              {saveError !== null && (
                <Notice tone="danger">{saveError}</Notice>
              )}
            </Stack>
            {(draft !== null || saving || saveError !== null) && (
              // Cancel is disabled while a save is in flight (FormActions does that), as it always has been.
              <FormActions
                submitLabel="Save limits"
                busy={saving}
                disabled={!changed}
                onCancel={() => {
                  setDraft(null);
                  setSaveError(null);
                }}
              />
            )}
          </Stack>
        </Card>
      </Section>
    </Form>
  );
}
