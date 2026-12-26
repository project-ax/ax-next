/**
 * On a page that scrolls above a box that stays, such as Today above its message box, what gets the keyboard can be
 * out of sight under that box. Code that moves the keyboard never scrolls (`focusFirst`, `takeResolutionFocus`), and a
 * browser is content with a part of it. So the page itself brings whatever has the keyboard into full view, and keeps
 * it there when something above it grows.
 *
 * Never for a press: what was pressed is in view, and it must not move away under the finger before the click. And
 * whoever scrolls away from it is left where they are.
 */
import { useEffect } from 'react';

/** Room for the focus ring. */
const EDGE = 8;

/** The boxes it scrolls in, from the inside out. */
function scrollersOf(el: Element): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (let at = el.parentElement; at !== null && at !== document.body; at = at.parentElement) {
    if (at.scrollHeight > at.clientHeight && /auto|scroll/.test(getComputedStyle(at).overflowY)) found.push(at);
  }
  return found;
}

/** How far `box` has to scroll to show all of `el`, or its beginning when it is taller than the box. */
function missing(el: Element, box: HTMLElement): number {
  const { top, bottom } = el.getBoundingClientRect();
  const view = box.getBoundingClientRect();
  const above = top - EDGE - view.top;
  const below = bottom + EDGE - view.bottom;
  if (above < 0) return above;
  return below > 0 ? Math.min(above, below) : 0;
}

function bringIntoView(el: Element): void {
  // `scrollIntoView` would scroll everything around it too, the app itself included.
  for (const box of scrollersOf(el)) {
    const by = missing(el, box);
    if (Math.abs(by) >= 1) box.scrollTop += by;
  }
}

const isInView = (el: Element): boolean => scrollersOf(el).every((box) => Math.abs(missing(el, box)) < 1);

export function useFocusInView(): void {
  useEffect(() => {
    let held: Element | null = null;
    let wasInView = false;
    let pressing = false;

    const grown = new ResizeObserver(() => {
      if (held === null || !wasInView) return;
      if (!isInView(held)) bringIntoView(held);
    });
    const onFocus = (e: FocusEvent): void => {
      const { target } = e;
      grown.disconnect();
      held = null;
      // A dialog has its own box, and nothing under it.
      if (pressing || !(target instanceof Element) || target.closest('[role="dialog"], [role="alertdialog"]') !== null) return;
      bringIntoView(target);
      held = target;
      wasInView = true;
      grown.observe(target);
      for (const box of scrollersOf(target)) {
        grown.observe(box);
        for (const child of box.children) grown.observe(child);
      }
    };
    const onBlur = (): void => {
      grown.disconnect();
      held = null;
    };
    const onScroll = (): void => {
      if (held !== null) wasInView = isInView(held);
    };
    // The browser moves the focus while it handles the press, before any timer.
    const onPress = (): void => {
      pressing = true;
      setTimeout(() => (pressing = false), 0);
    };
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onBlur);
    document.addEventListener('scroll', onScroll, true);
    document.addEventListener('mousedown', onPress, true);
    return () => {
      grown.disconnect();
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', onBlur);
      document.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('mousedown', onPress, true);
    };
  }, []);
}
