import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { WidthToken } from '../foundation/tokens.js';
import { cx } from './cx.js';
import { HeadingLevelContext } from './heading-level.js';
import { PageHeader, type PageHeaderProps } from './PageHeader.js';
import { ShellContext } from './shell.js';

// True inside a page type. Internal: not exported from the package.
export const PageContext = createContext(false);

// One PageHeader and one h1 per page (spec §6.3 rule 1). A page inside a page throws in development and tests; in
// production it renders anyway, since a crash would be worse than a second h1.
export function usePageGuard(name: string): void {
  const inPage = useContext(PageContext);
  if (inPage && process.env.NODE_ENV !== 'production') {
    throw new Error(`${name}: a page cannot render inside another page — one PageHeader and one h1 per page (§6.3 rule 1).`);
  }
}

export type PageWidth = Extract<WidthToken, 'wide' | 'content'>;

type Mode = 'desktop' | 'compact';

// The one scroll container: header and body scroll together, so nothing remounts when `compact` flips. It fills main
// (a flex column that only clips). Its side padding sits outside the column, so the column's width is the token's.
const SCROLLER = {
  desktop: 'ax-box-border ax-flex-1 ax-h-full ax-min-h-none ax-overflow-y-auto ax-px-xl',
  compact: 'ax-box-border ax-flex-1 ax-h-full ax-min-h-none ax-overflow-y-auto ax-px-lg',
} as const;

const COLUMN = 'ax-mx-auto ax-w-full';
const WIDTH: Record<PageWidth, string> = {
  wide: 'ax-max-w-wide',
  content: 'ax-max-w-content',
};
// A flex column at the `section` gap, so a page's direct children are spaced by the frame, not by a wrapper.
const BODY = 'ax-flex ax-flex-col ax-gap-section ax-pb-section';

export interface PageFrameProps extends PageHeaderProps {
  /** The page type's name, for the nesting error. */
  name: string;
  width: PageWidth;
  children: ReactNode;
}

/**
 * The frame every page type shares: one scroller, one centred column holding the header and the body. On desktop the
 * header is sticky at the top of the scroller; compact, it scrolls away. Only classes change between the two.
 * The body opens at heading level 2, under the header's h1, and spaces its direct children at the `section` gap.
 */
export function PageFrame({ name, width, children, ...header }: PageFrameProps) {
  usePageGuard(name);
  const compact = useContext(ShellContext)?.compact ?? false;
  const mode: Mode = compact ? 'compact' : 'desktop';
  const scrollerRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  // WCAG 2.4.11: the sticky header must not cover the control that has focus. The scroller's scroll-padding-top tracks
  // the header's height, so focus and scrollIntoView stop below it. Set through CSSOM, never a `style` prop (the
  // package emits no inline style). Compact, the header scrolls away, so the padding is cleared.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const head = headerRef.current;
    if (compact || !scroller || !head) return undefined;
    const sync = () => {
      scroller.style.scrollPaddingTop = `${head.getBoundingClientRect().height}px`;
    };
    sync();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync);
    observer?.observe(head);
    return () => {
      observer?.disconnect();
      scroller.style.scrollPaddingTop = '';
    };
  }, [compact]);
  return (
    <PageContext.Provider value={true}>
      <div ref={scrollerRef} className={SCROLLER[mode]}>
        <div className={cx(COLUMN, WIDTH[width])}>
          <PageHeader {...header} sticky={!compact} headerRef={headerRef} />
          <div className={BODY}>
            <HeadingLevelContext.Provider value={2}>{children}</HeadingLevelContext.Provider>
          </div>
        </div>
      </div>
    </PageContext.Provider>
  );
}
