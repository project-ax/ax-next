import { randomBytes } from 'node:crypto';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'parse5';
import type { Logger } from '@ax/core';
import * as frameGuard from '@ax/frame-guard';
import {
  DOWNLOAD_PAGE_CSP,
  HTML_REFUSED_BODY,
  HTML_TOO_LARGE_BODY,
  HTML_TRY_AGAIN_BODY,
  MAX_HTML_TRANSFORM_BYTES,
  clientErrorResponse,
  createHtmlPages,
  downloadCopy,
  startContentOrigin,
  topLevelWrapper,
  type ContentOriginHandle,
  type ContentOriginOptions,
  type HtmlPages,
  type ServedArtifact,
} from '../artifacts/content-origin.js';
import { signViewToken } from '../artifacts/view-token.js';
import { expectDownloadCopy } from './download-copy-reader.js';
import { AS_FRAME } from './frame-request.js';

// The HTML branch of the content origin (TASK-1082 T5), with a stub `serve` so
// no Postgres is needed: every page goes through the HTML preparer, viewed or
// (TASK-1287) downloaded as its copy, and nothing else does.
// artifacts-content-origin.test.ts covers the same branch end to end
// through the real artifact store, and artifacts-content-origin-worker.test.ts
// through the real worker process. Here the preparer runs the transform in THIS
// process, through a spy, so a test can count how often it ran and make it answer
// as the worker would (out of time, out of memory, busy). The last describe is
// what a connection is told when Node gives up on it before it sends a request
// (TASK-1085), which needs no Postgres either.

vi.mock('@ax/frame-guard', async (importOriginal) => {
  const real = await importOriginal<typeof import('@ax/frame-guard')>();
  return { ...real, prepareArtifactHtml: vi.fn(real.prepareArtifactHtml) };
});
const prepare = vi.mocked(frameGuard.prepareArtifactHtml);

/**
 * The transform, in this thread, behind the preparer's interface. With a minute of CPU and not its own 500 ms: these
 * tests are about what the origin does with an answer, and a 4 MiB page costs 0.3 s, which a loaded machine makes 0.5
 * (a page refused as too slow is remembered for good, which turned one page of ten into a refusal in half of six runs
 * at once). The limits of the transform itself are tested in @ax/frame-guard, and its worker's through the real one.
 */
const inThread: frameGuard.HtmlPreparer = {
  prepare: async (html) => {
    const result = prepare(html, { budgetMs: 60_000 });
    return result.ok ? { ok: true, bytes: new TextEncoder().encode(result.html) } : result;
  },
  close: async () => undefined,
};
/** A preparer that refuses every page for one reason, as the worker does for a page that holds it or a pool that is full. */
const refusing = (reason: frameGuard.PoolRefusal): frameGuard.HtmlPreparer & { asked: number } => {
  const p = {
    asked: 0,
    prepare: async (): Promise<frameGuard.PreparedPage> => {
      p.asked += 1;
      return { ok: false, reason };
    },
    close: async () => undefined,
  };
  return p;
};

const HTML_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' 'self'; img-src data: blob: 'self'; font-src 'self'; connect-src 'none'; form-action 'none'; frame-ancestors http://localhost:9090 'self'; sandbox allow-scripts allow-downloads";
const IMAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
const DOWNLOAD_CSP = "default-src 'none'; sandbox";

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

interface Stub {
  served: ServedArtifact;
}

const key = randomBytes(32);
const closers: Array<() => Promise<void>> = [];
const stubs = new Map<string, Stub>();
let lines: string[] = [];

afterEach(async () => {
  while (closers.length > 0) await closers.pop()!();
  stubs.clear();
  lines = [];
  prepare.mockClear();
});

/** Every line the origin logs, as `[level, message, fields]`. */
function logger(): Logger {
  const l: Logger = {
    debug: (m, b) => void lines.push(JSON.stringify(['debug', m, b ?? {}])),
    info: (m, b) => void lines.push(JSON.stringify(['info', m, b ?? {}])),
    warn: (m, b) => void lines.push(JSON.stringify(['warn', m, b ?? {}])),
    error: (m, b) => void lines.push(JSON.stringify(['error', m, b ?? {}])),
    child: () => l,
  };
  return l;
}

async function start(extra: Partial<ContentOriginOptions> = {}): Promise<string> {
  const origin = await startContentOrigin({
    host: '127.0.0.1',
    port: 0,
    frameAncestors: ['http://localhost:9090'],
    key,
    logger: logger(),
    serve: async (c) => stubs.get(c.artifactId)?.served ?? null,
    htmlPreparer: inThread,
    ...extra,
  });
  closers.push(() => origin.close());
  return origin.url;
}

function put(id: string, served: Partial<ServedArtifact> & Pick<ServedArtifact, 'bytes'>): string {
  stubs.set(id, {
    served: { mediaType: 'text/html', preview: 'html', filename: 'a.html', ...served },
  });
  return id;
}

function tokenUrl(base: string, id: string, purpose: 'view' | 'download' = 'view'): string {
  const t = signViewToken(key, {
    artifactId: id,
    version: 1,
    purpose,
    linkBinding: null,
    expiresAt: Math.floor(Date.now() / 1000) + 60,
  });
  return `${base}/${purpose === 'view' ? 'v' : 'd'}/${t}`;
}

function expectBaseHeaders(r: Response): void {
  expect(r.headers.get('x-content-type-options')).toBe('nosniff');
  expect(r.headers.get('cache-control')).toBe('private, no-store');
  expect(r.headers.get('referrer-policy')).toBe('no-referrer');
  expect(r.headers.get('set-cookie')).toBeNull();
}

const GUARD_FIRST_IN_HEAD = /<head><script>[\s\S]*?axFrameGuard[\s\S]*?<\/script>/;

