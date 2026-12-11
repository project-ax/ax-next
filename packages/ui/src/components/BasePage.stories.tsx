import type { Meta, StoryObj } from '@storybook/react-vite';
import { Download, FileText } from 'lucide-react';
import { BasePage } from './BasePage.js';
import { Button } from './Button.js';
import { EmptyState } from './EmptyState.js';
import { Text } from './Text.js';
import { Timestamp } from './Timestamp.js';

// A full-screen page is the whole screen: it renders its own main, never inside AppShell. The `phone` tag renders at phone width.
const meta = {
  title: 'Components/BasePage',
  component: BasePage,
  parameters: { layout: 'fullscreen' },
  args: { title: 'Q3 pipeline', children: null },
} satisfies Meta<typeof BasePage>;

export default meta;
type Story = StoryObj<typeof meta>;

function Shared() {
  return (
    <BasePage
      title="Q3 pipeline"
      description={
        <>
          Made by Deal Desk, <Timestamp value="2026-12-08T09:00:00Z" now={new Date("2026-12-09T09:00:00Z")} />
        </>
      }
      primaryAction={
        <Button intent="primary" icon={Download}>
          Download
        </Button>
      }
    >
      <EmptyState icon={FileText} title="Nothing to preview" description="This file has no preview." />
      <Text role="caption">Shared by a link. Anyone with it can view.</Text>
    </BasePage>
  );
}

export const SharedPage: Story = { render: () => <Shared /> };

export const SharedPagePhone: Story = { tags: ['phone'], render: () => <Shared /> };

// A 120-character title with no spaces: PageHeader breaks it anywhere, so the page never scrolls sideways.
export const LongUnbrokenTitlePhone: Story = {
  tags: ['phone'],
  render: () => (
    <BasePage title={'Q3pipelineforecast'.repeat(7).slice(0, 120)}>
      <Text role="caption">Shared by a link. Anyone with it can view.</Text>
    </BasePage>
  ),
};
