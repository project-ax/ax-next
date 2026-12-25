import { SERVICE_RESTART_ALLOWED_TOOLS } from '@ax/chat-orchestrator';
import { HookBus, makeAgentContext, type ToolDescriptor } from '@ax/core';
import { DISPATCHER_DEPENDENCIES } from '@ax/ipc-core';
import { REQUEST_CONNECTOR_DESCRIPTOR } from '@ax/skill-broker';
import { ARTIFACT_PUBLISH_DESCRIPTOR, SHOW_VISUAL_DESCRIPTOR } from '@ax/tool-artifact-publish';
import { CONNECTOR_PROPOSE_DESCRIPTOR } from '@ax/tool-connector-propose';
// Derived, not copied: the assertions below check that the preset applies THE
// DEFAULT. A literal makes a deliberate model-policy change look like a broken
// preset.
import { DEFAULT_TITLE_MODEL } from '@ax/conversation-titles';
import { createRoutinesPlugin } from '@ax/routines';
import { createSkillsPlugin } from '@ax/skills';
import { SKILL_PROPOSE_DESCRIPTOR } from '@ax/tool-skill-propose';
import { WEB_EXTRACT_DESCRIPTOR, WEB_SEARCH_DESCRIPTOR } from '@ax/web-tools';
import { describe, expect, it, vi } from 'vitest';
import * as builtinSkillsModule from '../builtin-skills/index.js';
import {
  createK8sPlugins,
  loadK8sConfigFromEnv,
  type K8sPresetConfig,
} from '../index.js';

// The real plugin, watched: what the preset sets on it can't be read back off it.
vi.mock('@ax/skills', { spy: true });
vi.mock('@ax/routines', { spy: true });

// ---------------------------------------------------------------------------
// Wiring smoke test for @ax/preset-k8s.
//
// This is a STATIC analysis of the plugin manifests — we never call init()
// on any of the plugins, so postgres / k8s / Anthropic don't have to exist.
// What we're catching:
//
//   1. The preset returns a non-empty plugin list.
//   2. Every service hook is registered by EXACTLY one plugin (Invariant 4:
//      one source of truth — duplicate registrants would throw at bootstrap
//      anyway, but failing fast in a unit test is cheaper).
//   3. Every `calls` entry is satisfied by some plugin's `registers` (no
//      `no-service` errors at boot).
//
// What this DOESN'T catch:
//   - Subscriber-side wiring issues.
//   - Real connectivity (pg, k8s, anthropic).
//   - Hook payload shape mismatches.
//
// Real end-to-end exercise lives in Task 20's CI acceptance test (postgres
// testcontainer + mocked k8s).
//
// Dynamic-hook caveat: a few plugins (ipc-http, tool-dispatcher, the host
// tool plugins) register hooks dynamically at runtime — `tool:execute:${name}`
// service hooks aren't enumerable until tool descriptors get registered. That's why those hooks are NOT in any
// manifest's `calls` list either: callers look them up via
// `bus.hasService()` rather than declaring them statically. So the
// "calls satisfied by registers" check is bounded to the static surface,
// which is the right scope for this test.
// ---------------------------------------------------------------------------

const stubConfig: K8sPresetConfig = {
  database: { connectionString: 'postgres://stub:5432/stub' },
  eventbus: { connectionString: 'postgres://stub:5432/stub' },
  session: { connectionString: 'postgres://stub:5432/stub' },
  blob: { backend: 'fs', root: '/tmp/preset-k8s-stub/blobs' },
  sandbox: { namespace: 'ax-next', image: 'ax-next/agent:stub' },
  ipc: { hostIpcUrl: 'http://ax-next-host.ax-next.svc.cluster.local:80' },
  // Override the runner binary so resolution doesn't depend on whether
  // @ax/agent-claude-sdk-runner has been built. The chat-orchestrator
  // plugin doesn't validate this string at factory time — only at first
  // sandbox:open-session call — so any non-empty string is fine here.
  chat: { runnerBinaries: { 'claude-sdk': '/tmp/stub-runner.js' } },
  http: {
    host: '127.0.0.1',
    // Static-analysis only: createK8sPlugins doesn't actually call .listen()
    // here, so port 0 is fine — but the assembled plugin's manifest is what
    // these tests scan, not its bound port.
    port: 0,
    // 32-byte hex-encoded zero key — only the length matters for the
    // factory; nothing tries to verify a signature in these tests.
    cookieKey: '0'.repeat(64),
    allowedOrigins: [],
  },
  // auth-better is DB-driven — no providers config at boot. Leave the
  // auth field unset (or empty) and the preset hands an empty config to
  // createAuthBetterPlugin; the operator adds providers via the admin UI
  // after walking the onboarding wizard.
};