describe('content origin: HTML goes through prepareArtifactHtml', () => {
  it('keeps the CSP and the headers exactly as they were', async () => {
    const base = await start();
    put('a', { bytes: enc('<!doctype html><title>t</title>') });
    const r = await fetch(tokenUrl(base, 'a'), AS_FRAME);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-security-policy')).toBe(HTML_CSP);
    expect(r.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(r.headers.get('content-disposition')).toBeNull();
    expectBaseHeaders(r);
    // content-length is the length of what was sent, not of what was stored.
    const body = new Uint8Array(await r.arrayBuffer());
    expect(Number(r.headers.get('content-length'))).toBe(body.byteLength);
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('an ordinary page (table + chart-drawing script) comes back whole, with the guard first in head', async () => {
    const base = await start();
    const script = 'var c=document.getElementById("c").getContext("2d");for(var i=0;i<3;i++){c.fillRect(i*10,0,8,i*5+1);}';
    const page =
      '<!doctype html><html><head><meta charset="utf-8"><title>Q3</title><style>td{padding:4px}</style></head>' +
      `<body><table><thead><tr><th>Region</th><th>Pipeline</th></tr></thead><tbody><tr><td>EMEA</td><td>1&amp;2</td></tr></tbody></table><canvas id="c" width="40" height="20"></canvas><script>${script}</script></body></html>`;
    put('a', { bytes: enc(page) });
    const r = await fetch(tokenUrl(base, 'a'), AS_FRAME);
    const body = await r.text();
    expect(r.status).toBe(200);
    expect(body).toMatch(GUARD_FIRST_IN_HEAD);
    expect(body).toContain(`<script>${script}</script>`);
    expect(body).toContain(
      '<table><thead><tr><th>Region</th><th>Pipeline</th></tr></thead><tbody><tr><td>EMEA</td><td>1&amp;2</td></tr></tbody></table>',
    );
    expect(body).toContain('<style>td{padding:4px}</style>');
    expect(body.startsWith('<!DOCTYPE html>')).toBe(true);
  });

  it('cuts a child frame out of the page it serves', async () => {
    const base = await start();
    put('a', { bytes: enc('<!doctype html><p>hi</p><iframe srcdoc="<script>1</script>"></iframe>') });
    const body = await (await fetch(tokenUrl(base, 'a'), AS_FRAME)).text();
    expect(body).toContain('<p>hi</p>');
    expect(body).not.toMatch(/<iframe/i);
  });

  it('asks the browser not to prefetch DNS for the page (Firefox honours it; Chromium and WebKit do not, so the transform cuts hint links too)', async () => {
    const base = await start();
    put('a', { bytes: enc('<!doctype html><title>t</title><a href="https://a.example/">a</a>') });
    const r = await fetch(tokenUrl(base, 'a'), AS_FRAME);
    expect(r.status).toBe(200);
    expect(r.headers.get('x-dns-prefetch-control')).toBe('off');
  });

  it('a page the transform refuses is a 422 with one fixed line, the base headers and the strict CSP; the log gets a reason code and nothing else', async () => {
    const base = await start();
    const MARK = 'SECRETPAGECONTENT';
    put('art-secret-id', { bytes: enc(`<!doctype html><plaintext>${MARK}`) });
    const url = tokenUrl(base, 'art-secret-id');
    const refused = await fetch(url, AS_FRAME);
    expect(refused.status).toBe(422);
    expect(await refused.text()).toBe(HTML_REFUSED_BODY);
    expect(refused.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(refused.headers.get('content-security-policy')).toBe(DOWNLOAD_CSP);
    expect(refused.headers.get('content-disposition')).toBeNull();
    expectBaseHeaders(refused);
    expect(prepare).toHaveLastReturnedWith({ ok: false, reason: 'plaintext' });

    // A warning, not an error: agent content the origin declined is not a fault of the origin.
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toEqual([
      'warn',
      'artifacts_content_origin_refused',
      { route: '/v/:token', status: 422, code: 'plaintext', name: 'HtmlRefusal' },
    ]);
    const everything = lines.join('\n');
    for (const secret of [MARK, 'art-secret-id', url.slice(url.lastIndexOf('/') + 1), '/v/garbage']) {
      expect(everything).not.toContain(secret);
    }
  });

  it('a forged token, an unknown artifact and a refused page are told apart by status alone: 404, 404, 422', async () => {
    const base = await start();
    put('bad', { bytes: enc('<plaintext>x') });
    put('good', { bytes: enc('<!doctype html><p>x</p>') });
    const forged = await fetch(`${base}/v/garbage`, AS_FRAME);
    const missing = await fetch(tokenUrl(base, 'nobody-home'), AS_FRAME);
    const refused = await fetch(tokenUrl(base, 'bad'), AS_FRAME);
    expect([forged.status, missing.status, refused.status]).toEqual([404, 404, 422]);
    expect(await forged.text()).toBe('not found');
    expect(await missing.text()).toBe('not found');
    expect(forged.headers.get('content-security-policy')).toBeNull();
    expect(missing.headers.get('content-security-policy')).toBeNull();
    // Only the refused page logs; the two lookups that found nothing log nothing.
    expect(lines).toHaveLength(1);
    expect((await fetch(tokenUrl(base, 'good'), AS_FRAME)).status).toBe(200);
  });

  it('every reason for a page that is not safe answers with the same status, body and headers, so the viewer cannot tell them apart; the log says which', async () => {
    const base = await start();
    // One page per cause the transform can refuse for that is about what the page does, not how big it is.
    const causes: Array<[string, Uint8Array]> = [
      ['plaintext', enc('<plaintext>x')],
      ['too_deep', enc('<div>'.repeat(600))],
      ['nul', enc('a\u0000b')],
      ['cr_entity', enc('x&#13;y')],
      ['quirks', enc('<!DOCTYPE html foo><p>x</p>')],
      ['too_many_attrs', enc(`<div${Array.from({ length: 300 }, (_, i) => ` a${i}`).join('')}>`)],
    ];
    const answers: string[] = [];
    for (const [code, bytes] of causes) {
      put(code, { bytes });
      const r = await fetch(tokenUrl(base, code), AS_FRAME);
      answers.push(JSON.stringify([r.status, await r.text(), [...r.headers].filter(([k]) => k !== 'date' && k !== 'content-length')]));
    }
    // ...and a page that crashed the worker, which is the worker's to say and not the transform's.
    const crashed = await start({ htmlPreparer: refusing('worker_crashed') });
    put('worker_crashed', { bytes: enc('<p>x</p>') });
    const r = await fetch(tokenUrl(crashed, 'worker_crashed'), AS_FRAME);
    answers.push(JSON.stringify([r.status, await r.text(), [...r.headers].filter(([k]) => k !== 'date' && k !== 'content-length')]));
    expect(new Set(answers).size).toBe(1);
    expect(JSON.parse(answers[0]!).slice(0, 2)).toEqual([422, HTML_REFUSED_BODY]);
    // The log is where the reason is: one warn per refusal, its code, and nothing else about it.
    expect(lines.map((l) => (JSON.parse(l) as [string, string, { code: string }])[2].code)).toEqual([...causes.map(([code]) => code), 'worker_crashed']);
    for (const l of lines) expect(JSON.parse(l)[0]).toBe('warn');
  });

  it('every reason for a page that is too big or too heavy answers with the second line, and otherwise the same status and headers; the log says which', async () => {
    const MARK = 'SECRETPAGECONTENT';
    // The real causes the transform has for it, by a page that causes each, and the worker's (out of time, out of memory).
    const real: Array<[string, Uint8Array]> = [
      ['html_too_large', new Uint8Array(MAX_HTML_TRANSFORM_BYTES + 1).fill(0x61)],
      ['too_many_nodes', enc(`<p>${MARK}</p>`.repeat(80_000))],
      ['output_too_large', enc(`<p title='${'"'.repeat(1024 * 1024)}'>${MARK}</p>`)],
    ];
    const answers: string[] = [];
    {
      const base = await start();
      for (const [code, bytes] of real) {
        put(code, { bytes });
        const r = await fetch(tokenUrl(base, code), AS_FRAME);
        answers.push(JSON.stringify([r.status, await r.text(), [...r.headers].filter(([k]) => k !== 'date' && k !== 'content-length')]));
      }
    }
    for (const reason of ['too_slow', 'too_much_work', 'worker_timeout', 'worker_oom'] as const) {
      const base = await start({ htmlPreparer: refusing(reason) });
      put(reason, { bytes: enc(`<p>${MARK}</p>`) });
      const r = await fetch(tokenUrl(base, reason), AS_FRAME);
      answers.push(JSON.stringify([r.status, await r.text(), [...r.headers].filter(([k]) => k !== 'date' && k !== 'content-length')]));
    }
    expect(new Set(answers).size).toBe(1);
    expect(JSON.parse(answers[0]!).slice(0, 2)).toEqual([422, HTML_TOO_LARGE_BODY]);
    expect(lines.map((l) => (JSON.parse(l) as [string, string, { code: string }])[2].code)).toEqual([
      'html_too_large',
      'too_many_nodes',
      'output_too_large',
      'too_slow',
      'too_much_work',
      'worker_timeout',
      'worker_oom',
    ]);
    expect(lines.join('\n')).not.toContain(MARK);
  });

  it('a page turned away unseen (busy, the worker failed) is told to try again, not that it is unsafe, whatever the page; the log says which', async () => {
    const answers: string[] = [];
    for (const reason of ['busy', 'worker_failed'] as const) {
      const base = await start({ htmlPreparer: refusing(reason) });
      put(reason, { bytes: enc('<p>x</p>') });
      const r = await fetch(tokenUrl(base, reason), AS_FRAME);
      answers.push(JSON.stringify([r.status, await r.text(), [...r.headers].filter(([k]) => k !== 'date' && k !== 'content-length')]));
    }
    // The same answer for both, in status, body and headers, and not the one for a page that is not safe.
    expect(new Set(answers).size).toBe(1);
    expect(JSON.parse(answers[0]!).slice(0, 2)).toEqual([422, HTML_TRY_AGAIN_BODY]);
    expect(HTML_TRY_AGAIN_BODY).not.toBe(HTML_REFUSED_BODY);
    expect(lines.map((l) => (JSON.parse(l) as [string, string, { code: string }])[2].code)).toEqual(['busy', 'worker_failed']);
  });

  it('the three lines are fixed: they say nothing of the limit, the page or what the worker did', () => {
    expect(HTML_REFUSED_BODY).toBe("AX can't show this page safely.");
    // A page too big to preview is too big to make a download copy of, so the line no longer sends anyone to a download (TASK-1287).
    expect(HTML_TOO_LARGE_BODY).toBe('This page is too large to preview or download here.');
    expect(HTML_TRY_AGAIN_BODY).toBe("AX can't show this page right now. Try again in a moment.");
  });

  it('HTML over the transform cap is a 422, never served as it was; at the cap it is served', async () => {
    const base = await start();
    const head = '<!doctype html><p>x</p><!--';
    const tail = '-->';
    const pad = (n: number): string => head + 'a'.repeat(n - head.length - tail.length) + tail;
    put('at', { bytes: enc(pad(MAX_HTML_TRANSFORM_BYTES)) });
    put('over', { bytes: enc(pad(MAX_HTML_TRANSFORM_BYTES + 1)) });

    const over = await fetch(tokenUrl(base, 'over'), AS_FRAME);
    expect(over.status).toBe(422);
    expect(await over.text()).toBe(HTML_TOO_LARGE_BODY);
    expectBaseHeaders(over);
    expect(over.headers.get('content-security-policy')).toBe(DOWNLOAD_CSP);
    // Refused before it was parsed: the cap exists to bound the CPU.
    expect(prepare).not.toHaveBeenCalled();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toEqual([
      'warn',
      'artifacts_content_origin_refused',
      { route: '/v/:token', status: 422, code: 'html_too_large', name: 'HtmlRefusal' },
    ]);

    const at = await fetch(tokenUrl(base, 'at'), AS_FRAME);
    expect(at.status).toBe(200);
    expect((await at.text()).length).toBeGreaterThan(MAX_HTML_TRANSFORM_BYTES);
  });

  it('a page the transform refuses as unsafe is not downloaded either (TASK-1287): the view says why, the download is a bare 204, never its bytes', async () => {
    const base = await start();
    put('bad', { bytes: enc('<plaintext>x') });
    const view = await fetch(tokenUrl(base, 'bad'), AS_FRAME);
    expect(view.status).toBe(422);
    expect(await view.text()).toBe(HTML_REFUSED_BODY);
    const dl = await fetch(tokenUrl(base, 'bad', 'download'));
    expect(dl.status).toBe(204);
    expect(await dl.text()).toBe('');
    expect(dl.headers.get('content-disposition')).toBeNull();
    expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual([
      ['warn', 'artifacts_content_origin_refused', { route: '/v/:token', status: 422, code: 'plaintext', name: 'HtmlRefusal' }],
      ['warn', 'artifacts_content_origin_refused', { route: '/d/:token', status: 204, code: 'plaintext', name: 'HtmlRefusal' }],
    ]);
  });
});

describe('content origin: what the bytes are, as text', () => {
  const PAGE = '<!doctype html><title>t</title><p>héllo 日本語 😀</p>';
  const utf16le = (text: string): Uint8Array => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  const utf16be = (text: string): Uint8Array => Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]);

  it.each([
    ['UTF-16LE with a byte order mark', utf16le(PAGE)],
    ['UTF-16BE with a byte order mark', utf16be(PAGE)],
  ])('a page saved as %s is served, guarded, text intact, as UTF-8', async (_name, bytes) => {
    const base = await start();
    put('a', { bytes });
    const r = await fetch(tokenUrl(base, 'a'), AS_FRAME);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const body = await r.text();
    expect(body).toMatch(GUARD_FIRST_IN_HEAD);
    expect(body).toContain('<title>t</title></head><body><p>héllo 日本語 😀</p></body></html>');
    expect(body).not.toContain('\u0000');
    expect(body).not.toContain('\ufeff');
    expect(lines).toHaveLength(0);
  });

  it('a UTF-8 byte order mark is dropped, as a browser does', async () => {
    const base = await start();
    put('a', { bytes: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(PAGE)]) });
    const body = await (await fetch(tokenUrl(base, 'a'), AS_FRAME)).text();
    // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag -- an assertion on the page the server sent back (the guard wrapper's fixed prefix); nothing here is rendered
    expect(body.startsWith('<!DOCTYPE html><html><head><script>')).toBe(true);
    expect(body).toContain('<p>héllo 日本語 😀</p>');
  });

  it('UTF-16 with no byte order mark is not sniffed (a browser would not either): its NULs refuse the page', async () => {
    const base = await start();
    put('a', { bytes: Buffer.from(PAGE, 'utf16le') });
    const r = await fetch(tokenUrl(base, 'a'), AS_FRAME);
    expect(r.status).toBe(422);
    expect(JSON.parse(lines[0]!)[2]).toMatchObject({ code: 'nul' });
  });
});

