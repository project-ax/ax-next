/** GrantLinesLanding: where focus lands after a grant line is revoked. */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { GrantLinesLanding } from '../GrantLinesLanding';

/** Mirrors ConsentRegion's list: the package's outline ring, drawn on keyboard focus. */
const OUTLINE_RING = [
  'focus-visible:ax-outline',
  'focus-visible:ax-outline-2',
  'focus-visible:ax-outline-offset-2',
  'focus-visible:ax-outline-line-ring',
];

describe('GrantLinesLanding', () => {
  it('is a focus target code can reach, with the outline ring and no role', () => {
    render(
      <GrantLinesLanding>
        <p>A line</p>
      </GrantLinesLanding>,
    );
    const box = screen.getByText('A line').parentElement as HTMLElement;
    expect(box).toHaveAttribute('tabindex', '-1');
    expect(box).toHaveAttribute('data-return-focus', 'grant-lines');
    expect(box).toHaveClass(...OUTLINE_RING);
    expect(box).not.toHaveAttribute('role');
  });

  it('takes focus when found by its mark', () => {
    render(<GrantLinesLanding>{null}</GrantLinesLanding>);
    const box = document.querySelector<HTMLElement>('[data-return-focus="grant-lines"]');
    expect(box).not.toBeNull();
    box!.focus();
    expect(document.activeElement).toBe(box);
  });
});
