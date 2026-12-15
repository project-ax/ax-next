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
import { useUser } from '../lib/user-context';
import { signOut } from '../lib/auth';
import { useTheme, setTheme, type Theme } from '../lib/theme';
import { Avatar, CustomSection, MenuItem, MenuRadioGroup, MenuSub, Text } from '@project-ax/ui';
import { AccountMenu } from '@/composites/AccountMenu';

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
    <CustomSection reason="The trigger shows who is signed in: an avatar and a person-written name that must wrap in the sidebar, or the avatar alone in the 56px rail, and it carries the Settings return-focus attribute. A package Button never wraps or takes data attributes, and IconButton takes only a glyph.">
      <AccountMenu
        name={user.name}
        role={user.role === 'admin' ? 'Admin' : 'Member'}
        collapsed={collapsed}
        // TASK-443 — where focus comes back to when Settings closes.
        //
        // Settings is a pane swap, not an overlay: opening it unmounts this
        // whole sidebar, so there is no surviving node for a captured-ref
        // restore to aim at, and a detached-node restore silently lands on
        // `<body>`. `focusSettingsOpener` finds THIS control's successor in the
        // re-mounted tree by its attribute instead. See
        // `lib/settings-return-focus.ts`.
        //
        // Conditional on purpose: only a menu that can really open Settings
        // claims to be the door to it. `UserMenu` renders the item either way
        // (that was TASK-340's dead-control bug), and marking a menu whose
        // `onOpenAdminSettings` is undefined would hand focus to a control
        // that goes nowhere.
        opensSettings={onOpenAdminSettings !== undefined}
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
      </AccountMenu>
    </CustomSection>
  );
}
