import { afterEach, describe, expect, it, vi } from 'vitest';
import { RequestTimeoutError } from '../http';
import { MEMORY_PAGES_READ_TIMEOUT_MS, workspaceApi, WorkspaceShapeError } from '../workspace-api';
import type { MemoryPages, PageMemory } from '../workspace-types';

function respondWith(body: unknown, status = 200) {
  return vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response);
}

const goodStatement = {
  id: 'm1',
  about: 'user',
  relation: 'lives_in',
  value: 'Boston',
  when: '2026-09-01T00:00:00.000Z',
};

afterEach(() => vi.restoreAllMocks());

describe('workspaceApi facts memory boundary', () => {
  it('recallMemory posts the query and returns a validated page', async () => {
    const fetchMock = respondWith({ statements: [goodStatement], degraded: [] });
    const page = await workspaceApi.recallMemory('a 1', { query: 'boston' });
    expect(page.statements[0]?.value).toBe('Boston');
    const url = fetchMock.mock.calls[0]?.[0] as string;
    expect(url).toContain('/agents/a%201/memory/recall');
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ query: 'boston' }),
    );
  });

  it.each([
    ['a raw array page', []],
    ['a statement array entry', { statements: [['x']], degraded: [] }],
    ['a statement missing a field', { statements: [{ id: 'm1' }], degraded: [] }],
    ['a non-string degraded flag', { statements: [], degraded: [42] }],
    ['a bad closure value', { statements: [{ ...goodStatement, closure: 'hidden' }], degraded: [] }],
    ['a closure that only a look back has', { statements: [{ ...goodStatement, closure: 'overridden' }], degraded: [] }],
    ['a non-string aboutText', { statements: [{ ...goodStatement, aboutText: 9 }], degraded: [] }],
    ['a bad savedBy value', { statements: [{ ...goodStatement, savedBy: 'system' }], degraded: [] }],
    ['a non-string savedBy', { statements: [{ ...goodStatement, savedBy: 1 }], degraded: [] }],
    ['a non-enum page visibility type', { statements: [], degraded: [], visibility: 3 }],
    ['a missing degraded', { statements: [] }],
    ['an invalid page visibility', { statements: [], degraded: [], visibility: 'world' }],
  ])('recallMemory rejects %s instead of coercing it empty', async (_n, body) => {
    respondWith(body);
    await expect(workspaceApi.recallMemory('a1', { query: 'x' })).rejects.toBeInstanceOf(
      WorkspaceShapeError,
    );
  });

  it('recallMemory passes through a validated page visibility', async () => {
    respondWith({ statements: [goodStatement], degraded: [], visibility: 'team' });
    const page = await workspaceApi.recallMemory('a1', { query: 'x' });
    expect(page.visibility).toBe('team');
  });

  it('recallMemory accepts savedBy person and agent', async () => {
    respondWith({
      statements: [
        { ...goodStatement, id: 'm1', savedBy: 'person' },
        { ...goodStatement, id: 'm2', savedBy: 'agent' },
      ],
      degraded: [],
    });
    const page = await workspaceApi.recallMemory('a1', { query: 'x' });
    expect(page.statements[0]?.savedBy).toBe('person');
    expect(page.statements[1]?.savedBy).toBe('agent');
  });

  it('rememberMemory resolves only a body carrying a nonblank id', async () => {
    respondWith({ id: 'mem-new' });
    await expect(
      workspaceApi.rememberMemory('a1', { about: 'u', relation: 'r', value: 'v' }),
    ).resolves.toEqual({ id: 'mem-new' });

    for (const body of [{}, null, { id: '' }, { id: 7 }, []]) {
      respondWith(body);
      await expect(
        workspaceApi.rememberMemory('a1', { about: 'u', relation: 'r', value: 'v' }),
      ).rejects.toBeInstanceOf(WorkspaceShapeError);
    }
  });

  it('correctMemory posts { ids, value } and resolves only what was saved', async () => {
    const input = { ids: ['m1', 'm2'], value: 'Denver' };
    const saved = [
      { id: 'n1', value: 'Denver', replaced: ['m1'] },
      { id: 'n2', value: 'Denver', replaced: ['m2'] },
    ];
    const fetchMock = respondWith({ saved });
    await expect(workspaceApi.correctMemory('a 1', input)).resolves.toEqual({ saved });
    expect(fetchMock.mock.calls[0]?.[0] as string).toContain('/agents/a%201/memory/correct');
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(JSON.stringify(input));

    const [one] = saved;
    for (const body of [
      {},
      null,
      [],
      { id: 'n1' },
      { saved: [] },
      { saved: [null] },
      { saved: [{ ...one, id: ' ' }] },
      { saved: [{ ...one, value: 7 }] },
      { saved: [{ ...one, replaced: 'm1' }] },
      { saved: [{ ...one, replaced: [] }] },
      { saved: [one, { ...one, replaced: [7] }] },
    ]) {
      respondWith(body);
      await expect(workspaceApi.correctMemory('a1', input)).rejects.toBeInstanceOf(
        WorkspaceShapeError,
      );
    }
  });

  it('forgetMemory posts the ids, asks for what was corrected too only when told, and resolves only { forgotten: true }', async () => {
    const fetchMock = respondWith({ forgotten: true });
    await expect(workspaceApi.forgetMemory('a1', ['m1'])).resolves.toEqual({
      forgotten: true,
    });
    await workspaceApi.forgetMemory('a1', ['m1'], { correctedToo: true });
    expect(fetchMock.mock.calls.map(([, init]) => init?.body)).toEqual([
      JSON.stringify({ ids: ['m1'] }),
      JSON.stringify({ ids: ['m1'], correctedToo: true }),
    ]);

    for (const body of [{}, null, { forgotten: false }, 'ok', []]) {
      respondWith(body);
      await expect(workspaceApi.forgetMemory('a1', ['m1'])).rejects.toBeInstanceOf(
        WorkspaceShapeError,
      );
    }
  });

  it('unforgetMemory resolves only a { restored: string[] } body', async () => {
    respondWith({ restored: ['m1'] });
    await expect(workspaceApi.unforgetMemory('a1', ['m1'])).resolves.toEqual({
      restored: ['m1'],
    });
    respondWith({ restored: [] });
    await expect(workspaceApi.unforgetMemory('a1', ['m1'])).resolves.toEqual({ restored: [] });

    for (const body of [{}, null, { restored: 'm1' }, { restored: [7] }, { forgotten: true }, []]) {
      respondWith(body);
      await expect(workspaceApi.unforgetMemory('a1', ['m1'])).rejects.toBeInstanceOf(
        WorkspaceShapeError,
      );
    }
  });

  // The route takes ids only, so the values of what was saved stay here.
  it('uncorrectMemory posts { saved } without the values, and resolves only a { undone: boolean } body', async () => {
    const input = {
      saved: [
        { id: 'n1', value: 'Denver', replaced: ['m1', 'm3'] },
        { id: 'n2', replaced: ['m2'] },
      ],
    };
    const fetchMock = respondWith({ undone: true });
    await expect(
      workspaceApi.uncorrectMemory('a 1', input),
    ).resolves.toEqual({ undone: true });
    expect(fetchMock.mock.calls[0]?.[0] as string).toContain('/agents/a%201/memory/uncorrect');
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ saved: [{ id: 'n1', replaced: ['m1', 'm3'] }, { id: 'n2', replaced: ['m2'] }] }),
    );
    vi.restoreAllMocks();

    respondWith({ undone: false });
    await expect(
      workspaceApi.uncorrectMemory('a1', input),
    ).resolves.toEqual({ undone: false });

    for (const body of [{}, null, { undone: 'yes' }, { undone: 1 }, { restored: [] }, []]) {
      vi.restoreAllMocks();
      respondWith(body);
      await expect(
        workspaceApi.uncorrectMemory('a1', input),
      ).rejects.toBeInstanceOf(WorkspaceShapeError);
    }
  });
});

