import * as Collapsible from '@radix-ui/react-collapsible';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { createContext, useContext, useId, useState, type MouseEvent, type ReactNode, type Ref } from 'react';
import { CLICK_LAYER } from '../internal/click-layer.js';
import { cx } from '../internal/cx.js';
import { TEXT_LANDING } from '../internal/landing.js';
import { IconButton } from './IconButton.js';

export type ListDensity = 'comfortable' | 'compact';

export interface ListProps {
  // Names the list for screen readers: usually the section's heading text.
  label: string;
  density?: ListDensity;
  children: ReactNode;
}

const DensityContext = createContext<ListDensity>('comfortable');

// No lines between rows. The list reaches 12px past its column on both sides and each row pads as much, so a row's words
// line up with the heading above and its highlight starts before them and ends after them. Whatever clips or scrolls a
// list needs those 12px inside it. role="list" because Safari/VoiceOver drops list semantics from a ul with list-style
// none.
export function List({ label, density = 'comfortable', children }: ListProps) {
  return (
    <DensityContext.Provider value={density}>
      <ul
        role="list"
        aria-label={label}
        className="-ax-mx-md ax-my-none ax-p-none ax-list-none ax-font-sans"
      >
        {children}
      </ul>
    </DensityContext.Provider>
  );
}

interface ListRowCommon {
  title: string;
  // For a title that is a sentence. On a pressable row it wraps instead of staying on one line (a plain title always
  // does), and the row has the room above and below that a second line gets.
  wrapTitle?: boolean;
  // One line under the title, muted (a Timestamp, "3 tools"). Under the click layer on actionable rows: see ListRowProps.
  meta?: ReactNode;
  // Up to two lines, clamped.
  description?: string;
  // Avatar, StatusMark, file icon. Decorative or labelled; under the click layer on actionable rows.
  leading?: ReactNode;
  // Buttons, a Switch, a toggle group, a row menu. Sits above the click layer, so it stays independently clickable. Goes
  // under the title by itself when it would leave it too little room.
  trailing?: ReactNode;
  // Content under the row box, in the same li and outside the click layer, so it may hold interactive content: a Notice
  // with an action, a panel. It has no toggle (use `expandable` for that).
  below?: ReactNode;
  // Forwarded to the title control (the button, the link or the expand toggle), so a caller can focus it. On a
  // plain-text title it makes the title a focus landing: `tabIndex=-1`, focusable by code and never a Tab stop, with the
  // focus ring. That's for a caller that moves focus to the row's words (an answer).
  titleRef?: Ref<HTMLElement>;
}

// The content renders below the row, inside the same li.
interface ExpandableBase {
  content: ReactNode;
  defaultOpen?: boolean;
}

// One primary action per row at most. An openable row (onOpen, or href with an optional onNavigate) keeps its title for
// that action, so expanding needs its own chevron button, named by `label` ("Show details for {title}"). A row with no
// action makes the title itself the expand toggle (named by the title), and the chevron is a decorative indicator, so
// `label` is not accepted there.
type ListRowAction =
  | { onOpen: (event: MouseEvent<HTMLButtonElement>) => void; href?: never; onNavigate?: never; expandable?: ExpandableBase & { label: string } }
  | {
      href: string;
      // The link's click handler, given the real click event: the caller decides whether to preventDefault (in-app
      // routing) and lets modifier clicks through. ListRow itself never prevents the default.
      onNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void;
      onOpen?: never;
      expandable?: ExpandableBase & { label: string };
    }
  | { onOpen?: never; href?: never; onNavigate?: never; expandable?: ExpandableBase & { label?: never } };

