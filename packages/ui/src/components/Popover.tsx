import * as RadixPopover from '@radix-ui/react-popover';
import { useId, useRef, type ReactElement, type ReactNode, type RefObject } from 'react';
import { cx } from '../internal/cx.js';
import { FOCUS_RING } from '../internal/focus.js';
import { OVERLAY_PANEL } from '../internal/overlay.js';
import { TightRowContext } from '../internal/tight-row.js';

export type PopoverProps = SummaryPopoverProps | AnchoredPopoverProps;

/** Why the anchored form closed: Escape, or a click or focus outside it. */
export type PopoverCloseReason = 'escape' | 'outside';

export interface SummaryPopoverProps {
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
  // One form or the other: the package draws this form's trigger.
  trigger?: never;
}

export interface AnchoredPopoverProps {
  /**
   * The control that opens it: a package Button or IconButton element. Radix merges aria-haspopup, aria-expanded,
   * aria-controls, onClick and ref onto it (Menu's trigger contract). A trigger that is aria-disabled (busy, or disabled
   * with a reason) never opens: the package button swallows its click, Radix's onClick with it.
   */
  trigger: ReactElement;
  open: boolean;
  /**
   * `reason` says why it closed: `'escape'`, or `'outside'` (a click or focus outside). It is undefined when it opens,
   * and when its trigger closes it. A caller that moves focus itself (`returnFocus={false}`) keys off it: Escape hands
   * focus back, a click outside leaves it where the click put it.
   */
  onOpenChange: (open: boolean, reason?: PopoverCloseReason) => void;
  /** Our words only; names the dialog. Never a task title, a name or third-party text. */
  label: string;
  /** Focus on open; default: Radix's (the first focusable inside). */
  initialFocus?: RefObject<HTMLElement | null> | undefined;
  /** false: the caller moves focus after closing. Default true (back to the trigger). */
  returnFocus?: boolean | undefined;
  /** While true, Escape and a click outside don't close it (a save in flight). */
  locked?: boolean | undefined;
  /** What the dialog shows. Rendered only while open. */
  children: ReactNode;
  // One form or the other: a summary (and its aria-label) never rides along with a trigger.
  summary?: never;
  'aria-label'?: never;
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
  FOCUS_RING,
);

// The summary's one box: its content laid out as lines of text, under a dotted underline that says the words are a
// control. The underline reaches words only. Placed straight in the button's flex row, a StatusBadge would be a flex
// item, a block box that a text decoration carries into, so its words would be underlined too. Inside a line it is an
// atomic inline box, which a text decoration doesn't enter. An icon sits on the line's baseline.
const SUMMARY = 'ax-min-w-none ax-underline ax-decoration-dotted ax-underline-offset-2';

// Menu's overlay, with more room inside: capped in height (preset maxHeight.popover) and in width at the narrow width or
// the room Radix measured, whichever is smaller (preset maxWidth.popover), so it fits a 320px screen. Whatever it holds
// wraps anywhere: a long unbroken run (a name, a token) wraps inside the box instead of being cut off at its edge.
const CONTENT = cx(
  OVERLAY_PANEL,
  'ax-z-50 ax-box-border ax-max-h-popover ax-max-w-popover ax-overflow-y-auto ax-overflow-x-hidden ax-p-md ax-font-sans ax-text-fg ax-break-anywhere focus:ax-outline-none',
);

// The anchored form holds a small form, so it keeps one width while its contents change: the narrow width, still capped
// by maxWidth.popover so it fits a 320px screen.
const ANCHORED = cx(CONTENT, 'ax-w-narrow');

// The least room it keeps to every edge of the screen, in px: on a phone it is nearly as wide as that, and would touch one.
const EDGE = 8;

