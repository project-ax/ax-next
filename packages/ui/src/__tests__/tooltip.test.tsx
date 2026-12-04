// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { cloneElement, createRef } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Tooltip } from '../index.js';
import { TOOLTIP_CLASS, TOOLTIP_REASON_CLASS } from '../internal/tooltip.js';


// jest-dom isn't a dependency of this package, so read the description the way the browser does: the text of each aria-describedby target.
function description(el: HTMLElement): string {
  return (el.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ')
    .trim();
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

describe('Tooltip', () => {
  it('shows its label on focus and on hover', async () => {
    const { unmount } = render(
      <Tooltip label="Needs an owner">
        <button>Go</button>
      </Tooltip>,
    );
    screen.getByRole('button', { name: 'Go' }).focus();
    expect((await screen.findByRole('tooltip')).textContent).toBe('Needs an owner');
    unmount();
    render(
      <Tooltip label="Needs an owner">
        <button>Go</button>
      </Tooltip>,
    );
    fireEvent.pointerMove(screen.getByRole('button', { name: 'Go' }), { pointerType: 'mouse' });
    expect((await screen.findByRole('tooltip')).textContent).toBe('Needs an owner');
  });

  it('describes its trigger; repeatsName does not', async () => {
    const { unmount } = render(
      <Tooltip label="Needs an owner">
        <button>Go</button>
      </Tooltip>,
    );
    const trigger = screen.getByRole('button', { name: 'Go' });
    trigger.focus();
    await screen.findByRole('tooltip');
    expect(description(trigger)).toBe('Needs an owner');
    unmount();
    render(
      <Tooltip label="Go" repeatsName>
        <button>Go</button>
      </Tooltip>,
    );
    const t2 = screen.getByRole('button', { name: 'Go' });
    t2.focus();
    await screen.findByRole('tooltip');
    expect(description(t2)).toBe('');
  });

  it("passes a wrapping trigger's props and ref through", () => {
    const spy = vi.fn();
    const ref = createRef<HTMLButtonElement>();
    render(
      cloneElement(
        <Tooltip label="x">
          <button>Go</button>
        </Tooltip>,
        { 'aria-haspopup': 'menu', onPointerDown: spy, ref } as Record<string, unknown>,
      ),
    );
    const b = screen.getByRole('button', { name: 'Go' });
    expect(b.getAttribute('aria-haspopup')).toBe('menu');
    fireEvent.pointerDown(b);
    expect(spy).toHaveBeenCalled();
    expect(ref.current).toBe(b);
  });

  it("warns once when its child can't take focus", () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const el = (
      <Tooltip label="x">
        <span>Go</span>
      </Tooltip>
    );
    const { rerender } = render(el);
    rerender(
      <Tooltip label="y">
        <span>Go</span>
      </Tooltip>,
    );
    expect(err).toHaveBeenCalledTimes(1);
  });

  it('does not warn for a link, a form control or tabIndex 0', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <>
        <Tooltip label="a">
          <a href="/x">A</a>
        </Tooltip>
        <Tooltip label="b">
          <input aria-label="b" />
        </Tooltip>
        <Tooltip label="c">
          <span tabIndex={0}>C</span>
        </Tooltip>
      </>,
    );
    expect(err).not.toHaveBeenCalled();
  });

  it('shows the label as isolated, wrapping text and renders no style on the server', async () => {
    render(
      <Tooltip label="<img src=x>">
        <button>Go</button>
      </Tooltip>,
    );
    screen.getByRole('button', { name: 'Go' }).focus();
    const tip = await screen.findByRole('tooltip');
    const bdi = tip.querySelector('bdi');
    expect(bdi?.textContent).toBe('<img src=x>');
    expect(tip.querySelector('img')).toBeNull();
    expect(bdi?.className).toMatch(/ax-break-words/);
    expect(
      renderToString(
        <Tooltip label="x">
          <button>Go</button>
        </Tooltip>,
      ),
    ).not.toContain('style=');
  });

  it('keeps every tooltip line off fg-subtle: it is under 4.5:1 for 12px text (ruling R7)', () => {
    expect(TOOLTIP_CLASS).not.toContain('ax-text-fg-subtle');
    expect(TOOLTIP_REASON_CLASS).toContain('ax-text-fg-muted');
    expect(TOOLTIP_REASON_CLASS).not.toContain('ax-text-fg-subtle');
  });
});
