// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Progress } from '../index.js';

afterEach(cleanup);

const bar = (): HTMLProgressElement => screen.getByRole('progressbar') as HTMLProgressElement;

describe('Progress', () => {
  it('is a native progressbar named by label', () => {
    render(<Progress label="Storage used" value={40} />);
    const el = screen.getByRole('progressbar', { name: 'Storage used' });
    expect(el.tagName).toBe('PROGRESS');
    expect(el.getAttribute('value')).toBe('40');
    expect(el.getAttribute('max')).toBe('100');
  });

  it('clamps', () => {
    const { rerender } = render(<Progress label="Upload" value={-5} />);
    expect(bar().getAttribute('value')).toBe('0');
    rerender(<Progress label="Upload" value={150} max={100} />);
    expect(bar().getAttribute('value')).toBe('100');
    rerender(<Progress label="Upload" value={Number.NaN} />);
    expect(bar().getAttribute('value')).toBe('0');
    rerender(<Progress label="Upload" value={Number.POSITIVE_INFINITY} />);
    expect(bar().getAttribute('value')).toBe('100');
    rerender(<Progress label="Upload" value={Number.NEGATIVE_INFINITY} />);
    expect(bar().getAttribute('value')).toBe('0');
    // The ceiling is the caller's max, not 100.
    rerender(<Progress label="Upload" value={7} max={5} />);
    expect(bar().getAttribute('value')).toBe('5');
    expect(bar().getAttribute('max')).toBe('5');
  });

  it('falls back to 100 for a max that is not a positive number', () => {
    const { rerender } = render(<Progress label="Upload" value={50} max={0} />);
    expect(bar().getAttribute('max')).toBe('100');
    expect(bar().getAttribute('value')).toBe('50');
    rerender(<Progress label="Upload" value={50} max={-3} />);
    expect(bar().getAttribute('max')).toBe('100');
    rerender(<Progress label="Upload" value={50} max={Number.NaN} />);
    expect(bar().getAttribute('max')).toBe('100');
    rerender(<Progress label="Upload" value={50} max={Number.POSITIVE_INFINITY} />);
    expect(bar().getAttribute('max')).toBe('100');
  });

  it('is never indeterminate: a bar always carries a value', () => {
    render(<Progress label="Upload" value={Number.NaN} />);
    expect(bar().hasAttribute('value')).toBe(true);
    expect(bar().position).toBe(0);
  });

  // Chrome and Safari paint the element and, over it, its track; Firefox has no track. Two see-through layers would be
  // twice as dark in the first two, so only the element has the fill.
  it('has one see-through layer behind the bar in every browser', () => {
    render(<Progress label="Upload" value={40} />);
    const fills = bar().className.split(' ').filter((c) => /^(progress-track:)?ax-bg-/.test(c));
    expect(fills).toEqual(['ax-bg-fill', 'progress-track:ax-bg-transparent']);
  });

  it('sets aria-valuetext from valueText', () => {
    const { rerender } = render(<Progress label="Storage used" value={2} max={5} valueText="2 GB of 5 GB used" />);
    expect(bar().getAttribute('aria-valuetext')).toBe('2 GB of 5 GB used');
    rerender(<Progress label="Storage used" value={2} max={5} />);
    expect(bar().hasAttribute('aria-valuetext')).toBe(false);
  });

  it('carries no inline style', () => {
    render(<Progress label="Upload" value={30} />);
    expect(bar().hasAttribute('style')).toBe(false);
  });
});
