import { describe, expect, it } from 'vitest';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { FRAME_GUARD_SOURCE, prepareArtifactHtml, type HtmlPreparer, type PreparedPage } from '@ax/frame-guard';
import {
  DOWNLOAD_PAGE_CSP,
  DOWNLOAD_PAGE_LINKS_SCRIPT,
  DOWNLOAD_PAGE_PREFIX,
  MAX_HTML_TRANSFORM_BYTES,
  createHtmlPages,
  downloadCopy,
  downloadPage,
  escapeAttr,
  escapeAttrBytes,
} from '../artifacts/content-origin.js';
// The transform's own hostile corpus, loaded as the WebRTC hostile suite loads it.
import { HOSTILE_VECTORS } from '../../../frame-guard/src/__tests__/prepare-html-corpus.js';
import { scriptAttributesOf } from './download-copy-reader.js';

// An artifact page's download copy (TASK-1287): one file whose outer document has a strict CSP in a meta tag and no
// script, and holds the prepared page in a sandboxed srcdoc frame. Agent-written bytes are escaped into a document
// that is NOT sandboxed and allows inline script, so these tests read both documents with a real HTML parser (parse5,
// the parser the transform itself uses), not with patterns. No Postgres, no HTTP: the builder, the page memory's
// download form, and its refusals. The `/d/` route is tested in artifacts-content-origin-html.test.ts, and the copy
// opened from disk in a real browser in artifacts-download-hostile.browser.test.ts.

type Doc = DefaultTreeAdapterMap['document'];
type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

/** The policy, written out by hand: the hosted page's less every 'self', frame-ancestors and sandbox, plus base-uri 'none'. */
const POLICY =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'";
/**
 * What goes before the page, ahead of the transform, written out by hand: the doctype, the policy, prefetch off, and
 * the script that answers in-page links (its behavior is the browser suite's to show).
 */
const PREFIX =
  '<!DOCTYPE html>' +
  `<meta http-equiv="Content-Security-Policy" content="${POLICY}">` +
  '<meta http-equiv="x-dns-prefetch-control" content="off">' +
  `<script>${DOWNLOAD_PAGE_LINKS_SCRIPT}</script>`;
/** The app's sandbox and `allow`, and the wrapper's one style block, as the TASK-1084 wrapper test writes them. */
const FRAME_SANDBOX = 'allow-scripts allow-downloads';
const FRAME_ALLOW = "camera 'none'; microphone 'none'; display-capture 'none'; geolocation 'none'";
const FRAME_CSS = 'html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}';

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
/** UTF-8 that must be valid: a copy is served as UTF-8, so a byte that is not would be a bug of its own. */
const fromUtf8 = (b: Uint8Array): string => new TextDecoder('utf-8', { fatal: true }).decode(b);

/** The transform in this thread, behind the preparer's interface, with a minute of CPU (as the HTML suite's `inThread`). */
const inThread: HtmlPreparer = {
  prepare: async (html) => {
    const result = prepareArtifactHtml(html, { budgetMs: 60_000 });
    return result.ok ? { ok: true, bytes: utf8(result.html) } : result;
  },
  close: async () => undefined,
};

/** A preparer that writes down every page it is handed, then answers as `answer` does (the transform, by default). */
function recording(answer: (html: string) => Promise<PreparedPage> = inThread.prepare): HtmlPreparer & { inputs: string[] } {
  const p = {
    inputs: [] as string[],
    prepare: async (html: string): Promise<PreparedPage> => {
      p.inputs.push(html);
      return answer(html);
    },
    close: async () => undefined,
  };
  return p;
}

/** Every element under `node` in document order, the content of each `<template>` included. */
function elements(node: Node): Element[] {
  const out: Element[] = [];
  const visit = (n: Node): void => {
    if ('tagName' in n) out.push(n);
    if ('childNodes' in n) for (const child of n.childNodes) visit(child);
    if ('content' in n) visit(n.content);
  };
  visit(node);
  return out;
}

const childElements = (parent: Doc | Element): Element[] => parent.childNodes.filter((c): c is Element => 'tagName' in c);
const attr = (el: Element, name: string): string | undefined => el.attrs.find((a) => a.name === name)?.value;
const textOf = (el: Element): string => el.childNodes.map((c) => (c.nodeName === '#text' && 'value' in c ? c.value : '')).join('');
/** An element as [tag, its attributes, its text], to compare with a literal. */
const shape = (el: Element | undefined): unknown =>
  el === undefined ? undefined : [el.tagName, Object.fromEntries(el.attrs.map((a) => [a.name, a.value])), textOf(el)];

