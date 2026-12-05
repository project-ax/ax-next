import type { ReactNode } from 'react';
import { FieldsetFrame } from '../internal/FieldsetFrame.js';

export interface FieldsetProps {
  /** Names the group. Always required: `hideLegend` keeps it for screen readers only. */
  legend: string;
  hideLegend?: boolean;
  /** Below the controls; describes the group. */
  description?: string | undefined;
  /** The group's error: below the description, `role="alert"`, and it describes the group. */
  error?: string | undefined;
  /** Disables every control inside (the native fieldset's `disabled`). */
  disabled?: boolean;
  children: ReactNode;
}

/** A named group of controls: a fieldset with its legend, then the controls, then the description and the error. */
export function Fieldset({ legend, hideLegend, description, error, disabled, children }: FieldsetProps) {
  return (
    <FieldsetFrame legend={legend} hideLegend={hideLegend} description={description} error={error} disabled={disabled}>
      {children}
    </FieldsetFrame>
  );
}
