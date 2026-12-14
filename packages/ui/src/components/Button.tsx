import type { LucideIcon } from 'lucide-react';
import type { MouseEvent, ReactNode, Ref } from 'react';
import { ButtonBase } from '../internal/ButtonBase.js';

export type ButtonIntent = 'primary' | 'secondary' | 'quiet';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps {
  intent?: ButtonIntent;
  size?: ButtonSize;
  busy?: boolean;
  disabled?: boolean;
  type?: 'button' | 'submit' | 'reset';
  icon?: LucideIcon | undefined;
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
  form?: string;
  autoFocus?: boolean;
  'aria-describedby'?: string | undefined;
  // For a button that shows or hides a region: the region's id, and whether it is showing now.
  'aria-expanded'?: boolean | undefined;
  'aria-controls'?: string | undefined;
  // For a row of look-alike buttons. Must contain the visible label text (WCAG 2.5.3 Label in Name):
  // "Decline Quill Bot" for a "Decline" button. Without it the label is the name.
  'aria-label'?: string;
  ref?: Ref<HTMLButtonElement>;
  children: ReactNode;
}

export function Button({ intent = 'secondary', size = 'md', type = 'button', children, ...rest }: ButtonProps) {
  return (
    <ButtonBase intent={intent} size={size} type={type} {...rest}>
      {children}
    </ButtonBase>
  );
}
