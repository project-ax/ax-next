// Chart render tests for the ax-next chart: capability gates, env shape,
// NetworkPolicies, and the retired git-server tier staying retired.
//
// Strategy: shell out to `helm template`, parse the multi-doc YAML, and
// assert on the resulting resources. The tests gate on `helm` being on the
// PATH; if it's not, every test inside the suite is skipped with a clear
// console.warn so CI doesn't silently pass over a missing dep.
//
// History: this file began as the git-server StatefulSet suite. TASK-995
// removed the git workspace tier from the host and runner, and TASK-996
// removed the git-server templates, its NetworkPolicy rule, its auth Secret
// and the host's AX_WORKSPACE_* env from the chart. The suite below pins
// that they stay gone, including for a `--reuse-values` upgrade whose old
// values still say `gitServer.enabled=true`.

import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { load, loadAll } from 'js-yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HELM_REQUIRED_MESSAGE, resolveHelmGate } from './helm-required.js';

const here = dirname(fileURLToPath(import.meta.url));
const chartDir = resolve(here, '..');
// Every render needs a durable /files home (TASK-992). A values FILE, passed
// first, so overlay files passed later and any --set still win over it.
const FILESTORE_FIXTURE = resolve(here, 'fixtures/filestore-values.yaml');
// Every render needs the artifact content origin's URL (agent artifacts).
const CONTENT_ORIGIN_FIXTURE = resolve(here, 'fixtures/content-origin-values.yaml');

/** Stable required values so each test only sets what it's actually checking. */
const REQUIRED = [
  '-f',
  FILESTORE_FIXTURE,
  '-f',
  CONTENT_ORIGIN_FIXTURE,
  '--set',
  'credentials.key=test',
  '--set',
  'anthropic.apiKey=test',
  // Required since issue #39: http-server's cookie signing key. 64-hex-char
  // zero is fine for chart-render tests; these never boot the host.
  // (Auth-provider env is gone since Phase 3 — auth-better is DB-driven.)
  '--set',
  'http.cookieKey=0000000000000000000000000000000000000000000000000000000000000000',
];

/** A rendered k8s resource. Loose typing — tests narrow as needed. */
type K8sDoc = {
  apiVersion?: string;
  kind?: string;
  metadata?: {
    name?: string;
    namespace?: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
  };
  // `any` here is deliberate: tests reach deep into `spec` and a more
  // precise type would require modeling every k8s resource shape we
  // assert on. The yaml is parsed as opaque; assertions narrow by use.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  spec?: Record<string, any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
} & Record<string, any>;

/** Detect helm at module load. Returns null if absent. */
function findHelm(): string | null {
  const probe = spawnSync('helm', ['version', '--short'], { stdio: 'ignore' });
  if (probe.status === 0) return 'helm';
  return null;
}

const HELM = findHelm();

/** Run `helm template ax-test <chart> <extraArgs...>` and parse YAML docs. */
function helmTemplate(extraArgs: readonly string[]): K8sDoc[] {
  if (!HELM) throw new Error('helm not available');
  // stdio[2] = 'ignore' silences helm's noisy `walk.go:74: found symbolic
  // link in path` warnings (it walks pnpm-symlinked paths in node_modules
  // when scanning the chart). They're harmless and would drown actual
  // failures in CI logs.
  const out = execFileSync(
    HELM,
    ['template', 'ax-test', chartDir, '--namespace', 'default', ...REQUIRED, ...extraArgs],
    {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    },
  );
  // js-yaml's loadAll may emit nulls for empty docs (between separators).
  return (loadAll(out) as Array<K8sDoc | null>).filter(
    (d): d is K8sDoc => d != null && typeof d === 'object',
  );
}

/** Helm-template, capturing stderr — used to assert on `required` failures. */
function helmTemplateExpectFailure(extraArgs: readonly string[]): {
  status: number;
  stderr: string;
} {
  if (!HELM) throw new Error('helm not available');
  const r = spawnSync(
    HELM,
    ['template', 'ax-test', chartDir, '--namespace', 'default', ...REQUIRED, ...extraArgs],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
  );
  return { status: r.status ?? -1, stderr: r.stderr ?? '' };
}

const GATE = resolveHelmGate(HELM, process.env.AX_REQUIRE_HELM);
const describeIfHelm = GATE.mode === 'run' ? describe : describe.skip;

if (GATE.mode === 'skip') {
  console.warn(
    'helm CLI not available; chart-render tests skipped — run with helm in PATH for full coverage',
  );
}

// AX_REQUIRE_HELM=1 (CI's helm-render lane): helm absent is a hard failure, not
// a silent skip. This is the regression guard — without it, dropping helm from
// CI would make the guard suite green-but-empty again (the TASK-1 defect).
if (GATE.mode === 'require-missing') {
  describe('chart-render guards: helm required', () => {
    it('helm must be installed when AX_REQUIRE_HELM is set', () => {
      throw new Error(HELM_REQUIRED_MESSAGE);
    });
  });
}

describeIfHelm('ax-next chart: Agent Sandbox backend', () => {
  const enabled = ['--set', 'sandbox.backend=agent-sandbox', '--set', 'credentialProxy.tcp.enabled=true'];
  it('wires the backend and least-privilege namespaced Sandbox RBAC', () => {
    const docs = helmTemplate(enabled);
    const deployment = docs.find((doc) => doc.kind === 'Deployment' && doc.metadata?.labels?.['app.kubernetes.io/component'] === 'host');
    expect(deployment?.spec?.template.spec.containers[0].env).toEqual(expect.arrayContaining([
      { name: 'K8S_SANDBOX_BACKEND', value: 'agent-sandbox' },
      { name: 'K8S_AGENT_SANDBOX_API_VERSION', value: 'v1beta1' },
    ]));
    const role = docs.find((doc) => doc.kind === 'Role' && doc.rules.some((rule: { apiGroups: string[] }) => rule.apiGroups.some(group => group === 'agents.x-k8s.io')));
    expect(role?.rules).toEqual(expect.arrayContaining([{ apiGroups: ['agents.x-k8s.io'], resources: ['sandboxes'], verbs: ['create', 'get', 'list', 'delete'] }]));
    expect(docs.some((doc) => doc.kind === 'ClusterRole')).toBe(false);
    const fence = docs.find((doc) => doc.kind === 'NetworkPolicy' && doc.metadata?.name?.endsWith('sandbox-restrict'));
    expect(fence).toBeDefined();
    expect(JSON.stringify(fence)).not.toContain('0.0.0.0/0');
    expect(docs.some((doc) => ['SandboxTemplate', 'SandboxWarmPool'].includes(doc.kind ?? ''))).toBe(false);
  });
  it('adds no Sandbox permissions in ordinary Pod mode', () => {
    const docs = helmTemplate([]);
    expect(docs.filter((doc) => doc.kind === 'Role').some((doc) => doc.rules.some((rule: { apiGroups: string[] }) => rule.apiGroups.some(group => group === 'agents.x-k8s.io')))).toBe(false);
  });
  it.each([
    ['sandbox.runtimeClassName=', 'runtimeClassName=gvisor'],
    ['networkPolicies.enabled=false', 'proxy-only egress'],
    ['credentialProxy.tcp.enabled=false', 'credentialProxy.tcp.enabled=true'],
    ['sandbox.proxySocketHostPath=/host/socket', 'hostPath'],
  ])('fails unsafe configuration %s', (override, message) => {
    const result = helmTemplateExpectFailure([...enabled, '--set', override]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(message);
  });
});

// The subchart tarballs (postgresql) that `helm template` needs in charts/ are
// fetched once per run by vitest's globalSetup — see __tests__/helm-deps.ts.
// This file used to do it from its own `beforeAll`, as did blob-backend and
// env-shape; three parallel copies raced on the shared helm cache (TASK-316).

/**
 * Pull the host Deployment's env array out of a parsed render. Loose typing —
 * tests narrow on `name` and `value`/`valueFrom`.
 */
type EnvVar = {
  name: string;
  value?: string;
  valueFrom?: Record<string, unknown>;
};

function findHostEnv(docs: K8sDoc[]): EnvVar[] {
  const host = docs.find(
    (d) => d.kind === 'Deployment' && d.metadata?.name === 'ax-test-ax-next-host',
  );
  if (!host) throw new Error('host Deployment not found in render');
  const containers = (host.spec as { template?: { spec?: { containers?: Array<{ env?: EnvVar[] }> } } })
    ?.template?.spec?.containers;
  return containers?.[0]?.env ?? [];
}

/** Every string anywhere in a rendered doc, for "this word never appears" checks. */
function allStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) allStrings(v, out);
  else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      allStrings(v, out);
    }
  }
  return out;
}

const KIND_VALUES = resolve(chartDir, 'kind-dev-values.yaml');
const GKE_VALUES = resolve(chartDir, 'gke-values.yaml');

/**
 * The renders that ship: the defaults, the kind overlay, the GKE overlay, and
 * a `--reuse-values` upgrade from a pre-TASK-996 release. Helm hands the old
 * release's values to the new templates, so that last one still says
 * `workspace.backend=git-protocol` and `gitServer.enabled=true`.
 */
const SHIPPED_RENDERS: ReadonlyArray<readonly [label: string, args: readonly string[]]> = [
  ['defaults', []],
  ['kind-dev-values.yaml', ['-f', KIND_VALUES]],
  ['gke-values.yaml', ['-f', GKE_VALUES, '-f', CONTENT_ORIGIN_FIXTURE, '--set', 'sandbox.filestore.server=10.9.8.7']],
  [
    'old values from a pre-TASK-996 release',
    [
      '--set', 'workspace.backend=git-protocol',
      '--set', 'gitServer.enabled=true',
      '--set', 'gitServer.storage=10Gi',
      '--set', 'gitServer.port=7780',
      '--set', 'gitServerImage.repository=ax-next/git-server',
    ],
  ],
];

describeIfHelm('ax-next chart: the git-server tier is retired (TASK-996)', () => {
  it.each(SHIPPED_RENDERS)('%s: no git-server object, rule, secret or env renders', (_label, args) => {
    const docs = helmTemplate(args);
    expect(docs.length, 'the render produced documents').toBeGreaterThan(0);

    // No object is named for the tier. (The postgresql subchart's StatefulSet
    // is the only one left in a default render.)
    expect(docs.filter((d) => (d.metadata?.name ?? '').includes('git-server'))).toEqual([]);
    expect(
      docs.filter((d) => d.kind === 'StatefulSet').map((d) => d.metadata?.name),
    ).not.toContain('ax-test-ax-next-git-server-experimental');

    // No object, label, selector, env var, port name or image mentions it.
    const text = docs.flatMap((d) => allStrings(d));
    expect(text.filter((t) => /git-server|git_server|gitserver/i.test(t))).toEqual([]);

    // The host's env carries none of the retired workspace settings.
    const names = findHostEnv(docs).map((e) => e.name);
    expect(names.filter((n) => n.startsWith('AX_WORKSPACE_'))).toEqual([]);
    expect(names.filter((n) => n.startsWith('AX_GIT_SERVER_'))).toEqual([]);

    // No NetworkPolicy opens a port the git-server used to listen on.
    const nps = docs.filter((d) => d.kind === 'NetworkPolicy');
    const ports = nps.flatMap((np) =>
      [...((np.spec?.egress as unknown[]) ?? []), ...((np.spec?.ingress as unknown[]) ?? [])].flatMap(
        (r) => ((r as { ports?: Array<{ port?: unknown }> }).ports ?? []).map((p) => p.port),
      ),
    );
    expect(ports).not.toContain(7780);
  });
});

describeIfHelm('ax-next chart: the host disk follows blob.backend (TASK-996)', () => {
  function workspacePvc(docs: K8sDoc[]): K8sDoc | undefined {
    return docs.find(
      (d) => d.kind === 'PersistentVolumeClaim' && d.metadata?.name === 'ax-test-ax-next-workspace',
    );
  }

  it.each([
    ['defaults', [] as string[]],
    ['gke-values.yaml', ['-f', GKE_VALUES, '-f', CONTENT_ORIGIN_FIXTURE, '--set', 'sandbox.filestore.server=10.9.8.7']],
  ])('fs blobs (%s): the -workspace PVC renders, keeps its name, and stays on uninstall', (_l, args) => {
    const pvc = workspacePvc(helmTemplate(args));
    expect(pvc, 'the host PVC renders under its old name').toBeDefined();
    expect(pvc?.metadata?.annotations?.['helm.sh/resource-policy']).toBe('keep');
  });

  it('s3 blobs (kind-dev-values.yaml): no host PVC and no host volume for it', () => {
    const docs = helmTemplate(['-f', KIND_VALUES]);
    expect(workspacePvc(docs)).toBeUndefined();
    const host = docs.find(
      (d) => d.kind === 'Deployment' && d.metadata?.name === 'ax-test-ax-next-host',
    );
    const volumes = (host?.spec?.template?.spec?.volumes ?? []) as Array<{ name?: string }>;
    expect(volumes.map((v) => v.name)).not.toContain('workspace');
  });
});

