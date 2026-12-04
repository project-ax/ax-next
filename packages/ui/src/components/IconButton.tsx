import type { LucideIcon } from 'lucide-react';
import { useId } from 'react';
import type { MouseEvent, Ref } from 'react';
import { ButtonBase } from '../internal/ButtonBase.js';
import type { ButtonSize } from './Button.js';
import { TooltipWithReason } from './Tooltip.js';

export interface IconButtonProps {
  label: string;
  icon: LucideIcon;
  intent?: 'primary' | 'secondary' | 'quiet';
  size?: ButtonSize;
  busy?: boolean;
  disabled?: boolean;
  /** Why it's disabled. Read only while `disabled`. */
  disabledReason?: string | undefined;
  type?: 'button' | 'submit';
  tooltipSide?: 'top' | 'right' | 'bottom' | 'left';
  'aria-describedby'?: string | undefined;
  'aria-expanded'?: boolean | undefined;
  'aria-controls'?: string | undefined;
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
  ref?: Ref<HTMLButtonElement>;
}

// Rest props (and ref) are forwarded: IconButton sits under Radix triggers (asChild) that attach handlers and refs.
export function IconButton({
  label,
  icon,
  intent = 'quiet',
  size = 'md',
  disabled,
  disabledReason,
  tooltipSide,
  'aria-describedby': describedBy,
  ...rest
}: IconButtonProps) {
  const reasonId = useId();
  const reason = disabled && disabledReason ? disabledReason : undefined;
  const describedByIds = [describedBy, reason ? reasonId : undefined].filter(Boolean).join(' ') || undefined;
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
      {reason ? (
        <span id={reasonId} hidden>
          {reason}
        </span>
      ) : null}
    </>
  );
}
