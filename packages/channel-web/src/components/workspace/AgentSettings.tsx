/**
 * An agent's settings page (TASK-888) — the things you TELL one agent, on a
 * page of their own rather than squeezed into the 296px rail.
 *
 * A full page, not a dialog, on purpose (decided 2026-10-08): connector
 * sign-in round-trips leave the app and need a real URL to come back to. So
 * every section has its own address (`/workspace/agents/:id/settings/:section`,
 * see `lib/workspace-route.ts`) and survives a reload.
 *
 * It is drawn BY the mounted `AgentView`, in place of the conversation and the
 * rail — never as a sibling route that would unmount it. That is what lets
 * "Back to {agent}" land on the very conversation that was open, with a reply
 * still streaming into it if one was.
 *
 * One `SettingsPage` tree in every mode, so an unsaved edit survives a resize:
 *
 *   - from `lg`: the section menu (`NavSection`) beside one section;
 *   - below `lg` (`stacked`): the list of sections first, a tap drills in, and
 *     "Settings" comes back out. Every target is 44px tall.
 *
 * The h1 is "{agent} settings" in both; the open section is its `Section` h2.
 *
 * Stacked, the drill swaps the clicked control out of the document, so focus
 * would fall to `<body>`. The person's own drill-in moves it to the section's
 * h2, and drilling out to the row of the section just left (the h1 if that row
 * is somehow missing). Opening the page, or a deep link, moves nothing.
 *
 * Routines use the existing services, scoped to this agent. Model selection
 * remains a workspace-default empty state. Skills aren't here: every agent has
 * all of them, so they have a page of their own (`/workspace/skills`).
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  AppWindow,
  Brain,
  Clock,
  Cpu,
  MessageSquare,
  Plug,
  ScrollText,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { Card, EmptyState, List, ListRow, NavItem, NavSection, Section, SettingsPage } from '@project-ax/ui';
import { useUser } from '@/lib/user-context';
import { RoutinesTab } from '@/components/routines/RoutinesTab';
import { useAgentRail } from '@/lib/workspace-rail';
import { SHARING_COPY } from '@/lib/sharing-copy';
import type { AgentDetail } from '@/lib/workspace-api';
import {
  AGENT_SETTINGS_SECTIONS,
  type AgentSettingsSection,
} from '@/lib/workspace-route';
import { useGrantRevoke } from './AgentRail';
import { AgentAdvancedLimits } from './AgentAdvancedLimits';
import { AgentApps } from './AgentApps';
import { AgentSharing } from './AgentSharing';
import { AgentSlack } from './AgentSlack';
import { ConnectorsTab } from './ConnectorsTab';

interface SectionCopy {
  label: string;
  Icon: LucideIcon;
  /** The line under the section's heading. `null` when its content says it. */
  description: (name: string) => string | null;
  /** The one-line summary on the phone's section list. */
  summary: (name: string) => string;
}

/** One map, so the nav, the heading and the phone list cannot drift apart. */
export const SETTINGS_SECTIONS: Record<AgentSettingsSection, SectionCopy> = {
  instructions: {
    label: 'Instructions',
    Icon: ScrollText,
    description: (name) => `Kept word for word. ${name} reads them before every run.`,
    summary: (name) => `Rules ${name} follows every time`,
  },
  sharing: {
    label: SHARING_COPY.nav.label,
    Icon: Users,
    // The section opens with "Who can use <agent>?", which says it.
    description: () => null,
    summary: SHARING_COPY.nav.summary,
  },
  model: {
    label: 'Model',
    Icon: Cpu,
    description: (name) => `The AI model ${name} thinks with.`,
    summary: () => 'Workspace default',
  },
  connectors: {
    label: 'Connectors',
    Icon: Plug,
    // Connectors supplies visible guidance alongside its Add action.
    description: () => null,
    summary: (name) => `Tools ${name} can work in`,
  },
  slack: {
    label: 'Slack',
    Icon: MessageSquare,
    // Personal agents have no channels, so this can't promise any.
    description: (name) => `How ${name} works in Slack.`,
    summary: (name) => `How ${name} works in Slack`,
  },
  apps: {
    label: 'Apps',
    Icon: AppWindow,
    description: (name) => `Apps built on your apps platform that use ${name} and its connectors.`,
    summary: (name) => `Apps that use ${name}`,
  },
  memory: {
    label: 'Memory',
    Icon: Brain,
    description: () => null,
    summary: (name) => `What ${name} remembers`,
  },
  routines: {
    label: 'Housekeeping',
    Icon: Clock,
    description: () => null,
    summary: () => 'Built-in maintenance',
  },
};

export interface AgentSettingsProps {
  agent: AgentDetail['agent'];
  section: AgentSettingsSection;
  onSection: (section: AgentSettingsSection) => void;
  /** Back to this agent's chat — the conversation that was open stays open. */
  onBack: () => void;
  /** Below `lg`: the section list first, then one section at a time. From `lg`, the menu sits beside the section. */
  stacked: boolean;
  /** Generic Settings entry opens the stacked index; direct section links drill in. */
  startOnList?: boolean;
  /** A turn is streaming or settling — the connectors read re-reads on its edges. */
  busy: boolean;
  /** The rules editor, built by `AgentView`, which owns the save path. */
  instructions: ReactNode;
  /** The Memory page, or `null` when this deployment keeps none. */
  memory: ReactNode;
  /** A page that a section leads to, instead of this one. This one stays, so that the way back is to the same place. */
  inPlace?: ReactNode;
  /** Whether the list of sections is on screen, and no section. Null once neither is. */
  onList?: (isOnScreen: boolean | null) => void;
}