/** The `titles.model` default as it is actually written in values.yaml. */
function valuesYamlTitleModel(): string {
  const raw = readFileSync(resolve(chartDir, 'values.yaml'), 'utf8');
  const m = /^titles:\n(?:[ \t]+#.*\n|\n)*[ \t]+model:[ \t]*(\S+)/m.exec(raw);
  if (m === null) throw new Error('could not read titles.model from values.yaml');
  return m[1]!;
}

describeIfHelm('ax-next chart: titles.model wiring', () => {
  it('default: AX_TITLE_MODEL renders the values.yaml default', () => {
    const docs = helmTemplate([]);
    const env = findHostEnv(docs);
    const found = env.find((e) => e.name === 'AX_TITLE_MODEL');
    expect(found, 'AX_TITLE_MODEL env var present').toBeDefined();
    // Read from values.yaml rather than a third copy of the literal: this
    // asserts "helm renders THE DEFAULT", which is what the lockstep note in
    // values.yaml promises. A hardcoded id here turns a deliberate model-policy
    // change into a chart test failure that reads like a rendering bug.
    expect(found?.value).toBe(valuesYamlTitleModel());
  });

  it('overrides: titles.model=<value> stamps that value into the env', () => {
    const docs = helmTemplate([
      '--set', 'titles.model=anthropic/claude-sonnet-4-7',
    ]);
    const env = findHostEnv(docs);
    const found = env.find((e) => e.name === 'AX_TITLE_MODEL');
    expect(found?.value).toBe('anthropic/claude-sonnet-4-7');
  });
});

describeIfHelm('ax-next chart: single-replica chat guard (ARCH-1)', () => {
  // The web chat surface is single-replica-only: @ax/channel-web buffers SSE
  // chunks in an in-process per-reqId ring (chunk-buffer.ts) and the
  // chat:stream-chunk fan-in is replica-local. `replicas: 1` + Recreate are
  // the chart defaults, but without a render-time guard `--set replicas=2`
  // would ship a valid-looking Deployment that silently breaks chat. The
  // guard makes the unsupported config fail loudly at `helm template`.

  it('replicas unset (default): host Deployment renders with replicas: 1', () => {
    const docs = helmTemplate([]);
    const host = docs.find(
      (d) => d.kind === 'Deployment' && d.metadata?.name === 'ax-test-ax-next-host',
    );
    expect(host, 'host Deployment renders').toBeDefined();
    expect(host?.spec?.replicas).toBe(1);
  });

  it('replicas=1 (explicit): renders fine with replicas: 1', () => {
    const docs = helmTemplate(['--set', 'replicas=1']);
    const host = docs.find(
      (d) => d.kind === 'Deployment' && d.metadata?.name === 'ax-test-ax-next-host',
    );
    expect(host?.spec?.replicas).toBe(1);
  });

  it('replicas=2 → render fails with the single-replica chat message', () => {
    const r = helmTemplateExpectFailure(['--set', 'replicas=2']);
    expect(r.status, 'helm template should fail').not.toBe(0);
    expect(r.stderr).toMatch(/replicas must be 1/);
    // Names the actual gap so the operator knows WHY, not just THAT.
    expect(r.stderr).toMatch(/chat/i);
  });

  it('replicas=5 → render also fails (any value > 1)', () => {
    const r = helmTemplateExpectFailure(['--set', 'replicas=5']);
    expect(r.status, 'helm template should fail').not.toBe(0);
    expect(r.stderr).toMatch(/replicas must be 1/);
  });
});

// TASK-149: the credential-proxy TCP-Service posture (production gVisor).
// Mirrors the issue-#39 listener-split contract — the chart shape IS the
// boundary contract, so we assert the rendered Service + NetworkPolicy egress
// + host env in TCP mode and their absence in the default (hostPath) mode.
describeIfHelm('ax-next chart: credential-proxy TCP Service (TASK-149)', () => {
  const PROXY_SVC = 'ax-test-ax-next-proxy';
  const HOST_DEPLOY = 'ax-test-ax-next-host';
  const SANDBOX_NP = 'ax-test-ax-next-sandbox-restrict';

  const tcpArgs = [
    '--set', 'credentialProxy.tcp.enabled=true',
    '--set', 'credentialProxy.tcp.port=8888',
  ];

  it('default (hostPath posture): NO proxy Service renders', () => {
    const docs = helmTemplate([]);
    const svc = docs.find(
      (d) => d.kind === 'Service' && d.metadata?.name === PROXY_SVC,
    );
    expect(svc, 'no proxy Service in hostPath mode').toBeUndefined();
  });

  it('TCP mode: a ClusterIP proxy Service fronts the proxy port, selecting the host pod', () => {
    const docs = helmTemplate(tcpArgs);
    const svc = docs.find(
      (d) => d.kind === 'Service' && d.metadata?.name === PROXY_SVC,
    );
    expect(svc, 'proxy Service renders in TCP mode').toBeDefined();
    expect(svc?.spec?.type).toBe('ClusterIP');
    // Selects the HOST pod (the proxy listens inside the host container) —
    // the same stable selector label the host Service uses.
    expect(svc?.spec?.selector?.['app.kubernetes.io/name']).toBe('ax-test-ax-next-host');
    const ports = svc?.spec?.ports ?? [];
    expect(ports.some((p: { port?: number }) => p.port === 8888)).toBe(true);
  });

  it('TCP mode: the proxy Service name does NOT collide with the host Service under a long fullnameOverride (codex P2b)', () => {
    // Regression: `printf "%s-proxy" fullname | trunc 63` truncates AFTER
    // appending, so a 62-63 char fullname loses the `-proxy` suffix and the
    // proxy Service renders with the SAME name as the host Service — helm then
    // refuses two Services with one name. The helper must reserve the suffix
    // before truncating (like the git-server-experimental helper).
    const longName = 'a'.repeat(62);
    const docs = helmTemplate([
      ...tcpArgs,
      '--set', `fullnameOverride=${longName}`,
    ]);
    const services = docs.filter((d) => d.kind === 'Service');
    const names = services.map((s) => s.metadata?.name);
    // No two Services may share a name (helm refuses a duplicate-name install).
    expect(new Set(names).size, `Service names must be unique: ${names.join(', ')}`).toBe(
      names.length,
    );
    // The proxy Service must render with its own distinct, suffix-preserved name.
    const proxySvc = services.find(
      (s) => s.metadata?.labels?.['ax.io/service'] === 'credential-proxy',
    );
    expect(proxySvc, 'proxy Service renders').toBeDefined();
    expect(proxySvc?.metadata?.name, 'proxy name keeps a -proxy-derived form').toMatch(
      /-proxy$/,
    );
  });

  it('TCP mode: host Deployment stamps the TCP proxy env (K8S_PROXY_ENDPOINT + AX_PROXY_TCP_PORT + AX_PROXY_ADVERTISED_ENDPOINT) and NOT the hostPath env', () => {
    const docs = helmTemplate(tcpArgs);
    const host = docs.find(
      (d) => d.kind === 'Deployment' && d.metadata?.name === HOST_DEPLOY,
    );
    const env: Array<{ name: string; value?: string }> =
      host?.spec?.template?.spec?.containers?.[0]?.env ?? [];
    const byName = Object.fromEntries(env.map((e) => [e.name, e.value]));
    expect(byName.AX_PROXY_TCP_PORT).toBe('8888');
    // Trailing dot on `svc.cluster.local.` is REQUIRED — see the
    // ax-next.hostIpcUrl helper. It makes the name absolute so the runner's
    // resolver skips the ndots:5 search-domain walk that, on gVisor, times out
    // the 5s session.get-config IPC and kills the runner at boot.
    expect(byName.AX_PROXY_ADVERTISED_ENDPOINT).toMatch(
      /^tcp:\/\/ax-test-ax-next-proxy\..*\.svc\.cluster\.local\.:8888$/,
    );
    expect(byName.K8S_PROXY_ENDPOINT).toMatch(
      /^http:\/\/ax-test-ax-next-proxy\..*\.svc\.cluster\.local\.:8888$/,
    );
    // The hostPath-only env must NOT appear in TCP mode.
    expect(env.find((e) => e.name === 'K8S_PROXY_SOCKET_HOST_PATH')).toBeUndefined();
  });

  it('host Deployment stamps AX_K8S_HOST_IPC_URL as an ABSOLUTE FQDN (trailing dot) so the runner skips the ndots search-domain walk', () => {
    // Regression: without the trailing dot, the 4-dot service name is relative
    // under the pod's default ndots:5, so the resolver queries every search
    // domain first. On GKE Sandbox (gVisor) those UDP search-miss lookups to
    // kube-dns take ~6s — longer than the runner's 5s session.get-config IPC
    // timeout — so every runner died at boot with `get-config: timeout` while
    // the name itself resolved fine. The trailing dot collapses it to one fast
    // query. This URL becomes AX_RUNNER_ENDPOINT on every runner pod.
    const docs = helmTemplate(tcpArgs);
    const host = docs.find(
      (d) => d.kind === 'Deployment' && d.metadata?.name === HOST_DEPLOY,
    );
    const env: Array<{ name: string; value?: string }> =
      host?.spec?.template?.spec?.containers?.[0]?.env ?? [];
    const byName = Object.fromEntries(env.map((e) => [e.name, e.value]));
    expect(byName.AX_K8S_HOST_IPC_URL).toMatch(
      /^http:\/\/ax-test-ax-next-host\..*\.svc\.cluster\.local\.:80$/,
    );
  });

  it('TCP mode: NO proxy-socket hostPath volume on the host pod', () => {
    const docs = helmTemplate(tcpArgs);
    const host = docs.find(
      (d) => d.kind === 'Deployment' && d.metadata?.name === HOST_DEPLOY,
    );
    const vols: Array<{ name: string; hostPath?: unknown }> =
      host?.spec?.template?.spec?.volumes ?? [];
    const proxyVol = vols.find((v) => v.name === 'proxy-socket');
    // The proxy-socket volume may still exist as an emptyDir (host listener
    // local), but it must NOT be a hostPath in TCP mode.
    if (proxyVol) {
      expect(proxyVol.hostPath, 'proxy-socket must not be hostPath in TCP mode').toBeUndefined();
    }
  });

  it('TCP mode: the host-network NetworkPolicy admits runner INGRESS on the proxy port (else CNI denies the connect)', () => {
    // Regression (codex P1): the sandbox-restrict egress rule opens the
    // RUNNER side, but the host pod's own ingress policy must also admit the
    // proxy port — otherwise packets to the proxy Service's target port are
    // denied at the CNI layer before reaching the host container, and every
    // TCP-mode proxy connect fails despite a correct AX_PROXY_ENDPOINT.
    const docs = helmTemplate([...tcpArgs, '--set', 'networkPolicies.enabled=true']);
    const np = docs.find(
      (d) =>
        d.kind === 'NetworkPolicy' &&
        d.metadata?.name === 'ax-test-ax-next-host-network',
    );
    expect(np, 'host-network NetworkPolicy renders').toBeDefined();
    const ingress: Array<{
      from?: Array<{ podSelector?: { matchLabels?: Record<string, string> } }>;
      ports?: Array<{ port?: number; protocol?: string }>;
    }> = np?.spec?.ingress ?? [];
    // A rule that admits the proxy port FROM runner pods (ax.io/plane: execution).
    const runnerProxyIngress = ingress.some(
      (rule) =>
        (rule.from ?? []).some(
          (f) => f.podSelector?.matchLabels?.['ax.io/plane'] === 'execution',
        ) && (rule.ports ?? []).some((p) => p.port === 8888 && p.protocol === 'TCP'),
    );
    expect(runnerProxyIngress, 'host admits runner ingress on the proxy port').toBe(true);
  });

  it('default (hostPath posture): the host-network NetworkPolicy has NO proxy ingress rule', () => {
    const docs = helmTemplate(['--set', 'networkPolicies.enabled=true']);
    const np = docs.find(
      (d) =>
        d.kind === 'NetworkPolicy' &&
        d.metadata?.name === 'ax-test-ax-next-host-network',
    );
    const ingress: Array<{ ports?: Array<{ port?: number }> }> = np?.spec?.ingress ?? [];
    const hasProxyPort = ingress.some((rule) =>
      (rule.ports ?? []).some((p) => p.port === 8888),
    );
    expect(hasProxyPort, 'no proxy ingress rule in hostPath mode').toBe(false);
  });

  it('TCP mode: the sandbox-restrict NetworkPolicy adds an egress rule to the proxy Service port', () => {
    const docs = helmTemplate([...tcpArgs, '--set', 'networkPolicies.enabled=true']);
    const np = docs.find(
      (d) => d.kind === 'NetworkPolicy' && d.metadata?.name === SANDBOX_NP,
    );
    expect(np, 'sandbox-restrict NetworkPolicy renders').toBeDefined();
    const egress: Array<{ ports?: Array<{ port?: number; protocol?: string }> }> =
      np?.spec?.egress ?? [];
    const reachesProxyPort = egress.some((rule) =>
      (rule.ports ?? []).some((p) => p.port === 8888 && p.protocol === 'TCP'),
    );
    expect(reachesProxyPort, 'runner egress reaches the proxy TCP port').toBe(true);
  });

  it('default (hostPath posture): the sandbox-restrict NetworkPolicy has NO proxy egress rule', () => {
    const docs = helmTemplate(['--set', 'networkPolicies.enabled=true']);
    const np = docs.find(
      (d) => d.kind === 'NetworkPolicy' && d.metadata?.name === SANDBOX_NP,
    );
    expect(np).toBeDefined();
    const egress: Array<{ ports?: Array<{ port?: number }> }> = np?.spec?.egress ?? [];
    const hasProxyPort = egress.some((rule) =>
      (rule.ports ?? []).some((p) => p.port === 8888),
    );
    expect(hasProxyPort, 'no proxy egress rule in hostPath mode').toBe(false);
  });
});

// TASK-157 — dev-services in the runner sandbox render as native k8s sidecars
// (initContainers with restartPolicy: Always), which require Kubernetes 1.29+
// (SidecarContainers GA). On older kubelets the restartPolicy is ignored and
// the service runs as a BLOCKING init container, hanging the pod. The chart's
// `ax-next.validateDevServicesKubeVersion` preflight fails fast when the
// operator declares dev-services intent (sandbox.devServices.enabled=true) on a
// cluster that can't be confirmed 1.29+.
//
// NOTE on `helm template` + `.Capabilities.KubeVersion`: with no `--kube-version`
// flag, helm uses its BUILT-IN stub version (v1.28.0 in the pinned CI helm),
// which is below 1.29 — so the "enabled, no kube-version" case is expected to
// FAIL. The tests pass `--kube-version` explicitly to exercise both sides of the
// 1.29 boundary deterministically, independent of which helm build runs them.
describeIfHelm('ax-next chart: dev-services k8s 1.29+ guard (TASK-157)', () => {
  it('default values (devServices disabled): renders cleanly, guard is inert', () => {
    // The whole rest of the suite already renders with devServices off; this
    // asserts the guard adds nothing to the default posture even when the
    // built-in stub version is < 1.29.
    const docs = helmTemplate([]);
    const host = docs.find(
      (d) => d.kind === 'Deployment' && d.metadata?.name === 'ax-test-ax-next-host',
    );
    expect(host, 'host Deployment renders with devServices off').toBeDefined();
  });

  it('devServices.enabled=true on a < 1.29 cluster → render fails with the 1.29+ message', () => {
    const r = helmTemplateExpectFailure([
      '--set', 'sandbox.devServices.enabled=true',
      '--kube-version', '1.27.0',
    ]);
    expect(r.status, 'helm template should fail on an old cluster').not.toBe(0);
    expect(r.stderr).toMatch(/requires Kubernetes 1\.29\+/);
    // The failure mode is spelled out so an operator hitting this knows WHY.
    expect(r.stderr).toMatch(/BLOCKING init container/);
    expect(r.stderr).toMatch(/skipKubeVersionCheck/);
  });

  it('devServices.enabled=true on a 1.29+ cluster → renders cleanly', () => {
    const docs = helmTemplate([
      '--set', 'sandbox.devServices.enabled=true',
      '--kube-version', '1.29.4',
    ]);
    const host = docs.find(
      (d) => d.kind === 'Deployment' && d.metadata?.name === 'ax-test-ax-next-host',
    );
    expect(host, 'host Deployment renders on a 1.29+ cluster').toBeDefined();
  });

  it('devServices.enabled=true on a newer cluster (1.30) → renders cleanly', () => {
    const docs = helmTemplate([
      '--set', 'sandbox.devServices.enabled=true',
      '--kube-version', '1.30.2',
    ]);
    const host = docs.find(
      (d) => d.kind === 'Deployment' && d.metadata?.name === 'ax-test-ax-next-host',
    );
    expect(host, 'host Deployment renders on a 1.30 cluster').toBeDefined();
  });

  it('skipKubeVersionCheck=true bypasses the guard even on a < 1.29 cluster', () => {
    const docs = helmTemplate([
      '--set', 'sandbox.devServices.enabled=true',
      '--set', 'sandbox.devServices.skipKubeVersionCheck=true',
      '--kube-version', '1.27.0',
    ]);
    const host = docs.find(
      (d) => d.kind === 'Deployment' && d.metadata?.name === 'ax-test-ax-next-host',
    );
    expect(host, 'escape hatch lets the render through').toBeDefined();
  });
});

describeIfHelm('ax-next chart: ingress backend port (GKE ingress fix)', () => {
  // Regression: the Ingress backend targeted a service port named `http`,
  // but the host Service only exposes `ipc` and `public-http`. A GCE/any
  // Ingress pointing at a non-existent port name wires no backend — the LB
  // returns 404/502 and there's no loud failure. The fix points the backend
  // at `public-http` (the public surface). This guard pins the wiring so it
  // can't silently rebreak.
  const HOST_SVC = 'ax-test-ax-next-host';
  const ingressArgs = [
    '--set', 'ingress.enabled=true',
    '--set', 'ingress.host=ax.example.com',
  ];

  it('ingress.enabled=true: backend targets the host Service port named public-http', () => {
    const docs = helmTemplate(ingressArgs);
    const ing = docs.find((d) => d.kind === 'Ingress');
    expect(ing, 'Ingress renders when enabled').toBeDefined();
    const backend =
      ing?.spec?.rules?.[0]?.http?.paths?.[0]?.backend?.service;
    expect(backend?.name).toBe(HOST_SVC);
    expect(backend?.port?.name).toBe('public-http');
  });

  it('the public-http port name actually exists on the host Service (cross-check)', () => {
    // Belt-and-suspenders: the backend port name is only meaningful if the
    // Service truly publishes it. Assert both halves from one render so a
    // future rename of the Service port can't desync the Ingress.
    const docs = helmTemplate(ingressArgs);
    const svc = docs.find(
      (d) => d.kind === 'Service' && d.metadata?.name === HOST_SVC,
    );
    const portNames = (svc?.spec?.ports ?? []).map(
      (p: { name?: string }) => p.name,
    );
    expect(portNames).toContain('public-http');

    const ing = docs.find((d) => d.kind === 'Ingress');
    const backendPortName =
      ing?.spec?.rules?.[0]?.http?.paths?.[0]?.backend?.service?.port?.name;
    expect(portNames).toContain(backendPortName);
  });

  it('ingress.enabled=false (default): no Ingress renders', () => {
    const docs = helmTemplate([]);
    expect(docs.find((d) => d.kind === 'Ingress')).toBeUndefined();
  });
});

describeIfHelm('ax-next chart: serve /chat bearer token (AX_SERVE_TOKEN)', () => {
  // `serve.existingSecret` wires AX_SERVE_TOKEN from an operator-created Secret so
  // POST /chat requires a bearer token. Default-empty preserves the current
  // (open, with a boot warning) behaviour so nothing breaks for port-forward
  // deploys; a public-ingress deploy is expected to set it.
  it('default: no AX_SERVE_TOKEN env (open /chat preserved, no breakage)', () => {
    const env = findHostEnv(helmTemplate([]));
    expect(env.find((e) => e.name === 'AX_SERVE_TOKEN')).toBeUndefined();
  });

  it('serve.existingSecret set: AX_SERVE_TOKEN sourced from that Secret, key defaults to token', () => {
    const env = findHostEnv(helmTemplate(['--set', 'serve.existingSecret=my-serve-secret']));
    const t = env.find((e) => e.name === 'AX_SERVE_TOKEN');
    const ref = (t?.valueFrom as { secretKeyRef?: { name?: string; key?: string } } | undefined)
      ?.secretKeyRef;
    expect(ref?.name).toBe('my-serve-secret');
    expect(ref?.key).toBe('token');
  });

  it('serve.secretKey overrides the Secret key', () => {
    const env = findHostEnv(
      helmTemplate(['--set', 'serve.existingSecret=my-serve-secret', '--set', 'serve.secretKey=bearer']),
    );
    const t = env.find((e) => e.name === 'AX_SERVE_TOKEN');
    const ref = (t?.valueFrom as { secretKeyRef?: { key?: string } } | undefined)?.secretKeyRef;
    expect(ref?.key).toBe('bearer');
  });
});

describeIfHelm('ax-next chart: LB health-check NetworkPolicy ingress (lbHealthCheckCidrs)', () => {
  // Cloud LBs (GKE GCLB) probe the pod IP directly from provider ranges; with an
  // enforcing CNI those must be admitted on the public surface or the backend
  // shows UNHEALTHY (502s) despite a healthy pod. Empty default = no rule (kind /
  // non-cloud unaffected); the cloud overlay sets the ranges.
  const HOST_NP = 'ax-test-ax-next-host-network';

  it('default (empty): host NetworkPolicy has NO ipBlock health-check rule', () => {
    const docs = helmTemplate(['--set', 'networkPolicies.enabled=true']);
    const np = docs.find((d) => d.kind === 'NetworkPolicy' && d.metadata?.name === HOST_NP);
    const ingress = (np?.spec?.ingress ?? []) as Array<{
      from?: Array<{ ipBlock?: { cidr?: string } }>;
    }>;
    expect(ingress.some((r) => (r.from ?? []).some((f) => f.ipBlock))).toBe(false);
  });

  it('lbHealthCheckCidrs set: an ipBlock rule admits those CIDRs on the public-http port', () => {
    const docs = helmTemplate([
      '--set', 'networkPolicies.enabled=true',
      '--set-json', 'networkPolicies.lbHealthCheckCidrs=["35.191.0.0/16","130.211.0.0/22"]',
    ]);
    const np = docs.find((d) => d.kind === 'NetworkPolicy' && d.metadata?.name === HOST_NP);
    const ingress = (np?.spec?.ingress ?? []) as Array<{
      from?: Array<{ ipBlock?: { cidr?: string } }>;
      ports?: Array<{ port?: number; protocol?: string }>;
    }>;
    const rule = ingress.find((r) => (r.from ?? []).some((f) => f.ipBlock));
    expect(rule, 'health-check ipBlock rule present').toBeDefined();
    const cidrs = (rule?.from ?? []).map((f) => f.ipBlock?.cidr);
    expect(cidrs).toContain('35.191.0.0/16');
    expect(cidrs).toContain('130.211.0.0/22');
    // Admitted on the public surface (9090), not the IPC port.
    expect(rule?.ports?.some((p) => p.port === 9090 && p.protocol === 'TCP')).toBe(true);
  });
});

describeIfHelm('ax-next chart: proxy trust (TASK-1279)', () => {
  // http.trustedProxyHops stamps AX_TRUST_PROXY: how many X-Forwarded-For
  // entries the proxies in front of the public port append. @ax/http-server
  // reads it on every request. Off (nothing renders) everywhere but the GKE
  // overlay, which sets 2 for Google's load balancer; `0` turns that back off.
  const GKE: readonly string[] = [
    '-f', GKE_VALUES, '-f', CONTENT_ORIGIN_FIXTURE, '--set', 'sandbox.filestore.server=10.9.8.7',
  ];
  // `expected` comes before `args` so the test title prints it, not the args.
  const RENDERS: ReadonlyArray<readonly [label: string, expected: EnvVar[], args: readonly string[]]> = [
    ['defaults', [], []],
    ['kind-dev-values.yaml', [], ['-f', KIND_VALUES]],
    ['gke-values.yaml', [{ name: 'AX_TRUST_PROXY', value: '2' }], GKE],
    ['gke-values.yaml turned back off with 0', [], [...GKE, '--set', 'http.trustedProxyHops=0']],
    ['gke-values.yaml turned back off with a quoted "0"', [], [...GKE, '--set-string', 'http.trustedProxyHops=0']],
  ];

  it.each(RENDERS)('%s: AX_TRUST_PROXY renders as %j', (_label, expected, args) => {
    expect(findHostEnv(helmTemplate(args)).filter((e) => e.name === 'AX_TRUST_PROXY')).toEqual(expected);
  });

  it('gke-values.yaml: the public port admits only the host namespace and the load balancer ranges', () => {
    // Trust is on in this overlay, so anyone who reached 9090 around the load
    // balancer could write their own X-Forwarded-For and pick their own sign-in
    // rate-limit key. NetworkPolicies add up, so every policy that selects the
    // host pod counts, and a rule that lists no ports admits every port.
    // (Only the public listener reads AX_TRUST_PROXY. The content origin and
    // the apps bridge run their own servers and never read forwarded headers.)
    const docs = helmTemplate(GKE);
    const host = docs.find((d) => d.kind === 'Deployment' && d.metadata?.name === 'ax-test-ax-next-host');
    // helmTemplate renders into `default`, which the namespace peer below names.
    expect(host?.metadata?.namespace).toBe('default');
    const podLabels = (host?.spec?.template?.metadata?.labels ?? {}) as Record<string, string>;
    const policies = docs.filter(
      (d) =>
        d.kind === 'NetworkPolicy' &&
        d.metadata?.namespace === host?.metadata?.namespace &&
        Object.entries((d.spec?.podSelector?.matchLabels ?? {}) as Record<string, string>).every(
          ([k, v]) => podLabels[k] === v,
        ),
    );
    expect(policies.map((p) => p.metadata?.name)).toContain('ax-test-ax-next-host-network');
    expect(policies.some((p) => ((p.spec?.policyTypes ?? []) as string[]).includes('Ingress'))).toBe(true);

    // Read the public listener's port name from the rendered container, so a
    // renamed port can't slip past the checks below. (A renumbered port fails
    // here instead: no container port 9090.)
    type ContainerPort = { name?: string; containerPort?: number };
    const containers = (host?.spec?.template?.spec?.containers ?? []) as Array<{ ports?: ContainerPort[] }>;
    const publicPort = containers.flatMap((c) => c.ports ?? []).find((p) => p.containerPort === 9090);
    expect(publicPort?.name).toBeTruthy();
    const portNumber = publicPort!.containerPort!;
    const portName = publicPort!.name!;

    type Rule = { from?: unknown[]; ports?: Array<{ port?: number | string; endPort?: number }> };
    const admitsPublicPort = (r: Rule): boolean =>
      (r.ports ?? []).length === 0 ||
      (r.ports ?? []).some(
        (p) =>
          p.port === undefined ||
          p.port === portNumber ||
          p.port === portName ||
          (typeof p.port === 'number' && p.endPort !== undefined && p.port <= portNumber && portNumber <= p.endPort),
      );
    const publicRules = policies.flatMap((p) => (p.spec?.ingress ?? []) as Rule[]).filter(admitsPublicPort);
    expect(publicRules.length).toBeGreaterThan(0);
    expect(publicRules.every((r) => (r.from ?? []).length > 0)).toBe(true); // an empty `from` admits everyone
    const peers = publicRules.flatMap((r) => r.from ?? []);
    expect(peers).toHaveLength(3);
    expect(peers).toEqual(
      expect.arrayContaining([
        { namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'default' } } },
        { ipBlock: { cidr: '35.191.0.0/16' } },
        { ipBlock: { cidr: '130.211.0.0/22' } },
      ]),
    );
  });
});

