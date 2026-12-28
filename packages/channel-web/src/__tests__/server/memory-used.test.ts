/**
 * TASK-628 — attaching `memory:recall-receipts` to the answer they belong to.
 *
 * Attribution is by TIME: a receipt stamped at `t` belongs to the exchange
 * opened by the last person turn at or before `t`, and the memories go on the
 * LAST assistant message (`agent` | `steps`) of that exchange.
 */
import { describe, it, expect } from 'vitest';
import {
  attachMemoryUsed,
  MEMORY_USED_MAX_STATEMENTS,
  parseRecallReceiptsReply,
  type MemoryUsedTurn,
} from '../../server/memory-used.js';
import type { ThreadMessage } from '../../lib/workspace-types.js';

function stmt(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    about: 'person',
    relation: 'prefers',
    value: `value-${id}`,
    when: '2026-09-01T00:00:00.000Z',
    ...over,
  };
}

const turns: MemoryUsedTurn[] = [
  { turnId: 'u1', role: 'user', createdAt: '2026-09-27T10:00:00.000Z' },
  { turnId: 'a1', role: 'assistant', createdAt: '2026-09-27T10:00:05.000Z' },
  { turnId: 'u2', role: 'user', createdAt: '2026-09-27T10:05:00.000Z' },
  { turnId: 'a2s', role: 'assistant', createdAt: '2026-09-27T10:05:03.000Z' },
  { turnId: 'tool2', role: 'tool', createdAt: '2026-09-27T10:05:04.000Z' },
  { turnId: 'a2', role: 'assistant', createdAt: '2026-09-27T10:05:09.000Z' },
];

function thread(): ThreadMessage[] {
  return [
    { kind: 'user', id: 'u1', text: 'first' },
    { kind: 'agent', id: 'a1', text: 'one', at: '2026-09-27T10:00:05.000Z' },
    { kind: 'user', id: 'u2', text: 'second' },
    {
      kind: 'steps',
      id: 'a2s',
      text: '',
      at: '2026-09-27T10:05:03.000Z',
      stepsLabel: 'Checked memory',
      steps: [],
    },
    { kind: 'agent', id: 'a2', text: 'two', at: '2026-09-27T10:05:09.000Z' },
  ];
}

function used(t: ThreadMessage[], id: string): unknown {
  const m = t.find((x) => x.id === id) as Record<string, unknown> | undefined;
  return m?.memoryUsed;
}

