import { afterEach, describe, expect, it, vi } from 'vitest';
import { HookBus, makeAgentContext, type AgentContext } from '@ax/core';

import {
  dropFromChanges,
  forgottenHere,
  readMemoryChanges,
  recordMemoryChange,
  removeMemoryChange,
  updateMemoryChange,
} from '../changes.js';
import { MEMORY_RECALL_TOOL_HOOK } from '../recall-tool.js';
import {
  MEMORY_RECALL_RECEIPTS_HOOK,
  RECALL_RECEIPT_FAILED_EVENT,
  recalledStatements,
  recallReceiptsKey,
} from '../recall-receipts.js';
import type {
  MemoryChange,
  MemoryRecallReceiptsInput,
  MemoryRecallReceiptsOutput,
  MemoryUsedStatement,
} from '../types.js';
import { BOB, eventsNamed, fixWithReason, makeMemoryHarness, type MemoryHarness } from './harness.js';
import { registerNoteStorage } from './notes-harness.js';

/**
 * What a reply changed: the store the forget and fix tools write to, and the
 * reader the page uses. Over the REAL sqlite engine, because `undone` and
 * `final` are read off the engine's own closure states.
 */

const CONV = 'conv-changes';

let harness: MemoryHarness | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await harness?.teardown();
  harness = undefined;
});

/** Writes in the same millisecond come back in random order. */
const aMoment = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

interface Env {
  h: MemoryHarness;
  storage: Map<string, Uint8Array>;
  failWrites: () => void;
  ctx: (opts?: { userId?: string; agentId?: string; conversationId?: string; source?: 'routine' }) => AgentContext;
  receipts: (c?: AgentContext) => Promise<MemoryRecallReceiptsOutput>;
  /** The page's view of this chat's changes, with `undone` and `final`. */
  changes: (c?: AgentContext) => Promise<MemoryChange[] | undefined>;
}

async function setup(opts: { storage?: boolean; team?: boolean } = {}): Promise<Env> {
  const h = await makeMemoryHarness({}, opts.team === true ? { agent: { visibility: 'team' } } : {});
  harness = h;
  const storage = new Map<string, Uint8Array>();
  let failing = false;
  if (opts.storage !== false) {
    // The read is slow on purpose: two unqueued read-modify-writes would both
    // read the old value and one change would be lost.
    h.bus.registerService<{ key: string }, { value: Uint8Array | undefined }>(
      'storage:get',
      'fake-storage',
      async (_c, { key }) => {
        const value = storage.get(key);
        await aMoment();
        return { value };
      },
    );
    h.bus.registerService<{ key: string; value: Uint8Array }, void>(
      'storage:set',
      'fake-storage',
      async (_c, { key, value }) => {
        if (failing) throw new Error('storage unavailable');
        storage.set(key, value);
      },
    );
  }
  const ctx: Env['ctx'] = (o = {}) => h.ctx({ ...o, conversationId: o.conversationId ?? CONV });
  const receipts: Env['receipts'] = (c = ctx()) =>
    h.bus.call<MemoryRecallReceiptsInput, MemoryRecallReceiptsOutput>(MEMORY_RECALL_RECEIPTS_HOOK, c, {
      conversationId: CONV,
    });
  return {
    h,
    storage,
    failWrites: () => {
      failing = true;
    },
    ctx,
    receipts,
    changes: async (c) => (await receipts(c)).changes,
  };
}

const statement = (id: string, value: string): MemoryUsedStatement => ({
  id,
  about: 'user:user-alice',
  relation: 'lives_in',
  value,
  when: '2025-01-01T00:00:00.000Z',
});

let nextId = 0;
const change = (
  kind: MemoryChange['kind'],
  before: MemoryUsedStatement[],
  after?: MemoryUsedStatement,
): MemoryChange => ({
  id: `change-${(nextId += 1)}`,
  at: '2026-01-01T00:00:00.000Z',
  kind,
  before,
  ...(after !== undefined ? { after } : {}),
});

/** Say where the person lives, as the person. Returns the row as a snapshot. */
async function live(env: Env, value: string): Promise<MemoryUsedStatement> {
  const { id } = await env.h.remember({ about: 'user', relation: 'lives_in', value });
  await aMoment();
  return statement(id, value);
}

async function fix(
  env: Env,
  old: MemoryUsedStatement,
  value: string,
  reason: 'changed' | 'never-right' = 'changed',
): Promise<MemoryUsedStatement> {
  const { id } = await fixWithReason(env.h, { id: old.id, relation: 'lives_in', value, reason });
  await aMoment();
  return statement(id, value);
}

