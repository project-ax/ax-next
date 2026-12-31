import type { Meta, StoryObj } from '@storybook/react-vite';
import { ListChecks } from 'lucide-react';
import { Stack } from '../layout/Stack.js';
import { Button } from './Button.js';
import { Fieldset } from './Fieldset.js';
import { Section } from './Section.js';
import { StatusMark } from './StatusMark.js';
import { Text } from './Text.js';

const meta = {
  title: 'Components/Section',
  component: Section,
  args: { title: 'Your storage', children: 'placeholder' },
} satisfies Meta<typeof Section>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Plain: Story = {
  render: () => (
    <Section title="Your storage">
      <Text role="body">You are using 2 GB of 10 GB.</Text>
    </Section>
  ),
};

export const WithDescriptionAndAction: Story = {
  render: () => (
    <Section
      title="Last 24 hours"
      description="Activity from 3 people."
      action={
        <Button intent="quiet" size="sm">
          Refresh
        </Button>
      }
    >
      <Text role="body">12 chats, 4 tasks finished.</Text>
    </Section>
  ),
};

// One thing opened from a list, in the list's place on the same page: the way back sits over the title.
export const WithBack: Story = {
  render: () => (
    <Section
      title="Calendar"
      back={{ label: 'Connectors', onBack: () => {} }}
      action={
        <Button intent="quiet" size="sm">
          Remove
        </Button>
      }
    >
      <Text role="body">Connected as sam@example.com.</Text>
    </Section>
  ),
};

export const HiddenTitle: Story = {
  name: 'Hidden title',
  render: () => (
    <Section title="Runs" titleHidden>
      <Text role="body">The heading is for screen readers only; no title row takes up space.</Text>
    </Section>
  ),
};

export const Nested: Story = {
  render: () => (
    <Section title="Agents">
      <Section title="Quill">
        <Section title="Skills">
          <Text role="body">Two skills installed.</Text>
        </Section>
      </Section>
    </Section>
  ),
};

export const Scoped: Story = {
  render: () => (
    <Section title="Sign-in" scope="workspace" description="Who can join this workspace.">
      <Text role="body">Anyone with a company address.</Text>
    </Section>
  ),
};

// A mark or an icon before the words: one line, with room between them.
export const WithMark: Story = {
  render: () => (
    <Stack gap="xl">
      <Section
        title={
          <>
            <StatusMark tone="warning" />
            Needs you{' '}
            <Text inline role="meta">
              2
            </Text>
          </>
        }
      >
        <Text>Two tasks are waiting.</Text>
      </Section>
      <Section
        title={
          <>
            <ListChecks aria-hidden="true" width={14} height={14} />
            Steps
          </>
        }
      >
        <Text>Three of five done.</Text>
      </Section>
    </Stack>
  ),
};

// However small the gap of the column it sits in, a title keeps more room above it than below it.
export const RoomAbove: Story = {
  render: () => (
    <Stack gap="section">
      {(['none', 'xs', 'sm', 'md', 'lg', 'xl'] as const).map((gap) => (
        <Stack key={gap} gap={gap}>
          <Text>{`A block in a column with the ${gap} gap.`}</Text>
          <Section title={`Under it, ${gap}`}>
            <Text>The section’s own words.</Text>
          </Section>
        </Stack>
      ))}
      <Fieldset legend="A group of controls">
        <Text>A line in the group.</Text>
        <Section title="Under it, in a group">
          <Text>The section’s own words.</Text>
        </Section>
      </Fieldset>
    </Stack>
  ),
};
