import { randomBytes } from 'node:crypto';
import { promises as fs, readFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, afterEach, beforeEach, expect, vi } from 'vitest';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { bootstrap, HookBus, makeAgentContext, type AgentOutcome, type KernelHandle, type Plugin } from '@ax/core';
import { signCookieValue, type HttpServerPlugin } from '@ax/http-server';
import { createIpcServerPlugin } from '@ax/ipc-server';
import { createSandboxSubprocessPlugin } from '@ax/sandbox-subprocess';
import { createSharedPostgres, startTestContainer } from '@ax/test-harness';
import { createWorkspaceLocaldirPlugin } from '@ax/workspace-localdir';
import {
  KEY_PLACEHOLDER,
  startScriptedServer,
  type ScriptedServer,
} from '../../../../packages/agent-claude-sdk-runner/src/__tests__/scripted-model.js';
import { createK8sPlugins } from '../index.js';

// Test helper (not a test): the whole preset, with a server a browser could talk to
// and each real runner in a process of its own. Only the cluster and the model are
// stand-ins.

export type Script = Parameters<ScriptedServer['setScript']>[0];
type Json = Record<string, unknown>;

/** What a sandbox was started with, and where it is. */
export interface Sandbox {
  sessionId: string;
  /** What the host put in its startup variables. */
  input: { installedSkills?: unknown[] };
  /** What its runner tells the host to say which session it is. */
  token: string;
  socketPath: string;
  /** Where the runner keeps the skills it fetched. */
  skillsDir: string;
  /** Its own scratch folder, which goes away with it. */
  scratch: string;
}

export interface Chat {
  /** One message. Gives back every request the agent then made of the model. */
  say(content: string, script: Script): Promise<string[]>;
  /** Whether each step in the chat failed, as the host keeps it. */
  failed(): Promise<boolean[]>;
  /** The sandbox that answered last. */
  sandbox(): Sandbox;
}

export interface TestAgent {
  id: string;
  /** Its files, as the agent sees them. */
  home: string;
  /** By default the owner's own, on the web. */
  chat(who?: { source?: 'user' | 'external'; audience?: 'private' | 'shared' }): Promise<Chat>;
}

export interface TestPerson {
  /** What their browser asks the server, signed in. Fails the test unless the answer is a yes. */
  web(address: string, init?: { method: string; body?: unknown }): Promise<Json>;
  agent(displayName: string, runner: string): Promise<TestAgent>;
}

export interface WholePreset {
  bus: HookBus;
  db: pg.Client;
  person(userId: string, role?: 'user' | 'admin'): Promise<TestPerson>;
  /** The host stops. Its database stays. */
  stop(): Promise<void>;
  /** Runs a file through Postgres's own psql, as a runbook does. */
  psql(file: string): Promise<{ exitCode: number; output: string }>;
}

