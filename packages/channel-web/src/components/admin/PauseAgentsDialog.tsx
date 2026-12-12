/**
 * The "Pause agents for <name>?" confirmation on the Usage tab.
 *
 * Pausing stops someone's running tasks and holds their new messages, so it
 * asks first — in plain words, saying it can be undone.
 *
 * The dialog owns the request: while the pause is in flight, Cancel, Escape and
 * the overlay wait, so a slow request cannot be dismissed out from under
 * itself, and a failure is said inside the dialog, which stays open. It mounts
 * on every opening, so the reason starts empty each time.
 */
import { useState } from 'react';
import { FormDialog, TextField } from '@project-ax/ui';
import { failureMessage } from '@/lib/usage-copy';

/** The server keeps at most this much of a reason. */
const NOTE_MAX_CHARS = 200;

export interface PauseAgentsDialogProps {
  open: boolean;
  /** Who is being paused. */
  personLabel: string;
  /** Resolves once they are paused; throws when the pause failed. */
  onConfirm: (note: string) => Promise<void>;
  /** Closes it: Cancel, Escape, the overlay, or a pause that landed. */
  onCancel: () => void;
}

export function PauseAgentsDialog(props: PauseAgentsDialogProps) {
  if (!props.open) return null;
  return <PauseForm {...props} />;
}

function PauseForm({ personLabel, onConfirm, onCancel }: PauseAgentsDialogProps) {
  const [note, setNote] = useState('');

  return (
    <FormDialog
      open
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
      size="sm"
      title={`Pause agents for ${personLabel}?`}
      description="We'll stop anything they have running and hold their new messages until you resume them. You can undo this at any time."
      submitLabel="Pause agents"
      intent="danger"
      onSubmit={() => onConfirm(note)}
      errorMessage={(err) =>
        failureMessage(`We couldn't pause ${personLabel}'s agents.`, err, { settled: 'Nothing was changed.' })
      }
    >
      <TextField
        id="usage-pause-note"
        label="Reason (only admins see this)"
        value={note}
        maxLength={NOTE_MAX_CHARS}
        onChange={setNote}
        description="Optional. A few words so the next admin knows why."
      />
    </FormDialog>
  );
}