const renewal: PageMemory = {
  id: 'm1',
  aboutText: 'Fellside',
  relation: 'renewal',
  value: 'March',
  when: '2026-12-01T09:00:00.000Z',
};
const contact: PageMemory = { ...renewal, id: 'm2', relation: 'contact', value: 'Maria', savedBy: 'person' };
/** One of everything there can be. */
const goodPages: MemoryPages = {
  shared: false,
  canChange: true,
  sorting: 'working',
  total: 4,
  unsorted: 1,
  topics: [
    {
      id: 'customers',
      name: 'Customers and partners',
      things: [
        {
          id: 'thing-1',
          name: 'Fellside',
          over: false,
          sentences: [{ text: 'Fellside renews in March.', memories: [renewal] }, { memories: [contact] }],
          more: [{ ...renewal, id: 'm3' }],
        },
      ],
      told: [{ ...renewal, id: 'm4', savedBy: 'agent' }],
    },
  ],
  forgotten: [
    { at: '2026-12-02T09:00:00.000Z', ids: ['m5', 'm6'], thing: 'Harrow' },
    { at: '2026-12-02T08:00:00.000Z', ids: ['m7'], text: 'Priya runs the account.' },
    { at: '2026-12-02T07:00:00.000Z', ids: ['m8'], memory: { ...renewal, id: 'm8' } },
    { at: '2026-12-02T06:00:00.000Z', ids: ['m9'] },
  ],
};

