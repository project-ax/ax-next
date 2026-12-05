import { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button, Checkbox, Fieldset, Inline, Notice, Stack, TextField } from '@project-ax/ui';
import { setSiteAgents } from '@/lib/connections';
import type { ChatAgentSummary } from '@/lib/agents';

/**
 * Add or edit which agents an allowed-site host applies to. One dialog for both
 * flows: `add` enters a new host + picks agents; `edit` adjusts the agent set of
 * an existing host. "All agents" means EVERY personal agent you have right now
 * (a grant per agent) — the per-agent egress boundary is unchanged; this is just
 * a management view over those rows. The caller passes personal agents only: a
 * team agent's sites reach the whole team and are managed in that agent's
 * settings (TASK-1212).
 *
 * The typed host is UNTRUSTED — the server (@ax/host-grants) is the authoritative
 * validator + cap; this field only relays it and surfaces the rejection inline.
 * @project-ax/ui components only (invariant #6).
 */
export function SiteAgentsDialog({
  mode,
  open,
  onOpenChange,
  agents,
  initialHost,
  initialAgentIds,
  onSaved,
}: {
  mode: 'add' | 'edit';
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agents: ChatAgentSummary[];
  initialHost?: string;
  initialAgentIds: string[];
  onSaved: () => void;
}) {
  const [host, setHost] = useState(initialHost ?? '');
  const [selected, setSelected] = useState<Set<string>>(new Set(initialAgentIds));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset to the supplied initial state each time the dialog opens (so a reopen
  // never carries over a prior edit). In add mode default to ALL agents — the
  // common intent — which the user can narrow before saving.
  useEffect(() => {
    if (!open) return;
    setHost(initialHost ?? '');
    setSelected(
      mode === 'add' ? new Set(agents.map((a) => a.agentId)) : new Set(initialAgentIds),
    );
    setError(null);
  }, [open]);

  const allChecked = agents.length > 0 && agents.every((a) => selected.has(a.agentId));

  function toggleAll(): void {
    setSelected(allChecked ? new Set() : new Set(agents.map((a) => a.agentId)));
  }
  function toggleAgent(agentId: string): void {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(agentId)) next.delete(agentId);
      else next.add(agentId);
      return next;
    });
  }

  const trimmedHost = host.trim();
  const ready = selected.size > 0 && (mode === 'edit' || trimmedHost.length > 0);
  const canSave = !busy && ready;

  async function save(): Promise<void> {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    try {
      const targetHost = mode === 'add' ? trimmedHost : (initialHost ?? '');
      await setSiteAgents(targetHost, [...selected], initialAgentIds);
      onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? undefined : onOpenChange(false))}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {mode === 'add' ? 'Add a site' : `Edit agents for ${initialHost ?? ''}`}
          </DialogTitle>
          <DialogDescription>
            Choose which of your personal agents may reach this site. “All
            agents” covers every personal agent you have now.
          </DialogDescription>
        </DialogHeader>
        <Stack>
          {mode === 'add' && (
            <TextField
              id="allowed-site-host"
              label="Site"
              value={host}
              onChange={setHost}
              placeholder="example.com"
              autoComplete="off"
              spellCheck={false}
            />
          )}

          <Fieldset legend="Applies to">
            <Checkbox label="All agents" checked={allChecked} onChange={() => toggleAll()} />
            {agents.map((a) => (
              <Checkbox
                key={a.agentId}
                label={a.displayName}
                checked={selected.has(a.agentId)}
                onChange={() => toggleAgent(a.agentId)}
              />
            ))}
          </Fieldset>

          {error !== null && (
            <Notice tone="danger">{error}</Notice>
          )}

          <Inline justify="end">
            <Button intent="quiet" disabled={busy} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button intent="primary" busy={busy} disabled={!ready} onClick={() => void save()}>
              {mode === 'add' ? 'Add' : 'Save'}
            </Button>
          </Inline>
        </Stack>
      </DialogContent>
    </Dialog>
  );
}