export function AgentSettings(props: AgentSettingsProps) {
  const { agent, section, onSection, onBack, stacked, onList } = props;
  // A URL names a section on reload/auth return. Only a generic Settings
  // entry asks for the stacked index first; its local back button returns there.
  const [drilled, setDrilled] = useState(!props.startOnList);
  // With the menu beside it, a section is always open. Count that as drilled,
  // so a resize below `lg` keeps the section (and an unsaved edit in it)
  // instead of swapping it for the list.
  if (!stacked && !drilled) setDrilled(true);
  const copy = SETTINGS_SECTIONS[section];
  const subtitle = `These only change ${agent.name}. Connectors your whole team shares live in Admin.`;
  const showList = stacked && !drilled;
  useLayoutEffect(() => {
    onList?.(showList);
    return () => onList?.(null);
  }, [onList, showList]);

  // Set only by the person's drill-in or drill-out, never on mount, so a deep link or a fresh open keeps focus where
  // it is. The effect runs after the commit that mounted the target, on a page that is on screen.
  const pendingFocus = useRef<'section' | 'list' | null>(null);
  const sectionTitleRef = useRef<HTMLHeadingElement>(null);
  const leftRowRef = useRef<HTMLElement>(null);
  const pageTitleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const target = pendingFocus.current;
    if (target === null) return;
    pendingFocus.current = null;
    if (target === 'section') sectionTitleRef.current?.focus();
    else (leftRowRef.current ?? pageTitleRef.current)?.focus();
  });

  if (props.inPlace) return <>{props.inPlace}</>;
  // One tree in every mode: only `nav`, `back` and the body's one child change.
  return (
    <SettingsPage
      title={`${agent.name} settings`}
      description={subtitle}
      titleRef={pageTitleRef}
      back={
        stacked && drilled
          ? {
              label: 'Settings',
              onBack: () => {
                pendingFocus.current = 'list';
                setDrilled(false);
              },
            }
          : { label: agent.name, onBack }
      }
      nav={
        stacked ? undefined : (
          <NavSection label="Settings sections" hideLabel>
            {AGENT_SETTINGS_SECTIONS.map((id) => {
              const { label, Icon } = SETTINGS_SECTIONS[id];
              return (
                <NavItem
                  key={id}
                  icon={Icon}
                  label={label}
                  current={id === section}
                  onSelect={() => onSection(id)}
                />
              );
            })}
          </NavSection>
        )
      }
    >
      {showList ? (
        <Card flush>
          <List label="Settings sections">
            {AGENT_SETTINGS_SECTIONS.map((id) => {
              const { label, Icon, summary } = SETTINGS_SECTIONS[id];
              return (
                <ListRow
                  key={id}
                  title={label}
                  description={summary(agent.name)}
                  leading={<Icon aria-hidden="true" width={18} height={18} />}
                  {...(id === section ? { titleRef: leftRowRef } : {})}
                  onOpen={() => {
                    pendingFocus.current = 'section';
                    onSection(id);
                    setDrilled(true);
                  }}
                />
              );
            })}
          </List>
        </Card>
      ) : (
        <Section title={copy.label} description={copy.description(agent.name) ?? undefined} titleRef={sectionTitleRef}>
          <SectionBody {...props} />
        </Section>
      )}
    </SettingsPage>
  );
}

function SectionBody({ agent, section, busy, instructions, memory, onSection }: AgentSettingsProps) {
  const isAdmin = useUser()?.role === 'admin';
  switch (section) {
    case 'instructions':
      return <>{instructions}</>;
    case 'sharing':
      return <AgentSharing key={agent.id} agent={agent} onSection={onSection} />;
    case 'connectors':
      return <ConnectorsSection agent={agent} busy={busy} />;
    case 'slack':
      return <AgentSlack key={agent.id} agentId={agent.id} agentName={agent.name} />;
    case 'apps':
      return <AgentApps key={agent.id} agentId={agent.id} agentName={agent.name} />;
    case 'memory':
      return memory !== null && memory !== undefined ? (
        <>{memory}</>
      ) : (
        <EmptyState
          icon={Brain}
          title="No memories to show"
          description={`Memory isn't switched on for this workspace yet, so ${agent.name} isn't keeping notes. Ask your workspace administrator about turning it on.`}
        />
      );
    case 'model':
      return (
        <EmptyState
          icon={Cpu}
          title="Using the workspace default"
          description={`Picking a model just for ${agent.name} isn't here yet. Until it is, ${agent.name} uses whatever model your admin set for the whole workspace.`}
        />
      );
    case 'routines':
      return (
        <>
          <RoutinesTab
            key={agent.id}
            isAdmin={isAdmin}
            agentId={agent.id}
            agentName={agent.name}
          />
          <AgentAdvancedLimits key={`limits-${agent.id}`} agentId={agent.id} agentName={agent.name} />
        </>
      );
  }
}

/** Mount the connector manager only while its settings section is open. */
function ConnectorsSection({ agent, busy }: { agent: AgentDetail['agent']; busy: boolean }) {
  const { rail, loading, error, revoke, refresh } = useAgentRail(agent.id, agent.state, busy);
  const { revoking, notice, onRevoke } = useGrantRevoke(revoke);
  return (
    <ConnectorsTab
      agentId={agent.id}
      name={agent.name}
      rail={rail}
      loading={loading}
      error={error}
      revoking={revoking}
      notice={notice}
      onRevoke={onRevoke}
      onConnectorsChanged={refresh}
    />
  );
}
