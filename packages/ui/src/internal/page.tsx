import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { Heading } from '../components/Heading.js';
import { IconButton } from '../components/IconButton.js';
import { Text } from '../components/Text.js';
import { Inline } from '../layout/Inline.js';
import { ColumnGapContext } from './column-gap.js';
import { COLUMN, useGutter } from './column.js';
import { cx } from './cx.js';
import { FOCUSABLE } from './focusable.js';
import { HeadingLevelContext } from './heading-level.js';
import { captureOpener, restoreOpener } from './opener.js';
import { OVERLAY } from './overlay.js';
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

// The one scroll container: header and body scroll together, so nothing remounts when `compact` flips. It fills main
// (a flex column that only clips). Its side padding sits outside the column, so the column's width is the token's.
const SCROLLER = 'ax-box-border ax-flex-1 ax-h-full ax-min-h-none ax-overflow-y-auto';

// A flex column at the `section` gap, so a page's direct children are spaced by the frame, not by a wrapper.
const BODY = 'ax-flex ax-flex-col ax-gap-section ax-pb-section';
// Under the header: the optional nav column, then the body. The row is always there, so the body's place in the tree
// never depends on `nav`. The nav column takes the sidebar's width and does not shrink; it scrolls with the page (it is
// not sticky: the sticky header's height is measured, and the preset cannot express an offset it does not know).
const ROW = 'ax-flex ax-items-start ax-gap-xl';
const NAV_COLUMN = 'ax-w-sidebar ax-shrink-0';
// Its items reach 8px past the column on both sides and pad as much, so their icons start where the page's title does.
const NAV_ITEMS = '-ax-mx-sm';

/** The page's own scope: the nesting guard, and the context that makes a page inside it throw. */
function PageScope({ name, children }: { name: string; children: ReactNode }) {
  usePageGuard(name);
  return <PageContext.Provider value={true}>{children}</PageContext.Provider>;
}

/** The body opens at heading level 2, under the header's h1. */
function PageBody({ children }: { children: ReactNode }) {
  return <HeadingLevelContext.Provider value={2}>{children}</HeadingLevelContext.Provider>;
}

