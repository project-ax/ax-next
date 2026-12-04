// @vitest-environment node
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { HookBus, makeAgentContext, PluginError, type Plugin } from '@ax/core';
import { createHttpServerPlugin } from '@ax/http-server';
import { createTestHarness, type TestHarness } from '@ax/test-harness';
import { HTML_COPY_MAX_PAGE_BYTES } from '../../server/page-download-copy.js';
import {
  createAttachmentsRouteHandlers,
  downloadContentType,
  registerAttachmentsRoutes,
  type RouteRequest,
  type RouteResponse,
} from '../../server/routes-attachments.js';

// ---------------------------------------------------------------------------
// GET /api/files serves agent-authored bytes on the app origin. Anything a
// browser would run as a document (html, xhtml, svg, xml) must come back as
// an opaque octet-stream download, never as itself.
//
// And a file SAVED under a web-page name is not the stored page at all but its
// guard-page copy, from attachments:download-copy (TASK-1300): a file on disk
// opens by its name, and the stored page would run there with nothing between
// it and the network. `?as=source` is the one way to a page's stored bytes
// (the chat's visual renderer reads it), and it saves as an inert `.txt`.
//
// No Postgres here: attachments:download and attachments:download-copy are
// stubs, so this file runs without Docker (routes-attachments.test.ts boots a
// container in beforeAll and runs the real @ax/attachments).
// ---------------------------------------------------------------------------

const COOKIE_KEY = randomBytes(32);
const ALLOWED_ORIGIN = 'https://app.example.com';
const PLUGIN_NAME = '@ax/channel-web-tests';
const COPY_HOOK = 'attachments:download-copy';

const harnesses: TestHarness[] = [];

afterEach(async () => {
  while (harnesses.length > 0) {
    const h = harnesses.pop()!;
    await h.close({ onError: () => {} });
  }
});

function authMockPlugin(user: { id: string; isAdmin: boolean }): Plugin {
  return {
    manifest: {
      name: 'mock-auth',
      version: '0.0.0',
      registers: ['auth:require-user'],
      calls: [],
      subscribes: [],
    },
    init({ bus }) {
      bus.registerService('auth:require-user', 'mock-auth', async () => ({ user }));
    },
  };
}

interface StoredFile {
  bytes: Buffer;
  mediaType: string;
  sizeBytes: number;
  displayName: string;
}

function stored(displayName: string, mediaType: string, body: string | Buffer): StoredFile {
  const bytes = typeof body === 'string' ? Buffer.from(body) : body;
  return { bytes, mediaType, sizeBytes: bytes.byteLength, displayName };
}

function downloadStubPlugin(file: StoredFile, seen: unknown[]): Plugin {
  return {
    manifest: {
      name: 'test-download-stub',
      version: '0.0.0',
      registers: ['attachments:download'],
      calls: [],
      subscribes: [],
    },
    init({ bus }) {
      bus.registerService('attachments:download', 'test-download-stub', async (_ctx, input) => {
        seen.push(input);
        return file;
      });
    },
  };
}

/** How the attachments:download-copy stub answers: with a copy, or one of the ways it can fail. */
type CopyAnswer = 'copy' | 'refused' | 'unavailable' | 'timeout';

/** What the copy stub was asked, the bytes as text. */
interface CopySeen {
  bytes: string;
  filename: string;
  userId: string;
  conversationId: string | undefined;
}

/** The stub's copy: not the page, and visibly made from it. */
function stubCopyOf(bytes: Uint8Array): Buffer {
  return Buffer.concat([Buffer.from('copy:'), bytes]);
}

/** attachments:download-copy as a recording stub. @ax/attachments tests the real hook. */
function downloadCopyStubPlugin(answer: CopyAnswer, seen: CopySeen[]): Plugin {
  return {
    manifest: {
      name: 'test-download-copy-stub',
      version: '0.0.0',
      registers: [COPY_HOOK],
      calls: [],
      subscribes: [],
    },
    init({ bus }) {
      bus.registerService<{ bytes: Uint8Array; filename: string }, { bytes: Uint8Array }>(
        COPY_HOOK,
        'test-download-copy-stub',
        async (ctx, input) => {
          seen.push({
            bytes: Buffer.from(input.bytes).toString(),
            filename: input.filename,
            userId: ctx.userId,
            conversationId: ctx.conversationId,
          });
          if (answer === 'refused' || answer === 'unavailable') {
            throw new PluginError({
              code: answer,
              plugin: 'test-download-copy-stub',
              hookName: COPY_HOOK,
              message: answer,
            });
          }
          if (answer === 'timeout') {
            // Too late, and with the page itself: neither may reach the response.
            return new Promise((resolve) => setTimeout(() => resolve({ bytes: input.bytes }), 100));
          }
          return { bytes: stubCopyOf(input.bytes) };
        },
        answer === 'timeout' ? { timeoutMs: 5 } : undefined,
      );
    },
  };
}

