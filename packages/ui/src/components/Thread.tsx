import { useContext, useRef, type ReactElement, type ReactNode } from 'react';
import { cx } from '../internal/cx.js';
import { ShellContext } from '../internal/shell.js';
import { useStickToBottom } from '../internal/stick-to-bottom.js';

export interface ThreadProps {
  /** Names the scroll region ("Conversation with Quill"). A region landmark is announced by its name. */
  label: string;
  /** On the scroll region, for a caller's focus target found by id. */
  id?: string | undefined;
  /**
   * Which conversation is on screen. A new key means different content entirely: the thread opens at its newest line
   * and follows it again, whatever the reader's scroll position was in the last one.
   */
  conversationKey: string;
  /**
   * Changes whenever the rendered content grows or changes shape (a streamed reply lengthening, a row added): not a
   * render counter. While the reader is at the end, each change keeps the newest line in view. Growth no key can see
   * (an image decoding, a frame reporting its height) is caught by observing the column.
   */
  contentKey: string;
  /** The welcome: the column, footer included, centres vertically, and starts at the top once it is taller than the pane. */
  centered?: boolean | undefined;
  /** Below the scroll region, in the same column (the composer): it never scrolls away with the transcript. */
  footer?: ReactNode;
  children: ReactNode;
}

// The column a thread and its footer share: as wide as the chat, centred, padded at the sides.
// The gutter follows the shell, as the page frames' does, so a compact header lines up with the thread.
const COLUMN = 'ax-box-border ax-mx-auto ax-w-full ax-max-w-wide';
const GUTTER = { compact: 'ax-px-lg', desktop: 'ax-px-xl' } as const;
const ROOT = 'ax-relative ax-flex ax-min-h-none ax-flex-1 ax-flex-col';
// In the Tab order (tabIndex 0): a transcript with nothing focusable still scrolls from the keyboard. Its ring is drawn
// inside its edge, where the page around it can't clip it.
const REGION =
  'ax-overflow-y-auto ax-py-xl ' +
  'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-inset focus-visible:ax-outline-line-ring';
// The messages: one column with the thread's rhythm between them.
const CONTENT = 'ax-flex ax-flex-col ax-gap-xl';
// A block, not a gapped flex column: a caller's slot that is empty (nothing waiting for consent) takes no room.
const FOOTER = 'ax-shrink-0 ax-pb-lg';

const present = (node: ReactNode): boolean => node !== undefined && node !== null && node !== false;

/**
 * A conversation's scroll region, with an optional footer under it in the same column. It stays on the newest line while
 * the content grows, unless the reader has scrolled up: then it stays where they are until they scroll back to the end
 * or a new `conversationKey` opens another conversation (see internal/stick-to-bottom.ts).
 *
 * The region is a named `role="region"`, in the Tab order (`tabIndex={0}`, so a keyboard can scroll a transcript with nothing
 * focusable in it) and still a landing spot for code's focus. `data-thread` marks it for callers' focus returns. It isn't a live
 * region: what to announce stays with the caller.
 *
 * `centered` (the welcome) centres the region and the footer together with auto margins, which fall to 0 when the column
 * is taller than the pane, so its top is never cut off above the scroll origin; the whole column then scrolls as one.
 */
export function Thread({ label, id, conversationKey, contentKey, centered = false, footer, children }: ThreadProps): ReactElement {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const onScroll = useStickToBottom({ viewportRef, contentRef, contentKey, conversationKey });
  const gutter = GUTTER[useContext(ShellContext)?.compact ? 'compact' : 'desktop'];
  const column = cx(COLUMN, gutter);
  const hasFooter = present(footer);

  // One element tree in both layouts, only the classes change: the observer keeps watching the same column when the
  // welcome ends.
  return (
    <div className={cx(ROOT, centered && 'ax-overflow-y-auto')}>
      <div
        ref={viewportRef}
        onScroll={onScroll}
        role="region"
        aria-label={label}
        tabIndex={0}
        data-thread=""
        {...(id !== undefined ? { id } : {})}
        className={cx(REGION, centered ? cx('ax-shrink-0 ax-mt-auto', !hasFooter && 'ax-mb-auto') : 'ax-flex-1')}
      >
        <div ref={contentRef} className={cx(column, CONTENT)}>
          {children}
        </div>
      </div>
      {hasFooter && <div className={cx(column, FOOTER, centered && 'ax-mb-auto')}>{footer}</div>}
    </div>
  );
}
