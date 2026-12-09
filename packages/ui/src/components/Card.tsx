import type { ReactNode, Ref } from 'react';
import { cx } from '../internal/cx.js';
import { CardContext, useNestingGuard } from '../internal/nesting.js';

export interface CardProps {
  children: ReactNode;
  flush?: boolean;
  label?: string;
  /** The card's root element: a `section` when it has a label, a `div` otherwise. */
  ref?: Ref<HTMLElement>;
}

const NESTED = 'Card: cards do not nest — use InsetBlock for quoted or preview content (§6.3 rule 10).';

// One look: raised surface, panel radius, panel elevation. flush drops the padding so a List can run edge to edge
// (overflow-hidden then clips the rows to the rounded corners).
export function Card({ children, flush, label, ref }: CardProps) {
  useNestingGuard(CardContext, NESTED);
  const className = cx(
    'ax-box-border ax-bg-surface-raised ax-rounded-lg ax-shadow-raised ax-text-fg ax-font-sans',
    flush ? 'ax-overflow-hidden' : 'ax-p-lg',
  );
  const body = <CardContext.Provider value={true}>{children}</CardContext.Provider>;
  return label ? (
    <section ref={ref} aria-label={label} className={className}>
      {body}
    </section>
  ) : (
    // The ref is typed to HTMLElement because the root's tag depends on `label`; a div is one.
    <div ref={ref as Ref<HTMLDivElement> | undefined} className={className}>
      {body}
    </div>
  );
}
