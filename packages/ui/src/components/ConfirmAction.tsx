import { useRef, type ReactNode } from 'react';
import { ButtonBase } from '../internal/ButtonBase.js';
import {
  DialogShell,
  useDialogParts,
  useDialogRequest,
  type DialogFailure,
  type DialogParts,
  type DialogTrigger,
} from '../internal/DialogShell.js';

export type { DialogFailure };

export type ConfirmActionTone = 'danger' | 'neutral';

interface ConfirmActionBase {
  // "Remove example.com?"
  title: string;
  description?: string;
  // The verb: "Remove site", "Revoke".
  confirmLabel: string;
  onConfirm: () => Promise<void> | void;
  /**
   * Maps a failure to the copy shown in the dialog: a string is a danger Notice (role alert), `{ message, tone: 'info' }`
   * a quiet one (role status; an ended session). The default never shows the thrown message, nor does a mapper that throws.
   */
  errorMessage?: (err: unknown) => DialogFailure;
  // The confirm button: danger (default), or primary for a non-destructive confirm such as "Pause agents".
  tone?: ConfirmActionTone;
  /** The body, between the description and the buttons (a list of what changes, a hint and another way out). Disabled while the confirm is pending. */
  children?: ReactNode;
}

export type ConfirmActionTrigger = DialogTrigger;

// Exactly one of: a built-in trigger button, or controlled open state (opened from a menu item or row action).
export type ConfirmActionProps = ConfirmActionBase &
  (
    | { trigger: ConfirmActionTrigger; open?: never; onOpenChange?: never }
    | { open: boolean; onOpenChange: (open: boolean) => void; trigger?: never }
  );

// Internal: the dialog for a given state. ConfirmAction owns the state; stories render this directly to pin the busy and error states.
export interface ConfirmActionViewProps {
  title: string;
  description?: string | undefined;
  confirmLabel: string;
  tone: ConfirmActionTone;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger?: ConfirmActionTrigger | undefined;
  busy: boolean;
  error: DialogFailure | null;
  onConfirm: () => void;
  children?: ReactNode;
  /** ConfirmAction passes its request's; a story's view makes its own. */
  parts?: DialogParts | undefined;
}

export function ConfirmActionView({
  title,
  description,
  confirmLabel,
  tone,
  open,
  onOpenChange,
  trigger,
  busy,
  error,
  onConfirm,
  children,
  parts,
}: ConfirmActionViewProps) {
  const own = useDialogParts();
  // Focus starts on Cancel, even when the body has a control: the safe choice is the default one.
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <DialogShell
      title={title}
      description={description}
      size="narrow"
      open={open}
      onOpenChange={onOpenChange}
      trigger={trigger}
      pending={busy}
      failure={error}
      parts={parts ?? own}
      initialFocus={cancel}
      footer={
        <div className="ax-flex ax-flex-wrap ax-items-center ax-justify-end ax-gap-sm">
          <ButtonBase ref={cancel} intent="quiet" size="md" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </ButtonBase>
          <ButtonBase
            intent="primary"
            size="md"
            {...(tone === 'danger' ? { tone: 'danger' as const } : {})}
            busy={busy}
            onClick={onConfirm}
          >
            {confirmLabel}
          </ButtonBase>
        </div>
      }
    >
      {children}
    </DialogShell>
  );
}

export function ConfirmAction(props: ConfirmActionProps) {
  const { title, description, confirmLabel, onConfirm, errorMessage, tone = 'danger', children } = props;
  const request = useDialogRequest({
    controlled: props.trigger ? undefined : { open: props.open, onOpenChange: props.onOpenChange },
    errorMessage,
  });
  return (
    <ConfirmActionView
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      tone={tone}
      open={request.open}
      onOpenChange={request.onOpenChange}
      trigger={props.trigger}
      busy={request.pending}
      error={request.failure}
      onConfirm={() => request.run(onConfirm)}
      parts={request.parts}
    >
      {children}
    </ConfirmActionView>
  );
}
