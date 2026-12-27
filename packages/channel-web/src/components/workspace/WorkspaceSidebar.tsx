import { useEffect, useState } from 'react';
import { Inbox, ListChecks, Plus, Search, Sparkles } from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { UserMenu } from '@/components/UserMenu';
import { Divider, NavItem, NavSection, Sidebar } from '@project-ax/ui';
import { useIsCompact } from '@/lib/use-compact';
import { useRailPreference } from '@/lib/use-rail-preference';
import type { WorkspaceAgent } from '@/lib/workspace-api';
import type { SidebarChatList } from '@/lib/sidebar-chats';
import { AgentSwitcher } from './AgentSwitcher';
import { stateWord } from './bits';
import { SidebarChats } from './SidebarChats';

interface Props {
  agents: WorkspaceAgent[];
  route: 'today' | 'tasks' | 'skills' | 'agent';
  /**
   * The agent the switcher shows and whose chats are listed: the open one on
   * an agent route, otherwise the last one opened. `null` only with no agents.
   */
  selectedAgentId: string | null;
  pendingCount: number;
  onToday: () => void;
  onTasks: () => void;
  onSkills: () => void;
  onAgent: (id: string) => void;
  onOpenAdminSettings?: (() => void) | undefined;
  onCreateAgent?: (() => void) | undefined;
  onOpenAgentSettings?: ((id: string) => void) | undefined;
  onAgentDeleted?: ((id: string) => void) | undefined;
  chats: SidebarChatList | null;
  chatsError: boolean;
  onOpenChat: (conversationId: string | null) => void;
  onNewChat: () => void;
  onChatsChanged: () => void;
  /** Called after a destination is picked: the shell closes its drawer with it. */
  onNavigate?: (() => void) | undefined;
}

interface NavProps extends Props {
  collapsed?: boolean;
  /** Asks for the rail state named: `true` collapses it, `false` expands it. */
  onCollapse?: ((collapsed: boolean) => void) | undefined;
}

export function WorkspaceSidebarNav({
  agents,
  route,
  selectedAgentId,
  pendingCount,
  onToday,
  onTasks,
  onSkills,
  onAgent,
  onOpenAdminSettings,
  onCreateAgent,
  onOpenAgentSettings,
  onAgentDeleted,
  chats,
  chatsError,
  onOpenChat,
  onNewChat,
  onChatsChanged,
  onNavigate,
  collapsed = false,
  onCollapse,
}: NavProps) {
  const selected =
    agents.find((a) => a.id === selectedAgentId) ?? agents[0] ?? null;
  /*
    The collapsed rail's Search widens the sidebar and opens the box in one
    press. `SidebarChats` only mounts once expanded, so it reads this as its
    starting state; cleared after, so a later expand does not reopen it.
  */
  const [searchOnExpand, setSearchOnExpand] = useState(false);
  useEffect(() => {
    if (!collapsed && searchOnExpand) setSearchOnExpand(false);
  }, [collapsed, searchOnExpand]);
  const go = (act: () => void) => () => {
    act();
    onNavigate?.();
  };
  /*
    Today, Tasks and Skills span every agent, so they sit ABOVE the switcher on
    purpose: anything below it reads as belonging to the one picked. Today
    says how many wait on you; its name starts with what the row shows
    ("Today 2"), the same in the rail and the column.
  */
  const allAgents = (
    <NavSection label="All agents" hideLabel>
      <NavItem
        label="Today"
        icon={Inbox}
        current={route === 'today'}
        attention={
          pendingCount > 0
            ? { count: pendingCount, label: stateWord('waiting').toLowerCase() }
            : undefined
        }
        onSelect={go(onToday)}
      />
      <NavItem label="Tasks" icon={ListChecks} current={route === 'tasks'} onSelect={go(onTasks)} />
      <NavItem label="Skills" icon={Sparkles} current={route === 'skills'} onSelect={go(onSkills)} />
    </NavSection>
  );
  return (
    <Sidebar
      label="Workspace"
      header={<BrandMark size="md" />}
      footer={<UserMenu onOpenAdminSettings={onOpenAdminSettings} collapsed={collapsed} />}
      collapsed={collapsed}
      onCollapsedChange={onCollapse}
    >
      {collapsed ? (
        <>
          {allAgents}
          <AgentSwitcher
            agents={agents}
            selected={selected}
            onSelect={onAgent}
            onCreateAgent={onCreateAgent}
            collapsed
            onNavigate={onNavigate}
          />
          {selected !== null && (
            <NavSection label="Chat actions" hideLabel>
              <NavItem label="New chat" icon={Plus} onSelect={go(onNewChat)} />
              <NavItem
                label="Search chats"
                icon={Search}
                onSelect={go(() => {
                  setSearchOnExpand(true);
                  onCollapse?.(false);
                })}
              />
            </NavSection>
          )}
        </>
      ) : (
        <>
          {allAgents}
          <Divider />
          <AgentSwitcher
            agents={agents}
            selected={selected}
            onSelect={onAgent}
            onCreateAgent={onCreateAgent}
            onOpenSettings={onOpenAgentSettings}
            onDeleted={onAgentDeleted}
            onNavigate={onNavigate}
          />
          {selected !== null && (
            <SidebarChats
              agentId={selected.id}
              chats={chats}
              error={chatsError}
              showSelection={route === 'agent'}
              startSearching={searchOnExpand}
              onOpen={onOpenChat}
              onNew={onNewChat}
              onChanged={onChatsChanged}
              onNavigate={onNavigate}
            />
          )}
        </>
      )}
    </Sidebar>
  );
}

/*
  The stored rail state applies only above `md`. Below it the sidebar lives in
  `AppShell`'s drawer, which always shows the full nav — so the rail content is
  never drawn there, and there is no collapse toggle to offer. The preference
  itself is left alone, so widening the window brings the rail back as it was.
*/
export function WorkspaceSidebar(props: Props) {
  const compact = useIsCompact();
  const [stored, setStored] = useRailPreference('sidebar');
  return (
    <WorkspaceSidebarNav
      {...props}
      collapsed={!compact && stored}
      onCollapse={compact ? undefined : setStored}
    />
  );
}
