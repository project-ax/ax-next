import { useEffect, useRef, useState, type RefObject } from 'react';

/**
 * A box that scrolls inside itself (a code block or a wide table sideways, a bounded CodeBlock down) is a Tab stop only
 * WHILE it overflows, so a keyboard can scroll it (axe's scrollable-region-focusable asks for exactly that) and a long
 * transcript of boxes that fit gains no Tab stop per box.
 *
 * Focus holds it: while the box itself has focus it stays a Tab stop, overflowing or not, because removing the tabindex
 * of the focused element sends focus to <body> (on a consent surface, TASK-427 counts that as a bug). The Tab stop goes
 * when focus leaves, if the box no longer overflows by then. Only the box's own focus counts: `focus` and `blur` don't
 * bubble, so a focused link inside a table doesn't hold its scroller's Tab stop.
 *
 * `axis` is the direction the box scrolls in, and the only overflow that counts: 'x' (the default; Markdown's code
 * blocks and tables) or 'y' (a bounded CodeBlock, which wraps and caps its height). Down, a box must overflow by more
 * than a pixel: line boxes with fractional heights can round scrollHeight a pixel past clientHeight in a box that fits.
 *
 * `enabled` false (an unbounded CodeBlock, which never scrolls inside itself) turns it all off: no measuring, no
 * ResizeObserver, no listeners, and never a Tab stop.
 *
 * Returns the ref for the box and the tabIndex to render: `undefined` on the server and until the browser has measured
 * the box, so SSR output carries no tabindex. It measures after every render (the content may have grown: streamed
 * text) and whenever the box or its children resize. Without a ResizeObserver (jsdom, an old browser) it measures only
 * after renders. Nothing here reads window or document during render or at module scope.
 */
export function useTabStopWhileScrolling<T extends HTMLElement>(
  axis: 'x' | 'y' = 'x',
  enabled = true,
): [RefObject<T | null>, 0 | undefined] {
  const ref = useRef<T>(null);
  const [scrolls, setScrolls] = useState(false);
  const [focused, setFocused] = useState(false);

  // After every render: cheap, and setState bails out when nothing changed.
  useEffect(() => {
    const el = ref.current;
    if (enabled && el) setScrolls(overflows(el, axis));
  });

  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el) return;
    const onFocus = () => setFocused(true);
    // A window that loses focus blurs the box but leaves it the active element, and focuses it again on return: that
    // isn't focus leaving. Focus moving to another element is (during its blur, the active element is no longer the box).
    const onBlur = () => setFocused(el.ownerDocument.activeElement === el);
    el.addEventListener('focus', onFocus);
    el.addEventListener('blur', onBlur);
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => setScrolls(overflows(el, axis)));
      observer.observe(el);
      // A child growing wider (a table) changes scrollWidth without resizing the box.
      for (const child of Array.from(el.children)) observer.observe(child);
    }
    return () => {
      el.removeEventListener('focus', onFocus);
      el.removeEventListener('blur', onBlur);
      observer?.disconnect();
    };
  }, [axis, enabled]);

  return [ref, enabled && (scrolls || focused) ? 0 : undefined];
}

function overflows(el: HTMLElement, axis: 'x' | 'y'): boolean {
  // The same pixel of slack as DecisionTaskBlock's useOverflows. Sideways stays exact, as Markdown has always had it.
  return axis === 'x' ? el.scrollWidth > el.clientWidth : el.scrollHeight > el.clientHeight + 1;
}
