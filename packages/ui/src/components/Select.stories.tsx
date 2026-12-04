import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { Stack } from '../layout/Stack.js';
import { Select } from './Select.js';
import type { SelectOption, SelectProps } from './Select.js';

const MODELS: readonly SelectOption[] = [
  { value: 'anthropic/claude-sonnet', label: 'Claude Sonnet' },
  { value: 'anthropic/claude-opus', label: 'Claude Opus' },
  { value: 'anthropic/claude-haiku', label: 'Claude Haiku' },
  { value: 'openai/retired', label: 'Retired model', disabled: true },
];

// A select is controlled: the story holds its value so picking an option works in Storybook.
function Controlled(props: SelectProps) {
  const [value, setValue] = useState(props.value);
  return <Select {...props} value={value} onChange={setValue} />;
}

const meta = {
  title: 'Components/Select',
  component: Select,
  render: (args) => <Controlled {...args} />,
  args: { label: 'Model', value: 'anthropic/claude-sonnet', onChange: () => {}, options: MODELS },
  // stories.spec.ts runs at 800px wide; a form column is 480px.
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 480 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Select>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { args: { description: 'Used for new chats.' } };
export const Placeholder: Story = { args: { value: '', placeholder: 'Choose a model', required: true } };
// #401: an agent on a model that's no longer offered shows that model, never the first option.
export const ValueNotInOptions: Story = { args: { value: 'anthropic/claude-2.1' } };
export const WithError: Story = { args: { value: '', placeholder: 'Choose a model', error: 'Pick a model for this agent.' } };
export const Disabled: Story = { args: { disabled: true } };

// Phone width: a long label wraps; a long option is clipped inside the select, never widening the page.
export const LongOption: Story = {
  tags: ['phone'],
  render: () => (
    <Stack gap="lg">
      <Controlled
        label={'L'.repeat(200)}
        value="long"
        onChange={() => {}}
        options={[{ value: 'long', label: `An agent named ${'x'.repeat(200)}` }, ...MODELS]}
      />
      <Controlled label={'‮gnp.exe'} value={`anthropic/${'y'.repeat(120)}`} onChange={() => {}} options={MODELS} />
    </Stack>
  ),
};
