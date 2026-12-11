import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from './Button.js';
import { Section } from './Section.js';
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
