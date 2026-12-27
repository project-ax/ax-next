/**
 * `workspaceApi.agent` when the host is slow or never answers. A long chat has to open, so the wait is long. While it
 * holds Send, it is short.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RequestTimeoutError } from '../http';
import { toReadOutcome } from '../read-register';
import { workspaceApi } from '../workspace-api';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('asks for a chat again without waiting for an earlier answer: a browser queues the same read unless it isn’t cached', () => {
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>(() => {}));
  void workspaceApi.agent('a1', 'c1').catch(() => {});
  expect(fetchSpy.mock.calls[0]![1]!.cache).toBe('no-store');
});

it.each([
  { what: 'a chat', options: undefined, seconds: 60 },
  { what: 'one that holds Send', options: { holdsSend: true }, seconds: 15 },
])('gives up on $what after $seconds seconds, as on any read that failed, and drops the request', async ({ options, seconds }) => {
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>(() => {}));
  const failed = vi.fn();
  workspaceApi.agent('a1', 'c1', options).catch(failed);
  await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
  expect(failed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  const [e] = failed.mock.calls[0]!;
  expect(e).toBeInstanceOf(RequestTimeoutError);
  expect(toReadOutcome(e)).toBe('failed');
  expect(fetchSpy.mock.calls[0]![1]!.signal!.aborted).toBe(true);
});