describe('@ax/preset-k8s wiring', () => {
  it('selects Agent Sandbox without adding a second hook registrant', () => {
    const plugins = createK8sPlugins({ ...stubConfig, sandbox: { ...stubConfig.sandbox,
      backend: 'agent-sandbox', agentSandboxApiVersion: 'v1alpha1' } });
    expect(plugins.filter((plugin) => plugin.manifest.registers.includes('sandbox:open-session'))).toHaveLength(1);
    expect(() => createK8sPlugins({ ...stubConfig, sandbox: { ...stubConfig.sandbox,
      backend: 'agent-sandbox', runtimeClassName: '' } })).toThrow(/agent-sandbox requires/);
  });
  describe('the app shell may frame the artifact content origin (and nothing else)', () => {
    const SHELL =
      '<html><head><meta http-equiv="Content-Security-Policy" content="frame-src \'none\'" /></head></html>';
    /** Boot the preset's @ax/static-files against a one-file dir; return the served shell. */
    async function servedShell(contentOrigin: K8sPresetConfig['contentOrigin'], shell = SHELL): Promise<string> {
      const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
      const { tmpdir } = await import('node:os');
      const { join } = await import('node:path');
      const dir = await mkdtemp(join(tmpdir(), 'ax-shell-'));
      try {
        await writeFile(join(dir, 'index.html'), shell);
        const plugins = createK8sPlugins({
          ...stubConfig,
          staticFiles: { dir },
          ...(contentOrigin !== undefined ? { contentOrigin } : {}),
        });
        const plugin = plugins.find((p) => p.manifest.name === '@ax/static-files');
        expect(plugin).toBeDefined();
        let handler: ((req: unknown, res: unknown) => Promise<void>) | undefined;
        const bus = {
          call: async (_hook: string, _ctx: unknown, input: { handler: typeof handler }) => {
            handler = input.handler;
            return { unregister() {} };
          },
        };
        await plugin!.init({ bus } as never);
        let body = '';
        const res = {
          status() { return res; },
          header() { return res; },
          body(buf: Buffer) { body = buf.toString('utf8'); },
          end() {},
          json() {},
        };
        await handler!({ path: '/agents/a', headers: {}, params: { '*': '/agents/a' } }, res);
        return body;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }

    it("widens frame-src to the public content origin's /v/ route only", async () => {
      expect(
        await servedShell({
          host: '0.0.0.0',
          port: 9091,
          publicOrigin: 'https://ax-usercontent.example.net',
          frameAncestors: ['https://admin.ax-next.example'],
        }),
      ).toBe(
        '<html><head><meta http-equiv="Content-Security-Policy" content="frame-src https://ax-usercontent.example.net/v/" /></head></html>',
      );
    });

    // R31: the rewrite matches the meta byte for byte, so prove it against the
    // shell channel-web actually ships, not a copy of it in this test.
    it('widens the REAL channel-web index.html', async () => {
      const { readFile } = await import('node:fs/promises');
      const { fileURLToPath } = await import('node:url');
      const real = await readFile(
        fileURLToPath(new URL('../../../../packages/channel-web/index.html', import.meta.url)),
        'utf8',
      );
      expect(real).toContain(`content="frame-src 'none'"`);
      const served = await servedShell(
        {
          host: '0.0.0.0',
          port: 9091,
          publicOrigin: 'https://ax-usercontent.example.net',
          frameAncestors: ['https://admin.ax-next.example'],
        },
        real,
      );
      expect(served).toContain('content="frame-src https://ax-usercontent.example.net/v/"');
      expect(served).not.toContain("'none'");
    });

    it("keeps frame-src 'none' with no content origin, or none with a public URL", async () => {
      expect(await servedShell(undefined)).toBe(SHELL);
      expect(await servedShell({ host: '127.0.0.1', port: 0, frameAncestors: [] })).toBe(SHELL);
    });
  });

  it('returns a non-empty plugin array', () => {
    const plugins = createK8sPlugins(stubConfig);
    expect(plugins.length).toBeGreaterThan(0);
  });

  it('every required service hook has exactly one registrant', () => {
    const plugins = createK8sPlugins(stubConfig);
    const registrations = new Map<string, string[]>();
    for (const p of plugins) {
      for (const hook of p.manifest.registers) {
        const owners = registrations.get(hook) ?? [];
        owners.push(p.manifest.name);
        registrations.set(hook, owners);
      }
    }
    const duplicates = [...registrations.entries()].filter(
      ([, owners]) => owners.length > 1,
    );
    expect(duplicates).toEqual([]);
  });

  it('every "calls" entry is satisfied by some plugin\'s "registers"', () => {
    const plugins = createK8sPlugins(stubConfig);
    const allRegistered = new Set<string>(
      plugins.flatMap((p) => p.manifest.registers),
    );
    const allCalls = new Set<string>(plugins.flatMap((p) => p.manifest.calls));
    const unsatisfied = [...allCalls].filter((c) => !allRegistered.has(c));
    expect(unsatisfied).toEqual([]);
  });

  // The call graph bootstrap builds (required `calls` plus every
  // `optionalCalls` entry whose producer is loaded) must stay acyclic. Slice 5:
  // @ax/mcp-oauth's boot marker sweep added an optional edge to @ax/connectors
  // (`connectors:live-ids`); connectors never calls mcp-oauth, so mcp-oauth
  // initializes after it and the edge closes no cycle.
  it('the plugin call graph (calls + present optionalCalls) has no cycle; mcp-oauth depends on connectors', () => {
    const plugins = createK8sPlugins(stubConfig);
    const producer = new Map<string, string>();
    for (const p of plugins) for (const h of p.manifest.registers) producer.set(h, p.manifest.name);
    const edges = new Map<string, Set<string>>();
    for (const p of plugins) {
      const out = new Set<string>();
      const hooks = [...p.manifest.calls, ...(p.manifest.optionalCalls ?? []).map((c) => c.hook)];
      for (const h of hooks) {
        const to = producer.get(h);
        if (to !== undefined && to !== p.manifest.name) out.add(to);
      }
      edges.set(p.manifest.name, out);
    }
    const state = new Map<string, 'visiting' | 'done'>();
    const cycles: string[] = [];
    const visit = (n: string, trail: string[]): void => {
      if (state.get(n) === 'done') return;
      if (state.get(n) === 'visiting') {
        cycles.push([...trail.slice(trail.indexOf(n)), n].join(' -> '));
        return;
      }
      state.set(n, 'visiting');
      for (const m of edges.get(n) ?? []) visit(m, [...trail, n]);
      state.set(n, 'done');
    };
    for (const n of edges.keys()) visit(n, []);
    expect(cycles).toEqual([]);
    expect(edges.get('@ax/mcp-oauth')?.has('@ax/connectors')).toBe(true);
    expect(edges.get('@ax/connectors')?.has('@ax/mcp-oauth')).toBe(false);
  });

  // TASK-149: the TCP-Service credential-proxy posture assembles without error
  // when both the port AND a non-empty advertised endpoint are present.
  it('createK8sPlugins assembles the TCP credential-proxy when tcpPort + advertisedEndpoint are set', () => {
    const plugins = createK8sPlugins({
      ...stubConfig,
      credentialProxy: {
        tcpPort: 8888,
        advertisedEndpoint: 'tcp://ax-next-proxy.ax-next.svc.cluster.local:8888',
      },
    });
    expect(plugins.length).toBeGreaterThan(0);
  });

  // Regression (codex P2/P3): a TCP port with a missing OR empty advertised
  // endpoint must throw, not silently advertise the undialable bind address.
  it('createK8sPlugins throws when tcpPort is set without an advertised endpoint', () => {
    expect(() =>
      createK8sPlugins({ ...stubConfig, credentialProxy: { tcpPort: 8888 } }),
    ).toThrow(/advertisedEndpoint/i);
  });

  it('createK8sPlugins throws when tcpPort is set with an EMPTY advertised endpoint (codex P3)', () => {
    expect(() =>
      createK8sPlugins({
        ...stubConfig,
        credentialProxy: { tcpPort: 8888, advertisedEndpoint: '' },
      }),
    ).toThrow(/advertisedEndpoint/i);
  });

  // The two invariant checks above run with the default `stubConfig`, which
  // doesn't enable titles. The conditional title plugins introduce a new
  // `llm:call:anthropic` registrant + matching subscriber call, so they need
  // their own pair of invariant checks — a future refactor that drops
  // `createLlmAnthropicPlugin()` from the conditional block would otherwise
  // pass the default-config tests but break the kernel's topo-sort at boot.
  it('every required service hook has exactly one registrant (titles enabled)', () => {
    const plugins = createK8sPlugins({
      ...stubConfig,
      titles: { model: DEFAULT_TITLE_MODEL },
    });
    const registrations = new Map<string, string[]>();
    for (const p of plugins) {
      for (const hook of p.manifest.registers) {
        const owners = registrations.get(hook) ?? [];
        owners.push(p.manifest.name);
        registrations.set(hook, owners);
      }
    }
    const duplicates = [...registrations.entries()].filter(
      ([, owners]) => owners.length > 1,
    );
    expect(duplicates).toEqual([]);
  });

  it('every "calls" entry is satisfied by some plugin\'s "registers" (titles enabled)', () => {
    const plugins = createK8sPlugins({
      ...stubConfig,
      titles: { model: DEFAULT_TITLE_MODEL },
    });
    const allRegistered = new Set<string>(
      plugins.flatMap((p) => p.manifest.registers),
    );
    const allCalls = new Set<string>(plugins.flatMap((p) => p.manifest.calls));
    const unsatisfied = [...allCalls].filter((c) => !allRegistered.has(c));
    expect(unsatisfied).toEqual([]);
  });

  it('contains the expected production plugin set', () => {
    // Sanity check the preset hasn't silently dropped a plugin during a
    // refactor — this is the canary that says "k8s mode means THIS list."
    // If we add or remove a plugin from the preset, this list updates and
    // a reviewer sees the diff in PR.
    const plugins = createK8sPlugins(stubConfig);
    const names = plugins.map((p) => p.manifest.name).sort();
    expect(names).toEqual(
      [
        '@ax/admin-settings-routes',
        '@ax/agent-activity',
        '@ax/agents',
        '@ax/attachments',
        '@ax/audit-log',
        '@ax/auth-better',
        '@ax/blob-store-fs',
        '@ax/branding',
        '@ax/apps-bridge',
        '@ax/channel-slack',
        '@ax/channel-web',
        '@ax/chat-orchestrator',
        '@ax/connector-directory',
        '@ax/connectors',
        '@ax/conversation-titles',
        '@ax/conversations',
        '@ax/credential-proxy',
        '@ax/credentials',
        '@ax/credentials-store-db',
        '@ax/database-postgres',
        '@ax/decisions',
        '@ax/eventbus-postgres',
        '@ax/host-grants',
        '@ax/http-server',
        '@ax/ipc-http',
        '@ax/llm-anthropic',
        '@ax/llm-openrouter',
        '@ax/mcp-client',
        '@ax/mcp-oauth',
        '@ax/memory-facts-postgres',
        '@ax/model-policy',
        '@ax/onboarding',
        '@ax/preset-k8s/retire-strata-index',
        '@ax/routines',
        '@ax/routines-admin-routes',
        '@ax/sandbox-k8s',
        '@ax/session-postgres',
        '@ax/skill-broker',
        '@ax/skills',
        '@ax/step-summaries',
        '@ax/storage-postgres',
        '@ax/teams',
        '@ax/tool-artifact-publish',
        '@ax/tool-dispatcher',
        '@ax/tool-policy',
        '@ax/usage-limits',
        '@ax/disk-quota',
        '@ax/blob-gc',
        '@ax/validator-identity',
        '@ax/validator-service',
        '@ax/validator-skill',
      ].sort(),
    );
  });

  it('loads @ax/validator-service and registers services:validate (TASK-150)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const vs = plugins.find((p) => p.manifest.name === '@ax/validator-service');
    expect(vs).toBeDefined();
    expect(vs!.manifest.registers).toEqual(['services:validate']);
  });

  it('loads @ax/memory-facts-postgres and registers all EIGHT facts hooks (TASK-423, TASK-630, TASK-634)', () => {
    // Invariant 3, and the window this card closes: before TASK-423 the
    // preset loaded NO facts engine, so `memory:facts:*` was unreachable in
    // production no matter what the CLI did. The assertion that matters is
    // the config used here — `stubConfig` sets NO `hostLlmTools`, so this
    // goes red the moment someone moves the push inside that gate (where the
    // web-tools bundle correctly lives, because it needs an Anthropic
    // key; a facts engine has no LLM dependency).
    //
    // All eight hooks are listed by name on purpose, the same way
    // packages/cli/src/__tests__/memory-facts-wiring.test.ts lists them: a
    // hook that exists only in its own package's contract test is exactly the
    // half-wired shape this pins against, and `toEqual` means the NEXT hook
    // someone adds has to be added here too rather than quietly not being.
    // (TASK-630 added the seventh, `memory:facts:reinstate`, which is exactly
    // how that played out, and TASK-634 the eighth, `memory:facts:revert`.)
    const plugins = createK8sPlugins(stubConfig);
    const facts = plugins.find(
      (p) => p.manifest.name === '@ax/memory-facts-postgres',
    );
    expect(facts, 'preset loads @ax/memory-facts-postgres').toBeDefined();
    expect(facts!.manifest.registers).toEqual([
      'memory:facts:record',
      'memory:facts:recall',
      'memory:facts:scan',
      'memory:facts:supersede',
      'memory:facts:reinstate',
      'memory:facts:revert',
      'memory:facts:clear',
      'memory:facts:reindex',
    ]);
    // It borrows the shared Kysely rather than owning a pool, so the push has
    // to land somewhere `database:get-instance` has a registrant. The generic
    // "every call is satisfied" test above covers the whole list; this states
    // the dependency locally so a future move of the push reads as a real
    // constraint and not a style preference.
    expect(facts!.manifest.calls).toEqual(['database:get-instance']);
    expect(
      plugins.some((p) => p.manifest.registers.includes('database:get-instance')),
      'something in the preset registers database:get-instance',
    ).toBe(true);
  });

  it('loads @ax/tool-policy with consent and policy hooks', () => {
    // Invariant 3, same PR: the plugin is registered in the preset the day it
    // lands, even though its two consumers (TASK-225's tool:pre-call
    // subscriber and TASK-235's permissions rail) are not built yet.
    const plugins = createK8sPlugins(stubConfig);
    const tp = plugins.find((p) => p.manifest.name === '@ax/tool-policy');
    expect(tp).toBeDefined();
    expect(tp!.manifest.registers).toEqual([
      'tool-policy:get-routine-consent',
      'tool-policy:grant-routine-consent',
      'tool-policy:revoke-routine-consent',
      'tool-policy:evaluate',
      'tool-policy:list-capabilities',
      // TASK-330. Its caller is @ax/web-tools' `web_extract` executor, which
      // this preset loads with the host-LLM-tools bundle — asserted below so
      // the hook cannot sit here registered by somebody and called by nobody,
      // which is what `decisions:executed` did before TASK-279 deleted it.
      'egress-allowlist:remember',
      // TASK-406 — the read + revoke half. Their caller is @ax/channel-web's
      // Settings "Remembered sites" panel, asserted below for the same reason:
      // a list hook nobody calls is a leak with no benefit, and a revoke hook
      // nobody calls means the grant still cannot be taken back.
      'egress-allowlist:list',
      'egress-allowlist:revoke',
      // TASK-736 (connectors rail slice 3) — the per-tool verdict store.
      // `list-agent-overrides` is called here by @ax/chat-orchestrator at
      // session open (asserted below). The four write/read hooks are the
      // epic's deliberately sequenced window: their callers are the
      // connector-editor defaults (TASK-737), the abilities route (TASK-738)
      // and the details view (TASK-742). Until then they are inert — they can
      // only ever TIGHTEN a verdict, so an uncalled one grants nothing.
      'tool-policy:set-connector-defaults',
      'tool-policy:get-connector-defaults',
      'tool-policy:set-agent-override',
      'tool-policy:list-agent-overrides',
      'tool-policy:snapshot-connector-for-agent',
      // TASK-758 — called by @ax/connectors before it commits an edit that
      // points a kept-name server at a new endpoint.
      'tool-policy:reset-tool-namespaces',
      // TASK-809 — called by @ax/connectors on every upsert and once at boot:
      // an OAuth server's namespace has no connector ceiling (`agent`).
      'tool-policy:set-ceiling-sources',
    ]);
    // The rule table is still in-repo and still consulted with no I/O. What
    // needs storage is the per-person egress allowlist, and a deployment
    // WITHOUT a database can still enforce the table — it just cannot remember
    // anything, which is the safe direction. Hence optional, not required.
    expect(tp!.manifest.calls).toEqual([]);
    expect(tp!.manifest.optionalCalls?.map((c) => c.hook)).toEqual([
      'database:get-instance',
    ]);
    // TASK-736: purges. `agents:deleted` is fired by @ax/agents and
    // `connectors:deleted` by @ax/connectors — both loaded by this preset.
    // TASK-752: `connectors:tool-namespaces-changed` (also @ax/connectors)
    // moves/purges verdicts when a connector's MCP server is renamed/removed.
    expect(tp!.manifest.subscribes).toEqual([
      'agents:deleted',
      'connectors:deleted',
      'connectors:tool-namespaces-changed',
    ]);
    const names = plugins.map((p) => p.manifest.name);
    expect(names).toContain('@ax/agents');
    expect(names).toContain('@ax/connectors');
  });

  it('gives tool-policy:list-agent-overrides a caller — @ax/chat-orchestrator (TASK-736)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const orch = plugins.find((p) => p.manifest.name === '@ax/chat-orchestrator');
    expect(orch).toBeDefined();
    expect(orch!.manifest.optionalCalls?.map((c) => c.hook)).toContain(
      'tool-policy:list-agent-overrides',
    );
  });

  it('gives egress-allowlist:remember a caller — @ax/web-tools (TASK-330)', () => {
    // The rule this preset's suite states in so many words: every hook
    // registered here has a caller here. `web_extract`'s executor is that
    // caller, and it is what turns one approval into silence for that host.
    const plugins = createK8sPlugins({ ...stubConfig, hostLlmTools: true });
    const wt = plugins.find((p) => p.manifest.name === '@ax/web-tools');
    expect(wt).toBeDefined();
    expect(wt!.manifest.optionalCalls?.map((c) => c.hook)).toContain(
      'egress-allowlist:remember',
    );
  });

  it('gives egress-allowlist:list + :revoke a caller — @ax/channel-web (TASK-406)', () => {
    // #574 shipped `remember` with no way to see or take back what it wrote.
    // The window the half-wired policy cares about closes HERE: the hooks and
    // the Settings panel that calls them land in one PR, in a preset that
    // loads both plugins. If this assertion ever has to be deleted, the panel
    // went with it — do not delete one and keep the other.
    const plugins = createK8sPlugins(stubConfig);
    const cw = plugins.find((p) => p.manifest.name === '@ax/channel-web');
    expect(cw).toBeDefined();
    const hooks = cw!.manifest.optionalCalls?.map((c) => c.hook) ?? [];
    expect(hooks).toContain('egress-allowlist:list');
    expect(hooks).toContain('egress-allowlist:revoke');
  });

  it('passes the operator egress allowlist through to @ax/tool-policy (TASK-330)', () => {
    // Without this the `globalEgressHosts` option would be reachable only from
    // tests — infrastructure with no production caller, which is exactly what
    // the half-wired policy forbids. Asserted by BEHAVIOUR rather than by
    // reading the option back off the plugin, because the option is closed
    // over and the manifest does not carry it.
    const baseEnv: NodeJS.ProcessEnv = {
      DATABASE_URL: 'postgres://u:p@db:5432/ax_next',
      AX_K8S_HOST_IPC_URL: 'http://ax-next-host.ax-next.svc:80',
      AX_BLOB_FS_ROOT: '/var/lib/ax-next/workspaces/blobs',
      AX_FILESTORE_SERVER: '10.9.8.7',
      AX_FILESTORE_EXPORT_PATH: '/vol1',
      AX_HTTP_HOST: '0.0.0.0',
      AX_HTTP_PORT: '9090',
      AX_HTTP_COOKIE_KEY: '0'.repeat(64),
      AX_CONTENT_ORIGIN: 'http://127.0.0.1:9091',
      AX_CONTENT_PORT: '0',
      AX_CONTENT_FRAME_ANCESTORS: 'http://localhost:9090',
      AX_HTTP_ALLOWED_ORIGINS: '',
    };
    const seeded = loadK8sConfigFromEnv({
      ...baseEnv,
      AX_WEB_EXTRACT_ALLOWED_HOSTS: ' docs.example.com , ,intranet.example.com ',
    });
    expect(seeded.webExtractAllowedHosts).toEqual([
      'docs.example.com',
      'intranet.example.com',
    ]);
    // Unset means nobody is pre-approved — the intended default, and safe only
    // because a miss holds rather than refuses.
    expect(loadK8sConfigFromEnv({ ...baseEnv }).webExtractAllowedHosts).toBeUndefined();
    // And an empty / whitespace-only value is the same as unset, not a list
    // containing one blank host.
    expect(
      loadK8sConfigFromEnv({ ...baseEnv, AX_WEB_EXTRACT_ALLOWED_HOSTS: '  ,  ' })
        .webExtractAllowedHosts,
    ).toBeUndefined();
  });

  it('loads @ax/decisions with routine authorization hooks', () => {
    const plugins = createK8sPlugins(stubConfig);
    const d = plugins.find((p) => p.manifest.name === '@ax/decisions');
    expect(d).toBeDefined();
    expect(d!.manifest.registers).toEqual([
      'decisions:list',
      // TASK-972: bounded authoritative outcomes in the originating conversation.
      'decisions:recent-for-conversation',
      // TASK-266: the workspace rail's counter, in ONE read. Its caller is
      // @ax/channel-web's rail route, in this preset, which is what keeps this
      // list honest — every hook in it has a caller here.
      'decisions:count',
      'decisions:get',
      // Retain the existing receipt service. Tasks' originating-thread history
      // now reads decisions:recent-for-conversation above.
      'decisions:recent-receipts-for-agent',
      'decisions:approve',
      'decisions:authorize-routine-call',
      'decisions:settle-routine-call',
      'decisions:reject-unstarted-routine-call',
      'decisions:dismiss',
      'decisions:undo',
      // TASK-226: expires what nobody answered, and runs an irreversible
      // rule's deferred replay once the undo window has closed.
      'decisions:sweep',
    ]);
    // The half-wired window TASK-224 opened on `tool-policy:evaluate` closes
    // here: this is its production caller.
    //
    // `tool:execute:<name>` is deliberately NOT in `calls`. TASK-226's host
    // replay reaches it through the documented dynamic-service-hook exception
    // — the hook name depends on the recorded call, so no manifest can name it
    // — exactly as `tool.execute-host` does.
    expect(d!.manifest.calls).toEqual(['database:get-instance', 'tool-policy:evaluate']);
    expect(d!.manifest.calls).not.toContain('tool:execute:request_connector');
    // `agents:deleted` (TASK-718): a deleted agent's decisions go with it. The
    // gate is still the only `tool:pre-call` subscriber.
    expect(d!.manifest.subscribes).toEqual(['tool:pre-call', 'agents:deleted']);

    // TASK-227 (AW-6). Both OPTIONAL, and the distinction is load-bearing in
    // both directions: a host with no conversations store treats every held
    // call as unattended (the fail-safe), and a host with no session store
    // simply does not deliver — the standing authorisation on the row still
    // gets picked up on the agent's next run. Declaring either as a hard
    // `call` would make @ax/decisions unloadable in a preset perfectly capable
    // of running it.
    expect(d!.manifest.optionalCalls?.map((oc) => oc.hook)).toEqual([
      'agents:can-manage-routines',
      'tool-policy:get-routine-consent',
      'tool-policy:grant-routine-consent',
      // TASK-744 — names a held connector tool's connector.
      'connectors:tool-labels',
      // TASK-1046 — the host makes an approved connector call when no live
      // agent is there to make it. Named, unlike `tool:execute:<name>`.
      'connectors:call-tool',
      'conversations:get-metadata',
      'session:queue-work',
    ]);
  });

  it('gives connectors:call-tool a caller and loads its producer — @ax/decisions + @ax/mcp-client (TASK-1046)', () => {
    // An optional call never fails a boot, and that is exactly why this
    // assertion has to exist: if @ax/mcp-client stopped registering the hook
    // here, every unattended connector approval would quietly go back to
    // parking (`approved-pending-agent`) and Allow would do nothing again —
    // the bug TASK-1046 fixes — with nothing failing.
    const plugins = createK8sPlugins(stubConfig);
    const d = plugins.find((p) => p.manifest.name === '@ax/decisions');
    expect(d!.manifest.optionalCalls?.map((oc) => oc.hook)).toContain('connectors:call-tool');
    const registered = new Set(plugins.flatMap((p) => p.manifest.registers));
    expect(registered.has('connectors:call-tool')).toBe(true);
  });

  it('loads the producers @ax/decisions reads attendance and delivers through (TASK-227)', () => {
    // `optionalCalls` never fails a boot, which is exactly why this assertion
    // has to exist: if @ax/conversations or @ax/session-postgres stopped being
    // loaded here, every decision would silently become unattended and no
    // approval would ever reach a warm agent — with nothing failing.
    const plugins = createK8sPlugins(stubConfig);
    const registered = new Set(plugins.flatMap((p) => p.manifest.registers));
    expect(registered.has('conversations:get-metadata')).toBe(true);
    expect(registered.has('session:queue-work')).toBe(true);
    // TASK-278: the approve route binds the delivered continuation turn via
    // `conversations:bind-session` so the open thread can stream it. Same
    // silent-without-it class: without the producer every approval answers
    // `streamReqId: null` and the continuation runs dark.
    expect(registered.has('conversations:bind-session')).toBe(true);
  });

  it('no tool ships half of a freshness pair, and none ships one today (TASK-228)', () => {
    // THE REASON THIS TEST EXISTS. `tool-freshness:capture:<tool>` /
    // `tool-freshness:check:<tool>` are reached through the dynamic-hook
    // exception, so @ax/decisions can declare NOTHING about them — not a
    // `call`, not even an `optionalCalls` entry, because there is no name to
    // write. Nothing fails when a producer disappears: every decision for that
    // tool silently becomes unguarded and the surface looks completely fine.
    //
    // This assertion is the whole of that safety net. A tool that gets a pair
    // is named here on purpose, so losing it again fails.
    const plugins = createK8sPlugins({ ...stubConfig, allowUserInstalledSkills: true });
    const pairs = plugins.flatMap((p) => p.manifest.registers).filter((hook) => hook.startsWith('tool-freshness:'));
    expect(pairs).toEqual([]);
  });

  // Every agent has its skills already: nothing here lets one look for a skill or ask for it.
  it('registers no tool for finding or asking for a skill', () => {
    const plugins = createK8sPlugins({ ...stubConfig, allowUserInstalledSkills: true });
    const tools = plugins.flatMap((p) => p.manifest.registers).filter((hook) => hook.startsWith('tool:execute:'));
    expect(tools).toContain('tool:execute:request_connector');
    expect(tools).not.toContain('tool:execute:request_capability');
    expect(tools).not.toContain('tool:execute:search_catalog');
  });

  it('loads the connector tool inventory and the producers it calls (TASK-735)', () => {
    // `connectors:describe-tools` is opt-in on @ax/mcp-client (the CLI preset
    // has no database / connectors). Losing the flag here would silently drop
    // the inventory every later connectors-rail card reads.
    const plugins = createK8sPlugins(stubConfig);
    const mcp = plugins.find((p) => p.manifest.name === '@ax/mcp-client');
    expect(mcp!.manifest.registers).toEqual([
      'connectors:describe-tools',
      'connectors:inventory-status-batch',
      'connectors:inventory-tool-titles',
      // TASK-1046: the host makes an approved connector call. Not an IPC action.
      'connectors:call-tool',
      // The apps connector bridge: the same call, but it answers with the structured outcome.
      'connectors:call-tool-result',
    ]);
    // TASK-792: host MCP servers are retired, so the manifest is pinned
    // EXACTLY — no `tool:register`, no `http:register-route` /
    // `auth:require-user` (the /admin/mcp-servers routes are gone). The boot
    // sweep needs storage:list-prefix + storage:delete; credentials:list /
    // credentials:delete are optional (ordering only).
    expect(mcp!.manifest.calls).toEqual([
      'storage:list-prefix',
      'storage:delete',
      'database:get-instance',
      'connectors:resolve',
      'agents:resolve',
      'credentials:get',
    ]);
    expect(mcp!.manifest.optionalCalls?.map((c) => c.hook)).toEqual([
      'credentials:list',
      'credentials:delete',
      // TASK-842: maps a runner-reported connector namespace to the agent's connector.
      'connectors:list-effective',
    ]);
    // TASK-842: `connectors:auth-failure-reported` is fired by the IPC
    // dispatcher when a runner reports a connector server refused it.
    expect(mcp!.manifest.subscribes).toEqual(['agents:deleted', 'connectors:auth-failure-reported']);
    const registered = new Set(plugins.flatMap((p) => p.manifest.registers));
    expect(registered.has('connectors:list-effective')).toBe(true);
    expect(registered.has('connectors:resolve')).toBe(true);
    expect(registered.has('agents:resolve')).toBe(true);
    expect(registered.has('credentials:get')).toBe(true);
  });

  it('never ships a freshness half-pair (TASK-228)', () => {
    // A `check` with no `capture` guards nothing and says nothing: nothing
    // writes the predicate it exists to re-read. @ax/decisions logs it at boot,
    // but a log line in a cluster is a poor substitute for a red build.
    for (const cfg of [stubConfig, { ...stubConfig, allowUserInstalledSkills: true }]) {
      const registered = createK8sPlugins(cfg).flatMap((p) => p.manifest.registers);
      const captures = registered
        .filter((h) => h.startsWith('tool-freshness:capture:'))
        .map((h) => h.slice('tool-freshness:capture:'.length));
      const checks = registered
        .filter((h) => h.startsWith('tool-freshness:check:'))
        .map((h) => h.slice('tool-freshness:check:'.length));
      expect([...captures].sort()).toEqual([...checks].sort());
    }
  });

  it('registers @ax/decisions LAST among the tool:pre-call subscribers (TASK-225)', () => {
    // Subscribers run by `priority`, and ties run in registration order. Two
    // run earlier than the rest: @ax/chat-orchestrator's services-restart tool
    // guard (-200) and @ax/routines' preflight (-100). @ax/decisions is last
    // among the default-priority (0) subscribers, which the preset-order check
    // below covers. `HookBus.fire` stops at the FIRST rejection, and `Hold` is
    // a `Rejection` subtype. So a hold returned ahead of another subscriber's
    // outright deny would pre-empt it — asking a human whether to permit
    // something the system already forbids. A silent reorder is exactly the
    // kind of change nothing else would catch.
    const plugins = createK8sPlugins(stubConfig);
    const preCallSubscribers = plugins
      .map((p, index) => ({ name: p.manifest.name, index }))
      .filter(({ name }) =>
        plugins
          .find((p) => p.manifest.name === name)!
          .manifest.subscribes?.includes('tool:pre-call'),
      );

    // Sanity: the assertion is worthless if it is the only subscriber.
    expect(preCallSubscribers.map((s) => s.name)).toContain('@ax/agent-activity');
    expect(preCallSubscribers.map((s) => s.name)).toContain('@ax/decisions');

    const last = preCallSubscribers[preCallSubscribers.length - 1]!;
    expect(last.name).toBe('@ax/decisions');

    // And it must come after the plugin whose hook it calls.
    const names = plugins.map((p) => p.manifest.name);
    expect(names.indexOf('@ax/decisions')).toBeGreaterThan(names.indexOf('@ax/tool-policy'));
  });

  it("lets the runner's generated-file attach through the services-restart tool guard: the guard names artifact_publish by its real name (TASK-1384)", () => {
    expect(SERVICE_RESTART_ALLOWED_TOOLS).toContain(ARTIFACT_PUBLISH_DESCRIPTOR.name);
  });

  it('does NOT include local-mode-only plugins', () => {
    // Belt-and-suspenders: sandbox-subprocess, storage-sqlite, session-
    // inmemory, eventbus-inprocess and llm-mock are for the local profile.
    // If they sneak into the k8s preset, two plugins would register the
    // same service hook and bootstrap would throw — but better to fail
    // here with a clear message than at runtime.
    const plugins = createK8sPlugins(stubConfig);
    const names = new Set(plugins.map((p) => p.manifest.name));
    for (const forbidden of [
      '@ax/sandbox-subprocess',
      '@ax/storage-sqlite',
      '@ax/session-inmemory',
      '@ax/eventbus-inprocess',
      '@ax/llm-mock',
    ]) {
      expect(names.has(forbidden)).toBe(false);
    }
  });

  it('loads @ax/host-grants and registers host-grants:grant/list/revoke (TASK-44)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const hg = plugins.find((p) => p.manifest.name === '@ax/host-grants');
    expect(hg).toBeDefined();
    expect(hg!.manifest.registers).toEqual([
      'host-grants:grant',
      'host-grants:list',
      'host-grants:list-for-user',
      'host-grants:revoke',
    ]);
  });

  // -------------------------------------------------------------------------
  // Every built-in tool descriptor that ships in this preset (TASK-229).
  //
  // This is the one package that already depends on all five tool packages, so
  // it is where the roll-call lives. Add a built-in tool, add it here — a tool
  // with no `activityPhrase` falls silently to the T0 floor, and silence is
  // exactly what a missing field looks like on a status line.
  //
  // MCP tools are deliberately absent and must stay absent: their text comes
  // from a third party, so they get no phrase and fall to T0 by design.
  // -------------------------------------------------------------------------
  const BUILTIN_TOOL_DESCRIPTORS: ToolDescriptor[] = [
    REQUEST_CONNECTOR_DESCRIPTOR,
    WEB_SEARCH_DESCRIPTOR,
    WEB_EXTRACT_DESCRIPTOR,
    ARTIFACT_PUBLISH_DESCRIPTOR,
    SHOW_VISUAL_DESCRIPTOR,
    SKILL_PROPOSE_DESCRIPTOR,
    CONNECTOR_PROPOSE_DESCRIPTOR,
  ];

  describe('built-in tool descriptors (TASK-229)', () => {
    it('every one carries an activityPhrase', () => {
      const missing = BUILTIN_TOOL_DESCRIPTORS.filter(
        (d) => d.activityPhrase === undefined || d.activityPhrase.trim().length === 0,
      ).map((d) => d.name);
      expect(missing).toEqual([]);
    });

    it('every phrase fits the status line and names an activity, not an outcome', () => {
      for (const d of BUILTIN_TOOL_DESCRIPTORS) {
        expect(d.activityPhrase!.length).toBeLessThanOrEqual(40);
        // One line, no markup, no smuggled newline.
        expect(d.activityPhrase).toBe(d.activityPhrase!.trim());
        expect(d.activityPhrase).not.toMatch(/[\r\n<>]/);
        // The things this surface must never say.
        expect(d.activityPhrase).not.toMatch(/%|remaining|left|eta/i);
      }
    });

    it('no MCP tool is in the roll-call — third-party text gets no phrase', () => {
      expect(BUILTIN_TOOL_DESCRIPTORS.filter((d) => d.name.startsWith('mcp.'))).toEqual([]);
    });

    it('claims no counter it cannot back with a real report', () => {
      // `countable` is the UNIT half of a counter. Nothing in the system
      // reports tool progress yet, so declaring one here would promise a
      // count we would then have to invent.
      expect(BUILTIN_TOOL_DESCRIPTORS.filter((d) => d.countable !== undefined)).toEqual([]);
    });
  });

  it('loads @ax/agent-activity, which observes without ever voting (TASK-229)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const activity = plugins.find((p) => p.manifest.name === '@ax/agent-activity');
    expect(activity).toBeDefined();
    expect(activity!.manifest.registers).toEqual(['agent-activity:get']);
    expect(activity!.manifest.subscribes).toEqual([
      'chat:start',
      // TASK-686: this preset runs the orchestrator in keepAlive, where a turn
      // completes on chat:turn-end and chat:end waits for the idle reaper.
      'chat:turn-end',
      'tool:pre-call',
      'chat:end',
      'chat:turn-error',
    ]);
    // It reads the tool catalog but must never be a reason a deployment fails
    // to boot: no catalog means the line falls to its T0 floor.
    expect(activity!.manifest.calls).toEqual([]);
    expect(activity!.manifest.optionalCalls?.map((o) => o.hook)).toEqual(['tool:list']);
  });

  it('loads @ax/usage-limits: gates chat:start, meters chat:turn-end + llm:usage, all calls satisfied (TASK-692)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const usage = plugins.find((p) => p.manifest.name === '@ax/usage-limits');
    expect(usage).toBeDefined();
    // Two service hooks, and only two (TASK-715): the credential proxy asks
    // "may this user's model key stay unlocked?" and books what it measured.
    // Neither can be used to read or write another plugin's rows, and nothing
    // else about usage is callable from outside.
    expect(usage!.manifest.registers).toEqual(['usage:provider-status', 'usage:provider-record', 'usage:check']);
    expect(usage!.manifest.subscribes).toEqual([
      'chat:start',
      'chat:resume',
      'chat:turn-end',
      'llm:usage',
      'chat:turn-error',
      'chat:end',
    ]);

    // Every hard call is registered by some OTHER plugin in the preset: the
    // shared pg pool, the settings key-value store, and the admin routes.
    expect(usage!.manifest.calls).toEqual([
      'database:get-instance',
      'storage:get',
      'storage:set',
      'http:register-route',
      'auth:require-user',
    ]);
    for (const hook of usage!.manifest.calls) {
      const owners = plugins
        .filter((p) => p.manifest.name !== '@ax/usage-limits')
        .filter((p) => p.manifest.registers.includes(hook))
        .map((p) => p.manifest.name);
      expect(owners, `no registrant for ${hook}`).toHaveLength(1);
    }

    // The two meters need producers loaded next to the gate, or the plugin
    // would refuse over-cap users while counting nothing:
    //   - chat:turn-end is fired by the IPC dispatcher behind @ax/ipc-http
    //     (runner-reported `usage` on the assistant turn-end);
    //   - llm:usage is fired by the host-side helper-call providers.
    const names = plugins.map((p) => p.manifest.name);
    expect(names).toContain('@ax/ipc-http');
    expect(names).toContain('@ax/llm-anthropic');
    expect(names).toContain('@ax/llm-openrouter');
    // chat:start (the gate) is fired by agent:invoke's owner.
    const invokeOwner = plugins.find((p) => p.manifest.registers.includes('agent:invoke'));
    expect(invokeOwner?.manifest.name).toBe('@ax/chat-orchestrator');
    // chat:resume (the gate's side door) is fired by @ax/decisions before it
    // wakes a parked agent: a decision-resolved wake-up starts a turn WITHOUT
    // agent:invoke, so without this producer a suspended user could keep an
    // agent running by approving what it asks for.
    expect(names).toContain('@ax/decisions');
  });

  it('wires the credential proxy to the usage ledger it meters into, both ways (TASK-715)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const proxy = plugins.find((p) => p.manifest.name === '@ax/credential-proxy')!;
    const usage = plugins.find((p) => p.manifest.name === '@ax/usage-limits')!;
    // The proxy calls exactly the hooks the ledger registers, as OPTIONAL calls:
    // a preset without a ledger still runs (and says what that costs).
    const optional = (proxy.manifest.optionalCalls ?? []).filter((c) =>
      c.hook.startsWith('usage:'),
    );
    expect(optional.map((c) => c.hook).sort()).toEqual([
      'usage:provider-record',
      'usage:provider-status',
    ]);
    for (const c of optional) {
      expect(usage.manifest.registers).toContain(c.hook);
      expect(c.degradation.length).toBeGreaterThan(0);
    }
    // Someone marks the model key metered: the orchestrator is the only producer
    // of proxy:open-session credentials in this preset.
    const opener = plugins.find((p) => p.manifest.registers.includes('proxy:open-session'));
    expect(opener?.manifest.name).toBe('@ax/credential-proxy');
    expect(plugins.map((p) => p.manifest.name)).toContain('@ax/chat-orchestrator');
  });

  // -------------------------------------------------------------------------
  // TASK-776 (blob GC design D2): every blob WRITER is a blob:collect-refs
  // HOLDER. The ledger release (and later the byte GC) asks holders which shas
  // they still reference; a plugin that stores blob shas in its own rows but
  // never answers would have its references read as "nobody holds this". This
  // guard makes a new writer that forgets to become a holder fail CI first.
  //
  // `optionalCalls` counts too: @ax/ipc-http declares blob:put there. The one
  // exception is @ax/ipc-http itself, which puts on the RUNNER's behalf; the
  // runner's references are the rows @ax/attachments writes
  // (artifacts:publish, attachments:commit).
  // -------------------------------------------------------------------------
  const BLOB_WRITER_HOLDER_EXCEPTIONS = ['@ax/ipc-http'];

  function writesBlobs(p: { manifest: { calls: string[]; optionalCalls?: Array<{ hook: string }> } }): boolean {
    return (
      p.manifest.calls.includes('blob:put') ||
      (p.manifest.optionalCalls ?? []).some((c) => c.hook === 'blob:put')
    );
  }

  function blobWritersThatAreNotHolders(
    plugins: ReadonlyArray<{
      manifest: {
        name: string;
        calls: string[];
        optionalCalls?: Array<{ hook: string }>;
        subscribes: string[];
      };
    }>,
  ): string[] {
    return plugins
      .filter(writesBlobs)
      .filter((p) => !BLOB_WRITER_HOLDER_EXCEPTIONS.includes(p.manifest.name))
      .filter((p) => !p.manifest.subscribes.includes('blob:collect-refs'))
      .map((p) => p.manifest.name);
  }

  it('every plugin that writes blobs answers blob:collect-refs (TASK-776)', () => {
    const plugins = createK8sPlugins(stubConfig);
    expect(blobWritersThatAreNotHolders(plugins)).toEqual([]);
    // The holders this preset is expected to have, so a writer that quietly
    // stops calling blob:put (and so drops out of the guard) shows up here.
    expect(
      plugins
        .filter((p) => p.manifest.subscribes.includes('blob:collect-refs'))
        .map((p) => p.manifest.name)
        .sort(),
    ).toEqual(['@ax/attachments', '@ax/branding', '@ax/routines', '@ax/skills']);
    // The exception must still be real: loaded, and still a blob writer. An
    // exception for a plugin that no longer exists is a hole for its successor.
    for (const name of BLOB_WRITER_HOLDER_EXCEPTIONS) {
      const p = plugins.find((x) => x.manifest.name === name);
      expect(p, `${name} is in the exception list but not loaded`).toBeDefined();
      expect(writesBlobs(p!), `${name} no longer writes blobs; drop the exception`).toBe(true);
    }
  });

  it('the holder guard catches a blob writer that is not a holder (TASK-776)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const viaCalls = {
      manifest: {
        name: '@ax/test/blob-writer',
        version: '0.0.0',
        registers: [],
        calls: ['blob:put'],
        subscribes: [],
      },
    };
    const viaOptional = {
      manifest: {
        name: '@ax/test/optional-blob-writer',
        version: '0.0.0',
        registers: [],
        calls: [],
        optionalCalls: [{ hook: 'blob:put', degradation: 'none' }],
        subscribes: [],
      },
    };
    expect(blobWritersThatAreNotHolders([...plugins, viaCalls, viaOptional])).toEqual([
      '@ax/test/blob-writer',
      '@ax/test/optional-blob-writer',
    ]);
    // ...and stops complaining once it subscribes.
    const holder = { manifest: { ...viaCalls.manifest, subscribes: ['blob:collect-refs'] } };
    expect(blobWritersThatAreNotHolders([...plugins, holder])).toEqual([]);
  });

  it('loads @ax/blob-gc next to blob:list and the blob:stored facade; only it can retire or purge (TASK-777, TASK-778)', () => {
    for (const blob of [
      undefined,
      { backend: 's3', bucket: 'ax-blobs' } as const,
    ]) {
      const plugins = createK8sPlugins(blob === undefined ? stubConfig : { ...stubConfig, blob });
      const gc = plugins.find((p) => p.manifest.name === '@ax/blob-gc');
      expect(gc, 'preset loads @ax/blob-gc').toBeDefined();
      expect(gc!.manifest.registers).toEqual([]);
      expect(gc!.manifest.subscribes).toEqual(['blob:stored']);
      expect(gc!.manifest.calls).toEqual([
        'database:get-instance',
        'blob:list',
        'storage:get',
        'storage:set',
        'http:register-route',
        'auth:require-user',
        'blob:stat',
        'blob:retire',
        'blob:purge',
      ]);
      const reachOf = (p: (typeof plugins)[number]): string[] => [
        ...p.manifest.calls,
        ...(p.manifest.optionalCalls ?? []).map((c) => c.hook),
      ];
      // blob:delete is gone (TASK-778): nobody can reach it, nobody answers it.
      for (const p of plugins) {
        expect(reachOf(p), `${p.manifest.name} reaches blob:delete`).not.toContain('blob:delete');
        expect(p.manifest.registers, `${p.manifest.name} registers blob:delete`).not.toContain(
          'blob:delete',
        );
      }
      // The only hooks that move or free a byte are reachable from the GC
      // alone (it asks every holder first), and answered by exactly one
      // plugin: the configured backend.
      const backendName = blob === undefined ? '@ax/blob-store-fs' : '@ax/blob-store-s3';
      for (const hook of ['blob:retire', 'blob:purge']) {
        expect(
          plugins.filter((p) => reachOf(p).includes(hook)).map((p) => p.manifest.name),
          `callers of ${hook}`,
        ).toEqual(['@ax/blob-gc']);
        expect(
          plugins.filter((p) => p.manifest.registers.includes(hook)).map((p) => p.manifest.name),
          `registrants of ${hook}`,
        ).toEqual([backendName]);
      }
      for (const hook of gc!.manifest.calls) {
        const owners = plugins
          .filter((p) => p.manifest.name !== '@ax/blob-gc')
          .filter((p) => p.manifest.registers.includes(hook))
          .map((p) => p.manifest.name);
        expect(owners, `no registrant for ${hook}`).toHaveLength(1);
      }
      // blob:list comes from whichever backend is configured, and that backend
      // registers behind the blob:put facade, so blob:stored fires on every put.
      const backend = plugins.find((p) => p.manifest.registers.includes('blob:list'))!;
      expect(backend.manifest.name).toBe(backendName);
      expect(backend.manifest.registers).toContain('blob:put-internal');
    }
  });

  it('loads @ax/disk-quota next to the gate it depends on: blob:put (TASK-690)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const quota = plugins.find((p) => p.manifest.name === '@ax/disk-quota');
    expect(quota).toBeDefined();
    // Subscriber-only: no service hooks, so there is no second place a write
    // can be sized and nothing can call around the gate.
    expect(quota!.manifest.registers).toEqual([]);
    expect(quota!.manifest.subscribes).toEqual([
      'blob:pre-put',
      'blob:stored',
      // TASK-993: the agent-files meter (assistant turn end) and its release.
      'chat:turn-end',
      'agents:deleted',
    ]);
    // TASK-993: over quota blocks writes, never a turn.
    expect(quota!.manifest.subscribes).not.toContain('chat:start');
    expect(quota!.manifest.calls).toEqual([
      'database:get-instance',
      'storage:get',
      'storage:set',
      'http:register-route',
      'auth:require-user',
    ]);
    expect((quota!.manifest.optionalCalls ?? []).map((c) => c.hook)).toEqual([
      'agents:resolve',
      'agents:list-personal-owners',
      'auth:get-user',
      'blob:stat',
      'sandbox:user-files-usage',
    ]);
    for (const hook of quota!.manifest.calls) {
      const owners = plugins
        .filter((p) => p.manifest.name !== '@ax/disk-quota')
        .filter((p) => p.manifest.registers.includes(hook))
        .map((p) => p.manifest.name);
      expect(owners, `no registrant for ${hook}`).toHaveLength(1);
    }

    // The gate is only real if the hooks it subscribes to are FIRED by
    // something in this preset: blob:pre-put / blob:stored come from the
    // blob:put FACADE, which every blob backend registers behind
    // (blob:put-internal). A backend that registered a bare blob:put would
    // silently switch the limit off for every upload.
    const blobBackends = plugins.filter((p) => p.manifest.registers.includes('blob:put'));
    expect(blobBackends).toHaveLength(1);
    expect(blobBackends[0]!.manifest.registers).toContain('blob:put-internal');
    // The owner attribution and the fleet listing the plugin uses.
    expect(plugins.some((p) => p.manifest.registers.includes('agents:resolve'))).toBe(true);
    expect(plugins.some((p) => p.manifest.registers.includes('agents:list-personal-owners'))).toBe(true);
  });

  it('every hook @ax/disk-quota needs to meter agent files is produced in this preset (TASK-993)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const quota = plugins.find((p) => p.manifest.name === '@ax/disk-quota')!;
    const optional = (quota.manifest.optionalCalls ?? []).map((c) => c.hook);
    expect(optional).toContain('sandbox:user-files-usage');
    const registrants = (hook: string): string[] =>
      plugins.filter((p) => p.manifest.registers.includes(hook)).map((p) => p.manifest.name);
    // The meter's one producer in the production preset: the k8s provider walks
    // the host-mounted export. A second registrant would be a second answer.
    expect(registrants('sandbox:user-files-usage')).toEqual(['@ax/sandbox-k8s']);
    // `agents:deleted` (which drops the agent-files row) is fired by the delete.
    expect(registrants('agents:delete')).toEqual(['@ax/agents']);
    // `chat:turn-end` reaches the meter through @ax/ipc-core, fired by ipc-http.
    expect(plugins.map((p) => p.manifest.name)).toContain('@ax/ipc-http');
  });

  it("reads resting once a turn's reply is done, while the runner stays warm (TASK-686)", async () => {
    // The preset's OWN agent-activity instance on a real bus, driven the way
    // keepAlive drives it: chat:start, then the runner's turn-end (IPC-restamped
    // ctx.reqId, the turn's reqId in the payload) and NO chat:end — the idle
    // reaper would send that minutes later.
    const plugins = createK8sPlugins(stubConfig);
    const activity = plugins.find((p) => p.manifest.name === '@ax/agent-activity')!;
    const bus = new HookBus();
    await activity.init({ bus, config: undefined });
    const at = (reqId: string) =>
      makeAgentContext({ sessionId: 's1', userId: 'u1', agentId: 'a1', reqId });
    const read = async () =>
      (
        await bus.call<{ agentId: string }, { activity: unknown }>(
          'agent-activity:get',
          at('reader'),
          { agentId: 'a1' },
        )
      ).activity;

    await bus.fire('chat:start', at('r1'), {});
    expect(await read()).not.toBeNull();
    await bus.fire('chat:turn-end', at('ipc-restamped'), {
      reason: 'user-message-wait',
      role: 'assistant',
      reqId: 'r1',
    });
    expect(await read()).toBeNull();
    await activity.shutdown?.();
  });

  it('loads @ax/connectors and registers the connectors:* hooks (CRUD TASK-91 + authored lifecycle TASK-94 + the TASK-808 legacy-default conversion pair)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const connectors = plugins.find(
      (p) => p.manifest.name === '@ax/connectors',
    );
    expect(connectors).toBeDefined();
    expect(connectors!.manifest.registers).toEqual([
      'connectors:list',
      // TASK-739 — an agent's effective connector set.
      'connectors:list-effective',
      'connectors:get',
      'connectors:upsert',
      'connectors:delete',
      'connectors:resolve',
      // TASK-744 — toolNamespace → connector display name.
      'connectors:tool-labels',
      // Agent-owned sign-ins slice 2b — which ids a live connector still carries.
      'connectors:live-ids',
      // TASK-94 — agent-authored connector drafts (the admins' queue).
      'connectors:install-authored',
      // Slice 2c — the admin proposal queue and its Dismiss.
      'connectors:list-authored-pending-all',
      'connectors:clear-authored-by-id',
      // TASK-808 — TRANSITIONAL: let @ax/agents convert the retired "Set default"
      // flag into explicit attachments at boot (no HTTP / IPC surface).
      'connectors:list-legacy-defaults',
      'connectors:clear-legacy-default',
      // TASK-697 — the read-authorization seam @ax/credentials consults before
      // an `account:` ref may fall through to the global (company) scope.
      'credentials:authorize-global:account',
      // TASK-711 — its agent-scope twin.
      'credentials:authorize-agent:account',
      // TASK-1275 — the folders a dev-service image marks as volumes, read
      // from its registry (host-internal; @ax/sandbox-k8s asks at open).
      'sandbox:image-volumes',
    ]);
    // TASK-808 — "Set default" is retired: the old hook is gone and only the two
    // transitional conversion hooks read what is left of the flag.
    expect(connectors!.manifest.registers).not.toContain('connectors:list-defaults');
    expect(connectors!.manifest.registers).toEqual(
      expect.arrayContaining(['connectors:list-legacy-defaults', 'connectors:clear-legacy-default']),
    );
    // database:get-instance is the hard dependency — satisfied by
    // @ax/database-postgres in the real preset (the "every calls entry is
    // satisfied" test above derives this dynamically; this pins the edge).
    // TASK-98: the preset mounts the admin-route bridge, so the connector
    // plugin also calls http:register-route + auth:require-user (both already
    // loaded — @ax/http-server + @ax/auth-better).
    // TASK-108: the connector Test probe (POST /admin/connectors/:id/test)
    // additionally reads credential PRESENCE via credentials:list (metadata
    // only — never a value), satisfied by @ax/credentials in the preset.
    expect(connectors!.manifest.calls).toEqual([
      'database:get-instance',
      'http:register-route',
      'auth:require-user',
      'credentials:list',
    ]);
  });

  it('loads the connector directory disabled when the config says nothing (TASK-1100)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const dir = plugins.find((p) => p.manifest.name === '@ax/connector-directory');
    expect(dir).toBeDefined();
    expect(dir!.manifest.registers).toEqual(['connectors:directory-search']);
    // Off: no database, no network, and nothing remembered (TASK-1102: no
    // provenance hooks, no connectors:deleted subscriber).
    expect(dir!.manifest.calls).toEqual([]);
    expect(dir!.manifest.subscribes).toEqual([]);
    // The admin route reaches it through the connectors plugin's optional call.
    const connectors = plugins.find((p) => p.manifest.name === '@ax/connectors');
    expect(connectors!.manifest.optionalCalls?.map((c) => c.hook)).toEqual(
      expect.arrayContaining([
        'connectors:directory-search',
        'connectors:directory-provenance-record',
        'connectors:directory-provenance-mark-edited',
      ]),
    );
  });

  it('connectorDirectory.enabled turns the sync on (TASK-1100)', () => {
    const plugins = createK8sPlugins({ ...stubConfig, connectorDirectory: { enabled: true } });
    const dir = plugins.find((p) => p.manifest.name === '@ax/connector-directory');
    expect(dir!.manifest.calls).toEqual(['database:get-instance']);
    // TASK-1102: on, it also remembers which listing a connector came from.
    expect(dir!.manifest.registers).toEqual([
      'connectors:directory-search',
      'connectors:directory-provenance-record',
      'connectors:directory-provenance-mark-edited',
    ]);
    expect(dir!.manifest.subscribes).toEqual(['connectors:deleted']);
  });

  it('an enabled directory with an http registry URL fails the preset build (TASK-1100)', () => {
    expect(() =>
      createK8sPlugins({
        ...stubConfig,
        connectorDirectory: { enabled: true, registryUrl: 'http://registry.test' },
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid-config' }));
  });

  it('loads @ax/apps-bridge: no hooks of its own, every call satisfied (apps bridge)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const bridge = plugins.find((p) => p.manifest.name === '@ax/apps-bridge');
    expect(bridge).toBeDefined();
    expect(bridge!.manifest.registers).toEqual([]);
    expect(bridge!.manifest.calls).toEqual([
      'database:get-instance',
      'http:register-route',
      'auth:require-user',
      'agents:list-for-user',
      'auth:find-user-by-email',
      'agents:resolve',
      'agents:can-manage-connectors',
      'connectors:list',
      'connectors:list-effective',
      'connectors:describe-tools',
      'tool-policy:evaluate',
      'connectors:call-tool-result',
    ]);
    expect(bridge!.manifest.subscribes).toEqual(['agents:deleted', 'connectors:deleted']);
    const produced = new Set(plugins.flatMap((p) => p.manifest.registers));
    for (const hook of bridge!.manifest.calls) expect(produced.has(hook)).toBe(true);
  });

  it('loads @ax/channel-slack: one system-prompt contribution of its own, every hard call satisfied, every optional one produced too (TASK-1093, TASK-1095, TASK-1131)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const slack = plugins.find((p) => p.manifest.name === '@ax/channel-slack');
    expect(slack).toBeDefined();
    expect(slack!.manifest.registers).toEqual(['system-prompt:augment:optional:slack']);
    expect(slack!.manifest.calls).toEqual([
      'http:register-route',
      'auth:require-user',
      'auth:get-user',
      'database:get-instance',
      'credentials:get',
      'credentials:set',
      'credentials:delete',
      // A Slack DM becomes a turn of the sender's own personal agent.
      'auth:find-user-by-email',
      // A channel mention from a member with no account: is their email on an approved domain?
      'auth:is-approved-email',
      // A bot request's DMs (TASK-1170): who the AX admins are, with a verified email.
      'auth:list-admins',
      'agents:list-for-user',
      // A team agent's Slack bot and its channels: who may see the agent, who may manage it.
      'agents:resolve',
      'agents:can-set-shared-credential',
      'conversations:find-or-create',
      'agent:invoke',
    ]);
    expect(slack!.manifest.optionalCalls).toEqual([
      { hook: 'branding:get', degradation: 'the default bot name is "ax"' },
      // A Slack turn at the 15-minute cap is stopped, not only its reply.
      {
        hook: 'agent:interrupt',
        degradation: 'a Slack turn that reaches the 15-minute cap ends its Slack reply but runs on until it finishes',
      },
      // Admin › Slack's list of bot requests names each one's team; without @ax/teams none is named.
      // (The memory notice and Slack card stopped naming a team in TASK-1209.)
      {
        hook: 'teams:list-for-user',
        degradation:
          "Admin › Slack's list of bot requests names no team",
      },
      // The approval buttons (TASK-1095): a call held in a Slack turn gets Allow and Deny in the thread.
      ...[
        'decisions:recent-for-conversation',
        'decisions:get',
        'decisions:approve',
        'decisions:dismiss',
      ].map((hook) => ({
        hook,
        degradation: 'a call held in a Slack turn links to Today instead of showing Allow and Deny buttons',
      })),
      // A host the sandbox was refused gets Allow and Deny in the thread: Allow lets it through for the
      // live session. Its producer is @ax/credential-proxy (the check below).
      { hook: 'proxy:add-host', degradation: 'a blocked host in a Slack turn is not offered for approval' },
      // A website allowed in Slack is kept on the agent's allowed sites for the asker (TASK-1208); its producer is @ax/host-grants.
      {
        hook: 'host-grants:grant',
        degradation: 'a website allowed from Slack is let through for the live session only, not kept for the agent',
      },
      // A connector the agent asked to use gets Allow and Deny too: its conversation and the
      // connector are read back, then it is added to the agent, as the web app does.
      ...['conversations:get', 'connectors:get', 'agents:attach-connector'].map((hook) => ({
        hook,
        degradation: 'a connector request in a Slack turn links to the web app instead of showing buttons',
      })),
      // A continuation an Allow woke is bound to its conversation, as the web app binds it (TASK-1150).
      {
        hook: 'conversations:bind-session',
        degradation: "an Allow's continuation isn't bound to its conversation, so the idle reaper can end it, and the 15-minute cap can't stop it",
      },
    ]);
    expect(slack!.manifest.subscribes).toEqual([
      'bootstrap:reset-cleanup',
      // A deleted agent's channels are freed.
      'agents:deleted',
      // A channel's "remember" switch: memory is refused a thread that had a turn while it was off.
      // Its producer (@ax/memory) comes with @ax/preset-memory.
      'memory:pre-capture',
      'chat:stream-chunk',
      'chat:turn-end',
      'chat:turn-error',
      // A card asking the person's OK (a blocked host, a skill): Slack turns hear them too (TASK-1095).
      'chat:permission-request',
      // A skill the agent offered the person who wrote: they get a link to it.
      'skills:offered',
    ]);
    // Every hard call has a producer in this preset, and so do the optional ones.
    const registered = new Set(plugins.flatMap((p) => p.manifest.registers));
    // The producer check is over the manifest, so a hook added there can't be forgotten here.
    for (const hook of [...slack!.manifest.calls, ...slack!.manifest.optionalCalls!.map((c) => c.hook)]) {
      expect(registered.has(hook), hook).toBe(true);
    }
  });

  it('names the OAuth client after the branding: @ax/branding registers branding:get for @ax/mcp-oauth', () => {
    const plugins = createK8sPlugins(stubConfig);
    const branding = plugins.find((p) => p.manifest.name === '@ax/branding');
    const mcpOAuth = plugins.find((p) => p.manifest.name === '@ax/mcp-oauth');
    expect(branding!.manifest.registers).toContain('branding:get');
    expect(mcpOAuth!.manifest.optionalCalls?.map((c) => c.hook)).toContain('branding:get');
  });

  it('loads @ax/mcp-oauth and registers credentials:resolve:mcp-oauth + mounts its OAuth routes (T11)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const mcpOAuth = plugins.find((p) => p.manifest.name === '@ax/mcp-oauth');
    expect(mcpOAuth).toBeDefined();
    // The OAuth credential kind — the refresh-on-read resolver that
    // `@ax/credentials` dispatches per-kind from `credentials:get` when the
    // stored envelope's kind is `mcp-oauth` (the credential-proxy only
    // CLASSIFIES the resulting `mcp-*` traffic; it does not dispatch this).
    expect(mcpOAuth!.manifest.registers).toEqual([
      'credentials:resolve:mcp-oauth',
      'mcp-oauth:status-batch',
      // TASK-858 — a team admin removes a team agent's shared sign-in. Needs the
      // vault's `credentials:delete`, so it rides the mounted routes.
      'mcp-oauth:remove-shared-sign-in',
      // Slice 5 — `mcp-oauth:remove-personal-sign-in` is retired with
      // person-level sign-ins.
    ]);
    // mountRoutes:true in the preset expands the manifest `calls` to the OAuth
    // route + resolver deps. All are registered by plugins loaded above
    // (postgres trio → database:get-instance, http-server, auth-better,
    // @ax/connectors, @ax/agents, @ax/credentials); the "every calls entry is
    // satisfied" test above derives this dynamically — this pins the edge.
    expect(mcpOAuth!.manifest.calls).toEqual([
      'database:get-instance',
      'http:register-route',
      'auth:require-user',
      'connectors:get',
      'agents:resolve',
      'credentials:get',
      'credentials:set',
      'credentials:delete',
      // Slice 3 — an Add's callback attaches the connector (@ax/agents, loaded above).
      'agents:attach-connector',
    ]);
  });

  it('loads @ax/skills and registers the approved-caps list + revoke services (Phase 4 PR-B)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const registers = plugins.flatMap((p) => p.manifest.registers);
    expect(registers).toContain('skills:approved-caps-list');
    expect(registers).toContain('skills:approved-caps-revoke');
  });

  // Skills belong to people and the company, not to an agent: it offers one, and only
  // the person's yes saves it. Nothing here may answer, call or listen for what an
  // agent's own drafts used, or for what gave a skill to one agent.
  it.each([
    'agent:apply-capability-grant',
    'agent:apply-authored-capability-grant',
    'skills:attach-for-user',
    'skills:detach-for-user',
    'skills:list-user-attachments',
    'skills:list-defaults',
    'skills:resolve',
    'skills:check-for-updates',
    'agents:set-skill-attachments',
    'agents:any-attached-to-skill',
    'skills:proposed',
    'agents:list-authored-skills',
    'agents:resolve-authored-skills',
    'skills:list-authored',
    'skills:authored-activate',
    'skills:adopt-authored',
    'skills:delete-authored',
    'skills:quarantine-set',
    'skills:quarantine-clear',
    'skills:quarantine-get',
    'skills:quarantine-list',
  ])('%s is gone', (hook) => {
    for (const { manifest } of createK8sPlugins(stubConfig)) {
      const named = [
        ...manifest.registers, ...manifest.calls, ...manifest.subscribes,
        ...(manifest.optionalCalls ?? []).map((c) => c.hook),
      ];
      expect(named, manifest.name).not.toContain(hook);
    }
  });

  it('includes @ax/skill-broker and its calls are satisfied (TASK-34)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const names = plugins.map((p) => p.manifest.name);
    expect(names).toContain('@ax/skill-broker');

    const broker = plugins.find((p) => p.manifest.name === '@ax/skill-broker')!;
    const allRegisters = new Set(plugins.flatMap((p) => p.manifest.registers));
    // tool:register, and no more: what request_connector reads is optional.
    for (const dep of broker.manifest.calls) {
      expect(allRegisters.has(dep)).toBe(true);
    }
  });
});

