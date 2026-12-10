import type { ReactNode } from 'react';
import { cx } from '../internal/cx.js';

export type TextRoleName = 'body' | 'body-strong' | 'meta' | 'caption' | 'code';

export interface TextProps {
  role?: TextRoleName;
  inline?: boolean;
  truncate?: boolean;
  id?: string;
  /** Keep the words for screen readers only: a region's heading, or what an icon means. The element keeps its tag and `id`; its only class is `ax-sr-only`. */
  visuallyHidden?: boolean;
  children?: ReactNode;
}

const ROLE: Record<TextRoleName, string> = {
  body: 'ax-text-body ax-text-fg ax-font-sans',
  'body-strong': 'ax-text-body-strong ax-text-fg ax-font-sans',
  meta: 'ax-text-meta ax-text-fg-muted ax-font-sans',
  // fg-muted, not fg-subtle: subtle is under 4.5:1 on light surfaces, too faint for 12px text (ruling R7).
  caption: 'ax-text-caption ax-text-fg-muted ax-font-sans',
  // Code wraps anywhere, block or inline: a long path or token is often one unbroken run, and in a flex row it then
  // shrinks and wraps instead of pushing the row wider than the screen. `truncate` still wins (nowrap: nothing to wrap).
  code: 'ax-text-code ax-text-fg ax-font-mono ax-break-anywhere',
};

export function Text({ role = 'body', inline, truncate, id, visuallyHidden, children }: TextProps) {
  // Drop the role classes: .ax-m-none comes after .ax-sr-only in ui.css and would cancel its margin:-1px.
  const className = visuallyHidden
    ? 'ax-sr-only'
    : cx('ax-m-none', ROLE[role], role === 'code' && !inline && 'ax-block', truncate && 'ax-truncate');
  if (role === 'code') {
    return (
      <code id={id} className={className}>
        {children}
      </code>
    );
  }
  return inline ? (
    <span id={id} className={className}>
      {children}
    </span>
  ) : (
    <p id={id} className={className}>
      {children}
    </p>
  );
}
