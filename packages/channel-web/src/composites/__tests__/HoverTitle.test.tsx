import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { HoverTitle } from '../HoverTitle';

describe('HoverTitle', () => {
  it('puts the whole sentence in a title on its words, with no Tab stop', () => {
    render(
      <HoverTitle title="Finished Oct 31">
        <b>Oct 31</b>
      </HoverTitle>,
    );
    const el = screen.getByTitle('Finished Oct 31');
    expect(el).toContainElement(screen.getByText('Oct 31'));
    expect(el).not.toHaveAttribute('tabindex');
  });
});
