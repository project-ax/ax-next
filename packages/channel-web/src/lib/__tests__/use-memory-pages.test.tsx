import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lineKey, type MemoryRow } from '../memory-pages';
import { useFixLedger } from '../use-conversation-memory';
import { useMemoryPages } from '../use-memory-pages';
import { RequestTimeoutError } from '../http';
import { workspaceApi, WorkspaceApiError } from '../workspace-api';
import type { MemoryPages, PageMemory } from '../workspace-types';

vi.mock('../workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../workspace-api');
  return {
    ...actual,
    workspaceApi: {
      readMemoryPages: vi.fn(),
      correctMemory: vi.fn(),
      uncorrectMemory: vi.fn(),
      forgetMemory: vi.fn(),
      forgetMemoryThing: vi.fn(),
      unforgetMemory: vi.fn(),
    },
  };
});
const api = vi.mocked(workspaceApi);

const row = (id: string, value = `value of ${id}`): PageMemory => ({ id, aboutText: 'Fellside', relation: 'note', value, when: '2026-12-01T09:00:00.000Z' });
const [m1, m2, m3, m4] = [row('m1'), row('m2'), row('m3'), row('m4')] as const;

type Thing = MemoryPages['topics'][number]['things'][number];
const thing = (id: string, name: string, sentences: Thing['sentences'], more: PageMemory[] = []): Thing => ({ id, name, over: false, sentences, more });

function pagesOf(things: Thing[], over: Partial<MemoryPages> = {}): MemoryPages {
  return {
    shared: false,
    canChange: true,
    sorting: 'idle',
    total: 9,
    unsorted: 0,
    topics: things.length === 0 ? [] : [{ id: 'customers', name: 'Customers and partners', things, told: [m4] }],
    emptyTopics: [],
    forgotten: [],
    ...over,
  };
}
const fellside = thing('t1', 'Fellside', [{ text: 'Fellside renews in March.', memories: [m1, m2] }], [m3]);
const FELLSIDE = { id: 't1', name: 'Fellside' };
const PAGES = pagesOf([fellside]);
const WORKING: MemoryPages = { ...PAGES, sorting: 'working' };
const LINE = lineKey([m1, m2]);

const status = (code: number) => new WorkspaceApiError('/agents/a1/memory/pages', code);

function open(page: string | null = 'memory') {
  return renderHook(
    (props: { page: string | null }) => {
      const ledger = useFixLedger('a1');
      return { read: useMemoryPages('a1', props.page, ledger), ledger };
    },
    { initialProps: { page } },
  );
}
type View = ReturnType<typeof open>;

/** Lets everything that was answered already arrive. */
const settle = () => act(() => vi.advanceTimersByTimeAsync(0));
const seconds = (n: number) => act(() => vi.advanceTimersByTimeAsync(n * 1000));
const at = (view: View, key: string) => view.result.current.read.at(key.split(' ').map((id) => ({ id })));
const reads = () => api.readMemoryPages.mock.calls.length;

async function opened(pages: MemoryPages = PAGES): Promise<View> {
  api.readMemoryPages.mockResolvedValue(pages);
  const view = open();
  await settle();
  expect(view.result.current.read.pages).toEqual(pages);
  return view;
}
const forget = (view: View, memories: readonly MemoryRow[], key = lineKey(memories)) => act(() => view.result.current.read.forget(key, memories));
const save = (view: View, memories: readonly MemoryRow[], text: string, key = lineKey(memories)) =>
  act(() => view.result.current.read.save(key, memories, text));
const undo = (view: View) => act(() => view.result.current.read.undo());

function tabIs(state: 'visible' | 'hidden') {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
}

