/**
 * A composite: the browser's own file input, unseen, for a control that isn't a file button itself. The package's
 * `FilePicker` and `Composer` bring their own button; a menu item has none to give.
 *
 * It is out of the layout, the tab order and the accessibility tree: the control that opens it, with a click on `ref`,
 * is what people find. It is cleared after each pick, so choosing the same file again still counts as a change.
 */
import type { ChangeEvent, Ref } from 'react';
import { defineComposite } from '@project-ax/ui';

export interface FileInputProps {
  inputRef: Ref<HTMLInputElement>;
  /** Which files the browser's dialog offers, as the `accept` attribute reads them. */
  accept: string;
  /** Called with the chosen files, and only when at least one was chosen. */
  onFiles: (files: File[]) => void;
  disabled?: boolean | undefined;
}

export const FileInput = defineComposite({
  name: 'FileInput',
  purpose: "The browser's file input, hidden, so that a menu item can open the file dialog.",
  render: ({ inputRef, accept, onFiles, disabled = false }: FileInputProps) => (
    <input
      ref={inputRef}
      type="file"
      hidden
      accept={accept}
      multiple
      disabled={disabled}
      tabIndex={-1}
      aria-hidden="true"
      onChange={(e: ChangeEvent<HTMLInputElement>) => {
        // Copied before the reset: clearing the input empties its live file list.
        const files = Array.from(e.target.files ?? []);
        e.target.value = '';
        if (files.length > 0) onFiles(files);
      }}
    />
  ),
});
