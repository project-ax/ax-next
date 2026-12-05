/**
 * ModelConfigTab — pick the fast-model used by conversation auto-titling.
 *
 * Storage shape: `provider/model-id` in the kernel `storage:*` surface at
 * key `settings:fast-model`. The wizard seeds the same key during
 * onboarding; @ax/conversation-titles reads it at every chat:turn-end and
 * falls back to its plugin config when absent. The wire layer lives in
 * `lib/admin-settings.ts` (GET/PUT `/admin/settings/fast-model`).
 *
 * The previous shape had a second "runner-model" role and POSTed to a
 * deleted `/admin/credentials` endpoint; both are gone here — runner
 * model is set per-agent via the Agents tab.
 */
import { useEffect, useRef, useState } from 'react';
import { fetchCatalog, fetchPolicy, type CatalogProvider } from '@/lib/models-admin';
import { labelFor } from '@/lib/models-picker';
import {
  AsyncState,
  Button as AxButton,
  Combobox,
  Inline,
  Notice,
  Stack,
  Text,
  type ComboboxGroup,
} from '@project-ax/ui';
import { getAdminSetting, putAdminSetting } from '@/lib/admin-settings';
import { Separator } from '@/components/ui/separator';
import { SettingsHelp } from '../settings/SettingsLayout';

interface RoleMeta {
  id: 'fast-model';
  pill: string;
  label: string;
  description: string;
}

const ROLE: RoleMeta = {
  id: 'fast-model',
  pill: 'fast',
  label: 'Helper model',
  description:
    'Used for conversation titles, quick classification, low-latency tasks. ' +
    'Each agent picks its own primary chat model separately on the Agents tab.',
};

export function ModelConfigTab() {
  const [providers, setProviders] = useState<CatalogProvider[]>([]);
  const [enabledModels, setEnabledModels] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  // (D7) Bumping this re-runs the load effect — what the Retry button needs.
  const [reloadTick, setReloadTick] = useState(0);
  const [originalModel, setOriginalModel] = useState('');
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
  const savedTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        // Policy and setting failures must not become an empty picker.
        // Catalog labels are optional: the enabled refs remain usable when
        // discovery fails, just as they do in the Models tab's selected list.
        const [policy, current, catalog] = await Promise.all([
          fetchPolicy(),
          getAdminSetting('fast-model'),
          fetchCatalog().catch((err: unknown) => {
            console.warn('[model-config] could not load model labels', err);
            return []; // The saved enabled refs remain the authority.
          }),
        ]);
        if (cancelled) return;
        setProviders(catalog);
        setEnabledModels(policy.allowed);
        setSelectedModel(current ?? '');
        setOriginalModel(current ?? '');
        setLoadError(false);
      } catch (err) {
        if (cancelled) return;
        // The dev detail stays in the console. An admin gets a sentence and
        // a way to try again — which this pane had no way to do at all.
        console.warn('[model-config] could not load providers', err);
        setLoadError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      if (savedTimeoutRef.current !== null) {
        clearTimeout(savedTimeoutRef.current);
        savedTimeoutRef.current = null;
      }
    };
  }, [reloadTick]);

  const byProvider = new Map<string, string[]>();
  for (const ref of enabledModels) {
    const id = ref.split('/')[0]!;
    const refs = byProvider.get(id) ?? [];
    refs.push(ref);
    byProvider.set(id, refs);
  }
  // One group per provider. Each option also carries its provider as its second line, so two providers' models with
  // one label stay apart by name, and a search for the provider finds its models (the ref is searched too).
  const groups: ComboboxGroup[] = [...byProvider].map(([id, refs]) => {
    const providerName = providers.find((p) => p.id === id)?.name ?? id;
    return {
      label: providerName,
      options: refs.map((ref) => ({ value: ref, label: labelFor(ref, providers), description: providerName })),
    };
  });
  const noModels = enabledModels.length === 0;
  const selectedEnabled = enabledModels.includes(selectedModel);

  const handleSave = async () => {
    if (!selectedEnabled) return;
    setSaving(true);
    setSaveError(false);
    setSavedOk(false);
    if (savedTimeoutRef.current !== null) {
      clearTimeout(savedTimeoutRef.current);
      savedTimeoutRef.current = null;
    }
    try {
      await putAdminSetting('fast-model', selectedModel);
      setOriginalModel(selectedModel);
      setSavedOk(true);
      savedTimeoutRef.current = setTimeout(() => {
        setSavedOk(false);
        savedTimeoutRef.current = null;
      }, 2000);
    } catch (err) {
      console.warn('[model-config] could not save the helper model', err);
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  if (loading || loadError) {
    // (D7) This used to be a dead end: the raw error message interpolated into
    // the banner, and no way to try again short of reloading the page.
    return (
      <AsyncState
        status={loading ? 'loading' : 'error'}
        skeleton="lines"
        loadingLabel="Loading enabled models…"
        error={{ message: 'We couldn’t load your enabled models.', onRetry: () => setReloadTick((t) => t + 1) }}
      />
    );
  }

  return (
    <div className="font-sans">

      <Stack gap="md">
        {noModels && <Notice tone="info">Enable a model in Settings → Models, then choose it here.</Notice>}
        {selectedModel.length > 0 && !selectedEnabled && (
          <Notice tone="info">
            The saved helper model isn’t enabled in Settings → Models. Choose an enabled model to change it.
          </Notice>
        )}
        <Stack gap="sm">
          <Inline gap="sm">
            <Text role="body-strong">Model</Text>
            <SettingsHelp title="Model">{ROLE.description}</SettingsHelp>
          </Inline>
          {/* A saved model that's no longer enabled shows its ref: never another option (#401). */}
          <Combobox
            label={ROLE.label}
            hideLabel
            value={selectedModel}
            onChange={setSelectedModel}
            options={groups}
            disabled={noModels || saving}
            placeholder={noModels ? '— Enable a model first —' : '— Select a model —'}
            searchLabel="Search or pick a model…"
            emptyText="No model matches."
          />
        </Stack>
      </Stack>
      <Separator />

      {(selectedModel !== originalModel || savedOk || saveError) &&
      <div className="mt-6 pt-4 border-t border-rule-soft flex items-center gap-3">
        <AxButton
          intent="primary"
          onClick={() => void handleSave()}
          busy={saving}
          disabled={!selectedEnabled}
        >
          {savedOk ? '✓ Saved' : 'Save changes'}
        </AxButton>
        {selectedModel !== originalModel && <AxButton intent="quiet" disabled={saving} onClick={() => { setSelectedModel(originalModel); setSaveError(false); }}>Cancel</AxButton>}
        {savedOk && (
          <span className="text-[12.5px] text-muted-foreground">
            Changes apply on the next chat turn.
          </span>
        )}
        {saveError && (
          // (D7) Was the raw thrown message — including the internal
          // "unavailable or ambiguous across configured providers" string,
          // which describes our resolver rather than anything the reader did.
          <Notice tone="danger">We couldn’t save that. Give it another try in a moment.</Notice>
        )}
      </div>}
    </div>
  );
}
