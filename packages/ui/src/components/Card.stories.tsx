import type { Meta, StoryObj } from '@storybook/react-vite';
import { Stack } from '../layout/Stack.js';
import { Card } from './Card.js';
import { InsetBlock } from './InsetBlock.js';
import { List, ListRow } from './List.js';
import { Text } from './Text.js';

const meta = {
  title: 'Components/Card',
  component: Card,
  args: { children: 'placeholder' },
} satisfies Meta<typeof Card>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Card label="Summary">
      <Stack gap="sm">
        <Text role="body-strong">Weekly summary</Text>
        <Text role="meta">Posted every Friday morning.</Text>
      </Stack>
    </Card>
  ),
};

// A List brings its own space, and its highlight sticks out on both sides: a flush card adds none and cuts nothing off.
export const Flush: Story = {
  render: () => (
    <Card flush label="Agents">
      <List label="Agents">
        {['Quill', 'Juniper', 'Fern'].map((n) => (
          <ListRow key={n} title={n} onOpen={() => {}} />
        ))}
      </List>
    </Card>
  ),
};

export const WithInsetBlock: Story = {
  render: () => (
    <Card>
      <Stack gap="md">
        <Text role="body-strong">Reply preview</Text>
        <InsetBlock>
          <Text role="body">Thanks for the report. I'll have the reconciled numbers to you by Friday.</Text>
        </InsetBlock>
      </Stack>
    </Card>
  ),
};
