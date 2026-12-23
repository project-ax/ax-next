import { describe, expect, it, vi } from 'vitest';
import { answering, status } from './answers';

describe('answering', () => {
  const read = async (f: typeof fetch, path: string, init?: RequestInit) => (await f(path, init)).json() as Promise<unknown>;

  it('prefers an exact path to a pattern', async () => {
    const f = answering([{ 'GET /a/:id': 'pattern', 'GET /a/new': 'exact' }], vi.fn());
    expect(await read(f, '/a/new?x=1')).toBe('exact');
    expect(await read(f, '/a/7')).toBe('pattern');
  });

  it('prefers a later table, even when the earlier one is exact', async () => {
    const f = answering([{ 'GET /a/new': 'default' }, { 'GET /a/:id': 'story' }], vi.fn());
    expect(await read(f, '/a/new')).toBe('story');
  });

  it('records a request with no answer and gives 501', async () => {
    const heard = vi.fn();
    const f = answering([{ 'GET /a/:id': 1 }], heard);
    expect((await f('/a/7', { method: 'post' })).status).toBe(501);
    expect((await f('/a/7/b?q=1')).status).toBe(501);
    expect((await f('/a/')).status).toBe(501);
    expect(heard.mock.calls.flat()).toEqual(['POST /a/7', 'GET /a/7/b?q=1', 'GET /a/']);
  });

  it('gives a function the request, and answers with a status', async () => {
    const f = answering([{ 'PUT /a': ({ body }) => body, 'GET /a': status(403, { error: 'no' }) }], vi.fn());
    expect(await read(f, '/a', { method: 'PUT', body: '{"n":1}' })).toEqual({ n: 1 });
    expect((await f('/a')).status).toBe(403);
  });
});
