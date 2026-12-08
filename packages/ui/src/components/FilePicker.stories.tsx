import type { Meta, StoryObj } from '@storybook/react-vite';
import { Paperclip } from 'lucide-react';
import { Inline } from '../layout/Inline.js';
import { FilePicker } from './FilePicker.js';

const meta = {
  title: 'Components/FilePicker',
} satisfies Meta;

export default meta;
type Story = StoryObj;

const none = (): void => {};

export const Default: Story = {
  render: () => <FilePicker label="Upload" accept="image/png,image/jpeg" onFiles={none} />,
};

// A row of look-alike pickers each carry a fuller name that still contains the visible label.
export const Intents: Story = {
  render: () => (
    <Inline gap="sm">
      <FilePicker label="Upload" aria-label="Upload light logo" accept="image/png" size="sm" onFiles={none} />
      <FilePicker label="Choose an image" intent="secondary" accept="image/png" onFiles={none} />
      <FilePicker label="Add files" intent="primary" accept="*/*" multiple onFiles={none} />
    </Inline>
  ),
};

export const IconOnly: Story = {
  render: () => <FilePicker label="Attach a file" hideLabel icon={Paperclip} accept="*/*" multiple onFiles={none} />,
};

export const Disabled: Story = {
  render: () => (
    <Inline gap="sm">
      <FilePicker label="Upload" accept="image/png" disabled onFiles={none} />
      <FilePicker label="Attach a file" hideLabel icon={Paperclip} accept="*/*" disabled onFiles={none} />
    </Inline>
  ),
};
