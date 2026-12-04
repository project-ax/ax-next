import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import type { HtmlPreparer } from '@ax/frame-guard';
import { sql, type Kysely } from 'kysely';
import {
  createTestHarness,
  type TestHarness,
  stopPostgresContainer,
  startTestContainer,
} from '@ax/test-harness';
import { createDatabasePostgresPlugin } from '@ax/database-postgres';
import { createAttachmentsPlugin, type AttachmentsPlugin } from '../plugin.js';
import type { ArtifactsReadOutput } from '../artifacts/types.js';
import { expectDownloadCopy } from './download-copy-reader.js';

// Every HTML preparer the plugin's code makes is watched (TASK-1287): how many there are (the plugin's page memory
// makes one, and a content origin given that memory makes none of its own), and whether each was closed. Each is the
// real worker-process preparer, with a minute's deadline instead of six seconds: a worker starting up on a CI runner
// busy with other packages' tests must not turn a one-line page into a refusal. A test can spy on `prepare` too, to
// count the pages that reached the worker.
const made = vi.hoisted(() => ({ preparers: [] as HtmlPreparer[] }));
vi.mock('@ax/frame-guard', async (importOriginal) => {
  const real = await importOriginal<typeof import('@ax/frame-guard')>();
  return {
    ...real,
    createHtmlPreparer: vi.fn((options?: Parameters<typeof real.createHtmlPreparer>[0]) => {
      const preparer = real.createHtmlPreparer({ deadlineMs: 60_000, ...options });
      const close = preparer.close.bind(preparer);
      preparer.close = vi.fn(close);
      made.preparers.push(preparer);
      return preparer;
    }),
  };
});

let container: StartedPostgreSqlContainer;
let connectionString: string;
const harnesses: TestHarness[] = [];

/** The blob store the harness stands in for: what blob:stat sizes and blob:get hands back, by sha256. */
const BLOBS: Record<string, Uint8Array> = { ['a'.repeat(64)]: new Uint8Array([0]) };
const blobOf = (input: unknown): Uint8Array | undefined => BLOBS[(input as { sha256: string }).sha256];

async function makeHarness(
  config: Parameters<typeof createAttachmentsPlugin>[0] = {},
  plugin: AttachmentsPlugin = createAttachmentsPlugin(config),
): Promise<TestHarness> {
  const h = await createTestHarness({
    // Mock the hooks this plugin `calls` but doesn't register itself.
    // bootstrap's verifyCalls() rejects on any missing call producer; these
    // mocks satisfy the contract without booting unrelated plugins. TASK-68:
    // the git path (workspace:apply/read) is replaced by the blob:* store.
    services: {
      'blob:put': async () => ({ sha256: 'a'.repeat(64), size: 0 }),
      'blob:get': async (_ctx: unknown, input: unknown) => {
        const bytes = blobOf(input);
        return bytes === undefined ? ({ found: false } as const) : { bytes };
      },
      // D10: artifacts:publish stats the sha before it writes a row.
      'blob:stat': async (_ctx: unknown, input: unknown) => {
        const bytes = blobOf(input);
        return bytes === undefined ? ({ found: false } as const) : { size: bytes.byteLength };
      },
      'conversations:get': async () => ({
        conversation: {
          conversationId: 'mock-conv',
          userId: 'test-user',
          agentId: 'test-agent',
        },
        turns: [],
      }),
      // A published version is charged to the agent's owner (C4).
      'agents:resolve': async () => ({ agent: { ownerType: 'user', ownerId: 'test-user' } }),
    },
    plugins: [
      createDatabasePostgresPlugin({ connectionString }),
      plugin,
    ],
  });
  harnesses.push(h);
  return h;
}

beforeAll(async () => {
  container = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine'));
  connectionString = container.getConnectionUri();
}, 120_000);