describe('content origin: everything that is not HTML is byte-identical', () => {
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><iframe/><script>alert(1)</script></svg>';
  // A child frame and a shadow root, which the transform cuts: only `preview === 'html'` is rewritten, a view or (TASK-1287) a download.
  const HTML_LOOKING = '<!doctype html><iframe srcdoc="x"></iframe><template shadowrootmode="closed"></template>';
  const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0, 255, 1, 2, 0xc3, 0x28]);

  it('an SVG under the sandboxing CSP', async () => {
    const base = await start();
    put('svg', { bytes: enc(SVG), mediaType: 'image/svg+xml', preview: 'image', filename: 'a.svg' });
    const r = await fetch(tokenUrl(base, 'svg'), AS_FRAME);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/svg+xml');
    expect(r.headers.get('content-security-policy')).toBe(IMAGE_CSP);
    expectBaseHeaders(r);
    expect(await r.text()).toBe(SVG);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('a PDF download is its bytes, an HTML download is its guard-page copy (TASK-1287), and a PDF is never opened inline', async () => {
    const base = await start();
    put('pdf', { bytes: PDF, mediaType: 'application/pdf', preview: 'pdf', filename: 'r.pdf' });
    put('html', { bytes: enc(HTML_LOOKING) });

    const dl = await fetch(tokenUrl(base, 'pdf', 'download'));
    expect(dl.status).toBe(200);
    expect(dl.headers.get('content-security-policy')).toBe(DOWNLOAD_CSP);
    expect(dl.headers.get('content-type')).toBe('application/octet-stream');
    expect(Array.from(new Uint8Array(await dl.arrayBuffer()))).toEqual(Array.from(PDF));
    // The PDF never went near the transform.
    expect(prepare).not.toHaveBeenCalled();

    const htmlDl = await fetch(tokenUrl(base, 'html', 'download'));
    expect(htmlDl.status).toBe(200);
    expect(htmlDl.headers.get('content-type')).toBe('application/octet-stream');
    const srcdoc = expectDownloadCopy(new Uint8Array(await htmlDl.arrayBuffer()));
    // The page's own child frame and shadow root were cut by the same transform a view gets.
    expect(srcdoc).not.toMatch(/<iframe|shadowrootmode/i);
    expect(prepare).toHaveBeenCalledTimes(1);

    const inline = await fetch(tokenUrl(base, 'pdf'), AS_FRAME);
    expect(inline.status).toBe(404);
    expect(prepare).toHaveBeenCalledTimes(1);
  });
});

