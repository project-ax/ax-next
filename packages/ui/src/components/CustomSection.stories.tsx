import type { Meta, StoryObj } from '@storybook/react-vite';
import { CustomSection, defineComposite } from './CustomSection.js';
import { Stack } from '../layout/Stack.js';
import { Text } from './Text.js';

const Summary = defineComposite({
  name: 'Summary',
  purpose: 'Story-only composite: a title over a muted line.',
  render: (_props: Record<never, never>) => (
    <Stack gap="xs">
      <Text role="body">Quarterly review</Text>
      <Text role="caption">Built only from Stack and Text.</Text>
    </Stack>
  ),
});

const meta = {
  title: 'Components/CustomSection',
  component: CustomSection,
  args: { reason: 'placeholder', children: <Summary /> },
} satisfies Meta<typeof CustomSection>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WrapsOneComposite: Story = {
  render: () => (
    <CustomSection reason="The design system has no review summary yet.">
      <Summary />
    </CustomSection>
  ),
};
