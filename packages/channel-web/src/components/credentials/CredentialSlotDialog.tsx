/**
 * CredentialSlotDialog — the dialog that saves one key into one slot (a
 * model provider's key, a skill's slot, a routine's signing secret). The
 * caller mounts it per opening, so every opening starts with an empty field.
 *
 * The dialog owns the request: Save resolves to close, and a refusal stays
 * open with its reason above the buttons and the key still typed.
 *
 * SECURITY: the key is a password field; it goes only into the save request,
 * and is never rendered back or logged.
 */
import { useState } from 'react';
import { Check } from 'lucide-react';
import { ConfirmAction, FormDialog, Inline, Text } from '@project-ax/ui';
import { ApiKeyField } from '@/components/credentials/ApiKeyField';
import type { Destination } from '@ax/credentials';
import { removeDestinationCredential, setDestinationCredential } from '@/lib/credentials';

export interface CredentialSlotDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The slot's human name, for the title ("Add your {label}"). */
  label: string;
  /** What uses the key ("the Linear skill"), when the title doesn't already say. */
  usedBy?: string;
  destination: Destination;
  slot: { label: string; kind: 'api-key'; description?: string };
  scope: { scope: 'global' | 'user' | 'agent'; ownerId: string | null };
  current: { set: boolean; rotatedAt?: string };
  /** The key was saved or removed: re-read. The dialog closes itself. */
  onSaved: () => void;
  expectedRevision?: string;
}

export function CredentialSlotDialog({
  open,
  onOpenChange,
  label,
  usedBy,
  destination,
  slot,
  scope,
  current,
  onSaved,
  expectedRevision,
}: CredentialSlotDialogProps) {
  const [payload, setPayload] = useState('');

  async function remove() {
    if (destination.kind !== 'routine-hmac') return;
    // A failure is shown inside the confirmation; the saved key and the draft stay as they were.
    if (!expectedRevision) throw new Error('Refresh the routine before removing its secret.');
    await removeDestinationCredential({ destination, scope, expectedRevision });
    onSaved();
    onOpenChange(false);
  }

  async function save() {
    if (destination.kind === 'routine-hmac') {
      if (!expectedRevision) throw new Error('Refresh the routine before saving its secret.');
      await setDestinationCredential({ destination, slot, scope, payload, expectedRevision });
    } else await setDestinationCredential({ destination, slot, scope, payload });
    onSaved();
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title={current.set ? `Replace your ${label}` : `Add your ${label}`}
      {...(usedBy ? { description: `Used by ${usedBy}.` } : {})}
      submitLabel={current.set ? 'Replace' : 'Save'}
      submitDisabled={payload.trim().length === 0}
      onSubmit={save}
      errorMessage={(err) => (err instanceof Error ? err.message : String(err))}
    >
      {slot.description && <Text role="meta">{slot.description}</Text>}
      {/* Saved-state cue. The secret never leaves the vault (the server returns
        presence metadata only — never the value), so we can't show even a
        masked copy; but a blank "Replace" field reads like "no key here", so we
        make the saved state unmistakable. Replacing it is then a deliberate act. */}
      {current.set && (
        <Inline gap="xs">
          <Check aria-hidden="true" className="size-3.5 shrink-0 text-foreground" />
          <Text role="meta">A key is saved — enter a new one to replace it.</Text>
        </Inline>
      )}
      {/* The same field the rail's Add key form draws (ApiKeyField). */}
      <ApiKeyField
        label={current.set ? 'Replace API key' : 'API key'}
        placeholder={current.set ? 'Enter a new key' : ''}
        value={payload}
        onChange={setPayload}
      />
      {destination.kind === 'routine-hmac' && current.set && (
        <Inline>
          <ConfirmAction
            trigger={{ label: 'Remove key', intent: 'secondary' }}
            title="Remove this key?"
            description="Without a saved signing secret, updates to this routine aren’t checked."
            confirmLabel="Remove key"
            errorMessage={(err) => (err instanceof Error ? err.message : 'Could not remove the signing secret.')}
            onConfirm={remove}
          />
        </Inline>
      )}
    </FormDialog>
  );
}
