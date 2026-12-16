import { describe, it, expect, vi, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import { BrandMark } from '../BrandMark';
import * as brandingContext from '@/lib/branding-context';
import * as theme from '@/lib/theme';
import type { Branding } from '@/lib/branding';

function mockBranding(branding: Branding, loaded = true): void {
  vi.spyOn(brandingContext, 'useBranding').mockReturnValue({
    branding,
    loaded,
    refresh: () => {},
  });
}
function mockTheme(resolved: 'light' | 'dark'): void {
  vi.spyOn(theme, 'useResolvedTheme').mockReturnValue(resolved);
}

const base: Branding = {
  name: '',
  logoType: 'full',
  light: false,
  dark: false,
  version: '',
};

afterEach(() => vi.restoreAllMocks());

describe('BrandMark — no logo', () => {
  it('shows the Figma mark and default "ax" wordmark when nothing is branded', () => {
    mockBranding(base);
    mockTheme('light');
    const { container } = render(<BrandMark />);
    expect(container.textContent).toContain('ax');
    expect(container.querySelector('img')).toHaveAttribute('aria-hidden', 'true');
  });

  it('shows the configured name (no logo) as text beside the dot', () => {
    mockBranding({ ...base, name: 'Canopy AI' });
    mockTheme('light');
    const { container } = render(<BrandMark />);
    expect(container.textContent).toContain('Canopy AI');
    expect(container.querySelector('img')).toBeNull();
  });

  it('shows the default mark while the configured logo is still loading', () => {
    mockBranding({ ...base, light: true, version: 'V1' }, false);
    mockTheme('light');
    const { container } = render(<BrandMark />);
    expect(container.querySelector('img')).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelector('img')?.getAttribute('src')).not.toContain('/api/branding/');
  });
});

describe('BrandMark — full logo', () => {
  it('renders only the light logo in light mode', () => {
    mockBranding({ ...base, name: 'Canopy', logoType: 'full', light: true, version: 'V1' });
    mockTheme('light');
    const { container } = render(<BrandMark />);
    const img = container.querySelector('img');
    expect(img?.getAttribute('src')).toContain('/api/branding/logo/light?v=V1');
    expect(container.textContent).not.toContain('Canopy'); // full logo carries the wordmark
    expect(img).not.toHaveClass('ax-invert'); // light mode: never inverted
  });

  it('names the full logo by the product name, and by "ax" when none is set', () => {
    mockBranding({ ...base, name: 'Canopy', logoType: 'full', light: true, version: 'V1' });
    mockTheme('light');
    const first = render(<BrandMark />);
    expect(first.getByRole('img', { name: 'Canopy' }).getAttribute('src')).toContain('/api/branding/logo/light');
    first.unmount();
    mockBranding({ ...base, logoType: 'full', light: true, version: 'V1' });
    const second = render(<BrandMark />);
    expect(second.getByRole('img', { name: 'ax' })).toBeInTheDocument();
  });

  it('renders the dark logo in dark mode when one is set', () => {
    mockBranding({ ...base, logoType: 'full', light: true, dark: true, version: 'V2' });
    mockTheme('dark');
    const img = render(<BrandMark />).container.querySelector('img');
    expect(img?.getAttribute('src')).toContain('/api/branding/logo/dark?v=V2');
  });

  it('CSS-inverts the light logo in dark mode when no dark variant is set', () => {
    mockBranding({ ...base, logoType: 'full', light: true, dark: false, version: 'V3' });
    mockTheme('dark');
    const img = render(<BrandMark />).container.querySelector('img') as HTMLImageElement;
    expect(img.getAttribute('src')).toContain('/api/branding/logo/light?v=V3');
    expect(img).toHaveClass('ax-invert');
    expect(img.hasAttribute('style')).toBe(false);
  });

  it('does not invert the dark variant in dark mode', () => {
    mockBranding({ ...base, logoType: 'full', light: true, dark: true, version: 'V2' });
    mockTheme('dark');
    const img = render(<BrandMark />).container.querySelector('img') as HTMLImageElement;
    expect(img).not.toHaveClass('ax-invert');
  });
});

describe('BrandMark — icon logo', () => {
  it('renders the icon AND the name beside it', () => {
    mockBranding({ ...base, name: 'Canopy', logoType: 'icon', light: true, version: 'V4' });
    mockTheme('light');
    const { container } = render(<BrandMark />);
    expect(container.querySelector('img')).toBeTruthy();
    expect(container.textContent).toContain('Canopy');
  });

  it('keeps the icon decorative (the name beside it is the label)', () => {
    mockBranding({ ...base, name: 'Canopy', logoType: 'icon', light: true, version: 'V4' });
    mockTheme('light');
    const { container, queryByRole } = render(<BrandMark />);
    const img = container.querySelector('img') as HTMLImageElement;
    expect(img.getAttribute('alt')).toBe('');
    expect(img).toHaveAttribute('aria-hidden', 'true');
    expect(queryByRole('img')).toBeNull();
    expect(img).not.toHaveClass('ax-invert');
  });

  it('inverts the icon in dark mode when only a light logo is set', () => {
    mockBranding({ ...base, name: 'Canopy', logoType: 'icon', light: true, dark: false, version: 'V4' });
    mockTheme('dark');
    const img = render(<BrandMark />).container.querySelector('img') as HTMLImageElement;
    expect(img).toHaveClass('ax-invert');
    expect(img.hasAttribute('style')).toBe(false);
  });
});

describe('BrandMark — the name is words, never markup (S8-5)', () => {
  const hostile = '<img src=x onerror=alert(1)>';

  it('draws a hostile custom name as text, with no logo', () => {
    mockBranding({ ...base, name: hostile });
    mockTheme('light');
    const { container } = render(<BrandMark size="xl" />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe(hostile);
  });

  it('draws a hostile name as text beside an icon logo, in both sizes', () => {
    mockBranding({ ...base, name: hostile, logoType: 'icon', light: true, version: 'V4' });
    mockTheme('light');
    for (const size of ['md', 'xl'] as const) {
      const { container, unmount } = render(<BrandMark size={size} />);
      expect(container.querySelectorAll('img')).toHaveLength(1);
      expect(container.textContent).toBe(hostile);
      unmount();
    }
  });

  it("a custom name's dot is decorative", () => {
    mockBranding({ ...base, name: 'Canopy AI' });
    mockTheme('light');
    const { container } = render(<BrandMark />);
    const dot = container.querySelector('[aria-hidden="true"]');
    expect(dot).not.toBeNull();
    expect(dot!.textContent).toBe('');
  });
});
