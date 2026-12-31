import type { ReactNode } from 'react';
import { cx } from '../internal/cx.js';
import { BADGE_TONE, type StatusTone } from '../internal/status.js';
import { StatusMark } from './StatusMark.js';

export interface StatusBadgeProps {
  tone: StatusTone;
  dot?: boolean;
  size?: 'sm' | 'md';
  children: ReactNode;
}

type Size = NonNullable<StatusBadgeProps['size']>;
const SIZE: Record<Size, string> = { sm: 'ax-py-none', md: 'ax-py-xs' };
const FILLED: Record<Size, string> = { sm: 'ax-px-sm', md: 'ax-px-md' };
// No fill, so nothing to pad: the words start where what is above and below them does. The 4px at the end keep them off
// what follows on the same line.
const PLAIN = 'ax-pe-xs';

// Caption role, one line: long text truncates and carries the full text in title.
export function StatusBadge({ tone, dot, size = 'md', children }: StatusBadgeProps) {
  return (
    <span
      className={cx(
        'ax-box-border ax-inline-flex ax-max-w-full ax-min-w-none ax-items-center ax-gap-xs ax-rounded-full ax-text-caption ax-font-sans',
        BADGE_TONE[tone],
        SIZE[size],
        tone === 'warning' || tone === 'danger' ? FILLED[size] : PLAIN,
      )}
    >
      {dot ? <StatusMark tone={tone} /> : null}
      <span className="ax-min-w-none ax-truncate" {...(typeof children === 'string' ? { title: children } : {})}>
        {children}
      </span>
    </span>
  );
}
