// ---------------------------------------------------------------------------
// The turn's own skills, fetched from the host while the runner starts.
//
// Connectors and AX's two built-in skills are already on disk (they arrive in
// the startup variable, installed-skills.ts). These go beside them, checked and
// written by the same code. Nobody downstream can tell the two apart: the agent
// loops find skills by looking in the folder.
//
// Trouble with a skill never stops a chat:
//   - no list: the chat starts without fetched skills, and the prompt says so.
//   - one skill that won't load: a short note takes its place, under the skill's
//     real name, so the agent can say so instead of acting as if it isn't there.
//   - a slow host: after FETCH_LIMIT_MS we go on with what arrived.
//   - more than ROOM_BYTES of skills: the first on the list get the room, and the
//     note takes the place of the rest.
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
import { buildSkillManifestYaml, buildSkillMd } from '@ax/skills-parser';
import {
  checkSkillFiles,
  lockDirsReadOnly,
  SKILL_ID_RE,
  SkillFilesError,
  unlockDirs,
  writeSkillFiles,
  type SkillFile,
} from './skill-files.js';
import { skillMdWithToldSteps } from './told-steps.js';
import { skillMdWithToldTitle, withToldTitle, type ToldSkill } from './told-title.js';

const OPENS_AT_ONCE = 8;
/**
 * For the list and every open together. A healthy host needs well under a
 * second; this is how long a struggling one may hold up a person's chat. The IPC
 * client already retries inside it, so nothing here does.
 */
const FETCH_LIMIT_MS = 10_000;
/**
 * For all fetched skills together. Their folder is in the sandbox's own memory
 * (1 GiB unless configured), which the agent and everything it runs need too.
 */
const ROOM_BYTES = 32 * 1024 * 1024;

type ListedSkill = SkillListResponse['skills'][number];

export interface FetchedSkills {
  loaded: number;
  /** Ids on the list that couldn't be loaded. */
  failed: string[];
  /** What the agent finds in the folder, loaded or as a note, as the host listed it. */
  told: ToldSkill[];
  /** The host didn't say which skills there are, so there may be some that nobody can name. */
  listFailed?: true;
}

