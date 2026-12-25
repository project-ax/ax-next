import { describe, expect, it } from 'vitest';
import { isToolRefusal } from '../actions.js';

describe('isToolRefusal — the tool.execute-host refusal convention (TASK-1259)', () => {
  it('is true for a refusal: ok is false and message is a string', () => {
    expect(isToolRefusal({ ok: false, message: 'Two service sets are already running.' })).toBe(true);
  });
  it('allows the extra keys real refusals carry', () => {
    expect(isToolRefusal({ ok: false, error: 'refused', message: 'Nothing was saved.' })).toBe(true);
    expect(isToolRefusal({ ok: false, error: 'old-not-found', message: 'Nothing was saved.', current: 'I am Quill.' })).toBe(true);
  });
  it('accepts a null-prototype record and an empty message', () => {
    expect(isToolRefusal(Object.assign(Object.create(null), { ok: false, message: 'x' }))).toBe(true);
    expect(isToolRefusal({ ok: false, message: '' })).toBe(true);
  });
  it('is false for a success, including one that carries a message', () => {
    for (const v of [{ ok: true, message: 'Restarting.' }, { ok: true }, { hits: [] }, {}]) {
      expect(isToolRefusal(v)).toBe(false);
    }
  });
  it('is false unless ok is exactly false', () => {
    for (const ok of ['false', 0, null, undefined, '']) expect(isToolRefusal({ ok, message: 'x' })).toBe(false);
    expect(isToolRefusal({ message: 'x' })).toBe(false);
  });
  it('is false unless message is a string', () => {
    for (const v of [{ ok: false }, { ok: false, error: 'refused' }, { ok: false, message: 42 }, { ok: false, message: null }, { ok: false, message: ['x'] }]) {
      expect(isToolRefusal(v)).toBe(false);
    }
  });
  it('never parses a string, even one that spells a refusal', () => {
    expect(isToolRefusal('{"ok":false,"message":"x"}')).toBe(false);
  });
  it('is false for anything but a plain object, and for inherited keys', () => {
    class Refusal { ok = false; message = 'x'; }
    for (const v of [null, undefined, 0, false, [], [{ ok: false, message: 'x' }], new Refusal(), Object.create({ ok: false, message: 'x' })]) {
      expect(isToolRefusal(v)).toBe(false);
    }
  });
});
