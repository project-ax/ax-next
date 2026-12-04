import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Stack } from '../layout/Stack.js';
import { Button } from './Button.js';
import { Tabs } from './Tabs.js';
import { Text } from './Text.js';

const meta = {
  title: 'Components/Tabs',
} satisfies Meta;

export default meta;
type Story = StoryObj;

type Section = 'skills' | 'models' | 'routines';

const sections = [
  { value: 'skills', label: 'Skills', panel: <Text>Skills the agent can use.</Text> },
  { value: 'models', label: 'Models', panel: <Text>Models the agent may run on.</Text> },
  { value: 'routines', label: 'Routines', panel: <Text>Routines that run on a schedule.</Text> },
] as const;

function ThreeTabs({ action }: { action?: ReactNode }) {
  const [value, setValue] = useState<Section>('skills');
  return <Tabs label="Agent settings" value={value} onChange={setValue} tabs={sections} action={action} />;
}

export const Default: Story = { render: () => <ThreeTabs /> };

export const WithAction: Story = { render: () => <ThreeTabs action={<Button intent="secondary">Create skill</Button>} /> };

// Phone width (the `phone` tag): long and hostile labels show as text, isolated, and wrap rather than scrolling the page sideways.
export const LongLabels: Story = {
  tags: ['phone'],
  render: function LongLabels() {
    const [value, setValue] = useState<'a' | 'b' | 'c'>('a');
    return (
      <Stack gap="md">
        <Tabs
          label="Agents"
          value={value}
          onChange={setValue}
          action={<Button intent="secondary">Pick</Button>}
          tabs={[
            { value: 'a', label: 'J'.repeat(200), panel: <Text>First</Text> },
            { value: 'b', label: '<img src=x onerror=alert(1)>', panel: <Text>Second</Text> },
            { value: 'c', label: '\u202Egnp.exe', panel: <Text>Third</Text> },
          ]}
        />
      </Stack>
    );
  },
};
