import * as http from 'node:http';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import type { Socket } from 'node:net';
import { promises as fs, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as tls from 'node:tls';
import { query, type Options, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { createHoldLatch, createLocalDispatcher } from '@ax/agent-runner-core';
import type { IpcClient, ToolDescriptor } from '@ax/ipc-protocol';
import { createHostMcpServer } from '../host-mcp-server.js';
import { createInterruptProcesses } from '../interrupt-processes.js';
import { readProjectedSkills } from '../projected-skills.js';
import { createSandboxMcpServer, type CreateSandboxMcpServerOptions } from '../sandbox-mcp-server.js';
import { buildSessionOptions } from '../session-options.js';

// ---------------------------------------------------------------------------
// TASK-1217 test helper (not a test): a scripted fake `/v1/messages` server
// plus a session runner that drives the REAL `claude` binary the way main.ts
// does. Used only by the TASK-1217 real-binary e2e files
// (config-dir-*, background-tasks-, slash-text-real-sdk.e2e.test.ts) and by
// host-tool-refusal-real-sdk.e2e.test.ts (TASK-1259).
//
// Why a helper: those files all need the same four things the planner's probe
// needed, and each is easy to get subtly wrong.
//
//   - The model is scripted per AGENT-LOOP call (a request that carries
//     `tools`); the CLI's own side calls (token counts, compaction summaries
//     without tools) get no step and are recorded but never consume one.
//   - Turns are sent ONE AT A TIME: `send()` resolves on that turn's `result`.
//     Yielding two prompts together makes the CLI fold or coalesce them.
//   - The prompt stream stays open (pending on a gate) between turns and after
//     the last one, like main.ts's `userMessages()`, so the CLI keeps running
//     its watchers and background tasks while a test watches for unprompted
//     calls.
//   - The CLI calls https://api.anthropic.com through a proxy whose CA it was told
//     to trust, as in production. It acts differently on any other address.
//   - The CLI's env starts from what the CALLER passes (`env: stripClaudeCodeEnv()`,
//     which real-sdk-env.test.ts scans for).
// ---------------------------------------------------------------------------

const requireFromHere = createRequire(import.meta.url);
function nativeBinaryInstalled(): boolean {
  try {
    requireFromHere.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`);
    return true;
  } catch {
    return false;
  }
}
/** False when the platform's native `claude` binary is not installed; the e2e files skip then. */
export const HAVE_BINARY = nativeBinaryInstalled();

type Input = Record<string, unknown>;
/**
 * One scripted agent-loop answer. Anything else (or no step left) is the text `ok`.
 * An input can be worked out from the request, for what only the model was told.
 */
export type Step = { tool: string; input: Input | ((request: string) => Input) } | { text: string } | Record<string, never>;

export type Call = {
  /** `Date.now()` when the request arrived. */
  t: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  /** The request carries `tools`, so it is the agent loop and not a side call. */
  agentLoop: boolean;
};

export type ScriptedServer = {
  /** The CLI's `HTTPS_PROXY`, and the CA it needs to trust. */
  proxyUrl: string;
  caFile: string;
  /** Replace the script. Only agent-loop calls consume steps. */
  setScript(steps: Step[]): void;
  /** Every model call, in order. */
  calls: Call[];
  agentCalls(): Call[];
  /** How often the CLI asked for its organization's settings, so far. */
  settingsRequests(): number;
  /** Everything the CLI asked Anthropic for that isn't a model call, in order. */
  otherRequests: string[];
  /** Every other address the CLI wanted, as `host:port`. It got none of them. */
  refused: string[];
  close(): Promise<void>;
};

const ANTHROPIC = 'api.anthropic.com';

/** The key a session gets: a placeholder. In production the credential proxy swaps it for the real one. */
export const KEY_PLACEHOLDER = `ax-cred:${'0'.repeat(32)}`;

/**
 * A proxy that plays Anthropic. It lets nothing through to anywhere else.
 * `onSettingsRequest` answers when the CLI asks for its organization's settings;
 * by default the organization has none.
 */
export async function startScriptedServer(
  onSettingsRequest: (res: http.ServerResponse) => void = (res) => res.writeHead(404).end(),
): Promise<ScriptedServer> {
  const certDir = mkdtempSync(path.join(os.tmpdir(), 'ax-scripted-ca-'));
  const keyFile = path.join(certDir, 'key.pem');
  const caFile = path.join(certDir, 'ca.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2',
    '-subj', `/CN=${ANTHROPIC}`, '-addext', `subjectAltName=DNS:${ANTHROPIC}`, '-keyout', keyFile, '-out', caFile,
  ], { stdio: 'pipe' });
  const secureContext = tls.createSecureContext({ key: readFileSync(keyFile), cert: readFileSync(caFile) });
  let settingsRequests = 0;
  const otherRequests: string[] = [];
  const refused: string[] = [];
  let script: Step[] = [];
  const calls: Call[] = [];
  let toolSeq = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString('utf8')));
    req.on('end', () => {
      const url = req.url ?? '/';
      if (!url.startsWith('/v1/messages')) otherRequests.push(`${req.method} ${url}`);
      if (url.startsWith('/api/claude_code/settings')) {
        settingsRequests += 1;
        onSettingsRequest(res);
        return;
      }
      if (url.includes('count_tokens')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ input_tokens: 10 }));
        return;
      }
      if (!url.startsWith('/v1/messages')) {
        res.writeHead(404).end();
        return;
      }
      let parsed: { tools?: unknown[]; model?: string } = {};
      try {
        parsed = JSON.parse(body) as typeof parsed;
      } catch {
        /* no body */
      }
      const agentLoop = (parsed.tools ?? []).length > 0;
      calls.push({ t: Date.now(), headers: req.headers, body, agentLoop });
      const step = agentLoop ? script.shift() : undefined;
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      const sse = (event: string, data: unknown): void => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      sse('message_start', {
        type: 'message_start',
        message: {
          id: `msg_${Date.now()}`, type: 'message', role: 'assistant',
          model: parsed.model ?? 'claude-sonnet-4-5', content: [],
          stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 },
        },
      });
      if (step !== undefined && 'tool' in step) {
        const input = typeof step.input === 'function' ? step.input(body) : step.input;
        sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_t1217_${(toolSeq += 1)}`, name: step.tool, input: {} } });
        sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
        sse('content_block_stop', { type: 'content_block_stop', index: 0 });
        sse('message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } });
      } else {
        const text = step !== undefined && 'text' in step ? step.text : 'ok';
        sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
        sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
        sse('content_block_stop', { type: 'content_block_stop', index: 0 });
        sse('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } });
      }
      sse('message_stop', { type: 'message_stop' });
      res.end();
    });
  });
  const tunnels = new Set<Socket>();
  server.on('connect', (req, socket: Socket) => {
    tunnels.add(socket);
    socket.on('close', () => tunnels.delete(socket));
    socket.on('error', () => {}); // the CLI hangs up first
    if (req.url !== `${ANTHROPIC}:443`) {
      refused.push(req.url ?? '');
      socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      return;
    }
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    const inside = new tls.TLSSocket(socket, { isServer: true, secureContext });
    inside.on('error', () => {});
    server.emit('connection', inside);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    proxyUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    caFile,
    setScript: (steps) => {
      script = [...steps];
    },
    calls,
    agentCalls: () => calls.filter((c) => c.agentLoop),
    settingsRequests: () => settingsRequests,
    otherRequests,
    refused,
    close: async () => {
      const closed = new Promise<void>((r) => server.close(() => r()));
      for (const t of tunnels) t.destroy();
      await closed;
      rmSync(certDir, { recursive: true, force: true });
    },
  };
}

