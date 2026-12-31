import type { LucideIcon } from 'lucide-react';
import type { ChangeEvent, FocusEventHandler, KeyboardEventHandler, Ref } from 'react';
import { cx } from '../internal/cx.js';
import { controlBorder, controlFont, FieldFrame } from '../internal/FieldFrame.js';
import type { FieldBaseProps } from '../internal/FieldFrame.js';
import { IconButton } from './IconButton.js';

export interface TextFieldAction {
  /** Names the button. */
  label: string;
  icon: LucideIcon;
  onClick?: () => void;
  type?: 'button' | 'submit';
  /** Only this disables the action: a disabled or read-only field leaves it alone (Copy works on a read-only field). */
  disabled?: boolean;
}

export interface TextFieldProps extends FieldBaseProps {
  value?: string;
  defaultValue?: string;
  onChange?: (value: string, event: ChangeEvent<HTMLInputElement>) => void;
  type?: 'text' | 'email' | 'url' | 'password' | 'search' | 'number' | 'tel' | 'date';
  /** Monospace, with spellcheck, autocapitalize and autocorrect off. */
  code?: boolean;
  /** A decorative glyph before the text. */
  icon?: LucideIcon;
  /** A small icon button at the field's end, after the input in tab order. */
  action?: TextFieldAction;
  name?: string;
  placeholder?: string;
  autoComplete?: string;
  inputMode?: 'text' | 'numeric' | 'decimal' | 'email' | 'url' | 'search' | 'tel';
  min?: number | string;
  max?: number | string;
  step?: number | string;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  required?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  autoFocus?: boolean;
  spellCheck?: boolean;
  onBlur?: FocusEventHandler<HTMLInputElement>;
  onFocus?: FocusEventHandler<HTMLInputElement>;
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
  ref?: Ref<HTMLInputElement>;
}

// The box is the field's look; the input inside it is bare. It rings only while the input has focus (focus-control),
// so the action's own ring never sits inside a second one. 44px tall below md, a touch target like the buttons.
const BOX =
  'ax-box-border ax-flex ax-w-full ax-min-w-none ax-items-center ax-gap-sm ax-rounded-md ax-border ax-border-solid ' +
  'ax-bg-surface-raised ax-pl-md ax-min-h-touch md:ax-min-h-control-md ' +
  'focus-control:ax-outline focus-control:ax-outline-2 focus-control:ax-outline-offset-2 focus-control:ax-outline-line-ring';
const ICON = 'ax-h-lg ax-w-lg ax-shrink-0 ax-text-fg-muted';
// search-no-cancel: a search field's clear glyph would sit beside the action (two X's). Harmless on other types.
const INPUT =
  'ax-box-border ax-m-none ax-min-w-none ax-flex-1 ax-self-stretch ax-border-0 ax-bg-transparent ax-p-none ' +
  'ax-text-body-touch ax-text-fg placeholder:ax-text-fg-muted focus:ax-outline-none ax-search-no-cancel ' +
  'disabled:ax-cursor-not-allowed disabled:ax-opacity-50';

/** A single-line text input with its label, description and error. */
export function TextField({
  label,
  hideLabel,
  description,
  error,
  invalid,
  id,
  'aria-describedby': describedBy,
  onChange,
  type = 'text',
  code,
  icon: Icon,
  action,
  autoComplete,
  spellCheck,
  ref,
  ...native
}: TextFieldProps) {
  // A secret (an API key or a token) with autocomplete off: autoComplete="off" alone doesn't stop password managers
  // from offering to save or fill it, so name each one's own opt-out.
  const secret = type === 'password' && autoComplete === 'off';
  const onAction = action?.onClick;
  return (
    <FieldFrame
      label={label}
      hideLabel={hideLabel}
      description={description}
      error={error}
      invalid={invalid}
      id={id}
      aria-describedby={describedBy}
    >
      {(a11y) => (
        <div className={cx(BOX, controlBorder(Boolean(a11y['aria-invalid'])), action ? 'ax-pr-xs' : 'ax-pr-md')}>
          {Icon ? <Icon aria-hidden="true" className={ICON} /> : null}
          <input
            {...native}
            {...a11y}
            ref={ref}
            type={type}
            autoComplete={autoComplete}
            spellCheck={secret || code ? false : spellCheck}
            autoCapitalize={code ? 'off' : undefined}
            autoCorrect={code ? 'off' : undefined}
            {...(secret ? { 'data-1p-ignore': true, 'data-lpignore': 'true', 'data-bwignore': true } : {})}
            onChange={onChange ? (e) => onChange(e.target.value, e) : undefined}
            className={cx(INPUT, controlFont(code))}
          />
          {action ? (
            <IconButton
              label={action.label}
              icon={action.icon}
              size="sm"
              type={action.type ?? 'button'}
              disabled={action.disabled === true}
              {...(onAction ? { onClick: () => onAction() } : {})}
            />
          ) : null}
        </div>
      )}
    </FieldFrame>
  );
}
