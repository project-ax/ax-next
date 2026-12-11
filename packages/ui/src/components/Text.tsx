import type { ReactNode, Ref } from 'react';
import { cx } from '../internal/cx.js';
import { LANDING_RING } from '../internal/landing.js';

export type TextRoleName = 'body' | 'body-strong' | 'meta' | 'caption' | 'code';

export interface TextProps {
  role?: TextRoleName;
  inline?: boolean;
  truncate?: boolean;
  /** Agent- or person-written text. `words` breaks a long token; `lines` also keeps the author's line breaks. */
  wrap?: 'words' | 'lines' | undefined;
  id?: string;
  /** Keep the words for screen readers only: a region's heading, or what an icon means. The element keeps its tag and `id`; its only class is `ax-sr-only`. */
  visuallyHidden?: boolean;
  /**
   * Still going: a band of light sweeps across the words (the shimmer alone says 'working'; Vinay, 2026-11-08). Nothing
   * moves with reduced motion, and forced colours show the words plain. Ignored with `visuallyHidden`. The element and
   * its role stay the same; the words sit in an inline span inside it, which carries the band. While the band runs,
   * the words rest in the muted colour whatever the role, as the chat's old shimmer (deleted in S7b-2) did; plain, they keep the role's colour.
   */
  working?: boolean;
  /**
   * A place code moves focus to when it has an answer to show (a receipt, a refusal): `tabIndex=-1`, so it is focusable
   * by code and never a Tab stop, with the focus ring on keyboard focus. Ignored with `visuallyHidden`.
   */
  landing?: boolean | undefined;
  /** Reaches the element in every shape (`p`, `span` with `inline`, `code`). Calling `focus()` on it moves focus only with `landing`. */
  ref?: Ref<HTMLElement> | undefined;
  children?: ReactNode;
}

const ROLE: Record<TextRoleName, string> = {
  body: 'ax-text-body ax-text-fg ax-font-sans',
  'body-strong': 'ax-text-body-strong ax-text-fg ax-font-sans',
  meta: 'ax-text-meta ax-text-fg-muted ax-font-sans',
  // fg-muted, not fg-subtle: subtle is under 4.5:1 on light surfaces, too faint for 12px text (ruling R7).
  caption: 'ax-text-caption ax-text-fg-muted ax-font-sans',
  code: 'ax-text-code ax-text-fg ax-font-mono',
};

// Block code wraps anywhere: a long path or token is often one unbroken run, and in a flex row it then shrinks and wraps
// instead of pushing the row wider than the screen. Inline code (a name in a sentence or a table cell) keeps its words
// whole and breaks only one too long for its line: anywhere would drop its min-content width to one character, so a
// DataTable column sized to content could collapse and split a name mid-word. `truncate` still wins (nowrap: nothing to
// wrap).
const CODE_BLOCK = 'ax-block ax-break-anywhere';
const WRAP = { words: 'ax-break-words', lines: 'ax-whitespace-pre-wrap ax-break-words' } as const;
const CODE_INLINE = 'ax-break-words';

// Working: the preset's text-working paints the words through a moving gradient (workingUtilities in the preset). Both
// classes are motion-safe, so with reduced motion the words are plain and still. They go on an inline span around the
// words, not on the Text element: the gradient is twice the width of the box it paints, and a paragraph (or a stretched
// flex item, like a line in Message's body) is far wider than its words, so the band would cross them only for a moment
// in each sweep. An inline box is as wide as its words, across every line they wrap onto.
const WORKING = 'motion-safe:ax-text-working motion-safe:ax-animate-working';

// Landing: the package's outline ring. An outline follows the element's corners, so they are rounded a little.
const LANDING = `ax-rounded-sm ${LANDING_RING}`;

export function Text({ role = 'body', inline, truncate, wrap, id, visuallyHidden, working, landing, ref, children }: TextProps) {
  // Drop the role classes: .ax-m-none comes after .ax-sr-only in ui.css and would cancel its margin:-1px.
  const className = visuallyHidden
    ? 'ax-sr-only'
    : cx(
        'ax-m-none',
        ROLE[role],
        role === 'code' && (inline ? CODE_INLINE : CODE_BLOCK),
        truncate && 'ax-truncate',
        wrap && WRAP[wrap],
        landing && LANDING,
      );
  const words = working && !visuallyHidden ? <span className={WORKING}>{children}</span> : children;
  // Hidden words are never a landing: nobody would see where focus went.
  const tabIndex = landing && !visuallyHidden ? -1 : undefined;
  if (role === 'code') {
    // translate="no": code is read exactly (an approval's tool name), so browser page translation must not rewrite it.
    return (
      <code ref={ref} id={id} className={className} tabIndex={tabIndex} translate="no">
        {words}
      </code>
    );
  }
  return inline ? (
    <span ref={ref as Ref<HTMLSpanElement> | undefined} id={id} className={className} tabIndex={tabIndex}>
      {words}
    </span>
  ) : (
    <p ref={ref as Ref<HTMLParagraphElement> | undefined} id={id} className={className} tabIndex={tabIndex}>
      {words}
    </p>
  );
}
