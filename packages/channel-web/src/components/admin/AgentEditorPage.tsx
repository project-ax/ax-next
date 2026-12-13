/**
 * The agent editor on a page (S6b-3b): New agent at `/workspace/settings/agents/new`, Edit agent at
 * `…/agents/<agentId>/edit`, inside Settings on the shared `EditorPage`. It was `AgentForm`'s form view, which took the
 * agents list's place with no address of its own. The form, its request rules and its copy are the same:
 *
 *   - TASK-147: a bare (wildcard) agent's identity edit saves without a tool list, and its PATCH leaves the tool fields
 *     out; creating a toolless agent, or emptying a listed one, is still refused.
 *   - #401: the model the picker shows and the model Save sends are one derivation (`effectiveModelId`), and `model` goes
 *     out on an edit only when the person changed it.
 *   - TASK-1214: the tool list is read each time the page opens; a saved name it lacks is kept unless the owner
 *     removes it.
 *   - TASK-989: identity and soul stay locked until they load; if the load fails, saving leaves them as they are.
 *
 * The edit page saves through a `SaveBar` (Discard puts back what loaded); the create page ends with Save and Cancel.
 * A landed write leaves, to where the editor was opened from (the agents list, which reads again as it mounts) or for
 * a pasted link to the list. Leaving with edits, or mid-save, asks first. The edit page also carries the agent's
 * Skills (with their own bar, and their own question before leaving) and, for admins, its authored skill drafts.
 */
import { useEffect, useRef, useState } from 'react';
import {
  AsyncState,
  Card,
  Form,
  FormActions,
  Notice,
  RadioGroup,
  SaveBar,
  Select,
  Stack,
  Text,
  TextArea,
  TextField,
} from '@project-ax/ui';
import {
  createAgent,
  getAdminAgent,
  getAgentIdentity,
  listAgentModelOptions,
  listAgentToolOptions,
  listTeams,
  patchAgent,
  putAgentIdentity,
  type AdminAgent,
  type AdminAgentInput,
  type AgentModelOption,
  type Team,
} from '@/lib/admin';
import type { ToolCatalogState } from '@/lib/agent-tool-areas';
import { leaveThen, useLeaveGuard } from '@/lib/leave-guard';
import { movedNotice } from '@/lib/models-copy';
import { settingsRoutePath, type SettingsRoute } from '@/lib/settings-route';
import { EditorPage, useEditorExit } from '@/components/editor/EditorPage';
import { AgentToolPicker } from './AgentToolPicker';
import { AuthoredSkillsSection } from './AuthoredSkillsSection';
import { SkillAttachmentsSection } from './SkillAttachmentsSection';
import { effectiveModelId } from './AgentForm';

export type AgentEditorRoute = Extract<SettingsRoute, { kind: 'agent-new' | 'agent-edit' }>;

const AGENTS = settingsRoutePath({ kind: 'settings', tab: 'agents' });

type FormState = {
  displayName: string;
  visibility: 'personal' | 'team';
  teamId: string;
  /** The agent's identity and soul (TASK-142, replacing the old single
   *  "system prompt" field) — `@ax/agents` rows since TASK-989. Loaded async
   *  once the edit page opens via getAgentIdentity; saved via putAgentIdentity.
   *  The people's Instructions are not here: they live on the agent's settings
   *  page. */
  identity: string;
  soul: string;
  model: string;
  /** Tool names, in the order they were saved or ticked; never duplicated. */
  allowedTools: string[];
};

const emptyForm = (): FormState => ({
  displayName: '',
  visibility: 'personal',
  teamId: '',
  identity: '',
  soul: '',
  // Empty until GET /admin/agents/models resolves — this deployment's
  // allow-list decides what a valid model is, not a constant in the SPA.
  model: '',
  allowedTools: [],
});

const formFromAgent = (a: AdminAgent): FormState => ({
  displayName: a.displayName,
  visibility: a.visibility,
  teamId: a.visibility === 'team' ? a.ownerId : '',
  // Identity and soul are loaded separately (getAgentIdentity) once the page
  // opens — start blank and fill them in when the fetch resolves.
  identity: '',
  soul: '',
  model: a.model,
  // A saved `Bash, Bash` goes back as one `Bash`: the picker ticks a name or
  // doesn't, and unticking removes every copy.
  allowedTools: [...new Set(a.allowedTools ?? [])],
});

