import type { ChangeEvent, FocusEventHandler, KeyboardEventHandler, Ref } from 'react';
import { cx } from '../internal/cx.js';
import { controlBorder, controlFont, FieldFrame } from '../internal/FieldFrame.js';
import type { FieldBaseProps } from '../internal/FieldFrame.js';

export interface TextAreaProps extends FieldBaseProps {
  value?: string;
  defaultValue?: string;
  onChange?: (value: string, event: ChangeEvent<HTMLTextAreaElement>) => void;
  /** Visible lines. Defaults to 3. */
  rows?: number;
  /** Monospace, with spellcheck, autocapitalize and autocorrect off. */
  code?: boolean;
  name?: string;
  placeholder?: string;
  maxLength?: number;
  required?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  autoFocus?: boolean;
  spellCheck?: boolean;
  onBlur?: FocusEventHandler<HTMLTextAreaElement>;
  onKeyDown?: KeyboardEventHandler<HTMLTextAreaElement>;
  ref?: Ref<HTMLTextAreaElement>;
}

// TextField's box, drawn on the textarea itself: nothing else sits inside it. Resizes vertically only, so it never
// pushes the page sideways.
const AREA =
  'ax-box-border ax-m-none ax-block ax-w-full ax-min-w-none ax-resize-y ax-rounded-sm ax-border ax-border-solid ' +
  'ax-bg-surface-raised ax-px-md ax-py-sm ax-text-body ax-text-fg placeholder:ax-text-fg-muted ' +
  'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring ' +
  'disabled:ax-cursor-not-allowed disabled:ax-opacity-50';

/** A multi-line text input with its label, description and error. */
export function TextArea({
  label,
  hideLabel,
  description,
  error,
  invalid,
  id,
  'aria-describedby': describedBy,
  onChange,
  rows = 3,
  code,
  spellCheck,
  ref,
  ...native
}: TextAreaProps) {
  return (
    <FieldFrame
      label={label}
      hideLabel={hideLabel}
      description={description}
      error={error}
      invalid={invalid}
      id={id}
      aria-describedby={describedBy}
    >
      {(a11y) => (
        <textarea
          {...native}
          {...a11y}
          ref={ref}
          rows={rows}
          spellCheck={code ? false : spellCheck}
          autoCapitalize={code ? 'off' : undefined}
          autoCorrect={code ? 'off' : undefined}
          onChange={onChange ? (e) => onChange(e.target.value, e) : undefined}
          className={cx(AREA, controlBorder(Boolean(a11y['aria-invalid'])), controlFont(code))}
        />
      )}
    </FieldFrame>
  );
}
