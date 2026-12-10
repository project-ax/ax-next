/**
 * A composite: the box one answer's "Used N memories" disclosure sits in (TASK-628).
 *
 * The chip's focus chain needs one box around three siblings: the receipt's screen-reader announcer, the disclosure
 * (its summary, its rows and the receipt), and the Fix dialog. A saved Fix lands focus on the receipt's outcome line
 * (TASK-644). When the receipt goes, focus lands on the row it was about, or on the summary when that row is gone
 * (TASK-651). The receipt hook and the dialog find those places by looking inside this box, so it has to hold all
 * three, which a ref on the disclosure alone can't. Tests find the chip by its test id.
 *
 * It draws nothing of its own: no frame, no spacing.
 */
import type { ReactNode, Ref } from 'react';
import { defineComposite } from '@project-ax/ui';

export interface MemoryUsedScopeProps {
  /** The box, for the receipt hook and the Fix dialog to look inside. */
  scopeRef: Ref<HTMLDivElement>;
  children: ReactNode;
}

export const MemoryUsedScope = defineComposite({
  name: 'MemoryUsedScope',
  purpose:
    "The box one answer's used-memories disclosure sits in: a Fix's receipt, its Undo and the dialog's outcome land on focus targets inside it, and tests find the chip by it.",
  render: ({ scopeRef, children }: MemoryUsedScopeProps) => (
    <div ref={scopeRef} data-testid="workspace-memory-used">
      {children}
    </div>
  ),
});
