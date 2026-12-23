import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  PluginError,
  type AgentContext,
  type Logger,
  type ServiceHandler,
} from '@ax/core';
import type { ResolveMountsInput } from '@ax/sandbox-mount-protocol';
import { createTestHarness } from '@ax/test-harness';
import { createSessionInmemoryPlugin } from '@ax/session-inmemory';
import { createSandboxK8sPlugin } from '../plugin.js';
import type { OpenSessionResult } from '../open-session.js';
import { makeMockK8sApi, type MockK8sApi } from './mock-k8s.js';
import { TEST_PROXY_CONFIG } from './proxy-config.js';

// ---------------------------------------------------------------------------
// sandbox:open-session — k8s impl
//
// Tests run against a hand-rolled K8sCoreApi mock (see mock-k8s.ts). The
// hook bus is the real one via createTestHarness, with @ax/session-inmemory
// providing session:create / session:terminate so token minting happens
// for real.
//
// We do NOT exercise actual IPC. The runnerEndpoint comes back as
// `config.hostIpcUrl` (the host's @ax/ipc-http listener URL); pod IP is
// still resolved for the readiness signal but does not determine the
// endpoint. These tests assert on the pod spec content, env wiring,
// and lifecycle.
// ---------------------------------------------------------------------------

const FAST_POLL = { readinessPollMs: 1, readinessTimeoutMs: 2_000 };
const TEST_HOST_IPC_URL = 'http://test-host:8080';
// TASK-151 — a digest-pinned (I8) service image the OpenSessionInputSchema's
// re-validation at the open-session boundary accepts.
const PINNED_SVC_IMAGE = 'docker.io/library/postgres@sha256:' + 'a'.repeat(64);

// TASK-992 — an owned session (one with `owner`) is REFUSED unless a
// `sandbox:resolve-mounts` resolver gives the agent a `role: 'user-files'`
// mount, so every harness below that opens one registers this stub. The server
// is a reserved `.invalid` name on purpose: pod-spec refuses a memory mount that
// aliases a writable NFS source on the SAME server, so borrowing the memory
// fixtures' server would fire that refusal and mask the case under test. It
// honours a read-only request the way @ax/workspace-filestore does (TASK-1122:
// an outsider's session asks for one).
const USER_FILES_RESOLVER: Record<string, ServiceHandler> = {
  'sandbox:resolve-mounts': async (_ctx, input) => ({
    mounts: [
      {
        kind: 'nfs',
        role: 'user-files',
        mountPath: '/files',
        server: 'files.example.invalid',
        exportPath: '/vol1',
        subPath: (input as ResolveMountsInput).owner.agentId,
        readOnly: (input as ResolveMountsInput).readOnly === true,
      },
    ],
  }),
};

// TASK-1275 — a session with dev services opens only when `sandbox:image-volumes`
// answers for every service image (the folders it marks as volumes, which the
// pod covers). Every harness that opens one answers "no folders" unless a test
// brings its own answer.
const NO_IMAGE_VOLUMES: Record<string, ServiceHandler> = {
  'sandbox:image-volumes': async () => ({ paths: [] }),
};

async function makeHarness(api: MockK8sApi, services?: Record<string, ServiceHandler>) {
  return createTestHarness({
    services: { ...NO_IMAGE_VOLUMES, ...services },
    plugins: [
      createSessionInmemoryPlugin(),
      createSandboxK8sPlugin({
        api,
        namespace: 'ax-test',
        image: 'ax-next/agent:test',
        hostIpcUrl: TEST_HOST_IPC_URL,
        // These tests exercise open-session, not the orphan-sweep — disable the
        // periodic sweeper so no background timer fires against the mock.
        orphanSweepIntervalMs: 0,
        ...FAST_POLL,
      }),
    ],
  });
}

function readyPod(podIP = '10.42.0.5') {
  return {
    status: {
      phase: 'Running',
      podIP,
      conditions: [{ type: 'Ready', status: 'True' }],
    },
  };
}

interface LoggedLine {
  msg: string;
  bindings?: Record<string, unknown>;
}

/** Wraps ctx.logger so it, and every child logger, records its error() lines. */
function recordErrorLines(ctx: AgentContext): { ctx: AgentContext; errors: LoggedLine[] } {
  const errors: LoggedLine[] = [];
  const wrap = (inner: Logger): Logger => ({
    debug: (msg, bindings) => inner.debug(msg, bindings),
    info: (msg, bindings) => inner.info(msg, bindings),
    warn: (msg, bindings) => inner.warn(msg, bindings),
    error: (msg, bindings) => {
      errors.push({ msg, ...(bindings !== undefined ? { bindings } : {}) });
      inner.error(msg, bindings);
    },
    child: (bindings) => wrap(inner.child(bindings)),
  });
  return { ctx: { ...ctx, logger: wrap(ctx.logger) }, errors };
}

