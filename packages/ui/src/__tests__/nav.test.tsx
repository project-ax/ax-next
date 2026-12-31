// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { CalendarCheck, EllipsisVertical, ListTodo, MessageSquarePlus } from 'lucide-react';
import { createRef, useState, type MouseEvent, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppShell, IconButton, Menu, MenuItem, NavItem, NavSection, Sidebar, type NavItemProps } from '../index.js';

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// The rail's tooltip and the trailing IconButton are Radix tooltips, which measure with ResizeObserver; jsdom lacks it.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

const classes = (el: Element | null): string[] => (el?.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
const noop = () => {};
// What carries a row's fill: the whole row, or in the rail its square button.
const lit = (button: HTMLElement, collapsed: boolean): HTMLElement => (collapsed ? button : button.closest('li')!);
// 80 characters, as in the LongLabel story.
const LONG = 'Quarterly finance export for the leadership offsite, final version three, signed';
const WAITING = { count: 2, label: 'waiting on you' };

// Focusable elements in document order (no positive tabindex anywhere), which is the Tab order.
function tabOrder(root: HTMLElement): HTMLElement[] {
  const all = Array.from(root.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]'));
  return all.filter((el) => !(el as HTMLButtonElement).disabled && el.getAttribute('tabindex') !== '-1');
}

const options = (label: string) => <IconButton label={`Options for ${label}`} icon={EllipsisVertical} size="sm" />;

// A workspace-like sidebar: a hidden-label section of destinations, then a labelled chat list with row menus.
function Workspace({ collapsed = false, current = 'Today', onSelect = noop }: { collapsed?: boolean; current?: string; onSelect?: NavItemProps['onSelect'] }) {
  return (
    <Sidebar label="Workspace" collapsed={collapsed}>
      <NavSection label="All agents" hideLabel>
        <NavItem label="Today" icon={CalendarCheck} current={current === 'Today'} attention={WAITING} onSelect={onSelect} />
        <NavItem label="Tasks" icon={ListTodo} current={current === 'Tasks'} onSelect={onSelect} />
      </NavSection>
      <NavSection label="Chats" density="compact" fill>
        {['Quarterly planning', 'Invoice follow-ups'].map((t) => (
          <NavItem key={t} label={t} icon={MessageSquarePlus} current={current === t} onSelect={onSelect} trailing={options(t)} />
        ))}
      </NavSection>
    </Sidebar>
  );
}

function Administration({ initiallyOpen, inSidebar = true }: { initiallyOpen: boolean; inSidebar?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const section = (
    <NavSection label="Administration" collapsible={{ open, onOpenChange: setOpen }}>
      <NavItem label="Connectors" onSelect={noop} />
      <NavItem label="Models" onSelect={noop} />
    </NavSection>
  );
  return inSidebar ? <Sidebar label="Settings">{section}</Sidebar> : section;
}

describe('NavSection', () => {
  it('inside a Sidebar a NavSection is a named list, not a landmark', () => {
    render(<Workspace />);
    const navs = screen.getAllByRole('navigation');
    expect(navs).toHaveLength(1);
    expect(navs[0]).toBe(screen.getByRole('navigation', { name: 'Workspace' }));
    const chats = screen.getByRole('list', { name: 'Chats' });
    expect(chats.tagName).toBe('UL');
    expect(chats.getAttribute('role')).toBe('list');
    expect(within(chats).getAllByRole('listitem').map((li) => li.tagName)).toEqual(['LI', 'LI']);
    expect(within(screen.getByRole('list', { name: 'All agents' })).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('on its own a NavSection is a nav landmark named by its label', () => {
    render(
      <NavSection label="Settings sections">
        <NavItem label="General" onSelect={noop} />
        <NavItem label="Sharing" onSelect={noop} />
      </NavSection>,
    );
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    const list = within(nav).getByRole('list');
    // The nav carries the name; the list inside it is unnamed.
    expect(list.hasAttribute('aria-label')).toBe(false);
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  });

  it('the label shows unless hideLabel, and is never a heading', () => {
    const { unmount } = render(<Workspace />);
    expect(screen.getByText('Chats')).toBeTruthy();
    // Hidden, but the list keeps its name.
    expect(screen.queryByText('All agents')).toBeNull();
    expect(screen.getByRole('list', { name: 'All agents' })).toBeTruthy();
    expect(screen.queryAllByRole('heading')).toEqual([]);
    unmount();

    for (const hideLabel of [false, true]) {
      const view = render(
        <NavSection label="Settings sections" hideLabel={hideLabel}>
          <NavItem label="General" onSelect={noop} />
        </NavSection>,
      );
      expect(screen.queryByText('Settings sections') === null).toBe(hideLabel);
      expect(screen.getByRole('navigation', { name: 'Settings sections' })).toBeTruthy();
      expect(screen.queryAllByRole('heading')).toEqual([]);
      view.unmount();
    }
  });

  it('collapsible: a button named by the label toggles the list, and closed items are out of the tree', () => {
    for (const inSidebar of [true, false]) {
      const view = render(<Administration initiallyOpen={false} inSidebar={inSidebar} />);
      const toggle = screen.getByRole('button', { name: 'Administration' });
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(toggle.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
      expect(screen.queryByRole('button', { name: 'Connectors' })).toBeNull();
      expect(screen.queryAllByRole('listitem')).toHaveLength(0);

      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      const list = inSidebar ? screen.getByRole('list', { name: 'Administration' }) : screen.getByRole('list');
      expect(within(list).getAllByRole('button').map((b) => b.textContent)).toEqual(['Connectors', 'Models']);
      expect(toggle.getAttribute('aria-controls')).toBe(list.id);
      // Inside a Sidebar there is still only the Sidebar's nav; on its own the section is its own nav.
      expect(screen.getAllByRole('navigation')).toHaveLength(1);
      expect(screen.queryAllByRole('heading')).toEqual([]);

      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByRole('button', { name: 'Connectors' })).toBeNull();
      view.unmount();
    }
  });

  it('collapsible is controlled: the caller owns open', () => {
    const onOpenChange = vi.fn();
    render(
      <NavSection label="Administration" collapsible={{ open: false, onOpenChange }}>
        <NavItem label="Connectors" onSelect={noop} />
      </NavSection>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Administration' }));
    expect(onOpenChange).toHaveBeenCalledWith(true);
    // The caller didn't open it, so it stays shut.
    expect(screen.getByRole('button', { name: 'Administration' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Connectors' })).toBeNull();
  });

  it('fill, inside a Sidebar only: the section takes the free height and its list scrolls', () => {
    const { unmount } = render(<Workspace />);
    const chats = screen.getByRole('list', { name: 'Chats' });
    expect(classes(chats.parentElement)).toEqual(expect.arrayContaining(['ax-flex-1', 'ax-min-h-none']));
    expect(classes(chats)).toEqual(expect.arrayContaining(['ax-overflow-y-auto', 'ax-min-h-none', 'ax-flex-1']));
    // Without fill the list doesn't scroll on its own.
    expect(classes(screen.getByRole('list', { name: 'All agents' }))).not.toContain('ax-overflow-y-auto');
    unmount();

    render(
      <NavSection label="Settings sections" fill>
        <NavItem label="General" onSelect={noop} />
      </NavSection>,
    );
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(classes(nav)).not.toContain('ax-flex-1');
    expect(classes(within(nav).getByRole('list'))).not.toContain('ax-overflow-y-auto');
  });

  // jsdom can't measure, so the heights are pinned as classes (the S4 precedent): 34px comfortable and 28px compact at
  // md+, and the 44px touch floor below md in both.
  it('density: 34px comfortable and 28px compact rows at md+, 44px below md', () => {
    render(<Workspace />);
    const today = classes(screen.getByRole('button', { name: 'Today 2 waiting on you' }));
    const chat = classes(screen.getByRole('button', { name: 'Quarterly planning' }));
    expect(today).toEqual(expect.arrayContaining(['ax-h-row', 'ax-min-h-touch', 'md:ax-min-h-none']));
    expect(chat).toEqual(expect.arrayContaining(['ax-h-control-sm', 'ax-min-h-touch', 'md:ax-min-h-none']));
    expect(today).not.toContain('ax-h-control-sm');
    expect(chat).not.toContain('ax-h-row');
  });

  it('rows have no dividers', () => {
    render(<Workspace />);
    for (const list of screen.getAllByRole('list')) {
      expect(classes(list).filter((c) => c.startsWith('ax-divide'))).toEqual([]);
      for (const li of within(list).getAllByRole('listitem')) expect(classes(li).filter((c) => /^ax-border-[tblrxy]/.test(c))).toEqual([]);
    }
  });
});

describe('NavItem', () => {
  it('is one li holding a button, then its trailing control outside the button', () => {
    render(<Workspace />);
    const button = screen.getByRole('button', { name: 'Quarterly planning' });
    expect(button.tagName).toBe('BUTTON');
    expect(button.getAttribute('type')).toBe('button');
    const li = button.parentElement!;
    expect(li.tagName).toBe('LI');
    const menu = screen.getByRole('button', { name: 'Options for Quarterly planning' });
    expect(li.contains(menu)).toBe(true);
    expect(button.contains(menu)).toBe(false);
  });

  it('only the current item carries aria-current="page"', () => {
    render(<Workspace current="Invoice follow-ups" />);
    const current = screen.getByRole('button', { name: 'Invoice follow-ups' });
    expect(current.getAttribute('aria-current')).toBe('page');
    for (const name of ['Today 2 waiting on you', 'Tasks', 'Quarterly planning']) {
      expect(screen.getByRole('button', { name }).hasAttribute('aria-current')).toBe(false);
    }
    expect(document.querySelectorAll('[aria-current]')).toHaveLength(1);
  });

  it('current is one style in both rail states', () => {
    for (const collapsed of [false, true]) {
      const view = render(<Workspace collapsed={collapsed} current="Tasks" />);
      const tasks = screen.getByRole('button', { name: 'Tasks' });
      expect(classes(tasks)).toEqual(expect.arrayContaining(['ax-text-fg', 'ax-text-body-strong']));
      expect(classes(lit(tasks, collapsed))).toContain('ax-bg-selected');
      expect(tasks.className).not.toMatch(/accent|action/);
      const other = screen.getByRole('button', { name: 'Today 2 waiting on you' });
      expect(classes(lit(other, collapsed))).not.toContain('ax-bg-selected');
      expect(`${other.className} ${lit(other, collapsed).className}`).not.toMatch(/accent|outline-system-text/);
      expect(classes(other)).toEqual(expect.arrayContaining(['ax-text-fg', 'ax-text-body']));
      expect(classes(lit(other, collapsed))).toContain('hover:ax-bg-hover');
      // The focus ring is drawn inside the row, so a scrolling section can't clip it.
      expect(classes(tasks)).toContain(collapsed ? 'focus-visible:ax-outline-offset-inset' : 'focus-visible:after:ax-outline-offset-inset');
      view.unmount();
    }
  });

  // The row is what is lit and what is pressed, up to its end; the control there is on top of it.
  it('a row with a trailing control is lit and pressed as a whole, under the control', () => {
    render(<Workspace current="Quarterly planning" />);
    const chat = screen.getByRole('button', { name: 'Quarterly planning' });
    const row = chat.closest('li')!;
    expect(classes(row)).toEqual(expect.arrayContaining(['ax-bg-selected', 'ax-relative', 'ax-isolate']));
    expect(classes(chat)).toEqual(expect.arrayContaining(['ax-bg-transparent', 'after:ax-absolute', 'after:ax-inset-none']));
    expect(classes(chat)).not.toContain('ax-relative');
    const slot = screen.getByRole('button', { name: 'Options for Quarterly planning' }).parentElement;
    expect(classes(slot)).toEqual(expect.arrayContaining(['ax-relative', 'ax-z-10']));
  });

  it('a disabled row is not lit when pointed at', () => {
    for (const collapsed of [false, true]) {
      const view = render(
        <Sidebar label="Workspace" collapsed={collapsed}>
          <NavSection label="All agents" hideLabel>
            <NavItem label="Tasks" icon={ListTodo} onSelect={noop} disabled />
          </NavSection>
        </Sidebar>,
      );
      const tasks = screen.getByRole('button', { name: 'Tasks' });
      expect(`${tasks.className} ${tasks.closest('li')!.className}`).not.toContain('hover:');
      view.unmount();
    }
  });

  // High contrast drops backgrounds, so the current row needs a mark that isn't one. Not in the highlight colour: that
  // is what the focus ring is drawn in there, so the two would be the same.
  it.each([false, true])('collapsed=%s: high contrast outlines the current item, and keeps its focus ring', (collapsed) => {
    render(<Workspace collapsed={collapsed} current="Tasks" />);
    const current = screen.getByRole('button', { name: 'Tasks' });
    expect(current.getAttribute('aria-current')).toBe('page');
    // Both on one box, so the ring takes the outline's place: the square in the rail, the click layer in the column.
    expect(classes(current)).toEqual(
      expect.arrayContaining(
        collapsed
          ? ['forced-colors:ax-outline', 'forced-colors:ax-outline-system-text', 'focus-visible:ax-outline-line-ring']
          : [
              'forced-colors:after:ax-outline',
              'forced-colors:after:ax-outline-system-text',
              'focus-visible:after:ax-outline-line-ring',
              'forced-colors:focus-visible:after:ax-outline-system-highlight',
            ],
      ),
    );
    expect(classes(current)).not.toContain(`forced-colors:${collapsed ? '' : 'after:'}ax-outline-system-highlight`);
  });

  it('onSelect receives the click event; disabled blocks it; ref reaches the button', () => {
    for (const collapsed of [false, true]) {
      let seen: EventTarget | null = null;
      const onSelect = vi.fn((event: MouseEvent<HTMLButtonElement>) => {
        seen = event.currentTarget;
      });
      const blocked = vi.fn();
      const ref = createRef<HTMLButtonElement>();
      const view = render(
        <Sidebar label="Workspace" collapsed={collapsed}>
          <NavSection label="All agents" hideLabel>
            <NavItem label="Today" icon={CalendarCheck} onSelect={onSelect} ref={ref} />
            <NavItem label="Tasks" icon={ListTodo} onSelect={blocked} disabled />
          </NavSection>
        </Sidebar>,
      );
      const today = screen.getByRole('button', { name: 'Today' });
      fireEvent.click(today);
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(seen).toBe(today);
      expect(ref.current).toBe(today);
      const tasks = screen.getByRole('button', { name: 'Tasks' });
      expect((tasks as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(tasks);
      expect(blocked).not.toHaveBeenCalled();
      view.unmount();
    }
  });

  it('attention: a warning count after the label, in the name, and a diamond in both rail states', () => {
    for (const collapsed of [false, true]) {
      const view = render(<Workspace collapsed={collapsed} />);
      const today = screen.getByRole('button', { name: 'Today 2 waiting on you' });
      expect(today.querySelector('svg[data-shape="diamond"][data-tone="warning"]')).not.toBeNull();
      if (!collapsed) {
        // The visible "Today 2" starts the name (WCAG 2.5.3). The row's text has to say so too: without a space between
        // label and badge it reads "Today2", which isn't in the name (axe's label-content-name-mismatch).
        expect(within(today).getByText('2')).toBeTruthy();
        expect(today.textContent).toBe('Today 2');
        expect(today.getAttribute('aria-label')!.startsWith(today.textContent!)).toBe(true);
      }
      view.unmount();
    }
    for (const collapsed of [false, true]) {
      const view = render(
        <Sidebar label="Workspace" collapsed={collapsed}>
          <NavSection label="All agents" hideLabel>
            <NavItem label="Today" icon={CalendarCheck} attention={{ count: 0, label: 'waiting on you' }} onSelect={noop} />
          </NavSection>
        </Sidebar>,
      );
      const today = screen.getByRole('button', { name: 'Today' });
      expect(today.querySelector('svg[data-shape]')).toBeNull();
      expect(within(today).queryByText('0')).toBeNull();
      view.unmount();
    }
  });

  it('trailing never selects; Tab goes row, its trailing control, then the next row', () => {
    const onSelect = vi.fn();
    const onOptions = vi.fn();
    const { container } = render(
      <NavSection label="Chats">
        <NavItem label="Plan" onSelect={onSelect} trailing={<IconButton label="Options for Plan" icon={EllipsisVertical} onClick={onOptions} />} />
        <NavItem label="Budget" onSelect={onSelect} />
      </NavSection>,
    );
    const menu = screen.getByRole('button', { name: 'Options for Plan' });
    fireEvent.click(menu);
    fireEvent.keyDown(menu, { key: 'Enter' });
    expect(onOptions).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
    expect(container.querySelector('[tabindex]:not([tabindex="0"]):not([tabindex="-1"])')).toBeNull();
    expect(tabOrder(container).map((el) => el.getAttribute('aria-label') ?? el.textContent)).toEqual(['Plan', 'Options for Plan', 'Budget']);
  });

  // Mobile-first, pinned as classes (jsdom can't hover or measure; stories.spec.ts checks the real reveal): shown below
  // md; at md+ transparent until the row is hovered, focus is within it, or it holds an open menu.
  it('trailing: always shown below md, revealed at md+ by hover, focus within the row, or an open menu', () => {
    render(<Workspace />);
    const menu = screen.getByRole('button', { name: 'Options for Quarterly planning' });
    const li = menu.closest('li');
    const slot = classes(menu.parentElement);
    expect(classes(li)).toContain('ax-group');
    expect(slot).toEqual(
      expect.arrayContaining(['md:ax-opacity-0', 'md:group-hover:ax-opacity-100', 'md:group-focus-within:ax-opacity-100', 'md:open-within:ax-opacity-100']),
    );
    // Nothing hides it below md.
    expect(slot.filter((c) => !c.startsWith('md:'))).not.toContain('ax-opacity-0');
  });

  it('trailing: a package Menu marks its IconButton trigger data-state="open" while open, which open-within reads', () => {
    (window as unknown as { PointerEvent: unknown }).PointerEvent ??= window.MouseEvent;
    render(
      <NavSection label="Chats">
        <NavItem
          label="Plan"
          onSelect={noop}
          trailing={
            <Menu trigger={<IconButton label="Options for Plan" icon={EllipsisVertical} size="sm" />}>
              <MenuItem onSelect={noop}>Rename</MenuItem>
            </Menu>
          }
        />
      </NavSection>,
    );
    const trigger = screen.getByRole('button', { name: 'Options for Plan' });
    // The trigger also carries the IconButton's tooltip; the menu's state must win the shared data-state.
    expect(trigger.getAttribute('data-state')).not.toBe('open');
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(trigger.getAttribute('data-state')).toBe('open');
  });

  it('collapsed Sidebar: icon-only named buttons, no trailing, no section labels', () => {
    render(<Workspace collapsed />);
    const buttons = within(screen.getByRole('navigation', { name: 'Workspace' })).getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Today 2 waiting on you', 'Tasks', 'Quarterly planning', 'Invoice follow-ups']);
    for (const b of buttons) {
      expect(b.textContent).toBe('');
      expect(b.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
      expect(classes(b)).toEqual(expect.arrayContaining(['ax-h-control-md', 'ax-w-control-md']));
    }
    expect(screen.queryByRole('button', { name: /^Options for/ })).toBeNull();
    expect(screen.queryByText('Chats')).toBeNull();
    expect(screen.getByRole('list', { name: 'Chats' })).toBeTruthy();
  });

  it('collapsed Sidebar: the tooltip shows the label on focus and is not read again as a description', async () => {
    render(<Workspace collapsed />);
    const today = screen.getByRole('button', { name: 'Today 2 waiting on you' });
    today.focus();
    expect((await screen.findByRole('tooltip')).textContent).toBe('Today');
    // The name already starts with the label (said once).
    expect(today.getAttribute('aria-describedby')).toBeNull();
  });

  it('collapsed Sidebar: a missing icon logs once in development, and it still renders', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const view = (collapsed: boolean) => (
      <Sidebar label="Workspace" collapsed={collapsed}>
        <NavSection label="All agents" hideLabel>
          <NavItem label="Today" onSelect={noop} />
        </NavSection>
      </Sidebar>
    );
    const { rerender } = render(view(true));
    rerender(view(false));
    rerender(view(true));
    expect(err).toHaveBeenCalledTimes(1);
    expect(err).toHaveBeenCalledWith('NavItem: a collapsed Sidebar shows icons only — give "Today" an icon.');
    expect(screen.getByRole('button', { name: 'Today' })).toBeTruthy();
  });

  it('collapsed Sidebar: a missing icon stays silent in production, and expanded rows never log', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <Sidebar label="Workspace">
        <NavSection label="All agents" hideLabel>
          <NavItem label="Today" onSelect={noop} />
        </NavSection>
      </Sidebar>,
    );
    expect(err).not.toHaveBeenCalled();
    cleanup();
    vi.stubEnv('NODE_ENV', 'production');
    render(
      <Sidebar label="Workspace" collapsed>
        <NavSection label="All agents" hideLabel>
          <NavItem label="Today" onSelect={noop} />
        </NavSection>
      </Sidebar>,
    );
    expect(err).not.toHaveBeenCalled();
  });

  it('a long label truncates with its full text in title', () => {
    render(
      <NavSection label="Chats">
        <NavItem label={LONG} current onSelect={noop} trailing={options(LONG)} />
      </NavSection>,
    );
    const button = screen.getByRole('button', { name: LONG });
    const label = within(button).getByTitle(LONG);
    expect(label.textContent).toBe(LONG);
    expect(classes(label)).toEqual(expect.arrayContaining(['ax-truncate', 'ax-min-w-none']));
    // The button can shrink below its content, so the trailing control keeps its size.
    expect(classes(button)).toEqual(expect.arrayContaining(['ax-min-w-none', 'ax-flex-1']));
  });

  // Labels are untrusted (chat titles, agent-written file names): React text only, never markup.
  it('labels are text', () => {
    const evil = '<img src=x onerror=alert(1)>';
    for (const collapsed of [false, true]) {
      const { container, unmount } = render(
        <Sidebar label="Workspace" collapsed={collapsed}>
          <NavSection label="Chats">
            <NavItem label={evil} icon={MessageSquarePlus} attention={WAITING} onSelect={noop} trailing={options(evil)} />
          </NavSection>
        </Sidebar>,
      );
      expect(container.querySelector('img')).toBeNull();
      const button = screen.getByRole('button', { name: `${evil} 2 waiting on you` });
      if (!collapsed) {
        expect(within(button).getByText(evil)).toBeTruthy();
        expect(within(button).getByTitle(evil)).toBeTruthy();
      }
      unmount();
    }
  });

  it('adds no headings', () => {
    render(
      <>
        <Workspace />
        <Administration initiallyOpen />
        <NavSection label="Settings sections">
          <NavItem label="General" onSelect={noop} />
        </NavSection>
      </>,
    );
    expect(screen.queryAllByRole('heading')).toEqual([]);
  });

  it("in AppShell's drawer the rows are never the rail, even for a collapsed Sidebar", () => {
    render(
      <AppShell compact navOpen onNavOpenChange={noop} navLabel="Navigation" sidebar={<Workspace collapsed />}>
        page
      </AppShell>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Navigation' });
    expect(within(dialog).getByText('Chats')).toBeTruthy();
    expect(within(dialog).getByTitle('Quarterly planning').textContent).toBe('Quarterly planning');
    expect(within(dialog).getByRole('button', { name: 'Options for Quarterly planning' })).toBeTruthy();
    expect(within(dialog).getByText('2')).toBeTruthy();
  });
});

describe('Nav SSR', () => {
  it('renders on the server with no inline style: an open collapsible, a collapsed Sidebar', () => {
    const page = (node: ReactNode) => renderToString(<>{node}</>);
    const open = page(
      <Sidebar label="Settings">
        <NavSection label="Administration" collapsible={{ open: true, onOpenChange: noop }}>
          <NavItem label="Connectors" current attention={WAITING} onSelect={noop} trailing={options('Connectors')} />
        </NavSection>
      </Sidebar>,
    );
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain('aria-current="page"');
    expect(open).toContain('Connectors');
    const rail = page(<Workspace collapsed />);
    expect(rail).toContain('aria-label="Today 2 waiting on you"');
    expect(rail).toContain('data-shape="diamond"');
    const standalone = page(
      <NavSection label="Settings sections" density="compact">
        <NavItem label="General" icon={ListTodo} onSelect={noop} />
      </NavSection>,
    );
    expect(standalone).toContain('<nav');
    for (const html of [open, rail, standalone]) {
      expect(html).toMatch(/<ul[^>]*\srole="list"/);
      expect(html).not.toContain('style=');
    }
  });
});

describe('NavSection toggle', () => {
  it('pointed at, it takes the same fill as a row', () => {
    render(
      <NavSection label="Chats" collapsible={{ open: true, onOpenChange: noop }}>
        <NavItem label="One" onSelect={noop} />
      </NavSection>,
    );
    const toggle = screen.getByRole('button', { name: 'Chats' });
    expect(classes(toggle)).toContain('hover:ax-bg-hover');
    expect(classes(toggle)).not.toContain('hover:ax-bg-muted');
  });
});