describe('attachMemoryUsed (TASK-628)', () => {
  it('attributes each receipt to its own exchange by time', () => {
    const out = attachMemoryUsed(
      thread(),
      turns,
      [
        { at: '2026-09-27T10:00:02.000Z', statements: [stmt('m1')] },
        { at: '2026-09-27T10:05:02.000Z', statements: [stmt('m2')] },
      ],
      'personal',
    );
    expect(used(out, 'a1')).toEqual({
      statements: [
        {
          id: 'm1',
          about: 'person',
          relation: 'prefers',
          value: 'value-m1',
          when: '2026-09-01T00:00:00.000Z',
        },
      ],
      visibility: 'personal',
    });
    expect((used(out, 'a2') as { statements: Array<{ id: string }> }).statements.map((s) => s.id)).toEqual(['m2']);
  });

  it('puts a multi-turn answer\'s memories on the FINAL assistant message only', () => {
    const out = attachMemoryUsed(
      thread(),
      turns,
      [{ at: '2026-09-27T10:05:03.500Z', statements: [stmt('m2')] }],
      undefined,
    );
    expect(used(out, 'a2s')).toBeUndefined();
    expect(used(out, 'a2')).toEqual({ statements: [expect.objectContaining({ id: 'm2' })] });
    expect(used(out, 'a1')).toBeUndefined();
  });

  it('drops a receipt whose exchange has no assistant message yet (live turn)', () => {
    const live: MemoryUsedTurn[] = [
      ...turns,
      { turnId: 'u3', role: 'user', createdAt: '2026-09-27T10:10:00.000Z' },
    ];
    const t: ThreadMessage[] = [...thread(), { kind: 'user', id: 'u3', text: 'third' }];
    const out = attachMemoryUsed(
      t,
      live,
      [{ at: '2026-09-27T10:10:02.000Z', statements: [stmt('m3')] }],
      undefined,
    );
    expect(out.some((m) => 'memoryUsed' in m)).toBe(false);
  });

  it('drops a receipt before any person turn, and one with an unparseable time', () => {
    const out = attachMemoryUsed(
      thread(),
      turns,
      [
        { at: '2026-09-27T09:00:00.000Z', statements: [stmt('early')] },
        { at: 'not-a-time', statements: [stmt('junk')] },
      ],
      undefined,
    );
    expect(out.some((m) => 'memoryUsed' in m)).toBe(false);
  });

  /*
    TASK-689 — a thread that OPENS WITH THE AGENT.

    The kickoff turn is in the raw `turns` but not in the thread (the builder
    skips it), and "person turn" is decided by the thread. So the kickoff opens
    no exchange: a receipt taken during the agent's greeting attaches to
    nothing (nobody asked anything), and the first real exchange still gets its
    own memories.

    VACUITY: this passes against the code before TASK-689 as well — the
    attribution function did not change. It is a characterization of the shape
    a hidden kickoff makes common, and it fails for the tempting wrong fix of
    re-deriving person turns from the raw `turns` (the greeting would then hang
    off the kickoff's exchange and grow a list).
  */
  it('(TASK-689) a hidden kickoff opens no exchange: the greeting gets none, the first real answer still does', () => {
    const rawTurns: MemoryUsedTurn[] = [
      { turnId: 'kick', role: 'user', createdAt: '2026-09-27T10:00:00.000Z' },
      { turnId: 'greet', role: 'assistant', createdAt: '2026-09-27T10:00:04.000Z' },
      { turnId: 'u1', role: 'user', createdAt: '2026-09-27T10:02:00.000Z' },
      { turnId: 'a1', role: 'assistant', createdAt: '2026-09-27T10:02:05.000Z' },
    ];
    const opensWithAgent: ThreadMessage[] = [
      { kind: 'agent', id: 'greet', text: 'Hey — I just came online.', at: '2026-09-27T10:00:04.000Z' },
      { kind: 'user', id: 'u1', text: 'hello Juniper' },
      { kind: 'agent', id: 'a1', text: 'Nice to meet you.', at: '2026-09-27T10:02:05.000Z' },
    ];
    const out = attachMemoryUsed(
      opensWithAgent,
      rawTurns,
      [
        { at: '2026-09-27T10:00:02.000Z', statements: [stmt('during-greeting')] },
        { at: '2026-09-27T10:02:02.000Z', statements: [stmt('m1')] },
      ],
      undefined,
    );
    expect(used(out, 'greet')).toBeUndefined();
    expect((used(out, 'a1') as { statements: Array<{ id: string }> }).statements.map((s) => s.id)).toEqual(['m1']);
  });

  it('merges two receipts in one exchange in order, deduped by id (first wins)', () => {
    const out = attachMemoryUsed(
      thread(),
      turns,
      [
        { at: '2026-09-27T10:05:02.000Z', statements: [stmt('m1'), stmt('m2', { value: 'first' })] },
        { at: '2026-09-27T10:05:06.000Z', statements: [stmt('m2', { value: 'second' }), stmt('m3')] },
      ],
      'team',
    );
    const got = used(out, 'a2') as { statements: Array<{ id: string; value: string }>; visibility: string };
    expect(got.statements.map((s) => s.id)).toEqual(['m1', 'm2', 'm3']);
    expect(got.statements[1]!.value).toBe('first');
    expect(got.visibility).toBe('team');
  });

  it('copies fields one at a time and drops malformed statements', () => {
    const out = attachMemoryUsed(
      thread(),
      turns,
      [
        {
          at: '2026-09-27T10:00:02.000Z',
          statements: [
            stmt('ok', {
              until: '2026-09-20T00:00:00.000Z',
              kind: 'preference',
              slot: 'coffee',
              aboutText: 'You',
              savedBy: 'person',
              closedSince: 'retracted',
              // Not on the wire contract — must not ride along.
              secret: 'leak',
              closedBy: 'x',
            }),
            stmt('bad-enums', { savedBy: 'robot', closedSince: 'vanished', kind: 7 }),
            { id: 'missing-value', about: 'a', relation: 'r', when: 'w' },
            { ...stmt(''), id: 42 },
            null,
            'nope',
          ],
        },
      ],
      undefined,
    );
    const got = used(out, 'a1') as { statements: Array<Record<string, unknown>> };
    expect(got.statements).toEqual([
      {
        id: 'ok',
        about: 'person',
        relation: 'prefers',
        value: 'value-ok',
        when: '2026-09-01T00:00:00.000Z',
        until: '2026-09-20T00:00:00.000Z',
        kind: 'preference',
        slot: 'coffee',
        aboutText: 'You',
        savedBy: 'person',
        closedSince: 'retracted',
      },
      {
        id: 'bad-enums',
        about: 'person',
        relation: 'prefers',
        value: 'value-bad-enums',
        when: '2026-09-01T00:00:00.000Z',
      },
    ]);
  });

  it('caps statements per message', () => {
    const many = Array.from({ length: MEMORY_USED_MAX_STATEMENTS + 20 }, (_, i) => stmt(`m${i}`));
    const out = attachMemoryUsed(
      thread(),
      turns,
      [{ at: '2026-09-27T10:00:02.000Z', statements: many }],
      undefined,
    );
    expect((used(out, 'a1') as { statements: unknown[] }).statements).toHaveLength(
      MEMORY_USED_MAX_STATEMENTS,
    );
  });

  it('ignores a receipt whose statements are all malformed (no empty list)', () => {
    const out = attachMemoryUsed(
      thread(),
      turns,
      [{ at: '2026-09-27T10:00:02.000Z', statements: [null, 3] }],
      undefined,
    );
    expect(out.some((m) => 'memoryUsed' in m)).toBe(false);
  });
});

