import { afterEach, describe, expect, it, vi } from 'vitest';
import { HookBus, makeAgentContext, type AgentContext } from '@ax/core';
import { createAuthorLookup } from '../author-names.js';

// How a company skill's author shows up on a list is in turn-list.test.ts.

const ctx: AgentContext = makeAgentContext({ sessionId: 's', agentId: 'a', userId: 'noor' });

/** A look-up, and auth's answers to it: a name each, or whatever `answer` does. */
function setUp() {
  const bus = new HookBus();
  const auth = { answer: async (userId: string): Promise<unknown> => ({ id: userId, displayName: `Name of ${userId}` }) };
  bus.registerService('auth:get-user', 'test', async (_ctx, input) => auth.answer((input as { userId: string }).userId));
  const lookUp = createAuthorLookup(bus);
  return { auth, ask: async (...ids: string[]) => Object.fromEntries(await lookUp(ctx, new Set(ids))) };
}
const down = () => Promise.reject(new Error('auth is down'));

describe('createAuthorLookup', () => {
  afterEach(() => vi.useRealTimers());

  it('remembers the names of the last 1,000 people it was asked about, and no more', async () => {
    const { auth, ask } = setUp();
    const people = Array.from({ length: 1_000 }, (_, i) => `p${i}`);
    await ask(...people);
    await ask('p0');
    await ask('one-more');
    auth.answer = down;
    expect(await ask('p0', 'p1', 'p2', 'one-more')).toEqual({
      p0: 'Name of p0',
      p2: 'Name of p2',
      'one-more': 'Name of one-more',
    });
  });

  it('uses the name it knows for an answer that is late, and the late one from then on', async () => {
    const { auth, ask } = setUp();
    await ask('dana');
    let land!: () => void;
    auth.answer = () => new Promise((resolve) => (land = () => resolve({ id: 'dana', displayName: 'Dana O' })));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const asked = ask('dana');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await asked).toEqual({ dana: 'Name of dana' });
    vi.useRealTimers();
    land();
    await new Promise((resolve) => setImmediate(resolve));
    auth.answer = down;
    expect(await ask('dana')).toEqual({ dana: 'Dana O' });
  });

  it.each([
    ['a newer name', { id: 'dana', displayName: 'Dana O' }, { dana: 'Dana O' }],
    ['that she is gone', null, {}],
    ['that she has no name', { id: 'dana', displayName: null }, {}],
  ])('keeps %s when the answer to an older question comes in after it', async (_what, now, kept) => {
    const { auth, ask } = setUp();
    let land!: () => void;
    auth.answer = () => new Promise((resolve) => (land = () => resolve({ id: 'dana', displayName: 'Dana' })));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const older = ask('dana');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await older).toEqual({});
    vi.useRealTimers();
    auth.answer = async () => now;
    await ask('dana');
    land();
    await new Promise((resolve) => setImmediate(resolve));
    auth.answer = down;
    expect(await ask('dana')).toEqual(kept);
  });

  it('never says that somebody is gone from memory', async () => {
    const { auth, ask } = setUp();
    auth.answer = async () => null;
    expect(await ask('dana')).toEqual({ dana: null });
    auth.answer = down;
    expect(await ask('dana')).toEqual({});
  });
});
