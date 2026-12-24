import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
// `@ax/skills/manifest` is a pure-function SKILL.md (de)serializer (yaml + shape
// validation) exported via a subpath so the heavy bits of @ax/skills (kysely db,
// http routes, node:crypto via @ax/core) stay out of the browser bundle. The
// parser/build pair IS the single round-trip authority (TASK-133): the form
// edits typed fields; toggling to raw serializes them; toggling back re-parses.
// Disable applies to THIS LINE ONLY; component-level eslint posture is unchanged.
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import {
  parseSkillManifest,
  buildSkillManifestYaml,
  splitSkillMd,
} from '@ax/skills/manifest';
import { getSkill, upsertSkill, updateSkill } from '@/lib/skills';
import { listConnectors } from '@/lib/connectors';
import { useLeaveGuard } from '@/lib/leave-guard';
import {
  AsyncState,
  Button as AxButton,
  Checkbox,
  Combobox,
  Disclosure,
  Divider,
  Form,
  FormActions,
  Grid,
  IconButton,
  Inline,
  InsetBlock,
  KeyValueList,
  Notice,
  SaveBar,
  Stack,
  StatusBadge,
  Text,
  TextArea,
  TextField,
} from '@project-ax/ui';
import type { BundleFile, SkillDetail } from '@ax/skills';

/** Minimal API surface the editor needs — injectable for user vs admin routes. */
export interface SkillEditorApi {
  getSkill: (skillId: string) => Promise<SkillDetail>;
  upsertSkill: (
    skillMd: string,
    opts?: { defaultAttached?: boolean; files?: BundleFile[] },
  ) => Promise<{ skillId: string; created: boolean }>;
  updateSkill: (
    skillId: string,
    skillMd: string,
    opts?: { defaultAttached?: boolean; files?: BundleFile[] },
  ) => Promise<{ skillId: string; created: boolean }>;
}

// Client-side bundle-file path hints — a UX mirror of the server's
// validateBundleFiles rules (path-safety + reserved-name veto). The SERVER
// stays the source of truth; this only gives instant feedback and gates the
// Save button so we don't round-trip an obviously-bad path. Keep these in sync
// with `bundle-files.ts` in @ax/skills — the reserved set is matched EXACTLY
// (case-sensitive) just like the server's `RESERVED_NAMES`, so a legitimate
// lowercase `skill.md` extra file (which the server permits — only the exact
// uppercase `SKILL.md`, the generated manifest file, is reserved) isn't blocked.
const BUNDLE_PATH_RE = /^[a-z0-9._-]+(\/[a-z0-9._-]+)*$/;
const RESERVED_BUNDLE_NAMES = ['SKILL.md', '.mcp.json', '.claude', '.git'];

/**
 * Returns a human hint string when `path` is invalid for a bundle file, or
 * null when it's acceptable. Mirrors `validateBundleFiles` exactly so the
 * client never blocks a path the server would accept (nor accepts one it would
 * reject for the rules a flat string can check; bytes/total-size/collision
 * checks remain server-only and surface as a 400 on save).
 */
function bundlePathHint(path: string): string | null {
  const p = path.trim();
  if (p.length === 0) return 'Path is required.';
  if (p.length > 256) return 'Path is too long (max 256 chars).';
  if (p.startsWith('/')) return 'Path must be relative (no leading "/").';
  if (p.includes('..')) return 'Path may not contain "..".';
  if (p.split('/').some((seg) => seg === '.' || seg === '..')) {
    return 'Path may not contain "." or ".." segments.';
  }
  if (!BUNDLE_PATH_RE.test(p)) {
    return 'Use lowercase letters, digits, dot, dash, underscore, and "/" only.';
  }
  // Case-sensitive, matching the server's exact-name veto.
  if (RESERVED_BUNDLE_NAMES.some((r) => p === r || p.startsWith(r + '/'))) {
    return 'Reserved path (SKILL.md / .mcp.json / .claude / .git are generated).';
  }
  return null;
}

const defaultApi: SkillEditorApi = { getSkill, upsertSkill, updateSkill };

