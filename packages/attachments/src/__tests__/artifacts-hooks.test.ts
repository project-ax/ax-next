import { describe, it, expect } from 'vitest';
import { PluginError, makeAgentContext, type Logger } from '@ax/core';
import type { DownloadCopy } from '../artifacts/content-origin.js';
import { createArtifactsReadHandler } from '../artifacts/handlers.js';
import { MAX_RETAINED_VERSIONS } from '../artifacts/store.js';
import type {
  ArtifactsGetOutput,
  ArtifactsListOutput,
  ArtifactsReadOutput,
  ArtifactsSummaryOutput,
} from '../artifacts/types.js';
import { BYTES, SHA, SHA2, ctxFor, makeRig, publish, useArtifactsDb, type Rig } from './artifacts-fixture.js';
import { expectDownloadCopy } from './download-copy-reader.js';

useArtifactsDb();

function list(rig: Rig, agentId = 'agt-1', userId = 'u-1') {
  return rig.bus.call<unknown, ArtifactsListOutput>('artifacts:list', ctxFor(userId), { agentId });
}
function get(rig: Rig, artifactId: string, userId = 'u-1') {
  return rig.bus.call<unknown, ArtifactsGetOutput>('artifacts:get', ctxFor(userId), { artifactId });
}
function read(rig: Rig, artifactId: string, version?: number, userId = 'u-1') {
  return rig.bus.call<unknown, ArtifactsReadOutput>('artifacts:read', ctxFor(userId), {
    artifactId,
    ...(version !== undefined ? { version } : {}),
  });
}
function rename(rig: Rig, artifactId: string, title: string, userId = 'u-1') {
  return rig.bus.call<unknown, ArtifactsSummaryOutput>('artifacts:rename', ctxFor(userId), { artifactId, title });
}
function restore(rig: Rig, artifactId: string, version: number, userId = 'u-1') {
  return rig.bus.call<unknown, ArtifactsSummaryOutput>('artifacts:restore', ctxFor(userId), { artifactId, version });
}
function del(rig: Rig, artifactId: string, userId = 'u-1') {
  return rig.bus.call<unknown, { deleted: true }>('artifacts:delete', ctxFor(userId), { artifactId });
}

/** The code and message a refusal carries, so two refusals can be compared whole. */
async function refusal(p: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(PluginError);
    const e = err as PluginError;
    return { code: e.code, message: e.message };
  }
  throw new Error('expected a refusal');
}

