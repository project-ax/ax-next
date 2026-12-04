import type { Meta, StoryObj } from '@storybook/react-vite';
import { ArrowLeft, Bot, CalendarCheck, EllipsisVertical, FileText, ListTodo, MessageSquarePlus, Plug, Search, Share2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Grid } from '../layout/Grid.js';
import { AppShell } from './AppShell.js';
import { Button } from './Button.js';
import { Card } from './Card.js';
import { IconButton } from './IconButton.js';
import { NavItem, NavSection } from './Nav.js';
import { Sidebar } from './Sidebar.js';
import { Text } from './Text.js';

// Most stories show the nav where it lives: in a Sidebar, in AppShell's frame, which gives the column its full height.
const meta = {
  title: 'Components/Nav',
  parameters: { layout: 'fullscreen' },
} satisfies Meta;

export default meta;
type Story = StoryObj;

const WAITING = { count: 2, label: 'waiting on you' };
const CHATS = ['Quarterly planning', 'Invoice follow-ups', 'Release notes draft'];
const LONG = 'Quarterly finance export for the leadership offsite, final version three, signed';

function Frame({ sidebar, children = null }: { sidebar: ReactNode; children?: ReactNode }) {
  return (
    <AppShell sidebar={sidebar} navLabel="Navigation">
      {children}
    </AppShell>
  );
}

const options = (title: string) => <IconButton label={`Options for ${title}`} icon={EllipsisVertical} size="sm" />;

// The page shows the last chosen row, so stories.spec.ts can tell a selection from a click on a row's trailing menu.
function InSidebarDemo() {
  const [shown, setShown] = useState('Today');
  const go = (label: string) => () => setShown(label);
  return (
    <Frame
      sidebar={
        <Sidebar label="Workspace" header={<Text role="body-strong">Acme</Text>}>
          <NavSection label="All agents" hideLabel>
            <NavItem label="Today" icon={CalendarCheck} current={shown === 'Today'} attention={WAITING} onSelect={go('Today')} />
            <NavItem label="Tasks" icon={ListTodo} current={shown === 'Tasks'} onSelect={go('Tasks')} />
          </NavSection>
          <NavSection label="Chats" density="compact" fill>
            {CHATS.map((title) => (
              <NavItem key={title} label={title} current={shown === title} onSelect={go(title)} trailing={options(title)} />
            ))}
          </NavSection>
        </Sidebar>
      }
    >
      <Card>
        <Text>{`Showing: ${shown}`}</Text>
      </Card>
    </Frame>
  );
}

export const InSidebar: Story = {
  render: () => <InSidebarDemo />,
};

// Settings' sidebar: the Administration group opens and closes from its label. Admin rows show no icons.
function SettingsDemo({ initiallyOpen }: { initiallyOpen: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const [shown, setShown] = useState('Skills');
  const item = (label: string) => <NavItem key={label} label={label} current={shown === label} onSelect={() => setShown(label)} />;
  return (
    <Frame
      sidebar={
        <Sidebar
          label="Settings"
          header={
            <Button intent="quiet" icon={ArrowLeft} aria-label="Back to workspace">
              Workspace
            </Button>
          }
        >
          <NavSection label="Your settings" hideLabel>
            {['Skills', 'Sites', 'Agents'].map(item)}
          </NavSection>
          <NavSection label="Administration" collapsible={{ open, onOpenChange: setOpen }}>
            {['Connectors', 'Models', 'Usage'].map(item)}
          </NavSection>
        </Sidebar>
      }
    />
  );
}

export const CollapsibleOpen: Story = {
  render: () => <SettingsDemo initiallyOpen />,
};

export const CollapsibleClosed: Story = {
  render: () => <SettingsDemo initiallyOpen={false} />,
};

// On its own a section is a nav landmark named by its label: an agent's settings sections beside the one showing.
const SECTIONS = [
  { label: 'General', icon: Bot },
  { label: 'Instructions', icon: FileText },
  { label: 'Connectors', icon: Plug },
  { label: 'Sharing', icon: Share2 },
];

function StandaloneDemo() {
  const [shown, setShown] = useState('Instructions');
  return (
    <Grid columns={2} gap="lg">
      <NavSection label="Agent settings">
        {SECTIONS.map(({ label, icon }) => (
          <NavItem key={label} label={label} icon={icon} current={shown === label} onSelect={() => setShown(label)} />
        ))}
      </NavSection>
      <Card>
        <Text>{`Showing: ${shown}`}</Text>
      </Card>
    </Grid>
  );
}

export const Standalone: Story = {
  parameters: { layout: 'padded' },
  render: () => <StandaloneDemo />,
};

// The icon rail: icon-only squares with their labels in tooltips, Today's waiting count as a diamond at its corner,
// and no section labels.
export const CollapsedRail: Story = {
  render: () => (
    <Frame
      sidebar={
        <Sidebar label="Workspace" collapsed onCollapsedChange={() => {}} footer={<Text role="meta">U</Text>}>
          <NavSection label="All agents" hideLabel>
            <NavItem label="Today" icon={CalendarCheck} attention={WAITING} onSelect={() => {}} />
            <NavItem label="Tasks" icon={ListTodo} current onSelect={() => {}} />
          </NavSection>
          <NavSection label="Chat actions" hideLabel>
            <NavItem label="New chat" icon={MessageSquarePlus} onSelect={() => {}} />
            <NavItem label="Search chats" icon={Search} onSelect={() => {}} />
          </NavSection>
        </Sidebar>
      }
    />
  ),
};

// An 80-character current title in the 258px column: it truncates (full text in its title) and the row's menu keeps
// its size (stories.spec.ts measures both).
export const LongLabel: Story = {
  render: () => (
    <Frame
      sidebar={
        <Sidebar label="Workspace" header={<Text role="body-strong">Acme</Text>}>
          <NavSection label="Chats" density="compact">
            <NavItem label={LONG} current onSelect={() => {}} trailing={options(LONG)} />
            <NavItem label="Invoice follow-ups" onSelect={() => {}} trailing={options('Invoice follow-ups')} />
          </NavSection>
        </Sidebar>
      }
    />
  ),
};
