import { AppShell } from '@project-ax/ui';
import { useIsCompact } from '@/lib/use-compact';
import { ModelsTab } from './ModelsTab';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { allowedSettingsRoute, settingsRoutePath, settingsRouteTab, type SettingsRoute } from '@/lib/settings-route';
import { AdminSidebar, type AdminTabId } from './AdminSidebar';
import { AdminFrameContext, type AdminFrame } from './admin-page';
import { ProvidersPanel } from './ProvidersPanel';
import { ModelConfigTab } from './ModelConfigTab';
import { AuthProvidersTab } from './AuthProvidersTab';
import { AgentForm } from './AgentForm';
import { AgentEditorPage } from './AgentEditorPage';
import { PromoteSkillPage } from './PromoteSkillPage';
import { TeamList } from './TeamList';
import { BrandingTab } from './BrandingTab';
import { SlackTab } from './SlackTab';
import { UsageTab } from './UsageTab';
import { StorageTab } from './StorageTab';
import { SkillsTab } from '../settings/SkillsTab';
import { SkillEditorPage } from '../settings/SkillEditorPage';
import { ConnectorsTab } from '../settings/ConnectorsTab';
import { ConnectorEditorPage } from '../settings/ConnectorEditorPage';
import { SitesTab } from '../settings/SitesTab';
import { RoutinesTab } from '../routines/RoutinesTab';
import { RoutineEditorPage } from '../routines/RoutineEditorPage';
import { DefaultRoutineEditorPage } from './DefaultRoutineEditorPage';

export interface AdminShellProps {
  /**
   * Admins get the full set of admin tabs (Connectors among them — only admins
   * define connectors); every user gets the Settings tabs (Skills, Sites,
   * Agents, …). The admin-only tabs are gated here AND on the
   * server — every /admin/* route enforces role === 'admin' regardless of what
   * the in-shell nav shows, so hiding the tabs is a UX nicety, not the boundary.
   */
  isAdmin: boolean;
  onClose: () => void;
  /**
   * What the back button calls the place you came from. It said "chat"
   * unconditionally, which was fine while chat was the only shell that could
   * open Settings — and became a wrong sign the moment the workspace could,
   * pointing people at a surface that is being retired.
   *
   * Naming the destination (rather than a bare "Back") is the existing design
   * and worth keeping; it just has to be the CALLER's destination.
   */
  backLabel?: string;
  /**
   * Where Settings is: the address `App.tsx` read (`lib/settings-route.ts`). An admin-only tab or a Workspace defaults
   * page is honoured only for an admin; anyone else sees the nearest page they may open, the same as the nav allows.
   */
  route: SettingsRoute;
  /** Go to another Settings page: a tab click, or a page's own link (Models' "AI model keys"). App pushes its path. */
  onNavigate: (route: SettingsRoute) => void;
}

