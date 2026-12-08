import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChevronDown, Sparkles } from 'lucide-react';
import { useState } from 'react';
import type { ComponentProps } from 'react';
import { Button } from './Button.js';
import { Composer } from './Composer.js';

const meta = {
  title: 'Components/Composer',
  // stories.spec.ts runs at 800px wide; the chat column is wider than a form, so 720px.
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 720 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj;

const none = (): void => {};
type Props = ComponentProps<typeof Composer>;

// Controlled, so a story can be typed into: Enter "sends" (clears the text), Shift+Enter adds a line.
function Live(props: Omit<Props, 'value' | 'onChange' | 'onSend'> & { initial?: string }) {
  const { initial = '', ...rest } = props;
  const [value, setValue] = useState(initial);
  return <Composer {...rest} value={value} onChange={setValue} onSend={() => setValue('')} />;
}

const attach = { accept: 'image/*,.pdf,.txt', multiple: true, onFiles: none };
const tools = (
  <Button size="sm" intent="secondary" icon={ChevronDown}>
    Auto
  </Button>
);
const mark = <Sparkles aria-hidden="true" size={20} />;

export const Default: Story = {
  render: () => <Live label="Message Quill" hideLabel placeholder="Message Quill" />,
};

export const WithAttachAndTools: Story = {
  render: () => (
    <Live
      label="Message an agent"
      hideLabel
      placeholder="Ask for something — or just say hi to get started"
      attach={attach}
      tools={tools}
      leading={mark}
      initial={'Pull last week’s numbers\nand draft the summary.'}
    />
  ),
};

export const Spacious: Story = {
  render: () => (
    <Live label="Message Quill" hideLabel placeholder="Message Quill" attach={attach} leading={mark} spacious />
  ),
};

export const Busy: Story = {
  render: () => <Composer label="Reply" hideLabel value="On it, thanks." onChange={none} onSend={none} busy sendDisabled />,
};

export const Stop: Story = {
  render: () => (
    <Composer
      label="Message Quill"
      hideLabel
      placeholder="Message Quill"
      value=""
      onChange={none}
      onSend={none}
      disabled
      sendDisabled
      attach={attach}
      leading={mark}
      onStop={none}
    />
  ),
};

export const Stopping: Story = {
  render: () => (
    <Composer
      label="Message Quill"
      hideLabel
      placeholder="Message Quill"
      value=""
      onChange={none}
      onSend={none}
      disabled
      sendDisabled
      attach={attach}
      leading={mark}
      onStop={none}
      stopping
    />
  ),
};

export const SendDisabledWithReason: Story = {
  render: () => (
    <Composer
      label="Reply"
      hideLabel
      placeholder="Reply…"
      value=""
      onChange={none}
      onSend={none}
      sendDisabled
      sendDisabledReason="Write a reply first."
      description="It’s paused, so Quill will read this once you resume it."
    />
  ),
};

export const WithError: Story = {
  render: () => (
    <Composer
      label="Reply"
      placeholder="Reply…"
      value={'x'.repeat(40)}
      onChange={none}
      onSend={none}
      error="That reply is too long. Shorten it and try again."
    />
  ),
};

// Phone width: the action row wraps nothing sideways, and a long line wraps inside the box.
export const Phone: Story = {
  tags: ['phone'],
  render: () => (
    <Live
      label="Message Quill"
      hideLabel
      placeholder="Message Quill"
      attach={attach}
      tools={tools}
      leading={mark}
      initial={`A very long first line ${'without-any-breaks-'.repeat(6)}that has to wrap.`}
    />
  ),
};
