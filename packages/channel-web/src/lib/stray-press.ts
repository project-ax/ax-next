/**
 * A card that asks for an answer comes, goes or closes up to a line, and what is under it moves, right under the
 * pointer: the second click of a double click on No would answer the next card. So for half a second after that, a press
 * does nothing in a region that asks for answers. The keyboard stays on the button it is on, wherever that moves, and a
 * click it makes (`detail` 0) goes through.
 */
import { useLayoutEffect, useRef } from 'react';
import { consentRegionOf } from './consent-focus';

const STRAY_PRESS_MS = 500;

/** When they last moved (`performance.now()`). Not a page's own: an answer can lead to another page, with other cards. */
let movedAt = -Infinity;

function ignoreStrayPress(e: MouseEvent): void {
  if (e.detail === 0 || performance.now() - movedAt >= STRAY_PRESS_MS) return;
  if (!(e.target instanceof Element) || consentRegionOf(e.target) === null) return;
  e.preventDefault();
  e.stopPropagation();
}

/** `places`: what asks for an answer on this page and nowhere else, in order, and whether each one still does. */
export function useStrayPressGuard(places: readonly (string | readonly [id: string, asks: boolean])[]): void {
  const now = JSON.stringify(places);
  const before = useRef(now);
  useLayoutEffect(() => {
    if (before.current === now) return;
    before.current = now;
    movedAt = performance.now();
  }, [now]);
  useLayoutEffect(() => {
    document.addEventListener('click', ignoreStrayPress, true);
    return () => document.removeEventListener('click', ignoreStrayPress, true);
  }, []);
}
