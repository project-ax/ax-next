/**
 * A composite: the memory chip's test handle (TASK-628).
 *
 * The chip's focus chain used to look for its landing places inside this box. It now runs on refs: the receipt, its
 * outcome line, each row's words and the summary are held by `useMemoryReceipt`'s landings, its `rowRef` and the
 * summary ref, so nothing looks inside the box any more. It stays only so tests can find the chip: one box around its
 * announcer, its disclosure and the receipt inside it, which no single package part holds, and no package part passes
 * a test id through.
 *
 * It draws nothing of its own: no frame, no spacing.
 */
import type { ReactNode } from 'react';
import { defineComposite } from '@project-ax/ui';

export interface MemoryUsedScopeProps {
  children: ReactNode;
}

export const MemoryUsedScope = defineComposite({
  name: 'MemoryUsedScope',
  purpose:
    "The memory chip's test handle: one box around its announcer, disclosure and receipt that tests find by a test id. It draws nothing.",
  render: ({ children }: MemoryUsedScopeProps) => <div data-testid="workspace-memory-used">{children}</div>,
});
