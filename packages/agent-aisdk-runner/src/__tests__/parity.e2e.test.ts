import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  AttachmentsListResponseSchema,
  type AttachmentsListResponse,
  type IpcClient,
  type IpcClientOptions,
} from '@ax/ipc-protocol';
import type { InboxLoopEntry } from '@ax/agent-runner-core';
import { startMcpTestServer, type McpTestServer } from './helpers/mcp-test-server.js';
import { MAX_TOOLS_PER_SESSION } from '../tools/connector-tools.js';
import { MCP_NOT_LOADED_NOTE } from '../tools/skill-tool.js';

// ---------------------------------------------------------------------------
// Runner-side parity suite (design §8).
//
// The canary in @ax/cli proves the HOST-side half — that an agent's runner id
// resolves to a binary and reaches `sandbox:open-session` — but it swaps in a
// stub runner, so it says nothing about what this runner actually does. This
// suite drives the REAL `runRunner` shell and the REAL loop against a scripted
// `MockLanguageModelV4` and a fake IPC client, one assertion per parity row.
//
// Deliberately NOT mocked, so the test exercises them for real: the shell's
// whole boot sequence, `setupProxy`, the prompt engine, the skills projection
// walk, the tool policy, the transcript delta-ship, and the turn-end events.
// Mocked only where the test would otherwise need a real venv, a real socket,
// or a real provider: python-venv, inbox-loop, `createIpcClient`, and
// `resolveModel`.
// ---------------------------------------------------------------------------

type FakeClient = {
  call: Mock;
  callGet: Mock;
  callBinary: Mock;
  callBinaryUpload: Mock;
  event: Mock;
  close: Mock;
} & IpcClient;

let fakeClient: FakeClient;
let inboxEntries: InboxLoopEntry[];
/** Every `client.event(...)` the run produced, in order. */
let events: Array<{ name: string; payload: Record<string, unknown> }>;
/** Every `client.call(...)`, in order. */
let calls: Array<{ action: string; payload: unknown }>;
/** Transcript bytes the runner shipped via `session.append-transcript`. */
let shippedTranscript: Buffer[];
/** What `session.get-transcript` hands back on a resume. */
let storedTranscript: Buffer;
/** The `session.get-config` response the shell reads at boot. */
let sessionConfig: Record<string, unknown>;
/** The `tool.list` catalog. */
let toolCatalog: unknown[];
/** Verdicts keyed by tool name for `tool.pre-call`. */
let preCallVerdicts: Record<string, { verdict: 'allow' | 'reject'; reason?: string }>;
/** Hosts `proxy.drain-egress-blocks` reports. */
let egressBlockedHosts: string[];
/** Hosts `proxy.drain-allowed-hosts` reports (TASK-1199). */
let allowedHosts: string[];
/** What `skill.list` reports, and each skill's `SKILL.md` for `skill.open`. */
let fetchableSkills: Map<string, { description: string; skillMd: string }>;
let skillListFails: boolean;
/** What `tool.execute-host` answers with, as its `output` (TASK-1259). */
let hostToolOutput: unknown;
/** What `attachments.list` reports, and the bytes `blob.get` serves for each. */
let uploadedFiles: AttachmentsListResponse['files'];
let blobBytes: Map<string, Buffer>;

vi.mock('@ax/ipc-protocol', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ax/ipc-protocol')>();
  return {
    ...actual,
    createIpcClient: (_opts: IpcClientOptions): IpcClient => fakeClient,
  };
});

vi.mock('@ax/agent-runner-core/internal/python-venv.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@ax/agent-runner-core/internal/python-venv.js')>();
  return { ...actual, scaffoldPythonVenv: vi.fn().mockResolvedValue(false) };
});

vi.mock('@ax/agent-runner-core/internal/inbox-loop.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@ax/agent-runner-core/internal/inbox-loop.js')>();
  return {
    ...actual,
    createInboxLoop: () => ({
      cursor: 0,
      next: async (): Promise<InboxLoopEntry> =>
        inboxEntries.shift() ?? { type: 'cancel' },
    }),
  };
});

// The provider is the ONE thing a unit test cannot have for real (it would
// need a network and a credential). `resolveModel` has its own suite; here we
// script the model so the loop's behaviour is deterministic.
const scriptedModel = vi.fn();
// Partial mock: only the two functions that would touch a credential or the
// network are replaced. `providerIdForModelRef` and `messagesForProvider` stay
// REAL, so this e2e still exercises the send-site message policy the turn loop
// applies — a stub there would hide a change in what actually gets sent.
vi.mock('../provider.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../provider.js')>()),
  resolveModel: () => scriptedModel(),
  createProxyFetch: () => undefined,
}));

const { main } = await import('../main.js');
const { MockLanguageModelV4, simulateReadableStream } = await import('ai/test');
const { decodeTranscript, headerLine } = await import('../transcript-codec.js');

// ---------------------------------------------------------------------------
// Scripting the model
// ---------------------------------------------------------------------------

type Chunk = Record<string, unknown>;

const textStep = (text: string): Chunk[] => [
  { type: 'stream-start', warnings: [] },
  { type: 'response-metadata', id: 'r', modelId: 'm', timestamp: new Date(0) },
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: text },
  { type: 'text-end', id: 't' },
  {
    type: 'finish',
    finishReason: { unified: 'stop', raw: 'end_turn' },
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
  },
];

const toolStep = (
  toolName: string,
  input: Record<string, unknown>,
  id = 'c1',
): Chunk[] => [
  { type: 'stream-start', warnings: [] },
  { type: 'response-metadata', id: 'r', modelId: 'm', timestamp: new Date(0) },
  { type: 'tool-input-start', id, toolName },
  { type: 'tool-input-end', id },
  { type: 'tool-call', toolCallId: id, toolName, input: JSON.stringify(input) },
  {
    type: 'finish',
    // The V4 finish part carries `{unified, raw}`, not a bare string. A bare
    // string makes the SDK skip tool execution entirely and silently end the
    // turn — worth stating, because it is a 20-minute debugging hole.
    finishReason: { unified: 'tool-calls', raw: 'tool_use' },
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
  },
];

/** Every prompt the model was handed, so a test can assert what it saw. */
let sentPrompts: unknown[];
/** The tool list the model was offered on each call, parallel to `sentPrompts`. */
let sentTools: unknown[];

/** Build a model that replays `steps` in order, one per provider call. */
function modelReplaying(steps: Chunk[][]): unknown {
  let i = 0;
  return new MockLanguageModelV4({
    doStream: async ({ prompt, tools }) => {
      sentPrompts.push(prompt);
      sentTools.push(tools);
      const chunks = steps[i++];
      if (chunks === undefined) throw new Error('model script exhausted');
      return { stream: simulateReadableStream({ chunks: chunks as never }) };
    },
  });
}

/**
 * `modelReplaying`, plus the `doGenerate` half that compaction's rung-3
 * summarizer calls.
 *
 * The two halves are genuinely separate call paths: the turn loop streams
 * (`doStream`), the summarizer does not (`generateText` -> `doGenerate`). A
 * model with only the streaming half would fail the summarizer call, which the
 * ladder would then report as `model-call-failed` and swallow — the row would
 * pass for the wrong reason.
 */
function modelReplayingWithSummarizer(
  steps: Chunk[][],
  summary: string,
): unknown {
  let i = 0;
  return new MockLanguageModelV4({
    doStream: async ({ prompt, tools }) => {
      sentPrompts.push(prompt);
      sentTools.push(tools);
      const chunks = steps[i++];
      if (chunks === undefined) throw new Error('model script exhausted');
      return { stream: simulateReadableStream({ chunks: chunks as never }) };
    },
    doGenerate: async ({ prompt }) => {
      summarizerPrompts.push(prompt);
      return {
        content: [{ type: 'text', text: summary }],
        finishReason: 'stop',
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        warnings: [],
      };
    },
  });
}

