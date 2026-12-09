// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AxDesignMark } from '../AxDesignMark';

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-theme');
});
beforeEach(() => document.documentElement.setAttribute('data-theme', 'light'));

const classes = (el: Element | null): string[] => (el?.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);

describe('AxDesignMark', () => {
  it('is a decorative image: no name, hidden from assistive technology, no referrer', () => {
    const { container } = render(<AxDesignMark />);
    const img = container.querySelector('img');
    expect(img?.getAttribute('alt')).toBe('');
    expect(img?.getAttribute('aria-hidden')).toBe('true');
    expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer');
  });

  it('is the md size by default and the sm size when small', () => {
    const { container, rerender } = render(<AxDesignMark />);
    expect(classes(container.querySelector('img'))).toContain('ax-h-avatar-md');
    rerender(<AxDesignMark small />);
    expect(classes(container.querySelector('img'))).toContain('ax-h-avatar-sm');
  });

  it('picks the artwork for the resolved theme', () => {
    const { container, rerender } = render(<AxDesignMark />);
    const light = container.querySelector('img')?.getAttribute('src');
    document.documentElement.setAttribute('data-theme', 'dark');
    rerender(<AxDesignMark key="dark" />);
    expect(container.querySelector('img')?.getAttribute('src')).not.toBe(light);
  });
});