function part(doc: Doc, tag: 'head' | 'body'): Element {
  const html = childElements(doc).find((e) => e.tagName === 'html');
  const found = html === undefined ? undefined : childElements(html).find((e) => e.tagName === tag);
  if (found === undefined) throw new Error(`no <${tag}>`);
  return found;
}

/**
 * A copy read as a browser reads it: the outer document, its one frame (checked: exactly one iframe, and no script,
 * event handler or `javascript:` URL, anywhere in the outer tree), the frame's srcdoc as the attribute decodes, and
 * that srcdoc read as a document.
 */
function readCopy(bytes: Uint8Array): { outer: Doc; frame: Element; srcdoc: string; inner: Doc } {
  const outer = parse(fromUtf8(bytes));
  const all = elements(outer);
  expect(all.filter((e) => e.tagName === 'script')).toHaveLength(0);
  expect(scriptAttributesOf(all), 'an event handler or javascript: URL in the outer document').toEqual([]);
  const frames = all.filter((e) => e.tagName === 'iframe');
  expect(frames).toHaveLength(1);
  const frame = frames[0]!;
  const srcdoc = attr(frame, 'srcdoc');
  if (srcdoc === undefined) throw new Error('the frame has no srcdoc');
  return { outer, frame, srcdoc, inner: parse(srcdoc) };
}

/** A page's download copy, through a memory of its own on the in-thread transform. */
async function copyOf(page: string | Uint8Array, filename = 'page.html'): Promise<Uint8Array> {
  const pages = createHtmlPages({ preparer: inThread });
  try {
    const copy = await downloadCopy(pages, { bytes: typeof page === 'string' ? utf8(page) : page, filename });
    if (!copy.ok) throw new Error(`the copy was refused: ${copy.refusal}`);
    return copy.bytes;
  } finally {
    await pages.close();
  }
}

const ORDINARY =
  '<!doctype html><html><head><meta charset="utf-8"><title>Q3</title><style>td{padding:4px}</style></head>' +
  '<body><table><tr><th>Region</th><th>Pipeline</th></tr><tr><td>EMEA</td><td>1&amp;2</td></tr></table>' +
  '<canvas id="c" width="40" height="20"></canvas><script>document.getElementById("c").getContext("2d").fillRect(0,0,8,8);</script>' +
  '</body></html>';

