/**
 * A composite: the box one conversation turn sits in, so something outside the thread can point at it (TASK-627,
 * TASK-642): the memory rail's "from your message" / "from my reply" link, and its hover preview.
 *
 * The rail and the thread are siblings, so `lib/thread-jump.ts` works from the DOM: it finds the anchor by
 * `data-turn-id` (or one of the space-separated `data-turn-ids` of a folded reply) and sets `data-highlight` on it,
 * "preview" on hover and "flash" for a moment after a jump. This box paints that with the preset's `highlight:`
 * variant: a warning-soft fill and a warning edge, only a tint BEHIND the turn (nothing is painted as warning text on
 * it, so there is no new contrast pair). No prop threads through the thread, so hovering a row in the rail does not
 * re-render every turn.
 *
 * The box bleeds `sm` past the turn on each side (`-mx` against `px`) and `xs` above and below, so the highlight has
 * room to breathe and the turn's own text does not move. Ids are opaque strings: they are written as attribute values
 * and compared with `getAttribute`, never spliced into a selector.
 *
 * `highlight:ax-ring-1` writes `box-shadow` from `--tw-ring-*` variables whose defaults come from the app's own
 * `@tailwind base` layer (`index.css`); the composites build emits utilities only.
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
      className="-ax-mx-sm -ax-my-xs ax-rounded-lg ax-px-sm ax-py-xs motion-safe:ax-transition-colors motion-safe:ax-duration-fast highlight:ax-bg-status-warning-soft highlight:ax-ring-1 highlight:ax-ring-status-warning"
    >
      {children}
    </div>
  ),
});
