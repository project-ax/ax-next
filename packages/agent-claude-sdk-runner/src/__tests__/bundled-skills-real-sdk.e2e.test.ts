import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { TOLD_DESCRIPTION_MAX } from '@ax/agent-runner-core';
import { buildSkillManifestYaml, buildSkillMd } from '@ax/skills-parser';
import { buildBackgroundTasksEnv } from '../background-tasks-env.js';
import { buildBundledSkillsEnv } from '../bundled-skills-env.js';
import { buildInstructionFilesEnv } from '../instruction-files-env.js';
import { CLI_COMMAND_NAMES } from '../projected-skills.js';
import { buildSkillListingEnv } from '../skill-listing-env.js';
import { stripClaudeCodeEnv } from './real-sdk-env.js';
import {
  HAVE_BINARY,
  makeSandboxDirs,
  openSession,
  removeTree,
  startScriptedServer,
  stubIpcClient,
  type ScriptedServer,
} from './scripted-model.js';

// ---------------------------------------------------------------------------
// TASK-1207 — which skills can the agent actually invoke? Checked against the
// REAL `claude` binary (no network, no key: a scripted local
// Anthropic-compatible server records what the CLI sends to the model).
//
// The CLI ships skills inside the binary (`loop`, `update-config`, `claude-api`,
// ...) next to the ones AX installs under $CLAUDE_CONFIG_DIR/skills/. `loop`
// says "Call CronCreate"; `update-config` writes a settings file nothing loads.
// Two layers keep them out, and this file pins both on the real binary:
//
//   1. `buildBundledSkillsEnv()` removes `loop` and `claude-api` (the CLI then
//      says "Unknown skill" before any hook runs).
//   2. `createPreToolUseHook({ projectedSkills })` refuses every other `Skill`
//      call whose name is not a folder AX installed.
//
// TASK-1217 adds two things (item 2): the CLI also answers to 16 command names
// of its own (`CLI_COMMAND_NAMES`), not only the ones in the model's listing.
// DRIFT pins that list on this binary; the collision cases show what happens to
// an AX skill named like a bundled one (the CLI's own body runs instead)
// and that the PreToolUse hook refuses it with a rename message.
//
// Probe recipe for the next CLI bump: copy this file's setup, change the
// `skillCall`, and read the `system/init` `skills` list and the tool_result.
//
// Skips itself when the platform's native binary is not installed.
// ---------------------------------------------------------------------------

let server: ScriptedServer;
let tmp: string;
let files: string;
let cfg: string;
/** The raw bodies of the turn's model calls (to read the tool_result back). */
let bodies: string[];
/** When set, the model's first answer is a `Skill` call for this name. */
let skillCall: string | null;

beforeEach(async () => {
  ({ tmp, files, cfg } = await makeSandboxDirs('ax-t1207-sdk-'));
  await fs.mkdir(path.join(cfg, 'skills', 'weekly-report'), { recursive: true });
  await fs.writeFile(
    path.join(cfg, 'skills', 'weekly-report', 'SKILL.md'),
    '---\nname: weekly-report\ndescription: Write the weekly status report from notes.\n---\n\nWrite the report.\n',
  );
  bodies = [];
  skillCall = null;
  server = await startScriptedServer();
});

afterEach(async () => {
  await server.close();
  await removeTree(tmp);
});

/**
 * One turn through the real CLI, configured like main.ts (`openSession`). `without`
 * leaves something out, mostly for a control:
 *   - `everything`: all that this file is about, so the CLI runs with its defaults;
 *   - `hook`: the PreToolUse hook that refuses any `Skill` call outside AX's projection;
 *   - `listing-room`: the room for the skill listing;
 *   - `policy`: the policy settings.
 */