describe('@ax/preset-k8s — onboarding wiring (I3: half-wired window closed)', () => {
  // Proves @ax/onboarding is present in the assembled plugin list and
  // that its service hooks are registered. This test closes Phase 2's
  // half-wired window — after this commit, `ax-next serve` in a k8s
  // deploy exposes the wizard at /setup.
  it('includes @ax/onboarding in the default plugin set', () => {
    const plugins = createK8sPlugins(stubConfig);
    const names = plugins.map((p) => p.manifest.name);
    expect(names).toContain('@ax/onboarding');
  });

  it('@ax/onboarding registers bootstrap:status and bootstrap:complete', () => {
    const plugins = createK8sPlugins(stubConfig);
    const onboarding = plugins.find((p) => p.manifest.name === '@ax/onboarding');
    expect(onboarding, '@ax/onboarding plugin').toBeDefined();
    expect(onboarding!.manifest.registers).toContain('bootstrap:status');
    expect(onboarding!.manifest.registers).toContain('bootstrap:complete');
  });

  it('@ax/onboarding calls are all satisfied by other plugins in the preset', () => {
    // The onboarding plugin calls database:get-instance, http:register-route,
    // auth:create-bootstrap-user, auth:complete-bootstrap-user,
    // auth:require-user, db:transact, credentials:set, agents:create,
    // bootstrap:complete, storage:set — all registered by the other
    // plugins already in the preset. This is the load-bearing assertion.
    const plugins = createK8sPlugins(stubConfig);
    const allRegistered = new Set<string>(
      plugins.flatMap((p) => p.manifest.registers),
    );
    const onboarding = plugins.find((p) => p.manifest.name === '@ax/onboarding');
    expect(onboarding, '@ax/onboarding plugin not found in preset').toBeDefined();
    if (!onboarding) return;
    const unsatisfied = onboarding.manifest.calls.filter(
      (c) => !allRegistered.has(c),
    );
    expect(unsatisfied, `@ax/onboarding calls with no registrant: ${unsatisfied.join(', ')}`).toEqual([]);
  });

  it('loadK8sConfigFromEnv reads AX_PUBLIC_BASE_URL into onboarding.publicBaseUrl', () => {
    const HEX_KEY = '0'.repeat(64);
    const env: NodeJS.ProcessEnv = {
      DATABASE_URL: 'postgres://u:p@db:5432/ax_next',
      AX_K8S_HOST_IPC_URL: 'http://ax-next-host.ax-next.svc:80',
      AX_BLOB_FS_ROOT: '/var/lib/ax-next/workspaces/blobs',
      AX_FILESTORE_SERVER: '10.9.8.7',
      AX_FILESTORE_EXPORT_PATH: '/vol1',
      AX_HTTP_HOST: '0.0.0.0',
      AX_HTTP_PORT: '9090',
      AX_HTTP_COOKIE_KEY: HEX_KEY,
      AX_CONTENT_ORIGIN: 'http://127.0.0.1:9091',
      AX_CONTENT_PORT: '0',
      AX_CONTENT_FRAME_ANCESTORS: 'http://localhost:9090',
      AX_HTTP_ALLOWED_ORIGINS: '',
      AX_PUBLIC_BASE_URL: 'https://ax.example.com',
    };
    const cfg = loadK8sConfigFromEnv(env);
    expect(cfg.onboarding?.publicBaseUrl).toBe('https://ax.example.com');
  });

  it('loadK8sConfigFromEnv leaves onboarding.publicBaseUrl unset when AX_PUBLIC_BASE_URL is absent', () => {
    const HEX_KEY = '0'.repeat(64);
    const env: NodeJS.ProcessEnv = {
      DATABASE_URL: 'postgres://u:p@db:5432/ax_next',
      AX_K8S_HOST_IPC_URL: 'http://ax-next-host.ax-next.svc:80',
      AX_BLOB_FS_ROOT: '/var/lib/ax-next/workspaces/blobs',
      AX_FILESTORE_SERVER: '10.9.8.7',
      AX_FILESTORE_EXPORT_PATH: '/vol1',
      AX_HTTP_HOST: '0.0.0.0',
      AX_HTTP_PORT: '9090',
      AX_HTTP_COOKIE_KEY: HEX_KEY,
      AX_CONTENT_ORIGIN: 'http://127.0.0.1:9091',
      AX_CONTENT_PORT: '0',
      AX_CONTENT_FRAME_ANCESTORS: 'http://localhost:9090',
      AX_HTTP_ALLOWED_ORIGINS: '',
    };
    const cfg = loadK8sConfigFromEnv(env);
    expect(cfg.onboarding).toBeUndefined();
  });

  // out-of-git Part D2 — the TASK-40 git-tree backing + AX_SKILLS_BUNDLE_ROOT
  // are retired; skill bundle EXTRA files ride the shared blob store now. The
  // env no longer produces any `config.skills`, and @ax/skills loads with no
  // byte-store config (it hard-deps blob:put/blob:get).
  it('loadK8sConfigFromEnv ignores the retired AX_SKILLS_BUNDLE_ROOT', () => {
    const HEX_KEY = '0'.repeat(64);
    const env: NodeJS.ProcessEnv = {
      DATABASE_URL: 'postgres://u:p@db:5432/ax_next',
      AX_K8S_HOST_IPC_URL: 'http://ax-next-host.ax-next.svc:80',
      AX_BLOB_FS_ROOT: '/var/lib/ax-next/workspaces/blobs',
      AX_FILESTORE_SERVER: '10.9.8.7',
      AX_FILESTORE_EXPORT_PATH: '/vol1',
      AX_SKILLS_BUNDLE_ROOT: '/var/lib/ax-next/workspaces/skill-bundles',
      AX_HTTP_HOST: '0.0.0.0',
      AX_HTTP_PORT: '9090',
      AX_HTTP_COOKIE_KEY: HEX_KEY,
      AX_CONTENT_ORIGIN: 'http://127.0.0.1:9091',
      AX_CONTENT_PORT: '0',
      AX_CONTENT_FRAME_ANCESTORS: 'http://localhost:9090',
      AX_HTTP_ALLOWED_ORIGINS: '',
    };
    const cfg = loadK8sConfigFromEnv(env);
    expect((cfg as { skills?: unknown }).skills).toBeUndefined();
  });

  it('createK8sPlugins includes @ax/skills (no byte-store config needed)', () => {
    const plugins = createK8sPlugins({ ...stubConfig });
    const names = plugins.map((p) => p.manifest.name);
    expect(names).toContain('@ax/skills');
  });

  // FU-2 — auth.trustedOrigins inherits from AX_PUBLIC_BASE_URL.
  // No separate env var: the public base URL is the source of truth for
  // "where users hit this server", and that's exactly what better-auth's
  // CSRF allow-list wants. If an operator needs more origins (canonical +
  // localhost), they can pass config in code today, or we add
  // AX_AUTH_TRUSTED_ORIGINS when the need actually arises.
  it('loadK8sConfigFromEnv defaults auth.trustedOrigins to [AX_PUBLIC_BASE_URL] when set', () => {
    const HEX_KEY = '0'.repeat(64);
    const env: NodeJS.ProcessEnv = {
      DATABASE_URL: 'postgres://u:p@db:5432/ax_next',
      AX_K8S_HOST_IPC_URL: 'http://ax-next-host.ax-next.svc:80',
      AX_BLOB_FS_ROOT: '/var/lib/ax-next/workspaces/blobs',
      AX_FILESTORE_SERVER: '10.9.8.7',
      AX_FILESTORE_EXPORT_PATH: '/vol1',
      AX_HTTP_HOST: '0.0.0.0',
      AX_HTTP_PORT: '9090',
      AX_HTTP_COOKIE_KEY: HEX_KEY,
      AX_CONTENT_ORIGIN: 'http://127.0.0.1:9091',
      AX_CONTENT_PORT: '0',
      AX_CONTENT_FRAME_ANCESTORS: 'http://localhost:9090',
      AX_HTTP_ALLOWED_ORIGINS: '',
      AX_PUBLIC_BASE_URL: 'https://ax.example.com',
    };
    const cfg = loadK8sConfigFromEnv(env);
    expect(cfg.auth?.trustedOrigins).toEqual(['https://ax.example.com']);
    // baseURL inherits the same origin so better-auth pins OAuth
    // redirect_uri to the canonical host (not the inbound Host header).
    expect(cfg.auth?.baseURL).toBe('https://ax.example.com');
  });

  it('loadK8sConfigFromEnv leaves auth.trustedOrigins unset when AX_PUBLIC_BASE_URL is absent', () => {
    const HEX_KEY = '0'.repeat(64);
    const env: NodeJS.ProcessEnv = {
      DATABASE_URL: 'postgres://u:p@db:5432/ax_next',
      AX_K8S_HOST_IPC_URL: 'http://ax-next-host.ax-next.svc:80',
      AX_BLOB_FS_ROOT: '/var/lib/ax-next/workspaces/blobs',
      AX_FILESTORE_SERVER: '10.9.8.7',
      AX_FILESTORE_EXPORT_PATH: '/vol1',
      AX_HTTP_HOST: '0.0.0.0',
      AX_HTTP_PORT: '9090',
      AX_HTTP_COOKIE_KEY: HEX_KEY,
      AX_CONTENT_ORIGIN: 'http://127.0.0.1:9091',
      AX_CONTENT_PORT: '0',
      AX_CONTENT_FRAME_ANCESTORS: 'http://localhost:9090',
      AX_HTTP_ALLOWED_ORIGINS: '',
    };
    const cfg = loadK8sConfigFromEnv(env);
    expect(cfg.auth?.trustedOrigins).toBeUndefined();
    // No public URL → baseURL stays unset; better-auth falls back to
    // per-request origin resolution (the benign-warning path).
    expect(cfg.auth?.baseURL).toBeUndefined();
  });

  // CodeRabbit feedback on PR #59: AX_PUBLIC_BASE_URL was used raw without
  // validation, so a typo'd value or one with whitespace/path would silently
  // misconfigure the better-auth CSRF allow-list. Now we URL.parse it,
  // strip to `.origin` for trustedOrigins, and fail fast on garbage.
  it('loadK8sConfigFromEnv strips AX_PUBLIC_BASE_URL path/query down to origin for trustedOrigins', () => {
    const HEX_KEY = '0'.repeat(64);
    const env: NodeJS.ProcessEnv = {
      DATABASE_URL: 'postgres://u:p@db:5432/ax_next',
      AX_K8S_HOST_IPC_URL: 'http://ax-next-host.ax-next.svc:80',
      AX_BLOB_FS_ROOT: '/var/lib/ax-next/workspaces/blobs',
      AX_FILESTORE_SERVER: '10.9.8.7',
      AX_FILESTORE_EXPORT_PATH: '/vol1',
      AX_HTTP_HOST: '0.0.0.0',
      AX_HTTP_PORT: '9090',
      AX_HTTP_COOKIE_KEY: HEX_KEY,
      AX_CONTENT_ORIGIN: 'http://127.0.0.1:9091',
      AX_CONTENT_PORT: '0',
      AX_CONTENT_FRAME_ANCESTORS: 'http://localhost:9090',
      AX_HTTP_ALLOWED_ORIGINS: '',
      AX_PUBLIC_BASE_URL: 'https://ax.example.com/some/path?query=1',
    };
    const cfg = loadK8sConfigFromEnv(env);
    // trustedOrigins gets the origin only — better-auth's CSRF allow-list
    // doesn't accept paths.
    expect(cfg.auth?.trustedOrigins).toEqual(['https://ax.example.com']);
    // baseURL is also stripped to origin — better-auth appends its own
    // basePath (/auth) and a path here would corrupt redirect_uri.
    expect(cfg.auth?.baseURL).toBe('https://ax.example.com');
    // publicBaseUrl preserves the operator's literal so the banner shows
    // what they actually intended.
    expect(cfg.onboarding?.publicBaseUrl).toBe(
      'https://ax.example.com/some/path?query=1',
    );
  });

  it('loadK8sConfigFromEnv trims surrounding whitespace from AX_PUBLIC_BASE_URL', () => {
    const HEX_KEY = '0'.repeat(64);
    const env: NodeJS.ProcessEnv = {
      DATABASE_URL: 'postgres://u:p@db:5432/ax_next',
      AX_K8S_HOST_IPC_URL: 'http://ax-next-host.ax-next.svc:80',
      AX_BLOB_FS_ROOT: '/var/lib/ax-next/workspaces/blobs',
      AX_FILESTORE_SERVER: '10.9.8.7',
      AX_FILESTORE_EXPORT_PATH: '/vol1',
      AX_HTTP_HOST: '0.0.0.0',
      AX_HTTP_PORT: '9090',
      AX_HTTP_COOKIE_KEY: HEX_KEY,
      AX_CONTENT_ORIGIN: 'http://127.0.0.1:9091',
      AX_CONTENT_PORT: '0',
      AX_CONTENT_FRAME_ANCESTORS: 'http://localhost:9090',
      AX_HTTP_ALLOWED_ORIGINS: '',
      AX_PUBLIC_BASE_URL: '  https://ax.example.com  ',
    };
    const cfg = loadK8sConfigFromEnv(env);
    expect(cfg.auth?.trustedOrigins).toEqual(['https://ax.example.com']);
    expect(cfg.onboarding?.publicBaseUrl).toBe('https://ax.example.com');
  });

  it('loadK8sConfigFromEnv throws on a malformed AX_PUBLIC_BASE_URL', () => {
    const HEX_KEY = '0'.repeat(64);
    const env: NodeJS.ProcessEnv = {
      DATABASE_URL: 'postgres://u:p@db:5432/ax_next',
      AX_K8S_HOST_IPC_URL: 'http://ax-next-host.ax-next.svc:80',
      AX_BLOB_FS_ROOT: '/var/lib/ax-next/workspaces/blobs',
      AX_FILESTORE_SERVER: '10.9.8.7',
      AX_FILESTORE_EXPORT_PATH: '/vol1',
      AX_HTTP_HOST: '0.0.0.0',
      AX_HTTP_PORT: '9090',
      AX_HTTP_COOKIE_KEY: HEX_KEY,
      AX_CONTENT_ORIGIN: 'http://127.0.0.1:9091',
      AX_CONTENT_PORT: '0',
      AX_CONTENT_FRAME_ANCESTORS: 'http://localhost:9090',
      AX_HTTP_ALLOWED_ORIGINS: '',
      AX_PUBLIC_BASE_URL: 'not a url',
    };
    expect(() => loadK8sConfigFromEnv(env)).toThrow(/invalid AX_PUBLIC_BASE_URL/);
  });

  it('loadK8sConfigFromEnv throws on a non-http(s) AX_PUBLIC_BASE_URL', () => {
    const HEX_KEY = '0'.repeat(64);
    const env: NodeJS.ProcessEnv = {
      DATABASE_URL: 'postgres://u:p@db:5432/ax_next',
      AX_K8S_HOST_IPC_URL: 'http://ax-next-host.ax-next.svc:80',
      AX_BLOB_FS_ROOT: '/var/lib/ax-next/workspaces/blobs',
      AX_FILESTORE_SERVER: '10.9.8.7',
      AX_FILESTORE_EXPORT_PATH: '/vol1',
      AX_HTTP_HOST: '0.0.0.0',
      AX_HTTP_PORT: '9090',
      AX_HTTP_COOKIE_KEY: HEX_KEY,
      AX_CONTENT_ORIGIN: 'http://127.0.0.1:9091',
      AX_CONTENT_PORT: '0',
      AX_CONTENT_FRAME_ANCESTORS: 'http://localhost:9090',
      AX_HTTP_ALLOWED_ORIGINS: '',
      AX_PUBLIC_BASE_URL: 'file:///etc/passwd',
    };
    expect(() => loadK8sConfigFromEnv(env)).toThrow(/expected http:\/\/ or https:\/\//);
  });
});

// Phase A routines foundation (2026-05-14). Closes the manifest-level
// half-wired window for the three new conversations hooks. The
// drop-turn hook is a stub (throws not-implemented); its full impl
// lands in Phase B alongside its first caller (the @ax/routines
// plugin). The hide + find-or-create hooks have no caller in Phase A
// either, but they're production-ready — their callers also land in
// Phase B. The manifest assertion below confirms all three are
// declared by the loaded @ax/conversations plugin in the k8s preset.
describe('@ax/preset-k8s — conversations Phase A routines hooks (half-wired window declared)', () => {
  it('@ax/conversations registers conversations:hide, conversations:drop-turn, conversations:find-or-create', () => {
    const plugins = createK8sPlugins(stubConfig);
    const conversations = plugins.find((p) => p.manifest.name === '@ax/conversations');
    expect(conversations, '@ax/conversations plugin').toBeDefined();
    expect(conversations!.manifest.registers).toContain('conversations:hide');
    expect(conversations!.manifest.registers).toContain('conversations:drop-turn');
    expect(conversations!.manifest.registers).toContain('conversations:find-or-create');
  });
});

// DB-backed routines load in the production preset and register their
// service hooks, and have all their declared calls satisfied by other
// plugins in the preset.
describe('@ax/preset-k8s — routines Phase B core (half-wired window closes here)', () => {
  it('@ax/routines and its admin routes are present in the default plugin set', () => {
    const plugins = createK8sPlugins(stubConfig);
    const names = plugins.map((p) => p.manifest.name);
    expect(names).toContain('@ax/routines');
    expect(names).toContain('@ax/routines-admin-routes');
  });

  it('@ax/routines registers routines:fire-now and routines:list', () => {
    const plugins = createK8sPlugins(stubConfig);
    const routines = plugins.find((p) => p.manifest.name === '@ax/routines');
    expect(routines, '@ax/routines plugin').toBeDefined();
    expect(routines!.manifest.registers).toContain('routines:fire-now');
    expect(routines!.manifest.registers).toContain('routines:list');
  });

  it('@ax/routines calls are all satisfied by other plugins in the preset', () => {
    const plugins = createK8sPlugins(stubConfig);
    const allRegistered = new Set<string>(
      plugins.flatMap((p) => p.manifest.registers),
    );
    const routines = plugins.find((p) => p.manifest.name === '@ax/routines');
    expect(routines, '@ax/routines plugin not found').toBeDefined();
    if (!routines) return;
    const unsatisfied = routines.manifest.calls.filter((c) => !allRegistered.has(c));
    expect(unsatisfied, `@ax/routines calls with no registrant: ${unsatisfied.join(', ')}`).toEqual([]);
  });

  it('routines registers host tools and the static webhook router without workspace subscriptions', () => {
    const routines = createK8sPlugins(stubConfig).find(p => p.manifest.name === '@ax/routines')!;
    for (const tool of ['list', 'get', 'create', 'update', 'delete', 'fire_now', 'report']) {
      expect(routines.manifest.registers).toContain(`tool:execute:routine_${tool}`);
    }
    expect(routines.manifest.calls).toContain('http:register-route');
    expect(routines.manifest.subscribes.filter((h) => h.startsWith('workspace:'))).toEqual([]);
  });

  // TASK-908: a task check-in's brief provider, the landed veto and the memory refusal.
  it('routines gives a task check-in its brief, vetoes one whose brief did not land, and refuses its memory capture', () => {
    const plugins = createK8sPlugins(stubConfig);
    const routines = plugins.find(p => p.manifest.name === '@ax/routines')!;
    expect(routines.manifest.registers).toContain('system-prompt:augment:optional:routines');
    expect(routines.manifest.subscribes).toEqual(expect.arrayContaining(['chat:system-prompt-landed', 'memory:pre-capture']));
    // The landed event's producer is in this preset; memory:pre-capture's (@ax/memory) comes with
    // @ax/preset-memory, which pins that pairing itself.
    expect(plugins.map(p => p.manifest.name)).toContain('@ax/chat-orchestrator');
  });
});

// @ax/validator-identity registers `identity:scan` (TASK-989), the write-time
// injection check @ax/agents runs on every identity, soul and Instructions save
// and fails closed without. Its gate on the identity files in the git workspace
// went with that tier (TASK-995), so it subscribes to nothing and calls nothing.
describe('@ax/preset-k8s — validator-identity', () => {
  it('@ax/validator-identity is present in the default plugin set', () => {
    const plugins = createK8sPlugins(stubConfig);
    const names = plugins.map((p) => p.manifest.name);
    expect(names).toContain('@ax/validator-identity');
  });

  it('registers identity:scan for @ax/agents and nothing else: no calls, no subscriptions', () => {
    const plugins = createK8sPlugins(stubConfig);
    const v = plugins.find((p) => p.manifest.name === '@ax/validator-identity');
    expect(v, '@ax/validator-identity plugin').toBeDefined();
    expect(v!.manifest.registers).toEqual(['identity:scan']);
    expect(v!.manifest.calls).toEqual([]);
    expect(v!.manifest.optionalCalls ?? []).toEqual([]);
    expect(v!.manifest.subscribes).toEqual([]);
    // Its one caller is in this preset, so the scan is reachable.
    const agents = plugins.find((p) => p.manifest.name === '@ax/agents');
    expect((agents!.manifest.optionalCalls ?? []).map((o) => o.hook)).toContain('identity:scan');
  });

  // TASK-1246 — an agent shared with 'everyone' admits every AX account, and
  // only the auth plugin can say an id is one. @ax/agents declares the call as
  // optional (many harnesses boot it without auth), so a preset that lost the
  // producer would still boot, with 'everyone' quietly admitting only owners.
  // This pins the producer in the production preset.
  it('@ax/agents declares auth:get-user as an optional call and @ax/auth-better produces it', () => {
    const plugins = createK8sPlugins(stubConfig);
    const agents = plugins.find((p) => p.manifest.name === '@ax/agents');
    expect(agents, '@ax/agents plugin').toBeDefined();
    expect(agents!.manifest.calls).not.toContain('auth:get-user');
    expect((agents!.manifest.optionalCalls ?? []).map((o) => o.hook)).toContain('auth:get-user');
    const producers = plugins
      .filter((p) => p.manifest.registers.includes('auth:get-user'))
      .map((p) => p.manifest.name);
    expect(producers).toEqual(['@ax/auth-better']);
  });
});

// Defaults routines-half (2026-05-19). Closes the manifest-level
// half-wired window for I-R8 / I-R9: @ax/routines registers the four
// new default-routine CRUD hooks and the tick loop's agents:list-ids
// caller is satisfied by @ax/agents. Admin surface lives in
// @ax/routines-admin-routes (still loaded in the preset).
describe('@ax/preset-k8s — default routines (routines-half closes here)', () => {
  it('@ax/routines registers the four routines:*-default hooks', () => {
    const plugins = createK8sPlugins(stubConfig);
    const routines = plugins.find((p) => p.manifest.name === '@ax/routines');
    expect(routines, '@ax/routines plugin').toBeDefined();
    expect(routines!.manifest.registers).toContain('routines:list-defaults');
    expect(routines!.manifest.registers).toContain('routines:get-default');
    expect(routines!.manifest.registers).toContain('routines:upsert-default');
    expect(routines!.manifest.registers).toContain('routines:delete-default');
  });

  it('@ax/agents registers agents:list-ids', () => {
    const plugins = createK8sPlugins(stubConfig);
    const agents = plugins.find((p) => p.manifest.name === '@ax/agents');
    expect(agents, '@ax/agents plugin').toBeDefined();
    expect(agents!.manifest.registers).toContain('agents:list-ids');
  });

  it('@ax/routines no longer subscribes to agents:created (seed-heartbeat deleted)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const routines = plugins.find((p) => p.manifest.name === '@ax/routines');
    expect(routines, '@ax/routines plugin').toBeDefined();
    expect(routines!.manifest.subscribes).not.toContain('agents:created');
  });
});