/** The folder for a draft that this request's operating notes name. */
const draftFolder = (request: string, id: string): string => {
  const told = /Write it to `([^`]+)<id>\/SKILL\.md`/.exec(request)?.[1];
  if (told === undefined) throw new Error('the model was told no folder for a draft');
  return told + id;
};

/** The model writes a draft where its operating notes say. */
export const writeDraft = (id: string, files: Record<string, string>): Script =>
  Object.entries(files).map(([name, content]) => ({
    tool: 'Write',
    input: (request) => ({ file_path: `${draftFolder(request, id)}/${name}`, content }),
  }));

/** And offers it. `propose` is the tool's name on that runner. */
export const offerDraft = (propose: string, id: string, input: { asked: boolean; replaces?: string }): Script => [
  { tool: propose, input: (request) => ({ path: draftFolder(request, id), ...input }) },
  { text: 'Done.' },
];

/** Call once, at the top of a test file. Every `boot` starts on an empty database. */
export function useWholePreset(): { boot(): Promise<WholePreset> } {
  let server: StartedPostgreSqlContainer;
  const postgres = createSharedPostgres(async () => (server = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine'))));
  const cookieKey = randomBytes(32);
  let model: ScriptedServer;
  let tmp: string;
  let kernel: KernelHandle | undefined;
  let db: pg.Client | undefined;

  beforeEach(async () => {
    tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ax-whole-preset-')));
    model = await startScriptedServer();
    vi.stubEnv('AX_CREDENTIALS_KEY', '42'.repeat(32));
  });

  const stop = async (): Promise<void> => {
    await kernel?.shutdown();
    kernel = undefined;
  };

  afterEach(async () => {
    await stop();
    await db?.end();
    db = undefined;
    await model.close();
    vi.unstubAllEnvs();
    await fs.rm(tmp, { recursive: true, force: true });
  });

  afterAll(() => postgres.stop());

  async function boot(): Promise<WholePreset> {
    const connectionString = await postgres.database();
    const plugins = createK8sPlugins({
      database: { connectionString },
      eventbus: { connectionString },
      session: { connectionString },
      blob: { backend: 'fs', root: path.join(tmp, 'blobs') },
      sandbox: { namespace: 'ax-next', image: 'ax-next/agent:stub' },
      ipc: { host: '127.0.0.1', port: 0, hostIpcUrl: 'http://127.0.0.1:80' },
      chat: { chatTimeoutMs: 60_000 },
      http: { host: '127.0.0.1', port: 0, cookieKey: cookieKey.toString('hex'), allowedOrigins: [] },
      onboarding: { publicBaseUrl: 'http://127.0.0.1:0' },
      allowUserInstalledSkills: true,
    });
    const inACluster = new Set(['@ax/sandbox-k8s', '@ax/ipc-http']);
    const bus = new HookBus();
    const sandboxes = watchSandboxes(bus);
    kernel = await bootstrap({
      bus,
      config: {},
      plugins: [
        ...plugins
          .filter((p) => !inACluster.has(p.manifest.name))
          .map((p) => (p.manifest.name === '@ax/credential-proxy' ? scriptedProxy(p, model) : p)),
        createSandboxSubprocessPlugin(),
        createWorkspaceLocaldirPlugin({ root: path.join(tmp, 'homes') }),
        createIpcServerPlugin(),
      ],
    });
    const web = plugins.find((p) => p.manifest.name === '@ax/http-server') as HttpServerPlugin;
    const base = `http://127.0.0.1:${web.boundPort()}`;
    const client = new pg.Client({ connectionString });
    db = client;
    await client.connect();
    let messages = 0;

    const person = async (userId: string, role: 'user' | 'admin' = 'user'): Promise<TestPerson> => {
      const token = randomBytes(24).toString('base64url');
      await client.query('INSERT INTO auth_better_v1_users (id, email, name, role) VALUES ($1, $2, $1, $3)', [
        userId,
        `${userId}@example.com`,
        role,
      ]);
      await client.query(
        `INSERT INTO auth_better_v1_sessions (id, user_id, token, expires_at) VALUES ($1, $1, $2, NOW() + INTERVAL '1 hour')`,
        [userId, token],
      );
      const headers = { cookie: `ax_auth_session=${signCookieValue(cookieKey, token)}`, 'x-requested-with': 'ax-admin' };
      const setup = makeAgentContext({ sessionId: 'setup', agentId: 'setup', userId });

      return {
        async web(address, { method, body } = { method: 'GET' }) {
          const answer = await fetch(base + address, {
            method,
            headers,
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          });
          const text = await answer.text();
          expect(answer.ok, `${method} ${address}: ${answer.status} ${text}`).toBe(true);
          return JSON.parse(text) as Json;
        },
        async agent(displayName, runner) {
          const { agent } = await bus.call<unknown, { agent: { id: string } }>('agents:create', setup, {
            actor: { userId, isAdmin: false },
            input: { displayName, allowedTools: [], mcpConfigIds: [], model: 'anthropic/claude-opus-4-7', runner, visibility: 'personal' },
          });
          return {
            id: agent.id,
            home: path.join(tmp, 'homes', agent.id),
            async chat({ source = 'user', audience = 'private' } = {}) {
              const { conversationId } = await bus.call<unknown, { conversationId: string }>('conversations:create', setup, {
                userId,
                agentId: agent.id,
                origin: 'web',
              });
              return {
                async say(content, script) {
                  const before = model.agentCalls().length;
                  model.setScript(script);
                  const ctx = makeAgentContext({
                    sessionId: `${userId}-${(messages += 1)}`,
                    agentId: agent.id,
                    userId,
                    conversationId,
                    source,
                    audience,
                  });
                  const outcome = await bus.call<unknown, AgentOutcome>('agent:invoke', ctx, { message: { role: 'user', content } });
                  expect(outcome).toMatchObject({ kind: 'complete' });
                  return model.agentCalls().slice(before).map((call) => call.body);
                },
                async failed() {
                  const { turns } = await bus.call<
                    unknown,
                    { turns: Array<{ contentBlocks: Array<{ type: string; is_error?: boolean }> }> }
                  >('conversations:get', setup, { conversationId, userId });
                  return turns
                    .flatMap((turn) => turn.contentBlocks)
                    .flatMap((block) => (block.type === 'tool_result' ? [block.is_error === true] : []));
                },
                sandbox() {
                  const last = sandboxes.get(conversationId)?.at(-1);
                  expect(last, 'no sandbox was started for this chat').toBeDefined();
                  return last!;
                },
              };
            },
          };
        },
      };
    };
    const psql: WholePreset['psql'] = async (file) => {
      await server.copyContentToContainer([{ content: file, target: '/tmp/run.sql' }]);
      const database = new URL(connectionString).pathname.slice(1);
      return server.exec(['psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', server.getUsername(), '-d', database, '-f', '/tmp/run.sql']);
    };
    return { bus, db: client, person, stop, psql };
  }

  return { boot };
}

