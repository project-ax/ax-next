import { createRequire } from 'node:module';
import { loadBuiltinSkills } from './builtin-skills/index.js';
import { PluginError, type Plugin } from '@ax/core';
import { createDatabasePostgresPlugin } from '@ax/database-postgres';
import { createStoragePostgresPlugin } from '@ax/storage-postgres';
import { createEventbusPostgresPlugin } from '@ax/eventbus-postgres';
import { createSessionPostgresPlugin } from '@ax/session-postgres';
import { createWorkspaceFilestorePlugin } from '@ax/workspace-filestore';
import { createSandboxK8sPlugin, type SharedPoolConfig } from '@ax/sandbox-k8s';
import { createChatOrchestratorPlugin } from '@ax/chat-orchestrator';
import { auditLogPlugin } from '@ax/audit-log';
import { createValidatorSkillPlugin } from '@ax/validator-skill';
import { createValidatorIdentityPlugin } from '@ax/validator-identity';
import { createValidatorServicePlugin } from '@ax/validator-service';
import { createRoutinesPlugin } from '@ax/routines';
import { createRoutinesAdminRoutesPlugin } from '@ax/routines-admin-routes';
import { createMcpClientPlugin, createToolDispatcherPlugin } from '@ax/mcp-client';
import { createMcpOAuthPlugin } from '@ax/mcp-oauth';
import { createCredentialProxyPlugin } from '@ax/credential-proxy';
import { createCredentialsPlugin } from '@ax/credentials';
import { createCredentialsStoreDbPlugin } from '@ax/credentials-store-db';
import { createCredentialsAdminRoutesPlugin } from '@ax/credentials-admin-routes';
import { createAdminSettingsRoutesPlugin } from '@ax/admin-settings-routes';
import { createBrandingPlugin } from '@ax/branding';
import { createIpcHttpPlugin } from '@ax/ipc-http';
import { createAgentActivityPlugin } from '@ax/agent-activity';
import { createUsageLimitsPlugin } from '@ax/usage-limits';
import { createDiskQuotaPlugin } from '@ax/disk-quota';
import { createBlobGcPlugin } from '@ax/blob-gc';
import { createAgentsPlugin, resolveAllowedModels } from '@ax/agents';
import { createModelPolicyPlugin } from '@ax/model-policy';
import { createSkillsPlugin } from '@ax/skills';
import { createSkillBrokerPlugin } from '@ax/skill-broker';
import { createHostGrantsPlugin } from '@ax/host-grants';
import { createToolPolicyPlugin } from '@ax/tool-policy';
import { createDecisionsPlugin } from '@ax/decisions';
import { createAttachmentsPlugin } from '@ax/attachments';
import { createToolArtifactPublishPlugin } from '@ax/tool-artifact-publish';
import { createToolSkillProposePlugin } from '@ax/tool-skill-propose';
import { createToolConnectorProposePlugin } from '@ax/tool-connector-propose';
import { createHttpServerPlugin } from '@ax/http-server';
import { createAuthBetterPlugin, type AuthBetterConfig } from '@ax/auth-better';
import { createTeamsPlugin } from '@ax/teams';
import { createStaticFilesPlugin } from '@ax/static-files';
import { createConversationsPlugin } from '@ax/conversations';
import { createConnectorDirectoryPlugin } from '@ax/connector-directory';
import { createConnectorsPlugin } from '@ax/connectors';
import { createLlmAnthropicPlugin } from '@ax/llm-anthropic';
import { createLlmOpenRouterPlugin } from '@ax/llm-openrouter';
import {
  createConversationTitlesPlugin,
  DEFAULT_TITLE_MODEL,
} from '@ax/conversation-titles';
import { createStepSummariesPlugin } from '@ax/step-summaries';
import { createMemoryFactsPostgresPlugin } from '@ax/memory-facts-postgres';
import { createWebToolsPlugin } from '@ax/web-tools';
import { createRetireStrataIndexPlugin } from './retire-strata-index.js';
import { checkNodeFit, checkTurnCaps, LARGEST_SERVICE_SET_MIB } from './turn-caps.js';
import { parseContentOrigin, type ParsedContentOrigin } from './content-origin.js';
import { createChannelWebServerPlugin } from '@ax/channel-web/server';
import { createChannelSlackPlugin } from '@ax/channel-slack';
import {
  createAppsBridgePlugin,
  parseAppsBridgeEnv,
  type AppsBridgeDeployConfig,
} from '@ax/apps-bridge';
import { createOnboardingPlugin, type OnboardingConfig } from '@ax/onboarding';
import { createBlobStoreFsPlugin } from '@ax/blob-store-fs';
import { createBlobStoreS3Plugin } from '@ax/blob-store-s3';

// ---------------------------------------------------------------------------
// @ax/preset-k8s — production assembly: postgres trio + the per-agent /files
// mount resolver + sandbox-k8s + the runners.
//
// Per architecture doc Section 9, a preset is a meta-package: bumping its
// version ships a coordinated release of "k8s mode is now this set of plugin
// versions." The runtime contribution is `createK8sPlugins(config)`, which
// returns the assembled plugin list ready for `bootstrap()`.
//
// Why this lives in a preset and not the CLI:
//   - The CLI assembles the LOCAL profile (sqlite + sandbox-subprocess +
//     session-inmemory). That set is fine for a single laptop and the canary
//     test, but it can't run multi-replica because session/storage/eventbus
//     are in-process.
//   - The k8s profile swaps in the postgres trio (cross-process state),
//     the Filestore /files mount resolver, and sandbox-k8s (pods
//     instead of subprocesses).
//   - The CLI is the one place permitted to import plugins directly
//     (eslint allowlist); presets/** is in the same allowlist for the same
//     reason — they exist to compose plugins.
//
// Order matters for plugin loading. The kernel tops-sorts on declared
// calls/registers, but pushing in a sensible order keeps the intent obvious
// to readers. We mirror the CLI's order for the equivalent plugins:
//   1. database / storage / credentials (stateful base layer)
//   2. eventbus / session (cross-process coordination)
//   3. per-agent /files mount resolver + blob store
//   4. audit-log (subscribes to event.http-egress; calls storage:set)
//   5. http-server / auth / teams (control plane access — Week 9.5)
//   6. sandbox / ipc-http / chat-orchestrator (chat plane)
//   7. mcp-client (tool catalog: tool:register/tool:list; connector tool inventory)
//   8. agents (admin endpoints + agents:resolve gate)
//
// Two kinds of model traffic, and they take different roads:
//   - AGENT traffic goes runner (in the sandbox) -> credential proxy ->
//     provider. It never goes through a host `llm:call` hook.
//   - The host's own helper calls (conversation titles, memory extraction,
//     the skill safety scan) use `llm:call:<provider>`, served by
//     @ax/llm-anthropic and @ax/llm-openrouter, which this preset loads.
// Both are metered by @ax/usage-limits: agent turns via the runner-reported
// `usage` on `chat:turn-end`, helper calls via `llm:usage`.
// ---------------------------------------------------------------------------

const requireFromPreset = createRequire(import.meta.url);

/**
 * Default runner id → binary path map. Resolved against the preset's own
 * URL so pnpm hoisting and prod/dev installs both work.
 *
 * Two runners ship as of PR 3: `'claude-sdk'` → @ax/agent-claude-sdk-runner
 * and `'aisdk'` → @ax/agent-aisdk-runner. The key set MUST match
 * `SUPPORTED_RUNNERS` in @ax/agents — that allow-list is what an agent row's
 * `runner` is validated against, so a key missing here turns a legal agent
 * config into a session-open failure. Both packages are prod dependencies of
 * this preset, which is also what puts them inside the container image
 * (`pnpm deploy --prod` copies the prod dep closure).
 *
 * The `AX_RUNNER_BINARY` env var below deliberately stays a `'claude-sdk'`-only
 * override: it predates the map (it was the single-runner "point the tests at
 * my stub" knob) and its one string has no room for a runner id. Anything
 * needing per-runner paths sets `chat.runnerBinaries` directly, which merges
 * with these defaults key-by-key.
 */
function defaultRunnerBinaries(): Record<string, string> {
  return {
    'claude-sdk': requireFromPreset.resolve('@ax/agent-claude-sdk-runner'),
    aisdk: requireFromPreset.resolve('@ax/agent-aisdk-runner'),
  };
}

const DEFAULT_CHAT_TIMEOUT_MS = 10 * 60_000;

/**
 * Prefix of the per-provider LLM hook (`llm:call:<provider>`). Used to read
 * the provider ids back out of an LLM plugin's manifest, so the titles-model
 * guard below is derived from the plugins this preset actually pushes rather
 * than from a hand-kept list that can drift.
 */
const LLM_CALL_PREFIX = 'llm:call:';

/**
 * Fallback public origin used when no `AX_PUBLIC_BASE_URL` is configured (so
 * `config.auth?.baseURL` is unset). The same `http://<bind-host>:<port>` shape
 * `@ax/onboarding` falls back to (see the `onboardingCfg.baseUrl` default
 * below) — it's the host's bind address, usually wrong for external traffic
 * but ALWAYS defined. We need an always-defined origin because
 * `@ax/mcp-oauth` with `mountRoutes:true` throws at init when `publicOrigin`
 * is empty (the OAuth `redirect_uri` is derived from it). Operators set
 * `AX_PUBLIC_BASE_URL` to pin the canonical origin so the OAuth callback and
 * the better-auth cookie origin agree.
 */
function presetPublicOrigin(config: K8sPresetConfig): string {
  return (
    config.auth?.baseURL ?? `http://${config.http.host}:${config.http.port}`
  );
}

const COOKIE_KEY_BYTES = 32;

/**
 * Parse the http cookie signing key from the preset config's string form
 * (64 hex chars OR 44 base64 chars → 32 raw bytes). Mirrors the parser
 * inside @ax/http-server (which we can't import — Invariant I2 — even
 * though the preset itself is on the cross-plugin allowlist, copying the
 * three-line check keeps the contract here legible).
 */
function parseCookieKeyString(raw: string): Buffer {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new PluginError({
      code: 'invalid-cookie-key',
      plugin: '@ax/preset-k8s',
      message:
        'http.cookieKey is required (32 bytes; 64 hex chars or 44 base64 chars)',
    });
  }
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  const b64 = Buffer.from(raw, 'base64');
  if (b64.length === COOKIE_KEY_BYTES) return b64;
  throw new PluginError({
    code: 'invalid-cookie-key',
    plugin: '@ax/preset-k8s',
    message:
      'http.cookieKey must be 32 bytes (64 hex chars or 44 base64 chars)',
  });
}

/**
 * Discriminated union for the blob backend (out-of-git design Part A). Exactly
 * one registers the storage-agnostic `blob:*` hook per deployment, mirroring
 * the storage `sqlite` / `postgres` split.
 *
 *   - `fs`: `@ax/blob-store-fs` writes content-addressed files under `root`
 *     (single-replica RWO PVC; the default — cheapest, zero new deps).
 *   - `s3`: `@ax/blob-store-s3` talks to one S3-compatible bucket (MinIO in
 *     kind dev parity, GCS via its S3 endpoint + Workload Identity in prod,
 *     AWS S3, R2). Multi-replica-safe.
 *
 * For `s3`, `accessKeyId` / `secretAccessKey` are DEV / MinIO only (sourced
 * from a k8s Secret, never committed). Omit them in prod so the SDK's default
 * credential provider chain (Workload Identity / IRSA / metadata) supplies
 * short-lived creds — NO static keys in the tree.
 *
 * NOTE: `bucket` / `endpoint` / `region` are deployment config — they are NOT
 * `blob:*` hook payload fields (invariant I1; the hook surface stays
 * storage-agnostic).
 */
export type K8sBlobConfig =
  | { backend: 'fs'; root: string }
  | {
      backend: 's3';
      bucket: string;
      endpoint?: string;
      region?: string;
      forcePathStyle?: boolean;
      accessKeyId?: string;
      secretAccessKey?: string;
      keyPrefix?: string;
    };

