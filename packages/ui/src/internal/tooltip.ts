// Shared by Tooltip and Timeline's link tooltip; not part of the package exports.
export const TOOLTIP_CLASS =
  'ax-z-50 ax-rounded-md ax-border ax-border-solid ax-border-line-border ax-bg-overlay ax-px-md ax-py-xs ax-shadow-overlay ax-text-caption ax-text-fg-muted ax-font-sans';

// Tooltip strings are untrusted text: isolated (bdi) and allowed to wrap.
export const TOOLTIP_TEXT_CLASS = 'ax-block ax-min-w-none ax-break-words ax-text-fg';

// The second line: fg-muted, never fg-subtle (under 4.5:1 at 12px, ruling R7); the label above it is the stronger fg.
// It is a disabled IconButton's reason line.
export const TOOLTIP_REASON_CLASS = 'ax-block ax-min-w-none ax-break-words ax-text-fg-muted';
