/**
 * A composite: the key to an icon-only choice control (S8-4).
 *
 * A verdict control that shows only icons needs its words somewhere a sighted reader can find them. This is that key:
 * each icon next to its word, on one wrapping line. The icons are decoration; the words carry the meaning.
 */
import type { LucideIcon } from 'lucide-react';
import { defineComposite } from '@project-ax/ui';

export interface VerdictLegendProps {
  /** The list's name. */
  label: string;
  items: readonly { value: string; label: string; Icon: LucideIcon }[];
}

export const VerdictLegend = defineComposite({
  name: 'VerdictLegend',
  purpose: 'The key to an icon-only choice control: a short named list of each icon and its word, on one wrapping line.',
  render: ({ label, items }: VerdictLegendProps) => (
    <ul role="list" aria-label={label} className="ax-m-none ax-p-none ax-list-none ax-flex ax-flex-wrap ax-gap-x-md ax-gap-y-xs">
      {items.map(({ value, label: text, Icon }) => (
        <li key={value} className="ax-inline-flex ax-items-center ax-gap-xs ax-font-sans ax-text-meta ax-text-fg-muted">
          <Icon aria-hidden="true" className="ax-h-md ax-w-md ax-shrink-0" />
          {text}
        </li>
      ))}
    </ul>
  ),
});
