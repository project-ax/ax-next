import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// A regex lookbehind literal is a SyntaxError at parse time in Safari < 16.4. Written as a module-scope literal it
// fails the whole bundle at load, not just the call that uses it, and the build target (Vite 6 default, safari14) does
// not downlevel it. So nothing shipped from this package may contain one, and neither may channel-web's source: it is
// built for the same target, and it bundles this package.
const roots = {
  '@project-ax/ui': fileURLToPath(new URL('..', import.meta.url)),
  '@ax/channel-web': fileURLToPath(new URL('../../../channel-web/src', import.meta.url)),
};

// Source only: tests, stories and test helpers never ship.
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === '__tests__' || n === 'test-utils' ? [] : walk(p);
    return /\.tsx?$/.test(p) && !/\.(test|stories)\.tsx?$/.test(p) && n !== 'test-setup.ts' ? [p] : [];
  });
}

const LOOKBEHIND = /\(\?<[=!]/;

describe('no regex lookbehind in shipped source', () => {
  it('bites on a scratch case', () => {
    expect(LOOKBEHIND.test('const a = /(?<=x)y/;')).toBe(true);
    expect(LOOKBEHIND.test('const a = /(?<!x)y/;')).toBe(true);
    expect(LOOKBEHIND.test("const a = new RegExp('(?<![\\\\w-])x');")).toBe(true);
    expect(LOOKBEHIND.test('const a = /(?<name>x)(?=y)(?!z)/;')).toBe(false);
  });
  for (const [name, root] of Object.entries(roots)) {
    const files = walk(root);
    it(`${name}: finds its source`, () => expect(files.length).toBeGreaterThan(name === '@ax/channel-web' ? 100 : 10));
    for (const file of files) {
      it(`${name}: ${file.slice(root.length)}`, () => expect(readFileSync(file, 'utf8')).not.toMatch(LOOKBEHIND));
    }
  }
});