/**
 * Whether two forms would save the same thing. Identity and soul count only while they can be edited: locked (still
 * loading, or the load failed), they are placeholders, not the agent's text.
 */
function sameForm(a: FormState, b: FormState, identityLocked: boolean): boolean {
  const key = (f: FormState) =>
    JSON.stringify({
      displayName: f.displayName,
      visibility: f.visibility,
      teamId: f.teamId,
      model: f.model,
      allowedTools: f.allowedTools,
      ...(identityLocked ? {} : { identity: f.identity, soul: f.soul }),
    });
  return key(a) === key(b);
}

/** The loaded agent with a landed PATCH applied: what the server now holds for the fields it sent. */
function withPatch(agent: AdminAgent, patch: Partial<AdminAgentInput>): AdminAgent {
  let next: AdminAgent = { ...agent };
  if (patch.displayName !== undefined) next.displayName = patch.displayName;
  if (patch.allowedTools !== undefined) next.allowedTools = patch.allowedTools;
  if (patch.mcpConfigIds !== undefined) next.mcpConfigIds = patch.mcpConfigIds;
  if (patch.model !== undefined) {
    // The owner picked a model: the admin's move (and its notice) no longer applies.
    const { requestedModel: _moved, ...rest } = next;
    next = { ...rest, model: patch.model };
  }
  return next;
}

interface AgentEditorProps {
  /** The agent being edited, as loaded; null on the create page. */
  agent: AdminAgent | null;
  initial: FormState;
  /** An edit's PATCH landed (the page may stay, if leaving asks about other edits and the person cancels). */
  onPatched?: (patch: Partial<AdminAgentInput>) => void;
}

