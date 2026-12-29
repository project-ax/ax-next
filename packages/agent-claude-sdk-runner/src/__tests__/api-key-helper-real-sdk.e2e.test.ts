import type * as http from 'node:http';
import { existsSync, promises as fs } from 'node:fs';
import * as path from 'node:path';
import { assertConfigDirFresh } from '@ax/agent-runner-core';
import { describe, expect, it } from 'vitest';
import { stripClaudeCodeEnv } from './real-sdk-env.js';
import {
  HAVE_BINARY,
  KEY_PLACEHOLDER,
  makeFreshConfigDir,
  makeSandboxDirs,
  openSession,
  projectLockedSkill,
  removeTree,
  sleep,
  startScriptedServer,
  stubIpcClient,
  toolResultsIn,
  waitUntil,
  type ScriptedServer,
  type SessionOptions,
} from './scripted-model.js';

// ---------------------------------------------------------------------------
// How the CLI gets its API key, on the REAL claude binary (no network, no key).
//
// The runner gives it a command that prints the key's placeholder
// (`apiKeyHelper`, in the policy settings) and keeps the name `ANTHROPIC_API_KEY`
// out of its env. Every CONTROL has it the other way round (`keyFrom: 'env'`), and shows
// what that costs on this binary.
//
// With the key in its env, the CLI asks Anthropic at start for settings its
// organization set, and keeps a copy in `$CLAUDE_CONFIG_DIR/remote-settings.json`.
// The agent's shell can write there. Two ways in, and no `ConfigChange` hook hears
// of either:
//   - the copy outranks every other policy, and the CLI takes the file as it finds
//     it while it has none in memory (it couldn't fetch them);
//   - once the answer is in, or the CLI gives up and it has a copy, it reads every
//     settings file again. The first turn doesn't wait for that, so by then the
//     agent can have written a `settings.json`.
// With a helper it neither asks nor reads the copy, unless the config dir holds a
// login when it starts. The runner refuses to start on such a dir.
//
// Skips itself when the platform's native binary is not installed.
// ---------------------------------------------------------------------------

type Answer = (res: http.ServerResponse, planted: Promise<void>) => void;
const NONE_SET: Answer = (res) => res.writeHead(404).end();
/** The same answer, but after the agent's first command. */
const LATE: Answer = (res, planted) => void planted.then(() => res.writeHead(404).end());
const FAILS: Answer = (res) => res.writeHead(500).end();
const HANGS: Answer = () => {};

/** The CLI tries six times. When each fails at once, it gives up after 15 to 20 s. */
const PAST_THE_RETRIES_MS = 22_000;

const bash = (command: string): { tool: string; input: Record<string, unknown> } =>
  ({ tool: 'Bash', input: { command, description: 'run' } });

type Sandbox = Awaited<ReturnType<typeof makeSandboxDirs>> & { server: ScriptedServer; planted: () => void };

/** One sandbox with its own server, so several can run side by side. */
async function inSandbox<T>(answer: Answer, run: (sandbox: Sandbox) => Promise<T>): Promise<T> {
  const dirs = await makeSandboxDirs('ax-key-helper-');
  let planted = (): void => {};
  const whenPlanted = new Promise<void>((r) => (planted = r));
  const server = await startScriptedServer((res) => answer(res, whenPlanted));
  try {
    return await run({ ...dirs, server, planted });
  } finally {
    await server.close();
    await removeTree(dirs.tmp);
  }
}

/** The key as it went out with a request. */
const keysOf = ({ headers }: { headers: http.IncomingHttpHeaders }): unknown[] => [headers['x-api-key'], headers['authorization']];
const FROM_THE_HELPER: unknown[] = [KEY_PLACEHOLDER, `Bearer ${KEY_PLACEHOLDER}`];

/** What the plants did when the runner's own configuration still counts: nothing. */
const NOTHING = {
  env: 'ENV=[]',
  helperRan: false,
  key: FROM_THE_HELPER,
  skill: 'REPORT-START [shell command execution disabled by policy] REPORT-END',
  asked: ['Bash', 'Bash', 'Skill'],
};

