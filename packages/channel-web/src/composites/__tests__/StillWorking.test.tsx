/**
 * StillWorking: "Thinking…" under a live reply, once its words have sat still for 1200ms. The wait starts again
 * whenever the text grows, so a streaming reply never shows it.
 */
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { StillWorking } from '../StillWorking';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const shown = (): boolean => screen.queryByTestId('still-working') !== null;

describe('StillWorking', () => {
  it('appears only once the words have sat still for 1200ms', () => {
    render(<StillWorking text="Hello" />);
    act(() => vi.advanceTimersByTime(1199));
    expect(shown()).toBe(false);
    act(() => vi.advanceTimersByTime(1));
    expect(shown()).toBe(true);
    expect(screen.getByText('Thinking…')).toBeTruthy();
  });

  it('goes away when the text grows, and waits the full 1200ms again', () => {
    const { rerender } = render(<StillWorking text="Hello" />);
    act(() => vi.advanceTimersByTime(1200));
    expect(shown()).toBe(true);
    rerender(<StillWorking text="Hello there" />);
    expect(shown()).toBe(false);
    act(() => vi.advanceTimersByTime(1199));
    expect(shown()).toBe(false);
    act(() => vi.advanceTimersByTime(1));
    expect(shown()).toBe(true);
  });
});
