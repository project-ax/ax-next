/**
 * A composite: the access disclosure's test handle (S8-4).
 *
 * The connector access notice is drawn from package parts, and none passes a test id through. Tests on every surface
 * that shows it find it by `connector-access-notice`. This box carries that and draws nothing of its own.
 */
import type { ReactNode } from 'react';
import { defineComposite } from '@project-ax/ui';

export interface AccessNoticeScopeProps {
  children: ReactNode;
}

export const AccessNoticeScope = defineComposite({
  name: 'AccessNoticeScope',
  purpose: 'The box around the connector access disclosure, drawing nothing: tests on every surface that shows it find it by its test id.',
  render: ({ children }: AccessNoticeScopeProps) => <div data-testid="connector-access-notice">{children}</div>,
});
