/**
 * BrandMark — the product mark in the chat sidebar, admin sidebar, sign-in
 * card, and setup wizard. One source of truth, now driven by the operator's
 * branding config (`useBranding()`):
 *
 *   - No logo            → the Figma AX mark + name, or a dot + custom name.
 *   - Logo, type "full"  → the logo alone (it carries its own wordmark).
 *   - Logo, type "icon"  → a small square logo + the name beside it.
 *
 * Light/dark: render the variant matching the resolved theme; if only a light
 * logo is set, CSS-invert it in dark mode (ideal for monochrome marks).
 *
 * The default AX mark + name is also the loading state — BrandMark mounts after
 * App's own loading gate, so a branded deploy lands straight on its logo
 * without flashing "ax", while an unbranded deploy shows "ax" immediately.
 *
 * `size` tracks the call-sites: `md` (19px wordmark) for sidebar headers, `xl`
 * (28px) for the login + setup cards. The logo height tracks the wordmark.
 */
import { Image } from '@project-ax/ui';
import { cn } from '@/lib/utils';
import { useBranding } from '@/lib/branding-context';
import { logoUrl } from '@/lib/branding';
import { useResolvedTheme } from '@/lib/theme';
import { AxDesignMark } from './AxDesignMark';

export type BrandMarkSize = 'md' | 'xl';

export interface BrandMarkProps {
  size?: BrandMarkSize;
  className?: string;
}

const SIZE: Record<
  BrandMarkSize,
  { dot: string; word: string; logo: 'sm' | 'md' }
> = {
  md: {
    dot: 'size-1.5',
    word: 'text-[19px] font-medium tracking-[-0.015em] leading-none',
    logo: 'sm',
  },
  xl: {
    dot: 'size-2',
    word: 'text-[28px] font-medium tracking-[-0.015em] leading-none',
    logo: 'md',
  },
};

export function BrandMark({ size = 'md', className, workspace = false }: BrandMarkProps & { workspace?: boolean }) {
  const cfg = SIZE[size];
  const { branding, loaded } = useBranding();
  const resolved = useResolvedTheme();
  const name = branding.name.length > 0 ? branding.name : 'ax';

  const showLogo = loaded && branding.light;
  if (!showLogo) {
    return (
      <span className={cn('flex items-center gap-2.5', className)}>
        {name === 'ax' ? <AxDesignMark /> : <span aria-hidden="true" className={cn('inline-block rounded-full bg-primary', cfg.dot)} />}
        <span className={cn(cfg.word, 'ax-brand font-brand', workspace && 'text-[29px] font-semibold tracking-[-0.02em]')}>{name}</span>
      </span>
    );
  }

  const dark = resolved === 'dark';
  const variant: 'light' | 'dark' = dark && branding.dark ? 'dark' : 'light';
  const invert = dark && !branding.dark;
  const src = logoUrl(variant, branding.version);

  // A light-only logo is inverted in dark mode (`invert`): ideal for monochrome marks; a multi-color
  // logo should supply an explicit dark variant instead.
  if (branding.logoType === 'icon') {
    return (
      <span className={cn('flex items-center gap-2.5', className)}>
        <Image src={src} alt="" size={cfg.logo} invert={invert} />
        <span className={cn(cfg.word, 'text-foreground', workspace && 'font-brand text-[15px] font-semibold tracking-normal')}>{name}</span>
      </span>
    );
  }

  // logoType === 'full' — the logo carries its own wordmark, so render it alone.
  return (
    <span className={cn('flex items-center gap-2.5', className)}>
      <Image src={src} alt={name} size={cfg.logo} shape="wide" invert={invert} />
    </span>
  );
}