afterEach(async () => {
  while (harnesses.length > 0) {
    const h = harnesses.pop()!;
    await h.close({ onError: () => {} });
  }
  const cleanup = new (await import('pg')).default.Client({ connectionString });
  await cleanup.connect();
  try {
    await cleanup.query('DROP TABLE IF EXISTS attachments_v1_temps');
    await cleanup.query('DROP TABLE IF EXISTS attachments_v1_files');
    await cleanup.query('DROP TABLE IF EXISTS attachments_v1_artifact_versions');
    await cleanup.query('DROP TABLE IF EXISTS attachments_v1_artifacts');
  } finally {
    await cleanup.end().catch(() => {});
  }
  made.preparers.length = 0;
});

afterAll(async () => {
  if (container) await stopPostgresContainer(container);
});

describe('@ax/attachments plugin manifest', () => {
  it('declares the service hooks + expected calls (TASK-68: blob:* not git)', () => {
    const plugin = createAttachmentsPlugin();
    expect(plugin.manifest.name).toBe('@ax/attachments');
    expect(plugin.manifest.version).toBe('0.0.0');
    expect(plugin.manifest.registers).toEqual([
      'attachments:store-temp',
      'attachments:commit',
      'attachments:download',
      'attachments:list-for-conversation',
      // TASK-1300: a web page's guard-page copy, for bytes the caller already holds.
      'attachments:download-copy',
      'artifacts:publish',
      'artifacts:list',
      'artifacts:get',
      'artifacts:read',
      'artifacts:rename',
      'artifacts:restore',
      'artifacts:delete',
      'artifacts:set-link',
      'artifacts:resolve-share-code',
      'system-prompt:augment:optional:artifacts',
      'artifacts:mint-view-token',
    ]);
    expect(plugin.manifest.calls).toContain('database:get-instance');
    expect(plugin.manifest.calls).toContain('blob:put');
    expect(plugin.manifest.calls).toContain('blob:get');
    // TASK-776 (D10): artifacts:publish refuses a sha the store lacks.
    expect(plugin.manifest.calls).toContain('blob:stat');
    expect(plugin.manifest.calls).toContain('conversations:get');
    expect(plugin.manifest.calls).toContain('agents:resolve');
    // Only needed to map legacy artifacts to their agent at init.
    expect(plugin.manifest.optionalCalls).toEqual([
      {
        hook: 'conversations:agent-ids',
        degradation: 'legacy artifacts cannot be mapped; init refuses to start while any are pending',
      },
      // The agent's name on the share page.
      { hook: 'agents:get-display-name', degradation: "the share page says 'an agent'" },
    ]);
    // The git path is removed (acceptance criterion).
    expect(plugin.manifest.calls).not.toContain('workspace:apply');
    expect(plugin.manifest.calls).not.toContain('workspace:read');
    // TASK-718: drop a purged conversation's metadata rows. TASK-776: answer
    // blob:collect-refs (it stores shas in its own rows, so it is a holder).
    // agents:deleted: deleting the agent deletes its artifacts (D12).
    expect(plugin.manifest.subscribes).toEqual(['conversations:purged', 'blob:collect-refs', 'agents:deleted']);
  });
});

