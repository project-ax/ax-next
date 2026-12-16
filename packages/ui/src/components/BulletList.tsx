import type { ReactNode } from 'react';

export interface BulletListProps {
  /** Names the list for screen readers (its `aria-label`). Our own words, usually the sentence just above it. */
  label: string;
  /** `BulletItem`s. */
  children: ReactNode;
}

export interface BulletItemProps {
  /** Text or inline parts (a link, a button), drawn as given: React children, never markup. */
  children: ReactNode;
}

// Markdown's bulleted list (the same indent, disc and item spacing) for a short list a caller builds from data: a few
// names, each maybe with a link or a button. It takes the type of the text around it (a Notice's body, a page's text).
// Rows are `List`; prose is `Markdown`. role="list", as List: a restyled ul can lose its list role in Safari.
export function BulletList({ label, children }: BulletListProps) {
  return (
    <ul role="list" aria-label={label} className="ax-m-none ax-ps-xl ax-list-outside ax-list-disc">
      {children}
    </ul>
  );
}

/** One item of a `BulletList`. `dir="auto"`, as Markdown's items: a right-to-left name sets its own line's direction. */
export function BulletItem({ children }: BulletItemProps) {
  return (
    <li dir="auto" className="ax-mb-xs last:ax-mb-none">
      {children}
    </li>
  );
}
