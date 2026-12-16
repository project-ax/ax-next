import { useState } from 'react';
import { EllipsisVertical, Plus, Settings, Trash2 } from 'lucide-react';
import {
  Button,
  ConfirmAction,
  CustomSection,
  IconButton,
  Inline,
  Menu,
  MenuGroup,
  MenuItem,
  Stack,
  StatusMark,
} from '@project-ax/ui';
import { SidebarMenu } from '@/composites/SidebarMenu';
import { deleteAgent } from '@/lib/admin';
import { canDeleteAgent, canManageAgent } from '@/lib/agent-sharing';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import { personLabel, SHARING_COPY } from '@/lib/sharing-copy';
import { NEW_AGENT_OPENER_ATTR } from '@/lib/new-agent-return-focus';
import type { WorkspaceAgent } from '@/lib/workspace-api';
import { STATE_TONE, stateWord } from './bits';

interface Props {
  agents: WorkspaceAgent[];
  /** The agent the sidebar is about. `null` only when there are no agents. */
  selected: WorkspaceAgent | null;
  onSelect: (id: string) => void;
  onCreateAgent?: (() => void) | undefined;
  onOpenSettings?: ((id: string) => void) | undefined;
  /** Called after the server confirmed the delete. */
  onDeleted?: ((id: string) => void) | undefined;
  collapsed?: boolean;
  onNavigate?: (() => void) | undefined;
}

/**
 * Which agent the sidebar — and its chat list — is about, plus that agent's
 * own menu.
 *
 * THE ⋮ SITS BESIDE THE SWITCHER, NOT INSIDE ITS ROWS. A button nested in a
 * `menuitem` is a control inside a control: screen readers announce one or the
 * other, and arrow keys skip it. So the agent menu acts on the SELECTED agent,
 * and acting on another one is "switch to it first" — one extra click, and a
 * menu every keyboard can reach.
 */
export function AgentSwitcher({
  agents,
  selected,
  onSelect,
  onCreateAgent,
  onOpenSettings,
  onDeleted,
  collapsed = false,
  onNavigate,
}: Props) {
  const [pendingDelete, setPendingDelete] = useState<WorkspaceAgent | null>(null);

  const go = (act: () => void) => () => {
    act();
    onNavigate?.();
  };

  if (selected === null) {
    // No agents yet: a menu with nothing to pick is a worse version of the
    // one action that is actually available.
    if (!onCreateAgent) return null;
    return collapsed ? (
      <IconButton
        icon={Plus}
        label="New agent"
        intent="quiet"
        tooltipSide="right"
        onClick={go(onCreateAgent)}
        {...{ [NEW_AGENT_OPENER_ATTR]: '' }}
      />
    ) : (
      <Button intent="secondary" icon={Plus} onClick={go(onCreateAgent)} {...{ [NEW_AGENT_OPENER_ATTR]: '' }}>
        Create your first agent
      </Button>
    );
  }

  /*
    Another agent waiting on you is the one thing the old always-open roster
    showed at a glance that a closed menu would hide. One dot on the trigger
    keeps it; Today's badge is still the count.
  */
  const othersWaiting = agents.some(
    (a) => a.id !== selected.id && a.state === 'waiting',
  );
  // Someone an agent is only shared with just chats; a co-owner can't delete.
  const canSettings = onOpenSettings !== undefined && canManageAgent(selected);
  const canDelete = onDeleted !== undefined && canDeleteAgent(selected);
  const switcherLabel = `${selected.name}, ${stateWord(selected.state).toLowerCase()}${othersWaiting ? `, another agent is ${stateWord('waiting').toLowerCase()}` : ''}. Switch agent`;

  return (
    <>
      <Stack gap="none" align={collapsed ? 'center' : 'stretch'}>
        <Inline gap="xs">
          <CustomSection reason="The package Menu has no avatar-led trigger that wraps: this one shows the selected agent (avatar, name, waiting mark), with a person-written name that must wrap in the sidebar, or the avatar alone in the 56px rail, and carries a return-focus data attribute.">
            <SidebarMenu
              name={selected.name}
              label={switcherLabel}
              mark={othersWaiting ? <StatusMark tone="warning" /> : undefined}
              {...(collapsed ? { tooltip: { label: 'Switch agent', repeatsName: true } } : {})}
              openerAttr={NEW_AGENT_OPENER_ATTR}
              collapsed={collapsed}
            >
              <MenuGroup>
                {agents.map((a) => (
                  <MenuItem
                    key={a.id}
                    leading={<StatusMark tone={STATE_TONE[a.state]} label={stateWord(a.state)} />}
                    // Who shared it, so two agents with one name aren't a guess.
                    // `null` reads as "Shared with you".
                    {...(a.sharedBy === undefined
                      ? {}
                      : { description: SHARING_COPY.sharedBy(a.sharedBy === null ? null : personLabel(a.sharedBy)) })}
                    current={a.id === selected.id}
                    onSelect={go(() => onSelect(a.id))}
                  >
                    {a.name}
                  </MenuItem>
                ))}
              </MenuGroup>
              {onCreateAgent && (
                <MenuGroup>
                  <MenuItem icon={Plus} onSelect={go(onCreateAgent)}>
                    New agent
                  </MenuItem>
                </MenuGroup>
              )}
            </SidebarMenu>
          </CustomSection>
          {!collapsed && (canSettings || canDelete) && (
            <Menu
              trigger={
                <IconButton
                  icon={EllipsisVertical}
                  label={`Options for ${selected.name}`}
                  intent="quiet"
                  size="sm"
                  tooltipSide="bottom"
                />
              }
            >
              {canSettings && (
                <MenuGroup>
                  <MenuItem icon={Settings} onSelect={go(() => onOpenSettings(selected.id))}>
                    Agent settings
                  </MenuItem>
                </MenuGroup>
              )}
              {canDelete && (
                <MenuGroup>
                  <MenuItem icon={Trash2} tone="danger" onSelect={() => setPendingDelete(selected)}>
                    Delete agent…
                  </MenuItem>
                </MenuGroup>
              )}
            </Menu>
          )}
        </Inline>
      </Stack>
      {/* Same claim as the admin list's dialog (TASK-718): every item
          named here really is deleted. Data loss — plain, no jokes. */}
      <ConfirmAction
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        title="Delete agent?"
        description={`Delete ${pendingDelete?.name ?? ''}? We will delete its conversations, the files in them, the files it saved and its routines along with it. This cannot be undone.`}
        confirmLabel="Delete agent"
        errorMessage={() => 'We couldn’t delete this agent just now, so nothing was removed. Please try again.'}
        onConfirm={async () => {
          if (pendingDelete === null) return;
          const target = pendingDelete;
          await deleteAgent(target.id);
          onDeleted?.(target.id);
          onNavigate?.();
          // The options menu belonged to the deleted agent; park focus on the agent switcher.
          focusAfterRemoval(`[${NEW_AGENT_OPENER_ATTR}]`);
        }}
      />
    </>
  );
}