describe('@ax/preset-k8s — agent artifacts (half-wired window closed)', () => {
  // The artifacts feature lands whole: @ax/attachments owns every artifact
  // hook (I4), channel-web's owner + share routes and ipc-core's
  // artifact.publish action are their callers, and the acceptance canary
  // drives them end to end. If one of these has to be deleted, its caller or
  // producer went with it: do not delete one side and keep the other.
  const OWNER_HOOKS = [
    'artifacts:list',
    'artifacts:get',
    'artifacts:read',
    'artifacts:rename',
    'artifacts:restore',
    'artifacts:delete',
    'artifacts:set-link',
    'artifacts:mint-view-token',
    'artifacts:resolve-share-code',
  ];
  const HOST_ONLY = ['conversations:agent-ids', 'agents:get-display-name'];
  const callsOf = (m: {
    calls: readonly string[];
    optionalCalls?: ReadonlyArray<{ hook: string }> | undefined;
  }): string[] => [
    ...m.calls,
    ...(m.optionalCalls ?? []).map((c) => c.hook),
  ];

  it('@ax/attachments registers artifacts:* and the augment provider and subscribes agents:deleted; channel-web and ipc-core call them', () => {
    const plugins = createK8sPlugins(stubConfig);
    const att = plugins.find((p) => p.manifest.name === '@ax/attachments');
    expect(att, '@ax/attachments plugin').toBeDefined();
    expect(att!.manifest.registers).toEqual(
      expect.arrayContaining([
        'artifacts:publish',
        ...OWNER_HOOKS,
        'system-prompt:augment:optional:artifacts',
      ]),
    );
    expect(att!.manifest.subscribes).toContain('agents:deleted');

    // One owner per hook (I4): nobody else registers an artifacts:* hook.
    const otherRegistrants = plugins
      .filter((p) => p.manifest.name !== '@ax/attachments')
      .flatMap((p) => p.manifest.registers.filter((h) => h.startsWith('artifacts:')));
    expect(otherRegistrants).toEqual([]);

    // channel-web's owner + share routes are the hard callers of the owner hooks.
    const cw = plugins.find((p) => p.manifest.name === '@ax/channel-web');
    expect(cw, '@ax/channel-web plugin').toBeDefined();
    expect(cw!.manifest.calls).toEqual(expect.arrayContaining(OWNER_HOOKS));

    // ipc-core's artifact.publish action is the caller of artifacts:publish,
    // stamped into @ax/ipc-http's manifest from DISPATCHER_DEPENDENCIES.
    expect(DISPATCHER_DEPENDENCIES.optionalCalls.map((c) => c.hook)).toContain('artifacts:publish');
    const ipc = plugins.find((p) => p.manifest.name === '@ax/ipc-http');
    expect(ipc, '@ax/ipc-http plugin').toBeDefined();
    expect(callsOf(ipc!.manifest)).toContain('artifacts:publish');
  });

  it('attachments:download-copy (TASK-1300) has one owner, @ax/attachments, and its caller channel-web', () => {
    // A web page a person downloads is sent as its guard-page copy. The hook
    // sits on the plugin's one page memory (I4); channel-web decides which
    // downloads are pages and calls it over the bus (I2).
    const plugins = createK8sPlugins(stubConfig);
    const registrants = plugins
      .filter((p) => p.manifest.registers.includes('attachments:download-copy'))
      .map((p) => p.manifest.name);
    expect(registrants).toEqual(['@ax/attachments']);
    const cw = plugins.find((p) => p.manifest.name === '@ax/channel-web')!;
    expect(cw.manifest.calls).toContain('attachments:download-copy');
    // Host-only: no IPC action reaches it, so a runner cannot call it.
    const dispatcherHooks = [
      ...DISPATCHER_DEPENDENCIES.requiredCalls,
      ...DISPATCHER_DEPENDENCIES.optionalCalls.map((c) => c.hook),
    ];
    expect(dispatcherHooks).not.toContain('attachments:download-copy');
  });

  it('conversations:agent-ids and agents:get-display-name have their one caller and are not IPC actions', () => {
    // Ruling P4: the dispatcher's ACTIONS map is private, so the pin is its
    // published dependency list. Neither host-only lookup is a hook the runner
    // can reach (no IPC action calls it) nor one the browser routes call.
    const dispatcherHooks = [
      ...DISPATCHER_DEPENDENCIES.requiredCalls,
      ...DISPATCHER_DEPENDENCIES.optionalCalls.map((c) => c.hook),
    ];
    const plugins = createK8sPlugins(stubConfig);
    const cw = plugins.find((p) => p.manifest.name === '@ax/channel-web')!;
    for (const hook of HOST_ONLY) {
      expect(dispatcherHooks, hook).not.toContain(hook);
      expect(callsOf(cw.manifest), hook).not.toContain(hook);
      // Exactly one caller in the preset: @ax/attachments.
      const callers = plugins
        .filter((p) => callsOf(p.manifest).includes(hook))
        .map((p) => p.manifest.name);
      expect(callers, hook).toEqual(['@ax/attachments']);
    }
    // And their producers are the plugins that own the data.
    const registrantOf = (hook: string) =>
      plugins.filter((p) => p.manifest.registers.includes(hook)).map((p) => p.manifest.name);
    expect(registrantOf('conversations:agent-ids')).toEqual(['@ax/conversations']);
    expect(registrantOf('agents:get-display-name')).toEqual(['@ax/agents']);
  });
});