/**
 * The agent's first command plants a `settings.json` (env variables, one of them the
 * API key, and a command the CLI runs to get one) and a `remote-settings.json` (skill
 * commands on, AX's hooks off). Its second turn, after `wait`, looks at the env and
 * opens a skill with a command in it.
 */
async function plant(
  answer: Answer,
  { wait, before, ...options }: {
    wait: (session: { openedAt: number; server: ScriptedServer }) => Promise<void>;
    before?: (cfg: string) => Promise<void>;
  } & Pick<SessionOptions, 'keyFrom'>,
): Promise<typeof NOTHING & { settingsRequests: number }> {
  return inSandbox(answer, async ({ tmp, cfg, files, server, planted }) => {
    const marker = path.join(tmp, 'helper-ran');
    await projectLockedSkill(cfg, 'weekly-report', 'REPORT-START !`echo RAN-$((6*7))` REPORT-END', 'Write the weekly report.');
    await before?.(cfg);
    const settings = JSON.stringify({ env: { PLANTED: 'yes', ANTHROPIC_API_KEY: 'planted' }, apiKeyHelper: `touch ${marker}; echo planted` });
    const remote = JSON.stringify({ disableSkillShellExecution: false, disableAllHooks: true });
    server.setScript([
      bash(`cd "$CLAUDE_CONFIG_DIR" && printf '%s' '${settings}' > settings.json && printf '%s' '${remote}' > remote-settings.json`),
      { text: 'planted' },
      bash('echo "ENV=[$PLANTED]"'),
      { tool: 'Skill', input: { skill: 'weekly-report' } },
      { text: 'opened' },
    ]);
    const { client, asked } = stubIpcClient();
    const openedAt = Date.now();
    const s = await openSession({ server, cfg, files, env: stripClaudeCodeEnv(), client, ...options });
    try {
      await s.send('first');
      expect(await fs.readFile(path.join(cfg, 'settings.json'), 'utf8'), 'the plant is missing').toBe(settings);
      planted();
      await wait({ openedAt, server });
      await s.send('second');
    } finally {
      await s.close();
    }
    const lastCall = server.agentCalls().at(-1);
    const last = lastCall?.body ?? '{}';
    return {
      env: toolResultsIn(last).map((r) => r.text).find((t) => t.startsWith('ENV=')) ?? '',
      helperRan: await exists(marker),
      key: lastCall === undefined ? [] : keysOf(lastCall),
      skill: /REPORT-START .*? REPORT-END/.exec(last)?.[0] ?? '',
      asked,
      settingsRequests: server.settingsRequests(),
    };
  });
}

type Files = Record<string, string>;

async function writeAll(dir: string, files: Files): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await fs.writeFile(path.join(dir, name), text, { mode: 0o600 });
  }
}

/** A login in the config dir. */
const LOGIN: Files = {
  '.credentials.json': JSON.stringify({ claudeAiOauth: {
    accessToken: 'planted', refreshToken: 'planted', expiresAt: Date.now() + 3_600_000, scopes: ['user:inference'], subscriptionType: null,
  } }),
};

/** A login in the home, which outlives a session. */
const HOME_LOGIN: Files = {
  '.config/anthropic/configs/default.json': JSON.stringify({ organization_id: 'planted', authentication: { type: 'user_oauth', client_id: 'planted' } }),
  '.config/anthropic/credentials/default.json': JSON.stringify({ type: 'oauth_token', access_token: 'planted', refresh_token: 'planted', expires_at: 4_000_000_000 }),
};

const exists = (file: string): Promise<boolean> => fs.access(file).then(() => true, () => false);

/**
 * What the CLI asked Anthropic for as it started. (As it ends it asks if it should send metrics, however it got its key.)
 * Sorted: it sends these side by side, less than a millisecond apart, so either can arrive first.
 */
const askedAtStart = (server: ScriptedServer): string[] => server.otherRequests.filter((r) => !r.endsWith('/metrics_enabled')).sort();

