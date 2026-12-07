import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { putModelPrices, type ModelPrice } from '@/lib/usage-admin';
import { failureMessage } from '@/lib/usage-copy';
import {
  Card,
  DataTable,
  Form,
  FormActions,
  Grid,
  Inline,
  Notice,
  Section,
  Stack,
  Text,
  TextField,
  type DataTableColumn,
} from '@project-ax/ui';

const rates = [
  ['inputUsdPerMillion', 'Input'],
  ['outputUsdPerMillion', 'Output'],
  ['cacheReadUsdPerMillion', 'Cache read'],
  ['cacheWriteUsdPerMillion', 'Cache write'],
] as const;
type RateKey = (typeof rates)[number][0];
const blank: ModelPrice = {
  model: '',
  inputUsdPerMillion: 0,
  outputUsdPerMillion: 0,
  cacheReadUsdPerMillion: 0,
  cacheWriteUsdPerMillion: 0,
};
function id(model: string) {
  return model.toLowerCase().replace(/^(?:(?:openrouter|anthropic)\/)+/, '');
}
export function UsagePricesCard({
  prices,
  onSaved,
}: {
  prices: ModelPrice[];
  onSaved: (prices: ModelPrice[]) => void;
}) {
  const [draft, setDraft] = useState<ModelPrice | null>(null);
  // What was typed in each rate box, kept as typed: the draft holds numbers, and "1." or "2.50" must not be rewritten
  // under the cursor. Cleared whenever a new draft starts.
  const [typed, setTyped] = useState<Partial<Record<RateKey, string>>>({});
  const ratesHintId = `price-rates-hint-${useId()}`;
  const [editingModel, setEditingModel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const validModel =
    draft !== null && /^[a-zA-Z0-9][a-zA-Z0-9/_.:@+-]{0,199}$/.test(draft.model.trim());
  // A new price starts with no model: that's unfinished, not wrong, so it
  // isn't marked until something is typed. Save still waits for a valid one.
  const modelInvalid = draft !== null && draft.model.trim() !== '' && !validModel;
  const validRates =
    draft !== null &&
    rates.every(
      ([key]) =>
        Number.isFinite(draft[key]) &&
        draft[key] >= 0 &&
        draft[key] <= 10000 &&
        Math.abs(draft[key] * 100 - Math.round(draft[key] * 100)) < 1e-7,
    );
  const save = async (next: ModelPrice[]) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await putModelPrices(next));
      setDraft(null);
    } catch (err) {
      setError(failureMessage("We couldn't save model prices.", err));
    } finally {
      setBusy(false);
    }
  };
  const columns: DataTableColumn<ModelPrice>[] = [
    { key: 'model', header: 'Model', grow: true, cell: (p) => p.model },
    ...rates.map(([key, label]): DataTableColumn<ModelPrice> => ({ key, header: label, cell: (p) => p[key] })),
    {
      key: 'actions',
      header: 'Actions',
      hideHeader: true,
      cell: (p) => (
        <Inline gap="sm">
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            aria-label={`Edit price for ${p.model}`}
            onClick={() => { setEditingModel(p.model); setTyped({}); setDraft({ ...p }); }}
          >
            Edit
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            aria-label={`Remove price for ${p.model}`}
            onClick={() => void save(prices.filter((x) => x.model !== p.model))}
          >
            Remove
          </Button>
        </Inline>
      ),
    },
  ];
  return (
    <Section
      title="Model prices"
      description="Estimates in USD per million tokens. Saved prices apply to future usage; past estimates stay as recorded. Without an override, Claude families use built-in rates and other models use a conservative high rate."
    >
      <Card>
        <Stack gap="md">
          {prices.length > 0 && (
            <DataTable
              caption="Model prices"
              hideCaption
              columns={columns}
              rows={prices}
              rowKey={(p) => p.model}
              loading={false}
              loadingLabel="Loading model prices…"
              error={null}
              empty={{ title: 'No model prices yet.' }}
            />
          )}
          {error && (
            <Notice tone="danger">{error}</Notice>
          )}
          {draft === null ? (
            <Button
              className="self-start"
              variant="outline"
              disabled={busy || prices.length >= 100}
              onClick={() => {
                setError(null);
                setEditingModel(null);
                setTyped({});
                setDraft({ ...blank });
              }}
            >
              Add model price
            </Button>
          ) : (
            <Form
              noValidate
              onSubmit={() => {
                if (validModel && validRates)
                  void save([
                    ...prices.filter((p) => p.model !== editingModel && id(p.model) !== id(draft.model)),
                    { ...draft, model: draft.model.trim() },
                  ]);
              }}
            >
              <TextField
                id="price-model"
                label="Model reference"
                value={draft.model}
                onChange={(model) => setDraft({ ...draft, model })}
                invalid={modelInvalid}
                description="Use the exact model reference from Models and keys, for example openrouter/vendor/model-name."
              />
              <Grid columns={{ base: 2, md: 4 }}>
                {rates.map(([key, label]) => (
                  <TextField
                    key={key}
                    id={`price-${key}`}
                    label={`${label} (USD/M)`}
                    type="number"
                    inputMode="decimal"
                    min={0}
                    max={10000}
                    step="0.01"
                    value={typed[key] ?? (Number.isNaN(draft[key]) ? '' : String(draft[key]))}
                    onChange={(text) => {
                      setTyped({ ...typed, [key]: text });
                      setDraft({ ...draft, [key]: text === '' ? NaN : Number(text) });
                    }}
                    invalid={!validRates}
                    aria-describedby={ratesHintId}
                  />
                ))}
              </Grid>
              <Text role="caption" id={ratesHintId}>
                Enter non-negative prices up to $10,000, with at most two decimal places. Zero means those tokens are
                free.
              </Text>
              {/* Cancel waits while a save is in flight, as it always has. */}
              <FormActions
                submitLabel="Save model price"
                busy={busy}
                disabled={!validModel || !validRates}
                onCancel={() => setDraft(null)}
              />
            </Form>
          )}
        </Stack>
      </Card>
    </Section>
  );
}