async function record(env: Env, c: MemoryChange, ctx = env.ctx()): Promise<MemoryChange> {
  await recordMemoryChange(env.h.bus, ctx, c);
  return c;
}

/** The stored read, without the marks. */
const stored = (env: Env, c = env.ctx()) => readMemoryChanges(env.h.bus, c, CONV);

describe('keeping what a reply changed', () => {
  it('keeps a change for the person who made it', async () => {
    const env = await setup();
    const saved = await record(env, change('saved', [], statement('row-1', 'Porto')));

    expect(await stored(env)).toEqual([saved]);
    expect(await stored(env, env.ctx({ userId: BOB }))).toEqual([]);
    expect(await stored(env, env.ctx({ agentId: 'agent-2' }))).toEqual([]);
  });

  it('copies fields one at a time, so nothing extra is stored', async () => {
    const env = await setup();
    const extra = { ...statement('row-1', 'Porto'), ownerUserId: 'user-alice', closure: 'forgotten' };
    await record(env, { ...change('saved', [], extra), undone: true, final: true, note: 'x' } as MemoryChange);

    const [read] = await stored(env);
    expect(Object.keys(read!).sort()).toEqual(['after', 'at', 'before', 'id', 'kind']);
    expect(read!.after).toEqual(statement('row-1', 'Porto'));
    const raw = new TextDecoder().decode(env.storage.get(`memory:changes:${CONV}`));
    for (const word of ['ownerUserId', 'closure', 'undone', 'final', 'note']) {
      expect(raw).not.toContain(word);
    }
  });

  it('drops what it cannot read', async () => {
    const env = await setup();
    const good = change('saved', [], statement('row-1', 'Porto'));
    env.storage.set(
      `memory:changes:${CONV}`,
      new TextEncoder().encode(
        JSON.stringify({
          v: 1,
          agentId: 'agent-1',
          changes: [
            { userId: 'user-alice', ...good, id: 'odd', kind: 'renamed' },
            { userId: 'user-alice', ...good, id: 'empty-forget', kind: 'forgot', before: [{ id: 1 }] },
            null,
            { userId: 'user-alice', ...good },
          ],
        }),
      ),
    );

    expect(await stored(env)).toEqual([good]);
  });

  it('two changes at once are both kept', async () => {
    const env = await setup();
    const one = change('saved', [], statement('row-1', 'Porto'));
    const two = change('forgot', [statement('row-2', 'Lisbon')]);

    await Promise.all([record(env, one), record(env, two)]);

    expect(await stored(env)).toEqual([one, two]);
  });

  it('keeps the newest 200', async () => {
    const env = await setup();
    const made = Array.from({ length: 201 }, (_, i) =>
      change('saved', [], statement(`row-${i}`, 'Porto')),
    );
    await Promise.all(made.map((c) => record(env, c)));

    const read = await stored(env);
    expect(read.map((c) => c.id)).toEqual(made.slice(1).map((c) => c.id));
  }, 30_000);

  it('adds the new row afterwards, and can take a change out again', async () => {
    const env = await setup();
    const one = await record(env, change('fixed', [statement('row-1', 'Porto')]));
    const two = await record(env, change('saved', []));

    await updateMemoryChange(env.h.bus, env.ctx(), one.id, statement('row-2', 'Lisbon'));
    await removeMemoryChange(env.h.bus, env.ctx(), two.id);

    expect(await stored(env)).toEqual([{ ...one, after: statement('row-2', 'Lisbon') }]);
  });

  it("does not let one person touch another's change", async () => {
    const env = await setup({ team: true });
    const mine = await record(env, change('fixed', [statement('row-1', 'Porto')]));
    const bob = env.ctx({ userId: BOB });

    await updateMemoryChange(env.h.bus, bob, mine.id, statement('row-2', 'Lisbon'));
    await removeMemoryChange(env.h.bus, bob, mine.id);

    expect(await stored(env)).toEqual([mine]);
  });

  it("says so when it can't be stored", async () => {
    const env = await setup();
    env.failWrites();
    await expect(record(env, change('saved', []))).rejects.toThrow('storage unavailable');
  });

  it('refuses without a conversation, a person or an agent', async () => {
    const env = await setup();
    for (const ctx of [
      env.h.ctx(),
      env.ctx({ source: 'routine' }),
      env.ctx({ userId: '' }),
      env.ctx({ agentId: '' }),
    ]) {
      await expect(record(env, change('saved', []), ctx)).rejects.toThrow();
    }
    expect(env.storage.size).toBe(0);
  });

  it('refuses a change it could not read back', async () => {
    const env = await setup();
    await expect(record(env, change('forgot', []))).rejects.toThrow();
    expect(env.storage.size).toBe(0);
  });

  it('refuses a change that would lose a row, and keeps the list as it was', async () => {
    const env = await setup();
    const broken = { id: 'row-9' } as unknown as MemoryUsedStatement;
    const kept = await record(env, change('fixed', [statement('row-1', 'Porto')]));

    await expect(record(env, change('forgot', [statement('row-2', 'Lisbon'), broken]))).rejects.toThrow();
    await expect(record(env, change('saved', [], broken))).rejects.toThrow();
    await expect(updateMemoryChange(env.h.bus, env.ctx(), kept.id, broken)).rejects.toThrow();

    expect(await stored(env)).toEqual([kept]);
  });

  it("writes nothing when there is no such change, so another agent's list survives", async () => {
    const env = await setup();
    const mine = await record(env, change('fixed', [statement('row-1', 'Porto')]));
    env.failWrites();
    const other = env.ctx({ agentId: 'agent-2' });

    await updateMemoryChange(env.h.bus, other, mine.id, statement('row-2', 'Lisbon'));
    await removeMemoryChange(env.h.bus, other, mine.id);
    await updateMemoryChange(env.h.bus, env.ctx(), 'no-such-change', statement('row-2', 'Lisbon'));
    await removeMemoryChange(env.h.bus, env.ctx(), 'no-such-change');

    expect(await stored(env)).toEqual([mine]);
  });

  it('with no storage, refuses to record and has nothing to read', async () => {
    const env = await setup({ storage: false });
    await expect(record(env, change('saved', []))).rejects.toThrow();
    expect(await stored(env)).toEqual([]);
    expect(await forgottenHere(env.h.bus, env.ctx(), CONV)).toEqual([]);
  });

  // No host has two people in one conversation, but nothing here relies on that.
  it('one person never reads the change of another, under the same conversation id', async () => {
    const env = await setup({ team: true });
    const bob = env.ctx({ userId: BOB });
    const mine = await record(env, change('forgot', [statement('row-1', 'Porto')]));
    const theirs = await record(env, change('forgot', [statement('row-2', 'Lisbon')]), bob);
    await record(env, change('saved', [], statement('row-3', 'Madrid')), bob);

    expect((await stored(env)).map((c) => c.id)).toEqual([mine.id]);
    expect((await stored(env, bob))[0]!.id).toBe(theirs.id);
    expect(await forgottenHere(env.h.bus, env.ctx(), CONV)).toEqual([mine, theirs]);
  });

  it("forgottenHere throws when the list can't be read", async () => {
    const env = await setup();
    env.storage.set(`memory:changes:${CONV}`, new TextEncoder().encode('{not json'));
    await expect(forgottenHere(env.h.bus, env.ctx(), CONV)).rejects.toThrow();
    expect(await stored(env)).toEqual([]);
  });
});

