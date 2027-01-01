import type { ChangeEvent, KeyboardEvent } from 'react';
import { FOCUS_RING } from './focus.js';

const RING =
  FOCUS_RING;

// A native checkbox or radio, 16px, in the action color (theme.css's color-scheme draws it for dark mode). Busy keeps
// it focusable and says so with the cursor. A disabled one is dimmed, unless it is picked: the browser draws that one grey
// itself, and dimmed as well it looked like the ones that aren't picked.
const NATIVE =
  `ax-m-none ax-h-lg ax-w-lg ax-shrink-0 ax-cursor-pointer ax-accent-action ${RING} ` +
  'disabled:ax-cursor-not-allowed disabled-unchecked:ax-opacity-50 aria-disabled:ax-cursor-wait';
export const CHECKBOX = NATIVE;
export const RADIO = NATIVE;

// A native checkbox drawn as a switch: the input is the 36x24 track, its ::before the 16px thumb, 4px in from the
// start (inline-start, so it mirrors right to left), 16px in when checked. The thumb's travel is made for this width, so
// the track has one of its own. Off: a 3:1 grey track; on: the action color. The thumb is the raised surface.
// Forced colours repaint both fills as Canvas, so the switch would vanish. The track carries a 2px transparent border
// (the fill paints under it, so the normal look is the same) that the browser draws in CanvasText, and the thumb is a
// 16px fill inside its own 2px transparent border (background clipped to the content box): 2px + 2px = the same 4px
// inset, with the thumb's box at the padding edge off and 12px in on. In that mode the thumb takes CanvasText inside a
// Canvas ring; on, the track fills with Highlight and the thumb with HighlightText.
export const SWITCH =
  `ax-relative ax-m-none ax-box-border ax-h-xl ax-w-switch ax-shrink-0 ax-cursor-pointer ax-appearance-none ax-rounded-full ` +
  `ax-border-2 ax-border-solid ax-border-transparent ax-bg-fg-subtle ax-transition-colors ax-duration-fast checked:ax-bg-action ${RING} ` +
  'before:ax-content-empty before:ax-absolute before:ax-start-none before:ax-top-none before:ax-box-content before:ax-h-lg before:ax-w-lg ' +
  'before:ax-border-2 before:ax-border-solid before:ax-border-transparent before:ax-bg-clip-content ' +
  'before:ax-rounded-full before:ax-bg-surface-raised before:ax-transition-all before:ax-duration-fast checked:before:ax-start-md ' +
  'forced-colors:before:ax-border-system-canvas forced-colors:before:ax-bg-system-text forced-colors:checked:ax-bg-system-highlight ' +
  'forced-colors:checked:before:ax-border-system-highlight forced-colors:checked:before:ax-bg-system-highlight-text ' +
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
    // Disabled too, by its own attribute or a disabled ancestor fieldset (:disabled covers both): a browser sends a
    // disabled input no click, but jsdom (and a scripted click) still toggles it.
    onChange: (e: ChangeEvent<HTMLInputElement>) => {
      if (!busy && !e.target.matches(':disabled')) onChange(e.target.checked);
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
