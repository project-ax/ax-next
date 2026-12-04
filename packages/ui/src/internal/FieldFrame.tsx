import { useEffect, useId, useRef } from 'react';
import type { ReactNode } from 'react';
import { Text } from '../components/Text.js';

/** The props every field shares: its label, description and error, and how they reach the control. */
export interface FieldBaseProps {
  /** Names the control. Always required: `hideLabel` keeps it for screen readers only. */
  label: string;
  hideLabel?: boolean | undefined;
  /** A hint below the control. It describes the control. */
  description?: string | undefined;
  /** The control's own error message: below the description, `role="alert"`, and the control is `aria-invalid`. */
  error?: string | undefined;
  /** Invalid with no message of its own: the message lives elsewhere (a form-level error the caller points at with `aria-describedby`). */
  invalid?: boolean | undefined;
  /** Becomes the control's id. Defaults to a generated one. */
  id?: string | undefined;
  /** More ids that describe the control. They come after the description and the error. */
  'aria-describedby'?: string | undefined;
}

/** What the frame hands its control. */
export interface FieldA11y {
  id: string;
  'aria-invalid': true | undefined;
  'aria-describedby': string | undefined;
}

// FieldBaseProps, with `| undefined` on every optional prop: a field passes its own props straight through.
export type FieldFrameProps = { [K in keyof FieldBaseProps]: FieldBaseProps[K] | undefined } & {
  label: string;
  children: (a11y: FieldA11y) => ReactNode;
};

// The look every text-like control shares (TextField's box, TextArea): an invalid control's border, a code control's font.
export const controlBorder = (invalid: boolean): string => (invalid ? 'ax-border-status-danger' : 'ax-border-line-input');
export const controlFont = (code: boolean | undefined): string => (code ? 'ax-font-mono' : 'ax-font-sans');

const ROOT = 'ax-flex ax-min-w-none ax-flex-col ax-gap-xs';
const LABEL = 'ax-text-subheading ax-text-fg ax-font-sans';
// Every package-rendered string: isolated (bdi) and allowed to wrap. Labels carry untrusted text (agent names, step text).
const TEXT = 'ax-block ax-min-w-none ax-break-words';
// The error line: caption size, danger tone.
const ERROR = 'ax-m-none ax-text-caption ax-text-status-danger ax-font-sans';

const BLANK_LABEL =
  'Field: its label is blank. Every field needs a label that names it; use hideLabel to keep it for screen readers only.';

// Dev-only, once per mount, SSR-safe (effects never run on the server): useNestingGuard's pattern. The ref keeps
// StrictMode's double-invoked effect, and later renders, to one report.
function useBlankLabelGuard(label: string): void {
  const blank = label.trim() === '';
  const reported = useRef(false);
  useEffect(() => {
    if (!blank || reported.current || process.env.NODE_ENV === 'production') return;
    reported.current = true;
    console.error(BLANK_LABEL);
  }, [blank]);
}

/**
 * Internal: the label, then the control, then the description, then the error. The frame owns the label's `for`, the
 * control's id, `aria-invalid` and `aria-describedby` (description, error, then the caller's ids). The control renders
 * outside the `<label>`, so a button inside the control's box (a TextField action) never activates the control.
 */
export function FieldFrame({
  label,
  hideLabel,
  description,
  error,
  invalid,
  id,
  'aria-describedby': describedBy,
  children,
}: FieldFrameProps) {
  useBlankLabelGuard(label);
  const auto = useId();
  const controlId = id ?? auto;
  // From useId, not the caller's id: a caller's id plus a suffix could collide with one of its own.
  const descriptionId = `${auto}-description`;
  const errorId = `${auto}-error`;
  const ids = [description ? descriptionId : undefined, error ? errorId : undefined, describedBy]
    .filter(Boolean)
    .join(' ');
  const a11y: FieldA11y = {
    id: controlId,
    'aria-invalid': error || invalid ? true : undefined,
    'aria-describedby': ids || undefined,
  };
  return (
    <div className={ROOT}>
      <label htmlFor={controlId} className={hideLabel ? 'ax-sr-only' : LABEL}>
        <bdi className={TEXT}>{label}</bdi>
      </label>
      {children(a11y)}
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
  );
}