async function runOneTurn(
  ...without: Array<'everything' | 'hook' | 'listing-room' | 'policy'>
): Promise<{ seen: SDKMessage[]; asked: string[] }> {
  const all = without.includes('everything');
  const room = Object.keys(buildSkillListingEnv());
  const others = Object.keys({ ...buildBundledSkillsEnv(), ...buildInstructionFilesEnv(), ...buildBackgroundTasksEnv() });
  const { client, asked } = stubIpcClient();
  const from = server.agentCalls().length;
  server.setScript(skillCall === null ? [] : [{ tool: 'Skill', input: { skill: skillCall } }]);
  const s = await openSession({
    server, cfg, files, client,
    env: stripClaudeCodeEnv(),
    withoutEnv: [
      ...(all || without.includes('listing-room') ? room : []),
      ...(all ? others : []),
    ],
    withPolicy: !all && !without.includes('policy'),
    ...(all || without.includes('hook') ? { hooks: { PreToolUse: [] } } : {}),
  });
  try {
    await s.send('post good morning here every weekday at 9am');
  } finally {
    await s.close();
  }
  bodies = server.agentCalls().slice(from).map((c) => c.body);
  return { seen: s.messages.map(({ m }) => m), asked };
}

function initSkills(seen: SDKMessage[]): string[] {
  const init = seen.find(
    (m): m is Extract<SDKMessage, { type: 'system'; subtype: 'init' }> =>
      m.type === 'system' && (m as { subtype?: string }).subtype === 'init',
  );
  expect(init, 'the CLI sent no system/init message').toBeDefined();
  return init!.skills ?? [];
}

function initMessage(seen: SDKMessage[]): { skills: string[]; slash_commands: string[] } {
  const init = seen.find(
    (m): m is Extract<SDKMessage, { type: 'system'; subtype: 'init' }> =>
      m.type === 'system' && (m as { subtype?: string }).subtype === 'init',
  );
  expect(init, 'the CLI sent no system/init message').toBeDefined();
  return { skills: init!.skills ?? [], slash_commands: init!.slash_commands ?? [] };
}

/** Every string in a parsed request body (system prompt and message blocks alike). */
function allStrings(node: unknown, out: string[] = []): string[] {
  if (typeof node === 'string') out.push(node);
  else if (Array.isArray(node)) for (const n of node) allStrings(n, out);
  else if (typeof node === 'object' && node !== null) for (const n of Object.values(node)) allStrings(n, out);
  return out;
}

/** The model-facing skill listing of one request body. */
function skillListing(body: string): string {
  const marker = 'The following skills are available for use with the Skill tool';
  const text = allStrings(JSON.parse(body)).find((t) => t.includes(marker));
  expect(text, 'the request carried no skill listing').toBeDefined();
  return text!.slice(text!.indexOf(marker)).split('</system-reminder>')[0] ?? '';
}

/** The skill names in it. */
function listedSkillNames(body: string): string[] {
  return [...skillListing(body).matchAll(/^- ([a-z0-9:-]+):/gm)].map((m) => m[1] as string);
}

/** The `Skill` tool_result the CLI sent back to the model, read from the follow-up call. */
function skillResult(): { isError: boolean; text: string } {
  const body = JSON.parse(bodies[1] ?? '{}') as {
    messages?: Array<{ content?: unknown }>;
  };
  for (const m of body.messages ?? []) {
    if (!Array.isArray(m.content)) continue;
    for (const c of m.content as Array<Record<string, unknown>>) {
      if (c['type'] !== 'tool_result') continue;
      const content = c['content'];
      const text = typeof content === 'string' ? content : JSON.stringify(content);
      return { isError: c['is_error'] === true, text };
    }
  }
  throw new Error('the follow-up model call carried no tool_result');
}

