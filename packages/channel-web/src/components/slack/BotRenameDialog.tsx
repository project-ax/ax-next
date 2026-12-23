/**
 * "Rename the bot": the one dialog for a Slack bot's name. Admin › Slack opens it for the workspace's bot and an agent's
 * Slack card for that agent's own. Each passes its own request, and its own words for a refusal.
 *
 * It mounts on every opening: the current name, no old error. A refusal says why and leaves it open; a rename that lands
 * or a refusal that says the page is out of date closes it.
 */
import { useState } from 'react';
import { FormDialog, TextField } from '@project-ax/ui';

export interface BotRenameDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The name the page shows now. */
  current: string;
  description: string;
  /** Sends the new name; resolves to the name the server kept, and rejects with the surface's own error. */
  rename: (name: string) => Promise<{ botName: string }>;
  /** The words for a refusal, and whether they belong under the field. Never the error's own text. */
  errorCopy: (err: unknown) => { field: string | null; message: string };
  /** A refusal meaning the page is out of date: `onStale`, then the dialog closes. */
  isStale: (err: unknown) => boolean;
  /** The rename landed. The dialog closes next. */
  onRenamed: (botName: string) => void;
  /** The page is out of date: read it again. The dialog closes next. */
  onStale: () => void;
}

export function BotRenameDialog(props: BotRenameDialogProps) {
  if (!props.open) return null;
  return <RenameForm {...props} />;
}

function RenameForm({ onOpenChange, current, description, rename, errorCopy, isStale, onRenamed, onStale }: BotRenameDialogProps) {
  const [name, setName] = useState(current);
  const [nameError, setNameError] = useState<string | null>(null);

  async function submit() {
    setNameError(null);
    let kept: string;
    try {
      kept = (await rename(name)).botName;
    } catch (err) {
      if (isStale(err)) {
        onStale();
        return;
      }
      const copy = errorCopy(err);
      if (copy.field === 'botName') {
        setNameError(copy.message);
        return 'keep-open' as const;
      }
      throw err;
    }
    onRenamed(kept);
  }

  return (
    <FormDialog
      open
      onOpenChange={onOpenChange}
      size="sm"
      title="Rename the bot"
      description={description}
      submitLabel="Rename"
      onSubmit={submit}
      errorMessage={(err) => errorCopy(err).message}
    >
      <TextField
        label="Bot name"
        description="The name people see in Slack."
        value={name}
        onChange={setName}
        error={nameError ?? undefined}
      />
    </FormDialog>
  );
}
