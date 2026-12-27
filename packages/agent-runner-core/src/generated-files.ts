import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  agentFileBlock,
  attachmentBlockFromArtifact,
  type AgentFileBlock,
  type AttachmentBlock,
  type ContentBlock,
  type ToolCall,
} from '@ax/ipc-protocol';
import { mediaTypeFromExtension } from './artifact-publish-executor.js';

// Auto-attach (TASK-1012). A file a turn leaves in the agent's home is attached
// to that turn BY REFERENCE: an `agent_file` chip that names the file by its key
// relative to the home, the same key the Files tab lists it by. No byte leaves
// the sandbox here and nothing is copied into the blob store, so the file is
// charged once, as an agent file. The chip downloads the file itself, live,
// through the host's confined reader. A file the model publishes explicitly
// (`artifact_publish`) is shown by its artifact card instead, so it gets no
// chip here.
//
// /files is also HOME. Configuration, SDK state and dependencies are not
// deliverables. Never follow symlinks, including intermediate directories.
const OMIT = new Set(['node_modules', 'venv', '__pycache__']);
const MAX_ENTRIES = 10_000;

/** The home holds more entries than one scan visits: not the same as a scan that broke. */
class ScanLimitError extends Error {}

async function snapshot(root: string, maxEntries: number): Promise<Set<string>> {
  const realRoot = await fs.realpath(root);
  const files = new Set<string>();
  const pending = [''];
  let count = 0;
  while (pending.length > 0) {
    const dir = pending.pop()!;
    const absolute = path.join(root, dir);
    // A directory may have been swapped since readdir. Do not scan outside
    // the configured root; `agentFileReference` checks each file again.
    const real = await fs.realpath(absolute);
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) continue;
    for (const entry of await fs.readdir(absolute, { withFileTypes: true })) {
      if (++count > maxEntries) throw new ScanLimitError('generated-file scan limit');
      if (entry.name.startsWith('.') || OMIT.has(entry.name)) continue;
      const relative = path.join(dir, entry.name);
      if (entry.isDirectory()) pending.push(relative);
      else if (entry.isFile() && !/\.py[cod]$/.test(entry.name)) files.add(relative);
    }
  }
  return files;
}

/**
 * What the policy gate said about one automatic attach. `unavailable` is a check
 * that wasn't made: the runner got no answer from the gate, or the host answered
 * that it could not check. `denied` is any other no from the host (in
 * production, its own gate failing closed: no rule denies artifact_publish).
 * Kept apart so the log tells them apart. `held` is refused like the other two: the
 * runner keeps no held path for its own calls (TASK-1021), so nothing ever
 * attaches a held file. No shipped rule holds one: @ax/tool-policy's
 * verdicts.test.ts pins that, and says what a hold would need built first.
 */
export type GateVerdict =
  | { kind: 'allow' }
  | { kind: 'held' }
  | { kind: 'denied' }
  | { kind: 'unavailable' };

/** Why a generated file could not become a chip. Never carries a path or a name. */
export type GeneratedFileFailure =
  | 'denied'
  | 'held'
  | 'unavailable'
  | 'scan-limit'
  | 'unaddressable-name'
  | 'not-a-regular-file'
  | 'outside-root'
  | 'error';

/** Thrown by `agentFileReference`; `reason` is typed so callers never match on messages. */
export class AgentFileReferenceError extends Error {
  constructor(readonly reason: 'unaddressable-name' | 'not-a-regular-file' | 'outside-root', message: string) {
    super(message);
    this.name = 'AgentFileReferenceError';
  }
}

/** The gate did not allow the call. */
class GateRefusedError extends Error {
  constructor(readonly reason: Exclude<GateVerdict['kind'], 'allow'>) {
    super(`not allowed (${reason})`);
  }
}