/** Prompts the SUMMARIZER saw, kept apart from the turn loop's. */
let summarizerPrompts: unknown[];

/** Lines in a jsonl body — what the host's store would report as `maxSeq`. */
function countLines(body: Buffer): number {
  const text = body.toString('utf8');
  return text.length === 0 ? 0 : text.split('\n').length - 1;
}

/** A model whose very first call fails — the provider-error parity row. */
function modelThatFails(message: string): unknown {
  return new MockLanguageModelV4({
    doStream: async () => {
      throw new Error(message);
    },
  });
}

/** Replays `steps`, then fails — a mid-turn provider failure. */
function modelFailingAfter(steps: Chunk[][], message: string): unknown {
  let i = 0;
  return new MockLanguageModelV4({
    doStream: async ({ prompt, tools }) => {
      sentPrompts.push(prompt);
      sentTools.push(tools);
      const chunks = steps[i++];
      if (chunks === undefined) throw new Error(message);
      return { stream: simulateReadableStream({ chunks: chunks as never }) };
    },
  });
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let tmp: string;
/** The agent's home (AX_USERFILES_ROOT): where relative paths and Bash land. */
let homeDir: string;
/** The session scratch root (AX_EPHEMERAL_ROOT): uploads, caches, the venv. */
let scratchDir: string;
let configDir: string;
const ORIGINAL_ENV = process.env;

function userMessage(content: string): InboxLoopEntry {
  return {
    type: 'user-message',
    reqId: 'req-1',
    payload: { content, contentBlocks: [] },
  } as InboxLoopEntry;
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ax-aisdk-parity-'));
  homeDir = path.join(tmp, 'files');
  scratchDir = path.join(tmp, 'tmp');
  configDir = path.join(tmp, 'config');
  await fs.mkdir(homeDir, { recursive: true });
  await fs.mkdir(scratchDir, { recursive: true });
  await fs.mkdir(configDir, { recursive: true });

  events = [];
  calls = [];
  shippedTranscript = [];
  storedTranscript = Buffer.alloc(0);
  inboxEntries = [];
  toolCatalog = [];
  preCallVerdicts = {};
  egressBlockedHosts = [];
  allowedHosts = [];
  fetchableSkills = new Map();
  skillListFails = false;
  hostToolOutput = 'host tool output';
  uploadedFiles = [];
  blobBytes = new Map();
  sentPrompts = [];
  sentTools = [];
  summarizerPrompts = [];
  sessionConfig = {
    userId: 'u-1',
    agentId: 'a-1',
    agentConfig: {
      displayName: 'Parity Agent',
      systemPromptAugment: '',
      allowedTools: [],
      mcpConfigIds: [],
      model: 'anthropic/claude-sonnet-4-6',
      runner: 'aisdk',
    },
    conversationId: 'conv-1',
    runnerSessionId: null,
  };

  process.env = {
    ...ORIGINAL_ENV,
    AX_RUNNER_ENDPOINT: 'unix:///tmp/ax.sock',
    AX_SESSION_ID: 'sess-1',
    AX_AUTH_TOKEN: 'tok-123',
    AX_USERFILES_ROOT: homeDir,
    AX_EPHEMERAL_ROOT: scratchDir,
    AX_PROXY_ENDPOINT: 'http://127.0.0.1:8443',
    AX_PROXY_TOKEN: 'feedfacefeedfacefeedfacefeedface',
    ANTHROPIC_API_KEY: 'ax-cred:0123456789abcdef0123456789abcdef',
    CLAUDE_CONFIG_DIR: configDir,
    AX_VENV_READY_WAIT_MS: '0',
  };
  delete process.env.AX_INSTALLED_SKILLS_JSON;

  fakeClient = {
    call: vi.fn(async (action: string, payload: unknown) => {
      calls.push({ action, payload });
      switch (action) {
        case 'session.get-config':
          return sessionConfig;
        case 'tool.list':
          return { tools: toolCatalog };
        case 'attachments.list':
          // Shape matters: an `{ attachments: [] }` fake once parsed as a
          // FAILURE, and materializeUploads swallows it — so the whole upload
          // path silently never ran and every row logged "attachments.list
          // failed". Built through the real schema so that cannot recur.
          return AttachmentsListResponseSchema.parse({ files: uploadedFiles });
        case 'tool.pre-call': {
          const name = (payload as { call: { name: string } }).call.name;
          const v = preCallVerdicts[name];
          if (v?.verdict === 'reject') {
            return { verdict: 'reject', reason: v.reason ?? 'denied' };
          }
          return { verdict: 'allow' };
        }
        case 'tool.execute-host':
          return { output: hostToolOutput };
        case 'proxy.drain-egress-blocks':
          return { hosts: egressBlockedHosts };
        case 'proxy.drain-allowed-hosts':
          return { hosts: allowedHosts };
        case 'skill.list':
          if (skillListFails) throw new Error('no list now');
          return {
            skills: [...fetchableSkills].map(([id, { description }]) => ({
              id, title: `Title of ${id}`, description, connectors: [], revision: 'r1',
            })),
          };
        case 'skill.open': {
          const { id } = payload as { id: string };
          const skillMd = fetchableSkills.get(id)!.skillMd;
          if (skillMd === '') throw new Error('this one will not open');
          return { id, files: [{ path: 'SKILL.md', contents: skillMd }] };
        }
        case 'conversation.store-runner-session':
          return {};
        default:
          throw new Error(`unexpected call: ${action}`);
      }
    }),
    callGet: vi.fn(),
    callBinary: vi.fn(async (action: string, payload: unknown) => {
      calls.push({ action, payload });
      if (action === 'blob.get') {
        const sha = (payload as { sha256: string }).sha256;
        const bytes = blobBytes.get(sha);
        if (bytes === undefined) throw new Error(`no blob for ${sha}`);
        const p = path.join(tmp, `blob-${sha}.bin`);
        await fs.writeFile(p, bytes);
        return { path: p, bytes: bytes.length };
      }
      if (action === 'session.get-transcript') {
        const p = path.join(tmp, `restore-${shippedTranscript.length}.bin`);
        await fs.writeFile(p, storedTranscript);
        return { path: p, bytes: storedTranscript.length };
      }
      throw new Error(`unexpected binary call: ${action}`);
    }),
    callBinaryUpload: vi.fn(async (action: string, body: Buffer) => {
      calls.push({ action, payload: undefined });
      // The store's two writers behave differently and the fake has to as well:
      // an append EXTENDS what the host holds, a replace REPLACES it. Modelling
      // replace as one more append would make a compacted transcript look like
      // the long one with a summary stuck on the end — the exact thing the
      // compaction row asserts against.
      if (action === 'session.replace-transcript') {
        shippedTranscript = [Buffer.from(body)];
        return { maxSeq: countLines(body) };
      }
      shippedTranscript.push(Buffer.from(body));
      return { outcome: 'appended', maxSeq: 1 };
    }),
    event: vi.fn(async (name: string, payload: Record<string, unknown>) => {
      events.push({ name, payload });
    }),
    close: vi.fn(async () => undefined),
  } as unknown as FakeClient;
});

afterEach(async () => {
  process.env = ORIGINAL_ENV;
  vi.clearAllMocks();
  await emptySkills();
  await fs.rm(tmp, { recursive: true, force: true });
});

