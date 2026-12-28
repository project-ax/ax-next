/** What was undone here, in a chat that was read before that, or while it was on its way. */
import { describe, expect, it } from 'vitest';
import { groupReplies, type ThreadItem } from '../reply-groups';
import { withUndone, type UndoneChange } from '../undone-changes';
import type { MemoryChanged, MemoryUsedStatement, ThreadMessage } from '../workspace-types';

const m = (id: string, over: Partial<MemoryUsedStatement> = {}): MemoryUsedStatement => ({
  id,
  about: 'user',
  relation: 'likes',
  value: id,
  when: '2026-09-01T00:00:00.000Z',
  ...over,
});
const forgot = (...ids: string[]): MemoryChanged => ({ kind: 'forgot', before: ids.map((id) => m(id)) });
const fixed = (from: string, to: string): MemoryChanged => ({ kind: 'fixed', before: [m(from)], after: m(to) });
const saved = (id: string): MemoryChanged => ({ kind: 'saved', before: [], after: m(id) });

const reply = (id: string, ...memoryChanged: MemoryChanged[]): ThreadMessage => ({ kind: 'agent', id, text: 'Done.', at: '', memoryChanged });
const used = (id: string, ...statements: MemoryUsedStatement[]): ThreadMessage => ({ kind: 'agent', id, text: 'So.', at: '', memoryUsed: { statements } });

/** Each change of each reply, as the reader has it. */
const changes = (items: ThreadItem[]) =>
  items.flatMap((item) => {
    const told = item.kind === 'reply' ? item : item.message;
    return 'memoryChanged' in told ? (told.memoryChanged ?? []) : [];
  });
const isUndone = (items: ThreadItem[]) => changes(items).map((c) => c.undone === true);
const since = (items: ThreadItem[]) =>
  items.flatMap((item) => {
    const told = item.kind === 'reply' ? item : item.message;
    return 'memoryUsed' in told ? (told.memoryUsed?.statements ?? []).map((row) => row.closedSince) : [];
  });
const read = (thread: ThreadMessage[], undone: UndoneChange[], forgottenNow: string[] = [], fixedNow: string[] = []) =>
  withUndone(groupReplies(thread), { undone, forgotten: new Set(forgottenNow), fixes: new Map(fixedNow.map((id) => [id, {}])) });

describe('withUndone', () => {
  it('leaves the chat as it is when nothing was done here', () => {
    const items = groupReplies([reply('r1', forgot('a'))]);
    expect(withUndone(items, { undone: [], fixes: new Map() })).toBe(items);
  });

  // The server would answer that there is nothing to undo, which is also its answer to a second press.
  it('what a person has fixed or forgotten since then can’t be undone any more', () => {
    const thread = [reply('r1', fixed('a', 'b'), saved('c'), forgot('d'))];
    const isFinal = (forgottenNow: string[], fixedNow: string[]) => changes(read(thread, [], forgottenNow, fixedNow)).map((c) => c.final === true);
    expect(isFinal([], ['b', 'c'])).toEqual([true, true, false]);
    // A saved memory that is forgotten already is what its Undo would do.
    expect(isFinal(['b', 'c'], [])).toEqual([true, false, false]);
    expect(isFinal([], [])).toEqual([false, false, false]);
  });

  it('that is not said of one that was undone here, which took out what it wrote', () => {
    const [change] = changes(read([reply('r1', fixed('a', 'b'))], [{ turnId: 'r1', change: fixed('a', 'b') }], ['b']));
    expect(change).toEqual({ ...fixed('a', 'b'), undone: true });
  });

  it('marks the change by its memories, whatever order they come in, and no other', () => {
    const items = read([reply('r1', forgot('a', 'b'), saved('c'), forgot('a'))], [{ turnId: 'r1', change: forgot('b', 'a') }]);
    expect(isUndone(items)).toEqual([true, false, false]);
  });

  it('knows its reply when that went on and became one of several turns', () => {
    const steps: ThreadMessage = { kind: 'steps', id: 'r2', text: '', at: '', stepsLabel: '', steps: [{ text: 'Ran a command', status: 'done' }], memoryChanged: [saved('c')] };
    expect(isUndone(read([reply('r1', forgot('a')), steps], [{ turnId: 'r1', change: forgot('a') }]))).toEqual([true, false]);
  });

  it('not the same change in another reply, before it or after it', () => {
    const thread = [reply('r1', forgot('a')), { kind: 'user', id: 'u', text: 'And?' } as const, reply('r2', forgot('a'))];
    expect(isUndone(read(thread, [{ turnId: 'r1', change: forgot('a') }]))).toEqual([true, false]);
  });

  it('a memory that is back is not closed under the replies that used it', () => {
    const thread = [used('r0', m('a', { closedSince: 'replaced' }), m('z', { closedSince: 'forgotten' })), reply('r1', fixed('a', 'b'))];
    expect(since(read(thread, [{ turnId: 'r1', change: fixed('a', 'b') }]))).toEqual([undefined, 'forgotten']);
  });

  it('but it is when a later reply, or the person, took it out again', () => {
    const thread = [used('r0', m('a', { closedSince: 'forgotten' })), reply('r1', forgot('a')), reply('r2', forgot('a'))];
    const undone = [{ turnId: 'r1', change: forgot('a') }];
    expect(since(read(thread, undone))).toEqual(['forgotten']);
    expect(since(read(thread.slice(0, 2), undone, ['a']))).toEqual(['forgotten']);
  });

  it('what an earlier reply saved stands again when the later reply that forgot it is undone', () => {
    const thread = [reply('r1', { ...saved('a'), undone: true }), reply('r2', { ...fixed('x', 'b'), final: true }), reply('r3', forgot('a', 'b'))];
    const items = read(thread, [{ turnId: 'r3', change: forgot('a', 'b') }]);
    expect(isUndone(items)).toEqual([false, false, true]);
    expect(changes(items).map((c) => c.final)).toEqual([undefined, undefined, undefined]);
  });

  it('and one that forgot the same is undone with it', () => {
    const items = read([reply('r1', forgot('a')), reply('r2', forgot('a', 'b'))], [{ turnId: 'r2', change: forgot('a', 'b') }]);
    expect(isUndone(items)).toEqual([true, true]);
  });
});
