/**
 * LegacyConnectorEditDialog: the general connector editor, for a connector
 * with no MCP server (allowed hosts, keys, a package, services). TASK-128,
 * settings-unified epic. Admin-only since slice 2a. Admin › Connectors opens
 * it for a new connector ("New connector" → "Services, APIs or command-line
 * tools", TASK-1239; or "Set it up" on a request with no MCP server, slice
 * 2c) and to edit one. MCP servers use `RemoteMcpConnectorForm` (#833). It
 * reads and writes through `/admin/connectors`.
 *
 * MECHANISM-FIRST. A segmented picker at the top — MCP server / Direct API /
 * Command-line tool — reshapes the visible fields (the old "Advanced — how it
 * connects" disclosure is GONE). The form logic lives in `lib/connector-form`,
 * the one source of truth (invariant #4):
 *   - MCP server   → an http url + secrets (headers).
 *   - Direct API   → allowed hosts + key(s) (proxy-injected).
 *   - Command-line → an npm/pypi package + allowed hosts + env secrets.
 * The backing-mechanism vocabulary (transport / url / packages) never
 * becomes a first-class field — it is assembled into the opaque `capabilities`
 * spec on submit (invariant #1).
 *
 * Credential slots are STRUCTURED rows (description + machine name), not a
 * comma-string; they map to the per-slot credential refs (keyed by the connector
 * id — each connector owns its own key, no share-by-service).
 *
 * SECURITY (invariant #5): EVERY field is browser-supplied and UNTRUSTED — hosts,
 * URLs, package names, credential SLOT NAMES (never values). They flow to the
 * owner-scoped `/admin/connectors` routes, which force the owner from the session
 * and validate the opaque `capabilities` against the canonical schema
 * server-side; nothing here is trusted. The Command-line path declares an
 * egress+exec surface (a public-registry package the sandbox may run) — its reach
 * is still gated by the same server-side capability validation + the sandbox's
 * allowedHosts egress lock. Untrusted text renders through React text nodes
 * (auto-escaped), never raw HTML.
 *
 * shadcn primitives + semantic tokens only (invariant #6).
 */
import { useEffect, useRef, useState } from 'react';
import { X, ChevronDown } from 'lucide-react';
import type { ComposeAddition, ComposeDrop, ComposeInvalid } from '@ax/skills-parser';
import {
  getConnector,
  createConnector,
  patchConnector,
  isToolPermissionsResetFailure,
  TOOL_PERMISSIONS_RESET_FAILED_MESSAGE,
  isOwnerOnlyChange,
  OWNER_ONLY_CHANGE_MESSAGE,
  isConnectorIdTaken,
  isReservedCredentialNameRefusal,
  isConnectorSignOutFailure,
  CONNECTOR_SIGN_OUT_FAILED_MESSAGE,
  CONNECTOR_ID_TAKEN_MESSAGE,
  CONNECTOR_ID_TAKEN_REQUEST_MESSAGE,
  type Connector,
  type ConnectorPrefill,
  type ConnectorSummary,
  type ConnectorKeyMode,
  type ConnectorWriteBase,
  pinImages,
  type ServiceDescriptor,
} from '@/lib/connectors';
import { HTTP_FAILED, isConfirmedRefusal, userFacingMessage } from '@/lib/http';
import {
  emptyConnectorForm,
  emptySlotRow,
  emptyServiceRow,
  formFromConnector,
  capabilitiesFromForm,
  endpointChangedServers,
  pointsSomewhereNew,
  applyComposeToForm,
  composeErrorMessage,
  applyPinResults,
  servicesProblem,
  summaryToForm,
  connectorIdFromName,
  splitList,
  STARTER_SERVICE_EXAMPLES,
  type ConnectorFormState,
  type Mechanism,
  type PackageRegistry,
} from '@/lib/connector-form';
import {
  setDestinationCredential,
  refForDestination,
} from '@/lib/credentials';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  AsyncState,
  Card,
  Combobox,
  Fieldset,
  Form,
  FormActions,
  Inline,
  InsetBlock,
  Notice,
  RadioGroup,
  Select,
  Stack,
  Switch,
  Text,
  TextArea,
  TextField,
} from '@project-ax/ui';
import { ConnectorAccessNotice } from '@/components/credentials/ConnectorAccessNotice';
import { RequestLeftOutNotice } from './RequestLeftOutNotice';
import { discoverOAuthHosts } from '@/lib/connectors-oauth';
import {
  OAUTH_CLIENT_SECRET_SLOT,
} from '@/lib/connector-credential-slots';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';

export interface ConnectorEditDialogProps {
  /** `'new'` opens a blank create form; a summary opens an edit form prefilled
   *  from the full connector. */
  target: ConnectorSummary | 'new';
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after a successful create/update so the caller can refresh + close. */
  onSaved: () => void;
  /**
   * Slice 2c — "Set it up" from Admin › Connectors › Awaiting approval: a
   * `'new'` target starts from this request instead of blank, under the
   * requested id (creating it is what clears the request). Agent-written and
   * untrusted; the admin reviews every field and makes the key choice.
   */
  prefill?: ConnectorPrefill;
}

/** Per-mechanism "what the secrets are" label (truthful per the design). */
function secretsLabel(form: ConnectorFormState): string {
  if (form.mechanism === 'mcp') return 'Secrets (headers)';
  if (form.mechanism === 'cli') return 'Secrets (env vars)';
  return 'API key(s)';
}

const MECHANISM_OPTIONS: { value: Mechanism; label: string }[] = [
  { value: 'mcp', label: 'MCP server' },
  { value: 'direct-api', label: 'Direct API' },
  { value: 'cli', label: 'Command-line tool' },
];

