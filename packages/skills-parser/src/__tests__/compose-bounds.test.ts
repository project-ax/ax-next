import { describe, it, expect } from 'vitest';
import { expandedSize } from '../compose-bounds.js';

// COMPOSE_EXPANDED_MAX was calibrated against exactly this counting rule.
describe('expandedSize', () => {
  it('charges 1 for the root, 1 per element or entry, and every string and key length', () => {
    expect(expandedSize(['ab', { c: 'de' }], 100)).toBe(9);
    expect(expandedSize(5, 100)).toBe(1);
    expect(expandedSize({}, 100)).toBe(1);
  });
  it('charges a shared value again every time it is reached', () => {
    const shared = ['xyz'];
    expect(expandedSize({ a: shared, b: shared }, 100)).toBe(13);
  });
  it('stops at the first total past max, so a cycle ends', () => {
    const a: Record<string, unknown> = {};
    a.self = a;
    expect(expandedSize(a, 1000)).toBe(1001);
  });
});
