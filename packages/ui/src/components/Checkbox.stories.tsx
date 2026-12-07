import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { Stack } from '../layout/Stack.js';
import { Checkbox } from './Checkbox.js';
import type { CheckboxProps } from './Checkbox.js';

// A checkbox is controlled: the story holds its state so clicking it works in Storybook.
function Controlled(props: CheckboxProps) {
  const [checked, setChecked] = useState(props.checked);
  return <Checkbox {...props} checked={checked} onChange={setChecked} />;
}

const meta = {
  title: 'Components/Checkbox',
  component: Checkbox,
  render: (args) => <Controlled {...args} />,
  args: { label: 'Send me a summary each morning', checked: false, onChange: () => {} },
  // stories.spec.ts runs at 800px wide; a form column is 480px.
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 480 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Checkbox>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Checked: Story = { args: { checked: true } };
export const Description: Story = { args: { checked: true, description: 'Sent at 8am in your time zone.' } };
export const WithError: Story = { args: { label: 'I agree to the terms', error: 'Agree to the terms to continue.' } };
export const Disabled: Story = {
  render: () => (
    <Stack gap="md">
      <Checkbox label="Disabled, off" checked={false} onChange={() => {}} disabled />
      <Checkbox label="Disabled, on" checked onChange={() => {}} disabled />
    </Stack>
  ),
};
// A change on its way: still focusable, aria-disabled, ignores clicks.
export const Busy: Story = { args: { checked: true, busy: true } };
// The label is for screen readers only (a task step's row shows the step text itself).
export const HiddenLabel: Story = { args: { label: 'Mark step done', hideLabel: true } };

// Phone width: a 200-character label, a right-to-left override and markup-looking text show as isolated text that wraps.
export const LongLabel: Story = {
  tags: ['phone'],
  render: () => (
    <Stack gap="md">
      <Checkbox label={'L'.repeat(200)} description={'D'.repeat(200)} checked onChange={() => {}} />
      <Checkbox label={'‮gnp.exe'} checked={false} onChange={() => {}} />
      <Checkbox label="<img src=x onerror=alert(1)>" checked={false} onChange={() => {}} />
    </Stack>
  ),
};
