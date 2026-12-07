import { useEffect, useRef, useState } from 'react';
import { Copy } from 'lucide-react';
import { validateWebhookPath } from '@ax/routines-contract';
import { routineApi, type RoutineReceiver } from '@/lib/routines';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { AsyncState, Button as AxButton, Inline, Notice, Stack, Text, TextField } from '@project-ax/ui';

export function WebhookAddressFields({ agentId, routineId, path, saved, disabled, onPendingChange }: {
  agentId: string; routineId?: string | undefined; path: string; saved: boolean; disabled: boolean;
  onPendingChange: (pending: boolean) => void;
}) {
  const [receiver, setReceiver] = useState<RoutineReceiver | null>(null);
  const [failed, setFailed] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const flight = useRef(false);
  const alive = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (!routineId) return;
    let active = true;
    setReceiver(null); setFailed(false); setNotice('');
    void routineApi.getTaskReceiver({ agentId, routineId }).then(value => { if (active) setReceiver(value); }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [agentId, routineId, generation]);
  async function replace() {
    if (flight.current || !routineId || !receiver) return;
    flight.current = true; setBusy(true); onPendingChange(true); setNotice('');
    try {
      const next = await routineApi.replaceTaskReceiver({ agentId, routineId }, receiver.version);
      if (alive.current) { setReceiver(next); setConfirm(false); setNotice('Address replaced. Update the address in the other app.'); }
    } catch {
      // The write may have landed. Hide the earlier address and read current state;
      // never retry a replacement blindly after an unknown response.
      if (alive.current) { setReceiver(null); setFailed(true); setConfirm(false); }
    } finally {
      flight.current = false;
      if (alive.current) { setBusy(false); onPendingChange(false); }
    }
  }
  if (!routineId) return <Text role="caption">Save this task to get its own webhook address.</Text>;
  if (failed) return <Notice tone="danger"
    action={{ label: 'Try again', busy: disabled, onClick: () => setGeneration(v => v + 1) }}>
    We couldn’t load the current address. Reload it before copying or replacing it.
  </Notice>;
  if (!receiver) return <AsyncState status="loading" skeleton="lines" loadingLabel="Loading webhook address" />;
  const preview = validateWebhookPath(path) ? `${new URL(receiver.url, window.location.origin).href}${path}` : null;
  const about = saved ? 'This address belongs only to this task.' : 'Preview only — save to apply path changes.';
  const legacy = receiver.legacyActive ? 'Existing app addresses still work. Replacing this address also turns off those earlier addresses for this task.' : null;
  return <Stack gap="sm">
    {preview ? <><TextField label="Webhook URL" readOnly code value={preview} description={about}
      action={{ label: 'Copy webhook URL', icon: Copy, disabled, onClick: () => {
        void navigator.clipboard?.writeText(preview).then(() => setNotice('Copied webhook URL.')).catch(() => setNotice('Couldn’t copy. Select the URL to copy it.'));
      } }} />
      {legacy && <Text role="caption">{legacy}</Text>}
    </> : <>
      {/* No URL to show, so nothing for a label to name: the heading is text. */}
      <Text role="body-strong">Webhook URL</Text>
      <Text role="caption">Enter a valid path to preview the webhook URL.</Text>
      <Text role="caption">{about}</Text>
      {legacy && <Text role="caption">{legacy}</Text>}
    </>}
    <Inline><AxButton disabled={disabled || busy} onClick={() => setConfirm(true)}>Replace address</AxButton></Inline>
    <Text role="caption" inline><span role="status">{notice}</span></Text>
    <Dialog open={confirm} onOpenChange={open => { if (!busy) setConfirm(open); }}>
      <DialogContent><DialogHeader><DialogTitle>Replace this task’s address?</DialogTitle>
        <DialogDescription>Its current and earlier addresses will stop accepting updates. Copy the new address into the other app afterward. Other tasks keep their addresses.</DialogDescription>
      </DialogHeader><DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirm(false)}>Keep address</Button>
        <AxButton intent="primary" busy={busy} onClick={() => { void replace(); }}>Replace address</AxButton>
      </DialogFooter></DialogContent>
    </Dialog>
  </Stack>;
}