describe('download copy: the outer document', () => {
  it('a doctype in no-quirks mode; charset, the policy, viewport, the filename as title and the style, in that order; one frame; no script', () => {
    const prepared = prepareArtifactHtml(PREFIX + ORDINARY, { budgetMs: 60_000 });
    if (!prepared.ok) throw new Error(prepared.reason);
    const bytes = downloadPage(utf8(prepared.html), 'Q3 report.html');
    const outer = parse(fromUtf8(bytes));

    expect(outer.mode).toBe('no-quirks');
    const doctype = outer.childNodes[0];
    expect(doctype?.nodeName).toBe('#documentType');
    expect(doctype !== undefined && 'name' in doctype ? doctype.name : undefined).toBe('html');

    expect(DOWNLOAD_PAGE_CSP).toBe(POLICY);
    expect(childElements(part(outer, 'head')).map(shape)).toEqual([
      ['meta', { charset: 'utf-8' }, ''],
      ['meta', { 'http-equiv': 'Content-Security-Policy', content: POLICY }, ''],
      ['meta', { name: 'viewport', content: 'width=device-width, initial-scale=1' }, ''],
      ['title', {}, 'Q3 report.html'],
      ['style', {}, FRAME_CSS],
    ]);

    const body = part(outer, 'body');
    expect(body.childNodes).toHaveLength(1);
    const frame = body.childNodes[0] as Element;
    expect(frame.tagName).toBe('iframe');
    expect(frame.attrs.map((a) => a.name).sort()).toEqual(['allow', 'sandbox', 'srcdoc', 'title']);
    expect(attr(frame, 'sandbox')).toBe(FRAME_SANDBOX);
    expect(attr(frame, 'allow')).toBe(FRAME_ALLOW);
    expect(attr(frame, 'title')).toBe('Q3 report.html');
    // The frame holds the prepared page exactly, as the attribute decodes.
    expect(attr(frame, 'srcdoc')).toBe(prepared.html);

    // No script in the outer document, in any form: its policy allows inline script, and it is not sandboxed.
    expect(elements(outer).filter((e) => e.tagName === 'script')).toHaveLength(0);
    expect(scriptAttributesOf(elements(outer)), 'an event handler or javascript: URL in the outer document').toEqual([]);
  });

  it('the check for script in attributes reads a value as the URL parser does, and a name in any case', () => {
    const outer = parse(
      '<!doctype html><html lang="en"><body ONLOAD="0"><a href="  Java\tScript:0">x</a><a href="https://x/javascript:">y</a>' +
        '<p title="javascript is fine in prose">z</p><img src="x" onerror="0">' +
        // The other schemes that can carry script: a data: document (an HTML or SVG one runs) and IE's vbscript:.
        '<object data=" DATA:text/html,<script>0</script>"></object><a href="vb\nScript:0">v</a>' +
        '<p title="a data point is fine in prose">w</p></body></html>',
    );
    expect(scriptAttributesOf(elements(outer))).toEqual([
      '<body onload="0">',
      '<a href="  Java\tScript:0">',
      '<img onerror="0">',
      '<object data=" DATA:text/html,<script>0</script>">',
      '<a href="vb\nScript:0">',
    ]);
  });

  it('declares its charset in the first 1024 bytes (a file on disk has no HTTP charset), whatever the filename', () => {
    const META = '<meta charset="utf-8">';
    for (const filename of ['Q3 report.html', `${'日本語'.repeat(800)}.html`]) {
      const bytes = Buffer.from(downloadPage(utf8('<!DOCTYPE html><p>x</p>'), filename));
      const at = bytes.indexOf(META);
      expect(at, filename.slice(0, 20)).toBeGreaterThanOrEqual(0);
      expect(at + Buffer.byteLength(META), filename.slice(0, 20)).toBeLessThanOrEqual(1024);
    }
  });
});

describe('download copy: the inner document (the frame’s srcdoc)', () => {
  it('no-quirks; the guard first in head, then the policy, then prefetch off, then the in-page links script; then the page, text intact', async () => {
    const { inner } = readCopy(await copyOf(ORDINARY));
    expect(inner.mode).toBe('no-quirks');
    const head = childElements(part(inner, 'head'));
    expect(head[0]?.tagName).toBe('script');
    expect(textOf(head[0]!).startsWith(FRAME_GUARD_SOURCE)).toBe(true);
    expect(shape(head[1])).toEqual(['meta', { 'http-equiv': 'Content-Security-Policy', content: POLICY }, '']);
    expect(shape(head[2])).toEqual(['meta', { 'http-equiv': 'x-dns-prefetch-control', content: 'off' }, '']);
    // The links script, exactly as written: a plain inline script, after the policy that governs it.
    expect(shape(head[3])).toEqual(['script', {}, DOWNLOAD_PAGE_LINKS_SCRIPT]);
    // ...and only then the page's own head.
    expect(head.slice(4).map((e) => e.tagName)).toEqual(['meta', 'title', 'style']);
    expect(textOf(head[5]!)).toBe('Q3');
    const cells = elements(part(inner, 'body')).filter((e) => e.tagName === 'td').map(textOf);
    expect(cells).toEqual(['EMEA', '1&2']);
  });

  it('the policy and the prefix are what they say: no character the attributes they go into would need escaped', () => {
    expect(DOWNLOAD_PAGE_PREFIX).toBe(PREFIX);
    for (const c of ['"', '&', '<', '>']) expect(DOWNLOAD_PAGE_CSP, c).not.toContain(c);
  });

  it('the in-page links script has no `<` (so the HTML parser reads it exactly as written, never as markup), nor `"`, `&` or `>`', () => {
    expect(DOWNLOAD_PAGE_LINKS_SCRIPT.length).toBeGreaterThan(0);
    for (const c of ['<', '"', '&', '>']) expect(DOWNLOAD_PAGE_LINKS_SCRIPT, c).not.toContain(c);
  });
});

