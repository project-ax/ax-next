import * as RadixPopover from '@radix-ui/react-popover';
import { useId, type ReactElement, type ReactNode } from 'react';
import { cx } from '../internal/cx.js';

export interface PopoverProps {
  /**
   * What opens it: phrasing content only (`Text inline`, a `StatusBadge`, an icon beside `Text inline visuallyHidden`
   * words). Its text names the trigger, and so the dialog.
   */
  summary: ReactNode;
  /**
   * Our words only, never a model's, a tool's or a person's. It names the trigger in place of the summary's text, so it
   * must contain the summary's visible words.
   */
  'aria-label'?: string;
  /** What the dialog shows. Rendered only while open. */
  children: ReactNode;
}

// Disclosure's summary, with room around it: a quiet button in muted meta type, at least 24px from md around a 16px
// icon or a meta line (ax-p-xs; WCAG 2.5.8) and the 44px touch target below md, both ways, its summary centred. Its
// words wrap anywhere, so a long unbroken run shrinks inside the button and wraps, instead of pushing the row wider than
// the screen. Nothing truncates it.
const TRIGGER = cx(
  'ax-box-border ax-inline-flex ax-max-w-full ax-min-h-touch md:ax-min-h-none ax-min-w-touch md:ax-min-w-none',
  'ax-items-center ax-justify-center',
  'ax-m-none ax-border-0 ax-rounded-sm ax-bg-transparent ax-p-xs ax-text-left ax-cursor-pointer',
  'ax-font-sans ax-text-meta ax-text-fg-muted ax-break-anywhere',
  'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring',
);

// The summary's one box: its content laid out as lines of text, under a dotted underline that says the words are a
// control. The underline reaches words only. Placed straight in the button's flex row, a StatusBadge would be a flex
// item, a block box that a text decoration carries into, so its words would be underlined too. Inside a line it is an
// atomic inline box, which a text decoration doesn't enter. An icon sits on the line's baseline.
const SUMMARY = 'ax-min-w-none ax-underline ax-decoration-dotted ax-underline-offset-2';

// Menu's overlay, with more room inside: capped in height (preset maxHeight.popover) and in width at the narrow width or
// the room Radix measured, whichever is smaller (preset maxWidth.popover), so it fits a 320px screen. Whatever it holds
// wraps anywhere: a long unbroken run (a name, a token) wraps inside the box instead of being cut off at its edge.
const CONTENT =
  'ax-z-50 ax-box-border ax-max-h-popover ax-max-w-popover ax-overflow-y-auto ax-overflow-x-hidden ax-rounded-md ax-border ax-border-solid ' +
  'ax-border-line-border ax-bg-overlay ax-p-md ax-shadow-overlay ax-font-sans ax-text-fg ax-break-anywhere focus:ax-outline-none';

/**
 * A quiet button that opens a small dialog beside it: a detail behind words in a sentence, a badge or an icon.
 *
 * - The summary is phrasing content (`Text inline`, a `StatusBadge`, an icon beside `Text inline visuallyHidden`
 *   words). It is drawn as given, a text node for text, and nothing is built from it: no title, no label, no other
 *   attribute. So a third party's words (a connector's name, a tool's) can be a summary.
 * - `'aria-label'` is our words only, never a model's, a tool's or a person's, and it must contain the visible words
 *   (WCAG 2.5.3). A badge whose two words read as a fragment takes our whole clause there.
 * - The dialog is named by its trigger (`aria-labelledby`), so it reads as what opened it.
 * - Focus moves into the dialog on open. Escape or a click outside closes it, and Escape returns focus to the trigger;
 *   a click outside leaves focus where the click put it.
 * - Tab and Shift+Tab do nothing inside a popover with no focusable content. Radix's focus scope loops Tab inside the
 *   dialog, non-modal as it is, and with nowhere to move it keeps focus on the dialog. Escape is the way out, and it
 *   returns focus to the trigger.
 * - Its children are rendered only while open. On the server it renders its closed trigger only.
 * - Non-modal and with no scroll lock, as the shadcn popover it replaces, and with no animation. Radix gives the
 *   trigger `aria-haspopup="dialog"`, `aria-expanded` and `aria-controls` (the dialog's id).
 */
export function Popover({ summary, 'aria-label': ariaLabel, children }: PopoverProps): ReactElement {
  const triggerId = useId();
  return (
    <RadixPopover.Root>
      <RadixPopover.Trigger id={triggerId} aria-label={ariaLabel} className={TRIGGER}>
        <span className={SUMMARY}>{summary}</span>
      </RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content align="start" sideOffset={4} aria-labelledby={triggerId} className={CONTENT}>
          {children}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}
