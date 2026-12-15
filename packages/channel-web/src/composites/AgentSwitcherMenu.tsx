/**
 * A composite: the sidebar's agent switcher, a menu whose trigger shows which agent the sidebar is about.
 *
 * Why not a package `Button` or `IconButton` as the `Menu` trigger:
 * - Expanded, the trigger is the agent's avatar, its name and a chevron. The name is written by a person and may run
 *   to 128 characters. The package `Button` is one line that never shrinks below its label, so a long name ran out of
 *   the 258px sidebar. Here the name takes the free width and wraps anywhere, so it is always fully on screen.
 * - Collapsed, the trigger is the avatar alone, in the 56px icon rail, with the waiting mark on its corner. `IconButton`
 *   takes only a glyph, and a `Button` holding the avatar is wider than the rail.
 *
 * The whole menu is the composite, not just its trigger: `Menu` attaches Radix's props and ref to its trigger element,
 * and a `CustomSection` between the two would swallow them.
 *
 * The trigger carries {@link NEW_AGENT_OPENER_ATTR}: the new-agent flow replaces the whole workspace, so focus comes
 * back to it by that attribute after the remount (`lib/new-agent-return-focus.ts`). The look follows `NavItem`'s row
 * and rail square. Names are only ever React text.
 */
import type { ReactNode } from 'react';
import { Avatar, defineComposite, Menu, StatusMark, Tooltip } from '@project-ax/ui';
import { ChevronsUpDown } from 'lucide-react';
import { NEW_AGENT_OPENER_ATTR } from '@/lib/new-agent-return-focus';

export interface AgentSwitcherMenuProps {
  /** The selected agent's name: the avatar's initials, and the trigger's text when expanded. */
  name: string;
  /** The trigger's accessible name (the agent, its state, another agent waiting, "Switch agent"). */
  label: string;
  /** Another agent is waiting on the person: a mark on the trigger. `label` says it too. */
  othersWaiting: boolean;
  /** The sidebar's icon rail: the avatar alone, with a "Switch agent" tooltip. */
  collapsed: boolean;
  /** The menu's groups (`MenuGroup`). */
  children: ReactNode;
}

const FOCUS =
  'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-inset focus-visible:ax-outline-line-ring';
const BUTTON =
  'ax-box-border ax-flex ax-items-center ax-border-none ax-rounded-md enabled:ax-bg-transparent ax-font-sans ax-text-fg ' +
  'ax-cursor-pointer motion-safe:ax-transition-colors motion-safe:ax-duration-fast enabled:hover:ax-bg-muted enabled:aria-expanded:ax-bg-accent-soft ' +
  FOCUS;
// Takes the free width beside the ⋮ and grows with a wrapped name; 40px at md+, 44px below.
const ROW = 'ax-min-w-none ax-flex-1 ax-gap-sm ax-px-sm ax-py-xs ax-text-start max-md:ax-min-h-touch md:ax-min-h-control-md';
// The rail's square, IconButton's md size, positioned for the waiting mark.
const RAIL = 'ax-relative ax-shrink-0 ax-justify-center ax-p-none ax-h-control-md ax-w-control-md max-md:ax-min-h-touch max-md:ax-min-w-touch';
const NAME = 'ax-min-w-none ax-flex-1 ax-break-anywhere ax-text-body-strong';
const CORNER = 'ax-absolute ax-right-xs ax-top-xs ax-flex';
const GLYPH = 'ax-h-lg ax-w-lg ax-shrink-0 ax-text-fg-muted';

const opener = { [NEW_AGENT_OPENER_ATTR]: '' };

export const AgentSwitcherMenu = defineComposite({
  name: 'AgentSwitcherMenu',
  purpose: 'The sidebar agent switcher: a menu whose trigger shows the selected agent (avatar, wrapping name, waiting mark).',
  render: ({ name, label, othersWaiting, collapsed, children }: AgentSwitcherMenuProps) => {
    const trigger = collapsed ? (
      <Tooltip label="Switch agent" side="right" repeatsName>
        <button type="button" aria-label={label} className={`${BUTTON} ${RAIL}`} {...opener}>
          <Avatar name={name} size="md" />
          {othersWaiting && (
            <span className={CORNER}>
              <StatusMark tone="warning" />
            </span>
          )}
        </button>
      </Tooltip>
    ) : (
      <button type="button" aria-label={label} className={`${BUTTON} ${ROW}`} {...opener}>
        <Avatar name={name} size="md" />
        <span className={NAME}>{name}</span>
        {othersWaiting && <StatusMark tone="warning" />}
        <ChevronsUpDown aria-hidden="true" className={GLYPH} />
      </button>
    );
    return (
      <Menu align="start" width="trigger" trigger={trigger}>
        {children}
      </Menu>
    );
  },
});
