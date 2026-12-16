/**
 * BrandMark — the product mark at the top of the workspace sidebar, the sign-in
 * page, the boot screen and the setup wizard. One source of truth, driven by
 * the operator's branding config (`useBranding()`):
 *
 *   - No logo            → the AX design mark + name, or a dot + custom name.
 *   - Logo, type "full"  → the logo alone (it carries its own wordmark).
 *   - Logo, type "icon"  → a small square logo + the name beside it.
 *
 * Light/dark: render the variant matching the resolved theme; if only a light
 * logo is set, invert it in dark mode (ideal for monochrome marks).
 *
 * The default AX mark + name is also the loading state — BrandMark mounts after
 * App's own loading gate, so a branded deploy lands straight on its logo
 * without flashing "ax", while an unbranded deploy shows "ax" immediately.
 *
 * `size` tracks the call-sites: `md` for the sidebar header, `xl` for the
 * sign-in, boot and setup pages. It sizes the logo. The name is the
 * `BrandWordmark` composite (display size), except beside an icon logo in the
 * sidebar, where it is body text. The operator's name is always a text node.
 */
import { CustomSection, Image, Inline, Text } from '@project-ax/ui';
import { BrandWordmark } from '@/composites/BrandWordmark';
import { useBranding } from '@/lib/branding-context';
import { logoUrl } from '@/lib/branding';
import { useResolvedTheme } from '@/lib/theme';
import { AxDesignMark } from './AxDesignMark';

export type BrandMarkSize = 'md' | 'xl';

export interface BrandMarkProps {
  size?: BrandMarkSize;
  /** Ignored since S8-5. WorkspaceSidebar (S8-3's file) still passes it; drop both at S8-6. */
  workspace?: boolean;
}

export function BrandMark({ size = 'md' }: BrandMarkProps) {
  const { branding, loaded } = useBranding();
  const resolved = useResolvedTheme();
  const name = branding.name.length > 0 ? branding.name : 'ax';
  const logo = size === 'xl' ? 'md' : 'sm';

  if (!(loaded && branding.light)) {
    return (
      <Inline gap="sm">
        {name === 'ax' ? <AxDesignMark /> : null}
        <CustomSection reason="No package part draws a product's name as its mark: Text stops at body size, and a Heading would put the name in the page outline.">
          <BrandWordmark name={name} tone="brand" dot={name !== 'ax'} />
        </CustomSection>
      </Inline>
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
      <Inline gap="sm">
        <Image src={src} alt="" size={logo} invert={invert} />
        {size === 'xl' ? (
          <CustomSection reason="No package part draws a product's name as its mark: Text stops at body size, and a Heading would put the name in the page outline.">
            <BrandWordmark name={name} tone="plain" />
          </CustomSection>
        ) : (
          <Text role="body-strong">{name}</Text>
        )}
      </Inline>
    );
  }

  // logoType === 'full' — the logo carries its own wordmark, so render it alone.
  return <Image src={src} alt={name} size={logo} shape="wide" invert={invert} />;
}
