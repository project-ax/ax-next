import { createContext, useContext, type Ref, type RefObject } from 'react';
import type { PageBack } from '@project-ax/ui';
import { ADMIN_NAV, type AdminTabId } from './AdminSidebar';

/** Each Settings page's title and the one line under it. The one map: the nav labels live in AdminSidebar. */
export const ADMIN_PAGES: Record<AdminTabId, { title: string; description: string }> = {
  models: {
    title: 'Available models',
    description: 'Choose which models people can use and the default for agents. Removing a model may move agents onto the default.',
  },
  skills: {
    title: 'Skills',
    description: 'Install skills from your workspace, or create your own. Choose an agent to manage its skills.',
  },
  sites: {
    title: 'Sites',
    description: 'Allowed sites control an agent’s network access. Remembered choices control which pages we read without asking. These permissions are separate.',
  },
  connectors: {
    title: 'Connectors',
    description: 'Define the connectors available in your workspace. People add them to their agents from the agent’s settings.',
  },
  agents: {
    title: 'Agents',
    description: 'Manage your agents, their models, identity, and skills. Each agent has its own workspace.',
  },
  routines: {
    title: 'Routines',
    description: 'Schedule work for your agents, configure self-improvement, and manage workspace defaults.',
  },
  storage: {
    title: 'Storage',
    description: 'Your agents’ files and everything you upload share the same storage limit. Admins can manage workspace limits here.',
  },
  providers: {
    title: 'AI model keys',
    description: 'Manage the API keys for your model providers. Keys are encrypted at rest and never returned in plaintext.',
  },
  'model-config': {
    title: 'Helper model',
    description: 'Used for conversation titles and quick tasks. Each agent’s chat model is chosen in Agents. Choose from the models enabled in Models.',
  },
  'auth-providers': {
    title: 'Sign-in methods',
    description: 'Manage the methods people use to sign in. Client secrets are encrypted at rest and never returned in plaintext.',
  },
  teams: {
    title: 'Teams',
    description: 'Teams are view-only for now. You can see the teams you’re in, but cannot create or change them.',
  },
  slack: {
    title: 'Slack',
    description: 'Connect your Slack workspace so people can DM the bot to talk to their own agent.',
  },
  branding: {
    title: 'Branding',
    description: 'Set the name and logo shown across the app, sign-in page, and browser tab. Branding is public so people see it before signing in.',
  },
  usage: {
    title: 'Usage and limits',
    description: 'Review estimated model spending, message counts, and workspace limits. You can pause agents or change a person’s limits.',
  },
};

/**
 * What AdminShell hands each page: the title ref it focuses when Settings opens (TASK-510), and on a phone the way
 * back out (the sidebar, which carries it on desktop, is in a closed drawer there).
 */
export interface AdminFrame {
  titleRef: RefObject<HTMLHeadingElement | null>;
  back: PageBack | undefined;
}

export const AdminFrameContext = createContext<AdminFrame | null>(null);

export interface AdminPageProps {
  title: string;
  description: string;
  scope: 'workspace' | undefined;
  back: PageBack | undefined;
  titleRef: Ref<HTMLHeadingElement> | undefined;
}

/** The tabs only an admin's nav shows; also the ones that carry the workspace scope marker. */
export const ADMIN_ONLY_TABS: ReadonlySet<AdminTabId> = new Set(ADMIN_NAV.map((item) => item.id));

/** Spread onto ListPage/SettingsPage. Outside AdminShell (AgentSettings reuse) it returns no titleRef and no back. */
export function useAdminPage(tab: AdminTabId): AdminPageProps {
  const frame = useContext(AdminFrameContext);
  return {
    ...ADMIN_PAGES[tab],
    scope: ADMIN_ONLY_TABS.has(tab) ? 'workspace' : undefined,
    back: frame?.back,
    titleRef: frame?.titleRef,
  };
}
