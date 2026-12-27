/**
 * A composite: the row under a finished reply, with its small icons (`ReplyIcon`) and then its time.
 *
 * The gap is what the icons' buttons hang out by, and a little more. On a phone, where they hang out furthest, the row
 * stands off the reply by that much too.
 */
import type { ReactNode } from 'react';
import { defineComposite, Text } from '@project-ax/ui';

export interface ReplyActionRowProps {
  /** A `ReplyIcon` each, or the popover one opens. */
  copy?: ReactNode;
  memories?: ReactNode;
  /** A `Timestamp`. */
  time?: ReactNode;
}

export const ReplyActionRow = defineComposite({
  name: 'ReplyActionRow',
  purpose: 'The row under a finished reply: its small icons, close together, and then its time.',
  render: ({ copy, memories, time }: ReplyActionRowProps) => (
    <div data-testid="reply-actions" className="ax-flex ax-min-w-none ax-items-center ax-gap-xl max-md:ax-mt-xs max-md:ax-gap-section">
      {copy}
      {memories}
      {time !== undefined && (
        <Text role="caption" inline>
          {time}
        </Text>
      )}
    </div>
  ),
});
