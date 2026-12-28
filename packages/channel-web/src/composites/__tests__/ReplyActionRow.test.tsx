/** ReplyActionRow: the icons under a reply, then its time, on one line. */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ReplyActionRow } from '../ReplyActionRow';

describe('ReplyActionRow', () => {
  it('puts the icons first and the time last', () => {
    render(<ReplyActionRow time="6:12 AM" memories={<button type="button">M</button>} copy={<button type="button">C</button>} />);
    const row = screen.getByTestId('reply-actions');
    expect(row).toHaveTextContent(/^CM6:12 AM$/);
    for (const c of ['ax-flex', 'ax-min-w-none', 'ax-items-center']) expect(row).toHaveClass(c);
  });

  it('leaves no empty line of text where there is no time', () => {
    render(<ReplyActionRow copy={<button type="button">C</button>} />);
    expect(screen.getByTestId('reply-actions').children).toHaveLength(1);
  });

  it('nor an empty place where there are no icons', () => {
    render(<ReplyActionRow time="6:12 AM" />);
    expect(screen.getByTestId('reply-actions').children).toHaveLength(1);
  });
});
