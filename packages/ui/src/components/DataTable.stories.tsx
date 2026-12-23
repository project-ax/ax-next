import type { Meta, StoryObj } from '@storybook/react-vite';
import { Inbox } from 'lucide-react';
import { Inline } from '../layout/Inline.js';
import { Button } from './Button.js';
import { DataTable, type DataTableColumn } from './DataTable.js';
import { StatusBadge } from './StatusBadge.js';
import { Text } from './Text.js';

const meta = {
  title: 'Components/DataTable',
} satisfies Meta;

export default meta;
type Story = StoryObj;

interface Fact {
  id: string;
  subject: string;
  detail: string;
}

const facts: Fact[] = [
  { id: '1', subject: 'Favourite editor', detail: 'Uses Neovim for everything except spreadsheets.' },
  { id: '2', subject: 'Time zone', detail: 'Pacific. Prefers meetings before noon.' },
  { id: '3', subject: 'Team', detail: 'Platform, reporting to the head of infrastructure.' },
];

const columns: readonly DataTableColumn<Fact>[] = [
  { key: 'subject', header: 'Subject', cell: (f) => f.subject },
  { key: 'detail', header: 'Detail', cell: (f) => f.detail, grow: true },
  { key: 'actions', header: 'Actions', hideHeader: true, align: 'end', cell: () => <Button intent="secondary">Edit</Button> },
];

const base = {
  caption: 'Facts',
  columns,
  rows: facts,
  rowKey: (f: Fact) => f.id,
  loading: false,
  loadingLabel: 'Loading facts…',
  error: null,
  empty: { title: 'No facts yet', description: 'Facts the agent learns will show up here.', icon: Inbox },
};

export const Ready: Story = { render: () => <DataTable {...base} /> };
export const HiddenCaption: Story = { render: () => <DataTable {...base} hideCaption /> };
export const Loading: Story = { render: () => <DataTable {...base} rows={[]} loading /> };
export const Refreshing: Story = { render: () => <DataTable {...base} loading /> };
export const ErrorState: Story = {
  render: () => <DataTable {...base} rows={[]} error={{ message: 'Could not load facts.', onRetry: () => {} }} />,
};
export const Empty: Story = { render: () => <DataTable {...base} rows={[]} /> };

// Phone width (the `phone` tag): long and hostile cell text wraps in the grow column, with no sideways page scroll.
export const LongText: Story = {
  tags: ['phone'],
  render: () => (
    <DataTable
      {...base}
      rows={[
        { id: '1', subject: 'Jjjjjjjjjjj', detail: 'D'.repeat(200) },
        { id: '2', subject: '<img src=x>', detail: '‮gnp.exe and a long sentence that should wrap across several lines on a narrow screen.' },
      ]}
    />
  ),
};

interface Order {
  id: string;
  date: string;
  qty: string;
  note: string;
}

// Phone width: short tokens (a date, a number) stay whole beside a grow column holding one 200-character word; the
// word wraps in its own column and the page never scrolls sideways.
export const ShortTokensBesideLongWord: Story = {
  tags: ['phone'],
  render: () => (
    <DataTable<Order>
      caption="Orders"
      columns={[
        { key: 'date', header: 'Date', cell: (o) => o.date },
        { key: 'qty', header: 'Qty', align: 'end', cell: (o) => o.qty },
        { key: 'note', header: 'Note', grow: true, cell: (o) => o.note },
      ]}
      rows={[
        { id: '1', date: '2026-12-03', qty: '1,204', note: 'W'.repeat(200) },
        { id: '2', date: '2026-12-04', qty: '7', note: 'Short note' },
      ]}
      rowKey={(o) => o.id}
      loading={false}
      loadingLabel="Loading orders…"
      error={null}
      empty={{ title: 'No orders' }}
    />
  ),
};

interface Bot {
  id: string;
  name: string;
  owner: string;
  added: string;
  status: string;
}