/**
 * A row in a `List`. The title is the row's only primary control: a button (`onOpen`), a link (`href`, optionally
 * `onNavigate`), or, for a row with only `expandable`, the expand toggle. Its click layer covers the whole row box, which
 * is highlighted while the pointer is anywhere on it. A row with none of these never is.
 *
 * - `meta`, `description` and `leading` sit under that layer on actionable rows: give them no interactive content
 *   (a link there can't be clicked, and a `Timestamp`'s hover title is covered). Controls go in `trailing`.
 * - `trailing` sits beside the title. When the row is too narrow to leave the title 173px, it goes under the title and
 *   meta, at the end of the row. A `leading` part raises that to 221px for the two together. On a phone wide buttons go
 *   under, and so can a badge with a menu; a lone icon button nearly always stays.
 * - `onOpen` receives the click event (`currentTarget` is the title button), e.g. to return focus to it later.
 * - The title control is described by the row's `meta` and `description` (aria-describedby), so rows whose titles
 *   match are told apart by what is under them. A plain-text title (no action, no `expandable`) wraps; a control's
 *   title stays on one line (full text in `title`) unless `wrapTitle` is set.
 * - `titleRef` reaches the title control. On a plain-text title it makes the title a focus landing (`tabIndex=-1`, with
 *   the focus ring), never a Tab stop: for a caller that moves focus to the row's words (an answer).
 * - `below` renders under the row box in the same li, outside the click layer: interactive content is fine there. It is
 *   already padded to line up with the title, with space under it.
 * - Under `exactOptionalPropertyTypes`, pass a conditional action by spreading it, not as `onOpen={maybe}`:
 *   `<ListRow title={t} {...(canOpen ? { onOpen: () => open(id) } : {})} />`.
 */
export type ListRowProps = ListRowCommon & ListRowAction;

// 34px at least, and 48px on a phone. A row that is only a name needs no more; under-lines and sentences get air above and below.
const ROW = 'ax-relative ax-isolate ax-box-border ax-flex ax-items-center ax-rounded-md ax-px-md ax-min-h-row-touch md:ax-min-h-row';
const ROW_GAP: Record<ListDensity, string> = { comfortable: 'ax-gap-md', compact: 'ax-gap-sm' };
// The highlight is on the row's own box: the title's click layer covers it, and the trailing controls sit inside it.
const ROW_OPENS = 'ax-transition-colors ax-duration-fast hover:ax-bg-hover';

// The words and the trailing controls share a line while the words can have their 173px (`row-words`), and grow into
// what is left. Otherwise the controls wrap to a line of their own, at the end. It is the flex line that breaks, so it
// follows the row's own width with no container query, and no caller has to say how wide its controls are. The basis is
// one width, not the title's own, so rows with the same controls break alike whatever their names. The leading part
// belongs to the words' line, so it stays level with them; `row-led` adds room for the largest (an lg Avatar and the
// gap), so words beside a smaller one ask for a little more than 173px. The chevron stays outside, at the end of the row.
// The minimum repeats the basis because a browser ignores a flex-basis when it sizes a box by its content: without it, a
// list in such a box (a popover, an aligned Stack) gets no room for the basis, and even a short name loses its controls.
const LINES: Record<ListDensity, string> = {
  comfortable: 'ax-flex ax-min-w-none ax-flex-1 ax-flex-wrap ax-items-center ax-justify-end ax-gap-x-md ax-gap-y-sm',
  compact: 'ax-flex ax-min-w-none ax-flex-1 ax-flex-wrap ax-items-center ax-justify-end ax-gap-x-sm ax-gap-y-xs',
};
const HEAD: Record<ListDensity, string> = {
  comfortable: 'ax-flex ax-grow ax-items-center ax-gap-md',
  compact: 'ax-flex ax-grow ax-items-center ax-gap-sm',
};
const WORDS = 'ax-flex ax-min-w-none ax-flex-1 ax-flex-col';

const TITLE_TEXT: Record<ListDensity, string> = {
  comfortable: 'ax-text-body-strong',
  compact: 'ax-text-body',
};

