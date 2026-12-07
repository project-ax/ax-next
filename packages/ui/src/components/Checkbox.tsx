import type { Ref } from 'react';
import { CHECKBOX, checkableProps } from '../internal/checkable.js';
import { FieldFrame } from '../internal/FieldFrame.js';
import type { FieldBaseProps } from '../internal/FieldFrame.js';

export interface CheckboxProps extends FieldBaseProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** A change is on its way: stays focusable, aria-disabled, ignores input. */
  busy?: boolean;
  name?: string;
  ref?: Ref<HTMLInputElement>;
}

/** A native checkbox with its label beside it, and its description and error below the label. Enter does nothing. */
export function Checkbox({
  label,
  hideLabel,
  description,
  error,
  invalid,
  id,
  'aria-describedby': describedBy,
  checked,
  onChange,
  busy,
  ref,
  ...native
}: CheckboxProps) {
  return (
    <FieldFrame
      layout="inline"
      label={label}
      hideLabel={hideLabel}
      description={description}
      error={error}
      invalid={invalid}
      id={id}
      aria-describedby={describedBy}
    >
      {(a11y) => (
        <input
          {...native}
          {...a11y}
          {...checkableProps({ checked, onChange, busy, toggleOnEnter: false })}
          ref={ref}
          type="checkbox"
          className={CHECKBOX}
        />
      )}
    </FieldFrame>
  );
}
