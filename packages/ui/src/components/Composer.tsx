import { ArrowUp, Plus, Square } from 'lucide-react';
import { useCallback, useEffect, useRef } from 'react';
import type { KeyboardEvent, ReactNode, Ref } from 'react';
import { cx } from '../internal/cx.js';
import { controlFont, FieldFrame } from '../internal/FieldFrame.js';
import type { FieldBaseProps } from '../internal/FieldFrame.js';
import { TightRowContext } from '../internal/tight-row.js';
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
  /** An Attach button, a plus named "Attach a file". It comes first, before the text. */
  attach?: ComposerAttach | undefined;
  /**
   * More controls before the text, after Attach (an add menu, an agent picker). When they leave the text too little room it
   * takes the next line. A button wider than the box is cut off, with an ellipsis only when its name is plain text.
   */
  tools?: ReactNode;
  fieldRef?: Ref<HTMLTextAreaElement> | undefined;
  actionRef?: Ref<HTMLButtonElement> | undefined;
}

// One row: Attach and the tools, the text, then the action, all at the bottom while the text grows. The row wraps, so the
// text can take the next line when the tools leave it too little (see AREA).
// The box draws the outline, fainter than a field's, and red when what's in it is wrong. It rings only while the textarea
// has focus (focus-control reads a direct-child textarea, so the textarea always sits directly in the box), never around
// a focused Attach or Send, which draw their own rings.
const BOX =
  'ax-composer-button ax-box-border ax-flex ax-w-full ax-min-w-none ax-flex-wrap ax-items-end ax-gap-xs ax-p-xs ' +
  'ax-rounded-lg ax-border ax-border-solid ax-bg-surface-raised ' +
  'focus-control:ax-outline focus-control:ax-outline-2 focus-control:ax-outline-offset-2 focus-control:ax-outline-line-ring';
const OUTLINE = 'ax-border-line-message';
const OUTLINE_INVALID = 'ax-border-status-danger';
// Attach and the tools, together: never wider than the box. Words in it break where they must, and a Button in it gives way.
const TOOLS = 'ax-flex ax-min-w-none ax-max-w-full ax-items-center ax-gap-xs ax-break-anywhere';
// The action is beside the text, whichever line that is on. In a row that wraps it could end up on a line alone, so the
// text holds its room (a margin at its end as wide as the button and the gap) and the action moves back into it. The row
// then sees them as one. Only in a box under about 231px, narrower than on any phone, is there no room for both: there the
// action does drop to a line of its own.
const ACTION = 'ax-flex ax-shrink-0 -ax-ms-composer-action';
// Grows with its text: field-sizing sizes it to the content (no measured height, so no style attribute), up to its
// cap, then it scrolls. The cap is lower on a phone (max-h-composer-phone), where the keyboard already takes half the
// screen, and max-h-composer from md. Where field-sizing isn't supported, `rows` follows the line count instead.
// A read-only field (a send is on its way) reads muted: the text can't be edited, and it should look it.
// Its text is 16px below md and body from md (body-touch), so focusing it doesn't zoom the page in iOS Safari.
// One line of it is exactly as tall as a button. It fills its line, and with less room than a row's words keep it takes
// the next one. A long hint is cut off with an ellipsis: the field is as tall as what it shows, and an empty box is one
// line. The ellipsis is on the field as well as the hint, since Chromium reads it from the field.
const AREA =
  'ax-box-border ax-my-none ax-ms-none ax-me-composer-action ax-block ax-min-w-row-words ax-flex-1 ' +
  'ax-border-0 ax-bg-transparent ax-px-sm ax-py-composer-line ' +
  'ax-text-body-touch ax-text-fg ax-text-ellipsis placeholder:ax-truncate placeholder:ax-text-fg-muted focus:ax-outline-none ' +
  'ax-resize-none ax-field-sizing-content ax-max-h-composer-phone md:ax-max-h-composer ax-overflow-y-auto ' +
  'read-only:ax-text-fg-muted disabled:ax-cursor-not-allowed disabled:ax-opacity-50';

const lineCount = (text: string): number => text.split('\n').length;

// Enter sends; Shift+Enter is a new line. Ctrl, Cmd and Alt+Enter send too (only Shift means "a line").
function isEnter(e: KeyboardEvent<HTMLTextAreaElement>): boolean {
  return e.key === 'Enter' && !e.shiftKey;
}

// The Enter that commits an input-method composition (Japanese, Chinese) is the IME's: Chrome and Firefox mark its
// keydown isComposing, and Safari sends keyCode 229. It is left alone.
function isImeKey(e: KeyboardEvent<HTMLTextAreaElement>): boolean {
  return e.nativeEvent.isComposing || e.keyCode === 229;
}

