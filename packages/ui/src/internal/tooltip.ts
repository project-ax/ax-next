import { cx } from './cx.js';
import { OVERLAY_PANEL } from './overlay.js';

// Shared by Tooltip and Timeline's link tooltip; not part of the package exports.
export const TOOLTIP_CLASS = cx(OVERLAY_PANEL, 'ax-z-50 ax-px-md ax-py-xs ax-text-caption ax-text-fg-muted ax-font-sans');

// Tooltip strings are untrusted text: isolated (bdi) and allowed to wrap.
export const TOOLTIP_TEXT_CLASS = 'ax-block ax-min-w-none ax-break-words ax-text-fg';

// The second line: fg-muted, never fg-subtle (under 4.5:1 at 12px, ruling R7); the label above it is the stronger fg.
// It is a disabled IconButton's reason line.
export const TOOLTIP_REASON_CLASS = 'ax-block ax-min-w-none ax-break-words ax-text-fg-muted';
