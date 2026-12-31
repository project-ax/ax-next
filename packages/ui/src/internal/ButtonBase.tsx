import { Children, useContext } from 'react';
import type { ComponentProps, MouseEvent, ReactNode, Ref } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cx } from './cx.js';
import { Spinner } from './Spinner.js';
import { FOCUS_RING } from './focus.js';
import { TightRowContext } from './tight-row.js';

export type ButtonBaseIntent = 'primary' | 'secondary' | 'quiet';
export type ButtonBaseSize = 'sm' | 'md';

// Internal: not exported from the package. Spreads the remaining props so Radix triggers (asChild) can attach handlers and refs.
// With `href` it renders an <a> with the same look (the public link form); otherwise a <button>.
export interface ButtonBaseProps
  extends Omit<ComponentProps<'button'>, 'className' | 'style' | 'children' | 'type' | 'ref'> {
  intent: ButtonBaseIntent;
  size: ButtonBaseSize;
  // `danger`: red. Primary is the solid look (ConfirmAction's confirm, FormActions' danger submit); quiet and secondary are
  // the public Button's tone, red words with a soft red hover.
  tone?: 'danger' | undefined;
  busy?: boolean;
  // IconButton: disabled with a reason. Stays focusable (aria-disabled, no native disabled) and swallows clicks like busy.
  softDisabled?: boolean;
  type?: 'button' | 'submit' | 'reset';
  icon?: LucideIcon | undefined;
  iconOnly?: boolean;
  children?: ReactNode;
  // A <button>'s ref, or the <a>'s in the link form.
  ref?: Ref<HTMLButtonElement> | Ref<HTMLAnchorElement> | undefined;
  // The link form. `onNavigate` gets every click on the anchor, the real event: the caller decides whether to
  // preventDefault (in-app routing) and lets modifier clicks through, as ListRow's href does.
  href?: string | undefined;
  onNavigate?: ((event: MouseEvent<HTMLAnchorElement>) => void) | undefined;
  download?: string | true | undefined;
}

const BASE =
  'ax-relative ax-inline-flex ax-items-center ax-justify-center ax-whitespace-nowrap ax-rounded-md ax-border ax-border-solid ax-text-subheading ax-font-sans ' +
  'ax-min-h-touch ax-min-w-touch md:ax-min-h-none md:ax-min-w-none ax-transition ax-duration-fast ' +
  `${FOCUS_RING} ` +
  'disabled:ax-pointer-events-none';
// Its label is one line, so beside something that shrinks a button keeps its width. In a tight row its words give way,
// and its icons don't.
const WHOLE = 'ax-shrink-0';
const GIVES_WAY = 'own-icons:ax-shrink-0';
const WORDS = 'ax-min-w-none ax-truncate';
// Gives a little under the finger. Only a button a press would do something to, and never when less motion is asked for.
const PRESS = 'motion-safe:active:ax-scale-press';

// Every border is there and transparent: high contrast, which drops the fills, shows it. Words are muted only while there
// is no fill behind them, where they would be too faint.
const INTENT: Record<ButtonBaseIntent, string> = {
  primary: 'ax-border-transparent ax-bg-action ax-text-fg-inverse hover:ax-bg-action-hover',
  secondary: 'ax-border-transparent ax-bg-fill ax-text-fg hover:ax-bg-fill-hover',
  quiet: 'ax-border-transparent ax-bg-transparent ax-text-fg-muted hover:ax-bg-fill hover:ax-text-fg',
};

const DANGER: Record<ButtonBaseIntent, string> = {
  primary: 'ax-border-transparent ax-bg-status-danger ax-text-status-danger-fg hover:ax-bg-status-danger-hover',
  secondary: 'ax-border-transparent ax-bg-fill ax-text-status-danger hover:ax-bg-status-danger-soft',
  quiet: 'ax-border-transparent ax-bg-transparent ax-text-status-danger hover:ax-bg-status-danger-soft',
};

const SIZE: Record<ButtonBaseSize, string> = {
  sm: 'ax-h-control-sm',
  md: 'ax-h-control-md',
};

// Idle: 16 + label + 16. Busy without an icon: 8 + 12 spinner + 4 + label + 8, the same total, so the button never changes width.
const SPACING_IDLE = 'ax-gap-sm ax-px-lg';
const SPACING_BUSY_NO_ICON = 'ax-gap-xs ax-pl-sm ax-pr-sm';

