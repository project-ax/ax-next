/**
 * The flex-shrink guard, guarded (S7b-3). A "this wraps" test is only as good as what the guard can see, so each shape
 * it has to tell apart is handed to it here: a row item that can't shrink, one that can, a column, and where the walk
 * stops.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { rowItemsThatWontShrink } from '../flex-shrink';

/** Builds `html` in the page and returns the element with each id. */
function tree(html: string): Record<string, HTMLElement> {
  document.body.innerHTML = html;
  return Object.fromEntries(Array.from(document.querySelectorAll<HTMLElement>('[id]'), (el) => [el.id, el]));
}

describe('the flex-shrink guard', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('flags an item of a flex row that sets no zero min-width, with or without ax-', () => {
    for (const row of ['ax-flex ax-flex-row ax-flex-wrap', 'ax-flex', 'ax-inline-flex', 'flex items-center', 'inline-flex']) {
      const { stop, words } = tree(`<div id="stop"><div class="${row}"><p id="words">x</p></div></div>`);
      expect(rowItemsThatWontShrink(words!, stop!), row).toEqual([words]);
    }
  });

  it('lets an item with a zero min-width shrink, and every item of a column', () => {
    const { stop, a, b, c, d } = tree(
      '<div id="stop">' +
        '<div class="ax-flex"><p id="a" class="ax-min-w-none">x</p></div>' +
        '<div class="flex"><p id="b" class="min-w-0">x</p></div>' +
        '<div class="ax-flex ax-flex-col"><p id="c">x</p></div>' +
        '<div class="flex flex-col"><p id="d">x</p></div>' +
        '</div>',
    );
    for (const el of [a, b, c, d]) expect(rowItemsThatWontShrink(el!, stop!)).toEqual([]);
  });

  it('lets a ListRow item with a set minimum shrink to it', () => {
    for (const min of ['ax-min-w-row-words', 'ax-min-w-row-led']) {
      const { stop, words } = tree(`<div id="stop"><div class="ax-flex ax-flex-wrap"><p id="words" class="${min}">x</p></div></div>`);
      expect(rowItemsThatWontShrink(words!, stop!), min).toEqual([]);
    }
  });

  it('flags an item of a column that does not stretch it, unless the item caps itself at the column', () => {
    for (const col of ['ax-flex ax-flex-col ax-items-start', 'flex flex-col items-center', 'ax-flex ax-flex-col ax-items-end']) {
      const { stop, held, capped } = tree(
        `<div id="stop"><div class="${col}"><p id="held">x</p><p id="capped" class="ax-max-w-full max-w-full">x</p></div></div>`,
      );
      expect(rowItemsThatWontShrink(held!, stop!), col).toEqual([held]);
      expect(rowItemsThatWontShrink(capped!, stop!), col).toEqual([]);
    }
  });

  it('reports every held level on the way up, and nothing at or above `stop`', () => {
    const { outer, stop, middle, words } = tree(
      '<div class="ax-flex"><div id="outer" class="ax-flex">' +
        '<div id="stop" class="ax-flex"><div id="middle" class="ax-flex ax-flex-row"><p id="words">x</p></div></div>' +
        '</div></div>',
    );
    expect(rowItemsThatWontShrink(words!, stop!)).toEqual([words, middle]);
    // `stop` sits in a row too, and so does `outer`: the walk ends below them.
    expect(rowItemsThatWontShrink(words!, outer!)).toEqual([words, middle, stop]);
  });

  it('refuses a `stop` that does not hold the element', () => {
    const { a, b } = tree('<div id="a"></div><div id="b"></div>');
    expect(() => rowItemsThatWontShrink(a!, b!)).toThrow(/ancestor/);
    expect(() => rowItemsThatWontShrink(a!, a!)).toThrow(/ancestor/);
  });
});