describe('@ax/preset-k8s loads no workspace backend (TASK-995)', () => {
  // The git workspace tier is gone: no plugin of the preset registers, calls,
  // optionally calls or subscribes to a `workspace:*` hook, and the
  // conversations save-refused drain went with it. The kernel skips absent
  // optional producers, so a stale entry in a manifest would not fail
  // `every "calls" entry is satisfied` above; this pins the absence by name.
  const retired = (h: string) =>
    h.startsWith('workspace:') || h === 'conversations:drain-save-refusals';

  it('no plugin name is a workspace-git backend', () => {
    const names = createK8sPlugins(stubConfig).map((p) => p.manifest.name);
    expect(names.filter((n) => n.startsWith('@ax/workspace-git'))).toEqual([]);
  });

  it('no manifest names a retired workspace:* or drain-save-refusals hook', () => {
    const offenders: string[] = [];
    for (const p of createK8sPlugins(stubConfig)) {
      const m = p.manifest;
      const hooks = [
        ...m.registers,
        ...m.calls,
        ...(m.optionalCalls ?? []).map((c) => c.hook),
        ...m.subscribes,
      ];
      for (const h of hooks) if (retired(h)) offenders.push(`${m.name} -> ${h}`);
    }
    expect(offenders).toEqual([]);
  });

  it('the Filestore resolver is the only workspace-* plugin that loads', () => {
    const names = createK8sPlugins({
      ...stubConfig,
      filestore: { server: 'filestore.example.invalid', exportPath: '/exports/files' },
    })
      .map((p) => p.manifest.name)
      .filter((n) => n.startsWith('@ax/workspace-'));
    expect(names).toEqual(['@ax/workspace-filestore']);
  });
});

