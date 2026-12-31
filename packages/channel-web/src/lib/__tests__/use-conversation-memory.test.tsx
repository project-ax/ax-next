import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  workspaceApi,
  type FactMemoryStatement,
  type MemoryEventFrame,
  type MemoryEventsEnd,
} from '../workspace-api';
import { saveFix, useConversationMemory, type SavedFix } from '../use-conversation-memory';
import type { MemoryChanged } from '../workspace-types';

vi.mock('../workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../workspace-api');
  return { ...actual, workspaceApi: { recallMemory: vi.fn(), memoryEvents: vi.fn(), correctMemory: vi.fn() } };
});

const recall = vi.mocked(workspaceApi.recallMemory);
const events = vi.mocked(workspaceApi.memoryEvents);

function st(id: string, over: Partial<FactMemoryStatement> = {}): FactMemoryStatement {
  return {
    id,
    about: 'user',
    relation: 'likes',
    value: id,
    when: '2026-09-01T00:00:00.000Z',
    ...over,
  };
}

/** A fix of `row`, saved as the memory `id`. */
function fixOf(row: FactMemoryStatement, id: string, value: string): SavedFix {
  return { row, id, value, saved: [{ id, value, replaced: [row.id] }] };
}

function page(...statements: FactMemoryStatement[]) {
  return { statements, degraded: [] };
}

/** A stream the test drives: push frames, then end it. */
function controllableStream() {
  let push: (f: MemoryEventFrame) => void = () => {};
  let finish: (end: MemoryEventsEnd) => void = () => {};
  events.mockImplementation((_c, onFrame, signal) => {
    push = onFrame;
    return new Promise<MemoryEventsEnd>((resolve) => {
      finish = resolve;
      signal?.addEventListener('abort', () => resolve('aborted'));
    });
  });
  return {
    push: (f: MemoryEventFrame) => act(() => push(f)),
    end: (e: MemoryEventsEnd) => act(() => finish(e)),
  };
}

const announce = (n: number) => `Learned ${n}.`;

