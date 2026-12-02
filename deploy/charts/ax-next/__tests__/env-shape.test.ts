// Chart-shape test: the host Deployment's env vars match what the host
// process actually reads at boot. This is the test that would have caught
// the PR #37 → issue #39 regression: the host pod crash-looping on
// `AX_HTTP_HOST is required` because the chart wired the http-server
// plugin into the preset but forgot to stamp its env vars onto the
// deployment.
//
// Strategy: parse `presets/k8s/src/index.ts` for every `env.*` read, render
// the chart with kind-dev-values, extract the deployment's env keys, and
// assert both directions:
//
//   1. Every env var marked REQUIRED by the source must appear in the
//      deployment (otherwise `loadK8sConfigFromEnv` throws at boot).
//   2. Every env var the deployment SETS must either be read by the
//      preset's loader OR appear on the explicit external-readers list
//      below (e.g. AX_CREDENTIALS_KEY is read by @ax/credentials at init,
//      not by the preset loader). Orphan env vars are usually a half-
//      wired plugin or a stale env from a deleted plugin.
//
// We deliberately reach into the preset's source rather than maintaining
// a hand-curated list — the loader is the contract, and a hand-curated
// list is exactly the thing that drifted in PR #37.

import { execFileSync, spawnSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadAll } from 'js-yaml';
import { describe, expect, it } from 'vitest';

import { HELM_REQUIRED_MESSAGE, resolveHelmGate } from './helm-required.js';

const here = dirname(fileURLToPath(import.meta.url));
const chartDir = resolve(here, '..');
const repoRoot = resolve(here, '../../../..');
const presetSourcePath = resolve(repoRoot, 'presets/k8s/src/index.ts');
const templatesDir = resolve(chartDir, 'templates');

const KIND_DEV_VALUES = resolve(chartDir, 'kind-dev-values.yaml');
// Every render needs a durable /files home (TASK-992). A values FILE, passed
// first, so kind-dev-values.yaml passed later and any --set still win over it.
const FILESTORE_FIXTURE = resolve(here, 'fixtures/filestore-values.yaml');
// Every render needs the artifact content origin's URL (agent artifacts).
const CONTENT_ORIGIN_FIXTURE = resolve(here, 'fixtures/content-origin-values.yaml');

const REQUIRED = [
  '-f',
  FILESTORE_FIXTURE,
  '-f',
  CONTENT_ORIGIN_FIXTURE,
  '--set',
  'credentials.key=test',
  '--set',
  'anthropic.apiKey=test',
  // http-server cookie key (required since issue #39). Kind-dev-values
  // sets this too, but renders without kind-dev need it explicitly.
  '--set',
  'http.cookieKey=0000000000000000000000000000000000000000000000000000000000000000',
  // No auth provider flag — auth-better is DB-driven (Phase 3). The
  // chart no longer fails template on missing auth env; the operator
  // walks /setup/* after install to mint the first admin user.
  //
  // TASK-608: host.preset=k8s (the legacy Strata memory) was removed and now
  // fails `helm template` on purpose, so this suite can no longer pin it to
  // isolate the base env set. `memory` is the only value left, and it's the
  // chart's own default, so there's nothing to --set here any more. The
  // memory-specific env vars that come along with it (AX_PRESET,
  // AX_MEMORY_*) aren't read by presets/k8s/src/index.ts — see
  // EXTERNAL_READERS below — and memory.test.ts covers the memory preset's
  // own env-vs-loader checks.
];

type K8sDoc = {
  apiVersion?: string;
  kind?: string;
  metadata?: { name?: string };
  spec?: Record<string, unknown>;
} & Record<string, unknown>;

function findHelm(): string | null {
  const probe = spawnSync('helm', ['version', '--short'], { stdio: 'ignore' });
  if (probe.status === 0) return 'helm';
  return null;
}

const HELM = findHelm();

