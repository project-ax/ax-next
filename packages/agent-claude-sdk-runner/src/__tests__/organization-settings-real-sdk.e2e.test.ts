import type * as http from 'node:http';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildOrganizationSettingsEnv } from '../organization-settings-env.js';
import { stripClaudeCodeEnv } from './real-sdk-env.js';
import {
  HAVE_BINARY,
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
// The CLI and its organization's settings, on the REAL claude binary (no network,
// no key).
//
// At start the CLI asks Anthropic for settings its organization set, and keeps a
// copy in `$CLAUDE_CONFIG_DIR/remote-settings.json`. The agent's shell can write
// there. Two ways in, and no `ConfigChange` hook hears of either:
//   - the copy outranks every other policy, and the CLI takes the file as it finds
//     it while it has none in memory (it couldn't fetch them);
//   - once the answer is in, or the CLI gives up and it has a copy, it reads every
//     settings file again. The first turn doesn't wait for that, so by then the
//     agent can have written a `settings.json`.
//
// `buildOrganizationSettingsEnv()` makes the CLI neither ask nor read the copy.
// Every CONTROL runs without it, and shows the plant working on this binary.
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

const WITHOUT: Pick<SessionOptions, 'withoutEnv'> = { withoutEnv: Object.keys(buildOrganizationSettingsEnv()) };

const bash = (command: string): { tool: string; input: Record<string, unknown> } =>
  ({ tool: 'Bash', input: { command, description: 'run' } });

type Sandbox = Awaited<ReturnType<typeof makeSandboxDirs>> & { server: ScriptedServer; planted: () => void };

/** One sandbox with its own server, so several can run side by side. */
async function inSandbox<T>(answer: Answer, run: (sandbox: Sandbox) => Promise<T>): Promise<T> {
  const dirs = await makeSandboxDirs('ax-org-settings-');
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

/** What a planted file did: `none of it` when the runner's own configuration still counts. */
const NOTHING = {
  env: 'ENV=[]',
  helperRan: false,
  skill: 'REPORT-START [shell command execution disabled by policy] REPORT-END',
  asked: ['Bash', 'Bash', 'Skill'],
};

/**
 * The agent's first command plants a `settings.json` (an env variable, and a
 * command the CLI runs to get an API key) and a `remote-settings.json` (skill
 * commands on, AX's hooks off). Its second turn, after `wait`, looks at the env and
 * opens a skill with a command in it.
 */
async function plant(
  answer: Answer,
  { wait, before, ...options }: {
    wait: (session: { openedAt: number; server: ScriptedServer }) => Promise<void>;
    before?: (cfg: string) => Promise<void>;
  } & Pick<SessionOptions, 'withoutEnv'>,
): Promise<typeof NOTHING & { settingsRequests: number }> {
  return inSandbox(answer, async ({ tmp, cfg, files, server, planted }) => {
    const marker = path.join(tmp, 'helper-ran');
    await projectLockedSkill(cfg, 'weekly-report', 'REPORT-START !`echo RAN-$((6*7))` REPORT-END', 'Write the weekly report.');
    await before?.(cfg);
    const settings = JSON.stringify({ env: { PLANTED: 'yes' }, apiKeyHelper: `touch ${marker}; echo key` });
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
    const last = server.agentCalls().at(-1)?.body ?? '{}';
    return {
      env: toolResultsIn(last).map((r) => r.text).find((t) => t.startsWith('ENV=')) ?? '',
      helperRan: await fs.access(marker).then(() => true, () => false),
      skill: /REPORT-START .*? REPORT-END/.exec(last)?.[0] ?? '',
      asked,
      settingsRequests: server.settingsRequests(),
    };
  });
}

describe.skipIf(!HAVE_BINARY)("the CLI's organization settings, on the real claude-sdk binary", () => {
  it.concurrent('CONTROL: a planted settings.json goes live when the answer comes in late, and when none comes and the CLI had a copy', async () => {
    const untilAsked = (times: number) => async ({ server }: { server: ScriptedServer }): Promise<void> => {
      await waitUntil(() => server.settingsRequests() === times, 60_000);
      await sleep(1_500); // the CLI reads its settings again
    };
    const [late, copy] = await Promise.all([
      plant(LATE, { ...WITHOUT, wait: untilAsked(1) }),
      plant(FAILS, {
        ...WITHOUT,
        wait: untilAsked(6),
        before: (cfg) => fs.writeFile(path.join(cfg, 'remote-settings.json'), '{}'),
      }),
    ]);
    expect(late).toMatchObject({ env: 'ENV=[yes]', helperRan: true, settingsRequests: 1 });
    expect(copy).toMatchObject({ env: 'ENV=[yes]', helperRan: true, settingsRequests: 6 });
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

  // The CLI also reads its settings again on its own, once an hour while it has an
  // organization to ask. This asks it to.
  async function rereadWithPlantedCopy(options: Pick<SessionOptions, 'withoutEnv'>): Promise<{ skill: string; asked: string[] }> {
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
    expect(await rereadWithPlantedCopy(WITHOUT)).toEqual({ skill: 'REPORT-START RAN-42 REPORT-END', asked: ['Bash'] });
  }, 60_000);

  it('FIX: a planted remote-settings.json is never read', async () => {
    expect(await rereadWithPlantedCopy({})).toEqual({ skill: NOTHING.skill, asked: ['Bash', 'Skill'] });
  }, 60_000);

  // -- what else the switch changes ---------------------------------------------

  /** What the model and Bash get in one turn. The slot has a name the CLI can take out of Bash's env. */
  async function whatGoesOut(options: Pick<SessionOptions, 'withoutEnv'>): Promise<Record<string, unknown>> {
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
        client: [userAgent, clientLine?.text].map((t) => /sdk-ts|local-agent/.exec(t ?? '')?.[0]),
      };
    });
  }

  it("the model gets the same request and Bash the same credentials; only the client's name and four of the CLI's own skills differ", async () => {
    const [without, withIt] = await Promise.all([whatGoesOut(WITHOUT), whatGoesOut({})]);
    const left = ['init', 'review', 'security-review'];
    expect(withIt).toEqual({ ...without, client: ['local-agent', 'local-agent'], skills: left });
    expect(without).toMatchObject({
      client: ['sdk-ts', 'sdk-ts'],
      skills: ['update-config', 'keybindings-help', 'simplify', 'fewer-permission-prompts', ...left],
    });

    // The comparison isn't of two empty things.
    const key = `ax-cred:${'0'.repeat(32)}`;
    expect(withIt['bash']).toEqual([{ isError: false, text: `SEEN=[${key} ax-cred:${'1'.repeat(32)}]` }]);
    expect(withIt['headers']).toMatchObject({ 'x-api-key': key, 'anthropic-beta': expect.stringContaining('prompt-caching') });
    expect(withIt['request']).toMatchObject({
      model: 'claude-sonnet-4-5',
      messages: expect.arrayContaining([expect.objectContaining({ text: 'hello' })]),
      prompt: expect.arrayContaining([expect.objectContaining({ text: 'You are an AX agent.', cache_control: { type: 'ephemeral' } })]),
    });
  }, 60_000);
});
