import type { Meta, StoryObj } from '@storybook/react-vite';
import { Copy, Search, X } from 'lucide-react';
import { Stack } from '../layout/Stack.js';
import { TextField } from './TextField.js';

const meta = {
  title: 'Components/TextField',
  component: TextField,
  args: { label: 'Agent name', placeholder: 'Juniper' },
  // stories.spec.ts runs at 800px wide; a form column is 480px.
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 480 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TextField>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const HiddenLabel: Story = {
  args: { label: 'Search chats', hideLabel: true, type: 'search', icon: Search, placeholder: 'Search chats' },
};
export const Description: Story = { args: { description: 'Your team sees this name in chat and in Slack.' } };
export const WithError: Story = {
  args: {
    label: 'Webhook URL',
    type: 'url',
    defaultValue: 'example.com/hook',
    description: 'We send each event here.',
    error: 'Start the address with https://.',
  },
};
export const Disabled: Story = { args: { disabled: true, defaultValue: 'Juniper' } };
export const Code: Story = { args: { label: 'Command', code: true, defaultValue: 'npx -y @modelcontextprotocol/server-github' } };
export const IconAndAction: Story = {
  render: () => (
    <Stack gap="lg">
      <TextField label="Search chats" hideLabel type="search" icon={Search} placeholder="Search chats" action={{ label: 'Close search', icon: X }} />
      <TextField label="Webhook URL" readOnly defaultValue="https://hooks.example.com/r/8f2c" action={{ label: 'Copy address', icon: Copy }} />
      <TextField label="Bot token" type="password" autoComplete="off" defaultValue="xoxb-not-a-real-token" />
    </Stack>
  ),
};

// Phone width (the `phone` tag): a 200-character label, a right-to-left override and markup-looking text all show as
// isolated text that wraps, with no sideways page scroll.
export const LongLabel: Story = {
  tags: ['phone'],
  render: () => (
    <Stack gap="lg">
      <TextField label={'L'.repeat(200)} description={'D'.repeat(200)} error="A long error that wraps across several lines on a narrow phone screen." />
      <TextField label={'‮gnp.exe'} />
      <TextField label="<img src=x onerror=alert(1)>" action={{ label: 'Copy', icon: Copy }} />
    </Stack>
  ),
};
