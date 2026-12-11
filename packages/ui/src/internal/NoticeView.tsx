import { useId } from 'react';
import { CircleAlert, CircleCheck, Info, TriangleAlert, X, type LucideIcon } from 'lucide-react';
import { Button } from '../components/Button.js';
import { IconButton } from '../components/IconButton.js';
import type { NoticeProps, NoticeTone } from '../components/Notice.js';
import { cx } from './cx.js';
import { LANDING_RING } from './landing.js';

const TONE: Record<NoticeTone, string> = {
  info: 'ax-bg-status-info-soft ax-text-status-info',
  warning: 'ax-bg-status-warning-soft ax-text-status-warning',
  danger: 'ax-bg-status-danger-soft ax-text-status-danger',
  success: 'ax-bg-status-success-soft ax-text-status-success',
};

const ICON: Record<NoticeTone, LucideIcon> = {
  info: Info,
  warning: TriangleAlert,
  danger: CircleAlert,
  success: CircleCheck,
};

export type NoticeViewProps = NoticeProps & { role?: 'alert' | 'status' };

// The Notice look without a built-in live-region role: Notice sets one per tone, Toast leaves it to its region.
export function NoticeView({ tone, title, children, action, onDismiss, role, id: rootId, tabIndex, ref }: NoticeViewProps) {
  const Icon = ICON[tone];
  const id = useId();
  const titleId = `${id}-title`;
  const bodyId = `${id}-body`;
  const describedBy = [title ? titleId : null, children ? bodyId : null].filter(Boolean).join(' ');
  return (
    <div ref={ref} id={rootId} tabIndex={tabIndex} role={role} className={cx('ax-flex ax-items-start ax-gap-md ax-rounded-md ax-p-md', TONE[tone], tabIndex === -1 && LANDING_RING)}>
      <Icon aria-hidden="true" className="ax-h-lg ax-w-lg ax-shrink-0 ax-mt-xs" />
      {/* The column doesn't stretch its items (the action button hugs its label), so the words cap themselves at it:
          otherwise a long unbroken token holds them, and the page, at the token's full width. */}
      <div className="ax-flex ax-min-w-none ax-flex-1 ax-flex-col ax-items-start ax-gap-sm">
        {title ? <p id={titleId} className="ax-m-none ax-max-w-full ax-break-words ax-text-body-strong ax-font-sans">{title}</p> : null}
        {children ? <div id={bodyId} className="ax-m-none ax-max-w-full ax-break-words ax-text-meta ax-font-sans">{children}</div> : null}
        {action ? (
          <Button
            intent="secondary"
            size="sm"
            busy={action.busy ?? false}
            onClick={action.onClick}
            {...(describedBy ? { 'aria-describedby': describedBy } : {})}
          >
            {action.label}
          </Button>
        ) : null}
      </div>
      {onDismiss ? <IconButton label="Dismiss" icon={X} intent="quiet" size="sm" onClick={onDismiss} /> : null}
    </div>
  );
}
