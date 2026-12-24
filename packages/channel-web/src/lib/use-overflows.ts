import { useLayoutEffect, useState, type RefObject } from 'react';

/**
 * Whether there is more in a box than it shows, as the browser laid it out: checked when `content` changes, and whenever
 * the box or something in it changes size, as a narrower window wraps the text sooner. A pixel of rounding isn't
 * overflow. False where nothing is laid out (jsdom reads every height as 0), and measured once where `ResizeObserver` is
 * missing.
 */
export function useOverflows(box: RefObject<HTMLElement | null>, content?: string): boolean {
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const node = box.current;
    if (node === null) return;
    const check = () => setOverflows(node.scrollHeight > node.clientHeight + 1);
    check();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(check);
    for (const part of [node, ...node.children]) observer.observe(part);
    return () => observer.disconnect();
  }, [box, content]);
  return overflows;
}
