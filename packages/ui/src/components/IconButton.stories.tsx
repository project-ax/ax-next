import * as Tooltip from '@radix-ui/react-tooltip';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Download, ExternalLink, Plus, Trash2 } from 'lucide-react';
import { ButtonBase } from '../internal/ButtonBase.js';
import { Inline } from '../layout/Inline.js';
import { TOOLTIP_CLASS, TOOLTIP_REASON_CLASS, TOOLTIP_TEXT_CLASS } from '../internal/tooltip.js';
import { IconButton } from './IconButton.js';

const meta = {
  title: 'Components/IconButton',
  component: IconButton,
  args: { label: 'Add item', icon: Plus },
} satisfies Meta<typeof IconButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Quiet: Story = { args: { intent: 'quiet' } };
export const Primary: Story = { args: { intent: 'primary' } };
export const Secondary: Story = { args: { intent: 'secondary' } };
export const Busy: Story = { args: { busy: true } };
export const Sizes: Story = {
  render: () => (
    <Inline gap="md">
      <IconButton label="Add item" icon={Plus} size="md" />
      <IconButton label="Remove item" icon={Trash2} size="sm" />
    </Inline>
  ),
};

// IconButton has no defaultOpen prop (a public prop would be a stray escape hatch), so this assembles the same tree with the tooltip forced open.
export const TooltipOpen: Story = {
  render: () => (
    <>
      <Tooltip.Provider>
        <Tooltip.Root defaultOpen>
          <Tooltip.Trigger asChild>
            <ButtonBase intent="quiet" size="md" icon={Plus} iconOnly aria-label="Add item" />
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content className={TOOLTIP_CLASS} side="bottom" sideOffset={4}>
              Add item
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>
      </Tooltip.Provider>
    </>
  ),
};

// Disabled with a reason: still focusable, and the tooltip carries the reason. Forced open like TooltipOpen above.
export const DisabledWithReason: Story = {
  render: () => (
    <Tooltip.Provider>
      <Tooltip.Root defaultOpen>
        <Tooltip.Trigger asChild>
          <ButtonBase intent="quiet" size="md" icon={Plus} iconOnly softDisabled aria-label="Add item" />
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content className={TOOLTIP_CLASS} side="bottom" sideOffset={4}>
            <bdi className={TOOLTIP_TEXT_CLASS}>Add item</bdi>
            <bdi className={TOOLTIP_REASON_CLASS}>Only the task's owner can change it.</bdi>
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  ),
};

// The link form: an <a href> named by `label`, with the same tooltip.
export const Link: Story = {
  render: () => (
    <Inline gap="md">
      <IconButton label="Open task" icon={ExternalLink} href="#/tasks/42" />
      <IconButton label="Download report" icon={Download} href="#/files/report.csv" download="report.csv" intent="secondary" />
    </Inline>
  ),
};