describe('sandbox:open-session (k8s)', () => {
  it('createNamespacedPod is called with a spec carrying AX_SESSION_ID, AX_AUTH_TOKEN, AX_RUNNER_BINARY env entries', async () => {
    const api = makeMockK8sApi();
    api.setReadResponses(readyPod());
    const h = await makeHarness(api);
    const ctx = h.ctx();
    await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      {
        sessionId: 'sess-1',
        workspaceRoot: '/tmp/ws',
        runnerBinary: '/opt/ax/runner.js',
        proxyConfig: TEST_PROXY_CONFIG,
      },
    );

    expect(api.creates).toHaveLength(1);
    const created = api.creates[0]!;
    expect(created.namespace).toBe('ax-test');
    const body = created.body as {
      spec: {
        containers: Array<{ env: Array<{ name: string; value: string }> }>;
      };
    };
    const env = Object.fromEntries(
      body.spec.containers[0]!.env.map((e) => [e.name, e.value]),
    );
    expect(env.AX_SESSION_ID).toBe('sess-1');
    expect(typeof env.AX_AUTH_TOKEN).toBe('string');
    expect(env.AX_AUTH_TOKEN!.length).toBeGreaterThan(0);
    // The scratch root is the pod's own disk /tmp. The caller's
    // `workspaceRoot` is host-side (process.cwd, e.g. `/opt/ax-next/host`)
    // and names nothing inside the runner pod's filesystem namespace, so
    // it reaches the session store only, never the pod.
    expect(env.AX_EPHEMERAL_ROOT).toBe('/tmp');
    expect(JSON.stringify(created.body)).not.toContain('/tmp/ws');
    expect(env.AX_RUNNER_BINARY).toBe('/opt/ax/runner.js');
    // AX_RUNNER_ENDPOINT is the host's @ax/ipc-http URL (config.hostIpcUrl),
    // stamped at spec-build time — no pod-IP-derived placeholder.
    expect(env.AX_RUNNER_ENDPOINT).toBe(TEST_HOST_IPC_URL);
    // requestId comes from ctx.reqId — present in test harness contexts.
    expect(env.AX_REQUEST_ID).toBeDefined();
  });

  it('threads proxyConfig.proxyAuthToken into the runner pod env as AX_PROXY_TOKEN (TASK-52)', async () => {
    // Regression: open-session.ts maps proxyConfig field-by-field into the
    // pod-spec PodProxyConfig; a forgotten field is silently dropped at this
    // boundary. This proves the token survives the mapping end-to-end (not
    // just that buildPodSpec stamps it).
    const api = makeMockK8sApi();
    api.setReadResponses(readyPod());
    const h = await makeHarness(api);
    const ctx = h.ctx();
    await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', ctx, {
      sessionId: 'sess-proxy-token',
      workspaceRoot: '/tmp/ws',
      runnerBinary: '/opt/ax/runner.js',
      proxyConfig: {
        unixSocketPath: '/var/run/ax/proxy.sock',
        caCertPem: '-----BEGIN CERTIFICATE-----\nfake\n-----END CERTIFICATE-----\n',
        envMap: {},
        proxyAuthToken: 'c'.repeat(32),
      },
    });
    const body = api.creates[0]!.body as {
      spec: { containers: Array<{ env: Array<{ name: string; value: string }> }> };
    };
    const env = Object.fromEntries(
      body.spec.containers[0]!.env.map((e) => [e.name, e.value]),
    );
    expect(env.AX_PROXY_TOKEN).toBe('c'.repeat(32));
  });

  it('forwards AX_COMMIT_TRACE into the runner pod env only when set on the host', async () => {
    // The opt-in per-turn transcript-persistence trace (commit-trace.ts) is gated on
    // AX_COMMIT_TRACE in the RUNNER process; the runner pod env only carries it
    // if the host sets it. This makes the trace reachable in k8s (the TASK-11
    // diagnosis blocker) without forwarding any other host env to the sandbox.
    const prior = process.env.AX_COMMIT_TRACE;
    const envFor = async (): Promise<Record<string, string>> => {
      const api = makeMockK8sApi();
      api.setReadResponses(readyPod());
      const h = await makeHarness(api);
      await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', h.ctx(), {
        sessionId: 'sess-1',
        workspaceRoot: '/tmp/ws',
        runnerBinary: '/opt/ax/runner.js',
        proxyConfig: TEST_PROXY_CONFIG,
      });
      const body = api.creates[0]!.body as {
        spec: { containers: Array<{ env: Array<{ name: string; value: string }> }> };
      };
      return Object.fromEntries(
        body.spec.containers[0]!.env.map((e) => [e.name, e.value]),
      );
    };
    try {
      process.env.AX_COMMIT_TRACE = '1';
      expect((await envFor()).AX_COMMIT_TRACE).toBe('1');

      delete process.env.AX_COMMIT_TRACE;
      expect((await envFor()).AX_COMMIT_TRACE).toBeUndefined();
    } finally {
      if (prior === undefined) delete process.env.AX_COMMIT_TRACE;
      else process.env.AX_COMMIT_TRACE = prior;
    }
  });

  it('per-pod child logger is constructed with podName + pid bindings before createNamespacedPod fires', async () => {
    // We assert the binding shape by tapping ctx.logger.child via a
    // wrapping logger that records calls. The mock api throws on create,
    // and we verify the logged podName + pid both came through BEFORE
    // create — i.e. on the same logger that owned the failed-create log.
    const api = makeMockK8sApi();
    api.setCreateError(new Error('sim-create-fail'));
    api.setReadResponses(readyPod());
    const h = await makeHarness(api);

    // Capture child() calls on the logger.
    const childCalls: Array<Record<string, unknown>> = [];
    const origCtx = h.ctx();
    const wrappedLogger = {
      ...origCtx.logger,
      child: (extra: Record<string, unknown>) => {
        childCalls.push(extra);
        return origCtx.logger.child(extra);
      },
    } as typeof origCtx.logger;
    const ctx = { ...origCtx, logger: wrappedLogger };

    await expect(
      h.bus.call('sandbox:open-session', ctx, {
        sessionId: 'sess-2',
        workspaceRoot: '/tmp/ws',
        runnerBinary: '/opt/ax/runner.js',
        proxyConfig: TEST_PROXY_CONFIG,
      }),
    ).rejects.toBeDefined();

    expect(childCalls.length).toBeGreaterThan(0);
    const binding = childCalls[0]!;
    expect(binding.podName).toMatch(/^ax-sandbox-/);
    expect(typeof binding.pid).toBe('number');
    expect(binding.pid).toBeGreaterThanOrEqual(100_000);
  });

  it('pod spec sets gVisor, runAsNonRoot, allowPrivilegeEscalation:false, automountServiceAccountToken:false, resource limits', async () => {
    const api = makeMockK8sApi();
    api.setReadResponses(readyPod());
    const h = await makeHarness(api);
    const ctx = h.ctx();
    await h.bus.call('sandbox:open-session', ctx, {
      sessionId: 'sess-3',
      workspaceRoot: '/tmp/ws',
      runnerBinary: '/opt/ax/runner.js',
      proxyConfig: TEST_PROXY_CONFIG,
    });

    const body = api.creates[0]!.body as {
      spec: {
        runtimeClassName?: string;
        automountServiceAccountToken?: boolean;
        activeDeadlineSeconds?: number;
        containers: Array<{
          securityContext?: Record<string, unknown>;
          resources?: { limits?: Record<string, string> };
        }>;
      };
    };
    expect(body.spec.runtimeClassName).toBe('gvisor');
    expect(body.spec.automountServiceAccountToken).toBe(false);
    expect(body.spec.activeDeadlineSeconds).toBe(21600);
    const sc = body.spec.containers[0]!.securityContext!;
    expect(sc.runAsNonRoot).toBe(true);
    expect(sc.allowPrivilegeEscalation).toBe(false);
    expect(sc.readOnlyRootFilesystem).toBe(true);
    expect(sc.capabilities).toEqual({ drop: ['ALL'] });
    expect(body.spec.containers[0]!.resources?.limits?.cpu).toBe('1');
    expect(body.spec.containers[0]!.resources?.limits?.memory).toBe('1Gi');
  });

  it('image config flows through — custom image lands in pod spec', async () => {
    const api = makeMockK8sApi();
    api.setReadResponses(readyPod());
    const h = await createTestHarness({
      plugins: [
        createSessionInmemoryPlugin(),
        createSandboxK8sPlugin({
          api,
          namespace: 'ax-test',
          image: 'foo/bar:v2',
          hostIpcUrl: TEST_HOST_IPC_URL,
          orphanSweepIntervalMs: 0,
          ...FAST_POLL,
        }),
      ],
    });
    const ctx = h.ctx();
    await h.bus.call('sandbox:open-session', ctx, {
      sessionId: 'sess-4',
      workspaceRoot: '/tmp/ws',
      runnerBinary: '/opt/ax/runner.js',
      proxyConfig: TEST_PROXY_CONFIG,
    });
    const body = api.creates[0]!.body as {
      spec: { containers: Array<{ image: string }> };
    };
    expect(body.spec.containers[0]!.image).toBe('foo/bar:v2');
  });

  it('returns runnerEndpoint = config.hostIpcUrl once the pod reaches Ready', async () => {
    const api = makeMockK8sApi();
    // First read returns Pending without IP; second returns Ready with IP.
    // The pod IP is still resolved for the readiness signal — but the
    // returned runnerEndpoint is the host's @ax/ipc-http URL, not pod IP.
    api.setReadResponses(
      { status: { phase: 'Pending' } },
      readyPod('10.42.0.5'),
    );
    const h = await makeHarness(api);
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      {
        sessionId: 'sess-5',
        workspaceRoot: '/tmp/ws',
        runnerBinary: '/opt/ax/runner.js',
        proxyConfig: TEST_PROXY_CONFIG,
      },
    );
    expect(result.runnerEndpoint).toBe(TEST_HOST_IPC_URL);
  });

  it('rejects relative runnerBinary with PluginError(invalid-payload)', async () => {
    const api = makeMockK8sApi();
    api.setReadResponses(readyPod());
    const h = await makeHarness(api);
    const ctx = h.ctx();
    // Refused for ITS OWN reason (the relative path) — the input carries a
    // valid proxyConfig, so a missing one cannot be what trips invalid-payload.
    await expect(
      h.bus.call('sandbox:open-session', ctx, {
        sessionId: 'sess-6',
        workspaceRoot: '/tmp/ws',
        runnerBinary: './relative.js',
        proxyConfig: TEST_PROXY_CONFIG,
      }),
    ).rejects.toMatchObject({
      code: 'invalid-payload',
      message: expect.stringContaining('runnerBinary must be absolute'),
    });
    expect(api.creates).toHaveLength(0);
  });

  it('refuses an input without proxyConfig before minting a session (TASK-838)', async () => {
    // proxyConfig is REQUIRED on the open-session input: the runner refuses to
    // boot without the per-session proxy env, so the host refuses the request
    // here — before session:create and before any pod is created — rather than
    // letting it surface later as a runner exit 2.
    const api = makeMockK8sApi();
    api.setReadResponses(readyPod());
    const createPod = vi.spyOn(api, 'createNamespacedPod');
    const h = await makeHarness(api);
    const spy = vi.spyOn(h.bus, 'call');
    const ctx = h.ctx();
    const input = {
      sessionId: 'sess-no-proxy',
      workspaceRoot: '/tmp/ws',
      runnerBinary: '/opt/ax/runner.js',
    };

    await expect(h.bus.call('sandbox:open-session', ctx, input)).rejects.toMatchObject({
      code: 'invalid-payload',
      message: expect.stringContaining('proxyConfig'),
    });
    expect(createPod).not.toHaveBeenCalled();
    expect(api.creates).toHaveLength(0);
    expect(spy.mock.calls.some(([hook]) => hook === 'session:create')).toBe(false);

    // Control: the SAME input plus a valid proxyConfig is accepted, so the
    // refusal above is attributable to the missing proxyConfig alone.
    await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', ctx, {
      ...input,
      proxyConfig: TEST_PROXY_CONFIG,
    });
    expect(createPod).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls.filter(([hook]) => hook === 'session:create')).toHaveLength(1);
  });

  it('owner.conversationId round-trips through session:create → session:get-config', async () => {
    // Bug 1 regression net: prior to this fix, OpenSessionInputSchema
    // stripped `owner.conversationId` (it wasn't declared on the Zod
    // schema) so session:create wrote the v2 row with conversation_id =
    // NULL even when the orchestrator had set ctx.conversationId. The
    // runner's bind-skip branch (agent-claude-sdk-runner/src/main.ts:
    // 415-418) then fired and resume-on-second-turn never landed —
    // surfaced as runner-owned-sessions-k8s-gap.test.ts:137.
    const api = makeMockK8sApi();
    api.setReadResponses(readyPod());
    const h = await makeHarness(api, USER_FILES_RESOLVER);
    const ctx = h.ctx();
    await h.bus.call(
      'sandbox:open-session',
      ctx,
      {
        sessionId: 'sess-conv',
        workspaceRoot: '/tmp/ws',
        runnerBinary: '/opt/ax/runner.js',
        proxyConfig: TEST_PROXY_CONFIG,
        owner: {
          userId: 'u-1',
          agentId: 'agt-1',
          agentConfig: {
            displayName: 'Test Agent',
            systemPromptAugment: 'be helpful',
            allowedTools: [],
            mcpConfigIds: [],
            model: 'anthropic/claude-sonnet-4-7',
            runner: 'claude-sdk',
          },
          conversationId: 'conv-42',
        },
      },
    );

    // session:get-config keys off ctx.sessionId (no input field — see
    // session-inmemory/plugin.ts:296). Build a fresh ctx pinned to the
    // session we just opened.
    const cfg = await h.bus.call<unknown, { conversationId: string | null }>(
      'session:get-config',
      h.ctx({ sessionId: 'sess-conv' }),
      {},
    );
    expect(cfg.conversationId).toBe('conv-42');
  });

  it('omits conversationId when owner has no conversationId (back-compat with non-orchestrator callers)', async () => {
    const api = makeMockK8sApi();
    api.setReadResponses(readyPod());
    const h = await makeHarness(api, USER_FILES_RESOLVER);
    const ctx = h.ctx();
    await h.bus.call(
      'sandbox:open-session',
      ctx,
      {
        sessionId: 'sess-noconv',
        workspaceRoot: '/tmp/ws',
        runnerBinary: '/opt/ax/runner.js',
        proxyConfig: TEST_PROXY_CONFIG,
        owner: {
          userId: 'u-1',
          agentId: 'agt-1',
          agentConfig: {
            displayName: 'Test Agent',
            systemPromptAugment: 'be helpful',
            allowedTools: [],
            mcpConfigIds: [],
            model: 'anthropic/claude-sonnet-4-7',
            runner: 'claude-sdk',
          },
        },
      },
    );
    const cfg = await h.bus.call<unknown, { conversationId: string | null }>(
      'session:get-config',
      h.ctx({ sessionId: 'sess-noconv' }),
      {},
    );
    // session-inmemory normalizes "absent" to null on the read side.
    expect(cfg.conversationId).toBeNull();
  });

  const MODE_OWNER = {
    userId: 'u-1',
    agentId: 'agt-1',
    agentConfig: {
      displayName: 'Test Agent',
      systemPromptAugment: '',
      allowedTools: [],
      mcpConfigIds: [],
      model: 'anthropic/claude-sonnet-4-7',
      runner: 'claude-sdk',
    },
  };

  /**
   * Opens an owned session against the readOnly-honouring USER_FILES_RESOLVER.
   * Returns the owner each hook received, the resolver's whole input, and the
   * created pod body.
   */
  async function openWithOwner(
    owner: Record<string, unknown>,
    ctxOverrides: Pick<AgentContext, 'source'> = {},
  ): Promise<{
    createdOwner: Record<string, unknown>;
    resolverOwner: Record<string, unknown>;
    resolverInput: Record<string, unknown>;
    body: unknown;
  }> {
    const api = makeMockK8sApi();
    api.setReadResponses(readyPod());
    const h = await makeHarness(api, USER_FILES_RESOLVER);
    const spy = vi.spyOn(h.bus, 'call');
    await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', h.ctx(ctxOverrides), {
      sessionId: 'sess-mode',
      workspaceRoot: '/tmp/ws',
      runnerBinary: '/opt/ax/runner.js',
      proxyConfig: TEST_PROXY_CONFIG,
      owner: { ...MODE_OWNER, ...owner },
    });
    const inputSentTo = (hook: string): Record<string, unknown> => {
      const calls = spy.mock.calls.filter(([name]) => name === hook);
      expect(calls).toHaveLength(1);
      return calls[0]![2] as Record<string, unknown>;
    };
    const resolverInput = inputSentTo('sandbox:resolve-mounts');
    expect(api.creates).toHaveLength(1);
    return {
      createdOwner: inputSentTo('session:create').owner as Record<string, unknown>,
      resolverOwner: resolverInput.owner as Record<string, unknown>,
      resolverInput,
      body: api.creates[0]!.body,
    };
  }

  // TASK-1091 — owner.source / owner.audience are host-stamped by the
  // orchestrator and must reach session:create unchanged: the session record is
  // where the IPC listener reads them back for the runner's calls.
  describe('forwards owner.source and owner.audience into session:create (TASK-1091)', () => {
    it('an external, shared owner reaches session:create (and the mount resolver) with both keys', async () => {
      const { createdOwner, resolverOwner } = await openWithOwner({
        source: 'external',
        audience: 'shared',
      });
      expect(createdOwner.source).toBe('external');
      expect(createdOwner.audience).toBe('shared');
      // The mount resolvers key off the same owner (memory reads it, TASK-1091).
      expect(resolverOwner.audience).toBe('shared');
    });

    it('both keys stay absent when the input omits them', async () => {
      const { createdOwner } = await openWithOwner({});
      expect('source' in createdOwner).toBe(false);
      expect('audience' in createdOwner).toBe(false);
    });
  });

  // TASK-1122 — a person with no access to the agent (`source: 'external'`) can
  // read the agent's files but not change them: /files is the HOME, cwd and PATH
  // (`/files/bin`) of every later session, members' private ones included. The
  // provider asks the resolver for a read-only realization of the same home.
  // Keyed on `source`, never `audience`: a member's channel turn stays writable.
  describe("an outsider's session mounts the agent's files read-only (TASK-1122)", () => {
    const WIDENED_MESSAGE =
      'sandbox:resolve-mounts must return only read-only mounts when asked for a read-only home';

    interface PodBody {
      spec: {
        containers: Array<{
          env: Array<{ name: string; value?: string }>;
          volumeMounts: Array<{ name: string; mountPath: string; subPath?: string; readOnly?: boolean }>;
        }>;
        initContainers: Array<{ name: string }>;
        volumes: Array<{ name: string; nfs?: Record<string, unknown> }>;
      };
    }

    /** The runner's /files mount, its pod volume, the init names and the env. */
    function filesOf(body: unknown) {
      const spec = (body as PodBody).spec;
      const mount = spec.containers[0]!.volumeMounts.find((m) => m.mountPath === '/files');
      return {
        mount,
        volume: spec.volumes.find((v) => v.name === mount?.name),
        inits: spec.initContainers.map((c) => c.name),
        env: spec.containers[0]!.env,
      };
    }

    it('asks the resolver for a read-only home', async () => {
      const { resolverInput } = await openWithOwner({ source: 'external', audience: 'shared' });
      expect(resolverInput.readOnly).toBe(true);
    });

    it.each([
      ["a member's channel session", { source: 'user', audience: 'shared' }],
      ['a routine', { source: 'routine' }],
      ['an unsourced session', {}],
    ])('%s keeps a writable home: the resolver input is the owner alone', async (_label, owner) => {
      const { resolverInput } = await openWithOwner(owner);
      expect(Object.keys(resolverInput)).toEqual(['owner']);
    });

    // Defense in depth: the session record is written from `owner.source`, and
    // the orchestrator copies it from the turn's ctx. If a caller ever dropped
    // it, the turn's own ctx still decides.
    it("an outsider's turn whose owner names no source still gets a read-only home", async () => {
      const { resolverInput } = await openWithOwner({}, { source: 'external' });
      expect(resolverInput.readOnly).toBe(true);
    });

    // Fails closed: `owner.source` is a zod enum, but the ctx is not parsed here.
    it("a source this build doesn't know on the turn's ctx gets a read-only home too", async () => {
      const { resolverInput } = await openWithOwner({}, { source: 'visitor' as never });
      expect(resolverInput.readOnly).toBe(true);
    });

    it("realizes an outsider's /files read-only, with no chown step, and tells the runner", async () => {
      const { body } = await openWithOwner({ source: 'external', audience: 'shared' });
      const files = filesOf(body);
      expect(files.mount).toMatchObject({ subPath: 'agt-1', readOnly: true });
      // Only the volumeMount is read-only. An agent whose very first session is
      // an outsider's has no subPath dir yet; the kubelet creates it through the
      // volume source, which a read-only `nfs:` source would refuse.
      expect(files.volume?.nfs).toEqual({ server: 'files.example.invalid', path: '/vol1' });
      expect(files.inits).not.toContain(`${files.mount!.name}-chown`);
      expect(files.env).toContainEqual({ name: 'AX_USERFILES_READONLY', value: '1' });
    });

    it("realizes a member's channel /files writable and chowned, with no read-only env", async () => {
      const { body } = await openWithOwner({ source: 'user', audience: 'shared' });
      const files = filesOf(body);
      expect(files.mount).toMatchObject({ subPath: 'agt-1', readOnly: false });
      expect(files.inits).toContain(`${files.mount!.name}-chown`);
      expect(files.env.map((e) => e.name)).not.toContain('AX_USERFILES_READONLY');
    });

    // The provider grants the session's capabilities (invariant 5), so it does
    // not take the resolver's word that it narrowed: a resolver that ignores
    // `readOnly` must not hand an outsider a writable home.
    it("refuses an outsider's session when the resolver answers with a writable mount anyway", async () => {
      const api = makeMockK8sApi();
      api.setReadResponses(readyPod());
      const h = await makeHarness(api, {
        'sandbox:resolve-mounts': async (_ctx, input) => ({
          mounts: [
            {
              kind: 'nfs',
              role: 'user-files',
              mountPath: '/files',
              server: 'files.example.invalid',
              exportPath: '/vol1',
              subPath: (input as ResolveMountsInput).owner.agentId,
              readOnly: false,
            },
          ],
        }),
      });
      const spy = vi.spyOn(h.bus, 'call');
      const err = await h.bus
        .call('sandbox:open-session', h.ctx(), {
          sessionId: 'sess-widened',
          workspaceRoot: '/tmp/ws',
          runnerBinary: '/opt/ax/runner.js',
          proxyConfig: TEST_PROXY_CONFIG,
          owner: { ...MODE_OWNER, source: 'external', audience: 'shared' },
        })
        .then(
          () => {
            throw new Error('expected open-session to refuse');
          },
          (e: unknown) => e,
        );
      expect(err).toBeInstanceOf(PluginError);
      expect(err).toMatchObject({
        code: 'invalid-return',
        plugin: '@ax/sandbox-k8s',
        hookName: 'sandbox:open-session',
        message: WIDENED_MESSAGE,
      });
      expect(api.creates).toHaveLength(0);
      // The session minted before the resolve is rolled back: no live token.
      const createIndex = spy.mock.calls.findIndex(([hook]) => hook === 'session:create');
      const minted = await (spy.mock.results[createIndex]!.value as Promise<{ sessionId: string }>);
      expect(
        await h.bus.call('session:is-alive', h.ctx(), { sessionId: minted.sessionId }),
      ).toEqual({ alive: false });
      await h.close();
    });
  });

  // -----------------------------------------------------------------------
  // chat:phase producer — sandbox-k8s announces sandbox-starting BEFORE
  // calling createNamespacedPod so the UI can show "Starting sandbox…"
  // while the pod is being provisioned (which is the slowest step).
  // -----------------------------------------------------------------------

  it('announces provisioning before create and sandbox-ready only after readiness', async () => {
    const api = makeMockK8sApi();
    api.setReadResponses(readyPod());
    const h = await makeHarness(api);

    // Subscribe to chat:phase and record the order against pod-create.
    const events: Array<{ at: 'phase' | 'create' | 'readiness'; payload?: unknown }> = [];
    h.bus.subscribe(
      'chat:phase',
      'test-phase-recorder',
      async (_ctx, payload) => {
        events.push({ at: 'phase', payload });
        return undefined;
      },
    );
    // Wrap api.createNamespacedPod to record when it ran.
    const origCreate = api.createNamespacedPod.bind(api);
    api.createNamespacedPod = async (args) => {
      events.push({ at: 'create' });
      return origCreate(args);
    };
    const origRead = api.readNamespacedPod.bind(api);
    api.readNamespacedPod = async (args) => {
      events.push({ at: 'readiness' });
      return origRead(args);
    };

    const ctx = h.ctx();
    await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      {
        sessionId: 'sess-phase-1',
        workspaceRoot: '/tmp/ws',
        runnerBinary: '/opt/ax/runner.js',
        proxyConfig: TEST_PROXY_CONFIG,
      },
    );

    expect(events[0]!.at).toBe('phase');
    expect(events[0]!.payload).toEqual({
      reqId: ctx.reqId,
      phase: 'sandbox-starting',
    });
    expect(events[1]!.at).toBe('create');
    const readyIndex = events.findIndex(e => (e.payload as { phase?: string } | undefined)?.phase === 'sandbox-ready');
    expect(readyIndex).toBeGreaterThan(events.findIndex(e => e.at === 'readiness'));
    expect(events[readyIndex]!.payload).toEqual({ reqId: ctx.reqId, phase: 'sandbox-ready' });
  });

  it('does not announce sandbox-ready if provisioning fails', async () => {
    const api = makeMockK8sApi();
    api.createNamespacedPod = async () => { throw new Error('create failed'); };
    const h = await makeHarness(api);
    const phases: unknown[] = [];
    h.bus.subscribe('chat:phase', 'test-phase-failure', async (_ctx, payload) => { phases.push(payload); return undefined; });
    const ctx = h.ctx();
    await expect(h.bus.call('sandbox:open-session', ctx, {
      sessionId: 'sess-phase-fail', workspaceRoot: '/tmp/ws', runnerBinary: '/opt/ax/runner.js', proxyConfig: TEST_PROXY_CONFIG,
    })).rejects.toThrow(/create failed/);
    expect(phases).toEqual([{ reqId: ctx.reqId, phase: 'sandbox-starting' }]);
  });

  it('still completes openSession when chat:phase has no subscribers', async () => {
    // Defensive: phase is fire-and-forget. With no subscribers attached,
    // the bus's fire returns { rejected: false, payload } and pod create
    // proceeds normally.
    const api = makeMockK8sApi();
    api.setReadResponses(readyPod());
    const h = await makeHarness(api);
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      h.ctx(),
      {
        sessionId: 'sess-phase-2',
        workspaceRoot: '/tmp/ws',
        runnerBinary: '/opt/ax/runner.js',
        proxyConfig: TEST_PROXY_CONFIG,
      },
    );
    expect(result.runnerEndpoint).toBe(TEST_HOST_IPC_URL);
    expect(api.creates).toHaveLength(1);
  });

  it('still creates the pod when a chat:phase subscriber rejects', async () => {
    // Phase is informational, never veto-capable for our purposes. A
    // misbehaving subscriber that rejects must not block sandbox start.
    const api = makeMockK8sApi();
    api.setReadResponses(readyPod());
    const h = await makeHarness(api);
    h.bus.subscribe('chat:phase', 'test-phase-rejector', async () => ({
      rejected: true,
      reason: 'nope',
    }));
    await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      h.ctx(),
      {
        sessionId: 'sess-phase-3',
        workspaceRoot: '/tmp/ws',
        runnerBinary: '/opt/ax/runner.js',
        proxyConfig: TEST_PROXY_CONFIG,
      },
    );
    expect(api.creates).toHaveLength(1);
  });

  // -----------------------------------------------------------------------
  // TASK-151 — dev service sidecars + readiness budget threading.
  // -----------------------------------------------------------------------

  // §3.5 / §6.2 — the orchestrator's runner size and timing env must survive the
  // trip from `sandbox:open-session` into the created pod. A dropped spread here
  // would silently run every agent at the default size and idle.
  it('runnerSize and env on open-session reach the created runner container', async () => {
    type Created = {
      spec: { containers: Array<{ resources: unknown; env: Array<{ name: string; value: string }> }> };
    };
    const open = async (extra: Record<string, unknown>): Promise<Created['spec']['containers'][0]> => {
      const api = makeMockK8sApi();
      api.setReadResponses(readyPod());
      const h = await makeHarness(api);
      await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', h.ctx(), {
        sessionId: 'sess-sized',
        workspaceRoot: '/tmp/ws',
        runnerBinary: '/opt/ax/runner.js',
        proxyConfig: TEST_PROXY_CONFIG,
        ...extra,
      });
      return (api.creates[0]!.body as Created).spec.containers[0]!;
    };

    const sized = await open({
      runnerSize: {
        cpuMillis: { request: 2000, limit: 4000 },
        memoryMiB: { request: 6144, limit: 8192 },
      },
      env: { AX_INBOX_IDLE_MS: '2100000', AX_TURN_LIMIT_MS: '7200000' },
    });
    expect(sized.resources).toEqual({
      limits: { cpu: '4000m', memory: '8192Mi' },
      requests: { cpu: '2000m', memory: '6144Mi' },
    });
    expect(sized.env).toEqual(
      expect.arrayContaining([
        { name: 'AX_INBOX_IDLE_MS', value: '2100000' },
        { name: 'AX_TURN_LIMIT_MS', value: '7200000' },
      ]),
    );

    // Above the chart max (default 8000m / 16384Mi): clamped, never refused.
    const oversized = await open({
      runnerSize: {
        cpuMillis: { request: 64_000, limit: 128_000 },
        memoryMiB: { request: 200_000, limit: 400_000 },
      },
    });
    expect(oversized.resources).toEqual({
      limits: { cpu: '8000m', memory: '16384Mi' },
      requests: { cpu: '8000m', memory: '16384Mi' },
    });

    // Neither given: today's defaults, and no timing env on the pod.
    const plain = await open({});
    expect(plain.resources).toEqual({
      limits: { cpu: '1', memory: '1Gi' },
      requests: { cpu: '100m', memory: '256Mi' },
    });
    expect(plain.env.map((e) => e.name)).not.toContain('AX_INBOX_IDLE_MS');
  });

  it('renders declared services[] as native sidecars in the created pod spec', async () => {
    const api = makeMockK8sApi();
    api.setReadResponses(readyPod());
    const h = await makeHarness(api);
    await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', h.ctx(), {
      sessionId: 'sess-svc',
      workspaceRoot: '/tmp/ws',
      runnerBinary: '/opt/ax/runner.js',
      proxyConfig: TEST_PROXY_CONFIG,
      services: [
        {
          name: 'postgres',
          image: PINNED_SVC_IMAGE,
          ports: [5432],
          env: { POSTGRES_PASSWORD: 'x' },
          healthcheck: { kind: 'tcp', port: 5432 },
          writablePaths: ['/var/lib/postgresql/data'],
        },
      ],
    });
    const body = api.creates[0]!.body as {
      spec: {
        securityContext?: { fsGroup?: number };
        containers: Array<{ name: string }>;
        initContainers: Array<{ name: string; restartPolicy?: string }>;
      };
    };
    // Runner stays the sole containers[] entry (I1 — services never leak there).
    expect(body.spec.containers).toHaveLength(1);
    expect(body.spec.containers[0]!.name).toBe('runner');
    const sidecar = body.spec.initContainers.find((c) => c.name === 'svc-postgres');
    expect(sidecar).toBeDefined();
    expect(sidecar!.restartPolicy).toBe('Always');
    expect(body.spec.securityContext?.fsGroup).toBe(1000);
  });

  it('scales the readiness budget by service count (I6) — timeout error reflects base + N*coldStart', async () => {
    // The pod never reaches Ready, so waitForPodReady times out. The error
    // message embeds the timeoutMs it was given, which proves the scaled
    // budget (base + serviceCount * perServiceColdStartMs) reached
    // waitForPodReady — not the flat readinessTimeoutMs. We use tiny config
    // values so the timeout fires fast.
    const api = makeMockK8sApi();
    api.setReadResponses({ status: { phase: 'Pending' } }); // never Ready
    const h = await createTestHarness({
      services: NO_IMAGE_VOLUMES,
      plugins: [
        createSessionInmemoryPlugin(),
        createSandboxK8sPlugin({
          api,
          namespace: 'ax-test',
          image: 'ax-next/agent:test',
          hostIpcUrl: TEST_HOST_IPC_URL,
          readinessPollMs: 1,
          readinessTimeoutMs: 10,
          perServiceColdStartMs: 25,
        }),
      ],
    });
    await expect(
      h.bus.call('sandbox:open-session', h.ctx(), {
        sessionId: 'sess-svc-timeout',
        workspaceRoot: '/tmp/ws',
        runnerBinary: '/opt/ax/runner.js',
        proxyConfig: TEST_PROXY_CONFIG,
        services: [
          {
            name: 'a',
            image: PINNED_SVC_IMAGE,
            ports: [5432],
            env: {},
            writablePaths: [],
          },
          {
            name: 'b',
            image: PINNED_SVC_IMAGE,
            ports: [5433],
            env: {},
            writablePaths: [],
          },
        ],
      }),
      // base 10 + 2 services * 25 = 60ms.
    ).rejects.toMatchObject({ message: expect.stringContaining('within 60ms') });
  });

  it('keeps the flat readiness budget for a service-less session (60ms base, no scaling)', async () => {
    const api = makeMockK8sApi();
    api.setReadResponses({ status: { phase: 'Pending' } }); // never Ready
    const h = await createTestHarness({
      plugins: [
        createSessionInmemoryPlugin(),
        createSandboxK8sPlugin({
          api,
          namespace: 'ax-test',
          image: 'ax-next/agent:test',
          hostIpcUrl: TEST_HOST_IPC_URL,
          readinessPollMs: 1,
          readinessTimeoutMs: 60,
          perServiceColdStartMs: 25,
        }),
      ],
    });
    await expect(
      h.bus.call('sandbox:open-session', h.ctx(), {
        sessionId: 'sess-noservices-timeout',
        workspaceRoot: '/tmp/ws',
        runnerBinary: '/opt/ax/runner.js',
        proxyConfig: TEST_PROXY_CONFIG,
      }),
      // no services → flat 60ms, NOT scaled.
    ).rejects.toMatchObject({ message: expect.stringContaining('within 60ms') });
  });

  // TASK-160 — when a declared service sidecar crashes on startup the readiness
  // wait times out; before rolling back, the impl self-diagnoses the failure
  // and throws an enriched PluginError carrying a neutral `diagnosis`.
  it('surfaces a service-sidecar startup failure with the service + offending path (EROFS)', async () => {
    const api = makeMockK8sApi();
    // The pod is stuck Pending because the kafka sidecar crashlooped.
    api.setReadResponses({
      status: {
        phase: 'Pending',
        initContainerStatuses: [
          { name: 'sdk-scaffold', state: { terminated: { exitCode: 0 } } },
          { name: 'svc-kafka', state: { waiting: { reason: 'CrashLoopBackOff' } } },
        ],
      },
    });
    api.setLogResponse(
      'svc-kafka',
      'starting kafka...\nmkdir: cannot create directory /opt/kafka/data: Read-only file system',
    );
    const h = await createTestHarness({
      services: NO_IMAGE_VOLUMES,
      plugins: [
        createSessionInmemoryPlugin(),
        createSandboxK8sPlugin({
          api,
          namespace: 'ax-test',
          image: 'ax-next/agent:test',
          hostIpcUrl: TEST_HOST_IPC_URL,
          readinessPollMs: 1,
          readinessTimeoutMs: 5,
          perServiceColdStartMs: 5,
        }),
      ],
    });
    const err = await h.bus
      .call('sandbox:open-session', h.ctx(), {
        sessionId: 'sess-kafka-erofs',
        workspaceRoot: '/tmp/ws',
        runnerBinary: '/opt/ax/runner.js',
        proxyConfig: TEST_PROXY_CONFIG,
        services: [
          {
            name: 'kafka',
            image: PINNED_SVC_IMAGE,
            ports: [9092],
            env: {},
            writablePaths: [],
          },
        ],
      })
      .then(
        () => {
          throw new Error('expected open-session to reject');
        },
        (e: unknown) => e,
      );
    expect(err).toMatchObject({
      code: 'service-sidecar-failed',
      diagnosis: {
        service: 'kafka',
        path: '/opt/kafka/data',
        reason: 'read-only filesystem',
      },
    });
    // Rollback still happened — the pod was deleted.
    expect(api.deletes.length).toBeGreaterThan(0);
  });

  it('keeps the generic timeout error (no diagnosis) when no sidecar is failing', async () => {
    const api = makeMockK8sApi();
    // Pod never Ready, but the sidecar is merely still initializing — not a
    // crash. No diagnosis should be produced.
    api.setReadResponses({
      status: {
        phase: 'Pending',
        initContainerStatuses: [
          { name: 'svc-kafka', state: { waiting: { reason: 'PodInitializing' } } },
        ],
      },
    });
    const h = await createTestHarness({
      services: NO_IMAGE_VOLUMES,
      plugins: [
        createSessionInmemoryPlugin(),
        createSandboxK8sPlugin({
          api,
          namespace: 'ax-test',
          image: 'ax-next/agent:test',
          hostIpcUrl: TEST_HOST_IPC_URL,
          readinessPollMs: 1,
          readinessTimeoutMs: 5,
          perServiceColdStartMs: 5,
        }),
      ],
    });
    const err = await h.bus
      .call('sandbox:open-session', h.ctx(), {
        sessionId: 'sess-init',
        workspaceRoot: '/tmp/ws',
        runnerBinary: '/opt/ax/runner.js',
        proxyConfig: TEST_PROXY_CONFIG,
        services: [
          {
            name: 'kafka',
            image: PINNED_SVC_IMAGE,
            ports: [9092],
            env: {},
            writablePaths: [],
          },
        ],
      })
      .then(
        () => {
          throw new Error('expected open-session to reject');
        },
        (e: unknown) => e,
      );
    expect(err).toMatchObject({ code: 'pod-readiness-timeout' });
    expect((err as { diagnosis?: unknown }).diagnosis).toBeUndefined();
  });

  // TASK-1275 — containerd gives every folder a service image marks as a volume
  // a writable mount of its own, unsized and invisible to the kubelet, so the
  // pod covers those folders, and it can only cover what it knows. The open
  // reads them first, once per distinct image, and refuses (no session, no pod)
  // when it can't, with the curated `image settings unreadable` diagnosis.
  describe('image volume folders (TASK-1275)', () => {
    const REDIS_IMAGE = 'docker.io/library/redis@sha256:' + 'b'.repeat(64);
    const svc = (name: string, image: string, port: number) => ({
      name,
      image,
      ports: [port],
      env: {},
      writablePaths: [],
    });
    const UNREADABLE = {
      code: 'service-sidecar-failed',
      plugin: '@ax/sandbox-k8s',
      hookName: 'sandbox:open-session',
    };

    async function harness(api: MockK8sApi, imageVolumes?: ServiceHandler) {
      return createTestHarness({
        ...(imageVolumes !== undefined
          ? { services: { 'sandbox:image-volumes': imageVolumes } }
          : {}),
        plugins: [
          createSessionInmemoryPlugin(),
          createSandboxK8sPlugin({
            api,
            namespace: 'ax-test',
            image: 'ax-next/agent:test',
            hostIpcUrl: TEST_HOST_IPC_URL,
            orphanSweepIntervalMs: 0,
            ...FAST_POLL,
          }),
        ],
      });
    }

    /** Opens with `services`; resolves to the rejection, or throws if the open succeeded. */
    async function refusal(
      h: Awaited<ReturnType<typeof harness>>,
      ctx: AgentContext,
      services: unknown[],
    ): Promise<unknown> {
      return h.bus
        .call('sandbox:open-session', ctx, {
          sessionId: 'sess-image-volumes',
          workspaceRoot: '/tmp/ws',
          runnerBinary: '/opt/ax/runner.js',
          proxyConfig: TEST_PROXY_CONFIG,
          services,
        })
        .then(
          () => {
            throw new Error('expected open-session to refuse');
          },
          (e: unknown) => e,
        );
    }

    it('reads each distinct service image once and covers its folders in the created pod', async () => {
      // Review Focus 5: two Postgres sidecars share one read.
      const api = makeMockK8sApi();
      api.setReadResponses(readyPod());
      const imageVolumes = vi.fn(async (_ctx: AgentContext, input: unknown) => ({
        paths:
          (input as { image: string }).image === PINNED_SVC_IMAGE
            ? ['/var/lib/postgresql/data']
            : ['/data'],
      }));
      const h = await harness(api, imageVolumes);
      await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', h.ctx(), {
        sessionId: 'sess-covers',
        workspaceRoot: '/tmp/ws',
        runnerBinary: '/opt/ax/runner.js',
        proxyConfig: TEST_PROXY_CONFIG,
        services: [
          svc('pg-a', PINNED_SVC_IMAGE, 5432),
          svc('pg-b', PINNED_SVC_IMAGE, 5433),
          svc('redis', REDIS_IMAGE, 6379),
        ],
      });
      expect(imageVolumes.mock.calls.map(([, input]) => input)).toEqual([
        { image: PINNED_SVC_IMAGE },
        { image: REDIS_IMAGE },
      ]);
      const body = api.creates[0]!.body as {
        spec: {
          initContainers: Array<{ name: string; volumeMounts?: unknown }>;
          volumes: Array<{ name: string }>;
        };
      };
      const mountsOf = (name: string) =>
        body.spec.initContainers.find((c) => c.name === name)!.volumeMounts;
      expect(mountsOf('svc-pg-a')).toEqual([
        { name: 'svc-pg-a-0', mountPath: '/var/lib/postgresql/data', readOnly: true },
      ]);
      expect(mountsOf('svc-pg-b')).toEqual([
        { name: 'svc-pg-b-0', mountPath: '/var/lib/postgresql/data', readOnly: true },
      ]);
      expect(mountsOf('svc-redis')).toEqual([
        { name: 'svc-redis-0', mountPath: '/data', readOnly: true },
      ]);
      expect(body.spec.volumes).toEqual(
        expect.arrayContaining([{ name: 'svc-redis-0', emptyDir: { sizeLimit: '1Mi' } }]),
      );
      await h.close();
    });

    it("refuses the open before any pod when an image can't be read", async () => {
      // Review Focus 3: Docker Hub rate-limiting the first open after a restart.
      const api = makeMockK8sApi();
      api.setReadResponses(readyPod());
      const hookError = new PluginError({
        code: 'image-volumes-unreadable',
        plugin: '@ax/connectors',
        hookName: 'sandbox:image-volumes',
        message: 'registry rate limit reached',
      });
      const h = await harness(api, async (_ctx, input) => {
        if ((input as { image: string }).image === PINNED_SVC_IMAGE) throw hookError;
        return { paths: [] };
      });
      const calls = vi.spyOn(h.bus, 'call');
      const { ctx, errors } = recordErrorLines(h.ctx());

      const err = await refusal(h, ctx, [
        svc('redis', REDIS_IMAGE, 6379),
        svc('postgres', PINNED_SVC_IMAGE, 5432),
      ]);

      expect(err).toBeInstanceOf(PluginError);
      expect(err).toMatchObject({
        ...UNREADABLE,
        message: "dev service 'postgres': its image's volume folders could not be read",
        diagnosis: { service: 'postgres', reason: 'image settings unreadable' },
      });
      expect((err as Error).cause).toBe(hookError);
      // Nothing exists yet: no session was minted and no pod was created.
      expect(calls.mock.calls.map(([hook]) => hook)).not.toContain('session:create');
      expect(api.creates).toHaveLength(0);
      expect(errors).toContainEqual({
        msg: 'service_image_volumes_failed',
        bindings: { service: 'postgres', image: PINNED_SVC_IMAGE, err: 'registry rate limit reached' },
      });
      await h.close();
    });

    it('names the first service in declaration order, not the first read to fail', async () => {
      const api = makeMockK8sApi();
      api.setReadResponses(readyPod());
      const h = await harness(api, async (_ctx, input) => {
        // The first service's image fails last.
        if ((input as { image: string }).image === PINNED_SVC_IMAGE) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error('registry did not answer in time');
      });

      const err = await refusal(h, h.ctx(), [
        svc('postgres', PINNED_SVC_IMAGE, 5432),
        svc('redis', REDIS_IMAGE, 6379),
      ]);

      expect(err).toMatchObject({
        ...UNREADABLE,
        diagnosis: { service: 'postgres', reason: 'image settings unreadable' },
      });
      expect(api.creates).toHaveLength(0);
      await h.close();
    });

    it.each([
      ['a folder that is not cleaned', { paths: ['/data/'] }],
      ['a relative folder', { paths: ['data'] }],
      ['a kernel folder', { paths: ['/proc/1'] }],
      ['an extra field', { paths: [], cached: true }],
      ['no paths at all', {}],
      ['nothing', null],
    ])("refuses an answer with %s: a provider's answer is checked, not trusted", async (_label, answer) => {
      // The mock registers no `returns` schema, so nothing upstream checked
      // this answer: sandbox-k8s must.
      const api = makeMockK8sApi();
      api.setReadResponses(readyPod());
      const h = await harness(api, async () => answer);
      const { ctx, errors } = recordErrorLines(h.ctx());

      const err = await refusal(h, ctx, [svc('postgres', PINNED_SVC_IMAGE, 5432)]);

      expect(err).toMatchObject({
        ...UNREADABLE,
        diagnosis: { service: 'postgres', reason: 'image settings unreadable' },
      });
      expect(api.creates).toHaveLength(0);
      // The log line is fixed text: nothing from the answer reaches it.
      const line = errors.find((e) => e.msg === 'service_image_volumes_failed');
      expect(line?.bindings).toEqual({
        service: 'postgres',
        image: PINNED_SVC_IMAGE,
        err: 'sandbox:image-volumes answered outside its contract',
      });
      await h.close();
    });

    it('refuses the open when no provider is loaded', async () => {
      const api = makeMockK8sApi();
      api.setReadResponses(readyPod());
      const h = await harness(api);
      const calls = vi.spyOn(h.bus, 'call');
      const { ctx, errors } = recordErrorLines(h.ctx());

      const err = await refusal(h, ctx, [
        svc('redis', REDIS_IMAGE, 6379),
        svc('postgres', PINNED_SVC_IMAGE, 5432),
      ]);

      expect(err).toBeInstanceOf(PluginError);
      expect(err).toMatchObject({
        ...UNREADABLE,
        message: "dev service 'redis': its image's volume folders could not be read",
        diagnosis: { service: 'redis', reason: 'image settings unreadable' },
      });
      expect(calls.mock.calls.map(([hook]) => hook)).not.toContain('session:create');
      expect(api.creates).toHaveLength(0);
      expect(errors).toContainEqual({
        msg: 'service_image_volumes_unavailable',
        bindings: { service: 'redis' },
      });
      await h.close();
    });

    it('does not ask when the session has no dev services', async () => {
      const api = makeMockK8sApi();
      api.setReadResponses(readyPod());
      const imageVolumes = vi.fn(async () => ({ paths: [] }));
      const h = await harness(api, imageVolumes);
      await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', h.ctx(), {
        sessionId: 'sess-no-services',
        workspaceRoot: '/tmp/ws',
        runnerBinary: '/opt/ax/runner.js',
        proxyConfig: TEST_PROXY_CONFIG,
      });
      expect(imageVolumes).not.toHaveBeenCalled();
      expect(api.creates).toHaveLength(1);
      await h.close();
    });
  });

  // filestore-user-files (design §4/§6) — the optionalCall → resolve → realize
  // chain end-to-end: a registered `sandbox:resolve-mounts` resolver yields an
  // nfs mount, and the created pod spec carries the inline nfs volume + subPath
  // mount + AX_USERFILES_ROOT.
  describe('sandbox:resolve-mounts realization', () => {
    const OWNER = {
      userId: 'u1',
      agentId: 'agent-abc',
      agentConfig: {
        displayName: 'A',
        systemPromptAugment: '',
        allowedTools: [],
        mcpConfigIds: [],
        model: 'claude',
        runner: 'claude-sdk',
      },
    };

    async function harnessWithResolver(api: MockK8sApi, mounts: unknown) {
      return createTestHarness({
        services: {
          'sandbox:resolve-mounts': async () => ({ mounts }),
        },
        plugins: [
          createSessionInmemoryPlugin(),
          createSandboxK8sPlugin({
            api,
            namespace: 'ax-test',
            image: 'ax-next/agent:test',
            hostIpcUrl: TEST_HOST_IPC_URL,
            orphanSweepIntervalMs: 0,
            ...FAST_POLL,
          }),
        ],
      });
    }

    it('realizes the resolved nfs mount into the created pod spec', async () => {
      const api = makeMockK8sApi();
      api.setReadResponses(readyPod());
      const h = await harnessWithResolver(api, [
        {
          kind: 'nfs',
          mountPath: '/workspace',
          server: '10.0.0.2',
          exportPath: '/vol1/agents',
          subPath: 'agent-abc',
          readOnly: false,
          role: 'user-files',
        },
      ]);
      await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', h.ctx(), {
        sessionId: 'sess-mount',
        workspaceRoot: '/tmp/ws',
        runnerBinary: '/opt/ax/runner.js',
        proxyConfig: TEST_PROXY_CONFIG,
        owner: OWNER,
      });
      const body = api.creates[0]!.body as {
        spec: {
          containers: Array<{
            env: Array<{ name: string; value: string }>;
            volumeMounts?: Array<{ name: string; mountPath: string; subPath?: string }>;
          }>;
          volumes?: Array<Record<string, unknown>>;
        };
      };
      const vol = (body.spec.volumes ?? []).find((v) => v.name === 'ax-mount-0');
      expect(vol!.nfs).toEqual({ server: '10.0.0.2', path: '/vol1/agents' });
      const mount = (body.spec.containers[0]!.volumeMounts ?? []).find(
        (m) => m.name === 'ax-mount-0',
      );
      expect(mount).toMatchObject({ mountPath: '/workspace', subPath: 'agent-abc' });
      const env = Object.fromEntries(
        body.spec.containers[0]!.env.map((e) => [e.name, e.value]),
      );
      expect(env.AX_USERFILES_ROOT).toBe('/workspace');
      await h.close();
    });

    it('rolls back the session when the resolver throws (no orphaned token)', async () => {
      const api = makeMockK8sApi();
      api.setReadResponses(readyPod());
      const h = await createTestHarness({
        services: {
          'sandbox:resolve-mounts': async () => {
            throw new Error('resolver boom');
          },
        },
        plugins: [
          createSessionInmemoryPlugin(),
          createSandboxK8sPlugin({
            api,
            namespace: 'ax-test',
            image: 'ax-next/agent:test',
            hostIpcUrl: TEST_HOST_IPC_URL,
            orphanSweepIntervalMs: 0,
            ...FAST_POLL,
          }),
        ],
      });
      await expect(
        h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', h.ctx(), {
          sessionId: 'sess-mount-fail',
          workspaceRoot: '/tmp/ws',
          runnerBinary: '/opt/ax/runner.js',
          proxyConfig: TEST_PROXY_CONFIG,
          owner: OWNER,
        }),
      ).rejects.toThrow(/resolver boom/);
      // No pod was created — we threw before createNamespacedPod.
      expect(api.creates).toHaveLength(0);
      await h.close();
    });
  });

  // TASK-992 — the durable /files home is REQUIRED. Every production session is
  // owned (chat-orchestrator always sets `owner`), and an owned session that
  // would come up without a `role: 'user-files'` mount is refused: the session
  // minted before the resolve is rolled back and no pod is created.
  describe('an owned session needs a durable /files home', () => {
    // A real minted id (how @ax/agents mints them), so the resolver gate would
    // accept it: these refusals are about the missing home, never about the id.
    // Distinctive enough to prove the refusal message never echoes it.
    const AGENT_ID = `agt_${randomBytes(16).toString('base64url')}`;
    const OWNER = {
      userId: 'u1',
      agentId: AGENT_ID,
      agentConfig: {
        displayName: 'A',
        systemPromptAugment: '',
        allowedTools: [],
        mcpConfigIds: [],
        model: 'claude',
        runner: 'claude-sdk',
      },
    };
    const NO_RESOLVER_MESSAGE =
      'no durable home for this session: nothing registers sandbox:resolve-mounts, so the agent would have no /files. ' +
      'Configure sandbox.filestore (the k8s preset then loads @ax/workspace-filestore).';
    const NO_HOME_MOUNT_MESSAGE =
      'no durable home for this session: the sandbox:resolve-mounts resolver returned no /files mount for this agent.';

    async function expectRefused(
      services: Record<string, ServiceHandler> | undefined,
      expected: { message: string; resolverLoaded: boolean },
    ): Promise<void> {
      const api = makeMockK8sApi();
      api.setReadResponses(readyPod());
      const createPod = vi.spyOn(api, 'createNamespacedPod');
      const h = await makeHarness(api, services);
      const spy = vi.spyOn(h.bus, 'call');
      const { ctx, errors } = recordErrorLines(h.ctx());

      const err = await h.bus
        .call('sandbox:open-session', ctx, {
          sessionId: 'sess-homeless',
          workspaceRoot: '/tmp/ws',
          runnerBinary: '/opt/ax/runner.js',
          proxyConfig: TEST_PROXY_CONFIG,
          owner: OWNER,
        })
        .then(
          () => {
            throw new Error('expected open-session to refuse');
          },
          (e: unknown) => e,
        );

      expect(err).toBeInstanceOf(PluginError);
      expect(err).toMatchObject({
        code: 'home-unavailable',
        plugin: '@ax/sandbox-k8s',
        hookName: 'sandbox:open-session',
        message: expected.message,
      });
      // Fixed text only: the agentId rides the structured log, never the message.
      expect((err as Error).message).not.toContain(AGENT_ID);
      expect(errors).toContainEqual({
        msg: 'home_unavailable',
        bindings: { agentId: AGENT_ID, resolverLoaded: expected.resolverLoaded },
      });

      // No pod.
      expect(createPod).not.toHaveBeenCalled();
      expect(api.creates).toHaveLength(0);

      // The session minted before the resolve is terminated exactly once, so no
      // live token outlives the refusal.
      const createIndex = spy.mock.calls.findIndex(([hook]) => hook === 'session:create');
      expect(createIndex).toBeGreaterThanOrEqual(0);
      const minted = await (spy.mock.results[createIndex]!.value as Promise<{ sessionId: string }>);
      const terminated = spy.mock.calls
        .filter(([hook]) => hook === 'session:terminate')
        .map(([, , input]) => (input as { sessionId: string }).sessionId);
      expect(terminated).toEqual([minted.sessionId]);
      expect(
        await h.bus.call('session:is-alive', h.ctx(), { sessionId: minted.sessionId }),
      ).toEqual({ alive: false });
      await h.close();
    }

    it('refuses an owned session when no home resolver is registered', async () => {
      await expectRefused(undefined, { message: NO_RESOLVER_MESSAGE, resolverLoaded: false });
    });

    it('refuses an owned session when the resolver yields no user-files mount', async () => {
      // What a resolver answers when the agentId fails its subtree-key gate.
      await expectRefused(
        { 'sandbox:resolve-mounts': async () => ({ mounts: [] }) },
        { message: NO_HOME_MOUNT_MESSAGE, resolverLoaded: true },
      );
    });

    it('refuses when the resolver yields only a mount without role user-files', async () => {
      await expectRefused(
        {
          'sandbox:resolve-mounts': async () => ({
            mounts: [
              {
                kind: 'nfs',
                mountPath: '/files',
                server: 'files.example.invalid',
                exportPath: '/vol1',
                subPath: AGENT_ID,
                readOnly: false,
              },
            ],
          }),
        },
        { message: NO_HOME_MOUNT_MESSAGE, resolverLoaded: true },
      );
    });

    it('refuses when only the memory view resolves (a memory mount is not a home)', async () => {
      // The memory view joins the same mounts array as the home. However the
      // two steps are ordered, it must never count as the agent's /files home.
      await expectRefused(
        {
          'sandbox:memory-mounts': async () => ({
            mounts: [
              {
                kind: 'nfs',
                role: 'memory',
                mountPath: '/memory',
                server: '10.0.0.3',
                exportPath: '/vol1/memory',
                subPath: 'deadbeef/permanent/memory/facts',
                readOnly: true,
              },
            ],
          }),
        },
        { message: NO_RESOLVER_MESSAGE, resolverLoaded: false },
      );
    });

    it('refuses, and still rolls the session back, when the resolver output is malformed', async () => {
      // The output crossed a plugin boundary unchecked; a malformed one must be
      // a refusal with the rollback, not a TypeError that skips it.
      await expectRefused(
        { 'sandbox:resolve-mounts': async () => ({ mounts: 'nope' }) },
        { message: NO_HOME_MOUNT_MESSAGE, resolverLoaded: true },
      );
    });

    it('an ownerless session still opens without a resolver (unchanged)', async () => {
      const api = makeMockK8sApi();
      api.setReadResponses(readyPod());
      const h = await makeHarness(api);
      expect(h.bus.hasService('sandbox:resolve-mounts')).toBe(false);
      const result = await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', h.ctx(), {
        sessionId: 'sess-ownerless',
        workspaceRoot: '/tmp/ws',
        runnerBinary: '/opt/ax/runner.js',
        proxyConfig: TEST_PROXY_CONFIG,
      });
      expect(result.runnerEndpoint).toBe(TEST_HOST_IPC_URL);
      expect(api.creates).toHaveLength(1);
      const body = api.creates[0]!.body as {
        spec: { containers: Array<{ env: Array<{ name: string; value: string }> }> };
      };
      const env = Object.fromEntries(body.spec.containers[0]!.env.map((e) => [e.name, e.value]));
      expect(env.AX_USERFILES_ROOT).toBeUndefined();
      await h.close();
    });
  });

  describe('sandbox:memory-mounts realization', () => {
    const OWNER = {
      userId: 'u1',
      agentId: 'agent-abc',
      agentConfig: {
        displayName: 'A',
        systemPromptAugment: '',
        allowedTools: [],
        mcpConfigIds: [],
        model: 'claude',
        runner: 'claude-sdk',
      },
    };
    const INPUT = {
      sessionId: 'sess-mem',
      workspaceRoot: '/tmp/ws',
      runnerBinary: '/opt/ax/runner.js',
      proxyConfig: TEST_PROXY_CONFIG,
      owner: OWNER,
    };
    const MEMORY_MOUNT = {
      kind: 'nfs',
      role: 'memory',
      mountPath: '/memory',
      server: '10.0.0.3',
      exportPath: '/vol1/memory',
      subPath: 'deadbeef/permanent/memory/facts',
      readOnly: true,
    };

    async function harnessWithMemory(api: MockK8sApi, mounts: unknown) {
      return createTestHarness({
        services: {
          ...USER_FILES_RESOLVER,
          'sandbox:memory-mounts': async () => ({ mounts }),
        },
        plugins: [
          createSessionInmemoryPlugin(),
          createSandboxK8sPlugin({
            api,
            namespace: 'ax-test',
            image: 'ax-next/agent:test',
            hostIpcUrl: TEST_HOST_IPC_URL,
            orphanSweepIntervalMs: 0,
            ...FAST_POLL,
          }),
        ],
      });
    }

    it('realizes the memory mount into the pod spec and stamps AX_MEMORY_ROOT', async () => {
      const api = makeMockK8sApi();
      api.setReadResponses(readyPod());
      const h = await harnessWithMemory(api, [MEMORY_MOUNT]);
      await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', h.ctx(), INPUT);
      const body = api.creates[0]!.body as {
        spec: {
          containers: Array<{
            env: Array<{ name: string; value: string }>;
            volumeMounts?: Array<{ name: string; mountPath: string; readOnly?: boolean }>;
          }>;
          initContainers?: Array<{ name: string }>;
        };
      };
      const runnerMounts = body.spec.containers[0]!.volumeMounts ?? [];
      const mount = runnerMounts.find((m) => m.mountPath === '/memory');
      expect(mount).toMatchObject({ mountPath: '/memory', readOnly: true });
      const env = Object.fromEntries(
        body.spec.containers[0]!.env.map((e) => [e.name, e.value]),
      );
      expect(env.AX_MEMORY_ROOT).toBe('/memory');
      // Only the writable /files home is chowned; the read-only memory view
      // never is (it has nothing for the runner to write).
      const filesVolume = runnerMounts.find((m) => m.mountPath === '/files')!.name;
      expect(
        (body.spec.initContainers ?? []).filter((c) => c.name.endsWith('-chown')).map((c) => c.name),
      ).toEqual([`${filesVolume}-chown`]);
      await h.close();
    });

    // TASK-1091. Memory answers no mount at all to withhold the view from a
    // shared session. That is a decision, not a malformed reply: the pod opens
    // with its /files home and no /memory volume.
    it('a resolver returning zero mounts opens the pod without a /memory volume', async () => {
      const api = makeMockK8sApi();
      api.setReadResponses(readyPod());
      const h = await harnessWithMemory(api, []);
      const spy = vi.spyOn(h.bus, 'call');
      await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', h.ctx(), INPUT);
      expect(api.creates).toHaveLength(1);
      const body = api.creates[0]!.body as {
        spec: {
          containers: Array<{
            env: Array<{ name: string; value: string }>;
            volumeMounts?: Array<{ name: string; mountPath: string }>;
          }>;
          volumes?: Array<{ name: string; nfs?: { server: string; path: string } }>;
        };
      };
      const runner = body.spec.containers[0]!;
      expect((runner.volumeMounts ?? []).map((m) => m.mountPath)).toContain('/files');
      expect((runner.volumeMounts ?? []).map((m) => m.mountPath)).not.toContain('/memory');
      // The /files export is the pod's only NFS volume.
      expect((body.spec.volumes ?? []).flatMap((v) => (v.nfs ? [v.nfs.server] : []))).toEqual([
        'files.example.invalid',
      ]);
      const env = Object.fromEntries(runner.env.map((e) => [e.name, e.value]));
      expect(env.AX_USERFILES_ROOT).toBe('/files');
      expect('AX_MEMORY_ROOT' in env).toBe(false);
      // Nothing rolled the session back.
      expect(spy.mock.calls.some(([hook]) => hook === 'session:terminate')).toBe(false);
      await h.close();
    });

    it('a resolver failure terminates the session and aborts pod creation', async () => {
      const api = makeMockK8sApi();
      api.setReadResponses(readyPod());
      const h = await createTestHarness({
        services: {
          ...USER_FILES_RESOLVER,
          'sandbox:memory-mounts': async () => {
            throw new Error('memory resolver boom');
          },
        },
        plugins: [
          createSessionInmemoryPlugin(),
          createSandboxK8sPlugin({
            api,
            namespace: 'ax-test',
            image: 'ax-next/agent:test',
            hostIpcUrl: TEST_HOST_IPC_URL,
            orphanSweepIntervalMs: 0,
            ...FAST_POLL,
          }),
        ],
      });
      const spy = vi.spyOn(h.bus, 'call');
      await expect(
        h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', h.ctx(), INPUT),
      ).rejects.toThrow(/memory resolver boom/);
      expect(api.creates).toHaveLength(0);
      expect(
        spy.mock.calls.some(
          ([hook, , input]) =>
            hook === 'session:terminate' &&
            (input as { sessionId?: string }).sessionId === 'sess-mem',
        ),
      ).toBe(true);
      const alive = await h.bus.call<unknown, { alive: boolean }>(
        'session:is-alive',
        h.ctx(),
        { sessionId: 'sess-mem' },
      );
      expect(alive.alive).toBe(false);
      await h.close();
    });

    it.each([
      ['two mounts', [MEMORY_MOUNT, MEMORY_MOUNT]],
      // Not zero mounts: only an empty list withholds the view.
      ['a null entry alone', [null]],
      ['a hole alone', new Array(1)],
      ['mounts not an array', { mounts: 'nope' }],
      ['mounts null', null],
      ['mounts undefined', undefined],
      ['a writable mount', [{ ...MEMORY_MOUNT, readOnly: false }]],
      ['readOnly the string "false"', [{ ...MEMORY_MOUNT, readOnly: 'false' }]],
      ['a missing role', [((m) => { const { role: _r, ...rest } = m; return rest; })(MEMORY_MOUNT)]],
      ['the user-files role', [{ ...MEMORY_MOUNT, role: 'user-files' }]],
      ['a non-/memory mountPath', [{ ...MEMORY_MOUNT, mountPath: '/mem' }]],
      ['a missing server', [{ ...MEMORY_MOUNT, server: '' }]],
      ['a non-nfs mount', [{ kind: 'localDir', mountPath: '/memory', hostPath: '/x', readOnly: true, role: 'memory' }]],
    ])('a malformed resolver output (%s) aborts pod creation and terminates the session', async (_l, resolved) => {
      const api = makeMockK8sApi();
      api.setReadResponses(readyPod());
      const h = await createTestHarness({
        services: {
          ...USER_FILES_RESOLVER,
          'sandbox:memory-mounts': async () =>
            Array.isArray(resolved) ? { mounts: resolved } : resolved,
        },
        plugins: [
          createSessionInmemoryPlugin(),
          createSandboxK8sPlugin({
            api,
            namespace: 'ax-test',
            image: 'ax-next/agent:test',
            hostIpcUrl: TEST_HOST_IPC_URL,
            orphanSweepIntervalMs: 0,
            ...FAST_POLL,
          }),
        ],
      });
      const spy = vi.spyOn(h.bus, 'call');
      // Refused by the memory-mount check itself, not by an earlier gate (the
      // durable-home refusal would also reject, and mask the row).
      await expect(
        h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', h.ctx(), INPUT),
      ).rejects.toMatchObject({ code: 'invalid-return' });
      expect(api.creates).toHaveLength(0);
      expect(
        spy.mock.calls.some(
          ([hook, , input]) =>
            hook === 'session:terminate' &&
            (input as { sessionId?: string }).sessionId === 'sess-mem',
        ),
      ).toBe(true);
      await h.close();
    });
  });
});
