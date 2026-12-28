/**
 * A composite: the row under a finished reply, with its small icons (`ReplyIcon`) and then its time.
 *
 * The icons stand as close together as their buttons can without one lying over the other: the gap between two is what
 * they hang out by. The time stands further off. On a phone, where the buttons are tallest, the row stands off the reply
 * by a little more.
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
      {(copy !== undefined || memories !== undefined) && (
        <span className="ax-flex ax-items-center ax-gap-lg max-md:ax-gap-xl">
          {copy}
          {memories}
        </span>
      )}
      {time !== undefined && (
        <Text role="caption" inline>
          {time}
        </Text>
      )}
    </div>
  ),
});
