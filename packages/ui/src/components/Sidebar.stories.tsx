import type { Decorator, Meta, StoryObj } from '@storybook/react-vite';
import { CalendarCheck, CircleUser, ListTodo, MessageSquarePlus } from 'lucide-react';
import { useState } from 'react';
import { AppShell } from './AppShell.js';
import { IconButton } from './IconButton.js';
import { Menu, MenuItem } from './Menu.js';
import { NavItem, NavSection } from './Nav.js';
import { Sidebar } from './Sidebar.js';
import { Text } from './Text.js';

// The sidebar fills its column's height, so it is shown in AppShell's frame, which gives it one.
const inFrame: Decorator = (Story) => (
  <AppShell sidebar={<Story />} navLabel="Navigation">
    {null}
  </AppShell>
);

const meta = {
  title: 'Components/Sidebar',
  component: Sidebar,
  args: { label: 'Workspace', children: 'placeholder' },
  decorators: [inFrame],
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof Sidebar>;

export default meta;
type Story = StoryObj<typeof meta>;

// The same NavItems draw rows when expanded and icon-only squares in the rail.
const items = (
  <>
    <NavSection label="All agents" hideLabel>
      <NavItem label="Today" icon={CalendarCheck} current onSelect={() => {}} />
      <NavItem label="Tasks" icon={ListTodo} onSelect={() => {}} />
    </NavSection>
    <NavSection label="Chat actions" hideLabel>
      <NavItem label="New chat" icon={MessageSquarePlus} onSelect={() => {}} />
    </NavSection>
  </>
);

const header = <Text role="body-strong">Acme</Text>;

// The account menu. An icon alone fits the rail as it is. From `md` up it lines up with the icons above; below that its
// touch size is wider than a row's icon, so it doesn't.
const account = (
  <Menu trigger={<IconButton icon={CircleUser} label="Uma, account menu" intent="quiet" />}>
    <MenuItem onSelect={() => {}}>Sign out</MenuItem>
  </Menu>
);

// The toggle is live: the story keeps its own collapsed state.
function Toggling({ initiallyCollapsed = false }: { initiallyCollapsed?: boolean }) {
  const [collapsed, setCollapsed] = useState(initiallyCollapsed);
  return (
    <Sidebar
      label="Workspace"
      header={header}
      footer={account}
      collapsed={collapsed}
      onCollapsedChange={setCollapsed}
    >
      {items}
    </Sidebar>
  );
}

export const Default: Story = {
  render: () => <Toggling />,
};

// The icon rail: no header, the toggle and the footer centred.
export const Collapsed: Story = {
  render: () => <Toggling initiallyCollapsed />,
};

// Settings' sidebar: a way back and no collapse toggle. Settings rows show no icons.
export const NoToggle: Story = {
  render: () => (
    <Sidebar label="Settings" back={{ label: 'Workspace', onBack: () => {} }} footer={account}>
      <NavSection label="Your settings" hideLabel>
        <NavItem label="Skills" current onSelect={() => {}} />
        <NavItem label="Sites" onSelect={() => {}} />
        <NavItem label="Agents" onSelect={() => {}} />
      </NavSection>
    </Sidebar>
  ),
};