describe('download copy: the frame holds exactly the prepared page (round trip)', () => {
  const CORPUS: Array<[string, string]> = [
    ['an ordinary page', ORDINARY],
    ['the four specials and character references in text', '<p>"quoted" &amp; &quot; a&b &lt;tag&gt; < > 1<2 && 3>2</p>'],
    ['emoji and CJK', '<!doctype html><p>héllo 日本語 😀 𝒳    </p>'],
    ['a 50,000-character line', `<p title="${'&quot;'.repeat(100)}">${('&"<>' + 'x'.repeat(46)).repeat(1000)}</p>`],
    ...HOSTILE_VECTORS.map((v): [string, string] => [`hostile: ${v.name}`, v.html]),
  ];

  it.each(CORPUS)('%s', async (_name, page) => {
    const expected = prepareArtifactHtml(PREFIX + page, { budgetMs: 60_000 });
    // Every page here is one the transform takes with the prefix in front (measured for the hostile corpus).
    expect(expected.ok ? 'ok' : expected.reason).toBe('ok');
    const { srcdoc } = readCopy(await copyOf(page));
    expect(srcdoc).toBe(expected.ok ? expected.html : undefined);
  });
});

describe('download copy: nothing the agent writes gets out of the frame', () => {
  const BREAKOUT = '"></iframe><script>parent.x=1</script>';

  it.each([
    ['in text', `<p>${BREAKOUT}</p>`],
    ['in an attribute value', `<p title='${BREAKOUT}'>x</p>`],
    ['in a comment', `<!-- ${BREAKOUT} -->`],
  ])('a page with a frame breakout %s: the outer tree has one iframe, no script, and the title it was given', async (_where, page) => {
    const { outer, srcdoc } = readCopy(await copyOf(page, 'report.html'));
    expect(textOf(childElements(part(outer, 'head')).find((e) => e.tagName === 'title')!)).toBe('report.html');
    // What the page wrote is in the frame, where it belongs.
    expect(srcdoc).toContain('parent.x=1');
  });

  it('a filename with a breakout in it is text: the title and the frame title are the filename, and the head is the same five elements', async () => {
    const filename = 'a"></title><script>x()</script>&amp;.html';
    const { outer, frame } = readCopy(await copyOf('<p>x</p>', filename));
    const head = childElements(part(outer, 'head'));
    expect(head.map((e) => e.tagName)).toEqual(['meta', 'meta', 'meta', 'title', 'style']);
    expect(textOf(head[3]!)).toBe(filename);
    expect(attr(frame, 'title')).toBe(filename);
    expect(childElements(part(outer, 'body'))).toEqual([frame]);
  });
});

describe('download copy: escaping bytes', () => {
  it('escapeAttr is the four characters, by hand', () => {
    expect(escapeAttr('a&b"c<d>e')).toBe('a&amp;b&quot;c&lt;d&gt;e');
    expect(escapeAttr('&amp;')).toBe('&amp;amp;');
    expect(escapeAttr('日本 😀')).toBe('日本 😀');
  });

  it('escapeAttrBytes is escapeAttr on UTF-8 bytes: 2,000 random strings of ASCII, the four specials and wide characters', () => {
    // Seeded (mulberry32), so a failure names its string and comes back the same way.
    let seed = 0x1287;
    const random = (n: number): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * n | 0;
    };
    const ascii = Array.from({ length: 0x7f - 0x20 }, (_, i) => String.fromCharCode(0x20 + i));
    const SPECIALS = ['&', '"', '<', '>'];
    const WIDE = ['é', 'ß', ' ', '日', '本', ' ', '﻿', '😀', '𝒳'];
    const alphabet = [...ascii, '\t', '\n', ...SPECIALS, ...SPECIALS, ...SPECIALS, ...WIDE, ...WIDE];
    for (let i = 0; i < 2000; i++) {
      let s = '';
      const length = random(80);
      for (let j = 0; j < length; j++) s += alphabet[random(alphabet.length)];
      const got = Buffer.from(escapeAttrBytes(utf8(s)));
      expect(got.equals(Buffer.from(utf8(escapeAttr(s)))), JSON.stringify(s)).toBe(true);
    }
  });
});