describe('memory:recall-receipts says what changed', () => {
  it('has no changes field when there are none', async () => {
    const env = await setup();
    expect('changes' in (await env.receipts())).toBe(false);
  });

  it('marks nothing while the change still stands', async () => {
    const env = await setup();
    const porto = await live(env, 'Porto');
    const lisbon = await fix(env, porto, 'Lisbon');
    const fixed = await record(env, change('fixed', [porto], lisbon));
    const sam = await env.h.remember({ about: 'user', relation: 'likes', value: 'tea' });
    const saved = await record(env, change('saved', [], statement(sam.id, 'tea')));
    const gone = await env.h.remember({ about: 'user', relation: 'likes', value: 'jam' });
    await env.h.forget({ ids: [gone.id] });
    const forgot = await record(env, change('forgot', [statement(gone.id, 'jam')]));

    expect(await env.changes()).toEqual([fixed, saved, forgot]);
  });

  it('reads as undone after an Undo of a Forget', async () => {
    const env = await setup();
    const porto = await live(env, 'Porto');
    await env.h.forget({ ids: [porto.id] });
    const forgot = await record(env, change('forgot', [porto]));

    await env.h.unforget({ ids: [porto.id] });

    expect(await env.changes()).toEqual([{ ...forgot, undone: true }]);
  });

  // "Remembers this again" would be wrong: memory goes by what was saved since.
  it('reads as final when an Undo of a Forget brings it back as history', async () => {
    const env = await setup();
    const porto = await live(env, 'Porto');
    await env.h.forget({ ids: [porto.id] });
    const forgot = await record(env, change('forgot', [porto]));
    await live(env, 'Lisbon');

    await env.h.unforget({ ids: [porto.id] });

    expect((await env.h.recall({ about: 'user', activeOnly: true })).statements.map((s) => s.value)).toEqual(['Lisbon']);
    expect(await env.changes()).toEqual([{ ...forgot, final: true }]);
  });

  it('reads as undone when one of the memories it named is in effect again', async () => {
    const env = await setup();
    const porto = await live(env, 'Porto');
    const { id } = await env.h.remember({ about: 'user', relation: 'likes', value: 'tea' });
    const tea = statement(id, 'tea');
    await env.h.forget({ ids: [porto.id, tea.id] });
    const forgot = await record(env, change('forgot', [porto, tea]));
    await live(env, 'Lisbon');

    await env.h.unforget({ ids: [porto.id] });
    expect(await env.changes()).toEqual([forgot]);
    await env.h.unforget({ ids: [tea.id] });
    expect(await env.changes()).toEqual([{ ...forgot, undone: true }]);
  });

  it.each(['changed', 'never-right'] as const)('reads as undone after an Undo of a Fix (%s)', async (reason) => {
    const env = await setup();
    const porto = await live(env, 'Porto');
    const lisbon = await fix(env, porto, 'Lisbon', reason);
    const fixed = await record(env, change('fixed', [porto], lisbon));

    await env.h.uncorrect({ saved: [{ id: lisbon.id, replaced: [porto.id] }] });

    expect(await env.changes()).toEqual([{ ...fixed, undone: true }]);
  });

  it('reads as undone after an Undo of a saved note', async () => {
    const env = await setup();
    const porto = await live(env, 'Porto');
    const saved = await record(env, change('saved', [], porto));

    await env.h.forget({ ids: [porto.id] });

    expect(await env.changes()).toEqual([{ ...saved, undone: true }]);
  });

  it('reads as final when a saved note was corrected later, as never right', async () => {
    const env = await setup();
    const porto = await live(env, 'Porto');
    const saved = await record(env, change('saved', [], porto));

    await fix(env, porto, 'Lisbon', 'never-right');

    expect(await env.changes()).toEqual([{ ...saved, final: true }]);
  });

  it('reads as final when it changed again', async () => {
    const env = await setup();
    const porto = await live(env, 'Porto');
    const lisbon = await fix(env, porto, 'Lisbon');
    const first = await record(env, change('fixed', [porto], lisbon));
    const madrid = await fix(env, lisbon, 'Madrid');
    const second = await record(env, change('fixed', [lisbon], madrid));

    expect(await env.changes()).toEqual([{ ...first, final: true }, second]);
  });

  it('reads as final when a saved note was replaced later', async () => {
    const env = await setup();
    const porto = await live(env, 'Porto');
    const saved = await record(env, change('saved', [], porto));
    await live(env, 'Lisbon');

    expect(await env.changes()).toEqual([{ ...saved, final: true }]);
  });

  it('reads as final when the rows are gone, or the new one was never written', async () => {
    const env = await setup();
    const porto = await live(env, 'Porto');
    const nothing = statement('no-such-row', 'Lisbon');
    const made = [
      await record(env, change('saved', [], nothing)),
      await record(env, change('forgot', [nothing])),
      await record(env, change('fixed', [porto], nothing)),
      await record(env, change('fixed', [nothing], porto)),
      await record(env, change('fixed', [porto])),
    ];

    expect(await env.changes()).toEqual(made.map((c) => ({ ...c, final: true })));
  });

  it("answers only the caller's own changes", async () => {
    const env = await setup({ team: true });
    await record(env, change('saved', []));
    expect(await env.changes(env.ctx({ userId: BOB }))).toBeUndefined();
  });

  it('reads the store only when there is a change to look up', async () => {
    const env = await setup();
    const call = vi.spyOn(env.h.bus, 'call');
    await env.receipts();
    expect(call.mock.calls.map(([hook]) => hook)).not.toContain('memory:facts:scan');
  });

  it("sends the changes unmarked, and logs no text, when the rows can't be read", async () => {
    const env = await setup();
    const saved = await record(env, change('saved', [], statement('row-1', 'Porto')));
    const real = env.h.bus.call.bind(env.h.bus);
    vi.spyOn(env.h.bus, 'call').mockImplementation(async (hook, c, input) => {
      if (hook === 'memory:facts:scan') throw new Error('Porto');
      return real(hook, c, input);
    });

    expect(await env.changes()).toEqual([saved]);
    const logged = eventsNamed(env.h.logs, RECALL_RECEIPT_FAILED_EVENT);
    expect(logged.map((line) => line.bindings)).toEqual([{ stage: 'changes', errorName: 'Error' }]);
  });
});

