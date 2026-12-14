import { describe, expect, it } from 'vitest';
import { sameDraft } from '../same-draft';

describe('sameDraft', () => {
  it('ignores the order keys were spread in, at any depth', () => {
    expect(sameDraft({ a: 1, b: { c: [{ d: 1, e: 2 }] } }, { b: { c: [{ e: 2, d: 1 }] }, a: 1 })).toBe(true);
  });

  it('sees a changed value, an added key and a reordered list', () => {
    expect(sameDraft({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameDraft<Record<string, number>>({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(sameDraft({ list: [1, 2] }, { list: [2, 1] })).toBe(false);
  });

  it('tells an empty string from a missing value and from null', () => {
    expect(sameDraft<{ a?: string | null }>({ a: '' }, {})).toBe(false);
    expect(sameDraft<{ a: string | null }>({ a: '' }, { a: null })).toBe(false);
  });
});
