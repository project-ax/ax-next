/** MemoryUsedScope: the memory chip's test handle. */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryUsedScope } from '../MemoryUsedScope';

describe('MemoryUsedScope', () => {
  it('is found by its test id, holds its child and draws nothing', () => {
    render(
      <MemoryUsedScope>
        <p>Used 2 memories</p>
      </MemoryUsedScope>,
    );
    const box = screen.getByTestId('workspace-memory-used');
    expect(box).toContainElement(screen.getByText('Used 2 memories'));
    expect(box).not.toHaveAttribute('class');
  });
});