describe('recalledStatements', () => {
  /** Run `memory_recall` and give back its recall id and the ids it showed. */
  async function search(env: Env, query: string, c = env.ctx()) {
    const rendered = await env.h.bus.call<{ input?: unknown }, string>(MEMORY_RECALL_TOOL_HOOK, c, {
      input: { query },
    });
    const recallId = rendered.match(/Recall ID: ([a-f0-9-]+)/)![1]!;
    const raw = env.storage.get(recallReceiptsKey(c.conversationId!))!;
    const kept = JSON.parse(new TextDecoder().decode(raw)) as {
      receipts: Array<{ recallId: string; statements: MemoryUsedStatement[] }>;
    };
    return { recallId, statements: kept.receipts.find((r) => r.recallId === recallId)!.statements };
  }

  it("only ids from this chat's own search", async () => {
    const env = await setup({ team: true });
    await live(env, 'Porto');
    const found = await search(env, 'Porto');
    const ids = found.statements.map((s) => s.id);
    await env.h.remember({ about: 'acme_corp', relation: 'stage', value: 'series B' });
    const later = await search(env, 'series B');
    const elsewhere = later.statements.find((s) => !ids.includes(s.id))!.id;
    const read = (recallId: string, wanted: string[], c = env.ctx()) =>
      recalledStatements(env.h.bus, c, recallId, wanted);

    expect(await read(found.recallId, ids)).toEqual(found.statements);

    const refused = { code: 'invalid-payload' };
    await expect(read(found.recallId, [...ids, 'no-such-row'])).rejects.toMatchObject(refused);
    await expect(read(found.recallId, [elsewhere])).rejects.toMatchObject(refused);
    await expect(read('no-such-recall', ids)).rejects.toMatchObject(refused);
    await expect(read(found.recallId, ids, env.ctx({ conversationId: 'other' }))).rejects.toMatchObject(refused);
    await expect(read(found.recallId, ids, env.ctx({ userId: BOB }))).rejects.toMatchObject(refused);
    await expect(read(found.recallId, ids, env.ctx({ agentId: 'agent-2' }))).rejects.toMatchObject(refused);
  });
});

