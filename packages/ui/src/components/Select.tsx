import { ChevronDown } from 'lucide-react';
import type { Ref } from 'react';
import { cx } from '../internal/cx.js';
import { controlBorder, FieldFrame } from '../internal/FieldFrame.js';
import type { FieldBaseProps } from '../internal/FieldFrame.js';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends FieldBaseProps {
  value: string;
  onChange: (value: string) => void;
  options: readonly SelectOption[];
  /** The text of the empty choice while `value` is `''`. */
  placeholder?: string;
  name?: string;
  required?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  ref?: Ref<HTMLSelectElement>;
}

// TextField's box, drawn on the select itself, with room at the end for the chevron. Native appearance off, so the
// chevron is ours and looks the same in every browser; the native picker (and a phone's wheel) still opens.
const SELECT =
  'ax-box-border ax-m-none ax-block ax-w-full ax-min-w-none ax-appearance-none ax-rounded-sm ax-border ax-border-solid ' +
  'ax-bg-surface-raised ax-pl-md ax-pr-section ax-min-h-touch md:ax-min-h-control-md ax-text-body ax-text-fg ax-font-sans ' +
  'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring ' +
  'disabled:ax-cursor-not-allowed disabled:ax-opacity-50';
// A positioned child of a flex row sits where align-items puts it: centred, with no offsets of its own.
const WRAP = 'ax-relative ax-flex ax-min-w-none ax-items-center';
const CHEVRON = 'ax-pointer-events-none ax-absolute ax-right-sm ax-h-lg ax-w-lg ax-shrink-0 ax-text-fg-muted';

/**
 * A native select with its label, description and error. Whenever `value` matches no option (a model that is no
 * longer offered, an empty value), one disabled option carrying that value comes first, so the select shows what the
 * state holds and never silently the first option (#401). Its text is `placeholder` for `''`, otherwise the value.
 */
export function Select({
  label,
  hideLabel,
  description,
  error,
  invalid,
  id,
  'aria-describedby': describedBy,
  value,
  onChange,
  options,
  placeholder,
  ref,
  ...native
}: SelectProps) {
  const known = options.some((o) => o.value === value);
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
        <div className={WRAP}>
          <select
            {...native}
            {...a11y}
            ref={ref}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className={cx(SELECT, controlBorder(Boolean(a11y['aria-invalid'])))}
          >
            {/* First, disabled and empty-valued for '': also the browser's placeholder option, so `required` checks it. */}
            {known ? null : (
              <option value={value} disabled>
                {value === '' ? (placeholder ?? '') : value}
              </option>
            )}
            {options.map((o) => (
              <option key={o.value} value={o.value} disabled={o.disabled}>
                {o.label}
              </option>
            ))}
          </select>
          <ChevronDown aria-hidden="true" className={CHEVRON} />
        </div>
      )}
    </FieldFrame>
  );
}
