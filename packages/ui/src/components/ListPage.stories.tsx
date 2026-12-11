import type { Meta, StoryObj } from '@storybook/react-vite';
import { Blocks, Bot, ListTodo, Plus, Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';
import { AppShell } from './AppShell.js';
import { Button } from './Button.js';
import { Card } from './Card.js';
import { EmptyState } from './EmptyState.js';
import { List, ListRow } from './List.js';
import { ListPage } from './ListPage.js';
import { NavItem, NavSection } from './Nav.js';
import { Sidebar } from './Sidebar.js';
import { StatusBadge } from './StatusBadge.js';
import { Text } from './Text.js';

// A page fills AppShell's main, so every story renders the whole frame. The `phone` tag renders at phone width.
const meta = {
  title: 'Components/ListPage',
  component: ListPage,
  parameters: { layout: 'fullscreen' },
  args: { title: 'Skills', children: null },
} satisfies Meta<typeof ListPage>;

export default meta;
type Story = StoryObj<typeof meta>;

function Shell({ compact = false, children }: { compact?: boolean; children: ReactNode }) {
  return (
    <AppShell
      compact={compact}
      navLabel="Navigation"
      sidebar={
        <Sidebar label="Workspace" header={<Text role="body-strong">Acme</Text>}>
          <NavSection label="Pages" hideLabel>
            <NavItem label="Tasks" icon={ListTodo} onSelect={() => {}} />
            <NavItem label="Agents" icon={Bot} onSelect={() => {}} />
            <NavItem label="Skills" icon={Sparkles} current onSelect={() => {}} />
          </NavSection>
        </Sidebar>
      }
    >
      {children}
    </AppShell>
  );
}

const skills = ['Summarise a thread', 'Draft a reply', 'File an expense', 'Triage the inbox', 'Weekly report'];

function Skills({ count = skills.length }: { count?: number }) {
  return (
    <Card flush>
      <List label="Installed skills">
        {Array.from({ length: count }, (_, i) => (
          <ListRow key={i} title={skills[i % skills.length]!} meta={`Used ${i + 2} times this week`} onOpen={() => {}} />
        ))}
      </List>
    </Card>
  );
}

export const TitleOnly: Story = {
  render: () => (
    <Shell>
      <ListPage title="Skills">
        <Card>
          <EmptyState icon={Blocks} title="No skills yet" description="Skills you install show up here." />
        </Card>
      </ListPage>
    </Shell>
  ),
};

export const WithActions: Story = {
  render: () => (
    <Shell>
      <ListPage
        title="Skills"
        actions={<Button intent="quiet">Find in directory</Button>}
        primaryAction={
          <Button intent="primary" icon={Plus}>
            New skill
          </Button>
        }
      >
        <Skills />
      </ListPage>
    </Shell>
  ),
};

export const WithBackDescriptionAndScope: Story = {
  render: () => (
    <Shell>
      <ListPage
        title="Sign-in methods"
        back={{ label: 'chat', onBack: () => {} }}
        description="How people sign in to this workspace."
        scope="workspace"
      >
        <Skills count={2} />
      </ListPage>
    </Shell>
  ),
};

export const LinkBackAndStatus: Story = {
  name: 'Link back and status',
  render: () => (
    <Shell>
      <ListPage
        title="Ship the quarterly report"
        back={{ label: 'Tasks', href: '/workspace/tasks', onNavigate: (e) => e.preventDefault() }}
        status={<StatusBadge tone="warning">Needs you</StatusBadge>}
      >
        <Skills count={2} />
      </ListPage>
    </Shell>
  ),
};

// The body scrolls under the header, which stays at the top on desktop.
export const LongBody: Story = {
  render: () => (
    <Shell>
      <ListPage
        title="Skills"
        description="Everything your agents know how to do."
        primaryAction={
          <Button intent="primary" icon={Plus}>
            New skill
          </Button>
        }
      >
        <Skills count={20} />
      </ListPage>
    </Shell>
  ),
};

// Below md: the nav trigger opens the drawer from the start of the title row, and the header scrolls away.
export const Compact: Story = {
  tags: ['phone'],
  render: () => (
    <Shell compact>
      <ListPage
        title="Skills"
        primaryAction={
          <Button intent="primary" icon={Plus}>
            New skill
          </Button>
        }
      >
        <Skills />
      </ListPage>
    </Shell>
  ),
};
