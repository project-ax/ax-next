/**
 * The "Pause agents for <name>?" confirmation on the Usage tab.
 *
 * Pausing stops someone's running tasks and holds their new messages, so it
 * asks first — in plain words, saying it can be undone. It is a `Dialog`, not
 * an `AlertDialog`: that primitive is not installed and nothing else needs it.
 *
 * The request itself belongs to the caller (`UsageTab`): it owns the busy and
 * error state, so an error survives the dialog closing and a slow request
 * cannot be dismissed out from under itself. What lives HERE is only the
 * reason being typed, which resets on its own because Radix unmounts the
 * content whenever the dialog closes.
 */
import { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Form, FormActions, Notice, TextField } from '@project-ax/ui';

/** The server keeps at most this much of a reason. */
const NOTE_MAX_CHARS = 200;

export interface PauseAgentsDialogProps {
  open: boolean;
  /** Who is being paused. Stays set while the dialog animates closed. */
  personLabel: string;
  busy: boolean;
  /** A sentence to show inside the dialog, or `null`. */
  error: string | null;
  onConfirm: (note: string) => void;
  onCancel: () => void;
}

function PauseForm({
  personLabel,
  busy,
  error,
  onConfirm,
  onCancel,
}: Omit<PauseAgentsDialogProps, 'open'>) {
  const [note, setNote] = useState('');

  const submit = () => {
    if (!busy) onConfirm(note);
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{`Pause agents for ${personLabel}?`}</DialogTitle>
        <DialogDescription>
          We'll stop anything they have running and hold their new messages
          until you resume them. You can undo this at any time.
        </DialogDescription>
      </DialogHeader>
      <Form onSubmit={submit}>
        <TextField
          id="usage-pause-note"
          label="Reason (only admins see this)"
          value={note}
          maxLength={NOTE_MAX_CHARS}
          onChange={setNote}
          description="Optional. A few words so the next admin knows why."
        />
        {error !== null && (
          <Notice tone="danger">{error}</Notice>
        )}
        <DialogFooter>
          {/* Cancel waits while the pause is in flight, as Escape and the overlay do. */}
          <FormActions
            submitLabel="Pause agents"
            busy={busy}
            onCancel={() => {
              if (!busy) onCancel();
            }}
          />
        </DialogFooter>
      </Form>
    </>
  );
}

export function PauseAgentsDialog({ open, ...form }: PauseAgentsDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Escape and outside-click both land here. While a pause is in flight
        // they do nothing, so the answer (or the error) cannot be missed.
        if (!next && !form.busy) form.onCancel();
      }}
    >
      <DialogContent>
        <PauseForm {...form} />
      </DialogContent>
    </Dialog>
  );
}