/** The structured form state — the single source of truth the editor edits. */
interface SkillFormState {
  name: string;
  description: string;
  /** Connector-id references → manifest `connectors: []`. */
  connectors: string[];
  /** The SKILL.md body (markdown after the frontmatter fence). */
  body: string;
  /**
   * Server-managed version + any unknown frontmatter keys the form doesn't
   * surface. Carried through so the form ⇄ raw round-trip preserves them
   * (TASK-133). `sourceUrl` and `title`, when present, are folded in here too.
   */
  version: number;
  extra: Record<string, unknown>;
}

const EMPTY_FORM: SkillFormState = {
  name: '',
  description: '',
  connectors: [],
  body: '',
  version: 0,
  extra: {},
};

/**
 * Fold a parsed manifest into the editor's structured form state. `sourceUrl`
 * and `title` (modeled parse fields) are tucked back into `extra` so a later
 * `buildSkillManifestYaml({ ...extra })` re-emits them — the form has no control
 * for either, but they must survive the round-trip.
 */
function formFromParsed(
  parsed: { id: string; title?: string; description: string; version: number; connectors: string[]; sourceUrl?: string; extra: Record<string, unknown> },
  body: string,
): SkillFormState {
  const extra: Record<string, unknown> = { ...parsed.extra };
  if (parsed.sourceUrl !== undefined) extra.sourceUrl = parsed.sourceUrl;
  if (parsed.title !== undefined) extra.title = parsed.title;
  return {
    name: parsed.id,
    description: parsed.description,
    connectors: parsed.connectors,
    body,
    version: parsed.version,
    extra,
  };
}

/** Serialize the structured form state into a full SKILL.md string. */
function assembleSkillMd(form: SkillFormState): string {
  const manifestYaml = buildSkillManifestYaml({
    id: form.name,
    description: form.description,
    version: form.version,
    connectors: form.connectors,
    extra: form.extra,
  });
  return (
    '---\n' +
    manifestYaml +
    (manifestYaml.endsWith('\n') ? '' : '\n') +
    '---\n' +
    form.body
  );
}

export interface SkillFormProps {
  skillId?: string;
  onSaved: () => void;
  onCancel: () => void;
  /** Override the API client (defaults to admin `/admin/skills*` functions). */
  api?: SkillEditorApi;
}

/**
 * Everything the editor holds that Discard puts back: the form, the files, default-attached, and the raw buffer with
 * whether it is the surface in use.
 */
interface SkillDraft {
  form: SkillFormState;
  files: BundleFile[];
  defaultAttached: boolean;
  advanced: boolean;
  rawText: string;
}

const EMPTY_DRAFT: SkillDraft = { form: EMPTY_FORM, files: [], defaultAttached: false, advanced: false, rawText: '' };

/** The SKILL.md the editor would send: whichever surface is active. */
function activeSkillMdOf(draft: Pick<SkillDraft, 'advanced' | 'rawText' | 'form'>): string {
  return draft.advanced ? draft.rawText : assembleSkillMd(draft.form);
}

/** The displayed file set, as sent (WYSIWYG): the server replaces the bundle with exactly these. Paths trimmed. */
function filesPayloadOf(files: BundleFile[]): BundleFile[] {
  return files.map((f) => ({ path: f.path.trim(), contents: f.contents }));
}

/**
 * What Save would write, built by the same functions the save uses. Two drafts that would write the same thing are the
 * same, so a freshly loaded skill (its snapshot built from what loaded) is never dirty.
 */
function writeOf(draft: SkillDraft): string {
  return JSON.stringify({
    skillMd: activeSkillMdOf(draft),
    files: filesPayloadOf(draft.files),
    defaultAttached: draft.defaultAttached,
  });
}

/** Read a stored skill into a draft. */
function draftFromDetail(detail: SkillDetail): SkillDraft {
  // The editor OWNS the full file set it displays: on save it round-trips exactly these files (a body-only edit
  // therefore preserves them rather than wiping the bundle, and a removed file is actually removed).
  const files = detail.files.map((f) => ({ path: f.path, contents: f.contents }));
  const parsed = parseSkillManifest(detail.manifestYaml);
  if (parsed.ok) {
    return { form: formFromParsed(parsed.value, detail.bodyMd), files, defaultAttached: detail.defaultAttached, advanced: false, rawText: '' };
  }
  // The stored manifest doesn't parse (shouldn't happen — the server validated it on write — but be defensive): open
  // straight into the raw editor so the author can fix it, seeded from the stored bytes.
  return {
    form: { ...EMPTY_FORM, body: detail.bodyMd },
    files,
    defaultAttached: detail.defaultAttached,
    advanced: true,
    rawText:
      '---\n' +
      detail.manifestYaml +
      (detail.manifestYaml.endsWith('\n') ? '' : '\n') +
      '---\n' +
      detail.bodyMd,
  };
}

