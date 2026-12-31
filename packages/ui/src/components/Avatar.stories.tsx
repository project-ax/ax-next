import type { Decorator, Meta, StoryObj } from '@storybook/react-vite';
import { Inline } from '../layout/Inline.js';
import { Avatar } from './Avatar.js';

const meta = {
  title: 'Components/Avatar',
  component: Avatar,
  args: { name: 'Quill Bot' },
} satisfies Meta<typeof Avatar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Sizes: Story = {
  render: () => (
    <Inline gap="md" align="center">
      <Avatar name="Quill Bot" size="xs" />
      <Avatar name="Quill Bot" size="sm" />
      <Avatar name="Quill Bot" size="md" />
      <Avatar name="Quill Bot" size="lg" />
    </Inline>
  ),
};

export const Shapes: Story = {
  render: () => (
    <Inline gap="md" align="center">
      <Avatar name="Quill Bot" shape="square" size="lg" />
      <Avatar name="Quill Bot" shape="round" size="lg" />
    </Inline>
  ),
};

// stories.spec.ts runs at 800px wide, so a decorator pins this story to the 390px phone width.
const phoneWidth: Decorator = (Story) => (
  <div style={{ width: 390 }}>
    <Story />
  </div>
);

export const LongName: Story = {
  decorators: [phoneWidth],
  args: { name: 'Extraordinarily-Long-Agent-Name-That-Goes-On And-On-And-On-Forever-And-Ever', size: 'lg' },
};