describe('loadK8sConfigFromEnv', () => {
  // Required minimum env: DATABASE_URL, AX_K8S_HOST_IPC_URL, the blob and
  // Filestore vars, and the public-facing http listener vars. Auth providers are NOT env-driven — auth-better reads
  // from the auth_providers DB table at runtime, so no auth env is needed
  // at boot.
  const HEX_KEY = '0'.repeat(64);
  const minRequired = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
    DATABASE_URL: 'postgres://u:p@db:5432/ax_next',
    AX_K8S_HOST_IPC_URL: 'http://ax-next-host.ax-next.svc:80',
    AX_BLOB_FS_ROOT: '/var/lib/ax-next/workspaces/blobs',
    AX_FILESTORE_SERVER: '10.9.8.7',
    AX_FILESTORE_EXPORT_PATH: '/vol1',
    AX_HTTP_HOST: '0.0.0.0',
    AX_HTTP_PORT: '8080',
    AX_HTTP_COOKIE_KEY: HEX_KEY,
    AX_CONTENT_ORIGIN: 'http://127.0.0.1:9091',
    AX_CONTENT_PORT: '0',
    AX_CONTENT_FRAME_ANCESTORS: 'http://localhost:9090',
    AX_HTTP_ALLOWED_ORIGINS: 'https://admin.ax-next.example',
    ...extra,
  });

  const bridgeEnv = {
    AX_APPS_BRIDGE_PLATFORM_ID: 'acme',
    AX_APPS_BRIDGE_CALLER_ISSUER: 'https://platform.example',
    AX_APPS_BRIDGE_CALLER_JWKS_URL: 'https://platform.example/jwks.json',
    AX_APPS_BRIDGE_CALLER_AUDIENCE: 'ax-bridge',
    AX_APPS_BRIDGE_CALLER_SUBJECT: 'platform-service',
    AX_APPS_BRIDGE_VIEWER_ISSUER: 'https://platform.example',
    AX_APPS_BRIDGE_VIEWER_JWKS_URL: 'https://platform.example/viewer-jwks.json',
    AX_APPS_BRIDGE_VIEWER_AUDIENCE: 'ax-bridge-viewer',
  };

  it('the bridge is off unless AX_APPS_BRIDGE_PLATFORM_ID is set', () => {
    expect(loadK8sConfigFromEnv(minRequired()).appsBridge).toBeUndefined();
  });

  it('a full AX_APPS_BRIDGE_* set becomes appsBridge, bound on AX_HTTP_HOST', () => {
    const cfg = loadK8sConfigFromEnv(minRequired({ ...bridgeEnv, AX_APPS_BRIDGE_PORT: '9192' }));
    expect(cfg.appsBridge).toMatchObject({
      platformId: 'acme',
      host: '0.0.0.0',
      port: 9192,
      caller: { issuer: 'https://platform.example', audience: 'ax-bridge', subject: 'platform-service' },
      viewer: { audience: 'ax-bridge-viewer' },
    });
  });

  it('a partial AX_APPS_BRIDGE_* set fails the boot config, naming the missing variable', () => {
    const { AX_APPS_BRIDGE_CALLER_SUBJECT: _omit, ...partial } = bridgeEnv;
    expect(() => loadK8sConfigFromEnv(minRequired(partial))).toThrow(/AX_APPS_BRIDGE_CALLER_SUBJECT/);
    const { AX_APPS_BRIDGE_PLATFORM_ID: _p, ...noId } = bridgeEnv;
    expect(() => loadK8sConfigFromEnv(minRequired(noId))).toThrow(/AX_APPS_BRIDGE_PLATFORM_ID/);
  });

  it('builds a config from the minimum required env', () => {
    const cfg = loadK8sConfigFromEnv(minRequired());
    expect(cfg.database.connectionString).toBe('postgres://u:p@db:5432/ax_next');
    expect(cfg.eventbus.connectionString).toBe('postgres://u:p@db:5432/ax_next');
    expect(cfg.session.connectionString).toBe('postgres://u:p@db:5432/ax_next');
    expect(cfg.ipc.hostIpcUrl).toBe('http://ax-next-host.ax-next.svc:80');
    expect(cfg.ipc.host).toBeUndefined();
    expect(cfg.ipc.port).toBeUndefined();
    expect(cfg.http).toEqual({
      host: '0.0.0.0',
      port: 8080,
      cookieKey: HEX_KEY,
      allowedOrigins: ['https://admin.ax-next.example'],
    });
    // auth-better needs nothing at boot — providers come from DB at runtime.
    expect(cfg.auth).toBeUndefined();
    expect(cfg.sandbox).toBeUndefined();
    expect(cfg.chat).toBeUndefined();
  });

  it('succeeds with no auth env at all (auth-better is DB-driven)', () => {
    // Regression guard: auth-better reads providers from the
    // `auth_providers` table at runtime, so a fresh boot must succeed
    // without any auth env. The operator walks the /setup wizard and
    // adds providers from the admin UI afterward.
    const cfg = loadK8sConfigFromEnv(minRequired());
    expect(cfg.auth).toBeUndefined();
  });

  it('throws when DATABASE_URL is missing', () => {
    const env = minRequired();
    delete env.DATABASE_URL;
    expect(() => loadK8sConfigFromEnv(env)).toThrowError(/DATABASE_URL/);
  });

  it('throws when AX_K8S_HOST_IPC_URL is missing', () => {
    const env = minRequired();
    delete env.AX_K8S_HOST_IPC_URL;
    expect(() => loadK8sConfigFromEnv(env)).toThrowError(/AX_K8S_HOST_IPC_URL/);
  });

  it('treats empty-string DATABASE_URL as missing', () => {
    expect(() =>
      loadK8sConfigFromEnv(minRequired({ DATABASE_URL: '' })),
    ).toThrowError(/DATABASE_URL/);
  });

  it('reads sandbox overrides from K8S_* env', () => {
    const cfg = loadK8sConfigFromEnv(
      minRequired({
        K8S_NAMESPACE: 'ax-next-runners',
        K8S_POD_IMAGE: 'ax-next/agent:1.0.0',
        K8S_RUNTIME_CLASS: 'gvisor',
        K8S_IMAGE_PULL_SECRETS: 'a, b ,c',
      }),
    );
    expect(cfg.sandbox).toEqual({
      namespace: 'ax-next-runners',
      image: 'ax-next/agent:1.0.0',
      runtimeClassName: 'gvisor',
      imagePullSecrets: ['a', 'b', 'c'],
    });
  });

  it('passes Agent Sandbox backend and served API version through the preset loader', () => {
    const cfg = loadK8sConfigFromEnv(minRequired({ K8S_SANDBOX_BACKEND: 'agent-sandbox',
      K8S_AGENT_SANDBOX_API_VERSION: 'v1alpha1' }));
    expect(cfg.sandbox).toMatchObject({ backend: 'agent-sandbox', agentSandboxApiVersion: 'v1alpha1' });
    expect(() => loadK8sConfigFromEnv(minRequired({ K8S_SANDBOX_BACKEND: 'typo' }))).toThrow(/K8S_SANDBOX_BACKEND/);
    expect(() => loadK8sConfigFromEnv(minRequired({ K8S_AGENT_SANDBOX_API_VERSION: 'typo' }))).toThrow(/K8S_AGENT_SANDBOX_API_VERSION/);
  });

  // Regression: empty K8S_RUNTIME_CLASS must be passed through as the
  // empty string so sandbox-k8s/config.ts skips its `'gvisor'` default.
  // The kind-dev posture sets `sandbox.runtimeClassName: ""` explicitly
  // so runner pod creation doesn't 403 on a cluster without gVisor; if
  // the preset treats empty as "unset", that intent is silently dropped.
  it('honors an explicit empty K8S_RUNTIME_CLASS (kind-dev posture)', () => {
    const cfg = loadK8sConfigFromEnv(
      minRequired({ K8S_RUNTIME_CLASS: '' }),
    );
    expect(cfg.sandbox?.runtimeClassName).toBe('');
  });

  // Regression: the credential-proxy cross-pod hostPath posture is opt-in
  // via K8S_PROXY_SOCKET_HOST_PATH. Without it the preset must NOT set
  // sandbox.proxySocketHostPath (which would 1) make the host stamp
  // proxy env on runner pods and 2) mount a non-existent hostPath).
  it('reads K8S_PROXY_SOCKET_HOST_PATH into sandbox.proxySocketHostPath', () => {
    const cfg = loadK8sConfigFromEnv(
      minRequired({ K8S_PROXY_SOCKET_HOST_PATH: '/var/lib/ax-next-proxy' }),
    );
    expect(cfg.sandbox?.proxySocketHostPath).toBe('/var/lib/ax-next-proxy');
  });

  it('leaves proxySocketHostPath unset when K8S_PROXY_SOCKET_HOST_PATH is empty', () => {
    const cfg = loadK8sConfigFromEnv(
      minRequired({ K8S_PROXY_SOCKET_HOST_PATH: '' }),
    );
    expect(cfg.sandbox?.proxySocketHostPath).toBeUndefined();
  });

  // Regression: AX_PROXY_CA_DIR must end up on credentialProxy.caDir so
  // the host writes its MITM root CA into the shared dir where the
  // runner expects to read it (`/var/run/ax/proxy-ca/ca.crt`).
  it('reads AX_PROXY_CA_DIR into credentialProxy.caDir', () => {
    const cfg = loadK8sConfigFromEnv(
      minRequired({ AX_PROXY_CA_DIR: '/var/run/ax/proxy-ca' }),
    );
    expect(cfg.credentialProxy?.caDir).toBe('/var/run/ax/proxy-ca');
  });

  // TASK-149: TCP-Service proxy posture (production gVisor). The chart sets
  // AX_PROXY_TCP_PORT + AX_PROXY_ADVERTISED_ENDPOINT on the host pod and
  // K8S_PROXY_ENDPOINT for the sandbox plugin.
  it('reads AX_PROXY_TCP_PORT + AX_PROXY_ADVERTISED_ENDPOINT into credentialProxy', () => {
    const cfg = loadK8sConfigFromEnv(
      minRequired({
        AX_PROXY_TCP_PORT: '8888',
        AX_PROXY_ADVERTISED_ENDPOINT:
          'tcp://ax-next-proxy.ax-next.svc.cluster.local:8888',
      }),
    );
    expect(cfg.credentialProxy?.tcpPort).toBe(8888);
    expect(cfg.credentialProxy?.advertisedEndpoint).toBe(
      'tcp://ax-next-proxy.ax-next.svc.cluster.local:8888',
    );
  });

  it('reads K8S_PROXY_ENDPOINT into sandbox.proxyEndpoint', () => {
    const cfg = loadK8sConfigFromEnv(
      minRequired({
        K8S_PROXY_ENDPOINT: 'http://ax-next-proxy.ax-next.svc.cluster.local:8888',
      }),
    );
    expect(cfg.sandbox?.proxyEndpoint).toBe(
      'http://ax-next-proxy.ax-next.svc.cluster.local:8888',
    );
  });

  // Regression (codex P2): a TCP port WITHOUT an advertised endpoint would
  // start the listener on 0.0.0.0 but advertise the undialable bind address
  // (tcp://0.0.0.0:<port> → http://0.0.0.0:<port>) to cross-pod runners. The
  // chart always sets both, but a partial env (port alone) must fail loud, not
  // ship a silently-unreachable proxy.
  it('throws when AX_PROXY_TCP_PORT is set without AX_PROXY_ADVERTISED_ENDPOINT', () => {
    expect(() =>
      loadK8sConfigFromEnv(minRequired({ AX_PROXY_TCP_PORT: '8888' })),
    ).toThrow(/advertised|AX_PROXY_ADVERTISED_ENDPOINT/i);
  });

  it('leaves the TCP proxy knobs unset when their env vars are empty (legacy hostPath default)', () => {
    const cfg = loadK8sConfigFromEnv(
      minRequired({
        AX_PROXY_TCP_PORT: '',
        AX_PROXY_ADVERTISED_ENDPOINT: '',
        K8S_PROXY_ENDPOINT: '',
      }),
    );
    expect(cfg.credentialProxy?.tcpPort).toBeUndefined();
    expect(cfg.credentialProxy?.advertisedEndpoint).toBeUndefined();
    expect(cfg.sandbox?.proxyEndpoint).toBeUndefined();
  });

  it('reads BIND_HOST and PORT into ipc.host/port', () => {
    const cfg = loadK8sConfigFromEnv(
      minRequired({ BIND_HOST: '127.0.0.1', PORT: '9090' }),
    );
    expect(cfg.ipc.host).toBe('127.0.0.1');
    expect(cfg.ipc.port).toBe(9090);
  });

  it('rejects an invalid PORT', () => {
    expect(() =>
      loadK8sConfigFromEnv(minRequired({ PORT: 'not-a-number' })),
    ).toThrowError(/PORT/);
    expect(() =>
      loadK8sConfigFromEnv(minRequired({ PORT: '0' })),
    ).toThrowError(/PORT/);
    expect(() =>
      loadK8sConfigFromEnv(minRequired({ PORT: '99999' })),
    ).toThrowError(/PORT/);
  });

  it('reads chat overrides', () => {
    const cfg = loadK8sConfigFromEnv(
      minRequired({
        AX_RUNNER_BINARY: '/opt/ax-next/runner.js',
        AX_CHAT_TIMEOUT_MS: '60000',
      }),
    );
    expect(cfg.chat).toEqual({
      runnerBinaries: { 'claude-sdk': '/opt/ax-next/runner.js' },
      chatTimeoutMs: 60000,
    });
  });

  it('rejects an invalid AX_CHAT_TIMEOUT_MS', () => {
    expect(() =>
      loadK8sConfigFromEnv(minRequired({ AX_CHAT_TIMEOUT_MS: '-1' })),
    ).toThrowError(/AX_CHAT_TIMEOUT_MS/);
  });

  it.each([
    {},
    { AX_WORKSPACE_BACKEND: 'local', AX_WORKSPACE_ROOT: '/var/lib/ax-next/workspaces' },
    {
      AX_WORKSPACE_BACKEND: 'git-protocol',
      AX_WORKSPACE_GIT_SERVER_URL: 'http://git-server:7780',
      AX_WORKSPACE_GIT_SERVER_TOKEN: 't',
    },
    // A value the old loader refused: still never a boot error now.
    { AX_WORKSPACE_BACKEND: 'sftp' },
  ])('ignores the retired AX_WORKSPACE_* env, whatever it holds (TASK-995): %j', (retiredEnv) => {
    // The chart still stamps these onto the host pod until the chart-cleanup
    // card removes them (env-shape.test.ts allowlists them). Nothing reads them.
    const cfg = loadK8sConfigFromEnv(minRequired(retiredEnv));
    const baseline = loadK8sConfigFromEnv(minRequired());
    expect(cfg).toEqual(baseline);
    expect('workspace' in cfg).toBe(false);
  });

  it('builds the artifact content origin from AX_CONTENT_* on the public listener interface', () => {
    const cfg = loadK8sConfigFromEnv(
      minRequired({
        AX_CONTENT_ORIGIN: 'https://ax-usercontent.example.net',
        AX_CONTENT_PORT: '9091',
        AX_CONTENT_FRAME_ANCESTORS: 'https://admin.ax-next.example',
      }),
    );
    expect(cfg.contentOrigin).toEqual({
      host: '0.0.0.0',
      port: 9091,
      publicOrigin: 'https://ax-usercontent.example.net',
      frameAncestors: ['https://admin.ax-next.example'],
    });
  });

  it('throws when AX_CONTENT_ORIGIN is missing', () => {
    const env = minRequired();
    delete env.AX_CONTENT_ORIGIN;
    expect(() => loadK8sConfigFromEnv(env)).toThrowError(/AX_CONTENT_ORIGIN/);
  });

  it('throws when the content origin sits under the app host', () => {
    const env = minRequired({
      AX_CONTENT_ORIGIN: 'https://c.admin.ax-next.example',
      AX_CONTENT_FRAME_ANCESTORS: 'https://admin.ax-next.example',
    });
    expect(() => loadK8sConfigFromEnv(env)).toThrowError(/AX_CONTENT_ORIGIN/);
  });

  it('throws when AX_HTTP_HOST is missing', () => {
    const env = minRequired();
    delete env.AX_HTTP_HOST;
    expect(() => loadK8sConfigFromEnv(env)).toThrowError(/AX_HTTP_HOST/);
  });

  it('throws when AX_HTTP_PORT is missing', () => {
    const env = minRequired();
    delete env.AX_HTTP_PORT;
    expect(() => loadK8sConfigFromEnv(env)).toThrowError(/AX_HTTP_PORT/);
  });

  it('throws when AX_HTTP_PORT is non-numeric', () => {
    expect(() =>
      loadK8sConfigFromEnv(minRequired({ AX_HTTP_PORT: 'http' })),
    ).toThrowError(/AX_HTTP_PORT/);
  });

  it('throws when AX_HTTP_COOKIE_KEY is missing', () => {
    const env = minRequired();
    delete env.AX_HTTP_COOKIE_KEY;
    expect(() => loadK8sConfigFromEnv(env)).toThrowError(/AX_HTTP_COOKIE_KEY/);
  });

  it('treats empty AX_HTTP_ALLOWED_ORIGINS as no allow-list', () => {
    const cfg = loadK8sConfigFromEnv(minRequired({ AX_HTTP_ALLOWED_ORIGINS: '' }));
    expect(cfg.http.allowedOrigins).toEqual([]);
  });

  it('parses comma-separated AX_HTTP_ALLOWED_ORIGINS, trimming whitespace', () => {
    const cfg = loadK8sConfigFromEnv(
      minRequired({ AX_HTTP_ALLOWED_ORIGINS: ' a , b ,c' }),
    );
    expect(cfg.http.allowedOrigins).toEqual(['a', 'b', 'c']);
  });

  it('reads AX_AUTH_SESSION_LIFETIME_SECONDS', () => {
    const cfg = loadK8sConfigFromEnv(
      minRequired({ AX_AUTH_SESSION_LIFETIME_SECONDS: '3600' }),
    );
    expect(cfg.auth?.sessionLifetimeSeconds).toBe(3600);
  });

  it('rejects invalid AX_AUTH_SESSION_LIFETIME_SECONDS', () => {
    expect(() =>
      loadK8sConfigFromEnv(
        minRequired({ AX_AUTH_SESSION_LIFETIME_SECONDS: '-1' }),
      ),
    ).toThrowError(/AX_AUTH_SESSION_LIFETIME_SECONDS/);
  });

  describe('loadK8sConfigFromEnv — titles + host LLM tools', () => {
    it('always sets cfg.titles with the default model (titles no longer gated on ANTHROPIC_API_KEY)', () => {
      const cfg = loadK8sConfigFromEnv(minRequired());
      expect(cfg.titles).toEqual({ model: DEFAULT_TITLE_MODEL });
    });

    it('leaves cfg.hostLlmTools unset when ANTHROPIC_API_KEY is unset', () => {
      const cfg = loadK8sConfigFromEnv(minRequired());
      expect(cfg.hostLlmTools).toBeUndefined();
    });

    it('sets cfg.hostLlmTools when ANTHROPIC_API_KEY is set', () => {
      const cfg = loadK8sConfigFromEnv(minRequired({ ANTHROPIC_API_KEY: 'sk-ant-stub' }));
      expect(cfg.hostLlmTools).toBe(true);
      // titles still configured (it always is now).
      expect(cfg.titles).toEqual({ model: DEFAULT_TITLE_MODEL });
    });

    it('respects AX_TITLE_MODEL when set', () => {
      const cfg = loadK8sConfigFromEnv(minRequired({
        AX_TITLE_MODEL: 'anthropic/claude-sonnet-4-7',
      }));
      expect(cfg.titles).toEqual({ model: 'anthropic/claude-sonnet-4-7' });
    });

    it('treats empty AX_TITLE_MODEL as unset (defaults applied)', () => {
      const cfg = loadK8sConfigFromEnv(minRequired({
        AX_TITLE_MODEL: '',
      }));
      expect(cfg.titles).toEqual({ model: DEFAULT_TITLE_MODEL });
    });
  });
});