export interface K8sPresetConfig {
  /**
   * Postgres pool config used by @ax/database-postgres + @ax/storage-postgres.
   * (Storage doesn't take its own connection — it reaches the shared pool
   * via `database:get-instance`.)
   */
  database: {
    connectionString: string;
    poolMax?: number;
  };
  /**
   * Eventbus opens its OWN dedicated pg.Client for LISTEN/NOTIFY — pooled
   * connections can't hold a LISTEN binding through idle returns. So this
   * is intentionally a separate connectionString (typically the same DSN).
   */
  eventbus: {
    connectionString: string;
  };
  /**
   * Same deal: session-postgres opens its own pool + listen client because
   * inbox claim-work blocks on LISTEN. Configured separately.
   */
  session: {
    connectionString: string;
    poolMax?: number;
  };
  /**
   * Blob backend selection (out-of-git design Part A). Discriminated on
   * `backend`. Exactly one of @ax/blob-store-fs / @ax/blob-store-s3 registers
   * the storage-agnostic `blob:*` hook. REQUIRED — there is no derived
   * default: the fs root is whatever the deployment names, never a path
   * guessed from other config. (A blob root that silently moved would orphan
   * every stored blob.)
   *
   * The Helm chart drives this via `blob.backend: fs|s3` + the env vars
   * `AX_BLOB_BACKEND` / `AX_BLOB_FS_ROOT` / `AX_BLOB_S3_*`; the host entrypoint
   * reads those (via `blobConfigFromEnv`) and constructs this config.
   */
  blob: K8sBlobConfig;
  /**
   * filestore-user-files (design §4) — the durable per-agent user-files mount
   * backed by a Google Cloud Filestore (managed NFS) export. When set, the
   * preset loads `@ax/workspace-filestore` (registers `sandbox:resolve-mounts`),
   * which hands each agent an `nfs` mount at `mountPath` (default `/files`)
   * confined to its own `subPath=<agentId>` subtree. Every real deployment
   * sets it: `loadK8sConfigFromEnv` refuses to boot without
   * `AX_FILESTORE_SERVER`, and the sandbox providers refuse an owned session
   * that has no durable home. The field stays optional on this TYPE only so
   * test compositions can bring `@ax/workspace-localdir` instead; with neither
   * resolver loaded, owned sessions are refused rather than opened without a
   * `/files` home. The chart drives this via
   * `sandbox.filestore.{server,exportPath,mountPath}` → the env vars
   * `AX_FILESTORE_SERVER` / `AX_FILESTORE_EXPORT_PATH` / `AX_FILESTORE_MOUNT_PATH`.
   *
   * Filestore provisioning is out-of-band (terraform/gcloud) — the chart only
   * consumes `server`/`exportPath`, it does not create the instance.
   */
  filestore?: {
    server: string;
    exportPath: string;
    mountPath?: string;
  };
  /**
   * Pod template + readiness/limits config for sandbox-k8s. All fields
   * optional; defaults live in @ax/sandbox-k8s/src/config.ts.
   */
  sandbox?: {
    sharedPool?: Omit<SharedPoolConfig, 'runnerBinaries'>;
    backend?: 'pod' | 'agent-sandbox';
    agentSandboxApiVersion?: 'v1alpha1' | 'v1beta1';
    namespace?: string;
    image?: string;
    runtimeClassName?: string;
    imagePullSecrets?: string[];
    cpuLimit?: string;
    memoryLimit?: string;
    cpuRequest?: string;
    memoryRequest?: string;
    activeDeadlineSeconds?: number;
    /** Chart caps for service sidecars (sandbox.serviceMax, serviceStorageDefaultMiB). */
    serviceCpuLimitMaxMillis?: number;
    serviceMemoryLimitMaxMiB?: number;
    serviceStorageDefaultMiB?: number;
    /** sandbox.runnerMax.memoryMiB and sandbox.nodeAllocatableMiB, for the boot-time fit check. */
    runnerMaxMemoryMiB?: number;
    /** sandbox.runnerMax.cpuMillis: the ceiling for an agent's runner CPU. */
    runnerMaxCpuMillis?: number;
    nodeAllocatableMiB?: number;
    readinessPollMs?: number;
    readinessTimeoutMs?: number;
    /**
     * Node-filesystem path that backs `/var/run/ax` in BOTH the host
     * pod and every runner pod, so the credential-proxy's Unix socket
     * + CA cert are reachable cross-pod. See sandbox-k8s/config.ts for
     * the full security caveat. Empty / unset = no shared mount; the
     * runner crashes at boot with `missing AX_PROXY_*`.
     *
     * Mutually exclusive with `proxyEndpoint` (sandbox-k8s rejects both).
     */
    proxySocketHostPath?: string;
    /**
     * Cluster-reachable URL of the credential-proxy TCP Service (TASK-149,
     * the production-gVisor posture — GKE Sandbox bans hostPath). When set,
     * runner pods get NO proxy hostPath mount; pod-spec stamps the proxy
     * endpoint + delivers the MITM CA as an env var. Mutually exclusive with
     * `proxySocketHostPath`. See sandbox-k8s/config.ts.
     */
    proxyEndpoint?: string;
    /**
     * Path where the WHOLE durable user-files export is mounted READ-ONLY into
     * the HOST pod. Set → `sandbox:read-user-files` reads an agent's subtree
     * directly (`<root>/<agentId>`); unset → the provider falls back to a
     * short-lived reader pod per call. See sandbox-k8s/config.ts for the
     * security note — this is the knob that turns cross-tenant isolation on
     * this path from structural into code.
     */
    userFilesHostReadRoot?: string;
  };
  /**
   * IPC listener config — the host pod's @ax/ipc-http TCP listener that
   * runner pods connect to. `hostIpcUrl` is required (no useful default;
   * it depends on the chart's Service config). `host`/`port` default to
   * '0.0.0.0' / 8080 — the bind address inside the host pod.
   */
  ipc: {
    /** Host the @ax/ipc-http listener binds to. Default '0.0.0.0'. */
    host?: string;
    /** Port the @ax/ipc-http listener binds to. Default 8080. */
    port?: number;
    /**
     * Cluster-internal URL the runner pods use to reach the host's IPC
     * listener (e.g. `http://ax-next-host.ax-next.svc.cluster.local:80`).
     * Required — there is no useful default; the right value comes from
     * the chart's Service config (Task 12 wires the env-read).
     */
    hostIpcUrl: string;
  };
  /**
   * Chat orchestrator overrides. `runnerBinaries` defaults to the two shipped
   * runners (`'claude-sdk'` → @ax/agent-claude-sdk-runner, `'aisdk'` →
   * @ax/agent-aisdk-runner); tests/embedders may override or extend it.
   * A partial override merges with the defaults rather than replacing them,
   * so setting one runner's path doesn't lose the other's default.
   */
  chat?: {
    runnerBinaries?: Record<string, string>;
    chatTimeoutMs?: number;
    /**
     * chat.maxTurnMinutes, checked at boot against the pod deadline. The
     * orchestrator clamps an agent's own turn limit to it.
     */
    maxTurnMinutes?: number;
    /** chat.maxIdleMinutes: the orchestrator clamps an agent's own idle time to it. */
    maxIdleMinutes?: number;
    /** chat.maxServiceSandboxesPerAgent: live sandboxes with a service set one agent may hold. */
    maxServiceSandboxesPerAgent?: number;
    oneShot?: boolean;
  };
  /**
   * Auto-titling model override. @ax/llm-anthropic, @ax/llm-openrouter and
   * @ax/conversation-titles load UNCONDITIONALLY (each provider plugin
   * resolves its key from the credential store at call time, so titles don't
   * need a boot-time host key);
   * conversations get a one-line title after the first assistant turn
   * (`ifNull: true`, never clobbers a user rename). When no credential resolves
   * at all the title call errors and the best-effort subscriber skips, leaving
   * the title null.
   *
   * `model` uses the `<provider>/<model-id>` convention; the titles plugin
   * splits on the first `/` and dispatches `llm:call:${provider}`; the preset
   * rejects at construction any provider it has no registrant for. Default:
   * `'anthropic/claude-haiku-4-5-20251001'`. `loadK8sConfigFromEnv` always sets
   * this (default or `AX_TITLE_MODEL`); when the whole field is omitted the
   * preset falls back to the default model.
   */
  titles?: {
    model?: string;
  };
  /**
   * Load the host-side LLM TOOLS bundle (@ax/web-tools). UNLIKE auto-titling,
   * it constructs its own Anthropic client from `ANTHROPIC_API_KEY` at init,
   * so it requires a shared host key in the boot env. `loadK8sConfigFromEnv`
   * sets this iff `ANTHROPIC_API_KEY` is present; a deploy without it gets
   * titles (off the DB credential) but not the host tools.
   */
  hostLlmTools?: boolean;
  /**
   * Hosts `web_extract` may read from without stopping to ask anybody
   * (TASK-330). The operator's half of the egress allowlist: an entry here
   * applies to everyone on the deployment, and is the only kind of entry no
   * individual can mint — the other kind is written when a person approves a
   * hold, and belongs to that person alone.
   *
   * DEFAULTS TO NOTHING, and leave it that way unless a site genuinely needs to
   * be silent for everybody. An empty list does not break a deployment: the
   * first read of a new site is HELD for one approval, not refused. Seeding it
   * to dodge the prompt is seeding away the feature.
   *
   * Set from `AX_WEB_EXTRACT_ALLOWED_HOSTS` (comma-separated) by
   * `loadK8sConfigFromEnv`. A malformed entry is skipped with a warning at
   * init rather than failing the boot — one typo must not take the host down.
   *
   * BARE ASCII HOSTNAMES ONLY: no scheme, no port, no path, no wildcard, no
   * trailing dot, and no non-ASCII. An internationalised domain has to be given
   * in its punycode form (`xn--mnchen-3ya.de`, not `münchen.de`), because that
   * is what `URL.hostname` produces at match time and matching is exact. A
   * unicode entry is skipped with a warning, so the symptom is a host that
   * silently "did not take" — check the init log if one seems to be ignored.
   */
  webExtractAllowedHosts?: string[];
  /**
   * @ax/http-server config. The host listener that serves /admin/*, /auth/*,
   * /admin/me, /admin/sign-out, and (Week 10-12) the admin UI. Distinct from
   * the @ax/ipc-http listener above — that one is the runner-pod ↔ host
   * back-channel and never faces public traffic.
   *
   * `cookieKey` accepts either 64 hex chars or 44 base64 chars (32-byte key).
   * It's parsed by the preset and handed to the plugin as a Buffer. We
   * deliberately keep the string form on the preset config so the type is
   * JSON-serializable for the chart's ConfigMap path.
   *
   * `allowedOrigins` is the exact-match CSRF allow-list for state-changing
   * methods. The admin UI's origin (Week 10-12) lands here; for now the
   * chart provides whatever the operator sets via env.
   */
  http: {
    /** Bind address. Default '0.0.0.0' for in-cluster; '127.0.0.1' for tests. */
    host: string;
    /** Bind port. Pass 0 for OS-assigned (tests). */
    port: number;
    /** 32-byte signing key as 64 hex chars or 44 base64 chars. */
    cookieKey: string;
    /** Exact-match CSRF allow-list. Empty allows only X-Requested-With callers. */
    allowedOrigins: string[];
  };
  /**
   * The artifact content origin (spec §6.5): a second listener, on a different
   * site from the app, that serves agent-made HTML and images under signed,
   * short-lived view tokens. `loadK8sConfigFromEnv` always sets it, from
   * AX_CONTENT_ORIGIN / AX_CONTENT_PORT / AX_CONTENT_FRAME_ANCESTORS (see
   * content-origin.ts). Configs built in code may omit it; then no listener
   * starts and minting a view token answers `unavailable`.
   *
   * Single host replica only: the view-token key is 32 random bytes made per
   * process, so a second replica would refuse the first one's tokens. The
   * chart's validateHostReplicas already pins replicas to 1.
   */
  contentOrigin?: ParsedContentOrigin;
  /**
   * The apps connector bridge (@ax/apps-bridge): where its own listener binds
   * and which outside platform it trusts. `loadK8sConfigFromEnv` sets it from
   * AX_APPS_BRIDGE_* when AX_APPS_BRIDGE_PLATFORM_ID is set, and leaves it
   * unset otherwise. Unset: the plugin still loads (it owns the settings
   * routes and the link tables) but starts no listener.
   */
  appsBridge?: AppsBridgeDeployConfig;
  /**
   * @ax/auth-better config. Auth-better is config-light by design — providers
   * (google / github) live exclusively in the `auth_providers`
   * DB table managed by Phase 1's `/admin/auth/providers/*` CRUD. There is no
   * env-driven provider config; the operator walks the onboarding wizard at
   * `/setup/*` (Phase 2) and adds providers from the admin UI (Phase 3.5).
   *
   * `sessionLifetimeSeconds` is the only field worth surfacing here — it
   * controls the Set-Cookie `max-age` on completed bootstrap sessions.
   *
   * `trustedOrigins` bounds which origins better-auth will honor for
   * sign-in / OAuth callback / CSRF-token-bearing forms. Default is
   * `['*']` (test-friendly); production should pin to the canonical
   * public base URL. When `loadK8sConfigFromEnv` sees `AX_PUBLIC_BASE_URL`
   * set, it defaults `trustedOrigins` to `[AX_PUBLIC_BASE_URL]`.
   */
  auth?: {
    /** Session cookie lifetime. Default 7 days (auth-better default). */
    sessionLifetimeSeconds?: number;
    /**
     * Origins better-auth treats as trusted for CSRF/OAuth callback
     * gating. Default `['*']` — production hosts SHOULD pin (the env
     * loader does this automatically when AX_PUBLIC_BASE_URL is set).
     */
    trustedOrigins?: string[];
    /**
     * Canonical public origin better-auth uses to build OAuth redirect
     * URIs and validate callbacks. The env loader sets this to the
     * AX_PUBLIC_BASE_URL origin when set, pinning `redirect_uri` to the
     * canonical host (so Google's configured callback matches) and
     * silencing better-auth's "Base URL is not set" warning.
     */
    baseURL?: string;
    /**
     * Stable secret for better-auth (OAuth state + at-rest OAuth-token
     * encryption). MUST be stable across restarts — rotating it makes
     * existing encrypted OAuth tokens undecryptable.
     */
    secret?: string;
  };
  /**
   * Phase 2 — credential-proxy socket override. Defaults to
   * `/var/run/ax/proxy.sock` (matches the helm chart's emptyDir mount
   * point on host pods). Tests pass a per-test tmpdir so unprivileged
   * users can bind. Production deploys leave this unset.
   *
   * `caDir` overrides where the MITM CA private key + cert PEM live;
   * defaults to `~/.ax/proxy-ca` inside the credential-proxy plugin.
   * Tests override to keep cruft out of the user's home; production
   * leaves this unset (or sets a chart-mounted persistent path).
   */
  credentialProxy?: {
    socketPath?: string;
    caDir?: string;
    /**
     * TASK-149 — TCP listen port. When set, the credential-proxy listens on
     * `0.0.0.0:<tcpPort>` instead of a Unix socket, and `advertisedEndpoint`
     * (below) is the cluster Service URL `proxy:open-session` returns. The
     * production-gVisor posture; mutually exclusive with `socketPath`.
     */
    tcpPort?: number;
    /**
     * TASK-149 — cluster-reachable `tcp://host:port` Service URL the proxy
     * advertises to runner pods (the bind address `0.0.0.0:<port>` isn't
     * dialable cross-pod). Required alongside `tcpPort` for the TCP posture.
     */
    advertisedEndpoint?: string;
  };
  /**
   * When true, load @ax/credentials-admin-routes — mounts
   * /admin/credentials* (admin-only reads over the full scope axis) and the
   * /admin|/settings/destinations/* credential write routes.
   * Off by default; the chart flips it via
   * `--set credentials.admin.enabled=true` which in turn sets
   * `AX_CREDENTIALS_ADMIN_ENABLED=true` on the host pod.
   *
   * Requires `AX_CREDENTIALS_KEY` (already required by @ax/credentials,
   * so this flag inherits the same precondition).
   *
   * OAuth start/finish routes do NOT live in this plugin — Phase 3 adds
   * them on top of an in-memory pending-state holder. This is CRUD-only.
   */
  credentialsAdmin?: boolean;
  /**
   * JIT open-mode gate (design decision #5, §10). When `true`, the deployment
   * loads the built-in starter skills into the chat orchestrator (lowest-
   * precedence materialization). OFF by default — opt-in per deployment.
   *
   * Set by `loadK8sConfigFromEnv` from `AX_ALLOW_USER_INSTALLED_SKILLS`
   * (the chart's `skills.allowUserInstalled=true`).
   */
  allowUserInstalledSkills?: boolean;
  /**
   * @ax/connector-directory (TASK-1100) -- the host's own copy of the public
   * MCP Registry, searchable from Admin > Connectors. The plugin always loads
   * (the `connectors:directory-search` hook must exist); `enabled` decides
   * whether it syncs and whether it remembers which connectors were set up from
   * it. Absent means OFF, so a hand-built config never reaches the network.
   * Set by `loadK8sConfigFromEnv` from `AX_CONNECTOR_DIRECTORY_ENABLED`,
   * `AX_CONNECTOR_DIRECTORY_REGISTRY_URL` and `AX_CONNECTOR_DIRECTORY_VERIFIED_ONLY`
   * (the chart's `connectorDirectory.*`). `fetchImpl` is for tests only.
   */
  connectorDirectory?: {
    enabled?: boolean;
    registryUrl?: string;
    verifiedPublishersOnly?: boolean;
    fetchImpl?: typeof fetch;
  };
  /**
   * @ax/channel-slack (TASK-1093) -- connect a Slack workspace from Admin >
   * Slack. Always loaded, with nothing to configure: its public origin is
   * `presetPublicOrigin(config)` (only an https one can connect), and its
   * secrets live in the credentials vault. It reaches nothing until an admin
   * connects a workspace. `fetchImpl` is for tests only.
   */
  channelSlack?: {
    fetchImpl?: typeof fetch;
  };
  /**
   * @ax/onboarding — first-run wizard. When set, the plugin loads and
   * serves the bootstrap wizard at /setup/*. The plugin reads
   * AX_BOOTSTRAP_TOKEN from process.env automatically; set `publicBaseUrl`
   * to override the URL printed in the boot banner (defaults to
   * `http://<http.host>:<http.port>`, which is the bind address and
   * usually wrong for external traffic).
   *
   * The field is populated by `loadK8sConfigFromEnv` from
   * `AX_PUBLIC_BASE_URL`. Always loaded — the field controls the config
   * passed to the plugin, not whether it loads.
   */
  onboarding?: {
    /** Operator-facing URL printed in the stdout banner and link. */
    publicBaseUrl?: string;
  };
  /**
   * Optional static-file serving (production single-binary mode). When
   * set, mounts `@ax/static-files` after the API routes so it serves
   * channel-web's bundle on otherwise-unmatched paths. SPA fallback
   * defaults to `true` (returns `index.html` for unknown paths so
   * client-side routing works). Leave unset for dev — Vite handles
   * static + proxy in dev.
   */
  staticFiles?: {
    /** Absolute path to the directory to serve (e.g., channel-web/dist). */
    dir: string;
    /** URL pattern, defaults to `/*`. */
    mountPath?: string;
    /**
     * SPA fallback (default `true` = serve `index.html` on miss).
     * Pass a string to use a different fallback file; pass `false`
     * to return 404 on miss.
     */
    spaFallback?: boolean | string;
  };
}

/**
 * Build the production plugin list for k8s mode. Pass the result straight to
 * `bootstrap({ bus, plugins, config: {} })` from @ax/core.
 *
 * Note: the runner binary resolution relies on runtime environment (the
 * lookup walks node_modules). That's intentional — resolved paths are not
 * in the JSON config schema. Anthropic credentials live in the credentials
 * store (admin-seeded via /admin/credentials, Phase 9.5) and are resolved
 * by the credential-proxy at proxy:open-session time, not at plugin init.
 */
