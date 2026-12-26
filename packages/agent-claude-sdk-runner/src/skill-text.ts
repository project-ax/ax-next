// ---------------------------------------------------------------------------
// The model reads a skill's steps as they were written.
//
// The CLI replaces `$50`, `$ARGUMENTS`, a command after `!` and more as it opens a
// skill, and has no switch for it. So every SKILL.md it will read has those broken
// up first, by an invisible character (`cli-placeholders.ts` in @ax/agent-runner-core
// has the list, and takes the character out of a draft again).
//
// Here, once, on the finished folder: a skill gets there in three ways (fetched from
// the host, out of the startup variable, or written by the subprocess sandbox), and
// connectors' notes and AX's own skills lie beside people's. The AI SDK runner passes
// a skill's text on as it is, so it needs none of this.
//
// Only the steps. The CLI lists a description as it is written, and `told-skills.ts`
// compares it with what an open chat was told.
// ---------------------------------------------------------------------------

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { breakUpPlaceholders } from '@ax/agent-runner-core';
import { splitSkillMd } from '@ax/skills-parser';

/**
 * Rewrites the steps under `<configDir>/skills`, before the CLI starts. A folder that
 * isn't there or can't be read is `readProjectedSkills`'s to answer for: no skill
 * opens then. Trouble with a file throws, because the agent would follow steps with
 * the amounts gone and nobody would know.
 */
export async function keepSkillTextAsWritten(configDir: string | undefined): Promise<void> {
  if (configDir === undefined || configDir === '') return;
  const skillsDir = path.join(configDir, 'skills');
  const folders = await fs.readdir(skillsDir, { withFileTypes: true }).catch(() => []);
  for (const folder of folders) {
    if (!folder.isDirectory()) continue;
    const file = path.join(skillsDir, folder.name, 'SKILL.md');
    const written = await fs.readFile(file, 'utf8').catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return '';
      throw err;
    });
    const body = splitSkillMd(written)?.bodyMd ?? written;
    const kept = breakUpPlaceholders(body);
    if (kept === body) continue;
    // Its folder stays locked: only the file itself is opened for writing.
    await fs.chmod(file, 0o644);
    await fs.writeFile(file, written.slice(0, written.length - body.length) + kept);
    await fs.chmod(file, 0o444);
  }
}
