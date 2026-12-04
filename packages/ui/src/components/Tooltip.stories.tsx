import * as RadixTooltip from '@radix-ui/react-tooltip';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from './Button.js';
import { TOOLTIP_CLASS, TOOLTIP_TEXT_CLASS } from '../internal/tooltip.js';
import { Tooltip } from './Tooltip.js';

const meta = {
  title: 'Components/Tooltip',
  component: Tooltip,
  args: { label: 'Needs an owner', children: <button type="button">Hover or focus me</button> },
} satisfies Meta<typeof Tooltip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const RepeatsName: Story = { args: { repeatsName: true, label: 'Hover or focus me' } };

// Tooltip has no defaultOpen prop, so the screenshot assembles the same tree with the tip forced open.
export const Open: Story = {
  render: () => (
    <RadixTooltip.Provider>
      <RadixTooltip.Root defaultOpen>
        <RadixTooltip.Trigger asChild>
          <Button intent="secondary">Assign</Button>
        </RadixTooltip.Trigger>
        <RadixTooltip.Portal>
          <RadixTooltip.Content className={TOOLTIP_CLASS} side="bottom" sideOffset={4}>
            <bdi className={TOOLTIP_TEXT_CLASS}>Needs an owner</bdi>
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      </RadixTooltip.Root>
    </RadixTooltip.Provider>
  ),
};