describe('artifact owner hooks', () => {
  it("a team member lists an artifact made in another member's chat (D7)", async () => {
    const rig = await makeRig();
    const { artifactId } = await publish(rig, { conversationId: 'c-team-u1' });
    const { artifacts } = await list(rig, 'agt-team', 'u-2');
    expect(artifacts.map((a) => a.artifactId)).toEqual([artifactId]);
    // And may open it.
    expect((await get(rig, artifactId, 'u-2')).artifact.title).toBe('Q3 pipeline report');
  });

  it('a non-member gets the same not-found as a missing artifact from list, get, read, rename, restore and delete', async () => {
    const rig = await makeRig();
    const { artifactId } = await publish(rig);
    const missing = 'f'.repeat(32);

    const listForeign = await refusal(list(rig, 'agt-1', 'u-2'));
    const listMissing = await refusal(list(rig, 'agt-nope', 'u-2'));
    expect(listForeign).toEqual(listMissing);
    expect(listForeign.code).toBe('not-found');

    const calls: Array<(id: string) => Promise<unknown>> = [
      (id) => get(rig, id, 'u-2'),
      (id) => read(rig, id, undefined, 'u-2'),
      (id) => read(rig, id, 1, 'u-2'),
      (id) => rename(rig, id, 'Mine now', 'u-2'),
      (id) => restore(rig, id, 1, 'u-2'),
      (id) => del(rig, id, 'u-2'),
    ];
    for (const call of calls) {
      const foreign = await refusal(call(artifactId));
      const absent = await refusal(call(missing));
      expect(foreign).toEqual(absent);
      expect(foreign.code).toBe('not-found');
    }
    // Nothing the non-member tried changed it.
    const { artifact } = await get(rig, artifactId);
    expect(artifact.title).toBe('Q3 pipeline report');
  });

  it('an agents:resolve outage propagates as itself, not as not-found', async () => {
    const rig = await makeRig();
    const { artifactId } = await publish(rig);
    rig.outage.on = true;
    await expect(list(rig)).rejects.toMatchObject({ code: 'unknown' });
    await expect(get(rig, artifactId)).rejects.toMatchObject({ code: 'unknown' });
    await expect(del(rig, artifactId)).rejects.toMatchObject({ code: 'unknown' });
    rig.outage.on = false;
    expect((await list(rig)).artifacts).toHaveLength(1);
  });

  it('publish refuses a conversation the caller does not own (forbidden) and a sha the store lacks (not-found)', async () => {
    const rig = await makeRig();
    await expect(publish(rig, { conversationId: 'c-other' }, 'u-1', 'agt-2')).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(publish(rig, { sha256: 'c'.repeat(64) })).rejects.toMatchObject({ code: 'not-found' });
    expect((await list(rig)).artifacts).toEqual([]);
  });

  it("publish refuses an agent publishing into another agent's conversation", async () => {
    const rig = await makeRig();
    // u-1 owns c-1 (agt-1), but the session runs as agt-team.
    await expect(publish(rig, { conversationId: 'c-1' }, 'u-1', 'agt-team')).rejects.toMatchObject({
      code: 'forbidden',
    });
    // An owner-less session is not an agent, so only the owner gate applies.
    await expect(publish(rig, { conversationId: 'c-1' }, 'u-1', 'ownerless:s')).resolves.toMatchObject({ version: 1 });
  });

  it.each([
    ['an empty title', { title: ' \n ' }],
    ['a title over 200 characters', { title: 'x'.repeat(201) }],
    ['an absolute path', { sourcePath: '/etc/passwd' }],
    ['a path that climbs', { sourcePath: 'reports/../../secret.pdf' }],
    ['an empty segment', { sourcePath: 'reports//q3.pdf' }],
    ['an empty path', { sourcePath: '' }],
    ['a path over 1024 characters', { sourcePath: `${'d/'.repeat(512)}x.pdf` }],
  ])('publish refuses %s as invalid-payload', async (_name, args) => {
    const rig = await makeRig();
    await expect(publish(rig, args)).rejects.toMatchObject({ code: 'invalid-payload' });
  });

  it('publish: an unknown artifactId is not-found, and a path another artifact holds is a conflict', async () => {
    const rig = await makeRig();
    const a = await publish(rig, { sourcePath: 'a.pdf' });
    await publish(rig, { sourcePath: 'b.pdf' });
    await expect(publish(rig, { artifactId: 'f'.repeat(32) })).rejects.toMatchObject({ code: 'not-found' });
    await expect(publish(rig, { sourcePath: 'b.pdf', artifactId: a.artifactId })).rejects.toMatchObject({
      code: 'conflict',
    });
  });

  it('publish takes size from blob:stat and media type from the path, so nothing the caller sends can set either', async () => {
    const rig = await makeRig();
    const out = await rig.bus.call<Record<string, unknown>, { artifactId: string; kind: string; extension: string }>(
      'artifacts:publish',
      ctxFor('u-1', 'agt-1'),
      {
        conversationId: 'c-1',
        sha256: SHA2,
        sourcePath: 'reports/q3.pdf',
        title: 'Q3',
        // Not part of the input; a caller that sends them anyway steers nothing.
        mediaType: 'text/html',
        size: 1,
        sizeBytes: 1,
      },
    );
    expect(out).toMatchObject({ kind: 'document', extension: 'PDF' });
    const { artifact } = await get(rig, out.artifactId);
    expect(artifact).toMatchObject({ mediaType: 'application/pdf', sizeBytes: 5, preview: 'pdf' });
  });

  it("publish returns the stored title, so a person's rename shows", async () => {
    const rig = await makeRig();
    const { artifactId } = await publish(rig);
    await rename(rig, artifactId, 'Pipeline (final)');
    const again = await publish(rig, { title: 'Agent title' });
    expect(again).toMatchObject({ artifactId, version: 2, title: 'Pipeline (final)' });
  });

  it('get lists versions newest first; read defaults to current; reading a pruned version is not-found', async () => {
    const rig = await makeRig();
    const { artifactId } = await publish(rig, { sha256: SHA });
    await publish(rig, { sha256: SHA2 });

    const { artifact } = await get(rig, artifactId);
    expect(artifact.currentVersion).toBe(2);
    expect(artifact.versions.map((v) => v.version)).toEqual([2, 1]);
    expect(artifact.versions[0]).toMatchObject({ mediaType: 'application/pdf', sizeBytes: 5 });

    const current = await read(rig, artifactId);
    expect(current).toMatchObject({ version: 2, mediaType: 'application/pdf', preview: 'pdf', sizeBytes: 5 });
    expect(current.filename).toBe('Q3 pipeline report.pdf');
    expect(Array.from(current.bytes)).toEqual([4, 5, 6, 7, 8]);
    expect(Array.from((await read(rig, artifactId, 1)).bytes)).toEqual([1, 2, 3]);

    for (let i = 0; i < MAX_RETAINED_VERSIONS; i++) await publish(rig);
    await expect(read(rig, artifactId, 1)).rejects.toMatchObject({ code: 'not-found' });
    await expect(restore(rig, artifactId, 1)).rejects.toMatchObject({ code: 'not-found' });
    await expect(read(rig, artifactId, 0)).rejects.toMatchObject({ code: 'invalid-payload' });
  });

  it('restore moves the current version back; delete removes the artifact', async () => {
    const rig = await makeRig();
    const { artifactId } = await publish(rig, { sha256: SHA });
    await publish(rig, { sha256: SHA2 });
    const { artifact } = await restore(rig, artifactId, 1);
    expect(artifact).toMatchObject({ currentVersion: 1, sizeBytes: 3 });
    expect((await read(rig, artifactId)).version).toBe(1);

    await expect(del(rig, artifactId)).resolves.toEqual({ deleted: true });
    await expect(get(rig, artifactId)).rejects.toMatchObject({ code: 'not-found' });
    expect((await list(rig)).artifacts).toEqual([]);
  });

  it('rename refuses a title that does not normalize, and does not move the artifact up the list', async () => {
    const rig = await makeRig();
    const older = await publish(rig, { sourcePath: 'old.pdf', title: 'Older' });
    const newer = await publish(rig, { sourcePath: 'new.pdf', title: 'Newer' });
    await expect(rename(rig, older.artifactId, '\u0000\u200b')).rejects.toMatchObject({ code: 'invalid-payload' });

    const before = (await list(rig)).artifacts;
    const renamed = await rename(rig, older.artifactId, '  Older,\nrenamed ');
    expect(renamed.artifact.title).toBe('Older, renamed');
    expect(renamed.artifact.updatedAt).toBe(before.find((a) => a.artifactId === older.artifactId)!.updatedAt);
    expect((await list(rig)).artifacts.map((a) => a.artifactId)).toEqual([newer.artifactId, older.artifactId]);
  });

  it('no hook answer contains a share code or a source path', async () => {
    const rig = await makeRig();
    const { artifactId } = await publish(rig);
    const code = await rig.artifacts.setShareCode(artifactId, 'ensure', () => 'Z'.repeat(32));
    expect(code).toBe('Z'.repeat(32));

    const listed = await list(rig);
    const blob = JSON.stringify([listed, await get(rig, artifactId), await rename(rig, artifactId, 'Renamed')]);
    expect(blob).not.toMatch(/sourcePath|shareCode|reports\/q3/);
    expect(blob).not.toContain('Z'.repeat(32));
    expect(listed.artifacts[0]!.linkOn).toBe(true);
  });
});

