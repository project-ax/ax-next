// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { StatusBadge, StatusMark, type StatusTone } from '../index.js';

afterEach(cleanup);

const TONES: StatusTone[] = ['neutral', 'info', 'success', 'warning', 'danger'];
const fill = (el: Element): string | undefined => el.className.split(' ').find((c) => c.startsWith('ax-bg-'));

describe('StatusMark', () => {
  it('renders a distinct shape per tone (5 different data-shape values)', () => {
    const shapes = TONES.map((tone) => {
      const { container, unmount } = render(<StatusMark tone={tone} />);
      const shape = container.querySelector('[data-shape]')?.getAttribute('data-shape');
      unmount();
      return shape;
    });
    expect(new Set(shapes).size).toBe(5);
    expect(shapes[TONES.indexOf('warning')]).toBe('diamond');
  });

  it('is aria-hidden without label, role=img with label', () => {
    const { container, unmount } = render(<StatusMark tone="warning" />);
    expect(container.querySelector('[data-shape]')?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('img')).toBeNull();
    unmount();
    render(<StatusMark tone="warning" label="Waiting on you" />);
    const img = screen.getByRole('img', { name: 'Waiting on you' });
    expect(img.getAttribute('aria-hidden')).toBeNull();
    expect(img.getAttribute('data-shape')).toBe('diamond');
  });
});

describe('StatusBadge', () => {
  const badgeFill = (tone: StatusTone): string | undefined => {
    const { container, unmount } = render(<StatusBadge tone={tone}>x</StatusBadge>);
    const f = fill(container.firstElementChild as Element);
    unmount();
    return f;
  };

  it('only warning and danger have a fill, each its own', () => {
    for (const tone of ['neutral', 'info', 'success'] as const) expect(badgeFill(tone), tone).toBeUndefined();
    expect(badgeFill('warning')).toBe('ax-bg-status-warning-soft');
    expect(badgeFill('danger')).toBe('ax-bg-status-danger-soft');
  });

  it('a quiet badge is muted words', () => {
    for (const tone of ['neutral', 'info', 'success'] as const) {
      const { container, unmount } = render(<StatusBadge tone={tone}>x</StatusBadge>);
      expect(container.firstElementChild!.className.split(' '), tone).toContain('ax-text-fg-muted');
      unmount();
    }
  });

  // With no fill to pad, its words line up with what is above and below. The room at the end is for what follows it.
  it.each(['sm', 'md'] as const)('a quiet %s badge starts at its edge; one with a fill pads both sides', (size) => {
    const sides = (tone: StatusTone) => {
      const { container, unmount } = render(<StatusBadge tone={tone} size={size}>x</StatusBadge>);
      const found = container.firstElementChild!.className.split(' ').filter((c) => /^ax-p[xselr]-/.test(c));
      unmount();
      return found;
    };
    for (const tone of ['neutral', 'info', 'success'] as const) expect(sides(tone), tone).toEqual(['ax-pe-xs']);
    for (const tone of ['warning', 'danger'] as const) expect(sides(tone), tone).toEqual([size === 'sm' ? 'ax-px-sm' : 'ax-px-md']);
  });

  it('dot renders a StatusMark of the same tone, and none by default', () => {
    const { container, unmount } = render(
      <StatusBadge tone="warning" dot>
        Waiting
      </StatusBadge>,
    );
    expect(container.querySelector('[data-shape="diamond"]')).toBeTruthy();
    unmount();
    const r = render(<StatusBadge tone="warning">Waiting</StatusBadge>);
    expect(r.container.querySelector('[data-shape]')).toBeNull();
  });

  it('long badge text truncates (has truncation class + title)', () => {
    const long = 'A very long status label '.repeat(8).trim();
    render(<StatusBadge tone="info">{long}</StatusBadge>);
    const text = screen.getByText(long);
    // The badge itself caps at its container (nowrap text would otherwise force it wider than 390px).
    expect(text.parentElement?.className).toContain('ax-max-w-full');
    expect(text.parentElement?.className).toContain('ax-box-border');
    expect(text.className).toContain('ax-truncate');
    expect(text.getAttribute('title')).toBe(long);
  });

  it('sizes differ', () => {
    const a = render(<StatusBadge tone="info" size="sm">x</StatusBadge>).container.innerHTML;
    cleanup();
    const b = render(<StatusBadge tone="info" size="md">x</StatusBadge>).container.innerHTML;
    expect(a).not.toBe(b);
  });
});

describe('SSR', () => {
  it('renders every tone without inline style or window access', () => {
    for (const tone of TONES) {
      const html = renderToString(
        <StatusBadge tone={tone} dot size="sm">
          x
        </StatusBadge>,
      );
      expect(html).toContain('data-shape');
      expect(html).not.toContain('style=');
      expect(renderToString(<StatusMark tone={tone} label="x" />)).toContain('role="img"');
    }
  });
});
