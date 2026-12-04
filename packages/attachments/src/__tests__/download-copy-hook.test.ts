import { afterAll, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { HookBus, PluginError, makeAgentContext, type AgentContext, type Logger } from '@ax/core';
import { prepareArtifactHtml, type HtmlPreparer } from '@ax/frame-guard';
import {
  MAX_HTML_TRANSFORM_BYTES,
  createHtmlPages,
  downloadCopy,
  type DownloadCopy,
} from '../artifacts/content-origin.js';
import { registerDownloadCopyHook } from '../download-copy.js';
import type { DownloadCopyOutput } from '../types.js';
import { expectDownloadCopy } from './download-copy-reader.js';

// `attachments:download-copy` (TASK-1300): the guard-page copy of a web page whose bytes the caller already holds (a
// file from the Files tab, a chat chip's file, a `/api/files` download), made on the plugin's one page memory. The
// bytes are untrusted (an agent's HTML, a person's upload), and so is the name. So the hook checks both before any
// work, refuses a page over 4 MiB before it is even hashed, keys the page by its own hash and never by one the caller
// sends, never hands the bytes back on any failure, and logs codes only. The plugin's own memory, worker and all, is
// plugin.test.ts's; the copy opened from disk in a real browser is artifacts-download-hostile.browser.test.ts's.

// Every hash taken through node:crypto is counted, so "refused before it is hashed" is something a test can see.
const hashing = vi.hoisted(() => ({ calls: 0 }));
vi.mock('node:crypto', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:crypto')>();
  const counted = ((...args: Parameters<typeof real.createHash>) => {
    hashing.calls += 1;
    return real.createHash(...args);
  }) as typeof real.createHash;
  return { ...real, createHash: counted };
});

/** The hook's name, written out: channel-web calls it by this literal (it imports nothing of this plugin, I2). */
const HOOK = 'attachments:download-copy';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const sha256hex = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

type AskedPage = { bytes: Uint8Array; contentKey: string; filename: string };

/** A ctx whose logger writes down every line; `warned` is the warns and errors, as `{ event, fields }`. */
function recordingCtx(): {
  ctx: AgentContext;
  logged: Array<{ level: string; event: string; fields: unknown }>;
  warned: () => Array<{ event: string; fields: unknown }>;
} {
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
  const warned = () =>
    logged.filter((l) => l.level === 'warn' || l.level === 'error').map(({ event, fields }) => ({ event, fields }));
  return { ctx, logged, warned };
}

/**
 * A bus with the hook registered over a `downloadCopy` that answers as `answer` does. `asked` is every page the hook
 * handed on. No stall warnings: these tests hold the log to exact lines.
 */
function hookOver(answer: (page: AskedPage) => Promise<DownloadCopy>): {
  asked: AskedPage[];
  call: (ctx: AgentContext, input: unknown) => Promise<DownloadCopyOutput>;
} {
  const asked: AskedPage[] = [];
  const bus = new HookBus({ stallWarnMs: Infinity });
  registerDownloadCopyHook(bus, '@ax/attachments', {
    downloadCopy: async (page) => {
      asked.push(page);
      return answer(page);
    },
  });
  return { asked, call: (ctx, input) => bus.call<unknown, DownloadCopyOutput>(HOOK, ctx, input) };
}

/** What a call threw: it must throw. */
async function thrown(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error('expected the call to throw');
}