function helmTemplate(extraArgs: readonly string[]): K8sDoc[] {
  if (!HELM) throw new Error('helm not available');
  const out = execFileSync(
    HELM,
    ['template', 'ax-test', chartDir, '--namespace', 'default', ...REQUIRED, ...extraArgs],
    {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    },
  );
  return (loadAll(out) as Array<K8sDoc | null>).filter(
    (d): d is K8sDoc => d != null && typeof d === 'object',
  );
}

const GATE = resolveHelmGate(HELM, process.env.AX_REQUIRE_HELM);
const describeIfHelm = GATE.mode === 'run' ? describe : describe.skip;

if (GATE.mode === 'skip') {
  console.warn(
    'helm CLI not available; env-shape tests skipped — run with helm in PATH for full coverage',
  );
}

// AX_REQUIRE_HELM=1 (CI's helm-render lane): helm absent is a hard failure, not
// a silent skip. Mirrors render.test.ts — see helm-required.ts.
if (GATE.mode === 'require-missing') {
  describe('chart env-shape: helm required', () => {
    it('helm must be installed when AX_REQUIRE_HELM is set', () => {
      throw new Error(HELM_REQUIRED_MESSAGE);
    });
  });
}

/**
 * Collect every `env.NAME` read inside `loadK8sConfigFromEnv` (and helpers
 * it transitively delegates to). The source is the contract; if we drift
 * from the chart, the test fails.
 */
