import type { LucideIcon } from 'lucide-react';
import { useId } from 'react';
import type { MouseEvent, Ref } from 'react';
import { ButtonBase } from '../internal/ButtonBase.js';
import type { ButtonSize } from './Button.js';
import { TooltipWithReason } from './Tooltip.js';

interface IconButtonCommonProps {
  label: string;
  icon: LucideIcon;
  intent?: 'primary' | 'secondary' | 'quiet';
  size?: ButtonSize;
  busy?: boolean;
  disabled?: boolean;
  /** Why it's disabled. Read only while `disabled`. */
  disabledReason?: string | undefined;
  /** Read as the button's description and nowhere else: a `hidden` node, as `disabledReason`'s, so reading the page
   *  line by line doesn't say it again. Our words, or a name the page already shows. aria-describedby order: the
   *  caller's ids, then this, then the disabled reason. */
  description?: string | undefined;
  tooltipSide?: 'top' | 'right' | 'bottom' | 'left';
  'aria-describedby'?: string | undefined;
  'aria-expanded'?: boolean | undefined;
  'aria-controls'?: string | undefined;
}

// The button form: a <button>.
export interface IconButtonActionProps extends IconButtonCommonProps {
  type?: 'button' | 'submit';
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
  ref?: Ref<HTMLButtonElement>;
  href?: never;
  onNavigate?: never;
  download?: never;
}

// The link form, as Button's: an <a href> named by `label`, with the same tooltip. `onNavigate` gets every click.
export interface IconButtonLinkProps extends IconButtonCommonProps {
  href: string;
  onNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void;
  /** The file name to save as, or `true` for the URL's own name. */
  download?: string | true;
  ref?: Ref<HTMLAnchorElement>;
  type?: never;
  onClick?: never;
}

export type IconButtonProps = IconButtonActionProps | IconButtonLinkProps;

// Rest props (and ref) are forwarded: IconButton sits under Radix triggers (asChild) that attach handlers and refs.
export function IconButton({
  label,
  icon,
  intent = 'quiet',
  size = 'md',
  disabled,
  disabledReason,
  description,
  tooltipSide,
  'aria-describedby': describedBy,
  ...rest
}: IconButtonProps) {
  const reasonId = useId();
  const descriptionId = useId();
  const reason = disabled && disabledReason ? disabledReason : undefined;
  const describedByIds = [describedBy, description ? descriptionId : undefined, reason ? reasonId : undefined].filter(Boolean).join(' ') || undefined;
  return (
    <>
      <TooltipWithReason label={label} repeatsName reason={reason} {...(tooltipSide ? { side: tooltipSide } : {})}>
        <ButtonBase
          {...rest}
          intent={intent}
          size={size}
          icon={icon}
          iconOnly
          disabled={disabled}
          softDisabled={Boolean(reason)}
          aria-describedby={describedByIds}
          aria-label={label}
        />
      </TooltipWithReason>
      {/* hidden, not visually hidden: aria-describedby still reads a hidden node, and a screen reader reading the page
          line by line doesn't hear the reason again after every blocked button. The tooltip shows it on screen. */}
      {description ? (
        <span id={descriptionId} hidden>
          {description}
        </span>
      ) : null}
      {reason ? (
        <span id={reasonId} hidden>
          {reason}
        </span>
      ) : null}
    </>
  );
}
