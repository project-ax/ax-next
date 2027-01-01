import * as Collapsible from '@radix-ui/react-collapsible';
import { ChevronDown, ChevronRight, type LucideIcon } from 'lucide-react';
import { createContext, useContext, useEffect, useRef, type MouseEvent, type ReactElement, type ReactNode, type Ref } from 'react';
import { LAYER } from '../internal/click-layer.js';
import { cx } from '../internal/cx.js';
import { SidebarContext } from '../internal/sidebar.js';
import type { ListDensity } from './List.js';
import { StatusBadge } from './StatusBadge.js';
import { StatusMark } from './StatusMark.js';
import { Text } from './Text.js';
import { Tooltip } from './Tooltip.js';

export type NavSectionProps = {
  // Names the list (inside a Sidebar) or the nav landmark (on its own). Shown as a quiet caption line, never a heading.
  label: string;
  // List's vocabulary: 'compact' for a long history list.
  density?: ListDensity;
  // Inside a Sidebar: the section takes the remaining height and its list scrolls on its own. Ignored on its own.
  fill?: boolean;
  // NavItems.
  children: ReactNode;
} & (
  | { hideLabel?: boolean; collapsible?: never }
  // Controlled: the caller owns `open`. The label is the toggle, so it can't be hidden.
  | { collapsible: { open: boolean; onOpenChange: (open: boolean) => void }; hideLabel?: never }
);

// A count of things waiting, always in warning (spec rule 8): { count: 2, label: 'waiting on you' }.
export interface NavItemAttention {
  // Zero or less draws nothing, and the name is the label alone.
  count: number;
  // Read after the count, so lower case: "Today 2 waiting on you".
  label: string;
}

export interface NavItemProps {
  // Untrusted text (a chat title, an agent-written file name): rendered as React text only.
  label: string;
  // Required in a collapsed Sidebar, which shows icons only.
  icon?: LucideIcon | undefined;
  // The page on screen: aria-current="page" and the one active style.
  current?: boolean;
  attention?: NavItemAttention | undefined;
  // A row control, e.g. the chat row's menu. Never selects the row. Not rendered in a collapsed Sidebar.
  trailing?: ReactNode;
  disabled?: boolean;
  onSelect: (event: MouseEvent<HTMLButtonElement>) => void;
  // Reaches the row's button, e.g. to return focus to it.
  ref?: Ref<HTMLButtonElement>;
}

// Density reaches NavItem from its section, as in List.
const DensityContext = createContext<ListDensity>('comfortable');

type Size = 'plain' | 'fill';

// The section is a column. `fill` (inside a Sidebar only) takes the free height; min-h-none lets it shrink below its
// content, so the list scrolls and the caption stays put.
const SECTION: Record<Size, string> = {
  plain: 'ax-flex ax-flex-col ax-font-sans',
  fill: 'ax-flex ax-min-h-none ax-flex-1 ax-flex-col ax-font-sans',
};

// role="list" because Safari/VoiceOver drops list semantics from a ul with list-style none (as List does). No dividers:
// this isn't a List. Rows sit flush, on a steady 34px (28px compact) pitch at md+.
const LIST: Record<Size, string> = {
  plain: 'ax-m-none ax-p-none ax-list-none ax-flex ax-flex-col',
  fill: 'ax-m-none ax-p-none ax-list-none ax-flex ax-min-h-none ax-flex-1 ax-flex-col ax-overflow-y-auto',
};

// The caption line's padding lines its text up with a row's.
const CAPTION = 'ax-px-sm ax-pb-xs';

// Drawn inside the control (inset), so a scrolling section can't clip it.
const FOCUS =
  'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-inset focus-visible:ax-outline-line-ring';

// A collapsible section's label is its toggle: the caption's type on a compact row's height (28px at md+, 44px below).
const TOGGLE = cx(
  'ax-box-border ax-flex ax-w-full ax-items-center ax-justify-between ax-gap-sm ax-m-none ax-border-0 ax-rounded-md ax-bg-transparent ax-px-sm ax-py-none',
  'ax-h-control-sm ax-min-h-touch md:ax-min-h-none ax-cursor-pointer ax-font-sans ax-text-fg-muted ax-transition-colors ax-duration-fast hover:ax-bg-hover',
  FOCUS,
);

// The one active-row style, the same for the expanded row and the rail's square. Current: the selected fill and medium
// weight. Otherwise a hover fill when pointed at. Words and icon keep the text colour either way.
// The fill is on the whole row, so a row with a control at its end is lit as wide as one without; in the rail the square
// is the row. A disabled row isn't lit when pointed at.
const FILL = { current: 'ax-bg-selected', idle: 'ax-bg-transparent hover:ax-bg-hover', disabled: 'ax-bg-transparent' } as const;
const WORDS = { current: 'ax-text-fg ax-text-body-strong', idle: 'ax-text-fg ax-text-body' } as const;
const FILL_FADE = 'ax-rounded-md ax-transition-colors ax-duration-fast';
// High contrast drops fills, so the current row also gets an outline there, in the system's text colour. Not its
// highlight colour: the focus ring is in that one, and focus on the current row would look like nothing. Outline and ring
// are one outline of one box (the square, or the expanded row's click layer), so the ring takes the outline's place.
const CURRENT_SQUARE =
  'forced-colors:ax-outline forced-colors:ax-outline-2 forced-colors:ax-outline-offset-inset forced-colors:ax-outline-system-text';
