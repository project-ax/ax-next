import type { Meta, StoryObj } from '@storybook/react-vite';
import { Calendar, Clock, Repeat, Webhook } from 'lucide-react';
import { useState } from 'react';
import { Stack } from '../layout/Stack.js';
import { RadioGroup } from './RadioGroup.js';
import type { RadioGroupProps, RadioOption } from './RadioGroup.js';

const AGENTS: readonly RadioOption<string>[] = [
  { value: 'juniper', label: 'Juniper', description: 'Your research agent.' },
  { value: 'fern', label: 'Fern', description: 'Shared with the sales team.' },
  { value: 'scout', label: 'Scout', description: 'Not set up for Linear yet.', disabled: true },
];
const SCHEDULES: readonly RadioOption<string>[] = [
  { value: 'once', label: 'Once', icon: Calendar },
  { value: 'hourly', label: 'Every hour', icon: Clock },
  { value: 'daily', label: 'Every day', icon: Repeat },
  { value: 'webhook', label: 'From a webhook', icon: Webhook, disabled: true },
];

// A group is controlled: the story holds its value so picking an option works in Storybook.
function Controlled(props: RadioGroupProps<string>) {
  const [value, setValue] = useState(props.value);
  return <RadioGroup {...props} value={value} onChange={setValue} />;
}

const meta = {
  title: 'Components/RadioGroup',
  component: RadioGroup,
  render: (args) => <Controlled {...args} />,
  args: { label: 'Use Linear from', value: 'juniper', onChange: () => {}, options: AGENTS },
  // stories.spec.ts runs at 800px wide; a form column is 480px.
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 480 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof RadioGroup<string>>;

export default meta;
type Story = StoryObj<typeof meta>;

export const List: Story = {};
export const NothingChecked: Story = { args: { value: null, required: true } };
export const Description: Story = { args: { description: 'Each tool also has to be set to Allow on the agent you pick.' } };
export const WithError: Story = { args: { value: null, error: 'Pick an agent to continue.' } };
export const Disabled: Story = { args: { disabled: true } };
export const HiddenLabel: Story = { args: { label: 'Kind of connector', hideLabel: true } };

export const Segmented: Story = { args: { label: 'Schedule', value: 'hourly', options: SCHEDULES, appearance: 'segmented' } };
export const SegmentedNothingChecked: Story = { args: { label: 'Schedule', value: null, options: SCHEDULES, appearance: 'segmented' } };
export const SegmentedNoIcons: Story = {
  args: {
    label: 'Memory between runs',
    value: 'keep',
    appearance: 'segmented',
    options: [
      { value: 'keep', label: 'Keep' },
      { value: 'fresh', label: 'Start fresh' },
    ],
  },
};
export const SegmentedWithError: Story = {
  args: { label: 'Schedule', value: null, options: SCHEDULES, appearance: 'segmented', description: 'Times are in your time zone.', error: 'Pick a schedule.' },
};
export const SegmentedDisabled: Story = { args: { label: 'Schedule', value: 'daily', options: SCHEDULES, appearance: 'segmented', disabled: true } };

// Phone width: a 200-character name, a right-to-left override and markup-looking text show as isolated text that
// wraps, in both appearances, with no sideways page scroll.
const HOSTILE: readonly RadioOption<string>[] = [
  { value: 'long', label: `An agent named ${'x'.repeat(200)}`, description: 'D'.repeat(200) },
  { value: 'rlo', label: '‮gnp.exe' },
  { value: 'img', label: '<img src=x onerror=alert(1)>' },
];
export const LongLabel: Story = {
  tags: ['phone'],
  render: () => (
    <Stack gap="lg">
      <Controlled label={'L'.repeat(200)} value="long" onChange={() => {}} options={HOSTILE} />
      <Controlled label={'‮gnp.exe'} value="rlo" onChange={() => {}} options={HOSTILE} appearance="segmented" />
    </Stack>
  ),
};
