/**
 * `workspaceApi.agent` when the host never answers. The page holds Send while it waits for a chat, so the wait ends.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RequestTimeoutError } from '../http';
import { toReadOutcome } from '../read-register';
import { AGENT_READ_TIMEOUT_MS, workspaceApi } from '../workspace-api';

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

it('gives up on a chat after a while, as on any read that failed, and drops the request', async () => {
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>(() => {}));
  const failed = vi.fn();
  workspaceApi.agent('a1', 'c1').catch(failed);
  await vi.advanceTimersByTimeAsync(AGENT_READ_TIMEOUT_MS - 1);
  expect(failed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  const [e] = failed.mock.calls[0]!;
  expect(e).toBeInstanceOf(RequestTimeoutError);
  expect(toReadOutcome(e)).toBe('failed');
  expect(fetchSpy.mock.calls[0]![1]!.signal!.aborted).toBe(true);
});