const CURRENT_LAYER =
  'forced-colors:after:ax-outline forced-colors:after:ax-outline-2 forced-colors:after:ax-outline-offset-inset forced-colors:after:ax-outline-system-text';

const BUTTON =
  'ax-box-border ax-flex ax-items-center ax-m-none ax-border-0 ax-font-sans ax-cursor-pointer disabled:ax-pointer-events-none';

// The expanded row's button takes the free width beside its trailing control (min-w-none: it shrinks, so the label
// truncates and the control keeps its size), and its click layer covers the whole row. 34px comfortable, 28px compact at
// md+; 44px below md either way.
const ROW: Record<ListDensity, string> = {
  comfortable: 'ax-min-w-none ax-flex-1 ax-gap-sm ax-px-sm ax-py-none ax-text-left ax-h-row ax-min-h-touch md:ax-min-h-none',
  compact: 'ax-min-w-none ax-flex-1 ax-gap-sm ax-px-sm ax-py-none ax-text-left ax-h-control-sm ax-min-h-touch md:ax-min-h-none',
};

// The rail's square: icon-only, IconButton's md size (44px below md). Positioned for the attention mark.
const RAIL =
  'ax-relative ax-shrink-0 ax-justify-center ax-p-none ax-h-control-md ax-w-control-md ax-min-h-touch ax-min-w-touch md:ax-min-h-none md:ax-min-w-none';

const LI = 'ax-group ax-flex ax-items-center ax-gap-xs ax-m-none ax-p-none';
// The box the click layer covers. Isolated: what is raised above the layer stays inside the row.
const LIT_ROW = 'ax-relative ax-isolate';
const GLYPH = 'ax-h-lg ax-w-lg ax-shrink-0';
// Raised over the click layer, or pointing at a cut label wouldn't show its full text. It is inside the button, so it
// is still pressed as part of the row.
const LABEL = 'ax-relative ax-z-10 ax-min-w-none ax-flex-1 ax-truncate';
// The count keeps its size beside a long label.
const BADGE = 'ax-flex ax-shrink-0';
// The rail's attention diamond, at the square's top-right corner.
const CORNER = 'ax-absolute ax-right-xs ax-top-xs ax-flex';
// The row control is always shown below md (touch has no hover). At md+ it is transparent until the row is hovered,
// focus is within the row, or the control holds an open menu: the menu is portaled out of the row, so neither hover
// nor focus-within holds while it is open (open-within: the preset's variant for data-state="open" inside).
// It sits above the row's click layer.
const TRAILING =
  'ax-relative ax-z-10 ax-flex ax-shrink-0 ax-items-center md:ax-opacity-0 md:group-hover:ax-opacity-100 md:group-focus-within:ax-opacity-100 md:open-within:ax-opacity-100';

/**
 * A group of NavItems.
 *
 * - Inside a `Sidebar`: no landmark (the Sidebar has its one nav). The label is a quiet caption line, then
 *   `<ul role="list">` named by the label. A collapsed Sidebar shows no label, and neither does `hideLabel`.
 * - On its own: `<nav>` named by the label, holding the optional caption and an unnamed list.
 * - `collapsible`: the label is a toggle button named by it (aria-expanded, a decorative chevron), and the list is
 *   absent while closed. Controlled. In a collapsed Sidebar there is no toggle, and the list follows `open`.
 * - `fill`, inside a Sidebar only: the section takes the remaining height and its list scrolls on its own.
 * - The label is never a heading.
 */