describeIfHelm('ax-next chart: GKE BackendConfig + SSE timeout (TASK-168)', () => {
  // The GCE Application LB defaults backend timeoutSec=30, which cuts long-lived
  // SSE chat streams mid-answer ("Connection lost"). The fix is a BackendConfig
  // (cloud.google.com/v1) with a generous timeoutSec + the host Service's
  // cloud.google.com/backend-config annotation binding the LB backend to it.
  // Templating both into the chart (gated behind ingress.backendConfig.enabled)
  // keeps them surviving `helm upgrade` — a hand-applied annotation drops on the
  // next re-render and the timeout silently reverts to 30s. The CRD is GKE-only
  // (kind has no cloud.google.com/v1 type), so it must stay off by default.
  const HOST_SVC = 'ax-test-ax-next-host';
  const BC_NAME = 'ax-test-ax-next-host-bc';
  const bcArgs = ['--set', 'ingress.backendConfig.enabled=true'];

  it('default (off): no BackendConfig renders', () => {
    const docs = helmTemplate([]);
    const bc = docs.find((d) => d.kind === 'BackendConfig');
    expect(bc, 'no BackendConfig in the default (non-GKE) posture').toBeUndefined();
  });

  it('default (off): host Service has NO backend-config annotation', () => {
    const docs = helmTemplate([]);
    const svc = docs.find(
      (d) => d.kind === 'Service' && d.metadata?.name === HOST_SVC,
    );
    expect(svc, 'host Service renders').toBeDefined();
    expect(svc?.metadata?.annotations?.['cloud.google.com/backend-config']).toBeUndefined();
  });

  it('enabled: a BackendConfig renders with apiVersion cloud.google.com/v1 and the default timeoutSec=7500', () => {
    const docs = helmTemplate(bcArgs);
    const bc = docs.find((d) => d.kind === 'BackendConfig');
    expect(bc, 'BackendConfig renders when enabled').toBeDefined();
    expect(bc?.apiVersion).toBe('cloud.google.com/v1');
    expect(bc?.metadata?.name).toBe(BC_NAME);
    expect(bc?.spec?.timeoutSec).toBe(7500);
  });

  it('enabled: ingress.backendConfig.timeoutSec overrides the default', () => {
    const docs = helmTemplate([...bcArgs, '--set', 'ingress.backendConfig.timeoutSec=9000']);
    const bc = docs.find((d) => d.kind === 'BackendConfig');
    expect(bc?.spec?.timeoutSec).toBe(9000);
  });

  it('enabled: host Service carries the backend-config annotation pointing at the BackendConfig name', () => {
    const docs = helmTemplate(bcArgs);
    const svc = docs.find(
      (d) => d.kind === 'Service' && d.metadata?.name === HOST_SVC,
    );
    const annotation = svc?.metadata?.annotations?.['cloud.google.com/backend-config'];
    expect(annotation, 'backend-config annotation present').toBeDefined();
    // The value is the JSON GKE expects: {"default":"<bc-name>"}.
    const parsed = JSON.parse(annotation as string);
    expect(parsed).toEqual({ default: BC_NAME });

    // Cross-check: the annotation must reference the SAME name the BackendConfig
    // renders with, or the LB binds to a backend object that doesn't exist.
    const bc = docs.find((d) => d.kind === 'BackendConfig');
    expect(parsed.default).toBe(bc?.metadata?.name);
  });
});

describeIfHelm('ax-next chart: host RBAC Role (TASK-160)', () => {
  it('grants pods verbs + a narrow pods/log:get for sidecar-failure diagnosis', () => {
    const docs = helmTemplate([]);
    const role = docs.find(
      (d) =>
        d.kind === 'Role' &&
        d.metadata?.name === 'ax-test-ax-next-runner-manager',
    );
    expect(role, 'host runner-manager Role renders').toBeDefined();
    const rules = (role!.rules ?? []) as Array<{
      resources?: string[];
      verbs?: string[];
    }>;
    const podsRule = rules.find((r) => (r.resources ?? []).includes('pods'));
    expect(podsRule?.verbs?.sort()).toEqual(
      ['create', 'delete', 'get', 'list', 'watch'].sort(),
    );
    // pods/log is granted ONLY `get` (TASK-160) — no list/watch/follow.
    const logRule = rules.find((r) => (r.resources ?? []).includes('pods/log'));
    expect(logRule, 'pods/log rule present').toBeDefined();
    expect(logRule!.verbs).toEqual(['get']);
    // Defense-in-depth: still no exec/attach/portforward anywhere in the Role.
    const allResources = rules.flatMap((r) => r.resources ?? []);
    expect(allResources).not.toContain('pods/exec');
    expect(allResources).not.toContain('pods/attach');
    expect(allResources).not.toContain('pods/portforward');
  });
});

// TASK-169: `auth.secret` value lets an operator SUPPLY AX_AUTH_SECRET at install
// instead of accepting a chart-generated random one. The pain: standing up a fresh
// cluster against an existing DB (the GKE Autopilot→Standard migration, PR #330)
// mints a NEW auth-secret, so every Google-linked account can no longer decrypt its
// stored OAuth tokens → broken logins. The value collapses the old backup+kubectl
// patch workaround to one `--set`. It mirrors credentials-key/http-cookie-key:
// existing in-cluster value wins → else `--set auth.secret | b64enc` → else
// randBytes (today's default, preserved so fresh installs still work without it).
describeIfHelm('ax-next chart: auth.secret value (TASK-169)', () => {
  const SECRET_NAME = 'ax-test-ax-next-secrets';

  /** Pull the rendered host Secret's data map. */
  function secretData(extraArgs: readonly string[]): Record<string, string> {
    const docs = helmTemplate(extraArgs);
    const secret = docs.find(
      (d) => d.kind === 'Secret' && d.metadata?.name === SECRET_NAME,
    );
    expect(secret, 'host Secret renders').toBeDefined();
    return (secret!.data ?? {}) as Record<string, string>;
  }

  it('default (no --set auth.secret): auth-secret is auto-generated and non-empty', () => {
    const data = secretData([]);
    expect(data['auth-secret'], 'auth-secret key present').toBeDefined();
    // 32 bytes base64 = 44 chars (ending in `=`). Just assert non-trivial length;
    // we don't pin the exact value (it's random).
    expect((data['auth-secret'] ?? '').length).toBeGreaterThan(20);
  });

  it('--set auth.secret=<raw>: data.auth-secret is base64(<raw>)', () => {
    const raw = 'my-operator-supplied-auth-secret-value';
    const data = secretData(['--set', `auth.secret=${raw}`]);
    expect(data['auth-secret']).toBe(Buffer.from(raw, 'utf8').toString('base64'));
  });

  it('--set auth.secret is deterministic across renders (the value path, not random)', () => {
    const raw = 'stable-secret-across-renders';
    const a = secretData(['--set', `auth.secret=${raw}`]);
    const b = secretData(['--set', `auth.secret=${raw}`]);
    expect(a['auth-secret']).toBe(b['auth-secret']);
    expect(a['auth-secret']).toBe(Buffer.from(raw, 'utf8').toString('base64'));
  });

  it('auto-gen path stays RANDOM: two default renders differ (we did not break generation)', () => {
    const a = secretData([]);
    const b = secretData([]);
    expect(a['auth-secret']).not.toBe(b['auth-secret']);
  });

  it('credentials-key / http-cookie-key are unaffected (still b64enc of the --set value)', () => {
    // Guards that adding the auth.secret branch didn't disturb the sibling keys.
    const raw = 'whatever';
    const data = secretData(['--set', `auth.secret=${raw}`]);
    // REQUIRED passes credentials.key=test, http.cookieKey=000...0
    expect(data['credentials-key']).toBe(Buffer.from('test', 'utf8').toString('base64'));
    expect(data['http-cookie-key']).toBe(
      Buffer.from('0'.repeat(64), 'utf8').toString('base64'),
    );
  });
});

