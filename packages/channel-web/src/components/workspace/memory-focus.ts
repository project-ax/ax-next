import type { FocusTarget } from '@/lib/focus-when-ready';

/** What says just this. For the keyboard, on the way from one Memory page to another: a topic's row, or its title. */
export const named =
  (selector: string, words: string | undefined): FocusTarget =>
  (root) =>
    [...root.querySelectorAll<HTMLElement>(selector)].find((one) => one.textContent === words) ?? null;
