// ---------------------------------------------------------------------------
// The `skill_propose` tool, sandbox side. The agent writes a skill into
// `<scratch>/.skill-draft/<id>/` and calls the tool with that folder. We read the
// draft and send it to the host, which checks it, scans it, and shows it to the
// person on a card. Nothing is saved until they say yes there.
//
// The scratch root and not the agent's home: the home is one folder for everybody
// the agent answers, and a draft can have the whole text of a private skill. A
// refused one stays where it is, and an outsider's turn could read it there.
//
// The host decides everything, and says what the agent should do next: it knows
// who reads the chat, and a runner doesn't. What this file has to get right is what it READS:
// the agent's own commands can put anything in its folders, so a link is never
// followed, only plain text files are sent, and sizes are checked before a file
// is read. The limits are the host's (`skill.propose` in @ax/ipc-protocol,
// `validateBundleFiles` in @ax/skills), told here in words the agent can act on.
//
// The draft goes once it is offered: the host has its own copy. After a refusal
// it stays until the sandbox closes, so that the agent can fix it and offer it again.
// ---------------------------------------------------------------------------

import { constants as fsConstants, promises as fs } from 'node:fs';
import * as path from 'node:path';
import { faultLogFields } from '@ax/core';
import type { IpcClient, SkillProposeRequest, SkillProposeResponse, ToolCall } from '@ax/ipc-protocol';
import { checkDraftPath } from '@ax/tool-skill-propose';
import { mendPlaceholders } from './cli-placeholders.js';
import { stillHasToldSteps, withoutToldSteps } from './told-steps.js';
import { withoutToldTitle, type ToldSkill } from './told-title.js';

const KIB = 1024;
const MAX_FILES = 16;
const MAX_FILE_BYTES = 256 * KIB;
const MAX_TOTAL_BYTES = 512 * KIB;
const MAX_PATH_LEN = 256;
/** Folders and files. A draft has far fewer; this keeps a folder full of them from holding up the turn. */
const MAX_ENTRIES = 100;
const MAX_FRONTMATTER = 64 * KIB;
const MAX_STEPS = 512 * KIB;
/** Room for both, at up to three bytes a character. */
const MAX_SKILL_MD_BYTES = 3 * (MAX_FRONTMATTER + MAX_STEPS);

const PATH_RE = /^[a-z0-9._-]+(\/[a-z0-9._-]+)*$/;
const RESERVED = ['.mcp.json', '.claude', '.git'];

export interface CreateSkillProposeExecutorOptions {
  /** The session's own scratch root (`AX_EPHEMERAL_ROOT`). Drafts are read from `.skill-draft/` in it, and from nowhere else. */
  scratchRoot: string;
  client: Pick<IpcClient, 'call'>;
  /** The skills this agent was told about, as the host listed them. Their titles are in the descriptions it copies from. */
  toldSkills: readonly ToldSkill[];
}

/**
 * Drafts used to be in the agent's home, and a refused one is still there. A link in the
 * folder's place goes, and what it points to stays. The chat goes on if this fails: the
 * next session that may write there tries again.
 */
export async function removeOldDrafts(home: string): Promise<void> {
  try {
    await fs.rm(path.join(home, '.skill-draft'), { recursive: true, force: true });
  } catch (err) {
    process.stderr.write(`${JSON.stringify({ event: 'old_skill_drafts_not_removed', ...faultLogFields(err) })}\n`);
  }
}

const wrong = (what: string): Error => new Error(`skill_propose: ${what}`);

export function createSkillProposeExecutor({ scratchRoot, client, toldSkills }: CreateSkillProposeExecutorOptions) {
  return async function execute(call: ToolCall): Promise<SkillProposeResponse> {
    const input = (call.input ?? {}) as Record<string, unknown>;
    // Without `asked` it counts as not asked for. A call that was held for a yes before this release has none, but it
    // names the old folder, in the agent's home, so it is refused below all the same.
    const { path: draft, asked: said = false, replaces } = input;
    if (typeof draft !== 'string' || draft === '') {
      throw wrong('`path` has to be the folder of your draft.');
    }
    // The Claude runner doesn't tell the model the type, so it may send the word.
    const asked = said === 'true' || (said !== 'false' && said);
    if (typeof asked !== 'boolean') {
      throw wrong('`asked` has to be true or false: whether the person asked you to make or change this skill.');
    }
    if (replaces !== undefined && (typeof replaces !== 'string' || replaces === '')) {
      throw wrong('`replaces` has to be the id of the skill to change. Leave it out to offer a new one.');
    }
    const checked = checkDraftPath(draft, scratchRoot);
    if (!checked.ok) throw new Error(checked.reason);

    const draftDir = path.join(scratchRoot, checked.relativeDir);
    // `.skill-draft` first: a link there would take the draft's folder with it.
    await mustBeFolder(path.dirname(draftDir), '.skill-draft');
    await mustBeFolder(draftDir, checked.relativeDir);

    const skillMd = await readText(path.join(draftDir, 'SKILL.md'), 'SKILL.md', MAX_SKILL_MD_BYTES);
    const { manifestYaml, bodyMd: written } = splitSkillMd(skillMd);
    const bodyMd = withoutToldSteps(written, toldSkills);
    if (stillHasToldSteps(bodyMd)) {
      throw wrong(
        'AX puts the lines “This is the skill as it is right now…” and “Connectors this skill works with…” above the steps. ' +
          'They aren’t part of the skill, and changing them changes nothing. Take them out, and write what the person asked for as a step.',
      );
    }
    if (bodyMd.length > MAX_STEPS) {
      throw wrong('the steps in SKILL.md can have up to 500,000 characters. Move long reference text to an extra file, or leave it out.');
    }
    const files = await readExtraFiles(draftDir);

    const request: SkillProposeRequest = {
      manifestYaml: withoutToldTitle(manifestYaml, toldSkills, replaces),
      bodyMd,
      files,
      asked,
      ...(replaces === undefined ? {} : { replaces }),
    };
    const answer = (await client.call('skill.propose', request)) as SkillProposeResponse;
    // Like every refusal here, thrown: that is how a sandbox tool shows its step as failed (a host tool's `ok: false`).
    // Whole, because the tool's description tells the agent what `refused` and `reason` mean.
    if (answer.status === 'refused') throw new Error(JSON.stringify(answer));
    // Best effort: the offer is made, whatever happens to the draft.
    await fs.rm(draftDir, { recursive: true, force: true }).catch(() => undefined);
    return answer;
  };
}

