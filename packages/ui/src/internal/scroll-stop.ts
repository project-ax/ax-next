import { useEffect, useRef, useState, type RefObject } from 'react';

/**
 * A box that scrolls inside itself (a code block or a wide table sideways, a bounded CodeBlock down) is a Tab stop only
 * WHILE it overflows, so a keyboard can scroll it (axe's scrollable-region-focusable asks for exactly that) and a long
 * transcript of boxes that fit gains no Tab stop per box.
 *
 * `axis` is the direction the box scrolls in, and the only overflow that counts: 'x' (the default; Markdown's code
 * blocks and tables) or 'y' (a bounded CodeBlock, which wraps and caps its height).
 *
 * Returns the ref for the box and the tabIndex to render: `undefined` on the server and until the browser has measured
 * the box, so SSR output carries no tabindex. It measures after every render (the content may have grown: streamed
 * text) and whenever the box or its children resize. Without a ResizeObserver (jsdom, an old browser) it measures only
 * after renders. Nothing here reads window or document during render or at module scope.
 */
export function useTabStopWhileScrolling<T extends HTMLElement>(axis: 'x' | 'y' = 'x'): [RefObject<T | null>, 0 | undefined] {
  const ref = useRef<T>(null);
  const [scrolls, setScrolls] = useState(false);

  // After every render: cheap, and setState bails out when nothing changed.
  useEffect(() => {
    const el = ref.current;
    if (el) setScrolls(overflows(el, axis));
  });

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setScrolls(overflows(el, axis)));
    observer.observe(el);
    // A child growing wider (a table) changes scrollWidth without resizing the box.
    for (const child of Array.from(el.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [axis]);

  return [ref, scrolls ? 0 : undefined];
}

function overflows(el: HTMLElement, axis: 'x' | 'y'): boolean {
  return axis === 'x' ? el.scrollWidth > el.clientWidth : el.scrollHeight > el.clientHeight;
}
