import { inspect } from 'node:util';
import { HookBus, makeAgentContext } from '@ax/core';
import { describe, expect, it, vi } from 'vitest';

import { deleteNotes } from '../forgotten-notes.js';
import { namesOf } from '../held-names.js';
import { hold, liftAsked, liftForRows, readHolds } from '../holds.js';
import { capturingLogger, eventsNamed, type LoggedEvent } from './harness.js';
import { registerNoteStorage } from './notes-harness.js';

const setup = (opts?: { ignoresCase?: boolean }) => {
  const bus = new HookBus();
  const logs: LoggedEvent[] = [];
  const store = registerNoteStorage(bus, opts);
  const ctxFor = (agentId: string) => makeAgentContext({ sessionId: 's', agentId, userId: 'u-1', logger: capturingLogger(logs) });
  const ctx = ctxFor('agent-1');
  const names = (name: string) => namesOf({ name, gone: [], stays: [], headings: [] });
  const forget = (name: string, ids: string[], c = ctx, people: string[] = []) => hold(bus, c, ids, names(name), people);
  const isHeld = async (value: string, c = ctx) => ((await readHolds(bus, c, SHARED))?.over({ about: 'user:u-1', relation: 'said', value }) ?? []).length > 0;
  const keys = () => [...store.values.keys()].filter((key) => key.startsWith('memory:held:'));
  return { bus, logs, store, ctx, ctxFor, forget, isHeld, keys };
};
/** Agents whose memory several people share. */
const SHARED = { visibility: 'team' } as const;
const saying = (value: string) => ({ about: 'user:u-1', relation: 'said', value });

