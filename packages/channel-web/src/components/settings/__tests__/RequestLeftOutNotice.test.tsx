/** RequestLeftOutNotice: what an agent's connector request asked for that the form leaves out. */
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { RequestLeftOutNotice } from '../RequestLeftOutNotice';

describe('RequestLeftOutNotice', () => {
  it('lists every left-out item, in order, in a list named for what it holds', () => {
    render(<RequestLeftOutNotice items={['the npm package left-pad', 'a key named LOOSE_KEY']} />);
    const list = screen.getByRole('list', { name: 'What this request also asked for' });
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'the npm package left-pad',
      'a key named LOOSE_KEY',
    ]);
    expect(screen.getByText('This request also asked for:').closest('[role]')).toHaveAttribute('role', 'status');
  });

  it('draws an agent-written item as text, never markup', () => {
    const item = '<img src=x onerror=alert(1)>';
    const { container } = render(<RequestLeftOutNotice items={[item]} />);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('listitem').textContent).toBe(item);
  });

  it('draws nothing when nothing was left out', () => {
    const { container } = render(<RequestLeftOutNotice items={[]} />);
    expect(container.innerHTML).toBe('');
  });
});
