import { randomBytes } from 'node:crypto';
import { promises as fs, readFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { bootstrap, HookBus, makeAgentContext, type AgentOutcome, type KernelHandle, type Plugin } from '@ax/core';
import { signCookieValue, type HttpServerPlugin } from '@ax/http-server';
import { createIpcServerPlugin } from '@ax/ipc-server';
import { createSandboxSubprocessPlugin } from '@ax/sandbox-subprocess';
import type { Offer } from '@ax/skills';
import { startTestContainer, stopPostgresContainer } from '@ax/test-harness';
import { createWorkspaceLocaldirPlugin } from '@ax/workspace-localdir';
import {
  HAVE_BINARY,
  KEY_PLACEHOLDER,
  startScriptedServer,
  type ScriptedServer,
} from '../../../../packages/agent-claude-sdk-runner/src/__tests__/scripted-model.js';
import { createK8sPlugins } from '../index.js';

// An agent offers a skill, its person says yes, and the next message has it: the
// whole preset, and each real runner in a process of its own. Only the cluster and
// the model are stand-ins. skill-offers.test.ts has what the person sees on the way.

let container: StartedPostgreSqlContainer;
let model: ScriptedServer;
let tmp: string;
let kernel: KernelHandle | undefined;

beforeAll(async () => {
  container = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine'));
}, 180_000);

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ax-offer-runners-')));
  model = await startScriptedServer();
  vi.stubEnv('AX_CREDENTIALS_KEY', '42'.repeat(32));
});

afterEach(async () => {
  await kernel?.shutdown();
  kernel = undefined;
  await model.close();
  vi.unstubAllEnvs();
  await fs.rm(tmp, { recursive: true, force: true });
});

afterAll(async () => {
  if (container) await stopPostgresContainer(container);
});