export function SkillForm(props: SkillFormProps) {
  // A different skill/mode owns a different draft, including pending requests.
  return <SkillFormBody key={props.skillId ?? 'new'} {...props} />;
}

function SkillFormBody({ skillId, onSaved, onCancel, api = defaultApi }: SkillFormProps) {
  // What loaded (the empty form on a create page): Discard puts it back, and the draft is dirty when it differs.
  const [loaded, setLoaded] = useState<SkillDraft>(EMPTY_DRAFT);
  const [form, setForm] = useState<SkillFormState>(EMPTY_FORM);
  const [files, setFiles] = useState<BundleFile[]>([]);
  const [loading, setLoading] = useState<boolean>(skillId !== undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  // Set the moment a save starts: a second press (or Enter) before `saving` renders sends nothing.
  const inFlight = useRef(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [defaultAttached, setDefaultAttached] = useState<boolean>(false);

  // Advanced raw-markdown escape hatch. `advanced` toggles the raw textarea;
  // `rawText` is its buffer (authoritative only while advanced is on).
  const [advanced, setAdvanced] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [rawText, setRawText] = useState('');

  // Owned-connector suggestions for the multi-select. A soft surface: a load
  // failure (or zero connectors) must NOT block authoring — the field still
  // accepts free-entry of arbitrary connector-id slugs.
  const [connectorOptions, setConnectorOptions] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    // Always the owner-scoped `/settings/connectors` bundle: this editor serves
    // admins AND regular users, and `/admin/connectors` 403s for non-admins. The
    // list is owner-scoped either way, so both bundles return the same rows.
    listConnectors('/settings/connectors')
      .then((cs) => {
        if (!cancelled) setConnectorOptions(cs.map((c) => c.id));
      })
      .catch(() => {
        if (!cancelled) setConnectorOptions([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /** Put a draft on screen: the load, and Discard. */
  function show(draft: SkillDraft) {
    setForm(draft.form);
    setFiles(draft.files);
    setDefaultAttached(draft.defaultAttached);
    setAdvanced(draft.advanced);
    setRawText(draft.rawText);
  }

  useEffect(() => {
    // Reset loading + errors on every (re)load so the editor doesn't show stale
    // content (or a stale error) while the skill's fetch is in flight.
    setServerError(null);
    setLoadError(null);
    setLoading(skillId !== undefined);
    if (skillId === undefined) {
      setLoaded(EMPTY_DRAFT);
      show(EMPTY_DRAFT);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const detail = await api.getSkill(skillId);
        if (cancelled) return;
        const draft = draftFromDetail(detail);
        setLoaded(draft);
        show(draft);
      } catch (err) {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // `api` is an object reference and is correctly listed as a dep below;
    // callers are expected to pass a stable value so this effect doesn't re-run
    // every render (the admin default is a module-level constant, and the
    // editor page memoizes the user api).
  }, [skillId, api, loadAttempt]);

  // ── Live parse of whatever surface is active ─────────────────────────────
  // In form mode we assemble + parse the form; in raw mode we split + parse the
  // raw text. The parser is the single authority for both, so the validity gate
  // (and the Save payload) are computed the same way.
  const draft: SkillDraft = { form, files, defaultAttached, advanced, rawText };
  const activeSkillMd = activeSkillMdOf(draft);
  const loadedWrite = useMemo(() => writeOf(loaded), [loaded]);
  const dirty = writeOf(draft) !== loadedWrite;
  // Leaving with edits, or while a save is in flight, asks first.
  useLeaveGuard(dirty || saving);

  const parsedResult = useMemo(() => {
    const split = splitSkillMd(activeSkillMd);
    if (split === null) {
      return {
        ok: false as const,
        code: 'no-fence' as const,
        message: 'Missing frontmatter fence (--- yaml ---)',
      };
    }
    return parseSkillManifest(split.manifestYaml);
  }, [activeSkillMd]);

  // TASK-100 — a skill manifest declares no capabilities (its reach is the
  // connectors it references), so a skill is always instruction-only and can
  // always be default-attached once it parses.
  const canBeDefault = parsedResult.ok;

  // ── Connector multi-select helpers ───────────────────────────────────────
  const addConnector = (id: string) => {
    const slug = id.trim();
    if (slug.length === 0) return;
    setForm((f) =>
      f.connectors.includes(slug) ? f : { ...f, connectors: [...f.connectors, slug] },
    );
  };
  const removeConnector = (id: string) =>
    setForm((f) => ({ ...f, connectors: f.connectors.filter((c) => c !== id) }));

  // Suggestions = owned connectors not already selected. The picker filters them by what's typed.
  const connectorSuggestions = useMemo(
    () => connectorOptions.filter((id) => !form.connectors.includes(id)),
    [connectorOptions, form.connectors],
  );

  // ── Bundle-file list helpers ─────────────────────────────────────────────
  const addFile = () => setFiles((prev) => [...prev, { path: '', contents: '' }]);
  const setFilePath = (idx: number, path: string) =>
    setFiles((prev) => prev.map((f, i) => (i === idx ? { ...f, path } : f)));
  const setFileContents = (idx: number, contents: string) =>
    setFiles((prev) => prev.map((f, i) => (i === idx ? { ...f, contents } : f)));
  const removeFile = (idx: number) =>
    setFiles((prev) => prev.filter((_, i) => i !== idx));

  // Per-file hint: invalid path OR a duplicate of an earlier file's path. A
  // duplicate is flagged on the LATER occurrence so the first stays "valid".
  const fileHints = useMemo(() => {
    const seen = new Set<string>();
    return files.map((f) => {
      const hint = bundlePathHint(f.path);
      if (hint !== null) return hint;
      const key = f.path.trim();
      if (seen.has(key)) return 'Duplicate path.';
      seen.add(key);
      return null;
    });
  }, [files]);
  const filesInvalid = fileHints.some((h) => h !== null);

  // ── Advanced toggle: form ⇄ raw, parser-mediated ─────────────────────────
  function enterAdvanced() {
    // Seed the raw buffer from the current form state.
    setRawText(assembleSkillMd(form));
    setAdvanced(true);
  }
  function exitAdvanced() {
    // Return to the form ONLY if the raw text parses — otherwise the form
    // fields can't be reconstructed, so stay in raw and surface the error.
    const split = splitSkillMd(rawText);
    if (split === null) return; // parsedResult already shows the no-fence error
    const parsed = parseSkillManifest(split.manifestYaml);
    if (!parsed.ok) return; // parsedResult already shows the manifest error
    setForm(formFromParsed(parsed.value, split.bodyMd));
    setAdvanced(false);
  }
  function toggleAdvanced(next: boolean) {
    if (next) enterAdvanced();
    else exitAdvanced();
  }

  // (TASK-343 / audit D8) The parser's `code` was prefixed onto every live
  // error, so a simple typo read "invalid-frontmatter: ...". The code is for us;
  // the message is already the part a person can act on.
  const liveError = !parsedResult.ok ? parsedResult.message : null;

  const saveBlocked =
    liveError !== null ||
    filesInvalid ||
    !(advanced ? splitSkillMd(rawText)?.bodyMd.trim() : form.body.trim()) ||
    (skillId !== undefined && (!parsedResult.ok || parsedResult.value.id !== skillId));

  async function handleSave() {
    // Enter in a field submits too, so the gate is checked here as well as on the button.
    if (inFlight.current || saveBlocked) return;
    inFlight.current = true;
    setSaving(true);
    setServerError(null);
    const filesPayload = filesPayloadOf(files);
    // Save from whichever surface is active. Both flow through the same parser
    // on the server, which re-validates the manifest + the bundle.
    const skillMd = activeSkillMd;
    try {
      if (skillId === undefined) {
        await api.upsertSkill(skillMd, { defaultAttached, files: filesPayload });
      } else {
        await api.updateSkill(skillId, skillMd, {
          defaultAttached,
          files: filesPayload,
        });
      }
      onSaved();
    } catch (err) {
      setServerError(err instanceof Error ? err.message : String(err));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  if (loading) {
    return <AsyncState status="loading" skeleton="lines" loadingLabel="Loading skill" />;
  }

  // A skill that didn't load has no form: saving over it would write a blank skill.
  if (loadError !== null) {
    return (
      <Notice tone="danger" action={{ label: 'Try again', onClick: () => setLoadAttempt((n) => n + 1) }}>
        {loadError}
      </Notice>
    );
  }

  return (
    <Form onSubmit={() => void handleSave()}>
      {advanced ? (
        <RawEditor
          value={rawText}
          onChange={setRawText}
          parsed={parsedResult}
        />
      ) : (
        <FormFields
          form={form}
          setForm={setForm}
          readOnlyName={skillId !== undefined}
          connectorSuggestions={connectorSuggestions}
          addConnector={addConnector}
          removeConnector={removeConnector}
          liveError={form.name.trim() || form.description.trim() ? liveError : null}
        />
      )}

      <Disclosure summary="Advanced" open={optionsOpen} onOpenChange={setOptionsOpen}>
        <Stack gap="md">
          {/* Advanced toggle — demotes the raw SKILL.md editor to an opt-in escape
              hatch (TASK-133). Form is the default surface. */}
          <Checkbox
            id="advanced-raw"
            label="Advanced — edit raw SKILL.md"
            description="Edit the underlying file directly. Changes stay in sync with the form."
            checked={advanced}
            onChange={toggleAdvanced}
          />

          <Checkbox
            id="default-attached"
            label="Available to all my agents by default"
            description="Adds this skill to every agent at session start, without per-agent setup."
            checked={defaultAttached}
            disabled={!canBeDefault}
            onChange={setDefaultAttached}
          />

          <Divider />

          {/* Additional files — the extra (non-SKILL.md) files shipped alongside the
              manifest. Contents render in text-only controls (Input/Textarea);
              never via dangerouslySetInnerHTML. */}
          <Stack gap="sm">
            <Inline gap="none" justify="between">
              <Stack gap="xs">
                <Text role="body-strong">Additional files</Text>
                <Text role="meta">
                  Extra files packaged with this skill (scripts, references). The
                  skill instructions are authored above. Up to 16 files, 512 KiB total.
                </Text>
              </Stack>
              <AxButton size="sm" icon={Plus} onClick={addFile} disabled={files.length >= 16}>
                Add file
              </AxButton>
            </Inline>

            {files.length === 0 ? (
              <Text role="meta">No extra files. This is a single-file (SKILL.md-only) skill.</Text>
            ) : (
              <Stack gap="md">
                {files.map((f, idx) => {
                  const hint = fileHints[idx];
                  return (
                    <InsetBlock key={idx}>
                      <Stack gap="sm">
                        <TextField
                          label={`Bundle file path ${idx + 1}`}
                          hideLabel
                          code
                          placeholder="scripts/run.py"
                          value={f.path}
                          error={hint ?? undefined}
                          onChange={(v) => setFilePath(idx, v)}
                          action={{
                            label: `Remove bundle file ${f.path || idx + 1}`,
                            icon: Trash2,
                            onClick: () => removeFile(idx),
                          }}
                        />
                        <TextArea
                          label={`Bundle file contents ${idx + 1}`}
                          hideLabel
                          code
                          rows={5}
                          placeholder="File contents…"
                          value={f.contents}
                          onChange={(v) => setFileContents(idx, v)}
                        />
                      </Stack>
                    </InsetBlock>
                  );
                })}
              </Stack>
            )}
          </Stack>
        </Stack>
      </Disclosure>

      {serverError && (
        <Notice tone="danger">{serverError}</Notice>
      )}

      {skillId === undefined ? (
        <FormActions submitLabel="Create skill" busy={saving} disabled={saveBlocked} onCancel={onCancel} />
      ) : (
        <SaveBar
          dirty={dirty}
          busy={saving}
          disabled={saveBlocked}
          // The loaded skill back, and no error from a save of the draft that just went.
          onDiscard={() => {
            show(loaded);
            setServerError(null);
          }}
        />
      )}
    </Form>
  );
}

// ── Form fields surface ────────────────────────────────────────────────────

interface FormFieldsProps {
  readOnlyName: boolean;
  form: SkillFormState;
  setForm: React.Dispatch<React.SetStateAction<SkillFormState>>;
  connectorSuggestions: string[];
  addConnector: (id: string) => void;
  removeConnector: (id: string) => void;
  liveError: string | null;
}

function FormFields({
  readOnlyName,
  form,
  setForm,
  connectorSuggestions,
  addConnector,
  removeConnector,
  liveError,
}: FormFieldsProps) {
  return (
    <Stack gap="lg">
      <TextField
        id="skill-name"
        label="Name"
        placeholder="my-skill"
        value={form.name}
        readOnly={readOnlyName}
        invalid={!/^[a-z0-9][a-z0-9-]*$/.test(form.name) && form.name.length > 0}
        description={readOnlyName ? 'The name identifies this skill and cannot be changed.' : 'Lowercase letters, numbers, and dashes.'}
        onChange={(v) => setForm((f) => ({ ...f, name: v }))}
      />

      <TextField
        id="skill-description"
        label="Description"
        placeholder="Short description of what this skill does."
        value={form.description}
        description="One line (≤240 chars). The model reads this to decide when to use the skill."
        onChange={(v) => setForm((f) => ({ ...f, description: v }))}
      />

      <TextArea
        id="skill-instructions"
        label="Instructions"
        rows={6}
        placeholder="Describe what the agent should do, step by step."
        value={form.body}
        onChange={(v) => setForm((f) => ({ ...f, body: v }))}
      />

      <Stack gap="sm">
        {/* Names the chips and the picker together, no one control: text, not a label. */}
        <Text role="body-strong">Connectors · optional</Text>
        {form.connectors.length > 0 && (
          <Inline gap="xs" wrap>
            {form.connectors.map((c) => (
              <Inline key={c} gap="xs">
                <StatusBadge tone="neutral">{c}</StatusBadge>
                <IconButton
                  label={`Remove connector ${c}`}
                  icon={X}
                  intent="quiet"
                  size="sm"
                  onClick={() => removeConnector(c)}
                />
              </Inline>
            ))}
          </Inline>
        )}
        {/* An action picker: it stays empty, and a pick adds that connector (only a pick: arrowing adds nothing). */}
        <Combobox
          label="Add a connector"
          hideLabel
          value={null}
          placeholder="Add connector"
          searchLabel="Search or type a connector id…"
          emptyText="No connectors found."
          options={connectorSuggestions.length > 0
            ? [{ label: 'Your connectors', options: connectorSuggestions.map((id) => ({ value: id, label: id })) }]
            : []}
          custom={(q) => (form.connectors.includes(q) ? null : `Add “${q}”`)}
          onChange={addConnector}
          description="Choose any services this skill needs. Their existing permissions still apply."
        />
      </Stack>

      {liveError !== null && (
        <Notice tone="danger">{liveError}</Notice>
      )}
    </Stack>
  );
}

// ── Raw editor surface (the opt-in escape hatch) ────────────────────────────

interface RawEditorProps {
  value: string;
  onChange: (v: string) => void;
  parsed:
    | { ok: true; value: { id: string; description: string; connectors: string[] } }
    | { ok: false; code: string; message: string };
}

function RawEditor({ value, onChange, parsed }: RawEditorProps) {
  // (D8) Same here — the code prefix belongs in the console, not on the field.
  const liveError = !parsed.ok ? parsed.message : null;
  return (
    <Grid columns={2} gap="md">
      <Stack gap="xs">
        {/* The visible heading; the box's own (hidden) label names it. */}
        <Text role="caption">SKILL.md</Text>
        <TextArea label="Raw SKILL.md" hideLabel code rows={18} value={value} onChange={onChange} />
      </Stack>
      <Stack gap="sm">
        <Text role="caption">Parsed preview</Text>
        {parsed.ok ? (
          <InsetBlock>
            <KeyValueList
              layout="stacked"
              items={[
                { label: 'Name', value: <Text role="code" inline>{parsed.value.id}</Text> },
                { label: 'Description', value: parsed.value.description },
                {
                  label: 'Connectors',
                  value:
                    parsed.value.connectors.length === 0 ? (
                      <Text role="meta" inline>none</Text>
                    ) : (
                      <Inline gap="xs" wrap>
                        {parsed.value.connectors.map((c) => (
                          <StatusBadge key={c} tone="neutral">{c}</StatusBadge>
                        ))}
                      </Inline>
                    ),
                },
              ]}
            />
          </InsetBlock>
        ) : (
          <Notice tone="danger">{liveError}</Notice>
        )}
      </Stack>
    </Grid>
  );
}
