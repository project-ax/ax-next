import { describe, expect, it } from 'vitest';
import { loadAsWritten } from '../as-written.js';

// GHSA-2xrw-5p2q-h55j: js-yaml before 4.3.3 wrote a list that is a key out in full,
// each alias in it too. A skill file of 1 MB could take 3 GB, and the host with it.
describe('a skill file whose key is a list of aliases', () => {
  it('is not written out in full', () => {
    const text = 'x'.repeat(1_000);
    const file = `a: &a ${text}\n? [${Array(1_000).fill('*a').join(', ')}]\n: 1\n`;
    const keys = Object.keys(loadAsWritten(file) as object);
    expect(keys).toHaveLength(2);
    expect(Math.max(...keys.map((key) => key.length))).toBeLessThan(text.length);
  });
});
