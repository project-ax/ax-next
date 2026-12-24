// ---------------------------------------------------------------------------
// The turn's own skills, fetched from the host while the runner starts.
//
// Connectors and AX's two built-in skills are already on disk (they arrive in
// the startup variable, installed-skills.ts). These go beside them, checked and
// written by the same code. Nobody downstream can tell the two apart: the agent
// loops find skills by looking in the folder.
//
// Trouble with a skill never stops a chat:
//   - no list: the chat starts without fetched skills.
//   - one skill that won't load: a short note takes its place, under the skill's
//     real name, so the agent can say so instead of acting as if it isn't there.
//   - a slow host: after FETCH_LIMIT_MS we go on with what arrived.
// Only trouble with the folder itself throws. A folder we can't lock again is
// one the agent could rewrite its own instructions in.
//
// Log lines carry skill ids and codes. Never a name, a description or an error's
// message: people wrote those, and a message can quote them.
// ---------------------------------------------------------------------------

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { faultLogFields } from '@ax/core';
import type { IpcClient, SkillListResponse, SkillOpenResponse } from '@ax/ipc-protocol';
import { buildSkillManifestYaml } from '@ax/skills-parser';
import {
  checkSkillFiles,
  lockDirsReadOnly,
  SKILL_ID_RE,
  SkillFilesError,
  writeSkillFiles,
  type SkillFile,
} from './skill-files.js';

const OPENS_AT_ONCE = 8;
/**
 * For the list and every open together. A healthy host needs well under a
 * second; this is how long a struggling one may hold up a person's chat. The IPC
 * client already retries inside it, so nothing here does.
 */
const FETCH_LIMIT_MS = 10_000;

type ListedSkill = SkillListResponse['skills'][number];

export interface FetchedSkills {
  loaded: number;
  /** Ids on the list that couldn't be loaded. */
  failed: string[];
}

export async function materializeFetchedSkills(
  client: IpcClient,
  configDir: string,
): Promise<FetchedSkills> {
  const clock = startClock(FETCH_LIMIT_MS);
  try {
    let skills: ListedSkill[];
    try {
      ({ skills } = (await clock.within(() => client.call('skill.list', {}))) as SkillListResponse);
    } catch (err) {
      log('skill_list_failed', err);
      return { loaded: 0, failed: [] };
    }

    const skillsDir = path.join(configDir, 'skills');
    const onDisk = new Set(await namesIn(skillsDir));
    // Keyed by id, so a repeated one is fetched once.
    const wanted = new Map(
      skills.filter((s) => SKILL_ID_RE.test(s.id) && !onDisk.has(s.id)).map((s) => [s.id, s]),
    );
    if (wanted.size === 0) return { loaded: 0, failed: [] };

    const failed = new Set<string>();
    const fetchOne = async (skill: ListedSkill): Promise<void> => {
      try {
        const answer = (await clock.within(() =>
          client.call('skill.open', { id: skill.id }),
        )) as SkillOpenResponse | null;
        if (answer?.id !== skill.id) throw new SkillFilesError('the answer is for another skill');
        await addSkill(skillsDir, skill.id, checkSkillFiles(skill.id, answer.files));
      } catch (err) {
        failed.add(skill.id);
        log('skill_open_failed', err, skill.id);
        try {
          await addSkill(skillsDir, skill.id, [noteInPlaceOf(skill)]);
        } catch (noteErr) {
          log('skill_note_failed', noteErr, skill.id);
        }
      }
    };

    await fs.mkdir(skillsDir, { recursive: true, mode: 0o755 });
    // Writing connectors and built-ins locked this folder. Only it is unlocked,
    // not the skills already in it.
    await fs.chmod(skillsDir, 0o755);
    try {
      const queue = [...wanted.values()];
      await Promise.all(
        Array.from({ length: OPENS_AT_ONCE }, async () => {
          for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
            await fetchOne(next);
          }
        }),
      );
    } finally {
      await fs.chmod(skillsDir, 0o555);
    }
    return {
      loaded: wanted.size - failed.size,
      failed: [...wanted.keys()].filter((id) => failed.has(id)),
    };
  } finally {
    clock.stop();
  }
}

async function namesIn(dir: string): Promise<string[]> {
  try {
    return await fs.readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

/** Adds one new skill folder, whole or not at all. An id already there is an error, never replaced. */
async function addSkill(skillsDir: string, id: string, files: SkillFile[]): Promise<void> {
  const skillDir = path.join(skillsDir, id);
  await fs.mkdir(skillDir, { mode: 0o755 });
  try {
    await writeSkillFiles(skillDir, files);
  } catch (err) {
    await fs.rm(skillDir, { recursive: true, force: true });
    throw err;
  }
  await lockDirsReadOnly(skillDir);
}

/** What the agent finds where a skill should have been. */
function noteInPlaceOf({ id, title, description }: ListedSkill): SkillFile {
  const manifest = buildSkillManifestYaml({ id, title, description, version: 0 });
  return {
    path: 'SKILL.md',
    contents:
      `---\n${manifest}---\n` +
      "We couldn't load this skill just now. Tell the person, and carry on without it.\n",
  };
}

class OutOfTimeError extends Error {
  readonly code = 'timeout';
  override readonly name = 'OutOfTimeError';
}

/** One time limit shared by several calls. Once it is up, no new call starts and a late answer is dropped. */
function startClock(ms: number): {
  within: <T>(call: () => Promise<T>) => Promise<T>;
  stop: () => void;
} {
  let isUp = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      isUp = true;
      reject(new OutOfTimeError());
    }, ms);
  });
  // It may run out with nothing waiting on it.
  timeUp.catch(() => undefined);
  return {
    within: async (call) => {
      if (isUp) throw new OutOfTimeError();
      return Promise.race([call(), timeUp]);
    },
    stop: () => clearTimeout(timer),
  };
}

function log(event: string, err: unknown, skillId?: string): void {
  process.stderr.write(`${JSON.stringify({ event, skillId, ...faultLogFields(err) })}\n`);
}