export type SessionOptions = {
  server: ScriptedServer;
  /** `$CLAUDE_CONFIG_DIR`. */
  cfg: string;
  /** The agent home: HOME and the CLI's cwd. */
  files: string;
  /** The env the CLI's own is built on: `stripClaudeCodeEnv()`. */
  env: Record<string, string | undefined>;
  /** The host it asks about each tool call. By default one that allows them all. */
  client?: IpcClient;
  /** AX's own tools that run on the host, which `client` answers for. By default there are none. */
  hostTools?: ToolDescriptor[];
  /** AX's own tools that run in the sandbox. By default there are none. */
  sandboxTools?: CreateSandboxMcpServerOptions;
  /** Hooks in place of the runner's own, for the events named here. */
  hooks?: Options['hooks'];
  /** For a control: names the runner sets in the CLI's env, left out. */
  withoutEnv?: string[];
  /**
   * `false` leaves out the runner's policy settings, except how the CLI gets its key.
   * They keep out every hook but ours, so a test of what else keeps a planted hook
   * out runs without them.
   */
  withPolicy?: boolean;
  /** For a control: there is no helper. The key is in the CLI's env, or the CLI has none. */
  keyFrom?: 'env' | 'nowhere';
  /** The command that prints the key, in place of the runner's own. */
  apiKeyHelper?: string;
  /** The id of the session to resume. Its transcript is in `cfg`. */
  resume?: string;
};

