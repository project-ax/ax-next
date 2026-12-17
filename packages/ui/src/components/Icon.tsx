import type { LucideIcon } from 'lucide-react';
import { cx } from '../internal/cx.js';
import { MARK_COLOR, type StatusTone } from '../internal/status.js';

export type IconTone = 'accent' | StatusTone;

export interface IconProps {
  /** The glyph: a lucide-react icon, as IconButton takes one. */
  icon: LucideIcon;
  /** Names the icon for a screen reader (`role="img"`). Our own words. Omitted, the icon is decorative and hidden from one. */
  label?: string | undefined;
  /** Its colour. Omitted: the colour of the words around it. */
  tone?: IconTone | undefined;
}

const TONE: Record<IconTone, string> = { accent: 'ax-text-accent', ...MARK_COLOR };

/** An icon beside or inside words, at the one icon size (12px), aligned to the middle of the line. */
export function Icon({ icon: Glyph, label, tone }: IconProps) {
  const a11y = label ? { role: 'img' as const, 'aria-label': label } : { 'aria-hidden': true as const };
  return (
    <Glyph
      focusable="false"
      {...a11y}
      className={cx('ax-inline-block ax-h-md ax-w-md ax-shrink-0 ax-align-middle', tone && TONE[tone])}
    />
  );
}
