import { useState, type FormEvent } from 'react';
import { Form, FormActions, Notice, Select, TextField } from '@project-ax/ui';
import { SetupShell, SETUP_UNEXPECTED } from './SetupShell';

interface Props {
  onComplete: () => void;
}

// Ids are fully-qualified `provider/model-id` refs — the shape POST /setup/model
// validates and stores verbatim (the agents allow-list and `settings:fast-model`
// both speak it). The wizard only offers Anthropic today; the prefix is part of
// the id, NOT something a later step tacks on.
const MODELS = [
  { id: 'anthropic/claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5 (fast)', kind: 'fast' as const },
  { id: 'anthropic/claude-sonnet-4-6', label: 'Claude Sonnet 4.6 (balanced)', kind: 'either' as const },
  { id: 'anthropic/claude-opus-4-7', label: 'Claude Opus 4.7 (capable)', kind: 'default' as const },
];

export function StepModel({ onComplete }: Props) {
  const [apiKey, setApiKey] = useState('');
  const [fastModel, setFastModel] = useState('anthropic/claude-haiku-4-5-20251001');
  const [defaultModel, setDefaultModel] = useState('anthropic/claude-sonnet-4-6');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch('/setup/model', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'ax-admin' },
        body: JSON.stringify({ apiKey, models: { fast: fastModel, default: defaultModel } }),
      });
      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (r.ok && body['ok'] === true) onComplete();
      else if (body['reason'] === 'credential-invalid') setErr('That API key was rejected. Double-check and try again.');
      else if (body['reason'] === 'credential-validation-timeout') setErr('Validation timed out. Network problem? Try again.');
      else if (body['reason'] === 'credential-validation-error') setErr('Validation failed. Try again.');
      else {
        console.warn('[setup] model step failed', r.status, body['reason']);
        setErr(SETUP_UNEXPECTED);
      }
    } catch (err) {
      console.warn('[setup] model step request failed', err);
      setErr('We couldn’t reach the server. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  // Filter models: fast options exclude 'default'; default options exclude 'fast'.
  const option = (m: (typeof MODELS)[number]) => ({ value: m.id, label: m.label });
  const fastOptions = MODELS.filter((m) => m.kind === 'fast' || m.kind === 'either').map(option);
  const defaultOptions = MODELS.filter((m) => m.kind === 'default' || m.kind === 'either').map(option);

  return (
    <SetupShell
      step={3}
      title="Connect Anthropic"
      description="We'll check your API key, then create a chat agent to get you started."
    >
      <Form onSubmit={(e) => void submit(e)}>
        <TextField
          id="setup-api-key"
          label="API key"
          type="password"
          value={apiKey}
          onChange={setApiKey}
          placeholder="sk-ant-..."
          required
          autoFocus
          code
        />
        <Select
          id="setup-fast-model"
          label="Fast model (titles, short tasks)"
          value={fastModel}
          onChange={setFastModel}
          options={fastOptions}
        />
        <Select
          id="setup-default-model"
          label="Chat model"
          value={defaultModel}
          onChange={setDefaultModel}
          options={defaultOptions}
        />
        {err !== null && <Notice tone="danger">{err}</Notice>}
        <FormActions submitLabel="Finish setup" busy={busy} disabled={apiKey.length === 0} />
      </Form>
    </SetupShell>
  );
}
