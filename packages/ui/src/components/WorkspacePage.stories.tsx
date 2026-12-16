import type { Meta, StoryObj } from '@storybook/react-vite';
import { Bot, Brain, FileText, Home, ListTodo, Settings } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { AppShell } from './AppShell.js';
import { Button } from './Button.js';
import { Card } from './Card.js';
import { Composer } from './Composer.js';
import { IconButton } from './IconButton.js';
import { List, ListRow } from './List.js';
import { Markdown } from './Markdown.js';
import { Message } from './Message.js';
import { NavItem, NavSection } from './Nav.js';
import { Notice } from './Notice.js';
import { Heading } from './Heading.js';
import { Section } from './Section.js';
import { Sidebar } from './Sidebar.js';
import { StatusBadge } from './StatusBadge.js';
import { Text } from './Text.js';
import { Thread } from './Thread.js';
import { WorkspacePage } from './WorkspacePage.js';

// A page fills AppShell's main, so every story renders the whole frame.
const meta = {
  title: 'Components/WorkspacePage',
  component: WorkspacePage,
  parameters: { layout: 'fullscreen' },
  args: { title: 'Today', children: null },
} satisfies Meta<typeof WorkspacePage>;

export default meta;
type Story = StoryObj<typeof meta>;

function Shell({ children }: { children: ReactNode }) {
  return (
    <AppShell
      navLabel="Navigation"
      sidebar={
        <Sidebar label="Workspace" header={<Text role="body-strong">Acme</Text>}>
          <NavSection label="Pages" hideLabel>
            <NavItem label="Today" icon={Home} current onSelect={() => {}} />
            <NavItem label="Tasks" icon={ListTodo} onSelect={() => {}} />
            <NavItem label="Agents" icon={Bot} onSelect={() => {}} />
          </NavSection>
        </Sidebar>
      }
    >
      {children}
    </AppShell>
  );
}

const tasks = [
  'Ship the quarterly report',
  'Answer the Henderson email',
  'Book the team offsite',
  'Renew the domain',
  'Triage the support inbox',
];

function Queue({ count }: { count: number }) {
  return (
    <Section title="Needs you">
      <Card flush>
        <List label="Tasks that need you">
          {Array.from({ length: count }, (_, i) => (
            <ListRow key={i} title={tasks[i % tasks.length]!} meta={`Waiting ${i + 2} hours`} onOpen={() => {}} />
          ))}
        </List>
      </Card>
    </Section>
  );
}

function HomeComposer() {
  const [value, setValue] = useState('');
  return (
    <Composer label="Ask an agent" hideLabel placeholder="Ask for something" value={value} onChange={setValue} onSend={() => setValue('')} />
  );
}

// Today: the queue scrolls between the header and the composer, which never scroll away.
export const ScrollWithComposer: Story = {
  name: 'Scroll with a composer',
  render: () => (
    <Shell>
      <WorkspacePage title="Today" description="Tuesday, 9 December" footer={<HomeComposer />}>
        <Queue count={14} />
      </WorkspacePage>
    </Shell>
  ),
};

// A fixed instant in another year: the clock then reads the same whatever day the screenshot is taken.
const AT = '2025-10-23T19:13:00.000Z';

const TURNS = [
  { from: 'agent', text: 'I’ve pulled last quarter’s numbers. Revenue is up 12% on the plan.' },
  { from: 'person', text: 'Good. Does that include the Henderson renewal?' },
  { from: 'agent', text: 'Yes, it landed in September. Without it the quarter is 3% over plan.' },
  { from: 'person', text: 'Call that out on the summary page.' },
  { from: 'agent', text: 'Done. I’ve added a line under the headline number.' },
  { from: 'person', text: 'Can you chart revenue by month too?' },
  { from: 'agent', text: 'I’ll add it after the summary. One chart, three bars, with the plan as a line.' },
  { from: 'person', text: 'And send it to Dana to check the totals first.' },
  { from: 'agent', text: 'Sent. I’ll wait for Dana before it goes to the board. The draft is [here](https://example.com/report).' },
] as const;