interface Booted {
  port: number;
  /** Every attachments:download input. */
  downloads: unknown[];
  /** Every attachments:download-copy input. */
  copies: CopySeen[];
}

async function boot(file: StoredFile, copyAnswer: CopyAnswer = 'copy'): Promise<Booted> {
  const http = createHttpServerPlugin({
    host: '127.0.0.1',
    port: 0,
    cookieKey: COOKIE_KEY,
    allowedOrigins: [ALLOWED_ORIGIN],
  });
  const downloads: unknown[] = [];
  const copies: CopySeen[] = [];
  const harness = await createTestHarness({
    plugins: [
      http,
      authMockPlugin({ id: 'u1', isAdmin: false }),
      downloadStubPlugin(file, downloads),
      downloadCopyStubPlugin(copyAnswer, copies),
    ],
  });
  harnesses.push(harness);
  await registerAttachmentsRoutes(
    harness.bus,
    makeAgentContext({ sessionId: 'test-init', agentId: PLUGIN_NAME, userId: 'system' }),
  );
  return { port: http.boundPort(), downloads, copies };
}

function getFile(port: number, query = 'conversationId=c1&id=att-1'): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/api/files?${query}`);
}

describe('downloadContentType', () => {
  it.each([
    ['text/html', 'application/octet-stream'],
    ['TEXT/HTML; charset=utf-8', 'application/octet-stream'],
    ['application/xhtml+xml', 'application/octet-stream'],
    ['image/svg+xml', 'application/octet-stream'],
    ['text/xml', 'application/octet-stream'],
    ['application/xml', 'application/octet-stream'],
    ['text/plain', 'text/plain'],
    ['application/pdf', 'application/pdf'],
    ['image/png', 'image/png'],
  ])('%s → %s', (input, expected) => expect(downloadContentType(input)).toBe(expected));
});

describe('@ax/channel-web GET /api/files — active content', () => {
  it('(VISUALS-1) a text/html row named visual.html is its guard-page copy: octet-stream, attachment, nosniff, no-store, Content-Length of the copy', async () => {
    const b = await boot(stored('visual.html', 'text/html', '<p>x</p>'));
    const r = await getFile(b.port);
    expect(r.status).toBe(200);
    const body = Buffer.from(await r.arrayBuffer());
    expect(body.toString()).toBe('copy:<p>x</p>');
    expect(r.headers.get('content-type')).toBe('application/octet-stream');
    expect(r.headers.get('content-length')).toBe(String(body.byteLength));
    expect(r.headers.get('content-disposition')).toBe('attachment; filename="visual.html"');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    // Asked once, on the signed-in person's request, with the stored bytes and the name the file is saved under.
    expect(b.copies).toStrictEqual([
      { bytes: '<p>x</p>', filename: 'visual.html', userId: 'u1', conversationId: 'c1' },
    ]);
  });

  it('keeps a passive media type as itself', async () => {
    const b = await boot(stored('hi.txt', 'text/plain', 'hello'));
    const r = await getFile(b.port);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/^text\/plain(;|$)/);
    expect(await r.text()).toBe('hello');
    expect(b.copies).toEqual([]);
  });

  it('as=source gives the stored bytes as text, saved as .txt', async () => {
    const b = await boot(stored('visual.html', 'text/html', '<p>x</p>'));
    const r = await getFile(b.port, 'conversationId=c1&id=att-1&as=source');
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('<p>x</p>');
    expect(r.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(r.headers.get('content-length')).toBe('8');
    expect(r.headers.get('content-disposition')).toBe('attachment; filename="visual.html.txt"');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    expect(b.copies).toEqual([]);
    // The same door as the download: attachments:download decides, asked exactly as without `as`.
    expect(b.downloads).toStrictEqual([{ attachmentId: 'att-1', conversationId: 'c1', userId: 'u1' }]);
  });

  it('as=source keeps its .txt on a name the header would cut', async () => {
    const b = await boot(stored(`${'a'.repeat(300)}.html`, 'text/html', '<p>x</p>'));
    const r = await getFile(b.port, 'conversationId=c1&id=att-1&as=source');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-disposition')).toBe(`attachment; filename="${'a'.repeat(251)}.txt"`);
  });

  it.each(['raw', '', 'SOURCE', 'source '])('as=%j is a 400 before attachments:download runs', async (as) => {
    const b = await boot(stored('visual.html', 'text/html', '<p>x</p>'));
    const r = await getFile(b.port, `conversationId=c1&id=att-1&as=${encodeURIComponent(as)}`);
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: 'invalid-payload' });
    expect(r.headers.get('content-disposition')).toBeNull();
    expect(b.downloads).toEqual([]);
    expect(b.copies).toEqual([]);
  });

  it('decides by the saved name: a text/plain row named notes.html is copied; a text/html row named notes.txt is not (octet-stream, as stored)', async () => {
    const page = await boot(stored('notes.html', 'text/plain', 'hello'));
    const copied = await getFile(page.port);
    expect(copied.status).toBe(200);
    expect(await copied.text()).toBe('copy:hello');
    expect(copied.headers.get('content-type')).toBe('application/octet-stream');
    expect(copied.headers.get('content-disposition')).toBe('attachment; filename="notes.html"');
    expect(page.copies.map((c) => c.filename)).toEqual(['notes.html']);

    const notAPage = await boot(stored('notes.txt', 'text/html', '<p>x</p>'));
    const asStored = await getFile(notAPage.port);
    expect(asStored.status).toBe(200);
    expect(await asStored.text()).toBe('<p>x</p>');
    expect(asStored.headers.get('content-type')).toBe('application/octet-stream');
    expect(asStored.headers.get('content-disposition')).toBe('attachment; filename="notes.txt"');
    expect(asStored.headers.get('x-content-type-options')).toBe('nosniff');
    expect(notAPage.copies).toEqual([]);
  });

  const STORED_MARK = '<p>STORED-PAGE-BYTES</p>';
  it.each([
    ['over 4 MiB', 413, 'file-too-large', 'copy', HTML_COPY_MAX_PAGE_BYTES + 1],
    ['refused', 422, 'page-refused', 'refused', 64],
    ['unavailable', 503, 'page-copy-unavailable', 'unavailable', 64],
    ['timeout', 503, 'page-copy-unavailable', 'timeout', 64],
  ] as const)(
    'a page %s is %i %s: JSON, no-store, no content-disposition, never the stored bytes',
    async (_label, status, error, answer, size) => {
      const page = Buffer.alloc(size, 0x20);
      page.write(STORED_MARK, 0);
      const b = await boot(stored('report.html', 'text/html', page), answer);
      const r = await getFile(b.port);
      expect(r.status).toBe(status);
      const text = await r.text();
      expect(JSON.parse(text)).toEqual({ error });
      expect(text).not.toContain('STORED-PAGE-BYTES');
      expect(r.headers.get('content-type')).toMatch(/^application\/json(;|$)/);
      expect(r.headers.get('cache-control')).toBe('private, no-store');
      expect(r.headers.get('content-disposition')).toBeNull();
      // A page over the cap is refused on its size alone: it never goes to the hook.
      expect(b.copies).toHaveLength(status === 413 ? 0 : 1);
    },
  );
});

// ---------------------------------------------------------------------------
// The headers the route itself states. @ax/http-server's body() pins
// Content-Length to the buffer it sends, whatever the route said, so a wrong
// length could never be seen through a real server above. Here a recording
// response stands in for it.
// ---------------------------------------------------------------------------

interface Recorded {
  status: number | undefined;
  headers: Record<string, string>;
  sent: Buffer | undefined;
}

function recordingResponse(): { res: RouteResponse; rec: Recorded } {
  const rec: Recorded = { status: undefined, headers: {}, sent: undefined };
  const res: RouteResponse = {
    status(n) {
      rec.status = n;
      return res;
    },
    header(name, value) {
      rec.headers[name.toLowerCase()] = value;
      return res;
    },
    json() {
      throw new Error('a JSON answer was not expected');
    },
    text() {
      throw new Error('a text answer was not expected');
    },
    body(buf) {
      rec.sent = buf;
    },
    end() {
      throw new Error('an empty answer was not expected');
    },
  };
  return { res, rec };
}

function fileRequest(query: Record<string, string>): RouteRequest {
  return {
    headers: {},
    body: Buffer.alloc(0),
    cookies: {},
    query,
    params: {},
    signedCookie: () => null,
  };
}

describe('GET /api/files — the headers the route states', () => {
  it.each([
    ['a page states its copy’s length, not the stored size', {}, 'copy:<p>x</p>'],
    ['as=source states the stored length', { as: 'source' }, '<p>x</p>'],
  ])('%s', async (_label, extra, expected) => {
    const bus = new HookBus();
    bus.registerService('auth:require-user', 'mock-auth', async () => ({ user: { id: 'u1', isAdmin: false } }));
    bus.registerService('attachments:download', 'test-download-stub', async () =>
      stored('visual.html', 'text/html', '<p>x</p>'),
    );
    bus.registerService<{ bytes: Uint8Array }, { bytes: Uint8Array }>(
      COPY_HOOK,
      'test-download-copy-stub',
      async (_ctx, input) => ({ bytes: stubCopyOf(input.bytes) }),
    );
    const { getFile: handle } = createAttachmentsRouteHandlers({
      bus,
      initCtx: makeAgentContext({ sessionId: 'test-init', agentId: PLUGIN_NAME, userId: 'system' }),
    });
    const { res, rec } = recordingResponse();
    await handle(fileRequest({ id: 'att-1', conversationid: 'c1', ...extra }), res);
    expect(rec.status).toBe(200);
    expect(rec.sent?.toString()).toBe(expected);
    expect(rec.headers['content-length']).toBe(String(Buffer.byteLength(expected)));
  });
});
