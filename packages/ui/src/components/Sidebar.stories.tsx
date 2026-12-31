import type { Decorator, Meta, StoryObj } from '@storybook/react-vite';
import { CalendarCheck, ListTodo, MessageSquarePlus } from 'lucide-react';
import { useState } from 'react';
import { AppShell } from './AppShell.js';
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

// The toggle is live: the story keeps its own collapsed state. In the rail the footer takes its compact form.
function Toggling({ initiallyCollapsed = false }: { initiallyCollapsed?: boolean }) {
  const [collapsed, setCollapsed] = useState(initiallyCollapsed);
  return (
    <Sidebar
      label="Workspace"
      header={header}
      footer={<Text role="meta">{collapsed ? 'U' : 'Uma · Admin'}</Text>}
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

// The icon rail: no header, the toggle centred, the footer in its compact form.
export const Collapsed: Story = {
  render: () => <Toggling initiallyCollapsed />,
};

// Settings' sidebar: a way back and no collapse toggle. Settings rows show no icons.
export const NoToggle: Story = {
  render: () => (
    <Sidebar label="Settings" back={{ label: 'Workspace', onBack: () => {} }} footer={<Text role="meta">Uma · Admin</Text>}>
      <NavSection label="Your settings" hideLabel>
        <NavItem label="Skills" current onSelect={() => {}} />
        <NavItem label="Sites" onSelect={() => {}} />
        <NavItem label="Agents" onSelect={() => {}} />
      </NavSection>
    </Sidebar>
  ),
};