// A task check-in: the thread is the scroller and opens at its newest line; the header stays put above it. The thread
// is never a Tab stop, so, as in Thread's own stories, a link in a reply gives the keyboard a way in (axe
// scrollable-region-focusable).
export const FillWithThread: Story = {
  name: 'Fill with a thread',
  render: () => (
    <Shell>
      <WorkspacePage
        title="Check-in"
        back={{ label: 'Ship the quarterly report', href: '/workspace/tasks/1', onNavigate: (e) => e.preventDefault() }}
        status={<StatusBadge tone="warning">Needs you</StatusBadge>}
        body="fill"
      >
        <Thread label="Check-in with Quill" conversationKey="c1" contentKey={String(TURNS.length)}>
          {TURNS.map((turn, i) =>
            turn.from === 'person' ? (
              <Message key={i} from="person" text={turn.text} />
            ) : (
              <Message key={i} from="agent" author="Quill" time={AT}>
                <Markdown text={turn.text} />
              </Message>
            ),
          )}
        </Thread>
      </WorkspacePage>
    </Shell>
  ),
};

// A read failure above the body: it stays put while the body scrolls under it.
export const TopNotice: Story = {
  name: 'Top with a notice',
  render: () => (
    <Shell>
      <WorkspacePage
        title="Today"
        top={
          <Notice tone="danger" title="Some tasks didn’t load" action={{ label: 'Try again', onClick: () => {} }}>
            What’s here is from a minute ago.
          </Notice>
        }
        actions={<Button intent="quiet">Refresh</Button>}
      >
        <Queue count={14} />
      </WorkspacePage>
    </Shell>
  ),
};

function Turns() {
  return (
    <Thread label="Chat with Quill" conversationKey="c1" contentKey={String(TURNS.length)}>
      {TURNS.map((turn, i) =>
        turn.from === 'person' ? (
          <Message key={i} from="person" text={turn.text} />
        ) : (
          <Message key={i} from="agent" author="Quill" time={AT}>
            <Markdown text={turn.text} />
          </Message>
        ),
      )}
    </Thread>
  );
}

// No sidebar: the page and its aside need the room of the 800px canvas.
function BareShell({ children }: { children: ReactNode }) {
  return (
    <AppShell navLabel="Navigation" sidebar={null}>
      {children}
    </AppShell>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <Heading>{title}</Heading>
      <Text role="body">{children}</Text>
    </Card>
  );
}

const LONG_TITLE = 'Quarterly revenue reconciliation assistant for the finance and operations teams';

// The agent view: a one-line header bar with the panel toggles, a notice above the thread, a panel beside the frame.
export const AgentView: Story = {
  name: 'Agent view',
  render: () => (
    <BareShell>
      <WorkspacePage
        title={LONG_TITLE}
        density="compact"
        body="fill"
        actions={
          <>
            <IconButton label="Files" icon={FileText} onClick={() => {}} />
            <IconButton label="Memory" icon={Brain} onClick={() => {}} />
            <IconButton label="Settings" icon={Settings} onClick={() => {}} />
          </>
        }
        top={<Notice tone="warning" title="Quill is read-only here">Ask the owner to change that.</Notice>}
        aside={{
          label: 'Files',
          title: 'Files',
          meta: '3 files',
          content: (
            <List label="Files">
              <ListRow title="report.md" />
              <ListRow title="notes.md" />
              <ListRow title="plan.md" />
            </List>
          ),
        }}
      >
        <Turns />
      </WorkspacePage>
    </BareShell>
  ),
};

// An artifact being read: half the page, never narrower than the form width.
export const WideAside: Story = {
  name: 'Wide aside',
  render: () => (
    <BareShell>
      <WorkspacePage
        title="Quill"
        density="compact"
        body="fill"
        aside={{ label: 'Files', size: 'wide', content: <Panel title="report.md">The quarter closed 3% over plan.</Panel> }}
      >
        <Turns />
      </WorkspacePage>
    </BareShell>
  ),
};

// The same panel below the caller's breakpoint: a sheet at the right edge over the page, with Close at its top-right.
export const AsideSheet: Story = {
  name: 'Aside sheet',
  tags: ['phone'],
  render: () => (
    <AppShell navLabel="Navigation" sidebar={null} compact>
      <WorkspacePage
        title="Quill"
        density="compact"
        body="fill"
        actions={<IconButton label="Memory" icon={Brain} onClick={() => {}} />}
        aside={{
          label: 'Memory',
          presentation: 'sheet',
          onClose: () => {},
          title: 'Memory',
          content: <Text role="body">Revenue is reported against the plan, not last year.</Text>,
        }}
      >
        <Turns />
      </WorkspacePage>
    </AppShell>
  ),
};
