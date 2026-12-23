/**
 * A composite: the box under a grant row's title that holds the rest of the row (S7b-4).
 *
 * A grant row is a package `ListRow`, and everything under its title (why it asks, what it reaches, the key field, the
 * answers and what an answer says back) goes in the row's `below`. This box gives that body three things no package
 * part does:
 *
 * - The row's test handle, `grant-<key>`. No package part passes data attributes through, and tests find a grant row by
 *   it: GrantRow's own tests, the consent-focus, presence, resume and shell tests, and `grantLanding`, which looks for
 *   the row's one focus landing inside it.
 * - The row's node. An answer that removes the row (an Allow, a "Not now", a Connect the agent picked up from, a
 *   "Got it") first hands focus to the consent region around the row, while the row is still in the document. That walk
 *   up starts here (`returnFocusToConsentRegion`), and `ListRow` hands out no ref to its `below`.
 *
 * It sets no tabindex, role or name of its own: it is never a place focus goes, only the place it starts from.
 */
import type { ReactNode, Ref } from 'react';
import { defineComposite } from '@project-ax/ui';

export interface GrantScopeProps {
  /** `grant-<key>`: what tests find a grant row by. */
  testId: string;
  /** The node `returnFocusToConsentRegion` walks up from. */
  scopeRef: Ref<HTMLDivElement>;
  children: ReactNode;
}

export const GrantScope = defineComposite({
  name: 'GrantScope',
  purpose:
    "The inset box under a grant row's title: tests find the row by its test id, and an answer that removes the row hands focus up from its node.",
  render: ({ testId, scopeRef, children }: GrantScopeProps) => (
    <div ref={scopeRef} data-testid={testId}>
      {children}
    </div>
  ),
});
