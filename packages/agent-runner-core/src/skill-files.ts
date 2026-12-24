// ---------------------------------------------------------------------------
// Checking a skill's files and writing them to disk, read-only.
//
// Skills reach a sandbox two ways: in the startup variable (connectors and AX's
// own two, installed-skills.ts) and from the host once the runner is up
// (fetched-skills.ts). Both write the same tree under the same checks, so both
// use this.
//
// Everything here comes from the host and is checked again before it touches
// the disk. A buggy or compromised host could otherwise write outside a skill's
// folder, or slip in a file the agent's tools read as configuration. The rules
// mirror @ax/skills' bundle-files.ts and @ax/sandbox-protocol's
// InstalledSkillSchema, and stay independent of both (invariant 2: no
// cross-plugin import across the trust boundary).
// ---------------------------------------------------------------------------

import { promises as fs } from 'node:fs';
import * as path from 'node:path';

export const SKILL_ID_RE = /^[a-z][a-z0-9-]{0,63}$/;

// `SKILL.md` is the one uppercase path a skill may carry.
const SKILL_FILE_PATH_RE = /^[a-z0-9._-]+(\/[a-z0-9._-]+)*$/;
// `.mcp.json` is generated from mcpServers, never supplied; `.claude` and
// `.git` are configuration trees.
const RESERVED_RUNNER_NAMES = ['.mcp.json', '.claude', '.git'];

export interface SkillFile {
  path: string;
  contents: string;
}

/** What the host sent can't be written as a skill. The code is safe to log; the message quotes ids and paths. */
export class SkillFilesError extends Error {
  readonly code = 'bad-skill-files';
  override readonly name = 'SkillFilesError';
}

function assertSafeRelPath(p: unknown): asserts p is string {
  if (typeof p !== 'string' || p.length === 0 || p.length > 256) {
    throw new SkillFilesError(`invalid skill file path: ${String(p)}`);
  }
  if (p.includes('..') || p.startsWith('/') || !(p === 'SKILL.md' || SKILL_FILE_PATH_RE.test(p))) {
    throw new SkillFilesError(`invalid skill file path (traversal/charset): ${p}`);
  }
  // Reject `.` / `..` path SEGMENTS — the charset allows a bare `.`, but
  // path.join normalizes it (`.` → the skill dir itself; `a/./b` → `a/b`).
  if (p.split('/').some((seg) => seg === '.' || seg === '..')) {
    throw new SkillFilesError(`invalid skill file path ('.' or '..' segment): ${p}`);
  }
  // Reserved names vetoed BOTH as an exact path and as a directory prefix —
  // `.mcp.json/foo` would otherwise force `.mcp.json` to be a dir and collide
  // with the generated MCP config; `.claude`/`.git` are auto-config trees.
  if (RESERVED_RUNNER_NAMES.some((r) => p === r || p.startsWith(r + '/'))) {
    throw new SkillFilesError(`reserved skill file path: ${p}`);
  }
}

/** One skill's files as the host sent them, all checked before any is written. */
export function checkSkillFiles(id: string, raw: unknown): SkillFile[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new SkillFilesError(`skill '${id}' must carry a non-empty files array`);
  }
  const files = raw.map((rawFile: unknown): SkillFile => {
    if (typeof rawFile !== 'object' || rawFile === null || Array.isArray(rawFile)) {
      throw new SkillFilesError(`skill '${id}' has a non-object file entry`);
    }
    const { path: filePath, contents } = rawFile as Record<string, unknown>;
    assertSafeRelPath(filePath);
    if (typeof contents !== 'string') {
      throw new SkillFilesError(`skill '${id}' file '${filePath}' contents must be a string`);
    }
    return { path: filePath, contents };
  });
  if (!files.some((f) => f.path === 'SKILL.md')) {
    throw new SkillFilesError(`skill '${id}' is missing SKILL.md`);
  }
  return files;
}

/**
 * Writes checked files under `skillDir`, which must exist. They are read-only
 * (0444) and never executable: a skill's scripts run through their interpreter.
 */
export async function writeSkillFiles(skillDir: string, files: readonly SkillFile[]): Promise<void> {
  for (const file of files) {
    const full = path.join(skillDir, file.path);
    // The path checks already rule this out. Kept in case they ever don't.
    if (!full.startsWith(skillDir + path.sep)) {
      throw new SkillFilesError(`skill file '${file.path}' escapes skill dir`);
    }
    await fs.mkdir(path.dirname(full), { recursive: true, mode: 0o755 });
    await fs.writeFile(full, file.contents, { mode: 0o444, encoding: 'utf-8' });
  }
}

/**
 * Makes every folder in a skill read-only (0555). The model runs as the folders'
 * owner, and in a writable folder it could delete a read-only file and put its
 * own in its place.
 */
export async function lockDirsReadOnly(dir: string): Promise<void> {
  await chmodDirs(dir, 0o555);
}

/** So that a skill can be deleted: nothing can be removed from a locked folder. */
export async function unlockDirs(dir: string): Promise<void> {
  await chmodDirs(dir, 0o755);
}

async function chmodDirs(dir: string, mode: number): Promise<void> {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) await chmodDirs(path.join(dir, entry.name), mode);
  }
  await fs.chmod(dir, mode);
}
