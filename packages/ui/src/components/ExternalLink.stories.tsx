import type { Meta, StoryObj } from '@storybook/react-vite';
import { ExternalLink } from './ExternalLink.js';
import { Text } from './Text.js';

const meta = {
  title: 'Components/ExternalLink',
} satisfies Meta;

export default meta;
type Story = StoryObj;

// An inline link in a sentence: it opens the other site in a new tab, with Markdown's link look.
export const InASentence: Story = {
  render: () => (
    <Text>
      Open <ExternalLink href="https://api.slack.com/apps">Slack's app settings</ExternalLink> and generate a token.
    </Text>
  ),
};
