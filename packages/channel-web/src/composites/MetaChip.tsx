/**
 * A composite: an icon and at most a couple of words ("20 min", "Nov 3"), a short fact whose whole sentence shows in a
 * tooltip on hover and on keyboard focus.
 *
 * WORDS MOVE INTO TOOLTIPS, NEVER OUT OF THE PAGE. The design replaces meta text with icons, so every chip carries its
 * full sentence in two places: the package `Tooltip` for sighted pointer and keyboard users, and the chip's own words
 * for a screen reader (the label's `spoken` words, or hidden text when there is no label). The shown label is hidden
 * from a screen reader so the sentence isn't read twice, and `Tooltip repeatsName` keeps the open tooltip from adding
 * the same words as a description.
 *
 * The chip is a Tab stop, so the tooltip opens for a keyboard user, with the package's outline ring on keyboard focus.
 *
 * `description` and `label` are our words, or words the page already shows; they are only ever React text children.
 */
import type { LucideIcon } from 'lucide-react';
import { defineComposite, Text, Tooltip } from '@project-ax/ui';

export interface MetaChipProps {
  icon: LucideIcon;
  /** A couple of words beside the icon ("20 min", "Nov 3"); a screen reader hears `description` instead. */
  label?: string | undefined;
  /** The whole sentence: the tooltip on hover and keyboard focus, and what a screen reader hears. Our words. */
  description: string;
}

// The ring is the package's landing ring: the outline its buttons draw on keyboard focus.
const CHIP =
  'ax-inline-flex ax-shrink-0 ax-items-center ax-gap-xs ax-rounded-sm ax-text-fg-muted focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring';

export const MetaChip = defineComposite({
  name: 'MetaChip',
  purpose:
    'An icon and a couple of words that stand for a whole sentence: the sentence shows in a tooltip on hover and keyboard focus, and a screen reader hears it once.',
  render: ({ icon: Icon, label, description }: MetaChipProps) => (
    <Tooltip label={description} repeatsName>
      <span tabIndex={0} className={CHIP}>
        <Icon aria-hidden="true" className="ax-h-lg ax-w-lg" />
        {label !== undefined ? (
          <Text role="meta" inline spoken={description}>
            {label}
          </Text>
        ) : (
          <Text inline visuallyHidden>
            {description}
          </Text>
        )}
      </span>
    </Tooltip>
  ),
});