function mount(conversationId: string | null = 'c1', enabled = true) {
  return renderHook(() =>
    useConversationMemory({ agentId: 'a1', conversationId, enabled, announce }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.useRealTimers());

describe('useConversationMemory', () => {
  it('reads the conversation feed newest first, as the first read (not new)', async () => {
    controllableStream();
    recall.mockResolvedValue(
      page(st('old', { when: '2026-01-01T00:00:00Z' }), st('new', { when: '2026-02-01T00:00:00Z' })),
    );
    const { result } = mount();
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(recall).toHaveBeenCalledWith('a1', { conversationId: 'c1' });
    expect(result.current.rows.map((r) => r.row.id)).toEqual(['new', 'old']);
    expect(result.current.rows.every((r) => r.batch === 0 && r.arrivedAt === null)).toBe(true);
    expect(result.current.unseen).toBe(0);
    expect(result.current.announcement).toBeNull();
  });

  it('turns a recorded frame into one batch on top: unseen, announced once', async () => {
    const s = controllableStream();
    recall.mockResolvedValueOnce(page(st('a')));
    const { result } = mount();
    await waitFor(() => expect(events).toHaveBeenCalled());

    recall.mockResolvedValueOnce(page(st('a'), st('b'), st('c')));
    await s.push({ kind: 'activity', state: 'recorded', statementIds: ['b', 'c'] });
    await waitFor(() => expect(result.current.rows).toHaveLength(3));
    expect(result.current.rows[0]?.batch).toBe(1);
    expect(result.current.rows[2]?.row.id).toBe('a');
    expect(result.current.unseen).toBe(2);
    expect(result.current.announcement).toEqual({ text: 'Learned 2.', seq: 1 });

    act(() => result.current.markSeen());
    expect(result.current.unseen).toBe(0);
  });

  it('follows the pass state from the snapshot and activity frames', async () => {
    const s = controllableStream();
    recall.mockResolvedValue(page());
    const { result } = mount();
    await waitFor(() => expect(events).toHaveBeenCalled());
    await s.push({ kind: 'status', extraction: 'ok', conversation: 'extracting' });
    expect(result.current.pass).toBe('extracting');
    await s.push({ kind: 'activity', state: 'failed', statementIds: [] });
    expect(result.current.pass).toBe('failed');
    await s.push({ kind: 'activity', state: 'paused', statementIds: [] });
    expect(result.current.extraction).toBe('paused');
    expect(result.current.pass).toBe('idle');
  });

  it('says not-enabled on a 503 stream, and never reads when memory is off', async () => {
    const s = controllableStream();
    recall.mockResolvedValue(page());
    const { result } = mount();
    await waitFor(() => expect(events).toHaveBeenCalled());
    await s.end('unavailable');
    expect(result.current.status).toBe('not-enabled');

    vi.clearAllMocks();
    const off = mount('c1', false);
    expect(off.result.current.status).toBe('not-enabled');
    expect(recall).not.toHaveBeenCalled();
  });

  it('says read-failed when the list cannot be read, and retry starts over', async () => {
    controllableStream();
    recall.mockRejectedValueOnce(new Error('boom'));
    const { result } = mount();
    await waitFor(() => expect(result.current.status).toBe('read-failed'));
    // An unread list gets no live stream stacked on it.
    expect(events).not.toHaveBeenCalled();

    recall.mockResolvedValueOnce(page(st('a')));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.rows).toHaveLength(1);
  });

  it('says read-failed when the stream will not open', async () => {
    const s = controllableStream();
    recall.mockResolvedValue(page());
    const { result } = mount();
    await waitFor(() => expect(events).toHaveBeenCalled());
    await s.end('failed');
    expect(result.current.status).toBe('read-failed');
  });

  it('is an honest empty list with no conversation yet, and opens nothing', () => {
    const { result } = mount(null);
    expect(result.current.status).toBe('ready');
    expect(result.current.rows).toEqual([]);
    expect(recall).not.toHaveBeenCalled();
    expect(events).not.toHaveBeenCalled();
  });

  it('keeps a fixed row listed in its new form after the feed stops returning it', async () => {
    const s = controllableStream();
    recall.mockResolvedValueOnce(page(st('a'), st('b')));
    const { result } = mount();
    await waitFor(() => expect(result.current.rows).toHaveLength(2));

    act(() => result.current.replaceRow('a', st('a2', { value: 'fixed' })));
    // The fixed row is a person's write with no conversation: the feed has neither.
    recall.mockResolvedValueOnce(page(st('b'), st('c')));
    await s.push({ kind: 'activity', state: 'recorded', statementIds: ['c'] });
    await waitFor(() => expect(result.current.rows).toHaveLength(3));
    expect(result.current.rows.map((r) => r.row.id)).toEqual(['c', 'a2', 'b']);
    expect(result.current.rows[1]?.row.value).toBe('fixed');
  });

  it('removeRow takes a row off for good, even if the feed still lists it', async () => {
    const s = controllableStream();
    recall.mockResolvedValueOnce(page(st('a'), st('b')));
    const { result } = mount();
    await waitFor(() => expect(result.current.rows).toHaveLength(2));
    act(() => result.current.removeRow('a'));
    recall.mockResolvedValueOnce(page(st('a'), st('b')));
    await s.push({ kind: 'activity', state: 'recorded', statementIds: [] });
    await waitFor(() => expect(recall).toHaveBeenCalledTimes(2));
    expect(result.current.rows.map((r) => r.row.id)).toEqual(['b']);
    expect(result.current.unseen).toBe(0);
  });

  it('keeps a shown list on screen when a background re-read fails', async () => {
    const s = controllableStream();
    recall.mockResolvedValueOnce(page(st('a'), st('b')));
    const { result } = mount();
    await waitFor(() => expect(result.current.rows).toHaveLength(2));
    recall.mockRejectedValueOnce(new Error('blip'));
    await s.push({ kind: 'activity', state: 'recorded', statementIds: ['c'] });
    await waitFor(() => expect(recall).toHaveBeenCalledTimes(2));
    await act(async () => {});
    // Known-good rows are not thrown away over a blip.
    expect(result.current.status).toBe('ready');
    expect(result.current.rows).toHaveLength(2);
  });

  it('keeps reconnecting when the re-read after a reconnect fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const s = controllableStream();
    recall.mockResolvedValueOnce(page(st('a')));
    const { result } = mount();
    await waitFor(() => expect(events).toHaveBeenCalledTimes(1));
    recall.mockRejectedValueOnce(new Error('blip'));
    await s.end('ended');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    // The stream is not gated on one feed read succeeding.
    await waitFor(() => expect(events).toHaveBeenCalledTimes(2));
    expect(result.current.rows).toHaveLength(1);
  });

  it('reconnects after the stream ends, and a row recorded meanwhile is a batch', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const s = controllableStream();
    recall.mockResolvedValueOnce(page());
    const { result } = mount();
    await waitFor(() => expect(events).toHaveBeenCalledTimes(1));
    recall.mockResolvedValueOnce(page(st('late')));
    await s.end('ended');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    await waitFor(() => expect(events).toHaveBeenCalledTimes(2));
    expect(result.current.rows[0]?.row.id).toBe('late');
    expect(result.current.unseen).toBe(1);
  });
});

