/**
 * Whether a rendered surface reads in the order it should, asked of the elements themselves.
 *
 * Text order is behaviour: it is the order a screen reader speaks, the order a keyboard reaches controls in, and the
 * order a person reads top to bottom. A refactor that swaps two blocks, or moves a failure below the buttons it is
 * about, changes what a person meets first, whatever it looks like.
 *
 * Elements rather than strings, because a surface can repeat its words: a grant for a Linear skill says "Linear" in
 * its title, in the account it already has and in the hint about the connector, so only the element says which one is
 * meant. (A string-based check, like `expectInOrder` in `decision-renderers.test.tsx`, measures a repeated word at its
 * first occurrence.)
 *
 * It fails on the vacuous inputs too: fewer than two elements orders nothing, and an element that is not in the
 * document has no position to compare.
 */

/** Each element follows the one before it in document order (compareDocumentPosition). */
export function expectDocumentOrder(elements: readonly Element[]): void {
  if (elements.length < 2) {
    throw new Error(`expectDocumentOrder needs at least two elements to order, got ${elements.length}`);
  }
  elements.forEach((el, i) => {
    if (!el.isConnected) throw new Error(`element ${i} (${nameOf(el)}) is not in the document`);
  });
  for (let i = 1; i < elements.length; i += 1) {
    const before = elements[i - 1]!;
    const after = elements[i]!;
    // FOLLOWING is set for a later sibling's subtree and for a descendant, which is document (pre-)order. The same
    // element twice compares as 0, so it fails too.
    if ((before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING) === 0) {
      throw new Error(
        `out of document order: element ${i} (${nameOf(after)}) does not follow element ${i - 1} (${nameOf(before)})`,
      );
    }
  }
}

function nameOf(el: Element): string {
  const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  return `<${el.tagName.toLowerCase()}> "${text.length > 48 ? `${text.slice(0, 47)}…` : text}"`;
}