const ICON_ONLY_SIZE: Record<ButtonBaseSize, string> = {
  sm: 'ax-h-control-sm ax-w-control-sm',
  md: 'ax-h-control-md ax-w-control-md',
};

const GLYPH = 'ax-h-lg ax-w-lg ax-shrink-0';

// Internal: the idle look of a button, for a link or other element that must look like one (PageHeader's link back).
// The glyph class goes on its icon.
export function buttonLookClass(intent: ButtonBaseIntent, size: ButtonBaseSize): string {
  return cx(BASE, WHOLE, PRESS, INTENT[intent], SIZE[size], SPACING_IDLE);
}
export const BUTTON_GLYPH = GLYPH;

// Busy buttons stay focusable (a `disabled` attribute would drop focus to <body>), so clicks, and form submits, are swallowed
// here. On a link it stops the navigation (and the download).
function suppress(e: MouseEvent<HTMLElement>) {
  e.preventDefault();
}

// The words of a label, able to shrink, with whatever is beside them (an avatar, an arrow) whole. Text next to text is one
// label ("Ask " and a name), so it is cut as one.
function cutWords(children: ReactNode): ReactNode {
  const parts: ReactNode[] = [];
  let words = '';
  const endWords = () => {
    if (words === '') return;
    parts.push(
      <span key={`words-${parts.length}`} className={WORDS}>
        {words}
      </span>,
    );
    words = '';
  };
  for (const child of Children.toArray(children)) {
    if (typeof child === 'object') {
      endWords();
      parts.push(child);
    } else {
      words += String(child);
    }
  }
  endWords();
  return parts;
}

// A link has no native disabled state, and the underline would break the button look.
const LINK = 'ax-no-underline';

export function ButtonBase({
  intent,
  size,
  tone,
  busy,
  softDisabled,
  type = 'button',
  icon: Icon,
  iconOnly,
  disabled,
  onClick,
  children,
  ref,
  href,
  onNavigate,
  download,
  ...rest
}: ButtonBaseProps) {
  const spinnerInIconSlot = Boolean(Icon) || Boolean(iconOnly);
  const givesWay = useContext(TightRowContext) && !iconOnly;
  const label = givesWay ? cutWords(children) : children;
  const className = cx(
    BASE,
    givesWay ? GIVES_WAY : WHOLE,
    tone === 'danger' ? DANGER[intent] : INTENT[intent],
    iconOnly ? ICON_ONLY_SIZE[size] : SIZE[size],
    iconOnly ? 'ax-gap-sm' : busy && !spinnerInIconSlot ? SPACING_BUSY_NO_ICON : SPACING_IDLE,
    (disabled || softDisabled) && 'ax-opacity-50',
    !(busy || disabled || softDisabled) && PRESS,
    href !== undefined && LINK,
  );
  // With an icon the spinner takes the icon's slot; without one it sits in flow with tighter padding (SPACING_BUSY_NO_ICON).
  let lead: ReactNode = null;
  if (busy) {
    lead = <Spinner className={spinnerInIconSlot ? GLYPH : 'ax-h-md ax-w-md ax-shrink-0'} />;
  } else if (Icon) {
    lead = <Icon aria-hidden="true" className={GLYPH} />;
  }
  if (href !== undefined) {
    // No native disabled on an <a>: disabled, like busy and softDisabled, is aria-disabled with the click swallowed.
    const blocked = busy || softDisabled || disabled;
    // A wrapping Radix trigger (the IconButton tooltip) hands its own onClick through `rest`; it runs after onNavigate.
    const onLinkClick = (e: MouseEvent<HTMLAnchorElement>) => {
      onNavigate?.(e);
      onClick?.(e as unknown as MouseEvent<HTMLButtonElement>);
    };
    return (
      <a
        {...(rest as ComponentProps<'a'>)}
        ref={ref as Ref<HTMLAnchorElement> | undefined}
        href={href}
        download={download === true ? '' : download}
        aria-busy={busy ? true : undefined}
        aria-disabled={blocked ? true : undefined}
        onClick={blocked ? suppress : onLinkClick}
        className={className}
      >
        {lead}
        {label}
      </a>
    );
  }
  return (
    <button
      {...rest}
      ref={ref as Ref<HTMLButtonElement> | undefined}
      type={type}
      disabled={softDisabled ? undefined : disabled}
      aria-busy={busy ? true : undefined}
      aria-disabled={busy || softDisabled ? true : undefined}
      onClick={busy || softDisabled ? suppress : onClick}
      className={className}
    >
      {lead}
      {label}
    </button>
  );
}
