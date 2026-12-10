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
 *   `hidden`, `opacity-0` (and `opacity-5`, `opacity-10`: too faint to read),
 *   `scale-0`, `text-transparent`, an arbitrary `[display:none]` or
 *   `[visibility:hidden]`, or a negative offset that moves text out of the box
 *   (`-indent-*`, `-translate-x-*`, `-translate-y-*`, `-inset-*`, `-left-*`,
 *   `-top-*`; `ax-indent-diff-row` is a hanging indent, not one of these).
 * - Any of those with or without the package's `ax-` prefix, behind any
 *   variant (`md:`, `group-hover:`, `data-[state=open]:`), and with Tailwind's
 *   `!`.
 * - An attribute that hides: `hidden`, `aria-hidden` (any value but `false`)
 *   and `inert`, on an element that holds text (an empty or svg-only icon
 *   wrapper hides nothing a person could read); a `style` attribute on any
 *   element, since it can carry any of the above (the CSP forbids one anyway).
 * - A closed `details` or `dialog` that holds text (its `summary` stays shown).
 *
 * What it can't see: the contents of a style attribute (it flags the attribute,
 * not what it says), a stylesheet rule that isn't a utility class, a hiding
 * class under a name this list doesn't hold (`h-0` plus a clip, `w-0`, `size-0`,
 * `max-h-0`, `text-[0px]`, a colour that matches the background), and geometry,
 * such as a zero-height box or text pushed off by a positive margin.
 */

/** One class token that cuts or hides what its element holds. */
export const HIDING_CLASS =
  /^(?:[^\s:]+:)*!?(?:(?:ax-)?(?:truncate|text-ellipsis|text-clip|line-clamp-(?!none$)\S+|overflow(?:-[xy])?-(?:hidden|clip)|sr-only|invisible|collapse|hidden|opacity-(?:0|5|10)|scale-(?:[xy]-)?0|text-transparent|\[display:none\]|\[visibility:hidden\])|-(?:ax-)?(?:indent|translate-[xy]|inset|left|top)-\S+)$/;

/** Attributes that hide an element's text. `aria-hidden="false"` doesn't. */
const HIDING_ATTRIBUTES = ['hidden', 'aria-hidden', 'inert'] as const;

const hasText = (el: Element): boolean => (el.textContent ?? '').trim() !== '';

/** The text a closed `details` / `dialog` keeps from sight: all of a dialog's, all but the `summary` of a details. */
function closedText(el: Element): boolean {
  if (el.hasAttribute('open')) return false;
  if (el.tagName === 'DIALOG') return hasText(el);
  if (el.tagName === 'DETAILS') {
    const rest = el.cloneNode(true) as Element;
    for (const summary of rest.querySelectorAll(':scope > summary')) summary.remove();
    return hasText(rest);
  }
  return false;
}

/**
 * Every class and attribute on `root` or inside it that cuts or hides content,
 * as `TAG.class`, `TAG[attribute]` or `TAG:not([open])`. Empty means nothing
 * here hides anything. Elements inside `except` (itself included) are skipped:
 * a part that may cut its own text, such as a status badge's fixed word.
 */
export function hidingParts(root: Element, { except }: { except?: Element | null } = {}): string[] {
  const found: string[] = [];
  for (const el of [root, ...root.querySelectorAll('*')]) {
    if (except?.contains(el)) continue;
    for (const cls of (el.getAttribute('class') ?? '').split(/\s+/)) {
      if (HIDING_CLASS.test(cls)) found.push(`${el.tagName}.${cls}`);
    }
    if (el.hasAttribute('style')) found.push(`${el.tagName}[style]`);
    if (closedText(el)) found.push(`${el.tagName}:not([open])`);
    // An svg (an icon) has no readable text of its own; a hidden wrapper around nothing hides nothing.
    if (el.closest('svg') || !hasText(el)) continue;
    for (const name of HIDING_ATTRIBUTES) {
      if (!el.hasAttribute(name)) continue;
      if (name === 'aria-hidden' && el.getAttribute(name)?.trim().toLowerCase() === 'false') continue;
      found.push(`${el.tagName}[${name}]`);
    }
  }
  return found;
}