describe('download copy: the frame reads the page as a srcdoc is read', () => {
  // A srcdoc document is always in no-quirks mode, whatever doctype the page has. In quirks mode a <table> goes
  // inside an open <p>; in no-quirks mode it closes it. The tree the transform checks must be the one the browser builds.
  it.each([
    ['no doctype', '<p><table><tr><td>cell</td></tr></table>'],
    ['an HTML 4.01 Transitional doctype', '<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN"><p><table><tr><td>cell</td></tr></table>'],
  ])('a page with %s, which is quirks mode on its own, is framed in no-quirks mode', async (_name, page) => {
    expect(parse(page).mode).toBe('quirks');
    const { srcdoc, inner } = readCopy(await copyOf(page));
    expect(inner.mode).toBe('no-quirks');
    const table = elements(inner).find((e) => e.tagName === 'table');
    expect(table?.parentNode !== null && table?.parentNode !== undefined && 'tagName' in table.parentNode ? table.parentNode.tagName : undefined).toBe('body');
    // One doctype, the prefix's: the page's own fell in <head>, where it is ignored.
    expect(srcdoc.startsWith('<!DOCTYPE html><html><head><script>')).toBe(true);
    expect(srcdoc).not.toContain('4.01');
  });

  it('a UTF-16LE page with a byte order mark is framed as its text', async () => {
    const PAGE = '<!doctype html><title>t</title><p>héllo 日本語 😀</p>';
    const { srcdoc } = readCopy(await copyOf(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(PAGE, 'utf16le')])));
    expect(srcdoc).toContain('<p>héllo 日本語 😀</p>');
    expect(srcdoc).not.toContain('\u0000');
    expect(srcdoc).not.toContain('﻿');
  });
});

describe('download copy: the download form in the page memory', () => {
  const PAGE = '<!doctype html><p>x</p>';

  it('a view then a download of the same bytes are two forms: two calls, then neither again', async () => {
    const preparer = recording();
    const pages = createHtmlPages({ preparer });
    const page = { bytes: utf8(PAGE), contentKey: 'sha-forms' };
    const view = await pages.prepare(page, 'view');
    const copy = await downloadCopy(pages, { ...page, filename: 'x.html' });
    expect(preparer.inputs).toHaveLength(2);
    await pages.prepare(page, 'view');
    await downloadCopy(pages, { ...page, filename: 'another name.html' });
    expect(preparer.inputs).toHaveLength(2);
    // Each is its own form: the view has no policy of its own, the copy's frame does.
    expect('html' in view ? view.html.toString('utf8') : view.refusal).not.toContain(POLICY);
    expect(copy.ok ? readCopy(copy.bytes).srcdoc : copy.refusal).toContain(POLICY);
  });

  it('two downloads of the same bytes are one call, whatever the filename', async () => {
    const preparer = recording();
    const pages = createHtmlPages({ preparer });
    const first = await downloadCopy(pages, { bytes: utf8(PAGE), contentKey: 'sha-twice', filename: 'one.html' });
    const second = await downloadCopy(pages, { bytes: utf8(PAGE), contentKey: 'sha-twice', filename: 'two.html' });
    expect(preparer.inputs).toHaveLength(1);
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(readCopy(second.bytes).srcdoc).toBe(readCopy(first.bytes).srcdoc);
      expect(attr(readCopy(second.bytes).frame, 'title')).toBe('two.html');
    }
  });

  it('the download is prepared from the prefix and the page as text; the view from the page as text alone', async () => {
    const TEXT = '<!doctype html><p>héllo</p>';
    // UTF-16 with a byte order mark, so the bytes and the text differ: it is the text that follows the prefix.
    const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(TEXT, 'utf16le')]);
    const preparer = recording();
    const pages = createHtmlPages({ preparer });
    await pages.prepare({ bytes, contentKey: 'sha-inputs' }, 'view');
    await downloadCopy(pages, { bytes, contentKey: 'sha-inputs', filename: 'p.html' });
    expect(preparer.inputs).toEqual([TEXT, PREFIX + TEXT]);
  });

  it('the forms keep their own refusals: a page whose view is refused can still be copied, and the reverse order agrees', async () => {
    // Its doctype can't be written back without changing its quirks mode, so the view refuses it. In the copy that
    // doctype falls in <head> and is ignored (a srcdoc is no-quirks whatever it says), so the copy has no such problem.
    const QUIRKY = '<!DOCTYPE html foo><p>x</p>';
    for (const order of [['view', 'download'], ['download', 'view']] as const) {
      const pages = createHtmlPages({ preparer: inThread });
      const page = { bytes: utf8(QUIRKY), contentKey: 'sha-quirky' };
      const answers: Record<string, string> = {};
      for (const form of order) {
        if (form === 'view') {
          const view = await pages.prepare(page, 'view');
          answers.view = 'refusal' in view ? view.refusal : 'ok';
        } else {
          const copy = await downloadCopy(pages, { ...page, filename: 'q.html' });
          answers.download = copy.ok ? 'ok' : copy.refusal;
        }
      }
      expect(answers, order.join(' then ')).toEqual({ view: 'quirks', download: 'ok' });
    }
  });

  it('the size cap is on the stored page, not on the prefix and the page: a page at the cap is handed to the preparer', async () => {
    const preparer = recording(async () => ({ ok: false, reason: 'busy' }));
    const pages = createHtmlPages({ preparer });
    const atCap = new Uint8Array(MAX_HTML_TRANSFORM_BYTES).fill(0x61);
    expect(await downloadCopy(pages, { bytes: atCap, contentKey: 'sha-cap', filename: 'a.html' })).toEqual({
      ok: false,
      refusal: 'busy',
      kind: 'moment',
    });
    expect(preparer.inputs.map((i) => i.length)).toEqual([PREFIX.length + MAX_HTML_TRANSFORM_BYTES]);
  });
});

