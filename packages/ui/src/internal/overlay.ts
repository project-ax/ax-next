// The scrim under a modal drawer or sheet (AppShell's nav drawer, WorkspacePage's sheet aside). There is no scrim
// token: the canvas color at 80% darkens in dark mode and washes out in light mode.
export const OVERLAY = 'ax-fixed ax-inset-none ax-z-50 ax-bg-canvas/80';

// What floats over the page has one look (Menu, Combobox, Popover, Tooltip, the dialogs, Toast): the overlay background,
// lg corners and the shadow. The border is transparent, so it shows only in high contrast, which drops the other two.
export const OVERLAY_PANEL =
  'ax-rounded-lg ax-border ax-border-solid ax-border-transparent ax-bg-overlay ax-shadow-overlay';