// --- service-row (de)serialization (TASK-154) -------------------------------
// The descriptor's `ports` (number[]) / `env` (record) / `writablePaths`
// (string[]) edit as plain text in the form, so the author types comfortably;
// we parse back to the descriptor shape. The store re-validates everything
// against the canonical schema, so loose parsing here is fine — it never widens
// what crosses (an out-of-range port / non-absolute path is rejected server-side
// and at the wire).

const portsToText = (ports: number[]): string => ports.join(', ');
const textToPorts = (s: string): number[] =>
  s
    .split(',')
    .map((x) => Number.parseInt(x.trim(), 10))
    .filter((n) => Number.isInteger(n));

const envToText = (env: Record<string, string>): string =>
  Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
const textToEnv = (s: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const line of s.split('\n')) {
    const t = line.trim();
    if (t.length === 0) continue;
    const eq = t.indexOf('=');
    if (eq === -1) out[t] = '';
    else out[t.slice(0, eq).trim()] = t.slice(eq + 1);
  }
  return out;
};

const pathsToText = (paths: string[]): string => paths.join(', ');
const textToPaths = (s: string): string[] =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

/** Whether an image string is digest-pinned (mirrors the descriptor regex). The
 *  UI flags an un-pinned image inline so the author pins it before save (I8). */
const isDigestPinned = (image: string): boolean =>
  /.+@sha256:[0-9a-f]{64}$/.test(image.trim());

const NO_PROFILE = '__none__';

/**
 * The Services ("service bundle") section — declare dev services a connector
 * brings alongside the sandbox (a database, a cache, …). Paste a
 * docker-compose.yml to translate (curated: host mounts / privileged / cap_add /
 * network_mode:host / socket mounts are DROPPED and reported, un-pinned images
 * flagged, and the folders well-known images write are ADDED and reported) or
 * add/edit services by hand. Composes shadcn `Card` / `Alert` /
 * `Button` / `Input` / `Label` / `Textarea` + semantic tokens (invariant #6).
 */