describe('attachMemoryUsed: what a reply changed', () => {
  const row = (id: string, over: Record<string, unknown> = {}) => stmt(id, over);
  const change = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: 'c1',
    at: '2026-09-27T10:00:02.000Z',
    kind: 'forgot',
    before: [row('m1')],
    ...over,
  });
  const attach = (changes: unknown[], receipts: Parameters<typeof attachMemoryUsed>[2] = []) =>
    attachMemoryUsed(thread(), turns, receipts, 'personal', changes);
  const changed = (t: ThreadMessage[], id: string): unknown =>
    (t.find((x) => x.id === id) as unknown as Record<string, unknown> | undefined)?.memoryChanged;
  const anyChanged = (t: ThreadMessage[]) => t.some((m) => 'memoryChanged' in m);

  it('a change lands on the reply that made it, with no memories used in it', () => {
    const out = attach([
      change(),
      change({ id: 'c2', at: '2026-09-27T10:05:04.000Z', kind: 'saved', before: [], after: row('n') }),
    ]);
    expect(changed(out, 'a1')).toEqual([{ id: 'c1', kind: 'forgot', before: [row('m1')] }]);
    expect(changed(out, 'a2')).toEqual([{ id: 'c2', kind: 'saved', before: [], after: row('n') }]);
    expect(changed(out, 'a2s')).toBeUndefined();
    expect(out.some((m) => 'memoryUsed' in m)).toBe(false);
  });

  it('a change lands on the reply that made it, with some memories used in it', () => {
    const out = attach(
      [change({ kind: 'fixed', after: row('m2'), undone: true })],
      [{ at: '2026-09-27T10:00:03.000Z', statements: [stmt('used')] }],
    );
    expect(changed(out, 'a1')).toEqual([{ id: 'c1', kind: 'fixed', before: [row('m1')], after: row('m2'), undone: true }]);
    expect((used(out, 'a1') as { statements: Array<{ id: string }> }).statements.map((s) => s.id)).toEqual(['used']);
    expect(changed(out, 'a2')).toBeUndefined();
  });

  it('keeps the changes of one reply in the order they were made', () => {
    const out = attach([
      change({ at: '2026-09-27T10:05:02.000Z', before: [row('b')] }),
      change({ id: 'c2', at: '2026-09-27T10:05:06.000Z', before: [row('a')], final: true }),
    ]);
    expect(changed(out, 'a2')).toEqual([
      { id: 'c1', kind: 'forgot', before: [row('b')] },
      { id: 'c2', kind: 'forgot', before: [row('a')], final: true },
    ]);
  });

  it('a change while the reply is still being written waits for the next read', () => {
    const live: MemoryUsedTurn[] = [...turns, { turnId: 'u3', role: 'user', createdAt: '2026-09-27T10:10:00.000Z' }];
    const t: ThreadMessage[] = [...thread(), { kind: 'user', id: 'u3', text: 'third' }];
    const out = attachMemoryUsed(t, live, [], undefined, [change({ at: '2026-09-27T10:10:02.000Z' })]);
    expect(anyChanged(out)).toBe(false);
  });

  it('what isn\'t a change is left out, and the rest stays', () => {
    const bad = [
      null,
      'nope',
      // Without its id nobody can find it again.
      change({ id: undefined }),
      change({ id: 7 }),
      change({ id: '' }),
      change({ kind: 'renamed', after: row('m2') }),
      change({ kind: 'fixed' }),
      change({ kind: 'saved', before: [] }),
      change({ kind: 'saved', before: [], after: { id: 'x' } }),
      change({ kind: 'fixed', before: [], after: row('m2') }),
      change({ before: [] }),
      change({ before: 'm1' }),
      change({ before: [null] }),
      // One bad row among good ones: Undo has to bring back all it took.
      change({ before: [row('m1'), { id: 'm2' }] }),
      change({ at: 7 }),
      change({ at: 'not-a-time' }),
      change({ at: '2026-09-27T09:00:00.000Z' }),
    ];
    expect(anyChanged(attach(bad))).toBe(false);
    expect(changed(attach([...bad, change()]), 'a1')).toEqual([{ id: 'c1', kind: 'forgot', before: [row('m1')] }]);
  });

  it('copies only the fields it names', () => {
    const out = attach([
      change({
        undone: 'yes',
        final: 1,
        userId: 'u1',
        // A Forget has nothing afterwards.
        after: row('m9'),
        before: [row('m1', { secret: 'leak' })],
      }),
    ]);
    expect(changed(out, 'a1')).toStrictEqual([{ id: 'c1', kind: 'forgot', before: [row('m1')] }]);
  });

  it('parses the changes off the reply, and does without ones that aren\'t a list', () => {
    expect(parseRecallReceiptsReply({ receipts: [], changes: [1] })).toEqual({ receipts: [], changes: [1] });
    expect(parseRecallReceiptsReply({ receipts: [], changes: 'nope' })).toEqual({ receipts: [], changes: [] });
  });
});