/** An answer the test gives when it wants to. */
function later<T>() {
  let give!: (value: T) => void;
  let fail!: (error: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    give = resolve;
    fail = reject;
  });
  return { promise, give, fail };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  api.forgetMemory.mockResolvedValue({ forgotten: true });
  api.unforgetMemory.mockResolvedValue({ restored: [] });
  api.uncorrectMemory.mockResolvedValue({ undone: true });
  api.correctMemory.mockImplementation((_agent, { ids, value }) => Promise.resolve({ saved: [{ id: `n-${ids[0]}`, value, replaced: ids }] }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('reading', () => {
  it('reads nothing until the page is open, and once then, whichever topic is opened next', async () => {
    api.readMemoryPages.mockResolvedValue(PAGES);
    const view = open(null);
    await seconds(60);
    expect(reads()).toBe(0);
    view.rerender({ page: 'memory' });
    expect(view.result.current.read.pages).toBeNull();
    await settle();
    expect(view.result.current.read.pages).toEqual(PAGES);
    view.rerender({ page: 'memory/customers' });
    view.rerender({ page: 'memory' });
    await seconds(60);
    expect(reads()).toBe(1);
    expect(api.readMemoryPages).toHaveBeenCalledWith('a1');
  });

  it('starts over when it is opened again, without what it had, and drops the answer to a page that was closed', async () => {
    const view = await opened();
    view.rerender({ page: null });
    expect(view.result.current.read.pages).toBeNull();
    const slow = later<MemoryPages>();
    api.readMemoryPages.mockReturnValue(slow.promise);
    view.rerender({ page: 'memory' });
    expect(view.result.current.read.pages).toBeNull();
    view.rerender({ page: null });
    slow.give(PAGES);
    await settle();
    expect(view.result.current.read.pages).toBeNull();
    expect(reads()).toBe(2);
  });

  it('polls only while it is sorting', async () => {
    const view = await opened(WORKING);
    await seconds(4.9);
    expect(reads()).toBe(1);
    await seconds(0.1);
    expect(reads()).toBe(2);
    api.readMemoryPages.mockResolvedValue(PAGES);
    await seconds(5);
    expect(view.result.current.read.pages).toEqual(PAGES);
    await seconds(60);
    expect(reads()).toBe(3);
  });

  it('not in a hidden tab', async () => {
    await opened(WORKING);
    tabIs('hidden');
    await seconds(60);
    expect(reads()).toBe(1);
    tabIs('visible');
    await seconds(5);
    expect(reads()).toBe(2);
  });

  it('asks nothing more while an answer is out, and nothing at all once it is closed', async () => {
    const view = await opened(WORKING);
    api.readMemoryPages.mockReturnValue(new Promise(() => {}));
    await seconds(25);
    expect(reads()).toBe(2);
    view.rerender({ page: null });
    await seconds(60);
    expect(reads()).toBe(2);
  });

  it('keeps what is there when a later read fails', async () => {
    const view = await opened(WORKING);
    api.readMemoryPages.mockRejectedValue(status(503));
    await seconds(5);
    expect(view.result.current.read).toMatchObject({ pages: WORKING, failed: false });
  });

  it.each([401, 403, 404])('stops asking after one %i', async (code) => {
    const view = await opened(WORKING);
    api.readMemoryPages.mockRejectedValue(status(code));
    await seconds(60);
    expect(reads()).toBe(2);
    expect(view.result.current.read).toMatchObject({ pages: WORKING, failed: true });
  });

  it.each([
    ['503', () => status(503)],
    ['no answer', () => new Error('offline')],
  ])('stops asking after three in a row with %s, and Try again starts it anew', async (_name, error) => {
    const view = await opened(WORKING);
    api.readMemoryPages.mockRejectedValue(error());
    await seconds(10);
    expect(view.result.current.read.failed).toBe(false);
    await seconds(60);
    expect(reads()).toBe(4);
    expect(view.result.current.read).toMatchObject({ pages: WORKING, failed: true });

    act(() => view.result.current.read.retry());
    expect(view.result.current.read.failed).toBe(false);
    await seconds(60);
    expect(reads()).toBe(7);
    expect(view.result.current.read.failed).toBe(true);
  });

  it('counts anew after one good answer', async () => {
    const view = await opened(WORKING);
    for (const answer of [503, 503, 200, 503, 503]) {
      if (answer === 200) api.readMemoryPages.mockResolvedValueOnce(WORKING);
      else api.readMemoryPages.mockRejectedValueOnce(status(answer));
    }
    await seconds(25);
    expect(view.result.current.read.failed).toBe(false);
    await seconds(5);
    expect(reads()).toBe(7);
  });

  it('says that the first read failed, asks no more by itself, and reads on Try again', async () => {
    api.readMemoryPages.mockRejectedValue(status(503));
    const view = open();
    expect(view.result.current.read.failed).toBe(false);
    await seconds(60);
    expect(reads()).toBe(1);
    expect(view.result.current.read).toMatchObject({ pages: null, failed: true });
    api.readMemoryPages.mockResolvedValue(PAGES);
    act(() => view.result.current.read.retry());
    expect(view.result.current.read.failed).toBe(false);
    await settle();
    expect(view.result.current.read.pages).toEqual(PAGES);
  });
});

describe('a change', () => {
  it('a Forget is said on its line, tells the chat, and is taken back with the ids that were pressed', async () => {
    const view = await opened();
    await forget(view, [m1, m2]);
    expect(api.forgetMemory).toHaveBeenCalledExactlyOnceWith('a1', ['m1', 'm2'], { correctedToo: true });
    expect(at(view, LINE)).toEqual({ kind: 'forgot', canUndo: true, undoing: false, undoFailed: false });
    expect(at(view, 'm3')).toBeUndefined();
    expect([...view.result.current.ledger.forgotten!]).toEqual(['m1', 'm2']);

    const answer = later<{ restored: string[] }>();
    api.unforgetMemory.mockReturnValue(answer.promise);
    let done!: Promise<void>;
    await act(async () => {
      done = view.result.current.read.undo();
    });
    expect(at(view, LINE)).toMatchObject({ kind: 'forgot', undoing: true });
    answer.give({ restored: ['m1', 'm2'] });
    await act(() => done);
    expect(api.unforgetMemory).toHaveBeenCalledExactlyOnceWith('a1', ['m1', 'm2']);
    expect(at(view, LINE)).toBeUndefined();
    expect([...view.result.current.ledger.forgotten!]).toEqual([]);
    expect(reads()).toBe(1);
  });

  it('a correction shows the words as they were typed, stands on what was saved, tells the chat, and is taken back', async () => {
    const saved = [
      { id: 'n1', value: 'in April', replaced: ['m1'] },
      { id: 'n2', value: 'in April', replaced: ['m2'] },
    ];
    api.correctMemory.mockResolvedValue({ saved });
    const view = await opened();
    await save(view, [m1, m2], 'Renewal: in April');
    expect(api.correctMemory).toHaveBeenCalledExactlyOnceWith('a1', { ids: ['m1', 'm2'], value: 'Renewal: in April' });
    expect(at(view, LINE)).toMatchObject({
      kind: 'saved',
      text: 'Renewal: in April',
      memories: [
        { id: 'n1', aboutText: 'Fellside', relation: 'note', value: 'in April', savedBy: 'person' },
        { id: 'n2', aboutText: 'Fellside', relation: 'note', value: 'in April', savedBy: 'person' },
      ],
      canUndo: true,
    });
    const fixes = () => [...view.result.current.ledger.fixes].map(([id, fix]) => [id, fix.id, fix.value]);
    expect(fixes()).toEqual([
      ['m1', 'n1', 'in April'],
      ['m2', 'n2', 'in April'],
    ]);

    await undo(view);
    expect(api.uncorrectMemory).toHaveBeenCalledExactlyOnceWith('a1', { saved });
    expect(at(view, LINE)).toBeUndefined();
    expect(fixes()).toEqual([]);
  });

  it('that failed is the caller’s to say, and leaves everything as it was', async () => {
    const view = await opened(WORKING);
    api.forgetMemory.mockRejectedValue(status(409));
    const failed = vi.fn();
    await act(() => view.result.current.read.forget(LINE, [m1, m2]).catch(failed));
    expect(failed.mock.calls[0]![0]).toMatchObject({ status: 409 });
    expect(at(view, LINE)).toBeUndefined();
    expect([...view.result.current.ledger.forgotten!]).toEqual([]);
    await seconds(5);
    expect(reads()).toBe(2);
  });

  it('nothing moves while it is on screen. After the next one, what is there now does', async () => {
    const view = await opened(WORKING);
    await forget(view, [m1, m2]);
    await seconds(60);
    expect(reads()).toBe(1);

    const now = pagesOf([thing('t1', 'Fellside', [], [m3])], { sorting: 'working' });
    api.readMemoryPages.mockResolvedValue(now);
    await save(view, [m3], 'Fellside signed.');
    expect(reads()).toBe(2);
    // Read before it was saved: the line has to be there, to say so on it.
    expect(api.readMemoryPages.mock.invocationCallOrder[1]!).toBeLessThan(api.correctMemory.mock.invocationCallOrder[0]!);
    expect(view.result.current.read.pages).toEqual(now);
    expect(at(view, 'm3')).toMatchObject({ kind: 'saved', text: 'Fellside signed.' });
    await seconds(60);
    expect(reads()).toBe(2);
    await undo(view);
    await seconds(5);
    expect(reads()).toBe(3);
  });

  it('drops an answer that was asked for before it', async () => {
    const view = await opened(WORKING);
    const slow = later<MemoryPages>();
    api.readMemoryPages.mockReturnValueOnce(slow.promise);
    await seconds(5);
    await forget(view, [m1, m2]);
    slow.give(pagesOf([]));
    await settle();
    expect(view.result.current.read.pages).toEqual(WORKING);
    expect(at(view, LINE)).toMatchObject({ kind: 'forgot' });
  });

  it('no poll in between, while one is being saved', async () => {
    const view = await opened(WORKING);
    const slow = later<{ forgotten: true }>();
    api.forgetMemory.mockReturnValue(slow.promise);
    let done!: Promise<void>;
    await act(async () => {
      done = view.result.current.read.forget(LINE, [m1, m2]);
    });
    await seconds(30);
    expect(reads()).toBe(1);
    slow.give({ forgotten: true });
    await act(() => done);
    expect(at(view, LINE)).toMatchObject({ kind: 'forgot' });
  });

  it('what came before the last one holds, also when nobody answers what is there now', async () => {
    const view = await opened();
    api.readMemoryPages.mockRejectedValue(status(503));
    await forget(view, [m1, m2]);
    await save(view, [m3], 'Fellside signed.');
    await forget(view, [m4]);
    expect(view.result.current.read.pages).toEqual(PAGES);
    expect(at(view, LINE)).toBe('gone');
    expect(at(view, 'm3')).toMatchObject({ kind: 'saved', text: 'Fellside signed.', canUndo: false });
    expect(at(view, 'm4')).toMatchObject({ kind: 'forgot', canUndo: true });
    // Only the last one is taken back.
    await undo(view);
    expect(at(view, LINE)).toBe('gone');
    expect(at(view, 'm3')).toMatchObject({ text: 'Fellside signed.' });
    expect(at(view, 'm4')).toBeUndefined();
    // And it still wants to know, until somebody answers.
    api.readMemoryPages.mockResolvedValue(PAGES);
    const before = reads();
    await seconds(60);
    expect(reads()).toBe(before + 1);
    expect(at(view, LINE)).toBeUndefined();
  });

  it('draws what is there now, also when the read before it had failed', async () => {
    const view = await opened();
    await forget(view, [m3]);
    api.readMemoryPages.mockRejectedValueOnce(status(503));
    act(() => view.result.current.read.leave());
    await settle();
    const NOW = pagesOf([thing('t1', 'Fellside', [{ text: 'Fellside renews in April.', memories: [m1, m2] }])]);
    api.readMemoryPages.mockResolvedValue(NOW);
    await forget(view, [m1, m2]);
    expect(view.result.current.read.pages).toEqual(NOW);
    expect(at(view, LINE)).toMatchObject({ kind: 'forgot', canUndo: true });
  });

  it('a second correction of the same line goes by what the first one saved', async () => {
    const view = await opened();
    await save(view, [m3], 'One.');
    const first = at(view, 'm3');
    if (first === undefined || first === 'gone' || first.kind !== 'saved') throw new Error('not saved');
    const now = pagesOf([thing('t1', 'Fellside', [], [row('n-m3')])]);
    api.readMemoryPages.mockResolvedValue(now);
    await save(view, first.memories, 'Two.', 'm3');
    expect(view.result.current.read.pages).toEqual(now);
    expect(api.correctMemory).toHaveBeenLastCalledWith('a1', { ids: ['n-m3'], value: 'Two.' });
    // By the name it has now, and by the one it was pressed under, for a list that is older.
    expect(at(view, 'n-m3')).toMatchObject({ text: 'Two.', canUndo: true });
    expect(at(view, 'm3')).toMatchObject({ text: 'Two.', canUndo: true });
    await undo(view);
    expect(at(view, 'n-m3')).toBeUndefined();
    expect(at(view, 'm3')).toMatchObject({ text: 'One.', canUndo: false });
  });

  it('stays where it was pressed when the sort has put it on another line, and what is there now comes after it', async () => {
    const view = await opened();
    await forget(view, [m4]);
    const now = pagesOf([thing('t1', 'Fellside', [{ text: 'All of it.', memories: [m1, m2, m3] }])]);
    api.readMemoryPages.mockResolvedValue(now);
    await save(view, [m3], 'Fellside signed.');
    expect(view.result.current.read.pages).toEqual(PAGES);
    expect(at(view, 'm3')).toMatchObject({ kind: 'saved', text: 'Fellside signed.', canUndo: true });
    expect(at(view, LINE)).toBeUndefined();
    await undo(view);
    await seconds(5);
    expect(view.result.current.read.pages).toEqual(now);
  });

  it('holds on every line that has one of its memories, until somebody answers', async () => {
    const view = await opened();
    api.readMemoryPages.mockRejectedValue(status(503));
    // Found by a search, one by one.
    await forget(view, [m2]);
    expect(at(view, 'm2')).toMatchObject({ kind: 'forgot', canUndo: true });
    expect(at(view, LINE)).toBe('gone');
    await undo(view);
    await save(view, [m1], 'In April.');
    act(() => view.result.current.read.leave());
    expect(at(view, LINE)).toMatchObject({ kind: 'saved', text: 'In April.', canUndo: false });
    await forget(view, [m2]);
    expect(at(view, LINE)).toBe('gone');
  });

  it('waits eight seconds for what is there now, and then goes on with what is on screen', async () => {
    const view = await opened();
    await forget(view, [m1, m2]);
    api.readMemoryPages.mockImplementation(
      (_agent, ms = 30_000) => new Promise((_, fail) => setTimeout(() => fail(new RequestTimeoutError('/x', ms)), ms)),
    );
    let done!: Promise<void>;
    await act(async () => {
      done = view.result.current.read.forget('m3', [m3]);
    });
    await seconds(7.9);
    expect(api.forgetMemory).toHaveBeenCalledTimes(1);
    await seconds(0.1);
    await act(() => done);
    expect(api.forgetMemory).toHaveBeenCalledTimes(2);
    expect(view.result.current.read.pages).toEqual(PAGES);
    expect(at(view, LINE)).toBe('gone');
    expect(at(view, 'm3')).toMatchObject({ kind: 'forgot', canUndo: true });
  });

  it('that was refused because something else is there makes the page old, until somebody answers', async () => {
    const view = await opened();
    api.forgetMemory.mockRejectedValueOnce(status(409));
    await act(() => view.result.current.read.forget(LINE, [m1, m2]).catch(() => {}));
    api.readMemoryPages.mockRejectedValueOnce(status(503));
    act(() => view.result.current.read.retry());
    await settle();
    expect(reads()).toBe(2);
    await seconds(5);
    expect(reads()).toBe(3);
    await seconds(60);
    expect(reads()).toBe(3);
  });

  it('and reading it again then ends the one before', async () => {
    const view = await opened();
    await forget(view, [m3]);
    api.forgetMemory.mockRejectedValueOnce(status(409));
    await act(() => view.result.current.read.forget(LINE, [m1, m2]).catch(() => {}));
    expect(at(view, 'm3')).toMatchObject({ kind: 'forgot', canUndo: true });
    api.readMemoryPages.mockResolvedValue(pagesOf([thing('t1', 'Fellside', [{ memories: [m1] }])]));
    act(() => view.result.current.read.retry());
    await settle();
    expect(at(view, 'm3')).toBe('gone');
  });

  it('that failed for another reason doesn’t', async () => {
    const view = await opened();
    api.forgetMemory.mockRejectedValueOnce(status(503)).mockRejectedValueOnce(new Error('offline'));
    for (let i = 0; i < 2; i += 1) await act(() => view.result.current.read.forget(LINE, [m1, m2]).catch(() => {}));
    await seconds(60);
    expect(reads()).toBe(1);
  });

  it('stays where it was pressed when its line isn’t there now', async () => {
    const view = await opened();
    await forget(view, [m4]);
    api.readMemoryPages.mockResolvedValue(pagesOf([thing('t1', 'Fellside', [{ memories: [m1] }])]));
    await forget(view, [m3]);
    expect(view.result.current.read.pages).toEqual(PAGES);
    expect(at(view, 'm3')).toMatchObject({ kind: 'forgot' });
    expect(at(view, 'm4')).toBe('gone');
  });

  it('of a memory that is on no page, found by a search, takes what is there now', async () => {
    const view = await opened();
    await forget(view, [m4]);
    const now = pagesOf([thing('t1', 'Fellside', [{ memories: [m1] }])]);
    api.readMemoryPages.mockResolvedValue(now);
    await forget(view, [row('m9')]);
    expect(view.result.current.read.pages).toEqual(now);
    expect(at(view, 'm9')).toMatchObject({ kind: 'forgot' });
  });

  it.each([
    ['a Forget', (view: View) => forget(view, [m3]), () => expect(api.unforgetMemory.mock.calls).toEqual([['a1', ['m9']], ['a1', ['m3']]])],
    [
      'a correction',
      (view: View) => save(view, [m3], 'Fellside signed.'),
      () => expect(api.uncorrectMemory).toHaveBeenCalledExactlyOnceWith('a1', { saved: [{ id: 'n-m3', value: 'Fellside signed.', replaced: ['m3'] }] }),
    ],
  ])('an Undo of %s that was pressed while another was out waits for it, and isn’t dropped', async (_which, make, wasTakenBack) => {
    const view = await opened();
    await make(view);
    const slow = later<{ restored: string[] }>();
    api.unforgetMemory.mockReturnValueOnce(slow.promise);
    let both!: Promise<unknown>;
    await act(async () => {
      const { read } = view.result.current;
      // Twice: somebody who sees nothing happen presses again.
      both = Promise.all([read.bringBack(['m9']), read.undo(), read.undo()]);
    });
    expect(at(view, 'm3')).toMatchObject({ undoing: true });
    expect(api.unforgetMemory).toHaveBeenCalledTimes(1);
    slow.give({ restored: ['m9'] });
    await act(() => both);
    await settle();
    wasTakenBack();
    expect(at(view, 'm3')).toBeUndefined();
    expect(view.result.current.ledger.fixes.size).toBe(0);
    expect([...view.result.current.ledger.forgotten!]).toEqual([]);
  });

  describe('and when that Undo then fails, its line is back and says so', () => {
    const forgetM3 = (view: View) => forget(view, [m3]);
    const forgetLine = async (view: View) => {
      await view.result.current.read.forget(LINE, [m1, m2]);
    };
    const bringBack = async (view: View) => {
      await view.result.current.read.bringBack(['m9']);
    };
    /** Without m3: it is forgotten, or says something else. */
    const since = pagesOf([thing('t1', 'Fellside', [{ memories: [m1, m2] }], [row('n-m3')])]);

    it.each([
      ['a Forget, after another one', forgetM3, forgetLine, 'gone'],
      ['a Forget, after something was brought back', forgetM3, bringBack, undefined],
      ['a correction, after a Forget', (view: View) => save(view, [m3], 'Fellside signed.'), forgetLine, 'gone'],
    ] as const)('%s', async (_which, make, other, line) => {
      const view = await opened();
      await make(view);
      const slow = later<{ forgotten: true }>();
      const slowToo = later<{ restored: string[] }>();
      api.forgetMemory.mockReturnValueOnce(slow.promise);
      api.readMemoryPages.mockResolvedValue(since);
      if (other === bringBack) api.unforgetMemory.mockReturnValueOnce(slowToo.promise);
      let both!: Promise<unknown>;
      await act(async () => {
        both = Promise.all([other(view), view.result.current.read.undo()]);
      });
      expect(at(view, 'm3')).toMatchObject({ undoing: true });
      api.unforgetMemory.mockRejectedValueOnce(status(503));
      api.uncorrectMemory.mockRejectedValueOnce(status(503));
      slow.give({ forgotten: true });
      slowToo.give({ restored: ['m9'] });
      await act(() => both);

      // On the page it was pressed on, which has that line.
      expect(view.result.current.read.pages).toEqual(PAGES);
      expect(at(view, 'm3')).toMatchObject({ canUndo: true, undoing: false, undoFailed: true });
      expect(at(view, LINE)).toBe(line);
      // Try again.
      api.unforgetMemory.mockResolvedValue({ restored: ['m3'] });
      api.uncorrectMemory.mockResolvedValue({ undone: true });
      await undo(view);
      expect(at(view, 'm3')).toBeUndefined();
      expect(at(view, LINE)).toBe(line);
    });

    it('also under a dialog that was opened meanwhile', async () => {
      const view = await opened();
      await forgetM3(view);
      const slow = later<{ restored: string[] }>();
      api.unforgetMemory.mockReturnValueOnce(slow.promise).mockRejectedValueOnce(status(503));
      api.readMemoryPages.mockResolvedValue(since);
      let both!: Promise<unknown>;
      await act(async () => {
        both = Promise.all([bringBack(view), view.result.current.read.undo()]);
      });
      act(() => void view.result.current.read.hold());
      slow.give({ restored: ['m9'] });
      await act(() => both);
      expect(view.result.current.read.pages).toEqual(PAGES);
      expect(at(view, 'm3')).toMatchObject({ canUndo: true, undoing: false, undoFailed: true });
    });

    it('not on a page that was left meanwhile', async () => {
      const view = await opened();
      await forgetM3(view);
      const slow = later<{ restored: string[] }>();
      api.unforgetMemory.mockReturnValueOnce(slow.promise);
      let done!: Promise<void>;
      await act(async () => {
        done = view.result.current.read.undo();
      });
      api.readMemoryPages.mockResolvedValue(since);
      view.rerender({ page: 'memory/customers' });
      await settle();
      slow.fail(status(503));
      await act(() => done);
      expect(view.result.current.read.pages).toEqual(since);
      expect(at(view, 'm3')).toBe('gone');
    });
  });

  it('one at a time: the next one waits for the one before', async () => {
    const view = await opened();
    const slow = later<{ forgotten: true }>();
    api.forgetMemory.mockReturnValueOnce(slow.promise);
    await act(async () => {
      void view.result.current.read.forget(LINE, [m1, m2]);
      void view.result.current.read.forget('m3', [m3]);
    });
    expect(api.forgetMemory).toHaveBeenCalledTimes(1);
    api.readMemoryPages.mockResolvedValue(pagesOf([thing('t1', 'Fellside', [{ memories: [m3] }])]));
    slow.give({ forgotten: true });
    await settle();
    expect(api.forgetMemory).toHaveBeenCalledTimes(2);
    expect(at(view, LINE)).toBe('gone');
    expect(at(view, 'm3')).toMatchObject({ kind: 'forgot' });
  });

  it('starts the reads anew after it had given up', async () => {
    const view = await opened(WORKING);
    api.readMemoryPages.mockRejectedValue(status(503));
    await seconds(30);
    expect(view.result.current.read.failed).toBe(true);
    await forget(view, [m3]);
    expect(view.result.current.read.failed).toBe(false);
    await undo(view);
    const before = reads();
    await seconds(10);
    expect(reads()).toBe(before + 2);
    expect(view.result.current.read.failed).toBe(false);
  });
});

describe('while a line is held', () => {
  const hold = (view: View) => {
    const letGo = view.result.current.read.hold();
    return () => act(async () => letGo());
  };
  const NOW = pagesOf([thing('t1', 'Fellside', [{ memories: [m1] }])]);

  it('nothing is read, and afterwards it goes on', async () => {
    const view = await opened(WORKING);
    const letGo = hold(view);
    await seconds(60);
    expect(reads()).toBe(1);
    await letGo();
    await seconds(5);
    expect(reads()).toBe(2);
  });

  it('an answer that comes isn’t drawn, and it asks again afterwards, though nothing is being sorted', async () => {
    const view = await opened();
    await forget(view, [m3]);
    const slow = later<MemoryPages>();
    api.readMemoryPages.mockReturnValueOnce(slow.promise);
    act(() => view.result.current.read.leave());
    const letGo = hold(view);
    slow.give(NOW);
    await seconds(60);
    expect(view.result.current.read.pages).toEqual(PAGES);
    expect(at(view, 'm3')).toBe('gone');
    expect(reads()).toBe(2);
    api.readMemoryPages.mockResolvedValue(NOW);
    await letGo();
    await seconds(5);
    expect(view.result.current.read.pages).toEqual(NOW);
    await seconds(60);
    expect(reads()).toBe(3);
  });

  it('nor is what an Undo had to look up, while the Undo itself shows', async () => {
    const view = await opened();
    await save(view, [m1, m2], 'In April.');
    api.uncorrectMemory.mockResolvedValue({ undone: false });
    api.readMemoryPages.mockResolvedValue(NOW);
    const letGo = hold(view);
    await undo(view);
    expect(view.result.current.read.pages).toEqual(PAGES);
    expect(at(view, LINE)).toBeUndefined();
    await letGo();
    await seconds(5);
    expect(view.result.current.read.pages).toEqual(NOW);
  });

  // With the browser's Back a page can be left while a change is still under way.
  it('nor what a change looked up whose page was left, and the line that is held now has its Undo', async () => {
    const view = await opened();
    await forget(view, [m3]);
    api.readMemoryPages.mockResolvedValueOnce(NOW).mockReturnValueOnce(new Promise(() => {}));
    const slow = later<{ forgotten: true }>();
    api.forgetMemory.mockReturnValueOnce(slow.promise);
    let done!: Promise<void>;
    await act(async () => {
      done = view.result.current.read.forget('m4', [m4]);
    });
    view.rerender({ page: 'memory/customers' });
    const letGo = hold(view);
    slow.give({ forgotten: true });
    await act(() => done);
    expect(view.result.current.read.pages).toEqual(PAGES);
    expect(at(view, 'm4')).toBe('gone');

    api.readMemoryPages.mockResolvedValue(NOW);
    await forget(view, [m1, m2]);
    // The line has to be on the page, to say so on it.
    expect(view.result.current.read.pages).toEqual(PAGES);
    expect(at(view, LINE)).toMatchObject({ kind: 'forgot', canUndo: true });
    await letGo();
  });
});

it('is the same object as long as nothing changes', async () => {
  const view = await opened();
  const { read } = view.result.current;
  view.rerender({ page: 'memory' });
  expect(view.result.current.read).toBe(read);
  await forget(view, [m3]);
  expect(view.result.current.read).not.toBe(read);
});

describe('leaving what it was made on', () => {
  it('reads again, and the Undo is over', async () => {
    const view = await opened();
    await forget(view, [m1, m2]);
    const now = pagesOf([]);
    const slow = later<MemoryPages>();
    api.readMemoryPages.mockReturnValue(slow.promise);
    view.rerender({ page: 'memory/customers' });
    // Not for a moment what was forgotten.
    expect(at(view, LINE)).toBe('gone');
    expect(reads()).toBe(2);
    slow.give(now);
    await settle();
    expect(view.result.current.read.pages).toEqual(now);
  });

  it('the same when a search ends', async () => {
    const view = await opened();
    await forget(view, [m1, m2]);
    act(() => view.result.current.read.leave());
    expect(at(view, LINE)).toBe('gone');
    expect(reads()).toBe(2);
    act(() => view.result.current.read.leave());
    await settle();
    expect(reads()).toBe(2);
  });

  it('asks again until it knows, when that read fails', async () => {
    const view = await opened();
    await forget(view, [m1, m2]);
    api.readMemoryPages.mockRejectedValueOnce(status(503));
    act(() => view.result.current.read.leave());
    await seconds(5);
    expect(reads()).toBe(3);
    await seconds(60);
    expect(reads()).toBe(3);
  });

  it('an answer that says otherwise is right: somebody brought it back elsewhere', async () => {
    const view = await opened();
    await forget(view, [m1, m2]);
    act(() => view.result.current.read.leave());
    expect(at(view, LINE)).toBe('gone');
    await settle();
    expect(at(view, LINE)).toBeUndefined();
  });

  it('while it is being saved: no Undo waits on a page that nobody sees', async () => {
    const view = await opened();
    const slow = later<{ forgotten: true }>();
    api.forgetMemory.mockReturnValue(slow.promise);
    let done!: Promise<void>;
    await act(async () => {
      done = view.result.current.read.forget(LINE, [m1, m2]);
    });
    view.rerender({ page: 'memory/customers' });
    expect(reads()).toBe(1);
    slow.give({ forgotten: true });
    api.readMemoryPages.mockReturnValue(new Promise(() => {}));
    await act(() => done);
    expect(at(view, LINE)).toBe('gone');
    expect(reads()).toBe(2);
    expect([...view.result.current.ledger.forgotten!]).toEqual(['m1', 'm2']);
  });

  it('while it is being taken back: the line is there again', async () => {
    const view = await opened();
    await forget(view, [m1, m2]);
    const slow = later<{ restored: string[] }>();
    api.unforgetMemory.mockReturnValue(slow.promise);
    let done!: Promise<void>;
    await act(async () => {
      done = view.result.current.read.undo();
    });
    api.readMemoryPages.mockResolvedValue(pagesOf([]));
    view.rerender({ page: 'memory/customers' });
    await settle();
    expect(view.result.current.read.pages).toEqual(pagesOf([]));
    api.readMemoryPages.mockResolvedValue(PAGES);
    slow.give({ restored: ['m1', 'm2'] });
    await act(() => done);
    await settle();
    expect(view.result.current.read.pages).toEqual(PAGES);
    expect(at(view, LINE)).toBeUndefined();
  });

  it('while it is being taken back, and then nobody answers: the line is there, as it was before', async () => {
    const view = await opened();
    api.readMemoryPages.mockRejectedValue(status(503));
    await save(view, [m3], 'One.');
    const first = at(view, 'm3');
    if (first === undefined || first === 'gone' || first.kind !== 'saved') throw new Error('not saved');
    await forget(view, first.memories, 'm3');
    const slow = later<{ restored: string[] }>();
    api.unforgetMemory.mockReturnValue(slow.promise);
    let done!: Promise<void>;
    await act(async () => {
      done = view.result.current.read.undo();
    });
    view.rerender({ page: 'memory/customers' });
    expect(at(view, 'm3')).toBe('gone');
    slow.give({ restored: ['n-m3'] });
    await act(() => done);
    expect(at(view, 'm3')).toMatchObject({ kind: 'saved', text: 'One.', canUndo: false });
  });

  it('while an Undo is out that then fails: it stays forgotten, and nothing more is read', async () => {
    const view = await opened();
    await forget(view, [m1, m2]);
    const slow = later<{ restored: string[] }>();
    api.unforgetMemory.mockReturnValue(slow.promise);
    let done!: Promise<void>;
    await act(async () => {
      done = view.result.current.read.undo();
    });
    api.readMemoryPages.mockRejectedValue(status(403));
    view.rerender({ page: 'memory/customers' });
    await settle();
    expect(reads()).toBe(2);
    slow.fail(status(503));
    await act(() => done);
    await settle();
    expect(at(view, LINE)).toBe('gone');
    expect(reads()).toBe(2);
  });

  it('closing it all: the chat still hears of it, and nothing is read', async () => {
    const view = await opened();
    const slow = later<{ forgotten: true }>();
    api.forgetMemory.mockReturnValue(slow.promise);
    let done!: Promise<void>;
    await act(async () => {
      done = view.result.current.read.forget(LINE, [m1, m2]);
    });
    view.rerender({ page: null });
    slow.give({ forgotten: true });
    await act(() => done);
    expect([...view.result.current.ledger.forgotten!]).toEqual(['m1', 'm2']);
    await seconds(60);
    expect(reads()).toBe(1);
    expect(at(view, LINE)).toBeUndefined();
  });

  it('closing it with a change on screen reads nothing more', async () => {
    const view = await opened();
    await forget(view, [m1, m2]);
    view.rerender({ page: null });
    await seconds(60);
    expect(reads()).toBe(1);
  });
});

describe('a whole thing', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `x${i}`);

  it('is taken back with the ids the Forget answered, not those of the page', async () => {
    api.forgetMemoryThing.mockResolvedValue({ ids: ['m1', 'm2', 'm3', 'aside'] });
    const view = await opened();
    await act(() => view.result.current.read.forgetThing('t1', FELLSIDE));
    expect(api.forgetMemoryThing).toHaveBeenCalledExactlyOnceWith('a1', 't1');
    expect(at(view, 't1')).toMatchObject({ kind: 'forgot', canUndo: true });
    // Its lines went with it: in a search they are rows of their own.
    expect(at(view, 'm3')).toBe('gone');
    expect(at(view, 'm4')).toBeUndefined();
    expect([...view.result.current.ledger.forgotten!]).toEqual(['m1', 'm2', 'm3', 'aside']);
    await undo(view);
    expect(api.unforgetMemory).toHaveBeenCalledExactlyOnceWith('a1', ['m1', 'm2', 'm3', 'aside']);
    expect(at(view, 't1')).toBeUndefined();
    expect(at(view, 'm3')).toBeUndefined();
    expect([...view.result.current.ledger.forgotten!]).toEqual([]);
  });

  it('is found again by its id in what is there now', async () => {
    api.forgetMemoryThing.mockResolvedValue({ ids: ['m3'] });
    const view = await opened();
    await forget(view, [m1, m2]);
    const now = pagesOf([thing('t1', 'Fellside', [{ memories: [m3] }])]);
    api.readMemoryPages.mockResolvedValue(now);
    // Pressed on a line that a search found.
    await act(() => view.result.current.read.forgetThing('m3', FELLSIDE));
    expect(view.result.current.read.pages).toEqual(now);
    expect(at(view, 'm3')).toMatchObject({ kind: 'forgot', thing: 'Fellside' });
  });

  it('forgotten from a search: that row says so, and all the rest of it is gone, also once nobody answers', async () => {
    api.forgetMemoryThing.mockResolvedValue({ ids: ['m1', 'm2', 'm3', 'm4'] });
    const view = await opened();
    await act(() => view.result.current.read.forgetThing('m3', FELLSIDE));
    expect(at(view, 'm3')).toMatchObject({ kind: 'forgot', canUndo: true });
    for (const key of [LINE, 'm1', 'm4']) expect(at(view, key), key).toBe('gone');
    api.readMemoryPages.mockRejectedValue(status(503));
    await forget(view, [row('m9')]);
    for (const key of [LINE, 'm1', 'm3', 'm4']) expect(at(view, key), key).toBe('gone');
  });

  it('that somebody else had forgotten a moment before has nothing to take back', async () => {
    api.forgetMemoryThing.mockResolvedValue({ ids: [] });
    const view = await opened();
    await act(() => view.result.current.read.forgetThing('t1', FELLSIDE));
    expect(at(view, 't1')).toEqual({ kind: 'forgot', thing: 'Fellside', canUndo: false, undoing: false, undoFailed: false });
    await undo(view);
    expect(api.unforgetMemory).not.toHaveBeenCalled();
    expect(at(view, 't1')).toMatchObject({ kind: 'forgot' });
    // And its lines don't come back, though the answer named none of them.
    api.readMemoryPages.mockRejectedValue(status(503));
    act(() => view.result.current.read.leave());
    for (const key of [LINE, 'm3']) expect(at(view, key), key).toBe('gone');
    expect(at(view, 'm4')).toBeUndefined();
  });

  it('comes back in lots of 1000, and all of them again when one failed', async () => {
    api.forgetMemoryThing.mockResolvedValue({ ids: ids(2001) });
    const view = await opened();
    await act(() => view.result.current.read.forgetThing('t1', FELLSIDE));
    api.unforgetMemory.mockResolvedValueOnce({ restored: [] }).mockRejectedValueOnce(status(503));
    await undo(view);
    expect(api.unforgetMemory).toHaveBeenCalledTimes(2);
    expect(at(view, 't1')).toEqual({ kind: 'forgot', thing: 'Fellside', canUndo: true, undoing: false, undoFailed: true });
    expect(view.result.current.ledger.forgotten!.size).toBe(2001);

    api.unforgetMemory.mockClear();
    await undo(view);
    expect(api.unforgetMemory.mock.calls.map(([, lot]) => lot.length)).toEqual([1000, 1000, 1]);
    expect(api.unforgetMemory.mock.calls.flatMap(([, lot]) => lot)).toEqual(ids(2001));
    expect(at(view, 't1')).toBeUndefined();
  });
});

