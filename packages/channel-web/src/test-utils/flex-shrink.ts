/**
 * What keeps a long unbroken run of text from wrapping: a flex row that won't let its box shrink.
 *
 * `break-words` (`overflow-wrap: break-word`) breaks a long token only where its box is narrower than the token, and it
 * doesn't lower the box's min-content width. A flex row never makes an item narrower than its min-content width unless
 * the item sets `min-width: 0` (`ax-min-w-none`, or Tailwind's `min-w-0`). So in a row a 120-character tool name doesn't
 * wrap: it holds its box, the row and everything around them at the token's full width, and on a phone the page scrolls
 * sideways. A column puts no such floor across its items: they take its width.
 *
 * jsdom has no layout, so this reads the classes that decide it. From an element up to (not including) `stop`, it
 * returns each element whose parent lays its children out in a flex row and that doesn't set a zero min-width. Measured
 * in Chrome with the package's ui.css (S7b-3): a 120-character token in a `Text` inside an `Inline` stayed 980px wide in
 * a 300px frame; straight in a `Stack` it wrapped onto five lines.
 *
 * A column is safe only while it stretches its items (the default). With `items-start` (or center, end) each item is
 * sized to its content, and a long token's min-content width holds it wide exactly as a row does, unless the item caps
 * itself at the column (`ax-max-w-full`). Measured in Chrome with ui.css (S7b-3): a Notice body holding a
 * 120-character token in a 300px frame was 809px wide; capped, it wrapped at 248px. So those items are flagged too.
 *
 * What it can't see: a row or a min-width set by anything but these classes (a stylesheet rule, a `style`), a grid, a
 * direction set behind a variant (`md:ax-flex-row`), and an item that scrolls or clips (that one shrinks, but it doesn't
 * wrap, so it counts here as held).
 */
const ROW = ['ax-flex', 'ax-inline-flex', 'flex', 'inline-flex'] as const;
const COLUMN = ['ax-flex-col', 'flex-col'] as const;
/** Any set min-width replaces the automatic one (min-content), not only zero: ListRow's two hold 144px and 192px. */
const SHRINKS = ['ax-min-w-none', 'min-w-0', 'ax-min-w-row-words', 'ax-min-w-row-led'] as const;
/** A column that doesn't stretch its items sizes each one to its content, so a long token holds it wide too. */
const UNSTRETCHED = ['ax-items-start', 'ax-items-center', 'ax-items-end', 'items-start', 'items-center', 'items-end'] as const;
const CAPPED = ['ax-max-w-full', 'max-w-full'] as const;

const hasAny = (el: Element, classes: readonly string[]): boolean => classes.some((c) => el.classList.contains(c));

/** The elements from `el` up to `stop` that a flex row, or an unstretched flex column, holds at their min-content width. `stop` must hold `el`. */
export function rowItemsThatWontShrink(el: Element, stop: Element): Element[] {
  if (el === stop || !stop.contains(el)) throw new Error('rowItemsThatWontShrink: `stop` must be an ancestor of `el`');
  const held: Element[] = [];
  for (let node: Element = el; node !== stop; ) {
    const parent = node.parentElement;
    if (parent === null) break;
    const flex = hasAny(parent, ROW);
    const column = flex && hasAny(parent, COLUMN);
    if (flex && !column && !hasAny(node, SHRINKS)) held.push(node);
    else if (column && hasAny(parent, UNSTRETCHED) && !hasAny(node, CAPPED)) held.push(node);
    node = parent;
  }
  return held;
}
