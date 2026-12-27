import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { breakUpPlaceholders, mendPlaceholders } from '@ax/agent-runner-core';
import { buildSkillMd } from '@ax/skills-parser';
import { keepSkillTextAsWritten } from '../skill-text.js';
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

// A skill's steps reach the model as they are stored, on the REAL claude binary.
//
// As the CLI opens a skill it replaces some of its text (2.1.119, read from the
// binary, in this order): `$ARGUMENTS[n]`, `$n`, `$ARGUMENTS`, `${CLAUDE_SKILL_DIR}`,
// `${CLAUDE_SESSION_ID}`, and a command after `!`. "Over $50 needs a yes from Dana"
// came out as "over  needs a yes from Dana". Arguments go at the end, after
// `ARGUMENTS: `, but only if nothing took them. CONTROL shows each of these on this
// binary, so a CLI bump that adds one is caught by adding it to TEXT.

const TEXT = `1. A refund over $50 needs a yes from Dana. Up to $5 is fine, and $1,200 never is. US$50 and $50k are amounts too.
2. Type $ARGUMENTS, $ARGUMENTS[0], $0 and $HOME as they are, and $$ as well.

   \`\`\`sh
   total() { echo "$1 of $2: \${3:-none}"; }
   awk '{ print $1 }' "\${CLAUDE_SKILL_DIR}/list.txt" # \${CLAUDE_SESSION_ID}
   \`\`\`
3. Never type !\`date\` or this:

   \`\`\`!
   date
   \`\`\`
`;

let server: ScriptedServer;
let tmp: string;
let files: string;
let cfg: string;

beforeEach(async () => {
  ({ tmp, files, cfg } = await makeSandboxDirs('ax-skill-text-'));
  server = await startScriptedServer();
  // As a sandbox has it: nothing in the folder can be written.
  const dir = path.join(cfg, 'skills', 'refund-rules');
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, 'SKILL.md'), buildSkillMd('name: refund-rules\ndescription: Refunds over $50.\n', TEXT), { mode: 0o444 });
  await fs.chmod(dir, 0o555);
  await fs.chmod(path.join(cfg, 'skills'), 0o555);
});
afterEach(async () => {
  await server.close();
  await removeTree(tmp);
});

/** What the model reads when it opens the skill, without the CLI's own first line. */
async function open(input: { skill: string; args?: string }): Promise<string> {
  const from = server.agentCalls().length;
  server.setScript([{ tool: 'Skill', input }]);
  const session = await openSession({ server, cfg, files, client: stubIpcClient().client, env: stripClaudeCodeEnv() });
  try {
    await session.send('handle this refund');
  } finally {
    await session.close();
  }
  const texts: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === 'string') texts.push(node);
    else if (typeof node === 'object' && node !== null) Object.values(node).forEach(walk);
  };
  walk(JSON.parse(server.agentCalls().slice(from)[1]?.body ?? '{}'));
  const read = texts.find((t) => t.startsWith('Base directory for this skill:'));
  expect(read, 'the model read no skill').toBeDefined();
  return read!.slice(read!.indexOf('\n\n') + 2);
}

describe.skipIf(!HAVE_BINARY)('a skill’s steps on the real claude-sdk binary', () => {
  it('CONTROL: written as they are stored, amounts, placeholders and commands don’t arrive', async () => {
    const bare = await open({ skill: 'refund-rules' });
    expect(bare).toContain('A refund over  needs a yes from Dana. Up to  is fine, and ,200 never is.');
    expect(bare).toContain('Type , ,  and $HOME as they are, and $$ as well.');
    expect(bare).toContain('echo " of : ${3:-none}"');
    expect(bare).not.toContain('CLAUDE_');
    expect(bare).not.toContain('date');

    const withArgs = await open({ skill: 'refund-rules', args: 'order 17 for Kim' });
    expect(withArgs).toContain('Type order 17 for Kim, order, order and $HOME');
    expect(withArgs).not.toContain('ARGUMENTS:');
  }, 90_000);

  it('FIX: they arrive word for word but for a joiner nobody sees, opened with and without arguments', async () => {
    await keepSkillTextAsWritten(cfg);
    const bare = await open({ skill: 'refund-rules' });
    expect(bare).toBe(breakUpPlaceholders(TEXT));
    expect(mendPlaceholders(bare)).toBe(TEXT);
    expect(mendPlaceholders(await open({ skill: 'refund-rules', args: 'order 17 for Kim' }))).toBe(
      `${TEXT}\n\nARGUMENTS: order 17 for Kim`,
    );
  }, 90_000);
});