const UNDER: Record<ListDensity, string> = { comfortable: 'filled:ax-pb-md', compact: 'filled:ax-pb-sm' };
// What is under a row that lights up is often a Notice, a box of its own: a little room keeps the two from touching.
const UNDER_OPENS = 'filled:ax-pt-xs';

// The row above is highlighted while pointed at, and outlined with focus: 8px keeps the content's first line off its edge.
const CONTENT: Record<ListDensity, string> = {
  comfortable: 'ax-px-md ax-pt-sm ax-pb-md',
  compact: 'ax-px-md ax-pt-sm ax-pb-sm',
};

// Shared by the button, the link and the expand-only toggle: the click layer (internal/click-layer.ts) covers the whole
// row. High contrast drops the row's highlight, so there a pointed-at title is underlined instead. A one-line title hides
// its overflow, which doesn't clip the layer: its containing block is an ancestor of the title. The layer is raised because
// META is positioned and comes after it; the row's own controls come later still, so they stay on top.
const ACTION = cx(CLICK_LAYER, 'ax-no-underline forced-colors:hover:ax-underline after:ax-rounded-md after:ax-z-10');
const ONE_LINE = 'ax-truncate';
// Every line, with a long unbroken run broken rather than pushing the row wider.
const WRAPPED = 'ax-min-w-none ax-break-words';

// The line under the title is cut to the row, so it is also the box its hidden words hang off (a Timestamp's full date, a
// Text's `spoken`). They are positioned: hung off the row instead, they aren't cut, and make a narrow page scroll sideways.
const META = 'ax-relative ax-truncate ax-text-meta ax-text-fg-muted';

// The row's own controls sit above the stretched layer. Their z-index only competes inside the row: the row box is
// isolated (its own stacking context), so a sticky header or overlay elsewhere on the page still paints over them.
const ABOVE = 'ax-relative ax-z-10 ax-flex ax-items-center';
// Wider than a whole line, the controls wrap among themselves.
const TRAILING = cx(ABOVE, 'ax-flex-wrap ax-justify-end ax-gap-sm');

// Decorative chevron for a row whose title is the expand toggle: it sits under the click layer, so it toggles too. Its
// box matches the IconButton toggle's size, so chevrons line up across rows with and without an action.
const INDICATOR_BOX: Record<ListDensity, string> = {
  comfortable: 'ax-flex ax-h-control-md ax-w-control-md ax-shrink-0 ax-items-center ax-justify-center',
  compact: 'ax-flex ax-h-control-sm ax-w-control-sm ax-shrink-0 ax-items-center ax-justify-center',
};
const INDICATOR = 'ax-h-lg ax-w-lg ax-text-fg-muted';

