import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Stack } from '../layout/Stack.js';
import { Announcer } from './Announcer.js';
import { Button } from './Button.js';
import { Text } from './Text.js';

const meta = {
  title: 'Components/Announcer',
  component: Announcer,
} satisfies Meta<typeof Announcer>;

export default meta;
type Story = StoryObj<typeof meta>;

// A live region draws nothing, so the line above it says what a screen reader hears.
export const Default: Story = {
  render: () => (
    <Stack gap="sm">
      <Text role="meta">A screen reader hears the region below. It draws nothing on the page.</Text>
      <Announcer>Your agent is waiting for your answer.</Announcer>
    </Stack>
  ),
};

function SaidAgainDemo() {
  const [count, setCount] = useState(0);
  return (
    <Stack gap="sm">
      <Text role="meta">The region below says the same words each time the button is pressed.</Text>
      <Button intent="secondary" onClick={() => setCount((n) => n + 1)}>
        Say it again
      </Button>
      <Announcer sequence={count}>{count > 0 ? 'Remembered again.' : ''}</Announcer>
    </Stack>
  );
}

export const SaidAgain: Story = { render: () => <SaidAgainDemo /> };