/** A fresh note block each time: nothing downstream shares one. */
function note(text: string): ContentBlock {
  return { type: 'text', text };
}
// The person reads these notes, so none of them may ask for the files to be
// attached or published again (TASK-1021): asking the agent to do that makes
// it call artifact_publish, which copies the file into the blob store and
// charges it twice. A file the turn saved is in the agent's files, so the
// notes point at the Files tab, without promising a file is there: a refusal
// can race a delete, and a failed scan may mean the home itself is gone.
const NOT_ATTACHED = 'Some new files could not be attached here. Look for them in the Files tab.';
const NOT_NAMEABLE = "Some new files have names we can't link to here (for example, ones with a colon). Ask the agent to rename them.";
const SCAN_FAILED = 'We could not check for new files to attach. Look in the Files tab for anything the agent saved.';

function scanFailure(err: unknown): GeneratedFileFailure {
  return err instanceof ScanLimitError ? 'scan-limit' : 'error';
}

/**
 * The `agent_file` chip for `relative`, a file under `root` (the agent's home).
 *
 * The file must still be a regular file: `lstat`, so a symlink is refused
 * rather than followed, and so is a folder. Its real path must stay under the
 * real root (the publish executor's containment check), which catches a
 * folder swapped since the scan for a link that leads out. Only metadata is
 * read, no bytes, so no size cap applies here: the download route answers for
 * size, and serves only what its no-follow reader can still open.
 *
 * Throws for anything that cannot be a chip, including a name the Files tab
 * cannot address (`notes: q3.md`), so the caller reports it rather than
 * attaching a chip that can only fail to download.
 */
export async function agentFileReference(root: string, relative: string): Promise<AgentFileBlock> {
  const absolute = path.join(root, relative);
  const stat = await fs.lstat(absolute);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new AgentFileReferenceError('not-a-regular-file', 'not a regular file');
  const [realRoot, realFile] = await Promise.all([fs.realpath(root), fs.realpath(absolute)]);
  if (!realFile.startsWith(realRoot + path.sep)) throw new AgentFileReferenceError('outside-root', 'resolved outside the agent files');
  const chip = agentFileBlock({
    path: relative.split(path.sep).join('/'),
    mediaType: mediaTypeFromExtension(path.basename(relative)),
    sizeBytes: stat.size,
  });
  if (chip === null) throw new AgentFileReferenceError('unaddressable-name', 'not a key the Files tab can address');
  return chip;
}

/**
 * The root-relative paths the model's explicit `artifact_publish` calls
 * published this turn (so auto-attach skips them), and a download chip for any
 * result that can still make one. Today's results name no file name, media type
 * or size, so they make none: the artifact's card shows them.
 *
 * A chip names the artifact by id (`artifactId`); where the file sat in the
 * sandbox never leaves it (Invariant 1). The result rides a tool_result, so
 * every field is re-checked: one that cannot make a valid chip yields nothing.
 */
export function publishedAttachments(
  calls: ContentBlock[],
  results: ContentBlock[],
): { blocks: AttachmentBlock[]; paths: string[] } {
  const ids = new Set(calls.flatMap(block => block.type === 'tool_use' &&
    (block.name === 'artifact_publish' || block.name === 'mcp__ax-sandbox-tools__artifact_publish')
    ? [block.id] : []));
  const blocks: AttachmentBlock[] = [];
  const paths: string[] = [];
  for (const block of results) {
    if (block.type !== 'tool_result' || block.is_error || block.held || !ids.has(block.tool_use_id)) continue;
    const texts = typeof block.content === 'string' ? [block.content]
      : block.content.flatMap(c => c.type === 'text' ? [c.text] : []);
    for (const text of texts) {
      let value: unknown;
      try { value = JSON.parse(text); } catch { continue; /* A non-artifact tool result has no chip. */ }
      // Every successful publish counts, chip or not: the artifact's card shows
      // the file, so auto-attach must not chip it as well.
      const published = (value as { path?: unknown } | null)?.path;
      if (typeof published === 'string') paths.push(published);
      const chip = attachmentBlockFromArtifact(value);
      if (chip !== null) blocks.push(chip);
    }
  }
  return { blocks, paths };
}

