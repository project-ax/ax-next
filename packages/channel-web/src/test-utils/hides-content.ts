/**
 * What, in a rendered tree, keeps part of its content from being seen.
 *
 * jsdom applies no CSS and has no layout, so `textContent` stays whole
 * whatever the classes say. A test that only compares text passes on a tool
 * name drawn with `truncate` or `sr-only`, and on an input inside an
 * `overflow-y-hidden` box (both measured on the request block, S7b-1 review).
 * The surfaces these tests guard are where a person consents to a tool call or
 * approves an untrusted share into the catalog, and "every part is shown, none
 * of it cut" has to fail when something cuts or hides part of it.
 *
 * So this reads what jsdom does have: classes and attributes.
 *
 * - A class that cuts: an ellipsis (`truncate`, `text-ellipsis`, `text-clip`),
 *   a line clamp, or a clip on either axis (`overflow-hidden`,
 *   `overflow-x-hidden`, `overflow-y-clip`, ...).
 * - A class that hides from sight: `sr-only`, `invisible`, `collapse`,
 *   `hidden`, `opacity-0`, `text-transparent`.
 * - Either kind with or without the package's `ax-` prefix, behind any variant
 *   (`md:`, `group-hover:`, `data-[state=open]:`), and with Tailwind's `!`.
 * - An attribute that hides: `hidden`, `aria-hidden` (any value) and `inert`.
 *
 * What it can't see: a style attribute (the CSP forbids one; the tests assert
 * `[style]` is absent), a stylesheet rule that isn't a utility class, and
 * geometry, such as a zero-height box.
 */

/** One class token that cuts or hides what its element holds. */
export const HIDING_CLASS =
  /^(?:[^\s:]+:)*!?(?:ax-)?(?:truncate|text-ellipsis|text-clip|line-clamp-(?!none$)\S+|overflow(?:-[xy])?-(?:hidden|clip)|sr-only|invisible|collapse|hidden|opacity-0|text-transparent)$/;

const HIDING_ATTRIBUTES = ['hidden', 'aria-hidden', 'inert'] as const;

/**
 * Every class and attribute on `root` or inside it that cuts or hides content,
 * as `TAG.class` or `TAG[attribute]`. Empty means nothing here hides anything.
 * Elements inside `except` (itself included) are skipped: a part that may cut
 * its own text, such as a status badge's fixed word.
 */
export function hidingParts(root: Element, { except }: { except?: Element | null } = {}): string[] {
  const found: string[] = [];
  for (const el of [root, ...root.querySelectorAll('*')]) {
    if (except?.contains(el)) continue;
    for (const cls of (el.getAttribute('class') ?? '').split(/\s+/)) {
      if (HIDING_CLASS.test(cls)) found.push(`${el.tagName}.${cls}`);
    }
    for (const name of HIDING_ATTRIBUTES) {
      if (el.hasAttribute(name)) found.push(`${el.tagName}[${name}]`);
    }
  }
  return found;
}
