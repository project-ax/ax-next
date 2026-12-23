import type { ReactNode, RefObject } from 'react';
import {
  DialogShell,
  useDialogParts,
  useDialogRequest,
  type DialogFailure,
  type DialogParts,
  type DialogSize,
  type DialogTrigger,
} from '../internal/DialogShell.js';
import { Inline } from '../layout/Inline.js';
import { Button } from './Button.js';
import { FormActions } from './FormActions.js';

/** narrow 360 (one short field), form 480 (the default: several fields, a picker, a token), content 680 (reading-heavy). */
export type FormDialogSize = 'sm' | 'md' | 'lg';
export type FormDialogTrigger = DialogTrigger;

interface FormDialogBase {
  title: string;
  description?: string;
  size: FormDialogSize;
  children: ReactNode;
  /** After close, once focus has gone back to the opener (or stayed where something else put it). */
  onClosed?: () => void;
}

interface FormDialogSubmitMode {
  submitLabel: string;
  /**
   * Resolve: close. Throw: show errorMessage(err), stay open. 'keep-open': stay open, no Notice. From an async function,
   * return `'keep-open' as const`: against this union TypeScript widens a bare literal an async function returns to string.
   */
  onSubmit: () => Promise<void | 'keep-open'> | void | 'keep-open';
  intent?: 'primary' | 'danger';
  submitDisabled?: boolean;
  /**
   * Maps a failure to the copy shown above the footer: a string is a danger Notice (role alert), `{ message, tone: 'info' }`
   * a quiet one (role status). The default ("That didn't work. Try again.") never shows the thrown message.
   */
  errorMessage?: (err: unknown) => DialogFailure;
  /** After a failure with no invalid field. Default: back where the person submitted from. */
  failureFocus?: RefObject<HTMLElement | null>;
  closeLabel?: never;
}

interface FormDialogViewMode {
  /** View-only: one button, with this label, closes it. No form, no request. */
  closeLabel: string;
  submitLabel?: never;
  onSubmit?: never;
  intent?: never;
  submitDisabled?: never;
  errorMessage?: never;
  failureFocus?: never;
}

type FormDialogOpening =
  | { trigger: FormDialogTrigger; open?: never; onOpenChange?: never }
  | { open: boolean; onOpenChange: (open: boolean) => void; trigger?: never };

export type FormDialogProps = FormDialogBase & (FormDialogSubmitMode | FormDialogViewMode) & FormDialogOpening;

const WIDTH: Record<FormDialogSize, DialogSize> = { sm: 'narrow', md: 'form', lg: 'content' };

// Internal: the dialog for a given state. FormDialog owns the state; stories render this directly to pin busy and failed.
export interface FormDialogViewProps {
  title: string;
  description?: string | undefined;
  size: FormDialogSize;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger?: FormDialogTrigger | undefined;
  /** Submit mode, or `{ closeLabel }` for view-only. */
  mode:
    | { submitLabel: string; intent: 'primary' | 'danger'; submitDisabled: boolean; onSubmit: () => void }
    | { closeLabel: string };
  busy: boolean;
  error: DialogFailure | null;
  onClosed?: (() => void) | undefined;
  /** FormDialog passes its request's; a story's view makes its own. */
  parts?: DialogParts | undefined;
  children: ReactNode;
}

export function FormDialogView({
  title,
  description,
  size,
  open,
  onOpenChange,
  trigger,
  mode,
  busy,
  error,
  onClosed,
  parts,
  children,
}: FormDialogViewProps) {
  const own = useDialogParts();
  const submit = 'submitLabel' in mode ? mode : null;
  return (
    <DialogShell
      title={title}
      description={description}
      size={WIDTH[size]}
      open={open}
      onOpenChange={onOpenChange}
      trigger={trigger}
      pending={busy}
      failure={error}
      parts={parts ?? own}
      initialFocus="body"
      onClosed={onClosed}
      // A disabled submit stops the browser's Enter; this stops a submit that gets past it.
      onSubmit={submit ? () => (submit.submitDisabled ? undefined : submit.onSubmit()) : undefined}
      footer={
        submit ? (
          <FormActions
            submitLabel={submit.submitLabel}
            intent={submit.intent}
            busy={busy}
            disabled={submit.submitDisabled}
            onCancel={() => onOpenChange(false)}
          />
        ) : (
          <Inline justify="end">
            <Button intent="secondary" onClick={() => onOpenChange(false)}>
              {'closeLabel' in mode ? mode.closeLabel : null}
            </Button>
          </Inline>
        )
      }
    >
      {children}
    </DialogShell>
  );
}

/**
 * A dialog that is a small form (create, rename, a picker) or a view with one close button. The dialog owns the
 * request: `onSubmit` resolves to close, throws to show `errorMessage(err)` above the footer, or returns 'keep-open' to
 * stay open quietly because a field already shows the error. While it is pending the body is disabled, and Escape, the
 * overlay and Cancel do nothing. Enter in a single-line field submits. Focus starts on the first control that isn't a link, and on close
 * returns to the opener before `onClosed` runs. Put the fields straight in the body: it is already the form.
 */
export function FormDialog(props: FormDialogProps) {
  const { title, description, size, children, onClosed } = props;
  const request = useDialogRequest({
    controlled: props.trigger ? undefined : { open: props.open, onOpenChange: props.onOpenChange },
    errorMessage: props.errorMessage,
    failureFocus: props.failureFocus,
  });
  const { onSubmit } = props;
  const mode: FormDialogViewProps['mode'] =
    onSubmit !== undefined && props.submitLabel !== undefined
      ? {
          submitLabel: props.submitLabel,
          intent: props.intent ?? 'primary',
          submitDisabled: props.submitDisabled ?? false,
          onSubmit: () => request.run(onSubmit),
        }
      : { closeLabel: props.closeLabel ?? '' };
  return (
    <FormDialogView
      title={title}
      description={description}
      size={size}
      open={request.open}
      onOpenChange={request.onOpenChange}
      trigger={props.trigger}
      mode={mode}
      busy={request.pending}
      error={request.failure}
      onClosed={onClosed}
      parts={request.parts}
    >
      {children}
    </FormDialogView>
  );
}
