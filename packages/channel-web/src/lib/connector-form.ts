/**
 * connector-form — shared connector create/edit form state + capability
 * (de)serialization. The single source of truth for the connector form logic
 * (invariant #4), used by `ConnectorEditDialog` (inline admin curation, folded
 * into ConnectorsTab in TASK-127) and — once TASK-129 lands the user-authoring
 * entry points — the user authoring path. No React here: pure form-state
 * derivation, unit-testable on its own.
 *
 * MECHANISM-FIRST (TASK-128). The form leads with a `mechanism` choice —
 * MCP server / Direct API / Command-line tool — that reshapes which slice of the
 * opaque `capabilities` it edits. The "Advanced — how it connects" disclosure is
 * gone. `mechanism` is a FORM-ONLY enum, NEVER a stored connector field: the
 * backing-mechanism vocabulary (transport / url / mcp / packages) stays
 * inside the opaque `ConnectorCapabilities` spec (invariant #1). On edit the
 * mechanism is INFERRED from the loaded capabilities (packages → cli; leading
 * mcpServer → mcp; else direct-api).
 *
 *   - MCP server   → builds the leading `mcpServers[0]` (an http url); credential
 *                    slots are its secrets (headers).
 *   - Direct API   → no mcpServer, no packages; top-level `allowedHosts` +
 *                    credential slots (the proxy-injected key(s)).
 *   - Command-line → `packages.{npm|pypi}` (a single leading package) +
 *                    top-level `allowedHosts` + credential slots (env secrets).
 *                    "Downloadable binary" folds in here — no fourth type.
 *
 * Round-trip discipline: `capabilitiesFromForm` MERGES onto the loaded
 * connector's original capabilities so un-surfaced fill — beyond-first mcpServers
 * / packages, the leading server's inner hosts/creds — is PRESERVED on edit,
 * never wiped. Switching mechanism CLEARS the now-irrelevant LEADING fill (the
 * leading mcpServer for non-MCP; the leading package for non-CLI) while leaving
 * beyond-first entries untouched.
 */
import {
  findServiceSetClash,
  translateComposeToServices,
  type ComposeAddition,
  type ComposeAppService,
  type ServiceSetClash,
  type ComposeDrop,
  type ComposeInvalid,
} from '@ax/skills-parser';
import { OAUTH_CLIENT_SECRET_SLOT } from './connector-credential-slots';
import {
  accountRef,
  deriveCredentialPlan,
  emptyCapabilities,
  type Connector,
  type ConnectorSummary,
  type ConnectorCapabilities,
  type ConnectorKeyMode,
  type ConnectorMcpServerSpec,
  type ConnectorCredentialSlot,
  type ConnectorApiKeySlot,
  type ConnectorOAuthSlot,
  type ServiceDescriptor,
} from './connectors';

/** Which backing mechanism the form is shaping. FORM-ONLY — never stored. */
export type Mechanism = 'mcp' | 'direct-api' | 'cli';

/** Which public registry a Command-line tool's package comes from. */
export type PackageRegistry = 'npm' | 'pypi';

/**
 * A structured credential-slot row (TASK-128 — replaces the old comma-string).
 * `slot` is the machine name (env var / header name); `description` is the human
 * label ("Personal access token"). There is NO share-by-service `account` field:
 * each connector owns its own key, keyed by the connector id. Maps to one
 * {@link ConnectorCredentialSlot}; an empty `slot` drops the row.
 *
 * Task 8 — widened to support `kind: 'oauth'` slots alongside `kind: 'api-key'`.
 */
export interface CredentialSlotRow {
  slot: string;
  description: string;
  kind: 'api-key' | 'oauth';
  /** oauth only — the OAuth provider/server identity. */
  server?: string;
  /** oauth only — comma-separated requested scopes (form representation). */
  scopes?: string;
  /** oauth only — optional OAuth client id override. */
  clientId?: string;
  /** oauth only — vault ref for the client secret. */
  clientSecretRef?: string;
  clientRegistration?: ConnectorOAuthSlot['clientRegistration'];
  headerName?: string;
  authServerUrl?: string;
  tokenUrl?: string;
}

export const emptySlotRow = (): CredentialSlotRow => ({
  slot: '',
  description: '',
  kind: 'api-key',
});

