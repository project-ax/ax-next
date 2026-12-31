// The app's font, checked as shipped: the files exist and really are fonts, the
// letters people's names are made of are covered, and nothing still asks for the
// old font (a name nobody ships falls back without a word).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const PKG = resolve(import.meta.dirname, '../..');
const indexCss = readFileSync(join(PKG, 'src/index.css'), 'utf8');

const faces = [...indexCss.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]!);
const decl = (face: string, name: string): string =>
  new RegExp(`(?<![\\w-])${name}\\s*:\\s*([^;]+);`).exec(face)?.[1]?.trim() ?? '';

/** `U+100-130, U+132` as [low, high] pairs. */
function ranges(face: string): [number, number][] {
  return decl(face, 'unicode-range')
    .split(',')
    .filter((part) => part.trim() !== '')
    .map((part) => {
      const [low, high] = part.trim().replace(/^U\+/i, '').split('-');
      return [parseInt(low!, 16), parseInt(high ?? low!, 16)];
    });
}
const covered = (char: string): boolean => {
  const code = char.codePointAt(0)!;
  return faces.some((face) => ranges(face).some(([low, high]) => code >= low && code <= high));
};

describe('the app font', () => {
  it('declares four variable Libre Franklin faces that swap in', () => {
    expect(faces).toHaveLength(4);
    for (const face of faces) {
      expect(decl(face, 'font-family')).toBe("'Libre Franklin'");
      expect(decl(face, 'font-weight')).toBe('100 900');
      expect(decl(face, 'font-display')).toBe('swap');
    }
  });

  it('ships every file a face asks for, and each is a WOFF2', () => {
    expect(faces.length).toBeGreaterThan(0);
    for (const face of faces) {
      const url = /url\('\/(fonts\/[^']+)'\)/.exec(decl(face, 'src'))?.[1];
      expect(url, decl(face, 'src')).toBeDefined();
      const file = join(PKG, 'public', url!);
      expect(existsSync(file), url).toBe(true);
      expect(readFileSync(file).subarray(0, 4).toString('latin1'), url).toBe('wOF2');
    }
    expect(existsSync(join(PKG, 'public/fonts/libre-franklin-LICENSE.txt'))).toBe(true);
  });

  it.each(['Łukasz', 'Nguyễn', 'Иван', 'Zoë'])('covers every letter of %s', (name) => {
    for (const char of name) expect(covered(char), char).toBe(true);
  });

  it.each(['Σ', '→', '⌘'])("leaves %s to the system's font", (char) => {
    expect(covered(char)).toBe(false);
  });

  it('is what the page is set in', () => {
    const body = /\nbody\s*\{([^}]*)\}/.exec(indexCss)?.[1] ?? '';
    expect(decl(body, 'font-family')).toBe('var(--ax-font-sans)');
    expect(decl(body, 'font-size')).toBe('var(--ax-text-body-size)');
    expect(decl(body, 'line-height')).toBe('var(--ax-text-body-line)');
    expect(body).not.toMatch(/letter-spacing|font-feature-settings/);
  });

  it('is the only font named: nothing under src or public still says the old one', () => {
    const self = join(PKG, 'src/__tests__/fonts.test.ts');
    const files = ['src', 'public'].flatMap((dir) =>
      readdirSync(join(PKG, dir), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name)),
    );
    expect(files.length).toBeGreaterThan(100);
    const old = /\bInter\b|\bINTER_|\binter-(?:regular|medium|semibold|\d{3}|LICENSE)/;
    const hits = files.filter(
      (file) =>
        file !== self &&
        (old.test(file) || (!/\.(woff2?|ttf|png|jpe?g|ico)$/.test(file) && old.test(readFileSync(file, 'utf8')))),
    );
    expect(hits.map((file) => file.slice(PKG.length + 1))).toEqual([]);
  });
});
