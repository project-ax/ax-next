// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  Button,
  ConfirmAction,
  IconButton,
  Menu,
  MenuGroup,
  MenuItem,
  MenuRadioGroup,
  MenuSub,
  StatusMark,
  Tooltip,
  type MenuProps,
} from '../index.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Radix popper measures with ResizeObserver, which jsdom lacks. jsdom also lacks PointerEvent, so fireEvent.pointerDown
// would dispatch a plain Event with no `button` and Radix's trigger would ignore it: alias it to MouseEvent (channel-web's setup does the same).
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (window as unknown as { PointerEvent: unknown }).PointerEvent ??= window.MouseEvent;
});

// Radix menus open on pointerdown (a jsdom click alone does not).
function pointerOpen(el: HTMLElement) {
  fireEvent.pointerDown(el, { button: 0, ctrlKey: false });
}

const trigger = (name = 'Options') => screen.getByRole('button', { name });

function renderMenu(props: Partial<MenuProps> = {}, items?: MenuProps['children']) {
  const onEdit = vi.fn();
  render(
    <Menu trigger={<Button>Options</Button>} {...props}>
      {/* `undefined` means the default items; an explicit `null` means none. */}
      {items === undefined ? (
        <MenuGroup>
          <MenuItem onSelect={onEdit}>Edit</MenuItem>
          <MenuItem onSelect={() => {}}>Duplicate</MenuItem>
        </MenuGroup>
      ) : (
        items
      )}
    </Menu>,
  );
  return { onEdit };
}