describe('content origin: prepared-HTML cache', () => {
  const page = (n: number): Uint8Array => enc(`<!doctype html><p>page ${n}</p><iframe></iframe>`);

  it('a second view of the same bytes skips the transform and sends the same bytes', async () => {
    const base = await start();
    put('a', { bytes: page(1), contentKey: 'sha-1' });
    put('b', { bytes: page(1), contentKey: 'sha-1' });
    const first = new Uint8Array(await (await fetch(tokenUrl(base, 'a'), AS_FRAME)).arrayBuffer());
    const second = new Uint8Array(await (await fetch(tokenUrl(base, 'b'), AS_FRAME)).arrayBuffer());
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    expect(new TextDecoder().decode(second)).toContain('page 1');
  });

  it('different bytes (a different key) are transformed again', async () => {
    const base = await start();
    put('a', { bytes: page(1), contentKey: 'sha-1' });
    put('b', { bytes: page(2), contentKey: 'sha-2' });
    await (await fetch(tokenUrl(base, 'a'), AS_FRAME)).arrayBuffer();
    const b = await (await fetch(tokenUrl(base, 'b'), AS_FRAME)).text();
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(b).toContain('page 2');
  });

  it('a serve with no content key is never cached', async () => {
    const base = await start();
    put('a', { bytes: page(1) });
    await (await fetch(tokenUrl(base, 'a'), AS_FRAME)).arrayBuffer();
    await (await fetch(tokenUrl(base, 'a'), AS_FRAME)).arrayBuffer();
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  it('a refusal is cached too: the same hostile page is not re-parsed, and is still a 422, logged each time', async () => {
    const base = await start();
    put('a', { bytes: enc('<!doctype html><plaintext>x'), contentKey: 'sha-bad' });
    expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(422);
    expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(422);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(lines).toHaveLength(2);
  });

  it.each(['too_slow', 'worker_timeout', 'worker_oom', 'worker_crashed', 'too_many_nodes', 'output_too_large'] as const)(
    'a page refused as %s is remembered like any refusal: the same bytes are not sent to be prepared again, and are still a 422, logged each time',
    async (reason) => {
      // A hostile page is one that is retried to burn the worker, so the views that follow a refusal do not reach it, and a
      // good page near a limit is the cost of a limit. (How long: `worker_timeout` and `worker_oom` a minute, the rest for
      // good; see 'how long a refusal is remembered'.)
      const preparer = refusing(reason);
      const base = await start({ htmlPreparer: preparer });
      put('a', { bytes: page(1), contentKey: 'sha-slow' });
      expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(422);
      expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(422);
      expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(422);
      expect(preparer.asked).toBe(1);
      expect(lines.map((l) => (JSON.parse(l) as [string, string, { code: string }])[2].code)).toEqual([reason, reason, reason]);
    },
  );

  it.each(['busy', 'worker_failed'] as const)(
    'a page refused as %s is not remembered: that is the moment and not the page, and the next view tries again',
    async (reason) => {
      const answers: frameGuard.PreparedPage[] = [{ ok: false, reason }];
      let asked = 0;
      const base = await start({
        htmlPreparer: {
          prepare: async (html) => {
            asked += 1;
            return answers.shift() ?? (await inThread.prepare(html));
          },
          close: async () => undefined,
        },
      });
      put('a', { bytes: page(1), contentKey: 'sha-moment' });
      expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(422);
      // The next view is prepared, and this time it is fine...
      const second = await fetch(tokenUrl(base, 'a'), AS_FRAME);
      expect(second.status).toBe(200);
      expect(asked).toBe(2);
      // ...and that one is remembered.
      expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(200);
      expect(asked).toBe(2);
    },
  );

  it('views of the same bytes that overlap are prepared once: the second waits for the first', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let asked = 0;
    const base = await start({
      htmlPreparer: {
        prepare: async (html) => {
          asked += 1;
          await gate;
          return inThread.prepare(html);
        },
        close: async () => undefined,
      },
    });
    put('a', { bytes: page(1), contentKey: 'sha-once' });
    put('b', { bytes: page(1), contentKey: 'sha-once' });
    const views = [fetch(tokenUrl(base, 'a'), AS_FRAME), fetch(tokenUrl(base, 'b'), AS_FRAME), fetch(tokenUrl(base, 'a'), AS_FRAME)];
    // Let all three requests reach the preparer's door before it opens.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(asked).toBe(1);
    release();
    const bodies = await Promise.all(views.map(async (v) => (await v).text()));
    expect(new Set(bodies).size).toBe(1);
    expect(bodies[0]).toContain('page 1');
    expect(asked).toBe(1);
  });

  it('views of pages with no content key are each prepared, and are never waited for', async () => {
    let asked = 0;
    const base = await start({
      htmlPreparer: {
        prepare: async (html) => {
          asked += 1;
          return inThread.prepare(html);
        },
        close: async () => undefined,
      },
    });
    put('a', { bytes: page(1) });
    await Promise.all([fetch(tokenUrl(base, 'a'), AS_FRAME), fetch(tokenUrl(base, 'a'), AS_FRAME)].map(async (v) => (await v).arrayBuffer()));
    expect(asked).toBe(2);
  });

  describe('refusals are kept apart from pages', () => {
    // A hundred hostile pages viewed in turn used to push every page someone was reading out of the sixteen,
    // and seventeen of them in rotation were prepared again on every lap.
    it('however many pages are refused, none of them pushes a page out of the cache', async () => {
      const base = await start({ htmlCache: { maxEntries: 2 } });
      put('good1', { bytes: page(1), contentKey: 'sha-good-1' });
      put('good2', { bytes: page(2), contentKey: 'sha-good-2' });
      await (await fetch(tokenUrl(base, 'good1'), AS_FRAME)).arrayBuffer();
      await (await fetch(tokenUrl(base, 'good2'), AS_FRAME)).arrayBuffer();
      expect(prepare).toHaveBeenCalledTimes(2);
      for (let i = 0; i < 40; i++) {
        put(`bad${i}`, { bytes: enc(`<!doctype html><plaintext>${i}`), contentKey: `sha-bad-${i}` });
        expect((await fetch(tokenUrl(base, `bad${i}`), AS_FRAME)).status).toBe(422);
      }
      expect(prepare).toHaveBeenCalledTimes(42);
      // Both pages are still there: viewing them prepares nothing.
      expect((await fetch(tokenUrl(base, 'good1'), AS_FRAME)).status).toBe(200);
      expect((await fetch(tokenUrl(base, 'good2'), AS_FRAME)).status).toBe(200);
      expect(prepare).toHaveBeenCalledTimes(42);
    });

    it('and they do not count against the pages\' entries: two pages and forty refusals are all kept', async () => {
      const base = await start({ htmlCache: { maxEntries: 2 } });
      for (let i = 0; i < 40; i++) put(`bad${i}`, { bytes: enc(`<!doctype html><plaintext>${i}`), contentKey: `sha-bad-${i}` });
      for (let i = 0; i < 40; i++) await (await fetch(tokenUrl(base, `bad${i}`), AS_FRAME)).arrayBuffer();
      for (let i = 0; i < 40; i++) await (await fetch(tokenUrl(base, `bad${i}`), AS_FRAME)).arrayBuffer();
      expect(prepare).toHaveBeenCalledTimes(40); // the second lap prepared nothing
    });

    it('a refusal is remembered in rotation of far more than sixteen: a lap of 40 hostile pages prepares each once', async () => {
      const base = await start();
      for (let i = 0; i < 40; i++) put(`bad${i}`, { bytes: enc(`<!doctype html><plaintext>${i}`), contentKey: `sha-bad-${i}` });
      for (let lap = 0; lap < 3; lap++) for (let i = 0; i < 40; i++) await (await fetch(tokenUrl(base, `bad${i}`), AS_FRAME)).arrayBuffer();
      expect(prepare).toHaveBeenCalledTimes(40);
    });

    it('is bounded all the same: past maxRefusals the oldest refusal is forgotten (and prepared again), and a hit keeps one fresh', async () => {
      const base = await start({ htmlCache: { maxRefusals: 3 } });
      for (let i = 0; i < 4; i++) put(`bad${i}`, { bytes: enc(`<!doctype html><plaintext>${i}`), contentKey: `sha-bad-${i}` });
      const view = async (i: number): Promise<void> => void (await (await fetch(tokenUrl(base, `bad${i}`), AS_FRAME)).arrayBuffer());
      await view(0);
      await view(1);
      await view(2);
      await view(0); // a hit: 0 is now the newest, 1 the oldest
      expect(prepare).toHaveBeenCalledTimes(3);
      await view(3); // a fourth: 1 goes
      expect(prepare).toHaveBeenCalledTimes(4);
      await view(0);
      await view(2);
      await view(3);
      expect(prepare).toHaveBeenCalledTimes(4); // all three still there
      await view(1);
      expect(prepare).toHaveBeenCalledTimes(5); // 1 was forgotten
    });
  });

  describe('how long a refusal is remembered', () => {
    const THE_MINUTE = 60_000;
    function clock(): { now: () => number; set: (ms: number) => void } {
      let t = 1_000_000;
      return { now: () => t, set: (ms) => void (t = 1_000_000 + ms) };
    }

    it.each([
      ['worker_timeout', 'it is a wall-clock deadline, and a good page can meet a bad minute'],
      ['worker_oom', 'a page can sit on the edge of the heap limit, and the kernel that kills a worker for the pod\'s memory is not the page'],
      ['worker_crashed', 'a page can crash a parser and the same bytes will again, but a worker can be ended by something that is not the page too'],
    ] as const)('a %s is remembered for a minute and no longer: %s', async (reason) => {
      const c = clock();
      const preparer = refusing(reason);
      const base = await start({ htmlPreparer: preparer, htmlCache: { now: c.now } });
      put('a', { bytes: page(1), contentKey: 'sha-held' });
      expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(422);
      c.set(THE_MINUTE - 1);
      expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(422);
      expect(preparer.asked).toBe(1); // inside the minute: not prepared again
      c.set(THE_MINUTE);
      expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(422);
      expect(preparer.asked).toBe(2); // the minute is up: it gets another go...
      expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(422);
      expect(preparer.asked).toBe(2); // ...and is remembered for a minute from then
    });

    it('a page that meets a bad minute and is fine the next time is served, and stays served', async () => {
      const c = clock();
      const answers: frameGuard.PreparedPage[] = [{ ok: false, reason: 'worker_timeout' }];
      const base = await start({
        htmlPreparer: {
          prepare: async (html) => answers.shift() ?? (await inThread.prepare(html)),
          close: async () => undefined,
        },
        htmlCache: { now: c.now },
      });
      put('a', { bytes: page(1), contentKey: 'sha-bad-minute' });
      expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(422);
      c.set(THE_MINUTE);
      expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(200);
      c.set(10 * THE_MINUTE);
      expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(200);
      expect(prepare).toHaveBeenCalledTimes(1);
    });

    it('measures the minute on a monotonic clock: setting the system clock neither forgets a refusal nor keeps one for good', async () => {
      // No `now` option: the clock the origin has when nothing moves it. The system clock is a spy from before the origin
      // starts (an origin that took `Date.now` as its clock took the spy), that says what time it is by an offset the test
      // moves. A view token is checked against the system clock too, so each request is signed after the clock is set.
      const realNow = Date.now.bind(Date);
      let offsetMs = 0;
      const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offsetMs);
      try {
        const preparer = refusing('worker_timeout');
        const base = await start({ htmlPreparer: preparer });
        put('a', { bytes: page(1), contentKey: 'sha-monotonic' });
        expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(422);
        expect(preparer.asked).toBe(1);
        offsetMs = 2 * 3_600_000; // the system clock is put forward two hours...
        expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(422);
        expect(preparer.asked).toBe(1); // ...and no time has gone by for the refusal
        offsetMs = -2 * 3_600_000; // ...and back four
        expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(422);
        expect(preparer.asked).toBe(1);
      } finally {
        spy.mockRestore();
      }
    });

    it.each(['too_slow', 'output_too_large', 'too_many_nodes', 'plaintext'] as const)(
      'a refusal as %s is the page\'s and is remembered for good, however long it is since',
      async (reason) => {
        const c = clock();
        const preparer = refusing(reason);
        const base = await start({ htmlPreparer: preparer, htmlCache: { now: c.now } });
        put('a', { bytes: page(1), contentKey: 'sha-forever' });
        expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(422);
        c.set(365 * 24 * 60 * THE_MINUTE);
        expect((await fetch(tokenUrl(base, 'a'), AS_FRAME)).status).toBe(422);
        expect(preparer.asked).toBe(1);
      },
    );

    it('a refusal that has run out is taken out, so that when it is remembered again it is the newest and not in the place it was', async () => {
      const c = clock();
      const preparer = refusing('worker_timeout');
      const base = await start({ htmlPreparer: preparer, htmlCache: { now: c.now, maxRefusals: 2 } });
      for (const id of ['a', 'b', 'c']) put(id, { bytes: page(1), contentKey: `sha-${id}` });
      const view = async (id: string): Promise<void> => void (await (await fetch(tokenUrl(base, id), AS_FRAME)).arrayBuffer());
      await view('a');
      await view('b');
      c.set(THE_MINUTE); // both have run out
      await view('a'); // prepared again, and remembered again: now the newest of the two
      expect(preparer.asked).toBe(3);
      await view('c'); // a third: the oldest goes, and that is b (which ran out), not a
      expect(preparer.asked).toBe(4);
      await view('a');
      expect(preparer.asked).toBe(4); // still there
    });
  });

  it('is bounded: the 17th distinct page pushes the oldest out; a hit keeps a page fresh', async () => {
    const base = await start();
    for (let i = 0; i < 17; i++) put(`p${i}`, { bytes: page(i), contentKey: `sha-${i}` });
    for (let i = 0; i < 16; i++) await (await fetch(tokenUrl(base, `p${i}`), AS_FRAME)).arrayBuffer();
    expect(prepare).toHaveBeenCalledTimes(16);
    await (await fetch(tokenUrl(base, 'p0'), AS_FRAME)).arrayBuffer(); // hit: p0 is now the newest
    expect(prepare).toHaveBeenCalledTimes(16);
    await (await fetch(tokenUrl(base, 'p16'), AS_FRAME)).arrayBuffer(); // evicts p1, the oldest
    expect(prepare).toHaveBeenCalledTimes(17);
    await (await fetch(tokenUrl(base, 'p0'), AS_FRAME)).arrayBuffer();
    expect(prepare).toHaveBeenCalledTimes(17);
    await (await fetch(tokenUrl(base, 'p1'), AS_FRAME)).arrayBuffer();
    expect(prepare).toHaveBeenCalledTimes(18);
  });

  describe('its byte bound', () => {
    // The bound is on the bytes of prepared pages, apart from how many there are: 1 MiB pages against a 2.5 MiB
    // bound (the real one is 32 MiB, and 4 MiB pages are what it is for, which is a second of test per page).
    const MAX_BYTES = 2.5 * 1024 * 1024;
    const PAGES = 6;
    const big = (n: number, mib = 1): Uint8Array => {
      const head = `<!doctype html><p>big ${n}</p><!--`;
      const tail = '-->';
      return enc(head + 'a'.repeat(mib * 1024 * 1024 - head.length - tail.length) + tail);
    };
    const view = async (base: string, id: string): Promise<void> => void (await (await fetch(tokenUrl(base, id), AS_FRAME)).arrayBuffer());

    it('pushes the oldest pages out by size with only a few in it, keeps the newest, and takes back what it pushed out', async () => {
      const base = await start({ htmlCache: { maxBytes: MAX_BYTES } });
      for (let i = 0; i < PAGES; i++) put(`b${i}`, { bytes: big(i), contentKey: `sha-big-${i}` });
      for (let i = 0; i < PAGES; i++) await view(base, `b${i}`);
      expect(prepare).toHaveBeenCalledTimes(PAGES);

      // The two newest fit in 2.5 MiB and are still there: what the bound took out was the oldest, not
      // everything. (If the bytes of a page it pushed out were never taken back, it would think it was still
      // over, and push these out too.)
      await view(base, `b${PAGES - 1}`);
      await view(base, `b${PAGES - 2}`);
      expect(prepare).toHaveBeenCalledTimes(PAGES);
      // The oldest is not: six pages are far under the 16 the entry bound allows, so only the bytes sent it away.
      await view(base, 'b0');
      expect(prepare).toHaveBeenCalledTimes(PAGES + 1);
    });

    it('does not cache a page bigger than the whole bound, and does not push the others out to make room for it', async () => {
      const base = await start({ htmlCache: { maxBytes: MAX_BYTES } });
      put('s0', { bytes: big(0), contentKey: 'sha-s0' });
      put('s1', { bytes: big(1), contentKey: 'sha-s1' });
      put('huge', { bytes: big(2, 3), contentKey: 'sha-huge' }); // 3 MiB against a 2.5 MiB bound
      await view(base, 's0');
      await view(base, 's1');
      await view(base, 'huge');
      expect(prepare).toHaveBeenCalledTimes(3);
      // The two small ones are still there; the huge one never was.
      await view(base, 's0');
      await view(base, 's1');
      expect(prepare).toHaveBeenCalledTimes(3);
      await view(base, 'huge');
      expect(prepare).toHaveBeenCalledTimes(4);
    });

    it('holds at its real size: 4 MiB pages against the real 32 MiB bound, with ten pages (far fewer than 16): the newest seven', { timeout: 60_000 }, async () => {
      // The pages the origin transforms at most (4 MiB each, 4.2 MB prepared): eight are over 32 MiB, so seven are kept and
      // the three oldest of ten have gone by size. This one runs the default bound, which the tests above lower to stay
      // quick, and which is four times the most a prepared page can be (8 MiB): a bound of one such page keeps only the newest.
      const base = await start();
      const TEN = 10;
      for (let i = 0; i < TEN; i++) put(`r${i}`, { bytes: big(i, 4), contentKey: `sha-real-${i}` });
      for (let i = 0; i < TEN; i++) await view(base, `r${i}`);
      expect(prepare).toHaveBeenCalledTimes(TEN);
      for (const i of [9, 8, 7, 6, 5, 4, 3]) await view(base, `r${i}`); // the newest seven are all still there
      expect(prepare).toHaveBeenCalledTimes(TEN);
      await view(base, 'r2'); // the eighth newest went by size
      expect(prepare).toHaveBeenCalledTimes(TEN + 1);
    });

    it('is a bound apart from the entry bound: the same pages with room for every byte are all kept', async () => {
      const base = await start({ htmlCache: { maxBytes: 64 * 1024 * 1024 } });
      for (let i = 0; i < PAGES; i++) put(`b${i}`, { bytes: big(i), contentKey: `sha-big-${i}` });
      for (let i = 0; i < PAGES; i++) await view(base, `b${i}`);
      for (let i = 0; i < PAGES; i++) await view(base, `b${i}`);
      expect(prepare).toHaveBeenCalledTimes(PAGES);
    });
  });
});

