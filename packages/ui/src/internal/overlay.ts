// The scrim: what darkens the page behind a dialog, a modal drawer or a sheet, so a white box stands out on a white page.
export const OVERLAY = 'ax-fixed ax-inset-none ax-z-50 ax-bg-scrim';

// What floats over the page has one look (Menu, Combobox, Popover, Tooltip, the dialogs, Toast): the overlay background,
// lg corners and the shadow. The border is transparent, so it shows only in high contrast, which drops the other two.
// Lines drawn inside take the overlay shade: the page's own can't be seen on this background in the dark theme.
export const OVERLAY_PANEL =
  'ax-rounded-lg ax-border ax-border-solid ax-border-transparent ax-bg-overlay ax-overlay-lines ax-shadow-overlay';
