/** BrandWordmark: the product's name drawn as its mark. */
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { BrandWordmark } from '../BrandWordmark';

describe('BrandWordmark', () => {
  it('draws the name in the brand colour, with no dot unless asked', () => {
    const { container } = render(<BrandWordmark name="ax" />);
    expect(container.textContent).toBe('ax');
    expect(container.firstElementChild).toHaveClass('ax-text-brand');
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
  });

  // The brand colour is the text colour (tokens.test), so a second tone would look the same.
  it('has one colour, with a dot or without', () => {
    const { container } = render(
      <>
        <BrandWordmark name="Canopy" />
        <BrandWordmark name="Canopy" dot />
      </>,
    );
    const colours = [...container.children].map((el) => [...el.classList].filter((c) => /^ax-text-(brand|fg)/.test(c)));
    expect(colours).toEqual([['ax-text-brand'], ['ax-text-brand']]);
  });

  it('the dot is decorative: hidden, and no words of its own', () => {
    const { container } = render(<BrandWordmark name="Canopy AI" dot />);
    const dot = container.querySelector('[aria-hidden="true"]');
    expect(dot).not.toBeNull();
    expect(dot!.textContent).toBe('');
    expect(container.textContent).toBe('Canopy AI');
  });

  it('draws a hostile name as text', () => {
    const name = '<img src=x onerror=alert(1)>';
    const { container } = render(<BrandWordmark name={name} dot />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe(name);
  });
});