describe('attachments:download-copy', () => {
  it('hands back downloadCopy’s bytes, keyed by the sha256 of the bytes it was given', async () => {
    const PAGE = enc('<!doctype html><title>Q3</title><p>EMEA</p>');
    const COPY = Buffer.from('<!doctype html><title>the copy</title>');
    const { asked, call } = hookOver(async () => ({ ok: true, bytes: COPY }));
    const { ctx, warned } = recordingCtx();

    const out = await call(ctx, { bytes: PAGE, filename: 'Q3 report.html' });
    expect(asked).toEqual([{ bytes: PAGE, contentKey: sha256hex(PAGE), filename: 'Q3 report.html' }]);
    expect(Buffer.from(out.bytes).equals(COPY)).toBe(true);
    // A copy that is made is no warn.
    expect(warned()).toEqual([]);
  });

  it('never takes the content key from the caller: one sent along is ignored, and the key is the hook’s own hash', async () => {
    // A caller's key would let one page's copy, or its refusal, answer for other bytes: a cache poisoned across people.
    const PAGE = enc('<p>mine</p>');
    const OTHER = enc('<p>someone else’s</p>');
    const { asked, call } = hookOver(async () => ({ ok: true, bytes: Buffer.from('copy') }));
    const { ctx } = recordingCtx();

    await call(ctx, { bytes: PAGE, filename: 'a.html', contentKey: sha256hex(OTHER) });
    expect(asked.map((p) => p.contentKey)).toEqual([sha256hex(PAGE)]);
  });

  it('refuses a page over MAX_HTML_TRANSFORM_BYTES before hashing or preparing it, logged html_too_large; the cap is inclusive', async () => {
    const { asked, call } = hookOver(async () => ({ ok: true, bytes: Buffer.from('copy') }));
    const { ctx, warned } = recordingCtx();

    const over = new Uint8Array(MAX_HTML_TRANSFORM_BYTES + 1);
    const hashesBefore = hashing.calls;
    const err = await thrown(call(ctx, { bytes: over, filename: 'big.html' }));
    expect(err).toBeInstanceOf(PluginError);
    expect(err).toMatchObject({ code: 'refused', plugin: '@ax/attachments', hookName: HOOK });
    expect(hashing.calls, 'a page over the cap is not hashed').toBe(hashesBefore);
    expect(asked).toEqual([]);
    expect(warned()).toEqual([
      { event: 'attachments_download_copy_refused', fields: { code: 'html_too_large', kind: 'page' } },
    ]);

    // Exactly the cap is asked for, and hashed once: the count above can see a hash.
    const atCap = new Uint8Array(MAX_HTML_TRANSFORM_BYTES);
    const hashesAtCap = hashing.calls;
    await call(ctx, { bytes: atCap, filename: 'cap.html' });
    expect(hashing.calls - hashesAtCap).toBe(1);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.contentKey).toBe(sha256hex(atCap));
  });

  it.each([
    ['plaintext', 'page', 'refused'],
    ['worker_oom', 'page', 'refused'],
    ['busy', 'moment', 'unavailable'],
    ['worker_failed', 'moment', 'unavailable'],
  ] as const)('a %s refusal (kind %s) is %s, logged by its code and kind only', async (refusal, kind, code) => {
    const { call } = hookOver(async () => ({ ok: false, refusal, kind }));
    const { ctx, logged, warned } = recordingCtx();
    const PAGE = enc('<p>the agent’s secret words</p>');

    const err = await thrown(call(ctx, { bytes: PAGE, filename: 'Secret plan.html' }));
    expect(err).toBeInstanceOf(PluginError);
    expect(err).toMatchObject({ code, plugin: '@ax/attachments', hookName: HOOK });
    expect(warned()).toEqual([{ event: 'attachments_download_copy_refused', fields: { code: refusal, kind } }]);
    // Nothing of the page goes with the refusal: not its name, its words or its hash, in the log or the error, and the
    // error holds no bytes of any kind.
    const e = err as PluginError;
    expect(e.cause).toBeUndefined();
    expect(e.diagnosis).toBeUndefined();
    const said = JSON.stringify(logged) + e.message;
    for (const secret of ['Secret plan', 'secret words', sha256hex(PAGE)]) expect(said, secret).not.toContain(secret);
  });

  it('rejects anything but bytes and a 1–1024 character filename as invalid-payload, before any work', async () => {
    const { asked, call } = hookOver(async () => ({ ok: true, bytes: Buffer.from('copy') }));
    const { ctx, logged } = recordingCtx();
    const PAGE = enc('<p>x</p>');
    const bad: Array<[string, unknown]> = [
      ['no payload', undefined],
      ['a null payload', null],
      ['text for bytes', { bytes: 'x', filename: 'a.html' }],
      ['an array for bytes', { bytes: [1, 2], filename: 'a.html' }],
      ['no bytes', { filename: 'a.html' }],
      ['an ArrayBuffer for bytes', { bytes: new ArrayBuffer(2), filename: 'a.html' }],
      ['16-bit words for bytes', { bytes: new Uint16Array(2), filename: 'a.html' }],
      ['an empty filename', { bytes: PAGE, filename: '' }],
      ['a number for a filename', { bytes: PAGE, filename: 7 }],
      ['no filename', { bytes: PAGE }],
      ['a 1025-character filename', { bytes: PAGE, filename: 'a'.repeat(1025) }],
      // The payload is checked before the size: a bad name on a big page is the payload's fault, and nothing is logged.
      ['a bad filename on a page over the cap', { bytes: new Uint8Array(MAX_HTML_TRANSFORM_BYTES + 1), filename: '' }],
    ];
    const hashesBefore = hashing.calls;
    for (const [label, input] of bad) {
      const err = await thrown(call(ctx, input));
      expect(err, label).toBeInstanceOf(PluginError);
      expect(err, label).toMatchObject({ code: 'invalid-payload', plugin: '@ax/attachments', hookName: HOOK });
    }
    expect(asked).toEqual([]);
    expect(hashing.calls).toBe(hashesBefore);
    expect(logged).toEqual([]);

    // The longest name it takes is 1024 characters, and a Buffer (what channel-web holds) is bytes.
    await call(ctx, { bytes: Buffer.from(PAGE), filename: `${'a'.repeat(1019)}.html` });
    expect(asked).toHaveLength(1);
  });

  describe('on a real page memory', () => {
    // The real memory and the real transform, run in this thread (as artifacts-download-copy.test.ts runs it), so a busy
    // machine can't turn a one-line page into a worker deadline.
    const inThread: HtmlPreparer = {
      prepare: async (html) => {
        const result = prepareArtifactHtml(html, { budgetMs: 60_000 });
        return result.ok ? { ok: true, bytes: enc(result.html) } : result;
      },
      close: async () => undefined,
    };
    const pages = createHtmlPages({ preparer: inThread });
    afterAll(() => pages.close());

    const realHook = () => {
      const bus = new HookBus({ stallWarnMs: Infinity });
      registerDownloadCopyHook(bus, '@ax/attachments', { downloadCopy: (p) => downloadCopy(pages, p) });
      return (ctx: AgentContext, input: unknown) => bus.call<unknown, DownloadCopyOutput>(HOOK, ctx, input);
    };

    it('the answer is the guard-page copy and equals downloadCopy for the same page and name', async () => {
      const call = realHook();
      const { ctx } = recordingCtx();
      const bytes = enc('<p id="t">hi</p>');

      const out = await call(ctx, { bytes, filename: 'site.html' });
      expect(expectDownloadCopy(out.bytes)).toContain('<p id="t">hi</p>');
      const direct = await downloadCopy(pages, { bytes, contentKey: sha256hex(bytes), filename: 'site.html' });
      if (!direct.ok) throw new Error(`downloadCopy refused the page: ${direct.refusal}`);
      expect(Buffer.from(out.bytes).equals(direct.bytes)).toBe(true);

      // The name is the caller's, and untrusted: one that tries to end the title is text in the copy, and the copy still
      // has no script outside its frame.
      // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag -- test fixture: a hostile NAME on purpose, and `bytes` is the test's own fixed page; the assertion is that the copy holds it as text
      const named = await call(ctx, { bytes, filename: 'a"></title><script>x()</script>.html' });
      expect(expectDownloadCopy(named.bytes)).toContain('<p id="t">hi</p>');
    });

    it('a page the transform refuses is refused, logged by its code: never the page', async () => {
      const call = realHook();
      const { ctx, warned } = recordingCtx();
      // After `<plaintext>` the rest of the document is its text, so writing the page back out would change it: the
      // transform's own `plaintext` refusal, not a stand-in.
      const err = await thrown(call(ctx, { bytes: enc('<p>before</p><plaintext><p>after'), filename: 'refused.html' }));
      expect(err).toMatchObject({ code: 'refused', plugin: '@ax/attachments', hookName: HOOK });
      expect(warned()).toEqual([{ event: 'attachments_download_copy_refused', fields: { code: 'plaintext', kind: 'page' } }]);
    });
  });
});
