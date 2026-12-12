/**
 * The share link, for copying by hand, when the browser wouldn't let us put
 * it on the clipboard. Owner-only: the person holding it already owns the link.
 * The dialog's first focus lands on the field, and focusing it selects the
 * whole link, so one copy keystroke takes it.
 */
import { FormDialog, TextField } from '@project-ax/ui';

export function ShareLinkDialog({ url, onClose }: { url: string | null; onClose(): void }) {
  return (
    <FormDialog
      open={url !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="md"
      closeLabel="Done"
      title="Here’s the link"
      description="Your browser wouldn’t let us copy it — here’s the link to copy yourself."
    >
      <TextField label="Link" readOnly value={url ?? ''} onFocus={(e) => e.currentTarget.select()} />
    </FormDialog>
  );
}