/** The YAML between the fences, and the steps below them. */
function splitSkillMd(text: string): { manifestYaml: string; bodyMd: string } {
  const parts = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*)|$)/.exec(text);
  if (parts === null) {
    throw wrong('SKILL.md has to start with a `title` and a `description` between two --- lines, with the steps below them.');
  }
  const manifestYaml = parts[1] ?? '';
  const bodyMd = parts[2] ?? '';
  if (manifestYaml.length > MAX_FRONTMATTER) {
    throw wrong('the frontmatter of SKILL.md is too long. It only needs a `title` and a `description`.');
  }
  return { manifestYaml, bodyMd };
}

async function mustBeFolder(dir: string, name: string): Promise<void> {
  const stat = await fs.lstat(dir).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  if (stat === null) throw wrong('there is no draft in that folder. Write its SKILL.md first.');
  if (stat.isSymbolicLink()) throw wrong(`${name} is a link. Write the draft in a folder of its own.`);
  if (!stat.isDirectory()) throw wrong(`${name} isn’t a folder.`);
}

/** One file's text. Never through a link, never something that isn't a file, never more than `maxBytes`. */
async function readText(file: string, name: string, maxBytes: number): Promise<string> {
  let handle: fs.FileHandle;
  try {
    // NONBLOCK: opening a pipe would otherwise wait for a writer.
    handle = await fs.open(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if (code === 'ENOENT') throw wrong(`there is no ${name} in the draft. Write it first.`);
    if (code === 'ELOOP') throw wrong(`${name} is a link. A skill can only have files of its own.`);
    throw err;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw wrong(`${name} isn’t a plain file.`);
    if (stat.size > maxBytes) throw tooBig(name, maxBytes);
    // It can grow while it is read, so the size alone isn't enough.
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > stat.size) throw wrong(`${name} changed while it was read. Offer the skill again.`);
    const text = asText(bytes.subarray(0, length));
    if (text === null) throw wrong(`${name} isn’t plain text. A skill can only have text files.`);
    // Copied from a skill the Claude runner gave the agent. Off before anybody checks the text.
    return mendPlaceholders(text);
  } finally {
    await handle.close();
  }
}

const tooBig = (name: string, maxBytes: number): Error =>
  wrong(`${name} is too big. It can have up to ${Math.floor(maxBytes / KIB)} KiB.`);

/** UTF-8 without a NUL, or null. The byte order mark stays, so that the text is what was written. */
function asText(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Everything in the draft but SKILL.md, sorted by path. */
async function readExtraFiles(draftDir: string): Promise<SkillProposeRequest['files']> {
  const names: string[] = [];
  let entries = 0;
  const folders = [''];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    for (const entry of await fs.readdir(path.join(draftDir, folder), { withFileTypes: true })) {
      const name = folder === '' ? entry.name : `${folder}/${entry.name}`;
      if (++entries > MAX_ENTRIES) throw wrong('there are too many files and folders in the draft. A skill can have up to 16 extra files.');
      if (entry.isSymbolicLink()) throw wrong(`${name} is a link. A skill can only have files of its own.`);
      if (entry.isDirectory()) folders.push(name);
      else if (name !== 'SKILL.md') names.push(name);
    }
  }
  if (names.length > MAX_FILES) throw wrong('a skill can have up to 16 extra files.');

  const files: SkillProposeRequest['files'] = [];
  let left = MAX_TOTAL_BYTES;
  for (const name of names.sort()) {
    if (RESERVED.some((r) => name === r || name.startsWith(`${r}/`))) {
      throw wrong(`a skill can’t have a ${name}. Take it out of the draft.`);
    }
    if (name.length > MAX_PATH_LEN || name.includes('..') || !PATH_RE.test(name)) {
      throw wrong(`${name} needs another name: lowercase letters, digits, dots, dashes and underscores only.`);
    }
    const contents = await readText(path.join(draftDir, name), name, MAX_FILE_BYTES);
    left -= Buffer.byteLength(contents, 'utf-8');
    if (left < 0) throw wrong('the extra files can have up to 512 KiB together.');
    files.push({ path: name, contents });
  }
  return files;
}