describe('@ax/attachments plugin init / shutdown', () => {
  it('registers all service hooks on init', async () => {
    const harness = await makeHarness();
    expect(harness.bus.hasService('attachments:store-temp')).toBe(true);
    expect(harness.bus.hasService('attachments:commit')).toBe(true);
    expect(harness.bus.hasService('attachments:download')).toBe(true);
    expect(harness.bus.hasService('attachments:list-for-conversation')).toBe(true);
    expect(harness.bus.hasService('artifacts:publish')).toBe(true);
    expect(harness.bus.hasService('artifacts:publish-blob')).toBe(false);
    for (const hook of createAttachmentsPlugin().manifest.registers) {
      expect(harness.bus.hasService(hook)).toBe(true);
    }
  });

  it('runs the attachments_v1_temps migration on init', async () => {
    const harness = await makeHarness();
    const ctx = harness.ctx();
    const { db } = await harness.bus.call<unknown, { db: Kysely<unknown> }>(
      'database:get-instance',
      ctx,
      {},
    );
    const result = await sql<{ table_name: string }>`
      SELECT table_name FROM information_schema.tables
      WHERE table_name = 'attachments_v1_temps'
    `.execute(db);
    expect(result.rows.length).toBe(1);
  });

  it('starts the janitor and stops it on shutdown', async () => {
    // Use a 1-second interval; janitor should purge an already-expired row
    // within ~1.5 seconds.
    const harness = await makeHarness({
      janitorIntervalSeconds: 1,
      tempTtlSeconds: 600,
    });
    const ctx = harness.ctx();
    const { db } = await harness.bus.call<unknown, { db: Kysely<unknown> }>(
      'database:get-instance',
      ctx,
      {},
    );

    // Insert an already-expired row directly so the janitor has something
    // to find on its next sweep.
    await sql`
      INSERT INTO attachments_v1_temps
        (attachment_id, user_id, bytes, display_name, media_type, size_bytes, expires_at)
      VALUES (
        'a-expired-janitor',
        'u-jan',
        '\\x00',
        'x',
        'text/plain',
        1,
        NOW() - INTERVAL '1 minute'
      )
    `.execute(db);

    // Wait long enough for at least one janitor sweep after the initial one.
    await new Promise((r) => setTimeout(r, 1500));

    const after = await sql<{ attachment_id: string }>`
      SELECT attachment_id FROM attachments_v1_temps
      WHERE attachment_id = 'a-expired-janitor'
    `.execute(db);
    expect(after.rows.length).toBe(0);

    // Close — janitor must stop within the close timeout (default 10s).
    await harness.close();
  });
});