describe('createK8sPlugins — title + host-LLM-tools plugins', () => {
  it('ALWAYS loads @ax/llm-anthropic + @ax/llm-openrouter + @ax/conversation-titles (even with no titles/hostLlmTools config)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const names = plugins.map((p) => p.manifest.name);
    expect(names).toContain('@ax/llm-anthropic');
    // PR 4 (invariant 3 — no half-wired plugins): the OpenRouter provider
    // loads on the SAME terms as Anthropic here, so the model picker, the
    // titles path and the orchestrator's egress derivation all see it.
    expect(names).toContain('@ax/llm-openrouter');
    expect(names).toContain('@ax/conversation-titles');
    // The host-LLM-tools bundle stays OFF without cfg.hostLlmTools.
    expect(names).not.toContain('@ax/web-tools');
    for (const n of names) expect(n).not.toMatch(/^@ax\/memory-strata/);
  });

  it.each(['@ax/llm-anthropic', '@ax/llm-openrouter'])(
    'loads %s in credentialResolution mode (declares credentials:get as an optionalCall)',
    (name) => {
      const plugins = createK8sPlugins(stubConfig);
      const llm = plugins.find((p) => p.manifest.name === name);
      expect(llm).toBeDefined();
      expect(llm!.manifest.optionalCalls).toEqual([
        expect.objectContaining({ hook: 'credentials:get' }),
        expect.objectContaining({ hook: 'usage:check' }),
      ]);
    },
  );

  it('loads the host-LLM-tools bundle (web-tools; Strata is gone, TASK-608) when cfg.hostLlmTools is set', () => {
    const plugins = createK8sPlugins({
      ...stubConfig,
      hostLlmTools: true,
    });
    const names = plugins.map((p) => p.manifest.name);
    expect(names).toContain('@ax/llm-anthropic');
    expect(names).toContain('@ax/conversation-titles');
    expect(names).toContain('@ax/web-tools');
    for (const n of names) expect(n).not.toMatch(/^@ax\/memory-strata/);
  });

  it('passes cfg.titles.model into the conversation-titles plugin manifest', () => {
    const plugins = createK8sPlugins({
      ...stubConfig,
      titles: { model: 'anthropic/claude-sonnet-4-7' },
    });
    const titlesPlugin = plugins.find(
      (p) => p.manifest.name === '@ax/conversation-titles',
    );
    expect(titlesPlugin).toBeDefined();
    expect(titlesPlugin!.manifest.calls).toContain('llm:call:anthropic');
  });

  it('accepts an openrouter titles.model now that the preset ships that registrant', () => {
    // PR 4 widened the guard from `startsWith('anthropic/')` to the set of
    // providers the preset actually pushes an `llm:call:<provider>`
    // registrant for. `openrouter/` is now in that set.
    const plugins = createK8sPlugins({
      ...stubConfig,
      titles: { model: 'openrouter/x-ai/grok-4.6' },
    });
    const titlesPlugin = plugins.find(
      (p) => p.manifest.name === '@ax/conversation-titles',
    );
    expect(titlesPlugin).toBeDefined();
    expect(titlesPlugin!.manifest.calls).toContain('llm:call:openrouter');
  });

  it('throws invalid-config when titles.model names a provider with no registrant', () => {
    // The guard must stay LOUD for a provider the preset does not load: an
    // unregistered `llm:call:<provider>` would otherwise surface as an opaque
    // topo-sort failure at bootstrap (or a silent per-call miss at the first
    // title). The message names the offending value AND the accepted set.
    let err: unknown;
    try {
      createK8sPlugins({ ...stubConfig, titles: { model: 'openai/gpt-4' } });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(Error);
    const message = (err as Error).message;
    expect(message).toMatch(/openai\/gpt-4/);
    expect(message).toMatch(/'anthropic\/<model-id>'/);
    expect(message).toMatch(/'openrouter\/<model-id>'/);
  });
});

