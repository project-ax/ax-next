/**
 * LogoPreviewTile (S8-5): one tile of Admin › Branding's preview, showing how the logo (or, with no logo, the name)
 * reads on a light or a dark surface, whatever the app's own theme. The tile that matches the theme has the package's
 * muted fill, so its edge shows on the page; the other is filled with the text colour and draws in the surface colour,
 * which is the other theme's look. `invert` is the caller's: a light-only logo is inverted on the dark tile.
 *
 * The muted fill is a little see-through because a plain one, which ui.css also sets under forced colors, would override
 * the package's own rule (composites.css loads after ui.css), and composites-css.test.ts refuses it. Don't name such a
 * class even in a comment: Tailwind reads comments too.
 *
 * The dot and the name are BrandWordmark's parts (`WordmarkDot`, `WordmarkName`), at heading size.
 */
import type { ReactNode } from 'react';
import { defineComposite, Image } from '@project-ax/ui';
import { useResolvedTheme } from '@/lib/theme';
import { WordmarkDot, WordmarkName } from './BrandWordmark';

export interface LogoPreviewTileProps {
  surface: 'light' | 'dark';
  /** The logo to preview, or null for the name with a dot. */
  src: string | null;
  invert: boolean;
  /** The name to show, already defaulted ("ax" when the field is empty). */
  name: string;
  logoType: 'full' | 'icon';
}

const TILE = {
  same: 'ax-flex ax-items-center ax-justify-center ax-rounded-lg ax-p-xl ax-bg-muted/90',
  other: 'ax-flex ax-items-center ax-justify-center ax-rounded-lg ax-p-xl ax-bg-fg ax-text-surface',
} as const;
const MARK = 'ax-inline-flex ax-min-w-none ax-items-center ax-gap-sm ax-font-sans ax-text-heading';

function Tile({ surface, src, invert, name, logoType }: LogoPreviewTileProps) {
  const theme = useResolvedTheme();
  let mark: ReactNode;
  if (src === null) {
    mark = (
      <span className={MARK}>
        <WordmarkDot />
        <WordmarkName name={name} />
      </span>
    );
  } else if (logoType === 'icon') {
    mark = (
      <span className={MARK}>
        <Image src={src} alt="" size="sm" invert={invert} />
        <WordmarkName name={name} />
      </span>
    );
  } else {
    mark = <Image src={src} alt={name} size="md" shape="wide" invert={invert} />;
  }
  return <div className={surface === theme ? TILE.same : TILE.other}>{mark}</div>;
}

export const LogoPreviewTile = defineComposite({
  name: 'LogoPreviewTile',
  purpose: "One branding preview tile: how the logo or the name reads on a light or a dark surface, whatever the app's theme.",
  render: (props: LogoPreviewTileProps) => <Tile {...props} />,
});