// sandbox-k8s's own default for activeDeadlineSeconds (config.ts): 6 h.
const DEFAULT_POD_DEADLINE_SECONDS = 21600;

/**
 * channel-web's stream-buffer sizing hint (B1): the chat timeout and, when the
 * chart caps turns, that cap in ms — a per-agent turn limit can reach it. One
 * helper so every preset that loads channel-web (k8s, and memory, which
 * re-adds its own) passes the same thing.
 */
export function channelWebTurnSizing(
  chat: { chatTimeoutMs?: number; maxTurnMinutes?: number } | undefined,
): { chatTimeoutMs: number; maxTurnMs?: number } {
  return {
    chatTimeoutMs: chat?.chatTimeoutMs ?? DEFAULT_CHAT_TIMEOUT_MS,
    ...(chat?.maxTurnMinutes !== undefined ? { maxTurnMs: chat.maxTurnMinutes * 60_000 } : {}),
  };
}

export function createK8sPlugins(config: K8sPresetConfig): Plugin[] {
  const plugins: Plugin[] = [];

  // ----- 1. stateful base layer ------------------------------------------
  // database-postgres owns the shared pg.Pool. storage-postgres reaches it
  // via `database:get-instance` (not a direct import — invariant I2).
  plugins.push(
    createDatabasePostgresPlugin({
      connectionString: config.database.connectionString,
      ...(config.database.poolMax !== undefined
        ? { poolMax: config.database.poolMax }
        : {}),
    }),
  );
  plugins.push(createStoragePostgresPlugin());

  // Credentials: facade over the storage-blob seam. The default backend
  // (@ax/credentials-store-db) wraps storage:get/storage:set with the
  // `credential:` key prefix; the facade owns AES-256-GCM and the
  // consumer-facing credentials:get/set/delete contract. Init throws if
  // AX_CREDENTIALS_KEY isn't in env.
  plugins.push(createCredentialsStoreDbPlugin());
  // envFallback: the chart already plumbs ANTHROPIC_API_KEY into the
  // host pod's env (from the operator-supplied Secret). Wire it as the
  // universal fallback for the canonical `anthropic-api` ref so the
  // kind goldenpath works without an extra "now go seed credentials"
  // step. Multi-tenant deployments should leave this empty and seed
  // per-user via the credentials admin surface (see SECURITY.md).
  plugins.push(
    createCredentialsPlugin({
      envFallback: { 'anthropic-api': 'ANTHROPIC_API_KEY' },
    }),
  );

  // I12 — provider credentials are API-key-only across the default UI/preset.
  // The default k8s preset advertises only `kind: api-key` via
  // /admin/credentials/kinds. Adding a new credential kind means a new
  // plugin that registers `credentials:resolve:<kind>` (and the matching
  // login/exchange surface, if it's an OAuth flow) pushed before
  // createCredentialsPlugin.

  // Phase 2 — credential-proxy on a Unix socket. The host pod mounts an
  // emptyDir at /var/run/ax (helm template); the proxy listens on
  // <mount>/proxy.sock. Sandbox pods get the SAME emptyDir mounted via
  // the pod template, so they can dial the socket directly. The runner-
  // side @ax/credential-proxy-bridge converts that to a loopback TCP
  // port inside the sandbox before HTTP(S)_PROXY-aware libraries reach
  // it. (Off-the-shelf libraries can't dial a Unix socket directly.)
  //
  // Real Anthropic credentials are seeded by the admin via the standard
  // credentials store (POST /admin/credentials, Phase 9.5); the proxy
  // resolves them at proxy:open-session time and substitutes the
  // ax-cred:<hex> placeholder into outbound headers mid-flight.
  // TASK-149: two transports. TCP-Service (production gVisor — GKE Sandbox
  // bans hostPath) when `tcpPort` is set; Unix-socket-over-hostPath (kind /
  // single-node) otherwise. They are mutually exclusive — the chart's values
  // pick one. `advertisedEndpoint` is the cluster Service URL open-session
  // returns in TCP mode (the bind address 0.0.0.0:<port> isn't dialable
  // cross-pod).
  const tcpPort = config.credentialProxy?.tcpPort;
  // Empty string counts as MISSING (codex P3) — a hand-rolled config with
  // `advertisedEndpoint: ''` would otherwise slip past the guard and let
  // buildEndpointString fall back to advertising the undialable bind address.
  const advertisedEndpoint =
    config.credentialProxy?.advertisedEndpoint !== undefined &&
    config.credentialProxy.advertisedEndpoint.length > 0
      ? config.credentialProxy.advertisedEndpoint
      : undefined;
  if (tcpPort !== undefined && advertisedEndpoint === undefined) {
    // Defense in depth (codex P2): the env loader already rejects this, but a
    // hand-rolled config could still reach here. Without an advertised
    // endpoint the proxy advertises its bind address (0.0.0.0:<port>), which
    // cross-pod runners can't dial.
    throw new PluginError({
      code: 'invalid-config',
      plugin: '@ax/preset-k8s',
      message:
        'credentialProxy.tcpPort requires a non-empty credentialProxy.advertisedEndpoint — the bind address is not dialable cross-pod',
    });
  }
  const credentialProxyCfg: Parameters<typeof createCredentialProxyPlugin>[0] =
    tcpPort !== undefined
      ? {
          listen: { kind: 'tcp', host: '0.0.0.0', port: tcpPort },
          advertisedEndpoint: advertisedEndpoint!,
        }
      : {
          listen: {
            kind: 'unix',
            path: config.credentialProxy?.socketPath ?? '/var/run/ax/proxy.sock',
          },
        };
  if (config.credentialProxy?.caDir !== undefined) {
    credentialProxyCfg.caDir = config.credentialProxy.caDir;
  }
  plugins.push(createCredentialProxyPlugin(credentialProxyCfg));

  // ----- 2. cross-process coordination ----------------------------------
  // Eventbus and session each own a dedicated LISTEN client.
  plugins.push(
    createEventbusPostgresPlugin({
      connectionString: config.eventbus.connectionString,
    }),
  );
  plugins.push(
    createSessionPostgresPlugin({
      connectionString: config.session.connectionString,
      ...(config.session.poolMax !== undefined
        ? { poolMax: config.session.poolMax }
        : {}),
    }),
  );

  // filestore-user-files (design §4) — the durable per-agent user-files mount
  // resolver. When a Filestore export is configured (always, via the env
  // loader), load @ax/workspace-filestore: it registers
  // `sandbox:resolve-mounts`, which @ax/sandbox-k8s calls (optionalCall) to
  // realize each session's per-agent `nfs` mount. The NFS sibling of the CLI's @ax/workspace-localdir — exactly
  // one mount resolver loads per deployment. The env loader always supplies it;
  // a test composition that omits it gets no resolver, and the sandbox
  // provider then refuses owned sessions (there is no emptyDir-only fallback).
  if (config.filestore !== undefined) {
    plugins.push(
      createWorkspaceFilestorePlugin({
        backing: {
          server: config.filestore.server,
          exportPath: config.filestore.exportPath,
        },
        ...(config.filestore.mountPath !== undefined
          ? { mountPath: config.filestore.mountPath }
          : {}),
      }),
    );
  }

  // ----- 3b. blob store (out-of-git design Part A) -----------------------
  // The storage-agnostic content-addressed blob:* substrate. Exactly ONE
  // backend registers blob:put/get/stat/delete per deployment — registering
  // two would make bootstrap throw (the kernel rejects duplicate registrants).
  // Mirrors the storage sqlite/postgres split. `config.blob` is required: the
  // fs root is explicit config (the chart stamps it from `blob.fs.root`),
  // never derived from other config. The s3 backend (MinIO dev / GCS+Workload-Identity prod) is the
  // multi-replica-safe path.
  if ((config.blob as K8sBlobConfig | undefined) === undefined) {
    throw new Error(
      'K8sPresetConfig.blob is required: pass the blob backend explicitly (the chart stamps AX_BLOB_FS_ROOT from blob.fs.root)',
    );
  }
  const blobConfig: K8sBlobConfig = config.blob;
  if (blobConfig.backend === 's3') {
    const s3Cfg: Parameters<typeof createBlobStoreS3Plugin>[0] = {
      bucket: blobConfig.bucket,
    };
    if (blobConfig.endpoint !== undefined) s3Cfg.endpoint = blobConfig.endpoint;
    if (blobConfig.region !== undefined) s3Cfg.region = blobConfig.region;
    if (blobConfig.forcePathStyle !== undefined) {
      s3Cfg.forcePathStyle = blobConfig.forcePathStyle;
    }
    if (blobConfig.accessKeyId !== undefined) {
      s3Cfg.accessKeyId = blobConfig.accessKeyId;
    }
    if (blobConfig.secretAccessKey !== undefined) {
      s3Cfg.secretAccessKey = blobConfig.secretAccessKey;
    }
    if (blobConfig.keyPrefix !== undefined) s3Cfg.keyPrefix = blobConfig.keyPrefix;
    plugins.push(createBlobStoreS3Plugin(s3Cfg));
  } else {
    plugins.push(createBlobStoreFsPlugin({ root: blobConfig.root }));
  }

  // ----- 4. audit log ----------------------------------------------------
  // Subscribes to event.http-egress and writes one row per egress via
  // storage:set. Push order isn't load-bearing — the kernel finishes init
  // (and therefore wires every subscriber) before any hook fires — but we
  // keep audit-log near the storage layer because that's its only call.
  plugins.push(auditLogPlugin());

  // validator-skill registers `skills:scan`, the content scan @ax/skills runs
  // on every proposed skill (accept-but-annotate: a hit quarantines). Push
  // order isn't load-bearing; we keep it next to audit-log because both are
  // small plugins with no dependencies of their own.
  plugins.push(createValidatorSkillPlugin());
  // validator-identity registers `identity:scan` (TASK-989): the pure,
  // write-time injection check @ax/agents runs on every identity, soul and
  // Instructions save, failing closed without it. Both validators subscribe to
  // nothing since TASK-995 removed the git tier and its pre-apply vetoes.
  plugins.push(createValidatorIdentityPlugin());
  // TASK-150: validator-service registers `services:validate` — the neutral
  // dev-SERVICE descriptor validator (digest-pin I8, descriptor caps, named
  // rejection of smuggled backend vocab I2). A pure, no-dep service hook (no
  // spawn / file I/O / DB / network), same observe-only shape as the validators
  // above. Loaded unconditionally (CLI/k8s parity). OPENS the half-wired window:
  // the validator + the `services` schema field exist, but nothing folds a
  // service descriptor onto a session yet.
  plugins.push(createValidatorServicePlugin());
  plugins.push(createRoutinesPlugin());

  // Phase D: admin routes for the Routines modal. Mounts /settings/routines/*
  // against the same http listener. Loaded unconditionally alongside @ax/routines
  // — there's no separate opt-in flag because the modal is the primary
  // observability surface for routine fires, and the routines plugin itself
  // is already unconditional in this preset.
  plugins.push(createRoutinesAdminRoutesPlugin());

  // @ax/branding owns the operator-configurable product name + logo. It mounts
  // a PUBLIC read/serve surface (GET /api/branding[/logo/:variant] — read by
  // the login page + setup wizard pre-auth) and an ADMIN write surface (PUT
  // /admin/branding). It persists a pointer record via storage:* (key
  // settings:branding) and the logo bytes via blob:*; both, plus http-server +
  // auth, are wired by the kernel's topo-sort before this plugin's init runs.
  plugins.push(createBrandingPlugin());

  // ----- 5. control-plane access (Week 9.5) -----------------------------
  // http-server provides the public-facing listener. auth registers the
  // /auth/* + /admin/{me,sign-out} routes and the auth:require-user gate
  // every admin endpoint depends on. teams owns /admin/teams* and the
  // teams:* hooks the agents-plugin's team-visibility ACL calls.
  //
  // Boot order: the kernel topologically sorts on `manifest.calls`
  // (http:register-route → @ax/http-server, auth:require-user → @ax/auth),
  // so even if we shuffled the array the kernel would init http-server
  // before auth before agents/teams. We push in the conceptual order to
  // keep the intent legible to readers.
  plugins.push(
    createHttpServerPlugin({
      host: config.http.host,
      port: config.http.port,
      cookieKey: parseCookieKeyString(config.http.cookieKey),
      allowedOrigins: config.http.allowedOrigins,
    }),
  );

  // @ax/auth-better — DB-driven providers, no env config. The admin walks
  // the onboarding wizard once (Phase 2 → /setup/*) to mint the bootstrap
  // user, then adds providers via the admin UI (Phase 3.5 → /admin/auth/*).
  // The `auth_providers` table is hot-reloaded — adds / edits / disables
  // are live within a request without a kernel restart.
  const authBetterCfg: AuthBetterConfig = {};
  if (config.auth?.sessionLifetimeSeconds !== undefined) {
    authBetterCfg.sessionLifetimeSeconds = config.auth.sessionLifetimeSeconds;
  }
  if (config.auth?.trustedOrigins !== undefined) {
    authBetterCfg.trustedOrigins = config.auth.trustedOrigins;
  }
  if (config.auth?.baseURL !== undefined) {
    authBetterCfg.baseURL = config.auth.baseURL;
  }
  if (config.auth?.secret !== undefined) {
    authBetterCfg.secret = config.auth.secret;
  }
  plugins.push(createAuthBetterPlugin(authBetterCfg));

  // ----- 5b. first-run wizard -------------------------------------------
  // @ax/onboarding mounts the bootstrap wizard at /setup/*. It runs the
  // migration on init and initializes the bootstrap token from
  // AX_BOOTSTRAP_TOKEN (env) or generates one fresh. The plugin needs
  // http:register-route (loaded above) + auth:create-bootstrap-user /
  // auth:complete-bootstrap-user (provided by auth-better, loaded just
  // above) + db:transact + credentials:set + agents:create (all loaded).
  //
  // `baseUrl` is the operator-facing URL stamped into the boot banner so
  // the operator knows where to point their browser. Defaults to
  // `http://<bind-host>:<port>` which is the internal bind address and
  // usually wrong for external traffic; operators set AX_PUBLIC_BASE_URL
  // to override.
  //
  // I3 — half-wired window CLOSES here: after this push, `ax-next serve`
  // in a k8s deploy exposes the wizard at /setup.
  const onboardingCfg: OnboardingConfig = {
    baseUrl: config.onboarding?.publicBaseUrl ?? `http://${config.http.host}:${config.http.port}`,
  };
  plugins.push(createOnboardingPlugin(onboardingCfg));

  // teams: mountAdminRoutes:true so /admin/teams* lands alongside the rest
  // of the admin surface. The plugin's manifest expands `calls` to include
  // http:register-route + auth:require-user when this flag is set, which
  // is exactly what the kernel's topo-sort needs to see.
  plugins.push(createTeamsPlugin({ mountAdminRoutes: true }));

  // ----- 6. chat plane ---------------------------------------------------
  // sandbox-k8s registers `sandbox:open-session`. No subprocess fallback
  // here — this preset is k8s-only.
  const sandboxOpts = {
    ...(config.sandbox?.sharedPool ? { sharedPool: { ...config.sandbox.sharedPool,
      runnerBinaries: { ...defaultRunnerBinaries(), ...(config.chat?.runnerBinaries ?? {}) } } } : {}),
    ...(config.sandbox?.backend !== undefined ? { backend: config.sandbox.backend } : {}),
    ...(config.sandbox?.agentSandboxApiVersion !== undefined
      ? { agentSandboxApiVersion: config.sandbox.agentSandboxApiVersion } : {}),
    hostIpcUrl: config.ipc.hostIpcUrl,
    ...(config.sandbox?.namespace !== undefined
      ? { namespace: config.sandbox.namespace }
      : {}),
    ...(config.sandbox?.image !== undefined
      ? { image: config.sandbox.image }
      : {}),
    ...(config.sandbox?.runtimeClassName !== undefined
      ? { runtimeClassName: config.sandbox.runtimeClassName }
      : {}),
    ...(config.sandbox?.imagePullSecrets !== undefined
      ? { imagePullSecrets: config.sandbox.imagePullSecrets }
      : {}),
    ...(config.sandbox?.cpuLimit !== undefined
      ? { cpuLimit: config.sandbox.cpuLimit }
      : {}),
    ...(config.sandbox?.memoryLimit !== undefined
      ? { memoryLimit: config.sandbox.memoryLimit }
      : {}),
    ...(config.sandbox?.cpuRequest !== undefined
      ? { cpuRequest: config.sandbox.cpuRequest }
      : {}),
    ...(config.sandbox?.memoryRequest !== undefined
      ? { memoryRequest: config.sandbox.memoryRequest }
      : {}),
    ...(config.sandbox?.activeDeadlineSeconds !== undefined
      ? { activeDeadlineSeconds: config.sandbox.activeDeadlineSeconds }
      : {}),
    ...(config.sandbox?.runnerMaxCpuMillis !== undefined
      ? { runnerCpuLimitMaxMillis: config.sandbox.runnerMaxCpuMillis }
      : {}),
    ...(config.sandbox?.runnerMaxMemoryMiB !== undefined
      ? { runnerMemoryLimitMaxMiB: config.sandbox.runnerMaxMemoryMiB }
      : {}),
    ...(config.sandbox?.serviceCpuLimitMaxMillis !== undefined
      ? { serviceCpuLimitMaxMillis: config.sandbox.serviceCpuLimitMaxMillis }
      : {}),
    ...(config.sandbox?.serviceMemoryLimitMaxMiB !== undefined
      ? { serviceMemoryLimitMaxMiB: config.sandbox.serviceMemoryLimitMaxMiB }
      : {}),
    ...(config.sandbox?.serviceStorageDefaultMiB !== undefined
      ? { serviceStorageDefaultMiB: config.sandbox.serviceStorageDefaultMiB }
      : {}),
    ...(config.sandbox?.readinessPollMs !== undefined
      ? { readinessPollMs: config.sandbox.readinessPollMs }
      : {}),
    ...(config.sandbox?.readinessTimeoutMs !== undefined
      ? { readinessTimeoutMs: config.sandbox.readinessTimeoutMs }
      : {}),
    ...(config.sandbox?.proxySocketHostPath !== undefined
      ? { proxySocketHostPath: config.sandbox.proxySocketHostPath }
      : {}),
    ...(config.sandbox?.proxyEndpoint !== undefined
      ? { proxyEndpoint: config.sandbox.proxyEndpoint }
      : {}),
    ...(config.sandbox?.userFilesHostReadRoot !== undefined
      ? { userFilesHostReadRoot: config.sandbox.userFilesHostReadRoot }
      : {}),
  };
  plugins.push(createSandboxK8sPlugin(sandboxOpts));

  // Boot checks on the chart's caps. The turn cap must sit well inside the pod
  // deadline (throws); the biggest runner plus a service set should fit a node
  // (warns, because a node's size is often unknown).
  if (config.chat?.maxTurnMinutes !== undefined) {
    checkTurnCaps({
      maxTurnMinutes: config.chat.maxTurnMinutes,
      activeDeadlineSeconds: config.sandbox?.activeDeadlineSeconds ?? DEFAULT_POD_DEADLINE_SECONDS,
    });
  }
  if (config.sandbox?.runnerMaxMemoryMiB !== undefined) {
    const warning = checkNodeFit({
      runnerMaxMiB: config.sandbox.runnerMaxMemoryMiB,
      largestServiceSetMiB: LARGEST_SERVICE_SET_MIB,
      nodeAllocatableMiB: config.sandbox.nodeAllocatableMiB,
    });
    if (warning !== null) process.stderr.write(`[ax] warning: ${warning}\n`);
  }

  plugins.push(
    createIpcHttpPlugin({
      host: config.ipc.host ?? '0.0.0.0',
      port: config.ipc.port ?? 8080,
    }),
  );

  const orchestratorCfg: Parameters<typeof createChatOrchestratorPlugin>[0] = {
    runnerBinaries: { ...defaultRunnerBinaries(), ...(config.chat?.runnerBinaries ?? {}) },
    chatTimeoutMs: config.chat?.chatTimeoutMs ?? DEFAULT_CHAT_TIMEOUT_MS,
    // Keepalive: the channel-web chat UI is multi-turn. Leave the runner warm
    // between turns so a follow-up reuses it (skips pod-create + workspace
    // re-materialize). Idle windows use orchestrator defaults (5 min / 10 s
    // grace) unless the agent sets its own; the pod ceiling is sandbox-k8s
    // activeDeadlineSeconds (6 h).
    keepAlive: true,
    // §6.4(5) — the same ceiling, so a warm pod too old for the agent's turn
    // limit is retired instead of reused. Every sandbox-k8s backend counts it
    // from (about) the open: the pod's activeDeadlineSeconds, or the claim's
    // shutdownTime.
    sandboxMaxLifetimeMs:
      (config.sandbox?.activeDeadlineSeconds ?? DEFAULT_POD_DEADLINE_SECONDS) * 1000,
  };
  // §6.2 — the chart's caps on the agents' own turn limit and idle time.
  // Unset, the orchestrator keeps its own (120 / 60 minutes).
  if (config.chat?.maxTurnMinutes !== undefined) {
    orchestratorCfg.maxTurnMinutes = config.chat.maxTurnMinutes;
  }
  if (config.chat?.maxIdleMinutes !== undefined) {
    orchestratorCfg.maxIdleMinutes = config.chat.maxIdleMinutes;
  }
  // Dev services on demand: this preset's sandbox backend runs service sets,
  // so they are on; the chart's cap, when set, replaces the orchestrator's 10.
  orchestratorCfg.onDemandServices = {
    enabled: true,
    ...(config.chat?.maxServiceSandboxesPerAgent !== undefined
      ? { maxPerAgent: config.chat.maxServiceSandboxesPerAgent }
      : {}),
  };
  if (config.chat?.oneShot !== undefined) {
    orchestratorCfg.oneShot = config.chat.oneShot;
  }
  if (config.allowUserInstalledSkills) {
    orchestratorCfg.builtinSkills = loadBuiltinSkills();
  }
  plugins.push(createChatOrchestratorPlugin(orchestratorCfg));

  // ----- 7. tool catalog -------------------------------------------------
  // The catalog plugin (factory still named `createToolDispatcherPlugin`)
  // registers `tool:register` / `tool:list`. The tool surface is populated
  // entirely by MCP-registered host tools today; built-in bash/file-io
  // descriptors are gone (Phase 6 Task 6 removed their host-side packages
  // — the SDK runner's sandboxed Bash/Read/Write replace them).
  //
  // Both plugins live in @ax/mcp-client now (Slice 2 absorbed the former
  // @ax/tool-dispatcher package). Host MCP servers (`/admin/mcp-servers`)
  // were retired in TASK-792: mcp-client no longer mounts routes or
  // registers tools; at boot it hard-deletes any stored `mcp-server:*` row.
  plugins.push(createToolDispatcherPlugin());
  // TASK-735: `connectorToolInventory` registers `connectors:describe-tools`
  // (host-side tools/list per connector, cached in mcp_client_v1_tool_inventory)
  // and adds database:get-instance + connectors:resolve + agents:resolve edges.
  plugins.push(createMcpClientPlugin({ connectorToolInventory: true }));

  // ----- 7b. the "Right now" line ----------------------------------------
  // Observe-only: watches chat:start / tool:pre-call / chat:turn-end /
  // chat:end (and chat:turn-error) and answers `agent-activity:get` with one
  // short phrase describing what an agent is doing this second. chat:turn-end
  // is the one that matters here (TASK-686): this preset runs the orchestrator
  // in keepAlive, where a reply is done on turn-end and chat:end only arrives
  // when the idle reaper takes the warm runner, minutes later. Reads each tool's in-repo `activityPhrase` from
  // `tool:list` (optionalCalls — no catalog just means the line falls to its
  // T0 floor), never a model, never a tool's model-facing description.
  //
  // HALF-WIRED WINDOW CLOSED (TASK-235 / AW-14). `agent-activity:get` now has a
  // production consumer: channel-web's rail route reads it for the "Right now"
  // line, and `GET /api/workspace/state` reads it for the roster strip.
  //
  // The hook has NO ACL of its own — it answers for whatever agentId it is
  // handed, deliberately, so that `agents:resolve` stays the one check rather
  // than becoming one of two. The route that mounts it owes it that check, and
  // `routes-workspace-rail.test.ts` asserts the hook is never even reached for
  // an agent the caller cannot resolve.
  plugins.push(createAgentActivityPlugin());

  // ----- 7c. per-user spend + rate limits (TASK-692) ----------------------
  // GATES every turn on `chat:start` (veto; fired by agent:invoke before a
  // sandbox spawns): a suspended user, one over the rolling daily spend cap,
  // or one over the hourly turn cap is refused with a stable reason code
  // (`chat:start:usage-*`). Fails CLOSED if the check itself breaks.
  // METERS each agent turn on `chat:turn-end` (runner-reported usage,
  // untrusted, or a flat assumed cost when absent) and each host-side helper
  // call on `llm:usage`. Reuses the shared postgres pool via
  // `database:get-instance` (tables `usage_limits_v1_*`); limits live in the
  // `settings:usage-limits` storage key. Mounts the admin-only
  // /admin/usage* routes (view, limits, suspend/resume), so it hard-depends
  // on http:register-route + auth:require-user.
  plugins.push(createUsageLimitsPlugin());

  // ----- 7d. per-owner storage limit (TASK-690, agent files TASK-993) -----
  // Prod keeps every agent's `/files` folder and every uploaded or published
  // file on shared volumes; this is the ONE per-person budget over both. GATES
  // the one write the host can refuse: `blob:pre-put` (veto; fired by the
  // `blob:put` facade every blob backend registers behind). Fails CLOSED.
  // `chat:start` is NEVER vetoed: a full person can still talk to their agent
  // and ask it to tidy up. METERS `blob:stored` (a ledger row per owner and
  // sha256) and each assistant `chat:turn-end` (re-measures that agent's
  // `/files` through `sandbox:user-files-usage`, which @ax/sandbox-k8s
  // registers; metered, not write-enforced), plus a periodic sweep that
  // backfills every personal agent. `agents:deleted` drops the agent-files
  // row. Its git-workspace gate and meter went with that tier (TASK-995); boot
  // deletes the rows they left, and no figure counts one. Reuses the shared
  // postgres pool (tables `disk_quota_v1_*`); the limit lives in the
  // admin-editable `settings:disk-quota` storage key. Mounts GET
  // /settings/storage (a person's own numbers) and GET /admin/storage + PUT
  // /admin/storage/limits, so it hard-depends on http:register-route +
  // auth:require-user.
  plugins.push(createDiskQuotaPlugin());

  // ----- 7e. blob GC, REPORT MODE (TASK-777; blob GC design D4/D5/D8) -----
  // Finds stored files nobody references any more and REPORTS them: it frees
  // nothing (no retire/purge/delete in its reach; enforce mode is TASK-778).
  // Records `blob:stored` (last put time per sha, in its own `blob_gc_v1_*`
  // tables on the shared postgres pool), and hourly, under a postgres
  // advisory lock, lists the blob backend (`blob:list`) to find blobs it has
  // never seen, asks every holder about the ones past the grace window through
  // `blob:collect-refs` (fails closed on its own holder roster), and logs
  // `blob_gc_report`. Mounts GET/PUT /admin/storage/cleanup (the admin Storage
  // tab's "Files no longer used by anyone" line and `settings:blob-gc`), so it
  // hard-depends on http:register-route + auth:require-user.
  plugins.push(createBlobGcPlugin());

  // ----- 8. agents -------------------------------------------------------
  // Registers `agents:resolve` (the ACL gate the chat-orchestrator hard-
  // depends on as of Week 9.5) AND mounts /admin/agents* routes. The
  // plugin's manifest `calls` already declares http:register-route +
  // auth:require-user as hard deps — the kernel's topo-sort blocks init
  // until both upstream plugins have registered. Reuses the shared
  // postgres pool via `database:get-instance` (no second pool).
  plugins.push(createAgentsPlugin());
  // @ax/model-policy owns the admin-editable list of models people may use in
  // their agents (the Models tab) and the live provider catalog behind it.
  // @ax/agents asks it for the policy through the soft `models:get-policy` hook.
  // The built-in list below is what applies until an admin saves one; it is the
  // SAME resolution `createAgentsPlugin()` does for itself (no config here), so
  // the two plugins can never disagree about the starting list.
  plugins.push(createModelPolicyPlugin({ builtinAllowed: resolveAllowedModels(undefined) }));


  // ----- 8a. skills ------------------------------------------------------
  // @ax/skills registers skills:* service hooks (list/get/upsert/delete/
  // resolve) backed by the skills_v1_skills table + mounts /admin/skills*
  // HTTP CRUD. The chat-orchestrator (loaded above) soft-couples via
  // bus.hasService('skills:resolve') so an admin can install skills and
  // attach them to agents; session-open will then union the skill's
  // allowedHosts + merge credentialBindings into proxy:open-session, and
  // the sandbox plugin will materialize SKILL.md files under
  // $CLAUDE_CONFIG_DIR/skills/<id>/ before the runner spawns.
  //
  // skills:delete soft-couples to agents:any-attached-to-skill (registered
  // by @ax/agents above) so a delete that would orphan an attachment 409s.
  // Bundle EXTRA-file bytes now live in the shared blob store (out-of-git Part
  // D2 — the TASK-40 git-tree backing + AX_SKILLS_BUNDLE_ROOT are retired), so
  // the plugin takes no byte-store config: it hard-deps blob:put/blob:get,
  // which the blob backend (loaded above) registers.
  plugins.push(createSkillsPlugin());

  // ----- 8a'. skill broker ----------------------------------------------
  // @ax/skill-broker — always-on host tools (search_catalog +
  // request_capability) that surface catalog skills to the agent (JIT
  // surfacing spine, design §6A/§11 #1). Hard-depends on the tool-dispatcher
  // (tool:register) + @ax/skills (skills:search-catalog / skills:get); both
  // are loaded above. Pushed unconditionally — it needs no API key (unlike
  // @ax/web-tools), and consumes only untrusted intent text in-memory.
  //
  // TASK-228 (AW-7): it also registers the FRESHNESS PAIR for
  // `request_capability` — the AW-3 rule table holds that call when nobody is
  // there to answer its card (a routine's own run, an outsider's turn: since
  // TASK-1135 an attended one runs, and its card is the question), and the host
  // replays it verbatim on approval, so a human can approve at 1pm a catalog
  // entry they were shown at 7am. The predicate is one `skills:get` read, which
  // is why this is the cheap-and-obvious half of AW-7's pair. Its absence would
  // not fail a boot (see @ax/decisions below), so preset.test.ts asserts it.
  plugins.push(createSkillBrokerPlugin());

  // ----- 8a''. host grants ----------------------------------------------
  // @ax/host-grants — the persistent per-agent "always-allow" egress
  // host store (JIT design §6B / §P7.3 / decision #12, TASK-44). The durable
  // twin of the LIVE proxy:add-host grant (TASK-37): the chat-orchestrator
  // loads these hosts into the egress allowlist at session open (hasService-
  // gated), and the channel-web allow-host route writes one when the user
  // clicks "Always for this agent". Writers: channel-web's allow-host route
  // ("Always for this agent") and its Settings "Add a site", plus channel-slack's
  // host prompt Allow (TASK-1208). The list belongs to the agent (TASK-1212):
  // on a team agent one Allow covers every member's later sessions. A site is
  // removed in the agent's settings › Connectors (owners and team admins), or
  // in Settings › Sites for a personal agent. Reuses the shared postgres
  // pool via database:get-instance.
  plugins.push(createHostGrantsPlugin());

  // ----- 8a'''. tool policy ----------------------------------------------
  // @ax/tool-policy — THE policy rule table (agent-workspace design §4.3,
  // TASK-224/AW-3). Owns `PolicyRule` and the user-facing `capability` clause
  // that names each rule's reach, co-located on the rule so the enforced
  // verdict and the sentence a human reads cannot drift. No database, no
  // per-call I/O: the table is in-repo and evaluation is a pure first-match
  // scan.
  //
  // HALF-WIRED WINDOW CLOSED (TASK-235 / AW-14). Both hooks have production
  // callers now: `tool-policy:evaluate` from @ax/decisions' `tool:pre-call`
  // subscriber (TASK-225, pushed directly below) AND from channel-web's rail
  // route, which asks it for the verdict on every catalog tool no rule
  // describes; `tool-policy:list-capabilities` from that same rail route, where
  // it produces "What it may do alone".
  //
  // It also owns the EGRESS ALLOWLIST (TASK-330) that makes `web_extract`'s
  // hold bearable: a host on it reads silently, a host off it is held once.
  // The operator's global entries come in here; a person's own are written by
  // `egress-allowlist:remember` when they approve, which is @ax/web-tools'
  // caller (pushed with the host-LLM-tools bundle below).
  plugins.push(
    createToolPolicyPlugin(
      config.webExtractAllowedHosts === undefined
        ? {}
        : { globalEgressHosts: config.webExtractAllowedHosts },
    ),
  );

  // ----- 8a''''. decisions -----------------------------------------------
  // @ax/decisions — the durable Decision row (agent-workspace design §3.2,
  // TASK-225/AW-4). Subscribes `tool:pre-call`: it consumes a standing
  // approval by call fingerprint, asks @ax/tool-policy for a verdict, and on
  // `hold` writes a row a human can see and returns immediately instead of
  // blocking anyone inside the 10 s pre-call ceiling.
  //
  // ORDER IS LOAD-BEARING and asserted in preset.test.ts. `tool:pre-call`
  // subscribers run by `priority`, and ties run in registration order. Two run
  // earlier than the rest: @ax/chat-orchestrator's services-restart tool guard
  // (-200) and @ax/routines' preflight (-100). `HookBus.fire` stops at the
  // FIRST rejection, and `Hold` is a `Rejection` subtype — so a hold returned
  // ahead of another subscriber's outright deny would pre-empt it and ask a
  // human to permit something the system already forbids. This plugin therefore
  // goes LAST among the default-priority (0) `tool:pre-call` subscribers, after
  // @ax/agent-activity (observe-only) and after @ax/tool-policy (whose hooks it
  // calls).
  //
  // TASK-226 (AW-5) CLOSES the unattended half of that window. Approving an
  // unattended decision now replays the recorded call host-side through the
  // dynamic `tool:execute:<name>` hook — the same seam `tool.execute-host`
  // uses — exactly once, and only while the decision is live. An approved
  // connector call (`mcp.<ns>.<tool>`) is made host-side too, through
  // @ax/mcp-client's `connectors:call-tool` (TASK-1046), which re-derives the
  // decision owner's access first. A call with neither, such as a tool that
  // runs in the sandbox, cannot be replayed after the turn ended, so it
  // resolves to `approved-pending-agent` and goes ahead only if a later run
  // makes exactly the same request. @ax/skill-broker's `request_capability`
  // (pushed unconditionally above) is the host-executed case the canary
  // exercises, on the unattended path: an attended one is no longer held
  // (TASK-1135).
  //
  // `decisions:sweep` runs on a timer inside the plugin and does three things:
  // it expires decisions nobody answered; it runs the deferred replay of an
  // `irreversible` rule once the 10-second undo window has closed — which is
  // what makes that undo a real grace period before the outward action rather
  // than a button that cannot undo anything; and (TASK-253) it gives up on a
  // replay this host took ownership of and never came back from, releasing the
  // standing authorisation a crash left it holding. That last one never RUNS
  // anything: which side of the tool's side effect the crash landed on is
  // unknowable, so the row is failed rather than retried.
  //
  // TASK-227 (AW-6) makes ATTENDANCE a property of the conversation's CHANNEL
  // rather than of the turn: `conversations:get-metadata` reports the row's
  // `origin` (`web` -> attended, `routine` -> unattended, anything unreadable
  // -> unattended, the fail-safe), and an approved attended decision is handed
  // back to the still-warm agent as a `decision-resolved` entry on its session
  // inbox. Both hooks are declared `optionalCalls`, so a preset without them
  // degrades rather than failing to boot — which is why preset.test.ts asserts
  // that THIS preset does load their producers. Registration order does not
  // matter for either (both are resolved at call time, and @ax/conversations
  // is pushed below).
  //
  // TASK-228 (AW-7) makes the FRESHNESS GUARD real. A hold now asks the tool
  // for a predicate (`tool-freshness:capture:<tool>`) and an approval re-reads
  // it (`tool-freshness:check:<tool>`) before anything is claimed or run; a
  // predicate that moved re-opens the decision as `stale` and executes NOTHING.
  //
  // Both hook names are DYNAMIC — built from the recorded call — so, like
  // `tool:execute:<name>`, @ax/decisions can declare nothing about them in its
  // manifest, not even an `optionalCalls` entry. That means a producer quietly
  // disappearing from this preset would silently unguard every decision for
  // that tool with nothing failing. `preset.test.ts` asserts the producer
  // AW-7 ships is loaded here and that neither ever ships as a half-pair;
  // that assertion IS the safety net.
  //
  // The producers themselves live with their tools, above and below:
  // `request_capability` in @ax/skill-broker (unconditional). `connector_propose`
  // has none: a replay only files an admin request. Every
  // other tool produces no predicate and its decisions execute unguarded on
  // approval — right for a call with nothing meaningful to re-check, and the
  // open question AW-7 carries forward for the rest of the catalog.
  //
  // ORDER NOTE: @ax/tool-connector-propose is pushed AFTER this plugin, so its
  // pair is not on the bus when @ax/decisions inits. That is why the plugin's
  // pairing audit runs a second time on its first maintenance sweep, by which
  // point the whole boot is done.
  //
  // HALF-WIRED WINDOW CLOSED (TASK-232 / AW-11, then TASK-279): the Today queue
  // calls `decisions:list` / `:get` / `:approve` / `:dismiss` / `:undo` through
  // channel-web's `/api/workspace/decisions*` routes, `decisions:raised`
  // reaches a live client as an SSE frame, and the receipt half — the last one
  // open — now lands in the Activity feed.
  //
  // It was closed by DELETION, which is worth recording because the note here
  // spent three slices promising a subscriber instead. `decisions:executed` was
  // fired and subscribed to by nothing: an approval the host performed left no
  // row in the feed, and undo's retraction landed on nothing. The fix was not
  // the missing subscriber. The decision ROW already carries everything a
  // receipt says, so the fire is gone and channel-web's `activity()` READS the
  // receipts through `decisions:recent-receipts-for-agent`, merging them with
  // the routine fires. Undo needs no removal path — the row goes back to
  // `pending` and the derived receipt stops existing.
  //
  // Every hook this plugin registers now has a caller in this preset.
  plugins.push(createDecisionsPlugin());

  // ----- 8b. credentials admin routes (optional) -------------------------
  // Mounts /admin/credentials* (admin-only CRUD, new destination-based
  // write surface) on the existing http listener. Loaded only when the
  // operator opts in — the chart's `credentials.admin.enabled=true` flag
  // sets AX_CREDENTIALS_ADMIN_ENABLED which loadK8sConfigFromEnv
  // translates into cfg.credentialsAdmin.
  if (config.credentialsAdmin === true) {
    plugins.push(createCredentialsAdminRoutesPlugin());
  }

  // ----- 8c. admin settings routes ---------------------------------------
  // Mounts /admin/settings/:key (GET + PUT) for the small allowlisted set
  // of admin-managed non-credential settings. Today the only entry is
  // `fast-model`, which the admin "Model config" tab writes and the
  // @ax/conversation-titles plugin reads at runtime. Always loaded — it's
  // tiny, gated by admin-only auth, and the in-memory route registration
  // has no postgres cost.
  plugins.push(createAdminSettingsRoutesPlugin());

  // ----- 9. conversations ------------------------------------------------
  // Registers `conversations:*` (create/get/list/delete/get-by-req-id +
  // bind-session/unbind-session + Phase B/F additions). Calls
  // `agents:resolve` and `database:get-instance`
  // — both already loaded above; topo-sort handles the ordering.
  //
  // Defaults `defaultRunnerType: 'claude-sdk'` (the only runner shipped
  // today). Auto-titling (@ax/llm-anthropic + @ax/conversation-titles)
  // now loads UNCONDITIONALLY and resolves the Anthropic key from the
  // credential store at call time — so multi-tenant deploys whose key lives
  // in the DB (set by the first-run wizard) still get titles. When no
  // credential resolves, the title call errors and the best-effort
  // subscriber skips, leaving `title: null` (same end state as before).
  plugins.push(createConversationsPlugin());

  // ----- 9b. connectors -----------------------------------------------------
  // TASK-91 (connectors-first-class, design Phase 1). Registers the five
  // `connectors:*` service hooks (list/get/upsert/delete/resolve) backed by its
  // own `connectors_v1_*` table — the one source of truth for the first-class
  // Connector object `{ id, name, description, usageNote, keyMode } +
  // Capabilities` (the neutral capability shape lifted into @ax/skills-parser by
  // TASK-90). Calls `database:get-instance` (loaded above; topo-sort orders it).
  //
  // This OPENS the half-wired window BY DESIGN: the connector store exists but
  // nothing routes through it yet — the skill `capabilities` block stays
  // authoritative until the authoring + orchestrator-union phases land. It is
  // NOT a half-wired plugin (I3): it is fully registered + tested + reachable
  // (preset.test.ts asserts the five hooks load here). Only the *consumer*
  // arrives in later phases.
  //
  // k8s-preset-ONLY (card Clarifications): the local CLI preset registers no
  // `database:get-instance` provider (it's Postgres-free — sqlite KV only), so
  // loading connectors there would crash bootstrap, exactly like
  // @ax/skills / @ax/routines / @ax/conversations are deliberately CLI-absent.
  //
  // TASK-98: `mountAdminRoutes: true` registers the `/admin/connectors[/:id]`
  // REST bridge so channel-web's connector registry UI can drive the
  // `connectors:*` hooks (adds `http:register-route` + `auth:require-user` to
  // its calls — both already loaded above; topo-sort orders them).
  // TASK-1100: the directory loads BEFORE connectors so the admin route's
  // optional `connectors:directory-search` call has a provider. Disabled it
  // needs no database and no network (hand-built configs stay offline).
  plugins.push(
    createConnectorDirectoryPlugin({
      enabled: config.connectorDirectory?.enabled === true,
      verifiedPublishersOnly: config.connectorDirectory?.verifiedPublishersOnly === true,
      ...(config.connectorDirectory?.registryUrl !== undefined
        ? { registryUrl: config.connectorDirectory.registryUrl }
        : {}),
      ...(config.connectorDirectory?.fetchImpl !== undefined
        ? { fetchImpl: config.connectorDirectory.fetchImpl }
        : {}),
    }),
  );
  plugins.push(createConnectorsPlugin({ mountAdminRoutes: true }));

  // ----- 9b'. mcp-oauth -----------------------------------------------------
  // The OAuth credential kind for MCP connectors. Registers
  // `credentials:resolve:mcp-oauth` (the refresh-on-read resolver that
  // `@ax/credentials` dispatches per-kind from `credentials:get` when the
  // stored envelope's kind is `mcp-oauth`; the credential-proxy only CLASSIFIES
  // the resulting `mcp-*` traffic, it does not dispatch the resolver) and —
  // with `mountRoutes: true` — the `/api/connectors/oauth/{begin,callback}` HTTP
  // routes that drive the per-user authorization-code dance. Its `calls`
  // (`database:get-instance`, `http:register-route`, `auth:require-user`,
  // `connectors:get`, `agents:resolve`, `credentials:get`, `credentials:set`)
  // are all satisfied by plugins loaded above (the postgres trio, http-server,
  // auth-better, connectors just above, agents, credentials); the kernel's
  // topo-sort orders them.
  //
  // Pushed AFTER @ax/connectors so the conceptual ordering reads naturally
  // (it consumes `connectors:get`); load order isn't load-bearing — the kernel
  // sequences on declared calls regardless.
  //
  // CLOSES the half-wired window: the resolver + OAuth routes were registered
  // but unreachable until this push. `publicOrigin` MUST be non-empty —
  // `mountRoutes:true` throws at init otherwise — so we pass the always-defined
  // `presetPublicOrigin(config)` (the AX_PUBLIC_BASE_URL origin when set, else
  // the host's bind address). Using the SAME source as `auth.baseURL` keeps the
  // OAuth `redirect_uri` and the better-auth cookie origin in agreement.
  plugins.push(
    createMcpOAuthPlugin({
      mountRoutes: true,
      publicOrigin: presetPublicOrigin(config),
      connectorReturnPath: '/oauth/connected',
    }),
  );

  // ----- 9a. attachments ----------------------------------------------------
  // The attachments & artifacts subsystem. Service hooks
  // (attachments:store-temp / commit / download / list-for-conversation +
  // the artifacts:* owner hooks, publish among them). commit/download/publish
  // ride the
  // content-addressed blob store (the selected blob:* backend registered at
  // step 3b above — fs or s3); attachments are addressed by ID. The IPC
  // dispatcher's blob.put/blob.get/artifact.publish/attachments.list actions
  // drive these from the runner.
  plugins.push(
    createAttachmentsPlugin(
      config.contentOrigin === undefined ? {} : { contentOrigin: config.contentOrigin },
    ),
  );
  // Phase 2: registers the `artifact_publish` tool descriptor so the canary
  // smoke flow includes it in tool.list. The sandbox-MCP bridge dispatches
  // calls once the runner's allowedTools includes `artifact_publish`.
  plugins.push(createToolArtifactPublishPlugin());
  // TASK-74 (out-of-git Part D): registers the `skill_propose` tool descriptor —
  // gated on open mode (allow_user_installed_skills), the design's tie for
  // agent skill authoring. The sandbox-side executor (runner) reads
  // <home>/.skill-draft/<id>/ and ships skill.propose → the host's
  // skills:propose gate (above). The gate + the skills:scan veto
  // (validator-skill) + the skills:list-authored projection (re-backing
  // agents:resolve-authored-skills) are all wired, so the authoring chokepoint
  // is reachable end-to-end. A wildcard-scope agent (dev/single-tenant) sees the
  // descriptor via the catalog wildcard; a non-wildcard tenant agent needs it in
  // its allowedTools (follow-up — same broker-injection shape as TASK-51).
  if (config.allowUserInstalledSkills) {
    plugins.push(createToolSkillProposePlugin());
  }

  // Registers the `connector_propose` HOST-executed tool (mirror of
  // @ax/skill-broker's request_capability — pure-JSON args, no sandbox
  // executor). It calls the `connectors:install-authored` hook (registered by
  // @ax/connectors above), which files a PENDING request for a workspace admin
  // to set up in Admin > Connectors. Gated on the SAME open-mode flag as the
  // builtin authoring skills + skill_propose — ax-connector-creator (a builtin
  // loaded by loadBuiltinSkills, also gated on this flag) drives it. The hard
  // `connectors:install-authored` dep means this is only ever pushed where
  // @ax/connectors is loaded (k8s, just above).
  if (config.allowUserInstalledSkills) {
    plugins.push(createToolConnectorProposePlugin());
  }

  // Auto-titling — ALWAYS loaded. @ax/llm-anthropic registers
  // `llm:call:anthropic`, resolving the Anthropic key PER-CALL from the
  // credential store (the first-run wizard's global `provider:anthropic`,
  // with ANTHROPIC_API_KEY env as fallback) via `credentialResolution: true`.
  // @ax/conversation-titles subscribes to `chat:turn-end` and dispatches the
  // title call after the first assistant turn. This is the key change: titles
  // work on a multi-tenant deploy whose Anthropic key lives in the DB (set by
  // the wizard), NOT a boot-time host env var. When NO credential resolves at
  // all, `llm:call:anthropic` errors per-call and the best-effort title
  // subscriber skips quietly — same end state as before (title stays null).
  //
  // PR 4 adds a SECOND provider: @ax/llm-openrouter, loaded on the same terms
  // (unconditional + `credentialResolution: true`) so the operator's stored
  // `provider:openrouter` key drives the picker and titles too. Neither plugin
  // is env-gated here on purpose — the key lives in the DB, not the boot env.
  //
  // A title model naming a provider this preset has NO `llm:call:<provider>`
  // registrant for would leave the titles plugin calling an unregistered hook;
  // we catch that at construction with a readable message rather than an
  // opaque topo-sort error (or a silent per-call failure at the first title).
  // The accepted set is DERIVED from the manifests of the LLM plugins we are
  // about to push, so it can never drift from what actually loads — and an
  // unregistered provider still fails loudly, which is the point.
  const llmProviderPlugins = [
    createLlmAnthropicPlugin({ credentialResolution: true }),
    createLlmOpenRouterPlugin({ credentialResolution: true }),
  ];
  const titleProviders = llmProviderPlugins.flatMap((p) =>
    (p.manifest.registers ?? [])
      .filter((hook) => hook.startsWith(LLM_CALL_PREFIX))
      .map((hook) => hook.slice(LLM_CALL_PREFIX.length)),
  );
  const titleModel = config.titles?.model ?? DEFAULT_TITLE_MODEL;
  if (!titleProviders.some((provider) => titleModel.startsWith(`${provider}/`))) {
    throw new PluginError({
      code: 'invalid-config',
      plugin: '@ax/preset-k8s',
      message: `titles.model='${titleModel}' — this preset only supports ${titleProviders
        .map((provider) => `'${provider}/<model-id>'`)
        .join(' or ')} (no other provider plugins are loaded)`,
    });
  }
  plugins.push(...llmProviderPlugins);
  plugins.push(createConversationTitlesPlugin({ model: titleModel }));
  // @ax/step-summaries: the line a person reads while the agent works
  // ("Working out the leg motion with a script."), written by the same fast
  // model as titles from the reasoning before each tool call. Same provider
  // rule as titles, so the same model ref is valid here.
  plugins.push(createStepSummariesPlugin({ model: titleModel }));

  // Host-side LLM TOOLS bundle (@ax/web-tools). UNLIKE titles, it constructs
  // its OWN Anthropic client from `ANTHROPIC_API_KEY` at init, so it stays
  // gated on a shared host key being present in the boot env
  // (config.hostLlmTools, set by loadK8sConfigFromEnv iff ANTHROPIC_API_KEY is
  // non-empty). It depends on `llm:call:anthropic`, registered unconditionally
  // above. (Migrating it to credentialResolution is a follow-up if host tools
  // should also work off the DB credential.) This bundle also carried the
  // Strata memory plugins until TASK-608 deleted them.
  if (config.hostLlmTools === true) {
    plugins.push(createWebToolsPlugin());
  }

  // ----- 9d. retired Strata index tables (TASK-608) -----------------------
  // Drops `memory_strata_index_v{1,2}_docs` at init. Their owning plugin is
  // deleted, so this preset (which wired it) owns the cleanup. See
  // retire-strata-index.ts.
  plugins.push(createRetireStrataIndexPlugin());

  // ----- 9e. memory facts engine (UNCONDITIONAL, outside the block above) -
  // @ax/memory-facts-postgres registers memory:facts:record|recall|supersede|
  // clear|reindex against the shared pool it borrows via
  // `database:get-instance` (pushed in section 1 — no direct import,
  // invariant I2; the kernel's topo-sort inits database-postgres first).
  //
  // Deliberately NOT gated on `config.hostLlmTools`, unlike the web-tools
  // bundle above. That gate exists because web-tools builds its own Anthropic
  // client from a boot-env ANTHROPIC_API_KEY. A
  // facts engine has NO LLM dependency at all — it is storage plus closure
  // rules — and the CLI pushes its sqlite twin (@ax/memory-facts-sqlite)
  // unconditionally for the same reason. Gating it here would leave
  // `memory:facts:*` unreachable on any deployment without an API key, which
  // is the exact half-wired window TASK-423 exists to close.
  //
  // Still open, and honestly so: the product-layer CONSUMER (@ax/memory) is
  // loaded only by @ax/preset-memory, which DROPS this engine and uses
  // @ax/memory-facts-sqlite instead — so nothing CALLS these hooks today.
  plugins.push(createMemoryFactsPostgresPlugin());

  // ----- 10. channel-web HTTP surface -----------------------------------
  // Mounts /api/chat/messages, /api/chat/conversations[/:id],
  // /api/chat/agents, /api/chat/stream/:reqId. Hard-depends on
  // http-server, auth-better, agents, conversations, chat-orchestrator
  // (agent:invoke). All registrants are loaded above; the kernel's
  // topo-sort blocks init until each call has a registrant.
  //
  // J8: single-replica only. The chunk-buffer behind /api/chat/stream
  // is in-process; multi-replica fan-out is a future slice that swaps
  // it for redis / pg-logical without changing the SSE handler shape.
  // The chart enforces the pin — ax-next.validateHostReplicas FAILS
  // `helm template` for replicas > 1 (ARCH-1) — so this stays honest:
  // nobody can ship a multi-replica host while this buffer is in-process.
  // Pass the resolved chat timeout so the SSE chunk buffer sizes its
  // orphaned-cursor-shell reap ceiling above the max live turn duration — a
  // shell reaped mid-turn would reset the per-chunk seq cursor and silently
  // drop output for a connected client (TASK-23 / Codex P2). Sizing hint only;
  // the orchestrator remains the source of truth for the timeout.
  //
  // The agent workspace (TASK-230) always mounts: it is the web interface,
  // and TASK-360 retired the switch that could turn it off.
  plugins.push(createChannelWebServerPlugin(channelWebTurnSizing(config.chat)));

  // ----- 10b. channel-slack (TASK-1093) -----------------------------------
  // Admin > Slack connects a workspace (`/admin/slack*`), and Slack delivers
  // events to `POST /slack/events/:installId` and a click on an approval
  // prompt to `/slack/interactions/:installId`: the plugin's two routes that
  // skip CSRF (Slack signs each request instead). Hard-calls http-server, auth, the shared database and the
  // credentials vault, all loaded above; `branding:get` is optional (the bot's
  // default name).
  //
  // The public origin comes from here, because the preset is the layer allowed to know
  // two plugins' surfaces: the same one @ax/mcp-oauth gets. The bot's picture isn't configured
  // here: the admin's browser draws it and Connect uploads it (TASK-1133).
  //
  // Single-replica: its event dedupe, admin lock and open approval prompts are
  // in-process, which the chart's one-host pin (ax-next.validateHostReplicas) keeps honest.
  const slackOrigin = presetPublicOrigin(config);
  plugins.push(
    createChannelSlackPlugin({
      publicOrigin: slackOrigin,
      ...(config.channelSlack?.fetchImpl !== undefined
        ? { fetchImpl: config.channelSlack.fetchImpl }
        : {}),
    }),
  );

  // ----- 10c. apps-bridge --------------------------------------------------
  // Lets an outside app call an agent's connectors through a link the agent's
  // owner approves. Hard-calls the shared database, auth, agents, connectors,
  // tool-policy (all loaded above). With `config.appsBridge` set it also binds
  // its own listener; the approve links it hands out point at the public origin.
  plugins.push(
    createAppsBridgePlugin({
      publicOrigin: presetPublicOrigin(config),
      ...(config.appsBridge !== undefined ? { bridge: config.appsBridge } : {}),
    }),
  );

  // ----- 11. static-files (optional; kept last for readability) ---------
  // Serves channel-web's bundle from the same listener so cookies and
  // CSRF stay same-origin in production. The plugin registers a `/*`
  // splat catchall — the http-server router does SPECIFICITY-based
  // matching (exact > `:param` patterns > splats, and among splats the
  // longest fixed prefix wins; see Router.match in
  // packages/http-server/src/router.ts), so /api/chat/*, /admin/* and
  // /api/workspace/agents/:agentId/files/* win over /* whichever plugin
  // registered first. That was NOT true of splat-vs-splat until TASK-717:
  // registration order broke that tie, and the memory preset (which
  // re-appends @ax/channel-web after this plugin) shipped a Files tab whose
  // every path-taking route answered with index.html. We still push
  // static-files LAST so the visual order matches the intent. Unknown
  // /api/* paths get a JSON 404 from the plugin, never the SPA shell.
  //
  // When `staticFiles` is unset, no catchall is mounted and unknown
  // paths return 404 — the dev workflow uses Vite's proxy instead.
  // SPA fallback defaults on so client-side routing works.
  if (config.staticFiles !== undefined) {
    plugins.push(
      createStaticFilesPlugin({
        dir: config.staticFiles.dir,
        ...(config.staticFiles.mountPath !== undefined
          ? { mountPath: config.staticFiles.mountPath }
          : {}),
        spaFallback: config.staticFiles.spaFallback ?? true,
        // The artifact viewer frames `<content origin>/v/<token>`. The shell's
        // CSP ships `frame-src 'none'` (it also stops a chat visual navigating
        // its own frame out); static-files widens it to that origin's /v/
        // route only (`frame-src <origin>/v/`). With no
        // public content origin the shell keeps 'none' — the viewer can't
        // load, which is the safe way to be wrong.
        ...(config.contentOrigin?.publicOrigin !== undefined
          ? { frameSrc: [config.contentOrigin.publicOrigin] }
          : {}),
      }),
    );
  }

  return plugins;
}

