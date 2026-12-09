import type { ReactElement } from 'react';
import { cx } from '../internal/cx.js';

export interface ImageProps {
  /** An address chosen by code (an asset, a data: preview, a content-origin address): never model output. */
  src: string;
  /** What the picture shows. An empty string makes it decorative: hidden from assistive technology. */
  alt: string;
  /** 20px, 26px or 128px tall, or `fit`: its natural size, held to its container's width. */
  size: 'sm' | 'md' | 'lg' | 'fit';
  /** `square` (default) is a box as wide as it is tall. `wide` is a fixed height at the picture's natural width (a logo). */
  shape?: 'square' | 'wide';
  /** A light picture on a dark theme: inverts it. */
  invert?: boolean;
  /** A hairline border and rounded corners. */
  framed?: boolean;
}

// Heights come from the token scale (Avatar's 20 and 26, and a 128px one for the welcome orb and the Slack picture). A
// square box is as wide as it is tall; a wide one takes its natural width.
const HEIGHT: Record<Exclude<ImageProps['size'], 'fit'>, string> = {
  sm: 'ax-h-avatar-sm',
  md: 'ax-h-avatar-md',
  lg: 'ax-h-image-lg',
};
const WIDTH: Record<Exclude<ImageProps['size'], 'fit'>, string> = {
  sm: 'ax-w-avatar-sm',
  md: 'ax-w-avatar-md',
  lg: 'ax-w-image-lg',
};

function sizing(size: ImageProps['size'], shape: NonNullable<ImageProps['shape']>): string {
  // Natural size, capped at the container. It keeps its proportions: a height of auto, never a fixed box.
  if (size === 'fit') return 'ax-block ax-h-auto ax-w-auto ax-max-w-full';
  return cx('ax-shrink-0 ax-object-contain', HEIGHT[size], shape === 'wide' ? 'ax-w-auto' : WIDTH[size]);
}

/**
 * A picture the caller chose, sized from tokens. It never sends a referrer, so the address it loads from can't learn
 * which page asked. `alt=""` makes it decorative.
 */
export function Image({ src, alt, size, shape = 'square', invert = false, framed = false }: ImageProps): ReactElement {
  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      {...(alt === '' ? { 'aria-hidden': true } : {})}
      className={cx(
        sizing(size, shape),
        // Filters: classes, not an inline style (the CSP forbids one).
        invert && 'ax-invert ax-hue-rotate-180',
        framed && 'ax-box-border ax-rounded-md ax-border ax-border-solid ax-border-line-border',
      )}
    />
  );
}