export interface ConnectorFormState {
  connectorId: string;
  name: string;
  description: string;
  usageNote: string;
  keyMode: ConnectorKeyMode;
  /** The chosen backing mechanism — reshapes which fields the form edits. */
  mechanism: Mechanism;
  // MCP fields (mechanism === 'mcp').
  url: string;
  // Command-line fields (mechanism === 'cli'). A single leading package.
  packageRegistry: PackageRegistry;
  packageName: string;
  // Shared across direct-api + cli (and surfaced for mcp too).
  allowedHosts: string; // comma-separated
  /** Structured credential-slot rows (TASK-124 per-slot shape). */
  credentialSlots: CredentialSlotRow[];
  /**
   * TASK-154 — declared dev SERVICES (the "service bundle" slice). Independent of
   * the backing-mechanism choice (an MCP / Direct API / CLI connector may ALSO
   * declare services). Edited directly as descriptors (digest-pinned image +
   * ports/env/writablePaths) and carried onto the proposal verbatim. The form
   * either edits them by hand or fills them from a pasted compose file via
   * {@link applyComposeToForm}.
   */
  services: ServiceDescriptor[];
  /** 'always' keeps services running all session (max 8); 'on-demand' starts
   *  them only when the work needs them (max 16). */
  servicesMode: 'always' | 'on-demand';
  /** The compose profile the services were imported from (null = none picked). */
  composeProfile: string | null;
  /** Image tag as written → the digest-pinned ref it was resolved to. Display only. */
  pinned: Record<string, string>;
  /** Imported services still waiting on a digest (image is the tag). NOT saved. */
  drafts: ServiceDescriptor[];
  /** Start order of every imported service, drafts included. */
  composeOrder: string[];
  /** True once a compose file was imported (so an empty result can be told apart from "nothing declared"). */
  composePasted: boolean;
  /** Services that look like the person's own app: run in the sandbox. NOT saved. */
  appServices: ComposeAppService[];
  /**
   * The loaded connector's full capabilities (empty for a new connector). The
   * form edits the LEADING slice for the chosen mechanism; beyond-first
   * mcpServers / packages and the leading server's inner hosts/creds are
   * carried here and MERGED on submit, never wiped.
   */
  baseCapabilities: ConnectorCapabilities;
}

export const emptyConnectorForm = (): ConnectorFormState => ({
  connectorId: '',
  name: '',
  description: '',
  usageNote: '',
  keyMode: 'personal',
  mechanism: 'mcp',
  url: '',
  packageRegistry: 'npm',
  packageName: '',
  allowedHosts: '',
  credentialSlots: [],
  services: [],
  servicesMode: 'always',
  composeProfile: null,
  pinned: {},
  drafts: [],
  composeOrder: [],
  appServices: [],
  composePasted: false,
  baseCapabilities: emptyCapabilities(),
});

export const splitList = (s: string): string[] =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

/**
 * Infer the mechanism from a connector's capabilities (edit mode). A connector
 * with a declared package is a Command-line tool; one with a leading MCP server
 * is an MCP connector; everything else (top-level hosts + keys only) is Direct
 * API. Packages win over an mcpServer in the (unexpected) case both are present
 * so the package field stays editable.
 */
function inferMechanism(c: ConnectorCapabilities): Mechanism {
  if (c.packages.npm.length > 0 || c.packages.pypi.length > 0) return 'cli';
  if (c.mcpServers.length > 0) return 'mcp';
  return 'direct-api';
}

/** The leading package as a (registry, name) pair, npm preferred. */
function leadingPackage(c: ConnectorCapabilities): {
  registry: PackageRegistry;
  name: string;
} {
  if (c.packages.npm.length > 0) return { registry: 'npm', name: c.packages.npm[0]! };
  if (c.packages.pypi.length > 0) return { registry: 'pypi', name: c.packages.pypi[0]! };
  return { registry: 'npm', name: '' };
}

