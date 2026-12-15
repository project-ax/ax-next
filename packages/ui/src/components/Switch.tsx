import { checkableProps, SWITCH } from '../internal/checkable.js';
import { FieldFrame } from '../internal/FieldFrame.js';
import type { CheckboxProps } from './Checkbox.js';

export interface SwitchProps extends CheckboxProps {
  /** The description describes the switch (aria-describedby) but is not drawn, and a screen reader in browse mode
   *  doesn't meet it as a stray line: for a row that already shows a short hint (TASK-768). */
  hideDescription?: boolean | undefined;
}

/**
 * An on/off setting: a native checkbox with role="switch", drawn as a track and thumb. Space toggles it, and so does
 * Enter (as Radix's switch, a button, did), without submitting the form.
 */
export function Switch({
  label,
  hideLabel,
  description,
  hideDescription,
  error,
  invalid,
  id,
  'aria-describedby': describedBy,
  checked,
  onChange,
  busy,
  ref,
  ...native
}: SwitchProps) {
  return (
    <FieldFrame
      layout="inline"
      label={label}
      hideLabel={hideLabel}
      description={description}
      hideDescription={hideDescription}
      error={error}
      invalid={invalid}
      id={id}
      aria-describedby={describedBy}
    >
      {(a11y) => (
        <input
          {...native}
          {...a11y}
          {...checkableProps({ checked, onChange, busy, toggleOnEnter: true })}
          ref={ref}
          type="checkbox"
          role="switch"
          className={SWITCH}
        />
      )}
    </FieldFrame>
  );
}