// Phone width: five columns with a hidden caption and a hidden Actions header (Admin › Slack's team bots). Each row is a
// block with labelled lines, and nothing scrolls sideways.
export const WideHiddenCaption: Story = {
  tags: ['phone'],
  render: () => (
    <DataTable<Bot>
      caption="Team agents' own bots"
      hideCaption
      columns={[
        { key: 'name', header: 'Bot', cell: (b) => b.name },
        { key: 'owner', header: 'Set up by', cell: (b) => b.owner },
        { key: 'added', header: 'Added', cell: (b) => b.added },
        { key: 'status', header: 'Status', cell: (b) => b.status },
        { key: 'actions', header: 'Actions', hideHeader: true, align: 'end', cell: () => <Button intent="secondary">Disconnect</Button> },
      ]}
      rows={[
        { id: '1', name: 'Juniper-the-research-bot', owner: 'administrator', added: '2026-11-26', status: 'Live' },
        { id: '2', name: 'Fern', owner: 'vinay', added: '2026-11-21', status: 'Paused' },
      ]}
      rowKey={(b) => b.id}
      loading={false}
      loadingLabel="Loading the team agents' own bots"
      error={null}
      empty={{ title: 'No team agent bots yet.' }}
    />
  ),
};

interface Routine {
  id: string;
  name: string;
  enabled: boolean;
  description: string;
}

// Admin › Default routines: a name as inline code (with a "disabled" badge beside it, in a wrapping row) in a column
// sized to content, next to a long description in the grow column. The name keeps its words whole: inline code must not
// wrap anywhere, or the grow column squeezes the name's column to one character and splits the name mid-word.
export const CodeNameBesideLongText: Story = {
  render: () => (
    <DataTable<Routine>
      caption="Default routines"
      columns={[
        {
          key: 'name',
          header: 'Name',
          cell: (r) => (
            <Inline gap="xs" wrap>
              <Text role="code" inline>
                {r.name}
              </Text>
              {!r.enabled && (
                <StatusBadge tone="neutral" dot>
                  disabled
                </StatusBadge>
              )}
            </Inline>
          ),
        },
        { key: 'description', header: 'Description', grow: true, cell: (r) => r.description },
      ]}
      rows={[
        {
          id: '1',
          name: 'weekly_inbox_digest',
          enabled: true,
          description:
            'Every Monday morning, reads the past week of the shared inbox, groups the threads by customer, and posts a short digest of what is still waiting on a reply to the support channel.',
        },
        {
          id: '2',
          name: 'stale-pull-request-nudge',
          enabled: false,
          description:
            'Each weekday, finds pull requests nobody has looked at for three days and asks their authors whether they still need a review, a rebase, or a polite burial.',
        },
      ]}
      rowKey={(r) => r.id}
      loading={false}
      loadingLabel="Loading default routines…"
      error={null}
      empty={{ title: 'No default routines yet.' }}
    />
  ),
};

// Beside a column that grows, short cells keep to one line (Settings › Storage, Agent settings › Memory); a column that
// wraps breaks a long name instead of pushing the table wide.
export const ShortCellsBesideGrow: Story = {
  render: () => (
    <DataTable<Order>
      caption="Files"
      columns={[
        { key: 'note', header: 'File', grow: true, cell: (o) => o.note },
        { key: 'date', header: 'Added', cell: (o) => o.date },
        { key: 'qty', header: 'Added by', wrap: true, cell: (o) => o.qty },
      ]}
      rows={[
        { id: '1', date: '3 December 2026', qty: 'Sam Rivera', note: 'A short note' },
        { id: '2', date: '14 December 2026', qty: 'Alexandria Montgomery-Featherstonehaugh of the regional events team', note: 'W'.repeat(120) },
      ]}
      rowKey={(o) => o.id}
      loading={false}
      loadingLabel="Loading files…"
      error={null}
      empty={{ title: 'No files' }}
    />
  ),
};