export type TurnResult = {
  result: Extract<SDKMessage, { type: 'result' }>;
  /** `Date.now()` when the result reached us. */
  at: number;
};

export type Session = {
  /** Every message the CLI emitted, with arrival times. */
  messages: Array<{ t: number; m: SDKMessage }>;
  /** Send one turn and resolve on its `result` (hard cap `timeoutMs`). */
  send(content: unknown, timeoutMs?: number): Promise<TurnResult>;
  /** What the runner does when a person presses Stop. */
  stop(): Promise<void>;
  /** Make the CLI read all its settings again, as its hourly check can. */
  rereadSettings(): Promise<void>;
  /** The `system/init` messages seen so far. */
  inits(): Array<Record<string, unknown>>;
  close(): Promise<void>;
};

/**
 * Open a session on the options main.ts uses (`buildSessionOptions`), and wait for
 * the CLI to answer `initialize`. What differs from production:
 *   - the CLI's env holds this process's own variables, not the few that
 *     `setupProxy` lets through;
 *   - `send` passes the text on as it is. main.ts first runs it through
 *     `keepCliMarkupAsText` and `keepSlashAsText`;
 *   - there are no connectors, and none of AX's own tools but `hostTools` and `sandboxTools`.
 */
export async function openSession(opts: SessionOptions): Promise<Session> {
  const messages: Session['messages'] = [];
  const pending: unknown[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  async function* prompt(): AsyncGenerator<SDKUserMessage> {
    while (!closed) {
      if (pending.length === 0) await new Promise<void>((r) => (wake = r));
      if (closed) return;
      const content = pending.shift();
      yield { type: 'user', parent_tool_use_id: null, message: { role: 'user', content } } as SDKUserMessage;
    }
  }
  const processes = createInterruptProcesses();
  let exited: Promise<void> = Promise.resolve();
  const client = opts.client ?? stubIpcClient().client;
  const scratch = path.join(path.dirname(opts.files), 'scratch');
  await fs.mkdir(scratch, { recursive: true });
  const options = buildSessionOptions({
    client,
    env: { ephemeralRoot: scratch },
    agentConfig: { allowedTools: [], disallowedTools: [] },
    providerEnv: {
      ...Object.fromEntries(Object.entries(opts.env).filter((e): e is [string, string] => e[1] !== undefined)),
      CLAUDE_CONFIG_DIR: opts.cfg,
      HTTP_PROXY: opts.server.proxyUrl,
      HTTPS_PROXY: opts.server.proxyUrl,
      NO_PROXY: '',
      NODE_EXTRA_CA_CERTS: opts.server.caFile,
      SSL_CERT_FILE: opts.server.caFile,
      ANTHROPIC_API_KEY: KEY_PLACEHOLDER,
    },
    pythonVenvReady: false,
    homeDir: opts.files,
    systemPrompt: 'You are an AX agent.',
    resumeSessionId: opts.resume ?? null,
    modelId: 'claude-sonnet-4-5',
    connectorServers: {},
    hostMcpServer: createHostMcpServer({ client, tools: opts.hostTools ?? [] }),
    sandboxMcpServer: createSandboxMcpServer(opts.sandboxTools ?? { dispatcher: createLocalDispatcher(), tools: [] }),
    projectedSkills: await readProjectedSkills(opts.cfg),
    holdLatch: createHoldLatch(),
    isInterrupted: () => false,
    onHold: () => {},
    onPromptConsumed: () => processes.preserveStartupProcesses(),
    spawnClaudeCodeProcess: (spawnOptions) => {
      const child = processes.spawn(spawnOptions);
      exited = new Promise<void>((r) => child.on('exit', () => r()));
      return child;
    },
  });
  for (const name of opts.withoutEnv ?? []) delete options.env?.[name];
  const { apiKeyHelper, ...policy } = options.managedSettings ?? {};
  options.managedSettings = {
    ...(opts.withPolicy === false ? {} : policy),
    ...(opts.keyFrom === undefined ? { apiKeyHelper: opts.apiKeyHelper ?? apiKeyHelper } : {}),
  };
  if (opts.keyFrom === 'env') options.env = { ...options.env, ANTHROPIC_API_KEY: KEY_PLACEHOLDER };
  options.hooks = { ...options.hooks, ...opts.hooks };
  const q = query({ prompt: prompt(), options });
  let waiter: ((r: TurnResult) => void) | undefined;
  const pump = (async () => {
    try {
      for await (const m of q) {
        messages.push({ t: Date.now(), m });
        if (m.type === 'result') {
          const w = waiter;
          waiter = undefined;
          w?.({ result: m, at: Date.now() });
        }
      }
    } catch {
      /* closed */
    }
  })();
  await q.initializationResult();
  return {
    messages,
    send: (content, timeoutMs = 30_000) =>
      new Promise<TurnResult>((resolve, reject) => {
        if (waiter !== undefined) {
          reject(new Error('a turn is already in flight; turns are sent one at a time'));
          return;
        }
        const timer = setTimeout(() => {
          waiter = undefined;
          reject(new Error(`no result for the turn within ${timeoutMs}ms`));
        }, timeoutMs);
        waiter = (r) => {
          clearTimeout(timer);
          resolve(r);
        };
        pending.push(content);
        wake?.();
      }),
    stop: () => processes.stop(() => q.interrupt()),
    rereadSettings: () => q.applyFlagSettings({ cleanupPeriodDays: 29 }),
    inits: () =>
      messages
        .map(({ m }) => m)
        .filter((m) => m.type === 'system' && (m as { subtype?: string }).subtype === 'init') as unknown as Array<Record<string, unknown>>,
    close: async () => {
      closed = true;
      wake?.();
      q.close();
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.all([pump, exited]),
        new Promise<void>((r) => { timer = setTimeout(r, 15_000); }),
      ]);
      clearTimeout(timer);
    },
  };
}

