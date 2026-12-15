/**
 * A composite: words that carry a native hover `title` (the browser's own tooltip), for a sighted mouse user.
 *
 * NOT A TAB STOP. Unlike `MetaChip`, this is for words that sit inside a link, where a focusable chip would be two
 * controls in one. The `title` repeats something a screen reader is already told another way (the words' own `spoken`
 * sentence), so keyboard and screen-reader users lose nothing; this only gives the pointer the whole sentence back.
 *
 * `title` is our own words, only ever set as an attribute value by React.
 */
import type { ReactNode } from 'react';
import { defineComposite } from '@project-ax/ui';

export interface HoverTitleProps {
  /** The whole sentence the browser shows on hover. Our words. */
  title: string;
  children: ReactNode;
}

export const HoverTitle = defineComposite({
  name: 'HoverTitle',
  purpose: 'Words with a native hover title, no Tab stop: the whole sentence for a pointer, said another way to everyone else.',
  render: ({ title, children }: HoverTitleProps) => <span title={title}>{children}</span>,
});
