import type { ReactElement } from 'react';

export interface ProgressProps {
  /** What is progressing. It names the bar for assistive technology ("Storage used", a file's name). */
  label: string;
  /** How far along, from 0 to `max`. Out of range holds at the nearest end; `NaN` reads as 0. */
  value: number;
  /** The end of the scale. Default 100; anything that isn't a positive number is 100. */
  max?: number;
  /** A sentence for a screen reader in place of the bare number ("2.3 GB of 5 GB used"). */
  valueText?: string;
}

// Behind the bar is a light layer of the text colour, so it shows on whatever the bar sits on (a FileTile has a fill of
// its own). It is on the element, which every browser paints. Chrome and Safari then paint their track over it, grey by
// default, so that one is see-through: a second layer would be twice as dark.
const BAR =
  'ax-block ax-h-xs ax-w-full ax-appearance-none ax-overflow-hidden ax-rounded-full ax-border-0 ax-bg-fill ' +
  'progress-track:ax-bg-transparent progress-fill:ax-rounded-full progress-fill:ax-bg-accent';

function ceiling(max: number | undefined): number {
  return max !== undefined && Number.isFinite(max) && max > 0 ? max : 100;
}

// Held to [0, max]. NaN is 0: a `value` of NaN would leave the bar indeterminate, which says "no idea how long".
function clamp(value: number, max: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.min(max, Math.max(0, value));
}

/**
 * A native progress bar: a determinate one, always with a value. Its fill is painted by the browser, so there is no
 * inline style to carry it. A caller that can't measure progress shows a spinner, not this.
 */
export function Progress({ label, value, max, valueText }: ProgressProps): ReactElement {
  const end = ceiling(max);
  return (
    <progress
      aria-label={label}
      {...(valueText !== undefined ? { 'aria-valuetext': valueText } : {})}
      max={end}
      value={clamp(value, end)}
      className={BAR}
    />
  );
}
