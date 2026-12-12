import * as Collapsible from '@radix-ui/react-collapsible';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState, type ReactElement, type ReactNode, type Ref } from 'react';
import { cx } from '../internal/cx.js';
import { Heading } from './Heading.js';

interface DisclosureBaseProps {
  /** What it holds, in words: phrasing content only (Text inline, StatusMark, an icon). It names the button. */
  summary: ReactNode;
  /** Rendered only while open. */
  children: ReactNode;
  /** The summary button, for a caller that lands focus on it. */
  summaryRef?: Ref<HTMLButtonElement>;
  /** Put the summary button in a heading, at the level a `Heading` there gets. */
  heading?: boolean;
  /** Under the summary, open or closed, before the content. Drawn as given, outside the button: not part of its name. */
  note?: ReactNode;
}

// It opens itself, or the caller holds the state: `open` and `onOpenChange`, both or neither (ConfirmAction's union).
export type DisclosureProps = DisclosureBaseProps &
  ({ open?: never; onOpenChange?: never } | { open: boolean; onOpenChange: (open: boolean) => void });

// A quiet column: the summary line, then what it opens onto. min-w-none lets it shrink inside a flex row.
const ROOT = 'ax-flex ax-min-w-none ax-flex-col ax-items-start ax-gap-xs';

// The summary is the button: muted meta type by default (a summary's own Text sets its role), 44px tall below md (the
// touch target), no fill and no hover state. Its words wrap anywhere, so a long unbroken run (a path, a token) shrinks
// inside the button's flex row and wraps, instead of pushing the row wider than the screen. Nothing truncates it.
const SUMMARY = cx(
  'ax-box-border ax-inline-flex ax-max-w-full ax-min-h-touch md:ax-min-h-none ax-items-center ax-gap-xs',
  'ax-m-none ax-border-0 ax-rounded-sm ax-bg-transparent ax-p-none ax-text-left ax-cursor-pointer',
  'ax-font-sans ax-text-meta ax-text-fg-muted ax-break-anywhere',
  'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring',
);

const CHEVRON = 'ax-h-md ax-w-md ax-shrink-0';

const CONTENT = 'ax-box-border ax-w-full ax-min-w-none';

/**
 * A summary button that opens onto its content. Its children are rendered only while open. Closed, Radix keeps an
 * empty, `hidden` content box: the one `aria-controls` names.
 *
 * - It starts closed and opens itself, unless the caller holds the state. Then `open` says whether it is open, and a
 *   click only asks for the other state through `onOpenChange` (both or neither). A caller that starts it open, or
 *   opens it from elsewhere, holds the state.
 * - The summary names the button, so give it phrasing content only (`Text inline`, `StatusMark`, an icon): a button
 *   can't hold a `p`. It is drawn as given, a text node for text, and wraps whole. Nothing is built from it: no title,
 *   no label, no other attribute. So a tool's or a model's words can be a summary.
 * - `heading` puts the summary button in a `Heading`, at the level a `Heading` there gets (the WAI-ARIA accordion's
 *   header): one below the `Section` around it, so an `h3` in a page's section, and an `h2` with no `Section` around
 *   it. Only the button is in it.
 * - `note` is drawn under the summary, open or closed, before the content. It is drawn as given, outside the button
 *   and the heading, so it keeps its own role (a live region stays one) and isn't part of the button's name.
 * - The chevron after the summary is decorative. It swaps (right while closed, down while open) rather than rotating:
 *   the package has no base layer to set the transform variables a rotation needs.
 * - Radix gives the button `aria-expanded`, `aria-controls` (the content's id) and `data-state`.
 * - `summaryRef` reaches the button, for a caller that lands focus on it.
 */
export function Disclosure({ summary, children, summaryRef, heading, note, open, onOpenChange }: DisclosureProps): ReactElement {
  // The internal state is used only when the caller doesn't hold it. Either way, the state in force drives a controlled
  // Radix root, as ListRow's expandable row does.
  const [ownOpen, setOwnOpen] = useState(false);
  const isOpen = open ?? ownOpen;
  const change = (next: boolean): void => {
    if (open === undefined) setOwnOpen(next);
    onOpenChange?.(next);
  };
  const Chevron = isOpen ? ChevronDown : ChevronRight;
  const trigger = (
    <Collapsible.Trigger ref={summaryRef} className={SUMMARY}>
      {summary}
      <Chevron aria-hidden="true" focusable="false" className={CHEVRON} />
    </Collapsible.Trigger>
  );
  return (
    <Collapsible.Root open={isOpen} onOpenChange={change} className={ROOT}>
      {heading ? <Heading>{trigger}</Heading> : trigger}
      {note}
      <Collapsible.Content className={CONTENT}>{children}</Collapsible.Content>
    </Collapsible.Root>
  );
}
