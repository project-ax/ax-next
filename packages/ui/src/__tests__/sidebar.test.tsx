// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Sidebar } from '../index.js';

afterEach(cleanup);

// The toggle is an IconButton, whose Radix tooltip measures with ResizeObserver, which jsdom lacks.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

const classes = (el: Element | null): string[] => (el?.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);

describe('Sidebar', () => {
  it('renders an aside named Sidebar, a nav named by label, the header before and the footer after the nav, both outside it', () => {
    render(
      <Sidebar label="Workspace" header={<span>Acme</span>} footer={<span>Uma</span>}>
        <button type="button">Today</button>
      </Sidebar>,
    );
    const aside = screen.getByRole('complementary', { name: 'Sidebar' });
    expect(aside.tagName).toBe('ASIDE');
    const nav = screen.getByRole('navigation', { name: 'Workspace' });
    expect(aside.contains(nav)).toBe(true);
    expect(nav.contains(screen.getByRole('button', { name: 'Today' }))).toBe(true);

    const header = screen.getByText('Acme');
    const footer = screen.getByText('Uma');
    expect(aside.contains(header) && aside.contains(footer)).toBe(true);
    expect(nav.contains(header)).toBe(false);
    expect(nav.contains(footer)).toBe(false);
    expect(header.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(nav.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // One nav, one complementary: nothing else is a landmark.
    expect(screen.getAllByRole('navigation')).toHaveLength(1);
    expect(screen.getAllByRole('complementary')).toHaveLength(1);
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.queryByRole('banner')).toBeNull();
    expect(screen.queryByRole('contentinfo')).toBeNull();
  });

  it('the toggle says Hide sidebar, then Show sidebar, and reports the next state', () => {
    const onCollapsedChange = vi.fn();
    const { rerender } = render(
      <Sidebar label="Workspace" onCollapsedChange={onCollapsedChange}>
        x
      </Sidebar>,
    );
    const hide = screen.getByRole('button', { name: 'Hide sidebar' });
    expect(screen.getByRole('navigation', { name: 'Workspace' }).contains(hide)).toBe(false);
    fireEvent.click(hide);
    expect(onCollapsedChange).toHaveBeenLastCalledWith(true);

    rerender(
      <Sidebar label="Workspace" collapsed onCollapsedChange={onCollapsedChange}>
        x
      </Sidebar>,
    );
    expect(screen.queryByRole('button', { name: 'Hide sidebar' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show sidebar' }));
    expect(onCollapsedChange).toHaveBeenLastCalledWith(false);
    expect(onCollapsedChange).toHaveBeenCalledTimes(2);
  });

  it('the toggle keeps focus across collapse and expand (its slot in the header row never moves)', () => {
    const onCollapsedChange = vi.fn();
    const sidebar = (collapsed: boolean) => (
      <Sidebar label="Workspace" header={<span>Acme</span>} collapsed={collapsed} onCollapsedChange={onCollapsedChange}>
        x
      </Sidebar>
    );
    const { rerender } = render(sidebar(false));
    const hide = screen.getByRole('button', { name: 'Hide sidebar' });
    act(() => hide.focus());
    fireEvent.click(hide);
    rerender(sidebar(true));
    const show = screen.getByRole('button', { name: 'Show sidebar' });
    expect(document.activeElement).toBe(show);
    expect(show.isSameNode(hide)).toBe(true);
    fireEvent.click(show);
    rerender(sidebar(false));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Hide sidebar' }));
  });

  it('has no toggle without onCollapsedChange', () => {
    render(
      <Sidebar label="Settings" header={<span>Back</span>}>
        x
      </Sidebar>,
    );
    expect(screen.queryByRole('button', { name: 'Hide sidebar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show sidebar' })).toBeNull();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('collapsed hides the header content and keeps the footer', () => {
    render(
      <Sidebar label="Workspace" collapsed onCollapsedChange={() => {}} header={<span>Acme</span>} footer={<span>U</span>}>
        <button type="button">Today</button>
      </Sidebar>,
    );
    expect(screen.queryByText('Acme')).toBeNull();
    expect(screen.getByText('U')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show sidebar' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Workspace' }).contains(screen.getByRole('button', { name: 'Today' }))).toBe(true);
  });

  it('collapsed switches to the rail width', () => {
    const { rerender } = render(<Sidebar label="Workspace">x</Sidebar>);
    const aside = screen.getByRole('complementary', { name: 'Sidebar' });
    expect(classes(aside)).toContain('ax-w-sidebar');
    expect(classes(aside)).not.toContain('ax-w-sidebar-collapsed');
    rerender(
      <Sidebar label="Workspace" collapsed>
        x
      </Sidebar>,
    );
    expect(classes(aside)).toContain('ax-w-sidebar-collapsed');
    expect(classes(aside)).not.toContain('ax-w-sidebar');
  });

  it('an empty-string header or footer renders no row, so no empty padded box sits around the nav', () => {
    const { rerender } = render(
      <Sidebar label="Workspace" header="" footer="">
        x
      </Sidebar>,
    );
    const aside = screen.getByRole('complementary', { name: 'Sidebar' });
    const nav = screen.getByRole('navigation', { name: 'Workspace' });
    expect(Array.from(aside.children)).toEqual([nav]);
    // With the toggle the header row stays: it holds a control.
    rerender(
      <Sidebar label="Workspace" header="" footer="" onCollapsedChange={() => {}}>
        x
      </Sidebar>,
    );
    expect(aside.children).toHaveLength(2);
    expect(aside.firstElementChild?.contains(screen.getByRole('button', { name: 'Hide sidebar' }))).toBe(true);
    expect(aside.lastElementChild).toBe(screen.getByRole('navigation', { name: 'Workspace' }));
  });

  it('adds no headings', () => {
    render(
      <Sidebar label="Workspace" onCollapsedChange={() => {}} header={<span>Acme</span>} footer={<span>Uma</span>}>
        x
      </Sidebar>,
    );
    expect(screen.queryAllByRole('heading')).toEqual([]);
  });

  it('renders on the server with an aside and a nav, and no inline style', () => {
    for (const collapsed of [false, true]) {
      const html = renderToString(
        <Sidebar label="Workspace" collapsed={collapsed} onCollapsedChange={() => {}} header="Acme" footer="Uma">
          x
        </Sidebar>,
      );
      expect(html).toContain('<aside');
      expect(html).toContain('<nav');
      expect(html).not.toContain('style=');
    }
  });
});

describe('Sidebar: the flat rail', () => {
  it.each([false, true])('collapsed=%s: the rail tint, no corners and no shadow', (collapsed) => {
    render(
      <Sidebar label="Main" collapsed={collapsed}>
        x
      </Sidebar>,
    );
    const aside = screen.getByRole('complementary', { name: 'Sidebar' });
    expect(classes(aside)).toContain('ax-bg-canvas');
    expect(classes(aside)).not.toContain('ax-bg-surface');
    expect(aside.className).not.toMatch(/ax-(rounded|shadow)-/);
  });
});
