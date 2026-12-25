/**
 * The extra files of a company skill, to add, change and take away. The hints say early what the server would turn down
 * (`packages/skills/src/bundle-files.ts`), which has the last word.
 */
import { useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { BundleFile } from '@ax/skills';
import { Button, ConfirmAction, InsetBlock, Notice, Section, Stack, Text, TextArea, TextField } from '@project-ax/ui';
import { afterDialogCloses } from '@/lib/focus-after-removal';

const FILES_MAX = 16;
const KB = 1024;
const PATH = /^[a-z0-9._-]+(\/[a-z0-9._-]+)*$/;
/** What a skill's folder has already, or must never have. */
const RESERVED = ['SKILL.md', '.mcp.json', '.claude', '.git'];

const sizeOf = (text: string) => new TextEncoder().encode(text).length;
const TOO_MUCH = 'These files are too big together. A skill has room for 512 KB of them.';

/** What is wrong with the name of one, next to the names of the others. */
function nameProblem(path: string, others: readonly string[]): string | undefined {
  if (path.length > 256) return 'This name is too long.';
  if (!PATH.test(path)) return 'Use lowercase letters, numbers, dots, dashes and underscores, with a / between folders.';
  if (path.includes('..') || path.split('/').includes('.')) return 'A folder can’t be called “.”, and two dots together don’t work.';
  if (RESERVED.some((name) => path === name || path.startsWith(`${name}/`))) return 'We use this name ourselves. Choose another one.';
  if (others.includes(path)) return 'Another file has this name.';
  if (others.some((other) => other.startsWith(`${path}/`))) return 'This is also the name of a folder. Choose another one.';
  return undefined;
}

const problemsWith = (files: readonly BundleFile[]) =>
  files.map(({ path, contents }, i) => ({
    name: path.trim() === '' ? undefined : nameProblem(path.trim(), files.filter((_, n) => n !== i).map((f) => f.path.trim())),
    contents: sizeOf(contents) > 256 * KB ? 'This file is too big. There’s room for 256 KB of text in each.' : undefined,
  }));

const isTooMuch = (files: readonly BundleFile[]) => files.reduce((sum, f) => sum + sizeOf(f.contents), 0) > 512 * KB;

/** Whether a save would be turned down for them. */
export function filesNeedWork(files: readonly BundleFile[]): boolean {
  return (
    isTooMuch(files) ||
    files.some((f) => f.path.trim() === '') ||
    problemsWith(files).some((p) => p.name !== undefined || p.contents !== undefined)
  );
}

const nameOf = (file: BundleFile, i: number) => file.path.trim() || `file ${i + 1}`;

interface Props {
  files: readonly BundleFile[];
  onChange: (files: BundleFile[]) => void;
  /** They are on their way to the server. */
  busy: boolean;
}

export function CompanySkillFiles({ files, onChange, busy }: Props) {
  const add = useRef<HTMLButtonElement>(null);
  const lastName = useRef<HTMLInputElement>(null);
  // Once it is on the page, the keyboard goes to the name of a file they added.
  const [added, setAdded] = useState(0);
  useEffect(() => {
    if (added > 0) lastName.current?.focus();
  }, [added]);
  /** The one they are asked about: which it is, and what it is called. */
  const [removing, setRemoving] = useState<{ i: number; name: string } | null>(null);
  function remove(i: number): void {
    onChange(files.filter((_, n) => n !== i));
    // The button that took it away went with it, or belongs to the next file now.
    afterDialogCloses(() => add.current?.focus());
  }
  const problems = problemsWith(files);
  const change = (i: number, changes: Partial<BundleFile>) => onChange(files.map((f, n) => (n === i ? { ...f, ...changes } : f)));
  return (
    <Section
      title="Files"
      description="Whatever else an agent needs for this, such as a template or a script."
      action={
        <Button
          size="sm"
          icon={Plus}
          ref={add}
          disabled={busy || files.length >= FILES_MAX}
          onClick={() => {
            setAdded((n) => n + 1);
            onChange([...files, { path: '', contents: '' }]);
          }}
        >
          Add file
        </Button>
      }
    >
      {files.length >= FILES_MAX && <Text role="meta">A skill has room for {FILES_MAX} files.</Text>}
      {files.map((file, i) => (
        <InsetBlock key={i}>
          <Stack gap="sm">
            <TextField
              label={`Name of file ${i + 1}`}
              code
              autoComplete="off"
              value={file.path}
              onChange={(path) => change(i, { path })}
              readOnly={busy}
              ref={i === files.length - 1 ? lastName : null}
              {...(file.path.trim() === '' ? { description: 'Give it a name, such as first-reply.md.' } : {})}
              error={problems[i]?.name}
              action={{
                label: `Remove ${nameOf(file, i)}`,
                icon: Trash2,
                disabled: busy,
                onClick: () => (file.contents.trim() === '' ? remove(i) : setRemoving({ i, name: nameOf(file, i) })),
              }}
            />
            <TextArea
              label={`What’s in file ${i + 1}`}
              code
              rows={5}
              value={file.contents}
              onChange={(contents) => change(i, { contents })}
              readOnly={busy}
              error={problems[i]?.contents}
            />
          </Stack>
        </InsetBlock>
      ))}
      {isTooMuch(files) && <Notice tone="danger">{TOO_MUCH}</Notice>}
      {removing !== null && (
        <ConfirmAction
          open
          onOpenChange={(next) => { if (!next) setRemoving(null); }}
          title={`Remove ${removing.name}?`}
          description="Its text goes with it."
          confirmLabel="Remove file"
          onConfirm={() => remove(removing.i)}
        />
      )}
    </Section>
  );
}
