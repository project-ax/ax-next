import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef } from 'react';
import { Stack } from '../layout/Stack.js';
import { Button } from './Button.js';
import { Text } from './Text.js';

const meta = {
  title: 'Components/Text',
  component: Text,
  args: { children: 'The quick brown fox jumps over the lazy dog.' },
} satisfies Meta<typeof Text>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Body: Story = { args: { role: 'body' } };
export const BodyStrong: Story = { args: { role: 'body-strong' } };
export const Meta_: Story = { name: 'Meta', args: { role: 'meta' } };
export const Caption: Story = { args: { role: 'caption' } };
export const Code: Story = { args: { role: 'code', children: 'pnpm --filter @project-ax/ui stories:test' } };

export const AllRoles: Story = {
  render: () => (
    <Stack gap="sm">
      <Text role="body">Body: the quick brown fox jumps over the lazy dog.</Text>
      <Text role="body-strong">Body strong: the quick brown fox jumps over the lazy dog.</Text>
      <Text role="meta">Meta: updated 3 minutes ago</Text>
      <Text role="caption">Caption: a short note under something</Text>
      <Text role="code">const answer = 42;</Text>
    </Stack>
  ),
};

export const InlineRoles: Story = {
  render: () => (
    <Text>
      Body text with <Text inline role="body-strong">strong words</Text>, a{' '}
      <Text inline role="meta">meta aside</Text> and <Text inline role="code">inline code</Text>.
    </Text>
  ),
};

// Still going: a band of light sweeps across the words. Reduced motion and forced colours show them plain.
export const Working: Story = { args: { role: 'meta', working: true, children: 'Thinking…' } };

// A landing: where code moves focus when it has an answer to show. Tab never stops on it; the button moves focus there,
// and the ring shows when a key pressed the button.
function LandingDemo() {
  const answer = useRef<HTMLElement>(null);
  return (
    <Stack gap="md" align="start">
      <Text landing ref={answer}>
        Approved. Quill can send the weekly report to the team.
      </Text>
      <Button onClick={() => answer.current?.focus()}>Move focus to the answer</Button>
    </Stack>
  );
}

export const Landing: Story = { render: () => <LandingDemo /> };

export const Truncate: Story = {
  args: {
    truncate: true,
    children:
      'This line is far too long to fit in the frame, so it stops with an ellipsis instead of wrapping onto a second line, which is what truncate is for in lists and table cells where every row must stay one line tall.',
  },
};

export const WrittenText: Story = {
  name: 'Written text',
  args: {
    wrap: 'lines',
    children:
      'Notes from the agent:\nsee https://example.com/a/very/long/path/that/has/no/spaces/in/it/at/all/and/keeps/going/and/going/forever\nthen reply.',
  },
};

// Spoken: the shown words are short; a screen reader says the sentence instead.
export const Spoken: Story = {
  render: () => (
    <Stack gap="sm">
      <Text role="body-strong" spoken="Steps · 1 of 2 done">1/2</Text>
      <Text role="caption" spoken="Updated 2 hours ago">2 hr ago</Text>
    </Stack>
  ),
};

// Live: changes are read out. The empty line takes no room, so the Stack's gap holds no blank line.
export const Live: Story = {
  render: () => (
    <Stack gap="sm">
      <Text>First line</Text>
      <Text live="polite">{''}</Text>
      <Text>Third line</Text>
      <Text live="polite" role="meta">Saved just now</Text>
    </Stack>
  ),
};
