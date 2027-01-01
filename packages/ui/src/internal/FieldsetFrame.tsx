import { useId } from 'react';
import type { ReactNode } from 'react';
import { Text } from '../components/Text.js';
import { ColumnGapContext } from './column-gap.js';
import { ERROR, LABEL, TEXT, useBlankTextGuard } from './FieldFrame.js';

export interface FieldsetFrameProps {
  legend: string;
  hideLegend: boolean | undefined;
  description: string | undefined;
  error: string | undefined;
  /** RadioGroup only: `aria-invalid` is defined for a radiogroup, not for a plain group. */
  invalid?: boolean | undefined;
  'aria-describedby'?: string | undefined;
  role?: 'radiogroup';
  required?: boolean | undefined;
  disabled: boolean | undefined;
  children: ReactNode;
}

// Reset the native fieldset: no border, padding or margin, and no min-content floor (a fieldset's default min-width
// is min-content, so a long word in it would widen the page).
export const FIELDSET = 'ax-m-none ax-min-w-none ax-border-0 ax-p-none';
// A rendered legend shrink-wraps to its text; at full width its long words wrap instead of overflowing.
const LEGEND = `ax-w-full ax-p-none ax-mb-sm ${LABEL}`;
const BODY = 'ax-flex ax-min-w-none ax-flex-col ax-gap-sm';

const BLANK_LEGEND =
  'Fieldset: its legend is blank. Every group needs a legend that names it; use hideLegend (hideLabel on a RadioGroup) to keep it for screen readers only.';

/**
 * Internal, the group's FieldFrame: a fieldset named by its legend (aria-labelledby, for a role="radiogroup" too), then
 * the controls, then the description, then the error, all inside the fieldset. The description and the error describe
 * the group (aria-describedby: description, error, then the caller's ids). `disabled` is the native fieldset's: it
 * disables every control inside.
 */
export function FieldsetFrame({
  legend,
  hideLegend,
  description,
  error,
  invalid,
  'aria-describedby': describedBy,
  role,
  required,
  disabled,
  children,
}: FieldsetFrameProps) {
  useBlankTextGuard(legend, BLANK_LEGEND);
  const id = useId();
  const legendId = `${id}-legend`;
  const descriptionId = `${id}-description`;
  const errorId = `${id}-error`;
  const ids = [description ? descriptionId : undefined, error ? errorId : undefined, describedBy].filter(Boolean).join(' ');
  return (
    <fieldset
      role={role}
      aria-labelledby={legendId}
      aria-describedby={ids || undefined}
      aria-invalid={role && (invalid ?? Boolean(error)) ? true : undefined}
      aria-required={role && required ? true : undefined}
      disabled={disabled}
      className={FIELDSET}
    >
      <legend id={legendId} className={hideLegend ? 'ax-sr-only' : LEGEND}>
        <bdi className={TEXT}>{legend}</bdi>
      </legend>
      <div className={BODY}>
        <ColumnGapContext.Provider value="sm">{children}</ColumnGapContext.Provider>
        {description ? (
          <Text role="caption" id={descriptionId}>
            <bdi className={TEXT}>{description}</bdi>
          </Text>
        ) : null}
        {error ? (
          <p id={errorId} role="alert" className={ERROR}>
            <bdi className={TEXT}>{error}</bdi>
          </p>
        ) : null}
      </div>
    </fieldset>
  );
}