describe('artifacts:read for a download (TASK-1287)', () => {
  // `purpose: 'download'` asks for what a person takes away as a file: for a web page its guard-page copy (the one `/d/`
  // sends: `downloadCopy`, on the plugin's page memory), for anything else the stored bytes. Without it, the stored
  // bytes, always: the text-preview routes read HTML that way and refuse it after, and must not pay for a copy.
  const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
  const PAGE_SHA = '1'.repeat(64);
  const PNG_SHA = '2'.repeat(64);
  const CSV_SHA = '3'.repeat(64);
  const BIG_SHA = '4'.repeat(64);
  const UNSAFE_SHA = '5'.repeat(64);
  const PAGE = '<!doctype html><title>Q3</title><p>EMEA 1&amp;2</p><script>document.title="x"</script>';
  BYTES[PAGE_SHA] = enc(PAGE);
  BYTES[PNG_SHA] = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1]);
  BYTES[CSV_SHA] = enc('region,pipeline\n"<b>EMEA</b>",1&2\n');
  // Over the transform's cap (4 MiB), and far under the 100 MiB an artifact may be.
  BYTES[BIG_SHA] = new Uint8Array(4 * 1024 * 1024 + 1).fill(0x61);
  BYTES[UNSAFE_SHA] = enc('<!doctype html><plaintext>x');

  function readWith(rig: Rig, input: Record<string, unknown>, userId = 'u-1') {
    return rig.bus.call<unknown, ArtifactsReadOutput>('artifacts:read', ctxFor(userId), input);
  }
  const same = (a: Uint8Array, b: Uint8Array): boolean => Buffer.from(a).equals(Buffer.from(b));

  it("a web page is its guard-page copy: the size is the copy's, and type, preview, filename and version are the page's", async () => {
    const rig = await makeRig();
    const { artifactId } = await publish(rig, { sha256: PAGE_SHA, sourcePath: 'site/q3.html' });
    const copy = await readWith(rig, { artifactId, purpose: 'download' });
    expect(same(copy.bytes, BYTES[PAGE_SHA]!)).toBe(false);
    expect(expectDownloadCopy(copy.bytes)).toContain('<p>EMEA 1&amp;2</p><script>document.title="x"</script>');
    expect(copy.sizeBytes).toBe(copy.bytes.byteLength);
    expect(copy).toMatchObject({ mediaType: 'text/html', preview: 'html', filename: 'Q3 pipeline report.html', version: 1 });
    // A retained version named by number is copied the same way, and says which version it is.
    await publish(rig, { sha256: PAGE_SHA, sourcePath: 'site/q3.html' });
    const older = await readWith(rig, { artifactId, version: 1, purpose: 'download' });
    expect(older.version).toBe(1);
    expect(same(older.bytes, copy.bytes)).toBe(true);
  });

  it('a PNG and a CSV are their stored bytes, byte for byte', async () => {
    const rig = await makeRig();
    for (const [sha256, sourcePath, preview] of [
      [PNG_SHA, 'img/chart.png', 'image'],
      [CSV_SHA, 'data/rows.csv', 'text'],
    ] as const) {
      const { artifactId } = await publish(rig, { sha256, sourcePath });
      const got = await readWith(rig, { artifactId, purpose: 'download' });
      expect(same(got.bytes, BYTES[sha256]!), sourcePath).toBe(true);
      expect(got.sizeBytes, sourcePath).toBe(BYTES[sha256]!.byteLength);
      expect(got.preview, sourcePath).toBe(preview);
    }
  });

  it('a page published as a type we do not know, titled like a web page, is named .bin, never .html', async () => {
    const rig = await makeRig();
    // application/octet-stream: no copy (not a web page to us), and no extension of ours, so the agent's title would
    // name the file alone.
    const { artifactId } = await publish(rig, { sha256: PAGE_SHA, sourcePath: 'out/report.bin', title: 'x.html' });
    const got = await readWith(rig, { artifactId, purpose: 'download' });
    expect(got).toMatchObject({ mediaType: 'application/octet-stream', preview: 'none', filename: 'x.html.bin' });
    expect(same(got.bytes, BYTES[PAGE_SHA]!)).toBe(true);
    expect((await readWith(rig, { artifactId })).filename).toBe('x.html.bin');
  });

  it('without a purpose a web page is its stored bytes, a page too large to copy included', async () => {
    const rig = await makeRig();
    const page = await publish(rig, { sha256: PAGE_SHA, sourcePath: 'site/q3.html' });
    const stored = await readWith(rig, { artifactId: page.artifactId });
    expect(same(stored.bytes, BYTES[PAGE_SHA]!)).toBe(true);
    expect(stored).toMatchObject({ preview: 'html', sizeBytes: BYTES[PAGE_SHA]!.byteLength });
    const big = await publish(rig, { sha256: BIG_SHA, sourcePath: 'site/big.html' });
    expect((await readWith(rig, { artifactId: big.artifactId })).sizeBytes).toBe(BYTES[BIG_SHA]!.byteLength);
  });

  it('a purpose that is not download is invalid-payload, before anything is looked up; so is any purpose on a share code', async () => {
    const rig = await makeRig();
    const { artifactId } = await publish(rig, { sha256: PAGE_SHA, sourcePath: 'site/q3.html' });
    for (const purpose of ['view', 'raw', 'DOWNLOAD', '', 1, null, true]) {
      expect(await refusal(readWith(rig, { artifactId, purpose })), JSON.stringify(purpose)).toMatchObject({ code: 'invalid-payload' });
      // The same for an artifact that does not exist: it says nothing about one.
      expect(await refusal(readWith(rig, { artifactId: 'f'.repeat(32), purpose })), JSON.stringify(purpose)).toMatchObject({
        code: 'invalid-payload',
      });
    }
    const code = await rig.artifacts.setShareCode(artifactId, 'ensure', () => 'Z'.repeat(32));
    expect(await refusal(readWith(rig, { shareCode: code, purpose: 'download' }, 'u-9'))).toMatchObject({ code: 'invalid-payload' });
    // The share-code form itself still reads the page as stored.
    expect(same((await readWith(rig, { shareCode: code }, 'u-9')).bytes, BYTES[PAGE_SHA]!)).toBe(true);
  });

  it('a web page that cannot be made into a copy is refused: one over the 4 MiB cap, and one the transform refuses', async () => {
    const rig = await makeRig();
    for (const [sha256, sourcePath] of [
      [BIG_SHA, 'site/big.html'],
      [UNSAFE_SHA, 'site/unsafe.html'],
    ] as const) {
      const { artifactId } = await publish(rig, { sha256, sourcePath });
      expect(await refusal(readWith(rig, { artifactId, purpose: 'download' })), sourcePath).toEqual({
        code: 'refused',
        message: 'this page cannot be handed out as a file',
      });
    }
  });

  // A refused download says nothing at click time, so the log is the only trace of one (TASK-1287 review): a warn with
  // codes only, the reason and whose it is. Never the id, the title or the path (the agent's or the person's words).
  it('a refused copy is a warn with codes only: the refusal and whose it is, no id, title, path or digest', async () => {
    const rig = await makeRig();
    const page = await publish(rig, { sha256: PAGE_SHA, sourcePath: 'site/q3.html' });
    const logged: Array<{ level: string; event: string; fields: unknown }> = [];
    const at = (level: string) => (event: string, fields?: unknown) => {
      logged.push({ level, event, fields });
    };
    const logger = {
      debug: at('debug'),
      info: at('info'),
      warn: at('warn'),
      error: at('error'),
      child: () => logger,
    } as unknown as Logger;
    const ctx = makeAgentContext({ sessionId: 's', agentId: 'host-route', userId: 'u-1', logger });
    const handlerAnswering = (answer: DownloadCopy) =>
      createArtifactsReadHandler({ artifacts: rig.artifacts, bus: rig.bus, downloadCopy: async () => answer });
    const forDownload = { artifactId: page.artifactId, purpose: 'download' as const };
    const warned = () => logged.filter((l) => l.level === 'warn' || l.level === 'error');

    await refusal(handlerAnswering({ ok: false, refusal: 'plaintext', kind: 'page' })(ctx, forDownload));
    await refusal(handlerAnswering({ ok: false, refusal: 'busy', kind: 'moment' })(ctx, forDownload));
    expect(warned()).toEqual([
      { level: 'warn', event: 'artifacts_read_download_refused', fields: { code: 'plaintext', kind: 'page' } },
      { level: 'warn', event: 'artifacts_read_download_refused', fields: { code: 'busy', kind: 'moment' } },
    ]);
    const text = JSON.stringify(logged);
    for (const secret of [page.artifactId, 'Q3 pipeline report', 'q3.html', PAGE_SHA]) expect(text, secret).not.toContain(secret);

    // A copy that is made is no warn.
    logged.length = 0;
    await handlerAnswering({ ok: true, bytes: Buffer.from('<!doctype html><p>copy</p>') })(ctx, forDownload);
    expect(warned()).toEqual([]);
  });

  it('createArtifactsReadHandler asks for the copy with the version\'s content key and the filename, and answers a refusal by whose it is', async () => {
    const rig = await makeRig();
    const page = await publish(rig, { sha256: PAGE_SHA, sourcePath: 'site/q3.html' });
    const png = await publish(rig, { sha256: PNG_SHA, sourcePath: 'img/chart.png' });
    const asked: Array<{ bytes: Uint8Array; contentKey: string; filename: string }> = [];
    const handlerAnswering = (answer: DownloadCopy) =>
      createArtifactsReadHandler({
        artifacts: rig.artifacts,
        bus: rig.bus,
        downloadCopy: async (p) => {
          asked.push(p);
          return answer;
        },
      });
    const forDownload = { artifactId: page.artifactId, purpose: 'download' as const };

    // The page's own refusal (remembered for good: asking again gets the same) is `refused`...
    expect(
      await refusal(handlerAnswering({ ok: false, refusal: 'plaintext', kind: 'page' })(ctxFor('u-1'), forDownload)),
    ).toEqual({ code: 'refused', message: 'this page cannot be handed out as a file' });
    // ...and one that only met a bad moment (the host busy, a worker that can't start) is `unavailable`: try again.
    expect(
      await refusal(handlerAnswering({ ok: false, refusal: 'busy', kind: 'moment' })(ctxFor('u-1'), forDownload)),
    ).toEqual({ code: 'unavailable', message: 'try again in a moment' });
    expect(asked).toHaveLength(2);
    expect(asked[0]).toMatchObject({ contentKey: PAGE_SHA, filename: 'Q3 pipeline report.html' });
    expect(same(asked[0]!.bytes, BYTES[PAGE_SHA]!)).toBe(true);

    // A copy that is made is the answer's bytes, and its size.
    const made = Buffer.from('<!doctype html><title>the copy</title>');
    const answer = await handlerAnswering({ ok: true, bytes: made })(ctxFor('u-1'), forDownload);
    expect(same(answer.bytes, made)).toBe(true);
    expect(answer.sizeBytes).toBe(made.byteLength);

    // Never asked without the purpose, for anything but a web page, or for a caller who may not read the artifact.
    asked.length = 0;
    const answering = handlerAnswering({ ok: true, bytes: made });
    expect(same((await answering(ctxFor('u-1'), { artifactId: page.artifactId })).bytes, BYTES[PAGE_SHA]!)).toBe(true);
    expect(same((await answering(ctxFor('u-1'), { artifactId: png.artifactId, purpose: 'download' })).bytes, BYTES[PNG_SHA]!)).toBe(true);
    expect(await refusal(answering(ctxFor('u-2'), forDownload))).toMatchObject({ code: 'not-found' });
    expect(asked).toHaveLength(0);
  });
});