export function AdminShell({
  isAdmin,
  route,
  onNavigate,
  onClose,
  backLabel = 'chat',
}: AdminShellProps) {
  const shown = allowedSettingsRoute(route, isAdmin);
  // An editor page belongs to a tab: its nav item stays current while one is open, but the tab's own body is not drawn.
  const activeTab: AdminTabId = settingsRouteTab(shown);
  const tab: AdminTabId | null = shown.kind === 'settings' ? shown.tab : null;
  const compact = useIsCompact();
  const [navOpen, setNavOpen] = useState(false);

  // TASK-510 — opening Settings takes focus INTO it.
  //
  // Settings is a pane swap (see `App.tsx`): the menu item that opened it is
  // destroyed in the same commit that mounts this shell, so nothing holds the
  // keyboard and a screen-reader user is left on `<body>` in a surface they
  // were never taken to. The page heading is the target, not the first
  // focusable (the back button): it announces WHERE you are, and it is the
  // one title present on every tab (TASK-446).
  //
  // Mount-only on purpose: switching tabs (a new address, the same mounted
  // shell) leaves focus on the nav item the person chose, which is where they
  // are working.
  //
  // A LAYOUT effect, not a passive one (TASK-451): a passive effect runs a
  // task after the commit, a window in which the heading is on screen and
  // focus is still on `<body>`.
  const headingRef = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  // On a phone the sidebar (and its back) sits in a closed drawer, so the page carries the way out. On desktop the
  // sidebar's back is the exit and the page shows none.
  const frame = useMemo<AdminFrame>(
    () => ({ titleRef: headingRef, back: compact ? { label: backLabel, onBack: onClose } : undefined }),
    [compact, backLabel, onClose],
  );

  const body = <>
    {tab === 'skills' && <SkillsTab isAdmin={isAdmin} />}
    {(shown.kind === 'skill-new' || shown.kind === 'skill-edit' || shown.kind === 'workspace-skill-new' || shown.kind === 'workspace-skill-edit') && (
      <SkillEditorPage key={settingsRoutePath(shown)} route={shown} />
    )}
    {tab === 'sites' && <SitesTab />}
    {/* The list and the directory are one mounted tab (a route each), so moving between them keeps what it loaded. */}
    {(tab === 'connectors' || shown.kind === 'connector-directory') && isAdmin && (
      <ConnectorsTab view={shown.kind === 'connector-directory' ? 'directory' : 'list'} />
    )}
    {(shown.kind === 'connector-new' || shown.kind === 'connector-edit' || shown.kind === 'connector-request' || shown.kind === 'connector-listing') && (
      <ConnectorEditorPage key={settingsRoutePath(shown)} route={shown} />
    )}
    {tab === 'providers' && <ProvidersPanel />}
    {tab === 'model-config' && <ModelConfigTab />}
    {tab === 'models' && <ModelsTab onOpenKeys={() => onNavigate({ kind: 'settings', tab: 'providers' })} />}
    {tab === 'auth-providers' && <AuthProvidersTab />}
    {tab === 'agents' && <AgentForm />}
    {(shown.kind === 'agent-new' || shown.kind === 'agent-edit') && (
      <AgentEditorPage key={settingsRoutePath(shown)} route={shown} isAdmin={isAdmin} />
    )}
    {shown.kind === 'skill-promote' && <PromoteSkillPage key={settingsRoutePath(shown)} route={shown} />}
    {(shown.kind === 'routine-new' || shown.kind === 'routine-edit') && <RoutineEditorPage key={settingsRoutePath(shown)} route={shown} />}
    {(shown.kind === 'default-routine-new' || shown.kind === 'default-routine-edit') && <DefaultRoutineEditorPage key={settingsRoutePath(shown)} route={shown} />}
    {tab === 'routines' && (
      <RoutinesTab
        isAdmin={isAdmin}
        category={shown.kind === 'settings' ? shown.category ?? 'scheduled' : 'scheduled'}
        onCategory={(category) => onNavigate({ kind: 'settings', tab: 'routines', category })}
      />
    )}
    {tab === 'teams' && <TeamList />}
    {tab === 'slack' && isAdmin && <SlackTab />}
    {tab === 'branding' && <BrandingTab />}
    {tab === 'usage' && <UsageTab />}
    {tab === 'storage' && <StorageTab isAdmin={isAdmin} />}
  </>;

  return (
    <AdminFrameContext.Provider value={frame}>
    <AppShell
      compact={compact}
      navOpen={navOpen}
      onNavOpenChange={setNavOpen}
      navLabel="Settings navigation"
      sidebar={
        <AdminSidebar activeTab={activeTab} isAdmin={isAdmin}
          onTabChange={(tab) => { onNavigate({ kind: 'settings', tab }); setNavOpen(false); }}
          onBack={onClose} backLabel={backLabel} />
      }
    >
      {body}
    </AppShell>
    </AdminFrameContext.Provider>
  );
}