function collectLoaderEnvReads(): { all: Set<string>; required: Set<string> } {
  const src = readFileSync(presetSourcePath, 'utf8');
  // Match `env.NAME` where NAME is upper-snake_case identifiers — the env
  // reads inside loadK8sConfigFromEnv and its helpers. The match
  // is intentionally broad: we want every env var the preset's loaders
  // touch, regardless of which helper they live in.
  const all = new Set<string>();
  for (const m of src.matchAll(/\benv\.([A-Z][A-Z0-9_]*)\b/g)) {
    all.add(m[1]!);
  }
  // "Required" = the loader throws when the var is missing. Detect via
  // the `'<NAME> is required'` error-message convention — both
  // the loader helpers use it (matched in
  // either direction: `'NAME is required'` or `requires NAME to be set`).
  const required = new Set<string>();
  for (const m of src.matchAll(/['"]([A-Z][A-Z0-9_]*) is required/g)) {
    required.add(m[1]!);
  }
  for (const m of src.matchAll(/requires ([A-Z][A-Z0-9_]*) to be set/g)) {
    required.add(m[1]!);
  }
  return { all, required };
}

/**
 * Env vars the host pod sets that are NOT read by the preset loader.
 * These are read by plugins / CLI / debug at runtime; the chart still
 * needs to stamp them but they don't show up in the loader scan.
 */
const EXTERNAL_READERS: ReadonlySet<string> = new Set([
  // CLI bootstrap reads the config path before any plugin loads.
  'AX_CONFIG_PATH',
  // @ax/credentials reads at init().
  'AX_CREDENTIALS_KEY',
  // @ax/agents' resolveAllowedModels reads at init() (TASK-326). Stamped
  // only when config.models.default is non-empty; empty means "keep the
  // built-in DEFAULT_ALLOWED_MODELS".
  'AX_AGENT_MODELS_ALLOWED',
  // (ANTHROPIC_API_KEY removed: loadK8sConfigFromEnv now reads it directly
  //  to gate the conditional load of @ax/conversation-titles.)
  // Read by @ax/http-server at init() — silences the empty-allow-list
  // warning when the chart deliberately doesn't pin allowedOrigins.
  'AX_HTTP_ALLOW_NO_ORIGINS',
  // Read by @ax/http-server's plugin.ts on every request (parsed by client-ip.ts), not by the
  // preset loader. Stamped only when http.trustedProxyHops is set (TASK-1279).
  'AX_TRUST_PROXY',
  // Intermediate: helper for building DATABASE_URL via $(PGPASSWORD)
  // substitution; the host process never reads it directly.
  'PGPASSWORD',
  // kind-dev-values turns on debug logging via this env. No plugin
  // reads it today, but the values file sets it; allow-listing keeps
  // the test from failing on the kind path.
  'LOG_LEVEL',
  // TASK-608: this suite scans ONLY presets/k8s/src/index.ts, the base k8s
  // assembly loader. `memory` (the chart's only preset now) always renders
  // these too, but they're read by presets/memory/src/index.ts and
  // packages/cli/src/commands/serve.ts, one layer up — see memory.test.ts
  // for the memory preset's own env-vs-loader coverage.
  'AX_PRESET',
  'AX_MEMORY_FACTS_DB_PATH',
  'AX_MEMORY_EXPORT_HOST_ROOT',
  'AX_MEMORY_EXPORT_NFS_SERVER',
  'AX_MEMORY_EXPORT_NFS_PATH',
  // AX_WORKSPACE_ROOT / _BACKEND / _GIT_SERVER_URL / _GIT_SERVER_TOKEN were
  // here until TASK-996 removed them from the chart. Nothing reads them since
  // TASK-995; do not add them back.
]);

// The subchart fetch this file used to run in its own `beforeAll` — a copy of
// render.test.ts's `helmRepoSync` (commit f01b2fcd), kept inline back then "so
// the two test files stay independently isolated" — now happens once per run in
// vitest's globalSetup. That independence is exactly what broke: three parallel
// copies, each wrapped in a 3x retry, raced on the shared helm cache and turned
// a flaky index into a 30s hook timeout. See __tests__/helm-deps.ts (TASK-316).

describeIfHelm('host deployment env vs preset loader', () => {
  function renderHostDeployment(extraArgs: readonly string[] = []): K8sDoc {
    const docs = helmTemplate(['-f', KIND_DEV_VALUES, ...extraArgs]);
    const dep = docs.find(
      (d) =>
        d.kind === 'Deployment' &&
        (d.metadata?.name ?? '').endsWith('-host'),
    );
    if (dep === undefined) throw new Error('host Deployment not found in render');
    return dep;
  }

  /**
   * Render the host Deployment with the chart's default values only —
   * no kind-dev overrides. Use for tests pinning production-shape
   * behavior that kind-dev intentionally diverges from (e.g., the
   * proxy-socket emptyDir).
   */
  function renderHostDeploymentDefaults(): K8sDoc {
    const docs = helmTemplate([]);
    const dep = docs.find(
      (d) =>
        d.kind === 'Deployment' &&
        (d.metadata?.name ?? '').endsWith('-host'),
    );
    if (dep === undefined) throw new Error('host Deployment not found in render');
    return dep;
  }

  function envKeysOf(deployment: K8sDoc): Set<string> {
    const spec = deployment.spec as { template?: { spec?: { containers?: Array<{ env?: Array<{ name?: string }> }> } } };
    const container = spec?.template?.spec?.containers?.[0];
    const out = new Set<string>();
    for (const e of container?.env ?? []) {
      if (typeof e.name === 'string') out.add(e.name);
    }
    return out;
  }

  it('host deployment sets every env var the preset loader requires', () => {
    const { required } = collectLoaderEnvReads();
    const deploymentEnv = envKeysOf(renderHostDeployment());

    // Some required-by-loader vars are gated by other config. The test
    // shape is: when the chart's defaults+kind-dev-values render the
    // host pod, every var the loader needs at THAT shape must be set.
    // Workspace-backend-specific required vars are NOT all required for
    // a kind-dev render (only the `local` backend's vars are). Filter
    // those out by checking only the always-required set.
    const ALWAYS_REQUIRED = new Set([
      'DATABASE_URL',
      'AX_K8S_HOST_IPC_URL',
      'AX_HTTP_HOST',
      'AX_HTTP_PORT',
      'AX_HTTP_COOKIE_KEY',
      // TASK-992: every agent's durable /files home is required, so the
      // loader refuses to boot without these and every render stamps them.
      'AX_FILESTORE_SERVER',
      'AX_FILESTORE_EXPORT_PATH',
    ]);

    const requiredForKindDev = [...required].filter((v) => ALWAYS_REQUIRED.has(v));
    const missing = requiredForKindDev.filter((v) => !deploymentEnv.has(v));
    expect(missing, `loader requires these env vars but host deployment doesn't set them: ${missing.join(', ')}`).toEqual([]);
  });

  it('host deployment env vars are all read by the preset loader or a known external reader', () => {
    const { all: loaderReads } = collectLoaderEnvReads();
    const deploymentEnv = envKeysOf(renderHostDeployment());

    const known = new Set<string>([...loaderReads, ...EXTERNAL_READERS]);
    const orphans = [...deploymentEnv].filter((v) => !known.has(v));
    expect(orphans, `host deployment sets env vars no plugin reads: ${orphans.join(', ')}`).toEqual([]);
  });

  it('a configured model allow-list is not flagged as an orphan env var (TASK-326)', () => {
    // AX_AGENT_MODELS_ALLOWED is read by @ax/agents' resolveAllowedModels at
    // plugin init, so the loader scan cannot see it. The default render
    // stamps nothing, which means the orphan check above never exercises
    // this path — render it deliberately.
    const { all: loaderReads } = collectLoaderEnvReads();
    const env = envKeysOf(
      renderHostDeployment([
        '--set',
        'config.models.default={anthropic/claude-opus-4-7}',
      ]),
    );
    expect(env.has('AX_AGENT_MODELS_ALLOWED')).toBe(true);

    const known = new Set<string>([...loaderReads, ...EXTERNAL_READERS]);
    const orphans = [...env].filter((v) => !known.has(v));
    expect(orphans, `orphan env vars: ${orphans.join(', ')}`).toEqual([]);
  });

  it('proxy trust, when set, is stamped and is not an orphan env var (TASK-1279)', () => {
    // AX_TRUST_PROXY is read by @ax/http-server on every request, so the
    // loader scan cannot see it, and the kind render stamps nothing for the
    // orphan check above to exercise. Render it deliberately.
    const { all: loaderReads } = collectLoaderEnvReads();
    const dep = renderHostDeployment(['--set', 'http.trustedProxyHops=2']);
    const spec = dep.spec as {
      template?: { spec?: { containers?: Array<{ env?: Array<{ name?: string; value?: string }> }> } };
    };
    const env = spec.template?.spec?.containers?.[0]?.env ?? [];
    expect(env.filter((e) => e.name === 'AX_TRUST_PROXY')).toEqual([{ name: 'AX_TRUST_PROXY', value: '2' }]);

    const known = new Set<string>([...loaderReads, ...EXTERNAL_READERS]);
    const orphans = [...envKeysOf(dep)].filter((v) => !known.has(v));
    expect(orphans, `orphan env vars: ${orphans.join(', ')}`).toEqual([]);
  });

  it.each([
    ['kind-dev render', [] as string[]],
    ['blob.backend=fs', ['--set', 'blob.backend=fs']],
    [
      'old values from a pre-TASK-996 release',
      ['--set', 'workspace.backend=git-protocol', '--set', 'gitServer.enabled=true'],
    ],
  ])('stamps no AX_WORKSPACE_* env (%s): the git workspace tier is gone (TASK-996)', (_l, args) => {
    const env = [...envKeysOf(renderHostDeployment(args))];
    expect(env.filter((v) => v.startsWith('AX_WORKSPACE_'))).toEqual([]);
  });

  it('public-http port matches AX_HTTP_PORT env value', () => {
    const dep = renderHostDeployment();
    const spec = dep.spec as {
      template?: {
        spec?: {
          containers?: Array<{
            ports?: Array<{ name?: string; containerPort?: number }>;
            env?: Array<{ name?: string; value?: string }>;
          }>;
        };
      };
    };
    const container = spec.template?.spec?.containers?.[0];
    const publicHttpPort = container?.ports?.find((p) => p.name === 'public-http')?.containerPort;
    const httpPortEnv = container?.env?.find((e) => e.name === 'AX_HTTP_PORT')?.value;
    expect(publicHttpPort).toBeDefined();
    expect(httpPortEnv).toBeDefined();
    expect(String(publicHttpPort)).toBe(String(httpPortEnv));
  });

  it('stamps the artifact content origin env the loader reads, and content-http matches AX_CONTENT_PORT', () => {
    // parseContentOrigin (content-origin.ts) refuses to boot without
    // AX_CONTENT_ORIGIN / AX_CONTENT_FRAME_ANCESTORS, and its message lives
    // outside index.ts, so the required-set scan above can't see it. Pin the
    // trio here: the loader reads each, and both renders stamp each.
    const CONTENT_ENV = ['AX_CONTENT_ORIGIN', 'AX_CONTENT_PORT', 'AX_CONTENT_FRAME_ANCESTORS'];
    const { all: loaderReads } = collectLoaderEnvReads();
    expect(CONTENT_ENV.filter((v) => !loaderReads.has(v))).toEqual([]);
    for (const dep of [renderHostDeployment(), renderHostDeploymentDefaults()]) {
      const container = (dep.spec as {
        template?: { spec?: { containers?: Array<{
          ports?: Array<{ name?: string; containerPort?: number }>;
          env?: Array<{ name?: string; value?: string }>;
        }> } };
      }).template?.spec?.containers?.[0];
      const env = new Map((container?.env ?? []).map((e) => [e.name, e.value]));
      for (const v of CONTENT_ENV) expect(env.get(v), v).toBeTruthy();
      const contentPort = container?.ports?.find((p) => p.name === 'content-http')?.containerPort;
      expect(String(contentPort)).toBe(env.get('AX_CONTENT_PORT'));
      expect(env.get('AX_CONTENT_PORT')).toBe('9091');
    }
  });

  it('ipc-http port and PORT env match', () => {
    const dep = renderHostDeployment();
    const spec = dep.spec as {
      template?: {
        spec?: {
          containers?: Array<{
            ports?: Array<{ name?: string; containerPort?: number }>;
            env?: Array<{ name?: string; value?: string }>;
          }>;
        };
      };
    };
    const container = spec.template?.spec?.containers?.[0];
    const ipcPort = container?.ports?.find((p) => p.name === 'ipc')?.containerPort;
    const portEnv = container?.env?.find((e) => e.name === 'PORT')?.value;
    expect(ipcPort).toBeDefined();
    expect(portEnv).toBeDefined();
    expect(String(ipcPort)).toBe(String(portEnv));
  });

  // The credential-proxy plugin's preset config defaults its unix socket
  // to /var/run/ax/proxy.sock. The container runs as UID 1000 (per the
  // agent Dockerfile), so the chart must (a) mount a writable dir there
  // and (b) set fsGroup=1000 (or chown for hostPath) so the proxy's
  // listen() doesn't fail with EACCES at boot.
  //
  // Two branches in the template — the volume backing depends on whether
  // sandbox.proxySocketHostPath is set:
  //   - unset (production default) → emptyDir (private to the host pod;
  //     fsGroup makes it writable as UID 1000).
  //   - set (kind / single-node)  → hostPath at the configured path
  //     (shared with runner pods so cross-pod Unix socket works; an
  //     init container chowns the dir since fsGroup doesn't apply here).
  // We assert both branches independently so a regression in either is
  // a loud failure.

  it('default render: mounts an emptyDir at /var/run/ax for the credential-proxy socket', () => {
    // Render WITHOUT kind-dev-values so we exercise the
    // proxySocketHostPath-unset branch (production default).
    const dep = renderHostDeploymentDefaults();
    const spec = dep.spec as {
      template?: {
        spec?: {
          containers?: Array<{
            volumeMounts?: Array<{ name?: string; mountPath?: string }>;
          }>;
          volumes?: Array<{ name?: string; emptyDir?: object; hostPath?: object }>;
        };
      };
    };
    const container = spec.template?.spec?.containers?.[0];
    const mount = container?.volumeMounts?.find((m) => m.mountPath === '/var/run/ax');
    expect(mount, 'volumeMount at /var/run/ax').toBeDefined();
    const volume = spec.template?.spec?.volumes?.find((v) => v.name === mount?.name);
    expect(volume, `volume backing the /var/run/ax mount`).toBeDefined();
    expect(volume?.emptyDir, `${mount?.name} must be an emptyDir`).toBeDefined();
    expect(volume?.hostPath, `${mount?.name} must NOT be a hostPath in default render`).toBeUndefined();
  });

  it('kind-dev render: mounts the configured hostPath at /var/run/ax', () => {
    // kind-dev-values.yaml sets sandbox.proxySocketHostPath. The runner
    // pods need to reach the host pod's credential-proxy via a unix
    // socket — and the only cross-pod Unix-socket path on a single
    // kind node is via a shared hostPath. The chart template must
    // route through the hostPath branch when this value is set.
    const dep = renderHostDeployment();
    const spec = dep.spec as {
      template?: {
        spec?: {
          containers?: Array<{
            volumeMounts?: Array<{ name?: string; mountPath?: string }>;
          }>;
          volumes?: Array<{
            name?: string;
            emptyDir?: object;
            hostPath?: { path?: string; type?: string };
          }>;
        };
      };
    };
    const container = spec.template?.spec?.containers?.[0];
    const mount = container?.volumeMounts?.find((m) => m.mountPath === '/var/run/ax');
    expect(mount, 'volumeMount at /var/run/ax').toBeDefined();
    const volume = spec.template?.spec?.volumes?.find((v) => v.name === mount?.name);
    expect(volume, 'volume backing the /var/run/ax mount').toBeDefined();
    expect(volume?.hostPath, `${mount?.name} must be a hostPath under kind-dev`).toBeDefined();
    expect(volume?.hostPath?.path, 'hostPath.path').toBe('/var/lib/ax-next-proxy');
    // DirectoryOrCreate so the kubelet creates the dir on first boot
    // (the path doesn't exist on a fresh node).
    expect(volume?.hostPath?.type, 'hostPath.type').toBe('DirectoryOrCreate');
    expect(volume?.emptyDir, `${mount?.name} must NOT also be emptyDir`).toBeUndefined();
  });

  it('host pod sets fsGroup=1000 so emptyDirs are writable by the UID-1000 user', () => {
    const dep = renderHostDeployment();
    const spec = dep.spec as {
      template?: {
        spec?: {
          securityContext?: { fsGroup?: number; runAsUser?: number; runAsGroup?: number };
        };
      };
    };
    const sc = spec.template?.spec?.securityContext;
    expect(sc?.fsGroup, 'pod-level fsGroup').toBe(1000);
    expect(sc?.runAsUser, 'pod-level runAsUser').toBe(1000);
    expect(sc?.runAsGroup, 'pod-level runAsGroup').toBe(1000);
  });

  // channel-web SPA (default-on). The chart stamps AX_STATIC_FILES_DIR onto
  // the host deployment so the @ax/static-files plugin loads pointing at
  // the in-image bundle. With the env unset, the public listener returns
  // 404 on `/` (which is what API-only deploys want).
  it('default render stamps AX_STATIC_FILES_DIR so the SPA is served', () => {
    const env = envKeysOf(renderHostDeployment());
    expect(env.has('AX_STATIC_FILES_DIR'), 'channelWeb.enabled defaults true').toBe(true);
  });

  it('channelWeb.enabled=false drops AX_STATIC_FILES_DIR', () => {
    const env = envKeysOf(
      renderHostDeployment(['--set', 'channelWeb.enabled=false']),
    );
    expect(env.has('AX_STATIC_FILES_DIR')).toBe(false);
  });

  // Open-mode gate (allow_user_installed_skills) — ON by default. The chart
  // stamps AX_ALLOW_USER_INSTALLED_SKILLS=true unless skills.allowUserInstalled
  // is explicitly set to false. The preset's loadK8sConfigFromEnv reads it;
  // the per-skill host/credential approval card is the security backstop.
  // Deployments that want curated-only mode set skills.allowUserInstalled: false.
  it('default render stamps AX_ALLOW_USER_INSTALLED_SKILLS=true', () => {
    const dep = renderHostDeployment();
    const env = envKeysOf(dep);
    expect(env.has('AX_ALLOW_USER_INSTALLED_SKILLS')).toBe(true);
    const spec = dep.spec as {
      template?: { spec?: { containers?: Array<{ env?: Array<{ name?: string; value?: string }> }> } };
    };
    const v = spec.template?.spec?.containers?.[0]?.env?.find(
      (e) => e.name === 'AX_ALLOW_USER_INSTALLED_SKILLS',
    )?.value;
    expect(v).toBe('true');
  });

  it('skills.allowUserInstalled=false does NOT stamp AX_ALLOW_USER_INSTALLED_SKILLS', () => {
    const env = envKeysOf(renderHostDeployment(['--set', 'skills.allowUserInstalled=false']));
    expect(env.has('AX_ALLOW_USER_INSTALLED_SKILLS')).toBe(false);
  });

  it('skills.allowUserInstalled=true stamps AX_ALLOW_USER_INSTALLED_SKILLS=true', () => {
    const dep = renderHostDeployment(['--set', 'skills.allowUserInstalled=true']);
    const env = envKeysOf(dep);
    expect(env.has('AX_ALLOW_USER_INSTALLED_SKILLS')).toBe(true);
    const spec = dep.spec as {
      template?: { spec?: { containers?: Array<{ env?: Array<{ name?: string; value?: string }> }> } };
    };
    const v = spec.template?.spec?.containers?.[0]?.env?.find(
      (e) => e.name === 'AX_ALLOW_USER_INSTALLED_SKILLS',
    )?.value;
    expect(v).toBe('true');
  });
});

/**
 * THE THIRD GATE (TASK-347): an env var the preset READS that the chart can
 * never stamp.
 *
 * The two gates above are both anchored on the rendered Deployment, and so
 * neither can see this case. Gate 1 only checks vars the loader marks
 * REQUIRED; gate 2 only checks vars the deployment already sets. An OPTIONAL
 * var that no template mentions is invisible to both — the code reads it,
 * nothing can ever set it, and CI stays green.
 *
 * That is exactly how TASK-325 happened. The workspace switch's env var (then
 * `AX_AGENT_WORKSPACE_PREVIEW`; the switch itself is retired since TASK-360) was read
 * as a bare `process.env` lookup, was optional, and had no chart value, so the
 * whole agent-workspace UI — and later the #504 file browser behind it —
 * shipped unreachable on any fresh install.
 *
 * WHY THIS ONE SCANS SOURCE INSTEAD OF RENDERING. The question is "can the
 * chart EVER stamp this?", which a render cannot answer: a render only shows
 * one configuration, and re-rendering with every feature switched on is not
 * possible — the chart's own validators make some of them mutually exclusive
 * (`sandbox.proxySocketHostPath` vs `credentialProxy.tcp.enabled` fail the
 * template if both are set). Two earlier attempts foundered there, one of them
 * on an errored render that produced an empty file and counted NOTHING as
 * stamped. A template that mentions the var in an env entry can stamp it under
 * some configuration; one that never mentions it cannot stamp it under any.
 *
 * Consequently this gate needs no helm, and is deliberately outside
 * `describeIfHelm` — it still runs when the CLI is absent.
 *
 * WHAT IT CANNOT SEE, by construction: env vars read by PLUGINS rather than by
 * the preset loader — `OPENROUTER_API_KEY`, for instance, which is read inside
 * @ax/llm-openrouter and appears nowhere in this scan.
 *
 * That one is also the reason not to widen the scan naively: on k8s the preset
 * loads that plugin with `credentialResolution: true`, so its key comes from
 * the credentials table and the chart is CORRECT not to stamp it. A scan over
 * every package would report it, and be wrong. Deciding stampability for a
 * plugin-read var means knowing whether it has a credential path, which is a
 * bigger and much noisier job. This gate covers the preset, which is where the
 * k8s deployment's own configuration surface is decided.
 */
const NEVER_OPERATOR_FACING: ReadonlyMap<string, string> = new Map([
  [
    'AX_RUNNER_BINARY',
    'Overrides the claude-sdk runner binary PATH. The binary ships inside the ' +
      'image at a fixed location, so an operator who pointed this elsewhere ' +
      'would only break the runner. Dev/test override, deliberately not a value.',
  ],
  [
    'AX_PROXY_SOCKET_PATH',
    'The credential-proxy socket path INSIDE the pod, which is a convention ' +
      'shared by the host and the runner rather than a deployment choice. The ' +
      'operator-facing knob is sandbox.proxySocketHostPath (where the socket ' +
      'lives on the NODE), which is stamped.',
  ],
]);

describe('preset env reads the chart can never stamp (TASK-347)', () => {
  /** Every env var name any chart template actually stamps as a var. */
  function collectStampedEnvNames(): Set<string> {
    const out = new Set<string>();
    // node:fs globSync has no `absolute` option — it yields paths relative
    // to `cwd`, which readFileSync then resolves against the PROCESS cwd.
    const files = [
      ...globSync('**/*.yaml', { cwd: templatesDir }),
      ...globSync('**/*.tpl', { cwd: templatesDir }),
    ].map((f) => resolve(templatesDir, f));
    // An over-guard, per the drift-guard rule: a scan that stops finding its
    // own corpus must fail loudly rather than pass vacuously.
    expect(files.length, 'chart templates found').toBeGreaterThan(5);
    for (const file of files) {
      // `- name: FOO` under an `env:` list. Matching the env-entry shape
      // rather than a bare mention is what keeps a var that appears only in
      // a COMMENT from counting as stamped.
      for (const m of readFileSync(file, 'utf8').matchAll(
        /^\s*-\s*name:\s*"?([A-Z][A-Z0-9_]*)"?\s*$/gm,
      )) {
        out.add(m[1]!);
      }
    }
    return out;
  }

  it('every optional env var the preset reads can be stamped by some configuration', () => {
    const { all: reads } = collectLoaderEnvReads();
    const stamped = collectStampedEnvNames();

    expect(reads.size, 'preset env reads found').toBeGreaterThan(20);
    expect(stamped.size, 'stamped env names found').toBeGreaterThan(20);

    const unstampable = [...reads]
      .filter((name) => !stamped.has(name))
      .filter((name) => !NEVER_OPERATOR_FACING.has(name))
      .sort();

    expect(
      unstampable,
      'the preset reads these env vars and NO chart template stamps them, so ' +
        'no operator can ever set them — the TASK-325 defect. Either add a ' +
        'value + env entry to the chart, or add the name to ' +
        'NEVER_OPERATOR_FACING with the reason it is not operator-facing: ' +
        unstampable.join(', '),
    ).toEqual([]);
  });

  it('the exemption list has no stale entries', () => {
    // A list nobody prunes is how a guard quietly stops guarding. An entry
    // that the preset no longer reads, or that the chart has since learned to
    // stamp, is a claim that has expired.
    const { all: reads } = collectLoaderEnvReads();
    const stamped = collectStampedEnvNames();

    const notRead = [...NEVER_OPERATOR_FACING.keys()].filter(
      (name) => !reads.has(name),
    );
    expect(
      notRead,
      `exempted but the preset no longer reads: ${notRead.join(', ')}`,
    ).toEqual([]);

    const nowStamped = [...NEVER_OPERATOR_FACING.keys()].filter((name) =>
      stamped.has(name),
    );
    expect(
      nowStamped,
      `exempted as not-operator-facing, but the chart stamps them: ${nowStamped.join(', ')}`,
    ).toEqual([]);
  });
});
