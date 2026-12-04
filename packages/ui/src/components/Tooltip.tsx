import * as RadixTooltip from '@radix-ui/react-tooltip';
import { Children, isValidElement, useEffect, useRef } from 'react';
import type { ReactElement, Ref } from 'react';
import { TOOLTIP_CLASS, TOOLTIP_REASON_CLASS, TOOLTIP_TEXT_CLASS } from '../internal/tooltip.js';

export interface TooltipProps {
  label: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  /** The trigger's accessible name already says `label`, so don't add it as a description (SAID ONCE). */
  repeatsName?: boolean;
  /** One focusable element. */
  children: ReactElement;
}

// Internal: IconButton's disabled reason rides as a second muted line. Not exported from the package.
interface TooltipImplProps extends TooltipProps {
  reason?: string | undefined;
  ref?: Ref<HTMLButtonElement>;
}

const FOCUSABLE_TAGS = new Set(['button', 'select', 'textarea', 'summary']);

// Only host elements can be judged; a component child (ButtonBase, a Radix trigger) is trusted to be focusable.
function cannotTakeFocus(child: ReactElement): boolean {
  if (typeof child.type !== 'string') return false;
  const props = child.props as { href?: unknown; tabIndex?: number; type?: string };
  if (typeof props.tabIndex === 'number') return props.tabIndex < 0;
  if (child.type === 'a') return props.href === undefined;
  if (child.type === 'input') return props.type === 'hidden';
  return !FOCUSABLE_TAGS.has(child.type);
}

// Dev-only, SSR-safe, once per mount (copies useNestingGuard).
function useFocusableGuard(child: ReactElement) {
  const bad = cannotTakeFocus(child);
  const reported = useRef(false);
  useEffect(() => {
    if (!bad || reported.current || process.env.NODE_ENV === 'production') return;
    reported.current = true;
    console.error('Tooltip: its child must be focusable (a button, a link with href, a form control, or tabIndex >= 0), or keyboard users never see the tip.');
  }, [bad]);
}

export function TooltipWithReason({ label, side = 'top', repeatsName, reason, children, ...triggerProps }: TooltipImplProps) {
  const child = Children.only(children);
  useFocusableGuard(isValidElement(child) ? child : <span />);
  return (
    <RadixTooltip.Provider delayDuration={300}>
      <RadixTooltip.Root>
        {/* Props from a wrapping Radix trigger (asChild) and its ref land on the real trigger. */}
        <RadixTooltip.Trigger asChild {...triggerProps} {...(repeatsName ? { 'aria-describedby': undefined } : {})}>
          {child}
        </RadixTooltip.Trigger>
        <RadixTooltip.Portal>
          <RadixTooltip.Content className={TOOLTIP_CLASS} side={side} sideOffset={4}>
            <bdi className={TOOLTIP_TEXT_CLASS}>{label}</bdi>
            {reason ? <bdi className={TOOLTIP_REASON_CLASS}>{reason}</bdi> : null}
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      </RadixTooltip.Root>
    </RadixTooltip.Provider>
  );
}

export function Tooltip(props: TooltipProps) {
  return <TooltipWithReason {...props} />;
}
