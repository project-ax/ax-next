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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldTitle } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { AsyncState, Card, Inline, InsetBlock, Notice, Stack, Text } from '@project-ax/ui';
import { ConnectorAccessNotice } from '@/components/credentials/ConnectorAccessNotice';
import { RequestLeftOutNotice } from './RequestLeftOutNotice';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { discoverOAuthHosts } from '@/lib/connectors-oauth';
import {
  OAUTH_CLIENT_SECRET_SLOT,
} from '@/lib/connector-credential-slots';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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
        <div className="flex flex-col gap-2">
          <Label htmlFor="connector-compose">
            Paste a docker-compose.yml (optional)
          </Label>
          <Textarea
            id="connector-compose"
            rows={4}
            className="font-mono text-xs"
            placeholder={'services:\n  db:\n    image: postgres@sha256:...\n    ports: ["5432:5432"]'}
            value={compose}
            onChange={(e) => setCompose(e.target.value)}
          />
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              We read it and pick out the services. We don’t run anything. Anything that
              can’t safely cross into the sandbox gets dropped, and we’ll tell you what.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => translate(form.composeProfile, true)}
              disabled={compose.trim().length === 0}
            >
              Add services from this file
            </Button>
          </div>
        </div>

        {composeError && (
          <Notice tone="danger">{composeError}</Notice>
        )}

        {profiles.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="connector-compose-profile" className="text-xs">
              Which set of services should we bring in?
            </Label>
            <Select
              value={form.composeProfile ?? (needsGroup ? '' : NO_PROFILE)}
              onValueChange={(v) => translate(v === NO_PROFILE ? null : v)}
            >
              <SelectTrigger id="connector-compose-profile">
                <SelectValue placeholder="Choose a group…" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_PROFILE}>Services that aren’t in a group</SelectItem>
                {profiles.map((p) => (
                  <SelectItem key={p} value={p}>
                    {p}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Your file puts some services into named groups (Compose calls them “profiles”). Choosing a different one replaces the list below.
            </p>
          </div>
        )}

        <InsetBlock>
<Inline justify="between" align="start" gap="md">
          <div className="flex flex-col gap-0.5">
            <Label htmlFor="connector-services-on-demand" className="text-sm">
              Start only when needed
            </Label>
            <p className="text-xs text-muted-foreground">
              Off: they start with every sandbox (up to 8). On: they start together, only when the agent asks (up to 16).
            </p>
          </div>
          <Switch
            id="connector-services-on-demand"
            checked={form.servicesMode === 'on-demand'}
            onCheckedChange={(on) =>
              setForm((f) => ({ ...f, servicesMode: on ? 'on-demand' : 'always' }))
            }
          />
        </Inline>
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
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`svc-name-${i}`} className="text-xs">
                  Name
                </Label>
                <Input
                  id={`svc-name-${i}`}
                  type="text"
                  className="font-mono"
                  placeholder="e.g. db"
                  value={svc.name}
                  onChange={(e) => updateService(i, { name: e.target.value })}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`svc-image-${i}`} className="text-xs">
                  Image (exact version)
                </Label>
                <Input
                  id={`svc-image-${i}`}
                  type="text"
                  className="font-mono"
                  placeholder="e.g. postgres@sha256:…"
                  value={svc.image}
                  onChange={(e) => updateService(i, { image: e.target.value })}
                />
                {svc.image.trim().length > 0 && !isDigestPinned(svc.image) && (
                  <p className="text-xs text-destructive">
                    This image needs an exact version. Pin it to an immutable digest (…@sha256:&lt;64 hex&gt;) —
                    a floating tag can change under us.
                  </p>
                )}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`svc-ports-${i}`} className="text-xs">
                  Ports (comma-separated)
                </Label>
                <Input
                  id={`svc-ports-${i}`}
                  type="text"
                  className="font-mono"
                  placeholder="e.g. 5432"
                  value={portsToText(svc.ports)}
                  onChange={(e) => updateService(i, { ports: textToPorts(e.target.value) })}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`svc-env-${i}`} className="text-xs">
                  Environment (one KEY=value per line)
                </Label>
                <Textarea
                  id={`svc-env-${i}`}
                  rows={2}
                  className="font-mono text-xs"
                  placeholder="POSTGRES_PASSWORD=…"
                  value={envToText(svc.env)}
                  onChange={(e) => updateService(i, { env: textToEnv(e.target.value) })}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`svc-paths-${i}`} className="text-xs">
                  Writable paths (comma-separated, absolute)
                </Label>
                <Input
                  id={`svc-paths-${i}`}
                  type="text"
                  className="font-mono"
                  placeholder="/var/lib/postgresql/data"
                  value={pathsToText(svc.writablePaths)}
                  onChange={(e) =>
                    updateService(i, { writablePaths: textToPaths(e.target.value) })
                  }
                />
              </div>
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
          <div className="flex flex-col gap-0.5">
            <Label className="text-xs">Start from an example</Label>
            <p className="text-xs text-muted-foreground">
              A couple of services we’ve proven on a real cluster — examples, not an
              exhaustive list. Each one already declares the writable paths it needs.
            </p>
          </div>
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

        <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
          {fromRequest && <RequestLeftOutNotice items={prefill?.leftOut ?? []} />}
          {/* Mechanism picker — leads the form, reshapes the fields below. */}
          <div className="flex flex-col gap-2">
            <Label>How it connects</Label>
            <ToggleGroup
              type="single"
              variant="outline"
              value={form.mechanism}
              onValueChange={(v) => {
                // Radix emits '' when the active item is re-clicked; keep the
                // current mechanism (a mechanism is always required).
                if (v) setForm((f) => ({ ...f, mechanism: v as Mechanism }));
              }}
              className="justify-start flex-wrap"
            >
              {MECHANISM_OPTIONS.map((m) => (
                <ToggleGroupItem key={m.value} value={m.value} className="px-3">
                  {m.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>

          {/* Name */}
          <div className="flex flex-col gap-2">
            <Label htmlFor="connector-name">Service name</Label>
            <Input
              id="connector-name"
              type="text"
              placeholder="e.g. Google Drive, Salesforce"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              required
            />
          </div>

          {/* Description */}
          <div className="flex flex-col gap-2">
            <Label htmlFor="connector-description">Description</Label>
            <Input
              id="connector-description"
              type="text"
              placeholder="What this connects to"
              value={form.description}
              onChange={(e) =>
                setForm((f) => ({ ...f, description: e.target.value }))
              }
            />
          </div>

          {/* Usage note */}
          <div className="flex flex-col gap-2">
            <Label htmlFor="connector-usage">How to use it</Label>
            <Textarea
              id="connector-usage"
              rows={3}
              placeholder="A short note the assistant reads so it knows how to drive this service."
              value={form.usageNote}
              onChange={(e) =>
                setForm((f) => ({ ...f, usageNote: e.target.value }))
              }
            />
          </div>

          {/* Whose key (keyMode) */}
          <div className="flex flex-col gap-2">
            <Label htmlFor="connector-keymode">Whose key</Label>
            {/* TASK-827 — fixed once the connector exists; the server
                refuses a change (400). */}
            <Select
              disabled={target !== 'new'}
              value={form.keyMode}
              onValueChange={(v) =>
                setForm((f) => ({ ...f, keyMode: v as ConnectorKeyMode }))
              }
            >
              <SelectTrigger id="connector-keymode">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="personal">
                  Each agent adds its own key
                </SelectItem>
                <SelectItem value="workspace">
                  One shared key for everyone
                </SelectItem>
              </SelectContent>
            </Select>
            {target !== 'new' && (
              <p className="text-sm text-muted-foreground">
                To change whose key it uses, create a new connector.
              </p>
            )}
          </div>

          {/* Per-mechanism fields. */}
          <div className="flex flex-col gap-4 border-t border-border pt-4">
            {form.mechanism === 'mcp' && (
              <>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="connector-url">URL</Label>
                  <Input
                    id="connector-url"
                    type="text"
                    placeholder="https://..."
                    value={form.url}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, url: e.target.value }))
                    }
                  />
                </div>
              </>
            )}

            {form.mechanism === 'cli' && (
              <div className="flex flex-col gap-2">
                <Label htmlFor="connector-package">Package</Label>
                <p className="text-xs text-muted-foreground">
                  A package from a public registry. The sandbox installs it on
                  demand — its network reach is still limited to the allowed hosts
                  below.
                </p>
                <div className="flex gap-2">
                  <Select
                    value={form.packageRegistry}
                    onValueChange={(v) =>
                      setForm((f) => ({
                        ...f,
                        packageRegistry: v as PackageRegistry,
                      }))
                    }
                  >
                    <SelectTrigger className="w-[110px]" aria-label="Package registry">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="npm">npm</SelectItem>
                      <SelectItem value="pypi">pypi</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input
                    id="connector-package"
                    type="text"
                    className="font-mono"
                    placeholder="e.g. @org/cli or some-pkg"
                    aria-label="Package name"
                    value={form.packageName}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, packageName: e.target.value }))
                    }
                  />
                </div>
              </div>
            )}

            {/* OAuth metadata and token endpoints can live on different hosts
                than the MCP server. Keep their reach explicit and editable. */}
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="connector-hosts">
                  Allowed hosts (comma-separated)
                </FieldLabel>
                <Input
                  id="connector-hosts"
                  type="text"
                  placeholder="e.g. api.stripe.com"
                  value={form.allowedHosts}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, allowedHosts: e.target.value }))
                  }
                />
                {form.mechanism === 'mcp' && (
                  <FieldDescription>
                    The server’s host is included automatically. OAuth hosts
                    discovered below are added when you save. Enter any other
                    hosts this connector needs here.
                  </FieldDescription>
                )}
              </Field>
              {form.mechanism === 'mcp' && (
                <Field>
                  <FieldTitle>OAuth hosts from MCP metadata</FieldTitle>
                  {/* No live wrapper: AsyncState and Notice carry their own live roles, and live regions must not nest. */}
                  {discoveringHosts ? (
                    <AsyncState status="loading" skeleton="lines" loadingLabel="Discovering OAuth hosts" />
                  ) : currentDiscovery?.status === 'ready' ? (
                    <>
                      <ul className="flex flex-col gap-1 text-sm">
                        {discoveredHosts.map((host) => <li key={host} className="break-all">{host}</li>)}
                      </ul>
                      <FieldDescription>These hosts will be included in the allowlist when you save.</FieldDescription>
                    </>
                  ) : currentDiscovery?.status === 'error' ? (
                    <Notice
                      tone="danger"
                      action={{ label: 'Try again', onClick: () => setDiscoveryRetry((n) => n + 1) }}
                    >
                      Could not discover OAuth hosts. Check the URL, try again, or enter the hosts manually above.
                    </Notice>
                  ) : (
                    <FieldDescription>Enter a public HTTPS MCP URL to discover its OAuth hosts.</FieldDescription>
                  )}
                </Field>
              )}
            </FieldGroup>

            {/* Structured credential-slot rows. */}
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <Label>{secretsLabel(form)}</Label>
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
                      <div className="flex flex-col gap-1.5">
                        <Label className="text-xs">Type</Label>
                        <ToggleGroup
                          type="single"
                          variant="outline"
                          value={row.kind}
                          onValueChange={(v) => {
                            if (v) updateSlot(i, { kind: v as 'api-key' | 'oauth' });
                          }}
                          className="justify-start"
                        >
                          <ToggleGroupItem value="api-key" className="px-3 text-xs">
                            API key
                          </ToggleGroupItem>
                          <ToggleGroupItem value="oauth" className="px-3 text-xs">
                            OAuth
                          </ToggleGroupItem>
                        </ToggleGroup>
                      </div>

                      {row.kind === 'oauth' ? (
                        /* ---- OAuth slot fields ---- */
                        <>
                          <div className="flex flex-col gap-1.5">
                            <Label htmlFor={`slot-name-${i}`} className="text-xs">
                              Machine name
                            </Label>
                            <Input
                              id={`slot-name-${i}`}
                              type="text"
                              className="font-mono"
                              placeholder="e.g. GITHUB_OAUTH"
                              value={row.slot}
                              onChange={(e) => updateSlot(i, { slot: e.target.value })}
                            />
                          </div>

                          {/* Server select */}
                          <div className="flex flex-col gap-1.5">
                            <Label htmlFor={`slot-server-${i}`} className="text-xs">
                              MCP server
                            </Label>
                            {serverOptions.length === 0 ? (
                              <p className="text-xs text-muted-foreground">
                                Add an MCP server (http) above first — an OAuth slot
                                authorizes against its URL.
                              </p>
                            ) : (
                              <Select
                                value={row.server ?? ''}
                                onValueChange={(v) => updateSlot(i, { server: v })}
                              >
                                <SelectTrigger id={`slot-server-${i}`}>
                                  <SelectValue placeholder="Pick a server" />
                                </SelectTrigger>
                                <SelectContent>
                                  {serverOptions.map((name) => (
                                    <SelectItem key={name} value={name}>
                                      {name}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            )}
                          </div>

                          {/* Scopes */}
                          <div className="flex flex-col gap-1.5">
                            <Label htmlFor={`slot-scopes-${i}`} className="text-xs">
                              Scopes (comma-separated)
                            </Label>
                            <Input
                              id={`slot-scopes-${i}`}
                              type="text"
                              placeholder="e.g. read, write"
                              value={row.scopes ?? ''}
                              onChange={(e) => updateSlot(i, { scopes: e.target.value })}
                            />
                          </div>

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
                              <div className="flex flex-col gap-1.5">
                                <Label
                                  htmlFor={`slot-clientid-${i}`}
                                  className="text-xs"
                                >
                                  Client ID
                                </Label>
                                <Input
                                  id={`slot-clientid-${i}`}
                                  type="text"
                                  placeholder="optional"
                                  value={row.clientId ?? ''}
                                  onChange={(e) =>
                                    updateSlot(i, { clientId: e.target.value })
                                  }
                                />
                              </div>
                              <div className="flex flex-col gap-1.5">
                                <Label
                                  htmlFor={`slot-clientsecret-${i}`}
                                  className="text-xs"
                                >
                                  Client secret
                                </Label>
                                <Input
                                  id={`slot-clientsecret-${i}`}
                                  type="password"
                                  placeholder="optional"
                                  value={oauthClientSecrets[i] ?? ''}
                                  onChange={(e) =>
                                    setOauthClientSecrets((prev) => ({
                                      ...prev,
                                      [i]: e.target.value,
                                    }))
                                  }
                                />
                              </div>
                            </CollapsibleContent>
                          </Collapsible>
                        </>
                      ) : (
                        /* ---- API key slot fields (unchanged) ---- */
                        <>
                          <div className="flex flex-col gap-1.5">
                            <Label htmlFor={`slot-desc-${i}`} className="text-xs">
                              Label (what it is)
                            </Label>
                            <Input
                              id={`slot-desc-${i}`}
                              type="text"
                              placeholder="e.g. Personal access token"
                              value={row.description}
                              onChange={(e) =>
                                updateSlot(i, { description: e.target.value })
                              }
                            />
                          </div>
                          <div className="flex flex-col gap-1.5">
                            <Label htmlFor={`slot-name-${i}`} className="text-xs">
                              Machine name
                            </Label>
                            <Input
                              id={`slot-name-${i}`}
                              type="text"
                              className="font-mono"
                              placeholder="e.g. GITHUB_TOKEN"
                              value={row.slot}
                              onChange={(e) => updateSlot(i, { slot: e.target.value })}
                            />
                          </div>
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

          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={close}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy || discoveringHosts}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
