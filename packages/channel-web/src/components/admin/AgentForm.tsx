/**
 * AgentForm — the agents list, in the user "Settings" surface. Agents are
 * owner-scoped, so EVERY user manages their OWN agents here (the `/admin/agents`
 * routes are requireUser + owner-scoped, not admin-gated).
 *
 * Shape mirrors the real `/admin/agents` wire (camelCase + visibility).
 * The legacy snake_case mock fields (desc/color/tag/owner_type) have no
 * counterpart on the server — we drop them rather than send-and-pray.
 *
 * Every agent the actor can see, with Edit and Delete in each row's menu and
 * "New agent" at the top. New agent and Edit open the editor on its own page
 * (`AgentEditorPage`, S6b-3b: `…/settings/agents/new` and
 * `…/settings/agents/<id>/edit`), which leaves back here after a save; the list
 * reads again as it mounts.
 */
import { useEffect, useRef, useState } from 'react';
import {
  listAdminAgents,
  deleteAgent,
  type AdminAgent,
  type AgentModelOption,
  type Team,
} from '../../lib/admin';
import { MoreHorizontal } from 'lucide-react';
import {
  Button as AxButton,
  ConfirmAction,
  EmptyState,
  IconButton,
  List,
  ListPage,
  ListRow,
  Menu,
  MenuItem,
  Notice,
} from '@project-ax/ui';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import { currentPath, pushPath } from '@/lib/app-history';
import { leaveThen } from '@/lib/leave-guard';
import { settingsRoutePath, type SettingsRoute } from '@/lib/settings-route';
import { useAdminPage } from './admin-page';

/**
 * The model a freshly-opened picker is EFFECTIVELY showing: the user's explicit
 * choice when they have one, else the first available option.
 *
 * This exists as a derivation rather than as state back-filled by an effect,
 * and that distinction is the whole of bug #401. A `<select>` whose `value`
 * matches no `<option>` displays its FIRST option, so binding
 * `value={form.model}` while `form.model` was still `''` made the picker show a
 * model the form had not actually selected. An effect filled `form.model` one
 * commit later — and anyone who submitted inside that window got "no model is
 * available to assign" while the dropdown plainly showed one. Measured at 3
 * failures in 30 runs of the admin-agents suite; 0 in 40 after this change.
 *
 * Deriving closes the window structurally instead of narrowing it: the value
 * the picker renders and the value `submit` sends are the same call in the same
 * render, so they cannot disagree at any instant. Exported so that rule can be
 * pinned directly, without racing an effect to observe it.
 */
export function effectiveModelId(
  formModel: string,
  options: ReadonlyArray<{ id: string }>,
  defaultModel: string | null = null,
): string {
  if (formModel !== '') return formModel;
  if (defaultModel !== null && options.some((o) => o.id === defaultModel)) return defaultModel;
  return options[0]?.id ?? '';
}


/**
 * (TASK-341 / audit D1) What one agent's card says under its name.
 *
 * It used to be `${a.visibility} · ${a.ownerId} · ${a.model}` — a lowercase
 * enum, a raw database id and a provider model ref, on the card an admin scans
 * to find the agent they want. The owner id is the worst of the three:
 * `usr_abc123` identifies the row to the machine and to nobody else.
 *
 * What a person actually needs is who can see it, whose it is when that is a
 * team, and which model it runs.
 *
 * The model label comes from the loaded option list — the same labels the
 * picker shows, so the card and the form can never disagree. While that list is
 * still in flight we say NOTHING rather than fall back to the raw ref: a
 * caption is a summary, the edit form carries the exact value, and printing
 * `anthropic/claude-sonnet-4-6` here is the thing this finding is about.
 */
export function agentCaption(
  a: Pick<AdminAgent, 'visibility' | 'ownerId' | 'model'>,
  teams: Team[] | null,
  models: AgentModelOption[] | null,
): string {
  const parts: string[] = [a.visibility === 'team' ? 'Team' : 'Personal'];
  if (a.visibility === 'team') {
    // A team id says nothing; the team's NAME is the entire point of the row.
    const name = teams?.find((t) => t.id === a.ownerId)?.displayName;
    if (name !== undefined && name.length > 0) parts.push(name);
  }
  const label = models?.find((m) => m.id === a.model)?.label;
  if (label !== undefined && label.length > 0) parts.push(label);
  return parts.join(' · ');
}

export function AgentForm() {
  const page = useAdminPage('agents');
  // The list's primary action: where focus parks after a delete.
  const newRef = useRef<HTMLButtonElement>(null);
  const [pendingDelete, setPendingDelete] = useState<AdminAgent | null>(null);
  const [agents, setAgents] = useState<AdminAgent[]>([]);

  const [listError, setListError] = useState<string | null>(null);
  const refresh = async () => {
    setListError(null);
    try {
      const list = await listAdminAgents();
      setAgents(list);
    } catch (err) {
      setListError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  // The editor is a page of its own, opened from here: its back link returns to this list.
  const openEditor = (to: Extract<SettingsRoute, { kind: 'agent-new' | 'agent-edit' }>) =>
    leaveThen(() => pushPath(settingsRoutePath(to), { returnTo: currentPath() }));

  return (
    <ListPage
      {...page}
      primaryAction={
        <AxButton intent="primary" ref={newRef} onClick={() => openEditor({ kind: 'agent-new' })}>
          New agent
        </AxButton>
      }
    >
      {listError && (
        <Notice tone="danger" action={{ label: 'Try again', onClick: () => void refresh() }}>
          {listError}
        </Notice>
      )}

      {agents.length === 0 ? (
        listError ? null : <EmptyState title="No agents yet." description="Make one." />
      ) : (
        <List label="Agents">
          {agents.map((a) => (
            <ListRow
              key={a.id}
              title={a.displayName}
              // Teams and models are the editor's reads; the list stays one round-trip, so the caption says who
              // can see the agent and leaves the rest to the editor.
              meta={agentCaption(a, null, null)}
              trailing={
                <Menu trigger={<IconButton icon={MoreHorizontal} label={`Actions for ${a.displayName}`} intent="quiet" />}>
                  <MenuItem onSelect={() => openEditor({ kind: 'agent-edit', agentId: a.id })}>Edit</MenuItem>
                  <MenuItem tone="danger" onSelect={() => setPendingDelete(a)}>Delete</MenuItem>
                </Menu>
              }
            />
          ))}
        </List>
      )}
      {/* TASK-718: say what goes with the agent. Every item named here
          is really deleted (conversations and their attachments, the
          agent's saved files, its routines) -- do not add a claim
          without the code behind it, and do not promise anything is
          kept. Data loss, so plain and direct: no jokes. Mounted per opening, so each
          open starts from a fresh dialog. */}
      {pendingDelete !== null && (
        <ConfirmAction
          open
          onOpenChange={(open) => { if (!open) setPendingDelete(null); }}
          title="Delete agent?"
          description={`Delete ${pendingDelete.displayName}? We will delete its conversations, the files in them, the files it saved and its routines along with it. This cannot be undone.`}
          confirmLabel="Delete agent"
          errorMessage={(err) => (err instanceof Error ? err.message : String(err))}
          onConfirm={async () => {
            await deleteAgent(pendingDelete.id);
            await refresh();
            // The row that opened this is gone; park focus on the list's primary action.
            focusAfterRemoval(() => newRef.current);
          }}
        />
      )}
    </ListPage>
  );
}
