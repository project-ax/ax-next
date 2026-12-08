import type { LucideIcon } from 'lucide-react';
import { useRef } from 'react';
import type { ChangeEvent, ReactElement } from 'react';
import { Button } from './Button.js';
import type { ButtonIntent, ButtonSize } from './Button.js';
import { IconButton } from './IconButton.js';

interface FilePickerBase {
  /** The button's visible label. With `hideLabel` it is the button's accessible name instead. */
  label: string;
  /** Which files the picker offers, as the `accept` attribute reads them: `image/png,image/jpeg`. */
  accept: string;
  multiple?: boolean;
  /** Called with the chosen files, and only when at least one was chosen. Cancelling the dialog calls nothing. */
  onFiles: (files: File[]) => void;
  /** Disables the button and the input. */
  disabled?: boolean;
  intent?: ButtonIntent;
  size?: ButtonSize;
}

interface FilePickerLabelled extends FilePickerBase {
  hideLabel?: false;
  icon?: LucideIcon;
  /** A fuller name for the visible label, for a row of look-alike buttons. It must contain the label (WCAG 2.5.3). */
  'aria-label'?: string;
}

interface FilePickerIconOnly extends FilePickerBase {
  /** Show only the icon; `label` still names the button. */
  hideLabel: true;
  icon: LucideIcon;
  'aria-label'?: never;
}

export type FilePickerProps = FilePickerLabelled | FilePickerIconOnly;

// Out of the layout and the tab order, and unseen by assistive technology: the button is the control.
const INPUT = 'ax-sr-only';

/**
 * A button that opens the browser's file dialog. The real `input[type=file]` is hidden beside it and kept out of the
 * tab order; Enter and Space on the button open the dialog, since it is a native button. The input is cleared after
 * each pick, so choosing the same file again still counts as a change.
 */
export function FilePicker(props: FilePickerProps): ReactElement {
  const { label, accept, multiple, onFiles, disabled, intent, size } = props;
  const inputRef = useRef<HTMLInputElement>(null);

  function open() {
    inputRef.current?.click();
  }

  function onChange(e: ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    // Copied before the reset: clearing the input empties its live file list.
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length > 0) onFiles(files);
  }

  const shared = {
    ...(intent !== undefined ? { intent } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(disabled !== undefined ? { disabled } : {}),
    onClick: open,
  };

  return (
    <span className="ax-relative ax-inline-flex">
      {props.hideLabel === true ? (
        <IconButton label={label} icon={props.icon} {...shared} />
      ) : (
        <Button
          {...shared}
          icon={props.icon}
          {...(props['aria-label'] !== undefined ? { 'aria-label': props['aria-label'] } : {})}
        >
          {label}
        </Button>
      )}
      <input
        ref={inputRef}
        type="file"
        className={INPUT}
        accept={accept}
        multiple={multiple === true}
        disabled={disabled === true}
        tabIndex={-1}
        aria-hidden="true"
        onChange={onChange}
      />
    </span>
  );
}
