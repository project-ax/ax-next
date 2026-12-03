import type { Decorator, Meta, StoryObj } from '@storybook/react-vite';
import { CalendarCheck, ListTodo, MessageSquarePlus } from 'lucide-react';
import { useState } from 'react';
import { Stack } from '../layout/Stack.js';
import { Button } from './Button.js';
import { IconButton } from './IconButton.js';
import { Sidebar } from './Sidebar.js';
import { Text } from './Text.js';

// The sidebar fills its parent's height, so give it a fixed-height column to fill.
const column: Decorator = (Story) => (
  <div style={{ height: 480, display: 'flex' }}>
    <Story />
  </div>
);

const meta = {
  title: 'Components/Sidebar',
  component: Sidebar,
  args: { label: 'Workspace', children: 'placeholder' },
  decorators: [column],
} satisfies Meta<typeof Sidebar>;

export default meta;
type Story = StoryObj<typeof meta>;

const items = (
  <Stack gap="xs">
    <Button intent="quiet">New chat</Button>
    <Button intent="quiet">Today</Button>
    <Button intent="quiet">Tasks</Button>
  </Stack>
);

// The same three in the rail, icon-only (NavItem takes this over in S5a-2).
const railItems = (
  <Stack gap="xs">
    <IconButton intent="quiet" icon={MessageSquarePlus} label="New chat" />
    <IconButton intent="quiet" icon={CalendarCheck} label="Today" />
    <IconButton intent="quiet" icon={ListTodo} label="Tasks" />
  </Stack>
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
      {collapsed ? railItems : items}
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

// Settings' sidebar: a header and no collapse toggle.
export const NoToggle: Story = {
  render: () => (
    <Sidebar label="Settings" header={header} footer={<Text role="meta">Uma · Admin</Text>}>
      {items}
    </Sidebar>
  ),
};
