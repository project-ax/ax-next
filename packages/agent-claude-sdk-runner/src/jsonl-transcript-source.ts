import { mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  TranscriptSource,
  TranscriptWriteOutcome,
} from '@ax/agent-runner-core';

/**
 * Locate the runner-native jsonl for `sessionId`. The SDK writes
 * `<transcript dir>/<cwd-slug>/<sessionId>.jsonl`; we don't know the slug a
 * priori (it's the SDK's encoding of realpath(cwd)), so we readdir-walk
 * `transcriptDir` and pick the dir holding the file. Returns null when no such
 * file exists yet. The single copy of this walk: `turn-end-uuid.ts` imports it.
 *
 * `transcriptDir` is the directory that directly holds the slug dirs. When the
 * sandbox stamps a transcripts root it is the link TARGET, not the
 * `$CLAUDE_CONFIG_DIR/projects` link path (see `transcript-dir.ts`).
 */
export async function locateJsonl(
  transcriptDir: string,
  sessionId: string,
): Promise<string | null> {
  let entries: string[];
  try {
    entries = await readdir(transcriptDir);
  } catch {
    return null;
  }
  for (const slug of entries) {
    const candidate = join(transcriptDir, slug, `${sessionId}.jsonl`);
    try {
      await stat(candidate);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

// Mirror of the SDK's project-dir-slug length cap. A realpath longer than this
// is truncated to SLUG_MAX chars + '-' + a stable hash of the FULL path, so two
// long paths sharing a prefix don't collide. Verified against the vendored SDK
// 0.2.119: `var P0=200`.
const SLUG_MAX = 200;

/**
 * Stable hash the SDK appends to an over-length slug. Byte-for-byte port of the
 * vendored SDK's `kB`/`gE` (a djb2-style 32-bit rolling hash, |0-truncated each
 * step, then `Math.abs(...).toString(36)`). Replicated exactly so a long
 * workspace path resolves to the SAME dir the SDK computes.
 */
function slugHash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h).toString(36);
}

/**
 * The SDK derives the project-dir name from `realpath(cwd)` by replacing each
 * non-alphanumeric character with `-` (so `/files` → `-files`,
 * `/var/lib/ax` → `-var-lib-ax`), truncating to 200 chars + a hash suffix when
 * longer. We mirror that exact transform so the dir we WRITE on resume is the
 * same one the SDK READS when it opens `query({ resume })`. Verified against the
 * vendored SDK 0.2.119 (`replace(/[^a-zA-Z0-9]/g,"-")` + the P0=200 cap).
 */
export function encodeProjectSlug(cwdRealpath: string): string {
  const dashed = cwdRealpath.replace(/[^a-zA-Z0-9]/g, '-');
  if (dashed.length <= SLUG_MAX) return dashed;
  return `${dashed.slice(0, SLUG_MAX)}-${slugHash(cwdRealpath)}`;
}

/**
 * Write reconstructed transcript bytes to
 * `<transcriptDir>/<slug>/<sessionId>.jsonl` — the path the SDK reads on
 * `query({ resume })` (directly, or through the `$CLAUDE_CONFIG_DIR/projects`
 * link). The slug is the SDK's encoding of realpath(`sdkCwd`), the directory
 * the runner passes to `query({ cwd })`, NOT of the transcript directory.
 * realpath resolves any symlink the SDK would also resolve.
 */
/**
 * Does this transcript announce that some OTHER runner wrote it?
 *
 * The premise this function exists to defend against used to be stated here as
 * fact: "any bytes the host store returns are, by construction, in the shape the
 * SDK reads back." That holds only while a conversation never changes runner.
 * Switch an agent from `aisdk` to `claude-sdk` mid-conversation and the host
 * store hands THIS source the aisdk runner's transcript — which we adopted,
 * handed to `query({ resume })`, and the SDK died on with "No conversation found
 * with session ID", exiting 1. Every later turn on that conversation crashed the
 * same way, so the conversation was permanently stuck. Found by the §8
 * acceptance walk; the SDK-direction twin of the check `transcript-codec.ts`
 * already does in the aisdk runner.
 *
 * The rule is deliberately narrow: reject ONLY a first line that is a JSON
 * object carrying a top-level `runner` string — the header every runner-native
 * serializer in this repo stamps (`{"v":1,"runner":"aisdk"}`; see
 * `TRANSCRIPT_RUNNER` in @ax/agent-aisdk-runner's transcript-codec.ts, re-checked
 * here rather than imported — invariant I2, no cross-plugin imports). The SDK's
 * own jsonl never carries that key: its first line is a record like
 * `{"type":"queue-operation",…,"sessionId":"…"}`. Anything we cannot positively
 * identify as foreign is still ACCEPTED, because a false "unusable" would
 * silently break resume for genuine SDK sessions — a worse failure than the one
 * being fixed.
 */
export function isForeignRunnerTranscript(bytes: Buffer): boolean {
  // Only the header line matters, and it is tiny. Cap the slice so a multi-MB
  // transcript is never fully decoded just to read its first line.
  const head = bytes.subarray(0, 4096).toString('utf8');
  const newline = head.indexOf('\n');
  const firstLine = (newline === -1 ? head : head.slice(0, newline)).trim();
  if (firstLine.length === 0) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(firstLine);
  } catch {
    // Unparseable is not positively foreign — leave it to the SDK, which is
    // the behaviour that shipped before this check existed.
    return false;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return false;
  }
  return typeof (parsed as { runner?: unknown }).runner === 'string';
}

