// The app's font, checked as shipped: the files exist and really are fonts, the
// letters people's names are made of are covered, and nothing still asks for the
// old font (a name nobody ships falls back without a word).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

const PKG = resolve(import.meta.dirname, '../..');
const indexCss = readFileSync(join(PKG, 'src/index.css'), 'utf8');

const SELF = join(PKG, 'src/__tests__/fonts.test.ts');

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

/** The files under these folders. */
const filesIn = (...dirs: string[]): string[] =>
  dirs.flatMap((dir) =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name)),
  );

/**
 * What a WOFF2 can do with its letters: the OpenType feature tags in its GSUB table (`frac`, `tnum`…). A WOFF2 is a
 * header, a list of tables (what it is, how long it is) and all the tables as one Brotli stream.
 * https://www.w3.org/TR/WOFF2/#table_dir_format
 */
function features(woff2: Buffer): string[] {
  const GLYF = 10;
  const LOCA = 11;
  const GSUB = 28;
  const OTHER = 63;
  let at = 48;
  const base128 = (): number => {
    let value = 0;
    for (;;) {
      const byte = woff2[at++]!;
      value = value * 128 + (byte & 0x7f);
      if ((byte & 0x80) === 0) return value;
    }
  };
  let before = 0;
  let gsub = -1;
  for (let left = woff2.readUInt16BE(12); left > 0; left -= 1) {
    const flags = woff2[at++]!;
    const table = flags & 0x3f;
    if (table === OTHER) at += 4;
    const plain = base128();
    // Only a rewritten table says how long it is in the stream. For glyf and loca, 3 means left as it was; for the rest, 0.
    const rewritten = flags >> 6 !== (table === GLYF || table === LOCA ? 3 : 0);
    if (table === GSUB) gsub = before;
    before += rewritten ? base128() : plain;
  }
  if (gsub < 0) return [];
  const font = brotliDecompressSync(woff2.subarray(at, at + woff2.readUInt32BE(20)));
  const list = gsub + font.readUInt16BE(gsub + 6);
  const tags = Array.from({ length: font.readUInt16BE(list) }, (_, i) => font.toString('latin1', list + 2 + i * 6, list + 6 + i * 6));
  return [...new Set(tags)];
}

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

  // Digits as wide as each other line up in a column. Asking a font that has none for them does nothing, without a word:
  // Libre Franklin has none, not even in its full release.
  it('is asked for equal-width digits only if it has them', () => {
    const latin = ['public/fonts', 'src/components/workspace/visual/fonts'].map((dir) =>
      features(readFileSync(join(PKG, dir, 'libre-franklin-latin.woff2'))),
    );
    // The file was read: it can draw fractions.
    for (const has of latin) expect(has).toContain('frac');
    if (latin.every((has) => has.includes('tnum'))) return;
    const asks = filesIn(join(PKG, 'src'), join(PKG, '../ui/src')).filter(
      (file) => file !== SELF && /\.(tsx?|js|css)$/.test(file) && /tabular-nums|\btnum\b/.test(readFileSync(file, 'utf8')),
    );
    expect(asks.map((file) => relative(PKG, file))).toEqual([]);
  });

  it('is the only font named: nothing under src or public still says the old one', () => {
    const files = filesIn(join(PKG, 'src'), join(PKG, 'public'));
    expect(files.length).toBeGreaterThan(100);
    const old = /\bInter\b|\bINTER_|\binter-(?:regular|medium|semibold|\d{3}|LICENSE)/;
    const hits = files.filter(
      (file) =>
        file !== SELF &&
        (old.test(file) || (!/\.(woff2?|ttf|png|jpe?g|ico)$/.test(file) && old.test(readFileSync(file, 'utf8')))),
    );
    expect(hits.map((file) => relative(PKG, file))).toEqual([]);
  });
});
