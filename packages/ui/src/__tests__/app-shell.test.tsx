// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppShell, NavTrigger, Sidebar, type AppShellProps } from '../index.js';

afterEach(cleanup);

// The drawer's Close is an IconButton, whose Radix tooltip measures with ResizeObserver, which jsdom lacks.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

const sidebar = (
  <Sidebar label="Workspace" header={<span>Acme</span>}>
    <button type="button">Today</button>
  </Sidebar>
);

function Shell(props: Partial<AppShellProps> & { children?: ReactNode }) {
  return (
    <AppShell sidebar={sidebar} navLabel="Navigation" {...props}>
      {props.children ?? (
        <div>
          <NavTrigger label="Open navigation" />
          <button type="button">Send</button>
        </div>
      )}
    </AppShell>
  );
}

const trigger = () => screen.getByRole('button', { name: 'Open navigation' });

describe('AppShell', () => {
  it('desktop: the sidebar, then one main holding the page, and no trigger', () => {
    render(<Shell />);
    const mains = screen.getAllByRole('main');
    expect(mains).toHaveLength(1);
    const main = mains[0]!;
    const nav = screen.getByRole('navigation', { name: 'Workspace' });
    expect(screen.getByRole('complementary', { name: 'Sidebar' }).contains(nav)).toBe(true);
    expect(nav.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(main.contains(nav)).toBe(false);
    expect(main.contains(screen.getByRole('button', { name: 'Send' }))).toBe(true);
    expect(screen.queryByRole('button', { name: 'Open navigation' })).toBeNull();
    expect(document.querySelector('[data-nav-trigger]')).toBeNull();
  });

  it('NavTrigger renders nothing outside an AppShell', () => {
    const { container } = render(<NavTrigger label="Open navigation" />);
    expect(container.innerHTML).toBe('');
  });

  it('compact: no sidebar on the page; the trigger opens the drawer', () => {
    const onNavOpenChange = vi.fn();
    const { rerender } = render(<Shell compact navOpen={false} onNavOpenChange={onNavOpenChange} />);
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.getAllByRole('main')).toHaveLength(1);
    const button = trigger();
    expect(button.hasAttribute('data-nav-trigger')).toBe(true);
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    expect(onNavOpenChange).toHaveBeenLastCalledWith(true);

    rerender(<Shell compact navOpen onNavOpenChange={onNavOpenChange} />);
    const dialog = screen.getByRole('dialog', { name: 'Navigation' });
    expect(dialog.contains(screen.getByRole('navigation', { name: 'Workspace' }))).toBe(true);
    // The drawer has no description, on purpose.
    expect(dialog.hasAttribute('aria-describedby')).toBe(false);
  });

  it('Close and Escape close the drawer, and focus returns to the trigger', async () => {
    const onNavOpenChange = vi.fn();
    render(<Shell compact navOpen onNavOpenChange={onNavOpenChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onNavOpenChange).toHaveBeenLastCalledWith(false);
    cleanup();

    // Uncontrolled: navOpen omitted, Radix keeps the state.
    render(<Shell compact />);
    act(() => trigger().focus());
    fireEvent.click(trigger());
    const dialog = screen.getByRole('dialog', { name: 'Navigation' });
    // Focus moves into the modal: onto the drawer itself, so Close's tooltip doesn't open and take the first Escape.
    await waitFor(() => expect(document.activeElement).toBe(dialog));
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger()));
  });

  it('controlled: Escape and Close return focus to the trigger', async () => {
    function Controlled() {
      const [open, setOpen] = useState(false);
      return <Shell compact navOpen={open} onNavOpenChange={setOpen} />;
    }
    render(<Controlled />);
    for (const close of ['Escape', 'Close'] as const) {
      act(() => trigger().focus());
      fireEvent.click(trigger());
      const dialog = screen.getByRole('dialog', { name: 'Navigation' });
      await waitFor(() => expect(document.activeElement).toBe(dialog));
      if (close === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape' });
      else fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(trigger()));
      expect(trigger().getAttribute('aria-expanded')).toBe('false');
    }
  });

  // A page can keep another page mounted but hidden (a draft survives), each with its own trigger. Radix keeps one
  // trigger ref and the last trigger to attach wins, here the hidden one; closing must still land on the visible one.
  it.each(['Escape', 'Close'] as const)('%s returns focus to the visible trigger when a hidden page has one too', async (close) => {
    render(
      <Shell compact>
        <div>
          <NavTrigger label="Open navigation" />
        </div>
        <div hidden>
          <NavTrigger label="Open navigation" />
        </div>
      </Shell>,
    );
    const all = [...document.querySelectorAll<HTMLElement>('[data-nav-trigger]')];
    expect(all).toHaveLength(2);
    const visible = trigger();
    expect(visible).toBe(all[0]);
    act(() => visible.focus());
    fireEvent.click(visible);
    const dialog = screen.getByRole('dialog', { name: 'Navigation' });
    await waitFor(() => expect(document.activeElement).toBe(dialog));
    if (close === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape' });
    else fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(visible);
  });

  it('a press on the scrim closes the drawer', async () => {
    const onNavOpenChange = vi.fn();
    render(<Shell compact navOpen onNavOpenChange={onNavOpenChange} />);
    const dialog = screen.getByRole('dialog', { name: 'Navigation' });
    // The scrim is the drawer's sibling layer in the portal: open, outside the dialog, and not a control.
    const scrim = dialog.previousElementSibling;
    expect(scrim?.getAttribute('data-state')).toBe('open');
    expect(scrim?.contains(dialog)).toBe(false);
    expect(scrim?.matches('button, [role]')).toBe(false);
    // Radix starts listening for outside presses a tick after the layer mounts.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    fireEvent.pointerDown(scrim!);
    expect(onNavOpenChange).toHaveBeenLastCalledWith(false);
    // A press inside the drawer doesn't close it.
    onNavOpenChange.mockClear();
    fireEvent.pointerDown(screen.getByRole('navigation', { name: 'Workspace' }));
    expect(onNavOpenChange).not.toHaveBeenCalled();
  });

  it('the drawer is modal', () => {
    render(<Shell compact navOpen onNavOpenChange={() => {}} />);
    screen.getByRole('dialog', { name: 'Navigation' });
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Send', hidden: true })).toBeTruthy();
  });

  it('in the drawer a Sidebar has no aside, no collapse toggle, and never collapses', () => {
    render(
      <AppShell
        compact
        navOpen
        onNavOpenChange={() => {}}
        navLabel="Navigation"
        sidebar={
          <Sidebar label="Workspace" header={<span>Acme</span>} footer={<span>Uma</span>} collapsed onCollapsedChange={() => {}}>
            <button type="button">Today</button>
          </Sidebar>
        }
      >
        page
      </AppShell>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Navigation' });
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(document.querySelector('aside')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Hide sidebar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show sidebar' })).toBeNull();
    // Expanded despite `collapsed`: the header content renders.
    expect(dialog.contains(screen.getByText('Acme'))).toBe(true);
    expect(dialog.contains(screen.getByText('Uma'))).toBe(true);
    expect(dialog.contains(screen.getByRole('button', { name: 'Close' }))).toBe(true);
    expect(dialog.contains(screen.getByRole('navigation', { name: 'Workspace' }))).toBe(true);
  });

  it('flipping compact keeps the page mounted', () => {
    function Counter() {
      const [n, setN] = useState(0);
      return (
        <button type="button" onClick={() => setN(n + 1)}>
          Count {n}
        </button>
      );
    }
    const { rerender } = render(
      <Shell navOpen={false} onNavOpenChange={() => {}}>
        <Counter />
      </Shell>,
    );
    const button = screen.getByRole('button', { name: 'Count 0' });
    const main = screen.getByRole('main');
    fireEvent.click(button);
    fireEvent.click(button);
    for (const compact of [true, false]) {
      rerender(
        <Shell compact={compact} navOpen={false} onNavOpenChange={() => {}}>
          <Counter />
        </Shell>,
      );
      const now = screen.getByRole('button', { name: 'Count 2' });
      expect(now.isSameNode(button)).toBe(true);
      expect(screen.getByRole('main').isSameNode(main)).toBe(true);
    }
  });

  it('renders on the server: one main, no inline style; compact has the trigger and no nav', () => {
    const desktop = renderToString(<Shell />);
    const compact = renderToString(<Shell compact navOpen={false} onNavOpenChange={() => {}} />);
    for (const html of [desktop, compact]) {
      expect(html.match(/<main/g)).toHaveLength(1);
      expect(html).not.toContain('style=');
    }
    expect(desktop).toContain('<nav');
    expect(desktop).not.toContain('data-nav-trigger');
    expect(compact).toContain('data-nav-trigger');
    expect(compact).not.toContain('<nav');
  });
});

describe('AppShell: flat panels', () => {
  const tokens = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

  it('the panels are flat and touch: no gap, padding, corners or shadow', () => {
    const { container } = render(<Shell />);
    for (const el of [container.firstElementChild!, screen.getByRole('main'), screen.getByRole('complementary')]) {
      expect(el.className).not.toMatch(/ax-(gap|rounded|shadow)-/);
    }
    expect(tokens(container.firstElementChild!).filter((c) => /^ax-p[xytblr]?-/.test(c))).toEqual([]);
  });

  it('desktop: the rail tint behind, the page its own colour', () => {
    const { container } = render(<Shell />);
    expect(tokens(container.firstElementChild!)).toContain('ax-bg-canvas');
    expect(tokens(screen.getByRole('main'))).toContain('ax-bg-surface');
  });

  it('compact: the frame is the page colour, not the tint', () => {
    render(<Shell compact />);
    const frame = screen.getByRole('main').parentElement!;
    expect(tokens(frame)).toContain('ax-bg-surface');
    expect(tokens(frame)).not.toContain('ax-bg-canvas');
  });

  it('the drawer is the page colour and keeps the menu shadow', () => {
    render(<Shell compact navOpen />);
    const drawer = screen.getByRole('dialog', { name: 'Navigation' });
    expect(tokens(drawer)).toEqual(expect.arrayContaining(['ax-bg-surface', 'ax-shadow-overlay']));
  });
});
