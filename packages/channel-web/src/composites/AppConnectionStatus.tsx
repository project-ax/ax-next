/**
 * A composite: how a task's app connection stands, as one live region. Its lines come first (package Text, with
 * Timestamps inside). Then, if updates were turned away, a lead-in and one sentence per reason in a package BulletList
 * (named "Why updates were turned away"). The reasons are our words, drawn as text.
 */
import type { ReactNode } from 'react';
import { BulletItem, BulletList, defineComposite, Text } from '@project-ax/ui';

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
        // The words are package Text (meta): the preset's meta size and margin resets can't be re-emitted here, since
        // composites.css comes after ui.css and would override package elements' margins and font weight. The muted
        // colour stays on this wrapper, so the BulletList's bullets are muted too.
        <div className="ax-flex ax-flex-col ax-gap-xs ax-text-fg-muted">
          <Text role="meta">{refusals.lead}</Text>
          <BulletList label="Why updates were turned away">
            {refusals.items.map((i) => (
              <BulletItem key={i.key}>
                <Text role="meta" inline>
                  {i.text}
                </Text>
              </BulletItem>
            ))}
          </BulletList>
        </div>
      )}
    </div>
  ),
});