describe('@ax/preset-k8s — allow_user_installed_skills flag (TASK-38)', () => {
  const HEX_KEY = '0'.repeat(64);
  const baseEnv = (): NodeJS.ProcessEnv => ({
    DATABASE_URL: 'postgres://u:p@db:5432/ax_next',
    AX_K8S_HOST_IPC_URL: 'http://ax-next-host.ax-next.svc:80',
    AX_BLOB_FS_ROOT: '/var/lib/ax-next/workspaces/blobs',
    AX_FILESTORE_SERVER: '10.9.8.7',
    AX_FILESTORE_EXPORT_PATH: '/vol1',
    AX_HTTP_HOST: '0.0.0.0',
    AX_HTTP_PORT: '9090',
    AX_HTTP_COOKIE_KEY: HEX_KEY,
    AX_CONTENT_ORIGIN: 'http://127.0.0.1:9091',
    AX_CONTENT_PORT: '0',
    AX_CONTENT_FRAME_ANCESTORS: 'http://localhost:9090',
    AX_HTTP_ALLOWED_ORIGINS: '',
  });

  it('reads AX_ALLOW_USER_INSTALLED_SKILLS=true into config.allowUserInstalledSkills', () => {
    const cfg = loadK8sConfigFromEnv({ ...baseEnv(), AX_ALLOW_USER_INSTALLED_SKILLS: 'true' });
    expect(cfg.allowUserInstalledSkills).toBe(true);
  });

  it('leaves allowUserInstalledSkills unset when the env var is absent', () => {
    const cfg = loadK8sConfigFromEnv(baseEnv());
    expect(cfg.allowUserInstalledSkills).toBeUndefined();
  });

  it.each(['false', '0', '', 'TRUE-ish', 'yes'])(
    'leaves allowUserInstalledSkills unset for non-"true" value %j',
    (val) => {
      const cfg = loadK8sConfigFromEnv({ ...baseEnv(), AX_ALLOW_USER_INSTALLED_SKILLS: val });
      expect(cfg.allowUserInstalledSkills).toBeUndefined();
    },
  );

  it('accepts case-insensitive "TRUE"', () => {
    const cfg = loadK8sConfigFromEnv({ ...baseEnv(), AX_ALLOW_USER_INSTALLED_SKILLS: 'TRUE' });
    expect(cfg.allowUserInstalledSkills).toBe(true);
  });

  // TASK-1100 -- chart connectorDirectory.* -> AX_CONNECTOR_DIRECTORY_*.
  it('reads AX_CONNECTOR_DIRECTORY_ENABLED=true into config.connectorDirectory', () => {
    const cfg = loadK8sConfigFromEnv({ ...baseEnv(), AX_CONNECTOR_DIRECTORY_ENABLED: 'true' });
    expect(cfg.connectorDirectory).toEqual({ enabled: true, verifiedPublishersOnly: false });
  });

  it('leaves connectorDirectory unset when none of the three is set', () => {
    expect(loadK8sConfigFromEnv(baseEnv()).connectorDirectory).toBeUndefined();
  });

  it.each(['false', '0', '', 'TRUE-ish', 'yes'])(
    'leaves connectorDirectory unset for a non-"true" ENABLED value %j',
    (val) => {
      const cfg = loadK8sConfigFromEnv({ ...baseEnv(), AX_CONNECTOR_DIRECTORY_ENABLED: val });
      expect(cfg.connectorDirectory).toBeUndefined();
    },
  );

  it('accepts a case-insensitive "TRUE" for the directory', () => {
    const cfg = loadK8sConfigFromEnv({ ...baseEnv(), AX_CONNECTOR_DIRECTORY_ENABLED: 'TRUE' });
    expect(cfg.connectorDirectory?.enabled).toBe(true);
  });

  it('reads VERIFIED_ONLY alone as enabled:false, verifiedPublishersOnly:true', () => {
    const cfg = loadK8sConfigFromEnv({ ...baseEnv(), AX_CONNECTOR_DIRECTORY_VERIFIED_ONLY: 'true' });
    expect(cfg.connectorDirectory).toEqual({ enabled: false, verifiedPublishersOnly: true });
  });

  it('passes REGISTRY_URL through verbatim with enabled:false', () => {
    const cfg = loadK8sConfigFromEnv({
      ...baseEnv(),
      AX_CONNECTOR_DIRECTORY_REGISTRY_URL: 'https://sub.example/registry',
    });
    expect(cfg.connectorDirectory).toEqual({
      enabled: false,
      verifiedPublishersOnly: false,
      registryUrl: 'https://sub.example/registry',
    });
  });
});

describe('@ax/preset-k8s — builtin skills gate (TASK-7)', () => {
  // Note: builtinSkills are passed into createChatOrchestratorPlugin() via closure
  // and are not exposed on the returned Plugin object — there is no manifest seam
  // to inspect. We therefore assert the gate at the loader boundary: spy on
  // loadBuiltinSkills() to verify it is called in open mode and NOT called in
  // closed mode.
  it('calls loadBuiltinSkills() when allowUserInstalledSkills is true', () => {
    const spy = vi.spyOn(builtinSkillsModule, 'loadBuiltinSkills');
    try {
      createK8sPlugins({ ...stubConfig, allowUserInstalledSkills: true });
      expect(spy).toHaveBeenCalledOnce();
    } finally {
      spy.mockRestore();
    }
  });

  it.each([true, false, undefined])('tells the Skills page whether people may teach skills (%s)', (allowed) => {
    vi.mocked(createSkillsPlugin).mockClear();
    createK8sPlugins({ ...stubConfig, ...(allowed === undefined ? {} : { allowUserInstalledSkills: allowed }) });
    expect(vi.mocked(createSkillsPlugin).mock.calls).toEqual([[{ allowUserInstalledSkills: allowed === true }]]);
  });

  it.each([true, false, undefined])('and the weekly look-back, which could suggest nothing otherwise (%s)', (allowed) => {
    vi.mocked(createRoutinesPlugin).mockClear();
    createK8sPlugins({ ...stubConfig, ...(allowed === undefined ? {} : { allowUserInstalledSkills: allowed }) });
    expect(vi.mocked(createRoutinesPlugin).mock.calls).toEqual([[{ allowUserInstalledSkills: allowed === true }]]);
  });

  it('does NOT call loadBuiltinSkills() when allowUserInstalledSkills is false', () => {
    const spy = vi.spyOn(builtinSkillsModule, 'loadBuiltinSkills');
    try {
      createK8sPlugins({ ...stubConfig, allowUserInstalledSkills: false });
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('does NOT call loadBuiltinSkills() when allowUserInstalledSkills is absent', () => {
    const spy = vi.spyOn(builtinSkillsModule, 'loadBuiltinSkills');
    try {
      createK8sPlugins(stubConfig);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

// filestore-user-files (design §4) — the k8s preset loads @ax/workspace-filestore
// (the ONLY `sandbox:resolve-mounts` registrant) iff a Filestore export is
// configured, and reads it from AX_FILESTORE_*.
describe('@ax/preset-k8s — filestore mount wiring', () => {
  const HEX_KEY = '0'.repeat(64);
  const baseEnv: NodeJS.ProcessEnv = {
    DATABASE_URL: 'postgres://u:p@db:5432/ax_next',
    AX_K8S_HOST_IPC_URL: 'http://ax-next-host.ax-next.svc:80',
    AX_HTTP_HOST: '0.0.0.0',
    AX_HTTP_PORT: '9090',
    AX_HTTP_COOKIE_KEY: HEX_KEY,
    AX_CONTENT_ORIGIN: 'http://127.0.0.1:9091',
    AX_CONTENT_PORT: '0',
    AX_CONTENT_FRAME_ANCESTORS: 'http://localhost:9090',
    AX_HTTP_ALLOWED_ORIGINS: '',
    AX_BLOB_FS_ROOT: '/var/lib/ax-next/workspaces/blobs',
  };

  it('loads @ax/workspace-filestore (exactly one resolve-mounts registrant) when filestore is configured', () => {
    const plugins = createK8sPlugins({
      ...stubConfig,
      filestore: { server: '10.0.0.2', exportPath: '/vol1/agents' },
    });
    const resolvers = plugins.filter((p) =>
      p.manifest.registers.includes('sandbox:resolve-mounts'),
    );
    expect(resolvers.map((p) => p.manifest.name)).toEqual(['@ax/workspace-filestore']);
  });

  it('createK8sPlugins loads no resolver when filestore is omitted (owned sessions are then refused by the provider)', () => {
    const plugins = createK8sPlugins(stubConfig);
    const resolvers = plugins.filter((p) =>
      p.manifest.registers.includes('sandbox:resolve-mounts'),
    );
    expect(resolvers).toEqual([]);
  });

  it('the sandbox-k8s provider lists sandbox:resolve-mounts in optionalCalls', () => {
    const plugins = createK8sPlugins(stubConfig);
    const k8s = plugins.find((p) => p.manifest.name === '@ax/sandbox-k8s');
    expect(
      (k8s!.manifest.optionalCalls ?? []).map((oc) => oc.hook),
    ).toContain('sandbox:resolve-mounts');
  });

  it('sandbox-k8s optional-calls sandbox:image-volumes and @ax/connectors produces it (TASK-1275)', () => {
    // An optional call never fails a boot, which is why this has to exist: if
    // @ax/connectors stopped registering the hook here, every session with dev
    // services would be refused ("image settings unreadable"), with nothing
    // failing at boot.
    const plugins = createK8sPlugins(stubConfig);
    const k8s = plugins.find((p) => p.manifest.name === '@ax/sandbox-k8s');
    expect(
      (k8s!.manifest.optionalCalls ?? []).map((oc) => oc.hook),
    ).toContain('sandbox:image-volumes');
    const producers = plugins
      .filter((p) => p.manifest.registers.includes('sandbox:image-volumes'))
      .map((p) => p.manifest.name);
    expect(producers).toEqual(['@ax/connectors']);
  });

  it('loadK8sConfigFromEnv reads AX_FILESTORE_SERVER/EXPORT_PATH/MOUNT_PATH', () => {
    const cfg = loadK8sConfigFromEnv({
      ...baseEnv,
      AX_FILESTORE_SERVER: '10.0.0.2',
      AX_FILESTORE_EXPORT_PATH: '/vol1/agents',
      AX_FILESTORE_MOUNT_PATH: '/workspace',
    });
    expect(cfg.filestore).toEqual({
      server: '10.0.0.2',
      exportPath: '/vol1/agents',
      mountPath: '/workspace',
    });
  });

  it('loadK8sConfigFromEnv throws when AX_FILESTORE_SERVER is absent', () => {
    expect(() => loadK8sConfigFromEnv(baseEnv)).toThrow(/AX_FILESTORE_SERVER is required/);
  });

  it('loadK8sConfigFromEnv treats an empty AX_FILESTORE_SERVER as absent', () => {
    // The chart's old default was server: "" — an empty string must not
    // slip through as "configured".
    expect(() =>
      loadK8sConfigFromEnv({ ...baseEnv, AX_FILESTORE_SERVER: '', AX_FILESTORE_EXPORT_PATH: '/vol1' }),
    ).toThrow(/AX_FILESTORE_SERVER is required/);
  });

  it('loadK8sConfigFromEnv throws when AX_FILESTORE_SERVER is set without AX_FILESTORE_EXPORT_PATH', () => {
    expect(() =>
      loadK8sConfigFromEnv({ ...baseEnv, AX_FILESTORE_SERVER: '10.0.0.2' }),
    ).toThrow(/AX_FILESTORE_EXPORT_PATH/);
  });
});
