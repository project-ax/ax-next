import { ChevronLeft } from 'lucide-react';
import { useContext, type ReactNode, type Ref } from 'react';
import { NavTrigger } from '../components/AppShell.js';
import { Button } from '../components/Button.js';
import { HEADING_ROLE } from '../components/Heading.js';
import { Text } from '../components/Text.js';
import { Inline } from '../layout/Inline.js';
import { cx } from './cx.js';
import { ScopeMarker } from './ScopeMarker.js';
import { navTriggerLabel, ShellContext } from './shell.js';

export interface PageBack {
  /** Where back goes, in words: "chat", "Tasks". The button reads "‹ {label}" and is named "Back to {label}". */
  label: string;
  onBack: () => void;
}

export interface PageHeaderProps {
  title: string;
  description?: ReactNode | undefined;
  back?: PageBack | undefined;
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
const STICKY = 'ax-sticky ax-top-none ax-z-10';
// Heading's title role on a raw h1: it takes a ref and tabIndex, which Heading doesn't. Focus is programmatic only, so
// no outline (the caller moves focus here to announce the page, not to start keyboard work from it).
const TITLE = cx('ax-m-none ax-min-w-none ax-break-words ax-text-fg focus:ax-outline-none', HEADING_ROLE.title);

// Internal: a page type is the only way to get a page title (one h1 per page). `sticky` is the frame's call, and so is
// `headerRef` (the frame measures the header to keep focus out from under it).
export function PageHeader({
  title,
  description,
  back,
  actions,
  primaryAction,
  scope,
  titleRef,
  sticky,
  headerRef,
}: PageHeaderProps & { sticky: boolean; headerRef?: Ref<HTMLElement> | undefined }) {
  const shell = useContext(ShellContext);
  const controls = actions || primaryAction;
  return (
    <header ref={headerRef} className={cx(HEADER, sticky && STICKY)}>
      {back ? (
        <Inline>
          <Button intent="quiet" size="sm" icon={ChevronLeft} aria-label={`Back to ${back.label}`} onClick={back.onBack}>
            {back.label}
          </Button>
        </Inline>
      ) : null}
      <Inline gap="md" justify="between" wrap>
        <Inline gap="sm">
          {shell ? <NavTrigger label={navTriggerLabel(shell.navLabel)} /> : null}
          <h1 ref={titleRef} tabIndex={-1} className={TITLE}>
            {title}
          </h1>
        </Inline>
        {controls ? (
          <Inline gap="sm" wrap>
            {actions}
            {primaryAction}
          </Inline>
        ) : null}
      </Inline>
      {description ? <Text role="meta">{description}</Text> : null}
      {scope === 'workspace' ? <ScopeMarker /> : null}
    </header>
  );
}
