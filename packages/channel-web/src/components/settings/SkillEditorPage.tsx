/**
 * The skill editor on a page (S6b-3b): Create skill at `/workspace/settings/skills/new` (or `…/skills/agents/<agentId>/new`
 * from an agent's Skills, which attaches the new skill to that agent), Edit skill at `…/skills/<skillId>/edit`, and the
 * workspace's own skills at `…/skills/workspace/new` and `…/skills/workspace/<skillId>/edit` (admins only: `AdminShell`
 * never renders those for anyone else). Inside Settings, on the shared `EditorPage`. It was `SkillsAppStore`'s editor
 * `Dialog`; the form, its live parse, its save gates and its copy are the same `SkillForm`.
 *
 * A landed write leaves, to where the editor was opened from (Settings > Skills or an agent's Skills, which read again
 * as they mount), or for a pasted link to Skills (or that agent's Skills). A save that lands after the person left moves
 * nobody (`useEditorExit().done` ignores a page that has unmounted).
 */
import { useMemo } from 'react';
import { EditorPage, useEditorExit } from '@/components/editor/EditorPage';
import { useAgentStore } from '@/lib/agent-store';
import { attachConnectionSkill } from '@/lib/connections';
import { settingsRoutePath, type SettingsRoute } from '@/lib/settings-route';
import { createUserSkill, getUserSkill, updateUserSkill } from '@/lib/user-skills';
import { workspaceRoutePath } from '@/lib/workspace-route';
import { SkillForm, type SkillEditorApi, type SkillFormProps } from './SkillForm';

export type SkillEditorRoute = Extract<
  SettingsRoute,
  { kind: 'skill-new' | 'skill-edit' | 'workspace-skill-new' | 'workspace-skill-edit' }
>;

/** A person's own skills (`/settings/skills*`). The workspace kinds use `SkillForm`'s default admin API. */
const userSkillsApi: SkillEditorApi = {
  getSkill: getUserSkill,
  upsertSkill: createUserSkill,
  updateSkill: updateUserSkill,
};

const SKILLS = settingsRoutePath({ kind: 'settings', tab: 'skills' });

function titleFor(route: SkillEditorRoute): string {
  switch (route.kind) {
    case 'skill-new':
      return 'Create skill';
    case 'skill-edit':
      return 'Edit skill';
    case 'workspace-skill-new':
      return 'Add a skill to the workspace';
    case 'workspace-skill-edit':
      return `Edit workspace skill: ${route.skillId}`;
  }
}

function Editor({ route }: { route: SkillEditorRoute }) {
  const exit = useEditorExit();
  const user = route.kind === 'skill-new' || route.kind === 'skill-edit';
  const attachTo = route.kind === 'skill-new' ? route.agentId : undefined;
  // Stable per page: the form reads the skill again whenever its api changes.
  const api = useMemo<SkillEditorApi | undefined>(() => {
    if (!user) return undefined;
    if (attachTo === undefined) return userSkillsApi;
    // Created from an agent's Skills: the new skill goes on that agent too, as the dialog there did.
    return {
      ...userSkillsApi,
      upsertSkill: async (md, opts) => {
        const out = await createUserSkill(md, opts);
        await attachConnectionSkill(attachTo, out.skillId);
        return out;
      },
    };
  }, [user, attachTo]);
  // Built as one object so exactOptionalPropertyTypes holds: an absent key, never `key: undefined`.
  const props: SkillFormProps = { onSaved: () => exit.done(), onCancel: exit.cancel };
  if (route.kind === 'skill-edit' || route.kind === 'workspace-skill-edit') props.skillId = route.skillId;
  if (api !== undefined) props.api = api;
  return <SkillForm {...props} />;
}

export function SkillEditorPage({ route }: { route: SkillEditorRoute }) {
  const { agents } = useAgentStore();
  const agentId = route.kind === 'skill-new' ? route.agentId : undefined;
  // Only Create from an agent's Skills knows the agent; every other page says "your agent".
  const agentName = agentId === undefined ? undefined : agents.find((agent) => agent.id === agentId)?.name;
  return (
    <EditorPage
      title={titleFor(route)}
      description={`Write instructions ${agentName ?? 'your agent'} can use again.`}
      fallback={agentId === undefined ? SKILLS : workspaceRoutePath({ kind: 'agent-settings', id: agentId, section: 'skills' })}
    >
      <Editor route={route} />
    </EditorPage>
  );
}
