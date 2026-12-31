import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { renderThemeCss } from '../theme-css.js';

const css = renderThemeCss();
const block = (opener: string): string => {
  const start = css.indexOf(opener);
  expect(start).toBeGreaterThanOrEqual(0);
  const open = start + opener.length;
  return css.slice(open, css.indexOf('}', open));
};

describe('renderThemeCss', () => {
  it('light root', () => {
    expect(css).toContain(':root {');
    expect(block(':root {')).toContain('--ax-bg-surface: 0 0% 100%;');
    expect(block(':root {')).toContain('color-scheme: light;');
  });

  it('respects explicit light', () => {
    const i = css.indexOf('@media (prefers-color-scheme: dark)');
    expect(i).toBeGreaterThanOrEqual(0);
    const after = css.slice(i);
    expect(after).toMatch(/@media \(prefers-color-scheme: dark\) \{\s+:root:not\(\[data-theme='light'\]\) \{/);
    expect(block(":root:not([data-theme='light']) {")).toContain('--ax-bg-surface: 165 12% 8%;');
  });

  it('explicit dark is byte-identical to the media block', () => {
    const norm = (b: string): string => b.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
    expect(norm(block(":root[data-theme='dark'] {"))).toBe(norm(block(":root:not([data-theme='light']) {")));
  });

  it('non-color tokens only in :root', () => {
    expect(css.split('--ax-space-lg: 16px;').length - 1).toBe(1);
    expect(css).toContain('--ax-status-danger-hover:');
    expect(css).toContain('--ax-text-body-size: 13px;');
  });

  it('a text field is 16px below md (iOS Safari zooms into a focused field under 16px), and body size from md', () => {
    expect(block(':root {')).toContain('--ax-text-body-touch-size: 16px;');
    expect(css).toMatch(/@media \(min-width: 768px\) \{\s+:root \{/);
    const md = block('@media (min-width: 768px) {\n  :root {');
    expect(md.trim()).toBe('--ax-text-body-touch-size: var(--ax-text-body-size);');
    // After the :root default, so it wins from md up.
    expect(css.indexOf('--ax-text-body-touch-size: 16px;')).toBeLessThan(css.indexOf('@media (min-width: 768px)'));
  });

  it('phone type sizes sit in one block below md, and only for the roles that differ', () => {
    const phone = css.slice(css.indexOf('@media (max-width: 767.98px)'));
    expect(phone).toContain('--ax-text-body-size: 14px;');
    expect(phone).toContain('--ax-text-heading-line: 22px;');
    expect(phone.slice(0, phone.indexOf('\n}\n'))).not.toContain('--ax-text-title-size');
    // After the wide sizes in :root, so it wins on a phone.
    expect(css.indexOf('--ax-text-body-size: 13px;')).toBeLessThan(css.indexOf('@media (max-width: 767.98px)'));
  });

  it('fill opacities differ by theme and are not colours', () => {
    expect(css).toContain('--ax-fill: 0.06;');
    expect(css).toContain('--ax-fill-hover: 0.15;');
    expect(block(':root {')).toContain('--ax-fill-hover: 0.11;');
    expect(block(":root[data-theme='dark'] {")).toContain('--ax-fill: 0.09;');
  });

  it('reduced motion zeroes the timed motion tokens', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s+:root \{/);
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    const decls = block('@media (prefers-reduced-motion: reduce) {\n  :root {');
    expect(decls).toContain('--ax-motion-fast: 0ms;');
    expect(decls).toContain('--ax-motion-base: 0ms;');
    expect(decls).not.toContain('--ax-motion-ease');
    // Last in the file, so it wins over the same-specificity :root declarations above.
    expect(css.indexOf('--ax-motion-fast: 120ms;')).toBeLessThan(css.length - reduced.length);
  });

  it('committed file is current', () => {
    const file = readFileSync(fileURLToPath(new URL('../../../theme.css', import.meta.url)), 'utf8');
    expect(file, 'run pnpm --filter @project-ax/ui gen').toBe(css);
  });
});