/** Map a capability slot into a structured form row. Branches on `s.kind`. */
function slotToRow(s: ConnectorCredentialSlot): CredentialSlotRow {
  if (s.kind === 'oauth') {
    const row: CredentialSlotRow = {
      slot: s.slot,
      description: '',
      kind: 'oauth',
      server: s.server,
      scopes: (s.scopes ?? []).join(', '),
    };
    if (s.clientId !== undefined) row.clientId = s.clientId;
    if (s.clientSecretRef !== undefined) row.clientSecretRef = s.clientSecretRef;
    if (s.clientRegistration !== undefined) row.clientRegistration = s.clientRegistration;
    if (s.authServerUrl !== undefined) row.authServerUrl = s.authServerUrl;
    if (s.tokenUrl !== undefined) row.tokenUrl = s.tokenUrl;
    return row;
  }
  // api-key (the original shape + kind discriminant)
  const row: CredentialSlotRow = {
    slot: s.slot,
    description: s.description ?? '',
    kind: 'api-key',
  };
  if (s.headerName !== undefined) row.headerName = s.headerName;
  if (s.server !== undefined) row.server = s.server;
  return row;
}

/** Derive form state from a fetched connector (edit mode). Infers the mechanism
 *  and fills the matching fields; un-surfaced fill rides along in baseCapabilities. */
export function formFromConnector(c: Connector): ConnectorFormState {
  const caps = c.capabilities;
  const mechanism = inferMechanism(caps);
  const mcp = caps.mcpServers[0];
  const pkg = leadingPackage(caps);
  return {
    connectorId: c.id,
    name: c.name,
    description: c.description,
    usageNote: c.usageNote,
    keyMode: c.keyMode,
    mechanism,
    url: mcp?.url ?? '',
    packageRegistry: pkg.registry,
    packageName: pkg.name,
    allowedHosts: caps.allowedHosts.join(', '),
    credentialSlots: caps.credentials.map(slotToRow),
    // TASK-154 — declared services ride alongside the mechanism slice; read them
    // straight off the loaded capabilities (absent ⟹ no services).
    services: caps.services ?? [],
    servicesMode: caps.servicesMode ?? 'always',
    composeProfile: null,
    pinned: {},
    drafts: [],
    composeOrder: [],
    appServices: [],
    composePasted: false,
    baseCapabilities: caps,
  };
}

/** Map structured rows → capability slots. Branches on `r.kind`.
 *  - api-key: drop empty-slot rows; include description only when non-empty.
 *  - oauth: drop rows where slot OR server is empty; include optional fields
 *    only when non-empty (exactOptionalPropertyTypes — never set to undefined). */
function rowsToSlots(
  rows: CredentialSlotRow[],
  /** The leading MCP server's name — used as the oauth slot's `server` when the
   *  author didn't explicitly pick one (the picker pre-selects the sole server,
   *  but its value isn't written to form state until changed, so an untouched
   *  single-server pick would otherwise drop the whole slot). */
  defaultServer?: string,
): ConnectorCredentialSlot[] {
  const result: ConnectorCredentialSlot[] = [];
  for (const r of rows) {
    const slot = r.slot.trim();
    if (slot.length === 0) continue;

    if (r.kind === 'oauth') {
      const server = (r.server?.trim() || defaultServer || '').trim();
      if (server.length === 0) continue;
      const oauthSlot: ConnectorOAuthSlot = { slot, kind: 'oauth', server };
      const scopeList = splitList(r.scopes ?? '');
      if (scopeList.length > 0) oauthSlot.scopes = scopeList;
      const clientId = r.clientId?.trim();
      if (clientId) oauthSlot.clientId = clientId;
      const clientSecretRef = r.clientSecretRef?.trim();
      if (clientSecretRef) oauthSlot.clientSecretRef = clientSecretRef;
      if (r.clientRegistration) oauthSlot.clientRegistration = r.clientRegistration;
      if (r.authServerUrl) oauthSlot.authServerUrl = r.authServerUrl;
      if (r.tokenUrl) oauthSlot.tokenUrl = r.tokenUrl;
      result.push(oauthSlot);
    } else {
      // api-key
      const apiKeySlot: ConnectorApiKeySlot = { slot, kind: 'api-key' };
      if (r.description.trim().length > 0) apiKeySlot.description = r.description.trim();
      if (r.headerName) apiKeySlot.headerName = r.headerName;
      if (r.server) apiKeySlot.server = r.server;
      result.push(apiKeySlot);
    }
  }
  return result;
}

/** Build the leading MCP server, overlaying the http url onto any existing
 *  leading server so its un-surfaced inner fields (inner hosts / credentials)
 *  survive. */
