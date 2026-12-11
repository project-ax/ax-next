import { ChevronLeft } from 'lucide-react';
import { useContext, type MouseEvent, type ReactNode, type Ref } from 'react';
import { NavTrigger } from '../components/AppShell.js';
import { HEADING_ROLE } from '../components/Heading.js';
import { Text } from '../components/Text.js';
import { Inline } from '../layout/Inline.js';
import { BUTTON_GLYPH, buttonLookClass } from './ButtonBase.js';
import { cx } from './cx.js';
import { ScopeMarker } from './ScopeMarker.js';
import { navTriggerLabel, ShellContext } from './shell.js';

/**
 * Where back goes, in words: "chat", "Tasks". It reads "‹ {label}" and is named "Back to {label}". A button (`onBack`)
 * or a real link (`href`, with the caller's `onNavigate` for plain clicks, as `ListRow` does); never both.
 */
export type PageBack =
  | { label: string; onBack: () => void; href?: never; onNavigate?: never }
  | { label: string; href: string; onNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void; onBack?: never };

export interface PageHeaderProps {
  title: string;
  description?: ReactNode | undefined;
  /** A StatusBadge, beside the title. */
  status?: ReactNode | undefined;
  back?: PageBack | undefined;
  /** For a caller that moves focus to back. The header never focuses itself. */
  backRef?: Ref<HTMLElement> | undefined;
  /** Secondary or quiet controls, placed before `primaryAction`. */
  actions?: ReactNode | undefined;
  /** The page's one `intent="primary"` Button. */
  primaryAction?: ReactNode | undefined;
  scope?: 'workspace' | undefined;
  /** For a caller that moves focus to the title. The header never focuses itself. */
  titleRef?: Ref<HTMLHeadingElement> | undefined;
}

// The column's padding is the frame's; the header owns its vertical rhythm and paints the surface so the body scrolls
// under it when sticky.
const HEADER = 'ax-flex ax-flex-col ax-gap-sm ax-pt-xl ax-pb-lg ax-bg-surface';
// Compact: one bar, a rule under it, the vertical padding at `sm`.
const HEADER_COMPACT = 'ax-flex ax-flex-col ax-gap-sm ax-py-sm ax-bg-surface ax-border-0 ax-border-b ax-border-solid ax-border-line-border';
const STICKY = 'ax-sticky ax-top-none ax-z-10';
// Heading's title role on a raw h1: it takes a ref and tabIndex, which Heading doesn't. Focus is programmatic only, so
// no outline (the caller moves focus here to announce the page, not to start keyboard work from it). `break-anywhere`,
// not `break-words`: a title that is one long token (a link, an identifier) breaks inside it, so its longest word
// doesn't set the row's minimum width and push the status off a phone screen.
const TITLE = cx('ax-m-none ax-min-w-none ax-break-anywhere ax-text-fg focus:ax-outline-none', HEADING_ROLE.title);

// Compact: the title keeps one line and truncates; its full text is in the `title` attribute.
const TITLE_COMPACT = cx('ax-m-none ax-min-w-none ax-truncate ax-text-fg focus:ax-outline-none', HEADING_ROLE.title);

// The nav trigger, the title and the status. `min-w-none` lets the group shrink to the row's width (a flex item's
// minimum is otherwise its content's), so the title wraps instead of the page scrolling sideways.
const TITLE_GROUP = 'ax-flex ax-min-w-none ax-items-center ax-gap-sm';

// The status never shrinks below its content: when the row runs out of room, the title (min-w-none, break-anywhere)
// wraps instead, so the badge never cuts its word to "N…".
const STATUS = 'ax-flex ax-shrink-0';

// The back control: the quiet small button look on a button or an anchor. It may shrink below its label (the label
// truncates on one line; the full text stays in the name and title).
const BACK = cx(buttonLookClass('quiet', 'sm'), 'ax-max-w-full ax-no-underline');

function Back({ back, backRef }: { back: PageBack; backRef: Ref<HTMLElement> | undefined }) {
  const label = (
    <>
      <ChevronLeft aria-hidden="true" className={BUTTON_GLYPH} />
      <span className="ax-min-w-none ax-truncate">{back.label}</span>
    </>
  );
  if (back.href !== undefined) {
    return (
      <a
        ref={backRef as Ref<HTMLAnchorElement> | undefined}
        href={back.href}
        aria-label={`Back to ${back.label}`}
        title={back.label}
        className={BACK}
        onClick={back.onNavigate}
      >
        {label}
      </a>
    );
  }
  return (
    <button
      ref={backRef as Ref<HTMLButtonElement> | undefined}
      type="button"
      aria-label={`Back to ${back.label}`}
      title={back.label}
      className={BACK}
      onClick={back.onBack}
    >
      {label}
    </button>
  );
}

// Internal: a page type is the only way to get a page title (one h1 per page). `sticky` is the frame's call, and so is
// `headerRef` (the frame measures the header to keep focus out from under it).
export function PageHeader({
  title,
  description,
  status,
  back,
  backRef,
  actions,
  primaryAction,
  scope,
  titleRef,
  sticky,
  headerRef,
  density = 'default',
}: PageHeaderProps & {
  sticky: boolean;
  headerRef?: Ref<HTMLElement> | undefined;
  /** `compact`: one row, no back row or description, the title on one line. Only WorkspacePage passes it. */
  density?: 'default' | 'compact' | undefined;
}) {
  const shell = useContext(ShellContext);
  const controls = actions || primaryAction;
  const compact = density === 'compact';
  return (
    <header ref={headerRef} className={cx(compact ? HEADER_COMPACT : HEADER, sticky && STICKY)}>
      {back && !compact ? (
        <Inline>
          <Back back={back} backRef={backRef} />
        </Inline>
      ) : null}
      <Inline gap="md" justify="between" wrap={!compact}>
        <div className={cx(TITLE_GROUP, compact && 'ax-flex-1')}>
          {shell ? <NavTrigger label={navTriggerLabel(shell.navLabel)} /> : null}
          <h1
            ref={titleRef}
            tabIndex={-1}
            title={compact ? title : undefined}
            className={compact ? TITLE_COMPACT : TITLE}
          >
            {title}
          </h1>
          {status ? <span className={STATUS}>{status}</span> : null}
        </div>
        {controls ? (
          <div className={compact ? 'ax-shrink-0' : 'ax-contents'}>
            <Inline gap="sm" wrap={!compact}>
              {actions}
              {primaryAction}
            </Inline>
          </div>
        ) : null}
      </Inline>
      {description && !compact ? <Text role="meta">{description}</Text> : null}
      {scope === 'workspace' ? <ScopeMarker /> : null}
    </header>
  );
}
