// The stretched click layer shared by ListRow's title control, FileTile's button and NavItem's row. The control's ::after is
// absolutely positioned against the nearest positioned ancestor (the row or tile box, so the control itself must stay
// unpositioned), covers the whole box, and takes every click that doesn't land on a raised trailing control. Being
// the control's own pseudo-element, a hit on it IS a hit on the control. The focus ring is drawn on the layer, inset,
// so it outlines the whole box and a scroller around it can't clip it. Callers add the layer's radius.
// It is the only ring. Tailwind's "none" is a see-through outline, which high contrast paints, so the control's own is also
// 0 wide. There the layer's ring is named in the system's highlight colour, like the one the browser gives a plain button.
// LAYER is the layer alone, for a button with a layout of its own (NavItem's row).
export const LAYER =
  'focus-visible:ax-outline-none focus-visible:ax-outline-0 after:ax-absolute after:ax-inset-none after:ax-content-empty ' +
  'focus-visible:after:ax-outline focus-visible:after:ax-outline-2 focus-visible:after:ax-outline-line-ring focus-visible:after:ax-outline-offset-inset ' +
  'forced-colors:focus-visible:after:ax-outline-system-highlight';
// The layer on a control reset to plain words. Callers add their own text handling (truncation, underline on hover).
export const CLICK_LAYER =
  'ax-block ax-w-full ax-m-none ax-p-none ax-border-0 ax-bg-transparent ax-text-left ax-font-sans ax-text-fg ax-cursor-pointer ' +
  LAYER;
