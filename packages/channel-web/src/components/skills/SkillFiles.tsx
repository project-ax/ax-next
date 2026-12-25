/**
 * The files of a skill, by name, each opening onto its text. Before a yes, a file says whether it is new or changed or
 * goes away, and the ones that stay as they are fold into one line: a yes keeps them, so they can still be read. One
 * that changes for everyone opens onto what they have now as well.
 *
 * The text is asked for once, when the first file is opened.
 */
import { useEffect, useRef, useState } from 'react';
import type { BundleFile, ShareFile } from '@ax/skills';
import { BulletItem, BulletList, Disclosure, Notice, Stack, Text } from '@project-ax/ui';
import { HTTP_SESSION_ENDED, logRequestFailure } from '@/lib/http';
import { readNoticeTone, toReadOutcome, type ReadOutcome } from '@/lib/read-register';
import { PlainText } from './PlainText';

/** What goes before the text that a yes would replace for everyone. */
export const NOW = 'What everyone has now';

interface Props {
  files: readonly (Pick<ShareFile, 'path'> & Partial<ShareFile>)[];
  /** What is in them, and in `replaces`, if there is anything to compare with, what the changed and removed ones say now. */
  read: () => Promise<{ files: BundleFile[]; replaces?: BundleFile[] }>;
  /** There is no such skill, or no such offer, any more. */
  onGone: () => void;
}

/** What is in them, by path. */
type ByPath = ReadonlyMap<string, string>;
type Contents = { kind: 'ready'; files: ByPath; replaces: ByPath | null } | { kind: 'loading' } | { kind: 'failed'; how: ReadOutcome };
const byPath = (files: BundleFile[]): ByPath => new Map(files.map((f) => [f.path, f.contents]));

export function SkillFiles({ files, read, onGone }: Props) {
  const [contents, setContents] = useState<Contents | null>(null);
  const loading = useRef(false);

  async function load(again: boolean): Promise<void> {
    if (loading.current || (contents?.kind === 'ready' && !again)) return;
    loading.current = true;
    setContents({ kind: 'loading' });
    try {
      const { files: now, replaces } = await read();
      setContents({ kind: 'ready', files: byPath(now), replaces: replaces === undefined ? null : byPath(replaces) });
    } catch (e) {
      logRequestFailure(e, 'skill-files');
      const how = toReadOutcome(e);
      setContents({ kind: 'failed', how });
      if (how === 'gone') onGone();
    }
    loading.current = false;
  }

  const draw = (file: Props['files'][number]) => <OneFile key={file.path} file={file} contents={contents} load={load} />;
  const same = files.filter((f) => f.change === 'same');
  const whatStays = same.length === 1 ? '1 file stays as it is' : `${same.length} files stay as they are`;
  return (
    <Stack gap="xs">
      {files.filter((f) => f.change !== 'same').map(draw)}
      {same.length > 0 && (
        <Disclosure summary={whatStays}>
          <BulletList label={whatStays}>
            {same.map((f) => (
              <BulletItem key={f.path}>{draw(f)}</BulletItem>
            ))}
          </BulletList>
        </Disclosure>
      )}
    </Stack>
  );
}

interface OneFileProps {
  file: Props['files'][number];
  contents: Contents | null;
  load: (again: boolean) => Promise<void>;
}

function OneFile({ file: { path, change }, contents, load }: OneFileProps) {
  const name = useRef<HTMLButtonElement>(null);
  const shown = {
    path,
    contents,
    load: () => load(false),
    // The button that asks for it goes while it is read. The name stays, and what comes is next after it.
    loadAgain: () => {
      name.current?.focus();
      void load(true);
    },
  };
  return (
    <Disclosure
      summaryRef={name}
      summary={
        // One run of plain text: the word keeps its place after a name that wraps, and a name with nowhere to break
        // still wraps. `code` would keep it whole, and wider than a phone.
        <Text role="meta" inline>
          <bdi>{path}</bdi>
          {change !== undefined && change !== 'same' && ` · ${change}`}
        </Text>
      }
    >
      <Stack gap="xs">
        <FileText {...shown} of={change === 'removed' ? 'replaces' : 'files'} />
        {change === 'changed' && contents?.kind === 'ready' && contents.replaces !== null && (
          <Disclosure summary={NOW}>
            <FileText {...shown} of="replaces" />
          </Disclosure>
        )}
      </Stack>
    </Disclosure>
  );
}

interface FileTextProps {
  path: string;
  contents: Contents | null;
  of: 'files' | 'replaces';
  load: () => Promise<void>;
  loadAgain: () => void;
}

function FileText({ path, contents, of, load, loadAgain }: FileTextProps) {
  const start = useRef(load);
  useEffect(() => void start.current(), []);
  if (contents === null || contents.kind === 'loading') return <Text role="meta">Opening it…</Text>;
  const text = contents.kind === 'ready' ? contents[of]?.get(path) : undefined;
  if (text === undefined) {
    const how = contents.kind === 'failed' ? contents.how : 'failed';
    return (
      <Notice
        tone={readNoticeTone(how)}
        {...(how === 'failed' ? { action: { label: 'Try again', onClick: loadAgain } } : {})}
      >
        {how === 'expired' ? HTTP_SESSION_ENDED : 'We couldn’t open this just now.'}
      </Notice>
    );
  }
  return text === '' ? <Text role="meta">This file is empty.</Text> : <PlainText text={text} role="code" />;
}
