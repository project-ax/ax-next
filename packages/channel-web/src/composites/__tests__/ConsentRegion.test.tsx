/**
 * ConsentRegion: the box a consent surface's rows sit in (TASK-427). The thread's grants and Today's "Your queue" are
 * both one. An answer that removes its row hands focus back to it, so it is a named group that code can focus and Tab
 * never stops on, it outlives its rows, and it draws nothing of its own: an empty one is empty.
 */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { returnFocusToConsentRegion } from '@/lib/consent-focus';
import { ConsentRegion } from '../ConsentRegion';

/** The package's outline ring, the one its buttons and landings draw on keyboard focus. */
const OUTLINE_RING = [
  'focus-visible:ax-outline',
  'focus-visible:ax-outline-2',
  'focus-visible:ax-outline-offset-2',
  'focus-visible:ax-outline-line-ring',
];

/** A class without its variants: `focus-visible:ring-2` is `ring-2`. */
const utility = (cls: string): string => cls.slice(cls.lastIndexOf(':') + 1);

describe('ConsentRegion', () => {
  it('is a named group that only code can focus, with the outline ring', () => {
    render(<ConsentRegion label="Your queue" />);
    const region = screen.getByRole('group', { name: 'Your queue' });
    expect(region).toHaveAttribute('tabindex', '-1');
    // The mark `returnFocusToConsentRegion` walks up to, by the name every surface and test uses.
    expect(region.getAttribute('data-consent-region')).toBe('');
    expect(region).toHaveClass(...OUTLINE_RING);
    // The outline, not a box-shadow ring: no `ring` utility, the app's or the preset's.
    expect([...region.classList].filter((c) => /^(ax-)?ring(-|$)/.test(utility(c)))).toEqual([]);
  });

  it('renders only its children, so an empty one is empty', () => {
    // Both callers gate their list inside the region, so "nothing waiting" arrives as `false`.
    const { rerender } = render(<ConsentRegion label="Your queue">{false}</ConsentRegion>);
    const region = screen.getByRole('group', { name: 'Your queue' });
    expect(region).toBeEmptyDOMElement();

    rerender(
      <ConsentRegion label="Your queue">
        <p>A row</p>
      </ConsentRegion>,
    );
    // No box of its own between the region and what it holds.
    expect(region.childNodes).toHaveLength(1);
    expect(region.firstElementChild).toBe(screen.getByText('A row'));

    // The last row goes and the region stays, the same node: the answer that removed the row handed focus to it.
    rerender(<ConsentRegion label="Your queue">{false}</ConsentRegion>);
    expect(screen.getByRole('group', { name: 'Your queue' })).toBe(region);
    expect(region).toBeEmptyDOMElement();
  });

  it('takes the focus a resolved row inside it hands back', () => {
    render(
      <ConsentRegion label="Permission requests for Quill">
        <div>
          <div>
            <button type="button">Not now</button>
          </div>
        </div>
      </ConsentRegion>,
    );
    const pressed = screen.getByRole('button', { name: 'Not now' });
    pressed.focus();
    expect(returnFocusToConsentRegion(pressed)).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Permission requests for Quill' }));
  });
});
