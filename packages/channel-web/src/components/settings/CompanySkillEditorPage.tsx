/**
 * The editor for a skill the company has: add one at `/workspace/settings/skills/workspace/new`, edit one at
 * `…/skills/workspace/<skillId>/edit`, inside Settings on the shared `EditorPage`. Admins only: `AdminShell` never
 * renders it for anyone else, who gets the Skills page instead.
 *
 * A landed write leaves to where the editor was opened from (Admin › Skills, which reads again as it mounts), or there
 * for a pasted link. A save that lands after the person left moves nobody (`useEditorExit().done` ignores a page that
 * has unmounted).
 */
import { EditorPage, useEditorExit } from '@/components/editor/EditorPage';
import { settingsRoutePath, type SettingsRoute } from '@/lib/settings-route';
import { SkillForm, type SkillFormProps } from './SkillForm';

export type CompanySkillEditorRoute = Extract<SettingsRoute, { kind: 'workspace-skill-new' | 'workspace-skill-edit' }>;

const SKILLS = settingsRoutePath({ kind: 'settings', tab: 'skills' });

function Editor({ route }: { route: CompanySkillEditorRoute }) {
  const exit = useEditorExit();
  // Built as one object so exactOptionalPropertyTypes holds: an absent key, never `skillId: undefined`.
  const props: SkillFormProps = { onSaved: () => exit.done(), onCancel: exit.cancel };
  if (route.kind === 'workspace-skill-edit') props.skillId = route.skillId;
  return <SkillForm {...props} />;
}

export function CompanySkillEditorPage({ route }: { route: CompanySkillEditorRoute }) {
  return (
    <EditorPage
      {...(route.kind === 'workspace-skill-new'
        ? { title: 'Add a skill', description: 'Every agent will know it.' }
        : { title: `Edit skill: ${route.skillId}` })}
      fallback={SKILLS}
    >
      <Editor route={route} />
    </EditorPage>
  );
}