describe('an Undo that took nothing back', () => {
  async function savedAndNotUndone(now: MemoryPages | Error) {
    const view = await opened();
    await save(view, [m1, m2], 'In April.');
    api.uncorrectMemory.mockResolvedValue({ undone: false });
    if (now instanceof Error) api.readMemoryPages.mockRejectedValue(now);
    else api.readMemoryPages.mockResolvedValue(now);
    await undo(view);
    return view;
  }

  it('worked, when the new words aren’t there any more: the answer to the first press got lost', async () => {
    const now = pagesOf([thing('t1', 'Fellside', [{ text: 'It is as it was.', memories: [m1, m2] }])]);
    const view = await savedAndNotUndone(now);
    expect(view.result.current.read.pages).toEqual(now);
    expect(at(view, LINE)).toBeUndefined();
    expect(view.result.current.ledger.fixes.size).toBe(0);
  });

  it.each([
    ['the new words are still there', pagesOf([thing('t1', 'Fellside', [{ text: 'In April.', memories: [row('n-m1')] }])])],
    ['nobody can tell', status(503)],
  ])('failed, when %s', async (_name, now) => {
    const view = await savedAndNotUndone(now);
    expect(at(view, LINE)).toMatchObject({ kind: 'saved', text: 'In April.', undoing: false, undoFailed: true });
    expect(view.result.current.ledger.fixes.size).toBe(2);
  });
});

