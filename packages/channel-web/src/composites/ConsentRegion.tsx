/**
 * A composite: the box a consent surface's rows sit in, and the place an answer that leaves nothing behind hands focus
 * back to (TASK-427, S7b-4). The thread's grants and Today's "Your queue" are both one.
 *
 * Answering a grant can remove its row, and answering the last one takes the list (and on Today, the card around it)
 * with it. The browser drops focus that was on a removed node onto `<body>`, at the top of the document. So before the
 * row goes, it hands focus up to this box (`returnFocusToConsentRegion` finds it by `data-consent-region`), and every
 * caller draws the box OUTSIDE its "anything waiting?" gate. A box drawn inside the gate would unmount along with the
 * thing it exists to catch.
 *
 * A named `group`, not a `region`: an empty queue doesn't add a permanent landmark to every page. Its name stays true
 * with nothing in it. Code can focus it and Tab never stops on it, and keyboard focus draws the package's outline ring
 * around it, so a sighted keyboard user sees where they landed. It renders only its children, with no box of its own
 * between them, so an empty one is empty and takes no room.
 */
import type { ReactNode } from 'react';
import { defineComposite } from '@project-ax/ui';
import { CONSENT_REGION_ATTR } from '@/lib/consent-focus';

export interface ConsentRegionProps {
  /** The group's name: "Your queue", or "Permission requests for {agent}". */
  label: string;
  children?: ReactNode;
}

export const ConsentRegion = defineComposite({
  name: 'ConsentRegion',
  purpose:
    'The named group a consent surface draws its rows in, outside its "anything waiting?" gate: an answer that removes the last row hands focus back to it.',
  render: ({ label, children }: ConsentRegionProps) => (
    <div
      {...{ [CONSENT_REGION_ATTR]: '' }}
      tabIndex={-1}
      role="group"
      aria-label={label}
      className="focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring"
    >
      {children}
    </div>
  ),
});