describe('download copy: refusals', () => {
  // Written out by hand: a reason remembered at all, for good or for a minute, is the page's ('page'): asking again
  // while it is remembered gets the same answer, so waiting on it is no use. Only the reasons about the moment, which
  // are never remembered (the host busy, a worker that can't be started), are 'moment': asking again may work.
  const KINDS: Array<[string, 'page' | 'moment']> = [
    ['too_many_nodes', 'page'],
    ['too_much_work', 'page'],
    ['too_slow', 'page'],
    ['output_too_large', 'page'],
    ['nul', 'page'],
    ['cr_entity', 'page'],
    ['too_deep', 'page'],
    ['too_many_attrs', 'page'],
    ['plaintext', 'page'],
    ['quirks', 'page'],
    ['no_fixpoint', 'page'],
    ['parse_error', 'page'],
    ['worker_timeout', 'page'],
    ['worker_oom', 'page'],
    ['worker_crashed', 'page'],
    ['busy', 'moment'],
    ['worker_failed', 'moment'],
  ];

  it.each(KINDS)('a page the preparer refuses as %s is refused as the %s’s', async (code, kind) => {
    const pages = createHtmlPages({ preparer: recording(async () => ({ ok: false, reason: code }) as PreparedPage) });
    expect(await downloadCopy(pages, { bytes: utf8('<p>x</p>'), filename: 'x.html' })).toEqual({ ok: false, refusal: code, kind });
  });

  it('a page over MAX_HTML_TRANSFORM_BYTES is html_too_large, the page’s, and never reaches the preparer', async () => {
    const preparer = recording();
    const pages = createHtmlPages({ preparer });
    const over = new Uint8Array(MAX_HTML_TRANSFORM_BYTES + 1).fill(0x61);
    expect(await downloadCopy(pages, { bytes: over, contentKey: 'sha-over', filename: 'big.html' })).toEqual({
      ok: false,
      refusal: 'html_too_large',
      kind: 'page',
    });
    expect(preparer.inputs).toHaveLength(0);
  });

  it('a download refused for good is remembered: the same bytes again do not reach the preparer', async () => {
    const preparer = recording(async () => ({ ok: false, reason: 'plaintext' }));
    const pages = createHtmlPages({ preparer });
    const page = { bytes: utf8('<plaintext>x'), contentKey: 'sha-bad', filename: 'bad.html' };
    expect(await downloadCopy(pages, page)).toEqual({ ok: false, refusal: 'plaintext', kind: 'page' });
    expect(await downloadCopy(pages, page)).toEqual({ ok: false, refusal: 'plaintext', kind: 'page' });
    expect(preparer.inputs).toHaveLength(1);
  });

  it('busy is not remembered: the next download of the same bytes tries again, and gets its copy', async () => {
    const answers: PreparedPage[] = [{ ok: false, reason: 'busy' }];
    const preparer = recording(async (html) => answers.shift() ?? (await inThread.prepare(html)));
    const pages = createHtmlPages({ preparer });
    const page = { bytes: utf8('<p>x</p>'), contentKey: 'sha-busy', filename: 'x.html' };
    expect(await downloadCopy(pages, page)).toEqual({ ok: false, refusal: 'busy', kind: 'moment' });
    const again = await downloadCopy(pages, page);
    expect(again.ok ? readCopy(again.bytes).srcdoc : again.refusal).toContain('<p>x</p>');
    expect(preparer.inputs).toHaveLength(2);
  });
});
