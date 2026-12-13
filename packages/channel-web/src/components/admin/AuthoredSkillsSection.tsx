/**
 * AuthoredSkillsSection — shows skills an agent has written in its workspace
 * and lets an admin promote one to an installed skill with admin-chosen
 * capability grants.
 *
 * Key constraint (half-trust): if the skill file declares its own
 * capabilities (hasForbiddenCapabilities = true), it cannot be promoted until
 * the agent removes the capabilities block from SKILL.md. The admin always
 * chooses the grants; the file cannot grant itself reach.
 */
import { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import {
  AsyncState,
  Button,
  Card,
  ConfirmAction,
  EmptyState,
  List,
  ListRow,
  Notice,
  Stack,
  StatusBadge,
  Text,
} from '@project-ax/ui';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import { currentPath, pushPath } from '@/lib/app-history';
import { leaveThen } from '@/lib/leave-guard';
import { settingsRoutePath } from '@/lib/settings-route';
import {
  listAuthoredSkills,
  deleteAuthoredSkill,
  type AuthoredSkill,
} from '@/lib/admin';

// ── AuthoredSkillsSection ─────────────────────────────────────────────────────

interface AuthoredSkillsSectionProps {
  agentId: string;
}

export function AuthoredSkillsSection({ agentId }: AuthoredSkillsSectionProps) {
  const [skills, setSkills] = useState<AuthoredSkill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await listAuthoredSkills(agentId);
      setSkills(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [agentId]);

  // Promote is its own Settings page; back returns here (the list reads again as this section mounts).
  const openPromote = (skillId: string) =>
    leaveThen(() =>
      pushPath(settingsRoutePath({ kind: 'skill-promote', agentId, skillId }), { returnTo: currentPath() }),
    );

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Card>
        <Stack gap="lg">
        <Stack gap="xs">
          <span tabIndex={-1} data-return-focus="authored-skills">
            <Text role="body-strong" inline>Authored Skills</Text>
          </span>
          <Text role="meta">Skills this agent wrote in its workspace. Promote one to an installed
            skill, choosing the capabilities to grant.</Text>
        </Stack>
        <Stack gap="md">
          {loading && (
            <AsyncState status="loading" skeleton="rows" loadingLabel="Loading authored skills" />
          )}

          {!loading && error && (
            <Notice tone="danger" action={{ label: 'Try again', onClick: () => void load() }}>{error}</Notice>
          )}

          {!loading && !error && skills.length === 0 && (
            <EmptyState title="No authored skills." />
          )}

          {!loading && !error && skills.length > 0 && (
            <List label="Authored skills">
              {skills.map((skill) => (
                <ListRow
                  key={skill.id}
                  title={skill.id}
                  meta={<>
                    v{skill.version}
                    {skill.hasForbiddenCapabilities && (
                      <>{' '}<StatusBadge tone="danger" dot>
                        declares capabilities — remove from SKILL.md before promoting
                      </StatusBadge></>
                    )}
                  </>}
                  {...(skill.description ? { description: skill.description } : {})}
                  trailing={<>
                    <Button
                      size="sm"
                      disabled={skill.hasForbiddenCapabilities}
                      onClick={() => openPromote(skill.id)}
                    >
                      Promote
                    </Button>
                    <ConfirmAction
                      trigger={{ label: `Delete ${skill.id}`, intent: 'quiet', size: 'sm', icon: Trash2, iconOnly: true }}
                      title="Delete authored draft?"
                      description={`Delete the draft ${skill.id} this agent authored? This removes the draft only — it doesn't touch any skill you've already promoted from it. If the agent authors it again later, it can re-appear here.`}
                      confirmLabel="Delete"
                      // A failed delete leaves the draft listed and says why inside the dialog.
                      errorMessage={(err) => (err instanceof Error ? err.message : String(err))}
                      onConfirm={async () => {
                        await deleteAuthoredSkill(agentId, skill.id);
                        await load();
                        // The draft's row is gone; park focus on the section heading.
                        focusAfterRemoval('[data-return-focus="authored-skills"]');
                      }}
                    />
                  </>}
                />
              ))}
            </List>
          )}
        </Stack>
      </Stack>
    </Card>
  );
}
