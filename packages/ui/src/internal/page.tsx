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

// A page's side padding: narrower below md.
const GUTTER: Record<Mode, string> = {
  desktop: 'ax-px-xl',
  compact: 'ax-px-lg',
};

// The one scroll container: header and body scroll together, so nothing remounts when `compact` flips. It fills main
// (a flex column that only clips). Its side padding sits outside the column, so the column's width is the token's.
const SCROLLER = 'ax-box-border ax-flex-1 ax-h-full ax-min-h-none ax-overflow-y-auto';

const COLUMN = 'ax-mx-auto ax-w-full';
const WIDTH: Record<PageWidth, string> = {
  wide: 'ax-max-w-wide',
  content: 'ax-max-w-content',
};
// A flex column at the `section` gap, so a page's direct children are spaced by the frame, not by a wrapper.
const BODY = 'ax-flex ax-flex-col ax-gap-section ax-pb-section';

/** The page's own scope: the nesting guard, and the context that makes a page inside it throw. */
function PageScope({ name, children }: { name: string; children: ReactNode }) {
  usePageGuard(name);
  return <PageContext.Provider value={true}>{children}</PageContext.Provider>;
}

/** The body opens at heading level 2, under the header's h1. */
function PageBody({ children }: { children: ReactNode }) {
  return <HeadingLevelContext.Provider value={2}>{children}</HeadingLevelContext.Provider>;
}

function useMode(): Mode {
  return useContext(ShellContext)?.compact ? 'compact' : 'desktop';
}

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
export function PageFrame({ name, ...frame }: PageFrameProps) {
  return (
    <PageScope name={name}>
      <ScrollFrame {...frame} />
    </PageScope>
  );
}

function ScrollFrame({ width, children, ...header }: Omit<PageFrameProps, 'name'>) {
  const mode = useMode();
  const compact = mode === 'compact';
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
    <div ref={scrollerRef} className={cx(SCROLLER, GUTTER[mode])}>
      <div className={cx(COLUMN, WIDTH[width])}>
        <PageHeader {...header} sticky={!compact} headerRef={headerRef} />
        <div className={BODY}>
          <PageBody>{children}</PageBody>
        </div>
      </div>
    </div>
  );
}

export interface WorkspaceFrameProps extends PageHeaderProps {
  /** `scroll`: the body scrolls in the `wide` column. `fill`: a bounded flex column whose child scrolls itself. */
  body: 'scroll' | 'fill';
  top: ReactNode;
  footer: ReactNode;
  children: ReactNode;
}

// Fills main. Only the body between the bands shrinks; nothing outside it scrolls.
const WORKSPACE = 'ax-flex ax-flex-1 ax-flex-col ax-min-h-none';
// The padded `wide` column. Padded inside the column, as Thread's column is, so on desktop the header lines up with a
// `fill` body's thread; Thread takes the same gutter from ShellContext, so they line up compact too.
const PADDED_WIDE = cx('ax-box-border', COLUMN, WIDTH.wide);
// A band (header, top, footer): it never shrinks, so only the body gives way to a short window.
const BAND = cx(PADDED_WIDE, 'ax-shrink-0');
const WORKSPACE_BODY = {
  scroll: 'ax-flex-1 ax-min-h-none ax-overflow-y-auto',
  fill: 'ax-flex ax-flex-1 ax-min-h-none ax-flex-col',
} as const;

// An empty string is as absent as null: it would draw a band with nothing in it.
const present = (node: ReactNode): boolean => node !== undefined && node !== null && node !== false && node !== '';

/**
 * The frame for a working surface (Today, a task check-in): header, `top`, body and `footer` stacked in a column that
 * fills main, and only the body scrolls. `top`, the body and `footer` all open at heading level 2, under the h1.
 * `scroll` puts the body in the padded `wide` column at the `section` gap; `fill` gives it no padding, width or
 * overflow, so its child (a Thread) is the scroller and centres its own column.
 * The header is never sticky: nothing scrolls under it. The tree is the same whatever `body` and `compact` are; only
 * classes change, so a draft in the footer or a stream in the body survives either flipping.
 */
export function WorkspaceFrame({ body, top, footer, children, ...header }: WorkspaceFrameProps) {
  const mode = useMode();
  const band = cx(BAND, GUTTER[mode]);
  const fill = body === 'fill';
  return (
    <PageScope name="WorkspacePage">
      <div className={WORKSPACE}>
        <div className={band}>
          <PageHeader {...header} sticky={false} />
        </div>
        {present(top) ? (
          <div className={cx(band, 'ax-pb-lg')}>
            <PageBody>{top}</PageBody>
          </div>
        ) : null}
        <div className={WORKSPACE_BODY[body]}>
          <div className={fill ? WORKSPACE_BODY.fill : cx(PADDED_WIDE, GUTTER[mode], BODY)}>
            <PageBody>{children}</PageBody>
          </div>
        </div>
        {present(footer) ? (
          <div className={cx(band, 'ax-pb-lg')}>
            <PageBody>{footer}</PageBody>
          </div>
        ) : null}
      </div>
    </PageScope>
  );
}
