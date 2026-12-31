/**
 * A composite: the box one conversation turn sits in, so something outside the thread can point at it (TASK-627,
 * TASK-642): the memory rail's "from your message" / "from my reply" link, and its hover preview.
 *
 * The rail and the thread are siblings, so `lib/thread-jump.ts` works from the DOM: it finds the anchor by
 * `data-turn-id` (or one of the space-separated `data-turn-ids` of a folded reply) and sets `data-highlight` on it,
 * "preview" on hover and "flash" for a moment after a jump. This box paints that with the preset's `highlight:`
 * variant: the fill of the row you're on, behind the turn. Every text colour is measured on it (the package's contrast
 * test). No prop threads through the thread, so hovering a row in the rail does not
 * re-render every turn.
 *
 * The box bleeds `md` past the turn on each side (`-mx` against `px`), as a list's rows do, and `xs` above and below, so
 * the highlight has room to breathe and the turn's own text does not move. Ids are opaque strings: they are written as attribute values
 * and compared with `getAttribute`, never spliced into a selector.
 */
import type { ReactNode } from 'react';
import { defineComposite } from '@project-ax/ui';

export interface TurnAnchorProps {
  /** The turn's id, for a source link to find. */
  turnId: string;
  /** Every turn id a folded reply stands for, space-separated (`reply-groups.ts`). */
  turnIds?: string;
  testId?: string;
  children: ReactNode;
}

export const TurnAnchor = defineComposite({
  name: 'TurnAnchor',
  purpose: 'Marks one conversation turn so a memory can point at it from outside the thread, and shows the pointing as a highlight.',
  render: ({ turnId, turnIds, testId, children }: TurnAnchorProps) => (
    <div
      data-turn-id={turnId}
      data-turn-ids={turnIds}
      data-testid={testId}
      className="-ax-mx-md -ax-my-xs ax-rounded-md ax-px-md ax-py-xs motion-safe:ax-transition-colors motion-safe:ax-duration-fast highlight:ax-bg-selected"
    >
      {children}
    </div>
  ),
});
