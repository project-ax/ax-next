import type { Meta, StoryObj } from '@storybook/react-vite';
import { Copy, MoreHorizontal, Palette, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Stack } from '../layout/Stack.js';
import { AppShell, NavTrigger } from './AppShell.js';
import { Button } from './Button.js';
import { IconButton } from './IconButton.js';
import { Menu, MenuGroup, MenuItem, MenuRadioGroup, MenuSub } from './Menu.js';
import { Sidebar } from './Sidebar.js';
import { StatusMark } from './StatusMark.js';
import { Text } from './Text.js';

const meta = {
  title: 'Components/Menu',
} satisfies Meta;

export default meta;
type Story = StoryObj;

const noop = () => {};
const themes = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
] as const;

function ThemeGroup() {
  const [theme, setTheme] = useState<(typeof themes)[number]['value']>('system');
  return <MenuRadioGroup label="Theme" value={theme} onValueChange={setTheme} options={themes} keepOpen />;
}

export const Closed: Story = {
  render: () => (
    <Menu trigger={<IconButton label="More actions" icon={MoreHorizontal} />}>
      <MenuItem icon={Pencil} onSelect={noop}>
        Edit task
      </MenuItem>
    </Menu>
  ),
};

// Open through the controlled form so the screenshot captures the menu: three groups (two dividers), a current item
// with a leading mark and a description, a disabled item, a submenu and a danger item.
export const Open: Story = {
  render: () => (
    <Menu open onOpenChange={noop} align="start" trigger={<Button>Options</Button>}>
      <MenuGroup label="Agents">
        <MenuItem leading={<StatusMark tone="success" label="Running" />} description="Shared by Ana" current onSelect={noop}>
          Juniper
        </MenuItem>
        <MenuItem leading={<StatusMark tone="neutral" label="Idle" />} onSelect={noop}>
          Fern
        </MenuItem>
      </MenuGroup>
      <MenuGroup>
        <MenuItem icon={Pencil} onSelect={noop}>
          Edit task
        </MenuItem>
        <MenuItem icon={Copy} disabled onSelect={noop}>
          Duplicate
        </MenuItem>
        <MenuSub label="Appearance" icon={Palette}>
          <ThemeGroup />
        </MenuSub>
      </MenuGroup>
      <MenuGroup>
        <MenuItem icon={Trash2} tone="danger" onSelect={noop}>
          Delete task…
        </MenuItem>
      </MenuGroup>
    </Menu>
  ),
};

// The theme picker: a labelled radio group that stays open after a pick.
export const RadioGroup: Story = {
  render: () => (
    <Menu open onOpenChange={noop} align="start" trigger={<Button>Theme</Button>}>
      <ThemeGroup />
    </Menu>
  ),
};

// UserMenu's shape: an inert header above the items, at least as wide as the trigger.
export const WithHeader: Story = {
  render: () => (
    <Menu
      open
      onOpenChange={noop}
      align="start"
      width="trigger"
      trigger={<Button>Ana Lopez — ana@example.com</Button>}
      header={
        <Stack gap="none">
          <Text role="body-strong">Ana Lopez</Text>
          <Text role="meta">ana@example.com</Text>
        </Stack>
      }
    >
      <MenuItem onSelect={noop}>Settings</MenuItem>
      <MenuItem onSelect={noop}>Sign out</MenuItem>
    </Menu>
  ),
};

// SkillsAppStore's shape: a muted line after the items says why there is nothing else to do.
export const WithNote: Story = {
  render: () => (
    <Menu open onOpenChange={noop} align="start" trigger={<Button>Actions for weekly-report</Button>} note="Managed by an admin">
      <MenuGroup label="Builds a weekly report from your connected sources.">
        <MenuItem onSelect={noop}>Edit skill</MenuItem>
      </MenuGroup>
    </Menu>
  ),
};

// Review Focus 4 at phone width: a 200-character name, a right-to-left override and markup all show as wrapped,
// isolated text, with no sideways scroll.
export const LongLabels: Story = {
  tags: ['phone'],
  render: () => (
    <Menu open onOpenChange={noop} align="start" trigger={<Button>Agents</Button>}>
      <MenuGroup>
        <MenuItem onSelect={noop} description={'b'.repeat(120)}>
          {'a'.repeat(200)}
        </MenuItem>
        <MenuItem onSelect={noop}>{'‮evil.exe'}</MenuItem>
        <MenuItem onSelect={noop}>{'<img src=x onerror=alert(1)>'}</MenuItem>
      </MenuGroup>
    </Menu>
  ),
};

const agents = Array.from({ length: 40 }, (_, i) => `Agent ${String(i + 1).padStart(2, '0')}`);
const archived = Array.from({ length: 30 }, (_, i) => `Archived ${String(i + 1).padStart(2, '0')}`);

// The phone navigation drawer (a modal Dialog) holding a long agent menu with a long submenu. Menu is never modal, so
// its content brings its own scroll lock: without it the drawer's lock swallows the wheel and touch over the menu.
// Picking an agent closes the menu and the drawer (the trigger unmounts), and the page must stay clickable after.
// The screenshot is the closed page; stories.spec.ts opens the drawer and the menu.
function DrawerWithLongMenu() {
  const [navOpen, setNavOpen] = useState(false);
  const [agent, setAgent] = useState(agents[0]!);
  const [hellos, setHellos] = useState(0);
  const pick = (name: string) => {
    setAgent(name);
    setNavOpen(false);
  };
  const sidebar = (
    <Sidebar label="Workspace" header={<Text role="body-strong">Acme</Text>} collapsed={false} onCollapsedChange={noop}>
      <Menu align="start" width="trigger" trigger={<Button intent="quiet">{`${agent}, Switch agent`}</Button>}>
        <MenuSub label="Archived agents">
          {archived.map((name) => (
            <MenuItem key={name} onSelect={() => pick(name)}>
              {name}
            </MenuItem>
          ))}
        </MenuSub>
        <MenuGroup>
          {agents.map((name) => (
            <MenuItem key={name} current={name === agent} onSelect={() => pick(name)}>
              {name}
            </MenuItem>
          ))}
        </MenuGroup>
      </Menu>
    </Sidebar>
  );
  return (
    <AppShell sidebar={sidebar} compact navOpen={navOpen} onNavOpenChange={setNavOpen} navLabel="Navigation">
      <Stack gap="sm">
        <NavTrigger label="Open navigation" />
        <Text>{`Chosen: ${agent}`}</Text>
        <Button onClick={() => setHellos((n) => n + 1)}>Say hi</Button>
        <Text>{`Said hi ${hellos} times`}</Text>
      </Stack>
    </AppShell>
  );
}

export const InsideDrawer: Story = {
  tags: ['phone'],
  parameters: { layout: 'fullscreen' },
  render: () => <DrawerWithLongMenu />,
};
