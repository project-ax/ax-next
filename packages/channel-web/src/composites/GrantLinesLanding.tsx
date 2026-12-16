/**
 * A composite: where focus lands after a grant line is revoked (S8-4).
 *
 * Revoking a line removes it, and the browser drops focus that was on a removed node onto `<body>`. So the line hands
 * focus up to this box first; `GrantLine` finds it by its `data-return-focus` mark. Code can focus it and Tab never
 * stops on it, and keyboard focus draws the package's outline ring. It draws only that ring.
 */
import type { ReactNode } from 'react';
import { defineComposite } from '@project-ax/ui';

export interface GrantLinesLandingProps {
  children: ReactNode;
}

export const GrantLinesLanding = defineComposite({
  name: 'GrantLinesLanding',
  purpose:
    'Where focus lands after a grant line is revoked: the box around the grant lines that GrantLine finds by its data-return-focus mark. It draws only the focus ring.',
  render: ({ children }: GrantLinesLandingProps) => (
    <div
      tabIndex={-1}
      data-return-focus="grant-lines"
      className="focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring"
    >
      {children}
    </div>
  ),
});