function AgentEditor({ agent, initial, onPatched }: AgentEditorProps) {
  const exit = useEditorExit();
  const isNew = agent === null;
  const agentId = agent?.id ?? null;
  // `null` = not yet loaded (radio disabled), `[]` = loaded but empty.
  // Distinguishing the two prevents writing an empty `teamId` if the
  // user toggles to `team` before `/admin/teams` resolves.
  const [teams, setTeams] = useState<Team[] | null>(null);
  // The selectable models for this deployment, from GET /admin/agents/models
  // — the operator's agents allow-list, labelled by whichever
  // `models:list-supported:<provider>` registrants are loaded (an allow-listed
  // ref whose provider has no registrant still appears, labelled with its own
  // id). `null` = not loaded yet, `[]` = loaded and genuinely empty (an empty
  // allow-list), which the form calls out instead of showing a blank picker.
  const [models, setModels] = useState<AgentModelOption[] | null>(null);
  const [defaultModel, setDefaultModel] = useState<string | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelsTick, setModelsTick] = useState(0);
  const [toolsTick, setToolsTick] = useState(0);
  // The tool names the picker offers (GET /admin/agents/tools, TASK-1214).
  // Save never drops a saved name on its own; only the picker's Remove does.
  const [toolCatalog, setToolCatalog] = useState<ToolCatalogState>({ status: 'loading' });
  const [form, setForm] = useState<FormState>(initial);
  // The form as last rendered, for a save landing later: what was typed while it was out is not what it saved.
  const formRef = useRef(form);
  useEffect(() => {
    formRef.current = form;
  }, [form]);
  // What loaded (or last saved): Discard puts it back, and the form is dirty when it differs. Identity and soul join it
  // when they load, so a freshly opened page is never dirty.
  const [baseline, setBaseline] = useState<FormState>(initial);
  const [busy, setBusy] = useState(false);
  // Set the moment a save starts: a second press (or Enter) before `busy` renders sends nothing.
  const inFlight = useRef(false);
  // False once the page has gone (Discard-and-leave mid-save): a save landing then moves nobody and asks nothing.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const [error, setError] = useState<string | null>(null);
  // Whether the agent's identity and soul are still loading (edit page). The
  // textareas are disabled until the fetch resolves so a save can't race a
  // half-loaded form and blank text the user never saw.
  const [identityLoading, setIdentityLoading] = useState(!isNew);
  // Whether that load FAILED. The fields stay disabled and Save skips the
  // identity write: blank fields written back over text we never read would
  // erase it. The rest of the form still saves.
  const [identityLoadFailed, setIdentityLoadFailed] = useState(false);
  const [identityTick, setIdentityTick] = useState(0);
  const identityFieldsLocked = !isNew && (identityLoading || identityLoadFailed);

  const dirty = !sameForm(form, baseline, identityFieldsLocked);
  // Leaving with edits, or while a save is in flight, asks first.
  const guard = useLeaveGuard(dirty || busy);

  // Teams + models feed the team picker and the model picker. The teams lookup
  // is best-effort: if it fails or returns a shape we can't read, fall back to
  // an empty array — the form still submits.
  useEffect(() => {
    void listTeams()
      .then((t) => setTeams(t ?? []))
      .catch(() => setTeams([]));
  }, []);

  useEffect(() => {
    // The model list is NOT best-effort-empty: an empty picker with no
    // explanation is how someone ends up staring at a form they can't submit.
    // A failure is surfaced in the form (see the Model field below).
    setModelsError(null);
    void listAgentModelOptions()
      .then(({ models: m, defaultModel: d }) => { setModels(m); setDefaultModel(d); })
      .catch((err: unknown) => {
        setModels([]);
        setModelsError(err instanceof Error ? err.message : String(err));
      });
  }, [modelsTick]);

  // TASK-1214 — read the tool list each time the page OPENS, so "leave and
  // reopen this form" really retries a failed read. Keyed on the page being
  // mounted, not on the agent: a skill-attachment save swaps in a new agent
  // object, and re-reading then would blank the picker to "Loading…" under the
  // person's hands. A reply that lands after the page closed is dropped, and
  // closing resets to `loading`, so the next open never shows an old read.
  useEffect(() => {
    let cancelled = false;
    void listAgentToolOptions()
      .then((catalog) => {
        if (!cancelled) setToolCatalog({ status: 'ok', ...catalog });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setToolCatalog({ status: 'failed' });
        console.warn('could not read the tool list', err);
      });
    return () => {
      cancelled = true;
      setToolCatalog({ status: 'loading' });
    };
  }, [toolsTick]);

  // TASK-142 — load the agent's identity and soul when editing an existing
  // agent. A new agent has none yet (its first save writes them), so we skip
  // the fetch for a new one. The `cancelled` guard drops a stale resolve if the
  // page goes before it lands. Keyed on the agent's id, not the object: a
  // skill-attachment save must not read it again over the person's edits.
  useEffect(() => {
    if (agentId === null) return;
    let cancelled = false;
    setIdentityLoading(true);
    void getAgentIdentity(agentId)
      .then((loaded) => {
        if (cancelled) return;
        const identity = { identity: loaded.identity, soul: loaded.soul };
        setForm((f) => ({ ...f, ...identity }));
        setBaseline((b) => ({ ...b, ...identity }));
        setIdentityLoadFailed(false);
      })
      .catch(() => {
        // Not best-effort (TASK-989): the fields stay disabled and the save
        // leaves the identity alone, because blank fields over text we could
        // not read are one Save away from erasing it.
        if (!cancelled) setIdentityLoadFailed(true);
      })
      .finally(() => {
        if (!cancelled) setIdentityLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, identityTick]);

  // What the picker renders: the fetched options, plus the agent's CURRENT
  // model when the list no longer carries it (allow-list changed, provider
  // swapped), labelled "(not available)". The package Select would show a bare
  // ref for a value no option holds (#401); this fallback says why it's there.
  const fetchedModels = models ?? [];
  const currentModelMissing =
    form.model !== '' && !fetchedModels.some((m) => m.id === form.model);
  const modelOptions: AgentModelOption[] = currentModelMissing
    ? [
        ...fetchedModels,
        { id: form.model, label: `${form.model} (not available)`, kind: 'either' },
      ]
    : fetchedModels;

  const selectedModel = effectiveModelId(form.model, modelOptions, defaultModel);

  const discard = () => {
    setForm(baseline);
    setError(null);
  };

  const submit = async () => {
    if (inFlight.current) return;
    // Enter in a field submits even with no bar showing: an edit with nothing changed has nothing to send.
    if (!isNew && !dirty) return;
    // Identity and soul are still loading: the blanks in their fields would be written over the agent's real text.
    if (!isNew && identityLoading) return;
    if (!form.displayName.trim()) {
      setError('Give the agent a name.');
      return;
    }
    if (form.visibility === 'team' && !form.teamId) {
      setError('Pick the team this agent belongs to.');
      return;
    }
    // TASK-1214 — sent as picked, names the tool list lacks included: that
    // list only describes this boot, so dropping them here would silently
    // delete tools that exist when, say, a key is set. The picker's Remove
    // button is the only way they leave. (Deduped on load and by `setTools`.)
    const allowedTools = form.allowedTools;
    // `mcpConfigIds` carries MCP configs only; connectors are added from the
    // workspace rail, not this form (TASK-799). The wildcard sentinel
    // (`allowedTools=[] && mcpConfigIds=[]`) is reserved for the dev-mode bypass
    // and rejected by the admin API.
    const mcpConfigIds: string[] = [];
    // TASK-147 — a WILDCARD/BARE agent (persisted `allowedTools` empty AND no
    // mcp configs) is a legitimate, store-allowed state. Editing such an agent's
    // identity must NOT force the user to enumerate tools. So the tools-required
    // gate fires only when the save would CREATE a new wildcard agent or DEMOTE
    // a previously-tool-listed agent to wildcard — never on a bare-stays-bare
    // identity edit. (The standalone PUT /admin/agents/:id/identity route was
    // always ungated; this realigns the combined form with it — the TASK-143
    // walk GLITCH.)
    const wasBare =
      agent !== null &&
      agent.allowedTools.length === 0 &&
      agent.mcpConfigIds.length === 0;
    // "Staying bare" — editing an already-bare agent without adding any tools.
    // This is the identity-only path the gate must let through.
    const bareStaysBare = wasBare && allowedTools.length === 0;
    if (allowedTools.length === 0 && !bareStaysBare) {
      // Without a loaded list there is nothing to pick, so "pick one" would be
      // an instruction nobody can follow — say what is actually in the way.
      setError(
        toolCatalog.status === 'loading'
          ? 'We’re still loading the list of tools. Give it a second and try again.'
          : toolCatalog.status === 'failed'
            ? 'We couldn’t load the list of tools, so there’s nothing to pick yet. Use Try again on the tool list above, then save.'
            : 'Pick at least one tool for this agent — “Files and commands” is a safe start.',
      );
      return;
    }
    // The server rejects an empty/unknown model, so say why HERE rather than
    // shipping a blank one and surfacing a bare 400. Two distinct causes: the
    // list is still in flight, or this deployment genuinely has no models.
    // Gate on the DERIVED selection — the one the picker is actually showing —
    // so this error can never contradict the visible dropdown (#401).
    if (!selectedModel) {
      setError(
        models === null
          ? 'We’re still loading the list of models. Give it a second and try again.'
          : 'No model is available to assign yet. Set up a model provider first.',
      );
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const saving = form;
    const base: AdminAgentInput = {
      displayName: form.displayName.trim(),
      model: selectedModel,
      allowedTools,
      mcpConfigIds,
      visibility: form.visibility,
      ...(form.visibility === 'team' ? { teamId: form.teamId } : {}),
    };
    try {
      // The agent id the identity files are saved under: the freshly created id
      // for a new agent, or the edited agent's id.
      let savedId: string;
      let patch: Partial<AdminAgentInput> | null = null;
      if (agent === null) {
        const created = await createAgent(base);
        savedId = created.id;
      } else {
        // PATCH cannot change visibility/teamId; send only fields the
        // backend accepts on update.
        // `model` goes out ONLY if the user changed it. For an agent the admin
        // moved onto the Default, `agent.model` is that Default; re-sending it
        // would save the swap as the owner's own choice.
        patch = { displayName: base.displayName };
        if (base.model !== agent.model) patch.model = base.model;
        // TASK-147 — on a bare-stays-bare edit, OMIT the tool fields entirely.
        // The server's wildcard guard rejects a PATCH that sends BOTH
        // `allowedTools: []` AND `mcpConfigIds: []`; omitting them leaves the
        // agent's existing (empty) tool scope untouched so the identity save can
        // proceed. For every other edit we send the tool fields as usual.
        if (!bareStaysBare) {
          patch.allowedTools = base.allowedTools;
          patch.mcpConfigIds = base.mcpConfigIds;
        }
        await patchAgent(agent.id, patch);
        savedId = agent.id;
      }
      // TASK-142 — save the agent's identity and soul (scanned server-side
      // before they are stored). A separate PUT after the agent exists (new
      // agents are created first). Skipped when the load failed: those fields
      // are blank placeholders, not the agent's text.
      if (!identityLoadFailed) {
        await putAgentIdentity(savedId, {
          identity: saving.identity,
          soul: saving.soul,
        });
      }
      if (!alive.current) return;
      // Landed: what was sent is what's saved. The form's guard goes off only if that is still what the form holds;
      // anything typed while the save was out keeps it on, so leaving asks rather than dropping it.
      if (sameForm(formRef.current, saving, identityFieldsLocked)) guard.release();
      setBaseline(saving);
      if (patch !== null) onPatched?.(patch);
      // Leave for the opener. Only edits still unsaved elsewhere on the page (the agent's Skills) ask first.
      leaveThen(() => exit.done());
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
        {/* Name */}
        <TextField
          id="agent-name"
          label="Name"
          value={form.displayName}
          onChange={(value) => setForm((f) => ({ ...f, displayName: value }))}
          required
        />

        {/* Visibility — disabled for edits: the backend rejects visibility
            changes. `team` also waits for the teams to load: flipping to it
            before then would write an empty teamId and the server would
            reject the submit. */}
        <RadioGroup
          label="Visibility"
          name="visibility"
          value={form.visibility}
          onChange={(visibility) =>
            setForm((f) => ({
              ...f,
              visibility,
              teamId: visibility === 'team' ? (teams?.[0]?.id ?? '') : '',
            }))
          }
          options={[
            { value: 'personal', label: 'personal', disabled: !isNew },
            {
              value: 'team',
              label: 'team',
              disabled: !isNew || teams === null,
              ...(isNew && teams === null ? { description: 'loading teams…' } : {}),
            },
          ]}
        />

        {/* Team picker (conditional) */}
        {form.visibility === 'team' && (
          <Select
            id="agent-team"
            label="Team"
            value={form.teamId}
            disabled={!isNew}
            onChange={(teamId) => setForm((f) => ({ ...f, teamId }))}
            options={(teams ?? []).map((t) => ({ value: t.id, label: t.displayName }))}
          />
        )}

        {/* Model — the options are whatever THIS deployment allows
            (GET /admin/agents/models = the operator's agents allow-list,
            with labels from whichever `models:list-supported:<provider>`
            registrants are loaded), never a list baked into the SPA.
            Values are `provider/model-id` refs. */}
        {agent !== null && agent.requestedModel !== undefined && (
          <Notice tone="info">{movedNotice(modelOptions.find((o) => o.id === agent.model)?.label ?? agent.model)}</Notice>
        )}
        {models !== null && modelOptions.length === 0 ? (
          <Stack gap="sm">
            <Text role="body-strong">Model</Text>
            <Notice
              tone="danger"
              {...(modelsError === null
                ? {}
                : { action: { label: 'Try again', onClick: () => { setModels(null); setModelsTick((n) => n + 1); } } })}
            >
              {modelsError === null
                ? 'No models are available yet. That usually means no model provider is configured — add a provider key on the Model config tab, then reopen this form.'
                : `We couldn’t load the model list (${modelsError}).`}
            </Notice>
          </Stack>
        ) : (
          <Select
            id="agent-model"
            label="Model"
            // While the list loads the picker is disabled and says so (its
            // placeholder), whatever the agent's stored model is.
            value={models === null ? '' : selectedModel}
            placeholder="Loading models…"
            disabled={models === null}
            onChange={(model) => setForm((f) => ({ ...f, model }))}
            options={(models === null ? [] : modelOptions).map((m) => ({ value: m.id, label: m.label }))}
          />
        )}

        {/* Identity and soul (TASK-142; `@ax/agents` rows since TASK-989).
            The people's Instructions are edited on the agent's settings
            page, not here. */}
        <Stack gap="sm">
          <TextArea
            id="agent-identity"
            label="Identity"
            rows={4}
            placeholder="Who this agent is — name, what it is, how it presents itself."
            value={form.identity}
            disabled={identityFieldsLocked}
            onChange={(identity) => setForm((f) => ({ ...f, identity }))}
            description={
              !isNew && identityLoadFailed
                ? undefined
                : !isNew && identityLoading
                  ? 'Loading the agent’s identity…'
                  : 'How this agent describes itself. It can update this as it grows.'
            }
          />
          {!isNew && identityLoadFailed ? (
            <Notice
              tone="danger"
              action={{ label: 'Try again', busy: identityLoading, onClick: () => setIdentityTick((n) => n + 1) }}
            >
              We couldn’t load this agent’s identity, so saving leaves it as it is.
            </Notice>
          ) : null}
        </Stack>

        {/* Soul */}
        <TextArea
          id="agent-soul"
          label="Soul"
          rows={5}
          placeholder="This agent’s values, voice, and the boundaries it holds."
          value={form.soul}
          disabled={identityFieldsLocked}
          onChange={(soul) => setForm((f) => ({ ...f, soul }))}
          description="Its values and the boundaries it holds. It can update this too."
        />

        {/* Allowed tools (TASK-1214) — ticked from the names this
            deployment really has. `unrestricted`: an existing agent saved
            with no tools at all (the wildcard) and still nothing picked. */}
        <AgentToolPicker
          onRetry={() => setToolsTick((n) => n + 1)}
          catalog={toolCatalog}
          selected={form.allowedTools}
          onChange={(next) => setForm((f) => ({ ...f, allowedTools: next }))}
          unrestricted={
            agent !== null &&
            agent.allowedTools.length === 0 &&
            agent.mcpConfigIds.length === 0 &&
            form.allowedTools.length === 0
          }
        />

        {error && <Notice tone="danger">{error}</Notice>}

        {isNew ? (
          <FormActions submitLabel="Save" busy={busy} onCancel={exit.cancel} />
        ) : (
          <SaveBar dirty={dirty} busy={busy} disabled={identityLoading} onDiscard={discard} />
        )}
      </Form>
    </Card>
  );
}

interface Loaded {
  agent: AdminAgent;
  form: FormState;
}

/** The edit page's body: the agent, read by id, then its form, its Skills and (admins) its authored drafts. */
function EditAgent({ agentId, isAdmin, onLoaded }: { agentId: string; isAdmin: boolean; onLoaded: (agent: AdminAgent) => void }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setLoadFailed(false);
    void getAdminAgent(agentId)
      .then((resolved) => {
        if (cancelled) return;
        // Read inside the chain: a reply we can't read is a failed load, not a broken page.
        setLoaded({ agent: resolved, form: formFromAgent(resolved) });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadFailed(true);
        console.warn('could not read agent details', err);
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, tick]);

  const agent = loaded?.agent;
  useEffect(() => {
    if (agent !== undefined) onLoaded(agent);
  }, [agent, onLoaded]);

  const update = (next: (agent: AdminAgent) => AdminAgent) =>
    setLoaded((current) => (current === null ? current : { ...current, agent: next(current.agent) }));

  if (loadFailed) {
    return (
      <Notice tone="danger" action={{ label: 'Try again', onClick: () => setTick((n) => n + 1) }}>
        We could not load this agent. Try opening it again.
      </Notice>
    );
  }
  if (loaded === null) return <AsyncState status="loading" skeleton="lines" loadingLabel="Loading agent" />;
  return (
    <>
      <AgentEditor agent={loaded.agent} initial={loaded.form} onPatched={(patch) => update((a) => withPatch(a, patch))} />
      {/* Skill attachments: a saved list goes onto the loaded agent; the form's draft is left as it is. */}
      <SkillAttachmentsSection
        agentId={loaded.agent.id}
        initialAttachments={loaded.agent.skillAttachments ?? []}
        isAdmin={isAdmin}
        onSaved={(next) => update((a) => ({ ...a, skillAttachments: next }))}
      />
      {/* Authored skills — the agent's model-proposed skill DRAFTS + approval.
          A distinct capability-grant flow whose routes stay admin-only for now
          (its owner-scoped opening is a tracked follow-up), so it's hidden for
          non-admins. */}
      {isAdmin && <AuthoredSkillsSection agentId={loaded.agent.id} />}
    </>
  );
}

export function AgentEditorPage({ route, isAdmin }: { route: AgentEditorRoute; isAdmin: boolean }) {
  // The saved name, once the agent has loaded (and after a rename lands, if the page stays).
  const [name, setName] = useState<string | null>(null);
  const onLoaded = useRef((agent: AdminAgent) => setName(agent.displayName)).current;
  const title = route.kind === 'agent-new' ? 'New agent' : name === null ? 'Edit agent' : `Edit ${name}`;
  return (
    <EditorPage title={title} fallback={AGENTS}>
      {route.kind === 'agent-new' ? (
        <AgentEditor agent={null} initial={emptyForm()} />
      ) : (
        <EditAgent agentId={route.agentId} isAdmin={isAdmin} onLoaded={onLoaded} />
      )}
    </EditorPage>
  );
}