function buildLeadingMcpServer(
  form: ConnectorFormState,
  existing: ConnectorMcpServerSpec | undefined,
): ConnectorMcpServerSpec {
  return {
    // `||` (not `??`): a NEW connector has `form.connectorId === ''` (empty, not
    // nullish), which would defeat `??` and leave the server name empty — breaking
    // the oauth slot's `server` reference. Mirror the ConnectorEditDialog server
    // picker's derivation so the name the author saw selected is what we persist.
    name: existing?.name || form.connectorId || connectorIdFromName(form.name),
    allowedHosts: existing?.allowedHosts ?? [],
    credentials: existing?.credentials ?? [],
    transport: 'http',
    url: form.url.trim(),
  };
}

/**
 * WHICH server a spec is — the same fields the server compares
 * (`@ax/connectors` `endpointOf`, TASK-755): transport, url.
 */
function endpointOf(spec: ConnectorMcpServerSpec): string {
  return JSON.stringify([spec.transport, spec.url ?? null]);
}

/**
 * Names of the servers that keep their name but would now reach a different
 * endpoint (TASK-758). Saving that resets each one's tool permissions to Ask
 * first — for the admin defaults AND every agent's own choices — so the editor
 * says so before Save. First spec per name, like the server.
 */
export function endpointChangedServers(
  before: readonly ConnectorMcpServerSpec[],
  after: readonly ConnectorMcpServerSpec[],
): string[] {
  const was = new Map<string, ConnectorMcpServerSpec>();
  for (const s of before) if (!was.has(s.name)) was.set(s.name, s);
  const out: string[] = [];
  for (const s of after) {
    const prior = was.get(s.name);
    if (prior !== undefined && !out.includes(s.name) && endpointOf(prior) !== endpointOf(s)) {
      out.push(s.name);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// TASK-887 — does an edit point a connector "somewhere new"?
//
// A COPY of `pointsSomewhereNew` in @ax/connectors `src/retarget.ts` (invariant
// 2: no runtime import across plugins). READ THAT FILE for the rule, what each
// fact mirrors, and what is deliberately not reach; this one only restates the
// shape. The editors use it to warn before Save and to decide which saved
// values must be typed again, and the server (`connectors:upsert`) runs the
// original to sign everyone out. `src/__tests__/connector-retarget-contract.test.ts`
// runs the server's whole table through both copies and fails on any
// difference. Change one, change the other.
//
// Each side becomes a set of reach facts (the JSON of a tuple); the edit points
// somewhere new iff `after` has a fact `before` lacks:
//   ['slot', slot, occurrence, ref, kind, address, headerName, authServerUrl,
//    tokenUrl, secretRef]  per top-level slot, per server carrying its name
//                          (a deliberately cautious extra: only the first
//                          gets the credential)
//   ['slot-first', ...same] per top-level slot, with the address of the FIRST
//                          server carrying its name, the one every consumer
//                          binds to; the set above can't see [A, B] → [B, A]
//   ['server-slot', address, slot, kind, headerName, authServerUrl, tokenUrl,
//    secretRef]            per server-level slot, per server carrying its
//                          server's name
//   ['server-slot-first', ...same] per server-level slot, with the first such
//                          server's address (it keys on a name, so it gets the
//                          same order rule)
//   ['host', host]         per top-level allowed host, only with an env key
// ---------------------------------------------------------------------------

type RetargetSubject = Pick<Connector, 'id' | 'keyMode' | 'capabilities'>;
type RetargetAddress = [transport: string, url: string | null];

function addressOf(server: ConnectorMcpServerSpec): RetargetAddress {
  return [server.transport, server.url ?? null];
}

/** The address of every server called `name`, or `[null]` when none is. */
function addressesNamed(
  servers: readonly ConnectorMcpServerSpec[],
  name: string | undefined,
): Array<RetargetAddress | null> {
  const named = name === undefined ? [] : servers.filter((s) => s.name === name);
  return named.length > 0 ? named.map(addressOf) : [null];
}

/** The address of the FIRST server called `name` (the one a credential goes to), or null. */
function firstAddressNamed(
  servers: readonly ConnectorMcpServerSpec[],
  name: string | undefined,
): RetargetAddress | null {
  const first = name === undefined ? undefined : servers.find((s) => s.name === name);
  return first ? addressOf(first) : null;
}

/** An env key: an api-key slot that is not sent as a request header. */
function isEnvKey(slot: ConnectorCredentialSlot): boolean {
  return slot.kind === 'api-key' && !slot.headerName;
}

/** [headerName, authServerUrl, tokenUrl, secretRef], null where not applicable. */
function retargetBindingFields(
  connectorId: string,
  slot: ConnectorCredentialSlot,
): [string | null, string | null, string | null, string | null] {
  if (slot.kind === 'api-key') return [slot.headerName ?? null, null, null, null];
  const ref = slot.clientSecretRef;
  const own = accountRef(connectorId, OAUTH_CLIENT_SECRET_SLOT);
  return [null, slot.authServerUrl ?? null, slot.tokenUrl ?? null, !ref || ref === own ? 'own' : ref];
}

function reachFacts(c: RetargetSubject): Set<string> {
  const facts = new Set<string>();
  const add = (fact: unknown[]): void => {
    facts.add(JSON.stringify(fact));
  };
  const slots = c.capabilities.credentials;
  const servers = c.capabilities.mcpServers;
  const plan = deriveCredentialPlan(c); // one entry per slot, in slot order
  const seen = new Map<string, number>();
  slots.forEach((slot, i) => {
    const occurrence = seen.get(slot.slot) ?? 0;
    seen.set(slot.slot, occurrence + 1);
    const ref = plan[i]?.ref ?? null;
    const binding = retargetBindingFields(c.id, slot);
    for (const address of addressesNamed(servers, slot.server)) {
      add(['slot', slot.slot, occurrence, ref, slot.kind, address, ...binding]);
    }
    add(['slot-first', slot.slot, occurrence, ref, slot.kind, firstAddressNamed(servers, slot.server), ...binding]);
  });
  for (const server of servers) {
    for (const slot of server.credentials) {
      const binding = retargetBindingFields(c.id, slot);
      for (const address of addressesNamed(servers, server.name)) {
        add(['server-slot', address, slot.slot, slot.kind, ...binding]);
      }
      add(['server-slot-first', firstAddressNamed(servers, server.name), slot.slot, slot.kind, ...binding]);
    }
  }
  if (slots.some(isEnvKey)) {
    for (const host of c.capabilities.allowedHosts) add(['host', host]);
  }
  return facts;
}

/**
 * Would saving `after` over `before` bind a stored credential of this
 * connector somewhere it was not bound before (TASK-887)? True iff `after` has
 * a reach fact `before` lacks. Pure; neither input is modified. Copy of the
 * server's rule, pinned by a contract test (see the comment above).
 */
export function pointsSomewhereNew(before: RetargetSubject, after: RetargetSubject): boolean {
  const known = reachFacts(before);
  for (const fact of reachFacts(after)) {
    if (!known.has(fact)) return true;
  }
  return false;
}

/**
 * Assemble the opaque capabilities fill for the chosen mechanism. MERGES the
 * edited LEADING slice onto the loaded connector's original capabilities so the
 * un-surfaced fill (beyond-first mcpServers / packages) is PRESERVED, never
 * wiped. Switching mechanism clears the now-irrelevant LEADING entry while
 * keeping beyond-first ones. For a new connector the base is empty so this is a
 * plain build.
 */
export function capabilitiesFromForm(
  form: ConnectorFormState,
): ConnectorCapabilities {
  const base = form.baseCapabilities;
  const allowedHosts = splitList(form.allowedHosts);
  // The leading MCP server's name (same derivation as buildLeadingMcpServer +
  // the ConnectorEditDialog server picker) so an oauth slot binds to it even when
  // the author left the pre-selected sole server untouched.
  const leadingServerName =
    form.mechanism === 'mcp'
      ? base.mcpServers[0]?.name || form.connectorId || connectorIdFromName(form.name)
      : undefined;
  const credentials = rowsToSlots(form.credentialSlots, leadingServerName);

  // mcpServers — only an MCP connector keeps a LEADING server. Beyond-first
  // servers (index ≥ 1) are always preserved; the leading slot is the edited /
  // cleared one.
  let mcpServers = base.mcpServers.slice(1);
  if (form.mechanism === 'mcp') {
    const hasMcp = form.url.trim().length > 0;
    if (hasMcp) {
      mcpServers = [buildLeadingMcpServer(form, base.mcpServers[0]), ...mcpServers];
    }
  }

  // Derive egress hosts from http MCP server URLs. Additional OAuth hosts are
  // explicit in the form; the connector's top-level `allowedHosts` is the ONLY
  // source the credential-proxy egress lock AND the mcp-oauth SSRF guard read — so
  // without this an http MCP connector (and any OAuth on it) can never reach its
  // own server. Union, preserving any explicitly-entered hosts.
  for (const s of mcpServers) {
    if (s.transport === 'http' && typeof s.url === 'string' && s.url.trim().length > 0) {
      try {
        const host = new URL(s.url).hostname;
        if (host.length > 0 && !allowedHosts.includes(host)) allowedHosts.push(host);
      } catch {
        // unparseable URL — the server-side validation will reject it; nothing to add.
      }
    }
  }

  // packages — only a Command-line connector keeps a LEADING package. We treat
  // npm[0]/pypi[0] as the "leading" slot of each registry list; beyond-first
  // entries (index ≥ 1) are un-surfaced fill and always preserved, while the
  // leading slot is the edited / cleared one. This mirrors the mcpServers rule:
  // switching AWAY from cli drops the leading package so a Direct API / MCP
  // connector doesn't silently retain an egress+exec package from a prior cli
  // shape (and the empty Direct-API / MCP package surface the design intends).
  const packages = {
    npm: base.packages.npm.slice(1),
    pypi: base.packages.pypi.slice(1),
  };
  if (form.mechanism === 'cli') {
    const name = form.packageName.trim();
    const reg = form.packageRegistry;
    if (name) packages[reg] = [name, ...packages[reg]];
  }

  // TASK-154 — declared services are independent of the mechanism slice (any
  // connector may also be a service bundle), so they're carried verbatim from the
  // form, NOT derived from baseCapabilities. Omitting the key when empty keeps a
  // non-service connector's proposal byte-identical to before (back-compat: the
  // server defaults `services` to []).
  return {
    allowedHosts,
    credentials,
    mcpServers,
    packages,
    ...(form.services.length > 0 ? { services: form.services } : {}),
    ...(form.servicesMode === 'on-demand' ? { servicesMode: 'on-demand' as const } : {}),
  };
}

// ---------------------------------------------------------------------------
// Services (TASK-154) — manual row edits + curated compose paste.
// ---------------------------------------------------------------------------

/** A blank service row for manual entry. `image` un-pinned by default so the
 *  author pastes a real digest-pinned ref; `writablePaths` defaults to []. */
export const emptyServiceRow = (): ServiceDescriptor => ({
  name: '',
  image: '',
  ports: [],
  env: {},
  writablePaths: [],
});

/** A labelled starter service the author can drop into the form with one click. */
export interface StarterServiceExample {
  /** Short pick-list label (e.g. "MongoDB"). */
  label: string;
  /** One line on what it is + why these writable paths (the locked-sidecar hint). */
  description: string;
  /** The ready-to-edit descriptor — digest-pinned image + the proven writablePaths. */
  service: ServiceDescriptor;
}

/**
 * TASK-159 — a SMALL set of PROVEN starter examples, NOT an exhaustive catalog.
 *
 * The `services` capability is image-agnostic: any digest-pinned image + the
 * writable paths it needs + admin approval. We deliberately do NOT ship a curated
 * image registry — that's a version/CVE-churn treadmill, and authors usually bring
 * their own services (the Compose paste above translates an existing
 * docker-compose.yml). These are just a running start.
 *
 * The whole trick (see `packages/sandbox-k8s/SECURITY.md` → "Dev-service sidecars:
 * declare every writable path"): a sidecar inherits the runner pod's locked posture
 * (read-only root filesystem, non-root, all caps dropped), so it must declare a
 * writable path for EVERY directory the image writes — data dir, `/tmp` for unix
 * sockets and lock files, and any cache/install dir the image scribbles into. Miss
 * one and the container dies at startup with an opaque EROFS / permission error.
 *
 * The Mongo and Kafka-native refs + writable paths below were proven on a real kind
 * cluster (the TASK-156 acceptance walk). Kafka has a cautionary twin: the JVM
 * `apache/kafka` image FAILS under the read-only rootfs because it writes a
 * Class-Data-Sharing archive (`.jsa`) into its install dir `/opt/kafka` — so we
 * point at the GraalVM `apache/kafka-native` build, which has no CDS step. When in
 * doubt, a rootless/native build beats a JVM image here.
 *
 * Each example's image is digest-pinned (`…@sha256:<64 hex>`) and each writable
 * path is absolute — the same shape the descriptor schema enforces server-side.
 */
export const STARTER_SERVICE_EXAMPLES: readonly StarterServiceExample[] = [
  {
    label: 'MongoDB',
    description:
      'Document database. Writes its data files to /data/db and uses /tmp for its socket.',
    service: {
      name: 'mongo',
      image:
        'docker.io/library/mongo@sha256:4b5bf3c2bb7516164f6dcb44acce4fdcb428abfe5771a1128304a0f34ab9ff7c',
      ports: [27017],
      env: {},
      writablePaths: ['/data/db', '/tmp'],
    },
  },
  {
    label: 'Kafka (native)',
    description:
      'Event broker, GraalVM-native build (no JVM Class-Data-Sharing write). The JVM apache/kafka image fails on a read-only rootfs — use this one.',
    service: {
      name: 'kafka',
      image:
        'docker.io/apache/kafka-native@sha256:c20b97f0a3990771f52bf7855ccb9ae82ac683a357a101482ba349dfb2ae0cdb',
      ports: [9092],
      env: {},
      writablePaths: [
        '/var/lib/kafka/data',
        '/tmp',
        '/opt/kafka/config',
        '/opt/kafka/logs',
        '/mnt/shared/config',
      ],
    },
  },
];

// Postgres and Redis come in through the Compose paste, where the importer adds
// the folders they write (TASK-1241). A starter chip for either still needs a
// digest proven on a real cluster, and a made-up sha256 would resolve to nothing,
// so we ship only the two examples we actually proved (Mongo + Kafka-native).

/** The outcome of pasting a compose file into the form. `ok:false` carries a
 *  human-readable reason the paste was unusable (not YAML / a dependency cycle /
 *  an undefined dependency / no services). `ok:true` carries the new form
 *  (services REPLACED, not appended, so a re-paste is idempotent), what we
 *  removed (`drops`), what we added (`added`), what still needs a digest (`invalid`), and every profile
 *  named in the file (`profiles`) for the picker. */
export type ApplyComposeResult =
  | {
      ok: true;
      form: ConnectorFormState;
      drops: ComposeDrop[];
      added: ComposeAddition[];
      invalid: ComposeInvalid[];
      profiles: string[];
    }
  | { ok: false; error: string };

/**
 * Translate a pasted `docker-compose.yml` (for one compose `profile`) and fold
 * the result into the form. The heavy lifting lives in the pure
 * `@ax/skills-parser` `translateComposeToServices`; this is the form-state glue.
 * Services are REPLACED, and the chosen mode is kept, so picking another profile
 * is a plain re-translate. Tag-only images wait in `drafts` until pinned.
 */
export function applyComposeToForm(
  form: ConnectorFormState,
  composeYaml: string,
  profile?: string | null,
): ApplyComposeResult {
  const r = translateComposeToServices(composeYaml, profile ? { profile } : {});
  if (!r.ok) return { ok: false, error: r.error };
  return {
    ok: true,
    form: {
      ...form,
      services: r.services,
      composeProfile: profile ?? null,
      pinned: {},
      drafts: r.invalid.flatMap((i) => (i.draft ? [i.draft] : [])),
      composeOrder: r.order,
      appServices: r.appServices,
      composePasted: true,
    },
    drops: r.drops,
    added: r.added,
    invalid: r.invalid,
    profiles: r.profiles,
  };
}

/** One entry of the pin-images route's answer. */
export interface PinResult {
  image: string;
  pinned?: string;
  error?: string;
}

/**
 * Fold pin results into the form: each pinned draft becomes a saved service (its
 * image swapped for the digest ref) at its place in the start order. A draft
 * whose pin failed stays a draft, and its error comes back keyed by service name.
 */
export function applyPinResults(
  form: ConnectorFormState,
  results: readonly PinResult[],
): { form: ConnectorFormState; errors: Record<string, string> } {
  const byImage = new Map(results.map((r) => [r.image, r]));
  const errors: Record<string, string> = {};
  const pinned = { ...form.pinned };
  const stillDrafts: ServiceDescriptor[] = [];
  const done: ServiceDescriptor[] = [];
  for (const d of form.drafts) {
    const r = byImage.get(d.image);
    if (r?.pinned) {
      pinned[d.image] = r.pinned;
      done.push({ ...d, image: r.pinned });
    } else {
      stillDrafts.push(d);
      errors[d.name] = r?.error
        ? `We couldn’t find it: ${r.error}`
        : 'We couldn’t look up this image. Check the name, then try again.';
    }
  }
  const rank = (n: string) => {
    const i = form.composeOrder.indexOf(n);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  const services = [...form.services, ...done].sort((a, b) => rank(a.name) - rank(b.name));
  return { form: { ...form, services, drafts: stillDrafts, pinned }, errors };
}

export const ALWAYS_ON_SERVICES_LIMIT = 8;
export const ON_DEMAND_SERVICES_LIMIT = 16;

/** Plain-language reason the services can't be saved yet, or null when they can. */
export function servicesProblem(form: ConnectorFormState): string | null {
  if (form.composePasted && form.services.length === 0 && form.drafts.length === 0) {
    // A8c — no group menu to point at when the file's services are all the
    // person's own app.
    if (form.appServices.length > 0) {
      return 'Everything in your file runs your own code, so no services came in. The agent runs that in its sandbox. Add a database or cache by hand if it needs one.';
    }
    return 'No services came in from your file yet. Pick a group above, or add a service by hand.';
  }
  if (form.drafts.length > 0) {
    const names = form.drafts.map((d) => d.name).join(', ');
    return `We still need to look up the exact version of: ${names}. Try again, or fix the image name.`;
  }
  const n = form.services.length;
  if (n > ON_DEMAND_SERVICES_LIMIT) {
    return `That’s ${n} services. We can run up to ${ON_DEMAND_SERVICES_LIMIT}, so please remove some.`;
  }
  if (n > ALWAYS_ON_SERVICES_LIMIT && form.servicesMode !== 'on-demand') {
    return `That’s ${n} services. Without “Start only when needed”, we can keep up to ${ALWAYS_ON_SERVICES_LIMIT} running. Turn on “Start only when needed” to start them only when they’re needed (up to ${ON_DEMAND_SERVICES_LIMIT}), or remove some.`;
  }
  // The same cross-service rules the server applies at save (spec §4.2).
  const clash = findServiceSetClash(form.services);
  return clash === null ? null : serviceClashCopy(clash);
}

/** A port clash between services, in plain words. */
function serviceClashCopy(clash: ServiceSetClash): string {
  const [a, b] = clash.services;
  switch (clash.kind) {
    case 'container-port-shared':
      return `“${a}” and “${b}” both use port ${clash.port}. Here they share one network, so change the port on one of them.`;
    case 'published-twice':
      return `“${a}” and “${b}” both open port ${clash.port} to the agent. Change it on one of them.`;
    case 'published-is-own-port':
      return `“${a}” opens port ${clash.port} to the agent, but it already uses that port inside. Pick a different outside port.`;
    case 'published-is-container-port':
      return `“${a}” opens port ${clash.port} to the agent, but “${b}” already uses that port. Pick a different outside port.`;
    case 'target-not-own':
      return `“${a}” opens port ${clash.port} to the agent, but doesn’t listen on it. Add ${clash.port} to its ports, or remove it.`;
    case 'job-published':
      return `“${a}” runs once and stops, so it can’t open a port to the agent. Remove its outside ports.`;
    case 'too-many-published':
      return `That’s ${clash.total} ports opened to the agent. We can open up to ${clash.max}.`;
  }
}

/**
 * A8e — what the editor says when a pasted file doesn't import. The importer
 * refuses a file it read fine but can't take as a whole (a start-order cycle,
 * a missing dependency, a port clash) with a `Refused: <reason>` error; that
 * is said plainly. Anything else means the text wasn't a Compose file.
 */
export function composeErrorMessage(error: string): string {
  const REFUSED = 'Refused: ';
  return error.startsWith(REFUSED)
    ? `We can’t import this file: ${error.slice(REFUSED.length)}`
    : `We couldn’t read that as a Compose file: ${error}`;
}

/** Map a summary into the subset of form fields it carries (edit fallback). */
export function summaryToForm(c: ConnectorSummary): Partial<ConnectorFormState> {
  return {
    connectorId: c.id,
    name: c.name,
    description: c.description,
    usageNote: c.usageNote,
    keyMode: c.keyMode,
  };
}

/** Slugify a display name into a stable connector id (create path). */
export function connectorIdFromName(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '-');
}