/** Stands in for the credential proxy: every sandbox reaches the scripted model, and nothing else. */
function scriptedProxy(real: Plugin): Plugin {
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

const COOKIE_KEY = randomBytes(32);

async function boot(): Promise<{ bus: HookBus; base: string }> {
  const connectionString = container.getConnectionUri();
  const plugins = createK8sPlugins({
    database: { connectionString },
    eventbus: { connectionString },
    session: { connectionString },
    blob: { backend: 'fs', root: path.join(tmp, 'blobs') },
    sandbox: { namespace: 'ax-next', image: 'ax-next/agent:stub' },
    ipc: { host: '127.0.0.1', port: 0, hostIpcUrl: 'http://127.0.0.1:80' },
    chat: { chatTimeoutMs: 60_000 },
    http: { host: '127.0.0.1', port: 0, cookieKey: COOKIE_KEY.toString('hex'), allowedOrigins: [] },
    onboarding: { publicBaseUrl: 'http://127.0.0.1:0' },
    allowUserInstalledSkills: true,
  });
  const inACluster = new Set(['@ax/sandbox-k8s', '@ax/ipc-http']);
  const bus = new HookBus();
  kernel = await bootstrap({
    bus,
    config: {},
    plugins: [
      ...plugins
        .filter((p) => !inACluster.has(p.manifest.name))
        .map((p) => (p.manifest.name === '@ax/credential-proxy' ? scriptedProxy(p) : p)),
      createSandboxSubprocessPlugin(),
      createWorkspaceLocaldirPlugin({ root: path.join(tmp, 'homes') }),
      createIpcServerPlugin(),
    ],
  });
  const web = plugins.find((p) => p.manifest.name === '@ax/http-server') as HttpServerPlugin;
  return { bus, base: `http://127.0.0.1:${web.boundPort()}` };
}

/** A person with a session. Gives what their browser sends with every request. */
async function signedIn(userId: string): Promise<Record<string, string>> {
  const token = randomBytes(24).toString('base64url');
  const db = new pg.Client({ connectionString: container.getConnectionUri() });
  await db.connect();
  try {
    await db.query('INSERT INTO auth_better_v1_users (id, email, name) VALUES ($1, $2, $1)', [userId, `${userId}@example.com`]);
    await db.query(
      `INSERT INTO auth_better_v1_sessions (id, user_id, token, expires_at) VALUES ($1, $1, $2, NOW() + INTERVAL '1 hour')`,
      [userId, token],
    );
  } finally {
    await db.end();
  }
  return { cookie: `ax_auth_session=${signCookieValue(COOKIE_KEY, token)}`, 'x-requested-with': 'ax-admin' };
}

const TOLD = 'Writes up the weekly call.';
const STEPS = '1. Open with what the harbour crew agreed.';

const RUNNERS = [
  { runner: 'claude-sdk', propose: 'mcp__ax-sandbox-tools__skill_propose', input: { skill: 'weekly-call' } },
  { runner: 'aisdk', propose: 'skill_propose', input: { name: 'weekly-call' } },
];

let danas = 0;
/** Dana's agent on one of the runners, with a draft of a skill in its home. The tests share a database, so each has a Dana of its own. */
async function danaOn(runner: string) {
  const { bus, base } = await boot();
  const ownerUserId = `dana-${(danas += 1)}`;
  const headers = await signedIn(ownerUserId);
  const setup = makeAgentContext({ sessionId: 'setup', agentId: 'setup', userId: ownerUserId });
  const { agent } = await bus.call<unknown, { agent: { id: string } }>('agents:create', setup, {
    actor: { userId: ownerUserId, isAdmin: false },
    input: { displayName: 'Fern', allowedTools: [], mcpConfigIds: [], model: 'anthropic/claude-opus-4-7', runner, visibility: 'personal' },
  });
  const chat = async () =>
    (await bus.call<unknown, { conversationId: string }>('conversations:create', setup, { userId: ownerUserId, agentId: agent.id, origin: 'web' })).conversationId;
  let messages = 0;
  /** One message of Dana's. Gives back every request the agent then made of the model. */
  const say = async (
    conversationId: string,
    content: string,
    script: Parameters<ScriptedServer['setScript']>[0],
    audience: 'private' | 'shared' = 'private',
  ): Promise<string[]> => {
    const before = model.agentCalls().length;
    model.setScript(script);
    const ctx = makeAgentContext({ sessionId: `${ownerUserId}-${(messages += 1)}`, agentId: agent.id, userId: ownerUserId, conversationId, source: 'user', audience });
    const outcome = await bus.call<unknown, AgentOutcome>('agent:invoke', ctx, { message: { role: 'user', content } });
    expect(outcome).toMatchObject({ kind: 'complete' });
    return model.agentCalls().slice(before).map((call) => call.body);
  };
  const draft = path.join(tmp, 'homes', agent.id, '.skill-draft', 'weekly-call');
  await fs.mkdir(draft, { recursive: true });
  await fs.writeFile(path.join(draft, 'SKILL.md'), `---\ntitle: Weekly call\ndescription: ${TOLD}\n---\n${STEPS}\n`);
  /** Dana's, on her pages. */
  const web = async (address: string, init: RequestInit = {}): Promise<unknown> => {
    const answer = await fetch(base + address, { ...init, headers });
    expect(answer.status).toBe(200);
    return answer.json();
  };
  const offers = async () => ((await web('/api/skill-offers')) as { offers: Offer[] }).offers;
  const save = ({ offerId }: Offer) => web(`/api/skill-offers/${offerId}`, { method: 'POST', body: JSON.stringify({ answer: 'save' }) });
  /** Whether each step in a chat failed, as the host keeps it. */
  const failed = async (conversationId: string): Promise<boolean[]> => {
    const { turns } = await bus.call<unknown, { turns: Array<{ contentBlocks: Array<{ type: string; is_error?: boolean }> }> }>('conversations:get', setup, { conversationId, userId: ownerUserId });
    return turns.flatMap((turn) => turn.contentBlocks).flatMap((block) => (block.type === 'tool_result' ? [block.is_error === true] : []));
  };
  return { chat, say, draft, offers, save, failed };
}

it.for(RUNNERS)('a skill offered in a chat works in its next message, on $runner', { timeout: 120_000 }, async ({ runner, propose, input }, { skip }) => {
  if (runner === 'claude-sdk' && !HAVE_BINARY) skip('the claude binary is not installed');
  const { chat, say, draft, offers, save } = await danaOn(runner);
  const useIt = [{ tool: 'Skill', input }, { text: 'Done.' }];
  const open = await chat();
  await say(open, 'make that a skill', [{ tool: propose, input: { path: draft, asked: true } }, { text: 'The card is there.' }]);
  const [offer] = await offers();
  expect(offer).toMatchObject({ title: 'Weekly call', steps: `${STEPS}\n` });

  // Before the yes, asking for it by name gets the agent nothing.
  const early = await say(open, 'write up the call', useIt);
  expect(early).toHaveLength(2);
  expect(early.join()).not.toContain(STEPS);
  expect(early.join()).not.toContain(TOLD);

  expect(await save(offer!)).toEqual({ status: 'saved', skillId: 'weekly-call' });

  const next = await say(open, 'now write it up', useIt);
  expect(next[0]).toContain(TOLD);
  expect(next.at(-1)).toContain(STEPS);

  // The host kept the whole chat, and the agent isn't told twice.
  const [last] = await say(open, 'thanks', [{ text: 'Bye.' }]);
  const order = ['make that a skill', 'The card is there.', 'write up the call', 'now write it up', 'thanks'].map((said) => last!.indexOf(said));
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(order).not.toContain(-1);
  expect(last!.split(TOLD)).toHaveLength(2);

  expect((await say(await chat(), 'hello', [{ text: 'Hi.' }]))[0]).toContain(TOLD);
});

// Who reads the chat is the host's to know, so a runner only passes on what it says.
it.for(RUNNERS)('where other people read the chat, the agent offers only what was asked for, and is told to keep it to itself, on $runner', { timeout: 120_000 }, async ({ runner, propose }, { skip }) => {
  if (runner === 'claude-sdk' && !HAVE_BINARY) skip('the claude binary is not installed');
  const { chat, say, draft, offers, failed } = await danaOn(runner);
  const channel = await chat();
  const offerIt = async (asked: boolean): Promise<string> =>
    (await say(channel, asked ? 'make that a skill' : 'write up the call', [{ tool: propose, input: { path: draft, asked } }, { text: 'Done.' }], 'shared')).at(-1)!;

  expect(await offerIt(false)).toContain('Offer a skill here only when the person asks for one.');
  expect(await offers()).toEqual([]);
  // The step isn't shown as done.
  expect(await failed(channel)).toEqual([true]);
  // The draft is still there, for when they do ask.
  const told = await offerIt(true);
  expect(told).toContain('Don’t name the skill here or say what its steps are');
  expect(told).not.toContain('Say in one sentence that the card is there, then carry on.');
  expect(await offers()).toMatchObject([{ title: 'Weekly call', kind: 'asked' }]);
  expect(await failed(channel)).toEqual([true, false]);
});
