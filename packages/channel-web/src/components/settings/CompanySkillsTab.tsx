/**
 * Admin › Skills: the skills the company has, which every agent knows. An admin adds, edits and removes them here, and
 * that is all there is: nothing is installed, attached or switched on. People's own skills are on the Skills page
 * (`components/skills`), and only their owner changes those.
 *
 * Admins only: `AdminShell` shows it to nobody else, and the server gates every `/admin/skills` route either way.
 * Descriptions are other people's text, so they are only ever text here.
 */
import { useEffect, useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { AsyncState, Button, ConfirmAction, EmptyState, IconButton, List, ListPage, ListRow, Menu, MenuItem } from '@project-ax/ui';
import type { SkillSummary } from '@ax/skills';
import { useAdminPage } from '@/components/admin/admin-page';
import { currentPath, pushPath } from '@/lib/app-history';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import { logRequestFailure } from '@/lib/http';
import { humanizeId } from '@/lib/humanize';
import { settingsRoutePath, type SettingsRoute } from '@/lib/settings-route';
import { deleteSkill, listSkills } from '@/lib/skills';

/** Opens an editor page from here, remembering this one so its back link returns. */
const open = (route: SettingsRoute) => pushPath(settingsRoutePath(route), { returnTo: currentPath() });

export function CompanySkillsTab() {
  const page = useAdminPage('skills');
  // The page's primary action: where focus parks after a removal.
  const addRef = useRef<HTMLButtonElement>(null);
  const [skills, setSkills] = useState<SkillSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const [removing, setRemoving] = useState<SkillSummary | null>(null);

  useEffect(() => {
    let cancelled = false;
    listSkills()
      .then((list) => {
        if (!cancelled) setSkills(list);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setFailed(true);
        logRequestFailure(err, 'company-skills');
      });
    return () => {
      cancelled = true;
    };
  }, [tick]);

  const remove = async (id: string) => {
    await deleteSkill(id);
    setSkills((list) => list?.filter((s) => s.id !== id) ?? null);
    // The row that opened this is gone; park focus on the page's primary action.
    focusAfterRemoval(() => addRef.current);
  };

  return (
    <ListPage
      {...page}
      primaryAction={
        <Button intent="primary" ref={addRef} onClick={() => open({ kind: 'workspace-skill-new' })}>
          Add skill
        </Button>
      }
    >
      {skills === null && (
        <AsyncState
          status={failed ? 'error' : 'loading'}
          skeleton="rows"
          loadingLabel="Loading skills"
          error={{
            message: 'We couldn’t load the company’s skills just now. Nothing was lost.',
            onRetry: () => {
              setFailed(false);
              setTick((n) => n + 1);
            },
          }}
        />
      )}
      {skills?.length === 0 && <EmptyState title="No skills yet" description="Add one, and every agent will know it." />}
      {skills !== null && skills.length > 0 && (
        <List label="The company’s skills">
          {skills.map((skill) => (
            <ListRow
              key={skill.id}
              title={humanizeId(skill.id)}
              description={skill.description}
              trailing={
                <Menu trigger={<IconButton icon={MoreHorizontal} label={`Actions for ${humanizeId(skill.id)}`} intent="quiet" />}>
                  <MenuItem onSelect={() => open({ kind: 'workspace-skill-edit', skillId: skill.id })}>Edit</MenuItem>
                  <MenuItem tone="danger" onSelect={() => setRemoving(skill)}>Remove</MenuItem>
                </Menu>
              }
            />
          ))}
        </List>
      )}
      {/* Mounted per opening, so each one starts from a fresh dialog. */}
      {removing !== null && (
        <ConfirmAction
          open
          onOpenChange={(next) => { if (!next) setRemoving(null); }}
          title={`Remove ${humanizeId(removing.id)}?`}
          description="Everyone’s agents will forget it. If a colleague shared it, theirs keep it."
          confirmLabel="Remove"
          errorMessage={(err) => {
            logRequestFailure(err, 'company-skill-remove');
            return 'We couldn’t remove this skill just now. Try again.';
          }}
          onConfirm={() => remove(removing.id)}
        />
      )}
    </ListPage>
  );
}
