import { useContext, type ReactNode, type Ref } from 'react';
import { cx } from '../internal/cx.js';
import { HeadingLevelContext } from '../internal/heading-level.js';

export type HeadingRole = 'display' | 'title' | 'heading' | 'subheading';

export interface HeadingProps {
  role?: HeadingRole;
  id?: string;
  /** Keep the words for screen readers only: a region's heading, or what an icon means. The element keeps its tag and `id`; its only class is `ax-sr-only`. */
  visuallyHidden?: boolean;
  /** Only `Section` passes these: a caller that moves focus to its title (`titleRef`) gets a heading that can take it. */
  ref?: Ref<HTMLHeadingElement> | undefined;
  tabIndex?: -1 | undefined;
  children?: ReactNode;
}

// Also read by the internal PageHeader, whose h1 takes the title role without being a Heading. Not exported from index.ts.
export const HEADING_ROLE: Record<HeadingRole, string> = {
  display: 'ax-text-display ax-font-sans',
  title: 'ax-text-title ax-font-sans',
  heading: 'ax-text-heading ax-font-sans',
  subheading: 'ax-text-subheading ax-font-sans',
};

// A mark or icon before the words (a StatusMark in a section's title) shares their line, 8px before them, whatever a
// page's own styles make of an SVG.
const MARK = 'own-icons:ax-inline-block own-icons:ax-mr-sm';

const TAGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;

export function Heading({ role, id, visuallyHidden, ref, tabIndex, children }: HeadingProps) {
  const level = Math.min(6, Math.max(1, Math.trunc(useContext(HeadingLevelContext))));
  const Tag = TAGS[level - 1]!;
  const resolved: HeadingRole = role ?? (level === 1 ? 'title' : level === 2 ? 'heading' : 'subheading');
  return (
    <Tag id={id} ref={ref} tabIndex={tabIndex} className={visuallyHidden ? 'ax-sr-only' : cx('ax-m-none ax-text-fg', MARK, HEADING_ROLE[resolved])}>
      {children}
    </Tag>
  );
}