// Tab order is DOM order: the title control, then trailing controls, then (openable rows only) the expand button.
export function ListRow({ title, wrapTitle, meta, description, leading, trailing, below, titleRef, expandable, onOpen, href, onNavigate }: ListRowProps) {
  const density = useContext(DensityContext);
  const partId = useId();
  const metaId = `${partId}-meta`;
  const descriptionId = `${partId}-description`;
  const describedBy = [meta ? metaId : null, description ? descriptionId : null].filter((id) => id !== null).join(' ') || undefined;
  const [open, setOpen] = useState(expandable?.defaultOpen ?? false);
  const Chevron = open ? ChevronUp : ChevronDown;

  const titleClass = cx(ACTION, wrapTitle ? WRAPPED : ONE_LINE, TITLE_TEXT[density]);
  // A title cut to one line keeps the full text on hover. A wrapped one shows it all.
  const hoverText = wrapTitle ? undefined : title;
  let titleNode: ReactNode;
  if (onOpen) {
    titleNode = (
      <button
        ref={titleRef as Ref<HTMLButtonElement> | undefined}
        type="button"
        title={hoverText}
        aria-describedby={describedBy}
        className={titleClass}
        onClick={(event) => onOpen(event)}
      >
        {title}
      </button>
    );
  } else if (href !== undefined) {
    titleNode = (
      <a
        ref={titleRef as Ref<HTMLAnchorElement> | undefined}
        href={href}
        title={hoverText}
        aria-describedby={describedBy}
        className={titleClass}
        onClick={onNavigate}
      >
        {title}
      </a>
    );
  } else if (expandable) {
    // Expand-only row: the whole row is one toggle (one Tab stop), named by the title, like a disclosure.
    titleNode = (
      <Collapsible.Trigger
        ref={titleRef as Ref<HTMLButtonElement> | undefined}
        title={hoverText}
        aria-describedby={describedBy}
        className={titleClass}
      >
        {title}
      </Collapsible.Trigger>
    );
  } else {
    // A plain title is the row's words. Given titleRef it is a landing: code focuses it, Tab never stops on it.
    titleNode = (
      <span
        ref={titleRef as Ref<HTMLSpanElement> | undefined}
        tabIndex={titleRef ? -1 : undefined}
        className={cx('ax-block ax-min-w-none ax-break-words ax-text-fg', TITLE_TEXT[density], titleRef && TEXT_LANDING)}
      >
        {title}
      </span>
    );
  }

  let toggle: ReactNode = null;
  if (expandable?.label !== undefined) {
    toggle = (
      <div className={cx(ABOVE, 'ax-shrink-0')}>
        <Collapsible.Trigger asChild>
          <IconButton label={expandable.label} icon={Chevron} size={density === 'compact' ? 'sm' : 'md'} />
        </Collapsible.Trigger>
      </div>
    );
  } else if (expandable) {
    toggle = (
      <span className={INDICATOR_BOX[density]}>
        <Chevron aria-hidden="true" focusable="false" data-part="indicator" className={INDICATOR} />
      </span>
    );
  }

  const opens = Boolean(onOpen) || href !== undefined || expandable !== undefined;
  const roomy = density === 'comfortable' && Boolean(meta || description || wrapTitle);
  const row = (
    <div className={cx(ROW, ROW_GAP[density], roomy ? 'ax-py-sm' : 'ax-py-xs', opens && ROW_OPENS)}>
      <div className={LINES[density]}>
        <div className={cx(HEAD[density], leading ? 'ax-min-w-row-led ax-basis-row-led' : 'ax-min-w-row-words ax-basis-row-words')}>
          {leading ? <div className="ax-flex ax-shrink-0 ax-items-center">{leading}</div> : null}
          <div className={WORDS}>
            {titleNode}
            {meta ? (
              <div id={metaId} data-part="meta" className={META}>
                {meta}
              </div>
            ) : null}
            {description ? (
              <p id={descriptionId} data-part="description" className="ax-m-none ax-line-clamp-2 ax-break-words ax-text-meta ax-text-fg-muted">
                {description}
              </p>
            ) : null}
          </div>
        </div>
        {trailing ? (
          <div data-part="trailing" className={TRAILING}>
            {trailing}
          </div>
        ) : null}
      </div>
      {toggle}
    </div>
  );

  const LI = 'ax-m-none ax-p-none ax-border-0';
  // Lined up with the title of a row that has no `leading`. A row may pass one that draws nothing (a closed dialog, a live region with nothing to
  // say), so the space under it comes only with something to see.
  const under = below ? <div className={cx('ax-px-md', UNDER[density], opens && UNDER_OPENS)}>{below}</div> : null;
  if (!expandable) {
    return (
      <li className={LI}>
        {row}
        {under}
      </li>
    );
  }
  return (
    <Collapsible.Root asChild open={open} onOpenChange={setOpen}>
      <li className={LI}>
        {row}
        {under}
        <Collapsible.Content className={cx('ax-text-body ax-text-fg', CONTENT[density])}>{expandable.content}</Collapsible.Content>
      </li>
    </Collapsible.Root>
  );
}
