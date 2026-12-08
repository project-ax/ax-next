// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Image } from '../index.js';

afterEach(cleanup);

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../ui.css'), 'utf8');
const classes = (el: Element | null): string[] => (el?.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
const SRC = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22/%3E';

describe('Image', () => {
  it('always sends no referrer', () => {
    render(<Image src={SRC} alt="Logo" size="md" />);
    expect(screen.getByRole('img', { name: 'Logo' }).getAttribute('referrerpolicy')).toBe('no-referrer');
  });

  it('is decorative when alt is empty', () => {
    const { container } = render(<Image src={SRC} alt="" size="md" />);
    const img = container.querySelector('img')!;
    expect(img.getAttribute('aria-hidden')).toBe('true');
    expect(img.getAttribute('alt')).toBe('');
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('is named by alt, and is not hidden', () => {
    render(<Image src={SRC} alt="Logo" size="md" />);
    const img = screen.getByRole('img', { name: 'Logo' });
    expect(img.getAttribute('src')).toBe(SRC);
    expect(img.hasAttribute('aria-hidden')).toBe(false);
  });

  it('sizes from tokens only', () => {
    const { container, rerender } = render(<Image src={SRC} alt="Logo" size="sm" />);
    const img = (): Element => container.querySelector('img')!;
    expect(classes(img())).toEqual(expect.arrayContaining(['ax-h-avatar-sm', 'ax-w-avatar-sm']));
    rerender(<Image src={SRC} alt="Logo" size="md" />);
    expect(classes(img())).toEqual(expect.arrayContaining(['ax-h-avatar-md', 'ax-w-avatar-md']));
    rerender(<Image src={SRC} alt="Logo" size="lg" />);
    expect(classes(img())).toEqual(expect.arrayContaining(['ax-h-image-lg', 'ax-w-image-lg']));
    rerender(<Image src={SRC} alt="Logo" size="fit" />);
    expect(classes(img())).toEqual(expect.arrayContaining(['ax-max-w-full', 'ax-h-auto']));
    rerender(<Image src={SRC} alt="Logo" size="md" shape="wide" />);
    expect(classes(img())).toEqual(expect.arrayContaining(['ax-h-avatar-md', 'ax-w-auto']));
    expect(classes(img())).not.toContain('ax-w-avatar-md');
    for (const size of ['sm', 'md', 'lg', 'fit'] as const) {
      rerender(<Image src={SRC} alt="Logo" size={size} />);
      expect(img().hasAttribute('width')).toBe(false);
      expect(img().hasAttribute('height')).toBe(false);
      expect(img().hasAttribute('style')).toBe(false);
    }
  });

  it('has a generated rule for every class it can emit', () => {
    const all = [
      ...classes(render(<Image src={SRC} alt="" size="sm" />).container.querySelector('img')),
      ...classes(render(<Image src={SRC} alt="" size="md" shape="wide" invert framed />).container.querySelector('img')),
      ...classes(render(<Image src={SRC} alt="" size="lg" />).container.querySelector('img')),
      ...classes(render(<Image src={SRC} alt="" size="fit" />).container.querySelector('img')),
    ];
    for (const name of new Set(all)) {
      expect(css, name).toContain(`.${name.replace(/[^a-zA-Z0-9_-]/g, '\\$&')}`);
    }
  });

  it('inverts with classes, not a style filter', () => {
    const { container, rerender } = render(<Image src={SRC} alt="Logo" size="md" invert />);
    const img = container.querySelector('img')!;
    expect(classes(img)).toEqual(expect.arrayContaining(['ax-invert', 'ax-hue-rotate-180']));
    expect(img.hasAttribute('style')).toBe(false);
    rerender(<Image src={SRC} alt="Logo" size="md" />);
    expect(classes(container.querySelector('img'))).not.toContain('ax-invert');
  });

  it('draws its filter without the base layer: no filter variable is left unset', () => {
    // This package emits utilities only, so Tailwind's own `filter: var(--tw-blur) … var(--tw-invert) …` (each variable
    // set by a base layer that never runs) is invalid in a browser and the picture stays as it was. Each variable in the
    // rule needs a fallback, so either class works alone and both work together.
    for (const name of ['ax-invert', 'ax-hue-rotate-180']) {
      const rule = new RegExp(`\\.${name}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
      const filter = /filter:\s*([^;]*)/.exec(rule)?.[1] ?? '';
      expect(filter, name).not.toBe('');
      const vars = filter.match(/var\(--[\w-]+,?\)?/g) ?? [];
      expect(vars.length, name).toBeGreaterThan(0);
      for (const v of vars) expect(v, `${name}: ${v}`).toMatch(/,\)?$/);
    }
    expect(css).not.toMatch(/var\(--tw-blur\)/);
  });

  it('frames with a hairline border and rounded corners only when asked', () => {
    const { container, rerender } = render(<Image src={SRC} alt="Logo" size="lg" framed />);
    expect(classes(container.querySelector('img'))).toEqual(
      expect.arrayContaining(['ax-border', 'ax-border-solid', 'ax-rounded-md']),
    );
    rerender(<Image src={SRC} alt="Logo" size="lg" />);
    expect(classes(container.querySelector('img'))).not.toContain('ax-border');
  });
});