describe('what "Forget all of" leaves', () => {
  it('holds what names the thing, for this agent, and keeps no readable name', async () => {
    const env = setup();
    expect(await readHolds(env.bus, env.ctx, SHARED)).toBeUndefined();
    await env.forget('Harrowgate Foods', ['m1', 'm2']);
    expect(await env.isHeld('Harrowgate on Thursday')).toBe(true);
    expect(await env.isHeld('lunch on Thursday')).toBe(false);
    expect(await env.isHeld('Harrowgate on Thursday', env.ctxFor('agent-2'))).toBe(false);
    // An id that begins like another one's key.
    await env.forget('Orbell', ['m3'], env.ctxFor('a:b'));
    expect(await env.isHeld('Orbell', env.ctxFor('a'))).toBe(false);
    const [key] = env.keys();
    expect(key).toMatch(/^memory:held:agent-1:[0-9a-f-]{36}$/);
    const kept = JSON.parse(Buffer.from(env.store.values.get(key!)!).toString('utf8'));
    expect(kept).toEqual({ v: 1, ids: ['m1', 'm2'], capital: [expect.any(String)], any: [expect.any(String)], people: [], most: 2 });
    expect(JSON.stringify(kept)).not.toMatch(/harrowgate|food/i);
  });

  it('a person: what is filed under their key, and nothing that only looks like it', async () => {
    const env = setup();
    await env.forget('The', ['m1'], env.ctx, ['user:u-9']);
    // And a heading that is written like somebody's key.
    await env.forget('user:u-8', ['m2']);
    const is = async (about: string, value = 'tea', access: { visibility: 'personal' | 'team' } = SHARED) =>
      (await readHolds(env.bus, env.ctx, access))!.over({ about, relation: 'likes', value }).length > 0;
    expect(await is('user:u-9')).toBe(true);
    for (const about of ['user:u-1', 'user:u-90', 'user_u_9', 'u-9', 'user', 'User:u-9', 'user:']) expect(await is(about)).toBe(false);
    for (const value of ['user:u-9', 'user u 9', 'u-9']) expect(await is('user:u-1', value)).toBe(false);
    expect(await is('user:u-8')).toBe(false);
    // Nobody shares the agent.
    expect(await is('user:u-9', 'tea', { visibility: 'personal' })).toBe(false);
    expect(await is('user:u-1', 'user:u-8', { visibility: 'personal' })).toBe(true);
    expect([...env.store.values].map(([key, value]) => key + Buffer.from(value).toString('latin1')).join()).not.toMatch(/u-9/);
    await liftAsked(env.bus, env.ctx, { visibility: 'personal' }, { about: 'user:u-9', relation: 'likes', value: 'tea' });
    expect(await is('user:u-9')).toBe(true);
    await liftAsked(env.bus, env.ctx, SHARED, { about: 'user:u-9', relation: 'likes', value: 'tea' });
    expect(await is('user:u-9')).toBe(false);
  });

  it('a name of 64 words, the longest there is', async () => {
    const env = setup();
    // One of these letters is three or four words.
    const name = '\uFDFA'.repeat(21);
    await env.forget(name, ['m1']);
    expect(JSON.parse(Buffer.from(env.store.values.get(env.keys()[0]!)!).toString('utf8')).most).toBe(64);
    expect(await env.isHeld(name)).toBe(true);
  });

  it('a name that says nothing leaves nothing, and neither does a host without storage', async () => {
    const env = setup();
    await env.forget('The', ['m1']);
    expect(env.store.values.size).toBe(0);
    expect(await hold(new HookBus(), env.ctx, ['m1'], namesOf({ name: 'Orbell', gone: [], stays: [], headings: [] }), [])).toBeUndefined();
    expect(await readHolds(new HookBus(), env.ctx, SHARED)).toBeUndefined();
  });

  it('a short name and a long one that are both held: each counts as it would alone', async () => {
    const env = setup();
    const [apart, together] = ['har row gate foods', 'Harrow Gate Foods'];
    const says = [apart, together, `${apart}, ${together}`, `${together}, ${apart}`];
    const held = async () => Promise.all(says.map((value) => env.isHeld(value)));
    await env.forget('Harrowgate Foods', ['m1']);
    expect(await held()).toEqual([false, true, true, true]);
    await env.forget('Society of Friends of Vexley Harbour', ['m2']);
    expect(await held()).toEqual([false, true, true, true]);
    expect(await env.isHeld('the society of friends of vexley harbour')).toBe(true);
  });

  it('goes by its own answer, or with any of its memories, and no other goes along', async () => {
    const env = setup();
    const takeBack = await env.forget('Harrowgate Foods', ['m1', 'm2']);
    await env.forget('Orbell', ['m3', 'm4']);
    await env.forget('Vexley Marine', ['m5']);
    await takeBack!();
    await liftForRows(env.bus, env.ctx, new Set(['m4', 'x']));
    expect([await env.isHeld('Harrowgate Foods'), await env.isHeld('Orbell'), await env.isHeld('Vexley')]).toEqual([false, false, true]);
  });

  it('a yes frees what the memory names, but not what the one that it corrects names', async () => {
    const env = setup();
    await env.forget('Harrowgate Foods', ['m1']);
    await env.forget('Orbell', ['m2']);
    await env.forget('Vexley Marine', ['m3']);
    const held = async () => Promise.all(['Harrowgate', 'Orbell', 'Vexley'].map((value) => env.isHeld(value)));
    await liftAsked(env.bus, env.ctx, SHARED, saying('Harrowgate and Orbell merge'), saying('Harrowgate renews'));
    expect(await held()).toEqual([true, false, true]);
    await liftAsked(env.bus, env.ctx, SHARED, saying('Harrowgate and Orbell merge'));
    expect(await held()).toEqual([false, false, true]);
  });

  it('no second key is made while something is left that was made with the first', async () => {
    const env = setup();
    await env.forget('Orbell', ['m1']);
    env.store.values.delete('memory:forgotten-key:agent-1');
    await expect(env.forget('Harrowgate Foods', ['m2'])).rejects.toThrow('no key for them');
    await expect(readHolds(env.bus, env.ctx, SHARED)).rejects.toThrow('no key for them');
    expect(env.keys()).toHaveLength(1);
    expect(env.store.values.has('memory:forgotten-key:agent-1')).toBe(false);
    // An Undo needs no key.
    await liftForRows(env.bus, env.ctx, new Set(['m1']));
    expect(await readHolds(env.bus, env.ctx, SHARED)).toBeUndefined();
  });

  it('nobody can tell when it cannot be read: it throws', async () => {
    const env = setup();
    await env.forget('Orbell', ['m1']);
    env.store.broken.decrypt = true;
    await expect(readHolds(env.bus, env.ctx, SHARED)).rejects.toThrow();
    env.store.broken.list = true;
    await expect(readHolds(env.bus, env.ctx, SHARED)).rejects.toThrow('storage unavailable');
  });

  it('a second press that saw no key, and then what the first one left, goes on with the key that is there now', async () => {
    const env = setup();
    const real = env.bus.call.bind(env.bus);
    let isFirst = true;
    vi.spyOn(env.bus, 'call').mockImplementation(async (name, c, input) => {
      if (name === 'storage:list-prefix' && isFirst) {
        isFirst = false;
        await env.forget('Orbell', ['m1']);
      }
      return real(name, c, input);
    });
    await env.forget('Vexley Marine', ['m2']);
    expect([await env.isHeld('Orbell'), await env.isHeld('Vexley')]).toEqual([true, true]);
  });

  it('with storage and nothing to open the key with: it throws, and an Undo works', async () => {
    const env = setup();
    await env.forget('Orbell', ['m1']);
    const bare = new HookBus();
    for (const hook of ['storage:get', 'storage:list-prefix', 'storage:delete']) {
      bare.registerService(hook, 'test', (c, input) => env.bus.call(hook, c, input));
    }
    await expect(readHolds(bare, env.ctx, SHARED)).rejects.toThrow('envelope-decrypt');
    await liftForRows(bare, env.ctx, new Set(['m1']));
    expect(env.keys()).toEqual([]);
  });

  it.each([
    'not json',
    '{"v":2,"ids":[],"capital":[],"any":[],"most":1}',
    '{"v":1,"capital":["x"],"any":[],"most":1}',
    '{"v":1,"ids":["m"],"any":["x"],"most":1}',
    '{"v":1,"ids":["m"],"capital":["x"],"any":[7],"most":1}',
    '{"v":1,"ids":["m"],"capital":[],"any":[],"most":0}',
    '{"v":1,"ids":["m"],"capital":["x"],"any":[],"most":1.5}',
    // Longer than any name. Each memory would be cut for it.
    '{"v":1,"ids":["m"],"capital":["x"],"any":[],"most":65}',
  ])('one that is not ours to read is left out, and said: %s', async (bytes) => {
    const env = setup();
    await env.forget('Orbell', ['m1']);
    env.store.values.set('memory:held:agent-1:odd', Buffer.from(bytes));
    expect(await env.isHeld('Orbell')).toBe(true);
    expect(eventsNamed(env.logs, 'memory_forgotten_note_unreadable').map(({ bindings }) => bindings)).toEqual([{ agentId: 'agent-1', unreadable: 1 }]);
    await liftForRows(env.bus, env.ctx, new Set(['m1']));
    expect(await env.isHeld('Orbell')).toBe(false);
  });

  it('a lift that fails leaves it held and logs no words', async () => {
    const env = setup();
    const takeBack = await env.forget('Orbell', ['m1']);
    const real = env.bus.call.bind(env.bus);
    vi.spyOn(env.bus, 'call').mockImplementation(async (name, c, input) => {
      if (name === 'storage:delete') throw new Error('about Orbell');
      return real(name, c, input);
    });
    await takeBack!();
    await liftAsked(env.bus, env.ctx, SHARED, saying('Orbell'));
    expect(await env.isHeld('Orbell')).toBe(true);
    expect(eventsNamed(env.logs, 'memory_held_lift_failed')).toHaveLength(2);
    expect(inspect(env.logs, { depth: null, showHidden: true })).not.toMatch(/orbell/i);
    await expect(liftForRows(env.bus, env.ctx, new Set(['m1']))).rejects.toThrow();
  });

  it('a write that fails but is there all the same is taken back', async () => {
    const env = setup();
    const real = env.bus.call.bind(env.bus);
    vi.spyOn(env.bus, 'call').mockImplementation(async (name, c, input) => {
      const out = await real(name, c, input);
      if (name === 'storage:set' && env.keys().length > 0) throw new Error('no answer');
      return out;
    });
    await expect(env.forget('Orbell', ['m1'])).rejects.toThrow('no answer');
    expect(env.keys()).toEqual([]);
  });

  it('goes with the agent, and not with one whose id only looks like it', async () => {
    const env = setup({ ignoresCase: true });
    for (const agentId of ['agent-1', 'Agent-1', 'agent-10']) await env.forget('Orbell', ['m1'], env.ctxFor(agentId));
    await deleteNotes(env.bus, env.ctx, 'agent-1');
    expect([...env.store.values.keys()].map((key) => key.split(':').slice(0, 3).join(':')).sort()).toEqual(
      ['memory:forgotten-key:Agent-1', 'memory:forgotten-key:agent-10', 'memory:held:Agent-1', 'memory:held:agent-10']);
  });

  it('the key goes last: what is still there can be read', async () => {
    const env = setup();
    await env.forget('Orbell', ['m1']);
    const real = env.bus.call.bind(env.bus);
    vi.spyOn(env.bus, 'call').mockImplementation(async (name, c, input) => {
      if (name === 'storage:delete' && (input as { key: string }).key.startsWith('memory:held:')) throw new Error('storage unavailable');
      return real(name, c, input);
    });
    await expect(deleteNotes(env.bus, env.ctx, 'agent-1')).rejects.toThrow('storage unavailable');
    expect(await env.isHeld('Orbell')).toBe(true);
  });

  it('a long text and many long names: it is cut and hidden once, not once for each name', async () => {
    const env = setup();
    const letters = [...'bcdefghjklmnopqrtuvwxyz'];
    for (let i = 0; i < 200; i += 1) {
      const name = Array.from({ length: 30 }, (_, k) => letters[(k * (1 + (i % 11)) + i) % letters.length]).join(' ');
      await env.forget(name, [`m${i}`]);
    }
    const held = (await readHolds(env.bus, env.ctx, SHARED))!;
    const value = Array.from({ length: 2730 }, (_, i) => (i % 900).toString(36).padStart(2, '0')).join(' ');
    const began = process.cpuUsage();
    expect(held.over(saying(value))).toEqual([]);
    // Not by the clock: other tests run beside this one.
    const { user, system } = process.cpuUsage(began);
    expect((user + system) / 1000).toBeLessThan(2_500);
  });
});