// ---------------------------------------------------------------------------
// Env → blob-config helper (out-of-git design Part A).
//
// The Helm chart writes these env vars onto the host pod. The host entrypoint
// reads them via this helper to build the discriminated `blob` config before
// calling `createK8sPlugins`.
//
//   AX_BLOB_BACKEND               fs | s3   (default: fs)
//   AX_BLOB_FS_ROOT               fs root. REQUIRED when backend === 'fs'
//                                 (fs is the default, so unset BACKEND needs
//                                 it too). No derived default: the chart
//                                 stamps it from blob.fs.root.
//   AX_BLOB_S3_BUCKET             required when backend === 's3'
//   AX_BLOB_S3_ENDPOINT           optional (MinIO Service URL / GCS endpoint)
//   AX_BLOB_S3_REGION             optional (default applied by the plugin)
//   AX_BLOB_S3_FORCE_PATH_STYLE   optional 'true'|'false' (default true)
//   AX_BLOB_S3_ACCESS_KEY_ID      optional — DEV / MinIO only (from a Secret)
//   AX_BLOB_S3_SECRET_ACCESS_KEY  optional — DEV / MinIO only (from a Secret)
//   AX_BLOB_S3_KEY_PREFIX         optional namespace within the bucket
//
// We throw loudly on missing required values
// rather than silently default. Thrown messages NEVER contain the secret-key
// literal — an errant log line carrying the MinIO secret through the kernel's
// logger is exactly the supply-chain failure we're trying NOT to ship. The
// prod path leaves the static keys UNSET so the SDK's default credential
// provider chain (Workload Identity / IRSA / metadata) supplies short-lived
// creds — no static keys in the tree.
// ---------------------------------------------------------------------------

