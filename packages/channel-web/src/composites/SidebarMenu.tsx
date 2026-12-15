/**
 * A composite: a sidebar menu whose trigger is led by an avatar. Two callers: the agent switcher (which agent the
 * sidebar is about) and the account menu (who is signed in).
 *
 * The package gap: `Menu` has no avatar-led trigger that wraps.
 * - Expanded, the trigger is an avatar, a person-written name (up to 128 characters for an agent), an optional line
 *   under it (the person's role), an optional mark, and a chevron. The package `Button` is one line that never shrinks
 *   below its label, so a long name ran out of the 258px sidebar. Here the name takes the free width and wraps
 *   anywhere, so it is always fully on screen.
 * - Collapsed, the trigger is the avatar alone in a square in the 56px icon rail, with the mark on its corner.
 *   `IconButton` takes only a glyph, and a `Button` holding the avatar is wider than the rail.
 * - The trigger carries a return-focus data attribute (`openerAttr`): the new-agent flow and Settings both replace the
 *   sidebar, so focus comes back to it by that attribute after the remount. `Button` takes no data attributes.
 *
 * The whole menu is the composite, not just its trigger: `Menu` attaches Radix's props and ref to its trigger element,
 * and a `CustomSection` between the two would swallow them. All menu behaviour stays in the package `Menu`. The look
 * follows `NavItem`'s row and rail square. Names are only ever React text.
 */
import type { ReactNode } from 'react';
import { Avatar, defineComposite, Menu, Tooltip } from '@project-ax/ui';
import { ChevronsUpDown } from 'lucide-react';

export interface SidebarMenuProps {
  /** The avatar's initials, and the trigger's first line when expanded. */
  name: string;
  /** A line under the name when expanded (the person's role). */
  secondary?: string | undefined;
  /** A mark beside the name, or on the avatar's corner when collapsed (another agent waiting). Say it in `label` too. */
  mark?: ReactNode;
  /** The trigger's accessible name. Without it the name is the trigger's text (name, then `secondary`). */
  label?: string | undefined;
  /** The trigger's tooltip. `repeatsName` when it says what `label` already says. */
  tooltip?: { label: string; repeatsName: boolean } | undefined;
  /** The return-focus data attribute's name, set (empty) on the trigger. */
  openerAttr?: string | undefined;
  avatarTone?: 'brand' | 'neutral' | undefined;
  /** The sidebar's icon rail: the avatar alone. */
  collapsed: boolean;
  /** Shown above the items. */
  header?: ReactNode;
  /** The menu's items or groups. */
  children: ReactNode;
}

const FOCUS =
  'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-inset focus-visible:ax-outline-line-ring';
const BUTTON =
  'ax-box-border ax-flex ax-items-center ax-border-none ax-rounded-md enabled:ax-bg-transparent ax-font-sans ax-text-fg ' +
  'ax-cursor-pointer motion-safe:ax-transition-colors motion-safe:ax-duration-fast enabled:hover:ax-bg-muted enabled:aria-expanded:ax-bg-accent-soft ' +
  FOCUS;
// Fills the sidebar's width: in a block footer (the account menu) through w-full, and beside the caller's other
// controls in a flex row (the agent switcher) through flex-1. `Menu width="trigger"` sizes the popover to it, so a
// trigger that shrank to a short name would squeeze the menu. Grows with a wrapped name; 40px at md+, 44px below.
const ROW = 'ax-w-full ax-min-w-none ax-flex-1 ax-gap-sm ax-px-sm ax-py-xs ax-text-start max-md:ax-min-h-touch md:ax-min-h-control-md';
// The rail's square, IconButton's md size, positioned for the mark.
const RAIL = 'ax-relative ax-shrink-0 ax-justify-center ax-p-none ax-h-control-md ax-w-control-md max-md:ax-min-h-touch max-md:ax-min-w-touch';
const LINES = 'ax-flex ax-min-w-none ax-flex-1 ax-flex-col';
const NAME = 'ax-min-w-none ax-flex-1 ax-break-anywhere ax-text-body-strong';
const SECONDARY = 'ax-text-caption ax-text-fg-muted';
const CORNER = 'ax-absolute ax-right-xs ax-top-xs ax-flex';
const GLYPH = 'ax-h-lg ax-w-lg ax-shrink-0 ax-text-fg-muted';

export const SidebarMenu = defineComposite({
  name: 'SidebarMenu',
  purpose: 'A sidebar menu with an avatar-led trigger: avatar, wrapping name, optional second line and mark; the avatar alone in the rail.',
  render: ({ name, secondary, mark, label, tooltip, openerAttr, avatarTone, collapsed, header, children }: SidebarMenuProps) => {
    const attrs = {
      ...(label !== undefined ? { 'aria-label': label } : {}),
      ...(openerAttr !== undefined ? { [openerAttr]: '' } : {}),
    };
    const avatar = <Avatar name={name} size="md" {...(avatarTone ? { tone: avatarTone } : {})} />;
    const nameSpan = <span className={NAME}>{name}</span>;
    const button = collapsed ? (
      <button type="button" className={`${BUTTON} ${RAIL}`} {...attrs}>
        {avatar}
        {mark != null && mark !== false && <span className={CORNER}>{mark}</span>}
      </button>
    ) : (
      <button type="button" className={`${BUTTON} ${ROW}`} {...attrs}>
        {avatar}
        {secondary !== undefined ? (
          <span className={LINES}>
            {nameSpan}
            <span className={SECONDARY}>{secondary}</span>
          </span>
        ) : (
          nameSpan
        )}
        {mark}
        <ChevronsUpDown aria-hidden="true" className={GLYPH} />
      </button>
    );
    const trigger = tooltip ? (
      <Tooltip label={tooltip.label} side="right" repeatsName={tooltip.repeatsName}>
        {button}
      </Tooltip>
    ) : (
      button
    );
    return (
      <Menu align="start" width="trigger" trigger={trigger} {...(header !== undefined ? { header } : {})}>
        {children}
      </Menu>
    );
  },
});
