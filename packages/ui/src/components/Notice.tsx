import type { ReactNode, Ref } from 'react';
import { NoticeView } from '../internal/NoticeView.js';

export type NoticeTone = 'info' | 'warning' | 'danger' | 'success';

export interface NoticeProps {
  tone: NoticeTone;
  title?: string;
  children?: ReactNode;
  action?: { label: string; onClick: () => void; busy?: boolean };
  onDismiss?: () => void;
  // false: no live role, for a notice whose content changes often (a countdown) or is announced elsewhere. Default true.
  announce?: boolean;
  /** For a control's aria-describedby to point at. */
  id?: string | undefined;
  /**
   * -1: focusable by code only, for a form that moves focus to its own message (focus-the-first-problem). The Notice
   * then draws the focus ring. Pair it with `announce={false}` when something else speaks its words.
   */
  tabIndex?: -1 | undefined;
  ref?: Ref<HTMLDivElement>;
}

// Only a failure interrupts (alert); warnings, information and confirmations wait their turn (status),
// so a warning beside a field being typed in never cuts into every keystroke.
const ROLE: Record<NoticeTone, 'alert' | 'status'> = {
  info: 'status',
  warning: 'status',
  danger: 'alert',
  success: 'status',
};

export function Notice({ announce = true, ...props }: NoticeProps) {
  return <NoticeView {...props} {...(announce ? { role: ROLE[props.tone] } : {})} />;
}
