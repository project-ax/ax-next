import { useState } from 'react';
import { upsertAuthProvider, type AuthProviderKind } from '@/lib/auth-providers';
import { Button as AxButton, Form, Inline, InsetBlock, Notice, Select, TextField } from '@project-ax/ui';

export interface AddProviderFormProps {
  onSaved: () => void;
  onCancel: () => void;
}

// (TASK-342 / audit D4) Each field carries one line of help, wired to its control as its description, so it reaches a
// screen reader rather than only a pair of eyes. This form asked a non-technical admin for a Client ID and a Client
// secret, and explained neither. They are not guessable: an admin who has never registered an OAuth app has no way to
// know that the two arrive together on one screen.

const KINDS = [
  { value: 'google', label: 'Google' },
  { value: 'github', label: 'GitHub' },
] as const;

export function AddProviderForm({ onSaved, onCancel }: AddProviderFormProps) {
  const [kind, setKind] = useState<AuthProviderKind>('google');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [allowedDomains, setAllowedDomains] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSave =
    !saving && clientId.trim().length > 0 && clientSecret.trim().length > 0;

  const handleSubmit = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      await upsertAuthProvider({
        kind,
        clientId: clientId.trim(),
        clientSecret: clientSecret.trim(),
        ...(allowedDomains.trim().length > 0
          ? { allowedDomains: allowedDomains.trim() }
          : {}),
      });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  };

  return (
    <InsetBlock>
      <Form onSubmit={() => void handleSubmit()}>
        <Select
          id="auth-provider-kind"
          label="Provider"
          value={kind}
          disabled={saving}
          onChange={(value) => setKind(value as AuthProviderKind)}
          options={KINDS}
          description="The service people will use to sign in."
        />

        <TextField
          id="auth-provider-client-id"
          label="Client ID"
          value={clientId}
          onChange={setClientId}
          disabled={saving}
          autoComplete="off"
          description="You get this when you register ax as an application with the provider above. It identifies ax, and it isn't a secret."
        />

        <TextField
          id="auth-provider-client-secret"
          label="Client secret"
          type="password"
          code
          value={clientSecret}
          onChange={setClientSecret}
          disabled={saving}
          autoComplete="off"
          description="Issued alongside the Client ID, on the same screen. Treat it like a password."
        />

        <TextField
          id="auth-provider-allowed-domains"
          label="Allowed email domains (optional)"
          value={allowedDomains}
          onChange={setAllowedDomains}
          disabled={saving}
          placeholder="example.com, partner.com"
          description="Leave this blank and anyone with an account at that provider can sign in. List your own domains to keep it to your organisation."
        />

        {error && (
          <Notice tone="danger">{error}</Notice>
        )}

        {/* Cancel is off while a save is in flight, so this footer stays two Buttons: FormActions' Cancel always works. */}
        <Inline>
          <AxButton
            intent="primary"
            type="submit"
            busy={saving}
            disabled={clientId.trim().length === 0 || clientSecret.trim().length === 0}
          >
            {error ? 'Try again' : 'Save'}
          </AxButton>
          <AxButton intent="quiet" onClick={onCancel} disabled={saving}>
            Cancel
          </AxButton>
        </Inline>
      </Form>
    </InsetBlock>
  );
}
