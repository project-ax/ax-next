import { ArrowUp, Paperclip, Square } from 'lucide-react';
import type { KeyboardEvent, ReactNode, Ref } from 'react';
import { cx } from '../internal/cx.js';
import { controlBorder, controlFont, FieldFrame } from '../internal/FieldFrame.js';
import type { FieldBaseProps } from '../internal/FieldFrame.js';
import { FilePicker } from './FilePicker.js';
import { IconButton } from './IconButton.js';

/** What the Attach button takes; see FilePicker. */
export interface ComposerAttach {
  /** Which files the picker offers, as the `accept` attribute reads them. */
  accept: string;
  multiple?: boolean | undefined;
  /** Called with the chosen files, only when at least one was chosen. */
  onFiles: (files: File[]) => void;
  /** Disables Attach alone. `disabled` on the composer disables it too. */
  disabled?: boolean | undefined;
}

export interface ComposerProps extends FieldBaseProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string | undefined;
  /** Called by Send and by Enter, only while Send is enabled and not busy. */
  onSend: () => void;
  sendDisabled?: boolean | undefined;
  /** Why Send is disabled: Send stays focusable (`aria-disabled`) and this describes it. Read only while `sendDisabled`. */
  sendDisabledReason?: string | undefined;
  /** A send is in flight: the textarea is read-only and Send is `aria-busy` (and stays focusable). */
  busy?: boolean | undefined;
  /** Disables the textarea and Attach. Send follows `sendDisabled`; Stop is never disabled. */
  disabled?: boolean | undefined;
  /** Given: the action is Stop instead of Send, on the same button, so focus stays on it. */
  onStop?: (() => void) | undefined;
  /** A stop is on its way: Stop is `aria-busy`, keeps its name and its focus, and ignores another press. */
  stopping?: boolean | undefined;
  /** An Attach button ("Attach a file") after the textarea. */
  attach?: ComposerAttach | undefined;
  /** More controls after Attach in the action row (an agent picker). */
  tools?: ReactNode;
  /** A decorative mark before the textarea. Hidden from assistive technology: nothing interactive. */
  leading?: ReactNode;
  /** The welcome composer: taller. */
  spacious?: boolean | undefined;
  fieldRef?: Ref<HTMLTextAreaElement> | undefined;
  actionRef?: Ref<HTMLButtonElement> | undefined;
}

// The box is the field's look, drawn around the textarea and its buttons. It rings only while the textarea has focus
// (focus-control reads a direct-child textarea, so the textarea always sits directly in the box), never around a
// focused Attach or Send, which draw their own rings.
const BOX =
  'ax-box-border ax-flex ax-w-full ax-min-w-none ax-gap-xs ax-rounded-lg ax-border ax-border-solid ax-bg-surface-raised ' +
  'focus-control:ax-outline focus-control:ax-outline-2 focus-control:ax-outline-offset-2 focus-control:ax-outline-line-ring';
// One row: the textarea, then the action at its bottom end (TaskReplyBox's compact reply).
const INLINE = 'ax-items-end ax-p-xs';
// Two rows: the mark and the textarea, then Attach, the tools and the action. In a spacious box the rows keep to the top
// and the bottom.
const STACKED = 'ax-flex-wrap ax-items-start ax-content-between ax-p-sm';
const ROOMY = 'ax-min-h-composer-roomy';
const LEADING = 'ax-flex ax-h-control-md ax-shrink-0 ax-items-center ax-ps-xs';
const ACTIONS = 'ax-flex ax-basis-full ax-min-w-none ax-items-center ax-gap-xs';
const ACTION = 'ax-flex ax-shrink-0';
const ACTION_END = 'ax-ms-auto';
// Grows with its text: field-sizing sizes it to the content (no measured height, so no style attribute), up to
// max-h-composer, then it scrolls. Where field-sizing isn't supported, `rows` follows the line count instead.
const AREA =
  'ax-box-border ax-m-none ax-block ax-min-w-none ax-flex-1 ax-border-0 ax-bg-transparent ax-px-sm ax-py-sm ' +
  'ax-text-body ax-text-fg placeholder:ax-text-fg-muted focus:ax-outline-none ' +
  'ax-resize-none ax-field-sizing-content ax-max-h-composer ax-overflow-y-auto ' +
  'disabled:ax-cursor-not-allowed disabled:ax-opacity-50';

