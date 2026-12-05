import type { ChangeEvent, KeyboardEvent } from 'react';

const RING =
  'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring';

// A native checkbox or radio, 16px, in the action color (theme.css's color-scheme draws it for dark mode). Busy keeps
// it focusable and says so with the cursor; disabled dims it.
const NATIVE =
  `ax-m-none ax-h-lg ax-w-lg ax-shrink-0 ax-cursor-pointer ax-accent-action ${RING} ` +
  'disabled:ax-cursor-not-allowed disabled:ax-opacity-50 aria-disabled:ax-cursor-wait';
export const CHECKBOX = NATIVE;
export const RADIO = NATIVE;

// A native checkbox drawn as a switch: the input is the 36x24 track, its ::before the 16px thumb, 4px in from the
// start (inline-start, so it mirrors right to left), 16px in when checked. Off: a 3:1 grey track; on: the action
// color. The thumb is the raised surface.
export const SWITCH =
  `ax-relative ax-m-none ax-box-border ax-h-xl ax-w-control-sm ax-shrink-0 ax-cursor-pointer ax-appearance-none ax-rounded-full ` +
  `ax-border-0 ax-bg-fg-subtle ax-transition-colors ax-duration-fast checked:ax-bg-action ${RING} ` +
  'before:ax-content-empty before:ax-absolute before:ax-start-xs before:ax-top-xs before:ax-h-lg before:ax-w-lg ' +
  'before:ax-rounded-full before:ax-bg-surface-raised before:ax-transition-all before:ax-duration-fast checked:before:ax-start-lg ' +
  'motion-reduce:ax-transition-none motion-reduce:before:ax-transition-none ' +
  'disabled:ax-cursor-not-allowed disabled:ax-opacity-50 aria-disabled:ax-cursor-wait';

interface CheckableOptions {
  checked: boolean;
  onChange: (checked: boolean) => void;
  busy: boolean | undefined;
  /** A switch toggles on Enter, as Radix's (a button) did; a checkbox doesn't. */
  toggleOnEnter: boolean;
}

/**
 * The input props a Checkbox or Switch shares. Enter never reaches the form (no implicit submission): parity with
 * Radix, whose checkbox prevented it and whose switch was a button. Busy: aria-disabled, still focusable, and every
 * change is dropped, so React puts the controlled `checked` back.
 */
export function checkableProps({ checked, onChange, busy, toggleOnEnter }: CheckableOptions) {
  return {
    'aria-disabled': busy ? (true as const) : undefined,
    checked,
    // Disabled too: a browser sends a disabled input no click, but jsdom (and a scripted click) still toggles it.
    onChange: (e: ChangeEvent<HTMLInputElement>) => {
      if (!busy && !e.target.disabled) onChange(e.target.checked);
    },
    onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      // A disabled input gets no key events, so only busy needs checking.
      if (toggleOnEnter && !busy) onChange(!checked);
    },
  };
}

/** A radio: Enter never submits the form (parity with Radix's radio). */
export function preventEnter(e: KeyboardEvent<HTMLInputElement>): void {
  if (e.key === 'Enter') e.preventDefault();
}
