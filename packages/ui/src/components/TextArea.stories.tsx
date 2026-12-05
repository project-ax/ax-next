import type { Meta, StoryObj } from '@storybook/react-vite';
import { Stack } from '../layout/Stack.js';
import { TextArea } from './TextArea.js';

const meta = {
  title: 'Components/TextArea',
  component: TextArea,
  args: { label: 'Instructions', placeholder: 'What should this agent always do?' },
  // stories.spec.ts runs at 800px wide; a form column is 480px.
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 480 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TextArea>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const HiddenLabel: Story = { args: { label: 'Reply', hideLabel: true, placeholder: 'Reply to the agent' } };
export const Description: Story = { args: { description: 'Plain words work best. The agent reads this before every task.' } };
export const WithError: Story = {
  args: { defaultValue: 'Always…', description: 'Up to 2,000 characters.', error: 'That is over 2,000 characters.' },
};
export const Disabled: Story = { args: { disabled: true, defaultValue: 'Answer in English.' } };
export const Code: Story = {
  args: { label: 'Environment', code: true, rows: 5, defaultValue: 'GITHUB_ORG=project-ax\nLOG_LEVEL=info' },
};

// Phone width: long and hostile labels wrap as isolated text.
export const LongLabel: Story = {
  tags: ['phone'],
  render: () => (
    <Stack gap="lg">
      <TextArea label={'L'.repeat(200)} description={'D'.repeat(200)} />
      <TextArea label={'‮gnp.exe'} error="<img src=x onerror=alert(1)>" />
    </Stack>
  ),
};
