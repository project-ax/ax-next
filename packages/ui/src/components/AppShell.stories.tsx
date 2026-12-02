import type { Meta, StoryObj } from '@storybook/react-vite';
import { CalendarCheck, ListTodo, MessageSquarePlus } from 'lucide-react';
import { useState } from 'react';
import { Inline } from '../layout/Inline.js';
import { Stack } from '../layout/Stack.js';
import { AppShell, NavTrigger } from './AppShell.js';
import { Button } from './Button.js';
import { Heading } from './Heading.js';
import { IconButton } from './IconButton.js';
import { Sidebar } from './Sidebar.js';
import { Text } from './Text.js';

// The frame is the whole viewport, so no Storybook padding around it. The compact stories carry the `phone` tag: the
// screenshot runner renders those at a phone width, where NavTrigger's md:ax-hidden doesn't hide it.
const meta = {
  title: 'Components/AppShell',
  parameters: { layout: 'fullscreen' },
} satisfies Meta;

export default meta;
type Story = StoryObj;

// The Sidebar stories' placeholder rows (NavItem takes these over in S5a-2).
const items = (
  <Stack gap="xs">
    <Button intent="quiet">New chat</Button>
    <Button intent="quiet">Today</Button>
    <Button intent="quiet">Tasks</Button>
  </Stack>
);

const railItems = (
  <Stack gap="xs">
    <IconButton intent="quiet" icon={MessageSquarePlus} label="New chat" />
    <IconButton intent="quiet" icon={CalendarCheck} label="Today" />
    <IconButton intent="quiet" icon={ListTodo} label="Tasks" />
  </Stack>
);

// A live toggle, as in the Sidebar stories. In the drawer the Sidebar ignores it and shows Close instead.
function WorkspaceSidebar({ initiallyCollapsed = false }: { initiallyCollapsed?: boolean }) {
  const [collapsed, setCollapsed] = useState(initiallyCollapsed);
  return (
    <Sidebar
      label="Workspace"
      header={<Text role="body-strong">Acme</Text>}
      footer={<Text role="meta">{collapsed ? 'U' : 'Uma · Admin'}</Text>}
      collapsed={collapsed}
      onCollapsedChange={setCollapsed}
    >
      {collapsed ? railItems : items}
    </Sidebar>
  );
}

// A page: its own padding (pages own their layout inside main) and the hamburger beside its heading. NavTrigger renders
// nothing on desktop, so the same page works in every story.
function Page({ trigger = true }: { trigger?: boolean }) {
  return (
    <div style={{ padding: 24 }}>
      <Stack gap="sm">
        <Inline gap="sm" align="center">
          {trigger ? <NavTrigger label="Open navigation" /> : null}
          <Heading role="title">Today</Heading>
        </Inline>
        <Text>Three tasks ran overnight. Nothing needs you yet.</Text>
      </Stack>
    </div>
  );
}

export const Desktop: Story = {
  render: () => (
    <AppShell sidebar={<WorkspaceSidebar />} navLabel="Navigation">
      <Page />
    </AppShell>
  ),
};

export const DesktopCollapsed: Story = {
  render: () => (
    <AppShell sidebar={<WorkspaceSidebar initiallyCollapsed />} navLabel="Navigation">
      <Page />
    </AppShell>
  ),
};

// Below md: no sidebar on the page, main full-bleed, and the trigger beside the heading.
export const CompactClosed: Story = {
  tags: ['phone'],
  render: () => (
    <AppShell sidebar={<WorkspaceSidebar />} compact navLabel="Navigation">
      <Page />
    </AppShell>
  ),
};

// The drawer open over the scrim. The page behind has no focusable control: Radix hides it from the accessibility tree
// while the modal is open, and axe's aria-hidden-focus can't see the focus trap (ConfirmAction's stories do the same).
export const CompactOpen: Story = {
  tags: ['phone'],
  render: () => (
    <AppShell sidebar={<WorkspaceSidebar />} compact navOpen onNavOpenChange={() => {}} navLabel="Navigation">
      <Page trigger={false} />
    </AppShell>
  ),
};
