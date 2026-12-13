/**
 * `AdminShell` with its route held in state, for the suites that test the shell on its own.
 *
 * Since S6b-3a the shell is controlled: `App.tsx` reads the route from the address and pushes a path on every
 * `onNavigate`. Here `onNavigate` just sets the route, so a tab click shows the tab as it does in the app. The address
 * itself is pinned in `__tests__/settings-url.test.tsx`.
 */
import { useState } from 'react';
import { AdminShell, type AdminShellProps } from '../AdminShell';
import type { AdminTabId } from '../AdminSidebar';
import type { SettingsRoute } from '@/lib/settings-route';

export function RoutedAdminShell({
  initialTab = 'skills',
  ...props
}: Omit<AdminShellProps, 'route' | 'onNavigate'> & { initialTab?: AdminTabId }) {
  const [route, setRoute] = useState<SettingsRoute>({ kind: 'settings', tab: initialTab });
  return <AdminShell {...props} route={route} onNavigate={setRoute} />;
}
