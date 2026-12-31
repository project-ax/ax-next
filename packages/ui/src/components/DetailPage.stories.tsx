import type { Meta, StoryObj } from '@storybook/react-vite';
import { Bot, ListTodo, Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';
import { AppShell } from './AppShell.js';
import { Button } from './Button.js';
import { Card } from './Card.js';
import { DetailPage } from './DetailPage.js';
import { KeyValueList } from './KeyValueList.js';
import { NavItem, NavSection } from './Nav.js';
import { Section } from './Section.js';
import { Sidebar } from './Sidebar.js';
import { StatusBadge } from './StatusBadge.js';
import { Text } from './Text.js';

// A page fills AppShell's main, so every story renders the whole frame.
const meta = {
  title: 'Components/DetailPage',
  component: DetailPage,
  parameters: { layout: 'fullscreen' },
  args: { title: 'Ship the quarterly report', back: { label: 'Tasks', onBack: () => {} }, children: null },
} satisfies Meta<typeof DetailPage>;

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
            <NavItem label="Tasks" icon={ListTodo} current onSelect={() => {}} />
            <NavItem label="Agents" icon={Bot} onSelect={() => {}} />
            <NavItem label="Skills" icon={Sparkles} onSelect={() => {}} />
          </NavSection>
        </Sidebar>
      }
    >
      {children}
    </AppShell>
  );
}

const steps = [
  'Pull last quarter’s numbers from the finance sheet',
  'Compare them with the plan',
  'Draft the summary page',
  'Chart revenue by month',
  'Ask Dana to check the totals',
  'Send the report to the board',
];

// A link back to Tasks, a status beside the title and the header's actions, over a body long enough to scroll: the
// header stays at the top on desktop.
export const LinkBackStatusAndActions: Story = {
  name: 'Link back, status and actions',
  render: () => (
    <Shell>
      <DetailPage
        title="Ship the quarterly report"
        back={{ label: 'Tasks', href: '/workspace/tasks', onNavigate: (e) => e.preventDefault() }}
        status={<StatusBadge tone="warning">Needs you</StatusBadge>}
        description="Quill started this on Monday."
        actions={<Button intent="quiet">Stop</Button>}
        primaryAction={<Button intent="primary">Check in</Button>}
      >
        <Section title="About">
          <Card>
            <KeyValueList
              items={[
                { label: 'Agent', value: 'Quill' },
                { label: 'Started', value: 'Monday' },
                { label: 'Due', value: 'Friday' },
              ]}
            />
          </Card>
        </Section>
        {Array.from({ length: 4 }, (_, n) => (
          <Section key={n} title={`Week ${n + 1}`}>
            <Card>
              {steps.map((step) => (
                <Text key={step}>{step}</Text>
              ))}
            </Card>
          </Section>
        ))}
      </DetailPage>
    </Shell>
  ),
};

const LONG_TITLE =
  'Reconcile every March vendor invoice against its purchase order, flag the ones that don’t match, and send the finance team a list of what is still open';
// A task named after a link: one 123-character token with no spaces, which can't wrap at a word.
const UNBROKEN_TITLE =
  'https://reports.example.com/finance/2026/q1/vendor-invoices/march/reconciliation-export?format=csv&include=unmatched&page=1';

// A title long enough to wrap, with a status and actions, as an agent-written task name is. The title gives way: it
// wraps, and the status keeps its whole word beside it.
function LongTitlePage({ compact = false, title = LONG_TITLE }: { compact?: boolean; title?: string }) {
  return (
    <Shell compact={compact}>
      <DetailPage
        title={title}
        back={{ label: 'Tasks', href: '/workspace/tasks', onNavigate: (e) => e.preventDefault() }}
        status={<StatusBadge tone="warning">Needs you</StatusBadge>}
        description="Quill started this on Monday."
        actions={<Button intent="quiet">Stop</Button>}
        primaryAction={<Button intent="primary">Check in</Button>}
      >
        <Section title="About">
          <Card>
            <KeyValueList
              items={[
                { label: 'Agent', value: 'Quill' },
                { label: 'Started', value: 'Monday' },
              ]}
            />
          </Card>
        </Section>
      </DetailPage>
    </Shell>
  );
}

export const LongTitleAndStatus: Story = {
  name: 'Long title and status',
  render: () => <LongTitlePage />,
};

// The same page on a phone (compact), where the row is narrowest.
export const LongTitleAndStatusPhone: Story = {
  name: 'Long title and status, phone',
  tags: ['phone'],
  render: () => <LongTitlePage compact />,
};

// A title that is one long unbroken token (a link). It breaks inside the token rather than pushing the status off-screen
// or making the page scroll sideways.
export const LongUnbrokenTitleAndStatus: Story = {
  name: 'Long unbroken title and status',
  render: () => <LongTitlePage title={UNBROKEN_TITLE} />,
};

// The same page on a phone (compact).
export const LongUnbrokenTitleAndStatusPhone: Story = {
  name: 'Long unbroken title and status, phone',
  tags: ['phone'],
  render: () => <LongTitlePage compact title={UNBROKEN_TITLE} />,
};
