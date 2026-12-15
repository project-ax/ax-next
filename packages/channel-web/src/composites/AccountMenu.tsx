/**
 * A composite: the sidebar's account menu, whose trigger shows who is signed in.
 *
 * Why not a package `Button` or `IconButton` as the `Menu` trigger:
 * - Expanded, the trigger shows the person's avatar, their name over their role, and a chevron. The name is written
 *   by a person and can be long. The package `Button` is a single line that never shrinks below its label, so a long
 *   name would run out of the sidebar. Here the name takes the free width and wraps anywhere.
 * - Collapsed, the trigger is the avatar alone in the 56px icon rail. `IconButton` takes only a glyph.
 * - The trigger carries `data-settings-opener` when the menu can open Settings. Settings replaces the sidebar, so
 *   focus comes back to this control by that attribute after the remount (`lib/settings-return-focus.ts`). The
 *   package `Button` takes no data attributes.
 *
 * The whole menu is the composite, not just its trigger, as with `AgentSwitcherMenu`: `Menu` attaches Radix's props
 * and its ref to the trigger element, and a `CustomSection` between them would swallow both. Names are only ever
 * React text.
 */
import type { ReactNode } from 'react';
import { Avatar, defineComposite, Menu, Tooltip } from '@project-ax/ui';
import { ChevronsUpDown } from 'lucide-react';
import { SETTINGS_OPENER_ATTR } from '@/lib/settings-return-focus';

export interface AccountMenuProps {
  /** The signed-in person's name: the avatar's initials, and the trigger's first line when expanded. */
  name: string;
  /** The second line: "Admin" or "Member". */
  role: string;
  /** The sidebar's icon rail: the avatar alone, named by `aria-label`. */
  collapsed: boolean;
  /** The menu can open Settings: the trigger is where focus comes back to when Settings closes. */
  opensSettings: boolean;
  /** Shown above the items: who is signed in, usage, version. */
  header: ReactNode;
  /** The menu's items. */
  children: ReactNode;
}

const FOCUS =
  'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-inset focus-visible:ax-outline-line-ring';
const BUTTON =
  'ax-box-border ax-flex ax-w-full ax-items-center ax-gap-sm ax-border-none ax-rounded-md enabled:ax-bg-transparent ax-font-sans ' +
  'ax-text-fg ax-text-start ax-cursor-pointer motion-safe:ax-transition-colors motion-safe:ax-duration-fast ' +
  'enabled:hover:ax-bg-muted enabled:aria-expanded:ax-bg-muted ax-px-xs ax-py-xs max-md:ax-min-h-touch md:ax-min-h-control-md ' +
  FOCUS;
const LINES = 'ax-flex ax-min-w-none ax-flex-1 ax-flex-col';
const NAME = 'ax-break-anywhere ax-text-body ax-text-fg';
const ROLE = 'ax-text-caption ax-text-fg-muted';
const GLYPH = 'ax-h-lg ax-w-lg ax-shrink-0 ax-text-fg-muted';

export const AccountMenu = defineComposite({
  name: 'AccountMenu',
  purpose: 'The sidebar account menu: a menu whose trigger shows the signed-in person (avatar, wrapping name, role).',
  render: ({ name, role, collapsed, opensSettings, header, children }: AccountMenuProps) => {
    const opener = opensSettings ? { [SETTINGS_OPENER_ATTR]: '' } : {};
    const trigger = (
      <Tooltip label={`${name}, account menu`} side="right" repeatsName={collapsed}>
        <button
          type="button"
          className={BUTTON}
          {...(collapsed ? { 'aria-label': `${name}, account menu` } : {})}
          {...opener}
        >
          <Avatar name={name} size="md" tone="neutral" />
          {!collapsed && (
            <>
              <span className={LINES}>
                <span className={NAME}>{name}</span>
                <span className={ROLE}>{role}</span>
              </span>
              <ChevronsUpDown aria-hidden="true" className={GLYPH} />
            </>
          )}
        </button>
      </Tooltip>
    );
    return (
      <Menu width="trigger" align="start" trigger={trigger} header={header}>
        {children}
      </Menu>
    );
  },
});
