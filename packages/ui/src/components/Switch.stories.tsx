import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { Stack } from '../layout/Stack.js';
import { Switch } from './Switch.js';
import type { SwitchProps } from './Switch.js';

// A switch is controlled: the story holds its state so clicking it works in Storybook.
function Controlled(props: SwitchProps) {
  const [checked, setChecked] = useState(props.checked);
  return <Switch {...props} checked={checked} onChange={setChecked} />;
}

const meta = {
  title: 'Components/Switch',
  component: Switch,
  render: (args) => <Controlled {...args} />,
  args: { label: 'Active hours', checked: false, onChange: () => {} },
  // stories.spec.ts runs at 800px wide; a form column is 480px.
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 480 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Switch>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Checked: Story = { args: { checked: true } };
export const Description: Story = { args: { checked: true, description: 'Only runs between 9am and 5pm.' } };
export const WithError: Story = { args: { label: 'Remember between runs', error: 'Turn this on for scheduled tasks.' } };
export const Disabled: Story = {
  render: () => (
    <Stack gap="md">
      <Switch label="Disabled, off" checked={false} onChange={() => {}} disabled />
      <Switch label="Disabled, on" checked onChange={() => {}} disabled />
    </Stack>
  ),
};
// A change on its way: still focusable, aria-disabled, ignores clicks.
export const Busy: Story = { args: { checked: true, busy: true } };
// The label is for screen readers only (a row that shows the name itself).
export const HiddenLabel: Story = { args: { label: 'Enable connector', hideLabel: true } };

// Phone width: a 200-character label, a right-to-left override and markup-looking text show as isolated text that wraps.
export const LongLabel: Story = {
  tags: ['phone'],
  render: () => (
    <Stack gap="md">
      <Switch label={'L'.repeat(200)} description={'D'.repeat(200)} checked onChange={() => {}} />
      <Switch label={'‮gnp.exe'} checked={false} onChange={() => {}} />
      <Switch label="<img src=x onerror=alert(1)>" checked={false} onChange={() => {}} />
    </Stack>
  ),
};
