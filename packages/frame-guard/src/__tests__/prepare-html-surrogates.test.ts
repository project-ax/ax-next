import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createHtmlPreparer, prepareArtifactHtml, type HtmlPreparer } from '../index.js';

// GHSA-wp8c-jm64-5g84: in parse5 7.x, two low surrogates in a row decode to the
// out-of-range code point 0x110000, and parse() throws a RangeError. A caller
// that lets that throw escape crashes its process. The fix is only in parse5
// 8.1.1, and moving frame-guard to parse5 8 changes what it writes back and how
// much work it counts, so the advisory sits in pnpm.auditConfig.ignoreGhsas
// (Vinay's call, 2026-12-22) while frame-guard stays on 7.3.0.
//
// That ignore is safe only while frame-guard turns the throw into a refusal.
// These tests pin that, for the function and for the worker pool the host uses.
// scripts/__tests__/parse5-audit-exception.test.js keeps the ignore from
// covering any other production use of parse5 7.
const PAGES = [
  ['two low surrogates', '<p>a\uDC00\uDC00b</p>'],
  ['two low surrogates in an attribute', '<p title="\uDC00\uDC00">x</p>'],
  ['two low surrogates in a script', '<script>"\uDC00\uDC00"</script>'],
] as const;

// The pool test runs the real, compiled worker, the way the host does (same
// setup as prepare-pool-shapes.test.ts).
const packageDir = fileURLToPath(new URL('../..', import.meta.url));
const distWorker = new URL('../../dist/prepare-worker.js', import.meta.url);

beforeAll(() => {
  if (process.env.CI === undefined || process.env.CI === '') {
    const built = spawnSync('pnpm', ['exec', 'tsc', '--build'], { cwd: packageDir, encoding: 'utf8' });
    if (built.status !== 0) throw new Error(`building @ax/frame-guard failed (exit ${built.status}):\n${built.stdout}${built.stderr}`);
  }
  if (!existsSync(distWorker)) throw new Error(`${fileURLToPath(distWorker)} does not exist; build @ax/frame-guard first`);
}, 120_000);

describe('the parse5 7 surrogate crash (GHSA-wp8c-jm64-5g84)', () => {
  it.each(PAGES)('refuses %s instead of throwing', (_name, page) => {
    expect(prepareArtifactHtml(page)).toEqual({ ok: false, reason: 'parse_error' });
  });

  const open: HtmlPreparer[] = [];
  afterEach(async () => {
    while (open.length > 0) await open.pop()!.close();
  });

  it('is a refusal in the worker pool, and the pool keeps serving', async () => {
    const pool = createHtmlPreparer({
      workerUrl: distWorker,
      containerMemoryBytes: () => undefined,
    });
    open.push(pool);
    for (const [, page] of PAGES) {
      expect(await pool.prepare(page)).toMatchObject({ ok: false, reason: 'parse_error' });
    }
    expect(await pool.prepare('<p>fine</p>')).toMatchObject({ ok: true });
  });
});
