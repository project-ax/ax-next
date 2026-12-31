/** LogoPreviewTile: one branding preview tile, light or dark whatever the app's theme. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import * as theme from '@/lib/theme';
import { LogoPreviewTile } from '../LogoPreviewTile';

afterEach(() => vi.restoreAllMocks());

const LOGO = '/api/branding/logo/light?v=V1';

// The tile's surface: the element the mark sits in.
function surfaceOf(el: HTMLElement): HTMLElement {
  return el.closest('div') as HTMLElement;
}

describe('LogoPreviewTile', () => {
  it.each([
    ['light', 'light', false],
    ['light', 'dark', true],
    ['dark', 'dark', false],
    ['dark', 'light', true],
  ] as const)('on a %s theme the %s tile is filled: %s', (app, surface, filled) => {
    vi.spyOn(theme, 'useResolvedTheme').mockReturnValue(app);
    render(<LogoPreviewTile surface={surface} src={null} invert={false} name="Canopy" logoType="full" />);
    const tile = surfaceOf(screen.getByText('Canopy'));
    if (filled) expect(tile).toHaveClass('ax-bg-fg', 'ax-text-surface');
    else expect(tile).not.toHaveClass('ax-bg-fg');
    // A card draws no box any more, so both tiles draw their own.
    expect(tile).toHaveClass('ax-rounded-lg');
    expect(tile.className).toMatch(/(^| )ax-bg-/);
  });

  it('with no logo: a decorative dot and the name as text', () => {
    vi.spyOn(theme, 'useResolvedTheme').mockReturnValue('light');
    const { container } = render(<LogoPreviewTile surface="light" src={null} invert={false} name="Canopy" logoType="icon" />);
    expect(container.querySelector('img')).toBeNull();
    const dot = container.querySelector('[aria-hidden="true"]');
    expect(dot).not.toBeNull();
    expect(dot!.textContent).toBe('');
    expect(container.textContent).toBe('Canopy');
  });

  it('an icon logo is decorative beside the name', () => {
    vi.spyOn(theme, 'useResolvedTheme').mockReturnValue('light');
    const { container } = render(<LogoPreviewTile surface="light" src={LOGO} invert={false} name="Canopy" logoType="icon" />);
    const img = container.querySelector('img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(LOGO);
    expect(img.getAttribute('alt')).toBe('');
    expect(img).toHaveAttribute('aria-hidden', 'true');
    expect(container.textContent).toBe('Canopy');
  });

  it('a full logo is the picture alone, named by the name', () => {
    vi.spyOn(theme, 'useResolvedTheme').mockReturnValue('light');
    const { container } = render(<LogoPreviewTile surface="dark" src={LOGO} invert name="Canopy" logoType="full" />);
    const img = screen.getByRole('img', { name: 'Canopy' });
    expect(img.getAttribute('src')).toBe(LOGO);
    expect(container.textContent).toBe('');
  });

  it('inverts the picture only when asked (a light-only logo on the dark tile)', () => {
    vi.spyOn(theme, 'useResolvedTheme').mockReturnValue('light');
    const { rerender } = render(<LogoPreviewTile surface="dark" src={LOGO} invert name="Canopy" logoType="full" />);
    expect(screen.getByRole('img', { name: 'Canopy' })).toHaveClass('ax-invert');
    rerender(<LogoPreviewTile surface="light" src={LOGO} invert={false} name="Canopy" logoType="full" />);
    expect(screen.getByRole('img', { name: 'Canopy' })).not.toHaveClass('ax-invert');
  });

  it('draws a hostile name as text', () => {
    vi.spyOn(theme, 'useResolvedTheme').mockReturnValue('dark');
    const name = '<img src=x onerror=alert(1)>';
    const { container } = render(<LogoPreviewTile surface="light" src={null} invert={false} name={name} logoType="icon" />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe(name);
  });
});
