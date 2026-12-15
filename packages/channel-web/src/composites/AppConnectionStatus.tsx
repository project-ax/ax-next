/**
 * A composite: how a task's app connection stands, as one live region. Its lines come first (package Text, with
 * Timestamps inside). Then, if updates were turned away, a lead-in and one sentence per reason as a bulleted list.
 * The reasons are our words, drawn as text.
 */
import type { ReactNode } from 'react';
import { defineComposite } from '@project-ax/ui';

export interface AppConnectionStatusProps {
  /** The lines saying how the connection stands: package Text, with Timestamps inside. */
  children: ReactNode;
  /** Updates turned away: a lead-in line, then one sentence per reason as a bulleted list. */
  refusals?: { lead: ReactNode; items: readonly { key: string; text: string }[] } | undefined;
}

export const AppConnectionStatus = defineComposite({
  name: 'AppConnectionStatus',
  purpose:
    'How a task’s app connection stands, as one live region: its lines, then the updates turned away and why, as a bulleted list.',
  render: ({ children, refusals }: AppConnectionStatusProps) => (
    <div role="status" className="ax-flex ax-min-w-none ax-flex-col ax-gap-sm">
      {children}
      {refusals && (
        <div className="ax-flex ax-flex-col ax-gap-xs ax-text-meta ax-text-fg-muted">
          <p className="ax-m-none">{refusals.lead}</p>
          <ul className="ax-m-none ax-ps-xl ax-list-outside ax-list-disc">
            {refusals.items.map((i) => (
              <li key={i.key}>{i.text}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  ),
});
