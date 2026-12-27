import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { restoreTranscriptForResume, shipTranscriptDelta } from '@ax/agent-runner-core';
import type { IpcClient } from '@ax/ipc-protocol';
import {
  createJsonlTranscriptSource,
  encodeProjectSlug,
  locateJsonl,
  type Restored,
} from '../jsonl-transcript-source.js';

describe('createJsonlTranscriptSource', () => {
  it('reads the jsonl bytes from under an unknown project slug', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonl-src-'));
    const transcriptDir = join(root, 'transcripts');
    const dir = join(transcriptDir, '-some-encoded-slug');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'sess-1.jsonl'), '{"type":"user"}\n');

    const source = createJsonlTranscriptSource(transcriptDir, root);
    // The seam hands core BYTES, not a path — core must not learn that this
    // runner's transcript is a file at all.
    const bytes = await source.read('sess-1');
    expect(bytes?.toString('utf8')).toBe('{"type":"user"}\n');
    // The walk that found it is still exported for turn-end-uuid.ts.
    await expect(locateJsonl(transcriptDir, 'sess-1')).resolves.toBe(
      join(dir, 'sess-1.jsonl'),
    );
  });

  it('read returns null when no transcript exists yet', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonl-src-'));
    const source = createJsonlTranscriptSource(join(root, 'transcripts'), root);
    await expect(source.read('sess-missing')).resolves.toBeNull();
  });

  it('write puts bytes at the SDK slug path and creates the directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonl-src-'));
    const transcriptDir = join(root, 'transcripts');
    const source = createJsonlTranscriptSource(transcriptDir, root);
    const bytes = Buffer.from('u1\na1\na2\n', 'utf8');

    // The SDK jsonl is opaque to this source, so it can never refuse bytes.
    await expect(source.write('sess-resume', bytes)).resolves.toBe('accepted');

    // This is the SDK-private on-disk layout `restoreTranscriptForResume` in
    // @ax/agent-runner-core no longer knows about — it's entirely this
    // source's responsibility now.
    const slug = encodeProjectSlug(await realpath(root));
    const written = await readFile(
      join(transcriptDir, slug, 'sess-resume.jsonl'),
    );
    expect(written.equals(bytes)).toBe(true);

    // The next read() for the same session returns exactly what write() wrote.
    const roundTripped = await source.read('sess-resume');
    expect(roundTripped?.equals(bytes)).toBe(true);
  });

  it('writes what `restored` made of a transcript, and asks it nothing about another runner’s', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonl-src-'));
    const asked: string[] = [];
    const source = createJsonlTranscriptSource(join(root, 'transcripts'), root, async (bytes) => {
      asked.push(bytes.toString('utf8'));
      return { transcript: Buffer.from('shorter\n') };
    });
    await expect(source.write('sess', Buffer.from('as it came\n'))).resolves.toBe('accepted');
    expect((await source.read('sess'))?.toString('utf8')).toBe('shorter\n');
    await expect(source.write('other', Buffer.from('{"v":1,"runner":"aisdk"}\n'))).resolves.toBe('unusable');
    expect(asked).toEqual(['as it came\n']);
  });

  describe('keeps the record of a chat', () => {
    const RECORD = '{"n":1}\n{"n":2}\n';
    /** A host with that record, and what a turn leaves of it. */
    async function chat(restored: (bytes: Buffer) => Promise<Restored>) {
      const root = await mkdtemp(join(tmpdir(), 'jsonl-src-'));
      const transcripts = join(root, 'transcripts');
      const source = createJsonlTranscriptSource(transcripts, root, restored);
      const sent: string[] = [];
      let stored = RECORD;
      const client = {
        callBinary: async () => {
          await writeFile(join(root, 'fetched'), stored);
          return { path: join(root, 'fetched'), bytes: stored.length };
        },
        callBinaryUpload: async (action: string, body: Buffer, query?: Record<string, string>) => {
          sent.push(action);
          const same = createHash('sha256').update(stored).digest('hex') === query?.['prefixHash'];
          if (action === 'session.append-transcript' && !same) return { outcome: 'resync-required', maxSeq: 2 };
          stored = action === 'session.append-transcript' ? stored + body.toString() : body.toString();
          return { outcome: 'appended', maxSeq: stored.split('\n').length - 1 };
        },
      } as unknown as IpcClient;
      const resume = () => restoreTranscriptForResume({ client, source, sessionId: 'sess-1' });
      /** The end of a turn that left `text` in its session's file. */
      const end = async (sessionId: string, text: string, state = { sentOffset: 0, sentSeq: 0 }) => {
        const dir = join(transcripts, encodeProjectSlug(await realpath(root)));
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, `${sessionId}.jsonl`), text);
        const { outcome, ...next } = await shipTranscriptDelta({ client, source, sessionId, state });
        return { outcome, next };
      };
      const onDisk = async () => (await readFile((await locateJsonl(transcripts, 'sess-1'))!)).toString();
      return { transcripts, resume, end, onDisk, stored: () => stored, sent };
    }

    it('sends only what came after a stand-in, turn after turn', async () => {
      const c = await chat(async () => ({ standIn: Buffer.from('{}\n{"n":2}\n') }));
      const { written, state } = await c.resume();
      expect(written).toBe(true);
      expect(await c.onDisk()).toBe('{}\n{"n":2}\n');
      const first = await c.end('sess-1', '{}\n{"n":2}\n{"n":3}\n{"n":', state);
      expect(first.outcome).toBe('appended');
      const second = await c.end('sess-1', '{}\n{"n":2}\n{"n":3}\n{"n":4}\n', first.next);
      expect(second.outcome).toBe('appended');
      expect(c.stored()).toBe(`${RECORD}{"n":3}\n{"n":4}\n`);
      expect(c.sent).not.toContain('session.replace-transcript');
    });

    it('sends nothing when the file no longer starts with the stand-in, and says so once', async () => {
      const log = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      onTestFinished(() => log.mockRestore());
      const c = await chat(async () => ({ standIn: Buffer.from('{}\n{"n":2}\n') }));
      const { state } = await c.resume();
      for (const text of ['{}\n{"n":3}\n', '{}\n{"n":3}\n{"n":4}\n']) {
        expect((await c.end('sess-1', text, state)).outcome).toBe('no-transcript');
        expect(log.mock.calls).toEqual([['{"event":"transcript_not_sent","code":"stand-in-changed"}\n']]);
      }
      expect([c.stored(), c.sent]).toEqual([RECORD, []]);
    });

    // The shell sends nothing at all then: "a conversation whose history could not be put
    // back" in @ax/agent-runner-core's run-runner.test.ts.
    it('fails, rather than let the SDK start without it, when it cannot be made or written', async () => {
      const unmade = await chat(() => Promise.reject(new Error('No.')));
      await expect(unmade.resume()).rejects.toThrow('No.');
      for (const restored of [{ standIn: Buffer.from('{}\n') }, { transcript: Buffer.from('{"n":2}\n') }]) {
        const c = await chat(async () => restored);
        // A file where the folder should go.
        await writeFile(c.transcripts, '');
        await expect(c.resume()).rejects.toThrow();
      }
    });
  });

  it('write keys the project dir on the SDK cwd, not on the transcript directory', async () => {
    // The SDK reads `projects/<slug(cwd)>/<sid>.jsonl`, where cwd is the dir it
    // runs in (the agent home, /files), NOT the transcript directory. A restore
    // keyed on any other slug is invisible to it and every resumed turn dies
    // with "No conversation found with session ID". Reproduced against the
    // real SDK 0.2.119.
    const root = await mkdtemp(join(tmpdir(), 'jsonl-src-'));
    const transcriptDir = join(root, 'transcripts');
    const sdkCwd = join(root, 'files');
    await mkdir(transcriptDir, { recursive: true });
    await mkdir(sdkCwd, { recursive: true });
    const source = createJsonlTranscriptSource(transcriptDir, sdkCwd);
    const bytes = Buffer.from('u1\na1\n', 'utf8');

    await expect(source.write('sess-files', bytes)).resolves.toBe('accepted');

    const projects = transcriptDir;
    const sdkSlug = encodeProjectSlug(await realpath(sdkCwd));
    const written = await readFile(join(projects, sdkSlug, 'sess-files.jsonl'));
    expect(written.equals(bytes)).toBe(true);
    // Nothing lands under any other slug: that is where the SDK does
    // NOT look, and a stale copy there could shadow the real one in locateJsonl.
    expect(await readdir(projects)).toEqual([sdkSlug]);
    // The delta-ship reader still finds it (it walks every slug dir).
    expect((await source.read('sess-files'))?.equals(bytes)).toBe(true);
  });
});

describe('encodeProjectSlug', () => {
  it('mirrors the SDK encoding (realpath cwd → non-alnum to dash)', () => {
    expect(encodeProjectSlug('/files')).toBe('-files');
    expect(encodeProjectSlug('/var/lib/ax')).toBe('-var-lib-ax');
  });

  it('truncates + hash-suffixes an over-200-char path (SDK P0 cap)', () => {
    const longPath = '/' + 'a'.repeat(250);
    const slug = encodeProjectSlug(longPath);
    // dashed = '-' + 250 'a' = 251 chars > 200 → truncate to 200 + '-' + hash.
    const dashed = longPath.replace(/[^a-zA-Z0-9]/g, '-');
    // Reproduce the SDK's djb2-style hash to pin the exact suffix.
    let h = 0;
    for (let i = 0; i < longPath.length; i++) {
      h = ((h << 5) - h + longPath.charCodeAt(i)) | 0;
    }
    const expected = `${dashed.slice(0, 200)}-${Math.abs(h).toString(36)}`;
    expect(slug).toBe(expected);
    expect(slug.startsWith(dashed.slice(0, 200))).toBe(true);
  });
});