function ServicesSection({
  form,
  setForm,
}: {
  form: ConnectorFormState;
  setForm: (next: ConnectorFormState | ((prev: ConnectorFormState) => ConnectorFormState)) => void;
}) {
  const services = form.services;
  // A hand edit that empties the list is "nothing declared", not "an empty import".
  const onChange = (next: ServiceDescriptor[]) =>
    setForm((f) => ({
      ...f,
      services: next,
      ...(next.length === 0 ? { composePasted: false } : {}),
    }));
  // Newest translation wins: a slower pin result from an older one is dropped.
  const seq = useRef(0);
  const [compose, setCompose] = useState('');
  const [drops, setDrops] = useState<ComposeDrop[]>([]);
  const [added, setAdded] = useState<ComposeAddition[]>([]);
  const [invalid, setInvalid] = useState<ComposeInvalid[]>([]);
  const [profiles, setProfiles] = useState<string[]>([]);
  const [composeError, setComposeError] = useState<string | null>(null);
  const [pinErrors, setPinErrors] = useState<Record<string, string>>({});
  const [pinning, setPinning] = useState(false);
  const needsGroup =
    profiles.length > 0 && form.composeProfile === null && services.length === 0;
  // What the group picker shows; null while a group still has to be picked.
  const chosenGroup = form.composeProfile ?? (needsGroup ? null : NO_PROFILE);

  // Look up the exact version of every image still written as a tag. Results
  // merge onto the LATEST form (never a stale snapshot), and only if no newer
  // translation has started since.
  const pinDrafts = async (from: ConnectorFormState, id: number) => {
    if (from.drafts.length === 0) return;
    setPinning(true);
    try {
      const results = await pinImages([...new Set(from.drafts.map((d) => d.image))]);
      if (id !== seq.current) return;
      setPinErrors(applyPinResults(from, results).errors);
      setForm((prev) => applyPinResults(prev, results).form);
    } catch (e) {
      if (id !== seq.current) return;
      const status = (e as { status?: number } | null)?.status;
      const msg =
        status === 401 || status === 403
          ? 'Your session expired, or your account can’t do this. Sign in again and try once more.'
          : 'We couldn’t look up this image. The name may be misspelled or private, or the registry may be down. Try again, and if it keeps failing, check the name.';
      setPinErrors(Object.fromEntries(from.drafts.map((d) => [d.name, msg])));
    } finally {
      if (id === seq.current) setPinning(false);
    }
  };

  // `fresh`: a new paste (the "Add services" button), the only time a
  // one-group file gets its group picked for them. A pick from the group menu
  // is never second-guessed, "Services that aren’t in a group" included (A8a).
  const translate = (profile: string | null, fresh = false) => {
    const id = ++seq.current;
    setComposeError(null);
    setPinErrors({});
    setPinning(false);
    // Translating REPLACES the imported services; the mode and other fields stay.
    const result = applyComposeToForm(form, compose, profile);
    if (!result.ok) {
      setComposeError(composeErrorMessage(result.error));
      setDrops([]);
      setAdded([]);
      setInvalid([]);
      return;
    }
    // Exactly one group in the file: pick it for them.
    if (fresh && profile === null && result.profiles.length === 1) {
      seq.current--;
      translate(result.profiles[0]!);
      return;
    }
    setForm((prev) => ({
      ...prev,
      services: result.form.services,
      composeProfile: result.form.composeProfile,
      pinned: result.form.pinned,
      drafts: result.form.drafts,
      composeOrder: result.form.composeOrder,
      appServices: result.form.appServices,
      composePasted: true,
    }));
    setDrops(result.drops);
    setAdded(result.added);
    // Tag-only images are handled by pinning; what's left here is a real problem.
    setInvalid(result.invalid.filter((iv) => iv.draft === undefined));
    setProfiles(result.profiles);
    void pinDrafts(result.form, id);
  };

  const updateService = (i: number, patch: Partial<ServiceDescriptor>) =>
    onChange(services.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));
  const removeService = (i: number) =>
    onChange(services.filter((_, idx) => idx !== i));

  return (
    <Card>
      <Stack gap="lg">
      <Stack gap="xs">
        <Text role="body-strong">Services</Text>
        <Text role="meta">Make this a service bundle — declare a database, cache, or other service
          your assistant gets running alongside its sandbox. Paste a Compose file
          to start, or add one by hand.</Text>
      </Stack>
      <Stack gap="md">
        {/* Compose paste → curated translate. */}
        <Stack gap="sm">
          <TextArea
            id="connector-compose"
            label="Paste a docker-compose.yml (optional)"
            rows={4}
            code
            placeholder={'services:\n  db:\n    image: postgres@sha256:...\n    ports: ["5432:5432"]'}
            value={compose}
            onChange={setCompose}
            description="We read it and pick out the services. We don’t run anything. Anything that can’t safely cross into the sandbox gets dropped, and we’ll tell you what."
          />
          <Inline justify="end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => translate(form.composeProfile, true)}
              disabled={compose.trim().length === 0}
            >
              Add services from this file
            </Button>
          </Inline>
        </Stack>

        {composeError && (
          <Notice tone="danger">{composeError}</Notice>
        )}

        {profiles.length > 0 && (
          // A pick re-reads the file: it replaces the services below (edits to them are lost) and pins again. So not a
          // native select, which commits on ArrowDown while closed in some browsers: arrowing only highlights here,
          // and picking the group already chosen does nothing.
          <Combobox
            id="connector-compose-profile"
            label="Which set of services should we bring in?"
            value={chosenGroup}
            onChange={(v) => {
              if (v !== chosenGroup) translate(v === NO_PROFILE ? null : v);
            }}
            placeholder="Choose a group…"
            searchLabel="Search groups"
            emptyText="No group matches."
            options={[
              { value: NO_PROFILE, label: 'Services that aren’t in a group' },
              ...profiles.map((p) => ({ value: p, label: p })),
            ]}
            description="Your file puts some services into named groups (Compose calls them “profiles”). Choosing a different one replaces the list below."
          />
        )}

        <InsetBlock>
          <Switch
            id="connector-services-on-demand"
            label="Start only when needed"
            description="Off: they start with every sandbox (up to 8). On: they start together, only when the agent asks (up to 16)."
            checked={form.servicesMode === 'on-demand'}
            onChange={(on) =>
              setForm((f) => ({ ...f, servicesMode: on ? 'on-demand' : 'always' }))
            }
          />
        </InsetBlock>

        {needsGroup && (
          <Notice tone="info" title="Pick a group to bring in services">
            Every service in your file belongs to a group, so none start by
            default. Choose a group above and we’ll add its services.
          </Notice>
        )}

        {pinning && (
          <AsyncState status="loading" skeleton="lines" loadingLabel="Looking up exact versions" />
        )}

        {Object.keys(form.pinned).length > 0 && (
          <Notice tone="info" title="We locked these to exact versions">
            <>
              <p className="mb-1">
                A name like <span className="font-mono">redis:7</span> can change
                over time, so we saved the exact version instead:
              </p>
              <ul className="list-disc pl-5">
                {Object.entries(form.pinned).map(([tag, ref]) => (
                  <li key={tag}>
                    <span className="font-mono">{tag}</span> →{' '}
                    <span className="font-mono break-all">{ref}</span>
                  </li>
                ))}
              </ul>
            </>
          </Notice>
        )}

        {form.drafts.length > 0 && !pinning && (
          <Notice
            tone="danger"
            title="We couldn’t lock a few images to an exact version"
            action={{ label: 'Try again', onClick: () => void pinDrafts(form, seq.current) }}
          >
            <>
              <ul className="list-disc pl-5">
                {form.drafts.map((d) => (
                  <li key={d.name}>
                    <span className="font-mono">{d.name}</span> ({d.image}):{' '}
                    {pinErrors[d.name] ?? 'we haven’t looked this one up yet'}
                  </li>
                ))}
              </ul>
            </>
          </Notice>
        )}

        {form.appServices.length > 0 && (
          <Notice tone="info" title="We skipped services that run your own code">
            Skipped: {form.appServices.map((a) => a.service).join(', ')}. They use
            your own code, so we didn’t save them as services. The agent can run
            them inside its sandbox instead.
          </Notice>
        )}

        {/* TASK-1241 — what we added because a known image writes there. */}
        {added.length > 0 && (
          <Notice tone="info" title="We added folders these services need">
            <Stack gap="sm">
              <Text role="meta">
                Services run on a read-only disk here, so every folder a service
                writes to has to be listed. We know what these images need, so we
                added it. Each folder starts empty and goes away with the sandbox.
              </Text>
              {added.map((a) => (
                <Stack key={a.service} gap="xs">
                  <Text role="body-strong">{a.service}</Text>
                  {a.writablePaths.map((path) => (
                    <Text key={path} role="code">
                      {path}
                    </Text>
                  ))}
                  {Object.entries(a.env ?? {}).map(([k, v]) => (
                    <Text key={k} role="code">
                      {`${k}=${v}`}
                    </Text>
                  ))}
                  <Text role="caption">{a.why}</Text>
                </Stack>
              ))}
            </Stack>
          </Notice>
        )}

        {/* I10 — what we removed because it can’t cross into the sandbox. */}
        {drops.length > 0 && (
          <Notice tone="warning" title="We removed a few things">
            <>
              <p className="mb-1">
                These can’t cross into the sandbox — they’re how a container breaks
                out of one, so we left them behind:
              </p>
              <ul className="list-disc pl-5">
                {drops.map((d, i) => (
                  <li key={i}>
                    <span className="font-mono">{d.field}</span> on{' '}
                    <span className="font-mono">{d.service}</span>
                    {d.value ? <span className="text-muted-foreground"> ({d.value})</span> : null}
                  </li>
                ))}
              </ul>
            </>
          </Notice>
        )}

        {/* I8 — un-pinned images (and other un-translatable services). */}
        {invalid.length > 0 && (
          <Notice tone="danger" title="A few services need a fix">
            <>
              <ul className="list-disc pl-5">
                {invalid.map((iv, i) => (
                  <li key={i}>
                    <span className="font-mono">{iv.name}</span>: {iv.reason}
                  </li>
                ))}
              </ul>
            </>
          </Notice>
        )}

        {/* Declared service rows. */}
        {services.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No services declared — this connector adds reach, not a running service.
          </p>
        ) : (
          services.map((svc, i) => (
            <InsetBlock key={i}>
<Stack gap="sm">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">
                  Service {i + 1}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove service ${i + 1}`}
                  onClick={() => removeService(i)}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
              <TextField
                id={`svc-name-${i}`}
                label="Name"
                code
                placeholder="e.g. db"
                value={svc.name}
                onChange={(v) => updateService(i, { name: v })}
              />
              <TextField
                id={`svc-image-${i}`}
                label="Image (exact version)"
                code
                placeholder="e.g. postgres@sha256:…"
                value={svc.image}
                onChange={(v) => updateService(i, { image: v })}
                error={
                  svc.image.trim().length > 0 && !isDigestPinned(svc.image)
                    ? 'This image needs an exact version. Pin it to an immutable digest (…@sha256:<64 hex>) — a floating tag can change under us.'
                    : undefined
                }
              />
              <TextField
                id={`svc-ports-${i}`}
                label="Ports (comma-separated)"
                code
                placeholder="e.g. 5432"
                value={portsToText(svc.ports)}
                onChange={(v) => updateService(i, { ports: textToPorts(v) })}
              />
              <TextArea
                id={`svc-env-${i}`}
                label="Environment (one KEY=value per line)"
                rows={2}
                code
                placeholder="POSTGRES_PASSWORD=…"
                value={envToText(svc.env)}
                onChange={(v) => updateService(i, { env: textToEnv(v) })}
              />
              <TextField
                id={`svc-paths-${i}`}
                label="Writable paths (comma-separated, absolute)"
                code
                placeholder="/var/lib/postgresql/data"
                value={pathsToText(svc.writablePaths)}
                onChange={(v) => updateService(i, { writablePaths: textToPaths(v) })}
              />
            </Stack>
</InsetBlock>
          ))
        )}

        {/* TASK-159 — proven starter examples (NOT an exhaustive list). One click
            drops the descriptor (digest-pinned image + the writable paths it needs)
            into a new row. Each service sidecar inherits the runner's locked posture
            (read-only root filesystem), so it must declare a writable path for every
            dir the image scribbles into — data dir, /tmp, caches. Bring your own
            with the Compose paste above; these are just a running start. */}
        <InsetBlock>
<Stack gap="sm">
          <Stack gap="xs">
            <Text role="body-strong">Start from an example</Text>
            <Text role="caption">
              A couple of services we’ve proven on a real cluster — examples, not an
              exhaustive list. Each one already declares the writable paths it needs.
            </Text>
          </Stack>
          <div className="flex flex-wrap gap-2">
            {STARTER_SERVICE_EXAMPLES.map((ex) => (
              <Button
                key={ex.label}
                type="button"
                variant="outline"
                size="sm"
                title={ex.description}
                onClick={() =>
                  // Deep-copy so two clicks of the same chip don't alias the
                  // shared constant's nested arrays/record across form rows.
                  onChange([
                    ...services,
                    {
                      ...ex.service,
                      ports: [...ex.service.ports],
                      env: { ...ex.service.env },
                      writablePaths: [...ex.service.writablePaths],
                    },
                  ])
                }
              >
                {ex.label}
              </Button>
            ))}
          </div>
        </Stack>
</InsetBlock>

        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onChange([...services, emptyServiceRow()])}
          >
            Add service
          </Button>
        </div>
      </Stack>
    </Stack>
    </Card>
  );
}

/** An edit saved the connector, then the client secret write failed (TASK-887:
 *  edits write the connector first). */
const CLIENT_SECRET_AFTER_SAVE_FAILED_MESSAGE =
  'We saved the connector, but couldn’t save the client secret. Try saving again.';

export function LegacyConnectorEditDialog({
  target,
  open,
  onOpenChange,
  onSaved,
  connector,
  prefill,
}: ConnectorEditDialogProps & { connector?: Connector }) {
  // Slice 2c — opened by "Set it up": approval is a create.
  const fromRequest = target === 'new' && prefill !== undefined;
  const [form, setForm] = useState<ConnectorFormState>(() =>
    connector ? formFromConnector(connector) : emptyConnectorForm(),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // TASK-887 — what the server holds once a save's PATCH has landed. A later
  // save in this same open editor (a retry after the client secret write failed)
  // is compared with it, not with the connector as loaded: the server judges
  // that PATCH against what it holds. Cleared when the form reloads.
  const [savedCapabilities, setSavedCapabilities] = useState<Connector['capabilities'] | null>(null);
  const [hostDiscovery, setHostDiscovery] = useState<{
    url: string;
    status: 'loading' | 'ready' | 'error';
    hosts: string[];
  } | null>(null);
  const [discoveryRetry, setDiscoveryRetry] = useState(0);
  const discoveryUrl = open && form.mechanism === 'mcp' ? form.url.trim() : '';
  const validDiscoveryUrl = (() => {
    try {
      const url = new URL(discoveryUrl);
      return url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.port;
    } catch { return false; }
  })();
  const currentDiscovery = hostDiscovery?.url === discoveryUrl ? hostDiscovery : null;
  const discoveringHosts = validDiscoveryUrl && (!currentDiscovery || currentDiscovery.status === 'loading');
  const discoveredHosts = validDiscoveryUrl && currentDiscovery?.status === 'ready'
    ? currentDiscovery.hosts : [];

  useEffect(() => {
    if (!validDiscoveryUrl) { setHostDiscovery(null); return; }
    let cancelled = false;
    const controller = new AbortController();
    setHostDiscovery({ url: discoveryUrl, status: 'loading', hosts: [] });
    const timer = setTimeout(() => {
      discoverOAuthHosts(discoveryUrl, controller.signal).then(({ hosts }) => {
        if (!cancelled) setHostDiscovery({ url: discoveryUrl, status: 'ready', hosts });
      }).catch(() => {
        if (!cancelled) setHostDiscovery({ url: discoveryUrl, status: 'error', hosts: [] });
      });
    }, 500);
    return () => { cancelled = true; clearTimeout(timer); controller.abort(); };
  }, [discoveryUrl, validDiscoveryUrl, discoveryRetry]);
  /**
   * Per-row client_secret values (keyed by row index). These are LOCAL state —
   * they are NEVER stored on CredentialSlotRow, NEVER flow into capabilitiesFromForm,
   * and NEVER land on the connector record. On save they are written to the vault
   * and only the resulting ref (`clientSecretRef`) is placed on the slot row.
   */
  const [oauthClientSecrets, setOauthClientSecrets] = useState<
    Record<number, string>
  >({});

  // Slice 2a: only admins define connectors, and this editor opens only from
  // Admin › Connectors, so every read and write is the admin bundle. (The
  // `/settings/connectors` write routes are gone.)
  const base: ConnectorWriteBase = '/admin/connectors';

  // The shared wrapper supplies the full connector before mounting this editor.
  // Initialize synchronously from it so Save never serializes summary-only data.
  // Standalone callers retain the original loading path.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(null);
    setBusy(false);
    setOauthClientSecrets({});
    setSavedCapabilities(null);
    if (connector) {
      setForm(formFromConnector(connector));
      return;
    }
    if (target === 'new') {
      setForm(emptyConnectorForm());
      return;
    }
    setForm({ ...emptyConnectorForm(), ...summaryToForm(target) });
    getConnector(target.id, base)
      .then((full) => {
        if (!cancelled) setForm(formFromConnector(full));
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [open, target, base, connector]);

  // TASK-758 — a saved server that keeps its name but gets a new URL
  // loses its tool permissions on save (the server resets them to
  // Ask first), so say so before Save. Compared on what Save would actually
  // send, against what was loaded (or, once a save's PATCH has landed, what it
  // saved — TASK-887); a new connector has nothing to lose.
  const endpointChanged =
    target !== 'new' &&
    endpointChangedServers(
      (savedCapabilities ?? form.baseCapabilities).mcpServers,
      capabilitiesFromForm(form).mcpServers,
    ).length > 0;

  // TASK-887 — an edit that points the connector somewhere new (a new site, a
  // re-pointed key) signs everyone out of it; the server does that inside the
  // save. Compared on what Save would actually send (discovered hosts merged
  // in), against what was loaded. A create has nobody to sign out.
  const retargeted =
    target !== 'new' &&
    pointsSomewhereNew(
      {
        id: form.connectorId,
        keyMode: form.keyMode,
        capabilities: savedCapabilities ?? form.baseCapabilities,
      },
      {
        id: form.connectorId,
        keyMode: form.keyMode,
        capabilities: capabilitiesFromForm({
          ...form,
          allowedHosts: [...new Set([...splitList(form.allowedHosts), ...discoveredHosts])].join(', '),
        }),
      },
    );
  const signsInWithOAuth = capabilitiesFromForm(form).credentials.some((c) => c.kind === 'oauth');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || discoveringHosts) return;
    if (!form.name.trim()) {
      setError('Give this connector a service name first.');
      return;
    }
    const servicesIssue = servicesProblem(form);
    if (servicesIssue) {
      setError(servicesIssue);
      return;
    }
    const connectorId = form.connectorId || connectorIdFromName(form.name);
    setBusy(true);
    setError(null);

    // --- oauth client_secret persistence ------------------------------------
    // For each oauth slot with a newly-typed client_secret, the vault ref is
    // deterministic (`refForDestination`), so the connector body can name it
    // before the secret is written. The raw secret MUST NOT flow into
    // capabilitiesFromForm — only the ref.
    //
    // ORDER (TASK-887). An EDIT writes the connector first and the secret
    // after: the server may clear the client secret inside the PATCH when the
    // edit points the connector somewhere new, so a secret written earlier
    // would be wiped, and a refused PATCH must write nothing. A CREATE still
    // writes the secret first (M3): an orphaned secret after a failed create is
    // harmless and self-healing on re-save, whereas the reverse order would
    // leave the connector pointing at a missing ref.
    //
    // NOTE: the secret is always stored at the workspace (global), so anyone
    // who signs in can use it. Nothing is stored per person (slice 5).
    const secretDestination = {
      kind: 'account' as const,
      service: connectorId,
      slot: OAUTH_CLIENT_SECRET_SLOT,
    };
    const typedSecrets: string[] = [];
    const slotPatches: Record<number, { clientSecretRef: string }> = {};
    for (const [idxStr, secret] of Object.entries(oauthClientSecrets)) {
      const idx = Number(idxStr);
      const row = form.credentialSlots[idx];
      if (!row || row.kind !== 'oauth' || !secret.trim()) continue;
      typedSecrets.push(secret);
      slotPatches[idx] = { clientSecretRef: refForDestination(secretDestination) };
    }
    const writeClientSecrets = async () => {
      for (const payload of typedSecrets) {
        await setDestinationCredential({
          destination: secretDestination,
          slot: { kind: 'api-key' },
          scope: { scope: 'global', ownerId: null },
          payload,
        });
      }
    };
    if (target === 'new') {
      try {
        await writeClientSecrets();
      } catch (err) {
        setError(
          `Failed to save OAuth client secret: ${err instanceof Error ? err.message : String(err)}`,
        );
        setBusy(false);
        return;
      }
    }
    // Build capabilities from the slot list that now carries clientSecretRefs (not raw
    // secrets). The raw secrets are in oauthClientSecrets (local state only) and never
    // reach the connector body.
    const formWithSecretRefs: ConnectorFormState = {
      ...form,
      credentialSlots: form.credentialSlots.map((row, idx) =>
        slotPatches[idx] ? { ...row, ...slotPatches[idx] } : row,
      ),
      allowedHosts: [...new Set([...splitList(form.allowedHosts), ...discoveredHosts])].join(', '),
    };

    const body = {
      connectorId,
      name: form.name.trim(),
      description: form.description,
      usageNote: form.usageNote,
      keyMode: form.keyMode,
      capabilities: capabilitiesFromForm(formWithSecretRefs),
    };
    try {
      if (target === 'new') {
        await createConnector(body, base);
      } else {
        const saved = await patchConnector(target.id, body, base);
        setSavedCapabilities(saved.capabilities);
        try {
          await writeClientSecrets();
        } catch (err) {
          // The connector is saved; only the secret is missing. Stay open —
          // the typed secret is still in the field, and Save writes it. When
          // the server answered about the secret itself, say why too; a server
          // error says nothing about it and would contradict "Try saving again".
          // Nor does a refusal with no words of its own: its fallback sentence
          // says the server couldn't be reached, which it was.
          const reason = isConfirmedRefusal(err)
            ? userFacingMessage(err, 'connector-editor')
            : '';
          setError(
            reason && reason !== HTTP_FAILED
              ? `${CLIENT_SECRET_AFTER_SAVE_FAILED_MESSAGE} ${reason}`
              : CLIENT_SECRET_AFTER_SAVE_FAILED_MESSAGE,
          );
          return;
        }
      }
      onSaved();
    } catch (err) {
      setError(
        isConnectorSignOutFailure(err)
          ? CONNECTOR_SIGN_OUT_FAILED_MESSAGE
          : isToolPermissionsResetFailure(err)
            ? TOOL_PERMISSIONS_RESET_FAILED_MESSAGE
            : isOwnerOnlyChange(err)
              ? OWNER_ONLY_CHANGE_MESSAGE
              : isConnectorIdTaken(err)
                ? fromRequest
                  ? CONNECTOR_ID_TAKEN_REQUEST_MESSAGE
                  : CONNECTOR_ID_TAKEN_MESSAGE
                : isReservedCredentialNameRefusal(err)
                  ? err.message
                  : "We couldn't save this connector. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  // --- structured credential-slot row helpers ------------------------------
  const addSlot = () =>
    setForm((f) => ({ ...f, credentialSlots: [...f.credentialSlots, emptySlotRow()] }));
  const removeSlot = (i: number) => {
    setForm((f) => ({
      ...f,
      credentialSlots: f.credentialSlots.filter((_, idx) => idx !== i),
    }));
    // Re-key oauthClientSecrets after removal: drop the removed index and shift
    // all higher indexes down by one so they stay in sync with the new row order.
    setOauthClientSecrets((prev) => {
      const next: Record<number, string> = {};
      for (const [k, v] of Object.entries(prev)) {
        const ki = Number(k);
        if (ki === i) continue; // dropped
        if (ki > i) next[ki - 1] = v; // shifted
        else next[ki] = v;
      }
      return next;
    });
  };
  const updateSlot = (i: number, patch: Partial<ConnectorFormState['credentialSlots'][number]>) =>
    setForm((f) => ({
      ...f,
      credentialSlots: f.credentialSlots.map((row, idx) =>
        idx === i ? { ...row, ...patch } : row,
      ),
    }));

  // TASK-887 — once an edit's PATCH has landed the connector has changed, even
  // if the secret write after it failed, so any way out refreshes the list
  // (the parent's onSaved also closes the dialog).
  const close = () => {
    if (savedCapabilities) onSaved();
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => (nextOpen ? onOpenChange(true) : close())}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {target === 'new' ? 'New connector' : `Edit ${form.name || 'connector'}`}
          </DialogTitle>
          <DialogDescription>
            Curate a service the workspace can connect to. Sharing makes it available to everyone’s agents.
          </DialogDescription>
        </DialogHeader>

        <Form onSubmit={(e) => void submit(e)}>
          {fromRequest && <RequestLeftOutNotice items={prefill?.leftOut ?? []} />}
          {/* Mechanism picker — leads the form, reshapes the fields below. */}
          <RadioGroup
            label="How it connects"
            appearance="segmented"
            value={form.mechanism}
            onChange={(mechanism) => setForm((f) => ({ ...f, mechanism }))}
            options={MECHANISM_OPTIONS}
          />

          <TextField
            id="connector-name"
            label="Service name"
            placeholder="e.g. Google Drive, Salesforce"
            value={form.name}
            onChange={(name) => setForm((f) => ({ ...f, name }))}
            required
          />

          <TextField
            id="connector-description"
            label="Description"
            placeholder="What this connects to"
            value={form.description}
            onChange={(description) => setForm((f) => ({ ...f, description }))}
          />

          <TextArea
            id="connector-usage"
            label="How to use it"
            rows={3}
            placeholder="A short note the assistant reads so it knows how to drive this service."
            value={form.usageNote}
            onChange={(usageNote) => setForm((f) => ({ ...f, usageNote }))}
          />

          {/* Whose key (keyMode). TASK-827 — fixed once the connector exists; the server refuses a change (400). */}
          <Select
            id="connector-keymode"
            label="Whose key"
            disabled={target !== 'new'}
            value={form.keyMode}
            onChange={(v) => setForm((f) => ({ ...f, keyMode: v as ConnectorKeyMode }))}
            options={[
              { value: 'personal', label: 'Each agent adds its own key' },
              { value: 'workspace', label: 'One shared key for everyone' },
            ]}
            description={target !== 'new' ? 'To change whose key it uses, create a new connector.' : undefined}
          />

          {/* Per-mechanism fields. */}
          <div className="flex flex-col gap-4 border-t border-border pt-4">
            {form.mechanism === 'mcp' && (
              <TextField
                id="connector-url"
                label="URL"
                placeholder="https://..."
                value={form.url}
                onChange={(url) => setForm((f) => ({ ...f, url }))}
              />
            )}

            {form.mechanism === 'cli' && (
              <Fieldset
                legend="Package"
                description="A package from a public registry. The sandbox installs it on demand — its network reach is still limited to the allowed hosts below."
              >
                <Select
                  label="Package registry"
                  hideLabel
                  value={form.packageRegistry}
                  onChange={(v) => setForm((f) => ({ ...f, packageRegistry: v as PackageRegistry }))}
                  options={[
                    { value: 'npm', label: 'npm' },
                    { value: 'pypi', label: 'pypi' },
                  ]}
                />
                <TextField
                  id="connector-package"
                  label="Package name"
                  hideLabel
                  code
                  placeholder="e.g. @org/cli or some-pkg"
                  value={form.packageName}
                  onChange={(packageName) => setForm((f) => ({ ...f, packageName }))}
                />
              </Fieldset>
            )}

            {/* OAuth metadata and token endpoints can live on different hosts
                than the MCP server. Keep their reach explicit and editable. */}
            <Stack>
              <TextField
                id="connector-hosts"
                label="Allowed hosts (comma-separated)"
                placeholder="e.g. api.stripe.com"
                value={form.allowedHosts}
                onChange={(allowedHosts) => setForm((f) => ({ ...f, allowedHosts }))}
                description={
                  form.mechanism === 'mcp'
                    ? 'The server’s host is included automatically. OAuth hosts discovered below are added when you save. Enter any other hosts this connector needs here.'
                    : undefined
                }
              />
              {form.mechanism === 'mcp' && (
                <Stack gap="sm">
                  <Text role="body-strong">OAuth hosts from MCP metadata</Text>
                  {/* No live wrapper: AsyncState and Notice carry their own live roles, and live regions must not nest. */}
                  {discoveringHosts ? (
                    <AsyncState status="loading" skeleton="lines" loadingLabel="Discovering OAuth hosts" />
                  ) : currentDiscovery?.status === 'ready' ? (
                    <>
                      <ul className="flex flex-col gap-1 text-sm">
                        {discoveredHosts.map((host) => <li key={host} className="break-all">{host}</li>)}
                      </ul>
                      <Text role="caption">These hosts will be included in the allowlist when you save.</Text>
                    </>
                  ) : currentDiscovery?.status === 'error' ? (
                    <Notice
                      tone="danger"
                      action={{ label: 'Try again', onClick: () => setDiscoveryRetry((n) => n + 1) }}
                    >
                      Could not discover OAuth hosts. Check the URL, try again, or enter the hosts manually above.
                    </Notice>
                  ) : (
                    <Text role="caption">Enter a public HTTPS MCP URL to discover its OAuth hosts.</Text>
                  )}
                </Stack>
              )}
            </Stack>

            {/* Structured credential-slot rows. */}
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <Text role="body-strong">{secretsLabel(form)}</Text>
                <Button type="button" variant="outline" size="sm" onClick={addSlot}>
                  {form.mechanism === 'direct-api' ? 'Add key' : 'Add secret'}
                </Button>
              </div>
              {/* (TASK-700) Once a key exists for this connector the assistant acts
                  with it, so the form that DEFINES that says so — one notice for
                  the section, from the first key row, gone with the last. No key
                  rows → nothing to disclose (the line below says so). */}
              {form.credentialSlots.length > 0 && <ConnectorAccessNotice kind="author" />}
              {form.credentialSlots.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No keys needed — this connector reaches its service without one.
                </p>
              ) : (
                form.credentialSlots.map((row, i) => {
                  // Derive the list of MCP server names available for an oauth
                  // slot's `server` field. For an MCP connector, the leading
                  // server name may not yet be in baseCapabilities (it's being
                  // authored), so we derive it from the form fields.
                  const existingServerNames = form.baseCapabilities.mcpServers.map(
                    (s) => s.name,
                  );
                  const leadingServerName =
                    form.mechanism === 'mcp'
                      ? (form.baseCapabilities.mcpServers[0]?.name ??
                        (form.connectorId || connectorIdFromName(form.name)))
                      : undefined;
                  const serverOptions = leadingServerName
                    ? [
                        leadingServerName,
                        ...existingServerNames.filter((n) => n !== leadingServerName),
                      ]
                    : existingServerNames;

                  return (
                    <InsetBlock key={i}>
<Stack gap="sm">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-muted-foreground">
                          Key {i + 1}
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`Remove key ${i + 1}`}
                          onClick={() => removeSlot(i)}
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>

                      {/* Slot type toggle — api-key (default) or oauth. */}
                      <RadioGroup
                        label="Type"
                        appearance="segmented"
                        value={row.kind}
                        onChange={(kind) => updateSlot(i, { kind })}
                        options={[
                          { value: 'api-key', label: 'API key' },
                          { value: 'oauth', label: 'OAuth' },
                        ]}
                      />

                      {row.kind === 'oauth' ? (
                        /* ---- OAuth slot fields ---- */
                        <>
                          <TextField
                            id={`slot-name-${i}`}
                            label="Machine name"
                            code
                            placeholder="e.g. GITHUB_OAUTH"
                            value={row.slot}
                            onChange={(slot) => updateSlot(i, { slot })}
                          />

                          {/* Server select */}
                          {serverOptions.length === 0 ? (
                            <Stack gap="xs">
                              {/* No server to pick yet, so nothing for a label to name. */}
                              <Text role="body-strong">MCP server</Text>
                              <Text role="caption">
                                Add an MCP server (http) above first — an OAuth slot
                                authorizes against its URL.
                              </Text>
                            </Stack>
                          ) : (
                            <Select
                              id={`slot-server-${i}`}
                              label="MCP server"
                              value={row.server ?? ''}
                              onChange={(server) => updateSlot(i, { server })}
                              placeholder="Pick a server"
                              options={serverOptions.map((name) => ({ value: name, label: name }))}
                            />
                          )}

                          <TextField
                            id={`slot-scopes-${i}`}
                            label="Scopes (comma-separated)"
                            placeholder="e.g. read, write"
                            value={row.scopes ?? ''}
                            onChange={(scopes) => updateSlot(i, { scopes })}
                          />

                          {/* Advanced — pinned client id/secret (optional, DCR preferred). */}
                          <Collapsible>
                            <CollapsibleTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="flex w-full items-center justify-between px-0 text-xs text-muted-foreground"
                                aria-label="Advanced — custom OAuth client (optional)"
                              >
                                <span>Advanced — custom OAuth client (optional)</span>
                                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                              </Button>
                            </CollapsibleTrigger>
                            <CollapsibleContent className="flex flex-col gap-2 pt-2">
                              <p className="text-xs text-muted-foreground">
                                Leave blank to register automatically (recommended).
                                Fill these in only if the service doesn't support
                                automatic registration.
                              </p>
                              <p className="break-words text-xs text-muted-foreground">
                                Register this redirect URI with the service:{' '}
                                <code className="break-all">{window.location.origin}/api/connectors/oauth/callback</code>
                              </p>
                              <TextField
                                id={`slot-clientid-${i}`}
                                label="Client ID"
                                placeholder="optional"
                                value={row.clientId ?? ''}
                                onChange={(clientId) => updateSlot(i, { clientId })}
                              />
                              <TextField
                                id={`slot-clientsecret-${i}`}
                                label="Client secret"
                                type="password"
                                placeholder="optional"
                                value={oauthClientSecrets[i] ?? ''}
                                onChange={(v) =>
                                  setOauthClientSecrets((prev) => ({
                                    ...prev,
                                    [i]: v,
                                  }))
                                }
                              />
                            </CollapsibleContent>
                          </Collapsible>
                        </>
                      ) : (
                        /* ---- API key slot fields (unchanged) ---- */
                        <>
                          <TextField
                            id={`slot-desc-${i}`}
                            label="Label (what it is)"
                            placeholder="e.g. Personal access token"
                            value={row.description}
                            onChange={(description) => updateSlot(i, { description })}
                          />
                          <TextField
                            id={`slot-name-${i}`}
                            label="Machine name"
                            code
                            placeholder="e.g. GITHUB_TOKEN"
                            value={row.slot}
                            onChange={(slot) => updateSlot(i, { slot })}
                          />
                        </>
                      )}
                    </Stack>
</InsetBlock>
                  );
                })
              )}
            </div>
          </div>

          {/* TASK-887 / TASK-758 — what Save will cost, right above Save. Sits
              below every per-mechanism field: a new site is typed in the hosts
              field, and a server address only exists for an MCP connector. */}
          {(retargeted || endpointChanged) && (
            <Notice tone="warning">
              <Stack gap="sm">
                {retargeted && (
                  <p>
                    Changing where this connector points signs everyone out of it.{' '}
                    {signsInWithOAuth
                      ? 'Each agent signs in again from its Connectors tab.'
                      : form.keyMode === 'workspace'
                        ? 'It also clears the shared key, and you can’t enter it again from here yet.'
                        : 'Each agent adds its key again from its Connectors tab.'}
                  </p>
                )}
                {endpointChanged && (
                  <p>
                    Changing this server’s address resets its tool permissions.
                    Every tool goes back to asking first, and choices people made
                    for their own agents are cleared too. Once it’s saved, you can
                    choose again.
                  </p>
                )}
              </Stack>
            </Notice>
          )}

          {/* Services (service bundle) — independent of the mechanism choice. */}
          <ServicesSection form={form} setForm={setForm} />

          {error && (
            <Notice tone="danger">{error}</Notice>
          )}

          <FormActions submitLabel="Save" busy={busy} disabled={discoveringHosts} onCancel={close} />
        </Form>
      </DialogContent>
    </Dialog>
  );
}