export interface PageFrameProps extends PageHeaderProps {
  /** The page type's name, for the nesting error. */
  name: string;
  /** A menu in a column beside the body, under the header. Optional slot in a fixed position: the body keeps its DOM
   *  whether it is there or not. */
  nav?: ReactNode | undefined;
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

/** What sits stuck to the bottom of a page frame's scroller (a SaveBar) registers its height here, under a key of its own;
 *  `null` takes it away. Internal: not exported from the package. */
export interface BottomInsets {
  set(key: object, height: number | null): void;
}

/** The enclosing page frame's bottom insets; null outside a page frame, where nothing is sticky over a scroller of ours. */
export const BottomInsetContext = createContext<BottomInsets | null>(null);

// The tallest registered height, or nothing when none is registered.
function writeBottomInset(scroller: HTMLElement | null, heights: Map<object, number>) {
  if (!scroller) return;
  scroller.style.scrollPaddingBottom = heights.size ? `${Math.max(...heights.values())}px` : '';
}

function ScrollFrame({ nav, children, ...header }: Omit<PageFrameProps, 'name'>) {
  const compact = useContext(ShellContext)?.compact ?? false;
  const gutter = useGutter();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  // WCAG 2.4.11 (C43): a bar stuck to the bottom (a SaveBar) must not cover the control that has focus either. The
  // scroller's scroll-padding-bottom is the tallest registered bar's height, so focus and scrollIntoView stop above it.
  // Set through CSSOM, as the header's is. It applies in both modes: the bar stays stuck when compact.
  const bottoms = useRef(new Map<object, number>());
  const insets = useMemo<BottomInsets>(
    () => ({
      set(key, height) {
        if (height === null) bottoms.current.delete(key);
        else bottoms.current.set(key, height);
        writeBottomInset(scrollerRef.current, bottoms.current);
      },
    }),
    [],
  );
  // A bar that mounts with the frame registers in its own layout effect, before the scroller's ref is attached: write
  // once more now that it is.
  useLayoutEffect(() => writeBottomInset(scrollerRef.current, bottoms.current), []);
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
  // The provider wraps the whole output in both modes, so the tree never changes shape when `compact` flips.
  return (
    <BottomInsetContext.Provider value={insets}>
      <div ref={scrollerRef} className={cx(SCROLLER, gutter)}>
        <div className={COLUMN}>
          <PageHeader {...header} sticky={!compact} headerRef={headerRef} />
          <div className={ROW}>
            {present(nav) ? (
              <div className={NAV_COLUMN}>
                <div className={NAV_ITEMS}>{nav}</div>
              </div>
            ) : null}
            <div className={cx(BODY, 'ax-min-w-none ax-flex-1')}>
              <PageBody>{children}</PageBody>
            </div>
          </div>
        </div>
      </div>
    </BottomInsetContext.Provider>
  );
}

interface AsideBase {
  /** Names the panel: the complementary landmark ("Memory", "Files"), or the sheet ("Memory panel"). */
  label: string;
  /** A heading row at the panel's top: this title as the page's level-2 heading, `meta` beside it. The content then
   *  opens at level 3. Without it the panel draws its content only, which opens at level 2. */
  title?: string | undefined;
  /** A short fact beside `title` ("3 files"). Ignored without `title`. */
  meta?: string | undefined;
  /** Column: `default` is the `narrow` token, `wide` half the page, never narrower than `form` (something to read).
   *  Sheet: `default` is the `narrow` token, `wide` the viewport less xl. A sheet is never wider than the viewport. */
  size?: 'default' | 'wide' | undefined;
  content: ReactNode;
}

/** A column beside the whole frame, header to footer: a complementary landmark. */
export interface ColumnAside extends AsideBase {
  presentation?: 'column' | undefined;
}

/** A modal sheet at the right edge, over the page (the caller's choice, below its own breakpoint). */
export interface SheetAside extends AsideBase {
  presentation: 'sheet';
  /** Escape, a click outside or Close calls it; the caller drops the aside. */
  onClose: () => void;
  /** The content carries its own close control (the artifact viewer): no Close button. */
  ownClose?: boolean | undefined;
}

export type WorkspaceAside = ColumnAside | SheetAside;

export interface WorkspaceFrameProps extends PageHeaderProps {
  /** The side panel: a column beside the whole frame, header to footer, or a modal sheet over it. */
  aside?: WorkspaceAside | undefined;
  /** `compact`: a one-line header bar. */
  density?: 'default' | 'compact' | undefined;
  /** `scroll`: the body scrolls in the `wide` column. `fill`: a bounded flex column whose child scrolls itself. */
  body: 'scroll' | 'fill';
  top: ReactNode;
  footer: ReactNode;
  children: ReactNode;
}

// Fills main. Only the body between the bands shrinks; nothing outside it scrolls.
// A row: the column (header, top, body, footer), then the optional aside. The column is always the first child, so it
// never remounts when the aside comes and goes. `min-w-none`: as a flex item it would otherwise be as wide as its widest
// content (a long code line), pushing the header's controls and the footer's right edge off a phone screen.
const WORKSPACE = 'ax-flex ax-flex-1 ax-min-h-none ax-min-w-none';
const WORKSPACE_COLUMN = 'ax-flex ax-flex-1 ax-flex-col ax-min-h-none ax-min-w-none';
// High contrast drops fills and shadows, which is all that marks a side panel's edge, so it gets a line there only.
const ASIDE_EDGE = 'ax-border-0 ax-border-solid forced-colors:ax-border-l';
// A bounded flex column on the rail's tint that never shrinks; its content scrolls itself.
const ASIDE = cx('ax-flex ax-flex-col ax-min-h-none ax-shrink-0 ax-overflow-hidden ax-box-border ax-bg-canvas', ASIDE_EDGE);
const ASIDE_WIDTH = { default: 'ax-w-narrow', wide: 'ax-w-1/2 ax-min-w-form' } as const;
// The sheet: the right edge, full height, a bounded flex column (as the column aside) whose content scrolls itself.
// `max-w-sheet-wide`: neither width is ever wider than the viewport less xl, so a strip of the page always shows beside
// the sheet to tap outside it (the narrow width alone would cover a 360px phone).
const SHEET = cx(
  'ax-fixed ax-inset-y-none ax-right-none ax-z-50 ax-flex ax-flex-col ax-max-w-sheet-wide ax-overflow-hidden ax-box-border',
  'ax-bg-surface ax-shadow-overlay focus:ax-outline-none',
  ASIDE_EDGE,
);
const SHEET_WIDTH = { default: 'ax-w-narrow', wide: 'ax-w-sheet-wide' } as const;
// Close sits over the content's top-right corner, after it in the DOM: focus on open lands in the content, not on
// Close (whose tooltip would pop and take the first Escape). A titled aside's heading row leaves that corner free; an
// untitled one's content must.
const SHEET_CLOSE = 'ax-absolute ax-right-sm ax-top-sm';
// The panel's content box, in both presentations: padded, and the panel's one scroller (the aside only clips).
const ASIDE_CONTENT =
  'ax-flex ax-min-h-none ax-flex-1 ax-flex-col ax-gap-sm ax-overflow-y-auto ax-box-border ax-px-md ax-pb-xl';
// A titled panel's heading row: never shrinks or scrolls, at least a touch target tall, so the sheet's Close
// (over its right end) sits inside it. Its side padding is the content box's, so the title starts where the content does.
const ASIDE_BAND =
  'ax-flex ax-shrink-0 ax-items-center ax-justify-between ax-gap-sm ax-box-border ax-min-h-touch ax-px-md ax-py-sm';
// The room the sheet's Close takes at the end of a titled panel's heading row.
const CLOSE_ROOM = 'ax-h-touch ax-w-touch ax-shrink-0';

/** The panel's inside: an optional heading row, then the padded content box that scrolls. */
function AsideBody({ aside, clearClose }: { aside: WorkspaceAside; clearClose: boolean }) {
  if (!aside.title) {
    return (
      <div className={cx(ASIDE_CONTENT, 'ax-pt-sm')}>
        <PageBody>
          <ColumnGapContext.Provider value="sm">{aside.content}</ColumnGapContext.Provider>
        </PageBody>
      </div>
    );
  }
  return (
    <>
      <div className={ASIDE_BAND}>
        <PageBody>
          <Inline gap="sm" align="baseline">
            <Heading>{aside.title}</Heading>
            {aside.meta ? (
              <Text role="meta" inline>
                {aside.meta}
              </Text>
            ) : null}
          </Inline>
        </PageBody>
        {clearClose ? <span aria-hidden="true" className={CLOSE_ROOM} /> : null}
      </div>
      <div className={ASIDE_CONTENT}>
        <HeadingLevelContext.Provider value={3}>
          <ColumnGapContext.Provider value="sm">{aside.content}</ColumnGapContext.Provider>
        </HeadingLevelContext.Provider>
      </div>
    </>
  );
}
// A band (header, top, footer): the gutter around the column. It never shrinks, so only the body gives way to a short
// window. Thread takes the same column and gutter, so a `fill` body's thread lines up with the header.
function Band({ className, children }: { className?: string | undefined; children: ReactNode }) {
  return (
    <div className={cx('ax-shrink-0', useGutter(), className)}>
      <div className={COLUMN}>{children}</div>
    </div>
  );
}
const WORKSPACE_BODY = {
  scroll: 'ax-flex-1 ax-min-h-none ax-overflow-y-auto',
  fill: 'ax-flex ax-flex-1 ax-min-h-none ax-flex-col',
} as const;

// An empty string is as absent as null: it would draw a band with nothing in it.
const present = (node: ReactNode): boolean => node !== undefined && node !== null && node !== false && node !== '';

/**
 * The frame for a working surface (Today, a task check-in, the agent view): header, `top`, body and `footer` stacked in a column that
 * fills main, and only the body scrolls. `top`, the body and `footer` all open at heading level 2, under the h1.
 * `scroll` puts the body in the `wide` column at the `section` gap; `fill` gives it no padding, width or
 * overflow, so its child (a Thread) is the scroller and centres its own column.
 * The header is never sticky: nothing scrolls under it. The tree is the same whatever `body`, `aside`, `density` and
 * `compact` are; only classes change, plus the aside's optional slot after the column, so a draft in the footer or a
 * stream in the body survives any of them flipping. A sheet aside takes the same slot but draws in a portal.
 */
export function WorkspaceFrame({ body, top, footer, aside, children, ...header }: WorkspaceFrameProps) {
  const gutter = useGutter();
  const fill = body === 'fill';
  return (
    <PageScope name="WorkspacePage">
      <div className={WORKSPACE}>
        <div className={WORKSPACE_COLUMN}>
          <Band>
            <PageHeader {...header} sticky={false} />
          </Band>
          {present(top) ? (
            <Band className="ax-pb-lg">
              <PageBody>{top}</PageBody>
            </Band>
          ) : null}
          <div className={cx(WORKSPACE_BODY[body], !fill && gutter)}>
            <div className={fill ? WORKSPACE_BODY.fill : cx(COLUMN, BODY)}>
              <PageBody>{children}</PageBody>
            </div>
          </div>
          {present(footer) ? (
            <Band className="ax-pb-lg">
              <PageBody>{footer}</PageBody>
            </Band>
          ) : null}
        </div>
        {aside?.presentation === 'sheet' ? (
          <AsideSheet aside={aside} />
        ) : aside ? (
          <aside aria-label={aside.label} className={cx(ASIDE, ASIDE_WIDTH[aside.size ?? 'default'])}>
            <AsideBody aside={aside} clearClose={false} />
          </aside>
        ) : null}
      </div>
    </PageScope>
  );
}

/**
 * The aside as a modal sheet at the right edge, named "<label> panel", with no description. Escape, a click outside and
 * Close report to `onClose`; the caller drops the aside. Focus moves into it on open (Radix's default: the content's
 * first control) and, on close, back to what had it when it opened, as DialogShell does: the caller opens it from
 * state, so Radix has no trigger to return to. Mounted only while the aside is a sheet, so a sheet that closes by being
 * dropped unmounts; Radix still runs the close focus a tick later.
 */
function AsideSheet({ aside }: { aside: SheetAside }) {
  const opener = useRef<HTMLElement | null>(null);
  const content = useRef<HTMLDivElement | null>(null);
  const close = useRef<HTMLDivElement>(null);
  // Kept after unmount: the close handler runs a tick later and still asks whether focus was inside it.
  const keepContent = useCallback((el: HTMLDivElement | null) => {
    if (el) content.current = el;
  }, []);
  // Still the pre-open element: FocusScope fires this before it moves focus into the sheet. Radix then focuses the
  // first control, unless that is Close (the content has none): then the sheet itself, announced by its name, as
  // AppShell's drawer does, since focusing Close would pop its tooltip and the first Escape would only dismiss that.
  const onOpenAutoFocus = (e: Event) => {
    opener.current = captureOpener();
    const first = content.current?.querySelector<HTMLElement>(FOCUSABLE) ?? null;
    if (first === null || close.current?.contains(first)) {
      e.preventDefault();
      content.current?.focus();
    }
  };
  const onCloseAutoFocus = (e: Event) => {
    e.preventDefault();
    const target = opener.current;
    opener.current = null;
    restoreOpener(target, content.current);
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) aside.onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={OVERLAY} />
        {/* No description, on purpose: Radix warns unless told so. */}
        <Dialog.Content
          ref={keepContent}
          className={cx(SHEET, SHEET_WIDTH[aside.size ?? 'default'])}
          aria-describedby={undefined}
          onOpenAutoFocus={onOpenAutoFocus}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <Dialog.Title className="ax-sr-only">{`${aside.label} panel`}</Dialog.Title>
          <AsideBody aside={aside} clearClose={!aside.ownClose} />
          {aside.ownClose ? null : (
            <div ref={close} className={SHEET_CLOSE}>
              <Dialog.Close asChild>
                <IconButton icon={X} intent="quiet" label="Close" />
              </Dialog.Close>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
