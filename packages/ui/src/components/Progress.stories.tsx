import type { Meta, StoryObj } from '@storybook/react-vite';
import { Stack } from '../layout/Stack.js';
import { Progress } from './Progress.js';
import { Text } from './Text.js';

const meta = {
  title: 'Components/Progress',
  component: Progress,
  args: { label: 'Upload', value: 0 },
} satisfies Meta<typeof Progress>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};

export const Half: Story = { args: { value: 50 } };

export const Full: Story = { args: { value: 100 } };

// A value past the end holds at the end: the bar never overflows its track.
export const OverMax: Story = {
  render: () => (
    <Stack gap="sm">
      <Text role="meta">6 GB of 5 GB used: the bar tops out at the end of the track.</Text>
      <Progress label="Storage used" value={6} max={5} valueText="6 GB of 5 GB used" />
    </Stack>
  ),
};