/**
 * What a stored transcript becomes on its way to the file the SDK resumes.
 *
 * - `transcript`: the chat's record from here on, changed or not. If it was changed,
 *   the next ship finds that the file no longer starts with the host's lines, and
 *   replaces them all (`shipTranscriptDelta`), as it does when the SDK rewrites one.
 * - `standIn`: for this sandbox only. The host keeps the record as it is and is sent
 *   what the SDK adds. Null when there is nothing we can hand over: the SDK then
 *   starts without a history, and nothing of this sandbox's session is sent, because
 *   a session that starts afresh would replace the record.
 */
export type Restored = { transcript: Buffer } | { standIn: Buffer | null };

async function writeJsonl(
  transcriptDir: string,
  sdkCwd: string,
  sessionId: string,
  bytes: Buffer,
): Promise<void> {
  let cwdReal: string;
  try {
    cwdReal = await realpath(sdkCwd);
  } catch {
    cwdReal = sdkCwd;
  }
  const slug = encodeProjectSlug(cwdReal);
  const dir = join(transcriptDir, slug);
  await mkdir(dir, { recursive: true, mode: 0o755 });
  const jsonlPath = join(dir, `${sessionId}.jsonl`);
  await writeFile(jsonlPath, bytes);
}

/**
 * The Claude Agent SDK writes `${CLAUDE_CONFIG_DIR}/projects/<cwd-slug>/<sid>.jsonl`.
 * We don't know the slug a priori (it's the SDK's encoding of realpath(cwd)),
 * so we readdir-walk the transcript directory and pick the dir holding the file.
 *
 * `transcriptDir` directly holds the slug dirs; `sdkCwd` is the directory the
 * SDK subprocess runs in (what `write` slugs).
 *
 * `restored` may change a transcript of our own on its way to that file: `Restored`.
 */
export function createJsonlTranscriptSource(
  transcriptDir: string,
  sdkCwd: string,
  restored: (bytes: Buffer) => Promise<Restored> = async (transcript) => ({ transcript }),
): TranscriptSource {
  /** What the SDK's file starts with instead of the record. Null: with neither. */
  let standIn: { file: Buffer | null; record: Buffer } | undefined;
  return {
    // The seam is BYTES, not a path (see TranscriptSource in
    // @ax/agent-runner-core): locate the jsonl, then read it. A missing file is
    // `null` — "nothing to ship this turn", not an error.
    read: async (sessionId: string) => {
      const jsonlPath = await locateJsonl(transcriptDir, sessionId);
      if (jsonlPath === null) return null;
      const bytes = await readFile(jsonlPath);
      if (standIn === undefined) return bytes;
      const { file, record } = standIn;
      // Rather nothing of this turn in the record than the stand-in in its place.
      if (file === null || !bytes.subarray(0, file.length).equals(file)) return null;
      return Buffer.concat([record, bytes.subarray(file.length)]);
    },
    write: async (sessionId: string, bytes: Buffer): Promise<TranscriptWriteOutcome> => {
      // Refuse BEFORE writing: adopting the bytes and then reporting 'unusable'
      // would leave a foreign jsonl sitting at the path the SDK reads, so a later
      // boot could still find and choke on it.
      if (isForeignRunnerTranscript(bytes)) {
        process.stderr.write(
          `runner: cannot resume transcript for session ${sessionId}: ` +
            `it was written by another runner; starting fresh\n`,
        );
        return 'unusable';
      }
      const next = await restored(bytes);
      const file = 'transcript' in next ? next.transcript : next.standIn;
      // Until the file is there. If it can't be written, the SDK starts afresh as well.
      standIn = { file: null, record: bytes };
      if (file === null) return 'unusable';
      await writeJsonl(transcriptDir, sdkCwd, sessionId, file);
      standIn = 'transcript' in next ? undefined : { file, record: bytes };
      return 'accepted';
    },
  };
}
