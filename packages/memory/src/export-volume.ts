import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { isAbsolute, join, parse, posix, resolve, sep } from 'node:path';

import { safePath } from '@ax/core';
import type { NfsMountSpec } from '@ax/sandbox-mount-protocol';
import { MEMORY_FACTS_EXPORT_ROOT, volumeAgentKey } from '@ax/sandbox-protocol';
export { volumeAgentKey } from '@ax/sandbox-protocol';

import { parseFactsPath, type FactsPath } from './export-paths.js';
import { asExported, holdsAny } from './export-render.js';

export const MEMORY_MOUNT_PATH = '/memory';

export interface MemoryVolumeConfig {
  hostRoot: string;
  backing: { server: string; exportPath: string };
}

export function validateVolumeConfig(volume: MemoryVolumeConfig): void {
  if (typeof volume.hostRoot !== 'string' || !isAbsolute(volume.hostRoot)) {
    throw new Error('memory export volume hostRoot must be an absolute path');
  }
  const hostRoot = resolve(volume.hostRoot);
  if (hostRoot === parse(hostRoot).root) {
    throw new Error('memory export volume hostRoot must not be the filesystem root');
  }
  if (
    typeof volume.backing?.server !== 'string' ||
    volume.backing.server.trim() === '' ||
    typeof volume.backing?.exportPath !== 'string' ||
    !posix.isAbsolute(volume.backing.exportPath)
  ) {
    throw new Error(
      'memory export volume backing must name a non-empty server and an absolute exportPath',
    );
  }
}

export function memoryMountSpec(agentId: string, volume: MemoryVolumeConfig): NfsMountSpec {
  return {
    kind: 'nfs',
    role: 'memory',
    mountPath: MEMORY_MOUNT_PATH,
    server: volume.backing.server,
    exportPath: volume.backing.exportPath,
    subPath: `${volumeAgentKey(agentId)}/${MEMORY_FACTS_EXPORT_ROOT}`,
    readOnly: true,
  };
}

function assertConfined(baseReal: string, targetReal: string): void {
  if (targetReal !== baseReal && !targetReal.startsWith(baseReal + sep)) {
    throw new Error(`export volume path escapes its root: ${targetReal}`);
  }
}

async function lstatOrAbsent(path: string) {
  const stat = await fs.lstat(path).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return undefined;
    throw err;
  });
  return stat;
}

async function ensureDirComponent(parent: string, name: string, anchor: string): Promise<string> {
  const dir = join(parent, name);
  const stat = await lstatOrAbsent(dir);
  if (stat !== undefined) {
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`export volume refuses a non-directory component: ${dir}`);
    }
  } else {
    await fs.mkdir(dir);
  }
  const real = await fs.realpath(dir);
  assertConfined(anchor, real);
  return dir;
}