describe('content origin: shared page memory (TASK-1287)', () => {
  // The prepared-page memory (the preparer, the page cache, the refusals, the views in flight) is the plugin's, so that
  // `artifacts:read` can make an artifact's download copy with no content origin at all (`ax serve` has none). An origin
  // given one prepares through it and leaves it open: closing it is the caller's.
  const ORIGIN = { host: '127.0.0.1', port: 0, frameAncestors: ['http://localhost:9090'], key } as const;

  /** An origin on a page memory it was given (no preparer or cache of its own). Its handle, so a test can close it. */
  async function startOn(htmlPages: HtmlPages): Promise<ContentOriginHandle> {
    const origin = await startContentOrigin({
      ...ORIGIN,
      frameAncestors: [...ORIGIN.frameAncestors],
      logger: logger(),
      serve: async (c) => stubs.get(c.artifactId)?.served ?? null,
      htmlPages,
    });
    closers.push(() => origin.close());
    return origin;
  }

  it('an origin prepares through the memory it is given: two views of the same bytes reach its preparer once, and so does a prepare of them from outside', async () => {
    let asked = 0;
    const pages = createHtmlPages({
      preparer: {
        prepare: async (html) => {
          asked += 1;
          return inThread.prepare(html);
        },
        close: async () => undefined,
      },
    });
    closers.push(() => pages.close());
    const origin = await startOn(pages);
    const bytes = enc('<!doctype html><p>shared</p><iframe></iframe>');
    put('a', { bytes, contentKey: 'sha-shared' });
    put('b', { bytes, contentKey: 'sha-shared' });
    const first = await fetch(tokenUrl(origin.url, 'a'), AS_FRAME);
    const second = await fetch(tokenUrl(origin.url, 'b'), AS_FRAME);
    expect([first.status, second.status]).toEqual([200, 200]);
    const body = await second.text();
    expect(body).toContain('<p>shared</p>');
    expect(asked).toBe(1);
    // The same memory, not a copy of it: what the views prepared, a caller outside the origin gets without the preparer.
    const direct = await pages.prepare({ bytes, contentKey: 'sha-shared' }, 'view');
    expect(asked).toBe(1);
    expect('refusal' in direct ? direct.refusal : direct.html.toString('utf8')).toBe(body);
  });

  it('an origin does not close a memory it was given: once the origin is closed, the memory and the worker it made still prepare pages', async () => {
    // The plugin's case: a memory that made its own preparer (a real worker process), which closing the memory ends for good.
    const pages = createHtmlPages();
    closers.push(() => pages.close());
    const origin = await startOn(pages);
    put('a', { bytes: enc('<!doctype html><p>x</p>'), contentKey: 'sha-x' });
    expect((await fetch(tokenUrl(origin.url, 'a'), AS_FRAME)).status).toBe(200);
    await origin.close();
    const after = await pages.prepare({ bytes: enc('<!doctype html><p>after the origin</p>') }, 'view');
    expect('refusal' in after ? after.refusal : after.html.toString('utf8')).toContain('<p>after the origin</p>');
    // ...where a memory that WAS closed answers a new page `worker_failed`, so the check above can tell the two apart.
    await pages.close();
    expect(await pages.prepare({ bytes: enc('<!doctype html><p>after the memory</p>') }, 'view')).toEqual({ refusal: 'worker_failed' });
  });

  it('takes a memory or what to make one of, not both: htmlPages with htmlPreparer, or with htmlCache, is refused and names the conflict', async () => {
    const pages = createHtmlPages({ preparer: inThread });
    closers.push(() => pages.close());
    const options = { ...ORIGIN, frameAncestors: [...ORIGIN.frameAncestors], serve: async () => null, htmlPages: pages };
    await expect(startContentOrigin({ ...options, htmlPreparer: inThread })).rejects.toThrow(
      'content origin: htmlPages and htmlPreparer are exclusive',
    );
    await expect(startContentOrigin({ ...options, htmlCache: { maxEntries: 2 } })).rejects.toThrow(
      'content origin: htmlPages and htmlCache are exclusive',
    );
  });
});

