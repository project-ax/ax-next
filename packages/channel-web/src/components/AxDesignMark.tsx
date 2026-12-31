import { Image } from '@project-ax/ui';
import { useResolvedTheme } from '@/lib/theme';
import markLight from '@/assets/design/ax-mark-light.svg';
import markDark from '@/assets/design/ax-mark-dark.svg';

/** The Figma file's mark, in our accent colour, at the package Image's 26px size. */
export function AxDesignMark() {
  const src = useResolvedTheme() === 'dark' ? markDark : markLight;
  return <Image src={src} alt="" size="md" />;
}