describe('@ax/attachments artifacts:publish wiring (D10)', () => {
  const publish = (sha256: string) => ({
    conversationId: 'c-1',
    sha256,
    sourcePath: 'reports/report.pdf',
    title: 'Report',
  });

  it('publishes a sha the blob store holds', async () => {
    const harness = await makeHarness();
    const out = await harness.bus.call<unknown, { artifactId: string }>(
      'artifacts:publish',
      harness.ctx(),
      publish('a'.repeat(64)),
    );
    expect(out.artifactId).toMatch(/^[a-f0-9]{32}$/);
  });

  it('refuses a sha the blob store does not hold, and leaves no row behind', async () => {
    const harness = await makeHarness();
    await expect(
      harness.bus.call('artifacts:publish', harness.ctx(), publish('b'.repeat(64))),
    ).rejects.toMatchObject({ code: 'not-found', plugin: '@ax/attachments' });
    const { db } = await harness.bus.call<unknown, { db: Kysely<unknown> }>(
      'database:get-instance',
      harness.ctx(),
      {},
    );
    const rows = await sql<{ n: string }>`
      SELECT count(*)::text AS n FROM attachments_v1_artifact_versions
    `.execute(db);
    expect(rows.rows[0]!.n).toBe('0');
  });

  it('starts the content origin in init when configured, and closes it on shutdown', async () => {
    const plugin = createAttachmentsPlugin({
      contentOrigin: { host: '127.0.0.1', port: 0, frameAncestors: ['http://localhost:9090'] },
    });
    expect(plugin.contentOriginUrl()).toBeUndefined();
    const harness = await makeHarness({}, plugin);
    const url = plugin.contentOriginUrl();
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const r = await fetch(`${url}/`);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('ok');

    // Access runs first: a missing artifact is the one not-found, not a URL.
    await expect(
      harness.bus.call('artifacts:mint-view-token', harness.ctx({ userId: 'test-user' }), {
        artifactId: 'nope',
        version: 1,
        purpose: 'view',
      }),
    ).rejects.toMatchObject({ code: 'not-found' });

    await harness.close();
    expect(plugin.contentOriginUrl()).toBeUndefined();
    await expect(fetch(`${url}/`)).rejects.toThrow();
    // The page memory is the plugin's (TASK-1287): the origin made no preparer of its own, and shutdown closed the one.
    expect(made.preparers).toHaveLength(1);
    expect(made.preparers[0]!.close).toHaveBeenCalledTimes(1);
  });

  it('with no content origin configured, no listener starts and minting is unavailable', async () => {
    const plugin = createAttachmentsPlugin();
    const harness = await makeHarness({}, plugin);
    expect(plugin.contentOriginUrl()).toBeUndefined();
    await expect(
      harness.bus.call('artifacts:mint-view-token', harness.ctx({ userId: 'test-user' }), {
        artifactId: 'nope',
        version: 1,
        purpose: 'view',
      }),
    ).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('a content origin that cannot bind fails init and leaves nothing running', async () => {
    const blocker = createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', () => r()));
    const port = (blocker.address() as { port: number }).port;
    try {
      const plugin = createAttachmentsPlugin({
        janitorIntervalSeconds: 1,
        contentOrigin: { host: '127.0.0.1', port, frameAncestors: ['http://localhost:9090'] },
      });
      await expect(makeHarness({}, plugin)).rejects.toThrow();
      expect(plugin.contentOriginUrl()).toBeUndefined();
      // ...the page memory included (TASK-1287): it was made before the origin, and the failed init closed it.
      expect(made.preparers).toHaveLength(1);
      expect(made.preparers[0]!.close).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise<void>((r) => blocker.close(() => r()));
    }
  });
});

describe('@ax/attachments download copies on the plugin\'s page memory (TASK-1287)', () => {
  // artifacts:read with `purpose: 'download'` answers a web page with its guard-page copy, made on the plugin's own
  // page memory: the one the content origin is given for /v/ and /d/ when there is one, and there all the same when
  // there is not (`ax serve` without a content origin, where Download all is the only way to take artifacts away).
  const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
  const PAGE_SHA = 'c'.repeat(64);
  const PNG_SHA = 'd'.repeat(64);
  const CSV_SHA = 'e'.repeat(64);
  BLOBS[PAGE_SHA] = enc('<!doctype html><title>Q3</title><p>EMEA 1&amp;2</p>');
  BLOBS[PNG_SHA] = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1]);
  BLOBS[CSV_SHA] = enc('region,pipeline\n"<b>EMEA</b>",1&2\n');
  const same = (a: Uint8Array, b: Uint8Array): boolean => Buffer.from(a).equals(Buffer.from(b));

  async function publishFrom(harness: TestHarness, sha256: string, sourcePath: string): Promise<string> {
    const out = await harness.bus.call<unknown, { artifactId: string }>('artifacts:publish', harness.ctx(), {
      conversationId: 'c-1',
      sha256,
      sourcePath,
      title: 'Q3 report',
    });
    return out.artifactId;
  }
  const read = (harness: TestHarness, input: Record<string, unknown>) =>
    harness.bus.call<unknown, ArtifactsReadOutput>('artifacts:read', harness.ctx(), input);

  it('with no content origin, a web page is still its copy on purpose download; other files and a plain read are the stored bytes; shutdown closes the memory', async () => {
    const plugin = createAttachmentsPlugin();
    const harness = await makeHarness({}, plugin);
    expect(plugin.contentOriginUrl()).toBeUndefined();

    const page = await publishFrom(harness, PAGE_SHA, 'site/q3.html');
    const copy = await read(harness, { artifactId: page, purpose: 'download' });
    expect(expectDownloadCopy(copy.bytes)).toContain('<p>EMEA 1&amp;2</p>');
    expect(copy).toMatchObject({ mediaType: 'text/html', preview: 'html', filename: 'Q3 report.html', version: 1 });
    expect(copy.sizeBytes).toBe(copy.bytes.byteLength);
    expect(same((await read(harness, { artifactId: page })).bytes, BLOBS[PAGE_SHA]!)).toBe(true);
    for (const [sha256, sourcePath] of [
      [PNG_SHA, 'img/chart.png'],
      [CSV_SHA, 'data/rows.csv'],
    ] as const) {
      const id = await publishFrom(harness, sha256, sourcePath);
      expect(same((await read(harness, { artifactId: id, purpose: 'download' })).bytes, BLOBS[sha256]!), sourcePath).toBe(true);
    }

    // One page memory, and one preparer in it; the plugin's shutdown closes it.
    expect(made.preparers).toHaveLength(1);
    await harness.close();
    expect(made.preparers[0]!.close).toHaveBeenCalledTimes(1);
  });

  it('with a content origin, /d/ and artifacts:read hand out the same copy from the one memory, which the origin did not make and does not close', async () => {
    const plugin = createAttachmentsPlugin({
      contentOrigin: { host: '127.0.0.1', port: 0, frameAncestors: ['http://localhost:9090'] },
    });
    const harness = await makeHarness({}, plugin);
    const page = await publishFrom(harness, PAGE_SHA, 'site/q3.html');
    const copy = await read(harness, { artifactId: page, purpose: 'download' });

    const { url } = await harness.bus.call<unknown, { url: string }>('artifacts:mint-view-token', harness.ctx(), {
      artifactId: page,
      version: 1,
      purpose: 'download',
    });
    const r = await fetch(url);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-disposition')).toBe('attachment; filename="Q3 report.html"');
    expect(same(new Uint8Array(await r.arrayBuffer()), copy.bytes)).toBe(true);

    // The origin prepares on the plugin's memory: no preparer of its own.
    expect(made.preparers).toHaveLength(1);
    const origin = plugin.contentOriginUrl();
    await harness.close();
    await expect(fetch(`${origin}/`)).rejects.toThrow();
    expect(made.preparers[0]!.close).toHaveBeenCalledTimes(1);
  });

  // TASK-1300: attachments:download-copy makes its copies on the same memory, for a page whose bytes the caller already
  // holds. This page is stored under its real sha256, as the blob store keys bytes, so an artifact read and the same
  // bytes through the hook can be one cache entry (the 'c'.repeat(64) keys above never could).
  const SHARED_PAGE = enc('<!doctype html><title>Q3</title><p>shared by both doors</p>');
  const SHARED_SHA = createHash('sha256').update(SHARED_PAGE).digest('hex');
  BLOBS[SHARED_SHA] = SHARED_PAGE;
  const copyThroughHook = (harness: TestHarness, input: unknown) =>
    harness.bus.call<unknown, { bytes: Uint8Array }>('attachments:download-copy', harness.ctx(), input);

  it('attachments:download-copy hands out the same copy as artifacts:read for the same page and name, prepared once on the one memory', async () => {
    const harness = await makeHarness();
    expect(made.preparers).toHaveLength(1);
    const prepare = vi.spyOn(made.preparers[0]!, 'prepare');

    const artifactId = await publishFrom(harness, SHARED_SHA, 'site/q3.html');
    const viaRead = await read(harness, { artifactId, purpose: 'download' });
    const viaHook = await copyThroughHook(harness, { bytes: SHARED_PAGE, filename: 'Q3 report.html' });
    expect(expectDownloadCopy(viaHook.bytes)).toContain('<p>shared by both doors</p>');
    expect(same(viaHook.bytes, viaRead.bytes)).toBe(true);
    // One memory, one preparer, and the page reached it once: the hook's copy came from what artifacts:read prepared.
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(made.preparers).toHaveLength(1);
  });

  it('after shutdown, attachments:download-copy answers unavailable, never the bytes', async () => {
    const plugin = createAttachmentsPlugin();
    const harness = await makeHarness({}, plugin);
    // Shutdown is idempotent, so the harness's own close afterwards is safe.
    await plugin.shutdown!();
    expect(made.preparers[0]!.close).toHaveBeenCalledTimes(1);
    await expect(copyThroughHook(harness, { bytes: SHARED_PAGE, filename: 'Q3 report.html' })).rejects.toMatchObject({
      code: 'unavailable',
      plugin: '@ax/attachments',
      hookName: 'attachments:download-copy',
    });
  });
});
