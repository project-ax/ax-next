/**
 * The one-time link code, shown once. The person hands it to their apps
 * platform (or to the agent building the app); the platform trades it for a
 * link to this agent. There is no app id to type anywhere: the platform says
 * which app it is when it claims the code.
 *
 * The code lives in the parent's state only while this dialog is open, and is
 * dropped the moment it closes. The dialog has no exit animation and mounts
 * per opening, so the code leaves the page with the press that closes it, and
 * each new code starts with a fresh Copy. It is never logged.
 */
import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type { LinkCodeResponse } from '@ax/apps-bridge-contract';
import { FormDialog, formatTimestamp, TextField } from '@project-ax/ui';

/** "3:45 PM", in the person's own locale; a value that isn't a time shows as it came. */
function shortTime(iso: string): string {
  return formatTimestamp(iso, { format: 'clock' }) ?? iso;
}

interface AppLinkCodeDialogProps {
  /** The code to show; `null` keeps the dialog closed. */
  minted: LinkCodeResponse | null;
  /** Closed, by Done or otherwise: the parent drops the code and reads the list again. */
  onDone: () => void;
}

export function AppLinkCodeDialog({ minted, onDone }: AppLinkCodeDialogProps) {
  if (minted === null) return null;
  return <OpenAppLinkCodeDialog minted={minted} onDone={onDone} />;
}

function OpenAppLinkCodeDialog({ minted, onDone }: { minted: LinkCodeResponse; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  async function copy() {
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(minted.code);
      setCopied(true);
    } catch {
      // No clipboard here (an insecure origin, a refused permission): the code is still selectable.
      setCopyFailed(true);
    }
  }

  return (
    <FormDialog
      open
      onOpenChange={(open) => {
        if (!open) onDone();
      }}
      size="md"
      closeLabel="Done"
      title="Link an app"
      description={`Give this code to your apps platform, or to the agent building the app. It works once, until ${shortTime(minted.expiresAt)}.`}
    >
      <TextField
        label="Link code"
        readOnly
        code
        value={minted.code}
        onFocus={(e) => e.currentTarget.select()}
        action={{ label: copied ? 'Copied' : 'Copy', icon: copied ? Check : Copy, onClick: () => void copy() }}
        // The browser wouldn't copy: not the code's fault, so it isn't marked invalid.
        error={copyFailed ? "We couldn't copy it. Select the code and copy it yourself." : undefined}
        invalid={false}
      />
    </FormDialog>
  );
}
