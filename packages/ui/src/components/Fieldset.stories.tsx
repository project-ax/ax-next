import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { Checkbox } from './Checkbox.js';
import { Fieldset } from './Fieldset.js';
import type { FieldsetProps } from './Fieldset.js';
import { Switch } from './Switch.js';
import { TextField } from './TextField.js';

function Triggers() {
  const [schedule, setSchedule] = useState(true);
  const [webhook, setWebhook] = useState(false);
  const [hours, setHours] = useState(false);
  return (
    <>
      <Checkbox label="On a schedule" checked={schedule} onChange={setSchedule} />
      <Checkbox label="From a webhook" checked={webhook} onChange={setWebhook} />
      <Switch label="Only during active hours" checked={hours} onChange={setHours} />
    </>
  );
}

const meta = {
  title: 'Components/Fieldset',
  component: Fieldset,
  render: (args: FieldsetProps) => <Fieldset {...args} />,
  args: { legend: 'When to run', children: <Triggers /> },
  // stories.spec.ts runs at 800px wide; a form column is 480px.
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 480 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Fieldset>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Description: Story = { args: { description: 'Runs when any of these happen.' } };
export const WithError: Story = { args: { description: 'Runs when any of these happen.', error: 'Pick at least one trigger.' } };
// disabled disables every control inside (the native fieldset's own disabled).
export const Disabled: Story = {
  args: {
    legend: 'Connector details',
    disabled: true,
    children: (
      <>
        <TextField label="Name" defaultValue="Linear" />
        <Checkbox label="Ask before each call" checked onChange={() => {}} />
      </>
    ),
  },
};
export const HiddenLegend: Story = { args: { legend: 'Connector details', hideLegend: true } };

// Phone width: a 200-character legend wraps; markup-looking text stays text.
export const LongLegend: Story = {
  tags: ['phone'],
  args: { legend: 'L'.repeat(200), description: '<img src=x onerror=alert(1)>' },
};
