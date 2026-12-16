import { Fragment, type ReactElement } from 'react';

export interface AnnouncerProps {
  /**
   * Interrupt the reader (role=alert, aria-live=assertive): only for the answer to something the person just did.
   * Default: wait for a pause (role=status, aria-live=polite). Choose it once per region: a mounted region whose role
   * changes isn't reliably announced, so a caller that needs both voices renders two Announcers.
   */
  interrupt?: boolean;
  /** The words, as one text node. Only a change is announced: mount it empty, keep it mounted, and change its words. */
  children?: string;
  /**
   * Say the same words again. A new value replaces the words' text node, so a screen reader hears them again even
   * when they did not change ("Remembered again." after a second Undo). Pass the event's own counter or time, never
   * something that changes on every render. Without it, new words replace the old ones in place.
   */
  sequence?: number | string | undefined;
}

/**
 * A live region: words a screen reader says without moving focus. It draws nothing on the page (`ax-sr-only`, never
 * `hidden`, which would take it out of the accessibility tree).
 *
 * - Only a change is announced. A region that mounts already holding words isn't reliably announced: the reader saw
 *   nothing change. So mount it with the page, keep it mounted, and change its words.
 * - Silence on mount is the caller's call, so the package renders the words it is given from the first render. A
 *   receipt drawn on a page load is old news: its caller mounts the region empty and fills it only when the answer
 *   changes. A composer that says what it is waiting for speaks at mount on purpose.
 * - `sequence` says the same words again: a new value replaces the text node, while the region itself stays mounted.
 * - The words are one string, so they are one text node: never markup, and never an attribute (no label, no title).
 *   Pass a template string, not `Waiting for {name}`, which JSX makes a list of parts.
 */
export function Announcer({ interrupt, sequence, children }: AnnouncerProps): ReactElement {
  return (
    <span role={interrupt ? 'alert' : 'status'} aria-live={interrupt ? 'assertive' : 'polite'} className="ax-sr-only">
      <Fragment key={sequence}>{children}</Fragment>
    </span>
  );
}