/** `changed` is true iff a file was written into place or removed. */
export async function syncFactsVolume(
  volume: MemoryVolumeConfig,
  agentId: string,
  desired: ReadonlyMap<FactsPath, string>,
): Promise<{ changed: boolean }> {
  validateVolumeConfig(volume);
  const hostRoot = resolve(volume.hostRoot);
  await fs.mkdir(hostRoot, { recursive: true });
  const hostReal = await fs.realpath(hostRoot);
  if (hostReal === parse(hostReal).root) {
    throw new Error('memory export volume hostRoot resolves to the filesystem root');
  }

  const desiredChecked = new Map<FactsPath, string>();
  for (const [factsPath, content] of desired) {
    if (parseFactsPath(factsPath) !== factsPath) {
      throw new Error(`export volume refused an unparseable facts path: ${factsPath}`);
    }
    desiredChecked.set(factsPath, content);
  }

  const agentDir = await ensureDirComponent(hostReal, volumeAgentKey(agentId), hostReal);
  const agentReal = await fs.realpath(agentDir);
  assertConfined(hostReal, agentReal);
  if (agentReal !== agentDir && agentReal !== join(hostReal, volumeAgentKey(agentId))) {
    throw new Error(`export volume agent dir resolves outside its slot: ${agentReal}`);
  }

  let factsDir = agentDir;
  for (const segment of MEMORY_FACTS_EXPORT_ROOT.split('/')) {
    factsDir = await ensureDirComponent(factsDir, segment, agentReal);
  }
  const factsReal = await fs.realpath(factsDir);
  assertConfined(agentReal, factsReal);

  let changed = false;
  const keep = new Set<string>();
  for (const [factsPath, content] of desiredChecked) {
    const rel = factsPath.slice(MEMORY_FACTS_EXPORT_ROOT.length + 1);
    const segments = rel.split('/');
    const target = safePath(factsDir, ...segments);
    let parentDir = factsDir;
    for (const segment of segments.slice(0, -1)) {
      parentDir = await ensureDirComponent(parentDir, segment, factsReal);
    }
    const leaf = await lstatOrAbsent(target);
    if (leaf !== undefined && (!leaf.isFile() || leaf.isSymbolicLink())) {
      throw new Error(`export volume refuses a non-regular file: ${target}`);
    }
    keep.add(target);
    const tmp = join(parentDir, `.export-${randomUUID()}.tmp`);
    const existing = leaf === undefined ? undefined : await fs.readFile(target);
    if (existing !== undefined && existing.equals(Buffer.from(content, 'utf-8'))) continue;
    try {
      await fs.writeFile(tmp, content, { encoding: 'utf-8', flag: 'wx' });
      await fs.rename(tmp, target);
      changed = true;
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const entryPath = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error(`export volume refuses a symlink inside the facts tree: ${entryPath}`);
      }
      if (entry.isDirectory()) {
        await walk(entryPath);
        continue;
      }
      if (!entry.isFile()) {
        throw new Error(`export volume refuses a non-regular file: ${entryPath}`);
      }
      if (keep.has(entryPath)) continue;
      const rel = entryPath.slice(factsDir.length + 1).split(sep).join('/');
      const parsed = parseFactsPath(`${MEMORY_FACTS_EXPORT_ROOT}/${rel}`);
      if (parsed !== undefined && !desiredChecked.has(parsed)) {
        await fs.unlink(entryPath);
        changed = true;
      }
    }
  };
  await walk(factsDir);
  return { changed };
}

/**
 * The agent's own slot in the volume, or `undefined` when it has none. Makes
 * nothing, and refuses anything but a real directory in its own place.
 */
async function agentSlot(volume: MemoryVolumeConfig, agentId: string): Promise<string | undefined> {
  validateVolumeConfig(volume);
  const hostRoot = resolve(volume.hostRoot);
  if ((await lstatOrAbsent(hostRoot)) === undefined) return undefined;
  const hostReal = await fs.realpath(hostRoot);
  if (hostReal === parse(hostReal).root) {
    throw new Error('memory export volume hostRoot resolves to the filesystem root');
  }
  return childDir(hostReal, volumeAgentKey(agentId));
}

/** `parent/name` when it is a real directory, `undefined` when nothing is there. `parent` is a real path. */
async function childDir(parent: string, name: string): Promise<string | undefined> {
  const dir = join(parent, name);
  const stat = await lstatOrAbsent(dir);
  if (stat === undefined) return undefined;
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`export volume refuses a non-directory component: ${dir}`);
  }
  assertConfined(parent, await fs.realpath(dir));
  return dir;
}

/** Every regular file under `dir`. A symlink or anything else in there is refused. */
async function filesUnder(dir: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`export volume refuses a symlink inside the facts tree: ${path}`);
    if (entry.isDirectory()) files.push(...(await filesUnder(path)));
    else if (entry.isFile()) files.push(path);
    else throw new Error(`export volume refuses a non-regular file: ${path}`);
  }
  return files;
}

/**
 * Delete each of the agent's exported files that still holds one of these
 * values, a half-written leftover included. The next export writes it again
 * without them; the other files stay, for a session that is reading them.
 */
export async function removeFilesHolding(
  volume: MemoryVolumeConfig,
  agentId: string,
  values: readonly string[],
): Promise<void> {
  let dir = await agentSlot(volume, agentId);
  for (const segment of MEMORY_FACTS_EXPORT_ROOT.split('/')) {
    if (dir !== undefined) dir = await childDir(dir, segment);
  }
  if (dir === undefined) return;
  const exported = asExported(values);
  // All of them are listed first, so a refused one stops this before anything goes.
  for (const file of await filesUnder(dir)) {
    const text = await fs.readFile(file, 'utf-8');
    if (holdsAny(text, exported)) await fs.unlink(file);
  }
}

/** Delete the whole slot of an agent that is gone. */
export async function removeAgentFiles(volume: MemoryVolumeConfig, agentId: string): Promise<void> {
  const slot = await agentSlot(volume, agentId);
  if (slot === undefined) return;
  await filesUnder(slot);
  await fs.rm(slot, { recursive: true, force: true });
}