function assignRef<T>(ref: Ref<T> | undefined, node: T | null): void {
  if (typeof ref === 'function') ref(node);
  else if (ref !== null && ref !== undefined) ref.current = node;
}

const present = (node: ReactNode): boolean => node !== undefined && node !== null && node !== false;

/**
 * A message box: one line with an optional Attach and tools, the text, and one action button. The text grows as you type,
 * and the buttons stay at the bottom. The action is Send, or Stop while `onStop` is given. They are the same element, so
 * focus stays on it when one turns into the other. `label` names the group and the textarea; the description and the error
 * sit below the box.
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
  fieldRef,
  actionRef,
}: ComposerProps) {
  const stopShown = onStop !== undefined;
  const sending = busy === true;
  // Busy wins over sendDisabled: a disabled attribute would drop a keyboard user's focus to <body> mid-send.
  const sendBlocked = !sending && sendDisabled === true;
  const canSend = !stopShown && !sending && !sendBlocked;
  const hasLeading = attach !== undefined || present(tools);

  const area = useRef<HTMLTextAreaElement | null>(null);
  // The composer needs its own handle on the textarea as well as the caller's.
  const setArea = useCallback(
    (node: HTMLTextAreaElement | null) => {
      area.current = node;
      assignRef(fieldRef, node);
    },
    [fieldRef],
  );

  // Open from compositionstart until compositionend; only Send's click reads it. The Enter key doesn't: an Enter inside
  // a composition is already marked isComposing or 229. It clears on blur and when the field is disabled, so a
  // compositionend that never arrives (the field disabled or its value reset mid-composition) can't leave it set.
  const compositionOpen = useRef(false);
  const resetComposition = () => {
    compositionOpen.current = false;
  };
  useEffect(() => {
    if (disabled === true) resetComposition();
  }, [disabled]);
  function onCompositionStart() {
    compositionOpen.current = true;
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!isEnter(e) || isImeKey(e)) return;
    // Enter is the send key whether or not a send can happen now: it never falls back to adding a line. An Enter right
    // after compositionend with neither IME mark is the person's (an Android keyboard's send key ends the word's
    // composition first), so it sends.
    e.preventDefault();
    // Holding Enter sends once; the repeats are swallowed.
    if (e.repeat) return;
    if (canSend) onSend();
  }

  // Send pressed while a composition is still open in the field (a tap on a phone, where Send takes no focus): moving
  // focus out and back commits the IME's text first, so it is sent as shown and can't land again in the cleared field.
  function onSendClick() {
    const el = area.current;
    if (compositionOpen.current && el !== null && el.ownerDocument.activeElement === el) {
      el.blur();
      el.focus({ preventScroll: true });
    }
    onSend();
  }

  const action = (
    <span className={ACTION}>
      <IconButton
        {...(actionRef !== undefined ? { ref: actionRef } : {})}
        type="button"
        intent="primary"
        icon={stopShown ? Square : ArrowUp}
        label={stopShown ? 'Stop' : 'Send'}
        busy={stopShown ? stopping === true : sending}
        disabled={!stopShown && sendBlocked}
        disabledReason={stopShown ? undefined : sendDisabledReason}
        onClick={stopShown ? onStop : onSendClick}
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
        <div role="group" aria-label={label} className={cx(BOX, a11y['aria-invalid'] ? OUTLINE_INVALID : OUTLINE)}>
          {hasLeading ? (
            <div className={TOOLS}>
              <TightRowContext.Provider value={true}>
                {attach !== undefined ? (
                  <FilePicker
                    label="Attach a file"
                    hideLabel
                    icon={Plus}
                    intent="quiet"
                    accept={attach.accept}
                    multiple={attach.multiple === true}
                    disabled={disabled === true || attach.disabled === true}
                    onFiles={attach.onFiles}
                  />
                ) : null}
                {tools}
              </TightRowContext.Provider>
            </div>
          ) : null}
          <textarea
            {...a11y}
            ref={setArea}
            rows={lineCount(value)}
            value={value}
            placeholder={placeholder}
            disabled={disabled}
            readOnly={sending}
            enterKeyHint="send"
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
            onBlur={resetComposition}
            onCompositionStart={onCompositionStart}
            onCompositionEnd={resetComposition}
            className={cx(AREA, controlFont(false))}
          />
          {action}
        </div>
      )}
    </FieldFrame>
  );
}