describe('dropFromChanges', () => {
  const statement = (id: string) => ({ id, about: 'user:u', relation: 'likes', value: `value-${id}`, when: 'now' });
  const at = '2026-06-01T12:00:00.000Z';
  const change = (id: string, kind: string, before: string[], after?: string) => ({
    userId: 'u-1',
    id,
    at,
    kind,
    before: before.map(statement),
    ...(after === undefined ? {} : { after: statement(after) }),
  });
  const ctx = makeAgentContext({
    sessionId: 's',
    agentId: 'agent-1',
    userId: 'u-1',
    conversationId: 'c',
    workspace: { rootPath: '/tmp' },
  });

  it('drops what was saved or fixed, and keeps only when a Forget happened', async () => {
    const bus = new HookBus();
    const { values } = registerNoteStorage(bus);
    values.set(
      'memory:changes:c',
      Buffer.from(
        JSON.stringify({
          v: 1,
          agentId: 'agent-1',
          changes: [
            change('saved', 'saved', [], 'gone'),
            change('fixed-old', 'fixed', ['gone'], 'kept'),
            change('fixed-new', 'fixed', ['kept'], 'gone'),
            change('forgot', 'forgot', ['gone', 'kept']),
            change('other', 'saved', [], 'kept'),
          ],
        }),
      ),
    );

    await dropFromChanges(bus, ctx, 'agent-1', new Set(['gone']));

    const stored = JSON.parse(Buffer.from(values.get('memory:changes:c')!).toString('utf8')) as { changes: unknown[] };
    expect(stored.changes).toEqual([
      { id: 'forgot', at, kind: 'forgot', userId: 'u-1', before: [], erased: true },
      change('other', 'saved', [], 'kept'),
    ]);
    expect((await readMemoryChanges(bus, ctx, 'c')).map((c) => c.id)).toEqual(['other']);
    expect((await forgottenHere(bus, ctx, 'c')).map((c) => [c.id, c.at])).toEqual([['forgot', at]]);
    // A later write keeps the line that says when.
    await recordMemoryChange(bus, ctx, { id: 'next', at, kind: 'saved', before: [] });
    expect((await forgottenHere(bus, ctx, 'c')).map((c) => c.id)).toEqual(['forgot']);
  });
});
