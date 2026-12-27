/**
 * `AdminShell` with its route held in state, for the suites that test the shell on its own.
 *
 * Since S6b-3a the shell is controlled: `App.tsx` reads the route from the address and pushes a path on every
 * `onNavigate`. Here `onNavigate` just sets the route, so a tab click shows the tab as it does in the app. A move made
 * through `lib/app-history` (an opener's push, an editor's back or `done()`) is followed too, as `App` follows the
 * address: a suite that opens an editor sets the address to where it starts (`initialRoute`'s path). The leave guard's
 * question is drawn here as `App` draws it. The address itself is pinned in `__tests__/settings-url.test.tsx`.
 */
import { useEffect, useState } from 'react';
import { AdminShell, type AdminShellProps } from '../AdminShell';
import { FIRST_SETTINGS_TAB, type AdminTabId } from '../AdminSidebar';
import { subscribePath } from '@/lib/app-history';
import { LeaveGuardHost } from '@/lib/leave-guard';
import { parseSettingsRoute, type SettingsRoute } from '@/lib/settings-route';

export function RoutedAdminShell({
  initialTab = FIRST_SETTINGS_TAB,
  initialRoute,
  ...props
}: Omit<AdminShellProps, 'route' | 'onNavigate'> & { initialTab?: AdminTabId; initialRoute?: SettingsRoute }) {
  const [route, setRoute] = useState<SettingsRoute>(initialRoute ?? { kind: 'settings', tab: initialTab });
  useEffect(
    () =>
      subscribePath((path) => {
        const next = parseSettingsRoute(path);
        if (next !== null) setRoute(next);
      }),
    [],
  );
  return (
    <>
      <AdminShell {...props} route={route} onNavigate={setRoute} />
      <LeaveGuardHost />
    </>
  );
}