export async function materializeFetchedSkills(
  client: IpcClient,
  configDir: string,
  roomBytes = ROOM_BYTES,
): Promise<FetchedSkills> {
  const clock = startClock(FETCH_LIMIT_MS);
  try {
    let skills: ListedSkill[];
    try {
      ({ skills } = (await clock.within(() => client.call('skill.list', {}))) as SkillListResponse);
    } catch (err) {
      log('skill_list_failed', err);
      return { loaded: 0, failed: [], told: [], listFailed: true };
    }

    const withIds = skills.filter((s) => SKILL_ID_RE.test(s.id));
    if (withIds.length < skills.length) {
      // Only how many: an id that isn't one could be any text.
      writeLog({ event: 'skill_ids_refused', code: 'bad-skill-id', count: skills.length - withIds.length });
    }
    const skillsDir = path.join(configDir, 'skills');
    const onDisk = new Set(await namesIn(skillsDir));
    // Keyed by id, so a repeated one is fetched once.
    const wanted = new Map(withIds.filter((s) => !onDisk.has(s.id)).map((s) => [s.id, s]));
    if (wanted.size === 0) return { loaded: 0, failed: [], told: [] };

    let arrivedBytes = 0;
    const open = async (skill: ListedSkill): Promise<SkillFile[]> => {
      const { id } = skill;
      // What is here already fills the room, and this one is further down the list.
      if (arrivedBytes > roomBytes) throw new NoRoomError();
      const answer = (await clock.within(() =>
        client.call('skill.open', { id }),
      )) as SkillOpenResponse | null;
      if (answer?.id !== id) throw new SkillFilesError('the answer is for another skill');
      const files = checkSkillFiles(id, answer.files).map((file) =>
        file.path === 'SKILL.md' ? { ...file, contents: asTold(skill, file.contents) } : file,
      );
      arrivedBytes += bytesIn(files);
      return files;
    };

    await fs.mkdir(skillsDir, { recursive: true, mode: 0o755 });
    // Writing connectors and built-ins locked this folder. Only it is unlocked,
    // not the skills already in it.
    await fs.chmod(skillsDir, 0o755);
    const failed: string[] = [];
    try {
      const opening = startAll([...wanted.values()], OPENS_AT_ONCE, open);
      let usedBytes = 0;
      // Fetched side by side, written one by one in the list's order, so that who
      // gets the room doesn't depend on which answer came first.
      for (const skill of wanted.values()) {
        try {
          // Taken off the list, so its text can be freed once it is written.
          const files = (await opening.shift())!;
          usedBytes += bytesIn(files);
          if (usedBytes > roomBytes) throw new NoRoomError();
          await addSkill(skillsDir, skill.id, files);
        } catch (err) {
          failed.push(skill.id);
          log('skill_open_failed', err, skill.id);
          try {
            await addSkill(skillsDir, skill.id, [noteInPlaceOf(skill)]);
          } catch (noteErr) {
            log('skill_note_failed', noteErr, skill.id);
          }
        }
      }
    } finally {
      await fs.chmod(skillsDir, 0o555);
    }
    return { loaded: wanted.size - failed.length, failed, told: [...wanted.values()] };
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

/**
 * Runs `task` on every item, in order and `atOnce` at a time. A slow one holds up
 * none of the others.
 */
function startAll<T, R>(items: T[], atOnce: number, task: (item: T) => Promise<R>): Promise<R>[] {
  let free = atOnce;
  const waiting: Array<() => void> = [];
  return items.map((item) => {
    const running = (async () => {
      if (free > 0) free -= 1;
      else await new Promise<void>((start) => waiting.push(start));
      try {
        return await task(item);
      } finally {
        const next = waiting.shift();
        if (next === undefined) free += 1;
        else next();
      }
    })();
    // One may fail long before anybody gets to it.
    running.catch(() => undefined);
    return running;
  });
}

function bytesIn(files: readonly SkillFile[]): number {
  return files.reduce((sum, f) => sum + Buffer.byteLength(f.contents), 0);
}

/** Adds one new skill folder, whole or not at all. An id already there is an error, never replaced. */
async function addSkill(skillsDir: string, id: string, files: SkillFile[]): Promise<void> {
  const skillDir = path.join(skillsDir, id);
  await fs.mkdir(skillDir, { mode: 0o755 });
  try {
    await writeSkillFiles(skillDir, files);
    await lockDirsReadOnly(skillDir);
  } catch (err) {
    // Whatever refused the lock may refuse this too. Try to remove it anyway.
    await unlockDirs(skillDir).catch(() => undefined);
    await fs.rm(skillDir, { recursive: true, force: true });
    throw err;
  }
}

/** A skill's SKILL.md as the agent opens it: with what people call it, and with our lines above its steps. */
function asTold(skill: ListedSkill, skillMd: string): string {
  return skillMdWithToldSteps(skill.connectors, skillMdWithToldTitle(skill, skillMd));
}

/** What the agent finds where a skill should have been. */
function noteInPlaceOf(skill: ListedSkill): SkillFile {
  const { id, title } = skill;
  const description = withToldTitle(skill, skill.description);
  return {
    path: 'SKILL.md',
    contents: buildSkillMd(
      buildSkillManifestYaml({ id, title, description, version: 0 }),
      "We couldn't load this skill just now. Tell the person, and carry on without it.\n",
    ),
  };
}

class OutOfTimeError extends Error {
  readonly code = 'timeout';
  override readonly name = 'OutOfTimeError';
}

class NoRoomError extends Error {
  readonly code = 'no-room';
  override readonly name = 'NoRoomError';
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
  writeLog({ event, skillId, ...faultLogFields(err) });
}

function writeLog(line: Record<string, unknown>): void {
  process.stderr.write(`${JSON.stringify(line)}\n`);
}