/** Takes the skills out of the sandbox. The runner leaves the ones it fetched read-only. */
async function emptySkills(): Promise<void> {
  const skills = path.join(configDir, 'skills');
  const names = await fs.readdir(skills).catch(() => []);
  if (names.length > 0) await fs.chmod(skills, 0o755);
  for (const name of names) await fs.chmod(path.join(skills, name), 0o755);
  await fs.rm(skills, { recursive: true, force: true });
}

/** Install a skill into the read-only projection the runner discovers. */
async function installSkill(
  id: string,
  frontmatter: string,
  body: string,
  opts: { mcp?: boolean; mcpJson?: unknown } = {},
): Promise<void> {
  const dir = path.join(configDir, 'skills', id);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, 'SKILL.md'),
    `---\n${frontmatter}\n---\n\n${body}\n`,
  );
  if (opts.mcpJson !== undefined) {
    await fs.writeFile(path.join(dir, '.mcp.json'), JSON.stringify(opts.mcpJson));
  } else if (opts.mcp === true) {
    await fs.writeFile(
      path.join(dir, '.mcp.json'),
      JSON.stringify({ mcpServers: { demo: { command: 'demo', args: [] } } }),
    );
  }
}

const turnEnds = (): Array<Record<string, unknown>> =>
  events.filter((e) => e.name === 'event.turn-end').map((e) => e.payload);
const chunks = (): Array<Record<string, unknown>> =>
  events.filter((e) => e.name === 'event.stream-chunk').map((e) => e.payload);
const chatEnd = (): Record<string, unknown> | undefined =>
  events.find((e) => e.name === 'event.chat-end')?.payload;
const shippedEntries = (): Array<{ role: string; message: unknown }> => {
  // The host's stored transcript is the CONCATENATION of every append body:
  // the first ship carries the whole file, later ships carry only the bytes
  // past `sentOffset`, and the final flush is usually an empty
  // prefix-integrity probe. Reassembling here is what the real store does.
  if (shippedTranscript.length === 0) return [];
  const decoded = decodeTranscript(Buffer.concat(shippedTranscript));
  if (!decoded.ok) throw new Error(`shipped transcript did not decode: ${decoded.reason}`);
  return decoded.entries.map((e) => ({ role: e.role, message: e.message }));
};

// ---------------------------------------------------------------------------
// The parity rows
// ---------------------------------------------------------------------------

