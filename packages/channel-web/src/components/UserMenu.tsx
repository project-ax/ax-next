import { PersonalUsageLine } from './PersonalUsageLine';
/**
 * UserMenu — popover at the bottom of the sidebar.
 *
 * Click the user row → opens a popover with: Settings (every user — TASK-42),
 * an Appearance submenu (Light / Dark / System), and Sign out. (Neither Routines
 * nor Credentials is a top-level entry anymore — both live inside Settings:
 * Routines is a Settings tab, credentials live on each connector.)
 *
 * SECURITY NOTE — UI affordance only. Every user can now open Settings; the
 * admin-only *tabs* inside it are gated in-shell. That in-shell gating is a UX
 * nicety, not a security boundary — the real access control sits on the server:
 * every `/admin/*` route checks `role === 'admin'` regardless of what the menu
 * or the shell shows, and the user-scoped Settings routes server-force the
 * caller's own id (a user can only ever read/change their own data).
 */
import { SETTINGS_OPENER_ATTR } from '../lib/settings-return-focus';
import { useUser } from '../lib/user-context';
import { signOut } from '../lib/auth';
import { useTheme, setTheme, type Theme } from '../lib/theme';
import { Avatar, Menu, MenuItem, MenuRadioGroup, MenuSub, Text, Tooltip } from '@project-ax/ui';
import { Button } from './ui/button';

interface ThemeOption {
  value: Theme;
  label: string;
}
const THEME_OPTIONS: ThemeOption[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  // 'auto' lets the OS preference drive (prefers-color-scheme); see lib/theme.ts.
  { value: 'auto', label: 'System' },
];

export function UserMenu({
  onOpenAdminSettings,
  collapsed = false,
}: {
  onOpenAdminSettings?: (() => void) | undefined;
  collapsed?: boolean;
} = {}) {
  const user = useUser();
  const theme = useTheme();

  if (!user) return null;

  return (
    <div className="user-row-wrap relative">
      <Menu
        width="trigger"
        align="start"
        trigger={
          <Tooltip label={`${user.name}, account menu`} side="right" repeatsName={collapsed}>
      <Button variant="ghost"
        type="button"
        aria-label={collapsed ? `${user.name}, account menu` : undefined}
        // TASK-443 — where focus comes back to when Settings closes.
        //
        // Settings is a pane swap, not an overlay: opening it unmounts this
        // whole sidebar, so there is no surviving node for a captured-ref
        // restore to aim at, and a detached-node restore silently lands on
        // `<body>`. `focusSettingsOpener` finds THIS control's successor in the
        // re-mounted tree by this attribute instead. See
        // `lib/settings-return-focus.ts`.
        //
        // Conditional on purpose: only a menu that can really open Settings
        // claims to be the door to it. `UserMenu` renders the item either way
        // (that was TASK-340's dead-control bug), and marking a menu whose
        // `onOpenAdminSettings` is undefined would hand focus to a control
        // that goes nowhere.
        {...(onOpenAdminSettings ? { [SETTINGS_OPENER_ATTR]: '' } : {})}
        // Keep `user-row` as a structural test hook — no CSS targets it.
        // The sidebar's footer supplies the inset, so the trigger takes
        // `w-full` and fills the wrap's content area exactly —
        // earlier `w-[calc(100%-16px)]` left an extra 16px gap on the
        // right edge and pushed the avatar off-centre when collapsed.
        className="
          user-row group flex items-center gap-2.5 cursor-pointer w-full
          h-auto min-h-11 px-1.5 py-[7px] rounded-md transition-colors
          hover:bg-muted aria-expanded:bg-muted
        "
      >
        <Avatar name={user.name} size="md" tone="neutral" />
        <span className={collapsed ? 'sr-only' : 'flex min-w-0 flex-1 flex-col gap-px text-left'}>
          <span className="user-name text-[12.5px] leading-[1.15] tracking-[-0.005em] text-foreground truncate">
            {user.name}
          </span>
          <span className="user-email text-[10.5px] leading-[1.15] text-muted-foreground truncate">
            {user.role === 'admin' ? 'Admin' : 'Member'}
          </span>
        </span>
        {!collapsed && <svg
          viewBox="0 0 10 10"
          aria-hidden="true"
          className="
            shrink-0 h-2.5 w-2.5 text-muted-foreground transition-transform duration-150
            group-aria-expanded:rotate-180
          "
        >
          <path
            d="M2.5 6 L5 3.5 L7.5 6"
            stroke="currentColor"
            strokeWidth="1.4"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>}
      </Button>
          </Tooltip>
        }
        header={
          <>
            <div className="flex items-center gap-2.5">
              <Avatar name={user.name} size="lg" shape="round" tone="neutral" />
              <div className="min-w-0">
                <Text role="body-strong" truncate>{user.name}</Text>
                <Text role="caption" truncate>{user.email}</Text>
              </div>
            </div>
            <PersonalUsageLine />
            <Text role="caption">ax v0.3</Text>
          </>
        }
      >
        <MenuItem onSelect={() => onOpenAdminSettings?.()}>Settings</MenuItem>
        <MenuSub label="Appearance">
          <MenuRadioGroup
            label="Theme"
            keepOpen
            value={theme}
            options={THEME_OPTIONS}
            onValueChange={setTheme}
          />
        </MenuSub>
        <MenuItem onSelect={() => signOut()}>Sign out</MenuItem>
      </Menu>
    </div>
  );
}