/**
 * Read the `AX_BLOB_*` env vars and return a `K8sBlobConfig`.
 *
 * @param env - the env map to read from. Defaults to `process.env`. Pass an
 *   explicit object to keep tests deterministic.
 *
 * The fs root is read from `AX_BLOB_FS_ROOT` and nothing else.
 */
export function blobConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): K8sBlobConfig {
  const rawBackend = env.AX_BLOB_BACKEND;
  const backend = rawBackend === undefined || rawBackend === '' ? 'fs' : rawBackend;

  if (backend === 'fs') {
    const root = env.AX_BLOB_FS_ROOT;
    if (root === undefined || root === '') {
      throw new Error('AX_BLOB_BACKEND=fs requires AX_BLOB_FS_ROOT to be set');
    }
    return { backend: 'fs', root };
  }

  if (backend === 's3') {
    const bucket = env.AX_BLOB_S3_BUCKET;
    if (bucket === undefined || bucket === '') {
      throw new Error('AX_BLOB_BACKEND=s3 requires AX_BLOB_S3_BUCKET to be set');
    }
    const cfg: K8sBlobConfig = { backend: 's3', bucket };
    const endpoint = env.AX_BLOB_S3_ENDPOINT;
    if (endpoint !== undefined && endpoint !== '') cfg.endpoint = endpoint;
    const region = env.AX_BLOB_S3_REGION;
    if (region !== undefined && region !== '') cfg.region = region;
    const forcePathStyle = env.AX_BLOB_S3_FORCE_PATH_STYLE;
    if (forcePathStyle !== undefined && forcePathStyle !== '') {
      cfg.forcePathStyle = forcePathStyle.toLowerCase() === 'true';
    }
    // Static keys are DEV / MinIO only. When unset, the SDK uses its default
    // provider chain (Workload Identity) — the no-static-keys prod posture.
    const accessKeyId = env.AX_BLOB_S3_ACCESS_KEY_ID;
    if (accessKeyId !== undefined && accessKeyId !== '') cfg.accessKeyId = accessKeyId;
    const secretAccessKey = env.AX_BLOB_S3_SECRET_ACCESS_KEY;
    if (secretAccessKey !== undefined && secretAccessKey !== '') {
      cfg.secretAccessKey = secretAccessKey;
    }
    // `keyPrefix` reads an env VAR NAME (a bucket namespace prefix), not a
    // secret value; gitleaks' generic-api-key rule false-positives on the
    // `key`-ish identifier + high-entropy uppercase token, so we allow this
    // exact line (the inline marker must sit ON the matched line). No secret
    // value lives here.
    const keyPrefix = env.AX_BLOB_S3_KEY_PREFIX; // gitleaks:allow
    if (keyPrefix !== undefined && keyPrefix !== '') cfg.keyPrefix = keyPrefix;
    return cfg;
  }

  throw new Error(`unknown AX_BLOB_BACKEND=${backend}; expected 'fs' or 's3'`);
}