type Path = readonly (string | number)[];

/** Every place in `value` that holds something, a list or an object too. */
function pathsIn(value: unknown, at: Path = []): Path[] {
  if (typeof value !== 'object' || value === null) return [at];
  return [...(at.length === 0 ? [] : [at]), ...Object.entries(value).flatMap(([key, one]) => pathsIn(one, [...at, key]))];
}

/** A copy of `goodPages` with something else in this place, or, without `to`, nothing. */
function pagesWith(path: Path, ...to: [unknown?]): unknown {
  const copy = structuredClone(goodPages) as unknown as Record<string | number, unknown>;
  const holder = path.slice(0, -1).reduce((of, key) => of[key] as typeof copy, copy);
  if (to.length === 0) delete holder[path.at(-1)!];
  else holder[path.at(-1)!] = to[0];
  return copy;
}

const OPTIONAL = new Set(['text', 'savedBy', 'thing', 'memory']);

describe('workspaceApi memory pages boundary', () => {
  it('readMemoryPages asks for this agent, sends nothing, and answers the pages', async () => {
    const fetchMock = respondWith(goodPages);
    await expect(workspaceApi.readMemoryPages('a 1')).resolves.toEqual(goodPages);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url as string).toMatch(/\/agents\/a%201\/memory\/pages$/);
    expect(init?.method ?? 'GET').toBe('GET');
    expect(init?.body).toBeUndefined();
    // Asked again and again while it is being sorted, so never answered from the browser's cache.
    expect(init?.cache).toBe('no-store');
  });

  it('a read of the pages that never answers ends as a failed one, and its request is dropped', async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | null | undefined;
      vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
        signal = init?.signal;
        return new Promise(() => {});
      });
      const outcome = expect(workspaceApi.readMemoryPages('a1')).rejects.toBeInstanceOf(RequestTimeoutError);
      await vi.advanceTimersByTimeAsync(MEMORY_PAGES_READ_TIMEOUT_MS - 1);
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await outcome;
      expect(signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits only as long as it is told, where somebody waits for it', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
      const outcome = expect(workspaceApi.readMemoryPages('a1', 8_000)).rejects.toMatchObject({ name: 'RequestTimeoutError', timeoutMs: 8_000 });
      await vi.advanceTimersByTimeAsync(8_000);
      await outcome;
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes empty pages, and a field it does not know', async () => {
    const empty = { shared: true, canChange: false, sorting: 'idle', total: 0, unsorted: 0, topics: [], forgotten: [] };
    respondWith(empty);
    await expect(workspaceApi.readMemoryPages('a1')).resolves.toEqual(empty);
    respondWith(pagesWith(['topics', 0, 'things', 0, 'later'], 'something new'));
    await expect(workspaceApi.readMemoryPages('a1')).resolves.toBeDefined();
    respondWith({ ...goodPages, sorting: 'stopped' });
    await expect(workspaceApi.readMemoryPages('a1')).resolves.toMatchObject({ sorting: 'stopped' });
  });

  it.each(pathsIn(goodPages).map((path) => [path.join('.'), path] as const))(
    'refuses the pages when %s is wrong, or missing',
    async (_name, path) => {
      // No field may hold any of these.
      for (const wrong of [null, {}, [null], path.at(-1) === 'total' || path.at(-1) === 'unsorted' ? '4' : 4]) {
        respondWith(pagesWith(path, wrong));
        await expect(workspaceApi.readMemoryPages('a1'), JSON.stringify(wrong)).rejects.toBeInstanceOf(WorkspaceShapeError);
      }
      const name = String(path.at(-1));
      // One entry less in a list is only a shorter list.
      if (/^\d+$/.test(name)) return;
      respondWith(pagesWith(path));
      const read = workspaceApi.readMemoryPages('a1');
      if (OPTIONAL.has(name)) await expect(read).resolves.toBeDefined();
      else await expect(read).rejects.toBeInstanceOf(WorkspaceShapeError);
    },
  );

  it.each([
    ['no object', 'ok'],
    ['a list', []],
    ['a state it does not know', { ...goodPages, sorting: 'paused' }],
    ['a number below zero', { ...goodPages, total: -1 }],
    ['part of a memory', { ...goodPages, unsorted: 0.5 }],
    ['a memory saved by someone else', pagesWith(['topics', 0, 'told', 0, 'savedBy'], 'system')],
    // Neither could be corrected, forgotten or brought back.
    ['a sentence that stands on nothing', pagesWith(['topics', 0, 'things', 0, 'sentences', 0, 'memories'], [])],
    ['something forgotten without ids', pagesWith(['forgotten', 3, 'ids'], [])],
  ])('refuses %s', async (_name, body) => {
    respondWith(body);
    await expect(workspaceApi.readMemoryPages('a1')).rejects.toBeInstanceOf(WorkspaceShapeError);
  });

  it('says nothing of a memory when it refuses the pages', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    respondWith({ ...goodPages, sorting: 'paused' });
    const error = await workspaceApi.readMemoryPages('a1').catch((e: unknown) => e);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(`${String(error)} ${JSON.stringify(error)} ${JSON.stringify(warn.mock.calls)}`).not.toMatch(/fellside|march|maria|harrow|priya/i);
  });

  it('forgetMemoryThing posts { thing } and resolves only the ids for its Undo', async () => {
    const fetchMock = respondWith({ ids: ['m1', 'm2'] });
    await expect(workspaceApi.forgetMemoryThing('a 1', 'thing-1')).resolves.toEqual({ ids: ['m1', 'm2'] });
    expect(fetchMock.mock.calls[0]?.[0] as string).toMatch(/\/agents\/a%201\/memory\/forget-thing$/);
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ thing: 'thing-1' }));

    // Somebody else forgot the last of it a moment before.
    respondWith({ ids: [] });
    await expect(workspaceApi.forgetMemoryThing('a1', 'thing-1')).resolves.toEqual({ ids: [] });

    for (const body of [{}, null, [], { ids: 'm1' }, { ids: [7] }, { forgotten: true }]) {
      respondWith(body);
      await expect(workspaceApi.forgetMemoryThing('a1', 'thing-1')).rejects.toBeInstanceOf(WorkspaceShapeError);
    }
  });
});