const lineCount = (text: string): number => text.split('\n').length;

// Enter sends; Shift+Enter is a new line. The Enter that commits an input-method composition (Japanese, Chinese) is the
// IME's: Chrome and Firefox mark its keydown isComposing, and Safari, which ends the composition first, sends keyCode 229.
function isSendKey(e: KeyboardEvent<HTMLTextAreaElement>): boolean {
  return e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229;
}

const present = (node: ReactNode): boolean => node !== undefined && node !== null && node !== false;

/**
 * A message composer: a textarea that grows with its text, an optional Attach and tools, and one action button that is
 * Send, or Stop while `onStop` is given. Send and Stop are the same element, so focus stays on it when one turns into
 * the other. `label` names the group and the textarea; the description and the error sit below the box.
 */
export function Composer({
  label,
  hideLabel,
  description,
  error,
  invalid,
  id,
  'aria-describedby': describedBy,
  value,
  onChange,
  placeholder,
  onSend,
  sendDisabled,
  sendDisabledReason,
  busy,
  disabled,
  onStop,
  stopping,
  attach,
  tools,
  leading,
  spacious,
  fieldRef,
  actionRef,
}: ComposerProps) {
  const stopShown = onStop !== undefined;
  const sending = busy === true;
  // Busy wins over sendDisabled: a disabled attribute would drop a keyboard user's focus to <body> mid-send.
  const sendBlocked = !sending && sendDisabled === true;
  const canSend = !stopShown && !sending && !sendBlocked;
  const hasLeading = present(leading);
  const hasTools = present(tools);
  const inline = attach === undefined && !hasTools && !hasLeading;

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!isSendKey(e)) return;
    // Enter is the send key whether or not a send can happen now: it never falls back to adding a line.
    e.preventDefault();
    if (canSend) onSend();
  }

  const action = (
    <span className={cx(ACTION, !inline && ACTION_END)}>
      <IconButton
        {...(actionRef !== undefined ? { ref: actionRef } : {})}
        type="button"
        intent="primary"
        icon={stopShown ? Square : ArrowUp}
        label={stopShown ? 'Stop' : 'Send'}
        busy={stopShown ? stopping === true : sending}
        disabled={!stopShown && sendBlocked}
        disabledReason={stopShown ? undefined : sendDisabledReason}
        onClick={stopShown ? onStop : onSend}
      />
    </span>
  );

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
        <div
          role="group"
          aria-label={label}
          className={cx(
            BOX,
            controlBorder(Boolean(a11y['aria-invalid'])),
            inline ? INLINE : STACKED,
            spacious === true && ROOMY,
          )}
        >
          {hasLeading ? (
            <span aria-hidden="true" className={LEADING}>
              {leading}
            </span>
          ) : null}
          <textarea
            {...a11y}
            ref={fieldRef}
            rows={lineCount(value)}
            value={value}
            placeholder={placeholder}
            disabled={disabled}
            readOnly={sending}
            enterKeyHint="send"
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
            className={cx(AREA, controlFont(false))}
          />
          {inline ? (
            action
          ) : (
            <div className={ACTIONS}>
              {attach !== undefined ? (
                <FilePicker
                  label="Attach a file"
                  hideLabel
                  icon={Paperclip}
                  intent="quiet"
                  accept={attach.accept}
                  multiple={attach.multiple === true}
                  disabled={disabled === true || attach.disabled === true}
                  onFiles={attach.onFiles}
                />
              ) : null}
              {tools}
              {action}
            </div>
          )}
        </div>
      )}
    </FieldFrame>
  );
}