/**
 * A small dialog beside its trigger, in one of two forms.
 *
 * The summary form (`summary`): a quiet button that opens a small dialog beside it, a detail behind words in a sentence,
 * a badge or an icon. It opens and closes itself.
 *
 * - The summary is phrasing content (`Text inline`, a `StatusBadge`, an icon beside `Text inline visuallyHidden`
 *   words). It is drawn as given, a text node for text, and nothing is built from it: no title, no label, no other
 *   attribute. So a third party's words (a connector's name, a tool's) can be a summary.
 * - `'aria-label'` is our words only, never a model's, a tool's or a person's, and it must contain the visible words
 *   (WCAG 2.5.3). A badge whose two words read as a fragment takes our whole clause there.
 * - The dialog is named by its trigger (`aria-labelledby`), so it reads as what opened it.
 * - Focus moves into the dialog on open. Escape or a click outside closes it, and Escape returns focus to the trigger;
 *   a click outside leaves focus where the click put it.
 * - Tab and Shift+Tab do nothing inside a popover with no tabbable content. Radix's focus scope loops Tab inside the
 *   dialog, non-modal as it is, and with nowhere to move it keeps focus on the dialog. Escape is the way out, and it
 *   returns focus to the trigger.
 * - Its children are rendered only while open. On the server it renders its closed trigger only.
 * - Non-modal and with no scroll lock, as the shadcn popover it replaces, and with no animation. Radix gives the
 *   trigger `aria-haspopup="dialog"`, `aria-expanded` and `aria-controls` (the dialog's id).
 *
 * The anchored form (`trigger`): a small form under a control the caller draws (a package `Button` or `IconButton`),
 * whose `open` the caller owns. A setting chip's picker, a date field.
 *
 * - `label` names the dialog. It is our words only (`'Finish date'`, `'Agent'`), never a task title, a name or any other
 *   person's or third party's text.
 * - Focus moves into the dialog on open: to `initialFocus` when given, else to the first focusable inside.
 * - Escape, or a click or focus outside, asks to close: `onOpenChange(false, 'escape' | 'outside')`. Escape anywhere
 *   while it is open counts, from the dialog's own surface too. Its trigger closes it with no reason.
 * - `returnFocus` (default true): Escape returns focus to the trigger; a click outside leaves focus where the click put
 *   it. With `returnFocus={false}` the package moves no focus on close, and the caller moves it, keyed off the reason.
 * - `locked` (a save in flight): Escape and a click outside do nothing, and `onOpenChange` isn't called.
 * - A trigger that is aria-disabled (IconButton's `disabledReason`) stays focusable and described, and never opens.
 * - Non-modal, with no scroll lock and no animation, aligned to the trigger's start edge. Its content is the summary
 *   form's, at the narrow width, capped to fit a 320px screen.
 */
export function Popover(props: PopoverProps): ReactElement {
  return props.trigger !== undefined ? <AnchoredPopover {...props} /> : <SummaryPopover {...props} />;
}

function SummaryPopover({ summary, 'aria-label': ariaLabel, children }: SummaryPopoverProps): ReactElement {
  const triggerId = useId();
  return (
    <RadixPopover.Root>
      <RadixPopover.Trigger id={triggerId} aria-label={ariaLabel} className={TRIGGER}>
        <span className={SUMMARY}>{summary}</span>
      </RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content align="start" sideOffset={4} collisionPadding={EDGE} aria-labelledby={triggerId} className={CONTENT}>
          <TightRowContext.Provider value={false}>{children}</TightRowContext.Provider>
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}

// The anchored form (see Popover). Radix closes through onOpenChange(false) synchronously, right after it has called
// onEscapeKeyDown or onInteractOutside, so the reason those note is the one that close carries. The note is dropped once
// the event is over: an outside pointerdown on the trigger is noted, then Radix refuses it, and the trigger's own click
// closes with no reason.
function AnchoredPopover({
  trigger,
  open,
  onOpenChange,
  label,
  initialFocus,
  returnFocus = true,
  locked = false,
  children,
}: AnchoredPopoverProps): ReactElement {
  const reason = useRef<PopoverCloseReason | undefined>(undefined);
  const note = (why: PopoverCloseReason) => {
    reason.current = why;
    queueMicrotask(() => {
      reason.current = undefined;
    });
  };
  const handleOpenChange = (next: boolean) => {
    const why = reason.current;
    reason.current = undefined;
    if (next) onOpenChange(true);
    else onOpenChange(false, why);
  };
  return (
    <RadixPopover.Root open={open} onOpenChange={handleOpenChange}>
      <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content
          align="start"
          sideOffset={4}
          collisionPadding={EDGE}
          aria-label={label}
          className={ANCHORED}
          onOpenAutoFocus={(event) => {
            if (initialFocus === undefined) return;
            event.preventDefault();
            initialFocus.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            if (!returnFocus) event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            if (locked) event.preventDefault();
            else note('escape');
          }}
          onInteractOutside={(event) => {
            if (locked) event.preventDefault();
            else note('outside');
          }}
        >
          <TightRowContext.Provider value={false}>{children}</TightRowContext.Provider>
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}
