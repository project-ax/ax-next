/**
 * A composite: a page kept mounted while another page covers it (S8-3).
 *
 * The conversation stays mounted under the settings page: the composer owns a half-typed message and pending uploads,
 * and a reply may still be streaming. While covered it takes the `hidden` attribute, so it leaves sight and the
 * accessibility tree together, which no package part does for a whole page kept under another page (Form and Tabs take `hidden`, but only for their own content). Shown, it is a bounded column: a zero min-width, so a long
 * code line or a wide table in the thread can't push the header's toggles and the composer off a phone screen, and
 * `overflow-hidden` for the height, so the thread's scroller is bounded (a flex item that clips may shrink below its
 * content). A zero min-height class would say the same, but re-emitted in composites.css it would beat the package's
 * responsive control min-heights, and composites-css.test.ts refuses it. The aside's sheet is fixed, so the clip never
 * reaches it.
 */
import type { ReactNode } from 'react';
import { defineComposite } from '@project-ax/ui';
import { PageCovered } from '@/lib/page-covered';

const SHOWN = 'ax-flex ax-min-w-none ax-flex-1 ax-flex-col ax-overflow-hidden';

export interface KeptMountedPageProps {
  /** Another page covers this one. */
  hidden: boolean;
  children: ReactNode;
}

export const KeptMountedPage = defineComposite({
  name: 'KeptMountedPage',
  purpose:
    'A page kept mounted while another page covers it: hidden from sight and from the accessibility tree, so a half-typed message, an upload and a streaming reply survive.',
  // No class while hidden: a display class would beat the hidden attribute.
  render: ({ hidden, children }: KeptMountedPageProps) => (
    <PageCovered value={hidden}>
      <div hidden={hidden} className={hidden ? undefined : SHOWN}>
        {children}
      </div>
    </PageCovered>
  ),
});
