import type { Meta, StoryObj } from '@storybook/react-vite';
import { Inline } from '../layout/Inline.js';
import { Stack } from '../layout/Stack.js';
import { BulletItem, BulletList } from './BulletList.js';
import { Button } from './Button.js';
import { ExternalLink } from './ExternalLink.js';
import { Notice } from './Notice.js';
import { Text } from './Text.js';

const meta = {
  title: 'Components/BulletList',
} satisfies Meta;

export default meta;
type Story = StoryObj;

// A short list a caller builds from data: each item drawn as given, as text.
export const Basic: Story = {
  render: () => (
    <BulletList label="What this request also asked for">
      <BulletItem>A Linear API key</BulletItem>
      <BulletItem>Read access to the Design team&apos;s projects</BulletItem>
      <BulletItem>
        <Text role="code" inline>
          search_issues
        </Text>
      </BulletItem>
    </BulletList>
  ),
};

// Inside a Notice, with a link and a button in each item (the Slack leftover-app note).
export const InANotice: Story = {
  render: () => (
    <Notice tone="info">
      <Stack gap="sm">
        <Text role="meta">We couldn&apos;t confirm these Slack apps were deleted, so they may still be on Slack:</Text>
        <BulletList label="Slack apps we couldn't delete">
          <BulletItem>
            <Inline gap="sm" wrap>
              <ExternalLink href="https://api.slack.com/apps/A01">Juniper</ExternalLink>
              <Button intent="quiet" size="sm" onClick={() => {}}>
                I deleted it
              </Button>
            </Inline>
          </BulletItem>
          <BulletItem>
            <Inline gap="sm" wrap>
              <ExternalLink href="https://api.slack.com/apps/A02">Fern</ExternalLink>
              <Button intent="quiet" size="sm" onClick={() => {}}>
                I deleted it
              </Button>
            </Inline>
          </BulletItem>
        </BulletList>
        <Text role="meta">Delete them on Slack, then tell us here.</Text>
      </Stack>
    </Notice>
  ),
};
