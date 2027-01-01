// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AppShell, Button, Combobox, FormDialog, List, ListRow, Menu, MenuItem, Popover, Sidebar, toast, ToastRegion, Tooltip, WorkspacePage } from '../index.js';

afterEach(() => {
  act(() => toast.dismissAll());
  cleanup();
});

// Radix's popper measures with ResizeObserver, and cmdk scrolls its item into view; jsdom has neither.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
});

const classes = (el: Element): string[] => (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
const OPTIONS = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
];

const openMenu = async () => {
  render(
    <Menu trigger={<Button>Options</Button>}>
      <MenuItem onSelect={() => {}}>Rename</MenuItem>
    </Menu>,
  );
  fireEvent.keyDown(screen.getByRole('button', { name: 'Options' }), { key: 'Enter' });
  return screen.findByRole('menu');
};
const openCombobox = async () => {
  render(<Combobox label="Model" value="a" onChange={() => {}} options={OPTIONS} placeholder="Pick one" searchLabel="Search models" emptyText="None" />);
  fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));
  return screen.findByRole('dialog');
};
const openPopover = async () => {
  render(<Popover summary="Used">From memory</Popover>);
  fireEvent.click(screen.getByRole('button', { name: 'Used' }));
  return screen.findByRole('dialog');
};
const openTooltip = async () => {
  render(
    <Tooltip label="Copy the reply">
      <button>Copy</button>
    </Tooltip>,
  );
  act(() => screen.getByRole('button', { name: 'Copy' }).focus());
  // The role sits on a hidden copy of the words, inside the box a person sees.
  return (await screen.findByRole('tooltip')).parentElement!;
};
const openDialog = async (children = <p>Words</p>) => {
  render(
    <FormDialog title="New agent" size="sm" closeLabel="Done" open onOpenChange={() => {}}>
      {children}
    </FormDialog>,
  );
  return screen.findByRole('dialog');
};
const showToast = async () => {
  render(<ToastRegion />);
  act(() => void toast.show({ title: 'Could not save', tone: 'danger' }));
  return screen.getByRole('region', { name: 'Notifications' }).firstElementChild!;
};

describe('what floats over the page', () => {
  it.each([
    ['a menu', openMenu],
    ['a combobox list', openCombobox],
    ['a popover', openPopover],
    ['a tooltip', openTooltip],
    ['a dialog', openDialog],
    ['a toast', showToast],
  ])('%s has lg corners, the overlay background and the shadow, and an outline only in high contrast', async (_name, open) => {
    const cls = classes(await open());
    expect(cls).toEqual(expect.arrayContaining(['ax-rounded-lg', 'ax-bg-overlay', 'ax-overlay-lines', 'ax-shadow-overlay']));
    expect(cls).toEqual(expect.arrayContaining(['ax-border', 'ax-border-solid', 'ax-border-transparent']));
    expect(cls.filter((c) => c.startsWith('ax-border-line') || c === 'ax-rounded-md')).toEqual([]);
  });

  it.each([
    ['a menu item', openMenu, 'menuitem'],
    ['a combobox option', openCombobox, 'option'],
  ] as const)('%s has the corners that sit inside its panel\u2019s', async (_name, open, role) => {
    await open();
    for (const item of screen.getAllByRole(role)) expect(classes(item)).toContain('ax-rounded-md');
  });

  // One colour behind a toast's words: its tint would hide the overlay background.
  it('a toast has no tint of its own', async () => {
    const box = await showToast();
    for (const el of box.querySelectorAll('*')) expect(classes(el).filter((c) => /^ax-bg-status/.test(c))).toEqual([]);
    expect(classes(box.firstElementChild!)).toContain('ax-text-status-danger');
  });
});

// The page is white and so is a dialog. Washed with the rail's near-white tint, the page behind one hardly changed.
describe('what is behind a dialog, a drawer or a sheet', () => {
  const openDrawer = async () => {
    render(
      <AppShell compact navOpen navLabel="Navigation" sidebar={<Sidebar label="Pages">x</Sidebar>}>
        x
      </AppShell>,
    );
    return screen.findByRole('dialog', { name: 'Navigation' });
  };
  const openSheet = async () => {
    render(
      <WorkspacePage title="Quill" aside={{ label: 'Files', presentation: 'sheet', onClose: () => {}, content: <p>None</p> }}>
        x
      </WorkspacePage>,
    );
    return screen.findByRole('dialog', { name: 'Files panel' });
  };

  // High contrast drops the scrim, the fill and the shadow, so what slides in from an edge draws the edge it ends at.
  it.each([
    ['the drawer', openDrawer, 'forced-colors:ax-border-r'],
    ['a sheet', openSheet, 'forced-colors:ax-border-l'],
  ])('%s has a line on the side the page shows, only in high contrast', async (_name, open, edge) => {
    const cls = classes(await open());
    expect(cls.filter((c) => /ax-border-[tblr]$/.test(c))).toEqual([edge]);
    expect(cls).toEqual(expect.arrayContaining(['ax-border-0', 'ax-border-solid', 'ax-box-border']));
  });

  it.each([
    ['a dialog', async () => (await openDialog()).parentElement!],
    ['the drawer', async () => (await openDrawer()).previousElementSibling!],
    ['a sheet', async () => (await openSheet()).previousElementSibling!],
  ])('%s: the scrim covers the page', async (_name, scrimOf) => {
    const cls = classes(await scrimOf());
    expect(cls).toEqual(expect.arrayContaining(['ax-fixed', 'ax-inset-none', 'ax-bg-scrim']));
    expect(cls.filter((c) => /^ax-bg-/.test(c))).toEqual(['ax-bg-scrim']);
  });
});

// A list reaches 12px past its column, and a scroller cuts off what sticks out of it. So every part of a dialog has its
// side room inside itself, and the box has none.
describe('a dialog has room for a list', () => {
  it('the box pads no sides; the title, the region that scrolls and the footer each pad 16px', async () => {
    const box = await openDialog();
    expect(classes(box).filter((c) => /^ax-(p|px|pl|pr)-/.test(c))).toEqual([]);
    const title = screen.getByRole('heading', { name: 'New agent' }).parentElement!;
    const region = screen.getByText('Words').closest('.ax-overflow-y-auto')!;
    const footer = screen.getByRole('button', { name: 'Done' }).closest('.ax-px-lg')!;
    for (const part of [title, region, footer]) {
      expect(classes(part)).toContain('ax-px-lg');
      expect(classes(part).filter((c) => /^ax-(p|px|pl|pr)-/.test(c))).toEqual(['ax-px-lg']);
    }
    expect(new Set([title, region, footer]).size).toBe(3);
    expect(title.parentElement).toBe(box);
  });

  it('the focus ring of the region is inside it: it is as wide as the dialog', async () => {
    await openDialog(
      <List label="Rows">
        <ListRow title="One" />
      </List>,
    );
    const region = screen.getByRole('list', { name: 'Rows' }).closest('.ax-overflow-y-auto')!;
    expect(classes(region)).toEqual(expect.arrayContaining(['focus-visible:ax-outline', 'focus-visible:ax-outline-offset-inset']));
    expect(classes(region)).not.toContain('focus-visible:ax-outline-offset-2');
  });
});
