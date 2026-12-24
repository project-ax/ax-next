// packages/channel-web/src/components/admin/AdminSidebar.tsx
import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { Button, NavItem, NavSection, Sidebar } from '@project-ax/ui';

export type AdminTabId =
  // User tabs (every user) — the agent-centric Settings surface: Sites ·
  // Agents. Sites holds the two per-person site lists (Allowed sites,
  // Sites we read without asking) that used to sit under Connectors.
  // Agents are owner-scoped, so every user lists + manages their OWN agents here
  // (attaching connectors; signing in happens in each agent's rail).
  | 'sites'
  | 'agents'
  | 'routines'
  // TASK-690 — every person's own storage bar; an admin also sees the limit
  // form and everyone's usage inside the same tab, so the admin nav stays put.
  | 'storage'
  // Admin tabs (admins only) — genuinely workspace-level config with no user
  // counterpart. Connectors is one since slice 2a: only admins define
  // connectors (each connector is still the single home for its own key(s)).
  | 'connectors'
  // The company's skills. Everyone's own are on the workspace's Skills page.
  | 'skills'
  | 'providers'
  | 'models'
  | 'model-config'
  | 'auth-providers'
  | 'teams'
  // TASK-1093 — connect a Slack workspace so people can DM their own agent.
  | 'slack'
  | 'branding'
  | 'usage';

type NavEntry = { id: AdminTabId; label: string };

/** What the nav calls each tab — also what an editor page's back link names ("Back to Routines"). */
export const SETTINGS_TAB_LABELS: Record<AdminTabId, string> = {
  skills: 'Skills',
  sites: 'Sites',
  agents: 'Agents',
  routines: 'Routines',
  storage: 'Storage',
  connectors: 'Connectors',
  providers: 'AI model keys',
  models: 'Models',
  'model-config': 'Helper model',
  'auth-providers': 'Sign-in methods',
  teams: 'Teams',
  slack: 'Slack',
  branding: 'Branding',
  usage: 'Usage',
};

const entry = (id: AdminTabId): NavEntry => ({ id, label: SETTINGS_TAB_LABELS[id] });

const USER_TABS = ['sites', 'agents', 'routines', 'storage'] as const satisfies readonly AdminTabId[];
const USER_NAV: NavEntry[] = USER_TABS.map(entry);

/** The tab Settings opens on: the first in the nav, which is the same for everyone. */
export const FIRST_SETTINGS_TAB: AdminTabId = USER_TABS[0];

export const ADMIN_NAV: NavEntry[] = [
  // Slice 2a — only admins define connectors, so it leads the Admin group.
  entry('connectors'),
  entry('skills'),
  entry('providers'),
  entry('models'),
  entry('model-config'),
  entry('auth-providers'),
  entry('teams'),
  // TASK-1093 — before Branding, so Usage stays right after Branding.
  entry('slack'),
  entry('branding'),
  // TASK-692 — who used what, the two per-person limits, and the pause switch.
  entry('usage'),
];

export interface AdminSidebarProps {
  activeTab: AdminTabId;
  isAdmin: boolean;
  onTabChange: (tab: AdminTabId) => void;
  onBack: () => void;
  /** Names the destination — "chat", "workspace". See AdminShell. */
  backLabel: string;
}

function NavItems({ items, activeTab, onTabChange }: {
  items: NavEntry[]; activeTab: AdminTabId; onTabChange: (tab: AdminTabId) => void;
}) {
  return items.map((item) => (
    <NavItem key={item.id} label={item.label} current={activeTab === item.id} onSelect={() => onTabChange(item.id)} />
  ));
}

export function AdminSidebar({ activeTab, isAdmin, onTabChange, onBack, backLabel }: AdminSidebarProps) {
  const adminActive = ADMIN_NAV.some((item) => item.id === activeTab);
  const [expanded, setExpanded] = useState(adminActive);
  // Returning to a personal screen closes the workspace group. Manual expansion
  // still lets an admin find those pages from a personal screen.
  const [previousTab, setPreviousTab] = useState(activeTab);
  if (previousTab !== activeTab) {
    setPreviousTab(activeTab);
    setExpanded(adminActive);
  }
  const backName = backLabel.charAt(0).toUpperCase() + backLabel.slice(1);
  return (
    <Sidebar
      label="Settings"
      header={<Button intent="quiet" icon={ArrowLeft} aria-label={`Back to ${backLabel}`} onClick={onBack}>{backName}</Button>}
    >
      <NavSection label="Settings">
        <NavItems items={USER_NAV} activeTab={activeTab} onTabChange={onTabChange} />
      </NavSection>
      {isAdmin && (
        <NavSection label="Administration" collapsible={{ open: expanded, onOpenChange: setExpanded }}>
          <NavItems items={ADMIN_NAV} activeTab={activeTab} onTabChange={onTabChange} />
        </NavSection>
      )}
    </Sidebar>
  );
}