export interface GeneratedFiles {
  collect(alreadyPublished?: readonly string[]): Promise<ContentBlock[]>;
}

/** The notes a turn-end owes; each goes out at most once. */
interface Notes { failed: boolean; unnameable: boolean }

/**
 * Attaches, by reference, the files each turn creates under `root`.
 *
 * A session baseline avoids attaching existing files again after a resume.
 * Every new file passes the same policy gate a model's own `artifact_publish`
 * call does, then its chip is reported as that call's outcome. Only `allow`
 * attaches. In production that gate allows or fails closed: @ax/tool-policy's
 * artifacts.publish rule is allow, and publishing is not an ability a person
 * can switch (TASK-1019). TASK-1017's held-approval path for these calls was
 * never reachable and was deleted (TASK-1021), so a hold attaches nothing.
 */
export async function trackGeneratedFiles(opts: {
  root: string;
  /** The policy gate a model's own artifact_publish call gets. Only `allow` attaches. */
  admit: (call: ToolCall) => Promise<GateVerdict>;
  /** Reports the attached chip as that call's outcome (tool.post-call). */
  attached: (call: ToolCall, chip: AgentFileBlock) => Promise<void>;
  /** Called once per failure with a reason code only: never a path or a filename. */
  warn: (reason: GeneratedFileFailure) => void;
  /** Test seam: the most directory entries one scan visits. */
  maxEntries?: number;
}): Promise<GeneratedFiles> {
  const maxEntries = opts.maxEntries ?? MAX_ENTRIES;
  let baseline: Set<string> | null;
  try { baseline = await snapshot(opts.root, maxEntries); }
  catch (err) { baseline = null; opts.warn(scanFailure(err)); }

  /**
   * The chip for `relative`, once the gate allows `call`. Throws otherwise.
   *
   * Reference first: a file that can never be a chip must not reach the gate,
   * where it could park a decision for a person to answer. Only a chip that
   * will pass the host's block check is attached.
   */
  async function attach(call: ToolCall, relative: string): Promise<AgentFileBlock> {
    const chip = await agentFileReference(opts.root, relative);
    const verdict = await opts.admit(call);
    if (verdict.kind !== 'allow') throw new GateRefusedError(verdict.kind);
    await opts.attached(call, chip);
    return chip;
  }

  function report(err: unknown, notes: Notes): void {
    const reason: GeneratedFileFailure =
      err instanceof AgentFileReferenceError || err instanceof GateRefusedError ? err.reason : 'error';
    // A name the Files tab cannot address is not fixed by trying again.
    if (reason === 'unaddressable-name') notes.unnameable = true;
    else notes.failed = true;
    opts.warn(reason);
  }

  return {
    async collect(alreadyPublished = []) {
      let current: Set<string>;
      try { current = await snapshot(opts.root, maxEntries); }
      catch (err) {
        opts.warn(scanFailure(err));
        return [note(SCAN_FAILED)];
      }
      // A failed baseline must never turn every existing file into an output.
      if (baseline === null) { baseline = current; return []; }
      const blocks: ContentBlock[] = [];
      const notes: Notes = { failed: false, unnameable: false };
      for (const relative of [...current].sort()) {
        if (baseline.has(relative) || alreadyPublished.includes(relative)) continue;
        const call: ToolCall = {
          id: randomUUID(), name: 'artifact_publish',
          input: { path: path.join(opts.root, relative) },
        };
        try { blocks.push(await attach(call, relative)); }
        catch (err) { report(err, notes); }
      }
      baseline = current;
      // The chips, then each note once.
      if (notes.failed) blocks.push(note(NOT_ATTACHED));
      if (notes.unnameable) blocks.push(note(NOT_NAMEABLE));
      return blocks;
    },
  };
}
