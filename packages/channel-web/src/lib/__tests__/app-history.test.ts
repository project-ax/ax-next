/**
 * The one module every push, replace and Back goes through (S6b-3a). The leave guard's side of a guarded Back is
 * pinned in `leave-guard.test.tsx`; this pins the history entries it writes and the listeners it tells.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { currentPath, pushPath, readOpenedFrom, readReturnTo, replacePath, subscribePath } from '../app-history';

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

  it('readOpenedFrom answers where a chain of returnTos started, however deep', () => {
    const isKnown = (path: string) => (path.startsWith('/workspace') ? path : null);
    window.history.replaceState(null, '', '/workspace/tasks');
    // Opening names the start; a move inside carries it; an entry opened from inside remembers both.
    pushPath('/workspace/settings/skills', { returnTo: '/workspace/tasks', openedFrom: '/workspace/tasks' });
    expect(window.history.state).toEqual({ returnTo: '/workspace/tasks' });
    pushPath('/workspace/settings/routines', { returnTo: '/workspace/tasks' });
    pushPath('/workspace/settings/routines/agents/a1/r1/edit', { returnTo: '/workspace/settings/routines' });
    expect(readReturnTo(isKnown)).toBe('/workspace/settings/routines');
    expect(readOpenedFrom(isKnown)).toBe('/workspace/tasks');
    replacePath('/workspace/settings/routines/agents/a1/r1/edit', { returnTo: '/workspace/settings/routines' });
    expect(readOpenedFrom(isKnown)).toBe('/workspace/tasks');
    // A named start wins over the carried one.
    pushPath('/workspace/settings/skills', { returnTo: '/workspace/agents/a1', openedFrom: '/workspace/agents/a1' });
    expect(readOpenedFrom(isKnown)).toBe('/workspace/agents/a1');
    // An entry with no returnTo ends the chain.
    pushPath('/workspace/tasks');
    expect(readOpenedFrom(isKnown)).toBeNull();
    pushPath('/workspace/tasks/new', { returnTo: '/workspace/tasks' });
    expect(readOpenedFrom(isKnown)).toBe('/workspace/tasks');
  });

  it('readOpenedFrom goes through isKnown, never raw', () => {
    const isKnown = vi.fn((path: string) => (path === '/workspace/tasks' ? path : null));
    window.history.replaceState({ returnTo: '/workspace/tasks', openedFrom: '//evil.example' }, '', '/workspace/x');
    expect(readOpenedFrom(isKnown)).toBeNull();
    window.history.replaceState({ returnTo: '/workspace/tasks', openedFrom: 7 }, '', '/workspace/x');
    expect(readOpenedFrom(isKnown)).toBe('/workspace/tasks');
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
