import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useHeldThroughClose } from '../use-held-through-close';

describe('useHeldThroughClose', () => {
  it('a dialog keeps drawing its last value until its close has finished, then lets go', () => {
    const { result, rerender } = renderHook(({ v }: { v: string | null }) => useHeldThroughClose(v), {
      initialProps: { v: 'axl_code' as string | null },
    });
    expect(result.current.held).toBe('axl_code');
    rerender({ v: null });
    expect(result.current.held).toBe('axl_code');
    act(() => result.current.release());
    expect(result.current.held).toBeNull();
    rerender({ v: 'next' });
    expect(result.current.held).toBe('next');
  });
});
