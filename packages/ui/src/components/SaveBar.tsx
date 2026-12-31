import { useContext, useId, useLayoutEffect, useRef, useState, type FocusEvent, type RefObject } from 'react';
import { BottomInsetContext } from '../internal/page.js';
import { Inline } from '../layout/Inline.js';
import { Button } from './Button.js';
import { Text } from './Text.js';

export interface SaveBarProps {
  /** Renders nothing while false. */
  dirty: boolean;
  /** Puts the saved values back. Disabled while busy. */
  onDiscard: () => void;
  /** Click mode: Save is type="button" and calls this. Without it, Save is type="submit" for the enclosing form. */
  onSave?: (() => void) | undefined;
  /** Save shows a spinner, says aria-busy, swallows presses and keeps focus. Discard is disabled. */
  busy?: boolean | undefined;
  /** Disables Save only. */
  disabled?: boolean | undefined;
  /** A line of text after "Unsaved changes"; Save is described by it. */
  warning?: string | undefined;
  /** Where focus goes when the bar goes away holding it and the control the person came from is gone (Discard put
   *  back a list without the row they were on). Read at that moment; a missing or disabled target leaves focus alone. */
  fallbackFocus?: RefObject<HTMLElement | null> | undefined;
}

// Stuck to the bottom of the page frame's scroller, over the body, with a top rule: it floats over content, and nothing
// else would mark its edge. On a screen too narrow for one line it wraps: the words above, the buttons below.
const BAR =
  'ax-sticky ax-bottom-none ax-z-10 ax-flex ax-flex-wrap ax-items-center ax-justify-between ax-gap-sm ax-py-sm ax-bg-surface ' +
  'ax-border-0 ax-border-t ax-border-solid ax-border-line-border';

// A dialog opened from the bar (a confirm before saving) is still the bar's: focus going there keeps the claim. A dialog
// the bar itself sits in is not: it is just where the bar is.
const DIALOG = '[role="dialog"],[role="alertdialog"]';

const outside = (root: HTMLElement | null, el: Element) => {
  if (root?.contains(el)) return false;
  const dialog = el.closest(DIALOG);
  return !(dialog && root && !dialog.contains(root));
};

/**
 * The one save bar for a settings page with unsaved changes: "Unsaved changes", then Discard and Save. It shows only
 * while `dirty`. Inside a page frame it is stuck to the bottom of the scroller, and the frame keeps a focused control
 * clear of it. When it goes away with focus in it (a save that landed, Discard, or a confirm opened from Save), focus
 * returns to the control the person came from; if they moved elsewhere first, or focus never entered it, nothing moves.
 */
export function SaveBar({ dirty, onDiscard, onSave, busy = false, disabled = false, warning, fallbackFocus }: SaveBarProps) {
  const warningId = useId();
  const insets = useContext(BottomInsetContext);
  const [key] = useState(() => ({}));
  const root = useRef<HTMLDivElement>(null);
  // Where focus came into the bar from, and whether the bar still holds it. They outlive a hide.
  const returnTo = useRef<HTMLElement | null>(null);
  const claim = useRef(false);
  // The latest fallback ref, read when the bar hides (the hide's cleanup closes over the first render's props otherwise).
  const fallback = useRef(fallbackFocus);
  fallback.current = fallbackFocus;

  // The bar's height is the frame's bottom inset while it shows.
  useLayoutEffect(() => {
    const el = root.current;
    if (!dirty || !insets || !el) return undefined;
    const sync = () => insets.set(key, el.getBoundingClientRect().height);
    sync();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync);
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      insets.set(key, null);
    };
  }, [dirty, insets, key]);

  // When the bar stops showing (dirty → false, or unmount) with focus still its own, give focus back. Two ticks: after a
  // dialog's own restore, which DialogShell runs a tick after the dialog unmounts.
  useLayoutEffect(() => {
    if (!dirty) return undefined;
    return () => {
      if (!claim.current) return;
      claim.current = false;
      setTimeout(() => setTimeout(() => restore(returnTo.current, fallback.current), 0), 0);
    };
  }, [dirty]);

  if (!dirty) return null;

  const onFocus = (e: FocusEvent<HTMLDivElement>) => {
    // A fresh entry (not a return from the bar's own dialog) forgets an older origin: from <body> there is none.
    if (!claim.current) returnTo.current = null;
    claim.current = true;
    const from = e.relatedTarget;
    if (from instanceof HTMLElement && outside(root.current, from)) returnTo.current = from;
  };
  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    // A null target (focus went nowhere, the window blurred, the bar is being removed) keeps the claim.
    const to = e.relatedTarget;
    if (to instanceof Element && outside(root.current, to)) claim.current = false;
  };

  return (
    <div ref={root} data-part="save-bar" className={BAR} onFocus={onFocus} onBlur={onBlur}>
      <Text role="meta">Unsaved changes</Text>
      {warning ? (
        <Text role="meta" id={warningId}>
          {warning}
        </Text>
      ) : null}
      <Inline gap="sm" justify="end">
        <Button intent="quiet" disabled={busy} onClick={() => onDiscard()}>
          Discard
        </Button>
        <Button
          intent="primary"
          type={onSave ? 'button' : 'submit'}
          busy={busy}
          disabled={disabled}
          {...(warning ? { 'aria-describedby': warningId } : {})}
          {...(onSave ? { onClick: () => onSave() } : {})}
        >
          Save
        </Button>
      </Inline>
    </div>
  );
}

// Only when focus was dropped (to <body>, or on a removed node), and only to a control that is still there and usable:
// the one they came from, else the caller's fallback.
function restore(to: HTMLElement | null, fallback: RefObject<HTMLElement | null> | undefined) {
  const active = document.activeElement;
  const lost = !active || active === document.body || !active.isConnected;
  if (!lost) return;
  const usable = (el: HTMLElement | null | undefined): el is HTMLElement => !!el?.isConnected && !el.matches(':disabled');
  if (usable(to)) to.focus();
  else {
    const next = fallback?.current;
    if (usable(next)) next.focus();
  }
}
