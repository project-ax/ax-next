import { ButtonBase } from '../internal/ButtonBase.js';
import { Inline } from '../layout/Inline.js';
import { Button } from './Button.js';

export interface FormActionsProps {
  submitLabel: string;
  /** `primary` (default), or `danger` for a destructive submit (Pause agents). Cancel stays quiet either way. */
  intent?: 'primary' | 'danger' | undefined;
  /**
   * The submit button shows a spinner and swallows clicks, keeping its label and its focus. Cancel is disabled
   * meanwhile, so a request in flight isn't dismissed out from under itself (as ConfirmAction's Cancel).
   */
  busy?: boolean | undefined;
  /** Disables the submit button only. */
  disabled?: boolean | undefined;
  /** Adds a quiet "Cancel" before the submit button. */
  onCancel?: (() => void) | undefined;
  /**
   * What that quiet button says, when "Cancel" would promise an undo it can't give (a step after something was already
   * saved: "Skip for now"). Default "Cancel". Drawn as its text, which is its name.
   */
  cancelLabel?: string | undefined;
  /** The form's id, when the actions sit outside it (a dialog footer). */
  form?: string | undefined;
}

/** A form's footer when it is exactly a submit plus an optional Cancel: right-aligned, Cancel first. */
export function FormActions({
  submitLabel,
  intent = 'primary',
  busy,
  disabled,
  onCancel,
  cancelLabel = 'Cancel',
  form,
}: FormActionsProps) {
  return (
    <Inline justify="end">
      {onCancel ? (
        <Button intent="quiet" disabled={busy ?? false} onClick={() => onCancel()}>
          {cancelLabel}
        </Button>
      ) : null}
      {/* ButtonBase, not Button: the public Button's danger tone is for quiet and
          secondary buttons; a danger submit is the solid look ConfirmAction's
          confirm uses. */}
      <ButtonBase
        intent="primary"
        size="md"
        {...(intent === 'danger' ? { tone: 'danger' as const } : {})}
        type="submit"
        busy={busy ?? false}
        disabled={disabled ?? false}
        {...(form ? { form } : {})}
      >
        {submitLabel}
      </ButtonBase>
    </Inline>
  );
}