describe('Recently forgotten', () => {
  it('brings one back, tells the chat, and reads again', async () => {
    const view = await opened();
    await forget(view, [m1, m2]);
    act(() => view.result.current.read.leave());
    const now = pagesOf([]);
    api.readMemoryPages.mockResolvedValue(now);
    await settle();
    api.readMemoryPages.mockResolvedValue(PAGES);
    const before = reads();
    await act(() => view.result.current.read.bringBack(['m1', 'm2']));
    expect(api.unforgetMemory).toHaveBeenCalledExactlyOnceWith('a1', ['m1', 'm2']);
    expect(reads()).toBe(before + 1);
    expect(view.result.current.read.pages).toEqual(PAGES);
    expect(at(view, LINE)).toBeUndefined();
    expect([...view.result.current.ledger.forgotten!]).toEqual([]);
  });

  it('is there at once, though nobody answers what is there now', async () => {
    const view = await opened();
    await forget(view, [m1, m2]);
    api.readMemoryPages.mockRejectedValue(status(503));
    await act(() => view.result.current.read.bringBack(['m1', 'm2']));
    expect(at(view, LINE)).toBeUndefined();
    // Not what else was forgotten.
    await forget(view, [m1, m2]);
    await forget(view, [m3]);
    await act(() => view.result.current.read.bringBack(['m3']));
    expect(at(view, LINE)).toBe('gone');
    expect(at(view, 'm3')).toBeUndefined();
  });

  it('and it asks again until somebody does', async () => {
    const view = await opened();
    api.readMemoryPages.mockRejectedValueOnce(status(503));
    await act(() => view.result.current.read.bringBack(['m1']));
    expect(reads()).toBe(2);
    await seconds(60);
    expect(reads()).toBe(3);
  });

  it('what a search finds is there too, whoever brought it back', async () => {
    const view = await opened();
    api.readMemoryPages.mockRejectedValue(status(503));
    await forget(view, [row('m9')]);
    act(() => view.result.current.read.leave());
    expect(at(view, 'm9')).toBe('gone');
    act(() => view.result.current.read.found([row('m8'), row('m9')]));
    expect(at(view, 'm9')).toBeUndefined();
  });

  it('is the next change: the one on screen is over', async () => {
    const view = await opened();
    await forget(view, [m3]);
    api.readMemoryPages.mockResolvedValue(pagesOf([thing('t1', 'Fellside', [{ memories: [m1] }])]));
    await act(() => view.result.current.read.bringBack(['m1']));
    expect(at(view, 'm3')).toBe('gone');
  });

  it('that failed is the caller’s to say, and reads nothing', async () => {
    const view = await opened();
    api.unforgetMemory.mockRejectedValue(status(503));
    const failed = vi.fn();
    await act(() => view.result.current.read.bringBack(['m1']).catch(failed));
    expect(failed).toHaveBeenCalledTimes(1);
    expect(reads()).toBe(1);
  });
});
