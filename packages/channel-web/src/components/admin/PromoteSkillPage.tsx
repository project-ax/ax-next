/**
 * Promote skill on a page (S6b-3b): `/workspace/settings/agents/<agentId>/authored/<skillId>/promote`, an admin's page
 * on the shared `EditorPage`. It was `PromoteDialog` inside `AuthoredSkillsSection`; the form, the grants it sends and
 * its copy are the same. A create-style page: Cancel and Promote, the leave guard while a host or credential row is
 * added (or the scope changed) or while the request is out, and back to the agent's edit page once a promote landed.
 *
 * Half-trust stays: a draft whose SKILL.md declares its own capabilities cannot be promoted here; the admin chooses
 * every grant.
 */
import { useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  AsyncState,
  Button,
  Card,
  Fieldset,
  Form,
  FormActions,
  Inline,
  Notice,
  Select,
  Text,
  TextField,
} from '@project-ax/ui';
import {
  listAuthoredSkills,
  promoteAuthoredSkill,
  type AuthoredSkill,
  type PromoteGrants,
} from '@/lib/admin';
import { useLeaveGuard } from '@/lib/leave-guard';
import { settingsRoutePath, type SettingsRoute } from '@/lib/settings-route';
import { EditorPage, useEditorExit } from '@/components/editor/EditorPage';

export type PromoteSkillRoute = Extract<SettingsRoute, { kind: 'skill-promote' }>;

function PromoteForm({ agentId, skill }: { agentId: string; skill: AuthoredSkill }) {
  const blocked = skill.hasForbiddenCapabilities;
  const exit = useEditorExit();
  const [targetScope, setTargetScope] = useState<'global' | 'user'>('global');
  const [allowedHosts, setAllowedHosts] = useState<string[]>([]);
  const [credentials, setCredentials] = useState<Array<{ slot: string; kind: 'api-key' }>>([]);
  const [busy, setBusy] = useState(false);
  // Set the moment a promote starts: a second press (or Enter) before `busy` renders sends nothing.
  const inFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const dirty = targetScope !== 'global' || allowedHosts.length > 0 || credentials.length > 0;
  const guard = useLeaveGuard(dirty || busy);

  const submit = async () => {
    if (inFlight.current || blocked) return;
    inFlight.current = true;
    setBusy(true);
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
      await promoteAuthoredSkill(agentId, { skillId: skill.id, targetScope, grants });
      // Landed: nothing here is unsaved now.
      guard.release();
      exit.done();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <Card>
      <Form onSubmit={() => void submit()}>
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

        <Fieldset legend="Allowed hosts">
          <Inline justify="end">
            <Button size="sm" icon={Plus} onClick={() => setAllowedHosts((h) => [...h, ''])}>
              Add host
            </Button>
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
              onChange={(value) => setAllowedHosts((h) => h.map((v, i) => (i === idx ? value : v)))}
              action={{
                label: 'Remove host',
                icon: Trash2,
                onClick: () => setAllowedHosts((h) => h.filter((_, i) => i !== idx)),
              }}
            />
          ))}
        </Fieldset>

        <Fieldset legend="Credentials">
          <Inline justify="end">
            <Button size="sm" icon={Plus} onClick={() => setCredentials((c) => [...c, { slot: '', kind: 'api-key' }])}>
              Add credential
            </Button>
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
              onChange={(slot) => setCredentials((c) => c.map((v, i) => (i === idx ? { ...v, slot } : v)))}
              description="api-key"
              action={{
                label: 'Remove credential',
                icon: Trash2,
                onClick: () => setCredentials((c) => c.filter((_, i) => i !== idx)),
              }}
            />
          ))}
        </Fieldset>

        {/* MCP servers — deferred */}
        <Text role="caption">
          MCP server grants aren&apos;t editable here yet — promote, then add them
          via Admin &rarr; Skills if needed.
        </Text>

        {blocked && <Notice tone="danger">declares capabilities — remove from SKILL.md before promoting</Notice>}
        {error && <Notice tone="danger">{error}</Notice>}

        <FormActions submitLabel="Promote" busy={busy} disabled={blocked} onCancel={exit.cancel} />
      </Form>
    </Card>
  );
}

function PromoteLoader({ route, onLoaded }: { route: PromoteSkillRoute; onLoaded: (skill: AuthoredSkill | null) => void }) {
  const { agentId, skillId } = route;
  const [skill, setSkill] = useState<AuthoredSkill | null | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setSkill(undefined);
    setLoadError(null);
    listAuthoredSkills(agentId)
      .then((list) => {
        if (!cancelled) setSkill(list.find((s) => s.id === skillId) ?? null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, skillId, tick]);

  useEffect(() => {
    if (skill !== undefined) onLoaded(skill);
  }, [skill, onLoaded]);

  if (loadError !== null) {
    return (
      <Notice tone="danger" action={{ label: 'Try again', onClick: () => setTick((n) => n + 1) }}>
        {loadError}
      </Notice>
    );
  }
  if (skill === undefined) return <AsyncState status="loading" skeleton="lines" loadingLabel="Loading draft" />;
  if (skill === null) {
    return <Notice tone="danger">We couldn’t find that draft. It may have been promoted or deleted.</Notice>;
  }
  return <PromoteForm agentId={agentId} skill={skill} />;
}

export function PromoteSkillPage({ route }: { route: PromoteSkillRoute }) {
  const [skill, setSkill] = useState<AuthoredSkill | null>(null);
  const onLoaded = useRef((s: AuthoredSkill | null) => setSkill(s)).current;
  const description =
    skill === null
      ? undefined
      : `Install ${skill.id} (v${skill.version}) as a managed skill. Choose the scope and the capabilities the skill will be granted — the skill file itself cannot self-grant reach.`;
  return (
    <EditorPage
      title="Promote skill"
      description={description}
      fallback={settingsRoutePath({ kind: 'agent-edit', agentId: route.agentId })}
    >
      <PromoteLoader route={route} onLoaded={onLoaded} />
    </EditorPage>
  );
}