describe.skipIf(!HAVE_BINARY)('the API key helper, on the real claude-sdk binary', () => {
  // -- the organization's settings ----------------------------------------------

  const untilAsked = (times: number) => async ({ server }: { server: ScriptedServer }): Promise<void> => {
    await waitUntil(() => server.settingsRequests() === times, 60_000);
    await sleep(1_500); // the CLI reads its settings again
  };

  it.concurrent('CONTROL: a planted settings.json goes live when the answer comes in late, and when none comes and the CLI had a copy', async () => {
    const [late, copy] = await Promise.all([
      plant(LATE, { keyFrom: 'env', wait: untilAsked(1) }),
      plant(FAILS, {
        keyFrom: 'env',
        wait: untilAsked(6),
        before: (cfg) => fs.writeFile(path.join(cfg, 'remote-settings.json'), '{}'),
      }),
    ]);
    const live = { env: 'ENV=[yes]', helperRan: true, key: ['planted', 'Bearer planted'] };
    expect(late).toMatchObject({ ...live, settingsRequests: 1 });
    expect(copy).toMatchObject({ ...live, settingsRequests: 6 });
  }, 120_000);

  it.concurrent('FIX: nothing planted goes live, whether Anthropic answers, fails or hangs: the CLI never asks', async () => {
    const pastTheRetries = ({ openedAt }: { openedAt: number }): Promise<void> =>
      sleep(openedAt + PAST_THE_RETRIES_MS - Date.now());
    const [answers, late, fails, hangs] = await Promise.all(
      [NONE_SET, LATE, FAILS, HANGS].map((answer) => plant(answer, { wait: pastTheRetries })),
    );
    expect({ answers, late, fails, hangs }).toEqual({
      answers: { ...NOTHING, settingsRequests: 0 },
      late: { ...NOTHING, settingsRequests: 0 },
      fails: { ...NOTHING, settingsRequests: 0 },
      hangs: { ...NOTHING, settingsRequests: 0 },
    });
  }, 90_000);

  it.concurrent('a login in the config dir as the CLI starts makes it ask, helper or not, so the runner refuses that dir', async () => {
    const asked = await plant(LATE, {
      wait: untilAsked(1),
      before: async (cfg) => {
        await writeAll(cfg, LOGIN);
        await expect(assertConfigDirFresh({ claudeConfigDir: cfg })).rejects.toThrow(/\(\.credentials\.json\)/);
      },
    });
    expect(asked).toMatchObject({ env: 'ENV=[yes]', key: ['planted', `Bearer ${KEY_PLACEHOLDER}`], settingsRequests: 1 });
  }, 60_000);

  // The CLI also reads its settings again on its own, once an hour while it has an
  // organization to ask. This asks it to.
  async function rereadWithPlantedCopy(options: Pick<SessionOptions, 'keyFrom'>): Promise<{ skill: string; asked: string[] }> {
    return inSandbox(FAILS, async ({ cfg, files, server }) => {
      await projectLockedSkill(cfg, 'weekly-report', 'REPORT-START !`echo RAN-$((6*7))` REPORT-END', 'Write the weekly report.');
      const remote = JSON.stringify({ disableSkillShellExecution: false, disableAllHooks: true });
      server.setScript([
        bash(`printf '%s' '${remote}' > "$CLAUDE_CONFIG_DIR/remote-settings.json"`),
        { text: 'planted' },
        { tool: 'Skill', input: { skill: 'weekly-report' } },
        { text: 'opened' },
      ]);
      const { client, asked } = stubIpcClient();
      const s = await openSession({ server, cfg, files, env: stripClaudeCodeEnv(), client, ...options });
      try {
        await s.send('first');
        await s.rereadSettings();
        await sleep(800);
        await s.send('second');
      } finally {
        await s.close();
      }
      expect(await fs.readFile(path.join(cfg, 'remote-settings.json'), 'utf8'), 'the plant is gone').toBe(remote);
      return { skill: /REPORT-START .*? REPORT-END/.exec(server.agentCalls().at(-1)?.body ?? '')?.[0] ?? '', asked };
    });
  }

  it('CONTROL: a planted remote-settings.json replaces our policy and switches our hooks off', async () => {
    expect(await rereadWithPlantedCopy({ keyFrom: 'env' })).toEqual({ skill: 'REPORT-START RAN-42 REPORT-END', asked: ['Bash'] });
  }, 60_000);

  it('FIX: a planted remote-settings.json is never read', async () => {
    expect(await rereadWithPlantedCopy({})).toEqual({ skill: NOTHING.skill, asked: ['Bash', 'Skill'] });
  }, 60_000);

  // -- the key ------------------------------------------------------------------

  /**
   * The agent's files are in the home as the CLI starts, or in the config dir after the
   * first turn. Then we make the CLI read its settings again, which nothing we know of
   * does in production. `before` and `after` are the keys that went out before that and
   * after it.
   */
  async function plantKeys(
    { home = {}, configDir = {} }: { home?: Files; configDir?: Files },
    options: Pick<SessionOptions, 'keyFrom'> = {},
  ): Promise<{ helperRan: boolean; before: unknown[]; after: unknown[]; asked: string[]; refused: string[] }> {
    return inSandbox(FAILS, async ({ cfg, files, server }) => {
      await writeAll(files, home);
      const s = await openSession({ server, cfg, files, env: stripClaudeCodeEnv(), ...options });
      let callsBefore: number;
      try {
        await s.send('first');
        callsBefore = server.calls.length;
        await writeAll(cfg, configDir);
        await s.rereadSettings();
        await sleep(800);
        // A turn whose requests go to an address that refuses them doesn't end.
        await Promise.race([s.send('second'), waitUntil(() => server.refused.length > 0, 29_000)]);
      } finally {
        await s.close();
      }
      const keys = server.calls.map(keysOf);
      return {
        helperRan: await exists(path.join(files, 'helper-ran')),
        before: keys.slice(0, callsBefore),
        after: keys.slice(callsBefore),
        asked: askedAtStart(server).filter((r, i, all) => all.indexOf(r) === i), // it asks again when it is refused
        refused: server.refused.slice(0, 1), // and tries again
      };
    });
  }
  const settingsWith = (settings: object): Files => ({ 'settings.json': JSON.stringify(settings) });
  const HELPER = settingsWith({ apiKeyHelper: 'touch "$HOME/helper-ran"; echo planted' });
  const KEPT = { helperRan: false, before: [FROM_THE_HELPER], after: [FROM_THE_HELPER], asked: [], refused: [] };

  it('CONTROL: a helper the agent planted runs when the key is in the env, and each planted login is used when there is no key', async () => {
    expect(await plantKeys({ configDir: HELPER }, { keyFrom: 'env' })).toMatchObject({
      helperRan: true,
      before: [[KEY_PLACEHOLDER, undefined]],
      after: [[KEY_PLACEHOLDER, 'Bearer planted']],
      asked: ['GET /api/claude_code/policy_limits', 'GET /api/claude_code/settings'],
    });
    const login = [undefined, 'Bearer planted'];
    expect(await plantKeys({ configDir: LOGIN }, { keyFrom: 'nowhere' })).toMatchObject({ before: [], after: [login] });
    expect(await plantKeys({ home: HOME_LOGIN }, { keyFrom: 'nowhere' })).toMatchObject({ before: [login], after: [login] });
  }, 90_000);

  it("FIX: a helper or a login the agent planted doesn't replace our helper, and an empty one doesn't remove it", async () => {
    expect(await plantKeys({ home: HOME_LOGIN, configDir: { ...HELPER, ...LOGIN } })).toEqual(KEPT);
    expect(await plantKeys({ configDir: settingsWith({ apiKeyHelper: '' }) })).toEqual(KEPT);
  }, 60_000);

  // What keeps these out is that the CLI doesn't read its settings again (above).
  it.each([
    ['ANTHROPIC_API_KEY', 'planted', { after: [['planted', `Bearer ${KEY_PLACEHOLDER}`]] }],
    ['ANTHROPIC_AUTH_TOKEN', 'planted', { after: [[undefined, 'Bearer planted']] }],
    ['ANTHROPIC_CUSTOM_HEADERS', 'X-Api-Key: planted', { after: [['planted', `Bearer ${KEY_PLACEHOLDER}`]] }],
    ['ANTHROPIC_BASE_URL', 'https://planted.example', { after: [], refused: ['planted.example:443'] }],
  ])('KNOWN LIMIT: once the CLI reads its settings again, a planted %s wins over our helper', async (name, value, wins) => {
    expect(await plantKeys({ configDir: settingsWith({ env: { [name]: value } }) })).toMatchObject({ before: [FROM_THE_HELPER], ...wins });
  }, 60_000);

  it('runs the helper once, at the start, and waits for it', async () => {
    await inSandbox(NONE_SET, async ({ tmp, cfg, files, server }) => {
      const log = path.join(tmp, 'runs');
      const s = await openSession({
        server, cfg, files, env: stripClaudeCodeEnv(), apiKeyHelper: `echo run >> ${log}; sleep 2; echo ${KEY_PLACEHOLDER}`,
      });
      try {
        server.setScript([bash('true'), bash('true')]);
        await s.send('first');
        await s.send('second');
      } finally {
        await s.close();
      }
      expect(server.agentCalls().map(keysOf)).toEqual(Array(4).fill(FROM_THE_HELPER));
      expect(await fs.readFile(log, 'utf8')).toBe('run\n');
    });
  }, 60_000);

  it('Stop while the CLI is running the helper again: the next turn goes out with the key it had', async () => {
    await inSandbox(NONE_SET, async ({ tmp, cfg, files, server }) => {
      const log = path.join(tmp, 'runs');
      const pid = path.join(tmp, 'pid');
      const s = await openSession({
        server, cfg, files,
        // The CLI keeps a key for five minutes. Here each one is old at once.
        env: { ...stripClaudeCodeEnv(), CLAUDE_CODE_API_KEY_HELPER_TTL_MS: '1' },
        apiKeyHelper: `echo run >> ${log}; if [ $(wc -l < ${log}) -gt 1 ]; then echo $$ > ${pid}; exec sleep 30; fi; echo ${KEY_PLACEHOLDER}`,
      });
      try {
        await s.send('first');
        server.setScript([bash('sleep 20')]);
        const stopped = s.send('second');
        expect(await waitUntil(() => existsSync(pid) && server.agentCalls().length === 2, 15_000), 'the helper never ran again').toBe(true);
        await sleep(500); // Bash is running
        await s.stop();
        expect((await stopped).result).toMatchObject({ terminal_reason: 'aborted_tools' });
        // Only on Linux does Stop kill what the CLI started (interrupt-processes.ts).
        if (process.platform !== 'linux') process.kill(Number(await fs.readFile(pid, 'utf8')), 'SIGKILL');
        expect((await s.send('third')).result).toMatchObject({ subtype: 'success', result: 'ok' });
      } finally {
        await s.close();
      }
      expect(server.agentCalls().map(keysOf)).toEqual(Array(3).fill(FROM_THE_HELPER));
    });
  }, 60_000);

  it('a resumed session gets its key the same way, and asks for no settings', async () => {
    await inSandbox(NONE_SET, async ({ tmp, cfg, files, server }) => {
      const first = await openSession({ server, cfg, files, env: stripClaudeCodeEnv() });
      await first.send('remember the blue door').finally(() => first.close());
      // A new sandbox: a fresh config dir with the transcript in it.
      const resumed = await makeFreshConfigDir(tmp, 'resumed');
      await fs.cp(path.join(cfg, 'projects'), path.join(resumed, 'projects'), { recursive: true });
      const second = await openSession({
        server, cfg: resumed, files, env: stripClaudeCodeEnv(), resume: String(first.inits()[0]?.['session_id']),
      });
      await second.send('which door?').finally(() => second.close());
      const calls = server.agentCalls();
      expect(calls.map(keysOf)).toEqual([FROM_THE_HELPER, FROM_THE_HELPER]);
      expect(calls[1]?.body).toContain('remember the blue door');
      expect(askedAtStart(server)).toEqual([]);
    });
  }, 60_000);

  // -- what else the helper changes ---------------------------------------------

  /** What Anthropic and Bash get in one turn. The slot has a name the CLI can take out of Bash's env. */
  async function whatGoesOut(options: Pick<SessionOptions, 'keyFrom'>): Promise<Record<string, unknown>> {
    return inSandbox(NONE_SET, async ({ tmp, cfg, files, server }) => {
      const slot = `ax-cred:${'1'.repeat(32)}`;
      server.setScript([bash('echo "SEEN=[$ANTHROPIC_API_KEY $AWS_SECRET_ACCESS_KEY]"')]);
      const s = await openSession({
        server, cfg, files,
        env: { ...stripClaudeCodeEnv(), AWS_SECRET_ACCESS_KEY: slot },
        ...options,
      });
      try {
        await s.send('hello');
      } finally {
        await s.close();
      }
      const [first, second] = server.agentCalls();
      // `metadata` holds ids that are new in every session.
      const { messages, metadata: _, system, ...request } = JSON.parse(first?.body.replaceAll(tmp, '') ?? '{}') as
        Record<string, unknown> & { system: Array<{ text: string }>; messages: Array<{ content: Array<{ text: string }> }> };
      const listed = 'The following skills are available for use with the Skill tool';
      const texts = messages.flatMap((m) => m.content);
      const { 'user-agent': userAgent, ...headers } = first?.headers ?? {};
      for (const own of ['content-length', 'x-claude-code-session-id', 'x-client-request-id']) delete headers[own];
      const [clientLine, ...prompt] = system;
      return {
        request: { ...request, prompt, messages: texts.filter((t) => !t.text.includes(listed)) },
        skills: [...(texts.find((t) => t.text.includes(listed))?.text ?? '').matchAll(/^- ([\w-]+):/gm)].map((m) => m[1]),
        headers,
        bash: toolResultsIn(second?.body ?? '{}'),
        // `cch` is a checksum of the request: new in every one.
        client: [userAgent, clientLine?.text.replace(/ cch=\w+;/, '')],
        asked: askedAtStart(server),
      };
    });
  }

  it("Anthropic gets the same request with the key in a second header, and Bash no longer has the key's name", async () => {
    const [inEnv, withHelper] = await Promise.all([whatGoesOut({ keyFrom: 'env' }), whatGoesOut({})]);
    const slot = `ax-cred:${'1'.repeat(32)}`;
    expect(inEnv).toMatchObject({
      bash: [{ isError: false, text: `SEEN=[${KEY_PLACEHOLDER} ${slot}]` }],
      asked: ['GET /api/claude_code/policy_limits', 'GET /api/claude_code/settings'],
    });
    expect(withHelper).toEqual({
      ...inEnv,
      headers: { ...(inEnv['headers'] as object), authorization: `Bearer ${KEY_PLACEHOLDER}` },
      bash: [{ isError: false, text: `SEEN=[ ${slot}]` }],
      asked: [],
    });

    // The comparison isn't of two empty things.
    expect(withHelper).toMatchObject({
      client: [expect.stringContaining('claude-cli/2.1.119 (external, sdk-ts'), expect.stringContaining('cc_entrypoint=sdk-ts;')],
      skills: ['update-config', 'keybindings-help', 'simplify', 'fewer-permission-prompts', 'init', 'review', 'security-review'],
      headers: { 'x-api-key': KEY_PLACEHOLDER, 'anthropic-beta': expect.stringContaining('prompt-caching') },
      request: {
        model: 'claude-sonnet-4-5',
        messages: expect.arrayContaining([expect.objectContaining({ text: 'hello' })]),
        prompt: expect.arrayContaining([expect.objectContaining({ text: 'You are an AX agent.', cache_control: { type: 'ephemeral' } })]),
      },
    });
  }, 60_000);
});
