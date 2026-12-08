/**
 * The aria-invalid variant is one Tailwind 3 builds.
 *
 * Tailwind 3 has no `aria-invalid:` variant and silently emits no CSS for it, so a class written that way marks a field
 * invalid for screen readers and draws nothing for anyone else. The arbitrary form `aria-[invalid=true]:` is the one that
 * builds. This keeps the bare form out of the source. (The shadcn Input, Textarea and InputGroup this guard first
 * lived beside are gone; the package's fields draw their own invalid state.)
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('the aria-invalid variant is one Tailwind 3 builds', () => {
  it('no source file uses the bare aria-invalid: variant (write aria-[invalid=true]: instead)', () => {
    const SRC = join(__dirname, '..');
    const files = readdirSync(SRC, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && /\.(tsx|ts)$/.test(entry.name) && !entry.parentPath.includes('__tests__'))
      .map(entry => join(entry.parentPath, entry.name));
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.filter(path => /(^|[\s"'`:])aria-invalid:[a-z]/.test(readFileSync(path, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
