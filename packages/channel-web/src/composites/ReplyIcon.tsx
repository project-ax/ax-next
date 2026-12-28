/**
 * A composite: one small icon in the row under a reply (`ReplyActionRow`), with one word beside it when it has news.
 *
 * THE DRAWING LINES UP, NOT THE BUTTON. A button is wider than its drawing, by more on a phone than on a computer. This
 * one hangs out of its drawing and word evenly, so the first icon starts where the reply's text does at every width, and
 * the row is no taller than its icons.
 *
 * QUIET. The package's `IconButton` draws a quiet button's icon in the colour of text, takes no word beside it, and is
 * wider than these can be when they stand close together. So the button is drawn here: grey, the word in the same grey,
 * and with a background while the pointer is on it or while what it opens is open. On a phone it is as tall as any
 * other target. The tooltip is the package's.
 *
 * It can be a popover's trigger: whatever else it is given goes to its button.
 */
import type { Ref } from 'react';
import { Brain, Check, Copy, type LucideIcon } from 'lucide-react';
import { defineComposite, Text, Tooltip } from '@project-ax/ui';

const ICONS = { copy: Copy, copied: Check, memories: Brain } satisfies Record<string, LucideIcon>;

// Its sides hang out by what the row leaves between two of them (`ReplyActionRow`), half each.
const BUTTON =
  'ax-box-border ax-flex ax-shrink-0 ax-items-center ax-gap-xs ax-whitespace-nowrap ax-rounded-md ax-border-none enabled:ax-bg-transparent ' +
  '-ax-mx-sm ax-px-sm ax-py-sm max-md:-ax-mx-md max-md:ax-min-h-touch max-md:ax-px-md ' +
  'ax-text-fg-muted ax-cursor-pointer motion-safe:ax-transition-colors motion-safe:ax-duration-fast ' +
  'enabled:hover:ax-bg-muted enabled:aria-expanded:ax-bg-muted ' +
  'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring';

export interface ReplyIconProps {
  icon: keyof typeof ICONS;
  /** Our words: the button's name, and its tooltip. It holds the `word`. */
  label: string;
  /** Our one word, on screen beside the drawing. */
  word?: string | undefined;
  onClick?: () => void;
  /** Its button. */
  ref?: Ref<HTMLButtonElement>;
}

export const ReplyIcon = defineComposite({
  name: 'ReplyIcon',
  purpose: 'One small grey icon button under a reply, with one word beside it or none, whose drawing, not its edge, lines up with the reply’s text.',
  render: ({ icon, label, word, ...button }: ReplyIconProps) => {
    const Drawing = ICONS[icon];
    return (
      <span className="ax-flex ax-h-lg ax-shrink-0 ax-items-center">
        <Tooltip label={label} repeatsName>
          <button type="button" {...button} aria-label={label} className={BUTTON}>
            <Drawing aria-hidden="true" className="ax-h-lg ax-w-lg ax-shrink-0" />
            {word !== undefined && (
              <Text role="meta" inline>
                {word}
              </Text>
            )}
          </button>
        </Tooltip>
      </span>
    );
  },
});
