// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { Check, Zap } from 'lucide-react';
import { afterEach, describe, expect, it } from 'vitest';
import { Icon } from '../index.js';

afterEach(cleanup);

describe('Icon', () => {
  it('is decorative without a label: hidden from a screen reader', () => {
    const { container, queryByRole } = render(<Icon icon={Zap} />);
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.hasAttribute('role')).toBe(false);
    expect(queryByRole('img')).toBeNull();
  });

  it('is an image named by its label', () => {
    const { getByRole } = render(<Icon icon={Check} label="Allowed" />);
    expect(getByRole('img', { name: 'Allowed' })).toBeTruthy();
  });

  it('takes its colour from the tone; no tone, no colour class', () => {
    const cls = (tone?: 'accent' | 'warning') =>
      render(<Icon icon={Check} tone={tone} />).container.querySelector('svg')!.getAttribute('class')!;
    expect(cls('accent')).toContain('ax-text-accent');
    expect(cls('warning')).toContain('ax-text-status-warning');
    expect(cls()).not.toMatch(/ax-text-/);
  });

  it('is the one size and not focusable, whatever the glyph defaults to', () => {
    const svg = render(<Icon icon={Check} />).container.querySelector('svg')!;
    expect(svg.getAttribute('class')).toContain('ax-h-md');
    expect(svg.getAttribute('class')).toContain('ax-w-md');
    expect(svg.getAttribute('focusable')).toBe('false');
  });
});
