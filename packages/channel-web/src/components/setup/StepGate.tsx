import { useEffect, useState } from 'react';
import { Form, FormActions, Notice, TextField } from '@project-ax/ui';
import { SetupShell, SETUP_UNEXPECTED } from './SetupShell';

interface Props {
  autoToken: string | null;
  onClaimed: () => void;
}

export function StepGate({ autoToken, onClaimed }: Props) {
  const [token, setToken] = useState(autoToken ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(t: string) {
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch('/setup/claim', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'ax-admin' },
        body: JSON.stringify({ token: t }),
      });
      if (r.ok) onClaimed();
      else if (r.status === 401) setErr('That token didn’t match. Check you copied all of it.');
      else if (r.status === 410) setErr('Setup is already finished on this server.');
      else if (r.status === 429) setErr('Too many attempts. Wait a minute and try again.');
      else {
        // (B7) The status number told the reader nothing and told a developer
        // nothing they couldn't get from the console.
        console.warn('[setup] claim failed', r.status);
        setErr(SETUP_UNEXPECTED);
      }
    } catch (err) {
      console.warn('[setup] claim request failed', err);
      setErr('We couldn’t reach the server. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (autoToken !== null && autoToken.length > 0) void submit(autoToken);
    // submit is stable within this render and only depends on the autoToken
    // captured at mount time; intentionally one-shot on autoToken arrival.
  }, [autoToken]);

  return (
    <SetupShell
      step={1}
      title="Welcome to ax"
      // (B9) "from your terminal" assumes the reader knows which output, from
      // when. Name the moment it was printed, and say the link is the easy
      // path — the token field is the fallback, not the instruction.
      description="Open the setup link we printed when you started ax. Or paste the token from it below."
    >
      <Form onSubmit={() => void submit(token)}>
        <TextField
          id="setup-token"
          label="Bootstrap token"
          value={token}
          onChange={setToken}
          placeholder="ax_bs_..."
          autoFocus
          code
        />
        {err !== null && <Notice tone="danger">{err}</Notice>}
        <FormActions submitLabel="Continue" busy={busy} disabled={token.length === 0} />
      </Form>
    </SetupShell>
  );
}
