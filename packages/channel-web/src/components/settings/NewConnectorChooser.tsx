/**
 * NewConnectorChooser: "New connector" asks what kind first (TASK-1239).
 *
 * An MCP server opens the remote-server form. Services, an API or a
 * command-line tool open the general editor, the one with the compose paste.
 * The parent opens that editor's page from `onChosen` (S6b-3c).
 *
 * `onChosen` (or `onCancel`) runs from the dialog's `onClosed`, after the
 * dialog has closed and focus is back on the button that opened us, so
 * Cancel leaves focus there. Same shape as MemoryActions (TASK-949). The
 * editor page takes focus to its own title.
 *
 * Fixed copy only. @project-ax/ui components (invariant 6).
 */
import { useRef, useState } from 'react';
import { FormDialog, RadioGroup } from '@project-ax/ui';
import type { NewConnectorKind } from './ConnectorEditorPage';

const KINDS: ReadonlyArray<{ value: NewConnectorKind; label: string; description: string }> = [
  { value: 'remote', label: 'MCP server', description: 'Tools from a remote server, like Linear or Notion.' },
  {
    value: 'general',
    label: 'Services, APIs or command-line tools',
    description: 'A database or cache from a Compose file, an API that takes a key, or a tool from npm or PyPI.',
  },
];

export function NewConnectorChooser({
  onCancel,
  onChosen,
}: {
  onCancel: () => void;
  onChosen: (kind: NewConnectorKind) => void;
}) {
  const [choice, setChoice] = useState<NewConnectorKind>('remote');
  const [open, setOpen] = useState(true);
  // Set by Continue; read once, when the dialog has closed. Cancel, Escape and
  // a click outside leave it null, so nothing opens.
  const chosen = useRef<NewConnectorKind | null>(null);
  return (
    <FormDialog
      open={open}
      onOpenChange={setOpen}
      size="md"
      title="New connector"
      description="What are you adding? You’ll fill in the details next."
      submitLabel="Continue"
      onSubmit={() => {
        chosen.current = choice;
      }}
      onClosed={() => {
        const kind = chosen.current;
        if (kind !== null) onChosen(kind);
        else onCancel();
      }}
    >
      <RadioGroup
        label="Kind of connector"
        hideLabel
        value={choice}
        onChange={setChoice}
        options={KINDS}
      />
    </FormDialog>
  );
}
