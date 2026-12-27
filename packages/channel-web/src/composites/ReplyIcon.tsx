/**
 * A composite: one small icon in the row under a reply (`ReplyActionRow`).
 *
 * THE DRAWING LINES UP, NOT THE BUTTON. A button is wider than its icon, by more on a phone than on a computer. This one
 * sits in a box the size of its icon and hangs out of it evenly, so the first icon starts where the reply's text does at
 * every width, and the row is no taller than its icons.
 *
 * QUIET. The package draws a quiet button's icon in the colour of text, and marks the button only while the pointer is
 * on it. This one is grey, and keeps its background while what it opens is open.
 *
 * It can be a popover's trigger: whatever else it is given goes to its button.
 */
import { forwardRef, type Ref } from 'react';
import { Brain, Check, Copy, type LucideIcon } from 'lucide-react';
import { defineComposite, IconButton } from '@project-ax/ui';

const inGrey = (Drawing: LucideIcon): LucideIcon => {
  const Grey: LucideIcon = forwardRef(() => <Drawing aria-hidden="true" className="ax-h-lg ax-w-lg ax-shrink-0 ax-text-fg-muted" />);
  Grey.displayName = 'GreyIcon';
  return Grey;
};
const ICONS = { copy: inGrey(Copy), copied: inGrey(Check), memories: inGrey(Brain) };

export interface ReplyIconProps {
  icon: keyof typeof ICONS;
  /** Our words: the button's name, and its tooltip. */
  label: string;
  onClick?: () => void;
  /** Its button. */
  ref?: Ref<HTMLButtonElement>;
}

export const ReplyIcon = defineComposite({
  name: 'ReplyIcon',
  purpose: 'One small grey icon button under a reply, whose drawing, not its edge, lines up with the reply’s text.',
  render: ({ icon, ...button }: ReplyIconProps) => (
    <span className="ax-flex ax-h-lg ax-w-lg ax-shrink-0 ax-items-center ax-justify-center">
      <span className="ax-flex ax-shrink-0 ax-rounded-md open-within:ax-bg-muted">
        <IconButton {...button} icon={ICONS[icon]} size="sm" />
      </span>
    </span>
  ),
});