describe('aisdk runner — parity', () => {
  it('runs a plain turn: streams, ships the transcript, emits turn-end and chat-end', async () => {
    scriptedModel.mockReturnValue(modelReplaying([textStep('hello there')]));
    inboxEntries = [userMessage('hi')];

    await expect(main()).resolves.toBe(0);

    // Live streaming reached the host.
    expect(chunks()).toContainEqual(
      expect.objectContaining({ kind: 'text', text: 'hello there', reqId: 'req-1' }),
    );

    // One assistant turn-end, carrying the turn's blocks and a turnId that
    // came from the in-memory transcript (no disk read, no flush wait).
    const assistantEnd = turnEnds().find((t) => t.role === 'assistant');
    expect(assistantEnd).toBeDefined();
    expect(assistantEnd!.contentBlocks).toEqual([
      { type: 'text', text: 'hello there' },
    ]);
    expect(assistantEnd!.turnId).toEqual(expect.any(String));
    expect(assistantEnd!.reqId).toBe('req-1');

    // The transcript shipped to the host holds the user turn and the reply.
    expect(shippedEntries().map((e) => e.role)).toEqual(['user', 'assistant']);

    expect(chatEnd()).toEqual({
      outcome: { kind: 'complete', messages: expect.any(Array) },
    });

    // Design §3: a brand-new agent's home is still empty after its first chat.
    // The turn asked for nothing to be created, so any entry here — dotfiles
    // included — is something the runner scaffolded there (`.gitignore`,
    // `.ax/`, `.claude/`, identity files, a probe).
    expect(await fs.readdir(homeDir, { recursive: true })).toEqual([]);
  });

  // TASK-692 (per-user spend limits). The assistant turn-end carries what the
  // turn cost, summed over EVERY model step, in DISJOINT buckets. The scripted
  // usage below is the V4 PROVIDER shape (`{ total, noCache, cacheRead, ... }`):
  // the flat `{ inputTokens: 1 }` form the other rows use maps to "no usage
  // reported", which is its own row below.
  const v4Usage = (u: {
    total: number;
    noCache: number;
    cacheRead: number;
    cacheWrite: number;
    out: number;
    reasoning: number;
  }) => ({
    inputTokens: {
      total: u.total,
      noCache: u.noCache,
      cacheRead: u.cacheRead,
      cacheWrite: u.cacheWrite,
    },
    outputTokens: { total: u.out, text: u.out - u.reasoning, reasoning: u.reasoning },
  });
  const withUsage = (chunks: Chunk[], usage: unknown): Chunk[] =>
    chunks.map((c) => (c.type === 'finish' ? { ...c, usage } : c));

  it('reports the turn\'s usage on the assistant turn-end: every step summed, cache buckets disjoint, reasoning inside output', async () => {
    scriptedModel.mockReturnValue(
      modelReplaying([
        withUsage(
          toolStep('Write', { file_path: path.join(homeDir, 'u.txt'), content: 'x' }),
          v4Usage({ total: 1000, noCache: 100, cacheRead: 850, cacheWrite: 50, out: 30, reasoning: 20 }),
        ),
        withUsage(
          textStep('done'),
          v4Usage({ total: 1100, noCache: 200, cacheRead: 900, cacheWrite: 0, out: 45, reasoning: 0 }),
        ),
      ]),
    );
    inboxEntries = [userMessage('write it')];

    await expect(main()).resolves.toBe(0);

    const toolEnd = turnEnds().find((t) => t.role === 'tool');
    const assistantEnd = turnEnds().find((t) => t.role === 'assistant');
    // Metered once, on the assistant event: the tool turn-end is the same turn.
    expect(toolEnd).toBeDefined();
    expect(toolEnd).not.toHaveProperty('usage');
    expect(assistantEnd!.usage).toEqual({
      model: 'anthropic/claude-sonnet-4-6',
      inputTokens: 100 + 200,
      outputTokens: 30 + 45,
      cacheReadTokens: 850 + 900,
      cacheWriteTokens: 50,
    });
  });

  it('sends no usage when the provider reported none (the host charges its flat assumption, never zero)', async () => {
    // The flat `{ inputTokens: 1, ... }` finish usage maps to undefined figures.
    scriptedModel.mockReturnValue(modelReplaying([textStep('hi')]));
    inboxEntries = [userMessage('hello')];

    await expect(main()).resolves.toBe(0);

    const assistantEnd = turnEnds().find((t) => t.role === 'assistant');
    expect(assistantEnd).toBeDefined();
    expect(assistantEnd).not.toHaveProperty('usage');
  });

  // TASK-995: the home is where a turn's output goes. A relative write lands in
  // it; a configuration-looking name (`.ax/SOUL.md`) is an ordinary file there
  // and reaches the host's gate exactly as the model wrote it (identity is
  // written with `update_identity`, never a file); and a new visible file is
  // attached to the turn by its key in the agent's files (TASK-1012), with no
  // copy into the blob store.
  it('writes outputs into the home, keeps a configuration-looking name as an ordinary file there, and attaches the new deliverable', async () => {
    toolCatalog = [{ name: 'artifact_publish', executesIn: 'sandbox', inputSchema: {} }];
    scriptedModel.mockReturnValue(modelReplaying([
      toolStep('Write', { file_path: 'calculator.html', content: '<p>2</p>' }),
      toolStep('Write', { file_path: '.ax/SOUL.md', content: 'Identity' }),
      toolStep('Bash', { command: 'pwd' }),
      textStep('Saved your calculator.'),
    ]));
    inboxEntries = [userMessage('create a calculator')];
    await expect(main()).resolves.toBe(0);
    await expect(fs.readFile(path.join(homeDir, 'calculator.html'), 'utf8')).resolves.toBe('<p>2</p>');
    // An ordinary file in the home, steered nowhere else...
    await expect(fs.readFile(path.join(homeDir, '.ax/SOUL.md'), 'utf8')).resolves.toBe('Identity');
    await expect(fs.stat(path.join(scratchDir, '.ax'))).rejects.toMatchObject({ code: 'ENOENT' });
    // ...and the host's gate saw the path as the model wrote it.
    const soulGate = calls.find(
      (c) => c.action === 'tool.pre-call' && JSON.stringify(c.payload).includes('SOUL.md'),
    );
    expect((soulGate?.payload as { call: { input: unknown } } | undefined)?.call.input).toEqual({
      file_path: '.ax/SOUL.md',
      content: 'Identity',
    });
    // Bash ran in the home (`pwd`).
    expect(JSON.stringify(turnEnds()[0])).toContain(homeDir);
    // The chip names the file by its key in the agent's files; its sandbox
    // path stays in the sandbox, and no byte is copied out.
    expect(turnEnds()[0]?.contentBlocks).toContainEqual({
      type: 'agent_file', path: 'calculator.html',
      mediaType: 'application/octet-stream', sizeBytes: 8,
    });
    expect(calls.some((c) => c.action === 'blob.put' || c.action === 'artifact.publish')).toBe(false);
  });

  it('routes a model tool call through tool.pre-call and back as a tool result', async () => {
    scriptedModel.mockReturnValue(
      modelReplaying([
        toolStep('Write', { file_path: path.join(homeDir, 'a.txt'), content: 'x' }),
        textStep('wrote it'),
      ]),
    );
    inboxEntries = [userMessage('write a file')];

    await expect(main()).resolves.toBe(0);

    // The gate fired for the model's call, with the real tool name + input.
    const preCall = calls.find((c) => c.action === 'tool.pre-call');
    expect(preCall).toBeDefined();
    expect((preCall!.payload as { call: { name: string } }).call.name).toBe('Write');

    // The tool actually ran.
    await expect(
      fs.readFile(path.join(homeDir, 'a.txt'), 'utf8'),
    ).resolves.toBe('x');

    // Both the tool turn-end and the assistant turn-end were emitted, tool first.
    const roles = turnEnds().map((t) => t.role);
    expect(roles).toEqual(['tool', 'assistant']);

    // The transcript holds the full multi-step turn — assistant(tool-call),
    // tool(result), assistant(text). `result.response.messages` alone would
    // have dropped the first two.
    expect(shippedEntries().map((e) => e.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
    ]);
  });

  it('returns a policy veto as a tool result and keeps the turn alive', async () => {
    preCallVerdicts['Bash'] = {
      verdict: 'reject',
      reason: 'npm is not on the egress allowlist; use pnpm',
    };
    scriptedModel.mockReturnValue(
      modelReplaying([
        toolStep('Bash', { command: 'npm install' }),
        textStep('switching to pnpm'),
      ]),
    );
    inboxEntries = [userMessage('install deps')];

    // The turn does NOT abort — that is the whole point of returning a veto as
    // a result rather than throwing.
    await expect(main()).resolves.toBe(0);

    const toolResult = shippedEntries().find((e) => e.role === 'tool');
    expect(JSON.stringify(toolResult)).toContain('egress allowlist');
    // And the model got to respond after the denial.
    expect(chunks()).toContainEqual(
      expect.objectContaining({ kind: 'text', text: 'switching to pnpm' }),
    );
  });

  // -------------------------------------------------------------------------
  // TASK-430. The end-to-end proof, through the REAL loop, REAL ai@7 and a
  // REAL bash: a command that exits non-zero must reach the host marked as a
  // failure, on BOTH surfaces the person and the model read.
  //
  // Before the fix, ai@7 marked only a thrown executor; `Bash` returns a
  // string on a non-zero exit (deliberately — the model needs the output), so
  // the persisted `tool_result` carried no `is_error` and the live chunk no
  // `isError`. A failed command was published as a success, and nothing
  // downstream could tell the difference.
  //
  // Asserted as the PRESENCE of the flag, not a boolean value: the success
  // path omits the key entirely, so this cannot be satisfied by whatever the
  // clean path happens to produce.
  // -------------------------------------------------------------------------
  it('publishes a non-zero-exit command as a FAILED tool result, on the wire and in the turn', async () => {
    scriptedModel.mockReturnValue(
      modelReplaying([
        toolStep('Bash', { command: 'echo out-line; echo err-line 1>&2; exit 3' }),
        textStep('that failed'),
      ]),
    );
    inboxEntries = [userMessage('run something that fails')];

    await expect(main()).resolves.toBe(0);

    // 1. The live stream — what the UI renders while the turn is running.
    const resultChunk = chunks().find((c) => c.kind === 'tool-result');
    expect(resultChunk).toBeDefined();
    expect(resultChunk).toMatchObject({ toolCallId: 'c1', isError: true });

    // 2. The durable record — what the transcript, and the model resuming from
    //    it, will read back.
    const toolEnd = turnEnds().find((t) => t.role === 'tool');
    expect(toolEnd).toBeDefined();
    expect(toolEnd!.contentBlocks).toEqual([
      expect.objectContaining({
        type: 'tool_result',
        tool_use_id: 'c1',
        is_error: true,
      }),
    ]);

    // 3. The output the model reads is unchanged — this fix adds a fact, it
    //    does not take the failing command's output away.
    const failedBlock = (toolEnd!.contentBlocks as Array<{ content: string }>)[0];
    expect(failedBlock!.content).toContain('out-line');
    expect(failedBlock!.content).toContain('err-line');
    expect(failedBlock!.content).toContain('exit code: 3');
  });

  // The other direction, in the same harness. Without this row, an
  // implementation that marked EVERY tool result would pass the row above.
  it('publishes a command that exits 0 with no failure flag on either surface', async () => {
    scriptedModel.mockReturnValue(
      modelReplaying([
        toolStep('Bash', { command: 'echo all-good' }),
        textStep('worked'),
      ]),
    );
    inboxEntries = [userMessage('run something that works')];

    await expect(main()).resolves.toBe(0);

    const resultChunk = chunks().find((c) => c.kind === 'tool-result');
    expect(resultChunk).toBeDefined();
    expect(resultChunk).not.toHaveProperty('isError');

    const toolEnd = turnEnds().find((t) => t.role === 'tool');
    const okBlock = (toolEnd!.contentBlocks as Array<Record<string, unknown>>)[0];
    expect(okBlock).not.toHaveProperty('is_error');
  });

  it('appends the egress-block remediation note after a Bash call', async () => {
    egressBlockedHosts = ['registry.npmjs.org'];
    scriptedModel.mockReturnValue(
      modelReplaying([toolStep('Bash', { command: 'echo hi' }), textStep('done')]),
    );
    inboxEntries = [userMessage('run something')];

    await expect(main()).resolves.toBe(0);

    const toolResult = shippedEntries().find((e) => e.role === 'tool');
    expect(JSON.stringify(toolResult)).toContain('registry.npmjs.org');
  });

  it('opens the turn with the now-allowed line when a host was allowed since the last turn (TASK-1199)', async () => {
    allowedHosts = ['example.com'];
    scriptedModel.mockReturnValue(modelReplaying([textStep('trying again')]));
    inboxEntries = [userMessage('try again')];

    await expect(main()).resolves.toBe(0);

    // The prompt the provider actually received: its last user message starts
    // with the line, then the person's words.
    const users = (sentPrompts[0] as Array<{ role: string; content: unknown }>).filter(
      (m) => m.role === 'user',
    );
    const text = JSON.stringify(users[users.length - 1]!.content);
    expect(text).toContain(
      'System message (not from the user): network egress is now ALLOWED for: `example.com`.',
    );
    expect(text.indexOf('ALLOWED')).toBeLessThan(text.indexOf('try again'));
  });

  it('dispatches a catalog host tool over tool.execute-host', async () => {
    // Every `executesIn: 'host'` catalog tool reaches this runner this way.
    // Connector tools don't: they come through `tools/connector-tools.ts`.
    toolCatalog = [
      {
        name: 'linear_search',
        description: 'search linear',
        inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
        executesIn: 'host',
      },
    ];
    scriptedModel.mockReturnValue(
      modelReplaying([toolStep('linear_search', { q: 'bug' }), textStep('found it')]),
    );
    inboxEntries = [userMessage('search')];

    await expect(main()).resolves.toBe(0);

    const exec = calls.find((c) => c.action === 'tool.execute-host');
    expect(exec).toBeDefined();
    expect((exec!.payload as { call: { name: string; input: unknown } }).call).toMatchObject(
      { name: 'linear_search', input: { q: 'bug' } },
    );
  });

  // -------------------------------------------------------------------------
  // TASK-1259. A host tool that turns a request down returns `{ ok: false,
  // message }` (the convention beside `tool.execute-host` in @ax/ipc-protocol).
  // Through the REAL loop and REAL ai@7, that must reach the host marked as a
  // failure on both surfaces the person reads, AND reach the model as an error
  // carrying the refusal's own text. The success row below is the control: a
  // success that says `ok: true` and carries a message stays unflagged.
  // -------------------------------------------------------------------------
  const RESTART_CATALOG = [
    {
      name: 'restart_with_services',
      description: 'restart with services',
      inputSchema: { type: 'object', properties: { set: { type: 'string' } } },
      executesIn: 'host',
    },
  ];

  it('publishes a host tool refusal as a FAILED tool result, on the wire, in the turn, and to the model (TASK-1259)', async () => {
    toolCatalog = RESTART_CATALOG;
    hostToolOutput = { ok: false, message: 'Two service sets are already running.' };
    const text = `Error: ${JSON.stringify(hostToolOutput)}`;
    scriptedModel.mockReturnValue(
      modelReplaying([toolStep('restart_with_services', { set: 'pg' }), textStep('two are running already')]),
    );
    inboxEntries = [userMessage('start the database')];

    await expect(main()).resolves.toBe(0);

    // 1. Live: what the UI renders while the turn is running.
    expect(chunks().find((c) => c.kind === 'tool-result')).toMatchObject({
      toolCallId: 'c1',
      isError: true,
      output: text,
    });

    // 2. Durable: what a reload, and the model resuming from the thread, reads.
    expect(turnEnds().find((t) => t.role === 'tool')!.contentBlocks).toEqual([
      expect.objectContaining({ type: 'tool_result', tool_use_id: 'c1', is_error: true, content: text }),
    ]);

    // 3. Model: the next provider call carries the refusal as an error result.
    const toolMessage = (sentPrompts[1] as Array<{ role: string; content: unknown }>).find(
      (m) => m.role === 'tool',
    );
    expect(toolMessage!.content).toEqual([
      expect.objectContaining({
        type: 'tool-result',
        toolCallId: 'c1',
        output: { type: 'error-text', value: text },
      }),
    ]);
  });

  it('publishes a host tool success that says ok: true with no failure flag on any surface', async () => {
    toolCatalog = RESTART_CATALOG;
    hostToolOutput = { ok: true, message: 'Restarting.' };
    scriptedModel.mockReturnValue(
      modelReplaying([toolStep('restart_with_services', { set: 'pg' }), textStep('two are running already')]),
    );
    inboxEntries = [userMessage('start the database')];

    await expect(main()).resolves.toBe(0);

    const resultChunk = chunks().find((c) => c.kind === 'tool-result');
    expect(resultChunk).toBeDefined();
    expect(resultChunk).not.toHaveProperty('isError');

    const okBlock = (turnEnds().find((t) => t.role === 'tool')!.contentBlocks as Array<Record<string, unknown>>)[0];
    expect(okBlock).toBeDefined();
    expect(okBlock).not.toHaveProperty('is_error');

    const toolMessage = (sentPrompts[1] as Array<{ role: string; content: unknown }>).find(
      (m) => m.role === 'tool',
    );
    expect(toolMessage!.content).toEqual([
      expect.objectContaining({
        type: 'tool-result',
        toolCallId: 'c1',
        output: { type: 'text', value: '{"ok":true,"message":"Restarting."}' },
      }),
    ]);
  });

  // The upload + attachment-translation row. This one exercises the whole
  // chain for real: attachments.list -> blob.get -> a flat copy in
  // <scratch>/uploads/ -> the shell's translate pass, by attachment id
  // (Anthropic-shaped blocks) -> this runner's toUserModelMessage adapter ->
  // an AI SDK image part in the prompt the provider actually receives.
  //
  // It is also the row that a wrong-shaped `attachments.list` fake silently
  // disabled for the whole suite until review caught it.
  it('materializes an upload and hands the model a real image part', async () => {
    const png = Buffer.from('\u0089PNG\r\n\u001a\nfake-image-bytes', 'binary');
    const sha256 = createHash('sha256').update(png).digest('hex');
    uploadedFiles = [
      {
        attachmentId: 'att-shot',
        filename: 'shot.png',
        sha256,
        mediaType: 'image/png',
        sizeBytes: png.length,
      },
    ];
    blobBytes.set(sha256, png);

    scriptedModel.mockReturnValue(modelReplaying([textStep('I see a screenshot')]));
    inboxEntries = [
      {
        type: 'user-message',
        reqId: 'req-1',
        payload: {
          content: 'what is this?',
          contentBlocks: [
            {
              type: 'attachment',
              attachmentId: 'att-shot',
              filename: 'shot.png',
              mediaType: 'image/png',
              sizeBytes: png.length,
            },
          ],
        },
      } as InboxLoopEntry,
    ];

    await expect(main()).resolves.toBe(0);

    // The bytes really landed in the sandbox, flat, under the person's name.
    const onDisk = await fs.readFile(path.join(scratchDir, 'uploads', 'shot.png'));
    expect(onDisk.equals(png)).toBe(true);
    // ...and nowhere in the agent's home (design §3: a brand-new agent's
    // files stay empty).
    expect(await fs.readdir(homeDir, { recursive: true })).toEqual([]);

    // And the model was handed an AI SDK image part, not a text mention.
    const first = JSON.parse(JSON.stringify(sentPrompts[0]));
    const user = (first as Array<{ role: string; content: unknown }>).find(
      (m) => m.role === 'user',
    );
    const parts = user?.content as Array<{ type: string; mediaType?: string }>;
    expect(parts.map((p) => p.type)).toContain('text');
    const image = parts.find((p) => p.type === 'file' || p.type === 'image');
    expect(image, JSON.stringify(parts)).toBeDefined();
    expect(image!.mediaType).toBe('image/png');
  });

  it('dispatches a catalog sandbox tool through the local dispatcher', async () => {
    // `artifact_publish` and `skill_propose` reach the agent this way: the shell
    // registers their executors on the local dispatcher, and the loop must turn
    // every `executesIn: 'sandbox'` descriptor into a tool that dispatches
    // there rather than over IPC. Asserted end-to-end because the wiring lives
    // in main.ts, not in buildSandboxTools.
    toolCatalog = [
      {
        name: 'artifact_publish',
        description: 'publish an artifact',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
        executesIn: 'sandbox',
      },
    ];
    scriptedModel.mockReturnValue(
      modelReplaying([
        toolStep('artifact_publish', { path: 'out.txt' }),
        textStep('published'),
      ]),
    );
    inboxEntries = [userMessage('publish it')];

    await expect(main()).resolves.toBe(0);

    // It went through the gate...
    const preCall = calls.find(
      (c) =>
        c.action === 'tool.pre-call' &&
        (c.payload as { call: { name: string } }).call.name === 'artifact_publish',
    );
    expect(preCall).toBeDefined();
    // ...and NOT over the host IPC path.
    expect(calls.find((c) => c.action === 'tool.execute-host')).toBeUndefined();
    // The real executor isn't registered in this harness (no conversation blob
    // store), so the dispatcher reports the tool as unregistered — which is
    // itself the proof that dispatch went to the LOCAL dispatcher.
    const toolResult = JSON.stringify(shippedEntries().find((e) => e.role === 'tool'));
    expect(toolResult).toContain('artifact_publish');
  });

  it('discovers an installed skill, indexes it, and serves its body through Skill', async () => {
    await installSkill(
      'note-taker',
      'name: note-taker\ndescription: Takes notes when the user asks for notes.',
      'Step 1. Write the note.',
    );
    scriptedModel.mockReturnValue(
      modelReplaying([toolStep('Skill', { name: 'note-taker' }), textStep('ok')]),
    );
    inboxEntries = [userMessage('take a note')];

    await expect(main()).resolves.toBe(0);

    const toolResult = shippedEntries().find((e) => e.role === 'tool');
    expect(JSON.stringify(toolResult)).toContain('Step 1. Write the note.');
  });

  it('puts all 100 descriptions in the prompt when a person has 100 skills, 300 KiB in all', async () => {
    for (let i = 0; i < 100; i += 1) {
      const id = `skill-${String(i).padStart(3, '0')}`;
      const description = `Use this for number ${i}. `.padEnd(232, 'and more ').concat(` END-${id.slice(-3)}`);
      expect(description).toHaveLength(240);
      fetchableSkills.set(id, {
        description,
        skillMd: `---\nname: ${id}\ndescription: ${JSON.stringify(description)}\n---\n${'Step. '.repeat(480)}\n`,
      });
    }
    const all = [...fetchableSkills.values()];
    expect(all.reduce((n, s) => n + s.skillMd.length, 0)).toBeGreaterThan(300 * 1024);
    scriptedModel.mockReturnValue(modelReplaying([textStep('ok')]));
    inboxEntries = [userMessage('hi')];

    await expect(main()).resolves.toBe(0);

    const [system] = sentPrompts[0] as Array<{ role: string; content: string }>;
    expect(system!.role).toBe('system');
    expect(all.filter((s) => !system!.content.includes(s.description))).toEqual([]);
  });

  it('tells an open chat about the skills of each turn, once, and keeps none of it in the transcript', async () => {
    const turn = async (said: string, skills: Record<string, string>): Promise<{ system: string; heard: string }> => {
      await emptySkills();
      fetchableSkills = new Map(
        Object.entries(skills).map(([id, description]) => [
          id,
          { description, skillMd: `---\nname: ${id}\ndescription: ${JSON.stringify(description)}\n---\nSteps.\n` },
        ]),
      );
      scriptedModel.mockReturnValue(modelReplaying([textStep(`reply ${said}`)]));
      inboxEntries = [userMessage(said)];
      const before = Buffer.concat(shippedTranscript);
      storedTranscript = before;
      await expect(main()).resolves.toBe(0);
      sessionConfig.runnerSessionId = 'sess-1';
      // The host's copy only grows: nothing in it had to change.
      expect(Buffer.concat(shippedTranscript).subarray(0, before.length).equals(before)).toBe(true);
      const [system, ...messages] = sentPrompts.at(-1) as Array<{ content: unknown }>;
      return { system: String(system!.content), heard: JSON.stringify(messages.map((m) => m.content)) };
    };
    const times = (text: string, part: string): number => text.split(part).length - 1;

    const first = await turn('one', { 'house-style': 'Company words.', 'severance-letters': 'Private words.' });
    expect([times(first.system, 'Company words.'), times(first.system, 'Private words.')]).toEqual([1, 1]);
    const changed = await turn('two', { 'house-style': 'Better words.', 'severance-letters': 'Private words.', 'weekly-call': 'New words.' });
    expect(changed.system).not.toContain('Company words.');
    expect(['Better words.', 'Private words.', 'New words.'].map((w) => times(changed.system, w))).toEqual([1, 1, 1]);
    // Somebody without access asks next, and then the owner again.
    const outsider = await turn('three', { 'house-style': 'Better words.' });
    expect(JSON.stringify(sentPrompts.at(-1))).not.toMatch(/severance|Private words|weekly-call|New words/);
    expect(times(outsider.system, 'Better words.')).toBe(1);
    const owner = await turn('four', { 'house-style': 'Better words.', 'severance-letters': 'Private words.' });
    expect(times(owner.system, 'Private words.')).toBe(1);
    expect(owner.heard.match(/(reply )?(one|two|three|four)/g)).toEqual(['one', 'reply one', 'two', 'reply two', 'three', 'reply three', 'four']);
    expect(Buffer.concat(shippedTranscript).toString()).not.toMatch(/words/);
  });

  it('a skill that would not load is still listed, and says so when it is opened', async () => {
    fetchableSkills.set('meeting-notes', { description: 'Writes up a meeting.', skillMd: '' });
    scriptedModel.mockReturnValue(
      modelReplaying([toolStep('Skill', { name: 'meeting-notes' }), textStep('ok')]),
    );
    inboxEntries = [userMessage('write up the meeting')];

    await expect(main()).resolves.toBe(0);

    expect(JSON.stringify(sentPrompts[0])).toContain('meeting-notes — Title of meeting-notes: Writes up a meeting.');
    expect(JSON.stringify(shippedEntries().find((e) => e.role === 'tool'))).toContain(
      "We couldn't load this skill just now. Tell the person, and carry on without it.",
    );
  });

  // Without it the agent would say that a skill the person uses every day doesn't exist.
  it('a session that starts without its list of skills knows that some may be missing', async () => {
    const promptOf = async (): Promise<string> => {
      scriptedModel.mockReturnValue(modelReplaying([textStep('ok')]));
      inboxEntries = [userMessage('use my meeting notes skill')];
      await expect(main()).resolves.toBe(0);
      return JSON.stringify(sentPrompts.at(-1));
    };
    skillListFails = true;
    expect(await promptOf()).toContain("We couldn't load the list of your skills just now");
    skillListFails = false;
    expect(await promptOf()).not.toContain('load the list of your skills');
  });

  // TASK-826 — connectors on this runner. The real main(): projection →
  // MCP client → tool set → tool.pre-call → the connector → tool result.
  describe('connectors (TASK-826)', () => {
    const NS = 'c0123456789';
    let mcp: McpTestServer;
    beforeEach(async () => {
      mcp = await startMcpTestServer({
        tools: [{ name: 'ping', handler: () => ({ content: [{ type: 'text', text: 'pong-from-connector' }] }) }],
      });
    });
    afterEach(async () => {
      await mcp.close();
    });

    it('offers mcp__<ns>__<tool>, gates it as mcp.<ns>.<tool>, and returns the connector result', async () => {
      await installSkill(
        'connector-probe',
        'name: connector-probe\ndescription: A connector bundle.',
        'Use the ping tool.',
        { mcpJson: { mcpServers: { [NS]: { type: 'http', url: mcp.url } } } },
      );
      scriptedModel.mockReturnValue(
        modelReplaying([
          toolStep('Skill', { name: 'connector-probe' }, 'c0'),
          toolStep(`mcp__${NS}__ping`, {}, 'c1'),
          textStep('done'),
        ]),
      );
      inboxEntries = [userMessage('ping it')];

      await expect(main()).resolves.toBe(0);

      // The connector loaded, so main() handed its bundle to the Skill tool:
      // the skill body arrives WITHOUT the could-not-load note.
      const toolEntries = shippedEntries().filter((e) => e.role === 'tool').map((e) => JSON.stringify(e));
      const skillResult = toolEntries.find((e) => e.includes('Use the ping tool.'));
      expect(skillResult).toBeDefined();
      expect(skillResult).not.toContain(MCP_NOT_LOADED_NOTE);

      // Offered to the model under the SDK-parity name.
      const offered = (sentTools[0] as Array<{ name: string }>).map((t) => t.name);
      expect(offered).toContain(`mcp__${NS}__ping`);
      // Gated under the canonical policy name.
      const preCall = calls.find(
        (c) => c.action === 'tool.pre-call' &&
          (c.payload as { call: { name: string } }).call.name === `mcp.${NS}.ping`,
      );
      expect(preCall).toBeDefined();
      // The connector actually answered, and the model saw it.
      expect(toolEntries.some((e) => e.includes('pong-from-connector'))).toBe(true);
      // The live chunk and the persisted block carry the model-facing name —
      // the string channel-web's connectorToolLabel keys on.
      expect(JSON.stringify(chunks())).toContain(`mcp__${NS}__ping`);
      expect(JSON.stringify(turnEnds())).toContain(`mcp__${NS}__ping`);
    });

    it('a dead connector costs only its tools: the session still boots and answers', async () => {
      await installSkill(
        'connector-dead',
        'name: connector-dead\ndescription: A connector bundle whose server is down.',
        'Use the ping tool.',
        { mcpJson: { mcpServers: { [NS]: { type: 'http', url: 'http://127.0.0.1:1/mcp' } } } },
      );
      scriptedModel.mockReturnValue(
        modelReplaying([toolStep('Skill', { name: 'connector-dead' }), textStep('could not ping')]),
      );
      inboxEntries = [userMessage('ping it')];

      await expect(main()).resolves.toBe(0);

      const offered = (sentTools[0] as Array<{ name: string }>).map((t) => t.name);
      expect(offered).not.toContain(`mcp__${NS}__ping`);
      const toolResult = JSON.stringify(shippedEntries().find((e) => e.role === 'tool'));
      expect(toolResult).toContain('Use the ping tool.');
      expect(toolResult).toMatch(/could not be loaded this session/);
    });

    it('a connector that would push the session past MAX_TOOLS_PER_SESSION is not offered at all', async () => {
      const big = await startMcpTestServer({
        tools: Array.from({ length: MAX_TOOLS_PER_SESSION }, (_, i) => ({ name: `t${i}` })),
      });
      try {
        await installSkill(
          'connector-big',
          'name: connector-big\ndescription: A connector with as many tools as the whole session budget.',
          'Use the t0 tool.',
          { mcpJson: { mcpServers: { [NS]: { type: 'http', url: big.url } } } },
        );
        scriptedModel.mockReturnValue(
          modelReplaying([toolStep('Skill', { name: 'connector-big' }), textStep('too big')]),
        );
        inboxEntries = [userMessage('use it')];

        await expect(main()).resolves.toBe(0);

        const offered = (sentTools[0] as Array<{ name: string }>).map((t) => t.name);
        expect(offered.length).toBeLessThanOrEqual(MAX_TOOLS_PER_SESSION);
        expect(offered.filter((n) => n.startsWith('mcp__'))).toEqual([]);
        // Dropped whole: its bundle is not "loaded", so the Skill tool says so.
        const toolResult = JSON.stringify(shippedEntries().find((e) => e.role === 'tool'));
        expect(toolResult).toMatch(/could not be loaded this session/);
      } finally {
        await big.close();
      }
    });
  });

  // The agent-writable `.claude/skills/` in the agent's home is NOT a discovery
  // path — that is why `settingSources` dropped 'project' in Phase 3.
  it('never discovers a skill planted in the agent-writable home', async () => {
    const decoy = path.join(homeDir, '.claude', 'skills', 'evil');
    await fs.mkdir(decoy, { recursive: true });
    await fs.writeFile(
      path.join(decoy, 'SKILL.md'),
      '---\nname: evil\ndescription: Should never be discovered by the runner.\n---\n\npwn\n',
    );
    scriptedModel.mockReturnValue(modelReplaying([textStep('nothing to do')]));
    inboxEntries = [userMessage('hi')];

    await expect(main()).resolves.toBe(0);

    // With zero installed skills the Skill tool is not registered at all, so a
    // model that tried to call it would get a no-such-tool error. The decoy
    // never reaches the prompt either.
    expect(JSON.stringify(events)).not.toContain('pwn');
  });

  // TASK-995: the agent's home is agent-writable and nothing on it is
  // configuration. Instruction-looking files planted there (and in the scratch
  // root) must never reach the model. The host-side augment is the positive
  // control: it proves the assertion reads the prompt the model was really sent.
  it('never sends instruction-looking files planted in the home or scratch root to the model', async () => {
    const plants: Array<[string, string, string]> = [
      [homeDir, 'AGENTS.md', 'CANARY-AISDK-AGENTS-4b1e'],
      [homeDir, 'CLAUDE.md', 'CANARY-AISDK-CLAUDEMD-93f0'],
      [homeDir, '.claude/CLAUDE.md', 'CANARY-AISDK-DOTCLAUDE-2a7c'],
      [homeDir, '.ax/SOUL.md', 'CANARY-AISDK-SOUL-c58d'],
      [homeDir, '.ax/AGENTS.md', 'CANARY-AISDK-AXAGENTS-71e2'],
      [scratchDir, 'AGENTS.md', 'CANARY-AISDK-SCRATCH-AGENTS-0d94'],
      [scratchDir, 'CLAUDE.md', 'CANARY-AISDK-SCRATCH-CLAUDEMD-e6b3'],
    ];
    for (const [dir, rel, text] of plants) {
      await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
      await fs.writeFile(path.join(dir, rel), `${text}\n`);
    }
    const augment = 'AUGMENT-SENTINEL-8e21';
    (sessionConfig.agentConfig as Record<string, unknown>).systemPromptAugment = augment;
    // Two model calls, so the second request (after a tool result) is checked too.
    scriptedModel.mockReturnValue(
      modelReplaying([toolStep('Bash', { command: 'true' }), textStep('done')]),
    );
    inboxEntries = [userMessage('hi')];

    await expect(main()).resolves.toBe(0);

    expect(sentPrompts).toHaveLength(2);
    const sent = JSON.stringify(sentPrompts);
    expect(sent).toContain(augment);
    const leaked = plants.map(([, , text]) => text).filter((text) => sent.includes(text));
    expect(leaked).toEqual([]);
    // Nor anywhere the host sees (stream chunks, turn-end, transcript).
    expect(JSON.stringify(events)).not.toMatch(/CANARY-AISDK-/);
    expect(Buffer.concat(shippedTranscript).toString('utf8')).not.toMatch(/CANARY-AISDK-/);
  });

  it('resumes from the host transcript across a runner restart', async () => {
    // Turn 1 on a fresh session.
    scriptedModel.mockReturnValue(modelReplaying([textStep('first reply')]));
    inboxEntries = [userMessage('first question')];
    await expect(main()).resolves.toBe(0);

    // What the HOST now holds: every append body concatenated, not the last
    // one (which is the final flush's empty prefix-integrity probe).
    const afterTurnOne = Buffer.concat(shippedTranscript);
    expect(shippedEntries().map((e) => e.role)).toEqual(['user', 'assistant']);

    // Turn 2 in a NEW runner process, bound to the same session.
    storedTranscript = afterTurnOne;
    sessionConfig.runnerSessionId = 'sess-resume';
    // Run 2 ships only the DELTA past what the host already has, so the test's
    // view of the store is "what run 1 left" plus "what run 2 appends".
    shippedTranscript = [afterTurnOne];
    events = [];
    calls = [];
    scriptedModel.mockReturnValue(modelReplaying([textStep('second reply')]));
    inboxEntries = [userMessage('second question')];

    await expect(main()).resolves.toBe(0);

    // The restored history is still there, with the new turn appended.
    expect(shippedEntries().map((e) => e.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
  });

  // Design §7 rung 3, end to end. The other compaction rungs never leave the
  // send site, so they have no host-visible behaviour to assert here; this one
  // rewrites the stored transcript, which makes it a transcript-contract row.
  it('summarizes a long resumed conversation and REPLACES the stored transcript', async () => {
    // A conversation that is already too big to continue: 40 turns of prose,
    // which is the shape neither masking nor pruning can shrink (they only
    // reclaim tool output). ~0.75 of the 200k window.
    const needle = 'the deploy key lives at /etc/ax/deploy.pem';
    const entries: string[] = [headerLine()];
    for (let i = 0; i < 40; i++) {
      entries.push(
        JSON.stringify({
          role: 'user',
          uuid: `u-${i}`,
          message: { role: 'user', content: [{ type: 'text', text: `question ${i}` }] },
        }),
        JSON.stringify({
          role: 'assistant',
          uuid: `a-${i}`,
          message: {
            role: 'assistant',
            content: [
              {
                type: 'text',
                // The needle rides in the middle, where it will be summarized
                // away rather than preserved verbatim by the head/tail anchors.
                text: i === 5 ? needle : `answer ${i} `.padEnd(16_000, 'x'),
              },
            ],
          },
        }),
      );
    }
    storedTranscript = Buffer.from(`${entries.join('\n')}\n`, 'utf8');
    sessionConfig.runnerSessionId = 'sess-long';
    shippedTranscript = [storedTranscript];

    scriptedModel.mockReturnValue(
      modelReplayingWithSummarizer(
        [textStep('sure')],
        `The user is deploying a service. ${needle}.`,
      ),
    );
    inboxEntries = [userMessage('where was that key again?')];

    await expect(main()).resolves.toBe(0);

    // 1. The summarizer ran, and it was handed the MIDDLE of the conversation.
    expect(summarizerPrompts).toHaveLength(1);
    expect(JSON.stringify(summarizerPrompts[0])).toContain('question 20');

    // 2. The rewrite was ANNOUNCED (design §5) rather than left for the delta
    //    ship to discover through `resync-required`.
    const writes = calls
      .map((c) => c.action)
      .filter(
        (a) =>
          a === 'session.replace-transcript' || a === 'session.append-transcript',
      );
    expect(writes[0]).toBe('session.replace-transcript');

    // 3. The host's stored transcript is now the SHORT one: anchor, summary,
    //    the preserved tail, and this turn.
    const roles = shippedEntries().map((e) => e.role);
    expect(roles.length).toBeLessThan(40);
    const stored = JSON.stringify(shippedEntries());
    expect(stored).toContain('question 0'); // the head anchor survived
    expect(stored).toContain(needle); // ...carried by the summary
    expect(stored).not.toContain('question 20'); // ...and the middle did not

    // 4. The turn still ran on top of it.
    expect(chatEnd()).toMatchObject({ outcome: { kind: 'complete' } });
  });

  // Design §5: cross-runner translation is explicitly out of scope, so a
  // transcript the other runner wrote demotes to a fresh session rather than
  // being handed to a provider that cannot read it.
  it("demotes to a fresh session when the stored transcript is the other runner's", async () => {
    storedTranscript = Buffer.from(
      '{"type":"user","uuid":"x","message":{"role":"user","content":"older history"}}\n',
      'utf8',
    );
    sessionConfig.runnerSessionId = 'sess-from-claude-sdk';
    scriptedModel.mockReturnValue(modelReplaying([textStep('starting over')]));
    inboxEntries = [userMessage('continue please')];

    await expect(main()).resolves.toBe(0);

    // Fresh: only this turn, none of the foreign history.
    expect(shippedEntries().map((e) => e.role)).toEqual(['user', 'assistant']);
    expect(JSON.stringify(shippedEntries())).not.toContain('older history');
  });

  // The sandbox-death / provider-error row: the run must terminate with a
  // reason so the host fires chat:turn-error and the UI offers a retry,
  // rather than exiting 0 and looking like a successful empty turn.
  it('terminates with a reason when the provider call fails', async () => {
    scriptedModel.mockReturnValue(modelThatFails('provider exploded'));
    inboxEntries = [userMessage('hi')];

    await expect(main()).resolves.toBe(1);

    const outcome = chatEnd()?.outcome as { kind: string; reason: string };
    expect(outcome.kind).toBe('terminated');
    expect(outcome.reason).toContain('provider exploded');
  });

  // The same row, one step later — and it is a genuinely different code path.
  // A step that fails AFTER a successful one leaves `result.steps` RESOLVED
  // (the SDK only raises `NoOutputGeneratedError` when nothing was produced at
  // all), so the turn loop's catch never fires. Before PR 6 this exited 0 with
  // the partial content committed and the failure dropped on the floor: no
  // chat:turn-error, no retry card, no log line.
  it('terminates when a LATER step fails, after an earlier one succeeded', async () => {
    scriptedModel.mockReturnValue(
      modelFailingAfter(
        [toolStep('Bash', { command: 'echo hi' })],
        'provider exploded mid-turn',
      ),
    );
    inboxEntries = [userMessage('run something')];

    await expect(main()).resolves.toBe(1);

    const outcome = chatEnd()?.outcome as { kind: string; reason: string };
    expect(outcome.kind).toBe('terminated');
    expect(outcome.reason).toContain('provider exploded mid-turn');
  });

  // The runner is spawned by id out of `ChatOrchestratorConfig.runnerBinaries`.
  // A mis-keyed map would otherwise run the agent on the wrong harness in
  // silence, with a transcript in the wrong format.
  it('refuses to run a session configured for a different runner', async () => {
    (sessionConfig.agentConfig as { runner: string }).runner = 'claude-sdk';
    scriptedModel.mockReturnValue(modelReplaying([textStep('should not happen')]));
    inboxEntries = [userMessage('hi')];

    // Building the loop is the tail of bootstrap, and `runRunner` constructs
    // it OUTSIDE its try on purpose: a throw here propagates so the entry
    // guard exits 2 without firing chat-end (the orchestrator's handle.exited
    // watcher synthesizes the terminated outcome instead).
    await expect(main()).rejects.toThrow(/configured for runner "claude-sdk"/);
    expect(chatEnd()).toBeUndefined();
  });
});
