/** PinnedReceipt: the memory Undo receipt, stuck to the bottom of the scrolling list. */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PinnedReceipt } from '../PinnedReceipt';

describe('PinnedReceipt', () => {
  it('sticks to the bottom and holds its child', () => {
    render(
      <PinnedReceipt>
        <button type="button">Undo</button>
      </PinnedReceipt>,
    );
    const button = screen.getByRole('button', { name: 'Undo' });
    const box = button.parentElement!;
    expect(box).toHaveClass('ax-sticky', 'ax-bottom-none');
    expect(box).toContainElement(button);
  });
});