// ---------------------------------------------------------------------------
// Full env loader. Builds a `K8sPresetConfig` from the env vars the Helm chart
// stamps onto the host pod. Throws loudly on missing required values rather
// than silently defaulting.
//
// Required env (per the chart):
//   - DATABASE_URL                — postgres DSN (database/eventbus/session)
//   - AX_K8S_HOST_IPC_URL          — cluster URL runners use to reach @ax/ipc-http
//   - AX_HTTP_HOST / AX_HTTP_PORT  — public-facing http listener
//   - AX_HTTP_COOKIE_KEY           — 32-byte signing key (hex / base64)
//   - AX_HTTP_ALLOWED_ORIGINS      — CSRF allow-list (comma-separated)
//   - AX_CONTENT_ORIGIN /          — the artifact content origin: its public
//     AX_CONTENT_FRAME_ANCESTORS     URL (a different site from the app) and the
//                                    app origins that may frame it.
//                                    AX_CONTENT_PORT is optional (default 9091).
//   - AX_FILESTORE_SERVER /        — the durable per-agent /files NFS export
//     AX_FILESTORE_EXPORT_PATH       (every agent needs a home)
//   - AX_BLOB_FS_ROOT              — the blob directory, when AX_BLOB_BACKEND is
//                                    fs (the default); no derived default
//
// Auth providers are NOT env-driven anymore: @ax/auth-better reads from
// the `auth_providers` DB table, populated by `/admin/auth/providers/*`
// at runtime. The first-run flow is the onboarding wizard (Phase 2):
// operator sets AX_BOOTSTRAP_TOKEN, walks /setup/*, and adds providers
// from the admin UI afterward.
//
// Optional env:
//   - K8S_NAMESPACE / K8S_POD_IMAGE / K8S_RUNTIME_CLASS / K8S_IMAGE_PULL_SECRETS
//                                  — sandbox-k8s overrides
//   - BIND_HOST / PORT             — @ax/ipc-http listen address (defaults
//                                    '0.0.0.0' / 8080)
//   - AX_RUNNER_BINARY             — chat orchestrator override (tests); maps
//                                    onto the 'claude-sdk' runnerBinaries key
//                                    only (see defaultRunnerBinaries: it is a
//                                    legacy single-runner knob; per-runner
//                                    paths go through chat.runnerBinaries)
//   - AX_CHAT_TIMEOUT_MS           — chat orchestrator override
//   - AX_AUTH_SESSION_LIFETIME_SECONDS — auth session cookie lifetime
//   - AX_APPS_BRIDGE_*             — the apps connector bridge. Off unless
//                                    AX_APPS_BRIDGE_PLATFORM_ID is set; then
//                                    CALLER_{ISSUER,JWKS_URL,AUDIENCE,SUBJECT}
//                                    and VIEWER_{ISSUER,JWKS_URL,AUDIENCE} are
//                                    required. PORT (9092) and
//                                    VIEWER_MAX_AGE_SECONDS (600) are optional.
//                                    Binds on AX_HTTP_HOST.
//
// `AX_CREDENTIALS_KEY` is read by @ax/credentials at init() time — it
// doesn't appear in K8sPresetConfig.
// ---------------------------------------------------------------------------

