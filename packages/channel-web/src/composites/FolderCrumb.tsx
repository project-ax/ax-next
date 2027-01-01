/**
 * A composite: one ancestor folder in the Files tab's trail ("Files › reports › 2026"), a quiet button that opens it.
 *
 * Why not the package `Button`: it is `shrink-0 whitespace-nowrap`, one line and never narrower than its label, which
 * is right for an action but wrong for a folder name. Folder names come from the agent, so their length is unbounded;
 * a 60-character name pushed the trail past a 320px panel and gave the list column a sideways scrollbar. TASK-436
 * fixed the same class of problem by truncating with a `title`; here the name wraps instead, so it is always fully on
 * screen and nothing needs a hover.
 *
 * It wraps ANYWHERE (`overflow-wrap: anywhere`): a folder name is often one unbroken run (`q3_regional_breakdown`),
 * and only `anywhere` lowers its min-content width, so the crumb can shrink to the panel inside the trail's flex row.
 * The look follows the package's quiet `sm` button: muted subheading text, `md` corners, the ring on focus-visible, and
 * when pointed at a fill, on which the words are the text colour because muted ones are too faint there. It is at least
 * as tall as an `sm` control and grows with extra lines.
 * The name is only ever a React text child.
 *
 * Some class choices are about the cascade, not the look (`composites-css.test.ts`). composites.css loads after
 * ui.css, so a class it re-emits moves later and can beat a package component's own variant rule. (Tailwind scans
 * this comment too, so the classes are described here, not named.) The plain transparent-background class would beat
 * Checkbox's forced-colors fill, so the native button background is cleared under the `enabled:` variant, a selector
 * ui.css doesn't have (this button is never disabled), and the hover look is under it too. The touch-target minimum
 * height is left out, as its bare class would beat the package's `md:` control sizes. The transition is `motion-safe:`
 * for the same reason.
 */
import type { MouseEvent } from 'react';
import { defineComposite } from '@project-ax/ui';

export interface FolderCrumbProps {
  /** The folder's (fenced) display name. */
  label: string;
  onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
}

export const FolderCrumb = defineComposite({
  name: 'FolderCrumb',
  purpose: 'An ancestor folder in the Files trail: a quiet button whose agent-written name wraps instead of overflowing the panel.',
  render: ({ label, onOpen }: FolderCrumbProps) => (
    <button
      type="button"
      onClick={onOpen}
      className="ax-min-w-none ax-min-h-control-sm ax-break-anywhere ax-rounded-md ax-border-none enabled:ax-bg-transparent ax-px-sm ax-py-xs ax-text-start ax-font-sans ax-text-subheading ax-text-fg-muted ax-cursor-pointer enabled:hover:ax-bg-fill enabled:hover:ax-text-fg motion-safe:ax-transition motion-safe:ax-duration-fast motion-safe:active:ax-scale-press focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring"
    >
      {label}
    </button>
  ),
});