/** Stands in for the credential proxy: every sandbox reaches the scripted model, and nothing else. */
function scriptedProxy(real: Plugin, model: ScriptedServer): Plugin {
  const { name, registers } = real.manifest;
  return {
    manifest: { name, version: '0.0.0', registers, calls: [], subscribes: [] },
    init({ bus }) {
      for (const hook of registers) {
        bus.registerService(hook, name, async () => {
          if (hook !== 'proxy:open-session') return { hosts: [], blocked: [] };
          return {
            proxyEndpoint: model.proxyUrl.replace('http://', 'tcp://'),
            caCertPem: readFileSync(model.caFile, 'utf8'),
            envMap: { ANTHROPIC_API_KEY: KEY_PLACEHOLDER },
            proxyAuthToken: randomBytes(16).toString('hex'),
          };
        });
      }
    },
  };
}

/** The sandboxes each conversation got, the newest last, seen as the plugins ask for them. */
function watchSandboxes(bus: HookBus): Map<string, Sandbox[]> {
  const seen = new Map<string, Sandbox[]>();
  const tokens = new Map<string, string>();
  const call = bus.call.bind(bus) as (hook: string, ctx: { conversationId?: string }, input: unknown) => Promise<unknown>;
  bus.call = (async (hook: string, ctx: { conversationId?: string }, input: unknown) => {
    const output = await call(hook, ctx, input);
    if (hook === 'session:create') {
      const { sessionId, token } = output as { sessionId: string; token: string };
      tokens.set(sessionId, token);
    }
    if (hook === 'sandbox:open-session') {
      const { sessionId } = input as { sessionId: string };
      const socketPath = new URL((output as { runnerEndpoint: string }).runnerEndpoint).pathname;
      const of = ctx.conversationId ?? '';
      const sandbox: Sandbox = {
        sessionId,
        input: input as Sandbox['input'],
        token: tokens.get(sessionId)!,
        socketPath,
        skillsDir: path.join(path.dirname(socketPath), 'home/.ax/session/skills'),
        scratch: path.join(path.dirname(socketPath), 'ephemeral'),
      };
      seen.set(of, [...(seen.get(of) ?? []), sandbox]);
    }
    return output;
  }) as unknown as HookBus['call'];
  return seen;
}
