/**
 * A composite: the memory Undo receipt, pinned to the bottom of the list (S8-3).
 *
 * The memory settings list can be long, and the receipt's Undo is only worth anything while it is in reach. So the
 * receipt sticks to the bottom of the scrolling list while the list is on screen, which no package part does for arbitrary content (SaveBar is sticky, but only for its own save actions). It is
 * the list root's last child before the (portalled) dialogs, so it paints over the rows without a z-index.
 *
 * It draws nothing else: no frame, no spacing.
 */
import type { ReactNode } from 'react';
import { defineComposite } from '@project-ax/ui';

export interface PinnedReceiptProps {
  children: ReactNode;
}

export const PinnedReceipt = defineComposite({
  name: 'PinnedReceipt',
  purpose:
    'A receipt pinned to the bottom of a scrolling list while the list is on screen, so its Undo stays in reach.',
  render: ({ children }: PinnedReceiptProps) => <div className="ax-sticky ax-bottom-none">{children}</div>,
});
