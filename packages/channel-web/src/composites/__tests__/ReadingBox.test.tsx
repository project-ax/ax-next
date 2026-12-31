/**
 * ReadingBox: somebody else's text, in a box that scrolls past a screenful. The keyboard can reach it when there is more
 * to read than it shows, and it says so, because some systems hide the scrollbar.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ReadingBox } from '../ReadingBox';

afterEach(() => vi.restoreAllMocks());

const draw = () =>
  render(
    <ReadingBox label="How to do it" more="Scroll to read all of it.">
      <p>Read each quote.</p>
    </ReadingBox>,
  );

describe('ReadingBox', () => {
  it('is a named group around what it holds, and no stop for Tab when all of it shows', () => {
    draw();
    const box = screen.getByRole('group', { name: 'How to do it' });
    expect(box).toContainElement(screen.getByText('Read each quote.'));
    expect(box).toHaveAttribute('tabindex', '-1');
    expect(screen.queryByText('Scroll to read all of it.')).toBeNull();
  });

  it('has the background of the package\u2019s quoted words', () => {
    draw();
    const box = screen.getByRole('group', { name: 'How to do it' }).parentElement!;
    expect(box.className).toMatch(/(^| )ax-bg-muted/);
  });

  it('is reached by Tab, to scroll it, and says there is more when there is', () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(320);
    draw();
    const box = screen.getByRole('group', { name: 'How to do it' });
    expect(box).toHaveAttribute('tabindex', '0');
    expect(box).not.toContainElement(screen.getByText('Scroll to read all of it.'));
  });
});
