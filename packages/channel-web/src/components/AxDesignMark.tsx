import { Image } from '@project-ax/ui';
import { useResolvedTheme } from '@/lib/theme';
import markLight from '@/assets/design/ax-mark-light.svg';
import markDark from '@/assets/design/ax-mark-dark.svg';
import smallLight from '@/assets/design/ax-mark-small-light.svg';
import smallDark from '@/assets/design/ax-mark-small-dark.svg';

/** Original Figma artwork, at the package Image's 20px (small) or 26px size. */
export function AxDesignMark({ small = false }: { small?: boolean }) {
  const dark = useResolvedTheme() === 'dark';
  const src = small ? (dark ? smallDark : smallLight) : (dark ? markDark : markLight);
  return <Image src={src} alt="" size={small ? 'sm' : 'md'} />;
}
