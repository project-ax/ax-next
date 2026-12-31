// @vitest-environment jsdom
import { accent } from '@project-ax/ui';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import markDark from '@/assets/design/ax-mark-dark.svg?raw';
import markLight from '@/assets/design/ax-mark-light.svg?raw';
import { AxDesignMark } from '../AxDesignMark';

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-theme');
});
beforeEach(() => document.documentElement.setAttribute('data-theme', 'light'));

const classes = (el: Element | null): string[] => (el?.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);

/** The package writes a colour as `h s% l%`; an SVG file wants hex. */
function hex(hsl: string): string {
  const [h = 0, s = 0, l = 0] = hsl.split(' ').map(Number.parseFloat);
  const channel = (n: number): string => {
    const k = (n + h / 30) % 12;
    const value = l / 100 - (s / 100) * Math.min(l / 100, 1 - l / 100) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255).toString(16).padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`.toUpperCase();
}

describe('AxDesignMark', () => {
  it('is a decorative image: no name, hidden from assistive technology, no referrer', () => {
    const { container } = render(<AxDesignMark />);
    const img = container.querySelector('img');
    expect(img?.getAttribute('alt')).toBe('');
    expect(img?.getAttribute('aria-hidden')).toBe('true');
    expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer');
  });

  it('is the md size', () => {
    const { container } = render(<AxDesignMark />);
    expect(classes(container.querySelector('img'))).toContain('ax-h-avatar-md');
  });

  // The files are pictures, so they can't read a token. This is what keeps them in step with the accent.
  it.each([
    ['light', markLight, accent.light.base],
    ['dark', markDark, accent.dark.base],
  ])('draws every stroke of the %s mark in the accent', (_theme, svg, colour) => {
    const strokes = [...svg.matchAll(/\sstroke="([^"]*)"/g)].map((m) => m[1]);
    expect(strokes).toEqual([hex(colour), hex(colour)]);
  });

  it('picks the artwork for the resolved theme', () => {
    const { container, rerender } = render(<AxDesignMark />);
    const light = container.querySelector('img')?.getAttribute('src');
    document.documentElement.setAttribute('data-theme', 'dark');
    rerender(<AxDesignMark key="dark" />);
    expect(container.querySelector('img')?.getAttribute('src')).not.toBe(light);
  });
});
