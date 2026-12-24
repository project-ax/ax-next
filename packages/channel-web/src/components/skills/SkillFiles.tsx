/**
 * The files of a skill, by name, each opening onto its text. For an offer, a file says whether it is new or changed, and
 * the ones that stay as they are fold into one line: a yes keeps them, so they can still be read.
 *
 * The text is asked for once, when the first file is opened.
 */
import { useEffect, useRef, useState } from 'react';
import type { BundleFile, OfferFile } from '@ax/skills';
import { BulletItem, BulletList, Disclosure, Notice, Stack, Text } from '@project-ax/ui';
import { HTTP_SESSION_ENDED, logRequestFailure } from '@/lib/http';
import { readNoticeTone, toReadOutcome, type ReadOutcome } from '@/lib/read-register';
import { PlainText } from './PlainText';

interface Props {
  files: readonly (Pick<OfferFile, 'path'> & Partial<OfferFile>)[];
  read: () => Promise<BundleFile[]>;
  /** There is no such skill, or no such offer, any more. */
  onGone: () => void;
}

/** What is in them, by path. */
type Contents = { kind: 'ready'; byPath: ReadonlyMap<string, string> } | { kind: 'loading' } | { kind: 'failed'; how: ReadOutcome };

export function SkillFiles({ files, read, onGone }: Props) {
  const [contents, setContents] = useState<Contents | null>(null);
  const loading = useRef(false);

  async function load(again: boolean): Promise<void> {
    if (loading.current || (contents?.kind === 'ready' && !again)) return;
    loading.current = true;
    setContents({ kind: 'loading' });
    try {
      const all = await read();
      setContents({ kind: 'ready', byPath: new Map(all.map((f) => [f.path, f.contents])) });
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
  return (
    <Disclosure
      summaryRef={name}
      summary={
        // One run of plain text: the word keeps its place after a name that wraps, and a name with nowhere to break
        // still wraps. `code` would keep it whole, and wider than a phone.
        <Text role="meta" inline>
          <bdi>{path}</bdi>
          {(change === 'new' || change === 'changed') && ` · ${change}`}
        </Text>
      }
    >
      <FileText
        path={path}
        contents={contents}
        load={() => load(false)}
        // The button that asks for it goes while it is read. The name stays, and what comes is next after it.
        loadAgain={() => {
          name.current?.focus();
          void load(true);
        }}
      />
    </Disclosure>
  );
}

function FileText({ path, contents, load, loadAgain }: { path: string; contents: Contents | null; load: () => Promise<void>; loadAgain: () => void }) {
  const start = useRef(load);
  useEffect(() => void start.current(), []);
  if (contents === null || contents.kind === 'loading') return <Text role="meta">Opening it…</Text>;
  const text = contents.kind === 'ready' ? contents.byPath.get(path) : undefined;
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