/**
 * Build a full `K8sPresetConfig` from the env vars the Helm chart sets on the
 * host pod. Throws on missing required values.
 *
 * @param env - the env map to read from. Defaults to `process.env`. Pass an
 *   explicit object to keep tests deterministic.
 */
export function loadK8sConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): K8sPresetConfig {
  const databaseUrl = env.DATABASE_URL;
  if (databaseUrl === undefined || databaseUrl === '') {
    throw new Error('DATABASE_URL is required');
  }
  const hostIpcUrl = env.AX_K8S_HOST_IPC_URL;
  if (hostIpcUrl === undefined || hostIpcUrl === '') {
    throw new Error('AX_K8S_HOST_IPC_URL is required');
  }

  const sandbox: NonNullable<K8sPresetConfig['sandbox']> = {};
  if (env.K8S_SANDBOX_BACKEND !== undefined) {
    if (env.K8S_SANDBOX_BACKEND !== 'pod' && env.K8S_SANDBOX_BACKEND !== 'agent-sandbox') {
      throw new Error('K8S_SANDBOX_BACKEND must be pod or agent-sandbox');
    }
    sandbox.backend = env.K8S_SANDBOX_BACKEND;
  }
  if (env.K8S_AGENT_SANDBOX_API_VERSION !== undefined) {
    if (env.K8S_AGENT_SANDBOX_API_VERSION !== 'v1alpha1' && env.K8S_AGENT_SANDBOX_API_VERSION !== 'v1beta1') {
      throw new Error('K8S_AGENT_SANDBOX_API_VERSION must be v1alpha1 or v1beta1');
    }
    sandbox.agentSandboxApiVersion = env.K8S_AGENT_SANDBOX_API_VERSION;
  }
  const positiveInt = (name: string, raw: string | undefined): number | undefined => {
    if (raw === undefined || raw === '') return undefined;
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`invalid ${name}=${raw}; expected a positive integer`);
    return n;
  };
  const serviceCpuMax = positiveInt('K8S_SERVICE_MAX_CPU_MILLIS', env.K8S_SERVICE_MAX_CPU_MILLIS);
  if (serviceCpuMax !== undefined) sandbox.serviceCpuLimitMaxMillis = serviceCpuMax;
  const serviceMemMax = positiveInt('K8S_SERVICE_MAX_MEMORY_MIB', env.K8S_SERVICE_MAX_MEMORY_MIB);
  if (serviceMemMax !== undefined) sandbox.serviceMemoryLimitMaxMiB = serviceMemMax;
  const serviceStorage = positiveInt('K8S_SERVICE_STORAGE_DEFAULT_MIB', env.K8S_SERVICE_STORAGE_DEFAULT_MIB);
  if (serviceStorage !== undefined) sandbox.serviceStorageDefaultMiB = serviceStorage;
  const runnerMaxMem = positiveInt('K8S_RUNNER_MAX_MEMORY_MIB', env.K8S_RUNNER_MAX_MEMORY_MIB);
  if (runnerMaxMem !== undefined) sandbox.runnerMaxMemoryMiB = runnerMaxMem;
  const runnerMaxCpu = positiveInt('K8S_RUNNER_MAX_CPU_MILLIS', env.K8S_RUNNER_MAX_CPU_MILLIS);
  if (runnerMaxCpu !== undefined) sandbox.runnerMaxCpuMillis = runnerMaxCpu;
  const nodeAlloc = positiveInt('K8S_NODE_ALLOCATABLE_MIB', env.K8S_NODE_ALLOCATABLE_MIB);
  if (nodeAlloc !== undefined) sandbox.nodeAllocatableMiB = nodeAlloc;
  if (env.K8S_NAMESPACE !== undefined && env.K8S_NAMESPACE !== '') {
    sandbox.namespace = env.K8S_NAMESPACE;
  }
  if (env.K8S_POD_IMAGE !== undefined && env.K8S_POD_IMAGE !== '') {
    sandbox.image = env.K8S_POD_IMAGE;
  }
  if (env.K8S_RUNTIME_CLASS !== undefined) {
    // Empty string is meaningful: it means "no runtimeClassName in the
    // pod spec" (the kind-dev posture). Skipping the assignment when
    // empty would let sandbox-k8s/config.ts apply its `'gvisor'` default,
    // which then 403s on a kind cluster without that RuntimeClass
    // installed. The chart's `kind-dev-values.yaml` sets
    // `sandbox.runtimeClassName: ""` precisely so this branch fires.
    sandbox.runtimeClassName = env.K8S_RUNTIME_CLASS;
  }
  if (
    env.K8S_PROXY_SOCKET_HOST_PATH !== undefined &&
    env.K8S_PROXY_SOCKET_HOST_PATH !== ''
  ) {
    // Node-filesystem path that the host pod also mounts at
    // `/var/run/ax`. When set, runner pods get the same hostPath at the
    // same in-pod mountpoint so the credential-proxy socket + CA cert
    // are reachable cross-pod. Kind-only / single-node posture; see
    // sandbox-k8s/config.ts for the SECURITY trade-off.
    sandbox.proxySocketHostPath = env.K8S_PROXY_SOCKET_HOST_PATH;
  }
  if (env.K8S_PROXY_ENDPOINT !== undefined && env.K8S_PROXY_ENDPOINT !== '') {
    // TASK-149 — TCP-Service proxy posture (production gVisor). The
    // cluster-reachable proxy Service URL. When set, runner pods get NO
    // hostPath proxy mount; pod-spec stamps the proxy endpoint + delivers
    // the MITM CA via AX_PROXY_CA_PEM. Mutually exclusive with
    // K8S_PROXY_SOCKET_HOST_PATH (sandbox-k8s/config.ts rejects both).
    sandbox.proxyEndpoint = env.K8S_PROXY_ENDPOINT;
  }
  if (env.K8S_IMAGE_PULL_SECRETS !== undefined && env.K8S_IMAGE_PULL_SECRETS !== '') {
    sandbox.imagePullSecrets = env.K8S_IMAGE_PULL_SECRETS.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
  }

  // filestore-user-files (design §4) — the durable per-agent user-files mount.
  // REQUIRED: every agent session gets a durable `/files` home, so a deployment
  // with no Filestore export is a wiring bug and we refuse to boot rather than
  // degrade to emptyDir-only. `server` + `exportPath` are both required;
  // `mountPath` defaults in the plugin (`/files`).
  const filestoreServer = env.AX_FILESTORE_SERVER;
  if (filestoreServer === undefined || filestoreServer === '') {
    throw new Error(
      'AX_FILESTORE_SERVER is required: every agent needs a durable /files home on an NFS export (the chart sets it from sandbox.filestore.server)',
    );
  }
  const filestoreExportPath = env.AX_FILESTORE_EXPORT_PATH;
  if (filestoreExportPath === undefined || filestoreExportPath === '') {
    throw new Error(
      'AX_FILESTORE_EXPORT_PATH is required when AX_FILESTORE_SERVER is set',
    );
  }
  const filestore: NonNullable<K8sPresetConfig['filestore']> = {
    server: filestoreServer,
    exportPath: filestoreExportPath,
  };
  if (env.AX_FILESTORE_MOUNT_PATH !== undefined && env.AX_FILESTORE_MOUNT_PATH !== '') {
    filestore.mountPath = env.AX_FILESTORE_MOUNT_PATH;
  }
  // Host-mounted host-read (the chart's `sandbox.filestore.hostReadPath`).
  // It lives on `sandbox`, not on `filestore`, because it configures the
  // SANDBOX PROVIDER's realization of `sandbox:read-user-files` — the
  // filestore plugin (the mount RESOLVER) has no opinion about it. Optional:
  // a host-read root with no export behind it would point the reader at an
  // empty directory, but the export is always configured now, so this is just
  // the opt-in for browsing it from the host pod.
  if (
    env.AX_FILESTORE_HOST_READ_PATH !== undefined &&
    env.AX_FILESTORE_HOST_READ_PATH !== ''
  ) {
    sandbox.userFilesHostReadRoot = env.AX_FILESTORE_HOST_READ_PATH;
  }

  if (env.K8S_SHARED_POOL_REPLICAS !== undefined) {
    sandbox.sharedPool = {
      replicas: Number(env.K8S_SHARED_POOL_REPLICAS), prefix: env.K8S_SHARED_POOL_PREFIX ?? '',
      storageNamespace: env.K8S_SHARED_POOL_STORAGE_NAMESPACE ?? '',
      tlsDirectory: '/var/run/ax-storage-tls', serverName: env.K8S_SHARED_POOL_SERVER_NAME ?? '',
      userFiles: { server: filestore.server, exportPath: filestore.exportPath },
      ...(env.AX_MEMORY_EXPORT_NFS_SERVER && env.AX_MEMORY_EXPORT_NFS_PATH ? {
        memory: { server: env.AX_MEMORY_EXPORT_NFS_SERVER, exportPath: env.AX_MEMORY_EXPORT_NFS_PATH },
      } : {}),
    };
  }
  const ipc: K8sPresetConfig['ipc'] = { hostIpcUrl };
  if (env.BIND_HOST !== undefined && env.BIND_HOST !== '') {
    ipc.host = env.BIND_HOST;
  }
  if (env.PORT !== undefined && env.PORT !== '') {
    const portNum = Number(env.PORT);
    if (!Number.isFinite(portNum) || portNum <= 0 || portNum > 65535) {
      throw new Error(`invalid PORT=${env.PORT}; expected a positive integer`);
    }
    ipc.port = portNum;
  }

  const chat: NonNullable<K8sPresetConfig['chat']> = {};
  // AX_RUNNER_BINARY carries exactly one path and no runner id, so it maps
  // onto the 'claude-sdk' key only. Kept that way on purpose when PR 3 added
  // the 'aisdk' key: it is a legacy single-runner override, and growing a
  // parallel AX_AISDK_RUNNER_BINARY (etc.) per runner would re-encode the
  // whole map in env-var names. The default for every other key survives —
  // createK8sPlugins merges this partial override over defaultRunnerBinaries()
  // key-by-key rather than replacing the map.
  if (env.AX_RUNNER_BINARY !== undefined && env.AX_RUNNER_BINARY !== '') {
    chat.runnerBinaries = { 'claude-sdk': env.AX_RUNNER_BINARY };
  }
  if (env.AX_CHAT_TIMEOUT_MS !== undefined && env.AX_CHAT_TIMEOUT_MS !== '') {
    const n = Number(env.AX_CHAT_TIMEOUT_MS);
    if (!Number.isFinite(n) || n <= 0) {
      throw new Error(`invalid AX_CHAT_TIMEOUT_MS=${env.AX_CHAT_TIMEOUT_MS}; expected a positive integer`);
    }
    chat.chatTimeoutMs = n;
  }
  const maxTurnMinutes = positiveInt('AX_CHAT_MAX_TURN_MINUTES', env.AX_CHAT_MAX_TURN_MINUTES);
  if (maxTurnMinutes !== undefined) chat.maxTurnMinutes = maxTurnMinutes;
  const maxIdleMinutes = positiveInt('AX_CHAT_MAX_IDLE_MINUTES', env.AX_CHAT_MAX_IDLE_MINUTES);
  if (maxIdleMinutes !== undefined) chat.maxIdleMinutes = maxIdleMinutes;
  const maxServiceSandboxes = positiveInt(
    'AX_CHAT_MAX_SERVICE_SANDBOXES_PER_AGENT',
    env.AX_CHAT_MAX_SERVICE_SANDBOXES_PER_AGENT,
  );
  if (maxServiceSandboxes !== undefined) chat.maxServiceSandboxesPerAgent = maxServiceSandboxes;

  // ---- agent workspace (the web interface) ----------------------------
  // Always on; there is no switch. `AX_AGENT_WORKSPACE` (and the older
  // `AX_AGENT_WORKSPACE_PREVIEW`) are retired and deliberately NOT read here —
  // any value, even garbage, must not fail boot. The CLI's serve command
  // warns about them once (warnRetiredEnvNames).

  // ---- http listener (public-facing /admin + /auth surface) -----------
  const httpHost = env.AX_HTTP_HOST;
  if (httpHost === undefined || httpHost === '') {
    throw new Error('AX_HTTP_HOST is required');
  }
  const httpPortRaw = env.AX_HTTP_PORT;
  if (httpPortRaw === undefined || httpPortRaw === '') {
    throw new Error('AX_HTTP_PORT is required');
  }
  const httpPort = Number(httpPortRaw);
  // Allow 0 (OS-assigned) — tests rely on it. Reject negatives, non-finite,
  // and >65535. (The k8s chart never sets 0; the ax-next test suite does.)
  if (!Number.isFinite(httpPort) || !Number.isInteger(httpPort) || httpPort < 0 || httpPort > 65535) {
    throw new Error(`invalid AX_HTTP_PORT=${httpPortRaw}; expected 0..65535`);
  }
  const cookieKey = env.AX_HTTP_COOKIE_KEY;
  if (cookieKey === undefined || cookieKey === '') {
    throw new Error('AX_HTTP_COOKIE_KEY is required (32 bytes; 64 hex chars or 44 base64 chars)');
  }
  const allowedOriginsRaw = env.AX_HTTP_ALLOWED_ORIGINS;
  // Treat unset OR empty as "no allow-list" — http-server then prints its
  // loud warn unless AX_HTTP_ALLOW_NO_ORIGINS=1 silences it. We don't try
  // to be opinionated here; the chart is where the operator-visible warning
  // really belongs.
  const allowedOrigins =
    allowedOriginsRaw === undefined || allowedOriginsRaw === ''
      ? []
      : allowedOriginsRaw
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s.length > 0);

  // ---- auth (auth-better is DB-driven) --------------------------------
  // Providers (google / github) come from the
  // `auth_providers` table managed by Phase 1's /admin/auth/providers/*
  // CRUD. First boot is the onboarding wizard (Phase 2): operator sets
  // AX_BOOTSTRAP_TOKEN (read directly by @ax/onboarding from process.env),
  // walks /setup/*, then adds providers from the admin UI.
  //
  // Knobs surfaced here:
  //   - session-cookie lifetime (AX_AUTH_SESSION_LIFETIME_SECONDS)
  //   - trustedOrigins — defaults to [AX_PUBLIC_BASE_URL] when set; no
  //     separate env var. The public base URL is already the source of
  //     truth for "where users hit this server", so trustedOrigins
  //     inherits from it. If an operator legitimately needs multiple
  //     origins (canonical URL + localhost for debugging), they can
  //     construct config in code or set a future AX_AUTH_TRUSTED_ORIGINS
  //     env var when the need actually arises (YAGNI for now).
  //   - baseURL — also inherits the AX_PUBLIC_BASE_URL origin. Pins the
  //     origin better-auth uses for OAuth redirect_uri / callback
  //     validation, so a non-canonical inbound Host can't produce a
  //     redirect_uri that mismatches Google's allow-list, and silences
  //     better-auth's startup "Base URL is not set" warning.
  //
  // Empty cfg is fine — auth-better falls through to its defaults
  // (7-day session, ['*'] trustedOrigins).
  const auth: NonNullable<K8sPresetConfig['auth']> = {};
  if (
    env.AX_AUTH_SESSION_LIFETIME_SECONDS !== undefined &&
    env.AX_AUTH_SESSION_LIFETIME_SECONDS !== ''
  ) {
    const n = Number(env.AX_AUTH_SESSION_LIFETIME_SECONDS);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) {
      throw new Error(
        `invalid AX_AUTH_SESSION_LIFETIME_SECONDS=${env.AX_AUTH_SESSION_LIFETIME_SECONDS}; expected a positive integer`,
      );
    }
    auth.sessionLifetimeSeconds = n;
  }
  // AX_PUBLIC_BASE_URL is consumed by both auth.trustedOrigins (here) and
  // onboarding.publicBaseUrl (further down). Parse once, fail fast on
  // garbage, and feed the normalized value to both — better-auth wants a
  // bare origin (scheme://host[:port]) for trustedOrigins, NOT a URL with
  // path/query/hash, so we strip those via `.origin`.
  const rawPublicBaseUrl = env.AX_PUBLIC_BASE_URL?.trim();
  let parsedPublicBaseUrl: URL | undefined;
  if (rawPublicBaseUrl !== undefined && rawPublicBaseUrl !== '') {
    try {
      parsedPublicBaseUrl = new URL(rawPublicBaseUrl);
    } catch {
      throw new Error(
        `invalid AX_PUBLIC_BASE_URL=${rawPublicBaseUrl}; expected an absolute URL like https://ax.example.com`,
      );
    }
    if (
      parsedPublicBaseUrl.protocol !== 'http:' &&
      parsedPublicBaseUrl.protocol !== 'https:'
    ) {
      throw new Error(
        `invalid AX_PUBLIC_BASE_URL=${rawPublicBaseUrl}; expected http:// or https:// scheme`,
      );
    }
    auth.trustedOrigins = [parsedPublicBaseUrl.origin];
    // Same origin pins better-auth's baseURL so OAuth redirect_uri is the
    // canonical public host (not whatever Host header arrives) and the
    // startup "Base URL is not set" warning is
    // silenced. better-auth wants a bare origin, so reuse `.origin`.
    auth.baseURL = parsedPublicBaseUrl.origin;
  }
  // AX_AUTH_SECRET — stable secret for better-auth (OAuth state + at-rest
  // OAuth-token encryption). MUST be stable across restarts; a rotation
  // makes all existing encrypted OAuth tokens undecryptable.
  const authSecret = env.AX_AUTH_SECRET?.trim();
  if (authSecret) {
    auth.secret = authSecret;
  }

  // ---- artifact content origin (spec §6.5) ------------------------------
  // Required from env: the chart always stamps all three. It binds the same
  // interface as the public listener. Read literally here so the chart's
  // env-shape test sees them; content-origin.ts validates (bare origins, a
  // different site from every frame ancestor, port 0..65535 with 0 for test
  // fixtures only).
  const contentOrigin = parseContentOrigin({
    origin: env.AX_CONTENT_ORIGIN,
    port: env.AX_CONTENT_PORT,
    frameAncestors: env.AX_CONTENT_FRAME_ANCESTORS,
    bindHost: httpHost,
  });

  // ---- apps connector bridge ---------------------------------------------
  // Optional: off unless AX_APPS_BRIDGE_PLATFORM_ID is set. A partial set
  // throws, naming the missing variable. Read literally for the env-shape scan.
  const appsBridge = parseAppsBridgeEnv({
    platformId: env.AX_APPS_BRIDGE_PLATFORM_ID,
    port: env.AX_APPS_BRIDGE_PORT,
    callerIssuer: env.AX_APPS_BRIDGE_CALLER_ISSUER,
    callerJwksUrl: env.AX_APPS_BRIDGE_CALLER_JWKS_URL,
    callerAudience: env.AX_APPS_BRIDGE_CALLER_AUDIENCE,
    callerSubject: env.AX_APPS_BRIDGE_CALLER_SUBJECT,
    viewerIssuer: env.AX_APPS_BRIDGE_VIEWER_ISSUER,
    viewerJwksUrl: env.AX_APPS_BRIDGE_VIEWER_JWKS_URL,
    viewerAudience: env.AX_APPS_BRIDGE_VIEWER_AUDIENCE,
    viewerMaxAgeSeconds: env.AX_APPS_BRIDGE_VIEWER_MAX_AGE_SECONDS,
    bindHost: httpHost,
  });

  const config: K8sPresetConfig = {
    database: { connectionString: databaseUrl },
    eventbus: { connectionString: databaseUrl },
    session: { connectionString: databaseUrl },
    // Blob backend (out-of-git design Part A). fs needs an explicit
    // AX_BLOB_FS_ROOT (no derived default); s3 (MinIO dev / GCS+Workload-
    // Identity prod) when AX_BLOB_BACKEND=s3.
    blob: blobConfigFromEnv(env),
    // Required: every agent has a durable /files home (validated above).
    filestore,
    ipc,
    http: {
      host: httpHost,
      port: httpPort,
      cookieKey,
      allowedOrigins,
    },
    contentOrigin,
  };
  if (appsBridge !== undefined) config.appsBridge = appsBridge;
  // Only attach `auth` when something was set. Empty `auth: {}` is harmless,
  // but the loader's "optional unless populated" pattern keeps the rendered
  // shape minimal and matches the rest of the file (sandbox, chat, etc).
  if (Object.keys(auth).length > 0) {
    config.auth = auth;
  }
  if (Object.keys(sandbox).length > 0) config.sandbox = sandbox;
  if (Object.keys(chat).length > 0) config.chat = chat;
  if (env.AX_PROXY_SOCKET_PATH !== undefined && env.AX_PROXY_SOCKET_PATH !== '') {
    config.credentialProxy = { socketPath: env.AX_PROXY_SOCKET_PATH };
  }
  if (env.AX_PROXY_CA_DIR !== undefined && env.AX_PROXY_CA_DIR !== '') {
    // Where the credential-proxy stores its MITM root CA (`ca.crt` +
    // `ca.key`). When the chart routes runner pods through the
    // host-pod proxy via a shared hostPath, this MUST live inside that
    // shared dir so runner pods can read `ca.crt` (read-only). See
    // sandbox-k8s/pod-spec.ts for the matching mount + the
    // `NODE_EXTRA_CA_CERTS=/var/run/ax/proxy-ca/ca.crt` env stamp.
    config.credentialProxy = {
      ...(config.credentialProxy ?? {}),
      caDir: env.AX_PROXY_CA_DIR,
    };
  }
  // TASK-149 — TCP-Service proxy posture. When the chart routes runner pods
  // through the proxy over a k8s Service (production gVisor), it stamps the
  // listen port + the cluster-reachable advertised Service URL. The proxy
  // listens on 0.0.0.0:<tcpPort> and open-session returns advertisedEndpoint
  // (the bind address isn't dialable cross-pod). Mutually exclusive with the
  // Unix-socket hostPath posture (AX_PROXY_SOCKET_PATH / K8S_PROXY_SOCKET_*).
  if (env.AX_PROXY_TCP_PORT !== undefined && env.AX_PROXY_TCP_PORT !== '') {
    const port = Number(env.AX_PROXY_TCP_PORT);
    if (!Number.isFinite(port) || port <= 0 || port > 65535) {
      throw new Error(
        `invalid AX_PROXY_TCP_PORT=${env.AX_PROXY_TCP_PORT}; expected a positive integer`,
      );
    }
    config.credentialProxy = {
      ...(config.credentialProxy ?? {}),
      tcpPort: port,
    };
  }
  if (
    env.AX_PROXY_ADVERTISED_ENDPOINT !== undefined &&
    env.AX_PROXY_ADVERTISED_ENDPOINT !== ''
  ) {
    config.credentialProxy = {
      ...(config.credentialProxy ?? {}),
      advertisedEndpoint: env.AX_PROXY_ADVERTISED_ENDPOINT,
    };
  }
  // TASK-149 — a TCP listen port WITHOUT an advertised endpoint would bind
  // 0.0.0.0 but advertise the undialable bind address (tcp://0.0.0.0:<port>)
  // to cross-pod runners. The chart always stamps both together; fail loud on
  // a partial config rather than ship a silently-unreachable proxy.
  if (
    config.credentialProxy?.tcpPort !== undefined &&
    config.credentialProxy.advertisedEndpoint === undefined
  ) {
    throw new Error(
      'AX_PROXY_TCP_PORT requires AX_PROXY_ADVERTISED_ENDPOINT — the bind address (0.0.0.0:<port>) is not dialable cross-pod; set the cluster Service URL',
    );
  }
  // Static-file serving for channel-web's SPA bundle. The chart's default
  // points this at `/opt/ax-next/host/web` — a stable path the agent
  // Dockerfile populates by COPY-ing channel-web/dist-web there directly,
  // avoiding the pnpm-internal `node_modules/.pnpm/...` layout. When unset,
  // the host pod boots without the static-files plugin and the public
  // listener returns 404 on `/` — which is the dev posture (Vite serves
  // the bundle at :5173 with /api/* proxied to the host).
  if (env.AX_STATIC_FILES_DIR !== undefined && env.AX_STATIC_FILES_DIR !== '') {
    config.staticFiles = { dir: env.AX_STATIC_FILES_DIR };
  }
  // ---- credentials admin routes (optional) -------------------------------
  // Translates the chart's `credentials.admin.enabled=true` (which lands
  // as AX_CREDENTIALS_ADMIN_ENABLED on the host pod) into the config
  // flag. Only the literal string 'true' (case-insensitive) flips it on
  // — anything else (unset, '', '0', 'false') leaves it undefined so
  // createK8sPlugins skips the plugin.
  if ((env.AX_CREDENTIALS_ADMIN_ENABLED ?? '').toLowerCase() === 'true') {
    config.credentialsAdmin = true;
  }

  // ---- open-mode gate (allow_user_installed_skills) ----------------------
  // Translates the chart's `skills.allowUserInstalled=true` (which lands as
  // AX_ALLOW_USER_INSTALLED_SKILLS on the host pod) into the config flag.
  // Only the literal string 'true' (case-insensitive) flips it on — anything
  // else (unset, '', '0', 'false') leaves it undefined so createK8sPlugins
  // defaults the broker's gate to false. Mirrors AX_CREDENTIALS_ADMIN_ENABLED.
  if ((env.AX_ALLOW_USER_INSTALLED_SKILLS ?? '').toLowerCase() === 'true') {
    config.allowUserInstalledSkills = true;
  }

  // ---- connector directory (TASK-1100) -------------------------------------
  // Chart `connectorDirectory.*` -> AX_CONNECTOR_DIRECTORY_{ENABLED,VERIFIED_ONLY,
  // REGISTRY_URL}. Only the literal 'true' (case-insensitive) turns a flag on.
  // The config key is set only when one of the three says something, matching
  // the "leave it unset" convention above.
  {
    const dirEnabled = (env.AX_CONNECTOR_DIRECTORY_ENABLED ?? '').toLowerCase() === 'true';
    const dirVerified = (env.AX_CONNECTOR_DIRECTORY_VERIFIED_ONLY ?? '').toLowerCase() === 'true';
    const dirUrl = env.AX_CONNECTOR_DIRECTORY_REGISTRY_URL ?? '';
    if (dirEnabled || dirVerified || dirUrl !== '') {
      config.connectorDirectory = {
        enabled: dirEnabled,
        verifiedPublishersOnly: dirVerified,
        ...(dirUrl !== '' ? { registryUrl: dirUrl } : {}),
      };
    }
  }

  // ---- skills bundle byte-store -------------------------------------------
  // Retired (out-of-git Part D2): skill bundle EXTRA files now ride the shared
  // blob store (AX_BLOB_BACKEND), not a skills-private git-tree repo. The old
  // AX_SKILLS_BUNDLE_ROOT env is gone — nothing to load here.
  //
  // (Blob store root: handled by blobConfigFromEnv above — AX_BLOB_BACKEND +
  // AX_BLOB_FS_ROOT / AX_BLOB_S3_* — TASK-71's selectable fs/s3 seam, which
  // TASK-68's attachments/artifacts work rides on.)

  // ---- titles (auto-titling subscriber) -----------------------------------
  // ALWAYS configured now — @ax/llm-anthropic + @ax/conversation-titles load
  // unconditionally and resolve the Anthropic key from the credential store at
  // call time, so titles no longer depend on a boot-time host env key (the
  // multi-tenant deploy stores its key in the DB via the first-run wizard).
  // `titles.model` is just the model override; AX_TITLE_MODEL sets it.
  //
  // The default falls through to DEFAULT_TITLE_MODEL exported from
  // @ax/conversation-titles — one source of truth (CLAUDE.md invariant I4).
  // Presets are exempt from I2's no-cross-plugin-imports rule (they wire
  // plugins together by definition); the chart's `values.yaml` literal is
  // the only remaining duplicate, and it must stay in lockstep with this
  // export by hand (helm can't import TS).
  {
    const titleModelRaw = env.AX_TITLE_MODEL;
    const titleModel =
      titleModelRaw === undefined || titleModelRaw === ''
        ? DEFAULT_TITLE_MODEL
        : titleModelRaw;
    config.titles = { model: titleModel };
  }

  // ---- host-side LLM tools bundle (web-tools) ------------------------------
  // It constructs its own Anthropic client from ANTHROPIC_API_KEY at init,
  // so it DOES still require a shared host key in the boot env — gate on its
  // presence (the same condition that used to gate titles). A multi-tenant
  // deploy without a shared host key gets titles (via the DB credential) but
  // not the host tools.
  if (env.ANTHROPIC_API_KEY !== undefined && env.ANTHROPIC_API_KEY !== '') {
    config.hostLlmTools = true;
  }

  // ---- web_extract egress allowlist (TASK-330) ----------------------------
  // Comma-separated hosts every user of this deployment may read silently.
  // Parsed loosely here (split, trim, drop blanks) and VALIDATED in the plugin,
  // which is the boundary that writes: a malformed host is skipped with a
  // warning there rather than failing the boot, because one typo in a
  // deployment's config must not take the host down. Unset means nobody is
  // pre-approved, which is the intended default — a miss is a hold, not a
  // refusal, so nothing breaks.
  const allowedHostsRaw = env.AX_WEB_EXTRACT_ALLOWED_HOSTS;
  if (allowedHostsRaw !== undefined && allowedHostsRaw.trim() !== '') {
    const hosts = allowedHostsRaw
      .split(',')
      .map((h) => h.trim())
      .filter((h) => h !== '');
    if (hosts.length > 0) config.webExtractAllowedHosts = hosts;
  }

  // ---- onboarding (first-run wizard) ------------------------------------
  // AX_PUBLIC_BASE_URL (optional): URL printed in the stdout banner so the
  // operator knows where to point their browser. When unset, the plugin
  // defaults to `http://<http.host>:<http.port>` (the bind address), which
  // is the internal bind addr and rarely the externally-visible URL.
  // AX_BOOTSTRAP_TOKEN is read directly by the plugin from process.env at
  // init — the preset loader surfaces the read here so the env-shape test's
  // scanner registers the var as known.
  const _axBootstrapToken = env.AX_BOOTSTRAP_TOKEN; // consumed by @ax/onboarding init
  if (parsedPublicBaseUrl !== undefined && rawPublicBaseUrl !== undefined) {
    // Use the validated raw string here (already trimmed). We deliberately
    // don't round-trip through URL.toString() because that would append a
    // trailing slash to a bare-host URL, and the onboarding banner does
    // `${baseUrl}/setup?token=...` — a trailing slash would yield `//setup`.
    // trustedOrigins above stripped to `.origin` because better-auth wants
    // a bare origin; the banner is happier with the operator's literal.
    config.onboarding = { publicBaseUrl: rawPublicBaseUrl };
  }
  return config;
}
