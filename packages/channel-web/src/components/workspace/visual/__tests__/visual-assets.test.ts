import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  LIBRE_FRANKLIN_FONT_URL,
  VISUAL_FONT_FACE_CSS,
  VISUAL_LIBRARY_SOURCES,
  fontFaceCss,
} from '../visual-assets';

const HERE = dirname(fileURLToPath(import.meta.url));
const FONTS_DIR = join(HERE, '..', 'fonts');
const PKG_DIR = join(HERE, '..', '..', '..', '..', '..');

describe('visual assets', () => {
  it('inlines the Latin file as a WOFF2 data URL', () => {
    expect(LIBRE_FRANKLIN_FONT_URL).toMatch(/^data:font\/woff2;base64,[A-Za-z0-9+/]+=*$/);
  });

  it("keeps it a small, real WOFF2, the same bytes as the app's own", () => {
    const b = readFileSync(join(FONTS_DIR, 'libre-franklin-latin.woff2'));
    expect(b.subarray(0, 4).toString('latin1')).toBe('wOF2');
    expect(b.byteLength).toBeLessThan(40_000);
    expect(b.equals(readFileSync(join(PKG_DIR, 'public', 'fonts', 'libre-franklin-latin.woff2')))).toBe(true);
  });

  it('declares one variable face from a data URL only', () => {
    const css = fontFaceCss('data:a');
    expect(css.match(/@font-face/g)).toHaveLength(1);
    expect(css).toContain("font-family:'Libre Franklin'");
    expect(css).toContain('font-weight:100 900');
    expect(css).not.toMatch(/url\((?!data:)/);
  });

  it('builds the shipped face CSS from the inlined file', () => {
    expect(VISUAL_FONT_FACE_CSS).toBe(fontFaceCss(LIBRE_FRANKLIN_FONT_URL));
  });

  it('vendors the pinned libraries', () => {
    expect(VISUAL_LIBRARY_SOURCES[0]).toMatch(/\bChart\b/);
    expect(VISUAL_LIBRARY_SOURCES[0]!.length).toBeGreaterThan(150_000);
    expect(VISUAL_LIBRARY_SOURCES[1]).toMatch(/htmlToImage/);
    const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'));
    expect([pkg.devDependencies['chart.js'], pkg.devDependencies['html-to-image']]).toEqual([
      '4.5.1',
      '1.11.13',
    ]);
  });

  it('vendors libraries with no `<!--` or `</script` in them', () => {
    // They're inlined into a <script>. Either sequence would have to be
    // escaped there, and an escape inside a string or regex literal changes
    // what the library does. A version bump that brings one in fails here
    // instead of quietly shipping a rewritten library.
    expect(VISUAL_LIBRARY_SOURCES).toHaveLength(2);
    for (const source of VISUAL_LIBRARY_SOURCES) {
      expect(source).not.toMatch(/<!--/);
      expect(source).not.toMatch(/<\/script/i);
    }
  });
});