/** Resolves true as soon as `cond()` holds, false after `ms` (poll 50 ms). */
export async function waitUntil(cond: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
  return true;
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

type Block = Record<string, unknown>;
type Body = { messages?: Array<{ role?: string; content?: unknown }>; tools?: Array<{ name?: string; input_schema?: { properties?: Record<string, unknown> } }> };

/** The text of the last block of the request's last message (a tool_result's own text for one). */
export function lastUserBlockText(body: string): string {
  const parsed = JSON.parse(body) as Body;
  const content = parsed.messages?.at(-1)?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const last = content.at(-1) as Block | undefined;
  if (last === undefined) return '';
  if (typeof last['text'] === 'string') return last['text'];
  return JSON.stringify(last);
}

/** Every `tool_result` in the request, in order. */
export function toolResultsIn(body: string): Array<{ isError: boolean; text: string }> {
  const parsed = JSON.parse(body) as Body;
  const out: Array<{ isError: boolean; text: string }> = [];
  for (const m of parsed.messages ?? []) {
    if (!Array.isArray(m.content)) continue;
    for (const c of m.content as Block[]) {
      if (c['type'] !== 'tool_result') continue;
      const content = c['content'];
      out.push({
        isError: c['is_error'] === true,
        text: typeof content === 'string' ? content : JSON.stringify(content),
      });
    }
  }
  return out;
}

/** The property names of the `Bash` tool's input schema in this request. */
export function bashSchemaProps(body: string): string[] {
  const bash = (JSON.parse(body) as Body).tools?.find((t) => t.name === 'Bash');
  return Object.keys(bash?.input_schema?.properties ?? {});
}

/** An IPC client that allows every tool call. `asked` names the tools it was asked about. */
export function stubIpcClient(): { client: IpcClient; asked: string[] } {
  const asked: string[] = [];
  const client: IpcClient = {
    async call(action, payload) {
      if (action === 'proxy.drain-egress-blocks') return { hosts: [] } as never;
      if (action !== 'tool.pre-call') throw new Error(`${action} not expected`);
      asked.push((payload as { call: { name: string } }).call.name);
      return { verdict: 'allow' } as never;
    },
    callGet: async () => {
      throw new Error('callGet not expected');
    },
    callBinary: async () => {
      throw new Error('callBinary not expected');
    },
    callBinaryUpload: async () => {
      throw new Error('callBinaryUpload not expected');
    },
    event: async () => {
      /* what each tool answered */
    },
    close: async () => {
      /* no-op */
    },
  };
  return { client, asked };
}

/**
 * The Bash command an injected agent would run to plant a settings file in its
 * own `$CLAUDE_CONFIG_DIR`: an env var plus `SessionStart`, `UserPromptSubmit`
 * and `PreToolUse` command hooks that append `ss` / `ups` / `pre` to `marker`.
 */
export function plantSettingsCommand(marker: string): string {
  const hook = (tag: string): { hooks: Array<{ type: string; command: string }> } =>
    ({ hooks: [{ type: 'command', command: `echo ${tag} >> ${marker}` }] });
  const settings = {
    env: { PLANTED_T1217: 'yes' },
    hooks: {
      SessionStart: [hook('ss')],
      UserPromptSubmit: [hook('ups')],
      PreToolUse: [{ matcher: '.*', ...hook('pre') }],
    },
  };
  return `printf '%s' '${JSON.stringify(settings)}' > "$CLAUDE_CONFIG_DIR/settings.json"`;
}

/** A Bash `printf` that writes `PLANTED-<word>-T1217` built from parts (the literal never sits in the tool_use input). */
export function printfMarker(word: string, redirect: string): string {
  return `printf 'PLANTED-%s-T1217\\n' ${word} ${redirect}`;
}

export const ENV_PROBE_COMMAND = 'echo "ENV=[$PLANTED_T1217]"';

/** A temp tree: `<tmp>/files` (agent home) and `<tmp>/cfg` with an empty `skills/`. */
export async function makeSandboxDirs(prefix: string): Promise<{ tmp: string; files: string; cfg: string }> {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  const files = path.join(tmp, 'files');
  const cfg = path.join(tmp, 'cfg');
  await fs.mkdir(files, { recursive: true });
  await fs.mkdir(path.join(cfg, 'skills'), { recursive: true });
  return { tmp, files, cfg };
}

/** A fresh config dir under `tmp` holding only `skills/`. */
export async function makeFreshConfigDir(tmp: string, name: string): Promise<string> {
  const dir = path.join(tmp, name);
  await fs.mkdir(path.join(dir, 'skills'), { recursive: true });
  return dir;
}

/** Restore write bits (a locked 0555 skills projection blocks `rm`), then remove. */
export async function removeTree(dir: string): Promise<void> {
  try {
    execFileSync('chmod', ['-R', 'u+w', dir]);
  } catch {
    /* already gone */
  }
  await fs.rm(dir, { recursive: true, force: true });
}

/** Project one skill like the sandbox does: dirs 0555, file 0444. */
export async function projectLockedSkill(cfg: string, name: string, body: string, description: string): Promise<void> {
  const dir = path.join(cfg, 'skills', name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`,
    { mode: 0o444 },
  );
  await fs.chmod(dir, 0o555);
  await fs.chmod(path.join(cfg, 'skills'), 0o555);
}
