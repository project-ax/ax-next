import type { LucideIcon } from 'lucide-react';
import type { MouseEvent, ReactNode, Ref } from 'react';
import { ButtonBase } from '../internal/ButtonBase.js';

export type ButtonIntent = 'primary' | 'secondary' | 'quiet';
export type ButtonSize = 'sm' | 'md';

interface ButtonCommonProps {
  intent?: ButtonIntent;
  size?: ButtonSize;
  busy?: boolean;
  disabled?: boolean;
  icon?: LucideIcon | undefined;
  autoFocus?: boolean;
  'aria-describedby'?: string | undefined;
  // For a button that shows or hides a region: the region's id, and whether it is showing now.
  'aria-expanded'?: boolean | undefined;
  'aria-controls'?: string | undefined;
  // For a row of look-alike buttons. Must contain the visible label text (WCAG 2.5.3 Label in Name):
  // "Decline Quill Bot" for a "Decline" button. Without it the label is the name.
  'aria-label'?: string;
  children: ReactNode;
}

// The button form: a <button>.
interface ButtonActionBase extends Omit<ButtonCommonProps, 'intent'> {
  type?: 'button' | 'submit' | 'reset';
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
  form?: string;
  ref?: Ref<HTMLButtonElement>;
  href?: never;
  onNavigate?: never;
  download?: never;
}

/** `tone="danger"`: red words for a button that starts a removal. The removal still asks through ConfirmAction, whose
 *  confirm is the one solid danger button, so a danger tone is quiet or secondary only. */
export type ButtonActionProps = ButtonActionBase &
  ({ intent?: ButtonIntent; tone?: undefined } | { intent?: 'secondary' | 'quiet'; tone: 'danger' });

// The link form: an <a href> with the button look. `onNavigate` gets every click, the real event: the caller's handler
// (routeLinkProps) routes a plain click in-app with preventDefault and lets modifier clicks reach the browser. `busy`
// and `disabled` make it aria-disabled and swallow the click.
export interface ButtonLinkProps extends ButtonCommonProps {
  href: string;
  onNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void;
  /** The file name to save as, or `true` for the URL's own name. */
  download?: string | true;
  ref?: Ref<HTMLAnchorElement>;
  tone?: never;
  type?: never;
  form?: never;
  onClick?: never;
}

export type ButtonProps = ButtonActionProps | ButtonLinkProps;

export function Button({ intent = 'secondary', size = 'md', children, ...rest }: ButtonProps) {
  return (
    <ButtonBase intent={intent} size={size} {...rest}>
      {children}
    </ButtonBase>
  );
}