// The agent workspace — the web interface. TASK-325 gave the chart a value
// for it, TASK-359 made it the default, and TASK-360 retired it: the workspace
// is always on, so the chart has nothing to stamp. An old values file may still
// set `channelWeb.agentWorkspace`; that must never fail the install, never
// render either env name, and should earn a friendly NOTES warning.
describeIfHelm('ax-next chart: retired channelWeb.agentWorkspace', () => {
  function hostEnvEntries(docs: K8sDoc[]): Array<{ name: string; value?: string }> {
    const dep = docs.find(
      (d) => d.kind === 'Deployment' && /-host$/.test(String(d.metadata?.name ?? '')),
    );
    const containers =
      ((dep?.spec as { template?: { spec?: { containers?: Array<{ env?: Array<{ name: string; value?: string }> }> } } })
        ?.template?.spec?.containers) ?? [];
    return containers[0]?.env ?? [];
  }

  /** Every env entry that spells the retired switch, under either name. */
  function switchEntries(docs: K8sDoc[]): Array<{ name: string; value?: string }> {
    return hostEnvEntries(docs).filter(
      (e) => e.name === 'AX_AGENT_WORKSPACE' || e.name === 'AX_AGENT_WORKSPACE_PREVIEW',
    );
  }

  /*
    `helm template` never renders NOTES.txt (and `helm install --dry-run`
    wants a cluster), so render it through a probe: a throwaway copy of the
    chart where NOTES.txt becomes a named template and one tiny manifest
    includes it as a JSON string. Same values, same helpers, same schema.
  */
  let notesChart = '';
  beforeAll(() => {
    if (!HELM) return;
    notesChart = mkdtempSync(join(tmpdir(), 'ax-next-chart-notes-'));
    for (const entry of ['Chart.yaml', 'Chart.lock', 'values.yaml', 'values.schema.json', 'templates', 'charts']) {
      cpSync(resolve(chartDir, entry), join(notesChart, entry), { recursive: true });
    }
    const notes = readFileSync(join(notesChart, 'templates', 'NOTES.txt'), 'utf8');
    rmSync(join(notesChart, 'templates', 'NOTES.txt'));
    writeFileSync(
      join(notesChart, 'templates', '_notes_probe.tpl'),
      `{{- define "ax-next-notes-probe" -}}\n${notes}\n{{- end -}}\n`,
    );
    writeFileSync(
      join(notesChart, 'templates', 'notes-probe.yaml'),
      'notes: {{ include "ax-next-notes-probe" . | toJson }}\n',
    );
  });
  afterAll(() => {
    if (notesChart) rmSync(notesChart, { recursive: true, force: true });
  });

  /** The rendered NOTES.txt text for these values. */
  function renderNotes(args: readonly string[]): string {
    if (!HELM) throw new Error('helm not available');
    const out = execFileSync(
      HELM,
      [
        'template', 'ax-test', notesChart, '--namespace', 'default',
        ...REQUIRED, ...args, '--show-only', 'templates/notes-probe.yaml',
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const doc = load(out) as { notes?: unknown } | null;
    expect(typeof doc?.notes, 'the NOTES probe rendered nothing').toBe('string');
    return doc?.notes as string;
  }

  it.each([
    ['the defaults', [] as string[]],
    ['channelWeb.agentWorkspace=false', ['--set', 'channelWeb.agentWorkspace=false']],
    ['channelWeb.agentWorkspace=true', ['--set', 'channelWeb.agentWorkspace=true']],
    ['channelWeb.enabled=false', ['--set', 'channelWeb.enabled=false']],
    ['kind-dev-values.yaml', ['-f', resolve(chartDir, 'kind-dev-values.yaml')]],
  ])('never stamps AX_AGENT_WORKSPACE or AX_AGENT_WORKSPACE_PREVIEW (%s)', (_label, args) => {
    expect(switchEntries(helmTemplate(args))).toEqual([]);
  });

  it('warns in NOTES — without failing — when a values file still sets it', () => {
    const out = renderNotes(['--set', 'channelWeb.agentWorkspace=false']);
    expect(out).toContain('your values still set channelWeb.agentWorkspace');
    expect(out).toContain('always on now');
  });

  it('says nothing about it when the value is not set', () => {
    const out = renderNotes([]);
    // Non-vacuity: the probe really rendered NOTES.txt.
    expect(out).toContain('ax-next has been deployed.');
    expect(out).not.toContain('channelWeb.agentWorkspace');
  });

  it('`helm show values` no longer offers the setting', () => {
    if (!HELM) throw new Error('helm not available');
    const out = execFileSync(HELM, ['show', 'values', chartDir], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    expect(out).not.toMatch(/agentWorkspace/);
    expect(out).not.toContain('AX_AGENT_WORKSPACE');
  });
});

// filestore-user-files (design §4/§9) — Filestore config env stamping + the
// scoped NetworkPolicy egress widening.
describeIfHelm('ax-next chart: sandbox.filestore wiring', () => {
  const FILESTORE = [
    '--set', 'sandbox.filestore.server=10.9.8.7',
    '--set', 'sandbox.filestore.exportPath=/vol1',
    '--set', 'sandbox.filestore.mountPath=/files',
  ];

  function hostEnv(docs: K8sDoc[]): Record<string, unknown> {
    const dep = docs.find(
      (d) => d.kind === 'Deployment' && /-host$/.test(String(d.metadata?.name ?? '')),
    );
    const containers =
      ((dep?.spec as { template?: { spec?: { containers?: Array<{ env?: Array<{ name: string; value?: string }> }> } } })
        ?.template?.spec?.containers) ?? [];
    const env = containers[0]?.env ?? [];
    return Object.fromEntries(env.map((e) => [e.name, e.value]));
  }

  function sandboxRestrict(docs: K8sDoc[]) {
    return docs.find(
      (d) =>
        d.kind === 'NetworkPolicy' &&
        String(d.metadata?.name ?? '').endsWith('-sandbox-restrict'),
    );
  }

  it('stamps AX_FILESTORE_* on the host deployment when a Filestore server is set', () => {
    const env = hostEnv(helmTemplate(FILESTORE));
    expect(env.AX_FILESTORE_SERVER).toBe('10.9.8.7');
    expect(env.AX_FILESTORE_EXPORT_PATH).toBe('/vol1');
    expect(env.AX_FILESTORE_MOUNT_PATH).toBe('/files');
  });

  // TASK-992: the durable home is required. There is no "no Filestore" render
  // any more: an empty server or export path fails the template, and the
  // message names the fix rather than leaving the operator to guess.
  it('fails the render when sandbox.filestore.server is empty, and says what to do', () => {
    const { status, stderr } = helmTemplateExpectFailure([
      '--set',
      'sandbox.filestore.server=',
    ]);
    expect(status).not.toBe(0);
    expect(stderr).toContain('sandbox.filestore.server is empty');
    expect(stderr).toContain('deploy/GKE.md');
  });

  it('fails the render when sandbox.filestore.exportPath is empty', () => {
    const { status, stderr } = helmTemplateExpectFailure([
      '--set',
      'sandbox.filestore.exportPath=',
    ]);
    expect(status).not.toBe(0);
    expect(stderr).toContain('sandbox.filestore.exportPath is empty');
  });

  // TASK-1003: a runner's `/files` is an inline `nfs:` pod volume, which the
  // kubelet mounts from the NODE's network namespace. The runner pod itself
  // never needs to talk NFS, and a runner that could would be able to mount the
  // WHOLE export and skip its per-agent `subPath`. So runner pods get no NFS
  // egress at all; only the one-shot user-files pods keep theirs (below).
  function userfilesNfs(docs: K8sDoc[]) {
    return docs.find(
      (d) =>
        d.kind === 'NetworkPolicy' &&
        String(d.metadata?.name ?? '').endsWith('-userfiles-nfs'),
    );
  }

  type EgressRule = {
    to?: Array<{ ipBlock?: { cidr?: string } }>;
    ports?: Array<{ port?: number; protocol?: string }>;
  };

  type FullEgressRule = {
    to?: Array<{ ipBlock?: { cidr?: string; except?: string[] }; podSelector?: unknown; namespaceSelector?: unknown }>;
    ports?: Array<{ port?: number | string; endPort?: number; protocol?: string }>;
  };

  function ipv4ToInt(ip: string): number {
    return ip.split('.').reduce((acc, octet) => acc * 256 + Number(octet), 0);
  }

  function cidrContains(cidr: string, ip: string): boolean {
    if (cidr.includes(':')) return false; // IPv6 block cannot hold an IPv4 address
    const [base, bitsText] = cidr.split('/');
    const bits = Number(bitsText ?? '32');
    const size = 2 ** (32 - bits);
    const start = Math.floor(ipv4ToInt(base ?? '') / size) * size;
    const addr = ipv4ToInt(ip);
    return addr >= start && addr < start + size;
  }

  function ruleCouldReachNfs(rule: FullEgressRule, ip: string): boolean {
    const ports = rule.ports ?? [];
    const coversNfsPort =
      ports.length === 0 ||
      ports.some((p) => {
        // A named or missing port is treated as reaching: we cannot rule it out.
        if (typeof p.port !== 'number') return true;
        const end = p.endPort ?? p.port;
        return [2049, 111].some((n) => n >= (p.port as number) && n <= end);
      });
    if (!coversNfsPort) return false;
    const to = rule.to ?? [];
    if (to.length === 0) return true;
    return to.some((peer) => {
      const block = peer.ipBlock;
      if (block?.cidr === undefined) return false; // pod/namespace selectors match pods, not the Filestore
      return cidrContains(block.cidr, ip) && !(block.except ?? []).some((e) => cidrContains(e, ip));
    });
  }

  // Both pool modes: the non-shared path used to carry the rule inline in
  // sandbox-restrict, the shared-pool path in a separate `-cold-nfs` policy
  // that selected every non-standby execution pod (cold runners included).
  const SHARED_POOL = [
    '--set', 'sandbox.backend=agent-sandbox',
    '--set', 'credentialProxy.tcp.enabled=true',
    '--set', 'sandbox.sharedPool.enabled=true',
    '--set', 'sandbox.sharedPool.clientTlsSecret=controller-tls',
    '--set', 'sandbox.sharedPool.serverTlsSecret=storage-tls',
    '--kube-version', '1.36.4-gke.1247000',
  ];

  for (const [mode, extra] of [
    ['direct sessions', [] as string[]],
    ['shared pool', SHARED_POOL],
  ] as const) {
    it(`gives runner pods NO egress to the Filestore (${mode})`, () => {
      const docs = helmTemplate([...FILESTORE, ...extra]);
      const np = sandboxRestrict(docs);
      expect(np, 'sandbox-restrict NetworkPolicy renders').toBeDefined();
      const egress = (np?.spec?.egress as EgressRule[]) ?? [];
      expect(
        egress.some((r) => (r.to ?? []).some((t) => t.ipBlock?.cidr === '10.9.8.7/32')),
        'sandbox-restrict has no rule to the Filestore /32',
      ).toBe(false);
      const ports = egress.flatMap((r) => r.ports ?? []).map((p) => p.port);
      expect(ports).not.toContain(2049);
      expect(ports).not.toContain(111);

      // No OTHER policy in the runner namespace may hand a runner pod NFS reach
      // either. NetworkPolicies are additive, so this is an allowlist: every
      // egress rule that COULD reach the Filestore on an NFS port must sit in a
      // policy whose selector requires the one-shot component label. "Could
      // reach" counts a rule with no ports (all ports), an endPort range, an
      // empty `to` (anywhere), and any ipBlock that contains the IP.
      const runnerNs = np?.metadata?.namespace;
      expect(runnerNs).toBe('ax-next-runners');
      const reaching: string[] = [];
      for (const policy of docs) {
        if (policy.kind !== 'NetworkPolicy' || policy.metadata?.namespace !== runnerNs) continue;
        const rules = (policy.spec?.egress as FullEgressRule[] | undefined) ?? [];
        const reaches = rules.some((r) => ruleCouldReachNfs(r, '10.9.8.7'));
        if (!reaches) continue;
        reaching.push(String(policy.metadata?.name));
        const labels =
          (policy.spec?.podSelector as { matchLabels?: Record<string, string> } | undefined)
            ?.matchLabels ?? {};
        expect(
          labels['app.kubernetes.io/component'],
          `${String(policy.metadata?.name)} opens NFS to the Filestore and must select only the one-shot user-files pods`,
        ).toBe('ax-next-userfiles');
      }
      // And the detector must actually find the one policy that legitimately
      // reaches NFS, or a broken `ruleCouldReachNfs` would pass everything.
      expect(reaching).toEqual(['ax-test-ax-next-userfiles-nfs']);
    });

    it(`keeps the one-shot user-files pods' egress to ONLY the Filestore IP on :2049 + :111 (${mode})`, () => {
      const np = userfilesNfs(helmTemplate([...FILESTORE, ...extra]));
      expect(np, 'userfiles-nfs NetworkPolicy renders').toBeDefined();
      expect(np?.metadata?.namespace).toBe('ax-next-runners');
      expect(np?.spec?.policyTypes).toEqual(['Egress']);
      expect(np?.spec?.podSelector).toEqual({
        matchLabels: {
          'ax.io/plane': 'execution',
          'app.kubernetes.io/component': 'ax-next-userfiles',
        },
        matchExpressions: [{ key: 'ax.io/shared-standby', operator: 'DoesNotExist' }],
      });
      const egress = (np?.spec?.egress as EgressRule[]) ?? [];
      expect(egress).toHaveLength(1);
      expect(egress[0]?.to).toEqual([{ ipBlock: { cidr: '10.9.8.7/32' } }]);
      expect((egress[0]?.ports ?? []).map((p) => `${p.protocol}:${p.port}`).sort()).toEqual([
        'TCP:111',
        'TCP:2049',
        'UDP:111',
        'UDP:2049',
      ]);
    });
  }

  // The allowlist above only ever meets the chart's own rules (an exact /32 on
  // the NFS ports, and rules on other ports), so pin the detector's other
  // shapes here directly. Without this, narrowing `ruleCouldReachNfs` would
  // leave every chart test green.
  it.each([
    ['all ports, anywhere', {}, true],
    ['NFS port, anywhere', { ports: [{ port: 2049 }] }, true],
    ['rpcbind, anywhere', { ports: [{ port: 111, protocol: 'UDP' }] }, true],
    ['all ports, a wider CIDR', { to: [{ ipBlock: { cidr: '10.0.0.0/8' } }] }, true],
    ['an endPort range over 2049', { ports: [{ port: 2000, endPort: 3000 }] }, true],
    ['a named port', { ports: [{ port: 'nfs' }] }, true],
    ['the exact /32 on 2049', { to: [{ ipBlock: { cidr: '10.9.8.7/32' } }], ports: [{ port: 2049 }] }, true],
    [
      'the internet minus the Filestore range',
      { to: [{ ipBlock: { cidr: '0.0.0.0/0', except: ['10.0.0.0/8'] } }] },
      false,
    ],
    ['a different /32', { to: [{ ipBlock: { cidr: '10.0.0.5/32' } }], ports: [{ port: 2049 }] }, false],
    ['pods only, on 2049', { to: [{ namespaceSelector: {} }], ports: [{ port: 2049 }] }, false],
    ['HTTPS only', { ports: [{ port: 443 }] }, false],
    ['an endPort range below 2049', { ports: [{ port: 1000, endPort: 2048 }] }, false],
    ['every UDP port (protocol only)', { ports: [{ protocol: 'UDP' }] }, true],
    [
      'the internet minus an unrelated range',
      { to: [{ ipBlock: { cidr: '0.0.0.0/0', except: ['192.168.0.0/16'] } }] },
      true,
    ],
    [
      'a selector peer next to a wider CIDR',
      { to: [{ namespaceSelector: {} }, { ipBlock: { cidr: '10.0.0.0/8' } }], ports: [{ port: 2049 }] },
      true,
    ],
  ] as Array<[string, FullEgressRule, boolean]>)(
    'NFS-reach detector: %s',
    (_name, rule, expected) => {
      expect(ruleCouldReachNfs(rule, '10.9.8.7')).toBe(expected);
    },
  );

  it('does not render the retired -cold-nfs policy (it only ever rendered with a shared pool)', () => {
    const docs = helmTemplate([...FILESTORE, ...SHARED_POOL]);
    expect(
      docs.some(
        (d) => d.kind === 'NetworkPolicy' && String(d.metadata?.name ?? '').endsWith('-cold-nfs'),
      ),
    ).toBe(false);
  });

  // The selector above keys off pod labels that @ax/sandbox-k8s writes. If
  // either literal drifts, the policy silently stops matching the one-shot pods
  // (their reads and cleanups break) or starts matching runners (the reach this
  // card removed comes back). Read the source so a relabel reddens here.
  it('selects on the component labels @ax/sandbox-k8s actually stamps', () => {
    const repoRoot = resolve(chartDir, '../../..');
    const oneshot = readFileSync(
      resolve(repoRoot, 'packages/sandbox-k8s/src/user-files-ops.ts'),
      'utf8',
    );
    const runner = readFileSync(resolve(repoRoot, 'packages/sandbox-k8s/src/pod-spec.ts'), 'utf8');
    expect(oneshot).toContain("'app.kubernetes.io/component': 'ax-next-userfiles'");
    expect(runner).toContain("'app.kubernetes.io/component': 'ax-next-runner'");
    // The one-shot label must be stamped by user-files-ops.ts and nowhere else
    // in the provider's source, or some other pod (a runner, a prep pod) would
    // inherit the NFS egress the policy grants.
    const srcDir = resolve(repoRoot, 'packages/sandbox-k8s/src');
    const stampers = readdirSync(srcDir, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts') && !f.includes('__tests__'))
      .filter((f) => readFileSync(resolve(srcDir, f), 'utf8').includes("'ax-next-userfiles'"));
    expect(stampers).toEqual(['user-files-ops.ts']);
  });

  // ---- the host-mounted read (sandbox.filestore.hostReadPath) ------------
  // Three things have to line up or the feature is broken in a way that does
  // not look like this feature: the env the preset reads, the read-only
  // volume + mount, and the host's NFS egress. Each gets its own assertion,
  // and each is asserted ABSENT by default — an unused grant is still a grant.

  const HOST_READ = [...FILESTORE, '--set', 'sandbox.filestore.hostReadPath=/user-files'];

  function hostDeployment(docs: K8sDoc[]) {
    return docs.find(
      (d) => d.kind === 'Deployment' && /-host$/.test(String(d.metadata?.name ?? '')),
    );
  }

  function hostPodSpec(docs: K8sDoc[]) {
    return (
      hostDeployment(docs)?.spec as {
        template?: {
          spec?: {
            containers?: Array<{
              volumeMounts?: Array<{ name: string; mountPath?: string; readOnly?: boolean }>;
            }>;
            volumes?: Array<{
              name: string;
              nfs?: { server?: string; path?: string; readOnly?: boolean };
            }>;
          };
        };
      }
    )?.template?.spec;
  }

  function hostNetwork(docs: K8sDoc[]) {
    return docs.find(
      (d) =>
        d.kind === 'NetworkPolicy' &&
        String(d.metadata?.name ?? '').endsWith('-host-network'),
    );
  }

  it('stamps AX_FILESTORE_HOST_READ_PATH when hostReadPath is set', () => {
    expect(hostEnv(helmTemplate(HOST_READ)).AX_FILESTORE_HOST_READ_PATH).toBe(
      '/user-files',
    );
  });

  it('omits AX_FILESTORE_HOST_READ_PATH by default, even with a Filestore server', () => {
    // The default posture: the export is mounted into RUNNER pods but not into
    // the host, so the host has no path to any agent's files at all and the
    // provider keeps its pod-per-call read.
    expect(hostEnv(helmTemplate(FILESTORE)).AX_FILESTORE_HOST_READ_PATH).toBeUndefined();
  });

  it('mounts the export into the host pod READ-ONLY at hostReadPath', () => {
    const spec = hostPodSpec(helmTemplate(HOST_READ));
    const mount = (spec?.containers?.[0]?.volumeMounts ?? []).find(
      (m) => m.name === 'user-files-read',
    );
    expect(mount, 'the host container mounts user-files-read').toBeDefined();
    expect(mount?.mountPath).toBe('/user-files');
    // The property the whole design rests on. If this ever renders false or
    // undefined, the UI's read path can write to every agent's files.
    expect(mount?.readOnly).toBe(true);

    const vol = (spec?.volumes ?? []).find((v) => v.name === 'user-files-read');
    expect(vol?.nfs?.server).toBe('10.9.8.7');
    expect(vol?.nfs?.path).toBe('/vol1');
    expect(vol?.nfs?.readOnly).toBe(true);
  });

  it('does NOT mount anything into the host pod by default', () => {
    const spec = hostPodSpec(helmTemplate(FILESTORE));
    expect(
      (spec?.containers?.[0]?.volumeMounts ?? []).some((m) => m.name === 'user-files-read'),
    ).toBe(false);
    expect((spec?.volumes ?? []).some((v) => v.name === 'user-files-read')).toBe(false);
  });

  it('opens HOST egress to ONLY the Filestore IP on :2049 + :111 when host-read is on', () => {
    const np = hostNetwork(helmTemplate(HOST_READ));
    expect(np, 'host-network NetworkPolicy renders').toBeDefined();
    const egress = (np?.spec?.egress as Array<{
      to?: Array<{ ipBlock?: { cidr?: string } }>;
      ports?: Array<{ port?: number; protocol?: string }>;
    }>) ?? [];
    const fsRule = egress.find((r) =>
      (r.to ?? []).some((t) => t.ipBlock?.cidr === '10.9.8.7/32'),
    );
    expect(fsRule, 'a host egress rule scoped to the Filestore /32 exists').toBeDefined();
    expect((fsRule?.ports ?? []).map((p) => `${p.protocol}:${p.port}`).sort()).toEqual([
      'TCP:111',
      'TCP:2049',
      'UDP:111',
      'UDP:2049',
    ]);
  });

  it('does NOT open host NFS egress when host-read is off', () => {
    const np = hostNetwork(helmTemplate(FILESTORE));
    const egress = (np?.spec?.egress as Array<{
      to?: Array<{ ipBlock?: { cidr?: string } }>;
    }>) ?? [];
    expect(
      egress.some((r) => (r.to ?? []).some((t) => t.ipBlock?.cidr === '10.9.8.7/32')),
    ).toBe(false);
  });
});

// ── TASK-326: config.models.default is a real override, not decoration ──
//
// The key rendered into the (unread) ax.config.yaml ConfigMap and nothing
// else, so an operator could pin a model, see it in `helm get values`, and
// believe it. It is now stamped onto the host Deployment as
// AX_AGENT_MODELS_ALLOWED, which is what @ax/agents' resolveAllowedModels
// actually reads (packages/agents/src/store.ts).
//
// It is an OVERRIDE, not a mirror: empty (the default) stamps nothing, so
// the deployment keeps @ax/agents' built-in DEFAULT_ALLOWED_MODELS as the
// single source of truth for the default set. Shipping a non-empty default
// here would silently narrow the live allow-list to whatever this file
// happened to list — which is the bug in the other direction.
describeIfHelm('ax-next chart: config.models.default → AX_AGENT_MODELS_ALLOWED (TASK-326)', () => {
  const envValue = (extraArgs: readonly string[]): string | undefined =>
    findHostEnv(helmTemplate(extraArgs)).find(
      (e) => e.name === 'AX_AGENT_MODELS_ALLOWED',
    )?.value;

  it('a single configured model is stamped onto the host Deployment', () => {
    expect(envValue(['--set', 'config.models.default={anthropic/claude-opus-4-7}']))
      .toBe('anthropic/claude-opus-4-7');
  });

  it('several configured models are comma-joined with no padding', () => {
    expect(
      envValue([
        '--set',
        'config.models.default={anthropic/claude-opus-4-7,anthropic/claude-haiku-4-5-20251001}',
      ]),
    ).toBe('anthropic/claude-opus-4-7,anthropic/claude-haiku-4-5-20251001');
  });

  it('a routing-style ref keeps every slash after the first', () => {
    // parseModelRef splits on the FIRST slash, so provider=openrouter and
    // modelId=x-ai/grok-4.6. A join that mangled the rest would produce an
    // allow-list entry no agent can match.
    expect(envValue(['--set', 'config.models.default={openrouter/x-ai/grok-4.6}']))
      .toBe('openrouter/x-ai/grok-4.6');
  });

  it('default values stamp NOTHING, so @ax/agents keeps its built-in allow-list', () => {
    expect(envValue([])).toBeUndefined();
  });

  it('an explicitly empty list stamps nothing either', () => {
    // --set-json, not --set: `--set x=[]` hands helm the two-character STRING
    // "[]", which is a different (and separately guarded) case.
    expect(envValue(['--set-json', 'config.models.default=[]'])).toBeUndefined();
  });

  it('a non-list value is named at render time, not left to Go internals', () => {
    // The `--set x=[]` an operator reaches for first. Without the type check
    // the render dies with "range can't iterate over []", which says nothing
    // about which key is wrong.
    const r = helmTemplateExpectFailure(['--set', 'config.models.default=[]']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('config.models.default must be a LIST');
  });

  it('renders cleanly when the whole config.models block is absent', () => {
    // An operator who replaces `config:` wholesale leaves .Values.config.models
    // nil; a naive `.Values.config.models.default` lookup dies on the nil
    // intermediate and takes the entire render with it.
    expect(envValue(['--set', 'config.models=null'])).toBeUndefined();
  });

  it('a bare model id fails the render instead of crash-looping the host', () => {
    // resolveAllowedModels throws PluginError at plugin init on a ref with no
    // provider, so a bare id here means the host pod crash-loops after a
    // successful-looking `helm upgrade`. Catch it at render time and name the
    // offending value.
    const r = helmTemplateExpectFailure([
      '--set', 'config.models.default={claude-sonnet-4-6}',
    ]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('claude-sonnet-4-6');
    expect(r.stderr).toContain('provider/model-id');
  });
});



// ── TASK-347: knobs the chart could not reach ──
//
// Found by the new third gate in env-shape.test.ts: the preset read these and
// no template stamped them, so no operator could set them.
//
// AX_MEMORY_ORCHESTRATOR_MODEL and XAI_API_KEY are NOT here any more —
// TASK-608 deleted @ax/memory-strata* and the memory_search orchestrator that
// AX_MEMORY_ORCHESTRATOR_MODEL configured along with it. There is no
// orchestrator model knob or orchestrator credential for the chart to carry.
describeIfHelm('ax-next chart: previously unstampable env (TASK-347)', () => {
  const hostEnv = (extraArgs: readonly string[]) =>
    findHostEnv(helmTemplate(extraArgs));

  it('stamps none of them by default', () => {
    const names = hostEnv([]).map((e) => e.name);
    expect(names).not.toContain('AX_AUTH_SESSION_LIFETIME_SECONDS');
    expect(names).not.toContain('AX_CHAT_TIMEOUT_MS');
    expect(names).not.toContain('AX_MEMORY_ORCHESTRATOR_MODEL');
  });

  it('auth.sessionLifetimeSeconds is stamped as the loader expects it', () => {
    const found = hostEnv([
      '--set', 'auth.sessionLifetimeSeconds=3600',
    ]).find((e) => e.name === 'AX_AUTH_SESSION_LIFETIME_SECONDS');
    // Quoted: the loader Number()s the string, and an unquoted 3600 renders
    // as a YAML int, which k8s rejects for an env value.
    expect(found?.value).toBe('3600');
  });

  it('chat.timeoutMs is stamped as the loader expects it', () => {
    const found = hostEnv([
      '--set', 'chat.timeoutMs=900000',
    ]).find((e) => e.name === 'AX_CHAT_TIMEOUT_MS');
    expect(found?.value).toBe('900000');
  });

  it('webTools.extractAllowedHosts is unset by default and stamped verbatim when given', () => {
    // TASK-330. UNSET IS THE SHIPPING DEFAULT and the first assertion is the
    // one that matters: nobody is pre-approved on a fresh install, which is
    // safe only because a site nobody allowed is HELD for one approval rather
    // than refused. A chart that quietly stamped a default here would hand
    // every agent on the deployment a silent outbound channel.
    expect(hostEnv([]).map((e) => e.name)).not.toContain('AX_WEB_EXTRACT_ALLOWED_HOSTS');

    // Verbatim, comma-separated: the preset splits and trims, and the plugin
    // validates each host. Nothing in between reshapes it, so a host an
    // operator typed is the host that gets matched.
    const found = hostEnv([
      '--set', 'webTools.extractAllowedHosts=docs.example.com\\,intranet.example.com',
    ]).find((e) => e.name === 'AX_WEB_EXTRACT_ALLOWED_HOSTS');
    expect(found?.value).toBe('docs.example.com,intranet.example.com');
  });
});

describeIfHelm('ax-next chart: connector directory (TASK-1100)', () => {
  const hostEnv = (extraArgs: readonly string[]) =>
    findHostEnv(helmTemplate(extraArgs));
  const dirNames = (extraArgs: readonly string[]) =>
    hostEnv(extraArgs)
      .map((e) => e.name)
      .filter((n) => n.startsWith('AX_CONNECTOR_DIRECTORY_'));

  it('is on by default and stamps nothing else', () => {
    const env = hostEnv([]);
    expect(env.find((e) => e.name === 'AX_CONNECTOR_DIRECTORY_ENABLED')?.value).toBe('true');
    expect(dirNames([])).toEqual(['AX_CONNECTOR_DIRECTORY_ENABLED']);
  });

  it('enabled=false stamps none of the three', () => {
    expect(dirNames(['--set', 'connectorDirectory.enabled=false'])).toEqual([]);
  });

  it('registryUrl is stamped verbatim', () => {
    const found = hostEnv([
      '--set', 'connectorDirectory.registryUrl=https://sub.example/registry',
    ]).find((e) => e.name === 'AX_CONNECTOR_DIRECTORY_REGISTRY_URL');
    expect(found?.value).toBe('https://sub.example/registry');
  });

  it('verifiedPublishersOnly stamps the flag', () => {
    const found = hostEnv([
      '--set', 'connectorDirectory.verifiedPublishersOnly=true',
    ]).find((e) => e.name === 'AX_CONNECTOR_DIRECTORY_VERIFIED_ONLY');
    expect(found?.value).toBe('true');
  });

  it('an http registryUrl fails the render', () => {
    const r = helmTemplateExpectFailure([
      '--set', 'connectorDirectory.registryUrl=http://sub.example',
    ]);
    expect(r.status).not.toBe(0);
  });
});

// The apps connector bridge switched on, every required value set (see the fixture).
const APPS_BRIDGE_ON: readonly string[] = ['-f', resolve(here, 'fixtures/apps-bridge-values.yaml')];

describeIfHelm('ax-next chart: apps connector bridge (off unless enabled)', () => {
  // @ax/apps-bridge runs its own listener so it can be kept off the public
  // Ingress: an outside apps platform reaches it only through whatever the
  // operator exposes, and the host NetworkPolicy admits only the operator's
  // appsBridge.allowFrom peers to its port. Off by default, nothing of it renders.
  const HOST_SVC = 'ax-test-ax-next-host';
  const HOST_NP = 'ax-test-ax-next-host-network';
  const BRIDGE_PORT = 9092;
  const ingressArgs = [
    '--set', 'ingress.enabled=true',
    '--set', 'ingress.host=ax.example.com',
    '--set', 'ingress.tls=true',
  ];
  const FIXTURE_ALLOW_FROM = [
    { ipBlock: { cidr: '192.0.2.0/24' } },
    {
      namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'apps-platform' } },
      podSelector: { matchLabels: { app: 'apps-gateway' } },
    },
  ];

  type NpRule = {
    from?: Array<Record<string, unknown>>;
    ports?: Array<{ port?: number; protocol?: string }>;
  };

  const bridgeEnv = (docs: K8sDoc[]) =>
    findHostEnv(docs).filter((e) => e.name.startsWith('AX_APPS_BRIDGE_'));

  function hostContainer(docs: K8sDoc[]) {
    const dep = docs.find(
      (d) => d.kind === 'Deployment' && d.metadata?.labels?.['app.kubernetes.io/component'] === 'host',
    );
    return dep?.spec?.template.spec.containers[0] as { ports: unknown[]; env: EnvVar[] };
  }

  function hostService(docs: K8sDoc[]): K8sDoc | undefined {
    return docs.find((d) => d.kind === 'Service' && d.metadata?.name === HOST_SVC);
  }

  function hostNpIngress(docs: K8sDoc[]): NpRule[] {
    const np = docs.find((d) => d.kind === 'NetworkPolicy' && d.metadata?.name === HOST_NP);
    if (!np) throw new Error('host NetworkPolicy not found in render');
    return (np.spec?.ingress ?? []) as NpRule[];
  }

  const admits = (rule: NpRule, port: number) => (rule.ports ?? []).some((p) => p.port === port);

  /** Every number anywhere in a value, for "this port never appears" checks. */
  function numbersIn(value: unknown, out: number[] = []): number[] {
    if (typeof value === 'number') out.push(value);
    else if (Array.isArray(value)) for (const v of value) numbersIn(v, out);
    else if (value !== null && typeof value === 'object') for (const v of Object.values(value)) numbersIn(v, out);
    return out;
  }

  /** The resources a bridge port could leak into: workloads, Services, policies, the Ingress. */
  const networkFacing = (docs: K8sDoc[]) =>
    docs.filter((d) => ['Deployment', 'Service', 'NetworkPolicy', 'Ingress'].includes(d.kind ?? ''));

  it('apps bridge off by default: no AX_APPS_BRIDGE_* env, no apps-bridge port anywhere', () => {
    const renders: Array<readonly [string, readonly string[]]> = [
      ...SHIPPED_RENDERS,
      ['the Ingress on', ingressArgs],
      // Every value filled in, but the switch off: still nothing.
      ['all values set, enabled=false', [...APPS_BRIDGE_ON, '--set', 'appsBridge.enabled=false']],
    ];
    for (const [label, args] of renders) {
      const docs = helmTemplate(args);
      expect(bridgeEnv(docs), label).toEqual([]);
      const resources = networkFacing(docs);
      expect(resources.length, label).toBeGreaterThan(3);
      expect(allStrings(resources).filter((s) => /apps.?bridge/i.test(s)), label).toEqual([]);
      expect(numbersIn(resources), label).not.toContain(BRIDGE_PORT);
    }
  });

  it('apps bridge on: stamps all ten vars verbatim, the container port, the Service port and the NetworkPolicy rule with allowFrom', () => {
    const docs = helmTemplate(APPS_BRIDGE_ON);
    expect(bridgeEnv(docs)).toEqual([
      { name: 'AX_APPS_BRIDGE_PLATFORM_ID', value: 'canopy-apps' },
      { name: 'AX_APPS_BRIDGE_PORT', value: '9092' },
      { name: 'AX_APPS_BRIDGE_CALLER_ISSUER', value: 'https://accounts.google.com' },
      { name: 'AX_APPS_BRIDGE_CALLER_JWKS_URL', value: 'https://www.googleapis.com/oauth2/v3/certs' },
      { name: 'AX_APPS_BRIDGE_CALLER_AUDIENCE', value: 'https://ax-bridge.example.net' },
      { name: 'AX_APPS_BRIDGE_CALLER_SUBJECT', value: '112233445566778899001' },
      { name: 'AX_APPS_BRIDGE_VIEWER_ISSUER', value: 'https://cloud.google.com/iap' },
      { name: 'AX_APPS_BRIDGE_VIEWER_JWKS_URL', value: 'https://www.gstatic.com/iap/verify/public_key-jwk' },
      { name: 'AX_APPS_BRIDGE_VIEWER_AUDIENCE', value: '/projects/123/global/backendServices/456' },
      { name: 'AX_APPS_BRIDGE_VIEWER_MAX_AGE_SECONDS', value: '300' },
    ]);
    expect(hostContainer(docs).ports).toEqual(expect.arrayContaining([
      { name: 'apps-bridge', containerPort: BRIDGE_PORT, protocol: 'TCP' },
    ]));
    const svc = hostService(docs);
    expect(svc?.spec?.ports).toEqual(expect.arrayContaining([
      { name: 'apps-bridge', port: BRIDGE_PORT, targetPort: 'apps-bridge', protocol: 'TCP' },
    ]));
    // The host Service stays cluster-internal: exposure is the operator's own Service.
    expect(svc?.spec?.type).toBe('ClusterIP');

    // Exactly one rule admits the bridge port, and its peers are allowFrom, verbatim.
    expect(hostNpIngress(docs).filter((r) => admits(r, BRIDGE_PORT))).toEqual([
      { from: FIXTURE_ALLOW_FROM, ports: [{ port: BRIDGE_PORT, protocol: 'TCP' }] },
    ]);
  });

  it('apps bridge on: the host namespace, runner pods and the LB health-check ranges are not admitted to the bridge port', () => {
    const docs = helmTemplate([
      ...APPS_BRIDGE_ON,
      '--set-json', 'networkPolicies.lbHealthCheckCidrs=["35.191.0.0/16","130.211.0.0/22"]',
    ]);
    const ingress = hostNpIngress(docs);
    const nsRule = ingress.find((r) => (r.from ?? []).some((f) => f.namespaceSelector && !f.podSelector));
    const runnerRule = ingress.find((r) =>
      (r.from ?? []).some((f) => (f.podSelector as { matchLabels?: Record<string, string> } | undefined)?.matchLabels?.['ax.io/plane'] === 'execution'),
    );
    const lbRule = ingress.find((r) => (r.from ?? []).some((f) => (f.ipBlock as { cidr?: string } | undefined)?.cidr === '35.191.0.0/16'));
    // Non-vacuity: each rule is there, admitting its own ports.
    expect(nsRule && admits(nsRule, 9090)).toBe(true);
    expect(runnerRule && admits(runnerRule, 8080)).toBe(true);
    expect(lbRule && admits(lbRule, 9090)).toBe(true);
    for (const rule of [nsRule, runnerRule, lbRule]) expect(admits(rule!, BRIDGE_PORT)).toBe(false);
  });

  it('apps bridge on with allowFrom empty: no rule admits the bridge port, and no rule admits everyone', () => {
    const docs = helmTemplate([...APPS_BRIDGE_ON, '--set-json', 'appsBridge.allowFrom=[]']);
    // The listener is still there; only the network says no.
    expect(hostContainer(docs).ports).toEqual(expect.arrayContaining([
      { name: 'apps-bridge', containerPort: BRIDGE_PORT, protocol: 'TCP' },
    ]));
    const ingress = hostNpIngress(docs);
    expect(ingress.length).toBeGreaterThan(0);
    expect(ingress.filter((r) => admits(r, BRIDGE_PORT))).toEqual([]);
    // An ingress rule with no `from` (or no `ports`) admits every source (or
    // every port): the "allow all" shape must never appear.
    for (const r of ingress) {
      expect(r.from?.length, JSON.stringify(r)).toBeGreaterThan(0);
      expect(r.ports?.length, JSON.stringify(r)).toBeGreaterThan(0);
      for (const p of r.ports ?? []) expect(p.port, JSON.stringify(p)).toBeDefined();
    }
  });

  it('custom ports reach every site; missing ones (helm upgrade --reuse-values) fall back to 9092 and a 600 s max age', () => {
    const custom = helmTemplate([
      ...APPS_BRIDGE_ON,
      '--set', 'host.ports.appsBridge=9192',
      '--set', 'host.appsBridgeServicePort=443',
    ]);
    expect(bridgeEnv(custom).find((e) => e.name === 'AX_APPS_BRIDGE_PORT')?.value).toBe('9192');
    expect(hostContainer(custom).ports).toEqual(expect.arrayContaining([
      { name: 'apps-bridge', containerPort: 9192, protocol: 'TCP' },
    ]));
    expect(hostService(custom)?.spec?.ports).toEqual(expect.arrayContaining([
      { name: 'apps-bridge', port: 443, targetPort: 'apps-bridge', protocol: 'TCP' },
    ]));
    expect(hostNpIngress(custom).filter((r) => admits(r, 9192))).toHaveLength(1);

    // --reuse-values renders with the OLD release's values, which have none of
    // these. An empty containerPort breaks the pod, and a NetworkPolicy port
    // entry with no port admits EVERY TCP port.
    const missing = helmTemplate([
      ...APPS_BRIDGE_ON,
      '--set', 'host.ports.appsBridge=null',
      '--set', 'host.appsBridgeServicePort=null',
      '--set', 'appsBridge.viewer.maxAgeSeconds=null',
    ]);
    const env = bridgeEnv(missing);
    expect(env.find((e) => e.name === 'AX_APPS_BRIDGE_PORT')?.value).toBe('9092');
    expect(env.find((e) => e.name === 'AX_APPS_BRIDGE_VIEWER_MAX_AGE_SECONDS')?.value).toBe('600');
    expect(hostContainer(missing).ports).toEqual(expect.arrayContaining([
      { name: 'apps-bridge', containerPort: BRIDGE_PORT, protocol: 'TCP' },
    ]));
    expect(hostService(missing)?.spec?.ports).toEqual(expect.arrayContaining([
      { name: 'apps-bridge', port: BRIDGE_PORT, targetPort: 'apps-bridge', protocol: 'TCP' },
    ]));
    expect(hostNpIngress(missing).filter((r) => admits(r, BRIDGE_PORT))).toHaveLength(1);
  });

  it.each([
    'platformId',
    'caller.issuer',
    'caller.jwksUrl',
    'caller.audience',
    'caller.subject',
    'viewer.issuer',
    'viewer.jwksUrl',
    'viewer.audience',
  ])('apps bridge on with a blank %s fails the render and names the --set key', (key) => {
    const r = helmTemplateExpectFailure([...APPS_BRIDGE_ON, '--set', `appsBridge.${key}=`]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain(`--set-string appsBridge.${key}=`);
  });

  it('a value of only spaces counts as blank, as the host reads it', () => {
    const r = helmTemplateExpectFailure([...APPS_BRIDGE_ON, '--set-string', 'appsBridge.caller.subject=   ']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('--set-string appsBridge.caller.subject=');
  });

  it.each([
    ['a platform id outside its grammar', ['--set', 'appsBridge.platformId=Canopy_Apps'], 'platformId'],
    ['a max age under 30 s', ['--set', 'appsBridge.viewer.maxAgeSeconds=10'], 'maxAgeSeconds'],
    ['a max age over an hour', ['--set', 'appsBridge.viewer.maxAgeSeconds=3601'], 'maxAgeSeconds'],
    ['port 0', ['--set', 'host.ports.appsBridge=0'], 'appsBridge'],
    ['an empty allowFrom peer (it would match nothing, or everything)', ['--set-json', 'appsBridge.allowFrom=[{}]'], 'allowFrom'],
    ['a misspelled allowFrom peer', ['--set-json', 'appsBridge.allowFrom=[{"ipblock":{"cidr":"10.0.0.0/8"}}]'], 'allowFrom'],
    ['an allowFrom that is not a list', ['--set', 'appsBridge.allowFrom=10.0.0.0/8'], 'allowFrom'],
    ['a numeric subject (use --set-string)', ['--set', 'appsBridge.caller.subject=1234'], 'subject'],
  ] as const)('the schema refuses %s', (_label, args, field) => {
    const r = helmTemplateExpectFailure([...APPS_BRIDGE_ON, ...args]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain(field);
  });

  it('apps bridge on with networkPolicies off fails the render: nothing would gate the bridge port', () => {
    const r = helmTemplateExpectFailure([...APPS_BRIDGE_ON, '--set', 'networkPolicies.enabled=false']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('appsBridge.enabled is true but networkPolicies.enabled is false');
    // Non-vacuity: the same values with policies on render.
    expect(helmTemplate([...APPS_BRIDGE_ON, '--set', 'networkPolicies.enabled=true']).length).toBeGreaterThan(0);
    // And with the bridge off, policies off is still the operator's call here.
    expect(() => helmTemplate([...APPS_BRIDGE_ON, '--set', 'appsBridge.enabled=false', '--set', 'networkPolicies.enabled=false'])).not.toThrow();
  });

  it.each([
    ['an empty namespaceSelector', '[{"namespaceSelector":{}}]', 'allowFrom[0].namespaceSelector', 'every namespace'],
    ['an empty podSelector', '[{"podSelector":{}}]', 'allowFrom[0].podSelector', "every pod in the host's namespace"],
    [
      'an empty podSelector beside a named namespace',
      '[{"ipBlock":{"cidr":"192.0.2.0/24"}},{"namespaceSelector":{"matchLabels":{"kubernetes.io/metadata.name":"apps-platform"}},"podSelector":{}}]',
      'allowFrom[1].podSelector',
      "every pod in the host's namespace",
    ],
    ['a namespaceSelector with empty matchLabels', '[{"namespaceSelector":{"matchLabels":{}}}]', 'allowFrom[0].namespaceSelector', 'every namespace'],
    ['a podSelector with empty matchExpressions', '[{"podSelector":{"matchExpressions":[]}}]', 'allowFrom[0].podSelector', "every pod in the host's namespace"],
  ] as const)('apps bridge allowFrom with %s fails the render', (_label, json, path, scope) => {
    const r = helmTemplateExpectFailure([...APPS_BRIDGE_ON, '--set-json', `appsBridge.allowFrom=${json}`]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain(`appsBridge.${path} is empty`);
    expect(r.stderr).toContain(scope);
  });

  it('apps bridge allowFrom: a namespaceSelector alone, or with matchExpressions, renders', () => {
    for (const json of [
      '[{"namespaceSelector":{"matchLabels":{"kubernetes.io/metadata.name":"apps-platform"}}}]',
      '[{"podSelector":{"matchExpressions":[{"key":"app","operator":"In","values":["apps-gateway"]}]}}]',
    ]) {
      const docs = helmTemplate([...APPS_BRIDGE_ON, '--set-json', `appsBridge.allowFrom=${json}`]);
      expect(hostNpIngress(docs).filter((r) => admits(r, BRIDGE_PORT))).toHaveLength(1);
    }
  });

  it('the Ingress never targets the apps-bridge port', () => {
    const docs = helmTemplate([...APPS_BRIDGE_ON, ...ingressArgs]);
    // Non-vacuity: the port is on the Service the Ingress points at.
    expect((hostService(docs)?.spec?.ports ?? []).map((p: { name?: string }) => p.name)).toContain('apps-bridge');
    const ingresses = docs.filter((d) => d.kind === 'Ingress');
    expect(ingresses).toHaveLength(1);
    const backends = (ingresses[0]!.spec?.rules as Array<{ http: { paths: Array<{ backend: { service: { port: { name?: string; number?: number } } } }> } }>)
      .flatMap((r) => r.http.paths.map((p) => p.backend.service.port));
    expect(backends.length).toBeGreaterThan(0);
    for (const port of backends) {
      expect(port.name).not.toBe('apps-bridge');
      expect(port.number).not.toBe(BRIDGE_PORT);
    }
    expect(allStrings(ingresses).filter((s) => /apps.?bridge/i.test(s))).toEqual([]);
    expect(numbersIn(ingresses)).not.toContain(BRIDGE_PORT);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// TASK-504 — a QUOTED boolean must never turn a gate ON.
//
// Go templates treat any non-empty string as true, so `enabled: "false"` in a
// values file (or a `--set-string`, or anything routed through an env var by a
// templating layer) used to read as OFF to the operator and render as ON. A
// probe of this chart before the fix found that 15 of its 16 boolean values
// behaved that way; the dangerous ones grant reach — `/api/workspace/*`,
// `/admin/credentials*`, the Ingress, the TCP credential proxy, user-installed
// skills. Failing OPEN on a capability gate is CLAUDE.md invariant 5, not a
// footgun.
//
// Two independent layers, so these are two independent guards:
//   1. values.schema.json rejects a quoted boolean at INSTALL time, before a
//      single template runs. It is the only layer that can cover
//      `postgres.embedded.enabled`, because that value is also the postgresql
//      subchart's `condition:` in Chart.yaml and helm's condition resolver
//      keeps a dependency ENABLED when the value isn't a real bool (it warns —
//      "returned non-bool value" — and carries on).
//   2. `ax-next.bool` keeps the RENDER honest where the schema is bypassed
//      (helm 3.14+ `--skip-schema-validation`, or a renderer that ignores
//      schemas). Tested against a schema-less copy of the chart, which is the
//      only way to reach layer 2 while layer 1 is doing its job.
//
// The list of gates is DERIVED from values.yaml, not typed out here: a boolean
// added tomorrow is covered the day it lands, and no comment can add or remove
// an entry.
//
// KNOWN COVERAGE GAP, stated so nobody assumes otherwise: `helm template` does
// not emit NOTES.txt, so the whole-render comparison below never observes the
// five gate rewrites in that file. Closing it would need `helm install
// --dry-run`, which demands a reachable cluster — neither this suite nor CI has
// one. NOTES.txt is operator-facing text with no capability behind it, so the
// exposure is a misleading install message, not a grant. If a NOTES.txt gate
// ever starts deciding something real, it needs a different guard, not this one.
function booleanValuePaths(node: unknown, prefix = ''): string[] {
  if (typeof node === 'boolean') return prefix ? [prefix] : [];
  if (node !== null && typeof node === 'object' && !Array.isArray(node)) {
    return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) =>
      booleanValuePaths(v, prefix ? `${prefix}.${k}` : k),
    );
  }
  return [];
}

const BOOLEAN_PATHS: string[] = booleanValuePaths(
  load(readFileSync(resolve(chartDir, 'values.yaml'), 'utf8')),
).sort();

/**
 * Pinned inputs for every secret the chart would otherwise generate at random,
 * so two renders of the same values are byte-identical and a diff means a real
 * difference. Without these, MinIO's root password, the git-server token, the
 * auth secret and the `checksum/*` annotations derived from them differ on
 * every invocation. The rest supplies what makes each gate REACHABLE:
 * `ingress.tls` renders nothing unless the Ingress does, the MinIO `ternary`
 * is only evaluated on the s3 blob backend, and the dev-services skip flag is
 * only consulted when dev-services are on.
 */
const QUOTED_BOOL_CONTEXT: readonly string[] = [
  '--set', 'gitServer.auth.token=pinned-token',
  '--set', 'minio.auth.rootPassword=pinned-password',
  '--set', 'auth.secret=pinned-auth-secret',
  '--set', 'postgresql.auth.password=pinned-pg',
  '--set', 'postgresql.auth.postgresPassword=pinned-pg-admin',
  '--set', 'ingress.enabled=true',
  '--set', 'ingress.host=h.example.com',
  '--set-json', 'contentOrigin.frameAncestors=["https://h.example.com"]',
  '--set', 'postgres.external.existingSecret=pinned-pg-secret',
  '--set', 'blob.backend=s3',
  '--set', 'blob.s3.bucket=pinned-bucket',
  '--set', 'blob.s3.endpoint=https://s3.example.com',
  '--set', 'sandbox.devServices.enabled=true',
  '--set', 'sandbox.devServices.skipKubeVersionCheck=true',
  // 1.28 keeps the SidecarContainers guard live, so `skipKubeVersionCheck` is
  // a gate with observable consequences rather than a no-op in this matrix.
  '--kube-version', '1.28.0',
];

/**
 * Per-gate additions to the context above, for gates that need more than it
 * to render anything worth comparing. `sandbox.devServices.enabled` renders no manifest
 * of its own — its teeth are the 1.29+ SidecarContainers guard — so it is only
 * measurable with the skip flag off. The shared context has to leave that flag
 * ON (or every other row in the matrix would fail the guard and compare one
 * error against another), hence the override.
 */
const PER_GATE_CONTEXT: Readonly<Record<string, readonly string[]>> = {
  'sandbox.devServices.enabled': ['--set', 'sandbox.devServices.skipKubeVersionCheck=false'],
  // Switched on with a required value blank, the bridge fails the render, so
  // "true" would compare one error against another. The fixture fills them in.
  'appsBridge.enabled': APPS_BRIDGE_ON,
};

describeIfHelm('ax-next chart: a quoted boolean cannot flip a gate (TASK-504)', () => {
  // Non-vacuity. Every guard below is an `it.each` over BOOLEAN_PATHS, and an
  // empty list would register zero tests and report a green suite — the exact
  // green-but-empty shape this file's helm gate already exists to prevent.
  it('enumerates the chart booleans from values.yaml', () => {
    expect(BOOLEAN_PATHS.length).toBeGreaterThanOrEqual(15);
    // Spot-check the two ends of the risk range: a capability gate
    // (`/admin/credentials*`), and the one only the schema can defend.
    // (`channelWeb.agentWorkspace` used to be the first; TASK-360 retired it.)
    expect(BOOLEAN_PATHS).toContain('credentials.admin.enabled');
    expect(BOOLEAN_PATHS).not.toContain('channelWeb.agentWorkspace');
    expect(BOOLEAN_PATHS).toContain('postgres.embedded.enabled');
  });

  // ── Layer 1: values.schema.json ────────────────────────────────────────────
  const schema = JSON.parse(
    readFileSync(resolve(chartDir, 'values.schema.json'), 'utf8'),
  ) as Record<string, unknown>;

  /** The declared JSON-schema `type` at a dotted values path, or undefined. */
  function schemaTypeAt(path: string): unknown {
    let node: Record<string, unknown> | undefined = schema;
    for (const seg of path.split('.')) {
      const props = node?.properties as Record<string, Record<string, unknown>> | undefined;
      node = props?.[seg];
      if (!node) return undefined;
    }
    return node.type;
  }

  it.each(BOOLEAN_PATHS)('values.schema.json types %s as boolean', (path) => {
    // Drift guard: a boolean added to values.yaml without a schema entry is a
    // gate with no install-time defence — and for a subchart `condition:`,
    // with no defence at all.
    expect(schemaTypeAt(path), `values.schema.json is missing ${path}`).toBe('boolean');
  });

  it.each(BOOLEAN_PATHS)('helm REJECTS the quoted string "false" for %s', (path) => {
    const r = helmTemplateExpectFailure([
      ...QUOTED_BOOL_CONTEXT,
      '--set-string', `${path}=false`,
    ]);
    expect(r.status, `helm rendered ${path}="false" instead of refusing it`).not.toBe(0);
    // helm's own words, not ours — a comment quoting this cannot satisfy it.
    // Two shapes, because helm swapped JSON-schema libraries in 3.16: older
    // helm says `a.b: Invalid type. Expected: boolean, given: string`, newer
    // says `at '/a/b': got string, want boolean`. Both name THIS path and the
    // expected type, and CI (3.21) and a dev box (3.13) disagree about which.
    const dotted = `${path}: Invalid type. Expected: boolean, given: string`;
    const pointer = `at '/${path.split('.').join('/')}': got string, want boolean`;
    expect(
      r.stderr.includes(dotted) || r.stderr.includes(pointer),
      `helm refused ${path}="false" but never named it as a bad boolean:\n${r.stderr}`,
    ).toBe(true);
  });

  // ── Layer 2: the ax-next.bool helper, with the schema out of the way ───────
  // A copy of the chart minus values.schema.json. Layer 1 refuses every quoted
  // boolean, so this copy is the only way to observe what the TEMPLATES do with
  // one — which is exactly what a `--skip-schema-validation` install gets.
  let noSchemaChart = '';

  beforeAll(() => {
    if (GATE.mode !== 'run') return;
    noSchemaChart = mkdtempSync(join(tmpdir(), 'ax-next-chart-noschema-'));
    for (const entry of ['Chart.yaml', 'Chart.lock', 'values.yaml', 'templates', 'charts']) {
      cpSync(resolve(chartDir, entry), join(noSchemaChart, entry), { recursive: true });
    }
    // Belt and braces: the copy must not carry the schema, or layer 2 would be
    // untested and this block would silently re-assert layer 1.
    rmSync(join(noSchemaChart, 'values.schema.json'), { force: true });
  });

  afterAll(() => {
    if (noSchemaChart) rmSync(noSchemaChart, { recursive: true, force: true });
  });

  /**
   * Render the schema-less copy, capturing the full outcome — failures
   * included, so "both renders fail the same way" counts as agreement.
   */
  function renderNoSchema(extraArgs: readonly string[]): {
    status: number;
    stdout: string;
    stderr: string;
  } {
    const r = spawnSync(
      HELM as string,
      [
        'template', 'ax-test', noSchemaChart, '--namespace', 'default',
        ...REQUIRED, ...QUOTED_BOOL_CONTEXT, ...extraArgs,
      ],
      { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
    );
    return {
      status: r.status ?? -1,
      stdout: r.stdout ?? '',
      // helm prefixes some warnings with their own source location; drop it so
      // a cosmetic difference can't fail the comparison.
      stderr: (r.stderr ?? '').replace(/^\S+\.go:\d+:\s*/gm, ''),
    };
  }

  // The one gate no template can defend. `postgres.embedded.enabled` is the
  // postgresql subchart's `condition:` in Chart.yaml, and helm decides whether
  // to render a dependency BEFORE any template runs: a non-bool condition value
  // is warned about and the dependency stays ENABLED. There is no template to
  // fix, which is the single strongest argument for shipping the schema and not
  // just the helper. Asserted below rather than waved at.
  const SCHEMA_ONLY_PATHS = new Set(['postgres.embedded.enabled']);

  it('postgres.embedded.enabled is defensible ONLY by the schema', () => {
    // Schema-less render: the quoted "false" leaves the subchart switched on.
    // If a future helm starts honouring the string (or erroring on it), this
    // fails — and the exemption above can be retired.
    const r = renderNoSchema(['--set-string', 'postgres.embedded.enabled=false']);
    expect(r.status).toBe(0);
    expect(r.stderr).toContain(
      "Condition path 'postgres.embedded.enabled' for chart postgresql returned non-bool value",
    );
    const stillRendered = (loadAll(r.stdout) as Array<K8sDoc | null>).some(
      (d) => d?.metadata?.name === 'ax-test-postgresql',
    );
    expect(stillRendered, 'helm dropped the subchart — the exemption can go').toBe(true);

    // And the layer that does hold: the real chart refuses the install.
    const gated = helmTemplateExpectFailure([
      ...QUOTED_BOOL_CONTEXT,
      '--set-string', 'postgres.embedded.enabled=false',
    ]);
    expect(gated.status).not.toBe(0);
  });

  for (const value of ['false', 'true'] as const) {
    it.each(BOOLEAN_PATHS.filter((p) => !SCHEMA_ONLY_PATHS.has(p)))(
      `renders %s="${value}" exactly as the bare boolean ${value}`,
      (path) => {
        const extra = PER_GATE_CONTEXT[path] ?? [];
        const asBool = renderNoSchema([...extra, '--set', `${path}=${value}`]);
        const asString = renderNoSchema([...extra, '--set-string', `${path}=${value}`]);
        // Whole-render equality, not "the env var is absent": a gate that
        // fails open pulls in entire Deployments, Services and
        // NetworkPolicies, and this card is about the class, not one env var.
        expect(asString.status, `${path}="${value}" changed the exit status`).toBe(asBool.status);
        expect(asString.stdout, `${path}="${value}" rendered differently`).toBe(asBool.stdout);
        expect(asString.stderr, `${path}="${value}" failed differently`).toBe(asBool.stderr);
      },
    );
  }

  // ── The enforcement-gate exception (TASK-516) ─────────────────────────────
  // `ax-next.bool` resolves any unrecognised string to OFF. For the capability
  // gates that is the closed direction. For these two it is the OPEN one: off
  // means no NetworkPolicies / no TLS block. Before the helper, the same garbage
  // string was truthy and happened to enforce. The render still moves toward
  // off here, as it does on every gate; what inverts is the SAFETY of off, so
  // on these two gates garbage input went from enforced to open, and only the
  // schema stands in the way. Pinned here so the helper comment's claim is a tested fact, and so a
  // future "never open" rewrite of it has something to contradict it.
  const ENFORCEMENT_GATES = ['networkPolicies.enabled', 'ingress.tls'] as const;

  it.each(ENFORCEMENT_GATES)(
    'schema-less: an unrecognised string for %s renders the gate OFF (the open posture)',
    (path) => {
      const garbage = renderNoSchema(['--set-string', `${path}=maybe`]);
      const off = renderNoSchema(['--set', `${path}=false`]);
      const on = renderNoSchema(['--set', `${path}=true`]);
      expect(garbage.status).toBe(0);
      // Non-vacuity: the gate must actually change the render, or "garbage
      // equals off" would hold for a gate that does nothing.
      expect(on.stdout, `${path} does not change the render at all`).not.toBe(off.stdout);
      expect(garbage.stdout, `${path}="maybe" no longer renders as off`).toBe(off.stdout);
    },
  );

  it('schema-less: networkPolicies.enabled="maybe" drops the enforcing NetworkPolicies', () => {
    const count = (args: readonly string[]): number =>
      (loadAll(renderNoSchema(args).stdout) as Array<K8sDoc | null>).filter(
        (d) => d?.kind === 'NetworkPolicy',
      ).length;
    const enforced = count(['--set', 'networkPolicies.enabled=true']);
    const garbage = count(['--set-string', 'networkPolicies.enabled=maybe']);
    expect(garbage).toBeLessThan(enforced);
  });

  it.each(ENFORCEMENT_GATES)(
    'the real chart REJECTS an unrecognised string for %s (the actual defence)',
    (path) => {
      const r = helmTemplateExpectFailure([
        ...QUOTED_BOOL_CONTEXT,
        '--set-string', `${path}=maybe`,
      ]);
      expect(r.status, `helm rendered ${path}="maybe" instead of refusing it`).not.toBe(0);
      const dotted = `${path}: Invalid type. Expected: boolean, given: string`;
      const pointer = `at '/${path.split('.').join('/')}': got string, want boolean`;
      expect(r.stderr.includes(dotted) || r.stderr.includes(pointer), r.stderr).toBe(true);
    },
  );
});

// ── Every ax-next.bool argument has a values.yaml boolean default (TASK-516) ──
// BOOLEAN_PATHS is derived from values.yaml, which is what makes the guards
// above cover tomorrow's flag automatically. The flip side: a template calling
// `include "ax-next.bool" .Values.new.gate` with NO values.yaml default would be
// invisible to every one of them. This closes that hole with a check rather
// than a convention comment. It reads template SOURCE, so it needs no helm.
describe('ax-next chart: every ax-next.bool gate is enumerated (TASK-516)', () => {
  function templateSources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? templateSources(join(dir, e.name))
        : [readFileSync(join(dir, e.name), 'utf8')],
    );
  }
  // Template comments (`{{/* ... */}}`) are stripped first: the helper's own
  // doc block carries example call sites that are not gates.
  const source = templateSources(resolve(chartDir, 'templates'))
    .map((s) => s.replace(/\{\{-?\s*\/\*[\s\S]*?\*\/\s*-?\}\}/g, ''))
    .join('\n');
  const calls = [...source.matchAll(/include\s+"ax-next\.bool"\s+(\S+?)\s*\)/g)].map(
    (m) => m[1] as string,
  );
  // Every mention, whatever its shape. The parse above needs a closing `)`, so
  // a paren-less `{{ if include "ax-next.bool" .Values.x }}` would slip past it
  // silently; comparing against this count makes that shape fail loudly.
  const mentions = source.match(/"ax-next\.bool"/g)?.length ?? 0;

  it('finds the call sites (non-vacuity)', () => {
    expect(calls.length).toBeGreaterThanOrEqual(30);
  });

  it('parses every ax-next.bool call site (none skipped by an unexpected shape)', () => {
    // The `define` itself is one mention and is not a call.
    expect(calls.length, 'a call site is shaped so the path check cannot see it').toBe(
      mentions - 1,
    );
  });

  // Written as `.Values.<path>` on purpose: `$.Values.<path>`, a `$var` or a
  // sub-pipeline all fail here, loudly, rather than being guessed at.
  it('every call passes a .Values path, not a variable the path check cannot see', () => {
    expect(calls.filter((c) => !c.startsWith('.Values.'))).toEqual([]);
  });

  it('every .Values path passed to ax-next.bool has a boolean default in values.yaml', () => {
    const paths = [...new Set(calls.map((c) => c.slice('.Values.'.length)))].sort();
    expect(paths.filter((p) => !BOOLEAN_PATHS.includes(p))).toEqual([]);
  });
});

describeIfHelm('ax-next chart: artifact content origin (agent artifacts §6.5)', () => {
  // The content origin serves agent-made HTML on a second listener. It must be
  // a different site from the app, so its cookies can never be the app's: the
  // chart refuses a content host equal to the Ingress host or under it, and
  // gives the content host its own Ingress rule (and TLS host) to the
  // content-http port. The fixture sets publicOrigin=https://ax-usercontent.example.net.
  const HOST_SVC = 'ax-test-ax-next-host';
  const HOST_NP = 'ax-test-ax-next-host-network';
  const SET_HINT = 'set contentOrigin.publicOrigin=https://<a domain that is not ingress.host>';
  const ingressArgs = [
    '--set', 'ingress.enabled=true',
    '--set', 'ingress.host=ax.example.com',
    '--set', 'ingress.tls=true',
  ];

  function hostDeployment(docs: K8sDoc[]): K8sDoc | undefined {
    return docs.find(
      (d) => d.kind === 'Deployment' && d.metadata?.labels?.['app.kubernetes.io/component'] === 'host',
    );
  }

  it('renders the content env, the content-http container and Service ports, and an Ingress rule for the content host', () => {
    const docs = helmTemplate(ingressArgs);
    const container = hostDeployment(docs)?.spec?.template.spec.containers[0];
    expect(container.env).toEqual(expect.arrayContaining([
      { name: 'AX_CONTENT_ORIGIN', value: 'https://ax-usercontent.example.net' },
      { name: 'AX_CONTENT_PORT', value: '9091' },
      { name: 'AX_CONTENT_FRAME_ANCESTORS', value: 'https://ax.example.com' },
    ]));
    expect(container.ports).toEqual(expect.arrayContaining([
      { name: 'content-http', containerPort: 9091, protocol: 'TCP' },
    ]));

    const svc = docs.find((d) => d.kind === 'Service' && d.metadata?.name === HOST_SVC);
    expect(svc?.spec?.ports).toEqual(expect.arrayContaining([
      { name: 'content-http', port: 9091, targetPort: 'content-http', protocol: 'TCP' },
    ]));

    const ing = docs.find((d) => d.kind === 'Ingress');
    const rules = ing?.spec?.rules as Array<{ host: string; http: { paths: Array<{ backend: { service: { name: string; port: { name: string } } } }> } }>;
    // The app rule stays first; the content rule is its own host.
    expect(rules.map((r) => r.host)).toEqual(['ax.example.com', 'ax-usercontent.example.net']);
    expect(rules[1]!.http.paths[0]!.backend.service).toEqual({
      name: HOST_SVC,
      port: { name: 'content-http' },
    });
    expect(ing?.spec?.tls?.[0]?.hosts).toEqual(['ax.example.com', 'ax-usercontent.example.net']);
  });

  it('has no TLS hosts without ingress.tls, and no Ingress at all without ingress.enabled', () => {
    const noTls = helmTemplate(['--set', 'ingress.enabled=true', '--set', 'ingress.host=ax.example.com']);
    expect(noTls.find((d) => d.kind === 'Ingress')?.spec?.tls).toBeUndefined();
    expect(helmTemplate([]).find((d) => d.kind === 'Ingress')).toBeUndefined();
  });

  it('fails the render without contentOrigin.publicOrigin and prints the --set to use', () => {
    const r = helmTemplateExpectFailure(['--set', 'contentOrigin.publicOrigin=']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain(SET_HINT);
  });

  it.each([
    ['the ingress host', 'https://ax.example.com'],
    ['under the ingress host', 'https://c.ax.example.com'],
    ['under it, in another case', 'https://C.AX.Example.com'],
    ['above the ingress host', 'https://example.com'],
  ])('fails when the content host is %s (%s)', (_label, origin) => {
    const r = helmTemplateExpectFailure([...ingressArgs, '--set', `contentOrigin.publicOrigin=${origin}`]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain(SET_HINT);
  });

  it('a lookalike that only ends with the ingress host as text is still a different site', () => {
    const docs = helmTemplate([...ingressArgs, '--set', 'contentOrigin.publicOrigin=https://notax.example.com']);
    expect(docs.find((d) => d.kind === 'Ingress')).toBeDefined();
  });

  it('fails when contentOrigin.frameAncestors is empty, instead of crash-looping the host', () => {
    const r = helmTemplateExpectFailure(['--set-json', 'contentOrigin.frameAncestors=[]']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('contentOrigin.frameAncestors');
  });

  it('the schema refuses a publicOrigin with a path or a non-http scheme', () => {
    for (const bad of ['https://ax-usercontent.example.net/x', 'ftp://ax-usercontent.example.net']) {
      const r = helmTemplateExpectFailure(['--set', `contentOrigin.publicOrigin=${bad}`]);
      expect(r.status, bad).not.toBe(0);
      expect(r.stderr, bad).toContain('publicOrigin');
    }
  });

  it('the host NetworkPolicy admits content-http from the namespace and the LB health-check ranges', () => {
    const docs = helmTemplate([
      '--set', 'networkPolicies.enabled=true',
      '--set-json', 'networkPolicies.lbHealthCheckCidrs=["35.191.0.0/16","130.211.0.0/22"]',
    ]);
    const np = docs.find((d) => d.kind === 'NetworkPolicy' && d.metadata?.name === HOST_NP);
    const ingress = (np?.spec?.ingress ?? []) as Array<{
      from?: Array<{ ipBlock?: { cidr?: string }; namespaceSelector?: unknown; podSelector?: unknown }>;
      ports?: Array<{ port?: number; protocol?: string }>;
    }>;
    const admits9091 = (r: (typeof ingress)[number]) =>
      (r.ports ?? []).some((p) => p.port === 9091 && p.protocol === 'TCP');
    const nsRule = ingress.find((r) => (r.from ?? []).some((f) => f.namespaceSelector && !f.podSelector));
    expect(nsRule && admits9091(nsRule)).toBe(true);
    const lbRule = ingress.find((r) => (r.from ?? []).some((f) => f.ipBlock));
    expect(lbRule && admits9091(lbRule)).toBe(true);
    // Runner pods (namespace + pod selector) never reach the content port.
    const runnerRule = ingress.find((r) => (r.from ?? []).some((f) => f.namespaceSelector && f.podSelector));
    expect(runnerRule && admits9091(runnerRule)).toBe(false);
  });

  it('with host.ports.content missing (helm upgrade --reuse-values from a pre-artifacts release) all four sites still say 9091', () => {
    // --reuse-values reuses the OLD release's values, which have no
    // host.ports.content. An empty containerPort/AX_CONTENT_PORT breaks the
    // host, and a NetworkPolicy `- port:` with no port admits EVERY TCP port.
    const docs = helmTemplate([
      '--set', 'host.ports.content=null',
      '--set', 'networkPolicies.enabled=true',
      '--set-json', 'networkPolicies.lbHealthCheckCidrs=["35.191.0.0/16"]',
    ]);
    const container = hostDeployment(docs)?.spec?.template.spec.containers[0];
    expect(container.ports).toEqual(expect.arrayContaining([
      { name: 'content-http', containerPort: 9091, protocol: 'TCP' },
    ]));
    expect(container.env).toEqual(expect.arrayContaining([{ name: 'AX_CONTENT_PORT', value: '9091' }]));

    const np = docs.find((d) => d.kind === 'NetworkPolicy' && d.metadata?.name === HOST_NP);
    const ingress = (np?.spec?.ingress ?? []) as Array<{
      from?: Array<{ ipBlock?: unknown; namespaceSelector?: unknown; podSelector?: unknown }>;
      ports?: Array<{ port?: number; protocol?: string }>;
    }>;
    const nsRule = ingress.find((r) => (r.from ?? []).some((f) => f.namespaceSelector && !f.podSelector));
    const lbRule = ingress.find((r) => (r.from ?? []).some((f) => f.ipBlock));
    for (const rule of [nsRule, lbRule]) {
      expect(rule?.ports).toEqual(expect.arrayContaining([{ port: 9091, protocol: 'TCP' }]));
    }
    // No rule anywhere in the host policy names a protocol without a port.
    for (const r of ingress) for (const p of r.ports ?? []) expect(p.port, JSON.stringify(p)).toBeDefined();
  });

  it('gke-values.yaml alone (a routine upgrade without overrides) fails the render with the --set hint', () => {
    // The committed overlay ships contentOrigin empty, so an upgrade that forgot
    // the content domain can't ship placeholder frame-ancestors or point the
    // Ingress at an ax-next-content-cert that doesn't exist yet (R10).
    const r = helmTemplateExpectFailure(['-f', GKE_VALUES, '--set', 'sandbox.filestore.server=10.9.8.7']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain(SET_HINT);
  });

  it('gke-values.yaml plus content overrides: a separate content site and both managed certificates', () => {
    const docs = helmTemplate(['-f', GKE_VALUES, '-f', CONTENT_ORIGIN_FIXTURE, '--set', 'sandbox.filestore.server=10.9.8.7']);
    const env = hostDeployment(docs)?.spec?.template.spec.containers[0].env as Array<{ name: string; value?: string }>;
    expect(env.find((e) => e.name === 'AX_CONTENT_ORIGIN')?.value).toBe('https://ax-usercontent.example.net');
    expect(env.find((e) => e.name === 'AX_CONTENT_FRAME_ANCESTORS')?.value).toBe('https://ax.example.com');
    const ing = docs.find((d) => d.kind === 'Ingress');
    expect(ing?.metadata?.annotations?.['networking.gke.io/managed-certificates']).toBe(
      'ax-next-cert,ax-next-content-cert',
    );
    expect((ing?.spec?.rules as Array<{ host: string }>).map((r) => r.host)).toEqual([
      'ax.example.com',
      'ax-usercontent.example.net',
    ]);
  });

  it('with the Ingress on, fails unless some frameAncestors entry is the app itself (ingress.host)', () => {
    const r = helmTemplateExpectFailure([
      ...ingressArgs,
      '--set-json', 'contentOrigin.frameAncestors=["https://other.example.org","http://localhost:9090"]',
    ]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('contentOrigin.frameAncestors');
    expect(r.stderr).toContain('https://ax.example.com');
    // The app among several is enough; case doesn't matter.
    const ok = helmTemplate([
      ...ingressArgs,
      '--set-json', 'contentOrigin.frameAncestors=["http://localhost:9090","https://AX.example.com"]',
    ]);
    expect(ok.find((d) => d.kind === 'Ingress')).toBeDefined();
  });

  it('with the Ingress on, fails on an http (non-https) publicOrigin: mixed content', () => {
    const r = helmTemplateExpectFailure([...ingressArgs, '--set', 'contentOrigin.publicOrigin=http://ax-usercontent.example.net']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('must be https');
    expect(r.stderr).toContain(SET_HINT);
    // Without an Ingress (kind, port-forward) http is the norm and renders.
    const kind = helmTemplate(['--set', 'contentOrigin.publicOrigin=http://127.0.0.1:9091']);
    expect(hostDeployment(kind)).toBeDefined();
  });

  it('kind-dev-values.yaml: 127.0.0.1 content next to the localhost app origins', () => {
    const docs = helmTemplate(['-f', resolve(chartDir, 'kind-dev-values.yaml')]);
    const env = hostDeployment(docs)?.spec?.template.spec.containers[0].env as Array<{ name: string; value?: string }>;
    expect(env.find((e) => e.name === 'AX_CONTENT_ORIGIN')?.value).toBe('http://127.0.0.1:9091');
    expect(env.find((e) => e.name === 'AX_CONTENT_FRAME_ANCESTORS')?.value).toBe(
      'http://localhost:9090,http://localhost:19090,http://localhost:5173',
    );
  });
});

describeIfHelm('ax-next chart: turn cap vs load balancer timeout', () => {
  it('the host gets the turn and idle caps as env', () => {
    const env = findHostEnv(helmTemplate([]));
    expect(env.find((e) => e.name === 'AX_CHAT_MAX_TURN_MINUTES')?.value).toBe('120');
    expect(env.find((e) => e.name === 'AX_CHAT_MAX_IDLE_MINUTES')?.value).toBe('60');
  });

  it('the host gets the per-agent service-sandbox cap as env, and follows an override', () => {
    const name = 'AX_CHAT_MAX_SERVICE_SANDBOXES_PER_AGENT';
    expect(findHostEnv(helmTemplate([])).find((e) => e.name === name)?.value).toBe('10');
    const env = findHostEnv(helmTemplate(['--set', 'chat.maxServiceSandboxesPerAgent=4']));
    expect(env.find((e) => e.name === name)?.value).toBe('4');
  });

  // B3 — a bad string here crash-loops the host at boot (the preset parses it
  // as a number), so the chart refuses it at render instead.
  it('sandbox.nodeAllocatableMiB accepts whole MiB (number or string) and empty; refuses anything else', () => {
    const name = 'K8S_NODE_ALLOCATABLE_MIB';
    expect(findHostEnv(helmTemplate([])).find((e) => e.name === name)).toBeUndefined();
    expect(findHostEnv(helmTemplate(['--set', 'sandbox.nodeAllocatableMiB=16384'])).find((e) => e.name === name)?.value)
      .toBe('16384');
    expect(findHostEnv(helmTemplate(['--set-string', 'sandbox.nodeAllocatableMiB=16384'])).find((e) => e.name === name)?.value)
      .toBe('16384');
    for (const bad of ['16Gi', '16384MiB', '0', '-1', '1.5', ' 16384']) {
      const r = helmTemplateExpectFailure(['--set-string', `sandbox.nodeAllocatableMiB=${bad}`]);
      expect(r.status, bad).not.toBe(0);
      expect(r.stderr, bad).toMatch(/nodeAllocatableMiB/);
    }
  });

  it('the maxIdleMinutes description says what it is: how long a sandbox stays warm between turns', () => {
    const schema = JSON.parse(readFileSync(join(chartDir, 'values.schema.json'), 'utf8')) as {
      properties: { chat: { properties: { maxIdleMinutes: { description: string } } } };
    };
    expect(schema.properties.chat.properties.maxIdleMinutes.description)
      .toBe('How long a sandbox stays warm between turns (minutes). Agents\' own idle settings clamp to it.');
  });

  it('gke values render timeoutSec 7500', () => {
    const docs = helmTemplate(['-f', GKE_VALUES, '-f', CONTENT_ORIGIN_FIXTURE, '--set', 'sandbox.filestore.server=10.9.8.7']);
    const bc = docs.find((d) => d.kind === 'BackendConfig');
    expect(bc?.spec?.timeoutSec).toBe(7500);
  });

  it('render fails when backendConfig is on and timeoutSec <= maxTurnMinutes*60', () => {
    const r = helmTemplateExpectFailure([
      '--set', 'ingress.backendConfig.enabled=true',
      '--set', 'ingress.backendConfig.timeoutSec=7200',
    ]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/must be above chat\.maxTurnMinutes \* 60 \(7200\)/);
  });
});
