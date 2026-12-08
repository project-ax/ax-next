import { describe, expect, it } from 'vitest';
import {
  VISUAL_MAX_EXPORT_BYTES,
  clampHeight,
  isPngBlob,
  parseFrameMessage,
} from '../frame-messages';

// Who sent a message is settled before parseFrameMessage runs: the package Frame passes on only what its own window
// posts, with origin 'null' (packages/ui frame.test.tsx pins that gate, including after the frame is gone). These
// cases are about the data alone.
describe('parseFrameMessage', () => {
  it('takes a known type and ignores unknown ones', () => {
    expect(parseFrameMessage({ type: 'ax-visual:size', height: 300 }, new Set())).toEqual({ type: 'size', height: 300 });
    expect(parseFrameMessage({ type: 'ax-oauth-done' }, new Set())).toBeNull();
    // Parent -> frame types are never accepted coming back the other way.
    for (const type of ['ax-visual:visible', 'ax-visual:theme', 'ax-visual:export']) {
      expect(parseFrameMessage({ type }, new Set())).toBeNull();
    }
    expect(parseFrameMessage({ type: 'ax-visual:size', height: 'NaN' }, new Set())).toBeNull();
  });

  it('rejects non-plain data and non-finite heights', () => {
    const at = (data: unknown) => parseFrameMessage(data, new Set());
    expect(at('ax-visual:error')).toBeNull();
    expect(at([{ type: 'ax-visual:error' }])).toBeNull();
    expect(at(null)).toBeNull();
    expect(at({ type: 'ax-visual:size', height: Infinity })).toBeNull();
    expect(at({ type: 'ax-visual:ready', height: 100 })).toBeNull();
  });

  it('clamps heights', () => {
    expect([99_999, -5].map((h) => parseFrameMessage({ type: 'ax-visual:size', height: h }, new Set()))).toEqual([
      { type: 'size', height: 1200 },
      { type: 'size', height: 48 },
    ]);
    expect(clampHeight(300.4)).toBe(300);
  });

  it('parses ready, carrying locked only as an optional boolean', () => {
    const at = (data: object) => parseFrameMessage(data, new Set());
    expect(at({ type: 'ax-visual:ready', height: 200, rendered: true, locked: false })).toEqual({
      type: 'ready',
      height: 200,
      rendered: true,
      locked: false,
    });
    expect(at({ type: 'ax-visual:ready', height: 200, rendered: true, locked: 'yes' })).toEqual({
      type: 'ready',
      height: 200,
      rendered: true,
    });
  });

  it('accepts an error at any time', () => {
    expect(parseFrameMessage({ type: 'ax-visual:error' }, new Set())).toEqual({ type: 'error' });
  });

  it('accepts an export result only for a pending id, and only a bounded png', () => {
    const r = (blob: unknown, requestId = 'r1', ok: unknown = true) =>
      parseFrameMessage({ type: 'ax-visual:export-result', requestId, ok, blob }, new Set(['r1']));
    expect(r(new Blob(['x'], { type: 'image/png' }), 'forged')).toBeNull();
    expect(r(new Blob([new Uint8Array(VISUAL_MAX_EXPORT_BYTES + 1)], { type: 'image/png' }))).toEqual({
      type: 'export-result',
      requestId: 'r1',
      blob: null,
    });
    expect(r(new Blob(['<p>'], { type: 'text/html' }))).toEqual({ type: 'export-result', requestId: 'r1', blob: null });
    expect(r(new Blob([], { type: 'image/png' }))).toEqual({ type: 'export-result', requestId: 'r1', blob: null });
    expect(r('not a blob')).toEqual({ type: 'export-result', requestId: 'r1', blob: null });
    const png = new Blob(['x'], { type: 'image/png' });
    expect(r(png, 'r1', false)).toEqual({ type: 'export-result', requestId: 'r1', blob: null });
    expect(r(png)).toEqual({ type: 'export-result', requestId: 'r1', blob: png });
  });
});

describe('isPngBlob', () => {
  it('checks the png signature', async () => {
    expect(await isPngBlob(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])]))).toBe(true);
    expect(await isPngBlob(new Blob(['GIF89a']))).toBe(false);
    expect(await isPngBlob(new Blob([]))).toBe(false);
  });
});
