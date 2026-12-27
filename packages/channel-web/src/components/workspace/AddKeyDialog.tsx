/**
 * AddKeyDialog — the form for a connector's per-agent keys (slice 3). Two
 * callers, one form:
 *
 *   - `purpose: 'add'` — the rail Add subview. Saving IS the Add: one request
 *     carries every key the connector needs and adds it to the agent (`onSave`
 *     → `workspaceApi.attachConnector(…, keys)`), so the agent ends up with
 *     the connector AND its keys, or with neither.
 *   - `purpose: 'add-key'` — a connector row's **Add key**, when the agent's
 *     key is missing (`AgentKeyDialog`: `onSave` → `workspaceApi.setAgentKey`
 *     per slot). The connector may still be loading (`connector: null`) or
 *     have failed to (`failed`); the dialog says so in place of the form.
 *
 * Either way this collects values only — it never writes a key on its own,
 * the way `CredentialSlotDialog` does. Each slot is the same `ApiKeyField` the
 * per-slot dialog draws. Add/Save stays disabled until the connector has
 * loaded and every slot has a key.
 *
 * The dialog owns the request: a refusal keeps it open with what was typed, so
 * trying again is one click; `onSave` turns the refusal into a fixed sentence
 * (never server text). The caller mounts it per opening.
 *
 * DISCLOSURE (TASK-700): the fields sit under `ConnectorAccessNotice kind="key"`.
 * SECURITY: password fields; the keys never leave this component except in
 * `onSave`, and are never rendered or logged. The connector's stored name is
 * outside text (nothing checks what is in it), so it is cleaned here to one
 * plain line, whoever the caller is.
 * Package `FormDialog` (invariant #6): Cancel + Add/Save, which stays named
 * while it works (busy), with the fields locked.
 */
import { useState } from 'react';
import { AsyncState, FormDialog } from '@project-ax/ui';
import { ApiKeyField } from '@/components/credentials/ApiKeyField';
import { ConnectorAccessNotice } from '@/components/credentials/ConnectorAccessNotice';
import { agentKeyEntries } from '@/lib/add-connector';
import type { Connector } from '@/lib/connectors';
import { connectorDisplayName } from '@/lib/grant-copy';
import { humanizeSlotLabel } from '@/lib/humanize';
import type { AgentConnectorKey } from '@/lib/workspace-api';

export interface AddKeyDialogProps {
  /** `null` while it loads (`'add-key'` only). */
  connector: Connector | null;
  /** Shown while the connector loads, or when it failed to. */
  connectorName?: string;
  /** The connector didn't load: say so, with no form. */
  failed?: boolean;
  /** Read the connector again after it failed to load. */
  onRetry?: () => void;
  /** `'add'` (default): the Add subview. `'add-key'`: a row's Add key. */
  purpose?: 'add' | 'add-key';
  /** The agent's display name. */
  agentName: string;
  /** A team agent: everyone using it uses this key. */
  teamAgent: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Save these keys (and, for `'add'`, add the connector). Resolves once
   * saved; rejects with an `Error` whose message is the sentence to show.
   */
  onSave: (keys: AgentConnectorKey[]) => Promise<void>;
}

export function AddKeyDialog({
  connector,
  connectorName,
  failed = false,
  onRetry,
  purpose = 'add',
  agentName,
  teamAgent,
  open,
  onOpenChange,
  onSave,
}: AddKeyDialogProps) {
  const entries = connector === null ? [] : agentKeyEntries(connector);
  const name = connectorDisplayName({
    connectorId: connector?.id ?? '',
    name: connector?.name ?? connectorName ?? '',
  });
  const adding = purpose === 'add';
  // Both callers mount this per opening, so no key outlives the dialog.
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});

  const complete =
    entries.length > 0 && entries.every((e) => (values[e.slot] ?? '').trim().length > 0);

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title={adding ? `Add ${name}` : `Add a key for ${name}`}
      description={
        teamAgent
          ? `Everyone using ${agentName} will use this key for ${name}.`
          : `${agentName} will use this key for ${name}.`
      }
      submitLabel={adding ? 'Add' : 'Save'}
      submitDisabled={failed || !complete}
      // Leading/trailing spaces and newlines are never part of a key (a paste
      // often brings a trailing newline), so they are trimmed before anything
      // is encoded or sent — for the Add form and the rail's Add key alike.
      onSubmit={() =>
        onSave(entries.map((entry) => ({ slot: entry.slot, payload: (values[entry.slot] ?? '').trim() })))
      }
      errorMessage={(err) =>
        err instanceof Error
          ? err.message
          : adding
            ? 'We couldn’t add it just now. Please try again.'
            : 'We couldn’t save the key just now. Please try again.'
      }
    >
      {failed ? (
        <AsyncState
          status="error"
          skeleton="rows"
          loadingLabel={`Loading ${name}`}
          error={{ message: `We couldn’t open ${name} just now.`, ...(onRetry ? { onRetry } : {}) }}
        />
      ) : connector === null ? (
        <AsyncState status="loading" skeleton="rows" loadingLabel={`Loading ${name}`} />
      ) : (
        <>
          <ConnectorAccessNotice kind="key" />
          {entries.map((entry) => {
            const meta = connector.capabilities.credentials.find((s) => s.slot === entry.slot);
            return (
              <ApiKeyField
                key={entry.slot}
                label={humanizeSlotLabel(entry.slot, entry.service)}
                value={values[entry.slot] ?? ''}
                onChange={(v) => setValues((prev) => ({ ...prev, [entry.slot]: v }))}
                {...(meta?.kind === 'api-key' && meta.description !== undefined
                  ? { description: meta.description }
                  : {})}
              />
            );
          })}
        </>
      )}
    </FormDialog>
  );
}