describe('content origin: downloads (TASK-1287)', () => {
  // An HTML download is not the page as stored but its guard-page copy (`downloadCopy`): one file whose outer document
  // carries the download policy in a meta tag and no script, and holds the page, prepared by the same transform a view
  // gets, in a sandboxed srcdoc frame. A page that can't be made into one is a bare 204, never its bytes: an author picks
  // a page's size and its refusal, so a fallback to the bytes would let any page opt out of its copy. Not a 4xx either:
  // the app saves with a link click, and Chromium answers any non-2xx by replacing the app's tab with an error page
  // (measured). Everything that is not HTML downloads as it is stored.

  /** An origin on a memory of its own (on the transform in this thread), and the memory, to ask what the origin sent. */
  async function startWithPages(preparer: frameGuard.HtmlPreparer = inThread): Promise<{ base: string; pages: HtmlPages }> {
    const pages = createHtmlPages({ preparer });
    closers.push(() => pages.close());
    const origin = await startContentOrigin({
      host: '127.0.0.1',
      port: 0,
      frameAncestors: ['http://localhost:9090'],
      key,
      logger: logger(),
      serve: async (c) => stubs.get(c.artifactId)?.served ?? null,
      htmlPages: pages,
    });
    closers.push(() => origin.close());
    return { base: origin.url, pages };
  }

  /** The headers a response carries, by name, less the three Node adds to every response itself. */
  const headerNames = (r: Response): string[] =>
    [...r.headers.keys()].filter((k) => !['date', 'connection', 'keep-alive'].includes(k)).sort();
  const ATTACHMENT_HEADERS = [
    'cache-control',
    'content-disposition',
    'content-length',
    'content-security-policy',
    'content-type',
    'referrer-policy',
    'x-content-type-options',
  ];

  it('an HTML download is an attachment whose bytes are the copy downloadCopy makes from the same memory, not the page as stored', async () => {
    const { base, pages } = await startWithPages();
    const PAGE = '<!doctype html><title>Q3</title><p>EMEA 1&amp;2</p><script>document.title="x"</script>';
    put('a', { bytes: enc(PAGE), filename: 'Q3 "pipeline" report.html', contentKey: 'sha-copy' });
    const r = await fetch(tokenUrl(base, 'a', 'download'));
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('application/octet-stream');
    expect(r.headers.get('content-disposition')).toBe('attachment; filename="Q3 _pipeline_ report.html"');
    expect(r.headers.get('content-security-policy')).toBe(DOWNLOAD_CSP);
    expectBaseHeaders(r);
    expect(headerNames(r)).toEqual(ATTACHMENT_HEADERS);
    const body = Buffer.from(await r.arrayBuffer());
    expect(Number(r.headers.get('content-length'))).toBe(body.byteLength);

    const copy = await downloadCopy(pages, stubs.get('a')!.served);
    if (!copy.ok) throw new Error(`the copy was refused: ${copy.refusal}`);
    expect(body.equals(copy.bytes)).toBe(true);
    // The memory had made it already: the download form was prepared once, by the origin, and this came from its cache.
    expect(prepare).toHaveBeenCalledTimes(1);

    expect(body.toString('utf8')).not.toBe(PAGE);
    expect(expectDownloadCopy(body)).toContain('<p>EMEA 1&amp;2</p><script>document.title="x"</script>');
    expect(lines).toEqual([]);
  });

  it.each([
    ['an image', { mediaType: 'image/svg+xml', preview: 'image', filename: 'logo.svg' }, enc('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
    ['a PDF', { mediaType: 'application/pdf', preview: 'pdf', filename: 'r.pdf' }, new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0, 255, 1, 2, 0xc3, 0x28])],
    ['text that looks like a page', { mediaType: 'text/plain', preview: 'text', filename: 'notes.txt' }, enc('<!doctype html><script>x()</script>')],
    ['a file with no preview', { mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', preview: 'none', filename: 'd.docx' }, new Uint8Array([0x50, 0x4b, 3, 4, 0, 0xff])],
  ] as const)('%s downloads as it is stored, byte for byte, with the headers it always had', async (_name, meta, bytes) => {
    const { base } = await startWithPages();
    put('f', { bytes, ...meta });
    const r = await fetch(tokenUrl(base, 'f', 'download'));
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('application/octet-stream');
    expect(r.headers.get('content-disposition')).toBe(`attachment; filename="${meta.filename}"`);
    expect(r.headers.get('content-security-policy')).toBe(DOWNLOAD_CSP);
    expectBaseHeaders(r);
    expect(headerNames(r)).toEqual(ATTACHMENT_HEADERS);
    expect(Buffer.from(await r.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
    expect(Number(r.headers.get('content-length'))).toBe(bytes.byteLength);
    expect(prepare).not.toHaveBeenCalled();
  });

  const MARK = 'SECRETPAGECONTENT';

  it.each([
    ['a page over MAX_HTML_TRANSFORM_BYTES', 'html_too_large', (): Uint8Array => new Uint8Array(MAX_HTML_TRANSFORM_BYTES + 1).fill(0x61), (): frameGuard.HtmlPreparer => inThread, 0],
    ['a page the transform refuses as unsafe', 'plaintext', (): Uint8Array => enc(`<!doctype html><plaintext>${MARK}`), (): frameGuard.HtmlPreparer => inThread, 1],
    ['a page turned away while the worker is busy', 'busy', (): Uint8Array => enc(`<!doctype html><p>${MARK}</p>`), (): frameGuard.HtmlPreparer => refusing('busy'), 0],
  ] as const)(
    '%s is a bare 204: no body, no type, no disposition, no length, the base headers and nothing else; a warning with the code',
    async (_name, code, page, preparer, transformed) => {
      const { base } = await startWithPages(preparer());
      put('art-secret-id', { bytes: page(), contentKey: `sha-${code}` });
      const url = tokenUrl(base, 'art-secret-id', 'download');
      const r = await fetch(url);
      expect(r.status).toBe(204);
      expect(await r.text()).toBe('');
      expect(r.headers.get('content-type')).toBeNull();
      expect(r.headers.get('content-disposition')).toBeNull();
      expect(r.headers.get('content-length')).toBeNull();
      expectBaseHeaders(r);
      expect(headerNames(r)).toEqual(['cache-control', 'referrer-policy', 'x-content-type-options']);
      // A page over the cap never reached the transform; one it refused did, once.
      expect(prepare).toHaveBeenCalledTimes(transformed);
      // A warning, as a view's refusal is, with the route and the code: no error line, and nothing of the page, the id or the token.
      expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual([
        ['warn', 'artifacts_content_origin_refused', { route: '/d/:token', status: 204, code, name: 'HtmlRefusal' }],
      ]);
      for (const secret of [MARK, 'art-secret-id', url.slice(url.lastIndexOf('/') + 1)]) expect(lines.join('\n')).not.toContain(secret);
    },
  );

  it('a page refused for good is remembered for downloads as for views: the same bytes again are a 204 without the transform', async () => {
    const { base } = await startWithPages();
    put('bad', { bytes: enc('<!doctype html><plaintext>x'), contentKey: 'sha-bad-dl' });
    expect((await fetch(tokenUrl(base, 'bad', 'download'))).status).toBe(204);
    expect((await fetch(tokenUrl(base, 'bad', 'download'))).status).toBe(204);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(lines).toHaveLength(2);
  });

  it('busy is not remembered: the next download of the same page tries again, and gets its copy', async () => {
    const answers: frameGuard.PreparedPage[] = [{ ok: false, reason: 'busy' }];
    let asked = 0;
    const { base } = await startWithPages({
      prepare: async (html) => {
        asked += 1;
        return answers.shift() ?? (await inThread.prepare(html));
      },
      close: async () => undefined,
    });
    put('a', { bytes: enc('<!doctype html><p>x</p>'), contentKey: 'sha-busy-dl' });
    expect((await fetch(tokenUrl(base, 'a', 'download'))).status).toBe(204);
    const second = await fetch(tokenUrl(base, 'a', 'download'));
    expect(second.status).toBe(200);
    expect(second.headers.get('content-disposition')).toBe('attachment; filename="a.html"');
    expect(expectDownloadCopy(new Uint8Array(await second.arrayBuffer()))).toContain('<p>x</p>');
    expect(asked).toBe(2);
  });

  it.each([
    ['a view, then a download', ['view', 'download']],
    ['a download, then a view', ['download', 'view']],
  ] as const)('%s of the same page: each gets its own form, and the view is what it was before downloads were copies', async (_name, order) => {
    const { base, pages } = await startWithPages();
    // No doctype, so the page is in quirks mode, and its view keeps it so (the table goes inside the paragraph). Only the
    // copy's frame is in no-quirks mode, as every srcdoc is.
    const PAGE = '<p>quirky<table><tr><td>cell</td></tr></table>';
    put('a', { bytes: enc(PAGE), contentKey: 'sha-both' });
    const fetchForm = async (form: 'view' | 'download'): Promise<Uint8Array> => {
      const r = await fetch(tokenUrl(base, 'a', form), form === 'view' ? AS_FRAME : {});
      expect(r.status, form).toBe(200);
      return new Uint8Array(await r.arrayBuffer());
    };
    const got: Partial<Record<'view' | 'download', Uint8Array>> = {};
    for (const form of order) got[form] = await fetchForm(form);
    expect(prepare).toHaveBeenCalledTimes(2);

    // The view: the bytes the memory prepares for a view, no prefix, no policy of the copy's, the page's own mode.
    const view = await pages.prepare(stubs.get('a')!.served, 'view');
    if (!('html' in view)) throw new Error(`the view was refused: ${view.refusal}`);
    expect(Buffer.from(got.view!).equals(view.html)).toBe(true);
    const viewText = new TextDecoder().decode(got.view);
    expect(viewText).toMatch(GUARD_FIRST_IN_HEAD);
    expect(viewText).not.toContain(DOWNLOAD_PAGE_CSP);
    expect(viewText).not.toContain('x-dns-prefetch-control');
    expect(parse(viewText).mode).toBe('quirks');
    expect(viewText).toContain('<p>quirky<table>');

    // The download: the copy, its frame in no-quirks mode (where the table closes the paragraph).
    expect(expectDownloadCopy(got.download!)).toContain('<p>quirky</p><table>');

    // Neither answered for the other, and each is remembered: a second round prepares nothing.
    for (const form of order) expect(Buffer.from(await fetchForm(form)).equals(Buffer.from(got[form]!))).toBe(true);
    expect(prepare).toHaveBeenCalledTimes(2);
  });
});

describe('content origin: a view that is not for a frame gets the wrapper page (TASK-1084)', () => {
  // A document can always navigate itself, so the page is only ever shown in a frame: the app's, or the
  // wrapper page's, whose frame-src allows that page's URL and nothing else. The browser says which a request
  // is for (Sec-Fetch-Dest, which a page's script cannot set); only exactly `iframe` gets the page.
  const tokenOf = (url: string): string => url.slice(url.lastIndexOf('/') + 1);
  const AS_TAB: RequestInit = { headers: { 'sec-fetch-dest': 'document' } };
  /** The wrapper's CSP for a token on an origin, written out by hand. */
  const wrapperCsp = (origin: string, token: string): string =>
    `default-src 'none'; style-src 'unsafe-inline'; frame-src ${origin}/v/${token}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
  /** The wrapper's body for a token, written out by hand: fixed markup and the token, nothing of the page. */
  const wrapperHtml = (token: string): string =>
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Artifact</title>' +
    '<style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style></head><body>' +
    `<iframe src="/v/${token}?frame" sandbox="allow-scripts allow-downloads" ` +
    `allow="camera 'none'; microphone 'none'; display-capture 'none'; geolocation 'none'" ` +
    'referrerpolicy="no-referrer" title="Artifact"></iframe></body></html>';

  /** A GET through node:http, which sends the Host header it is given. (`fetch` drops one and sends the real host.) */
  function rawGet(url: string, headers: Record<string, string>): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
    const u = new URL(url);
    return new Promise((resolve, reject) => {
      const req = request({ host: u.hostname, port: u.port, path: u.pathname, headers }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (d: string) => (body += d));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.end();
    });
  }

  /** A port nothing listens on just now, so an origin can be started on it with a public origin that is not its address. */
  async function freePort(): Promise<number> {
    const s = createServer();
    await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
    const { port } = s.address() as AddressInfo;
    await new Promise<void>((resolve) => s.close(() => resolve()));
    return port;
  }

  it('a tab gets the wrapper: the page in a sandboxed frame, none of its bytes, and no transform', async () => {
    const base = await start();
    const MARK = 'ONLY-IN-THE-PAGE';
    put('a', { bytes: enc(`<!doctype html><title>${MARK}</title><p>${MARK}</p><script>document.title="${MARK}"</script>`) });
    const url = tokenUrl(base, 'a');
    const r = await fetch(url, AS_TAB);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(r.headers.get('content-security-policy')).toBe(wrapperCsp(base, tokenOf(url)));
    expect(r.headers.get('permissions-policy')).toBe('camera=(), microphone=(), display-capture=(), geolocation=()');
    expect(r.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(r.headers.get('vary')).toBe('Sec-Fetch-Dest');
    expect(r.headers.get('content-disposition')).toBeNull();
    expectBaseHeaders(r);
    const body = await r.text();
    expect(body).toBe(wrapperHtml(tokenOf(url)));
    expect(body).not.toContain(MARK);
    expect(Number(r.headers.get('content-length'))).toBe(Buffer.byteLength(body));
    expect(prepare).not.toHaveBeenCalled();
  });

  it('fails closed: no Sec-Fetch-Dest, or anything but exactly iframe, gets the wrapper', async () => {
    const base = await start();
    put('a', { bytes: enc('<!doctype html><p>x</p>') });
    const asks: Array<[string, RequestInit]> = [
      ['no Sec-Fetch-Dest', {}],
      ...['document', 'frame', 'object', 'embed', 'empty', 'image', 'IFRAME'].map(
        (dest): [string, RequestInit] => [dest, { headers: { 'sec-fetch-dest': dest } }],
      ),
      // Sent twice, it arrives as one value, `iframe, document`.
      ['iframe and document', { headers: [['sec-fetch-dest', 'iframe'], ['sec-fetch-dest', 'document']] }],
    ];
    for (const [label, init] of asks) {
      const url = tokenUrl(base, 'a');
      const r = await fetch(url, init);
      expect(r.status, label).toBe(200);
      expect(await r.text(), label).toBe(wrapperHtml(tokenOf(url)));
      expect(r.headers.get('content-security-policy'), label).toMatch(/; frame-ancestors 'none'$/);
    }
    expect(prepare).not.toHaveBeenCalled();
  });

  it('a frame gets the page, and the page may be framed by the wrapper', async () => {
    const base = await start();
    put('a', { bytes: enc('<!doctype html><title>t</title><p>x</p>') });
    const r = await fetch(tokenUrl(base, 'a'), AS_FRAME);
    expect(r.status).toBe(200);
    // `'self'` after the app's origins: the wrapper page is this origin's.
    expect(r.headers.get('content-security-policy')).toBe(HTML_CSP);
    expect(r.headers.get('vary')).toBe('Sec-Fetch-Dest');
    expect(await r.text()).toMatch(GUARD_FIRST_IN_HEAD);
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('a tab on a page the transform refuses is still the wrapper; the frame gets the 422', async () => {
    const preparer = refusing('worker_crashed');
    const base = await start({ htmlPreparer: preparer });
    put('a', { bytes: enc('<!doctype html><p>x</p>') });
    const url = tokenUrl(base, 'a');

    const tab = await fetch(url, AS_TAB);
    expect(tab.status).toBe(200);
    expect(await tab.text()).toBe(wrapperHtml(tokenOf(url)));
    expect(preparer.asked).toBe(0);
    // Only the wrapper's own debug line: no refusal, no fault.
    expect(lines.map((l) => (JSON.parse(l) as string[])[1])).toEqual(['artifacts_content_origin_wrapper']);
    lines = [];

    const frame = await fetch(url, AS_FRAME);
    expect(frame.status).toBe(422);
    expect(await frame.text()).toBe(HTML_REFUSED_BODY);
    expect(frame.headers.get('content-security-policy')).toBe(DOWNLOAD_CSP);
    expect(frame.headers.get('vary')).toBe('Sec-Fetch-Dest');
    expect(preparer.asked).toBe(1);
    expect(lines).toHaveLength(1);
  });

  it('a bad token or a missing page is the same 404 for a tab', async () => {
    const base = await start();
    for (const url of [`${base}/v/garbage`, tokenUrl(base, 'nobody-home')]) {
      const r = await fetch(url, AS_TAB);
      expect(r.status, url).toBe(404);
      expect(await r.text(), url).toBe('not found');
      expect(r.headers.get('content-security-policy'), url).toBeNull();
    }
    expect(lines).toEqual([]);
  });

  it('images are what they were, and an HTML download is its guard-page copy, never the wrapper, whoever asks', async () => {
    const base = await start();
    const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    const HTML = '<!doctype html><p>x</p>';
    put('svg', { bytes: enc(SVG), mediaType: 'image/svg+xml', preview: 'image', filename: 'a.svg' });
    put('html', { bytes: enc(HTML), contentKey: 'sha-whoever' });
    const copies = new Set<string>();
    for (const [label, init] of [
      ['document', AS_TAB],
      ['iframe', AS_FRAME],
      ['image', { headers: { 'sec-fetch-dest': 'image' } }],
      ['no Sec-Fetch-Dest', {}],
    ] as Array<[string, RequestInit]>) {
      const img = await fetch(tokenUrl(base, 'svg'), init);
      expect(img.status, label).toBe(200);
      expect(img.headers.get('content-type'), label).toBe('image/svg+xml');
      expect(img.headers.get('content-security-policy'), label).toBe(IMAGE_CSP);
      expect(await img.text(), label).toBe(SVG);

      const dl = await fetch(tokenUrl(base, 'html', 'download'), init);
      expect(dl.status, label).toBe(200);
      expect(dl.headers.get('content-type'), label).toBe('application/octet-stream');
      expect(dl.headers.get('content-security-policy'), label).toBe(DOWNLOAD_CSP);
      expect(dl.headers.get('vary'), label).toBeNull();
      const body = new Uint8Array(await dl.arrayBuffer());
      expect(expectDownloadCopy(body), label).toContain('<p>x</p>');
      copies.add(Buffer.from(body).toString('base64'));
    }
    // The same copy for every kind of request, prepared once (the download form, cached under the page's key).
    expect(copies.size).toBe(1);
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it("a themed view's wrapper frames the same token", async () => {
    const base = await start();
    put('a', { bytes: enc('<!doctype html><html><head><title>t</title></head><body>hi</body></html>') });
    const token = signViewToken(key, {
      artifactId: 'a',
      version: 1,
      purpose: 'view',
      linkBinding: null,
      expiresAt: Math.floor(Date.now() / 1000) + 60,
      theme: 'dark',
    });
    const tab = await (await fetch(`${base}/v/${token}`, AS_TAB)).text();
    const src = /<iframe src="([^"]*)"/.exec(tab)?.[1];
    expect(src).toBe(`/v/${token}?frame`);
    expect(tab).not.toContain('color-scheme');
    // What the wrapper's frame asks for, as its frame asks: the page, in the look the token names.
    const framed = await fetch(`${base}${src}`, AS_FRAME);
    expect(framed.status).toBe(200);
    expect(await framed.text()).toContain('color-scheme:dark');
  });

  it('the wrapper names the configured origin, never the request Host', async () => {
    const base = await start();
    put('a', { bytes: enc('<!doctype html><p>x</p>') });
    const url = tokenUrl(base, 'a');
    const got = await rawGet(url, { host: 'evil.example', 'sec-fetch-dest': 'document' });
    expect(got.status).toBe(200);
    expect(got.headers['content-security-policy']).toBe(wrapperCsp(base, tokenOf(url)));
    expect(got.body).toBe(wrapperHtml(tokenOf(url)));
    expect(JSON.stringify(got.headers) + got.body).not.toContain('evil.example');
  });

  it('with a public origin, the wrapper frames the page under that origin, not under the address it listens on', async () => {
    const port = await freePort();
    const pub = 'https://content.example';
    expect(await start({ port, publicOrigin: `${pub}/` })).toBe(pub);
    put('a', { bytes: enc('<!doctype html><p>x</p>') });
    const token = tokenOf(tokenUrl(pub, 'a'));
    const got = await rawGet(`http://127.0.0.1:${port}/v/${token}`, { 'sec-fetch-dest': 'document' });
    expect(got.status).toBe(200);
    expect(got.headers['content-security-policy']).toBe(wrapperCsp(pub, token));
  });

  describe('what the origin logs about the wrapper', () => {
    const logged = (): Array<[string, string, Record<string, unknown>]> =>
      lines.map((l) => JSON.parse(l) as [string, string, Record<string, unknown>]);

    it('warns once at startup when the public origin is plain http on a name a browser will not send Sec-Fetch-Dest to', async () => {
      await start({ publicOrigin: 'http://content.example' });
      expect(logged()).toEqual([
        ['warn', 'artifacts_content_origin_insecure_public_origin', { origin: 'http://content.example' }],
      ]);
    });

    it('stays quiet for a secure or loopback origin', async () => {
      // (An IPv6 literal is not a publicOrigin the origin accepts, so `[::1]` has no case here.)
      for (const publicOrigin of [undefined, 'https://content.example', 'http://localhost:9191', 'http://127.0.0.1:9191', 'http://content.localhost:9191']) {
        lines = [];
        await start(publicOrigin === undefined ? {} : { publicOrigin });
        expect(logged(), String(publicOrigin)).toEqual([]);
      }
    });

    it('says which kind of request got the wrapper, and nothing of the token or the raw header', async () => {
      const base = await start();
      put('a', { bytes: enc('<!doctype html><p>x</p>') });
      const url = tokenUrl(base, 'a');
      await fetch(url, {});
      await fetch(url, AS_TAB);
      await fetch(url, { headers: { 'sec-fetch-dest': 'image' } });
      await fetch(url, { headers: { 'sec-fetch-dest': 'SECRET-HEADER-VALUE' } });
      const got = logged();
      expect(got.map(([, m, f]) => [m, f])).toEqual([
        ['artifacts_content_origin_wrapper', { dest: 'absent' }],
        ['artifacts_content_origin_wrapper', { dest: 'document' }],
        ['artifacts_content_origin_wrapper', { dest: 'other' }],
        ['artifacts_content_origin_wrapper', { dest: 'other' }],
      ]);
      expect(got.every(([level]) => level === 'debug')).toBe(true);
      expect(lines.join('\n')).not.toContain(tokenOf(url));
      expect(lines.join('\n')).not.toContain('SECRET-HEADER-VALUE');
      // A frame is not a wrapper: nothing logged for it.
      lines = [];
      await fetch(url, AS_FRAME);
      expect(logged()).toEqual([]);
    });
  });

  it('topLevelWrapper refuses a token with anything but [A-Za-z0-9._-] in it', () => {
    for (const token of ['a"b', "a'b", 'a;b', 'a b', 'a<b', 'a,b', 'a/b', 'a?b', 'ab\n', '']) {
      expect(() => topLevelWrapper('https://content.example', token), JSON.stringify(token)).toThrow(
        'content origin: a view token with unexpected characters reached the wrapper page',
      );
    }
    expect(topLevelWrapper('https://content.example', 'v1.abc.def')).toEqual({
      csp: "default-src 'none'; style-src 'unsafe-inline'; frame-src https://content.example/v/v1.abc.def; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      html:
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<title>Artifact</title><style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style>' +
        '</head><body><iframe src="/v/v1.abc.def?frame" sandbox="allow-scripts allow-downloads" ' +
        "allow=\"camera 'none'; microphone 'none'; display-capture 'none'; geolocation 'none'\" " +
        'referrerpolicy="no-referrer" title="Artifact"></iframe></body></html>',
    });
  });
});

describe('content origin: a connection Node gives up on before it sends a request (TASK-1085)', () => {
  // A browser opens connections before it has anything to send. Measured (TASK-1085): Chromium 147 in a regular profile
  // keeps a spare one open to this origin, and it never carries a request. Node's check (every 30 s) ends a connection
  // whose headers are not in after 10 s, and the origin used to tell it 400. Chromium then sent the next page load down
  // that socket, read the 400 waiting there, and the viewer saw "bad request" (4 of 6 runs of the hostile suite's
  // resource-hint family). A 408 is what Chromium retries on a fresh connection (measured too), and it is Node's own answer.
  const BASE = { 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' };
  const TIMED_OUT = {
    status: 'HTTP/1.1 408 Request Timeout',
    headers: { ...BASE, 'content-type': 'text/plain; charset=utf-8', 'content-length': '15', connection: 'close' },
    body: 'request timeout',
  };
  const BAD_REQUEST = {
    status: 'HTTP/1.1 400 Bad Request',
    headers: { ...BASE, 'content-type': 'text/plain; charset=utf-8', 'content-length': '11', connection: 'close' },
    body: 'bad request',
  };

  /** A raw HTTP/1.1 answer, read apart: its status line, its headers by lowercase name, its body. */
  function readApart(raw: string): { status: string; headers: Record<string, string>; body: string } {
    const end = raw.indexOf('\r\n\r\n');
    const [status = '', ...fields] = (end === -1 ? raw : raw.slice(0, end)).split('\r\n');
    const headers = Object.fromEntries(fields.map((l) => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]));
    return { status, headers, body: end === -1 ? '' : raw.slice(end + 4) };
  }

  /** Opens a connection to the origin, sends `bytes` (or nothing at all), and resolves with all it is sent once it closes. */
  function rawConnection(base: string, bytes: string): Promise<string> {
    const u = new URL(base);
    return new Promise((resolve, reject) => {
      const sock = connect(Number(u.port), u.hostname, () => {
        if (bytes !== '') sock.write(bytes);
      });
      let got = '';
      sock.setEncoding('latin1');
      sock.on('data', (d: string) => (got += d));
      sock.on('close', () => resolve(got));
      sock.on('error', reject);
    });
  }

  it('a header timeout is answered 408 and anything else 400, each with the base headers and connection: close', () => {
    expect(readApart(clientErrorResponse('ERR_HTTP_REQUEST_TIMEOUT'))).toEqual(TIMED_OUT);
    for (const code of ['HPE_INVALID_METHOD', 'HPE_HEADER_OVERFLOW', 'HPE_INVALID_HEADER_TOKEN', 'ERR_HTTP_REQUEST_TIMEOUTX', undefined]) {
      expect(readApart(clientErrorResponse(code)), String(code)).toEqual(BAD_REQUEST);
    }
  });

  it('a connection that sends nothing, or half a request line, is told 408 at the real bounds, then closed', async () => {
    // The origin's own bounds, not shortened ones: Node looks every 30 s, so this waits about that long (the package's
    // testTimeout is 60 s). Both connections are open by the first check, and both are older than 10 s by then.
    const base = await start();
    const [idle, halfALine] = await Promise.all([rawConnection(base, ''), rawConnection(base, 'GET /v/x HTTP/1.1\r\n')]);
    expect(readApart(idle), 'a connection that sent nothing').toEqual(TIMED_OUT);
    expect(readApart(halfALine), 'half a request line').toEqual(TIMED_OUT);
    // Nothing is logged: what Node failed to parse can quote the client's bytes.
    expect(lines).toEqual([]);
  });
});
