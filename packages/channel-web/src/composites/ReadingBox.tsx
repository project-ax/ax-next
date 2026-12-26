/**
 * A composite: somebody else's words, in a muted box that scrolls past a screenful, so that all of it can be read
 * without pushing the buttons under it out of view.
 *
 * It has the page's own colour behind it and not `InsetBlock`'s: in the dark theme that one is the colour of the cards and
 * dialogs this stands in, and nothing would tell somebody else's words from ours. It is a little see-through only because
 * a composite can't use the plain colour: that class would come after the package's own, and undo what its parts do for
 * high contrast (`composites-css.test.ts`).
 *
 * It is a named group, and a Tab stop only while there is more in it than it shows: then the keyboard has to reach it to
 * scroll it. Some systems hide the scrollbar until something moves, so a line under the box says there is more.
 *
 * A box that scrolls cuts off what sticks out of it, so it is a little wider than its text: room for the ring around what
 * the keyboard is on.
 *
 * It grows to the height a composer grows to, like the other boxes here that scroll (`TaskProseBox` says why it is that
 * one; Tailwind scans this comment too, so the classes are described here, not named).
 */
import { useRef, type ReactNode } from 'react';
import { defineComposite, Stack, Text } from '@project-ax/ui';
import { useOverflows } from '@/lib/use-overflows';

export interface ReadingBoxProps {
  /** What is in it. */
  label: string;
  /** Said under it while there is more in it than it shows. */
  more: string;
  children: ReactNode;
}

export const ReadingBox = defineComposite({
  name: 'ReadingBox',
  purpose:
    'Text a person has to read before they answer, in a named box that scrolls past a screenful, that the keyboard can scroll, and that says when there is more.',
  render: function ReadingBox({ label, more, children }: ReadingBoxProps) {
    const box = useRef<HTMLDivElement>(null);
    const overflows = useOverflows(box);
    return (
      <Stack gap="xs">
        <div className="ax-box-border ax-break-words ax-rounded-md ax-bg-canvas/90 ax-p-md ax-font-sans ax-text-fg">
          <div
            ref={box}
            role="group"
            aria-label={label}
            tabIndex={overflows ? 0 : -1}
            className="-ax-m-xs ax-relative ax-max-h-composer ax-overflow-y-auto ax-p-xs focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring"
          >
            {/* Watched as well as the box: opening something in it makes this taller, and not always the box. */}
            <div>{children}</div>
          </div>
        </div>
        {overflows && <Text role="meta">{more}</Text>}
      </Stack>
    );
  },
});