export function NavSection(props: NavSectionProps): ReactElement {
  const { label, density = 'comfortable', fill = false, hideLabel = false, collapsible, children } = props;
  const sidebar = useContext(SidebarContext);
  const inSidebar = sidebar !== null;
  const showLabel = !hideLabel && !(sidebar?.collapsed ?? false);
  const size: Size = inSidebar && fill ? 'fill' : 'plain';

  const list = (
    <ul role="list" aria-label={inSidebar ? label : undefined} className={LIST[size]}>
      {children}
    </ul>
  );
  const frame = (content: ReactNode) =>
    inSidebar ? (
      <div className={SECTION[size]}>{content}</div>
    ) : (
      <nav aria-label={label} className={SECTION[size]}>
        {content}
      </nav>
    );

  let section: ReactElement;
  if (collapsible) {
    const Chevron = collapsible.open ? ChevronDown : ChevronRight;
    section = (
      <Collapsible.Root asChild open={collapsible.open} onOpenChange={collapsible.onOpenChange}>
        {frame(
          <>
            {showLabel ? (
              <Collapsible.Trigger className={TOGGLE}>
                <Text role="caption" inline truncate>
                  {label}
                </Text>
                <Chevron aria-hidden="true" className={GLYPH} />
              </Collapsible.Trigger>
            ) : null}
            {/* asChild: the ul is the content, so while closed nothing renders (not even an empty box). */}
            <Collapsible.Content asChild>{list}</Collapsible.Content>
          </>,
        )}
      </Collapsible.Root>
    );
  } else {
    section = frame(
      <>
        {showLabel ? (
          <div className={CAPTION}>
            <Text role="caption">{label}</Text>
          </div>
        ) : null}
        {list}
      </>,
    );
  }
  return <DensityContext.Provider value={density}>{section}</DensityContext.Provider>;
}

const noIcon = (label: string) => `NavItem: a collapsed Sidebar shows icons only — give "${label}" an icon.`;

// Dev-only, once per mount, SSR-safe (effects never run on the server): useNestingGuard's pattern. The ref keeps
// StrictMode's double-invoked effect, and a later collapse, to one report.
function useRailIconGuard(missing: boolean, label: string): void {
  const reported = useRef(false);
  useEffect(() => {
    if (!missing || reported.current || process.env.NODE_ENV === 'production') return;
    reported.current = true;
    console.error(noIcon(label));
  }, [missing, label]);
}

/**
 * A nav destination or action row: one `<li>` holding a `<button type="button">`, then `trailing` outside the button.
 * Tab goes the row, its trailing control, then the next row.
 *
 * - `current` is the one active style (`aria-current="page"`), the same in the column, the rail and the drawer. It marks
 *   the whole row, `trailing` included, and a click anywhere on the row but on `trailing` selects it.
 * - The label is one line, truncated, with its full text in `title`.
 * - `attention` (count > 0): a warning badge with the count after the label, and the name "Today 2 waiting on you".
 * - In a collapsed Sidebar: an icon-only square with the label in a tooltip on the right, named as above; attention is
 *   a warning diamond at its corner; no trailing. Without an icon it still renders, and development logs once.
 */
export function NavItem({ label, icon: Icon, current = false, attention, trailing, disabled = false, onSelect, ref }: NavItemProps): ReactElement {
  const density = useContext(DensityContext);
  const rail = useContext(SidebarContext)?.collapsed ?? false;
  useRailIconGuard(rail && Icon === undefined, label);
  const count = attention !== undefined && attention.count > 0 ? attention.count : 0;
  // The visible "Today 2" starts the name (WCAG 2.5.3).
  const name = attention !== undefined && count > 0 ? `${label} ${count} ${attention.label}` : label;
  const fill = FILL[current ? 'current' : disabled ? 'disabled' : 'idle'];
  const words = WORDS[current ? 'current' : 'idle'];
  const glyph = Icon ? <Icon aria-hidden="true" className={GLYPH} /> : null;

  if (rail) {
    return (
      <li className={LI}>
        {/* The name already starts with the label, so the tip isn't added as a description too (said once). */}
        <Tooltip label={label} side="right" repeatsName>
          <button
            ref={ref}
            type="button"
            aria-label={name}
            aria-current={current ? 'page' : undefined}
            disabled={disabled}
            onClick={onSelect}
            className={cx(BUTTON, FILL_FADE, FOCUS, fill, words, RAIL, current && CURRENT_SQUARE, disabled && 'ax-opacity-50')}
          >
            {glyph}
            {count > 0 ? (
              <span className={CORNER}>
                <StatusMark tone="warning" />
              </span>
            ) : null}
          </button>
        </Tooltip>
      </li>
    );
  }

  return (
    <li className={cx(LI, LIT_ROW, FILL_FADE, fill)}>
      <button
        ref={ref}
        type="button"
        aria-label={count > 0 ? name : undefined}
        aria-current={current ? 'page' : undefined}
        disabled={disabled}
        onClick={onSelect}
        className={cx(BUTTON, LAYER, 'ax-bg-transparent after:ax-rounded-md', words, current && CURRENT_LAYER, ROW[density], disabled && 'ax-opacity-50')}
      >
        {glyph}
        <span className={LABEL} title={label}>
          {label}
        </span>
        {count > 0 ? (
          <>
            {/* The row's text reads "Today 2", as it shows, and so starts the name. A flex row doesn't draw a
                whitespace-only run; without it the text would read "Today2". */}{' '}
            <span className={BADGE}>
              <StatusBadge tone="warning" size="sm" dot>
                {count}
              </StatusBadge>
            </span>
          </>
        ) : null}
      </button>
      {trailing ? <div className={TRAILING}>{trailing}</div> : null}
    </li>
  );
}
