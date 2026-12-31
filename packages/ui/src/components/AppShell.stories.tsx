import type { Meta, StoryObj } from '@storybook/react-vite';
import { CalendarCheck, CircleUser, ListTodo, MessageSquarePlus } from 'lucide-react';
import { useState } from 'react';
import { Inline } from '../layout/Inline.js';
import { Stack } from '../layout/Stack.js';
import { AppShell, NavTrigger } from './AppShell.js';
import { Card } from './Card.js';
import { Heading } from './Heading.js';
import { IconButton } from './IconButton.js';
import { Menu, MenuItem } from './Menu.js';
import { NavItem, NavSection } from './Nav.js';
import { Sidebar } from './Sidebar.js';
import { Text } from './Text.js';

// The frame is the whole viewport, so no Storybook padding around it. The compact stories carry the `phone` tag: the
// screenshot runner renders those at a phone width, the width a compact frame stands for.
const meta = {
  title: 'Components/AppShell',
  parameters: { layout: 'fullscreen' },
} satisfies Meta;

export default meta;
type Story = StoryObj;

// The Sidebar stories' rows: the same NavItems draw rows when expanded, icon-only squares in the rail, and rows again in
// the drawer.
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

// A live toggle, as in the Sidebar stories. In the drawer the Sidebar ignores it and shows Close instead.
function WorkspaceSidebar({ initiallyCollapsed = false }: { initiallyCollapsed?: boolean }) {
  const [collapsed, setCollapsed] = useState(initiallyCollapsed);
  return (
    <Sidebar
      label="Workspace"
      header={<Text role="body-strong">Acme</Text>}
      footer={
        <Menu trigger={<IconButton icon={CircleUser} label="Uma, account menu" intent="quiet" />}>
          <MenuItem onSelect={() => {}}>Sign out</MenuItem>
        </Menu>
      }
      collapsed={collapsed}
      onCollapsedChange={setCollapsed}
    >
      {items}
    </Sidebar>
  );
}

// A page: the hamburger beside its heading. Pages own their layout inside main; this placeholder takes its padding from
// a Card. NavTrigger renders nothing on desktop, so the same page works in every story.
function Page({ trigger = true }: { trigger?: boolean }) {
  return (
    <Card>
      <Stack gap="sm">
        <Inline gap="sm" align="center">
          {trigger ? <NavTrigger label="Open navigation" /> : null}
          <Heading role="title">Today</Heading>
        </Inline>
        <Text>Three tasks ran overnight. Nothing needs you yet.</Text>
      </Stack>
    </Card>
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