describe('Menu', () => {
  it('opens on pointerdown and from the keyboard; Escape returns focus to the trigger', async () => {
    renderMenu();
    const t = trigger();
    expect(t.getAttribute('aria-haspopup')).toBe('menu');
    expect(screen.queryByRole('menu')).toBeNull();
    pointerOpen(t);
    const menu = await screen.findByRole('menu');
    expect(t.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(t));

    for (const key of ['Enter', ' ', 'ArrowDown']) {
      t.focus();
      fireEvent.keyDown(t, { key });
      const m = await screen.findByRole('menu');
      fireEvent.keyDown(m, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(t));
    }
  });

  it('adds no click handler: a click alone does not open it', () => {
    renderMenu();
    fireEvent.click(trigger());
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it("an item's action runs after the menu closes, with focus on the trigger", async () => {
    let focusedInside: Element | null = null;
    let menuInside: HTMLElement | null | undefined;
    const action = vi.fn(() => {
      focusedInside = document.activeElement;
      menuInside = screen.queryByRole('menu');
    });
    renderMenu({}, (
      <MenuItem onSelect={action}>Edit</MenuItem>
    ));
    const t = trigger();
    pointerOpen(t);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    // Not synchronously: it waits for the close.
    expect(action).not.toHaveBeenCalled();
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(focusedInside).toBe(t);
    expect(menuInside).toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('a dialog opened from an item returns focus to the trigger (Review Focus 3)', async () => {
    function Harness() {
      const [confirming, setConfirming] = useState(false);
      return (
        <>
          <Menu trigger={<IconButton label="More actions" icon={Pencil} />}>
            <MenuItem icon={Trash2} tone="danger" onSelect={() => setConfirming(true)}>
              Delete task…
            </MenuItem>
          </Menu>
          <ConfirmAction
            open={confirming}
            onOpenChange={setConfirming}
            title="Delete this task?"
            confirmLabel="Delete task"
            onConfirm={() => {}}
          />
        </>
      );
    }
    render(<Harness />);
    const t = trigger('More actions');
    pointerOpen(t);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete task…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete this task?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(t));
  });

  it('works with a trigger wrapped in the package Tooltip', async () => {
    const action = vi.fn();
    render(
      <Menu
        trigger={
          <Tooltip label="Switch agent">
            <button type="button">Juniper</button>
          </Tooltip>
        }
      >
        <MenuItem onSelect={action}>Fern</MenuItem>
      </Menu>,
    );
    const t = trigger('Juniper');
    expect(t.getAttribute('aria-haspopup')).toBe('menu');
    pointerOpen(t);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Fern' }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(document.activeElement).toBe(t);
  });

  it('items render icons, leading marks, descriptions and the danger tone; current sets aria-current="true"', async () => {
    renderMenu({}, (
      <MenuGroup>
        <MenuItem icon={Pencil} onSelect={() => {}}>
          Edit
        </MenuItem>
        <MenuItem leading={<StatusMark tone="success" label="Running" />} description="Shared by Ana" current onSelect={() => {}}>
          Juniper
        </MenuItem>
        <MenuItem tone="danger" onSelect={() => {}}>
          Delete
        </MenuItem>
      </MenuGroup>
    ));
    pointerOpen(trigger());
    const edit = await screen.findByRole('menuitem', { name: 'Edit' });
    const icon = edit.querySelector('svg');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    expect(edit.getAttribute('aria-current')).toBeNull();

    // The name is every visible word, label first (label in name; `^Juniper\b` still finds it). The leading mark,
    // a state word, is the item's description.
    const juniper = screen.getByRole('menuitem', { name: 'Juniper Shared by Ana' });
    expect(screen.getByRole('menuitem', { name: /^Juniper\b/ })).toBe(juniper);
    // The item's own text keeps a space between the lines (axe's label-in-name check reads text nodes run together).
    expect(juniper.textContent).toContain('Juniper Shared by Ana');
    const lead = document.getElementById(juniper.getAttribute('aria-describedby')!)!;
    expect(within(lead).getByRole('img', { name: 'Running' })).toBeTruthy();
    expect(juniper.getAttribute('aria-current')).toBe('true');
    expect(edit.getAttribute('aria-describedby')).toBeNull();
    const desc = within(juniper).getByText('Shared by Ana');
    expect(desc.tagName).toBe('BDI');
    expect(desc.className).toMatch(/ax-break-words/);
    expect(desc.className).toMatch(/ax-text-fg-muted/);
    expect(desc.className).not.toMatch(/ax-text-fg-subtle/);

    const del = screen.getByRole('menuitem', { name: 'Delete' });
    expect(del.className).toMatch(/ax-text-status-danger/);
    expect(edit.className).not.toMatch(/ax-text-status-danger/);
  });

  it('labels are inert, isolated text (Review Focus 4)', async () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const rlo = '‮evil.exe';
    const long = 'a'.repeat(200);
    renderMenu({}, (
      <MenuGroup>
        <MenuItem onSelect={() => {}}>{hostile}</MenuItem>
        <MenuItem onSelect={() => {}}>{rlo}</MenuItem>
        <MenuItem onSelect={() => {}}>{long}</MenuItem>
        <MenuItem description={hostile} onSelect={() => {}}>
          Described
        </MenuItem>
      </MenuGroup>
    ));
    pointerOpen(trigger());
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('img')).toBeNull();
    expect(menu.querySelector('img')).toBeNull();
    const item = screen.getByRole('menuitem', { name: hostile });
    expect(item.querySelector('bdi')?.textContent).toBe(hostile);

    const evil = screen.getByRole('menuitem', { name: rlo });
    expect(evil.querySelector('bdi')?.textContent).toBe(rlo);

    const longLabel = within(screen.getByRole('menuitem', { name: long })).getByText(long);
    expect(longLabel.tagName).toBe('BDI');
    expect(longLabel.className).toMatch(/ax-break-words/);
    expect(longLabel.className).toMatch(/ax-min-w-none/);

    const described = screen.getByRole('menuitem', { name: `Described ${hostile}` });
    expect(within(described).getByText(hostile).tagName).toBe('BDI');
  });

  it('radio group: menuitemradio items with aria-checked; a pick closes the menu; with keepOpen it stays open and aria-checked moves', async () => {
    const options = [
      { value: 'light', label: 'Light' },
      { value: 'dark', label: 'Dark' },
      { value: 'system', label: 'System' },
    ] as const;
    type Theme = (typeof options)[number]['value'];
    const spy = vi.fn();
    function Harness({ keepOpen }: { keepOpen?: boolean }) {
      const [value, setValue] = useState<Theme>('light');
      return (
        <Menu trigger={<Button>Theme</Button>}>
          <MenuRadioGroup
            label="Theme"
            value={value}
            options={options}
            {...(keepOpen ? { keepOpen } : {})}
            onValueChange={(v) => {
              spy(v);
              setValue(v);
            }}
          />
        </Menu>
      );
    }
    const { unmount } = render(<Harness />);
    pointerOpen(trigger('Theme'));
    const radios = await screen.findAllByRole('menuitemradio');
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    expect(screen.getByRole('group', { name: 'Theme' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Dark' }));
    expect(spy).toHaveBeenLastCalledWith('dark');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    unmount();

    render(<Harness keepOpen />);
    pointerOpen(trigger('Theme'));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'System' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(screen.getByRole('menuitemradio', { name: 'System' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('menuitemradio', { name: 'Light' }).getAttribute('aria-checked')).toBe('false');
  });

  it('radio group: onValueChange only receives rendered values, and an unknown value checks nothing', async () => {
    const options = [
      { value: 'a', label: 'All agents' },
      { value: 'b', label: 'Juniper' },
    ];
    const spy = vi.fn();
    render(
      <Menu trigger={<Button>Filter</Button>}>
        <MenuRadioGroup label="Agent" value="gone" options={options} keepOpen onValueChange={spy} />
      </Menu>,
    );
    pointerOpen(trigger('Filter'));
    const radios = await screen.findAllByRole('menuitemradio');
    // A stored value that matches no option shows as no option, never a different one.
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'false']);
    for (const r of radios) fireEvent.click(r);
    expect(spy.mock.calls.map((c) => c[0])).toEqual(['a', 'b']);
    for (const [v] of spy.mock.calls) expect(options.map((o) => o.value)).toContain(v);
  });

  it('a submenu opens with ArrowRight and closes with ArrowLeft', async () => {
    renderMenu({}, (
      <MenuSub label="Appearance">
        <MenuItem onSelect={() => {}}>Compact</MenuItem>
      </MenuSub>
    ));
    pointerOpen(trigger());
    const sub = await screen.findByRole('menuitem', { name: 'Appearance' });
    expect(sub.getAttribute('aria-haspopup')).toBe('menu');
    sub.focus();
    fireEvent.keyDown(sub, { key: 'ArrowRight' });
    const compact = await screen.findByRole('menuitem', { name: 'Compact' });
    expect(screen.getAllByRole('menu')).toHaveLength(2);
    fireEvent.keyDown(compact, { key: 'ArrowLeft' });
    await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'Compact' })).toBeNull());
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    await waitFor(() => expect(document.activeElement).toBe(sub));
  });

  it('two groups get exactly one divider between them, and a label names its group', async () => {
    renderMenu({}, (
      <>
        <MenuGroup label="Task">
          <MenuItem onSelect={() => {}}>Edit</MenuItem>
        </MenuGroup>
        <MenuGroup>
          <MenuItem onSelect={() => {}}>Delete</MenuItem>
        </MenuGroup>
      </>
    ));
    pointerOpen(trigger());
    const menu = await screen.findByRole('menu');
    const seps = within(menu).getAllByRole('separator');
    expect(seps).toHaveLength(1);
    const groups = within(menu).getAllByRole('group');
    expect(groups).toHaveLength(2);
    // The divider sits between the two groups, not inside either.
    expect(groups[0]!.nextElementSibling).toBe(seps[0]);
    expect(seps[0]!.nextElementSibling).toBe(groups[1]);
    const named = within(menu).getByRole('group', { name: 'Task' });
    expect(named).toBe(groups[0]);
    const label = document.getElementById(named.getAttribute('aria-labelledby')!)!;
    expect(label.querySelector('bdi')?.textContent).toBe('Task');
    expect(label.className).toMatch(/ax-text-fg-muted/);
  });

  it('one group alone gets no divider; loose items next to a group get one', async () => {
    renderMenu();
    pointerOpen(trigger());
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryAllByRole('separator')).toHaveLength(0);
    cleanup();
    renderMenu({}, (
      <>
        <MenuItem onSelect={() => {}}>Open</MenuItem>
        <MenuItem onSelect={() => {}}>Rename</MenuItem>
        {false}
        <MenuGroup>
          <MenuItem onSelect={() => {}}>Delete</MenuItem>
        </MenuGroup>
      </>
    ));
    pointerOpen(trigger());
    expect(within(await screen.findByRole('menu')).getAllByRole('separator')).toHaveLength(1);
  });

  it('disabled items are aria-disabled and run nothing', async () => {
    const action = vi.fn();
    renderMenu({}, (
      <MenuItem disabled onSelect={action}>
        Duplicate
      </MenuItem>
    ));
    pointerOpen(trigger());
    const item = await screen.findByRole('menuitem', { name: 'Duplicate' });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(item);
    fireEvent.keyDown(item, { key: 'Enter' });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(action).not.toHaveBeenCalled();
  });

  it('a controlled parent can refuse to open', async () => {
    const spy = vi.fn();
    renderMenu({ open: false, onOpenChange: spy });
    pointerOpen(trigger());
    expect(spy).toHaveBeenCalledWith(true);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('a controlled parent can open it', async () => {
    renderMenu({ open: true, onOpenChange: () => {} });
    expect(await screen.findByRole('menu')).toBeTruthy();
  });

  it('a trigger that is disabled with a reason never opens', async () => {
    const spy = vi.fn();
    render(
      <Menu onOpenChange={spy} trigger={<IconButton label="More actions" icon={Pencil} disabled disabledReason="Only the owner can edit." />}>
        <MenuItem onSelect={() => {}}>Edit</MenuItem>
      </Menu>,
    );
    const t = trigger('More actions');
    expect(t.getAttribute('aria-disabled')).toBe('true');
    expect(t.getAttribute('aria-haspopup')).toBe('menu');
    pointerOpen(t);
    t.focus();
    fireEvent.keyDown(t, { key: 'Enter' });
    fireEvent.keyDown(t, { key: 'ArrowDown' });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(t);
  });

  it('header sits above the items, inert, with a divider before the items', async () => {
    renderMenu({ header: <span>ana@example.com</span> });
    pointerOpen(trigger());
    const menu = await screen.findByRole('menu');
    const header = within(menu).getByText('ana@example.com');
    expect(header.closest('[role="menuitem"]')).toBeNull();
    const first = within(menu).getAllByRole('menuitem')[0]!;
    // The header precedes the items in document order.
    expect(header.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(menu).getAllByRole('separator')).toHaveLength(1);
  });

  it('note is a muted, inert line after the items', async () => {
    renderMenu({ note: 'Managed by an admin' }, <MenuItem onSelect={() => {}}>Edit</MenuItem>);
    pointerOpen(trigger());
    const menu = await screen.findByRole('menu');
    const note = within(menu).getByText('Managed by an admin');
    expect(note.tagName).toBe('BDI');
    expect(note.className).toMatch(/ax-break-words/);
    const line = note.parentElement!;
    expect(line.className).toMatch(/ax-text-fg-muted/);
    expect(line.getAttribute('role')).toBeNull();
    expect(line.getAttribute('tabindex')).toBeNull();
    expect(note.closest('[role="menuitem"]')).toBeNull();
    const item = within(menu).getByRole('menuitem', { name: 'Edit' });
    expect(item.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a note alone (no items) still renders, opens and closes; no divider, even after a header', async () => {
    renderMenu({ note: 'From workspace defaults' }, null);
    const t = trigger();
    pointerOpen(t);
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryAllByRole('menuitem')).toHaveLength(0);
    expect(within(menu).getByText('From workspace defaults').tagName).toBe('BDI');
    expect(within(menu).queryAllByRole('separator')).toHaveLength(0);
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(t));
    cleanup();

    // The header's divider only separates it from items: with none, there is none.
    renderMenu({ header: <span>weekly-report</span>, note: 'Managed by an admin' }, null);
    pointerOpen(trigger());
    const m2 = await screen.findByRole('menu');
    expect(within(m2).getByText('weekly-report')).toBeTruthy();
    expect(within(m2).getByText('Managed by an admin')).toBeTruthy();
    expect(within(m2).queryAllByRole('menuitem')).toHaveLength(0);
    expect(within(m2).queryAllByRole('separator')).toHaveLength(0);
  });

  it('width="trigger" makes it at least as wide as the trigger; the default does not', async () => {
    renderMenu({ width: 'trigger' });
    pointerOpen(trigger());
    expect((await screen.findByRole('menu')).className).toMatch(/(^|\s)ax-min-w-trigger(\s|$)/);
    cleanup();
    renderMenu();
    pointerOpen(trigger());
    expect((await screen.findByRole('menu')).className).not.toMatch(/ax-min-w-trigger/);
  });

  it('align defaults to end and takes start', async () => {
    renderMenu();
    pointerOpen(trigger());
    expect((await screen.findByRole('menu')).getAttribute('data-align')).toBe('end');
    cleanup();
    renderMenu({ align: 'start' });
    pointerOpen(trigger());
    expect((await screen.findByRole('menu')).getAttribute('data-align')).toBe('start');
  });

  it('caps its height and scrolls', async () => {
    renderMenu();
    pointerOpen(trigger());
    const cls = (await screen.findByRole('menu')).className;
    expect(cls).toMatch(/ax-max-h-menu/);
    expect(cls).toMatch(/ax-overflow-y-auto/);
  });

  it('holds its own scroll lock while open, on the menu itself, and never touches pointer-events (AXWM-3)', async () => {
    // Never modal, so Radix gives it no lock; inside a modal Dialog the Dialog's lock would swallow its wheel and touch.
    // The scrolling itself is checked in a real browser (stories.spec.ts, components-menu--inside-drawer).
    renderMenu();
    expect(document.body.hasAttribute('data-scroll-locked')).toBe(false);
    pointerOpen(trigger());
    const menu = await screen.findByRole('menu');
    await waitFor(() => expect(document.body.hasAttribute('data-scroll-locked')).toBe(true));
    // No wrapper element: the lock's handlers and ref sit on the menu, the scroll container.
    expect(menu.parentElement?.hasAttribute('data-radix-popper-content-wrapper')).toBe(true);
    expect(document.body.style.pointerEvents).toBe('');
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await waitFor(() => expect(document.body.hasAttribute('data-scroll-locked')).toBe(false));
    expect(document.body.style.pointerEvents).toBe('');
  });

  it("warns once when the trigger isn't a button", () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { rerender } = render(
      <Menu trigger={<span tabIndex={0}>Options</span>}>
        <MenuItem onSelect={() => {}}>Edit</MenuItem>
      </Menu>,
    );
    rerender(
      <Menu trigger={<span tabIndex={0}>Options!</span>}>
        <MenuItem onSelect={() => {}}>Edit</MenuItem>
      </Menu>,
    );
    expect(err).toHaveBeenCalledTimes(1);
    expect(String(err.mock.calls[0]?.[0])).toMatch(/Menu/);
  });

  it('does not warn for a package Button, IconButton or a Tooltip-wrapped button', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <>
        <Menu trigger={<Button>A</Button>}>
          <MenuItem onSelect={() => {}}>Edit</MenuItem>
        </Menu>
        <Menu trigger={<IconButton label="B" icon={Pencil} />}>
          <MenuItem onSelect={() => {}}>Edit</MenuItem>
        </Menu>
        <Menu
          trigger={
            <Tooltip label="C">
              <button type="button">C</button>
            </Tooltip>
          }
        >
          <MenuItem onSelect={() => {}}>Edit</MenuItem>
        </Menu>
      </>,
    );
    expect(err).not.toHaveBeenCalled();
  });
});
