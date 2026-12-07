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
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AsyncState,
  Button as AxButton,
  Card,
  ConfirmAction,
  EmptyState,
  Fieldset,
  Inline,
  List,
  ListRow,
  Notice,
  Select,
  Stack,
  StatusBadge,
  Text,
  TextField,
} from '@project-ax/ui';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import {
  listAuthoredSkills,
  promoteAuthoredSkill,
  deleteAuthoredSkill,
  type AuthoredSkill,
  type PromoteGrants,
} from '@/lib/admin';

// ── PromoteDialog ────────────────────────────────────────────────────────────

interface PromoteDialogProps {
  agentId: string;
  skill: AuthoredSkill;
  onClose: () => void;
  onPromoted: () => void;
}

function PromoteDialog({ agentId, skill, onClose, onPromoted }: PromoteDialogProps) {
  const [targetScope, setTargetScope] = useState<'global' | 'user'>('global');
  const [allowedHosts, setAllowedHosts] = useState<string[]>([]);
  const [credentials, setCredentials] = useState<Array<{ slot: string; kind: 'api-key' }>>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function addHost() {
    setAllowedHosts((h) => [...h, '']);
  }

  function updateHost(idx: number, value: string) {
    setAllowedHosts((h) => h.map((v, i) => (i === idx ? value : v)));
  }

  function removeHost(idx: number) {
    setAllowedHosts((h) => h.filter((_, i) => i !== idx));
  }

  function addCredential() {
    setCredentials((c) => [...c, { slot: '', kind: 'api-key' }]);
  }

  function updateCredentialSlot(idx: number, slot: string) {
    setCredentials((c) => c.map((v, i) => (i === idx ? { ...v, slot } : v)));
  }

  function removeCredential(idx: number) {
    setCredentials((c) => c.filter((_, i) => i !== idx));
  }

  async function handleSubmit() {
    setSubmitting(true);
    setError(null);
    const grants: PromoteGrants = {
      allowedHosts: allowedHosts.filter((h) => h.trim() !== ''),
      // Filter out credential rows whose slot is empty/whitespace — these are
      // blank entries the admin clicked "Add credential" for but never filled in.
      // Sending them to the server causes 400s (slot fails SLOT_RE validation).
      credentials: credentials.filter((c) => c.slot.trim() !== '').map((c) => ({ ...c, slot: c.slot.trim() })),
      mcpServers: [],
    };
    try {
      await promoteAuthoredSkill(agentId, {
        skillId: skill.id,
        targetScope,
        grants,
      });
      onPromoted();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Promote skill</DialogTitle>
          <DialogDescription>
            Install <span className="font-mono text-xs">{skill.id}</span> (v{skill.version})
            as a managed skill. Choose the scope and the capabilities the skill will be
            granted — the skill file itself cannot self-grant reach.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4 py-2">
          {/* Target scope */}
          <Select
            id="promote-scope"
            label="Target scope"
            value={targetScope}
            onChange={(v) => setTargetScope(v as 'global' | 'user')}
            options={[
              { value: 'global', label: 'Global (available to all agents)' },
              { value: 'user', label: 'User (agent owner\'s private skills)' },
            ]}
          />

          {/* Allowed hosts */}
          <Fieldset legend="Allowed hosts">
            <Inline justify="end">
              <AxButton size="sm" icon={Plus} onClick={addHost}>
                Add host
              </AxButton>
            </Inline>
            {allowedHosts.length === 0 && (
              <Text role="meta">No hosts granted — the skill won't make outbound requests.</Text>
            )}
            {allowedHosts.map((host, idx) => (
              <TextField
                key={idx}
                label={`Allowed host ${idx + 1}`}
                hideLabel
                code
                placeholder="e.g. api.example.com"
                value={host}
                onChange={(value) => updateHost(idx, value)}
                action={{ label: 'Remove host', icon: Trash2, onClick: () => removeHost(idx) }}
              />
            ))}
          </Fieldset>

          {/* Credential slots */}
          <Fieldset legend="Credentials">
            <Inline justify="end">
              <AxButton size="sm" icon={Plus} onClick={addCredential}>
                Add credential
              </AxButton>
            </Inline>
            {credentials.length === 0 && <Text role="meta">No credentials granted.</Text>}
            {credentials.map((cred, idx) => (
              <TextField
                key={idx}
                label={`Credential slot ${idx + 1}`}
                hideLabel
                code
                placeholder="SLOT_NAME (SCREAMING_SNAKE)"
                value={cred.slot}
                onChange={(value) => updateCredentialSlot(idx, value)}
                description="api-key"
                action={{ label: 'Remove credential', icon: Trash2, onClick: () => removeCredential(idx) }}
              />
            ))}
          </Fieldset>

          {/* MCP servers — deferred */}
          <Text role="caption">
            MCP server grants aren&apos;t editable here yet — promote, then add them
            via Admin &rarr; Skills if needed.
          </Text>

          {error && (
            <Notice tone="danger">{error}</Notice>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <AxButton intent="primary" onClick={() => void handleSubmit()} busy={submitting}>
            Promote
          </AxButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── AuthoredSkillsSection ─────────────────────────────────────────────────────

interface AuthoredSkillsSectionProps {
  agentId: string;
}

export function AuthoredSkillsSection({ agentId }: AuthoredSkillsSectionProps) {
  const [skills, setSkills] = useState<AuthoredSkill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [promoting, setPromoting] = useState<AuthoredSkill | null>(null);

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

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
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
                      variant="outline"
                      disabled={skill.hasForbiddenCapabilities}
                      onClick={() => setPromoting(skill)}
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

      {promoting && (
        <PromoteDialog
          agentId={agentId}
          skill={promoting}
          onClose={() => setPromoting(null)}
          onPromoted={() => void load()}
        />
      )}
    </>
  );
}