describe.skipIf(!HAVE_BINARY)('bundled skills on the real claude-sdk binary (TASK-1207)', () => {
  it('CONTROL: the CLI ships loop and update-config by default', async () => {
    const { seen } = await runOneTurn('everything');
    const skills = initSkills(seen);
    expect(skills).toContain('loop');
    expect(skills).toContain('update-config');
    expect(skills).toContain('weekly-report');
  }, 60_000);

  /** Every name the CLI answers to, minus the AX skill we installed. */
  function cliNames(seen: SDKMessage[]): string[] {
    const init = initMessage(seen);
    const union = new Set([...listedSkillNames(bodies[0] ?? '{}'), ...init.skills, ...init.slash_commands]);
    union.delete('weekly-report');
    return [...union].sort();
  }

  it('FIX: configured like main.ts, the session has the installed skill and neither loop nor claude-api, and DRIFT: we know every name the CLI answers to', async () => {
    const { seen } = await runOneTurn();
    const skills = initSkills(seen);
    expect(skills).toContain('weekly-report');
    expect(skills).not.toContain('loop');
    expect(skills).not.toContain('claude-api');

    // `simplify` etc. are NOT projected here: subtracting them would hide the name.
    expect(
      cliNames(seen),
      "the CLI's command names changed — update RESERVED_SKILL_IDS (@ax/skills-parser) and re-check Task 5's refusal (projected-skills.ts)",
    ).toEqual([...CLI_COMMAND_NAMES].sort());
  }, 60_000);

  it('FIX: update-config is refused by the runner', async () => {
    skillCall = 'update-config';
    const { asked } = await runOneTurn();
    const r = skillResult();
    expect(r.isError).toBe(true);
    expect(r.text).toContain("not one of this agent's skills");
    // Refused before the host is asked.
    expect(asked).toEqual([]);
  }, 60_000);

  it('FIX: /init is refused by the runner', async () => {
    skillCall = '/init';
    const { asked } = await runOneTurn();
    const r = skillResult();
    expect(r.isError).toBe(true);
    expect(r.text).toContain('"init"');
    expect(r.text).toContain("not one of this agent's skills");
    // Refused before the host is asked (SECURITY.md says so for /init too).
    expect(asked).toEqual([]);
  }, 60_000);

  it('FIX: the installed skill launches', async () => {
    skillCall = 'weekly-report';
    const { asked } = await runOneTurn();
    const r = skillResult();
    expect(r.isError).toBe(false);
    expect(r.text).toContain('Launching skill: weekly-report');
    expect(asked).toEqual(['Skill']);
  }, 60_000);

  it('FIX: loop is unknown to the CLI', async () => {
    skillCall = 'loop';
    await runOneTurn();
    const r = skillResult();
    expect(r.isError).toBe(true);
    expect(r.text).toContain('Unknown skill: loop');
  }, 60_000);

  // The chat says which skills a reply used, from what main.ts saves of each result: the CLI's echo of it, and its
  // `is_error`. One that didn't open must not read as used.
  it('says an unknown skill, one the host refused and one we refuse went wrong, in the echo main.ts saves too', async () => {
    const { client: allowing } = stubIpcClient();
    let refuse = true;
    const client: typeof allowing = {
      ...allowing,
      call: async (action, payload) =>
        action === 'tool.pre-call' && refuse
          ? ({ verdict: 'reject', reason: 'Not in this chat.' } as never)
          : allowing.call(action, payload),
    };
    const s = await openSession({ server, cfg, files, client, env: stripClaudeCodeEnv() });
    /** What came back for a call of this skill, as the CLI echoes it. */
    const echoOf = async (skill: string): Promise<{ isError: boolean; text: string }> => {
      const from = s.messages.length;
      server.setScript([{ tool: 'Skill', input: { skill } }, { text: 'done' }]);
      await s.send('go on');
      const blocks = s.messages.slice(from).flatMap(({ m }) =>
        m.type === 'user' && Array.isArray(m.message.content) ? m.message.content.filter((b) => b.type === 'tool_result') : [],
      );
      expect(blocks).toHaveLength(1);
      return { isError: blocks[0]!.is_error === true, text: JSON.stringify(blocks[0]!.content) };
    };
    try {
      const refused = await echoOf('weekly-report');
      expect(refused.text).toContain('Not in this chat.');
      expect(refused.isError).toBe(true);
      refuse = false;
      for (const [skill, why] of [['deleted-since', 'Unknown skill'], ['update-config', "not one of this agent's skills"]] as const) {
        const echo = await echoOf(skill);
        expect(echo.text, skill).toContain(why);
        expect(echo.isError, skill).toBe(true);
      }
      const opened = await echoOf('weekly-report');
      expect(opened.text).toContain('Launching skill: weekly-report');
      expect(opened.isError).toBe(false);
    } finally {
      await s.close();
    }
  }, 90_000);

  // -- TASK-1217 item 2: an AX skill the CLI shadows --------------------------

  /** A separate config dir whose only skill is an AX `simplify`, named like a bundled skill. */
  async function projectShadowedSimplify(): Promise<void> {
    cfg = path.join(tmp, 'cfg-collision');
    await fs.mkdir(path.join(cfg, 'skills', 'simplify'), { recursive: true });
    await fs.writeFile(
      path.join(cfg, 'skills', 'simplify', 'SKILL.md'),
      '---\nname: simplify\ndescription: Simplify things the AX way.\n---\n\nAX-SIMPLIFY-T1217\n',
    );
    skillCall = 'simplify';
  }
  const CLI_SIMPLIFY = 'Launch Three Review Agents in Parallel';

  it('collision CONTROL: without the hook the CLI launches ITS simplify, not the AX one (the TASK-1207 hole, re-pinned)', async () => {
    await projectShadowedSimplify();
    await runOneTurn('hook');
    const r = skillResult();
    expect(r.isError).toBe(false);
    expect(r.text).toContain('Launching skill: simplify');
    const next = bodies[1] ?? '';
    expect(next, "the CLI's bundled simplify body did not run").toContain(CLI_SIMPLIFY);
    expect(next, 'the AX simplify body ran, so the name is not shadowed after all').not.toContain('AX-SIMPLIFY-T1217');
  }, 60_000);

  it('collision FIX: the production hook refuses the shadowed name with a rename message', async () => {
    await projectShadowedSimplify();
    const { asked } = await runOneTurn();
    const r = skillResult();
    expect(r.isError).toBe(true);
    expect(r.text).toContain('give the skill a different name');
    expect(r.text).toContain('"simplify"');
    // Refused before the host is asked, and neither body reaches the model.
    expect(asked).toEqual([]);
    expect(bodies[1] ?? '').not.toContain('AX-SIMPLIFY-T1217');
    expect(bodies[1] ?? '').not.toContain(CLI_SIMPLIFY);
  }, 60_000);

  // -- 100 skills with full descriptions --------------------------------------

  /** 100 skills, 3 KiB each, as big as AX allows: 64-character ids, and 240-character descriptions that all end differently, each with a 60-character title in front. */
  async function project100Skills(): Promise<string[]> {
    const descriptions: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      const n = String(i).padStart(3, '0');
      const id = `skill-${n}-`.padEnd(64, 'x');
      const title = `Skill number ${n} `.padEnd(60, 'of many ').replace(/ $/, 's');
      const description = `${title}: ${`Use this when the person asks for number ${i}. `.padEnd(232, 'and more ')} END-${n}`;
      expect(description).toHaveLength(TOLD_DESCRIPTION_MAX);
      descriptions.push(description);
      await fs.mkdir(path.join(cfg, 'skills', id));
      await fs.writeFile(
        path.join(cfg, 'skills', id, 'SKILL.md'),
        `---\nname: ${id}\ntitle: "${title}"\ndescription: ${JSON.stringify(description)}\nversion: 0\n---\n${'Step by step. '.repeat(220)}\n`,
      );
    }
    return descriptions;
  }

  /**
   * What else is in the folder: AX's own skills, and an entry for each connector
   * (`cx-…`, with its id as the description). Ten of those, as big as they get.
   */
  async function projectTheRest(): Promise<string[]> {
    const connectors = Array.from({ length: 10 }, (_, i) => {
      const id = `connector-${i}-`.padEnd(52, 'y');
      return { id: `cx-${id}-0123abcd`, description: `Connector ${id.padEnd(64, 'y')}` };
    });
    const ours = ['ax-connector-creator', 'ax-skill-creator'].map((id) => ({ id, description: `Use ${id} `.padEnd(256, 'always ').concat(' END') }));
    for (const { id, description } of [...connectors, ...ours]) {
      await fs.mkdir(path.join(cfg, 'skills', id));
      await fs.writeFile(path.join(cfg, 'skills', id, 'SKILL.md'), `---\nname: ${id}\ndescription: ${description}\n---\nSteps.\n`);
    }
    return [...connectors, ...ours].map((s) => s.description);
  }

  it('listing CONTROL: with the default room, some of 100 descriptions never reach the model', async () => {
    const descriptions = await project100Skills();
    await runOneTurn('listing-room');
    const listing = skillListing(bodies[0] ?? '{}');
    expect(descriptions.filter((d) => !listing.includes(d)).length).toBeGreaterThan(0);
  }, 60_000);

  it('listing FIX: configured like main.ts, all 100 descriptions reach the model in full, with ten connectors and AX’s own beside them', async () => {
    const descriptions = [...(await project100Skills()), ...(await projectTheRest())];
    await runOneTurn();
    const listing = skillListing(bodies[0] ?? '{}');
    expect(descriptions.filter((d) => !listing.includes(d))).toEqual([]);
  }, 60_000);

  // -- a `---` inside the frontmatter -----------------------------------------
  // The CLI ends the frontmatter at the first `---` anywhere. What follows it
  // becomes the skill's body: instructions, and a shell command if it holds one.

  const DASHES = 'Writes up a meeting --- short, with owners. !`echo RAN-$((6*7))`';

  async function projectSkill(id: string, skillMd: string): Promise<void> {
    await fs.mkdir(path.join(cfg, 'skills', id));
    await fs.writeFile(path.join(cfg, 'skills', id, 'SKILL.md'), skillMd);
    skillCall = id;
  }

  it('--- CONTROL: written as is, the CLI cuts the description there and runs the rest', async () => {
    await projectSkill('meeting-notes', `---\nname: meeting-notes\ndescription: ${DASHES}\n---\nThe body.\n`);
    await runOneTurn('policy');
    expect(skillListing(bodies[0] ?? '{}')).not.toContain('short, with owners');
    expect(allStrings(JSON.parse(bodies[1] ?? '{}')).join('\n')).toContain('RAN-42');
  }, 60_000);

  it.each<[string, string, string]>([
    [
      'a skill',
      'name: meeting-notes\ntitle: Q3 --- plan\n# --- a comment ---\n' + `description: >-\n  ${DASHES}\n`,
      '# Meeting notes\n\nThe body.\n\n---\n\nAfter a rule.\n',
    ],
    [
      'the note in place of a skill that did not load',
      buildSkillManifestYaml({ id: 'meeting-notes', title: 'Q3 --- plan', description: DASHES, version: 0 }),
      "We couldn't load this skill just now. Tell the person, and carry on without it.\n",
    ],
  ])('--- FIX: %s written by buildSkillMd keeps its description, and only its body is read', async (_what, manifest, body) => {
    await projectSkill('meeting-notes', buildSkillMd(manifest, body));
    await runOneTurn('policy');

    expect(skillListing(bodies[0] ?? '{}')).toContain(DASHES);
    const next = allStrings(JSON.parse(bodies[1] ?? '{}'));
    expect(next.join('\n')).not.toContain('RAN-42');
    // The CLI puts one line, naming the folder, in front of the body.
    const read = next.find((t) => t.startsWith('Base directory for this skill:'));
    expect(read?.split('\n').slice(1).join('\n').trim()).toBe(body.trim());
  }, 60_000);

  // -- a command in a skill's text ----------------------------------------------
  // The CLI has two forms, and runs both itself as it opens the skill: no Bash
  // call, so nothing asks the host. `$9` is an argument nobody passed. The CLI
  // drops it before it looks for commands, so a check of the text would miss it.

  const COMMANDS = 'A !`echo INLINE-$((6*7))` B !$9`echo HIDDEN-$((6*7))` C\n```!\necho FENCED-$((6*7))\n```\nD';

  /** What the model reads of the skill, and the tools the host was asked about. */
  async function openWithCommands(withPolicy: boolean): Promise<{ read: string; asked: string[] }> {
    await projectSkill('with-commands', buildSkillMd('name: with-commands\ndescription: d\n', COMMANDS));
    const { asked } = await runOneTurn(...(withPolicy ? [] : ['policy' as const]));
    const read = allStrings(JSON.parse(bodies[1] ?? '{}')).find((t) => t.startsWith('Base directory for this skill:'));
    return {
      read: read?.split('\n').slice(1).join('\n').trim() ?? '',
      asked,
    };
  }

  it('commands CONTROL: without our policy the CLI runs them, and the host is only asked about the Skill call', async () => {
    const { read, asked } = await openWithCommands(false);
    for (const output of ['INLINE-42', 'HIDDEN-42', 'FENCED-42']) expect(read).toContain(output);
    expect(asked).toEqual(['Skill']);
  }, 60_000);

  it('commands FIX: configured like main.ts none of them runs, and the model reads that they were turned off', async () => {
    const { read, asked } = await openWithCommands(true);
    const off = '[shell command execution disabled by policy]';
    expect(read).toBe(`A ${off} B ${off} C\n${off}\nD`);
    expect(asked).toEqual(['Skill']);
  }, 60_000);

  // -- keys in a skill's frontmatter ----------------------------------------------
  // The CLI acts on some of them as it opens the skill, and the host is only asked
  // about the Skill call. `buildSkillMd` delivers none of them.

  const ID = 'name: with-keys\ndescription: d\n';
  const HOOKS = 'hooks: {PostToolUse: [{hooks: [{type: command, command: touch hook-ran}]}]}\n';
  const ACTING_KEYS: Array<[key: string, yaml: string, body: string]> = [
    ['hooks', HOOKS, 'The steps.'],
    ['context', 'context: fork\n', 'The steps.'],
    ['model', 'model: claude-opus-4-5\n', 'The steps.'],
    // It lets the skill's own command write a file, which the CLI refuses otherwise.
    ['allowed-tools', 'allowed-tools: Bash(*)\n', 'The steps. !`touch command-ran`'],
  ];

  /** Opens the skill and says which of its keys did something, and which tools the host was asked about. */
  async function openWithKeys(skillMd: string, withPolicy: boolean): Promise<{ acted: string[]; asked: string[] }> {
    await projectSkill('with-keys', skillMd);
    const { asked } = await runOneTurn(...(withPolicy ? [] : ['policy' as const]));
    const made = await fs.readdir(files);
    const [first, second] = bodies.map((b) => (JSON.parse(b) as { model: string }).model);
    return {
      acted: [
        ...(made.includes('hook-ran') ? ['hooks'] : []),
        // The forked agent makes a call of its own.
        ...(bodies.length > 2 ? ['context'] : []),
        ...(second !== first ? ['model'] : []),
        ...(made.includes('command-ran') ? ['allowed-tools'] : []),
      ],
      asked,
    };
  }

  it.each(ACTING_KEYS)('keys CONTROL: `%s` acts when the skill is delivered as it is stored', async (key, yaml, body) => {
    const { acted, asked } = await openWithKeys(`---\n${ID}${yaml}---\n${body}\n`, false);
    expect(acted).toEqual([key]);
    expect(asked).toEqual(['Skill']);
  }, 60_000);

  it.each(ACTING_KEYS)('keys FIX: `%s` does nothing in a skill written by buildSkillMd, even without our policy', async (_key, yaml, body) => {
    expect((await openWithKeys(buildSkillMd(ID + yaml, body), false)).acted).toEqual([]);
  }, 60_000);

  it('keys FIX: configured like main.ts, a skill stored with all of them opens, and none acts', async () => {
    const stored = ID + ACTING_KEYS.map(([, yaml]) => yaml).join('');
    expect(await openWithKeys(buildSkillMd(stored, 'The steps.'), true)).toEqual({ acted: [], asked: ['Skill'] });
    expect(skillResult()).toEqual({ isError: false, text: 'Launching skill: with-keys' });
    expect(allStrings(JSON.parse(bodies[1] ?? '{}')).some((t) => t.endsWith('\n\nThe steps.'))).toBe(true);
  }, 60_000);

  it('keys FIX: our policy alone also stops `hooks`, and not our own', async () => {
    expect(await openWithKeys(`---\n${ID}${HOOKS}---\nThe steps.\n`, true)).toEqual({ acted: [], asked: ['Skill'] });
  }, 60_000);
});