/*
  TASK-643: one ledger of fixes for the conversation, written by the rail and
  by "Memories used" under a reply alike.
*/
describe('useConversationMemory — the fix ledger', () => {
  it('records a fix and swaps the listed row for its fixed form, in place', async () => {
    controllableStream();
    recall.mockResolvedValueOnce(page(st('a', { value: 'Boston', sourceTurnId: 't1' }), st('b')));
    const { result } = mount();
    await waitFor(() => expect(result.current.rows).toHaveLength(2));

    // "Memories used" hands in ITS copy of the row, which carries no source turn.
    act(() =>
      result.current.recordFix(fixOf(st('a', { value: 'Boston' }), 'a2', 'Denver')),
    );
    expect(result.current.fixes.get('a')).toEqual({ id: 'a2', value: 'Denver' });
    expect(result.current.rows.map((r) => r.row.id)).toEqual(['a2', 'b']);
    // The rail keeps its own fields (the source link) on the fixed row.
    expect(result.current.rows[0]?.row).toMatchObject({ id: 'a2', value: 'Denver', sourceTurnId: 't1' });
    // As the server has it: the person's own word, from now.
    expect(result.current.rows[0]?.row.savedBy).toBe('person');
    expect(Date.now() - Date.parse(result.current.rows[0]!.row.when)).toBeLessThan(60_000);
  });

  it('records a fix to a row the rail does not list, without adding it to the list', async () => {
    controllableStream();
    recall.mockResolvedValueOnce(page(st('b')));
    const { result } = mount();
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    act(() => result.current.recordFix(fixOf(st('elsewhere'), 'e2', 'x')));
    expect(result.current.fixes.has('elsewhere')).toBe(true);
    expect(result.current.rows.map((r) => r.row.id)).toEqual(['b']);
  });

  it('nor is it kept listed after an Undo, once the feed has had it and has it no more', async () => {
    const stream = controllableStream();
    recall.mockResolvedValueOnce(page(st('b')));
    const { result } = mount();
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    const fix = fixOf(st('elsewhere'), 'e2', 'x');
    act(() => result.current.recordFix(fix));
    act(() => result.current.undoFix(fix));
    recall.mockResolvedValueOnce(page(st('b'), st('elsewhere')));
    stream.push({ kind: 'activity', state: 'recorded', statementIds: ['elsewhere'] });
    await waitFor(() => expect(result.current.rows).toHaveLength(2));
    recall.mockResolvedValueOnce(page(st('b')));
    stream.push({ kind: 'activity', state: 'recorded', statementIds: [] });
    await waitFor(() => expect(result.current.rows.map((r) => r.row.id)).toEqual(['b']));
  });

  it('a read that still has the correction after its Undo doesn’t list it again', async () => {
    const stream = controllableStream();
    recall.mockResolvedValueOnce(page(st('a'), st('b')));
    const { result } = mount();
    await waitFor(() => expect(result.current.rows).toHaveLength(2));
    const fix = fixOf(st('a'), 'e1', 'x');
    act(() => result.current.recordFix(fix));
    act(() => result.current.undoFix(fix));
    recall.mockResolvedValueOnce(page(st('e1'), st('b'), st('c')));
    stream.push({ kind: 'activity', state: 'recorded', statementIds: ['c'] });
    await waitFor(() => expect(result.current.rows).toHaveLength(3));
    expect(result.current.rows.map((r) => r.row.id)).toEqual(['c', 'a', 'b']);
  });

  it('undoFix drops the entry and puts back the row the rail listed, not the caller’s copy', async () => {
    controllableStream();
    const listed = st('a', { value: 'Boston', sourceTurnId: 't1' });
    recall.mockResolvedValueOnce(page(listed));
    const { result } = mount();
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    const fix = fixOf(st('a', { value: 'Boston' }), 'a2', 'Denver');
    act(() => result.current.recordFix(fix));
    act(() => result.current.undoFix(fix));
    expect(result.current.fixes.has('a')).toBe(false);
    expect(result.current.rows.map((r) => r.row)).toEqual([listed]);
  });

  describe('one correction in the place of two memories', () => {
    /** As the Memory page tells it: a fix for each memory behind the sentence, all with the one that was saved. */
    const fixes = [fixOf(st('a'), 'n', 'N'), fixOf(st('c'), 'n', 'N')];
    async function corrected() {
      const stream = controllableStream();
      recall.mockResolvedValueOnce(page(...['a', 'b', 'c', 'd'].map((id) => st(id, { sourceTurnId: `t-${id}` }))));
      const { result } = mount();
      await waitFor(() => expect(result.current.rows).toHaveLength(4));
      act(() => fixes.forEach((fix) => result.current.recordFix(fix)));
      const said = () => result.current.rows.map((r) => `${r.row.id}: ${r.row.value}`);
      return { stream, result, said, undo: () => act(() => fixes.forEach((fix) => result.current.undoFix(fix))) };
    }

    it('is listed once, where the first of them was, and each is there again after its Undo', async () => {
      const { result, said, undo } = await corrected();
      expect(said()).toEqual(['n: N', 'b: b', 'd: d']);
      expect([...result.current.fixes.keys()]).toEqual(['a', 'c']);
      undo();
      expect(said()).toEqual(['a: a', 'b: b', 'c: c', 'd: d']);
      expect(result.current.rows.map((r) => r.row.sourceTurnId)).toEqual(['t-a', 't-b', 't-c', 't-d']);
      expect(result.current.fixes.size).toBe(0);
    });

    it('a batch that lands meanwhile changes nothing about that, and after the Undo both go by what is read', async () => {
      const { stream, said, undo } = await corrected();
      recall.mockResolvedValueOnce(page(st('b'), st('d'), st('e')));
      stream.push({ kind: 'activity', state: 'recorded', statementIds: ['e'] });
      await waitFor(() => expect(said()).toEqual(['e: e', 'n: N', 'b: b', 'd: d']));
      undo();
      expect(said()).toEqual(['e: e', 'a: a', 'b: b', 'c: c', 'd: d']);
      recall.mockResolvedValueOnce(page(...['a', 'b', 'c', 'd', 'e'].map((id) => st(id, { value: `${id} now` }))));
      stream.push({ kind: 'activity', state: 'recorded', statementIds: [] });
      await waitFor(() => expect(said()).toEqual(['e: e now', 'a: a now', 'b: b now', 'c: c now', 'd: d now']));
    });

    it('is corrected again, and that is taken back', async () => {
      const { result, said, undo } = await corrected();
      const again = fixOf(st('n'), 'n2', 'N2');
      act(() => result.current.recordFix(again));
      expect(said()).toEqual(['n2: N2', 'b: b', 'd: d']);
      act(() => result.current.undoFix(again));
      expect(said()).toEqual(['n: N', 'b: b', 'd: d']);
      undo();
      expect(said()).toEqual(['a: a', 'b: b', 'c: c', 'd: d']);
    });

    it('is forgotten as one, and comes back as one', async () => {
      const { result, said } = await corrected();
      act(() => result.current.recordForget?.(st('n')));
      expect(said()).toEqual(['b: b', 'd: d']);
      act(() => result.current.undoForget?.(st('n')));
      expect(said()).toEqual(['n: N', 'b: b', 'd: d']);
      act(() => result.current.removeRow('n'));
      expect(said()).toEqual(['b: b', 'd: d']);
    });

    it('when only one of them is of this chat, that one comes back', async () => {
      controllableStream();
      recall.mockResolvedValueOnce(page(st('c'), st('b')));
      const { result } = mount();
      await waitFor(() => expect(result.current.rows).toHaveLength(2));
      act(() => fixes.forEach((fix) => result.current.recordFix(fix)));
      expect(result.current.rows.map((r) => r.row.id)).toEqual(['n', 'b']);
      act(() => fixes.forEach((fix) => result.current.undoFix(fix)));
      expect(result.current.rows.map((r) => r.row.id)).toEqual(['c', 'b']);
    });
  });

  it('shares settings Forget and Undo without losing a corrected conversation row or restarting its feed', async () => {
    recall.mockResolvedValue({ statements: [st('a', { value: 'Boston' })], degraded: [] });
    const { result } = renderHook(() => useConversationMemory({
      agentId: 'a1', conversationId: 'c1', enabled: true, announce,
    }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    act(() => result.current.recordFix(fixOf(st('a'), 'a2', 'Denver')));
    const corrected = result.current.rows[0]!;
    const subscriptions = events.mock.calls.length;
    act(() => result.current.recordForget?.(corrected.row));
    expect(result.current.rows).toEqual([]);
    act(() => result.current.undoForget?.(corrected.row));
    expect(result.current.rows).toEqual([corrected]);
    expect(events.mock.calls).toHaveLength(subscriptions);
  });

  it('restores a settings-forgotten original after a recorded feed refresh before Undo', async () => {
    const stream = controllableStream();
    const original = st('a', { value: 'Boston', sourceTurnId: 't1' });
    recall.mockResolvedValue(page(original));
    const { result } = mount();
    await waitFor(() => expect(events).toHaveBeenCalled());
    const originalLearned = result.current.rows[0]!;
    act(() => result.current.recordForget?.(original));
    expect(result.current.rows).toEqual([]);
    recall.mockResolvedValue(page(st('new')));
    stream.push({ kind: 'activity', state: 'recorded', statementIds: ['new'] });
    await waitFor(() => expect(result.current.rows.map((r) => r.row.id)).toEqual(['new']));
    act(() => result.current.undoForget?.(original));
    expect(result.current.rows).toContainEqual(originalLearned);
    expect(events).toHaveBeenCalledTimes(1);
  });

  it('a Forget of the rail’s own is known everywhere at once, and stays listed for its receipt until that is gone', async () => {
    const stream = controllableStream();
    recall.mockResolvedValue(page(st('a'), st('b')));
    const { result } = mount();
    await waitFor(() => expect(events).toHaveBeenCalled());
    const listed = () => result.current.rows.map((r) => r.row.id);
    act(() => result.current.forgetRow(st('a')));
    expect(result.current.forgotten?.has('a')).toBe(true);
    expect(listed()).toEqual(['a', 'b']);

    // Something new is learned meanwhile, and the list that is read has it no more.
    recall.mockResolvedValue(page(st('b'), st('new')));
    await stream.push({ kind: 'activity', state: 'recorded', statementIds: ['new'] });
    await waitFor(() => expect(listed()).toContain('new'));
    expect(listed()).toContain('a');

    act(() => result.current.removeRow('a'));
    expect(listed()).not.toContain('a');
    expect(result.current.forgotten?.has('a')).toBe(true);
  });

  it('only the last one forgotten in the rail has a receipt there', async () => {
    controllableStream();
    recall.mockResolvedValue(page(st('a'), st('b')));
    const { result } = mount();
    await waitFor(() => expect(result.current.rows).toHaveLength(2));
    const listed = () => result.current.rows.map((r) => r.row.id);
    act(() => result.current.forgetRow(st('a')));
    act(() => result.current.forgetRow(st('b')));
    expect(listed()).toEqual(['b']);
    // Undone, and then forgotten where the receipt is somewhere else.
    act(() => result.current.undoForget?.(st('b')));
    expect(listed()).toEqual(['b']);
    act(() => result.current.recordForget?.(st('b')));
    expect(listed()).toEqual([]);
  });

  it('saveFix answers with what the server saved, not with what it was sent', async () => {
    vi.mocked(workspaceApi.correctMemory).mockResolvedValue({ saved: [{ id: 'a2', value: 'Denver', replaced: ['a'] }] });
    const row = st('a', { relation: 'lives_in', value: 'Boston' });
    await expect(saveFix('a1', row, 'Lives in: Denver')).resolves.toEqual({
      row, id: 'a2', value: 'Denver', saved: [{ id: 'a2', value: 'Denver', replaced: ['a'] }],
    });
    expect(workspaceApi.correctMemory).toHaveBeenCalledWith('a1', { ids: ['a'], value: 'Lives in: Denver' });
  });

  it('keeps the ledger through a retry, and starts over for another conversation', async () => {
    controllableStream();
    recall.mockResolvedValue(page(st('a')));
    const { result, rerender } = renderHook(
      ({ conversationId }: { conversationId: string }) =>
        useConversationMemory({ agentId: 'a1', conversationId, enabled: true, announce }),
      { initialProps: { conversationId: 'c1' } },
    );
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    act(() => result.current.recordFix(fixOf(st('a'), 'a2', 'x')));

    act(() => result.current.retry());
    await waitFor(() => expect(recall).toHaveBeenCalledTimes(2));
    expect(result.current.fixes.has('a')).toBe(true);

    rerender({ conversationId: 'c2' });
    await waitFor(() => expect(result.current.fixes.size).toBe(0));
  });
});

/** What a reply changed, and an Undo under it (`MemoryChanges`): the stream says nothing about either. */
describe('useConversationMemory — after a reply changed memory, or its Undo did', () => {
  const fixed: MemoryChanged = { id: 'c1', kind: 'fixed', before: [st('a')], after: st('b'), undone: true };
  const ids = (result: { current: ReturnType<typeof useConversationMemory> }) => result.current.rows.map((r) => r.row.id);

  async function mounted(...listed: FactMemoryStatement[]) {
    const stream = controllableStream();
    recall.mockResolvedValueOnce(page(...listed));
    const { result } = mount();
    await waitFor(() => expect(events).toHaveBeenCalled());
    return { stream, result };
  }

  it('reads the list again: what the change wrote goes and what it took out comes back, as nothing new', async () => {
    const { result } = await mounted(st('z'), st('b'));
    recall.mockResolvedValueOnce(page(st('z'), st('a')));
    await act(async () => result.current.followChanges([fixed]));
    expect(ids(result)).toEqual(['z', 'a']);
    expect(result.current.unseen).toBe(0);
    expect(result.current.announcement).toBeNull();
    expect(result.current.rows.every((r) => r.batch === 0 && r.arrivedAt === null)).toBe(true);
    expect(events).toHaveBeenCalledTimes(1);
  });

  it('also when nothing was undone', async () => {
    const { result } = await mounted(st('z'), st('b'));
    recall.mockResolvedValueOnce(page(st('z')));
    await act(async () => result.current.followChanges([]));
    expect(ids(result)).toEqual(['z']);
  });

  it('when that read fails, the list stays as it was', async () => {
    const { result } = await mounted(st('z'));
    recall.mockRejectedValueOnce(new Error('offline'));
    await act(async () => result.current.followChanges([fixed]));
    expect(ids(result)).toEqual(['z']);
    expect(result.current.status).toBe('ready');
  });

  it('a list that couldn’t be read stays so: nobody is shown a part of it', async () => {
    controllableStream();
    recall.mockRejectedValueOnce(new Error('offline'));
    const { result } = mount();
    await waitFor(() => expect(result.current.status).toBe('read-failed'));
    recall.mockResolvedValue(page(st('a'), st('y'), st('z')));
    await act(async () => result.current.followChanges([fixed]));
    expect(result.current.status).toBe('read-failed');
    expect(ids(result)).toEqual([]);
    act(() => result.current.retry());
    await waitFor(() => expect(ids(result)).toEqual(['a', 'y', 'z']));
  });

  it('nor is a list whose stream has gone called whole, before that read or during it', async () => {
    const { stream, result } = await mounted(st('z'));
    let land = () => {};
    recall.mockReturnValueOnce(new Promise((done) => { land = () => done(page(st('z'), st('a'))); }));
    await act(async () => result.current.followChanges([fixed]));
    await stream.end('failed');
    expect(result.current.status).toBe('read-failed');
    await act(async () => land());
    expect(result.current.status).toBe('read-failed');
    recall.mockResolvedValue(page(st('z'), st('a')));
    await act(async () => result.current.followChanges([fixed]));
    expect(result.current.status).toBe('read-failed');
  });

  it('while the list is read for the first time, it is read once more after that: the first can be from before the Undo', async () => {
    controllableStream();
    let land = () => {};
    recall.mockReturnValueOnce(new Promise((done) => { land = () => done(page(st('b'))); }));
    recall.mockResolvedValueOnce(page(st('a')));
    const { result } = mount();
    await act(async () => result.current.followChanges([fixed]));
    await act(async () => land());
    await waitFor(() => expect(ids(result)).toEqual(['a']));
    expect(result.current.unseen).toBe(0);
  });

  it('what it took out comes back also when it was forgotten here before, which keeps a memory off the list', async () => {
    const { result } = await mounted(st('a'), st('z'));
    act(() => result.current.removeRow('a'));
    recall.mockResolvedValue(page(st('a'), st('z')));
    await act(async () => result.current.followChanges([]));
    expect(ids(result)).toEqual(['z']);
    await act(async () => result.current.followChanges([{ id: 'c2', kind: 'forgot', before: [st('a')], undone: true }]));
    expect(ids(result)).toEqual(['z', 'a']);
  });

  it('and when that was in the rail, whose receipt has gone', async () => {
    const { result } = await mounted(st('a'), st('z'));
    act(() => result.current.forgetRow(st('a')));
    act(() => result.current.removeRow('a'));
    recall.mockResolvedValue(page(st('a'), st('z')));
    await act(async () => result.current.followChanges([{ id: 'c2', kind: 'forgot', before: [st('a')], undone: true }]));
    expect(ids(result)).toEqual(['z', 'a']);
    expect(result.current.forgotten?.has('a')).toBe(false);
  });

  it('and when it was forgotten in settings before, which hides it', async () => {
    const { result } = await mounted(st('a'), st('z'));
    act(() => result.current.recordForget?.(st('a')));
    recall.mockResolvedValueOnce(page(st('z')));
    await act(async () => result.current.followChanges([]));
    expect(ids(result)).toEqual(['z']);
    expect(result.current.forgotten?.has('a')).toBe(true);

    recall.mockResolvedValueOnce(page(st('a'), st('z')));
    await act(async () => result.current.followChanges([{ id: 'c2', kind: 'forgot', before: [st('a')], undone: true }]));
    expect(ids(result)).toEqual(['a', 'z']);
    expect(result.current.forgotten?.has('a')).toBe(false);

    // Forgotten again, by a reply: the list goes by what is read, and nothing keeps it.
    recall.mockResolvedValueOnce(page(st('z')));
    await act(async () => result.current.followChanges([]));
    expect(ids(result)).toEqual(['z']);
  });

  it('but a read from before that Forget doesn’t show it', async () => {
    const { result } = await mounted(st('a'), st('z'));
    let land = () => {};
    recall.mockReturnValueOnce(new Promise((done) => { land = () => done(page(st('a'), st('z'))); }));
    await act(async () => result.current.followChanges([]));
    act(() => result.current.recordForget?.(st('a')));
    await act(async () => land());
    expect(ids(result)).toEqual(['z']);
  });

  it('what the change wrote goes also when a fix of it was undone here, which keeps a memory listed', async () => {
    const { result } = await mounted(st('b'));
    const fix = fixOf(st('b'), 'f', 'F');
    act(() => result.current.recordFix(fix));
    act(() => result.current.undoFix(fix));
    expect(ids(result)).toEqual(['b']);
    recall.mockResolvedValueOnce(page(st('a')));
    await act(async () => result.current.followChanges([fixed]));
    expect(ids(result)).toEqual(['a']);
  });

  // A row the person fixed here is kept listed whatever the feed says.
  it.each<[string, MemoryChanged, FactMemoryStatement[]]>([
    ['forgot', { id: 'c3', kind: 'forgot', before: [st('f')] }, []],
    ['fixed', { id: 'c4', kind: 'fixed', before: [st('f')], after: st('g') }, [st('g')]],
  ])('what a reply %s goes, also when a fix here keeps it listed', async (_kind, change, left) => {
    const { result } = await mounted(st('b'));
    act(() => result.current.recordFix(fixOf(st('b'), 'f', 'F')));
    expect(ids(result)).toEqual(['f']);
    recall.mockResolvedValueOnce(page(...left));
    await act(async () => result.current.followChanges([change]));
    expect(ids(result)).toEqual(left.map((r) => r.id));
    expect(result.current.unseen).toBe(0);
    expect(result.current.announcement).toBeNull();
  });

  it('several changes are one read', async () => {
    const { result } = await mounted(st('a'), st('b'));
    recall.mockResolvedValueOnce(page());
    const forgot = (id: string): MemoryChanged => ({ id: `c-${id}`, kind: 'forgot', before: [st(id)] });
    await act(async () => result.current.followChanges([forgot('a'), forgot('b')]));
    expect(ids(result)).toEqual([]);
    expect(recall).toHaveBeenCalledTimes(2);
  });
});
