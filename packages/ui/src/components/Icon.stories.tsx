import type { Meta, StoryObj } from '@storybook/react-vite';
import { Ban, Check, Hand, Zap } from 'lucide-react';
import { Inline } from '../layout/Inline.js';
import { Text } from './Text.js';
import { Icon } from './Icon.js';

const meta = {
  title: 'Components/Icon',
  component: Icon,
  args: { icon: Check, label: 'Allowed', tone: 'accent' },
} satisfies Meta<typeof Icon>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Labelled: Story = {
  render: () => (
    <Inline gap="lg" align="center">
      <Icon icon={Check} tone="accent" label="Allowed" />
      <Icon icon={Hand} tone="warning" label="Asks you first" />
      <Icon icon={Ban} tone="danger" label="Never" />
    </Inline>
  ),
};

export const InText: Story = {
  render: () => (
    <Text>
      <Icon icon={Zap} /> Runs on its own
    </Text>
  ),
};

export const Tones: Story = {
  render: () => (
    <Inline gap="lg" align="center">
      <Icon icon={Check} tone="accent" label="Accent" />
      <Icon icon={Check} tone="neutral" label="Neutral" />
      <Icon icon={Check} tone="info" label="Info" />
      <Icon icon={Check} tone="success" label="Success" />
      <Icon icon={Check} tone="warning" label="Warning" />
      <Icon icon={Check} tone="danger" label="Danger" />
    </Inline>
  ),
};
