/**
 * The document-order check, checked (S7b-4).
 *
 * An order pin is only worth something if it fails, so each wrong input goes in and the check has to complain: a
 * swapped pair, the same element twice, an element that isn't in the document, and too few elements to order at all
 * (the vacuous pass). A descendant counts as following its ancestor, which is document order.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { expectDocumentOrder } from '../document-order';

/** Three paragraphs in a page; `b` holds a `strong`. Built with the DOM API, so no markup is parsed. */
function page() {
  const root = document.createElement('div');
  const paragraph = (words: string): HTMLElement => {
    const p = document.createElement('p');
    p.textContent = words;
    root.append(p);
    return p;
  };
  const a = paragraph('first');
  const b = paragraph('second');
  const c = paragraph('third');
  const inner = document.createElement('strong');
  inner.textContent = 'inside';
  b.append(inner);
  document.body.append(root);
  return { a, b, c, inner };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('expectDocumentOrder', () => {
  it('passes for elements in reading order, a descendant after its ancestor', () => {
    const { a, b, c, inner } = page();
    expect(() => expectDocumentOrder([a, b, inner, c])).not.toThrow();
  });

  it('fails for a swapped pair and names both', () => {
    const { a, b, c } = page();
    expect(() => expectDocumentOrder([a, c, b])).toThrow(/element 2 \(<p> "second.*does not follow element 1 \(<p> "third"/);
  });

  it('fails for an ancestor after its descendant', () => {
    const { b, inner } = page();
    expect(() => expectDocumentOrder([inner, b])).toThrow(/does not follow/);
  });

  it('fails for the same element twice', () => {
    const { a } = page();
    expect(() => expectDocumentOrder([a, a])).toThrow(/does not follow/);
  });

  it('fails for an element that is not in the document', () => {
    const { a } = page();
    const loose = document.createElement('p');
    expect(() => expectDocumentOrder([a, loose])).toThrow(/not in the document/);
  });

  it('fails when there is nothing to order', () => {
    const { a } = page();
    expect(() => expectDocumentOrder([])).toThrow(/at least two/);
    expect(() => expectDocumentOrder([a])).toThrow(/at least two/);
  });
});
