/**
 * Focus return for an overlay opened from state (no Radix trigger to go back to): DialogShell and the sheet aside.
 *
 * Capture in `onOpenAutoFocus`: FocusScope fires it before it moves focus in, so the active element is still the
 * control the person came from. Restore in `onCloseAutoFocus` (after preventing Radix's own trigger-ref focus), which
 * Radix runs a tick after the content unmounts.
 */
export function captureOpener(): HTMLElement | null {
  return document.activeElement instanceof HTMLElement ? document.activeElement : null;
}

/**
 * Focus the opener, but only if focus was lost with the overlay: on <body>, detached, or still inside `container` (the
 * overlay's content, kept after unmount). Never takes focus from where something else put it, and never focuses an
 * opener that has left the document.
 */
export function restoreOpener(opener: HTMLElement | null, container: HTMLElement | null): void {
  const active = document.activeElement;
  const lost = !active || active === document.body || !active.isConnected || Boolean(container?.contains(active));
  if (lost && opener?.isConnected) opener.focus();
}
