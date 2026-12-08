import { ArrowUp, Paperclip, Square } from 'lucide-react';
import { useCallback, useEffect, useRef } from 'react';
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
// Grows with its text: field-sizing sizes it to the content (no measured height, so no style attribute), up to its
// cap, then it scrolls. The cap is lower on a phone (max-h-composer-phone), where the keyboard already takes half the
// screen, and max-h-composer from md. Where field-sizing isn't supported, `rows` follows the line count instead.
// A read-only field (a send is on its way) reads muted: the text can't be edited, and it should look it.
// Its text is 16px below md and body from md (body-touch), so focusing it doesn't zoom the page in iOS Safari.
const AREA =
  'ax-box-border ax-m-none ax-block ax-min-w-none ax-flex-1 ax-border-0 ax-bg-transparent ax-px-sm ax-py-sm ' +
  'ax-text-body-touch ax-text-fg placeholder:ax-text-fg-muted focus:ax-outline-none ' +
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

  const area = useRef<HTMLTextAreaElement | null>(null);
  // The composer needs its own handle on the textarea as well as the caller's.
  const setArea = useCallback(
    (node: HTMLTextAreaElement | null) => {
      area.current = node;
      assignRef(fieldRef, node);
    },
    [fieldRef],
  );

  // Two flags from the composition events, each read by one path. `compositionOpen`: compositionstart until
  // compositionend; only Send's click reads it. `compositionJustEnded`: compositionend until one task later; only the
  // Enter key reads it (an Enter inside a composition is already marked isComposing or 229). Both clear on blur and
  // when the field is disabled, so a compositionend that never arrives (the field disabled or its value reset
  // mid-composition) can't leave Enter held.
  const compositionOpen = useRef(false);
  const compositionJustEnded = useRef(false);
  const endTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clearEndTimer = () => {
    if (endTimer.current !== undefined) clearTimeout(endTimer.current);
    endTimer.current = undefined;
  };
  const resetComposition = () => {
    clearEndTimer();
    compositionOpen.current = false;
    compositionJustEnded.current = false;
  };
  useEffect(() => clearEndTimer, []);
  useEffect(() => {
    if (disabled === true) resetComposition();
  }, [disabled]);
  function onCompositionStart() {
    resetComposition();
    compositionOpen.current = true;
  }
  function onCompositionEnd() {
    resetComposition();
    compositionJustEnded.current = true;
    endTimer.current = setTimeout(() => {
      endTimer.current = undefined;
      compositionJustEnded.current = false;
    }, 0);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!isEnter(e) || isImeKey(e)) return;
    // Enter is the send key whether or not a send can happen now: it never falls back to adding a line.
    e.preventDefault();
    // An Enter in the same task as compositionend, with neither IME mark: Safari's committing Enter on some IMEs, or
    // Android Gboard's send key after a word (every word there is a composition). It may be the IME's, so it doesn't
    // send; it adds no line either. At worst the person taps again.
    if (compositionJustEnded.current) return;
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
            onCompositionEnd={onCompositionEnd}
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
