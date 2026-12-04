import type { Meta, StoryObj } from '@storybook/react-vite';
import { Inbox } from 'lucide-react';
import { Button } from './Button.js';
import { DataTable, type DataTableColumn } from './DataTable.js';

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
        { id: '1', subject: 'J'.repeat(40), detail: 'D'.repeat(200) },
        { id: '2', subject: '<img src=x onerror=alert(1)>', detail: '‮gnp.exe and a long sentence that should wrap across several lines on a narrow screen.' },
      ]}
    />
  ),
};
