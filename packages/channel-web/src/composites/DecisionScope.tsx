/**
 * A composite: the box around one part of a decision that tests look for (S7b-3).
 *
 * A decision is drawn from package parts, and no package part passes data attributes through to the page. Tests
 * still find a decision's parts by their test ids, and read where an answer left a decision from its status. This
 * box carries both, around the part it holds.
 *
 * It draws nothing of its own: no frame, no spacing.
 */
import type { ReactNode } from 'react';
import { defineComposite } from '@project-ax/ui';
import type { Decision } from '@/lib/workspace-api';

export interface DecisionScopeProps {
  /** What tests find the part by. */
  testId: string;
  /** The decision's status, for tests to read off the part. Left out, the box has none. */
  status?: Decision['status'] | undefined;
  children: ReactNode;
}

export const DecisionScope = defineComposite({
  name: 'DecisionScope',
  purpose: 'The box around one decision part, drawing nothing: tests find the part, and read its status, by its data attributes.',
  render: ({ testId, status, children }: DecisionScopeProps) => (
    <div data-testid={testId} data-status={status}>
      {children}
    </div>
  ),
});
