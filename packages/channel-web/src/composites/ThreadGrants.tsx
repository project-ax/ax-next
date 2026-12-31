/**
 * A composite: the frame the thread's grants list sits in, under the transcript and above the composer (TASK-351,
 * S7b-4).
 *
 * The same `GrantRow` as Today, in the frame Today gives its list (a flush card), so a grant reads as the same kind of
 * object in both places. Past the height a composer grows to, the list scrolls inside the frame: two grants each asking
 * for a key are tall enough to push the composer off screen, and a composer you can't reach is a worse bug than a list
 * you have to scroll. The box sets no tabindex of its own, since a control that takes focus scrolls itself into view.
 *
 * A list reaches 12px past its column on both sides, and a box that scrolls cuts off what sticks out of it, so this one
 * is as much wider and pads as much: the rows stay whole and their words stay where they were.
 *
 * The cap is the composer's own height cap (Tailwind scans this comment too, so the class is described here, not named).
 * The preset has no half-screen height, and this build already emits this one for `TaskProseBox`, so the cascade guard
 * (`composites-css.test.ts`) has passed it before.
 *
 * Tests find the box by its test id. It is never where focus goes: an answer that removes the last row hands focus to
 * the consent region around the frame, which outlives it.
 */
import type { ReactNode } from 'react';
import { Card, defineComposite } from '@project-ax/ui';

export interface ThreadGrantsProps {
  /** The grants list. */
  children: ReactNode;
}

export const ThreadGrants = defineComposite({
  name: 'ThreadGrants',
  purpose:
    "The thread's grants list in a flush card that scrolls past a composer's height, so the composer stays on screen; tests find it by its test id.",
  render: ({ children }: ThreadGrantsProps) => (
    <Card flush>
      <div data-testid="thread-grants" className="-ax-mx-md ax-max-h-composer ax-overflow-y-auto ax-px-md">
        {children}
      </div>
    </Card>
  ),
});
