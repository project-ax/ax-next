import { Inline } from '../layout/Inline.js';
import { Button } from './Button.js';

export interface FormActionsProps {
  submitLabel: string;
  /** The submit button shows a spinner and swallows clicks, keeping its label and its focus. */
  busy?: boolean | undefined;
  /** Disables the submit button only; Cancel always works. */
  disabled?: boolean | undefined;
  /** Adds a quiet "Cancel" before the submit button. */
  onCancel?: (() => void) | undefined;
  /** The form's id, when the actions sit outside it (a dialog footer). */
  form?: string | undefined;
}

/** A form's footer when it is exactly a submit plus an optional Cancel: right-aligned, Cancel first. */
export function FormActions({ submitLabel, busy, disabled, onCancel, form }: FormActionsProps) {
  return (
    <Inline justify="end">
      {onCancel ? (
        <Button intent="quiet" onClick={() => onCancel()}>
          Cancel
        </Button>
      ) : null}
      <Button intent="primary" type="submit" busy={busy ?? false} disabled={disabled ?? false} {...(form ? { form } : {})}>
        {submitLabel}
      </Button>
    </Inline>
  );
}
