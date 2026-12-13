/**
 * The one module every push, replace and Back goes through (S6b-3a). The leave guard's side of a guarded Back is
 * pinned in `leave-guard.test.tsx`; this pins the history entries it writes and the listeners it tells.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { currentPath, pushPath, readReturnTo, replacePath, subscribePath } from '../app-history';

let unsubscribe: (() => void) | null = null;

beforeEach(() => {
  window.history.replaceState(null, '', '/workspace');
});

afterEach(() => {
  unsubscribe?.();
  unsubscribe = null;
});

describe('app-history', () => {
  it('pushPath writes returnTo into history.state and tells listeners', () => {
    const listener = vi.fn();
    unsubscribe = subscribePath(listener);

    pushPath('/workspace/tasks/new', { returnTo: '/workspace/tasks' });

    expect(window.location.pathname).toBe('/workspace/tasks/new');
    expect(currentPath()).toBe('/workspace/tasks/new');
    expect(window.history.state).toEqual({ returnTo: '/workspace/tasks' });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith('/workspace/tasks/new');
  });

  it('replacePath without returnTo writes null state', () => {
    window.history.replaceState({ returnTo: '/workspace/tasks' }, '', '/workspace/tasks/new');
    const listener = vi.fn();
    unsubscribe = subscribePath(listener);
    const before = window.history.length;

    replacePath('/workspace/tasks');

    expect(window.location.pathname).toBe('/workspace/tasks');
    expect(window.history.state).toBeNull();
    expect(window.history.length).toBe(before);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith('/workspace/tasks');
  });

  it('readReturnTo returns the canonical path only when isKnown accepts it', () => {
    // Accepts one known route, spelled canonically; everything else is unknown.
    const isKnown = vi.fn((path: string) => (path === '/workspace/tasks' || path === '/workspace/tasks/' ? '/workspace/tasks' : null));

    window.history.replaceState(null, '', '/workspace/tasks/new');
    expect(readReturnTo(isKnown)).toBeNull();

    window.history.replaceState({ returnTo: 42 }, '', '/workspace/tasks/new');
    expect(readReturnTo(isKnown)).toBeNull();

    window.history.replaceState({ returnTo: '/evil' }, '', '/workspace/tasks/new');
    expect(readReturnTo(isKnown)).toBeNull();

    window.history.replaceState({ returnTo: '/workspace/tasks' }, '', '/workspace/tasks/new');
    expect(readReturnTo(isKnown)).toBe('/workspace/tasks');

    // The answer is isKnown's re-serialized path, never the raw value.
    window.history.replaceState({ returnTo: '/workspace/tasks/' }, '', '/workspace/tasks/new');
    expect(readReturnTo(isKnown)).toBe('/workspace/tasks');

    // isKnown never saw a non-string.
    expect(isKnown.mock.calls.every(([p]) => typeof p === 'string')).toBe(true);
  });

  it('a popstate tells listeners the new path', async () => {
    pushPath('/workspace/tasks');
    pushPath('/workspace/activity');
    const listener = vi.fn();
    unsubscribe = subscribePath(listener);

    window.history.back();

    await waitFor(() => expect(listener).toHaveBeenCalledWith('/workspace/tasks'));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(currentPath()).toBe('/workspace/tasks');
  });
});
