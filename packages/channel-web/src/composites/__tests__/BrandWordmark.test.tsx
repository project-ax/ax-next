/** BrandWordmark: the product's name drawn as its mark. */
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { BrandWordmark } from '../BrandWordmark';

describe('BrandWordmark', () => {
  it('draws the name in the brand colour, with no dot unless asked', () => {
    const { container } = render(<BrandWordmark name="ax" tone="brand" />);
    expect(container.textContent).toBe('ax');
    expect(container.firstElementChild).toHaveClass('ax-text-brand');
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
  });

  it('the plain tone draws the name in the text colour', () => {
    const { container } = render(<BrandWordmark name="Canopy" tone="plain" />);
    expect(container.firstElementChild).toHaveClass('ax-text-fg');
    expect(container.firstElementChild).not.toHaveClass('ax-text-brand');
  });

  it('the dot is decorative: hidden, and no words of its own', () => {
    const { container } = render(<BrandWordmark name="Canopy AI" tone="brand" dot />);
    const dot = container.querySelector('[aria-hidden="true"]');
    expect(dot).not.toBeNull();
    expect(dot!.textContent).toBe('');
    expect(container.textContent).toBe('Canopy AI');
  });

  it('draws a hostile name as text', () => {
    const name = '<img src=x onerror=alert(1)>';
    const { container } = render(<BrandWordmark name={name} tone="brand" dot />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe(name);
  });
});
